"use strict";
require("../dev-flags.cjs").setDevFlags({ metrics: true });
// Rules v18 module spectral signatures through the ordinary SYSTEM/combat
// lanes: calibration of the real kernel against the published law, pooled
// spectra, private-information boundaries, causality and determinism.
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js"), Combat = require("../combat-model.js");
const Law = require("../spectral-law.js");
const { hash } = require("../system-service.cjs");

const TAU = Math.PI * 2, SENSOR = S.SENSOR;
const receiver = { id: "rx", side: "b", x: 0, y: 0 };
const emitter = (band, signature, extra = {}) => ({ alive: true, side: "a", groupId: "target", x: 0, y: 0, epoch: 0,
  band, signature, crossSection: .24, effects: [], sensors: [], ...extra });
const place = (signals, range) => signals.map(s => ({ ...s, x: range, y: 0 }));
const deceiver = (task, width = Math.PI) => emitter(Law.BAND.deceiver, Law.LAW.coldSignature + Law.ACTIVITY.deceiverTasked,
  { effects: [{ effect: "conceal", heading: Math.PI, width, count: 1, signalTargetId: "self", ...task }] });

// The production kernel: receiver-aperture field → module rays → unresolved
// pooling → scalar admission → lazy band readout (seeded per admitted return).
function kernel(signals, aperture) {
  const field = S.spectralField(receiver, aperture, signals), rays = [];
  for (const s of signals) {
    const ray = S.spectralRay(s, Math.atan2(s.y - receiver.y, s.x - receiver.x), Math.hypot(s.x, s.y), field, aperture, false);
    if (ray) rays.push(ray);
  }
  const resolution = Math.max(.0005, SENSOR.bearingNoise / Math.sqrt(Math.max(1, Math.min(8, TAU / Math.max(.05, aperture.width)))));
  return S.Physical.resolveReturns(rays, resolution).filter(r => Combat.sensorResponse({ range: 1, strength: r.power,
    count: aperture.count, width: aperture.width, jam: field.jam }, SENSOR)).map(r => ({ ...r, jam: field.jam }));
}
const readout = (returned, aperture, key) => Law.readout(returned.bands, { width: aperture.width, count: aperture.count,
  jam: returned.jam, signalScale: SENSOR.signalScale }, Law.stringSeed(1573, `spectrum:${key}`));
function presentRate(signals, aperture, band, samples, tag) {
  const [returned] = kernel(signals, aperture);
  assert.ok(returned, "the pooled return is admitted");
  let present = 0;
  for (let i = 0; i < samples; i++) if (readout(returned, aperture, `${tag}:${i}`).present & 1 << band) present++;
  return present / samples;
}
const close = (actual, expected, tolerance) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`);
const binomial = (p, n) => Math.sqrt(p * (1 - p) / n);

test("kernel P(present | r) matches the law's presence probability", t => {
  const aperture = { heading: 0, width: Math.PI, count: 1 };
  const drive = emitter(Law.BAND.drive, Law.activeLevel(Law.BAND.drive));
  const scale = SENSOR.signalScale * Law.gain(aperture.width);
  for (const mu of [1.5, 2.5, 3, 3.5, 5, 8]) {
    const range = Math.sqrt(drive.signature * scale / mu), n = 4000;
    const expected = Law.presenceProbability(mu), actual = presentRate(place([drive], range), aperture, Law.BAND.drive, n, `p${mu}`);
    t.diagnostic(`μ=${mu}: P(present) predicted ${expected.toFixed(4)} measured ${actual.toFixed(4)}`);
    assert.ok(Math.abs(actual - expected) <= 4 * binomial(expected, n) + .002, `μ=${mu} r=${range.toFixed(1)}: ${actual} vs ${expected}`);
  }
});

test("bands with no emission read present at the law's false-band rate", t => {
  const aperture = { heading: 0, width: TAU, count: 1 };
  const [returned] = kernel(place([emitter(Law.BAND.drive, 6.05), emitter(Law.BAND.sensor, .05)], 400), aperture);
  const silent = [Law.BAND.capture, Law.BAND.warhead, Law.bandOf("quantum-endpoint")];
  let present = 0, sum = 0, square = 0, n = 0;
  for (let i = 0; i < 20000; i++) {
    const r = readout(returned, aperture, `false:${i}`);
    for (const b of silent) { n++; sum += r.snr[b]; square += r.snr[b] ** 2; if (r.present & 1 << b) present++; }
  }
  const expected = 1 - Law.phi(Law.LAW.presenceThreshold);
  t.diagnostic(`false-band rate predicted ${expected.toFixed(5)} measured ${(present / n).toFixed(5)} (n=${n})`);
  assert.ok(Math.abs(present / n - expected) <= 4 * binomial(expected, n), `false-band ${present / n} vs ${expected}`);
  assert.ok(Math.abs(sum / n) < .02 && Math.abs(square / n - 1) < .03, "unit-variance zero-mean noise");
});

test("empirical 50% fool radius is within ±3% of r_f(N) = r_f(1)·√N", t => {
  // A concealed hot drive beside its deceiver: the drive band's median
  // classification radius moves from r_b0 to r_f = r_b0·√T.
  const aperture = width => ({ heading: 0, width, count: 1 });
  const found = [];
  for (const sensors of [1, 2, 3]) {
    const a = { ...aperture(Math.PI), count: sensors };
    const predicted = Law.foolRange({ amplitude: Law.activeLevel(Law.BAND.drive), width: a.width, deceiverWidth: Math.PI,
      bands: 1, sensors });
    const points = [];
    for (let f = .88; f <= 1.121; f += .02) {
      const signals = place([emitter(Law.BAND.drive, Law.activeLevel(Law.BAND.drive)), deceiver({ concealBands: ["drive"] })], predicted * f);
      points.push([Math.log(f), presentRate(signals, a, Law.BAND.drive, 3000, `fool${sensors}:${f.toFixed(2)}`)]);
    }
    const used = points.filter(([, p]) => p > .1 && p < .9), n = used.length;
    const mx = used.reduce((s, [x]) => s + x, 0) / n, my = used.reduce((s, [, y]) => s + y, 0) / n;
    const slope = used.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / used.reduce((s, [x]) => s + (x - mx) ** 2, 0);
    const radius = predicted * Math.exp(mx + (.5 - my) / slope);
    found.push(radius);
    t.diagnostic(`N=${sensors}: predicted r_f=${predicted.toFixed(2)} measured=${radius.toFixed(2)} (${((radius / predicted - 1) * 100).toFixed(2)}%)`);
    assert.ok(slope < 0, "presence falls with range");
    assert.ok(Math.abs(radius / predicted - 1) <= .03, `N=${sensors}: ${radius} vs ${predicted}`);
  }
  assert.ok(Math.abs(found[1] / found[0] - Math.SQRT2) < .05 && Math.abs(found[2] / found[0] - Math.sqrt(3)) < .06, "√N scaling");
  // Concealing a loud band genuinely reduces the scalar return as well.
  const open = kernel(place([emitter(Law.BAND.drive, 6.05), deceiver({ concealBands: ["deceiver"] })], 500), aperture(Math.PI))[0];
  const hidden = kernel(place([emitter(Law.BAND.drive, 6.05), deceiver({ concealBands: ["drive"] })], 500), aperture(Math.PI))[0];
  assert.ok(hidden.power < open.power / 5, "concealing the drive band lowers admission power");
});

test("a projected band is indistinguishable at the observer from the real activity", () => {
  // Load .5/.3 projects exactly a raised shield's +.5 into the shield band.
  const width = TAU / (Law.ACTIVITY.shieldRaised / Law.LAW.projectionGain), aperture = { heading: 0, width: Math.PI / 2, count: 2 };
  const fake = place([emitter(Law.BAND.shield, .05), deceiver({ concealBands: [], projectBands: ["shield"] }, width)], 900);
  const real = place([emitter(Law.BAND.shield, .55), deceiver({ concealBands: ["warhead"] }, width)], 900);
  const [a] = kernel(fake, aperture), [b] = kernel(real, aperture);
  assert.ok(Math.abs(a.power / b.power - 1) < 1e-12);
  for (let i = 0; i < Law.BAND_COUNT; i++) assert.ok(Math.abs(a.bands[i] - b.bands[i]) <= 1e-15 * b.power, `band ${i}`);
  for (let i = 0; i < 50; i++)
    assert.deepEqual(Law.spectrumEvidence(readout(a, aperture, `same:${i}`)), Law.spectrumEvidence(readout(b, aperture, `same:${i}`)));
  // Capture and warhead projections cannot exceed the cold level.
  const capped = place([deceiver({ concealBands: [], projectBands: ["capture", "warhead"] }, .1)], 100);
  const [c] = kernel(capped, aperture);
  assert.ok(c.bands[Law.BAND.capture] <= Law.LAW.coldSignature / 100 ** 2 * (1 + 1e-12));
  assert.ok(c.bands[Law.BAND.warhead] <= Law.LAW.coldSignature / 100 ** 2 * (1 + 1e-12));
});

test("unresolved hulls pool into one return carrying the summed band vector", () => {
  const aperture = { heading: 0, width: Math.PI, count: 1 };
  const one = place([emitter(Law.BAND.drive, 6.05), emitter(Law.BAND.laser, .35)], 1000);
  const two = place([emitter(Law.BAND.capture, .05, { groupId: "other" }), emitter(Law.BAND.laser, .05, { groupId: "other" })], 1000);
  const pooled = kernel([...one, ...two], aperture);
  assert.equal(pooled.length, 1, "coincident hulls are unresolved");
  const separate = [kernel(one, aperture)[0], kernel(two, aperture)[0]];
  for (let b = 0; b < Law.BAND_COUNT; b++) assert.ok(Math.abs(pooled[0].bands[b] - separate[0].bands[b] - separate[1].bands[b]) < 1e-18);
  const evidence = Law.spectrumEvidence(readout(pooled[0], aperture, "pool"));
  assert.deepEqual(Object.keys(evidence).sort(), ["law", "present", "snr", "theta"], "no group count or identity");
});

function world(version, modulesA, range = 200) {
  const w = S.create(1573, 12, { rulesVersion: version });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival); plan.ships = [plan.ships[0]]; plan.speed = 0;
    plan.ships[0].modules = side === "a" ? modulesA : { sensor: 1, drive: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  for (const s of w.ships) {
    Object.assign(s, { x: s.side === "b" ? range : 0, y: 0, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
    Object.assign(s.systems.sensor, { mode: "fixed", heading: Math.PI, width: TAU, active: false });
  }
  w.history = {}; w.moduleHistory = {};
  return w;
}
const reports = w => w.pendingReports.filter(r => r.type === "contact" && r.side === "b").map(r => r.data);

test("v17 worlds carry no spectral fields; v18 contacts fuse bounded band states", () => {
  for (const version of [17, 18]) {
    const w = world(version, { drive: 2, laser: 2, capture: 1, deceiver: 1 });
    Object.assign(w.ships.find(s => s.side === "a").systems.deceiver, { mode: "fixed", heading: 0, width: TAU, effect: "conceal",
      signalTargetId: "self", ...(version === 18 ? { concealBands: ["laser"], projectBands: ["shield"] } : {}) });
    for (const time of [0, 15, 30]) { w.time = time; S.remember(w); }
    w.pendingReports = []; S.sense(w);
    const sensed = reports(w);
    assert.ok(sensed.length);
    if (version === 17) {
      assert.ok(sensed.every(r => !("spectrum" in r)));
      assert.ok(Object.values(w.moduleHistory).flat().every(p => !("band" in p)), "v17 history is unchanged");
      continue;
    }
    assert.ok(sensed.every(r => Law.validSpectrum(r.spectrum)));
    // A cold shield module reads as an active shield through projection.
    assert.ok(sensed.some(r => r.spectrum.present & 1 << Law.BAND.shield));
    w.time = 31; S.deliver(w);
    const contacts = w.intel.b.contacts.filter(c => c.bands);
    assert.ok(contacts.length && contacts.every(c => Law.validBands(c.bands)));
    const text = JSON.stringify(S.observe(w, "b"));
    for (const secret of ["concealBands", "projectBands", '"absent"', '"concealed"'])
      assert.ok(!text.includes(secret), `observer view leaks ${secret}`);
    for (const c of contacts) for (const v of Object.values(c.bands))
      if (v.state === "not-detected") assert.ok(v.upperBound > 0 && v.upperBound <= 1);
  }
});

test("the operator readout meter counts exactly the executed lazy band draws; v17 performs none", () => {
  for (const version of [17, 18]) {
    const w = world(version, { drive: 2, laser: 2, capture: 1, deceiver: 1 });
    for (const time of [0, 15, 30]) { w.time = time; S.remember(w); }
    w.pendingReports = [];
    const before = Law.readoutMeter(); S.sense(w); const after = Law.readoutMeter();
    assert.equal(after.coverage, "band-readout-v1");
    const spectra = w.pendingReports.filter(r => r.type === "contact" && r.data.spectrum).length;
    assert.equal(after.bandReadouts - before.bandReadouts, spectra);
    assert.equal(after.bandDraws - before.bandDraws, spectra * Law.BAND_COUNT);
    assert.ok(version === 17 ? spectra === 0 : spectra > 0);
    assert.ok(!/bandReadouts|bandDraws|band-readout-v1/.test(JSON.stringify(w)), "the meter is never world state");
  }
});

test("band readouts respect light-time: activity is invisible until its light arrives", () => {
  const range = 1000, delay = range / S.rulesFor(world(18, { drive: 1 })).lightSpeed;
  const drive = w => S.Spectral.BAND.drive;
  const sample = at => {
    const w = world(18, { drive: 3, sensor: 1 }, range);
    for (const time of [0, 15, 29.99, 30, 30.01]) { w.time = time; S.remember(w); }
    // Ignite at t = 30: only the emitted drive state changes.
    const target = w.ships.find(s => s.side === "a");
    for (const m of target.inventory.filter(m => m.type === "drive"))
      for (const point of w.moduleHistory[m.id]) if (point.time >= 30) point.signature += SENSOR.warmSignature;
    w.time = at; w.pendingReports = []; S.sense(w);
    const [r] = reports(w);
    return r.spectrum.snr[drive()];
  };
  const before = sample(30 + delay * .5), after = sample(30 + delay * 1.5);
  // Cold μ ≈ .3; three warm drives give μ ≈ 36 at 1000 km in a 360° aperture.
  assert.ok(before < Law.LAW.presenceThreshold, `drive light has not arrived: ${before}`);
  assert.ok(after > 25, `drive light arrived: ${after}`);
});

test("v18 tactical engagements produce bands and continue deterministically from a runtime checkpoint", async () => {
  let w = S.create(1573, 12, { rulesVersion: 18 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 2, sensor: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { x: 4e6 + i * 300, y: 0, vx: 0, vy: 0 });
    Object.assign(ship.systems.sensor, { mode: "fixed", width: TAU, active: true });
  }
  await B.enter(w, S, [w.ships.map(ship => ship.id)]);
  assert.equal(w.engagement.config.spectralLaw, Law.LAW.id);
  Object.assign(w.engagement.config, { c: 1000, signalScale: 2e6 });
  w = S.clone(w);
  await B.advance(w, S, 5); await B.advance(w, S, 1); await B.advance(w, S, 0);
  const wire = value => JSON.parse(JSON.stringify(value));
  const checkpoint = wire(await B.exportRuntime(w, S)), warm = S.clone(w);
  await B.restoreRuntime(warm, S, checkpoint);
  for (const state of [w, warm]) await B.advance(state, S, 2);
  assert.equal(hash(warm), hash(w));
  const banded = w.intel.a.contacts.concat(w.intel.b.contacts).filter(c => c.bands);
  assert.ok(banded.length, "tactical contacts carry fused bands");
  assert.ok(banded.every(c => Law.validBands(c.bands)));
});

test("v18 jamming is not a cloak: close range burns through and the jammer stays conspicuous inside its cone; v17 is unchanged", () => {
  const sigmaLock = 1.2 / Math.sqrt(-2 * Math.log(1 - SENSOR.hitThreshold));
  const run = (version, range, inCone, active, samples = 12) => {
    const out = { drive: 0, deceiver: 0, n: 0, position: [] };
    for (let k = 0; k < samples; k++) {
      const w = world(version, { drive: 7, sensor: 1, laser: 2, shield: 1, deceiver: 1 }, range);
      Object.assign(w.ships.find(s => s.side === "b").systems.sensor, { active });
      Object.assign(w.ships.find(s => s.side === "a").systems.deceiver, { mode: "fixed", heading: inCone ? 0 : Math.PI,
        width: Math.PI / 3, effect: "jam", signalTargetId: "self" });
      for (const time of [0, 15, 30 + k]) { w.time = time; S.remember(w); }
      w.pendingReports = []; S.sense(w);
      for (const r of reports(w)) {
        out.n++;
        if (r.positionSigma !== undefined) out.position.push(r.positionSigma);
        if (r.spectrum?.present & 1 << Law.BAND.drive) out.drive++;
        if (r.spectrum?.present & 1 << Law.BAND.deceiver) out.deceiver++;
      }
    }
    // No ranged report at all is also no lock (the round-trip echo failed).
    return { ...out, drive: out.drive / out.n, deceiver: out.deceiver / out.n,
      position: out.position.length ? Math.max(...out.position) : Infinity };
  };
  // Cold seven-drive bank: r²(1 + min(J, 15)) = k gives ≈121 km (¼ of 483 km) in a 360° aperture.
  const k = 7 * Law.LAW.coldSignature * SENSOR.signalScale / Law.LAW.presenceThreshold;
  const burn = Law.jammedRadius(k, SENSOR.jamPower * SENSOR.signalScale);
  assert.ok(burn > 110 && burn < 130, `passive burn-through ${burn}`);
  for (const range of [100, 500, 1500]) {
    const inside = run(18, range, true, false), outside = run(18, range, false, false);
    assert.ok(inside.n && outside.n, "the jammer's hull is detected in and out of the cone");
    assert.ok(inside.deceiver >= outside.deceiver, `${range} km: jammer band ${inside.deceiver} in cone vs ${outside.deceiver} outside`);
    assert.ok(inside.deceiver > .5, `${range} km: the jammer is classified inside its own cone`);
  }
  assert.ok(run(18, 100, true, false).drive > .8, "passive drive classification burns through at 100 km");
  assert.ok(run(18, 500, true, false).drive < .2, "and is denied beyond the burn-through radius");
  const lock = run(18, 100, true, true), far = run(18, 500, true, true);
  assert.ok(lock.position < sigmaLock, `active lock burns through at 100 km: σ ${lock.position}`);
  assert.ok(far.position > sigmaLock, `no single-return lock at 500 km: σ ${far.position}`);
  // v17 keeps its uncapped law: σ ≈ .004·√(5·scale) km at any close range.
  const legacy = run(17, 100, true, true, 1);
  assert.ok(Math.abs(legacy.position - SENSOR.bearingNoise * Math.sqrt(1 + SENSOR.jamPower * SENSOR.signalScale / 1e4) * 100) < .5,
    `v17 lock error ${legacy.position}`);
});

test("v18 jam leakage is never band evidence: a jammer cannot fake warhead, capture or absent-module bands", () => {
  const Orders = require("../captain-orders.js"), UI = require("../tactical-ui.js");
  const missing = ["sensor", "laser", "shield", "capture", "warhead"];
  // Kernel: a lone jamming deceiver's pooled band vector carries only its own band, at every range.
  const jammer = { ...deceiver({}), effects: [{ effect: "jam", heading: Math.PI, width: Math.PI / 3, count: 1, signalTargetId: "self" }] };
  for (const range of [10, 100, 1000]) for (const heading of [0, Math.PI]) {
    const [returned] = kernel(place([jammer], range), { heading, width: TAU, count: 1 });
    assert.ok(returned.bands[Law.BAND.deceiver] > 0);
    for (let b = 0; b < Law.BAND_COUNT; b++) if (b !== Law.BAND.deceiver) assert.equal(returned.bands[b], 0, `${range} km band ${b}`);
  }
  // Ordinary SYSTEM sensing: a closing jammer hull with only drives and a deceiver, passive and active observers.
  let contacts = 0;
  for (const range of [30, 100, 300, 1000, 3000]) for (const inCone of [true, false]) for (const active of [false, true]) {
    const w = world(18, { drive: 2, deceiver: 1 }, range);
    const a = w.ships.find(s => s.side === "a"), b = w.ships.find(s => s.side === "b");
    a.vx = 20;
    Object.assign(b.systems.sensor, { active });
    Object.assign(a.systems.deceiver, { mode: "fixed", heading: inCone ? 0 : Math.PI, width: Math.PI / 3, effect: "jam", signalTargetId: "self" });
    for (const time of [0, 10, 20, 30]) {
      w.time = time; S.remember(w); w.pendingReports = []; S.sense(w);
      for (const r of reports(w)) for (const kind of missing)
        assert.ok(!(r.spectrum?.present & 1 << Law.bandOf(kind)), `${range} km ${inCone ? "in" : "out of"} cone: ${kind} read present`);
      w.time = time + 5; S.deliver(w);
    }
    const own = { x: b.x, y: b.y, vx: 0, vy: 0 };
    for (const c of w.intel.b.contacts.filter(c => c.bands)) {
      contacts++;
      assert.ok(!UI.bandStrip(c.bands, w.time, Law).seen.some(e => e.kind === "warhead" && e.state === "present"), "no WARHEAD · CLOSING");
      for (const band of missing) for (const extra of [{ maxAgeSeconds: 60 }, { maxAgeSeconds: 30, closing: true }])
        assert.deepEqual(Orders.contactBandMatches({ band, minConfidence: .5, ...extra }, [c], { ...own, layer: c.layer }, w.time), [],
          `${range} km: contact-band/nearestBand ${band}`);
    }
  }
  assert.ok(contacts > 10, "the jammer hull is detected and fused into banded contacts");
});

test("v18 active ranging is a round-trip echo: the predicted 1/R⁴ radius, √8 farther for a cued beam than a 360° sweep; v17 is unchanged", () => {
  const sense = (version, range, width, ablate = 0) => {
    const w = world(version, { drive: 3, sensor: 1, laser: 1 }, range);
    w.ships.find(s => s.side === "a").inventory.filter(m => m.type === "drive").slice(0, ablate).forEach(m => { m.hp = 0; });
    Object.assign(w.ships.find(s => s.side === "b").systems.sensor, { width, heading: Math.PI, active: true });
    for (const time of [0, 15, 30]) { w.time = time; S.remember(w); }
    w.pendingReports = []; S.sense(w);
    return reports(w).map(r => r.kind);
  };
  // Five live modules reflect 5/8 of the 8-module reference hull's Σσ = 1.44.
  const sigma = 5 * Law.LAW.moduleCrossSection;
  close(sigma, .9, 1e-12);
  const sweep = Law.activeRange({ crossSection: sigma, txWidth: TAU }), cued = Law.activeRange({ crossSection: sigma, txWidth: .55 });
  close(cued / sweep, Math.sqrt(8), 1e-9);
  for (const [width, range] of [[TAU, sweep], [.55, cued]]) {
    assert.deepEqual(sense(18, .9 * range, width), ["track"], `v18 ranges inside its echo radius (${width})`);
    assert.deepEqual(sense(18, 1.1 * range, width), ["bearing"], `beyond it the hull is still a passive bearing (${width})`);
    // v17's one-way reflection still ranges at three times that radius.
    assert.deepEqual(sense(17, 3 * range, width), ["track"], `v17 law is unchanged (${width})`);
  }
  // Ablated hardware reflects nothing: with three drives destroyed only two modules echo.
  const ablated = Law.activeRange({ crossSection: 2 * Law.LAW.moduleCrossSection, txWidth: .55 });
  close(ablated / cued, (2 / 5) ** .25, 1e-9);
  assert.deepEqual(sense(18, .9 * ablated, .55, 3), ["track"]);
  assert.deepEqual(sense(18, 1.1 * ablated, .55, 3), ["bearing"], "ablated modules add no cross-section");
});

test("the combat lane ranges with the same round-trip echo radius as SYSTEM; v17 is unchanged", async () => {
  const tracked = async (version, range) => {
    let w = S.create(1573, 12, { rulesVersion: version });
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
      plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
      plan.ships[0].modules = side === "a" ? { drive: 3, sensor: 1, laser: 1 } : { drive: 2, sensor: 1, capture: 1 };
      S.deploy(w, side, plan);
    }
    for (const ship of w.ships) {
      Object.assign(ship, { x: 4e6 + (ship.side === "b" ? range : 0), y: 0, vx: 0, vy: 0 });
      Object.assign(ship.systems.sensor, ship.side === "b" ? { mode: "fixed", heading: Math.PI, width: .55, active: true }
        : { mode: "fixed", heading: 0, width: TAU, active: false });
    }
    await B.enter(w, S, [w.ships.map(ship => ship.id)]);
    w = S.clone(w);
    await B.advance(w, S, 20);
    return w.intel.b.contacts.some(c => c.kind === "track");
  };
  const cued = Law.activeRange({ crossSection: 5 * Law.LAW.moduleCrossSection, txWidth: .55 });
  assert.equal(await tracked(18, .9 * cued), true);
  assert.equal(await tracked(18, 1.1 * cued), false);
  assert.equal(await tracked(17, 1.1 * cued), true);
});

// Home-on-jam scenes: side-a hulls at given positions, one passive side-b receiver at the origin.
function scene(ships, rxWidth = TAU) {
  const w = S.create(1573, 12, { rulesVersion: 18 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival); plan.speed = 0;
    plan.ships = side === "a" ? ships.map((s, i) => ({ ...plan.ships[i], modules: s.modules }))
      : [{ ...plan.ships[0], modules: { sensor: 1, drive: 1, capture: 1 } }];
    S.deploy(w, side, plan);
  }
  const a = w.ships.filter(s => s.side === "a"), b = w.ships.find(s => s.side === "b");
  Object.assign(b, { x: 0, y: 0, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
  Object.assign(b.systems.sensor, { mode: "fixed", heading: 0, width: rxWidth, active: false });
  ships.forEach((spec, i) => {
    Object.assign(a[i], { x: spec.x, y: spec.y, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
    if (spec.jam) Object.assign(a[i].systems.deceiver, { mode: "fixed", heading: Math.atan2(-spec.y, -spec.x), width: spec.jam,
      effect: "jam", signalTargetId: "self" });
  });
  w.history = {}; w.moduleHistory = {};
  for (const time of [0, 15, 30]) { w.time = time; S.remember(w); }
  w.pendingReports = []; S.sense(w);
  return reports(w);
}
const jammerAt = (x, y, jam = TAU) => ({ modules: { drive: 2, deceiver: 1 }, x, y, jam });
const nearest = (sensed, bearing) => sensed.find(r => Math.abs(r.bearing - bearing) < .02);

test("v18 home-on-jam: a jammer's own jam tightens its bearing, never yields range, and other jammers still degrade it", () => {
  // A lone jammer at 5,000 km: a narrower jam arc radiates more toward the receiver and is localized better.
  const sigmas = [TAU, Math.PI, Math.PI / 4].map(width => {
    const [r] = scene([jammerAt(5000, 0, width)]);
    assert.equal(r.kind, "bearing", "home-on-jam gives no range");
    assert.ok(r.spectrum.present & 1 << Law.BAND.deceiver, "the jammer announces its type");
    return r.bearingSigma;
  });
  assert.ok(sigmas[0] > sigmas[1] && sigmas[1] > sigmas[2], `σ falls as jam rises: ${sigmas}`);
  // Without home-on-jam its own J = .4 would widen the threshold bearing: σ = .004·√1.4.
  assert.ok(sigmas[0] < SENSOR.bearingNoise, `${sigmas[0]} tighter than the unjammed threshold bearing`);
  // It stays detected and identified where it blinds the receiver to a cold hull behind it.
  const cold = { modules: { drive: 3 }, x: 1400, y: 100 }, behind = Math.atan2(100, 1400);
  assert.ok(nearest(scene([cold]), behind), "the cold hull is detected without jam");
  const jammed = scene([jammerAt(1000, 0), cold]);
  assert.equal(nearest(jammed, behind), undefined, "the jammer blinds the receiver to the cold hull");
  const loud = nearest(jammed, 0);
  assert.ok(loud && loud.kind === "bearing" && loud.spectrum.present & 1 << Law.BAND.deceiver);
  close(loud.bearingSigma, .0005, 1e-12);
  // A second jammer at another bearing is noise for the first jammer's bearing.
  const pair = nearest(scene([jammerAt(5000, 0), jammerAt(5000, 1500)]), 0);
  assert.ok(pair.bearingSigma > sigmas[0], `second jammer degrades the first: ${pair.bearingSigma} vs ${sigmas[0]}`);
  // Two jammers combined into one return (same hull, or hulls too close to
  // resolve) are both its signal: double the jam, no J_other, a tighter bearing.
  const twin = nearest(scene([{ modules: { drive: 2, deceiver: 2 }, x: 5000, y: 0, jam: TAU }]), 0);
  const coLocated = scene([jammerAt(5000, 0), jammerAt(5000, .5)]);
  assert.equal(coLocated.length, 1, "co-located jammers pool into one return");
  for (const r of [twin, coLocated[0]]) assert.ok(r.bearingSigma < sigmas[0] / 1.2, `combined jam is signal: ${r.bearingSigma} vs ${sigmas[0]}`);
  close(coLocated[0].bearingSigma, twin.bearingSigma, .02 * twin.bearingSigma);
});
