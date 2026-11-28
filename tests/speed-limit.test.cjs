"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js"), S = require("../system-model.js"), B = require("../system-battle.js");

const start = { x: 4000000, y: 0, vx: -565.5132252404235, vy: -197.4735224737079 };
const force = { x: -1.888191069250162, y: -0.6593439815482735 };

test("both integrators round capped velocity inward rather than exceed the strict speed limit", () => {
  assert.ok(Math.hypot(start.vx, start.vy) < S.RULES.maxSpeed);
  const raw = { vx: start.vx + force.x, vy: start.vy + force.y };
  const scale = S.RULES.maxSpeed / Math.hypot(raw.vx, raw.vy);
  assert.equal(Math.hypot(raw.vx * scale, raw.vy * scale), 600.0000000000001,
    "the previous one-pass normalization produces an overspeed legal burn");
  for (const state of [
    S.integrate([], start, 0, 1, force),
    C.integrateStep(start, 1, 0, force, 1, S.RULES.maxSpeed),
  ]) {
    const speed = Math.hypot(state.vx, state.vy);
    assert.ok(speed <= 600);
    assert.ok(600 - speed < 1e-12, "rounding is not a new physical speed margin");
    assert.ok(Math.abs(state.vx * raw.vy - state.vy * raw.vx) < 1e-10);
  }
  assert.deepEqual(start, { x: 4000000, y: 0, vx: -565.5132252404235, vy: -197.4735224737079 });
});

test("speed capping preserves uncapped states and strictly bounds different headings and limits", () => {
  const unchanged = { x: 42, y: -7, vx: 3, vy: 4 };
  for (const limit of [5, 600, Infinity]) assert.deepEqual(C.limitSpeed({ ...unchanged }, limit), unchanged);
  for (const limit of [18, 600]) for (let i = 0; i < 4096; i++) {
    const angle = i * Math.PI * 2 / 4096;
    const input = { x: 4000000, y: 0, vx: (limit - 1) * Math.cos(angle), vy: (limit - 1) * Math.sin(angle) };
    const thrust = { x: 2 * Math.cos(angle), y: 2 * Math.sin(angle) };
    for (const output of [
      S.integrate([], input, 0, 1, thrust, 1, limit),
      C.integrateStep(input, 1, 0, thrust, 1, limit),
    ]) assert.ok(Math.hypot(output.vx, output.vy) <= limit, `${limit}: heading ${angle}`);
  }
});

test("combat validation still rejects even one-ULP overspeed and all original body bounds", () => {
  const config = C.createScenario("covert-pass", { maxSpeed: 600, c: S.RULES.lightSpeed });
  const original = { ...config.bodies[0] };
  for (const invalid of [
    { vx: 414.84157551915933, vy: -433.4817957201683 },
    { vx: 600.0000000000001, vy: 0 },
    { x: 10000001 }, { x: -10000001 }, { y: Infinity }, { vx: NaN },
    { radius: 0 }, { radius: -1 }, { hullMass: -1 }, { signature: -Number.MIN_VALUE },
    { hullMass: 0, modules: original.modules.map(m => ({ ...m, mass: 0 })) },
  ]) {
    config.bodies[0] = { ...original, ...invalid };
    assert.throws(() => C.validateConfig(config), /Invalid body/);
  }
  config.bodies[0] = { ...original, vx: 600, vy: 0 };
  assert.doesNotThrow(() => C.validateConfig(config));
  config.maxSpeed = config.c;
  assert.throws(() => C.validateConfig(config), /below propagation speed/);
});

test("a legal max-speed remote hull does not block tactical entry and resumes from a native save", async () => {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
    S.deploy(w, side, plan);
  }
  const [a, remote, b] = w.ships;
  Object.assign(a, { x: 4000000, y: 0, vx: 0, vy: 0 });
  Object.assign(b, { x: 4001000, y: 0, vx: 0, vy: 0 });
  Object.assign(remote, S.integrate([], { ...start, x: -4000000 }, 0, 1, force));
  for (const ship of w.ships) ship.flight = { mode: "coast" };
  S.remember(w);
  await B.enter(w, S, [[a.id, b.id]]);
  assert.equal(w.mode, "tactical");
  assert.ok(!w.engagement.shipIds.includes(remote.id));
  assert.ok(w.engagement.config.bodies.some(body => body.id === remote.id),
    "distant ships remain simulated; excluding them is not the fix");
  assert.doesNotThrow(() => C.validateConfig(w.engagement.config));
  await S.advance(w, 60);
  const restored = await restoreBoundary(w);
  await S.advance(w, 60);
  await S.advance(restored, 60);
  assert.deepEqual(restored, w, "a paused native save resumes the same capped velocity");
});
