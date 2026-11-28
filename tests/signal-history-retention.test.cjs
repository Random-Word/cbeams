"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), Module = require("node:module");
const production = fs.readFileSync(require.resolve("../signal-history.js"), "utf8");
function load(unconditional) {
  let source = production;
  const condition = "if (keep > span.start) {";
  assert.equal(source.split(condition).length, 2);
  if (unconditional) source = source.replace(condition, "if (true) {");
  source = source.replace("function edgeSpeed(state, a, b) {",
    "function edgeSpeed(state, a, b) { edgeCalls++;");
  source = source.replace('  "use strict";\n  const FIELDS', '  "use strict";\n  let edgeCalls = 0;\n  const FIELDS');
  source = source.replace("  function count(context, key, amount = 1) {",
    "  apiEdgeCalls = () => edgeCalls;\n  function count(context, key, amount = 1) {");
  source = "let apiEdgeCalls;\n" + source + "\nmodule.exports = { ...module.exports, edgeCalls: () => apiEdgeCalls() };";
  const module = new Module(__filename + (unconditional ? ".reference" : ".candidate"));
  module._compile(source, module.filename || __filename);
  return module.exports;
}
const point = (time, extra = {}) => ({ time, x: 10 + time, y: 20, vx: 1, vy: 0,
  layer: 0, segment: 0, metadata: { source: "retained" }, ...extra });
function equivalent(a, b, left, right) {
  assert.deepEqual(left.toArray(), right.toArray());
  assert.deepEqual(left.stats(), right.stats());
  assert.equal(left.revision, right.revision);
  for (const time of [-1, 0, .5, 1, 2, 2.5, 3, 10, 127.5, 128, 255.5, 389, 400]) {
    assert.deepEqual(a.sampleHistory(left, time), b.sampleHistory(right, time));
    assert.deepEqual(a.sampleKinematics(left, time), b.sampleKinematics(right, time));
    assert.deepEqual(a.solveRetarded(left, { x: 0, y: 0 }, time, 100),
      b.solveRetarded(right, { x: 0, y: 0 }, time, 100));
  }
}
test("retention reuses maintained maxima only for spans that lose no prefix", () => {
  const a = load(true), b = load(false);
  const points = Array.from({ length: 390 }, (_, i) => point(i, {
    layer: Math.floor(i / 130), segment: Math.floor(i / 130), vx: i === 0 ? 101 : 1 }));
  const left = a.createHistory(points), right = b.createHistory(points);
  for (const mutate of [
    h => h.retainFrom(-1),
    h => h.retainFrom(0),
    h => h.retainFrom(0, { stepState: true }),
    h => h.retainFrom(127.5),
    h => h.retainFrom(128.5, { stepState: true }),
    h => h.replaceTail(point(389, { layer: 2, segment: 2, vx: 3 })),
    h => h.retainFrom(129, { stepState: true }),
    h => h.extendTail(point(390, { layer: 2, segment: 2, vx: 4 })),
    h => h.retainFrom(130),
    h => h.append(point(391, { layer: 2, segment: 2, vx: 5 })),
    h => h.retainFrom(250.5, { stepState: true }),
    h => h.rewriteTailAfter(389, [point(389, { layer: 2, segment: 2 }),
      point(392, { layer: 2, segment: 2 })]),
    h => h.retainFrom(500),
    h => h.append(point(500, { segment: 3 })),
  ]) { assert.deepEqual(mutate(left), mutate(right)); equivalent(a, b, left, right); }
});
test("unchanged retention performs no edge recomputation; cutting a span still recomputes", () => {
  const a = load(true), b = load(false);
  const points = Array.from({ length: 200 }, (_, i) => point(i));
  const left = a.createHistory(points), right = b.createHistory(points);
  let old = a.edgeCalls(), current = b.edgeCalls();
  for (let i = 0; i < 20; i++) {
    assert.deepEqual(left.retainFrom(0, { stepState: true }), right.retainFrom(0, { stepState: true }));
  }
  assert.equal(b.edgeCalls() - current, 0);
  assert.equal(a.edgeCalls() - old, 20 * 199);
  current = b.edgeCalls();
  left.retainFrom(100.5); right.retainFrom(100.5);
  assert.ok(b.edgeCalls() > current);
  equivalent(a, b, left, right);
});
test("step-state predecessor retention across backward-time continuity spans stays exact", () => {
  const a = load(true), b = load(false);
  const points = [point(0), point(1), point(2), point(10, { segment: 1 }),
    point(11, { segment: 1 }), point(0, { segment: 2 }), point(1, { segment: 2 }),
    point(12, { segment: 3 }), point(13, { segment: 3 })];
  for (const stepState of [false, true]) {
    const left = a.createHistory(points), right = b.createHistory(points);
    for (const at of [0, .5, 1.5, 2.5, 10, 12.5, 14]) {
      assert.deepEqual(left.retainFrom(at, { stepState }), right.retainFrom(at, { stepState }));
      equivalent(a, b, left, right);
    }
  }
});
