"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { fixture } = require("./runtime-service-fixture.cjs");
const engineSource = `
const clone = value => JSON.parse(JSON.stringify(value));
const game = module.exports = {
  clone, RULES: { relicCount: 1, victoryTarget: 1 },
  create() { return { rulesVersion: 21, phase: "planning", mode: "strategic", turn: 0, time: 0,
    decisionCadence: "fixed-planning", ships: [{id:"a-1",side:"a"},{id:"b-1",side:"b"}] }; },
  observe(w, side) { return { phase:w.phase, turn:w.turn, time:w.time, own:clone(w.ships.filter(s=>s.side===side)) }; },
  validateCommands() { throw new Error("host used synchronous validation"); },
  async validateSubmissionAsync() { game.started(); await game.gate; return { valid: true }; },
  async previewAsync(w) { game.started(); await game.gate; return { start:w.time, paths:[] }; },
};`;
test("forecasting retains the mutation queue but serves authenticated accepted observations for both sides", { timeout: 10000 }, async t => {
  const { instance, game, call, made } = await fixture(t, { engineSource });
  for (const action of ["validate", "preview"]) {
    let release, started;
    game.gate = new Promise(resolve => { release = resolve; });
    const entered = new Promise(resolve => { started = resolve; }); game.started = started;
    const result = call(instance, "a", action, { phase: "orders", turn: 0, command: {}, horizon: 600 });
    try {
      await entered;
      for (const side of ["a", "b"]) {
        const view = await call(instance, side);
        assert.equal(view.turn, 0); assert.equal(view.time, 0); assert.equal(view.submitted, false);
        assert.deepEqual(view.own.map(s => s.id), [`${side}-1`]);
      }
      await assert.rejects(instance.request(made.matchId, "wrong-token"), { status: 403 });
      let queued = false;
      const next = call(instance, "b", "validate", { phase: "orders", turn: 0, command: {} }).then(value => {
        queued = true; return value;
      });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(queued, false, "another forecast cannot race the accepted world's mutation queue");
      release();
      assert.equal((await next).valid, true);
      assert.deepEqual(await result, action === "validate" ? { valid: true } : { start: 0, paths: [] });
    } finally { release(); await result; }
  }
  const compared = await call(instance, "a", "preview", { turn: 0, horizon: 600,
    alternatives: [{ name: "one", command: {} }, { name: "two", command: {} }] });
  assert.deepEqual(compared.alternatives, [
    { name: "one", forecast: { start: 0, paths: [] } }, { name: "two", forecast: { start: 0, paths: [] } },
  ]);
  game.validateSubmissionAsync = async () => {
    throw Object.assign(new Error("rejected forecast"), { status: 400, code: "INVALID_COMMAND" });
  };
  await assert.rejects(call(instance, "a", "validate", { phase: "orders", turn: 0, command: {} }),
    { status: 400, code: "INVALID_COMMAND" });
  assert.equal((await call(instance, "b")).turn, 0);
});
test("a disconnected validation releases the queue for a retry of the same draft", async t => {
  const f = await fixture(t, { engineSource });
  const abort = new AbortController();
  const body = { phase: "orders", turn: 0, command: { groups: [] } };
  let entered, calls = 0;
  const first = new Promise(resolve => { entered = resolve; });
  f.game.validateSubmissionAsync = async (_world, side, command, { signal }) => {
    assert.equal(side, "a");
    assert.deepEqual(command, body.command);
    if (++calls === 1) {
      assert.equal(signal, abort.signal);
      entered();
      await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    }
    return { valid: true };
  };
  const validation = f.instance.request(f.made.matchId, f.made.players.a.token, "validate", body, { signal: abort.signal });
  const disconnected = assert.rejects(validation, { code: "CLIENT_DISCONNECTED", status: 499 });
  try {
    await Promise.race([first, validation]);
    const retry = f.call(f.instance, "a", "validate", body);
    abort.abort();
    await disconnected;
    assert.deepEqual(await retry, { valid: true });
    assert.equal(calls, 2);
    assert.equal((await f.call(f.instance, "a")).submitted, false);
  } finally { abort.abort(); }
});
test("a disconnected slow order publishes its exact rejected receipt durably without accepting or resending", async t => {
  const crypto = require("node:crypto");
  const f = await fixture(t, { engineSource });
  let release, started;
  f.game.gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  f.game.started = started;
  const issue = { code: "PREDICTED_SURFACE_IMPACT", shipId: "a-1", path: "groups[0].flight",
    message: "The public-body forecast intersects a surface." };
  f.game.validateSubmissionAsync = async () => {
    f.game.started(); await f.game.gate;
    throw Object.assign(new Error(issue.message), { code: "INVALID_COMMAND", status: 400, issues: [issue] });
  };
  const body = { turn: 0, command: { groups: [] } };
  const hash = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const abort = new AbortController();
  const submission = f.instance.request(f.made.matchId, f.made.players.a.token, "orders", body,
    { signal: abort.signal }).catch(error => error);
  try {
    await entered; abort.abort();
    assert.equal((await f.call(f.instance, "a", "receipt", { action: "orders", turn: 0, hash })).pending, true);
    release();
    assert.equal((await submission).code, "INVALID_COMMAND");
    const receipt = await f.call(f.instance, "a", "receipt", { action: "orders", turn: 0, hash });
    assert.equal(receipt.accepted, false); assert.equal(receipt.rejected, true); assert.equal(receipt.hash, hash);
    assert.deepEqual(receipt.error.issues, [issue]);
    assert.equal((await f.call(f.instance, "a")).submitted, false);
    assert.equal((await f.call(f.instance, "b", "receipt", { action: "orders", turn: 0, hash })).rejected, undefined);
    assert.equal((await f.call(f.instance, "a", "receipt", { action: "orders", turn: 0, hash: "0".repeat(64) })).rejected, undefined);
    await f.instance.close();
    const cold = f.service();
    assert.deepEqual(await f.call(cold, "a", "receipt", { action: "orders", turn: 0, hash }), receipt);
  } finally { release(); await submission; }
});
