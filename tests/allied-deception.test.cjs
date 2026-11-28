"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../combat-model.js");
const P = require("../fair-plans.js");

function scenario(mode = "none") {
  const defense = {
    id: "signal-test", budgetPoints: 4,
    units: [
      { id: "objective", objective: true, placement: "fleet", modules: { hull: 1 }, doctrine: "coast" },
      { id: "projector", placement: "escort", modules: { hull: 1, deceiver: 1 }, doctrine: "coast",
        deceptionMode: mode, deceptionTarget: "objective" },
    ],
  };
  const attack = { id: "observers", units: [{ id: "observer", modules: { hull: 1, sensor: 1 }, doctrine: "coast" }] };
  const c = M.createFairScenario(defense, attack, { attackBudgetPoints: 6, duration: 4, seed: 19 });
  Object.assign(c, { mu: 0, centralRadius: 0, minSNR: 0.001, targeterWidth: 0.2,
    deceptionWidth: Math.PI / 3, displacement: 0.05, scoutDuty: 1, targeterDuty: 1 });
  const [target, projector, inside, outside] = c.bodies;
  for (const b of c.bodies) Object.assign(b, { vx: 0, vy: 0, sensorWidth: 0.2 });
  Object.assign(target, { x: 200, y: 0 });
  Object.assign(projector, { x: 200, y: 30, deceptionHeading: 0 });
  Object.assign(inside, { x: 300, y: 0, sensorHeading: Math.PI });
  Object.assign(outside, { x: 100, y: 0, sensorHeading: 0 });
  return c;
}
const reports = (result, receiver) => result.observations.filter(o => o.receiverId === receiver);
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

test("assigned concealment attenuates only the allied target for observers in the projector's arc", () => {
  const base = scenario(), hidden = scenario("conceal");
  const a = M.runScenario(base), b = M.runScenario(hidden);
  const inside = base.bodies[2].id, outside = base.bodies[3].id;
  const plain = reports(a, inside), concealed = reports(b, inside);
  assert.ok(plain.some(o => o.channel === "scout") && plain.some(o => o.channel === "targeter"));
  assert.equal(concealed.length, plain.length);
  for (let i = 0; i < plain.length; i++) {
    assert.ok(Math.abs(concealed[i].measuredSNR / plain[i].measuredSNR - hidden.concealFactor) < 1e-10);
    assert.equal(concealed[i].bearing, plain[i].bearing);
    assert.equal(Object.hasOwn(concealed[i], "deceptionTargetId"), false);
  }
  assert.deepEqual(reports(b, outside), reports(a, outside), "uncovered receiver sees unchanged evidence");
  const selfView = scenario("conceal");
  for (const body of selfView.bodies.slice(2)) body.sensorHeading = Math.atan2(30, 200 - body.x);
  const visibleProjector = M.runScenario(selfView);
  assert.ok(reports(visibleProjector, inside).some(o => o.measuredSNR > 1),
    "assigning the field to the gunship does not also conceal the projector");
});

test("assigned displacement changes only otherwise visible target bearings, not observer noise or identity", () => {
  const c = scenario("displace"), a = M.runScenario(scenario()), b = M.runScenario(c);
  const inside = c.bodies[2].id, outside = c.bodies[3].id;
  const plain = reports(a, inside), displaced = reports(b, inside);
  assert.equal(displaced.length, plain.length);
  assert.ok(displaced.length > 0);
  for (let i = 0; i < plain.length; i++) {
    assert.ok(Math.abs(wrap(displaced[i].bearing - plain[i].bearing) - c.displacement) < 1e-10);
    assert.equal(displaced[i].measuredSNR, plain[i].measuredSNR);
  }
  assert.deepEqual(reports(b, outside), reports(a, outside));
});

test("a fake direction cannot pull a real target from outside the sensor window or below noise", () => {
  const c = scenario("displace"), receiver = c.bodies[2];
  receiver.sensorWidth = c.targeterWidth = 0.02;
  receiver.sensorHeading = wrap(Math.PI + c.displacement);
  assert.equal(reports(M.runScenario(c), receiver.id).length, 0);
  const dark = scenario("displace");
  dark.minSNR = 1000;
  assert.equal(M.runScenario(dark).observations.length, 0);
  const cloaked = scenario("conceal");
  cloaked.concealFactor = 0;
  assert.equal(reports(M.runScenario(cloaked), cloaked.bodies[2].id).length, 0);
});

test("destroyed deceiver hardware has no effect and invalid or enemy assignments fail explicitly", () => {
  const base = scenario(), broken = scenario("conceal");
  for (const c of [base, broken]) c.bodies[1].modules[0].hp = 0;
  const result = M.runScenario(broken), plain = M.runScenario(base);
  assert.ok(result.observations.length > 0, "live observers still receive the unmodified objective");
  assert.deepEqual(result.observations, plain.observations,
    "compare equally ablated hardware, not a live projector's additional cold returns");
  const projector = result.frames[0].bodies.find(b => b.id === broken.bodies[1].id);
  assert.equal(projector.alive, false, "the deceiver was this hull's only active hardware");
  for (const key of ["mass", "hullMass", "radius", "signature"]) assert.equal(projector[key], 0, key);
  assert.equal(projector.modules[0].id, broken.bodies[1].modules[0].id, "ablation retains physical identity");
  for (const target of ["missing", base.bodies[2].id, [base.bodies[0].id]]) {
    const invalid = scenario("conceal");
    invalid.bodies[1].deceptionTargetId = target;
    assert.throws(() => M.runScenario(invalid), /assigned allied vessel/);
  }
  const unpaid = scenario();
  unpaid.bodies[0].deceptionTargetId = unpaid.bodies[1].id;
  assert.throws(() => M.runScenario(unpaid), /purchased deceiver/);
});

test("projector destruction becomes visible only after the projector-to-observer light delay", () => {
  const c = scenario("conceal");
  c.centralRadius = 198;
  Object.assign(c.bodies[0], { x: 210 });
  Object.assign(c.bodies[1], { x: 198, y: 40, vy: -10 });
  const result = M.runScenario(c);
  const death = result.events.find(e => e.type === "kill" && e.bodyId === c.bodies[1].id);
  assert.ok(death, "the projector must actually crash in this fixture");
  const evidence = reports(result, c.bodies[2].id).filter(o => o.channel === "scout");
  assert.ok(evidence.some(o => o.receivedAt > death.time && o.receivedAt < death.time + 1 && o.measuredSNR < 1),
    "already-emitted concealment persists after actual destruction");
  assert.ok(evidence.some(o => o.receivedAt > death.time + 1.5 && o.measuredSNR > 1),
    "later returns reveal the unmodified target");
});

test("catalog escort explicitly protects its objective rather than itself", () => {
  const c = M.createFairScenario(P.DEFENSE_PLANS[1], P.ATTACK_PLANS[0]);
  const escort = c.bodies.find(b => b.deceptionMode === "conceal");
  assert.equal(escort.deceptionTargetId, c.bodies.find(b => b.objective).id);
});
