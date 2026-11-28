"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { spectralReadoutContract, evaluateContract, compareReports, compactSummary, formatSummary } = require("../performance-contracts.cjs");
function complete(contract = spectralReadoutContract()) {
  return { workload: structuredClone(contract.workload),
    identity: { build: "test-build", policy: "band-readout-v1", worker: "main-isolate" },
    coverage: { status: "complete", counters: "complete", quality: "complete", rulesVersion: contract.rulesVersion,
      actualSimulatedSeconds: contract.workload.durationSeconds },
    metrics: Object.fromEntries(contract.metrics.map(rule => [rule.name, rule.max])),
    metricCoverage: Object.fromEntries(contract.metrics.map(rule => [rule.name, "complete"])),
    quality: Object.fromEntries(contract.quality.map(name => [name, true])) };
}
test("a contract without rules is incomplete; evaluation never updates its own limit", () => {
  const contract = spectralReadoutContract(), unnamed = spectralReadoutContract();
  delete unnamed.rulesVersion;
  const result = evaluateContract(unnamed, complete(contract));
  assert.equal(result.status, "INCOMPLETE"); assert.ok(result.missing.includes("contract.rulesVersion"));
  assert.equal(evaluateContract(contract, complete(contract)).status, "PASS");
  const report = complete(contract); report.metrics.bandDrawsPerReadout = 16;
  const regression = evaluateContract(contract, report);
  assert.equal(regression.status, "REGRESSION");
  assert.deepEqual(regression.violations[0], { name: "bandDrawsPerReadout", actual: 16, limit: 8, ratio: 2 });
  assert.equal(contract.metrics[0].max, 8, "evaluation cannot update its own baseline");
});
test("missing, invalid, censored and wrong-scenario measurements are incomplete, never zero", () => {
  for (const value of [undefined, null, NaN, Infinity, -1, "0"]) {
    const report = complete(); report.metrics.bandDrawsPerReadout = value;
    const result = evaluateContract(spectralReadoutContract(), report);
    assert.equal(result.status, "INCOMPLETE"); assert.equal(result.measurements[0].actual, null);
  }
  const invalidContract = spectralReadoutContract(); invalidContract.metrics[0].max = Infinity;
  assert.equal(evaluateContract(invalidContract, complete()).status, "INCOMPLETE");
  for (const mutate of [
    report => { report.coverage.status = "timeout"; },
    report => { report.coverage.actualSimulatedSeconds = 59; },
    report => { delete report.identity.build; },
    report => { report.workload.seed++; },
    report => { report.workload.initialConditions = "sensors-disabled"; },
    report => { report.coverage.counters = "partial"; },
    report => { report.coverage.quality = "unknown"; },
    report => { delete report.metricCoverage.readoutsPerSpectralPool; },
    report => { delete report.quality.tacticalLane; },
    report => { delete report.coverage.rulesVersion; },
    report => { report.coverage.rulesVersion = 17; },
  ]) {
    const report = complete(); mutate(report);
    assert.equal(evaluateContract(spectralReadoutContract(), report).status, "INCOMPLETE");
  }
});
test("CLI exposes PASS, REGRESSION and INCOMPLETE as distinct process exit codes", t => {
  const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
  const { spawnSync } = require("node:child_process");
  const root = path.resolve(__dirname, ".."), directory = path.join(root, ".test-work");
  fs.mkdirSync(directory, { recursive: true });
  const filename = path.join(directory, `contract-cli-${crypto.randomUUID()}.json`);
  t.after(() => fs.rmSync(filename, { force: true }));
  for (const [expected, mutate] of [
    [0, () => {}],
    [1, report => { report.metrics.readoutsPerSpectralPool++; }],
    [2, report => { delete report.metrics.readoutsPerSpectralPool; }],
  ]) {
    const report = complete(); mutate(report); fs.writeFileSync(filename, JSON.stringify(report));
    const result = spawnSync(process.execPath, [path.join(root, "performance-contracts.cjs"), filename], {
      cwd: root, encoding: "utf8" });
    assert.equal(result.status, expected, result.stderr);
    assert.match(result.stdout, /^(?:PASS|REGRESSION|INCOMPLETE) ordinary-spectral-readout@1/);
    assert.ok(Buffer.byteLength(result.stdout) < 8192);
  }
});
test("cheap but blind runs fail the coupled gameplay gates", () => {
  const report = complete(); report.metrics.readoutsPerSpectralPool = 0; report.quality.spectralEvidenceDelivered = false;
  assert.equal(evaluateContract(spectralReadoutContract(), report).status, "REGRESSION");
});
test("reviewed changes may raise a versioned budget without changing earlier contracts", () => {
  const original = spectralReadoutContract(), reviewed = structuredClone(original), report = complete(original);
  reviewed.version++; reviewed.metrics[1].max = 2;
  reviewed.rationale = "Reviewed new readout law; paired detection-latency, CPU and RSS evidence required.";
  reviewed.calibration = "example reviewed revision, not a calibration result";
  report.metrics.readoutsPerSpectralPool = 2;
  assert.equal(evaluateContract(original, report).status, "REGRESSION");
  assert.equal(evaluateContract(reviewed, report).status, "PASS");
});
test("different workloads and policies are explicitly not comparable; builds may change", () => {
  const reference = complete(), candidate = complete(); candidate.identity.build = "next-build";
  assert.equal(compareReports(reference, candidate).status, "COMPARABLE");
  for (const mutate of [
    report => { report.identity.policy = "legacy"; },
    report => { report.identity.worker = "node-worker-threads:4"; },
    report => { report.workload.durationSeconds = 600; },
    report => { report.coverage.counters = "partial"; },
    report => { report.coverage.actualSimulatedSeconds = 59; },
    report => { report.coverage.quality = "unknown"; },
    report => { report.identity.policy = "x".repeat(161); },
    report => { delete report.metricCoverage.readoutsPerSpectralPool; },
    report => { delete report.coverage.rulesVersion; },
    report => { report.coverage.rulesVersion = 17; },
  ]) {
    const changed = structuredClone(candidate); mutate(changed);
    assert.equal(compareReports(reference, changed).status, "NOT_COMPARABLE");
  }
});
test("summary has bounded tops and never copies raw worlds, credentials or per-hull diagnostics", () => {
  const report = complete(); report.world = { secret: "NEVER" }; report.credential = "NEVER";
  report.metrics.rawEvents = Array.from({ length: 10000 }, () => "NEVER");
  const result = evaluateContract(spectralReadoutContract(), report);
  result.coverage.world = "NEVER";
  for (let i = 0; i < 100; i++) result.missing.push("x".repeat(10000));
  const summary = compactSummary(result), json = JSON.stringify(summary);
  assert.ok(Buffer.byteLength(json) <= 8192);
  assert.equal(summary.missing.length, 12); assert.equal(summary.omitted.missing, 88);
  assert.equal(json.includes("NEVER"), false); assert.match(formatSummary(result), /^PASS ordinary-spectral-readout@1/);
});
