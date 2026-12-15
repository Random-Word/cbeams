"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const S = require("../system-model.js");

function fixture({ speed = 240, rotation = 0, direction = 1, modules } = {}) {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    if (side === "a" && modules) plan.ships[0].modules = modules;
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0];
  Object.assign(ship, { layer: 0, x: -900000 * Math.cos(rotation), y: -900000 * Math.sin(rotation) || 0,
    vx: speed * Math.cos(rotation), vy: speed * Math.sin(rotation) });
  w.bodies[1].phase = -.2;
  for (const body of w.bodies) if (body.parentId) body.phase += rotation;
  const command = { duration: 900, groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "orbit", bodyId: "planet-1", altitude: 80, direction, timeout: 21600 },
  ] } }] };
  return { w, ship, command };
}
function segmentRadius(p, q) {
  const dx = q.x - p.x, dy = q.y - p.y;
  const f = Math.max(0, Math.min(1, -(p.x * dx + p.y * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x + f * dx, p.y + f * dy);
}
function execute(w, end, { maxStep = 30, stopAtGoal = true, game = S, onStep } = {}) {
  const ship = w.ships[0], star = w.bodies.find(b => b.kind === "star");
  let minimumClearance = Infinity, steps = 0;
  // Outside public surfaces this bounds every gravity term; the chord's sag is <= A*dt^2/8.
  const gravityBound = w.bodies.reduce((n, b) => n + b.mu / b.radius ** 2, 0);
  while (w.time < end - 1e-8 && ship.alive &&
    (!stopAtGoal || !["failed", "complete"].includes(ship.flightProgress?.status))) {
    const dt = Math.min(maxStep, game.stepSize(w, end - w.time)), from = { ...ship };
    const force = game.gatewayForce(ship, w.bodies, w.time);
    assert.ok(Math.hypot(force.x, force.y) <= game.acceleration(ship) * game.mass(ship) + 1e-9);
    game.moveShips(w, dt); w.time += dt;
    game.activeFlight(ship, ship.flight, w.bodies, w.time);
    assert.ok(Math.hypot(ship.vx, ship.vy) <= game.RULES.maxSpeed + 1e-8);
    if (from.layer === 0 && ship.layer === 0) minimumClearance = Math.min(minimumClearance,
      segmentRadius(from, ship) - star.radius - ship.radius - (gravityBound + game.acceleration(ship)) * dt ** 2 / 8);
    steps++; onStep?.(w, ship);
  }
  return { minimumClearance, steps, time: w.time, progress: ship.flightProgress, alive: ship.alive };
}

test("inner-gate far-side Orbit clears Cinder continuously and achieves both orbit directions on opposite sides", () => {
  // Equivalent public geometry, not the unavailable exact UX +9847 s state.
  for (const rotation of [0, Math.PI]) for (const direction of [-1, 1]) {
    const { w, ship, command } = fixture({ rotation, direction });
    if (direction === -1) command.groups[0].flight.legs[0].arrivalAngle = .25;
    const before = S.clone(command);
    S.applyCommands(w, "a", command, { assess: false });
    const result = execute(w, 21600, { maxStep: 1 });
    assert.equal(result.alive, true);
    assert.equal(result.progress.status, "complete");
    assert.ok(result.minimumClearance > 10000, JSON.stringify(result));
    assert.equal(result.progress.goal.reached, true);
    assert.ok(result.progress.goal.altitudeError <= 10);
    assert.ok(result.progress.goal.velocityError <= .5);
    assert.ok(result.progress.goal.angleError <= .05);
    assert.equal(ship.flight.legs[0].direction, direction);
    assert.deepEqual(command, before);
  }
});

test("forecast and executed central detour agree, including goal transitions and unchanged hidden enemies", () => {
  const { w, ship, command } = fixture(), source = S.clone(w);
  const forecast = S.preview(w, "a", command, { horizon: 21600 }).paths[0];
  assert.deepEqual(w, source, "forecast never changes orders, clocks or geometry");
  const hidden = S.clone(w);
  Object.assign(hidden.ships[1], { layer: 0, x: 0, y: 0, vx: 600, vy: 0 });
  assert.deepEqual(S.preview(hidden, "a", command, { horizon: 21600 }).paths[0], forecast);
  assert.equal(forecast.failure, null);
  assert.equal(forecast.status, "complete");
  S.applyCommands(w, "a", command, { assess: false });
  const result = execute(w, 21600, { stopAtGoal: false });
  assert.ok(result.minimumClearance > 10000);
  assert.deepEqual(ship.flightProgress.transitions, forecast.transitions);
  const predicted = forecast.points.at(-1);
  assert.ok(Math.hypot(ship.x - predicted.x, ship.y - predicted.y) < .1, "arrival position agrees within 0.1 km");
  assert.ok(Math.hypot(ship.vx - predicted.vx, ship.vy - predicted.vy) < .01, "arrival velocity agrees within 0.01 km/s");
});

test("central detours retain real hardware constraints at 600 km/s and with a slower heavy vessel", () => {
  for (const options of [{ speed: 600 }, { modules: { drive: 3, sensor: 1, capture: 1, shield: 2 } }]) {
    const { w, command } = fixture(options);
    const forecast = S.preview(w, "a", command, { horizon: 21600 }).paths[0], coarse = S.clone(w);
    assert.equal(forecast.failure, null);
    assert.equal(forecast.status, "complete");
    S.applyCommands(coarse, "a", command, { assess: false });
    const coarseResult = execute(coarse, 21600);
    assert.ok(coarseResult.minimumClearance > 10000, JSON.stringify(coarseResult));
    assert.deepEqual(coarseResult.progress.transitions, forecast.transitions);
    S.applyCommands(w, "a", command, { assess: false });
    const result = execute(w, 21600, { maxStep: 1 });
    assert.equal(result.progress.status, "complete", JSON.stringify({ options, result }));
    assert.equal(result.alive, true);
    assert.ok(result.minimumClearance > 10000, JSON.stringify(result));
  }
});

test("near-tangent transfer goals clear the star on either side of the geometric buffer", () => {
  for (const y of [249999, 250001, -249999, -250001]) {
    const { w, ship, command } = fixture();
    ship.y = y;
    command.groups[0].flight.legs[0] = { mode: "waypoint",
      point: { x: 1250000, y, vx: 0, vy: 0 }, timeout: 21600 };
    S.applyCommands(w, "a", command, { assess: false });
    const result = execute(w, 21600);
    assert.equal(result.progress.status, "complete");
    assert.ok(result.minimumClearance > 10000, JSON.stringify(result));
  }
});

test("already-clear guidance and literal burn/coast keep their original force laws", () => {
  const { w, ship } = fixture();
  Object.assign(ship, { x: 900000, y: 900000, vx: 80, vy: 10 });
  const flight = { mode: "waypoint", startedAt: 0, point: { x: 1500000, y: 900000, vx: 0, vy: 0 } };
  const a = S.acceleration(ship), m = S.mass(ship), dx = 600000, dy = 0;
  const tgo = Math.max(10, 2 * Math.sqrt(dx / a), 2 * Math.hypot(ship.vx, ship.vy) / a);
  const g = S.gravity(w.bodies, ship, 0);
  let ax = 6 * (dx - ship.vx * tgo) / tgo ** 2 + 2 * ship.vx / tgo - g.x;
  let ay = 6 * (dy - ship.vy * tgo) / tgo ** 2 + 2 * ship.vy / tgo - g.y;
  const scale = Math.min(1, a / Math.hypot(ax, ay));
  assert.deepEqual(S.navigation(ship, flight, w.bodies, 0), { x: ax * scale * m, y: ay * scale * m });
  Object.assign(ship, { x: -900000, y: 0, vx: 240, vy: 0 });
  const burn = { mode: "burn", startedAt: 0, duration: 100, power: .5, heading: 0 };
  assert.deepEqual(S.navigation(ship, burn, w.bodies, 0), { x: a * m * .5, y: 0 });
  assert.deepEqual(S.navigation(ship, { mode: "coast" }, w.bodies, 0), { x: 0, y: 0 });
});

test("route steering survives partition, serialized restart and system-only edits without restarting goal clocks", () => {
  const { w, command } = fixture();
  S.applyCommands(w, "a", command, { assess: false });
  execute(w, 1200, { stopAtGoal: false });
  const resumed = S.clone(w), revision = resumed.ships[0].flightRevision, progress = S.clone(resumed.ships[0].flightProgress);
  S.applyCommands(resumed, "a", { groups: [{ shipIds: ["a-1"], systems: { sensor: { active: false } } }] }, { assess: false });
  assert.deepEqual(resumed.ships[0].flightProgress, progress);
  assert.equal(resumed.ships[0].flightRevision, revision);
  assert.deepEqual(S.gatewayForce(resumed.ships[0], resumed.bodies, resumed.time), S.gatewayForce(w.ships[0], w.bodies, w.time));
  execute(w, 21600); execute(resumed, 21600);
  assert.deepEqual(resumed.ships[0].flightProgress, w.ships[0].flightProgress);
  for (const key of ["x", "y", "vx", "vy"]) assert.equal(resumed.ships[0][key], w.ships[0][key]);
  assert.equal(resumed.ships[0].flightProgress.status, "complete");
});

test("missing propulsion, short timeout and too-late approaches fail explicitly without running later legs", () => {
  const noDrive = fixture();
  for (const module of noDrive.ship.inventory) if (module.type === "drive") module.hp = 0;
  assert.throws(() => S.preview(noDrive.w, "a", noDrive.command, { horizon: 60 }),
    error => error.issues.some(i => i.code === "NO_PROPULSION" && i.acceleration === 0 && i.recovery));
  const timed = fixture();
  timed.command.groups[0].flight.legs[0].timeout = 60;
  timed.command.groups[0].flight.legs.push({ mode: "burn", heading: 0, power: 1, duration: 30 });
  const failure = S.preview(timed.w, "a", timed.command, { horizon: 120 }).paths[0];
  assert.equal(failure.failure.code, "GOAL_TIMEOUT");
  assert.equal(failure.failure.legIndex, 0);
  assert.equal(failure.transitions.length, 0);
  assert.equal(failure.failure.limits.timeout, 60);
  assert.equal(failure.failure.limits.elapsed, 60);
  assert.match(failure.failure.scope, /not an exhaustive search/);
  assert.match(failure.failure.recovery, /timeout|propulsion/i);
  const late = fixture({ speed: 600 });
  late.ship.x = -120000;
  const impact = S.preview(late.w, "a", late.command, { horizon: 60 }).paths[0].failure;
  assert.equal(impact.code, "PREDICTED_SURFACE_IMPACT");
  assert.equal(impact.bodyId, "star");
  assert.match(impact.scope, /not an exhaustive search/);
  assert.equal(impact.limits.acceleration, S.acceleration(late.ship));
  assert.equal(impact.limits.maxSpeed, 600);
  assert.match(impact.recovery, /earlier|outer gateway/);
});

test("normal gateway descent still completes both translations before its orbit goal", () => {
  const { w, ship, command } = fixture();
  const initial = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, initial.entryBearings[side], initial.arrival);
    p.ships = p.ships.slice(0, 1); S.deploy(initial, side, p);
  }
  Object.assign(ship, S.clone(initial.ships[0]));
  w.bodies = initial.bodies;
  command.groups[0].flight.legs.unshift(
    { mode: "translate", nodeId: "gate-1-2-2-4", toLayer: 1, timeout: 21600 },
    { mode: "translate", nodeId: "gate-0-1-0-4", toLayer: 0, timeout: 21600 });
  S.applyCommands(w, "a", command, { assess: false });
  const result = execute(w, 40000);
  assert.equal(result.progress.status, "complete");
  assert.deepEqual(result.progress.transitions.map(t => t.mode), ["translate", "translate", "orbit"]);
  assert.equal(ship.layer, 0);
  assert.ok(result.minimumClearance > 10000);
});

test("source-pinned input replay reproduces an accepted central-detour execution", async t => {
  const { ASSETS, digest } = require("../game-server.cjs"), { replayRecord, hash } = require("../system-service.cjs");
  const root = path.resolve(".test-work/star-pinned-" + crypto.randomUUID());
  await fs.mkdir(root, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const files = Object.fromEntries(await Promise.all(ASSETS.map(async name =>
    [name, await fs.readFile(path.join(__dirname, "..", name), "utf8")])));
  const buildId = digest(files, ASSETS);
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(root, name), content);
  const pinned = require(path.join(root, "system-model.js"));
  const { w, command } = fixture(), initialState = S.clone(w), initialPending = { a: null, b: null };
  const saved = { schemaVersion: 5, buildId, initialState, initialPending,
    continuation: { stateHash: hash(initialState), pendingHash: hash(initialPending) },
    history: [{ side: "a", phase: "orders", turn: 0, command },
      { side: "b", phase: "orders", turn: 0, command: { duration: 900, groups: [] } }] };
  for (const entry of saved.history) S.applyCommands(w, entry.side, entry.command);
  await S.advance(w, 900);
  assert.ok(w.time > 0);
  assert.equal(w.ships[0].alive, true);
  const replayed = await replayRecord(saved, pinned);
  assert.equal(hash(replayed.world), hash(w));
  assert.equal(digest(files, ASSETS), buildId);
  const full = fixture();
  const liveFull = S.clone(full.w);
  S.applyCommands(liveFull, "a", full.command, { assess: false });
  execute(liveFull, 21600);
  pinned.applyCommands(full.w, "a", full.command, { assess: false });
  assert.equal(execute(full.w, 21600, { game: pinned }).progress.status, "complete");
  assert.equal(hash(full.w), hash(liveFull));
  t.diagnostic(JSON.stringify({ buildId, acceptedElapsed: w.time, acceptedStateHash: hash(w), fullRouteStateHash: hash(full.w) }));
});
