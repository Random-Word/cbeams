"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const S = require("../system-model.js");
const Commands = require("../play-commands.js"), Play = require("../play-state.js");
const historicalGravity = require("./helpers/historical-gravity.cjs");

function captureApproachFixture(leadCaptureCount = 1) {
  const w = S.create(1573, 12, { objectiveVisibility: "public-v1", relicCount: 3, victoryTarget: 2 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
    plan.ships.forEach((s, i) => { s.modules = { drive: i ? 1 : 2, capture: side === "a" && i === 0 ? leadCaptureCount : 1 }; });
    S.deploy(w, side, plan);
  }
  const body = w.bodies.find(b => b.id === w.relics[0].bodyId), pose = S.bodyPose(w.bodies, body.id, 0);
  w.ships.filter(s => s.side === "a").forEach((s, i) => Object.assign(s, { layer: 0,
    x: pose.x + body.radius + 1200 + i * 200, y: pose.y, vx: pose.vx, vy: pose.vy }));
  return { w, body, pose, context: { bodies: w.bodies, rules: S.rulesFor(w) } };
}
test("capture approach waits for orbit, captures, then holds instead of coasting into the surface", () => {
  const { w, body, context } = captureApproachFixture();
  const flight = Commands.captureApproach({ bodyId: body.id }, context), original = S.clone(w);
  const command = { groups: [{ shipIds: ["a-1"], flight }] };
  const preview = S.preview(w, "a", command, { horizon: 5000 }), path = preview.paths[0];
  assert.deepEqual(w, original, "preview installs nothing");
  assert.equal(path.failure, null);
  assert.equal(path.status, "complete");
  assert.ok(path.milestones.pickupAt > path.captureApproach.orbitArrival.epoch);
  assert.deepEqual(path.transitions.map(t => t.mode), ["orbit", "capture", "orbit"]);
  const arrival = path.captureApproach.orbitArrival;
  assert.ok(arrival.epoch < 600 && arrival.geometryMet);
  assert.ok(arrival.altitude <= 160 && arrival.captureSpeedResidual <= 8);
  assert.ok(arrival.propulsiveDeltaV > 0);
  assert.equal(path.captureApproach.fuel.modeled, false);
  assert.equal(path.captureApproach.final.geometryMet, true, "post-pickup orbit remains held");
  assert.deepEqual(Play.compactAgentPreview(preview, { command }).paths[0].captureApproach, path.captureApproach);
  const direct = S.preview(w, "a", { groups: [{ shipIds: ["a-1"],
    flight: { mode: "capture", bodyId: body.id } }] }, { horizon: 600 }).paths[0];
  assert.ok(direct.captureApproach.orbitArrival.geometryMet, "ordinary capture exposes its existing orbit guidance");
  const failed = S.preview(w, "a", { groups: [{ shipIds: ["a-1"],
    flight: Commands.captureApproach({ bodyId: body.id, approachTimeout: 1 }, context) }] }, { horizon: 60 }).paths[0];
  assert.equal(failed.failure.code, "GOAL_TIMEOUT");
  assert.equal(failed.milestones.pickupAt, null);
  assert.deepEqual(failed.transitions, [], "a failed arrival cannot release capture or later hold");
});
test("capture-ready group preset preserves ship patches and reports independent per-member arrivals", () => {
  const { w, body, context } = captureApproachFixture();
  const input = { phase: "orders", command: { groups: [{ shipIds: ["a-1"], systems: { laser: { enabled: false } } }] } };
  const draft = Commands.compose(input, { shipIds: ["a-1", "a-2"],
    patch: { flightPreset: { kind: "capture-approach", bodyId: body.id, capture: false } } }, context);
  assert.equal(input.command.groups[0].flight, undefined);
  assert.equal(draft.command.groups[0].systems.laser.enabled, false);
  const preview = S.preview(w, "a", draft.command, { horizon: 900 });
  const members = preview.paths.filter(p => p.id.startsWith("a-"));
  assert.equal(members.length, 2);
  assert.ok(members.every(p => p.captureApproach.orbitArrival.geometryMet && !p.failure));
  assert.notEqual(members[0].captureApproach.orbitArrival.epoch, members[1].captureApproach.orbitArrival.epoch);
  assert.ok(members.every(p => p.milestones.pickupAt === null), "group orbit is not implicit capture");
  const pose = S.bodyPose(w.bodies, body.id, w.time), radius = body.radius + 80;
  Object.assign(w.ships[0], { x: pose.x + radius, y: pose.y, vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / radius) });
  const ready = S.preview(w, "a", draft.command, { horizon: 1 }).paths.find(p => p.id === "a-1").captureApproach;
  assert.equal(ready.captureReady.etaSeconds, 0, "already eligible geometry does not acquire a spurious forecast delay");
});
test("capture-approach from the arrival layer composes explicit public gateway legs; body legs there name the route", () => {
  const w = S.create(1573, 12, { objectiveVisibility: "public-v1", relicCount: 3, victoryTarget: 2 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival); plan.ships = plan.ships.slice(0, 1);
    S.deploy(w, side, plan);
  }
  const obs = S.observe(w, "a"), ship = obs.own[0], bodyId = obs.publicRelicSites[0].bodyId;
  assert.equal(ship.layer, 2);
  const context = { bodies: obs.bodies, rules: obs.rules, own: obs.own, gateways: obs.gateways };
  const draft = Commands.compose({ phase: "orders", turn: obs.turn, command: { groups: [] } },
    { shipId: ship.id, patch: { flightPreset: { kind: "capture-approach", bodyId } } }, context);
  const legs = draft.command.groups[0].flight.legs;
  assert.deepEqual(legs.map(l => l.mode), ["translate", "translate", "orbit", "capture", "orbit"]);
  assert.deepEqual(legs.slice(0, 2).map(l => l.toLayer), [1, 0]);
  const view = Play.commander(obs), route = Play.publicRoutes(view, ship, bodyId, { cruise: true }).routes[0];
  assert.deepEqual(legs.slice(0, 2).map(l => l.nodeId), route.steps.map(s => s.nodeId), "shortest public chain");
  assert.equal(S.validateCommands(w, "a", { groups: draft.command.groups }, { assess: false }).ok ?? true, true);
  const explicit = Commands.compose({ phase: "orders", command: { groups: [] } }, { shipId: ship.id,
    patch: { flightPreset: { kind: "capture-approach", bodyId, gateways: route.steps.map(s => s.nodeId), transitTimeout: 3000 } } }, context);
  assert.deepEqual(explicit.command.groups[0].flight.legs.slice(0, 2).map(l => l.timeout), [3000, 3000]);
  assert.throws(() => Commands.compose({ phase: "orders", command: { groups: [] } }, { shipId: ship.id,
    patch: { flightPreset: { kind: "capture-approach", bodyId, gateways: [route.steps[1].nodeId, route.steps[0].nodeId] } } }, context),
  error => error.issues[0].path === "patch.flightPreset.gateways[0]" && error.issues[0].alternatives.length > 0);
  // A raw body leg from layer 2 is still rejected, with the exact template call.
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false }),
    error => error.issues[0].code === "BODY_LAYER" && /capture-approach/.test(error.issues[0].recovery) &&
      error.issues[0].suggestedGateways.join() === route.steps.map(s => s.nodeId).join());
  // In layer 0, a module capture task whose hull flight does not approach is warned, naming the template.
  const hull = w.ships.find(s => s.id === ship.id), capture = hull.inventory.find(m => m.type === "capture");
  const pose = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(hull, { layer: 0, x: pose.x + 60000, y: pose.y, vx: pose.vx, vy: pose.vy });
  const mission = { [capture.id]: { mode: "capture", bodyId } };
  const coasting = S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "coast" },
    moduleMissions: mission }] }, { assess: false });
  const warning = coasting.warnings.find(x => x.code === "CAPTURE_NOT_APPROACHING");
  assert.equal(warning.moduleId, capture.id);
  assert.match(warning.recovery, /capture-approach/);
  const local = Commands.captureApproach({ bodyId }, { ...context, own: [{ ...ship, layer: 0 }], shipId: ship.id });
  assert.deepEqual(local.legs.map(l => l.mode), ["orbit", "capture", "orbit"]);
  const routed = S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: local,
    moduleMissions: mission }] }, { assess: false });
  assert.equal((routed.warnings || []).some(x => x.code === "CAPTURE_NOT_APPROACHING"), false);
});
test("capture approach diagnostics skip only the occupied module on a departing carrier", () => {
  const { w, body } = captureApproachFixture(2), ship = w.ships[0];
  const [loaded, spare] = ship.inventory.filter(m => m.type === "capture");
  const mission = { mode: "capture", bodyId: body.id };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id],
    moduleMissions: { [loaded.id]: mission, [spare.id]: mission } }] }, { assess: false });
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "escape", heading: 0 } }] };
  const warnedModules = () => S.validateCommands(w, "a", command, { assess: false }).warnings
    .filter(x => x.code === "CAPTURE_NOT_APPROACHING").map(x => x.moduleId);

  assert.deepEqual(warnedModules(), [loaded.id, spare.id]);
  Object.assign(w.relics[0], { kind: "carried", moduleId: loaded.id, carrierId: ship.id, bodyId: null });
  assert.deepEqual(warnedModules(), [spare.id]);
});
test("cover-orbit timeout reports the unmet geometry rather than suggesting a passing timeout", () => {
  const { w, body } = captureApproachFixture(), ship = w.ships[0];
  const flight = { mode: "sequence", legs: [{ mode: "orbit", bodyId: body.id,
    altitude: 80, arrivalAngle: 1, timeout: .05 }] };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false });
  S.activeFlight(ship, ship.flight, w.bodies, w.time + .1);
  const failure = ship.flightProgress.failure;
  assert.equal(failure.code, "GOAL_TIMEOUT");
  assert.ok(failure.unmet.some(r => r.field === "altitudeError" && r.actual > r.max && r.unit === "km"));
  assert.ok(failure.unmet.some(r => r.field === "angleError" && r.unit === "rad"));
  assert.match(failure.recovery, /precise cover orbit.*circular velocity and phase/);
  assert.match(failure.recovery, /capture-ready/);
});
test("moving waypoint warning distinguishes linear target drift from capture-band hull guidance", () => {
  const { w, body, pose } = captureApproachFixture(), ship = w.ships[0];
  const point = { x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx + 5, vy: pose.vy };
  const capture = ship.inventory.find(m => m.type === "capture");
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "waypoint", point },
    moduleMissions: { [capture.id]: { mode: "capture", bodyId: body.id } } }] };
  const before = S.clone(w);
  const result = S.validateCommands(w, "a", command, { assess: false });
  assert.deepEqual(w, before);
  const warning = result.warnings.find(w => w.code === "MOVING_WAYPOINT_FRAME");
  assert.equal(warning.sample.withinBand, false);
  assert.ok(warning.sample.altitudeKm > warning.sample.captureBandKm);
  assert.match(warning.sample.basis, /Target point only/);
  assert.match(warning.epochBasis, /activation/);
  assert.match(warning.recovery, /actual hull's altitude and velocity/);
  capture.captureState = { flight: { mode: "capture", bodyId: body.id } };
  command.groups[0].moduleMissions[capture.id] = null;
  const cancelled = S.validateCommands(w, "a", command, { assess: false }).warnings.find(w => w.code === "MOVING_WAYPOINT_FRAME");
  assert.equal(cancelled.bodyId, undefined, "Explicit cancellation must not reuse retained capture tasking.");
  assert.equal(cancelled.sample, undefined);
  command.groups[0].flight.point = { ...point, vx: 0, vy: 0 };
  assert.equal((S.validateCommands(w, "a", command, { assess: false }).warnings || []).some(w => w.code === "MOVING_WAYPOINT_FRAME"), false);
});
test("approach diagnostics distinguish hard altitude bounds, forecast collision and timeout exhaustion", () => {
  const { w, body, context } = captureApproachFixture(), ship = w.ships[0];
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id],
    flight: { mode: "orbit", bodyId: body.id, altitude: 5 } }] }),
  e => e.issues?.some(i => i.category === "hard-limit" && i.shipId === ship.id &&
    i.field === "altitude" && i.actual === 5 && i.min === 10 && /80 km.*160/.test(i.recovery)));
  ship.vx -= 600;
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id],
    flight: Commands.captureApproach({ bodyId: body.id, capture: false }, context) }] }),
  e => e.issues?.some(i => i.category === "guidance-forecast" && i.shipId === ship.id && i.legIndex === 0 &&
    i.field === "trajectory.surfaceClearance" && i.actual < i.min && /does not prove/.test(i.recovery)));
  const normalized = Commands.forecastDiagnostics({ code: "GOAL_TIMEOUT", time: 50, reached: false,
    limits: { elapsed: 10, timeout: 10 } }, 40);
  assert.equal(normalized.category, "guidance-forecast");
  assert.equal(normalized.estimatedCompletionEpoch, null);
  assert.equal(normalized.actual, 10); assert.equal(normalized.max, 10);
});

function world(pad = 0) {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    if (side === "a" && pad) plan.ships[0].modules = { ...plan.ships[0].modules,
      sensor: plan.ships[0].modules.sensor + pad };
    S.deploy(w, side, plan);
  }
  return w;
}
function arrival() {
  // Reuse the reported courier's hardware/velocity on v17's half-size map with doubled thrust.
  const w = world(7);
  historicalGravity(w);
  assert.ok(Math.abs(S.acceleration(w.ships[0]) - .3556) < .02);
  Object.assign(w.ships[0], { x: -219344.72629485715, y: 50183.50536477794,
    vx: 113.4417574692502, vy: -39.12758186098161, layer: 2 });
  const command = { duration: 900, groups: [{ shipIds: ["a-1"], flight: { mode: "sequence", legs: [
    { mode: "translate", nodeId: "gate-1-2-1-5", toLayer: 1, timeout: 21600 },
    { mode: "translate", nodeId: "gate-0-1-1-6", toLayer: 0, timeout: 21600 },
    { mode: "orbit", bodyId: "planet-1", altitude: 80, direction: 1, timeout: 21600 },
  ] } }] };
  return { w, command };
}
function holding(bodyId = "planet-1", direction = 1, altitude = 80) {
  const w = world(), ship = w.ships[0], body = w.bodies.find(b => b.id === bodyId);
  const pose = S.bodyPose(w.bodies, bodyId, 0), r = body.radius + altitude, speed = direction * Math.sqrt(body.mu / r);
  Object.assign(ship, { layer: 0, x: pose.x + r, y: pose.y, vx: pose.vx, vy: pose.vy + speed });
  const leg = { mode: "orbit", bodyId, altitude, direction, timeout: 21600 };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [leg] } }] }, { assess: false });
  S.activeFlight(ship, ship.flight, w.bodies, 0);
  return { w, ship, leg };
}
function centerAcceleration(bodies, body, at) {
  if (!body.parentId) return { x: 0, y: 0 };
  const parent = bodies.find(b => b.id === body.parentId), p = S.bodyPose(bodies, body.id, at);
  const q = S.bodyPose(bodies, parent.id, at), a = centerAcceleration(bodies, parent, at), n = 2 * Math.PI / body.period;
  return { x: a.x - n ** 2 * (p.x - q.x), y: a.y - n ** 2 * (p.y - q.y) };
}
function trace(w, end, { maxStep = Infinity, direction = 1, bodyId = "planet-1", altitude = 80 } = {}) {
  const ship = w.ships[0], body = w.bodies.find(b => b.id === bodyId), omega = Math.sqrt(body.mu / (body.radius + altitude) ** 3);
  const work = {}, leg = { mode: "orbit", bodyId, altitude, direction };
  while (w.time < end - 1e-8 && ship.alive) {
    const dt = Math.min(maxStep, S.stepSize(w, end - w.time));
    const phase = ship.flightProgress?.status === "complete" ? "hold" : String(ship.flightProgress?.index ?? 0);
    const b = work[phase] ||= { duration: 0, deltaV: 0, reversals: 0, reversalImpulse: 0,
      idealDeltaV: 0, maxAltitudeError: 0, maxVelocityError: 0, netX: 0, netY: 0, steps: 0, last: null };
    const force = S.gatewayForce(ship, w.bodies, w.time), m = S.mass(ship), a = S.acceleration(ship);
    const x = force.x / m, y = force.y / m, magnitude = Math.hypot(x, y), active = magnitude > Math.max(1e-7, a * 1e-4);
    assert.ok(magnitude <= a + 1e-10, "ordinary surviving-drive force limit");
    assert.ok(dt > 0 && Number.isFinite(dt));
    b.duration += dt; b.deltaV += magnitude * dt; b.steps++; b.netX += x * dt; b.netY += y * dt;
    if (b.last && active && b.last.active && omega * Math.max(dt, b.last.dt) < Math.PI / 4 &&
      x * b.last.x + y * b.last.y < 0) {
      b.reversals++;
      b.reversalImpulse += Math.min(magnitude * dt, b.last.magnitude * b.last.dt);
    }
    b.last = { x, y, dt, magnitude, active };
    if (phase === "hold") {
      for (const [pose, at] of [[ship, w.time],
        [{ ...ship, ...S.integrate(w.bodies, ship, w.time, dt / 2, force, m) }, w.time + dt / 2]]) {
        const g = S.flightGoal(pose, leg, w.bodies, at);
        b.maxAltitudeError = Math.max(b.maxAltitudeError, g.altitudeError);
        b.maxVelocityError = Math.max(b.maxVelocityError, g.velocityError);
      }
    }
    if (phase === "hold" || phase === "2") {
      const p = S.bodyPose(w.bodies, bodyId, w.time), dx = ship.x - p.x, dy = ship.y - p.y, r = Math.hypot(dx, dy);
      const center = centerAcceleration(w.bodies, body, w.time), g = S.gravity(w.bodies, ship, w.time);
      b.idealDeltaV += Math.hypot(center.x - body.mu * dx / r ** 3 - g.x,
        center.y - body.mu * dy / r ** 3 - g.y) * dt;
    }
    S.moveShips(w, dt); w.time += dt;
    S.activeFlight(ship, ship.flight, w.bodies, w.time);
    assert.ok(Math.hypot(ship.vx, ship.vy) <= S.RULES.maxSpeed + 1e-8);
  }
  for (const b of Object.values(work)) delete b.last;
  return { time: w.time, alive: ship.alive, work, final: S.clone(ship) };
}

test("reported courier pose/orders acquire orbit and maintain it without cadence-scale thrust chatter", t => {
  const { w, command } = arrival(), original = S.clone(w);
  const prediction = S.preview(w, "a", command, { horizon: 64800 }).paths[0];
  assert.deepEqual(w, original);
  assert.equal(prediction.failure, null);
  assert.equal(prediction.status, "complete");
  S.applyCommands(w, "a", command, { assess: false });
  const result = trace(w, 64800), hold = result.work.hold;
  assert.equal(result.alive, true);
  assert.deepEqual(result.final.flightProgress.transitions, prediction.transitions);
  for (const key of ["x", "y", "vx", "vy"]) assert.equal(result.final[key], prediction.points.at(-1)[key]);
  const integral = Object.values(result.work).reduce((n, b) => n + b.deltaV, 0);
  assert.ok(Math.abs(integral - prediction.propulsion.deltaV) < 1e-8, "preview reports the actual propulsive integral");
  assert.ok(hold.deltaV > .5, JSON.stringify(hold));
  assert.ok(hold.idealDeltaV > .5 && hold.deltaV < hold.idealDeltaV + 1, "physical maintenance plus settling, not a zero-force hold");
  assert.ok(hold.maxAltitudeError <= 10 && hold.maxVelocityError <= .5, JSON.stringify(hold));
  assert.equal(hold.reversals, 0);
  assert.ok(result.work["2"].reversalImpulse < result.work["2"].deltaV * .01,
    "acquisition reversals cannot become cadence-scale impulse waste");
  assert.ok(result.work["2"].deltaV < 1100 + result.work["2"].idealDeltaV,
    "bounded transfer cost beyond the prescribed frame's physical compensation");
  t.diagnostic(JSON.stringify({ transitions: prediction.transitions, acquisitionDeltaV: result.work["2"].deltaV,
    maintenance: hold, totalDeltaV: integral }));
});

test("physical orbit maintenance converges from native steps through tactical 0.05-second partitions", t => {
  const results = [];
  for (const maxStep of [Infinity, 1, .5, .05]) {
    const { w, ship } = holding();
    ship.x += 5; ship.vx += .03; ship.vy += .02;
    const result = trace(w, 5000, { maxStep }), h = result.work.hold;
    assert.equal(result.alive, true);
    assert.ok(h.maxAltitudeError < 10 && h.maxVelocityError < .5, JSON.stringify(h));
    assert.ok(h.deltaV > .02 && Math.abs(h.deltaV - h.idealDeltaV) < .15, JSON.stringify(h));
    assert.ok(h.reversals <= 2 && h.reversalImpulse < .001, JSON.stringify(h));
    results.push({ maxStep: Number.isFinite(maxStep) ? maxStep : "native", ...h,
      radiusError: S.flightGoal(result.final, { mode: "orbit", bodyId: "planet-1", altitude: 80, direction: 1 },
        w.bodies, w.time).altitudeError });
  }
  const [native, one, half, fine] = results;
  assert.ok(Math.abs(native.deltaV - fine.deltaV) < .01);
  assert.ok(Math.abs(one.deltaV - half.deltaV) < .001);
  assert.ok(Math.abs(half.deltaV - fine.deltaV) < .001);
  t.diagnostic(JSON.stringify(results));
});

test("both orbit directions and moon ephemeris acceleration retain bounded physical maintenance", () => {
  for (const bodyId of ["planet-1", "planet-1-moon-1"]) for (const direction of [-1, 1]) {
    const { w } = holding(bodyId, direction), result = trace(w, 6000, { bodyId, direction }), hold = result.work.hold;
    assert.equal(result.alive, true);
    assert.ok(hold.maxAltitudeError < 1 && hold.maxVelocityError < .05, JSON.stringify({ bodyId, direction, hold }));
    assert.ok(hold.deltaV > 0 && hold.deltaV < hold.idealDeltaV + .2, JSON.stringify({ bodyId, direction, hold }));
  }
});

test("circular free fall needs no fictitious drive but a perturbed orbit still commands bounded correction", () => {
  const { ship } = holding(), bodies = [{ id: "planet-1", kind: "planet", parentId: null, radius: 1000, mu: 8000 }];
  const flight = { mode: "orbit", bodyId: "planet-1", altitude: 80, direction: 1 };
  Object.assign(ship, { x: 1080, y: 0, vx: 0, vy: Math.sqrt(8000 / 1080) });
  const force = S.navigation(ship, flight, bodies, 0);
  assert.ok(Math.hypot(force.x, force.y) < 1e-12);
  const next = S.integrate(bodies, ship, 0, 10, force, S.mass(ship));
  assert.ok(Math.abs(Math.hypot(next.x, next.y) - 1080) < .00001, "actual gravity curves the orbit");
  ship.x += 20; ship.vx += .1;
  const correction = S.navigation(ship, flight, bodies, 0);
  assert.ok(Math.hypot(correction.x, correction.y) > .001);
  assert.ok(Math.hypot(correction.x, correction.y) <= S.acceleration(ship) * S.mass(ship));
});

test("public planet and moon frame feed-forward matches ephemeris velocity derivatives", () => {
  for (const bodyId of ["planet-1", "planet-1-moon-1"]) {
    const { w, ship, leg } = holding(bodyId), body = w.bodies.find(b => b.id === bodyId), h = .01;
    const before = S.bodyPose(w.bodies, bodyId, -h), after = S.bodyPose(w.bodies, bodyId, h);
    const radius = body.radius + 80, g = S.gravity(w.bodies, ship, 0), mass = S.mass(ship);
    const expected = { x: (after.vx - before.vx) / (2 * h) - body.mu / radius ** 2 - g.x,
      y: (after.vy - before.vy) / (2 * h) - g.y };
    const force = S.navigation(ship, leg, w.bodies, 0);
    for (const axis of ["x", "y"]) assert.ok(Math.abs(force[axis] / mass - expected[axis]) < 1e-8);
  }
});

test("orbit continuation and system-only edits preserve exact state and clocks without a private controller cache", () => {
  const { w } = holding();
  trace(w, 1200);
  const resumed = S.clone(w), progress = S.clone(resumed.ships[0].flightProgress), revision = resumed.ships[0].flightRevision;
  S.applyCommands(resumed, "a", { groups: [{ shipIds: ["a-1"], systems: { sensor: { active: false } } }] }, { assess: false });
  assert.deepEqual(resumed.ships[0].flightProgress, progress);
  assert.equal(resumed.ships[0].flightRevision, revision);
  const a = trace(w, 5000), b = trace(resumed, 5000);
  assert.deepEqual(a.work, b.work);
  for (const key of ["x", "y", "vx", "vy", "flightProgress"]) assert.deepEqual(a.final[key], b.final[key]);
});

for (const station of [false, true]) test(`digest-pinned accepted input replay reproduces real ${station ? "station-hold" : "standing-orbit"} force and resources`, async t => {
  const { ASSETS, digest } = require("../game-server.cjs"), { replayRecord, hash } = require("../system-service.cjs");
  const root = path.resolve(".test-work/orbit-pinned-" + crypto.randomUUID());
  await fs.mkdir(root, { recursive: true }); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const files = Object.fromEntries(await Promise.all(ASSETS.map(async name =>
    [name, await fs.readFile(path.join(__dirname, "..", name), "utf8")])));
  const buildId = digest(files, ASSETS);
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(root, name), content);
  const pinned = require(path.join(root, "system-model.js")), { w, ship, leg } = holding();
  if (station) Object.assign(ship, { vx: S.bodyPose(w.bodies, leg.bodyId, 0).vx, vy: S.bodyPose(w.bodies, leg.bodyId, 0).vy });
  const initialState = S.clone(w), initialPending = { a: null, b: null };
  const history = ["a", "b"].map(side => ({ side, phase: "orders", turn: 0, command: { duration: 300,
    groups: station && side === "a" ? [{ shipIds: [ship.id], flight: {
      mode: "orbit", bodyId: leg.bodyId, altitude: 80, arrivalAngle: 0, hold: "station" } }] : [] } }));
  const saved = { schemaVersion: 5, buildId, initialState, initialPending, history,
    continuation: { stateHash: hash(initialState), pendingHash: hash(initialPending) } };
  for (const event of history) S.applyCommands(w, event.side, event.command);
  await S.advance(w, 300);
  const replayed = await replayRecord(saved, pinned);
  assert.ok(w.time > 0);
  assert.equal(hash(replayed.world), hash(w));
  assert.equal(w.ships[0].flightProgress.status, "complete");
  t.diagnostic(JSON.stringify({ buildId, actualElapsed: w.time, stateHash: hash(w) }));
});
function moonApproachFixture() {
  const w = S.create(1573, 12, {});
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships.forEach(s => { s.modules = { drive: 4, capture: 1 }; s.systems.sensor.mode = "off"; s.systems.laser.enabled = false; });
    S.deploy(w, side, plan);
  }
  const moon = w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(w.bodies, moon.id, 0);
  Object.assign(w.ships.find(s => s.side === "a"), { layer: 0, x: pose.x + 60000, y: pose.y + 20000, vx: pose.vx, vy: pose.vy });
  const orbit = (extra = {}) => ({ duration: 600, groups: [{ shipIds: ["a-1"], flight: { mode: "sequence", legs: [
    { mode: "orbit", bodyId: moon.id, altitude: 80, timeout: 3000, ...extra }, { mode: "coast", duration: 10 }] } }] });
  return { w, moon, orbit };
}
test("arrivalAngle previews report powered phase acquisition, not an analytical drift wait", () => {
  const { w, moon, orbit } = moonApproachFixture();
  const plain = S.preview(w, "a", orbit(), { horizon: 3000 }).paths[0];
  const preview = S.preview(w, "a", orbit({ arrivalAngle: 2.5 }), { horizon: 3000 }), path = preview.paths[0];
  const period = 2 * Math.PI * Math.sqrt((moon.radius + 80) ** 3 / moon.mu);
  assert.equal(preview.warnings.some(x => x.code === "ORBIT_PHASE_NOT_STEERED"), false);
  const a = path.approach;
  assert.notEqual(a.insertionAt, plain.approach.insertionAt, "phase steering changes the approach");
  assert.ok(Math.abs(a.phase.periodSeconds - period) < 1e-6 && a.phase.requested === 2.5);
  assert.equal(a.phase.steering, "powered-shell");
  assert.equal(a.phase.waitSeconds, undefined);
  assert.equal(a.phase.predictedAt, a.phase.reachedAt);
  assert.ok(Math.abs(a.phase.achieved - a.phase.requested) <= .05, JSON.stringify(a.phase));
  assert.equal(path.phases.arrival.at, a.phase.reachedAt);
  assert.equal(path.phases.arrival.orbitInsertionAt ?? path.phases.arrival.at, a.insertionAt);
  assert.equal(path.phases.braking.until, a.phase.reachedAt);
  assert.deepEqual(path.phases.immediateSafety, { through: 600, status: "clear",
    scope: "public-surface-geometry-only; no combat damage or hardware-loss forecast" });
  assert.ok(Play.compactAgentPreview(preview).paths[0].approach.phase);
  const short = S.preview(w, "a", orbit({ arrivalAngle: 2.5 }), { horizon: 10 }).paths[0];
  assert.equal(short.approach.phase.reachedAt, null);
  assert.equal(short.approach.phase.achieved, null);
  assert.equal(short.phases.arrival.at, null);
});
const phaseDifference = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
function stationStep(w, ship, end) {
  const dt = S.stepSize(w, end - w.time), force = S.navigation(ship, ship.flight, w.bodies, w.time);
  assert.ok(dt > 0 && Math.hypot(force.x, force.y) <= S.acceleration(ship) * S.mass(ship) + 1e-10);
  assert.notEqual(force.emergencyPower, true);
  S.moveShips(w, dt); w.time += dt;
  S.activeFlight(ship, ship.flight, w.bodies, w.time);
  return dt;
}
for (const bodyId of ["planet-1", "planet-1-moon-1"]) for (const sequence of [false, true]) {
  test(`station hold acquires and tracks ${bodyId}, ${sequence ? "final leg clockwise" : "standing shortest arc"}`, () => {
    const { w, ship, leg } = holding(bodyId, -1), { timeout, direction, ...orbit } = leg;
    const station = { ...orbit, arrivalAngle: sequence ? -2 : 1.5, hold: "station", ...(sequence ? { direction: -1, timeout: 1200 } : {}) };
    const flight = sequence ? { mode: "sequence", legs: [station] } : station;
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false });
    while (w.time < 1200 && ship.flightProgress?.status !== "complete") stationStep(w, ship, 1200);
    assert.equal(ship.flightProgress.status, "complete", JSON.stringify(ship.flightProgress));
    const arrivalAt = w.time, body = w.bodies.find(b => b.id === bodyId), end = w.time + 600;
    const resumed = S.clone(w);
    S.applyCommands(resumed, "a", { groups: [{ shipIds: [ship.id], systems: { sensor: { active: false } } }] }, { assess: false });
    while (w.time < end - 1e-8) {
      const dt = stationStep(w, ship, end);
      S.moveShips(resumed, dt); resumed.time += dt;
      const goal = S.flightGoal(ship, station, w.bodies, w.time), pose = S.bodyPose(w.bodies, bodyId, w.time);
      assert.ok(ship.alive && goal.positionError <= 10 && goal.velocityError <= .5, JSON.stringify(goal));
      assert.ok(Math.hypot(ship.x - pose.x, ship.y - pose.y) > body.radius + ship.radius, "hull clears the surface");
      assert.ok(Math.abs(phaseDifference(Math.atan2(ship.y - pose.y, ship.x - pose.x), station.arrivalAngle)) < .05);
      assert.equal(Commands.captureConditions(ship, { ...body, ...pose }, S.rulesFor(w)).geometryMet, true);
    }
    for (const key of ["x", "y", "vx", "vy", "flightProgress"]) assert.deepEqual(resumed.ships[0][key], ship[key]);
    assert.equal(ship.flightProgress.transitions[0].time, arrivalAt);
    assert.equal(ship.flightProgress.transitions.length, 1, "continuous station corrections do not reacquire the leg");
    assert.ok(ship.inventory.filter(m => m.type === "drive").every(m => !m.heat), "rated holding has no overdrive heat");
    const continuing = S.preview(w, "a", { groups: [], continue: [ship.id] }, { horizon: 1 }).paths[0].stations[0];
    assert.equal(continuing.predictedAt, w.time, "an existing station is ready now, not at a historical arrival");
    assert.equal(continuing.timeToReach, 0);
  });
}
test("station holding preserves real capture excavation and coupling through pickup", () => {
  const { w, body, pose } = captureApproachFixture(), ship = w.ships[0];
  w.ships = w.ships.filter(s => s.id === ship.id || s.side !== ship.side);
  const module = ship.inventory.find(m => m.type === "capture");
  Object.assign(ship, { x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy });
  const flight = { mode: "orbit", bodyId: body.id, altitude: 80, arrivalAngle: 1.5, hold: "station" };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight,
    moduleMissions: { [module.id]: { mode: "capture", bodyId: body.id } } }] }, { assess: false });
  S.capture(w, 0);
  while (w.time < 1200 && ship.flightProgress?.status !== "complete") {
    const dt = stationStep(w, ship, 1200); S.capture(w, dt);
  }
  assert.equal(ship.flightProgress.status, "complete");
  const arrivalAt = w.time, excavationAtArrival = w.sites[body.id].excavation;
  while (w.time < arrivalAt + 600 - 1e-8) {
    const dt = stationStep(w, ship, arrivalAt + 600); S.capture(w, dt);
    assert.equal(S.flightGoal(ship, flight, w.bodies, w.time).reached, true);
  }
  assert.ok(w.sites[body.id].excavation - excavationAtArrival >= 600 - 1e-7, "hovering advances shared work at unit rate");
  while (w.time < arrivalAt + 4000 && !S.carriedRelics(w, ship).length) {
    const dt = stationStep(w, ship, arrivalAt + 4000); S.capture(w, dt);
  }
  assert.equal(S.carriedRelics(w, ship).length, 1, "excavation and coupling both finish under real station guidance");
  assert.equal(S.carriedRelics(w, ship)[0].moduleId, module.id);
  assert.equal(ship.flight.hold, "station", "a module capture does not replace flight");
  assert.equal(S.flightGoal(ship, flight, w.bodies, w.time).reached, true);
});
test("station preview and validation report actual arrival, body point and combined-gravity thrust", () => {
  const { w, ship, leg } = holding("planet-1-moon-1"), { timeout, direction, ...orbit } = leg;
  const flight = { ...orbit, arrivalAngle: 1.5, hold: "station" }, command = { groups: [{ shipIds: [ship.id], flight }] };
  Commands.validate(command, Commands.command);
  const original = S.clone(w), path = S.preview(w, "a", command, { horizon: 900 }).paths[0], station = path.stations[0];
  const validation = S.validateCommands(w, "a", command), report = validation.stations[0];
  assert.deepEqual(w, original, "forecast and validation install no order");
  assert.ok(station.predictedAt > 0 && station.predictedAt < 900);
  assert.equal(station.predictedAt, station.timeToReach);
  assert.equal(station.predictedAt, path.approach.phase.reachedAt);
  assert.equal(path.approach.phase.steering, "powered-station");
  assert.equal(station.predictedAt, path.phases.arrival.at);
  assert.equal(report.predictedAt, station.predictedAt);
  assert.equal(report.timeToReach, station.timeToReach);
  const body = w.bodies.find(b => b.id === flight.bodyId), pose = S.bodyPose(w.bodies, body.id, station.epoch);
  assert.ok(Math.abs(station.point.x - pose.x - (body.radius + 80) * Math.cos(1.5)) < 1e-8);
  assert.ok(Math.abs(station.point.y - pose.y - (body.radius + 80) * Math.sin(1.5)) < 1e-8);
  const center = centerAcceleration(w.bodies, body, station.epoch), g = S.gravity(w.bodies, station.point, station.epoch);
  assert.ok(Math.abs(station.requiredAcceleration - Math.hypot(center.x - g.x, center.y - g.y)) < 1e-12);
  assert.ok(station.requiredAcceleration > 0 && station.requiredAcceleration < station.availableAcceleration);
  assert.ok(station.achieved.positionError <= 10 && station.achieved.velocityError <= .5);
  assert.deepEqual(Play.compactAgentPreview({ paths: [path] }, { command }).paths[0].stations, path.stations);
  assert.equal(Play.validationSummary(validation).stations[0].predictedAt, station.predictedAt);
  const crowded = Play.validationSummary({ ...validation, warnings: [{ code: "MUST_SEE", message: "Consequential warning" }],
    stations: Array.from({ length: 64 }, () => report) });
  assert.ok(Buffer.byteLength(JSON.stringify(crowded)) <= 4096);
  assert.equal(crowded.warnings[0].code, "MUST_SEE", "station details cannot displace warnings");
  assert.equal(crowded.omitted.stationRows, 64 - crowded.stations.length);
  assert.ok(crowded.omitted.stationRows > 0 && crowded.detail.fields.includes("stations"));
  assert.equal(S.validateCommands(w, "a", command, { assess: false }).stations[0].predictedAt, null);
});
test("successive station legs report independent arrivals and release only after hover acquisition", () => {
  const { w, ship, leg } = holding("planet-1-moon-1"), { direction, timeout, ...orbit } = leg;
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 10 },
    { ...orbit, hold: "station", arrivalAngle: 1.5, timeout: 900 },
    { ...orbit, hold: "station", arrivalAngle: -1.5, timeout: 900 },
  ] } }] };
  Commands.validate(command, Commands.command);
  const path = S.preview(w, "a", command, { horizon: 1200 }).paths[0], reports = S.validateCommands(w, "a", command).stations;
  assert.equal(path.failure, null);
  assert.equal(path.status, "complete");
  assert.deepEqual(path.stations.map(s => s.legIndex), [1, 2]);
  assert.ok(path.stations[0].predictedAt > 10 && path.stations[1].predictedAt > path.stations[0].predictedAt);
  for (const [i, station] of path.stations.entries()) {
    assert.equal(station.predictedAt, path.transitions[i + 1].time);
    assert.equal(station.predictedAt, reports[i].predictedAt);
    assert.ok(station.achieved.positionError <= 10 && station.achieved.velocityError <= .5);
  }
});
test("station validation rejects impossible thrust, obstructed points and unreal hold alternatives", () => {
  const { w, ship } = holding(), base = { mode: "orbit", bodyId: "planet-1", altitude: 80, arrivalAngle: 0, hold: "station" };
  // A dense custom star exercises the real thrust gate; ordinary Cinder now permits hovering.
  w.bodies.find(b => b.id === "star").mu = 20000000000;
  const validate = flight => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false });
  for (const key of ["altitude", "arrivalAngle"]) {
    const flight = { ...base }; delete flight[key];
    assert.throws(() => validate(flight), e => e.issues[0].code === "STATION_POINT_REQUIRED" && e.issues[0].path.endsWith(key));
  }
  assert.throws(() => validate({ ...base, hold: "orbit" }), e => e.issues[0].code === "ORBIT_HOLD" && e.issues[0].accepted[0] === "station");
  assert.throws(() => validate({ ...base, bodyId: "star" }), e => e.issues[0].code === "STATION_THRUST" &&
    e.issues[0].actual > e.issues[0].max && /altitude.*drives/.test(e.issues[0].recovery));
  const hotStation = { ...base, bodyId: "star", altitude: 60000 };
  assert.throws(() => validate(hotStation), e => e.issues[0].code === "STATION_THRUST");
  const explicit = validate({ ...hotStation, emergencyPower: true }).stations[0];
  assert.ok(explicit.requiredAcceleration > explicit.ratedAcceleration && explicit.requiredAcceleration < explicit.availableAcceleration);
  assert.equal(explicit.availableAcceleration, explicit.ratedAcceleration * 1.5);
  assert.throws(() => validate({ ...base, altitude: -10 }), e => e.issues[0].code === "FIELD_RANGE");
  ship.radius = 90;
  assert.throws(() => validate(base), e => e.issues[0].code === "STATION_CLEARANCE" &&
    e.issues[0].station.obstruction === "planet-1" && /altitude/.test(e.issues[0].recovery));
});
test("an orbit without hold still follows its circular path rather than stopping at a station", () => {
  const { w, ship, leg } = holding(), { timeout, ...flight } = leg, body = w.bodies.find(b => b.id === leg.bodyId);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false });
  while (w.time < 600 - 1e-8) stationStep(w, ship, 600);
  const pose = S.bodyPose(w.bodies, body.id, w.time), phase = Math.atan2(ship.y - pose.y, ship.x - pose.x);
  const expected = Math.sqrt(body.mu / (body.radius + leg.altitude) ** 3) * w.time;
  assert.ok(Math.abs(phaseDifference(phase, expected)) < .01);
  assert.equal(S.flightGoal(ship, flight, w.bodies, w.time).reached, true);
  assert.ok(Math.hypot(ship.vx - pose.vx, ship.vy - pose.vy) > .5, "retains circular speed");
});
function reachPhase(w, ship, limit) {
  let clearance = Infinity;
  while (w.time < limit && ship.flightProgress?.status !== "complete") {
    const force = S.navigation(ship, ship.flight, w.bodies, w.time);
    assert.ok(Math.hypot(force.x, force.y) <= S.acceleration(ship) * S.mass(ship) + 1e-10);
    S.moveShips(w, .5); w.time += .5;
    S.activeFlight(ship, ship.flight, w.bodies, w.time);
    const leg = ship.flight.mode === "sequence" ? ship.flight.legs[0] : ship.flight;
    const body = w.bodies.find(b => b.id === leg.bodyId), p = S.bodyPose(w.bodies, body.id, w.time);
    clearance = Math.min(clearance, Math.hypot(ship.x - p.x, ship.y - p.y) - body.radius - ship.radius);
  }
  assert.equal(ship.flightProgress.status, "complete", JSON.stringify(ship.flightProgress));
  assert.ok(ship.alive && clearance > 0, `minimum surface clearance ${clearance}`);
}
for (const bodyId of ["planet-1", "planet-2", "planet-4", "planet-1-moon-1"]) for (const direction of [-1, 1]) for (const arrivalAngle of [-1.5, 1.5]) {
  test(`powered phase acquisition: ${bodyId}, direction ${direction}, angle ${arrivalAngle}`, () => {
    const { w, ship, leg } = holding(bodyId, direction), body = w.bodies.find(b => b.id === bodyId);
    const goal = { ...leg, arrivalAngle, timeout: 1200 };
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [goal] } }] }, { assess: false });
    const radius = body.radius + leg.altitude, omega = Math.sqrt(body.mu / radius ** 3);
    const naturalWait = ((direction * arrivalAngle + 2 * Math.PI) % (2 * Math.PI) - .05) / omega;
    reachPhase(w, ship, Math.min(1200, naturalWait * .55));
    const result = S.flightGoal(ship, goal, w.bodies, w.time);
    assert.ok(result.reached && result.angleError <= .05 && result.velocityError <= .5, JSON.stringify(result));
    assert.ok(w.time < naturalWait * .55, `powered ${w.time}s; drift ${naturalWait}s`);
    const arrivalAt = w.time, start = S.clone(w);
    for (let i = 0; i < 120; i++) { S.moveShips(w, .5); w.time += .5; }
    const circular = S.flightGoal(ship, leg, w.bodies, w.time);
    assert.ok(circular.altitudeError < 10 && circular.velocityError < .5, JSON.stringify(circular));
    assert.equal(ship.flightProgress.transitions[0].time, arrivalAt);
    assert.notDeepEqual(ship, start.ships[0], "the final orbit continues after phase acquisition");
    const capture = Commands.captureConditions(ship, { ...body, ...S.bodyPose(w.bodies, bodyId, w.time) }, S.rulesFor(w));
    assert.equal(capture.geometryMet, true, "phase acquisition retains capture-band geometry");
  });
}
test("standing arrivalAngle acquires once, survives save/system edits, then continues the circular orbit", () => {
  const { w, ship, leg } = holding("planet-1-moon-1", -1);
  const { timeout, ...flight } = { ...leg, arrivalAngle: 2.5 };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false });
  reachPhase(w, ship, 500);
  const arrivedAt = ship.flightProgress.arrivedAt, body = w.bodies.find(b => b.id === flight.bodyId);
  assert.ok(arrivedAt > 0);
  assert.equal(S.flightGoal(ship, flight, w.bodies, w.time).reached, true);
  const resumed = S.clone(w), resumedShip = resumed.ships[0];
  S.applyCommands(resumed, "a", { groups: [{ shipIds: [ship.id], systems: { sensor: { active: false } } }] }, { assess: false });
  for (let i = 0; i < 1200; i++) {
    S.moveShips(w, .5); w.time += .5;
    S.moveShips(resumed, .5); resumed.time += .5;
  }
  for (const key of ["x", "y", "vx", "vy", "flightProgress"]) assert.deepEqual(resumedShip[key], ship[key]);
  const p = S.bodyPose(w.bodies, body.id, w.time), phase = Math.atan2(ship.y - p.y, ship.x - p.x);
  assert.ok(Math.abs(phaseDifference(phase, flight.arrivalAngle)) > 1, "arrival phase is not a permanent hover station");
  assert.equal(ship.flightProgress.arrivedAt, arrivedAt);
  assert.equal(ship.flightProgress.transitions.length, 1);
  assert.ok(S.flightGoal(ship, leg, w.bodies, w.time).velocityError < .5);
});
test("arrivalAngle already achieved forecasts the current epoch and later phase guidance still thrusts", () => {
  const { w, ship, leg } = holding("planet-1-moon-1");
  const { timeout, ...flight } = { ...leg, arrivalAngle: 0 };
  const command = { groups: [{ shipIds: [ship.id], flight }] };
  const path = S.preview(w, "a", command, { horizon: 1 }).paths[0];
  assert.equal(path.approach.phase.reachedAt, 0);
  assert.ok(Math.abs(path.approach.phase.achieved) < 1e-4);
  assert.equal(path.phases.arrival.at, 0);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { ...flight, arrivalAngle: 1.5 } }] }, { assess: false });
  const liveForce = S.navigation(ship, ship.flight, w.bodies, 0);
  assert.ok(Math.hypot(liveForce.x, liveForce.y) > 0);
});
test("body approach previews compare rated and emergency arrival with heat and an arrive-by verdict", () => {
  const { w, orbit } = moonApproachFixture(), c = orbit();
  const { rated, emergency } = S.preview(w, "a", c, { horizon: 3000 }).paths[0].arrival;
  assert.equal(rated.emergencyPower, false); assert.equal(emergency.emergencyPower, true);
  assert.ok(emergency.at < rated.at, JSON.stringify({ rated, emergency }));
  assert.equal(rated.heat.burnoutProbability, 0);
  assert.ok(emergency.heat.peakHeat > 1 && emergency.heat.burnoutProbability > 0);
  const verdict = arriveBy => S.preview(w, "a", c, { horizon: 3000, arriveBy }).paths[0].arrival;
  const between = verdict((rated.at + emergency.at) / 2);
  assert.equal(between.outcome, "emergency-only");
  assert.match(between.recovery, /emergencyPower:true/);
  assert.equal(verdict(rated.at + 1).outcome, "rated-meets");
  assert.equal(verdict(emergency.at - 1).outcome, "misses");
  assert.equal(S.preview(w, "a", c, { horizon: 600, arriveBy: 2000 }).paths[0].arrival.outcome, "beyond-preview");
  const commanded = S.preview(w, "a", orbit({ emergencyPower: true }), { horizon: 3000 }).paths[0].arrival;
  assert.equal(commanded.emergency.at, emergency.at, "the counterpart is the same forecast with power toggled");
  assert.equal(commanded.rated.at, rated.at);
  assert.throws(() => S.preview(w, "a", c, { horizon: 600, arriveBy: -1 }), e => e.issues?.[0]?.code === "PREVIEW_ARRIVE_BY");
});
test("G14 station preview distinguishes slower emergency ETA and full-route exposure from loss-now coast", () => {
  const w = S.create(70913, 1, { rulesVersion: 21, relicCount: 1, victoryTarget: 1 });
  // These recorded absolute hull/contact poses belong to the old prescribed frame.
  historicalGravity(w);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    if (side === "a") plan.ships[0].modules = { drive: 14, capture: 1, shield: 3, sensor: 2, laser: 4 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(s => s.side === "a"), bodyId = "planet-4-moon-1";
  ship.inventory = ship.inventory.filter(m => !["sensor", "laser"].includes(m.type));
  ship.inventory.filter(m => m.type === "drive").forEach((m, i) => { m.hp = i < 11 ? 0 : i === 11 ? 8.191893157520472 : 18; });
  ship.radius = require("../module-physics.js").radius(ship.inventory);
  Object.assign(ship, { layer: 0, x: 1003124.818750839, y: 2658078.435856454,
    vx: -28.78621190146046, vy: 10.419049959324955, flight: { mode: "orbit", bodyId, altitude: 100, emergencyPower: true } });
  ship.inventory.find(m => m.type === "capture").mission = { mode: "capture", bodyId };
  const c = { id: "G14-own-delivered", kind: "track", ownerId: ship.id, layer: 0,
    x: 1003075.4183227314, y: 2658042.369452975, vx: -27.115936928960377, vy: 17.010369138803938,
    epoch: 360, measurementEpoch: 359.25, deliveredAt: 359.6217347465688,
    positionSigma: 41.367943990473265, velocitySigma: 11.188 };
  w.time = 360; w.mode = "tactical";
  const Fleet = require("../fleet-intelligence.js");
  Fleet.settleBubbles(w);
  Fleet.setContact(Fleet.ensure(ship), c.id, c);
  const command = { groups: [{ shipIds: [ship.id], flight: {
    mode: "orbit", bodyId, altitude: 10, arrivalAngle: .8, hold: "station", emergencyPower: true } }] };
  const path = S.preview(w, "a", command, { horizon: 240, propulsionLoss: { shipId: ship.id } }).paths[0];
  assert.equal(path.exposure.captureReadyAt, 360); assert.equal(path.exposure.through, 600);
  assert.equal(path.exposure.anyContactExposedSeconds, 240);
  assert.match(path.phases.immediateSafety.scope, /public-surface-geometry-only/);
  assert.match(path.phases.laterHazards.scope, /no combat damage/);
  assert.equal(path.arrival.commandedPowerMode, "emergency");
  assert.ok(path.arrival.emergency.at > path.arrival.rated.at + 20);
  assert.equal(path.stations[0].powerMode, "emergency");
  assert.equal(path.stations[0].eta.rated.at, path.arrival.rated.at);
  assert.equal(path.stations[0].eta.emergency.at, path.arrival.emergency.at);
  assert.match(path.stations[0].eta.scope, /does not guarantee earlier/);
  assert.equal(path.propulsionLoss.lossAt, 360); assert.equal(path.propulsionLoss.impact, null);
  assert.equal(path.propulsionLoss.exposure.anyContactExposedSeconds, 240);
  assert.match(path.propulsionLoss.assumptions, /No future combat damage/);
  const compact = Play.compactAgentPreview({ paths: [path] }).paths[0];
  assert.equal(compact.propulsionLoss.points, undefined); assert.equal(compact.propulsionLoss.start.operationalDrives, 3);
});
test("capture-leg previews separate capture-ready geometry from the excavation work its timeout must cover", () => {
  const { w, body, context } = captureApproachFixture();
  const flight = Commands.captureApproach({ bodyId: body.id }, context);
  const phases = timeout => {
    const f = S.clone(flight); if (timeout) f.legs[1].timeout = timeout;
    return S.preview(w, "a", { groups: [{ shipIds: ["a-1"], flight: f }] }, { horizon: 5000 }).paths[0].phases;
  };
  const short = phases(400), work = S.rulesFor(w).excavationDwell + S.rulesFor(w).captureDwell;
  assert.equal(short.arrival.status, "forecast");
  assert.equal(short.operation.remainingWorkSeconds, work);
  assert.equal(short.operation.earliestCompletionAt, short.arrival.at + work);
  assert.equal(short.operation.status, "timeout-before-work");
  assert.equal(short.operation.legTimeoutAt, short.arrival.at + 400);
  const full = phases();
  assert.equal(full.operation.status, "forecast-pickup");
  assert.ok(full.operation.pickupAt >= full.operation.earliestCompletionAt);
});
test("G23 station preview keeps continued and held body goals inspectable during another hull's power comparison", async () => {
  const { w, body } = captureApproachFixture();
  const station = { mode: "orbit", bodyId: body.id, altitude: 500, arrivalAngle: Math.PI / 2, hold: "station" };
  S.applyCommands(w, "a", { groups: [{ shipIds: ["a-1", "a-2"], flight: station }] }, { assess: false });
  const command = { duration: 60, continue: ["a-1"], groups: [{ shipIds: ["a-2"], flight: station }] };
  const before = S.clone(w);
  assert.equal(S.validateCommands(w, "a", command).valid, true);
  for (const acknowledgement of ["continue", "hold"]) {
    const input = { ...command, continue: [], [acknowledgement]: ["a-1"] };
    const preview = await S.previewAsync(w, "a", input, { horizon: 180 });
    const continued = preview.paths.find(p => p.id === "a-1"), edited = preview.paths.find(p => p.id === "a-2");
    assert.ok(continued.points.length > 1);
    assert.ok(continued.phases.arrival);
    assert.equal(continued.arrival.emergency.available, false);
    assert.match(continued.arrival.emergency.reason, /standing order/);
    assert.equal(edited.arrival.emergency.emergencyPower, true);
    assert.deepEqual(w, before, "preview never replaces standing orders or their clocks");
  }
});
test("a combat-safety preview failure preserves validated flight geometry with scoped recovery diagnostics", () => {
  const { w, body } = captureApproachFixture(), C = require("../combat-model.js");
  const ship = w.ships.find(s => s.id === "a-1");
  ship.inventory.find(m => m.type === "capture").type = "laser";
  Object.assign(ship.systems.laser, { enabled: true, mode: "track", targetId: "delivered-target" });
  w.intel.a.contacts = [{ id: "delivered-target", ownerId: ship.id, kind: "track", layer: 0,
    epoch: 0, deliveredAt: 0, x: ship.x + 100, y: ship.y, vx: 0, vy: 0,
    positionSigma: 1, velocitySigma: .1, observations: 4 }];
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "orbit", bodyId: body.id, altitude: 500 } }] };
  assert.equal(S.validateCommands(w, "a", command).valid, true);
  const expected = S.preview(w, "a", command, { horizon: 180 });
  const { loadIsolatedSystem } = require("./helpers/load-system.cjs");
  const isolated = loadIsolatedSystem({
    stubs: {
      "./combat-model.js": { ...C, resolveDeliveredContact() {
        throw new TypeError("injected optional combat preview failure");
      } },
    },
  });
  const preview = isolated.preview(w, "a", command, { horizon: 180 });
  assert.deepEqual(preview.paths, expected.paths);
  const issue = preview.warnings.find(w => w.code === "PREVIEW_COMBAT_UNAVAILABLE" && w.shipId === ship.id);
  assert.equal(issue.field, "laser");
  assert.equal(issue.legIndex, null);
  assert.match(issue.recovery, /Flight samples remain inspectable/);
  assert.match(issue.message, /geometry only, not firing eligibility/);
  assert.ok(Play.compactAgentPreview(preview).warnings.some(w => w.code === issue.code));
  assert.doesNotMatch(JSON.stringify(preview), /injected optional/);
});
test("typed flight schema requires a station point without requiring a circular-orbit phase", () => {
  const C = require("../play-commands.js");
  const schema = C.wireSchema(C.flight, { compactRefs: true });
  const orbit = { mode: "orbit", bodyId: "planet-4-moon-1", altitude: 80 };
  assert.doesNotThrow(() => C.validate(orbit, schema));
  assert.doesNotThrow(() => C.validate({ ...orbit, hold: "station", arrivalAngle: -Math.PI / 2 }, schema));
  const sequence = { mode: "sequence", legs: [{ mode: "coast", duration: 60 },
    { ...orbit, hold: "station", timeout: 600 }] };
  assert.throws(() => C.validate(sequence, schema, "groups[0].flight"), e =>
    e.issues?.some(i => i.path === "groups[0].flight.legs[1].arrivalAngle" &&
      /radians/.test(i.recovery) && /omit hold/.test(i.recovery)));
  assert.match(JSON.stringify(schema), /counter-clockwise.*\\?\+x/i);
});
