"use strict";
// Controlled small-fixture ABBA measurement, not a gameplay-scale acceptance gate.
const fs = require("node:fs/promises"), path = require("node:path"), { execFileSync } = require("node:child_process");
async function child(scenario, enabled, dir, profile = false) {
  require("./dev-flags.cjs").setDevFlags({ metrics: true });
  const S = require("./system-model.js"), { world } = require("./tests/helpers/truth-fixture.cjs");
  const { createTruthLedger } = require("./truth-ledger-store.cjs"), { hashJSON } = require("./json-hash.cjs");
  const { ASSETS, digest } = require("./game-server.cjs");
  const files = Object.fromEntries(await Promise.all(ASSETS.map(async name => [name, await fs.readFile(path.join(__dirname, name), "utf8")])));
  const buildId = digest(files);
  const names = [...ASSETS, "truth-ledger-store.cjs", "truth-ledger-worker.cjs", "truth-ledger-benchmark.cjs", "tests/helpers/truth-fixture.cjs"].sort();
  const sourceSha256 = require("node:crypto").createHash("sha256");
  for (const name of names) sourceSha256.update(name + "\0").update(await fs.readFile(path.join(__dirname, name)));
  const sourceIdentity = sourceSha256.digest("hex");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const store = createTruthLedger({ logDir: dir, config: enabled, profile });
  const w = world(scenario === "skirmish" ? { scenario: "skirmish-v2" } : {});
  const id = "00000000-0000-0000-0000-000000000001";
  const sink = store.open({ matchId: id, buildId, seed: w.seed, scenario });
  S.attachTruthLedger(w, sink);
  const started = performance.now(), cpuStart = process.cpuUsage(); sink?.accept(w);
  for (let turn = 0; turn < 3 && w.phase !== "complete"; turn++) {
    sink?.begin(w.turn, w.time);
    await S.advance(w, Math.min(S.commandLimits(w).maxDuration, scenario === "skirmish" ? 60 : 600));
    sink?.accept(w);
  }
  const simulationMs = performance.now() - started, drain = performance.now();
  await store.close();
  const finished = performance.now(), wallMs = finished - started, drainMs = finished - drain;
  const cpu = process.cpuUsage(cpuStart);
  let ledgerBytes = 0;
  if (enabled) for (const name of await fs.readdir(path.join(dir, "truth", id)))
    if (name.endsWith(".jsonl.gz")) ledgerBytes += (await fs.stat(path.join(dir, "truth", id, name))).size;
  return { scenario, enabled, sourceIdentity, buildId, fixture: "explicit-25-point-courier-escort-probe-v1",
    seed: w.seed, turns: w.turn, simulatedSeconds: w.time,
    simulationMs, drainMs, wallMs, cpuMs: (cpu.user + cpu.system) / 1000,
    peakRSSBytes: process.resourceUsage().maxRSS * 1024, ledgerBytes,
    bytesPerSimulatedHour: w.time ? ledgerBytes / w.time * 3600 : null, canonicalHash: hashJSON(w),
    observationsHash: hashJSON(["a", "b"].map(side => S.observe(w, side))), writer: store.status(id) };
}
async function main(args) {
  if (args[0] === "--child") { console.log(JSON.stringify(await child(args[1], args[2] === "on", args[3], args[4] === "--profile"))); return; }
  if (args[0] === "--help") { console.log("node truth-ledger-benchmark.cjs --out NEW_DIR [--repeats 1..10] [--profile]\nFresh-process ABBA (off,on,on,off), 25-point skirmish-v2 and Relic Run; three accepted advances each. Repeats report per-sequence overhead, mean, standard deviation and min/max. Whole-process peak RSS and CPU include writer threads. Simulation and final diagnostic drain residence are separate. --profile adds bounded writer batch/segment phase residence, not hot-loop clocks. No providers; actual durations and canonical/observation parity required. No forced GC. Creates private artifacts in NEW_DIR."); return; }
  if (args[0] !== "--out" || !args[1]) throw new Error("Use --out NEW_DIR [--repeats N] [--profile].");
  let repeats = 1, profile = false;
  for (let i = 2; i < args.length; i++) {
    if (args[i] === "--profile") profile = true;
    else if (args[i] === "--repeats") {
      repeats = Number(args[++i]); if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > 10) throw new Error("--repeats must be 1..10.");
    } else throw new Error("Unknown benchmark argument.");
  }
  const dir = path.resolve(args[1]); await fs.mkdir(dir, { mode: 0o700 });
  const results = [];
  for (let sequence = 0; sequence < repeats; sequence++) for (const scenario of ["skirmish", "relic-run"])
    for (const [i, enabled] of [false, true, true, false].entries()) {
    const text = execFileSync(process.execPath, [__filename, "--child", scenario, enabled ? "on" : "off",
      path.join(dir, `${scenario}-${sequence}-${i}`), ...(profile ? ["--profile"] : [])],
      { cwd: __dirname, encoding: "utf8", timeout: 300000, maxBuffer: 1048576 });
    const result = { ...JSON.parse(text), sequence }; results.push(result);
    console.error(JSON.stringify({ scenario, enabled, wallMs: result.wallMs, peakRSSBytes: result.peakRSSBytes, simulatedSeconds: result.simulatedSeconds }));
  }
  const comparisons = ["skirmish", "relic-run"].map(scenario => {
    const runs = results.filter(r => r.scenario === scenario), off = runs.filter(r => !r.enabled), on = runs.filter(r => r.enabled);
    const mean = (a, field) => a.reduce((n, r) => n + r[field], 0) / a.length;
    const canonicalParity = runs.every(r => r.sourceIdentity === runs[0].sourceIdentity &&
      r.canonicalHash === runs[0].canonicalHash && r.observationsHash === runs[0].observationsHash);
    if (!canonicalParity || on.some(r => r.writer.error)) throw new Error("Benchmark parity or writer failed.");
    const sequenceOverheadPercent = Array.from({ length: repeats }, (_, sequence) => {
      const selected = runs.filter(r => r.sequence === sequence);
      return 100 * (mean(selected.filter(r => r.enabled), "wallMs") / mean(selected.filter(r => !r.enabled), "wallMs") - 1);
    });
    const average = sequenceOverheadPercent.reduce((a, b) => a + b, 0) / repeats;
    return { scenario, canonicalParity, offWallMs: mean(off, "wallMs"), onWallMs: mean(on, "wallMs"),
      wallOverheadPercent: (mean(on, "wallMs") / mean(off, "wallMs") - 1) * 100,
      offSimulationMs: mean(off, "simulationMs"), onSimulationMs: mean(on, "simulationMs"),
      simulationOverheadPercent: (mean(on, "simulationMs") / mean(off, "simulationMs") - 1) * 100,
      offCpuMs: mean(off, "cpuMs"), onCpuMs: mean(on, "cpuMs"),
      offPeakRSSBytes: mean(off, "peakRSSBytes"), onPeakRSSBytes: mean(on, "peakRSSBytes"),
      bytesPerSimulatedHour: mean(on, "bytesPerSimulatedHour"), sequenceOverheadPercent,
      overheadMeanPercent: average, overheadMinPercent: Math.min(...sequenceOverheadPercent), overheadMaxPercent: Math.max(...sequenceOverheadPercent),
      overheadStdDevPercent: repeats > 1 ? Math.sqrt(sequenceOverheadPercent.reduce((n, x) => n + (x - average) ** 2, 0) / (repeats - 1)) : null };
  });
  const report = { version: 1, repeats, profile, order: "ABBA: off,on,on,off", scope: "small ordinary engine fixtures, not full-game headroom or <=2% acceptance",
    results, comparisons };
  await fs.writeFile(path.join(dir, "report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify(report));
}
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { child, main };
