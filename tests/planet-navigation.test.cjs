"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../combat-model.js");

function scenario(doctrine, x = 150) {
  const c = M.createFairScenario({
    id: "planet-test", budgetPoints: 1,
    units: [{ id: "objective", objective: true, placement: "fleet", modules: { hull: 1 }, doctrine: "coast" }],
  }, {
    id: "navigator", vehicles: [{ id: "missile", modules: { hull: 1, drive: 1, sensor: 1, warhead: 1 }, doctrine }],
  }, { attackBudgetPoints: 5, duration: 40, proximityRange: 0 });
  Object.assign(c, { mu: 0, scoutDuty: 0, targeterDuty: 0 });
  Object.assign(c.bodies[0], { x: 500, y: 0, vx: 0, vy: 0 });
  Object.assign(c.bodies[1], { x, y: 0, vx: -5, vy: 0 });
  return c;
}

test("surface impacts absorb hulls and stop future through-planet trajectories", () => {
  const c = scenario("coast"), r = M.runScenario(c);
  const impact = r.events.find(e => e.type === "surface-absorbed");
  assert.ok(impact);
  assert.ok(Math.abs(Math.hypot(impact.x, impact.y) - c.centralRadius - c.bodies[1].radius) < 1e-8);
  for (const frame of r.frames.filter(f => f.time >= impact.time)) {
    const wreck = frame.bodies.find(b => b.id === c.bodies[1].id);
    assert.deepEqual([wreck.x, wreck.y, wreck.vx, wreck.vy], [impact.x, impact.y, 0, 0]);
  }
});

test("already destroyed drifting wrecks are also absorbed at the surface", () => {
  const c = scenario("coast");
  c.bodies[1].alive = false;
  const r = M.runScenario(c);
  assert.ok(r.events.some(e => e.type === "surface-absorbed"));
  assert.equal(r.frames.at(-1).bodies[1].centralCrash, true);
});

test("powered guidance without a target attempts a bounded planet-clearing burn", () => {
  const c = scenario("guided"), r = M.runScenario(c);
  assert.equal(r.events.some(e => e.type === "surface-absorbed"), false);
  const avoidance = r.events.filter(e => e.type === "guidance" && e.mode === "central-body-avoidance");
  assert.ok(avoidance.length > 0);
  assert.ok(avoidance.every(e => Math.hypot(e.fx, e.fy) <= e.maxDriveForce + 1e-10));
  assert.ok(r.frames.every(f => Math.hypot(f.bodies[1].x, f.bodies[1].y) > c.centralRadius + c.bodies[1].radius));
});

test("too-late avoidance cannot manufacture enough acceleration to prevent impact", () => {
  const r = M.runScenario(scenario("guided", 30));
  assert.ok(r.events.some(e => e.type === "surface-absorbed"));
  assert.ok(r.events.filter(e => e.type === "guidance").every(e => Math.hypot(e.fx, e.fy) <= e.maxDriveForce + 1e-10));
});
