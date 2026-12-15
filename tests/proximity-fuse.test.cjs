"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../combat-model.js");

function run(c, arm = true) {
  return M.runScenario(c, { guidanceController: ({ own, time }) => ({ fx: 0, fy: 0,
    ...(arm && own.warhead && time >= .5 ? { arming: { shipId: own.id, mode: "immediate", startedAt: 0, armedAt: .5 } } : {}) }) });
}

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

test("a proximity blast ignores legacy formation tags on distant hulls", () => {
  const c = scenario(), target = c.bodies.find(b => b.team === "enemy");
  target.formationId = "test-compact"; target.kind = "ship";
  const far = structuredClone(target);
  Object.assign(far, { id: "far-tagged", x: 400, y: 100 });
  c.bodies.push(far);
  const r = run(c), physical = r.events.find(e => e.type === "kill" && e.bodyId === target.id);
  assert.ok(physical);
  assert.equal(r.events.some(e => e.type === "kill" && e.bodyId === far.id), false);
  assert.equal(r.summary.bodyOutcomes.find(b => b.bodyId === far.id).alive, true);
  assert.equal(r.events.find(e => e.type === "blast").affectedBodyIds.includes(far.id), false);
});

test("blast overlap includes hull radius and has an exact physical boundary", () => {
  const c = scenario(), target = c.bodies.find(b => b.team === "enemy");
  const blastX = 220;
  const reach = c.blastRadius + target.radius;
  for (const [id, x, y] of [
    ["inside", blastX, reach - 1e-5],
    ["edge", blastX, -reach],
    ["outside", blastX + reach + 1e-5, 0],
  ]) c.bodies.push({ ...structuredClone(target), id, x, y });
  const r = run(c), blast = r.events.find(e => e.type === "blast");
  assert.ok(blast);
  assert.ok(Math.abs(blast.x - blastX) < 1e-8);
  for (const id of ["inside", "edge"]) {
    assert.ok(blast.affectedBodyIds.includes(id), `${id} hull intersects the blast`);
    assert.equal(r.summary.bodyOutcomes.find(b => b.bodyId === id).alive, false);
  }
  assert.equal(blast.affectedBodyIds.includes("outside"), false);
  assert.equal(r.summary.bodyOutcomes.find(b => b.bodyId === "outside").alive, true);
});

test("an unarmed or destroyed warhead and friendly-weapons-off control suppress proximity triggers", () => {
  const unarmed = scenario();
  assert.equal(run(unarmed, false).summary.detonations, 0);
  const broken = scenario();
  broken.bodies[1].modules.find(m => m.type === "warhead").hp = 0;
  assert.equal(run(broken).summary.detonations, 0);
  const control = scenario();
  control.noDefense = true;
  assert.equal(run(control).summary.detonations, 0);
});

test("local friendly identification prevents triggering on allies, but blasts still harm allies", () => {
  assert.equal(run(scenario({ friendlyTarget: true })).summary.detonations, 0);
  const c = scenario({ allyInBlast: true }), r = run(c);
  assert.equal(r.summary.proximityDetonations, 1);
  assert.equal(r.summary.bodyOutcomes.find(b => b.bodyId.endsWith(":near-ally")).alive, false);
});

test("simultaneous opposing proximity fuses both detonate instead of favoring body iteration order", () => {
  const c = scenario({ armedTarget: true }), r = run(c);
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
    const result = run(c), blast = result.events.find(e => e.type === "blast");
    assert.equal(!!blast, expected, `offset ${offset}, ally ${!!options.friendlyTarget}`);
    if (expected) assert.ok(Math.abs(blast.time - 1.025) < 1e-8, `blast at ${blast.time}`);
  }
});
