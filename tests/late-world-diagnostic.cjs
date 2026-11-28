"use strict";
const fs = require("node:fs"), fsp = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict"), inspector = require("node:inspector");
const { PerformanceObserver } = require("node:perf_hooks");
const Codec = require("../json-hash.cjs");
const { publishCache, afterPublished, writeComponent, structuralSample } = require("./late-world-cache.cjs");
const [inputRoot, matchId, out] = process.argv.slice(2), root = path.resolve(out || "");
const expectedId = "8bfd3562-3dca-4299-9b76-ca968ef99fc4";
const expectedBuild = "c1d144720b6944ba5129da4e6f2d10d003e95605a9c5d0a1813bd3d63ae93513";
const expectedHash = "a15b7959aa215d7404cda2db4b46fe1a5aa8aaac2045f13ec7e4a7bd5c3c3eb0";
assert.equal(matchId, expectedId);
assert.ok(inputRoot && out && root.startsWith(path.resolve(".test-work") + path.sep));
assert.ok(!fs.existsSync(root), "Use a new private output directory.");
fs.mkdirSync(root, { mode: 0o700 }); fs.mkdirSync(path.join(root, "matches"), { mode: 0o700 });
const started = performance.now(), deadline = Number(process.env.CBEAMS_PROFILE_DEADLINE) || Date.now() + 45 * 60 * 1000;
const archive = path.join(inputRoot, "matches", matchId + ".json");
assert.ok(deadline > Date.now() && deadline <= Date.now() + 45 * 60 * 1000, "Do not extend the45-minute wall budget.");
let phase = "prepare", world, capture, immutableBase, activeHash = null, durableResolve, phaseCPU, memoryTimer;
const hashes = new WeakMap(), restores = [], result = { startedAt: new Date().toISOString(), method: {
  reconstructed: "Recorded accepted decisions, exact archived c1 engine; no providers.",
  continuation: "Counterfactual: retained actual B input, empty-group standing-order A input, deterministic captain continue; failed turn50 input/decisions unavailable.",
  instrumentation: "In-process passive export/JSON/crypto/I-O timing wrappers,1ms V8 CPU sampling,256KiB allocation sampling; overlapping inclusive spans are not additive.",
  resourceLimits: { wallMinutes: 45, heapGiB: 8, additionalScratchGiB: 1.5, minimumFreeGiB: 10 },
}, spans: {}, progress: [], hashes: [], storage: [], memory: [], gc: [], auditTimeline: [] };
function retainedBytes(dir) {
  if (!fs.existsSync(dir)) return 0;
  let bytes = 0;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name), stat = fs.lstatSync(file);
    if (stat.isFile()) bytes += stat.size;
    else if (stat.isDirectory() && !stat.isSymbolicLink()) bytes += retainedBytes(file);
  }
  return bytes;
}
const priorScratch = path.resolve(".test-work/turn-cost-profile/late-world-1");
const priorScratchBytes = retainedBytes(priorScratch);
function componentOptions() {
  return { maxBytes: 1.5 * 1024 ** 3 - priorScratchBytes - retainedBytes(root), guard };
}
function saveProgress() {
  const file = path.join(root, "progress.json"), candidate = file + ".candidate";
  fs.writeFileSync(candidate, JSON.stringify({ ...result, phase, elapsedMs: performance.now() - started }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(candidate, file);
}
function guard() {
  if (Date.now() >= deadline) throw Object.assign(new Error("45-minute offline profile budget exhausted."), { code: "PROFILE_DEADLINE" });
  const stat = fs.statfsSync(root);
  assert.ok(stat.bavail * stat.bsize >= 10 * 1024 ** 3, "Free space below10GiB; stopping without increasing budgets.");
  assert.ok(retainedBytes(root) + priorScratchBytes <= 1.5 * 1024 ** 3, "Owned scratch exceeded1.5GiB.");
}
function measure(label, fn) {
  const key = phase + "." + label, start = performance.now(), cpu = process.cpuUsage();
  const done = () => {
    const row = result.spans[key] ||= { calls: 0, wallMs: 0, cpuMs: 0 }, used = process.cpuUsage(cpu);
    row.calls++; row.wallMs += performance.now() - start; row.cpuMs += (used.user + used.system) / 1000;
  };
  try { const value = fn(); if (value?.then) return value.finally(done); done(); return value; }
  catch (error) { done(); throw error; }
}
function wrap(object, key, fn) {
  const original = object[key]; object[key] = fn(original);
  restores.push(() => { object[key] = original; });
}
wrap(crypto, "createHash", original => function(...args) {
  const hash = original.apply(this, args), row = activeHash;
  if (row) {
    const update = hash.update;
    hash.update = function(text, ...rest) {
      row.characters += text.length; row.chunks++; row.maxChunkCharacters = Math.max(row.maxChunkCharacters, text.length);
      return update.call(this, text, ...rest);
    };
  }
  return hash;
});
wrap(Codec, "hashJSON", original => function(value, ...args) {
  const previous = activeHash, row = { phase, characters: 0, chunks: 0, maxChunkCharacters: 0 };
  activeHash = row;
  try {
    const digest = measure("hash", () => original(value, ...args));
    if (value?.engagement && value?.ships && typeof value.time === "number") {
      Object.assign(row, { hash: digest, turn: value.turn, time: value.time });
      hashes.set(value, row); result.hashes.push(row);
    }
    return digest;
  } finally { activeHash = previous; }
});
const { createSystemService, snapshotEntry } = require("../system-service.cjs");
const { writeMatch, storageReference } = require("../match-storage.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const session = new inspector.Session(); session.connect();
const post = (method, params = {}) => new Promise((resolve, reject) => session.post(method, params,
  (error, value) => error ? reject(error) : resolve(value)));
const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function verifiedSources(buildId) {
  const dir = path.join(inputRoot, "builds", buildId), manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json")));
  const hash = crypto.createHash("sha256"), differences = [];
  for (const name of manifest.files) {
    assert.match(name, /^[a-z0-9-]+\.(js|css|html)$/);
    const content = fs.readFileSync(path.join(dir, name), "utf8");
    hash.update(name + "\0" + content + "\0");
    if (name.endsWith(".js") && fs.existsSync(name) && fs.readFileSync(name, "utf8") !== content) differences.push(name);
  }
  assert.equal(hash.digest("hex"), buildId);
  return { buildId, rootJavaScriptDifferences: differences };
}
async function prepare() {
  guard();
  const bytes = fs.readFileSync(archive), saved = JSON.parse(bytes);
  assert.equal(saved.id, expectedId); assert.equal(saved.buildId, expectedBuild); assert.equal(saved.stateHash, expectedHash);
  assert.equal(saved.turn, 50); assert.equal(saved.resolutionPending, undefined);
  assert.equal(saved.captainDecisions.filter(record => record.turn >= 50).length, 0);
  result.source = { matchId, buildId: saved.buildId, archiveSHA256: digest(bytes), archiveBytes: bytes.length,
    stateHash: saved.stateHash, initialTurn: saved.initialState.turn, acceptedTurn: saved.turn,
    ...verifiedSources(saved.buildId) };
  await measure("lineage", () => require("../system-migration.cjs").verifyMigrationLineage(saved, inputRoot));
  result.earlyStructure = { journalEntries: saved.initialState.engagement.journal.length,
    checkpointGraphNodes: saved.initialState.engagement.runnerCheckpoint.runner.state.nodes.length };
  await fsp.symlink(path.join(inputRoot, "builds"), path.join(root, "builds"), "dir");
  await fsp.symlink(path.join(inputRoot, "matches", saved.continuation.matchId + ".json"),
    path.join(root, "matches", saved.continuation.matchId + ".json"));
  const reusable = path.join(priorScratch, "match-bases", saved.continuation.stateHash + ".json");
  if (fs.existsSync(reusable)) {
    await fsp.mkdir(path.join(root, "match-bases"), { mode: 0o700 });
    await fsp.link(reusable, path.join(root, "match-bases", saved.continuation.stateHash + ".json"));
    result.reusedBaseHardlink = true;
  }
  saved.auth = { a: digest("offline-profile-a"), b: digest("offline-profile-b") };
  result.initialStorage = await measure("storage", () => writeMatch(path.join(root, "matches", matchId + ".json"), saved));
  const stored = JSON.parse(fs.readFileSync(path.join(root, "matches", matchId + ".json")));
  return { strategy: saved.captainStrategy, continuation: saved.continuation, initialPending: saved.initialPending,
    storage: stored.storage };
}
function auditBoundary(w, game) {
  if (w.turn < 47 || w.turn > 50) return;
  const fields = ["time", "at", "type", "side", "shipId", "ownBodyId", "bodyId", "moduleId", "cargoId", "relicId",
    "reason", "status", "score", "epoch", "evidenceEpoch", "receivedAt", "observationEpoch", "originId", "evidenceId"];
  const selected = [];
  let relevant = 0;
  for (const [eventIndex, event] of w.events.entries()) {
    if (Math.max(event.time ?? 0, event.at ?? 0) < 28200 - 1e-7 ||
        !/destroy|kill|captur|acquir|relic|cargo|extract|scor/i.test(event.type)) continue;
    relevant++;
    if (selected.length < 1000) selected.push({ eventIndex,
      ...Object.fromEntries(fields.filter(key => event[key] !== undefined).map(key => [key, event[key]])) });
  }
  result.auditTimeline.push({ turn: w.turn, time: w.time, score: { ...w.objectives.score },
    hulls: w.ships.map(ship => ({ id: ship.id, side: ship.side, alive: ship.alive,
      operationalModules: ship.inventory.filter(module => module.hp > 0).length,
      cargo: game.carriedRelics(w, ship).map(relic => ({ cargoId: relic.id, moduleId: relic.moduleId,
        kind: relic.kind, bodyId: relic.bodyId })) })),
    objectives: game.relics(w).map(relic => Object.fromEntries(
      ["id", "kind", "moduleId", "bodyId", "side", "capturedAt", "extractedAt", "extractedBy", "scoredAt"].filter(key =>
        relic[key] !== undefined).map(key => [key, relic[key]]))),
    events: selected, omittedEvents: relevant - selected.length,
    epochNote: "Event time is publication epoch; at/evidenceEpoch/receivedAt retain original fields without substitution." });
}
function forcedGC(label) {
  if (global.gc) measure(label, () => global.gc());
  result.memory.push({ phase, label, atMs: performance.now() - started, ...process.memoryUsage() });
}
function nativeTimers() {
  for (const key of ["parse", "stringify"]) wrap(JSON, key, original => function(...args) {
    const start = performance.now(); let answer;
    try { answer = original.apply(this, args); return answer; }
    finally {
      const row = result.spans[phase + ".JSON." + key] ||= { calls: 0, wallMs: 0, maxCharacters: 0, totalCharacters: 0 };
      const length = key === "stringify" ? answer?.length || 0 : args[0]?.length || 0;
      row.calls++; row.wallMs += performance.now() - start; row.maxCharacters = Math.max(row.maxCharacters, length);
      row.totalCharacters += length;
      if (length > 16 * 1024 ** 2 && (row.largeCalls ||= []).length < 12)
        row.largeCalls.push({ characters: length, stack: new Error().stack.split("\n").slice(2, 9) });
    }
  });
  for (const key of ["writeFile", "rename"]) wrap(fsp, key, original => function(...args) {
    return typeof args[0] === "string" && args[0].startsWith(root) ?
      measure("fs." + key, () => original.apply(this, args)) : original.apply(this, args);
  });
}
async function main() {
  const metadata = await prepare(); saveProgress();
  const cacheMetadata = { source: result.source, storage: metadata.storage, continuation: metadata.continuation,
    initialPending: metadata.initialPending, matchFilename: path.join("matches", matchId + ".json") };
  const game = require(path.join(inputRoot, "builds", expectedBuild, "system-model.js"));
  assert.equal(require(path.join(root, "builds", expectedBuild, "system-model.js")), game);
  wrap(require("../match-storage.cjs"), "readMatch", original => async function(filename) {
    const saved = await original(filename);
    if (filename === path.join(root, "matches", matchId + ".json")) immutableBase = saved.initialState;
    return saved;
  });
  wrap(game, "observe", original => function(w, ...args) { capture = w; return original.call(this, w, ...args); });
  wrap(game, "advance", original => async function(w, ...args) {
    guard(); const turn = w.turn, time = w.time, at = performance.now();
    const value = await measure("advance", () => original.call(this, w, ...args));
    if (phase === "reconstruct") {
      const row = { fromTurn: turn, turn: w.turn, time: w.time, simulatedSeconds: w.time - time,
        wallMs: performance.now() - at, memory: process.memoryUsage(), journalEntries: w.engagement?.journal?.length };
      result.progress.push(row); saveProgress(); console.log(JSON.stringify({ phase, ...row })); guard();
      auditBoundary(w, game);
      if (w.turn === 42) {
        const prefix = publishCache(root, "prefix42", w, cacheMetadata, null, componentOptions());
        result.prefixCache = { file: path.basename(prefix.filename), hash: prefix.cache.worldHash, time: w.time,
          warmRuntime: false, note: "Canonical prefix only; physical journal may require replay." };
        saveProgress();
      }
    }
    return value;
  });
  const service = createSystemService({ logDir: root, atomicJSON: (...args) => measure("atomicJSON", () => atomicJSON(...args)),
    captainStrategy: { ...metadata.strategy, async decide() { return { kind: "continue" }; } },
    onStorageWrite(row) {
      result.storage.push({ phase, ...row });
      if (phase === "counterfactual" && row.kind === "state" && row.completedExecution)
        durableResolve?.(row.completedExecution);
    } });
  phase = "reconstruct"; const before = performance.now(); phaseCPU = process.cpuUsage();
  const observation = await service.request(matchId, "offline-profile-a");
  world = capture;
  assert.equal(world.turn, 50); assert.equal(world.time, 30000.041734357597);
  assert.equal(hashes.get(world)?.hash, expectedHash); assert.equal(observation.resolving, false);
  result.reconstruction = { exact: true, elapsedMs: performance.now() - before, cpu: process.cpuUsage(phaseCPU),
    hash: hashes.get(world), pending: observation.readiness };
  saveProgress();
  console.log(JSON.stringify({ phase: "accepted-hash-verified", exact: true, hash: expectedHash,
    elapsedMs: result.reconstruction.elapsedMs, worldCharacters: result.reconstruction.hash.characters }));
  result.acceptedStructure = { journalEntries: world.engagement.journal.length,
    checkpointGraphNodes: world.engagement.runnerCheckpoint.runner.state.nodes.length };
  phase = "retain-cache";
  const published = measure("writeVerifiedCache", () =>
    publishCache(root, "accepted", world, cacheMetadata, expectedHash, componentOptions()));
  const cache = published.cache; result.cacheComponent = cache.mutable;
  storageReference({ ...cacheMetadata, kind: "system-match", schemaVersion: 5, initialState: null });
  guard(); forcedGC("acceptedRetainedGC");
  result.reconstruction.cacheRetained = true; saveProgress();
  console.log(JSON.stringify({ phase: "reconstruction-complete", exact: true, hash: expectedHash,
    cacheBytes: result.cacheComponent.bytes, elapsedMs: result.reconstruction.elapsedMs,
    worldCharacters: result.reconstruction.hash.characters }));
  for (const name of ["prefix42-cache.json", "prefix42-mutable.json"]) fs.rmSync(path.join(root, name), { force: true });
  result.prefixCache.cleanedAfterVerifiedFinalCache = true;
  const battle = require(path.join(inputRoot, "builds", expectedBuild, "system-battle.js"));
  const runtime = await measure("pausedRuntimeExport", async () => {
    const snapshot = await battle.checkpoint(world, game);
    assert.equal(snapshot.time, world.time); assert.equal(snapshot.journalLength, world.engagement.journal.length);
    assert.ok(snapshot.runner.state.nodes.length <= 4000000, "Existing restore node limit exceeded.");
    assert.equal(snapshot.frameHash, Codec.hashJSON(world.tacticalFrame));
    const component = writeComponent(path.join(root, "accepted-runtime.json"), snapshot, componentOptions());
    return { ...component, time: snapshot.time, journalLength: snapshot.journalLength, frameHash: snapshot.frameHash,
      graphNodes: snapshot.runner.state.nodes.length };
  });
  assert.equal(Codec.hashJSON(world), expectedHash, "Read-only runtime export changed canonical world.");
  cache.runtime = runtime; cache.warmRuntime = "requires-separate-zero-replay-proof";
  fs.writeFileSync(published.filename, JSON.stringify(cache, null, 2) + "\n", { mode: 0o600 });
  result.runtimeExport = runtime; saveProgress(); forcedGC("runtimeExportGC");
  for (const key of ["afterStep", "moveShips", "decisionState", "decisionPoints", "clone", "contactsFor",
    "receiverIntelligence", "captureReceipts", "validateCommands", "combatOrders", "contactClock", "scoringStep"])
    if (typeof game[key] === "function") wrap(game, key, original => function(...args) {
      return measure("S." + key, () => original.apply(this, args));
    });
  wrap(game.Captains, "review", original => function(...args) { return measure("Captains.review", () => original.apply(this, args)); });
  nativeTimers();
  const observer = new PerformanceObserver(list => { for (const entry of list.getEntries())
    result.gc.push({ startTime: entry.startTime, duration: entry.duration, kind: entry.detail?.kind }); });
  observer.observe({ entryTypes: ["gc"] });
  await post("Profiler.enable"); await post("Profiler.setSamplingInterval", { interval: 1000 });
  await post("Profiler.start");
  try {
    await post("HeapProfiler.startSampling", { samplingInterval: 262144,
      includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    result.allocationSampling = { enabled: true, intervalBytes: 262144 };
  } catch (error) { result.allocationSampling = { enabled: false, error: error.message }; }
  phase = "counterfactual"; phaseCPU = process.cpuUsage(); const counterStart = performance.now();
  memoryTimer = setInterval(() => {
    try { guard(); }
    catch (error) { console.error(error.message); saveProgress(); process.exit(1); }
    result.memory.push({ phase, atMs: performance.now() - started, ...process.memoryUsage() });
  }, 2000);
  const settled = new Promise(resolve => { durableResolve = resolve; });
  const sealed = await service.request(matchId, "offline-profile-a", "orders",
    { turn: 50, command: { duration: 600, groups: [] } });
  assert.equal(sealed.resolving, true);
  const timing = await settled; clearInterval(memoryTimer); await new Promise(resolve => setImmediate(resolve));
  const counterEnd = performance.now();
  result.counterfactual = { timing, elapsedMs: performance.now() - counterStart, cpu: process.cpuUsage(phaseCPU) };
  phase = "postprofile";
  const cpuProfile = (await post("Profiler.stop")).profile;
  fs.writeFileSync(path.join(root, "late.cpuprofile"), JSON.stringify(cpuProfile), { mode: 0o600 });
  if (result.allocationSampling.enabled) {
    const allocation = (await post("HeapProfiler.stopSampling")).profile;
    fs.writeFileSync(path.join(root, "late.heapprofile"), JSON.stringify(allocation), { mode: 0o600 });
  }
  await new Promise(resolve => setImmediate(resolve)); observer.disconnect(); session.disconnect();
  const counterGC = result.gc.filter(entry => entry.startTime >= counterStart && entry.startTime <= counterEnd);
  result.counterfactual.gc = { events: counterGC.length, durationMs: counterGC.reduce((n, entry) => n + entry.duration, 0) };
  assert.equal(timing.status, "accepted", "Counterfactual failed; do not claim recovery.");
  const finalView = await service.request(matchId, "offline-profile-a");
  const finalWorld = capture, finalHash = hashes.get(finalWorld);
  assert.equal(finalView.transitionFailure, null); assert.equal(finalWorld.turn, 51);
  assert.ok(finalWorld.time > 30000.041734357597 && finalWorld.time <= 30600.041734357597);
  result.counterfactual.requestedSimulatedSeconds = 600;
  result.counterfactual.actualSimulatedSeconds = finalWorld.time - 30000.041734357597;
  result.counterfactual.terminalPhase = finalWorld.phase;
  result.final = { turn: finalWorld.turn, time: finalWorld.time, hash: finalHash,
    journalEntries: finalWorld.engagement?.journal?.length ?? null, nativeStringLimit: require("node:buffer").constants.MAX_STRING_LENGTH };
  result.final.exceedsNativeStringLimit = finalHash.characters > result.final.nativeStringLimit;
  result.coreCompletedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, "proof.json"), JSON.stringify(result, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  phase = "clone-audit";
  result.optionalStructuralSamples = await afterPublished([published.filename, path.join(root, "proof.json"),
    path.join(root, "late.cpuprofile")], () => ({ early: structuralSample(immutableBase), final: structuralSample(finalWorld) }));
  const finalSaved = JSON.parse(fs.readFileSync(path.join(root, "matches", matchId + ".json")));
  // The persisted envelope's base is unchanged; do not parse another334MB copy.
  delete finalSaved.storage; finalSaved.initialState = immutableBase;
  result.final.mutableClone = await afterPublished([published.filename, path.join(root, "proof.json"),
    path.join(root, "late.cpuprofile")], () => measure("snapshotEntry", () => {
    const snapshot = snapshotEntry({ world: finalWorld, saved: finalSaved, game, pending: { a: null, b: null } });
    return { worldClone: !!snapshot.world, checkpointShared: snapshot.world.engagement?.runnerCheckpoint === finalWorld.engagement?.runnerCheckpoint };
  }));
  result.final.directWholeWorldCloneSupported = !result.final.exceedsNativeStringLimit;
  result.final.remainingEngineCloneSites = ["system-model.js validateCommands(reconfigure)", "system-model.js projectFlight/preview"];
  phase = "verify";
  assert.equal(digest(fs.readFileSync(archive)), result.source.archiveSHA256, "Privileged archive changed; evidence must be reviewed.");
  result.final.sources = verifiedSources(expectedBuild);
  for (const restore of restores.reverse()) restore();
  forcedGC("finalRetainedGC");
  const retained = [];
  for (const name of fs.readdirSync(root)) {
    const file = path.join(root, name), stat = fs.lstatSync(file);
    if (stat.isFile()) retained.push({ file: name, bytes: stat.size });
    else if (stat.isDirectory() && !stat.isSymbolicLink()) for (const child of fs.readdirSync(file)) {
      const childStat = fs.lstatSync(path.join(file, child));
      if (childStat.isFile()) retained.push({ file: name + "/" + child, bytes: childStat.size });
    }
  }
  result.retainedFiles = retained; result.retainedBytes = retained.reduce((n, file) => n + file.bytes, 0);
  assert.ok(result.retainedBytes + priorScratchBytes <= 1.5 * 1024 ** 3, "Additional scratch exceeds1.5GiB.");
  guard(); result.resources = process.resourceUsage(); result.completedAt = new Date().toISOString();
  result.totalElapsedMs = performance.now() - started;
  fs.writeFileSync(path.join(root, "closeout-proof.json"), JSON.stringify(result, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ phase: "complete", recovered: true, final: result.final.hash,
    timing: result.counterfactual.timing, retainedBytes: result.retainedBytes }));
}
const watchdog = setTimeout(() => {
  result.error = { code: "PROFILE_DEADLINE", message: "45-minute wall budget exhausted; no automatic extension." };
  saveProgress(); process.exit(1);
}, Math.max(1, deadline - Date.now()));
main().catch(error => {
  clearInterval(memoryTimer);
  try { session.disconnect(); } catch {}
  for (const restore of restores.reverse()) restore();
  result.error = { message: error.message, code: error.code, stack: error.stack };
  saveProgress(); console.error(error); process.exitCode = 1;
}).finally(() => { clearTimeout(watchdog); });
