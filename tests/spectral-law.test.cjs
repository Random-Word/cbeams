"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Law = require("../spectral-law.js");

const close = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected}`);

test("one band per module kind with a reserved quantum-endpoint slot", () => {
  assert.deepEqual(Law.BANDS, ["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead", "quantum-endpoint"]);
  assert.equal(Law.bandOf("warhead"), 6);
  assert.equal(Law.bandOf("quantum-endpoint"), 7);
  assert.equal(Law.bandOf("hull"), -1);
  assert.equal(Law.emissionBand("laser"), 2);
  assert.equal(Law.emissionBand("warhead"), 6);
});

test("amplitude ordering: drive ≈ jammer > active sensor > shield > laser = deceiver > cold", () => {
  const a = Law.ACTIVITY, cold = Law.LAW.coldSignature;
  assert.ok(a.driveWarm > a.activeSensor && a.jam > a.activeSensor && a.activeSensor > a.shieldRaised &&
    a.shieldRaised > a.laserEnabled && a.laserEnabled === a.deceiverTasked && a.deceiverTasked > cold);
  assert.equal(Law.activeLevel(Law.BAND.capture), cold, "capture projection is capped at cold");
  assert.equal(Law.activeLevel(Law.BAND.warhead), cold, "no projected detonation");
  close(Law.activeLevel(Law.BAND.drive), 6.05, 1e-12, "drive cap");
});

test("k = 24 reproduces v17's conceal factor and the fool ratio √T is width independent", () => {
  for (const width of [Math.PI / 4, Math.PI, Math.PI * 2]) {
    const T = Law.transmission(Law.taskLoad(1, width, 1), width);
    close(T, .04, 1e-15, "single same-arc deceiver/sensor");
    const base = Law.classificationRange({ amplitude: .05, width });
    const fooled = Law.foolRange({ amplitude: .05, width });
    close(fooled / base, .2, 1e-12, "fool ratio");
  }
  // Power splits across pairs: concealing two bands gives T = 1/13.
  close(Law.transmission(Law.taskLoad(1, Math.PI * 2, 2), Math.PI * 2), 1 / 13, 1e-15, "split");
});

test("fool distance grows as √N with same-aperture sensor modules", () => {
  const one = Law.foolRange({ amplitude: .05, width: Math.PI * 2 });
  for (const n of [2, 3]) close(Law.foolRange({ amplitude: .05, width: Math.PI * 2, sensors: n }) / one, Math.sqrt(n), 1e-12, `N=${n}`);
});

test("published calibration ranges", () => {
  close(Law.classificationRange({ amplitude: .05, width: Math.PI * 2 }), 182.57, .01, "cold 360°");
  close(Law.classificationRange({ amplitude: .05, width: Math.PI / 4 }), 516.40, .01, "cold 45°");
  close(Law.classificationRange({ amplitude: 6, width: Math.PI * 2 }), 2000, 1e-9, "drive 360°");
  close(Law.foolRange({ amplitude: .05, width: Math.PI * 2 }), 36.51, .01, "concealed cold 360°");
});

test("projection is capped at the band's steady active level", () => {
  assert.equal(Law.projection(Law.BAND.sensor, 1), .3);
  assert.equal(Law.projection(Law.BAND.sensor, 100), Law.activeLevel(Law.BAND.sensor));
  assert.equal(Law.projection(Law.BAND.capture, 100), Law.LAW.coldSignature);
  assert.equal(Law.projection(Law.BAND.drive, 0), 0);
  const r = Law.convincingRange({ band: Law.BAND.sensor, width: Math.PI * 2 });
  close(r, Law.classificationRange({ amplitude: .3, width: Math.PI * 2 }), 1e-9, "convincing range");
});

test("presence probability is one half at μ = θ and matches the noise model", () => {
  close(Law.presenceProbability(3), .5, 1e-7, "median");
  close(Law.phi(0), .5, 1e-9, "phi(0)");
  close(Law.phi(-3), .0013499, 2e-7, "phi(-3)");
  close(Law.phi(1.96), .9750021, 2e-7, "phi(1.96)");
  close(Law.noiseSigma(0), 1, 0, "unit floor");
  close(Law.noiseSigma(100), Math.sqrt(1 + 225), 1e-12, "15% calibration");
});

test("band normals are deterministic standard normals from numeric seeds", () => {
  const draws = [];
  for (let seed = 0; seed < 20000; seed++) draws.push(Law.bandNormal(seed * 2654435761, seed % 8));
  const mean = draws.reduce((n, x) => n + x, 0) / draws.length;
  const variance = draws.reduce((n, x) => n + (x - mean) ** 2, 0) / draws.length;
  close(mean, 0, .03, "mean");
  close(variance, 1, .04, "variance");
  assert.equal(Law.bandNormal(123, 4), Law.bandNormal(123, 4));
  assert.notEqual(Law.bandNormal(123, 4), Law.bandNormal(123, 5));
  const above = draws.filter(x => x >= 3).length / draws.length;
  assert.ok(above < .004, `false band tail ${above}`);
});

test("readout pools a band vector into measured SNRs and a presence mask", () => {
  const power = new Float64Array(8);
  power[0] = 6 / 1000 ** 2; // full drive at 1,000 km
  const spectrum = Law.readout(power, { width: Math.PI * 2 }, 77);
  assert.equal(spectrum.snr.length, 8);
  assert.ok(spectrum.present & 1, "drive present");
  const evidence = Law.spectrumEvidence(spectrum);
  assert.ok(Law.validSpectrum(evidence));
  assert.equal(evidence.theta, 3);
  assert.deepEqual(Object.keys(evidence).sort(), ["law", "present", "snr", "theta"]);
});

test("fused bands report present, weak or not-detected with an upper bound, never absent", () => {
  const snr = [12, 2, .1, -.4, 0, 0, 0, 0];
  const first = Law.fuseBands(null, { law: "discrete-kind-v1", snr, present: 1, theta: 3 }, 100, 14);
  assert.ok(Law.validBands(first));
  assert.equal(first.drive.state, "present");
  assert.equal(first.sensor.state, "weak");
  assert.equal(first.laser.state, "not-detected");
  close(first.laser.upperBound, 3 / 14, 1e-3, "upper bound");
  const states = new Set(Object.values(first).map(b => b.state));
  assert.ok(!states.has("absent") && !states.has("concealed"));
  // A later readout without the drive keeps a decayed weak memory within 60 s.
  const later = Law.fuseBands(first, { law: "discrete-kind-v1", snr: [0, 0, 0, 0, 0, 0, 0, 0], present: 0, theta: 3 }, 130, 4);
  assert.equal(later.drive.state, "weak");
  close(later.drive.confidence, first.drive.confidence * .5, 2e-3, "linear decay");
  const expired = Law.fuseBands(later, { law: "discrete-kind-v1", snr: [0, 0, 0, 0, 0, 0, 0, 0], present: 0, theta: 3 }, 200, 4);
  assert.equal(expired.drive.state, "not-detected");
  close(Law.bandConfidence(first, "drive", 115), first.drive.confidence * .75, 2e-3, "query-time decay");
});

test("deception task bands validate kinds, overlap, emptiness and all seven taskable bands", () => {
  assert.deepEqual(Law.taskBands({}), { concealBands: ["deceiver"], projectBands: [] });
  assert.deepEqual(Law.taskBands({ concealBands: ["warhead"], projectBands: ["sensor"] }),
    { concealBands: ["warhead"], projectBands: ["sensor"] });
  assert.throws(() => Law.taskBands({ concealBands: [], projectBands: [] }), /at least one/);
  const taskable = Law.BANDS.filter(band => band !== "quantum-endpoint");
  assert.deepEqual(Law.taskBands({ concealBands: taskable }).concealBands, taskable);
  assert.throws(() => Law.taskBands({ concealBands: ["quantum-endpoint"] }), /band/i);
  assert.throws(() => Law.taskBands({ concealBands: ["drive"], projectBands: ["drive"] }), /both/);
  assert.throws(() => Law.taskBands({ concealBands: ["hull"] }), /unknown band/);
  assert.throws(() => Law.taskBands({ projectBands: ["sensor", "sensor"] }), /repeat/);
});

test("jam is capped at the receiver ceiling and never masks the deceiver band that carries it", () => {
  const cap = Law.LAW.jamCeiling, J0 = 1e7;
  assert.equal(Law.jamNoise(3), 3);
  assert.equal(Law.jamNoise(1e9), cap);
  // jammedRadius solves r²(1 + min(J0/r², cap)) = k and is continuous at the saturation radius.
  for (const k of [2e5, J0 + J0 / cap - 1, J0 + J0 / cap, J0 + J0 / cap + 1, 5e7]) {
    const r = Law.jammedRadius(k, J0);
    close(r * r * (1 + Math.min(J0 / (r * r), cap)), k, 1e-6 * k, `k=${k}`);
  }
  close(Law.jammedRadius((1 + cap) * 1e4, J0), 100, 1e-9, "saturated range is the clear range ÷ √(1 + cap)");
  assert.equal(Law.jammedRadius(0, J0), 0);
  const power = new Array(8).fill(0); power[Law.BAND.deceiver] = 2e-6; power[Law.BAND.drive] = 2e-6;
  const clear = Law.readout(power, { width: Math.PI * 2 }, 5), jammed = Law.readout(power, { width: Math.PI * 2, jam: cap }, 5);
  assert.equal(jammed.snr[Law.BAND.deceiver], clear.snr[Law.BAND.deceiver]);
  assert.ok(jammed.snr[Law.BAND.drive] < clear.snr[Law.BAND.drive] / 8);
});

test("active echoes are a round trip: 1/(R_tx²·R_rx²), transmit gain from the beam width", () => {
  const Ra = Law.LAW.activeReference, narrow = .55, wide = Math.PI * 2;
  const mono = R => Law.echo(1.44, Law.illumination(narrow, R), R);
  for (const R of [300, 1000, 1800]) close(mono(2 * R) / mono(R), 1 / 16, 1e-15, `monostatic doubling at ${R} km`);
  // Bistatic: each leg enters squared, independently and symmetrically.
  const bistatic = Law.echo(1.44, Law.illumination(narrow, 400), 1600);
  close(bistatic, Law.LAW.reflection * 1.44 * Law.gain(narrow) * Ra * Ra / (400 ** 2 * 1600 ** 2), 1e-18, "R_tx and R_rx");
  close(bistatic, Law.echo(1.44, Law.illumination(narrow, 1600), 400), 1e-18, "swapped legs");
  close(Law.illumination(narrow, 1000) / Law.illumination(wide, 1000), 8, 1e-12, "cued beam concentrates 8×");
  // Monostatic range carries transmit and receive gain: a 360° sweep reaches ÷√8 of a cued beam.
  const cued = Law.activeRange({ crossSection: 1.44, txWidth: narrow }), sweep = Law.activeRange({ crossSection: 1.44, txWidth: wide });
  close(cued / sweep, Math.sqrt(8), 1e-9, "G_tx·G_rx");
  assert.ok(cued > 1500 && cued < 2000, `cued single-sensor echo range ${cued} near laser reach`);
  close(Law.activeRange({ crossSection: 1.44, txWidth: narrow, transmitters: 3, count: 3 }) / cued, Math.sqrt(3), 1e-9, "n_tx·n_rx");
  // The active emitter is directional EIRP: the same gain brightens its beam for passive receivers.
  close(Law.activeEmission(narrow) / Law.activeEmission(wide), 8, 1e-12, "EIRP");
});

test("active burn-through: echoes (1/R⁴) lose to range-dependent jam (1/R_j²) at a finite radius", () => {
  const cap = Law.LAW.jamCeiling, J0 = Law.jamAt(1, 1);
  close(Law.jamAt(1, 1000), 10, 1e-12, "10 per jammer at the 1,000 km reference");
  close(Law.jamAt(2, 2000), 5, 1e-12, "1/R_j²");
  const k4 = Law.activeK4({ crossSection: 1.44, txWidth: .55 }), clear = k4 ** .25;
  close(Law.jammedActiveRadius(k4, 0), clear, 1e-9, "unjammed");
  // Self-screening: r⁴(1 + min(J0/r², cap)) = k4, continuous across the saturation radius.
  for (const k of [1e8, J0 * J0 / cap / cap * (1 + cap), 1e12, k4, 1e16]) {
    const r = Law.jammedActiveRadius(k, J0);
    close(r ** 4 * (1 + Math.min(J0 / (r * r), cap)), k, 1e-6 * k, `k4=${k}`);
  }
  const sweep = Law.activeK4({ crossSection: 1.44, txWidth: Math.PI * 2 });
  close(Law.jammedActiveRadius(sweep, J0), sweep ** .25 / (1 + cap) ** .25, 1e-9, "saturated: ÷(1 + cap)^¼ = ÷2");
  const self = Law.jammedActiveRadius(k4, J0);
  assert.ok(self > clear / 2 && self < clear, `cued self-screen burn-through ${self} between the saturated and clear radii`);
  // Stand-off jam: passive (1/R²) loses √(1 + J), the echo only (1 + J)^¼ at fixed J but loses
  // with range: the echo-to-jam ratio falls as 1/R⁴ while passive-to-jam is constant at equal range.
  const stand = Law.activeRange({ crossSection: 1.44, txWidth: .55, jam: Law.jamNoise(Law.jamAt(1, 2000)) });
  close(stand, clear / 3.5 ** .25, 1e-9, "J = 2.5 at 2,000 km");
  assert.equal(Law.jammedActiveRadius(0, J0), 0);
});

test("jam depends on both windows: jammer gain inside its arc, ×G_rx in the receive window, ×1 in the sidelobe", () => {
  const TAU = Math.PI * 2, narrow = Math.PI / 4, at = (o = {}) => Law.jamAt(1, 1000, o);
  // 360° jammer into a 360° receiver reproduces the window-free J = n·jamPower·S/R².
  close(at(), 5 * 2e6 / 1e6, 1e-12, "360°/360°");
  close(Law.jamAt(3, 700, { jammerWidth: TAU, rxWidth: TAU, inWindow: false }), 3 * 5 * 2e6 / 49e4, 1e-9, "a 360° window has no sidelobe");
  // A 45° jammer concentrates ×8 inside its arc (engines give it nothing outside).
  close(at({ jammerWidth: narrow }) / at(), 8, 1e-12, "jammer gain");
  close(Law.jamEmission(2, Math.PI / 2, 5), 2 * 5 * 4, 1e-12, "90° emission");
  // Off-axis jam is rejected by 1/G_rx for a narrow receiver.
  close(at({ rxWidth: narrow, inWindow: true }) / at({ rxWidth: narrow, inWindow: false }), 8, 1e-12, "sidelobe rejection");
  close(at({ rxWidth: narrow, inWindow: false }), at(), 1e-12, "sidelobe = thermal-relative 1");
  // In-beam: signal and jam both scale by G_rx, so a narrow window gains no S/J
  // once jam dominates the floor (SNR → G·s/(G·j) = s/j).
  const signal = Law.expectedSNR({ amplitude: 1, range: 1000, width: narrow }) / Law.expectedSNR({ amplitude: 1, range: 1000, width: TAU });
  close(signal, at({ rxWidth: narrow }) / at(), 1e-12, "signal and in-beam jam share G_rx");
  // Saturation applies to the final J: an in-beam 45° receiver saturates ×8 sooner.
  close(Law.jamNoise(Law.jamAt(2, 1000, { rxWidth: narrow })), Law.LAW.jamCeiling, 0, "capped");
});

test("active burn-through reflects jammer and receiver window weights", () => {
  const narrow = Math.PI / 4, TAU = Math.PI * 2;
  const k4 = Law.activeK4({ crossSection: 1.44, txWidth: narrow });
  const wideJam = Law.jammedActiveRadius(k4, { count: 1, jammerWidth: TAU, rxWidth: narrow, inWindow: false });
  const inBeam = Law.jammedActiveRadius(k4, { count: 1, jammerWidth: TAU, rxWidth: narrow, inWindow: true });
  const focused = Law.jammedActiveRadius(k4, { count: 1, jammerWidth: narrow, rxWidth: narrow, inWindow: true });
  assert.ok(wideJam > inBeam && inBeam >= focused, `${wideJam} > ${inBeam} ≥ ${focused}`);
  // Options are the same as the precomputed 1 km jam.
  close(inBeam, Law.jammedActiveRadius(k4, Law.jamAt(1, 1, { rxWidth: narrow })), 1e-9, "options = number");
  const scale = 1 + Law.LAW.jamCeiling;
  close(focused, (k4 / scale) ** .25, 1e-9, "saturated active ratio");
  close(Law.jammedRadius(scale * 1e4, { count: 1 }), 100, 1e-9, "saturated passive ratio");
});

test("home-on-jam: every source combined into a return is its signal; other returns stay noise", () => {
  const a = { jamShare: 9 }, a2 = { jamShare: 3 }, b = { jamShare: 4 };
  assert.deepEqual(Law.otherJam(12, [a, a2]), { own: 12, jam: 0 });
  assert.deepEqual(Law.otherJam(16, [a, a2, b]), { own: 16, jam: 0 }, "co-pooled sources are one return");
  assert.deepEqual(Law.otherJam(16, [a, a2]), { own: 12, jam: 4 }, "a resolved jammer's share stays noise");
  assert.deepEqual(Law.otherJam(200, [a]), { own: 9, jam: Law.LAW.jamCeiling }, "J_other is capped");
  assert.deepEqual(Law.otherJam(5, [{ power: 1 }]), { own: 0, jam: 5 });
});

test("home-on-active reference errors for a full-duty 45° transmitter", () => {
  const Combat = require("../combat-model.js"), { SENSOR } = require("../system-model.js");
  const focused = Law.activeEmission(Math.PI / 4, SENSOR.sensorPower);
  const milliradians = width => [1000, 2000, 5000].map(range => {
    const response = Combat.homingSensorResponse({ range, strength: focused + Law.LAW.coldSignature, count: 1, width },
      Law.LAW.homeOnActiveCap, SENSOR, 1, focused);
    return Number((response.sigma * 1000).toFixed(2));
  });
  assert.deepEqual(milliradians(2 * Math.PI), [.5, .57, 1.41]);
  assert.deepEqual(milliradians(Math.PI / 4), [.5, .5, .5]);
});

test("echo cross-section follows live hardware: 1.44 for the 8-module reference, nothing from ablated modules", () => {
  const hull = n => Array.from({ length: n }, () => ({ hp: 10 }));
  close(Law.hullCrossSection(hull(8)), 1.44, 1e-12);
  close(Law.hullCrossSection(hull(20)) / Law.hullCrossSection(hull(5)), 4, 1e-12);
  close(Law.hullCrossSection([...hull(3), { hp: 0 }, { hp: -2 }]), 3 * Law.LAW.moduleCrossSection, 1e-12);
  close(Law.activeRange({ crossSection: Law.hullCrossSection(hull(16)), txWidth: .55 }) /
    Law.activeRange({ crossSection: 1.44, txWidth: .55 }), 2 ** .25, 1e-12);
});
