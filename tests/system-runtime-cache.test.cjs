"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js");
const { serialize, deserialize } = require("node:v8");
const copy = value => deserialize(serialize(value));
async function tacticalWorld(rulesVersion) {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1, rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { x: 4000000 + i * 300, y: 0, vx: 0, vy: 0 });
    ship.flight = { mode: "coast" }; ship.systems.sensor.mode = "fixed"; ship.systems.sensor.width = Math.PI * 2;
    ship.systems.laser.enabled = false;
    for (const module of ship.inventory) if (module.type === "laser" && module.mission) module.mission.enabled = false;
  }
  S.remember(w);
  await B.enter(w, S, [w.ships.map(s => s.id)]);
  await S.advance(w, 60);
  return w;
}
test("v21 tactical checkpoints serialize control data and rebuild capture emission callbacks on restore", async t => {
  const w = await tacticalWorld(21);
  t.after(() => B.discard(w));
  const checkpoint = copy(await S.exportRuntime(w));
  const restored = copy(B.saveView(w, checkpoint));
  t.after(() => B.discard(restored));
  await S.restoreRuntime(restored, checkpoint);
  for (const world of [w, restored]) await S.advance(world, 60);
  assert.deepEqual(await S.exportRuntime(restored), await S.exportRuntime(w));
});
test("native runtime export/restore leaves world state untouched and executes no historical integration", async () => {
  const original = await tacticalWorld(), canonical = copy(original);
  const checkpoint = await S.exportRuntime(original), restored = copy(original);
  assert.deepEqual(original, canonical);
  assert.equal(restored.engagement.runnerCheckpoint, undefined, "latest runtime is not inserted into canonical world");
  await assert.rejects(S.exportRuntime(restored), { code: "SAVE_RUNNER_UNAVAILABLE" });
  const integrate = S.integrate;
  let integrations = 0;
  S.integrate = () => { integrations++; throw new Error("historical advance"); };
  try {
    const result = await S.restoreRuntime(restored, copy(checkpoint));
    assert.equal(result.time, original.time);
    assert.equal(integrations, 0);
    assert.deepEqual(restored, canonical);
    assert.deepEqual(await S.exportRuntime(restored), checkpoint);
  } finally { S.integrate = integrate; }
  for (const seconds of [60, 90]) {
    for (const w of [original, restored]) {
      S.applyCommands(w, "a", { groups: [] });
      S.applyCommands(w, "b", { groups: [] });
      await S.advance(w, seconds);
    }
    assert.deepEqual(restored, original);
    assert.deepEqual(await S.exportRuntime(restored), await S.exportRuntime(original));
    for (const side of ["a", "b"]) assert.deepEqual(S.observe(restored, side), S.observe(original, side));
  }
});
test("native restore rejects a different accepted epoch without replacing the live runner", async () => {
  const w = await tacticalWorld(), latest = await S.exportRuntime(w);
  await S.advance(w, 60);
  const next = await S.exportRuntime(w), canonical = copy(w), restored = copy(w);
  await S.restoreRuntime(restored, copy(next));
  assert.deepEqual(restored, canonical);
  await assert.rejects(S.restoreRuntime(restored, latest), { code: "SAVE_RUNNER_BOUNDARY" });
  await assert.rejects(S.restoreRuntime(restored, { ...next, time: next.time + 1 }), { code: "SAVE_RUNNER_BOUNDARY" });
  assert.deepEqual(restored, canonical);
  assert.deepEqual(await S.exportRuntime(restored), next);
});
test("preview and transactional reconfiguration never stringify the whole source world", async () => {
  const w = await tacticalWorld(), canonical = copy(w), ship = w.ships[0];
  const command = { groups: [], reconfigure: [{ kind: "separate", shipId: ship.id,
    moduleIds: [ship.inventory[0].id], childId: "a-preview-child" }] };
  const expectedValidation = S.validateCommands(w, "a", command);
  const expectedPreview = S.preview(w, "a", command, { horizon: 1 });
  const stringify = JSON.stringify;
  JSON.stringify = (value, ...args) => {
    if (value === w) throw new Error("whole source world serialization");
    return stringify(value, ...args);
  };
  try {
    assert.deepEqual(S.validateCommands(w, "a", command), expectedValidation);
    assert.deepEqual(S.preview(w, "a", command, { horizon: 1 }), expectedPreview);
  } finally { JSON.stringify = stringify; }
  assert.deepEqual(w, canonical);
  assert.equal(w.ships.some(s => s.id === "a-preview-child"), false);
});
