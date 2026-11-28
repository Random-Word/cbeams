"use strict";
// Opt-in: node --test tests/capture-allocation-probe.cjs
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js");

function fixture(engine = S) {
  const S = engine;
  const w = S.create(1573, 12, { rulesVersion: 19, relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], bodyId = w.relic.bodyId;
  w.bodies = [{ id: bodyId, name: "Test surface", kind: "star", radius: 1000, mu: 0 }];
  Object.assign(ship, { layer: 0, x: 1100, y: 0, vx: 0, vy: 0 });
  return { w, ship, bodyId };
}
function allocationSites(w) {
  // Count two deterministic allocation sites without enabling counters in the engine.
  const counts = { rulesSpreads: 0, inventoryFilters: 0 };
  w.rules = new Proxy(w.rules, { ownKeys: rules => { counts.rulesSpreads++; return Reflect.ownKeys(rules); } });
  for (const ship of w.ships) Object.defineProperty(ship.inventory, "filter", { value(predicate, self) {
    counts.inventoryFilters++;
    return Array.prototype.filter.call(this, predicate, self);
  } });
  return counts;
}
test("a warmed idle deadline reuses the strategic step's resolved rules", () => {
  const { w } = fixture();
  S.stepSize(w, 30);
  const counts = allocationSites(w);
  assert.ok(S.stepSize(w, 30) > 0);
  assert.deepEqual(counts, { rulesSpreads: 1, inventoryFilters: 0 });
});
test("a warmed capture settlement without a transition builds no rule or inventory projections", () => {
  const { w, ship, bodyId } = fixture();
  w.intel.a.bodyEvidence = { [bodyId]: { bodyId, status: "surveyed", epoch: 0 } };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  S.capture(w, 0);
  w.time = 1; S.capture(w, 1);
  const module = ship.inventory.find(m => m.captureState?.flight), work = module.captureState.extraction;
  assert.equal(work.status, "working");
  const counts = allocationSites(w), events = w.events.length;
  w.time = 2; S.capture(w, 1);
  assert.equal(w.events.length, events);
  assert.equal(module.captureState.extraction, work);
  assert.equal(work.excavation, 2);
  assert.deepEqual(counts, { rulesSpreads: 0, inventoryFilters: 0 });
});
test("warmed public-site capture reuses the qualification record across both settlement passes", () => {
  const { compileFunction } = require("node:vm"), { createRequire } = require("node:module");
  const path = require("node:path"), filename = require.resolve("../system-model.js");
  const source = require("node:fs").readFileSync(filename, "utf8");
  const publicReads = [], instrumented = { exports: {} };
  // Observe the actual returned records without adding an allocation counter to live SYSTEM.
  compileFunction(`${source}
    const originalBodyEvidence = bodyEvidence;
    bodyEvidence = (...args) => {
      const evidence = originalBodyEvidence(...args);
      if (evidence?.basis === "public-starting-site") sample(evidence);
      return evidence;
    };`, ["require", "module", "exports", "__filename", "__dirname", "sample"], { filename })(
    createRequire(filename), instrumented, instrumented.exports, filename, path.dirname(filename),
    evidence => publicReads.push(evidence));
  const engine = instrumented.exports, { w, ship, bodyId } = fixture(engine);
  w.publicStartingSites = [{ bodyId }];
  engine.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  engine.capture(w, 0);
  w.time = 1; engine.capture(w, 1);
  const counts = allocationSites(w);
  publicReads.length = 0;
  w.time = 2; engine.capture(w, 1);
  w.time = 3; engine.capture(w, 1);
  assert.ok(publicReads.length >= 4);
  assert.equal(new Set(publicReads).size, 1);
  assert.equal(ship.extraction.excavation, 3);
  assert.deepEqual(counts, { rulesSpreads: 0, inventoryFilters: 0 });
});
