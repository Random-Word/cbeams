"use strict";
const thread = require("node:worker_threads");
let workerData = thread.workerData;
const ipcWrites = new Set();
const parentPort = thread.parentPort || { postMessage(value) {
  if (!process.connected) return;
  const sent = new Promise(resolve => process.send(value, () => { ipcWrites.delete(sent); resolve(); }));
  ipcWrites.add(sent);
} };
if (!thread.parentPort) {
  process.on("disconnect", () => process.exit(1));
  process.once("message", data => { workerData = data; start(); });
}
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { gzipSync } = require("node:zlib");
const { performance } = require("node:perf_hooks");
const { replayRecord, replayActions, hash } = require("./system-service.cjs");
const { pick, scores, createFrameSampler } = require("./replay-frames.cjs");
const profile = require("./replay-profile.cjs").createProfile();
const { visibleEvent, perspectiveEffects } = require("./replay-sampling.cjs");
const { instrumentProjection } = require("./replay-render.cjs");
const { installCombat } = require("./replay-facings.cjs");
async function run() {
  const { logDir, id, dir, format, key } = workerData;
  const segment = workerData.segment;
  const saved = await require("./match-storage.cjs").readMatch(path.join(logDir, "matches", id + ".json"));
  const buildDir = path.join(logDir, "builds", saved.buildId);
  const manifest = JSON.parse(fs.readFileSync(path.join(buildDir, "manifest.json"), "utf8"));
  if (manifest.id !== saved.buildId || !Array.isArray(manifest.files) ||
    !manifest.files.every(n => /^[a-z0-9-]+\.(c?js|css|html)$/.test(n))) throw new Error("Invalid source manifest.");
  const files = Object.fromEntries(manifest.files.map(n => [n, fs.readFileSync(path.join(buildDir, n), "utf8")]));
  if (require("./game-server.cjs").digest(files, manifest.files) !== saved.buildId) throw new Error("Archived source hash mismatch.");
  if (saved.continuation?.migrationId) throw new Error("Migrated tactical archives require the retired migration verifier.");
  if (workerData.verifyOnly) {
    const game = require(path.join(buildDir, "system-model.js"));
    const { world } = await replayRecord(saved, game);
    const actualHash = hash(world);
    const result = { status: "verification", matchId: id, sourceHash: saved.buildId,
      expectedStateHash: saved.stateHash, actualStateHash: actualHash,
      expectedPhase: saved.phase, actualPhase: world.phase,
      verified: actualHash === saved.stateHash && world.phase === saved.phase };
    parentPort.postMessage(result);
    return;
  }
  let frames = [], chunks = [], events = { a: [], b: [], truth: [] }, decisionTimes = [];
  const allEvents = [], effects = [], derivedEvents = [];
  let count = 0, world, bytes = 0, lastProgressAt = 0, profileCaptured = false, initialProof, frameSampler;
  const start = Date.now();
  function rememberEvent(event) {
    frameSampler.event(event);
  }
  function flushBody() {
    if (!frames.length) return;
    chunks.push({ start: frames[0].truth.time, end: frames.at(-1).truth.time, count: frames.length });
    for (const side of ["a", "b", "truth"]) {
      const compressed = gzipSync(JSON.stringify(frames.map(f => f[side])));
      bytes += compressed.length;
      if (bytes > 512 * 1024 * 1024) throw new Error("Replay exceeds the 512 MiB cache safety bound. No frames were published.");
      const filename = path.join(dir, `${side}-${chunks.length - 1}.json.gz`);
      fs.writeFileSync(filename + ".pending", compressed, { mode: 0o600 });
      fs.renameSync(filename + ".pending", filename);
    }
    frames = [];
  }
  const flush = () => profile.measure("encodingMs", flushBody);
  function sampleBody(w, forced = false, tacticalFrame = null) {
    if (world && w !== world) return;
    if (!world) world = w;
    frameSampler.sample(w, forced, tacticalFrame);
  }
  function sample(w, forced = false, tacticalFrame = null) {
    profile.metrics.callbacks++;
    const encodingBefore = profile.metrics.encodingMs;
    profile.measure("samplingMs", () => sampleBody(w, forced, tacticalFrame));
    profile.metrics.samplingMs -= profile.metrics.encodingMs - encodingBefore;
    if (w === world && Date.now() - lastProgressAt >= 2000) {
      lastProgressAt = Date.now();
      parentPort.postMessage({ status: "generating", time: w.time, frames: count, phase: "reconstruction",
        progress: decisionTimes.length / Math.max(1, (saved.history.length - 2) / 2) });
    }
    if (w === world && workerData.profileUntil && w.time >= workerData.profileUntil) {
      parentPort.postMessage({ status: "profile", time: w.time, frames: count, profile: profile.report() });
      throw new Error("Replay profiling portion complete; no verified index published.");
    }
    if (w === world && workerData.profileAt && !profileCaptured && w.time >= workerData.profileAt) {
      profileCaptured = true;
      parentPort.postMessage({ status: "generating", time: w.time, frames: count,
        profileCheckpoint: { time: w.time, frames: count, profile: profile.report() } });
    }
  }
  // Instrument only verified archived sources in this isolated worker. The hook
  // reads state after existing steps; it never changes dt, orders or physics.
  const filename = path.join(buildDir, "system-model.js");
  const source = files["system-model.js"], coreSource = files["system-core.js"] || "";
  const combatSource = (files["combat-model.js"] || "") + (files["combat-helpers.js"] || "");
  const nativeHooks = (source + coreSource).includes("cbeams.liveReplayHooks") &&
    combatSource.includes("cbeams.liveReplayHooks") &&
    (files["system-battle.js"] || "").includes("cbeams.liveReplayHooks");
  let game, facingCapture, attachNativeObserver = null;
  if (nativeHooks) {
    const hooks = require("./replay-live-hooks.cjs");
    game = hooks.load(buildDir);
    facingCapture = hooks.facings;
    const observer = {
      sample,
      event(w, ev) {
        if (w === world) profile.measure("eventMs", () => rememberEvent(ev));
      },
      combat(chunk, origin) {
        profile.measure("eventMs", () => frameSampler.combat(chunk, origin));
      },
    };
    attachNativeObserver = w => {
      if (!w || hooks.observers.has(w)) return;
      hooks.observers.set(w, {
        sample: (ww, forced, tacticalFrame) => observer.sample(ww, forced, tacticalFrame),
        event: ev => observer.event(w, ev),
        combat: (chunk, origin) => { if (w === world) observer.combat(chunk, origin); },
      });
    };
  } else {
    const marker = "moveShips(w, dt); afterStep(w, dt);";
    const eventMarker = "w.events.push({ time: w.time, type, ...details });";
    if (!source.includes(marker) || !source.includes(eventMarker)) throw new Error("Unsupported archived strategic/event hooks.");
    const gameModule = new Module(filename, module);
    gameModule.filename = filename; gameModule.paths = Module._nodeModulePaths(buildDir);
    require.cache[filename] = gameModule;
    facingCapture = installCombat(path.join(buildDir, "combat-model.js"));
    global.__cbeamsReplaySample = sample;
    global.__cbeamsReplayEvent = (w, event) => {
      // Preserve coincident emissions as separate records, even if the pinned
      // world's bounded event window later evicts an entire combat batch.
      // Guidance/validation also records into forecast clones. Those are not
      // accepted physical events and must never enter the replay timeline.
      if (w === world) profile.measure("eventMs", () => rememberEvent(event));
    };
    gameModule._compile(instrumentProjection(source).replace(marker, marker + " global.__cbeamsReplaySample(w);")
      .replace(eventMarker, eventMarker + " global.__cbeamsReplayEvent(w, w.events.at(-1));"), filename);
    game = gameModule.exports;
    const battleName = path.join(buildDir, "system-battle.js");
    const battleSource = files["system-battle.js"];
    const tacticalStep = battleSource?.includes("S.afterStep(w, dt, frame);") ? "S.afterStep(w, dt, frame);" : "S.afterStep(w, dt);";
    if (!battleSource?.includes(tacticalStep)) throw new Error("Unsupported archived tactical step hook.");
    const battle = new Module(battleName, module);
    battle.filename = battleName; battle.paths = Module._nodeModulePaths(buildDir); require.cache[battleName] = battle;
    const combatMarker = "battle.chunk = chunk;";
    if (!battleSource.includes(combatMarker)) throw new Error("Unsupported archived tactical step hook.");
    global.__cbeamsReplayCombat = (w, chunk, origin) => {
      if (w !== world) return;
      profile.measure("eventMs", () => frameSampler.combat(chunk, origin));
    };
    battle._compile(battleSource.replace(tacticalStep, tacticalStep + " global.__cbeamsReplaySample(w, false, frame);")
      .replace(combatMarker, combatMarker + " global.__cbeamsReplayCombat(w, chunk, origin);"), battleName);
  }
  frameSampler = createFrameSampler({ game, facingCapture, profile, segment: !!segment,
    onFrame(frame) { frames.push(frame); count++; if (frames.length >= 128) flush(); },
    onEvent(event, derived) { (derived ? derivedEvents : allEvents).push(event); },
    onEffect(effect) { effects.push(effect); } });
  const adapter = { ...game,
    create(...args) {
      const w = game.create(...args);
      attachNativeObserver?.(w);
      if (segment) initialProof = { turn: w.turn, time: w.time, stateHash: hash(w) };
      sample(w, true); return w;
    },
    deploy(w, ...args) { attachNativeObserver?.(w); game.deploy(w, ...args); sample(w, true); },
    concede(w, ...args) { attachNativeObserver?.(w); game.concede(w, ...args); sample(w, true); },
    applyCommands(w, ...args) { attachNativeObserver?.(w); game.applyCommands(w, ...args); frameSampler.clearFacing(); sample(w, true); },
    async advance(w, ...args) {
      attachNativeObserver?.(w);
      decisionTimes.push(w.time);
      const at = performance.now(), before = profile.report().replayMs;
      frameSampler.beginAdvance(w);
      try { await game.advance(w, ...args); }
      finally {
        frameSampler.clear();
        profile.metrics.simulationMs += performance.now() - at -
          (profile.report().replayMs - before);
      }
      sample(w, true);
      parentPort.postMessage({ status: "generating", progress: decisionTimes.length / Math.max(1, (saved.history.length - 2) / 2),
        time: w.time, frames: count, profile: profile.report() });
    },
  };
  let restored, checkpointMs = 0;
  const checkpointPhases = {};
  if (segment?.start) {
    const at = performance.now();
    restored = await require("./planning-checkpoints.cjs").restoreCheckpoint({
      logDir, matchId: id, turn: segment.start.turn, expectedBuildId: saved.buildId,
      expectedStateHash: segment.start.stateHash, forReplay: true,
      onPhase(name, elapsed) { checkpointPhases[name] = elapsed; },
    });
    checkpointMs = performance.now() - at;
    world = restored.world;
    // The preceding segment owns the forced end-boundary frame. Prime exactly
    // that sampler state without emitting a duplicate or replaying old events.
    frameSampler.prime(world);
    restored = await replayActions(saved, adapter, world, restored.pending, segment.from, segment.to);
  } else if (segment) {
    // replayRecord owns continuation validation and the initial-state clone.
    restored = await replayRecord({ ...saved, history: saved.history.slice(0, segment.to),
      resolutionPending: segment.to === saved.history.length && saved.resolutionPending }, adapter,
    { onInitialState(w) {
      initialProof = { turn: w.turn, time: w.time, stateHash: hash(w) };
      sample(w, true);
    } });
  } else restored = await replayRecord(saved, adapter, { onInitialState: w => sample(w, true) });
  const warnings = [];
  if (workerData.liveFallback) warnings.push(workerData.liveFallback);
  // Whole-timeline terminal-state verification belongs only to replay-verify.
  // Intermediate checkpoint diagnostics remain useful for independent stitching.
  let actualHash = saved.stateHash;
  if (segment?.end) {
    try { actualHash = profile.measure("verificationMs", () => hash(restored.world)); }
    catch { actualHash = null; warnings.push({ code: "STATE_DIAGNOSTIC_UNAVAILABLE" }); }
    if (actualHash !== null && actualHash !== segment.end.stateHash)
      warnings.push({ code: "SEGMENT_STATE_MISMATCH", expected: segment.end.stateHash, actual: actualHash });
  }
  if (segment?.end ? world.turn !== segment.end.turn || world.time !== segment.end.time || world.phase !== "planning" :
      restored.world.phase !== saved.phase)
    warnings.push({ code: "ARCHIVE_BOUNDARY_MISMATCH" });
  const terminal = !segment?.end && world.phase === "complete" ? game.observe({ ...world, history: {},
    intel: { a: { ...world.intel.a }, b: { ...world.intel.b } } }, "a").outcome : null;
  const outcome = terminal ? pick(terminal, ["reason", "winner", "time", "score", "materielDestroyed", "materialScore", "ranking", "concededBy"]) : null;
  flush();
  for (const side of ["a", "b", "truth"]) {
    events[side] = [...allEvents, ...derivedEvents].filter(e => (e.at ?? e.time) <= world.time)
      .map(e => side === "truth" ? e : visibleEvent(e, side)).filter(Boolean)
      .map(e => ({ ...pick(e, ["time", "type", "shipId", "sourceId", "targetId", "bodyId", "side", "message", "concededBy", "winner"]),
        time: e.at ?? e.time }))
      .sort((a, b) => a.time - b.time);
  }
  const index = { format, id, cacheKey: key, sourceHash: saved.buildId, stateHash: actualHash, verified: false,
    verification: { status: "not-run", warnings },
    ...(world.signalPropagation ? { signalPropagation: world.signalPropagation } : {}),
    ...(world.signalStrategy ? { signalStrategy: world.signalStrategy } : {}),
    decisionCadence: world.decisionCadence ?? "standard",
    startTime: saved.continuation?.time ?? 0, continuation: saved.continuation || null,
    completed: world.phase === "complete", outcome, duration: world.time, frames: count, chunks, events,
    effectsVersion: 1, effects: Object.fromEntries(["a", "b", "truth"].map(side => [side,
      perspectiveEffects(effects, side, world.time).sort((a, b) => (a.visibleAt ?? a.time) - (b.visibleAt ?? b.time))])),
    decisions: [...new Set(decisionTimes)], finalScore: scores(world), winner: world.phase === "complete" ? world.winner : null,
    gateways: game.Space ? game.Space.SCALES.flatMap((_, layer) => game.Space.gateways(layer, world)) : [],
    layers: game.Space?.SCALES || [1], generationMs: Date.now() - start, compressedBytes: bytes,
    profile: { ...profile.report(), checkpointMs, checkpointPhases, peakRssBytes: process.resourceUsage().maxRSS * 1024,
      rssScope: thread.parentPort ? "whole-process-shared-with-worker" : "isolated-process" },
    sampling: "Unchanged pinned physics; discontinuities and order boundaries retained. Timed aim-ray flashes, shield hits and blasts are separate effects. Compatible positions interpolate; private evidence holds its sampled epoch." };
  // Atomic publication: the index is the gate for all chunk access.
  if (segment) {
    fs.writeFileSync(path.join(dir, "segment.json"), JSON.stringify({ index, allEvents, derivedEvents }), { mode: 0o600 });
    index.profile.peakRssBytes = process.resourceUsage().maxRSS * 1024;
    index.profile.elapsedMs = profile.report().elapsedMs;
    parentPort.postMessage({ status: "segment-ready", proof: { fromTurn: segment.start?.turn ?? saved.initialState?.turn ?? 0,
      toTurn: world.turn, time: world.time, fromTime: segment.start?.time ?? initialProof.time,
      startHash: segment.start?.stateHash ?? initialProof.stateHash,
      stateHash: actualHash }, profile: index.profile });
    return;
  }
  if (workerData.fallback) { index.parallel = { fallback: workerData.fallback }; index.keyframes = []; }
  const staging = path.join(dir, "index.pending");
  fs.writeFileSync(staging, JSON.stringify(index), { mode: 0o600 });
  fs.renameSync(staging, path.join(dir, "index.json"));
  parentPort.postMessage({ status: "ready", cacheKey: key, index });
}
function start() {
  run().catch(error => parentPort.postMessage({ status: "error", error: error.message, code: error.code }))
    .finally(async () => {
      if (!thread.parentPort) {
        // A large final index can still be queued on the IPC pipe.
        await Promise.all([...ipcWrites]);
        process.removeAllListeners("disconnect");
        process.once("disconnect", () => process.exit(0));
        process.disconnect();
      }
    });
}
if (thread.parentPort) start();
