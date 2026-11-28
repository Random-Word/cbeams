"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), I = require("../system-intercept.js"), B = require("../system-battle.js");
const { hash } = require("../system-service.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
function world(rulesVersion = 19) {
  const w = S.create(1573, 12, { rulesVersion });
  for (const side of ["a", "b"]) {
    const p = S.observe(w, side).plan; p.ships = [p.ships[5]];
    if (side === "b") p.ships[0].modules.capture = 1;
    S.deploy(w, side, p);
  }
  const ship = w.ships[0];
  Object.assign(ship, { x: 0, y: 0, vx: 240, vy: 0 });
  const estimate = { id: "estimate", kind: "track", ownerId: ship.id, layer: 2, x: 100000, y: 1000,
    vx: 10, vy: 0, epoch: 0, deliveredAt: 0, observations: 3, positionSigma: 5, velocitySigma: .1 };
  if (rulesVersion === 20) deliverContact(w, estimate);
  else w.intel.a.contacts = [estimate];
  return w;
}
const command = (w, profile, more = {}) => ({ duration: 900, groups: [{ shipIds: [w.ships[0].id],
  flight: { mode: "intercept", contactId: "estimate", profile, horizon: 3600, range: 2000, ...more } }] });
const strikeCommand = (w, more = {}) => ({ groups: [{ shipIds: [w.ships[0].id],
  flight: { mode: "strike", contactId: "estimate", horizon: 180, ...more } }] });
test("strike preview retains initial own range gates and forecast arming independently of predictive sigma withholding", () => {
  const w = dartWorld({ rulesVersion: 18 }), ship = w.ships[0];
  Object.assign(w.intel.a.contacts[0], { x: 80, y: 0, positionSigma: 30, velocitySigma: .1 });
  ship.receivedIntel.contacts = {};
  require("../fleet-intelligence.js").receive(w, ship, { id: "near-own-estimate", kind: "contact", receiverLocal: true,
    originId: ship.id, observedAt: 0, sentAt: 0, data: w.intel.a.contacts[0] }, { at: 0 });
  const before = hash(w), result = S.preview(w, "a", strikeCommand(w, { fuseMaxSigma: 3 }), { horizon: 1 });
  const path = result.paths.find(p => p.id === ship.id);
  assert.ok(path.strikeForecast.initial.reasons.includes("fuse-withheld-uncertain"));
  assert.equal(path.strikeForecast.armedAt, 0);
  assert.equal(path.terminalReadiness.arming.forecastArmedAt, 0);
  assert.equal(path.terminalReadiness.evidence.fuseMaxSigmaKm, 3);
  assert.ok(path.strikeForecast.firstWithheldPass.positionSigmaKm > 3);
  assert.ok(path.strikeForecast.firstWithheldPass.fuseQuality.effectProbabilityEstimate < .2);
  assert.match(path.terminalReadiness.physicalTriggers, /physical contact\/proximity/);
  const compact = require("../play-state.js").compactAgentPreview(result);
  assert.match(compact.paths[0].terminalReadiness.physicalTriggers, /bypasses/);
  assert.equal(hash(w), before);
});
test("a queued strike reports its activation epoch and ages the receiver evidence through its coast", () => {
  const w = dartWorld({ rulesVersion: 18 }), ship = w.ships[0];
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 2 }, { mode: "strike", contactId: "estimate", timeout: 180, fuseMaxSigma: 3 },
  ] } }] };
  const path = S.preview(w, "a", command, { horizon: 3 }).paths.find(p => p.id === ship.id);
  assert.equal(path.strikeForecast.legIndex, 1);
  assert.equal(path.strikeForecast.initial.at, 2);
  assert.equal(path.strikeForecast.initial.evidence.ageSeconds, 2);
  assert.equal(path.terminalReadiness.evidence.ageSeconds, 0, "Boundary readiness is not the later strike assessment.");
  assert.equal(path.terminalReadiness.evidence.observedAt, path.strikeForecast.initial.evidence.observedAt);
  assert.equal(path.terminalReadiness.legIndex, 1);
});
test("strike review leaves arming or pass not sampled when the preview lacks its gate evidence", () => {
  const Play = require("../play-state.js");
  const cases = ["out-of-range", "bearing-only", "aged-out-at-entry", "immediate-without-track"];
  for (const name of cases) {
    const w = dartWorld({ rulesVersion: 18 }), ship = w.ships[0];
    let command = strikeCommand(w);
    if (name === "bearing-only") {
      const bearing = { id: "estimate", kind: "bearing", ownerId: ship.id, layer: ship.layer,
        bearing: .2, epoch: 0, deliveredAt: 0 };
      w.intel.a.contacts = [bearing]; ship.receivedIntel.contacts = { estimate: bearing };
    } else if (name === "aged-out-at-entry") {
      w.time = 179;
      command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
        { mode: "coast", duration: 2 }, { mode: "strike", contactId: "estimate", timeout: 10 },
      ] } }] };
    } else if (name === "immediate-without-track") {
      S.applyCommands(w, "a", strikeCommand(w, { arm: "immediate" }));
      w.intel.a.contacts = []; ship.receivedIntel.contacts = {};
      command = { groups: [] };
    }
    const forecast = S.preview(w, "a", command, { horizon: 3 });
    const { terminal } = Play.coordinationSummary(Play.commander(S.observe(w, "a")), forecast, command,
      { shipId: ship.id, terminalDecisions: true }).rows[0];
    assert.deepEqual(terminal.arming.sample, { status: "not-sampled" }, name);
    assert.equal(terminal.arming.forecastArmedAt, name === "immediate-without-track" ? .5 : null, name);
    if (name === "out-of-range") {
      assert.equal(terminal.nominalPass.status, "conditional", name);
      assert.equal(terminal.nominalPass.authoredGates, undefined, name);
    } else assert.deepEqual(terminal.nominalPass, { status: "not-sampled" }, name);
  }
});
test("a replacement strike past a coast does not inherit an installed strike pass or latch", () => {
  const Play = require("../play-state.js"), w = dartWorld({ rulesVersion: 18 }), ship = w.ships[0];
  const initial = strikeCommand(w, { armRange: 2000 });
  const track = { ...w.intel.a.contacts[0], x: 1200, y: 0 };
  w.intel.a.contacts = [track]; ship.receivedIntel.contacts = { estimate: track };
  S.applyCommands(w, "a", initial);
  S.navigation(ship, ship.flight, w.bodies, w.time, [track], null, S.interceptAPI(w));
  const view = Play.commander(S.observe(w, "a"));
  assert.equal(Play.terminalReadiness(view, view.own[0]).arming.armedAt, 0);
  assert.ok(Play.terminalReadiness(view, view.own[0]).estimatedPass);
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 2 }, { mode: "strike", contactId: "estimate", timeout: 10, armRange: 100 },
  ] } }] };
  const review = horizon => {
    const forecast = S.preview(w, "a", command, { horizon });
    const path = forecast.paths.find(p => p.id === ship.id);
    return { decision: Play.coordinationSummary(view, forecast, command, { shipId: ship.id, terminalDecisions: true }).rows[0].terminal,
      readiness: Play.terminalReadiness(view, view.own[0], command, path) };
  };
  const before = review(1);
  assert.equal(before.readiness.estimatedPass, null);
  assert.deepEqual(before.decision.arming.sample, { status: "not-sampled" });
  assert.deepEqual(before.decision.nominalPass, { status: "not-sampled" });
  const after = review(5);
  assert.equal(after.decision.legIndex, 1);
  assert.equal(after.decision.arming.strikeStartedAt, 2);
  assert.ok(after.decision.arming.sample.at > 2);
  assert.ok(after.decision.nominalPass.at > after.decision.arming.sample.at);
});
function rollout(w, seconds) {
  const end = w.time + seconds;
  while (w.time < end - 1e-8) {
    const dt = S.stepSize(w, end - w.time); S.moveShips(w, dt); w.time += dt;
    const s = w.ships[0], flight = s.flight.mode === "sequence" ? s.flight.legs[s.flightProgress?.index || 0] : s.flight;
    if (flight?.mode === "strike" || flight?.mode === "intercept" && flight.profile)
      I.update(s, flight, w.time, w.intel.a.contacts, S.interceptAPI(w));
    S.activeFlight(s, s.flight, w.bodies, w.time, w.intel.a.contacts);
  }
}
test("a burn-to-intercept preview initializes its plan at the exact leg boundary", () => {
  const w = world(), before = S.clone(w), cmd = { duration: 900, groups: [{
    shipIds: [w.ships[0].id], flight: { mode: "sequence", legs: [
      { mode: "burn", heading: 0, power: 1, duration: 2 },
      { mode: "intercept", contactId: "estimate", profile: "least-time", range: 2000, horizon: 3600, timeout: 3600 },
    ] },
  }] };
  const boundary = S.preview(w, "a", cmd, { horizon: 2 }).paths[0];
  assert.equal(boundary.points.at(-1).mode, "intercept");
  assert.equal(boundary.intercept.status, "found");
  assert.equal(boundary.intercept.startedAt, 2);
  const forecast = S.preview(w, "a", cmd, { horizon: 500 }).paths[0];
  assert.deepEqual(w, before);
  S.applyCommands(w, "a", cmd); rollout(w, 500);
  assert.ok(Math.abs(w.ships[0].x - forecast.points.at(-1).x) < 1e-6);
  assert.ok(Math.abs(w.ships[0].y - forecast.points.at(-1).y) < 1e-6);
});
test("fast intercept finds actual range entrance without matching target velocity, earlier than rendezvous", () => {
  const w = world(), ship = w.ships[0], cmd = command(w, "least-time");
  w.intel.a.contacts[0].sourceKey = "secret-enemy-physical-id";
  const fast = S.validateCommands(w, "a", cmd).intercepts[0];
  assert.ok(fast.entry < 420); assert.ok(fast.relativeSpeed > 200); assert.ok(fast.closestApproach < 2000);
  const zero = S.preview(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "intercept", contactId: "estimate" } }] }, { horizon: fast.entry + 1 });
  const end = zero.paths[0].points.at(-1), target = w.intel.a.contacts[0];
  assert.ok(Math.hypot(end.x - target.x - target.vx * end.time, end.y - target.y) > 2000);
  const preview = S.preview(w, "a", cmd, { horizon: 500 }).paths[0];
  S.applyCommands(w, "a", cmd); rollout(w, 500);
  assert.ok(ship.interceptPlan.execution.enteredAt < 420); assert.ok(ship.interceptPlan.execution.relativeSpeed > 200);
  assert.ok(Math.abs(ship.x - preview.points.at(-1).x) < 1e-6);
  assert.equal(ship.interceptPlan.execution.complete, true);
  assert.equal(ship.interceptPlan.execution.terminalReason, "entered-weapon-range");
  assert.equal(ship.interceptPlan.completionKind, "weapon-range");
  assert.ok(!JSON.stringify(S.observe(w, "a")).includes("secret-enemy-physical-id"));
});
test("v20 intercept initializes from the delivered picture in previews and applied orders", () => {
  const w = world(20), ship = w.ships[0], cmd = command(w, "least-time");
  assert.deepEqual(w.intel.a.contacts, []);
  const forecast = S.preview(w, "a", cmd, { horizon: 500 }).paths[0];
  assert.equal(forecast.intercept.status, "found");
  assert.equal(forecast.intercept.startedAt, w.time);
  assert.equal(ship.interceptPlan, undefined, "forecast does not install guidance");
  S.applyCommands(w, "a", cmd);
  assert.equal(ship.interceptPlan.entry, forecast.intercept.entry);
});
test("reissuing a terminal least-time intercept installs a fresh plan", () => {
  const w = world(), ship = w.ships[0], cmd = command(w, "least-time");
  S.applyCommands(w, "a", cmd, { assess: false });
  rollout(w, 500);
  assert.equal(ship.interceptPlan.execution.terminalReason, "entered-weapon-range");
  assert.equal(ship.flightProgress, undefined);
  const packet = S.Captains.observation(w, S, ship);
  const detached = require("../captain-safety.js").planningWorld(packet), captainHull = detached.ships[0];
  const revision = ship.flightRevision;
  S.applyCommands(detached, "a", cmd, { assess: false });
  assert.equal(captainHull.flightRevision, revision + 1);
  assert.equal(captainHull.flight.startedAt, 500);
  S.applyCommands(w, "a", cmd, { assess: false });
  assert.equal(ship.flightRevision, revision + 1);
  assert.equal(ship.flight.startedAt, 500);
  assert.equal(ship.interceptPlan.startedAt, 500);
  assert.equal(ship.interceptPlan.execution.terminalReason, undefined);
});
test("captain standing safety uses the admitted intercept after a delivered target update", () => {
  const w = world(), ship = w.ships[0], cmd = command(w, "least-time", { horizon: 120, range: 20 });
  Object.assign(w.bodies[0], { radius: 100, mu: 0 });
  Object.assign(ship, { layer: 0, x: 150, vx: -7 });
  Object.assign(w.intel.a.contacts[0], { layer: 0, x: 180, y: 140, vx: 0 });
  S.applyCommands(w, "a", cmd, { assess: false });
  rollout(w, 2);
  assert.equal(ship.interceptPlan.status, "found");
  Object.assign(w.intel.a.contacts[0], { x: -500, y: 0, epoch: w.time, deliveredAt: w.time });
  const packet = S.Captains.observation(w, S, ship), Safety = require("../captain-safety.js");
  const authoritative = S.preview(w, "a", { groups: [] }, { horizon: 20, sampleSeconds: 1, mandatorySafety: false }).paths[0];
  const continued = Safety.standingPath(packet, { own: ship, horizon: 20 });
  assert.equal(continued.intercept.startedAt, ship.interceptPlan.startedAt);
  assert.deepEqual(continued.intercept.force, ship.interceptPlan.force);
  assert.deepEqual(continued.points.at(-1), authoritative.points.at(-1));
  const forecast = { own: ship, horizon: 60, requiredKm: 2, bodyId: "star" };
  assert.equal(Safety.surfaceForecast(packet, forecast).status, "clear");
  assert.equal(Safety.surfaceForecast(packet, { ...forecast, own: { ...ship, interceptPlan: undefined } }).status, "impact");
  assert.equal(S.Captains.forecastSurfaceSafety(w, S, ship), null, "the running controller does not need a diversion");
  assert.equal(w.events.at(-1).type, "captain-surface-deferred", "the stopping envelope actually triggered the gate");
  const policy = S.Captains.policyView(w, S, ship, ship.captain.program, null, true);
  assert.equal(policy.hazards.surface.status, "no-current-mandatory-gate");
  const Play = require("../play-state.js"), args = { kind: "officers", id: ship.id, facet: "rehearsal" };
  const commander = Play.commander(S.observe(w, "a"));
  const captain = Play.captain({ ...packet, standingOrders: ship.captain.program });
  const rehearsal = Play.inspect(commander, args);
  assert.deepEqual(rehearsal.data.hazards, policy.hazards);
  const receiver = Play.inspect(captain, args);
  assert.equal(receiver.data.returnProofs.status, "standing-guidance-unavailable");
  assert.deepEqual(Play.inspect(captain, args, { command: cmd }).data, receiver.data,
    "repeating the live order cannot turn a missing arc into a new solve");
  assert.deepEqual(Play.inspect(commander, args, { command: cmd }).data, rehearsal.data);
  const current = Play.inspect(commander, { ...args, facet: "current" }, { command: cmd });
  assert.match(JSON.stringify(current.data), /pending flight=intercept \(retained\/topology projected\)/);
  const [group] = cmd.groups, targetId = group.flight.contactId;
  const aliasOrder = { groups: [{ ...group, flight: { ...group.flight, contactId: "retired" } }] };
  const aliased = Play.captain({ ...packet, intelligence: { ...packet.intelligence, contactAliases: { retired: targetId } } });
  assert.deepEqual(Play.inspect(aliased, args, { command: aliasOrder }).data, receiver.data);
  const revision = ship.flightRevision;
  S.applyCommands(w, "a", cmd, { assess: false });
  assert.equal(ship.flightRevision, revision);
  assert.equal(S.Captains.forecastSurfaceSafety(w, S, ship), null);
});
test("a withdrawal return keeps the admitted intercept arc but starts a new range window", () => {
  const w = world(), ship = w.ships[0], cmd = command(w, "combat-flyby");
  S.applyCommands(w, "a", cmd, { assess: false });
  rollout(w, 10);
  const flying = ship.interceptPlan, owner = { ownerShipId: ship.id, ownerKind: "flight-response", ownerId: "withdraw" };
  assert.equal(flying.status, "found");
  S.commitMissionFlight(ship, S.planMissionFlight(ship, { add: { ...owner, purpose: "withdrawal", startedAt: w.time,
    expiry: { at: 11 } } }, { flight: { mode: "coast", startedAt: w.time } }), w);
  assert.equal(ship.interceptPlan, undefined);
  rollout(w, 1);
  const restore = S.planMissionFlight(ship, { remove: owner });
  const packet = S.Captains.observation(w, S, ship), Safety = require("../captain-safety.js");
  const privateWorld = Safety.planningWorld(packet, ship, restore.next.order);
  S.commitMissionFlight(ship, restore, w);
  assert.deepEqual(ship.interceptPlan, privateWorld.ships[0].interceptPlan);
  assert.equal(ship.interceptPlan.startedAt, flying.startedAt);
  assert.deepEqual(ship.interceptPlan.force, flying.force);
  assert.equal(ship.interceptPlan.execution.lastAt, 11);
  assert.equal(flying.execution.lastAt, 10, "a detached return cannot update the saved controller's execution record");
});
test("stationary, moving off-axis and already fast pursuers yield real nonzero-velocity entrances within bounded horizons", () => {
  for (const [vx, tx, ty, tvx, tvy] of [[0, 40000, 0, 0, 0], [240, 100000, 20000, 80, 20], [600, 100000, 0, 0, 0]]) {
    const w = world(); w.ships[0].vx = vx;
    Object.assign(w.intel.a.contacts[0], { x: tx, y: ty, vx: tvx, vy: tvy });
    const result = S.validateCommands(w, "a", command(w, "least-time")).intercepts[0];
    assert.ok(result.entry <= 3600); assert.ok(result.relativeSpeed > 1);
    assert.ok(result.closestApproach <= 2000);
    assert.match(result.basis, /NOT predicted legal shots/);
    S.applyCommands(w, "a", command(w, "least-time")); rollout(w, result.exit + 1);
    assert.ok(w.ships[0].interceptPlan.execution.complete);
  }
});
test("flyby predicts and executes at least three scheduled cadence opportunities in a real range window", () => {
  const w = world(), s = w.ships[0], cmd = command(w, "combat-flyby");
  Object.assign(s.systems.laser, { schedule: { period: 4, duty: .5, phase: .3 } });
  const result = S.validateCommands(w, "a", cmd).intercepts[0];
  assert.ok(result.windowDuration > 2 * S.SENSOR.laserCadence);
  assert.ok(result.opportunities >= 3); assert.ok(result.relativeSpeed > 100);
  assert.ok(result.closestApproach > 50 && result.closestApproach < 2000);
  assert.ok(result.window.length >= 3);
  assert.ok(result.searchedSteps <= result.stepBudget); assert.equal(result.stepBudget, 250000);
  for (const time of result.opportunityTimes) assert.ok(require("../combat-model.js").scheduleOn(s.systems.laser.schedule, time, S.SENSOR.pulseDuration));
  S.applyCommands(w, "a", cmd); rollout(w, result.exit + 1);
  const executed = s.interceptPlan.execution;
  assert.ok(executed.opportunities >= 3);
  assert.equal(executed.opportunities, result.opportunities);
  assert.ok(Math.abs(executed.enteredAt - result.entry) < .1);
  assert.ok(Math.abs(executed.exitedAt - result.exit) < .1);
  assert.deepEqual(executed.opportunityTimes, result.opportunityTimes);
  assert.ok(executed.exitedAt - executed.enteredAt >= 2 * S.SENSOR.laserCadence);
  assert.ok(executed.opportunityTimes.every(t => t >= executed.enteredAt && t <= executed.exitedAt));
  assert.ok(executed.opportunityTimes.every((t, i, a) => !i || t - a[i - 1] >= S.SENSOR.laserCadence - 1e-6));
  assert.ok(!w.events.some(e => e.type === "combat-fire"), "opportunities are not manufactured shots");
});
test("target uncertainty is reported, while target layer/hardware/horizon/conflicts have actionable atomic errors", () => {
  const w = world(), s = w.ships[0];
  w.intel.a.contacts[0].positionSigma = 100000;
  const result = S.validateCommands(w, "a", command(w, "combat-flyby")).intercepts[0];
  assert.ok(result.projectedTargetSigma > 100000); assert.equal(result.conditional, true);
  const invalid = [
    [{ relativeSpeed: 5 }, "INTERCEPT_CONSTRAINT_CONFLICT"],
    [{ horizon: .01 }, "FIELD_RANGE"],
    [{ range: 2500 }, "WEAPON_RANGE"],
    [{ contactId: "hidden-b-1" }, "RANGED_CONTACT_REQUIRED"],
    [{ horizon: 1 }, "INTERCEPT_NOT_FOUND"],
  ];
  for (const [patch, code] of invalid) {
    const before = hash(w);
    assert.throws(() => S.applyCommands(w, "a", command(w, "combat-flyby", patch)), e =>
      e.code === "INVALID_COMMAND" && e.issues.some(i => i.code === code && !!i.recovery));
    assert.equal(hash(w), before);
  }
  const wrongLayer = S.clone(w); wrongLayer.intel.a.contacts[0].layer = 0;
  assert.throws(() => S.validateCommands(wrongLayer, "a", command(wrongLayer, "least-time")), e => e.issues[0].code === "CONTACT_LAYER");
  const powerless = S.clone(w); powerless.ships[0].inventory.filter(m => m.type === "drive").forEach(m => m.hp = 0);
  assert.throws(() => S.validateCommands(powerless, "a", command(powerless, "least-time")), e => e.issues[0].code === "NO_PROPULSION");
  s.inventory.filter(m => m.type === "laser").forEach(m => m.hp = 0);
  assert.throws(() => S.validateCommands(w, "a", command(w, "combat-flyby")), e => e.issues[0].code === "NO_WEAPON");
});
function bodyWorld(bodyId, profile) {
  const w = world();
  // G26's single-arc/staging cases exercise the historical large external acceleration.
  require("./helpers/historical-gravity.cjs")(w);
  const ship = w.ships[0], body = w.bodies.find(b => b.id === bodyId), B = S.bodyPose(w.bodies, bodyId, 0);
  Object.assign(ship, { layer: 0, x: B.x - body.radius - 3000, y: B.y, vx: B.vx, vy: B.vy });
  Object.assign(w.intel.a.contacts[0], { layer: 0, x: B.x + body.radius + 3000, y: B.y, vx: B.vx, vy: B.vy });
  return { w, cmd: { duration: 60, groups: [{ shipIds: [ship.id],
    flight: { mode: "intercept", contactId: "estimate", profile, horizon: 900, range: 150 } }] } };
}
test("G26 tight-range intercepts near a moon correct for gravity instead of reporting no candidate", () => {
  const { w, cmd } = bodyWorld("planet-1-moon-1", "least-time");
  const found = S.validateCommands(w, "a", cmd).intercepts[0];
  assert.equal(found.status, "found"); assert.ok(found.closestApproach <= 150);
});
test("G26 an intercept blocked by a body names it and suggests a staged sequence that validates and executes", () => {
  const { w, cmd } = bodyWorld("planet-1", "least-time");
  let issue;
  assert.throws(() => S.validateCommands(w, "a", cmd), e => (issue = e.issues[0]).code === "INTERCEPT_NOT_FOUND");
  assert.equal(issue.bodyId, "planet-1"); assert.match(issue.message, /would strike public body planet-1/);
  assert.ok(issue.diagnostics.rejections.terrain["planet-1"] > 0);
  assert.equal(issue.suggestedFlight.mode, "sequence");
  assert.deepEqual(issue.suggestedFlight.legs.map(leg => leg.mode), ["waypoint", "intercept"]);
  assert.match(issue.recovery, /draft_edit\(\{snapshotId,shipId:"a-6",patch:\{flight:suggestedFlight\}\}\)/);
  const staged = { duration: 60, groups: [{ shipIds: [w.ships[0].id], flight: issue.suggestedFlight }] };
  S.validateCommands(w, "a", staged);
  S.applyCommands(w, "a", staged); rollout(w, 600);
  assert.equal(w.ships[0].flightProgress.status, "complete");
  assert.equal(w.ships[0].interceptPlan.execution.terminalReason, "entered-weapon-range");
});
test("G20 blocked payload strikes offer the same staged recovery as intercepts, without treating a map sketch as guidance", () => {
  const { w, cmd } = bodyWorld("planet-1", "least-time"), ship = w.ships[0];
  ship.inventory.push({ id: `${ship.id}:payload`, type: "warhead", hp: 35, maxHp: 35, mass: 1 });
  cmd.groups[0].flight = { mode: "strike", contactId: "estimate", horizon: 900 };
  let issue;
  assert.throws(() => S.validateCommands(w, "a", cmd), e => !!(issue = e.issues.find(i => i.code === "STRIKE_NOT_FOUND")));
  assert.equal(issue.bodyId, "planet-1");
  assert.match(issue.plottingModel, /kinematic map sketch/);
  assert.equal(issue.suggestedFlight.mode, "sequence");
  assert.deepEqual(issue.suggestedFlight.legs.map(leg => leg.mode), ["waypoint", "strike"]);
  assert.match(issue.staging.basis, /not a guarantee/);
  assert.equal(ship.flight.mode, "coast", "A suggestion does not issue an order.");
});
test("G23 a near-moon strike checks its terminal turn, not an imaginary post-staging ballistic tail", () => {
  const w = dartWorld({ rulesVersion: 18 }), ship = w.ships[0];
  const body = w.bodies.find(b => b.id === "planet-1-moon-1"), p = S.bodyPose(w.bodies, body.id, 0);
  Object.assign(ship, { layer: 0, x: p.x - body.radius - 400, y: p.y, vx: p.vx + 40, vy: p.vy });
  Object.assign(w.intel.a.contacts[0], { layer: 0, x: p.x - body.radius - 50, y: p.y, vx: p.vx, vy: p.vy,
    positionSigma: .01, velocitySigma: .001 });
  ship.receivedIntel.contacts = {};
  require("../fleet-intelligence.js").receive(w, ship, { id: "moon-front", kind: "contact", receiverLocal: true,
    originId: ship.id, observedAt: 0, sentAt: 0, data: w.intel.a.contacts[0] }, { at: 0 });
  const cmd = strikeCommand(w), before = hash(w);
  const result = S.validateCommands(w, "a", cmd);
  assert.equal(result.intercepts[0].status, "found");
  assert.equal(result.strikeRoutes[0].terminalReason, "detonation-commanded");
  assert.equal(hash(w), before);
  const forecast = S.preview(w, "a", cmd, { horizon: result.strikeRoutes[0].through }).paths[0];
  assert.equal(forecast.collision, false);
  assert.equal(forecast.intercept.execution.terminalReason, "detonation-commanded");
  const obstructed = S.clone(w);
  for (const contact of [obstructed.intel.a.contacts[0], ...Object.values(obstructed.ships[0].receivedIntel.contacts)])
    contact.x = p.x + body.radius + 100;
  assert.throws(() => S.validateCommands(obstructed, "a", strikeCommand(obstructed)), error =>
    error.issues.some(issue => issue.code === "PREDICTED_SURFACE_IMPACT" || issue.terminalReason === "terrain-unsafe"));
  const coastIntoMoon = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: 1, duration: 1 },
    { mode: "coast", duration: 20 },
    { mode: "strike", contactId: "estimate", horizon: 60, timeout: 60 },
  ] } }] };
  assert.throws(() => S.validateCommands(w, "a", coastIntoMoon), error => error.issues.some(issue =>
    issue.code === "PREDICTED_SURFACE_IMPACT" && issue.legIndex === 1 && issue.bodyId === body.id &&
    issue.path === "groups[0].flight.legs[1]" && /shorten.*boost|start terminal steering earlier/i.test(issue.recovery) &&
    /onFailure/.test(issue.recovery)));
  const second = S.clone(ship); second.id = "a-late";
  second.inventory.forEach(m => { m.id = `${second.id}:${m.id}`; });
  Object.assign(second, { x: p.x - body.radius - 1600, vx: p.vx + 10, receivedIntel: {} });
  w.ships.push(second);
  const report = { ...w.intel.a.contacts[0], ownerId: second.id };
  w.intel.a.contacts.push(report);
  require("../fleet-intelligence.js").receive(w, second, { id: "late-moon-front", kind: "contact", receiverLocal: true,
    originId: second.id, observedAt: 0, sentAt: 0, data: report }, { at: 0 });
  const together = S.validateCommands(w, "a", { groups: [cmd.groups[0], { shipIds: [second.id],
    flight: { ...cmd.groups[0].flight } }] });
  assert.ok(together.strikeRoutes.every(route => route.status === "complete"));
  assert.ok(together.warnings.some(warning => warning.shipId === ship.id && warning.code === "POST_TERMINAL_ROUTE_RISK"),
    "A later hull's forecast cannot turn the first hull's post-terminal ballistic tail into failed terminal admission.");
  const sequences = S.validateCommands(w, "a", { groups: [ship, second].map(s => ({ shipIds: [s.id],
    flight: { mode: "sequence", legs: [{ ...cmd.groups[0].flight, timeout: 180 }] } })) });
  assert.ok(sequences.warnings.some(warning => warning.shipId === ship.id && warning.code === "POST_TERMINAL_ROUTE_RISK"));
});
test("an extractor edit does not need to repeat a standing strike to disregard its post-detonation tail", () => {
  const w = dartWorld({ rulesVersion: 18 }, { drive: 2, warhead: 1, capture: 1 }), ship = w.ships[0];
  const body = w.bodies.find(b => b.id === "planet-1-moon-1"), p = S.bodyPose(w.bodies, body.id, 0);
  Object.assign(ship, { layer: 0, x: p.x - body.radius - 400, y: p.y, vx: p.vx + 40, vy: p.vy });
  const report = Object.assign(w.intel.a.contacts[0], { layer: 0, x: p.x - body.radius - 50, y: p.y,
    vx: p.vx, vy: p.vy, positionSigma: .01, velocitySigma: .001 });
  ship.receivedIntel.contacts = {};
  require("../fleet-intelligence.js").receive(w, ship, { id: "moon-front", kind: "contact", receiverLocal: true,
    originId: ship.id, observedAt: 0, sentAt: 0, data: report }, { at: 0 });
  const cmd = strikeCommand(w), { flight } = cmd.groups[0];
  const id = ship.inventory.find(m => m.type === "capture").id;
  const task = { mode: "capture", bodyId: body.id };
  w.publicStartingSites = [{ bodyId: body.id }];
  S.applyCommands(w, "a", { groups: [{ ...cmd.groups[0], moduleMissions: { [id]: task } }] }, { assess: false });
  const edit = { shipIds: [ship.id], moduleMissions: { [id]: null } };
  const repeated = { duration: 60, groups: [{ ...edit, flight }] };
  assert.equal(S.validateCommands(w, "a", repeated).valid, true);
  const retained = { duration: 60, groups: [edit] };
  const options = { horizon: 60, mandatorySafety: false };
  const preview = S.preview(w, "a", retained, options);
  assert.deepEqual(preview.paths[0].surfaceAssessment, S.preview(w, "a", repeated, options).paths[0].surfaceAssessment);
  assert.equal(preview.warnings.some(warning => warning.code === "PREDICTED_SURFACE_IMPACT"), false);
  assert.equal(S.validateCommands(w, "a", retained).valid, true);
});
test("G20 intercept schema conflicts name every compatible argument set and return validating corrected flights", () => {
  const w = world(), issue = cmd => { try { S.validateCommands(w, "a", cmd); } catch (e) { return e.issues[0]; } return null; };
  const flightOf = cmd => cmd.groups[0].flight, valid = flight => !issue({ duration: 900, groups: [{ shipIds: [w.ships[0].id], flight }] });
  // Rendezvous with search fields (G20: rejected horizon/opportunities, then bearing).
  const rendezvous = { duration: 900, groups: [{ shipIds: [w.ships[0].id], flight: { mode: "intercept", contactId: "estimate",
    range: 50, horizon: 3600, opportunities: 4 } }] };
  let found = issue(rendezvous);
  assert.equal(found.code, "INTERCEPT_CONSTRAINT_CONFLICT");
  assert.deepEqual(found.conflictingFields, ["horizon", "opportunities"], "all conflicting fields are named in one issue");
  assert.equal(found.compatibleArgumentSets.length, 3);
  assert.ok(found.compatibleArgumentSets.some(set => /^rendezvous.*approachBearing.*no horizon\/opportunities/.test(set)));
  assert.equal(found.alternativeFlight.profile, "combat-flyby");
  // Removing the search fields then needs a bearing: the corrected call supplies one from the delivered estimate.
  found = issue({ ...rendezvous, groups: [{ ...rendezvous.groups[0], flight: found.correctedFlight }] });
  assert.equal(found.code, "APPROACH_DIRECTION_REQUIRED");
  assert.ok(Number.isFinite(found.correctedFlight.approachBearing));
  assert.ok(Math.abs(found.correctedFlight.approachBearing - Math.atan2(-1000, -100000)) < .01, "bearing from the delivered estimate toward this hull");
  assert.ok(valid(found.correctedFlight)); assert.equal(found.alternativeFlight.profile, "least-time");
  assert.ok(valid(found.alternativeFlight));
  // Fast profile with rendezvous constraints (G20: rejected relativeSpeed).
  found = issue(command(w, "least-time", { relativeSpeed: 5, positionTolerance: 10 }));
  assert.deepEqual(found.conflictingFields, ["relativeSpeed", "positionTolerance"]);
  assert.match(found.message, /least-time.*remove relativeSpeed, positionTolerance/);
  assert.deepEqual(found.correctedFlight, flightOf(command(w, "least-time")));
  assert.equal(found.alternativeFlight.profile, "rendezvous");
  assert.ok(Number.isFinite(found.alternativeFlight.approachBearing) && found.alternativeFlight.horizon === undefined);
  assert.ok(valid(found.alternativeFlight), "the rendezvous alternative validates");
});
test("explicit relative-speed rendezvous remains unchanged; cargo tracks can be targeted without hidden identity", () => {
  const w = world(), old = { mode: "intercept", contactId: "estimate", approachBearing: Math.PI, range: 100, relativeSpeed: 25 };
  const target = S.flightTarget(old, w.bodies, 0, w.intel.a.contacts);
  assert.equal(target.vx, 35);
  assert.deepEqual(S.flightTarget({ ...old, profile: "rendezvous" }, w.bodies, 0, w.intel.a.contacts), target);
  w.intel.a.contacts[0].kind = "cargo"; w.intel.a.contacts[0].id = "cargo-a-70";
  const cmd = command(w, "least-time"); delete cmd.groups[0].flight.contactId; cmd.groups[0].flight.cargoId = "cargo-a-70";
  assert.equal(S.validateCommands(w, "a", cmd).intercepts[0].status, "found");
  assert.equal(S.observe(w, "a").contacts[0].sourceKey, undefined);
});
test("flyby sequence advances only after three opportunities; paused and serialized tactical runners stay aligned", async () => {
  const w = world(); Object.assign(w.ships[0], { x: 99000, y: 0, vx: 240, vy: 0 });
  w.intel.a.contacts[0].x = 101000; w.intel.a.contacts[0].y = 500;
  const cmd = { duration: 60, groups: [{ shipIds: [w.ships[0].id], flight: { mode: "sequence", legs: [
    { mode: "intercept", profile: "combat-flyby", contactId: "estimate", range: 2000, horizon: 60, timeout: 30 },
    { mode: "coast", duration: 5 },
  ] } }] };
  S.applyCommands(w, "a", cmd);
  await B.enter(w, S, [[w.ships[0].id, w.ships[1].id]]);
  const saved = S.clone(w); await S.advance(w, 60);
  const replay = S.clone(saved); await S.advance(replay, 60);
  assert.equal(hash(w), hash(replay));
  assert.ok(w.ships[0].flightProgress.transitions.some(t => t.mode === "intercept"));
  assert.ok(w.ships[0].interceptPlan.execution.opportunities >= 3);
  const before = S.clone(w.ships[0].interceptPlan);
  S.applyCommands(w, "a", { groups: [] }); assert.deepEqual(w.ships[0].interceptPlan, before);
});
test("irregular pauses retain the physical flyby window and cadence; weapon patches affect live opportunities, not plan clocks", async () => {
  const w = world(), s = w.ships[0];
  Object.assign(s, { x: 99000, y: 0, vx: 240, vy: 0 });
  Object.assign(w.intel.a.contacts[0], { x: 101000, y: 500 });
  S.applyCommands(w, "a", command(w, "combat-flyby", { horizon: 60 }));
  const normal = S.clone(w), paused = S.clone(w);
  rollout(normal, 12);
  for (const seconds of [.023, .277, 1.13, 2.417, 8.153]) {
    S.applyCommands(paused, "a", { groups: [] }); rollout(paused, seconds);
  }
  assert.deepEqual(paused.ships[0].interceptPlan.execution.opportunityTimes, normal.ships[0].interceptPlan.execution.opportunityTimes);
  assert.equal(paused.ships[0].interceptPlan.execution.enteredAt, normal.ships[0].interceptPlan.execution.enteredAt);
  assert.equal(paused.ships[0].interceptPlan.execution.exitedAt, normal.ships[0].interceptPlan.execution.exitedAt);
  assert.ok(Math.abs(paused.ships[0].x - normal.ships[0].x) < 1e-6);
  await B.enter(w, S, [[s.id, w.ships[1].id]]);
  await S.advance(w, 60);
  const startedAt = s.interceptPlan.startedAt;
  const opportunities = s.interceptPlan.execution.opportunities;
  S.applyCommands(w, "a", { groups: [{ shipIds: [s.id], systems: { laser: { enabled: false } } }] });
  await S.advance(w, 60);
  assert.equal(s.interceptPlan.startedAt, startedAt);
  assert.equal(s.interceptPlan.execution.opportunities, opportunities);
  assert.equal(s.interceptPlan.execution.complete, true);
});
test("controlled stationary physical target demonstrates high-momentum flyby before braking rendezvous", () => {
  const w = world(), target = w.ships[1], ship = w.ships[0];
  Object.assign(target, { x: 100000, y: 1000, vx: 0, vy: 0, layer: 2, flight: { mode: "coast" } });
  Object.assign(w.intel.a.contacts[0], { x: target.x, y: target.y, vx: 0, vy: 0 });
  const rendezvous = S.clone(w), cmd = command(w, "combat-flyby"), prediction = S.validateCommands(w, "a", cmd).intercepts[0];
  S.applyCommands(w, "a", cmd); rollout(w, prediction.exit + 1);
  assert.ok(ship.interceptPlan.execution.complete);
  assert.ok(ship.interceptPlan.execution.opportunities >= 3);
  assert.ok(Math.abs(ship.interceptPlan.execution.exitedAt - prediction.exit) < .1);
  assert.ok(prediction.relativeSpeed > 240);
  S.applyCommands(rendezvous, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "intercept", contactId: "estimate", profile: "rendezvous" } }] });
  rollout(rendezvous, prediction.exit + 1);
  const brakingShip = rendezvous.ships[0];
  assert.ok(Math.hypot(brakingShip.x - target.x, brakingShip.y - target.y) > 2000);
  assert.ok(!S.flightGoal(brakingShip, brakingShip.flight, rendezvous.bodies, rendezvous.time, rendezvous.intel.a.contacts).reached);
  console.log(`Controlled 240 km/s arrival: flyby entry ${prediction.entry.toFixed(2)} s, window ${prediction.windowDuration.toFixed(2)} s, Δv ${prediction.relativeSpeed.toFixed(2)} km/s, closest ${prediction.closestApproach.toFixed(2)} km, ${prediction.opportunities} scheduled opportunities. Velocity-match not within range at ${rendezvous.time.toFixed(2)} s.`);
});

test("retained a-8 candidate clears the old 1 km check but intersects its real collision radius", () => {
  const f = require("./fixtures/intercept-terrain-371b8a59.json");
  const api = { ...S, currentBodies: f.bodies, evaluationBudget: { remaining: 250000 } };
  const flight = { mode: "intercept", profile: "least-time", emergencyPower: true };
  assert.ok(I.evaluate({ ...f.ship, radius: .9 }, f.target, flight, f.start, f.duration, f.force, api),
    "0.9 km plus the new 0.1 km margin reproduces the old 1 km check");
  assert.equal(I.evaluate(f.ship, f.target, flight, f.start, f.duration, f.force, api), null);
  let pose = f.ship, time = f.start, clearance = Infinity;
  const entry = 5542.517699262044;
  while (time < 5563) {
    const dt = .05, force = time < entry - 1e-8 ? f.force : { x: 0, y: 0 };
    pose = S.integrate(f.bodies, pose, time, dt, force, S.mass(f.ship)); time += dt;
    for (const body of f.bodies) {
      const q = S.bodyPose(f.bodies, body.id, time);
      clearance = Math.min(clearance, Math.hypot(pose.x - q.x, pose.y - q.y) - body.radius);
    }
  }
  assert.ok(clearance > 1 && clearance < f.ship.radius, `retained clearance ${clearance}`);
});

test("runtime terrain guard uses the same real hull radius and margin as candidate evaluation", () => {
  const w = world(), s = w.ships[0], target = w.intel.a.contacts[0];
  const flight = { mode: "intercept", profile: "least-time", contactId: target.id, startedAt: 0 };
  Object.assign(s, { x: -1, y: 11.25, vx: 40, vy: 0, radius: 1.2, layer: 0 });
  Object.assign(target, { x: 100000, y: 0, layer: 0 });
  s.interceptPlan = { status: "found", signature: "intercept:0:estimate:undefined:least-time", startedAt: 0,
    force: { x: .1, y: 0 }, thrustUntil: 100, target, execution: {} };
  const bodies = [{ id: "surface", radius: 10, mu: 0 }];
  assert.deepEqual(I.guide(s, flight, bodies, 0, [target], S), { x: 0, y: 0 });
  assert.equal(s.interceptPlan.execution.terminalReason, "terrain-unsafe");
  assert.equal(s.interceptPlan.execution.complete, undefined);
});

function dartWorld(options = {}, modules = { drive: 2, warhead: 1 }) {
  const w = S.create(1573, 12, { rulesVersion: 19, ...options });
  for (const side of ["a", "b"]) {
    const p = S.observe(w, side).plan; p.ships = [p.ships[5]];
    p.ships[0].modules = { ...modules };
    if (side === "b") p.ships[0].modules.capture = 1;
    S.deploy(w, side, p);
  }
  Object.assign(w.ships[0], { x: 0, y: 0, vx: 240, vy: 0, layer: 2 });
  w.intel.a.contacts = [{ id: "estimate", kind: "track", ownerId: w.ships[0].id, layer: 2,
    x: 30000, y: 600, vx: 20, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: 60, velocitySigma: 1.6 }];
  const F = require("../fleet-intelligence.js");
  F.receive(w, w.ships[0], { id: "initial-own-estimate", kind: "contact", receiverLocal: true,
    originId: w.ships[0].id, observedAt: 0, sentAt: 0, data: w.intel.a.contacts[0] }, { at: 0 });
  return w;
}
test("payload current gates re-evaluate fresh own estimates, ignore old withheld history and refuse foreign arming", () => {
  const w = dartWorld({ rulesVersion: 18 }), ship = w.ships[0];
  Object.assign(ship, { vx: 0, vy: 0, flight: { mode: "strike", contactId: "estimate", startedAt: 0, fuseMaxSigma: 5 } });
  ship.receivedIntel = { contacts: {}, friendly: {} };
  const contact = { ...w.intel.a.contacts[0], x: 10, y: 0, vx: 0, vy: 0, positionSigma: 60, velocitySigma: 0 };
  w.intel.a.contacts = [contact];
  ship.interceptPlan = { startedAt: 0, execution: { arming: { shipId: ship.id, mode: "terminal", startedAt: 0, armedAt: 0 },
    fuseWithheld: { reason: "fuse-withheld-uncertain", at: -10, positionSigma: 100 } } };
  const read = () => I.strikeReadiness(ship, ship.flight, w.time, w.intel.a.contacts, S.interceptAPI(w));
  const before = S.clone(ship), blocked = read();
  assert.equal(blocked.status, "blocked");
  assert.ok(blocked.reasons.includes("fuse-withheld-uncertain"));
  assert.deepEqual(ship, before, "readiness never latches arming or changes execution");
  contact.positionSigma = .1;
  assert.equal(read().status, "eligible", "the old withheld receipt cannot veto refreshed current evidence");
  const Play = require("../play-state.js"), view = Play.commander(S.observe(w, "a"));
  const row = Play.inspect(view, { kind: "contact", id: "estimate", facet: "fire-control" }).data.rows.find(r => r.weapon === "payload");
  assert.equal(row.current.status, "eligible");
  assert.equal(row.current.pass.positionSigmaKm, .1);
  ship.interceptPlan.execution.arming.shipId = "another-hull";
  assert.ok(read().reasons.includes("terminal-arming-not-latched"));
  contact.measurementEpoch = 1;
  assert.ok(read().reasons.includes("no-fresh-ranged-track"), "future evidence cannot arm or trigger");
  ship.flight = { mode: "coast" };
  assert.deepEqual(read().reasons, ["outside-active-strike"]);
});
test("advertised bearing-only strike intent validates but cannot acquire guidance range", () => {
  const w = dartWorld({ rulesVersion: 18 }), ship = w.ships[0];
  const bearing = { id: "estimate", kind: "bearing", ownerId: ship.id, layer: ship.layer,
    bearing: .2, channel: "home-on-jam", epoch: 0, measurementEpoch: 0, deliveredAt: 0 };
  w.intel.a.contacts = [bearing]; ship.receivedIntel.contacts = { estimate: bearing };
  const command = strikeCommand(w);
  assert.equal(S.validateSubmission(w, "a", command).valid, true, "a known bearing is legal standing intent");
  S.applyCommands(w, "a", command);
  assert.deepEqual(S.navigation(ship, ship.flight, w.bodies, 0, [bearing]), { x: 0, y: 0 });
  assert.equal(ship.interceptPlan.execution.trackWarning, "none-yet");
  assert.equal(S.activeFlight(ship, ship.flight, w.bodies, 0).mode, "strike", "waiting does not silently cancel intent");
});
test("G24 scoped terminal validation publishes empty warning sets without an internal push exception", async () => {
  const w = dartWorld({ rulesVersion: 18 });
  const command = strikeCommand(w, { horizon: 180 });
  const result = await S.validateCommandsAsync(w, "a", command, { combatWarnings: false });
  assert.equal(result.valid, true);
  assert.equal(result.strikeRoutes[0].shipId, w.ships[0].id);
  assert.equal(result.strikeRoutes[0].conditional, false);
});

test("G42 bearing-only strike timing out after the rollout warns as standing intent; in-window failures still block", () => {
  const setup = (layer = 2) => {
    const w = dartWorld({ rulesVersion: 18 }), ship = w.ships[0];
    const bearing = { id: "estimate", kind: "bearing", ownerId: ship.id, layer, bearing: .2,
      channel: "home-on-jam", epoch: 0, measurementEpoch: 0, deliveredAt: 0 };
    w.intel.a.contacts = [bearing]; ship.receivedIntel.contacts = { estimate: bearing };
    return { w, ship };
  };
  const sequence = (ship, coast, timeout) => ({ duration: 60, groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "coast", duration: coast }, { mode: "strike", contactId: "estimate", horizon: 180, timeout }] } }] });
  const late = setup(), result = S.validateCommands(late.w, "a", sequence(late.ship, 20, 240));
  const warning = result.warnings.find(x => x.code === "STRIKE_STANDING_INTENT_TIMEOUT");
  assert.equal(warning.blocking, false);
  assert.equal(warning.shipId, late.ship.id);
  assert.equal(warning.legIndex, 1);
  assert.equal(warning.rolloutEnd, 60);
  assert.ok(warning.predictedTime > 60 && /standing intent/.test(warning.message) && warning.recovery);
  const early = setup();
  assert.throws(() => S.validateCommands(early.w, "a", sequence(early.ship, 5, 30)), e =>
    e.issues.some(i => i.code === "PREDICTED_GOAL_TIMEOUT"), "a timeout inside the rollout still blocks");
  const crash = setup(0), body = crash.w.bodies.filter(b => (b.layer ?? 0) === 0 && b.radius > 100)
    .sort((a, b) => b.radius - a.radius)[0], pose = S.bodyPose(crash.w.bodies, body.id, crash.w.time);
  Object.assign(crash.ship, { layer: 0, x: pose.x + body.radius + 3000, y: pose.y, vx: (pose.vx || 0) - 240, vy: pose.vy || 0 });
  assert.throws(() => S.validateCommands(crash.w, "a", sequence(crash.ship, 20, 240)), e =>
    e.issues.some(i => i.code === "PREDICTED_SURFACE_IMPACT"), "collision inside the rollout still blocks");
});

test("strike is explicit: armed intercept still finishes at weapon range and unarmed strike rejects structurally", () => {
  const w = dartWorld();
  S.applyCommands(w, "a", command(w, "least-time", { horizon: 180 }));
  rollout(w, 140);
  assert.equal(w.ships[0].interceptPlan.completionKind, "weapon-range");
  assert.equal(w.ships[0].interceptPlan.execution.terminalReason, "entered-weapon-range");
  assert.equal(w.ships[0].interceptPlan.terminalGuidance, undefined);
  const unarmed = world();
  assert.throws(() => S.validateCommands(unarmed, "a", strikeCommand(unarmed)), e =>
    e.code === "INVALID_COMMAND" && e.issues.some(i => i.code === "STRIKE_REQUIRES_WARHEAD" &&
      i.shipId === unarmed.ships[0].id && i.path.endsWith(".mode") && !!i.recovery));
});

test("same-command separated payload uses identical strike guidance to a standalone hull", () => {
  const w = dartWorld(), parent = w.ships[0];
  const standalone = dartWorld({}, { drive: 1, warhead: 1 });
  const moduleIds = ["drive", "warhead"].map(type => parent.inventory.find(m => m.type === type).id);
  const cmd = strikeCommand(w); cmd.groups[0].shipIds = ["a-payload"];
  cmd.reconfigure = [{ kind: "separate", shipId: parent.id, moduleIds, childId: "a-payload" }];
  cmd.continue = [parent.id];
  assert.equal(S.validateSubmission(w, "a", cmd).valid, true);
  S.applyCommands(w, "a", cmd);
  S.applyCommands(standalone, "a", strikeCommand(standalone));
  const child = w.ships.find(s => s.id === "a-payload"), direct = standalone.ships[0];
  assert.equal(child.flight.mode, "strike");
  assert.ok(child.receivedIntel.contacts.estimate);
  for (let tick = 0; tick < 2800; tick++) {
    const time = tick / 20;
    for (const [ship, board] of [[child, w], [direct, standalone]]) {
      const force = S.navigation(ship, ship.flight, board.bodies, time, board.intel.a.contacts);
      Object.assign(ship, S.integrate(board.bodies, ship, time, .05, force, S.mass(ship)));
      I.update(ship, ship.flight, time + .05, board.intel.a.contacts, S);
    }
  }
  assert.ok(Math.abs(child.x - direct.x) < 1e-8 && Math.abs(child.y - direct.y) < 1e-8);
  assert.equal(child.interceptPlan.execution.terminalReason, "reached-fuse-range");
  assert.equal(direct.interceptPlan.execution.terminalReason, "reached-fuse-range");
});

for (const maneuver of [false, true]) test(`strike homes to fuse range on ${maneuver ? "maneuvering, delayed allied" : "constant-velocity"} delivered estimates`, () => {
  const w = dartWorld(), s = w.ships[0], target = w.intel.a.contacts[0];
  const cmd = strikeCommand(w, { emergencyPower: true });
  S.applyCommands(w, "a", cmd);
  const run = initial => {
    const copy = S.clone(initial), ship = copy.ships[0], contact = copy.intel.a.contacts[0];
    let stagingThrust = false, closest = Infinity;
    for (let tick = 0; tick <= 3600 && !ship.interceptPlan?.execution?.terminalReason; tick++) {
      const time = tick / 20;
      if (maneuver && tick % 20 === 0) {
        // A report measured two seconds earlier reaches this receiver now.
        const epoch = Math.max(0, time - 2), ay = .08;
        Object.assign(contact, { epoch, deliveredAt: time, y: 600 + .5 * ay * epoch ** 2, vy: ay * epoch,
          x: 30000 + 20 * epoch });
      }
      const force = I.guide(ship, ship.flight, copy.bodies, time, [contact], S);
      assert.ok(Math.hypot(force.x, force.y) <= S.driveForce(ship, true) + 1e-8);
      if (ship.interceptPlan?.execution?.distance < 2000 && ship.interceptPlan.execution.distance > 6)
        stagingThrust ||= Math.hypot(force.x, force.y) > 0;
      Object.assign(ship, S.integrate(copy.bodies, ship, time, .05, force, S.mass(ship)));
      I.update(ship, ship.flight, time + .05, [contact], S);
      const q = { x: contact.x + contact.vx * (time + .05 - contact.epoch),
        y: contact.y + contact.vy * (time + .05 - contact.epoch) };
      closest = Math.min(closest, Math.hypot(ship.x - q.x, ship.y - q.y));
    }
    return { ship, stagingThrust, closest };
  };
  const first = run(w), second = run(w);
  assert.deepEqual(first, second, "deterministic with the same delivered stream");
  assert.equal(first.ship.interceptPlan.completionKind, "fuse-range");
  assert.equal(first.ship.interceptPlan.completionRange, B.WARHEAD_CONFIG.proximityRange);
  assert.equal(first.ship.interceptPlan.execution.terminalReason, "reached-fuse-range");
  assert.equal(first.ship.interceptPlan.execution.complete, true);
  assert.ok(first.stagingThrust, "2,000 km entry must not stop thrust");
  assert.ok(first.closest <= B.WARHEAD_CONFIG.proximityRange);
  assert.equal(first.ship.interceptPlan.target.positionSigma, target.positionSigma);
  assert.equal(s.flight.mode, "strike");
});

test("terminal failure reasons stop later legs; lost drives leave the surviving warhead ballistic", () => {
  for (const reason of ["lost-track", "stale-track", "propulsion-lost", "warhead-lost", "timeout"]) {
    const w = dartWorld(), s = w.ships[0], contacts = w.intel.a.contacts;
    S.applyCommands(w, "a", { groups: [{ shipIds: [s.id], flight: { mode: "sequence", legs: [
      { mode: "strike", contactId: "estimate", horizon: 180, timeout: 180 },
      { mode: "burn", heading: 0, power: 1, duration: 10 },
    ] } }] }, { assess: false });
    const leg = S.activeFlight(s, s.flight, w.bodies, 0, contacts);
    I.guide(s, leg, w.bodies, 0, contacts, S);
    let at = .05;
    if (reason === "lost-track") contacts.length = 0;
    if (reason === "stale-track") contacts[0].epoch = -181;
    if (reason === "propulsion-lost") s.inventory.filter(m => m.type === "drive").forEach(m => m.hp = 0);
    if (reason === "warhead-lost") s.inventory.filter(m => m.type === "warhead").forEach(m => m.hp = 0);
    if (reason === "timeout") at = 180;
    assert.deepEqual(I.guide(s, leg, w.bodies, at, contacts, S), { x: 0, y: 0 });
    if (["lost-track", "stale-track"].includes(reason)) {
      assert.equal(s.interceptPlan.status, "waiting");
      assert.equal(s.interceptPlan.execution.trackWarning, reason === "stale-track" ? "track-too-old" : "none-yet");
      assert.equal(S.activeFlight(s, s.flight, w.bodies, at, contacts).mode, "strike");
      assert.equal(s.flightProgress.index, 0, "waiting guidance cannot advance later legs");
      continue;
    }
    assert.equal(s.interceptPlan.execution.terminalReason, reason);
    assert.notEqual(s.interceptPlan.execution.complete, true);
    assert.equal(S.activeFlight(s, s.flight, w.bodies, at, contacts).mode, "coast");
    assert.equal(s.flightProgress.status, "failed");
    assert.equal(s.flightProgress.failure.code, "STRIKE_TERMINATED");
    assert.equal(s.flightProgress.index, 0);
    if (reason !== "warhead-lost") assert.ok(s.inventory.some(m => m.type === "warhead" && m.hp > 0));
  }
});

for (const [rulesVersion, reason] of [[17, "reached-fuse-range"], [18, "detonation-commanded"]])
test(`rules ${rulesVersion} terminal preview and ordinary execution agree through ${reason}`, () => {
  const w = dartWorld({ rulesVersion }), cmd = strikeCommand(w);
  const forecast = S.preview(w, "a", cmd, { horizon: 140 }).paths[0];
  S.applyCommands(w, "a", cmd); rollout(w, 140);
  assert.equal(w.ships[0].interceptPlan.execution.terminalReason, reason);
  assert.equal(forecast.intercept.execution.terminalReason, reason);
  assert.ok(Math.abs(w.ships[0].x - forecast.points.at(-1).x) < 1e-6);
  assert.ok(Math.abs(w.ships[0].y - forecast.points.at(-1).y) < 1e-6);
});

test("a newly delivered fix cannot retrospectively manufacture a fuse-range crossing", () => {
  const w = dartWorld(), s = w.ships[0], target = w.intel.a.contacts[0];
  S.applyCommands(w, "a", strikeCommand(w));
  const force = S.navigation(s, s.flight, w.bodies, 0, [target]);
  Object.assign(s, S.integrate(w.bodies, s, 0, 1, force, S.mass(s)));
  Object.assign(target, { epoch: 1, deliveredAt: 1, x: 120, y: 0, vx: 0, vy: 0 });
  I.update(s, s.flight, 1, [target], S);
  assert.notEqual(s.interceptPlan.execution.complete, true);
});

test("standing strike ignores newer commander-only evidence until it reaches this receiver", () => {
  const w = dartWorld(), s = w.ships[0];
  S.applyCommands(w, "a", strikeCommand(w));
  const baseline = S.clone(s);
  Object.assign(w.intel.a.contacts[0], { epoch: 1, deliveredAt: 1, y: 10000 });
  const force = S.navigation(s, s.flight, w.bodies, 1, w.intel.a.contacts);
  const original = S.navigation(baseline, baseline.flight, w.bodies, 1, []);
  assert.deepEqual(force, original);
  assert.equal(s.interceptPlan.execution.targetEpoch, 0);
});

test("projected state and fresh relay delivery cannot freshen stale strike evidence", () => {
  const w = dartWorld(), s = w.ships[0];
  S.applyCommands(w, "a", strikeCommand(w, { horizon: 300 }));
  const contact = s.receivedIntel.contacts.estimate;
  Object.assign(contact, { epoch: 181, deliveredAt: 181, measurementEpoch: 0 });
  assert.deepEqual(S.navigation(s, s.flight, w.bodies, 181, []), { x: 0, y: 0 });
  assert.equal(s.interceptPlan.execution.trackWarning, "track-too-old");
  w.time = 181;
  assert.equal(S.activeFlight(s, s.flight, w.bodies, w.time).mode, "strike");
  const P = require("../play-state.js"), view = P.commander(S.observe(w, "a"));
  const projected = P.mission(view, view.own.find(ship => ship.id === s.id));
  assert.equal(projected.activeFlight.mode, "strike");
  assert.notEqual(projected.flightStatus, "failed");
  assert.equal(s.interceptPlan.execution.phase, "waiting-for-track");
});

for (const mode of ["intercept", "strike"]) test(`${mode} resolves promoted relay aliases in orders, previews and standing guidance`, () => {
  const w = dartWorld(), s = w.ships[0], F = require("../fleet-intelligence.js");
  const cmd = mode === "strike" ? strikeCommand(w) : command(w, "least-time", { horizon: 180 });
  S.applyCommands(w, "a", cmd);
  S.navigation(s, s.flight, w.bodies, 0, w.intel.a.contacts);
  F.ensure(s).contacts.estimate ||= S.clone(w.intel.a.contacts[0]);
  const survivor = { ...w.intel.a.contacts[0], id: "local-origin", epoch: 1, deliveredAt: 1, y: 650 };
  F.promoteContact(w, s, s.receivedIntel.contacts.estimate, survivor);
  s.receivedIntel.contacts[survivor.id] = survivor;
  w.intel.a.contacts.push(survivor);
  w.time = 1;
  const contacts = S.guidanceContacts(w, s);
  assert.ok(contacts.some(c => c.id === survivor.id && c.aliases.includes("estimate")));
  const force = S.navigation(s, s.flight, w.bodies, 1, contacts);
  const plan = s.interceptPlan;
  assert.ok(Number.isFinite(force.x) && Math.hypot(force.x, force.y) > 0);
  assert.notEqual(plan.execution.terminalReason, "lost-track");
  if (mode === "strike") assert.equal(plan.execution.targetEpoch, 1);
  const standing = S.clone(s);
  Object.assign(standing, { x: survivor.x, y: survivor.y });
  I.update(standing, standing.flight, 1, contacts, S);
  assert.equal(standing.interceptPlan.execution.terminalReason,
    mode === "strike" ? "reached-fuse-range" : "entered-weapon-range");
  const validation = S.validateCommands(w, "a", cmd);
  assert.equal(validation.contactResolutions[0].to, survivor.id);
  const forecast = S.preview(w, "a", cmd, { horizon: 2 }).paths[0];
  assert.equal(forecast.intercept.target.id, survivor.id);
  S.applyCommands(w, "a", cmd);
  assert.equal(s.flight.contactId, survivor.id);
});
test("separated strike resolves the parent's retired contact alias", () => {
  const w = dartWorld(), parent = w.ships[0], F = require("../fleet-intelligence.js");
  const target = { ...w.intel.a.contacts[0], id: "stable-origin" };
  F.ensure(parent).contactAliases = { estimate: target.id };
  parent.receivedIntel.contacts[target.id] = target;
  w.intel.a.contacts = [target];
  const cmd = strikeCommand(w);
  cmd.groups[0].shipIds = ["a-payload"];
  cmd.continue = [parent.id];
  cmd.reconfigure = [{ kind: "separate", shipId: parent.id, childId: "a-payload",
    moduleIds: ["drive", "warhead"].map(type => parent.inventory.find(m => m.type === type).id) }];
  assert.equal(S.validateSubmission(w, "a", cmd).valid, true);
  S.applyCommands(w, "a", cmd);
  const child = w.ships.find(s => s.id === "a-payload");
  assert.equal(child.flight.contactId, target.id);
  assert.ok(child.receivedIntel.contacts[target.id]);
  assert.ok(Math.hypot(...Object.values(S.navigation(child, child.flight, w.bodies, 0, []))) > 0);
});

for (const separate of [false, true])
test(`${separate ? "separated" : "standalone"} strike reaches the physical proximity fuse`, async () => {
  const w = dartWorld(), parent = w.ships[0], target = w.ships[1];
  Object.assign(parent, { x: 20000, y: 600 });
  Object.assign(target, { x: 30000, y: 600, vx: 20, vy: 0, layer: 2 });
  for (const module of target.inventory.filter(m => m.type === "warhead")) module.hp = 0;
  S.Topology.derive(target);
  const cmd = strikeCommand(w, { horizon: 60 });
  if (separate) {
    cmd.groups[0].shipIds = ["a-payload"];
    cmd.continue = [parent.id];
    cmd.reconfigure = [{ kind: "separate", shipId: parent.id, childId: "a-payload",
      moduleIds: ["drive", "warhead"].map(type => parent.inventory.find(m => m.type === type).id) }];
  }
  assert.equal(S.validateSubmission(w, "a", cmd).valid, true);
  S.applyCommands(w, "a", cmd);
  const s = separate ? w.ships.find(s => s.id === "a-payload") : parent;
  for (let turn = 0; turn < 3 && s.alive && target.alive; turn++) await S.advance(w, 60);
  assert.ok(w.events.some(e => e.type === "combat-blast"),
    "blast receipts confirm physical detonation, not an estimated guidance hit");
  assert.ok(!w.ships.find(ship => ship.id === s.id).alive);
  assert.ok(!w.ships.find(ship => ship.id === target.id).alive);
});
