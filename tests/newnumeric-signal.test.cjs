"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { createHistory, sampleHistory, solveRetarded } = require("../signal-history.js");
const point = (time, extra = {}) => ({ time, x: 10, y: 0, vx: 0, vy: 0, ...extra });
const receiver = { x: 0, y: 0 };
const timeTolerance = (...times) => Math.max(1e-11, 8 * Number.EPSILON * Math.max(1, ...times.map(Math.abs)));
function sample(result) {
  assert.equal(result.kind, "sample", JSON.stringify(result));
  assert.ok(result.sample.delay >= 0);
  assert.ok(result.sample.residual <= 0, "sample is on the causal side");
  return result.sample;
}
function oracle(points, at, c, rx) {
  const position = epoch => {
    let i = 0;
    while (i + 1 < points.length && points[i + 1].time <= epoch) i++;
    const a = points[i], b = points[Math.min(i + 1, points.length - 1)];
    const f = b.time === a.time ? 0 : (epoch - a.time) / (b.time - a.time);
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
  };
  let lo = points[0].time, hi = Math.min(at, points.at(-1).time);
  for (let i = 0; i < 64; i++) {
    const mid = lo + (hi - lo) / 2;
    if (mid === lo || mid === hi) break;
    const p = position(mid);
    if (Math.hypot(p.x - rx.x, p.y - rx.y) / c > at - mid) hi = mid; else lo = mid;
  }
  return lo;
}
test("closed histories, layers, causal endpoints and singleton pulses", () => {
  assert.deepEqual(solveRetarded([], receiver, 0, 10), { kind: "none", reason: "empty" });
  const single = [point(0, { marker: "pulse" })];
  assert.equal(sample(solveRetarded(single, receiver, 1, 10)).marker, "pulse");
  assert.equal(solveRetarded(single, receiver, 1 - Number.EPSILON, 10).kind, "none");
  assert.equal(solveRetarded(single, receiver, 1 + Number.EPSILON, 10).kind, "none");
  assert.equal(solveRetarded(single, { ...receiver, layer: 1 }, 1, 10).reason, "wrong-layer");
  const h = createHistory([point(0), point(10)]);
  assert.equal(sample(solveRetarded(h, receiver, 1, 10)).epoch, 0);
  assert.equal(sample(solveRetarded(h, receiver, 11, 10)).epoch, 10);
  assert.equal(solveRetarded(h, receiver, -1, 10).kind, "none");
  assert.equal(solveRetarded(h, receiver, 12, 10).kind, "none");
});
test("metadata is right-continuous, duplicates select latest, results do not alias top levels", () => {
  const effects = Object.freeze([Object.freeze({ strength: 3 })]);
  const original = [point(0, { marker: "start", effects }), point(1, { marker: "first", effects }),
    point(1, { marker: "last", effects }), point(2, { marker: "end", effects })];
  const h = createHistory(original);
  assert.equal(sampleHistory(h, 1).marker, "last");
  assert.equal(sampleHistory(h, 1 - Number.EPSILON).marker, "start");
  assert.equal(sampleHistory(h, 2).marker, "end");
  const first = sample(solveRetarded(h, receiver, 2, 10));
  assert.equal(first.marker, "last"); assert.equal(first.effects, effects);
  first.marker = "changed"; first.x = 500;
  original[1].marker = "source changed"; original[0].x = 900;
  assert.equal(sample(solveRetarded(h, receiver, 2, 10)).marker, "last");
  assert.equal(sampleHistory(h, .5).x, 10);
  assert.ok(Object.isFrozen(h.at(0)));
  assert.ok(Object.isFrozen(h.toArray()));
});
test("every continuity transition is indexed, including return to original key", () => {
  const h = createHistory([point(0, { marker: "old" }), point(1),
    point(1, { layer: 1, segment: 1 }), point(2, { layer: 1, segment: 1 }),
    point(3, { marker: "return" }), point(4)]);
  assert.equal(h.stats().spans, 3);
  assert.equal(sample(solveRetarded(h, receiver, 1.5, 10)).marker, "old");
  assert.equal(solveRetarded(h, receiver, 3.5, 10).kind, "none", "gap is not bridged");
  assert.equal(sample(solveRetarded(h, receiver, 4, 10)).marker, "return");
  assert.equal(sampleHistory(h, 2.5), null);
  const overlapping = [point(0, { marker: "first" }), point(2, { marker: "first-end" }),
    point(0, { segment: 1, marker: "second" }), point(2, { segment: 1 })];
  const stats = {};
  assert.equal(sample(solveRetarded(overlapping, receiver, 2, 10, { stats })).marker, "first");
  assert.equal(stats.materializations, 1, "losing spans do not copy metadata");
});
test("append, replace, retention predecessors and explicit missing history", () => {
  const h = createHistory(Array.from({ length: 11 }, (_, time) => point(time)));
  assert.deepEqual(h.retainFrom(5.5), { droppedSamples: 5, droppedSpans: 0 });
  assert.equal(h.at(0).time, 5); assert.equal(h.length, 6);
  assert.equal(solveRetarded(h, receiver, 6, 10).kind, "need-history");
  assert.equal(sample(solveRetarded(h, receiver, 7.5, 10)).epoch, 6.5);
  assert.deepEqual(solveRetarded(h, receiver, 20, 10, { tail: "open" }),
    { kind: "need-history", direction: "future", epoch: 10, reason: "open-tail" });
  h.append(point(20, { marker: "new" }));
  assert.equal(sample(solveRetarded(h, receiver, 20, 10, { tail: "open" })).epoch, 19);
  h.replaceTail(point(20, { marker: "replaced" }));
  assert.equal(sampleHistory(h, 20).marker, "replaced");
  assert.throws(() => h.replaceTail(point(21)), { code: "invalid-replacement" });
  assert.throws(() => h.retainFrom(5), { code: "invalid-retention" });
  assert.equal(h.retainFrom(30).droppedSpans, 1);
  assert.equal(h.length, 0); assert.equal(h.stats().numericBytes, 0);
  h.append(point(30)); h.append(point(31));
  assert.equal(sample(solveRetarded(h, receiver, 31, 10)).epoch, 30);
  const partial = createHistory([point(0, { x: 100 }), point(10, { x: 100 }),
    point(11, { x: 0, segment: 1 }), point(12, { x: 0, segment: 1 })]);
  assert.equal(solveRetarded(partial, receiver, 15, 10, { tail: "open" }).kind, "need-history",
    "unknown newer source coverage cannot be hidden behind an old-span root");
  assert.equal(solveRetarded([point(0, { layer: 1 })], receiver, 10, 10, { tail: "open" }).kind,
    "need-history", "an incomplete wrong-layer source could change layer before reception");
  assert.equal(solveRetarded([point(0, { layer: 1 }), point(10, { layer: 1 })], receiver, 5, 10,
    { tail: "open" }).reason, "wrong-layer");
});
test("retention handles reset epochs and reclaims numeric chunks", () => {
  const h = createHistory(Array.from({ length: 400 }, (_, time) => point(time)));
  const initialBytes = h.stats().numericBytes;
  h.retainFrom(390);
  assert.equal(h.at(0).time, 389); assert.equal(h.length, 11);
  assert.ok(h.stats().numericBytes < initialBytes);
  h.append(point(0, { segment: 1 })); h.append(point(1, { segment: 1 }));
  h.retainFrom(395);
  h.append(point(401));
  assert.equal(h.at(-1).time, 401);
  assert.equal(h.stats().spans, 2, "removed tail span does not reconnect unrelated storage");
});
test("unpublished collinear tails extend in place without losing their predecessor", () => {
  const effects = Object.freeze([{ strength: 3 }]);
  const h = createHistory([point(0, { x: 10, vx: 1, effects }),
    point(1, { x: 11, vx: 1, effects }), point(2, { x: 12, vx: 1, effects })]);
  const before = h.at(-1), bytes = h.stats().numericBytes;
  const extended = point(3, { x: 13, vx: 1, effects });
  h.extendTail(extended);
  assert.equal(h.length, 3); assert.equal(h.stats().spans, 1);
  assert.equal(h.stats().numericBytes, bytes);
  assert.deepEqual(h.toArray().map(p => p.time), [0, 1, 3]);
  assert.equal(before.time, 2, "previously returned snapshots do not alias the tail slot");
  extended.x = 900;
  assert.equal(sampleHistory(h, 2).x, 12);
  assert.equal(sampleHistory(h, 2).effects, effects);
  assert.equal(sample(solveRetarded(h, receiver, 3.2, 10)).epoch, 2);
  h.extendTail(point(3, { x: 13, vx: 1, effects }));
  assert.equal(h.length, 3, "equal-epoch extension is an in-place update");
  h.retainFrom(1.5);
  h.extendTail(point(4, { x: 14, vx: 1, effects }));
  h.append(point(5, { x: 15, vx: 1, effects }));
  assert.deepEqual(h.toArray().map(p => p.time), [1, 4, 5]);
});
test("tail extension rejects missing predecessors and changed continuity, and refreshes speed maxima", () => {
  assert.throws(() => createHistory().extendTail(point(1)), { code: "invalid-extension" });
  assert.throws(() => createHistory([point(0)]).extendTail(point(1)), { code: "invalid-extension" });
  const h = createHistory([point(0), point(1)]);
  for (const p of [point(.5), point(2, { layer: 1 }), point(2, { segment: 1 })])
    assert.throws(() => h.extendTail(p), { code: "invalid-extension" });
  assert.throws(() => h.extendTail(point(2, { x: NaN })), { code: "invalid-sample" });
  h.append(point(1, { segment: 1 }));
  assert.throws(() => h.extendTail(point(2, { segment: 1 })), { code: "invalid-extension" },
    "a predecessor in an older span cannot replace this span's birth endpoint");
  const candidate = createHistory([point(0), point(1, { x: 20, vx: 5 })]);
  assert.equal(solveRetarded(candidate, receiver, 15, 1).reason, "source-not-subluminal");
  candidate.extendTail(point(10));
  assert.equal(sample(solveRetarded(candidate, receiver, 15, 1)).epoch, 5);
});
test("unpublished metadata breakpoints rewrite only the suffix and preserve the original trajectory", () => {
  const effects = Object.freeze([{ strength: 3 }]);
  const h = createHistory(Array.from({ length: 6 }, (_, i) => point(i / 10, {
    x: 10 + i * i / 100, vx: i / 10, signatureBoost: 0, operation: null, effects,
  })));
  const sealed = h.toArray().filter(p => p.time <= .2);
  const oldPoses = Array.from({ length: 101 }, (_, i) => sampleHistory(h, i / 200));
  const replacement = [.25, .3, .35, .4, .5].map(time => ({
    ...sampleHistory(h, time), signatureBoost: time >= .25 && time < .35 ? 20 : 0,
    operation: time >= .25 && time < .35 ? Object.freeze({ bodyId: "site" }) : null,
  }));
  assert.deepEqual(h.rewriteTailAfter(.2, replacement), { removedSamples: 3, appendedSamples: 5 });
  assert.deepEqual(h.toArray().filter(p => p.time <= .2), sealed);
  for (const old of oldPoses) {
    const now = sampleHistory(h, old.time);
    assert.ok(Math.abs(now.x - old.x) < 1e-12);
    assert.ok(Math.abs(now.vx - old.vx) < 1e-12);
    assert.equal(now.effects, effects);
  }
  assert.equal(sampleHistory(h, .25 - Number.EPSILON).signatureBoost, 0);
  assert.equal(sampleHistory(h, .25).signatureBoost, 20);
  assert.equal(sampleHistory(h, .35).signatureBoost, 0);
  for (const epoch of [.24, .26, .34, .36]) {
    const p = sampleHistory(h, epoch), receivedAt = epoch + p.x / 1000;
    const delivered = sample(solveRetarded(h, receiver, receivedAt, 1000, { tail: "open", fallback: "bracket" }));
    assert.equal(delivered.signatureBoost, epoch >= .25 && epoch < .35 ? 20 : 0);
  }
  const restored = createHistory(h.toArray());
  assert.deepEqual(restored.toArray(), h.toArray());
  assert.equal(restored.at(0).effects, effects);
  restored.rewriteTailAfter(.4, [point(.5, { x: 10.25, vx: .5, effects })]);
  assert.equal(restored.at(-1).time, .5);
});
test("suffix rewrite retains sealed duplicates, damage and layer breakpoints in supplied order", () => {
  const h = createHistory([point(0), point(.1, { marker: "sealed-before" }),
    point(.1, { marker: "sealed-after" }), point(.5)]);
  const replacement = [point(.3, { alive: true }), point(.3, { alive: false }),
    point(.4, { alive: false }), point(.4, { x: 2.5, layer: 1, segment: 1, alive: false }),
    point(.5, { x: 2.5, layer: 1, segment: 1, alive: false })];
  h.rewriteTailAfter(.1, replacement);
  assert.equal(h.length, 8); assert.equal(h.stats().spans, 2);
  assert.equal(sampleHistory(h, .1).marker, "sealed-after");
  assert.equal(sampleHistory(h, .3).alive, false);
  const ray = sample(solveRetarded(h, { ...receiver, layer: 1 }, .475, 100));
  assert.ok(Math.abs(ray.epoch - .45) < timeTolerance(.475));
  assert.equal(ray.x, 2.5); assert.equal(ray.alive, false);
});
test("cutoff metadata phases append right-continuously without replacing body or module prefix records", () => {
  for (const type of ["body", "module"]) {
    const h = createHistory([point(0, { type, signatureBoost: 0, operation: null }),
      point(1, { type, signatureBoost: 0, operation: null, marker: "sealed" }),
      point(2, { type, signatureBoost: 0, operation: null })]);
    const sealed = h.at(1), operation = Object.freeze({ bodyId: "site" });
    const replacement = [point(1, { type, signatureBoost: 20, operation }),
      point(1.5, { type, signatureBoost: 0, operation: null }),
      point(2, { type, signatureBoost: 0, operation: null })];
    assert.deepEqual(h.rewriteTailAfter(1, replacement), { removedSamples: 1, appendedSamples: 3 });
    assert.deepEqual(h.at(1), sealed);
    assert.equal(sampleHistory(h, 1 - Number.EPSILON).signatureBoost, 0);
    assert.equal(sampleHistory(h, 1).signatureBoost, 20);
    assert.equal(sampleHistory(h, 1).operation, operation);
    assert.equal(sample(solveRetarded(h, receiver, 2, 10)).operation, operation);
    assert.equal(sampleHistory(createHistory(h.toArray()), 1).operation, operation);
  }
  const transition = createHistory([point(0), point(1, { marker: "old-layer" }),
    point(1, { x: 2.5, layer: 1, segment: 1, marker: "new-layer" }),
    point(2, { x: 2.5, layer: 1, segment: 1 })]);
  const prefix = transition.toArray().slice(0, 3);
  transition.rewriteTailAfter(1, [point(1, { x: 2.5, layer: 1, segment: 1, signatureBoost: 20 }),
    point(2, { x: 2.5, layer: 1, segment: 1, signatureBoost: 0 })]);
  assert.deepEqual(transition.toArray().slice(0, 3), prefix);
  assert.equal(sample(solveRetarded(transition, { ...receiver, layer: 1 }, 1.25, 10)).signatureBoost, 20);
  assert.equal(sample(solveRetarded(transition, receiver, 2, 10)).marker, "old-layer");
  const unchanged = transition.toArray();
  assert.throws(() => transition.rewriteTailAfter(1, [point(1, { x: 3, layer: 1, segment: 1 })]),
    { code: "discontinuous-duplicate" });
  assert.deepEqual(transition.toArray(), unchanged);
});
test("suffix rewrites reject invalid replacements transactionally and refresh only tail maxima", () => {
  const h = createHistory([point(0), point(1), point(2, { x: 100, vx: 5 })]);
  const before = h.toArray(), bytes = h.stats().numericBytes;
  const cases = [[point(.5)], [point(2), point(1.5, { segment: 1 })],
    [point(2), point(2, { x: 11 })], [point(2, { x: NaN })]];
  for (const points of cases) {
    assert.throws(() => h.rewriteTailAfter(1, points));
    assert.deepEqual(h.toArray(), before);
    assert.equal(h.stats().numericBytes, bytes);
  }
  assert.throws(() => h.rewriteTailAfter(NaN, []), { code: "invalid-rewrite" });
  assert.deepEqual(h.rewriteTailAfter(1, [point(2)]), { removedSamples: 1, appendedSamples: 1 });
  assert.ok(Math.abs(sample(solveRetarded(h, receiver, 11.5, 1)).epoch - 1.5) <= timeTolerance(11.5));
  h.retainFrom(1.25);
  assert.throws(() => h.rewriteTailAfter(1, []), { code: "invalid-rewrite" });
  const reset = createHistory([point(0), point(2), point(0, { segment: 1 })]);
  assert.throws(() => reset.rewriteTailAfter(1, []), { code: "invalid-rewrite" });
  assert.equal(reset.length, 3);
});
test("rewriting across numeric chunks supports truncate, append and complete replacement", () => {
  const h = createHistory(Array.from({ length: 400 }, (_, time) => point(time)));
  const initialBytes = h.stats().numericBytes;
  assert.deepEqual(h.rewriteTailAfter(126, [point(127), point(128, { marker: "new" })]),
    { removedSamples: 273, appendedSamples: 2 });
  assert.equal(h.length, 129); assert.ok(h.stats().numericBytes < initialBytes);
  assert.equal(h.at(125).time, 125); assert.equal(h.at(-1).marker, "new");
  h.append(point(129));
  assert.deepEqual(h.rewriteTailAfter(128, []), { removedSamples: 1, appendedSamples: 0 });
  h.extendTail(point(129));
  assert.equal(h.length, 129); assert.equal(h.at(-1).time, 129);
  assert.deepEqual(h.rewriteTailAfter(-1, []), { removedSamples: 129, appendedSamples: 0 });
  assert.equal(h.stats().numericBytes, 0);
  h.rewriteTailAfter(-1, [point(0), point(1)]);
  assert.equal(sample(solveRetarded(h, receiver, 1.5, 10)).epoch, .5);
  assert.deepEqual(h.rewriteTailAfter(2, [point(3)]), { removedSamples: 0, appendedSamples: 1 });
  assert.deepEqual(h.toArray().map(p => p.time), [0, 1, 3]);
});
test("invalid assumptions fail explicitly, never enter a monotone bisection", () => {
  for (const c of [0, -1, Infinity, NaN]) assert.equal(solveRetarded([point(0)], receiver, 1, c).kind, "unsupported");
  assert.equal(solveRetarded([point(0)], { x: 0, y: 0, vx: 10 }, 1, 10).reason, "receiver-not-subluminal");
  assert.equal(solveRetarded([point(0, { vx: 10 }), point(1, { vx: 10 })], receiver, 1, 10).reason, "source-not-subluminal");
  assert.equal(solveRetarded([point(0), point(1, { x: 30 })], receiver, 1, 10).reason, "source-not-subluminal");
  assert.equal(solveRetarded([point(0), point(0, { x: 11 })], receiver, 1, 10).reason, "discontinuous-duplicate");
  assert.throws(() => createHistory([point(2), point(1)]), { code: "time-order" });
  assert.throws(() => createHistory([point(0, { x: NaN })]), { code: "invalid-sample" });
  const h = createHistory([point(0), point(1, { x: 15, vx: 5 })]);
  h.replaceTail(point(1));
  assert.ok(Math.abs(sample(solveRetarded(h, receiver, 5.5, 2)).epoch - .5) <= timeTolerance(5.5),
    "tail maxima are replaced, not retained");
});
test("seeded causal roots agree with a 64-step independent oracle and spatial tolerance", () => {
  let seed = 73129;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const stats = {};
  for (let fixture = 0; fixture < 600; fixture++) {
    const c = fixture % 2 ? 299792.458 : 80, points = [];
    let time = 0, x = random() * 1000, y = random() * 1000;
    for (let i = 0; i < 32; i++) {
      const dt = .1 + random() * 2, vx = (random() - .5) * c * .3, vy = (random() - .5) * c * .3;
      points.push(point(time, { x, y, vx, vy, marker: i }));
      x += vx * dt; y += vy * dt; time += dt;
    }
    const rx = { x: random() * 1000, y: random() * 1000 }, epoch = points.at(-1).time * (.1 + random() * .8);
    let index = 0;
    while (points[index + 1].time <= epoch) index++;
    const a = points[index], b = points[index + 1], f = (epoch - a.time) / (b.time - a.time);
    const expected = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    const at = epoch + Math.hypot(expected.x - rx.x, expected.y - rx.y) / c;
    const h = fixture % 2 ? createHistory(points) : { length: points.length, at: i => points[i] };
    const got = sample(solveRetarded(h, rx, at, c, { fallback: "bracket", stats }));
    const tolerance = timeTolerance(at, epoch);
    assert.ok(Math.abs(got.epoch - oracle(points, at, c, rx)) <= tolerance, "fixture " + fixture);
    const spatialTolerance = c * .3 * tolerance + 32 * Number.EPSILON * Math.max(1, Math.abs(expected.x), Math.abs(expected.y));
    assert.ok(Math.abs(got.x - expected.x) <= spatialTolerance);
    assert.ok(Math.abs(got.y - expected.y) <= spatialTolerance);
    assert.equal(got.marker, index);
  }
  assert.equal(stats.materializations, 600);
  assert.equal(stats.fallbackSolves || 0, 0, "ordinary fixtures use analytic math");
  assert.ok(stats.bracketComparisons <= 600 * 5);
});
test("large epochs and near-light-speed trajectories retain causal roots", () => {
  for (const base of [0, 1e6, 1e12]) for (const fraction of [.5, 1 - 1e-12]) {
    const c = 100, vx = c * fraction, epoch = base + 42;
    const points = [point(base, { x: 1000, vx }), point(base + 100, { x: 1000 + vx * 100, vx })];
    const at = epoch + (1000 + vx * 42) / c;
    const got = sample(solveRetarded(createHistory(points), receiver, at, c, { fallback: "bracket" }));
    assert.ok(Math.abs(got.epoch - epoch) <= timeTolerance(at, epoch));
    assert.ok(Math.abs(got.residual) <= timeTolerance(at, epoch));
  }
  const c = 1, speed = 1 - 1e-12;
  const approaching = [point(0, { x: 100, vx: -speed }), point(100, { x: 100 - speed * 100, vx: -speed })];
  const got = sample(solveRetarded(createHistory(approaching), receiver, 100 + 5e-11, c, { fallback: "bracket" }));
  assert.ok(got.epoch >= 0 && got.epoch <= 100);
  assert.ok(Math.abs(got.residual) <= 1e-11, "ill-conditioned approach is residual-validated");
});
test("coincident receive-epoch root and moving receiver use the given receipt position", () => {
  const points = [point(0, { x: -1, vx: 1 }), point(2, { x: 1, vx: 1 })];
  assert.equal(sample(solveRetarded(points, { x: 0, y: 0, vx: -2 }, 1, 10)).epoch, 1);
  assert.equal(sample(solveRetarded(points, { x: 0, y: 0 }, 1, 10)).epoch, 1);
});
test("owned queries do not rescan input and use one output materialization", () => {
  let reads = 0;
  const points = Array.from({ length: 1024 }, (_, time) => {
    const p = point(time);
    return new Proxy(p, { get(target, key) { reads++; return target[key]; } });
  });
  const h = createHistory(points), stats = {};
  reads = 0;
  const got = sample(solveRetarded(h, receiver, 500.5, 10, { stats }));
  assert.equal(got.epoch, 499.5); assert.equal(reads, 0);
  assert.ok(stats.bracketComparisons <= 10);
  assert.ok(stats.positionEvaluations < 20);
  assert.equal(stats.materializations, 1);
});
test("timeAt matches at indexing, signed epochs, negative indices and invalid inputs", () => {
  const h = createHistory([-0, 1, 1, 2, 3, 4].map(time => point(time)));
  const indices = [-100, -7, -6, -5, -2, -1, -0, 0, 1, 2, 5, 6, 100,
    .5, NaN, Infinity, -Infinity, "0", null, undefined, 0n, {}, Symbol("index")];
  for (const index of indices) assert.ok(Object.is(h.timeAt(index), h.at(index)?.time));
  assert.ok(Object.is(h.timeAt(0), -0));
  assert.equal(createHistory().timeAt(0), undefined);
  assert.equal(createHistory().timeAt(-1), undefined);
});
test("timeAt follows fragmented retention, tail mutation, rewrite and checkpoint reconstruction", () => {
  const h = createHistory([point(0), point(1), point(2), point(10, { segment: 1 }),
    point(11, { segment: 1 }), point(0, { segment: 2 }), point(1, { segment: 2 }),
    point(12, { segment: 3 }), point(13, { segment: 3 })]);
  const check = expected => {
    assert.deepEqual(Array.from({ length: h.length }, (_, index) => h.timeAt(index)), expected);
    for (let index = -h.length; index < h.length; index++) assert.equal(h.timeAt(index), h.at(index).time);
  };
  h.retainFrom(1.5);
  check([1, 2, 10, 11, 12, 13]);
  h.extendTail(point(14, { segment: 3 }));
  h.replaceTail(point(14, { segment: 3, marker: "replaced" }));
  h.append(point(15, { segment: 3 }));
  check([1, 2, 10, 11, 12, 14, 15]);
  h.rewriteTailAfter(12, [point(12, { segment: 3, marker: "after" }),
    point(13, { segment: 3 }), point(16, { segment: 3 })]);
  check([1, 2, 10, 11, 12, 12, 13, 16]);
  h.retainFrom(12.5);
  check([12, 13, 16]);
  const restored = createHistory(h.toArray());
  assert.deepEqual(Array.from({ length: restored.length }, (_, index) => restored.timeAt(index)), [12, 13, 16]);
  h.retainFrom(100);
  check([]);
  h.append(point(100));
  check([100]);
});
test("timeAt reads one numeric lane with zero metadata copies, metadata reads or input reads", () => {
  const fs = require("node:fs"), vm = require("node:vm"), path = require("node:path");
  let source = fs.readFileSync(path.join(__dirname, "..", "signal-history.js"), "utf8");
  const context = { copyPointCalls: 0, metadataReads: 0, scalarReads: 0 };
  for (const [signature, counter] of [["function copyPoint(state, index) {", "copyPointCalls"],
    ["function metadata(state, index) {", "metadataReads"], ["function read(state, index, field) {", "scalarReads"]]) {
    assert.equal(source.indexOf(signature), source.lastIndexOf(signature));
    assert.ok(source.includes(signature));
    source = source.replace(signature, signature + ` ${counter}++;`);
  }
  vm.runInNewContext(source, context);
  let inputReads = 0;
  const points = Array.from({ length: 1024 }, (_, time) =>
    new Proxy(point(time, { segment: time % 2, effects: Object.freeze([{ strength: 3 }]) }), {
      get(target, key) { inputReads++; return target[key]; },
    }));
  const h = context.SignalHistory.createHistory(points);
  context.copyPointCalls = context.metadataReads = context.scalarReads = inputReads = 0;
  for (let index = 0; index < h.length; index++) assert.equal(h.timeAt(index), index);
  assert.equal(h.timeAt(h.length), undefined);
  assert.equal(context.scalarReads, 1024, "one lane read even with 1024 fragmented continuity spans");
  assert.equal(context.copyPointCalls, 0);
  assert.equal(context.metadataReads, 0);
  assert.equal(inputReads, 0);
  const at = h.at(-1);
  assert.equal(at.time, 1023);
  assert.equal(context.copyPointCalls, 1, "at still performs its original independent top-level copy");
  assert.equal(context.metadataReads, 0, "owned materialization reads its one block directly");
  assert.equal(context.scalarReads, 1024, "owned materialization does not repeat scalar block lookups");
  assert.equal(at.effects, points[1023].effects, "nested metadata remains shared, not deep-cloned");
});
test("requested numeric fallback searches only the selected bracket", () => {
  const h = createHistory(Array.from({ length: 1024 }, (_, time) => point(time)));
  const sqrt = Math.sqrt;
  let result, stats = {};
  try {
    Math.sqrt = value => sqrt(value) + 100;
    assert.equal(solveRetarded(h, receiver, 500.5, 10).reason, "numeric-residual");
    result = solveRetarded(h, receiver, 500.5, 10, { fallback: "bracket", stats });
  } finally { Math.sqrt = sqrt; }
  assert.equal(sample(result).epoch, 499.5);
  assert.equal(result.method, "bracket-fallback");
  assert.ok(stats.fallbackIterations <= 64);
  assert.ok(stats.bracketComparisons <= 10, "no history search inside fallback iterations");
  assert.equal(stats.historySearches || 0, 0);
});
test("retained earlier gaps do not hide an independently known later root", () => {
  const h = createHistory([point(0, { x: 300 }), point(10, { x: 300 }),
    point(20, { segment: 1, x: 0 }), point(30, { segment: 1, x: 0 })]);
  h.retainFrom(5.5);
  assert.equal(sample(solveRetarded(h, receiver, 25, 10)).epoch, 25);
});
test("analytic change stays inside the legacy 32-step error envelope", () => {
  const points = [point(0, { x: 100, vx: .2 }), point(3600, { x: 820, vx: .2 })];
  const at = 1234.567, c = 80;
  let lo = 0, hi = at;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (mid + (100 + .2 * mid) / c > at) hi = mid; else lo = mid;
  }
  const got = sample(solveRetarded(createHistory(points), receiver, at, c));
  assert.ok(Math.abs(got.epoch - (lo + hi) / 2) <= at / 2 ** 33 + timeTolerance(at));
  assert.ok(Math.abs(got.epoch - (at - 100 / c) / (1 + .2 / c)) <= timeTolerance(at));
});
