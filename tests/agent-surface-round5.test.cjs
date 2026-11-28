"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Format = require("../agent-surface-format.cjs");
test("detailed validation groups warnings once with per-hull corrective calls and retrievable exact review", () => {
  const warning = shipId => ({ code: "OPTIONAL_REFLEX", message: "Optional response unavailable.", recovery: "Review before sealing.",
    shipIds: [shipId], blocking: false, correctiveCall: { tool: "set_captain_orders", ships: [shipId], preset: "evade-on-fire" } });
  const ships = ["one", "two", "three"], warnings = ships.map(warning);
  const raw = { draftId: "current", warnings, review: { warnings, coverage: { idle: ships.map(shipId => ({ shipId, capabilities: { drive: 5 } })) },
    ships: ships.map(shipId => ({ shipId, warnings: [warning(shipId)], effectiveOrders: { rows: [] } })) } };
  const shown = Format.project("validate_draft", raw);
  assert.equal(shown.warnings.length, 1);
  assert.equal(shown.review.warnings, undefined);
  assert.equal(shown.warnings[0].ships.length, 3);
  assert.deepEqual(shown.warnings[0].ships.map(row => row.shipId), ships);
  assert.equal(shown.warnings[0].ships[1].correctiveCall.arguments.ships[0], "two");
  assert.deepEqual(shown.review.coverage.idle, ships);
  assert.deepEqual(shown.review.details, { tool: "read_draft", arguments: { draftId: "current", facet: "validation" } });
  assert.equal(raw.review.ships[0].warnings.length, 1);
});
test("read_draft effective module records use the same lossless grouping as inspect", () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ record: "module-table", moduleId: `drive-${i}`, type: "drive",
    effective: { flight: { mode: "coast" } }, owner: "commander", blocked: [] }));
  const raw = { draftId: "draft", kind: "orders", facet: "effective-orders", data: [{ record: "overview" }, ...rows] };
  const shown = Format.project("read_draft", raw);
  assert.equal(shown.data[1].record, "module-table-group");
  assert.deepEqual(Format.expand(shown), raw);
});
test("bearing summaries keep one current measurement clock and observer without changing full evidence", () => {
  const row = { id: "bearing", kind: "bearing", epoch: 45.55, measurementEpoch: 45.55, stateEpoch: 45.55,
    receivedAt: 45.55, deliveredAt: 45.9, age: 14.450000000000003, evidenceAge: 14.450000000000003,
    x: null, y: null, vx: null, vy: null, positionSigma: null, velocitySigma: null, covariance: null,
    sourceId: "own", ownerId: "own", sensorSourceId: "own", origin: { observerId: "own", trackId: "bearing" },
    wedge: { direction: 0.000123456789, uncertainty: 0.004 }, bands: { epoch: 45.55, ageSeconds: 14.450000000000003 },
    provenance: { observedAt: 0.25, originId: "own" } };
  const summary = Format.project("inspect", { kind: "contact", facet: "summary", data: [row] }).data[0];
  assert.equal(summary.age, 14.45);
  assert.equal(summary.measurementEpoch, 45.55);
  assert.equal(summary.deliveredAt, 45.9);
  assert.equal(summary.observerId, "own");
  for (const key of ["x", "y", "vx", "vy", "epoch", "receivedAt", "stateEpoch", "evidenceAge", "sourceId", "ownerId", "sensorSourceId"])
    assert.equal(Object.hasOwn(summary, key), false, key);
  assert.equal(summary.bands.ageSeconds, undefined);
  assert.deepEqual(summary.wedge, row.wedge);
  assert.equal(summary.originProvenance.observedAt, 0.25);
  const full = { kind: "contact", facet: "full", data: [row] };
  assert.strictEqual(Format.project("inspect", full), full);
});
test("board templates retain real history and combat facts, omitting only quiet scaffolding", () => {
  const sites = ["site-one", "site-two"].map(bodyId => ({ bodyId, ownResult: null, lastMeasurementEpoch: null,
    historicalEvidence: { aging: 0, stale: 0, unknown: 0 },
    inspect: { kind: "board", id: bodyId, facet: "full" },
    threatPages: { kind: "board", id: bodyId, facet: "threats", snapshotId: "current" } }));
  const raw = { kind: "board", facet: "summary", data: { sites,
    combat: { window: null, ownPulsesEmitted: 0, hullColumns: "Static legend", basis: "Static basis" } } };
  const shown = Format.project("inspect", raw);
  assert.equal(shown.data.sitePages.idFrom, "site.bodyId");
  assert.equal(shown.data.sitePages.threatPages.snapshotId, "current");
  for (const site of shown.data.sites) for (const key of ["inspect", "threatPages", "ownResult", "lastMeasurementEpoch", "historicalEvidence"])
    assert.equal(site[key], undefined);
  assert.deepEqual(shown.data.combat.rules, { tool: "get_rules", arguments: { topic: "combat" } });
  raw.data.sites[0].historicalEvidence.aging = 1;
  raw.data.sites[0].lastMeasurementEpoch = 0;
  raw.data.combat.window = [0, 60]; raw.data.combat.ownPulsesEmitted = 1;
  const active = Format.project("inspect", raw);
  assert.equal(active.data.sites[0].historicalEvidence.aging, 1);
  assert.equal(active.data.sites[0].lastMeasurementEpoch, 0);
  assert.equal(active.data.combat.hullColumns, "Static legend");
});
test("situation scaffold cleanup preserves actual failures, omissions and damage", () => {
  const raw = { changes: { damage: { window: null, hpLost: null, modulesDestroyed: 0, destroyedShips: [] },
    coverage: { currentOmitted: { ships: 0, contacts: 0 }, baselineOmitted: { contacts: 1 } },
    flight: { rows: [{ shipId: "own", failure: {} }] }, capture: { rows: [], total: 0, omitted: 0 } } };
  const shown = Format.situation(raw);
  assert.equal(shown.changes.damage, undefined);
  assert.equal(shown.changes.capture, undefined);
  assert.equal(shown.changes.flight.rows[0].failure, undefined);
  assert.equal(shown.changes.coverage.currentOmitted, undefined);
  assert.equal(shown.changes.coverage.baselineOmitted.contacts, 1);
  raw.changes.damage.hpLost = 3; raw.changes.flight.rows[0].failure = { code: "GOAL_TIMEOUT" };
  const failure = Format.situation(raw);
  assert.equal(failure.changes.damage.hpLost, 3);
  assert.equal(failure.changes.flight.rows[0].failure.code, "GOAL_TIMEOUT");
});
