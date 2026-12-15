"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), { replayRecord, hash } = require("../system-service.cjs");
function world(speed = 240) {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const p = S.observe(w, side).plan; p.speed = speed; S.deploy(w, side, p);
  }
  return w;
}
test("default fleets arrive in real layer2 local geometry at editable shared240, with three distinct inaccessible buried relics", () => {
  const w = world(), o = S.observe(w, "a");
  assert.equal(o.arrival.layer, 2); assert.equal(o.arrival.radius, 225000); assert.equal(o.arrival.maxSpeed, 600);
  assert.equal(o.plan.speed, 240); assert.equal(o.plan.layer, 2);
  assert.equal(S.initialPlan("a", w.entryBearings.a).speed, 240);
  assert.equal(S.initialPlan("a", w.entryBearings.a).layer, 2);
  assert.ok(w.ships.every(s => s.layer === 2 && Math.abs(Math.hypot(s.vx, s.vy) - 240) < 1e-8));
  assert.ok(w.ships.every(s => Math.hypot(s.x, s.y) < 226000));
  const a = w.ships[0], b = w.ships[6];
  assert.ok(Math.hypot(a.x + b.x, a.y + b.y) < 1e-6);
  assert.equal(S.Space.gateways(2).length, 24);
  assert.equal(w.relics.length, 3); assert.equal(new Set(w.relics.map(r => r.bodyId)).size, 3);
  const before = hash(w);
  assert.throws(() => S.preview(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "capture", bodyId: o.bodies[1].id } }] }),
    e => e.issues[0].code === "BODY_LAYER");
  assert.equal(hash(w), before);
});
test("0 through600 are legal player-selected shared approach speeds, without hardware-dependent cap or insertion bypass", () => {
  for (const speed of [0, 240, 480, 600]) {
    const w = world(speed);
    assert.ok(w.ships.every(s => Math.abs(Math.hypot(s.vx, s.vy) - speed) < 1e-8));
    assert.ok(w.ships.every(s => s.layer === 2));
  }
  const w = S.create(1573, 12), p = S.observe(w, "a").plan;
  p.layer = 0;
  assert.throws(() => S.deploy(w, "a", p), e => e.issues[0].code === "ARRIVAL_LAYER" && e.issues[0].path === "plan.layer");
  p.layer = 2; p.speed = 601;
  assert.throws(() => S.deploy(w, "a", p), e => e.issues[0].code === "ARRIVAL_SPEED" &&
    e.issues[0].path === "plan.speed" && e.issues[0].max === 600);
  assert.equal(w.plans.a, null);
  const singleObjective = S.create(1573, 12, { relicCount: 1, victoryTarget: 1 });
  assert.equal(S.observe(singleObjective, "a").arrival.layer, 2);
  assert.equal(S.observe(singleObjective, "a").plan.speed, 240);
  const powerless = S.create(1573, 12), approach = S.observe(powerless, "a").plan;
  approach.ships = [approach.ships[0]]; approach.ships[0].modules.drive = 0; approach.speed = 600;
  S.deploy(powerless, "a", approach); S.deploy(powerless, "b", S.observe(powerless, "b").plan);
  assert.equal(S.acceleration(powerless.ships[0]), 0);
  assert.ok(Math.abs(Math.hypot(powerless.ships[0].vx, powerless.ships[0].vy) - 600) < 1e-8);
  const projection = S.preview(powerless, "a", { groups: [] }, { horizon: 3600 });
  assert.ok(projection.warnings.some(w => w.code === "FOLD_BOUNDARY_EXCURSION"));
  assert.equal(projection.paths[0].failure, null); assert.equal(powerless.winner, null);
});
test("a ballistic600 junction crossing preserves velocity and local offset; onward adjacent junction remains physically reachable", () => {
  const w = world(600), ship = w.ships[0], gate = S.Space.gateways(2).find(g => g.id === "gate-1-2-2-0");
  Object.assign(ship, { x: gate.x + 5000, y: gate.y + 600, vx: -600, vy: 0,
    flight: { mode: "translate", nodeId: gate.id, fromLayer: 2, toLayer: 1, startedAt: 0 } });
  while (ship.layer === 2 && w.time < 20) {
    const dt = S.stepSize(w, 20 - w.time); S.moveShips(w, dt); w.time += dt;
  }
  assert.equal(ship.layer, 1); assert.equal(ship.vx, -600); assert.equal(ship.vy, 0);
  assert.ok(Math.abs(ship.y - gate.y * 4 - 2400) < 1e-8);
  assert.ok(w.time < 6); assert.equal(ship.lastTranslation.toLayer, 1);
  const before = ship.lastTranslation.before;
  assert.equal(ship.x, before.x * 4); assert.equal(ship.y, before.y * 4);
  ship.flight = { mode: "translate", nodeId: "gate-0-1-2-0", fromLayer: 1, toLayer: 0, startedAt: w.time };
  const end = w.time + 18000;
  while (ship.layer === 1 && w.time < end) { const dt = S.stepSize(w, end - w.time); S.moveShips(w, dt); w.time += dt; }
  assert.equal(ship.layer, 0); assert.ok(ship.alive);
});
test("a spoke-aligned default-speed arrival descends straight through both outer gateways", () => {
  const w = world(), ship = w.ships[0];
  Object.assign(ship, { x: w.arrival.radius, y: 0, vx: -240, vy: 0 });
  const legs = [
    { mode: "translate", nodeId: "gate-1-2-2-0", toLayer: 1, timeout: 600 },
    { mode: "translate", nodeId: "gate-0-1-2-0", toLayer: 0, timeout: 600 },
  ];
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs } }] });
  while (ship.layer !== 0 && w.time < 300) {
    const dt = S.stepSize(w, 300 - w.time);
    S.moveShips(w, dt); w.time += dt;
  }
  assert.equal(ship.layer, 0);
  assert.equal(ship.layerSegment, 2);
  assert.ok(w.time < 270);
  assert.equal(ship.vx, -240); assert.equal(ship.vy, 0);
});
test("stock capture/armed/heavy nonradial approaches execute2→1→0 without emergency translation; previews share real coordinates", () => {
  for (const [side, index] of [["a", 0], ["b", 5]]) {
    const w = world(), ship = w.ships.filter(s => s.side === side)[index];
    const angle = w.entryBearings[side], sector = (Math.round(angle / (Math.PI / 4)) + 8) % 8;
    ship.vx = 240 * Math.cos(angle + Math.PI + .2); ship.vy = 240 * Math.sin(angle + Math.PI + .2);
    const command = { duration: 900, groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
      { mode: "translate", nodeId: `gate-1-2-2-${sector}`, toLayer: 1, timeout: 6000 },
      { mode: "translate", nodeId: `gate-0-1-2-${sector}`, toLayer: 0, timeout: 6000 },
      { mode: "coast", duration: 1 },
    ] } }] };
    const preview = S.preview(w, side, command, { horizon: 6000 }).paths.find(p => p.id === ship.id);
    assert.equal(preview.failure, null); assert.ok(preview.points.some(p => p.layer === 1)); assert.ok(preview.points.some(p => p.layer === 0));
    S.applyCommands(w, side, command);
    while (w.time < 6000 && ship.layer !== 0) { const dt = S.stepSize(w, 6000 - w.time); S.moveShips(w, dt); w.time += dt; }
    assert.equal(ship.layer, 0);
    assert.deepEqual(ship.flightProgress.transitions.map(t => t.time), preview.transitions.slice(0, 2).map(t => t.time));
    assert.equal(w.events.filter(e => e.type === "translation" && e.shipId === ship.id).length, 2);
    assert.ok(!w.events.some(e => e.shipId === ship.id && e.emergency));
  }
});
test("fold-arrival input replay reproduces scenario, shared speed and exact paused gateway steering", async () => {
  const w = S.create(1573, 12), history = [];
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan; plan.speed = 480;
    history.push({ side, phase: "deployment", plan: S.clone(plan) }); S.deploy(w, side, plan);
  }
  const own = w.ships[0], gate = S.Space.gateways(2).sort((a, b) =>
    Math.hypot(a.x - own.x, a.y - own.y) - Math.hypot(b.x - own.x, b.y - own.y))[0];
  const commands = { a: { duration: 900, groups: [{ shipIds: [own.id], flight: { mode: "translate", nodeId: gate.id, toLayer: 1 } }] },
    b: { duration: 900, groups: [] } };
  for (const side of ["a", "b"]) {
    history.push({ side, phase: "orders", turn: 0, command: commands[side] }); S.applyCommands(w, side, commands[side]);
  }
  await S.advance(w, 900);
  const restored = await replayRecord({ seed: 1573, relicSeed: 12, objectiveOptions: { relicCount: 3, victoryTarget: 2 }, history }, S);
  assert.equal(hash(w), hash(restored.world));
});
// Gateway fold edge cases ported from the retired adaptive fold suite to ordinary stepping.
const foldGate = S.Space.GATEWAYS.find(node => node.lower === 0 && node.anchor.y === 0);
const foldEndpoint = S.Space.endpoint(foldGate, 1);
function gatewaySetup({ emergency = false, remoteModules = { drive: 1, capture: 1 }, rulesVersion } = {}) {
  const w = S.create(1573, 12, { rulesVersion });
  w.bodies = [{ id: "root", kind: "planet", parentId: null, radius: 1, mu: 0 }];
  for (const relic of w.relics) Object.assign(relic, { kind: "body", bodyId: "root", history: [] });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = [plan.ships[0]]; plan.speed = 0;
    plan.ships[0].modules = side === "a" ? { drive: 2, capture: 1 } : remoteModules;
    plan.ships[0].systems.sensor.mode = "off"; plan.ships[0].systems.laser.enabled = false;
    S.deploy(w, side, plan);
  }
  const [own, remote] = w.ships;
  Object.assign(own, { layer: 1, layerSegment: 3, x: foldEndpoint.x - S.Space.APERTURE - 1, y: foldEndpoint.y, vx: 200, vy: 0 });
  Object.assign(remote, { layer: 2, x: 8000000, y: 100, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
  S.applyCommands(w, "a", { groups: [{ shipIds: [own.id], flight: emergency ?
    { mode: "crash-translate", toLayer: 0 } : { mode: "translate", nodeId: foldGate.id, toLayer: 0 } }] }, { assess: false });
  return { w, own, remote };
}
function stepTo(w, end) {
  const steps = [];
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  while (w.time < end - 1e-9 && w.phase !== "complete") {
    const dt = S.stepSize(w, end - w.time); steps.push(dt); S.moveShips(w, dt); S.afterStep(w, dt);
  }
  return steps;
}
test("a positive gateway fold applies at the first entering step at its actual pose, preserving velocity", () => {
  const { w, own } = gatewaySetup(), start = own.x;
  const steps = stepTo(w, 1), fold = own.lastTranslation;
  assert.equal(own.layer, 0);
  assert.equal(fold.time, steps[0], "the fold cannot wait past the first step whose sweep enters the aperture");
  assert.ok(fold.time > 1 / 200 && fold.time <= .05);
  assert.equal(fold.before.x, start + 200 * fold.time, "the folded pose is the actual step pose, not the aperture edge");
  assert.ok(Math.abs(fold.before.x - foldEndpoint.x) <= S.Space.APERTURE);
  const after = w.history[own.id].find(point => point.time === fold.time && point.layer === 0);
  assert.equal(after.x, fold.before.x * 4); assert.equal(after.y, fold.before.y * 4);
  assert.equal(after.vx, 200); assert.equal(own.vx, 200); assert.equal(own.vy, 0);
  assert.equal(w.events.filter(e => e.type === "translation" && e.shipId === own.id).length, 1);
});
test("an unmet orbital goal holds its leg and never folds, then fails at its timeout", async () => {
  const { w, own } = gatewaySetup();
  w.bodies = [{ id: "root", kind: "planet", parentId: null, radius: 1, mu: 1e10 }];
  Object.assign(own, { layer: 0, x: 100000, y: 0, vx: 0, vy: 0 });
  S.applyCommands(w, "a", { groups: [{ shipIds: [own.id], flight: { mode: "sequence", legs: [
    { mode: "orbit", bodyId: "root", altitude: 99999, direction: 1, timeout: 62 },
    { mode: "translate", nodeId: foldGate.id, toLayer: 1, timeout: 2 },
  ] } }] }, { assess: false });
  await S.advance(w, 60);
  assert.equal(w.time, 60);
  assert.equal(own.flightProgress.index, 0); assert.equal(own.flightProgress.status, "running");
  assert.equal(own.flightProgress.goal.reached, false);
  assert.equal(own.layer, 0); assert.equal(own.lastTranslation, undefined);
  await S.advance(w, 60);
  assert.equal(w.time, 120);
  assert.equal(own.flightProgress.status, "failed"); assert.equal(own.flightProgress.index, 0);
  assert.equal(own.layer, 0); assert.equal(own.lastTranslation, undefined);
});
test("crash-fold drive damage precedes same-epoch emission publication and sensing", () => {
  const measure = emit => {
    const { w, own, remote } = gatewaySetup({ emergency: true, remoteModules: { drive: 1, sensor: 1 } });
    const arrivalX = (foldEndpoint.x - S.Space.APERTURE - 1 + 200 * 10) * 4;
    Object.assign(remote, { layer: 0, layerSegment: 0, x: arrivalX + 10, y: 3000 });
    Object.assign(remote.systems.sensor, { mode: "fixed", heading: -Math.PI / 2, width: 1.2, active: false });
    stepTo(w, 10);
    const fold = own.lastTranslation;
    assert.equal(fold.time, 10); assert.equal(fold.lostDrives.length, 1);
    for (const module of own.inventory) {
      const limits = w.moduleHistory[module.id].filter(point => point.time === fold.time);
      assert.deepEqual(limits.map(point => [point.layer, point.segment]), [[1, 3], [0, 4]], module.id);
      assert.equal(limits[1].alive, !fold.lostDrives.includes(module.id), `${module.id} right limit is post-damage`);
    }
    w.time = fold.time + emit + Math.hypot(remote.x - (arrivalX + 200 * emit), remote.y) / S.RULES.lightSpeed;
    (w.emissionExposureThrough ||= {})[remote.id] = w.time;
    S.remember(w); w.pendingReports = []; S.sense(w);
    const readouts = w.pendingReports.filter(r => r.type === "contact" && r.side === "b").map(r => r.data);
    assert.equal(readouts.length, 1);
    return readouts[0].measuredPower;
  };
  // Light emitted just after the fold already carries the damaged signature (2 of 3 live modules).
  const atFold = measure(.02), later = measure(.07);
  assert.ok(Math.abs(10 * Math.log10(atFold / later)) < 3, `${atFold} vs ${later}`);
});
