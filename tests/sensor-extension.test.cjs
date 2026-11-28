"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const SensorModel = require("../sensor-model.js");

const DEG = Math.PI / 180;

function makeScenario({
  config = {},
  source = {},
  sensors = {},
  deceiver = {},
  illuminationPower = 1e10,
} = {}) {
  const cfg = {
    c: 100,
    maxSpeed: 10,
    horizon: 8,
    cadence: 8,
    exposureDuration: 8,
    quadrature: 3,
    distanceFloor: 10,
    noiseDegrees: 0.1,
    seed: 17,
    ...config,
  };
  const horizon = cfg.horizon;
  const truth = {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    brightness: 1e9,
    reflectivity: 1,
    start: 0,
    end: horizon,
    ...source,
  };
  const defaultSensors = [
    { id: "A", x: 100, y: 0, delay: 2 },
    { id: "B", x: 0, y: 100, delay: 0 },
    { id: "C", x: -100, y: 0, delay: 0 },
  ];
  const instrumentSet = defaultSensors.map(sensor => {
    const override = sensors[sensor.id] ?? {};
    const instrument = {
      ...sensor,
      mode: "passive",
      widthDeg: 90,
      intrinsicWidthDeg: 6,
      noiseFloor: 1,
      threshold: 2.5,
      illuminationPower,
      start: 0,
      end: horizon,
      ...override,
    };
    if (override.headingDeg === undefined && override.heading === undefined &&
        instrument.orientation !== "track") {
      instrument.headingDeg = Math.atan2(truth.y - instrument.y, truth.x - instrument.x) / DEG;
    }
    return instrument;
  });
  return SensorModel.createExtendedScenario({
    config: cfg,
    source: truth,
    sensors: instrumentSet,
    illuminationPower,
    deceiver: {
      mode: "none",
      orientation: "fixed",
      headingDeg: 0,
      widthDeg: 90,
      power: 1e8,
      attenuation: 0.1,
      biasDeg: 14,
      start: 0,
      end: horizon,
      ...deceiver,
    },
  });
}

function exposure(simulation, sensorId = "A", receivedAt = 8) {
  for (const item of simulation.exposures) {
    if (item.registeredReturn) assert.ok(item.measuredZ >= item.threshold);
    else assert.equal(item.measuredZ, null);
  }
  const record = simulation.exposures.find(item =>
    item.sensorId === sensorId && item.receivedAt === receivedAt);
  assert.ok(record, `missing ${sensorId} exposure at t=${receivedAt}`);
  return record;
}

function bank(states) {
  return {
    count: states.length,
    x: Float64Array.from(states, state => state[0]),
    y: Float64Array.from(states, state => state[1]),
    vx: Float64Array.from(states, state => state[2] ?? 0),
    vy: Float64Array.from(states, state => state[3] ?? 0),
  };
}

function analyst(overrides = {}) {
  return {
    mode: "honest",
    brightness: 1e9,
    reflectivity: 1,
    sourceStart: 0,
    sourceEnd: 8,
    ...overrides,
  };
}

test("narrowing the scanned window increases actual duty, not aperture precision twice", () => {
  const common = {
    source: { brightness: 1e12, reflectivity: 0 },
    sensors: {
      A: { x: 100, y: 0, widthDeg: 60, intrinsicWidthDeg: 6, headingDeg: 180, threshold: 0 },
      B: { enabled: false },
      C: { enabled: false },
    },
  };
  const wide = exposure(SensorModel.simulateExposures(makeScenario(common)));
  const narrow = exposure(SensorModel.simulateExposures(makeScenario({
    ...common,
    sensors: { ...common.sensors, A: { ...common.sensors.A, widthDeg: 15 } },
  })));

  assert.ok(Math.abs(wide.dutyFraction - 6 / 60) < 1e-14);
  assert.ok(Math.abs(narrow.dutyFraction - 6 / 15) < 1e-14);
  assert.ok(Math.abs(narrow.dutyFraction / wide.dutyFraction - 4) < 1e-14);
  assert.ok(Math.abs(narrow.effectiveIntegration / wide.effectiveIntegration - 4) < 1e-14);
  assert.ok(Math.abs(narrow.measuredZ / wide.measuredZ - 2) < 1e-5);
  assert.ok(Math.abs(wide.registeredReturn.sigma - 0.1 * DEG) < 1e-14);
  assert.equal(narrow.registeredReturn.sigma, wide.registeredReturn.sigma);
  for (const record of [wide, narrow]) {
    const expectedSigma = Math.max(0.1 * DEG,
      record.instrument.intrinsicWidth / Math.max(1, Math.abs(record.measuredZ)));
    assert.ok(Math.abs(record.registeredReturn.sigma - expectedSigma) < 1e-14);
  }
});

test("an uncovered bright source contributes no registered return and subthreshold z is censored", () => {
  const sim = SensorModel.simulateExposures(makeScenario({
    source: { brightness: 1e12, reflectivity: 0 },
    sensors: {
      A: { x: 100, y: 0, headingDeg: 0, widthDeg: 10, threshold: 8 },
      B: { enabled: false },
      C: { enabled: false },
    },
  }));
  const record = exposure(sim);

  assert.equal(record.registeredReturn, null);
  assert.equal(record.measuredZ, null);
  assert.ok(Math.abs(record.dutyFraction - 0.6) < 1e-14);
  assert.equal(sim.returns.some(item => item.sensorId === "A"), false);
});

test("active returns wait for outbound and inbound travel and expose emitter signature", () => {
  const sim = SensorModel.simulateExposures(makeScenario({
    config: { c: 16, maxSpeed: 6, horizon: 16, cadence: 8, exposureDuration: 8 },
    source: { x: 80, brightness: 0, reflectivity: 1 },
    sensors: {
      A: { x: 0, y: 0, mode: "active", headingDeg: 0, illuminationPower: 1e16, threshold: 1000, delay: 3 },
      B: { enabled: false },
      C: { enabled: false },
    },
    illuminationPower: 1e16,
  }));
  const beforeRoundTrip = exposure(sim, "A", 8);
  const afterRoundTrip = exposure(sim, "A", 16);
  const beacon = sim.diagnostics.sourceSignatures.find(item =>
    item.kind === "direct-active-emitter" && item.sensorId === "A");

  assert.equal(beforeRoundTrip.registeredReturn, null);
  assert.ok(afterRoundTrip.registeredReturn);
  assert.equal(afterRoundTrip.availableAt, 19);
  assert.equal(beacon.luminosity, 1e16);
  assert.equal(beacon.associatedAsTarget, false);
});

test("active illumination scatters to passive receivers and falls off on both legs", () => {
  const run = (distance, mode) => {
    const sim = SensorModel.simulateExposures(makeScenario({
      source: { x: distance, brightness: 1e8, reflectivity: 1 },
      sensors: {
        A: { x: 0, y: 0, mode, illuminationPower: 1e12, widthDeg: 90, threshold: 0 },
        B: { x: 20, y: 100, mode: "passive", widthDeg: 90, threshold: 0 },
        C: { enabled: false },
      },
      illuminationPower: 1e12,
    }));
    return { sim, a: exposure(sim, "A"), b: exposure(sim, "B") };
  };

  const activeNear = run(20, "active");
  const passiveNear = run(20, "passive");
  const activeFar = run(40, "active");
  const passiveFar = run(40, "passive");

  for (const item of [activeNear.a, passiveNear.a, activeNear.b, passiveNear.b]) {
    assert.ok(item.registeredReturn);
  }
  const nearEcho = activeNear.a.measuredZ - passiveNear.a.measuredZ;
  const farEcho = activeFar.a.measuredZ - passiveFar.a.measuredZ;
  const expectedRatio = (40 ** 2 / 20 ** 2) ** 2;
  assert.ok(nearEcho > 0 && farEcho > 0);
  assert.ok(Math.abs(nearEcho / farEcho - expectedRatio) / expectedRatio < 1e-6);
  assert.ok(activeNear.b.measuredZ > passiveNear.b.measuredZ);
  assert.equal(activeNear.b.mode, "passive");

  const activeBelowFloor = run(5, "active").a.measuredZ - run(5, "passive").a.measuredZ;
  const activeAtFloor = run(10, "active").a.measuredZ - run(10, "passive").a.measuredZ;
  assert.ok(Number.isFinite(activeBelowFloor) && activeBelowFloor > 0);
  assert.ok(Math.abs(activeBelowFloor / activeAtFloor - 1) < 1e-6);
});

test("fixed/cone geometry affects nearby receivers only, while jamming adds noise and a signature", () => {
  const sensors = {
    A: { x: 100, y: 0, widthDeg: 90, threshold: 0 },
    B: { x: 100, y: 10, widthDeg: 90, threshold: 0 },
    C: { x: 0, y: 100, widthDeg: 90, threshold: 0 },
  };
  const base = SensorModel.simulateExposures(makeScenario({
    source: { brightness: 1e12, reflectivity: 0 },
    sensors,
  }));
  const concealed = SensorModel.simulateExposures(makeScenario({
    source: { brightness: 1e12, reflectivity: 0 },
    sensors,
    deceiver: { mode: "conceal", headingDeg: 0, widthDeg: 60, attenuation: 0.1 },
  }));
  const jammed = SensorModel.simulateExposures(makeScenario({
    source: { brightness: 1e12, reflectivity: 0 },
    sensors,
    deceiver: { mode: "jam", headingDeg: 0, widthDeg: 60, power: 1e8 },
  }));

  for (const id of ["A", "B"]) {
    assert.ok(exposure(concealed, id).measuredZ < exposure(base, id).measuredZ);
    assert.equal(exposure(concealed, id).noise, exposure(base, id).noise);
    assert.ok(exposure(jammed, id).noise > exposure(base, id).noise);
  }
  assert.equal(exposure(concealed, "C").measuredZ, exposure(base, "C").measuredZ);
  assert.equal(exposure(jammed, "C").noise, exposure(base, "C").noise);
  assert.ok(jammed.diagnostics.sourceSignatures.some(item =>
    item.kind === "direct-jammer" && item.luminosity === 1e8));
});

test("tracking uses the declared contact estimate rather than the hidden source position", () => {
  const common = {
    source: { x: 0, y: 100, brightness: 1e12, reflectivity: 0 },
    sensors: {
      A: { x: 0, y: 0, orientation: "track", widthDeg: 20, threshold: 10 },
      B: { enabled: false },
      C: { enabled: false },
    },
  };
  const wrongEstimate = exposure(SensorModel.simulateExposures(makeScenario({
    ...common,
    sensors: {
      ...common.sensors,
      A: { ...common.sensors.A, trackContact: { id: "stale", x: 100, y: 0 } },
    },
  })));
  const correctEstimate = exposure(SensorModel.simulateExposures(makeScenario({
    ...common,
    sensors: {
      ...common.sensors,
      A: { ...common.sensors.A, trackContact: { id: "fresh", x: 0, y: 100 } },
    },
  })));

  assert.ok(Math.abs(wrongEstimate.headingRad) < 1e-12);
  assert.ok(Math.abs(correctEstimate.headingRad - Math.PI / 2) < 1e-12);
  assert.equal(wrongEstimate.registeredReturn, null);
  assert.ok(correctEstimate.registeredReturn);
});

test("deceiver activation is source-time causal and exposure evidence waits for delivery", () => {
  const common = {
    config: { c: 16, maxSpeed: 6, horizon: 48, cadence: 8, exposureDuration: 8 },
    source: { x: 0, y: 0, brightness: 1e12, reflectivity: 0 },
    sensors: {
      A: { x: 160, y: 0, delay: 10, headingDeg: 180, widthDeg: 90, threshold: 0 },
      B: { enabled: false },
      C: { enabled: false },
    },
  };
  const honest = SensorModel.simulateExposures(makeScenario(common));
  const concealed = SensorModel.simulateExposures(makeScenario({
    ...common,
    deceiver: { mode: "conceal", headingDeg: 0, widthDeg: 90, attenuation: 0.01, start: 30 },
  }));

  assert.equal(exposure(concealed, "A", 40).measuredZ, exposure(honest, "A", 40).measuredZ);
  assert.ok(exposure(concealed, "A", 48).measuredZ < exposure(honest, "A", 48).measuredZ);
  assert.equal(exposure(concealed, "A", 48).availableAt, 58);

  const hypotheses = bank([[0, 0], [30, 30], [-30, 30]]);
  const analystConfig = analyst({ brightness: 1e12, reflectivity: 0, sourceEnd: 48 });
  const fullCache = SensorModel.buildExtendedCache(hypotheses, concealed.exposures, analystConfig);
  const earlierEvidence = concealed.exposures.filter(item => item.receivedAt <= 40);
  const earlierCache = SensorModel.buildExtendedCache(hypotheses, earlierEvidence, analystConfig);
  const beforeDelivery = SensorModel.inferExtended(fullCache, ["A"], 57);
  const truncatedAtSameTime = SensorModel.inferExtended(earlierCache, ["A"], 57);
  const afterDelivery = SensorModel.inferExtended(fullCache, ["A"], 58);

  assert.deepEqual(Array.from(beforeDelivery.weights), Array.from(truncatedAtSameTime.weights));
  assert.equal(beforeDelivery.count, 5);
  assert.equal(afterDelivery.count, 6);
});

test("empty exposure records are immutable, delivered, summarized, and contain no hidden truth", () => {
  const rawSource = { x: 0, y: 0, vx: 0, vy: 0, brightness: 0, reflectivity: 0, start: 0, end: 8 };
  const rawSensor = { id: "A", x: 100, y: 0, delay: 5, mode: "passive", widthDeg: 90 };
  const scene = SensorModel.createExtendedScenario({
    config: { c: 100, maxSpeed: 10, horizon: 8, cadence: 8, exposureDuration: 8, seed: 17 },
    source: rawSource,
    sensors: [
      { ...rawSensor, headingDeg: 180, threshold: 1e6 },
      { id: "B", x: 0, y: 100, mode: "passive", widthDeg: 90, enabled: false },
      { id: "C", x: -100, y: 0, mode: "passive", widthDeg: 90, enabled: false },
    ],
  });
  rawSource.brightness = 1e99;
  rawSensor.x = 1e99;
  const sim = SensorModel.simulateExposures(scene);
  const item = exposure(sim);

  assert.ok(sim.exposures.length > 0);
  assert.equal(sim.returns.length, 0);
  assert.equal(item.registeredReturn, null);
  assert.equal(item.measuredZ, null);
  assert.equal(item.availableAt, 13);
  assert.ok(Object.isFrozen(item));
  assert.ok(Object.isFrozen(item.instrument));
  assert.equal(item.source, undefined);
  assert.equal(item.trueTargetId, undefined);
  assert.equal(item.deceiver, undefined);
  assert.equal(item.instrument.x, 100);
  assert.equal(scene.source.brightness, 0);

  const hypotheses = bank([[0, 0], [10, 10]]);
  const cache = SensorModel.buildExtendedCache(hypotheses, sim.exposures,
    analyst({ brightness: 0, reflectivity: 0 }));
  const before = SensorModel.inferExtended(cache, ["A"], 12);
  const delivered = SensorModel.inferExtended(cache, ["A"], 13);
  assert.equal(before.count, 0);
  assert.equal(delivered.count, 1);
  assert.deepEqual(delivered.dataUsed, { detections: 0, empties: 1 });
  assert.ok(SensorModel.observationSummary(cache, delivered, "A"));
});

test("honest inference excludes true deception; sensor toggles and T projection are reversible", () => {
  const sim = SensorModel.simulateExposures(makeScenario({
    source: { brightness: 1e12, reflectivity: 0 },
    sensors: {
      A: { x: 100, y: 0, headingDeg: 180, threshold: 0 },
      B: { x: 0, y: 100, headingDeg: -90, threshold: 0 },
      C: { x: -100, y: 0, headingDeg: 0, threshold: 0 },
    },
    deceiver: { mode: "displace", headingDeg: 0, widthDeg: 90, biasDeg: 15 },
  }));
  const hypotheses = bank([[0, 0], [20, 20], [-20, 20]]);
  const cache = SensorModel.buildExtendedCache(hypotheses, sim.exposures,
    analyst({ brightness: 1e12, reflectivity: 0 }));
  const explicitlyAssumed = SensorModel.buildExtendedCache(hypotheses, sim.exposures,
    analyst({
      mode: "assume",
      brightness: 1e12,
      reflectivity: 0,
      deceiver: { mode: "displace", headingDeg: 0, widthDeg: 90, biasDeg: 15 },
    }));
  const subsetA = SensorModel.inferExtended(cache, ["A"], 10);
  SensorModel.inferExtended(cache, ["B", "C"], 10);
  const subsetAAgain = SensorModel.inferExtended(cache, ["A", "A"], 10);
  const atT0 = SensorModel.project(hypotheses, subsetA.weights, 0,
    { minX: -100, maxX: 100, minY: -100, maxY: 100 }, 4, 4);
  const atT4 = SensorModel.project(hypotheses, subsetA.weights, 4,
    { minX: -100, maxX: 100, minY: -100, maxY: 100 }, 4, 4);

  assert.equal(cache.assumptions.deceiver.mode, "none");
  assert.equal(explicitlyAssumed.assumptions.deceiver.mode, "displace");
  assert.equal(Object.hasOwn(sim.exposures[0], "deceiver"), false);
  const returned = sim.exposures.find(item => item.registeredReturn);
  assert.ok(returned);
  assert.ok(Object.isFrozen(returned.registeredReturn));
  assert.equal(returned.registeredReturn.targetId, undefined);
  assert.equal(returned.registeredReturn.sourceId, undefined);
  assert.deepEqual(Array.from(subsetAAgain.weights), Array.from(subsetA.weights));
  assert.deepEqual(Array.from(SensorModel.inferExtended(cache, ["A"], 10).weights),
    Array.from(subsetA.weights));
  assert.ok(Math.abs(Array.from(atT0.cells).reduce((sum, value) => sum + value, 0) + atT0.outside - 1) < 1e-12);
  assert.ok(Math.abs(Array.from(atT4.cells).reduce((sum, value) => sum + value, 0) + atT4.outside - 1) < 1e-12);
  assert.deepEqual(Array.from(subsetA.weights), Array.from(subsetAAgain.weights));
  assert.equal(subsetA.bestRms, null);
  assert.equal(subsetA.dataUsed.detections, 1);
});

test("invalid numerical and analyst inputs fail explicitly", () => {
  assert.throws(() => makeScenario({
    sensors: { A: { widthDeg: NaN } },
  }), /finite/i);
  assert.throws(() => makeScenario({
    source: { vx: 11 },
  }), /speed bound/i);

  const sim = SensorModel.simulateExposures(makeScenario());
  const hypotheses = bank([[0, 0]]);
  assert.throws(() => SensorModel.buildExtendedCache(hypotheses, sim.exposures,
    { mode: "assume", brightness: 1, reflectivity: 1 }), /explicit deceiver/i);
  assert.throws(() => SensorModel.buildExtendedCache(hypotheses, sim.exposures,
    { mode: "honest", brightness: NaN, reflectivity: 1 }), /finite/i);

  const invalid = sim.exposures.map((item, index) => index === 0 ?
    { ...item, noise: Infinity } : item);
  assert.throws(() => SensorModel.buildExtendedCache(hypotheses, invalid,
    analyst()), /finite/i);
  const returnIndex = sim.exposures.findIndex(item => item.registeredReturn);
  const invalidMeasurement = sim.exposures.map((item, index) => index === returnIndex ?
    { ...item, measuredZ: Infinity } : item);
  assert.throws(() => SensorModel.buildExtendedCache(hypotheses, invalidMeasurement,
    analyst()), /threshold|finite/i);
});

test("default extended cache and sensor toggles remain finite and report build timings", () => {
  const started = performance.now();
  const hypotheses = SensorModel.createBank();
  const sim = SensorModel.simulateExposures(SensorModel.createExtendedScenario());
  const builtAt = performance.now();
  const cache = SensorModel.buildExtendedCache(hypotheses, sim.exposures,
    analyst({ sourceEnd: SensorModel.DEFAULTS.horizon }));
  const coldAt = performance.now();
  const warm = SensorModel.buildExtendedCache(hypotheses, sim.exposures,
    analyst({ sourceEnd: SensorModel.DEFAULTS.horizon }), cache);
  const warmAt = performance.now();
  const all = SensorModel.inferExtended(cache, ["A", "B", "C"], 64);
  const aOnly = SensorModel.inferExtended(cache, ["A"], 64);
  const allAgain = SensorModel.inferExtended(cache, ["A", "B", "C"], 64);

  assert.equal(hypotheses.count, 52731);
  assert.equal(cache.extended, true);
  assert.equal(warm.build.geometryReused, true);
  assert.ok(cache.bytes > 0 && cache.geometryCache.size > 0);
  for (const result of [all, aOnly, allAgain]) {
    assert.equal(result.error, null);
    assert.ok(result.weights.every(Number.isFinite));
    assert.ok(Math.abs(Array.from(result.weights).reduce((sum, value) => sum + value, 0) - 1) < 1e-10);
  }
  assert.deepEqual(Array.from(allAgain.weights), Array.from(all.weights));

  console.log(JSON.stringify({
    benchmark: "default-extended-sensor-experiment",
    hypotheses: hypotheses.count,
    exposures: sim.exposures.length,
    returns: sim.returns.length,
    cacheBytes: cache.bytes,
    geometryBytes: cache.build.geometryBytes,
    geometryReused: warm.build.geometryReused,
    buildScenarioMs: +(builtAt - started).toFixed(2),
    coldCacheMs: +(coldAt - builtAt).toFixed(2),
    warmCacheMs: +(warmAt - coldAt).toFixed(2),
  }));
});

test("cooperative cache builds yield to timers, match sync posteriors, and abort without partial cache", async () => {
  const hypotheses = SensorModel.createBank();
  const sim = SensorModel.simulateExposures(SensorModel.createExtendedScenario());
  const model = analyst({ sourceEnd: SensorModel.DEFAULTS.horizon });
  const syncCache = SensorModel.buildExtendedCache(hypotheses, sim.exposures, model);
  const progress = [];
  let completed = false;
  let timerSawBuildPending = false;
  const timerOpportunity = new Promise(resolve => {
    setTimeout(() => {
      timerSawBuildPending = !completed;
      resolve();
    }, 0);
  });
  const pendingAsync = SensorModel.buildExtendedCacheAsync(
    hypotheses,
    sim.exposures,
    model,
    null,
    { yieldMs: 8, onProgress: fraction => progress.push(fraction) },
  ).then(cache => {
    completed = true;
    return cache;
  });

  await timerOpportunity;
  assert.equal(timerSawBuildPending, true, "a scheduled timer should run before the cold build completes");
  const asyncCache = await pendingAsync;
  assert.equal(asyncCache.build.async, true);
  assert.ok(asyncCache.build.yieldCount > 0);
  assert.ok(Number.isFinite(asyncCache.build.maxChunkMs));
  assert.ok(progress.length > 1);
  assert.equal(progress.at(-1), 1);
  for (let index = 0; index < progress.length; index++) {
    assert.ok(Number.isFinite(progress[index]) && progress[index] >= 0 && progress[index] <= 1);
    if (index > 0) assert.ok(progress[index] >= progress[index - 1]);
  }

  const expected = SensorModel.inferExtended(syncCache, ["A", "B", "C"], 120);
  const actual = SensorModel.inferExtended(asyncCache, ["A", "B", "C"], 120);
  assert.deepEqual(Array.from(actual.weights), Array.from(expected.weights));
  assert.equal(actual.count, expected.count);
  assert.deepEqual(actual.dataUsed, expected.dataUsed);
  assert.equal(actual.bestIndex, expected.bestIndex);

  const warmCache = await SensorModel.buildExtendedCacheAsync(
    hypotheses, sim.exposures, model, syncCache, { yieldMs: 8 },
  );
  assert.equal(warmCache.build.geometryReused, true);
  assert.deepEqual(Array.from(
    SensorModel.inferExtended(warmCache, ["A", "B", "C"], 120).weights,
  ), Array.from(expected.weights));

  const geometryBeforeAbort = [...syncCache.geometryCache];
  const clonedExposureList = [...sim.exposures];
  const controller = new AbortController();
  let abortedProgress = 0;
  let publishedPartialCache;
  const abortTimer = new Promise(resolve => {
    setTimeout(() => {
      controller.abort();
      resolve();
    }, 0);
  });
  const abortedBuild = SensorModel.buildExtendedCacheAsync(
    hypotheses,
    clonedExposureList,
    model,
    syncCache,
    {
      signal: controller.signal,
      timeBudgetMs: 1,
      chunkSize: 64,
      onProgress: () => { abortedProgress++; },
    },
  ).then(cache => {
    publishedPartialCache = cache;
    return cache;
  });

  await assert.rejects(abortedBuild, error =>
    error instanceof Error && error.name === "AbortError" && /aborted/i.test(error.message));
  await abortTimer;
  assert.ok(abortedProgress > 0, "abort should occur after cooperative work has begun");
  assert.equal(publishedPartialCache, undefined);
  assert.equal(syncCache.geometryCache.size, geometryBeforeAbort.length);
  for (const [key, geometry] of geometryBeforeAbort) {
    assert.equal(syncCache.geometryCache.get(key), geometry);
  }
  assert.deepEqual(Array.from(
    SensorModel.inferExtended(syncCache, ["A", "B", "C"], 120).weights,
  ), Array.from(expected.weights));

  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  let workedAfterPriorAbort = false;
  await assert.rejects(
    SensorModel.buildExtendedCacheAsync(hypotheses, sim.exposures, model, null, {
      signal: alreadyAborted.signal,
      onProgress: () => { workedAfterPriorAbort = true; },
    }),
    error => error instanceof Error && error.name === "AbortError",
  );
  assert.equal(workedAfterPriorAbort, false);
});
