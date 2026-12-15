"use strict";
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js"), G = require("../game-model.js"), S = require("../system-model.js");
const P = require("../play-state.js"), F = require("../fire-control-feedback.js"), UI = require("../tactical-ui.js");
const clone = x => JSON.parse(JSON.stringify(x));
function fixture() {
  const ship = { id: "a-2", side: "a", layer: 0, alive: true, x: -200, y: 0, vx: 0, vy: 0,
    flight: { mode: "coast" }, systems: G.defaultOrders(),
    inventory: [{ id: "a-2:laser", type: "laser", hp: 10 }] };
  Object.assign(ship.systems.laser, { enabled: true, mode: "track", targetId: "local-b2", firePolicy: "eliminate" });
  const target = { id: "local-b2", ownerId: ship.id, kind: "track", layer: 0, x: 200, y: 0, vx: 0, vy: 0,
    epoch: 1400, measurementEpoch: 1360, deliveredAt: 1400, positionSigma: 2.4, velocitySigma: .1,
    observations: 32 };
  const moon = { id: "planet-4-moon-1", name: "Rime 1", kind: "moon", layer: 0, x: 0, y: 0, radius: 99 };
  const world = { time: 1360, ships: [ship], turnReport: { sides: { a: { ships: {} } } } };
  F.begin(world); world.time = 1420;
  const visibility = C.laserSolutionOcclusion(ship, { ...target, epoch: 1360 }, {
    x: 200, y: 0, range: 400, heading: 0, delay: 400 / C.DEFAULTS.c,
  }, 1420, { ...C.DEFAULTS, mu: 0, centralRadius: 0 }, {
    obstacles: () => [{ id: moon.id, layer: 0, radius: moon.radius, from: moon, to: moon }],
  });
  const counters = { startedAt: 0, omittedEvaluations: 0, targets: [{ contactId: target.id, evaluated: 6000, eligible: 0,
    pulsesEmitted: 0, withheld: { "target-occluded": 6000 }, firePolicy: "eliminate", maxEvidenceAge: null,
    evidenceAge: .51, evidenceEpoch: 1419.49, uncertaintyRadiusKm: 2.4, at: 1419.999, occlusion: visibility }] };
  F.accept(world, ship, counters);
  const view = P.commander({ time: 1420, turn: 49, phase: "planning", own: [ship], contacts: [target], bodies: [moon],
    rules: { version: 21 }, turnReport: { startTime: 1360, endTime: 1420, ...world.turnReport.sides.a } });
  return { world, ship, target, moon, view, counters };
}
test("bubble contact fire feedback and full inspection use the requested receiving hull", () => {
  const { ship, target, view } = fixture();
  const probe = { ...ship, id: "a-probe", inventory: [], contactPictureOwnerId: "a-probe" };
  const outsider = { ...ship, id: "a-outside", contactPictureOwnerId: "a-outside" };
  ship.contactPictureOwnerId = probe.id;
  const shared = { ...target, ownerId: probe.id, measurementEpoch: view.time, deliveredAt: view.time,
    fireControl: { evaluatedAt: view.time, source: "relayed", eligible: false, reasons: ["no-live-lasers"],
      standing: { evaluatedAt: view.time, eligible: false, reasons: ["no-live-lasers"] } } };
  const bubble = P.commander({ ...view.source, own: [ship, probe, outsider], contacts: [shared] });
  const status = P.fireControl(bubble, ship, true);
  assert.deepEqual(status.freshReceiverTargets.map(c => c.contactId), [target.id]);
  assert.equal(status.freshReceiverTargets[0].forecast, undefined);
  assert.equal(status.targetPriorities[0].targets[0].contactId, target.id);
  assert.equal(status.targetPriorities[0].targets[0].forecast, undefined);
  assert.equal(status.current.status, "unavailable", "the probe's forecast is not a firing veto on the armed receiver");
  assert.deepEqual(P.fireControl(bubble, outsider).freshReceiverTargets, []);

  const inspect = shipId => P.inspect(bubble, { kind: "contact", id: target.id, facet: "full", ...(shipId && { shipId }) }).data[0];
  const scoped = inspect(ship.id);
  assert.deepEqual([scoped.ownerId, scoped.receiverId], [ship.id, ship.id]);
  assert.equal(scoped.fireControl, undefined);
  assert.deepEqual(inspect(probe.id).fireControl, shared.fireControl);
  assert.deepEqual(inspect().fireControl, shared.fireControl);
});
test("G40 hull headlines retain 7+13 lifetime pulses and fired quality when the new target has zero pulses", () => {
  const f = fixture(), ships = [1, 2].map(n => ({ ...structuredClone(f.ship), id: `a-${n}`,
    inventory: [{ id: `a-${n}:laser`, type: "laser", hp: 10 }], fireControl: undefined, fireControlBaseline: undefined }));
  const world = { time: 100, ships, turnReport: { sides: { a: { ships: {} } } } };
  F.begin(world);
  for (const [i, ship] of ships.entries()) {
    const counts = i ? [6, 7] : [1, 6], total = i ? 13 : 7;
    F.accept(world, ship, { source: "g40", pulsesEmitted: total, omittedEvaluations: 0,
      targets: [23, 24].map((n, j) => ({ contactId: `contact-${ship.id}-${n}`, pulsesEmitted: counts[j],
        evaluated: counts[j], eligible: counts[j], withheld: {}, firstFireAt: 105.85, lastFireAt: 115.5 })) });
    for (let n = 0; n < total; n++) F.noteEmission(world, { side: "a", shipId: ship.id,
      contactId: `contact-${ship.id}-${n < counts[0] ? 23 : 24}`, at: 105.85 + n * .8,
      evidenceEpoch: 97.151, trackAge: 8.699, predictedSigma: 6.232, hitProbability: .0136148, estimatedRangeKm: 1914.783 });
  }
  world.time = 127.75; F.begin(world); world.time = 140.75;
  for (const ship of ships) {
    Object.assign(ship.systems.laser, { targetId: "target30" });
    ship.fireControl.endTime = 140.75;
    ship.fireControl.targets = [{ contactId: "target30", pulsesEmitted: 0, evaluated: 128,
      eligible: 0, withheld: { "ranged-track-required": 128 } }];
  }
  const view = P.commander({ ...f.view.source, time: 140.75, own: ships, contacts: [],
    turnReport: { startTime: 127.75, endTime: 140.75, ships: Object.fromEntries(ships.map(s => [s.id, { counts: {} }])) } });
  const state = P.decisionSituation(view), headline = state.combat.ownFire;
  assert.deepEqual(headline.rows.map(r => [r[0], r[1], r[2]]), [["a-2", 0, 13], ["a-1", 0, 7]]);
  assert.equal(headline.rows.reduce((n, r) => n + r[2], 0), 20);
  for (const facet of ["fire-control", "fire-control-detail", "engagement", "crisis"]) {
    const fire = P.inspect(view, { kind: "ship", id: "a-1", facet }).data.ownFire;
    assert.equal(fire.windowPulses, 0); assert.equal(fire.lifetimePulses, 7);
    if (fire.firedQuality) {
      assert.equal(fire.firedQuality.pulsesRecorded, 7);
      assert.equal(fire.firedQuality.positionSigmaKm.mean, 6.232);
      assert.equal(fire.firedQuality.trackAgeSeconds.mean, 8.699);
      assert.equal(fire.firedQuality.predictedHitProbability.mean, .01361);
      assert.deepEqual(fire.targets.map(t => t.contactId).sort(), ["contact-a-1-23", "contact-a-1-24"]);
      assert.equal(fire.firstEmission.at, 105.85);
    }
  }
  const first = P.inspect(view, { kind: "ship", id: "a-2", facet: "fire-history" }).data;
  assert.equal(first.targets.length, 1); assert.ok(first.next);
  const second = P.inspect(view, first.next).data;
  assert.notEqual(first.targets[0].contactId, second.targets[0].contactId); assert.equal(second.next, null);
  assert.equal(state.decisionBrief.weapons.ownFire.rows[0][2], 13);
  const facts = P.inspect(view, { kind: "ship", id: "a-1", facet: "experiments" }).data.contacts;
  assert.deepEqual(facts.rows.map(r => [r[0], r[6], r[7], r[8], r[9]]).sort(), [
    ["contact-a-1-23", 105.85, 1914.783, .014, 1], ["contact-a-1-24", 106.65, 1914.783, .014, 6]]);
  assert.equal(facts.rows.reduce((n, r) => n + r[9], 0), 7);
  // G40 turn 5: side-wide counts list only hulls with events; an absent firing hull fired zero, not unknown.
  const sparse = P.commander({ ...view.source, turnReport: { startTime: 127.75, endTime: 140.75,
    counts: { "combat-shield": 34 }, ships: { "a-3": { counts: { "combat-shield": 34 } } } } });
  assert.deepEqual(P.decisionSituation(sparse).combat.ownFire.rows.map(r => [r[0], r[1], r[2]]), [["a-2", 0, 13], ["a-1", 0, 7]]);
  const unknown = P.commander({ ...view.source, turnReport: { startTime: 127.75, endTime: 140.75 } });
  assert.equal(P.inspect(unknown, { kind: "ship", id: "a-1", facet: "fire-history" }).data.windowPulses, null,
    "without side-wide counts or a hull pulse counter, a candidate's zero row stays unknown hull fire");
  assert.equal(world.ships[0].fireLedger.pulsesEmitted, 7, "Emission-quality sampling cannot double-count the authoritative pulse counter.");
  const restored = structuredClone(world);
  F.noteEmission(restored, { side: "a", shipId: "a-1", contactId: "next", at: 150 });
  assert.equal(restored.ships[0].fireLedger.emissionQuality.predictedHitProbability.measured, 7,
    "Missing emission quality never becomes a zero-probability sample.");
});
test("G16 probability diagnostics distinguish standard center estimates from eliminate Gaussian lower bounds and retain their epochs", () => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 2, laser: 2, sensor: 1 };
    S.deploy(w, side, plan);
  }
  w.time = 120;
  const source = w.ships.find(s => s.side === "a");
  for (const [i, ship] of w.ships.entries()) Object.assign(ship, { layer: 2, x: 1000000 + i * 20000, y: 0, vx: 0, vy: 0 });
  const target = { id: "contact-a-1-10", ownerId: source.id, kind: "track", layer: 2,
    x: source.x + 1000, y: 0, vx: -17.734267281589325, vy: -25.836606092361425,
    epoch: 120, measurementEpoch: 118.74648403104628, deliveredAt: 119.1, observations: 119,
    positionSigma: 1.410760595052291, velocitySigma: .43477037362393145, covariance: [
      [.9436146977710185, .942775847235932, .26062825652975846, .20328992481204528],
      [.942775847235932, 1.1410192221098798, .2057403163241202, .30165297186673873],
      [.26062825652975846, .2057403163241202, .13023237603738397, .05311419928347806],
      [.20328992481204528, .30165297186673873, .05311419928347806, .14104128512458336],
    ] };
  replaceDeliveredContacts(w, "a", [target]);
  for (const m of source.inventory.filter(m => m.type === "laser")) m.launchedShotIndex = 11;
  const assess = firePolicy => S.validateCommands(w, "a", { groups: [{ shipIds: [source.id],
    systems: { laser: { enabled: true, mode: "track", targetId: target.id, firePolicy } } }] }, { assess: false }).fireGates[0];
  const standard = assess("standard"), eliminate = assess("eliminate");
  assert.equal(standard.rows[0].standardProbability.basis, "legacy-worst-axis");
  const probability = eliminate.rows[0].standardProbability;
  assert.equal(probability.basis, "gaussian-disk-lower-bound");
  assert.equal(probability.result, "not-applied"); assert.equal(probability.policy, "eliminate");
  assert.equal(probability.evaluatedAt, 120); assert.equal(probability.evidenceEpoch, target.measurementEpoch);
  assert.equal(probability.contactId, target.id); assert.ok(probability.predictedAt > 120);
  assert.equal(probability.aimPattern, "covariance-low-discrepancy");
  assert.ok(probability.value > 0 && probability.value < standard.rows[0].standardProbability.value);
  const recorded = structuredClone(eliminate); recorded.rows[0].standardProbability.value = .00031300545064110894;
  const summary = P.validationSummary({ valid: true, fireGates: [recorded] });
  const columns = summary.fireGates.columns, row = summary.fireGates.rows[0];
  assert.equal(row[columns.indexOf("selectedAimProbability")], .000313, "small positive bounds must not round to zero");
  assert.equal(row[columns.indexOf("probabilityBasis")], "gaussian-disk-lower-bound");
  assert.equal(row[columns.indexOf("probabilityEvidenceEpoch")], target.measurementEpoch);
});
test("G17 engagement summary names the ranged candidate and the same detailed binding gate", () => {
  const f = fixture();
  Object.assign(f.ship.systems.laser, { mode: "auto", firePolicy: "standard" });
  const reason = "hit-probability-floor", forecast = { evaluatedAt: 1420, eligible: false,
    estimatedHitProbability: .1577, reasons: [reason], batteries: [{ moduleIds: [f.ship.inventory[0].id],
      eligible: false, reasons: [reason] }] };
  const bearing = { ...f.target, id: "bearing-first", kind: "bearing", measurementEpoch: 1419.9,
    fireControl: { ...forecast, reasons: ["ranged-track-required"], batteries: [{ moduleIds: [f.ship.inventory[0].id],
      eligible: false, reasons: ["ranged-track-required"] }] } };
  const ranged = { ...f.target, id: "ranged55", measurementEpoch: 1419.6, fireControl: forecast };
  const view = P.commander({ ...f.view.source, contacts: [bearing, ranged] });
  const summary = P.situationBoard(view).combat.engagement.rows[0];
  assert.equal(summary.contactId, ranged.id);
  assert.equal(summary.reason, reason);
  const detailed = P.inspect(view, { kind: "ship", id: f.ship.id, facet: "engagement" }).data.rows
    .find(r => r.resolution.localId === summary.contactId);
  assert.equal(detailed.current.reasons[0], summary.reason);
  const onlyBearing = P.situationBoard(P.commander({ ...f.view.source, contacts: [bearing] })).combat.engagement.rows[0];
  assert.equal(onlyBearing.reason, "ranged-track-required");
});
test("G15 zero blockers still warns absent ranging hardware, stale designated groups and empty shield banks", () => {
  const f = fixture();
  f.ship.inventory.push({ id: "lost-sensor", type: "sensor", hp: 0 },
    { id: "empty-shield", type: "shield", hp: 10, shieldCharge: 0 });
  Object.assign(f.ship.systems.sensor, { mode: "track", targetId: f.target.id, active: true });
  Object.assign(f.ship.systems.laser, { firePolicy: "standard", maxEvidenceAge: 180 });
  const view = P.commander(f.view.source), before = JSON.stringify(view.source);
  const review = P.decisionReview(view, { continue: [f.ship.id] });
  const codes = ["RANGING_NO_LIVE_SENSOR", "LASER_DESIGNATIONS_STALE", "SHIELD_BANKS_EMPTY"];
  for (const code of codes) assert.ok(review.warnings.some(row => row.code === code), code);
  const stale = review.warnings.find(row => row.code === "LASER_DESIGNATIONS_STALE");
  assert.deepEqual([stale.authoredMaxEvidenceAge, stale.effectiveMaxEvidenceAge, stale.youngestEvidenceAge], [180, 8, 60]);
  const full = { valid: true, issues: [], warnings: review.warnings, review };
  const summary = P.validationSummary(full);
  assert.equal(summary.blockers, 0);
  for (const code of codes) assert.ok(summary.byCode.some(row => row.code === code && row.severity === "warning"), code);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096);
  assert.equal(JSON.stringify(view.source), before);
});
test("G15 effectiveness warnings clear on a charged bank/fresh alternate/live sensor and never infer unknown facts", () => {
  const f = fixture();
  f.ship.inventory.push({ id: "live-sensor", type: "sensor", hp: 10 },
    { id: "charged-shield", type: "shield", hp: 10, shieldCharge: 20 },
    { id: "empty-shield", type: "shield", hp: 10, shieldCharge: 0 });
  Object.assign(f.ship.systems.sensor, { mode: "track", targetId: f.target.id, active: true });
  Object.assign(f.ship.systems.laser, { firePolicy: "standard", maxEvidenceAge: 180, targetIds: [f.target.id, "fresh"] });
  const fresh = { ...f.target, id: "fresh", epoch: 1420, measurementEpoch: 1419, deliveredAt: 1420 };
  let view = P.commander({ ...f.view.source, contacts: [f.target, fresh] });
  const cue = P.sensorCueDiagnostics(view, f.ship)[0];
  assert.deepEqual([cue.cueOriginalAgeSeconds, cue.independentAgeSeconds, cue.staleIndependentAcquisition],
    [60, null, false], "an old cue without aperture provenance does not prove stale independent acquisition");
  assert.deepEqual(P.combatEffectivenessWarnings(view, f.ship), []);
  view = P.commander({ ...f.view.source, contacts: [f.target, { ...fresh, ownerId: "another-receiver" }] });
  assert.ok(!P.combatEffectivenessWarnings(view, f.ship).some(w => w.code === "LASER_DESIGNATIONS_STALE"),
    "a designation unavailable to this receiver is unknown, not proven stale");
  delete f.ship.inventory.find(m => m.id === "charged-shield").shieldCharge;
  assert.ok(!P.combatEffectivenessWarnings(view, f.ship).some(w => w.code === "SHIELD_BANKS_EMPTY"));
  f.ship.alive = false;
  assert.deepEqual(P.combatEffectivenessWarnings(view, f.ship), [], "current warnings omit dead hulls");
});
test("G14 battery allocation differs module-target counters exactly and keeps missing coverage unknown", () => {
  const f = fixture(), id = f.ship.inventory[0].id;
  delete f.ship.fireControlBaseline; F.begin(f.world);
  const next = { startedAt: 0, pulsesEmitted: 4, omittedEvaluations: 0, moduleTargetCoverage: "module-target-counters-v1",
    modules: { [id]: { pulsesEmitted: 4 } }, targets: [{
      contactId: f.target.id, pulsesEmitted: 4, evaluated: 8, eligible: 4, withheld: { "pointing-arc": 4 },
      modules: { [id]: { pulsesEmitted: 4, evaluated: 8, eligible: 4, withheld: { "pointing-arc": 4 } } }
    }] };
  F.accept(f.world, f.ship, next); const saved = structuredClone(f.ship.fireControl);
  F.accept(f.world, f.ship, next); assert.deepEqual(f.ship.fireControl, saved);
  const matrix = P.engagementMatrix(f.view, f.ship);
  assert.equal(matrix.batteries[0].primary, f.target.id);
  assert.deepEqual(matrix.rows[0].allocation, { coverage: "module-target-counters-v1", moduleEmissions: 4,
    eligibleEvaluations: 4, coneRejectedEvaluations: 4, omittedHullEvaluations: 0 });
  assert.equal(matrix.batteries[0].targets[0].lastWindow.moduleEmissions, 4);
  F.begin(f.world);
  next.pulsesEmitted++; next.modules[id].pulsesEmitted++;
  const target = next.targets[0]; target.pulsesEmitted++; target.evaluated++; target.eligible++;
  target.modules[id].pulsesEmitted++; target.modules[id].evaluated++; target.modules[id].eligible++;
  F.accept(f.world, f.ship, next);
  assert.equal(f.ship.fireControl.targets[0].modules[id].pulsesEmitted, 1);
  assert.equal(f.ship.fireControl.targets[0].modules[id].withheld["pointing-arc"], 0);
  delete f.ship.fireControl.moduleTargetCoverage;
  assert.equal(P.engagementMatrix(f.view, f.ship).rows[0].allocation.moduleEmissions, null);
});
test("G14 actual native batteries retain their own target allocations and cone rejections", async () => {
  const B = require("../system-battle.js"), Captains = require("../captain-model.js");
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 2, capture: 1, laser: 2, sensor: 1, shield: 2 };
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 2, x: i * 400, y: 100, vx: 0, vy: 0 });
    S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "coast" },
      systems: { sensor: { mode: "off", active: false }, laser: { enabled: i === 0 },
        shield: { enabled: i === 1, strategy: "steady", width: 2 * Math.PI } } }] }, { assess: false });
    Captains.assign(ship, { ...Captains.standingOrders(), mode: "hold" });
  }
  const ship = w.ships[0], guns = ship.inventory.filter(m => m.type === "laser");
  const targets = ["primary", "alternate"].map((id, i) => ({ id, ownerId: ship.id, kind: "track", layer: 2,
    x: 400, y: 100 + i * 200, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0,
    positionSigma: .01, velocitySigma: 0, observations: 4 }));
  replaceDeliveredContacts(w, "a", targets);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], moduleMissions: Object.fromEntries(guns.map((m, i) => [m.id, {
    enabled: true, mode: "fixed", heading: i ? Math.atan2(200, 400) : 0, width: .1, firePolicy: "standard",
    schedule: { period: 2, duty: 1, phase: 0 } }])) }] }, { assess: false });
  await B.enter(w, S, [w.ships.map(s => s.id)]);
  await B.advance(w, S, 3, Object.assign(Captains.createRuntime({ strategy: Captains.algorithms }), { turn: 0 }));
  const report = ship.fireControl;
  assert.equal(report.moduleTargetCoverage, "module-target-counters-v1");
  const primary = report.targets.find(t => t.contactId === "primary"), alternate = report.targets.find(t => t.contactId === "alternate");
  assert.ok(primary.modules[guns[0].id].pulsesEmitted > 0);
  assert.equal(primary.modules[guns[1].id].pulsesEmitted, 0);
  assert.ok(primary.modules[guns[1].id].withheld["pointing-arc"] > 0);
  assert.ok(alternate.modules[guns[1].id].pulsesEmitted > 0);
  assert.equal(alternate.modules[guns[0].id].pulsesEmitted, 0);
  const view = P.commander(S.observe(w, "a")), matrix = P.engagementMatrix(view, view.own[0]);
  assert.equal(matrix.batteries.length, 2);
  for (const row of matrix.rows) {
    const target = report.targets.find(t => t.contactId === row.resolution.localId);
    if (target) assert.equal(row.allocation.moduleEmissions, target.modules[row.batteryId]?.pulsesEmitted ?? 0);
  }
  assert.ok(matrix.batteries.every(b => b.shieldOwners.every(s => s.owner.kind === "commander")));
});
test("turn-49 public-body feedback gives a bounded named blocker and a receiver-local clear-limb forecast", () => {
  const f = fixture(), status = P.fireControl(f.view, f.ship, true), row = status.targets[0];
  assert.equal(row.pulsesEmitted, 0); assert.equal(row.withheld["target-occluded"], 6000);
  assert.equal(row.blocker.name, "Rime 1"); assert.equal(row.blocker.id, f.moon.id);
  assert.match(row.alerts[0], /All aim evaluations rejected: Rime 1 blocks line of sight/);
  assert.equal(row.uncertaintyRadiusKm, 2.4);
  assert.equal(row.recoveryForecast.basis, "delivered-estimate/public-geometry forecast");
  assert.ok(Math.abs(row.recoveryForecast.phaseChangeRadians) > .1);
  const point = row.recoveryForecast.point, dx = f.target.x - point.x, dy = f.target.y - point.y;
  const u = Math.max(0, Math.min(1, -(point.x * dx + point.y * dy) / (dx * dx + dy * dy)));
  assert.ok(Math.hypot(point.x + u * dx, point.y + u * dy) > f.moon.radius, "frozen-geometry waypoint really clears the limb");
  assert.equal(f.world.turnReport.sides.a.ships[f.ship.id].fireControl.targets[0].withheld["target-occluded"], 6000);
  assert.equal(P.situation(f.view).ships[0].fireControl.targets[0].blocker.name, "Rime 1");
  const inspected = P.inspect(f.view, { kind: "ship", id: f.ship.id, facet: "fire-control" });
  assert.equal(inspected.data.targets[0][inspected.data.columns.indexOf("blockerId")], f.moon.id);
  assert.equal(inspected.data.occluders[0].name, "Rime 1");
  const detail = P.inspect(f.view, inspected.data.detail);
  assert.equal(detail.data.targets[0].blocker.id, f.moon.id);
  assert.ok(Buffer.byteLength(JSON.stringify(inspected)) < 4096);
  assert.match(UI.fireControlReadout(status).text, /blocked: Rime 1.*age 1 s/);
});
test("friendly envelope feedback survives counter import, clock conversion and routine/inspection projections", () => {
  const f = fixture(), obstruction = C.friendlyBeamObstructions({ id: "gun", x: 0, y: 0 }, 0,
    [{ id: "a-3", x: 200, y: 1, vx: 0, vy: 0, radius: 1, epoch: 0 }],
    { ...C.DEFAULTS, mu: 0 })[0];
  const incoming = f.counters.targets[0];
  delete incoming.occlusion;
  incoming.withheld = { "friendly-beam-obstruction": incoming.evaluated };
  incoming.friendlyObstruction = C.friendlyBeamDiagnostic(obstruction, incoming.contactId, 10);
  f.target.fireControl = { eligible: false, reasons: ["friendly-beam-obstruction"],
    blocker: { kind: "friendly-navigation", id: "a-3" }, evaluatedAt: f.view.time };
  f.view = P.commander(f.view.source);
  F.begin(f.world); F.accept(f.world, f.ship, f.counters, 1000);
  const row = P.fireControl(f.view, f.ship).targets[0];
  assert.equal(row.blocker.id, "a-3");
  assert.equal(row.friendlyObstruction.at, 1010);
  assert.equal(row.friendlyObstruction.knowledgeEpoch, 1000);
  assert.ok(row.friendlyObstruction.suggestedSeparationKm > 0);
  const summary = P.situationBoard(f.view).combat.hulls[0];
  assert.equal(summary.friendlyObstruction.blockerId, "a-3");
  assert.equal(summary.windowRejection, "friendly-beam-obstruction");
  assert.equal(summary.current.reason, "friendly-beam-obstruction");
  assert.match(summary.windowBlocker, /^own hull a-3 in the beam path to local-b2 \(clearance \d+\.\d\d km < required \d+\.\d\d km\)$/);
  assert.match(summary.recovery, /Move a-3 laterally/);
  assert.match(row.friendlyObstruction.recovery, /Move a-3 laterally/);
  const inspected = P.inspect(f.view, { kind: "ship", id: f.ship.id, facet: "fire-control-detail" });
  assert.equal(inspected.data.targets[0].friendlyObstruction.blockerId, "a-3");
});
test("G18 emitted pulses survive target-summary saturation, retain own module clocks and difference exactly", () => {
  const f = fixture();
  F.begin(f.world); delete f.ship.fireControlBaseline;
  const targets = Array.from({ length: 64 }, (_, i) => ({ contactId: `bearing-${i}`,
    pulsesEmitted: 0, evaluated: 100, eligible: 0, withheld: { "ranged-track-required": 100 } }));
  targets.push({ contactId: f.target.id, pulsesEmitted: 5, evaluated: 5, eligible: 5, withheld: {}, lastFireAt: 60 });
  const counters = { startedAt: 0, omittedEvaluations: 0, targets, pulsesEmitted: 5,
    modules: { "a-2:laser": { pulsesEmitted: 5, lastFireAt: 60, nextFire: 60.8 },
      "a-2:laser-2": { pulsesEmitted: 5, lastFireAt: 60, nextFire: 60.8 } } };
  F.accept(f.world, f.ship, counters, 1360);
  assert.equal(f.ship.fireControl.pulsesEmitted, 5, "a coherent two-module pulse is one emitted pulse, not two");
  assert.equal(f.ship.fireControl.targets.find(t => t.contactId === f.target.id).pulsesEmitted, 5);
  assert.equal(f.ship.fireControl.targets.length, 64);
  assert.equal(f.ship.fireControl.modules["a-2:laser"].nextFire, 1420.8);
  const original = structuredClone(f.ship.fireControl);
  F.accept(f.world, f.ship, counters, 1360);
  assert.deepEqual(f.ship.fireControl, original);
  const status = P.fireControl(f.view, f.ship, true);
  assert.equal(status.pulsesEmitted, 5);
  assert.equal(status.unattributedPulses, 0);
  assert.equal(status.modules["a-2:laser-2"].pulsesEmitted, 5);
  const summary = P.situationBoard(f.view).combat.fireStatus;
  assert.equal(summary.pulsesEmitted, 5);
  assert.deepEqual(summary.fired[0].targets, [[f.target.id, 5]]);
  assert.equal(summary.windowRejection, "insufficient-track-evidence");
  assert.doesNotMatch(JSON.stringify(summary.fired), /not-updated|damage|hit/);
  F.begin(f.world);
  counters.pulsesEmitted++; targets.at(-1).pulsesEmitted++;
  for (const m of Object.values(counters.modules)) m.pulsesEmitted++;
  F.accept(f.world, f.ship, counters, 1360);
  assert.equal(f.ship.fireControl.pulsesEmitted, 1);
  assert.equal(f.ship.fireControl.modules["a-2:laser"].pulsesEmitted, 1);
});
test("G20 decision-relevant blocked rows displace bearing-only rows and yield one actionable per-hull blocker", () => {
  const f = fixture();
  F.begin(f.world); delete f.ship.fireControlBaseline;
  const targets = Array.from({ length: 64 }, (_, i) => ({ contactId: `bearing-${i}`, pulsesEmitted: 0, evaluated: 300,
    eligible: 0, withheld: { "ranged-track-required": 300 } }));
  targets.push({ contactId: f.target.id, pulsesEmitted: 0, evaluated: 40, eligible: 0, withheld: { "hit-probability-floor": 40 } });
  F.accept(f.world, f.ship, { startedAt: 0, omittedEvaluations: 0, targets }, 1360);
  f.target.fireControl = { eligible: false, reasons: ["hit-probability-floor"], evaluatedAt: f.view.time };
  f.view = P.commander(f.view.source);
  const kept = f.ship.fireControl.targets;
  assert.equal(kept.length, 64);
  assert.equal(kept.find(t => t.contactId === f.target.id)?.withheld["hit-probability-floor"], 40);
  assert.equal(f.ship.fireControl.omittedSummaryEvaluations, 300, "one bearing row was displaced, not the decisive track");
  const status = P.fireControl(f.view, f.ship);
  assert.equal(status.blocker.reason, "hit-probability-floor");
  assert.equal(status.blocker.contactId, f.target.id);
  const hull = P.situationBoard(f.view).combat.hulls[0];
  assert.equal(hull.windowRejection, "hit-probability-floor", "an actionable family outranks 19,200 bearing-only evaluations");
  assert.equal(hull.current.reason, "hit-probability-floor");
  assert.match(hull.current.blocker, /local-b2.*hit probability/i);
  const facet = P.inspect(f.view, { kind: "ship", id: f.ship.id, facet: "fire-control" });
  assert.equal(facet.data.blocker.contactId, f.target.id);
  // Only bearing-only rows: the blocker names the concrete missing ranging capability, once per hull.
  F.begin(f.world); delete f.ship.fireControlBaseline;
  F.accept(f.world, f.ship, { startedAt: 0, omittedEvaluations: 0, targets: targets.slice(0, 64) }, 1360);
  const capability = P.fireControl(P.commander({ ...f.view.source, contacts: [] }), f.ship).blocker;
  assert.equal(capability.reason, "no-fresh-ranged-track");
  assert.match(capability.summary, /Own active ranging: none; allied sensor hardware for potential relay: none/);
  assert.match(capability.recovery, /No installed operational sensor on a-2/);
  f.ship.inventory.push({ id: "a-2:sensor", type: "sensor", hp: 10 });
  const own = P.fireControl(P.commander({ ...f.view.source, contacts: [] }), f.ship).blocker;
  assert.match(own.summary, /Own active ranging: a-2:sensor/);
});
test("G26 a body or own hull blocking a qualifying solution is the primary reason, not outnumbering bearing noise", () => {
  const f = fixture();
  Object.assign(f.ship.systems.laser, { mode: "auto", targetId: null });
  F.begin(f.world); delete f.ship.fireControlBaseline;
  const bearings = Array.from({ length: 12 }, (_, i) => ({ contactId: `bearing-${i}`, pulsesEmitted: 0, evaluated: 500, eligible: 0,
    withheld: { "ranged-track-required": 500 } }));
  const occluded = { ...f.counters.targets[0], evaluated: 40, withheld: { "target-occluded": 30, "pulse-reach": 10 } };
  F.accept(f.world, f.ship, { startedAt: 0, omittedEvaluations: 0, targets: [...bearings, occluded] }, 1360);
  // Current receiver-local forecasts: a bearing hypothesis listed first, the occluded track second.
  const bearing = { id: "bearing-0", ownerId: f.ship.id, kind: "bearing", layer: 0, bearing: 0, epoch: 1420, measurementEpoch: 1420,
    deliveredAt: 1420, fireControl: { eligible: false, reasons: ["ranged-track-required"], evaluatedAt: 1420 } };
  f.target.fireControl = { eligible: false, reasons: ["ranged-track-required", "target-occluded"], evaluatedAt: 1420,
    blocker: { kind: "public-body", id: f.moon.id } };
  f.target.measurementEpoch = 1419;
  const view = P.commander({ ...f.view.source, contacts: [bearing, f.target] });
  const hull = P.situationBoard(view).combat.hulls[0];
  assert.equal(hull.windowRejection, "target-occluded");
  assert.equal(hull.current.reason, "target-occluded");
  assert.match(hull.current.blocker, /Rime 1 blocks line of sight to local-b2/);
  assert.equal(hull.windowBlocker, "planet-4-moon-1 (Rime 1) blocked line of sight to local-b2");
  assert.match(hull.recovery, /clear line of sight past planet-4-moon-1/);
  assert.doesNotMatch(hull.recovery, /pulse reach/);
  assert.deepEqual(hull.occluders, [f.moon.id]);
  const status = P.fireControl(view, f.ship);
  assert.equal(status.blocker.reason, "target-occluded", "the current forecast names the occluded track, not the bearing listed first");
  assert.equal(status.blocker.contactId, f.target.id);
  assert.match(status.blocker.summary, /Rime 1 blocks line of sight to local-b2/);
  const fleet = P.situationBoard(view).combat.fireStatus;
  assert.equal(fleet.windowRejection, "target-occluded");
  assert.deepEqual(fleet.currentBlockers.map(r => r.slice(0, 2)), [[f.ship.id, "target-occluded"]]);
  assert.match(fleet.recovery, /clear line of sight past planet-4-moon-1/);
});
test("G27 a current occlusion leads fire status over a window of historical evidence rejections and own pulses", () => {
  const f = fixture();
  Object.assign(f.ship.systems.laser, { mode: "auto", targetId: null });
  F.begin(f.world); delete f.ship.fireControlBaseline;
  const history = Array.from({ length: 30 }, (_, i) => ({ contactId: `old-${i}`, pulsesEmitted: 0, evaluated: 128, eligible: 0,
    withheld: { "stale-track": 100, "ranged-track-required": 28 } }));
  const fired = { ...f.counters.targets[0], evaluated: 80, eligible: 75, pulsesEmitted: 75, withheld: { "stale-track": 5 } };
  F.accept(f.world, f.ship, { startedAt: 0, omittedEvaluations: 0, targets: [...history, fired] }, 1360);
  f.target.fireControl = { eligible: false, reasons: ["stale-track", "target-occluded", "pulse-reach", "own-active-shield"], evaluatedAt: 1420,
    blocker: { kind: "public-body", id: f.moon.id } };
  f.target.measurementEpoch = 1419;
  const view = P.commander({ ...f.view.source, contacts: [f.target] });
  const combat = P.situationBoard(view).combat, fleet = combat.fireStatus, hull = combat.hulls[0];
  assert.equal(fleet.windowRejection, "insufficient-track-evidence", "the window history stays a separate count summary");
  assert.deepEqual(fleet.currentBlockers.map(r => r.slice(0, 2)), [[f.ship.id, "target-occluded"]]);
  assert.match(fleet.recovery, /clear line of sight past planet-4-moon-1/, "the current blocker, not historical evidence, sets recovery");
  assert.equal(fleet.pulsesEmitted, 75); assert.equal(fleet.pulsesPerMinute, 75);
  assert.match(fleet.hitConfirmation, /^Not delivered.*light is ordinary evidence/);
  assert.equal(hull.current.status, "blocked"); assert.equal(hull.current.reason, "target-occluded");
  assert.deepEqual(hull.current.also, ["own-active-shield", "pulse-reach", "stale-track"], "every present reason, actionable first");
  assert.equal(hull.windowRejection, "insufficient-track-evidence");
  f.target.fireControl = { eligible: false, reasons: ["stale-track", "hit-probability-floor", "pulse-reach"], evaluatedAt: 1420 };
  const reach = P.situationBoard(P.commander({ ...f.view.source, contacts: [f.target] })).combat.hulls[0].current;
  assert.equal(reach.reason, "pulse-reach", "range outranks probability and evidence regardless of forecast order");
  assert.deepEqual(reach.also, ["hit-probability-floor", "stale-track"]);
});
test("G28 a bearing-only blocker names the missing range, the ranged track along its line and real recoveries only", () => {
  const f = fixture();
  F.begin(f.world); delete f.ship.fireControlBaseline;
  // The window: 75 pulses at the ranged track, many rejected evaluations of passive bearing hypotheses.
  const bearings = Array.from({ length: 20 }, (_, i) => ({ contactId: `bearing-${i}`, pulsesEmitted: 0, evaluated: 300, eligible: 0,
    withheld: { "ranged-track-required": 300 } }));
  const fired = { contactId: f.target.id, evaluated: 75, eligible: 75, pulsesEmitted: 75, withheld: {} };
  F.accept(f.world, f.ship, { startedAt: 0, omittedEvaluations: 0, targets: [...bearings, fired], pulsesEmitted: 75 }, 1360);
  // Passive bearing from the shooter's own receiver, exposed 1 s before the track's state epoch along its line.
  const bearing = { id: "bearing-0", ownerId: f.ship.id, kind: "bearing", layer: 0, bearing: 0, bearingSigma: .002,
    receiverX: -200, receiverY: 0, sourceId: f.ship.id, channel: "scout", epoch: 1419, measurementEpoch: 1419, deliveredAt: 1419.5,
    fireControl: { eligible: false, reasons: ["ranged-track-required"], evaluatedAt: 1420 },
    weaponEvidence: { designationEligible: false, missing: ["hit-probability-floor", "two-weapon-ranging-observations-required", "finite-ranged-state-required"] } };
  Object.assign(f.target, { epoch: 1420, measurementEpoch: 1419.8, fireControl: { eligible: true, reasons: [], evaluatedAt: 1420 } });
  let view = P.commander({ ...f.view.source, contacts: [bearing, f.target] });
  const combat = P.situationBoard(view).combat, fleet = combat.fireStatus, hull = combat.hulls[0];
  assert.equal(fleet.windowRejection, "insufficient-track-evidence");
  assert.match(fleet.windowRejectionScope, /while own lasers fired.*not a blocker of the fired targets/);
  assert.equal(fleet.recovery, undefined, "no generic evidence remedy while the fired track qualified");
  assert.match(hull.windowRejectionScope, /not a blocker/);
  // The commander explicitly tracks the bearing hypothesis while the track is too uncertain.
  f.ship.systems.laser.targetId = bearing.id;
  f.target.fireControl = { eligible: false, reasons: ["hit-probability-floor"], evaluatedAt: 1420 };
  view = P.commander({ ...f.view.source, contacts: [bearing, f.target] });
  const blocker = P.fireControl(view, f.ship).blocker;
  assert.equal(blocker.reason, "bearing-only-no-range");
  assert.equal(blocker.contactId, bearing.id);
  assert.match(blocker.summary, /no range on a bearing-only track/);
  assert.deepEqual(blocker.alongRangedTracks.map(t => [t.contactId, t.rangeKm, t.fireEligible]), [[f.target.id, 400, false]]);
  assert.match(blocker.recovery, /No installed operational sensor on a-2/);
  assert.match(blocker.recovery, /separated probes can fix range when association and geometry permit/);
  const current = P.situationBoard(view).combat.hulls[0];
  assert.equal(current.current.reason, "bearing-only-no-range");
  assert.equal(current.recovery, blocker.recovery);
  // With own active ranging the recovery names that hardware; an off-line bearing names no track.
  f.ship.inventory.push({ id: "a-2:sensor", type: "sensor", hp: 10 });
  const ranged = P.fireControl(P.commander({ ...f.view.source, contacts: [{ ...bearing, bearing: 1 }, f.target] }), f.ship).blocker;
  assert.match(ranged.recovery, /Installed sensors on a-2: a-2:sensor; active ranging a-2:sensor/);
  assert.equal(ranged.alongRangedTracks, undefined);
  // Contact inspection and fleet weapon evidence say the same, from this receiver's own evidence.
  const inspected = P.inspect(view, { kind: "contact", id: bearing.id, facet: "summary" }).data[0];
  assert.equal(inspected.rangeDiagnosis.reason, "bearing-only-no-range");
  const group = P.inspect(view, { kind: "contact", facet: "summary" }).data.find(r => r.kind === "bearing");
  const fleetRow = P.inspect(view, { kind: "contact", id: group.id, facet: "summary" }).data[0];
  assert.equal(fleetRow.rangeDiagnosis.alongRangedTracks[0].contactId, f.target.id);
  const weapon = fleetRow.weaponEvidence.find(e => e.contactId === bearing.id);
  assert.equal(weapon.blocker, "bearing-only-no-range");
  assert.equal(weapon.alongRangedTrack, f.target.id);
  assert.match(weapon.nextObtainableEvidence, /^No range on a bearing-only track; it lies along ranged track local-b2/);
  assert.match(weapon.nextObtainableEvidence, /Fresh delivered passive rays from separated probes can fix range when association and geometry permit/);
});
test("own emissions with incomplete target/module diagnostics remain explicit, never invented as hits or zero modules", () => {
  const f = fixture();
  F.begin(f.world); delete f.ship.fireControlBaseline;
  F.accept(f.world, f.ship, { startedAt: 0, pulsesEmitted: 7, omittedEvaluations: 100,
    targets: [{ contactId: f.target.id, pulsesEmitted: 5, evaluated: 100, eligible: 5,
      withheld: { "ranged-track-required": 95 } }] });
  const status = P.fireControl(f.view, f.ship, true), summary = P.situationBoard(f.view).combat.fireStatus;
  assert.equal(status.pulsesEmitted, 7);
  assert.equal(status.unattributedPulses, 2);
  assert.equal(status.modules, null, "older unavailable per-module counters are not measured zero");
  assert.equal(summary.pulsesEmitted, 7);
  assert.equal(summary.fired[0].otherTargetPulses, 2);
  assert.equal(summary.windowRejection, "insufficient-track-evidence");
  assert.equal(summary.fired[0].hits, undefined);
});
test("counter imports are idempotent, rebase once, and difference across rollout boundaries", () => {
  const f = fixture(), before = clone(f.ship.fireControl);
  F.accept(f.world, f.ship, f.counters); assert.deepEqual(f.ship.fireControl, before);
  F.begin(f.world); f.counters.targets[0].evaluated += 5; f.counters.targets[0].withheld["target-occluded"] += 5;
  F.accept(f.world, f.ship, f.counters);
  assert.equal(f.ship.fireControl.targets[0].evaluated, 5);
  assert.equal(f.ship.fireControl.targets[0].withheld["target-occluded"], 5);
  const next = clone(f.counters); next.startedAt = 0; next.targets[0].evidenceEpoch = 10;
  F.begin(f.world); F.accept(f.world, f.ship, next, 2000);
  assert.equal(f.ship.fireControl.targets[0].evidenceEpoch, 2010);
  F.accept(f.world, f.ship, next, 2000);
  assert.equal(f.ship.fireControl.targets[0].evidenceEpoch, 2010);
});
test("shield/reach feedback retains separate counts and concrete reach shortfall without inventing target health", () => {
  const f = fixture(), row = f.ship.fireControl.targets[0];
  delete row.occlusion;
  row.withheld = { "own-active-shield": 2031, "pulse-reach": 11000 };
  row.reach = { rangeKm: 2500, limitKm: 2000, shortfallKm: 500 };
  const status = P.fireControl(f.view, f.ship);
  assert.deepEqual(status.targets[0].withheld, row.withheld); assert.equal(status.targets[0].reach.shortfallKm, 500);
  assert.match(UI.fireControlReadout(status).text, /own shield/);
  assert.match(UI.fireControlReadout(status).tip, /pulse-reach: 11000/);
});
test("fire-control pages lead with fresh eligible receiver targets and summarize stale/cadence/reach/occlusion blockers", () => {
  const f = fixture();
  const stale = Array.from({ length: 58 }, (_, i) => ({ contactId: `old-${i}`, evidenceEpoch: 0,
    evidenceAge: 1420, maxEvidenceAge: 120, at: 1419, evaluated: 100, eligible: 0, pulsesEmitted: 0,
    withheld: { "max-evidence-age": 100 } }));
  const fresh = { contactId: "fresh-local", evidenceEpoch: 1419, evidenceAge: 1, at: 1419,
    evaluated: 12, eligible: 8, pulsesEmitted: 2, withheld: { cadence: 4 } };
  const reach = { ...fresh, contactId: "reach", eligible: 0, pulsesEmitted: 0,
    reach: { rangeKm: 2100, limitKm: 2000, shortfallKm: 100 }, withheld: { "pulse-reach": 12 } };
  f.ship.fireControl.targets = [...stale, f.ship.fireControl.targets[0], reach, fresh];
  f.view.contacts.push({ ...f.target, id: fresh.contactId, measurementEpoch: 1419,
    weaponEvidence: { designationEligible: true } });
  f.view.contacts.push({ ...f.target, id: "fresh-not-aggregated", measurementEpoch: 1420,
    weaponEvidence: { designationEligible: true }, fireControl: { eligible: true, reasons: [], conditional: true } });
  f.view.contacts.push({ ...f.target, id: "other-receiver", ownerId: "a-3", measurementEpoch: 1420 },
    { ...f.target, id: "future-delivery", measurementEpoch: 1420, deliveredAt: 1421 });
  const before = JSON.stringify(f.view.source);
  let page = P.inspect(f.view, { kind: "ship", id: f.ship.id, facet: "fire-control" });
  // b66066d pages the facet as a dense column table; exact rows use the fire-control-detail cursor.
  const column = name => page.data.columns.indexOf(name);
  assert.equal(page.data.targets[0][column("contactId")], "fresh-local");
  const detail = P.inspect(f.view, { ...page.data.detail, cursor: page.data.targets[0][column("detailCursor")] });
  assert.equal(detail.data.targets[0].currentEvidence.contactId, "fresh-local");
  assert.equal(page.data.freshReceiverTargets[0].contactId, "fresh-not-aggregated",
    "fresh receiver evidence remains discoverable even when the per-rollout aggregate cap omitted its evaluations");
  assert.deepEqual(page.data.freshReceiverTargets.map(c => c.contactId), ["fresh-not-aggregated", "fresh-local"]);
  assert.equal(page.data.staleTargets, 58);
  assert.equal(page.data.omittedTargets, 0, "all 61 dense rows fit one table page");
  assert.equal(page.data.omittedStaleTargets, 0);
  assert.equal(page.data.blockers.cadence, 4);
  assert.equal(page.data.blockers["pulse-reach"], 12);
  assert.equal(page.data.blockers["max-evidence-age"], 5800);
  assert.deepEqual(page.data.occluders[0], { kind: "public-body", id: f.moon.id, name: "Rime 1", rejectedAimEvaluations: 6000 });
  const all = [], { ResultStore } = require("../officer-context.cjs"), store = new ResultStore();
  while (page) {
    all.push(...page.data.targets.map(t => t[page.data.columns.indexOf("contactId")]));
    const publication = store.publish(page, 16384);
    assert.ok(Buffer.byteLength(JSON.stringify(publication)) <= 16384);
    assert.equal(publication.compacted, undefined, "normal target pages should not require generic tree paging");
    page = page.data.next ? P.inspect(f.view, page.data.next) : null;
  }
  assert.equal(all.length, 61);
  assert.equal(new Set(all).size, 61);
  assert.equal(JSON.stringify(f.view.source), before);
});
test("wreck-like unsupported tracks warn nonblockingly, remain targets, and expose needed emission evidence instead of a kill claim", () => {
  const f = fixture(), raw = f.ship.fireControl.targets[0];
  Object.assign(raw, { pulsesEmitted: 352, firedEvidenceAge: 167, lastFireAt: 1419 });
  raw.evidenceEpoch = f.target.measurementEpoch = 1253;
  f.view.contacts[0].measurementEpoch = 1253;
  const status = P.fireControl(f.view, f.ship, true), row = status.targets[0];
  assert.match(row.alerts[0], /Firing on evidence 167 s old/);
  assert.equal(status.warnings[0].code, "STALE_FIRE_EVIDENCE");
  assert.equal(status.warnings[0].alternatives.length, 4);
  assert.equal(row.evidenceTrend.status, "support-not-updated-after-fire");
  assert.equal(row.evidenceTrend.since, 1253);
  assert.equal(row.evidenceTrend.emissionChange, "unavailable");
  assert.match(row.evidenceTrend.needed, /Comparable received emission/);
  assert.equal(f.view.contacts.length, 1, "no hidden-death retirement");
  f.view.contacts[0].measurementEpoch = 1420;
  assert.equal(P.fireControl(f.view, f.ship).targets[0].evidenceTrend.status, "support-updated-after-fire");
  f.ship.systems.laser.maxEvidenceAge = 30;
  assert.equal(P.fireEvidenceWarnings(f.view).length, 0);
});
test("maxEvidenceAge validates ship/module intents and continued standing intent warns", () => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const gun = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "laser"));
  w.time = 200;
  const target = { ...fixture().target, id: "old-target", ownerId: gun.id, layer: gun.layer,
    epoch: 200, measurementEpoch: 33, deliveredAt: 199 };
  replaceDeliveredContacts(w, "a", [target]);
  S.applyCommands(w, "a", { groups: [{ shipIds: [gun.id], systems: { laser: {
    enabled: true, mode: "track", targetId: target.id, firePolicy: "eliminate",
  } } }] }, { assess: false });
  const command = { groups: [], continue: [gun.id] };
  const validation = S.validateCommands(w, "a", command);
  assert.equal(validation.warnings?.find(warning => warning.code === "STALE_FIRE_EVIDENCE")?.evidenceAge, 167);
  const patch = value => ({ groups: [{ shipIds: [gun.id], systems: { laser: { maxEvidenceAge: value } } }] });
  const ageIssue = error => {
    assert.equal(error.code, "INVALID_COMMAND");
    assert.ok(error.issues.some(issue => /maxEvidenceAge/.test(issue.path + " " + issue.message) && issue.recovery));
    return true;
  };
  for (const age of [0, 60, 86400, null]) assert.doesNotThrow(() => S.validateCommands(w, "a", patch(age), { assess: false }));
  for (const age of [-1, 86401, "30", Infinity]) assert.throws(() => S.validateCommands(w, "a", patch(age), { assess: false }), ageIssue);
  const laser = gun.inventory.find(m => m.type === "laser");
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [gun.id], moduleMissions: {
    [laser.id]: { maxEvidenceAge: -1 } } }] }, { assess: false }), ageIssue);
});
test("shared laser solution age stop uses original observation rather than a fresh relay", () => {
  const f = fixture(), rules = { ...C.DEFAULTS, mu: 0, centralRadius: 0 };
  const target = { ...f.target, epoch: 1420, deliveredAt: 1420, measurementEpoch: 1253 };
  const intent = { ...f.ship.systems.laser, maxEvidenceAge: 30 };
  const result = C.laserEvidenceSolution(target, f.ship, 1420, rules, intent);
  assert.equal(result.reason, "max-evidence-age"); assert.equal(result.trackAge, 167);
  assert.notEqual(C.laserEvidenceSolution(target, f.ship, 1420, rules, { ...intent, maxEvidenceAge: 167 }).reason, "max-evidence-age");
  const orders = G.defaultOrders(); orders.laser.maxEvidenceAge = NaN;
  assert.throws(() => C.validateOrders(orders), /maxEvidenceAge/);
});
test("G23 current fire eligibility never inherits an old obstruction; target priorities retain evidence source and age", () => {
  const f = fixture();
  const prioritiesRequested = ["old-16", `fleet:${JSON.stringify([f.ship.id, "fresh-25"])}`,
    `fleet:${JSON.stringify(["a-1", "fresh-26"])}`];
  f.ship.systems.laser.targetIds = prioritiesRequested;
  f.ship.systems.laser.targetId = "old-16";
  f.ship.fireControl.startTime = 480; f.ship.fireControl.endTime = 540;
  f.ship.fireControl.pulsesEmitted = 67;
  f.ship.fireControl.targets = [{ contactId: "old-16", at: 500, evidenceEpoch: 400, evaluated: 100,
    eligible: 0, pulsesEmitted: 0, withheld: { "friendly-beam-obstruction": 100 },
    friendlyObstruction: { blocker: { kind: "friendly-navigation", id: "a-1" }, relation: { at: 500 },
      recovery: "Separate the hulls." } },
    { contactId: "fresh-25", at: 540, evidenceEpoch: 539, evaluated: 67, eligible: 67, pulsesEmitted: 67, withheld: {} }];
  const contact = (id, observedAt, originId) => ({ ...f.target, id, epoch: 540, measurementEpoch: observedAt,
    deliveredAt: 540, origin: { observerId: originId, trackId: id },
    weaponEvidence: { designationEligible: true },
    fireControl: { evaluatedAt: 540, eligible: true, reasons: [], conditional: true } });
  const contacts = [contact("old-16", 400, "a-1"), contact("fresh-25", 539, f.ship.id),
    contact("fresh-26", 538, "a-1")];
  contacts[0].fireControl = { evaluatedAt: 540, eligible: false, reasons: ["max-evidence-age"], conditional: true };
  const forecasts = contacts.map(c => c.fireControl);
  const observation = { ...f.view.source, time: 540, contacts: [...contacts,
    { ...contact("future", 540, f.ship.id), deliveredAt: 541 },
    { ...contact("foreign", 540, "a-3"), ownerId: "a-3" }] };
  const before = JSON.stringify(observation), view = P.commander(observation);
  const status = P.fireControl(view, f.ship, true);
  assert.equal(status.current.status, "eligible");
  assert.equal(status.current.at, 540);
  assert.equal(status.blocker, undefined, "a historical friendly rejection cannot veto currently eligible targets");
  assert.equal(status.pulsesEmitted, 67);
  assert.deepEqual([status.history.startTime, status.history.endTime], [480, 540]);
  assert.equal(status.blockers["friendly-beam-obstruction"], 100);
  const priorities = status.targetPriorities[0].targets;
  assert.deepEqual(priorities.map(p => p.requestedId), prioritiesRequested, "the player's priority order is not rewritten");
  assert.deepEqual(priorities.map(p => p.contactId), ["old-16", "fresh-25", "fresh-26"], "fleet intent resolves through delivered source lineage");
  assert.deepEqual(priorities.map(p => [p.evidence.source, p.evidence.age]),
    [["relayed", 140], ["own", 1], ["relayed", 2]]);
  assert.deepEqual(status.freshReceiverTargets.map(c => c.contactId), ["fresh-25", "fresh-26"]);
  const page = P.inspect(view, { kind: "ship", id: f.ship.id, facet: "fire-control" }).data;
  assert.equal(page.current.status, "eligible");
  assert.equal(page.blocker, undefined);
  assert.equal(page.history.startTime, 480);
  assert.equal(page.targets[0][page.columns.indexOf("source")], "own");
  assert.equal(page.targets[0][page.columns.indexOf("observedAt")], 539);
  contacts.forEach(c => { c.fireControl = { evaluatedAt: 540, eligible: false, reasons: ["target-occluded"],
    blocker: { kind: "public-body", id: f.moon.id } }; });
  const blocked = P.fireControl(P.commander(observation), f.ship, true);
  assert.equal(blocked.current.status, "blocked");
  assert.equal(blocked.blocker.reason, "target-occluded", "a current boundary blocker may differ from the historical dominant rejection");
  assert.match(blocked.blocker.summary, /Rime 1/);
  assert.equal(blocked.blockers["friendly-beam-obstruction"], 100, "history is retained after current geometry changes");
  contacts.forEach(c => { c.fireControl = { evaluatedAt: 539, eligible: true, reasons: [] }; });
  assert.equal(P.fireControl(P.commander(observation), f.ship).current.status, "unavailable",
    "an earlier boundary's conditional forecast is not current");
  contacts.forEach(c => { delete c.fireControl; });
  assert.equal(P.fireControl(P.commander(observation), f.ship).current.status, "unavailable",
    "without a current forecast, history cannot manufacture one");
  assert.equal(P.fireControl(P.commander({ ...observation, contacts: [contacts[0]] }), f.ship).current.status, "unavailable",
    "an old ranged track without a forecast is not a proven blocker: eliminate policy may still admit it");
  contacts.forEach((c, i) => { c.fireControl = forecasts[i]; });
  assert.equal(JSON.stringify(observation), before, "all projections are read-only");
});
test("typed age schema and projected list replacement preserve exact per-module standing intent", () => {
  const Commands = require("../play-commands.js"), f = fixture();
  for (const age of [null, 0, 30, 86400])
    assert.doesNotThrow(() => Commands.validate({ laser: { maxEvidenceAge: age } }, Commands.systems));
  for (const age of [-1, 86401, "30", Infinity])
    assert.throws(() => Commands.validate({ laser: { maxEvidenceAge: age } }, Commands.systems));
  f.view.contacts[0].measurementEpoch = 1000;
  f.ship.systems.laser.targetIds = ["local-b2", "old-secondary"];
  const command = { groups: [{ shipIds: [f.ship.id], systems: { laser: { targetId: "new-target" } } }] };
  assert.equal(P.fireEvidenceWarnings(f.view, command).length, 0, "changing primary clears the previous priority list in the warning projection too");
  const mission = { ...f.ship.systems.laser, maxEvidenceAge: 30 };
  f.ship.inventory[0].mission = mission;
  assert.equal(P.fireControl(f.view, f.ship).standing[0].maxEvidenceAge, 30);
});
test("G33 engagement joins fleet aliases to local evidence without conflating current gates and window pulses", () => {
  const f = fixture(), old = "contact-68", middle = "contact-52", live = "contact-74";
  const fleetId = `fleet:${JSON.stringify([f.ship.id, old])}`;
  Object.assign(f.ship.systems.laser, { targetId: fleetId, targetIds: [fleetId, "fresh-local"], firePolicy: "standard", maxEvidenceAge: 10 });
  f.ship.receivedIntel = { contactAliases: { [old]: middle, [middle]: live }, retiredContacts: {
    [old]: { id: old, supersededBy: middle, retiredAt: 337.75 },
    [middle]: { id: middle, supersededBy: live, retiredAt: 359.25 },
  } };
  const stale = { ...f.target, id: live, aliases: [old, middle], origin: { observerId: f.ship.id, trackId: live },
    epoch: 420, measurementEpoch: 368.75, deliveredAt: 369.15, estimateReceiverId: "a-relay",
    fireControl: { evaluatedAt: 420, eligible: false, reasons: ["max-evidence-age"] } };
  const fresh = { ...stale, id: "fresh-local", aliases: [], origin: { observerId: f.ship.id, trackId: "fresh-local" },
    measurementEpoch: 419, deliveredAt: 420, estimateReceiverId: f.ship.id,
    fireControl: { evaluatedAt: 420, eligible: true, reasons: [] } };
  f.ship.fireControl = { startTime: 360, endTime: 420, pulsesEmitted: 25,
    modules: { [f.ship.inventory[0].id]: { pulsesEmitted: 25 } },
    targets: [{ contactId: old, evaluated: 40, eligible: 25, pulsesEmitted: 25, at: 419.2, withheld: { "max-evidence-age": 15 } }] };
  const o = { ...f.view.source, time: 420, contacts: [stale, fresh,
    { ...fresh, id: "other-hull-only", ownerId: "a-other" },
    { ...fresh, id: "future", deliveredAt: 421 }], turnReport: { startTime: 360, endTime: 420, ships: {} } };
  const before = JSON.stringify(o), view = P.commander(o), matrix = P.inspect(view, { kind: "ship", id: f.ship.id, facet: "engagement" }).data;
  const row = matrix.rows[0];
  assert.equal(row.intent.requestedId, fleetId);
  assert.equal(row.resolution.localId, live);
  assert.ok(row.resolution.fleetId.startsWith("fleet:"));
  assert.deepEqual(row.resolution.history, [{ from: old, into: middle, at: 337.75 }, { from: middle, into: live, at: 359.25 }]);
  assert.deepEqual([row.evidence.source, row.evidence.age, row.evidence.fireControlMaxAge], ["relayed", 51.25, 8]);
  assert.equal(row.current.status, "stale"); assert.equal(row.current.at, 420);
  assert.equal(row.history.hullTargetPulses, 25);
  assert.equal(row.history.moduleEmissions, 25);
  assert.deepEqual(matrix.window, [360, 420]);
  assert.equal(matrix.rows[1].current.status, "eligible");
  assert.deepEqual(row.recovery.alternatives, ["fresh-local"]);
  assert.equal(row.recovery.fallback.action, "switch-to-auto");
  assert.equal(row.recovery.fallback.requiresPlayerEdit, true);
  const review = P.decisionReview(view, { continue: [f.ship.id] });
  assert.ok(!review.ships[0].warnings.some(w => w.code === "NO_ELIGIBLE_TARGET"), "a fleet alias or missing weaponEvidence does not hide an eligible forecast");
  const draft = P.decisionReview(view, { groups: [{ shipIds: [f.ship.id], systems: { laser: { maxEvidenceAge: 0 } } }] });
  assert.ok(draft.ships[0].warnings.some(w => w.code === "FIRE_ELIGIBILITY_UNASSESSED" && w.at === 420));
  assert.equal(JSON.stringify(o), before);
  f.ship.systems.laser.targetIds = null;
  const impaired = P.situation(P.commander(o)).notices.engagement;
  assert.equal(impaired.impairedHulls, 1); assert.equal(impaired.at, 420);
  const summary = P.decisionSituation(P.commander(o)).combat;
  assert.equal(summary.engagement.impairedHulls, 1);
  assert.deepEqual(summary.fireStatus.noEligibleTarget, [], "25 old pulses and a stale current selection are not contradictory");
  assert.deepEqual(summary.fireStatus.window, [360, 420]);
  const warning = P.decisionReview(P.commander(o), { continue: [f.ship.id] }).ships[0].warnings.find(w => w.code === "NO_ELIGIBLE_TARGET");
  assert.equal(warning.at, 420); assert.match(warning.scope, /not last-window pulses/);
  const grouped = P.inspect(P.commander(o), { kind: "ship", facet: "engagement" }).data;
  assert.equal(grouped.rows[0].hullPulses, 25);
  assert.equal(grouped.groups[0].laserModules, 1);
});
test("engagement keeps real friendly-envelope clearance and separate battery gates, without enemy outcomes", () => {
  const f = fixture(), first = f.ship.inventory[0].id, second = "a-2:laser-2";
  f.ship.inventory.push({ id: second, type: "laser", hp: 10 });
  Object.assign(f.ship.systems.laser, { mode: "auto", firePolicy: "standard" });
  const diagnostic = C.friendlyBeamDiagnostic(C.friendlyBeamObstructions({ id: f.ship.id, x: 0, y: 0 }, 0,
    [{ id: "a-friendly", x: 200, y: 1, vx: 0, vy: 0, radius: 3, epoch: 1420 }],
    { ...C.DEFAULTS, mu: 0 })[0], f.target.id, 1420);
  const target = { ...f.target, measurementEpoch: 1419, fireControl: { evaluatedAt: 1420, eligible: true, reasons: [],
    batteries: [
      { moduleIds: [first], eligible: false, reasons: ["friendly-beam-obstruction"], friendlyObstruction: diagnostic },
      { moduleIds: [second], eligible: true, reasons: [], engagedContactId: f.target.id },
    ] } };
  const view = P.commander({ ...f.view.source, contacts: [target] }), matrix = P.engagementMatrix(view, f.ship);
  assert.equal(matrix.batteryGroups, 2);
  assert.equal(matrix.rows[0].current.status, "occluded");
  assert.equal(matrix.rows[0].current.friendly.blockerId, "a-friendly");
  assert.equal(matrix.rows[0].current.friendly.clearanceKm, diagnostic.relation.clearanceKm);
  assert.equal(matrix.rows[0].recovery.lateralKm, diagnostic.relation.suggestedSeparationKm);
  assert.ok(matrix.rows[0].recovery.lateralKm > 0);
  assert.equal(matrix.rows[1].current.status, "eligible");
  assert.equal(matrix.rows[0].history.moduleEmissions, null, "missing counters are unknown, not zero");
  assert.match(matrix.outcome, /no enemy hit, shield-absorption or kill receipts/);
  assert.ok(!JSON.stringify(matrix).includes("sourceKey"));
  target.fireControl.evaluatedAt--;
  assert.ok(P.engagementMatrix(P.commander({ ...f.view.source, contacts: [target] }), f.ship).rows.every(r => r.current.status === "unavailable"));
  f.ship.inventory.forEach(m => { m.hp = 0; });
  const dead = P.engagementMatrix(view, f.ship);
  assert.equal(dead.status, "no-live-lasers");
  assert.equal(dead.rows.length, 0);
});
test("engagement receiver resolution admits delivered origin aliases but never another receiver's or future evidence", () => {
  const f = fixture(), targetId = `fleet:${JSON.stringify(["a-origin", "source-track"])}`;
  f.ship.systems.laser.targetId = targetId;
  const local = { ...f.target, id: "local-relay", origin: { observerId: "a-origin", trackId: "source-track" },
    measurementEpoch: 1419, deliveredAt: 1420, fireControl: { evaluatedAt: 1420, eligible: true, reasons: [] } };
  let o = { ...f.view.source, contacts: [{ ...local, ownerId: "a-other" }, { ...local, deliveredAt: 1421 }] };
  assert.equal(P.engagementMatrix(P.commander(o), f.ship).rows[0].current.status, "unresolved");
  o.contacts.push(local);
  let row = P.engagementMatrix(P.commander(o), f.ship).rows[0];
  assert.equal(row.resolution.localId, local.id);
  assert.equal(row.resolution.via, "delivered-lineage");
  assert.equal(row.current.status, "eligible");
  f.ship.systems.laser.targetId = "source-track";
  row = P.engagementMatrix(P.commander(o), f.ship).rows[0];
  assert.equal(row.resolution.localId, local.id, "unqualified origin-track IDs follow the same delivered resolver as runtime");
});
test("engagement pages preserve exact priorities and inline budgets for a large delivered picture", () => {
  const f = fixture(), ids = Array.from({ length: 64 }, (_, i) => `track-${i}-λ`);
  Object.assign(f.ship.systems.laser, { targetId: ids[0], targetIds: ids, firePolicy: "standard" });
  const contacts = ids.map(id => ({ ...f.target, id, measurementEpoch: 1419, deliveredAt: 1420,
    fireControl: { evaluatedAt: 1420, eligible: false, reasons: ["pulse-reach"],
      reach: { rangeKm: 2100, limitKm: 2000, shortfallKm: 100 } } }));
  const view = P.commander({ ...f.view.source, contacts }), { ResultStore } = require("../officer-context.cjs"), store = new ResultStore();
  let page = P.inspect(view, { kind: "ship", id: f.ship.id, facet: "engagement" }), all = [];
  while (page) {
    const publication = store.publish(page, 16384);
    assert.ok(Buffer.byteLength(JSON.stringify(publication)) <= 16384);
    assert.equal(publication.compacted, undefined, "normal matrix pages stay inline, without generic result paging");
    all.push(...page.data.rows.map(r => r.intent.requestedId));
    if (page.data.next) assert.equal(page.data.next.snapshotId, P.snapshot(view));
    page = page.data.next ? P.inspect(view, page.data.next) : null;
  }
  assert.deepEqual(all, ids);
});
test("stale warnings exclude bearing-only hypotheses and expose clipped warning counts", () => {
  const f = fixture();
  const track = { ...f.view.contacts[0], measurementEpoch: 1000 };
  f.view.contacts = ["one", "two", "three"].map(id => ({ ...track, id }));
  f.view.contacts.push({ ...track, id: "bearing-only", kind: "bearing", observations: 1 });
  Object.assign(f.ship.systems.laser, { targetId: "one", targetIds: f.view.contacts.map(c => c.id) });
  const warnings = P.fireEvidenceWarnings(f.view);
  assert.equal(warnings.length, 3);
  assert.ok(warnings.every(w => w.contactId !== "bearing-only"));
  const status = P.fireControl(f.view, f.ship);
  assert.equal(status.warnings.length, 2);
  assert.equal(status.omittedWarnings, 1);
});
function effectFixture() {
  const f = fixture();
  f.world.time = 1360; F.begin(f.world); f.world.time = 1420; delete f.ship.fireControlBaseline;
  F.accept(f.world, f.ship, { startedAt: 0, pulsesEmitted: 20, omittedEvaluations: 0, targets: [{
    contactId: f.target.id, pulsesEmitted: 20, evaluated: 20, eligible: 20, withheld: {},
    firstFireAt: 0, lastFireAt: 59.2, at: 59.2,
  }] }, 1360);
  Object.assign(f.target, { epoch: 1419.1, measurementEpoch: 1419.1, receivedAt: 1419.15, deliveredAt: 1419.2,
    shieldEvidence: { raised: true, observedAt: 1419.1, receivedAt: 1419.15 } });
  f.view = P.commander({ ...f.view.source,
    rules: { version: 21, shieldCapacity: 130, shieldCooldown: 30, shieldRecharge: 12 } });
  return f;
}
function effectStatus(f) {
  f.view = P.commander(f.view.source);
  return P.fireControl(f.view, f.ship, true);
}
test("shooter-target feedback separates received shield signatures from unavailable impact counts", () => {
  const f = effectFixture(), status = effectStatus(f), row = status.targets[0];
  assert.equal(row.pulsesEmitted, 20);
  assert.equal(row.effects.latestShield.state, "raised-observed");
  assert.deepEqual([row.effects.latestShield.observedAt, row.effects.latestShield.receivedAt,
    row.effects.latestShield.deliveredAt], [1419.1, 1419.15, 1419.2]);
  assert.equal(row.effects.latestShield.observedInWindow, true);
  assert.equal(row.effects.latestShield.source, "own");
  assert.equal(row.effects.latestShield.photonObserverId, f.ship.id);
  assert.equal(row.effects.shieldInterceptionTransients, null);
  assert.equal(row.effects.hullDamageEvidence, null);
  assert.match(status.targetEffectMeaning, /not zero/);
  assert.match(status.shieldCounterNote, /130.*30 s.*12\/s.*outside-arc.*payload blasts/);
  assert.doesNotMatch(status.shieldCounterNote, /stagger|phase|must/);
  const combat = P.situationBoard(f.view).combat;
  assert.deepEqual(combat.hulls[0].targetEffects, [[f.target.id, 20, null, null, "raised-observed", .9, true]]);
  assert.equal(combat.shieldCounterNote, status.shieldCounterNote);
  const table = P.inspect(f.view, { kind: "ship", id: f.ship.id, facet: "fire-control" });
  assert.deepEqual(table.data.targets[0][table.data.columns.indexOf("latestShield")], ["raised-observed", .9, true]);
  const detail = P.inspect(f.view, table.data.detail);
  assert.deepEqual(detail.data.targets[0].effects, row.effects);
  assert.ok(Buffer.byteLength(JSON.stringify(table)) < 4096);
});
test("effect feedback coalesces delivered local aliases and never imports target truth or another receiver's signature", () => {
  const f = effectFixture();
  f.target.aliases = ["old-local"];
  f.ship.fireControl.targets.push({ ...f.ship.fireControl.targets[0], contactId: "old-local", pulsesEmitted: 4, eligible: 4 });
  f.ship.fireControl.pulsesEmitted = 24;
  let status = effectStatus(f);
  assert.equal(status.targets.length, 1);
  assert.equal(status.targets[0].pulsesEmitted, 24);
  const before = JSON.stringify(status);
  f.view.source.enemyTruth = { shieldCharge: "PRIVATE_TARGET_BANK", hp: 1 };
  f.view.source.events = [{ type: "combat-shield", side: "b", shipId: "PRIVATE_TARGET", at: 1419,
    energy: 949, capacity: 0, sourceId: f.ship.id }, { type: "combat-damage", side: "b", shipId: "PRIVATE_TARGET",
    at: 1419, energy: 312, sourceId: f.ship.id }];
  f.ship.fireControl.targets.forEach(t => Object.assign(t, { shieldAbsorbedEnergy: 949, targetHp: 1, shieldInterceptionTransients: 949 }));
  f.target.shieldEvidence.charge = "PRIVATE_TARGET_BANK";
  assert.equal(JSON.stringify(effectStatus(f)), before);
  delete f.target.shieldEvidence;
  const other = { ...f.ship, id: "a-3" };
  f.view.source.own.push(other);
  f.view.source.contacts.push({ ...f.target, ownerId: other.id,
    shieldEvidence: { raised: true, observedAt: 1419.1, receivedAt: 1419.15 } });
  status = effectStatus(f);
  assert.equal(status.targets[0].effects.latestShield, null);
  assert.equal(status.shieldCounterNote, undefined);
  assert.doesNotMatch(JSON.stringify(status), /PRIVATE_TARGET/);
  f.target.origin = { observerId: other.id, trackId: "allied-origin" };
  f.target.shieldEvidence = { raised: true, observedAt: 1419.1, receivedAt: 1419.15 };
  status = effectStatus(f);
  assert.equal(status.targets[0].effects.latestShield.source, "relayed");
  assert.equal(status.targets[0].effects.latestShield.photonObserverId, other.id,
    "an allied signature actually delivered to this shooter retains its original photon receiver");
});
test("shield signature clocks reject future or inconsistent reception and scope old/late evidence to its own window", () => {
  const f = effectFixture();
  f.target.shieldEvidence.receivedAt = 1421;
  assert.equal(effectStatus(f).targets[0].effects.latestShield, null);
  Object.assign(f.target.shieldEvidence, { observedAt: 1340, receivedAt: 1340.1 });
  let status = effectStatus(f);
  assert.equal(status.targets[0].effects.latestShield.observedInWindow, false);
  assert.equal(status.targets[0].effects.latestShield.ageSeconds, 80);
  assert.equal(status.shieldCounterNote, undefined);
  Object.assign(f.target, { epoch: 1430, measurementEpoch: 1430, deliveredAt: 1430.2,
    shieldEvidence: { raised: true, observedAt: 1430, receivedAt: 1430.1 } });
  assert.equal(effectStatus(f).targets[0].effects.latestShield, null);
  f.view = P.commander({ ...f.view.source, time: 1440 });
  status = effectStatus(f);
  assert.equal(status.targets[0].effects.latestShield.observedInWindow, false);
  assert.equal(status.shieldCounterNote, undefined, "post-window evidence does not imply absorption during that window");
  f.target.shieldEvidence.observedAt = 1441;
  assert.equal(effectStatus(f).targets[0].effects.latestShield, null);
  assert.equal(effectStatus(f).spent.targets[0][2], "none delivered", "lifetime feedback cannot leak a future signature either");
});
test("v18 shield-band feedback retains exposure clocks and ambiguity instead of claiming interception or damage", () => {
  const f = effectFixture(), law = require("../spectral-law.js");
  delete f.target.shieldEvidence;
  f.target.bands = law.fuseBands(null, { snr: law.BANDS.map(b => b === "shield" ? 10 : 0),
    present: 1 << law.BAND.shield, theta: law.LAW.presenceThreshold }, 1419.1, 10);
  f.view = P.commander({ ...f.view.source, rules: { ...f.view.rules, version: 21 } });
  const status = effectStatus(f), signal = status.targets[0].effects.latestShield;
  assert.equal(signal.state, "present");
  assert.equal(signal.kind, "shield-band");
  assert.equal(signal.observedAt, undefined);
  assert.equal(signal.exposureAt, 1419.1);
  assert.equal(signal.receivedAt, 1419.15);
  assert.equal(signal.deliveredAt, 1419.2);
  assert.match(status.targetEffectMeaning, /cold hardware or a projection/);
  assert.equal(status.targets[0].effects.hullDamageEvidence, null);
  assert.match(status.spent.targets[0][2], /shield band present.*not an interception/);
  f.target.receivedAt = 1421;
  assert.equal(effectStatus(f).targets[0].effects.latestShield, null);
  delete f.target.receivedAt;
  assert.equal(effectStatus(f).targets[0].effects.latestShield.receivedAt, null, "unknown last-photon reception stays unknown");
});
test("bounded shield feedback keeps the matching shooter's pulse count when its target is outside the top-fired pair", () => {
  const f = effectFixture(), counts = [40, 20, 6, 3, 2, 1, 1, 1];
  const contacts = counts.map((_, i) => ({ ...f.target, id: `local-${i}`,
    shieldEvidence: i < 2 ? undefined : { ...f.target.shieldEvidence } }));
  f.view.source.contacts = contacts;
  f.ship.fireControl.targets = counts.map((pulsesEmitted, i) => ({
    ...f.ship.fireControl.targets[0], contactId: contacts[i].id, pulsesEmitted, evaluated: pulsesEmitted, eligible: pulsesEmitted }));
  f.ship.fireControl.pulsesEmitted = counts.reduce((a, b) => a + b);
  effectStatus(f);
  const hull = P.situationBoard(f.view).combat.hulls[0];
  assert.deepEqual(hull.fired, [["local-0", 40], ["local-1", 20]]);
  assert.deepEqual(hull.targetEffects.map(r => r.slice(0, 2)), [["local-2", 6], ["local-3", 3]]);
  assert.equal(hull.omittedTargetEffects, 4);
  const ids = [];
  let page = P.inspect(f.view, { kind: "ship", id: f.ship.id, facet: "fire-control-detail" });
  while (page) {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 16384);
    ids.push(...page.data.targets.filter(t => t.effects.latestShield).map(t => t.contactId));
    page = page.data.next ? P.inspect(f.view, page.data.next) : null;
  }
  assert.deepEqual(ids, contacts.slice(2).map(c => c.id), "omitted summary evidence remains available through exact detail pages");
});
test("G28 fixed-arc fire is labelled with cumulative pulses spent and no delivered effect evidence", () => {
  const f = fixture();
  Object.assign(f.ship.systems.laser, { mode: "fixed", heading: 0, width: .5, targetId: null, firePolicy: "standard" });
  const window = (pulses, at) => ({ startedAt: 0, omittedEvaluations: 0, pulsesEmitted: pulses,
    targets: [{ contactId: f.target.id, evaluated: pulses, eligible: pulses, pulsesEmitted: pulses, withheld: {},
      firstFireAt: at - 60, lastFireAt: at, at }] });
  // Two execution windows, each with a fresh runner source: the ledger accumulates, the window report does not.
  F.begin(f.world); delete f.ship.fireControlBaseline; F.accept(f.world, f.ship, window(167, 50), 540);
  F.begin(f.world); delete f.ship.fireControlBaseline; F.accept(f.world, f.ship, window(126, 50), 600);
  assert.deepEqual(f.ship.fireLedger.targets.map(t => [t.contactId, t.pulsesEmitted]), [[f.target.id, 293]]);
  assert.equal(f.ship.fireLedger.pulsesEmitted, 293);
  assert.equal(f.ship.fireLedger.firstFireAt, 530);
  assert.equal(f.ship.fireControl.pulsesEmitted, 126, "window report stays per-window");
  const bearing = { id: "bearing-x", ownerId: f.ship.id, kind: "bearing", layer: 0, bearing: .1, bearingSigma: .01,
    epoch: 1490, measurementEpoch: 1490, deliveredAt: 1490, observations: 3 };
  const view = P.commander({ ...f.view.source, time: 1500, contacts: [f.target, bearing], own: [f.ship] });
  const status = P.fireControl(view, f.ship);
  assert.equal(status.spent.pulses, 293);
  assert.deepEqual(status.spent.targets[0], [f.target.id, 293, "none delivered"]);
  assert.match(status.spent.effectEvidence, /never hits/);
  assert.deepEqual(status.fixedArcs[0].rangedInArc, [f.target.id]);
  assert.deepEqual(status.fixedArcs[0].bearingOnlyInArc, ["bearing-x"]);
  assert.match(status.fixedArcMeaning, /not area fire|never area fire/);
  const hull = P.situationBoard(view).combat.hulls.find(h => h.shipId === f.ship.id);
  assert.deepEqual(hull.spent, [293, 530]);
  assert.deepEqual(hull.effectEvidence, [`${f.target.id}: none delivered`]);
  assert.deepEqual(hull.fixedArc, [[0, .5]]);
  Object.assign(f.target, { measurementEpoch: 1440, epoch: 1440, deliveredAt: 1440.2,
    shieldEvidence: { raised: true, observedAt: 1440, receivedAt: 1440.1 } });
  assert.equal(P.fireControl(P.commander({ ...view.source }), f.ship).spent.targets[0][2], "target shield observed raised at t=1440");
  // Only a draft that sets fixed mode warns, naming bearing-only contacts that cannot be fired on.
  f.ship.systems.laser.mode = "auto";
  const warning = P.fixedArcWarnings(view, { groups: [{ shipIds: [f.ship.id], systems: { laser: { mode: "fixed", heading: 0, width: .5 } } }] });
  assert.equal(warning[0].code, "LASER_FIXED_ARC");
  assert.match(warning[0].message, /not area fire.*Bearing-only in arc \(no range, cannot be fired on\): bearing-x.*may receive pulses: local-b2/);
  assert.equal(P.fixedArcWarnings(view, { groups: [{ shipIds: [f.ship.id], systems: { laser: { enabled: true } } }] }).length, 0);
});
test("C2 G4 acquisition diagnostic explains zero pulses from receiver-local evidence, cue coverage and relay mismatch", () => {
  const ship = { id: "b-86", side: "b", layer: 0, alive: true, x: 0, y: 0, vx: 0, vy: 0, flight: { mode: "coast" },
    systems: G.defaultOrders(), inventory: [{ id: "b-86:laser", type: "laser", hp: 10 }, { id: "b-86:sensor", type: "sensor", hp: 10 }] };
  const relay = { id: "b-87", side: "b", layer: 0, alive: true, x: 50, y: 0, vx: 0, vy: 0, flight: { mode: "coast" },
    systems: G.defaultOrders(), inventory: [{ id: "b-87:sensor", type: "sensor", hp: 10 }] };
  Object.assign(ship.systems.laser, { mode: "track", targetId: "relay-only", targetIds: ["relay-only", "far-track"] });
  Object.assign(ship.systems.sensor, { mode: "track", targetId: "brg-1", width: .05, active: true });
  const bearing = { id: "brg-1", ownerId: ship.id, kind: "bearing", layer: 0, bearing: 1, bearingSigma: .02,
    measurementEpoch: 1180, epoch: 1180, deliveredAt: 1181 };
  const far = { id: "far-track", ownerId: ship.id, kind: "track", layer: 0, x: 3000, y: 0, vx: 0, vy: 0, positionSigma: 1,
    velocitySigma: .01, measurementEpoch: 1198, epoch: 1198, deliveredAt: 1199, observations: 10, fireControl: { evaluatedAt: 1200, eligible: false, reasons: ["pulse-reach"], reach: { rangeKm: 3000, limitKm: 2000, shortfallKm: 1000 } } };
  const held = { id: "relay-only", ownerId: relay.id, kind: "track", layer: 0, x: 900, y: 900, vx: 0, vy: 0, positionSigma: 1,
    velocitySigma: .01, measurementEpoch: 1197, epoch: 1197, deliveredAt: 1198, observations: 10 };
  ship.fireControl = { startTime: 1140, endTime: 1200, pulsesEmitted: 0,
    targets: [{ contactId: far.id, evaluated: 30, eligible: 0, pulsesEmitted: 0, withheld: { "pulse-reach": 30 } }] };
  const source = { time: 1200, turn: 20, phase: "planning", own: [ship, relay], contacts: [bearing, far, held], bodies: [],
    rules: { version: 21 }, turnReport: { startTime: 1140, endTime: 1200, ships: {} } };
  const before = JSON.stringify(source), view = P.commander(source);
  const result = P.inspect(view, { kind: "ship", id: ship.id, facet: "acquisition" }), data = result.data;
  assert.equal(data.applies, true); assert.equal(data.pulsesLastWindow, 0);
  assert.deepEqual([data.freshEnemy.bearings, data.freshEnemy.tracks], [1, 1]);
  const by = Object.fromEntries(data.reasons.map(r => [r.reason, r]));
  assert.ok(by["no-ranged-estimate"], "bearing-only hypotheses cannot be fired on");
  assert.equal(by["out-of-reach"].example.shortfallKm, 1000);
  assert.match(by["out-of-reach"].recovery, /≥1000 km/);
  const cue = by["sensor-cue-too-narrow"];
  assert.ok(cue, "a 0.05 rad cue on a 3σ 0.06 rad bearing does not cover its uncertainty");
  assert.equal(cue.example.bearingAgeSeconds, 20); assert.match(cue.example.parallax, /unknown/);
  assert.deepEqual(by["designated-not-on-receiver"].example.heldBy, [relay.id], "another own receiver holds the designated track");
  assert.deepEqual(data.windowRejections, [{ reason: "pulse-reach", evaluations: 30 }]);
  assert.ok(!JSON.stringify(data).includes("truth"), "no hidden state appears");
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 4096, `${Buffer.byteLength(JSON.stringify(result))} acquisition bytes`);
  assert.equal(data.cues[0].coverage, "partial-or-missed");
  assert.equal(data.omittedCues, 0);
  assert.equal(data.cues[0].estimate, undefined, "routine acquisition must not duplicate full cue estimates and covariance");
  const detail = P.inspect(view, data.cueDetails);
  assert.equal(detail.data.rows[0].estimate.bearingSigma, bearing.bearingSigma);
  assert.equal(detail.data.rows[0].coverage.status, data.cues[0].coverage);
  assert.match(detail.data.rows[0].snr.basis, /Conditional/);
  assert.equal(JSON.stringify(source), before, "the diagnostic is read-only");
  const many = structuredClone(source), cued = many.own[0], sensor = cued.inventory.find(m => m.type === "sensor");
  cued.inventory = [...cued.inventory.filter(m => m.type !== "sensor"),
    ...Array.from({ length: 33 }, (_, i) => ({ ...sensor, id: `b-86:sensor-${i}` }))];
  cued.systems.sensor.groups = cued.inventory.filter(m => m.type === "sensor").map(m => ({
    ...ship.systems.sensor, id: m.id, moduleIds: [m.id], schedule: { period: 2, duty: 1, phase: 0 } }));
  const manyView = P.commander(many), compact = P.inspect(manyView, { kind: "ship", id: cued.id, facet: "acquisition" });
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) < 4096, `${Buffer.byteLength(JSON.stringify(compact))} many-cue acquisition bytes`);
  assert.equal(compact.data.cues.length + compact.data.omittedCues, 33);
  assert.equal(Object.values(compact.data.cueStatuses).reduce((a, b) => a + b, 0), 33);
  assert.equal(compact.data.apertures.length + compact.data.omittedApertures, 33);
  assert.ok(compact.data.omittedApertures > 0, "dense acquisition counts rather than embeds every aperture");
  assert.ok(P.inspect(manyView, compact.data.apertureDetails).data);
  const ids = new Set();
  let page = P.inspect(manyView, compact.data.cueDetails);
  do {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 16384);
    for (const row of page.data.rows) ids.add(row.moduleId);
    page = page.next ? P.inspect(manyView, page.next) : null;
  } while (page);
  assert.equal(ids.size, 33, "sensing pages retain every cue omitted or summarized by acquisition");
  const brief = P.decisionSituation(view, { maxBytes: 16384 }).decisionBrief;
  assert.equal(brief.weapons.acquisition.hulls, 1);
  assert.equal(brief.weapons.acquisition.rows[0].shipId, ship.id);
  assert.deepEqual(brief.weapons.acquisition.rows[0].inspect, { tool: "inspect", kind: "ship", id: ship.id, facet: "acquisition" });
  // Wide search aperture covers the bearing; an emitted pulse removes the brief line.
  ship.systems.sensor.width = 2 * Math.PI;
  assert.ok(!P.inspect(P.commander(source), { kind: "ship", id: ship.id, facet: "acquisition" }).data.reasons.some(r => r.reason.startsWith("sensor-cue")));
  ship.fireControl.pulsesEmitted = 3;
  assert.equal(P.inspect(P.commander(source), { kind: "ship", id: ship.id, facet: "acquisition" }).data.applies, false);
  assert.equal(P.decisionSituation(P.commander(source), { maxBytes: 16384 }).decisionBrief.weapons.acquisition, undefined);
  ship.fireControl.pulsesEmitted = 0;
  ship.systems.sensor = { ...ship.systems.sensor, active: false };
  assert.ok(P.inspect(P.commander(source), { kind: "ship", id: ship.id, facet: "acquisition" }).data.reasons.some(r => r.reason === "no-active-ranging"));
});
