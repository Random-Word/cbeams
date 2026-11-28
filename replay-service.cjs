"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { FORMAT, ordinaryKey } = require("./replay-cache.cjs");
const { correctLegacyCoverage } = require("./replay-live-coverage.cjs");
const { startReplay, DEFAULT_MEMORY_MB, DEFAULT_WORKERS } = require("./replay-parallel.cjs");
const { digest } = require("./build-digest.cjs");
const validMatch = id => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

function monitorGeneration(worker, job, { generationTimeoutMs, stallTimeoutMs }) {
  let lastProgressAt = Date.now();
  const segments = new Map();
  const stop = message => {
    if (job.status.status !== "generating") return;
    job.status = { ...job.status, status: "error", error: message };
    worker.terminate();
  };
  const timer = setTimeout(() => {
    stop(`Replay generation reached its configured ${Math.round(generationTimeoutMs / 60000)}-minute limit. No index was published. Increase generationTimeoutMs to retry.`);
  }, generationTimeoutMs);
  timer.unref();
  const stallTimer = setInterval(() => {
    if (Date.now() - lastProgressAt >= stallTimeoutMs)
      stop("Replay reconstruction made no sampled or accepted progress within its configured stall timeout. No index was published. Inspect the archive or increase stallTimeoutMs to retry.");
  }, Math.min(30000, stallTimeoutMs));
  stallTimer.unref();
  return {
    progress(status) {
      const key = status.segment ?? "sequential";
      const previous = segments.get(key) || { time: -Infinity, frames: -Infinity };
      if (Number.isFinite(status.time) && status.time > previous.time ||
          Number.isFinite(status.frames) && status.frames > previous.frames) {
        lastProgressAt = Date.now();
        if (Number.isFinite(status.time)) previous.time = Math.max(previous.time, status.time);
        if (Number.isFinite(status.frames)) previous.frames = Math.max(previous.frames, status.frames);
        segments.set(key, previous);
      }
    },
    close() { clearTimeout(timer); clearInterval(stallTimer); },
  };
}

async function readBytes(filename, label, optional = false) {
  try { return await fs.readFile(filename); }
  catch (error) {
    if (error.code === "ENOENT") {
      if (optional) return null;
      throw fail(`${label} is missing.`, 404);
    }
    throw fail(`Unable to read ${label.toLowerCase()}.`, 500);
  }
}
function parseJson(bytes, label, status = 500) {
  try {
    const value = JSON.parse(bytes);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw fail(`${label} contains invalid JSON.`, status); }
}
async function readJson(filename, label, optional = false) {
  const bytes = await readBytes(filename, label, optional);
  return bytes === null ? null : parseJson(bytes, label);
}
const workerErrors = new Set([
  "Invalid source manifest.", "Archived source hash mismatch.",
  "Replay exceeds the 512 MiB cache safety bound. No frames were published.",
  "Replay exceeds the 100,000-frame safety bound. No frames published.",
  "Unsupported archived strategic/event hooks.", "Unsupported archived tactical step hook.",
  "System replay differs from recorded state hash; no unverified frames are available.",
  "Archive phase disagrees with reconstructed state; refusing a false completed replay.",
  "Continuation checkpoint hash mismatch.",
]);

function createReplayService({ logDir, replayHeapMb = 4096,
  replayConcurrency = DEFAULT_WORKERS, replayMemoryMb = Math.max(DEFAULT_MEMORY_MB, replayHeapMb),
  generationTimeoutMs = 6 * 60 * 60 * 1000, stallTimeoutMs = 30 * 60 * 1000, isLive = () => false,
  liveStatus = () => null, devFlags = {} }) {
  for (const [label, value] of Object.entries({ replayHeapMb, replayConcurrency, replayMemoryMb, generationTimeoutMs, stallTimeoutMs }))
    if (!Number.isSafeInteger(value) || value <= 0 || value > 2147483647)
      throw fail(`Invalid replay ${label} configuration.`);
  if (replayConcurrency > 1 && replayMemoryMb < replayHeapMb)
    throw fail("Invalid replay memory configuration: reserve at least replayHeapMb MiB for one process.");
  const jobs = new Map(), coverage = new Map();
  function access(item, { operator = false } = {}) {
    if (isLive(item.saved.id) && item.saved.phase !== "complete" && !item.stop && !operator)
      throw fail("Live replay is private until this match stops. Operator access is required for its unfinished replay.", 403);
  }
  async function liveFallback(id) {
    const status = await readJson(path.join(logDir, "replays", id, "live", "status.json"), "Live replay status", true);
    const runtime = liveStatus(id);
    return status || runtime?.status === "gap" ? { code: "LIVE_CAPTURE_INCOMPLETE",
      reason: status?.reason || runtime?.code || "ACCEPTED_HEAD_NOT_CAPTURED",
      acceptedTurn: status?.acceptedTurn ?? null, acceptedTime: status?.acceptedTime ?? null,
      recovery: "Retained accepted frames remain available. Missing capture intervals are labelled gaps; reconstruction is developer-only." } : null;
  }
  function livePending(item) {
    const runtime = liveStatus(item.saved.id);
    return runtime?.status === "saving" && runtime.cacheKey === item.key && Date.now() - runtime.savingAt < 10000 ?
      { status: "generating", phase: "live-persistence", cacheKey: item.key, progress: 0, time: 0 } : null;
  }
  async function archiveStop(id) {
    const stop = await readJson(path.join(logDir, "match-stops", id + ".json"), "Match stop metadata", true);
    if (stop && (stop.matchId !== id || stop.status !== "unfinished" || stop.terminalReason !== "defect_reported"))
      throw fail("Match stop metadata is invalid.", 422);
    return stop ? { status: "unfinished", terminalReason: "defect_reported" } : null;
  }
  const present = (value, stop) => !stop || !value.index ? value : { ...value,
    index: { ...value.index, ...stop, completed: false, winner: null, outcome: null } };
  async function readIndex(dir, id, key, optional = false, { legacy = false } = {}) {
    let index = await readJson(path.join(dir, "index.json"), "Replay cache index", optional);
    const legacyCapture = legacy && [15, 16].includes(index?.format) && index.capture?.mode === "live";
    if (index && (index.format !== FORMAT && !legacyCapture || index.id !== id || index.cacheKey !== key ||
      !Array.isArray(index.chunks)))
      throw fail("Replay cache index is invalid.", 500);
    if (legacyCapture) {
      if (!index.chunks.length || !index.chunks.every(chunk =>
        ["a", "b", "truth"].every(side => /^[a-f0-9]{64}$/.test(chunk.sha256?.[side]))))
        throw fail("Legacy replay chunk integrity metadata is invalid.", 500);
      index = { ...index, sensorChannels: "legacy-unavailable" };
    }
    if (index?.capture?.mode === "live" && index.capture.complete === false && index.capture.version === undefined) {
      const identity = sha(JSON.stringify(index));
      let cached = coverage.get(key);
      if (cached?.identity !== identity) {
        cached = { identity, result: correctLegacyCoverage(index, path.dirname(dir)) };
        coverage.set(key, cached);
        if (coverage.size > 32) coverage.delete(coverage.keys().next().value);
      }
      return cached.result;
    }
    return index;
  }
  async function retained(item) {
    if (!item.boundary) return null;
    const root = path.join(logDir, "replays", item.saved.id);
    const names = await fs.readdir(root).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    let best;
    for (const key of names) if (/^[a-f0-9]{64}$/.test(key)) {
      const dir = path.join(root, key), index = await readIndex(dir, item.saved.id, key, true, { legacy: true });
      if (!Number.isSafeInteger(index?.boundaryRevision) || index.boundaryRevision < 0 ||
          !Number.isFinite(index.duration) || index.duration < 0 ||
          index.boundaryRevision > item.saved.boundary.latest.revision ||
          index.duration > item.saved.time || best && index.boundaryRevision <= best.index.boundaryRevision) continue;
      const legacy = index.format !== FORMAT;
      if (legacy) {
        const revision = `${item.saved.id}:${index.boundaryRevision}`;
        if (index.sourceHash !== item.saved.buildId || index.stateHash !== revision ||
            key !== sha(`${index.format}\0${revision}\0${item.saved.buildId}\0${revision}`)) continue;
      }
      best = { dir, key, index, legacy };
    }
    if (!best) return null;
    if ((best.legacy || best.key === item.key) &&
        best.index.boundaryRevision === item.saved.boundary.latest.revision &&
        best.index.duration === item.saved.time) return best;
    best.index = { ...best.index, completed: false, outcome: null, winner: null,
      capture: { ...best.index.capture, complete: false,
        gaps: [...(best.index.capture?.gaps || []), { code: "LIVE_CAPTURE_INCOMPLETE",
          from: best.index.duration, to: item.saved.time, acceptedBoundaryRevision: item.saved.boundary.latest.revision }] } };
    return best;
  }
  async function archive(id) {
    if (!validMatch(id)) throw fail("Invalid replay match ID.");
    const stop = await archiveStop(id);
    let bytes;
    try { bytes = await readBytes(path.join(logDir, "matches", id + ".json"), "Replay archive"); }
    catch (error) {
      if (error.status !== 404) throw error;
      // The removed adaptive-v1 research engine wrote separate archive
      // directories. They remain untouched on disk but have no reader.
      const research = await fs.stat(path.join(logDir, "adaptive-matches", id)).catch(() => null);
      if (research) throw Object.assign(fail("Unsupported engine: this archive was produced by the removed adaptive-v1 research engine and has no replay reader. The archive is retained unchanged.", 422),
        { code: "UNSUPPORTED_ENGINE" });
      throw fail("Replay archive is missing.", 404);
    }
    const saved = parseJson(bytes, "Replay archive", 422);
    if (require("./boundary-store.cjs").isBoundarySchema(saved.schemaVersion) &&
        saved.kind === "system-match" && saved.id === id && saved.boundary?.latest) {
      const revision = `${id}:${saved.boundary.latest.revision}`;
      const key = ordinaryKey(revision, saved.buildId, revision);
      return { saved, key, dir: path.join(logDir, "replays", id, key), stop, boundary: true };
    }
    try { require("./match-storage.cjs").storageReference(saved); }
    catch (error) { throw Object.assign(fail(error.message, 422), { code: error.code }); }
    if (typeof saved.kind === "string" && saved.kind !== "system-match")
      throw Object.assign(fail("Not a system replay archive.", 422), { nonSystem: true });
    if (saved.id !== id || saved.kind !== "system-match" || ![3, 4, 5].includes(saved.schemaVersion))
      throw fail("Unsupported replay archive.", 422);
    if (!/^[a-f0-9]{64}$/.test(saved.buildId) || !/^[a-f0-9]{64}$/.test(saved.stateHash))
      throw fail("Replay requires a pinned source and recorded state hash.", 422);
    const key = ordinaryKey(sha(bytes), saved.buildId, saved.stateHash);
    return { saved, key, dir: path.join(logDir, "replays", id, key), stop };
  }
  async function checkBuild(saved) {
    const dir = path.join(logDir, "builds", saved.buildId);
    const manifest = await readJson(path.join(dir, "manifest.json"), "Archived build manifest");
    if (manifest.id !== saved.buildId || !Array.isArray(manifest.files) ||
      !manifest.files.every(name => /^[a-z0-9-]+\.(c?js|css|html)$/.test(name)))
      throw fail("Invalid archived build manifest.", 422);
    const files = Object.fromEntries(await Promise.all(manifest.files.map(async name =>
      [name, (await readBytes(path.join(dir, name), "Archived build source")).toString("utf8")])));
    if (digest(files, manifest.files) !== saved.buildId)
      throw fail("Archived source hash mismatch; refusing replay.", 422);
  }
  return {
    async list(unfinished = false, options) {
      const names = await fs.readdir(path.join(logDir, "matches")).catch(e => {
        if (e.code === "ENOENT") return [];
        throw fail("Unable to list replay archives.", 500);
      });
      const summaries = [], diagnostics = [];
      // Read one archive at a time: journals can be large, and are never returned.
      for (const name of names) {
        if (!validMatch(name.replace(/\.json$/, "")) || !name.endsWith(".json")) continue;
        const id = name.slice(0, -5);
        try {
          const stat = await fs.stat(path.join(logDir, "matches", name));
          const metadataPath = path.join(logDir, "replays", "catalog", id + ".json");
          let metadata = await readJson(metadataPath, "Replay catalog metadata", true);
          if (metadata && (!Number.isInteger(metadata.format) || !Number.isFinite(metadata.mtime) || !Number.isFinite(metadata.size)))
            throw fail("Replay catalog metadata is invalid.", 500);
          if (!metadata || metadata.format !== FORMAT || metadata.mtime !== stat.mtimeMs || metadata.size !== stat.size) {
            const { saved, key } = await archive(id);
            metadata = { format: FORMAT, mtime: stat.mtimeMs, size: stat.size, key,
              summary: { id, sourceHash: saved.buildId, createdAt: saved.createdAt, seed: saved.seed,
                ...(saved.signalPropagation || saved.objectiveOptions?.signalPropagation ?
                  { signalPropagation: saved.signalPropagation || saved.objectiveOptions.signalPropagation } : {}),
                ...(saved.signalStrategy || saved.objectiveOptions?.signalStrategy ?
                  { signalStrategy: saved.signalStrategy || saved.objectiveOptions.signalStrategy } : {}),
                ...(saved.pacingProfile || saved.objectiveOptions?.pacingProfile ?
                  { pacingProfile: saved.pacingProfile || saved.objectiveOptions.pacingProfile } : {}),
                ...(saved.planningClock ? { planningClock: require("./planning-clock.cjs").publicHistory(saved.planningClock) } : {}),
                status: saved.phase === "complete" ? "complete" : "unfinished", turn: saved.turn } };
            await fs.mkdir(path.dirname(metadataPath), { recursive: true, mode: 0o700 });
            const staging = metadataPath + "." + crypto.randomUUID() + ".pending";
            await fs.writeFile(staging, JSON.stringify(metadata), { mode: 0o600 });
            await fs.rename(staging, metadataPath);
          }
          const stop = await archiveStop(id), summary = { ...metadata.summary, ...stop };
          if (!summary || summary.id !== id || !["complete", "unfinished"].includes(summary.status) ||
            !/^[a-f0-9]{64}$/.test(metadata.key))
            throw fail("Replay catalog metadata is invalid.", 500);
          if (!unfinished && summary.status !== "complete") continue;
          const privateLive = isLive(id) && summary.status !== "complete" && !stop && !options?.operator;
          let cached = privateLive ? null : await readIndex(path.join(logDir, "replays", id, metadata.key), id, metadata.key, true);
          let cacheKey = metadata.key;
          if (!privateLive && !cached) {
            const prefix = await retained(await archive(id));
            if (prefix) { cached = prefix.index; cacheKey = prefix.key; }
          }
          // Both sides' planning-clock histories are post-match information.
          if (privateLive) delete summary.planningClock;
          summaries.push({ ...summary, cacheKey, ready: !!cached, duration: cached?.duration ?? null,
            score: cached?.finalScore ?? null, winner: summary.status === "complete" ? cached?.winner ?? null : null });
        } catch (error) {
          if (!error.nonSystem) diagnostics.push({ id, status: error.status || 500,
            error: error.status ? error.message : "Unable to inspect replay archive or update its catalog metadata." });
        }
      }
      return { format: FORMAT, matches: summaries.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 250),
        diagnostics };
    },
    async generate(id, options) {
      const item = await archive(id);
      access(item, options);
      const captured = await readIndex(item.dir, id, item.key, true);
      if (captured) return present({ status: "ready", cacheKey: item.key, cached: true, index: captured }, item.stop);
      const retainedPrefix = await retained(item);
      if (retainedPrefix) return present({ status: "ready", cacheKey: retainedPrefix.key, index: retainedPrefix.index,
        liveCapture: await liveFallback(id) }, item.stop);
      if (item.boundary || !devFlags.replay)
        return { status: "gap", cacheKey: item.key, liveCapture: await liveFallback(id),
          error: "No captured accepted frames for this boundary. Physics reconstruction is developer-only and is not supported by this save schema." };
      await checkBuild(item.saved);
      const cached = await readIndex(item.dir, id, item.key, true);
      if (cached) return present({ status: "ready", cacheKey: item.key, cached: true, index: cached }, item.stop);
      const saving = livePending(item);
      if (saving) return saving;
      const prefix = await retained(item);
      if (prefix) return present({ status: "ready", cacheKey: prefix.key, index: prefix.index,
        liveCapture: await liveFallback(id) }, item.stop);
      if (jobs.get(item.key)?.status.status === "error") jobs.delete(item.key);
      if (jobs.has(item.key)) return present({ ...jobs.get(item.key).status, cacheKey: item.key }, item.stop);
      if ([...jobs.values()].some(j => j.status.status === "generating")) throw fail("Another replay is generating. Try again shortly.", 429);
      const job = { status: { status: "generating", progress: 0, time: 0 } };
      jobs.set(item.key, job);
      let worker;
      try {
        await fs.mkdir(item.dir, { recursive: true, mode: 0o700 });
        if (jobs.get(item.key) !== job) throw fail("Replay generation was cancelled before starting.", 409);
        worker = startReplay({ logDir, id, key: item.key, dir: item.dir, format: FORMAT,
          liveFallback: await liveFallback(id),
          replayHeapMb, replayConcurrency, replayMemoryMb });
        job.worker = worker;
      } catch (error) {
        if (jobs.get(item.key) === job) jobs.delete(item.key);
        throw error.status ? error : fail("Unable to start replay generation.", 500);
      }
      const monitor = monitorGeneration(worker, job, { generationTimeoutMs, stallTimeoutMs });
      worker.on("message", status => {
        if (job.status.status === "error") return;
        monitor.progress(status);
        job.status = status.status === "error" ? { status: "error",
          error: workerErrors.has(status.error) ? status.error : "Replay reconstruction failed before publication." } : status;
      });
      worker.on("error", error => {
        if (job.status.status === "error") return;
        job.status = { status: "error", error: error.code === "ERR_WORKER_OUT_OF_MEMORY" ?
          "Replay worker exhausted its configured heap before publication. Increase replayHeapMb to retry. No index was published." :
          "Replay worker failed before publication." };
      });
      worker.on("close", () => {
        monitor.close();
        if (job.status.status === "generating") job.status = { status: "error", error: "Replay worker stopped before publication." };
      });
      return present({ ...job.status, cacheKey: item.key }, item.stop);
    },
    async status(id, options) {
      const item = await archive(id);
      access(item, options);
      const index = await readIndex(item.dir, id, item.key, true);
      if (index) return present({ status: "ready", cacheKey: item.key, index }, item.stop);
      const saving = livePending(item);
      if (saving) return saving;
      const prefix = await retained(item);
      if (prefix) return present({ status: "ready", cacheKey: prefix.key, index: prefix.index,
        liveCapture: await liveFallback(id) }, item.stop);
      return present({ ...(jobs.get(item.key)?.status || { status: "missing" }), cacheKey: item.key,
        liveCapture: await liveFallback(id) }, item.stop);
    },
    async chunk(id, perspective, number, options) {
      let item = await archive(id);
      access(item, options);
      if (item.boundary && !await readIndex(item.dir, id, item.key, true)) {
        const prefix = await retained(item);
        if (prefix) item = { ...item, dir: prefix.dir, key: prefix.key, legacy: prefix.legacy };
      }
      if (!["a", "b", "truth"].includes(perspective) || !Number.isInteger(number) || number < 0)
        throw fail("Invalid replay chunk.");
      const index = await readIndex(item.dir, id, item.key, false, { legacy: item.legacy });
      if (number >= index.chunks.length) throw fail("Replay chunk not available.", 404);
      const bytes = await readBytes(path.join(item.dir, `${perspective}-${number}.json.gz`), "Replay chunk");
      if (index.chunks[number].sha256?.[perspective] && sha(bytes) !== index.chunks[number].sha256[perspective])
        throw fail("Live replay chunk integrity check failed. Reconstruct the archive in a separate cache.", 422);
      return bytes;
    },
    async cancel(id) {
      const item = await archive(id), job = jobs.get(item.key);
      if (job?.status.status === "generating") {
        job.status = { status: "error", error: "Generation cancelled. Generate again to retry." };
        await job.worker?.terminate();
        if (jobs.get(item.key) === job) jobs.delete(item.key);
      }
      return { status: "cancelled" };
    },
    close() { for (const job of jobs.values()) job.worker?.terminate(); jobs.clear(); coverage.clear(); },
  };
}
module.exports = { createReplayService, FORMAT, validMatch, monitorGeneration };
