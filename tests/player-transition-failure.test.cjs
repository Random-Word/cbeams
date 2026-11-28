"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const path = require("node:path"), crypto = require("node:crypto");
const { initialize, playerRuntime, recovery } = require("../system-acp-player.cjs");
const { readJSON, atomicJSON } = require("../durable-store.cjs");
async function fixture(t, { failed = true, pending = false, accepted = false } = {}) {
  const dir = path.resolve(".test-work", "transition-failure-" + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true, mode: 0o700 }); t.after(() => fs.rm(dir, { recursive: true }));
  const player = { matchId: crypto.randomUUID(), side: "a", url: "http://127.0.0.1:1", token: "test-only" };
  const credential = path.join(dir, "own.json"), controller = path.join(dir, "controller");
  await atomicJSON(credential, player); await initialize({ dir: controller, playerFile: credential, model: "test", provider: "sdk" });
  const stateFile = path.join(controller, "state.json"), state = await readJSON(stateFile);
  state.sessionId = "retained-original";
  state.lastReceipt = { action: "orders", turn: 3, hash: "previous-receipt" };
  state.draft = { id: "retained-draft", input: { command: {} } };
  if (pending) {
    const body = { turn: 4, command: {} };
    state.pending = { action: "orders", body, hash: crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex") };
  }
  await atomicJSON(stateFile, state);
  const observation = { matchId: player.matchId, side: "a", buildId: "pinned-build", phase: "planning",
    turn: 4, time: 2400, submitted: true, resolving: false, own: [],
    ...(failed ? { transitionFailure: { code: "SAVE_RESTORE_FAILED", cause: 1,
      message: "private provider prose must not enter lastError", recovery: "untrusted host prose" } } : {}) };
  const requests = [], runtime = playerRuntime(controller, { provider: {
    run: async () => assert.fail("No provider/session invocation is permitted on a sealed failed observation"),
  }, request: async (url, options) => {
    requests.push({ url, method: options.method });
    if (url.endsWith("/receipt")) return Response.json({ accepted, hash: state.pending.hash });
    assert.equal(options.method, "GET", "Never retry a mutation after a delivered transition failure.");
    return Response.json(observation);
  } });
  t.after(() => runtime.close());
  return { runtime, state, controller, observation, requests };
}
test("delivered worker failure blocks before sealed waiting; repeated steps do not poll or invoke providers", async t => {
  const f = await fixture(t), result = await f.runtime.step();
  assert.equal(result.phase, "blocked"); assert.equal(result.nextAttemptAt, 0);
  assert.equal(result.lastError.code, "PLAYER_ENGINE_FAILED");
  assert.deepEqual(result.lastError.transitionFailure, { code: "SAVE_RESTORE_FAILED", cause: 1 });
  assert.match(result.lastError.recovery, /Host\/operator recovery/);
  assert.equal(JSON.stringify(result.lastError).includes("private provider prose"), false);
  assert.deepEqual(result.lastReceipt, f.state.lastReceipt); assert.deepEqual(result.draft, f.state.draft);
  assert.equal(result.sessionId, "retained-original");
  assert.deepEqual(await readJSON(path.join(f.controller, "observation.json")), f.observation);
  assert.equal((await f.runtime.step()).phase, "blocked"); assert.equal(f.requests.length, 1);
  assert.equal(recovery({ code: "PLAYER_ENGINE_FAILED" }), "blocked");
  await assert.rejects(fs.access(path.join(f.controller, "debrief.json")), { code: "ENOENT" });
});
test("uncertain pending mutation stays journalled when receipt is absent and observation reports failure", async t => {
  const f = await fixture(t, { pending: true }), result = await f.runtime.step();
  assert.equal(result.phase, "blocked"); assert.deepEqual(result.pending, f.state.pending);
  assert.deepEqual(result.lastReceipt, f.state.lastReceipt);
  assert.equal(f.requests.length, 2);
  assert.ok(f.requests[0].url.endsWith("/receipt")); assert.equal(f.requests[1].method, "GET");
});
test("definite matching receipt can reconcile before failure without resubmission", async t => {
  const f = await fixture(t, { pending: true, accepted: true }), result = await f.runtime.step();
  assert.equal(result.phase, "blocked"); assert.equal(result.pending, null);
  assert.equal(result.lastReceipt.hash, f.state.pending.hash);
  assert.equal(f.requests.length, 2); assert.equal(f.requests.filter(row => row.method === "POST").length, 1);
});
test("ordinary submitted boundary without failure retains normal waiting behavior", async t => {
  const f = await fixture(t, { failed: false }), result = await f.runtime.step();
  assert.equal(result.phase, "waiting"); assert.equal(result.lastError, null);
  assert.equal(f.requests.length, 1); assert.deepEqual(result.lastReceipt, f.state.lastReceipt);
});
