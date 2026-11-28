"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const B = require("../fleet-contact-bubbles.js"), F = require("../fleet-intelligence.js");
const S = require("../system-model.js"), C = require("../combat-model.js"), G = require("../game-model.js");
const Codec = require("../combat-checkpoint.js");
const hull = (id, x, side = "a", layer = 0) => ({ id, x, y: 0, vx: 0, vy: 0, side, layer,
  alive: true, inventory: [{ hp: 1 }] });
function graph(hulls) {
  const state = B.create();
  const settle = at => B.settle(state, hulls, at);
  settle(0);
  return { state, settle, groups: () => state.groups.map(g => g.members.map(i => state.ids[i])) };
}
function world(n = 3, version = 20) {
  const w = S.create(1573, 73, { rulesVersion: version });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? n : 1);
    for (const ship of plan.ships) ship.modules = { drive: 2, sensor: 1, laser: 1, warhead: 1 };
    S.deploy(w, side, plan);
  }
  for (const [i, h] of w.ships.entries()) {
    Object.assign(h, { layer: 2, x: i * 400000, y: 0, vx: 0, vy: 0 });
    h.flight = { mode: "coast" }; h.systems.laser.enabled = false; h.systems.sensor.mode = "off";
    delete h.receivedIntel;
  }
  delete w.contactBubbles;
  F.settleBubbles(w);
  return w;
}
const contact = (id = "known", observationId = 4294967297) => ({ id, observationId, kind: "track",
  layer: 2, x: 100, y: 0, vx: -1, vy: 0, epoch: 1, measurementEpoch: 1,
  receivedAt: 1, deliveredAt: 1.35, observations: 4, positionSigma: 2, velocitySigma: .1,
  sourceId: "a-1" });
test("detached validation retains the live bubble hysteresis and legal durations", () => {
  const { w, ship, wing } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "hysteresis");
  assert.equal(B.groupFor(w.contactBubbles, ship.id), B.groupFor(w.contactBubbles, wing.id));
  assert.deepEqual(S.commandLimits(w, "a").durations, [600]);
  assert.throws(() => S.validateCommands(w, "a", { duration: 60, groups: [] }, { assess: false }),
    e => e.issues?.[0]?.code === "FLYBY_WINDOW_REQUIRED");
  const detached = B.detach(w.contactBubbles), hulls = S.clone(w.ships);
  for (const hull of hulls) if (hull.side === "a") hull.layerSegment = (hull.layerSegment ?? 0) + 1;
  B.settle(detached, hulls, w.time);
  assert.notEqual(B.groupFor(detached, ship.id), B.groupFor(detached, wing.id));
  assert.equal(B.groupFor(w.contactBubbles, ship.id), B.groupFor(w.contactBubbles, wing.id));
});
test("detached command validation cannot split a bubble before its next half-second tick", () => {
  const { w, ship, wing } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "hysteresis");
  w.time = 3; wing.x = 179999.9; F.settleBubbles(w);
  const flyby = F.writableContact(F.ensure(wing), F.contactOf(wing, "flyby"));
  flyby.x = wing.x + 1000;
  F.storeContact(F.ensure(wing), flyby);
  w.time = 3.1; wing.x = 180000.1;
  assert.equal(B.groupFor(w.contactBubbles, ship.id), B.groupFor(w.contactBubbles, wing.id));
  assert.deepEqual(S.commandLimits(w, "a").durations, [600]);
  assert.throws(() => S.validateCommands(w, "a", { duration: 60, groups: [] }, { assess: false }),
    e => e.issues?.[0]?.code === "FLYBY_WINDOW_REQUIRED");
  w.time = 3.5;
  assert.deepEqual(S.commandLimits(w, "a").durations, [60, 600]);
});
test("a partial passive window never mutates an unrelated frozen ranged posterior", () => {
  const w = world(1), ship = w.ships[0], picture = F.ensure(ship);
  picture.contacts.known = contact();
  F.storeContact(picture, picture.contacts.known);
  const ranged = picture.contacts.known;
  w.time = 2;
  const data = { id: "scout", observationId: 100, sourceId: ship.id, kind: "bearing",
    channel: "scout", layer: 2, epoch: 1, receivedAt: 1, deliveredAt: 2,
    receiverX: ship.x, receiverY: ship.y, bearing: .2, bearingSigma: .001 };
  F.receive(w, ship, { id: data.observationId, kind: "contact", data, originId: ship.id,
    receiverLocal: true, observedAt: 1, sentAt: 1 });
  F.publishPassivePictures(w, S);
  assert.equal(picture.contacts.known, ranged);
  assert.equal(ranged._passiveSchedule, undefined);
  assert.equal(picture.contacts.scout.kind, "bearing");
});
test("joining strategic bubbles cross-fixes already-delivered passive rays without another sensor return", () => {
  const w = world(2), [main, probe] = w.ships;
  probe.x = 150001;
  w.time = 4;
  let observationId = 1;
  for (const ship of [main, probe]) {
    const id = C.allocateContactId(ship.id,
      ship.receiverIdentityCounters ||= { contacts: 0, observations: 0, scans: 0 });
    for (let i = 0; i < 8; i++) {
      const epoch = i * .5, data = { id, observationId: observationId++, sourceId: ship.id,
        kind: "bearing", channel: "scout", layer: 2, epoch, receivedAt: epoch, deliveredAt: w.time,
        receiverX: ship.x, receiverY: ship.y, bearing: Math.atan2(30000 + 3 * epoch, 50000 + 10 * epoch - ship.x),
        bearingSigma: .0001, angularResolution: .0003, angularSpread: 0 };
      F.receive(w, ship, { id: data.observationId, kind: "contact", data, originId: ship.id,
        receiverLocal: true, observedAt: epoch, sentAt: epoch });
    }
  }
  F.publishPassivePictures(w, S);
  assert.ok([main, probe].every(h => F.receiverContacts(h).every(q => q.kind === "bearing")));
  probe.x = 149999; w.time = 6.5;
  F.advance(w, S);
  assert.equal(F.ensure(main), F.ensure(probe));
  const fix = F.receiverContacts(main).find(q => q.channel === "passive-cross-fix");
  assert.equal(fix?.kind, "track");
  assert.equal(fix.crossFix.rayCount, 16);
  assert.equal(F.playerContact(fix, w.time).measurementEpoch, 3.5);
});
test("v20 expires unsupported pictures without expiring explicit targets or fresh evidence", () => {
  const w = world(1), ship = w.ships[0], picture = F.ensure(ship);
  ship.flight = { mode: "strike", targetId: "addressed" };
  for (const id of ["old", "addressed", "fresh"]) {
    const q = contact(id);
    if (id === "fresh") q.measurementEpoch = 181;
    picture.contacts[id] = q;
    w.intel.a.contacts.push({ ...q, ownerId: ship.id });
  }
  w.time = 181;
  F.advance(w, S);
  assert.ok(picture.contacts.old, "exact 180-second association endpoint is retained");
  w.time = 181.5;
  F.advance(w, S);
  assert.equal(picture.contacts.old, undefined);
  assert.ok(picture.contacts.addressed);
  assert.ok(picture.contacts.fresh);
  assert.deepEqual(w.intel.a.contacts.map(q => q.id), ["addressed", "fresh"]);
  const last = F.snapshot(ship).lastKnownContacts[0];
  assert.equal(last.id, "old");
  assert.equal(last.measurementEpoch, 1);
  assert.equal(last.reason, "unsupported-hypothesis");
  assert.equal(last.x, 100, "last-known coordinates are not a current prediction");
  picture.contactAliases.legacy = "old";
  const Play = require("../play-state.js"), Observation = require("../system-observation.cjs");
  const view = Play.commander(Observation.compact(S.observe(w, "a")));
  for (const id of ["old", "legacy"]) assert.throws(() => Play.inspect(view, { kind: "contact", id, shipId: ship.id, facet: "payload-risk" }),
    e => e.issues[0].code === "CONTACT_ADDRESS_STALE" && e.issues[0].evidenceAgeSeconds === 180.5);
});
test("v20 last-known summaries are bounded and merged IDs resolve only to the survivor", () => {
  const w = world(1), ship = w.ships[0], picture = F.ensure(ship);
  for (let i = 0; i < 70; i++) picture.contacts[`old-${i}`] = contact(`old-${i}`, i + 1);
  w.time = 182;
  F.advance(w, S);
  assert.equal(Object.keys(picture.contacts).length, 0);
  assert.equal(F.snapshot(ship).lastKnownContacts.length, 64);
  assert.equal(F.snapshot(ship).lastKnownContactsOmitted, 6);
  const first = F.snapshot(ship).lastKnownContacts;
  assert.equal(first, F.snapshot(ship).lastKnownContacts);
  assert.equal(first[0], picture.lastKnownContacts[0]);
  assert.throws(() => { first[0].x = 999; }, TypeError);
  assert.throws(() => { first.pop(); }, TypeError);
  picture.contacts.copy = contact("copy", 100);
  const survivor = { ...contact("survivor", 101), measurementEpoch: 182, epoch: 182, mergedFrom: ["copy"] };
  F.transmit(w, S, ship, "contact", survivor);
  assert.equal(picture.contacts.copy, undefined);
  assert.equal(F.resolveContactId(ship, "copy"), "survivor");
  assert.equal(F.snapshot(ship).lastKnownContacts.at(-1).mergedInto, "survivor");
  assert.notEqual(F.snapshot(ship).lastKnownContacts, first, "capped append invalidates even at the same length");
  assert.equal(first[0].id, "old-6");
  assert.equal(first.at(-1).id, "old-69");
  assert.equal(F.snapshot(ship).lastKnownContactsOmitted, 7);
  assert.ok(picture.contacts.survivor);
});
test("v20 strict join/drop boundaries, per-edge hysteresis and unrestricted chains in every layer", () => {
  for (const layer of [0, 1, 2]) {
    const a = hull("a", 0, "a", layer), b = hull("b", 150000, "a", layer), g = graph([b, a]);
    assert.equal(g.state.groups.length, 2);
    b.x--; g.settle(.5); assert.equal(g.state.groups.length, 1);
    b.x = 180000; g.settle(1); assert.equal(g.state.groups.length, 1);
    b.x++; g.settle(1.5); assert.equal(g.state.groups.length, 2);
    b.x = 160000; g.settle(2); assert.equal(g.state.groups.length, 2);
  }
  const hs = Array.from({ length: 10 }, (_, i) => hull(String(i), i * 149999));
  assert.equal(graph(hs).state.groups.length, 1);
});
test("three-way partition settles atomically; dead bridge, undeployed hulls and gateway severing", () => {
  const hs = [hull("a", 0), hull("b", 140000), hull("c", 280000), hull("d", 900000)];
  const g = graph(hs);
  assert.deepEqual(g.groups(), [["a", "b", "c"], ["d"]]);
  hs[1].x = 760000; hs[3].x = 620000;
  g.settle(.5);
  assert.deepEqual(g.groups(), [["a"], ["b", "d"], ["c"]]);
  hs[1].x = 140000; hs[3].x = 900000; g.settle(1);
  hs[1].inventory[0].hp = 0; g.settle(1.1);
  assert.deepEqual(g.groups(), [["a"], ["c"], ["d"]]);
  hs[1].inventory[0].hp = 1; hs[1].deployed = false; g.settle(1.2);
  assert.equal(g.state.groups.length, 3);
  hs[1].deployed = true; g.settle(1.3);
  hs[1].layer = 1; hs[1].layerSegment = 1; g.settle(1.4);
  assert.equal(g.state.groups.length, 4);
  hs[1].layer = 0; hs[1].x = 160000; hs[1].layerSegment++; g.settle(1.45);
  assert.deepEqual(g.groups(), [["a"], ["b", "c"], ["d"]], "old-layer hysteresis does not survive translation");
});
test("serial nearest-member light delivery follows its addressed hull after a split and drops on loss", () => {
  const w = world(3), [source, far, nearer] = w.ships;
  source.x = 0; far.x = 700000; nearer.x = 600000;
  w.time = 2; F.settleBubbles(w);
  const data = contact();
  F.transmit(w, S, source, "contact", data);
  const [delivery] = w.fleetRadio.pending;
  assert.equal(w.fleetRadio.pending.length, 1);
  assert.equal(delivery.receiverId, nearer.id);
  assert.equal(delivery.deliveredAt, 2 + 600000 / S.RULES.lightSpeed);
  nearer.x = 300000; w.time = 2.5; F.advance(w, S);
  assert.equal(Object.keys(nearer.receivedIntel.contacts).length, 0);
  w.time = delivery.deliveredAt; F.advance(w, S);
  assert.equal(nearer.receivedIntel.contacts.known.measurementEpoch, 1);
  assert.equal(Object.keys(far.receivedIntel.contacts).length, 0);
  assert.equal(nearer.receivedIntel.contacts.known.provenance.availableAt, delivery.deliveredAt);
  const w2 = world(2), [a, b] = w2.ships;
  w2.time = 2; F.transmit(w2, S, a, "contact", contact());
  b.inventory.forEach(m => { m.hp = 0; });
  w2.time = 100; F.advance(w2, S);
  assert.equal(w2.fleetRadio.pending.length, 0);
  assert.equal(Object.keys(b.receivedIntel.contacts).length, 0);
});
test("commander observations own one detached contact picture per bubble and per publication", () => {
  const w = world(3), [a, b, isolated] = w.ships;
  b.x = 100000; isolated.x = 900000; w.time = 2; F.settleBubbles(w);
  F.receive(w, a, { id: 4294967297, kind: "contact", data: contact(), originId: a.id });
  const first = S.observe(w, "a"), next = S.observe(w, "a");
  assert.equal(first.own[0].receivedIntel.contacts, first.own[1].receivedIntel.contacts);
  assert.notEqual(first.own[0].receivedIntel.contacts, first.own[2].receivedIntel.contacts);
  assert.notEqual(first.own[0].receivedIntel.contacts, a.receivedIntel.contacts);
  assert.deepEqual(first.own[0].receivedIntel.contacts, Object.fromEntries(
    Object.entries(a.receivedIntel.contacts).map(([id, c]) => [id, JSON.parse(JSON.stringify(F.playerContact(c, w.time)))])));
  const Play = require("../play-state.js"), Observation = require("../system-observation.cjs");
  const view = Play.commander(JSON.parse(JSON.stringify(Observation.compact(next))));
  assert.equal(view.own[0].receivedIntel.contacts, view.own[1].receivedIntel.contacts);
  assert.equal(view.own[1].receivedIntel.contacts.known.id, "known");
  assert.equal(view.own[2].receivedIntel.contacts.known, undefined);
  assert.deepEqual(Play.inspect(view, { kind: "contact", facet: "picture", shipId: b.id }).data.map(r => r.kind), ["track"]);
  first.own[0].receivedIntel.contacts.known.x = 999;
  assert.equal(a.receivedIntel.contacts.known.x, 100);
  assert.equal(next.own[0].receivedIntel.contacts.known.x, 100);
});
test("v20/v21 shared picture exposes each member's exact address to inspection and command ingress", () => {
  const Play = require("../play-state.js"), Observation = require("../system-observation.cjs");
  const Commands = require("../play-commands.js"), Typed = require("../closed-tool-schema.cjs");
  const tool = require("../order-tool-registry.cjs").planning().edit_actions;
  const inspectSchema = Typed.wire(Play.commanderInspectSchema("planning"));
  for (const version of [20, 21]) {
    const w = world(4, version), [representative, sensor, sensorless, isolated] = w.ships;
    for (const [i, ship] of [representative, sensor, sensorless].entries()) ship.x = i * 1000;
    isolated.x = 900000;
    sensorless.inventory = sensorless.inventory.filter(m => m.type !== "sensor");
    w.time = 2; F.settleBubbles(w);
    const data = { ...contact(), sourceId: sensor.id };
    F.receive(w, sensor, { id: data.observationId, kind: "contact", data, originId: sensor.id, observedAt: 1, sentAt: 1 });
    const observed = S.observe(w, "a"), compact = JSON.parse(JSON.stringify(Observation.compact(observed)));
    const view = Play.commander(compact);
    assert.equal(view.contacts.length, 1);
    assert.equal(view.own[0].receivedIntel.contacts, view.own[2].receivedIntel.contacts);
    assert.equal(view.contacts[0].ownerId, representative.id);
    const fleet = Play.fleetContacts(view)[0], fleetId = fleet.id;
    assert.equal(fleet.members.length, 1);
    assert.deepEqual(fleet.receivers, [representative.id, sensor.id, sensorless.id]);
    assert.deepEqual(fleet.designationTargets, [representative, sensor, sensorless].map(s => [s.id, "known"]));
    const addresses = Play.inspect(view, { kind: "contact", id: fleetId, facet: "addresses" }).data;
    assert.deepEqual(addresses.map(a => a.receiverId), [representative.id, sensor.id, sensorless.id]);
    assert.equal(Play.contactLookup(view, fleetId).rows.length, 3);
    for (const ship of [representative, sensor, sensorless]) {
      const address = `receiver:${JSON.stringify([ship.id, "known"])}`;
      const lookup = Play.inspect(view, { kind: "contact", id: fleetId, shipId: ship.id, facet: "lookup" }).data.rows[0];
      assert.equal(lookup.address, address);
      assert.equal(lookup.evidence.ageSeconds, 1);
      const exact = Play.inspect(view, Typed.validate({ kind: "contact", id: address, facet: "full" },
        inspectSchema, { tool: "inspect" }));
      assert.equal(exact.data[0].id, "known");
      assert.equal(exact.address.receiverId, ship.id);
      if (ship !== representative) assert.equal(exact.data[0].receiverId, ship.id);
      assert.equal(Play.resolveReceiverContact(view, address, ship.id).contact.id, "known");
      const action = tool.decode({ snapshotId: "test", changes: [{ hulls: [ship.id],
        actions: [{ action: "strike", contactId: address, horizon: 60 }] }] });
      const input = Commands.compose({ phase: "orders", command: {} }, action.steps[0], compact).command;
      const declared = Play.resolveReceiverDesignations(view, input);
      assert.deepEqual(declared.unresolved, []);
      assert.equal(declared.command.groups[0].flight.contactId, "known");
      const result = S.validateCommands(w, "a", input, { assess: false });
      assert.equal(result.valid, true);
      assert.equal(result.contactResolutions.find(r => r.from === address).to, "known");
      const source = result.targetSources.find(row => row.shipId === ship.id);
      assert.equal(source.contactId, "known");
      assert.equal(source.originId, sensor.id);
      assert.equal(source.evidenceAge, 1);
      assert.equal(source.source, ship === sensor ? "own" : "relayed");
      if (ship === sensorless) {
        S.applyCommands(w, "a", input, { assess: false });
        assert.equal(ship.flight.contactId, "known");
      }
    }
    const sensorAddress = `receiver:${JSON.stringify([sensor.id, "known"])}`;
    const cue = { groups: [{ shipIds: [sensor.id], systems: { sensor: { mode: "track", targetId: sensorAddress } } }] };
    assert.equal(Play.resolveReceiverDesignations(view, cue).command.groups[0].systems.sensor.targetId, "known");
    assert.equal(S.validateCommands(w, "a", cue, { assess: false }).contactResolutions[0].to, "known");
    const matrix = Play.inspect(view, { kind: "contact", id: fleetId, shipId: sensorless.id, facet: "fire-control" }).data.rows;
    assert.ok(matrix.some(row => row.localId === "known" && row.evidence.originId === sensor.id &&
      row.evidence.source === "relayed" && row.evidence.observedAt === 1));
    const wrong = `receiver:${JSON.stringify([isolated.id, "known"])}`;
    assert.equal(Play.resolveReceiverContact(view, wrong, isolated.id).contact, null);
    assert.throws(() => Play.inspect(view, { kind: "contact", id: wrong, facet: "full" }),
      e => e.issues[0].code === "CONTACT_ADDRESS_UNAVAILABLE");
    const payload = (picture, id = "known", shipId = sensorless.id) =>
      Play.inspect(picture, { kind: "contact", id, facet: "payload-risk", ...(shipId ? { shipId } : {}) });
    assert.deepEqual(payload(view, "known", sensor.id).assessment, { status: "no-qualifying-risk",
      receiverId: sensor.id, contactId: "known", evidenceAgeSeconds: 1 });
    assert.equal(payload(view, fleetId).assessment.contactId, "known");
    assert.equal(payload(view, `receiver:${JSON.stringify([sensorless.id, "known"])}`, null).assessment.receiverId, sensorless.id);
    assert.throws(() => payload(view, wrong, null), e => e.issues[0].code === "CONTACT_ADDRESS_UNAVAILABLE");
    assert.throws(() => payload(view, wrong, sensor.id), e => e.issues[0].path === "shipId");
    assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [isolated.id],
      flight: { mode: "strike", contactId: wrong, horizon: 60 } }] }, { assess: false }),
      e => e.issues[0].code === "CONTACT_ADDRESS_UNAVAILABLE");
    assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [sensor.id],
      flight: { mode: "strike", contactId: `receiver:${JSON.stringify([representative.id, "known"])}`, horizon: 60 } }] },
    { assess: false }), e => e.issues[0].code === "CONTACT_ADDRESS_UNAVAILABLE");
    assert.equal(Play.resolveReceiverDesignations(view, { groups: [{ shipIds: [sensor.id],
      flight: { mode: "strike", contactId: wrong } }] }).unresolved[0].code, "CONTACT_RECEIVER_MISMATCH");

    const stale = Play.commander({ ...compact, time: 200 });
    const staleRow = Play.contactLookup(stale, "known", sensorless.id).rows[0];
    assert.equal(staleRow.evidence.ageSeconds, 199);
    assert.equal(staleRow.evidence.status, "stale");
    assert.equal(payload(Play.commander({ ...compact, time: 32 })).assessment.status, "no-qualifying-risk");
    assert.throws(() => payload(stale), e => e.issues[0].code === "CONTACT_ADDRESS_STALE" && e.issues[0].evidenceAgeSeconds === 199);
    const readiness = require("../system-intercept.js").strikeReadiness(sensorless, sensorless.flight, 200,
      S.guidanceContacts(w, sensorless), S.interceptAPI(w));
    assert.ok(readiness.reasons.includes("track-too-old"));
    const future = structuredClone(compact);
    future.contacts[0].deliveredAt = 3;
    assert.equal(Play.resolveReceiverContact(Play.commander(future), "known", sensorless.id).contact, null);
    assert.throws(() => payload(Play.commander(future)), e => e.issues[0].code === "CONTACT_ADDRESS_UNAVAILABLE");
    const wrongLayer = structuredClone(compact);
    wrongLayer.own.find(s => s.id === sensorless.id).layer = 1;
    assert.equal(Play.resolveReceiverContact(Play.commander(wrongLayer), "known", sensorless.id).contact, null);
    assert.throws(() => payload(Play.commander(wrongLayer)), e => e.issues[0].code === "CONTACT_ADDRESS_UNAVAILABLE");

    const picture = F.ensure(sensor), first = F.writableContact(picture, picture.contacts.known);
    first.mergedFrom = ["old"]; F.storeContact(picture, first);
    picture.contactAliases.legacy = "known";
    const aliasedView = Play.commander(Observation.compact(S.observe(w, "a")));
    assert.equal(payload(aliasedView, "old").assessment.contactId, "known");
    assert.equal(payload(aliasedView, "legacy").assessment.contactId, "known");
    picture.contacts.other = { ...first, id: "other", origin: { observerId: sensor.id, trackId: "other" },
      observationId: data.observationId + 1, mergedFrom: ["old"] };
    F.storeContact(picture, picture.contacts.other);
    picture.contactAliases.conflict = null;
    const ambiguousView = Play.commander(Observation.compact(S.observe(w, "a")));
    const old = `receiver:${JSON.stringify([sensorless.id, "old"])}`;
    assert.equal(Play.resolveReceiverContact(ambiguousView, old, sensorless.id).via, "ambiguous-delivered-alias");
    assert.throws(() => payload(ambiguousView, old, null), e => e.issues[0].code === "CONTACT_ADDRESS_AMBIGUOUS" &&
      e.issues[0].alternatives.length === 2);
    assert.throws(() => payload(ambiguousView, "conflict"), e => e.issues[0].code === "CONTACT_ADDRESS_AMBIGUOUS");
    assert.equal(Play.resolveReceiverContact(ambiguousView,
      `receiver:${JSON.stringify([sensorless.id, "known"])}`, sensorless.id).contact.id, "known");
    assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [sensorless.id],
      flight: { mode: "strike", contactId: old, horizon: 60 } }] }, { assess: false }),
    e => e.issues[0].code === "CONTACT_ADDRESS_AMBIGUOUS");

    representative.x = 500000; w.time = 2.5; F.settleBubbles(w);
    const changed = Play.commander(Observation.compact(S.observe(w, "a")));
    assert.equal(changed.own.find(s => s.id === sensorless.id).contactPictureOwnerId, sensor.id);
    assert.equal(Play.resolveReceiverContact(changed, `receiver:${JSON.stringify([sensorless.id, "known"])}`, sensorless.id).contact.id, "known");
    assert.equal(Play.contactLookup(changed, "known", sensorless.id).rows[0].evidence.ageSeconds, 1.5);
    sensorless.x = 2000000; w.time = 3; F.settleBubbles(w);
    delete F.ensure(sensorless).contacts.known;
    const split = Play.commander(Observation.compact(S.observe(w, "a")));
    const address = `receiver:${JSON.stringify([sensorless.id, "known"])}`;
    assert.equal(Play.resolveReceiverContact(split, address, sensorless.id).contact, null);
    assert.throws(() => payload(split, address, null), e => e.issues[0].code === "CONTACT_ADDRESS_UNAVAILABLE");
    assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [sensorless.id],
      flight: { mode: "strike", contactId: address, horizon: 60 } }] }, { assess: false }),
    e => e.issues[0].code === "CONTACT_ADDRESS_UNAVAILABLE");
  }
});
test("receiver payload risk never substitutes fresher qualifying evidence from another bubble", () => {
  const Play = require("../play-state.js"), Observation = require("../system-observation.cjs");
  const { deliverContact } = require("./helpers/delivered-contact.cjs");
  const w = world(3, 21), [owner, acting, isolated] = w.ships;
  [owner.x, acting.x, isolated.x] = [0, 1000, 900000];
  w.time = 240;
  const delivered = { ...contact(), epoch: 240, x: 400, vx: -10, receivedAt: 239.75, deliveredAt: 240 };
  deliverContact(w, { ...delivered, ownerId: owner.id, measurementEpoch: 239 });
  deliverContact(w, { ...delivered, id: "other-report", ownerId: isolated.id, measurementEpoch: 239.5,
    bands: { warhead: { state: "present", confidence: .9, epoch: 239.5 } } });
  const view = Play.commander(Observation.compact(S.observe(w, "a")));
  assert.equal(Play.fleetContacts(view).length, 1, "the two observations share lineage at fleet scope");
  const inspect = (id, shipId) => Play.inspect(view, { kind: "contact", id, shipId, facet: "payload-risk" });
  assert.equal(inspect("known", acting.id).assessment.status, "no-qualifying-risk");
  assert.throws(() => inspect("other-report", acting.id), e => e.issues[0].code === "CONTACT_ADDRESS_UNAVAILABLE");
  const risk = inspect("other-report", isolated.id);
  assert.equal(risk.assessment.status, "qualifying-risk");
  assert.ok(risk.data.some(row => row.exposed.shipId === owner.id), "risk still estimates fleet exposure");
  const canonical = F.writableContact(F.ensure(owner), F.ensure(owner).contacts.known);
  canonical.bands = { warhead: { state: "weak", confidence: .2, epoch: 239 } };
  F.storeContact(F.ensure(owner), canonical);
  const updated = Play.commander(Observation.compact(S.observe(w, "a")));
  const local = Play.inspect(updated, { kind: "contact", id: "known", shipId: acting.id, facet: "payload-risk" });
  assert.equal(local.assessment.status, "qualifying-risk");
  assert.ok(local.data.every(row => row.contactId === "known" && row.evidence.warhead.state === "weak"));
});
test("merge deduplicates copied observations, preserves age/uncertainty and remaps standing targets; split copies", () => {
  const w = world(3), [a, b, c] = w.ships;
  const data = contact();
  w.time = 2;
  for (const h of [a, b]) F.receive(w, h, { id: data.observationId, kind: "contact", data: { ...data },
    originId: a.id, observedAt: 1, sentAt: 1.35 });
  const other = { ...contact("other", 8589934593), x: 9000 };
  F.receive(w, c, { id: other.observationId, kind: "contact", data: other, originId: c.id });
  b.x = 140000; c.x = 280000; w.time = 2.5; F.advance(w, S);
  assert.equal(a.receivedIntel.contacts, b.receivedIntel.contacts);
  assert.equal(b.receivedIntel.contacts, c.receivedIntel.contacts);
  assert.equal(Object.keys(a.receivedIntel.contacts).length, 2);
  assert.equal(a.receivedIntel.contacts.known.observations, 4);
  assert.equal(a.receivedIntel.contacts.known.measurementEpoch, 1);
  assert.equal(a.receivedIntel.contacts.known.positionSigma, 2);
  c.x = 900000; w.time = 3; F.advance(w, S);
  assert.notEqual(a.receivedIntel.contacts, c.receivedIntel.contacts);
  assert.deepEqual(a.receivedIntel.contacts, c.receivedIntel.contacts);
  assert.throws(() => { c.receivedIntel.contacts.known.positionSigma = 10; }, TypeError);
  F.writableContact(F.ensure(c), c.receivedIntel.contacts.known).positionSigma = 10;
  assert.equal(c.receivedIntel.contacts.known.positionSigma, 10);
  assert.equal(a.receivedIntel.contacts.known.positionSigma, 2);
  c.receivedIntel.contacts.alias = { ...data, id: "alias" };
  c.flight = { mode: "strike", contactId: "alias" };
  c.x = 280000; w.time = 3.5; F.advance(w, S);
  assert.equal(F.resolveContactId(c, "alias"), "known");
  assert.ok(S.guidanceContacts(w, c).some(q => q.id === "known" && q.aliases.includes("alias")));
});
test("targeted captain messages enter the recipient's bubble through its nearest member", () => {
  const w = world(3), [source, far, near] = w.ships;
  source.x = 0; far.x = 700000; near.x = 600000; w.time = 2; F.settleBubbles(w);
  F.transmit(w, S, source, "message", { from: source.id, to: far.id, text: "Hold", epoch: 2 }, [far.id]);
  assert.equal(w.fleetRadio.pending.length, 1);
  assert.equal(w.fleetRadio.pending[0].receiverId, near.id);
  w.time = w.fleetRadio.pending[0].deliveredAt; F.advance(w, S);
  assert.equal(F.snapshot(far).messages[0].to, far.id);
});
test("conflicting split-child remaps clear an old target rather than choosing an unrelated hypothesis", () => {
  const w = world(2), [a, b] = w.ships;
  F.receive(w, a, { id: 1, kind: "contact", data: contact("one", 1), originId: a.id });
  F.receive(w, b, { id: 2, kind: "contact", data: { ...contact("two", 2), x: 90000 }, originId: b.id });
  a.receivedIntel.contactAliases.old = "one"; b.receivedIntel.contactAliases.old = "two";
  b.x = 100; w.time = 2; F.settleBubbles(w);
  assert.equal(F.resolveContactId(a, "old"), null);
  assert.equal(F.resolveContactId(b, "old"), null);
  assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [a.id],
    systems: { laser: { enabled: true, mode: "track", targetId: "old" } } }] }), error =>
    error.code === "INVALID_COMMAND" && error.issues.some(issue => issue.code === "CONTACT_ALIAS_AMBIGUOUS"));
  const contacts = ["one", "two"].map((id, i) => ({ ...contact(id, i + 1), ownerId: "r", layer: 0,
    origin: { observerId: "r", trackId: id }, aliases: ["old"], deliveredAt: 1 }));
  const merged = C.mergeDeliveredContacts({ id: "r" }, [], contacts, 2);
  assert.equal(merged.length, 2);
  assert.equal(C.resolveDeliveredContact({ id: "r" }, "old", merged, 2), undefined);
});
test("bubble copy restores checkpoint ownership; commander and captain views do not expose opposing topology", () => {
  const w = world(3), [a, b] = w.ships;
  b.x = 100; w.time = 2; F.settleBubbles(w);
  F.receive(w, a, { id: 1, kind: "contact", data: contact(), originId: a.id });
  const restored = S.clone(w); F.settleBubbles(restored);
  const [ra, rb] = restored.ships;
  assert.equal(ra.receivedIntel.contacts, rb.receivedIntel.contacts);
  assert.deepEqual(restored.contactBubbles.edges, w.contactBubbles.edges);
  assert.equal(F.snapshot(rb).contacts[0].measurementEpoch, 1);
  const before = S.observe(w, "a");
  const enemy = w.ships.find(h => h.side === "b");
  const extra = S.clone(enemy); extra.id = "hidden-extra"; extra.x += 500000; w.ships.push(extra);
  F.settleBubbles(w);
  assert.deepEqual(S.observe(w, "a"), before);
  assert.equal(JSON.stringify(before).includes("contactBubbles"), false);
  assert.equal(S.create(1, 2).rulesVersion, 20);
  assert.equal(S.create(1, 2, { rulesVersion: 19 }).rulesVersion, 19);
});
test("shared ranged evidence arms and qualifies fire using each hull's own geometry", () => {
  const w = world(2), [near, far] = w.ships;
  Object.assign(far, { x: 0, y: 3000 }); w.time = 2; F.settleBubbles(w);
  F.receive(w, near, { id: 4294967297, kind: "contact", data: contact(), originId: near.id });
  const I = require("../system-intercept.js"), api = S.interceptAPI(w);
  for (const ship of [near, far]) {
    const contacts = S.guidanceContacts(w, ship), target = contacts[0];
    assert.equal(target.ownerId, ship.id);
    ship.interceptPlan = { status: "found", startedAt: 0, completionKind: "fuse-range",
      completionRange: 1, execution: {} };
    I.update(ship, { mode: "strike", contactId: target.id, armRange: 100, fuseRadius: 1 }, 2, contacts, api);
    const forecast = S.observedFireControl(w, ship, target, contacts);
    assert.equal(forecast.reasons.includes("pulse-reach"), ship === far);
  }
  assert.equal(near.interceptPlan.execution.arming.armedAt, 2);
  assert.equal(far.interceptPlan.execution.arming.armedAt, null);
  assert.ok(S.guidanceContacts(w, near).every(c => !Object.hasOwn(c, "hostileConfidence")),
    "shared ranged contacts carry no inferred intent score");
});
function battleConfig() {
  const fleet = id => ({ id, name: id, budgetPoints: 30, reportLink: "em",
    units: [{ id, modules: { sensor: 1, laser: 1 }, doctrine: "coast", offset: { x: 0, y: 0 },
      approachAngle: 0, objective: true }] });
  const c = C.createFairScenario(fleet("a"), fleet("b"), { duration: 60, attackBudgetPoints: 30 });
  Object.assign(c, { rulesVersion: 20, spectralLaw: "discrete-kind-v1", moduleGroups: true, mu: 0, centralRadius: 0,
    dt: .05, sampleInterval: .5, c: 299792.458, maxSpeed: 600, signalScale: 2000000,
    hitThreshold: 0, laserPower: .001, delayNoise: 0 });
  for (const [i, h] of c.bodies.entries()) {
    Object.assign(h, { x: 4000000 + i * 300, y: 0, vx: 0, vy: 0,
      controller: { type: "coast", cadence: .05, parameters: {} }, orders: G.defaultOrders() });
    Object.assign(h.orders.sensor, { mode: "fixed", width: Math.PI * 2, active: true });
    h.orders.laser.enabled = false;
  }
  const ally = B.copy(c.bodies[0]); ally.id = "ally"; ally.x -= 100;
  ally.modules.forEach((m, i) => { m.id = `ally-${i}`; });
  ally.orders.sensor.enabled = false; ally.orders.sensor.mode = "off";
  c.bodies.push(ally);
  c.resourceLedger.defender.spentPoints *= 2; c.resourceLedger.defender.budgetPoints *= 2;
  c.resourceLedger.defender.unspentPoints *= 2;
  const Physical = require("../module-physics.js");
  for (const body of c.bodies) {
    Physical.allocate(body.modules);
    Object.assign(body, { hullMass: Physical.structureMass(body.modules),
      radius: Physical.radius(body.modules), signature: Physical.signature(body.modules) });
  }
  return c;
}
test("physical sensor feeds a single bubble tracker; integer dedup and cold restore retain identical execution", async t => {
  const c = battleConfig(), run = C.createInteractiveRun(c, { retainContacts: true });
  t.after(() => run.close());
  await run.start(); const out = await run.advance({}, 2);
  const saved = Codec.unpack(run.checkpoint().state, v => ({ checkpoint: () => v }));
  const own = saved.observers.get(c.bodies[0].id), ally = saved.observers.get("ally");
  assert.equal(own.contacts, ally.contacts);
  assert.equal(own.seen, ally.seen);
  assert.ok(own.contacts.length);
  assert.ok([...own.seen.keys()].every(Number.isSafeInteger));
  assert.ok(out.frame.contacts.some(q => q.ownerId === "ally"));
  const checkpoint = JSON.parse(JSON.stringify(run.checkpoint()));
  const restored = C.createInteractiveRun(c, { retainContacts: true, restoreCheckpoint: checkpoint });
  t.after(() => restored.close()); await restored.start();
  assert.deepEqual(await restored.advance({}, 1), await run.advance({}, 1));
});
test("native contact reports use processing-ready plus nearest destination member light time", async t => {
  const c = battleConfig(), ally = c.bodies.find(b => b.id === "ally");
  ally.x += 600100;
  const runner = C.createInteractiveRun(c, { retainContacts: true }); t.after(() => runner.close());
  await runner.start(); await runner.advance({}, 1);
  const state = Codec.unpack(runner.checkpoint().state, v => ({ checkpoint: () => v }));
  const reports = state.pending.filter(m => m.receiverId === "ally" && m.sentAt !== undefined);
  assert.ok(reports.length);
  for (const m of reports)
    assert.ok(Math.abs(m.deliveredAt - m.sentAt - 600000 / c.c) < 1e-10);
  assert.equal(state.observers.get("ally").contacts.length, 0);
  const out = await runner.advance({}, 3);
  assert.ok(out.frame.contacts.some(q => q.ownerId === "ally"));
});
test("native pointing scopes a shared bubble cue to the member issuing the order", async t => {
  const c = battleConfig(), run = C.createInteractiveRun(c, { retainContacts: true });
  t.after(() => run.close());
  await run.start();
  const initial = await run.advance({}, 2);
  const shown = initial.frame.contacts.find(q => q.ownerId === "ally" && q.kind === "track");
  assert.ok(shown);
  const ally = c.bodies.find(b => b.id === "ally");
  const result = await run.advance({ ally: { ...ally.orders, sensor: { ...ally.orders.sensor,
    mode: "track", targetId: shown.id, heading: 1.2, width: .1, active: true } } }, .5);
  const window = result.frame.windows.find(q => q.ownerId === "ally" && q.kind === "targeter");
  assert.ok(Math.abs(window.heading) < .001);
  assert.equal(window.width, .1);
  assert.ok(!result.events.some(e => e.type === "target-unresolved" && e.actorId === "ally"));
});

test("observation origin words count only the origin's own side, never opposing hulls", () => {
  const sideOf = id => id.startsWith("own") ? "a" : "b";
  const words = ids => { const t = { ids }; return ids.filter(id => sideOf(id) === "a").map(id => B.originWord(t, ids.indexOf(id), sideOf)); };
  const lone = words(["own-1", "own-2", "own-3"]);
  assert.deepEqual(lone, [1, 2, 3]);
  assert.deepEqual(words(["e-0", "own-1", "e-1", "e-2", "own-2", "e-3", "own-3"]), lone);
  assert.deepEqual(words(["e-0", "e-1", "own-1", "own-2", "own-3"]), lone);
  const w = world(2), ownIds = w.ships.filter(h => h.side === "a").map(h => h.id);
  const id = B.observationId(w.contactBubbles, ownIds[1], id => w.ships.find(h => h.id === id)?.side);
  assert.equal(Math.floor(id / 4294967296), 2);
  assert.throws(() => B.originWord({ ids: ["ghost"] }, 0, () => undefined), /no side/);
});
test("bubble members share one frozen published contact list; updates replace records copy-on-write", () => {
  const w = world(3), [a, b, isolated] = w.ships, enemy = w.ships.find(h => h.side === "b");
  b.x = 100000; isolated.x = 900000; w.time = 2; F.settleBubbles(w);
  F.receive(w, a, { id: 4294967297, kind: "contact", data: contact(), originId: a.id });
  const first = F.snapshot(a), peer = F.snapshot(b);
  assert.equal(peer.contacts, first.contacts, "one published list per bubble");
  assert.equal(F.snapshot(a).contacts, first.contacts, "unchanged picture republishes the same list");
  const old = first.contacts[0];
  assert.ok(Object.isFrozen(first.contacts) && Object.isFrozen(old) && Object.isFrozen(old.provenance ?? {}));
  assert.throws(() => { old.x = 999; }, TypeError);
  assert.throws(() => { first.contacts.push({}); }, TypeError);
  assert.equal(F.snapshot(isolated).contacts.length, 0);
  assert.equal(F.snapshot(enemy).contacts.length, 0);
  w.time = 3;
  F.receive(w, b, { id: 4294967298, kind: "contact", originId: b.id,
    data: { ...contact("known", 4294967298), x: 200, epoch: 2, measurementEpoch: 2, receivedAt: 2 } });
  const next = F.snapshot(a);
  assert.notEqual(next.contacts, first.contacts);
  assert.equal(next.contacts, F.snapshot(b).contacts);
  assert.equal(next.contacts[0].x, 200);
  assert.equal(old.x, 100, "a published record never changes after an update");
  assert.equal(first.contacts[0], old);
  // Writers thaw a private copy installed in the picture, then store it frozen again.
  const picture = F.ensure(a), stored = picture.contacts.known, copy = F.writableContact(picture, stored);
  assert.notEqual(copy, stored);
  assert.equal(picture.contacts.known, copy);
  copy.positionSigma = 7;
  assert.equal(stored.positionSigma, 2);
  F.storeContact(picture, copy);
  assert.ok(Object.isFrozen(picture.contacts.known));
  assert.equal(F.snapshot(b).contacts[0].positionSigma, 7);
  assert.equal(next.contacts[0].positionSigma, 2);
});
test("bubble merges thaw private copies and never edit records already published", () => {
  const w = world(3), [a, b, c] = w.ships;
  b.x = 100000; c.x = 900000; w.time = 2; F.settleBubbles(w);
  const data = contact();
  for (const h of [a, c]) F.receive(w, h, { id: data.observationId, kind: "contact", data: { ...data },
    originId: a.id, observedAt: 1, sentAt: 1.35 });
  F.receive(w, c, { id: 8589934593, kind: "contact", data: { ...contact("other", 8589934593), x: 9000 }, originId: c.id });
  const left = F.snapshot(a), right = F.snapshot(c), before = JSON.stringify([left, right]);
  c.x = 200000; w.time = 2.5; F.advance(w, S);
  const merged = F.snapshot(a);
  assert.equal(merged.contacts, F.snapshot(c).contacts);
  assert.deepEqual(merged.contacts.map(q => q.id).sort(), ["known", "other"]);
  for (const q of merged.contacts) assert.ok(Object.isFrozen(q));
  assert.equal(JSON.stringify([left, right]), before, "earlier publications are unchanged by the merge");
});
test("captain observations copy shared contact records before receiver-local edits", () => {
  const Captains = require("../captain-model.js"), w = world(2), [a, b] = w.ships;
  b.x = 100000; w.time = 2; F.settleBubbles(w);
  F.receive(w, a, { id: 4294967297, kind: "contact", data: contact(), originId: a.id });
  const shared = F.snapshot(a).contacts[0];
  for (const ship of [a, b]) {
    const view = Captains.observation(w, S, ship, null);
    const local = view.contacts.find(q => q.id === "known");
    assert.ok(local && local !== shared && !Object.isFrozen(local));
    local.x = 999; local.fireControl = { ready: true };
  }
  assert.equal(shared.x, 100);
  assert.equal(F.snapshot(b).contacts[0], shared);
});
