"use strict";
const path = require("node:path"), crypto = require("node:crypto");
const { Worker } = require("node:worker_threads");
const { createFrameSampler, scores, pick } = require("./replay-frames.cjs");
const { ordinaryKey } = require("./replay-cache.cjs");
const hooks = require("./replay-live-hooks.cjs");
const { boundarySummary } = require("./replay-combat.cjs");

function createLiveReplay({ logDir, config, onEvent } = {}) {
  if (config !== undefined && config !== false && config !== true &&
      (!config || typeof config !== "object" || Array.isArray(config))) throw new TypeError("Invalid live replay configuration.");
  const enabled = !!config, maxPendingFrames = config?.maxPendingFrames ?? 1024, maxPendingItems = config?.maxPendingItems ?? 8192;
  for (const value of [maxPendingFrames, maxPendingItems])
    if (!Number.isSafeInteger(value) || value < 1 || value > 100000) throw new TypeError("Invalid live replay queue bound.");
  const captures = new Map(), states = new Map(), queue = [], waiters = [];
  let worker, pending, sequence = 0, scheduled = false, closing = false, failed = false, frames = 0, items = 0;
  const notify = (id, value) => {
    states.set(id, value);
    if (states.size > 128) states.delete(states.keys().next().value);
    try { onEvent?.({ matchId: id, ...value }); } catch {}
  };
  function settled() {
    if (queue.length || pending || scheduled) return;
    worker?.unref();
    for (const resolve of waiters.splice(0)) resolve();
  }
  function pump() {
    scheduled = false;
    if (pending || failed || !queue.length) return settled();
    pending = queue.shift();
    worker.ref();
    try { worker.postMessage(pending); }
    catch { failure("LIVE_REPLAY_TRANSPORT"); }
  }
  function schedule() {
    if (!scheduled && !pending) { scheduled = true; setImmediate(pump); }
  }
  function failure(code) {
    failed = true; queue.length = 0; pending = null; frames = items = 0;
    for (const [id, capture] of captures) {
      capture.failed = true; capture.release?.(); notify(id, { status: "gap", code });
    }
    scheduled = false; settled();
  }
  function startWorker() {
    if (worker) return;
    worker = new Worker(path.join(__dirname, "replay-live-worker.cjs"), { workerData: { logDir },
      resourceLimits: { maxOldGenerationSizeMb: 256 } });
    worker.on("message", result => {
      if (!pending || result.sequence !== pending.sequence) return;
      frames -= pending.frameCount || 0; items -= pending.itemCount || 0;
      const completed = pending; pending = null;
      const capture = captures.get(result.id);
      const current = capture?.session === completed.session;
      if (result.status === "error") {
        if (current) {
          capture.failed = true; capture.release?.();
          notify(result.id, { status: "gap", code: result.code });
        }
      } else if (completed.action === "commit" && current && !capture.failed &&
          capture.expectedKey === completed.key)
        notify(result.id, { status: "ready", cacheKey: completed.key });
      if (completed.action === "commit" && current && completed.metadata.completed) captures.delete(result.id);
      schedule(); settled();
    });
    worker.on("error", () => failure("LIVE_REPLAY_WORKER"));
    worker.on("exit", code => { if (!closing || code !== 0 && (pending || queue.length)) failure("LIVE_REPLAY_WORKER"); });
    worker.unref();
  }
  function send(capture, action, values = {}, control = false) {
    if (failed || closing || capture.failed && !control) return false;
    const frameCount = values.items?.filter(item => item.type === "frame").length || 0;
    const itemCount = values.items?.length || 1;
    if (!control && (frames + frameCount > maxPendingFrames || items + itemCount > maxPendingItems)) {
      capture.failed = true;
      capture.release?.();
      notify(capture.id, { status: "gap", code: "LIVE_REPLAY_BACKPRESSURE" });
      send(capture, "gap", { reason: "LIVE_REPLAY_BACKPRESSURE" }, true);
      return false;
    }
    frames += frameCount; items += itemCount;
    const tail = queue.at(-1);
    if (action === "batch" && tail?.action === "batch" && tail.session === capture.session && tail.itemCount < 32) {
      tail.items.push(...values.items); tail.frameCount += frameCount; tail.itemCount += itemCount;
    } else queue.push({ id: capture.id, session: capture.session, action, ...values,
      sequence: ++sequence, frameCount, itemCount });
    schedule();
    return true;
  }
  function attach(entry, completePrefix = true) {
    if (!enabled || failed || closing || !entry.game.__replayRead) return;
    const previous = captures.get(entry.saved.id);
    if (previous && !previous.aborted) return;
    const combatSummary = config?.combatSummary === true;
    const id = entry.saved.id, capture = { id, session: crypto.randomUUID(), failed: false, game: entry.game };
    captures.set(id, capture);
    try { startWorker(); }
    catch { capture.failed = true; notify(id, { status: "gap", code: "LIVE_REPLAY_WORKER" }); return; }
    send(capture, "start", { completePrefix, combatSummary, resumeAt: entry.world.time,
      resumeRevision: entry.saved.boundary?.latest.revision ?? null, sourceHash: entry.saved.buildId });
    const add = (type, value) => send(capture, "batch", { items: [{ type, value }] });
    const sampler = createFrameSampler({ game: entry.game, facingCapture: hooks.facings,
      onFrame: value => {
        if (combatSummary) capture.own = Object.fromEntries(["a", "b"].map(side => [side, {
          contacts: value[side].contacts.length, hulls: value[side].ships.filter(s => s.alive).length,
          capture: value[side].ships.filter(s => s.extraction).map(s => ({ id: s.id, extraction: s.extraction })) }]));
        add("frame", value);
      }, onEvent: (value, derived) => add(derived ? "derivedEvents" : "events", value),
      onEffect: value => add("effects", value) });
    capture.release = () => sampler.release();
    function safe(fn) {
      return (...args) => {
        if (capture.failed) return;
        try { return fn(...args); }
        catch {
          capture.failed = true; notify(id, { status: "gap", code: "LIVE_REPLAY_SAMPLE" });
          capture.release();
          send(capture, "gap", { reason: "LIVE_REPLAY_SAMPLE" }, true);
        }
      };
    }
    const observer = Object.fromEntries(["sample", "event", "combat"].map(name => [name, safe(sampler[name])]));
    if (combatSummary) observer.combat = safe((chunk, origin) => {
      sampler.combat(chunk, origin);
      add("combat", { origin, events: (chunk.events || []).filter(e => ["fire", "damage"].includes(e.type))
        .map(e => pick(e, ["type", "actorId", "bodyId", "pulseId", "time", "energy"])) });
    });
    capture.observer = observer;
    hooks.observers.set(entry.world, observer);
    const game = entry.game;
    entry.game = { ...game };
    for (const method of ["deploy", "concede", "applyCommands"]) entry.game[method] = (world, ...args) => {
      const result = game[method](world, ...args);
      if (method === "applyCommands") sampler.clearFacing();
      observer.sample(world, true);
      return result;
    };
    if (game.applyCommandsAsync) entry.game.applyCommandsAsync = async (world, ...args) => {
      const result = await game.applyCommandsAsync(world, ...args);
      sampler.clearFacing();
      observer.sample(world, true);
      return result;
    };
    entry.game.advance = async (world, ...args) => {
      const start = world.time, startTurn = world.turn;
      let advanced = false;
      add("decisions", world.time);
      sampler.beginAdvance(world);
      try { const result = await game.advance(world, ...args); advanced = true; return result; }
      finally {
        sampler.clear(); observer.sample(world, true);
        if (combatSummary && advanced && !capture.failed)
          safe(() => add("boundaries", boundarySummary(world, start, startTurn, capture.own)))();
      }
    };
    if (!completePrefix) sampler.prime(entry.world);
    observer.sample(entry.world, true);
    if (!capture.failed) notify(id, { status: "capturing" });
  }
  function accept(entry, headHash) {
    const capture = captures.get(entry.saved.id);
    if (!capture) return;
    capture.completed = entry.world.phase === "complete";
    if (capture.failed) { if (capture.completed) captures.delete(capture.id); return; }
    if (entry.saved.resolutionPending) return;
    try {
      const w = entry.world, saved = entry.saved;
      const outcome = w.phase === "complete" ? entry.game.observe({ ...w, history: {},
        intel: { a: { ...w.intel.a }, b: { ...w.intel.b } } }, "a").outcome : null;
      const key = ordinaryKey(headHash, saved.buildId, saved.stateHash), acceptedAt = Date.now();
      capture.expectedKey = key;
      const queued = send(capture, "commit", { key, acceptedAt,
        metadata: { sourceHash: saved.buildId, stateHash: saved.stateHash, turn: w.turn,
          boundaryRevision: saved.boundary?.latest.revision ?? null,
          ...(w.signalPropagation ? { signalPropagation: w.signalPropagation } : {}),
          ...(w.signalStrategy ? { signalStrategy: w.signalStrategy } : {}),
          decisionCadence: w.decisionCadence ?? "standard", startTime: saved.continuation?.time ?? 0,
          continuation: saved.continuation || null, completed: w.phase === "complete",
          outcome: outcome ? pick(outcome, ["reason", "winner", "time", "score", "materielDestroyed", "materialScore", "ranking", "concededBy"]) : null,
          duration: w.time, finalScore: scores(w), winner: w.phase === "complete" ? w.winner : null,
          gateways: entry.game.Space ? entry.game.Space.SCALES.flatMap((_, layer) => entry.game.Space.gateways(layer, w)) : [],
          layers: entry.game.Space?.SCALES || [1] } });
      if (queued) notify(capture.id, { status: "saving", cacheKey: key, savingAt: acceptedAt });
    } catch {
      capture.failed = true; notify(capture.id, { status: "gap", code: "LIVE_REPLAY_METADATA" });
      capture.release();
      send(capture, "gap", { reason: "LIVE_REPLAY_METADATA" }, true);
    }
  }
  function abort(entry) {
    const capture = captures.get(entry.saved.id);
    if (!capture) return;
    // The restored boundary gets a fresh sampler; only its accepted prefix is imported.
    hooks.observers.delete(entry.world);
    send(capture, "abort", { turn: entry.world.turn, time: entry.world.time }, true);
    capture.failed = true;
    capture.release();
    entry.game = capture.game;
    capture.aborted = true;
    notify(capture.id, { status: "rolled-back", code: "ROLLED_BACK" });
  }
  const idle = () => !queue.length && !pending && !scheduled ? Promise.resolve() :
    new Promise(resolve => waiters.push(resolve));
  return { enabled, load: directory => enabled ? hooks.load(directory) : hooks.loadScheduling(directory),
    attach, accept, abort, idle,
    status: id => states.get(id) || { status: enabled ? "unavailable" : "disabled" },
    isActive: id => captures.has(id) && !captures.get(id).completed && !closing,
    async close() {
      let timeout;
      await Promise.race([idle(), new Promise(resolve => {
        timeout = setTimeout(() => { failure("LIVE_REPLAY_CLOSE_TIMEOUT"); resolve(); }, 10000);
        timeout.unref();
      })]);
      clearTimeout(timeout); closing = true;
      for (const capture of captures.values()) { capture.failed = true; capture.release?.(); }
      await worker?.terminate();
    } };
}
module.exports = { createLiveReplay };
