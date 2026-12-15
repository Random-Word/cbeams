"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { sensingFleet, sensingEngine } = require("./fixtures/strategic-sensing-perf.cjs");

test("strategic sensing shares a translated hull's light cone without losing its pre-gateway emissions", () => {
  const calls = [], reader = sensingEngine({ calls }), uncached = sensingEngine({ uncached: true });
  function scan(engine) {
    const world = sensingFleet(engine);
    for (const history of [...Object.values(world.history), ...Object.values(world.moduleHistory)]) {
      const tail = history.at(-1);
      if (tail.x >= 3000) history.push({ ...tail, x: tail.x * 2, layer: 1, segment: 1 });
    }
    engine.sense(world, { survey: false });
    return world;
  }
  const fleet = scan(reader);
  assert.ok(fleet.pendingReports.some(r => r.type === "contact"));
  const hulls = Object.values(fleet.history);
  assert.equal(calls.length, 3 * 4, "one solve per opposing hull per receiver");
  assert.ok(calls.every(({ history }) => hulls.includes(history)));
  assert.deepEqual(fleet.pendingReports, scan(uncached).pendingReports);
});
