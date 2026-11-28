"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const SensorModel = require("../sensor-model.js");

const config = overrides => ({
  c: 100,
  maxSpeed: 6,
  horizon: 120,
  cadence: 8,
  noiseDegrees: 3,
  seed: 1573,
  ...overrides,
});

function bank(states) {
  return {
    count: states.length,
    x: Float64Array.from(states, state => state[0]),
    y: Float64Array.from(states, state => state[1]),
    vx: Float64Array.from(states, state => state[2] ?? 0),
    vy: Float64Array.from(states, state => state[3] ?? 0),
  };
}

function observation(id, sensorId, bearing, overrides = {}) {
  return {
    id,
    sensorId,
    receivedAt: 10,
    availableAt: 10,
    sensorX: 0,
    sensorY: 0,
    bearing,
    sigma: 0.1,
    ...overrides,
  };
}

function sum(values) {
  return Array.from(values).reduce((total, value) => total + value, 0);
}

test("retarded time matches stationary and moving direct-path geometry", () => {
  const stationary = SensorModel.retardedTime(3, 4, 0, 0, 0, 0, 10, 10);
  assert.ok(Math.abs(stationary - 9.5) < 1e-12);

  const emittedAt = SensorModel.retardedTime(0, 0, 2, 0, 10, 0, 10, 10);
  assert.ok(Math.abs(emittedAt - (10 - 10 / 12)) < 1e-12);
  const sourceAtEmission = 2 * emittedAt;
  const traveled = 10 * (10 - emittedAt);
  assert.ok(Math.abs(traveled - Math.abs(sourceAtEmission - 10)) < 1e-10);
});

test("retarded time remains stable near the light-speed boundary", () => {
  const c = 16;
  const vx = -c * (1 - 1e-9);
  const emittedAt = SensorModel.retardedTime(1, 0, vx, 0, 0, 0, 0, c);
  const expectedTravelTime = 1 / (c + vx);
  assert.ok(Number.isFinite(emittedAt));
  assert.ok(Math.abs(-emittedAt - expectedTravelTime) / expectedTravelTime < 1e-8);
  assert.throws(
    () => SensorModel.retardedTime(1, 0, c, 0, 0, 0, 0, c),
    /sub-light velocity/i,
  );
});

test("angle wrapping returns the principal signed angular difference", () => {
  assert.ok(Math.abs(SensorModel.wrapAngle(2 * Math.PI + 0.25) - 0.25) < 1e-12);
  assert.ok(Math.abs(SensorModel.wrapAngle(-2 * Math.PI - 0.5) + 0.5) < 1e-12);
  assert.ok(Math.abs(Math.abs(SensorModel.wrapAngle(3 * Math.PI)) - Math.PI) < 1e-12);
});

test("generated noise is deterministic per sensor and observations expose no truth fields", () => {
  const modelConfig = config({ c: 16, maxSpeed: 6, horizon: 32, cadence: 8, seed: 23 });
  const sensors = [
    { id: "A", x: -15, y: 0, delay: 0 },
    { id: "B", x: 15, y: 0, delay: 2 },
  ];
  const source = { x: 0, y: -4, vx: 1, vy: 0.5 };
  const forward = SensorModel.generateObservations(source, sensors, modelConfig);
  const reversed = SensorModel.generateObservations(source, [...sensors].reverse(), modelConfig);
  assert.deepEqual(forward, reversed);
  assert.deepEqual(
    SensorModel.generateObservations(source, sensors, modelConfig),
    forward,
  );
  assert.ok(forward.length > 0);
  const publicFields = [
    "id", "sensorId", "receivedAt", "availableAt",
    "sensorX", "sensorY", "bearing", "sigma",
  ];
  for (const item of forward) {
    assert.deepEqual(Object.keys(item).sort(), [...publicFields].sort());
    assert.equal(Object.hasOwn(item, "source"), false);
    assert.equal(Object.hasOwn(item, "entityId"), false);
  }
});

test("a report cannot affect inference before its delivery time", () => {
  const hypotheses = bank([[10, 0], [0, 10], [10, 10]]);
  const report = observation("A:2", "A", Math.PI / 2, {
    receivedAt: 2,
    availableAt: 20,
    sigma: 0.1,
  });
  const cache = SensorModel.buildCache(hypotheses, [report], config());

  const beforeDelivery = SensorModel.infer(cache, ["A"], 19);
  assert.deepEqual(Array.from(beforeDelivery.weights), [1 / 3, 1 / 3, 1 / 3]);

  const atDelivery = SensorModel.infer(cache, ["A"], 20);
  assert.ok(atDelivery.weights[1] > atDelivery.weights[0]);
  assert.equal(atDelivery.count, 1);
});

test("known source birth time is a hard constraint, unlike a noisy bearing", () => {
  const hypotheses = bank([[-20, 0], [10, 0], [0, 10]]);
  const report = observation("A:1", "A", Math.PI, {
    receivedAt: 1,
    availableAt: 1,
    sigma: 0.1,
  });
  const cache = SensorModel.buildCache(hypotheses, [report], config({ c: 10 }));
  const result = SensorModel.infer(cache, ["A"], 1);

  assert.equal(result.weights[0], 0);
  assert.equal(result.supported, 2);
  assert.ok(result.weights[1] > 0);
  assert.ok(result.weights[2] > 0);
  assert.equal(result.error, null);
});

test("exact birth-boundary flashes survive floating-point retarded-time rounding", () => {
  const source = {
    x: -299.9208424006318,
    y: 6.8911750591171,
    vx: 3.990504429608843,
    vy: -0.6404642389094366,
  };
  const modelConfig = config({
    c: 16,
    maxSpeed: 6,
    horizon: 18.75,
    cadence: 18.75,
    noiseDegrees: 1,
  });
  const reports = SensorModel.generateObservations(source, [
    { id: "A", x: 0, y: 0, delay: 0 },
  ], modelConfig);
  assert.equal(reports.length, 1);

  const hypotheses = bank([[source.x, source.y, source.vx, source.vy]]);
  const cache = SensorModel.buildCache(hypotheses, reports, modelConfig);
  const result = SensorModel.infer(cache, ["A"], 18.75);
  assert.equal(result.error, null);
  assert.equal(result.supported, 1);
  assert.equal(result.weights[0], 1);
  assert.equal(result.bestIndex, 0);
  assert.equal(result.bestBearingCount, 1);
  assert.ok(Number.isFinite(cache.streams.get("A")[0].likelihood[0]));

  const summary = SensorModel.observationSummary(cache, result, "A");
  assert.deepEqual(summary.emittedAt, [0, 0, 0]);
  const expectedRange = Math.hypot(source.x, source.y);
  assert.ok(summary.range.every(value => Math.abs(value - expectedRange) < 1e-9));
});

test("sensor selection is deduplicated and independent of selection order", () => {
  const hypotheses = bank([[10, 0], [-10, 0]]);
  const reports = [
    observation("A:10", "A", 0),
    observation("B:10", "B", Math.PI),
  ];
  const cache = SensorModel.buildCache(hypotheses, reports, config());

  const selectedOnce = SensorModel.infer(cache, ["A", "B"], 10);
  const selectedAgain = SensorModel.infer(cache, ["B", "A", "A"], 10);
  assert.deepEqual(Array.from(selectedAgain.weights), Array.from(selectedOnce.weights));
  assert.equal(selectedAgain.count, selectedOnce.count);
});

test("contradictory noisy evidence can broaden support; no universal shrinkage is assumed", () => {
  const hypotheses = bank([[10, 0], [-10, 0]]);
  const cache = SensorModel.buildCache(hypotheses, [
    observation("A:10", "A", 0, { sigma: 0.2 }),
    observation("B:10", "B", Math.PI, { sigma: 0.2 }),
  ], config());

  const aOnly = SensorModel.infer(cache, ["A"], 10);
  const both = SensorModel.infer(cache, ["A", "B"], 10);
  assert.ok(both.ess > aOnly.ess);
  assert.ok(Math.abs(both.weights[0] - both.weights[1]) < 1e-12);
});

test("long evidence remains normalizable after extremely small relative likelihoods", () => {
  const hypotheses = bank([[10, 0], [-10, 0]]);
  const reports = Array.from({ length: 100 }, (_, index) =>
    observation(`A:${index}`, "A", 0, {
      receivedAt: index + 2,
      availableAt: index + 2,
      sigma: 0.001,
    }),
  );
  const cache = SensorModel.buildCache(hypotheses, reports, config());
  const result = SensorModel.infer(cache, ["A"], 200);

  assert.equal(result.error, null);
  assert.equal(result.supported, 2);
  assert.ok(result.weights.every(Number.isFinite));
  assert.ok(Math.abs(sum(result.weights) - 1) < 1e-12);
  assert.equal(result.weights[0], 1);
  assert.equal(result.weights[1], 0);
});

test("duplicate report IDs are rejected while building the cache", () => {
  const hypotheses = bank([[10, 0]]);
  const first = observation("duplicate", "A", 0);
  const duplicate = { ...first, bearing: 0.1 };
  assert.throws(
    () => SensorModel.buildCache(hypotheses, [first, duplicate], config()),
    /duplicate observation/i,
  );
});

test("empty default sensor streams preserve the prior and unknown sensors remain errors", () => {
  const hypotheses = bank([[10, 0], [0, 10]]);
  const cache = SensorModel.buildCache(hypotheses, [], config());

  for (const id of ["A", "B", "C"]) {
    const result = SensorModel.infer(cache, [id], 20);
    assert.equal(result.count, 0);
    assert.equal(result.error, null);
    assert.deepEqual(Array.from(result.weights), [0.5, 0.5]);
  }
  assert.throws(() => SensorModel.infer(cache, ["unknown"], 20), /unknown sensor/i);
});

test("custom trajectory banks enforce the configured trusted speed bound", () => {
  const tooFast = bank([[10, 0, 6.01, 0]]);
  assert.throws(
    () => SensorModel.buildCache(tooFast, [], config({ maxSpeed: 6 })),
    /speed bound/i,
  );
});

test("cache evidence is copied, immutable, and limited to public observation fields", () => {
  const hypotheses = bank([[10, 0]]);
  const input = observation("A:10", "A", 0);
  input.hiddenTargetId = "truth-only";
  input.truthPosition = { x: 10, y: 0 };
  const cache = SensorModel.buildCache(hypotheses, [input], config());
  input.bearing = Math.PI;
  input.sensorX = 999;

  const result = SensorModel.infer(cache, ["A"], 10);
  const copied = result.prefixes[0].observation;
  assert.equal(copied.bearing, 0);
  assert.equal(copied.sensorX, 0);
  assert.equal(Object.hasOwn(copied, "hiddenTargetId"), false);
  assert.equal(Object.hasOwn(copied, "truthPosition"), false);
  assert.ok(Object.isFrozen(copied));
  assert.ok(Object.isFrozen(cache.streams.get("A")));
  assert.throws(() => { copied.bearing = 1; }, TypeError);
});

test("best-fit diagnostics use wrapped standardized residuals and skip coincidences", () => {
  const hypotheses = bank([[10, 0]]);
  const reports = [
    observation("A:10", "A", 2 * Math.PI + 0.2, {
      receivedAt: 10,
      availableAt: 10,
      sigma: 0.1,
    }),
    observation("B:10", "B", 0, {
      receivedAt: 10,
      availableAt: 10,
      sensorX: 10,
      sigma: 0.01,
    }),
  ];
  const cache = SensorModel.buildCache(hypotheses, reports, config());
  const result = SensorModel.infer(cache, ["A", "B"], 10);

  assert.equal(result.bestIndex, 0);
  assert.equal(result.bestBearingCount, 1);
  assert.ok(Math.abs(result.bestRms - 2) < 1e-10);
  assert.equal(cache.saturated, 0);
});

test("coincidence-only fits have null residual RMS, and empty support has null/zero diagnostics", () => {
  const hypotheses = bank([[10, 0]]);
  const coincidence = observation("B:10", "B", 1, {
    receivedAt: 10,
    availableAt: 10,
    sensorX: 10,
    sigma: 0.1,
  });
  const cache = SensorModel.buildCache(hypotheses, [coincidence], config());
  const coincidenceOnly = SensorModel.infer(cache, ["B"], 10);
  assert.equal(coincidenceOnly.bestRms, null);
  assert.equal(coincidenceOnly.bestBearingCount, 0);

  const empty = SensorModel.infer(cache, ["B"], 10, {
    min: 1000,
    max: 2000,
    sensorId: "B",
  });
  assert.equal(empty.bestRms, null);
  assert.equal(empty.bestIndex, null);
  assert.equal(empty.bestBearingCount, 0);
});

test("extreme likelihood clipping is surfaced by the cache saturation diagnostic", () => {
  const hypotheses = bank([[10, 0], [-10, 0]]);
  const report = observation("A:10", "A", 0, {
    receivedAt: 10,
    availableAt: 10,
    sigma: 1e-200,
  });
  const cache = SensorModel.buildCache(hypotheses, [report], config());
  const result = SensorModel.infer(cache, ["A"], 10);

  assert.ok(cache.saturated > 0);
  assert.equal(result.error, null);
  assert.equal(result.bestIndex, 0);
  assert.ok(Math.abs(sum(result.weights) - 1) < 1e-12);
});

test("range assumptions validate their reference and report empty sampled support", () => {
  const hypotheses = bank([[10, 0], [20, 0]]);
  const report = observation("A:10", "A", 0, { sigma: 0.1 });
  const cache = SensorModel.buildCache(hypotheses, [report], config());

  assert.throws(
    () => SensorModel.infer(cache, ["A"], 10, { min: -1, max: 10, sensorId: "A" }),
    /0 <= minimum <= maximum/i,
  );
  assert.throws(
    () => SensorModel.infer(cache, [], 10, { min: 0, max: 10, sensorId: "A" }),
    /reference sensor must be included/i,
  );
  assert.throws(
    () => SensorModel.infer(cache, ["A"], 9, { min: 0, max: 10, sensorId: "A" }),
    /no delivered reference observation/i,
  );

  const empty = SensorModel.infer(cache, ["A"], 10, {
    min: 1000,
    max: 2000,
    sensorId: "A",
  });
  assert.equal(empty.supported, 0);
  assert.match(empty.error, /not proof of physical impossibility/i);
  assert.deepEqual(Array.from(empty.weights), [0, 0]);
});

test("projection scrubbing preserves weights and conserves displayed plus outside mass", () => {
  const hypotheses = bank([[0, 0, 1, 0], [3, 0, 0, 0]]);
  const cache = SensorModel.buildCache(hypotheses, [], config());
  const result = SensorModel.infer(cache, [], 0);
  const originalWeights = Array.from(result.weights);
  const bounds = { minX: -1, maxX: 1, minY: -1, maxY: 1 };

  const atZero = SensorModel.project(hypotheses, result.weights, 0, bounds, 2, 2);
  const atOne = SensorModel.project(hypotheses, result.weights, 1, bounds, 2, 2);
  assert.deepEqual(Array.from(result.weights), originalWeights);
  for (const projection of [atZero, atOne]) {
    assert.ok(Math.abs(sum(projection.cells) + projection.outside - 1) < 1e-12);
  }
  assert.ok(Math.abs(atZero.meanX - 1.5) < 1e-12);
  assert.ok(Math.abs(atOne.meanX - 2) < 1e-12);
});

test("weighted quantiles and observation summaries expose range and emission-time diagnostics", () => {
  assert.deepEqual(
    SensorModel.weightedQuantiles([1, 2, 3], [0.05, 0.45, 0.5], [0, 0.5, 1]),
    [1, 2, 3],
  );

  const hypotheses = bank([[10, 0], [20, 0]]);
  const report = observation("A:5", "A", 0, {
    receivedAt: 5,
    availableAt: 5,
    sigma: 0.2,
  });
  const cache = SensorModel.buildCache(hypotheses, [report], config());
  const result = SensorModel.infer(cache, ["A"], 5);
  const summary = SensorModel.observationSummary(cache, result, "A");

  summary.range.forEach((value, index) =>
    assert.ok(Math.abs(value - [10, 10, 20][index]) < 1e-12));
  summary.emittedAt.forEach((value, index) =>
    assert.ok(Math.abs(value - [4.8, 4.8, 4.9][index]) < 1e-12));
  assert.equal(summary.observation.id, "A:5");
  assert.equal(SensorModel.observationSummary(cache, result, "B"), null);
  assert.throws(() => SensorModel.observationSummary(cache, result, "missing"), /unknown sensor/i);
});

test("off-grid truth remains a finite-bank approximation, not an impossibility claim", () => {
  const source = { x: 13.3, y: 7.7, vx: 0, vy: 0 };
  const sensors = [{ id: "A", x: 0, y: 0, delay: 0 }];
  const modelConfig = config({ c: 100, horizon: 8, cadence: 8, noiseDegrees: 1, seed: 9 });
  const generated = SensorModel.generateObservations(source, sensors, modelConfig);
  const hypotheses = bank([[12, 8], [16, 8], [12, 12]]);
  assert.ok(!Array.from(hypotheses.x).includes(source.x));

  const cache = SensorModel.buildCache(hypotheses, generated, modelConfig);
  const result = SensorModel.infer(cache, ["A"], 8);
  assert.equal(result.error, null);
  assert.equal(result.supported, hypotheses.count);
  assert.ok(Math.abs(sum(result.weights) - 1) < 1e-12);
});

test("default 52,731-state experiment builds, recombines, and projects finite normalized output", () => {
  const started = performance.now();
  const hypotheses = SensorModel.createBank();
  const builtBank = performance.now();
  assert.equal(hypotheses.count, 52731);

  const reports = SensorModel.generateObservations(
    SensorModel.DEFAULT_SOURCE,
    SensorModel.DEFAULT_SENSORS,
  );
  const cache = SensorModel.buildCache(hypotheses, reports);
  const builtCache = performance.now();
  const result = SensorModel.infer(cache, ["A", "B", "C"], 200);
  const recombined = performance.now();
  const projection = SensorModel.project(
    hypotheses,
    result.weights,
    120,
    { minX: -1000, maxX: 1000, minY: -1000, maxY: 1000 },
    32,
    24,
  );
  const projected = performance.now();

  assert.equal(result.error, null);
  assert.ok(result.weights.every(Number.isFinite));
  assert.ok(Math.abs(sum(result.weights) - 1) < 1e-10);
  assert.ok(Number.isFinite(result.ess) && result.ess > 0);
  assert.ok(Number.isFinite(projection.meanX));
  assert.ok(Number.isFinite(projection.meanY));
  assert.ok(Math.abs(sum(projection.cells) + projection.outside - 1) < 1e-10);

  const aOnlyAt64 = SensorModel.infer(cache, ["A"], 64);
  const abcAt64 = SensorModel.infer(cache, ["A", "B", "C"], 64);
  assert.ok(abcAt64.count > aOnlyAt64.count);
  for (const comparison of [aOnlyAt64, abcAt64]) {
    assert.equal(comparison.error, null);
    assert.ok(Number.isFinite(comparison.ess) && comparison.ess > 0);
    assert.ok(Number.isInteger(comparison.bestIndex));
    assert.ok(Math.abs(sum(comparison.weights) - 1) < 1e-10);
  }

  console.log(JSON.stringify({
    benchmark: "default-sensor-experiment",
    hypotheses: hypotheses.count,
    observations: reports.length,
    cacheBytes: cache.bytes,
    cutoffComparison: {
      cutoff: 64,
      aOnlyObservationCount: aOnlyAt64.count,
      aOnlyEss: +aOnlyAt64.ess.toFixed(3),
      aOnlyBestIndex: aOnlyAt64.bestIndex,
      abcObservationCount: abcAt64.count,
      abcEss: +abcAt64.ess.toFixed(3),
      abcBestIndex: abcAt64.bestIndex,
    },
    buildBankMs: +(builtBank - started).toFixed(2),
    buildCacheMs: +(builtCache - builtBank).toFixed(2),
    recombineMs: +(recombined - builtCache).toFixed(2),
    projectMs: +(projected - recombined).toFixed(2),
    totalMs: +(projected - started).toFixed(2),
  }));
});
