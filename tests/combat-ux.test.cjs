"use strict";
require("../dev-flags.cjs").setDevFlags({ metrics: true });
const test = require("node:test"), assert = require("node:assert/strict");
const UX = require("../combat-ux.cjs");
test("private boundary diagnostics cannot infer zero tactical activity from withheld mode", () => {
  const row = UX.boundary({ turn: 1, time: 600, phase: "planning", contacts: [], own: [] });
  assert.equal(Object.hasOwn(row, "mode"), false);
  const summary = UX.summarize([row]);
  assert.equal(summary.tacticalDecisions, null);
  assert.equal(summary.engagementSamples, null);
  assert.equal(summary.idleCoastingHullBoundarySamples, null);
  assert.equal(summary.engagementHullBoundarySamples, null);
});
const moduleRow = (id, type, hp = 18) => ({ id, type, hp });
function payloadBody(id, x, inventory) {
  return { id, side: id[0], layer: 0, alive: true, x, y: 0, vx: 0, vy: 0,
    modules: inventory, controlForce: { fx: 0, fy: 0 }, deceptionGroups: [] };
}
test("payload audit retains warhead and rescue-drive lineage through transfer, without mutating frames", () => {
  const audit = require("../skirmish-audit.cjs").payloadAudit();
  const warhead = moduleRow("a-1:warhead-1", "warhead", 24), drive = moduleRow("a-2:drive-1", "drive");
  const frame = { time: 0, bodies: [payloadBody("a-1", 0, [warhead]),
    payloadBody("a-2", 1, [drive])], contacts: [] };
  const before = structuredClone(frame);
  audit.observeFrame(frame);
  audit.observeFrame({ time: 2, bodies: [payloadBody("a-1", 0, []),
    payloadBody("a-3", 1, [warhead, drive])], contacts: [] });
  assert.deepEqual(frame, before);
  audit.observeEvent({ type: "fire", time: 1, actorId: "b-1", pulseId: "p",
    originX: 10, originY: 0 }, 100);
  audit.enrich({ type: "module-damage", time: 101.1, timeOrigin: 100, actorId: "b-1",
    bodyId: "a-3", moduleId: warhead.id, pulseId: "p", damage: 2, beforeHp: 24, hp: 22,
    targetPose: { x: 1, y: 0 } });
  const result = audit.snapshot();
  assert.deepEqual(result.payloads.modules.find(m => m.moduleId === warhead.id).carriers,
    [{ hullId: "a-1", at: 0 }, { hullId: "a-3", at: 2 }]);
  const transferred = result.payloads.hulls.find(r => r.hullId === "a-3");
  assert.deepEqual(transferred.fitChanges[0].fit, { drive: 1, warhead: 1 });
  assert.equal(transferred.damage.rows[0].sourceSide, "b");
  assert.equal(transferred.damage.rows[0].weapon, "laser");
  assert.equal(transferred.damage.rows[0].rangeKm, 9);
});
test("payload detections preserve receiver clocks/bands and label ally-inclusive geometric ambiguity", () => {
  const audit = require("../skirmish-audit.cjs").payloadAudit(), inventory = [
    moduleRow("a-1:warhead-1", "warhead"), moduleRow("a-1:deceiver-1", "deceiver")];
  const body = payloadBody("a-1", 100, inventory);
  body.deceptionGroups = [{ id: "conceal", effect: "conceal", count: 1, heading: Math.PI, width: .4 }];
  const receiver = payloadBody("b-1", 0, []), ally = payloadBody("b-2", 50, []);
  audit.observeFrame({ time: 9, bodies: [body, receiver, ally], contacts: [] });
  const q = { id: "bearing-b", ownerId: "b-1", kind: "bearing", channel: "scout", layer: 0,
    receiverX: 0, receiverY: 0, bearing: 0, bearingSigma: .01, measuredNoise: 2, measuredSNR: .2,
    spectrum: { snr: [0, 0, 0, 0, 0, 0, 3.1, 0], present: 64 },
    measurement: { observationId: "o1", epoch: 9, receivedAt: 9,
      deliveredAt: 9.35, acceptedAt: 9.35, originReceiverId: "b-1", sensorModuleIds: ["b-1:sensor-1"] } };
  audit.observeFrame({ time: 9.5, bodies: [body, receiver, ally], contacts: [q] }, 0, undefined, { signalPropagation: "instant-v1" });
  audit.observeFrame({ time: 10, bodies: [body, receiver, ally], contacts: [q] });
  const first = audit.snapshot().payloads.hulls[0].firstDetection;
  assert.equal(first.deliveredAt, 9.35); assert.equal(first.evidenceEpoch, 9);
  assert.equal(first.rangeKm, 100); assert.equal(first.receiverId, "b-1");
  assert.deepEqual(first.sensorModuleIds, ["b-1:sensor-1"]);
  assert.deepEqual(first.candidates.rows.map(c => c.hullId), ["a-1", "b-2"]);
  assert.match(first.association, /ambiguous.*not authenticated/);
  assert.equal(first.concealment[0].facing, true);
  assert.equal(audit.snapshot().jammers.receiverNoise[0].count, 1);
  assert.equal(audit.snapshot().payloads.hulls[0].firstRangedTrack, null);
});
test("payload audit bounds transitions/receipts and attributes a blast to its carrier, not its victim", () => {
  const audit = require("../skirmish-audit.cjs").payloadAudit({ rowLimit: 2 });
  for (let time = 0; time < 10; time++) {
    const body = payloadBody("a-1", 0, [moduleRow("a-1:warhead-1", "warhead"), moduleRow("a-1:drive-1", "drive")]);
    body.controlForce.fx = time % 2;
    audit.observeFrame({ time, bodies: [body], contacts: [] });
  }
  for (let time = 0; time < 130; time++) audit.enrich({ time, type: "module-damage",
    actorId: "b-1", bodyId: "a-1", moduleId: "a-1:drive-1", damage: 1 });
  audit.observeEvent({ time: 131, type: "blast", actorId: "a-1", bodyId: "b-1", trigger: "contact" });
  audit.enrich({ time: 131, type: "warhead-truth", actorId: "a-1", nearestOpposingId: "b-1", actualMissDistance: 1.2 });
  const result = audit.snapshot(), row = result.payloads.hulls[0];
  assert.equal(row.timeline.rows.length, 2); assert.equal(row.timeline.omitted, 8);
  assert.equal(row.damage.rows.length, 128); assert.equal(row.damage.omitted, 2);
  assert.equal(row.outcomes.rows[0].hullId, "a-1");
  assert.equal(row.outcomes.rows[1].actualMissDistance, 1.2);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 65536);
});
test("payload source matching distinguishes emission/reception epochs and excludes detections after warhead loss", () => {
  const audit = require("../skirmish-audit.cjs").payloadAudit();
  const body = payloadBody("a-1", 100, [moduleRow("a-1:warhead-1", "warhead")]);
  const receiver = payloadBody("b-1", 0, []);
  audit.observeFrame({ time: 8, bodies: [body, receiver], contacts: [] });
  const q = { id: "bearing", ownerId: "b-1", layer: 0, kind: "bearing", channel: "scout",
    receiverX: 0, receiverY: 0, bearing: 0, bearingSigma: .01,
    measurement: { observationId: "o", epoch: 10, receivedAt: 10, deliveredAt: 10.35, acceptedAt: 10.35 } };
  audit.observeFrame({ time: 10.5, bodies: [body, receiver], contacts: [q] }, 0, undefined, { c: 100 });
  const detection = audit.snapshot().payloads.hulls[0].firstDetection;
  assert.equal(detection.evidenceEpoch, 10); assert.equal(detection.receivedAt, 10);
  assert.equal(detection.sourceEpoch, 9); assert.equal(detection.deliveredAt, 10.35);
  const other = require("../skirmish-audit.cjs").payloadAudit();
  other.observeFrame({ time: 8, bodies: [body, receiver], contacts: [] });
  const lost = { ...body, modules: body.modules.map(m => ({ ...m, hp: 0 })) };
  other.observeFrame({ time: 10.5, bodies: [lost, receiver], contacts: [q] });
  assert.equal(other.snapshot().payloads.hulls[0].firstDetection, null);
});
test("payload timelines interleave retained SYSTEM sources with native spans and keep never-jammed deceivers visible", () => {
  const audit = require("../skirmish-audit.cjs").payloadAudit(), inventory = [
    moduleRow("a-1:drive-1", "drive"), moduleRow("a-1:warhead-1", "warhead"), moduleRow("a-1:deceiver-1", "deceiver")];
  const point = time => ({ time, groupId: "a-1", side: "a", layer: 0, x: 100, y: 0,
    vx: 0, vy: 0, alive: true, signature: .05, effects: [] });
  const starts = inventory.map(() => point(0));
  const world = time => ({ time, mode: "tactical", ships: [{ id: "a-1", side: "a", inventory, flight: { mode: "coast" } }],
    moduleHistory: Object.fromEntries(inventory.map((m, i) => [m.id, time ? [starts[i], point(15)] : [starts[i]]])),
    events: [] });
  audit.observeWorld(world(0));
  const body = payloadBody("a-1", 100, inventory); body.controlForce.fx = 1;
  audit.observeWorld(world(20), null, [{ origin: 5, config: {}, events: [],
    frames: [{ time: 0, bodies: [body], contacts: [] }, { time: 5, bodies: [body], contacts: [] }] }]);
  const result = audit.snapshot();
  assert.deepEqual(result.payloads.hulls[0].timeline.rows.map(r => [r.from, r.thrustOn]),
    [[0, false], [5, true], [15, false]]);
  assert.equal(result.jammers.hulls[0].jammedSamples, 0);
  assert.equal(result.jammers.hulls[0].jammerModuleIds.length, 0);
  assert.deepEqual(result.payloads.modules[0].carriers, [{ hullId: "a-1", at: 0 }]);
});
test("payload noise summary overflow labels omissions without blocking subsequent source matching", () => {
  const audit = require("../skirmish-audit.cjs").payloadAudit();
  const body = payloadBody("a-1", 100, [moduleRow("a-1:warhead-1", "warhead")]), receiver = payloadBody("b-1", 0, []);
  audit.observeFrame({ time: 9, bodies: [body, receiver], contacts: [] });
  for (let i = 0; i < 130; i++) audit.observeFrame({ time: 10.5, bodies: [body, receiver], contacts: [{
    id: `bearing-${i}`, ownerId: "b-1", layer: 0, kind: "bearing", channel: "scout",
    receiverX: 0, receiverY: 0, bearing: 0, bearingSigma: .01, measuredNoise: 1,
    measurement: { observationId: `o-${i}`, epoch: 10, receivedAt: 10, deliveredAt: 10.35,
      acceptedAt: 10.35, sensorModuleIds: [`b-1:sensor-${i}`] },
  }] });
  const result = audit.snapshot();
  assert.equal(result.jammers.omittedNoisePublications, 2);
  assert.ok(result.payloads.hulls[0].firstDetection);
});
test("payload ledger enrichment excludes rolled-back/future damage and refuses a foreign source pin", async t => {
  const fs = require("node:fs/promises"), path = require("node:path");
  const dir = path.resolve(".test-work", `payload-ledger-${require("node:crypto").randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  const store = require("../truth-ledger-store.cjs").createTruthLedger({ logDir: dir, config: true });
  t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const sink = store.open({ matchId: "payload-fixture", buildId: "pinned-source" });
  const receipt = { actorId: "b-1", bodyId: "a-1", moduleId: "a-1:warhead-1", damage: 2 };
  sink.begin(0, 0); sink.event(1, "module-damage", { ...receipt, damage: 99 });
  sink.outcome(2, "execution-rolledback", {});
  sink.begin(1, 3); sink.event(4, "module-damage", receipt);
  sink.event(7, "module-damage", { ...receipt, damage: 77 }); sink.outcome(8, "execution-accepted", {});
  await store.flush();
  const audit = require("../skirmish-audit.cjs").payloadAudit();
  audit.observeFrame({ time: 0, bodies: [payloadBody("a-1", 100, [moduleRow(receipt.moduleId, "warhead")])], contacts: [] });
  const enrich = require("../skirmish-outcomes.cjs").enrichFromLedger;
  const pins = { matchId: "payload-fixture", buildId: "pinned-source", time: 6 };
  await enrich(audit, path.join(dir, "truth", pins.matchId), pins);
  const damage = audit.snapshot().payloads.hulls[0].damage.rows;
  assert.deepEqual(damage.map(r => [r.time, r.damage]), [[4, 2]]);
  assert.equal(damage[0].rangeKm, null);
  await assert.rejects(enrich(audit, path.join(dir, "truth", pins.matchId),
    { ...pins, buildId: "foreign" }), /identity differs from archive/);
  assert.equal(audit.snapshot().payloads.hulls[0].damage.rows.length, 1);
});
test("payload audit labels prepared strikes without inventing execution or arming", () => {
  const audit = require("../skirmish-audit.cjs").payloadAudit();
  audit.observeFrame({ time: 0, bodies: [payloadBody("a-1", 100,
    [moduleRow("a-1:warhead-1", "warhead")])], contacts: [] });
  const command = { groups: [{ shipIds: ["a-1"], captain: { responses: [{
    id: "capture-strike", when: "contact-band", orders: { flight: {
      mode: "strike", contactId: "fleet:delivered-capture", arm: "terminal", armRange: 1000,
      horizon: 180, fuseMaxAge: 10, fuseMaxSigma: 6,
    } },
  }] } }] };
  audit.observeAuthored(command, "a", 780, "strike-armed-v1");
  audit.observeAuthored(command, "a", 840, "strike-armed-v1");
  const row = audit.snapshot().payloads.hulls[0];
  assert.equal(row.strikes.total, 1);
  assert.equal(row.strikes.rows[0].order.contactId, "fleet:delivered-capture");
  assert.equal(row.strikes.rows[0].order.armRange, 1000);
  assert.match(row.strikes.rows[0].status, /not an executed flight/);
  assert.equal(row.outcomes.total, 0);
});
test("payload echo geometry uses the original sensor receiver, not a relayed packet's recipient", () => {
  const audit = require("../skirmish-audit.cjs").payloadAudit();
  const body = payloadBody("a-1", 100, [moduleRow("a-1:warhead-1", "warhead")]);
  const recipient = { ...payloadBody("b-1", 0, []), y: 1000 }, sensor = payloadBody("b-2", 0, []);
  audit.observeFrame({ time: 9, bodies: [body, recipient, sensor], contacts: [] });
  audit.observeFrame({ time: 10.5, bodies: [body, recipient, sensor], contacts: [{
    id: "relayed-track", ownerId: "b-1", kind: "track", channel: "targeter", layer: 0,
    x: 100, y: 0, positionSigma: .01,
    measurement: { observationId: "ranged", epoch: 10, receivedAt: 10, deliveredAt: 10.4,
      acceptedAt: 10.4, originReceiverId: "b-2", sensorModuleIds: ["b-2:sensor-1"] },
  }] });
  const track = audit.snapshot().payloads.hulls[0].firstUniqueRangedTrack;
  assert.equal(track.receiverId, "b-1"); assert.equal(track.originalReceiverId, "b-2");
  assert.equal(track.rangeKm, 100);
});
test("laser outcomes join defender-owned shield receipts, deduplicate chunks and distinguish residual escapes", () => {
  const counter = require("../skirmish-audit.cjs").laserOutcomes({ engagementLimit: 1 });
  const fire = (pulseId, actorId = "a-1") => ({ type: "fire", actorId, pulseId, time: 2,
    contactId: "local-track", energy: 10, originX: 0, originY: 0, predictedX: 30, predictedY: 40 });
  const events = [
    fire("shielded"), { type: "shield", actorId: "b-1", bodyId: "b-1", moduleId: "b-1:shield-1",
      pulseId: "shielded", time: 3, energy: 4, bankCost: 2, capacity: 128 },
    fire("damage"), { type: "shield", actorId: "b-1", bodyId: "b-1", pulseId: "damage", time: 3, energy: 2 },
    { type: "damage", actorId: "a-1", bodyId: "b-1", pulseId: "damage", time: 3, energy: 3 },
    { type: "miss", actorId: "a-1", pulseId: "damage", time: 4, hit: true },
    fire("miss"), { type: "miss", actorId: "a-1", pulseId: "miss", time: 4, hit: false },
    fire("unknown", "b-1"), fire("tail"),
    { type: "beam-tail", actorId: "a-1", bodyId: "b-1", pulseId: "tail", time: 3, energy: .001 },
    { type: "miss", actorId: "a-1", pulseId: "tail", time: 4, hit: false },
  ];
  counter.observe({ events }, 100); counter.observe({ events }, 100);
  counter.enrich({ ...events[0], time: 102, timeOrigin: 100 });
  assert.throws(() => counter.enrich({ ...events[0], time: 102, timeOrigin: 100, energy: 11 }),
    /differs from cold replay/);
  const result = counter.snapshot();
  assert.deepEqual(result.sides.a.outcomes, {
    "hull-damage": 1, "shield-intercepted": 1, missed: 1, "occluded/other": 1 });
  assert.equal(result.sides.b.outcomes["occluded/other"], 1);
  assert.equal(result.sides.a.shieldAbsorbedEnergy, 6);
  assert.equal(result.sides.a.hullDamageEnergy, 3);
  assert.equal(result.pulses[0].rangeAtEmissionKm, 50);
  assert.equal(result.pulses[0].targetAtEmission, null);
  assert.equal(result.shields[0].moduleId, "b-1:shield-1");
  assert.equal(result.engagementCoverage.omittedPulses, 1);
  counter.observe({ events: [fire("shielded")] }, 200);
  assert.equal(counter.snapshot().sides.a.pulses, 5);
});
test("retained truth enrichment keeps native energy receipts authoritative and labels diagnostic target identity", () => {
  const counter = require("../skirmish-audit.cjs").laserOutcomes();
  counter.observe({ events: [{ type: "fire", actorId: "a-1", pulseId: "p", time: 1, energy: 5 },
    { type: "shield", actorId: "b-1", bodyId: "b-1", pulseId: "p", time: 2, energy: 3 }] }, 10);
  for (const event of [
    { type: "shield", actorId: "b-1", bodyId: "b-1", time: 12, energy: 3 },
    { type: "laser-aim", time: 11, origin: { x: 0, y: 0 },
      truthTarget: { id: "b-1", x: 3, y: 4, vx: 0, vy: 0 } },
    { type: "hit", bodyId: "b-1", time: 12, energy: 3, offset: 1, width: 2 },
    { type: "miss", time: 13, hit: true },
  ]) counter.enrich({ ...event, pulseId: "p", timeOrigin: 10 });
  const result = counter.snapshot(), pulse = result.pulses[0];
  assert.equal(result.sides.a.shieldAbsorbedEnergy, 3);
  assert.equal(pulse.capturedEnergy, 3);
  assert.equal(pulse.outcome, "shield-intercepted");
  assert.equal(pulse.truthTargetRangeKm, 5);
  assert.match(pulse.targetAtEmission.basis, /not-authenticated/);
});
test("native replay hit counts use distinct opposing damaging laser pulses, not modules or friendly receipts", () => {
  const counter = require("../skirmish-audit.cjs").nativeCounter();
  const events = [
    { type: "fire", actorId: "a-1", pulseId: "p1", time: 2 },
    { type: "damage", actorId: "a-1", bodyId: "b-1", pulseId: "p1", time: 3, energy: 5 },
    { type: "damage", actorId: "a-1", bodyId: "b-2", pulseId: "p1", time: 3, energy: 2 },
    { type: "damage", actorId: "a-1", bodyId: "b-2", pulseId: "unfired", time: 3, energy: 2 },
    { type: "fire", actorId: "b-1", pulseId: "p2", time: 4 },
    { type: "damage", actorId: "b-1", bodyId: "b-2", pulseId: "p2", time: 5, energy: 4 },
    { type: "fire", actorId: "b-1", pulseId: "p3", time: 5 },
    { type: "shield", actorId: "b-1", bodyId: "a-1", pulseId: "p3", time: 6 },
    { type: "damage", actorId: "b-1", bodyId: "a-1", pulseId: "p3", time: 6, energy: 0 },
  ];
  counter.observe({ events }, 100); counter.observe({ events }, 100);
  assert.deepEqual(counter.snapshot(), { a: { shots: 1, hits: 1, firstFireSeconds: 102 },
    b: { shots: 2, hits: 0, firstFireSeconds: 104 } });
  counter.observe({ events: [events[0], events[1]] }, 200);
  assert.equal(counter.snapshot().a.hits, 2);
});
test("combat UX separates accepted decisions, invalid calls, boundary sampling and received impact counts", () => {
  const own = [{ id: "a-1", alive: true, x: 0, y: 0, layer: 0, flight: "coast", watch: false },
    { id: "a-2", alive: true, x: 30, y: 40, layer: 0, flight: "capture", watch: true }];
  const result = UX.summarize([
    { type: "boundary", turn: 1, time: 600, mode: "tactical", phase: "planning", contactCount: 2, own,
      report: { endTime: 600, counts: { "combat-fire": 3, "combat-damage": 2 } }, events: [{ type: "combat-fire", time: 599 }] },
    { type: "boundary", turn: 1, time: 600, mode: "tactical", phase: "planning", contactCount: 2, own,
      report: { endTime: 600, counts: { "combat-fire": 3, "combat-damage": 2 } }, events: [{ type: "combat-fire", time: 599 }] },
    { type: "tool", name: "orders", turn: 1, ok: false, codes: ["ROLLOUT_DURATION"] },
    { type: "tool", name: "orders", turn: 1, ok: true },
    { type: "submission", action: "orders", turn: 1, time: 600, accepted: false, codes: ["INVALID_COMMAND"] },
    { type: "submission", action: "orders", turn: 1, time: 600, accepted: true, shipIds: ["a-1"] },
  ]);
  assert.equal(result.tacticalDecisions, 1); assert.equal(result.commandSubmissions, 2);
  assert.equal(result.rejectionCodes.ROLLOUT_DURATION, 1); assert.equal(result.meanToolCallsPerDecision, 2);
  assert.equal(result.shots, 3); assert.equal(result.damagingImpactReceiptsReceived, 2);
  assert.equal(result.firstFireSeconds, 599); assert.equal(result.formationDiameterKmAtFirstContact, 50);
  assert.deepEqual(result.hullsNeverReorderedAfterContact, ["a-2"]);
  assert.equal(result.idleCoastingHullBoundarySamples, 1);
  assert.deepEqual(result.watchInstalledHullIds, ["a-2"]);
});
test("verified archive acceptance resolves lost transport outcomes without double-counting successful requests", () => {
  const rows = [
    { type: "submission-attempt", action: "orders", turn: 1, requestId: "lost" },
    { type: "submission-attempt", action: "orders", turn: 2, requestId: "ok" },
    { type: "submission", action: "orders", turn: 2, requestId: "ok", accepted: true },
  ], receipts = [{ action: "orders", turn: 1 }, { action: "orders", turn: 2 }];
  assert.equal(UX.summarize(rows).unknownSubmissionOutcomes, 1);
  const result = UX.summarize(rows, { receipts });
  assert.equal(result.unknownSubmissionOutcomes, 0); assert.equal(result.acceptedSubmissions, 2);
  assert.equal(result.decisions, 2); assert.equal(result.commandSubmissions, 2);
  assert.equal(result.rejectedSubmissions, 0);
  const legacy = UX.summarize(rows.filter(r => r.type !== "submission-attempt"), { receipts });
  assert.equal(legacy.commandSubmissions, 2); assert.equal(legacy.rejectedSubmissions, 0);
  assert.equal(legacy.submissionAttemptsComplete, false);
});
test("post-contact topology children remain visible in the never-reordered metric", () => {
  const own = id => ({ id, alive: true, x: 0, y: 0, layer: 0, flight: "coast" });
  const result = UX.summarize([
    { type: "boundary", turn: 1, time: 10, contactCount: 1, own: [own("a-1")] },
    { type: "submission", action: "orders", turn: 1, time: 10, accepted: true, shipIds: ["a-1"] },
    { type: "boundary", turn: 2, time: 20, contactCount: 1, own: [own("a-1"), own("a-2")] },
  ]);
  assert.deepEqual(result.hullsNeverReorderedAfterContact, ["a-2"]);
});
