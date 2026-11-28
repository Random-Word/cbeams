"use strict";
const fs = require("node:fs"), fsp = require("node:fs/promises"), path = require("node:path");
const crypto = require("node:crypto"), assert = require("node:assert/strict"), Module = require("node:module");
const inspector = require("node:inspector"), { spawn } = require("node:child_process");
const { readCache } = require("./late-world-cache.cjs");
const { isolatedSources, restoreRuntime } = require("./late-world-runtime.cjs");
const { hashJSON } = require("../json-hash.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const Storage = require("../match-storage.cjs");
const expected = "b30724c73b723e155b01116489370b2d4ac4894aa70e7e21de3e257f9fa08dfa";
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const [mode, input, output, stage] = process.argv.slice(2);
const root = path.resolve(output), cacheRoot = path.resolve(input);
function retained(dir) {
  return fs.readdirSync(dir).reduce((sum, name) => {
    const file = path.join(dir, name), stat = fs.lstatSync(file);
    return sum + (stat.isFile() ? stat.size : stat.isDirectory() && !stat.isSymbolicLink() ? retained(file) : 0);
  }, 0);
}
function guard() {
  const stat = fs.statfsSync(root);
  assert.ok(stat.bavail * stat.bsize >= 10 * 1024 ** 3, "Free disk below10GiB.");
  assert.ok(retained(root) <= 1024 ** 3, "New benchmark scratch exceeds1GiB.");
}
async function worker() {
  guard();
  const dir = path.join(root, stage); fs.mkdirSync(dir, { mode: 0o700 });
  const startedAt = new Date().toISOString(), { world, cache, logical } = await readCache(path.join(cacheRoot, "accepted-cache.json"));
  const candidate = stage.startsWith("host-and-memo");
  const combat = fs.readFileSync(path.join(root, candidate ? "candidate-combat-model.js" : "baseline-combat-model.js"), "utf8");
  const graph = isolatedSources(cacheRoot, cache.source.buildId,
    candidate ? { overrides: { "combat-model.js": combat }, candidateRoot: dir } : {});
  if (!candidate) assert.equal(combat, fs.readFileSync(path.join(cacheRoot, "builds", cache.source.buildId, "combat-model.js"), "utf8"));
  else {
    const sourceDir = path.join(dir, "candidate-sources", graph.source.actualBuildId);
    // Keep candidate code under this benchmark, never under the archived build.
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, "combat-model.js"), combat, { mode: 0o600 });
    assert.notEqual(graph.source.actualBuildId, graph.source.archivedBuildId);
  }
  let runtimeBytes = fs.readFileSync(path.join(cacheRoot, cache.runtime.file));
  assert.equal(sha(runtimeBytes), cache.runtime.sha256);
  const runtime = JSON.parse(runtimeBytes); runtimeBytes = null;
  const warm = await restoreRuntime(graph, world, runtime);
  assert.equal(warm.historicalAdvanceCalls, 0);
  const id = cache.source.matchId;
  for (const name of ["matches"]) fs.mkdirSync(path.join(dir, name));
  fs.symlinkSync(path.join(cacheRoot, "builds"), path.join(dir, "builds"), "dir");
  fs.symlinkSync(path.join(cacheRoot, "match-bases"), path.join(dir, "match-bases"), "dir");
  const filename = path.join(dir, "matches", id + ".json");
  const envelope = JSON.parse(fs.readFileSync(path.join(cacheRoot, "matches", id + ".json")));
  envelope.history = envelope.history.filter(action => !(action.phase === "orders" && action.turn === 50 && action.side === "a"));
  envelope.captainDecisions = envelope.captainDecisions.filter(record => record.turn < 50);
  envelope.executionTiming = envelope.executionTiming.filter(record => record.turn < 50);
  envelope.turn = 50; envelope.stateHash = cache.worldHash; delete envelope.resolutionPending;
  envelope.auth = { a: sha("warm-opt-a"), b: sha("warm-opt-b") };
  await atomicJSON(filename, envelope, { compact: true });
  // Register this immutable base under the private fixture's directory before timing writes.
  const hydrated = await Storage.decodeMatch(envelope, filename);
  logical.initialState = hydrated.initialState;
  world.engagement.runnerCheckpoint = hydrated.initialState.engagement.runnerCheckpoint;
  const pendingB = envelope.history.findLast(action => action.phase === "orders" && action.turn === 50 && action.side === "b").command;
  const hostFile = stage === "baseline" ? "baseline-system-service.cjs" : "candidate-system-service.cjs";
  const host = fs.readFileSync(path.join(root, hostFile), "utf8");
  const restoreLine = "const restored = await replayRecord(saved, game);";
  const lineageLine = 'await require("./system-migration.cjs").verifyMigrationLineage(saved, logDir);';
  assert.equal(host.split(restoreLine).length, 2); assert.equal(host.split(lineageLine).length, 2);
  const compiled = host.replace(restoreLine, "const restored = await module.__verifiedWarmRestore(saved, game);")
    .replace(lineageLine, "module.__verifiedLineage(saved);");
  fs.writeFileSync(path.join(dir, "benchmark-host-service.cjs"), compiled, { mode: 0o600 });
  const mod = new Module(path.join(dir, "benchmark-host-service.cjs")); mod.filename = mod.id;
  const ordinaryRequire = Module.createRequire(path.resolve("system-service.cjs"));
  mod.__verifiedLineage = saved => {
    assert.equal(hashJSON(saved.continuation), hashJSON(logical.continuation));
    assert.equal(saved.initialState, logical.initialState);
    assert.equal(saved.buildId, cache.source.buildId);
  };
  mod.__verifiedWarmRestore = (saved, game) => {
    assert.equal(game, graph.game); assert.equal(saved.stateHash, cache.worldHash);
    return { world, pending: { a: null, b: game.clone(pendingB) } };
  };
  const storage = { ...Storage, async readMatch(file) {
    if (file !== filename) return Storage.readMatch(file);
    const saved = { ...envelope, initialState: logical.initialState }; delete saved.storage;
    return saved;
  } };
  mod.require = request => request === "./match-storage.cjs" ? storage :
    request === path.join(dir, "builds", cache.source.buildId, "system-model.js") ? graph.game :
    request === path.join(dir, "builds", cache.source.buildId, "system-policy.js") ? graph.policy : ordinaryRequire(request);
  mod._compile(compiled, mod.filename);
  const source = { ...graph.source, actualHostSHA256: sha(host), benchmarkCompiledHostSHA256: sha(compiled),
    fixtureArchiveBuildId: envelope.buildId, combatSHA256: sha(combat),
    preload: "Benchmark-only verified cache injection replaces cold reconstruction/duplicate lineage parsing. Original source lineage was verified by readCache. Transaction, hash, persistence and engine code run unchanged except the explicitly labelled candidate edits." };
  const result = { stage, startedAt, source, warm, storage: [], worldCopies: [], afterStepCount: 0 };
  let complete, advanceStart, advanceCPU;
  const advance = graph.game.advance;
  graph.game.advance = async (...args) => {
    advanceStart = performance.now(); advanceCPU = process.cpuUsage();
    const answer = await advance(...args), cpu = process.cpuUsage(advanceCPU);
    result.advance = { wallMs: performance.now() - advanceStart, cpuMs: (cpu.user + cpu.system) / 1000 };
    return answer;
  };
  const clone = graph.game.clone;
  graph.game.clone = function(value) {
    if (!value?.ships || !value.decisionCadence) return clone(value);
    const before = performance.now(), cpu = process.cpuUsage(), answer = clone(value), used = process.cpuUsage(cpu);
    result.worldCopies.push({ wallMs: performance.now() - before, cpuMs: (used.user + used.system) / 1000 });
    return answer;
  };
  const boundaries = crypto.createHash("sha256"), afterStep = graph.game.afterStep;
  graph.game.afterStep = (...args) => {
    result.afterStepCount++; boundaries.update(JSON.stringify([args[0].time, args[1]]) + "\0");
    return afterStep(...args);
  };
  const service = mod.exports.createSystemService({ logDir: dir, atomicJSON,
    captainStrategy: { ...envelope.captainStrategy, async decide() { return { kind: "continue" }; } },
    onStorageWrite(row) {
      result.storage.push(row);
      if (row.completedExecution) complete?.(row.completedExecution);
    } });
  await service.request(id, "warm-opt-a");
  global.gc?.(); result.retainedBefore = process.memoryUsage();
  const profiler = new inspector.Session(); profiler.connect();
  const post = (method, params = {}) => new Promise((resolve, reject) => profiler.post(method, params,
    (error, value) => error ? reject(error) : resolve(value)));
  await post("Profiler.enable"); await post("Profiler.setSamplingInterval", { interval: 1000 });
  await post("Profiler.start");
  await post("HeapProfiler.startSampling", { samplingInterval: 262144,
    includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  const initialMemory = process.memoryUsage();
  const memory = { rss: initialMemory.rss, heapUsed: initialMemory.heapUsed };
  const monitor = setInterval(() => {
    guard(); const current = process.memoryUsage();
    for (const key of ["rss", "heapUsed"]) memory[key] = Math.max(memory[key], current[key]);
  }, 1000);
  const begin = performance.now(), cpu = process.cpuUsage(), physicalCalls = graph.metrics.advanceCalls;
  const finished = new Promise(resolve => { complete = resolve; });
  const response = await service.request(id, "warm-opt-a", "orders", { turn: 50, command: { duration: 600, groups: [] } });
  assert.equal(response.resolving, true);
  result.timing = await finished; await new Promise(resolve => setImmediate(resolve));
  result.wallMs = performance.now() - begin;
  const used = process.cpuUsage(cpu); result.cpuMs = (used.user + used.system) / 1000;
  clearInterval(monitor); result.maximumSampledMemory = memory;
  const profile = (await post("Profiler.stop")).profile, heap = (await post("HeapProfiler.stopSampling")).profile;
  profiler.disconnect();
  fs.writeFileSync(path.join(dir, "cpu.cpuprofile"), JSON.stringify(profile), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, "allocation.heapprofile"), JSON.stringify(heap), { mode: 0o600 });
  let allocation = 0;
  function sum(node) { allocation += node.selfSize || 0; for (const child of node.children || []) sum(child); }
  sum(heap.head); result.estimatedAllocatedBytes = allocation;
  assert.equal(result.timing.status, "accepted"); assert.equal(world.time, 30600.041734357597);
  assert.equal(world.turn, 51); assert.equal(result.afterStepCount, 1201);
  result.physicalAdvanceCalls = graph.metrics.advanceCalls - physicalCalls;
  result.afterStepHash = boundaries.digest("hex");
  result.observationHashes = Object.fromEntries(["a", "b"].map(side => [side, hashJSON(graph.game.observe(world, side))]));
  result.worldHash = hashJSON(world); assert.equal(result.worldHash, expected);
  result.frameHash = hashJSON(world.tacticalFrame);
  const saved = JSON.parse(fs.readFileSync(filename));
  result.captainRequestsHash = hashJSON(saved.captainDecisions.filter(record => record.turn === 50)
    .map(record => ({ time: record.time, shipId: record.shipId, requestHash: record.requestHash })));
  result.captainRecordsHash = hashJSON(saved.captainDecisions.filter(record => record.turn === 50));
  result.receiptHashes = {};
  for (const side of ["a", "b"]) result.receiptHashes[side] =
    hashJSON(await service.request(id, "warm-opt-" + side, "receipt", { action: "orders", turn: 50 }));
  // Publish all turn/observation proofs before the additional full runtime export.
  await atomicJSON(path.join(dir, "turn-proof.json"), result);
  global.gc?.(); result.retainedAfter = process.memoryUsage();
  const paused = await graph.battle.checkpoint(world, graph.game);
  assert.equal(paused.frameHash, result.frameHash);
  result.pausedRuntimeHash = hashJSON(paused); result.runtimeNodes = paused.runner.state.nodes.length;
  result.resources = process.resourceUsage(); result.completedAt = new Date().toISOString();
  result.retainedBytes = retained(root); guard();
  await atomicJSON(path.join(dir, "proof.json"), result);
  console.log(JSON.stringify({ stage, worldHash: result.worldHash, actualBuildId: source.actualBuildId,
    wallMs: result.wallMs, advance: result.advance, worldCopies: result.worldCopies, pausedRuntimeHash: result.pausedRuntimeHash }));
}
async function orchestrate() {
  guard();
  if (mode !== "repeat") {
    for (const name of ["baseline", "host-only", "host-and-memo"])
      assert.ok(!fs.existsSync(path.join(root, name)), "Refusing to overwrite an existing benchmark stage.");
    for (const [target, original] of [["candidate-system-service.cjs", "system-service.cjs"], ["candidate-combat-model.js", "combat-model.js"]])
      fs.copyFileSync(original, path.join(root, target));
  }
  const deadline = Date.now() + 30 * 60 * 1000;
  const stages = mode === "repeat" ? ["host-and-memo-2", "host-only-2", "host-only-3", "host-and-memo-3"] :
    ["baseline", "host-only", "host-and-memo"];
  for (const name of stages) await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--max-old-space-size=8192", "--expose-gc", __filename,
      "worker", cacheRoot, root, name], { stdio: "inherit" });
    const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error("Bounded benchmark exceeded30 minutes.")); }, deadline - Date.now());
    child.once("error", reject); child.once("exit", code => {
      clearTimeout(timer); code === 0 ? resolve() : reject(new Error(name + " failed; no automatic retry."));
    });
  });
  const names = ["baseline", "host-only", "host-and-memo", ...(mode === "repeat" ? stages : [])];
  const results = names.map(name => JSON.parse(fs.readFileSync(path.join(root, name, "proof.json"))));
  const keys = ["worldHash", "frameHash", "pausedRuntimeHash", "observationHashes", "captainRequestsHash",
    "captainRecordsHash", "receiptHashes", "afterStepCount", "afterStepHash", "physicalAdvanceCalls"];
  for (const result of results.slice(1)) for (const key of keys) assert.deepEqual(result[key], results[0][key], key);
  const summary = { exact: true, pairedRuns: 1, results, comparisons: {
    host: { wallMsSaved: results[0].wallMs - results[1].wallMs,
      worldCopiesRemoved: results[0].worldCopies.length - results[1].worldCopies.length },
    memo: { advanceMsSaved: results[1].advance.wallMs - results[2].advance.wallMs,
      wallMsSaved: results[1].wallMs - results[2].wallMs },
  }, note: "One sequential baseline/host-only/host+memo pairing, not a median or randomized trial. Profiling and allocation sampling are identical across stages; prep and full runtime proof hashing are outside the submission timer." };
  if (mode === "repeat") {
    const hosts = results.filter(result => result.stage.startsWith("host-only"));
    const memos = results.filter(result => result.stage.startsWith("host-and-memo"));
    const median = values => [...values].sort((a, b) => a - b)[values.length >>> 1];
    summary.pairedRuns = 3;
    summary.comparisons.memoMedian = {
      beforeWallMs: median(hosts.map(result => result.wallMs)), afterWallMs: median(memos.map(result => result.wallMs)),
      beforeAdvanceMs: median(hosts.map(result => result.advance.wallMs)), afterAdvanceMs: median(memos.map(result => result.advance.wallMs)),
      beforeCPUMs: median(hosts.map(result => result.cpuMs)), afterCPUMs: median(memos.map(result => result.cpuMs)),
      beforeAdvanceCPUMs: median(hosts.map(result => result.advance.cpuMs)), afterAdvanceCPUMs: median(memos.map(result => result.advance.cpuMs)),
      beforeEstimatedAllocatedBytes: median(hosts.map(result => result.estimatedAllocatedBytes)),
      afterEstimatedAllocatedBytes: median(memos.map(result => result.estimatedAllocatedBytes)),
      pairedAdvanceMsSaved: ["", "-2", "-3"].map(suffix =>
        results.find(result => result.stage === "host-only" + suffix).advance.wallMs -
        results.find(result => result.stage === "host-and-memo" + suffix).advance.wallMs),
    };
    summary.note = "Three host/memo pairs, order AB/BA/AB; one original pre-host baseline. Medians are actual measurements, not a statistical confidence claim. Identical profiling/sampling, no historical reconstruction or providers.";
  }
  await atomicJSON(path.join(root, mode === "repeat" ? "comparison-three-pairs.json" : "comparison.json"), summary);
  console.log(JSON.stringify({ exact: true, comparisons: summary.comparisons }));
}
(mode === "worker" ? worker() : orchestrate()).catch(error => { console.error(error); process.exit(1); });
