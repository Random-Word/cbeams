"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), { decide } = require("../system-policy.js");
function world() {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules.sensor = 2;
    S.deploy(w, side, plan);
  }
  return w;
}
test("heuristic retargeting is explicit, replans invalid commitments and ignores locally refuted candidates", () => {
  const w = world(), ship = w.ships[0], id = w.relic.bodyId;
  ship.layer = 0;
  w.time = 20;
  ship.flight = { mode: "capture", bodyId: id };
  ship.captureTarget = { bodyId: id, status: "committed", evidenceEpoch: 0 };
  const observe = overrides => {
    const observation = S.observe(w, "a");
    Object.assign(observation.relic, overrides);
    return observation;
  };
  assert.equal(decide(observe({ fix: { kind: "body", bodyId: "planet-4", epoch: 10 } })).command.groups[0].flight.bodyId,
    "planet-4", "controller retargeting is an explicit flight replacement, not engine retargeting");
  ship.captureTarget.status = "invalidated";
  assert.equal(decide(observe({ fix: { kind: "body", bodyId: id, epoch: 20 } })).command.groups[0].flight.bodyId,
    id, "a renewed fix requires an explicit replacement");
  ship.flight = { mode: "coast" }; delete ship.captureTarget;
  const candidates = [{ bodyId: "planet-4", status: "no-relic-found" }, { bodyId: "planet-3", status: "ambiguous" }];
  assert.equal(decide(observe({ fix: null, candidates })).command.groups[0].flight.bodyId, "planet-3");
});
test("module-group patches retain identical stale references but validate new assignments and tracking", () => {
  const w = world(), ship = w.ships[0], ids = ship.inventory.filter(m => m.type === "sensor").map(m => m.id);
  const groups = ids.map((id, i) => ({ id: `survey-${i}`, name: `Survey ${i}`, moduleIds: [id],
    mode: "track", heading: 0, width: 1, active: true, targetId: `expired-${i}`,
    policy: "precision", focusWidth: .1, schedule: { period: 2, duty: 1, phase: 0 } }));
  ship.systems.sensor.groups = groups;
  const command = sensor => ({ groups: [{ shipIds: [ship.id], systems: { sensor } }] });
  const unchanged = S.clone(groups); unchanged[0].width = 2;
  const validation = S.validateCommands(w, "a", command({ groups: unchanged }));
  assert.equal(validation.valid, true);
  assert.equal(validation.warnings.filter(w => w.code === "TARGET_UNRESOLVED").length, 2);
  const changed = S.clone(unchanged); changed[0].targetId = "missing";
  assert.throws(() => S.validateCommands(w, "a", command({ groups: changed })),
    e => e.issues[0].path === "groups[0].systems.sensor.groups[0].targetId");
  const reassigned = S.clone(groups); reassigned[0].moduleIds = [ids[1]]; reassigned[1].moduleIds = [ids[0]];
  assert.throws(() => S.validateCommands(w, "a", command({ groups: reassigned })), e => e.issues[0].code === "RECEIVER_TARGET_REQUIRED" && /delivered to this receiver/.test(e.message));
  const activated = S.clone(groups); ship.systems.sensor.groups[0].mode = "fixed";
  assert.throws(() => S.validateCommands(w, "a", command({ groups: activated })), e => e.issues[0].code === "RECEIVER_TARGET_REQUIRED" && /delivered to this receiver/.test(e.message));
});
