"use strict";
const { isDeepStrictEqual } = require("node:util");

// Reviewed alarms for named workloads, never an engine limit or a learned baseline.
// Every workload names the rules version its fixture explicitly creates, so a
// default rules change can never drift a fixture. Reports state the actual
// world rules in coverage.rulesVersion; unknown or different is INCOMPLETE.

// Rules v18 ordinary lanes: an admitted pooled return gets exactly one lazy
// readout of BAND_COUNT draws; non-admitted pools and individual module rays
// get none. Both limits follow from the published law, not from measurements.
const BAND_READOUT_COVERAGE = "band-readout-v1";
function spectralReadoutContract() {
  const workload = { id: "ordinary-spectral-readout", version: 1, durationSeconds: 60, hulls: 2, seed: 1573, relicSeed: 12,
    fleet: "spectral-duel-fixture-v1", modulesPerHull: { drive: 2, sensor: 1, capture: 1 },
    initialConditions: "forced-tactical-static-300km-duel-v1",
    sensorSources: { modulesPerHull: 1, mode: "fixed", active: true, widthRadians: Math.PI * 2 } };
  return {
    id: workload.id, version: 1, rulesVersion: 18,
    rulesOrigin: "explicit S.create rulesVersion:18 on the ordinary SYSTEM/combat lanes",
    calibration: "structural law limits; absolute readout volume and CPU/latency remain paired-benchmark evidence, not a limit",
    rationale: "Bound the cost structure of v18 spectral evidence: scalar admission first, then one 8-band readout per " +
      "admitted unresolved pool. An eager per-ray or per-candidate readout exceeds readoutsPerSpectralPool; extra draws " +
      "exceed bandDrawsPerReadout. Counts come from the isolate's " + BAND_READOUT_COVERAGE + " meter; an engine " +
      "without that meter is INCOMPLETE, never zero work.",
    workload,
    quality: ["acceptedHorizon", "tacticalLane", "bandReadoutsObserved", "spectralEvidenceDelivered"],
    metrics: [
      { name: "bandDrawsPerReadout", unit: "draws/readout", scope: "isolate band normal draws per executed SpectralLaw.readout",
        coverage: "metricCoverage.bandDrawsPerReadout", max: 8,
        rationale: "One draw per published band (BAND_COUNT 8); no hidden per-band retries." },
      { name: "readoutsPerSpectralPool", unit: "readouts/pool",
        scope: "executed readouts per band-carrying pool returned by Physical.resolveReturns in the measured isolate",
        coverage: "metricCoverage.readoutsPerSpectralPool", max: 1,
        rationale: "Lazy: only admitted pooled returns read out, at most once each; pooling precedes readout." },
    ],
    requiredSuites: ["tests/spectral-readout-contract.test.cjs", "tests/spectral-signatures.test.cjs", "tests/spectral-law.test.cjs"],
  };
}
// Meter delta → metric values; a missing/foreign meter is unknown, never zero.
function bandReadoutMeasurement(before, after) {
  const known = [before, after].every(m => m?.v === 1 && m.coverage === BAND_READOUT_COVERAGE &&
    Number.isSafeInteger(m.bandReadouts) && Number.isSafeInteger(m.bandDraws));
  if (!known || after.bandReadouts < before.bandReadouts || after.bandDraws < before.bandDraws)
    return { coverage: "unknown", bandReadouts: null, bandDraws: null };
  return { coverage: "complete", bandReadouts: after.bandReadouts - before.bandReadouts, bandDraws: after.bandDraws - before.bandDraws };
}

const text = value => typeof value === "string" && value.length ? value.slice(0, 160) : null;
function identityOf(value = {}) {
  const exact = key => typeof value[key] === "string" && value[key].length <= 160 ? text(value[key]) : null;
  return { build: exact("build"), policy: exact("policy"), worker: exact("worker") };
}
function evaluateContract(contract, report = {}) {
  const violations = [], missing = [], measurements = [];
  const identity = identityOf(report.identity);
  if (!isDeepStrictEqual(report.workload, contract.workload)) missing.push("workload-mismatch");
  for (const [key, value] of Object.entries(identity)) if (!value) missing.push(`identity.${key}`);
  const coverage = report.coverage || {};
  if (coverage.status !== "complete") missing.push("coverage.status");
  if (coverage.actualSimulatedSeconds !== contract.workload.durationSeconds) missing.push("coverage.actualSimulatedSeconds");
  if (coverage.counters !== "complete") missing.push("coverage.counters");
  if (coverage.quality !== "complete") missing.push("coverage.quality");
  if (!Number.isSafeInteger(contract.rulesVersion)) missing.push("contract.rulesVersion");
  else if (coverage.rulesVersion !== contract.rulesVersion) missing.push("coverage.rulesVersion");
  for (const rule of contract.metrics) {
    const value = report.metrics?.[rule.name];
    const actual = typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    if (actual === null) missing.push(`metrics.${rule.name}`);
    if (rule.coverage && report.metricCoverage?.[rule.name] !== "complete") missing.push(rule.coverage);
    if (!Number.isFinite(rule.max) || rule.max < 0) missing.push(`contract.metrics.${rule.name}.limit`);
    const ratio = actual === null || rule.max === 0 ? null : actual / rule.max;
    measurements.push({ name: rule.name, unit: rule.unit, scope: rule.scope, actual, limit: rule.max, ratio });
    if (actual !== null && actual > rule.max)
      violations.push({ name: rule.name, actual, limit: rule.max, ratio });
  }
  for (const name of contract.quality) {
    if (typeof report.quality?.[name] !== "boolean") missing.push(`quality.${name}`);
    else if (!report.quality[name]) violations.push({ name: `quality.${name}`, actual: false, limit: true, ratio: null });
  }
  return {
    version: 1, status: missing.length ? "INCOMPLETE" : violations.length ? "REGRESSION" : "PASS",
    contract: { id: contract.id, version: contract.version, rulesVersion: contract.rulesVersion, calibration: contract.calibration },
    workload: contract.workload, identity,
    coverage: { status: text(coverage.status), counters: text(coverage.counters), quality: text(coverage.quality),
      rulesVersion: Number.isSafeInteger(coverage.rulesVersion) ? coverage.rulesVersion : null,
      actualSimulatedSeconds: Number.isFinite(coverage.actualSimulatedSeconds) ? coverage.actualSimulatedSeconds : null },
    violations, missing, measurements,
  };
}

function compareReports(reference = {}, candidate = {}) {
  const reasons = [];
  if (!reference.workload || !isDeepStrictEqual(reference.workload, candidate.workload)) reasons.push("different-workload");
  const left = identityOf(reference.identity), right = identityOf(candidate.identity);
  for (const key of ["policy", "worker"]) {
    if (!left[key] || !right[key]) reasons.push(`unknown-${key}`);
    else if (left[key] !== right[key]) reasons.push(`different-${key}`);
  }
  if (!left.build || !right.build) reasons.push("unknown-build");
  const rules = [reference, candidate].map(report => report.coverage?.rulesVersion);
  if (!rules.every(Number.isSafeInteger)) reasons.push("unknown-rules");
  else if (rules[0] !== rules[1]) reasons.push("different-rules");
  if ([reference, candidate].some(report => report.coverage?.status !== "complete" ||
      report.coverage?.counters !== "complete" || report.coverage?.quality !== "complete" ||
      !report.metrics || Object.keys(report.metrics).some(name => report.metricCoverage?.[name] !== "complete") ||
      !Number.isFinite(report.workload?.durationSeconds) ||
      report.coverage?.actualSimulatedSeconds !== report.workload?.durationSeconds))
    reasons.push("incomplete-coverage");
  return { status: reasons.length ? "NOT_COMPARABLE" : "COMPARABLE", reasons, reference: left, candidate: right };
}

function compactSummary(result) {
  // Only fixed, bounded fields leave the evaluator. Never copy a world, credential or event array.
  const summary = { version: 1, status: result.status,
    contract: { id: text(result.contract?.id), version: result.contract?.version,
      rulesVersion: Number.isSafeInteger(result.contract?.rulesVersion) ? result.contract.rulesVersion : null,
      calibration: text(result.contract?.calibration) },
    scenario: { id: text(result.workload?.id), version: result.workload?.version,
      durationSeconds: result.workload?.durationSeconds, hulls: result.workload?.hulls,
      scenarioHash: text(result.workload?.scenarioHash) },
    identity: identityOf(result.identity), coverage: {
      status: text(result.coverage?.status), counters: text(result.coverage?.counters),
      quality: text(result.coverage?.quality),
      rulesVersion: Number.isSafeInteger(result.coverage?.rulesVersion) ? result.coverage.rulesVersion : null,
      actualSimulatedSeconds: Number.isFinite(result.coverage?.actualSimulatedSeconds) ?
        result.coverage.actualSimulatedSeconds : null },
    violations: result.violations.slice(0, 12).map(row => ({
      name: text(row.name), actual: row.actual, limit: row.limit, ratio: row.ratio })),
    missing: result.missing.slice(0, 12).map(text),
    measurements: result.measurements.slice(0, 12).map(row => ({
      name: text(row.name), unit: text(row.unit), actual: row.actual, limit: row.limit, ratio: row.ratio })),
    omitted: { violations: Math.max(0, result.violations.length - 12),
      missing: Math.max(0, result.missing.length - 12), measurements: Math.max(0, result.measurements.length - 12) } };
  const json = JSON.stringify(summary);
  if (Buffer.byteLength(json) > 8192) throw new Error("Performance summary exceeds its reviewed 8 KiB cap.");
  return summary;
}
function formatSummary(result) {
  const summary = compactSummary(result);
  return `${summary.status} ${summary.contract.id}@${summary.contract.version} ` +
    `${summary.scenario.durationSeconds}s ${summary.scenario.hulls} hulls; ` +
    `${summary.violations.length} violations; ${summary.missing.length} missing\n` +
    JSON.stringify(summary, null, 2);
}
module.exports = { spectralReadoutContract, bandReadoutMeasurement, BAND_READOUT_COVERAGE, evaluateContract, compareReports, compactSummary, formatSummary };
if (require.main === module) {
  const fs = require("node:fs");
  try {
    if (process.argv.length !== 3) throw new Error("Usage: node performance-contracts.cjs report.json");
    const report = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
    const contract = spectralReadoutContract();
    const result = evaluateContract(contract, report);
    console.log(formatSummary(result));
    process.exitCode = result.status === "PASS" ? 0 : result.status === "REGRESSION" ? 1 : 2;
  } catch (error) { console.error(error.message); process.exitCode = 2; }
}
