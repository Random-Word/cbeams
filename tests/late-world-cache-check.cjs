"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto"), assert = require("node:assert/strict");
const { readCache } = require("./late-world-cache.cjs");
const { isolatedSources, restoreRuntime } = require("./late-world-runtime.cjs");
let watchdog;
(async () => {
  const root = path.resolve(process.argv[2]), started = performance.now();
  const core = JSON.parse(fs.readFileSync(path.join(root, "proof.json")));
  const deadline = Date.parse(core.startedAt) + 45 * 60 * 1000;
  assert.ok(Date.now() < deadline, "Do not extend the original45-minute budget.");
  watchdog = setTimeout(() => process.exit(1), deadline - Date.now());
  const { world, cache } = await readCache(path.join(root, "accepted-cache.json"));
  assert.ok(cache.runtime, "A world-only cache does not avoid physical journal replay.");
  let bytes = fs.readFileSync(path.join(root, cache.runtime.file));
  assert.equal(bytes.length, cache.runtime.bytes);
  assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), cache.runtime.sha256);
  const checkpoint = JSON.parse(bytes); bytes = null; global.gc?.();
  const graph = isolatedSources(root, cache.source.buildId), before = performance.now();
  const restored = await restoreRuntime(graph, world, checkpoint);
  assert.equal(restored.canonicalHash, cache.worldHash);
  const restoredAt = performance.now(), time = world.time, calls = graph.metrics.advanceCalls;
  await graph.battle.advance(world, graph.game, .5);
  const substeps = graph.metrics.advances.slice(calls).map(row => row.seconds);
  assert.ok(substeps.length > 0 && substeps.length <= 4);
  assert.ok(substeps.every(seconds => seconds > 0 && seconds <= .5));
  assert.ok(Math.abs(substeps.reduce((sum, seconds) => sum + seconds, 0) - .5) < 1e-8);
  assert.equal(world.time, time + .5);
  const proof = { source: cache.source, canonicalHash: cache.worldHash, runtimeSHA256: cache.runtime.sha256,
    runtimeBytes: cache.runtime.bytes, restored, readAndValidateMs: before - started,
    restoreMs: restoredAt - before, firstNewAdvanceMs: performance.now() - restoredAt,
    firstNewAdvance: { simulatedSeconds: .5, runnerAdvanceCalls: substeps.length, substeps, historicalAdvanceCalls: 0 },
    note: "The0.5s restore probe is separate from the600s counterfactual profile; no provider or captain choices run in this probe.",
    resources: process.resourceUsage(), completedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(root, "warm-cache-proof.json"), JSON.stringify(proof, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  const supplement = require("./late-world-timeline.cjs").physicalAuditSupplement(world, checkpoint);
  fs.writeFileSync(path.join(root, "audit-supplement.json"), JSON.stringify(supplement, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ phase: "warm-cache-verified", canonicalHash: cache.worldHash,
    restored, firstNewAdvance: proof.firstNewAdvance, totalMs: performance.now() - started }));
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(watchdog));
