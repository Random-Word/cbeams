"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const P = require("../play-state.js"), G = require("../game-model.js"), Commands = require("../play-commands.js");
function observation() {
  return { phase: "planning", side: "a", turn: 8, time: 600, rules: { version: 19, outerRadius: 4000000 },
    bodies: [{ id: "site", layer: 0, x: 0, y: 0, vx: 0, vy: 0, radius: 100 }],
    publicRelicSites: [{ bodyId: "site" }], contacts: [], relic: { ownCargo: [] },
    commandLimits: { defaultDuration: 600 }, own: [{
      id: "a-1", alive: true, x: 1000, y: 0, vx: 0, vy: 0, layer: 0,
      flight: { mode: "coast" }, systems: G.defaultOrders(),
      captain: { program: require("../captain-model.js").standingOrders(), revision: 0 }, inventory: [
        { id: "drive", type: "drive", hp: 18, maxHp: 18 },
        { id: "capture", type: "capture", hp: 35, maxHp: 35, cargo: false },
        { id: "laser", type: "laser", hp: 35, maxHp: 35 },
        { id: "sensor", type: "sensor", hp: 35, maxHp: 35 },
        { id: "shield", type: "shield", hp: 35, maxHp: 35, shieldCharge: 100, shieldCapacity: 130 }
      ] }] };
}
const brief = o => P.decisionTurnBrief(P.commander(o));
const allWarnings = b => [b.decisionBrief.mustSee, ...b.decisionBrief.exceptions].filter(Boolean);
function pages(view, args, context = {}) {
  let page = P.inspect(view, args, context), rows = [];
  for (;;) {
    rows.push(...page.data);
    if (!page.next) return rows;
    page = P.inspect(view, page.next, context);
  }
}
test("decision brief leads with loaded departure, keeps current exceptions and separates history", () => {
  const o = observation(), s = o.own[0];
  s.inventory[1].cargo = true; o.relic.ownCargo.push({ moduleId: "capture", cargoId: "own-cargo" });
  s.inventory[0].hp = 8; s.flight = { mode: "capture", bodyId: "site" };
  s.flightProgress = { status: "failed", failure: { reason: "timeout", time: 500 } };
  o.saved = false; o.transitionFailure = { code: "SAVE_FAILED", recovery: "Repair storage." };
  o.planningClock = { remainingSeconds: 45, incrementSeconds: 90, state: "running" };
  const b = brief(o), warnings = allWarnings(b);
  assert.equal(warnings[0].code, "LOW_PLANNING_CLOCK");
  assert.deepEqual(warnings.find(w => w.code === "CARGO_DEPARTURE_REVIEW").shipIds, ["a-1"]);
  for (const code of ["OWN_DAMAGED_HARDWARE", "OWN_ORDERS_NEED_REVIEW", "SAVE_FAILED"])
    assert.ok(warnings.some(w => w.code === code), code);
  assert.ok(warnings.every(w => w.inspect?.kind || w.correctiveCall?.tool));
  assert.equal(b.decisionBrief.commitment.clock.remainingSeconds, 45);
  assert.equal(b.decisionBrief.tasks.rows[0][b.decisionBrief.tasks.columns.indexOf("cargo")], 1);
  assert.equal(b.history.inspect.kind, "events");
  const acquisition = warnings.findIndex(w => /ACQUISITION|EXCAVATION/.test(w.code));
  if (acquisition !== -1) assert.ok(acquisition > 0);
});
test("damage brief identifies surviving warhead hulls that lost all their own drives", () => {
  const o = observation(), template = o.own[0];
  const drive = (id, hp, extra) => ({ id, type: "drive", hp, maxHp: 18, ...extra });
  const warhead = (id, hp, extra) => ({ id, type: "warhead", hp, maxHp: 10, ...extra });
  const hull = (id, inventory, extra) => ({ ...template, id: `a-${id}`, inventory, ...extra });
  o.own = [
    hull(1, [drive("d1", 0), drive("d1-spare", 8), warhead("w1", 10)]),
    hull(4, [drive("d4", 0, { burnedOutAt: 400 }), warhead("w4", 8)], { flightProgress: { status: "failed" } }),
    hull(2, [drive("d2", 0), warhead("w2", 10), drive("stowed-d2", 18, { payloadId: "stowed" })],
      { flightProgress: { status: "running" }, vx: 60 }),
    hull(3, [warhead("w3", 9)]),
    hull(5, [drive("d5", 0), warhead("w5", 0)], { alive: false }),
    hull(6, [drive("d6", 0), warhead("stowed-w6", 10, { payloadId: "stowed" })]),
    hull(7, [drive("stowed-d7", 0, { payloadId: "stowed" }), warhead("w7", 10)]),
  ];
  const view = P.commander(o), b = P.decisionTurnBrief(view), warnings = allWarnings(b);
  const damage = warnings.find(w => w.code === "OWN_DAMAGED_HARDWARE");
  assert.deepEqual(damage.newPoweredStrikeUnavailable, { shipIds: ["a-2", "a-4"], omittedHulls: 0 });
  assert.match(damage.message, /live warheads.*cannot take a new powered strike: all drives lost/);
  assert.deepEqual(damage.inspect, { tool: "inspect", kind: "ship", id: "a-2", facet: "resources" });
  const { tool, ...inspect } = damage.inspect;
  assert.equal(P.inspect(view, inspect).data.newPoweredStrikeUnavailable, "all-drives-lost");
  assert.equal(P.inspect(view, { ...inspect, id: "a-1" }).data.newPoweredStrikeUnavailable, undefined);
  assert.deepEqual(warnings.find(w => w.code === "OWN_ORDERS_NEED_REVIEW").shipIds, ["a-4"]);
  const tasks = b.decisionBrief.tasks;
  assert.equal(tasks.rows.find(row => row[0] === "a-2")[tasks.columns.indexOf("status")], "running");
});
test("drive-loss selection stays bounded for a full strike wing and omitted hulls remain inspectable", () => {
  const o = observation(), n = Commands.missileStrikeRequest.properties.shipIds.maxItems;
  const ids = Array.from({ length: n }, (_, i) => `a-${String(i + 1).padStart(2, "0")}`);
  o.own = [...ids].reverse().map(id => ({ ...o.own[0], id, inventory: [
    { id: `${id}-drive`, type: "drive", hp: 0, maxHp: 18 },
    { id: `${id}-payload`, type: "warhead", hp: 10, maxHp: 10 },
  ] }));
  const view = P.commander(o), damage = allWarnings(P.decisionTurnBrief(view)).find(w => w.code === "OWN_DAMAGED_HARDWARE");
  assert.deepEqual(damage.newPoweredStrikeUnavailable, { shipIds: ids.slice(0, 4), omittedHulls: n - 4 });
  assert.ok(Buffer.byteLength(JSON.stringify(damage)) < 512);
  const omitted = damage.shipIds.find(id => !damage.newPoweredStrikeUnavailable.shipIds.includes(id));
  const { tool, ...inspect } = damage.inspect;
  assert.equal(P.inspect(view, { ...inspect, id: omitted }).data.newPoweredStrikeUnavailable, "all-drives-lost");
});
test("quiet continuation distinguishes completed routes, unassigned hulls and deliberate reserves", () => {
  const o = observation();
  o.own.push({ ...structuredClone(o.own[0]), id: "a-2", captain: {
    commanderHold: { since: 500, sinceTurn: 7, at: 500, purpose: "Guard gateway", statedAt: 500, reviewAt: 900 } } });
  o.own[0].flight = { mode: "sequence", legs: [{ mode: "burn", duration: 10, x: 1, y: 0 }] };
  o.own[0].flightProgress = { status: "complete", index: 1 };
  const b = brief(o);
  const task = (id, field) => b.decisionBrief.tasks.rows.find(row => row[0] === id)[b.decisionBrief.tasks.columns.indexOf(field)];
  assert.equal(task("a-1", "status"), "complete-coasting");
  assert.equal(task("a-1", "task"), "idle-no-task");
  assert.equal(task("a-2", "task"), "deliberate-reserve");
  assert.equal(task("a-2", "reserve").purpose, "Guard gateway");
});
test("late delivered threats retain measurement age, uncertainty and receiver provenance; hidden truth cannot change projections", () => {
  const o = observation();
  o.contacts = [{ id: "local", kind: "track", ownerId: "a-1", observationId: "original",
    x: 1500, y: 0, vx: -1, vy: 0, layer: 0, epoch: 550, measurementEpoch: 550, deliveredAt: 600,
    positionSigma: 120, velocitySigma: .1, probability: .9 }];
  const v = P.commander(o), b = brief(o), rows = pages(v, { kind: "ship", id: "a-1", facet: "defense" });
  const evidence = rows.find(r => r.record === "delivered-evidence");
  assert.equal(evidence.ageSeconds, 50); assert.equal(evidence.deliveredAt, 600);
  assert.equal(evidence.positionSigma, 120); assert.equal(evidence.receiverId, "a-1");
  o.enemy = [{ id: "hidden", x: 1000, hp: 0 }]; o.hiddenSiteOccupancy = { site: true };
  assert.deepEqual(brief(o), b);
  assert.deepEqual(pages(P.commander(o), { kind: "ship", id: "a-1", facet: "defense" }), rows);
  assert.deepEqual(pages(P.commander(o), { kind: "ship", id: "a-1", facet: "departure" }),
    pages(v, { kind: "ship", id: "a-1", facet: "departure" }));
  o.contacts[0].measurementEpoch = 600;
  assert.notDeepEqual(brief(o), b, "delivered evidence changes the brief");
});
test("kind-specific discovery and rejected facets provide concrete supported recovery", () => {
  const view = P.commander(observation());
  const registry = P.inspect(view, { kind: "rules", facet: "facets" }).data;
  assert.deepEqual(registry, P.kindFacets);
  for (const [kind, facets] of Object.entries(registry)) {
    for (const facet of facets) {
      try { P.inspect(view, { kind, facet }); }
      catch (error) {
        assert.equal(error.code, "INVALID_COMMAND", `${kind}/${facet} must return data or structured argument recovery`);
        assert.ok(!error.issues?.some(i => i.path === "facet"), `${kind}/${facet} is registered, not a facet rejection`);
      }
    }
    assert.throws(() => P.inspect(view, { kind, facet: "not-a-facet" }), error => {
      assert.deepEqual(error.issues[0].validFacets, facets);
      assert.equal(error.issues[0].correctiveCall.kind, kind);
      assert.ok(facets.includes(error.issues[0].correctiveCall.facet));
      return true;
    });
  }
  for (const kind of ["ship", "flight"]) assert.throws(() => P.inspect(view, { kind, id: "a-1", facet: "escape" }),
    error => error.issues[0].validFacets.includes("summary") && !error.issues[0].validFacets.includes("escape") &&
      error.issues[0].correctiveCall.kind === "officers" && error.issues[0].correctiveCall.facet === "escape");
  assert.ok(registry.officers.includes("escape"));
});
test("task facets reuse effective settings and ownership, and never forecast implicitly", () => {
  const o = observation(), ship = o.own[0];
  ship.flightOwner = { kind: "captain", decisionId: "own-decision", at: 590 };
  ship.systemOwners = { laser: { enabled: { kind: "response", responseId: "hold-fire", at: 590 } } };
  ship.inventory.find(m => m.id === "laser").mission = { enabled: false };
  ship.captain = { pending: { applyAt: 620, orders: { systems: { shield: { enabled: false } } } } };
  const view = P.commander(o), expected = Commands.effectiveOrderTable(ship, { patch: {}, time: 600 });
  const defense = pages(view, { kind: "ship", id: ship.id, facet: "defense" });
  for (const row of defense.filter(r => r.record === "module")) {
    const source = expected.rows.find(r => r.moduleId === row.moduleId);
    assert.deepEqual(row.effective, source.effective); assert.deepEqual(row.writer, source.writer);
  }
  assert.ok(defense.some(r => r.conditional?.some(c => c.id === "pending-captain-amendment")));
  const departure = pages(view, { kind: "ship", id: ship.id, facet: "departure" });
  assert.deepEqual(departure[0].installedFlightOwner, ship.flightOwner);
  assert.equal(departure.find(r => r.record === "extraction").outerRadiusKm, 4000000);
  assert.equal(departure.find(r => r.record === "preview").status, "absent");
});
test("commitment ledger fences edits, replacement, boundaries, uncertain receipts and saved forecasts", () => {
  const o = observation(), view = P.commander(o), snapshotId = P.snapshot(view);
  o.own.push({ ...structuredClone(o.own[0]), id: "a-2" });
  const draft = { id: "draft", revision: 1, snapshotId, hash: "hash1", input: { phase: "orders", turn: 8,
    command: { duration: 600, groups: [{ shipIds: ["a-1"], systems: { laser: { enabled: false } } }], hold: ["a-2"] } } };
  // The actual view includes both own hulls at its named boundary.
  const v = P.commander(o); draft.snapshotId = P.snapshot(v);
  let l = P.commitmentLedger(v, draft);
  assert.equal(l.installed, false); assert.deepEqual(l.changes[0].fields, ["systems.laser.enabled"]);
  assert.deepEqual(l.deliberateReserves, ["a-2"]); assert.equal(l.next.tool, "validate_draft");
  assert.equal(l.next.hash, undefined, "validate_draft rejects a hash argument");
  assert.equal(P.decisionTurnBrief(v, { draft }).decisionBrief.commitment.next.snapshotId, draft.snapshotId);
  const wireError = require("../officer-context.cjs").toolError(Object.assign(new Error("Correct this draft."),
    { code: "INVALID_COMMAND", commitment: l }));
  assert.deepEqual(wireError.commitment, l, "validation errors retain the ledger and explicit recovery path");
  draft.valid = true; draft.validation = { hash: draft.hash, snapshotId: draft.snapshotId };
  draft.latestValidation = { ...draft.validation, valid: true };
  const preview = { previewId: "p", snapshotId: draft.snapshotId, draftHash: draft.hash, horizonSeconds: 600,
    scope: "draft-command", shipIds: ["a-1"], assumptions: ["constant-velocity contacts", "uncontested capture"] };
  l = P.commitmentLedger(v, draft, { savedPreview: preview });
  assert.equal(l.validation.status, "passed"); assert.equal(l.next.tool, "seal_draft");
  assert.equal(l.preview.status, "compatible");
  assert.deepEqual(l.preview.assumptions, preview.assumptions);
  assert.equal(P.savedPreviewStatus(v, draft, { ...preview, alternatives: ["alternate"] }).status, "alternatives-only");
  assert.equal(P.savedPreviewStatus(v, draft, { ...preview, scope: "propulsion-loss-counterfactual" }).status, "counterfactual-or-unknown-scope");
  assert.equal(P.savedPreviewStatus(v, draft, preview, "a-2").status, "outside-preview-scope");
  draft.hash = "hash2"; draft.revision++; draft.valid = false;
  l = P.commitmentLedger(v, draft, { savedPreview: preview });
  assert.equal(l.validation.latest.hash, "hash1"); assert.equal(l.validation.stale, true);
  assert.equal(l.preview.status, "stale-draft"); assert.equal(l.next.tool, "validate_draft");
  assert.equal(P.commitmentLedger(v, draft, { pendingMutation: true }).next.tool, "recovery_status");
  const later = P.commander({ ...o, time: 601, turn: 9 });
  assert.equal(P.commitmentLedger(later, draft, { savedPreview: preview }).preview.status, "stale-boundary");
  assert.equal(P.commitmentLedger(later, draft).next.tool, "situation");
  assert.equal(P.commitmentLedger(v, { ...draft, id: "replacement" }).draftId, "replacement");
  const sealed = P.commitmentLedger(P.commander({ ...o, submitted: true }), draft);
  assert.equal(sealed.status, "sealed-awaiting-application");
  assert.equal(sealed.installed, false); assert.equal(sealed.next.tool, "situation");
  assert.ok(sealed.blockers.some(b => b.code === "BOUNDARY_SEALED"));
});
test("ledger edits expose installed preset/rule writers and completed mission ownership", () => {
  const o = observation(), ship = o.own[0], Orders = require("../captain-orders.js");
  ship.flight = { mode: "sequence", legs: [{ mode: "coast", duration: 10 }] };
  ship.flightProgress = { status: "complete", index: 1 };
  const shield = ship.inventory.find(m => m.type === "shield");
  shield.mission = { strategy: "sync-open" };
  shield.missionOwners = { strategy: { kind: "response", id: "hold-site-bank", source: "preset:hold-site", at: 590 } };
  ship.captain.program = Orders.compile({ preset: "hold-site", params: { shieldFraction: .45 } }, ship);
  const view = P.commander(o), draft = { id: "owned", snapshotId: P.snapshot(view), hash: "owned",
    input: { command: { groups: [{ shipIds: [ship.id], systems: { shield: { strategy: "steady" } } }] } } };
  const ledger = P.commitmentLedger(view, draft), ownership = ledger.ownership[0];
  assert.equal(ownership.flight.continuation, "completed-mission-not-restarted");
  assert.equal(ownership.flight.staged, false);
  const affected = ownership.affectedModules.find(m => m.moduleId === shield.id);
  assert.equal(typeof affected.writer === "string" ? affected.writer : affected.writer.strategy,
    "module/commander(draft)", "the edit replaces the old module writer");
  assert.ok(affected.conditional.some(r => r.source === "preset:hold-site"));
  assert.ok(affected.conditional.every(r => r.programStatus === "installed"));
  assert.ok(P.compactCommitment(ledger).ownership.some(r => r.shipId === ship.id));
});
test("task inspection pages large own programs losslessly and captains see only their receiver evidence", () => {
  const o = observation(), ship = o.own[0];
  ship.flight = { mode: "sequence", legs: Array.from({ length: 60 }, (_, i) => ({
    mode: "coast", duration: 60, note: `leg-${i}:` + "own ".repeat(600) })) };
  const view = P.commander(o), rows = pages(view, { kind: "ship", id: ship.id, facet: "departure" });
  const routeFields = rows.filter(r => r.record === "route-field" && r.path[0] === "flight");
  assert.ok(routeFields.length > 60);
  assert.ok(rows.every(r => Buffer.byteLength(JSON.stringify(r)) < 2800));
  assert.equal(routeFields.filter(r => r.path.at(-1) === "mode").length, 61);
  const receiver = P.captain({ time: 600, own: ship, bodies: o.bodies,
    public: { rules: o.rules }, standingOrders: { responses: [], authority: {} },
    contacts: [{ id: "bearing", kind: "bearing", epoch: 570, deliveredAt: 600, bearing: .2, bearingSigma: .1 }],
    intelligence: {} });
  const defense = pages(receiver, { kind: "ship", id: ship.id, facet: "defense" });
  const evidence = defense.find(r => r.record === "delivered-evidence");
  assert.equal(evidence.ageSeconds, 30);
  assert.equal(evidence.geometry.reason, "bearing-only-or-missing-position");
  assert.equal(evidence.geometry.rangeKm, undefined);
  const receiverRegistry = P.inspect(receiver, { kind: "rules", facet: "facets" }).data;
  assert.throws(() => P.inspect(receiver, { kind: "contact", facet: "bad" }),
    error => JSON.stringify(error.issues[0].validFacets) === JSON.stringify(receiverRegistry.contact));
  assert.throws(() => P.inspect(receiver, { kind: "ship", id: "a-2", facet: "defense" }), { code: "INVALID_COMMAND" });
});
