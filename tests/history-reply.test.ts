/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HistoryReply, requestsHistoryExample } from "../core/history-reply.ts";
import { renderHistory } from "../core/provenance.ts";

const labels = new Set<string>();
const cut = '【历史来源 {"plugin":"qq/group","channel":"qq-group","platform":"QQ 群聊"}；消息时间 20';
const full = cut + "26-12-27 22:41 UTC+8】";
const row = { role: "user", content: "普通正文", ts: "2026-12-27T14:41:00Z", timezone: "Asia/Shanghai",
  origin: { plugin: "qq/group", channel: "qq-group", platform: "QQ 群聊", action: "收到" } };
renderHistory([row], row.timezone, false, labels);

test("only rendered prefixes are tracked, including quoted and mixed layouts", () => {
  for (const format of [false, true, { hybrid: "test" }]) {
    const seen = new Set<string>();
    const rows = [{ ...row, content: full.replace("qq/group", "unrelated") }, { ...row, role: "assistant" }];
    assert.deepEqual(renderHistory(rows, row.timezone, format, seen), renderHistory(rows, row.timezone, format));
    assert.deepEqual([...seen], [full]);
  }
});

function verify(text: string, expected: string, inputs: string[] = []) {
  const chunks: string[] = [];
  const stream = new HistoryReply(labels, inputs, s => chunks.push(s));
  for (const ch of text) stream.push(ch);
  stream.finish();
  assert.equal(chunks.join(""), expected);
  assert.equal(stream.project(text), expected);
}

test("issue 170: a real prefix or a cut timestamp can span any two deltas", () => {
  const text = full + '正文{"name":"例子"}\r\n' + full + "\r\n再聊聊。\n" + cut;
  for (let i = 0; i <= text.length; i++) {
    const chunks: string[] = [];
    const stream = new HistoryReply(labels, [], s => chunks.push(s));
    stream.push(text.slice(0, i));
    stream.push(text.slice(i));
    stream.finish();
    assert.equal(chunks.join(""), '正文{"name":"例子"}\r\n再聊聊。');
  }
  verify("正文\n  " + cut, "正文");
  verify(full.slice(0, -1), "");
  verify(cut + "\n以下保留", "以下保留");
  verify(full + " ".repeat(2100) + "正文", " ".repeat(2100) + "正文");
});

test("keep prose, literal requests, examples, unverified metadata and unrelated JSON", () => {
  const fence = "\x60\x60\x60";
  for (const text of [
    "【历史来源考证】\n【历史来源】是这篇文章的栏目名。\n【历史来源 待考】",
    "【本条用户发言人】这个词的意思\n【历史对话引用】\n" + '{"name":"例子"}',
    "文中提到" + full + "。", "原文是“" + cut + "”", "> " + full, "    " + full,
    fence + "text\n" + full + "\n" + fence, "~~~\r\n" + cut + "\r\n~~~",
    full.replace("qq/group", "other"), full.replace("22:41", "22:40"),
    cut.split("；")[0], cut + "，是哪个世纪？", cut.replace("20", "19"),
  ]) verify(text, text);
  verify(full, full, ["请看这里", "第二次补充\n" + full]);
  verify(cut, cut, [cut]);
  assert.equal(requestsHistoryExample("请逐字举例说明历史来源标签长什么样。"), true);
  assert.equal(requestsHistoryExample("别再输出历史来源示例了。"), false);
});

test("ordinary text is immediate, one multi-line delta does not multiply callbacks", () => {
  const chunks: string[] = [];
  const stream = new HistoryReply(labels, [], s => chunks.push(s));
  stream.push("普通话");
  assert.deepEqual(chunks, ["普通话"]);
  const many = "\n普通话".repeat(10000);
  stream.push(many + "\n" + cut);
  assert.deepEqual(chunks, ["普通话", many]);
  stream.finish();
  assert.deepEqual(chunks, ["普通话", many]);
});
