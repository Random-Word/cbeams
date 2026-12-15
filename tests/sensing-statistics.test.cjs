"use strict";
// Bearing/range calibration: NEES = residual²/σ² of delivered readouts at known
// stationary truth. A reported σ that is 1σ gives mean NEES ≈ 1. SYSTEM survey bearing/delay noise is Gaussian at σ. Ported from the research statistics oracle.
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
  for (const seed of SEEDS.slice(0, 32)) rows.push(...await tactical(seed, 21, 6));
  assert.ok(rows.length >= 300, `readouts ${rows.length}`);
  const value = nees(rows);
  assert.ok(value >= .8 && value <= 1.2, `module NEES ${value}`);
});

test("v20 SYSTEM survey contact, body and operation bearings are Gaussian at the reported sigma", () => {
  const channels = survey(21);
  for (const [channel, rows] of Object.entries(channels)) {
    assert.equal(rows.length, SEEDS.length, channel);
    const value = nees(rows), tail = beyond(rows);
    assert.ok(value >= .8 && value <= 1.2, `${channel} NEES ${value}`);
    // Gaussian: P(|z|>1) ≈ 0.317; the uniform law has none.
    assert.ok(tail > .25 && tail < .39, `${channel} |z|>1 fraction ${tail}`);
  }
});

test("v20 SYSTEM active ranging delay noise is Gaussian at delayNoise", () => {
  const rows = activeRanging(21);
  assert.equal(rows.length, SEEDS.length);
  const value = nees(rows);
  assert.ok(value >= .8 && value <= 1.2, `range NEES ${value}`);
  assert.ok(beyond(rows) > .25, "Gaussian range residuals exceed one sigma");
});

// B4: reported track uncertainty scales with the delivered estimate's range, so
// it cannot reveal the hidden true range.
test("v20 track positionSigma follows the estimate's range, not the true range", () => {
  const seeds = SEEDS.slice(0, 20);
  for (const rulesVersion of [21]) {
    const rows = activeRanging(rulesVersion, 150, seeds);
    assert.equal(rows.length, seeds.length);
    for (const { data } of rows) {
      const estimateRange = Math.hypot(data.x - data.receiverX, data.y - data.receiverY);
      const expected = Math.max(0.1, estimateRange * data.bearingSigma);
      assert.ok(Math.abs(data.positionSigma - expected) < 1e-12, `v${rulesVersion}: ${data.positionSigma} vs ${expected}`);
    }
    const ratios = new Set(rows.map(r => (r.data.positionSigma / r.data.bearingSigma).toFixed(6)));
    assert.ok(ratios.size > 1);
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

test("v20 beacon spectrumSigma follows measured SNR, not the hidden true range", () => {
  for (const rulesVersion of [21]) {
    const [near, far] = [1, 2].map(scale =>
      beaconSurvey(rulesVersion, { bodyRange: 50000 * scale, count: scale ** 2 }));
    assert.equal(near.sigma, far.sigma);
    assert.equal(near.spectrumSigma, far.spectrumSigma);
    assert.ok(near.spectrumSigma > 0.02);
  }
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
  const noisy = surveyContacts(21);
  assert.equal(noisy.length, SEEDS.length);
  const channels = { system: noisy.map(r => [r, { measuredPower: 1e-6, measuredSNR: 16 }]) };
  const native = [];
  for (const seed of SEEDS.slice(0, 32)) native.push(...await tactical(seed, 21, 6));
  assert.ok(native.length >= 300, `tactical readouts ${native.length}`);
  // The target contributes two cold modules and a raised shield in the native fixture.
  const power = (2 * Spectral.LAW.coldSignature + Spectral.ACTIVITY.shieldRaised) / 1000 ** 2;
  const snr = power * S.SENSOR.signalScale * Spectral.gain(.6);
  channels.tactical = native.map(r => [{ measuredPower: r.power, measuredSNR: r.snr },
    { measuredPower: power, measuredSNR: snr }]);
  for (const [channel, pairs] of Object.entries(channels)) {
    const power = pairs.map(([r, c]) => dB(r.measuredPower, c.measuredPower));
    const snr = pairs.map(([r, c]) => dB(r.measuredSNR, c.measuredSNR));
    assert.ok(Math.abs(mean(power)) < .15, `${channel} mean ${mean(power)} dB`);
    assert.ok(sd(power) > .85 && sd(power) < 1.15, `${channel} spread ${sd(power)} dB`);
    assert.ok(power.every((x, i) => Math.abs(x - snr[i]) < 1e-9), `${channel} power and SNR share one draw`);
    assert.ok(power.every(x => x !== 0), `${channel} no clean readout`);
  }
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
    const w = surveyFixture(21);
    Object.assign(w, { seed, pendingReports: [], nextSurvey: {} });
    S.sense(w); w.time = 40; S.deliver(w);
    const observation = S.observe(w, "a");
    assert.ok(JSON.stringify(observation).includes("measuredPower"));
    const evidence = { contacts: observation.contacts, relic: observation.relic, events: observation.events };
    assert.deepEqual(leaks(evidence, [1e-6, 16]), [], `seed ${seed}`);
  }
  const { w, receiver } = setup(SEEDS[0], 21);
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
    assert.deepEqual(leaks(own, [6e-7, 9.6]), []);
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

test("home-on-active uses only the noisy active share for focus and the total physical SNR for detection", () => {
  const c = S.SENSOR, cap = Spectral.LAW.homeOnActiveCap;
  const input = { range: 2000, strength: 1e5, count: 1, width: 2 * Math.PI };
  const respond = (strength, flux = 1, overrides = {}) =>
    Combat.homingSensorResponse({ ...input, ...overrides }, cap, c, flux, strength);
  const passive = respond(0, 2);
  assert.equal(passive.sigma, Combat.sensorResponse(input, c).sigma);
  assert.equal(respond(100).sigma, passive.sigma / 8);
  assert.equal(respond(100).sigma, .0005);
  const active = respond(1.28), louder = respond(1.28, 2), jammed = respond(1.28, 1, { jam: 1 });
  assert.ok(Math.abs(active.sigma - passive.sigma / Math.sqrt(8)) < 1e-12);
  assert.ok(Math.abs(louder.sigma - active.sigma / Math.SQRT2) < 1e-12);
  assert.equal(louder.snr, passive.snr);
  assert.ok(Math.abs(jammed.sigma - 2 * active.sigma) < 1e-12);
  assert.equal(respond(1.28, 1, { strength: 10 }).sigma, active.sigma);
  assert.equal(respond(1.28, 100, { strength: .01 }), null);
});

function activeExposure({ receivers = 1, active = true, heading = Math.PI, conceal = false } = {}) {
  const w = S.create(SEEDS[0], 73);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0;
    plan.ships = plan.ships.slice(0, side === "a" ? receivers : 1);
    for (const ship of plan.ships) ship.modules = side === "a" ? { drive: 1, sensor: 1 } : { drive: 6, sensor: 2, deceiver: 1 };
    S.deploy(w, side, plan);
  }
  const target = w.ships.at(-1), scouts = w.ships.slice(0, -1), schedule = { period: 2, duty: 1, phase: 0 };
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 0, x: 4000000 + (ship === target ? 2000 : 0),
      y: ship === target ? 0 : (i - (receivers - 1) / 2) * 1000, vx: 0, vy: 0, flight: { mode: "coast" } });
    Object.assign(ship.systems.sensor, { mode: "fixed", heading: 0, width: 2 * Math.PI, active: false, schedule });
  }
  Object.assign(target.systems.sensor, { active, heading, width: Math.PI / 4 });
  target.flight = { mode: "burn", heading: 0, power: 1, duration: 60, startedAt: -1 };
  if (conceal) Object.assign(target.systems.deceiver, { effect: "conceal", signalTargetId: "self",
    mode: "fixed", heading: Math.PI, width: Math.PI / 2, concealBands: ["sensor"], schedule });
  for (const time of [-1, 0]) { w.time = time; S.remember(w); }
  return { w, target, scouts };
}

async function tacticalExposure(options) {
  const { w, target, scouts } = activeExposure(options), duration = 8;
  const config = B.makeConfig(w, S);
  Object.assign(config, { duration, mu: 0, centralRadius: 0, reportLink: "local",
    reportLinkByTeam: { friendly: "local", enemy: "local" } });
  Object.assign(config.bodies.find(body => body.id === target.id).orders.navigation, target.flight);
  const run = Combat.createInteractiveRun(config, { retainContacts: true });
  try {
    await run.start();
    const result = await run.advance({}, duration);
    assert.ok(result.frame.bodies.find(body => body.id === target.id).vx > 0, "target must be burning");
    const friends = new Set(scouts.map(s => s.id));
    const rays = result.observations.filter(r => friends.has(r.receiverId) && !r.transport);
    const contacts = result.frame.contacts.filter(q => q.ownerId === scouts[0].id);
    return { rays, contacts };
  } finally { run.close(); }
}

test("tactical passive bearings tighten on an in-arc beam, not on drive heat, an off-axis beam or a concealed sensor band", async () => {
  const plain = await tacticalExposure({ active: false }), beam = await tacticalExposure();
  const away = await tacticalExposure({ heading: 0 }), concealed = await tacticalExposure({ conceal: true });
  for (const { rays, contacts } of [plain, beam, away, concealed]) {
    assert.ok(rays.length >= 6);
    assert.ok(rays.every(r => r.kind === "bearing" && r.channel === "scout" && !("incomingRange" in r)));
    assert.ok(contacts.length > 0 && contacts.every(c => c.kind === "bearing" && !Number.isFinite(c.positionSigma)));
  }
  const sigma = ({ rays }) => mean(rays.map(r => r.bearingSigma));
  assert.ok(sigma(beam) < sigma(plain) / 6);
  assert.equal(sigma(plain), sigma(away));
  assert.ok(sigma(concealed) > sigma(beam) * 3);
});

test("two tactical passive receivers cross-fix a burning active transmitter with much lower position uncertainty", async () => {
  const fix = async active => {
    const { rays, contacts } = await tacticalExposure({ receivers: 2, active });
    assert.equal(new Set(rays.map(r => r.sourceId)).size, 2);
    assert.ok(rays.every(r => r.kind === "bearing" && r.channel === "scout"));
    const contact = contacts.find(q => q.kind === "track" && q.channel === "passive-cross-fix");
    assert.ok(contact && contact.crossFix.originCount === 2);
    return contact.positionSigma;
  };
  const passive = await fix(false), active = await fix(true);
  assert.ok(active < passive * .4, `${active} km with beam vs ${passive} km without beam`);
});

test("strategic scouts also home on an active beam without acquiring coded range", () => {
  const read = active => {
    const { w } = activeExposure({ active });
    S.sense(w, { survey: false });
    const reports = w.pendingReports.filter(r => r.side === "a" && r.type === "contact");
    assert.equal(reports.length, 1);
    const { data } = reports[0];
    assert.equal(data.kind, "bearing");
    assert.equal(data.channel, "scout");
    return data.bearingSigma;
  };
  assert.ok(read(true) < read(false) / 6);
});
