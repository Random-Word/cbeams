"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const { createRequire } = require("node:module");
const C = require("../combat-model.js"), S = require("../system-model.js"), B = require("../system-battle.js");
const { hash } = require("../system-service.cjs"), { fixture } = require("./combat-cleanup-fixture.cjs");
const receiptTypes = new Set(["kill", "blast", "module-destroyed", "surface-absorbed", "fire", "fire-withheld", "shield", "damage"]);
const near = (a, b, tolerance = 1e-10) => assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`);
function load(name, transform, requireOverride) {
  const filename = path.resolve(__dirname, "..", name), module = { exports: {} }, localRequire = createRequire(filename);
  const context = { module, exports: module.exports, require: requireOverride || localRequire,
    setTimeout, setImmediate, TextEncoder, console, probe: {} };
  vm.runInNewContext(transform(fs.readFileSync(filename, "utf8")), context, { filename });
  return { api: module.exports, probe: context.probe };
}
function instrument() {
  return load("combat-model.js", source => source
    .replace("let contactCounter = ", "probe.study = study; probe.legacyStates = friendlyEphemerides.length; probe.diagnosticBuffers = [observations, trackEvaluations, shotEvaluations, contactAllocations, contactShotEnergy].filter(Boolean).length;\n    let contactCounter = ")
    .replace("Object.assign(friendly, integrateStep", "probe.legacyIntegrations = (probe.legacyIntegrations || 0) + 1;\n        Object.assign(friendly, integrateStep")
    .replaceAll("summary.detections++;", "probe.detections = (probe.detections || 0) + 1; summary.detections++;")
    .replaceAll("const epochs = summary.nodeEpochs.find", "probe.nodeLookups = (probe.nodeLookups || 0) + 1; const epochs = summary.nodeEpochs.find")
    .replace("function accountManeuver(b, force, h, mass) {", "function accountManeuver(b, force, h, mass) { probe.maneuverCalls = (probe.maneuverCalls || 0) + 1;")
    .replace("controllerAt: t });", "controllerAt: (probe.observations = (probe.observations || 0) + 1, t) });")
    .replace('trackEvaluations.push({ kind: "delivered-track"', 'trackEvaluations.push({ kind: (probe.tracks = (probe.tracks || 0) + 1, "delivered-track")')
    .replace('shotEvaluations.push({ kind: "shot-prediction"', 'shotEvaluations.push({ kind: (probe.shots = (probe.shots || 0) + 1, "shot-prediction")')
    .replace("outstandingCommitments: clone(obs.commitments)", "outstandingCommitments: (probe.allocations = (probe.allocations || 0) + 1, clone(obs.commitments))"));
}
function modular(config = fixture()) {
  config.moduleGroups = true;
  for (const body of config.bodies) {
    S.Physical.allocate(body.modules, body.hullMass, body.signature, body.radius);
    for (const m of body.modules) m.id = `${body.id}:${m.id}`;
  }
  return config;
}
function pumpFixture(onChunk) {
  const helpers = load("combat-helpers.js", source => {
    const marker = "generator = core(withoutEntryHistories(config), control)";
    assert.ok(source.includes(marker), "combat-helpers.js interactive run generator marker missing");
    assert.ok(source.includes("Date.now()"), "combat-helpers.js Date.now() marker missing");
    return source
      .replace(marker, "generator = probe.generator(control)")
      .replaceAll("Date.now()", "probe.now");
  });
  const localRequire = createRequire(path.resolve(__dirname, "..", "combat-model.js"));
  const { api } = load("combat-model.js", source => source, id => id === "./combat-helpers.js" ? helpers.api : localRequire(id));
  const probe = helpers.probe;
  Object.assign(probe, { now: 0, produced: [] });
  probe.generator = function* () {
    yield { phase: "orders", time: 0, frame: { time: 0, bodies: [] } };
    for (let index = 0; index < 4; index++) {
      probe.produced.push(index); probe.now += 9;
      onChunk?.(index);
      yield { phase: "diagnostics", events: [{ type: "chunk", index }] };
    }
    yield { phase: "orders", time: 1, frame: { time: 1, bodies: [] },
      events: [{ type: "fixture-complete", time: 1 }] };
  };
  return { run: api.createInteractiveRun(fixture()), probe };
}
test("interactive diagnostic chunks yield to timers without changing collected results", async () => {
  let timer, timerRan = false;
  const { run, probe } = pumpFixture(index => {
    if (index === 0) timer = setTimeout(() => { timerRan = true; }, 0);
  });
  try {
    await run.start();
    const out = await run.advance({}, 1);
    assert.equal(timerRan, true, "long resolutions must not starve the timer queue");
    assert.deepEqual(probe.produced, [0, 1, 2, 3]);
    assert.deepEqual(JSON.parse(JSON.stringify(out.events)),
      [...[0, 1, 2, 3].map(index => ({ type: "chunk", index })), { type: "fixture-complete", time: 1 }]);
  } finally { clearTimeout(timer); run.close(); }
});
test("interactive cancellation after yielding stops before the next chunk", async () => {
  const controller = new AbortController();
  let timer;
  const { run, probe } = pumpFixture(index => {
    if (index === 0) timer = setTimeout(() => controller.abort(), 0);
  });
  try {
    await run.start();
    await assert.rejects(run.advance({}, 1, undefined, { signal: controller.signal }), { code: "BATTLE_ABORTED" });
    assert.deepEqual(probe.produced, [0]);
    assert.throws(() => run.checkpoint(), /not at an accepted pause/);
  } finally { clearTimeout(timer); run.close(); }
});
function geometry(body) {
  body.hullMass = S.Physical.structureMass(body.modules);
  body.radius = S.Physical.radius(body.modules);
  body.signature = S.Physical.signature(body.modules);
}
function world(modules = { drive: 2, sensor: 1, laser: 1, capture: 1 }) {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = [plan.ships[0]]; plan.ships[0].modules = modules; plan.speed = 0;
    S.deploy(w, side, plan);
  }
  for (const ship of w.ships) Object.assign(ship, { layer: 2, x: ship.side === "a" ? 4000000 : 4000300,
    y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  return w;
}
test("fair continuous runs allocate no legacy ephemerides or finite-study accounting; finite/nonfair paths retain both", async () => {
  const { api, probe } = instrument(), c = fixture();
  c.laserPower = 1;
  const run = api.createInteractiveRun(c);
  try {
    await run.start(); const out = await run.advance({}, 10);
    assert.ok(out.observations.length && out.shotEvaluations.length);
    assert.equal(probe.legacyStates, 0);
    assert.equal(probe.legacyIntegrations || 0, 0);
    assert.equal(probe.study, false);
    for (const key of ["detections", "nodeLookups", "maneuverCalls"]) assert.equal(probe[key] || 0, 0, key);
  } finally { run.close(); }
  c.duration = 10;
  const finite = api.runScenario(c);
  assert.equal(probe.study, true);
  assert.ok(probe.detections > 0 && probe.nodeLookups > 0 && probe.maneuverCalls > 0);
  assert.equal(finite.summary.shots, finite.events.filter(e => e.type === "fire").length);
  assert.ok(finite.summary.energyJ > 0 && finite.summary.firstDetectT !== null);
  api.runScenario(api.createScenario("missile-defense", { duration: 2, dt: .05 }));
  assert.ok(probe.legacyStates > 0 && probe.legacyIntegrations > 0);
});
test("lean publication materializes no diagnostic records, while full defaults and consumable physical state remain exact", async () => {
  const c = fixture(); c.laserPower = 1;
  const a = instrument(), b = instrument();
  const full = a.api.createInteractiveRun(c, { retainContacts: true, eventTypes: receiptTypes });
  const lean = b.api.createInteractiveRun(c, { retainContacts: true, eventTypes: receiptTypes, publishDiagnostics: false });
  try {
    await full.start(); const initial = await lean.start();
    assert.equal(initial.diagnosticPublication, "omitted");
    for (let i = 0; i < 4; i++) {
      const x = await full.advance({}, 2.5), y = await lean.advance({}, 2.5);
      for (const key of ["frame", "frames", "events"])
        assert.deepEqual(S.clone(y[key]), S.clone(x[key]), key);
      for (const key of ["observations", "trackEvaluations", "shotEvaluations", "contactAllocations", "contactShotEnergy"])
        assert.equal(Object.hasOwn(y, key), false, key);
    }
    for (const key of ["observations", "tracks", "shots", "allocations"]) {
      assert.ok(a.probe[key] > 0, key);
      assert.equal(b.probe[key] || 0, 0, key);
    }
    assert.deepEqual(Object.fromEntries(["observations", "tracks", "shots", "allocations"].map(key => [key, a.probe[key]])),
      // 38 scout + 28 targeter readouts plus 16 received-beam incidence bearings.
      { observations: 82, tracks: 28, shots: 20, allocations: 20 });
    assert.equal(a.probe.diagnosticBuffers, 5);
    assert.equal(b.probe.diagnosticBuffers, 0);
  } finally { full.close(); lean.close(); }
});
test("ablated module mass, geometry and signature disappear at the damage epoch without a velocity kick or lost IDs", async () => {
  const c = modular(), source = c.bodies[0], target = c.bodies[1];
  c.laserPower = 1;
  target.orders.laser.enabled = false;
  target.orders.navigation = { mode: "burn", heading: 0, power: 1, duration: 60, targetId: null };
  const sensor = target.modules.find(m => m.type === "sensor");
  sensor.hp = .001;
  const oldMass = S.Physical.mass(target.modules), oldVx = target.vx, calls = [];
  const run = C.createInteractiveRun(c, { integrateBody(state, dt, time, force, mass, maxSpeed) {
    if (state.id === target.id) calls.push({ time, dt, vx: state.vx, mass, force: { ...force } });
    return C.integrateStep(state, dt, 0, force, mass, maxSpeed);
  } });
  try {
    await run.start();
    const out = await run.advance({}, 10), destroyed = out.events.filter(e => e.type === "module-destroyed");
    assert.equal(destroyed.length, 1);
    assert.equal(destroyed[0].moduleId, sensor.id);
    const after = out.frame.bodies.find(b => b.id === target.id), lossAt = destroyed[0].time;
    assert.deepEqual(after.modules.map(m => m.id), target.modules.map(m => m.id));
    assert.equal(after.modules.find(m => m.id === sensor.id).hp, 0);
    const newMass = oldMass - sensor.mass - sensor.structureMass;
    near(after.mass, newMass);
    near(after.radius ** 2, target.radius ** 2 - sensor.crossSection);
    near(after.signature, target.signature - sensor.coldSignature);
    near(after.hullMass, target.hullMass - sensor.structureMass);
    const suffix = calls.find(q => Math.abs(q.time - lossAt) < 1e-9 && q.mass === after.mass);
    assert.ok(suffix, "remaining same-tick motion uses the new mass at actual photon damage time");
    const force = C.driveRatedForce(target.modules.filter(m => m.type === "drive").length);
    near(suffix.vx, oldVx + force / oldMass * lossAt);
    near(after.vx, oldVx + force / oldMass * lossAt + force / newMass * (out.frame.time - lossAt));
    assert.ok(calls.some(q => Math.abs(q.mass - oldMass) < 1e-9));
    assert.ok(after.radius > 0 && source.modules.every(m => m.hp > 0));
  } finally { run.close(); }
});
test("damage accounting survives split/merge, dead-only partitions and zero-mass transfers without creating mass or momentum", () => {
  const w = world(), ship = w.ships[0], dead = ship.inventory.find(m => m.type === "sensor");
  const original = S.mass(ship), velocity = { vx: 11.3, vy: -7.1 };
  const placement = m => [m.lx / ship.radius, m.ly / ship.radius, m.lr / ship.radius];
  const layout = new Map(ship.inventory.map(m => [m.id, placement(m)]));
  Object.assign(ship, velocity); dead.hp = 0;
  S.Topology.geometry(ship);
  near(S.mass(ship), original - dead.mass - dead.structureMass);
  for (const m of ship.inventory) placement(m).forEach((value, i) => near(value, layout.get(m.id)[i]));
  const remaining = S.mass(ship), id = dead.id;
  const child = S.Topology.split(w, ship, [id], "a-history-only");
  assert.equal(child.alive, false); assert.equal(S.mass(child), 0); assert.equal(child.radius, 0);
  child.vx = 123; child.vy = 234;
  S.Topology.merge(w, child, ship);
  assert.equal(ship.vx, velocity.vx); assert.equal(ship.vy, velocity.vy);
  near(S.mass(ship), remaining);
  assert.equal(ship.inventory.find(m => m.id === id).hp, 0);
  for (const m of ship.inventory) {
    placement(m).forEach((value, i) => near(value, layout.get(m.id)[i]));
    assert.ok(Math.hypot(m.lx, m.ly) + m.lr <= ship.radius + 1e-10);
  }
  for (const m of ship.inventory) m.hp = 0;
  S.Topology.derive(ship);
  const other = w.ships[1]; other.inventory.forEach(m => { m.hp = 0; }); S.Topology.derive(other);
  S.Topology.transfer(w, ship, other, ship.inventory.map(m => m.id));
  assert.equal(w.dockingDissipation, 0);
  for (const hull of [ship, other]) {
    assert.equal(S.mass(hull), 0); assert.equal(hull.alive, false);
    for (const key of ["x", "y", "vx", "vy", "radius"]) assert.ok(Number.isFinite(hull[key]));
  }
  assert.equal(S.integrate([], other, 0, 1, { x: 100, y: 0 }, 0).vx, other.vx);
  assert.equal(C.integrateStep(other, 1, 0, { x: 100, y: 0 }, 0).vx, other.vx);
  assert.equal(C.integrateStep({ ...other, mass: 0 }, 1, 0, { x: 100, y: 0 }).vx, other.vx);
});
test("all-dead combat inventory is a finite ballistic historical identity, not a zero-radius live attacker", async () => {
  const c = modular(), target = c.bodies[1];
  target.modules.forEach(m => { m.hp = 0; });
  Object.assign(target, { alive: false, vx: 3 });
  geometry(target);
  const run = C.createInteractiveRun(c);
  try {
    await run.start(); const out = await run.advance({}, 1), after = out.frame.bodies.find(b => b.id === target.id);
    assert.equal(after.alive, false); assert.equal(after.mass, 0); assert.equal(after.radius, 0);
    assert.equal(after.vx, 3); near(after.x, target.x + 3, 1e-8);
    assert.deepEqual(after.modules.map(m => m.id), target.modules.map(m => m.id));
    assert.ok(!out.events.some(e => e.type === "fire" && e.actorId === target.id));
  } finally { run.close(); }
});
test("stored payload structure follows its own live hardware and cannot leave an invulnerable live carrier ghost", async () => {
  const Plans = require("../fair-plans.js"), G = require("../game-model.js");
  for (const [hostAlive, payloadAlive] of [[true, true], [true, false], [false, true], [false, false]]) {
    const c = C.createFairScenario(Plans.DEFENSE_PLANS[2], Plans.ATTACK_PLANS[0], { duration: 2 });
    Object.assign(c, { mu: 0, centralRadius: 0 });
    c.bodies.forEach((body, i) => {
      Object.assign(body, { x: 4000000 + i * 1000, y: 0, vx: 2, vy: 0, orders: G.defaultOrders(),
        controller: { type: "coast", cadence: .05, parameters: {} } });
      body.orders.laser.enabled = false;
    });
    const host = c.bodies.find(b => b.team === "friendly"), payload = host.payloads[0].body;
    if (!hostAlive) host.modules.forEach(m => { m.hp = 0; });
    if (!payloadAlive) payload.modules.forEach(m => { m.hp = 0; });
    const expectedMass = (hostAlive ? host.hullMass + host.modules.reduce((n, m) => n + m.mass, 0) : 0) +
      (payloadAlive ? payload.hullMass + payload.modules.reduce((n, m) => n + m.mass, 0) : 0);
    const run = C.createInteractiveRun(c);
    try {
      const out = await run.start(), physical = out.frame.bodies.find(b => b.id === host.id);
      assert.equal(physical.mass, expectedMass);
      assert.equal(physical.alive, hostAlive || payloadAlive);
      assert.equal(physical.radius > 0, hostAlive || payloadAlive);
      const visible = ((hostAlive ? host.modules.length : 0) + (payloadAlive ? payload.modules.length : 0)) /
        (host.modules.length + payload.modules.length);
      near(physical.radius, host.radius * Math.sqrt(visible));
      near(physical.signature, host.signature * visible);
      assert.equal(physical.modules.filter(m => m.type === "hull" && m.payloadId).length, 1, "marker identity is retained, not integrated as debris");
      assert.equal(physical.modules.filter(m => m.payloadId && m.type !== "hull").length, payload.modules.length);
    } finally { run.close(); }
  }
});
test("strategic and tactical crash destruction agree at the spool endpoint on inertia, geometry and forecasts", async () => {
  const a = world({ drive: 2, capture: 1 }); a.time = 1;
  const b = S.clone(a), ship = a.ships[0], beforeCrash = { x: ship.x, y: ship.y };
  const flight = { mode: "crash-translate", toLayer: 1 };
  for (const w of [a, b]) S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight }] });
  const preview = S.preview(a, "a", { groups: [] }, { horizon: 10 });
  await B.enter(b, S, [[b.ships[0].id, b.ships[1].id]]);
  S.moveShips(a, 10);
  await B.advance(b, S, 10);
  const strategic = a.ships[0], tactical = b.ships[0];
  for (const key of ["hullMass", "radius", "signature", "vx", "vy", "x", "y", "layer"]) near(tactical[key], strategic[key], 1e-8);
  assert.equal(S.mass(tactical), S.mass(strategic));
  assert.equal(tactical.inventory.filter(m => m.hp > 0).length, 2);
  const endpoint = preview.paths.find(p => p.id === ship.id).points.at(-1);
  for (const key of ["x", "y", "vx", "vy", "layer"]) near(endpoint[key], strategic[key], 1e-8);
  const lost = strategic.inventory.find(m => m.hp <= 0), history = a.moduleHistory[lost.id];
  assert.ok(history.some(p => p.time === 11 && p.layer === 2 && p.alive));
  assert.ok(history.some(p => p.time === 11 && p.layer === 1 && !p.alive));
  assert.ok(b.moduleHistory[lost.id].some(p => p.time === 11 && p.layer === 2 && p.alive));
  assert.ok(b.moduleHistory[lost.id].some(p => p.time === 11 && p.layer === 1 && !p.alive));
  const oldPhoton = C.retardedSample(history, { layer: 2, x: beforeCrash.x + 1000, y: beforeCrash.y }, 10.5, 100);
  assert.equal(oldPhoton.alive, true); near(oldPhoton.epoch, .5, 1e-8);
});
test("loaded-module destruction retains cargo ownership until ordinary drop and old photons retain their original pose/layer", () => {
  const w = world(), ship = w.ships[0], slot = ship.inventory.find(m => m.type === "capture");
  Object.assign(w.relics[0], { kind: "carried", moduleId: slot.id, carrierId: ship.id, bodyId: null });
  const event = S.Physical.emission("laser", ship, 0, [ship.inventory.find(m => m.type === "laser").id]);
  w.emissionEvents = [event]; S.remember(w);
  const old = S.clone(w.moduleHistory[slot.id].at(-1)), expected = S.mass(ship) - slot.mass - slot.structureMass;
  slot.hp = 0; S.Topology.geometry(ship); w.time = 1; S.remember(w); S.capture(w, 0);
  assert.equal(w.relics[0].kind, "drifting"); assert.equal(w.relics[0].moduleId, null);
  assert.equal(w.relics[0].pose.x, ship.x); assert.equal(w.relics[0].pose.vx, ship.vx);
  near(S.mass(ship), expected);
  assert.deepEqual(w.moduleHistory[slot.id][0], old);
  assert.equal(w.moduleHistory[slot.id].at(-1).alive, false);
  assert.equal(w.moduleHistory[slot.id].at(-1).signature, 0);
  ship.layer = 1; ship.x += 1e6;
  assert.equal(event.layer, 2); assert.equal(event.x, 4000000);
  assert.equal(C.retardedSample(S.Physical.emissionHistory(event),
    { layer: 2, x: event.x + 1000, y: event.y }, 10.5, 100).signature, .15);
});
test("system receipt adapter and ordinary full-diagnostic runs produce identical world hashes", async () => {
  let diagnosticRecords = 0;
  const full = load("system-battle.js", source => source, name => name === "./combat-model.js" ? {
    ...C, createInteractiveRun(config, runtime) {
      const runner = C.createInteractiveRun(config, { ...runtime, publishDiagnostics: true });
      return { ...runner, async advance(...args) {
        const chunk = await runner.advance(...args);
        diagnosticRecords += chunk.observations.length + chunk.trackEvaluations.length;
        return chunk;
      } };
    },
  } : require(createRequire(path.resolve(__dirname, "../system-battle.js")).resolve(name))).api;
  const a = world(), target = a.ships[1];
  // Weaken the exposed hardware; inventory order no longer guarantees loss.
  for (const m of target.inventory) if (m.type !== "capture") m.hp = .001;
  target.systems.laser.enabled = false;
  a.ships[0].vx = 1; target.vx = -1;
  const b = S.clone(a);
  for (const w of [a, b]) for (const ship of w.ships) ship.systems.sensor.active = true;
  await B.enter(a, S, [[a.ships[0].id, a.ships[1].id]]);
  await full.enter(b, S, [[b.ships[0].id, b.ships[1].id]]);
  for (let i = 0; i < 12; i++) {
    await B.advance(a, S, .5); await full.advance(b, S, .5);
    // The vm-loaded adapter writes sandbox-realm objects; the strict JSON hash needs plain host-realm values.
    assert.equal(hash(a), hash(S.clone(b)));
  }
  assert.ok(diagnosticRecords > 0);
  assert.ok(a.events.some(e => e.type === "combat-module-destroyed"));
});
