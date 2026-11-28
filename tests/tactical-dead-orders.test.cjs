"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js");
const restoreBoundary = require("./helpers/native-boundary.cjs");

test("a historical wreck outside the encounter receives no tactical orders; advancement and restoration agree", async () => {
  const w = S.create(73129, 12);
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = plan.ships.slice(0, side === "a" ? 1 : 2);
    for (const ship of plan.ships) ship.modules = { drive: 1, sensor: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries())
    Object.assign(ship, { layer: 0, x: 4000000 + i * 1000, y: 0, vx: 0, vy: 0 });
  const wreck = w.ships[2];
  Object.assign(wreck, { alive: false, carryingRelic: false });
  for (const module of wreck.inventory) module.hp = 0;
  const history = S.clone(wreck);
  S.remember(w);
  await B.enter(w, S, [["a-1", "b-1"]]);
  assert.ok(!w.engagement.config.bodies.some(b => b.id === wreck.id));
  await S.advance(w, 60);
  assert.ok(!(await S.exportRuntime(w)).runner.config.bodies.some(b => b.id === wreck.id));
  const restored = await restoreBoundary(w);
  await S.advance(w, 60); await S.advance(restored, 60);
  assert.deepEqual(restored, w);
  // Every advance opens an empty receiver-local fire-control window for each hull (997da23);
  // the wreck's window stays empty and its physical state is otherwise unchanged.
  assert.deepEqual(w.ships[2], { ...history,
    fireControl: { startTime: 60, endTime: 60, targets: [], omittedEvaluations: 0 } });
  assert.equal(w.time, 120);
});
