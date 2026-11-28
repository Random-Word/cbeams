"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { load } = require("./history-allocation-prototype.cjs");
const Ordinary = require("../ordinary-history.js"), Current = require("../combat-model.js");
const baseline = load("baseline").api;
const variants = ["scalar", "one-copy", "combined"].map(name => ({ name, api: load(name).api }));
const point = (time, marker, layer = 0, segment = 0) => ({ time, marker, layer, segment,
  x: 10 + time, y: -0, vx: 1, vy: -0, effects: [{ marker }], signature: marker });
function compare(history, receiver, at, c) {
  const expected = baseline.retardedSample(history, receiver, at, c);
  assert.deepEqual(Current.retardedSample(Ordinary.createHistory(history), receiver, at, c), expected,
    "production column owner matches the independent array reference");
  for (const { name, api } of variants) {
    const actual = api.retardedSample(history, receiver, at, c);
    assert.deepEqual(actual, expected, name);
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), name + " property order");
  }
}
test("allocation-only prototypes retain endpoints, duplicates, singletons, gaps and segment ties", () => {
  const cases = [[], [point(0, "only")],
    [point(0, "a"), point(0, "b"), point(1, "c"), point(1, "d")],
    [point(0, "a"), point(1, "b", 1, 1), point(2, "c", 0, 2)],
    [point(0, "a"), point(1, "b"), point(2, "c", 0, 1), point(3, "d", 0, 1), point(4, "e")],
    [point(0, "a"), point(1, "b", 0, 1), point(1, "c", 0, 2), point(2, "d", 0, 2)],
    [point(0, "first"), point(1, "first-end"), point(0, "second", 0, 1), point(1, "second-end", 0, 1)],
    [point(1e12, "large-a"), point(1e12 + .25, "large-b"), point(1e12 + 1, "large-c")]];
  for (const history of cases) for (const layer of [0, 1]) for (const at of [-1, 0, .5, 1, 2, 3, 10,
    ...history.flatMap(p => { const t = p.time + Math.hypot(p.x, p.y) / 10;
      return [t, t - 1e-12, t + 1e-12]; })]) compare(history, { x: 0, y: 0, layer }, at, 10);
});
test("allocation-only prototypes match seeded nonmonotonic queries and mutable input replacements", () => {
  let seed = 73129;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let run = 0; run < 3000; run++) {
    let time = -random(), layer = 0, segment = 0;
    const history = Array.from({ length: 1 + Math.floor(random() * 48) }, (_, index) => {
      if (random() > .3) time += random() * 5;
      if (random() < .08) { layer = 1 - layer; segment++; }
      return { ...point(time, index, layer, segment), x: random() * 40 - 20, y: random() * 40 - 20 };
    });
    const receiver = { x: random() * 20, y: random() * 20, layer: random() < .8 ? 0 : 1 };
    const at = random() * (time + 50), c = 1 + random() * 50;
    compare(history, receiver, at, c);
    receiver.x++; history[history.length - 1] = { ...history.at(-1), x: 33, marker: "replaced" };
    compare(history, receiver, at, c);
  }
});
test("prototype results are independent top-level objects with unchanged nested ownership", () => {
  for (const { name, api } of variants) {
    const history = [point(0, "start"), point(10, "end")], receiver = { x: 100, y: 0 };
    for (const p of history) Object.freeze(p);
    Object.freeze(history);
    const first = api.retardedSample(history, receiver, 5, 100);
    const original = baseline.retardedSample(history, receiver, 5, 100);
    assert.notEqual(first, history[0], name);
    assert.equal(first.effects, original.effects, name + " retains original shallow nested aliases");
    first.x = -999; first.marker = "edited"; first.delay = -1;
    const next = api.retardedSample(history, receiver, 5, 100);
    assert.notEqual(first, next, name);
    assert.deepEqual(next, original, name);
    const sampled = api.sampleHistory(history, 4);
    sampled.x = -99;
    assert.deepEqual(api.sampleHistory(history, 4), baseline.sampleHistory(history, 4), name);
  }
});
test("prototypes retain every light-cone iteration and preexisting metadata property order", () => {
  const history = [point(0, "start"), point(10, "end")].map(p =>
    ({ ...p, epoch: -100, delay: -100, residual: -100 }));
  const receiver = { x: 100, y: 0 }, hypot = Math.hypot;
  for (const { name, api } of [{ name: "baseline", api: baseline }, ...variants]) {
    let calls = 0, result;
    try {
      Math.hypot = (...values) => { calls++; return hypot(...values); };
      result = api.retardedSample(history, receiver, 5, 100);
    } finally { Math.hypot = hypot; }
    assert.equal(calls, 35, name + " uses two endpoints, all32 iterations and final residual");
    assert.equal(JSON.stringify(result), JSON.stringify(baseline.retardedSample(history, receiver, 5, 100)), name);
  }
});
