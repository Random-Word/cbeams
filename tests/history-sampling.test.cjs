"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), Combat = require("../combat-model.js");
const { assertCausalSamplesClose } = require("./helpers/causal-samples.cjs");
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
// Materializing bisection is an independent reference at the old solver's precision.
function originalSample(history, time) {
  if (!history.length || time < history[0].time - 1e-9 || time > history.at(-1).time + 1e-9) return null;
  let lo = 0, hi = history.length - 1;
  while (lo + 1 < hi) { const m = (lo + hi) >>> 1; if (history[m].time <= time) lo = m; else hi = m; }
  const a = history[lo], b = history[hi], f = b.time === a.time ? 0 : clamp((time - a.time) / (b.time - a.time), 0, 1);
  if ((a.layer ?? 0) !== (b.layer ?? 0) || (a.segment ?? 0) !== (b.segment ?? 0))
    return time >= b.time - 1e-12 ? { ...b, time } : time <= a.time + 1e-12 ? { ...a, time } : null;
  const out = { ...(f >= 1 - 1e-12 ? b : a), time };
  for (const k of ["x", "y", "vx", "vy"]) out[k] = a[k] + (b[k] - a[k]) * f;
  return out;
}
function originalRetarded(history, receiver, receivedAt, c) {
  if (!history.length) return null;
  if (history.some(row => (history[0].segment ?? 0) !== (row.segment ?? 0) ||
    (history[0].layer ?? 0) !== (row.layer ?? 0))) {
    let start = 0, latest = null;
    for (let i = 1; i <= history.length; i++) {
      if (i < history.length && (history[i].segment ?? 0) === (history[start].segment ?? 0) &&
        (history[i].layer ?? 0) === (history[start].layer ?? 0)) continue;
      if ((history[start].layer ?? 0) === (receiver.layer ?? 0)) {
        const sample = originalRetarded(history.slice(start, i), receiver, receivedAt, c);
        if (sample && (!latest || sample.epoch > latest.epoch)) latest = sample;
      }
      start = i;
    }
    return latest;
  }
  if ((history[0].layer ?? 0) !== (receiver.layer ?? 0)) return null;
  const residual = t => { const s = originalSample(history, t); return s ? t + Math.hypot(s.x - receiver.x, s.y - receiver.y) / c - receivedAt : Infinity; };
  let lo = history[0].time, hi = Math.min(receivedAt, history.at(-1).time);
  if (hi < lo || residual(lo) > 1e-8 || residual(hi) < -1e-8) return null;
  for (let i = 0; i < 32; i++) { const mid = (lo + hi) / 2; if (residual(mid) > 0) hi = mid; else lo = mid; }
  const time = (lo + hi) / 2, s = originalSample(history, time);
  return { ...s, epoch: time, delay: receivedAt - time, residual: residual(time) };
}
function freeze(value) {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
test("indexed sampling agrees with bisection across layer, segment and endpoint brackets without mutating history", () => {
  let seed = 731;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let fixture = 0; fixture < 120; fixture++) {
    const count = fixture % 31, history = [];
    for (let i = 0; i < count; i++) history.push({ time: i * .75,
      x: random() * 100, y: random() * 100, vx: random(), vy: random(),
      layer: fixture % 3 === 0 ? Math.floor(i / 5) % 3 : 0,
      segment: fixture % 4 === 0 ? Math.floor(i / 4) : 0,
      alive: i < 20, groupId: i < 10 ? "parent" : "child", modules: [{ id: "persistent", hp: i }],
      effects: [{ heading: random() }], signature: random() });
    freeze(history);
    const before = JSON.stringify(history);
    for (const layer of [0, 1, 2]) {
      const receiver = { x: random() * 100, y: random() * 100, layer };
      for (const at of [-1, 0, .75, 5, 10, 20, 30]) {
        assertCausalSamplesClose(Combat.retardedSample(history, receiver, at, 100), originalRetarded(history, receiver, at, 100), 1e-6);
        assert.deepEqual(Combat.sampleHistory(history, at), originalSample(history, at));
      }
    }
    assert.equal(JSON.stringify(history), before);
  }
  const history = freeze([0, 1, 1, 2].map((time, i) => ({ time, x: i, y: -i, vx: 0, vy: 0 })));
  for (const at of [-1e-9, -1e-10, 0, 1 - 1e-12, 1, 1 + 1e-12, 2, 2 + 1e-10, 2 + 1e-9])
    assert.deepEqual(Combat.sampleHistory(history, at), originalSample(history, at));
});
test("receiver/time changes and replaced same-epoch topology are independently sampled with no cached aliases", () => {
  const history = [0, 10, 20].map(time => ({ time, x: time, y: 0, vx: 1, vy: 0, groupId: "parent" }));
  const receiver = { x: 100, y: 0 };
  for (const at of [5, 15, 15, 20]) {
    receiver.x += 10;
    assertCausalSamplesClose(Combat.retardedSample(history, receiver, at, 100), originalRetarded(history, receiver, at, 100));
  }
  history[2] = { ...history[2], x: 80, groupId: "child" };
  const sample = Combat.retardedSample(history, receiver, 19, 100);
  assertCausalSamplesClose(sample, originalRetarded(history, receiver, 19, 100));
  sample.x = -999; sample.groupId = "modified";
  assertCausalSamplesClose(Combat.retardedSample(history, receiver, 19, 100), originalRetarded(history, receiver, 19, 100));
});

test("indexed linear cones resolve both gateway limits, a layer revisit, and duplicate epochs", () => {
  const c = 300000, row = (time, x, y, layer, segment, marker) =>
    Object.freeze({ time, x, y, vx: 4, vy: -2, layer, segment, marker });
  const history = [
    row(0, 10000, 2000, 0, 0, "old"), row(1000, 14000, 0, 0, 0, "departure"),
    row(1000, 70000, 500, 1, 1, "arrival"), row(1200, 70800, 100, 1, 1, "prior emission state"),
    row(1200, 70800, 100, 1, 1, "new emission state"), row(1500, 72000, -500, 1, 1, "exit"),
    row(1500, 30000, 1000, 0, 0, "revisit"), row(2100, 32400, -200, 0, 0, "tail"),
  ];
  const receiver = { x: 2000, y: 1200, layer: 0 };
  function check(epoch, x, y, layer, marker) {
    const at = epoch + Math.hypot(x - receiver.x, y - receiver.y) / c;
    const sample = Combat.retardedSample(history, { ...receiver, layer }, at, c);
    assert.ok(sample, `No ${layer}-layer emission at ${epoch}`);
    assert.ok(Math.abs(sample.epoch - epoch) < 1e-9);
    assert.ok(Math.hypot(sample.x - x, sample.y - y) < 1e-8);
    assert.ok(Math.abs(sample.epoch + Math.hypot(sample.x - receiver.x, sample.y - receiver.y) / c - at) < 1e-9);
    assert.equal(sample.marker, marker);
  }
  check(250, 11000, 1500, 0, "old");
  check(1000, 14000, 0, 0, "departure");
  check(1000, 70000, 500, 1, "arrival");
  check(1200, 70800, 100, 1, "new emission state");
  check(1500, 72000, -500, 1, "exit");
  check(2100, 32400, -200, 0, "tail");
  assert.equal(Combat.retardedSample(history, receiver, 1200, c), null, "never connects different continuity spans");
  const start = Math.hypot(10000 - receiver.x, 2000 - receiver.y) / c;
  assert.equal(Combat.retardedSample(history, receiver, start - 5e-9, c).epoch, 0);
  assert.equal(Combat.retardedSample(history, receiver, start - 2e-8, c), null);
  const end = 2100 + Math.hypot(32400 - receiver.x, -200 - receiver.y) / c;
  assert.equal(Combat.retardedSample(history, receiver, end + 5e-9, c).epoch, 2100);
  assert.equal(Combat.retardedSample(history, receiver, end + 2e-8, c), null);
  history.push(row(2500, 80000, 500, 2, 2, "appended"));
  check(2500, 80000, 500, 2, "appended");
  history[history.length - 1] = row(2500, 80000, 500, 1, 2, "replacement");
  assert.equal(Combat.retardedSample(history, { ...receiver, layer: 2 }, 2500.3, c), null);
  check(2500, 80000, 500, 1, "replacement");
  history.splice(0, 2);
  assert.equal(Combat.retardedSample(history, receiver, 250, c), null, "trim invalidates old indices");
  check(1200, 70800, 100, 1, "new emission state");
});

test("a near-light-speed segment resolves its bracket without extrapolation", () => {
  const vx = 1 - 2e-13;
  const history = [0, 10000].map(time => ({ time, x: 10 + time * vx, y: 0, vx, vy: 0 }));
  const epoch = 9000.5, at = epoch + 10 + epoch * vx;
  const sample = Combat.retardedSample(history, { x: 0, y: 0 }, at, 1);
  assert.ok(Math.abs(sample.epoch - epoch) < 1e-9);
  assert.ok(Math.abs(sample.epoch + sample.x - at) < 1e-9);
});

test("overlapping arrivals across a same-layer discontinuity use the latest emission", () => {
  const row = (time, x, segment) => ({ time, x, y: 0, vx: 0, vy: 0, segment });
  const history = [row(0, 100, 0), row(10, 100, 0), row(10, 0, 1), row(20, 0, 1)];
  const sample = Combat.retardedSample(history, { x: 0, y: 0 }, 10.5, 100);
  assert.equal(sample.epoch, 10.5);
  assert.equal(sample.segment, 1);
});
