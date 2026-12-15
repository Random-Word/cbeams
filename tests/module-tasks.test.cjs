"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../combat-model.js");
const G = require("../game-model.js");
const TAU = 2 * Math.PI;
const copy = x => JSON.parse(JSON.stringify(x));

function fixture(sensors = 2, targetModules = { shield: 1 }, attackers = 2) {
  const price = Object.entries(targetModules).reduce((sum, [type, count]) => sum + ({ shield: 2, deceiver: 2 }[type] * count), 0);
  const c = M.createFairScenario({ id: "tasks", budgetPoints: 14, units: [
    { id: "objective", objective: true, placement: "fleet", modules: { hull: 1, sensor: sensors, laser: 1, shield: 1 }, doctrine: "coast" },
  ] }, { id: "targets", units: [{ id: "target", modules: { hull: 1, ...targetModules }, doctrine: "coast" }] },
  { attackBudgetPoints: attackers * price, duration: 12, seed: 29 });
  Object.assign(c, { mu: 0, centralRadius: 0, weaponsFreeAt: 12, ownShieldBlocksFire: true, minSNR: 0.001,
    scoutDuty: 1, targeterDuty: 1, hitThreshold: 0,
    reportLinkByTeam: { friendly: "local", enemy: "local" } });
  c.bodies.forEach((b, i) => {
    Object.assign(b, { x: 200 + 40 * i, y: 0, vx: 0, vy: 0,
      orders: G.defaultOrders({ modules: {}, heading: i ? Math.PI : 0 }) });
    b.orders.navigation.mode = "coast";
    b.orders.shield.enabled = false;
    b.orders.sensor.mode = "fixed";
    b.orders.sensor.width = TAU;
    b.orders.sensor.active = false;
    b.orders.sensor.groups = G.groupsFor(b, "sensor");
    for (const g of b.orders.sensor.groups) g.schedule = { period: 2, duty: 1, phase: 0 };
  });
  return c;
}
function reports(c) {
  return M.runScenario(c).observations.filter(o => o.receiverId === c.bodies[0].id && !o.transport);
}
function split(body, type) {
  const all = body.orders[type].groups[0];
  body.orders[type].groups = all.moduleIds.map((id, i) => ({ ...copy(all), id: `${type}-${i}`, name: `Group ${i}`, moduleIds: [id] }));
}

test("sensor power and angular information stack linearly without free split-group evidence", () => {
  const one = fixture(1), two = fixture(2), divided = copy(two);
  split(divided.bodies[0], "sensor");
  const a = reports(one), b = reports(two), d = reports(divided);
  assert.ok(a.length > 10);
  assert.equal(a.length, b.length);
  assert.equal(b.length, d.length);
  const pointVariance = q => q.bearingSigma ** 2 - (q.angularSpread ?? 0) ** 2;
  let stackGainDb = 0;
  for (let i = 0; i < a.length; i++) {
    stackGainDb += 10 * Math.log10(b[i].measuredSNR / a[i].measuredSNR);
    assert.ok(Math.abs(pointVariance(a[i]) / pointVariance(b[i]) - 2) < 1e-10,
      JSON.stringify([a[i].bearingSigma, a[i].angularSpread, b[i].bearingSigma, b[i].angularSpread]));
    for (const key of ["bearing", "bearingSigma", "measuredSNR", "sensorModules"]) assert.equal(d[i][key], b[i][key]);
  }
  assert.ok(Math.abs(stackGainDb / a.length - 10 * Math.log10(2)) < .6,
    `Two apertures should double power before 1 dB flux readout noise; average gain ${stackGainDb / a.length} dB.`);
});

test("active stacks conserve information and require an actual transmitted return", () => {
  const c = fixture(), divided = copy(c);
  c.bodies[0].orders.sensor.groups[0].active = true;
  divided.bodies[0].orders.sensor.groups[0].active = true;
  split(divided.bodies[0], "sensor");
  const a = reports(c).filter(o => o.channel === "targeter"), b = reports(divided).filter(o => o.channel === "targeter");
  assert.ok(a.length > 5);
  assert.equal(a.length, b.length);
  a.forEach((o, i) => {
    assert.ok(o.transmitAt >= 0 && o.transmitAt < o.shieldEvidence.observedAt);
    for (const key of ["bearing", "codedDelay", "positionSigma", "measuredSNR"]) assert.equal(o[key], b[i][key]);
  });
});

test("independent sensor missions have separate arcs, clocks and no dead-module capacity", () => {
  const c = fixture();
  c.bodies[2].x = 160;
  split(c.bodies[0], "sensor");
  const [a, b] = c.bodies[0].orders.sensor.groups;
  Object.assign(a, { heading: 0, width: 0.7 });
  Object.assign(b, { heading: Math.PI, width: 0.7, schedule: { period: 2, duty: 0.5, phase: 0 } });
  const observed = reports(c);
  assert.ok(observed.some(o => o.sensorGroupId === a.id));
  assert.ok(observed.some(o => o.sensorGroupId === b.id));
  for (const o of observed.filter(o => o.sensorGroupId === b.id)) {
    assert.ok(Math.abs(M.wrapAngle(o.bearing - Math.PI)) < 0.1);
    assert.ok(M.scheduleOn(b.schedule, o.exposureAt));
  }
  c.bodies[0].modules.find(m => m.id === b.moduleIds[0]).hp = 0;
  assert.ok(reports(c).every(o => o.sensorGroupId !== b.id));
});

test("a tactical sensor group with an expired pin resumes full-circle listening", () => {
  const c = fixture(1, { shield: 1 }, 1), [receiver, target] = c.bodies;
  target.x = 160;
  const [group] = receiver.orders.sensor.groups;
  Object.assign(group, { mode: "track", targetId: "beacon", width: .2, focusWidth: .2, pinExpiresAt: 4 });
  const result = M.runScenario(c, { pointingTarget: (_receiver, id) =>
    id === "beacon" ? { id, x: 240, y: 0 } : null });
  const scoutAt = at => result.frames.find(f => f.time >= at).windows.find(w => w.observerId === receiver.id && w.kind === "scout");
  assert.equal(scoutAt(0).width, .2);
  assert.equal(scoutAt(4).width, TAU);
  assert.ok(result.observations.some(o => o.receiverId === receiver.id && o.channel === "scout" &&
    o.exposureAt >= 4 && Math.abs(M.wrapAngle(o.bearing - Math.PI)) < .2));
});

test("jamming stacks per module and can run alongside concealment on one hull", () => {
  const one = fixture(1, { deceiver: 1 }, 1), two = fixture(1, { deceiver: 2 }, 1);
  for (const c of [one, two]) {
    const jammer = c.bodies[1];
    Object.assign(jammer.orders.deceiver, { effect: "jam", width: TAU });
    jammer.orders.deceiver.groups = G.groupsFor(jammer, "deceiver");
  }
  const a = reports(one), b = reports(two), divided = copy(two);
  split(divided.bodies[1], "deceiver");
  const d = reports(divided);
  assert.ok(a.length);
  a.forEach((o, i) => assert.ok(Math.abs((b[i].measuredNoise - 1) / (o.measuredNoise - 1) - 2) < 1e-10));
  b.forEach((o, i) => assert.equal(o.measuredNoise, d[i].measuredNoise));
  divided.bodies[1].orders.deceiver.groups[1].effect = "conceal";
  const mixed = reports(divided);
  mixed.forEach((o, i) => {
    assert.equal(o.measuredNoise, a[i].measuredNoise);
    assert.ok(Math.abs(o.measuredSNR / a[i].measuredSNR - divided.concealFactor) < 1e-10);
  });
});

test("module assignment and synchronization validation reject ghosts, duplication and foreign targets", () => {
  const c = fixture(), body = c.bodies[0], g = body.orders.sensor.groups[0];
  const original = copy(g.moduleIds);
  for (const ids of [[original[0]], [...original, original[0]], ["not-installed"], [body.modules.find(m => m.type === "laser").id]]) {
    g.moduleIds = ids;
    assert.throws(() => M.runScenario(c), /task group|installed module/i);
  }
  g.moduleIds = original;
  Object.assign(body.orders.shield, { strategy: "sync-open", syncSystem: "sensor", syncGroupId: "missing" });
  assert.throws(() => M.runScenario(c), /synchronization/);
  const bad = fixture(1, { deceiver: 1 }, 1);
  bad.bodies[1].orders.deceiver.groups = G.groupsFor(bad.bodies[1], "deceiver");
  bad.bodies[1].orders.deceiver.groups[0].signalTargetId = bad.bodies[0].id;
  assert.throws(() => M.runScenario(bad), /allied vessel/);
});

test("laser-linked sync-open shields lower only for actual pulses; sync-closed and cycle keep their schedules", () => {
  const c = fixture(), body = c.bodies[0];
  c.weaponsFreeAt = 4;
  body.orders.sensor.groups[0].active = true;
  Object.assign(body.orders.shield, { enabled: true, width: TAU, strategy: "sync-open", syncSystem: "laser" });
  body.orders.laser.schedule = { period: 2, duty: 0.5, phase: 0 };
  // An enabled laser that is scheduled but not emitting leaves the shield raised.
  assert.equal(M.shieldRaisedAt(body, 0.5), true);
  assert.equal(M.shieldRaisedAt(body, 1.5), true);
  assert.equal(M.shieldRaisedAt(body, 0.5, "own-fire"), false, "the linked shield opens for every own pulse");
  const laser = body.modules.find(m => m.type === "laser");
  Object.assign(laser, { pulseAt: 0.4, pulseEnd: 0.4 + c.pulseDuration });
  assert.equal(M.shieldRaisedAt(body, 0.4), false);
  assert.equal(M.shieldRaisedAt(body, 0.4 + c.pulseDuration / 2), false);
  assert.equal(M.shieldRaisedAt(body, 0.4 + c.pulseDuration), true);
  assert.equal(M.shieldRaisedAt(body, 0.4, "signature"), true, "glow follows the armed shield");
  body.orders.laser.enabled = false;
  assert.equal(M.shieldRaisedAt(body, 0.4), true, "a disabled linked laser keeps the shield raised");
  assert.equal(M.shieldRaisedAt(body, 0.4, "own-fire"), true);
  body.orders.laser.enabled = true;
  delete laser.pulseAt; delete laser.pulseEnd;
  const shots = M.runScenario(c).events.filter(e => e.type === "fire" && e.actorId === body.id);
  assert.ok(shots.length);
  shots.forEach(e => assert.ok(M.scheduleOn(body.orders.laser.schedule, e.time, c.pulseDuration)));
  body.orders.shield.strategy = "sync-closed";
  assert.equal(M.shieldRaisedAt(body, 0.5), true);
  assert.equal(M.shieldRaisedAt(body, 1.5), false);
  body.orders.shield.strategy = "cycle";
  body.orders.shield.schedule = { period: 4, duty: 0.25, phase: 1 };
  assert.equal(M.shieldRaisedAt(body, 0.5), false);
  assert.equal(M.shieldRaisedAt(body, 1.5), true);
});

function linkedShieldDuel(defenderFires) {
  const c = M.createFairScenario({ id: "linked", budgetPoints: 14, units: [
    { id: "objective", objective: true, placement: "fleet", modules: { hull: 1, sensor: 2, laser: 1, shield: 1 }, doctrine: "coast" },
  ] }, { id: "raiders", units: [{ id: "raider", modules: { hull: 1, sensor: 1, laser: 1 }, doctrine: "coast" }] },
  // Test pulse-linked opening before sustained fire depletes the all-round bank.
  { attackBudgetPoints: 10, duration: 12, seed: 29 });
  Object.assign(c, { mu: 0, centralRadius: 0, weaponsFreeAt: 1, minSNR: 0.001, scoutDuty: 1, targeterDuty: 1,
    hitThreshold: 0, reportLinkByTeam: { friendly: "local", enemy: "local" } });
  c.bodies.forEach((b, i) => {
    Object.assign(b, { x: 200 + 40 * i, y: 0, vx: 0, vy: 0, orders: G.defaultOrders({ modules: {}, heading: i ? Math.PI : 0 }) });
    b.orders.navigation.mode = "coast";
    Object.assign(b.orders.sensor, { mode: "fixed", width: TAU, active: true, groups: G.groupsFor(b, "sensor") });
    for (const g of b.orders.sensor.groups) Object.assign(g, { active: true, schedule: { period: 2, duty: 1, phase: 0 } });
    b.orders.shield.enabled = false;
  });
  const defender = c.bodies[0];
  Object.assign(defender.orders.shield, { enabled: true, width: TAU, strategy: "sync-open", syncSystem: "laser" });
  defender.orders.laser.enabled = true;
  // Without any delivered track, fire control withholds every shot even though the laser stays enabled.
  if (!defenderFires) for (const g of defender.orders.sensor.groups) Object.assign(g, { mode: "off", active: false });
  if (!defenderFires) defender.orders.sensor.mode = "off";
  const { events } = M.runScenario(c);
  const pulses = events.filter(e => e.type === "fire" && e.actorId === defender.id).map(e => e.time);
  const hits = events.filter(e => e.type === "hit" && e.bodyId === defender.id);
  const deflected = new Set(events.filter(e => e.type === "shield" && e.bodyId === defender.id && e.energy > 0).map(e => e.pulseId));
  return { c, pulses, hits, deflected };
}

test("an enabled laser whose fire is withheld leaves its linked sync-open shield raised and absorbing", () => {
  const { pulses, hits, deflected } = linkedShieldDuel(false);
  assert.equal(pulses.length, 0);
  assert.ok(hits.length >= 10);
  assert.ok(hits.every(h => deflected.has(h.pulseId)), "every incoming hit is deflected while the laser emits nothing");
});

test("an emitting laser lowers its linked shield only inside its actual pulses", () => {
  const { c, pulses, hits, deflected } = linkedShieldDuel(true);
  assert.ok(pulses.length >= 10 && hits.length >= 10);
  const inPulse = time => pulses.some(p => time >= p - 1e-9 && time < p + c.pulseDuration - 1e-9);
  for (const h of hits) assert.equal(deflected.has(h.pulseId), !inPulse(h.time), `hit at ${h.time}`);
  assert.ok(hits.some(h => deflected.has(h.pulseId)), "hits between pulses are absorbed");
});

test("the linked shield's lowered fraction equals the actual pulse duty", () => {
  const c = fixture(), body = c.bodies[0], laser = body.modules.find(m => m.type === "laser");
  Object.assign(body.orders.shield, { enabled: true, width: TAU, strategy: "sync-open", syncSystem: "laser" });
  body.orders.laser.enabled = true;
  const samples = 4000, span = 40 * c.laserCadence;
  let lowered = 0;
  for (let i = 0; i < samples; i++) {
    const t = (i + 0.5) * span / samples, pulseAt = Math.floor(t / c.laserCadence) * c.laserCadence;
    Object.assign(laser, { pulseAt, pulseEnd: pulseAt + c.pulseDuration });
    if (!M.shieldRaisedAt(body, t)) lowered++;
  }
  assert.ok(Math.abs(lowered / samples - c.pulseDuration / c.laserCadence) < 0.002, `${lowered / samples}`);
});

test("receiver-local enemy classification survives the target passing closest approach", () => {
  const c = M.createFairScenario({ id: "linked", budgetPoints: 14, units: [
    { id: "objective", objective: true, placement: "fleet", modules: { hull: 1, sensor: 2, laser: 1, shield: 1 }, doctrine: "coast" },
  ] }, { id: "raiders", units: [{ id: "raider", modules: { hull: 1, sensor: 1, laser: 1 }, doctrine: "coast" }] },
  { attackBudgetPoints: 10, duration: 30, seed: 29 });
  // System play (non-fairMode) classifies by closing rate; the raider passes closest approach at t=15.
  Object.assign(c, { fairMode: false, mu: 0, centralRadius: 0, weaponsFreeAt: 30, minSNR: 0.001, scoutDuty: 1, targeterDuty: 1,
    reportLinkByTeam: { friendly: "local", enemy: "local" } });
  c.bodies.forEach((b, i) => {
    Object.assign(b, { x: i ? 150 : 300, y: i ? 20 : 0, vx: i ? 10 : 0, vy: 0, orders: G.defaultOrders({ modules: {}, heading: 0 }) });
    b.orders.navigation.mode = "coast";
    Object.assign(b.orders.sensor, { mode: "fixed", width: TAU, active: true, groups: G.groupsFor(b, "sensor") });
    for (const g of b.orders.sensor.groups) Object.assign(g, { active: true, schedule: { period: 2, duty: 1, phase: 0 } });
    b.orders.shield.enabled = false;
  });
  const { frames } = M.runScenario(c), objective = c.bodies[0].id;
  const tracks = at => frames.find(f => f.time >= at).contacts.filter(k => k.observerId === objective && k.kind === "track");
  assert.ok(tracks(12).length && tracks(12).every(k => k.observations >= 2));
  assert.ok(tracks(28).length && tracks(28).every(k => k.observations >= 2), "opening range retains usable ranging evidence");
});

test("shield observations are retarded, and fire preference uses observed facing rather than live remote state", () => {
  function run(preference, heading = Math.PI) {
    const c = fixture(), [gun, target] = c.bodies;
    c.bodies[2].y = 20;
    c.weaponsFreeAt = 6.5;
    gun.orders.sensor.groups[0].active = true;
    gun.orders.laser.priority = "nearest";
    gun.orders.laser.shieldPriority = preference;
    Object.assign(target.orders.shield, { enabled: true, heading, width: 1, strategy: "cycle",
      schedule: { period: 4, duty: 0.5, phase: 0 } });
    return { c, result: M.runScenario(c) };
  }
  const ignored = run("ignore"), avoided = run("avoid"), preferred = run("prefer"), away = run("avoid", 0);
  const first = r => r.result.events.find(e => e.type === "fire");
  assert.ok(first(ignored) && first(avoided) && first(preferred));
  assert.equal(first(ignored).observedShieldFacing, true);
  assert.equal(first(preferred).observedShieldFacing, true);
  assert.equal(first(avoided).observedShieldFacing, false);
  assert.equal(M.shieldRaisedAt(ignored.c.bodies[1], first(ignored).time), false, "remote shield already lowered");
  assert.equal(first(away).observedShieldFacing, false);
  assert.ok(Math.abs(first(away).predictedX - first(ignored).predictedX) < 5, "away-facing shield does not demote the nearer target");
  for (const o of ignored.result.observations) {
    // Received-beam incidence bearings image no shield facing.
    if (o.channel === "incident-beam") { assert.equal(o.shieldEvidence, undefined); continue; }
    assert.ok(o.shieldEvidence.observedAt < o.receivedAt);
    assert.ok(o.shieldEvidence.receivedAt <= o.deliveredAt);
  }
});

test("playable plans retain exact module identities and shield evidence across reconnaissance", async () => {
  const plan = G.createPlan("crossing-watch", "defender");
  for (const ship of plan.ships) for (const type of ["sensor", "deceiver"])
    if (ship.modules[type]) ship.orders[type].groups = G.groupsFor(ship, type);
  assert.equal(G.validatePlan(plan).valid, true);
  const { frame } = await G.begin(plan);
  for (const ship of frame.own) {
    assert.ok(ship.inventory.every(m => m.id.startsWith(`${ship.id}:`)));
    for (const type of ["sensor", "deceiver"]) for (const group of ship.orders[type].groups || [])
      assert.ok(group.moduleIds.every(id => ship.inventory.some(m => m.id === id)));
  }
  assert.ok(frame.contacts.some(q => q.shieldEvidence));
});
