"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../system-model.js");
const F = require("../fleet-intelligence.js");
const I = require("../system-intercept.js");
const B = require("../system-battle.js");
const Commands = require("../play-commands.js");

// A strike craft homes on its own delivered estimate while the true target sits `offset` km to one side.
function world(rulesVersion, offset, options = {}, range = 10000) {
  const w = S.create(1573, 12, { rulesVersion, ...options });
  for (const side of ["a", "b"]) {
    const p = S.observe(w, side).plan; p.ships = [p.ships[5]];
    p.ships[0].modules = side === "a" ? { drive: 2, warhead: 1 } : { drive: 2, warhead: 1, capture: 1 };
    S.deploy(w, side, p);
  }
  const [m, t] = w.ships;
  Object.assign(m, { x: 20000, y: 600, vx: 240, vy: 0, layer: 2 });
  Object.assign(t, { x: m.x + range, y: 600 + offset, vx: 20, vy: 0, layer: 2 });
  for (const mod of t.inventory.filter(x => x.type === "warhead")) mod.hp = 0;
  S.Topology.derive(t);
  w.intel.a.contacts = [{ id: "estimate", kind: "track", ownerId: m.id, layer: 2, x: t.x, y: 600, vx: 20, vy: 0,
    epoch: 0, deliveredAt: 0, positionSigma: 2, velocitySigma: .05 }];
  F.receive(w, m, { id: "e0", kind: "contact", receiverLocal: true, originId: m.id,
    observedAt: 0, sentAt: 0, data: w.intel.a.contacts[0] }, { at: 0 });
  return { w, m, t };
}
async function strike(rulesVersion, offset, extra = {}) {
  const s = world(rulesVersion, offset);
  S.applyCommands(s.w, "a", { groups: [{ shipIds: [s.m.id], flight: { mode: "strike", contactId: "estimate", horizon: 120, ...extra } }] });
  await S.advance(s.w, 60);
  return s;
}

test("rules 17 keep the fixed proximity trigger: an 8 km pass beside the estimate produces nothing", async () => {
  const { m, t } = await strike(17, 8);
  assert.equal(m.interceptPlan.execution.terminalReason, "reached-fuse-range");
  assert.ok(m.alive && t.alive);
});

test("rules 18 trigger at the estimated closest approach and retain the exact terminal arming gate after loss", async test => {
  const Play = require("../play-state.js");
  const { w, m, t } = world(18, 8);
  test.after(() => B.discard(w));
  w.time = 125.625;
  const observedAt = 123.125, estimate = { ...w.intel.a.contacts[0], epoch: 125.125, measurementEpoch: observedAt,
    deliveredAt: 125.375 };
  w.intel.a.contacts = [estimate];
  F.receive(w, m, { id: "late-estimate", kind: "contact", receiverLocal: true, originId: m.id,
    observedAt, sentAt: estimate.deliveredAt, data: estimate }, { at: estimate.deliveredAt });
  w.history = {}; w.moduleHistory = {};
  S.remember(w);
  const flightGoal = S.flightGoal, gates = new Map(), contactId = `receiver:${JSON.stringify([m.id, "estimate"])}`;
  test.mock.method(S, "flightGoal", (ship, flight, bodies, at, contacts, fix) => {
    const result = flightGoal(ship, flight, bodies, at, contacts, fix);
    if (ship.id === m.id && flight.until?.contactId === contactId && result.reached)
      gates.set(at, { localContactId: result.contactId, observedAt: result.observedAt,
        rangeKm: result.distance, rangeLimitKm: flight.until.range });
    return result;
  });
  S.applyCommands(w, "a", { groups: [{ shipIds: [m.id], flight: {
    mode: "strike", contactId, horizon: 120, armRange: 110,
  } }] }, { assess: false });
  // Exercise an installed designation separately from ingress canonicalization.
  m.flight.contactId = contactId;
  await S.advance(w, 60);
  const e = m.interceptPlan.execution;
  assert.equal(m.interceptPlan.fuseMode, "closest-approach");
  assert.equal(e.terminalReason, "detonation-commanded");
  assert.ok(e.fuse.estimatedMiss <= e.fuse.threshold);
  assert.ok(!m.alive && !t.alive);
  const view = S.observe(w, "a"), text = JSON.stringify(view);
  assert.ok(!text.includes("actualMissDistance") && !text.includes("warhead-truth"), "players never receive truth miss distance");
  assert.equal(view.rules.fusePolicy, "strike-armed-v1");
  assert.equal(view.rules.blastRadius, 12);
  const read = Play.inspect(Play.commander(view), { kind: "flight", id: m.id, facet: "full" }).data.strikeExecution;
  for (const type of ["warhead-armed", "combat-blast"]) {
    const receipt = w.events.find(e => e.type === type && e.shipId === m.id);
    assert.equal(read.events.find(e => e.type === type).at, receipt.at);
  }
  const latch = read.events.find(e => e.type === "warhead-armed");
  assert.equal(latch.contactId, contactId);
  assert.equal(latch.armingEvidence.localContactId, "estimate");
  assert.equal(latch.armingEvidence.observedAt, observedAt);
  assert.equal(latch.armingEvidence.rangeLimitKm, 110);
  assert.deepEqual(latch.armingEvidence, gates.get(latch.at));
  assert.ok(view.events.every(event => !event.armingEvidence), "the general event ring is unchanged");
  assert.deepEqual(Object.keys(read.events.find(e => e.type === "combat-blast")).sort(), ["at", "type"]);
  const other = S.observe(w, "b");
  assert.ok(other.turnReport.notices.every(event => !event.armingEvidence));
  const opposing = Play.inspect(Play.commander(other), { kind: "flight", id: t.id, facet: "full" }).data.strikeExecution;
  assert.equal(opposing.events.some(e => ["warhead-armed", "combat-blast"].includes(e.type)), false);
});

test("rules 18 trigger on a wrong estimate leaves a distant target unaffected and reports no confirmed outcome", async () => {
  const { w, m, t } = await strike(18, 20);
  assert.equal(m.interceptPlan.execution.terminalReason, "detonation-commanded");
  assert.ok(!m.alive && t.alive);
  assert.ok(!JSON.stringify(S.observe(w, "a")).includes("actualMissDistance"));
});

test("v21 rejects a passing estimate without a physical hull in range; v20 still detonates", async () => {
  const Play = require("../play-state.js");
  const control = await strike(20, 15, { arm: "immediate" });
  assert.ok(!control.m.alive && control.t.alive);
  const { w, m, t } = await strike(21, 15, { arm: "immediate" });
  assert.ok(m.alive && t.alive);
  assert.equal(m.flight.mode, "strike", "the miss does not terminate flight");
  const own = S.observe(w, "a"), miss = own.events.find(e => e.type === "warhead-fuse-miss");
  assert.ok(miss);
  const read = Play.inspect(Play.commander(own), { kind: "flight", id: m.id, facet: "full" }).data.strikeExecution;
  assert.deepEqual(read.events.find(e => e.type === "warhead-fuse-miss"), { type: miss.type, at: miss.at });
  assert.equal(read.events.some(e => e.type === "combat-blast"), false);
  assert.ok(!S.observe(w, "b").events.some(e => e.type === "warhead-fuse-miss"));
});

test("v21 rejects armed fixed-radius timing without physical proximity", async () => {
  const { m, t } = await strike(21, 15, { arm: "immediate", fuseRadius: 4 });
  assert.ok(m.alive && t.alive);
});

test("v21 strike survives a checkpoint before physical closest approach", async () => {
  const { w, m } = world(21, 8);
  S.applyCommands(w, "a", { groups: [{ shipIds: [m.id], flight: {
    mode: "strike", contactId: "estimate", horizon: 120, arm: "immediate",
  } }] });
  await B.enter(w, S, [[m.id, w.ships[1].id]]);
  await B.advance(w, S, 20);
  assert.ok(m.alive);
  const native = await S.exportRuntime(w), resumed = S.clone(B.saveView(w, native));
  await S.restoreRuntime(resumed, native);
  await Promise.all([S.advance(w, 60), S.advance(resumed, 60)]);
  const detonations = world => world.events.filter(e => e.type === "combat-blast");
  assert.equal(detonations(w).length, 1);
  assert.deepEqual(detonations(resumed), detonations(w));
});

test("v21 conditional strike previews and executes a cold terminal pass after its boost and coast", async test => {
  const { w, m, t } = world(21, 0, {}, 1760);
  test.after(() => B.discard(w));
  const command = conditional => ({ groups: [{ shipIds: [m.id], flight: { mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: .4, duration: .5 },
    { mode: "coast", duration: 1 },
    { mode: "strike", contactId: "estimate", horizon: 30, timeout: 30,
      ...(conditional ? { terminalThrust: "if-needed" } : {}) },
  ] } }] });
  const boostDeltaV = S.acceleration(m) * .4 * .5, initialSpeed = m.vx;
  const preview = S.preview(w, "a", command(true), { horizon: 7.8 }).paths[0];
  assert.ok(Math.abs(preview.propulsion.deltaV - boostDeltaV) < 1e-9);
  assert.ok(preview.strikeForecast.armedAt > 1.5);
  const ordinary = S.preview(w, "a", command(false), { horizon: 7.8 }).paths[0];
  assert.ok(ordinary.propulsion.deltaV > boostDeltaV + 1, "omitting the option still powers the terminal leg");
  const validation = S.validateCommands(w, "a", command(true));
  assert.ok(validation.warnings.some(w => w.code === "STRIKE_STANDING_INTENT_TIMEOUT" && w.blocking === false));
  S.applyCommands(w, "a", command(true));
  await B.enter(w, S, [[m.id, t.id]]);
  await B.advance(w, S, 7.8);
  assert.ok(m.alive && t.alive);
  assert.equal(m.interceptPlan.execution.guidanceMode, "coast-on-pass");
  assert.ok(Math.abs(m.vx - (initialSpeed + boostDeltaV)) < 1e-8, "native flight adds no terminal thrust");
  assert.equal(m.vy, 0);
  const armed = w.events.find(e => e.type === "warhead-armed" && e.shipId === m.id);
  assert.ok(armed && Math.abs(armed.at - preview.strikeForecast.armedAt) < 1e-8);
  await B.advance(w, S, 2);
  assert.ok(!m.alive && !t.alive && w.events.some(e => e.type === "combat-blast"));
});

test("v21 conditional strike corrects a modest lateral maneuver using the same live delivered track", async test => {
  const w = S.create(1573, undefined, { budget: 50, rulesVersion: 21, scenario: "skirmish-v3", defenderSide: "b" });
  test.after(() => B.discard(w));
  for (const side of ["b", "a"]) {
    const plan = S.observe(w, side).plan;
    const modules = side === "a" ? [{ drive: 4, warhead: 1 }, { drive: 4, warhead: 1 }, { drive: 1, sensor: 3 }] :
      [{ drive: 1, shield: 1 }, { drive: 1, capture: 1 }];
    const spare = 50 - modules.flatMap(Object.entries).reduce((sum, [type, count]) => sum + S.COSTS[type] * count, 0);
    modules[side === "a" ? 2 : 0].drive += spare;
    plan.ships = modules.map((kit, i) => ({ ...plan.ships[i], id: `${side}-${i}`, modules: kit }));
    delete plan.arrivalGroups;
    S.deploy(w, side, plan);
  }
  const positions = { "a-0": [-102, -7], "a-1": [107, 6], "a-2": [3, -28], "b-0": [0, 0], "b-1": [290000, 300000] };
  for (const ship of w.ships) {
    const [x, y] = positions[ship.id];
    Object.assign(ship, { layer: 0, x: 1800000 + x, y: 1300000 + y, vx: 1.5, vy: 0,
      flight: { mode: "coast" }, nextFleetReport: 10000 });
    Object.assign(ship.systems.sensor, { mode: "off", active: false });
    ship.systems.laser.enabled = ship.systems.shield.enabled = false;
  }
  const [m, probe, target] = ["a-0", "a-2", "b-0"].map(id => w.ships.find(s => s.id === id));
  const apply = (side, ship, order) => S.applyCommands(w, side, { groups: [{ shipIds: [ship.id], ...order }] },
    { assess: false, diagnostics: false });
  S.remember(w);
  F.settleBubbles(w);
  apply("a", probe, { systems: { sensor: { mode: "fixed", active: true, heading: Math.PI / 2 - .1067357, width: Math.PI / 5 } } });
  await S.advance(w, 60);
  const ranged = () => S.receiverCombatContacts(m, [], w.time).filter(q => q.kind === "track");
  const contact = ranged().find(q => (q.sensorSourceId ?? q.sourceId) === probe.id);
  assert.ok(contact, "the probe supplied real range to the missile's bubble");
  apply("a", m, { flight: { mode: "sequence", legs: [
    { mode: "burn", heading: .1189193317, power: .4089345349, duration: 6.4 },
    { mode: "coast", duration: 25.6 },
    { mode: "strike", contactId: contact.id, timeout: 34, horizon: 30, terminalThrust: "if-needed",
      armRange: 90, fuseMaxAge: 24, fuseMaxSigma: 20 },
  ] } });
  apply("b", target, { flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 9 },
    { mode: "burn", heading: Math.PI / 2, power: .035, duration: 50 },
  ] } });
  await B.advance(w, S, 33.5);
  const execution = m.interceptPlan.execution;
  assert.equal(execution.guidanceMode, "correcting");
  assert.equal(execution.heldGuidance.targetId, contact.id);
  assert.ok(execution.heldGuidance.force.y > 0);
  assert.ok(ranged().some(q => q.id === contact.id && F.observationEpoch(q) > 92));
  await B.advance(w, S, 20);
  assert.ok(!target.alive && w.events.some(e => e.type === "combat-blast" && e.shipId === m.id));
});

test("v21 conditional thrust drops held power on missing, old, suspect or ambiguous evidence", () => {
  for (const kind of ["missing", "old", "suspect", "ambiguous"]) {
    const { w, m } = world(21, 0, {}, 550), S21 = S.interceptAPI(w);
    const flight = { mode: "strike", contactId: "designated", terminalThrust: "if-needed", startedAt: 0, horizon: 30 };
    const measuredAt = kind === "old" ? -10 : 0;
    const q = { ...w.intel.a.contacts[0], aliases: ["designated"], measurementEpoch: measuredAt, y: m.y + 30 };
    assert.ok(I.guide(m, flight, w.bodies, 0, [q], S21).y > 0, kind);
    const next = kind === "missing" ? [] : kind === "ambiguous" ? [q, { ...q, id: "second-hypothesis" }] :
      kind === "suspect" ? [{ ...q, crossFix: { suspect: true } }] : [q];
    assert.deepEqual(I.guide(m, flight, w.bodies, .025, next, S21), { x: 0, y: 0 }, kind);
    assert.equal(m.interceptPlan.execution.guidanceMode, "waiting-for-current-track");
    assert.equal(m.interceptPlan.execution.arming.armedAt, null);
    assert.ok(I.guide(m, flight, w.bodies, .05, [{ ...q, epoch: .05, measurementEpoch: .05, deliveredAt: .05 }], S21).y > 0);
    assert.equal(m.interceptPlan.execution.heldGuidance.targetId, q.id);
  }
});

test("v21 conditional coast still checks the same public surface as powered terminal guidance", () => {
  const { w, m } = world(21, 0), body = w.bodies.find(b => b.kind === "star");
  Object.assign(m, { layer: 0, x: body.radius + m.radius + 1, y: 0, vx: -80, vy: 0 });
  m.systems.surfaceAvoidance = true;
  const track = { ...w.intel.a.contacts[0], layer: 0, x: body.radius - 15, y: 0, vx: 0 };
  const flight = { mode: "strike", contactId: track.id, terminalThrust: "if-needed", startedAt: 0, horizon: 30 };
  assert.deepEqual(I.guide(m, flight, w.bodies, 0, [track], S.interceptAPI(w)), { x: 0, y: 0 });
  assert.equal(m.interceptPlan.execution.guidanceMode, "coast-on-pass");
  assert.equal(m.interceptPlan.execution.terminalReason, "terrain-unsafe");
  assert.equal(m.interceptPlan.execution.blockingBodyId, body.id);
});

test("conditional terminal thrust is a closed v21-only strike field", () => {
  const flight = { mode: "strike", contactId: "estimate", terminalThrust: "if-needed" };
  Commands.validate(flight, Commands.flight);
  assert.throws(() => Commands.validate({ mode: "coast", terminalThrust: "if-needed" }, Commands.flight));
  assert.throws(() => Commands.validate({ ...flight, terminalThrust: "always" }, Commands.flight));
  const { w, m } = world(20, 0);
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [m.id], flight }] }, { assess: false }),
    error => error.issues.some(issue => issue.code === "TERMINAL_THRUST_UNSUPPORTED"));
});

test("v21 authorized surface destruction truncates the preview at native impact, without an armed blast", async () => {
  const { w, m, t } = world(21, 15), star = w.bodies.find(b => b.kind === "star");
  Object.assign(m, { layer: 0, x: star.radius + 980, y: 0, vx: -110, vy: 0 });
  const command = { groups: [{ shipIds: [m.id], flight: {
    mode: "strike", contactId: "estimate", arm: "immediate", horizon: 80, impactBodyId: star.id,
  } }] };
  // Guidance has a fresh delivered aim on the impact chord; the actual
  // counterpart is in another layer, so nothing can gate a detonation.
  const estimate = { ...w.intel.a.contacts[0], layer: 0, x: star.radius - 200, y: 0, vx: 0, vy: 0 };
  w.intel.a.contacts = [estimate];
  F.receive(w, m, { id: "e1", kind: "contact", receiverLocal: true, originId: m.id,
    observedAt: 0, sentAt: 0, data: estimate }, { at: 0 });
  const preview = S.preview(w, "a", command, { horizon: 60 });
  const path = preview.paths.find(p => p.id === m.id);
  assert.equal(path.failure.code, "EXPECTED_SURFACE_LOSS");
  assert.equal(path.points.at(-1).time, path.impact.time);
  assert.ok(preview.warnings.some(warning => warning.shipId === m.id && warning.code === "EXPECTED_SURFACE_LOSS" && warning.mustSee));
  S.applyCommands(w, "a", command);
  await B.enter(w, S, [[m.id, t.id]]);
  await S.advance(w, 60);
  assert.ok(w.events.some(e => e.type === "warhead-armed"));
  const impact = w.events.find(e => e.type === "combat-surface-absorbed" && e.shipId === m.id);
  assert.ok(impact && Math.abs(impact.at - path.impact.time) < 1e-8, `${impact?.at} vs ${path.impact.time}`);
  assert.ok(!m.alive && t.alive && !w.events.some(e => e.type === "combat-blast"));
});

test("a 32 km estimated pass stays outside the capped trigger margin before and after closest approach", () => {
  const { w, m, t } = world(18, 8), target = w.intel.a.contacts[0];
  Object.assign(t, { x: m.x, y: m.y + 8, vx: m.vx, vy: m.vy });
  Object.assign(target, { x: m.x + (m.vx - target.vx) * .025, y: m.y + 32.125, positionSigma: 100 });
  const flight = { mode: "strike", contactId: target.id, startedAt: 0, horizon: 120 };
  m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range",
    closestApproach: .33, execution: {} };
  const api = S.interceptAPI(w), execution = m.interceptPlan.execution;
  I.update(m, flight, 0, [target], api);
  assert.equal(execution.predictedPass.threshold, 24);
  assert.equal(execution.predictedPass.estimatedMiss, 32.125);
  assert.equal(execution.predictedPass.fires, false);
  assert.equal(execution.fuse, undefined);
  m.x += m.vx * .05;
  I.update(m, flight, .05, [target], api);
  assert.equal(execution.predictedPass.fires, false);
  assert.equal(execution.fuse, undefined);
  assert.equal(execution.terminalReason, undefined);
});

test("an eligible estimated pass already behind the craft commands now without backdating", () => {
  const { w, m } = world(18, 20), target = w.intel.a.contacts[0];
  Object.assign(target, { x: m.x - 1, y: m.y + 8 });
  const flight = { mode: "strike", contactId: target.id, startedAt: 0, horizon: 120 };
  m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range", execution: {} };
  const api = S.interceptAPI(w);
  I.update(m, flight, 0, [target], api);
  const execution = m.interceptPlan.execution;
  assert.equal(execution.terminalReason, "detonation-commanded");
  assert.equal(execution.fuse.commandedAt, 0);
  assert.equal(execution.fuse.detonateAt, 0);
  assert.equal(I.commandedFuse(m, flight, 0, api).at, 0);
});
test("predicted fuse status distinguishes an armed future CPA from an imminent but unarmed pass", () => {
  for (const future of [true, false]) {
    const { w, m } = world(18, 20), target = w.intel.a.contacts[0];
    const time = 1, startedAt = future ? 0 : time;
    Object.assign(target, { x: m.x + (future ? 3000 : 0), y: m.y + 8, epoch: time, deliveredAt: time });
    const flight = { mode: "strike", contactId: target.id, startedAt, horizon: 120, arm: "immediate" };
    m.interceptPlan = { status: "found", startedAt, completionKind: "fuse-range", execution: {
      arming: { shipId: m.id, mode: "immediate", startedAt, armedAt: future ? .5 : null },
    } };
    const api = S.interceptAPI(w);
    I.update(m, flight, time, [target], api);
    const e = m.interceptPlan.execution, status = I.strikeReadiness(m, flight, time, [target], api);
    assert.ok(e.predictedPass.estimatedMiss < e.predictedPass.threshold);
    assert.equal(e.predictedPass.fires, false);
    assert.equal(e.fuse, undefined);
    assert.equal(status.status, "blocked");
    assert.ok(status.reasons.includes(future ? "closest-approach-not-yet" : "arming-delay"));
    assert.equal(status.pass.estimatedCurrentRangeKm, e.predictedPass.estimatedCurrentRange);
    assert.equal(status.pass.timeToClosestApproachSeconds, e.predictedPass.timeToClosestApproach);
  }
});
test("latched arming cannot command detonation from nonfinite delivered CPA geometry", () => {
  for (const missing of [{ vx: undefined }, { vx: null }, { epoch: null }]) {
    const { w, m } = world(18, 20), target = { ...w.intel.a.contacts[0],
      x: m.x, y: m.y + 8, vx: 0, vy: 0, epoch: 1, measurementEpoch: 1, deliveredAt: 1, ...missing };
    const flight = { mode: "strike", contactId: target.id, startedAt: 0, horizon: 120 };
    m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range", execution: {
      arming: { shipId: m.id, mode: "terminal", startedAt: 0, armedAt: .5 },
    } };
    I.update(m, flight, 1, [target], S.interceptAPI(w));
    assert.equal(m.interceptPlan.execution.fuse, undefined);
    assert.equal(m.interceptPlan.execution.predictedPass.fires, false);
    assert.equal(m.interceptPlan.execution.terminalReason, undefined);
  }
});

test("an imminent fast pass can command from beyond the largest trigger margin", () => {
  const { w, m } = world(18, 20), target = w.intel.a.contacts[0];
  Object.assign(target, { x: m.x + (m.vx + 600) * .04, y: m.y + 8, vx: -600 });
  const flight = { mode: "strike", contactId: target.id, startedAt: 0, horizon: 120 };
  m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range", execution: {} };
  I.update(m, flight, 0, [target], S.interceptAPI(w));
  const e = m.interceptPlan.execution;
  assert.ok(e.distance > 24);
  assert.ok(Math.abs(e.fuse.detonateAt - .04) < 1e-9);
  assert.equal(e.fuse.estimatedMiss, 8);
  assert.equal(e.predictedPass.fires, true);
});

test("C2 recorded CPA estimates obey imminent timing and optional sigma withholding", () => {
  // Own trigger inputs from source-pinned G1/G2/G7 replays, without opposing truth poses.
  const fixtures = [{
    game: "G1", time: 242, startedAt: 195, armedAt: 239.70000000000002,
    own: { x: 2637367.9631276345, y: -623089.8198705356, vx: -38.641948994354905, vy: 34.90746008478806 },
    estimate: { x: 2637365.3426995687, y: -623096.7248602423, vx: 3.8769389225791246, vy: 28.5997001547518,
      epoch: 241.75, measurementEpoch: 228.24566860449045, deliveredAt: 228.75,
      positionSigma: 6.965328389387152, velocitySigma: .7842492895649177 },
    sigma: 6.968087299726922, ordinarySigma: 6.968090058887303,
    miss: 2.217625077464015e-5, delay: .03883427252702575,
  }, {
    game: "G2", time: 190.10000000000002, startedAt: 180, armedAt: 185.10000000000002,
    own: { x: 2594684.9355341033, y: -770488.7041324965, vx: -7.598593090688219, vy: 23.21261906240833 },
    estimate: { x: 2594962.953552606, y: -771673.5167178147, vx: -10.576022113959516, vy: 41.66197190279266,
      epoch: 161.74647234195882, measurementEpoch: 161.74647234195882, deliveredAt: 162.15,
      positionSigma: .7720937935022016, velocitySigma: .3987672190653944 },
    sigma: 15.146456481998296, ordinarySigma: 81.1871077212911,
    miss: 22.13581396607138, delay: .0011913352083990473,
  }, {
    game: "G7", time: 839.6, startedAt: 780, armedAt: 836.7,
    own: { x: 2649657.6322879433, y: -397024.0770620462, vx: -23.777987374436186, vy: 13.763736688103272 },
    estimate: { x: 2649398.8867026307, y: -398280.4887297442, vx: 6.31095371716154, vy: 30.743682318168048,
      epoch: 798.75, measurementEpoch: 798.25, deliveredAt: 752.6105716544902,
      positionSigma: 14.032018762176257, velocitySigma: 7.044052288888989 },
    sigma: 288.84562001887394, ordinarySigma: 332.93098509970775,
    miss: 1.3338661783751236e-5, delay: .0313448226419124,
  }];
  // Keep the retained source calibration explicit; also test today's rules on the same delivered inputs.
  for (const fixture of fixtures) for (const historical of [true, false]) for (const sigmaGate of [null, 12, 50]) {
    const { w, m } = world(18, 20), target = w.intel.a.contacts[0];
    Object.assign(m, fixture.own, { layer: 0 });
    Object.assign(target, fixture.estimate, { layer: 0 });
    const flight = { mode: "strike", contactId: target.id, startedAt: fixture.startedAt, horizon: 180,
      arm: "terminal", armRange: 100, ...(sigmaGate === null ? {} : { fuseMaxSigma: sigmaGate }) };
    m.interceptPlan = { status: "found", startedAt: fixture.startedAt, completionKind: "fuse-range", execution: {
      arming: { shipId: m.id, mode: "terminal", startedAt: fixture.startedAt, armedAt: fixture.armedAt },
    } };
    const api = S.interceptAPI(w);
    if (historical) api.SENSOR = { ...api.SENSOR, assumedAcceleration: .025 };
    I.update(m, flight, fixture.time, [target], api);
    const expectedSigma = historical ? fixture.sigma : fixture.ordinarySigma;
    const e = m.interceptPlan.execution, fires = sigmaGate === null || expectedSigma <= sigmaGate;
    assert.ok(Math.abs(e.positionSigma - expectedSigma) < 1e-8, `${fixture.game}: propagated covariance`);
    assert.ok(Math.abs(e.targetAge - (fixture.time - fixture.estimate.measurementEpoch)) < 1e-8);
    assert.ok(Math.abs(e.predictedPass.estimatedMiss - fixture.miss) < 1e-6, `${fixture.game}: same-frame miss`);
    assert.ok(Math.abs(e.predictedPass.estimatedClosestApproachAt - fixture.time - fixture.delay) < 1e-8);
    assert.equal(e.predictedPass.fires, fires);
    if (fires) {
      assert.equal(e.terminalReason, "detonation-commanded");
      assert.ok(Math.abs(e.fuse.detonateAt - fixture.time - fixture.delay) < 1e-8);
    } else {
      assert.equal(e.fuse, undefined);
      assert.equal(e.fuseWithheld.reason, "fuse-withheld-uncertain");
      assert.equal(e.arming.armedAt, fixture.armedAt, "sigma veto does not disarm physical proximity");
    }
  }
});

test("fuseMaxSigma withholds a commanded trigger on a high-sigma estimate; the default still fires", () => {
  const run = extra => {
    const { w, m } = world(18, 20), target = w.intel.a.contacts[0];
    Object.assign(target, { x: m.x - 1, y: m.y + 8, positionSigma: 300 });
    const flight = { mode: "strike", contactId: target.id, startedAt: 0, horizon: 120, ...extra };
    m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range", execution: {} };
    const api = S.interceptAPI(w);
    I.update(m, flight, 0, [target], api);
    return { execution: m.interceptPlan.execution, fuse: I.commandedFuse(m, flight, 0, api) };
  };
  const plain = run({});
  assert.equal(plain.execution.terminalReason, "detonation-commanded");
  const reported = e => ({ estimatedMissKm: e.predictedPass.estimatedMiss, positionSigmaKm: e.positionSigma, trackAgeSeconds: e.targetAge });
  const report = Commands.fusePassReport(reported(plain.execution), plain.execution, 12);
  assert.equal(report.fuseQuality.quality, "poor");
  assert.ok(report.fuseQuality.sigmaKm >= 300 && report.fuseQuality.effectProbabilityEstimate < .01);
  assert.match(report.fuseQuality.basis, /own-delivered/);
  assert.ok(report.fuseQuality.recovery);
  const gated = run({ fuseMaxSigma: 50 });
  assert.equal(gated.execution.terminalReason, undefined);
  assert.equal(gated.execution.fuse, undefined);
  assert.equal(gated.fuse.at, undefined, "no commanded detonation epoch");
  assert.ok(gated.fuse.arming, "the warhead stays armed for physical proximity/contact triggers");
  assert.equal(gated.execution.fuseWithheld.reason, "fuse-withheld-uncertain");
  assert.equal(gated.execution.fuseWithheld.fuseMaxSigma, 50);
  assert.equal(gated.execution.predictedPass.withheld, true);
  const gatedReport = Commands.fusePassReport(reported(gated.execution), gated.execution, 12);
  assert.equal(gatedReport.fuseWithheld.reason, "fuse-withheld-uncertain");
  assert.equal(run({ fuseMaxSigma: 400 }).execution.terminalReason, "detonation-commanded");
  assert.ok(Math.abs(Commands.circularHitProbability(0, 24, 12) - (1 - Math.exp(-144 / (2 * 576)))) < 1e-6);
});

test("a missing sigma gate warns about own covariance without promising a trigger, with or without a 5s age gate", () => {
  const Play = require("../play-state.js");
  const { w, m } = world(21, 0), target = w.intel.a.contacts[0];
  target.positionSigma = 300;
  const brief = (flight, submitted = false) => {
    m.flight = flight;
    const leg = flight.mode === "sequence" ? flight.legs[m.flightProgress.index] : flight;
    m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range", fuseMode: "closest-approach", execution:
      w.time > 1 ? { arming: { shipId: m.id, mode: "terminal", startedAt: leg.startedAt, armedAt: leg.startedAt + .5 } } : {} };
    I.update(m, leg, w.time, [target], S.interceptAPI(w));
    const b = Play.decisionSituation(Play.commander({ ...S.observe(w, "a"), submitted })).decisionBrief;
    return [b.mustSee, ...(b.also || [])].find(x => x?.code === "STRIKE_FUSE_UNCERTAIN");
  };
  const flight = { mode: "strike", contactId: target.id, startedAt: 0, horizon: 120 };
  const warning = brief(flight);
  assert.ok(warning.rows[0].sigmaKm >= 300 && warning.rows[0].effectProbabilityEstimate < .01);
  assert.match(warning.message, /No optional predictive age or sigma gate is configured/);
  assert.match(warning.message, /requires arming and a qualifying pass/);
  assert.match(warning.message, /live non-allied hull in physical fuse range/);
  assert.match(warning.message, /not a trigger or hit/);
  assert.equal(brief({ ...flight, fuseMaxSigma: 50 }), undefined);
  w.time = target.epoch = 5.01;
  Object.assign(target, { x: m.x - 1, y: m.y + 8, measurementEpoch: 0, deliveredAt: w.time });
  const r35 = { ...flight, fuseMaxAge: 5, emergencyPower: true, arm: "terminal", armRange: 70 };
  const held = brief(r35);
  assert.equal(m.interceptPlan.execution.fuseWithheld.reason, "fuse-withheld-age");
  assert.equal(m.interceptPlan.execution.fuse, undefined);
  assert.match(held.message, /5s original-measurement age gate withholds predictive triggering/);
  assert.match(held.message, /Armed physical contact\/proximity is not blocked/);
  const call = held.correctiveCall;
  assert.equal(call.tool, "draft_edit");
  assert.equal(call.arguments.shipId, m.id);
  const { startedAt, ...authored } = r35;
  assert.deepEqual(call.arguments.patch, { flight: { ...authored, fuseMaxSigma: 24 } });
  Commands.validate(call.arguments, Commands.editForPhase({ phase: "planning" }));
  assert.deepEqual(m.flight, r35, "the corrective call is not applied");
  assert.equal(brief(r35, true).correctiveCall, undefined);
  w.time = target.epoch = target.deliveredAt = 5;
  target.x = m.x + 25;
  assert.match(brief(r35).message, /5s original-measurement age gate passes on this evidence only/);
  m.flightProgress = { index: 1, startedAt: 1, status: "active" };
  const sequence = { mode: "sequence", legs: [{ mode: "coast", duration: 1 },
    { ...authored, timeout: 120, onFailure: 2, terminalThrust: "if-needed", startedAt: 1 },
    { mode: "coast", duration: 2 }] };
  const staged = brief(sequence);
  assert.match(staged.options, /restarts at leg 1 if sealed/);
  const replacement = staged.correctiveCall.arguments.patch.flight;
  assert.deepEqual(replacement, { mode: "sequence", legs: [sequence.legs[0],
    { ...authored, timeout: 120, onFailure: 2, terminalThrust: "if-needed", fuseMaxSigma: 24 }, sequence.legs[2]] });
  Commands.validate(staged.correctiveCall.arguments, Commands.editForPhase({ phase: "planning" }));
});

test("fuseMaxSigma validates its range and refuses fuseRadius and old fuse policies", () => {
  const now = world(18, 0), order = extra => ({ groups: [{ shipIds: [now.m.id], flight: { mode: "strike", contactId: "estimate", horizon: 120, ...extra } }] });
  assert.throws(() => S.applyCommands(now.w, "a", order({ fuseMaxSigma: .5 })), err => err.issues.some(i => i.field?.includes?.("fuseMaxSigma") || /fuseMaxSigma/.test(i.message)));
  assert.throws(() => S.applyCommands(now.w, "a", order({ fuseMaxSigma: 50, fuseRadius: 4 })), err => err.issues.some(i => i.code === "FUSE_MAX_SIGMA_WITH_RADIUS"));
  S.applyCommands(now.w, "a", order({ fuseMaxSigma: 2000 }));
  const old = world(17, 0);
  assert.throws(() => S.applyCommands(old.w, "a", { groups: [{ shipIds: [old.m.id], flight: { mode: "strike", contactId: "estimate", horizon: 120, fuseMaxSigma: 50 } }] }),
    err => err.issues.some(i => i.code === "FUSE_MAX_SIGMA_UNSUPPORTED"));
});

test("fuseMaxAge uses original measurement age, holds without disarming, and accepts a fresh return", () => {
  for (const limit of [undefined, 10, 20]) {
    const { w, m } = world(18, 20), target = w.intel.a.contacts[0];
    Object.assign(target, { x: m.x, y: m.y + 8, vx: 0, vy: 0,
      epoch: 20, measurementEpoch: 0, deliveredAt: 20 });
    const flight = { mode: "strike", contactId: target.id, startedAt: 0, horizon: 120,
      ...(limit !== undefined ? { fuseMaxAge: limit } : {}) };
    m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range", execution: {
      arming: { shipId: m.id, mode: "terminal", startedAt: 0, armedAt: .5 },
    } };
    const api = S.interceptAPI(w), readiness = I.strikeReadiness(m, flight, 20, [target], api);
    I.update(m, flight, 20, [target], api);
    const e = m.interceptPlan.execution;
    if (limit !== 10) {
      assert.equal(e.terminalReason, "detonation-commanded", "default off and inclusive age boundary");
      continue;
    }
    assert.ok(readiness.reasons.includes("fuse-withheld-age"));
    assert.equal(e.fuse, undefined);
    assert.equal(e.predictedPass.fires, false);
    const report = Commands.fusePassReport({ positionSigmaKm: e.positionSigma, estimatedMissKm: 8 }, e, 12);
    assert.equal(report.fuseWithheld.reason, "fuse-withheld-age");
    assert.equal(report.fuseWithheld.trackAgeSeconds, 20);
    assert.equal(report.fuseWithheld.ageExceeded, true);
    assert.equal(I.commandedFuse(m, flight, 20, api).at, undefined);
    assert.equal(I.commandedFuse(m, flight, 20, api).arming.armedAt, .5);
    target.measurementEpoch = 20;
    assert.equal(I.strikeReadiness(m, flight, 20.05, [target], api).status, "eligible",
      "historical withholding cannot veto a fresh delivered return");
    I.update(m, flight, 20.05, [target], api);
    assert.equal(e.terminalReason, "detonation-commanded");
  }
});

test("age and sigma fuse gates report both current failures", () => {
  const { w, m } = world(18, 20), target = w.intel.a.contacts[0];
  Object.assign(target, { x: m.x, y: m.y + 8, vx: 0, vy: 0,
    epoch: 20, measurementEpoch: 0, deliveredAt: 20, positionSigma: 300 });
  const flight = { mode: "strike", contactId: target.id, startedAt: 0, horizon: 120,
    fuseMaxAge: 10, fuseMaxSigma: 12 };
  m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range", execution: {
    arming: { shipId: m.id, mode: "terminal", startedAt: 0, armedAt: .5 },
  } };
  const api = S.interceptAPI(w), readiness = I.strikeReadiness(m, flight, 20, [target], api);
  I.update(m, flight, 20, [target], api);
  assert.ok(readiness.reasons.includes("fuse-withheld-age"));
  assert.ok(readiness.reasons.includes("fuse-withheld-uncertain"));
  assert.equal(m.interceptPlan.execution.fuseWithheld.ageExceeded, true);
  assert.equal(m.interceptPlan.execution.fuseWithheld.sigmaExceeded, true);
});

test("fuseMaxAge validates authored schema and rejects fixed-radius and legacy fuses", () => {
  const now = world(18, 0), flight = { mode: "strike", contactId: "estimate", horizon: 120, fuseMaxAge: 10 };
  now.m.x = now.t.x - 500; // The valid schema case must also converge within its authored evidence-age cap.
  const order = extra => ({ groups: [{ shipIds: [now.m.id], flight: { ...flight, ...extra } }] });
  assert.doesNotThrow(() => Commands.validate(flight, Commands.flight));
  assert.throws(() => Commands.validate({ ...flight, fuseMaxAge: .5 }, Commands.flight));
  assert.throws(() => S.applyCommands(now.w, "a", order({ fuseMaxAge: 181 })));
  assert.throws(() => S.applyCommands(now.w, "a", order({ fuseRadius: 4 })),
    err => err.issues.some(i => i.code === "FUSE_MAX_AGE_WITH_RADIUS"));
  S.applyCommands(now.w, "a", order({}));
  const old = world(17, 0);
  assert.throws(() => S.applyCommands(old.w, "a", { groups: [{ shipIds: [old.m.id], flight }] }),
    err => err.issues.some(i => i.code === "FUSE_MAX_AGE_UNSUPPORTED"));
});

test("commander terminal sigma matches strike extrapolation instead of a stale state's scalar", () => {
  const Play = require("../play-state.js"), { w, m } = world(18, 20), target = w.intel.a.contacts[0];
  Object.assign(target, { x: m.x, y: m.y + 8, vx: 0, vy: 0, epoch: 19.75,
    measurementEpoch: 0, deliveredAt: 20, positionSigma: 2, velocitySigma: 4 });
  const flight = { mode: "strike", contactId: target.id, startedAt: 0, horizon: 120, fuseMaxAge: 10 };
  m.flight = flight;
  m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range", execution: {
    arming: { shipId: m.id, mode: "terminal", startedAt: 0, armedAt: .5 },
  } };
  const api = S.interceptAPI(w), physics = I.strikeReadiness(m, flight, 20, [target], api);
  const view = Play.commander({ phase: "planning", time: 20, side: "a", bodies: [], own: [m], contacts: [target],
    rules: { version: 18, sensing: { assumedAcceleration: api.SENSOR.assumedAcceleration } } });
  const detail = Play.terminalReadiness(view, view.own[0]);
  assert.ok(physics.pass.positionSigmaKm > target.positionSigma);
  assert.equal(detail.evidence.positionSigmaKm, +physics.pass.positionSigmaKm.toFixed(3));
  assert.equal(detail.evidence.ageSeconds, 20);
  assert.equal(detail.evidence.ageGate, "withheld-if-unchanged");
});

test("an explicit trigger radius restores a fixed proximity trigger", async () => {
  const { m, t } = await strike(18, 8, { fuseRadius: 4 });
  assert.equal(m.interceptPlan.fuseMode, "fixed-radius");
  assert.equal(m.interceptPlan.execution.terminalReason, "reached-fuse-range");
  assert.ok(m.alive && t.alive);
});

test("trigger radius is validated against the effect radius and refused before rules 18", () => {
  const old = world(17, 0);
  assert.throws(() => S.applyCommands(old.w, "a", { groups: [{ shipIds: [old.m.id],
    flight: { mode: "strike", contactId: "estimate", horizon: 120, fuseRadius: 4 } }] }), err => err.code === "FUSE_RADIUS_UNSUPPORTED" || /fuse radius cannot be set/.test(err.message));
  const now = world(18, 0);
  assert.throws(() => S.applyCommands(now.w, "a", { groups: [{ shipIds: [now.m.id],
    flight: { mode: "strike", contactId: "estimate", horizon: 120, fuseRadius: 13 } }] }), /fuse ?radius|fuseRadius/i);
});

test("non-striking multi-module warhead hulls are inert on near passes and direct contact", async () => {
  for (const offset of [0, 3]) {
    const { w, m, t } = world(18, offset);
    Object.assign(t, { x: m.x + 300, y: m.y + offset });
    await B.enter(w, S, [[m.id, t.id]]);
    await B.advance(w, S, 3);
    assert.ok(m.alive && t.alive, `safe pass at ${offset} km`);
    assert.equal(w.events.some(e => ["combat-blast", "warhead-armed"].includes(e.type)), false);
  }
});

test("an authored predictive age cap does not suppress armed physical proximity", async () => {
  const { w, m, t } = world(18, 3);
  Object.assign(t, { x: m.x + 300, y: m.y + 3 });
  const command = { groups: [{ shipIds: [m.id], flight: {
    mode: "strike", contactId: "estimate", horizon: 120, arm: "immediate", fuseMaxAge: 1,
  } }] };
  assert.throws(() => S.validateCommands(w, "a", command),
    error => error.issues.some(issue => issue.code === "STRIKE_TERMINATED" && issue.terminalReason === "timeout"),
    "Without refreshed ranging, this fixture cannot certify terminal convergence from its distant delivered estimate.");
  // Isolate the physical fuse from the intentionally nonconvergent frozen-evidence admission forecast.
  S.applyCommands(w, "a", command, { assess: false });
  await B.enter(w, S, [[m.id, t.id]]);
  await B.advance(w, S, 3);
  assert.ok(!m.alive && !t.alive);
  assert.equal(m.interceptPlan.execution.fuse, undefined, "no long-range commanded trigger");
  assert.equal(w.events.find(e => e.type === "warhead-armed").at, .5);
  assert.ok(w.events.find(e => e.type === "combat-blast").at > command.groups[0].flight.fuseMaxAge,
    "Armed physical proximity still triggers after the authored predictive age cap has expired.");
});

test("terminal strike ignores a mid-course decoy, then arms on its target estimate and detonates", async () => {
  const { w, m, t } = world(18, 8);
  Object.assign(t, { x: m.x + 1000, y: m.y + 8 });
  const target = { ...w.intel.a.contacts[0], x: t.x };
  w.intel.a.contacts = [target];
  F.receive(w, m, { id: "closer", kind: "contact", receiverLocal: true, originId: m.id,
    observedAt: 0, sentAt: 0, data: target }, { at: 0 });
  const decoy = S.clone(t);
  Object.assign(decoy, { id: "b-decoy", x: m.x + 300, y: m.y + 3 });
  for (const mod of decoy.inventory) mod.id += ":decoy";
  S.Topology.derive(decoy); w.ships.push(decoy);
  S.applyCommands(w, "a", { groups: [{ shipIds: [m.id], flight: {
    mode: "strike", contactId: "estimate", horizon: 120, arm: "terminal", armRange: 100,
  } }] });
  await B.enter(w, S, [[m.id, t.id]]);
  await B.advance(w, S, 2);
  assert.ok(m.alive && decoy.alive && t.alive);
  assert.equal(m.interceptPlan.execution.arming.armedAt, null);
  await B.advance(w, S, 6);
  assert.ok(!m.alive && !t.alive && decoy.alive, JSON.stringify({
    time: w.time, alive: [m.alive, t.alive, decoy.alive], plan: m.interceptPlan, events: w.events.slice(-6) }));
  const armed = w.events.filter(e => e.type === "warhead-armed");
  assert.equal(armed.length, 1);
  assert.equal(armed[0].mode, "terminal");
  assert.equal(armed[0].contactId, "estimate");
  assert.ok(armed[0].at > 3 && armed[0].at < 5);
  assert.ok(S.observe(w, "a").events.some(e => e.type === "warhead-armed"));
  assert.equal(S.observe(w, "b").events.some(e => e.type === "warhead-armed"), false);
});

test("immediate counter-missile arming starts at the strike leg, not hull birth or route start", async () => {
  const { w, m, t } = world(18, 3);
  Object.assign(m, { vx: 0 });
  Object.assign(t, { x: m.x + 60, vx: -20, y: m.y + 3 });
  t.inventory.find(mod => mod.type === "warhead").hp = 10;
  S.Topology.derive(t);
  const target = { ...w.intel.a.contacts[0], x: t.x, vx: t.vx, y: t.y };
  w.intel.a.contacts = [target];
  F.receive(w, m, { id: "incoming", kind: "contact", receiverLocal: true, originId: m.id,
    observedAt: 0, sentAt: 0, data: target }, { at: 0 });
  S.applyCommands(w, "a", { groups: [{ shipIds: [m.id], flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 2 },
    { mode: "strike", contactId: "estimate", arm: "immediate", fuseRadius: 6, timeout: 10 },
  ] } }] });
  await B.enter(w, S, [[m.id, t.id]]);
  await B.advance(w, S, 2.4);
  assert.ok(m.alive);
  assert.equal(w.events.some(e => e.type === "warhead-armed"), false);
  await B.advance(w, S, 2);
  const armed = w.events.find(e => e.type === "warhead-armed");
  assert.ok(armed, JSON.stringify(m.interceptPlan));
  assert.ok(Math.abs(armed.at - 2.5) < 1e-8, armed.at);
  assert.equal(m.interceptPlan.execution.arming.pendingEvidence, undefined);
  assert.ok(w.events.some(e => e.type === "combat-blast" && e.at >= armed.at));
  assert.ok(!m.alive && !t.alive);
});

test("terminal arming rejects unusable evidence, latches when ranged, and survives cold reconstruction", async () => {
  for (const patch of [
    { kind: "bearing" }, { measurementEpoch: -181 }, { epoch: 1 }, { deliveredAt: 1 },
    { ownerId: "another-hull" }, { measurementEpoch: 1 }, { vx: NaN },
  ]) {
    const { w, m } = world(18, 0), target = { ...w.intel.a.contacts[0], x: m.x + 50, ...patch };
    const flight = { mode: "strike", contactId: "estimate", startedAt: 0 };
    m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range", execution: {} };
    I.update(m, flight, 0, [target], S.interceptAPI(w));
    assert.equal(m.interceptPlan.execution.arming.armedAt, null, JSON.stringify(patch));
    assert.equal(I.commandedFuse(m, flight, 0, S.interceptAPI(w)).arming, null);
  }
  {
    const { w, m } = world(18, 0);
    const target = { ...w.intel.a.contacts[0], x: m.x + 50, aliases: ["earlier"] };
    const earlier = { ...target, id: "earlier", x: m.x + 1000, measurementEpoch: -1, aliases: [] };
    F.receive(w, m, { id: "newer", kind: "contact", receiverLocal: true, originId: m.id,
      observedAt: 0, sentAt: 0, data: target }, { at: 0 });
    const flight = { mode: "strike", contactId: earlier.id, startedAt: 0 };
    m.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range", execution: {} };
    const api = S.interceptAPI(w);
    I.update(m, flight, 0, [earlier], api);
    const { arming } = m.interceptPlan.execution;
    assert.equal(arming.contactId, "earlier");
    assert.equal(arming.armedAt, 0);
    assert.deepEqual(arming.pendingEvidence,
      { localContactId: "estimate", observedAt: 0, rangeKm: 50, rangeLimitKm: 100 },
      "the range gate selected the newer local alias, not the preliminary candidate");
    I.update(m, flight, 1, [{ ...earlier, measurementEpoch: -181 }], api);
    assert.equal(I.commandedFuse(m, flight, 1, api).arming.armedAt, 0, "arming latches despite lost/stale range");
  }
  const { w, m, t } = world(18, 0);
  // This fixture tests arming persistence, not terminal convergence without fresh ranging.
  S.applyCommands(w, "a", { groups: [{ shipIds: [m.id], flight: {
    mode: "strike", contactId: "estimate", horizon: 120, arm: "immediate", fuseMaxAge: 1,
  } }] }, { assess: false });
  await B.enter(w, S, [[m.id, t.id]]);
  await B.advance(w, S, 1);
  assert.equal(m.interceptPlan.execution.arming.armedAt, .5);
  const restored = await require("./helpers/native-boundary.cjs")(w);
  await B.advance(w, S, 2);
  await B.advance(restored, S, 2);
  assert.deepEqual(restored.ships, w.ships);
  assert.deepEqual(restored.events, w.events);
  assert.equal(w.events.filter(e => e.type === "warhead-armed").length, 1);
});

test("replacing a strike restarts its safety clock and ending it disarms the hull", async () => {
  const { w, m, t } = world(18, 3);
  t.x = m.x + 500;
  const flight = { mode: "strike", contactId: "estimate", arm: "immediate", horizon: 120 };
  const order = { groups: [{ shipIds: [m.id], flight }] };
  S.applyCommands(w, "a", order);
  await B.enter(w, S, [[m.id, t.id]]);
  await B.advance(w, S, 1);
  assert.equal(m.interceptPlan.execution.arming.armedAt, .5);
  S.applyCommands(w, "a", order);
  assert.equal(m.interceptPlan.execution.arming.armedAt, .5, "an unchanged strike retains its arming clock");
  S.applyCommands(w, "a", { groups: [{ shipIds: [m.id], flight: { ...flight, horizon: 121 } }] });
  await B.advance(w, S, .4);
  assert.equal(m.interceptPlan.execution.arming.armedAt, null);
  await B.advance(w, S, .2);
  assert.equal(m.interceptPlan.execution.arming.armedAt, 1.5);
  S.applyCommands(w, "a", { groups: [{ shipIds: [m.id], flight: { mode: "coast" } }] });
  await B.advance(w, S, 2);
  assert.ok(m.alive && t.alive, "ending strike makes the later 3 km enemy pass inert");
  assert.deepEqual(w.events.filter(e => e.type === "warhead-armed").map(e => e.at), [.5, 1.5]);
});

test("unordered detached darts are inert and their own strike starts a new safety clock", async () => {
  const { w, m, t } = world(18, 3);
  t.x = m.x + 1100;
  m.inventory.push({ ...m.inventory[0], id: m.id + ":extra", type: "capture" });
  S.Topology.derive(m);
  S.applyCommands(w, "a", { groups: [{ shipIds: [m.id], flight: {
    mode: "strike", contactId: "estimate", arm: "immediate", horizon: 120,
  } }] });
  await B.enter(w, S, [[m.id, t.id]]);
  await B.advance(w, S, 1);
  assert.ok(m.interceptPlan.execution.arming.armedAt !== null);
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: m.id, childId: "a-dart",
    moduleIds: m.inventory.filter(mod => ["warhead", "drive"].includes(mod.type)).map(mod => mod.id) }] });
  const dart = w.ships.find(ship => ship.id === "a-dart");
  assert.equal(dart.flight.mode, "coast");
  assert.equal(dart.interceptPlan, undefined);
  const arming = I.commandedFuse(dart, dart.flight, w.time, S.interceptAPI(w));
  assert.equal(arming, null);
  await B.advance(w, S, 6);
  assert.ok(dart.alive && t.alive, "the unordered detached warhead passes the enemy inert");
  const flight = { mode: "strike", contactId: "estimate", arm: "immediate", startedAt: w.time };
  S.navigation(dart, flight, w.bodies, w.time, [], null, S.interceptAPI(w));
  assert.equal(dart.interceptPlan.execution.arming.armedAt, null);
  I.update(dart, flight, w.time + .49, [], S.interceptAPI(w));
  assert.equal(dart.interceptPlan.execution.arming.armedAt, null);
  I.update(dart, flight, w.time + .5, [], S.interceptAPI(w));
  assert.equal(dart.interceptPlan.execution.arming.armedAt, w.time + .5);
});

test("arming fields validate on strikes and sequence legs, and old policies refuse them", () => {
  for (const extra of [{ arm: "unknown" }, { armRange: 11 }, { armRange: 2001 }, { armRange: Infinity }]) {
    const { w, m } = world(18, 0);
    const flight = { mode: "strike", contactId: "estimate", ...extra };
    assert.throws(() => Commands.validate(flight, Commands.flight));
    assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [m.id], flight }] }));
    assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [m.id],
      flight: { mode: "sequence", legs: [{ ...flight, timeout: 10 }] } }] }));
  }
  for (const options of [{ rulesVersion: 17 }, { rulesVersion: 18, fusePolicy: "closest-approach-v1" }]) {
    const { w, m } = world(options.rulesVersion, 0, options);
    assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [m.id],
      flight: { mode: "strike", contactId: "estimate", arm: "terminal" } }] }),
    e => e.issues.some(issue => issue.code === "ARMING_UNSUPPORTED"));
  }
});

test("explicit old policy and retained v18 worlds keep their birth-armed integral fuse", async () => {
  for (const policy of ["closest-approach-v1", "retained"]) {
    const { w, m, t } = world(18, 3, { fusePolicy: "closest-approach-v1" });
    if (policy === "retained") delete w.rules.fusePolicy;
    Object.assign(t, { x: m.x + 300, y: m.y + 3 });
    await B.enter(w, S, [[m.id, t.id]]);
    await B.advance(w, S, 3);
    assert.ok(!m.alive && !t.alive);
    assert.equal(w.events.some(e => e.type === "warhead-armed"), false);
    assert.equal(S.fusePolicy(w), "closest-approach-v1");
  }
});
