"use strict";
require("../dev-flags.cjs").setDevFlags({ metrics: true });
const test = require("node:test"), assert = require("node:assert/strict");
const { spectralDuel } = require("./helpers/spectral-duel-fixture.cjs");
const { spectralReadoutContract, bandReadoutMeasurement, evaluateContract, compareReports, compactSummary } =
  require("../performance-contracts.cjs");
const Law = require("../spectral-law.js");

test("ordinary v18 spectral readouts are lazy: one 8-draw readout per admitted pooled return", async t => {
  const contract = spectralReadoutContract(), report = await spectralDuel();
  const result = evaluateContract(contract, report);
  t.diagnostic(JSON.stringify({ summary: compactSummary(result), counters: report.counters, timing: report.timing }));
  assert.equal(result.status, "PASS", JSON.stringify(result.missing.concat(result.violations)));
  assert.equal(contract.rulesVersion, 18);
  assert.ok(report.counters.spectralRays > report.counters.bandReadouts, "pooling precedes readout; rays are never read out individually");
  assert.equal(compareReports(report, structuredClone(report)).status, "COMPARABLE");
});

test("band readout counts are versioned: a missing or foreign meter is INCOMPLETE, never zero", async () => {
  assert.deepEqual(bandReadoutMeasurement(null, Law.readoutMeter()), { coverage: "unknown", bandReadouts: null, bandDraws: null });
  const foreign = { ...Law.readoutMeter(), coverage: "band-readout-v0" };
  assert.equal(bandReadoutMeasurement(foreign, Law.readoutMeter()).coverage, "unknown");
  const contract = spectralReadoutContract(), report = await spectralDuel();
  const unmetered = { ...report, metrics: {}, metricCoverage: { bandDrawsPerReadout: "unknown", readoutsPerSpectralPool: "unknown" },
    coverage: { ...report.coverage, counters: "unknown" } };
  const result = evaluateContract(contract, unmetered);
  assert.equal(result.status, "INCOMPLETE");
  assert.ok(result.missing.includes("metrics.bandDrawsPerReadout") && result.missing.includes("metricCoverage.readoutsPerSpectralPool"));
  // An eager per-ray implementation is a regression, not a recalibration.
  const eager = structuredClone(report); eager.metrics.readoutsPerSpectralPool = report.counters.spectralRays / report.counters.spectralPools;
  assert.equal(evaluateContract(contract, eager).status, "REGRESSION");
});

test("the same duel on explicit v17 performs no readouts and is not a v18 contract result", async () => {
  const contract = spectralReadoutContract(), report = await spectralDuel({ rulesVersion: 17 });
  assert.equal(report.counters.bandReadouts, 0);
  assert.equal(report.coverage.rulesVersion, 17);
  const result = evaluateContract(contract, report);
  assert.equal(result.status, "INCOMPLETE");
  assert.ok(result.missing.includes("coverage.rulesVersion"));
});
