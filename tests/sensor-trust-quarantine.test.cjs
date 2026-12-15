"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { rm } = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const S = require("../system-model.js");
const B = require("../system-battle.js");
const Fleet = require("../fleet-intelligence.js");
const Boundary = require("../boundary-store.cjs");
const State = require("../boundary-state.cjs");
const Replay = require("../replay-frames.cjs");
const Observation = require("../system-observation.cjs");
const Play = require("../play-state.js");

const X = 2700000, Y = 500000, tau = Math.PI * 2;
function fixture() {
  const w = S.create(1573, 73, { budget: 35, rulesVersion: 21 });
  for (const [side, fits] of [["a", [{ sensor: 1 }, { sensor: 1 }, { sensor: 1 }]],
    ["b", [{ sensor: 1, capture: 1 }, { deceiver: 4 }]]]) {
    const plan = S.observe(w, side).plan, template = plan.ships[0];
    const cost = fits.reduce((sum, modules) => sum + Object.entries(modules)
      .reduce((n, [type, count]) => n + S.COSTS[type] * count, 0), 0);
    fits.push({ drive: 35 - cost });
    plan.speed = 0;
    plan.ships = fits.map((modules, i) => ({ ...structuredClone(template), id: `${side}-${i + 1}`,
      name: `${side}-${i + 1}`, offset: i * 10, modules }));
    S.deploy(w, side, plan);
  }
  const [p1, p2, p3, reserve, collector, ew, other] = w.ships;
  for (const [ship, dx, dy] of [[p1, -130, 0], [p2, 0, 170], [p3, 160, -80], [collector, 0, 0], [ew, 80, -70],
    [reserve, -200000, 0], [other, 200000, 0]]) {
    Object.assign(ship, { x: X + dx, y: Y + dy, vx: 0, vy: 0, layer: 0, flight: { mode: "coast", startedAt: 0 } });
    Object.assign(ship.systems.sensor, { mode: "fixed", heading: 0, width: tau, active: false });
  }
  for (const ship of [p2, p3]) Object.assign(ship.systems.sensor,
    { heading: Math.atan2(collector.y - ship.y, collector.x - ship.x), width: .2 });
  w.history = {}; w.moduleHistory = {};
  S.remember(w);
  return { w, p1, p2, p3, collector, ew };
}
const patch = (w, ship, systems) => S.applyCommands(w, ship.side,
  { groups: [{ shipIds: [ship.id], systems }] }, { assess: false });
const trust = (w, ship, excludeFromFusion) => patch(w, ship, { sensor: { excludeFromFusion } });
const fixes = ship => Fleet.receiverContacts(ship).filter(q => q.kind === "track" && q.crossFix?.status === "localized");
const health = (w, ship) => S.observe(w, ship.side).own.find(s => s.id === ship.id).sensorHealth;
const picture = (w, ship) => JSON.stringify([w.mode, w.time, Fleet.receiverContacts(ship)
  .map(q => [q.kind, q.sourceId, q.channel, q.crossFix?.status, q.crossFix?.originCount, q.bearing])]);
const bearing = (from, to) => Math.atan2(to.y - from.y, to.x - from.x);
const ewOrder = (w, ew, p1, fields) => patch(w, ew, { deceiver: { enabled: true, mode: "fixed",
  heading: bearing(ew, p1), width: .15, ...fields } });
const begin = ({ w, p1, p2, p3, collector, ew }) => B.enter(w, S, [p1, p2, p3].flatMap(a =>
  [collector, ew].map(b => [a.id, b.id])));

test("native passive quarantine reassesses fresh evidence and preserves local reception", async t => {
  const { w, p1, p2, p3, collector, ew } = fixture();
  t.after(() => B.discard(w));
  await begin({ w, p1, p2, p3, collector, ew });
  await B.advance(w, S, 4);
  assert.ok(fixes(p2).some(q => q.crossFix.originCount === 3), picture(w, p2));
  assert.deepEqual(health(w, p1).contributingTracks, fixes(p1).map(q => q.id).sort());
  assert.deepEqual(health(w, p1).conflictingTracks, []);
  ewOrder(w, ew, p1, { effect: "displace", signalTargetId: collector.id, bearingOffset: .075 });
  await B.advance(w, S, 1);
  assert.ok(health(w, p1).conflicting > 0, JSON.stringify(w.ships.slice(0, 3).map(s => health(w, s))));
  assert.ok(fixes(p2).some(q => q.crossFix.suspect));
  const affected = health(w, p1).conflictingTracks;
  assert.ok(affected.length > 0 && affected.every(id => fixes(p1).some(q => q.id === id && q.crossFix.suspect)));
  assert.deepEqual(health(w, p2).conflictingTracks, []);
  const view = Play.commander(Observation.compact(S.observe(w, p1.side)));
  const sensing = Play.inspect(view, { kind: "ship", id: p1.id, facet: "sensing" }).data.sensorHealth;
  assert.deepEqual(sensing.conflictingTracks, affected);
  assert.ok(sensing.anomalies.includes("conflict"));
  const warning = Play.receiverNoiseWarning(view);
  assert.match(warning.message, /a-1: conflict/);
  for (const id of sensing.contributingTracks.slice(0, 3)) assert.ok(warning.message.includes(id));
  trust(w, p1, true);
  await B.advance(w, S, .5);
  assert.ok(fixes(p2).some(q => q.crossFix.originCount === 2 && !q.crossFix.suspect), picture(w, p2));
  assert.equal(health(w, p1).excluded, true);
  assert.equal(health(w, p1).contributing, 0);
  assert.deepEqual(health(w, p1).contributingTracks, []);
  assert.ok(Fleet.receiverContacts(p1).some(q => q.kind === "bearing" && q.sourceId === p1.id && w.time - q.receivedAt < 1));
  assert.ok(!Fleet.receiverContacts(p2).some(q => q.kind === "bearing" && q.sourceId === p1.id));
  ewOrder(w, ew, p1, { effect: "none", signalTargetId: "self" });
  trust(w, p1, false);
  await B.advance(w, S, 9);
  assert.equal(health(w, p1).excluded, false);
  assert.ok(health(w, p1).contributing > 0);
  assert.deepEqual(health(w, p1).conflictingTracks, []);
});

test("sensor trust distinguishes jamming, conflict, and unpaired evidence against a confirmed fix", () => {
  const { w, p1, p2 } = fixture();
  const view = Play.commander(Observation.compact(S.observe(w, p1.side)));
  const [probe, peer] = [p1, p2].map(ship => view.own.find(row => row.id === ship.id));
  Object.assign(probe.sensorHealth, { measuredNoise: 1, unpaired: 2 });
  assert.equal(Play.receiverNoiseWarning(view), null, "Normal initial bearings do not warn.");
  probe.sensorHealth.measuredNoise = 5;
  assert.match(Play.receiverNoiseWarning(view).message, /a-1: jammed; contributes to no shared fixes/);
  Object.assign(probe.sensorHealth, { measuredNoise: 1, conflicting: 1 });
  assert.match(Play.receiverNoiseWarning(view).message, /a-1: conflict; contributes to no shared fixes/);
  const fix = { id: "shared-fix", ownerId: probe.contactPictureOwnerId, layer: probe.layer, kind: "track",
    crossFix: { status: "localized", originCount: 2, lastRayEpoch: view.time } };
  view.contacts.push(fix);
  probe.receivedIntel.contacts[fix.id] = fix;
  Object.assign(probe.sensorHealth, { conflicting: 0, unpaired: 1 });
  assert.equal(Play.receiverNoiseWarning(view), null);
  peer.sensorHealth.contributingTracks = [fix.id];
  assert.match(Play.receiverNoiseWarning(view).message, /a-1: unpaired/);
  fix.crossFix.suspect = true;
  assert.equal(Play.receiverNoiseWarning(view), null);
  fix.crossFix.suspect = false;
  peer.sensorHealth.contributingTracks = [];
  probe.sensorHealth.unpaired = 2;
  assert.match(Play.receiverNoiseWarning(view).message, /a-1: unpaired/);
});

test("a one-probe phantom stays local under quarantine and trust survives a native save", async t => {
  const scene = fixture(), { w, p1, p2, ew } = scene;
  const dir = `.test-work/sensor-trust-${randomUUID()}`;
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.after(() => B.discard(w));
  ewOrder(w, ew, p1, { effect: "project", signalTargetId: "self", bearingOffset: -.3, projectBands: ["drive", "laser"] });
  await begin(scene);
  await B.advance(w, S, 4);
  assert.ok(health(w, p1).unpaired > 0, picture(w, p1));
  const phantom = Fleet.receiverContacts(p1).find(q => q.sourceId === p1.id && q.kind === "bearing" && !q.crossFix);
  assert.ok(phantom);
  assert.ok(Fleet.receiverContacts(p2).some(q => q.id === phantom.id));
  trust(w, p1, true);
  await B.advance(w, S, .5);
  assert.ok(!Fleet.receiverContacts(p2).some(q => q.id === phantom.id));
  assert.ok(Fleet.receiverContacts(p1).some(q => q.id === phantom.id));
  patch(w, p1, { sensor: { active: true, width: .12, heading: 0 } });
  await B.advance(w, S, 2);
  assert.ok(Fleet.receiverContacts(p2).some(q => q.kind === "track" && q.channel === "targeter" &&
    q.measurement.originReceiverId === p1.id), "Coded echoes still reach peers from an excluded receiver.");
  const native = await S.exportRuntime(w), modules = await State.capture(w);
  const saved = await Boundary.writeSave(dir, { world: B.saveView(w, native), native, modules }, 1);
  const payload = await Boundary.restoreSave(dir, saved), restored = payload.world;
  t.after(() => B.discard(restored));
  await State.restore(restored, payload.modules);
  Fleet.settleBubbles(restored);
  await S.restoreRuntime(restored, payload.native);
  const restoredProbe = restored.ships.find(s => s.id === p1.id);
  assert.equal(restoredProbe.systems.sensor.excludeFromFusion, true);
  assert.equal(health(restored, restoredProbe).excluded, true);
  assert.ok(!S.observe(restored, "b").own.some(s => s.id === p1.id));
  assert.doesNotMatch(JSON.stringify(S.observe(restored, "b")), /"excludeFromFusion":true/);
  const frames = [];
  Replay.createFrameSampler({ game: S, world: restored, onFrame: frame => frames.push(frame) }).sample(restored, true);
  assert.ok(frames.length);
  assert.doesNotMatch(JSON.stringify(frames), /excludeFromFusion|sensorHealth/);
});

function deliver(w, ship, id, fields) {
  const data = { id, ownerId: ship.id, sourceId: ship.id, kind: "track", channel: "targeter", layer: 0,
    epoch: w.time, receivedAt: w.time, deliveredAt: w.time, x: X, y: Y, vx: 0, vy: 0,
    positionSigma: .3, velocitySigma: .01, observations: 4, observationId: `${id}:${w.time}`, ...fields };
  Fleet.receive(w, ship, { id: data.observationId, kind: "contact", data, originId: ship.id, receiverLocal: true });
}
function configure(w, lead, members, block) {
  S.applyCommands(w, lead.side, { squadrons: [{ kind: "upsert", leaderId: lead.id,
    members: members.map(([s, role]) => ({ shipId: s.id, role })), blocks: [block] }] }, { assess: false });
  S.Squadrons.review(w, S, w.time, null, []);
}

test("ew-screen aims cloak, identity concealment, displacement and projection through ordinary orders", () => {
  for (const [mode, effect, allocation] of [["cloak-ally", "conceal", "cloak-vessel"],
    ["hide-identity", "conceal", "hide-identity"], ["displace-ally", "displace"], ["project-phantom", "project"]]) {
    const { w, p1, collector, ew } = fixture();
    deliver(w, collector, "delivered-probe", { x: p1.x, y: p1.y });
    configure(w, collector, [[collector, "extractor"], [ew, "jammer"]], {
      type: "ew-screen", params: { mode, bearingOffsetDeg: mode === "project-phantom" ? -.1 : 12, projectBands: ["sensor"] },
    });
    const order = ew.systems.deceiver;
    assert.equal(order.effect, effect);
    if (allocation) assert.equal(order.allocation, allocation);
    assert.equal(order.mode, "track");
    assert.equal(order.targetId, "delivered-probe");
    assert.equal(order.signalTargetId, effect === "project" ? "self" : collector.id);
    if (effect === "project") {
      assert.equal(order.bearingOffset, -Math.PI / 180);
      assert.deepEqual(order.projectBands, ["sensor"]);
    }
  }
});

test("ew-screen waits for the leader's delivered incoming-fire receipt", () => {
  const { w, p1, collector, ew } = fixture();
  deliver(w, collector, "delivered-probe", { x: p1.x, y: p1.y });
  w.incomingLight = { [ew.id]: [{ at: 0 }], [collector.id]: [{ at: .5 }] };
  configure(w, collector, [[collector, "extractor"], [ew, "jammer"]], {
    type: "ew-screen", params: { trigger: "on-incoming-fire" },
  });
  assert.equal(ew.systems.deceiver.effect, "none");
  w.time = 5;
  S.Squadrons.review(w, S, w.time, null, []);
  assert.equal(ew.systems.deceiver.effect, "conceal");
});

test("custom squadron orders can quarantine an anomalous member from delivered sensor health", () => {
  const { w, p1, p2 } = fixture();
  deliver(w, p1, "own-noise", { kind: "bearing", channel: "scout", bearing: 0, bearingSigma: .01,
    receiverX: p1.x, receiverY: p1.y, measuredNoise: 8 });
  configure(w, p2, [[p2, "lead"], [p1, "spotter"]], { type: "custom", params: { source: `sq => {
    const orders = {};
    for (const m of sq.members)
      if (!m.sensorHealth.excluded && m.sensorHealth.measuredNoise >= 5 &&
          m.sensorHealth.contributingTracks.length === 0 && m.sensorHealth.conflictingTracks.length === 0)
        orders[m.id] = { sensor: { excludeFromFusion: true } };
    return { orders };
  }` } });
  assert.equal(p1.systems.sensor.excludeFromFusion, true);
  assert.equal(p2.systems.sensor.excludeFromFusion, undefined);
  assert.equal(p1.systems.sensor.active, false);
  assert.ok(Fleet.receiverContacts(p1).some(q => q.id === "own-noise"));
  assert.ok(!Fleet.receiverContacts(p2).some(q => q.id === "own-noise"));
  assert.equal(health(w, p1).measuredNoise, 8);
});

test("SYSTEM reassociates both trust changes at the order epoch without receiving new rays", () => {
  const { w, p1, p2, p3, collector } = fixture();
  for (let i = 0; i < 7; i++) {
    w.time = i * .5;
    for (const ship of [p1, p2, p3]) deliver(w, ship, `bearing:${ship.id}`, {
      kind: "bearing", channel: "scout", bearing: bearing(ship, collector), bearingSigma: .001,
      receiverX: ship.x, receiverY: ship.y,
    });
    Fleet.publishPassivePictures(w, S);
  }
  assert.ok(fixes(p2).some(q => q.crossFix.originCount === 3));
  const at = w.time;
  trust(w, p1, true);
  assert.equal(w.time, at);
  assert.ok(fixes(p2).some(q => q.crossFix.originCount === 2));
  assert.ok(!Fleet.receiverContacts(p2).some(q => q.kind === "bearing" && q.sourceId === p1.id));
  assertLocalBearing(w, p1, p2);
  trust(w, p1, false);
  assert.equal(w.time, at);
  assert.ok(fixes(p2).some(q => q.crossFix.originCount === 3));
  trust(w, p2, true);
  assertLocalBearing(w, p2, p1);
});

function assertLocalBearing(w, receiver, peer) {
  const view = Play.commander(Observation.compact(S.observe(w, receiver.side)));
  const id = `bearing:${receiver.id}`, contact = view.contacts.find(q => q.id === id);
  assert.equal(contact?.ownerId, receiver.id);
  assert.equal(contact.receiverLocal, true);
  assert.ok(view.own.find(s => s.id === receiver.id).receivedIntel.contacts[id]);
  assert.ok(!view.own.find(s => s.id === peer.id).receivedIntel.contacts[id]);
}
