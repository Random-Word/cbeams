"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../combat-model.js");

function scenario({ missDistance = 5, friendlyTarget = false, allyInBlast = false, concealedTarget = false, armedTarget = false,
  jammedTarget = false } = {}) {
  const units = [
    { id: "objective", objective: true, placement: "fleet", modules: { hull: 1 }, doctrine: "coast" },
    { id: "interceptor", placement: "escort", modules: { hull: 1, warhead: 1 }, doctrine: "coast" },
  ];
  if (friendlyTarget || allyInBlast) units.push({
    id: "near-ally", placement: "wing", modules: { hull: 1 }, doctrine: "coast",
  });
  const c = M.createFairScenario({ id: "fuse", budgetPoints: units.length + 1, units },
    { id: "target", units: [{ id: "target", modules: concealedTarget ? { hull: 1, deceiver: 1 } : armedTarget ? { hull: 1, warhead: 1 } : { hull: 1 },
      doctrine: "coast", deceptionMode: concealedTarget ? "conceal" : "none" },
      ...(jammedTarget ? [{ id: "jammer", modules: { hull: 1, deceiver: 1 }, doctrine: "coast", deceptionMode: "jam" }] : [])] },
    { attackBudgetPoints: (concealedTarget ? 2 : armedTarget ? 1 : 0) + (jammedTarget ? 2 : 0), duration: 12, seed: 19 });
  Object.assign(c, { mu: 0, centralRadius: 0 });
  for (const body of c.bodies) Object.assign(body, { vx: 0, vy: 0 });
  Object.assign(c.bodies[0], { x: 500, y: 50 });
  Object.assign(c.bodies[1], { x: 200, y: 0, vx: 2 });
  Object.assign(c.bodies.find(b => b.team === "enemy"), friendlyTarget ? { x: 600, y: 50 } : { x: 220, y: missDistance });
  const ally = c.bodies.find(b => b.id.endsWith(":near-ally"));
  if (ally) Object.assign(ally, { x: 220, y: friendlyTarget ? missDistance : 11 });
  if (jammedTarget) Object.assign(c.bodies.find(b => b.team === "enemy" && b.deceptionMode === "jam"), { x: 790, y: 120 });
  return c;
}

test("sensorless warhead detonates on a near miss after a local round-trip delay, not hull contact", () => {
  const c = scenario(), r = M.runScenario(c);
  assert.equal(r.observations.length, 0, "the integral fuse does not provide seeker observations");
  const trigger = r.events.find(e => e.type === "proximity-trigger");
  const blast = r.events.find(e => e.type === "blast");
  assert.ok(trigger && blast);
  assert.ok(Math.abs(trigger.sensedAt - (20 - Math.sqrt(36 - 25)) / 2) < 1e-8);
  assert.ok(trigger.time >= trigger.sensedAt + 2 * c.proximityRange / c.c - 1e-9);
  assert.equal(blast.trigger, "proximity");
  assert.equal(r.summary.bodyOutcomes.find(b => b.bodyId === c.bodies[1].id).actualCollision, null);
  assert.equal(r.summary.proximityDetonations, 1);
  assert.equal(r.summary.bodyOutcomes.find(b => b.team === "enemy").alive, false);
  assert.equal(r.summary.objectiveBlastHits, 0);
  const kills = r.events.filter(e => e.type === "kill");
  assert.ok(kills.every(e => e.cause === "blast" && e.actorId === blast.actorId && e.trigger === "proximity"));
  assert.ok(kills.every(e => !e.formationPropagation));
});

test("instant information removes proximity-return travel but preserves the physical processing clock and range", () => {
  const config = scenario(), finite = M.runScenario(config);
  const instant = M.runScenario({ ...config, signalPropagation: "instant-v1" });
  assert.match(instant.limitations[0], /EXPERIMENTAL.*Lasers/);
  assert.doesNotMatch(instant.limitations.join(" "), /normalized retarded|both propagation legs|Ordinary relay uses a wavefront/);
  const before = finite.events.find(event => event.type === "proximity-trigger");
  const after = instant.events.find(event => event.type === "proximity-trigger");
  assert.equal(after.sensedAt, before.sensedAt);
  assert.ok(after.time >= after.sensedAt);
  assert.ok(after.time <= after.sensedAt + config.dt + 1e-9);
  assert.ok(after.time < before.time);
  assert.equal(instant.observations.length, 0);
  assert.equal(M.runScenario({ ...scenario({ missDistance: 6.001 }), signalPropagation: "instant-v1" })
    .summary.detonations, 0);
});

test("a proximity blast ignores legacy formation tags on distant hulls", () => {
  const c = scenario(), target = c.bodies.find(b => b.team === "enemy");
  target.formationId = "test-compact"; target.kind = "ship";
  const far = structuredClone(target);
  Object.assign(far, { id: "far-tagged", x: 400, y: 100 });
  c.bodies.push(far);
  const r = M.runScenario(c), physical = r.events.find(e => e.type === "kill" && e.bodyId === target.id);
  assert.ok(physical);
  assert.equal(r.events.some(e => e.type === "kill" && e.bodyId === far.id), false);
  assert.equal(r.summary.bodyOutcomes.find(b => b.bodyId === far.id).alive, true);
  assert.equal(r.events.find(e => e.type === "blast").affectedBodyIds.includes(far.id), false);
});

test("blast overlap includes hull radius and has an exact physical boundary", () => {
  const c = scenario(), target = c.bodies.find(b => b.team === "enemy");
  const blastX = 220 - Math.sqrt(36 - 25) + 2 * (2 * c.proximityRange / c.c);
  const reach = c.blastRadius + target.radius;
  for (const [id, x, y] of [
    ["inside", blastX, reach - 1e-5],
    ["edge", blastX, -reach],
    ["outside", blastX + reach + 1e-5, 0],
  ]) c.bodies.push({ ...structuredClone(target), id, x, y });
  const r = M.runScenario(c), blast = r.events.find(e => e.type === "blast");
  assert.ok(blast);
  assert.ok(Math.abs(blast.x - blastX) < 1e-8);
  for (const id of ["inside", "edge"]) {
    assert.ok(blast.affectedBodyIds.includes(id), `${id} hull intersects the blast`);
    assert.equal(r.summary.bodyOutcomes.find(b => b.bodyId === id).alive, false);
  }
  assert.equal(blast.affectedBodyIds.includes("outside"), false);
  assert.equal(r.summary.bodyOutcomes.find(b => b.bodyId === "outside").alive, true);
});

test("proximity has an exact short-range cutoff and can be disabled without changing contact fuses", () => {
  assert.equal(M.runScenario(scenario({ missDistance: 6.001 })).summary.detonations, 0);
  assert.equal(M.runScenario(scenario({ missDistance: 5.999 })).summary.proximityDetonations, 1);
  const disabled = scenario();
  disabled.proximityRange = 0;
  assert.equal(M.runScenario(disabled).summary.detonations, 0);
  const contact = scenario({ missDistance: 0 });
  contact.proximityRange = 0;
  const result = M.runScenario(contact);
  assert.equal(result.summary.detonations, 1);
  assert.equal(result.events.find(e => e.type === "blast").trigger, "contact");
});

test("arming delay, destroyed warhead and friendly-weapons-off control suppress proximity triggers", () => {
  const unarmed = scenario();
  unarmed.proximityArmingDelay = 20;
  assert.equal(M.runScenario(unarmed).summary.detonations, 0);
  const broken = scenario();
  broken.bodies[1].modules[0].hp = 0;
  assert.equal(M.runScenario(broken).summary.detonations, 0);
  const control = scenario();
  control.noDefense = true;
  assert.equal(M.runScenario(control).summary.detonations, 0);
});

test("local friendly identification prevents triggering on allies, but blasts still harm allies", () => {
  assert.equal(M.runScenario(scenario({ friendlyTarget: true })).summary.detonations, 0);
  const c = scenario({ allyInBlast: true }), r = M.runScenario(c);
  assert.equal(r.summary.proximityDetonations, 1);
  assert.equal(r.summary.bodyOutcomes.find(b => b.bodyId.endsWith(":near-ally")).alive, false);
});

test("integral proximity sensing respects directional concealment rather than acquiring an invisible target", () => {
  const c = scenario({ concealedTarget: true });
  c.concealFactor = 0;
  c.deceptionWidth = 2 * Math.PI;
  assert.equal(M.runScenario(c).summary.detonations, 0);
  c.bodies.find(b => b.team === "enemy").deceptionMode = "none";
  assert.equal(M.runScenario(c).summary.proximityDetonations, 1);
});

test("simultaneous opposing proximity fuses both detonate instead of favoring body iteration order", () => {
  const c = scenario({ armedTarget: true }), r = M.runScenario(c);
  const blasts = r.events.filter(e => e.type === "blast");
  assert.equal(blasts.length, 2);
  assert.ok(Math.abs(blasts[0].time - blasts[1].time) < 1e-9);
  assert.equal(r.summary.teamMetrics.friendly.detonations, 1);
  assert.equal(r.summary.teamMetrics.enemy.detonations, 1);
  assert.equal(r.summary.interceptions, 0, "an already-triggered warhead was not rendered inert");
});

test("v21 integral detector uses the swept physical closest approach, not the step endpoints or signature", () => {
  for (const [offset, expected, options] of [[8, true, { concealedTarget: true, jammedTarget: true }],
    [15, false, {}], [8, false, { friendlyTarget: true }]]) {
    const c = scenario({ missDistance: offset, ...options });
    const missile = c.bodies[1], target = c.bodies.find(b => b.team === "enemy");
    Object.assign(c, { rulesVersion: 21, dt: .05, duration: 2, c: 1200,
      maxSpeed: 599, concealFactor: 0, deceptionWidth: 2 * Math.PI, jamPower: 1e5 });
    Object.assign(missile, { x: 200, vx: 594 });
    // The true minimum at 1.025 s falls between integration endpoints.
    const near = options.friendlyTarget ? c.bodies.find(b => b.id.endsWith(":near-ally")) : target;
    Object.assign(near, { x: 200 + 594 * 1.025, y: offset });
    const result = M.runScenario(c), blast = result.events.find(e => e.type === "blast");
    assert.equal(!!blast, expected, `offset ${offset}, ally ${!!options.friendlyTarget}`);
    if (expected) assert.ok(Math.abs(blast.time - 1.025) < 1e-8, `blast at ${blast.time}`);
  }
});

test("a delayed proximity return cannot remotely kill a target that has left the blast", () => {
  const c = scenario();
  c.c = 2.6; c.maxSpeed = 2.5; c.blastRadius = 6;
  c.proximityRange = 6;
  c.duration = 15;
  const result = M.runScenario(c);
  const blast = result.events.find(e => e.type === "blast");
  assert.ok(blast);
  const target = result.summary.bodyOutcomes.find(b => b.team === "enemy");
  assert.equal(target.alive, true, "stale detection is not a guaranteed hit at detonation time");
  assert.equal(blast.affectedBodyIds.includes(target.bodyId), false);
});
