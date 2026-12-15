"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), Combat = require("../combat-model.js");
const TAU = 2 * Math.PI;

function fixture(distance, count = 1, width = .7, duty = 1, rulesVersion) {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1, rulesVersion });
  w.bodies = [
    { id: "star", kind: "star", parentId: null, radius: 1, mu: 0 },
    { id: "survey-moon", kind: "moon", parentId: "star", radius: 100, mu: 0,
      orbitRadius: 1000000, period: 1e30, phase: 0, direction: 1 },
  ];
  w.relic = { kind: "body", bodyId: "survey-moon" };
  const plan = S.initialPlan("a", w.entryBearings.a, w.arrival);
  plan.ships = [{ id: "a-survey", name: "Paid survey", offset: 0, modules: { sensor: count, capture: 1 },
    systems: { ...plan.ships[0].systems, sensor: { mode: "fixed", heading: Math.PI, width, active: false,
      schedule: { period: 20, duty, phase: 0 } } } }];
  S.deploy(w, "a", plan);
  const other = S.initialPlan("b", w.entryBearings.b, w.arrival);
  other.ships = [{ ...other.ships[0], modules: { deceiver: 1 } }];
  S.deploy(w, "b", other);
  Object.assign(w.ships[0], { x: 1000000 + distance, y: 0, vx: 0, vy: 0, layer: 0,
    flight: { mode: "coast" } });
  w.ships[1].layer = 1;
  w.history = {}; w.moduleHistory = {}; w.relicHistory = [];
  S.remember(w);
  return w;
}
function rays(w, time = 5) {
  w.time = time; S.remember(w); S.sense(w);
  return w.pendingReports.filter(r => r.type === "beacon" && r.side === "a" && r.data.anchored);
}

test("buried emission calibration reaches 100,000 km only at full focused gain", () => {
  assert.equal(S.RULES.buriedStrength, 50);
  const threshold = (count, gain = 8) =>
    Math.sqrt(S.RULES.buriedStrength * S.SENSOR.signalScale * gain * count / S.SENSOR.minSNR);
  assert.equal(threshold(1), 100000);
  assert.equal(threshold(4), 200000);
  assert.ok(Math.abs(threshold(8) - 282842.712474619) < 1e-6);
  assert.ok(Math.abs(threshold(1, 1) - 35355.33905932738) < 1e-6);
  for (const [distance, count, width, expected] of [
    [99999, 1, .7, 1], [100000, 1, .7, 1], [100001, 1, .7, 0],
    [141400, 2, .7, 1], [141450, 2, .7, 0],
    [199999, 4, .7, 1], [200001, 4, .7, 0],
    [282800, 8, .7, 1], [282900, 8, .7, 0],
    [35350, 1, TAU, 1], [35360, 1, TAU, 0],
    [90000, 1, TAU, 0], [90000, 1, .7, 1],
  ]) assert.equal(rays(fixture(distance, count, width)).length, expected,
    `${distance} km, ${count} paid sensors, ${width} rad`);
});

test("weaker buried rays still obey light travel, processing, layers, occlusion and duty", () => {
  const causal = fixture(90000);
  assert.equal(rays(causal, .2).length, 0, "emission has not reached the receiver");
  const arrived = rays(causal, .31);
  assert.equal(arrived.length, 1);
  assert.equal(arrived[0].availableAt, .31 + S.SENSOR.processingLatency);
  assert.equal(S.observe(causal, "a").relic.anchored.bearings.length, 0);
  causal.time = arrived[0].availableAt; S.deliver(causal);
  assert.equal(S.observe(causal, "a").relic.anchored.bearings.length, 1);
  const folded = fixture(90000); folded.ships[0].layer = 1;
  assert.equal(rays(folded).length, 0);
  const blocked = fixture(90000);
  blocked.bodies.push({ id: "occluder", kind: "moon", parentId: "star", radius: 500, mu: 0,
    orbitRadius: 1045000, period: 1e30, phase: 0, direction: 1 });
  assert.equal(rays(blocked).length, 0);
  assert.equal(rays(fixture(90000, 1, .7, .5), 1).length, 0, "half duty lowers SNR even while on");
  assert.equal(rays(fixture(70000, 1, .7, .5), 1).length, 1);
  assert.equal(rays(fixture(70000, 1, .7, .5), 15).length, 0, "off duty emits no survey");
  const jammed = fixture(90000);
  Object.assign(jammed.ships[1].systems.deceiver, { effect: "jam", mode: "fixed", heading: 0, width: TAU });
  Object.assign(jammed.ships[1], { x: jammed.ships[0].x - 1000, y: 0, vx: 0, vy: 0, layer: 0,
    flight: { mode: "coast" } });
  jammed.time = 0; S.remember(jammed);
  assert.equal(rays(jammed).length, 0, "ordinary jamming also suppresses the weak beacon");
});

test("actual near-neighborhood survey qualifies only after sustained delivered evidence", () => {
  for (const [distance, count] of [[50000, 1], [180000, 4]]) {
    const w = fixture(distance, count);
    for (let time = 5; time <= 150; time += 5) {
      rays(w, time);
      w.time = time + S.SENSOR.processingLatency; S.deliver(w);
      if (time < 125) assert.equal(S.observe(w, "a").relic.anchored.fix, null);
    }
    const observation = S.observe(w, "a"), candidate = observation.relic.candidates.find(c => c.bodyId === "survey-moon");
    assert.equal(candidate.status, "surveyed");
    assert.ok(candidate.evidenceSeconds >= 120);
    assert.ok(candidate.evidenceSpan >= 120);
    assert.ok(candidate.consistency <= 4);
    assert.equal(observation.relic.anchored.fix.bodyId, "survey-moon");
  }
});

test("stacking needs purchased sensor modules; splitting identical tasks cannot multiply gain", () => {
  const w = fixture(180000, 4), ship = w.ships[0];
  const ids = ship.inventory.filter(m => m.type === "sensor").map(m => m.id);
  assert.equal(ids.length, 4);
  assert.equal(S.validateDeployment(S.create(1573, 12, { relicCount: 1, victoryTarget: 1 }), "a", w.plans.a).spent,
    4 * S.COSTS.sensor + S.COSTS.capture);
  const split = S.clone(w);
  const taskGroups = ids.map((id, i) => ({
    ...ship.systems.sensor, id: `aperture-${i}`, name: `Aperture ${i}`, moduleIds: [id],
    policy: "coverage", focusWidth: .7,
  }));
  S.applyCommands(split, "a", { groups: [{ shipIds: [ship.id], systems: { sensor: { groups: taskGroups } } }] });
  const sigmas = world => {
    let sum = 0;
    for (let at = 5; at <= 500; at += 5) {
      world.pendingReports = [];
      const reports = rays(world, at);
      assert.equal(reports.length, 1, "one pooled return regardless of task layout");
      sum += Math.log(reports[0].data.sigma);
    }
    return sum / 100;
  };
  assert.ok(Math.abs(sigmas(w) - sigmas(split)) < .07,
    "split and joint apertures have the same geometric-average uncertainty despite per-return flux noise");
  assert.equal(rays(fixture(180000, 1)).length, 0);
  const duplicate = { groups: [{ shipIds: [ship.id], systems: { sensor: {
    groups: [0, 1].map(i => ({ ...taskGroups[i], id: `duplicate-${i}`, moduleIds: [ids[0]] })),
  } } }] };
  assert.throws(() => S.validateCommands(w, "a", duplicate), /distinct installed modules/);
  assert.equal(Combat.sensorResponse({ range: 100001, strength: 50, count: 1, width: .05 }, S.SENSOR), null,
    "narrower-than-cap pointing cannot buy extra reach");
});

test("mobile radiation and exact own cargo remain bright, not calibrated as buried emissions", () => {
  const w = fixture(1000000), ship = w.ships[0], module = ship.inventory.find(m => m.type === "capture");
  w.relic = { kind: "carried", carrierId: ship.id, moduleId: module.id };
  w.relicHistory = [];
  S.remember(w);
  const own = S.observe(w, "a");
  assert.equal(own.relic.ownCargo.length, 1);
  assert.equal(own.relic.ownCargo[0].x, ship.x);
  w.relic = { kind: "drifting", pose: { x: 1000200, y: 0, vx: 0, vy: 0, layer: 0 } };
  w.relicHistory = []; S.remember(w); w.time = 5; S.remember(w); S.sense(w);
  assert.equal(S.RULES.extractionStrength, 200000000);
  assert.equal(w.pendingReports.filter(r => r.type === "beacon" && !r.data.anchored).length, 1);
});
