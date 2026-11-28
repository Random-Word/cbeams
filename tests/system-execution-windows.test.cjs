"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), { cloneJSON } = require("../json-snapshot.js");
const { hashJSON } = require("../json-hash.cjs");
function quiet(fixed = true) {
  const world = S.create(1573, 12, { decisionCadence: fixed ? "fixed-planning" : "standard", relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, world.entryBearings[side], world.arrival);
    plan.ships = plan.ships.slice(0, 1); S.deploy(world, side, plan);
  }
  for (const [index, ship] of world.ships.entries()) {
    Object.assign(ship, { x: index ? -4000000 : 4000000, y: 0, vx: 0, vy: 0 });
    ship.flight = { mode: "coast" }; ship.systems.sensor.mode = "off"; ship.systems.laser.enabled = false;
  }
  S.remember(world); return world;
}
test("authoritative six-window entries precede reviews, while exact t600 final review retains window zero", async t => {
  const world = quiet(), windows = [], reviews = [], original = S.Captains.review;
  world.executionWindows = { a: 6, b: 6 };
  let current, durable = false;
  S.Captains.review = async w => {
    assert.equal(durable, true); reviews.push({ time: w.time, index: current.index }); return [];
  };
  t.after(() => { S.Captains.review = original; });
  await S.advance(world, 600, { async onExecutionWindow(window) {
    durable = false; await Promise.resolve(); windows.push(window); current = window; durable = true;
  } });
  assert.equal(S.executionWindowVersion, 1); assert.equal(windows.length, 6);
  assert.deepEqual(windows, Array.from({ length: 6 }, (_, index) => ({
    turn: 0, index, startTime: index * 600, endTime: (index + 1) * 600,
  })));
  assert.equal(reviews.find(row => row.time === 600).index, 0);
  assert.equal(reviews.find(row => row.time > 600).index, 1);
  assert.equal(reviews.at(-1).index, 5); assert.equal(world.lastAdvance.windowsCompleted, 6);
  assert.equal(world.lastAdvance.actualDuration, 3600);
  assert.equal(world.lastAdvance.interrupted, false);
});
test("a fixed-planning window without events runs to its requested 600 seconds", async () => {
  const world = quiet();
  await S.advance(world, 600);
  assert.equal(world.time, 600);
  assert.equal(world.lastAdvance.actualDuration, world.lastAdvance.agreedDuration);
  assert.equal(world.lastAdvance.interrupted, false);
});
test("short interrupted execution and sixty-second exception never allocate unentered continuation windows", async t => {
  const original = S.Captains.review, windows = [], world = quiet();
  world.executionWindows = { a: 6, b: 6 };
  S.Captains.review = async w => { if (w.time >= 20) w.phase = "complete"; return []; };
  t.after(() => { S.Captains.review = original; });
  await S.advance(world, 600, { onExecutionWindow: async window => windows.push(window) });
  assert.equal(windows.length, 1); assert.equal(windows[0].endTime, 600);
  assert.ok(world.lastAdvance.actualDuration >= 20 && world.lastAdvance.actualDuration < 600);
  S.Captains.review = async () => [];
  const exception = quiet(), brief = [];
  exception.executionWindows = { a: 6, b: 6 };
  await S.advance(exception, 60, { onExecutionWindow: async window => brief.push(window) });
  assert.deepEqual(brief, [{ turn: 0, index: 0, startTime: 0, endTime: 60 }]);
  assert.equal(exception.lastAdvance.actualDuration, 60, "An event-free minimum window runs its full duration.");
});
for (const notify of [false, true])
test(`a severe loss in the second continuation window respects its own 60s floor (notification ${notify})`, async t => {
  const world = quiet(), original = S.Captains.review, windows = [];
  const ship = world.ships[0];
  world.executionWindows = { a: 3, b: 3 };
  let incidentAt;
  S.Captains.review = async w => {
    if (incidentAt === undefined && w.time >= 610) {
      for (const module of ship.inventory) module.hp *= .7;
      incidentAt = w.time;
    }
    return [];
  };
  t.after(() => { S.Captains.review = original; });
  await S.advance(world, 600, notify ? { onExecutionWindow: async window => windows.push(window) } : undefined);
  assert.equal(world.time, 660);
  assert.equal(world.lastAdvance.windowsCompleted, 1);
  assert.equal(world.lastAdvance.windowsExecuted, 2);
  const own = S.observe(world, "a").rollout;
  assert.ok(own.notices.some(c => c.reason === "own-material-damage" && c.at === incidentAt));
  assert.ok(own.deferred.some(c => c.at === incidentAt && c.deliveredAt === 660));
  if (notify) assert.equal(windows.length, 2);
});
test("strategic at-most600s budget bookkeeping leaves integration and canonical outcomes unchanged", async t => {
  const world = quiet(false), baseline = cloneJSON(world), windows = [], original = S.Captains.review;
  let current, checking = true;
  S.Captains.review = async w => {
    if (checking) assert.ok(w.time >= current.startTime - 1e-8 && w.time <= current.endTime + 1e-8);
    return [];
  };
  t.after(() => { S.Captains.review = original; });
  await S.advance(world, 3600, { async onExecutionWindow(window) { windows.push(window); current = window; } });
  checking = false; await S.advance(baseline, 3600);
  assert.equal(windows.length, 6); assert.equal(hashJSON(world), hashJSON(baseline));
});
