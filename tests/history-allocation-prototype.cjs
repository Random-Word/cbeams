"use strict";
// Investigation only: compile explicitly labelled alternatives without editing engine sources.
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const assert = require("node:assert/strict"), crypto = require("node:crypto");
const filename = path.resolve(__dirname, "../combat-helpers.js");
const originalResult = "return { ...s, epoch: time, delay: receivedAt - time, residual: residual(time) };";
const singleCopyResult = "const out = s ?? {};\n    out.epoch = time; out.delay = receivedAt - time; out.residual = residual(time);\n    return out;";
const production = fs.readFileSync(filename, "utf8");
const arrayReference = production
  .replace("    retardedSample: sampleRetardedHistory,\n", "    retardedSample,\n")
  .replace("    if (!receiver && history.sampleAt) return history.sampleAt(time);\n", "")
  .replace("    if (history.retardedSample) {\n      const sample = history.retardedSample(receiver, receivedAt, c);\n      if (sample !== undefined) return sample;\n    }\n", "");
const baseline = arrayReference.includes(singleCopyResult) ? arrayReference.replace(singleCopyResult, originalResult) : arrayReference;
const sha256 = source => crypto.createHash("sha256").update(source).digest("hex");
const baselineSHA256 = sha256(baseline);
// Pin only the investigated light-cone sampling region, not the whole mutable
// engine file: unrelated combat-model edits must not invalidate this study.
function investigatedRegion(source) {
  const begin = source.indexOf("  function sampleHistoryValue(");
  const sample = source.indexOf("  function retardedSample(", begin);
  const end = source.indexOf("\n  function ", sample + 1);
  assert.ok(begin >= 0 && sample > begin && end > sample, "Investigated history functions are missing.");
  return source.slice(begin, end);
}
const regionSHA256 = sha256(investigatedRegion(baseline));
assert.equal(regionSHA256, "5cdda905a589c1454c74dda0540cddd7df58858b5130965e1849601f1411819e",
  "Revalidate investigation against changed production light-cone sampling source.");
function sourceFor(variant) {
  let source = baseline;
  if (variant === "scalar" || variant === "combined") {
    const begin = source.indexOf("  function sampleHistoryValue(");
    const end = source.indexOf("  function retardedSample(", begin);
    let residual = source.slice(begin, end);
    residual = residual.replace("function sampleHistoryValue(", "function historyScalarResidual(")
      .replace("return receiver ? Infinity : null;", "return Infinity;");
    const endpoint = "return receiver ? endpoint ? time + Math.hypot(endpoint.x - receiver.x, endpoint.y - receiver.y) / c - receivedAt : Infinity :\n        endpoint ? { ...endpoint, time } : null;";
    assert.ok(residual.includes(endpoint));
    residual = residual.replace(endpoint,
      "return endpoint ? time + Math.hypot(endpoint.x - receiver.x, endpoint.y - receiver.y) / c - receivedAt : Infinity;");
    const materialize = residual.indexOf("    return { ...(f >= 1 - 1e-12 ? b : a), time,");
    assert.ok(materialize > 0);
    residual = residual.slice(0, materialize).replace("if (receiver) return", "return") + "  }\n";
    source = source.slice(0, end) + residual + source.slice(end);
    const call = "t => sampleHistoryValue(history, t, receiver, receivedAt, c, bracket);";
    assert.ok(source.includes(call));
    source = source.replace(call, "t => historyScalarResidual(history, t, receiver, receivedAt, c, bracket);");
  }
  if (variant === "one-copy" || variant === "combined") {
    assert.ok(source.includes(originalResult));
    source = source.replace(originalResult, singleCopyResult);
  }
  assert.ok(["baseline", "scalar", "one-copy", "combined"].includes(variant));
  return source;
}
function load(variant) {
  const source = sourceFor(variant), mod = new Module(filename);
  mod.filename = filename; mod.paths = module.paths;
  mod._compile(source, filename);
  return { api: mod.exports, sourceSHA256: sha256(source), baselineSHA256, variant };
}
module.exports = { load, sourceFor, baselineSHA256, regionSHA256, production, originalResult, singleCopyResult };
