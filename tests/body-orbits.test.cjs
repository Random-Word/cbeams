"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js");
const TAU = 2 * Math.PI;

test("generated Kepler frames bound external residuals and retain capture-sized Hill spheres", () => {
  for (const seed of [0, 1, 1573, 73129, 27319, 0xffffffff, ...Array.from({ length: 256 }, (_, i) => i * 104729)]) {
    const w = S.create(seed, 12), rows = S.bodyOrbitDiagnostics(w.bodies);
    for (const row of rows) {
      const body = w.bodies.find(b => b.id === row.bodyId), parent = w.bodies.find(b => b.id === body.parentId);
      assert.ok(Math.abs((TAU / body.period) ** 2 * body.orbitRadius ** 3 / parent.mu - 1) < 1e-14);
      assert.ok(row.captureResidualFraction < .1, `${seed}/${body.id}: frame mismatch`);
      assert.ok(row.hillRadius >= 3 * row.captureRadius, `${seed}/${body.id}: capture Hill sphere`);
      if (body.kind === "moon") {
        const parentRow = rows.find(row => row.bodyId === parent.id);
        assert.ok(body.orbitRadius + row.captureRadius < .4 * parentRow.hillRadius,
          `${seed}/${body.id}: moon path inside the planet's Hill sphere`);
      }
    }
    assert.equal(w.rules.gravityPolicy, "hierarchical-kepler-v1", "saves retain the physical parameter identity");
    assert.equal(w.rules.bodyOrbitPolicy, w.rules.gravityPolicy);
  }
});

test("all-phase residual envelope bounds actual combined gravity, including other families and moons", () => {
  for (const seed of [1573, 73129, 27319]) {
    const bodies = S.catalog(seed);
    for (const row of S.bodyOrbitDiagnostics(bodies)) {
      const body = bodies.find(b => b.id === row.bodyId);
      for (let i = 0; i < 32; i++) {
        const at = i * body.period / 32, h = .1, pose = S.bodyPose(bodies, body.id, at);
        const before = S.bodyPose(bodies, body.id, at - h), after = S.bodyPose(bodies, body.id, at + h);
        const g = S.gravity(bodies, pose, at);
        const residual = Math.hypot(g.x - (after.vx - before.vx) / (2 * h),
          g.y - (after.vy - before.vy) / (2 * h));
        assert.ok(residual <= row.frameResidualBound + 1e-11, `${seed}/${body.id}/${at}: ${residual}`);
      }
    }
  }
});

test("geometry validation rejects preserved-period old masses and insufficient Hill spheres", () => {
  const bodies = S.catalog(1573), old = structuredClone(bodies);
  old[0].mu = 20000000000;
  for (const body of old.filter(b => b.parentId)) {
    const parent = old.find(b => b.id === body.parentId);
    body.period = TAU * Math.sqrt((2 * body.orbitRadius) ** 3 / parent.mu);
  }
  assert.throws(() => S.validateBodyOrbits(old), /frame residual.*10%/);
  // Exact parent Kepler motion alone does not ensure a large enough local sphere.
  const cramped = [
    { id: "star", parentId: null, radius: 100, mu: 1e6 },
    { id: "planet", kind: "planet", parentId: "star", radius: 1000, mu: 100,
      orbitRadius: 100000, period: TAU * Math.sqrt(100000 ** 3 / 1e6), phase: 0, direction: 1 },
  ];
  assert.throws(() => S.validateBodyOrbits(cramped), /Hill sphere/);
  assert.doesNotThrow(() => S.validateBodyOrbits(bodies));
});

for (const seed of [1573, 73129, 27319]) {
  test(`zero-thrust low orbits stay bound around all eleven bodies for five orbits, seed ${seed}`, t => {
    const bodies = S.catalog(seed), poseAt = S.publicEphemeris(bodies);
    let largestExcursion = 0;
    for (const body of bodies.filter(b => b.parentId)) for (const direction of [-1, 1]) {
      const radius = body.radius + S.RULES.orbitAltitude, speed = Math.sqrt(body.mu / radius);
      const period = TAU * radius / speed, start = body.period * .173;
      const pose = poseAt(bodies, body.id, start), angle = direction * 1.1;
      let state = { layer: 0, x: pose.x + radius * Math.cos(angle), y: pose.y + radius * Math.sin(angle),
        vx: pose.vx - direction * speed * Math.sin(angle), vy: pose.vy + direction * speed * Math.cos(angle) };
      for (let time = start; time < start + 5 * period;) {
        const dt = Math.min(5, start + 5 * period - time);
        state = S.integrate(bodies, state, time, dt, undefined, 1, S.RULES.maxSpeed, poseAt);
        time += dt;
        const p = poseAt(bodies, body.id, time), distance = Math.hypot(state.x - p.x, state.y - p.y);
        largestExcursion = Math.max(largestExcursion, Math.abs(distance - radius));
        assert.ok(distance > body.radius + 10 && distance < body.radius + S.RULES.captureAltitude,
          `${body.id}/${direction}: left capture band, altitude ${distance - body.radius}`);
        const energy = ((state.vx - p.vx) ** 2 + (state.vy - p.vy) ** 2) / 2 - body.mu / distance;
        assert.ok(energy < 0, `${body.id}/${direction}: lost local binding`);
      }
    }
    t.diagnostic(`Largest radial excursion from 80 km altitude: ${largestExcursion.toFixed(4)} km`);
  });
}
