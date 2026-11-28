"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), Combat = require("../combat-model.js");
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
// Original materializing light-cone solve is the exact-output oracle.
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
  if ((history[0].segment ?? 0) !== (history.at(-1).segment ?? 0) ||
    (history[0].layer ?? 0) !== (history.at(-1).layer ?? 0)) {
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
test("scalar residual sampling is bit-exact across layer, segment and endpoint brackets without mutating history", () => {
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
        assert.deepEqual(Combat.retardedSample(history, receiver, at, 100), originalRetarded(history, receiver, at, 100));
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
    assert.deepEqual(Combat.retardedSample(history, receiver, at, 100), originalRetarded(history, receiver, at, 100));
  }
  history[1] = { ...history[1], x: 80, groupId: "child" };
  const sample = Combat.retardedSample(history, receiver, 15, 100);
  assert.deepEqual(sample, originalRetarded(history, receiver, 15, 100));
  sample.x = -999; sample.groupId = "modified";
  assert.deepEqual(Combat.retardedSample(history, receiver, 15, 100), originalRetarded(history, receiver, 15, 100));
});
