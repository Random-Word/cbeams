"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Format = require("../agent-surface-format.cjs"), Play = require("../play-state.js");
test("commander forecast and validation publication accept a summarized fleet commitment", async () => {
  const { present } = require("../commander-tool-contract.cjs");
  const { ResultStore } = require("../officer-context.cjs");
  const changes = Array.from({ length: 16 }, (_, i) => ({
    shipIds: [`hull-${i}`], fields: ["flight", "systems.sensor", "systems.shield", "moduleMissions.capture", "captain"],
    reason: "Coordinate the current flight and module orders with the fleet's reviewed standing plan.",
  }));
  const commitment = { draftId: "draft", validation: { status: "passed" }, preview: { status: "fresh" },
    changes, blockers: [], ownership: [] };
  for (const [name, value, summarize] of [
    ["preview_draft", { previewId: "kept", decisionRoutes: [], commitment }, Play.previewSummary],
    ["validate_draft", { draftId: "draft", valid: true, commitment },
      value => ({ draftId: value.draftId, valid: value.valid, commitment: Play.compactCommitment(value.commitment) })],
  ]) {
    const tool = present(name, { call: async () => value, summary: summarize });
    const full = await tool.call();
    const summary = tool.summary(full, 16384);
    if (name === "validate_draft") assert.equal(summary.commitment.changes.hulls, changes.length);
    assert.equal(summary.commitment.details.tool, "read_draft");
    const result = new ResultStore().publish(full, 16384, summary);
    assert.equal(result.previewId ?? result.valid, value.previewId ?? value.valid);
  }
});
test("full-review and timeline navigation goes directly to the saved validation review", () => {
  const full = { valid: true, draftId: "draft", snapshotId: "snapshot", warnings: [], review: { ships: [
    { shipId: "own", change: "continued", warnings: [], information: [], shieldTimeline: { summary: "One bank" },
      effectiveOrders: { rows: [{ moduleId: "shield", type: "shield", effective: { enabled: true } }] } },
  ], globalBlockers: [] } };
  const summary = Play.validationSummary(full, 16384);
  const expected = { tool: "read_draft", arguments: { draftId: "draft", facet: "validation" } };
  assert.deepEqual(summary.detail, expected);
  assert.deepEqual(summary.shields.detail, expected);
  assert.deepEqual(summary.effectiveOrders.detail, expected);
  const deployment = Play.validationSummary({ valid: true, draftId: "deployment", snapshotId: "now", spent: 25, warnings: [] });
  assert.deepEqual(deployment.detail, { tool: "validate_draft",
    arguments: { draftId: "deployment", snapshotId: "now", detail: true } });
  full.formations = [{ shipId: "own" }];
  const forecast = Play.validationSummary(full, 16384);
  assert.equal(forecast.diagnostics.tool, "validate_draft");
  assert.equal(forecast.diagnostics.arguments.detail, true);
});
test("exact validation shares headers, warning definitions and per-hull constants without losing differing values", () => {
  const warning = shipId => ({ code: "REVIEW", shipId, message: "Review this condition.", recovery: "Inspect before sealing.", amount: shipId === "one" ? 1 : 2 });
  const coverage = { total: 2, idle: [{ shipId: "one", capabilities: { drive: 3 } }] };
  const raw = { draftId: "draft", revision: 3, hash: "hash", snapshotId: "snapshot", valid: true,
    validation: { hash: "hash", snapshotId: "snapshot" }, coverage, warnings: [],
    commitment: { draftId: "draft", revision: 3, hash: "hash", snapshotId: "snapshot", draftSnapshotId: "snapshot",
      validation: { latest: { hash: "hash", snapshotId: "snapshot", revision: 3, valid: true } } },
    review: { coverage, warnings: ["one", "two"].map(warning),
      ships: ["one", "two"].map(shipId => ({ shipId, warnings: [warning(shipId)], flight: "standing-clocks-preserved",
        effectiveOrders: { at: 0, status: "draft-not-installed", meaning: "One row per physical module.",
          rows: Array.from({ length: 5 }, (_, i) => ({ moduleId: `${shipId}-${i}`, type: "drive", effective: { power: i } })) },
        stationCapture: { assumptions: "Uncontested travel estimate.", progress: shipId === "one" ? 10 : 20 },
        shieldTimeline: { basis: "Own scheduled exposure, not survival.", charge: shipId === "one" ? 0 : 1 } })) } };
  const shown = Format.project("read_draft", raw), expanded = Format.expand(shown);
  assert.equal(shown.coverage, undefined);
  for (const key of ["draftId", "revision", "hash", "snapshotId", "draftSnapshotId"]) assert.equal(shown.commitment[key], undefined);
  assert.deepEqual(shown.validation, { matchesDraft: true });
  assert.equal(shown.review.warnings.length, 1);
  assert.equal(shown.review.warnings[0].ships.length, 2);
  for (const [i, ship] of expanded.review.ships.entries()) {
    assert.deepEqual(ship.warnings, ["REVIEW"]);
    assert.deepEqual(ship.effectiveOrders.rows, raw.review.ships[i].effectiveOrders.rows);
    assert.equal(ship.stationCapture.progress, raw.review.ships[i].stationCapture.progress);
    assert.equal(ship.shieldTimeline.charge, raw.review.ships[i].shieldTimeline.charge);
    assert.equal(expanded.review.warnings[0].ships[i].amount, i + 1);
  }
  assert.equal(shown.review.legend.effectiveOrders, raw.review.ships[0].effectiveOrders.meaning);
  assert.equal(shown.review.legend.stationCapture, raw.review.ships[0].stationCapture.assumptions);
  assert.equal(shown.review.legend.shieldTimeline, raw.review.ships[0].shieldTimeline.basis);
  raw.commitment.snapshotId = "new-snapshot";
  raw.validation.hash = "previous-hash";
  raw.coverage = { ...coverage, total: 3 };
  const stale = Format.project("read_draft", raw);
  assert.equal(stale.commitment.snapshotId, "new-snapshot");
  assert.equal(stale.validation.hash, "previous-hash");
  assert.equal(stale.coverage.total, 3);
});
test("friendly report kinematics are counted without consuming digest slots or hiding hostile evidence", () => {
  const own = { id: "own", alive: true, layer: 0, x: 0, y: 0, vx: 1, vy: 0, inventory: [], systems: {}, flight: { mode: "coast" } };
  const view = Play.commander({ phase: "planning", turn: 1, time: 60, own: [own], bodies: [], contacts: [] });
  const before = Play.semanticSnapshot(view);
  before.evidence = [{ id: JSON.stringify(["friendly", "own", "ally", null]), state: { kind: "friendly", epoch: 59, x: 1, y: 2, vx: 3, vy: 4 } },
    { id: JSON.stringify(["bearing", "own", "contact", null]), state: { kind: "bearing", epoch: 59 } }];
  const current = structuredClone(before);
  current.snapshotId = "different"; current.epoch = 61;
  for (const key of ["epoch", "x", "y", "vx", "vy"]) current.evidence[0].state[key] += 1;
  current.evidence[1].state.epoch = 60;
  current.ships[0].state.failure = { code: "GOAL_TIMEOUT" };
  delete current.signatures.evidence; delete current.signatures.ships;
  const digest = Play.decisionSituation(view, { current, baseline: before }).changes.digest;
  assert.equal(digest.ownReportUpdates, 5);
  assert.equal(digest.navigationUpdates, 5);
  assert.ok(digest.changes.some(row => row.field === "failure" && row.after.code === "GOAL_TIMEOUT"));
  assert.ok(digest.changes.some(row => row.subject === "evidence" && JSON.parse(row.id)[0] === "bearing"));
  assert.equal(digest.changes.some(row => row.subject === "evidence" && JSON.parse(row.id)[0] === "friendly"), false);
  assert.equal(digest.omitted, 0);
});
test("reset acknowledgement skips raw retention but forecast projections retain their existing policy", async () => {
  const S = require("../system-model.js"), C = require("../captain-model.js"), O = require("../officer-policy.cjs");
  const world = S.create(1573, 25);
  for (const side of ["a", "b"]) S.deploy(world, side, S.initialPlan(side, world.entryBearings[side], world.arrival));
  const packet = C.observation(world, S, world.ships[0]);
  packet.standingOrders = { ...world.ships[0].captain.program,
    authority: { flightModes: ["coast"], systems: [], moduleMissions: false, amendOrders: false } };
  const { tools } = O.toolsFor(packet, { tools: {} });
  assert.equal(tools.stage_actions.retainRaw({ staged: false, reset: true }), false);
  assert.equal(tools.stage_actions.retainRaw({ staged: true, forecast: { paths: [] } }), true);
  const { serveTools } = require("../officer-acp.cjs"), { ResultStore } = require("../officer-context.cjs");
  const bridge = await serveTools(tools, AbortSignal.timeout(5000), 8, new ResultStore());
  try {
    const response = await (await fetch(bridge.config.url, { method: "POST",
      headers: { ...bridge.config.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "stage_actions", arguments: { changes: [{ action: "reset" }] } } }) })).json();
    assert.equal(response.result.isError, undefined);
    const value = JSON.parse(response.result.content[0].text);
    assert.equal(value.reset, true); assert.equal(value.staged, false);
    assert.equal(value.rawAccess, undefined);
  } finally { await bridge.close(); }
});
test("quiet null combat counters and SNR rounding do not change full evidence or actual measurements", () => {
  const raw = { kind: "board", facet: "summary", data: { sites: [{ bodyId: "site" }],
    combat: { window: null, ownPulsesEmitted: 0, ownHpLost: null, receivedEnemyLight: null, shieldAbsorptionEvents: 2 } } };
  const board = Format.project("inspect", raw);
  assert.equal(board.data.combat.ownHpLost, undefined);
  assert.equal(board.data.combat.receivedEnemyLight, undefined);
  assert.equal(board.data.combat.shieldAbsorptionEvents, 2);
  const contact = { kind: "contact", facet: "summary", data: [
    { id: "bearing", kind: "bearing", rangeDiagnosis: { ranging: { delivered: { signalSNR: 4.282773943027221 } } } },
  ] };
  assert.equal(Format.project("inspect", contact).data[0].rangeDiagnosis.ranging.delivered.signalSNR, 4.283);
  assert.equal(Format.project("inspect", { ...contact, facet: "full" }).data[0].rangeDiagnosis.ranging.delivered.signalSNR, 4.282773943027221);
});
