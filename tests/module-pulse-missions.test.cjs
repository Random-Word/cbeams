"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js"), C = require("../combat-model.js");
async function fixture() {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = [p.ships[0]];
    p.ships[0].modules = { drive: 2, sensor: 2, laser: 2, shield: 2, capture: 1 }; p.speed = 0; S.deploy(w, side, p);
  }
  for (const s of w.ships) {
    s.x = s.side === "a" ? 100 : 150; s.y = 100; s.vx = s.side === "a" ? 1 : -1;
    s.systems.sensor.active = true; s.systems.shield.enabled = false;
  }
  S.remember(w); await B.enter(w, S, [["a-1", "b-1"]]);
  const cfg = S.clone(w.engagement.config);
  Object.assign(cfg, { c: 100, maxSpeed: 50, bearingNoise: 0, delayNoise: 0, hitThreshold: 0,
    beamWaist: 3, beamDivergence: .0001, pulseDuration: .1, laserCadence: 1 });
  for (const b of cfg.bodies) for (const m of b.modules) {
    m.mission = S.clone(b.orders[m.type] || {});
    if (m.type === "laser") m.mission.schedule = { period: 2, duty: 1, phase: 0 };
    if (b.team === "enemy" && m.type === "laser") m.mission.enabled = false;
  }
  return cfg;
}
function topology(body) {
  return { ...S.clone(body),
    initialShield: { capacity: body.shield?.capacity || 0, lastHit: body.shield?.lastHit ?? -1e9 }, burns: [] };
}
test("a pulse that already encountered receiver modules can hit newly joined modules without re-hitting the prior inventory", async () => {
  const cfg = await fixture(), target = cfg.bodies.find(b => b.id === "b-1");
  const spare = { ...S.clone(target), id: "b-spare", y: 130, modules: [target.modules.find(m => m.type === "drive")] };
  target.modules = target.modules.filter(m => m.id !== spare.modules[0].id);
  for (const b of [target, spare]) {
    b.hullMass = S.Physical.structureMass(b.modules); b.radius = S.Physical.radius(b.modules); b.signature = S.Physical.signature(b.modules);
  }
  cfg.bodies.push(spare);
  cfg.resourceLedger.attacker.bodies = cfg.bodies.filter(b => b.team === "enemy").map(b => ({
    id: b.id, hullMass: b.hullMass, moduleMass: b.modules.reduce((n, m) => n + m.mass, 0) }));
  const run = C.createInteractiveRun(cfg, { retainContacts: true, integrateBody: s => s });
  try {
    await run.start(); let chunk, hit; const events = [];
    for (let i = 0; i < 100 && !hit; i++) {
      chunk = await run.advance({}, .05);
      events.push(...chunk.events);
      hit = chunk.events.find(e => ["hit", "beam-tail"].includes(e.type) && e.bodyId === "b-1");
    }
    assert.ok(hit, "real finite pulse actually encountered original target inventory");
    const beam = chunk.frame.beams.find(p => p.id === hit.pulseId);
    assert.ok(beam?.energy > 0);
    const bodies = chunk.frame.bodies.map(topology), receiver = bodies.find(b => b.id === "b-1"), donor = bodies.find(b => b.id === "b-spare");
    const previousHP = new Map(receiver.modules.map(m => [m.id, m.hp])), fresh = donor.modules[0];
    receiver.modules.push(fresh);
    receiver.hullMass = S.Physical.structureMass(receiver.modules); receiver.radius = S.Physical.radius(receiver.modules); receiver.signature = S.Physical.signature(receiver.modules);
    // Place the docked grouping on the remaining physical wavefront; previous inventory is not eligible again.
    receiver.x = beam.x + 2; receiver.y = beam.y;
    const next = await run.advance({}, .1, bodies.filter(b => b.id !== donor.id));
    const secondHit = next.events.find(e => ["hit", "beam-tail"].includes(e.type) && e.bodyId === "b-1" && e.pulseId === hit.pulseId);
    assert.ok(secondHit);
    const after = next.frame.bodies.find(b => b.id === "b-1");
    assert.ok(after.modules.find(m => m.id === fresh.id).hp < fresh.hp);
    for (const [id, hp] of previousHP) assert.equal(after.modules.find(m => m.id === id).hp, hp);
  } finally { run.close(); }
});
test("different shield directions, cooldowns and private banks retain per-module deflection after physical regrouping", async () => {
  const cfg = await fixture(), target = cfg.bodies.find(b => b.id === "b-1"), shields = target.modules.filter(m => m.type === "shield");
  shields[0].mission = { ...S.clone(target.orders.shield), enabled: true, mode: "fixed", heading: Math.PI, width: .5 };
  shields[1].mission = { ...S.clone(target.orders.shield), enabled: true, mode: "fixed", heading: 0, width: .5 };
  shields[0].shieldCharge = 50; shields[1].shieldCharge = 70;
  shields[0].lastHit = -100; shields[1].lastHit = 100;
  target.initialShield.capacity = 120;
  const run = C.createInteractiveRun(cfg, { retainContacts: true, integrateBody: s => s });
  try {
    await run.start(); const out = await run.advance({}, 5);
    const deflections = out.events.filter(e => e.type === "shield" && e.bodyId === target.id);
    assert.ok(deflections.some(e => e.moduleId === shields[0].id));
    assert.ok(!deflections.some(e => e.moduleId === shields[1].id), "opposite-facing shield is not borrowed");
    const after = out.frame.bodies.find(b => b.id === target.id).modules;
    assert.equal(after.find(m => m.id === shields[1].id).shieldCharge, 70, "cooling hardware neither deflects nor recharges");
    assert.equal(after.find(m => m.id === shields[1].id).lastHit, 100);
    assert.equal(out.frame.bodies.find(b => b.id === target.id).shield.lastHit,
      Math.max(...after.filter(m => m.type === "shield").map(m => m.lastHit)));
  } finally { run.close(); }
});
test("a shield cannot record a hit or reset its cooldown after earlier hardware absorbs the whole pulse", async () => {
  const cfg = await fixture(), target = cfg.bodies.find(b => b.id === "b-1");
  const shields = target.modules.filter(m => m.type === "shield");
  for (const m of shields) {
    m.mission = { ...S.clone(target.orders.shield), enabled: true, mode: "fixed", heading: Math.PI, width: .5 };
    m.shieldCharge = 130; m.lastHit = -100;
  }
  target.initialShield.capacity = 260;
  const run = C.createInteractiveRun(cfg, { retainContacts: true, integrateBody: s => s });
  try {
    await run.start();
    let out, hit;
    for (let i = 0; i < 100 && !hit; i++) {
      out = await run.advance({}, .05);
      hit = out.events.find(e => e.type === "shield" && e.bodyId === target.id);
    }
    assert.ok(hit?.energy > 0);
    assert.ok(out.events.filter(e => e.type === "shield" && e.bodyId === target.id).every(e => e.energy > 0));
    assert.equal(out.frame.bodies.find(b => b.id === target.id).modules.find(m => m.id === shields[1].id).lastHit, -100);
  } finally { run.close(); }
});
test("one continuous default laser drains one reference-arc shield then damages hardware in v17 and v18", async () => {
  for (const rulesVersion of [17, 18]) {
    const cfg = await fixture(), target = cfg.bodies.find(b => b.id === "b-1"), shooter = cfg.bodies.find(b => b.id === "a-1");
    Object.assign(cfg, { rulesVersion, c: S.SENSOR.c, maxSpeed: 600, laserPower: 50, pulseDuration: .08, laserCadence: .8,
      beamWaist: .25, beamDivergence: 0 });
    for (const b of cfg.bodies) { b.vx = 0; b.vy = 0; }
    const lasers = shooter.modules.filter(m => m.type === "laser");
    lasers[1].mission.enabled = false;
    const shields = target.modules.filter(m => m.type === "shield");
    shields[0].mission = { ...target.orders.shield, enabled: true, strategy: "steady", mode: "fixed", heading: Math.PI, width: 2.2 };
    shields[1].mission.enabled = false;
    shields[0].shieldCharge = 130; shields[0].lastHit = -100;
    const run = C.createInteractiveRun(cfg, { retainContacts: true, integrateBody: s => s });
    try {
      await run.start();
      const events = [], initialHP = target.modules.reduce((n, m) => n + m.hp, 0);
      let out;
      for (let i = 0; i < 40; i++) { out = await run.advance({}, 1); events.push(...out.events); }
      const hits = events.filter(e => e.type === "shield" && e.bodyId === target.id);
      assert.ok(hits.length >= 33, `rules${rulesVersion}: continuous on-arc hits`);
      const pulses = events.filter(e => e.type === "fire" && e.actorId === shooter.id);
      assert.ok(pulses.length >= 33);
      assert.ok(pulses.every(e => e.energy === 4), "only one gun emits each default pulse");
      const after = out.frame.bodies.find(b => b.id === target.id);
      assert.equal(after.modules.find(m => m.id === shields[0].id).shieldCharge, 0);
      assert.ok(after.modules.reduce((n, m) => n + m.hp, 0) < initialHP, "excess beam energy reaches hardware");
      assert.equal(after.modules.find(m => m.id === shields[1].id).lastHit, -1e9, "disabled bank keeps its own clock");
    } finally { await run.close(); }
  }
});
