"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js"), C = require("../combat-model.js");
async function config(split = false, distance = 5000, spread = 0, receiving = 1, rulesVersion = 21) {
  const w = S.create(1573, 12, { rulesVersion });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = [p.ships[0]];
    p.ships[0].modules = side === "a" ? { drive: 10, capture: 1 } : { sensor: receiving, capture: 1 }; p.speed = 0;
    S.deploy(w, side, p);
  }
  if (split) S.applyCommands(w, "a", { reconfigure: w.ships[0].inventory.filter(m => m.type === "drive").slice(1).map((m, i) =>
    ({ kind: "separate", shipId: "a-1", moduleIds: [m.id], childId: `a-ray-${i}` })) });
  const emitters = w.ships.filter(s => s.side === "a");
  emitters.forEach((s, i) => { s.x = 0; s.y = spread ? -spread / 2 + i * spread / (emitters.length - 1) : 0; });
  const receiver = w.ships.find(s => s.side === "b"); receiver.x = distance; receiver.y = 0;
  receiver.systems.sensor = { ...receiver.systems.sensor, mode: "fixed", heading: Math.PI, width: 2 * Math.PI, active: false };
  for (const s of w.ships) { s.systems.laser.enabled = false; s.systems.shield.enabled = false; }
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  const cfg = B.makeConfig(w, S);
  cfg.bearingNoise = .004; cfg.warmSignature = 6;
  for (const b of cfg.bodies.filter(b => b.team === "friendly")) b.controller = {
    type: "burn", cadence: .05, parameters: {}, force: 1 };
  return cfg;
}
async function measure(cfg, obstacles) {
  const run = C.createInteractiveRun(cfg, {
    retainContacts: true,
    integrateBody: state => state,
    // Full rated thrust per hull: plume brightness follows actual thrust.
    guidanceController: packet => ({ fx: packet.own.team === "friendly" || packet.own.id.startsWith("a-") ? packet.own.maxDriveForce : 0, fy: 0 }),
    ...(obstacles ? { obstacles } : {})
  });
  try {
    await run.start(); const result = await run.advance({}, 2);
    return [...new Map(result.observations.filter(m => m.receiverId?.startsWith("b-") && m.channel === "scout")
      .map(m => [m.observationId, m])).values()];
  } finally { run.close(); }
}
test("actual tactical instruments pool ten coincident emitters before association with identical power/SNR and resolve 3 km only at nearby angular resolution", async () => {
  const one = await measure(await config()), ten = await measure(await config(true));
  assert.ok(one.length && ten.length);
  const a = one.filter(m => m.receivedAt === one.at(-1).receivedAt), b = ten.filter(m => m.receivedAt === ten.at(-1).receivedAt);
  assert.equal(a.length, 1); assert.equal(b.length, 1);
  assert.ok(Math.abs(a[0].measuredPower - b[0].measuredPower) < 1e-15);
  assert.ok(Math.abs(a[0].measuredSNR - b[0].measuredSNR) < 1e-12);
  const far = await measure(await config(true, 5000, 3)), near = await measure(await config(true, 20, 3));
  assert.equal(far.filter(m => m.receivedAt === far.at(-1).receivedAt).length, 1);
  assert.equal(near.filter(m => m.receivedAt === near.at(-1).receivedAt).length, 10);
  for (const m of ten) assert.ok(!JSON.stringify(m).includes("a-ray-") && !("sourceKey" in m));
});
test("separated paid receiving apertures preserve summed actual exposure information and cadence without free collection power", async () => {
  const cfg = await config(false, 5000, 0, 2), split = S.clone(cfg), receiver = split.bodies.find(b => b.id === "b-1");
  const sensor = receiver.modules.find(m => m.type === "sensor"), child = { ...S.clone(receiver), id: "b-aperture",
    modules: [sensor], hullMass: sensor.structureMass, signature: sensor.coldSignature, radius: Math.sqrt(sensor.crossSection) };
  receiver.modules = receiver.modules.filter(m => m.id !== sensor.id);
  for (const b of [receiver, child]) {
    b.hullMass = S.Physical.structureMass(b.modules); b.radius = S.Physical.radius(b.modules); b.signature = S.Physical.signature(b.modules);
  }
  split.bodies.push(child);
  split.resourceLedger.attacker.bodies = split.bodies.filter(b => b.team === "enemy").map(b => ({
    id: b.id, hullMass: b.hullMass, moduleMass: b.modules.reduce((n, m) => n + m.mass, 0) }));
  const glued = await measure(cfg), separate = await measure(split);
  const epoch = glued.at(-1).receivedAt, a = glued.filter(m => m.receivedAt === epoch), b = separate.filter(m => m.receivedAt === epoch);
  assert.equal(a.length, 1); assert.equal(b.length, 2);
  const information = rays => rays.reduce((n, m) => n + m.measuredSNR / m.measuredPower, 0);
  assert.ok(Math.abs(information(a) / information(b) - 1) < 1e-12);
  assert.equal(a.reduce((n, m) => n + m.sensorModules, 0), b.reduce((n, m) => n + m.sensorModules, 0));
  assert.equal(glued.length * 2, separate.length);
  const phases = S.clone(split);
  phases.bodies.find(b => b.id === "b-aperture").modules.find(m => m.type === "sensor").nextSample = .25;
  const staggered = await measure(phases);
  const firstEpoch = id => Math.min(...staggered.filter(ray => ray.receiverId === id).map(ray => ray.receivedAt));
  assert.equal(Math.abs(firstEpoch("b-aperture") - firstEpoch("b-1")), .25,
    "physical sensor sampling epochs remain independently staggered");
});
test("occlusion is applied before tactical return pooling and near-degenerate passive range cannot produce hidden distance contacts", async () => {
  const cfg = await config(true, 5000, 0);
  for (const b of cfg.bodies.filter(b => b.team === "friendly")) b.x += b.id === "a-1" ? 0 : 20;
  const rays = await measure(cfg);
  assert.equal(rays.filter(m => m.receivedAt === rays.at(-1).receivedAt).length, 1);
  const blocked = await measure(cfg, () => [{ id: "opaque", layer: 2, radius: 50,
    from: { x: 2500, y: 0 }, to: { x: 2500, y: 0 } }]);
  assert.equal(blocked.length, 0);
});
test("active tactical range resolution uses delivered coded delay while co-angular passive photons remain unresolved", async () => {
  const passive = await config(true, 5000, 0, 1, 21), active = S.clone(passive);
  for (const cfg of [passive, active]) {
    for (const b of cfg.bodies.filter(b => b.team === "friendly" && b.id !== "a-1")) b.x = -1000;
    cfg.delayNoise = 1e-8;
    cfg.minSNR = 1e-7;
  }
  active.bodies.find(b => b.id === "b-1").orders.sensor.active = true;
  const p = await measure(passive);
  assert.equal(p.filter(m => m.receivedAt === p.at(-1).receivedAt).length, 1);
  const run = C.createInteractiveRun(active, { retainContacts: true, integrateBody: s => s,
    guidanceController: packet => ({ fx: packet.own.id.startsWith("a-") ? 1 : 0, fy: 0 }) });
  try {
    await run.start(); const out = await run.advance({}, 3);
    const tracks = [...new Map(out.observations.filter(m => m.receiverId === "b-1" && m.channel === "targeter")
      .map(m => [m.observationId, m])).values()];
    assert.ok(tracks.length);
    const epoch = tracks.at(-1).receivedAt, rays = tracks.filter(m => m.receivedAt === epoch);
    assert.equal(rays.length, 2);
    assert.ok(Math.abs(rays[0].codedDelay - rays[1].codedDelay) > .005);
    assert.ok(rays.every(m => Number.isFinite(m.transmitAt) && Number.isFinite(m.positionSigma)));
  } finally { run.close(); }
});
test("arrival histories in different storage order cannot introduce enemy grouping identities", async () => {
  const cfg = await config(true, 5000, 3), permuted = S.clone(cfg);
  permuted.moduleHistories = Object.fromEntries(Object.entries(permuted.moduleHistories).reverse());
  const a = await measure(cfg), b = await measure(permuted);
  const values = rays => rays.filter(m => m.receivedAt === rays.at(-1).receivedAt)
    .map(m => [m.measuredPower, m.measuredSNR, m.bearing]).sort((x, y) => x[0] - y[0]);
  assert.deepEqual(values(a), values(b));
  for (const ray of b) for (const key of ["groupId", "moduleId", "objectiveId", "sourceKey"]) assert.ok(!(key in ray));
});
module.exports = { config, measure };
