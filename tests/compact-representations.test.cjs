"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), vm = require("node:vm");
const P = require("../play-state.js");
const { ResultStore } = require("../officer-context.cjs");
const { serveTools } = require("../officer-acp.cjs");
const size = value => Buffer.byteLength(JSON.stringify(value));
const clone = value => JSON.parse(JSON.stringify(value));
function largeObservation() {
  return { matchId: "compact-test", side: "a", phase: "planning", time: 900, turn: 2,
    own: Array.from({ length: 6 }, (_, i) => ({ id: `a-${i}`, alive: true, layer: 2, x: i * 50, y: 0, vx: 2, vy: 0,
      flight: { mode: "sequence", legs: [{ mode: "burn", power: .5, heading: 1, duration: 60 }, { mode: "coast" }] },
      flightProgress: { index: 0, status: "running", startedAt: 900 },
      inventory: [{ id: `drive-${i}`, type: "drive", hp: 10 }],
      trail: Array.from({ length: 181 }, (_, j) => ({ time: j * 5, x: j * 10, y: 0, layer: 2, segment: 0 })),
      receivedIntel: { seen: Object.fromEntries(Array.from({ length: 1000 }, (_, j) => [`delivery-${i}-${j}-${"x".repeat(32)}`, true])),
        surveyDirty: false, contacts: {}, bearings: Array.from({ length: 50 }, (_, j) =>
          ({ evidenceId: `e-${i}-${j}`, epoch: j, receivedAt: j + 20, bearing: .2, bearingSigma: .01 })),
        operations: {}, messages: [], friendly: {} } })),
    contacts: [{ id: "track", kind: "track", layer: 2, epoch: 800, receivedAt: 850, deliveredAt: 890,
      x: 10000, y: 1000, vx: -2, vy: 1, covariance: [[4, 1], [1, 9]], positionSigma: 3,
      velocitySigma: .2, provenance: { evidenceId: "relay", observedAt: 800, arrivedAt: 890 },
      observations: Array.from({ length: 300 }, (_, j) => ({ epoch: j, bearing: j / 1000 })) }],
    bodies: [], relic: { bearings: Array.from({ length: 100 }, (_, j) => ({ epoch: j, bearing: .1 })),
      mobile: { tracklets: [{ rays: Array.from({ length: 200 }, (_, j) => ({ epoch: j, bearing: .2 })) }] } } };
}
function preview() {
  return { start: 900, end: 2700, assumptions: "Own hardware; delivered contacts use CV; uncontested capture.",
    validation: { sealingValidated: false }, warnings: [], paths: Array.from({ length: 6 }, (_, ship) => ({
      id: `a-${ship}`, status: "running", horizonLimited: true, collision: false, milestones: { pickupAt: null },
      propulsion: { deltaV: 25, finalCoast: 60 }, transitions: [{ legIndex: 1, at: 1800 }],
      points: Array.from({ length: 181 }, (_, j) => ({ time: 900 + 10 * j, x: j * 20, y: ship * 50,
        vx: 2, vy: 0, layer: 2, segment: 0, legIndex: j < 90 ? 0 : 1, mode: j < 90 ? "burn" : "coast", power: j < 90 ? .5 : null })),
    })) };
}
function taskObservation() {
  const o = largeObservation(); o.own = [o.own[0]];
  Object.assign(o.own[0], { layer: 0, x: 200, vx: 2, flight: { mode: "capture", bodyId: "site" },
    flightProgress: undefined, cargoCount: 99, cargoCapacity: 99,
    extraction: { excavation: 12, requiredExcavation: 24, coupling: 0, requiredCoupling: 2 },
    operationReadiness: { stage: "awaiting-survey", altitude: 100, relativeSpeed: 2 },
    inventory: [
      { id: "capture-live", type: "capture", hp: 10, maxHp: 10 },
      { id: "capture-damaged", type: "capture", hp: 0, maxHp: 10 },
      { id: "laser", type: "laser", hp: 8, maxHp: 10 },
      { id: "shield", type: "shield", hp: 10, maxHp: 10, shieldCharge: 2, shieldCapacity: 6, lastHit: 890 },
    ] });
  o.bodies = [{ id: "site", kind: "planet", x: 0, y: 0, vx: 0, vy: 0, radius: 100, mu: 20000 }];
  o.rules = { shieldCooldown: 20 };
  o.relic = { ownCargo: [{ moduleId: "capture-damaged", carrierId: "stale-alias" }],
    anchored: { candidates: [{ bodyId: "site", status: "ambiguous", evidenceSeconds: 12, evidenceSpan: 20, requiredEvidenceSeconds: 120 }], fixes: [] } };
  return o;
}
test("large agent observation omits histories and internal ledgers without changing authoritative evidence", t => {
  const raw = largeObservation(), original = JSON.stringify(raw);
  raw.hiddenWorld = { enemyTruth: "must not publish" };
  const compact = P.compactAgentObservation(raw), encoded = JSON.stringify(compact);
  assert.equal(compact.navigation.length, 6);
  assert.equal(compact.omittedEvidence.ownTrails, 1086);
  assert.equal(compact.omittedEvidence.receiverStores[0].collections.bearings, 50);
  assert.equal(compact.omittedEvidence.bearings, 100);
  assert.equal(compact.omittedEvidence.contactObservations, 300);
  assert.deepEqual(compact.omittedEvidence.surveyHistory.find(e => e.path.join(".") === "mobile.tracklets.*.rays"),
    { path: ["mobile", "tracklets", "*", "rays"], count: 200 });
  assert.equal(compact.navigation[0].controlProgram.legs[0].mode, "burn");
  assert.equal(compact.ships[0].hardware.capture, undefined, "Missing hardware is not fabricated.");
  assert.equal(encoded.includes("delivery-0-"), false);
  assert.equal(encoded.includes('"tracklets":'), false);
  assert.equal(encoded.includes("must not publish"), false);
  assert.ok(size(compact) < size(raw) / 10);
  assert.ok(size(compact) < 16384);
  delete raw.hiddenWorld;
  assert.equal(JSON.stringify(raw), original);
  t.diagnostic(`Observation raw=${size(raw)} compact=${size(compact)} bytes.`);
});
test("larger fleets retain complete counts and stable named access instead of silently truncating hulls", () => {
  const raw = largeObservation(), templates = raw.own;
  raw.own = Array.from({ length: 75 }, (_, i) => ({ ...templates[i % templates.length], id: `a-${i}` }));
  const compact = P.compactAgentObservation(raw);
  assert.equal(compact.counts.ships, 75);
  assert.equal(compact.ships.length + compact.omitted.ships, 75);
  assert.equal(compact.navigation.length, compact.ships.length);
  assert.equal(compact.omittedEvidence.receiverStores.length, 75);
  assert.equal(compact.omittedEvidence.ownTrails, 75 * 181);
  assert.equal(P.inspect(P.commander(raw), { kind: "ship", id: "a-74", facet: "full" }).data.id, "a-74");
  assert.ok(size(compact) < size(raw) / 20);
});
test("full evidence excludes only internal bookkeeping; exact delivered stores, covariance and trail pages survive", () => {
  const raw = largeObservation(), original = clone(raw), view = P.commander(raw);
  const full = P.inspect(view, { kind: "evidence", facet: "full" });
  assert.equal(full.snapshotId, P.snapshot(view));
  assert.equal(full.data.own[0].receivedIntel.seen, undefined);
  assert.equal(full.data.own[0].receivedIntel.surveyDirty, undefined);
  assert.deepEqual(full.data.own[0].receivedIntel.bearings, raw.own[0].receivedIntel.bearings);
  assert.deepEqual(full.data.contacts[0].covariance, raw.contacts[0].covariance);
  assert.deepEqual(full.data.relic.mobile, raw.relic.mobile);
  assert.deepEqual(P.inspect(view, { kind: "contact", id: "track", facet: "full" }).data, raw.contacts);
  let args = { kind: "flight", id: "a-0", facet: "history" }, rows = [];
  do {
    const page = P.inspect(view, args);
    assert.deepEqual(page, P.inspect(view, args), "Same snapshot and cursor give stable exact pages.");
    assert.equal(page.snapshotId, full.snapshotId);
    rows.push(...page.data); args = page.next;
  } while (args);
  assert.deepEqual(rows, raw.own[0].trail);
  assert.deepEqual(raw, original);
});
test("serialized MCP evidence uses bounded stable lossless pages and never stores internal dedup ledgers", async t => {
  const raw = largeObservation(), context = new ResultStore(), controller = new AbortController();
  const bridge = await serveTools({ inspect: { resultBytes: 4096, inputSchema: { type: "object", properties: {} },
    call: async () => P.inspect(P.commander(raw), { kind: "evidence", facet: "full" }) } }, controller.signal, 20, context);
  t.after(() => bridge.close());
  let sequence = 0;
  const rpc = async (name, args) => {
    const response = await fetch(bridge.config.url, { method: "POST", headers: {
      "Content-Type": "application/json", ...bridge.config.headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++sequence, method: "tools/call", params: { name, arguments: args } }) });
    const wire = await response.json();
    assert.ok(size(wire) < 5000, "Actual serialized response includes only bounded payload and call-budget footer.");
    assert.notEqual(wire.result.isError, true);
    return JSON.parse(wire.result.content[0].text);
  };
  const published = await rpc("inspect", {});
  assert.equal(published.compacted, true);
  const exact = context.results.get(published.resultId);
  assert.equal(exact.data.own[0].receivedIntel.seen, undefined);
  assert.deepEqual(exact.data.relic, raw.relic);
  const args = { resultId: published.resultId, path: ["data", "own", "0", "receivedIntel", "bearings"], limit: 12 };
  let offset = 0, evidence = [];
  do {
    const page = await rpc("read_context_result", { ...args, offset });
    assert.ok(page.items.every(item => !item.expand), "Useful complete bearing records fit into a page.");
    evidence.push(...page.items.map(item => item.value)); offset = page.nextOffset;
  } while (offset !== null);
  assert.deepEqual(evidence, raw.own[0].receivedIntel.bearings);
  const restored = new ResultStore({ results: [...context.results] });
  assert.deepEqual(restored.readResult(args), context.readResult(args), "Saved result IDs preserve exact pages after reconnect.");
  assert.ok(raw.own[0].receivedIntel.seen, "Source evidence persistence remains untouched.");
  t.diagnostic(`Full delivered evidence=${size(exact)} bytes; initial MCP payload=${size(published)} bytes.`);
});
test("contacts use delivered CV estimates, retain uncertainty and distinguish old measurements from new relay arrival", () => {
  const raw = largeObservation();
  const row = () => P.inspect(P.commander(raw), { kind: "contact", id: "track" }).data[0];
  const first = row();
  assert.equal(first.motion.model, "constant-velocity-estimate");
  assert.equal(first.epoch, 800);
  assert.equal(first.age, 100);
  assert.equal(first.motion.validUntil, null);
  assert.deepEqual(first.covariance, [[4, 1], [1, 9]]);
  assert.equal(first.evidence.signalEnd, null);
  assert.equal(first.evidence.status, "last-observed");
  assert.equal(Object.hasOwn(first, "firstObservedAt"), false);
  assert.equal(Object.hasOwn(first, "lastObservedAt"), false);
  Object.assign(raw.contacts[0], { firstObservedAt: 700, lastObservedAt: 800 });
  const stamped = row();
  assert.equal(stamped.firstObservedAt, 700);
  assert.equal(stamped.lastObservedAt, 800);
  assert.equal(stamped.evidence.signalEnd, null, "A last-observed stamp does not establish signal cessation.");
  raw.contacts[0].deliveredAt = 900;
  raw.contacts[0].provenance.arrivedAt = 900;
  const duplicate = row();
  assert.equal(duplicate.age, first.age);
  assert.deepEqual(duplicate.motion, first.motion);
  assert.equal(duplicate.provenance.observedAt, 800);
  assert.equal(duplicate.provenance.arrivedAt, 900);
  assert.equal(duplicate.deliveredAt, 900);
  assert.equal(duplicate.firstObservedAt, 700);
  assert.equal(duplicate.lastObservedAt, 800);
  assert.equal(duplicate.evidence.signalEnd, null, "Delayed duplicate delivery cannot end or extend the observed signal span.");
  delete raw.contacts[0].firstObservedAt;
  delete raw.contacts[0].lastObservedAt;
  assert.equal(Object.hasOwn(row(), "firstObservedAt"), false);
  assert.equal(Object.hasOwn(row(), "lastObservedAt"), false);
  assert.equal(row().evidence.signalEnd, null, "Absent stamps are not inferred from measurement or arrival epochs.");
  raw.contacts[0].signalEndedAt = 820;
  assert.equal(row().evidence.signalEnd, 820);
  assert.equal(row().evidence.status, "ended-by-delivered-evidence");
  delete raw.contacts[0].vx;
  assert.equal(row().motion.model, "reported-position");
  assert.equal(row().motion.velocity, undefined);
  raw.contacts[0].kind = "bearing";
  Object.assign(raw.contacts[0], { receiverX: 2, receiverY: 3, bearing: .5, bearingSigma: .02 });
  assert.equal(row().motion.model, "bearing-only");
  assert.equal(row().motion.position, undefined);
  assert.equal(row().motion.velocity, undefined);
  assert.equal(row().wedge.range, null);
});
test("contact summaries stay bounded and shrink sample-heavy inputs without dropping actionable eligibility", t => {
  const contact = { id: "track:observer:a-6:contact-21", kind: "track", layer: 0,
    epoch: 23434.5, exposureAt: 23429.25, receivedAt: 23500, deliveredAt: 23501,
    x: 1234567.123456789, y: -1234.567890123, vx: 234.56789123, vy: -4.567891234,
    positionSigma: 954.39812345, velocitySigma: 4.345678912, observations: 12,
    covariance: [[4.123456789, 1.23456789], [1.23456789, 9.345678912]],
    provenance: { evidenceId: "e".repeat(64), originId: "a-1", observedAt: 23434.5, sentAt: 23450, arrivedAt: 23501 },
    sourceId: "a-1:sensor-1", ownerId: "a-6", sensorSourceId: "a-1:sensor-1",
    weaponEvidence: { designationEligible: false, missing: ["receiving-ship-contact-required"],
      observations: 12, requiredObservations: 2, meaning: "Eliminate target designation only, not permission or a prediction to fire. Range, pointing, energy, uncertainty and safety still apply.",
      recovery: "Maintain active sensor coverage to acquire a receiver-local ranged weapon track, then select that delivered ID. Navigation/operation estimates alone are insufficient; their IDs may differ." } };
  const raw = largeObservation(); raw.contacts = [contact]; raw.time = 23600;
  const view = P.commander(raw), summary = P.inspect(view, { kind: "contact", id: contact.id, facet: "summary" }).data[0];
  assert.ok(size(summary) < 4096, "A named summary, including its evidence clocks and paging references, fits one normal tool result.");
  assert.equal(summary.motion.referenceEpoch, undefined, "Kinematics and uncertainty have one canonical flat representation.");
  assert.equal(summary.motion.position, undefined);
  assert.equal(summary.motion.uncertainty, undefined);
  assert.equal(summary.evidence.epoch, undefined);
  assert.equal(summary.evidence.provenance, undefined);
  assert.deepEqual(summary.covariance, contact.covariance);
  assert.equal(summary.weaponEvidence.designationEligible, false);
  assert.deepEqual(summary.weaponEvidence.missing, contact.weaponEvidence.missing);
  assert.equal(summary.weaponEvidence.firePermission, "not-implied");
  assert.equal(summary.weaponEvidence.recovery, undefined);
  assert.equal(summary.weaponEvidence.meaning, undefined);
  assert.equal(summary.omitted.weaponEvidenceFields, 2);
  assert.deepEqual(P.inspect(view, summary.details).data[0], contact);
  assert.equal(summary.historyCounts, undefined, "Empty history adds no paging cursor.");
  const merged = { ...clone(contact), aliases: ["contact-20"] };
  raw.contacts = [merged];
  const mergedSummary = P.inspect(P.commander(raw), { kind: "contact", id: merged.id, facet: "summary" }).data[0];
  assert.deepEqual(mergedSummary.historyCounts, { lineage: 0, lineageOrigins: 0, aliases: 1, mergedFrom: 0 });
  assert.deepEqual(mergedSummary.lineage, { kind: "contact", id: merged.id, facet: "lineage" });
  const heavy = clone(contact);
  heavy.observations = Array.from({ length: 300 }, (_, i) => ({ epoch: 23000 + i, x: i, bearing: .1 }));
  raw.contacts = [heavy];
  const sampled = P.inspect(P.commander(raw), { kind: "contact", id: heavy.id }).data[0];
  assert.equal(sampled.omitted.observations, 300);
  assert.ok(size(sampled) < size(heavy) / 5);
  assert.deepEqual(P.inspect(P.commander(raw), sampled.details).data[0], heavy);
  t.diagnostic(`Contact raw=${size(contact)} summary=${size(summary)}; sample-heavy raw=${size(heavy)} summary=${size(sampled)} bytes.`);
});
test("compact receiver observations never acquire other-hull or hidden-world data", () => {
  const o = largeObservation(), packet = { time: o.time, own: o.own[0], contacts: o.contacts,
    intelligence: { bearings: [{ epoch: 700 }], survey: {} }, bodies: [], public: {},
    standingOrders: { authority: {} }, commanderObservation: o, hiddenWorld: { secret: true } };
  const result = P.compactAgentObservation(packet);
  assert.equal(result.scope, "receiver");
  assert.equal(result.navigation.length, 1);
  assert.equal(result.omittedEvidence.bearings, 1);
  assert.equal(JSON.stringify(result).includes("secret"), false);
  assert.equal(P.agentEvidence(packet).own.receivedIntel.seen, undefined);
  assert.ok(packet.own.receivedIntel.seen);
});
test("numerical forecast summary retains boundary pairs, sampled extrema, failures and exact point counts", t => {
  const raw = preview(), original = clone(raw);
  const compact = P.compactAgentPreview(raw, { command: { groups: [{ shipIds: ["a-0"], flight: { mode: "burn", duration: 60 } }] } });
  assert.equal(compact.paths[0].controlProgram.mode, "burn");
  assert.equal(compact.paths[0].model, "numerically-integrated-own-forecast");
  assert.equal(compact.paths[0].pointCount, 181);
  assert.equal(compact.paths[0].omitted.points, 177);
  assert.deepEqual(compact.paths[0].sampledExtrema[0].speed, [2, 2]);
  assert.deepEqual(compact.paths[0].breakpoints[0].before, raw.paths[0].points[89]);
  assert.deepEqual(compact.paths[0].breakpoints[0].after, raw.paths[0].points[90]);
  assert.equal(compact.validation.sealingValidated, false);
  assert.equal(compact.paths[0].points, undefined);
  assert.ok(size(compact) < size(raw) / 5);
  assert.deepEqual(raw, original);
  t.diagnostic(`Preview raw=${size(raw)} compact=${size(compact)} bytes.`);
});
test("translation, topology, same-epoch jumps and flight changes are never joined by an invented equation", () => {
  const raw = preview(), p = raw.paths[0];
  p.points = [
    { time: 1, x: 0, y: 0, layer: 2, segment: 0, legIndex: 0, mode: "translate" },
    { time: 1, x: 100, y: 0, layer: 1, segment: 1, legIndex: 0, mode: "translate" },
    { time: 2, x: 102, y: 0, layer: 1, segment: 2, legIndex: 1, mode: "coast" },
    { time: 3, x: 104, y: 0, layer: 1, segment: 2, legIndex: 1, mode: "coast" },
  ];
  p.failure = { code: "GOAL_TIMEOUT", legIndex: 1, recovery: "Change the route." };
  p.milestones.pickupAt = 2; p.dockingHistory = [{ time: 1 }, { time: 2 }];
  const c = P.compactAgentPreview(raw).paths[0];
  assert.equal(c.breakpoints.length, 2);
  assert.ok(c.breakpoints[0].reasons.includes("same-epoch-position-discontinuity"));
  assert.ok(c.breakpoints[0].reasons.includes("layer"));
  assert.ok(c.breakpoints[1].reasons.includes("segment"));
  assert.ok(c.breakpoints[1].reasons.includes("legIndex"));
  assert.equal(c.sampledExtrema.length, 3);
  assert.equal(c.failure.code, p.failure.code);
  assert.equal(c.failure.legIndex, p.failure.legIndex);
  assert.equal(c.failure.recovery, p.failure.recovery);
  assert.equal(c.failure.startEpoch, raw.start);
  assert.equal(c.failure.forecastEndEpochSeconds, null);
  assert.equal(c.failure.estimatedCompletionEpoch, null);
  assert.equal(c.failure.goalReached, false);
  assert.equal(c.milestones.pickupAt, 2);
  assert.equal(c.omitted.points, 0);
  assert.equal(c.omitted.dockingHistory, 2);
  assert.equal(c.equation, undefined);
});
test("semantic deltas distinguish initial/repeated/out-of-order/foreign snapshots and ignore relay and clock noise", () => {
  const o = largeObservation(), first = P.semanticSnapshot(P.commander(o), { scopeId: "test" });
  assert.equal(P.changes(first).status, "unavailable");
  assert.equal(P.changes(first).reason, "first-publication");
  assert.equal(P.changes(first, null, { baselineStatus: { status: "unavailable", reason: "expired" } }).reason, "expired");
  assert.equal(P.changes(first, first).status, "same-snapshot");
  o.time++;
  o.contacts[0].deliveredAt++;
  o.contacts[0].provenance.arrivedAt++;
  o.contacts[0].epoch++;
  o.own[0].trail.push({ time: 901, x: 100, y: 0 });
  const current = P.semanticSnapshot(P.commander(o), { scopeId: "test" });
  assert.equal(current.snapshotId, P.snapshot(P.commander(o)));
  assert.equal(P.changes(current, first).total, 0, "Same evidence identity is not freshened by relay or epoch bookkeeping.");
  o.own[0].flight.legs[1] = { mode: "orbit", bodyId: "site", timeout: 600 };
  o.own[0].systems = { sensor: { active: false } };
  o.own[0].inventory[0].mission = { mode: "fixed", heading: 1 };
  const retasked = P.changes(P.semanticSnapshot(P.commander(o), { scopeId: "test" }), first);
  assert.ok(retasked.changes.some(c => c.field === "program"));
  assert.ok(retasked.changes.some(c => c.field === "systems"));
  assert.ok(retasked.changes.some(c => c.field === "owned-hardware"));
  assert.equal(first.ships[0].state.program.legs[1].mode, "coast", "Published semantic snapshots do not retain mutable source references.");
  assert.equal(P.changes(first, current).reason, "out-of-order");
  assert.equal(P.changes(current, { ...first, identity: { ...first.identity, scopeId: "other" } }).reason, "scope-mismatch");
  const receiver = { ...first, identity: { ...first.identity, scope: "receiver", receiverId: "a-0" } };
  assert.equal(P.changes(current, receiver).reason, "scope-mismatch");
  assert.throws(() => P.inspect(P.commander(o), { kind: "changes", baselineId: "not-published" }, { baseline: first, scopeId: "test" }),
    { code: "INVALID_COMMAND" });
  assert.deepEqual(P.inspect(P.commander(o), { kind: "changes" }).data.changes, []);
  const unavailable = P.inspect(P.commander(o), { kind: "changes", baselineId: first.snapshotId },
    { baselineStatus: { status: "unavailable", reason: "storage-error", recovery: "Repair the local cache." } });
  assert.equal(unavailable.data.reason, "storage-error");
  assert.equal(unavailable.data.recovery, "Repair the local cache.");
  assert.equal(unavailable.data.requestedBaselineId, first.snapshotId);
});
test("changes report exact mission, qualification, cargo and topology facts without inventing contact death or cross-layer distance", () => {
  const o = taskObservation(), old = P.semanticSnapshot(P.commander(o));
  o.time++;
  o.own[0].layer = 1;
  o.own[0].inventory[0].hp = 0;
  o.own[0].inventory.push({ id: "transferred-module", type: "drive", hp: 10 });
  o.relic.anchored.fixes.push({ bodyId: "site", status: "surveyed" });
  o.contacts = []; o.submitted = true;
  const result = P.inspect(P.commander(o), { kind: "changes" }, { baseline: old });
  assert.equal(result.data.status, "compared");
  const exact = P.changes(P.semanticSnapshot(P.commander(o)), old);
  assert.ok(exact.changes.some(c => c.subject === "commit"));
  assert.ok(exact.changes.some(c => c.field === "layer" && c.before === 0 && c.after === 1));
  assert.ok(exact.changes.some(c => c.field === "owned-hardware" && c.basis.includes("not-purchased")));
  assert.ok(exact.changes.some(c => c.field === "qualified" && c.after === true));
  assert.ok(exact.changes.some(c => c.field === "cargo" && c.after.capacity === 0));
  const missing = exact.changes.find(c => c.field === "no-longer-in-delivered-index");
  assert.equal(missing.interpretation, "not-destruction-or-known-signal-end");
  assert.equal(JSON.stringify(exact).includes('"distance"'), false);
  let args = { kind: "changes", facet: "full", baselineId: old.snapshotId }, rows = [];
  do { const page = P.inspect(P.commander(o), args, { baseline: old }); rows.push(...page.data); args = page.next; } while (args);
  assert.deepEqual(rows, exact.changes);
});
test("bounded semantic baselines retain beyond default displayed contacts and disclose partial coverage without false disappearance", t => {
  const o = largeObservation(), old = P.semanticSnapshot(P.commander(o));
  o.time++;
  o.contacts = Array.from({ length: 1500 }, (_, i) => ({ id: `new-${i}`, kind: "track", layer: 2,
    epoch: 900, x: i, y: 0, vx: 2, vy: 0 }));
  o.contacts.push(largeObservation().contacts[0]);
  const current = P.semanticSnapshot(P.commander(o)), result = P.changes(current, old);
  assert.equal(current.coverage.contacts, 1501);
  assert.ok(current.contacts.length > 8);
  assert.equal(current.contacts.length + current.omitted.contacts, 1501);
  assert.ok(size(current) <= 262144);
  assert.equal(result.changes.some(c => c.field === "no-longer-in-delivered-index"), false);
  const compact = P.inspect(P.commander(o), { kind: "changes" }, { baseline: old });
  assert.ok(compact.data.changes.length <= 8);
  assert.equal(compact.data.omitted + compact.data.changes.length, compact.data.total);
  assert.ok(size(compact) < 8192);
  t.diagnostic(`1501-contact semantic baseline=${size(current)} bytes; changes default=${size(compact)} bytes.`);
  o.time++;
  const retained = new Set(current.contacts.map(contact => contact.contactId));
  const omitted = o.contacts.find(contact => !retained.has(contact.id));
  assert.ok(omitted, "The fixture must exercise a delivered row outside the retained index.");
  omitted.x += 100;
  const later = P.semanticSnapshot(P.commander(o)), uncached = P.changes(later, current);
  assert.ok(uncached.changes.some(c => c.subject === "contacts" && c.field === "collection-semantic-change"));
  assert.equal(later.coverage.contacts, current.coverage.contacts);
  assert.deepEqual(later.contacts, current.contacts, "The changed delivered contact lies beyond the retained exact-row index.");
  o.time++;
  o.contacts.reverse();
  const reordered = P.semanticSnapshot(P.commander(o));
  assert.equal(P.changes(reordered, later).total, 0, "Collection order alone does not manufacture a semantic change.");
});
test("same-count event, message, operation and friendly replacements remain detectable without storing narrative histories", () => {
  const o = taskObservation(), packet = { time: o.time, matchId: "receiver-test", own: o.own[0], bodies: o.bodies, contacts: [],
    intelligence: { survey: o.relic, messages: [{ id: "message", text: "First delivered directive.", provenance: { evidenceId: "m1", arrivedAt: 890 } }],
      operations: [{ evidenceId: "op1", bodyId: "site", status: "working" }], friendly: [{ id: "a-2", epoch: 800, layer: 0, x: 10, y: 20 }] },
    events: [{ type: "attention", shipId: "a-0", reason: "navigation", time: 800, value: 1 }],
    standingOrders: {}, public: { rules: o.rules } };
  const before = P.semanticSnapshot(P.captain(packet), { scopeId: "receiver" });
  packet.time++;
  packet.intelligence.messages[0].text = "Different delivered directive.";
  packet.intelligence.operations[0].bodyId = "another-site";
  packet.intelligence.friendly[0].id = "a-3";
  packet.events[0].value = 2;
  const after = P.semanticSnapshot(P.captain(packet), { scopeId: "receiver" }), delta = P.changes(after, before);
  assert.equal(after.coverage.deliveredMessages, before.coverage.deliveredMessages);
  assert.equal(after.coverage.deliveredOperations, before.coverage.deliveredOperations);
  assert.equal(after.coverage.deliveredFriendly, before.coverage.deliveredFriendly);
  assert.equal(after.coverage.deliveredEvents, before.coverage.deliveredEvents);
  assert.ok(delta.changes.some(c => c.subject === "events"));
  for (const kind of ["message", "operation", "friendly"]) assert.ok(
    delta.changes.some(c => c.subject === "evidence" && (c.after?.kind === kind || c.field === "content")),
    `Semantic replacement of ${kind} must not disappear behind an unchanged count.`);
  assert.equal(JSON.stringify(after).includes("Different delivered directive."), false);
  packet.time++;
  packet.intelligence.messages[0].provenance.arrivedAt = packet.time;
  assert.equal(P.changes(P.semanticSnapshot(P.captain(packet), { scopeId: "receiver" }), after).total, 0);
});
test("conditions expose awaiting qualification, actual remaining work, missing hardware and bounded failed guidance", () => {
  const o = taskObservation(), view = P.commander(o);
  const c = P.inspect(view, { kind: "ship", id: "a-0", facet: "conditions" }).data;
  assert.equal(c.stage, "awaiting-survey");
  assert.equal(c.remaining.find(r => r.field === "evidence").actual, "ambiguous");
  assert.equal(c.remaining.find(r => r.field === "excavation").actual, 12);
  assert.equal(c.remaining.find(r => r.field === "excavation").required, 24);
  assert.equal(c.remaining.some(r => r.field === "emptySlot"), false, "Cached cargoCount cannot fill the actual free module.");
  o.own[0].inventory[0].hp = 0;
  assert.equal(P.conditions(view, o.own[0]).remaining.find(r => r.field === "hardware").status, "unmet");
  o.own[0].flight = { mode: "waypoint", point: { x: 100, y: 0 }, timeout: 30 };
  o.own[0].flightProgress = { status: "failed", failure: { code: "GOAL_TIMEOUT", recovery: "Revise the bounded route." } };
  const failed = P.conditions(view, o.own[0]);
  assert.equal(failed.status, "failed-guidance");
  assert.equal(failed.remaining.find(r => r.field === "guidance").basis, "bounded-guidance-failure-not-global-unreachability");
  o.own[0].flightProgress = undefined;
  o.own[0].flight = { mode: "orbit", bodyId: "not-delivered" };
  assert.ok(P.conditions(view, o.own[0]).remaining.every(r => r.status === "unknown"));
  o.own[0].flight = { mode: "coast" };
  o.own[0].inventory[0].hp = 10;
  o.own[0].inventory[0].captureState = { flight: { mode: "capture", bodyId: "site" } };
  assert.ok(P.conditions(view, o.own[0]).remaining.some(r => r.moduleId === "capture-live"));
  o.own[0].inventory[0].hp = 0;
  assert.ok(P.conditions(view, o.own[0]).remaining.some(r => r.moduleId === "capture-live" && r.field === "hardware" && r.status === "unmet"));
  o.own[0].operationReadiness.stage = "invalidated";
  assert.equal(P.conditions(view, o.own[0]).remaining.find(r => r.field === "operation").actual, "invalidated");
});
test("large independent module tasks page remaining conditions with exact affected hardware references", () => {
  const o = taskObservation(), ship = o.own[0]; ship.flight = { mode: "coast" };
  ship.inventory = Array.from({ length: 50 }, (_, i) => ({ id: `capture-${i}`, type: "capture", hp: 10,
    captureState: { flight: { mode: "capture", bodyId: "site" } } }));
  let args = { kind: "ship", id: ship.id, facet: "conditions" }, remaining = [], total;
  do {
    const page = P.inspect(P.commander(o), args);
    assert.ok(page.data.remaining.length <= 8);
    assert.ok(size(page) < 8192);
    assert.equal(page.data.counts.unmet + page.data.counts.unknown, page.data.total);
    remaining.push(...page.data.remaining); total = page.data.total; args = page.next;
  } while (args);
  assert.equal(remaining.length, total);
  assert.equal(new Set(remaining.map(r => r.moduleId)).size, 50);
});
test("resource margins remain module-local, derive physical cargo occupancy and distinguish unknown, inoperable and absent", () => {
  const o = taskObservation(), view = P.commander(o), r = P.resources(view, o.own[0]);
  assert.deepEqual(r.cargo, { status: "known", capacity: 1, loaded: 1, free: 1, loadedInoperable: 1 });
  assert.equal(r.modules.find(m => m.id === "laser").charge, undefined);
  assert.equal(r.modules.find(m => m.id === "laser").cooldown, undefined);
  assert.equal(r.modules.find(m => m.id === "laser").health.damage, 2);
  assert.equal(r.modules.find(m => m.id === "shield").cooldown.remaining, 10);
  assert.equal(r.laserBank, undefined);
  o.own[0].inventory.push({ id: "unknown-laser", type: "laser", hp: 10 });
  let unknown = P.resources(view, o.own[0]).modules.find(m => m.id === "unknown-laser");
  assert.equal(unknown.charge, undefined); assert.equal(unknown.cooldown, undefined);
  o.own[0].inventory = Array.from({ length: 26 }, (_, i) => ({ id: `laser-${i}`, type: "laser", hp: 10 }));
  let args = { kind: "ship", id: "a-0", facet: "resources" }, ids = [];
  do {
    const page = P.inspect(view, args);
    assert.ok(page.data.modules.length <= 8);
    assert.ok(size(page) < 8192);
    ids.push(...page.data.modules.map(m => m.id)); args = page.next;
  } while (args);
  assert.deepEqual(ids, o.own[0].inventory.map(m => m.id));
  assert.equal(P.resources(view, o.own[0]).cargo.status, "not-applicable");
  o.own[0].inventory = [{ id: "unknown-capture", type: "capture" }];
  assert.equal(P.resources(view, o.own[0]).cargo.capacity, null);
  assert.equal(P.resources(view, o.own[0]).cargo.free, null);
  o.own[0].inventory[0].hp = 10;
  delete o.relic.ownCargo;
  assert.equal(P.resources(view, o.own[0]).cargo.loaded, null);
  assert.equal(P.resources(view, o.own[0]).modules[0].cargo.occupied, null);
  o.own[0].flight = { mode: "capture", bodyId: "site" };
  assert.equal(P.conditions(view, o.own[0]).remaining.find(r => r.field === "emptySlot").status, "unknown");
  delete o.own[0].inventory;
  unknown = P.resources(view, o.own[0]);
  assert.equal(unknown.inventory, "unknown"); assert.equal(unknown.cargo.free, null);
});
test("resource page 1 summarizes every module type before paged rows; exact rows stay behind cursors", () => {
  const o = taskObservation(), view = P.commander(o);
  o.own[0].inventory = [...Array.from({ length: 15 }, (_, i) => ({ id: `drive-${i}`, type: "drive", hp: i === 3 ? 0 : 10, maxHp: 10 })),
    { id: "sensor-0", type: "sensor", hp: 10, maxHp: 10 },
    ...Array.from({ length: 4 }, (_, i) => ({ id: `laser-${i}`, type: "laser", hp: 10, maxHp: 10 })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: `shield-${i}`, type: "shield", hp: i ? 10 : 6, maxHp: 10, shieldCharge: 20 * (i + 1), shieldCapacity: 100 }))];
  const first = P.inspect(view, { kind: "ship", id: "a-0", facet: "resources" });
  assert.equal(first.data.byType.shield.count, 4);
  assert.deepEqual(first.data.byType.shield.charge, { min: 20, mean: 50, capacity: 100, coolingDown: 0 });
  assert.equal(first.data.byType.shield.damaged, 1);
  const { count, operational, destroyed } = first.data.byType.drive;
  assert.deepEqual({ count, operational, destroyed }, { count: 15, operational: 14, destroyed: 1 });
  assert.equal(first.data.byType.laser.health.min, 10);
  assert.ok(size(first) < 8192);
  const ids = [];
  for (let args = first.next, page = first; ; args = page.next) {
    ids.push(...page.data.modules.map(m => m.id));
    if (!args) break;
    page = P.inspect(view, args);
    assert.equal(page.data.byType, undefined, "later pages carry only exact rows");
  }
  assert.equal(ids.length, 24); assert.equal(new Set(ids).size, 24);
});
test("orders accepts the natural 'standing' facet; an unsupported facet returns the kind's list and a corrective call", () => {
  const o = taskObservation(), view = P.commander(o);
  const standing = P.inspect(view, { kind: "orders", id: "a-0", facet: "standing" });
  assert.equal(standing.facet, "summary");
  assert.deepEqual(standing.facetAlias, { requested: "standing", used: "summary" });
  assert.deepEqual(standing.data, P.inspect(view, { kind: "orders", id: "a-0" }).data);
  assert.throws(() => P.inspect(view, { kind: "orders", id: "a-0", facet: "resources" }), e => {
    const issue = e.issues[0];
    assert.deepEqual(issue.alternatives, ["summary", "full", "schedules", "defence", "effective-orders"]);
    assert.deepEqual(issue.retry, { kind: "orders", id: "a-0", facet: "summary" });
    assert.match(issue.recovery, /inspect \{"kind":"orders","id":"a-0","facet":"summary"\}/);
    return true;
  });
  assert.throws(() => P.inspect(view, { kind: "ship", id: "a-0", facet: "nonsense" }), e => e.issues[0].retry.facet === "summary");
});
test("grouped delivered events preserve critical subjects, chronology, known omissions and exact snapshot-bound drilldowns", t => {
  const o = largeObservation();
  o.events = Array.from({ length: 400 }, (_, i) => ({ type: "survey-progress", shipId: "a-0", bodyId: "site", time: 100 + i, value: i }));
  o.events.push({ type: "flight-failed", shipId: "a-0", reason: "timeout", time: 500, severity: "critical" },
    { type: "flight-failed", shipId: "a-1", reason: "timeout", time: 501, severity: "critical" },
    { type: "flight-failed", shipId: "a-0", reason: "impact", time: 502, severity: "critical" });
  o.turnReport = { notices: [{ type: "damage", shipId: "a-2", time: 503 }], omittedNotices: 13 };
  const view = P.commander(o), grouped = P.inspect(view, { kind: "events", facet: "groups" });
  assert.equal(grouped.records, 404); assert.equal(grouped.omittedRecords, 13);
  assert.equal(grouped.warnings.length, 4);
  assert.equal(grouped.data[0].severity, "critical");
  assert.equal(grouped.data.reduce((n, g) => n + g.count, 0), 404);
  const progress = grouped.data.find(g => g.type === "survey-progress");
  let args = progress.details, records = [];
  do {
    const page = P.inspect(view, args);
    assert.ok(page.data.length <= 16);
    records.push(...page.data); args = page.next;
  } while (args);
  assert.deepEqual(records.map(r => r.event), o.events.slice(0, 400));
  assert.deepEqual(records.map(r => r.eventId), Array.from({ length: 400 }, (_, i) => `events:${i}`));
  assert.throws(() => P.inspect(view, { kind: "events", id: progress.id, facet: "history" }), { code: "INVALID_COMMAND" });
  const later = clone(o); later.time++;
  assert.throws(() => P.inspect(P.commander(later), progress.details), { code: "INVALID_COMMAND" });
  const sameEpochChanged = clone(o); sameEpochChanged.events.reverse();
  assert.throws(() => P.inspect(P.commander(sameEpochChanged), progress.details), { code: "INVALID_COMMAND" },
    "A same-epoch changed/reordered collection cannot rebind an old group ID to different members.");
  assert.ok(size(grouped) < size(o.events) / 3);
  t.diagnostic(`Events raw=${size(o.events)} groups=${size(grouped)} bytes.`);
  o.events = Array.from({ length: 1000 }, (_, i) => ({ type: "damage", targetId: `a-${i % 50}`, time: 100 + i / 2,
    reason: "beam", severity: i % 2 ? "warning" : "critical" }));
  o.turnReport = null;
  let groupedArgs = { kind: "events", facet: "groups" }, groups = [];
  const first = P.inspect(P.commander(o), groupedArgs);
  assert.equal(first.data.length, 8); assert.equal(first.total, 50); assert.equal(first.omitted, 42);
  assert.equal(first.warningGroups, 50); assert.equal(first.omittedWarningGroups, 42);
  assert.ok(size(first) < 16384);
  do {
    const page = P.inspect(P.commander(o), groupedArgs);
    groups.push(...page.data); groupedArgs = page.next;
  } while (groupedArgs);
  assert.equal(groups.length, 50);
  assert.equal(groups.reduce((n, g) => n + g.count, 0), 1000);
  assert.equal(new Set(groups.map(g => g.targetId)).size, 50, "Damage to different hulls cannot collapse into one warning group.");
});
test("shared projections run without Node globals and serialize identically in the browser", () => {
  const browser = vm.createContext({ TextEncoder });
  for (const script of [
    "fleet-catalogue.js", "module-physics.js", "spectral-law.js", "ordinary-rules.js",
    "ordinary-parameters.js", "captain-schema.js", "wake-rules.js", "play-commands-core.js",
    "receiver-diagnostics.js", "contact-targeting.js", "system-formation.js",
    "pattern-schema.js", "captain-reflexes.js", "captain-orders.js", "play-commands.js",
    "play-state-combat.js", "play-state-situation.js", "play-state-inspect.js",
    "play-state-routes.js", "play-state-core.js", "play-state.js",
  ]) {
    vm.runInContext(fs.readFileSync(require.resolve(`../${script}`), "utf8"), browser, { filename: script });
  }
  const { CbeamsCaptainOrders: browserOrders, CbeamsCaptainSchema: browserSchema } = browser;
  const schema = require("../captain-schema.js"), policy = { ...schema.standingOrders(), preset: "armed-escort",
    orders: schema.presetOrders["armed-escort"] };
  for (const key of ["programClass", "programRouting"]) {
    assert.equal(browserOrders[key], browserSchema[key]);
    assert.equal(JSON.stringify(browserOrders[key](policy, { conversation: true })),
      JSON.stringify(schema[key](policy, { conversation: true })));
  }
  const raw = largeObservation(), forecast = preview();
  assert.equal(JSON.stringify(browser.CbeamsPlayState.compactAgentObservation(raw)), JSON.stringify(P.compactAgentObservation(raw)));
  assert.equal(JSON.stringify(browser.CbeamsPlayState.compactAgentPreview(forecast)), JSON.stringify(P.compactAgentPreview(forecast)));
  const tasks = taskObservation();
  tasks.events = [{ type: "damage", shipId: "a-0", time: 800 }];
  const nodeView = P.commander(tasks), browserView = browser.CbeamsPlayState.commander(tasks);
  for (const name of ["semanticSnapshot", "eventGroups"]) assert.equal(
    JSON.stringify(browser.CbeamsPlayState[name](browserView)), JSON.stringify(P[name](nodeView)));
  for (const name of ["conditions", "resources"]) assert.equal(
    JSON.stringify(browser.CbeamsPlayState[name](browserView, tasks.own[0])), JSON.stringify(P[name](nodeView, tasks.own[0])));
});
