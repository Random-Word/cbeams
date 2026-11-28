"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { atomicJSON, privateDirectory, lock } = require("./durable-store.cjs");
const { hashJSON, hashJSONAsync } = require("./json-hash.cjs");
const { writeSnapshot, readSnapshot } = require("./snapshot-codec.cjs");
const FORMAT = "cbeams-accepted-runtime-cache", VERSION = 1;
const generationName = value => typeof value === "string" && /^generation-[a-f0-9-]{36}$/.test(value);
const fail = (code, message, cause) => Object.assign(new Error(message, cause ? { cause } : undefined), { code });
const validHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const component = value => value && count(value.bytes) && value.bytes > 0 && validHash(value.sha256);
function configuration(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => key !== "acceptedBoundaryInterval") ||
      !Number.isSafeInteger(value.acceptedBoundaryInterval) || value.acceptedBoundaryInterval <= 0)
    throw new TypeError("runtimeCache requires an explicit positive acceptedBoundaryInterval.");
  return Object.freeze({ acceptedBoundaryInterval: value.acceptedBoundaryInterval });
}
async function currentManifest(root) {
  try {
    const filename = path.join(root, "current.json"), info = await fs.lstat(filename);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) throw fail("RUNTIME_CACHE_CORRUPT", "Invalid runtime cache manifest file.");
    const value = JSON.parse(await fs.readFile(filename, "utf8"));
    if (value?.format !== FORMAT || value.version !== VERSION || !generationName(value.generation) ||
        !/^[a-f0-9-]{36}$/.test(value.matchId || "") || !validHash(value.buildId) || !validHash(value.stateHash) ||
        value.runtimeVersion !== 1 || !validHash(value.lineageHash) || !validHash(value.initialPendingHash) ||
        !(value.baseStateHash === null || validHash(value.baseStateHash)) ||
        !count(value.historyLength) || !validHash(value.historyHash) || !count(value.captainLength) || !validHash(value.captainHash) ||
        !count(value.turn) || !Number.isFinite(value.time) || !count(value.acceptedBoundaryIndex) || value.acceptedBoundaryIndex < 1 ||
        !["planning", "complete"].includes(value.phase) || !["strategic", "tactical"].includes(value.mode) ||
        !(value.originTime === null || Number.isFinite(value.originTime)) ||
        !(value.journalLength === null || count(value.journalLength)) || !count(value.topologyRevision) ||
        !component(value.world) || !(value.physical === null || component(value.physical)) ||
        (value.physical === null ? value.frameHash !== null || value.runtimeHash !== null :
          !validHash(value.frameHash) || !validHash(value.runtimeHash)))
      throw fail("RUNTIME_CACHE_CORRUPT", "Unsupported runtime cache manifest.");
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    if (error.code) throw error;
    throw fail("RUNTIME_CACHE_CORRUPT", "Unreadable runtime cache manifest.", error);
  }
}
function createRuntimeCache({ logDir, config, onEvent, write = writeSnapshot }) {
  const settings = configuration(config), slots = new Map(), latest = new Map();
  let closed = false;
  if (onEvent !== undefined && typeof onEvent !== "function") throw new TypeError("onRuntimeCache must be a function.");
  function report(event) {
    try {
      const diagnostic = { category: "runtime-cache", ...event };
      if (event.matchId) latest.set(event.matchId, diagnostic);
      if (!onEvent) { console.error("Runtime cache:", diagnostic); return; }
      const result = onEvent(diagnostic);
      result?.catch?.(() => {});
    } catch {}
  }
  function rootFor(id) {
    if (!/^[a-f0-9-]{36}$/.test(id || "")) throw fail("RUNTIME_CACHE_IDENTITY", "Invalid runtime cache match identity.");
    return path.join(logDir, "runtime-cache", id);
  }
  async function lease(root) {
    await privateDirectory(path.dirname(root));
    await privateDirectory(root);
    return lock(path.join(root, "lease"));
  }
  async function cleanup(root, current, keep) {
    for (const name of await fs.readdir(root)) if (generationName(name) && name !== current?.generation && name !== keep)
      await fs.rm(path.join(root, name), { recursive: true, force: true });
  }
  async function stage({ saved, world, game, signal, force = false, onReadComplete }) {
    if (!settings) return null;
    const boundary = world.turn - (saved.initialState?.turn ?? 0);
    if (!Number.isSafeInteger(boundary) || boundary <= 0 || !force && boundary % settings.acceptedBoundaryInterval !== 0) return null;
    const identity = { turn: world.turn, time: world.time, phase: world.phase, mode: world.mode,
      originTime: world.engagement?.originTime ?? null, journalLength: world.engagement?.journal.length ?? null,
      topologyRevision: world.engagement?.runnerTopologyRevision ?? 0 };
    const started = performance.now(), root = rootFor(saved.id);
    let release, generation, finished = false, stageMetrics = null, reported = false;
    async function abort() {
      if (finished) return;
      finished = true;
      if (!reported && stageMetrics) {
        reported = true;
        report({ status: "aborted", matchId: saved.id, turn: identity.turn, ...stageMetrics, elapsedMs: performance.now() - started });
      }
      try { if (generation) await fs.rm(path.join(root, generation), { recursive: true, force: true }); }
      catch (error) { report({ status: "cleanup_failed", matchId: saved.id, code: error.code || "RUNTIME_CACHE_IO" }); }
      finally {
        try { await release?.(); }
        catch (error) { report({ status: "lease_release_failed", matchId: saved.id, code: error.code || "RUNTIME_CACHE_IO" }); }
      }
    }
    try {
      release = await lease(root);
      signal?.throwIfAborted();
      const current = await currentManifest(root);
      await cleanup(root, current);
      if ((await fs.readdir(root)).filter(generationName).length >= 2)
        throw fail("RUNTIME_CACHE_CAPACITY", "Runtime cache staging deferred to preserve the two-generation bound.");
      if (game.runtimeCacheVersion !== 1 || typeof game.exportRuntime !== "function" || typeof game.restoreRuntime !== "function")
        throw fail("RUNTIME_CACHE_UNSUPPORTED", "Pinned engine has no native runtime cache contract.");
      generation = "generation-" + crypto.randomUUID();
      const dir = path.join(root, generation); await privateDirectory(dir);
      const exportStarted = performance.now();
      const physical = world.mode === "tactical" ?
        await (game.exportRuntimeIdle || game.exportRuntime)(world, { signal }) : null;
      const exportMs = performance.now() - exportStarted, validationStarted = performance.now();
      if (physical && (physical.runner?.state?.version !== 1 || !Array.isArray(physical.runner.state.nodes) ||
          physical.runner.state.nodes.length > 4000000))
        throw fail("RUNTIME_CACHE_UNSUPPORTED", "Export exceeds the existing native checkpoint graph contract; cache staging was deferred.");
      const runtimeHash = physical ? await hashJSONAsync(physical, { signal }) : null;
      const frameHash = world.mode === "tactical" ? await hashJSONAsync(world.tacticalFrame, { signal }) : null;
      if (physical && (physical.time !== world.time || physical.journalLength !== world.engagement.journal.length ||
          physical.frameHash !== frameHash))
        throw fail("RUNTIME_CACHE_DIVERGENCE", "Live physical export differs from the accepted candidate.");
      const baseCheckpoint = world.engagement?.runnerCheckpoint;
      const reuseBase = !!baseCheckpoint && baseCheckpoint === saved.initialState?.engagement?.runnerCheckpoint;
      const cachedWorld = reuseBase ? { ...world, engagement: { ...world.engagement, runnerCheckpoint: null } } : world;
      const validationMs = performance.now() - validationStarted;
      const worldComponent = await write(path.join(dir, "world.tokens"), cachedWorld, { signal, onReadComplete });
      const physicalComponent = physical ? await write(path.join(dir, "physical.tokens"), physical, { signal }) : null;
      signal?.throwIfAborted();
      const manifest = { format: FORMAT, version: VERSION, generation, runtimeVersion: 1,
        matchId: saved.id, buildId: saved.buildId, stateHash: saved.stateHash,
        lineageHash: hashJSON(saved.continuation || null), initialPendingHash: hashJSON(saved.initialPending || null),
        baseStateHash: reuseBase ? saved.continuation?.stateHash : null,
        historyLength: saved.history.length, historyHash: hashJSON(saved.history),
        captainLength: saved.captainDecisions?.length ?? 0, captainHash: hashJSON(saved.captainDecisions || []),
        ...identity,
        acceptedBoundaryIndex: boundary, frameHash, runtimeHash,
        world: worldComponent, physical: physicalComponent };
      const stagedAt = performance.now(), stageMs = stagedAt - started;
      stageMetrics = { acceptedBoundaryIndex: boundary, bytesWritten: worldComponent.bytes + (physicalComponent?.bytes ?? 0),
        worldBytes: worldComponent.bytes, physicalBytes: physicalComponent?.bytes ?? 0, exportMs, validationMs,
        writeMs: worldComponent.elapsedMs + (physicalComponent?.elapsedMs ?? 0), stageMs };
      let publishable = true;
      return {
        manifest,
        async publish() {
          if (finished || !publishable) return;
          publishable = false;
          const publishStarted = performance.now();
          try {
            await atomicJSON(path.join(root, "current.json"), manifest, { compact: true });
            // Once referenced, this generation must survive even if cleanup fails.
            generation = null;
            await cleanup(root, manifest);
            reported = true;
            report({ status: "published", matchId: saved.id, turn: identity.turn, stateHash: saved.stateHash, ...stageMetrics,
              commitResidenceMs: publishStarted - stagedAt,
              publishMs: performance.now() - publishStarted, elapsedMs: performance.now() - started });
          } catch (error) {
            // A rename may have committed before a later filesystem error. Keep
            // the candidate unless we can prove it is not the referenced head.
            try {
              if ((await currentManifest(root))?.generation === generation) generation = null;
            } catch { generation = null; }
            reported = true;
            report({ status: "publication_failed", matchId: saved.id, turn: identity.turn, ...stageMetrics, code: error.code || "RUNTIME_CACHE_IO",
              committed: true, elapsedMs: performance.now() - started });
          } finally { await abort(); }
        },
        abort,
      };
    } catch (error) {
      onReadComplete?.();
      reported = true;
      let bytesWritten = 0;
      if (generation) for (const name of ["world.tokens", "physical.tokens"]) {
        try { bytesWritten += (await fs.stat(path.join(root, generation, name))).size; } catch {}
      }
      await abort();
      report({ status: signal?.aborted ? "skipped" : "deferred", matchId: saved.id, turn: saved.turn,
        code: signal?.aborted ? "RUNTIME_CACHE_MUTATION_REQUESTED" : error.code || "RUNTIME_CACHE_IO",
        bytesWritten, elapsedMs: performance.now() - started });
      return null;
    }
  }
  async function load({ saved, game }) {
    if (!settings) return null;
    const started = performance.now(), root = rootFor(saved.id);
    let release, decoded = false;
    try {
      release = await lease(root);
      const manifest = await currentManifest(root);
      if (!manifest) throw fail("RUNTIME_CACHE_ABSENT", "No optional runtime cache is published.");
      const records = saved.captainDecisions || [];
      if (manifest.matchId !== saved.id || manifest.buildId !== saved.buildId || manifest.stateHash !== saved.stateHash ||
          manifest.turn !== saved.turn || manifest.phase !== saved.phase || manifest.mode !== saved.mode ||
          manifest.runtimeVersion !== game.runtimeCacheVersion || typeof game.restoreRuntime !== "function" ||
          manifest.lineageHash !== hashJSON(saved.continuation || null) ||
          manifest.initialPendingHash !== hashJSON(saved.initialPending || null) ||
          !Number.isSafeInteger(manifest.historyLength) || manifest.historyLength < 0 || manifest.historyLength > saved.history.length ||
          hashJSON(saved.history.slice(0, manifest.historyLength)) !== manifest.historyHash ||
          !Number.isSafeInteger(manifest.captainLength) || manifest.captainLength < 0 || manifest.captainLength > records.length ||
          hashJSON(records.slice(0, manifest.captainLength)) !== manifest.captainHash ||
          manifest.baseStateHash !== null && manifest.baseStateHash !== saved.continuation?.stateHash)
        throw fail("RUNTIME_CACHE_IDENTITY", "Optional runtime cache does not identify the current authoritative accepted boundary.");
      const pending = { a: null, b: null };
      for (const action of saved.history.slice(manifest.historyLength)) {
        if (action.phase !== "orders" || action.turn !== manifest.turn || !["a", "b"].includes(action.side) ||
            pending[action.side] || !action.command)
          throw fail("RUNTIME_CACHE_IDENTITY", "Runtime cache has a non-pending authoritative history suffix.");
        pending[action.side] = action.command;
      }
      if (records.slice(manifest.captainLength).some(record => record.turn !== manifest.turn) ||
          records.length > manifest.captainLength && !saved.resolutionPending)
        throw fail("RUNTIME_CACHE_IDENTITY", "Runtime cache has a non-pending authoritative officer suffix.");
      if (!!saved.resolutionPending !== !!(pending.a && pending.b))
        throw fail("RUNTIME_CACHE_IDENTITY", "Runtime cache pending inputs differ from the authoritative head.");
      // These checks are authoritative continuation checks, not cache fallback.
      if (saved.schemaVersion === 5 && (hashJSON(saved.initialState) !== saved.continuation?.stateHash ||
          hashJSON(saved.initialPending) !== saved.continuation?.pendingHash))
        throw fail("CONTINUATION_CHECKPOINT_MISMATCH", "Continuation checkpoint hash mismatch.");
      const dir = path.join(root, manifest.generation), readStarted = performance.now();
      const world = await readSnapshot(path.join(dir, "world.tokens"), manifest.world);
      const physical = manifest.physical ? await readSnapshot(path.join(dir, "physical.tokens"), manifest.physical) : null;
      const readMs = performance.now() - readStarted, validationStarted = performance.now();
      decoded = true;
      if (manifest.baseStateHash !== null) {
        if (!world.engagement || world.engagement.runnerCheckpoint !== null || !saved.initialState?.engagement?.runnerCheckpoint)
          throw fail("RUNTIME_CACHE_DIVERGENCE", "Decoded runtime cache does not preserve its canonical immutable checkpoint.");
        world.engagement.runnerCheckpoint = saved.initialState.engagement.runnerCheckpoint;
      }
      if (hashJSON(world) !== saved.stateHash || world.turn !== manifest.turn || world.time !== manifest.time ||
          world.phase !== manifest.phase || world.mode !== manifest.mode ||
          (world.engagement?.originTime ?? null) !== manifest.originTime ||
          (world.engagement?.journal.length ?? null) !== manifest.journalLength ||
          (world.engagement?.runnerTopologyRevision ?? 0) !== manifest.topologyRevision ||
          !!physical !== (world.mode === "tactical") ||
          saved.resolutionPending && world.decisionCadence !== "fixed-planning" &&
            saved.resolutionPolicy !== "background-v1" && !saved.officerWorkBudgetRequirement)
        throw fail("RUNTIME_CACHE_DIVERGENCE", "Verified decoded runtime cache differs from the canonical accepted boundary.");
      const validationMs = performance.now() - validationStarted, restoreStarted = performance.now();
      if (physical) {
        if (hashJSON(physical) !== manifest.runtimeHash || physical.frameHash !== manifest.frameHash ||
            hashJSON(world.tacticalFrame) !== manifest.frameHash)
          throw fail("RUNTIME_CACHE_DIVERGENCE", "Verified decoded physical checkpoint identity differs.");
        await game.restoreRuntime(world, physical);
        if (hashJSON(await game.exportRuntime(world)) !== manifest.runtimeHash || hashJSON(world) !== saved.stateHash)
          throw fail("RUNTIME_CACHE_DIVERGENCE", "Restored runtime checkpoint does not roundtrip exactly.");
      }
      report({ status: "restored", matchId: saved.id, turn: world.turn, bytesRead: manifest.world.bytes + (manifest.physical?.bytes ?? 0),
        admissionMs: readStarted - started, readMs, validationMs, restoreMs: performance.now() - restoreStarted,
        elapsedMs: performance.now() - started });
      return { world, pending };
    } catch (error) {
      if (decoded || error.code === "CONTINUATION_CHECKPOINT_MISMATCH") {
        report({ status: "divergence", matchId: saved.id, code: error.code || "RUNTIME_CACHE_DIVERGENCE",
          elapsedMs: performance.now() - started });
        if (error.code === "CONTINUATION_CHECKPOINT_MISMATCH") throw error;
        throw fail("RUNTIME_CACHE_DIVERGENCE", "Verified decoded runtime cache failed its accepted-boundary checks.", error);
      }
      report({ status: "miss", matchId: saved.id, code: error.code || "RUNTIME_CACHE_IO", elapsedMs: performance.now() - started });
      return null;
    } finally {
      try { await release?.(); }
      catch (error) { report({ status: "lease_release_failed", matchId: saved.id, code: error.code || "RUNTIME_CACHE_IO" }); }
    }
  }
  function schedule({ saved, world, game, force = false }) {
    const boundary = world.turn - (saved.initialState?.turn ?? 0);
    if (!settings || closed || saved.resolutionPending || world.phase === "deployment" || boundary <= 0 ||
        !force && boundary % settings.acceptedBoundaryInterval !== 0) return;
    if (world.turn !== saved.turn || world.phase !== saved.phase || world.mode !== saved.mode) {
      report({ status: "deferred", matchId: saved.id, turn: saved.turn, code: "RUNTIME_CACHE_BOUNDARY", bytesWritten: 0 });
      return;
    }
    if (world.mode === "tactical" && typeof game.exportRuntimeIdle !== "function") {
      report({ status: "deferred", matchId: saved.id, turn: world.turn,
        code: "RUNTIME_CACHE_IDLE_EXPORT_UNSUPPORTED", bytesWritten: 0 });
      return;
    }
    if (slots.has(saved.id)) {
      report({ status: "skipped", matchId: saved.id, turn: world.turn, code: "RUNTIME_CACHE_PREVIOUS_CAPTURE_BUSY", bytesWritten: 0 });
      return;
    }
    // Keep accepted metadata, not a mutable host entry or a second world copy.
    const accepted = { ...saved, history: saved.history.slice(), captainDecisions: saved.captainDecisions?.slice() };
    const slot = { controller: new AbortController(), readers: Promise.resolve() };
    slots.set(saved.id, slot);
    slot.task = new Promise(resolve => setImmediate(resolve)).then(async () => {
      let releaseReaders;
      try {
        slot.controller.signal.throwIfAborted();
        slot.readers = new Promise(resolve => { releaseReaders = resolve; });
        const staged = await stage({ saved: accepted, world, game, force, signal: slot.controller.signal,
          onReadComplete() {
            slot.detached = !slot.controller.signal.aborted;
            releaseReaders?.(); releaseReaders = null;
          } });
        releaseReaders?.(); releaseReaders = null;
        await staged?.publish();
      } finally { releaseReaders?.(); }
    }).catch(error => report({ status: slot.controller.signal.aborted ? "skipped" : "deferred",
      matchId: saved.id, turn: accepted.turn, bytesWritten: 0,
      code: slot.controller.signal.aborted ? "RUNTIME_CACHE_MUTATION_REQUESTED" : error.code || "RUNTIME_CACHE_IO" }))
      .finally(() => { if (slots.get(saved.id) === slot) slots.delete(saved.id); });
  }
  async function interrupt(id) {
    const slot = slots.get(id);
    if (!slot || slot.detached) return;
    slot.controller.abort();
    // Only the cooperative live reader fences mutation, never encoding/fsync.
    await slot.readers;
  }
  return {
    stage, load, schedule, interrupt,
    status(id) { return { policy: settings, active: slots.has(id), latest: latest.get(id) || null }; },
    async idle(id) { await slots.get(id)?.task; },
    async close(accepted = []) {
      for (const entry of accepted) {
        await slots.get(entry.saved.id)?.task;
        const published = latest.get(entry.saved.id);
        if (published?.status !== "published" || published.stateHash !== entry.saved.stateHash)
          schedule({ ...entry, force: true });
        await slots.get(entry.saved.id)?.task;
      }
      closed = true;
      await Promise.all([...slots.values()].map(slot => slot.task));
    },
  };
}
module.exports = { FORMAT, VERSION, configuration, createRuntimeCache };
