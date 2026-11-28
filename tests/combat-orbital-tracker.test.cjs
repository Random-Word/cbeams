"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const CombatModel = require("../combat-model.js");

const {
  gravityJacobian,
  propagateTrack,
  updateTrack,
  activeCovariance,
  predictOrbitalIntercept,
} = CombatModel;

function initialTrack(state, positionSigma = 0.2, velocitySigma = 0.04) {
  return {
    ...state,
    epoch: 0,
    covariance: [
      [positionSigma ** 2, 0, 0, 0],
      [0, positionSigma ** 2, 0, 0],
      [0, 0, velocitySigma ** 2, 0],
      [0, 0, 0, velocitySigma ** 2],
    ],
  };
}

test("numeric propagation reuses owned output without borrowing posterior covariance", () => {
  const track = initialTrack({ x: 100, y: 50, vx: 2, vy: -1 });
  const before = structuredClone(track), out = CombatModel.trackScratch();
  assert.equal(CombatModel.propagateTrackInto(track, 2, out, 0, .025, "cv"), out);
  assert.equal(out.x, 104); assert.equal(out.y, 48);
  const first = propagateTrack(track, 2, 0, .025, "cv"), saved = structuredClone(first);
  assert.deepEqual(out.covariance, first.covariance);
  CombatModel.propagateTrackInto(out, 4, out, 0, .025, "cv");
  assert.deepEqual(out.covariance, propagateTrack(track, 4, 0, .025, "cv").covariance);
  CombatModel.propagateTrackInto(track, 5, out, 1500);
  assert.deepEqual(first, saved);
  assert.deepEqual(track, before);
});

function truthHistory(initial, mu, duration, dt, burns = []) {
  const history = [{ ...initial, epoch: 0 }];
  let state = { ...initial };
  for (let time = 0; time < duration - 1e-9; time += dt) {
    const step = Math.min(dt, duration - time);
    const burn = burns.find(item => time >= item.start - 1e-9 && time < item.end - 1e-9);
    state = CombatModel.integrateStep(
      state,
      step,
      mu,
      burn ? { x: burn.fx, y: burn.fy } : { x: 0, y: 0 },
      initial.mass || 1,
      Infinity,
    );
    history.push({ ...state, epoch: time + step });
  }
  return history;
}

function stateAt(history, epoch) {
  let upper = history.findIndex(state => state.epoch >= epoch - 1e-9);
  if (upper < 0) upper = history.length - 1;
  const a = history[Math.max(0, upper - 1)];
  const b = history[upper];
  const fraction = b.epoch === a.epoch ? 0 : (epoch - a.epoch) / (b.epoch - a.epoch);
  return {
    x: a.x + (b.x - a.x) * fraction,
    y: a.y + (b.y - a.y) * fraction,
    vx: a.vx + (b.vx - a.vx) * fraction,
    vy: a.vy + (b.vy - a.vy) * fraction,
    epoch,
  };
}

function measurementAt(state, epoch, index, variance = 0.0025) {
  return {
    x: state.x + 0.015 * Math.sin(index * 1.7),
    y: state.y + 0.015 * Math.cos(index * 1.3),
    epoch,
    positionCovariance: [[variance, 0], [0, variance]],
  };
}

function assertCovariance(covariance, label) {
  assert.equal(covariance.length, 4, `${label} has four rows`);
  for (let row = 0; row < 4; row++) {
    assert.equal(covariance[row].length, 4, `${label} row ${row} has four columns`);
    for (let column = 0; column < 4; column++) {
      assert.ok(Number.isFinite(covariance[row][column]), `${label}[${row},${column}] is finite`);
      assert.ok(Math.abs(covariance[row][column] - covariance[column][row]) < 1e-8,
        `${label} is symmetric`);
    }
  }
  for (let sample = 0; sample < 48; sample++) {
    const vector = Array.from({ length: 4 }, (_, index) =>
      Math.sin((sample + 1) * (index + 1) * 0.71));
    let quadratic = 0;
    for (let row = 0; row < 4; row++) {
      for (let column = 0; column < 4; column++) {
        quadratic += vector[row] * covariance[row][column] * vector[column];
      }
    }
    assert.ok(quadratic >= -1e-8, `${label} is positive semidefinite on probe ${sample}`);
  }
}

function runFixSequence({ initial, mu, duration, truth, mode, fixInterval = 2, startBias = {}, fixes = null }) {
  let track = initialTrack({
    ...initial,
    x: initial.x + (startBias.x || 0),
    y: initial.y + (startBias.y || 0),
    vx: initial.vx + (startBias.vx || 0),
    vy: initial.vy + (startBias.vy || 0),
  });
  const errors = [];
  const sequence = fixes || Array.from(
    { length: Math.floor(duration / fixInterval) + 1 },
    (_, index) => {
      const epoch = index * fixInterval;
      return measurementAt(stateAt(truth, epoch), epoch, index);
    },
  );
  for (const fix of sequence) {
    const epoch = fix.epoch;
    if (epoch > track.epoch + 1e-9) {
      track = propagateTrack(track, epoch, mu, 0.003, mode);
    }
    const actual = stateAt(truth, epoch);
    errors.push({
      position: Math.hypot(track.x - actual.x, track.y - actual.y),
      velocity: Math.hypot(track.vx - actual.vx, track.vy - actual.vy),
    });
    track = updateTrack(track, fix);
  }
  return { track, errors };
}

function rms(values) {
  return Math.sqrt(values.reduce((sum, value) => sum + value ** 2, 0) / values.length);
}

test("gravity Jacobian matches numerical derivatives of the central field", () => {
  assert.equal(typeof gravityJacobian, "function");
  const x = 43;
  const y = -29;
  const mu = 1700;
  const h = 1e-4;
  const ax = CombatModel.gravityAcceleration(x, y, mu);
  const xp = CombatModel.gravityAcceleration(x + h, y, mu);
  const xm = CombatModel.gravityAcceleration(x - h, y, mu);
  const yp = CombatModel.gravityAcceleration(x, y + h, mu);
  const ym = CombatModel.gravityAcceleration(x, y - h, mu);
  const numeric = [
    [(xp.x - xm.x) / (2 * h), (yp.x - ym.x) / (2 * h)],
    [(xp.y - xm.y) / (2 * h), (yp.y - ym.y) / (2 * h)],
  ];
  const analytic = gravityJacobian(x, y, mu);
  for (let row = 0; row < 2; row++) {
    for (let column = 0; column < 2; column++) {
      assert.ok(Math.abs(analytic[row][column] - numeric[row][column]) < 1e-9);
    }
  }
  assert.ok(Math.abs(analytic[0][1] - analytic[1][0]) < 1e-12);
});
test("retained old zero-gravity tracks propagate in constant work with equivalent covariance and unchanged velocity", () => {
  const initial = initialTrack({ x: 4000000, y: -2100000, vx: 120, vy: -38 });
  initial.covariance[0][2] = initial.covariance[2][0] = 0.001;
  initial.covariance[1][3] = initial.covariance[3][1] = -0.001;
  let stepped = initial;
  for (let epoch = 0.25; epoch <= 540; epoch += 0.25) stepped = propagateTrack(stepped, epoch, 0, 0.025, "gravity");
  const direct = propagateTrack(initial, 540, 0, 0.025, "gravity");
  for (const key of ["x", "y", "vx", "vy"]) assert.equal(direct[key], stepped[key]);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++)
    assert.ok(Math.abs(direct.covariance[i][j] - stepped.covariance[i][j]) <= 1e-9 * Math.max(1, Math.abs(stepped.covariance[i][j])));
  assertCovariance(direct.covariance, "long-coast covariance");
  assert.deepEqual(propagateTrack(initial, 540, 900, 0.025, "cv"), direct, "CV explicitly ignores gravity, but never scales velocity");
  const started = performance.now();
  for (let i = 0; i < 100; i++) propagateTrack(initial, 540 + i, 0, 0.025, "gravity");
  assert.ok(performance.now() - started < 500, "scan association must not numerically reintegrate every old hypothesis from its last observation");
  assert.equal(initial.epoch, 0);
});

test("gravity-aware and CV trackers use the identical delayed fixes on a tight orbit", () => {
  const mu = 900;
  const initial = { x: 72, y: 0, vx: 0, vy: Math.sqrt(mu / 72) };
  const truth = truthHistory(initial, mu, 36, 0.01);
  const options = {
    initial,
    mu,
    duration: 36,
    truth,
    startBias: { x: 0.1, y: -0.08, vx: 0.015, vy: -0.01 },
  };
  const started = performance.now();
  const cv = runFixSequence({ ...options, mode: "cv" });
  const cvMs = performance.now() - started;
  const gravityStarted = performance.now();
  const gravity = runFixSequence({ ...options, mode: "gravity" });
  const gravityMs = performance.now() - gravityStarted;
  const cvRms = rms(cv.errors.map(error => error.position));
  const gravityRms = rms(gravity.errors.map(error => error.position));

  assert.ok(gravityRms < cvRms * 0.8,
    `gravity tracker should reduce tight-orbit prediction RMS (${cvRms} -> ${gravityRms})`);
  assertCovariance(gravity.track.covariance, "tight-orbit covariance");
  console.log(JSON.stringify({
    experiment: "identical-fix-tight-orbit-tracker",
    observations: 19,
    cvPositionRMS: Number(cvRms.toFixed(6)),
    gravityPositionRMS: Number(gravityRms.toFixed(6)),
    cvRuntimeMs: Number(cvMs.toFixed(4)),
    gravityRuntimeMs: Number(gravityMs.toFixed(4)),
  }));
});

test("Kalman workspace never changes an earlier posterior or its source covariance", () => {
  const initial = initialTrack({ x: 120, y: -80, vx: 2, vy: -1 });
  const source = structuredClone(initial);
  const first = updateTrack(initial, measurementAt(initial, 0, 1)), saved = structuredClone(first);
  for (let i = 2; i < 24; i++) {
    const predicted = propagateTrack(first, i, 0);
    updateTrack(predicted, measurementAt(predicted, i, i));
  }
  assert.deepEqual(initial, source);
  assert.deepEqual(first, saved);
  assertCovariance(first.covariance, "independently owned posterior");
});

test("gravity-aware tracking follows a high-curvature inbound arc from identical fixes", () => {
  const mu = 900;
  const initial = { x: 120, y: 0, vx: -2.5, vy: 2.4 };
  const duration = 24;
  const truth = truthHistory(initial, mu, duration, 0.01);
  const fixes = Array.from({ length: 17 }, (_, index) => {
    const epoch = index * 1.5;
    return measurementAt(stateAt(truth, epoch), epoch, index, 0.0009);
  });
  const common = {
    initial,
    mu,
    duration,
    truth,
    fixes,
    startBias: { x: -0.05, y: 0.06, vx: 0.02, vy: -0.012 },
  };
  const cv = runFixSequence({ ...common, mode: "cv" });
  const gravity = runFixSequence({ ...common, mode: "gravity" });
  const cvPositionRms = rms(cv.errors.map(error => error.position));
  const gravityPositionRms = rms(gravity.errors.map(error => error.position));
  const cvVelocityRms = rms(cv.errors.map(error => error.velocity));
  const gravityVelocityRms = rms(gravity.errors.map(error => error.velocity));

  assert.ok(gravityPositionRms < cvPositionRms,
    `gravity-aware position prediction should improve the inbound arc (${cvPositionRms} -> ${gravityPositionRms})`);
  assert.ok(gravityVelocityRms < cvVelocityRms,
    `gravity-aware velocity prediction should improve the inbound arc (${cvVelocityRms} -> ${gravityVelocityRms})`);
  console.log(JSON.stringify({
    experiment: "identical-fix-high-curvature-inbound-tracker",
    observations: fixes.length,
    cvPositionRMS: Number(cvPositionRms.toFixed(6)),
    gravityPositionRMS: Number(gravityPositionRms.toFixed(6)),
    cvVelocityRMS: Number(cvVelocityRms.toFixed(6)),
    gravityVelocityRMS: Number(gravityVelocityRms.toFixed(6)),
  }));
});

test("CV and gravity combat trackers share exact no-defense observation streams", () => {
  const rows = [];
  for (const physics of [
    { mu: 3000, c: 20 },
    { mu: 5000, c: 20 },
    { mu: 5000, c: 40 },
  ]) {
    const common = {
      seed: 1573,
      duration: 60,
      dt: 0.05,
      sampleInterval: 0.3,
      noDefense: true,
      layout: "fleet-only",
      reportLink: "local",
      scoutWidth: Math.PI * 2,
      targeterWidth: Math.PI * 2,
      scoutDuty: 1,
      targeterDuty: 1,
      bearingNoise: 0.001,
      delayNoise: 0.001,
      ...physics,
    };
    const cvStarted = performance.now();
    const cv = CombatModel.runScenario(CombatModel.createScenario("picket-baseline", {
      ...common,
      trackerMode: "cv",
    }));
    const cvRuntimeMs = performance.now() - cvStarted;
    const gravityStarted = performance.now();
    const gravity = CombatModel.runScenario(CombatModel.createScenario("picket-baseline", {
      ...common,
      trackerMode: "gravity",
    }));
    const gravityRuntimeMs = performance.now() - gravityStarted;
    const publicMeasurement = report => ({
      observationId: report.observationId,
      sourceId: report.sourceId,
      receiverId: report.receiverId,
      kind: report.kind,
      epoch: report.epoch,
      receivedAt: report.receivedAt,
      deliveredAt: report.deliveredAt,
      controllerAt: report.controllerAt,
      x: report.x,
      y: report.y,
      bearing: report.bearing,
      codedDelay: report.codedDelay,
      positionCovariance: report.positionCovariance,
    });

    assert.deepEqual(
      gravity.observations.map(publicMeasurement),
      cv.observations.map(publicMeasurement),
      "tracker mode must not change delivered fixes in the no-defense wide-scan fixture",
    );
    assert.equal(cv.summary.shots, 0);
    assert.equal(gravity.summary.shots, 0);
    assert.equal(cv.summary.neutralizedMissiles, 0);
    assert.equal(gravity.summary.neutralizedMissiles, 0);
    assert.ok(Number.isFinite(cv.summary.trackRMS) && Number.isFinite(gravity.summary.trackRMS));
    assert.ok(cv.summary.trackRMSSamples > 0 && gravity.summary.trackRMSSamples > 0);
    assert.ok(gravity.summary.trackRMS < cv.summary.trackRMS,
      `gravity tracking should improve the same delivered fixes at μ=${physics.mu}, c=${physics.c}`);
    rows.push({
      ...physics,
      measurements: cv.observations.length,
      trackRMSSamples: cv.summary.trackRMSSamples,
      cvTrackRMS: Number(cv.summary.trackRMS.toFixed(6)),
      gravityTrackRMS: Number(gravity.summary.trackRMS.toFixed(6)),
      cvShotPredictionRMS: cv.summary.shotPredictionRMS,
      gravityShotPredictionRMS: gravity.summary.shotPredictionRMS,
      cvRuntimeMs: Number(cvRuntimeMs.toFixed(3)),
      gravityRuntimeMs: Number(gravityRuntimeMs.toFixed(3)),
      noDefenseShots: [cv.summary.shots, gravity.summary.shots],
      noDefenseNeutralized: [cv.summary.neutralizedMissiles, gravity.summary.neutralizedMissiles],
    });
  }
  console.log(JSON.stringify({ experiment: "same-observation-cv-gravity-comparison", rows }));
});

test("gravity track covariance grows during an unobserved jink coast and contracts on reacquisition", () => {
  const mu = 900;
  const initial = {
    x: 150, y: -35, vx: -3.6, vy: 1.2, mass: 20,
  };
  const truth = truthHistory(initial, mu, 24, 0.01, [
    { start: 6, end: 7, fx: 0, fy: 2.4 },
  ]);
  let track = initialTrack(initial, 0.1, 0.02);
  track = updateTrack(track, measurementAt(stateAt(truth, 0), 0, 0, 0.01));
  track = propagateTrack(track, 6, mu, 0.02, "gravity");
  const beforeOutage = track.positionSigma;
  track = propagateTrack(track, 14, mu, 0.02, "gravity");
  const beforeReacquisition = track.positionSigma;
  track = updateTrack(track, measurementAt(stateAt(truth, 14), 14, 1, 0.01));

  assert.ok(beforeReacquisition > beforeOutage,
    `unknown maneuver/outage should grow position uncertainty (${beforeOutage} -> ${beforeReacquisition})`);
  assert.ok(track.positionSigma < beforeReacquisition,
    "a delivered post-maneuver fix should reduce uncertainty");
  assertCovariance(track.covariance, "maneuver-reacquired covariance");
});

test("orbital interception solves light time on the propagated orbit", () => {
  const contact = initialTrack({
    x: 100, y: 12, vx: -1.1, vy: 2.4,
  }, 0.5, 0.08);
  const observer = { x: 0, y: 0, vx: 0, vy: 0 };
  const speedOfLight = 80;
  const intercept = predictOrbitalIntercept(contact, observer, 0, speedOfLight, 900, 0.01, "gravity");
  assert.ok(intercept, "fixture should have a physical interception solution");
  assert.ok(Math.abs(Math.hypot(intercept.x - observer.x, intercept.y - observer.y) -
    speedOfLight * intercept.delay) < 1e-5);
  assert.equal(intercept.epoch, contact.epoch + intercept.delay);
  assert.ok(intercept.positionSigma > 0);
  assertCovariance(intercept.covariance, "intercept covariance");

  const orbitRadius = 40;
  const mu = 900;
  const orbitalState = {
    x: orbitRadius, y: 0, vx: 0, vy: Math.sqrt(mu / orbitRadius),
  };
  const orbitalContact = initialTrack(orbitalState, 0.1, 0.02);
  const observerAtOrigin = { x: 0, y: 0, vx: 0, vy: 0 };
  const truth = truthHistory(orbitalState, mu, 2, 0.005);
  const gravityAim = predictOrbitalIntercept(
    orbitalContact, observerAtOrigin, 0, speedOfLight, mu, 0.01, "gravity",
  );
  const cvAim = predictOrbitalIntercept(
    orbitalContact, observerAtOrigin, 0, speedOfLight, mu, 0.01, "cv",
  );
  const missAtPredictedEpoch = aim => {
    const actual = stateAt(truth, aim.epoch);
    return Math.hypot(aim.x - actual.x, aim.y - actual.y);
  };
  const gravityMiss = missAtPredictedEpoch(gravityAim);
  const cvMiss = missAtPredictedEpoch(cvAim);

  assert.ok(gravityMiss < cvMiss * 0.1,
    `gravity-aware shot prediction should account for target curvature (${cvMiss} -> ${gravityMiss})`);
  console.log(JSON.stringify({
    experiment: "orbital-shot-arrival-error",
    cvPredictionError: Number(cvMiss.toFixed(8)),
    gravityPredictionError: Number(gravityMiss.toFixed(8)),
    cvImpactEpoch: Number(cvAim.epoch.toFixed(6)),
    gravityImpactEpoch: Number(gravityAim.epoch.toFixed(6)),
  }));
});

test("active-return uncertainty follows the measured range-bearing ellipse", () => {
  assert.equal(typeof activeCovariance, "function");
  const receiver = { x: -4, y: 2 };
  const emitter = { x: 1, y: 7 };
  const bearing = 0.62;
  const delay = 2.1;
  const c = 80;
  const bearingSigma = 0.01;
  const lowTimingNoise = activeCovariance(
    receiver, emitter, bearing, delay, c, bearingSigma, 0.001,
  );
  const highTimingNoise = activeCovariance(
    receiver, emitter, bearing, delay, c, bearingSigma, 0.02,
  );
  const radial = [Math.cos(bearing), Math.sin(bearing)];
  const radialVariance = covariance => radial.reduce((sum, value, row) =>
    sum + value * (covariance[row][0] * radial[0] + covariance[row][1] * radial[1]), 0);

  assert.ok(highTimingNoise[0][0] > lowTimingNoise[0][0]);
  assert.ok(highTimingNoise[1][1] > lowTimingNoise[1][1]);
  assert.ok(radialVariance(highTimingNoise) > radialVariance(lowTimingNoise));
  assert.ok(Math.abs(lowTimingNoise[0][1] - lowTimingNoise[1][0]) < 1e-12);
  assert.ok(radialVariance(lowTimingNoise) > 0,
    "range uncertainty is computed from the measured two-leg ellipse, not target truth");
});

test("tracker propagation converges with smaller integration steps on the same measured fixes", () => {
  const mu = 900;
  const initial = { x: 105, y: 0, vx: -0.2, vy: 3.9 };
  const coarseTruth = truthHistory(initial, mu, 30, 0.1);
  const fineTruth = truthHistory(initial, mu, 30, 0.05);
  const reference = truthHistory(initial, mu, 30, 0.005);
  const terminalError = history => {
    const actual = stateAt(reference, 30);
    const estimate = stateAt(history, 30);
    return Math.hypot(estimate.x - actual.x, estimate.y - actual.y);
  };
  const coarseError = terminalError(coarseTruth);
  const fineError = terminalError(fineTruth);

  assert.ok(fineError < coarseError,
    `refining truth integration should improve the same-fix reference (${coarseError} -> ${fineError})`);

  const fixes = Array.from({ length: 11 }, (_, index) => {
    const epoch = index * 3;
    return measurementAt(stateAt(reference, epoch), epoch, index);
  });
  for (const fix of fixes) {
    assert.ok(Number.isFinite(fix.x) && Number.isFinite(fix.y));
  }
  const common = {
    initial,
    mu,
    duration: 30,
    truth: reference,
    startBias: { x: 0.08, y: -0.06, vx: 0.012, vy: -0.009 },
    fixes,
  };
  const cv = runFixSequence({ ...common, mode: "cv", fixInterval: 3 });
  const gravity = runFixSequence({ ...common, mode: "gravity", fixInterval: 3 });
  const cvRms = rms(cv.errors.map(error => error.position));
  const gravityRms = rms(gravity.errors.map(error => error.position));
  assert.ok(gravityRms < cvRms,
    `same measurement sequence retains gravity benefit after step refinement (${cvRms} -> ${gravityRms})`);
});
