"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js"), G = require("../game-model.js");
const Codec = require("../combat-checkpoint.js");
function config() {
  const costs = require("../system-model.js").COSTS, budget = costs.sensor + costs.laser + costs.shield;
  const fleet = id => ({ id, name: id, budgetPoints: budget, reportLink: "em",
    units: [{ id, modules: { sensor: 1, laser: 1, shield: 1 }, doctrine: "coast",
      offset: { x: 0, y: 0 }, approachAngle: 0, objective: true }] });
  const c = C.createFairScenario(fleet("a"), fleet("b"), { duration: 60, attackBudgetPoints: budget });
  Object.assign(c, { mu: 0, centralRadius: 0, dt: .05, sampleInterval: .5, c: 1000, maxSpeed: 600,
    signalScale: 2000000, hitThreshold: 0, laserPower: 1, delayNoise: 0 });
  c.bodies.forEach((b, i) => {
    Object.assign(b, { x: 4000000 + i * 300, y: 0, vx: 0, vy: 0,
      controller: { type: "coast", cadence: .05, parameters: {} }, orders: G.defaultOrders() });
    Object.assign(b.orders.sensor, { mode: "fixed", width: Math.PI * 2 });
    b.orders.shield.enabled = false;
  });
  return c;
}
test("v19 allied fixes follow maneuver, layer, loss and regroup truth at each query without radio work", async t => {
  const c = config(); c.rulesVersion = 19;
  const ally = structuredClone(c.bodies[0]);
  ally.id = "ally"; ally.x += 100; ally.vy = 3;
  ally.modules.forEach((m, i) => { m.id = `ally-${i}`; });
  c.bodies.push(ally);
  c.resourceLedger.defender.spentPoints *= 2; c.resourceLedger.defender.budgetPoints *= 2;
  c.bodies[0].orders.sensor.mode = "track"; c.bodies[0].orders.sensor.targetId = ally.id;
  let defendedReads = 0;
  const runtime = { retainContacts: true, guidanceFriendlyTarget: () => ally.id, guidanceController(packet) {
    if (packet.defended) {
      defendedReads++;
      assert.equal(packet.defended.id, ally.id);
      assert.equal(packet.defended.epoch, packet.time);
      assert.equal(packet.defended.accelerationBound, 0);
      assert.equal(packet.defended.ended, false);
      assert.equal(packet.defended.inventory, undefined);
    }
    return { fx: 0, fy: 0 };
  } };
  const run = C.createInteractiveRun(c, runtime);
  t.after(() => run.close());
  const replacementBodies = out => structuredClone(out.frame.bodies).map(body => ({
    ...body, ...(body.shield ? { initialShield: { capacity: body.shield.capacity, lastHit: body.shield.lastHit } } : {}),
  }));
  const state = () => Codec.unpack(run.checkpoint().state, v => ({ checkpoint: () => v }));
  const verify = () => {
    const saved = state();
    assert.equal(Object.hasOwn(saved, "pendingNavigation"), false);
    for (const [id, obs] of saved.observers) {
      assert.equal(Object.hasOwn(obs, "nextNavigation"), false);
      const receiver = saved.bodies.find(b => b.id === id);
      const allies = saved.bodies.filter(b => b.team === receiver.team);
      for (const body of allies) assert.deepEqual(obs.friendlyNavigation.find(n => n.id === body.id), {
        id: body.id, layer: body.layer ?? 0, x: body.x, y: body.y, vx: body.vx, vy: body.vy,
        radius: body.radius, epoch: saved.time, accelerationBound: 0, ended: !body.alive,
      });
      assert.ok(obs.friendlyNavigation.every(n => !saved.bodies.some(b => b.id === n.id && b.team !== receiver.team)));
    }
    return saved;
  };
  await run.start(); verify();
  let out = await run.advance({}, .5); verify();
  assert.ok(defendedReads > 0);
  assert.ok(out.frame.bodies[0].sensorHeading > 0, "friendly tracking points at the current moving ally");
  const replacement = replacementBodies(out), moving = replacement.find(b => b.id === "ally");
  Object.assign(moving, { layer: 1, vx: -5, vy: -7 });
  let events = [];
  out = await run.advance({}, .5, replacement); events.push(...out.events); verify();
  assert.notEqual(out.frame.bodies.find(b => b.id === "ally").x, moving.x);
  const damaged = replacementBodies(out), lost = damaged.find(b => b.id === "ally");
  lost.modules.forEach(m => { m.hp = 0; }); lost.alive = false;
  out = await run.advance({}, .5, damaged); events.push(...out.events);
  const ended = verify().observers.get(c.bodies[0].id).friendlyNavigation.find(n => n.id === "ally");
  assert.equal(ended.ended, true);
  const remaining = replacementBodies(out).filter(b => b.id !== "ally");
  remaining[0].modules.push(...lost.modules);
  out = await run.advance({}, .5, remaining); events.push(...out.events);
  assert.equal(verify().observers.get(c.bodies[0].id).friendlyNavigation.find(n => n.id === "ally").ended, true);
  const split = replacementBodies(out), parent = split[0], sensor = parent.modules.find(m => m.type === "sensor" && m.hp > 0);
  const child = { ...structuredClone(parent), id: "split-child", x: parent.x + 10, modules: [sensor] };
  parent.modules = parent.modules.filter(m => m !== sensor); split.push(child);
  out = await run.advance({}, .5, split); events.push(...out.events);
  assert.ok(verify().observers.get(child.id).friendlyNavigation.some(n => n.id === parent.id && !n.ended));
  assert.ok(events.every(e => !["friendly-navigation", "friendly-navigation-ended"].includes(e.type)));
  const checkpoint = JSON.parse(JSON.stringify(run.checkpoint()));
  const reorderedConfig = Object.fromEntries(Object.entries(c).reverse());
  const restored = C.createInteractiveRun(reorderedConfig, { ...runtime, restoreCheckpoint: checkpoint });
  t.after(() => restored.close());
  await restored.start();
  assert.deepEqual(await restored.advance({}, .5), await run.advance({}, .5));
});

test("explicit v18 retains retarded navigation, its queue, cadence and delivery events", async t => {
  const c = config(); c.rulesVersion = 18;
  const ally = structuredClone(c.bodies[0]); ally.id = "ally"; ally.x += 1000; ally.vy = 3;
  ally.modules.forEach((m, i) => { m.id = `ally-${i}`; }); c.bodies.push(ally);
  c.resourceLedger.defender.spentPoints *= 2; c.resourceLedger.defender.budgetPoints *= 2;
  const run = C.createInteractiveRun(c);
  t.after(() => run.close());
  await run.start();
  const out = await run.advance({}, 3);
  const saved = Codec.unpack(run.checkpoint().state, v => ({ checkpoint: () => v }));
  const obs = saved.observers.get(c.bodies[0].id), fix = obs.friendlyNavigation.find(n => n.id === "ally");
  assert.ok(Array.isArray(saved.pendingNavigation));
  assert.ok(Number.isFinite(obs.nextNavigation));
  assert.ok(fix.epoch < saved.time);
  assert.ok(out.events.some(e => e.type === "friendly-navigation"));
});
test("checkpoint graph preserves aliases, nonfinite clocks, prototype-safe keys and collection identity", () => {
  const shared = { x: undefined, a: Infinity, b: NaN, c: -0 };
  const original = { a: shared, b: shared, map: new Map([[shared, new Set([shared])]]) };
  Object.defineProperty(original, "__proto__", { value: shared, enumerable: true });
  const restored = Codec.unpack(JSON.parse(JSON.stringify(Codec.pack(original))));
  assert.deepEqual(restored, original); assert.equal(restored.a, restored.b);
  assert.equal([...restored.map.keys()][0], restored.a); assert.equal(restored.__proto__, restored.a);
  assert.throws(() => Codec.unpack({ version: 1, nodes: [["wat", []]], root: ["ref", 0] }), /node type/);
});
test("paused checkpoint restores every future frame, receipt, evidence and random stream exactly", async () => {
  let lineageReads = 0, repeatedReads = 0, invalidatedReads = 0;
  const reads = new WeakMap();
  const c = config(), runtime = { retainContacts: true, deliveredContacts(body, contacts, at, revision) {
    assert.ok(revision);
    const fingerprint = JSON.stringify(contacts), previous = reads.get(revision);
    if (previous?.revision === revision.revision) {
      repeatedReads++;
      assert.equal(fingerprint, previous.fingerprint, "Unchanged read revisions cannot hide native contact mutations.");
      assert.equal(contacts, previous.contacts, "Retained contact reads do not rebuild unchanged arrays.");
    } else if (previous) invalidatedReads++;
    reads.set(revision, { revision: revision.revision, contacts, fingerprint });
    for (const contact of contacts) if (contact.origin) {
      lineageReads++;
      assert.equal(Object.isFrozen(contact), false, "Native geometry remains mutable.");
    }
    return contacts;
  } };
  const original = C.createInteractiveRun(c, runtime);
  await original.start();
  await original.advance({}, 4.65);
  const checkpoint = JSON.parse(JSON.stringify(original.checkpoint()));
  const state = Codec.unpack(checkpoint.state, v => ({ checkpoint: () => v }));
  assert.ok(state.pulses.length, "pending finite-light pulses cross cutover");
  assert.ok(state.pending.length || state.pendingCoordination.length || state.pendingNavigation.length, "delayed transport crosses cutover");
  const restored = C.createInteractiveRun(c, { ...runtime, restoreCheckpoint: checkpoint });
  const start = await restored.start();
  assert.equal(start.time, 4.65);
  for (const seconds of [.5, 1, 5]) assert.deepEqual(await restored.advance({}, seconds), await original.advance({}, seconds));
  assert.ok(lineageReads > 0);
  assert.ok(repeatedReads > 0);
  assert.ok(invalidatedReads > 0);
  original.close(); restored.close();
  const altered = structuredClone(checkpoint); altered.config.c++;
  const rejected = C.createInteractiveRun(c, { ...runtime, restoreCheckpoint: altered });
  await assert.rejects(rejected.start(), /configuration mismatch/);
});
