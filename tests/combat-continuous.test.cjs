"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), crypto = require("node:crypto");
const C = require("../combat-model.js"), G = require("../game-model.js");
const digest = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
function config(count = 1, modules = { drive: 1, sensor: 1, laser: 1 }) {
  const costs = require("../system-model.js").COSTS;
  const budgetPoints = count * Object.entries(modules).reduce((sum, [type, n]) => sum + costs[type] * n, 0);
  const fleet = id => ({ id, name: id, budgetPoints, reportLink: "em",
    units: Array.from({ length: count }, (_, i) => ({ id: `${id}-${i}`, modules, doctrine: "coast",
      offset: { x: i * 5, y: i * 10 }, approachAngle: i * .08, objective: i === 0 })) });
  const c = C.createFairScenario(fleet("a"), fleet("b"), { duration: 60, attackBudgetPoints: budgetPoints });
  Object.assign(c, { mu: 0, centralRadius: 0, dt: .025, sampleInterval: .5, c: 300000, maxSpeed: 600 });
  c.bodies.forEach((b, i) => {
    Object.assign(b, { x: 4000000 + i * 1000, y: i * 50, vx: 0, vy: 0,
      controller: { type: "coast", cadence: .025, parameters: {} }, orders: G.defaultOrders() });
    b.orders.laser.enabled = false;
  });
  for (const team of ["friendly", "enemy"]) c.friendlyKnowledgeByTeam[team] = c.bodies.filter(b => b.team === team)
    .map(b => ({ id: b.id, x: b.x, y: b.y, vx: b.vx, vy: b.vy, radius: b.radius, epoch: 0 }));
  return c;
}
test("continuous diagnostics exceed finite event cap per order, retain every tick, and reconstruct exactly", async () => {
  const c = config(8, { drive: 1 });
  c.dt = 1 / 64;
  for (const b of c.bodies) b.controller.cadence = c.dt;
  const run = C.createInteractiveRun(c), hashes = [];
  await run.start();
  for (let turn = 0; turn < 3; turn++) {
    const chunk = await run.advance({}, 60);
    const guidance = chunk.events.filter(e => e.type === "guidance");
    assert.equal(guidance.length, 16 * 3840);
    assert.ok(chunk.events.length > C.LIMITS.maxEvents);
    assert.equal(chunk.events.filter(e => e.type === "orders-locked").length, 1);
    assert.equal(guidance[0].time, turn * 60);
    assert.equal(guidance.at(-1).time, (turn + 1) * 60 - c.dt);
    assert.equal(new Set(guidance.map(e => `${e.actorId}:${e.time}`)).size, guidance.length);
    assert.equal(chunk.frame.time, (turn + 1) * 60);
    hashes.push(digest(chunk));
  }
  run.close();
  const replay = C.createInteractiveRun(c); await replay.start();
  for (const expected of hashes) assert.equal(digest(await replay.advance({}, 60)), expected);
  replay.close();
  assert.throws(() => C.runScenario(c), /Event safety limit exceeded/, "finite-run safety cap is unchanged");
});
test("continuous draining preserves delayed evidence and physical state across order chunks", async () => {
  const c = config();
  Object.assign(c, { c: 1000, signalScale: 2000000, hitThreshold: 0,
    laserPower: 1, delayNoise: 0 });
  c.bodies[1].x = c.bodies[0].x + 300;
  c.bodies[1].y = c.bodies[0].y;
  for (const b of c.bodies) {
    b.orders.sensor.mode = "fixed"; b.orders.sensor.width = Math.PI * 2;
    b.orders.shield.enabled = false;
    b.orders.laser.enabled = true;
  }
  const one = C.createInteractiveRun(c), split = C.createInteractiveRun(c);
  await one.start(); await split.start();
  const whole = await one.advance({}, 20), parts = [];
  for (let i = 0; i < 4; i++) parts.push(await split.advance({}, 5));
  assert.ok(whole.observations.length > 0);
  assert.ok(whole.shotEvaluations.length > 0);
  assert.ok(parts.some(p => p.frame.beams.length > 0), "finite-energy pulses cross order boundaries");
  assert.deepEqual(parts.at(-1).frame.contacts, whole.frame.contacts);
  for (const key of ["observations", "trackEvaluations", "shotEvaluations"])
    assert.deepEqual(parts.flatMap(p => p[key]), whole[key]);
  assert.deepEqual(parts.flatMap(p => p.events).filter(e => e.type !== "orders-locked"),
    whole.events.filter(e => e.type !== "orders-locked"));
  // 997da23: fireControlCounters are per-order-chunk diagnostic windows (startedAt = chunk start),
  // differenced by fire-control-feedback. Physical bodies match exactly; chunk counters sum to the whole.
  const physical = bodies => bodies.map(({ fireControlCounters, ...body }) => body);
  assert.deepEqual(physical(parts.at(-1).frame.bodies), physical(whole.frame.bodies));
  const totals = frames => {
    const out = {};
    for (const body of frames.flatMap(frame => frame.bodies)) for (const t of body.fireControlCounters.targets) {
      const row = out[`${body.id}:${t.contactId}`] ||= { evaluated: 0, eligible: 0, pulsesEmitted: 0, withheld: {} };
      for (const key of ["evaluated", "eligible", "pulsesEmitted"]) row[key] += t[key];
      for (const [reason, n] of Object.entries(t.withheld)) row.withheld[reason] = (row.withheld[reason] || 0) + n;
    }
    return out;
  };
  assert.deepEqual(parts.map(p => p.frame.bodies[0].fireControlCounters.startedAt), [0, 5, 10, 15]);
  assert.deepEqual(totals(parts.map(p => p.frame)), totals([whole.frame]));
  one.close(); split.close();
});
test("a dense 0.05-second reciprocal sensor encounter streams a legal 60-second order", async () => {
  const c = config(6, { sensor: 1 });
  Object.assign(c, { dt: .05, signalScale: 2000000 });
  c.bodies.forEach((b, i) => {
    const nearby = i < 2 || i >= 6 && i < 9;
    Object.assign(b, { x: nearby ? 4000000 + (b.team === "enemy" ? 300 : 0) : 4000000 + (i + 1) * 500000,
      y: nearby ? (i % 6) * 100 : 100000 });
    b.controller.cadence = .05;
    Object.assign(b.orders.sensor, { mode: nearby ? "fixed" : "off", width: Math.PI * 2 });
  });
  const runner = C.createInteractiveRun(c); await runner.start();
  const chunk = await runner.advance({}, 60);
  assert.ok(chunk.events.length > C.LIMITS.maxEvents);
  assert.equal(chunk.events.filter(e => e.type === "guidance").length, 12 * 1200);
  assert.ok(chunk.events.some(e => e.type === "report-delivered"));
  assert.ok(chunk.observations.some(e => e.transport === "em"));
  runner.close();
});
test("receipt-only diagnostics preserve physical frames, delivered evidence, and every selected receipt", async () => {
  const c = config();
  Object.assign(c, { c: 1000, signalScale: 2000000, hitThreshold: 0,
    laserPower: 1, delayNoise: 0 });
  c.bodies[1].x = c.bodies[0].x + 300;
  c.bodies[1].y = c.bodies[0].y;
  for (const b of c.bodies) {
    Object.assign(b.orders.sensor, { mode: "fixed", width: Math.PI * 2 });
    b.orders.shield.enabled = false; b.orders.laser.enabled = true;
  }
  const eventTypes = new Set(["kill", "blast", "module-destroyed", "surface-absorbed",
    "fire", "fire-withheld", "shield", "damage"]);
  const full = C.createInteractiveRun(c, { retainContacts: true });
  const compact = C.createInteractiveRun(c, { retainContacts: true, eventTypes });
  try {
    await full.start(); await compact.start();
    for (let i = 0; i < 3; i++) {
      const a = await full.advance({}, 5), b = await compact.advance({}, 5);
      assert.ok(a.events.some(e => e.type === "guidance"));
      assert.deepEqual(b.events, a.events.filter(e => eventTypes.has(e.type)));
      for (const key of ["frame", "frames", "observations", "trackEvaluations", "shotEvaluations", "summary"])
        assert.deepEqual(b[key], a[key], key);
    }
  } finally { full.close(); compact.close(); }
});
