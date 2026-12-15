"use strict";
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const { flightResponse } = require("../mission-ledger.cjs");
// Run the same causal fixture against the incident build without changing files.
if (process.env.CAPTAIN_SAFETY_BASELINE === "1") {
  const Module = require("node:module"), load = Module._extensions[".js"], path = require("node:path");
  const root = path.resolve(__dirname, ".."), { execFileSync } = require("node:child_process");
  Module._extensions[".js"] = (module, filename) => {
    const name = path.relative(root, filename);
    if (name.startsWith("..") || name.includes("node_modules") || name.startsWith("tests/")) return load(module, filename);
    try { module._compile(execFileSync("git", ["show", `717b01d:${name}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }), filename); }
    catch (error) { if (error.status) return load(module, filename); throw error; }
  };
}
const S = require("../system-model.js"), C = require("../captain-model.js");
const O = require("../officer-policy.cjs"), Orders = require("../captain-orders.js");
const Combat = require("../combat-model.js"), Loss = require("../public-relic-rules.js"), Play = require("../play-state.js"),
  Commands = require("../play-commands.js");
const boundedBudget = { maxBurnSeconds: 8, maxPower: 1, maxAwaySeconds: 120, maxCouplingLossSeconds: 300,
  maxObjectiveDelaySeconds: 600, maxDisplacementKm: 500, maxHeat: 1, minClearanceKm: 10 };
test("G33 bounded evade-and-return shares install preview and runtime admission, then restores saved clocks", async () => {
  const f = stationEvasion();
  Object.assign(f.ship, { layer: 2, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
  const request = { preset: "evade-and-return", params: { trigger: "incoming-beams", duration: 1, budget: boundedBudget } };
  const program = Orders.compile(request, f.ship);
  assert.deepEqual(program.authority.evasion, boundedBudget);
  assert.deepEqual(program.authority.systems, []);
  C.assign(f.ship, program);
  const before = JSON.stringify(f.ship), p = C.policyView(f.w, S, f.ship, program, null, true).reflexes[0].departurePreview;
  assert.equal(p.admission.status, "admitted", JSON.stringify(p));
  assert.equal(p.admission.actual.through, 1);
  assert.ok(p.admission.actual.maxDisplacementUpperKm > 0);
  assert.equal(p.maneuver.exit.flight.mode, "coast");
  assert.equal(p.objectiveCost.awaySeconds, 1);
  assert.equal(JSON.stringify(f.ship), before);
  await C.review(f.w, S, f.runtime);
  assert.equal(f.ship.flight.mode, "burn");
  assert.ok(flightResponse(f.ship, "evasion"));
  f.w.time = 1;
  await C.review(f.w, S, f.runtime);
  assert.equal(f.ship.flight.mode, "coast");
  assert.equal(f.ship.flight.startedAt, 0);
  assert.equal(flightResponse(f.ship, "evasion"), undefined);
  assert.throws(() => Orders.compile({ ...request, params: { ...request.params, budget: {} } }, f.ship),
    e => e.field === "params.budget" && /maxBurnSeconds/.test(e.message));
  assert.throws(() => Orders.compile({ ...request, params: { ...request.params, duration: 9 } }, f.ship),
    e => /maxBurnSeconds/.test(e.message));
  assert.equal(Orders.subset({ ...program.authority, evasion: { ...boundedBudget, minClearanceKm: 5 } }, program.authority), false);
  assert.equal(Orders.intersect(program.authority, { ...program.authority, evasion: { ...boundedBudget, minClearanceKm: 20 } })
    .evasion.minClearanceKm, 20);
});
test("G33 displacement, heat, clearance and coupling limits refuse departure without modifying own orders", async () => {
  const Safety = require("../captain-safety.js");
  for (const [field, limit] of [["maxDisplacementKm", .01], ["maxHeat", 0], ["minClearanceKm", 2000]]) {
    const f = stationEvasion();
    if (field !== "minClearanceKm") Object.assign(f.ship, { layer: 2, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
    if (field === "maxHeat") f.ship.inventory.find(m => m.type === "drive").heat = .5;
    const packet = C.observation(f.w, S, f.ship), before = JSON.stringify(f.ship);
    assert.throws(() => Safety.evasionPlan(packet, { heading: 1.5, headings: [1.5], duration: 1,
      saved: { flight: f.ship.flight, progress: f.ship.flightProgress }, authority: f.ship.captain.program.authority,
      budget: { ...boundedBudget, maxDisplacementKm: 100000, [field]: limit }, requireThreatRelief: false }),
    e => e.code === "CAPTAIN_EVASION_BUDGET" && e.field === field && e.actual > 0);
    assert.equal(JSON.stringify(f.ship), before);
  }
  const f = beta540();
  f.capture.captureState.extraction.coupling = 25;
  const packet = C.observation(f.w, S, f.ship);
  assert.throws(() => Safety.evasionPlan(packet, { heading: f.offer.burn.heading, duration: 1,
    saved: { flight: f.ship.flight }, authority: { flightModes: ["burn", "coast", "orbit", "station", "sequence"] },
    budget: { ...boundedBudget, maxCouplingLossSeconds: 0 }, requireThreatRelief: false }),
  e => e.code === "CAPTAIN_EVASION_BUDGET" && e.field === "maxCouplingLossSeconds" && e.actual === 25);
  const blocked = stationEvasion(); Object.assign(blocked.ship, { layer: 2, flight: { mode: "coast", startedAt: 0 } });
  C.assign(blocked.ship, Orders.compile({ preset: "evade-and-return",
    params: { trigger: "incoming-beams", duration: 1, budget: { ...boundedBudget, maxDisplacementKm: .01 } } }, blocked.ship));
  const flight = S.clone(blocked.ship.flight);
  await C.review(blocked.w, S, blocked.runtime);
  assert.deepEqual(blocked.ship.flight, flight);
  assert.match(JSON.stringify(blocked.ship.captain.trace), /maxDisplacementKm/);
});
test("G31 evasion preview includes the saved sequence exit and clocks, separately from its safety fallback", () => {
  const Safety = require("../captain-safety.js"), f = stationEvasion();
  f.ship.layer = 2;
  f.ship.flight = { mode: "sequence", legs: [{ mode: "burn", heading: 1, power: .5, duration: 40 },
    { mode: "coast", duration: 5 }], startedAt: 0 };
  f.ship.flightProgress = { index: 0, startedAt: 0, status: "running", transitions: [] };
  const packet = C.observation(f.w, S, f.ship), saved = { flight: f.ship.flight, progress: f.ship.flightProgress };
  const before = JSON.stringify(f.ship), plan = Safety.evasionPlan(packet, { heading: 1.5, duration: 1,
    saved, authority: f.ship.captain.program.authority, requireThreatRelief: false });
  assert.equal(plan.maneuver.departure.flight.mode, "burn");
  assert.equal(plan.maneuver.exit.at, 1);
  assert.equal(plan.maneuver.exit.policy, "revalidate-saved-flight");
  assert.deepEqual(plan.maneuver.exit.flight.legs.map(l => l.mode), ["burn", "coast"]);
  assert.deepEqual(plan.maneuver.exit.progress, saved.progress);
  assert.deepEqual(plan.return.resumes.remainingLegs, ["burn", "coast"]);
  assert.equal(plan.return.resumes.status, "forecast-admitted");
  assert.equal(plan.return.resumes.clocks, "saved");
  assert.deepEqual(plan.maneuver.exit.fallback, plan.continuation);
  assert.notDeepEqual(plan.maneuver.exit.flight, plan.continuation);
  const preview = C.policyView(f.w, S, f.ship, f.ship.captain.program, null, true);
  assert.equal(preview.reflexes[0].departurePreview.maneuver.exit.resumes.mode, "sequence");
  assert.equal(preview.card.returnPreviews[0].resumes.mode, "sequence");
  assert.equal(JSON.stringify(f.ship), before, "Forecasting cannot install a route, advance clocks or mutate the hull.");
  f.ship.captainReview = { time: .25, responses: {}, reactions: {}, evasionHistory: { count: 1, startedAt: 0 } };
  S.commitMissionFlight(f.ship, S.planMissionFlight(f.ship,
    { add: { ownerShipId: f.ship.id, ownerKind: "flight-response", ownerId: "evade-fire",
      purpose: "evasion", startedAt: 0, expiry: { kind: "timed-flight", at: 1 } } },
    { flight: { ...plan.burn, startedAt: 0 } }), f.w);
  f.w.time = .25;
  const active = C.policyView(f.w, S, f.ship, f.ship.captain.program, null, true).reflexes[0].departurePreview;
  assert.equal(active.maneuver.departure.until, 1, "The active forecast must not start another full-duration burn.");
  assert.equal(active.maneuver.exit.flight.mode, "sequence");
  assert.deepEqual(active.maneuver.exit.progress, saved.progress);
  assert.deepEqual(Orders.autonomySummary(S.observe(f.w, f.ship.side).own.find(s => s.id === f.ship.id))
    .next[0].resumes.remainingLegs, ["burn", "coast"]);
  const replacement = { flight: { mode: "coast" } };
  const changed = C.policyView(f.w, S, f.ship, f.ship.captain.program, replacement, true).reflexes[0].departurePreview;
  assert.equal(changed.maneuver.exit.flight.mode, "coast", "A newer flight supersedes the pending saved route.");
  assert.ok(Commands.effectiveOrderTable(f.ship, { patch: replacement, program: f.ship.captain.program })
    .rows.filter(r => r.type === "drive").every(r => r.conditional.every(c => c.resumes.mode === "coast")));
  const stagedView = Play.commander(S.observe(f.w, f.ship.side)), stagedBefore = JSON.stringify(stagedView);
  const stagedTimeline = Play.inspect(stagedView, { kind: "ship", id: f.ship.id, facet: "captain-timeline" },
    { command: { groups: [{ shipIds: [f.ship.id], ...replacement }] } });
  assert.match(stagedTimeline.data[0].autonomy, /resume coast/);
  assert.doesNotMatch(stagedTimeline.data[0].autonomy, /resume burn/);
  assert.equal(JSON.stringify(stagedView), stagedBefore);
  for (const m of f.ship.inventory) if (m.type === "drive") m.hp = 0;
  const rejected = Safety.returnPlan(C.observation(f.w, S, f.ship), { saved, authority: f.ship.captain.program.authority,
    validate(flight) { S.validateCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight }] }, { assess: false }); } });
  assert.equal(rejected.forecast.status, "blocked");
  assert.equal(Orders.resumeSummary(f.ship, saved).reason, "no-live-drive");
});
test("G23 capture orbit repair never emits a root timeout or invents sequence authority", () => {
  const Safety = require("../captain-safety.js"), f = beta540(), seen = [];
  for (const modes of [["orbit"], ["orbit", "sequence"]]) {
    const result = Safety.returnPlan(f.packet, { own: f.ship,
      saved: { flight: f.ship.flight, progress: f.ship.flightProgress }, authority: { flightModes: modes },
      validate(flight) {
        S.validateCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight }] }, { assess: false });
        if (flight.mode === "orbit" && flight.hold === undefined || flight.mode === "sequence" &&
            flight.legs.length === 1 && flight.legs[0].mode === "orbit") seen.push(structuredClone(flight));
        else throw Object.assign(new Error("Exercise the orbit repair after other variants"), { code: "CAPTAIN_AUTHORITY", bindingReason: "fixture-withheld" });
      } });
    assert.ok(!result.attempts.some(a => a.reason === "UNKNOWN_FIELD" || a.issue?.code === "UNKNOWN_FIELD"));
  }
  assert.equal(seen.length, 2);
  assert.equal(seen[0].mode, "orbit");
  assert.equal(seen[1].mode, "sequence");
});
test("G23 preview warnings and captain return admission share capture readiness and continuity", () => {
  const Safety = require("../captain-safety.js"), f = beta540();
  const bodyId = "planet-4-moon-1", body = f.w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(f.w.bodies, bodyId, f.w.time);
  Object.assign(f.ship, { x: pose.x + body.radius + 300, y: pose.y, vx: pose.vx, vy: pose.vy });
  f.capture.mission = { mode: "capture", bodyId };
  const packet = C.observation(f.w, S, f.ship);
  const world = Safety.planningWorld(packet, f.ship);
  const flight = { mode: "station", bodyId, offset: { x: body.radius + 80, y: 0 }, positionTolerance: 5, velocityTolerance: 1 };
  const command = { groups: [{ shipIds: [f.ship.id], flight }] };
  const preview = S.preview(world, f.ship.side, command, { horizon: 600, sampleSeconds: 1, mandatorySafety: false });
  const path = preview.paths.find(p => p.id === f.ship.id), proof = Safety.captureReadiness(path, bodyId);
  const sparse = S.preview(world, f.ship.side, command, { horizon: 600, mandatorySafety: false }).paths[0];
  assert.deepEqual(path.points.at(-1), sparse.points.at(-1));
  assert.deepEqual(path.captureApproach, sparse.captureApproach, "Projection density must not change capture physics or its proof.");
  assert.equal(proof.status, "validated");
  assert.ok(proof.regainedAt > f.w.time);
  assert.ok(!preview.warnings.some(w => w.code === "CAPTURE_NOT_APPROACHING"));
  const failed = S.preview(world, f.ship.side, { groups: [{ shipIds: [f.ship.id],
    flight: { ...flight, offset: { x: body.radius + 300, y: 0 } } }] }, { horizon: 600, mandatorySafety: false });
  const failedProof = Safety.captureReadiness(failed.paths[0], bodyId);
  const warning = failed.warnings.find(w => w.code === "CAPTURE_GEOMETRY_NOT_ESTABLISHED");
  assert.ok(warning);
  assert.equal(failedProof.status, "not-established");
  assert.deepEqual(warning.forecast, failedProof);
  assert.equal(Safety.captureReadiness(path, "different-body").status, "not-established");
});
// Public G10 geometry and Beta's delivered own state at 540, not enemy/world truth.
function beta540() {
  const w = S.create(88241, 12, { rulesVersion: 21, scenario: "skirmish-v2", budget: 30, defenderSide: "a", timeLimit: 1350 });
  require("./helpers/historical-gravity.cjs")(w);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 2);
    plan.ships[0].modules = { drive: 10, laser: 2, shield: 3, sensor: 1, capture: 1 };
    plan.ships[1].modules = { drive: 3 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(s => s.side === "a"), capture = ship.inventory.find(m => m.type === "capture");
  w.time = 540;
  Object.assign(ship, { layer: 0, x: -1491493.3885654476, y: 2226765.95911396,
    vx: -25.571186753285588, vy: -16.759288312143347,
    flight: { mode: "orbit", bodyId: "planet-4-moon-1", altitude: 80, arrivalAngle: 3.3, hold: "station", startedAt: 0 },
    flightProgress: { index: 0, startedAt: 0, status: "complete", transitions: [], arrivedAt: 174.1 } });
  capture.captureState = { binding: `explicit:${capture.id}:0`, originId: ship.id,
    flight: { mode: "capture", bodyId: "planet-4-moon-1", startedAt: 0 },
    extraction: { bodyId: "planet-4-moon-1", active: true, complete: false, excavation: 3399.75,
      requiredExcavation: 3600, coupling: 0, requiredCoupling: 300, lastAt: 540 } };
  delete ship.extraction;
  const contact = { id: "delivered-46", kind: "track", layer: 0, observations: 22,
    x: -1492220.0089844766, y: 2227947.670002692, vx: -6.183924036351932, vy: -48.82511323706383,
    epoch: 540, measurementEpoch: 539.2459843148906, deliveredAt: 540, positionSigma: .9656866175435401, velocitySigma: .3980785362709545,
    bands: { drive: { state: "present", confidence: .99, snr: 49.2, epoch: 539.2459843148906 },
      shield: { state: "present", confidence: .99, snr: 13, epoch: 539.2459843148906 },
      warhead: { state: "weak", confidence: .0853, snr: .1, epoch: 539.2459843148906 } } };
  replaceDeliveredContacts(w, "a", [{ ...contact, ownerId: ship.id }]);
  const packet = C.observation(w, S, ship), offer = C.payloadEscapePreview(packet);
  return { w, ship, capture, packet, offer };
}
function objectiveRetreat(f, returnPatch = {}, duration = 8) {
  return Orders.compile({ reviewSeconds: 5, responses: [{
    id: "objective-retreat", when: "shield-low", shieldBelow: .8, shieldBasis: "lowest",
    description: "Bound the withdrawal's objective cost and return to the saved task.",
    orders: { systems: { shield: { enabled: true } } },
    escape: { alternatives: [{ heading: f.offer.burn.heading, seconds: duration }], sustainSeconds: duration,
      return: { quietSeconds: 35, shieldAtLeast: .9, shieldBasis: "lowest", maxAwaySeconds: 120, ...returnPatch } }
  }] }, f.ship);
}
test("G20 Tender's clear restored station orbit loses capture geometry; return repairs it within station authority", () => {
  const Safety = require("../captain-safety.js");
  const w = S.create(71933, 12, { rulesVersion: 21, scenario: "skirmish-v2", defenderSide: "b", budget: 25, timeLimit: 1350 });
  require("./helpers/historical-gravity.cjs")(w);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 8, sensor: 2, capture: 1, shield: 5 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(s => s.side === "b"), capture = ship.inventory.find(m => m.type === "capture");
  w.time = 134;
  Object.assign(ship, { layer: 0, x: 2115286.934565081, y: 1651920.7192394699,
    vx: -20.921573106176456, vy: 27.33889188586012,
    flight: { mode: "orbit", bodyId: "planet-4-moon-1", altitude: 80,
      arrivalAngle: 2.2322412392468647, direction: 1, hold: "station", startedAt: 0 },
    flightProgress: { index: 0, startedAt: 0, status: "running", transitions: [] } });
  capture.mission = { mode: "capture", bodyId: "planet-4-moon-1" };
  capture.captureState = { flight: { ...capture.mission }, extraction: {
    bodyId: "planet-4-moon-1", active: true, excavation: 3083.75, requiredExcavation: 3600,
    coupling: 0, requiredCoupling: 300, complete: false, lastAt: 134 } };
  const before = S.clone(w), packet = C.observation(w, S, ship),
    saved = { flight: S.clone(ship.flight), progress: S.clone(ship.flightProgress) };
  const oldReturn = Safety.check(packet, { flight: ship.flight }, { restoreFlightState: saved });
  assert.equal(oldReturn.captureApproach.captureReady.epoch, 134);
  assert.equal(oldReturn.captureApproach.final.geometryMet, true, "Even a good final endpoint hides an intervening work pause.");
  assert.ok(oldReturn.captureApproach.continuity.lossCount > 0);
  assert.ok(oldReturn.captureApproach.continuity.firstLoss.epoch > 134);
  const authority = { flightModes: ["burn", "orbit", "station", "coast"] };
  const result = Safety.returnPlan(packet, { saved, authority });
  assert.equal(result.chosen.variant, "capture-station-repair");
  assert.equal(result.chosen.flight.mode, "station", "No capture or sequence permission is invented.");
  assert.ok(result.attempts.some(a => a.reason === "capture-return-geometry-not-established"));
  assert.equal(result.forecast.geometryProof.continuity.lossCount, 0);
  assert.equal(result.forecast.geometryProof.final.geometryMet, true);
  assert.deepEqual(w, before, "Forecast changes neither capture hardware/task nor its work clock.");
  const blocked = Safety.returnPlan(packet, { saved, authority: { flightModes: ["burn", "coast"] },
    validate(flight) {
      if (!["burn", "coast"].includes(flight.mode)) throw Object.assign(new Error("Flight permission withheld"),
        { code: "CAPTAIN_AUTHORITY", bindingReason: "flight-authority" });
    } });
  assert.equal(blocked.chosen, null);
  assert.equal(blocked.forecast.status, "blocked");
});
test("G16 hazard preview joins delivered triggers, departure authority and objective coupling costs before seal", () => {
  const f = beta540();
  Object.assign(f.capture.captureState.extraction, { excavation: 3600, coupling: 100 });
  S.record(f.w, "combat-light-received", { side: f.ship.side, shipId: f.ship.id, time: f.w.time,
    incidenceBearing: .3, incidenceBearingSigma: .01, energy: 1 });
  const held = Orders.compile({ preset: "evade-on-fire", params: {
    duration: 2, allowFlightChange: true, whileExtracting: "hold" } }, f.ship);
  const saved = S.clone(f.w), policy = C.policyView(f.w, S, f.ship, held, { captain: held }, true);
  const row = policy.hazards.responses[0];
  assert.equal(row.status, "blocked"); assert.ok(row.suppressionReasons.includes("objective-guard-hold"));
  assert.equal(row.flight, null); assert.equal(row.couplingLossSecondsIfDeparting, 0);
  assert.equal(policy.reflexes[0].departurePreview.objectiveCost.couplingLost, 0);
  const depart = Orders.compile({ preset: "evade-on-fire", params: {
    duration: 2, allowFlightChange: true, whileExtracting: "depart" } }, f.ship);
  const preview = C.policyView(f.w, S, f.ship, depart, { captain: depart }, true);
  assert.equal(preview.hazards.responses[0].couplingLossSecondsIfDeparting, 100);
  assert.equal(preview.reflexes[0].departurePreview.objectiveCost.couplingLost, 100);
  assert.ok(preview.hazards.responses[0].permission.allowed);
  assert.deepEqual(f.w, saved, "Planning forecasts neither actuate flight nor reset objective clocks.");
});
test("G16 lost propulsion exposes public impact and inability in CURRENT without inventing a rescue or hidden threat", () => {
  const f = fixture(), ship = f.ships[0], p = S.bodyPose(f.w.bodies, f.body.id, f.w.time);
  for (const m of ship.inventory.filter(m => ["drive", "sensor"].includes(m.type))) m.hp = 0;
  require("../module-topology.js").derive(ship);
  Object.assign(ship, { vx: p.vx - 20, vy: p.vy, flight: { mode: "coast", startedAt: 0 } });
  C.assign(ship, Orders.compile({ preset: "hold-site" }, ship));
  const packet = C.observation(f.w, S, ship), saved = S.clone(f.w);
  const hazard = C.hazardPreview(packet, ship.captain.program);
  assert.equal(hazard.movement.canPropel, false);
  assert.deepEqual(hazard.movement.flightModes, [], "A shield-only preset delegates no flight, including coast.");
  assert.equal(hazard.surface.reason, "no-live-drive");
  assert.equal(hazard.surface.diversion, null);
  assert.equal(hazard.surface.impact.bodyId, f.body.id);
  assert.ok(hazard.surface.impact.at < 10);
  assert.equal(hazard.surface.objectiveCost.returnETA, null);
  assert.equal(hazard.responses.length, 0, "The actual coast-only hold-site program has no moving response.");
  assert.match(hazard.lossNow.condition, /does not predict when hardware fails/);
  const view = Play.commander(S.observe(f.w, ship.side));
  const current = Play.inspect(view, { kind: "officers", id: ship.id, facet: "current" });
  assert.match(current.data[0][7].movement, /no-live-drive/);
  while (current.next) {
    const page = Play.inspect(view, current.next);
    current.data.push(...page.data); current.next = page.next;
  }
  assert.ok(current.data.some(row => row[0].includes("/ hazard no-live-drive") && row[2].impact.bodyId === f.body.id));
  for (const enemy of f.w.ships.filter(s => s.side !== ship.side)) { enemy.x += 1e7; enemy.vy -= 1000; }
  assert.deepEqual(C.hazardPreview(C.observation(f.w, S, ship), ship.captain.program), hazard, "Undelivered enemy truth cannot affect the hazard projection.");
  f.w.ships = S.clone(saved.ships);
  assert.deepEqual(f.w, saved);
});
test("G15 generic retreat pre-seal forecasts use each response's forced-return clock and preserve objective slack", () => {
  const f = beta540(), first = objectiveRetreat(f), second = objectiveRetreat(f, { maxAwaySeconds: 60 });
  second.responses[0].id = "short-return";
  const program = Orders.compile({ responses: [...first.responses, ...second.responses] }, f.ship);
  const before = S.clone(f.w), policy = C.policyView(f.w, S, f.ship, program, { captain: program }, true);
  const previews = policy.reflexes.map(row => row.departurePreview);
  assert.deepEqual(previews.map(p => p.returnTiming.forceReturnAt), [660, 600]);
  assert.deepEqual(previews.map(p => p.returnTiming.burnEndsAt), [548, 548]);
  assert.notEqual(previews[0].returnTiming.forecastRegainAt, previews[1].returnTiming.forecastRegainAt);
  assert.equal(previews[0].objectiveCost.objectives[0].slackBeforeSeconds, 309.75);
  assert.ok(previews[0].objectiveCost.objectives[0].slackAfterSeconds < 309.75);
  assert.equal(policy.card.returnPreviews[0].returnTiming.forceReturnAt, 660);
  assert.deepEqual(f.w, before);
});
test("G15 return pause/contest/deadline limits admit an earlier physical return and reject coupling reset", async () => {
  const f = beta540(), Safety = require("../captain-safety.js");
  // Test return budgets with measurable threat relief, not the historical least-bad heading.
  f.offer.burn.heading += Math.PI;
  const flight = { heading: f.offer.burn.heading, duration: 8, power: 1 };
  const loose = Safety.withdrawalPlan(f.packet, flight, { quietSeconds: 35, maxAwaySeconds: 120 });
  const cap = loose.objectiveCost.awaySeconds - 1, returnBy = loose.objectiveCost.returnETA - 1;
  const limits = { maxPauseSeconds: cap, maxContestExposureSeconds: cap, maxObjectiveDelaySeconds: cap,
    maxCouplingLossSeconds: 0, returnBy };
  const tight = Safety.withdrawalPlan(f.packet, flight, { quietSeconds: 35, maxAwaySeconds: 120, ...limits });
  assert.ok(tight.returnCheckAt < loose.returnCheckAt);
  assert.ok(tight.objectiveCost.returnETA <= returnBy);
  assert.ok(tight.objectiveCost.awaySeconds <= cap);
  assert.ok(tight.objectiveCost.objectives[0].contestAttendanceLostSecondsUpperBound <= cap);
  const program = objectiveRetreat(f, limits);
  Object.assign(f.capture.captureState.extraction, { excavation: 3600, coupling: 100 });
  const before = S.clone(f.ship.flight), policy = C.policyView(f.w, S, f.ship, program, { captain: program }, true);
  assert.equal(policy.reflexes[0].departurePreview.admission.status, "blocked");
  assert.equal(policy.reflexes[0].departurePreview.admission.field, "return.maxCouplingLossSeconds");
  C.assign(f.ship, program);
  for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = 1;
  await C.review(f.w, S, Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 }));
  assert.deepEqual(f.ship.flight, before);
  const blocked = f.ship.captainReview.responses["objective-retreat"].lastSkip;
  assert.equal(blocked.field, "return.maxCouplingLossSeconds");
  assert.equal(blocked.actual, 100);
  assert.ok(f.ship.captain.trace.entries.some(row => row.reason.includes("return-budget")));
  assert.ok(S.observe(f.w, "a").events.some(e => e.type === "captain-attention" && e.error === "CAPTAIN_EVASION_BUDGET"));
  assert.ok(!S.observe(f.w, "b").events.some(e => e.type === "captain-attention" && e.shipId === f.ship.id));
});
test("G15 budgeted return overrides quiet/empty-shield gates, records before apply and exposes CURRENT deadlines", async () => {
  const f = beta540(), Safety = require("../captain-safety.js");
  f.offer.burn.heading += Math.PI;
  const loose = Safety.withdrawalPlan(f.packet, { heading: f.offer.burn.heading, duration: 8, power: 1 },
    { quietSeconds: 35, maxAwaySeconds: 120 });
  const program = objectiveRetreat(f, { maxPauseSeconds: loose.objectiveCost.awaySeconds - 1,
    returnBy: loose.objectiveCost.returnETA - 1 });
  program.responses[0].when = "incoming-beams";
  delete program.responses[0].shieldBelow; delete program.responses[0].shieldBasis;
  program.responses[0].rearm = { cooldownSeconds: 1 };
  C.assign(f.ship, program);
  for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = 1;
  S.record(f.w, "combat-light-received", { side: f.ship.side, shipId: f.ship.id, time: f.w.time, incidenceBearing: .4, energy: .1 });
  const initial = S.clone(f.w), records = [];
  const runtime = Object.assign(C.createRuntime({ strategy: C.algorithms, record: async entries => {
    assert.equal(f.ship.flight.mode, records.length ? "burn" : "orbit", "departure and return records precede actuation");
    records.push(...S.clone(entries));
  } }), { turn: 0 });
  const prepared = await C.review(f.w, S, runtime, undefined, { deferApply: true });
  assert.equal(f.ship.flight.mode, "orbit");
  C.applyReview(f.w, S, prepared);
  assert.equal(f.ship.flight.mode, "burn");
  const saved = flightResponse(f.ship, "withdrawal"), forceAt = saved.expiry.at;
  assert.ok(forceAt < saved.startedAt + 120);
  const policy = C.policyView(f.w, S, f.ship, program, {}, false);
  assert.equal(policy.control.recovery.escapeReturn.timing.forceReturnAt, forceAt);
  assert.ok(Math.abs(policy.control.clocks.responses[0].objectiveReturnBy - program.responses[0].escape.return.returnBy) < .001);
  const current = Play.inspect(Play.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "current" });
  assert.match(JSON.stringify(current), /objective deadline@|objectiveReturnBy/);
  assert.equal(current.data[0][4].preview.rows[0].reason, "saved-return-provenance-unavailable",
    "Projected clocks cannot be promoted into a fresh full-flight return proof.");
  const advance = (world, until) => {
    while (world.time < until - 1e-8) {
      const dt = Math.min(.5, until - world.time);
      S.moveShips(world, dt); S.afterStep(world, dt);
    }
  };
  advance(f.w, forceAt);
  for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = 0;
  S.record(f.w, "combat-light-received", { side: f.ship.side, shipId: f.ship.id, time: f.w.time, incidenceBearing: .4, energy: .1 });
  await C.review(f.w, S, runtime);
  assert.notEqual(f.ship.flight.mode, "burn", "objective return does not wait for quiet35s or90% shield: " +
    JSON.stringify(flightResponse(f.ship, "withdrawal")?.report || f.ship.captain.lastDecision));
  const returned = f.w.captainLog.findLast(e => e.escapeReturn?.returned);
  assert.equal(returned.escapeReturn.returned.reason, "objective-budget");
  assert.equal(returned.escapeReturn.returned.timing.forceReturnAt, forceAt);
  const replay = S.clone(initial), replayRuntime = Object.assign(C.createRuntime({ strategy: C.algorithms,
    entries: records, replay: true }), { turn: 0 });
  await C.review(replay, S, replayRuntime);
  advance(replay, forceAt);
  for (const m of replay.ships.find(s => s.id === f.ship.id).inventory.filter(m => m.type === "shield")) m.shieldCharge = 0;
  S.record(replay, "combat-light-received", { side: f.ship.side, shipId: f.ship.id, time: replay.time, incidenceBearing: .4, energy: .1 });
  await C.review(replay, S, replayRuntime);
  assert.deepEqual(S.clone(replay), S.clone(f.w), "budgeted return replays complete persisted physical state, orders and private traces without a provider");
});
test("G15 sustained retreats spend the original excursion budget and never renew its forced-return clock", async () => {
  const f = beta540(), program = objectiveRetreat(f, { maxPauseSeconds: 600, maxObjectiveDelaySeconds: 600 });
  program.responses[0].when = "incoming-beams";
  delete program.responses[0].shieldBelow; delete program.responses[0].shieldBasis;
  program.responses[0].escape.sustainSeconds = 60;
  C.assign(f.ship, program);
  const runtime = Object.assign(C.createRuntime({ strategy: C.algorithms, record: async () => {} }), { turn: 0 });
  S.record(f.w, "combat-light-received", { side: f.ship.side, shipId: f.ship.id, time: f.w.time, incidenceBearing: .4, energy: .1 });
  await C.review(f.w, S, runtime);
  const startedAt = flightResponse(f.ship, "withdrawal").startedAt;
  const forceAt = flightResponse(f.ship, "withdrawal").expiry.at;
  for (let i = 0; i < 24; i++) { S.moveShips(f.w, .5); S.afterStep(f.w, .5); }
  S.record(f.w, "combat-light-received", { side: f.ship.side, shipId: f.ship.id, time: f.w.time, incidenceBearing: .4, energy: .1 });
  await C.review(f.w, S, runtime);
  const pending = flightResponse(f.ship, "withdrawal");
  assert.equal(f.ship.flight.startedAt, f.w.time, "continued received fire actually renews the completed burn");
  assert.equal(pending.startedAt, startedAt);
  assert.ok(pending.expiry.at <= forceAt);
  assert.equal(pending.objectiveCost.awaySeconds, pending.forecastRegainAt - startedAt);
  assert.equal(Orders.savedReturn(f.ship).flight.mode, "orbit", "renewal forecasts the original objective return, not the intervening burn");
});
test("G15 return authoring cannot silently raise a configured timeout or accept nonfinite objective limits", () => {
  const f = beta540();
  assert.throws(() => Orders.compile({ preset: "evade-and-shield",
    params: { allowFlightChange: true, clearSeconds: 35, return: { maxAwaySeconds: 30 } } }, f.ship), /maxAwaySeconds must be at least quietSeconds/);
  for (const limit of [{ maxPauseSeconds: Infinity }, { returnBy: -1 }, { maxCouplingLossSeconds: 3601 }])
    assert.throws(() => C.validateProgram(objectiveRetreat(f, limit)), /return accepts/);
  Commands.validate({ ships: [f.ship.id], snapshotId: "current-planning-snapshot", responses: objectiveRetreat(f, {
    maxPauseSeconds: 60, maxCouplingLossSeconds: 0, maxContestExposureSeconds: 60,
    maxObjectiveDelaySeconds: 60, returnBy: 600 }).responses }, Commands.setCaptainOrders);
});
test("G10 early escape is a costed body-clear draft; it does not install or promise survival", () => {
  const f = beta540(), before = S.clone(f.w);
  assert.equal(f.offer.status, "ready-to-draft");
  assert.equal(f.offer.automaticInstallation, false);
  assert.deepEqual(f.w, before);
  assert.equal(f.offer.forecast.status, "public-body-clear");
  assert.equal(f.offer.objectiveSlackSeconds, 309.75);
  assert.equal(f.offer.objectiveCost.objectives[0].couplingLostSeconds, 0);
  assert.ok(f.offer.objectiveCost.objectives[0].slackAfterSeconds > 0);
  assert.ok(f.offer.objectiveCost.returnETA >= 570);
  assert.match(f.offer.evidenceGate, /No required band.*cannot establish payload identity/);
  const view = Play.commander(S.observe(f.w, "a")), inspected = Play.inspect(view, { kind: "officers", id: f.ship.id, facet: "escape" });
  Commands.validate(inspected.data.install.arguments, Commands.setCaptainOrders);
  assert.ok(Buffer.byteLength(JSON.stringify(inspected)) < 16384);
  const local = Play.inspect(Play.captain(f.packet), { kind: "officers", id: f.ship.id, facet: "escape" });
  assert.equal(local.data.install, null);
  assert.equal(local.data.status, "commander-review-required");
});
test("bounded escape records before actuation and replays without a provider", async () => {
  const f = beta540(), program = Orders.compile({ responses: [f.offer.response], authority: f.offer.authority }, f.ship);
  C.assign(f.ship, program);
  const initial = S.clone(f.w), records = [];
  const runtime = Object.assign(C.createRuntime({ strategy: C.algorithms, record: async entries => {
    assert.equal(f.ship.flight.mode, "orbit");
    records.push(...S.clone(entries));
  } }), { turn: 0 });
  const prepared = await C.review(f.w, S, runtime, undefined, { deferApply: true });
  assert.equal(f.ship.flight.mode, "orbit");
  assert.ok(records.some(r => r.shipId === f.ship.id && r.decision.kind === "select"));
  C.applyReview(f.w, S, prepared);
  assert.equal(f.ship.flight.mode, "burn");
  assert.equal(f.ship.flight.heading, f.offer.burn.heading);
  assert.equal(f.capture.captureState.extraction.excavation, 3399.75);
  const replay = Object.assign(C.createRuntime({ strategy: C.algorithms, entries: records, replay: true }), { turn: 0 });
  await C.review(initial, S, replay);
  assert.deepEqual(S.clone(initial), S.clone(f.w));
});
test("evasion authority rejects widening, arbitrary routes and coupling cost before actuation", async () => {
  const f = beta540(), authority = f.offer.authority, narrow = S.clone(authority);
  narrow.evasion.maxPower = .5;
  assert.equal(Orders.subset(narrow, authority), true);
  assert.equal(Orders.subset(authority, narrow), false);
  const { evasion, ...unbounded } = authority;
  assert.equal(Orders.subset(unbounded, authority), false);
  assert.deepEqual(Orders.intersect(authority, narrow).evasion, narrow.evasion);
  assert.throws(() => C.authorize({ kind: "propose", orders: { flight: { mode: "burn", heading: 0, power: 1, duration: 8 } } },
    { ...f.packet, standingOrders: { authority } }), error => error.code === "CAPTAIN_EVASION_AUTHORITY");
  for (const navigation of [{ change: { flight: { mode: "burn", heading: 0, power: 1, duration: 8 } } },
    { action: { verb: "evade", from: "nearestContact", seconds: 8 } }])
    assert.throws(() => C.validateProgram(Orders.compile({ orders: "Retain the objective; use the budgeted prepared escape.",
      responses: [f.offer.response], authority,
      options: [{ id: "unbudgeted", label: "Unbudgeted navigation", chooseWhen: "Threat closes", ...navigation }] }, f.ship)),
    error => error.code === "CAPTAIN_PROGRAM" && error.field === "watch.options[0]");
  const program = Orders.compile({ responses: [f.offer.response], authority }, f.ship);
  C.assign(f.ship, program);
  f.capture.captureState.extraction.excavation = 3600;
  f.capture.captureState.extraction.coupling = 100;
  const rejected = C.payloadEscapePreview(C.observation(f.w, S, f.ship));
  const before = S.clone(f.ship.flight), runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 });
  await C.review(f.w, S, runtime);
  assert.deepEqual(f.ship.flight, before);
  assert.ok(f.ship.captain.trace.entries.some(e => e.reason?.includes("evasion-budget")));
  assert.equal(f.w.events.filter(e => e.type === "captain-attention" && e.error === "CAPTAIN_EVASION_BUDGET").length, 1);
  f.w.time += 5;
  await C.review(f.w, S, runtime);
  assert.equal(f.w.events.filter(e => e.type === "captain-attention" && e.error === "CAPTAIN_EVASION_BUDGET").length, 1);
  assert.equal(rejected.status, "blocked");
  assert.equal(rejected.field, "authority.evasion.maxCouplingLossSeconds");
  assert.equal(rejected.actual, 100);
});
test("G26 quiet payload delegation prevalidates the same return budget before its predicate can fire", () => {
  const f = beta540();
  replaceDeliveredContacts(f.w, "a", []);
  f.ship.inventory = f.ship.inventory.filter(m => m.type !== "capture");
  f.ship.flight = { mode: "station", bodyId: "planet-4-moon-1", offset: { x: 450, y: 450 },
    positionTolerance: 5, velocityTolerance: .5, startedAt: 0 };
  delete f.ship.flightProgress;
  const authority = S.clone(f.offer.authority);
  authority.flightModes = ["coast", "burn", "station", "orbit"];
  authority.systems = authority.systems.filter(type => type !== "capture");
  authority.evasion.maxAwaySeconds = 30;
  const program = Orders.compile({ responses: [f.offer.response], authority }, f.ship);
  const command = { groups: [{ shipIds: [f.ship.id], captain: program }] };
  const unassessed = S.validateCommands(f.w, "a", command, { assess: false }).captainPolicy.find(p => p.shipId === f.ship.id).reflexes[0];
  assert.equal(unassessed.escape.status, "rechecked-at-trigger");
  assert.equal(unassessed.departurePreview, undefined);
  const result = S.validateCommands(f.w, "a", command);
  const policy = result.captainPolicy.find(p => p.shipId === f.ship.id), response = policy.reflexes[0];
  assert.equal(response.escape.status, "gate-not-met");
  assert.ok(response.departurePreview, "A quiet gate must not hide the install-time physical branch.");
  assert.match(response.departurePreview.basis, /illustrative/);
  const warning = result.warnings.find(w => w.code === "CAPTAIN_RETURN_NOT_ESTABLISHED");
  assert.ok(warning, JSON.stringify(response.departurePreview));
  assert.equal(warning.blocking, false);
  assert.equal(warning.mustSee, true);
  assert.equal(warning.field, "authority.evasion.maxAwaySeconds");
  assert.equal(warning.limit, 30);
  assert.equal(warning.inspect.facet, "captain-timeline");
  assert.match(warning.message, /independent system writes/);
  const generic = C.policyView(f.w, S, f.ship, objectiveRetreat(f), null, true);
  assert.ok(generic.reflexes[0].departurePreview, "A quiet authored escape also rehearses its return.");
  assert.notEqual(generic.reflexes[0].departurePreview.return.reason, "withdrawal-endpoint-unavailable",
    "An explicit bounded burn has a physical endpoint without a delivered threat.");
});
test("G26 one timeline distinguishes rejected flight from applied lasers and retains own-field owners and evidence", async () => {
  const f = beta540(), authority = S.clone(f.offer.authority), response = S.clone(f.offer.response);
  authority.systems = ["laser", "shield"];
  response.payloadDefense.laser = true;
  C.assign(f.ship, Orders.compile({ responses: [response], authority }, f.ship));
  f.capture.captureState.extraction.excavation = 3600;
  f.capture.captureState.extraction.coupling = 100;
  const beforeFlight = S.clone(f.ship.flight), runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 });
  await C.review(f.w, S, runtime);
  assert.deepEqual(f.ship.flight, beforeFlight);
  const applied = f.ship.captain.trace.entries.findLast(e => e.status === "applied");
  assert.ok(applied.changes.some(c => c.field === "systems.laser.mode"));
  assert.equal(applied.rejectedWrites[0].field, "flight");
  assert.equal(applied.rejectedWrites[0].code, "CAPTAIN_EVASION_BUDGET");
  const observation = S.observe(f.w, "a"), event = f.w.events.findLast(e => e.activity?.trigger?.rejectedWrites);
  assert.ok(event);
  observation.turnReport = { captainActivity: { [f.ship.id]: { entries: [{ at: f.w.time, status: event.status, ...event.activity }], omitted: 0 } } };
  const view = Play.commander(observation), before = JSON.stringify(view);
  let page = Play.inspect(view, { kind: "ship", id: f.ship.id, facet: "captain-timeline" }), rows = [...page.data];
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
  const summary = page.data[0];
  assert.ok(summary.last.applied.fields.includes("systems.laser.mode"));
  assert.equal(summary.last.applied.writes.find(w => w.field === "systems.laser.mode")?.value, f.ship.systems.laser.mode,
    JSON.stringify(summary));
  assert.equal(summary.last.rejected.writes[0].field, "flight");
  while (page.next) { page = Play.inspect(view, page.next); rows.push(...page.data); }
  assert.ok(rows.some(r => r.record === "transition" && r.evidence && r.rejectedWrites?.[0]?.field === "flight"));
  assert.ok(rows.some(r => r.record === "module-table" && r.type === "laser" &&
    /reflex|preset/.test(typeof r.writer === "string" ? r.writer : r.writer.mode) && r.effective.mode === f.ship.systems.laser.mode));
  assert.ok(rows.some(r => r.record === "module-table" && r.type === "drive" &&
    r.conditional?.some(c => c.resumes)), "Payload-defence evasion names its restoration flight too.");
  const brief = Play.situation(view).notices.captainActivity;
  assert.match(brief.rows[0].rejected[0], /flight rejected CAPTAIN_EVASION_BUDGET.*applied systems:laser/);
  assert.equal(brief.rows[0].inspect.facet, "captain-timeline");
  assert.equal(JSON.stringify(view), before);
  assert.throws(() => Play.inspect(view, { kind: "ship", id: "not-an-own-hull", facet: "captain-timeline" }));
  const large = S.clone(observation), hull = large.own.find(s => s.id === f.ship.id);
  hull.inventory = Array.from({ length: 300 }, (_, i) => ({ id: `${hull.id}:drive-${i + 1}`, type: "drive", hp: 10 }));
  hull.layer = 2; hull.flight = { mode: "coast", startedAt: large.time };
  hull.captain = { program: Orders.compile({ mode: "hold" }, hull), revision: 0 };
  const largeView = Play.commander(large), retained = [];
  page = Play.inspect(largeView, { kind: "ship", id: hull.id, facet: "captain-timeline" });
  do {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096, "Large owner groups remain losslessly pageable.");
    retained.push(...page.data.filter(r => r.record === "module-table").map(r => r.moduleId));
    page = page.next && Play.inspect(largeView, page.next);
  } while (page);
  assert.deepEqual(retained, hull.inventory.map(m => m.id));
});
test("module-owned objective cost retains the worst coupling loss and remaining work at a shared site", () => {
  const f = beta540(), other = S.clone(f.capture);
  Object.assign(f.capture.captureState.extraction, { active: false, excavation: 3600, coupling: 100 });
  other.id = "extra-capture";
  Object.assign(other.captureState.extraction, { active: true, excavation: 3600, coupling: 0 });
  f.ship.inventory.push(other);
  f.ship.extraction = { ...other.captureState.extraction, coupling: 290 };
  const work = Orders.objectiveWork(f.ship, 540);
  assert.equal(work.length, 1);
  assert.equal(work[0].coupling, 100);
  assert.equal(work[0].remainingWorkSeconds, 300);
  const cost = require("../captain-safety.js").evasionObjectiveCost({ own: f.ship, time: 540, public: { timeLimit: 1350 } },
    { return: { regainedAt: 570 } });
  assert.equal(cost.objectives[0].couplingLostSeconds, 100);
  assert.equal(cost.objectives[0].conditionalCompletionAt, 840);
  assert.equal(cost.objectives[0].objectiveDelaySecondsUpperBound, 130);
  other.hp = 0;
  f.ship.captainClocks = { at: 540, capture: [
    { ...f.ship.extraction, moduleId: null }, { ...f.ship.extraction, moduleId: other.id }] };
  assert.equal(Orders.objectiveWork(f.ship, 540)[0].coupling, 100, "cached aggregate and dead-module clocks cannot replace live hardware work");
});
function fixture(count = 1) {
  const w = S.create(1573, 12, { rulesVersion: 21, budget: 300 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, count);
    for (const s of plan.ships) s.modules = { drive: 7, sensor: 2, capture: 1, shield: 1, laser: 1 };
    S.deploy(w, side, plan);
  }
  const body = w.bodies.find(b => b.id === "planet-4-moon-1"), ships = w.ships.filter(s => s.side === "b");
  const calls = { watch: 0, captain: 0 }, packets = [];
  let choice = "continue";
  const strategy = O.officers({ decision: { id: "safety-watch", version: "1",
    prepare({ states, questions }) { packets.push({ state: states.next().value.state, questions }); return states.next().value; },
    async choose({ questions }) {
      calls.watch++;
      return { action: { choice: Object.hasOwn(questions.action.options, choice) ? choice : "continue" } };
    } },
    conversation: { id: "safety-captain", version: "1", async run({ tools }) {
      calls.captain++; await tools.submit_decision.call({ reason: "Retain the mission." });
    } } });
  const runtime = Object.assign(C.createRuntime({ strategy }), { turn: 0 });
  const pose = (s, altitude = 80, hold = false) => {
    const p = S.bodyPose(w.bodies, body.id, w.time), r = body.radius + altitude;
    Object.assign(s, { layer: 0, x: p.x + r, y: p.y, vx: p.vx,
      vy: p.vy + (hold ? 0 : Math.sqrt(body.mu / r)), flight: { mode: "orbit", bodyId: body.id, altitude,
        ...(hold ? { hold: "station", arrivalAngle: 0 } : {}), startedAt: w.time } });
    C.assign(s, Orders.compile({ orders: "Hold and defend the site; keep capture working; fire at enemies in range.",
      preset: "hold-and-defend", params: { bodyId: body.id }, options: [{ id: "quiet", label: "Passive sensing",
        chooseWhen: "Retain the mission without active sensing.", change: { systems: { sensor: { active: false } } } }] }, s));
    s.captain.compilation = { status: "compiled" }; s.captain.lastWakeAt = 0;
  };
  for (const s of ships) pose(s);
  const kernel = { guidance: (s, at) => S.gatewayForce(s, w.bodies, at),
    integrate: (s, at, dt, force) => S.integrate(w.bodies, s, at, dt, force, S.mass(s)),
    transition: (s, from, at) => S.transitionShip(s, from, at, w.bodies) };
  async function fly(seconds, { refresh = false } = {}) {
    let hit = null;
    const end = w.time + seconds;
    while (w.time < end - 1e-8) {
      if (refresh) for (const s of ships) {
        w.intel.b.contacts = w.intel.b.contacts.filter(c => c.ownerId !== s.id);
        replaceDeliveredContacts(w, "b", [...w.intel.b.contacts, ...(typeof refresh === "function" ? refresh(s, w.time) : [{ id: "distant", ownerId: s.id, kind: "track", layer: 0,
          x: s.x + 5190, y: s.y, vx: s.vx, vy: s.vy, epoch: w.time,
          positionSigma: 20, velocitySigma: .1 }])]);
      }
      await C.review(w, S, runtime);
      const dt = Math.min(.5, end - w.time);
      for (const s of ships) {
        const from = { ...s }, force = kernel.guidance(s, w.time);
        Object.assign(s, kernel.integrate(s, w.time, dt, force));
        for (const b of w.bodies) if (Combat.sweptCircle(from, s,
          S.bodyPose(w.bodies, b.id, w.time), S.bodyPose(w.bodies, b.id, w.time + dt), b.radius + s.radius) !== null)
          hit ||= { shipId: s.id, bodyId: b.id, time: w.time };
        kernel.transition(s, from, w.time + dt);
      }
      w.time += dt;
      if (hit) break;
    }
    return hit;
  }
  return { w, ships, body, calls, packets, runtime, fly, pose, choose(value) { choice = value; } };
}
test("G19: distant enemy cannot turn four capture-band orbits into a moon impact; watch refreshes coalesce", async t => {
  const f = fixture(4); f.choose("evade");
  const hit = await f.fly(17.5, { refresh: true });
  t.diagnostic(JSON.stringify({ watchCalls: f.calls.watch, captainCalls: f.calls.captain, hit }));
  assert.equal(hit, null);
  assert.ok(f.ships.every(s => s.flight.mode === "orbit"));
  assert.ok(f.calls.watch <= 8, `MD-1 calls ${f.calls.watch}; expected at most two reviews per hull`);
  assert.equal(f.w.events.some(e => e.activity?.source === "surface-safety-reflex"), false);
});
// G20: far receiver-local contacts whose IDs churn, estimates jitter, confidence flips across .7
// and count changes, refreshed at the 0.5 s review cadence. None enters a threat band.
function churningContacts(ship, time) {
  const tick = Math.round(time * 2), jitter = k => Math.sin(tick * 1.7 + k) * 40;
  const rows = [
    { id: `far-${Math.floor(time / 5)}`, x: 4500 + jitter(1), y: jitter(2) },
    { id: "far-steady", x: -7000 + jitter(3), y: 900 + jitter(4), vx: jitter(5) / 400 },
    ...(tick % 6 < 3 ? [{ id: `blink-${tick % 4}`, x: 3200 + jitter(6), y: -2600 }] : []),
    ...(tick % 10 === 0 && time >= 5 ? [{ id: `far-${Math.floor(time / 5) - 1}`, x: 4520, y: 0 }] : []),
  ].map(c => ({ ownerId: ship.id, kind: "track", layer: 0, vy: 0, vx: 0, positionSigma: 20 + Math.abs(jitter(7)),
    velocitySigma: .1, epoch: time - (tick % 3) * .25, ...c, x: ship.x + c.x, y: ship.y + c.y,
    ...{ vx: ship.vx + (c.vx || 0), vy: ship.vy } }));
  rows.push({ id: "bearing-far", ownerId: ship.id, kind: "bearing", layer: 0, bearing: .4 + jitter(8) / 400,
    bearingSigma: .01, epoch: time });
  return rows;
}
test("G20: unchanged far contacts at 0.5 s cadence do not re-ask Decision1 every review", async t => {
  const f = fixture(1);
  assert.equal(await f.fly(60, { refresh: churningContacts }), null);
  t.diagnostic(JSON.stringify({ watchCalls: f.calls.watch, captainCalls: f.calls.captain }));
  assert.ok(f.calls.watch <= 2, `MD-1 calls ${f.calls.watch} in 60 s for unchanged far contacts`);
});
test("G20: a enemy entering a threat band asks once, then reviews slowly only while it stays live", async t => {
  const f = fixture(1);
  const near = (ship, time) => [...churningContacts(ship, time), ...(time >= 20 && time < 45 ? [{ id: `near-${Math.floor(time / 4)}`,
    ownerId: ship.id, kind: "track", layer: 0, x: ship.x + 1500 + Math.sin(time * 3) * 30, y: ship.y, vx: ship.vx, vy: ship.vy,
    epoch: time, positionSigma: 15, velocitySigma: .1 }] : [])];
  assert.equal(await f.fly(90, { refresh: near }), null);
  const times = f.packets.map(p => p.state?.time ?? null);
  t.diagnostic(JSON.stringify({ watchCalls: f.calls.watch, times }));
  // t=0 orders, entry at t=20, cadence (reviewSeconds 15) while the band stays occupied, exit at t=45, then quiet.
  assert.deepEqual(times, [0, 20, 35, 45]);
});
test("G20: a shield-below crossing runs its reflex first, then the officer tier, without reviving cadence churn", async t => {
  const f = fixture(1), ship = f.ships[0], shields = ship.inventory.filter(m => m.type === "shield");
  for (const m of shields) m.shieldCharge = S.SENSOR.shieldCapacity;
  await f.fly(30, { refresh: churningContacts });
  assert.equal(f.calls.watch, 1, "only the initial orders review before the crossing");
  for (const m of shields) m.shieldCharge = .2 * S.SENSOR.shieldCapacity;
  await f.fly(30, { refresh: churningContacts });
  const decisions = f.w.captainLog.filter(e => e.shipId === ship.id && e.time >= 30).map(e => ({ time: e.time,
    kind: e.decision.kind, action: e.decision.actionId, routing: e.routing?.reason }));
  t.diagnostic(JSON.stringify({ watchCalls: f.calls.watch, captainCalls: f.calls.captain, decisions }));
  assert.equal(decisions[0].time, 30);
  assert.equal(decisions[0].action, "shield-protect", "the prepared reflex fires at the crossing epoch");
  assert.equal(decisions[1].time, 30.5, "the officer tier sees the met shield wake on the next review");
  assert.equal(ship.captainReview.triggers.met.includes("wake:shield-reserve"), true);
  // The shield wake stays live, so Decision1 reviews at its slow cadence rather than every 0.5 s.
  assert.ok(f.calls.watch <= 4, `MD-1 calls ${f.calls.watch}`);
});
test("evade and incoming-beam choices replace an inward moon course with a forecast-clear burn and braking hold", () => {
  const f = fixture(), ship = f.ships[0], packet = C.observation(f.w, S, ship);
  packet.contacts = [{ id: "enemy", kind: "track", layer: 0, x: ship.x + 1000, y: ship.y,
    vx: ship.vx, vy: ship.vy, epoch: 0 }];
  packet.own.incomingBeams = { groups: [{ bearing: 0, lastAt: 0 }] };
  const program = Orders.compile({ orders: "Evade only if the resulting trajectory is safe.", options: [
    { id: "away", label: "Away", chooseWhen: "Threat", action: { verb: "evade", from: "nearestContact" } },
    { id: "beam", label: "Beam", chooseWhen: "Light", action: { verb: "evade", from: "bearing:incoming" } },
  ] }, ship);
  const bound = Orders.bindActions(program, packet, () => {});
  assert.equal(bound.actions.length, 2);
  for (const action of bound.actions) {
    const flight = action.decision.orders.flight;
    assert.equal(flight.mode, "sequence");
    assert.notEqual(flight.legs[0].heading, Math.PI);
    assert.equal(flight.legs[1].mode, "station");
    assert.doesNotThrow(() => require("../captain-safety.js").check(packet, { flight }));
  }
});
test("failed evasion resume installs a public-body-clear continuing hold and exposes recovery to commander and captain", async () => {
  const f = fixture(), ship = f.ships[0];
  C.assign(ship, Orders.compile({ preset: "evade-on-fire", params: { duration: 1, allowFlightChange: true } }, ship));
  f.runtime.strategy = C.algorithms;
  S.record(f.w, "combat-light-received", { time: 0, side: ship.side, shipId: ship.id, incidenceBearing: 0, energy: .1 });
  await C.review(f.w, S, f.runtime);
  assert.ok(flightResponse(ship, "evasion"));
  ship.flightLayers.order.base.value = { flight: { mode: "burn", heading: Math.PI, power: 1, duration: 60, startedAt: 1 } };
  f.w.time = 1;
  await C.review(f.w, S, f.runtime);
  assert.equal(ship.flight.mode, "station");
  assert.equal(ship.captain.flightRecovery.status, "holding");
  assert.match(ship.captain.flightRecovery.reason, /Resume blocked/);
  assert.equal(flightResponse(ship, "evasion"), undefined);
  const packet = C.observation(f.w, S, ship);
  assert.equal(packet.own.flightRecovery.forecast, "public-body-clear");
  const { startedAt, ...hold } = ship.flight;
  assert.doesNotThrow(() => require("../captain-safety.js").check(packet, { flight: hold }, { minHorizon: 600 }));
  const view = Play.commander(S.observe(f.w, ship.side));
  assert.equal(Play.inspect(view, { kind: "flight", id: ship.id }).data.recovery.status, "holding");
  assert.equal(Play.decisionSituation(view).notices.flightRecovery.total, 1);
  const before = S.clone(ship.systems);
  S.applyCommands(f.w, ship.side, { groups: [{ shipIds: [ship.id], systems: { laser: { enabled: false } } }] }, { assess: false });
  assert.equal(S.observe(f.w, ship.side).own.find(s => s.id === ship.id).captain.flightRecovery.status, "holding");
  assert.deepEqual(ship.systems.shield, before.shield);
  S.applyCommands(f.w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] }, { assess: false });
  assert.equal(S.observe(f.w, ship.side).own.find(s => s.id === ship.id).captain.flightRecovery, undefined);
});
test("G22 unsafe protection re-review below the radial recovery threshold retains an escape after drive loss", async () => {
  const f = fixture(), ship = f.ships[0], Safety = require("../captain-safety.js");
  const pose = S.bodyPose(f.w.bodies, f.body.id, f.w.time), acceleration = S.acceleration(ship);
  C.assign(ship, C.standingOrders());
  f.runtime.strategy = C.algorithms;
  await C.review(f.w, S, f.runtime);
  const saved = { mode: "coast", startedAt: f.w.time - 60 };
  Object.assign(ship, { vx: pose.vx, vy: pose.vy, flight: saved, flightProgress: undefined });
  const owner = { ownerKind: "flight-response", ownerId: "surface-safety", ownerShipId: ship.id };
  S.commitMissionFlight(ship, S.planMissionFlight(ship, { remove: owner, add: { ...owner, purpose: "surface",
    bodyId: f.body.id, acceleration, nextReviewAt: f.w.time, expiry: { kind: "surface-clearance" } } },
    { flight: { mode: "burn", heading: Math.PI, power: 1, duration: 60, startedAt: f.w.time } }), f.w);
  ship.inventory.find(m => m.type === "drive" && m.hp > 0).hp = 0;
  const radial = ((ship.x - pose.x) * (ship.vx - pose.vx) + (ship.y - pose.y) * (ship.vy - pose.vy)) /
    Math.hypot(ship.x - pose.x, ship.y - pose.y);
  assert.ok(radial < .05);
  assert.notEqual(S.acceleration(ship), acceleration, "Drive loss forces re-review rather than the same-threat running-flight skip.");
  assert.ok(f.w.time < ship.flight.startedAt + ship.flight.duration - .5);
  const packet = C.observation(f.w, S, ship);
  assert.notEqual(Safety.surfaceForecast(packet, { own: { ...ship, flight: saved }, horizon: 600,
    requiredKm: 2, bodyId: f.body.id }).status, "clear");
  assert.notEqual(Safety.surfaceForecast(packet, { own: ship, horizon: 600, requiredKm: 0 }).status, "clear");
  await C.review(f.w, S, f.runtime);
  assert.ok(f.runtime.entries.some(e => e.shipId === ship.id && e.decision.actionId === "surface-safety"));
  assert.equal(Safety.surfaceForecast(C.observation(f.w, S, ship),
    { own: ship, horizon: 600, requiredKm: 0 }).status, "clear");
});
test("G33 lateral recovery surface checks preserve elapsed standing burn clocks instead of restarting an unsafe burn", async () => {
  const f = fixture(), ship = f.ships[0];
  ship.flight = { mode: "burn", heading: Math.PI, power: 1, duration: 60, startedAt: -100 };
  delete ship.flightProgress;
  const prior = S.clone(ship.flight);
  C.assign(ship, Orders.compile({ preset: "evade-on-fire", params: { duration: 1, allowFlightChange: true } }, ship));
  f.runtime.strategy = C.algorithms;
  S.record(f.w, "combat-light-received", { time: 0, side: ship.side, shipId: ship.id, incidenceBearing: 0, energy: .1 });
  await C.review(f.w, S, f.runtime);
  assert.equal(ship.flight.duration, 1);
  f.w.time = 1;
  await C.review(f.w, S, f.runtime);
  assert.deepEqual(ship.flight, prior);
  assert.equal(ship.captain.lastDecision.status, "decided");
});
test("concrete withdrawal and prepared/captain flight share the public surface gate", async () => {
  for (const prepared of [true, false]) {
    const f = fixture(), ship = f.ships[0], flight = { mode: "burn", heading: Math.PI, power: 1, duration: 60 };
    const program = Orders.compile({ orders: "Defend safely.", responses: prepared ? [{
      id: "bad", when: "orders", description: "Unsafe preselected flight", orders: { flight, systems: { sensor: { active: false } } },
    }] : [] }, ship);
    C.assign(ship, program);
    f.runtime.strategy = { id: "unsafe", version: "1", async decide(p) {
      return prepared ? C.algorithms.decide(p) : { kind: "propose", orders: { flight, systems: { sensor: { active: false } } } };
    } };
    await C.review(f.w, S, f.runtime);
    assert.equal(ship.flight.mode, "orbit");
    assert.equal(ship.systems.sensor.active, false, "still-feasible systems work survives flight withholding");
    assert.equal(ship.captain.lastDecision.partial?.omitted[0], "flight");
  }
  const f = fixture(), ship = f.ships[0], p = C.observation(f.w, S, ship);
  const program = Orders.compile({ orders: "Withdraw", points: [{ id: "far", name: "Far", layer: 0,
    x: ship.x - 1000, y: ship.y, vx: ship.vx, vy: ship.vy }], options: [
    { id: "withdraw", label: "Withdraw", chooseWhen: "Unsafe", action: { verb: "break-off", to: "point:far" } },
  ] }, ship);
  assert.equal(Orders.bindActions(program, p, () => {}).omitted[0]?.reason, "surface-collision");
});
test("body-clear near-margin route previews and validation predict the same mandatory terrain diversion as runtime", async () => {
  const f = fixture(), ship = f.ships[0], pose = S.bodyPose(f.w.bodies, f.body.id, 0);
  Object.assign(ship, { x: pose.x + f.body.radius + ship.radius + 30, y: pose.y,
    vx: pose.vx - 6, vy: pose.vy });
  const flight = { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: 1, duration: 30 },
    { mode: "orbit", bodyId: f.body.id, timeout: 600 }] };
  S.applyCommands(f.w, "b", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false });
  ship.extraction = { bodyId: f.body.id, active: true, complete: false, coupling: 240,
    requiredCoupling: 300, excavation: 3600, requiredExcavation: 3600 };
  const command = { groups: [{ shipIds: [ship.id], flight }] }, before = S.clone(f.w);
  const raw = S.preview(f.w, "b", command, { horizon: 60, surfaceClearance: true, mandatorySafety: false });
  assert.ok(!raw.paths[0].failure);
  assert.ok(raw.paths[0].surfaceClearance.km > 0 && raw.paths[0].surfaceClearance.km < 2);
  const forecast = S.preview(f.w, "b", command, { horizon: 60 }), path = forecast.paths.find(p => p.id === ship.id);
  assert.equal(path.mandatorySafety.status, "diversion-predicted");
  assert.equal(path.mandatorySafety.forecast.status, "margin");
  assert.equal(path.mandatorySafety.at, 0);
  assert.equal(path.mandatorySafety.objectiveCost.couplingLost, 240);
  assert.equal(path.mandatorySafety.objectiveCost.returnAt, null, "do not invent an objective ETA after diversion");
  assert.ok(forecast.warnings.some(w => w.code === "CAPTAIN_TERRAIN_DIVERSION"));
  const validation = S.validateCommands(f.w, "b", command);
  assert.ok(validation.warnings.some(w => w.code === "CAPTAIN_TERRAIN_DIVERSION"));
  assert.deepEqual(f.w, before, "forecast safety runs on a copy and spends no mission clocks or model budget");
  await C.review(f.w, S, f.runtime);
  const runtime = f.w.events.find(e => e.activity?.id === "surface-safety" && e.type === "captain-decision");
  assert.equal(runtime.time, path.mandatorySafety.at);
  assert.deepEqual(runtime.activity.trigger.forecast, path.mandatorySafety.forecast);
  const { startedAt, ...diverted } = ship.flight;
  assert.deepEqual(diverted, path.mandatorySafety.diversion, "runtime and forecast use the same escape search");
});
test("evasive forecasts use actual own-hardware seeds, or withhold when that provenance is absent", () => {
  const f = fixture(), ship = f.ships[0], Safety = require("../captain-safety.js");
  const flight = { mode: "evasive", duration: 60 }, seen = new Set();
  for (let serial = 1; serial <= 32 && seen.size < 2; serial++) {
    ship.inventory.forEach((m, i) => { m.serial = serial + i; });
    const packet = C.observation(f.w, S, ship);
    const incomplete = { ...packet, own: { ...packet.own, inventory: packet.own.inventory.map(
      (module, i) => i ? module : { ...module, serial: undefined }) } };
    assert.throws(() => Safety.check(incomplete, { flight }), e => e.bindingReason === "surface-forecast-unavailable");
    const path = S.preview(f.w, "b", { groups: [{ shipIds: [ship.id], flight }] }, { horizon: 60 }).paths.find(p => p.id === ship.id);
    if (path.failure) assert.throws(() => Safety.check(packet, { flight }), e => e.bindingReason === "surface-collision");
    else assert.doesNotThrow(() => Safety.check(packet, { flight }));
    seen.add(!!path.failure);
  }
  assert.equal(seen.size, 2, "different own jink seeds include both a safe path and a moon collision");
});
test("a detached child's inward flight cannot bypass the surface gate", () => {
  const f = fixture(), ship = f.ships[0], packet = C.observation(f.w, S, ship);
  const orders = { separations: [{ childId: "b-picket",
    moduleIds: [...ship.inventory.filter(m => m.type === "drive").slice(0, 2),
      ship.inventory.find(m => m.type === "sensor")].map(m => m.id),
    orders: { flight: { mode: "burn", heading: Math.PI, power: 1, duration: 60 } } }] };
  assert.throws(() => require("../captain-safety.js").check(packet, orders),
    e => e.bindingReason === "surface-collision" && e.issues[0].shipId === "b-picket");
});
test("a sequence arriving from another layer still checks its normal-space surface trajectory", () => {
  const f = fixture(), ship = f.ships[0];
  Object.assign(ship, { layer: 1, x: ship.x / 4, y: ship.y / 4 });
  const flight = { mode: "sequence", legs: [{ mode: "crash-translate", toLayer: 0, timeout: 60 },
    { mode: "burn", heading: Math.PI, power: 1, duration: 60 }] };
  assert.throws(() => require("../captain-safety.js").check(C.observation(f.w, S, ship), { flight }),
    e => e.code === "CAPTAIN_SURFACE_SAFETY");
});
test("rated-thrust surface reflex acts before the stopping envelope despite a capped captain", async () => {
  const f = fixture(), s = f.ships[0], p = S.bodyPose(f.w.bodies, f.body.id, 0);
  s.captain.wakeLedger = { routine: [0], urgent: [], suppressed: { routine: 0, urgent: 0 } };
  s.captain.wakePolicy = { windowSeconds: 60, limits: { routine: 1, urgent: 2 } };
  Object.assign(s, { vx: p.vx - 8, vy: p.vy, flight: { mode: "coast", startedAt: 0 } });
  f.choose("wake-captain");
  assert.equal(await f.fly(30), null);
  const reflex = f.w.events.find(e => e.activity?.source === "surface-safety-reflex");
  assert.ok(reflex, "commander receives a deterministic activity receipt");
  assert.equal(reflex.activity.officer, "core");
  assert.ok(reflex.time < 3, JSON.stringify(reflex));
  assert.ok(!f.runtime.entries.some(e => e.routing?.conversationInvoked && e.time < reflex.time),
    "collision safety does not wait for a model wake; reserved urgent wakes may review later");
  assert.ok(f.w.events.some(e => e.decision?.actionId === "surface-safety-release"));
});
test("surface reflex bypasses inert-captain elision and officer work admission", async () => {
  for (const budgeted of [false, true]) {
    const f = fixture(), ship = f.ships[0], pose = S.bodyPose(f.w.bodies, f.body.id, 0);
    C.assign(ship, C.standingOrders());
    f.runtime.strategy = budgeted ? { id: "never-admit", version: "1",
      workDemand(p) { assert.notEqual(p.own.id, ship.id, "A safety action consumes no model budget.");
        return { choiceRequests: false, conversations: false, toolCalls: false }; },
      async decide(p) { assert.notEqual(p.own.id, ship.id, "A surface reflex cannot depend on a provider.");
        return { kind: "continue" }; } } : C.algorithms;
    if (budgeted) f.runtime.workBudgetFor = async () => ({
      budget: { window: { id: "empty", startTime: 0, endTime: 60 },
        async admitBatch() { assert.fail("Safety cannot wait for officer admission."); } },
      perDecision: { choiceRequests: 1, conversations: 1, toolCalls: 1 },
    });
    test("authored response IDs cannot masquerade as internal surface-safety actions", async () => {
      for (const id of ["surface-safety", "surface-safety-release"]) {
        const f = fixture(), ship = f.ships[0]; f.runtime.strategy = C.algorithms;
        C.assign(ship, Orders.compile({ orders: "Burn outward.", responses: [{
          id, when: "orders", description: "Authored response", orders: { flight: { mode: "burn", heading: 0, power: 1, duration: 1 } },
        }] }, ship));
        await C.review(f.w, S, f.runtime);
        assert.equal(ship.flight.mode, "burn");
        assert.equal(flightResponse(ship, "surface"), undefined);
        assert.ok(f.w.events.some(e => e.activity?.source === "response:orders"));
        f.w.time = .5;
        await assert.doesNotReject(C.review(f.w, S, f.runtime));
      }
    });
    Object.assign(ship, { vx: pose.vx - 9.5, vy: pose.vy, flight: { mode: "coast", startedAt: 0 } });
    await C.review(f.w, S, f.runtime);
    assert.equal(ship.flight.mode, "burn", JSON.stringify({ budgeted, decision: ship.captain.lastDecision }));
    assert.equal(ship.flight.power, 1);
    assert.ok(f.w.events.some(e => e.activity?.source === "surface-safety-reflex"));
  }
});
test("delayed captain flight receives a fresh surface check at application, not its old wake pose", async () => {
  const f = fixture(), s = f.ships[0];
  C.assign(s, Orders.compile({ orders: "Keep the assigned orbit unless a forecast-clear burn helps.",
    authority: { flightModes: ["burn"], systems: [] } }, s));
  f.runtime.strategy = { id: "delayed-safety", version: "1", async decide(packet, context) {
    context.recordRouting({ conversationInvoked: true });
    context.recordCaptainTiming({ rounds: 1, applyAt: packet.time + 5, compile: false });
    return { kind: "propose", orders: { flight: { mode: "burn", heading: 0, power: 1, duration: 60 } } };
  } };
  await C.review(f.w, S, f.runtime);
  assert.ok(s.captain.pending);
  f.w.time = 5;
  const pose = S.bodyPose(f.w.bodies, f.body.id, 5);
  Object.assign(s, { x: pose.x - f.body.radius - 80, y: pose.y, vx: pose.vx, vy: pose.vy });
  await C.review(f.w, S, f.runtime);
  assert.equal(s.flight.mode, "orbit");
  assert.ok(f.w.events.some(e => e.type === "captain-result-dropped" && e.reason === "CAPTAIN_SURFACE_SAFETY"));
  const summary = JSON.stringify(Play.inspect(Play.commander(S.observe(f.w, s.side)),
    { kind: "officers", id: s.id, facet: "summary" }));
  assert.match(summary, /flight:burn/);
  assert.match(summary, /did not pass the current public-body safety forecast; nothing applied/);
  assert.match(summary, /Preview from current navigation/);
});
test("a range crossing and new received fire trigger reviews before the cadence timer", async () => {
  const f = fixture(), s = f.ships[0];
  s.layer = 1;
  replaceDeliveredContacts(f.w, "b", [{ id: "closing", ownerId: s.id, kind: "track", layer: 1,
    x: s.x + 2010, y: s.y, vx: s.vx - 20, vy: s.vy, epoch: 0 }]);
  await C.review(f.w, S, f.runtime); assert.equal(f.calls.watch, 1);
  f.w.time = 1;
  await C.review(f.w, S, f.runtime); assert.equal(f.calls.watch, 2, "CV threshold crossing is material even without a new packet");
  S.record(f.w, "combat-light-received", { side: "b", shipId: s.id, at: 1.5, incidenceBearing: 0, energy: 1 });
  f.w.time = 1.5;
  await C.review(f.w, S, f.runtime); assert.equal(f.calls.watch, 3);
});
test("30–160 km circular and powered-station holds do not trigger surface avoidance", async () => {
  for (const altitude of [30, 80, 160]) for (const station of [false, true]) {
    const f = fixture(); f.pose(f.ships[0], altitude, station);
    assert.equal(await f.fly(30), null);
    assert.equal(f.w.events.some(e => e.activity?.source === "surface-safety-reflex"), false,
      `altitude ${altitude}, station ${station}`);
    assert.equal(f.ships[0].flight.mode, "orbit");
    if (station) assert.equal(f.ships[0].flight.hold, "station");
  }
});
test("identical timed watch choices retain the original start and wake on action completion", async () => {
  const f = fixture(), s = f.ships[0];
  s.layer = 1;
  C.assign(s, Orders.compile({ orders: "Burn once for 60 seconds.", reviewSeconds: 15, options: [{
    id: "run", label: "Run", chooseWhen: "Ready", change: { flight: { mode: "burn", heading: 0, power: 1, duration: 60 } },
  }] }, s)); s.captain.compilation = { status: "compiled" }; f.choose("run");
  for (const time of [0, .5, 15, 30, 59]) { f.w.time = time; await C.review(f.w, S, f.runtime); }
  assert.equal(s.flight.startedAt, 0); assert.equal(s.flightRevision, 1);
  const count = f.calls.watch;
  f.w.time = 60; await C.review(f.w, S, f.runtime);
  assert.equal(f.calls.watch, count + 1);
  assert.equal(s.flight.startedAt, 60);
});
test("preset evade has an explicit evaluated threat precondition, not an MD-1 prose judgment", () => {
  const f = fixture(), s = f.ships[0], p = C.observation(f.w, S, s);
  const program = Orders.compile({ orders: "Keep watch.", preset: "picket", params: { bodyId: f.body.id } }, s);
  const c = { id: "threat", kind: "track", layer: 0, x: s.x - 5190, y: s.y,
    vx: s.vx, vy: s.vy, epoch: 0 };
  p.contacts = [c];
  const Commands = require("../play-commands.js"), option = program.watch.options.find(o => o.id === "evade");
  assert.doesNotThrow(() => Commands.validate(option, Commands.captainOption));
  assert.deepEqual(program.watch.options.find(o => o.id === "evade").precondition, { type: "contact-within", rangeKm: 2000 });
  assert.ok(Orders.bindActions(program, p, () => {}).omitted.some(o => o.id === "evade" && o.reason === "precondition-not-met"));
  c.x = s.x - 1000;
  assert.ok(Orders.bindActions(program, p, () => {}).actions.some(a => a.target === "evade"));
  c.epoch = -31;
  assert.ok(Orders.bindActions(program, p, () => {}).omitted.some(o => o.id === "evade" && o.reason === "precondition-not-met"));
});
test("terminal own and opposing loss points/causes are explicit, private during play and retained in debrief", async t => {
  const f = fixture(), s = f.ships[0], body = f.body;
  const before = S.observe(f.w, "a");
  assert.equal(before.outcome, null); assert.equal(Play.outcomeSummary(before), null);
  s.inventory.forEach(m => { m.hp = 0; }); s.alive = false; s.impactBodyId = body.id;
  f.w.time = 17; Loss.updateCasualties(f.w, S.COSTS);
  S.record(f.w, "combat-kill", { side: "b", shipId: s.id, cause: "surface", surfaceBodyId: body.id, at: 17 });
  const points = Loss.losses(f.w, "b").purchasePoints;
  assert.equal(S.observe(f.w, "a").outcome, null, "opposing causes remain undisclosed before terminal");
  // The event ring may be gone by terminal publication; the ledger must suffice.
  f.w.events = []; f.w.phase = "complete"; f.w.winner = "a";
  const a = S.observe(f.w, "a"), b = S.observe(f.w, "b");
  for (const [o, own, other] of [[a, 0, points], [b, points, 0]]) {
    const summary = Play.outcomeSummary(o);
    assert.match(summary.message, new RegExp(`You lost ${own} points.*opponent lost ${other} points`, "i"));
    assert.match(summary.message, /surface-impact.*Rime 1.*planet-4-moon-1/);
    assert.equal(summary.opposingLosses.disclosure, "post-match");
    assert.equal(summary.ownLosses.purchasePoints, own);
  }
  const fs = require("node:fs/promises"), path = require("node:path");
  const dir = path.join(__dirname, "../.test-work", "safety-" + require("node:crypto").randomUUID());
  await fs.mkdir(dir, { recursive: true }); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const playerFile = path.join(dir, "b.json");
  await fs.writeFile(playerFile, JSON.stringify({ matchId: "safety", side: "b", token: "test-secret", url: "http://localhost:1" }));
  // Same-context closeout is experiment tooling.
  const { setDevFlags } = require("../dev-flags.cjs");
  setDevFlags({ experiment: true }); t.after(() => setDevFlags({ experiment: false }));
  const proof = await require("../system-player-run.cjs").prepare({ playerFile, terminalReason: "complete",
    lastObservation: { ...b, matchId: "safety" } });
  assert.equal(proof.request.context.outcome.ownLosses.causes[0].bodyId, body.id);
  assert.equal(proof.request.evidence.lastKnown.outcome.summary.ownLosses.purchasePoints, points);
  const legacy = Play.outcomeSummary({ phase: "complete", side: "b", outcome: {
    winner: "a", materialScore: { a: 77, b: 0 } } });
  assert.equal(legacy.ownLosses.purchasePoints, 77); assert.equal(legacy.opposingLosses.purchasePoints, 0);
});
test("laser, warhead and other own cause categories do not require attacker identity", () => {
  for (const [cause, expected] of [["laser", "laser"], ["blast", "warhead"], ["drive-burnout", "other"]]) {
    const f = fixture(), s = f.ships[0];
    s.inventory.forEach(m => { m.hp = 0; }); s.alive = false;
    Loss.updateCasualties(f.w, S.COSTS);
    S.record(f.w, "combat-kill", { side: "b", shipId: s.id, cause, at: 0 });
    assert.equal(Loss.lossSummary(f.w, "b").causes[0].cause, expected);
    assert.doesNotMatch(JSON.stringify(Loss.lossSummary(f.w, "b")), /actor|attacker|emitter/);
  }
});
test("a hull's later destruction does not overwrite an earlier module loss cause", () => {
  const f = fixture(), s = f.ships[0], laser = s.inventory.find(m => m.type === "laser");
  s.inventory.forEach(m => { m.hp = 0; }); s.alive = false;
  Loss.updateCasualties(f.w, S.COSTS);
  S.record(f.w, "combat-module-destroyed", { side: "b", shipId: s.id, moduleId: laser.id, at: 0 });
  S.record(f.w, "combat-kill", { side: "b", shipId: s.id, cause: "blast", at: 0 });
  const summary = Loss.lossSummary(f.w, "b");
  assert.equal(summary.causes.find(c => c.cause === "laser").purchasePoints, S.COSTS.laser);
  assert.equal(summary.causes.find(c => c.cause === "warhead").hulls, 1);
});
for (const path of ["ordinary", "ordinary-tactical"])
  test(`${path} actual moon impact reaches both terminal loss summaries`, async () => {
    const f = fixture(1), ship = f.ships[0], pose = S.bodyPose(f.w.bodies, f.body.id, 0);
    for (const hull of f.w.ships) { hull.systems.sensor.mode = "off"; hull.systems.laser.enabled = false; }
    Object.assign(ship, { x: pose.x + f.body.radius + ship.radius + .12, y: pose.y,
      vx: pose.vx - 10, vy: pose.vy, flight: { mode: "coast", startedAt: 0 } });
    if (path === "ordinary-tactical") await require("../system-battle.js").enter(f.w, S, [[ship.id, f.w.ships[0].id]]);
    await S.advance(f.w, 60);
    assert.equal(ship.alive, false); assert.equal(f.w.phase, "complete");
    for (const side of ["a", "b"]) {
      const summary = Play.outcomeSummary(S.observe(f.w, side));
      const loss = side === "b" ? summary.ownLosses : summary.opposingLosses;
      assert.equal(loss.hulls, 1); assert.equal(loss.causes[0].cause, "surface-impact");
      assert.equal(loss.causes[0].bodyId, f.body.id); assert.equal(loss.causes[0].bodyName, f.body.name);
    }
  });

// G2 (C2 match 9beeee72): an evade-on-fire burn ended with no live drives; resuming the saved station hold failed
// STATION_THRUST inside applyReview and ended the match transition for both players.
function stationEvasion({ S: model = S } = {}) {
  const w = S.create(1573, 12, { rulesVersion: 21, budget: 300 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    for (const s of plan.ships) s.modules = { drive: 4, sensor: 2 };
    S.deploy(w, side, plan);
  }
  const body = w.bodies.find(b => b.id === "planet-4-moon-1"), ship = w.ships.find(s => s.side === "b");
  const p = S.bodyPose(w.bodies, body.id, w.time), r = body.radius + 1000;
  Object.assign(ship, { layer: 0, x: p.x + r, y: p.y, vx: p.vx, vy: p.vy,
    flight: { mode: "orbit", bodyId: body.id, altitude: 1000, arrivalAngle: 0, hold: "station", startedAt: 0 } });
  const runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 });
  C.assign(ship, Orders.compile({ preset: "evade-on-fire", params: { duration: 1 } }, ship));
  S.record(w, "combat-light-received", { time: 0, side: ship.side, shipId: ship.id, incidenceBearing: 0, energy: .1 });
  return { w, ship, runtime, model, async start() {
    await C.review(w, model, runtime);
    assert.ok(flightResponse(ship, "evasion"));
    assert.equal(Orders.savedReturn(ship).flight.hold, "station");
    w.time = 1;
  }, burnOut() { for (const m of ship.inventory) if (m.type === "drive") m.hp = 0; } };
}
test("G2: an evasion resume the hull can no longer fly enters a validated recovery instead of failing the transition", async () => {
  const f = stationEvasion();
  await f.start(); f.burnOut();
  await C.review(f.w, S, f.runtime);
  assert.equal(f.ship.flight.mode, "coast");
  assert.equal(f.ship.captain.lastDecision.status, "decided");
  assert.equal(flightResponse(f.ship, "evasion"), undefined);
  const recovery = f.ship.captain.flightRecovery;
  assert.equal(recovery.reason, "Resume blocked: STATION_THRUST.");
  assert.equal(recovery.issues[0].code, "STATION_THRUST");
  assert.ok(recovery.blocked.includes("NO_PROPULSION"), "Station/hold candidates the hull cannot fly are refused.");
  assert.equal(f.runtime.entries.at(-1).decision.actionId, f.ship.captain.lastDecision.decision.actionId);
});
test("G29 drive-loss recovery records before terminating its return and does not retry an impossible task", async () => {
  const f = stationEvasion();
  await f.start(); f.burnOut();
  let recorded = false;
  f.runtime.record = async entries => {
    const entry = entries.find(e => e.shipId === f.ship.id);
    assert.equal(entry.capabilityRecovery.code, "CAPTAIN_CAPABILITY_LOST");
    assert.equal(f.ship.captain.capabilityRecovery, undefined);
    assert.ok(flightResponse(f.ship, "evasion"));
    recorded = true;
  };
  await C.review(f.w, S, f.runtime);
  assert.equal(recorded, true);
  assert.equal(f.ship.flight.mode, "coast");
  assert.equal(flightResponse(f.ship, "evasion"), undefined);
  assert.equal(f.ship.captain.flightRecovery.status, "terminated");
  assert.deepEqual(f.ship.captain.capabilityRecovery.missing, ["drive"]);
  f.runtime.record = async () => {};
  const count = f.w.events.filter(e => e.type === "captain-capability-recovery").length;
  for (const time of [2, 5, 16, 31]) { f.w.time = time; await C.review(f.w, S, f.runtime); }
  assert.equal(f.w.events.filter(e => e.type === "captain-capability-recovery").length, count);
  assert.equal(flightResponse(f.ship, "withdrawal"), undefined);
  const ship = Play.situation(Play.commander(S.observe(f.w, f.ship.side))).ships.find(s => s.id === f.ship.id);
  assert.deepEqual(ship.captainCapabilityLoss.missing, ["drive"]);
  assert.match(ship.captainAuthority, /flight coast/);
  const drive = f.ship.inventory.find(m => m.type === "drive");
  drive.hp = 1;
  f.w.time = 32; await C.review(f.w, S, f.runtime);
  assert.equal(f.ship.captain.capabilityRecovery.status, "restored");
  assert.equal(flightResponse(f.ship, "evasion"), undefined, "Restoration never replays an old escape.");
});
test("G2: recorded captain orders are validated exactly as applied, so an infeasible resume is a recorded fallback", async () => {
  // Simulate an offer-time check that saw different state: the first hardware check of the saved hold passes.
  let bypassed = false;
  const model = { ...S, validateCommands(world, side, command, options) {
    if (!bypassed && options?.assess === false && command.groups?.[0]?.flight?.hold) { bypassed = true; return { warnings: [] }; }
    return S.validateCommands(world, side, command, options);
  } };
  const Safety = require("../captain-safety.js"), returnPlan = Safety.returnPlan;
  const f = stationEvasion({ S: model });
  await f.start(); f.burnOut();
  Safety.returnPlan = (packet, { saved, validate }) => {
    const { startedAt, ...flight } = saved.flight;
    validate(flight);
    return { chosen: { variant: "restore", flight }, attempts: [{ variant: "restore", status: "clear" }], forecast: { status: "validated" } };
  };
  try { await C.review(f.w, model, f.runtime); } finally { Safety.returnPlan = returnPlan; }
  assert.equal(bypassed, true);
  const entry = f.runtime.entries.at(-1);
  assert.equal(entry.status, "fallback");
  assert.equal(entry.decision.kind, "continue");
  assert.equal(entry.error.code, "CAPTAIN_INVALID_ORDERS");
  assert.equal(entry.error.issues[0].code, "STATION_THRUST");
  assert.equal(flightResponse(f.ship, "evasion"), undefined, "The rejected resume cannot prolong the expired burn.");
  assert.equal(S.activeFlight(f.ship, f.ship.flight, f.w.bodies, f.w.time).mode, "coast", "The standing hold remains physically ineligible.");
});
test("G2: a recorded decision that fails validation at deferred application is dropped, not a transition failure", async () => {
  const f = stationEvasion();
  await f.start();
  const prepared = await C.review(f.w, S, f.runtime, undefined, { deferApply: true });
  f.burnOut();
  C.applyReview(f.w, S, prepared);
  assert.equal(flightResponse(f.ship, "evasion"), undefined);
  assert.equal(S.activeFlight(f.ship, f.ship.flight, f.w.bodies, f.w.time).mode, "coast");
  assert.equal(f.ship.captain.lastDecision.status, "dropped");
  assert.equal(f.ship.captain.lastDecision.dropReason, "apply-invalid");
  const dropped = f.w.events.filter(e => e.type === "captain-result-dropped");
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].issues[0].code, "STATION_THRUST");
});

// G8's own b-perspective replay: the relief hull's two drives were already gone by 393.75.
// This reproduces its saved waypoint/orbit and return boundary, not the enemy fire or the whole game.
function reliefEvasion(timeout = 240, count = 1) {
  const w = S.create(58331, 3777327990, { rulesVersion: 21, budget: 300 });
  require("./helpers/historical-gravity.cjs")(w);
  w.turnReport = { startTime: 300, endTime: 397.25, sides: Object.fromEntries(["a", "b"].map(side =>
    [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, count);
    for (const ship of plan.ships) ship.modules = { drive: 2, capture: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(s => s.side === "b"), bodyId = "planet-4-moon-1";
  Object.assign(ship, { layer: 0, x: -2642870.031432921, y: -1030694.7662498115,
    vx: 33.764810368976626, vy: -14.798188875467005 });
  w.time = 300;
  const program = Orders.compile({ preset: "evade-on-fire",
    params: { duration: 15, cooldown: 20, maxCount: 6, allowFlightChange: true } }, ship);
  S.applyCommands(w, "b", { groups: [{ shipIds: [ship.id], captain: program, flight: { mode: "sequence", legs: [
    { mode: "waypoint", point: { x: -2642584.5628302908, y: -1027762.4001232176,
      vx: 11.092783513626141, vy: -27.747860200523494, layer: 0 }, positionTolerance: 10, velocityTolerance: .5, timeout },
    { mode: "orbit", bodyId, altitude: 100, arrivalAngle: -2.62, hold: "station", timeout: 1200 }] },
    moduleMissions: { [ship.inventory.find(m => m.type === "capture").id]: { mode: "capture", bodyId } } }] }, { assess: false });
  ship.flightProgress = { index: 0, startedAt: 300, status: "running", transitions: [] };
  const runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 });
  return { w, ship, program, runtime, async depart() {
    w.time = 381.25; await C.review(w, S, runtime);
    w.time = 382.25; ship.inventory.find(m => m.type === "capture").hp -= 1;
    S.record(w, "combat-light-received", { side: "b", shipId: ship.id, time: w.time, incidenceBearing: .4, energy: .1 });
    await C.review(w, S, runtime);
    assert.equal(ship.flight.mode, "burn");
    assert.equal(flightResponse(ship, "evasion").expiry.at, 397.25);
    const clock = C.clockView(ship, w.time, S.rulesFor(w)).responses.find(r => r.responseId === "evade-fire");
    assert.equal(clock.burnEndsAt, 397.25);
    assert.equal(clock.savedLegStartedAt, 300);
    assert.equal(clock.cooldownEndsAt, 402.25);
    w.time = 397.25;
  } };
}
test("G8 b-6 class: lost propulsion makes return impossible, explicitly resume-blocked rather than falsely resumed", async () => {
  const f = reliefEvasion();
  await f.depart();
  const before = Orders.autonomySummary(f.ship).next.find(r => r.id === "evade-fire").resumes;
  assert.deepEqual(before.remainingLegs, ["waypoint", "orbit"]);
  assert.equal(before.clocks, "saved");
  assert.equal(before.status, "recheck-at-return", "A preview cannot promise future hardware survival.");
  assert.deepEqual(Orders.autonomySummary(S.observe(f.w, "b").own.find(s => s.id === f.ship.id))
    .next.find(r => r.id === "evade-fire").resumes.remainingLegs, ["waypoint", "orbit"],
    "The public own-hull projection retains the saved route, not the temporary burn.");
  for (const m of f.ship.inventory.filter(m => m.type === "drive")) m.hp = 0;
  assert.equal(Orders.autonomySummary(f.ship).next.find(r => r.id === "evade-fire").resumes.reason, "no-live-drive");
  await C.review(f.w, S, f.runtime);
  assert.equal(f.ship.flight.mode, "coast");
  assert.match(f.ship.captain.flightRecovery.reason, /NO_PROPULSION/);
  const trace = f.ship.captain.trace.entries.at(-1);
  assert.equal(trace.status, "resume-blocked");
  assert.equal(trace.restoration.status, "blocked");
  assert.ok(trace.restoration.attempts.every(a => a.status === "blocked"));
  assert.match(f.ship.captain.flightRecovery.return.recovery, /physical repair/);
  const own = Play.commander(S.observe(f.w, "b"));
  assert.match(JSON.stringify(Play.situation(own).notices.captainActivity), /NO_PROPULSION/);
  assert.equal(S.observe(f.w, "a").events.some(e => e.shipId === f.ship.id && e.type.startsWith("captain")), false);
});
test("G8 relief class: evasion returns by a validated objective detour when the saved sequence clock cannot resume", async () => {
  const f = reliefEvasion(90), before = S.clone(f.w);
  await f.depart();
  await C.review(f.w, S, f.runtime);
  assert.equal(f.ship.captain.flightRecovery, undefined);
  assert.equal(f.ship.flight.mode, "sequence");
  assert.equal(f.ship.flight.legs[0].mode, "orbit", "The expired moving waypoint is not flown again.");
  const row = f.ship.captain.trace.entries.at(-1);
  assert.equal(row.status, "resumed");
  assert.equal(row.restoration.variant, "orbit-then-objective");
  assert.ok(row.restoration.forecast.regainedAt > f.w.time);
  assert.ok(row.restoration.attempts.some(a => a.status === "blocked"));
  assert.equal(f.ship.flightOwner.kind, "commander");
  const replay = S.clone(before), runtime = Object.assign(C.createRuntime({ replay: true, entries: f.runtime.entries,
    strategy: C.algorithms }), { turn: 0 });
  replay.time = 381.25; await C.review(replay, S, runtime);
  replay.time = 382.25;
  replay.ships.find(s => s.id === f.ship.id).inventory.find(m => m.type === "capture").hp -= 1;
  S.record(replay, "combat-light-received", { side: "b", shipId: f.ship.id, time: 382.25, incidenceBearing: .4, energy: .1 });
  await C.review(replay, S, runtime);
  replay.time = 397.25; await C.review(replay, S, runtime);
  assert.deepEqual(replay, f.w, "Own-state trace and validated branch replay without a provider.");
});
test("evasion delegation preview reports objective geometry regain, assumptions and no-clock-reset side effects", () => {
  const f = reliefEvasion(), before = S.clone(f.w);
  f.w.time = 381.25;
  const policy = C.policyView(f.w, S, f.ship, f.program, { captain: f.program }, true);
  const preview = policy.reflexes.find(r => r.id === "evade-fire").departurePreview;
  assert.equal(preview.return.status, "validated");
  assert.equal(preview.return.objectiveBodyId, "planet-4-moon-1");
  assert.ok(preview.return.regainedAt > f.w.time);
  assert.equal(preview.return.contest, "unknown");
  assert.match(preview.return.assumptions, /surviving hardware.*future contest.*combat survival/);
  assert.equal(policy.card.returnPreviews[0].regainedAt, preview.return.regainedAt);
  before.time = 381.25;
  assert.deepEqual(f.w, before, "Preview installs nothing and consumes no mission clock.");
});
test("backup evasion delegation previews its coupling reset and independent primary clocks; hold previews no departure", () => {
  for (const held of [false, true]) {
    const f = reliefEvasion(240, 2);
    f.w.time = 381.25;
    f.ship.extraction = { bodyId: "planet-4-moon-1", active: true, coupling: 240,
      requiredCoupling: 300, excavation: 3600, requiredExcavation: 3600 };
    const capture = f.ship.inventory.find(m => m.type === "capture");
    capture.captureState = { ...(capture.captureState || {}), extraction: S.clone(f.ship.extraction) };
    const primary = f.w.ships.find(s => s.side === f.ship.side && s.id !== f.ship.id);
    assert.ok(primary);
    primary.extraction = { ...f.ship.extraction, coupling: 260 };
    const program = Orders.compile({ preset: "evade-on-fire", params: { duration: 15, cooldown: 20, maxCount: 6,
      allowFlightChange: true, whileExtracting: held ? "hold" : "depart" } }, f.ship);
    const snapshot = S.clone(f.w);
    const policy = C.policyView(f.w, S, f.ship, program, { captain: program }, true);
    const preview = policy.reflexes.find(r => r.id === "evade-fire").departurePreview;
    assert.equal(preview.whileExtracting, held ? "hold" : "depart");
    assert.equal(preview.objectiveCost.couplingLost, held ? 0 : 240);
    assert.equal(preview.objectiveCost.siteWorkContinues, true);
    assert.deepEqual(preview.objectiveCost.otherExtractors, [{ shipId: primary.id, coupling: 260 }]);
    if (held) assert.equal(preview.return.status, "held");
    else assert.match(preview.objectiveRisk, /unfinished coupling restarts/);
    assert.equal(policy.card.returnPreviews[0].objectiveCost.couplingLost, held ? 0 : 240);
    assert.deepEqual(f.w, snapshot);
  }
});
test("G13 held evasion retains coupling at trigger; a newly capture-equipped hull cannot inherit an ungranted departure", async () => {
  const f = reliefEvasion(), program = Orders.compile({ preset: "evade-on-fire",
    params: { duration: 15, allowFlightChange: true, whileExtracting: "hold" } }, f.ship);
  C.assign(f.ship, program);
  f.ship.extraction = { bodyId: "planet-4-moon-1", active: true, coupling: 240,
    requiredCoupling: 300, excavation: 3600, requiredExcavation: 3600 };
  const capture = f.ship.inventory.find(m => m.type === "capture");
  capture.captureState = { ...(capture.captureState || {}), extraction: S.clone(f.ship.extraction) };
  const flight = S.clone(f.ship.flight), progress = S.clone(f.ship.flightProgress);
  f.w.time = 381.25; await C.review(f.w, S, f.runtime);
  f.w.time = 382.25;
  S.record(f.w, "combat-light-received", { side: f.ship.side, shipId: f.ship.id, time: f.w.time, incidenceBearing: .4, energy: .1 });
  await C.review(f.w, S, f.runtime);
  assert.deepEqual(f.ship.flight, flight); assert.deepEqual(f.ship.flightProgress, progress);
  assert.equal(f.ship.extraction.coupling, 240);
  assert.ok(f.ship.captain.trace.entries.some(row => /held-site:/.test(row.reason) && row.status === "suppressed"),
    JSON.stringify(f.ship.captain.trace.entries.map(row => [row.at, row.id, row.status, row.reason])));
  // A program installed without capture hardware cannot gain site-departure permission by regrouping.
  capture.hp = 0;
  const inherited = Orders.compile({ preset: "evade-on-fire" }, f.ship);
  capture.hp = 10;
  const preview = C.policyView(f.w, S, f.ship, inherited, { captain: inherited }, true);
  const reflex = preview.reflexes.find(row => row.id === "evade-fire");
  assert.equal(reflex.escape.status, "blocked");
  assert.ok(reflex.escape.permission.missing.includes("allowFlightChange:true"));
  assert.equal(reflex.departurePreview.objectiveCost.couplingLost, 240);
});
test("fresh sequence guidance omits completed legs and preserves the moving waypoint's physical origin", () => {
  const Safety = require("../captain-safety.js");
  const saved = { flight: { mode: "sequence", startedAt: 10, legs: [
    { mode: "burn", heading: 0, power: 1, duration: 20 },
    { mode: "waypoint", point: { x: 100, y: 200, vx: 3, vy: -2, layer: 0 }, timeout: 300 },
    { mode: "orbit", bodyId: "planet-4-moon-1", timeout: 600 }] }, progress: { index: 1, startedAt: 30 } };
  const fresh = Safety.remainingFlight(saved, 80);
  assert.deepEqual(fresh.legs.map(l => l.mode), ["waypoint", "orbit"]);
  assert.deepEqual(fresh.legs[0].point, { x: 250, y: 100, vx: 3, vy: -2, layer: 0 });
  assert.equal(saved.flight.legs[1].point.x, 100);
});
test("objective return refuses an orbital detour outside the captain's delegated flight modes", async () => {
  const f = reliefEvasion(90);
  await f.depart();
  f.ship.captain.program.authority.flightModes = ["burn"];
  await C.review(f.w, S, f.runtime);
  assert.equal(f.ship.captain.trace.entries.at(-1).status, "resume-blocked");
  const attempt = f.ship.captain.flightRecovery.returnAttempts.find(a => a.variant === "orbit-then-objective");
  assert.equal(attempt.reason, "flight-authority:sequence");
});
