"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { createEphemeris } = require("../celestial-ephemeris.js");
function catalog() {
  const rows = [{ id: "root", parentId: null, radius: 100000, mu: 2e10 }];
  for (let i = 0; i < 4; i++) {
    rows.push({ id: "p" + i, parentId: "root", radius: 1200, mu: 12000, orbitRadius: 1e6 + i * 1e6,
      period: 100000 + i * 10000, phase: i * .7, direction: i % 2 ? -1 : 1 });
    for (let j = 0; j < (i === 0 ? 1 : 2); j++) rows.push({ id: "m" + i + j, parentId: "p" + i,
      radius: 100, mu: 60, orbitRadius: 20000 + j * 30000, period: 20000 + i * 1000, phase: j, direction: 1 });
  }
  return rows;
}
function originalPose(bodies, id, time) {
  const body = bodies.find(b => b.id === id);
  if (!body.parentId) return { x: 0, y: 0, vx: 0, vy: 0 };
  const parent = originalPose(bodies, body.parentId, time), n = 2 * Math.PI / body.period * body.direction, a = body.phase + n * time;
  return { x: parent.x + body.orbitRadius * Math.cos(a), y: parent.y + body.orbitRadius * Math.sin(a),
    vx: parent.vx - body.orbitRadius * n * Math.sin(a), vy: parent.vy + body.orbitRadius * n * Math.cos(a) };
}
function originalGravity(bodies, state, time) {
  if ((state.layer ?? 0) !== 0) return { x: 0, y: 0 };
  let x = 0, y = 0;
  for (const body of bodies) {
    const p = originalPose(bodies, body.id, time), dx = p.x - state.x, dy = p.y - state.y;
    const r = Math.max(body.radius, Math.hypot(dx, dy)), factor = body.mu / r ** 3;
    x += dx * factor; y += dy * factor;
  }
  return { x, y };
}
test("compiled hierarchy preserves exact recursive poses and gravity summation order", () => {
  const bodies = catalog().reverse(), e = createEphemeris(bodies);
  for (const time of [-0, 0, .025, .05, 100, 1e6, -1e5, 1e12]) {
    assert.deepEqual(e.frame(time).map(p => p.id), bodies.map(p => p.id));
    for (const b of bodies) assert.deepEqual(e.pose(b.id, time), originalPose(bodies, b.id, time));
    for (const state of [{ x: 3e6, y: 2e6 }, { x: 0, y: 0 }, { x: 300, y: 100, layer: 2 }])
      assert.deepEqual(e.gravity(state, time), originalGravity(bodies, state, time));
  }
});
test("frames are immutable, pose copies independent, catalog is copied at construction", () => {
  const bodies = catalog(), e = createEphemeris(bodies), expected = e.pose("p0", 10), frame = e.frame(10);
  assert.ok(Object.isFrozen(frame)); assert.ok(frame.every(Object.isFrozen));
  assert.throws(() => { frame[0].x = 999; }, TypeError);
  assert.equal(e.frame(10), frame);
  const pose = e.pose("p0", 10);
  pose.x = 123;
  assert.deepEqual(e.pose("p0", 10), expected);
  bodies[1].orbitRadius = 1; bodies[1].period = 1; bodies[1].mu = 1;
  bodies.reverse(); bodies.pop();
  e.clearCache();
  assert.deepEqual(e.pose("p0", 10), expected);
  const gravity = e.gravity({ x: 3e6, y: 2e6 }, 10);
  gravity.x = 99;
  assert.notEqual(e.gravity({ x: 3e6, y: 2e6 }, 10).x, 99);
});
test("exact epoch LRU is bounded, nonmonotonic, unrounded and signed-zero aware", () => {
  const e = createEphemeris(catalog(), { maxEpochs: 2 });
  const first = e.frame(0), second = e.frame(.05);
  assert.equal(e.frame(0), first);
  e.frame(.05000000000000001);
  assert.equal(e.stats().cacheEntries, 2);
  assert.equal(e.frame(0), first);
  assert.notEqual(e.frame(.05), second, "least recently used epoch was evicted");
  assert.equal(e.stats().epochEvictions, 2);
  e.clearCache();
  const positive = e.frame(0), negative = e.frame(-0);
  assert.notEqual(positive, negative);
  assert.equal(e.stats().cacheEntries, 2);
  const noCache = createEphemeris(catalog(), { maxEpochs: 0 });
  assert.notEqual(noCache.frame(1), noCache.frame(1));
  assert.equal(noCache.stats().cacheEntries, 0);
});
test("RK4 stage and fleet repetition computes only unique exact epochs", () => {
  const bodies = catalog(), e = createEphemeris(bodies);
  for (let ship = 0; ship < 20; ship++) for (const time of [100, 100.25, 100.25, 100.5])
    e.gravity({ x: 3e6 + ship, y: 2e6 }, time);
  const stats = e.stats();
  assert.equal(stats.epochComputations, 3);
  assert.equal(stats.epochCacheHits, 77);
  assert.equal(stats.trigEvaluations, 3 * 2 * (bodies.length - 1));
  e.gravity({ x: 1, y: 2, layer: 1 }, 999);
  assert.equal(e.stats().epochComputations, 3, "gravity-free layers do not compute frames");
  stats.epochComputations = -1;
  assert.equal(e.stats().epochComputations, 3);
});
test("catalog and epoch validation reject malformed graph and parameters", () => {
  const root = catalog()[0], planet = catalog()[1];
  for (const bodies of [[root, root], [planet], [root, { ...planet, period: 0 }],
    [root, { ...planet, direction: 0 }], [{ ...root, mu: NaN }],
    [{ ...root, parentId: "p0", period: 1, orbitRadius: 1, phase: 0, direction: 1 }, planet]])
    assert.throws(() => createEphemeris(bodies), { code: "INVALID_CATALOG" });
  assert.throws(() => createEphemeris(catalog(), { maxEpochs: Infinity }), { code: "INVALID_CATALOG" });
  const e = createEphemeris(catalog());
  assert.throws(() => e.pose("missing", 0), { code: "UNKNOWN_BODY" });
  assert.throws(() => e.frame(Infinity), { code: "INVALID_EPOCH" });
  assert.throws(() => e.gravity({ x: NaN, y: 0 }, 0), { code: "INVALID_STATE" });
});
test("positions still differentiate to the analytic velocities", () => {
  const bodies = catalog(), e = createEphemeris(bodies);
  for (const body of bodies) {
    const a = e.pose(body.id, 99.99), b = e.pose(body.id, 100.01), p = e.pose(body.id, 100);
    assert.ok(Math.abs((b.x - a.x) / .02 - p.vx) < 1e-5);
    assert.ok(Math.abs((b.y - a.y) / .02 - p.vy) < 1e-5);
  }
});
test("both helpers load in a tool-free browser-style context", () => {
  const fs = require("node:fs"), vm = require("node:vm"), path = require("node:path"), context = vm.createContext({});
  for (const filename of ["signal-history.js", "celestial-ephemeris.js"])
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", filename), "utf8"), context);
  assert.equal(typeof context.SignalHistory.createHistory, "function");
  assert.equal(typeof context.SignalHistory.solveRetarded, "function");
  assert.equal(typeof context.CelestialEphemeris.createEphemeris, "function");
});
