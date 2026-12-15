"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js");
const { hash, replayRecord } = require("../system-service.cjs");
const Fleet = require("../fleet-intelligence.js");
const { deliverContact } = require("./helpers/delivered-contact.cjs");

function world(cadence = "fixed-planning", fleetSize = 1) {
  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: cadence });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, fleetSize); plan.speed = 0;
    plan.ships[0].modules = { drive: 2, capture: 1 };
    plan.ships[0].systems.laser.enabled = false;
    S.deploy(w, side, plan);
  }
  w.nextSense = 1e9;
  return w;
}
function consent(w, a = 1, b = a) {
  for (const [side, continueWindows] of [["a", a], ["b", b]])
    if (w.planningSchedule[side].awaiting) S.applyCommands(w, side, { continueWindows });
}
function timeoutOrder(w, side, timeout, target = 6000000) {
  const ship = w.ships.find(s => s.side === side);
  S.applyCommands(w, side, { continueWindows: 2, groups: [{ shipIds: [ship.id], flight: { mode: "sequence",
    legs: [{ mode: "waypoint", layer: ship.layer, point: { x: target, y: 0, vx: 0, vy: 0 }, timeout }] } }] }, { assess: false });
}
for (const tactical of [false, true]) test(`own triggers at 123 and 127 share the 180 s decision tick (${tactical ? "tactical" : "strategic"})`, async () => {
  const w = world();
  timeoutOrder(w, "a", 123); timeoutOrder(w, "b", 127);
  if (tactical) {
    w.history = {}; S.remember(w);
    await B.enter(w, S, [w.ships.map(s => s.id)]);
  }
  await S.advance(w, 600);
  assert.equal(w.time, 180);
  for (const [side, at] of [["a", 123], ["b", 127]]) {
    const view = S.observe(w, side);
    assert.deepEqual([w.planningSchedule[side].awaiting, view.turn, view.commandLimits.midWindowWakesRemaining], [true, 1, 2]);
    assert.equal(view.rollout.causes.find(c => c.reason === "flight-plan-failed").at, at);
    assert.equal(view.rollout.stopReason, "mid-window-wake");
  }
});
test("the fourth own trigger and a late-slot trigger stop continuation at the sync grid", async () => {
  const capped = world();
  S.applyCommands(capped, "a", { continueWindows: 2 });
  for (const [i, expected] of [180, 240, 300, 600].entries()) {
    timeoutOrder(capped, "b", i ? 13 : 123, 6000000 + i * 1000);
    await S.advance(capped, 600);
    const view = S.observe(capped, "b");
    assert.deepEqual([capped.time, capped.planningSchedule.a.awaiting, view.turn], [expected, false, i + 1]);
    assert.equal(view.commandLimits.midWindowWakesRemaining, i === 3 ? 3 : 2 - i);
    assert.equal(view.rollout.stopReason, i === 3 ? "sync-grid" : "mid-window-wake");
  }
  const tail = world();
  S.applyCommands(tail, "a", { continueWindows: 2 });
  timeoutOrder(tail, "b", 541);
  await S.advance(tail, 600);
  assert.equal(tail.time, 600);
  assert.equal(tail.planningSchedule.a.awaiting, false);
  assert.equal(tail.planningSchedule.b.midWindowWakes, 0);
  assert.equal(S.observe(tail, "b").rollout.causes.find(c => c.reason === "flight-plan-failed").at, 541);
});
test("a fresh retrieval takes seven ten-minute operating windows, not accelerated work", async () => {
  const w = world(), a = w.ships[0], bodyId = w.relics[0].bodyId;
  const body = w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(w.bodies, bodyId, 0);
  Object.assign(a, { layer: 0, x: pose.x + body.radius + 80, y: pose.y,
    vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
  (Fleet.ensureSurvey(a).bodyEvidence ||= {})[bodyId] = { bodyId, status: "surveyed", epoch: 0 };
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "orbit", bodyId, altitude: 80 },
    moduleMissions: { [a.inventory.find(m => m.type === "capture").id]: { mode: "capture", bodyId } } }] });
  S.capture(w, 0);
  for (let i = 0; i < 7; i++) {
    consent(w); await S.advance(w, 600);
    assert.ok(w.sites[bodyId].excavation <= Math.min(w.time, 3600) + 1e-7);
    if (i < 6) assert.equal(w.relics[0].kind, "body");
  }
  assert.ok(w.time >= 3900 && w.time <= 3960 && w.time % 60 === 0, "Pickup opens an own decision at the next 60 s tick.");
  assert.equal(w.turn, 7);
  assert.equal(w.relics[0].kind, "carried");
});
for (const [cadence, tactical] of [["standard", false], ["fixed-planning", false], ["fixed-planning", true]])
  test(`own pickup is a private decision cause with ${cadence} ${tactical ? "tactical" : "strategic"} boundary semantics`, async () => {
  const w = world(cadence), ship = w.ships[0], bodyId = w.relics[0].bodyId;
  const body = w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(w.bodies, bodyId, 0);
  Object.assign(ship, { layer: 0, x: pose.x + body.radius + 80, y: pose.y,
    vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
  w.sites[bodyId] = { excavation: 3600, lastWorkedAt: 0 };
  (Fleet.ensureSurvey(ship).bodyEvidence ||= {})[bodyId] = { bodyId, status: "surveyed", epoch: 0 };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "orbit", bodyId, altitude: 80 },
    moduleMissions: { [ship.inventory.find(m => m.type === "capture").id]: { mode: "capture", bodyId } } }] });
  S.capture(w, 0);
  if (tactical) {
    w.history = {}; S.remember(w);
    await B.enter(w, S, [[ship.id, w.ships[1].id]]);
  }
  if (cadence === "fixed-planning") consent(w, 6);
  await S.advance(w, 600);
  const own = S.observe(w, "a"), opponent = S.observe(w, "b");
  const causes = own.rollout.notices || own.rollout.causes;
  assert.ok(causes.some(c => c.reason === "relic-acquired" && c.shipId === ship.id));
  if (cadence === "fixed-planning") {
    assert.ok(w.time >= 300 && w.time <= 360 && w.time % 60 === 0);
    assert.equal(own.rollout.interrupted, true);
    assert.ok(own.turnReport.rollout.causes.some(c => c.reason === "relic-acquired"));
    assert.equal(opponent.turnReport, null);
    assert.equal(opponent.turn, 0);
    assert.equal(own.rollout.windowsExecuted, 1, "Own acquisition stops own quiet continuation.");
  } else {
    assert.ok(w.time >= 300 && w.time < 310, "Standard cadence already interrupts promptly at pickup.");
    assert.ok(!opponent.rollout.causes.some(c => c.reason === "relic-acquired"));
  }
  const pickups = own.turnReport.rollout.causes.filter(c => c.reason === "relic-acquired");
  assert.equal(pickups.length, 1);
  assert.equal(pickups[0].at, ship.captureReceipts.find(r => r.moduleId === pickups[0].moduleId).at);
  if (cadence === "fixed-planning") consent(w);
  await S.advance(w, 600);
  const later = S.observe(w, "a").rollout;
  assert.ok(![...later.causes, ...(later.notices || [])].some(c => c.reason === "relic-acquired"),
    "Holding the same loaded module cannot repeat the pickup interrupt.");
});
for (const tactical of [false, true]) test(`fixed planning interrupts a new own timeout privately (${tactical ? "tactical" : "strategic"})`, async () => {
  const w = world(), ship = w.ships[0];
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "sequence",
    legs: [{ mode: "waypoint", layer: ship.layer, point: { x: 6000000, y: 0, vx: 0, vy: 0 }, timeout: 2 }] } }] }, { assess: false });
  if (tactical) { w.history = {}; S.remember(w); await B.enter(w, S, [[ship.id, w.ships[1].id]]); }
  consent(w, 6); await S.advance(w, 600);
  assert.equal(w.time, 60);
  assert.equal(ship.flightProgress.failure.time, 2);
  const own = S.observe(w, "a"), other = S.observe(w, "b");
  assert.equal(own.turnReport.rollout.causes.find(c => c.reason === "flight-plan-failed").code, "GOAL_TIMEOUT");
  assert.equal(other.turnReport, null);
  assert.ok(!JSON.stringify(other.turnReport).includes(ship.id));
  consent(w); await S.advance(w, 600);
  assert.equal(w.time, 600, "The same failed plan must not interrupt again or move the sync grid.");
});
test("actual victory still ends execution immediately rather than waiting for a planning window", async () => {
  const w = world(), a = w.ships[0], cap = a.inventory.find(m => m.type === "capture");
  Object.assign(w.relics[0], { kind: "carried", carrierId: a.id, moduleId: cap.id });
  w.objectives.score.a = 1;
  Object.assign(a, { layer: 0, carryingRelic: true, x: S.RULES.outerRadius - 10, y: 0, vx: 50, vy: 0 });
  consent(w, 6); await S.advance(w, 600);
  assert.equal(w.winner, "a"); assert.equal(w.phase, "complete");
  assert.ok(w.time < 1); assert.equal(w.turn, 1);
  assert.equal(S.observe(w, "a").rollout.interrupted, true);
});
test("a goal-gated capture leg already permits departure only after its own matching pickup receipt", () => {
  const w = world(), ship = w.ships[0], moduleId = ship.inventory.find(m => m.type === "capture").id;
  const leg = { mode: "capture", bodyId: w.relics[0].bodyId, moduleId, startedAt: 0, timeout: 5000 };
  ship.flightRevision = 3;
  assert.equal(S.flightGoal(ship, leg, w.bodies, 300, [], null).reached, false);
  ship.captureLegCompletion = { moduleId, bodyId: leg.bodyId, at: 300, revision: 2, index: 0 };
  assert.equal(S.flightGoal(ship, leg, w.bodies, 300, [], null).reached, false, "Old flight receipts cannot launch a new departure.");
  ship.captureLegCompletion.revision = 3;
  assert.equal(S.flightGoal(ship, leg, w.bodies, 300, [], null).reached, true);
  ship.flight = { mode: "sequence", startedAt: 0, legs: [leg, { mode: "burn", duration: 120, power: 1, heading: 0 }] };
  ship.flightProgress = { index: 0, status: "running", startedAt: 0, transitions: [] };
  assert.equal(S.activeFlight(ship, ship.flight, w.bodies, 300, [], null).mode, "burn");
  assert.equal(ship.flightProgress.index, 1);
});
test("a second cargo slot produces its own pickup cause from module ownership and the receipt epoch", () => {
  const w = world(), ship = w.ships[0], capture = ship.inventory.find(m => m.type === "capture");
  ship.inventory.push({ ...capture, id: "second-cargo-slot" });
  Object.assign(w.relics[0], { kind: "carried", bodyId: null, moduleId: capture.id, carrierId: ship.id });
  const before = S.decisionState(w);
  w.time = 12;
  Object.assign(w.relics[1], { kind: "carried", bodyId: null, moduleId: "second-cargo-slot", carrierId: "stale-alias" });
  ship.captureReceipts = [{ moduleId: "second-cargo-slot", at: 7 }];
  const pickups = S.decisionPoints(w, before).filter(c => c.reason === "relic-acquired");
  assert.deepEqual(pickups.map(c => [c.side, c.shipId, c.moduleId, c.at]), [["a", ship.id, "second-cargo-slot", 7]]);
});
test("splitting already loaded own hardware and refreshing its carrier alias does not invent a pickup", () => {
  const w = world("standard"), ship = w.ships[0], capture = ship.inventory.find(m => m.type === "capture");
  Object.assign(w.relics[0], { kind: "carried", bodyId: null, moduleId: capture.id, carrierId: ship.id });
  const before = S.decisionState(w);
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: ship.id,
    moduleIds: [capture.id], childId: "a-loaded-child" }] }, { assess: false });
  w.time = 1; S.capture(w, 0);
  const child = w.ships.find(s => s.id === "a-loaded-child");
  assert.equal(S.carriedRelics(w, child)[0].moduleId, capture.id);
  assert.equal(w.relics[0].carrierId, child.id);
  assert.ok(!S.decisionPoints(w, before).some(c => c.reason === "relic-acquired"));
});
test("fixed rounds interrupt on delivered evidence at the floor without leaking opposing notices", async () => {
  const w = world(), a = w.ships[0];
  w.pendingReports.push({ type: "beacon", side: "a", availableAt: 2.1,
    data: { observerId: a.id, x: a.x, y: a.y, receivedAt: 1, anchored: false, bearing: 0, sigma: .001 } });
  S.applyCommands(w, "a", { wakeRules: { toggle: [{ id: "beacon-state-changed", enabled: true }] } });
  consent(w, 6);
  await S.advance(w, 600);
  assert.equal(w.time, 60); assert.equal(w.turn, 1);
  assert.equal(S.observe(w, "a").rollout.interrupted, true);
  assert.equal(S.observe(w, "a").rollout.windowsExecuted, 1);
  assert.ok(S.observe(w, "a").rollout.notices.some(n => n.reason === "beacon-state-changed"));
  assert.equal(S.observe(w, "b").rollout, null);
  assert.ok(S.observe(w, "a").turnReport.counts["relic-signal-mobile"]);
  assert.equal(S.observe(w, "b").turnReport, null);
});
test("quiet continuation uses each side's own finite consent and counts only its own wakes", async () => {
  const w = world();
  consent(w, 6, 2); await S.advance(w, 600);
  assert.equal(w.time, 1200); assert.equal(w.turn, 1);
  assert.equal(S.observe(w, "b").rollout.windowsExecuted, 2);
  assert.equal(S.observe(w, "a").turn, 0);
  consent(w); await S.advance(w, 600);
  assert.equal(w.time, 1800); assert.equal(w.turn, 2);
  assert.equal(w.planningSchedule.a.nextSyncAt, 3600);
  for (const continueWindows of [0, 7, 1.5, null, true])
    assert.throws(() => S.validateCommands(w, "a", { continueWindows }), e => e.issues[0].code === "CONTINUATION_WINDOWS");
  assert.throws(() => S.validateCommands(world("standard"), "a", { continueWindows: 2 }), /does not apply.*standard cadence/i);
});
test("one-minute windows require a delivered brief flyby, never hidden proximity or stationary combat", () => {
  const w = world(), a = w.ships[0];
  assert.throws(() => S.validateCommands(w, "a", { duration: 60 }), /imminent brief flyby/);
  const c = { id: "delivered", ownerId: a.id, kind: "track", layer: a.layer, x: a.x + 10000, y: a.y,
    vx: -100, vy: 0, epoch: 0, deliveredAt: 0, receivedAt: 0, observations: 4 };
  deliverContact(w, c);
  assert.equal(S.observe(w, "a").flybyWindows.length, 1);
  assert.equal(S.observe(w, "b").flybyWindows.length, 0);
  assert.equal(S.validateCommands(w, "a", { duration: 60 }).duration, 60);
  w.planningSchedule.a.midWindowWakes = 3;
  assert.throws(() => S.validateCommands(w, "a", { duration: 60 }), /No mid-window wakes remain/);
  w.planningSchedule.a.midWindowWakes = 0;
  w.time = 540;
  assert.throws(() => S.validateCommands(w, "a", { duration: 60 }), /next brief-flyby tick is the shared sync boundary/);
  w.time = 0;
  for (const duration of [1, 30, 180, 599]) assert.throws(() => S.validateCommands(w, "a", { duration }));
  assert.throws(() => S.validateCommands(w, "a", { duration: 60, continueWindows: 2 }));
  c.vx = 0; c.x = a.x + 500;
  deliverContact(w, c);
  assert.equal(S.observe(w, "a").flybyWindows.length, 0);
});
test("a requested brief flyby uses one private wake despite rounding below its tick", async t => {
  const w = world(), a = w.ships[0], review = S.Captains.review, wakeTime = 60 - 1e-11;
  S.Captains.review = async (...args) => {
    const result = await review(...args);
    if (w.time === 60) w.time = wakeTime;
    return result;
  };
  t.after(() => { S.Captains.review = review; });
  deliverContact(w, { id: "delivered-pass", ownerId: a.id, kind: "track", layer: a.layer,
    x: a.x + 10000, y: a.y, vx: -100, vy: 0, epoch: 0, deliveredAt: 0, receivedAt: 0, observations: 4 });
  S.applyCommands(w, "a", { duration: 60 });
  S.applyCommands(w, "b", { duration: 600 });
  await S.advance(w, 600);
  assert.equal(w.time, wakeTime);
  assert.deepEqual([w.planningSchedule.a.nextSyncAt, w.planningSchedule.a.midWindowWakes, w.planningSchedule.b.awaiting],
    [600, 1, false]);
  const observation = S.observe(w, "a");
  assert.equal(observation.rollout.stopReason, "brief-flyby");
  const Play = require("../play-state.js");
  const { window } = Play.decisionTurnBrief(Play.commander(observation)).history;
  assert.deepEqual([window.wake, window.wakeAt, window.nextSyncAt, window.midWindowWakesRemaining],
    ["brief-flyby", wakeTime, 600, 2]);
  assert.equal(window.originalEventAt, undefined, "a requested review has no evidence trigger epoch");
});
test("finishing a queued plan stops quiet continuation at the boundary", async () => {
  const w = world();
  S.applyCommands(w, "a", { groups: [{ shipIds: ["a-1"], flight: { mode: "sequence",
    legs: [{ mode: "coast", duration: 100 }] } }] });
  consent(w, 6); await S.advance(w, 600);
  assert.equal(w.time, 600);
  assert.equal(w.ships[0].flightProgress.status, "complete");
  assert.equal(S.observe(w, "a").rollout.windowsExecuted, 1);
  await assert.rejects(S.advance(w, 180), /Fixed planning/);
});
for (const tactical of [false, true]) test(`own failure coalesces at the commander floor and does not repeat (${tactical ? "tactical" : "strategic"})`, async () => {
  const w = world("standard"), ship = w.ships[0];
  const route = target => ({ groups: [{ shipIds: [ship.id], flight: { mode: "sequence",
    legs: [{ mode: "waypoint", layer: ship.layer, point: { x: target, y: 0, vx: 0, vy: 0 }, timeout: 2 }] } }] });
  S.applyCommands(w, "a", route(6000000), { assess: false });
  if (tactical) { w.history = {}; S.remember(w); await B.enter(w, S, [[ship.id, w.ships[1].id]]); }
  await S.advance(w, 60);
  assert.equal(w.lastAdvance.actualDuration, 60);
  assert.equal(w.lastAdvance.causes.filter(c => c.reason === "flight-plan-failed").length, 1);
  const failureTime = ship.flightProgress.failure.time;
  const restored = await restoreBoundary(w);
  await S.advance(w, 60); await S.advance(restored, 60);
  assert.equal(w.lastAdvance.actualDuration, 60);
  assert.equal(ship.flightProgress.failure.time, failureTime);
  assert.ok(!w.lastAdvance.causes.some(c => c.reason === "flight-plan-failed"));
  assert.equal(hash(w), hash(restored));
  S.applyCommands(w, "a", route(7000000), { assess: false });
  await S.advance(w, 60);
  assert.equal(w.lastAdvance.actualDuration, 60, "a genuinely new failed goal still produces a decision");
});
test("boundary-visible failures and repeated timestamps are not new causes; successful guidance re-arms", () => {
  const w = world("standard"), ship = w.ships[0];
  ship.flight = { mode: "sequence", startedAt: 0, legs: [{ mode: "burn", heading: 0, power: 1, duration: 10 }] };
  ship.flightProgress = { index: 0, status: "failed", failure: { code: "PROPULSION_LOST", legIndex: 0, time: 0 } };
  const before = S.decisionState(w);
  ship.flightProgress.reported = true;
  assert.deepEqual(S.decisionPoints(w, before), [], "reported flags are publication, not new physical failures");
  ship.flightProgress.failure.time = 2;
  assert.deepEqual(S.decisionPoints(w, before), []);
  ship.flightProgress = { index: 0, status: "running" };
  S.decisionPoints(w, S.decisionState(w));
  ship.flightProgress = { index: 0, status: "failed", failure: { code: "PROPULSION_LOST", legIndex: 0, time: 3 } };
  assert.equal(S.decisionPoints(w, S.decisionState({ ...w, ships: w.ships.filter(s => s.id !== ship.id) }))
    .filter(c => c.reason === "flight-plan-failed").length, 1);
});
test("continuation-stop diagnostics name delivered changes without changing the canonical world or RNG", async () => {
  const w = world();
  S.applyCommands(w, "a", { groups: [{ shipIds: ["a-1"], flight: { mode: "sequence",
    legs: [{ mode: "coast", duration: 100 }] } }] });
  consent(w, 3);
  const paired = S.clone(w), stops = [];
  await S.advance(w, 600);
  await S.advance(paired, 600, { onContinuationStop: stop => stops.push(stop) });
  assert.equal(hash(paired), hash(w));
  assert.equal(stops.length, 1);
  assert.ok(stops[0].causes.some(c => c.side === "a" && c.reason === "flight-plan-complete"));
  assert.equal(stops[0].causes.some(c => c.side === "b"), false);
});
test("tactical fixed rounds retain integration and source reconstruction", async () => {
  const w = world(), [a, b] = w.ships;
  Object.assign(a, { x: 0, y: 0 }); Object.assign(b, { x: 500, y: 0 });
  w.history = {}; S.remember(w); await B.enter(w, S, [[a.id, b.id]]);
  const initialState = S.clone(w), initialPending = { a: null, b: null };
  consent(w); await S.advance(w, 600);
  assert.equal(w.time, 600); assert.equal(w.turn, 1);
  assert.equal(w.engagement?.config.dt ?? initialState.engagement.config.dt, .05);
  const saved = { schemaVersion: 5, initialState, initialPending,
    continuation: { stateHash: hash(initialState), pendingHash: hash(initialPending) },
    history: ["a", "b"].map(side => ({ phase: "orders", turn: 0, side, command: { continueWindows: 1 } })) };
  assert.equal(hash((await replayRecord(saved, S)).world), hash(w));
});
test("dense combat retains generated historical IDs and resumes exactly without requiring fragmentation", async () => {
  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; S.deploy(w, side, plan);
  }
  for (const [i, s] of w.ships.entries()) Object.assign(s, {
    x: (s.side === "a" ? 0 : 1500) + (i % 3) * 10, y: (i % 3) * 100, vx: 0, vy: 0,
  });
  w.history = {}; S.remember(w);
  await B.enter(w, S, [[w.ships[0].id, w.ships[3].id]]);
  await S.advance(w, 60);
  const cap = require("../combat-model.js").LIMITS.maxContacts;
  assert.ok(w.tacticalFrame.contacts.length > 0);
  for (const s of w.ships)
    assert.ok(w.tacticalFrame.contacts.filter(c => c.ownerId === s.id && !c.stale).length < cap);
  const ids = new Set(w.tacticalFrame.contacts.map(c => c.id)), restored = await restoreBoundary(w);
  await B.advance(w, S, 1); await B.advance(restored, S, 1);
  assert.equal(hash(w), hash(restored));
  assert.ok([...ids].every(id => w.tacticalFrame.contacts.some(c => c.id === id)));
});
test("a relayed bearing sweeping past one target keeps one source-frame contact", async () => {
  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    // 7ae9cbf ends a match without capture hardware at once, and armed escorts would disable each
    // other's drives; this sensing fixture flies unarmed sensor hulls that can still capture.
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    const escort = { ...plan.ships[1], modules: { drive: 3, sensor: 1, capture: 1 } };
    plan.ships = side === "a" ? [escort, { ...S.clone(escort), id: "a-9", offset: escort.offset + 20000 }] : [escort];
    plan.speed = 0; S.deploy(w, side, plan);
  }
  const [source, receiver] = w.ships.filter(s => s.side === "a"), target = w.ships.find(s => s.side === "b");
  Object.assign(source, { layer: 2, x: 0, y: 0, vx: 0, vy: 0 });
  Object.assign(receiver, { layer: 2, x: 0, y: -2000, vx: 0, vy: 0 });
  // A 30 km pass at 12 km/s sweeps the bearing at up to 0.4 rad/s.
  Object.assign(target, { layer: 2, x: -120, y: 30, vx: 12, vy: 0 });
  w.history = {}; S.remember(w);
  await B.enter(w, S, [[source.id, target.id]]);
  for (let k = 0; k < 20; k++) await B.advance(w, S, 1);
  assert.equal(w.phase, "planning");
  const relayed = w.tacticalFrame.contacts.filter(c => c.ownerId === receiver.id && c.kind === "bearing" && c.sourceId === source.id);
  assert.equal(relayed.length, 1);
});
test("the largest default fleets pass at close range within the scaled live-contact limit", async () => {
  const { LIMITS } = require("../combat-model.js");
  const w = S.create(1573, 12, { rulesVersion: 21, budget: 300, deploymentBudgetPolicy: "exact-v1", decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) { const plan = S.observe(w, side).plan; plan.speed = 0; S.deploy(w, side, plan); }
  const a = w.ships.filter(s => s.side === "a"), b = w.ships.filter(s => s.side === "b");
  assert.ok(a.length > 14 && b.length === a.length);
  a.forEach((s, i) => Object.assign(s, { layer: 2, x: (i % 6) * 40, y: Math.floor(i / 6) * 40, vx: 0, vy: 0 }));
  b.forEach((s, i) => Object.assign(s, { layer: 2, x: 100 + (i % 6) * 40, y: Math.floor(i / 6) * 40, vx: -1, vy: 0 }));
  w.history = {}; S.remember(w);
  await B.enter(w, S, [[a[0].id, b[0].id]]);
  const limit = Math.max(LIMITS.maxContacts, LIMITS.contactsPerSourceTarget * a.length * b.length);
  let peak = 0;
  for (let k = 0; k < 3; k++) {
    await B.advance(w, S, 1);
    const live = new Map();
    for (const c of w.tacticalFrame.contacts) if (!c.stale) live.set(c.ownerId, (live.get(c.ownerId) || 0) + 1);
    peak = Math.max(peak, ...live.values());
  }
  assert.equal(w.time, 3);
  assert.ok(peak > LIMITS.maxContacts, `peak ${peak} exercises more than the fixed six-hull limit`);
  assert.ok(peak < limit, `peak ${peak} live contacts within limit ${limit}`);
});
test("a retired damageResponse order is rejected without changing standing orders", () => {
  const w = world(), a = w.ships[0];
  const before = hash(w);
  assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [a.id],
    flight: { mode: "coast" }, damageResponse: { hpLoss: 2, heading: .5 } }] }), { code: "INVALID_COMMAND" });
  assert.equal(hash(w), before);
});
test("long-turn counts survive event-ring overflow; forecasts label unchecked later goals", async () => {
  const w = world();
  consent(w);
  await S.advance(w, 600, { onExecutionWindow() {
    for (let i = 0; i < 701; i++) S.record(w, "combat-fire", { side: "a", shipId: "a-1", at: i / 2 });
  } });
  assert.equal(w.events.length, 500);
  assert.equal(S.observe(w, "a").turnReport.counts["combat-fire"], 701);
  assert.equal(S.observe(w, "b").turnReport.counts["combat-fire"], undefined);
  const p = S.preview(w, "a", { groups: [{ shipIds: ["a-1"], flight: { mode: "sequence",
    legs: [{ mode: "coast", duration: 100 }, { mode: "burn", duration: 100, power: .5, heading: 0 }] } }] }, { horizon: 10 });
  assert.equal(p.validation.sealingValidated, false);
  assert.ok(p.paths[0].horizonLimited);
  assert.ok(p.notices.some(n => n.code === "PREVIEW_HORIZON_LIMIT" && n.severity === "info"));
  assert.ok(!p.warnings.some(n => n.code === "PREVIEW_HORIZON_LIMIT"));
});
test("tactical previews and sealing forecasts cover remote editable hulls without hidden enemies", async () => {
  const w = world("fixed-planning", 2), a = w.ships.find(s => s.id === "a-1"),
    remote = w.ships.find(s => s.id === "a-2"), b = w.ships.find(s => s.id === "b-1");
  Object.assign(a, { x: 0, y: 0 });
  Object.assign(b, { x: 500, y: 0 });
  Object.assign(remote, { x: 1000000, y: 1000000 });
  w.history = {}; S.remember(w); await B.enter(w, S, [[a.id, b.id]]);
  assert.equal(Object.hasOwn(S.observe(w, "a").own.find(s => s.id === remote.id), "inEncounter"), false);
  const command = { groups: [{ shipIds: [remote.id], flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 1 }, { mode: "burn", heading: 0, power: 1, duration: 1 },
  ] } }] };
  const before = hash(w), preview = S.preview(w, "a", command, { horizon: 2 });
  assert.deepEqual(preview.paths.map(p => p.id).sort(), [a.id, remote.id].sort());
  assert.ok(preview.paths.find(p => p.id === remote.id).points.at(-1).vx > remote.vx);
  assert.equal(hash(w), before);
  for (const enemy of w.ships.filter(s => s.side === "b")) enemy.x += 1e6;
  assert.deepEqual(S.preview(w, "a", command, { horizon: 2 }), preview);
  Object.assign(remote, { layer: 0, x: 1e6, y: 1e6, vx: 0, vy: 0 });
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [remote.id],
    flight: { mode: "sequence", legs: [{ mode: "orbit", bodyId: "planet-1", altitude: 80, timeout: 1 }] } }] }),
  e => e.issues.some(i => i.shipId === remote.id && i.code === "PREDICTED_GOAL_TIMEOUT"));
});
