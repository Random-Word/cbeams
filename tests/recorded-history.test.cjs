"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { createRecordedHistory, RESPONSE_BYTES } = require("../recorded-history.cjs");
const { createGameServer } = require("../game-server.cjs");
const root = path.resolve(__dirname, "..");
async function area(t, cleanup = true) {
  const dir = path.join(root, ".test-work", "history-test-" + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (cleanup) t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
async function observation(read, sequence) {
  let result = await read({ sequence }), totalBytes = 0;
  const fields = new Map();
  while (true) {
    totalBytes += Buffer.byteLength(JSON.stringify(result));
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= RESPONSE_BYTES);
    const parts = fields.get(result.field) || [];
    assert.equal(parts.reduce((n, bytes) => n + bytes.length, 0), result.offset);
    parts.push(Buffer.from(result.data, "base64")); fields.set(result.field, parts);
    if (!result.nextCursor) break;
    result = await read({ cursor: result.nextCursor });
  }
  const value = Object.fromEntries([...fields].map(([field, parts]) => [field, JSON.parse(Buffer.concat(parts).toString())]));
  return { value, totalBytes };
}
test("history exact field pages preserve epochs, deduplicate content, bound replies and never interpolate", async t => {
  const dir = await area(t), history = createRecordedHistory({ directory: dir });
  t.after(() => history.close());
  const evidence = Array.from({ length: 3000 }, (_, i) => ({ id: `own-e${i}`, originEpoch: 1, arrivalEpoch: 2, text: "☄".repeat(20) }));
  const first = { time: 10, turn: 1, own: ["a-only"], evidence, future: null,
    message: "x".repeat(4095) + "🚀".repeat(3000) };
  history.record({ identity: "b1", time: 10, turn: 1, phase: "planning", observation: first });
  await history.flush();
  const before = history.coverage();
  assert.equal(before.logicalBytes, Buffer.byteLength(JSON.stringify(first)));
  history.record({ identity: "b2", time: 20, turn: 2, phase: "planning",
    observation: { ...first, time: 20, turn: 2, future: { originEpoch: 1, arrivalEpoch: 19, availableAt: 20 } } });
  await history.flush();
  const after = history.coverage();
  const storedFiles = (await fs.readdir(path.join(dir, "accepted"))).filter(name => name !== "index.json");
  const physicalBytes = (await Promise.all(storedFiles.map(async name =>
    (await fs.stat(path.join(dir, "accepted", name))).size))).reduce((a, b) => a + b, 0);
  assert.equal(after.storageBytes, physicalBytes, "write measurements match actual page file lengths");
  assert.ok(after.storageBytes - before.storageBytes < 4000, "unchanged evidence chunks are reused, not copied with the next boundary");
  const selected = await history.read({ asOf: 19 });
  assert.equal(selected.samples[0].availableAt, 10);
  const restored = await observation(q => history.read(q), selected.samples[0].sequence);
  assert.deepEqual(restored.value, first);
  const later = await observation(q => history.read(q), 1);
  assert.equal(later.value.future.originEpoch, 1); assert.equal(later.value.future.availableAt, 20);
  assert.equal((await history.read({ asOf: 9 })).samples.length, 0);
  for (let i = 0; i < 20; i++) {
    await history.read();
    history.record({ identity: "b2", time: 20, turn: 2, phase: "planning", observation: first });
  }
  assert.equal(history.coverage().storageBytes, after.storageBytes);
  assert.equal(history.coverage().samples, 2);
  history.record({ identity: "b3", time: 20, turn: 2, phase: "planning", observation: first });
  await history.flush();
  assert.equal((await history.read({ asOf: 20 })).samples[0].sequence, 2, "same-epoch accepted IDs stay distinct");
  assert.equal((await history.read({ limit: 1 })).nextAfter, 0);
  assert.equal((await history.read({ after: 0, limit: 1 })).samples[0].sequence, 1);
  for (const query of [{ from: 2, to: 1 }, { asOf: NaN }, { limit: 33 }, { side: "b" }, { cursor: "../x" },
    { cursor: "e30" }, { sequence: -1 }, { from: 0, sequence: 1 }])
    await assert.rejects(history.read(query), error => error.code.startsWith("HISTORY_"));
  const peer = createRecordedHistory({ directory: path.join(dir, "peer") });
  t.after(() => peer.close());
  const page = await history.read({ sequence: 0 });
  await assert.rejects(peer.read({ cursor: page.nextCursor }), { code: "HISTORY_CURSOR" });
  await fs.writeFile(path.join(dir, "accepted", page.hash + ".json"), "corrupt");
  await assert.rejects(history.read({ sequence: 0 }), { code: "HISTORY_CORRUPT" });
});
test("history pending, write errors, finite queue/storage/node caps and overflow remain explicit", async t => {
  const dir = await area(t); let release;
  const gate = new Promise(resolve => { release = resolve; });
  const history = createRecordedHistory({ directory: dir, limits: { maxBoundaries: 2, maxPendingBytes: 1024 },
    async writeBlob() { await gate; throw new Error("synthetic private writer failure"); } });
  t.after(() => history.close());
  history.record({ identity: "one", time: 1, turn: 0, phase: "planning", observation: { private: "a" } });
  assert.equal(history.coverage().pending, 1);
  await assert.rejects(history.read({ sequence: 0 }), { code: "HISTORY_PENDING" });
  history.record({ identity: "two", time: 2, turn: 1, phase: "planning", observation: { private: "x".repeat(2000) } });
  assert.equal((await history.read()).samples[1].error.code, "HISTORY_CAPACITY");
  release(); await history.flush();
  assert.equal(history.coverage().lastWriteError.code, "HISTORY_WRITE_FAILED");
  assert.equal(history.coverage().pendingBytes, 0);
  await assert.rejects(history.read({ sequence: 0 }), { code: "HISTORY_GAP" });
  for (let n = 3; n < 100; n++)
    history.record({ identity: `id${n}`, time: n, turn: n, phase: "planning", observation: {} });
  assert.equal(history.coverage().samples, 2);
  assert.equal(history.coverage().overflow.count, 97);
  for (const limits of [{ maxSnapshotBytes: 20 }, { maxNodes: 2 }, { maxStorageBytes: 2 }]) {
    const capped = createRecordedHistory({ directory: path.join(dir, crypto.randomUUID()), limits });
    capped.record({ identity: "cap", time: 1, turn: 0, phase: "planning", observation: { evidence: ["abc".repeat(50), 1, 2] } });
    await capped.flush();
    assert.equal(capped.coverage().gaps, 1);
    await assert.rejects(capped.read({ sequence: 0 }), { code: "HISTORY_GAP" });
    await capped.close();
  }
});
test("an interrupted page write cannot become a success-shaped recording on EEXIST retry", async t => {
  const dir = await area(t), history = createRecordedHistory({ directory: dir });
  t.after(() => history.close());
  const original = fs.writeFile;
  let injected = false;
  fs.writeFile = async (filename, bytes, options) => {
    if (!injected && String(filename).startsWith(dir)) {
      injected = true; await original(filename, bytes.subarray(0, 1), options);
      throw Object.assign(new Error("interrupted synthetic writer"), { code: "EIO" });
    }
    return original(filename, bytes, options);
  };
  try {
    history.record({ identity: "one", time: 1, turn: 0, phase: "planning", observation: { own: "exact-private-data" } });
    await history.flush();
  } finally { fs.writeFile = original; }
  history.record({ identity: "two", time: 2, turn: 1, phase: "planning", observation: { own: "exact-private-data" } });
  await history.flush();
  assert.equal(history.coverage().gaps, 2);
  assert.equal(history.coverage().recorded, 0);
  assert.equal(history.coverage().storageBytes, 0);
  assert.ok(history.coverage().storageReservedBytes > 0, "failed/partial writes do not reclaim disk credits");
  await assert.rejects(history.read({ sequence: 1 }), { code: "HISTORY_GAP" });
});
const fixtureSource = `
"use strict";
const clone = value => JSON.parse(JSON.stringify(value));
const hooks = {};
module.exports = { hooks, clone, RULES:{relicCount:1,victoryTarget:1},
  create(seed, relicSeed, options) { return {seed,relicSeed,time:0,turn:0,phase:"deployment",mode:"strategic",
    decisionCadence:options.decisionCadence,plans:{a:null,b:null}, evidence:{a:[],b:[]}}; },
  observe(w,side) { return {time:w.time,turn:w.turn,phase:w.phase,mode:w.mode,plan:{marker:side},
    own:[{id:side+"-1"}],evidence:clone(w.evidence[side])}; },
  validateDeployment(w,side,plan) { if(plan.invalid) throw Object.assign(new Error("invalid plan"),{status:400}); },
  deploy(w,side,plan) { w.plans[side]=clone(plan); if(w.plans.a&&w.plans.b) w.phase="planning"; },
  validateCommands(w,side,command) { if(command.invalid) throw Object.assign(new Error("invalid command"),{status:400}); },
  applyCommands() {},
  commandLimits() { return {defaultDuration:600}; },
  async advance(w,duration) { w.time+=duration; w.evidence.a.push({id:"a-delivered-"+w.turn,originEpoch:1,
      observationEpoch:2,arrivalEpoch:w.time,availableAt:w.time});
    w.evidence.b.push({id:"b-private-"+w.turn,originEpoch:0,arrivalEpoch:w.time,availableAt:w.time});
    hooks.started?.(); if(hooks.wait) await hooks.wait;
    if(hooks.fail) throw new Error("synthetic rejected execution");
    w.turn++; },
};`;
async function httpFixture(t, { blocked = false } = {}) {
  const dir = await area(t, false), fixture = path.join(dir, "source"), logs = path.join(dir, "logs");
  let server, url;
  await fs.mkdir(fixture, { recursive: true });
  await fs.writeFile(path.join(fixture, "system-model.js"), fixtureSource);
  const model = require(path.join(fixture, "system-model.js"));
  if (blocked) {
    await fs.mkdir(logs, { recursive: true }); await fs.writeFile(path.join(logs, "recorded-history"), "blocked");
  }
  server = createGameServer({ logDir: logs, systemModel: model, liveReplay: false });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    try { await server.shutdown(); } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
  const html = await (await fetch(url + "/system.html")).text();
  const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const response = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
    body: JSON.stringify({ seed: 1573, controllers: { a: "external", b: "external" },
      decisionCadence: "fixed-planning" }) });
  const made = await response.json();
  assert.equal(response.status, 201, JSON.stringify(made));
  const call = async (side, route = "", body, extraHeaders = {}) => {
    if (body?.command && ["orders", "validate"].includes(route))
      body = { ...body, command: require("./helpers/ship-orders.cjs").continueUnchanged((await call(side)).value, body.command) };
    const res = await fetch(`${url}/api/system/matches/${made.matchId}${route ? "/" + route : ""}`, {
      method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${made.players[side].token}`,
        "Content-Type": "application/json", ...extraHeaders }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text(); assert.ok(Buffer.byteLength(text) <= (route.startsWith("history") ? RESPONSE_BYTES : 32 * 1024 * 1024));
    return { status: res.status, value: JSON.parse(text) };
  };
  const read = async (query, side = "a") => {
    const res = await call(side, "history?" + new URLSearchParams(query));
    assert.equal(res.status, 200, JSON.stringify(res.value)); return res.value;
  };
  async function settled(side = "a") {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const value = await read({}, side);
      if (!value.coverage.pending) return value;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail("history writer did not settle");
  }
  return { server, url, made, call, read, settled, logs, model };
}
test("actual HTTP classic lifecycle keeps accepted own history across page reload, never resolving or rolled-back evidence", async t => {
  const { call, read, settled, model, made, url } = await httpFixture(t);
  let index = await settled(); assert.equal(index.samples.length, 1);
  const original = await observation(read, 0);
  assert.deepEqual(original.value.evidence, []);
  for (const side of ["a", "b"]) assert.equal((await call(side, "deploy", { plan: { marker: side } })).status, 200);
  index = await settled(); assert.equal(index.samples.length, 3);
  assert.equal((await call("a", "orders", { turn: 0, command: { invalid: true } })).status, 400);
  assert.equal((await settled()).coverage.samples, 3);
  let start;
  const started = new Promise(resolve => { start = resolve; });
  let release; model.hooks.wait = new Promise(resolve => { release = resolve; }); model.hooks.started = start;
  assert.equal((await call("a", "orders", { turn: 0, command: { duration: 600 } })).status, 200);
  assert.equal((await call("b", "orders", { turn: 0, command: { duration: 600 } })).value.resolving, true);
  await started;
  for (let n = 0; n < 8; n++) {
    assert.equal((await call("a")).value.time, 0);
    assert.equal((await read({})).coverage.samples, 3);
  }
  assert.deepEqual((await observation(read, 2)).value.evidence, []);
  release();
  let deadline = Date.now() + 10000;
  for (let view; ((view = (await call("a")).value).resolving || view.saved === false) && Date.now() < deadline;)
    await new Promise(r => setTimeout(r, 5));
  assert.equal((await call("a")).value.resolving, false, "accepted save publication must finish");
  assert.equal((await call("a")).value.saved, true, "accepted history is recorded after durable save");
  index = await settled(); assert.equal(index.samples.length, 4); assert.equal(index.samples[3].availableAt, 600);
  const latest = await observation(read, 3);
  assert.equal(latest.value.evidence[0].originEpoch, 1);
  assert.equal(latest.value.evidence[0].availableAt, 600);
  assert.doesNotMatch(JSON.stringify(latest), /b-private/);
  assert.equal((await read({ asOf: 599 })).samples.at(-1).sequence, 2);
  const reload = await fetch(`${url}/api/system/matches/${made.matchId}/history?sequence=3`,
    { headers: { Authorization: `Bearer ${made.players.a.token}` } });
  assert.equal(reload.status, 200); assert.equal((await reload.json()).coverage.sessionId, index.coverage.sessionId);
  await settled("b");
  const peerPage = await call("b", "history?sequence=3");
  assert.equal(peerPage.status, 200);
  const ownPage = await read({ sequence: 3 });
  assert.equal((await call("b", "history?cursor=" + ownPage.nextCursor)).status, 400);
  assert.equal((await call("a", "history", undefined, { Authorization: "Bearer wrong" })).status, 403);
  assert.equal((await call("a", "history", undefined, { Origin: "https://other.invalid" })).status, 403);
  for (const query of ["cursor=..", "from=2&to=1", "limit=33", "asOf=NaN", "side=b", "from=1&from=2", "sequence=999", "cursor=%2Fetc"])
    assert.ok((await call("a", "history?" + query)).status >= 400, query);
  const cost = (await settled()).coverage.storageBytes;
  for (let n = 0; n < 5; n++) await call("a");
  assert.equal((await read({})).coverage.storageBytes, cost);
  model.hooks.fail = true; delete model.hooks.wait; delete model.hooks.started;
  await call("a", "orders", { turn: 1, command: { duration: 600 } });
  await call("b", "orders", { turn: 1, command: { duration: 600 } });
  deadline = Date.now() + 10000;
  while ((await call("a")).value.resolving && Date.now() < deadline) await new Promise(r => setTimeout(r, 5));
  assert.equal((await call("a")).value.time, 600);
  assert.equal((await settled()).coverage.samples, 4);
  assert.deepEqual((await observation(read, 3)).value, latest.value);
});
test("actual HTTP save failure is visible as history gaps without changing accepted game creation", async t => {
  const { call, settled } = await httpFixture(t, { blocked: true });
  const index = await settled();
  assert.equal(index.samples[0].status, "gap");
  assert.equal(index.coverage.lastWriteError.code, "HISTORY_WRITE_FAILED");
  const missing = await call("a", "history?sequence=0");
  assert.equal(missing.status, 503); assert.equal(missing.value.code, "HISTORY_GAP");
  assert.equal((await call("a")).status, 200);
});
