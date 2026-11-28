"use strict";
// Order witnesses for the ordinary SYSTEM sensing laws. Each asserted value
// would differ if the corresponding steps were applied in another order.
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), P = require("../module-physics.js");

const close = (actual, expected, message, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${message}: ${actual} != ${expected}`);
const gain = width => Math.min(8, 2 * Math.PI / Math.max(width, .05));

// These witnesses compare clean received flux across configurations. Rules v20 adds an
// independent 1 dB flux readout noise (R79, tests/sensing-statistics.test.cjs) and
// otherwise shares these laws with v19, so the fixtures pin v19.
function duel(targets, { layer = 2, width = 1.2, schedule = { period: 2, duty: 1, phase: 0 } } = {}) {
  const w = S.create(70423, 12, { rulesVersion: 19 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = side === "a" ? targets.map((modules, i) => ({ ...plan.ships[i], modules })) :
      [{ ...plan.ships[0], modules: { sensor: 1, drive: 1 } }];
    plan.speed = 0;
    S.deploy(w, side, plan);
  }
  for (const ship of w.ships) Object.assign(ship, { layer, x: 0, y: 0, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
  Object.assign(w.ships.find(s => s.side === "b").systems.sensor,
    { mode: "fixed", heading: 0, width, active: false, schedule });
  return w;
}
function contacts(w, times = [0, 15, 30], before = () => {}) {
  w.history = {}; w.moduleHistory = {};
  for (const time of times) { w.time = time; before(w, time); S.remember(w); }
  w.pendingReports = []; S.sense(w);
  return w.pendingReports.filter(r => r.type === "contact" && r.side === "b").map(r => r.data);
}
function jamming(w, jammer, at) {
  const receiver = w.ships.find(s => s.side === "b");
  Object.assign(jammer, at);
  Object.assign(jammer.systems.deceiver, { effect: "jam", mode: "fixed", width: 2 * Math.PI,
    heading: Math.atan2(receiver.y - jammer.y, receiver.x - jammer.x) });
}
function pulsed(schedule) {
  const w = duel([{ drive: 3, laser: 1 }], { layer: 1, schedule }), source = w.ships[0];
  source.x = 2000;
  w.emissionEvents = [P.emission("laser", source, 1, [source.inventory.find(m => m.type === "laser").id])];
  return w;
}
const finite = reports => reports.filter(c => c.exposureAt < 30);
const steady = reports => reports.filter(c => c.exposureAt === 30);

test("jam is weighted per source by receive gain before summation and the ceiling", () => {
  const unit = S.SENSOR.jamPower * S.SENSOR.signalScale;
  const noiseFor = position => {
    const w = duel([{ drive: 3 }, { drive: 1, deceiver: 1 }]), [target, jammer] = w.ships;
    target.x = 1000; jamming(w, jammer, position);
    return contacts(w);
  };
  const inWindow = noiseFor({ x: 2000 * Math.cos(.3), y: 2000 * Math.sin(.3) });
  const sidelobe = noiseFor({ x: -2000, y: 0 });
  const target = reports => reports.find(c => Math.abs(c.bearing) < .05);
  close(target(sidelobe).measuredNoise - 1, unit / 2000 ** 2, "sidelobe jam counts x1");
  close(target(inWindow).measuredNoise - 1, unit / 2000 ** 2 * gain(1.2), "in-window jam counts xG_rx");
  assert.ok(target(inWindow).measuredNoise - 1 < S.Spectral.LAW.jamCeiling, "fixture stays below the ceiling");
  close(target(sidelobe).measuredSNR * target(sidelobe).measuredNoise,
    target(inWindow).measuredSNR * target(inWindow).measuredNoise, "jam enters SNR as 1/(1+J)");
  const own = inWindow.find(c => Math.abs(c.bearing - .3) < .05);
  assert.equal(own.measuredNoise, 1, "home-on-jam removes the jammer's own pooled share");
  const capped = noiseFor({ x: 1500 * Math.cos(.3), y: 1500 * Math.sin(.3) });
  assert.ok(unit / 1500 ** 2 * gain(1.2) > S.Spectral.LAW.jamCeiling);
  assert.equal(target(capped).measuredNoise, 1 + S.Spectral.LAW.jamCeiling, "the ceiling caps the weighted sum");
});

test("an occluded jammer adds no field under the public-surface occlusion policy", () => {
  const unit = S.SENSOR.jamPower * S.SENSOR.signalScale;
  const noiseFor = (where, policy = true) => {
    const w = duel([{ drive: 3 }, { drive: 1, deceiver: 1 }], { layer: 0 }), [target, jammer, receiver] = w.ships;
    if (!policy) delete w.rules.deceptionOcclusionPolicy;
    const p = S.bodyPose(w.bodies, "planet-1", 30);
    assert.ok(w.bodies.find(b => b.id === "planet-1").radius > 1000, "planet blocks the 3000 km jam line");
    Object.assign(receiver, { x: p.x - 1500, y: p.y });
    receiver.systems.sensor.heading = Math.PI / 2;
    Object.assign(target, { x: p.x - 1500, y: p.y + 1000 });
    jamming(w, jammer, where === "blocked" ? { x: p.x + 1500, y: p.y } : { x: p.x - 4500, y: p.y });
    const reports = contacts(w);
    assert.equal(reports.length, 1, `${where}: only the target is visible`);
    return reports[0].measuredNoise;
  };
  assert.equal(noiseFor("blocked"), 1);
  close(noiseFor("clear") - 1, unit / 3000 ** 2, "unblocked sidelobe jam at the same distance");
  close(noiseFor("blocked", false) - 1, unit / 3000 ** 2, "without the policy the blocked jammer still jams");
});

test("co-located emitters pool before the response and receive one noise draw", () => {
  const read = second => {
    const w = duel([{ drive: 3 }, { drive: 3 }]);
    w.ships[0].x = 1000; Object.assign(w.ships[1], second);
    return contacts(w);
  };
  const [alone] = read({ x: -1e5 }), pooled = read({ x: 1000 }), resolved = read({ x: 1000, y: 100 });
  assert.equal(pooled.length, 1);
  assert.equal(resolved.length, 2, "spatially resolved emitters remain separate returns");
  close(pooled[0].measuredPower, 2 * alone.measuredPower, "one return carries the summed power");
  close(pooled[0].measuredSNR, 2 * alone.measuredSNR, "SNR follows the pooled power");
  assert.equal(pooled[0].bearingSigma, alone.bearingSigma);
  assert.equal(pooled[0].bearing / pooled[0].bearingSigma, alone.bearing / alone.bearingSigma,
    "the pooled bearing has the single-return residual, not an average of two draws");
});

test("duty is applied once: steady dwell scales SNR; finite exposure integrates actual on-time", () => {
  const full = duel([{ drive: 3 }]), half = duel([{ drive: 3 }], { schedule: { period: 2, duty: .5, phase: 0 } });
  full.ships[0].x = 1000; half.ships[0].x = 1000;
  const [a] = contacts(full), [b] = contacts(half);
  assert.equal(b.measuredPower, a.measuredPower, "duty does not reduce steady received power");
  close(b.measuredSNR / a.measuredSNR, .5, "steady dwell includes duty once");
  close(b.bearingSigma / a.bearingSigma, Math.SQRT2, "bearing sigma follows the dwell");
  const [whole] = finite(contacts(pulsed({ period: 2, duty: 1, phase: 0 })));
  const [partial] = finite(contacts(pulsed({ period: 10, duty: .025, phase: 1 })));
  const overlap = 1.25 - (1 + 2000 / S.RULES.lightSpeed);
  close(partial.measuredPower / whole.measuredPower, overlap, "finite power integrates the overlap", 1e-7);
  close(partial.measuredSNR / whole.measuredSNR, overlap, "finite SNR is not multiplied by duty again", 1e-7);
  assert.equal(partial.sensorDuty, 1);
  assert.equal(partial.bearingSigma, whole.bearingSigma);
});

test("retarded background light pools with a finite pulse into one readout", () => {
  const schedule = { period: 2, duty: 1, phase: 0 };
  const both = contacts(pulsed(schedule));
  assert.equal(finite(both).length, 1);
  assert.equal(steady(both).length, 1);
  const background = steady(both)[0].measuredPower;
  // Forget the hull's module light after recording so only the pulse remains.
  const w = pulsed(schedule);
  w.history = {}; w.moduleHistory = {};
  for (const time of [0, 15, 30]) { w.time = time; S.remember(w); }
  for (const m of w.ships[0].inventory) delete w.moduleHistory[m.id];
  w.pendingReports = []; S.sense(w);
  const pulse = w.pendingReports.filter(r => r.type === "contact" && r.side === "b").map(r => r.data);
  assert.equal(pulse.length, 1, "without background history only the pulse readout remains");
  close(finite(both)[0].measuredPower, pulse[0].measuredPower + background * P.EMISSIONS.laserDuration,
    "pooled finite power is pulse plus integrated background");
  assert.ok(finite(both)[0].measuredSNR > pulse[0].measuredSNR);
});

test("a pointing change inside one finite bin is quadrature, not another readout", () => {
  const read = heading => contacts(pulsed({ period: 2, duty: 1, phase: 0 }), heading === null ? [0, 30] : [0, 1.5, 30],
    (w, time) => { if (time === 1.5) w.ships.find(s => s.side === "b").systems.sensor.heading = heading; });
  const base = finite(read(null));
  assert.equal(base.length, 1);
  for (const heading of [0, .2]) {
    const pointed = finite(read(heading));
    assert.equal(pointed.length, 1, `heading ${heading}`);
    close(pointed[0].measuredPower, base[0].measuredPower, `heading ${heading} keeps the in-cone power`);
    close(pointed[0].exposureAt, base[0].exposureAt, `heading ${heading} exposure epoch`);
  }
  const away = finite(read(.9));
  assert.equal(away.length, 1, "leaving the cone mid-bin still yields one readout");
  const arrival = 1 + 2000 / S.RULES.lightSpeed;
  close(away[0].measuredPower, base[0].measuredPower * (1.5 - arrival), "only the in-cone portion integrates", 1e-7);
});

test.todo("an unchanged pointing knot inside a finite bin keeps the same noise realization", () => {
  // The finite readout's noise key uses the floating weighted exposure epoch, which
  // changes in the last bits when an extra history knot splits the quadrature.
  const read = times => finite(contacts(pulsed({ period: 2, duty: 1, phase: 0 }), times))[0];
  assert.equal(read([0, 1.5, 30]).bearing, read([0, 30]).bearing);
});
