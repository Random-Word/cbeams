"use strict";
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const Fleet = require("../fleet-intelligence.js");
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js"), S = require("../system-model.js"), B = require("../system-battle.js"), I = require("../system-intercept.js");
const { continueUnchanged } = require("./helpers/ship-orders.cjs");
const clone = S.clone;
test("ordinary rule parameters and delivered-estimate fire verdicts survive native entry", async t => {
  const parameters = require("../ordinary-parameters.js");
  for (const [name, positionSigma, age, covariance, eligible] of [
    ["between native and former preview probability floors", 2, 0, false, true],
    ["below the probability floor", 3, 0, false, false],
    ["aged covariance with native process noise", .5, 6, true, true],
    ["process noise withholds an aging estimate", .5, 8, true, false],
  ]) await t.test(name, async () => {
    const w = S.create(1573, 12, { rulesVersion: 21 });
    for (const side of ["a", "b"]) {
      const plan = S.observe(w, side).plan;
      plan.ships = [plan.ships[0]]; plan.speed = 0;
      plan.ships[0].modules = side === "a" ? { drive: 1, laser: 1 } : { drive: 1 };
      S.deploy(w, side, plan);
    }
    for (const [i, ship] of w.ships.entries()) {
      Object.assign(ship, { x: 4000000 + i * 200, y: 100, vx: 0, vy: 0, layer: 2,
        flight: { mode: "coast" } });
      Object.assign(ship.systems.laser, { enabled: i === 0, mode: "track", targetId: "delivered-target" });
      for (const module of ship.inventory) if (module.type === "laser") module.mission = clone(ship.systems.laser);
    }
    const source = w.ships[0], target = { id: "delivered-target", ownerId: source.id, kind: "track", layer: 2,
      x: 4000200, y: 100, vx: 0, vy: 0, epoch: -age, measurementEpoch: -age,
      deliveredAt: 0, receivedAt: 0, positionSigma, velocitySigma: .05,
      observations: 4,
      ...(covariance ? { covariance: Array.from({ length: 4 }, (_, i) =>
        Array.from({ length: 4 }, (_, j) => i === j ? i < 2 ? positionSigma ** 2 : .05 ** 2 : 0)) } : {}) };
    const strategicConfig = B.makeConfig(w, S), before = I.engagement(source, target, 0, S).modules[0];
    assert.equal(before.eligible, eligible, JSON.stringify(before));
    let config;
    try {
      await B.enter(w, S, [[source.id, w.ships[1].id]]);
      config = clone(w.engagement.config);
      for (const key of Object.keys(parameters)) {
        assert.equal(strategicConfig[key], S.SENSOR[key], `coarse ${key}`);
        assert.equal(config[key], S.SENSOR[key], `native ${key}`);
      }
      const after = I.engagement(source, target, 0, S).modules[0];
      for (const field of ["eligible", "hitProbability", "predictedSigma", "capture"])
        assert.equal(after[field], before[field], field);
      assert.deepEqual(after.withheldReasons, before.withheldReasons);
    } finally { B.discard(w); }
    const run = C.createInteractiveRun(config, {
      retainContacts: true, deliveredContacts: body => body.id === source.id ? [target] : [],
    });
    try {
      await run.start();
      const result = await run.advance({}, .05), shots = result.events.filter(e => e.type === "fire");
      assert.equal(shots.length > 0, eligible, JSON.stringify(result.events));
      if (eligible) {
        const preview = I.engagement(source, target, shots[0].time, S).modules[0];
        assert.ok(Math.abs(preview.hitProbability - shots[0].hitProbability) < 1e-14);
        assert.equal(preview.predictedSigma, shots[0].predictedSigma);
      } else {
        assert.ok(before.withheldReasons.includes("hit-probability-floor"));
        assert.ok(result.events.some(e => e.type === "fire-withheld" && e.reason === "hit-probability-floor"));
      }
    } finally { await run.close(); }
  });
});
async function battleConfig(w) {
  const probe = clone(w);
  await B.enter(probe, S, [[probe.ships[0].id, probe.ships.at(-1).id]]);
  const config = clone(probe.engagement.config);
  B.discard(probe);
  return config;
}
test("each finite pulse reaches its target hull once", async () => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 1 : 2);
    for (const ship of plan.ships) ship.modules = side === "a" ? { drive: 1, laser: 1 } : { drive: 1 };
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { x: 100 + i * 200, y: 100, vx: 0, vy: 0, layer: 2,
      flight: { mode: "coast" } });
    Object.assign(ship.systems.sensor, { mode: "off", active: false });
    Object.assign(ship.systems.laser, { enabled: i === 0, mode: "track", targetId: "aim-track" });
  }
  const config = await battleConfig(w);
  Object.assign(config, { mu: 0, beamWaist: .8, beamDivergence: .001, assumedAcceleration: 0 });
  const contact = { id: "aim-track", kind: "track", layer: 2, x: 300, y: 100, vx: 0, vy: 0,
    epoch: 0, deliveredAt: 0, receivedAt: 0, measurementEpoch: 0, positionSigma: .01, velocitySigma: 0,
    observations: 4 };
  const deliveredContacts = body => body.id === "a-1" ? [contact] : [];
  const initialHP = config.bodies.find(body => body.id === "b-1").modules.map(module => module.hp);
  const run = C.createInteractiveRun(config, { deliveredContacts, retainContacts: true });
  try {
    await run.start();
    const result = await run.advance({}, 1), events = result.events;
    assert.equal(result.frame.time, 1);
    assert.equal(events.filter(event => event.type === "fire").length, 2);
    const lights = events.filter(event => event.type === "light-received" && event.bodyId === "b-1");
    const finalHP = result.frame.bodies.find(body => body.id === "b-1").modules.map(module => module.hp);
    assert.equal(lights.length, 2, "each real pulse still reaches the hull once");
    assert.ok(finalHP.some((hp, i) => hp < initialHP[i]));
  } finally { await run.close(); }
});
test("physical pulse energy and engagement forecasts use the same default and explicit configuration", async t => {
  for (const power of [undefined, 125, 0]) {
    const w = S.create(1573, 12, { rulesVersion: 21 });
    for (const side of ["a", "b"]) {
      const p = S.initialPlan(side, w.entryBearings[side], w.arrival);
      p.ships = [p.ships[0]]; p.speed = 0;
      p.ships[0].modules = side === "a" ? { drive: 1, sensor: 1, laser: 1 } : { drive: 1 };
      S.deploy(w, side, p);
    }
    for (const [i, ship] of w.ships.entries()) {
      Object.assign(ship, { layer: 2, x: 4000000 + i * 200, y: 100, vx: 0, vy: 0 });
      S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "coast" },
        systems: { sensor: { mode: "fixed", width: Math.PI * 2, active: true },
          laser: { enabled: ship.side === "a" }, shield: { enabled: false } } }] }, { assess: false });
    }
    S.remember(w);
    const config = await battleConfig(w);
    Object.assign(config, { hitThreshold: 0 });
    if (power !== undefined) Object.assign(config, { laserPower: power, pulseDuration: .12, laserCadence: 1.2 });
    const run = C.createInteractiveRun(config, { retainContacts: true });
    try {
      await run.start();
      const result = await run.advance({}, 16);
      const shots = result.events.filter(e => e.type === "fire" && e.actorId === "a-1");
      assert.equal(shots.length > 0, config.laserPower > 0, JSON.stringify({ contacts: result.frame.contacts,
        laser: result.frame.bodies[0].laser, orders: result.frame.bodies[0].orders.laser,
        modules: result.frame.bodies[0].modules.filter(m => m.type === "laser"),
        events: result.events }));
      const track = result.frame.contacts.find(c => c.ownerId === "a-1" && c.kind === "track");
      const body = result.frame.bodies.find(b => b.id === "a-1");
      const ship = { ...w.ships[0], ...body, inventory: body.modules, systems: body.orders };
      const api = power === undefined ? S : { ...S, SENSOR: { ...S.SENSOR, ...config } };
      const forecast = I.engagement(ship, track, result.frame.time, api).modules[0];
      const pulseEnergy = shots[0]?.energy ?? 0;
      assert.equal(forecast.energyPerPulse, pulseEnergy);
      assert.ok(shots.every(e => e.energy === config.laserPower * config.pulseDuration));
      assert.ok(shots.every((e, i) => !i || e.time - shots[i - 1].time >= config.laserCadence - 1e-8));
      assert.ok(body.modules.filter(m => m.type === "laser").every(m => m.laserCharge === undefined));
      w.time = result.frame.time;
      replaceDeliveredContacts(w, "a", result.frame.contacts.filter(c => c.ownerId === "a-1"));
      w.engagement = { config, originTime: 0, shipIds: w.ships.map(ship => ship.id) };
      const path = S.preview(w, "a", { duration: S.RULES.minimumCommanderWindow, groups: [{ shipIds: ["a-1"],
        flight: { mode: "intercept", contactId: track.id, profile: "least-time", horizon: 1 } }] },
      { horizon: 1 }).paths.find(path => path.id === "a-1");
      assert.equal(path.intercept.engagement.atEntry.modules[0].energyPerPulse, pulseEnergy);
      w.ships[0].interceptPlan = path.intercept;
      assert.equal(S.observe(w, "a").own[0].interceptPlan.engagement.current.modules[0].energyPerPulse, pulseEnergy);
      t.diagnostic(JSON.stringify({ configuredPower: config.laserPower, duration: config.pulseDuration,
        cadence: config.laserCadence, physicalPulseEnergy: pulseEnergy, forecastPulseEnergy: forecast.energyPerPulse,
        previewPulseEnergy: path.intercept.engagement.atEntry.modules[0].energyPerPulse, emittedPulses: shots.length }));
    } finally { await run.close(); }
  }
});
async function fixture({ shield = false, friend = false, world = false, lasers = 1 } = {}) {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const p = S.observe(w, side).plan; p.ships = [p.ships[0]]; p.speed = 0;
    p.ships[0].modules = side === "a" ? { drive: 1, sensor: 1, laser: lasers, ...(shield ? { shield: 1 } : {}), ...(world ? { capture: 1 } : {}) } : { drive: 1 };
    if (side === "a" && friend) p.ships.push({ ...clone(p.ships[0]), id: "a-friend", name: "Friendly", offset: 0, modules: { drive: 1 } });
    S.deploy(w, side, p);
  }
  for (const ship of w.ships) {
    Object.assign(ship, { x: ship.side === "a" ? 100 : 300, y: 100, vx: ship.side === "a" ? 0 : -2, vy: 0 });
    ship.systems.shield.enabled = false; ship.systems.laser.enabled = false;
  }
  await B.enter(w, S, [["a-1", "b-1"]]);
  const cfg = clone(w.engagement.config);
  Object.assign(cfg, { c: 1000, bearingNoise: .4, delayNoise: .002, beamWaist: .2, beamDivergence: .0001,
    assumedAcceleration: 0, sensorCadence: .5, processingLatency: 0, laserCadence: 1, pulseDuration: .1 });
  return world ? { world: w, config: cfg } : cfg;
}
function topology(frame) {
  return frame.bodies.map(body => ({ ...clone(body),
    initialShield: { capacity: 0, lastHit: -1e9 }, burns: [] }));
}
async function acquired(cfg, aging = 12, evading = false) {
  let evasionStart = Infinity;
  const run = C.createInteractiveRun(cfg, { retainContacts: true, integrateBody: (state, dt, time, force, mass, maxSpeed) =>
    C.integrateStep(state, dt, 0, evading && state.id === "b-1" && time >= evasionStart && time < evasionStart + 12 ?
      { x: 0, y: .15 } : force, mass, maxSpeed) });
  await run.start();
  let out;
  for (let i = 0; i < 40; i++) {
    out = await run.advance({}, .5);
    if (out.frame.contacts.some(c => c.ownerId === "a-1" && c.kind === "track" && c.observations >= 3)) break;
  }
  const contact = out.frame.contacts.find(c => c.ownerId === "a-1" && c.kind === "track" && c.observations >= 3);
  assert.ok(contact, "real ranging delivered the evidence");
  const bodies = topology(out.frame);
  for (const body of bodies) {
    body.orders.sensor.active = false; body.orders.sensor.mode = "off";
    for (const module of body.modules) if (module.type === "sensor") module.mission = clone(body.orders.sensor);
  }
  if (evading) evasionStart = out.frame.time;
  out = await run.advance({}, aging, bodies);
  return { run, out, contactId: contact.id };
}
test("eliminate launches real sub-floor stale pulses, samples off-center and causes physical harm; standard holds", async () => {
  const cfg = await fixture();
  const execute = async policy => {
    const { run, out: acquiredOut, contactId } = await acquired(cfg);
    try {
      let out = acquiredOut, bodies = topology(out.frame), source = bodies.find(b => b.id === "a-1");
      const laser = source.modules.find(m => m.type === "laser");
      source.orders.laser = { ...source.orders.laser, enabled: true, mode: "track", targetId: contactId, firePolicy: policy };
      laser.mission = clone(source.orders.laser);
      const track = out.frame.contacts.find(c => c.id === contactId);
      assert.ok(out.frame.time - track.deliveredAt > 8);
      const nextAim = C.laserEvidenceSolution(track, source, out.frame.time + 1, cfg, laser.mission, 1, laser.actuationGroup);
      assert.ok(nextAim.hitProbability > 0 && nextAim.hitProbability < .12);
      // A possible unobserved lateral manoeuvre reaches the next sampled ray.
      const target = bodies.find(b => b.id === "b-1"), bearing = nextAim.intercept.heading;
      target.x = source.x + 100 * Math.cos(bearing); target.y = source.y + 100 * Math.sin(bearing);
      target.vx = target.vy = 0;
      assert.ok(Math.abs(target.y - source.y) > target.radius + 1, "center beam genuinely misses this plausible position");
      const initialHP = target.modules.reduce((n, m) => n + m.hp, 0), events = [];
      out = await run.advance({}, .5, bodies); events.push(...out.events);
      for (let i = 0; i < 7; i++) { out = await run.advance({}, .5); events.push(...out.events); }
      const shots = events.filter(e => e.type === "fire" && e.actorId === source.id);
      const finalHP = out.frame.bodies.find(b => b.id === target.id).modules.reduce((n, m) => n + m.hp, 0);
      return { shots, events, initialHP, finalHP, frame: out.frame };
    } finally { run.close(); }
  };
  const standard = await execute("standard"), eliminate = await execute("eliminate");
  assert.equal(standard.shots.length, 0); assert.equal(standard.finalHP, standard.initialHP);
  assert.ok(eliminate.shots.length >= 2, JSON.stringify(eliminate.events.filter(e => e.type.startsWith("fire"))));
  assert.ok(eliminate.shots.every(e => e.hitProbability > 0 && e.hitProbability < .12 && e.contactId === eliminate.shots[0].contactId));
  assert.equal(eliminate.shots[0].aimSample, 0);
  assert.notDeepEqual(eliminate.shots[0].aimOffset, eliminate.shots[1].aimOffset);
  assert.ok(eliminate.events.some(e => ["hit", "beam-tail"].includes(e.type) && e.bodyId === "b-1"));
  assert.ok(eliminate.finalHP < eliminate.initialHP, "finite swept pulses actually ablate paid hardware");
  assert.ok(eliminate.shots.every((e, i, shots) => e.energy === cfg.laserPower * cfg.pulseDuration &&
    (!i || e.time - shots[i - 1].time >= cfg.laserCadence - 1e-8)));
  const laser = eliminate.frame.bodies.find(b => b.id === "a-1").modules.find(m => m.type === "laser");
  assert.equal(laser.launchedShotIndex, eliminate.shots.length);
});
test("fresh low-probability elimination differs from standard and preserves pulse energy and cadence", async () => {
  const cfg = await fixture(), results = [];
  for (const policy of ["standard", "eliminate"]) {
    const { run, out, contactId } = await acquired(cfg, .5);
    try {
      const bodies = topology(out.frame), source = bodies.find(b => b.id === "a-1"), laser = source.modules.find(m => m.type === "laser");
      laser.mission = { ...source.orders.laser, mode: "track", targetId: contactId, enabled: true, firePolicy: policy };
      source.orders.laser = clone(laser.mission);
      const result = await run.advance({}, 2, bodies), shots = result.events.filter(e => e.type === "fire" && e.actorId === source.id);
      const after = result.frame.bodies.find(b => b.id === source.id).modules.find(m => m.id === laser.id);
      assert.ok(shots.every(e => e.energy === cfg.laserPower * cfg.pulseDuration));
      assert.equal(after.laserCharge, undefined);
      assert.ok(shots.every((e, i) => !i || e.time - shots[i - 1].time >= cfg.laserCadence - 1e-8));
      results.push(shots);
    } finally { run.close(); }
  }
  assert.equal(results[0].length, 0); assert.ok(results[1].length > 0);
  assert.ok(results[1].every(e => e.trackAge < 8 && e.hitProbability > 0 && e.hitProbability < .12));
});
test("positive beam doses below representable module damage do not report hull damage", async () => {
  const cfg = await fixture();
  cfg.c = 299792.458;
  cfg.beamDivergence = .0003;
  const { run, out, contactId } = await acquired(cfg, .5);
  try {
    const bodies = topology(out.frame), source = bodies.find(b => b.id === "a-1");
    const initial = bodies.map(b => b.modules.map(m => m.hp));
    source.orders.laser = { ...source.orders.laser, enabled: true, mode: "track",
      targetId: contactId, firePolicy: "eliminate" };
    source.modules.find(m => m.type === "laser").mission = clone(source.orders.laser);
    const track = out.frame.contacts.find(c => c.id === contactId);
    const aim = C.laserEvidenceSolution(track, source, Math.ceil(out.frame.time + 1e-8), cfg, source.orders.laser, 0);
    const target = bodies.find(b => b.id === "b-1"), heading = aim.intercept.heading;
    Object.assign(target, { x: source.x + 100 * Math.cos(heading) - 4 * Math.sin(heading),
      y: source.y + 100 * Math.sin(heading) + 4 * Math.cos(heading), vx: 0, vy: 0 });
    const result = await run.advance({}, 1, bodies);
    assert.ok(result.events.some(e => e.type === "fire"), JSON.stringify(result.events));
    assert.ok(result.events.some(e => ["hit", "beam-tail"].includes(e.type)),
      JSON.stringify({ target: { x: target.x, y: target.y }, aim, shots: result.events.filter(e => e.type === "fire") }));
    assert.deepEqual(result.frame.bodies.map(b => b.modules.map(m => m.hp)), initial);
    assert.equal(result.events.some(e => e.type === "damage"), false);
  } finally { run.close(); }
});
test("actual elimination pulse history is pause-invariant and module history survives split/merge", async () => {
  const cfg = await fixture();
  const history = async (chunks, regroup) => {
    const { run, out: initial, contactId } = await acquired(cfg);
    try {
      let bodies = topology(initial.frame), source = bodies.find(b => b.id === "a-1");
      const laser = source.modules.find(m => m.type === "laser");
      source.orders.laser = { ...source.orders.laser, mode: "track", targetId: contactId, enabled: true, firePolicy: "eliminate" };
      laser.mission = clone(source.orders.laser);
      let out = await run.advance({}, 1, bodies), shots = out.events.filter(e => e.type === "fire" && e.actorId === "a-1");
      assert.ok(shots.length);
      if (regroup) {
        bodies = topology(out.frame); source = bodies.find(b => b.id === "a-1");
        const module = source.modules.find(m => m.id === laser.id);
        const child = { ...clone(source), id: "a-detached", modules: [module] };
        source.modules = source.modules.filter(m => m.id !== module.id);
        for (const body of [source, child]) {
          body.hullMass = S.Physical.structureMass(body.modules); body.radius = S.Physical.radius(body.modules); body.signature = S.Physical.signature(body.modules);
        }
        bodies.push(child); out = await run.advance({}, .5, bodies);
        shots.push(...out.events.filter(e => e.type === "fire" && e.actorId === child.id));
        bodies = topology(out.frame); source = bodies.find(b => b.id === "a-1");
        const detached = bodies.find(b => b.id === child.id);
        source.modules.push(...detached.modules);
        assert.equal(source.modules.find(m => m.id === laser.id).launchedShotIndex, shots.length,
          "the withheld coincident-friendly attempt did not reset or advance paid-module history");
        source.hullMass = S.Physical.structureMass(source.modules); source.radius = S.Physical.radius(source.modules); source.signature = S.Physical.signature(source.modules);
        out = await run.advance({}, .5, bodies.filter(b => b.id !== child.id));
        shots.push(...out.events.filter(e => e.type === "fire" && e.actorId === source.id));
      }
      for (const seconds of chunks) {
        out = await run.advance({}, seconds);
        shots.push(...out.events.filter(e => e.type === "fire" && e.emitterLaserModuleIds?.includes(laser.id)));
      }
      return { shots: shots.map(({ time, shotIndex, aimSample, aimOffset, energy, predictedX, predictedY }) =>
        ({ time, shotIndex, aimSample, aimOffset, energy, predictedX, predictedY })),
      module: out.frame.bodies.find(b => b.id === "a-1").modules.find(m => m.id === laser.id) };
    } finally { run.close(); }
  };
  const whole = await history([4], false), paused = await history(Array(80).fill(.05), false);
  assert.deepEqual(paused, whole);
  assert.deepEqual(await history([4], false), whole, "exact archival inputs reproduce the same pulse and physical state");
  const regrouped = await history([3], true);
  assert.ok(regrouped.shots.length >= 2, "authenticated merge retires the removed own-hull navigation alias");
  assert.deepEqual(regrouped.shots.map(s => s.shotIndex), regrouped.shots.map((_, i) => i));
  assert.equal(regrouped.module.launchedShotIndex, regrouped.shots.length);
  assert.equal(regrouped.module.actuationGroup, whole.module.actuationGroup);
  assert.deepEqual(regrouped.module.mission, whole.module.mission);
  assert.equal(regrouped.module.nextFire, regrouped.shots.at(-1).time + cfg.laserCadence);
});
test("all bounded aim candidates blocked by own shield withhold without advancing or spending", async () => {
  const cfg = await fixture({ shield: true });
    const { run, out, contactId } = await acquired(cfg);
    try {
      const bodies = topology(out.frame), source = bodies.find(b => b.id === "a-1");
      const track = out.frame.contacts.find(c => c.id === contactId), laser = source.modules.find(m => m.type === "laser");
      laser.mission = { ...source.orders.laser, mode: "track", targetId: contactId, enabled: true, firePolicy: "eliminate", width: .05 };
      source.orders.laser = clone(laser.mission);
      laser.launchedShotIndex = 1; laser.laserAimCursor = 1;
      {
        const shield = source.modules.find(m => m.type === "shield");
        shield.shieldCharge = cfg.shieldCapacity;
        shield.mission = { ...source.orders.shield, enabled: true, mode: "fixed", heading: 0, width: 2 * Math.PI };
      }
      const index = laser.launchedShotIndex || 0;
      const result = await run.advance({}, 2, bodies);
      assert.ok(!result.events.some(e => e.type === "fire" && e.actorId === source.id));
      assert.ok(result.events.some(e => e.type === "fire-withheld" && e.reason === "own-active-shield"));
      const after = result.frame.bodies.find(b => b.id === source.id).modules.find(m => m.id === laser.id);
      assert.equal(after.launchedShotIndex || 0, index); assert.equal(after.laserCharge, undefined);
      assert.equal(after.laserAimCursor, laser.laserAimCursor);
      assert.equal(C.laserEvidenceSolution(track, source, out.frame.time, cfg, laser.mission, index, laser.actuationGroup).eligible, true);
    } finally { run.close(); }
});
test("an out-of-pointing first sample falls through bounded candidates to an actual legal pulse", async () => {
  const cfg = await fixture(), histories = [];
  for (const chunks of [[1], Array(20).fill(.05)]) {
    const { run, out, contactId } = await acquired(cfg);
    try {
      const bodies = topology(out.frame), source = bodies.find(b => b.id === "a-1"), laser = source.modules.find(m => m.type === "laser");
      const track = out.frame.contacts.find(c => c.id === contactId);
      laser.mission = { ...source.orders.laser, mode: "track", targetId: contactId, firePolicy: "eliminate", enabled: true, width: .05 };
      source.orders.laser = clone(laser.mission); laser.launchedShotIndex = 1;
      const q = C.propagateTrack(track, out.frame.time, cfg.mu, cfg.assumedAcceleration, cfg.trackerMode);
      const heading = Math.atan2(q.y - source.y, q.x - source.x);
      let cursor = 0;
      for (; cursor < 32; cursor++) {
        const first = C.laserEvidenceSolution(track, source, out.frame.time, cfg, laser.mission, 1, laser.actuationGroup, cursor, false);
        if (first.eligible && Math.abs(C.wrapAngle(first.intercept.heading - heading)) > laser.mission.width / 2) break;
      }
      assert.ok(cursor < 32); laser.laserAimCursor = cursor;
      const events = []; let result;
      for (const [i, seconds] of chunks.entries()) {
        result = await run.advance({}, seconds, i === 0 ? bodies : undefined); events.push(...result.events);
      }
      const shots = events.filter(e => e.type === "fire" && e.actorId === source.id);
      assert.equal(shots.length, 1); assert.ok(shots[0].aimAttempts > 1 && shots[0].aimAttempts <= 5);
      assert.equal(shots[0].energy, cfg.laserPower * cfg.pulseDuration);
      const after = result.frame.bodies.find(b => b.id === source.id).modules.find(m => m.id === laser.id);
      assert.equal(after.launchedShotIndex, 2); assert.equal(after.laserAimCursor, shots[0].aimSequenceIndex + 1);
      assert.ok(after.laserAimCursor > cursor);
      histories.push({ shots, after });
    } finally { run.close(); }
  }
  assert.deepEqual(histories[1], histories[0], "rejected attempts and committed cursor are pause-invariant");
});
test("authenticated coincident friend blocks even eliminate cloud fire, without debit or sequence advancement", async () => {
  const cfg = await fixture({ friend: true }), { run, out, contactId } = await acquired(cfg);
  try {
    const bodies = topology(out.frame), source = bodies.find(b => b.id === "a-1"), laser = source.modules.find(m => m.type === "laser");
    laser.mission = { ...source.orders.laser, enabled: true, mode: "track", targetId: contactId, firePolicy: "eliminate" };
    delete laser.fireWithheldReason;
    source.orders.laser = clone(laser.mission);
    const result = await run.advance({}, 3, bodies);
    assert.ok(!result.events.some(e => e.type === "fire" && e.actorId === source.id));
    assert.ok(result.events.some(e => e.type === "fire-withheld" && e.reason === "target-occluded" &&
      e.solution.blocker.kind === "friendly-navigation" && e.solution.blocker.id === "a-friend" ||
      e.type === "fire-inhibited" && e.obstructions.some(o => o.friendlyId === "a-friend")),
    JSON.stringify(result.events.filter(e => e.type.startsWith("fire"))));
    const after = result.frame.bodies.find(b => b.id === source.id).modules.find(m => m.id === laser.id);
    assert.equal(after.launchedShotIndex || 0, 0); assert.equal(after.laserCharge, undefined);
  } finally { run.close(); }
});
test("paused native saves resume elimination pulses, private audit evidence and module sequence exactly", async () => {
  const fixtureWorld = await fixture({ world: true });
  fixtureWorld.world.engagement.config = fixtureWorld.config;
  const w = clone(fixtureWorld.world);
  let track;
  for (let i = 0; i < 40 && !track; i++) {
    await B.advance(w, S, .5);
    track = w.intel.a.contacts.find(c => c.ownerId === "a-1" && c.kind === "track" && c.observations >= 3 &&
      c.observations >= 3);
  }
  assert.ok(track);
  S.applyCommands(w, "a", { groups: [{ shipIds: ["a-1"], systems: { laser: {
    mode: "track", targetId: track.id, firePolicy: "eliminate", enabled: true } } }] }, { assess: false });
  await B.advance(w, S, 2);
  assert.ok(w.events.some(e => e.type === "combat-fire" && e.firePolicy === "eliminate" && e.predictedSigma > 0 && e.evidenceEpoch >= 0));
  const archived = await restoreBoundary(w);
  await B.advance(w, S, 2); await B.advance(archived, S, 2);
  assert.deepEqual(archived, w);
  assert.deepEqual(archived.tacticalFrame, w.tacticalFrame);
});
test("Gaussian cloud is covariance-oriented, stable at low probability and keyed by actuation identity, not decision time", () => {
  const track = { id: "local", kind: "track", x: 100, y: 0, vx: 0, vy: 0, epoch: 0, deliveredAt: 0,
    observations: 3, positionSigma: 100, velocitySigma: 0, covariance: [[10000, 900, 0, 0], [900, 100, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] };
  const source = { id: "ship", x: 0, y: 0 }, rules = { ...C.DEFAULTS, mu: 0, assumedAcceleration: 0, trackerMode: "cv" };
  const mission = { mode: "track", targetId: track.id, firePolicy: "eliminate" };
  const shots = Array.from({ length: 9 }, (_, i) => C.laserEvidenceSolution(track, source, 10, rules, mission, i, "physical-a"));
  assert.ok(shots.every(s => s.eligible && s.hitProbability > 0));
  assert.deepEqual(shots[0].aimOffset, { x: 0, y: 0 });
  assert.deepEqual(C.laserEvidenceSolution(track, source, 10.5, rules, mission, 1, "physical-a").aimOffset, shots[1].aimOffset);
  assert.notDeepEqual(C.laserEvidenceSolution(track, source, 10, rules, mission, 1, "physical-b").aimOffset, shots[1].aimOffset);
  assert.notEqual(shots[0].hitProbability, shots[1].hitProbability);
  const continuation = Array.from({ length: 256 }, (_, i) =>
    C.laserEvidenceSolution(track, source, 10, rules, mission, i, "physical-a"));
  assert.notDeepEqual(continuation[1].aimOffset, continuation[10].aimOffset, "cycles do not endlessly reuse the same ring points");
  const radii = continuation.filter(s => s.aimSample).map(s => s.aimNormalizedRadius);
  assert.ok(Math.min(...radii) < .25 && Math.max(...radii) > 2.4);
  assert.ok(radii.every(r => r > 0 && r <= 2.5));
  assert.ok(continuation.filter((_, i) => i % 9 === 0).every(s => s.aimNormalizedRadius === 0));
  const tiny = C.laserEvidenceSolution({ ...track, covariance: undefined, positionSigma: 1e100 }, source, 10, rules, mission, 0, "physical-a");
  assert.ok(tiny.hitProbability > 0 && Number.isFinite(tiny.hitProbability));
  for (const patch of [{ kind: "cargo" }, { x: NaN }, { velocitySigma: Infinity },
    { covariance: [[1, 5, 0, 0], [5, 1, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] }])
    assert.equal(C.laserEvidenceSolution({ ...track, ...patch }, source, 10, rules, mission).eligible, false);
});
test("independent physically bounded unseen evasion has broader finite-pulse coverage within bounded low-discrepancy fire", async () => {
  const cfg = await fixture(); cfg.bearingNoise = .05; cfg.assumedAcceleration = C.DEFAULTS.assumedAcceleration;
  const { run, out, contactId } = await acquired(cfg, 12, true);
  try {
    const bodies = topology(out.frame), source = bodies.find(b => b.id === "a-1"), target = bodies.find(b => b.id === "b-1");
    const laser = source.modules.find(m => m.type === "laser");
    // A fixed 12-second, 0.15-force lateral burn (0.15 km/s² on this unit-mass drive-only hull) uses about a
    // quarter of its paid drive's thrust, without reading any selected ray or covariance sample.
    assert.equal(target.modules.length, 1); assert.ok(.15 <= C.FAIR_MODULE_PHYSICS.drive.maxForce / 2);
    assert.ok(target.y > 110); assert.ok(Math.abs(target.vy - 1.8) < 1e-7);
    laser.mission = { ...source.orders.laser, enabled: true, mode: "track", targetId: contactId, firePolicy: "eliminate" };
    source.orders.laser = clone(laser.mission);
    const result = await run.advance({}, 64, bodies), shots = result.events.filter(e => e.type === "fire" && e.actorId === source.id);
    assert.ok(shots.length > 16 && shots.length <= 64);
    const misses = shots.map(shot => {
      const dt = shot.time - out.frame.time, dx = target.x + target.vx * dt - shot.originX, dy = target.y + target.vy * dt - shot.originY;
      const heading = Math.atan2(shot.predictedY - shot.originY, shot.predictedX - shot.originX);
      const vx = cfg.c * Math.cos(heading) - target.vx, vy = cfg.c * Math.sin(heading) - target.vy;
      const at = Math.max(0, Math.min(2000 / cfg.c, (dx * vx + dy * vy) / (vx * vx + vy * vy)));
      return { radius: shot.aimNormalizedRadius, miss: Math.hypot(dx - vx * at, dy - vy * at),
        signed: dx * vy - dy * vx };
    });
    const spread = misses.filter(m => m.radius > 0), center = misses.filter(m => m.radius === 0);
    assert.ok(Math.min(...spread.map(m => m.miss)) < Math.min(...center.map(m => m.miss)),
      "launched finite swept paths approach the independently evading vessel more closely than repeated center rays");
    assert.ok(spread.some(m => m.signed > 0) && spread.some(m => m.signed < 0), "spread paths sample both sides of this independent evasion");
    assert.ok(new Set(spread.map(m => m.radius)).size > 16, "sustained fire explores multiple radii, not a repeating ring");
    assert.equal(laser.laserAimCursor, undefined, "evaluating coverage did not mutate prelaunch hardware");
  } finally { run.close(); }
});
test("eliminate validation rejects nonsense and own cargo; incomplete known evidence remains standing intent", () => {
  const w = S.create(1573, 12, { rulesVersion: 21 }); for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "laser")), track = { id: "local", ownerId: ship.id, kind: "track", layer: ship.layer, x: ship.x + 100,
    y: ship.y, vx: 0, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: 100, velocitySigma: 1, observations: 3 };
  replaceDeliveredContacts(w, "a", [track]);
  const cmd = policy => ({ groups: [{ shipIds: [ship.id], systems: { laser: { mode: "track", targetId: "local", firePolicy: policy } } }] });
  S.validateCommands(w, "a", cmd("eliminate"));
  for (const [policy, patch] of [["unknown", {}], ["eliminate", { kind: "cargo" }]]) {
    Object.assign(track, patch);
    replaceDeliveredContacts(w, "a", [track]);
    const before = clone(w);
    assert.throws(() => S.applyCommands(w, "a", cmd(policy)));
    assert.deepEqual(clone(w), before);
    Object.assign(track, { kind: "track", x: ship.x + 100 });
  }
  for (const patch of [{ observations: 1 }, { x: NaN }]) {
    Object.assign(track, patch);
    replaceDeliveredContacts(w, "a", [track]);
    assert.equal(S.validateCommands(w, "a", cmd("eliminate")).targetSources[0].warning, "STANDING_TARGET_PENDING");
    Object.assign(track, { x: ship.x + 100 });
  }
  replaceDeliveredContacts(w, "a", [track]);
  const moduleId = ship.inventory.find(m => m.type === "laser").id;
  const individual = { groups: [{ shipIds: [ship.id], moduleMissions: { [moduleId]: { mode: "track", targetId: "local", firePolicy: "eliminate" } } }] };
  S.applyCommands(w, "a", individual, { assess: false });
  assert.equal(ship.inventory.find(m => m.id === moduleId).mission.firePolicy, "eliminate");
  assert.equal(ship.systems.laser.firePolicy, "standard");
  track.kind = "cargo";
  replaceDeliveredContacts(w, "a", [track]);
  assert.throws(() => S.validateCommands(w, "a", individual));
  const info = I.engagement(ship, track, 10, S);
  assert.ok(info.withheldReasons.includes("ranged-track-required"));
});
test("laser priority lists validate known fleet intent, warn on unusable evidence, and can be cleared", () => {
  const w = S.create(1573, 12, { rulesVersion: 21 }); for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "laser"));
  const contact = id => ({ id, ownerId: ship.id, kind: "track", layer: ship.layer, x: ship.x + 100,
    y: ship.y, vx: 0, vy: 0, epoch: 0, deliveredAt: 0,
    positionSigma: 1, velocitySigma: .1, observations: 3 });
  replaceDeliveredContacts(w, "a", [contact("a"), contact("b"), contact("c")]);
  const patch = { mode: "track", targetId: "a", targetIds: ["a", "b", "c"], firePolicy: "eliminate" };
  const command = laser => continueUnchanged(S.observe(w, "a"), { groups: [{ shipIds: [ship.id], systems: { laser } }] });
  assert.equal(S.validateSubmission(w, "a", command(patch)).valid, true);
  S.applyCommands(w, "a", command(patch), { assess: false });
  assert.deepEqual(ship.systems.laser.targetIds, patch.targetIds);
  for (const targetIds of [["a", "hidden"], ["b", "a"], ["a", "a"]])
    assert.throws(() => S.validateCommands(w, "a", command({ ...patch, targetIds }), { assess: false }));
  for (const mode of ["auto", "fixed"])
    assert.throws(() => S.validateCommands(w, "a", command({ ...patch, mode, firePolicy: "standard" }), { assess: false }));
  w.intel.a.contacts[1].observations = 1;
  replaceDeliveredContacts(w, "a", w.intel.a.contacts);
  assert.ok(S.validateCommands(w, "a", command(patch), { assess: false }).targetSources
    .some(source => source.targetId === "b" && source.warning === "STANDING_TARGET_PENDING"));
  const moduleId = ship.inventory.find(m => m.type === "laser").id;
  assert.ok(S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id],
    moduleMissions: { [moduleId]: patch } }] }, { assess: false }).targetSources
    .some(source => source.targetId === "b" && source.warning === "STANDING_TARGET_PENDING"));
  S.applyCommands(w, "a", command({ targetId: "c" }), { assess: false });
  assert.equal(ship.systems.laser.targetIds, null, "ordinary single-target controls replace an inherited list");
  assert.equal(ship.inventory.find(m => m.id === moduleId).mission.targetIds, null);
  w.intel.a.contacts[1].observations = 3;
  replaceDeliveredContacts(w, "a", w.intel.a.contacts);
  S.applyCommands(w, "a", command(patch), { assess: false });
  S.applyCommands(w, "a", command({ mode: "auto", firePolicy: "standard", targetId: null }), { assess: false });
  assert.equal(ship.systems.laser.targetIds, null);
  S.applyCommands(w, "a", command({ ...patch, targetIds: null }), { assess: false });
  assert.equal(ship.systems.laser.targetIds, null, "explicit null also clears the list");
});
test("laser priority aliases resolve and merge per receiver without hiding invalid lists", () => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "laser"));
  replaceDeliveredContacts(w, "a", ["a", "b", "c"].map((id, i) => ({ id, ownerId: ship.id, kind: "track",
    layer: ship.layer, x: ship.x + 100 + i * 100, y: ship.y, vx: 0, vy: 0,
    epoch: 0, deliveredAt: 0, positionSigma: 1, velocitySigma: .1, observations: 3 })));
  for (const [from, to] of [["old-a", "a"], ["old-b", "b"], ["older-a", "old-a"]])
    Fleet.setAlias(Fleet.ensure(ship), from, to);
  const command = laser => continueUnchanged(S.observe(w, "a"), { groups: [{ shipIds: [ship.id], systems: { laser } }] });
  const patch = { mode: "track", targetId: "old-a", targetIds: ["old-a", "old-b", "c"], firePolicy: "eliminate" };
  const validation = S.validateSubmission(w, "a", command(patch));
  assert.ok(validation.contactResolutions.some(q => q.path.endsWith("targetIds[1]") && q.to === "b"));
  S.applyCommands(w, "a", command(patch), { assess: false });
  assert.equal(ship.systems.laser.targetId, "a");
  assert.deepEqual(ship.systems.laser.targetIds, ["a", "b", "c"]);
  const merged = S.validateCommands(w, "a", command({ ...patch, targetIds: ["old-a", "older-a", "c"] }), { assess: false });
  assert.deepEqual(merged.contactResolutions.find(q => q.code === "TARGET_PRIORITY_MERGED").to, ["a", "c"],
    "distinct commander IDs naming one receiver-local track keep its first priority");
  for (const targetIds of [["old-a", "old-a"], ["old-b", "a"]]) {
    const before = clone(w);
    assert.throws(() => S.applyCommands(w, "a", command({ ...patch, targetIds }), { assess: false }));
    assert.deepEqual(clone(w), before, "invalid resolved lists install nothing");
  }
  const moduleId = ship.inventory.find(m => m.type === "laser").id;
  const moduleCommand = laser => continueUnchanged(S.observe(w, "a"), { groups: [{ shipIds: [ship.id], moduleMissions: { [moduleId]: laser } }] });
  assert.equal(S.validateSubmission(w, "a", moduleCommand(patch)).valid, true);
  S.applyCommands(w, "a", moduleCommand(patch), { assess: false });
  assert.deepEqual(ship.inventory.find(m => m.id === moduleId).mission.targetIds, ["a", "b", "c"]);
  assert.throws(() => S.validateCommands(w, "a", moduleCommand({ ...patch, targetIds: ["c", "a"] }), { assess: false }),
    error => /starts with "c" but targetId is "a"/.test(error.issues[0].message));
  S.applyCommands(w, "a", moduleCommand({ targetId: "old-b" }), { assess: false });
  assert.equal(ship.inventory.find(m => m.id === moduleId).mission.targetIds, null);
});
test("cue cards explain a reflex sensor cue beside a bearing-only laser pin and expiry survives native restore", async () => {
  const P = require("../play-state.js");
  const { world: w } = await fixture({ world: true });
  let restored;
  try {
    const ship = w.ships[0], sensor = ship.inventory.find(m => m.type === "sensor");
    const track = { id: "ranged-cue", kind: "track", ownerId: ship.id, layer: ship.layer,
      x: ship.x + 200, y: ship.y, vx: 0, vy: 0, positionSigma: .1, velocitySigma: .01,
      epoch: -1, measurementEpoch: -1, deliveredAt: 0, observations: 4, origin: { observerId: ship.id },
      channel: "targeter", sensorModuleIds: [sensor.id] };
    const bearing = { id: "bearing-cue", kind: "bearing", ownerId: ship.id, layer: ship.layer, bearing: Math.PI / 2,
      bearingSigma: .01, epoch: 0, measurementEpoch: 0, deliveredAt: 0, origin: { observerId: "a-spotter" } };
    replaceDeliveredContacts(w, "a", [track, bearing]);
    const pin = { mode: "track", targetId: bearing.id, pinExpiresAt: 1 };
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id],
      systems: { sensor: { ...pin, width: .5 }, laser: { ...pin, width: .2, enabled: true } } }] }, { assess: false });
    const before = S.systemPointing(ship, ship.systems.sensor, .99);
    assert.equal(before.target.id, bearing.id);
    assert.equal(before.width, .5);
    const after = S.systemPointing(ship, ship.systems.sensor, 1);
    assert.equal(after.target.id, track.id);
    assert.equal(after.width, 2 * Math.PI, "The automatic cue must not inherit the expired sensor cone.");
    assert.equal(S.systemPointing(ship, ship.systems.laser, 1).width, .2, "Laser fallback preserves its authored width.");
    const cue = () => ({ kind: "ship", id: ship.id, facet: "cues" });
    const card = current => P.inspect(P.commander(S.observe(current, "a")), cue()).data[0];
    S.applySystemPatch(w, ship, { systems: { sensor: { targetId: track.id, pinExpiresAt: 1, active: true } } },
      { missionOperation: { add: { ownerShipId: ship.id, ownerKind: "response", ownerId: "range",
        expiry: { at: 30 }, owner: { kind: "reflex", id: "range", at: w.time } } } });
    const [range] = card(w).sensor, [laser] = card(w).laser;
    assert.equal(range.standing.targetId, bearing.id);
    assert.deepEqual(range.effective, { mode: "track", targetId: track.id, width: .5, active: true, pinExpiresAt: 1 });
    assert.equal(range.effectiveWriter, "reflex:range");
    assert.equal(range.originObserverId, ship.id);
    assert.equal(range.measurementAgeSeconds, 1);
    assert.equal(range.lastOwnEchoAgeSeconds, 1);
    assert.equal(range.rangeQualified, "ranged");
    assert.equal(laser.effectiveWriter, "commander");
    assert.equal(laser.rangeQualified, "bearing-only");
    assert.equal(laser.measurementAgeSeconds, 0);
    assert.equal(laser.mismatch, true);

    await B.advance(w, S, .5);
    assert.ok(!w.events.some(e => e.type === "combat-fire" && e.shipId === ship.id));
    restored = await restoreBoundary(w);
    assert.equal(restored.ships[0].systems.laser.pinExpiresAt, 1);
    assert.equal(restored.ships[0].systems.sensor.pinExpiresAt, 1);
    const flight = clone(restored.ships[0].flight);
    await B.advance(restored, S, 2);
    const expired = card(restored);
    assert.equal(expired.laser[0].standing.targetId, bearing.id);
    assert.equal(expired.laser[0].effective.mode, "auto");
    assert.equal(expired.laser[0].effective.enabled, true);
    assert.equal(expired.laser[0].autoFallbackActive, true);
    assert.equal(expired.laser[0].mismatch, false);
    assert.equal(expired.sensor[0].effective.mode, "auto");
    assert.equal(expired.sensor[0].effective.active, true);
    assert.equal(expired.sensor[0].autoFallbackActive, true);
    assert.deepEqual(restored.ships[0].flight, flight);
    assert.ok(restored.events.some(e => e.type === "combat-fire" && e.shipId === ship.id && e.at >= 1),
      JSON.stringify(restored.events.filter(e => e.type.includes("fire") && e.shipId === ship.id)));
  } finally {
    B.discard(w);
    if (restored) B.discard(restored);
  }
});
test("planner distinguishes geometric windows, hypothetical cadence and shared conditional policy eligibility; no-found reports computed bounds", () => {
  const w = S.create(1573, 12, { rulesVersion: 21 }); for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.id === "a-6");
  Object.assign(ship, { x: 0, y: 0, vx: 240, vy: 0 });
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: { shield: { enabled: false } } }] }, { assess: false });
  const target = { id: "estimate", kind: "track", ownerId: ship.id, layer: 2, x: 100000, y: 1000, vx: 10, vy: 0,
    epoch: 0, deliveredAt: 0, observations: 4, positionSigma: 100, velocitySigma: .1, sourceKey: "hidden-source" };
  replaceDeliveredContacts(w, "a", [target]);
  const flight = { mode: "intercept", contactId: target.id, profile: "least-time", range: 2000, horizon: 3600 };
  const standard = I.solve(ship, target, flight, 0, w.bodies, S);
  assert.equal(standard.status, "found"); assert.ok(standard.windowDuration > 0);
  assert.ok(standard.engagement.atEntry.withheldReasons.includes("stale-track"));
  assert.ok(standard.engagement.atEntry.modules[0].predictedSigma > target.positionSigma);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: { laser: {
    mode: "track", targetId: target.id, firePolicy: "eliminate" } } }] }, { assess: false });
  const eliminate = I.solve(ship, target, flight, 0, w.bodies, S);
  assert.equal(eliminate.status, "found");
  const info = eliminate.engagement.atEntry.modules[0];
  assert.equal(info.firePolicy, "eliminate"); assert.ok(info.eligible, JSON.stringify(info.withheldReasons)); assert.ok(info.expectedDose > 0);
  assert.match(eliminate.engagement.opportunityMeaning, /not legal shots/);
  assert.ok(!eliminate.engagement.atEntry.unchecked.includes("friendly swept beam safety (navigation unavailable)"));
  assert.equal(info.visibility.status, "clear");
  const notFound = I.solve(ship, target, { ...flight, horizon: 1 }, 0, w.bodies, S);
  assert.equal(notFound.status, "not-found");
  assert.equal(notFound.diagnostics.relativeSpeed, 230);
  assert.equal(notFound.diagnostics.availableAcceleration, S.acceleration(ship));
  assert.ok(notFound.searchedSteps <= notFound.stepBudget);
  assert.match(notFound.diagnostics.searchFamily, /no optimal best-miss computed/);
  assert.ok(!JSON.stringify(eliminate).includes("hidden-source"));
  ship.interceptPlan = eliminate; w.time = 10;
  const observation = S.observe(w, "a").own.find(s => s.id === ship.id);
  assert.equal(observation.interceptPlan.engagement.current.trackAge, 10);
});
test("current configs, strategic/tactical state and own tool resources have no laser reserve", async () => {
  const P = require("../play-state.js");
  for (const key of ["laserCapacity", "laserRecharge"]) {
    assert.equal(Object.hasOwn(C.DEFAULTS, key), false);
    assert.equal(C.PARAMETER_SCHEMA.some(row => row.key === key), false);
    assert.throws(() => C.createScenario("missile-defense", { [key]: 0 }), /no longer supported/);
    const config = await fixture();
    config[key] = 200;
    assert.throws(() => C.validateConfig(config), /no longer supported/);
  }
  for (const location of ["laserBank", "initialLaserBank", "laserCharge"]) {
    const config = await fixture(), body = config.bodies[0];
    if (location === "laserCharge") body.modules.find(m => m.type === "laser")[location] = 0;
    else body[location] = 0;
    assert.throws(() => C.validateConfig(config), /Laser reserve state is no longer supported/);
  }
  const { world: w } = await fixture({ world: true, shield: true });
  const absent = value => assert.doesNotMatch(JSON.stringify(value),
    /"(?:laserBank|laserCharge|laserCapacity|laserRecharge|initialLaserBank)"\s*:/);
  absent(w);
  const own = S.observe(w, "a"), ship = own.own[0];
  absent(own);
  const margins = P.resources(P.commander(own), ship);
  assert.equal(margins.modules.find(m => m.type === "laser").charge, undefined);
  assert.ok(margins.modules.find(m => m.type === "shield").charge);
  assert.ok(margins.cargo);
  await B.advance(w, S, 1);
  absent(w);
  const cloneWorld = await restoreBoundary(w);
  await B.advance(w, S, 1); await B.advance(cloneWorld, S, 1);
  assert.deepEqual(clone(cloneWorld), clone(w), "current serialized handoff reconstructs without invented charge");
});
test("sustained cadence needs no laser reserve and paused frames expose no future launches or emissions", async () => {
  const cfg = await fixture(), { run, out, contactId } = await acquired(cfg, .5);
  try {
    const bodies = topology(out.frame), source = bodies.find(b => b.id === "a-1");
    const target = bodies.find(b => b.id === "b-1");
    target.modules.forEach(m => { m.hp = m.maxHp = 1e6; });
    source.orders.laser = { ...source.orders.laser, mode: "track", targetId: contactId, enabled: true, firePolicy: "eliminate" };
    source.modules.find(m => m.type === "laser").mission = clone(source.orders.laser);
    const shots = [];
    let before = out.frame.time, after;
    for (let i = 0; i < 9; i++) {
      after = await run.advance({}, 20, i ? undefined : bodies);
      const emitted = after.events.filter(e => e.type === "fire");
      assert.ok(emitted.every(e => e.time >= before && e.time <= after.frame.time));
      assert.ok(after.frame.emissionEvents.every(e => e.time <= after.frame.time));
      assert.ok(after.frame.bodies.every(b => !("laserBank" in b) && b.modules.every(m => !("laserCharge" in m))));
      shots.push(...emitted); before = after.frame.time;
    }
    assert.ok(shots.length >= 170, shots.length);
    assert.ok(shots.reduce((n, e) => n + e.energy, 0) > 200, "emitted energy exceeds the removed initial reserve");
    assert.ok(shots.every((e, i) => e.energy === cfg.laserPower * cfg.pulseDuration &&
      (!i || Math.abs(e.time - shots[i - 1].time - cfg.laserCadence) < 1e-8)));
    const laser = after.frame.bodies.find(b => b.id === source.id).modules.find(m => m.type === "laser");
    assert.equal(laser.launchedShotIndex, shots.length);
  } finally { run.close(); }
});
test("merged independent arrays retain per-module cadence, emission identity and damage eligibility without banks", async () => {
  const cfg = await fixture({ lasers: 3 }), original = cfg.bodies.find(b => b.id === "a-1").modules.filter(m => m.type === "laser");
  original[1].actuationGroup = "other-original-hull";
  original[2].hp = 0;
  const damaged = cfg.bodies.find(b => b.id === "a-1");
  damaged.hullMass = S.Physical.structureMass(damaged.modules);
  damaged.radius = S.Physical.radius(damaged.modules);
  damaged.signature = S.Physical.signature(damaged.modules);
  const { run, out, contactId } = await acquired(cfg, .5);
  try {
    const bodies = topology(out.frame), source = bodies.find(b => b.id === "a-1");
    const guns = source.modules.filter(m => m.type === "laser");
    source.orders.laser = { ...source.orders.laser, mode: "track", targetId: contactId, enabled: true, firePolicy: "eliminate" };
    guns.forEach(m => { m.mission = clone(source.orders.laser); });
    guns[1].nextFire = out.frame.time + 1.25;
    const result = await run.advance({}, 8, bodies), shots = result.events.filter(e => e.type === "fire");
    for (const gun of guns.slice(0, 2)) {
      const launches = shots.filter(e => e.emitterLaserModuleIds.includes(gun.id));
      assert.ok(launches.length >= 5);
      assert.ok(launches.every((e, i) => e.emitterLaserModuleIds.length === 1 && e.energy === cfg.laserPower * cfg.pulseDuration &&
        (!i || e.time - launches[i - 1].time >= cfg.laserCadence - 1e-8)));
      assert.ok(launches[0].time >= Math.max(out.frame.time, gun.nextFire));
      const hardware = result.frame.bodies.find(b => b.id === source.id).modules.find(m => m.id === gun.id);
      assert.equal(hardware.actuationGroup, gun.actuationGroup);
      assert.equal(hardware.launchedShotIndex, launches.length);
    }
    assert.ok(!shots.some(e => e.emitterLaserModuleIds.includes(guns[2].id)));
    assert.ok(result.frame.emissionEvents.every(e => e.moduleIds.length === 1 && e.moduleIds[0] !== guns[2].id && e.strength === .15));
  } finally { run.close(); }
});
test("standard shots and trajectories reconstruct deterministically with destroyed hardware ablated, not retained inertia", async () => {
  const digest = result => {
    const physical = { frames: result.frames.map(f => ({ time: f.time, bodies: f.bodies.map(b => ({
      id: b.id, x: b.x, y: b.y, vx: b.vx, vy: b.vy, alive: b.alive, laserNextFire: b.laserNextFire,
      modules: b.modules.map(m => ({ id: m.id, type: m.type, hp: m.hp, nextFire: m.nextFire })),
    })) })), events: result.events.filter(e =>
      ["fire", "hit", "beam-tail", "damage", "kill", "shield", "miss", "surface-absorbed", "module-destroyed"].includes(e.type)),
    summary: Object.fromEntries(["shots", "energyJ", "damageEnergy", "kills", "beamEnergyCaptured", "beamEnergyEscaped", "beamEnergyDiscarded"]
      .map(k => [k, result.summary[k]])) };
    return require("node:crypto").createHash("sha256").update(JSON.stringify(physical)).digest("hex");
  };
  for (const id of ["missile-defense", "picket-warning", "orbital-jink"]) {
    const config = C.createScenario(id, { seed: 1573, duration: 45 }), result = C.runScenario(config);
    assert.equal(digest(result), digest(C.runScenario(clone(config))), id);
    assert.ok(result.events.some(e => e.type === "module-destroyed" && e.module === "drive"));
    // The former fixed digests included attached destroyed drive/warhead mass.
    // Ablation now changes cross-section, later pulse capture and ballistic paths.
    for (const frame of result.frames) for (const body of frame.bodies) {
      const initial = config.bodies.find(b => b.id === body.id);
      const fraction = body.modules.filter(m => m.hp > 0).length / body.modules.length;
      assert.equal(body.hullMass, initial.hullMass * fraction);
      assert.equal(body.radius, initial.radius * Math.sqrt(fraction));
      assert.equal(body.mass, body.hullMass + body.modules.reduce((n, m) => n + (m.hp > 0 ? m.mass : 0), 0));
    }
  }
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const p = S.observe(w, side).plan; p.ships = [p.ships[0]]; p.speed = 0;
    p.ships[0].modules = side === "a" ? { drive: 1, sensor: 1, laser: 2 } : { drive: 1 }; S.deploy(w, side, p);
  }
  for (const ship of w.ships) {
    Object.assign(ship, { x: ship.side === "a" ? 100 : 300, y: 100, vx: ship.side === "a" ? 0 : -2, vy: 0 });
    ship.systems.shield.enabled = false;
  }
  await B.enter(w, S, [["a-1", "b-1"]]);
  const cfg = clone(w.engagement.config);
  Object.assign(cfg, { duration: 12, c: 1000, bearingNoise: 0, delayNoise: 0, assumedAcceleration: 0, sensorCadence: .5 });
  const result = C.runScenario(cfg);
  assert.equal(digest(result), digest(C.runScenario(clone(cfg))), "paid coherent standard lasers; ablation reconstructs exactly");
  assert.ok(result.events.some(e => e.type === "module-destroyed"));
});
test("forecast reports a sub-cadence re-poll clock as readiness time, not a block; an abnormal clock still blocks", () => {
  const w = S.create(1573, 12, { rulesVersion: 21 }); for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "laser"));
  const track = { id: "near", ownerId: ship.id, kind: "track", layer: ship.layer, x: ship.x + 50, y: ship.y,
    vx: ship.vx, vy: ship.vy, epoch: 10, deliveredAt: 10, positionSigma: .01, velocitySigma: .001, observations: 3 };
  const lasers = ship.inventory.filter(m => m.type === "laser");
  const cadence = S.SENSOR.laserCadence;
  for (const m of lasers) { m.mission = { ...ship.systems.laser, enabled: true, mode: "track", targetId: "near", schedule: null }; m.nextFire = 10 + cadence * .75; }
  const ready = I.engagement(ship, track, 10, S);
  assert.ok(!ready.withheldReasons.includes("cadence"), JSON.stringify(ready.withheldReasons));
  assert.equal(ready.modules[0].cadence.blocking, false);
  assert.ok(Math.abs(ready.modules[0].cadence.readyInSeconds - cadence * .75) < 1e-9);
  for (const m of lasers) m.nextFire = 10 + cadence * 5;
  const stuck = I.engagement(ship, track, 10, S);
  assert.ok(stuck.withheldReasons.includes("cadence"));
  assert.equal(stuck.modules[0].cadence.blocking, true);
});
