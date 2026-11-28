"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { pack } = require("../combat-checkpoint.js");
const { physicalAuditSupplement } = require("./late-world-timeline.cjs");
test("bounded audit supplement retains physical sample epochs and distinguishes missing event receipts", () => {
  const state = pack({ histories: new Map([["hull", [{ time: 1, alive: true }, { time: 1.1, alive: false }]]]),
    moduleHistories: new Map([["module", [{ time: 1, alive: true }, { time: 1.2, alive: false }]]]) });
  const checkpoint = { time: 12, runner: { state } }, world = { engagement: { originTime: 10, runnerCheckpoint: checkpoint },
    ships: [{ id: "hull", side: "a", captureReceipts: [{ at: 11.3, moduleId: "module" }] }], events: [], relics: [] };
  const result = physicalAuditSupplement(world, checkpoint, 10.5);
  assert.equal(result.accepted.summary.histories.storedEntries, 2);
  assert.deepEqual(result.accepted.transitions.map(row => [row.sourceLocalEpoch, row.firstChangedSampleAt, row.previousSampleAt]),
    [[1.1, 11.1, 11], [1.2, 11.2, 11]]);
  assert.equal(result.captureReceipts.length, 1);
  assert.equal(result.accepted.omittedTransitions, 0);
});
