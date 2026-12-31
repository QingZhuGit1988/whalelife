/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFile, link, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { temporaryDirectory } from "./temporary-directory.ts";
import { Memory } from "../core/memory.ts";
import { MemoryEngine } from "../core/memory-engine.ts";
import { TRANSIENT_REPLY } from "../core/tool-retention.ts";
import { MemoryAdmin, MemoryAdminError } from "../core/memory-admin.ts";
import { outgoingMessage } from "../core/channel-history.ts";

async function fixture() {
  const root = await temporaryDirectory("whale-message-search-");
  const logger: any = { info() {}, warn() {}, error() {} };
  const memory = new Memory(join(root, "memory"), logger);
  await memory.init();
  const sessions = { root, locks: new Set<string>(), memoryMaintenance: false };
  const admin = new MemoryAdmin(memory, sessions, logger);
  async function seed(id: string, rows: unknown[], name = "2026-05.jsonl") {
    await memory.saveSessionMeta(id, { name: "会话 " + id });
    const path = join(memory.sessionDir(id), "episodes");
    await mkdir(path, { recursive: true });
    const file = join(path, name);
    await writeFile(file, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    return file;
  }
  return { memory, admin, sessions, seed };
}
const plain = (text: string, fields: Record<string, unknown> = {}) => ({
  type: "message", role: "user", channel: "web", text, ...fields,
});
const status = (code: number) => (error: unknown) => error instanceof MemoryAdminError && error.status === code;

test("searches only visible chat text, shows original attribution, filters by original local date and orders globally", async () => {
  const { seed, admin } = await fixture();
  const ts = "2026-04-30T18:00:00.000Z";
  const word = "[A.*(1)\\$?]";
  const file = await seed("a", [
    plain("yesterday " + word, { ts, timezone: "America/New_York" }),
    plain("昵称 " + word, { ts, timezone: "Asia/Shanghai", persona_name: "鲸鱼", sender: "02",
      senderProfile: { nickname: "昵称", remark: "某位朋友" }, account: "hidden", origin: { action: "hidden" } }),
    plain("legacy " + word),
    plain("unknown " + word, { ts, timezone: "invalid/zone" }),
  ]);
  const initial = await readFile(file);
  await seed("b", [plain("x".repeat(140000) + word.toLowerCase() + "晚安", {
    ts: "2026-05-01T03:00:00.000Z", role: "assistant", persona_name: "甲", sender: "trigger",
  })]);
  const q = { query: word, from: "2026-05-01", to: "2026-05-01", limit: 1 };
  const first = await admin.searchMessages(q);
  assert.equal(first.total, 2);
  assert.equal(first.items[0].session, "b");
  assert.equal(first.items[0].sender, "甲");
  assert.ok(first.items[0].text.includes(word.toLowerCase()) && first.items[0].text.length < 350);
  const around = await admin.messageContext({ id: "b", anchor: first.items[0].anchor, query: word });
  assert.ok(around.items[0].text.endsWith(word.toLowerCase() + "晚安") && around.items[0].text.length <= 64002);
  const item = (await admin.searchMessages({ ...q, offset: 1 })).items[0];
  assert.deepEqual([item.sessionName, item.sender, item.persona, item.timezone], ["会话 a", "某位朋友", "鲸鱼", "Asia/Shanghai"]);
  assert.equal((await admin.searchMessages({ id: "a", from: q.from })).total, 1);
  assert.equal((await admin.searchMessages({ query: word })).total, 5);
  assert.equal((await admin.searchMessages({ query: "hidden" })).total, 0);
  assert.deepEqual(await readFile(file), initial);
});

test("duplicate legacy messages locate distinct original positions with unfiltered cross-month neighbors and stable append", async () => {
  const { seed, admin } = await fixture();
  await seed("a", [plain("旧的"), plain("重复")], "legacy.jsonl");
  const file = await seed("a", [plain("之间"), plain("重复"), plain("之后")]);
  await seed("b", [plain("重复")]);
  const [newer, older] = (await admin.searchMessages({ id: "a", query: "重复" })).items;
  assert.notEqual(newer.anchor, older.anchor);
  await appendFile(file, JSON.stringify(plain("新增")) + "\n");
  const context = await admin.messageContext({ id: "a", anchor: newer.anchor, query: "重复" });
  assert.deepEqual(context.items.map(x => x.text), ["旧的", "重复", "之间", "重复", "之后", "新增"]);
  assert.equal(context.items[1].anchor, older.anchor);
  assert.equal(context.items[3].anchor, context.anchor);
  await assert.rejects(admin.messageContext({ id: "b", anchor: newer.anchor }), status(409));
  await writeFile(file, JSON.stringify(plain("替换内容")) + "\n");
  await assert.rejects(admin.messageContext({ id: "a", anchor: newer.anchor }), status(409));
});

test("a real user quoting a transient message is still searchable, while the private reply stays hidden", async () => {
  const { seed, admin } = await fixture();
  await seed("quotes", [plain(TRANSIENT_REPLY), plain(TRANSIENT_REPLY, { role: "assistant", transient: true })]);
  const result = await admin.searchMessages({ query: TRANSIENT_REPLY });
  assert.deepEqual(result.items.map(item => item.role), ["user"]);
  const page = await admin.messageContext({ id: "quotes", anchor: result.items[0].anchor });
  assert.deepEqual(page.items.map(item => item.text), [TRANSIENT_REPLY]);
});

test("neither search nor surrounding messages expose technical, transient, mismatched, failed, or raw channel payloads", async () => {
  const { seed, admin } = await fixture();
  const sent = { type: "channel_receipt", session: "s", status: "sent", direction: "out", delivery_id: "one",
    text: "hidden", ts: "2026-05-01T12:00:00Z", confirmation_only: true, confirmed_text: "主动问候",
    conversation: { channel: "sample", persona_name: "乙" } };
  const rows = [
    plain("位置 [[img:hidden/file.png]] [[voice:hidden.wav]]", { tool_protocol_original: "hidden", reasoning: "hidden" }),
    ...[{ type: "tool" }, { role: "tool" }, { type: "plugin_context" }, { channel: "plugin" }, { context_scope: "task" },
      { session: "other" }, { transient: true }, { role: "assistant", context_sample_excluded: true },
      { type: "channel_receipt" }, { role: "assistant", delivery_id: "bad", delivery_status: "failed" },
    ].map(fields => plain("hidden", fields)),
    { ...sent, delivery_id: "two", status: "uncertain", confirmed_text: "hidden" },
    { ...sent, delivery_id: "three", transient: true, confirmed_text: "hidden" },
    { ...sent, delivery_id: "four", confirmation_only: false, text: "[特例；正文不留存；指纹 " + "a".repeat(64) + "]" },
    sent, outgoingMessage("s", sent), { ...sent, delivery_id: "old", confirmed_text: "旧版送达" },
  ];
  await seed("s", rows);
  assert.equal((await admin.searchMessages({ query: "hidden" })).total, 0);
  assert.equal((await admin.searchMessages({ query: "主动问候" })).total, 1);
  const found = await admin.searchMessages({ query: "位置" });
  const context = await admin.messageContext({ id: "s", anchor: found.items[0].anchor });
  assert.deepEqual(context.items.map(x => x.text), ["位置 [图片] [语音]", "主动问候", "旧版送达"]);
  assert.doesNotMatch(JSON.stringify([found, context]), /hidden|tool_protocol_original|reasoning|delivery_id|指纹/);
});

test("search and neighboring messages respect confirmed historical projections and excluded events", async () => {
  const { seed, admin, memory } = await fixture();
  const engine = new MemoryEngine(memory);
  const block = '<｜DSML｜tool_calls><｜DSML｜invoke name="historic_marker"></｜DSML｜invoke></｜DSML｜tool_calls>';
  const file = await seed("one", [
    plain("仅用于已排除记录", { session: "one", id: "excluded" }),
    plain("正常问题", { session: "one", id: "question" }),
    plain("正常回复\n" + block, { session: "one", id: "answer", role: "assistant", origin: { channel: "web", action: "生成回复" } }),
  ]);
  const initial = await readFile(file);
  const old = (await admin.searchMessages({ id: "one", query: "正常回复" })).items[0];
  const preview = (await admin.session("one")).tool_projections[0];
  await engine.setToolProjection("one", "answer", preview.revision, true);
  const state = await engine.state("one");
  state.records.push({ id: "excluded", kind: "event-state", status: "active", pinned: false, context_excluded: true });
  await writeFile(join(memory.sessionDir("one"), "knowledge", "state.json"), JSON.stringify(state));
  await assert.rejects(admin.messageContext({ id: "one", anchor: old.anchor }), status(409));
  for (const query of ["已排除", "historic_marker"]) assert.equal((await admin.searchMessages({ query })).total, 0);
  const question = (await admin.searchMessages({ query: "正常问题" })).items[0];
  const context = await admin.messageContext({ id: "one", anchor: question.anchor });
  assert.deepEqual(context.items.map(row => row.text), ["正常问题", preview.text]);
  assert.deepEqual(await readFile(file), initial);
});

test("large matching pages, legacy paths, damaged lines, deleted sessions and hard links", async () => {
  const { seed, memory, admin } = await fixture();
  await writeFile(join(memory.root, "sessions", "legacy.jsonl"), JSON.stringify(plain("测试 older")) + "\n");
  const file = await seed("s", Array.from({ length: 800 }, (_, n) => plain("测试 " + n)));
  await appendFile(file, "{broken:private\n{partial:private");
  const result = await admin.searchMessages({ query: "测试", limit: 2, offset: 2 });
  assert.equal(result.total, 801);
  assert.deepEqual(result.items.map(row => row.text), ["测试 797", "测试 796"]);
  assert.equal(result.warnings.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  const anchor = result.items[0].anchor;
  const context = await admin.messageContext({ id: "s", anchor });
  assert.equal(context.items.length, 8);
  await admin.deleteSession({ id: "s" });
  assert.equal((await admin.searchMessages({ query: "测试" })).total, 1);
  await assert.rejects(admin.messageContext({ id: "s", anchor }), status(404));
  const demo = await seed("links", [plain("protected")]);
  await link(demo, join(memory.root, "sessions", "elsewhere.jsonl"));
  await assert.rejects(admin.searchMessages({ query: "protected" }), status(400));
});

test("deep pagination keeps latest matches and respects explicit offsets on historical dates", async () => {
  const { seed, admin } = await fixture();
  const file = await seed("a", [plain("关键词 oldest", { ts: "2026-03-01T00:10:00+08:00" })]);
  const block = Array.from({ length: 1000 }, (_, i) => JSON.stringify(plain("关键词 " + i, {
    ts: "2026-03-02T22:10:00-08:00",
  })) + "\n").join("");
  for (let i = 0; i < 10; ++i) await appendFile(file, block);
  const result = await admin.searchMessages({ query: "关键词", offset: 10000 });
  assert.equal(result.maxOffset, 10000);
  assert.equal(result.total, 10001);
  assert.deepEqual(result.items.map(row => row.text), ["关键词 oldest"]);
  const day = await admin.searchMessages({ from: "2026-03-02", to: "2026-03-02", limit: 2 });
  assert.equal(day.total, 10000);
  assert.deepEqual(day.items.map(row => row.text), ["关键词 999", "关键词 998"]);
  await assert.rejects(admin.searchMessages({ query: "关键词", offset: 10001 }), status(400));
});

test("input checks, cancellation, and session deletion during a scan prevent stale results without blocking writes", async t => {
  const { memory, admin, sessions, seed } = await fixture();
  await seed("s", [plain("目标")]);
  for (const input of [{}, { query: "" }, { query: 33 }, { query: "a".repeat(201) }, { from: "2026-02-30" },
    { from: "2026-04-02", to: "2026-04-01" }, { query: "x", id: "../" }, { query: "a", limit: 333 }])
    await assert.rejects(admin.searchMessages(input), status(400));
  await assert.rejects(admin.searchMessages({ query: "x" }, AbortSignal.abort()), { name: "AbortError" });
  sessions.memoryMaintenance = true;
  await assert.rejects(admin.searchMessages({ query: "x" }), status(409));
  sessions.memoryMaintenance = false;
  const paths = memory.episodePaths.bind(memory);
  t.mock.method(memory, "episodePaths", async (id: string) => {
    await memory.appendEvent({ ...plain("正常聊天仍可记录"), session: "another" });
    await admin.deleteSession({ id });
    return paths(id);
  });
  await assert.rejects(admin.searchMessages({ query: "目标" }), status(409));
  t.mock.restoreAll();
  assert.ok((await memory.readSession("another")).some(row => row.text === "正常聊天仍可记录"));
});
