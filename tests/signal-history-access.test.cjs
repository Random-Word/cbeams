"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), Module = require("node:module");
const Current = require("../signal-history.js");
let source = fs.readFileSync(require.resolve("../signal-history.js"), "utf8");
const fastRead = `    if (!state.view) {
      const block = state.blocks.get(Math.floor(index / BLOCK)), slot = index % BLOCK,
        offset = slot * WIDTH, values = block.values;
      return { ...block.metadata[slot], time: values[offset], x: values[offset + 1], y: values[offset + 2],
        vx: values[offset + 3], vy: values[offset + 4], layer: values[offset + 5], segment: values[offset + 6] };
    }
`;
const fastWrite = `      const slot = index % BLOCK, offset = slot * WIDTH;
      // Capture accessors in source order, without retaining delete-deoptimized metadata.
      const { time, x, y, vx, vy, layer, segment, ...emission } = { ...point };`;
for (const [before, after] of [[fastRead, ""],
  [fastWrite, "      const slot = index % BLOCK, offset = slot * WIDTH, emission = { ...point };"],
  ["        block.values[offset + field] = point[FIELDS[field]] ?? 0;",
    "        block.values[offset + field] = point[FIELDS[field]] ?? 0;\n        delete emission[FIELDS[field]];"]]) {
  assert.equal(source.split(before).length, 2);
  source = source.replace(before, after);
}
const reference = new Module(__filename + ".reference");
reference._compile(source, __filename + ".reference");
const Previous = reference.exports;
const point = (time, extra = {}) => ({ time, x: time + 10, y: 20, vx: 1, vy: 0, ...extra });
function equal(a, b) {
  assert.deepEqual(a, b);
  assert.deepEqual(Reflect.ownKeys(a), Reflect.ownKeys(b));
  assert.equal(JSON.stringify(a), JSON.stringify(b));
}
test("owned points retain metadata order, symbols, proto data, defaults and borrowed nested evidence", () => {
  const symbol = Symbol("metadata"), nested = Object.freeze({ evidence: [1, 2] });
  for (const fields of [{}, { vx: undefined, vy: null, layer: undefined, segment: null },
    { time: -0, x: -0, y: -0, vx: -0, vy: -0, layer: -0, segment: -0 }]) {
    const input = { before: nested, x: 10, "0": "integer", y: 20, time: 0, after: [nested], ...fields };
    Object.defineProperty(input, "__proto__", { value: nested, enumerable: true });
    input[symbol] = nested;
    const a = Current.createHistory([input]), b = Previous.createHistory([input]);
    const got = a.at(0);
    equal(got, b.at(0));
    assert.ok(Object.isFrozen(got));
    assert.equal(got.before, nested);
    assert.equal(got[symbol], nested);
    input.x = 999; input.before = null;
    equal(a.at(0), b.at(0));
    assert.notEqual(a.at(0), a.at(0), "ordinary reads remain independently owned");
    assert.equal(a.cachedAt(0), a.cachedAt(0), "revision-local caching remains intact");
  }
});
test("source accessor and Proxy read order, side effects and failures remain exact", () => {
  function exercise(api, failure) {
    const reads = [], raw = { marker: 1, x: 10, time: 0, y: 20, tail: 2 };
    Object.defineProperty(raw, "metadata", { enumerable: true, get() {
      reads.push("metadata-getter");
      if (failure) throw new RangeError("metadata error");
      return { value: reads.length };
    } });
    const input = new Proxy(raw, { get(target, key, receiver) {
      reads.push("get:" + String(key)); return Reflect.get(target, key, receiver);
    }, ownKeys(target) { reads.push("keys"); return Reflect.ownKeys(target); },
    getOwnPropertyDescriptor(target, key) {
      reads.push("descriptor:" + String(key)); return Reflect.getOwnPropertyDescriptor(target, key);
    } });
    let data, error;
    try { data = api.createHistory([input]).at(0); }
    catch (e) { error = [e.name, e.message]; }
    return { reads, data, error };
  }
  for (const failure of [false, true]) equal(exercise(Current, failure), exercise(Previous, failure));
});
test("owned block boundaries, duplicate epochs, tail edits, retention and checkpoint arrays stay exact", () => {
  const points = Array.from({ length: 390 }, (_, i) => point(i, { marker: `p${i}`,
    layer: Math.floor(i / 130), segment: Math.floor(i / 130), payload: { sensor: [i] } }));
  const a = Current.createHistory(points), b = Previous.createHistory(points);
  function check() {
    equal(a.toArray(), b.toArray()); equal(a.stats(), b.stats());
    assert.equal(a.revision, b.revision);
    for (const index of [0, 1, 127, 128, 129, -1, -2]) equal(a.at(index), b.at(index));
  }
  check();
  for (const h of [a, b]) {
    h.replaceTail(point(389, { layer: 2, segment: 2, marker: "replacement" }));
    h.extendTail(point(390, { layer: 2, segment: 2, marker: "extension" }));
    h.append(point(390, { layer: 2, segment: 2, marker: "duplicate" }));
    h.retainFrom(250.5, { stepState: true });
    h.rewriteTailAfter(389, [point(389, { layer: 2, segment: 2, marker: "rewrite" }),
      point(391, { layer: 2, segment: 2 })]);
  }
  check();
  equal(Current.createHistory(a.toArray()).toArray(), Previous.createHistory(b.toArray()).toArray());
});
test("raw and numeric readonly views preserve their fallback metadata, defaults and insertion order", () => {
  const points = [point(0, { label: "start" }), point(10, { label: "end" })];
  const fields = ["time", "x", "y", "vx", "vy", "layer", "segment"];
  for (const input of [points, { length: 2, at: i => points.at(i) },
    { numericKinematicsVersion: 1, length: 2, at: i => points.at(i),
      scalarAt: (i, field) => points[i][fields[field]] }]) {
    for (const at of [0, .5, 1, 5, 9.5, 10]) {
      equal(Current.sampleHistory(input, at), Previous.sampleHistory(input, at));
      equal(Current.solveRetarded(input, { x: 0, y: 0 }, at, 100),
        Previous.solveRetarded(input, { x: 0, y: 0 }, at, 100));
    }
  }
});
