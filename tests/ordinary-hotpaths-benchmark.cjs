"use strict";
const fs = require("node:fs"), path = require("node:path"), v8 = require("node:v8");
const assert = require("node:assert/strict"), crypto = require("node:crypto");
const { PerformanceObserver } = require("node:perf_hooks");
const inspector = require("node:inspector");
const os = require("node:os");
const { isolatedSources } = require("./late-world-runtime.cjs");
const { replayRecord } = require("../system-service.cjs");
const { hashJSON, writeJSON } = require("../json-hash.cjs");
const files = ["system-battle.js", "combat-model.js", "ordinary-history.js", "fleet-intelligence.js"];
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function json(file, value) { fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 }); }
function proof(value) {
  const hash = crypto.createHash("sha256"), { bytes } = writeJSON(value, text => hash.update(text));
  return { sha256: hash.digest("hex"), bytes };
}
async function stateProof(game, world) {
  return { world: proof(world), journal: proof(world.engagement?.journal || null),
    observations: Object.fromEntries(["a", "b"].map(side => [side, proof(game.observe(world, side))])),
    runtime: world.mode === "tactical" ? proof(await game.exportRuntime(world)) : null };
}
function graph(logDir, buildId, sourceDir) {
  return isolatedSources(logDir, buildId, { overrides: Object.fromEntries(files.map(file =>
    [file, fs.readFileSync(path.join(sourceDir, file), "utf8")])), candidateRoot: sourceDir });
}
async function measure(operation) {
  let gcMs = 0, gcCount = 0;
  let measuredFrom = Infinity, measuredTo = Infinity;
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) if (entry.startTime >= measuredFrom && entry.startTime <= measuredTo) {
      gcMs += entry.duration; gcCount++;
    }
  });
  observer.observe({ entryTypes: ["gc"] });
  global.gc?.();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  gcMs = gcCount = 0;
  let profiler;
  const post = (method, params = {}) => new Promise((resolve, reject) =>
    profiler.post(method, params, (error, value) => error ? reject(error) : resolve(value)));
  if (process.env.HOTPATHS_PROFILE) {
    profiler = new inspector.Session(); profiler.connect();
    await post("Profiler.enable"); await post("Profiler.setSamplingInterval", { interval: 1000 });
    await post("Profiler.start");
  }
  let sampledPeakRSSBytes = process.memoryUsage().rss;
  const sample = () => { sampledPeakRSSBytes = Math.max(sampledPeakRSSBytes, process.memoryUsage().rss); };
  const timer = setInterval(sample, 1000), cpu = process.cpuUsage(), start = performance.now();
  measuredFrom = start;
  try { await operation(); } finally { clearInterval(timer); sample(); }
  measuredTo = performance.now();
  const wallMs = measuredTo - start, used = process.cpuUsage(cpu);
  if (profiler) {
    const { profile } = await post("Profiler.stop"); profiler.disconnect();
    fs.writeFileSync(process.env.HOTPATHS_PROFILE, JSON.stringify(profile), { flag: "wx", mode: 0o600 });
  }
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  observer.disconnect();
  return { wallMs, cpuMs: (used.user + used.system) / 1000, gcMs, gcCount, sampledPeakRSSBytes,
    processLifetimePeakRSSBytes: process.resourceUsage().maxRSS * 1024,
    inspector: profiler ? "on" : "off", node: process.version, machine: os.cpus()[0].model,
    loadAverage: os.loadavg(),
    scope: "advance only; provider-free recorded decisions; setup, forced GC and proof encoding excluded",
    rssScope: "whole process sampled at 1 Hz plus start/end; lifetime maximum includes fixture restore" };
}
async function prepare(logDir, dir, turns) {
  fs.mkdirSync(dir, { recursive: false, mode: 0o700 });
  const sourceDir = path.join(dir, "baseline-sources"); fs.mkdirSync(sourceDir);
  for (const file of files) fs.copyFileSync(path.join(__dirname, "..", file), path.join(sourceDir, file));
  const matchFiles = fs.readdirSync(path.join(logDir, "matches")).filter(file => file.endsWith(".json"));
  assert.equal(matchFiles.length, 1, "Supply a copied log directory with exactly one match.");
  const saved = await require("../match-storage.cjs").readMatch(path.join(logDir, "matches", matchFiles[0]));
  const { game, source } = graph(logDir, saved.buildId, sourceDir);
  const advance = game.advance, selected = new Set(turns), windows = [];
  game.advance = async (world, seconds, captains) => {
    const turn = world.turn;
    if (!selected.has(turn)) {
      const result = await advance(world, seconds, captains);
      console.log(JSON.stringify({ replayedTurn: turn, time: world.time }));
      return result;
    }
    const fixture = { version: 1, logDir, buildId: saved.buildId, source, turn, seconds,
      captains, world, runtime: world.mode === "tactical" ? await game.exportRuntime(world) : null };
    fs.writeFileSync(path.join(dir, "turn-" + turn + ".v8"), v8.serialize(fixture), { flag: "wx", mode: 0o600 });
    const startTime = world.time;
    const metrics = await measure(() => advance(world, seconds, captains));
    console.log(JSON.stringify({ phase: "advance-complete", turn, startTime, endTime: world.time, metrics }));
    const parity = await stateProof(game, world);
    const result = { version: 1, source, turn, seconds, startTime, endTime: world.time, metrics, parity };
    json(path.join(dir, "baseline-turn-" + turn + ".json"), result); windows.push(result);
    console.log(JSON.stringify({ turn, endTime: world.time, metrics }));
  };
  const { world } = await replayRecord(saved, game);
  assert.equal(hashJSON(world), saved.stateHash, "Exact cold replay must match the copied archive.");
  assert.equal(windows.length, selected.size, "Requested turn was not present.");
  json(path.join(dir, "cold-replay.json"), { exact: true, matchId: saved.id, buildId: saved.buildId,
    source, stateHash: saved.stateHash, endTime: world.time, turn: world.turn, windows: turns });
}
async function run(fixtureFile, sourceDir, resultFile, referenceFile) {
  const fixture = v8.deserialize(fs.readFileSync(fixtureFile));
  assert.equal(fixture.version, 1);
  const { game, source } = graph(fixture.logDir, fixture.buildId, sourceDir);
  const { world } = fixture;
  if (fixture.runtime) {
    const before = hashJSON(world);
    await game.restoreRuntime(world, fixture.runtime);
    assert.equal(hashJSON(world), before, "Warm restore changed canonical state.");
    assert.equal(hashJSON(await game.exportRuntime(world)), hashJSON(fixture.runtime), "Warm restore changed native state.");
  }
  const startTime = world.time;
  const metrics = await measure(() => game.advance(world, fixture.seconds, fixture.captains));
  console.log(JSON.stringify({ phase: "advance-complete", turn: fixture.turn, startTime, endTime: world.time, metrics }));
  const parity = await stateProof(game, world);
  const baseline = JSON.parse(fs.readFileSync(path.join(path.dirname(fixtureFile), "baseline-turn-" + fixture.turn + ".json")));
  const { runtime, ...canonical } = parity, { runtime: coldRuntime, ...coldCanonical } = baseline.parity;
  assert.deepEqual(canonical, coldCanonical, "Complete world, journal bytes and both observations must match cold replay.");
  if (referenceFile) {
    const reference = JSON.parse(fs.readFileSync(referenceFile));
    assert.deepEqual(parity, reference.parity, "Matched warm runs must also retain identical complete native checkpoint bytes.");
  }
  const result = { version: 1, source, turn: fixture.turn, seconds: fixture.seconds, startTime,
    endTime: world.time, metrics, parity, exact: true, pairedNativeParity: referenceFile ? true : null,
    coldNativeEncodingMatches: JSON.stringify(runtime) === JSON.stringify(coldRuntime),
    nativeEncodingNote: "Warm restore can change subsequent checkpoint graph alias encoding even in the original engine. Canonical cold parity is mandatory; compare full native bytes between matched warm before/after runs." };
  json(resultFile, result);
  console.log(JSON.stringify(result));
}
async function verify(logDir, sourceDir, resultFile, referenceFile) {
  const matchFiles = fs.readdirSync(path.join(logDir, "matches")).filter(file => file.endsWith(".json"));
  assert.equal(matchFiles.length, 1);
  const saved = await require("../match-storage.cjs").readMatch(path.join(logDir, "matches", matchFiles[0]));
  const { game, source } = graph(logDir, saved.buildId, sourceDir), advance = game.advance;
  game.advance = async (...args) => {
    const result = await advance(...args);
    console.log(JSON.stringify({ replayedTurn: args[0].turn, time: args[0].time }));
    return result;
  };
  let world;
  const metrics = await measure(async () => { ({ world } = await replayRecord(saved, game)); });
  metrics.scope = "whole provider-free cold replay, including deployment and recorded command application; proof encoding excluded";
  const parity = await stateProof(game, world);
  assert.equal(parity.world.sha256, saved.stateHash, "Candidate cold replay differs from the original archive.");
  if (referenceFile) assert.deepEqual(parity, JSON.parse(fs.readFileSync(referenceFile)).parity);
  const result = { version: 1, matchId: saved.id, turn: world.turn, endTime: world.time,
    source, metrics, parity, exact: true };
  json(resultFile, result); console.log(JSON.stringify(result));
}
async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "--help" || !mode) {
    console.log("Copy archives into .test-work first. Never pass a live log directory.\n" +
      "node --expose-gc --max-old-space-size=8192 tests/ordinary-hotpaths-benchmark.cjs prepare COPIED_LOGS NEW_DIR TURNS_CSV\n" +
      "node --expose-gc --max-old-space-size=8192 tests/ordinary-hotpaths-benchmark.cjs run FIXTURE.v8 SOURCE_DIR NEW_RESULT.json [WARM_BEFORE.json]\n" +
      "node --expose-gc --max-old-space-size=8192 tests/ordinary-hotpaths-benchmark.cjs verify COPIED_LOGS SOURCE_DIR NEW_RESULT.json [COLD_BEFORE.json]\n" +
      "prepare cold-replays the full archive, saves pre-advance early/late worlds/native state and exact baseline proofs.\n" +
      "run substitutes only the four named hotpath sources; all other source-pinned physics and recorded decisions stay unchanged.\n" +
      "baseline-sources freezes the preparation checkout; it is not automatically an unmodified engine.\n" +
      "Use original source files for before and the candidate checkout for after. Run fresh processes, alternating order.\n" +
      "seconds is the advance argument; endTime-startTime is actual elapsed (continuation/interrupts can change it).\n" +
      "HOTPATHS_PROFILE=NEW_FILE.cpuprofile optionally samples only the advance; compare inspector-off headline runs.\n" +
      "GC is perf_hooks duration, not allocated bytes. Snapshot/native and complete-state hashes are outside the timer.");
    return;
  }
  for (const arg of args) assert.ok(!arg.includes("/tmp/"), "Use project-local scratch.");
  if (mode === "prepare") {
    const logDir = path.resolve(args[0]), dir = path.resolve(args[1]);
    assert.ok(logDir.startsWith(path.resolve(".test-work") + path.sep), "Prepare reads copied archives under .test-work only.");
    const turns = args[2].split(",").map(Number);
    assert.ok(turns.every(turn => Number.isSafeInteger(turn) && turn >= 0));
    await prepare(logDir, dir, turns);
  } else if (mode === "run") await run(...args.map(arg => path.resolve(arg)));
  else if (mode === "verify") {
    assert.ok(path.resolve(args[0]).startsWith(path.resolve(".test-work") + path.sep), "Verify reads copied archives only.");
    await verify(...args.map(arg => path.resolve(arg)));
  }
  else throw new Error("Unknown benchmark mode; use --help.");
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { proof, measure };
