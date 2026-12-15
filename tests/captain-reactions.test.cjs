"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js"), F = require("../fleet-intelligence.js");
const P = require("../play-state.js");
function fixture(reactions = {}, rulesVersion = 21) {
  const w = S.create(1573, 12, { decisionCadence: "fixed-planning", rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.speed = 0;
    plan.ships[0].modules = { drive: 2, sensor: 1, capture: 1, laser: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], seen = [];
  C.assign(ship, { ...C.standingOrders(), reviewSeconds: 300, reactions,
    watch: { verbs: [], points: [], decisionSeconds: 300, escalations: [] } });
  const runtime = Object.assign(C.createRuntime({ strategy: { id: "reaction-test", version: "1",
    async decide(p) { if (p.own.id === ship.id) seen.push(p); return { kind: "continue" }; } } }), { turn: 0 });
  return { w, ship, seen, runtime, async tick(time) { w.time = time; await C.review(w, S, runtime); } };
}
test("an authenticated own extraction does not wake the captain as cargo loss; a drop does", async () => {
  for (const drop of [false, true]) {
    const { w, ship, seen, tick } = fixture();
    const slot = ship.inventory.find(m => m.type === "capture");
    Object.assign(ship, { layer: 0, x: S.RULES.outerRadius - 10, y: 0, vx: 1, vy: 0 });
    Object.assign(w.relics[0], { kind: "carried", moduleId: slot.id, carrierId: ship.id });
    await tick(0);
    const calls = seen.length;
    w.time = 10;
    if (drop) slot.hp = 0;
    else ship.x = S.RULES.outerRadius;
    S.capture(w, 0);
    assert.equal(w.objectives.score.a, drop ? 0 : 1);
    assert.ok(w.events.some(e => e.shipId === ship.id && e.type === (drop ? "relic-dropped" : "relic-extracted")));
    assert.deepEqual(S.carriedRelics(w, ship), []);
    await tick(10);
    const cargoAlert = w.events.find(e => e.type === "captain-alert" && e.shipId === ship.id && e.alert.event === "cargo");
    assert.equal(!!cargoAlert, drop);
    if (drop) {
      assert.equal(cargoAlert.alert.detail.previousCount, 1);
      assert.equal(cargoAlert.alert.detail.count, 0);
      assert.ok(seen.slice(calls).some(p => p.alerts.some(a => a.event === "cargo" && a.active)));
    } else {
      assert.equal(seen.length, calls);
      await tick(310);
      assert.ok(seen.slice(calls).every(p => !p.events.includes("cargo")));
    }
  }
});
test("v21 surface consent prevents the reflex only for the named body and active leg", async () => {
    for (const kind of ["default", "named", "wrong-body", "later-leg", "whole-hull"]) {
      const f = fixture({}, 21), star = f.w.bodies.find(b => b.kind === "star");
      const coast = { mode: "coast", ...(kind === "named" ? { impactBodyId: star.id } :
        kind === "wrong-body" ? { impactBodyId: f.w.bodies.find(b => b.kind !== "star").id } : {}) };
      const flight = kind === "later-leg" ? { mode: "sequence", legs: [
        { mode: "coast", duration: 10 }, { mode: "coast", impactBodyId: star.id }] } : coast;
      Object.assign(f.ship, { layer: 0, x: star.radius + 100, y: 0, vx: -20, vy: 0 });
      const command = { groups: [{ shipIds: [f.ship.id], flight,
        ...(kind === "whole-hull" ? { systems: { surfaceAvoidance: false } } : {}) }] };
      S.applyCommands(f.w, "a", command, { assess: false });
      await f.tick(0);
      const waived = kind === "named" || kind === "whole-hull";
      assert.equal(f.w.events.some(e => e.activity?.source === "surface-safety-reflex"), !waived, kind);
      if (waived) assert.equal(f.ship.flight.mode, "coast");
    }
});

test("v21 captains may restore their collision avoidance but disabling requires explicit authority", () => {
    const f = fixture({}, 21), packet = { ...C.observation(f.w, S, f.ship), standingOrders: f.ship.captain.program };
    const propose = enabled => ({ kind: "propose", orders: { systems: { surfaceAvoidance: enabled } } });
    assert.throws(() => C.authorize(propose(false), packet), e => e.issues?.[0].code === "IMPACT_SCOPE_DENIED");
    assert.equal(C.authorize(propose(true), packet).systems.surfaceAvoidance, true);
    assert.equal(C.authorize(propose(false), { ...packet, standingOrders: { ...packet.standingOrders, authority: {
      ...packet.standingOrders.authority, surfaceAvoidance: true } } }).systems.surfaceAvoidance, false);
});
test("v21 requires a public impact body and clears leg consent, not hull posture, when splitting", () => {
  const { w, ship } = fixture({}, 21), star = w.bodies.find(b => b.kind === "star");
  const make = bodyId => ({ groups: [{ shipIds: [ship.id], systems: { surfaceAvoidance: false },
    flight: { mode: "coast", impactBodyId: bodyId } }] });
  assert.throws(() => S.applyCommands(w, "a", make("not-public")), e => e.issues?.[0].code === "IMPACT_BODY_UNKNOWN");
  S.applyCommands(w, "a", make(star.id), { assess: false });
  S.applyCommands(w, "a", { groups: [], reconfigure: [{ kind: "separate", shipId: ship.id,
    childId: "a-detached", moduleIds: [ship.inventory.find(m => m.type === "drive").id] }] }, { assess: false });
  const child = w.ships.find(s => s.id === "a-detached");
  assert.equal(ship.flight.impactBodyId, undefined);
  assert.equal(child.flight.impactBodyId, undefined);
  assert.equal(ship.systems.surfaceAvoidance, false);
  assert.notEqual(child.systems.surfaceAvoidance, false);
});
test("G38 transfer carries historical damage without a new damage wake or a decreasing loss counter", async () => {
  const f = fixture(), drive = f.ship.inventory.find(m => m.type === "drive");
  await f.tick(0); drive.hp -= .4;
  S.record(f.w, "combat-damage", { shipId: f.ship.id, moduleId: drive.id, at: .85, time: .85 });
  await f.tick(1);
  assert.ok(Math.abs(f.seen.at(-1).hpLoss - .4) < 1e-8);
  assert.equal(f.seen.at(-1).alerts.find(a => a.event === "damage").detail.lastDamageAt, .85);
  await f.tick(70);
  S.applyCommands(f.w, "a", { groups: [], reconfigure: [{ kind: "separate", shipId: f.ship.id,
    childId: "a-carrier", moduleIds: [drive.id] }] }, { assess: false });
  await f.tick(71);
  assert.equal(f.ship.captainReview.lastDamageAt, .85);
  assert.ok(Math.abs(f.ship.captainReview.reactions.hpLoss - .4) < 1e-8);
  const child = f.w.ships.find(s => s.id === "a-carrier");
  assert.ok(Math.abs(child.captainReview.reactions.carriedHistory[drive.id].hpLostBeforeAdmission - .4) < 1e-8);
  drive.hp -= .3;
  f.w.time = 72; S.Topology.transfer(f.w, child, f.ship, [drive.id]);
  await f.tick(72);
  assert.equal(f.ship.captainReview.lastDamageAt, .85, "transfer does not freshen the damage epoch");
  assert.ok(Math.abs(f.ship.captainReview.reactions.hpLoss - .4) < 1e-8, "returning IDs use a new ownership interval");
  f.w.turnReport = { startTime: 70, endTime: 72, sides: { a: { counts: {}, ships: {}, hardwareLoss: [], notices: [], omittedNotices: 0 },
    b: { counts: {}, ships: {}, notices: [], omittedNotices: 0 } } };
  const own = S.observe(f.w, "a"), report = own.own.find(s => s.id === f.ship.id).captain.damage;
  assert.equal(report.window.hpLost, 0);
  assert.equal(report.observed.lastAt, .85);
  assert.equal(report.observed.lastAtBasis, "own-incident-receipt");
  assert.ok(Math.abs(report.carriedHistory.rows[0].hpLostBeforeAdmission - .7) < 1e-8);
  assert.equal(P.situation(P.commander(own)).notices.ownDamage.hpLost, 0);
  assert.match(report.carriedHistory.label, /not new damage/);
  drive.hp -= .2; await f.tick(73);
  assert.ok(Math.abs(f.ship.captainReview.reactions.hpLoss - .6) < 1e-8);
  assert.equal(f.ship.captainReview.lastDamageAt, 73);
  f.ship.inventory = f.ship.inventory.filter(m => m !== drive);
  C.topologyAuthority(f.ship, 74, S.RULES);
  drive.hp -= .1; f.ship.inventory.push(drive);
  C.topologyAuthority(f.ship, 74, S.RULES);
  await f.tick(74);
  assert.ok(Math.abs(f.ship.captainReview.reactions.hpLoss - .6) < 1e-8,
    "a departure and return between reviews cannot masquerade as received damage");
  f.w.turnReport.sides.a.hardwareLoss = [{ shipIdAtStart: child.id, moduleId: drive.id,
    before: drive.hp + .2, after: drive.hp, hpLost: .2 }];
  const damage = P.situation(P.commander(S.observe(f.w, "a"))).notices.ownDamage;
  assert.equal(damage.ships.length, 1, "window-start ledger attribution never duplicates a transferred module's loss");
  assert.equal(damage.ships[0].shipId, child.id);
  assert.equal(damage.ships[0].hpLost, damage.hpLost);
});
test("urgent first damage, severity escalation and re-arm do not await 300-second timers", async () => {
  const f = fixture(), module = f.ship.inventory[0], initial = module.hp;
  await f.tick(0);
  module.hp -= .1; await f.tick(1);
  assert.equal(f.seen.length, 2); assert.equal(f.seen[1].urgent, true);
  module.hp -= .1; await f.tick(2);
  assert.equal(f.seen.length, 2);
  for (const m of f.ship.inventory) m.hp *= .5;
  await f.tick(3);
  assert.equal(f.seen.length, 3);
  assert.ok(f.seen[2].alerts.find(a => a.event === "damage").severity > 1);
  await f.tick(64);
  module.hp -= .1; await f.tick(65);
  assert.equal(f.seen.length, 4);
  assert.equal(f.ship.flight.mode, "coast", "Monitoring grants no evasive authority.");
  assert.ok(initial > module.hp);
  assert.equal(S.observe(f.w, "b").events.some(e => e.type === "captain-alert"), false);
  assert.equal(S.observe(f.w, "a").own[0].captainReview, undefined);
});
test("unchanged hardware reads still detect first damage at the next half-second review", async () => {
  const f = fixture();
  await f.tick(0);
  const hp = f.ship.captainReview.reactions.hp, types = f.ship.captainReview.reactions.types;
  await f.tick(.5);
  assert.equal(f.ship.captainReview.reactions.hp, hp);
  assert.equal(f.ship.captainReview.reactions.types, types);
  f.ship.inventory[0].hp -= .1;
  await f.tick(1);
  assert.equal(f.seen.length, 2);
  assert.equal(f.seen[1].time, 1);
  assert.equal(f.seen[1].alerts.find(a => a.event === "damage").detectedAt, 1);
  f.ship.inventory.reverse();
  await f.tick(1.5);
  assert.deepEqual(Object.keys(f.ship.captainReview.reactions.hp), f.ship.inventory.map(m => m.id),
    "an inventory reorder retains the same checkpoint field order as a fresh monitor");
});
test("same-size hardware admission invalidates summaries without reporting transferred damage", async () => {
  const f = fixture(), R = require("../captain-reactions.js");
  await f.tick(0);
  const sensor = f.ship.inventory.find(m => m.type === "sensor"), hp = f.ship.captainReview.reactions.hp;
  f.ship.inventory[f.ship.inventory.findIndex(m => m.type === "laser")] =
    { ...sensor, id: "admitted-sensor", hp: sensor.hp - .1 };
  R.admitHardware(f.ship, .5);
  await f.tick(.5);
  const state = f.ship.captainReview.reactions;
  assert.notEqual(state.hp, hp);
  assert.equal(state.types.sensor, 2);
  assert.equal(state.types.laser, 0);
  assert.equal(state.hpLoss, 0);
  assert.ok(Math.abs(state.carriedHistory["admitted-sensor"].hpLostBeforeAdmission - .1) < 1e-8);
  assert.equal(f.seen.length, 1);
});
test("destroyed last drive and failed navigation escalate; planned hardware separation is not damage", async () => {
  const f = fixture(); await f.tick(0);
  const sensor = f.ship.inventory.find(m => m.type === "sensor");
  f.ship.inventory = f.ship.inventory.filter(m => m !== sensor);
  await f.tick(1); assert.equal(f.seen.length, 1);
  for (const m of f.ship.inventory.filter(m => m.type === "drive")) m.hp = 0;
  await f.tick(2);
  assert.ok(f.seen[1].events.includes("capability-lost"));
  f.ship.flightProgress = { status: "failed" };
  await f.tick(3);
  assert.ok(f.seen[2].events.includes("flight-failed"));
  await f.tick(4); assert.equal(f.seen.length, 3);
});
test("surface warnings exclude tangential or safely stoppable approaches and re-arm after clearance", async () => {
  const f = fixture(), star = f.w.bodies.find(b => !b.parentId);
  Object.assign(f.ship, { layer: 0, x: star.radius + 100, y: 0, vx: 0, vy: 20 });
  await f.tick(0); assert.equal(f.seen[0].urgent, false);
  f.ship.vy = 0; f.ship.vx = -.1; await f.tick(1);
  assert.equal(f.seen.length, 1);
  f.ship.vx = -20; await f.tick(2);
  assert.ok(f.w.events.some(e => e.type === "captain-alert" && e.alert.event === "navigation-danger"));
  assert.equal(f.seen.length, 1, "The surface reflex preempts the model.");
  await f.tick(3); assert.equal(f.seen.length, 1);
  f.ship.vx = 20; await f.tick(4);
  f.ship.vx = -20; await f.tick(5);
  assert.equal(f.seen.length, 1, "Boundary oscillation cannot spam model reactions.");
  await f.tick(32);
  assert.equal(f.seen.length, 1);
});
test("an unavoidable surface impact installs the best searched escape instead of falling back, with a private must-see warning", async () => {
  const f = fixture(), star = f.w.bodies.find(b => !b.parentId);
  Object.assign(f.ship, { layer: 0, x: star.radius + 10, y: 0, vx: -100, vy: 0 });
  f.w.turnReport = { startTime: 0, endTime: 1, sides: { a: { counts: {}, ships: {}, notices: [], omittedNotices: 0 },
    b: { counts: {}, ships: {}, notices: [], omittedNotices: 0 } } };
  const original = S.clone(f.w), Safety = require("../captain-safety.js");
  await f.tick(0);
  const entry = f.runtime.entries.find(e => e.shipId === f.ship.id && e.decision.actionId === "surface-safety");
  assert.ok(entry);
  assert.equal(entry.routing.conversationInvoked, false);
  assert.equal(entry.status, "decided");
  assert.equal(entry.surfaceEscape.bestEffort, true);
  assert.ok(Safety.compareSurfaceForecasts(entry.surfaceEscape.forecast, entry.surfaceEscape.baseline) > 0);
  assert.ok(entry.surfaceEscape.forecast.impactAt >= entry.surfaceEscape.baseline.impactAt);
  assert.ok(entry.surfaceEscape.forecast.impactSpeedKmS < entry.surfaceEscape.baseline.impactSpeedKmS);
  assert.equal(f.ship.flight.mode, "burn");
  assert.equal(f.ship.flight.emergencyPower, true);
  assert.equal(f.ship.captain.flightRecovery, undefined);
  assert.equal(f.ship.flightLayers.order.layers.at(-1).recoveryWarning.forecast, "impact-predicted");
  const ownView = S.observe(f.w, "a");
  assert.equal(ownView.own.find(s => s.id === f.ship.id).captain.flightRecovery.forecast, "impact-predicted");
  const notice = P.situation(P.commander(ownView)).notices.surfaceOverrides;
  assert.equal(notice.rows[0].escape.bestEffort, true);
  assert.equal(notice.rows[0].escape.forecast.status, "impact");
  assert.match(notice.rows[0].reason, /Best-effort escape installed/);
  assert.equal(S.observe(f.w, "b").events.some(e => e.activity?.source === "surface-safety-reflex"), false);
  assert.throws(() => Safety.check(C.observation(original, S, original.ships[0]),
    { flight: (({ startedAt, ...flight }) => flight)(f.ship.flight) }),
    e => e.issues.some(i => i.code === "PREDICTED_SURFACE_IMPACT"), "ordinary player orders still obey the surface gate");
  const decisions = f.runtime.entries.length, revision = f.ship.flightRevision;
  for (const time of [.5, 1, 2, 3, 4]) await f.tick(time);
  assert.equal(f.runtime.entries.length, decisions, "running escape coalesces wakes instead of repeating failing attempts");
  assert.equal(f.ship.flightRevision, revision);
  const replay = S.clone(original), replayRuntime = Object.assign(C.createRuntime({ replay: true,
    entries: f.runtime.entries, strategy: C.algorithms }), { turn: 0 });
  await C.review(replay, S, replayRuntime);
  for (const time of [.5, 1, 2, 3, 4]) { replay.time = time; await C.review(replay, S, replayRuntime); }
  assert.deepEqual(replay, f.w, "best-effort installation and diagnostics replay without providers");
});
test("radial braking that cannot clear a moon is replaced by a forecast-clear tangential emergency escape", async () => {
  const f = fixture(), body = f.w.bodies.find(b => b.id === "planet-4-moon-1"), pose = S.bodyPose(f.w.bodies, body.id, 0);
  Object.assign(f.ship, { layer: 0, x: pose.x + body.radius + f.ship.radius + 300, y: pose.y,
    vx: pose.vx - 20, vy: pose.vy });
  const Safety = require("../captain-safety.js"), packet = C.observation(f.w, S, f.ship);
  const gravity = S.gravity(f.w.bodies, f.ship, 0), braking = Math.max(1e-9, S.acceleration(f.ship) - Math.max(0, -gravity.x));
  const duration = Math.min(120, Math.max(5, 20 / braking + 3));
  assert.equal(Safety.surfaceForecast(packet, { own: f.ship, horizon: 600, requiredKm: 2,
    flight: { mode: "burn", heading: 0, power: 1, duration } }).status, "impact");
  const flight = S.clone(f.ship.flight), systems = S.clone(f.ship.systems);
  await f.tick(0);
  assert.equal(f.ship.flight.mode, "burn");
  assert.notEqual(f.ship.flight.heading, 0);
  assert.equal(f.ship.flight.emergencyPower, true);
  const installed = f.ship.captain.lastDecision;
  assert.equal(installed.status, "decided");
  assert.equal(installed.decision.actionId, "surface-safety");
  const trigger = f.w.events.find(e => e.activity?.id === "surface-safety").activity.trigger;
  assert.equal(trigger.escape.forecast.status, "clear");
  assert.equal(trigger.escape.bestEffort, false);
  assert.ok(trigger.escape.forecast.minClearanceKm > 0);
  assert.deepEqual(f.ship.systems, systems);
  assert.deepEqual(require("../mission-ledger.cjs").flightBelow(f.ship,
    { ownerShipId: f.ship.id, ownerKind: "flight-response", ownerId: "surface-safety" }).flight, flight);
  assert.doesNotThrow(() => Safety.check(C.observation(f.w, S, f.ship), { flight: (({ startedAt, ...rest }) => rest)(f.ship.flight) },
    { minHorizon: 600 }));
});
test("surface release preserves saved timed clocks, and never resumes an inward plan that still impacts", async () => {
  for (const startedAt of [-200, 0]) {
    const f = fixture(), body = f.w.bodies.find(b => b.id === "planet-4-moon-1"), pose = S.bodyPose(f.w.bodies, body.id, 0);
    Object.assign(f.ship, { layer: 0, x: pose.x + body.radius + f.ship.radius + 300, y: pose.y,
      vx: pose.vx - 20, vy: pose.vy, flight: { mode: "burn", heading: Math.PI, power: 1, duration: 120, startedAt } });
    const saved = S.clone(f.ship.flight);
    await f.tick(0);
    assert.equal(f.ship.captain.lastDecision.decision.actionId, "surface-safety");
    const escape = S.clone(f.ship.flight), revision = f.ship.flightRevision;
    f.ship.vx = pose.vx + 20;
    await f.tick(5);
    if (startedAt === -200) {
      assert.equal(f.ship.captain.lastDecision.decision.actionId, "surface-safety-release");
      assert.deepEqual(f.ship.flight, saved, "expired inward burn is not restarted during release validation or application");
      assert.equal(require("../mission-ledger.cjs").flightResponse(f.ship, "surface"), undefined);
    } else {
      assert.deepEqual(f.ship.flight, escape, "outbound radial motion alone does not certify the saved plan safe");
      assert.equal(f.ship.flightRevision, revision);
    }
    assert.equal(f.runtime.entries.some(e => e.status === "fallback"), false);
  }
});
test("proximity uses only received ranged evidence, age, uncertainty, layer and relative motion", async () => {
  const f = fixture({ proximity: { range: 100, horizon: 30, maxAge: 60 } });
  Object.assign(f.ship, { x: 0, y: 0, vx: 0, vy: 0, layer: 1 });
  await f.tick(0);
  const data = { id: "approaching", kind: "track", layer: 1, x: 1000, y: 0, vx: -50, vy: 0,
    epoch: 0, positionSigma: 5, velocitySigma: 0 };
  f.w.intel.a.contacts.push({ ...data, ownerId: f.w.ships[1].id });
  await f.tick(1); assert.equal(f.seen.length, 1, "Undelivered pooled evidence cannot alert.");
  for (const [id, patch] of [["stale", { epoch: -100 }], ["deep", { layer: 2 }],
    ["friendly", { kind: "friendly" }],
    ["bearing", { x: undefined }], ["receding", { vx: 50 }]]) {
    F.receive(f.w, f.ship, { id, kind: "contact", originId: f.ship.id, data: { ...data, id, ...patch },
      observedAt: 0, sentAt: 0 });
  }
  await f.tick(2); assert.equal(f.seen.length, 2, "New delivered contacts trigger a watch review, but no proximity alert.");
  assert.equal(f.seen[1].alerts.some(a => a.event === "threat-proximity"), false);
  F.receive(f.w, f.ship, { id: "real-report", kind: "contact", originId: f.ship.id, data, observedAt: 0, sentAt: 0 });
  await f.tick(3); assert.equal(f.seen.length, 3, "The first qualifying alert bypasses quiet review.");
  assert.equal(f.seen[2].alerts[0].detail.contactId, "approaching");
  await f.tick(31); assert.equal(f.seen.length, 4, "A delivered CV track leaving the threat band merits a watch review.");
});
test("reaction settings cannot disable core monitoring or grant authority", () => {
  for (const reactions of [{ core: false }, { cooldownSeconds: 0 }, { damageFraction: 0 },
    { navigationSeconds: 1000 }, { proximity: { range: 1 } }])
    assert.throws(() => C.validateProgram({ ...C.standingOrders(), reactions }), { code: "CAPTAIN_PROGRAM" });
});
test("urgent trigger state and decisions reconstruct exactly without provider calls", async () => {
  const first = fixture(), initial = S.clone(first.w);
  await first.tick(0); first.ship.inventory[0].hp -= 1; await first.tick(1);
  const runtime = Object.assign(C.createRuntime({ replay: true, entries: first.runtime.entries,
    strategy: { id: "reaction-test", version: "1", decide() { assert.fail("Replay cannot query a provider."); } } }), { turn: 0 });
  await C.review(initial, S, runtime);
  initial.time = 1; initial.ships[0].inventory[0].hp -= 1; await C.review(initial, S, runtime);
  assert.deepEqual(S.clone(initial), S.clone(first.w));
});
test("material damage alerts and captain input carry own received-beam bearings without range or identity", async () => {
  const f = fixture(), other = f.w.ships[1], module = f.ship.inventory[0];
  await f.tick(0);
  const receipt = (ship, at, incidenceBearing) => { f.w.time = at;
    S.record(f.w, "combat-light-received", { side: ship.side, shipId: ship.id, at, energy: .2, phenomenon: "directed-energy",
      incidenceBearing, incidenceBearingSigma: .035, basis: "own hardware receipt" }); };
  receipt(f.ship, .5, 1.0); receipt(f.ship, .8, 1.03); receipt(f.ship, .9, -2);
  receipt(other, .9, 2.5);
  module.hp -= .1; await f.tick(1);
  receipt(f.ship, 1.5, 3); f.w.time = 1;
  const packet = f.seen.at(-1), alert = packet.alerts.find(a => a.event === "damage");
  assert.ok(packet.urgent);
  const beams = alert.detail.incomingBeams;
  assert.equal(beams.receipts, 3);
  assert.deepEqual(beams.groups.map(g => g.receipts), [1, 2], "newest cluster first; other hulls' receipts excluded");
  assert.ok(Math.abs(beams.groups[1].bearing - 1.015) < 1e-3 && beams.groups[1].bearingSigma === .035);
  assert.equal(beams.groups[0].lastAt, .9); assert.ok(Math.abs(beams.groups[0].age - .1) < 1e-9);
  assert.match(beams.basis, /no range, emitter identity or affiliation/);
  assert.deepEqual(packet.own.incomingBeams, beams, "receiver-local captain state carries the same evidence");
  assert.doesNotMatch(JSON.stringify(packet.own.incomingBeams), /"(range|x|y|actorId|pulseId|sourceId|emitterId|side|shipId)":/);
  assert.equal(JSON.stringify(packet).includes(other.id), false, "no opposing identity reaches the captain");
  const later = C.observation(f.w, S, f.ship, null, { at: 70 });
  assert.equal(later.own.incomingBeams, undefined, "old receipts age out of the recent window");
  assert.equal(C.observation(f.w, S, f.ship, null, { at: 1.6 }).own.incomingBeams.receipts, 4);
});
test("G26 own incoming-beam bearings survive public event-ring eviction by busy shield telemetry", async () => {
  const f = fixture(); await f.tick(0);
  f.w.time = 10;
  S.record(f.w, "combat-light-received", { side: f.ship.side, shipId: f.ship.id, at: 10, energy: .2,
    phenomenon: "directed-energy", incidenceBearing: .7, incidenceBearingSigma: .03 });
  for (let i = 0; i < 1200; i++) S.record(f.w, "combat-shield", { side: f.ship.side, shipId: f.ship.id, at: 10 + i / 1000 });
  assert.equal(f.w.events.some(e => e.type === "combat-light-received"), false, "the public ring evicted the receipt");
  f.w.time = 12;
  const packet = C.observation(f.w, S, f.ship, null, { at: 12 });
  assert.equal(packet.own.incomingBeams.receipts, 1);
  assert.ok(Math.abs(packet.own.incomingBeams.groups[0].bearing - .7) < 1e-9);
  assert.ok(Math.abs(S.observe(f.w, "a").own.find(s => s.id === f.ship.id).incomingBeams.groups[0].bearing - .7) < 1e-9,
    "the commander's own-hull view carries the same retained bearing");
  assert.equal(S.observe(f.w, "b").own.some(s => s.incomingBeams), false, "no other side receives the receipt");
  for (let i = 0; i < 200; i++) S.record(f.w, "combat-light-received", { side: f.ship.side, shipId: f.ship.id, at: 200 + i / 10,
    incidenceBearing: 0, energy: .1 });
  assert.equal(f.w.incomingLight[f.ship.id].length, 96, "retention is bounded per hull");
});
// Warhead-deathball experiment geometry (rules 17, A2/P3 seed 1; also checked under rules 18): craft b-2 {drive 2, warhead 1} at t=61.25,
// 2,164 km from Rime 1 (planet-4-moon-1) and closing at 72.7 km/s, 1.25 s into a validated intercept
// [deflection burn 8.65 s, coast 2.6 s, strike]. The straight-line 30 s warning fired; the reflex then overrode
// the plan mid-burn and the kill slipped from about 89 s to about 200 s.
function rimeApproach(flight, state = {}, rulesVersion = 21) {
  const w = S.create(1001, 8, { scenario: "skirmish-v2", defenderSide: "a", budget: 125, rulesVersion, timeLimit: 1350 });
  require("./helpers/historical-gravity.cjs")(w);
  const pb = S.observe(w, "b").plan, pa = S.observe(w, "a").plan, policy = w.deploymentBudgetPolicy;
  w.deploymentBudgetPolicy = null;
  try {
    S.deploy(w, "b", { ...pb, ships: [{ ...pb.ships[0], id: "b-2", name: "craft", modules: { drive: 2, warhead: 1 } }] });
    S.deploy(w, "a", { ...pa, ships: pa.ships.slice(0, 1) });
  } finally { w.deploymentBudgetPolicy = policy; }
  const ship = w.ships.find(s => s.id === "b-2");
  Object.assign(ship, { layer: 0, x: 2516993.594554529, y: 1200125.547477023, vx: -82.18449193781481, vy: 49.92693483164407,
    ...state, flight: { ...flight, startedAt: 60 }, flightRevision: 2,
    flightProgress: { index: 0, startedAt: 60, status: "running", transitions: [], goal: null } });
  w.intel.b.contacts.push({ ownerId: "b-2", id: "contact-b-2-2", kind: "track", layer: 0, x: 2514980.14, y: 1200931.76,
    vx: -13.587, vy: 27.863, epoch: 61.25, receivedAt: 57.75, deliveredAt: 58.25, positionSigma: 4.37, velocitySigma: .654,
    confidence: .95 });
  w.time = 61.25;
  w.turnReport = { startTime: 60, endTime: 61.25, sides: { a: { counts: {}, ships: {}, notices: [], omittedNotices: 0 },
    b: { counts: {}, ships: {}, notices: [], omittedNotices: 0 } } };
  const runtime = Object.assign(C.createRuntime({ strategy: { id: "rime", version: "1", async decide() { return { kind: "continue" }; } } }), { turn: 1 });
  return { w, ship, review: () => C.review(w, S, runtime) };
}
const rimeIntercept = { mode: "sequence", legs: [{ mode: "burn", heading: 1.2639361177436914, power: 1, duration: 8.65 },
  { mode: "coast", duration: 2.6 }, { mode: "strike", contactId: "contact-b-2-2", horizon: 180, timeout: 900, emergencyPower: true }] };
for (const rulesVersion of [21]) {
test(`surface reflex defers to the experiment's validated intercept whose own forecast clears Rime 1 (rules ${rulesVersion})`, async () => {
  const f = rimeApproach(rimeIntercept, {}, rulesVersion);
  assert.equal(f.w.rules.version, rulesVersion);
  await f.review();
  const alert = f.w.events.find(e => e.type === "captain-alert" && e.alert.event === "navigation-danger");
  assert.equal(alert?.alert.detail.bodyId, "planet-4-moon-1", "the straight-line warning still fires");
  assert.deepEqual(f.ship.flight.legs.map(l => l.mode), ["burn", "coast", "strike"], "the validated plan keeps control");
  assert.equal(f.ship.flight.startedAt, 60);
  assert.equal(f.w.events.some(e => e.type === "captain-decision" && e.activity?.id === "surface-safety"), false);
  const deferred = f.w.events.filter(e => e.type === "captain-surface-deferred");
  assert.equal(deferred.length, 1);
  const forecast = deferred[0].activity.trigger.forecast;
  assert.equal(forecast.status, "clear");
  assert.equal(forecast.minClearanceBodyId, "planet-4-moon-1");
  assert.ok(forecast.minClearanceKm > forecast.requiredKm && forecast.minClearanceKm < 200, JSON.stringify(forecast));
  assert.ok(forecast.horizonSeconds > 90, "forecast spans the braking horizon, not just the 30 s warning");
  assert.match(forecast.basis, /Receiver-local/);
  assert.equal(f.w.turnReport.sides.b.surfaceOverrides, undefined);
  assert.equal(f.w.turnReport.sides.b.captainActivity["b-2"].entries[0].id, "surface-safety");
  f.w.time = 62; await f.review();
  assert.equal(f.w.events.filter(e => e.type === "captain-surface-deferred").length, 1, "one record per flight revision");
});
test(`surface reflex overrides an impacting standing plan and reports the plan, forecast and recovery must-see (rules ${rulesVersion})`, async () => {
  // Same hull, epoch and moon; a radial 40 km/s approach whose [coast, strike] plan is forecast to hit the surface.
  const probe = rimeApproach(rimeIntercept, {}, rulesVersion), moon = probe.w.bodies.find(b => b.id === "planet-4-moon-1");
  const pose = S.bodyPose(probe.w.bodies, moon.id, 61.25), ux = probe.ship.x - pose.x, uy = probe.ship.y - pose.y, r = Math.hypot(ux, uy);
  const distance = moon.radius + 1.2 + 1150;
  const f = rimeApproach({ mode: "sequence", legs: [{ mode: "coast", duration: 20 }, rimeIntercept.legs[2]] },
    { x: pose.x + ux / r * distance, y: pose.y + uy / r * distance, vx: pose.vx - 40 * ux / r, vy: pose.vy - 40 * uy / r }, rulesVersion);
  assert.equal(f.w.rules.version, rulesVersion);
  await f.review();
  const decision = f.w.events.find(e => e.type === "captain-decision" && e.activity?.id === "surface-safety");
  assert.ok(decision, JSON.stringify(f.ship.captain.lastDecision?.error));
  assert.equal(f.ship.flight.mode, "burn");
  const trigger = decision.activity.trigger;
  assert.equal(trigger.forecast.status, "impact");
  assert.equal(trigger.forecast.impactBodyId, "planet-4-moon-1");
  assert.deepEqual(trigger.overrode, { flightRevision: 2, mode: "sequence", legs: ["coast", "strike"], legIndex: 0, startedAt: 60 });
  assert.match(trigger.reason, /overrode the standing flight: the standing flight forecast impacts planet-4-moon-1/);
  assert.match(trigger.recovery, /preview_draft an outward or tangential leg/);
  const row = f.w.turnReport.sides.b.surfaceOverrides["b-2"];
  assert.equal(row.forecast.status, "impact"); assert.deepEqual(row.overrode.legs, ["coast", "strike"]);
  const notice = P.situation(P.commander(S.observe(f.w, "b"))).notices.surfaceOverrides;
  assert.equal(notice.count, 1);
  assert.equal(notice.rows[0].shipId, "b-2");
  assert.match(notice.rows[0].recovery, /outward or tangential/);
  assert.deepEqual(notice.rows[0].inspect, { kind: "flight", id: "b-2", facet: "full" });
});
}
