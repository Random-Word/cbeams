"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js");
const { hash } = require("../system-service.cjs");
const restoreBoundary = require("./helpers/native-boundary.cjs");

function world(captures = 2) {
  const w = S.create(1573, 12, { arrivalScenario: "fold-arrival" });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival);
    p.ships = [p.ships[0]];
    p.ships[0].modules.capture = captures;
    S.deploy(w, side, p);
  }
  return w;
}
function orbit(w, ship, bodyId) {
  const body = w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(ship, { layer: 0, x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy });
  (w.intel[ship.side].bodyEvidence ||= {})[bodyId] = { bodyId, status: "surveyed", epoch: w.time };
  const picture = require("../fleet-intelligence.js").ensure(ship);
  ((picture.survey ||= {}).bodyEvidence ||= {})[bodyId] = w.intel[ship.side].bodyEvidence[bodyId];
}
function load(w, index, ship, slot) {
  Object.assign(w.relics[index], { kind: "carried", bodyId: null, carrierId: ship.id, moduleId: slot.id });
  ship.carryingRelic = true;
}
test("two sequential genuine captures fill distinct selected modules without accelerating shared excavation", () => {
  const w = world(), ship = w.ships[0], slots = ship.inventory.filter(m => m.type === "capture");
  const bodies = w.relics.map(r => r.bodyId);
  for (let i = 0; i < 2; i++) {
    orbit(w, ship, bodies[i]);
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id],
      flight: { mode: "capture", bodyId: bodies[i], moduleId: slots[i].id } }] });
    S.capture(w, 0);
    w.time += 3000; orbit(w, ship, bodies[i]); S.capture(w, 3000);
    assert.equal(w.sites[bodies[i]].excavation, 3000, "extra slots do not provide free work rate");
    const remaining = S.RULES.excavationDwell + S.RULES.captureDwell - 3000;
    w.time += remaining; orbit(w, ship, bodies[i]); S.capture(w, remaining);
    assert.equal(w.relics[i].moduleId, slots[i].id);
    assert.equal(ship.extraction.status, "cargo-acquired");
  }
  const o = S.observe(w, "a");
  assert.equal(o.own[0].cargoCount, 2);
  assert.equal(o.own[0].cargoCapacity, 2);
  assert.deepEqual(o.relic.ownCargo.map(c => c.moduleId), slots.map(m => m.id));
  assert.equal(o.own[0].inventory.filter(m => m.cargo).length, 2);
  const state = hash(w);
  assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id],
    flight: { mode: "capture", bodyId: bodies[2], moduleId: slots[0].id } }] }),
  e => e.issues[0].code === "CAPTURE_CAPACITY_OCCUPIED" && e.issues[0].path.endsWith(".moduleId"));
  assert.equal(hash(w), state, "failed slot selection cannot replace existing cargo");
});
test("capture slots reject foreign, unknown, wrong-type and destroyed modules with structured paths", () => {
  const w = world(), ship = w.ships[0], bodyId = w.relics[0].bodyId;
  orbit(w, ship, bodyId);
  const dead = ship.inventory.find(m => m.type === "capture"); dead.hp = 0;
  for (const [moduleId, code] of [
    ["unknown", "CAPTURE_MODULE"],
    [w.ships[1].inventory.find(m => m.type === "capture").id, "CAPTURE_MODULE"],
    [ship.inventory.find(m => m.type === "drive").id, "CAPTURE_MODULE"],
    [dead.id, "CAPTURE_MODULE_DESTROYED"],
  ]) {
    const state = hash(w);
    assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId, moduleId } }] }),
      e => e.issues[0].code === code && e.issues[0].shipId === ship.id && e.issues[0].path === "groups[0].flight.moduleId");
    assert.equal(hash(w), state);
  }
});
test("one hull crossing scores each loaded capture module once and clears all slots, including surplus cargo", async () => {
  for (const count of [2, 3]) {
    const w = world(count), ship = w.ships[0], slots = ship.inventory.filter(m => m.type === "capture");
    slots.forEach((slot, i) => load(w, i, ship, slot));
    const inventory = S.clone(ship.inventory);
    Object.assign(ship, { layer: 0, x: S.RULES.outerRadius - 20, y: 0, vx: 100, vy: 0 });
    await S.advance(w, 60);
    assert.equal(w.objectives.score.a, count);
    assert.equal(w.winner, "a");
    assert.ok(w.time < .21);
    assert.equal(S.carriedRelics(w, ship).length, 0);
    assert.equal(S.observe(w, "a").relic.ownCargo.length, 0);
    assert.equal(ship.carryingRelic, false);
    assert.deepEqual(ship.inventory, inventory, "scoring does not refit a ship");
    S.capture(w, 0); assert.equal(w.objectives.score.a, count);
  }
});
test("destroying one loaded module drops only its cargo and keeps the remaining hull translation-locked", () => {
  const w = world(), ship = w.ships[0], slots = ship.inventory.filter(m => m.type === "capture");
  slots.forEach((slot, i) => load(w, i, ship, slot));
  slots[0].hp = 0;
  S.capture(w, 0);
  assert.equal(w.relics[0].kind, "drifting");
  assert.equal(w.relics[1].kind, "carried");
  assert.equal(ship.carryingRelic, true);
  assert.equal(S.observe(w, "a").own[0].cargoCount, 1);
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "crash-translate", toLayer: 1 } }] }),
    e => e.issues[0].code === "RELIC_TRANSLATION_FORBIDDEN");
  ship.alive = false; S.capture(w, 0);
  assert.equal(w.relics[1].kind, "drifting");
  assert.equal(ship.carryingRelic, false);
});
test("cargo ownership and pose follow stable module identity, never the cached carrier alias", () => {
  const w = world(), [a, b] = w.ships, slot = a.inventory.find(m => m.type === "capture");
  load(w, 0, a, slot);
  a.inventory = a.inventory.filter(m => m !== slot);
  b.inventory.push(slot);
  assert.equal(S.carriedRelics(w, a).length, 0);
  assert.equal(S.carriedRelics(w, b).length, 1);
  assert.deepEqual(S.relicPose(w, w.time, w.relics[0]), { x: b.x, y: b.y, vx: b.vx, vy: b.vy });
  S.capture(w, 0);
  assert.equal(w.relics[0].carrierId, b.id, "cached compatibility alias is repaired from the module owner");
});
test("tactical multi-cargo crossing resumes exactly from a native boundary", async () => {
  const w = world(), ship = w.ships[0], slots = ship.inventory.filter(m => m.type === "capture");
  slots.forEach((slot, i) => load(w, i, ship, slot));
  Object.assign(ship, { layer: 0, x: S.RULES.outerRadius - 20, y: 0, vx: 100, vy: 0 });
  Object.assign(w.ships[1], { layer: 0, x: ship.x - 1000, y: ship.y, vx: 0, vy: 0 });
  await B.enter(w, S, [[ship.id, w.ships[1].id]]);
  const restored = await restoreBoundary(w);
  await S.advance(w, 60);
  await S.advance(restored, 60);
  assert.equal(hash(w), hash(restored));
  assert.equal(w.objectives.score.a, 2);
  assert.equal(w.winner, "a");
  assert.equal(ship.carryingRelic, false);
});
test("a loaded first slot cannot satisfy a second-site sequence goal or hide a genuine empty search", () => {
  const w = world(), ship = w.ships[0], slots = ship.inventory.filter(m => m.type === "capture");
  load(w, 0, ship, slots[0]);
  const bodyId = w.relics[1].bodyId;
  orbit(w, ship, bodyId);
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "capture", bodyId, moduleId: slots[1].id, timeout: 7000 },
    { mode: "escape", heading: 0 },
  ] } }] };
  S.applyCommands(w, "a", command, { assess: false });
  S.navigation(ship, ship.flight, w.bodies, w.time, [], null);
  assert.equal(ship.flightProgress.index, 0);
  assert.equal(ship.flightProgress.goal.reached, false);
  assert.equal(S.preview(w, "a", { groups: [] }, { horizon: 30 }).paths[0].transitions.length, 0);
  const empty = w.bodies.find(b => b.kind === "moon" && !w.relics.some(r => r.bodyId === b.id)).id;
  orbit(w, ship, empty);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId: empty, moduleId: slots[1].id } }] });
  S.capture(w, 0);
  w.time = S.RULES.excavationDwell + S.RULES.captureDwell; orbit(w, ship, empty); S.capture(w, w.time);
  assert.equal(ship.extraction.status, "no-relic-found");
  assert.equal(S.carriedRelics(w, ship).length, 1);
  assert.equal(S.captureSlot(w, ship).id, slots[1].id);
});
