"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const { gzipSync } = require("node:zlib");
const { visibleEvent, perspectiveEffects } = require("./replay-sampling.cjs");
const { pick } = require("./replay-frames.cjs");
const { FORMAT } = require("./replay-cache.cjs");
const { nativeCounter, hitDefinition } = require("./replay-combat.cjs");
const { correctLegacyCoverage } = require("./replay-live-coverage.cjs");
const { syncDirectorySync } = require("./durable-store.cjs");
const sessions = new Map(), sides = ["a", "b", "truth"];
function durable(filename, bytes) {
  const fd = fs.openSync(filename, "wx", 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function publish(filename, value) {
  const staging = filename + "." + crypto.randomUUID() + ".pending";
  durable(staging, JSON.stringify(value));
  fs.renameSync(staging, filename); syncDirectorySync(path.dirname(filename));
}
function flush(s) {
  if (!s.frames.length) return;
  const number = s.nextChunk++, files = {}, hashes = {};
  for (const side of sides) {
    const bytes = gzipSync(JSON.stringify(s.frames.map(frame => frame[side])));
    s.bytes += bytes.length;
    if (s.bytes > 512 * 1024 * 1024) throw Object.assign(new Error(), { code: "LIVE_REPLAY_CAPACITY" });
    files[side] = `${s.session}-${number}-${side}.json.gz`;
    hashes[side] = crypto.createHash("sha256").update(bytes).digest("hex");
    durable(path.join(s.directory, files[side]), bytes);
  }
  syncDirectorySync(s.directory);
  s.chunks.push({ start: s.frames[0].truth.time, end: s.frames.at(-1).truth.time,
    count: s.frames.length, files, sha256: hashes });
  s.frames = [];
}
async function handle(message) {
  const { id, session, action } = message;
  let s = sessions.get(session);
  if (action === "start") {
    const directory = path.join(workerData.logDir, "replays", id, "live");
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    s = { id, session, directory, nextChunk: 0, frames: [], chunks: [], events: [], derivedEvents: [], effects: [], decisions: [],
      bytes: 0, count: 0, committed: { chunks: 0, events: 0, derivedEvents: 0, effects: 0, decisions: 0, count: 0, bytes: 0 },
      completePrefix: message.completePrefix, gaps: [], startedAt: Date.now(), boundaries: [],
      counter: message.combatSummary ? nativeCounter({ limit: 100000 }) : null, nativeChunks: 0,
      pendingCombat: [], pendingCombatEvents: 0 };
    if (!message.completePrefix) {
      try {
        const status = JSON.parse(fs.readFileSync(path.join(directory, "status.json"), "utf8"));
        if (/^[a-f0-9]{64}$/.test(status.cacheKey || "")) {
          const previous = path.join(workerData.logDir, "replays", id, status.cacheKey);
          const index = await correctLegacyCoverage(
            JSON.parse(fs.readFileSync(path.join(previous, "index.json"), "utf8")), path.dirname(previous));
          if (index.format === FORMAT && index.id === id && index.cacheKey === status.cacheKey &&
              index.sourceHash === message.sourceHash && index.capture?.mode === "live" &&
              Number.isFinite(index.duration) && index.duration <= message.resumeAt &&
              (message.resumeRevision === null || Number.isSafeInteger(index.boundaryRevision) &&
                index.boundaryRevision <= message.resumeRevision)) {
            const imported = [];
            for (const [number, chunk] of index.chunks.entries()) for (const side of sides) {
              const bytes = fs.readFileSync(path.join(previous, `${side}-${number}.json.gz`));
              if (crypto.createHash("sha256").update(bytes).digest("hex") !== chunk.sha256?.[side])
                throw Object.assign(new Error(), { code: "LIVE_PREFIX_UNAVAILABLE" });
            }
            for (const [number, chunk] of index.chunks.entries()) {
              const files = Object.fromEntries(sides.map(side => [side, `${session}-prefix-${number}-${side}.json.gz`]));
              for (const side of sides)
                fs.linkSync(path.join(previous, `${side}-${number}.json.gz`), path.join(directory, files[side]));
              imported.push({ ...chunk, files });
            }
            s.chunks.push(...imported);
            s.count = index.frames; s.bytes = index.compressedBytes; s.prefix = index;
            s.gaps = [...(index.capture.gaps || [])];
            if (index.capture.complete !== true && !s.gaps.length)
              s.gaps.push({ code: "LIVE_CAPTURE_INCOMPLETE", from: null, to: index.duration });
            if (index.duration < message.resumeAt)
              s.gaps.push({ code: "LIVE_CAPTURE_INCOMPLETE", from: index.duration, to: message.resumeAt });
            s.completePrefix = index.capture.complete === true && !s.gaps.length && index.duration === message.resumeAt;
          }
        }
      } catch (error) {
        if (error.code !== "ENOENT") s.prefixError = "LIVE_PREFIX_UNAVAILABLE";
      }
      if (!s.prefix) s.gaps.push({ code: s.prefixError || "LIVE_CAPTURE_INCOMPLETE", from: null, to: message.resumeAt });
    }
    sessions.set(session, s);
    publish(path.join(directory, "status.json"), { session, status: "capturing", completePrefix: s.completePrefix,
      cacheKey: s.prefix?.cacheKey, acceptedTurn: s.prefix?.turn, acceptedTime: s.prefix?.duration });
    return;
  }
  if (!s || s.failed) return;
  if (action === "batch") {
    for (const item of message.items) {
      if (item.type === "combat" && s.counter) {
        s.pendingCombatEvents += item.value.events.length;
        if (s.pendingCombatEvents > 100000 || s.pendingCombat.length >= 100000)
          throw Object.assign(new Error(), { code: "LIVE_REPLAY_CAPACITY" });
        s.pendingCombat.push(item.value);
      } else if (item.type === "frame") {
        if (++s.count > 100000) throw Object.assign(new Error(), { code: "LIVE_REPLAY_CAPACITY" });
        s.frames.push(item.value);
        if (s.frames.length >= 128) flush(s);
      } else {
        if (item.type === "boundaries" && s.counter) {
          // A native chunk may include a candidate suffix beyond the system's
          // interruption. Discard it now, not when a later boundary passes it.
          for (const chunk of s.pendingCombat) s.counter.observe({
            events: chunk.events.filter(e => chunk.origin + e.time <= item.value.time) }, chunk.origin);
          s.nativeChunks += s.pendingCombat.length;
          s.pendingCombat = []; s.pendingCombatEvents = 0;
        }
        const values = s[item.type];
        if (!values || values.length >= 100000) throw Object.assign(new Error(), { code: "LIVE_REPLAY_CAPACITY" });
        values.push(item.value);
      }
    }
  } else if (action === "abort") {
    s.frames = [];
    for (const name of ["chunks", "events", "derivedEvents", "effects", "decisions"]) s[name].length = s.committed[name];
    s.count = s.committed.count; s.bytes = s.committed.bytes;
    publish(path.join(s.directory, "status.json"), { session, status: s.completePrefix ? "ready" : "gap",
      cacheKey: s.acceptedKey || s.prefix?.cacheKey,
      acceptedTurn: s.acceptedMetadata?.turn ?? s.prefix?.turn,
      acceptedTime: s.acceptedMetadata?.duration ?? s.prefix?.duration, completePrefix: s.completePrefix });
    sessions.delete(session);
  } else if (action === "gap") {
    s.failed = true; s.frames = [];
    publish(path.join(s.directory, "status.json"), { session, status: "gap", reason: message.reason,
      cacheKey: s.acceptedKey || s.prefix?.cacheKey, acceptedTurn: message.turn, acceptedTime: message.time });
    sessions.delete(session);
  } else if (action === "commit") {
    flush(s);
    const { key, metadata } = message;
    if (!/^[a-f0-9]{64}$/.test(key)) throw Object.assign(new Error(), { code: "LIVE_REPLAY_IDENTITY" });
    const directory = path.join(workerData.logDir, "replays", id, key);
    const index = { format: FORMAT, id, cacheKey: key, ...metadata,
      verified: false, verification: { status: "not-run", warnings: [] }, frames: s.count,
      chunks: s.chunks.map(({ files, ...chunk }) => chunk),
      events: Object.fromEntries(sides.map(side => [side, [...(s.prefix?.events?.[side] || []),
        ...[...s.events, ...s.derivedEvents].filter(e => (e.at ?? e.time) <= metadata.duration)
        .map(e => side === "truth" ? e : visibleEvent(e, side)).filter(Boolean)
        .map(e => ({ ...pick(e, ["time", "type", "shipId", "sourceId", "targetId", "bodyId", "side", "message", "concededBy", "winner"]),
          time: e.at ?? e.time }))].sort((a, b) => a.time - b.time)])),
      effectsVersion: 1, effects: Object.fromEntries(sides.map(side => [side,
        [...(s.prefix?.effects?.[side] || []), ...perspectiveEffects(s.effects, side, metadata.duration)]
          .sort((a, b) => (a.visibleAt ?? a.time) - (b.visibleAt ?? b.time))])),
      decisions: [...new Set([...(s.prefix?.decisions || []), ...s.decisions])], compressedBytes: s.bytes, generationMs: 0,
      capture: { mode: "live", version: 2, complete: s.completePrefix, gaps: s.gaps,
        publicationMs: Date.now() - message.acceptedAt },
      sampling: "Live engine states; discontinuities and order boundaries retained. Private delivered evidence holds its sampled epoch." };
    // An index is published only for an exact, durably accepted archive head.
    // Candidate chunks alone are never accessible through the replay service.
    if (!fs.existsSync(path.join(directory, "index.json"))) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      for (const [number, chunk] of s.chunks.entries()) for (const side of sides) {
        try { fs.linkSync(path.join(s.directory, chunk.files[side]), path.join(directory, `${side}-${number}.json.gz`)); }
        catch (error) {
          if (error.code !== "EEXIST") throw error;
          const bytes = fs.readFileSync(path.join(directory, `${side}-${number}.json.gz`));
          if (crypto.createHash("sha256").update(bytes).digest("hex") !== chunk.sha256[side])
            throw Object.assign(new Error(), { code: "LIVE_REPLAY_COLLISION" });
        }
      }
      syncDirectorySync(directory);
      if (s.counter) publish(path.join(directory, "combat-summary.json"), {
        version: 1, operatorOnly: true, source: "live-native-events-v1", matchId: id, cacheKey: key,
        buildId: metadata.sourceHash, stateHash: metadata.stateHash, complete: !s.prefix && s.completePrefix, verified: false,
        startTime: s.prefix?.duration ?? metadata.startTime,
        completedGame: metadata.completed, winner: metadata.winner, time: metadata.duration, turn: metadata.turn,
        nativeChunks: s.nativeChunks, native: s.counter.snapshot(), hitDefinition, chronology: s.boundaries });
      publish(path.join(directory, "index.json"), index);
    }
    s.committed = Object.fromEntries(["chunks", "events", "derivedEvents", "effects", "decisions"].map(name => [name, s[name].length]));
    Object.assign(s.committed, { count: s.count, bytes: s.bytes });
    s.acceptedKey = key;
    s.acceptedMetadata = metadata;
    publish(path.join(s.directory, "status.json"), { session, status: s.completePrefix ? "ready" : "gap",
      cacheKey: key, acceptedTurn: metadata.turn, acceptedTime: metadata.duration, completed: metadata.completed,
      frames: s.count, publicationMs: index.capture.publicationMs, completePrefix: s.completePrefix });
    if (metadata.completed) sessions.delete(session);
  }
}
async function receive(message) {
  try { await handle(message); parentPort.postMessage({ sequence: message.sequence, id: message.id, status: "saved" }); }
  catch (error) {
    const s = sessions.get(message.session);
    if (s) {
      s.failed = true; s.frames = [];
      try { publish(path.join(s.directory, "status.json"), { session: s.session, status: "gap",
        cacheKey: s.acceptedKey || s.prefix?.cacheKey, reason: error.code || "LIVE_REPLAY_WRITE" }); } catch {}
      sessions.delete(message.session);
    }
    parentPort.postMessage({ sequence: message.sequence, id: message.id, status: "error",
      code: ["ENOSPC", "EACCES", "LIVE_REPLAY_CAPACITY", "LIVE_REPLAY_IDENTITY"].includes(error.code) ? error.code : "LIVE_REPLAY_WRITE" });
  }
}
let tail = Promise.resolve();
parentPort.on("message", message => {
  tail = tail.then(() => receive(message));
});
