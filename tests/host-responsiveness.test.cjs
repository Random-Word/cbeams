"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), http = require("node:http");
const { fixture } = require("./runtime-service-fixture.cjs");
const { cloneJSONAsync } = require("../json-snapshot.js");
const { hashJSONAsync } = require("../json-hash.cjs");
const { setTimeout: sleep } = require("node:timers/promises");

async function endpoint(t, f) {
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
      const value = await f.instance.request(f.made.matchId, req.headers.authorization,
        req.url.slice(1) || undefined, body, { nonblockingLoad: true });
      res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(value));
    } catch (error) {
      res.writeHead(error.status || 500); res.end(JSON.stringify({ code: error.code }));
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return async (side, action = "", body) => {
    const start = performance.now(), response = await fetch(`http://127.0.0.1:${server.address().port}/${action}`, {
      method: body ? "POST" : "GET", headers: { authorization: f.made.players[side].token },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, 200);
    return { data: await response.json(), ms: performance.now() - start };
  };
}
test("HTTP observations, inspection and own receipts bypass long forecasts and resolving work", { timeout: 20000 }, async t => {
  const f = await fixture(t), read = await endpoint(t, f);
  for (const phase of ["validate", "preview", "resolution"]) {
    let release, started;
    const gate = new Promise(resolve => { release = resolve; }), entered = new Promise(resolve => { started = resolve; });
    const wait = async () => { started(); await gate; return { valid: true, paths: [] }; };
    f.game.validateSubmissionAsync = phase === "resolution" ? async () => ({ valid: true }) : wait;
    f.game.previewAsync = wait;
    if (phase === "resolution") {
      f.game.advance = async w => { started(); w.time = 300; await gate; w.time = 600; w.turn++; };
      await f.call(f.instance, "a", "orders", { turn: 0, command: {} });
    }
    const job = phase === "resolution" ? f.call(f.instance, "b", "orders", { turn: 0, command: {} }) :
      f.call(f.instance, "a", phase, { phase: "orders", turn: 0, command: {}, horizon: 600 });
    try {
      await entered;
      const reads = (async () => {
        const samples = [];
        for (let i = 0; i < 10; i++) {
          const own = await read(i % 2 ? "a" : "b");
          assert.equal(own.data.time, 0, "never publish partial resolving geometry");
          const inspected = await read("b", "inspect", { kind: "ship", id: "b-1" });
          assert.equal(inspected.data.id, "b-1");
          const receipt = await read("b", "receipt", { action: "orders", turn: 0 });
          assert.equal(receipt.data.accepted, phase === "resolution");
          samples.push(own.ms, inspected.ms, receipt.ms);
        }
        return samples;
      })();
      const samples = await Promise.race([reads, sleep(1500).then(() => null)]);
      assert.ok(samples, `${phase} blocked read-only HTTP requests behind its mutation queue`);
      assert.ok(Math.max(...samples) < 1000);
      t.diagnostic(`${phase}: ${samples.length} HTTP reads, max ${Math.max(...samples).toFixed(1)} ms`);
      await assert.rejects(f.instance.request(f.made.matchId, "wrong", "receipt", { action: "orders", turn: 0 }), { status: 403 });
    } finally { release(); await job; }
    if (phase === "resolution") await f.settled(f.instance);
  }
});
test("large host snapshots, planning copies and complete-state hashes yield without changing JSON bytes", { timeout: 20000 }, async t => {
  const shared = { source: "retained", x: 1.25, empty: undefined, bad: NaN, zero: -0 };
  const value = { journal: Array(120000).fill(shared) };
  const expected = JSON.stringify(value);
  let ticks = 0, last = performance.now(), maxGap = 0;
  const timer = setInterval(() => {
    const now = performance.now(); ticks++; maxGap = Math.max(maxGap, now - last); last = now;
  }, 5);
  try {
    const copy = await cloneJSONAsync(value);
    assert.ok(ticks > 2, "copying must yield during traversal, not only after completing it");
    const beforeHash = ticks, actual = await hashJSONAsync(copy);
    assert.ok(ticks > beforeHash + 2, "hashing must yield during traversal");
    assert.equal(JSON.stringify(copy), expected);
    assert.equal(actual, require("node:crypto").createHash("sha256").update(expected).digest("hex"));
    assert.ok(maxGap < 1000);
    t.diagnostic(`snapshot/hash timer max gap ${maxGap.toFixed(1)} ms`);
  } finally { clearInterval(timer); }
});
test("a receipt cannot claim rejection while the original mutation is still forecasting", async t => {
  const f = await fixture(t);
  let release, started;
  const gate = new Promise(resolve => { release = resolve; }), entered = new Promise(resolve => { started = resolve; });
  f.game.validateSubmissionAsync = async () => { started(); await gate; return { valid: true }; };
  const job = f.call(f.instance, "a", "orders", { turn: 0, command: {} });
  try {
    await entered;
    const receipt = await f.call(f.instance, "a", "receipt", { action: "orders", turn: 0 });
    assert.equal(receipt.accepted, false); assert.equal(receipt.pending, true);
    assert.equal((await f.call(f.instance, "b", "receipt", { action: "orders", turn: 0 })).pending, undefined);
  } finally { release(); await job; }
  assert.equal((await f.call(f.instance, "a", "receipt", { action: "orders", turn: 0 })).accepted, true);
});
test("a queued mutation is also pending, never a negative receipt authorizing a replacement", async t => {
  const f = await fixture(t);
  let release, started;
  const gate = new Promise(resolve => { release = resolve; }), entered = new Promise(resolve => { started = resolve; });
  f.game.previewAsync = async () => { started(); await gate; return { paths: [] }; };
  const preview = f.call(f.instance, "b", "preview", { turn: 0, command: {}, horizon: 600 });
  await entered;
  const mutation = f.call(f.instance, "a", "orders", { turn: 0, command: {} });
  try {
    const receipt = await f.call(f.instance, "a", "receipt", { action: "orders", turn: 0 });
    assert.equal(receipt.accepted, false); assert.equal(receipt.pending, true);
  } finally { release(); await Promise.all([preview, mutation]); }
  assert.equal((await f.call(f.instance, "a", "receipt", { action: "orders", turn: 0 })).accepted, true);
});
test("specific continuation feedback survives restart without exposing the other side's trigger", async t => {
  const f = await fixture(t), observe = f.game.observe;
  f.game.observe = (w, side) => ({ ...observe(w, side), decisionCadence: w.decisionCadence,
    ...(w.lastAdvance ? { rollout: f.game.clone(w.lastAdvance) } : {}) });
  f.game.advance = async (w, seconds, officers) => {
    officers?.onContinuationStop?.({ turn: w.turn, time: w.time + 600,
      causes: [{ side: "a", reason: "new-contact", message: "New delivered contacts qualified as enemy.", count: 2 }] });
    w.lastAdvance = { agreedDuration: 1800, actualDuration: 600, causes: [{ reason: "planning-boundary" }] };
    w.time += 600; w.turn++;
  };
  await f.turn(f.instance);
  // One owner per save: close the first host before restarting.
  for (const restart of [false, true]) {
    if (restart) await f.instance.close();
    const service = restart ? f.service() : f.instance;
    const own = await f.call(service, "a"), other = await f.call(service, "b");
    assert.equal(own.rollout.causes[0].reason, "new-contact");
    assert.equal(own.rollout.causes[0].count, 2);
    assert.equal(other.rollout.causes[0].reason, "other-side-decision");
    assert.equal(JSON.stringify(other).includes("new-contact"), false);
  }
});
