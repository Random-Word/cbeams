"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), F = require("../fleet-intelligence.js"), P = require("../play-state.js");
function fixture(rulesVersion = 19) {
  const w = S.create(1573, 12, { rulesVersion });
  const plan = S.initialPlan("a", w.entryBearings.a, w.arrival);
  plan.ships = plan.ships.slice(0, 3);
  S.deploy(w, "a", plan);
  S.deploy(w, "b", S.initialPlan("b", w.entryBearings.b, w.arrival));
  w.ships = w.ships.filter(s => s.side === "a");
  for (const ship of w.ships) Object.assign(ship, { layer: 0, x: 0, y: 0, vx: 0, vy: 0, nextFleetReport: Infinity });
  return w;
}
function track(observer, epoch = 0, id = "track-a-11") {
  return { id, ownerId: observer.id, kind: "track", layer: 0, scanId: `scan-${epoch}`,
    bearing: 0, bearingSigma: .001, x: 1000 + epoch, y: 0, vx: 1, vy: 0,
    epoch, receivedAt: epoch, deliveredAt: epoch, positionSigma: 1 };
}
function local(w, observer, n) {
  const data = track(observer, w.time);
  delete data.id;
  w.pendingReports = [{ type: "contact", side: "a", availableAt: w.time,
    data: { ...data, observerId: observer.id, scanId: `local-${n}` } }];
  S.deliver(w);
}
function current(w, observer) {
  return S.observe(w, "a").contacts.filter(c => c.ownerId === observer.id);
}
test("operation replacement preserves site-ledger identity while admitting immutable fresh receiver evidence", () => {
  const w = fixture(20), source = w.ships[0];
  const deliver = activity => {
    w.pendingReports = [{ type: "operation", side: "a", availableAt: w.time,
      data: { observerId: source.id, bodyId: "planet-1", receivedAt: w.time, activity } }];
    S.deliver(w);
  };
  deliver("started");
  const first = w.intel.a.operations[0], receiver = F.snapshot(source);
  assert.throws(() => { first.activity = "changed"; }, TypeError);
  w.time = 1; deliver("continued");
  const next = w.intel.a.operations[0];
  assert.notEqual(first, next);
  assert.equal(next.observationId, first.observationId);
  assert.equal(next.activity, "continued");
  assert.equal(first.activity, "started");
  assert.notEqual(F.snapshot(source).operations[0].observationId, receiver.operations[0].observationId);
  assert.equal(F.snapshot(source).operations[0].provenance.observedAt, 1);
});
for (const rulesVersion of [19, 20]) {
  test(`rules${rulesVersion} distinct same-epoch observations survive while copied deliveries never freshen them`, () => {
    const w = fixture(rulesVersion), [source, receiver] = w.ships;
    const rays = [1, 2].map(n => ({ observerId: source.id, apertureId: `${source.id}:sensor-${n}`,
      receivedAt: 0, x: 0, y: 0, layer: 0, anchored: false, bearing: .5, sigma: .001,
      spectrum: 0, spectrumSigma: .1 }));
    for (const ray of rays) F.transmit(w, S, source, "beacon", ray, [receiver.id]);
    w.time = 1; F.advance(w, S);
    const initial = F.snapshot(receiver).bearings;
    assert.equal(initial.length, 2);
    assert.ok(rays.every(ray => Number.isSafeInteger(ray.observationId)));
    assert.notEqual(rays[0].observationId, rays[1].observationId);
    const provenance = structuredClone(initial.map(ray => ray.provenance));
    w.time = 10;
    F.transmit(w, S, source, "beacon", { ...rays[0] }, [receiver.id]);
    F.advance(w, S);
    assert.equal(F.receive(w, receiver, { id: "another-path", kind: "beacon", originId: source.id,
      observedAt: 0, sentAt: 10, data: { ...rays[0] } }), false);
    const after = F.snapshot(receiver).bearings;
    assert.equal(after.length, 2);
    assert.deepEqual(after.map(ray => ray.provenance), provenance);
    assert.ok(after.every(ray => ray.receivedAt === 0));
  });
}
let metricsEnabled = false;
try { metricsEnabled = require("../dev-flags.cjs").devFlags.metrics; } catch {}
test("G38 first own measurement facts latch original epochs and range; relays and later updates cannot rewrite them",
  { skip: !metricsEnabled }, () => {
  const w = fixture(), [ship, ally] = w.ships;
  const receive = (receiver, kind, epoch, id, source = ship.id) => {
    w.time = epoch + .35;
    return F.receive(w, receiver, { id: `fact-${id}`, kind: "contact", originId: source, sentAt: epoch,
      receiverLocal: source === receiver.id, data: { ...track({ id: source }, epoch, id), kind,
        observerId: source, sourceId: source, sensorSourceId: source, observationId: `observation-${id}`,
        receiverX: 0, receiverY: 0, ...(kind === "bearing" ? { x: null, y: null } : {}) } });
  };
  receive(ship, "bearing", 61.1, "bearing");
  receive(ship, "track", 69, "fix");
  const first = structuredClone(F.snapshot(ship).experimentFacts);
  assert.equal(first.firstDetection.observedAt, 61.1);
  assert.equal(first.firstDetection.estimatedRangeKm, null);
  assert.equal(first.firstRangedFix.observedAt, 69);
  assert.equal(first.firstRangedFix.estimatedRangeKm, 1069);
  receive(ship, "track", 100, "later");
  const after = F.snapshot(ship).experimentFacts;
  assert.deepEqual({ ...after, contacts: first.contacts }, first, "hull-wide firsts never move");
  assert.deepEqual(after.contacts.later.firstRangedFix, { observedAt: 100, estimatedRangeKm: 1100, positionSigmaKm: 1, kind: "track" });
  receive(ship, "track", 120, "later");
  assert.equal(F.snapshot(ship).experimentFacts.contacts.later.firstRangedFix.observedAt, 100, "per-contact firsts latch too");
  receive(ship, "track", 130, "fix");
  assert.deepEqual(F.snapshot(ship).experimentFacts.contacts.fix, first.contacts.fix);
  receive(ally, "track", 101, "relay", ship.id);
  assert.equal(F.snapshot(ally).experimentFacts, undefined, "another hull's measurement is not this picket's own detection");
  for (let n = 0; n < 20; n++) receive(ship, "bearing", 200 + n, `crowd-${n}`);
  const capped = F.snapshot(ship).experimentFacts;
  assert.equal(Object.keys(capped.contacts).length, 16);
  assert.equal(capped.contactCapReachedAt, 213.35);
});
test("receiver snapshots accept sparse planning projections without inventing evidence or mutating input", () => {
  const ship = { id: "own", receivedIntel: { friendly: { ally: { id: "ally", epoch: 5 } } } };
  const before = structuredClone(ship);
  assert.deepEqual(F.snapshot(ship), { contacts: [], bearings: [], operations: [], messages: [],
    friendly: [{ id: "ally", epoch: 5 }], survey: {}, bearingHistoryLimitPerChannel: 1024 });
  assert.deepEqual(F.snapshot(ship, { reviewOnly: true }), { contacts: [], messages: [] });
  assert.deepEqual(ship, before);
});
test("receiver publication does not traverse hidden association originals or replaced friendly data", () => {
  const unreadable = new Proxy({}, { ownKeys() { assert.fail("Publication traversed an unused source."); } });
  const ship = { id: "own", receivedIntel: { friendly: unreadable,
    survey: { mobile: { originals: unreadable, tracks: [{ id: "delivered", epoch: 5 }] } } } };
  const view = F.snapshot(ship, { includeFriendly: false });
  assert.deepEqual(view.friendly, []);
  assert.deepEqual(view.survey, { mobile: { tracks: [{ id: "delivered", epoch: 5 }] } });
  assert.throws(() => { view.survey.mobile.tracks[0].epoch = 10; }, TypeError);
  assert.equal(ship.receivedIntel.survey.mobile.tracks[0].epoch, 5);
  assert.equal(ship.receivedIntel.survey.mobile.originals, unreadable);
});
test("relay ring keeps one origin and never refreshes old evidence", () => {
  const w = fixture(), [a, b, c] = w.ships;
  w.intel.a.contacts = [track(a)];
  F.transmit(w, S, a, "contact", F.contact(w.intel.a.contacts[0]), [b.id]);
  w.time = 2; F.advance(w, S);
  const first = F.snapshot(b).contacts[0], receipt = structuredClone(first.provenance);
  F.transmit(w, S, b, "contact", F.contact(first), [c.id]);
  w.time = 4; F.advance(w, S);
  const onward = F.snapshot(c).contacts[0];
  assert.deepEqual(onward.origin, { observerId: a.id, trackId: "track-a-11" });
  assert.equal(onward.id, first.id);
  F.transmit(w, S, c, "contact", F.contact(onward), [a.id, b.id]);
  w.time = 200; F.advance(w, S);
  for (const ship of w.ships) {
    assert.equal(Object.keys(ship.receivedIntel.contacts).length, 1);
    assert.equal(current(w, ship).length, 1);
    assert.ok(!current(w, ship)[0].id.includes(":report:"));
    assert.equal(current(w, ship)[0].evidenceAge, 200);
    assert.equal(current(w, ship)[0].status, "stale");
  }
  assert.deepEqual(F.snapshot(b).contacts[0].provenance, receipt);
  assert.equal(F.snapshot(b).contacts[0].deliveredAt, first.deliveredAt);
  const before = JSON.stringify(b.receivedIntel);
  F.receive(w, b, { id: "another-path", kind: "contact", originId: c.id, sentAt: 200,
    observedAt: 0, data: F.contact(onward) }, { at: 201, arrivedAt: 201 });
  assert.equal(JSON.stringify(b.receivedIntel), before);
  assert.equal(Object.keys(a.receivedIntel.seen).length, 1);
});
test("local association promotes a relay with lineage instead of rebroadcasting an alias", () => {
  const w = fixture(), [a, b] = w.ships;
  w.ships = [a, b];
  w.intel.a.contacts = [track(a)];
  F.transmit(w, S, a, "contact", F.contact(w.intel.a.contacts[0]));
  let alias, survivor;
  for (let n = 1; n <= 6; n++) {
    w.time = n * 2; F.advance(w, S);
    const observer = n % 2 ? b : a;
    if (n === 1) alias = current(w, b)[0].id;
    local(w, observer, n);
    const contacts = current(w, observer);
    assert.equal(contacts.length, 1, JSON.stringify({ n, contacts }));
    assert.equal(contacts[0].origin.observerId, observer.id);
    assert.ok(!contacts[0].id.startsWith("report:"));
    if (n === 1) survivor = contacts[0].id;
  }
  w.time += 2; F.advance(w, S);
  assert.equal(current(w, a).length, 1);
  assert.equal(current(w, b).length, 1);
  assert.equal(F.resolveContactId(b, alias), survivor);
  assert.equal(b.receivedIntel.retiredContacts[alias].supersededBy, survivor);
  assert.ok(current(w, b)[0].aliases.some(id => id.includes(a.id)));
  const command = { groups: [{ shipIds: [b.id], systems: { sensor: { mode: "track", targetId: alias } } }] };
  const validation = S.validateCommands(w, "a", command, { assess: false });
  assert.equal(validation.contactResolutions[0].to, survivor);
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(b.systems.sensor.targetId, survivor);
  assert.ok(w.events.some(e => e.type === "contact-target-resolved"));
  const view = P.commander(S.observe(w, "a"));
  const history = P.inspect(view, { kind: "contact", id: alias, facet: "history" });
  assert.ok(history.data.some(c => c.status === "retired" && c.id === alias));
  assert.ok(history.data.some(c => c.resolution?.to === survivor));
});
test("independent observers remain separate hypotheses; only explicit association creates lineage", () => {
  const w = fixture(), [a, b, c] = w.ships;
  for (const observer of [a, b]) F.transmit(w, S, observer, "contact", F.contact(track(observer)), [c.id]);
  w.time = 2; F.advance(w, S);
  assert.equal(current(w, c).length, 2);
  assert.deepEqual(new Set(current(w, c).map(c => c.origin.observerId)), new Set([a.id, b.id]));
  assert.ok(current(w, c).every(c => !c.lineage && c.status === "current"));
  const view = P.commander(S.observe(w, "a"));
  assert.equal(view.contacts.filter(q => q.ownerId === c.id).length, 2);
});
test("small contact remaps follow primary origin changes without a historical lineage graph", () => {
  const w = fixture(), ship = w.ships[0], origin = { observerId: ship.id, trackId: "local" };
  const survivor = { id: "survivor", origin };
  F.promoteContact(w, ship, null, survivor);
  assert.equal(ship.receivedIntel.originContacts[`${origin.observerId}\n${origin.trackId}`], survivor.id);
  origin.trackId = "changed";
  F.promoteContact(w, ship, null, survivor);
  assert.equal(ship.receivedIntel.originContacts[`${origin.observerId}\nchanged`], survivor.id);
  assert.equal(survivor.lineage, undefined);
});
test("commander and captain deduplicate stable origins and age raw support, not projected state or relay arrival", () => {
  const c = { id: "stable", ownerId: "a-1", kind: "track", epoch: 500, deliveredAt: 500,
    measurementEpoch: 1, origin: { observerId: "a-2", trackId: "origin" } };
  const commander = P.commander({ time: 500, own: [], contacts: [c, { ...c, x: 2 }] });
  const captain = P.captain({ time: 500, own: { id: "a-1" }, contacts: [c, { ...c, x: 2 }] });
  for (const view of [commander, captain]) {
    assert.equal(view.contacts.length, 1);
    assert.equal(view.contacts[0].evidenceAge, 499);
    assert.equal(view.contacts[0].status, "stale");
    const page = P.inspect(view, { kind: "contact", facet: "summary" });
    if (view.scope === "commander") {
      assert.equal(page.data.length, 0);
      assert.equal(page.counts.stale, 1);
      assert.equal(P.inspect(view, page.exactReceiverPages).data[0].measurementEpoch, 1);
    } else {
      assert.equal(page.data.length, 0);
      assert.equal(P.inspect(view, { kind: "contact", id: c.id, facet: "history" }).data[0].status, "stale");
    }
  }
  assert.equal(P.commander({ time: 181, contacts: [c] }).contacts.length, 0, "Future deliveries are unavailable.");
  const delivered = { ...c, epoch: 1, deliveredAt: 1 };
  assert.equal(P.commander({ time: 181, contacts: [delivered] }).contacts[0].status, "aging",
    "180 s-old support is retained but never labelled current");
  assert.equal(P.commander({ time: 11, contacts: [delivered] }).contacts[0].status, "current");
  assert.equal(P.commander({ time: 182, contacts: [delivered] }).contacts[0].status, "stale");
});
test("fleet picture deduplicates shared evidence, but exposes each receiver's own targeting ID", () => {
  const base = { kind: "track", layer: 0, x: 100, y: 0, vx: 0, vy: 0, epoch: 500,
    measurementEpoch: 499, observations: 3, positionSigma: 1, evidenceIds: ["same-raw-observation"], observationId: "same-raw-observation",
    weaponEvidence: { designationEligible: true, missing: [] } };
  const observation = { time: 500, phase: "planning", own: [{ id: "a-1", alive: true }, { id: "a-2", alive: true }],
    contacts: [{ ...base, id: "local-one", ownerId: "a-1" }, { ...base, id: "local-two", ownerId: "a-2" },
      { ...base, id: "independent", ownerId: "a-1", evidenceIds: ["different-return"], observationId: "different-return" },
      { ...base, id: "old", ownerId: "a-1", measurementEpoch: 1, evidenceIds: ["old-return"], observationId: "old-return" }] };
  const before = JSON.stringify(observation), view = P.commander(observation), page = P.inspect(view, { kind: "contact" });
  assert.equal(page.total, 2, "Identical coordinates alone cannot combine independent evidence.");
  assert.deepEqual(page.counts, { receiverHypotheses: 4, fleetReports: 3, current: 2, aging: 0, stale: 1, unknown: 0 });
  const shared = page.data.find(c => c.receiverHypotheses === 2);
  assert.equal(shared.commandable, true);
  assert.deepEqual(shared.designationTargets, [["a-1", "local-one"], ["a-2", "local-two"]]);
  assert.deepEqual(new Set(shared.receivers), new Set(["a-1", "a-2"]));
  assert.equal(P.inspect(view, shared.details).data.length, 2);
  assert.equal(P.inspect(view, page.exactReceiverPages).total, 4);
  const picture = P.situation(view).contactPicture;
  assert.equal(picture.shown + picture.omittedCurrent, 2);
  const receiver = P.captain({ time: 500, own: observation.own[0], contacts: [observation.contacts[0]] });
  assert.equal(P.inspect(receiver, { kind: "contact" }).data[0].id, "local-one");
  assert.equal(JSON.stringify(observation), before);
});
test("strategic ranged association uses world geometry as the receiver bearing changes and cannot be downgraded by a passive cue", () => {
  const w = fixture(), ship = w.ships[0];
  const publish = (kind, epoch, bearing) => {
    w.time = epoch;
    w.pendingReports = [{ type: "contact", side: "a", availableAt: epoch, data: {
      kind, epoch, ownerId: ship.id, sourceId: ship.id, layer: 0, scanId: `scan-${epoch}`,
      receivedAt: epoch, bearing, bearingSigma: .001,
      ...(kind === "track" ? { x: 1000, y: 0, positionSigma: 1 } : {}),
    } }];
    S.deliver(w);
  };
  publish("track", 0, 0);
  const id = w.intel.a.contacts[0].id;
  publish("track", 1, .5);
  assert.equal(w.intel.a.contacts.length, 1, "A world-frame fix must not fragment because the receiving ship moved.");
  assert.equal(w.intel.a.contacts[0].id, id);
  publish("bearing", 2, .5);
  assert.equal(w.intel.a.contacts[0].kind, "track");
  assert.equal(w.intel.a.contacts.length, 2, "Unranged evidence cannot erase a retained ranged state.");
  publish("track", 200, .5);
  assert.equal(w.intel.a.contacts.length, 3, "Unsupported historical tracks cannot steal a reacquisition.");
  assert.equal(P.inspect(P.commander(S.observe(w, "a")), { kind: "contact", id, facet: "history" }).data[0].retirement.evidenceRetained, true);
});
test("historical shared evidence cannot collapse divergent current estimates through a diffuse bridge", () => {
  const base = { kind: "track", layer: 0, y: 0, vx: 0, vy: 0, epoch: 500, measurementEpoch: 499,
    positionSigma: 1, velocitySigma: 1, evidenceIds: ["old-shared-support"], ownerId: "a-1" };
  const contacts = [{ ...base, id: "one", x: 0, observationId: "new-one" },
    { ...base, id: "two", x: 100, observationId: "new-two" },
    { ...base, id: "diffuse", x: 50, positionSigma: 100, observationId: "new-diffuse" },
    { ...base, id: "historical", x: 50, measurementEpoch: 1, observationId: "old-shared-support" }];
  for (const list of [contacts, [...contacts].reverse()]) {
    const view = P.commander({ time: 500, contacts: list });
    const page = P.inspect(view, { kind: "contact" });
    assert.equal(page.counts.current, 2);
    assert.equal(P.inspect(view, page.exactReceiverPages).total, 4);
    assert.ok(page.data.every(group => {
      const members = P.inspect(view, group.details).data;
      return !members.some(c => c.id === "one") || !members.some(c => c.id === "two");
    }));
  }
});
test("distinct resolved returns in the same scan remain distinct despite overlapping older support", () => {
  const base = { ownerId: "a-1", kind: "track", layer: 0, x: 100, y: 0, vx: 0, vy: 0, epoch: 500,
    measurementEpoch: 499, positionSigma: 100, velocitySigma: 100, evidenceIds: ["old-shared-support"],
    measurement: { scanId: "same-scan" } };
  const view = P.commander({ time: 500, contacts: [{ ...base, id: "one", observationId: "resolved-one" },
    { ...base, id: "two", observationId: "resolved-two" }] });
  assert.equal(P.inspect(view, { kind: "contact" }).counts.current, 2);
});
test("strategic same-scan resolved returns select nearest compatible tracks rather than list order", () => {
  const w = fixture(), ship = w.ships[0];
  const report = (epoch, x) => ({ type: "contact", side: "a", availableAt: epoch, data: {
    kind: "track", ownerId: ship.id, sourceId: ship.id, layer: 0, scanId: `scan-${epoch}`,
    epoch, receivedAt: epoch, bearing: 0, bearingSigma: .001, x, y: 0, positionSigma: 1,
  } });
  w.pendingReports = [report(0, 1000), report(0, 1200)]; S.deliver(w);
  const ids = w.intel.a.contacts.map(c => c.id);
  w.time = 1; w.pendingReports = [report(1, 1200), report(1, 1000)]; S.deliver(w);
  assert.equal(w.intel.a.contacts.length, 2);
  assert.equal(w.intel.a.contacts.find(c => c.id === ids[0]).x, 1000);
  assert.equal(w.intel.a.contacts.find(c => c.id === ids[1]).x, 1200);
});
test("a better delivered foreign hypothesis beats a merely reachable local track without overwriting it", () => {
  const w = fixture(), [a, b] = w.ships;
  const old = track(a, 0, "old-local"), foreign = { ...track(b), x: 1200 };
  w.intel.a.contacts = [old];
  F.transmit(w, S, b, "contact", F.contact(foreign), [a.id]);
  w.time = 2; F.advance(w, S);
  const alias = current(w, a).find(c => c.origin?.observerId === b.id).id;
  const data = { ...track(a, 2), sourceId: a.id, x: 1202, scanId: "new-own-scan" };
  delete data.id;
  w.pendingReports = [{ type: "contact", side: "a", availableAt: 2, data }];
  S.deliver(w);
  assert.equal(old.x, 1000, "Existing local identity must not outrank a better kinematic association.");
  assert.notEqual(F.resolveContactId(a, alias), old.id);
  assert.equal(current(w, a).find(c => c.id === F.resolveContactId(a, alias)).x, 1202);
});
test("long relay paths retain bounded routing provenance without losing the originating evidence", () => {
  const w = fixture(), a = w.ships[0];
  w.ships = Array.from({ length: 12 }, (_, i) => ({ id: `a-${i + 1}`, side: "a", alive: true,
    layer: 0, x: 0, y: 0, vx: 0, vy: 0, nextFleetReport: Infinity }));
  F.transmit(w, S, w.ships[0], "contact", F.contact(track(a)), [w.ships[1].id]);
  for (let i = 1; i < w.ships.length; i++) {
    w.time = 2 * i; F.advance(w, S);
    const data = F.snapshot(w.ships[i]).contacts[0];
    if (i < w.ships.length - 1) F.transmit(w, S, w.ships[i], "contact", F.contact(data), [w.ships[i + 1].id]);
  }
  const last = F.snapshot(w.ships.at(-1)).contacts[0];
  assert.equal(last.id, "report:a-1:track-a-11");
  assert.deepEqual(last.origin, { observerId: "a-1", trackId: "track-a-11" });
  assert.equal(last.provenance.observedAt, 0);
  assert.equal(last.relayHops, 11);
  assert.equal(last.relayPath.length, 8);
  assert.equal(last.relayPathOmitted, 3);
});
test("native tracker merge lineage survives SYSTEM relays and resolves explicit old targets", () => {
  const w = fixture(), source = w.ships[0], data = { ...track(source), mergedFrom: ["old-native-track"],
    lastMerge: { survivorId: "track-a-11", retiredId: "old-native-track", time: 0 },
    resolvedWith: ["separately-resolved-contact"] };
  w.intel.a.contacts = [data];
  F.transmit(w, S, source, "contact", F.contact(data));
  assert.deepEqual(F.snapshot(source).contacts[0].mergedFrom, data.mergedFrom);
  assert.deepEqual(F.snapshot(source).contacts[0].resolvedWith, data.resolvedWith);
  const command = { groups: [{ shipIds: [source.id], systems: { sensor: { mode: "track", targetId: "old-native-track" } } }] };
  assert.equal(S.validateCommands(w, "a", command, { assess: false }).contactResolutions[0].to, data.id);
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(source.systems.sensor.targetId, data.id);
  const page = P.inspect(P.commander(S.observe(w, "a")), { kind: "contact", id: "old-native-track", facet: "full" });
  assert.equal(page.data[0].resolution.to, data.id);
});
test("delivered lineage joins already-held origins into the receiver-owned survivor", () => {
  const w = fixture(), [a, b] = w.ships;
  for (const observer of [a, b]) F.transmit(w, S, observer, "contact", F.contact(track(observer)));
  w.time = 2; F.advance(w, S);
  assert.equal(current(w, a).length, 2);
  const data = F.snapshot(b).contacts.find(c => c.origin.observerId === b.id);
  data.epoch = 2; data.observationId = undefined;
  data.aliases = [`fleet:${JSON.stringify([a.id, "track-a-11"])}`];
  F.transmit(w, S, b, "contact", F.contact(data), [a.id]);
  w.time = 4; F.advance(w, S);
  assert.equal(current(w, a).length, 1);
  assert.equal(current(w, a)[0].id, "track-a-11");
  assert.equal(current(w, a)[0].origin.observerId, a.id);
  assert.equal(a.receivedIntel.retiredContacts["report:a-2:track-a-11"].supersededBy, "track-a-11");
});
