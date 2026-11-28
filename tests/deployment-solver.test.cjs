"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), UI = require("../tactical-ui.js");

test("arrival seed search uses public geometry, finite typed drafts and legal inward arrivals on both sides", () => {
  const world = S.create(1573, 12);
  for (const side of ["a", "b"]) for (const objective of ["time", "dv", "quiet"]) {
    const o = S.observe(world, side), before = JSON.stringify(o);
    const candidates = UI.arrivalCandidates(o, "planet-1", objective);
    assert.equal(candidates.length, 3);
    assert.equal(JSON.stringify(o), before, "search never changes the observation or engine");
    for (const c of candidates) {
      assert.ok(Math.abs(c.entryBearing - o.arrival.bearing) <= o.arrival.halfWidth);
      assert.ok(c.speed > 0 && c.speed <= o.arrival.maxSpeed);
      assert.ok(Math.cos(c.heading - c.entryBearing) <= 1e-12);
      assert.ok(Number.isFinite(c.score) && Number.isFinite(c.time));
      assert.deepEqual(c.flight.legs.map(l => l.mode), ["translate", "translate", "orbit"]);
      assert.equal(c.flight.legs.at(-1).bodyId, "planet-1");
      assert.ok(c.flight.legs.every(l => l.timeout === 21600));
      assert.equal(UI.crossesSurface(c.lowExit, { x: o.bodies[1].x + o.bodies[1].radius + 80, y: o.bodies[1].y },
        o.bodies.filter(b => b.id !== "planet-1"), 0), false);
    }
  }
});

test("public straight-segment filter rejects Cinder, but only engine guidance can verify a completed orbit", () => {
  const world = S.create(1573, 12), o = S.observe(world, "a");
  assert.equal(UI.crossesSurface({ x: -200000, y: 0 }, { x: 200000, y: 0 }, [{ x: 0, y: 0, radius: 100000 }], 0), true);
  const candidates = UI.arrivalCandidates(o, "planet-1", "quiet"), candidate = candidates[0];
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, world.entryBearings[side], world.arrival);
    if (side === "a") {
      plan.arrivalGroups = [{ id: "route", entryBearing: candidate.entryBearing, heading: candidate.heading, speed: candidate.speed },
        { id: "reserve", entryBearing: o.arrival.bearing + .6, heading: o.arrival.bearing + Math.PI, speed: 120 }];
      plan.ships.forEach((s, i) => { s.arrivalGroup = i === 0 ? "route" : "reserve"; });
      delete plan.bearing; delete plan.heading; delete plan.speed;
    }
    S.deploy(world, side, plan);
  }
  const paths = candidates.map(c => S.preview(world, "a", { duration: 900, groups: [{ shipIds: ["a-1"], flight: c.flight }] }, { horizon: 64800 }).paths.find(p => p.id === "a-1"));
  const blocked = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(blocked, side, S.observe(blocked, side).plan);
  Object.assign(blocked.ships[0], { layer: 0, x: -200000, y: 0, vx: 240, vy: 0 });
  const hazardous = { mode: "coast" };
  const collision = S.preview(blocked, "a", { groups: [{ shipIds: ["a-1"], flight: hazardous }] }, { horizon: 64800 }).paths[0];
  assert.equal(collision.failure?.bodyId, "star", "an explicit hazardous route MUST be rejected by the real forecast");
  const path = paths.find(p => !p.failure && p.status === "complete");
  assert.ok(path, "a later bounded candidate achieves the orbit");
  assert.equal(path.failure, null);
  assert.equal(path.status, "complete");
  assert.equal(path.transitions.at(-1).mode, "orbit");
  assert.ok(path.propulsion.deltaV > candidate.deltaV, "geometric proxy is not misrepresented as the actual guided integral");
});
