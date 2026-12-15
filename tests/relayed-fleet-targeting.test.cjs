"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../combat-model.js"), F = require("../fleet-intelligence.js");
const B = require("../system-battle.js"), I = require("../system-intercept.js"), P = require("../play-state.js");
const boundedNativeCase = require("./helpers/bounded-native-case.cjs");
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const fleetId = (ship, id) => `fleet:${JSON.stringify([ship.id, id])}`;
function fixture(targetingHardware = false, rulesVersion = 21) {
  const w = S.create(1573, targetingHardware ? 16 : 12, { rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
    plan.ships[0].modules = { drive: 2, laser: 1, warhead: 1, capture: 1 };
    if (targetingHardware) Object.assign(plan.ships[0].modules, { sensor: 1, shield: 1 });
    if (side === "a") plan.ships[1].modules = { drive: 1, sensor: 1 };
    S.deploy(w, side, plan);
  }
  const [shooter, scout] = w.ships.filter(s => s.side === "a"), enemy = w.ships.find(s => s.side === "b");
  for (const ship of w.ships) {
    Object.assign(ship, { layer: 2, x: 100, y: 100, vx: 0, vy: 0, nextFleetReport: 10000 });
    Object.assign(ship.systems.sensor, { mode: "off", active: false });
    ship.systems.laser.enabled = false; ship.systems.shield.enabled = false; ship.flight = { mode: "coast" };
  }
  scout.y = 100 + 2 * S.RULES.lightSpeed; enemy.x = 300;
  scout.layerSegment = (scout.layerSegment ?? 0) + 1;
  const track = { id: "scout-enemy", ownerId: scout.id, origin: { observerId: scout.id, trackId: "scout-enemy" },
    kind: "track", layer: 2, x: 300, y: 100, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0,
    receivedAt: 0, deliveredAt: 0, positionSigma: .1, velocitySigma: .02, observations: 4 };
  replaceDeliveredContacts(w, "a", [track]);
  return { w, shooter, scout, enemy, track, targetId: fleetId(scout, track.id) };
}
function relay(f) {
  F.transmit(f.w, S, f.scout, "contact", F.contact(f.track), [f.shooter.id]);
}
function deliver(f, at) { f.w.time = at; F.advance(f.w, S); }
test("commander-delivered bearing IDs aim ordinary acquisition and replay at the same receiver evidence", async () => {
  for (const rulesVersion of [21]) for (const expired of [false, true]) for (const sensorMode of ["track", "auto"]) {
    const w = S.create(1573, 25, { rulesVersion });
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
      plan.ships = plan.ships.slice(0, 1);
      plan.ships[0].modules = side === "a" ? { drive: 2, sensor: 1, laser: 1, shield: 1, deceiver: 1 } : { drive: 2 };
      S.deploy(w, side, plan);
    }
    const [ship, enemy] = w.ships;
    for (const hull of w.ships) {
      Object.assign(hull, { layer: 2, x: hull === ship ? 100 : 10000, y: 100, vx: 0, vy: 0,
        flight: { mode: "coast" }, nextFleetReport: 10000 });
      hull.systems.laser.enabled = false;
    }
    F.receiveAndFuse(w, S, ship, { id: "commander-bearing", kind: "contact", originId: ship.id,
      observedAt: 0, sentAt: 0, data: { id: "track-a-48", kind: "bearing", ownerId: ship.id,
        layer: 2, bearing: -2.7, bearingSigma: .01, epoch: 0, measurementEpoch: 0,
        deliveredAt: 0, receivedAt: 0, observationId: "delivered-bearing" } }, { at: 0 });
    const shown = S.observe(w, "a").contacts.find(c => c.kind === "bearing");
    assert.ok(shown);
    const sensor = ship.inventory.find(m => m.type === "sensor");
    const mission = { mode: "track", targetId: shown.id, heading: -.623, width: Math.PI / 4 };
    const invalid = { ...mission, targetId: "foreign-or-expired" };
    for (const type of ["sensor", "laser", "shield", "deceiver"])
      assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id],
        systems: { [type]: invalid } }] }, { assess: false }), error =>
        error.issues.some(issue => issue.path.includes("target")));
    for (const module of ship.inventory.filter(m => m.type === "laser" || m.type === "shield"))
      assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id],
        moduleMissions: { [module.id]: invalid } }] }, { assess: false }), error =>
        error.issues.some(issue => issue.path.includes("target")));
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: {
      sensor: { groups: [{ ...ship.systems.sensor, ...mission, mode: sensorMode, id: "acquisition", name: "Acquisition",
        policy: "coverage", focusWidth: .2, moduleIds: [sensor.id],
        active: true, schedule: { period: 2, duty: 1, phase: 0 } }] },
      laser: { ...mission, enabled: false }, shield: mission, deceiver: { ...mission, effect: "jam" },
    } }] }, { assess: false });
    if (expired) {
      for (const id of Object.keys(ship.receivedIntel.contacts)) delete ship.receivedIntel.contacts[id];
      w.intel.a.contacts = [];
    }
    w.turnReport = { startTime: 0, endTime: .5, sides: Object.fromEntries(["a", "b"].map(side =>
      [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
    S.remember(w);
    await B.enter(w, S, [[ship.id, enemy.id]]);
    try {
      await B.advance(w, S, .5);
      const native = w.tacticalFrame;
      assert.ok(!native.contacts.some(c => c.id === shown.id), "the designation is delivered, not a native track");
      const active = native.windows.find(window => window.ownerId === ship.id && window.kind === "targeter");
      const expected = expired ? 0 : shown.bearing, width = expired ? Math.PI * 2 : mission.width;
      assert.ok(Math.abs(C.wrapAngle(active.heading - expected)) < 1e-8,
        `rules ${rulesVersion}: physical heading ${active.heading} must match delivered bearing ${shown.bearing}`);
      assert.equal(active.width, width);
      const physical = native.bodies.find(b => b.id === ship.id);
      assert.equal(physical.laserHeading, expected);
      assert.equal(physical.shield.heading, expected);
      assert.equal(physical.deceptionGroups[0].heading, expected);
      const { sampleFacings } = require("../replay-facings.cjs");
      const sampled = sampleFacings(S, w, ship);
      assert.ok(sampled.length >= 5);
      assert.ok(sampled.every(f => Math.abs(C.wrapAngle(f.heading - expected)) < .0001), JSON.stringify(sampled));
      assert.ok(sampled.every(f => Math.abs(f.width - width) < .0001));
      const own = S.observe(w, "a"), other = S.observe(w, "b");
      if (expired) {
        assert.deepEqual(new Set(own.own[0].targetingDiagnostics.map(d => d.system)),
          new Set(["sensor", "laser", "shield", "deceiver"]));
        const notices = own.turnReport.notices.filter(e => e.code === "target-unresolved");
        assert.equal(notices.length, 4, "one diagnostic per failed task, not per physical step");
        assert.ok(notices.every(d => d.targetId === shown.id && d.recovery.includes("current")));
        assert.ok(!other.turnReport.notices.some(e => e.code === "target-unresolved"));
        assert.ok(!other.events.some(e => e.code === "target-unresolved"));
        assert.ok(!w.events.some(e => e.type === "combat-fire" && e.shipId === ship.id));
      } else assert.equal(own.own[0].targetingDiagnostics?.length || 0, 0);
    } finally { B.discard(w); }
  }
});
test("target addresses reject ambiguous, foreign and undelivered cues without hiding an exact current ID", () => {
  const receiver = { id: "own", layer: 2, x: 0, y: 0 };
  const a = { id: "a", aliases: ["old"], ownerId: "own", layer: 2, kind: "bearing",
    bearing: -.7, deliveredAt: 0, measurementEpoch: 0 };
  const b = { ...a, id: "b" };
  assert.equal(C.resolveDeliveredContact(receiver, "old", [a, b], 0), undefined);
  for (const q of [{ ...a, ownerId: "foreign" }, { ...a, layer: 0 }, { ...a, deliveredAt: 1 },
    { ...a, measurementEpoch: 1 }, { ...a, supersededBy: "new" }])
    assert.equal(C.resolveDeliveredContact(receiver, "a", [q], 0), undefined);
  const exact = { ...a, id: "old", aliases: [], bearing: 1.2 }, contacts = [a, b, exact];
  assert.equal(C.resolveDeliveredContact(receiver, "old", contacts, 0), exact);
  assert.equal(C.resolveDeliveredContact(receiver, 'receiver:["foreign","old"]', contacts, 0), undefined);
  for (const id of ["old", 'receiver:["own","old"]', 'fleet:["own","old"]']) {
    assert.equal(C.pointingSolution(receiver, { mode: "track", targetId: id, width: .1, heading: -.623 },
      contacts, 0).heading, 1.2);
  }
});
test("a bubble member points at the contact delivered by another member", async () => {
  const f = fixture(true, 21);
  f.scout.y = f.shooter.y + 100;
  f.scout.layerSegment++;
  f.w.intel.a.contacts = [];
  F.settleBubbles(f.w);
  F.receiveAndFuse(f.w, S, f.shooter, { id: "member-bearing", kind: "contact", originId: f.shooter.id,
    observedAt: 0, sentAt: 0, data: { id: "member-cue", kind: "bearing", layer: 2, bearing: -2,
      bearingSigma: .01, epoch: 0, deliveredAt: 0, observationId: "member-bearing" } }, { at: 0 });
  const shown = S.observe(f.w, "a").contacts.find(c => c.kind === "bearing");
  assert.ok(shown);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.scout.id], systems: { sensor: {
    mode: "track", targetId: shown.id, width: .2, heading: .5, active: true,
    schedule: { period: 2, duty: 1, phase: 0 } } } }] }, { assess: false });
  await B.enter(f.w, S, [[f.scout.id, f.enemy.id]]);
  try {
    await B.advance(f.w, S, .5);
    const window = f.w.tacticalFrame.windows.find(q => q.ownerId === f.scout.id && q.kind === "targeter");
    assert.ok(Math.abs(window.heading - shown.bearing) < 1e-8);
    assert.equal(window.width, .2);
  } finally { B.discard(f.w); }
});
test("Exact allied navigation does not accelerate or refresh enemy contact-report relay", () => {
  const f = fixture();
  relay(f);
  deliver(f, 1);
  assert.equal(f.shooter.receivedIntel.friendly[f.scout.id].epoch, 1);
  assert.equal(f.shooter.receivedIntel.friendly[f.scout.id].y, f.scout.y);
  assert.equal(Object.keys(f.shooter.receivedIntel.contacts).length, 0, "two-light-second report still in flight");
  assert.ok(f.w.fleetRadio.pending.some(p => p.kind === "contact"));
  assert.ok(f.w.fleetRadio.pending.every(p => p.kind !== "friendly"));
  deliver(f, 2.1);
  const [contact] = Object.values(f.shooter.receivedIntel.contacts);
  assert.equal(contact.measurementEpoch, 0);
  assert.ok(contact.deliveredAt >= 2);
  assert.equal(contact.provenance.originId, f.scout.id);
});
test("sensor, shield, laser and flight designations resolve the same delivered fleet aliases per receiver", () => {
  const f = fixture(true);
  relay(f); deliver(f, 3);
  const local = Object.values(f.shooter.receivedIntel.contacts)[0];
  const shield = f.shooter.inventory.find(m => m.type === "shield");
  for (const alias of [f.targetId, f.track.id]) {
    const command = { groups: [{ shipIds: [f.shooter.id], systems: {
      sensor: { mode: "track", targetId: alias }, shield: { mode: "track", targetId: alias },
      laser: { enabled: true, mode: "track", targetId: alias },
    }, moduleMissions: { [shield.id]: { mode: "track", targetId: alias } },
    flight: { mode: "strike", contactId: alias, horizon: 300 } }] };
    const validation = S.validateCommands(f.w, "a", command, { assess: false });
    if (alias !== local.id) assert.ok(validation.contactResolutions.length >= 4);
    S.applyCommands(f.w, "a", command, { assess: false });
    for (const key of ["sensor", "shield", "laser"]) assert.equal(f.shooter.systems[key].targetId, local.id);
    assert.equal(shield.mission.targetId, local.id);
    assert.equal(f.shooter.flight.contactId, local.id);
  }
  const before = JSON.stringify(f.shooter.receivedIntel);
  Object.assign(f.enemy, { x: -1e8, y: 1e8 });
  assert.doesNotThrow(() => S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id],
    systems: { sensor: { mode: "track", targetId: f.targetId } } }] }, { assess: false }));
  assert.equal(JSON.stringify(f.shooter.receivedIntel), before);
});
test("a missing receiver delivery names receiver-local alternatives without copying another hull's evidence", () => {
  const f = fixture(true);
  assert.throws(() => S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id],
    systems: { shield: { mode: "track", targetId: f.targetId } } }] }, { assess: false }), error => {
    const issue = error.issues.find(i => i.code === "RECEIVER_TARGET_REQUIRED");
    assert.equal(issue.shipId, f.shooter.id);
    assert.deepEqual(issue.acceptableContactIds, []);
    assert.match(issue.recovery, /await a relay/);
    return true;
  });
  assert.equal(Object.keys(f.shooter.receivedIntel?.contacts || {}).length, 0);
  relay(f); deliver(f, 3);
  const local = Object.values(f.shooter.receivedIntel.contacts)[0];
  replaceDeliveredContacts(f.w, "a", [f.track, { ...local, id: "future-local", ownerId: f.shooter.id, deliveredAt: 4 }]);
  assert.throws(() => S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id],
    systems: { sensor: { mode: "track", targetId: "future-local" } } }] }, { assess: false }), error =>
    error.issues.some(i => i.code === "RECEIVER_TARGET_REQUIRED" && !i.acceptableContactIds.includes("future-local")));
});
test("C2G3 fleet address on a receiver designation names and resolves only that receiver's shared-evidence report", () => {
  const f = fixture(true);
  f.track.observationId = "scan-7:obs-3";
  const local = { ...f.track, id: "local-x", ownerId: f.shooter.id, origin: { observerId: f.shooter.id, trackId: "local-x" } };
  const unrelated = { ...f.track, id: "local-old", ownerId: f.shooter.id, observationId: "scan-1:obs-1", x: -900, epoch: 0,
    measurementEpoch: 0, origin: { observerId: f.shooter.id, trackId: "local-old" } };
  replaceDeliveredContacts(f.w, "a", [f.track, local, unrelated]);
  const command = { groups: [{ shipIds: [f.shooter.id], systems: { sensor: { mode: "track", targetId: f.targetId } } }] };
  const validation = S.validateCommands(f.w, "a", command, { assess: false });
  assert.ok(validation.contactResolutions.some(row => row.from === f.targetId && row.to === "local-x" &&
    row.via === "shared-evidence-association"));
  const view = P.commander(S.observe(f.w, "a"));
  const result = P.resolveReceiverDesignations(view, command);
  assert.equal(result.command.groups[0].systems.sensor.targetId, "local-x");
  assert.equal(command.groups[0].systems.sensor.targetId, f.targetId, "input is not mutated");
  assert.deepEqual(result.resolutions.map(r => [r.code, r.shipId, r.from, r.to]),
    [["FLEET_DESIGNATION_RESOLVED", f.shooter.id, f.targetId, "local-x"]]);
  assert.doesNotThrow(() => S.validateCommands(f.w, "a", result.command, { assess: false }));
  replaceDeliveredContacts(f.w, "a", [f.track, local, unrelated, {
    ...local, id: "local-y", origin: { observerId: f.shooter.id, trackId: "local-y" },
  }]);
  const ambiguous = P.resolveReceiverDesignations(P.commander(S.observe(f.w, "a")), command);
  const forms = ["local-x", "local-y"].map(id => fleetId(f.shooter, id));
  assert.equal(ambiguous.command, command);
  assert.equal(ambiguous.unresolved[0].code, "FLEET_DESIGNATION_AMBIGUOUS");
  assert.deepEqual(ambiguous.unresolved[0].acceptedForms, forms);
  assert.throws(() => S.validateCommands(f.w, "a", command, { assess: false }), error =>
    error.issues.some(issue => issue.code === "CONTACT_ADDRESS_AMBIGUOUS" &&
      JSON.stringify(issue.acceptedForms) === JSON.stringify(forms)));
  const pair = { groups: [{ shipIds: [f.shooter.id, f.scout.id], systems: { sensor: { mode: "track", targetId: f.targetId } } }] };
  assert.equal(P.resolveReceiverDesignations(view, pair).unresolved[0].code, "FLEET_DESIGNATION_SHARED_GROUP");
});
test("ordinary: rebased boundary projections do not withhold finite relayed laser tracks", async () => {
  for (const future of [0, .001]) {
    const f = fixture();
    f.w.time = 288.90054358812347;
    await B.enter(f.w, S, [[f.shooter.id, f.enemy.id]]);
    await B.advance(f.w, S, 1.6);
    const boundary = f.w.time, stateEpoch = boundary + future;
    assert.ok(boundary - f.w.engagement.originTime > 1.6, "the round trip advances the native 1.6 epoch");
    F.receive(f.w, f.shooter, { id: `rounded-boundary-${future}`, kind: "contact", originId: f.scout.id,
      sentAt: boundary - .1, observedAt: boundary - .2,
      data: { ...f.track, epoch: stateEpoch, stateEpoch, receivedAt: boundary - .2,
        measurementEpoch: boundary - .2 } }, { at: boundary - .1 });
    S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id], systems: { laser: {
      enabled: true, mode: "track", targetId: f.targetId, firePolicy: "eliminate", width: Math.PI * 2,
    } } }] }, { assess: false });
    S.remember(f.w);
    await B.advance(f.w, S, .05);
    const shots = f.w.events.filter(e => e.type === "combat-fire" && e.shipId === f.shooter.id);
    assert.equal(shots.some(e => e.at === boundary), !future, JSON.stringify({ events: f.w.events,
      lasers: f.w.tacticalFrame.bodies.find(b => b.id === f.shooter.id).modules.filter(m => m.type === "laser"),
      contact: Object.values(f.shooter.receivedIntel.contacts) }));
    if (!future) assert.equal(shots[0].at, boundary, "fire at the accepted boundary, without a false cadence debit");
  }
});
test(`fleet intent waits for physical relay and then emits from the delivered estimate`, async () => {
  const f = fixture(), { w, shooter, targetId } = f;
  relay(f);
  const command = { groups: [{ shipIds: [shooter.id], systems: { laser: {
    enabled: true, mode: "track", targetId, firePolicy: "standard", width: Math.PI * 2 } } }] };
  const before = JSON.stringify(shooter.receivedIntel);
  const validation = S.validateCommands(w, "a", command, { assess: false });
  assert.equal(validation.targetSources[0].source, "none");
  assert.equal(validation.targetSources[0].warning, "STANDING_TARGET_PENDING");
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(JSON.stringify(shooter.receivedIntel), before, "target commands carry identity, not intelligence");
  const config = B.makeConfig(w, S);
  Object.assign(config, { assumedAcceleration: .01, hitThreshold: .12, processingLatency: 0 });
  const deliveredContacts = (body, contacts, at) => S.receiverCombatContacts(
    w.ships.find(s => s.id === body.id), contacts, at);
  const run = C.createInteractiveRun(config, { deliveredContacts, retainContacts: true });
  const advance = async until => run.advance({}, until - runTime);
  let runTime = 0;
  try {
    await run.start();
    deliver(f, 1);
    assert.equal(Object.keys(shooter.receivedIntel?.contacts || {}).length, 0);
    let out = await advance(1); runTime = 1;
    assert.ok(!out.events.some(e => e.type === "fire" && e.actorId === shooter.id));
    out = await advance(3); runTime = 3;
    deliver(f, 3);
    const source = S.validateCommands(w, "a", command, { assess: false }).targetSources[0];
    assert.equal(source.source, "relayed"); assert.equal(source.evidenceAge, 3);
    assert.ok(source.relayLatency >= 2 && source.relayLatency <= 3);
    assert.equal(shooter.receivedIntel.contacts[source.contactId].epoch, 0);
    out = await advance(6); runTime = 6;
    const shots = out.events.filter(e => e.type === "fire" && e.actorId === shooter.id);
    assert.ok(shots.length, JSON.stringify(out.events));
    assert.ok(shots.every(e => e.time >= 3 && Math.abs(e.predictedX - 300) < 1e-6));
    const altered = { ...f.enemy, x: -100000, y: 90000 };
    const estimate = C.resolveDeliveredContact(shooter, targetId, S.receiverCombatContacts(shooter, [], 6), 6);
    const a = C.laserEvidenceSolution(estimate, shooter, 6, config, shooter.systems.laser);
    Object.assign(f.enemy, altered);
    const b = C.laserEvidenceSolution(estimate, shooter, 6, config, shooter.systems.laser);
    assert.deepEqual(a, b, "hidden target motion cannot change the firing solution");
  } finally { if (run.close) await run.close(); }
});
test(`own fresher associated track wins; unrelated receiver evidence and future deliveries cannot win`, () => {
  const f = fixture(); relay(f); deliver(f, 3);
  const remote = Object.values(f.shooter.receivedIntel.contacts)[0];
  const own = { ...remote, id: "own-new", ownerId: f.shooter.id, observerId: f.shooter.id,
    origin: { observerId: f.shooter.id, trackId: "own-new" }, aliases: [f.targetId],
    estimateReceiverId: f.shooter.id, epoch: 2, measurementEpoch: 2, deliveredAt: 3, x: 320 };
  const future = { ...own, id: "future", measurementEpoch: 10, deliveredAt: 10 };
  const contacts = C.mergeDeliveredContacts(f.shooter, [own, future], [remote, f.track], 3);
  const chosen = C.resolveDeliveredContact(f.shooter, f.targetId, contacts, 3);
  assert.equal(chosen.id, "own-new"); assert.equal(C.contactSource(chosen, f.shooter.id), "own");
  assert.equal(chosen.x, 320);
  assert.equal(C.resolveDeliveredContact(f.shooter, f.targetId, [f.track], 3), undefined);
  const independent = { ...own, id: "own-independent", origin: { observerId: f.shooter.id, trackId: "own-independent" },
    aliases: [], observationId: 999, epoch: 2.5, measurementEpoch: 2.5 };
  const bridge = { ...remote, id: "bridge",
    aliases: [`fleet:${JSON.stringify([independent.origin.observerId, independent.origin.trackId])}`], measurementEpoch: 1 };
  const merged = C.mergeDeliveredContacts(f.shooter, [remote, independent, bridge], [], 3);
  assert.equal(merged.length, 1, "delivered lineage joins transitive origin groups without fusing posteriors");
  assert.equal(C.resolveDeliveredContact(f.shooter, f.targetId, merged, 3).id, independent.id);
});
test(`strike is standing intent, waits without copied evidence, and homes on a delivered relay`, () => {
  const f = fixture(), { w, shooter, targetId } = f;
  const command = { groups: [{ shipIds: [shooter.id], flight: { mode: "strike", contactId: targetId, horizon: 300 } }] };
  assert.equal(S.validateCommands(w, "a", command).targetSources[0].source, "none");
  S.applyCommands(w, "a", command);
  assert.equal(Object.keys(shooter.receivedIntel?.contacts || {}).length, 0);
  let force = S.navigation(shooter, shooter.flight, w.bodies, 0, S.guidanceContacts(w, shooter));
  assert.deepEqual(force, { x: 0, y: 0 });
  assert.equal(shooter.interceptPlan.execution.trackWarning, "none-yet");
  relay(f); deliver(f, 3);
  force = S.navigation(shooter, shooter.flight, w.bodies, 3, S.guidanceContacts(w, shooter));
  assert.ok(force.x > 0 && Math.abs(force.y) < 1e-6);
  assert.equal(shooter.interceptPlan.execution.targetAge, 3);
  Object.assign(f.enemy, { x: -10000, y: -10000 });
  const same = S.navigation(shooter, shooter.flight, w.bodies, 3, S.guidanceContacts(w, shooter));
  assert.deepEqual(same, force);
  force = S.navigation(shooter, shooter.flight, w.bodies, 181, S.guidanceContacts(w, shooter));
  assert.deepEqual(force, { x: 0, y: 0 });
  assert.equal(shooter.interceptPlan.execution.trackWarning, "track-too-old");
  S.navigation(shooter, shooter.flight, w.bodies, 300, []);
  assert.equal(shooter.interceptPlan.execution.terminalReason, "timeout");
  const [freshId, fresh] = Object.entries(shooter.receivedIntel.contacts)[0];
  shooter.receivedIntel.contacts[freshId] = { ...fresh, epoch: 301, measurementEpoch: 301, deliveredAt: 301 };
  assert.deepEqual(S.navigation(shooter, shooter.flight, w.bodies, 301, []), { x: 0, y: 0 });
  assert.equal(shooter.interceptPlan.execution.terminalReason, "timeout", "late evidence cannot restart an expired strike");
});
test(`SYSTEM wires the receiver-delivered firing path without a test-only engine adapter`, async t => {
  if (boundedNativeCase(__filename, t.name)) return;
  const f = fixture();
  F.receive(f.w, f.shooter, { id: "received-before-boundary", kind: "contact", originId: f.scout.id,
    sentAt: -3, observedAt: -3, data: { ...f.track, epoch: -3, measurementEpoch: -3 } }, { at: 0 });
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id], systems: { laser: {
    enabled: true, mode: "track", targetId: f.targetId, firePolicy: "eliminate", width: Math.PI * 2 } } }] }, { assess: false });
  S.remember(f.w);
  await B.enter(f.w, S, [[f.shooter.id, f.enemy.id]]);
  try {
    await S.advance(f.w, S.RULES.minimumCommanderWindow);
    assert.ok(f.w.time >= S.RULES.minimumCommanderWindow || f.w.phase === "complete");
    assert.ok(f.w.events.filter(e => e.type === "combat-fire" && e.shipId === f.shooter.id).length >= 3);
    assert.ok(f.w.events.some(e => e.type === "combat-fire" && e.shipId === f.shooter.id),
      JSON.stringify({ time: f.w.time, mode: f.w.mode, alive: f.shooter.alive,
        events: f.w.events.slice(-8) }));
    const shot = f.w.events.find(e => e.type === "combat-fire" && e.shipId === f.shooter.id);
    assert.equal(shot.trackSource, "relayed");
    assert.ok(shot.trackAge >= 3);
  } finally { B.discard(f.w); }
});
test(`standard fire cannot treat missing relay ranging as qualified evidence`, async () => {
  for (const [field, reason] of [["observations", "ranged-track-required"]]) {
    const f = fixture();
    f.w.rules = { ...f.w.rules, timeLimit: 2 };
    delete f.track[field];
    F.receive(f.w, f.shooter, { id: `missing-${field}`, kind: "contact", originId: f.scout.id,
      sentAt: 0, observedAt: 0, data: f.track }, { at: 0 });
    const command = { groups: [{ shipIds: [f.shooter.id], systems: { laser: {
      enabled: true, mode: "track", targetId: f.targetId, firePolicy: "standard", width: Math.PI * 2,
    } } }] };
    assert.equal(S.validateCommands(f.w, "a", command, { assess: false }).targetSources[0].warning, "STANDING_TARGET_PENDING");
    S.applyCommands(f.w, "a", command, { assess: false });
    S.remember(f.w);
    await B.enter(f.w, S, [[f.shooter.id, f.enemy.id]]);
    try {
      await S.advance(f.w, S.RULES.minimumCommanderWindow);
      assert.ok(!f.w.events.some(e => e.type === "combat-fire" && e.shipId === f.shooter.id), field);
      assert.ok(f.w.events.some(e => e.type === "combat-fire-withheld" && e.shipId === f.shooter.id && e.reason === reason),
        JSON.stringify(f.w.events));
    } finally { B.discard(f.w); }
  }
});
test(`topology validation reports the separated laser's inherited delivered source`, () => {
  const f = fixture();
  relay(f); deliver(f, 3);
  const ids = f.shooter.inventory.filter(m => m.type === "laser" || m.type === "drive").map(m => m.id);
  const result = S.validateCommands(f.w, "a", {
    reconfigure: [{ kind: "separate", shipId: f.shooter.id, childId: "a-new-laser", moduleIds: ids }],
    groups: [{ shipIds: ["a-new-laser"], systems: { laser: { enabled: true, mode: "track",
      targetId: f.targetId, firePolicy: "standard" } } }],
  }, { assess: false });
  assert.equal(result.targetSources[0].source, "relayed");
  assert.equal(result.targetSources[0].evidenceAge, 3);
  assert.ok(!f.w.ships.some(s => s.id === "a-new-laser"), "validation cannot install the regroup");
});
test(`G23 separation inherits fresh parent sensing instead of an older retained relay of the same target`, () => {
  const f = fixture(), parent = f.shooter;
  f.w.time = 480;
  const id = "contact-26", origin = { observerId: parent.id, trackId: id };
  const fresh = { ...f.track, id, ownerId: parent.id, origin, epoch: 479, measurementEpoch: 479,
    deliveredAt: 479.5, receivedAt: 479.5 };
  const stale = { ...fresh, id: "older-relay", epoch: 175, measurementEpoch: 175, deliveredAt: 480,
    provenance: { observedAt: 175, sentAt: 175, arrivedAt: 480 } };
  replaceDeliveredContacts(f.w, "a", [stale, fresh, { ...fresh, ownerId: f.scout.id, measurementEpoch: 480, epoch: 480,
    deliveredAt: 480, x: 900 }]);
  const command = { reconfigure: [{ kind: "separate", shipId: parent.id, childId: "a-battery",
    moduleIds: parent.inventory.filter(m => ["laser", "drive"].includes(m.type)).map(m => m.id) }],
  groups: [{ shipIds: ["a-battery"], systems: { laser: { enabled: true, mode: "track",
    targetId: id, firePolicy: "standard", maxEvidenceAge: 8 } } }] };
  const before = S.clone(f.w), validation = S.validateCommands(f.w, "a", command, { assess: false });
  assert.ok(validation.captainPolicy.some(row => row.shipId === parent.id && row.effective),
    "topology validation retains effective captain-policy inspection");
  const source = validation.targetSources[0];
  assert.equal(source.evidenceAge, 1);
  assert.equal(source.observedAt, 479);
  assert.equal(source.deliveredAt, 479.5);
  assert.equal(source.source, "relayed", "inherited parent sensing is not new sensing by the detached hull");
  assert.equal(source.originId, parent.id);
  assert.match(source.selection, /Freshest delivered receiver-local evidence/);
  assert.deepEqual(f.w, before, "validation does not install topology or copy another receiver's evidence");
  S.applyCommands(f.w, "a", command, { assess: false });
  const child = f.w.ships.find(s => s.id === "a-battery");
  const target = C.resolveDeliveredContact(child, id, Object.values(F.contactsOf(child)), 480);
  assert.equal(target.measurementEpoch, 479);
  assert.equal(target.x, fresh.x, "a newer scout-only observation is not inherited");
  assert.equal(target.deliveredAt, 479.5, "separation never freshens the delivery or measurement epoch");
  assert.equal(child.systems.laser.targetId, target.id);
});
test(`separated laser hardware retains delivered fleet identity without a new observation`, { timeout: 10000 }, async t => {
  const f = fixture(), sensor = f.scout.inventory.find(m => m.type === "sensor");
  f.scout.inventory = f.scout.inventory.filter(m => m !== sensor);
  f.shooter.inventory.push(sensor);
  S.Topology.derive(f.scout); S.Topology.derive(f.shooter);
  Object.assign(f.shooter.systems.sensor, { active: true, mode: "fixed", width: Math.PI * 2 });
  const config = { ...B.makeConfig(f.w, S), processingLatency: 0, sensorCadence: .5,
    assumedAcceleration: 0, laserCadence: .5, hitThreshold: 0 };
  const guidance = packet => ({ fx: 0, fy: packet.own.id === "detached-laser" ? 1.1 : 0 });
  const run = C.createInteractiveRun(config, { retainContacts: true, guidanceController: guidance });
  let at = 0;
  const advance = async (seconds, topology, orders = {}) => {
    at += seconds;
    return run.advance(orders, seconds, topology);
  };
  try {
    await run.start();
    let out, track;
    for (let i = 0; i < 20 && !track; i++) {
      out = await advance(.5);
      track = out.frame.contacts.find(c => c.ownerId === f.shooter.id && c.kind === "track" && c.observations >= 2);
    }
    assert.ok(track, "real sensor acquisition precedes inheritance");
    const bodies = out.frame.bodies.map(b => ({ ...S.clone(b), initialShield: { capacity: 0, lastHit: -1e9 }, burns: [] }));
    const source = bodies.find(b => b.id === f.shooter.id), laser = source.modules.find(m => m.type === "laser");
    const targetId = fleetId(f.shooter, track.id);
    laser.mission = { ...source.orders.laser, enabled: true, mode: "track", targetId,
      firePolicy: "standard", width: Math.PI * 2 };
    const child = { ...S.clone(source), id: "detached-laser",
      modules: source.modules.filter(m => m.type === "laser" || m.type === "drive") };
    source.modules = source.modules.filter(m => !child.modules.includes(m));
    bodies.push(child);
    for (const body of bodies) {
      body.hullMass = S.Physical.structureMass(body.modules);
      body.radius = S.Physical.radius(body.modules); body.signature = S.Physical.signature(body.modules);
      Object.assign(body.orders.sensor, { active: false, mode: "off" });
    }
    out = await advance(6, bodies, { [child.id]: {
      ...child.orders, laser: laser.mission, moduleMissions: { [laser.id]: laser.mission },
    } });
    const events = out.events.filter(e => e.actorId === child.id);
    const shots = events.filter(e => e.type === "fire");
    assert.ok(shots.length, JSON.stringify(events));
    assert.ok(shots.every(e => e.evidenceEpoch <= track.epoch && e.targetResolution?.requestedId === targetId));
  } finally { if (run.close) await run.close(); }
});
test("G27 automatic eliminate fire names the designation recovery and the delivered ranged enemies", () => {
  const f = fixture();
  const attempt = laser => { try { S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id], systems: { laser } }] }, { assess: false }); }
    catch (error) { return error.issues.find(i => i.code === "ELIMINATE_TARGET_REQUIRED"); } };
  const issue = attempt({ enabled: true, mode: "auto", firePolicy: "eliminate" });
  assert.equal(issue.code, "ELIMINATE_TARGET_REQUIRED");
  assert.equal(issue.shipId, f.shooter.id);
  assert.equal(issue.path, "groups[0].systems.laser.targetId");
  assert.match(issue.message, /Eliminate mode fires across a target's uncertainty zone and requires one designated enemy target first \(currently on automatic targeting\)/);
  assert.ok(issue.acceptableContactIds.includes(f.track.id));
  assert.match(issue.recovery, new RegExp(`mode:"track", targetId:"${f.track.id}", firePolicy:"eliminate"`));
  assert.match(issue.recovery, /firePolicy:"standard"/);
  replaceDeliveredContacts(f.w, "a", []);
  assert.match(attempt({ enabled: true, mode: "auto", firePolicy: "eliminate" }).recovery, /No delivered ranged enemy track/);
});
test("relay aging propagates mean/covariance to shot arrival; probability worsens with age and uncertainty", () => {
  const f = fixture(), config = { ...B.makeConfig(f.w, S), assumedAcceleration: .01 };
  const track = { ...f.track, ownerId: f.shooter.id, deliveredAt: 5, vx: 2, vy: 1,
    covariance: [[.01, 0, 0, 0], [0, .01, 0, 0], [0, 0, .04, 0], [0, 0, 0, .04]] };
  const order = { mode: "track", targetId: f.targetId, firePolicy: "eliminate" };
  const fresh = C.laserEvidenceSolution(track, f.shooter, 5, config, order);
  const old = C.laserEvidenceSolution(track, f.shooter, 40, config, order);
  const broad = C.laserEvidenceSolution({ ...track, covariance: track.covariance.map(r => r.map(v => v * 20)) },
    f.shooter, 5, config, order);
  assert.ok(fresh.eligible && old.eligible && broad.eligible);
  assert.equal(fresh.trackAge, 5, "receipt at five seconds cannot refresh the observation at zero");
  assert.ok(old.hitProbability < fresh.hitProbability && broad.hitProbability < fresh.hitProbability);
  assert.ok(old.predictedSigma > fresh.predictedSigma);
  assert.ok(Math.abs(old.intercept.x - (track.x + track.vx * (40 + old.intercept.delay))) < 1e-6);
  assert.equal(C.laserEvidenceSolution(track, f.shooter, 9, config, { ...order, firePolicy: "standard" }).reason, "stale-track");
  assert.equal(C.laserEvidenceSolution({ ...track, x: 10000 }, f.shooter, 5, config, order).reason, "pulse-reach");
});
test("fleet validation rejects nonsense/friendlies; projection names receiver sources and missing tracks", () => {
  const f = fixture(), command = id => ({ groups: [{ shipIds: [f.shooter.id, f.scout.id],
    systems: { laser: { mode: "track", targetId: id, firePolicy: "eliminate" } } }] });
  for (const id of ["unknown", f.shooter.id, "fleet:[\"a-404\",\"invented\"]"])
    assert.throws(() => S.validateCommands(f.w, "a", command(id), { assess: false }));
  const initial = P.fleetContacts(P.commander(S.observe(f.w, "a"))).find(c => c.members.some(m => m.id === f.track.id));
  assert.equal(initial.commandable, true);
  assert.equal(initial.fireControl.find(s => s.shipId === f.shooter.id).source, "none");
  relay(f); deliver(f, 3);
  const groups = P.fleetContacts(P.commander(S.observe(f.w, "a")));
  const row = groups.find(c => c.members.some(m => m.id === f.track.id));
  assert.equal(row.fireControl.find(s => s.shipId === f.shooter.id).source, "relayed");
  assert.equal(row.fireControl.find(s => s.shipId === f.scout.id).source, "own");
  assert.ok(Number.isFinite(row.fireControl.find(s => s.shipId === f.shooter.id).estimatedHitProbability));
  const validation = S.validateCommands(f.w, "a", command(row.id), { assess: false });
  assert.deepEqual(new Set(validation.targetSources.map(s => s.source)), new Set(["own", "relayed"]));
  const projected = P.situation(P.commander(S.observe(f.w, "a"))).contacts
    .find(c => c.fireControl.some(s => s.shipId === f.shooter.id));
  assert.equal(projected.fireControl.find(s => s.shipId === f.shooter.id).source, "relayed");
  F.ensure(f.scout).retiredContacts = { remembered: { ...f.track, id: "remembered", supersededBy: "absent",
    origin: { observerId: f.scout.id, trackId: "remembered" } } };
  assert.throws(() => S.validateCommands(f.w, "a", command(fleetId({ id: "a-404" }, "remembered")), { assess: false }));
  const remembered = S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id],
    flight: { mode: "strike", contactId: fleetId(f.scout, "remembered"), horizon: 300 } }] }, { assess: false });
  assert.equal(remembered.targetSources[0].warning, "STANDING_TARGET_PENDING");
});
test("ordinary encounter clocks retain original measurement age and physical relay latency", () => {
  const f = fixture();
  F.receive(f.w, f.shooter, { id: "delayed-at-late-epoch", kind: "contact", originId: f.scout.id,
    sentAt: 995, observedAt: 990, data: { ...f.track, epoch: 990, measurementEpoch: 990 } }, { at: 998 });
  const contacts = S.receiverCombatContacts(f.shooter, [], 2, 1000);
  const target = C.resolveDeliveredContact(f.shooter, f.targetId, contacts, 2);
  const solution = C.laserEvidenceSolution(target, f.shooter, 2, B.makeConfig(f.w, S),
    { mode: "track", targetId: f.targetId, firePolicy: "eliminate" });
  assert.equal(solution.trackAge, 12);
  assert.equal(solution.relayLatency, 3);
  assert.equal(target.deliveredAt, -2);
});
test("a paused native save restores each delivered relay revision, not the latest live receiver state", async () => {
  const f = fixture();
  f.enemy.x = 5000;
  const receive = (id, epoch, x) => F.receive(f.w, f.shooter, {
    id, kind: "contact", originId: f.scout.id, sentAt: epoch, observedAt: epoch,
    data: { ...f.track, epoch, measurementEpoch: epoch, x },
  }, { at: f.w.time });
  receive("initial-relay", -3, 300);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id], systems: { laser: {
    enabled: true, mode: "track", targetId: f.targetId, firePolicy: "eliminate", width: Math.PI * 2,
  } } }] }, { assess: false });
  await B.enter(f.w, S, [[f.shooter.id, f.enemy.id]]);
  await B.advance(f.w, S, 1);
  assert.ok(f.w.events.some(e => e.type === "combat-fire" && e.shipId === f.shooter.id));
  receive("revised-relay", f.w.time, 350);
  await B.advance(f.w, S, 1);
  const restored = await restoreBoundary(f.w);
  await B.advance(f.w, S, 1);
  await B.advance(restored, S, 1);
  assert.deepEqual(restored, f.w);
});
test("eliminate pulse accuracy falls with aged Gaussian delivered uncertainty", async t => {
  const firePolicy = "eliminate";
  let seed = 1573;
  const uniform = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed + .5) / 4294967296; };
  const errors = Array.from({ length: 32 }, () =>
    Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform()));
  const counts = [];
  for (const age of [3, 30]) {
    let hits = 0;
    for (const error of errors) {
      const f = fixture();
      f.enemy.vy = .1;
      Object.assign(f.track, { positionSigma: .01, velocitySigma: .01, vy: .1 });
      relay(f);
      S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id],
        systems: { laser: { enabled: true, mode: "track", targetId: f.targetId, firePolicy, width: Math.PI * 2 } } }] }, { assess: false });
      const config = { ...B.makeConfig(f.w, S), assumedAcceleration: .02,
        laserCadence: 100, weaponsFreeAt: age + .1 };
      const sigma = C.laserEvidenceSolution({ ...f.track, ownerId: f.shooter.id, deliveredAt: age },
        f.shooter, age + .1, config, f.shooter.systems.laser).predictedSigma;
      config.bodies.find(b => b.id === f.enemy.id).y += error * sigma;
      let lastSourceAt;
      const deliveredContacts = (body, contacts, at) => {
        lastSourceAt = at;
        return S.receiverCombatContacts(f.w.ships.find(s => s.id === body.id), contacts, at);
      };
      const run = C.createInteractiveRun(config, { deliveredContacts });
      try {
        await run.start();
        await run.advance({}, age);
        deliver(f, age);
        const out = await run.advance({}, 1), receipts = out.events;
        assert.equal(receipts.filter(e => e.type === "fire" && e.actorId === f.shooter.id).length, 1);
        hits += Number(receipts.some(e => e.type === "damage" && e.bodyId === f.enemy.id));
      } catch (cause) {
        throw new Error(`Physical sample failed at age ${age}, lateral Gaussian draw ${error}, source epoch ${lastSourceAt}.`, { cause });
      } finally { if (run.close) await run.close(); }
    }
    counts.push(hits);
  }
  t.diagnostic(JSON.stringify({ samplesPerAge: errors.length, ages: [3, 30], firePolicy, physicalHits: counts,
    scope: "seeded conditional Gaussian lateral errors; finite pulse/module collision, not sensor calibration" }));
  assert.ok(counts[0] >= 28 && counts[1] <= 16 && counts[1] < counts[0] / 2);
});
test("laser priority lists accept commander-visible IDs, merge receiver-local duplicates and name unresolved receivers", () => {
  const f = fixture();
  const merged = { id: "local-merged", ownerId: f.shooter.id, origin: { observerId: f.scout.id, trackId: "t1" },
    lineage: [{ observerId: f.scout.id, trackId: "t2" }], kind: "track", layer: 2, x: 300, y: 100, vx: 0, vy: 0,
    epoch: 0, measurementEpoch: 0, receivedAt: 0, deliveredAt: 0, positionSigma: .1, velocitySigma: .02,
    observations: 4 };
  replaceDeliveredContacts(f.w, "a", [f.track, merged]);
  const ids = [fleetId(f.scout, "t1"), fleetId(f.scout, "t2"), f.targetId];
  const command = { groups: [{ shipIds: [f.shooter.id], systems: { laser: { enabled: true, mode: "track", targetIds: ids } } }] };
  const validation = S.validateCommands(f.w, "a", command, { assess: false });
  const note = validation.contactResolutions.find(r => r.code === "TARGET_PRIORITY_MERGED");
  assert.deepEqual(note.from, ids); assert.equal(note.to[0], "local-merged"); assert.equal(note.to.length, 2);
  S.applyCommands(f.w, "a", command, { assess: false });
  assert.equal(f.shooter.systems.laser.targetId, "local-merged", "targetIds alone sets the primary target.");
  assert.deepEqual(f.shooter.systems.laser.targetIds, note.to);
  assert.throws(() => S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id], systems: { laser: {
    enabled: true, mode: "track", targetId: f.targetId, targetIds: ["local-merged", f.targetId] } } }] }, { assess: false }), error => {
    const issue = error.issues.find(i => i.path.endsWith("laser.targetIds"));
    assert.match(issue.message, /starts with "local-merged" but targetId is/); assert.match(issue.recovery, /Omit targetId/);
    return true;
  });
  const pending = S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.shooter.id], systems: { laser: {
    enabled: true, mode: "track", targetId: f.targetId, targetIds: null } } }] }, { assess: false });
  const warning = pending.warnings.find(w => w.code === "LASER_TARGET_UNRESOLVED");
  assert.equal(warning.shipId, f.shooter.id); assert.deepEqual(warning.targetIds, [f.targetId]);
  assert.deepEqual(warning.acceptableContactIds, ["local-merged"]); assert.match(warning.recovery, /await a relay/);
});
test("validate and preview warn when an own hull sits in a laser firing line, with a separation recovery", () => {
  const f = fixture();
  Object.assign(f.track, { ownerId: f.shooter.id, origin: { observerId: f.shooter.id, trackId: f.track.id } });
  Object.assign(f.scout, { x: 200, y: 101 });
  f.scout.layerSegment++;
  replaceDeliveredContacts(f.w, "a", [f.track]);
  const command = { groups: [{ shipIds: [f.shooter.id], systems: { laser: { enabled: true, mode: "track", targetId: f.track.id } } }] };
  const before = JSON.stringify(f.w);
  const warning = S.validateCommands(f.w, "a", command, { assess: false }).warnings.find(x => x.code === "FRIENDLY_BEAM_OBSTRUCTION");
  assert.equal(JSON.stringify(f.w), before);
  assert.deepEqual([warning.shipId, warning.blockerId, warning.targetIds, warning.blocking], [f.shooter.id, f.scout.id, [f.track.id], false]);
  assert.ok(warning.clearanceKm < warning.requiredClearanceKm && warning.suggestedSeparationKm >= 1);
  assert.match(warning.recovery, /orbit altitude|formation/);
  const preview = S.preview(f.w, "a", command, { horizon: 30 });
  const previewed = preview.warnings.filter(x => x.code === "FRIENDLY_BEAM_OBSTRUCTION");
  assert.equal(previewed.length, 1);
  assert.match(previewed[0].basis, /preview paths/);
  f.scout.y = 100 + warning.requiredClearanceKm + warning.suggestedSeparationKm + 5;
  assert.ok(!(S.validateCommands(f.w, "a", command, { assess: false }).warnings || []).some(x => x.code === "FRIENDLY_BEAM_OBSTRUCTION"));
  Object.assign(f.scout, { x: 50, y: 100 });
  assert.ok(!(S.validateCommands(f.w, "a", command, { assess: false }).warnings || []).some(x => x.code === "FRIENDLY_BEAM_OBSTRUCTION"),
    "a hull behind the shooter does not obstruct");
});
test("preview forecasts when a separating own hull clears a laser lane, with separation and labelled assumptions", () => {
  const f = fixture();
  Object.assign(f.track, { ownerId: f.shooter.id, origin: { observerId: f.shooter.id, trackId: f.track.id } });
  Object.assign(f.scout, { x: 200, y: 101, vx: f.shooter.vx || 0, vy: (f.shooter.vy || 0) + 4 });
  f.scout.layerSegment++;
  replaceDeliveredContacts(f.w, "a", [f.track]);
  const command = { groups: [{ shipIds: [f.shooter.id], systems: { laser: { enabled: true, mode: "track", targetId: f.track.id } } }] };
  const boundary = S.validateCommands(f.w, "a", command, { assess: false }).warnings.find(x => x.code === "FRIENDLY_BEAM_OBSTRUCTION");
  assert.equal(boundary.lane, "current-boundary-only"); assert.match(boundary.message, /preview_draft forecasts when this lane clears/);
  const preview = S.preview(f.w, "a", command, { horizon: 30 });
  const warning = preview.warnings.find(x => x.code === "FRIENDLY_BEAM_OBSTRUCTION");
  assert.equal(warning.lane, "clears"); assert.equal(warning.obstructedAtStart, true);
  assert.ok(warning.clearAt > warning.lastObstructedAt && warning.clearAfterSeconds > 0 && warning.clearAfterSeconds < 30, JSON.stringify(warning));
  assert.ok(warning.separationKm.atClear > warning.separationKm.atFirstObstruction);
  assert.match(warning.message, /Lane predicted clear by t=/);
  assert.match(warning.assumptions, /constant velocity/); assert.match(warning.assumptions, /not a survival forecast/);
  const pair = preview.laneClearance.pairs[0];
  assert.deepEqual([pair.shooterId, pair.blockerId, pair.lane, pair.clearAt], [f.shooter.id, f.scout.id, "clears", warning.clearAt]);
  assert.match(preview.laneClearance.assumptions, /No enemy manoeuvre/);
  Object.assign(f.scout, { vx: f.shooter.vx || 0, vy: f.shooter.vy || 0 });
  const stuck = S.preview(f.w, "a", command, { horizon: 30 }).warnings.find(x => x.code === "FRIENDLY_BEAM_OBSTRUCTION");
  assert.notEqual(stuck.lane, "clears"); assert.equal(stuck.clearAt, null);
});
test("split previews forecast lane clearance and separation for the new child hull", () => {
  const f = fixture();
  Object.assign(f.track, { ownerId: f.shooter.id, origin: { observerId: f.shooter.id, trackId: f.track.id } });
  Object.assign(f.scout, { x: 200, y: 101 });
  f.scout.layerSegment++;
  replaceDeliveredContacts(f.w, "a", [f.track]);
  const drive = f.scout.inventory.find(m => m.type === "drive").id;
  const command = { reconfigure: [{ kind: "separate", shipId: f.scout.id, childId: "a-split", moduleIds: [drive] }],
    groups: [{ shipIds: [f.shooter.id], systems: { laser: { enabled: true, mode: "track", targetId: f.track.id } } },
      { shipIds: ["a-split"], flight: { mode: "burn", heading: Math.PI / 2, power: 1, duration: 60 } }] };
  const before = JSON.stringify(f.w), preview = S.preview(f.w, "a", command, { horizon: 60 });
  assert.equal(JSON.stringify(f.w), before);
  const pairs = preview.laneClearance.pairs, child = pairs.find(p => p.blockerId === "a-split"), parent = pairs.find(p => p.blockerId === f.scout.id);
  assert.equal(child.lane, "clears", JSON.stringify(pairs));
  assert.ok(child.clearAfterSeconds > 0 && child.clearAfterSeconds < 60 && child.separationKm.atClear > child.separationKm.atFirstObstruction);
  assert.equal(parent.clearAt, null, "the driveless parent stays in the line; the lane forecast says so");
});
