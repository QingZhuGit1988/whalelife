/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Runtime } from "../core/runtime.ts";
import { Tools } from "../core/tools.ts";
import { Logger } from "../core/logger.ts";
import { ModelConfig } from "../core/model-config.ts";
import { startWeb } from "../core/web.ts";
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

async function fixture(t: TestContext, scanConcurrency: number) {
  const root = await temporaryDirectory("whale-scan-concurrency-");
  const logger: any = { secrets: [], log() {}, debug() {}, info() {}, warn() {}, error() {} };
  const runtime = new Runtime(root, logger, { scanConcurrency });
  t.after(() => runtime.bus.stop());
  async function plugin(id: string, body = "", depends: string[] = []) {
    const dir = join(root, "plugins", id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "plugin.yaml"), JSON.stringify({ id, name: id, description: "fixture", version: "1.0.0", depends }));
    await writeFile(join(dir, "index.ts"), `export async function apply(ctx) { ${body} }`);
  }
  return { runtime, logger, plugin };
}

test("插件加载并发：scanConcurrency 3 时顶层插件照样全部加载，setScanConcurrency 改得动读数", { timeout: 30000 }, async (t) => {
  const { runtime, logger, plugin } = await fixture(t, 3);
  const tools = new Tools(logger);
  await runtime.builtin("tools", tools);
  await runtime.bus.start();
  runtime.setPluginCallTimeouts({ alpha: 12345 });
  runtime.setScanConcurrency(3);
  assert.throws(() => runtime.setScanConcurrency(24), /scanConcurrency/);
  for (const id of ["alpha", "beta", "gamma"]) {
    await plugin(id, `
      ctx.tools.register({ name: "${id}_ping", description: "fixture", schema: { type: "object", properties: {} }, danger: "safe",
        async run() { return "${id}"; } });
    `);
  }
  await runtime.scan();
  for (const id of ["alpha", "beta", "gamma"]) assert.equal(runtime.records.get(id)?.status, "active");
  assert.deepEqual([...tools.entries.keys()].sort(), ["alpha_ping", "beta_ping", "gamma_ping"]);
  assert.equal(runtime.scanConcurrency, 3);
  assert.equal(runtime.activeCallTimeouts().alpha, 12345);
  runtime.setScanConcurrency(1);
  assert.equal(runtime.scanConcurrency, 1);
});

function barrier() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

test("空目录和多轮取件：同一轮使用固定上限，每个目录只处理一次", async t => {
  const { runtime, plugin } = await fixture(t, 3);
  const ids = ["a", "b", "c", "d", "e", "f", "g"];
  const seen: string[] = [];
  let busy = 0, peak = 0;
  // 在目录入口统计并发，避免把异步 readdir 完成顺序当成调度顺序。
  t.mock.method(runtime as any, "scanDirectory", async (id: string) => {
    seen.push(id);
    peak = Math.max(peak, ++busy);
    runtime.setScanConcurrency(1);
    await setImmediate();
    busy--;
  });
  await runtime.scan();
  assert.deepEqual(seen, []);
  for (const id of ids) await plugin(id);
  for (const expected of [3, 1]) {
    await runtime.scan();
    assert.deepEqual(seen.sort(), ids);
    assert.equal(peak, expected);
    seen.length = peak = 0;
  }
});

test("扫描关闭时先等在途目录退出，再拒绝扫描并放行队列", { timeout: 10000 }, async t => {
  const { runtime, plugin } = await fixture(t, 2);
  for (const id of ["a", "b", "c"]) await plugin(id);
  const events: string[] = [];
  const both = barrier();
  let started = 0;
  t.mock.method(runtime, "loadPath", async () => {
    if (++started === 1) {
      await both.ready;
      runtime.beginClose();
      throw Error("scan interrupted");
    }
    both.release();
    await setImmediate();
    events.push("drained");
  });
  const scan = runtime.scan().catch(error => events.push(error.message));
  const queued = runtime.managePackages(async () => {}).catch(error => events.push(error.message));
  await Promise.all([scan, queued]);
  assert.deepEqual(events, ["drained", "scan interrupted", "核心正在关闭"]);
  assert.equal(started, 2);
});

for (const fail of [true, false]) test(`提供者注册后启动${fail ? "失败" : "成功"}，消费者只在服务就绪后启动`, { timeout: 30000 }, async t => {
  const { runtime, plugin } = await fixture(t, 2);
  const published = barrier(), checked = barrier();
  const hits: string[] = [];
  await runtime.builtin("probe", {
    async wait() { published.release(); await checked.ready; },
    note(id: string) { hits.push(id); },
  });
  await runtime.bus.start();
  await plugin("provider", `ctx.provide("connection", {});
    await ctx.get("probe").wait();
    ${fail ? 'throw Error("startup failed");' : ''}`);
  await plugin("consumer", 'ctx.get("probe").note("consumer");', ["connection"]);
  const load = runtime.loadPath.bind(runtime);
  const statuses: string[] = [];
  t.mock.method(runtime, "loadPath", async (id: string) => {
    if (id !== "consumer") return load(id);
    await published.ready;
    try {
      const record = await load(id);
      statuses.push(record.status);
      return record;
    } finally { checked.release(); }
  });
  await runtime.scan();
  assert.equal(runtime.records.get("provider").status, fail ? "failed" : "active");
  assert.deepEqual(statuses, fail ? ["blocked"] : ["blocked", "active"]);
  assert.deepEqual(hits, fail ? [] : ["consumer"]);
});

test("加载并发 API：等待管理读锁后读同一版配置，兼容旧页面和默认值清理", async t => {
  const root = await temporaryDirectory("whale-scan-api-");
  const logger = new Logger(join(root, "logs"));
  t.mock.method(logger, "error", () => {}); // 下方主动注入管理读取错误。
  const config = {
    web: { host: "127.0.0.1", port: 0, password: "test-password" },
    providers: [{ id: "first", base_url: "https://unused.example/v1", api_key: "k", model: "unused" }],
    personas: { whale: { name: "鲸鲸", provider: "first", file: "memory/personas/whale.md", permission: "ask" } },
    channels: { web: { persona: "whale", permission: "full" } },
    memory: { root: "memory" },
  };
  await mkdir(join(root, "config"));
  const file = join(root, "config/config.json");
  await writeFile(file, JSON.stringify(config));
  const disk = async () => JSON.parse(await readFile(file, "utf8")).plugin_runtime;
  const modelConfig = new ModelConfig(root, config, logger);
  const reloads: string[] = [];
  let beforeRead = async () => {};
  const runtime = {
    scanConcurrency: undefined as number | undefined,
    setScanConcurrency(value: number) { this.scanConcurrency = value; },
    async managePackages(read: () => Promise<unknown>) { await beforeRead(); return read(); },
    list: () => [{ id: "alpha", status: "active" }],
    async action(id: string, action: string) { reloads.push(id + ":" + action); return { status: "active" }; },
  };
  const app = await startWeb(config, { logger, modelConfig }, runtime);
  t.after(() => app.close());
  const base = "http://127.0.0.1:" + (app.server.address() as { port: number }).port;
  const login = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ password: config.web.password }) });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  async function request(body?: object, status = 200) {
    const res = await fetch(base + "/api/plugin-runtime", {
      headers: { cookie, "Content-Type": "application/json" },
      method: body ? "POST" : "GET", body: JSON.stringify(body),
    });
    const data = await res.json() as any;
    assert.equal(res.status, status, data.error);
    return data;
  }
  const initial = await request();
  assert.deepEqual(initial.scanConcurrencyBounds, { min: 1, max: 16 });
  assert.equal(initial.activeScanConcurrency, 1);
  for (const value of [0, 24, 1.5, "3", null])
    await request({ revision: initial.revision, scanConcurrency: value }, 400);
  assert.equal(await disk(), undefined);
  const saved = await request({ revision: initial.revision, scanConcurrency: 6, reload: true });
  assert.equal(saved.activeScanConcurrency, 6);
  assert.deepEqual(reloads, []);
  await request({ revision: initial.revision, scanConcurrency: 1 }, 409);
  const old = await request({ revision: saved.revision, overrides: { alpha: 9000 }, reload: true });
  assert.deepEqual(reloads, ["alpha:reload"]);
  assert.equal(old.scanConcurrency, 6);
  assert.equal((await disk()).scanConcurrency, 6);
  const reset = await request({ revision: old.revision, scanConcurrency: 1 });
  assert.deepEqual(await disk(), { callTimeoutMs: 600000, callTimeouts: { alpha: 9000 } });
  const cleared = await request({ revision: reset.revision, overrides: { alpha: null } });
  assert.equal(await disk(), undefined);
  beforeRead = async () => { throw Object.assign(Error("read unavailable"), { status: 503 }); };
  assert.equal((await request(undefined, 503)).error, "read unavailable");
  beforeRead = async () => { await request({ revision: cleared.revision, scanConcurrency: 4 }); };
  const latest = await request();
  assert.deepEqual([latest.scanConcurrency, latest.activeScanConcurrency], [4, 4]);
  assert.equal(latest.revision, modelConfig.pluginRuntimeSettings().revision);
  runtime.scanConcurrency = undefined;
  t.mock.method(runtime, "setScanConcurrency", () => {});
  const fallback = await request({ revision: latest.revision, scanConcurrency: 8 });
  assert.equal(fallback.activeScanConcurrency, 8);
});
