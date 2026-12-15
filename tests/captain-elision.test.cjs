"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js");
const Fleet = require("../fleet-intelligence.js");

function fixture() {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, capture: 1 };
    S.deploy(w, side, plan);
  }
  return w;
}
const runtime = options => Object.assign(C.createRuntime(options), { turn: 0 });
// A distinct strategy object executes the previous, fully recorded path.
const recorded = { ...C.algorithms };
const watch = { verbs: [], points: [], escalations: [], decisionSeconds: 30 };
function decisionEvidence(w, side) {
  const view = S.observe(w, side);
  for (const ship of view.own) if (ship.captain?.lastDecision?.decision?.kind === "continue")
    delete ship.captain.lastDecision.requestHash;
  return view;
}

test("inert continuations preserve private output but never dispatch or record review receipts", async () => {
  const w = fixture(), before = S.clone(w), timing = [];
  const fast = runtime({ record() { assert.fail("An inert review must not write a receipt."); },
    onTiming(value) { timing.push(value); } });
  const slow = runtime({ strategy: recorded });
  for (const at of [0, 30, 60]) {
    w.time = before.time = at;
    for (const world of [w, before]) world.ships[0].flightRevision = at;
    await C.review(w, S, fast); await C.review(before, S, slow);
    for (const side of ["a", "b"]) assert.deepEqual(decisionEvidence(w, side), decisionEvidence(before, side));
    for (let i = 0; i < w.ships.length; i++)
      assert.deepEqual(w.ships[i].captainReview, before.ships[i].captainReview);
  }
  assert.equal(fast.entries.length, 0);
  assert.equal(w.captainLog, undefined);
  assert.ok(slow.entries.length >= 4);
  assert.ok(slow.entries.every(entry => typeof entry.requestHash === "string"));
  assert.equal(Object.hasOwn(w.ships[0].captain.lastDecision, "requestHash"), false);
  assert.equal(timing.reduce((sum, value) => sum + value.reviews, 0), 0);
  assert.equal(timing.reduce((sum, value) => sum + value.elidedReviews, 0), slow.entries.length);
  const replay = fixture();
  for (const at of [0, 30, 60]) {
    replay.time = at; replay.ships[0].flightRevision = at;
    await C.review(replay, S, runtime({ replay: true, entries: [] }));
  }
  Fleet.settleBubbles(replay);
  assert.deepEqual(replay, w);
});

test("quiet builtin reviews with delegated authority regenerate without an unused recording", async () => {
  const live = fixture();
  C.assign(live.ships[0], { ...C.standingOrders(), authority: { flightModes: ["coast"], systems: [] } });
  const replay = S.clone(live);
  const r = runtime({ record() { assert.fail("A quiet builtin review has no dispatch to record."); } });
  await C.review(live, S, r);
  assert.deepEqual(r.entries, []);
  await C.review(replay, S, runtime({ replay: true, entries: r.entries }));
  assert.deepEqual(replay, live);
});

test("first damage, worsening severity, failure, capability, cargo, proximity and surface alerts retain effects and clocks", async () => {
  const w = fixture(), ship = w.ships[0];
  ship.captain.program.reactions = { proximity:
    { range: 100, horizon: 30, maxAge: 60, includeUnknown: false } };
  w.turnReport = { startTime: 0, endTime: 0, sides: Object.fromEntries(["a", "b"].map(side =>
    [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  const before = S.clone(w), fast = runtime(), slow = runtime({ strategy: recorded });
  const edits = [
    () => {},
    ship => { ship.inventory[0].hp -= .1; },
    ship => { for (const m of ship.inventory) m.hp *= .4; },
    ship => { for (const m of ship.inventory.filter(m => m.type === "drive")) m.hp = 0; },
    ship => { ship.flightProgress = { status: "failed" }; },
    (ship, world) => { Object.assign(world.relics[0], { kind: "carried",
      moduleId: ship.inventory.find(m => m.type === "capture").id, carrierId: ship.id }); },
    (ship, world) => { Fleet.receive(world, ship, { id: "incoming", kind: "contact", originId: ship.id,
      observedAt: 6, sentAt: 6, data: {
      id: "incoming", kind: "track", layer: ship.layer, x: ship.x + 50, y: ship.y,
      vx: ship.vx, vy: ship.vy, epoch: 6 } }); },
    (ship, world) => { const body = world.bodies.find(b => !b.parentId), pose = S.bodyPose(world.bodies, body.id, 7);
      Object.assign(ship, { layer: 0, x: pose.x + body.radius + 100, y: pose.y, vx: pose.vx - 20, vy: pose.vy }); },
    () => {},
  ];
  for (const [at, edit] of edits.entries()) {
    for (const world of [w, before]) { world.time = at; edit(world.ships[0], world); }
    await C.review(w, S, fast); await C.review(before, S, slow);
    for (const side of ["a", "b"]) assert.deepEqual(decisionEvidence(w, side), decisionEvidence(before, side));
    assert.deepEqual(w.ships[0].captainReview, before.ships[0].captainReview);
  }
  const alerts = w.events.filter(e => e.type === "captain-alert");
  assert.ok(alerts.filter(e => e.alert.event === "damage").length >= 2);
  for (const event of ["capability-lost", "flight-failed", "cargo", "threat-proximity", "navigation-danger"])
    assert.ok(alerts.some(e => e.alert.event === event), event);
  assert.equal(S.observe(w, "b").events.some(e => e.type === "captain-alert"), false);
  assert.equal(w.turnReport.sides.a.counts["captain-alert"], alerts.length);
  assert.equal(w.turnReport.sides.b.counts["captain-alert"], undefined);
  assert.equal(fast.entries.length, 0);
});

test("watch, prepared response or any delegated authority resumes receipts only for the changed hull", async () => {
  const programs = [
    { watch },
    { responses: [{ id: "coast", when: "orders", description: "Retain coast.", orders: { flight: { mode: "coast" } } }] },
    ...["moduleMissions", "amendOrders", "communicate", "separate"].map(key =>
      ({ authority: { ...C.standingOrders().authority, [key]: true } })),
    { authority: { flightModes: ["coast"], systems: [] } },
    { authority: { flightModes: [], systems: ["laser"] } },
  ];
  for (const patch of programs) {
    const w = fixture(), r = runtime();
    await C.review(w, S, r); assert.equal(r.entries.length, 0);
    w.turn++; r.turn++; C.assign(w.ships[0], { ...C.standingOrders(), ...patch });
    await C.review(w, S, r);
    assert.equal(r.entries.length, 1);
    assert.equal(r.entries[0].shipId, w.ships[0].id);
  }
});

test("provider strategies, even impersonating the built-in identity, are never elided; replay requires their receipts", async () => {
  const w = fixture(); let calls = 0;
  const strategy = { ...C.algorithms, async decide(packet) { calls++; return C.algorithms.decide(packet); } };
  const r = runtime({ strategy });
  await C.review(w, S, r);
  assert.equal(calls, w.ships.length); assert.equal(r.entries.length, w.ships.length);
  assert.ok(r.entries.every(entry => typeof entry.requestHash === "string"));
  const replay = fixture();
  await C.review(replay, S, runtime({ replay: true, entries: r.entries }));
  assert.deepEqual(replay, w);
  await assert.rejects(C.review(fixture(), S, runtime({ replay: true, entries: [],
    recordedStrategy: { id: "provider", version: "1" } })), { code: "CAPTAIN_REPLAY" });
  await assert.rejects(C.review(fixture(), S, runtime({ replay: true, entries: [],
    recordedStrategy: { id: "standing-orders", version: "1", builtin: false } })), { code: "CAPTAIN_REPLAY" });
});

test("watch-absent reviews with both recorders hash only dispatched packets and retain material alerts", async () => {
  const Module = require("node:module"), fs = require("node:fs");
  const filename = require.resolve("../captain-model.js"), nativeRequire = Module.createRequire(filename);
  const json = nativeRequire("./json-snapshot.js"), mod = new Module(filename, module);
  let packetHashes = 0, calls = 0;
  mod.filename = filename;
  mod.require = id => id === "./json-snapshot.js" ? { ...json, hashValue(value) {
    if (value?.version === 1 && value.own && Array.isArray(value.actions)) packetHashes++;
    return json.hashValue(value);
  } } : nativeRequire(id);
  mod._compile(fs.readFileSync(filename, "utf8"), filename);
  const Captains = mod.exports, w = fixture(), [ship] = w.ships, journal = [], recorded = [];
  const strategy = { id: "watch-route-test", version: "1", async decide(packet) {
    assert.ok(Object.isFrozen(packet));
    calls++;
    return { kind: "continue" };
  } };
  require("../officer-watch-policy.cjs").registerFirstPartyDecider(strategy.decide, { choice: true, conversation: false });
  const runtime = Object.assign(Captains.createRuntime({ strategy,
    recordProvider: async entries => journal.push(...entries), record: async entries => recorded.push(...entries) }), { turn: 0 });
  await Captains.review(w, S, runtime);
  const initialRows = w.captainLog.length;
  for (const at of [.5, 1, 1.5, 2]) {
    w.time = at;
    ship.captain.program.reviewSeconds = .5;
    ship.flightRevision = at; // Retain a different local flight revision without dispatching a watch.
    await Captains.review(w, S, runtime);
  }
  assert.equal(w.captainLog.length, initialRows);
  assert.equal(packetHashes, 0);
  assert.equal(calls, 0);
  assert.deepEqual(recorded, []);
  w.time = 2.5;
  ship.inventory[0].hp -= .1;
  await Captains.review(w, S, runtime);
  assert.ok(w.captainLog.some(row => row.time === 2.5 && row.triggers.some(t => t.event === "damage")));
  assert.equal(packetHashes, 0);
  w.time = 3;
  Captains.assign(ship, { ...Captains.standingOrders(), authority: { flightModes: ["coast"], systems: [] },
    responses: [{ id: "local-coast", when: "orders", description: "Retain coast.", orders: { flight: { mode: "coast" } } }] });
  await Captains.review(w, S, runtime);
  assert.ok(w.captainLog.some(row => row.time === 3 && row.decision.actionId === "local-coast"));
  assert.equal(packetHashes, 0);
  w.time = 4;
  Captains.assign(ship, { ...Captains.standingOrders(), watch });
  await Captains.review(w, S, runtime);
  assert.equal(packetHashes, 1);
  assert.equal(calls, 1);
  assert.equal(journal[0].shipId, ship.id);
  assert.deepEqual(recorded, journal);
  assert.equal(typeof journal[0].requestHash, "string");
});


