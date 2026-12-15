"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const UI = require("../tactical-ui.js"), L = require("../spectral-law.js"), System = require("../system-model.js");

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} ≉ ${b}`);
const hardware = (type, extra = {}) => ({ type, hp: 10, coldSignature: .05, crossSection: 1.44, ...extra });
const inventory = [...Array(5)].map(() => hardware("drive")).concat([hardware("sensor"), hardware("laser"), hardware("deceiver")]);

test("signature overlay sensor constants match the SYSTEM sensor", () => {
  for (const key of Object.keys(UI.SIGNATURE_SENSOR)) assert.equal(UI.SIGNATURE_SENSOR[key], System.SENSOR[key], key);
});

test("planned band amplitudes follow own planned activity and ignore destroyed hardware", () => {
  const { amplitudes, crossSection, deceivers } = UI.plannedBandAmplitudes(
    [...inventory, hardware("drive", { hp: 0 })], { throttle: .5, activeSensor: true, deceiverTasked: true }, L);
  close(amplitudes.drive, 5 * (.05 + L.ACTIVITY.driveWarm * .5));
  close(amplitudes.sensor, .05 + L.ACTIVITY.activeSensor);
  close(amplitudes.laser, .05);
  close(amplitudes.deceiver, .05 + L.ACTIVITY.deceiverTasked);
  close(crossSection, 8 * L.LAW.moduleCrossSection); // live modules only, not their beam-capture share
  assert.equal(deceivers, 1);
});

test("conceal rings are the public fool/convincing radii and scale by √N", () => {
  const { amplitudes, crossSection } = UI.plannedBandAmplitudes(inventory, { throttle: 1, deceiverTasked: true }, L);
  const observerWidth = Math.PI / 3, deceiverWidth = 2.5;
  const result = UI.deceptionRings({ amplitudes, crossSection, deceiverCount: 1, deceiverWidth, effect: "conceal",
    concealBands: ["drive", "deceiver"], projectBands: ["warhead"], observerWidth }, L);
  const fool = result.rings.filter(r => r.kind === "fool" && r.band === "drive");
  assert.deepEqual(fool.map(r => r.sensors), [1, 2, 3]);
  close(fool[0].radius, L.foolRange({ amplitude: amplitudes.drive, width: observerWidth, deceiverWidth, bands: 3,
    signalScale: 2000000 }));
  close(fool[1].radius / fool[0].radius, Math.SQRT2, 1e-6);
  close(fool[2].radius / fool[0].radius, Math.sqrt(3), 1e-6);
  assert.ok(fool[0].radius < fool[0].unconcealed);
  const project = result.rings.filter(r => r.kind === "project");
  assert.deepEqual(project.map(r => r.band), ["warhead", "warhead", "warhead"]);
  close(project[0].radius, L.convincingRange({ band: L.bandOf("warhead"), width: observerWidth, deceiverWidth, bands: 3 }));
  const reflection = result.rings.filter(r => r.kind === "reflection");
  assert.equal(reflection.length, 1);
  // Monostatic round trip: R⁴ = reflection·σ·G_tx·R_a²·S·G_rx/minSNR.
  close(reflection[0].radius, (L.LAW.reflection * crossSection * L.gain(observerWidth) ** 2 * L.LAW.activeReference ** 2 *
    2000000 / .08) ** .25, 1e-6);
  // A wider observer has less gain, so every ring shrinks.
  const wide = UI.deceptionRings({ amplitudes, crossSection, deceiverWidth, effect: "conceal", concealBands: ["drive", "deceiver"],
    projectBands: ["warhead"], observerWidth: 2 * Math.PI }, L);
  assert.ok(wide.rings.find(r => r.kind === "fool").radius < fool[0].radius);
  assert.ok(wide.rings.find(r => r.kind === "reflection").radius < reflection[0].radius);
  assert.throws(() => UI.deceptionRings({ amplitudes, effect: "conceal", concealBands: ["drive", "laser", "sensor"],
    projectBands: ["sensor"] }, L));
});

test("jam rings are burn-through radii under the jam ceiling and the jammer is never self-masked", () => {
  const { amplitudes, crossSection } = UI.plannedBandAmplitudes(inventory, { throttle: 1, activeSensor: true, jamming: true }, L);
  // Default deceiver arc π (G_j = 2) facing an in-window π/3 observer (G_rx = 6):
  // J at 1 km = jamPower·G_j·S·G_rx, from the same law helper the engines use.
  const G = L.gain(Math.PI / 3), S = 2000000, Gj = L.gain(Math.PI), J0 = 5 * Gj * S * G, cap = L.LAW.jamCeiling;
  const leak = 5 * Gj * L.ACTIVITY.jamLeakage;
  close(J0, L.jamAt(1, 1, { jammerWidth: Math.PI, rxWidth: Math.PI / 3 }), 1e-9);
  const result = UI.deceptionRings({ amplitudes, crossSection, deceiverCount: 1, effect: "jam", observerWidth: Math.PI / 3 }, L);
  // r²·(1 + min(J0/r², cap)) = k, solved from the law's own μ(r).
  const solves = (r, k) => close(r * r * (1 + Math.min(J0 / (r * r), cap)), k, 1e-9);
  const classify = result.rings.filter(r => r.kind === "classify");
  assert.ok(classify.every(r => r.band === "drive"), "strongest planned non-deceiver band");
  for (const n of [1, 2, 3]) {
    const clear = classify.find(r => r.sensors === n && !r.jammed), jammed = classify.find(r => r.sensors === n && r.jammed);
    close(clear.radius, L.classificationRange({ amplitude: amplitudes.drive, width: Math.PI / 3, count: n }));
    solves(jammed.radius, amplitudes.drive * S * G * n / 3);
    assert.ok(jammed.radius > 1 && jammed.radius < clear.radius, "jamming shortens, never erases, passive classification");
  }
  const lock = result.rings.filter(r => r.kind === "lock" && !r.jammed), jammedLock = result.rings.filter(r => r.kind === "lock" && r.jammed);
  close(lock[1].radius / lock[0].radius, Math.SQRT2, 1e-6);
  for (const [i, ring] of jammedLock.entries()) solves(ring.radius, lock[i].radius ** 2);
  const conspicuity = result.rings.filter(r => r.kind === "conspicuity");
  assert.deepEqual(conspicuity.map(r => r.sensors), [1, 2, 3]);
  close(result.jamAmplitude, amplitudes.deceiver + 5 * Gj - leak * 6);
  close(conspicuity[0].radius, Math.sqrt(result.jamAmplitude * S * G / 3));
  // Heavy jamming against a faint hull still leaves a real close-range radius.
  const quiet = UI.deceptionRings({ amplitudes: { ...amplitudes, drive: .01, sensor: 0, laser: 0 }, effect: "jam",
    deceiverCount: 4, observerWidth: 2 * Math.PI }, L);
  assert.ok(quiet.rings.filter(r => r.jammed).every(r => r.radius >= 1));
  assert.ok(quiet.rings.find(r => r.kind === "lock" && r.jammed).radius > 50);
  // A small reflector is echo-limited: the round-trip echo (r⁴(1 + J) = k4,
  // n transmitting and receiving modules) binds before bearing accuracy, and
  // a saturated jam halves the echo range (÷(1 + cap)^¼) instead of quartering it.
  const small = UI.deceptionRings({ amplitudes, crossSection: .01, deceiverCount: 1, effect: "jam", observerWidth: Math.PI / 3 }, L);
  for (const n of [1, 2, 3]) {
    const k4 = L.LAW.reflection * .01 * G * n * L.LAW.activeReference ** 2 * S * G * n / .08;
    const clear = small.rings.find(r => r.kind === "lock" && r.sensors === n && !r.jammed);
    const jammed = small.rings.find(r => r.kind === "lock" && r.sensors === n && r.jammed);
    close(clear.radius, k4 ** .25, 1e-9);
    close(jammed.radius ** 4 * (1 + Math.min(J0 / jammed.radius ** 2, cap)), k4, k4 * 1e-10);
  }
});

test("band strip reports delivered evidence only and never claims absence or concealment", () => {
  const bands = { drive: { state: "present", snr: 9, confidence: .99, epoch: 100 },
    sensor: { state: "weak", snr: 2.1, confidence: .2, epoch: 100 }, warhead: { state: "present", snr: 9, confidence: .99, epoch: 70 },
    laser: { state: "not-detected", upperBound: .08, epoch: 100 }, shield: { state: "not-detected", upperBound: .05, epoch: 100 } };
  const strip = UI.bandStrip(bands, 110, L);
  assert.deepEqual(strip.seen.map(e => [e.kind, e.state]), [["drive", "present"], ["sensor", "weak"], ["warhead", "present"]]);
  assert.deepEqual(strip.quiet, ["laser", "shield"]);
  close(strip.upperBound, .08);
  assert.equal(strip.age, 10);
  assert.ok(strip.seen.find(e => e.kind === "warhead").confidence < strip.seen.find(e => e.kind === "drive").confidence, "age decays confidence");
  const html = UI.bandStripHTML(strip);
  assert.match(html, /class="band-chip present"[^>]*data-band="drive"/);
  assert.match(html, /class="band-chip weak"[^>]*data-band="sensor"/);
  assert.match(html, /aria-label="Drive · detected · /);
  assert.match(html, /aria-label="Sensor · weak \(near threshold\) · /);
  assert.doesNotMatch(html, /band-state|Drive seen|Sensor weak/);
  assert.equal((html.match(/tabindex="0"/g) || []).length, 3);
  assert.doesNotMatch(html, /band-chip quiet|not detected|absent|concealed/i);
  assert.equal(UI.bandStripHTML(UI.bandStrip({ laser: bands.laser }, 110, L)), "");
  assert.equal(UI.bandStripHTML(UI.bandStrip(undefined, 0, L)), "");
});
