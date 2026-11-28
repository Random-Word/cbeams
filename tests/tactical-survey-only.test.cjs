"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), Module = require("node:module");
const Physical = require("../module-physics.js"), Fleet = require("../fleet-intelligence.js");
const { loadIsolatedSystem } = require("./helpers/load-system.cjs");

function implementation(reference = false) {
  return loadIsolatedSystem({
    expose: { "system-sensing.js": ["senseReceiver", "deliver"] },
    ...(reference ? {
      patch: {
        "system-sensing.js": source => {
          // Restore the original complete contact-return path, using the same detector and survey implementation.
          assert.equal(source.split("if (!needOperations) continue;").length, 2);
          return source.replace("if (!needOperations) continue;", "")
            .replace("const estimate = !surveyOnly && active ?", "const estimate = active ?");
        },
      },
    } : {}),
  });
}
const current = implementation(), reference = implementation(true);

function fixture(S, { operation = false, active = false, integrated = false, layer = 0, jam = true,
  dropOrdinary = false } = {}) {
  const w = S.create(1573, 12);
  w.bodies = [{ id: "root", kind: "planet", radius: 100, mu: 0 }];
  for (const relic of w.relics) Object.assign(relic, { bodyId: "root", history: [] });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.speed = 0;
    plan.ships[0].modules = { drive: 1, capture: 1, sensor: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], other = w.ships[1], sensorId = ship.inventory.find(m => m.type === "sensor").id;
  Object.assign(ship, { x: 2000, y: 0, vx: 0, vy: 0, layer });
  Object.assign(other, { x: 1000, y: 0, vx: 0, vy: 0, layer });
  const task = { id: "aperture", moduleIds: [sensorId], mode: "fixed", heading: Math.PI,
    width: 2 * Math.PI, count: 1, active, schedule: { period: 1, duty: 1, phase: 0 } };
  const history = point => [0, 10].map(time => ({ alive: true, time, vx: 0, vy: 0, layer, segment: 0,
    signature: 1e12, effects: [], sensors: [], ...point }));
  const signal = { side: "b", x: 1000, y: 0, operation, effects: jam ?
    [{ effect: "jam", heading: Math.PI, width: 2 * Math.PI, count: .001 }] : [] };
  const moduleHistory = {
    ordinary: history({ side: "b", x: 1000, y: .001 }),
    extraction: history(signal),
    [sensorId]: history({ side: "a", x: ship.x, y: 0, sensors: [task] }),
  };
  if (dropOrdinary) delete moduleHistory.ordinary;
  w.history = { [other.id]: history({ side: "b", x: 1000, y: 0 }) };
  w.moduleHistory = moduleHistory;
  for (const [index, relic] of w.relics.entries()) {
    Object.assign(relic, { kind: index === 2 ? "carried" : "body", bodyId: "root",
      history: history({ x: index === 2 ? 1200 : 0, y: index * .001,
        anchored: index !== 2, bodyId: "root", layer: index === 2 ? layer : 0 }) });
  }
  w.time = 5;
  const integratedArrivals = integrated ? [{ signal: { ...signal, transient: true, epoch: 4,
    x: 1000, y: 0, alive: true }, power: 1e6, bearing: Math.PI, epoch: 4, range: 1000 }] : null;
  return { w, ship, task, integratedArrivals };
}
function run(S, options) {
  const { w, ship, task, integratedArrivals } = fixture(S, options);
  let returns = 0;
  const original = Physical.resolveReturns;
  Physical.resolveReturns = function (...args) { returns++; return original.apply(this, args); };
  try {
    S.senseReceiver(w, ship, null, [task], integratedArrivals, 5, null, { surveyOnly: true });
  } finally { Physical.resolveReturns = original; }
  const reports = structuredClone(w.pendingReports), nextSurvey = structuredClone(w.nextSurvey);
  w.time = 6; S.deliver(w);
  return { reports, nextSurvey, intel: structuredClone(w.intel), receiver: Fleet.snapshot(ship),
    events: structuredClone(w.events), returns };
}

test("survey-only skip preserves exact beacon pooling, jamming, private fusion and channel epochs", () => {
  for (const options of [{}, { jam: false }, { active: true }, { layer: 2 }]) {
    const got = run(current, options), prior = run(reference, options);
    assert.ok(got.reports.some(report => report.type === "beacon"));
    assert.equal(got.reports.some(report => report.type === "contact"), false);
    assert.equal(got.returns, 2); assert.equal(prior.returns, 3);
    delete got.returns; delete prior.returns;
    assert.deepEqual(got, prior);
  }
});
test("survey-only operations retain ordinary unresolved returns and actual detector/noise calibration", () => {
  for (const options of [{ operation: true }, { operation: true, active: true }, { operation: true, integrated: true }]) {
    const got = run(current, options), prior = run(reference, options);
    assert.ok(got.reports.some(report => report.type === "operation"));
    assert.equal(got.returns, 3); assert.deepEqual(got, prior);
  }
  const complete = run(reference, { operation: true }), missing = run(reference, { operation: true, dropOrdinary: true });
  assert.notDeepEqual(complete.reports.filter(report => report.type === "operation"),
    missing.reports.filter(report => report.type === "operation"));
});
