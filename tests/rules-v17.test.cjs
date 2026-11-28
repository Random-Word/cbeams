"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js");
const Play = require("../play-state.js"), Map = require("../commander-map.cjs");
const close = (actual, expected, tolerance = 1e-7) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
function world() {
  const w = S.create(1573, 12, { deploymentBudgetPolicy: "exact-v1" });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  return w;
}
function attend(w, ship, bodyId) {
  const body = w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(ship, { layer: 0, x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy });
}
function task(w, ship, bodyId) {
  attend(w, ship, bodyId);
  S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
}
function tick(w, seconds) {
  w.time += seconds;
  for (const ship of w.ships) if (ship.flight.bodyId) attend(w, ship, ship.flight.bodyId);
  S.capture(w, seconds);
}
test("half-size public ephemerides use consistent Kepler gravity independently of the hidden seed", () => {
  for (const seed of [0, 1, 1573, 73129, 0xffffffff]) {
    const ordinary = S.create(seed, 1, { deploymentBudgetPolicy: "exact-v1" });
    const hidden = S.create(seed, 99, { deploymentBudgetPolicy: "exact-v1" });
    assert.deepEqual(hidden.bodies, ordinary.bodies);
    assert.deepEqual(hidden.arrival, ordinary.arrival);
    for (const w of [ordinary]) {
      const o = S.observe(w, "a");
      // Current ordinary rules keep v17 macro geometry.
      assert.equal(o.rules.version, 20);
      assert.equal(o.rules.pacingProfile, undefined);
      assert.deepEqual(o.layers.map(l => l.outerRadius), [4000000, 1000000, 250000]);
      assert.equal(o.arrival.radius, 225000);
      assert.deepEqual([o.arrival.speed, o.arrival.maxSpeed, o.rules.maxSpeed], [240, 600, 600]);
      assert.deepEqual([o.rules.captureAltitude, o.rules.orbitAltitude, o.rules.captureSpeed], [160, 80, 8]);
      assert.equal(o.rules.gatewayAperture, 2000);
      assert.equal(S.timeLimitFor(w), null);
      assert.equal(o.commandLimits.maxPreviewHorizon, 86400);
      assert.ok(o.plan.ships.every(s => Math.abs(s.offset) <= 45000));
      assert.equal(S.validateDeployment(w, "a", o.plan).spent, 125);
      for (const b of w.bodies.filter(b => b.parentId)) {
        const parent = w.bodies.find(p => p.id === b.parentId);
        close(b.period, 2 * Math.PI * Math.sqrt(b.orbitRadius ** 3 / parent.mu));
        assert.ok(Math.sqrt(b.mu / (b.radius + 80)) < 8, "local orbit remains capture eligible");
        const pose = S.bodyPose(w.bodies, b.id, 123), parentPose = S.bodyPose(w.bodies, parent.id, 123);
        close(Math.hypot(pose.vx - parentPose.vx, pose.vy - parentPose.vy), 2 * Math.PI * b.orbitRadius / b.period);
      }
      const view = Play.commander(o), scene = Map.buildScene(view);
      assert.equal(scene.features.find(f => f.kind === "boundary").radiusKm, 4000000);
      assert.equal(Play.nominalCoverage.radiusKm, 35000, "nominal coverage is sensor physics, not macro geometry");
    }
  }
});
test(`v17 rated thrust reaches actual physical execution`, async () => {
  const w = world(), ship = w.ships[0], vx = ship.vx;
  const a = 1.1 * S.moduleCount(ship, "drive") / S.mass(ship);
  S.applyCommands(w, "a", { duration: 60, groups: [{ shipIds: [ship.id],
    flight: { mode: "burn", heading: 0, power: 1, duration: 1 } }] }, { assess: false });
  await S.advance(w, 60);
  close(w.ships[0].vx - vx, a);
  close(S.acceleration(w.ships[0], true), a * 1.5);
  assert.equal(w.time, 60);
});
test(`v17 fresh site needs exactly 3600 excavation plus 300 coupling and scores at 4M`, () => {
  const w = world(), ship = w.ships[0], bodyId = w.publicStartingSites[0].bodyId;
  task(w, ship, bodyId); S.capture(w, 0);
  tick(w, 3599); assert.equal(ship.extraction.status, "working");
  tick(w, 1); assert.equal(ship.extraction.status, "coupling");
  tick(w, 299); assert.equal(ship.carryingRelic, false);
  tick(w, 1); assert.equal(ship.carryingRelic, true);
  assert.equal(w.time, 3900);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "escape", heading: 0 } }] }, { assess: false });
  Object.assign(ship, { x: 3999999, y: 0 }); S.capture(w, 0);
  assert.equal(w.objectives.score.a, 0);
  Object.assign(ship, { x: 4000001 }); S.capture(w, 0);
  assert.equal(w.objectives.score.a, 1);
  assert.equal(ship.carryingRelic, false);
  assert.equal(ship.alive, true);
});
test(`v17 contest blocks only overlapping unfinished site work`, () => {
  const w = world(), a = w.ships[0], b = w.ships.find(s => s.side === "b");
  const bodyId = w.publicStartingSites[0].bodyId, otherId = w.publicStartingSites[1].bodyId;
  task(w, a, bodyId); task(w, b, bodyId); S.capture(w, 0);
  tick(w, 400);
  assert.equal(w.sites[bodyId].excavation, 0);
  assert.equal(a.extraction.blockedByOpposing, true);
  task(w, b, otherId); S.capture(w, 0);
  tick(w, 100);
  assert.equal(w.sites[bodyId].excavation, 100);
  assert.equal(w.sites[otherId].excavation, 100);
  assert.equal(a.extraction.blockedByOpposing, false);
});
