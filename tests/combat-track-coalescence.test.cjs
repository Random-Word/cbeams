"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js");
const recorded = require("./fixtures/coalesced-hypotheses.json");
const diagonal = (position = 1, velocity = .1) => Array.from({ length: 4 }, (_, i) =>
  Array.from({ length: 4 }, (_, j) => i === j ? (i < 2 ? position : velocity) : 0));
function fix(scan, epoch, x = 500, suffix = "") {
  return { observationId: `observation-${scan}${suffix}`, sourceId: "receiver", scanId: `scan-${scan}`,
    epoch, receivedAt: epoch, deliveredAt: epoch, receiverId: "receiver", receiverX: 100, receiverY: 100,
    kind: "track", channel: "targeter", layer: 0, x, y: 100, bearing: 0, bearingSigma: .001,
    positionSigma: .3, positionCovariance: [[.09, 0], [0, .09]] };
}
function hypothesis(id, epoch = 0, x = 500) {
  return { id, kind: "track", layer: 0, x, y: 100, vx: 0, vy: 0, epoch,
    createdAt: id === "old" ? -2 : -1, deliveredAt: epoch, receivedAt: epoch,
    observations: 3, positionSigma: 1, velocitySigma: .3,
    covariance: diagonal(), _evidence: [] };
}
test("unqualified coalescence tracks require no covariance projection", () => {
  const contacts = [hypothesis("a"), hypothesis("b")];
  contacts.forEach((q, i) => {
    q._evidence = [fix(i, 0)];
    Object.defineProperty(q, "covariance", { get() { throw Error("UNQUALIFIED_COVARIANCE"); } });
  });
  assert.deepEqual(C.coalesceTracks(contacts, 1), { pairs: [], merges: [] });
});

test("recorded alternating a-1 hypotheses no longer occlude their own finite-light solution", () => {
  const { observer, time, contacts } = recorded, target = contacts[0];
  const rules = { ...C.DEFAULTS, c: 299792.458, mu: 0, centralRadius: 0 };
  const aim = C.predictOrbitalIntercept(target, observer, time, rules.c, 0, .2, "gravity");
  assert.ok(C.trackDistance2(...contacts, time) < 1);
  const result = C.laserSolutionOcclusion(observer, target, aim, time, rules, { contacts });
  assert.equal(result.status, "clear");
  assert.deepEqual(result.indistinguishableContactIds, ["contact-a-1-4"]);
  const differentVelocity = { ...contacts[1], vx: contacts[1].vx + 10 };
  assert.equal(C.laserSolutionOcclusion(observer, target, aim, time, rules,
    { contacts: [target, differentVelocity] }).reason, "target-occluded");
  const nearer = { ...contacts[1], id: "distinct-nearer", x: (observer.x + target.x) / 2,
    y: (observer.y + target.y) / 2 };
  assert.equal(C.laserSolutionOcclusion(observer, target, aim, time, rules,
    { contacts: [target, nearer] }).blocker.id, nearer.id);
});
test("the recorded earlier distinct interposer still blocks the original target ray", () => {
  const { observer, time, contacts } = require("./fixtures/distinct-interposer.json");
  const target = contacts[0], rules = { ...C.DEFAULTS, c: 299792.458, mu: 0, centralRadius: 0 };
  const aim = C.predictOrbitalIntercept(target, observer, time, rules.c, 0, .2, "gravity");
  assert.ok(C.trackDistance2(...contacts, time) > 1000);
  const out = C.laserSolutionOcclusion(observer, target, aim, time, rules, { contacts });
  assert.equal(out.reason, "target-occluded");
  assert.equal(out.blocker.id, "contact-a-1-4");
});
test("alternating measurements merge persistent coalesced hypotheses with stable lineage and retained evidence", () => {
  const run = reverse => {
    const a = hypothesis("old"), b = hypothesis("new", 0, 500.1), contacts = reverse ? [b, a] : [a, b];
    let pairs = [], merges = [];
    for (let scan = 1; scan <= 14 && !merges.length; scan++) {
      const q = scan % 2 ? a : b, m = fix(scan, scan * .5, 500 + (scan % 2 ? .03 : -.03));
      Object.assign(q, C.updateTrack(C.propagateTrack(q, m.epoch, 0, .02, "cv"), m),
        { deliveredAt: m.epoch, observationId: m.observationId });
      q._evidence.push(m);
      ({ pairs, merges } = C.coalesceTracks(contacts, m.epoch, pairs,
        (contact, at) => C.propagateTrack(contact, at, 0, .02, "cv")));
    }
    assert.equal(merges.length, 1);
    assert.equal(b.mergedInto, a.id);
    assert.ok(b._evidence.length >= 3, "retired hypothesis retains its measurements");
    assert.ok(b.retiredAt > 0);
    assert.deepEqual(a.mergedFrom, ["new"]);
    assert.equal(Object.hasOwn(a, "hostileConfidence"), false);
    assert.equal(C.contactMatchesId(a, "new"), true);
    assert.equal(C.contactMatchesId(b, "new"), false);
    assert.equal(merges[0].confirmations, 3);
    const aim = C.laserEvidenceSolution({ ...a, ownerId: "receiver" },
      { id: "receiver", layer: 0, x: 100, y: 100, vx: 0, vy: 0 }, b.retiredAt,
      { ...C.DEFAULTS, mu: 0, c: 1000, assumedAcceleration: .02, trackerMode: "cv" },
      { mode: "track", targetId: "new", firePolicy: "eliminate" });
    assert.notEqual(aim.reason, "explicit-target-required");
    assert.deepEqual(aim.targetResolution, { requestedId: "new", contactId: "old", reason: "merged-contact" });
    return { a, b, pairs, merges };
  };
  assert.deepEqual(run(false), run(true));
});
test("co-resolved close sources never merge or exempt one another from occlusion", () => {
  const a = hypothesis("old"), b = hypothesis("new", 0, 499.8);
  let pairs = [];
  for (let scan = 1; scan <= 10; scan++) {
    a._evidence.push(fix(scan, scan * .5));
    b._evidence.push(fix(scan, scan * .5, 499.8, "-distinct"));
    a.deliveredAt = b.deliveredAt = a.epoch = b.epoch = scan * .5;
    const result = C.coalesceTracks([a, b], scan * .5, pairs); pairs = result.pairs;
    assert.deepEqual(result.merges, []);
  }
  assert.ok(C.trackDistance2(a, b) < 4, "closeness alone would wrongly combine these sources");
  const observer = { id: "receiver", layer: 0, x: 100, y: 100, vx: 0, vy: 0 };
  const rules = { ...C.DEFAULTS, mu: 0, c: 1000, centralRadius: 0 };
  const preview = q => ({ ...q, _evidence: undefined });
  for (const contacts of [[a, b], [preview(a), preview(b)]]) {
    const out = C.laserSolutionOcclusion(observer, contacts[0],
      { heading: 0, delay: .4 }, 5, rules, { contacts });
    assert.equal(out.reason, "target-occluded");
    assert.equal(out.blocker.id, b.id);
  }
});
test("coalescence owns separation lists even when an empty read view was frozen", () => {
  const a = hypothesis("old", 1), b = hypothesis("new", 1);
  const publication = Object.freeze([]);
  a.resolvedWith = b.resolvedWith = publication;
  a._evidence = [fix(1, 1)];
  b._evidence = [fix(1, 1, 499.8, "-distinct")];
  C.coalesceTracks([a, b], 1);
  assert.deepEqual(a.resolvedWith, [b.id]);
  assert.deepEqual(b.resolvedWith, [a.id]);
  assert.deepEqual(publication, []);
});
test("spatial coalescence matches exhaustive gates across covariance, motion and co-resolved scans", () => {
  let state = 1574;
  const random = () => ((state = Math.imul(state, 1664525) + 1013904223 >>> 0) + .5) / 4294967296;
  for (let trial = 0; trial < 120; trial++) {
    const contacts = Array.from({ length: 12 }, (_, i) => {
      const q = hypothesis(`q-${i}`, 3, i < 3 ? 500 + random() : random() * 10000);
      q.y = i < 3 ? 100 : random() * 10000; q.vx = random() * .2; q.vy = random() * .2;
      q.createdAt = i; q.covariance = diagonal(i === 3 ? 1e8 : .1 + random(), .02);
      q._evidence = [1, 2, 3].map(scan => ({ ...fix(10 * i + scan, 1 + scan * .5, q.x), y: q.y }));
      if (trial % 3 === 0) q._evidence[0] = { ...q._evidence[0], scanId: "shared-scan", observationId: `distinct-${i}` };
      return q;
    });
    const indexed = structuredClone(contacts), exhaustive = structuredClone(contacts);
    let a = [], b = [];
    for (const time of [3, 3.25, 3.5]) {
      const fast = C.coalesceTracks(indexed, time, a);
      const slow = C.coalesceTracks(exhaustive, time, b, q => q);
      assert.deepEqual(fast, slow, `trial ${trial}, time ${time}`);
      assert.deepEqual(indexed, exhaustive);
      a = fast.pairs; b = slow.pairs;
    }
  }
});
test("repeated polls and retained stale hypotheses cannot advance merge persistence", () => {
  const a = hypothesis("old", 3), b = hypothesis("new", 3);
  a._evidence = [fix(1, .5), fix(3, 1.5), fix(5, 2.5)];
  b._evidence = [fix(2, 1), fix(4, 2), fix(6, 3)];
  const stale = Array.from({ length: 2000 }, (_, i) => ({
    ...hypothesis(`stale-${i}`, -100), get covariance() { throw new Error("Historical state was compared"); },
  }));
  let pairs = [];
  for (let i = 0; i < 10; i++) {
    const out = C.coalesceTracks([a, b, ...stale], 3, pairs); pairs = out.pairs;
    assert.deepEqual(out.merges, []);
    assert.equal(pairs[0].count, 1);
  }
  assert.deepEqual(C.coalesceTracks([a, b, ...stale], 14, pairs), { pairs: [], merges: [] });
});
test("shared-picture dedup preserves distinct member confirmations and post-merge separation metadata", () => {
  const scene = () => {
    const a = hypothesis("old", 3), b = hypothesis("new", 3), other = hypothesis("other", 3);
    a._evidence = [fix(1, .5), fix(3, 1.5), fix(5, 2.5)];
    b._evidence = [fix(2, 1), fix(4, 2), fix(6, 3)];
    other._evidence = [fix(6, 3, 500, "-distinct")];
    return [a, b, other];
  };
  const histories = [[], [{ ids: ["old", "new"], scan: "scan-5", epoch: 2.5, count: 2 }], [], []];
  const reference = scene(), actual = scene(), pictures = new Map();
  for (const history of histories) {
    assert.deepEqual(C.coalesceTrackPicture(pictures, actual, 3, history),
      C.coalesceTracks(reference, 3, history));
    assert.deepEqual(actual, reference);
  }
  assert.equal(actual[1].mergedInto, "old");
  assert.ok(actual[0].resolvedWith.includes("other"));
  const stable = scene(), cache = new Map();
  let forecasts = 0;
  const predict = q => { forecasts++; return q; };
  C.coalesceTrackPicture(cache, stable, 3, [], predict);
  const once = forecasts;
  C.coalesceTrackPicture(cache, stable, 3, [], predict);
  assert.equal(forecasts, once, "an unchanged picture and identical history do not repeat forecasts");
});
test("shared-picture reuse forwards the spatial reach callback before exact prediction", () => {
  const a = hypothesis("old", 3), b = hypothesis("new", 3, 5000);
  a._evidence = [fix(1, .5), fix(3, 1.5), fix(5, 2.5)];
  b._evidence = [fix(2, 1), fix(4, 2), fix(6, 3, 5000)];
  const contacts = [a, b], pictures = new Map();
  let bounds = 0;
  const reach = q => { bounds++; return { x: q.x, y: q.y, sigma: 1 }; };
  const predict = () => { throw Error("DISJOINT_EXACT_PREDICTION"); };
  assert.deepEqual(C.coalesceTrackPicture(pictures, contacts, 3, [], predict, true, reach),
    { pairs: [], merges: [] });
  assert.equal(bounds, 2);
  C.coalesceTrackPicture(pictures, contacts, 3, [], predict, true, reach);
  assert.equal(bounds, 2, "the cached no-merge picture retains prior-history reuse");
});
test("close sources with statistically distinct velocities stay separate without a co-resolved scan", () => {
  const a = hypothesis("old", 3), b = hypothesis("new", 3, 500.1);
  b.vx = 2; a.covariance = b.covariance = diagonal(1, .001);
  a._evidence = [fix(1, .5), fix(3, 1.5), fix(5, 2.5)];
  b._evidence = [fix(2, 1), fix(4, 2), fix(6, 3)];
  let pairs = [];
  for (let scan = 7; scan <= 12; scan++) {
    const time = scan * .5, q = scan % 2 ? a : b;
    q._evidence.push(fix(scan, time)); q.deliveredAt = time;
    const result = C.coalesceTracks([a, b], time, pairs); pairs = result.pairs;
    assert.deepEqual(result.merges, []);
  }
  assert.ok(!a.mergedFrom && !b.mergedInto);
});
test("a same-scan separation veto survives a transitive merge within the same delivery cohort", () => {
  const a = hypothesis("old", 3.5), b = hypothesis("new", 3.5), c = hypothesis("third", 3.5, 499.8);
  c.createdAt = 0;
  a._evidence = [fix(1, .5), fix(3, 1.5), fix(5, 2.5), fix(7, 3.5)];
  b._evidence = [fix(2, 1), fix(4, 2), fix(6, 3)];
  c._evidence = [fix(2, 1, 499.8, "-distinct"), fix(4, 2, 499.8, "-distinct"), fix(6, 3, 499.8, "-distinct")];
  const previous = [b, c].map(q => ({ ids: [a.id, q.id], scan: "scan-6", epoch: 3, count: 2 }));
  const result = C.coalesceTracks([a, b, c], 3.5, previous);
  assert.equal(result.merges.length, 1); assert.equal(b.mergedInto, "old");
  assert.equal(c.mergedInto, undefined);
  assert.deepEqual(a.resolvedWith, ["third"]);
});

test("tracker retires duplicates, retains evidence through cold restore and fires at a merged explicit ID", async () => {
  const G = require("../game-model.js"), S = require("../system-model.js"), Codec = require("../combat-checkpoint.js");
  const fleet = id => ({ id, name: id, budgetPoints: 75, reportLink: "local",
    units: [{ id, modules: { sensor: 1, laser: 1 }, doctrine: "coast",
      offset: { x: 0, y: 0 }, approachAngle: 0, objective: true }] });
  const cfg = C.createFairScenario(fleet("a"), fleet("b"),
    { duration: 30, attackBudgetPoints: S.COSTS.sensor + S.COSTS.laser });
  Object.assign(cfg, { moduleGroups: true, mu: 0, centralRadius: 0, c: 1000, dt: .05,
    maxSpeed: 600, assumedAcceleration: .02, hitThreshold: 0 });
  cfg.bodies.forEach((b, i) => {
    Object.assign(b, { id: i ? "other" : "receiver", x: i ? 500 : 100, y: 100, vx: 0, vy: 0,
      orders: G.defaultOrders(), controller: { type: "coast", cadence: .5, parameters: {} } });
    b.orders.sensor.mode = "off"; b.orders.sensor.active = false;
    b.orders.laser.enabled = false; b.orders.shield.enabled = false;
    for (const m of b.modules) {
      m.id = `${b.id}:${m.id}`; m.actuationGroup = b.id; m.mission = { ...b.orders[m.type] };
    }
    S.Physical.allocate(b.modules, b.hullMass, b.signature, b.radius);
  });
  for (const team of ["friendly", "enemy"]) cfg.friendlyKnowledgeByTeam[team] =
    cfg.bodies.filter(b => b.team === team).map(b => ({ id: b.id, layer: 0,
      x: b.x, y: b.y, vx: b.vx, vy: b.vy, radius: b.radius, epoch: 0 }));
  for (const body of cfg.bodies) for (const module of body.modules)
    if (cfg.moduleHistories?.[module.id]) cfg.moduleHistories[module.id] = cfg.moduleHistories[module.id]
      .map(point => ({ ...point, x: body.x, y: body.y, vx: 0, vy: 0, layer: body.layer, groupId: body.id }));
  const createRun = (config, runtime) => C.createInteractiveRun(config, runtime);
  const runtime = { retainContacts: true }, first = createRun(cfg, runtime);
  let run, restored;
  try {
    await first.start(); await first.advance({}, 3);
    const checkpoint = first.checkpoint(), state = Codec.unpack(checkpoint.state, v => {
      const random = () => .5; random.checkpoint = () => v; return random;
    });
    const a = hypothesis("old", 3), b = hypothesis("new", 3, 500.1);
    a._evidence = [fix(1, .5), fix(3, 1.5), fix(5, 2.5)];
    b._evidence = [fix(2, 1), fix(4, 2), fix(6, 3, 500.1)];
    for (const q of [a, b]) Object.assign(q, { observerId: "receiver",
      _measurement: q._evidence.at(-1), observationId: q._evidence.at(-1).observationId });
    const historical = Array.from({ length: C.LIMITS.maxContacts + 1 }, (_, i) => ({
      id: `historical-${i}`, kind: "bearing", layer: 0, observerId: "receiver", sourceId: "receiver",
      epoch: -200, receivedAt: -200, deliveredAt: -199, bearing: i / 100, bearingSigma: .004,
      x: null, y: null, vx: 0, vy: 0, positionSigma: null, velocitySigma: null, observations: 1,
      observationId: `historical-observation-${i}`, _measurement: {
        observationId: `historical-observation-${i}`, epoch: -200, receivedAt: -200, deliveredAt: -199,
      },
    }));
    state.observers.get("receiver").contacts = [a, b, ...historical];
    state.pending.push(fix(7, 3.5), fix(8, 4), fix(9, 4.5));
    checkpoint.state = Codec.pack(state);
    run = createRun(cfg, { ...runtime, restoreCheckpoint: checkpoint });
    await run.start();
    const out = await run.advance({}, 2);
    const contacts = out.frame.contacts.filter(q => q.ownerId === "receiver" && q.kind === "track");
    assert.equal(contacts.length, 1, "retired hypothesis must not inflate the player's delivered list");
    assert.equal(contacts[0].id, "old"); assert.deepEqual(contacts[0].mergedFrom, ["new"]);
    assert.ok(out.events.some(e => e.type === "track-merged"));
    assert.equal(out.frame.contacts.filter(q => q.id.startsWith("historical-")).length, historical.length);
    const closed = run.checkpoint(), retained = Codec.unpack(closed.state, v => ({ checkpoint: () => v }));
    const retired = retained.observers.get("receiver").contacts.find(q => q.id === "new");
    assert.equal(retired.mergedInto, "old"); assert.ok(retired._evidence.length >= 3);
    for (const original of historical)
      assert.deepEqual(retained.observers.get("receiver").contacts.find(q => q.id === original.id)._measurement, original._measurement);
    restored = createRun(cfg, { ...runtime, restoreCheckpoint: closed });
    assert.deepEqual((await restored.start()).frame.contacts, out.frame.contacts);
    const bodies = structuredClone(out.frame.bodies), own = bodies.find(q => q.id === "receiver");
    const mission = { ...own.orders.laser, enabled: true, mode: "track", targetId: "new", width: Math.PI * 2 };
    own.orders.laser = mission;
    for (const m of own.modules) if (m.type === "laser") m.mission = { ...mission };
    const fired = await restored.advance({ receiver: { ...own.orders, moduleMissions: Object.fromEntries(
      own.modules.filter(m => m.type === "laser").map(m => [m.id, mission])) } }, .5);
    const shot = fired.events.find(e => e.type === "fire" && e.actorId === "receiver");
    assert.equal(shot?.contactId, "old", JSON.stringify({ events: fired.events,
      own: fired.frame.bodies.find(q => q.id === "receiver").modules.filter(q => q.type === "laser") }));
    assert.deepEqual(shot.targetResolution, { requestedId: "new", contactId: "old", reason: "merged-contact" });
  } finally { first.close(); run?.close(); restored?.close(); }
});
test("integer duplicate support and explicit contact remaps preserve clocks, target addressing and receiver isolation", () => {
  const receiver = { id: "r" }, original = { id: "old", ownerId: "r", kind: "track", layer: 0,
    epoch: 1, measurementEpoch: 1, deliveredAt: 2, observationId: 4294967297,
    observations: 4, positionSigma: 3, origin: { observerId: "s", trackId: "old" } };
  const duplicate = { ...original, id: "copy", deliveredAt: 3 };
  const fresh = { ...original, id: "fresh", origin: { observerId: "r", trackId: "fresh" },
    observationId: 8589934593, measurementEpoch: 2, epoch: 2, deliveredAt: 3,
    aliases: ['fleet:["s","old"]'] };
  const result = C.mergeDeliveredContacts(receiver, [fresh], [original, duplicate,
    { ...fresh, id: "foreign", ownerId: "opponent" }, { ...fresh, id: "future", deliveredAt: 10 }], 3);
  assert.equal(result.length, 1);
  assert.equal(result[0].observations, 4);
  assert.equal(result[0].positionSigma, 3);
  assert.equal(result[0].measurementEpoch, 2);
  assert.equal(C.resolveDeliveredContact(receiver, 'fleet:["s","old"]', result, 3).id, "fresh");
});
test("live-contact capacity alarms softly, then fences runaway evidence at twice the formula", async () => {
  const G = require("../game-model.js"), S = require("../system-model.js"), Codec = require("../combat-checkpoint.js");
  const fleet = id => ({ id, name: id, budgetPoints: 75, reportLink: "local",
    units: [{ id, modules: { sensor: 1, laser: 1 }, doctrine: "coast",
      offset: { x: 0, y: 0 }, approachAngle: 0, objective: true }] });
  const cfg = C.createFairScenario(fleet("a"), fleet("b"),
    { duration: 30, attackBudgetPoints: S.COSTS.sensor + S.COSTS.laser });
  Object.assign(cfg, { moduleGroups: true, mu: 0, centralRadius: 0, c: 1000, dt: .05,
    maxSpeed: 600, assumedAcceleration: .02, hitThreshold: 0 });
  cfg.bodies.forEach((b, i) => {
    Object.assign(b, { id: i ? "other" : "receiver", x: i ? 500 : 100, y: 100, vx: 0, vy: 0,
      orders: G.defaultOrders(), controller: { type: "coast", cadence: .5, parameters: {} } });
    b.orders.sensor.mode = "off"; b.orders.sensor.active = false;
    b.orders.laser.enabled = false; b.orders.shield.enabled = false;
    for (const m of b.modules) {
      m.id = `${b.id}:${m.id}`; m.actuationGroup = b.id; m.mission = { ...b.orders[m.type] };
    }
    S.Physical.allocate(b.modules, b.hullMass, b.signature, b.radius);
  });
  for (const team of ["friendly", "enemy"]) cfg.friendlyKnowledgeByTeam[team] =
    cfg.bodies.filter(b => b.team === team).map(b => ({ id: b.id, layer: 0,
      x: b.x, y: b.y, vx: b.vx, vy: b.vy, radius: b.radius, epoch: 0 }));
  const soft = C.LIMITS.maxContacts;
  async function withLive(count, extra = {}) {
    const alarms = [], runtime = { retainContacts: true, ...extra }, first = C.createInteractiveRun(cfg, runtime);
    let run;
    try {
      await first.start(); await first.advance({}, 3);
      const checkpoint = first.checkpoint(), state = Codec.unpack(checkpoint.state, v => {
        const random = () => .5; random.checkpoint = () => v; return random;
      });
      const live = Array.from({ length: count }, (_, i) => ({
        id: `live-${i}`, kind: "bearing", layer: 0, observerId: "receiver", sourceId: `source-${i % 10}`,
        epoch: 2.5, receivedAt: 2.5, deliveredAt: 2.5, bearing: i / 100, bearingSigma: .004,
        x: null, y: null, vx: 0, vy: 0, positionSigma: null, velocitySigma: null, observations: 1,
        observationId: `live-observation-${i}`, _measurement: { observationId: `live-observation-${i}`, epoch: 2.5, receivedAt: 2.5, deliveredAt: 2.5 },
      }));
      state.observers.get("receiver").contacts = live;
      state.pending.push(fix(7, 3.5), { ...fix(8, 14, 2000), sourceId: "late-source", kind: "bearing", channel: "passive", scanId: null });
      checkpoint.state = Codec.pack(state);
      run = C.createInteractiveRun(cfg, { ...runtime, restoreCheckpoint: checkpoint,
        onOperatorAlarm: alarm => { alarms.push(alarm); if (extra.failingSink) throw new Error("sink"); } });
      await run.start();
      const error = await run.advance({}, 12).then(() => null, error => error);
      return { error, alarms };
    } finally { first.close(); run?.close(); }
  }
  // At the soft formula the runner keeps every contact and raises one alarm,
  // re-armed once the live window recovers below 80%.
  const softRun = await withLive(soft);
  assert.equal(softRun.error, null, softRun.error?.stack);
  assert.deepEqual(softRun.alarms.map(a => a.state), ["raised", "recovered"]);
  assert.deepEqual([softRun.alarms[1].peak, softRun.alarms[1].raisedAt, softRun.alarms[1].live < .8 * soft],
    [soft, softRun.alarms[0].at, true]);
  const alarm = softRun.alarms[0];
  assert.deepEqual([alarm.type, alarm.state, alarm.receiverId, alarm.live, alarm.softLimit, alarm.hardLimit, alarm.groups],
    ["contact-capacity", "raised", "receiver", soft, soft, 2 * soft, 10]);
  assert.equal(alarm.largest.length, 8);
  assert.deepEqual(alarm.largest[0], { kind: "bearing", sourceId: "source-0", count: 13 });
  // A failing operator sink never changes the simulation.
  assert.equal((await withLive(soft, { failingSink: true })).error, null);
  // Twice the formula is a runaway fence with the same bounded composition.
  const { error } = await withLive(2 * soft);
  assert.equal(error?.code, "CONTACT_CAPACITY", error?.stack);
  const context = error.operatorContext;
  assert.equal(Object.keys(error).includes("operatorContext"), false);
  assert.deepEqual([context.receiverId, context.live, context.softLimit, context.hardLimit, context.groups],
    ["receiver", 2 * soft, soft, 2 * soft, 10]);
  assert.equal(context.largest.length, 8);
});
