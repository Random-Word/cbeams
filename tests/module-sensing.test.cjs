"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), Combat = require("../combat-model.js"), Physical = require("../module-physics.js");
test("independent native observations retain physical aperture membership without merging their clocks", async () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = [plan.ships[0]]; plan.speed = 0;
    plan.ships[0].modules = { sensor: 1, drive: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 0, x: 4000000 + i * 300, y: 0, vx: 0, vy: 0 });
    Object.assign(ship.systems.sensor, { mode: "fixed", width: Math.PI * 2, active: true });
  }
  const B = require("../system-battle.js"), probe = S.clone(w);
  await B.enter(probe, S, [probe.ships.map(ship => ship.id)]);
  const config = S.clone(probe.engagement.config); B.discard(probe);
  Object.assign(config, { signalScale: 2000000, hitThreshold: 0, delayNoise: 0 });
  const apertures = new Map(); let shared = 0;
  const run = Combat.createInteractiveRun(config, { retainContacts: true, deliveredContacts(body, contacts) {
    for (const contact of contacts) {
      const m = contact._measurement, ids = m?.sensorModuleIds;
      if (!ids) continue;
      const key = JSON.stringify(ids), prior = apertures.get(key);
      if (prior && prior.id !== m.observationId) {
        assert.deepEqual(ids, prior.ids); shared++;
      }
      apertures.set(key, { id: m.observationId, ids });
    }
    return contacts;
  } });
  try { await run.start(); await run.advance({}, 10); assert.ok(shared > 0); }
  finally { run.close(); }
});
function world(rulesVersion) {
  const w = S.create(1573, 12, { rulesVersion });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = [p.ships[0]]; p.speed = 0;
    p.ships[0].modules = side === "a" ? { drive: 10, capture: 1 } : { sensor: 1, drive: 1, capture: 1 };
    S.deploy(w, side, p);
  }
  for (const s of w.ships) {
    Object.assign(s, { x: 0, y: 0, vx: 0, vy: 0, flight: { mode: s.side === "a" ? "burn" : "coast", heading: 0, power: 1, duration: 1000, startedAt: 0 } });
    Object.assign(s.systems.sensor, { mode: "fixed", heading: Math.PI, width: Math.PI * 2, active: false });
  }
  w.history = {}; w.moduleHistory = {};
  return w;
}
test("G9: an in-aperture concealed coasting return can fall below threshold; narrowing an already capped beam adds no reach", () => {
  const w = S.create(70423, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = [plan.ships[0]]; plan.speed = 0;
    plan.ships[0].modules = side === "a" ? { drive: 3, sensor: 1, deceiver: 2 } : { sensor: 1, drive: 1 };
    S.deploy(w, side, plan);
  }
  const [target, receiver] = w.ships;
  for (const ship of w.ships) Object.assign(ship, { layer: 2, y: 0, vx: 0, vy: 0,
    flight: { mode: "coast", startedAt: 0 } });
  receiver.x = 0;
  Object.assign(target.systems.sensor, { mode: "fixed", active: false, width: 2 * Math.PI });
  Object.assign(target.systems.deceiver, { effect: "conceal", signalTargetId: target.id, mode: "fixed",
    heading: Math.PI, width: 1.2, concealBands: ["drive", "sensor", "deceiver"] });
  Object.assign(receiver.systems.sensor, { mode: "fixed", heading: 0, active: true, schedule: { period: 2, duty: 1, phase: 0 } });
  function read(range, width) {
    target.x = range; receiver.systems.sensor.width = width; w.history = {}; w.moduleHistory = {};
    for (const time of [0, 15, 30]) { w.time = time; S.remember(w); }
    w.pendingReports = []; S.sense(w);
    return w.pendingReports.filter(r => r.type === "contact" && r.side === "b").map(r => r.data);
  }
  const broad = read(3900, .5), narrow = read(3900, .15);
  assert.equal(broad.length, 1); assert.equal(narrow.length, 1);
  assert.equal(narrow[0].kind, "bearing", "a passive return is not an active ranging lock");
  assert.equal(narrow[0].measuredSNR, broad[0].measuredSNR);
  assert.ok(narrow[0].measuredSNR > .08 && narrow[0].measuredSNR < .09);
  assert.equal(narrow[0].measuredNoise, 1);
  assert.deepEqual(narrow[0].sensorModuleIds, receiver.inventory.filter(m => m.type === "sensor").map(m => m.id));
  assert.deepEqual(read(4779, .5), []); assert.deepEqual(read(4779, .15), []);
  assert.deepEqual(read(6745, .15), []);
});
function separate(w) {
  const source = w.ships[0], drives = source.inventory.filter(m => m.type === "drive").slice(1);
  const reconfigure = drives.map((m, i) => ({ kind: "separate", shipId: source.id, moduleIds: [m.id], childId: `a-group-${i}` }));
  S.applyCommands(w, "a", { reconfigure, groups: reconfigure.map(op => ({ shipIds: [op.childId],
    flight: { mode: "burn", heading: 0, power: 1, duration: 1000 } })) }, { assess: false });
}
function exposure(w, distance, spread = 0) {
  const receiver = w.ships.find(s => s.side === "b"); receiver.x = distance;
  const emitters = w.ships.filter(s => s.side === "a" && s.inventory.length);
  emitters.forEach((s, i) => s.y = spread ? -spread / 2 + i * spread / Math.max(1, emitters.length - 1) : 0);
  for (const time of [0, 15, 30]) { w.time = time; S.remember(w); }
  w.pendingReports = []; S.sense(w);
  return w.pendingReports.filter(r => r.type === "contact" && r.side === "b").map(r => r.data);
}
const { sensingFleet, sensingEngine } = require("./fixtures/strategic-sensing-perf.cjs");
test("multiple paid passive apertures share one light-cone solve per opposing hull and receiver", () => {
  const before = [], after = [];
  const baseline = sensingEngine({ uncached: true, calls: before }), optimized = sensingEngine({ calls: after });
  const original = sensingFleet(baseline), w = sensingFleet(optimized);
  for (const [engine, world] of [[baseline, original], [optimized, w]]) {
    world.pendingReports = []; engine.sense(world, { survey: false });
  }
  assert.deepEqual(w.pendingReports, original.pendingReports);
  const contacts = w.pendingReports.filter(r => r.type === "contact" && r.side === "b");
  assert.ok(contacts.length > 0);
  assert.equal(new Set(contacts.map(r => r.data.scanId)).size, 6);
  assert.equal(before.length, 3 * 4 * 13);
  assert.equal(after.length, 3 * 4);
  assert.equal(new Set(after.map(({ history, receiver }) => `${history[0].x}:${receiver.id}`)).size, after.length);
});

test("strategic scans and transient background preserve exact reports through transfer, merge and layer discontinuities", () => {
  const calls = [], optimized = sensingEngine({ calls }), baseline = sensingEngine({ uncached: true });
  const w = sensingFleet(optimized), [parent, wing] = w.ships;
  const [drive, spare] = parent.inventory.filter(m => m.type === "drive");
  const laser = parent.inventory.find(m => m.type === "laser");
  w.time = 21;
  optimized.applyCommands(w, "a", { reconfigure: [
    { kind: "separate", shipId: parent.id, moduleIds: [drive.id, spare.id], childId: "a-parity-child" },
  ] });
  const child = w.ships.find(s => s.id === "a-parity-child");
  function compare({ instant = false, flash = false } = {}) {
    const control = structuredClone(w);
    w.pendingReports = []; control.pendingReports = [];
    if (instant) w.signalPropagation = control.signalPropagation = "instant-v1";
    if (flash) w.emissionEvents = control.emissionEvents = [Physical.emission("laser", parent, w.time - .9, [laser.id])];
    optimized.sense(w, { survey: flash }); baseline.sense(control, { survey: flash });
    assert.deepEqual(w.pendingReports, control.pendingReports);
    assert.ok(w.pendingReports.some(r => r.type === "contact"));
    if (flash) assert.ok(w.pendingReports.some(r => r.data.channel === "flash"), "finite flash must be delivered");
    w.signalPropagation = undefined; w.emissionEvents = [];
  }
  child.x += 13; w.time = 22; optimized.remember(w);
  compare({ flash: true });
  assert.ok(calls.some(({ history }) => history === w.moduleHistory[drive.id]), "transferred provenance uses its own history");
  optimized.Topology.transfer(w, child, wing, [drive.id], { at: 22 });
  optimized.Topology.merge(w, child, parent, { at: 22 });
  w.time = 23; optimized.remember(w);
  compare();
  // Both discontinuity limits are retained at one physical epoch.
  parent.flight = { mode: "crash-translate", toLayer: 1, startedAt: 23 };
  optimized.moveShips(w, 10);
  w.time = 33; optimized.remember(w);
  assert.equal(parent.layer, 1);
  for (const ship of w.ships.filter(s => s.side === "b").slice(1)) {
    ship.layer = 1; ship.layerSegment = 1;
    ship.x = parent.x - 100; ship.y = parent.y;
  }
  w.time = 24; optimized.remember(w);
  compare();
  compare({ instant: true });
});
test("one glued grouping versus ten coincident physical groups has identical expected received power/SNR and one unresolved return", () => {
  const a = world(), b = world(); separate(b);
  const one = exposure(a, 5000), ten = exposure(b, 5000);
  assert.equal(one.length, 1); assert.equal(ten.length, 1);
  const expected = 60.55 / 5000 ** 2;
  for (const [returnRay] of [one, ten])
    assert.ok(Math.abs(10 * Math.log10(returnRay.measuredPower / expected)) < 3);
  assert.equal(one[0].measuredSNR / one[0].measuredPower, ten[0].measuredSNR / ten[0].measuredPower);
  assert.ok(!("sourceKey" in ten[0]));
  assert.ok(!JSON.stringify(ten).includes("a-group"));
});
test("three km total emitter spread stays unresolved at 5000 km but yields ten instrument-resolved groups at 50 km", () => {
  const far = world(), near = world(); separate(far); separate(near);
  assert.equal(exposure(far, 5000, 3).length, 1);
  assert.equal(exposure(near, 50, 3).length, 10);
});
test("range ambiguity cannot resolve co-angular passive rays and angular wrap cannot manufacture contacts", () => {
  const rays = [{ bearing: Math.PI - .0001, power: 2, epoch: 1 }, { bearing: -Math.PI + .0001, power: 3, epoch: 2 }];
  const pooled = Physical.resolveReturns(rays, .004);
  assert.equal(pooled.length, 1); assert.equal(pooled[0].power, 5);
  assert.ok(Math.abs(Math.abs(pooled[0].bearing) - Math.PI) < .0001);
  assert.equal(Physical.resolveReturns([{ bearing: 0, power: 1 }, { bearing: 0, power: 1 }], .004).length, 1);
  assert.equal(Physical.resolveReturns([{ bearing: 0, power: 1, delay: 1 }, { bearing: 0, power: 1, delay: 2 }], .004, .1).length, 2);
});
test("flat module ray pooling preserves wrapped ordering, complete/single linkage, spectra and round-trip cohorts", () => {
  let seed = 27319;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const scratch = Physical.createRayScratch(2);
  for (let trial = 0; trial < 100; trial++) {
    const input = [];
    scratch.clear();
    for (let i = 0; i < 20; i++) {
      const ray = { power: random(), bearing: Math.PI + (random() - .5) * .02,
        epoch: random() * 10, delay: random() * .02, range: 100, band: i % 8, bandPower: random(),
        extra: i % 5 === 0 ? Float64Array.from({ length: 8 }, random) : null, extraScale: .1,
        jamShare: random(), echo: random(), scatter: { radius: random() } };
      ray.activeShare = i % 4 === 0 ? ray.power / 2 : undefined;
      input.push(ray);
      scratch.add(ray.power, ray.bearing, ray.epoch, ray.delay, ray.range, ray.echo, ray.jamShare,
        ray.scatter.radius, false, null, ray.band, ray.bandPower, ray.extra, ray.extraScale, ray.activeShare);
    }
    for (const single of [false, true]) {
      const expected = Physical.resolveReturns(input, .003, .005, { linkage: single ? "single" : "complete" }),
        actual = Physical.resolveRayScratch(scratch, .003, .005, single);
      assert.equal(actual.length, expected.length);
      for (let i = 0; i < expected.length; i++) {
        const a = actual[i], b = expected[i];
        for (const key of ["power", "bearing", "epoch", "delay", "angularSpread"]) assert.equal(a[key], b[key], key);
        assert.deepEqual(a.bands, b.bands);
        assert.equal(a.ownActive, b.rays.reduce((sum, ray) => sum + (ray.activeShare ?? 0), 0));
        assert.equal(a.rayCount, b.rays.length);
        assert.equal(a.echo, b.rays.reduce((n, r) => n + r.echo, 0));
        assert.equal(a.ownJam, b.rays.reduce((n, r) => n + r.jamShare, 0));
      }
    }
  }
});
test("reparenting never teleports old module photons or duplicates historical emitters", () => {
  const w = world(); w.ships[1].x = 1000000;
  for (const time of [0, 5, 10]) { w.time = time; S.remember(w); }
  const control = S.clone(w), moduleId = w.ships[0].inventory[1].id;
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: w.ships[0].id, moduleIds: [moduleId], childId: "a-history" }] });
  const child = w.ships.find(s => s.id === "a-history"); child.x = 300; child.flight = { mode: "coast" }; S.remember(w);
  for (const time of [10, 11, 12]) {
    const a = Combat.retardedSample(w.moduleHistory[moduleId], w.ships[1], time, S.RULES.lightSpeed);
    const b = Combat.retardedSample(control.moduleHistory[moduleId], control.ships[1], time, S.RULES.lightSpeed);
    assert.equal(a.x, b.x); assert.equal(a.signature, b.signature);
  }
  assert.equal(Object.keys(w.moduleHistory).length, Object.keys(control.moduleHistory).length);
});
