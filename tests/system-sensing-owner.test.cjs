"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), Module = require("node:module");
const S = require("../system-model.js"), C = require("../combat-model.js"), H = require("../ordinary-history.js");
const { loadIsolatedSystem } = require("./helpers/load-system.cjs");
const internals = loadIsolatedSystem({
  expose: { "system-sensing.js": ["surveyBaseline", "surveyMatch", "triangulateEvidence"] },
});
const point = (time, x, extra = {}) => ({ time, x, y: 0, vx: 0, vy: 0, layer: 0, segment: 0, ...extra });

test("module eligibility depends on live membership intervals, not pointing span count", () => {
  const old = H.createTrajectory([point(0, 100), point(300, 100)]),
    next = H.createTrajectory([point(200, 200), point(300, 200)]), h = H.createModuleHistory(), rows = [];
  const state = { alive: true, team: "enemy", groupId: "old", sensors: [] };
  for (let time = 0; time <= 300; time++) {
    const trajectory = time < 200 ? old : next;
    const emission = { ...state, alive: time < 150 || time >= 180 && time < 250,
      sensors: [{ heading: time }], groupId: time < 200 ? "old" : "next" };
    rows.push({ time, trajectory, state: emission });
    h.record(time, trajectory, emission);
    // Query the open live interval before later state changes are written.
    assert.equal(h.eligible(trajectory, time, "friendly"), rows.some((r, i) =>
      r.time <= time && r.trajectory === trajectory && r.state.alive &&
        (rows[i + 1]?.time ?? time) >= trajectory.timeAt(0)));
  }
  const check = () => {
    for (const trajectory of [old, next]) for (const team of ["enemy", "friendly"])
      for (const at of [300, -1, 145, 190, 220, 175, 200, 260]) {
        const expected = h.entries().some((r, i, all) => r.time <= at && r.trajectory === trajectory &&
          r.state.alive && r.state.team !== team && (all[i + 1]?.time ?? h.endTime) >= trajectory.timeAt(0));
        assert.equal(h.eligible(trajectory, at, team), expected);
      }
  };
  check(); old.retainFrom(175); next.retainFrom(275); check();
  h.record(199.5, old, { ...state, alive: false }); check();
  h.record(300, next, { ...state, alive: true }); check();
  h.retainFrom(240); check();
});

test("incremental survey diameter equals full geometry after additions, late rays and endpoint expiry", () => {
  const intel = {}, rays = [];
  let seed = 159;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (let i = 0; i < 140; i++) {
    rays.push({ x: random() * 100000, y: random() * 100000 });
    if (i % 9 === 0 && i) rays.shift();
    if (i % 13 === 0 && i) rays.splice(3, 1);
    let squared = 0;
    for (const a of rays) for (const b of rays) squared = Math.max(squared, (a.x - b.x) ** 2 + (a.y - b.y) ** 2);
    assert.equal(internals.surveyBaseline(intel, rays), Math.sqrt(squared));
  }
  assert.equal(internals.surveyBaseline({}, [{ x: 1, y: 2 }, { x: 1, y: 2 }]), 0);
});

test("survey caches immutable delivered-ray geometry, with exact epochs and separate public bodies", () => {
  const w = S.create(1573, 73), body = w.bodies[1], at = 1000, p = S.bodyPose(w.bodies, body.id, at);
  const ray = { x: p.x + 10000, y: p.y, receivedAt: at, bearing: Math.PI, sigma: .1 };
  const first = internals.surveyMatch(w, body, ray);
  assert.ok(first);
  assert.equal(internals.surveyMatch(w, body, ray), first);
  const changed = { ...ray, bearing: 0 };
  assert.equal(internals.surveyMatch(w, body, changed), null);
  const otherWorld = { ...w, bodies: [{ ...body, parentId: null }] };
  assert.notEqual(internals.surveyMatch(otherWorld, otherWorld.bodies[0], ray), first);
  const occluded = { bodies: [{ id: "star", kind: "star", radius: 1 },
    { id: "moon", parentId: "star", radius: 100, orbitRadius: 1000000, period: 1e30, phase: 0, direction: 1 }] };
  const bearing = { x: 1050000, y: 0, receivedAt: 5, bearing: Math.PI, sigma: .1 };
  assert.ok(internals.surveyMatch(occluded, occluded.bodies[1], bearing));
  assert.equal(internals.surveyMatch(occluded, occluded.bodies[0], bearing), null,
    "a public surface rules out the star behind it, without consulting hidden relic placement");
});

function beaconFixture(rulesVersion = 20, offsets = [0]) {
  const w = S.create(1573, 73, { rulesVersion }), ship = { id: "receiver", side: "a",
    x: 1000000, y: 0, vx: 0, vy: 0, layer: 0, alive: true, inventory: [] };
  const task = { id: "survey", moduleIds: [], count: 1, width: Math.PI * 2, heading: 0, active: false,
    schedule: { period: 2, duty: 1, phase: 0 } };
  w.bodies = []; w.ships = [ship]; w.moduleHistory = {}; w.time = 10;
  w.relics = offsets.map((angle, i) => ({ id: i, kind: "body",
    history: [0, 20].map(time => point(time, ship.x + 1000 * Math.cos(angle),
      { y: 1000 * Math.sin(angle), anchored: true, alive: true })) }));
  return { w, ship, task };
}
function receiveBeacon(f) {
  f.w.pendingReports = []; f.w.nextSurvey = {};
  S.senseReceiver(f.w, f.ship, null, [f.task], null, f.w.time, null, { surveyOnly: true });
  return f.w.pendingReports.filter(r => r.type === "beacon").map(r => r.data);
}
test("v20 beacon pooling uses the receiver's 3-sigma single-link resolution, without hidden membership", () => {
  const sigma = C.sensorResponse({ range: 1, strength: 50, count: 1, width: Math.PI * 2 }, S.SENSOR).sigma;
  for (const [factor, expected] of [[2.999, 1], [3.001, 2]]) {
    const f = beaconFixture(20, [-factor * sigma / 2, factor * sigma / 2]), rows = receiveBeacon(f);
    assert.equal(rows.length, expected);
    for (const r of rows) {
      assert.equal(r.angularResolution, 3 * sigma);
      assert.ok(r.angularSpread >= 0);
      for (const key of ["bodyId", "carrierId", "moduleId", "members", "sourceKey", "count"]) assert.equal(key in r, false);
    }
  }
  assert.equal(receiveBeacon(beaconFixture(20, [-2.5 * sigma, 0, 2.5 * sigma])).length, 1);
  assert.equal(receiveBeacon(beaconFixture(19, [-2.5 * sigma, 0, 2.5 * sigma])).length, 3);
});
test("production v20 beacon centroid and spectrum are Gaussian at their published sigmas", () => {
  const f = beaconFixture(), values = [], spectra = [], widths = [];
  for (let i = 0; i < 500; i++) {
    f.w.seed = 910000 + i;
    const [r] = receiveBeacon(f);
    assert.ok(r);
    values.push((r.bearing / r.sigma) ** 2);
    spectra.push((r.spectrum / r.spectrumSigma) ** 2);
    widths.push(r.angularSpread);
  }
  const mean = a => a.reduce((sum, x) => sum + x, 0) / a.length;
  for (const v of [mean(values), mean(spectra)]) assert.ok(v > .8 && v < 1.2, `NEES ${v}`);
  assert.ok(new Set(widths).size > 450, "spread is a measurement, not exact truth");
});
test("unresolved beacon formations retain member coverage and down-range separation never resolves", () => {
  const sigma = C.sensorResponse({ range: 1, strength: 50, count: 1, width: Math.PI * 2 }, S.SENSOR).sigma;
  for (const count of [3, 8, 13]) {
    const offsets = Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * .8 * sigma);
    const f = beaconFixture(20, offsets);
    let covered = 0, nees = 0;
    for (let i = 0; i < 500; i++) {
      f.w.seed = 910000 + i;
      const rows = receiveBeacon(f);
      assert.equal(rows.length, 1);
      const [r] = rows;
      nees += (r.bearing / r.sigma) ** 2;
      for (const angle of offsets) covered += Math.abs(r.bearing - angle) <= 3 * r.sigma;
    }
    assert.ok(nees / 500 > .8 && nees / 500 < 1.2);
    assert.ok(covered / (500 * count) >= .95, `members ${count}: ${covered / (500 * count)}`);
  }
  const f = beaconFixture(20, [0, 0]);
  for (const p of f.w.relics[1].history) p.x += 1000;
  assert.equal(receiveBeacon(f).length, 1);
});
test("one pooled beacon cannot independently qualify two unresolved public sites", () => {
  const f = beaconFixture(20, [-.002, .002]), { w, ship } = f, rays = [];
  w.bodies = [{ id: "root", radius: 1 }, ...[-.002, .002].map((angle, i) =>
    ({ id: `site-${i}`, parentId: "root", radius: 1, orbitRadius: Math.hypot(ship.x + 1000 * Math.cos(angle), 1000 * Math.sin(angle)),
      phase: Math.atan2(1000 * Math.sin(angle), ship.x + 1000 * Math.cos(angle)), period: 1e30, direction: 1 }))];
  for (const [i, relic] of w.relics.entries()) for (const p of relic.history) p.bodyId = `site-${i}`;
  for (let time = 10; time <= 190; time += 5) {
    w.time = time;
    for (const relic of w.relics) relic.history[1].time = time + 1;
    rays.push(...receiveBeacon(f));
  }
  const intel = { bearings: rays };
  internals.triangulateEvidence(w, "a", intel, true, false);
  assert.equal(intel.fixes.length, 0);
  for (const candidate of intel.candidates) {
    assert.equal(candidate.status, "ambiguous");
    assert.equal(candidate.unresolvedWith.length, 1);
  }
});

test("pooled mobile fix retains formation extent rather than treating repeated centroids as resolved members", () => {
  const w = S.create(1573, 73), bearings = [];
  w.time = 200;
  const position = t => ({ x: 4000000 + 25 * t, y: 1000000 - 4 * t });
  for (let time = 0; time <= 200; time += 20) for (const y of [-1000000, 1000000]) {
    const observer = { x: 1000000 + 50 * time, y }; let emitted = time;
    for (let i = 0; i < 8; i++) {
      const p = position(emitted);
      emitted = time - Math.hypot(p.x - observer.x, p.y - observer.y) / S.RULES.lightSpeed;
    }
    const p = position(emitted);
    bearings.push({ ...observer, receivedAt: time, anchored: false, sigma: Math.hypot(.0005, .002),
      angularSpread: .002, bearing: Math.atan2(p.y - observer.y, p.x - observer.x) });
  }
  const pooled = { bearings }, centroid = { bearings: bearings.map(({ angularSpread, ...r }) => r) };
  internals.triangulateEvidence(w, "a", centroid, false, false);
  internals.triangulateEvidence(w, "a", pooled, false, false);
  assert.equal(pooled.fix.kind, "mobile");
  assert.ok(pooled.fix.extentSigma > 5000);
  assert.ok(pooled.fix.positionSigma > centroid.fix.positionSigma);
  assert.equal(pooled.fix.centroidSigma, centroid.fix.positionSigma);
  const p = position(200);
  for (const dy of [-6000, 0, 6000])
    assert.ok(Math.hypot(pooled.fix.x - p.x, pooled.fix.y - p.y - dy) < 3 * pooled.fix.positionSigma);
});

test("one noisy unresolved site cannot qualify just because its partner has not crossed the dwell gate", () => {
  const sigma = C.sensorResponse({ range: 1, strength: 50, count: 1, width: Math.PI * 2 }, S.SENSOR).sigma;
  const angles = [-sigma / 2, sigma / 2], f = beaconFixture(20, angles), { w, ship } = f;
  w.seed = 920025;
  w.bodies = [{ id: "root", radius: 1 }, ...angles.map((angle, i) => ({
    id: `site-${i}`, parentId: "root", radius: 1,
    orbitRadius: Math.hypot(ship.x + 1000 * Math.cos(angle), 1000 * Math.sin(angle)),
    phase: Math.atan2(1000 * Math.sin(angle), ship.x + 1000 * Math.cos(angle)), period: 1e30, direction: 1 }))];
  for (const [i, relic] of w.relics.entries()) {
    relic.history[0].time = -30; relic.history[1].time = 360;
    for (const p of relic.history) p.bodyId = `site-${i}`;
  }
  const intel = { bearings: [] };
  for (let time = 0; time <= 240; time += 15) {
    w.time = time; intel.bearings.push(...receiveBeacon(f));
    internals.triangulateEvidence(w, "a", intel, true, false);
    assert.equal((intel.candidates || []).filter(c => c.status === "surveyed").length, 0, `false fix at ${time}`);
    assert.notEqual(intel.fix?.kind, "body");
  }
});

test("SYSTEM tactical operations share native incoming/outgoing roots and retain operation noise", () => {
  const f = beaconFixture(), { w, ship, task } = f;
  w.relics = []; w.mode = "tactical"; w.time = 10;
  w.bodies = [{ id: "root", radius: 1 }, { id: "site", parentId: "root",
    orbitRadius: ship.x + 120, period: 1e30, phase: 0, direction: 1, radius: 1 }];
  task.active = true; task.moduleIds = ["own-sensor"];
  ship.inventory = [{ id: "own-sensor", type: "sensor", hp: 35 }];
  const own = [0, 20].map(time => point(time, ship.x, { alive: true, side: "a", groupId: ship.id, sensors: [task], effects: [] }));
  const target = [0, 20].map(time => point(time, ship.x + 100, { alive: true, side: "b",
    groupId: "operating", signature: 1e9, sensors: [], effects: [], operation: true, crossSection: .18 }));
  w.moduleHistory = { "own-sensor": own, a: target, b: target };
  const { histories } = H.factorModules(Object.fromEntries(Object.entries(w.moduleHistory).map(([id, rows]) =>
    [id, rows.map(p => ({ ...p, team: p.side === "a" ? "friendly" : "enemy" }))])));
  let solves = 0;
  for (const trajectory of new Set([...histories.values()].flatMap(h => [...h.trajectories]))) {
    const solve = trajectory.retardedSample;
    trajectory.retardedSample = (...args) => { solves++; return solve(...args); };
  }
  S.attachSensingSources(w, histories);
  receiveBeacon(f);
  assert.ok(w.pendingReports.some(r => r.type === "operation"));
  assert.equal(w.pendingReports.some(r => r.type === "contact"), false);
  assert.equal(solves, 2, "one enemy incoming root and one outgoing root; friendly incoming sources are rejected");
  const reports = structuredClone(w.pendingReports);
  S.attachSensingSources(w, null);
  receiveBeacon(f);
  const plain = w.pendingReports;
  assert.equal(plain.length, reports.length);
  assert.ok(Math.abs(plain[0].data.bearing - reports[0].data.bearing) < 1e-9);
  assert.equal(plain[0].data.bearingSigma, reports[0].data.bearingSigma);
  S.attachSensingSources(w, histories);
  for (const id of ["a", "b"]) {
    const h = histories.get(id), e = h.entries()[0];
    h.record(9, e.trajectory, { ...e.state, alive: false });
  }
  w.time = 9; receiveBeacon(f);
  assert.ok(w.pendingReports.some(r => r.type === "operation"), "pre-ablation photons still arrive");
  w.time = 10; receiveBeacon(f);
  assert.equal(w.pendingReports.some(r => r.type === "operation"), false,
    "native ablation fences stale SYSTEM emission metadata");
  S.attachSensingSources(w, null);
  w.moduleHistory = Object.fromEntries(Object.entries({ "own-sensor": own, a: target, b: target })
    .map(([id, rows]) => [id, rows.map(p => ({ ...p, time: p.time + 100 }))]));
  const sourcesAt = origin => H.factorModules(Object.fromEntries(Object.entries(w.moduleHistory).map(([id, rows]) =>
    [id, rows.map(p => ({ ...p, time: p.time - origin, team: p.side === "a" ? "friendly" : "enemy" }))]))).histories;
  w.time = 110;
  S.attachSensingSources(w, sourcesAt(100), 100); receiveBeacon(f);
  const relative = structuredClone(w.pendingReports);
  S.attachSensingSources(w, sourcesAt(0)); receiveBeacon(f);
  assert.deepEqual(w.pendingReports, relative, "relative and absolute native owners sample the same emission epochs");
  S.attachSensingSources(w, null);
});
