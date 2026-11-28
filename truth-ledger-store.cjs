"use strict";
const { devFlags } = require("./dev-flags.cjs");
const path = require("node:path"), { Worker } = require("node:worker_threads");
const VERSION = 1, FORMAT = "cbeams-truth-ledger", MAX_MATCHES = 128;
const validId = id => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id || "");
function configuration(value, logDir) {
  if (!devFlags.metrics) return null;
  if (value === undefined || value === false) return null;
  const c = value === true ? {} : value;
  if (!c || typeof c !== "object" || Array.isArray(c) ||
      Object.keys(c).some(k => !["dir", "sampleSeconds", "maxQueuedRecords", "segmentBytes"].includes(k)) ||
      c.dir !== undefined && typeof c.dir !== "string" ||
      !Number.isFinite(c.sampleSeconds ?? 10) || (c.sampleSeconds ?? 10) <= 0 ||
      !Number.isSafeInteger(c.maxQueuedRecords ?? 8192) || (c.maxQueuedRecords ?? 8192) < 1 ||
      !Number.isSafeInteger(c.segmentBytes ?? 4194304) || (c.segmentBytes ?? 4194304) < 1024 || (c.segmentBytes ?? 4194304) > 16777216)
    throw new TypeError("truthLedger requires {dir?, sampleSeconds:positiveNumber?, maxQueuedRecords:positiveInteger?, segmentBytes:integer1024..16777216?} or false.");
  return { dir: path.resolve(c.dir || path.join(logDir, "truth")), sampleSeconds: c.sampleSeconds ?? 10,
    maxQueuedRecords: c.maxQueuedRecords ?? 8192, segmentBytes: c.segmentBytes ?? 4194304 };
}
// Detach only small diagnostic values. Never retain a live body, contact or world.
function copy(value, budget = { left: 4096 }, depth = 0) {
  if (--budget.left < 0 || depth > 12) throw Object.assign(new Error("Truth record exceeds diagnostic bounds."), { code: "TRUTH_RECORD_CAPACITY" });
  budget.bytes = (budget.bytes || 0) + 16;
  if (value == null || typeof value === "boolean") return value ?? null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    if (value.length > 4096) throw Object.assign(new Error("Truth string exceeds diagnostic bounds."), { code: "TRUTH_RECORD_CAPACITY" });
    budget.bytes += value.length * 3;
    return value;
  }
  if (Array.isArray(value)) return value.map(v => copy(v, budget, depth + 1));
  if (typeof value !== "object") return null;
  const result = Object.create(null);
  for (const key of Object.keys(value)) if (value[key] !== undefined) {
    budget.bytes += key.length * 3 + 8;
    result[key] = copy(value[key], budget, depth + 1);
  }
  return result;
}
function moduleStates(ships, cargo = []) {
  if (!devFlags.metrics) return [];
  return ships.flatMap(ship => (ship.inventory || ship.modules || []).map(m => ({
    moduleId: m.id, type: m.type, hullId: ship.id, side: ship.side ?? (ship.team === "friendly" ? "a" : "b"),
    layer: ship.layer ?? 0, x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy,
    hp: m.hp, maxHp: m.maxHp ?? null, alive: ship.alive !== false && m.hp > 0,
    mission: copy(m.mission || null), cargo: cargo.filter(r => r.kind === "carried" && r.moduleId === m.id).map(r => ({
      moduleId: r.moduleId, kind: r.kind })),
    shield: m.type === "shield" ? { facing: m.mission?.heading ?? ship.systems?.shield?.heading ?? ship.shield?.heading ?? null,
      facingBasis: "configured-mission-heading; dynamic target pointing unavailable in SYSTEM samples",
      charge: m.shieldCharge ?? null, lastHit: m.lastHit ?? null } : null,
    drive: m.type === "drive" ? { heat: m.heat ?? null, overdriveExposure: m.overdriveExposure ?? null,
      burnedOutAt: m.burnedOutAt ?? null } : null,
  })));
}
function createTruthLedger({ logDir, config, onError, profile = false } = {}) {
  if (!devFlags.metrics) return null;
  if (typeof profile !== "boolean") throw new TypeError("Truth profile must be boolean.");
  const settings = configuration(config, logDir), slots = new Map(), waiters = [];
  const flushes = new Map();
  let capacityReported = false;
  let worker, scheduled = false, timer, queuedRecords = 0, queuedBytes = 0, inFlight = 0, inFlightBytes = 0;
  let closing = false, workerFailed = null, flushSequence = 0, closePromise;
  const totalQueued = () => inFlight + queuedRecords;
  function failed(slot, error) {
    if (slot.status.error) return;
    slot.status = { ...slot.status, state: "failed", error: { code: error.code || "TRUTH_WRITE_FAILED", name: error.name || "Error" },
      abandonedRecords: slot.queue.length };
    queuedRecords -= slot.queue.length; queuedBytes -= slot.queuedBytes;
    slot.queue = [];
    slot.queuedBytes = 0;
    try { if (onError) onError({ matchId: slot.header.matchId, ...slot.status })?.catch?.(() => {}); else console.error("Truth ledger failed (play unchanged):", slot.header.matchId, slot.status.error); } catch {}
    try { if (!workerFailed) { start(); worker?.postMessage({ failure: slot.status, header: slot.header }); } } catch {}
  }
  function settle() {
    if (!scheduled && !totalQueued()) while (waiters.length) waiters.shift()();
  }
  function start() {
    if (worker || workerFailed) return;
    try {
      worker = new Worker(path.join(__dirname, "truth-ledger-worker.cjs"), { workerData: { ...settings, profile } });
      worker.on("message", message => {
        if (workerFailed) return;
        if (message.flushed) {
          for (const [id, status] of Object.entries(message.statuses || {})) {
            const s = slots.get(id); if (s && !s.status.error) s.status = { ...s.status, ...status };
          }
          flushes.get(message.flushed)?.(); flushes.delete(message.flushed); return;
        }
        inFlight -= message.count;
        inFlightBytes = 0;
        const slot = slots.get(message.matchId);
        if (slot) {
          if (message.error) failed(slot, message.error);
          else if (!slot.status.error) slot.status = { ...slot.status, ...message.status };
        }
        dispatch(); settle();
      });
      worker.on("error", fatal);
      worker.on("exit", () => { if (!closing) fatal({ code: "TRUTH_WORKER_EXIT" }); });
    } catch (error) { fatal(error); }
  }
  function fatal(error) {
    workerFailed = error; inFlight = 0; inFlightBytes = 0;
    for (const slot of slots.values()) failed(slot, error);
    scheduled = false; settle();
    for (const resolve of flushes.values()) resolve();
    flushes.clear();
  }
  function dispatch() {
    if (!settings || workerFailed || inFlight) return;
    for (const slot of slots.values()) if (slot.queue.length) {
      start();
      if (workerFailed) return;
      const queued = slot.queue.splice(0, 256), records = queued.map(item => item.record);
      inFlightBytes = queued.reduce((n, item) => n + item.bytes, 0);
      slot.queuedBytes -= inFlightBytes;
      queuedBytes -= inFlightBytes; queuedRecords -= records.length;
      inFlight = records.length;
      try { worker.postMessage({ header: slot.header, records }); }
      catch (error) { fatal(error); }
      return;
    }
    settle();
  }
  function enqueue(slot, record, estimatedBytes) {
    if (closing || slot.status.error) return;
    let bytes = estimatedBytes || 0, nodes = 0;
    const stack = [record];
    while (estimatedBytes === undefined && stack.length) {
      const v = stack.pop();
      if (++nodes > 65536) { failed(slot, { code: "TRUTH_RECORD_CAPACITY" }); return; }
      if (typeof v === "string") bytes += v.length * 3 + 8;
      else if (v && typeof v === "object") for (const k of Object.keys(v)) { bytes += k.length * 3 + 8; stack.push(v[k]); }
      else bytes += 16;
    }
    if (bytes > 1048576 || inFlightBytes + queuedBytes + bytes > 16777216 || totalQueued() >= settings.maxQueuedRecords) {
      failed(slot, { code: "TRUTH_QUEUE_CAPACITY" });
      return;
    }
    slot.queue.push({ record, bytes }); slot.queuedBytes += bytes; slot.status.enqueued++;
    queuedRecords++; queuedBytes += bytes;
    if (!scheduled) {
      scheduled = true;
      timer = setTimeout(() => { scheduled = false; timer = null; dispatch(); settle(); }, 10);
    }
  }
  function open(header) {
    if (!settings || closing) return null;
    if (!validId(header.matchId)) throw new TypeError("Invalid truth ledger match ID.");
    if (slots.has(header.matchId)) return slots.get(header.matchId).sink;
    if (slots.size >= MAX_MATCHES) {
      if (!capacityReported) {
        capacityReported = true;
        const status = { matchId: header.matchId, state: "failed", error: { code: "TRUTH_MATCH_CAPACITY", name: "Error" } };
        try { if (onError) onError(status)?.catch?.(() => {}); else console.error("Truth ledger attachment capacity reached (play unchanged):", status); } catch {}
      }
      return null;
    }
    const slot = { header: { format: FORMAT, schemaVersion: VERSION, source: "engine", ...header,
      sampleSeconds: settings.sampleSeconds, coverage: header.coverage || {
        state: "first existing SYSTEM seam at/after each cadence; actual time, scheduled time and skipped ticks reported; no interpolation",
        combat: "ordinary SYSTEM combat; no adaptive instrumentation",
        targetIdentity: "contacts have no authenticated truth identity; nearest ballistic aim candidate is explicitly diagnostic",
      } }, queue: [], status: { state: "active", enqueued: 0, written: 0, compressedBytes: 0, error: null },
      nextAt: 0, queuedBytes: 0, capture: new Map(), cargo: [], cargoStates: [], destroyed: new Set(), execution: null };
    slots.set(header.matchId, slot);
    function safe(fn) { if (!slot.status.error) try { fn(); } catch (error) { failed(slot, error); } }
    const event = (time, type, details = {}) => safe(() => {
      const budget = { left: 4096, bytes: 0 }, record = copy(details, budget);
      for (const key of ["kind", "type", "time", "execution"]) if (Object.hasOwn(record, key))
        record[`detail${key[0].toUpperCase()}${key.slice(1)}`] = record[key];
      Object.assign(record, { kind: "event", type, time, execution: slot.execution });
      enqueue(slot, record, budget.bytes + 512);
    });
    const sink = {
      event,
      begin(turn, time) { slot.execution = `${turn}:${slot.status.enqueued}`; event(time, "execution-start", { turn }); },
      outcome(time, type, details) { event(time, type, details); slot.execution = null; },
      accept(w) {
        if (slot.execution) sink.outcome(w.time, "execution-accepted", { turn: w.turn, rollout: w.lastAdvance });
        sink.sample(w, "accepted-boundary");
      },
      systemLoss(w, time, type, details) {
        safe(() => {
          const ship = w.ships.find(s => s.id === details.shipId);
          if (!ship) return;
          const ids = type === "surface-impact" ? ship.inventory.map(m => m.id) :
            type === "translation" ? details.lostDrives || [] : [details.moduleId];
          for (const id of ids) if (!slot.destroyed.has(id)) {
            slot.destroyed.add(id);
            event(time, "module-destroyed", { moduleId: id, bodyId: ship.id, targetSide: ship.side, cause: type });
          }
          if (ids.length) sink.sample({ ...w, time, ships: [ship] }, "destruction");
          if (type === "surface-impact") event(time, "kill", { bodyId: ship.id, targetSide: ship.side, cause: type });
        });
      },
      sample(w, reason = "cadence") {
        if (reason === "cadence" && w.time + 1e-8 < slot.nextAt) return;
        safe(() => {
          slot.cargo = (w.relics || (w.relic ? [w.relic] : [])).filter(r => r.kind === "carried")
            .map(r => ({ kind: r.kind, moduleId: r.moduleId }));
          const scheduledAt = slot.nextAt, skippedTicks = Math.max(0, Math.floor((w.time - scheduledAt) / settings.sampleSeconds));
          if (reason !== "destruction" && w.time >= slot.nextAt)
            slot.nextAt = (Math.floor(w.time / settings.sampleSeconds) + 1) * settings.sampleSeconds;
          enqueue(slot, { kind: "state", time: w.time, turn: w.turn, reason, execution: slot.execution,
            ...(reason === "cadence" ? { scheduledAt, skippedTicks } : {}),
            modules: moduleStates(w.ships, w.relics || (w.relic ? [w.relic] : [])),
            score: copy(w.objectives?.score || {}), sites: copy(w.sites || {}), phase: w.phase });
        });
      },
      captures(w, at, actors) {
        safe(() => {
          const relics = w.relics || (w.relic ? [w.relic] : []);
          const cargoStates = relics.map(r => ({ kind: r.kind, moduleId: r.moduleId ?? null,
            carrierId: r.carrierId ?? null, bodyId: r.bodyId ?? null }));
          cargoStates.forEach((value, i) => {
            const previous = slot.cargoStates[i];
            if (previous && Object.keys(value).some(key => previous[key] !== value[key]))
              event(at, "relic-occupancy", { objectiveIndex: i, ...value, previous });
          });
          slot.cargoStates = cargoStates;
          slot.cargo = cargoStates.filter(r => r.kind === "carried");
          const seen = new Set();
          for (const actor of actors) {
            const id = actor.captureModule?.id || actor.id, operation = actor.extraction;
            seen.add(id);
            const next = operation ? { bodyId: operation.bodyId, excavation: operation.excavation, coupling: operation.coupling,
              active: operation.active, complete: operation.complete, contested: operation.blockedByOpposing,
              status: operation.status, reason: operation.reason } : null;
            const previous = slot.capture.get(id);
            if (next && (!previous || Object.keys(next).some(k => next[k] !== previous[k])))
              event(at, "capture-progress", { moduleId: actor.captureModule?.id ?? null, hullId: actor.id, side: actor.side, ...next,
                previous: previous || null });
            else if (!next && previous) event(at, "capture-reset", { moduleId: id, previous });
            if (next) slot.capture.set(id, next); else slot.capture.delete(id);
          }
          for (const [id, previous] of slot.capture) if (!seen.has(id)) {
            event(at, "capture-reset", { moduleId: id, previous }); slot.capture.delete(id);
          }
        });
      },
      combat(time, type, details, bodies) {
        safe(() => {
          details = { ...details, ...Object.fromEntries(["firedAt", "closestAt", "stoppedAt", "hitEpoch", "commitmentReleaseAt", "evidenceEpoch"]
            .filter(key => Number.isFinite(details[key])).map(key => [key, details[key] + (details.timeOrigin || 0)])) };
          const actor = bodies.find(b => b.id === details.actorId), target = bodies.find(b => b.id === details.bodyId);
          event(time, type, { ...details, side: actor ? actor.team === "friendly" ? "a" : "b" : null,
            targetSide: target ? target.team === "friendly" ? "a" : "b" : null });
          if (type === "module-destroyed") slot.destroyed.add(details.moduleId);
          if (type === "drive-burnout" && !slot.destroyed.has(details.moduleId)) {
            slot.destroyed.add(details.moduleId);
            event(time, "module-destroyed", { ...details, targetSide: target?.team === "friendly" ? "a" : "b", cause: "drive-burnout" });
          }
          if (["module-destroyed", "kill"].includes(type) && target)
            enqueue(slot, { kind: "state", time, reason: "destruction", execution: slot.execution,
              modules: moduleStates([{ ...target, ...details.targetPose }], slot.cargo).filter(m => type === "kill" || m.moduleId === details.moduleId) });
        });
      },
    };
    slot.sink = sink;
    return sink;
  }
  return {
    open,
    status(id) { return settings ? copy(slots.get(id)?.status || (slots.size >= MAX_MATCHES ?
      { state: "failed", error: { code: "TRUTH_MATCH_CAPACITY", name: "Error" } } : { state: "not-attached" })) : { state: "disabled" }; },
    async flush() {
      if (timer) { clearTimeout(timer); timer = null; scheduled = false; }
      dispatch();
      if (scheduled || totalQueued()) await new Promise(resolve => waiters.push(resolve));
      if (worker && !workerFailed) await new Promise(resolve => {
        const id = ++flushSequence; flushes.set(id, resolve); worker.postMessage({ flush: id });
      });
    },
    close() {
      return closePromise ||= (async () => {
        await this.flush(); closing = true;
        if (worker) await worker.terminate();
        worker = null;
      })();
    },
  };
}
module.exports = { createTruthLedger, moduleStates, configuration, FORMAT, VERSION, validId };
