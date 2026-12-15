"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { experimentTiming, experimentMatchOptions, runIndependentMatches, retainedGames } = require("../system-experiment-run.cjs");

test("AI experiment defaults use a 20-minute bank plus 90 seconds and respect explicit overrides", () => {
  assert.deepEqual(experimentMatchOptions().planningClock, { initialSeconds: 1200, incrementSeconds: 90 });
  assert.equal(experimentMatchOptions({ planningClock: null }).planningClock, null);
  const custom = { a: null, b: { initialSeconds: 600, incrementSeconds: 30 } };
  assert.deepEqual(experimentMatchOptions({ planningClock: custom }).planningClock, custom);
});

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
function fixture() {
  const games = ["one", "two", "three"].map(matchId => ({ matchId }));
  const states = new Map(), tasks = new Map(), stops = [], abandoned = [], events = [];
  for (const g of games) for (const side of ["a", "b"]) {
    states.set(`${g.matchId}:${side}`, { state: "playing" });
    tasks.set(`${g.matchId}:${side}`, deferred());
  }
  const finish = (key, result = "reflected", reason = "complete") => {
    states.set(key, { state: "complete", debriefStatus: "complete", terminalReason: reason });
    tasks.get(key).resolve(result);
  };
  const callbacks = {
    runPlayer: (g, side) => tasks.get(`${g.matchId}:${side}`).promise,
    readStatus: async (g, side) => ({ ...states.get(`${g.matchId}:${side}`) }),
    stopPlayer: async (g, side) => {
      const key = `${g.matchId}:${side}`; stops.push(key);
      states.set(key, { state: "debrief-pending", debriefStatus: "pending", terminalReason: "opponent_stopped" });
      return { ok: true };
    },
    finishAbandoned: async (g, side) => { abandoned.push(`${g.matchId}:${side}`); },
    report: async event => { events.push(event); },
  };
  return { games, states, tasks, stops, abandoned, events, finish, callbacks };
}
test("a missing player context closes only its own match; four unrelated captains continue", async () => {
  const f = fixture(), running = runIndependentMatches(f.games, f.callbacks);
  f.tasks.get("two:a").resolve(null);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.stops.sort(), ["two:a", "two:b"]);
  assert.deepEqual(f.abandoned, ["two:a"]);
  for (const key of ["one:a", "one:b", "three:a", "three:b"]) {
    assert.equal(f.states.get(key).state, "playing");
    f.finish(key);
  }
  f.finish("two:b", "authentic peer reflection", "opponent_stopped");
  const result = await running;
  assert.deepEqual(result.map(g => g.lifecycleComplete), [true, false, true]);
  assert.equal(result[1].players[0].result, null);
  assert.equal(result[1].players[0].state.debriefStatus, "pending");
  assert.equal(f.events.filter(e => e.type === "match-stopping").length, 1);
});
test("durable completion is authoritative even when a player returns no final text", async () => {
  const f = fixture(), running = runIndependentMatches(f.games, f.callbacks);
  for (const key of f.tasks.keys()) f.finish(key, null);
  assert.ok((await running).every(g => g.lifecycleComplete));
  assert.deepEqual(f.stops, []);
  assert.deepEqual(f.abandoned, []);
});
test("simultaneous context loss issues one match stop and keeps both reflections pending", async () => {
  const f = fixture(), running = runIndependentMatches(f.games, f.callbacks);
  f.tasks.get("two:a").resolve(null); f.tasks.get("two:b").resolve(null);
  for (const key of ["one:a", "one:b", "three:a", "three:b"]) f.finish(key);
  const result = await running;
  assert.deepEqual(f.stops.sort(), ["two:a", "two:b"]);
  assert.deepEqual(f.abandoned.sort(), ["two:a", "two:b"]);
  assert.equal(f.events.filter(e => e.type === "match-stopping").length, 1);
  assert.ok(result[1].players.every(p => p.state.debriefStatus === "pending"));
});
test("an early decision-limit closeout releases its opponent, not other matches", async () => {
  const f = fixture(), running = runIndependentMatches(f.games, f.callbacks);
  f.finish("one:a", "done", "decision_limit");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.stops, ["one:b"]);
  f.finish("one:b", "reflected", "opponent_stopped");
  for (const key of ["two:a", "two:b", "three:a", "three:b"]) f.finish(key);
  assert.ok((await running).every(g => g.lifecycleComplete));
});
test("a stop/completion race preserves genuine terminal reflection proofs", async () => {
  const f = fixture();
  f.callbacks.stopPlayer = async (g, side) => {
    f.finish(`${g.matchId}:${side}`);
    return { ok: false, code: "PHASE_OR_DEADLINE_REJECTED" };
  };
  const running = runIndependentMatches(f.games, f.callbacks);
  f.finish("one:a", "done", "decision_limit");
  for (const key of ["two:a", "two:b", "three:a", "three:b"]) f.finish(key);
  assert.ok((await running).every(g => g.lifecycleComplete));
});
test("runtime limits propagate without launching substitute captains", async () => {
  const f = fixture(), error = new Error("workflow_limit_reached");
  f.callbacks.runPlayer = async () => { throw error; };
  await assert.rejects(runIndependentMatches(f.games, f.callbacks), e => e === error);
  assert.deepEqual(f.stops, []);
});
test("failed stop requests are explicit, not successful closeouts", async () => {
  const f = fixture();
  f.callbacks.stopPlayer = async () => ({ ok: false, code: "NETWORK_FAILURE" });
  const running = runIndependentMatches(f.games, f.callbacks);
  f.finish("one:a", "done", "decision_limit");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.events.some(e => e.type === "stop-failed" && e.code === "NETWORK_FAILURE"));
  for (const key of f.tasks.keys()) if (key !== "one:a") f.finish(key);
  const result = await running;
  assert.equal(result[0].stopFailures[0].code, "NETWORK_FAILURE");
  assert.ok(result.slice(1).every(g => g.lifecycleComplete && !g.stopFailures.length));
});
test("gameplay and reflection have separate configurable finite budgets", () => {
  assert.deepEqual(experimentTiming({}, 0), {
    playDeadline: "1970-01-01T01:00:00.000Z", debriefDeadline: "1970-01-01T01:05:00.000Z",
  });
  assert.deepEqual(experimentTiming({ playMinutes: 90, debriefMinutes: 10 }, 0), {
    playDeadline: "1970-01-01T01:30:00.000Z", debriefDeadline: "1970-01-01T01:40:00.000Z",
  });
  for (const n of [0, -1, NaN, Infinity, 1.5])
    assert.throws(() => experimentTiming({ playMinutes: n }));
  assert.throws(() => experimentTiming({ debriefMinutes: 0 }));
  assert.throws(() => experimentTiming({}, Infinity));
});
test("the controller requires explicit, unique identities and lifecycle adapters", async () => {
  const f = fixture();
  await assert.rejects(runIndependentMatches([{ matchId: "same" }, { matchId: "same" }], f.callbacks), /distinct/);
  await assert.rejects(runIndependentMatches(f.games, { ...f.callbacks, report: undefined }), /callbacks/);
});
test("replacement retains unaffected match identities without mutating their archives", () => {
  const games = [1, 2, 3].map(slot => Object.freeze({ slot, matchId: `original-${slot}` }));
  const retained = retainedGames(Object.freeze(games), [2]);
  assert.deepEqual(retained.map(g => g.matchId), ["original-1", "original-3"]);
  assert.equal(retained[0], games[0]);
  for (const slots of [[], [2, 2], [4], ["2"], null])
    assert.throws(() => retainedGames(games, slots), /distinct existing/);
});
