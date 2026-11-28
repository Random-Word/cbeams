"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { requestJSON } = require("../player-transport.cjs");
const options = () => ({ signal: new AbortController().signal });
test("read-only transport retries incomplete bodies and loading responses, then succeeds", async () => {
  let calls = 0;
  const result = await requestJSON({ url: "http://127.0.0.1:1", options: options(), timeout: 5000, readOnly: true,
    request: async () => {
      calls++;
      if (calls === 1) return { json: async () => { throw new Error("interrupted"); } };
      if (calls === 2) return Response.json({ code: "MATCH_LOADING" }, { status: 503, headers: { "Retry-After": "0" } });
      return Response.json({ turn: 2 });
    } });
  assert.equal(calls, 3); assert.equal(result.data.turn, 2);
});
test("uncertain mutation delivery is never retried", async () => {
  let calls = 0;
  await assert.rejects(requestJSON({ url: "http://127.0.0.1:1", options: options(), timeout: 1000,
    request: async () => { calls++; throw new Error("timeout"); } }),
  error => error.code === "PLAYER_TRANSPORT" && !error.readOnly && /receipt/.test(error.message));
  assert.equal(calls, 1);
});
test("reads have an absolute deadline, finite attempts and abort cancellation", async () => {
  let calls = 0;
  const start = performance.now();
  await assert.rejects(requestJSON({ url: "http://127.0.0.1:1", options: options(), timeout: 50, readOnly: true,
    request: async (_url, { signal }) => {
      calls++;
      return new Promise((resolve, reject) => signal.addEventListener("abort",
        () => reject(new Error("timeout")), { once: true }));
    } }), { code: "PLAYER_TRANSPORT", readOnly: true });
  assert.equal(calls, 1);
  assert.ok(performance.now() - start < 1000);
  calls = 0;
  const response = await requestJSON({ url: "http://127.0.0.1:1", options: options(), timeout: 2000, readOnly: true,
    request: async () => { calls++; return Response.json({ error: "busy" }, { status: 503 }); } });
  assert.equal(calls, 3); assert.equal(response.response.status, 503);
});
test("a slow forecast read keeps one attempt for the whole bound and reports an actionable timeout", async () => {
  let calls = 0;
  await assert.rejects(requestJSON({ url: "http://127.0.0.1:1", options: options(), timeout: 120, readOnly: true, action: "validate",
    request: async (_url, { signal }) => {
      calls++;
      return new Promise((resolve, reject) => signal.addEventListener("abort",
        () => reject(new Error("timeout")), { once: true }));
    } }), error => {
    assert.equal(error.code, "PLAYER_TRANSPORT"); assert.equal(error.readOnly, true);
    assert.equal(error.transport.category, "timeout"); assert.equal(error.transport.action, "validate");
    assert.equal(error.transport.limitMs, 120); assert.ok(error.transport.waitedMs >= 100);
    assert.match(error.message, /timed out/); assert.match(error.recovery, /No order was issued/);
    assert.match(error.recovery, /seal directly/);
    return true;
  });
  assert.equal(calls, 1);
  calls = 0;
  const slow = await requestJSON({ url: "http://127.0.0.1:1", options: options(), timeout: 2000, readOnly: true, action: "preview",
    request: async (_url, { signal }) => {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(signal.aborted, false);
      return Response.json({ paths: [] });
    } });
  assert.equal(calls, 1); assert.deepEqual(slow.data, { paths: [] });
});
test("connection failures are retried and categorized without implying an order", async () => {
  let calls = 0;
  await assert.rejects(requestJSON({ url: "http://127.0.0.1:1", options: options(), timeout: 2000, readOnly: true,
    request: async () => { calls++; throw Object.assign(new Error("refused"), { cause: { code: "ECONNREFUSED" } }); } }),
  error => error.transport.category === "connect" && error.transport.attempts === 3 && error.retryable === true);
  assert.equal(calls, 3);
});
test("the host skips a queued forecast whose client already disconnected", async t => {
  const fs = require("node:fs/promises"), path = require("node:path");
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "forecast-skip-"));
  const { ASSETS, digest } = require("../game-server.cjs");
  const files = Object.fromEntries(await Promise.all(ASSETS.map(async name => [name, await fs.readFile(path.resolve(name), "utf8")])));
  const build = { id: digest(files), files }, buildDir = path.join(dir, "builds", build.id);
  await fs.mkdir(buildDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(buildDir, name), content);
  await fs.writeFile(path.join(buildDir, "manifest.json"), JSON.stringify({ id: build.id, files: ASSETS }));
  const service = require("../system-service.cjs").createSystemService({ logDir: dir, captureBuild: async () => build });
  t.after(async () => { await service.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const made = await service.create({ controllers: { a: "external", b: "external" } });
  const token = made.players.a.token, plan = (await service.request(made.matchId, token)).plan;
  const gone = new AbortController(); gone.abort();
  await assert.rejects(service.request(made.matchId, token, "validate", { phase: "deployment", plan }, { signal: gone.signal }),
    error => error.code === "CLIENT_DISCONNECTED" && /No order was issued/.test(error.recovery));
  assert.ok(await service.request(made.matchId, token, "validate", { phase: "deployment", plan }));
});
