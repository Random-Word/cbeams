"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), Combat = require("../combat-model.js");

function fixture({ rulesVersion = 18, moving = false, start = 120, count = 1 } = {}) {
  const world = S.create(1573, 73, { rulesVersion });
  world.ships = [];
  world.bodies = moving ? [
    { id: "star", kind: "star", radius: 1, mu: 0 },
    { id: "planet", kind: "planet", parentId: "star", radius: 100, mu: 0,
      orbitRadius: 1000, period: 1000, phase: 0, direction: 1 },
  ] : [{ id: "star", kind: "star", radius: 100, mu: 0 }];
  const bodyId = moving ? "planet" : "star", body = S.bodyPose(world.bodies, bodyId, 0);
  world.relics = Array.from({ length: count }, (_, i) => ({ id: `loose-${i}`, kind: "drifting", bodyId: null,
    pose: { x: body.x + start, y: body.y, vx: body.vx - 50, vy: body.vy } }));
  world.sites = { [bodyId]: { excavation: 100 }, unrelated: { excavation: 200 } };
  S.remember(world);
  return world;
}
function step(world, dt) {
  S.moveShips(world, dt); world.time += dt; S.remember(world);
}
function photon(history, epoch, pose) {
  const receiver = { x: 1000000, y: 0, layer: 0 }, c = S.RULES.lightSpeed;
  return Combat.retardedSample(history, receiver, epoch + Math.hypot(receiver.x - pose.x, pose.y) / c, c);
}
test("v18 recovery retains physical left/right phases and delivers anchored photons after impact", () => {
  const world = fixture(); step(world, 5);
  const history = world.relics[0].history;
  assert.equal(world.rules.relicHistoryPolicy, "ordinary-recovery-phase-v1");
  assert.deepEqual(history.map(p => [p.time, p.x, p.anchored, p.segment ?? 0]),
    [[0, 120, false, 0], [.4, 100, false, 0], [.4, 0, true, 1], [5, 0, true, 1]]);
  assert.deepEqual(history.slice(1).map(p => [p.phase, p.limit]),
    [["drifting", "left"], ["body", "right"], ["body", "sample"]]);
  for (const [epoch, x, anchored] of [[.2, 110, false], [1, 0, true], [4, 0, true]]) {
    const sample = photon(history, epoch, { x, y: 0 });
    assert.ok(Math.abs(sample.epoch - epoch) < 1e-8);
    assert.ok(Math.abs(sample.x - x) < 1e-6);
    assert.equal(sample.anchored, anchored);
  }
  assert.deepEqual(world.sites, { unrelated: { excavation: 200 } });
  const restored = S.clone(world);
  step(world, 5); step(restored, 5);
  assert.deepEqual(restored.relics[0].history, world.relics[0].history);
});
test("recovered moving bodies publish their ephemeris at the right limit and subsequent ordinary samples", () => {
  const world = fixture({ moving: true }); step(world, 5);
  const history = world.relics[0].history, right = history.find(p => p.limit === "right");
  assert.ok(right.time > 0 && right.time < 5);
  for (const point of [right, history.at(-1)])
    for (const key of ["x", "y", "vx", "vy"])
      assert.equal(point[key], S.bodyPose(world.bodies, "planet", point.time)[key]);
  const mid = (right.time + 5) / 2, end = history.at(-1),
    expected = { x: right.x + (end.x - right.x) * .5, y: right.y + (end.y - right.y) * .5 };
  const sample = photon(history, mid, expected);
  assert.equal(sample.anchored, true); assert.equal(sample.bodyId, "planet");
  assert.ok(Math.hypot(sample.x - expected.x, sample.y - expected.y) < 1e-6);
  step(world, 5);
  assert.equal(history.at(-1).time, 10); assert.equal(history.at(-1).segment, right.segment);
  assert.equal(history.at(-1).x, S.bodyPose(world.bodies, "planet", 10).x);
});
test("equal-epoch and simultaneous recoveries retain separate physical phases", () => {
  const world = fixture({ start: 80, count: 2 }); step(world, 5);
  for (const relic of world.relics) {
    assert.deepEqual(relic.history.map(p => [p.time, p.segment, p.limit]),
      [[0, 0, "left"], [0, 1, "right"], [5, 1, "sample"]]);
    S.remember(world);
    assert.equal(relic.history.length, 3);
    assert.equal(photon(relic.history, 1, { x: 0, y: 0 }).anchored, true);
  }
});
test("rules17 keeps its original across-recovery interpolation and metadata", () => {
  const world = fixture({ rulesVersion: 17 }); step(world, 5);
  const history = world.relics[0].history;
  assert.equal(world.rules.relicHistoryPolicy, undefined);
  assert.deepEqual(history.map(p => [p.time, p.x, p.anchored]), [[0, 120, false], [5, 0, true]]);
  assert.ok(history.every(p => p.segment === undefined && p.phase === undefined && p.historyPolicy === undefined));
  const sample = photon(history, 1, { x: 96, y: 0 });
  assert.ok(Math.abs(sample.x - 96) < 1e-6); assert.equal(sample.anchored, false);
});
