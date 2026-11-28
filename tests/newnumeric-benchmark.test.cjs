"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { createHistory, solveRetarded } = require("../signal-history.js");
const { createEphemeris } = require("../celestial-ephemeris.js");
test("bounded paired numeric microbenchmark", { skip: process.env.NUMERIC_BENCH !== "1" }, () => {
  const baseline = require("../combat-model.js").retardedSample;
  const started = performance.now(), deadline = started + 20000;
  const raw = Array.from({ length: 8 }, (_, source) => Array.from({ length: 256 }, (_, i) =>
    ({ time: i * 2, x: 20 + source * 10 + i * (source + 1) * .1, y: 20 + source,
      vx: (source + 1) * .05, vy: 0, marker: source })));
  const histories = raw.map(createHistory), receiver = { x: 500, y: 50 }, queries = 8000;
  const run = (kind, count) => {
    const start = performance.now();
    let checksum = 0;
    for (let i = 0; i < count; i++) {
      if (!(i % 64)) assert.ok(performance.now() < deadline, "20-second benchmark budget exceeded");
      const at = 50 + i % 350, index = i % 8;
      const result = kind === "legacy" ? baseline(raw[index], receiver, at, 80) :
        solveRetarded(histories[index], receiver, at, 80, { tail: "open", fallback: "bracket" }).sample;
      assert.ok(result);
      checksum += result.epoch;
    }
    return { ms: performance.now() - start, checksum };
  };
  run("legacy", queries); run("analytic", queries);
  const paired = [];
  for (let round = 0; round < 3; round++) {
    const results = {};
    for (const kind of round % 2 ? ["analytic", "legacy"] : ["legacy", "analytic"]) results[kind] = run(kind, queries);
    assert.ok(Math.abs(results.legacy.checksum - results.analytic.checksum) <= queries * 510 / 2 ** 32);
    paired.push({ legacyMs: results.legacy.ms, analyticMs: results.analytic.ms });
  }
  const bodies = [{ id: "root", radius: 100000, mu: 2e10, parentId: null }];
  for (let i = 0; i < 11; i++) bodies.push({ id: "body" + i, parentId: i < 4 ? "root" : "body" + i % 4,
    radius: 100 + i, mu: 1000, orbitRadius: 20000 + i * 300000, period: 200000 + i * 1000, phase: i, direction: 1 });
  let legacyTrigEvaluations = 0;
  function pose(id, time) {
    const b = bodies.find(row => row.id === id);
    if (!b.parentId) return { x: 0, y: 0, vx: 0, vy: 0 };
    const p = pose(b.parentId, time), n = 2 * Math.PI / b.period * b.direction, a = b.phase + n * time;
    legacyTrigEvaluations += 4;
    return { x: p.x + b.orbitRadius * Math.cos(a), y: p.y + b.orbitRadius * Math.sin(a),
      vx: p.vx - b.orbitRadius * n * Math.sin(a), vy: p.vy + b.orbitRadius * n * Math.cos(a) };
  }
  function gravity(state, time) {
    let x = 0, y = 0;
    for (const body of bodies) {
      const p = pose(body.id, time), dx = p.x - state.x, dy = p.y - state.y;
      const r = Math.max(body.radius, Math.hypot(dx, dy)), factor = body.mu / r ** 3;
      x += dx * factor; y += dy * factor;
    }
    return { x, y };
  }
  const ephemeris = createEphemeris(bodies), ephemerisResults = {};
  for (const kind of ["legacy", "cached"]) {
    const start = performance.now();
    let checksum = 0;
    for (let step = 0; step < 100; step++) {
      assert.ok(performance.now() < deadline);
      for (let ship = 0; ship < 8; ship++) for (const offset of [0, .25, .25, .5]) {
        const state = { x: 3e6 + ship, y: 1e6 }, time = step * .5 + offset;
        const g = kind === "legacy" ? gravity(state, time) : ephemeris.gravity(state, time);
        checksum += g.x + g.y;
      }
    }
    ephemerisResults[kind] = { ms: performance.now() - start, checksum };
  }
  assert.equal(ephemerisResults.legacy.checksum, ephemerisResults.cached.checksum);
  const totals = {};
  for (const history of histories) for (const [key, value] of Object.entries(history.stats()))
    if (typeof value === "number" && Number.isFinite(value)) totals[key] = (totals[key] || 0) + value;
  assert.equal(totals.fallbackSolves || 0, 0);
  assert.equal(ephemeris.stats().epochComputations, 201);
  console.log(JSON.stringify({ numericMicrobenchmark: { queriesPerPair: queries, paired, historyMetrics: totals,
    ephemeris: ephemerisResults, legacyTrigEvaluations, ephemerisMetrics: ephemeris.stats(),
    totalMs: performance.now() - started } }));
  assert.ok(performance.now() - started < 25000);
});
