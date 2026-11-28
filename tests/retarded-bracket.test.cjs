"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const actual = require("../combat-model.js").retardedSample;
const { hashJSON } = require("../json-hash.cjs");
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
// Keep the pre-memo locator, interpolation and split/tie behavior as the differential oracle.
function sample(history, time, receiver, receivedAt, c) {
  if (!history.length || time < history[0].time - 1e-9 || time > history[history.length - 1].time + 1e-9)
    return receiver ? Infinity : null;
  let lo = 0, hi = history.length - 1;
  while (lo + 1 < hi) { const m = (lo + hi) >>> 1; if (history[m].time <= time) lo = m; else hi = m; }
  const a = history[lo], b = history[hi], f = b.time === a.time ? 0 : clamp((time - a.time) / (b.time - a.time), 0, 1);
  if ((a.layer ?? 0) !== (b.layer ?? 0) || (a.segment ?? 0) !== (b.segment ?? 0)) {
    const endpoint = time >= b.time - 1e-12 ? b : time <= a.time + 1e-12 ? a : null;
    return receiver ? endpoint ? time + Math.hypot(endpoint.x - receiver.x, endpoint.y - receiver.y) / c - receivedAt : Infinity :
      endpoint ? { ...endpoint, time } : null;
  }
  if (receiver) return time + Math.hypot(a.x + (b.x - a.x) * f - receiver.x,
    a.y + (b.y - a.y) * f - receiver.y) / c - receivedAt;
  const out = { ...(f >= 1 - 1e-12 ? b : a), time };
  for (const k of ["x", "y", "vx", "vy"]) out[k] = a[k] + (b[k] - a[k]) * f;
  return out;
}
function reference(history, receiver, receivedAt, c) {
  if (!history.length) return null;
  if ((history[0].segment ?? 0) !== (history.at(-1).segment ?? 0) ||
      (history[0].layer ?? 0) !== (history.at(-1).layer ?? 0)) {
    let start = 0, latest = null;
    for (let i = 1; i <= history.length; i++) {
      if (i < history.length && (history[i].segment ?? 0) === (history[start].segment ?? 0) &&
          (history[i].layer ?? 0) === (history[start].layer ?? 0)) continue;
      if ((history[start].layer ?? 0) === (receiver.layer ?? 0)) {
        const value = reference(history.slice(start, i), receiver, receivedAt, c);
        if (value && (!latest || value.epoch > latest.epoch)) latest = value;
      }
      start = i;
    }
    return latest;
  }
  if ((history[0].layer ?? 0) !== (receiver.layer ?? 0)) return null;
  const residual = t => sample(history, t, receiver, receivedAt, c);
  let lo = history[0].time, hi = Math.min(receivedAt, history[history.length - 1].time);
  if (hi < lo || residual(lo) > 1e-8 || residual(hi) < -1e-8) return null;
  for (let i = 0; i < 32; i++) { const mid = (lo + hi) / 2; if (residual(mid) > 0) hi = mid; else lo = mid; }
  const time = (lo + hi) / 2, value = sample(history, time);
  return { ...value, epoch: time, delay: receivedAt - time, residual: residual(time) };
}
const point = (time, marker, layer = 0, segment = 0) =>
  ({ time, marker, layer, segment, x: 10 + time, y: 0, vx: 1, vy: -0 });
test("retarded history preserves exact endpoints, duplicate epochs, segment gaps and equal-epoch ties", () => {
  const histories = [[], [point(0, "only")],
    [point(0, "a"), point(0, "b"), point(1, "c"), point(1, "d")],
    [point(0, "a"), point(1, "b"), point(1, "c"), point(2, "d")],
    [point(0, "a"), point(1, "b", 1, 1), point(2, "c", 0, 2)],
    [point(0, "a"), point(1, "b"), point(2, "c", 0, 1), point(3, "d", 0, 1), point(4, "e")],
    [point(0, "a"), point(1, "b", 0, 1), point(1, "c", 0, 2), point(2, "d", 0, 2)],
    [point(0, "first"), point(1, "first-end"), point(0, "second", 0, 1), point(1, "second-end", 0, 1)],
    [point(1e12, "large-a"), point(1e12 + .25, "large-b"), point(1e12 + .25, "large-c"), point(1e12 + 1, "large-d")],
    [point(0, "a"), { ...point(0, "duplicate"), x: 20 }, point(1, "end")]];
  for (const history of histories) for (const layer of [0, 1]) for (const time of
    [-1, 0, .5, 1, 1 - 1e-12, 1 + 1e-12, 2, 3, 10,
      ...history.flatMap(p => { const at = p.time + Math.hypot(p.x, p.y) / 10;
        return [at, at - Number.EPSILON * Math.max(1, at), at + Number.EPSILON * Math.max(1, at)]; })]) {
    const receiver = { x: 0, y: 0, layer };
    assert.deepEqual(actual(history, receiver, time, 10), reference(history, receiver, time, 10));
  }
});
test("retarded history remains exact after receiver/history edits and matches reference output hashes", () => {
  let seed = 73129;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const outputs = [], expected = [];
  for (let run = 0; run < 3000; run++) {
    let time = -random(), layer = 0, segment = 0;
    const history = Array.from({ length: 1 + Math.floor(random() * 48) }, (_, index) => {
      if (random() > .3) time += random() * 5;
      if (random() < .08) { layer = 1 - layer; segment++; }
      return { ...point(time, index, layer, segment), x: random() * 40 - 20, y: random() * 40 - 20 };
    });
    const receiver = { x: random() * 20, y: random() * 20, layer: random() < .8 ? 0 : 1 };
    const at = random() * (time + 50), c = 1 + random() * 50;
    for (let edit = 0; edit < 2; edit++) {
      const got = actual(history, receiver, at, c), want = reference(history, receiver, at, c);
      assert.deepEqual(got, want, "seeded case " + run);
      outputs.push(got); expected.push(want);
      receiver.x += 1; history[history.length - 1].x += 2;
    }
  }
  assert.equal(hashJSON(outputs), hashJSON(expected));
});
test("cached search paths preserve legacy bisection on revisited and duplicate partitions", () => {
  const { createHistory } = require("../ordinary-history.js");
  let seed = 173;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let run = 0; run < 400; run++) {
    const rows = Array.from({ length: 270 }, (_, i) => ({
      ...point(Math.floor(i / 3) / 2, i), x: random() * 40, y: random() * 40,
    }));
    for (let i = 1; i < rows.length - 1; i++)
      if (random() < .1) rows[i].time -= 2 * random();
    const packed = createHistory(rows), receiver = { x: 10, y: -3, layer: 0 };
    for (const time of [.1, 1, 15, 30, 45, 50]) {
      const expected = reference(rows, receiver, time, 100);
      assert.deepEqual(actual(rows, receiver, time, 100), expected, "array " + run);
      assert.deepEqual(actual(packed, receiver, time, 100), expected, "packed " + run);
    }
    packed.lightConeResidual(30, 10, -3, 31, 100);
    packed.replaceTail({ ...rows.at(-1), time: 50, x: -0 });
    rows[rows.length - 1] = { ...rows.at(-1), time: 50, x: -0 };
    packed.retainFrom(40);
    let cut = 0; while (cut + 1 < rows.length && rows[cut + 1].time < 40) cut++;
    assert.deepEqual(actual(packed, receiver, 50, 100), reference(rows.slice(cut), receiver, 50, 100));
  }
});
