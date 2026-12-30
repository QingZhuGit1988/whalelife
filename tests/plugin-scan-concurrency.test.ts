/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Runtime } from "../core/runtime.ts";
import { Tools } from "../core/tools.ts";
import { pluginRuntimeOptions } from "../core/plugin-process.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

test("插件加载并发：默认 1，接受 1–16 的整数，越界或非整数拒绝", () => {
  assert.equal(pluginRuntimeOptions().scanConcurrency, 1);
  assert.equal(pluginRuntimeOptions({ scanConcurrency: 4 }).scanConcurrency, 4);
  assert.equal(pluginRuntimeOptions({ scanConcurrency: 16 }).scanConcurrency, 16);
  assert.throws(() => pluginRuntimeOptions({ scanConcurrency: 0 }), /scanConcurrency/);
  assert.throws(() => pluginRuntimeOptions({ scanConcurrency: 17 }), /scanConcurrency/);
  assert.throws(() => pluginRuntimeOptions({ scanConcurrency: 1.5 }), /scanConcurrency/);
});

test("插件加载并发：scanConcurrency 3 时顶层插件照样全部加载，setScanConcurrency 改得动读数", { timeout: 20000 }, async (t) => {
  const root = await temporaryDirectory("whale-scan-concurrency-");
  const logger: any = { secrets: [], log() {}, debug() {}, info() {}, warn() {}, error() {} };
  const runtime = new Runtime(root, logger, { startupTimeoutMs: 1500, heartbeatTimeoutMs: 800, stopTimeoutMs: 250, scanConcurrency: 3 });
  const tools = new Tools(logger);
  await runtime.builtin("tools", tools);
  await runtime.bus.start();
  t.after(async () => {
    runtime.beginClose();
    await runtime.bus.stop();
  });
  for (const id of ["alpha", "beta", "gamma"]) {
    const dir = join(root, "plugins", id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "plugin.yaml"), JSON.stringify({ id, name: id, description: "fixture", version: "1.0.0" }));
    await writeFile(join(dir, "index.ts"), `export function apply(ctx) {
      ctx.tools.register({ name: "${id}_ping", description: "fixture", schema: { type: "object", properties: {} }, danger: "safe",
        async run() { return "${id}"; } });
    }`);
  }
  await runtime.scan();
  for (const id of ["alpha", "beta", "gamma"]) assert.equal(runtime.records.get(id)?.status, "active");
  assert.deepEqual([...tools.entries.keys()].sort(), ["alpha_ping", "beta_ping", "gamma_ping"]);
  assert.equal(runtime.scanConcurrency, 3);
  runtime.setScanConcurrency(1);
  assert.equal(runtime.scanConcurrency, 1);
});
