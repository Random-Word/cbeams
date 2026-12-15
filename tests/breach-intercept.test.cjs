"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js");
const Registry = require("../order-tool-registry.cjs");
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const restoreBoundary = require("./helpers/native-boundary.cjs");

const X = 500000, Y = 100000;
function setup(modules, receivers = false) {
  const w = S.create(1573, 25);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0;
    plan.ships = plan.ships.slice(0, (side === "b" && receivers || side === "a" && modules.warhead) ? 2 : 1);
    for (const hull of plan.ships) hull.modules = side === "a" ? modules : { drive: 1, ...(receivers && { sensor: 3 }) };
    if (side === "a" && plan.ships[1]) plan.ships[1].modules = { drive: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(h => h.side === "a"), [local, remote] = w.ships.filter(h => h.side === "b");
  Object.assign(ship, { layer: 1, layerSegment: 0, x: X, y: Y, vx: 0, vy: 0 });
  Object.assign(local, { layer: 0, layerSegment: 0, x: 4 * X + 5000, y: 4 * Y, vx: 0, vy: 0 });
  if (remote) Object.assign(remote, { layer: 1, layerSegment: 0, x: X + 5000, y: Y, vx: 0, vy: 0 });
  for (const hull of w.ships) {
    hull.systems.laser.enabled = false;
    Object.assign(hull.systems.sensor, { mode: "fixed", heading: Math.PI, width: 1, active: false });
  }
  w.history = {}; w.moduleHistory = {}; w.pendingReports = [];
  S.remember(w);
  return { w, ship, local, remote };
}
const commandFor = (ship, flight) => ({ groups: [{ shipIds: [ship.id], flight }] });
const crash = { mode: "crash-translate", toLayer: 0 };
const issue = (w, ship, flight = crash) => S.applyCommands(w, "a", commandFor(ship, flight), { assess: false });
function stepTo(w, end) {
  while (w.time < end) {
    const dt = S.stepSize(w, end - w.time);
    assert.ok(dt > 0 && w.time + dt > w.time);
    S.moveShips(w, dt); S.afterStep(w, dt);
  }
}

test("breach spool coasts and its exact endpoint survives a native boundary save", async t => {
  const { w, ship } = setup({ drive: 3, capture: 1 });
  t.after(() => B.discard(w));
  ship.vx = 20;
  issue(w, ship, { mode: "sequence", legs: [{ ...crash, timeout: 10 }, { mode: "coast", duration: 30 }] });
  await B.enter(w, S, [[ship.id]]);
  await B.advance(w, S, 4);
  assert.equal(ship.flightProgress.breachSpool.startedAt, 0);
  assert.equal(ship.layer, 1);
  assert.equal(ship.x, X + 80);
  const restored = await restoreBoundary(w);
  t.after(() => B.discard(restored));
  for (const run of [w, restored]) {
    const hull = run.ships[0];
    await B.advance(run, S, 5.95);
    assert.equal(hull.layer, 1);
    assert.equal(S.moduleCount(hull, "drive"), 3);
    await B.advance(run, S, .05);
    assert.equal(hull.layer, 0, JSON.stringify([run.time, hull.flightProgress]));
    assert.equal(hull.x, 4 * (X + 200));
    assert.equal(hull.vx, 20);
    assert.equal(hull.lastTranslation.time, 10);
    assert.deepEqual(hull.lastTranslation.lostDrives, hull.inventory.filter(m => m.type === "drive")
      .map(m => m.id).sort().slice(0, 2));
    assert.equal(S.moduleCount(hull, "drive"), 1);
    assert.equal(hull.flightProgress.index, 1);
    assert.equal(hull.flightProgress.breachSpool, undefined);
    for (const id of hull.lastTranslation.lostDrives)
      assert.deepEqual(run.moduleHistory[id].filter(p => p.time === 10).map(p => [p.layer, p.alive]), [[1, true], [0, false]]);
  }
});

test("drive loss or replacement aborts a breach without transmitting future light", () => {
  for (const abort of ["drive", "death", "relic", "replacement"]) {
    const { w, ship } = setup({ drive: 1, capture: 1 });
    issue(w, ship);
    stepTo(w, 4);
    assert.equal(ship.layer, 1);
    if (abort === "drive") {
      ship.inventory.find(m => m.type === "drive").hp = 0;
      S.Topology.geometry(ship);
    } else if (abort === "death") ship.alive = false;
    else if (abort === "relic") ship.cargoModuleIds = [ship.inventory.find(m => m.type === "capture").id];
    else issue(w, ship, { mode: "coast" });
    stepTo(w, 10);
    assert.equal(ship.layer, 1);
    assert.equal(ship.lastTranslation, undefined);
    assert.equal(ship.flightProgress?.breachSpool, undefined);
    if (abort !== "replacement") assert.equal(ship.translationFailure.code, "PROPULSION_LOST");
    assert.ok(w.emissionEvents.every(e => e.end <= 4));
  }
});

test("both finite-light sensing paths receive the mapped spool, with ordinary public surface occlusion", async t => {
  for (const tactical of [false, true]) for (const blocked of [false, true]) {
    const { w, ship, local, remote } = setup({ drive: 2, capture: 1 }, true);
    t.after(() => B.discard(w));
    if (blocked) {
      const x = 4 * X + 2500, y = 4 * Y;
      w.bodies.push({ id: "breach-test-moon", kind: "moon", radius: 300, mu: 0,
        parentId: w.bodies[0].id, direction: 1, phase: Math.atan2(y, x), orbitRadius: Math.hypot(x, y), period: 1e15 });
    }
    issue(w, ship);
    if (tactical) {
      await B.enter(w, S, [[ship.id]]);
      await B.advance(w, S, 5);
    } else {
      stepTo(w, .01);
      S.sense(w);
      const firstLight = 5000 / S.RULES.lightSpeed;
      assert.ok(firstLight > .01);
      assert.ok(!w.pendingReports.some(r => r.data?.channel === "flash"));
      stepTo(w, 5);
    }
    assert.equal(ship.layer, 1, "the receiver sees spool light before the hull emerges");
    assert.equal(w.emissionEvents.filter(e => e.kind === "breach-spool").length, 2);
    const contacts = tactical ? w.tacticalFrame.contacts :
      [...w.pendingReports.filter(r => r.type === "contact").map(r => r.data), ...S.observe(w, "b").contacts];
    const flashes = contacts.filter(q => q.channel === "flash");
    for (const receiver of [local, remote]) {
      const hit = flashes.find(q => q.ownerId === receiver.id);
      assert.equal(!!hit, receiver === remote || !blocked, `tactical=${tactical}; blocked=${blocked}; layer=${receiver.layer}`);
      if (hit) {
        assert.equal(hit.kind, "bearing");
        assert.equal(hit.layer, receiver.layer);
        assert.ok(!JSON.stringify(hit).includes(ship.id));
      }
    }
  }
});

function target(w, ship, x, velocity = 0) {
  const contactId = "delivered-target";
  replaceDeliveredContacts(w, "a", [{ id: contactId, ownerId: ship.id, kind: "track", layer: 0,
    x, y: 4 * Y, vx: velocity, vy: 0, epoch: w.time, deliveredAt: w.time, observations: 4,
    measurementEpoch: w.time, positionSigma: 1, velocitySigma: .001 }]);
  return contactId;
}

test("breach intercept steers to the moving delivered projection before spooling", () => {
  const { w, ship } = setup({ drive: 2, capture: 1 });
  const epoch = .37, x = 4 * X + 420, vx = -2, leadSeconds = 5;
  stepTo(w, epoch);
  const contactId = target(w, ship, x, vx);
  issue(w, ship, { mode: "breach-intercept", contactId, leadSeconds, emergencyPower: true });
  while (!ship.flightProgress?.breachSpool && w.time < 60) stepTo(w, w.time + .5);
  const startedAt = ship.flightProgress?.breachSpool?.startedAt;
  assert.ok(startedAt > epoch, "the current coast would miss the moving estimate");
  assert.ok(ship.inventory.some(m => m.type === "drive" && m.heat > 0));
  stepTo(w, startedAt + 9.99);
  assert.equal(ship.layer, 1);
  stepTo(w, startedAt + 10);
  assert.equal(ship.lastTranslation?.time, startedAt + 10);
  assert.equal(ship.layer, 0);
  assert.equal(ship.flightProgress.breachTerminal.mode, "intercept");
  assert.ok(Math.abs(ship.x - (x + vx * (w.time + leadSeconds - epoch))) <= 100);
});

test("ballistic and powered breach intercepts detonate on delivered evidence, not truth poses", async t => {
  for (const drives of [1, 2]) {
    const { w, ship, local } = setup({ drive: drives, warhead: 1 });
    t.after(() => B.discard(w));
    const offset = drives === 1 ? 4 : 45;
    const contactId = target(w, ship, 4 * X + offset);
    local.x = 4 * X + offset;
    const flight = { mode: "breach-intercept", contactId, arm: drives === 1 ? "terminal" : "immediate",
      ...(drives === 2 ? { closestApproachFuse: true } : {}) };
    const command = commandFor(ship, flight);
    assert.equal(S.validateCommands(w, "a", command, { assess: false }).valid, true);
    const forecast = S.preview(w, "a", command, { horizon: 45, mandatorySafety: false }).paths[0];
    assert.equal(forecast.points.find(p => p.layer === 0)?.time, 10);
    const changedTruth = S.clone(w);
    changedTruth.ships.find(h => h.id === local.id).x += 5000;
    assert.deepEqual(S.preview(changedTruth, "a", command, { horizon: 45, mandatorySafety: false }).paths[0], forecast);
    issue(w, ship, flight);
    await S.advance(w, 60);
    assert.equal(ship.lastTranslation?.time, 10, JSON.stringify([w.time, ship.flightProgress, ship.flight,
      S.guidanceContacts(w, ship).map(q => [q.id, q.layer])]));
    assert.equal(ship.lastTranslation.lostDrives.length, 1);
    const blast = w.events.find(e => e.type === "combat-blast" && e.shipId === ship.id);
    assert.ok(blast, `drive count ${drives}: ${JSON.stringify(ship.interceptPlan?.execution)}`);
    assert.ok(blast.time >= (drives === 1 ? 10 : 10.5));
    if (drives === 1) assert.equal(blast.time, 10);
    else assert.ok(blast.time > 12, "terminal homing closes the initial 45 km separation");
    assert.equal(local.alive, false);
  }
});

test("breach-intercept closed action and validation require a destination target", () => {
  const { w, ship } = setup({ drive: 1, capture: 1 });
  const contactId = target(w, ship, 4 * X + 50, 5);
  const flight = { mode: "breach-intercept", contactId, leadSeconds: 2, closestApproachFuse: true, arm: "terminal" };
  const tool = Registry.planning().edit_actions;
  const decode = (...actions) => tool.decode({ snapshotId: "s1", changes: [{ hulls: [ship.id], actions }] });
  const { mode: action, ...params } = flight;
  assert.deepEqual(decode({ action, ...params }).steps[0].patch.flight, flight);
  assert.throws(() => decode({ action, contactId, point: { x: 0, y: 0 } }), { code: "INVALID_COMMAND" });
  assert.throws(() => decode({ action, contactId, fromLayer: 1 }), { code: "INVALID_COMMAND" });
  assert.throws(() => S.validateCommands(w, "a", commandFor(ship, { ...flight, toLayer: 2 }), { assess: false }),
    e => e.issues[0].code === "RANGED_CONTACT_REQUIRED");
  assert.equal(S.validateCommands(w, "a", commandFor(ship, flight), { assess: false }).valid, true);
  assert.equal(S.validateCommands(w, "a", commandFor(ship, { ...flight,
    contactId: `receiver:${JSON.stringify([ship.id, contactId])}` }), { assess: false }).valid, true);
});
