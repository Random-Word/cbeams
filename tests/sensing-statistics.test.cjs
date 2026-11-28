"use strict";
// Bearing/range calibration: NEES = residual²/σ² of delivered readouts at known
// stationary truth. A reported σ that is 1σ gives mean NEES ≈ 1. Rules v20 SYSTEM
// survey bearing/delay noise is Gaussian at σ; v19 keeps signed-uniform U[-σ,σ)
// (NEES ≈ 1/3, hard-bounded at σ). Ported from the research statistics oracle.
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js"), Combat = require("../combat-model.js");
const Spectral = require("../spectral-law.js");

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
const SEEDS = Array.from({ length: 400 }, (_, i) => 910000 + i);

function setup(seed, rulesVersion) {
  const w = S.create(seed, 73, { rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = [plan.ships[0]];
    plan.ships[0].modules = side === "a" ? { sensor: 1, drive: 1 } : { shield: 1, drive: 1 };
    S.deploy(w, side, plan);
  }
  const [receiver, target] = w.ships;
  for (const [ship, x] of [[receiver, 10000], [target, 11000]]) {
    Object.assign(ship, { layer: 0, x, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
    Object.assign(ship.systems.sensor, { mode: "off", active: false });
    ship.systems.laser.enabled = false; ship.systems.shield.enabled = false;
  }
  Object.assign(receiver.systems.sensor, { mode: "fixed", heading: 0, width: .6, active: false,
    schedule: { period: 2, duty: 1, phase: 0 } });
  w.history = {}; w.moduleHistory = {};
  return { w, receiver, target };
}

async function tactical(seed, rulesVersion, duration) {
  const { w, receiver } = setup(seed, rulesVersion);
  for (const time of [-1, 0]) { w.time = time; S.remember(w); }
  w.time = 0;
  const config = B.makeConfig(w, S);
  Object.assign(config, { moduleGroups: true, duration, weaponsFreeAt: duration, minSNR: 1e-8,
    reportLink: "local", reportLinkByTeam: { friendly: "local", enemy: "local" } });
  const runner = Combat.createInteractiveRun(config);
  try {
    await runner.start();
    const result = await runner.advance({}, duration);
    return result.observations.filter(r => r.receiverId === receiver.id && !r.transport)
      .map(r => ({ residual: wrap(r.bearing), sigma: r.bearingSigma, power: r.measuredPower, snr: r.measuredSNR, epoch: r.epoch }));
  } finally { runner.close(); }
}

// One stationary SYSTEM survey fixture: an anchored body beacon, an operating
// enemy module (contact + operation share one draw) at true bearing 0.
function surveyFixture(rulesVersion) {
  const { w, receiver, target } = setup(910000, rulesVersion);
  w.bodies = [{ id: "root", name: "Root", kind: "planet", radius: 10, mu: 0 },
    { id: "site", name: "Site", kind: "moon", parentId: "root", radius: 10, mu: 0,
      orbitRadius: 11100, phase: 0, period: 1e30, direction: 1 }];
  const history = point => [0, 15, 30].map(time => ({ time, alive: true, layer: 0, segment: 0, x: 0, y: 0,
    vx: 0, vy: 0, signature: 1, effects: [], sensors: [], ...point }));
  const sensor = { id: "aperture", moduleIds: [receiver.inventory.find(m => m.type === "sensor").id], mode: "fixed",
    heading: 0, width: .6, active: false, count: 1, schedule: receiver.systems.sensor.schedule };
  receiver.systems.sensor.groups = [sensor];
  w.history = { [receiver.id]: history({ side: "a", x: receiver.x, sensorPrograms: [sensor] }),
    [target.id]: history({ side: "b", x: target.x }) };
  w.moduleHistory = { target: history({ side: "b", groupId: target.id, x: target.x, operation: true }) };
  w.relics = [{ kind: "body", bodyId: "site", history: history({ x: 11100, anchored: true, bodyId: "site" }) }];
  w.time = 30;
  return w;
}
function survey(rulesVersion) {
  const w = surveyFixture(rulesVersion), channels = { body: [], contact: [], operation: [] };
  for (const seed of SEEDS) {
    Object.assign(w, { seed, pendingReports: [], nextSurvey: {} });
    S.sense(w);
    for (const r of w.pendingReports.filter(r => r.side === "a")) {
      const channel = r.type === "beacon" ? "body" : r.type;
      channels[channel].push({ residual: wrap(r.data.bearing), sigma: r.data.bearingSigma ?? r.data.sigma });
    }
  }
  return channels;
}

// Monostatic active ranging of a static hull: incoming range = c·delay/2, so the
// range residual is c·δ/2 with δ the SYSTEM delay draw at σ = delayNoise.
function activeRanging(rulesVersion, range = 150, seeds = SEEDS) {
  const w = S.create(70423, 12, { rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan; plan.ships = [plan.ships[0]]; plan.speed = 0;
    plan.ships[0].modules = side === "a" ? { drive: 3 } : { sensor: 1, drive: 1 };
    S.deploy(w, side, plan);
  }
  const [target, receiver] = w.ships;
  for (const ship of w.ships) Object.assign(ship, { layer: 2, y: 0, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
  Object.assign(receiver, { x: 0 }); Object.assign(target, { x: range });
  Object.assign(receiver.systems.sensor, { mode: "fixed", heading: 0, width: .3, active: true,
    schedule: { period: 2, duty: 1, phase: 0 } });
  const rangeSigma = S.SENSOR.delayNoise * S.RULES.lightSpeed / 2, out = [];
  for (const seed of seeds) {
    Object.assign(w, { seed, history: {}, moduleHistory: {} });
    for (const time of [0, 15, 30]) { w.time = time; S.remember(w); }
    w.pendingReports = []; S.sense(w);
    for (const r of w.pendingReports.filter(r => r.type === "contact" && r.side === "b" && r.data.kind === "track"))
      out.push({ residual: Math.hypot(r.data.x - r.data.receiverX, r.data.y - r.data.receiverY) - range, sigma: rangeSigma, data: r.data });
  }
  return out;
}

const nees = rows => mean(rows.map(r => (r.residual / r.sigma) ** 2));
const beyond = rows => rows.filter(r => Math.abs(r.residual) > r.sigma).length / rows.length;

test("v20 tactical module bearing readouts are calibrated (mean NEES within [0.8, 1.2])", async () => {
  const rows = [];
  for (const seed of SEEDS.slice(0, 32)) rows.push(...await tactical(seed, 20, 6));
  assert.ok(rows.length >= 300, `readouts ${rows.length}`);
  const value = nees(rows);
  assert.ok(value >= .8 && value <= 1.2, `module NEES ${value}`);
});

test("v20 SYSTEM survey contact, body and operation bearings are Gaussian at the reported sigma", () => {
  const channels = survey(20);
  for (const [channel, rows] of Object.entries(channels)) {
    assert.equal(rows.length, SEEDS.length, channel);
    const value = nees(rows), tail = beyond(rows);
    assert.ok(value >= .8 && value <= 1.2, `${channel} NEES ${value}`);
    // Gaussian: P(|z|>1) ≈ 0.317; the uniform law has none.
    assert.ok(tail > .25 && tail < .39, `${channel} |z|>1 fraction ${tail}`);
  }
});

test("v20 SYSTEM active ranging delay noise is Gaussian at delayNoise", () => {
  const rows = activeRanging(20);
  assert.equal(rows.length, SEEDS.length);
  const value = nees(rows);
  assert.ok(value >= .8 && value <= 1.2, `range NEES ${value}`);
  assert.ok(beyond(rows) > .25, "Gaussian range residuals exceed one sigma");
});

test("v19 control keeps the signed-uniform SYSTEM law: NEES ≈ 1/3 and residuals bounded by sigma", () => {
  for (const [channel, rows] of [...Object.entries(survey(19)), ["range", activeRanging(19)]]) {
    assert.equal(rows.length, SEEDS.length, channel);
    const value = nees(rows);
    assert.ok(value > .25 && value < .42, `${channel} v19 NEES ${value}`);
    assert.equal(beyond(rows), 0, `${channel} v19 residuals stay inside ±sigma`);
  }
});

// B4: reported track uncertainty scales with the delivered estimate's range, so
// it cannot reveal the hidden true range; v19 keeps the true-range scale.
test("v20 track positionSigma follows the estimate's range, not the true range; v19 unchanged", () => {
  const seeds = SEEDS.slice(0, 20);
  for (const rulesVersion of [19, 20]) {
    const rows = activeRanging(rulesVersion, 150, seeds);
    assert.equal(rows.length, seeds.length);
    for (const { data } of rows) {
      const estimateRange = Math.hypot(data.x - data.receiverX, data.y - data.receiverY);
      const expected = Math.max(0.1, (rulesVersion >= 20 ? estimateRange : 150) * data.bearingSigma);
      assert.ok(Math.abs(data.positionSigma - expected) < 1e-12, `v${rulesVersion}: ${data.positionSigma} vs ${expected}`);
    }
    const ratios = new Set(rows.map(r => (r.data.positionSigma / r.data.bearingSigma).toFixed(6)));
    assert.equal(ratios.size > 1, rulesVersion >= 20);
  }
});

function beaconSurvey(rulesVersion, { bodyRange, count = 1 }) {
  const { w, receiver, target } = setup(910000, rulesVersion);
  const site = 1000000, rx = site - bodyRange;
  Object.assign(receiver, { x: rx }); Object.assign(target, { x: rx + 1 });
  w.bodies = [{ id: "root", name: "Root", kind: "planet", radius: 10, mu: 0 },
    { id: "site", name: "Site", kind: "moon", parentId: "root", radius: 10, mu: 0,
      orbitRadius: site, phase: 0, period: 1e30, direction: 1 }];
  const history = point => [0, 15, 30].map(time => ({ time, alive: true, layer: 0, segment: 0, x: 0, y: 0,
    vx: 0, vy: 0, signature: 1, effects: [], sensors: [], ...point }));
  const sensor = { id: "aperture", moduleIds: [receiver.inventory.find(m => m.type === "sensor").id], mode: "fixed",
    heading: 0, width: .6, active: false, count: 1, schedule: receiver.systems.sensor.schedule };
  receiver.systems.sensor.groups = [sensor];
  w.history = { [receiver.id]: history({ side: "a", x: rx, sensorPrograms: [sensor] }) };
  w.moduleHistory = {};
  w.relics = Array.from({ length: count }, () =>
    ({ kind: "body", bodyId: "site", history: history({ x: site, anchored: true, bodyId: "site" }) }));
  Object.assign(w, { time: 30, pendingReports: [], nextSurvey: {} });
  S.sense(w);
  const beacons = w.pendingReports.filter(r => r.side === "a" && r.type === "beacon").map(r => r.data);
  assert.equal(beacons.length, 1, JSON.stringify({ rulesVersion, bodyRange, count }));
  return beacons[0];
}

test("v20 beacon spectrumSigma follows measured SNR, not the hidden true range; v19 unchanged", () => {
  for (const rulesVersion of [19, 20]) {
    const [near, far] = [1, 2].map(scale =>
      beaconSurvey(rulesVersion, { bodyRange: 50000 * scale, count: scale ** 2 }));
    assert.equal(near.sigma, far.sigma);
    if (rulesVersion >= 20) assert.equal(near.spectrumSigma, far.spectrumSigma);
    else assert.ok(Math.abs(far.spectrumSigma / near.spectrumSigma - 2) < 1e-9);
    assert.ok(near.spectrumSigma > 0.02);
  }
  // A genuine relic's SNR-implied range is its range up to the R79 1 dB flux readout
  // noise; that draw is keyed to the exposure, not the range, so the v20 range scaling
  // matches v19 exactly while each value carries the same bounded flux error.
  const [[a19, a20], [b19, b20]] = [50000, 60000].map(bodyRange =>
    [19, 20].map(rulesVersion => beaconSurvey(rulesVersion, { bodyRange })));
  for (const [v19, v20] of [[a19, a20], [b19, b20]]) {
    assert.ok(v19.spectrumSigma > 0.02);
    const dB = 20 * Math.log10(v19.spectrumSigma / v20.spectrumSigma);
    assert.ok(dB !== 0 && Math.abs(dB) < 4, `implied flux error ${dB} dB`);
  }
  assert.ok(Math.abs(b20.spectrumSigma / a20.spectrumSigma - b19.spectrumSigma / a19.spectrumSigma) < 1e-12);
});

// R79: v20 reports received flux with a log-normal 1 dB readout error; the reported
// SNR follows from the same draw. Detection still uses the physical SNR.
const dB = (measured, clean) => 10 * Math.log10(measured / clean);
const sd = xs => { const m = mean(xs); return Math.sqrt(mean(xs.map(x => (x - m) ** 2))); };
function surveyContacts(rulesVersion) {
  const w = surveyFixture(rulesVersion), out = [];
  for (const seed of SEEDS) {
    Object.assign(w, { seed, pendingReports: [], nextSurvey: {} });
    S.sense(w);
    out.push(...w.pendingReports.filter(r => r.side === "a" && r.type === "contact").map(r => r.data));
  }
  return out;
}

test("v20 SYSTEM and tactical measuredPower/SNR carry an unbiased 1 dB readout error from one shared draw", async () => {
  const [clean, noisy] = [19, 20].map(surveyContacts);
  assert.equal(noisy.length, SEEDS.length);
  const channels = { system: noisy.map((r, i) => [r, clean[i]]) };
  const [t19, t20] = [[], []];
  for (const seed of SEEDS.slice(0, 32)) {
    for (const [rulesVersion, rows] of [[19, t19], [20, t20]]) rows.push(...(await tactical(seed, rulesVersion, 6))
      .sort((p, q) => p.epoch - q.epoch).map(r => ({ measuredPower: r.power, measuredSNR: r.snr })));
    assert.equal(t20.length, t19.length);
  }
  assert.ok(t20.length >= 300, `tactical readouts ${t20.length}`);
  channels.tactical = t20.map((r, i) => [r, t19[i]]);
  for (const [channel, pairs] of Object.entries(channels)) {
    const power = pairs.map(([r, c]) => dB(r.measuredPower, c.measuredPower));
    const snr = pairs.map(([r, c]) => dB(r.measuredSNR, c.measuredSNR));
    assert.ok(Math.abs(mean(power)) < .15, `${channel} mean ${mean(power)} dB`);
    assert.ok(sd(power) > .85 && sd(power) < 1.15, `${channel} spread ${sd(power)} dB`);
    assert.ok(power.every((x, i) => Math.abs(x - snr[i]) < 1e-9), `${channel} power and SNR share one draw`);
    assert.ok(power.every(x => x !== 0), `${channel} no clean readout`);
  }
});

test("v19 control: measuredPower/SNR stay the clean received flux", async () => {
  // Static 1-signature target at 1000 km: power 1/R², SNR = power·signalScale·gain(.6).
  for (const r of surveyContacts(19)) {
    assert.equal(r.measuredPower, 1e-6);
    assert.equal(r.measuredSNR, 16);
  }
  const rows = await tactical(SEEDS[0], 19, 6);
  assert.ok(rows.length > 0);
  assert.equal(new Set(rows.map(r => r.power)).size, 1);
  assert.equal(new Set(rows.map(r => r.snr)).size, 1);
});

function numbers(value, out = []) {
  if (typeof value === "number") out.push(value);
  else if (value && typeof value === "object") for (const v of Object.values(value)) numbers(v, out);
  return out;
}
test("v20 delivered observations never contain the clean received power or SNR", async () => {
  const leaks = (observation, clean) => numbers(observation).filter(x =>
    clean.some(c => Math.abs(x - c) <= 1e-12 * Math.abs(c)));
  for (const seed of SEEDS.slice(0, 20)) {
    const w = surveyFixture(20);
    Object.assign(w, { seed, pendingReports: [], nextSurvey: {} });
    S.sense(w); w.time = 40; S.deliver(w);
    const observation = S.observe(w, "a");
    assert.ok(JSON.stringify(observation).includes("measuredPower"));
    const evidence = { contacts: observation.contacts, relic: observation.relic, events: observation.events };
    assert.deepEqual(leaks(evidence, [1e-6, 16]), [], `seed ${seed}`);
  }
  const clean = (await tactical(SEEDS[0], 19, 6))[0];
  const { w, receiver } = setup(SEEDS[0], 20);
  for (const time of [-1, 0]) { w.time = time; S.remember(w); }
  w.time = 0;
  const config = B.makeConfig(w, S);
  Object.assign(config, { moduleGroups: true, duration: 6, weaponsFreeAt: 6, minSNR: 1e-8,
    reportLink: "local", reportLinkByTeam: { friendly: "local", enemy: "local" } });
  const runner = Combat.createInteractiveRun(config);
  try {
    await runner.start();
    const result = await runner.advance({}, 6);
    const own = result.observations.filter(r => r.receiverId === receiver.id);
    assert.ok(own.length > 0);
    assert.deepEqual(leaks(own, [clean.power, clean.snr]), []);
  } finally { runner.close(); }
});

test("home-on-jam bearing focus follows the reported (noisy) SNR, while detection stays physical", () => {
  const input = { range: 1, strength: 1e-3, count: 1, width: 2 * Math.PI, jam: 2 }, cap = Spectral.LAW.homeOnJamCap;
  const c = { ...Combat.DEFAULTS, minSNR: 1 };
  const noisy = Combat.homingSensorResponse(input, cap, c, 2), louder = Combat.homingSensorResponse({ ...input, strength: 2e-3 }, cap, c);
  assert.equal(noisy.snr, louder.snr);
  assert.equal(noisy.sigma, louder.sigma);
  assert.notEqual(noisy.sigma, Combat.homingSensorResponse(input, cap, c).sigma);
  assert.equal(Combat.homingSensorResponse({ ...input, strength: 1e-9 }, cap, c, 1e6), null);
});
