"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { privateDirectory, lock, syncDirectory } = require("./durable-store.cjs");
const { writeSnapshot, readSnapshot } = require("./snapshot-codec.cjs");
const { hashJSON } = require("./json-hash.cjs");
const { digest } = require("./build-digest.cjs");
const FORMAT = "cbeams-planning-checkpoint", VERSION = 1;
const validId = value => /^[a-f0-9-]{36}$/.test(value || "");
const validHash = value => /^[a-f0-9]{64}$/.test(value || "");
const fail = (code, message) => Object.assign(new Error(message), { code });
function configuration(value) {
  if (value === undefined || value === false) return null;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !["interval", "keep"].includes(key)) ||
      !Number.isSafeInteger(value.interval) || value.interval < 1 ||
      value.keep !== "all" && (!Number.isSafeInteger(value.keep) || value.keep < 1))
    throw new TypeError('planningCheckpoints requires {interval:positiveInteger, keep:"all"|positiveInteger}.');
  return Object.freeze({ interval: value.interval, keep: value.keep });
}
function rootFor(logDir, matchId) {
  if (!validId(matchId)) throw fail("CHECKPOINT_IDENTITY", "Invalid checkpoint match ID.");
  return path.join(logDir, "checkpoints", matchId);
}
function entryName(turn) {
  if (!Number.isSafeInteger(turn) || turn < 0) throw fail("CHECKPOINT_IDENTITY", "Invalid checkpoint turn.");
  return "turn-" + String(turn).padStart(16, "0") + ".json";
}
async function durableJSON(filename, value) {
  const temp = filename + "." + crypto.randomUUID() + ".partial";
  let handle;
  try {
    handle = await fs.open(temp, "wx", 0o600);
    await handle.writeFile(JSON.stringify(value) + "\n"); await handle.sync(); await handle.close(); handle = null;
    await fs.rename(temp, filename); await syncDirectory(path.dirname(filename));
  } finally { await handle?.close(); await fs.rm(temp, { force: true }); }
}
async function readEntry(root, turn) {
  const filename = path.join(root, entryName(turn)), info = await fs.lstat(filename);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 65536)
    throw fail("CHECKPOINT_CORRUPT", "Invalid checkpoint manifest file.");
  const entry = JSON.parse(await fs.readFile(filename, "utf8"));
  if (entry.format !== FORMAT || entry.version !== VERSION || entry.turn !== turn ||
      !validId(entry.matchId) || !validHash(entry.buildId) || !validHash(entry.stateHash) ||
      !Number.isFinite(entry.time) || !["published", "skipped", "failed", "retired"].includes(entry.status))
    throw fail("CHECKPOINT_CORRUPT", "Invalid checkpoint manifest.");
  if (["published", "retired"].includes(entry.status)) {
    if (!/^checkpoint-[a-f0-9-]{36}$/.test(entry.generation || "") || !entry.world ||
        !["strategic", "tactical"].includes(entry.mode) || entry.phase !== "planning" ||
        (entry.mode === "tactical") !== !!entry.physical)
      throw fail("CHECKPOINT_CORRUPT", "Invalid published checkpoint identity.");
    for (const kind of ["world", "physical"]) {
      const component = entry[kind];
      if (component && (component.filename !== entry.generation + "." + kind + ".tokens.gz" ||
          component.compression !== "gzip" || !Number.isSafeInteger(component.bytes) || component.bytes < 1 ||
          !Number.isSafeInteger(component.compressedBytes) || component.compressedBytes < 1 ||
          !validHash(component.sha256) || !validHash(component.compressedSha256)))
        throw fail("CHECKPOINT_CORRUPT", "Invalid checkpoint component identity.");
    }
  }
  return entry;
}
async function listCheckpoints({ logDir, matchId }) {
  const root = rootFor(logDir, matchId);
  let names;
  try { names = await fs.readdir(root); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
  const entries = [];
  for (const name of names.sort()) if (/^turn-[0-9]{16}\.json$/.test(name))
    entries.push(await readEntry(root, Number(name.slice(5, -5))));
  return entries;
}
function createPlanningCheckpoints({ logDir, config, onEvent, write = writeSnapshot }) {
  const settings = configuration(config), slots = new Map(), latest = new Map(), diagnostics = new Set();
  if (onEvent !== undefined && typeof onEvent !== "function") throw new TypeError("onPlanningCheckpoint must be a function.");
  let closed = false;
  function report(entry) {
    latest.set(entry.matchId, entry);
    try {
      const event = { category: "planning-checkpoint", ...entry };
      if (onEvent) onEvent(event)?.catch?.(() => {});
      else if (["failed", "skipped"].includes(entry.status)) console.error("Planning checkpoint:", event);
    } catch {}
  }
  async function capture(slot, world, game) {
    const { controller, base, root } = slot, signal = controller.signal, started = performance.now();
    let release, releaseReaders, published = false, publicationAttempted = false, publicationUnknown = false, preserveManifest = false;
    const generation = "checkpoint-" + crypto.randomUUID(), files = [];
    const manifest = { ...base, generation, idleQueueMs: started - slot.scheduledAt };
    try {
      await privateDirectory(path.dirname(root)); await privateDirectory(root);
      release = await lock(path.join(root, "lease"));
      try {
        const existing = await readEntry(root, base.turn);
        preserveManifest = true;
        if (existing.matchId !== base.matchId || existing.stateHash !== base.stateHash || existing.buildId !== base.buildId)
          throw fail("CHECKPOINT_IDENTITY", "Existing checkpoint differs from this accepted boundary.");
        if (existing.status === "published" || existing.status === "retired") return;
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      signal.throwIfAborted();
      // The host fences mutations until this reader finishes or acknowledges cancellation.
      slot.readers = new Promise(resolve => { releaseReaders = resolve; });
      const exportStarted = performance.now();
      if (world.mode === "tactical" && (game.runtimeCacheVersion !== 1 || typeof game.exportRuntimeIdle !== "function"))
        throw fail("CHECKPOINT_IDLE_EXPORT_UNSUPPORTED", "Pinned engine has no cooperative idle export.");
      const physical = world.mode === "tactical" ? await game.exportRuntimeIdle(world, { signal }) : null;
      manifest.exportMs = performance.now() - exportStarted;
      if (physical && (physical.version !== 1 || physical.runner?.state?.version !== 1 ||
          !Array.isArray(physical.runner.state.nodes) || physical.runner.state.nodes.length > 4000000))
        throw fail("CHECKPOINT_NATIVE_UNSUPPORTED", "Export exceeds the existing native checkpoint graph contract.");
      for (const [kind, value] of [["world", world], ["physical", physical]]) {
        if (value === null) { manifest[kind] = null; continue; }
        signal.throwIfAborted();
        const name = generation + "." + kind + ".tokens.gz", partial = path.join(root, name + ".partial");
        files.push(name + ".partial", name);
        const component = await write(partial, value, { gzip: true, signal,
          ...(kind === "world" ? { onReadComplete() {
            slot.safeDetached = !signal.aborted;
            releaseReaders?.(); releaseReaders = null;
          } } : {}) });
        signal.throwIfAborted();
        await fs.rename(partial, path.join(root, name));
        manifest[kind] = { filename: name, ...component };
      }
      releaseReaders?.(); releaseReaders = null;
      signal.throwIfAborted();
      await syncDirectory(root);
      Object.assign(manifest, { status: "published", captureMs: performance.now() - started,
        rawBytes: manifest.world.bytes + (manifest.physical?.bytes || 0),
        compressedBytes: manifest.world.compressedBytes + (manifest.physical?.compressedBytes || 0),
        resolutionWaitMs: slot.resolutionWaitMs || 0 });
      publicationAttempted = true;
      await durableJSON(path.join(root, entryName(base.turn)), manifest);
      published = true; report(manifest);
      await durableJSON(path.join(root, "status.json"), manifest);
      if (settings.keep !== "all") {
        const retained = (await listCheckpoints({ logDir, matchId: base.matchId })).filter(entry => entry.status === "published");
        for (const old of retained.slice(0, Math.max(0, retained.length - settings.keep))) {
          await durableJSON(path.join(root, entryName(old.turn)), { ...old, status: "retired" });
          for (const component of [old.world, old.physical]) if (component)
            await fs.rm(path.join(root, component.filename), { force: true });
        }
        await syncDirectory(root);
      }
    } catch (error) {
      releaseReaders?.(); releaseReaders = null;
      await new Promise(resolve => setImmediate(resolve));
      // A post-rename fsync failure is not permission to delete a referenced checkpoint.
      if (publicationAttempted) {
        try { published ||= (await readEntry(root, base.turn)).generation === generation; }
        catch (probe) { if (probe.code !== "ENOENT") { published = true; publicationUnknown = true; } }
      }
      const event = { ...base, status: signal.aborted ? "skipped" : "failed",
        code: signal.aborted ? "CHECKPOINT_MUTATION_REQUESTED" : error.code || "CHECKPOINT_IO",
        reason: signal.aborted ? slot.reason : "Operator checkpoint capture/publication failed.",
        captureMs: performance.now() - started, resolutionWaitMs: slot.resolutionWaitMs || 0,
        ...(published ? { checkpointPublished: publicationUnknown ? "unknown" : true } : {}) };
      report(event);
      try {
        if (!published && !preserveManifest) await durableJSON(path.join(root, entryName(base.turn)), event);
        await durableJSON(path.join(root, "status.json"), event);
      } catch { report({ ...event, diagnosticPublication: "failed" }); }
    } finally {
      releaseReaders?.();
      if (!published) for (const name of files) {
        try { await fs.rm(path.join(root, name), { force: true }); } catch {}
      }
      try { await release?.(); } catch { report({ ...base, status: "failed", code: "CHECKPOINT_LEASE_RELEASE" }); }
    }
  }
  function schedule({ saved, world, game }) {
    if (!settings || closed || world.phase !== "planning" || world.decisionCadence !== "fixed-planning" ||
        saved.resolutionPending || world.turn <= (saved.initialState?.turn ?? 0) ||
        (world.turn - (saved.initialState?.turn ?? 0)) % settings.interval !== 0) return;
    if (slots.get(saved.id)?.base.turn === world.turn) return;
    const started = performance.now(), root = rootFor(logDir, saved.id);
    const slot = { controller: new AbortController(), root, scheduledAt: started,
      readers: Promise.resolve(), base: { format: FORMAT, version: VERSION,
        matchId: saved.id, buildId: saved.buildId, stateHash: saved.stateHash,
        turn: world.turn, time: world.time, mode: world.mode, phase: world.phase, policy: settings } };
    if (slots.has(saved.id)) {
      const event = { ...slot.base, status: "skipped", code: "CHECKPOINT_PREVIOUS_CAPTURE_BUSY",
        reason: "Previous checkpoint publication/cleanup is still in progress." };
      const task = (async () => {
        report(event);
        await privateDirectory(root);
        await durableJSON(path.join(root, entryName(event.turn)), event);
      })().catch(() => report({ ...event, diagnosticPublication: "failed" })).finally(() => diagnostics.delete(task));
      diagnostics.add(task);
      return;
    }
    slots.set(saved.id, slot);
    slot.base.boundaryAddedMs = performance.now() - started;
    slot.task = new Promise(resolve => setImmediate(resolve)).then(() => capture(slot, world, game))
      .catch(error => report({ ...slot.base, status: "failed", code: error.code || "CHECKPOINT_IO" }))
      .finally(() => { if (slots.get(saved.id) === slot) slots.delete(saved.id); });
  }
  async function interrupt(matchId, reason = "A player mutation needs the paused runner.") {
    const slot = slots.get(matchId);
    if (!slot || slot.safeDetached) return 0;
    const started = performance.now();
    slot.reason = reason; slot.controller.abort();
    await slot.readers;
    slot.resolutionWaitMs = performance.now() - started;
    return slot.resolutionWaitMs;
  }
  return {
    schedule, interrupt,
    status(matchId) { return { policy: settings, active: slots.has(matchId), latest: latest.get(matchId) || null }; },
    async idle(matchId) { await slots.get(matchId)?.task; },
    async close() {
      closed = true;
      await Promise.all([...slots.keys()].map(id => interrupt(id, "Host shutdown interrupted idle capture.")));
      await Promise.all([...slots.values()].map(slot => slot.task));
      await Promise.all(diagnostics);
    },
  };
}
async function restoreCheckpoint({ logDir, matchId, turn, expectedBuildId, expectedStateHash, onPhase, forReplay = false }) {
  async function measure(name, fn) {
    const started = performance.now();
    try { return await fn(); } finally { onPhase?.(name, performance.now() - started); }
  }
  if (!validHash(expectedBuildId) || !validHash(expectedStateHash))
    throw fail("CHECKPOINT_IDENTITY", "Restore requires explicit expected build and canonical state hashes.");
  const root = rootFor(logDir, matchId), entry = await readEntry(root, turn);
  if (entry.status !== "published" || entry.matchId !== matchId || entry.buildId !== expectedBuildId ||
      entry.stateHash !== expectedStateHash || entry.mode === "tactical" && !entry.physical)
    throw fail("CHECKPOINT_IDENTITY", "Checkpoint is unavailable or differs from trusted restore pins.");
  const build = path.join(logDir, "builds", entry.buildId);
  const source = JSON.parse(await fs.readFile(path.join(build, "manifest.json"), "utf8"));
  if (source.id !== entry.buildId || !Array.isArray(source.files) ||
      !source.files.every(name => /^[a-z0-9-]+\.(js|css|html)$/.test(name)))
    throw fail("CHECKPOINT_SOURCE", "Invalid pinned source manifest.");
  const files = Object.fromEntries(await Promise.all(source.files.map(async name =>
    [name, await fs.readFile(path.join(build, name), "utf8")])));
  if (digest(files, source.files) !== entry.buildId)
    throw fail("CHECKPOINT_SOURCE", "Checkpoint source pin verification failed.");
  for (const component of [entry.world, entry.physical]) if (component &&
      (component.compression !== "gzip" || !/^checkpoint-[a-f0-9-]{36}\.(world|physical)\.tokens\.gz$/.test(component.filename || "")))
    throw fail("CHECKPOINT_CORRUPT", "Invalid checkpoint component identity.");
  const game = require(path.join(build, "system-model.js"));
  const world = await measure("worldDecodeMs", () => readSnapshot(path.join(root, entry.world.filename), entry.world));
  if ((!forReplay && await measure("worldHashMs", () => hashJSON(world)) !== expectedStateHash) ||
      world.turn !== turn || world.time !== entry.time ||
      world.phase !== "planning" || world.mode !== entry.mode || world.decisionCadence !== "fixed-planning")
    throw fail("CHECKPOINT_DIVERGENCE", "Decoded checkpoint differs from the accepted canonical world.");
  if (entry.physical) {
    const physical = await measure("physicalDecodeMs", () => readSnapshot(path.join(root, entry.physical.filename), entry.physical));
    if (game.runtimeCacheVersion !== 1 || typeof game.restoreRuntime !== "function")
      throw fail("CHECKPOINT_SOURCE", "Pinned engine has no native restore contract.");
    await measure("runtimeRestoreMs", () => game.restoreRuntime(world, physical));
    if (!forReplay && !await measure("runtimeRoundtripMs", async () =>
      hashJSON(await game.exportRuntime(world)) === hashJSON(physical) && hashJSON(world) === expectedStateHash))
      throw fail("CHECKPOINT_DIVERGENCE", "Restored paused runtime does not roundtrip exactly.");
  }
  return { world, game, pending: { a: null, b: null }, manifest: entry };
}
module.exports = { FORMAT, VERSION, configuration, createPlanningCheckpoints, listCheckpoints, restoreCheckpoint };
if (require.main === module) {
  (async () => {
    const [action, ...args] = process.argv.slice(2);
    if (action === "--help") {
      console.log("Trusted local operator only; no HTTP endpoint or player mutation.\nnode planning-checkpoints.cjs list --log-dir DIR --match UUID\nnode planning-checkpoints.cjs restore --log-dir DIR --match UUID --turn N --build SHA256 --state SHA256\nRestore verifies and constructs a paused runner; CLI prints metadata and exits. Use restoreCheckpoint() for re-runs.");
      return;
    }
    const values = {};
    for (let i = 0; i < args.length; i += 2) {
      if (!["--log-dir", "--match", "--turn", "--build", "--state"].includes(args[i]) || !args[i + 1])
        throw fail("CHECKPOINT_ARGUMENTS", "Invalid checkpoint CLI arguments; use --help.");
      values[args[i]] = args[i + 1];
    }
    if (!values["--log-dir"]) throw fail("CHECKPOINT_ARGUMENTS", "--log-dir is required.");
    const options = { logDir: path.resolve(values["--log-dir"]), matchId: values["--match"] };
    if (action === "list") console.log(JSON.stringify(await listCheckpoints(options)));
    else if (action === "restore") {
      const result = await restoreCheckpoint({ ...options, turn: Number(values["--turn"]),
        expectedBuildId: values["--build"], expectedStateHash: values["--state"] });
      console.log(JSON.stringify({ status: "verified-paused", turn: result.world.turn, time: result.world.time,
        stateHash: result.manifest.stateHash, buildId: result.manifest.buildId }));
    } else throw fail("CHECKPOINT_ARGUMENTS", "Use list, restore or --help.");
  })().catch(error => { console.error(JSON.stringify({ code: error.code || "CHECKPOINT_IO" })); process.exitCode = 1; });
}
