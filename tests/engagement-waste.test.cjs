"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js"), S = require("../system-model.js");
const track = (id, extra = {}) => ({ id, kind: "track", ownerId: "r", observerId: "r", layer: 0,
  x: 5000, y: 0, vx: -20, vy: 0, epoch: 0, deliveredAt: 0, observations: 3,
  positionSigma: .1, velocitySigma: .1, ...extra });

test("indexed addresses retain merge lineage, receiver isolation, retirement and ambiguous-invalid claims", () => {
  const receiver = { id: "r", layer: 0 }, old = track("old", { aliases: ['fleet:["origin","source"]'] });
  const contacts = [old];
  assert.equal(C.resolveDeliveredContact(receiver, 'fleet:["origin","source"]', contacts, 0), old);
  const survivor = track("new", { origin: { observerId: "r", trackId: "new" }, observationId: 2,
    aliases: old.aliases, mergedFrom: ["old"], measurementEpoch: 1, epoch: 1, deliveredAt: 1 });
  old.mergedInto = "new"; contacts.push(survivor); C.invalidateDeliveredContacts(contacts);
  assert.equal(C.resolveDeliveredContact(receiver, "old", contacts, 1), survivor);
  assert.equal(C.resolveDeliveredContact(receiver, 'fleet:["r","old"]', contacts, 1), survivor);
  assert.equal(C.resolveDeliveredContact({ id: "foreign", layer: 0 }, "old", contacts, 1), undefined);
  const rival = track("rival", { aliases: ["old"], epoch: 1, deliveredAt: 2 });
  contacts.push(rival); C.invalidateDeliveredContacts(contacts);
  assert.equal(C.resolveDeliveredContact(receiver, "old", contacts, 1), survivor);
  assert.equal(C.resolveDeliveredContact(receiver, "old", contacts, 2), undefined);
  contacts.splice(contacts.indexOf(survivor), 1); C.invalidateDeliveredContacts(contacts);
  assert.equal(C.resolveDeliveredContact(receiver, 'fleet:["origin","source"]', contacts, 2), undefined);
  assert.equal(C.resolveDeliveredContact(receiver, "old", contacts, 2), rival);
});

test("fresh ranged index expires at the exact eight-second endpoint and rebuilds on a changed picture", () => {
  const q = track("q"), bearing = track("b", { kind: "bearing" }), contacts = [q, bearing];
  assert.deepEqual([...C.rangedFreshTracks(contacts, 8)], [q]);
  assert.equal(C.rangedFreshTracks(contacts, 8.000001).size, 0);
  Object.assign(bearing, { kind: "track", measurementEpoch: 8 });
  C.invalidateDeliveredContacts(contacts);
  assert.deepEqual([...C.rangedFreshTracks(contacts, 8.000001)], [bearing]);
});

test("earliest reach never sleeps through an admissible closing CV intercept, including above-cap estimates", () => {
  const rules = { ...C.DEFAULTS, mu: 0, c: 1000, maxSpeed: 600, trackerMode: "cv" },
    observer = { id: "r", x: 0, y: 0, vx: 600, vy: 0 };
  for (const velocity of [-800, -600, -20, 0, 600]) for (const sigma of [.1, 100, 5000]) {
    const q = track("q", { vx: velocity, positionSigma: sigma });
    const wake = C.earliestLaserReach(q, observer, 0, rules);
    for (let at = 0; at < wake; at += .01) {
      const moving = { ...observer, x: observer.vx * at };
      const intercept = C.predictIntercept(q, moving, at, rules.c);
      assert.ok(!intercept || intercept.range > 2000, `velocity=${velocity}, sigma=${sigma}, at=${at}, wake=${wake}`);
    }
  }
  const remote = track("q"), wake = C.earliestLaserReach(remote, observer, 0, rules);
  assert.ok(wake > 0);
  assert.equal(C.earliestLaserReach({ ...remote, x: 100 }, observer, .05, rules), .05,
    "a delivered position update immediately replaces the old reach wake");
  assert.equal(C.earliestLaserReach(remote, observer, 0, { ...rules, mu: 100, trackerMode: "gravity" }), 0);
  assert.equal(C.earliestLaserReach(remote, observer, 0, rules, 2000, NaN), 0,
    "an opaque integrator without a displacement bound cannot sleep");
  for (const offset of [0, 1e12, -1e12]) {
    const exact = track("exact", { x: offset + 5060.3, vx: -600, positionSigma: 0, velocitySigma: 0 });
    let clipped = { ...observer, x: offset, mass: 1, layer: 0 };
    const bound = rules.maxSpeed + rules.dt * C.LIMITS.maxThrust,
      clippedWake = C.earliestLaserReach(exact, clipped, 0, rules, 2000, bound);
    for (let at = 0; at < clippedWake; at += rules.dt) {
      const intercept = C.predictIntercept(exact, clipped, at, rules.c);
      assert.ok(!intercept || intercept.range > 2000, `clipped RK4 offset=${offset}, at=${at}, wake=${clippedWake}`);
      clipped = { ...clipped, ...S.integrate([], clipped, at, rules.dt, { x: C.LIMITS.maxThrust, y: 0 }, 1, rules.maxSpeed) };
    }
  }
});

test("off-beam hypotheses do not run the covariance gate before an occluded result; clear metadata stays exact", () => {
  const rules = { ...C.DEFAULTS, mu: 0, c: 1000, centralRadius: 0, assumedTargetRadius: 1 },
    observer = { id: "r", layer: 0, x: 0, y: 0 },
    target = track("target", { x: 500, vx: 0 }), distant = track("duplicate", { x: 500, y: 100, vx: 0 }),
    aim = { x: 500, y: 0, delay: .5, heading: 0 };
  let gates = 0;
  const indistinguishable = () => { gates++; return true; };
  const knowledge = { contacts: [target, distant], indistinguishable,
    obstacles: () => [{ id: "body", radius: 5, layer: 0, from: { x: 200, y: 0 }, to: { x: 200, y: 0 } }] };
  assert.equal(C.laserSolutionOcclusion(observer, target, aim, 0, rules, knowledge).reason, "target-occluded");
  assert.equal(gates, 0);
  assert.deepEqual(C.laserSolutionOcclusion(observer, target, aim, 0, rules,
    { contacts: knowledge.contacts, indistinguishable }).indistinguishableContactIds, ["duplicate"]);
  assert.equal(gates, 1);
  const other = { ...distant, y: 300 };
  assert.deepEqual(C.laserSolutionOcclusion(observer, target, aim, 0, rules,
    { contacts: [target, distant, other], indistinguishable: (_, q) => q === distant }).indistinguishableContactIds,
    ["duplicate"], "reordering cannot turn an unrelated same-ID hypothesis into a duplicate");
});

function sensingScene(operation, jam = false) {
  const w = S.create(1573, 73, { rulesVersion: 20 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const receiver = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "sensor")),
    extractor = w.ships.find(s => s.side === "b" && s.inventory.some(m => m.type === "capture"));
  w.ships = [receiver, extractor];
  for (const ship of w.ships) Object.assign(ship, { layer: 0, x: 10000 + (ship === receiver ? 0 : 10),
    y: 0, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
  w.bodies = [{ id: "root", kind: "planet", radius: 1, mu: 0 },
    { id: "site", kind: "moon", parentId: "root", radius: 1, mu: 0, orbitRadius: 10020, phase: 0, period: 1e30, direction: 1 }];
  if (operation) extractor.inventory.find(m => m.type === "capture").captureState = { extraction: { active: true, bodyId: "site" } };
  if (jam) {
    extractor.inventory.push({ id: "noise-source", type: "deceiver", hp: 35, maxHp: 35, mass: 1 });
    extractor.systems.deceiver = { mode: "fixed", heading: 0, width: Math.PI * 2, effect: "jam", signalTargetId: "self" };
  }
  w.relics = [{ id: "relic", kind: "body", bodyId: "site" }];
  w.history = {}; w.moduleHistory = {};
  for (const time of [0, 10]) { w.time = time; S.remember(w); }
  w.time = 8; w.mode = "tactical"; w.pendingReports = []; w.nextSurvey = {};
  const sensor = receiver.inventory.find(m => m.type === "sensor");
  const task = { id: sensor.id, moduleIds: [sensor.id], count: 1, width: Math.PI * 2, heading: 0, active: true,
    schedule: { period: 2, duty: 1, phase: 0 } };
  return { w, receiver, task };
}
test("tactical source gating preserves beacon and pooled operation bearings, without a second contact tracker", () => {
  for (const operation of [false, true]) for (const jam of [false, true]) {
    const f = sensingScene(operation, jam), before = JSON.stringify(f.w.moduleHistory);
    const run = reference => {
      f.w.pendingReports = []; f.w.nextSurvey = {};
      const result = S.senseReceiver(f.w, f.receiver, null, [f.task], null, 8, null,
        { surveyOnly: true, ...(reference ? { sourceView: { moduleHistories: f.w.moduleHistory } } : {}) });
      return { result, reports: JSON.parse(JSON.stringify(f.w.pendingReports)), nextSurvey: { ...f.w.nextSurvey } };
    };
    const expected = run(true), actual = run(false);
    assert.deepEqual(actual, expected);
    assert.ok(actual.reports.some(r => r.type === "beacon"));
    assert.equal(actual.reports.some(r => r.type === "contact"), false);
    assert.equal(actual.reports.some(r => r.type === "operation"), operation);
    assert.equal(JSON.stringify(f.w.moduleHistory), before);
  }
});

test("guidance reads borrowed physical hardware without mutating health, missions or resource state", () => {
  const w = S.create(1573, 73, { rulesVersion: 20 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const source = w.ships.find(s => s.side === "a"), before = JSON.stringify(source.inventory);
  const freeze = value => {
    if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
    return value;
  };
  freeze(source.inventory);
  for (const flight of [{ mode: "coast" }, { mode: "burn", heading: 0, power: 1, duration: 5 },
    { mode: "escape", heading: 0, duration: 5 }, { mode: "orbit", bodyId: w.bodies[1].id, radius: 1000, direction: 1 }]) {
    const ship = { ...source, layer: 0, flight: { ...flight, startedAt: 0 } };
    const force = S.navigation(ship, ship.flight, w.bodies, 1);
    assert.ok(Number.isFinite(force.x) && Number.isFinite(force.y));
  }
  assert.equal(JSON.stringify(source.inventory), before);
});

test("tick ephemeris shares exact recursive public poses across hulls and keeps RK4 output unchanged", () => {
  const w = S.create(1573, 73), poseAt = S.publicEphemeris(w.bodies), at = 12.05;
  for (const b of w.bodies) {
    assert.deepEqual(poseAt(w.bodies, b.id, at), S.bodyPose(w.bodies, b.id, at));
    assert.equal(poseAt(w.bodies, b.id, at), poseAt(w.bodies, b.id, at));
  }
  const state = { layer: 0, x: 15000, y: 80000, vx: 10, vy: 20 };
  assert.deepEqual(S.integrate(w.bodies, state, at, .05, { x: 1, y: 2 }, 10, 600, poseAt),
    S.integrate(w.bodies, state, at, .05, { x: 1, y: 2 }, 10, 600));
});
