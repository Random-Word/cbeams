"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { fork } = require("node:child_process");
const { gzipSync, gunzipSync } = require("node:zlib");
const { recentEvents, visibleEvent, perspectiveEffects } = require("./replay-sampling.cjs");
const replayWorker = require.resolve("./replay-worker.cjs");
const MiB = 1024 * 1024;
const DEFAULT_MEMORY_MB = Math.floor(Math.min(12288, os.totalmem() / MiB * .375));
const DEFAULT_WORKERS = Math.max(1, os.availableParallelism() - 1);
const children = new Set();
let stopping = false;

function startProcess(filename, data, heapMb) {
  const child = fork(path.isAbsolute(filename) ? filename : path.join(__dirname, filename), [], {
    execArgv: [`--max-old-space-size=${heapMb}`], stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  child.terminate = () => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("close", resolve); child.kill("SIGTERM");
  });
  child.send(data);
  return child;
}
function startReplay(data) {
  return startProcess("replay-parallel.cjs", data, data.replayHeapMb);
}
function boundaries(saved) {
  const result = new Map(), pending = {
    a: saved.schemaVersion === 5 && !!saved.initialPending?.a,
    b: saved.schemaVersion === 5 && !!saved.initialPending?.b,
  };
  let turn = saved.initialState?.turn ?? 0;
  for (let index = 0; index < saved.history.length; index++) {
    const action = saved.history[index];
    if (action.phase !== "orders") continue;
    pending[action.side] = true;
    if (pending.a && pending.b) {
      if (saved.resolutionPending && index === saved.history.length - 1) break;
      result.set(++turn, index + 1);
      pending.a = pending.b = false;
    }
  }
  return result;
}
const rawSize = entry => entry ? (entry.world?.bytes ?? entry.rawBytes ?? 0) + (entry.physical?.bytes || 0) : 0;
function reservationMb(segment, heapMb, terminalRawBytes) {
  const raw = Math.max(rawSize(segment.start), rawSize(segment.end) || terminalRawBytes);
  // RSS admission estimate, not the V8 heap ceiling plus hypothetical allocations.
  // The measured 371b8a59 segments peak at 3.49–3.77 GiB with a 4 GiB heap.
  // Three decoded-token copies plus 512 MiB cover that fixture without reserving
  // the full native export/roundtrip graphs that display replay no longer builds.
  return Math.max(heapMb, 512 + Math.ceil(3 * raw / MiB));
}
async function plan(saved, data, entries) {
  const points = boundaries(saved), initialTurn = saved.initialState?.turn ?? 0;
  const keyframes = entries.filter(e => e.status === "published" && e.turn > initialTurn);
  if (!keyframes.length) return null;
  for (const entry of keyframes) {
    if (entry.matchId !== data.id || entry.buildId !== saved.buildId || !points.has(entry.turn) ||
        entry.turn > saved.turn || entry.time <= (saved.continuation?.time ?? 0))
      throw Object.assign(new Error("Checkpoint does not match the recorded timeline."), { code: "CHECKPOINT_IDENTITY" });
    for (const component of [entry.world, entry.physical]) if (component) {
      const info = await fs.lstat(path.join(data.logDir, "checkpoints", data.id, component.filename));
      if (!info.isFile() || info.isSymbolicLink() || info.size !== component.compressedBytes)
        throw Object.assign(new Error("Checkpoint component is unavailable."), { code: "CHECKPOINT_CORRUPT" });
    }
  }
  const segments = [];
  let start = null, from = 0;
  for (const end of keyframes) {
    segments.push({ start, end, from, to: points.get(end.turn) });
    start = end; from = points.get(end.turn);
  }
  segments.push({ start, end: null, from, to: saved.history.length });
  // The terminal state can be larger than the last keyframe.
  const terminalRaw = Math.ceil(Math.max(...keyframes.map(rawSize)) * 1.5);
  for (const segment of segments) segment.reservationMb = reservationMb(segment, data.replayHeapMb, terminalRaw);
  return { segments, keyframes };
}
function launch(data, onProgress) {
  if (stopping) return Promise.reject(new Error("Replay generation cancelled."));
  return new Promise((resolve, reject) => {
    const child = startProcess(replayWorker, data, data.replayHeapMb);
    children.add(child);
    let result, failure;
    child.on("message", status => {
      if (status.status === "error") failure = Object.assign(new Error(status.error), { code: status.code });
      else if (status.status === "ready" || status.status === "segment-ready") result = status;
      else onProgress(status);
    });
    child.once("error", error => { failure = error; });
    child.once("close", code => {
      children.delete(child);
      if (failure || code !== 0 || !result)
        reject(failure || Object.assign(new Error("Replay process stopped before publication."), { code: "REPLAY_PROCESS" }));
      else resolve(result);
    });
  });
}
async function pool(segments, data, notify, runSegment = launch) {
  const limit = Math.min(data.replayConcurrency, os.availableParallelism()), results = new Array(segments.length);
  const queued = segments.map((segment, index) => ({ segment, index }));
  // Checkpoint starts are independent of earlier segments. Start likely expensive
  // late intervals first, keeping their original indices for chronological stitch.
  queued.sort((a, b) => rawSize(b.segment.start) * (b.segment.to - b.segment.from) -
    rawSize(a.segment.start) * (a.segment.to - a.segment.from) || a.index - b.index);
  let used = 0, failure, running = 0, peakWorkers = 0, peakReservedMb = 0;
  const active = new Set();
  async function next({ index, segment }) {
    const dir = path.join(data.dir, "segments", String(index));
    used += segment.reservationMb;
    running++;
    peakWorkers = Math.max(peakWorkers, running); peakReservedMb = Math.max(peakReservedMb, used);
    try {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      notify({ status: "generating", phase: "segment-starting", segment: index,
        activeWorkers: running, reservedMb: used, time: segment.start?.time ?? 0, frames: 0 });
      const result = await runSegment({ ...data, dir, segment }, status => notify({ ...status,
        segment: index, progress: results.filter(Boolean).length / segments.length }));
      results[index] = { ...result, dir, segment };
      notify({ status: "generating", phase: "segment-ready", segment: index,
        time: result.proof.time, frames: results.reduce((n, r) => n + (r?.profile.snapshots || 0), 0),
        progress: results.filter(Boolean).length / segments.length, proof: result.proof, profile: result.profile });
    } catch (error) { error.segment ??= index; failure ||= error; }
    finally { used -= segment.reservationMb; running--; }
  }
  while (queued.length || active.size) {
    if (failure) {
      await Promise.all([...children].map(child => child.terminate()));
      await Promise.all(active);
      throw failure;
    }
    let admissible;
    while (active.size < limit &&
        (admissible = queued.findIndex(s => used + s.segment.reservationMb <= data.replayMemoryMb)) !== -1) {
      const task = next(queued.splice(admissible, 1)[0]);
      active.add(task);
      task.finally(() => active.delete(task));
    }
    if (!active.size)
      throw Object.assign(new Error("Replay memory budget cannot admit a segment."), { code: "REPLAY_MEMORY_BUDGET" });
    await Promise.race(active);
  }
  if (failure) throw failure;
  results.scheduling = { workers: peakWorkers, workerLimit: limit, logicalCpuCount: os.cpus().length,
    availableParallelism: os.availableParallelism(), peakReservedMb };
  return results;
}
async function stitch(results, data, keyframes, started) {
  const chunks = [], events = [], derived = [], effects = [], decisions = [], profile = {}, warnings = [];
  const recentDerived = { a: [], b: [], truth: [] };
  let frames = { a: [], b: [], truth: [] }, bytes = 0, count = 0;
  const flush = async () => {
    if (!frames.truth.length) return;
    chunks.push({ start: frames.truth[0].time, end: frames.truth.at(-1).time, count: frames.truth.length });
    for (const side of ["a", "b", "truth"]) {
      const compressed = gzipSync(JSON.stringify(frames[side]));
      bytes += compressed.length;
      if (bytes > 512 * MiB) throw new Error("Replay exceeds the 512 MiB cache safety bound. No frames were published.");
      const filename = path.join(data.dir, `${side}-${chunks.length - 1}.json.gz`);
      await fs.writeFile(filename + ".pending", compressed, { mode: 0o600 });
      await fs.rename(filename + ".pending", filename);
    }
    frames = { a: [], b: [], truth: [] };
  };
  let lastIndex, lastTime = -Infinity;
  for (let segmentIndex = 0; segmentIndex < results.length; segmentIndex++) {
    const result = results[segmentIndex], previous = results[segmentIndex - 1];
    if (previous && (result.proof.startHash !== previous.proof.stateHash ||
        result.proof.fromTurn !== previous.proof.toTurn || result.proof.fromTime !== previous.proof.time))
      warnings.push({ code: "SEGMENT_BOUNDARY_MISMATCH", segment: segmentIndex });
    const part = JSON.parse(await fs.readFile(path.join(result.dir, "segment.json"), "utf8"));
    lastIndex = part.index;
    warnings.push(...part.index.verification.warnings.map(w => ({ ...w, segment: segmentIndex })));
    events.push(...part.allEvents); derived.push(...part.derivedEvents);
    effects.push(...part.index.effects.truth);
    decisions.push(...part.index.decisions);
    for (const [name, value] of Object.entries(result.profile))
      if (typeof value === "number") profile[name] = name === "peakRssBytes" ?
        Math.max(profile[name] || 0, value) : (profile[name] || 0) + value;
    for (let chunk = 0; chunk < part.index.chunks.length; chunk++) {
      const views = {};
      for (const side of ["a", "b", "truth"]) views[side] = JSON.parse(gunzipSync(
        await fs.readFile(path.join(result.dir, `${side}-${chunk}.json.gz`))));
      for (let i = 0; i < views.truth.length; i++) {
        const time = views.truth[i].time;
        if (time < lastTime) throw new Error("Replay segment chronology differs.");
        lastTime = time;
        if (++count > 100000) throw new Error("Replay exceeds the 100,000-frame safety bound. No frames published.");
        for (const side of ["a", "b", "truth"]) {
          const frame = views[side][i], added = frame._replayDerived;
          delete frame._replayDerived;
          for (const event of added) {
            const visible = side === "truth" ? event : visibleEvent(event, side);
            if (visible) recentDerived[side].push(visible);
          }
          recentDerived[side] = recentDerived[side].slice(-16);
          frame.events = [...frame.events, ...recentEvents(recentDerived[side], time)]
            .sort((a, b) => a.time - b.time).slice(-16);
          frames[side].push(frame);
        }
        if (frames.truth.length === 128) await flush();
      }
    }
  }
  await flush();
  const pickEvent = event => {
    const fields = ["time", "type", "shipId", "sourceId", "targetId", "bodyId", "side", "message", "concededBy", "winner"];
    return { ...Object.fromEntries(fields.filter(k => event[k] !== undefined).map(k => [k, event[k]])),
      time: event.at ?? event.time };
  };
  const index = { ...lastIndex, frames: count, chunks, compressedBytes: bytes,
    events: Object.fromEntries(["a", "b", "truth"].map(side => [side, [...events, ...derived]
      .filter(e => (e.at ?? e.time) <= lastIndex.duration)
      .map(e => side === "truth" ? e : visibleEvent(e, side)).filter(Boolean)
      .map(pickEvent).sort((a, b) => a.time - b.time)])),
    effects: Object.fromEntries(["a", "b", "truth"].map(side => [side,
      perspectiveEffects(effects, side, lastIndex.duration).sort((a, b) => (a.visibleAt ?? a.time) - (b.visibleAt ?? b.time))])),
    decisions: [...new Set(decisions)], generationMs: Date.now() - started, profile,
    verified: false, verification: { status: "not-run", warnings },
    keyframes: [{ turn: results[0].proof.fromTurn, time: results[0].proof.fromTime,
      stateHash: results[0].proof.startHash },
    ...keyframes.map(k => ({ turn: k.turn, time: k.time, stateHash: k.stateHash, integrity: "sha256-token" }))],
    parallel: { ...results.scheduling, memoryBudgetMb: data.replayMemoryMb,
      coordinatorHeapMb: data.replayHeapMb,
      segments: results.map(r => ({ ...r.proof, reservationMb: r.segment.reservationMb, profile: r.profile })) },
  };
  await fs.writeFile(path.join(data.dir, "index.pending"), JSON.stringify(index), { mode: 0o600 });
  await fs.rename(path.join(data.dir, "index.pending"), path.join(data.dir, "index.json"));
  return index;
}
async function generate(data, notify) {
  const started = Date.now();
  let planned;
  try {
    if (data.replayConcurrency > 1) {
      const entries = await require("./planning-checkpoints.cjs").listCheckpoints({ logDir: data.logDir, matchId: data.id });
      if (entries.some(e => e.status === "published")) {
        const saved = await require("./match-storage.cjs").readMatch(path.join(data.logDir, "matches", data.id + ".json"));
        planned = await plan(saved, data, entries);
      }
    }
    if (planned) {
      const results = await pool(planned.segments, data, notify);
      const index = await stitch(results, data, planned.keyframes, started);
      try { await fs.rm(path.join(data.dir, "segments"), { recursive: true, force: true }); }
      catch { notify({ status: "generating", phase: "cache-cleanup-pending", time: index.duration, frames: index.frames }); }
      return { status: "ready", cacheKey: data.key, index };
    }
  } catch (error) {
    await Promise.all([...children].map(child => child.terminate()));
    if (stopping) throw error;
    await fs.rm(path.join(data.dir, "segments"), { recursive: true, force: true });
    notify({ status: "generating", phase: "sequential-fallback", time: 0, frames: 0,
      fallback: error.code || "SEGMENT_GENERATION" });
    data = { ...data, fallback: { code: error.code || "SEGMENT_GENERATION",
      ...(Number.isInteger(error.segment) ? { segment: error.segment } : {}) } };
  }
  return launch(data, notify);
}
if (require.main === module) {
  const stop = () => {
    if (stopping) return;
    stopping = true;
    Promise.all([...children].map(child => child.terminate())).finally(() => process.exit(1));
  };
  process.on("disconnect", stop); process.on("SIGTERM", stop);
  process.once("message", data => {
    generate(data, status => { if (!stopping) process.send?.(status); }).then(
      result => { if (!stopping) process.send(result, () => process.exit(0)); },
      error => { if (!stopping) process.send({ status: "error", error: error.message }, () => process.exit(1)); });
  });
}
module.exports = { startReplay, boundaries, reservationMb, pool, DEFAULT_MEMORY_MB, DEFAULT_WORKERS };
