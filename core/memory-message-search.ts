/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { outgoingMessage } from "./channel-history.ts";
import { archiveLines, MemoryAdminError, withArchiveFile } from "./memory-admin-rows.ts";
import { legacyToolPreviews } from "./memory-engine.ts";
import { normalizeSenderProfile } from "./sender-profile.ts";
import { clock, timestamp, timezone } from "./time.ts";

type Message = {
  session: string; sessionName: string | null; anchor: string;
  role: "user" | "assistant"; sender: string; persona: string;
  ts: string; timezone?: string; text: string;
};
type Match = { item: Message; time: number; order: number };
const recent = (a: Match, b: Match) => b.time - a.time || b.order - a.order;
// Keep short snippets independent of the (potentially very large) parsed JSONL source string.
const copy = (value: string) => Buffer.from(value).toString("utf8");
const label = (value: unknown) => typeof value === "string" ? copy(value.slice(0, 200).trim()) : "";
const maxOffset = 10000;
const stale = () => new MemoryAdminError("消息已变化或不可用，请重新搜索", 409);

function date(value: unknown) {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || timestamp(value + "T00:00:00Z") === null)
    throw new MemoryAdminError("请填写有效日期（YYYY-MM-DD）");
  return value;
}

function excerpt(text: string, start: number, length: number) {
  if (text.length <= length) return copy(text);
  let from = Math.min(Math.max(0, start), text.length - length), end = from + length;
  if (/[\uDC00-\uDFFF]/.test(text[from])) from--;
  if (/[\uD800-\uDBFF]/.test(text[end - 1])) end++;
  return (from ? "…" : "") + copy(text.slice(from, end)) + (end < text.length ? "…" : "");
}

// Message bodies only. Do not fall back to JSON.stringify(row), receipt descriptors,
// original tool protocol, attachment paths or the sender who triggered an assistant reply.
function visible(row: any, id: string, state: Map<string, any>, sent: Set<string>) {
  if (!row || row.session !== undefined && row.session !== id || row.transient || row.context_scope ||
      row.context_sample_excluded || row.context_excluded || row.channel === "plugin" || row.origin?.channel === "plugin") return;
  if (row.type === "channel_receipt") row = outgoingMessage(id, row);
  if (row?.type !== "message" || (row.role !== "user" && row.role !== "assistant") ||
      typeof row.text !== "string" || !row.text.trim() ||
      (row.delivery_status !== undefined && row.delivery_status !== "sent")) return;
  const event = state.get(row.id);
  if (event?.context_excluded) return;
  if (row.delivery_id && row.role === "assistant" && row.delivery_status === "sent") {
    if (/^\[[^\[\]；\r\n]{1,80}；正文不留存；指纹 [0-9a-f]{64}\]$/u.test(row.text)) return;
    // A confirmed send may be present as both a receipt and a projected message.
    if (typeof row.delivery_id !== "string") return;
    const key = createHash("sha256").update(row.delivery_id).digest("hex");
    if (sent.has(key)) return;
    if (sent.size >= 100000) throw new MemoryAdminError("本会话的主动投递记录过多，无法安全去重", 413);
    sent.add(key);
  }
  const revision = event?.tool_protocol_projection;
  const body: string = (revision && legacyToolPreviews(row, id)?.confirmed(revision)?.text) || row.text;
  const text = body.replace(/\[\[(img|voice):[^\]]+\]\]/g, (_, kind) => kind === "img" ? "[图片]" : "[语音]");
  return { row, text };
}

/** Request-local scan. Never stores a persistent index, model context or search result cache. */
export function messageSearch(input: any, context: boolean, signal?: AbortSignal) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new MemoryAdminError("消息查询参数无效");
  const { query = "", offset = 0, limit = 20 } = input;
  const from = date(input.from), to = date(input.to);
  if (from && to && from > to) throw new MemoryAdminError("开始日期不能晚于结束日期");
  if (typeof query !== "string" || query.length > 200) throw new MemoryAdminError("搜索词不能超过 200 字");
  if (!context && !query.trim() && !from && !to) throw new MemoryAdminError("请输入关键词或选择日期");
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > maxOffset || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new MemoryAdminError("每页可查 1 至 100 条，超过 10000 条请缩小查询范围");
  if (context && (typeof input.anchor !== "string" || !/^[a-f0-9]{64}$/.test(input.anchor))) throw stale();
  const target = context ? input.anchor : undefined;
  const pattern = query.trim() ? new RegExp(query.trim().replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"), "iu") : undefined;
  const matches: Match[] = [], surrounding: Message[] = [], warnings = new Set<string>();
  let total = 0, found = false, after = 0;
  const prune = () => { matches.sort(recent); if (matches.length > offset + limit) matches.length = offset + limit; };

  async function scan(session: string, sessionName: string | null, files: string[], state: Map<string, any>) {
    const sent = new Set<string>();
    for (const path of files) {
      signal?.throwIfAborted();
      await withArchiveFile(path, async (file, info) => {
        for await (const { line, next, terminated } of archiveLines(file, info.size)) {
          signal?.throwIfAborted();
          const raw = line.toString("utf8");
          if (!raw.trim()) continue;
          let source;
          try { source = JSON.parse(raw); }
          catch {
            warnings.add(terminated ? "部分损坏记录已跳过" : "未写完的记录已跳过");
            continue;
          }
          const message = visible(source, session, state, sent);
          if (!message) continue;
          const { row, text } = message;
          const hit = !context && pattern ? text.search(pattern) : 0;
          if (hit < 0) continue;
          const time = timestamp(row.ts);
          let zone: string | undefined;
          if (row.timezone !== undefined) {
            try { zone = timezone(row.timezone); } catch { /* No invented local day for invalid zones. */ }
          }
          if (!context && (from || to)) {
            if (time === null || (row.timezone !== undefined && !zone)) continue;
            const day = zone ? clock(zone, time).local.slice(0, 10) : row.ts.slice(0, 10);
            if ((from && day < from) || (to && day > to)) continue;
          }
          // Exact physical position disambiguates duplicate legacy messages. Never use the
          // client token as a path or an offset. New appends leave existing anchors stable.
          const anchor = createHash("sha256").update(JSON.stringify([session, basename(path), next]))
            .update(line).update(text).digest("hex");
          const persona = label(row.persona_name) || label(row.persona_id);
          const profile = normalizeSenderProfile(row.senderProfile);
          const sender = row.role === "assistant" ? persona || "助手" :
            profile?.remark || profile?.nickname || label(row.sender) || "用户";
          const focus = context && anchor === target && pattern && text.length > 64000 ? text.search(pattern) : 0;
          const item: Message = { session, sessionName, anchor, role: row.role, sender, persona,
            ts: time === null ? "" : copy(row.ts), ...(zone && { timezone: zone }),
            text: context ? excerpt(text, focus - 32000, 64000) : excerpt(text, hit - 60, 320) };
          if (context) {
            surrounding.push(item);
            if (found) {
              if (++after === 5) break;
            } else if (anchor === target) found = true;
            else if (surrounding.length > 5) surrounding.shift();
          } else {
            // Keep only a bounded prefix and short excerpts, even for a date matching every row.
            matches.push({ item, time: time ?? -Infinity, order: ++total });
            if (matches.length >= Math.max(256, 2 * (offset + limit))) prune();
          }
        }
      });
      if (after === 5) break;
    }
  }

  return {
    scan,
    result() {
      if (context) {
        if (!found) throw stale();
        return { items: surrounding, anchor: target, warnings: [...warnings] };
      }
      prune();
      return { items: matches.slice(offset).map(match => match.item), total, offset, limit, maxOffset, warnings: [...warnings] };
    },
  };
}
