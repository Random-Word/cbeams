"use strict";
const { devFlags } = require("./dev-flags.cjs");
const path = require("node:path"), crypto = require("node:crypto");
const { atomicJSON, privateDirectory, readJSON, lock } = require("./durable-store.cjs");
const { cloneJSON } = require("./json-snapshot.js");
const { hashJSON } = require("./json-hash.cjs");
const { createWorkBudget, recoverInterruptedBudget, resources } = require("./officer-work-budget.cjs");
const error = (code, message) => Object.assign(new Error(message), { code });
const identityError = () => error("CAPTAIN_WORK_IDENTITY", "Officer checkpoint identity differs from the authoritative match, source, profile, per-decision policy or accepted execution. Operator reconciliation is required.");
function configuration(value) {
  if (!devFlags.experiment) return null;
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "perDecision,profile")
    throw error("CAPTAIN_CONFIGURATION", "Officer work budgets require an explicit profile and perDecision counts; no limits are supplied by default.");
  const config = cloneJSON(value);
  if (!config.perDecision || Object.keys(config.perDecision).sort().join(",") !== resources.slice().sort().join(",") ||
      resources.some(key => !Number.isSafeInteger(config.perDecision[key]) || config.perDecision[key] < 0))
    throw error("CAPTAIN_CONFIGURATION", "Per-decision officer work requires explicit finite nonnegative choiceRequests, conversations and toolCalls.");
  config.profileHash = createWorkBudget({ profile: config.profile,
    window: { id: "configuration-validation", startTime: 0, endTime: 600 }, record: async () => {} }).snapshot().profileHash;
  config.configurationHash = hashJSON({ profileHash: config.profileHash,
    perDecision: Object.fromEntries(resources.map(key => [key, config.perDecision[key]])) });
  return config;
}
function createOfficerWorkStore({ logDir, config: supplied, onEvent, recoverInterrupted, writeJSON = atomicJSON, now } = {}) {
  if (!devFlags.experiment) return { configured: false, assertEngine() {}, async open() { return null; } };
  const config = configuration(supplied);
  for (const callback of [onEvent, recoverInterrupted])
    if (callback !== undefined && typeof callback !== "function") throw new TypeError("Officer operator callbacks must be functions.");
  function report(event) {
    try {
      const pending = onEvent?.({ category: "officer-work", operatorOnly: true, ...cloneJSON(event) });
      pending?.catch?.(() => {});
    } catch {}
  }
  function assertEngine(game, requirement) {
    if (!config) {
      if (requirement) throw error("CAPTAIN_CONFIGURATION", "Restore the configured officer work policy before executing this budget-bound match.");
      return;
    }
    if (game?.executionWindowVersion !== 1 || game.Captains?.workBudgetVersion !== 1)
      throw error("CAPTAIN_CONFIGURATION", "This pinned engine lacks authoritative execution-window officer budgeting. A compatible source build is required; archived source is not patched.");
    if (requirement && (requirement.profileHash !== config.profileHash || requirement.configurationHash !== config.configurationHash))
      throw identityError();
  }
  async function open({ saved, world, game, installRequirement }) {
    assertEngine(game, saved.officerWorkBudgetRequirement);
    if (!config) return null;
    if (typeof installRequirement !== "function") throw new TypeError("Officer execution requires durable requirement installation.");
    const binding = { matchId: saved.id, buildId: saved.buildId, profileHash: config.profileHash, configurationHash: config.configurationHash,
      turn: saved.turn, time: world.time, stateHash: saved.stateHash };
    if (!/^[a-f0-9-]{36}$/.test(binding.matchId) || !/^[a-f0-9]{64}$/.test(binding.buildId) ||
        !/^[a-f0-9]{64}$/.test(binding.stateHash) || !Number.isSafeInteger(binding.turn) || !Number.isFinite(binding.time))
      throw identityError();
    const executionId = hashJSON(binding), root = path.join(logDir, "officer-work", saved.id);
    let release;
    try { await privateDirectory(root); release = await lock(path.join(root, "lease")); }
    catch (cause) {
      const code = cause.code === "STORE_LOCKED" ? "CAPTAIN_WORK_OWNERSHIP" : "CAPTAIN_WORK_STORAGE";
      report({ status: "blocked", matchId: saved.id, executionId, code, storageCode: cause.code });
      throw error(code, "Required officer storage is unavailable or owned elsewhere. Operator reconciliation is required; charges are never reset.");
    }
    const filename = path.join(root, "checkpoint.json");
    const owner = { pid: process.pid, id: crypto.randomUUID() }, budgets = new Map(), waiters = new Set();
    let data, failure, tail = Promise.resolve(), pendingWrites = 0, activeOperations = 0, closed = false;
    const wake = () => { for (const resolve of waiters) resolve(); waiters.clear(); };
    async function persist(update) {
      pendingWrites++;
      const operation = tail.then(async () => {
        if (failure) throw failure;
        const next = cloneJSON(update(data));
        next.owner = owner; next.sequence = (data?.sequence || 0) + 1;
        try { await writeJSON(filename, next, { compact: true }); }
        catch {
          failure = error("CAPTAIN_WORK_STORAGE", "Required officer charges could not be persisted. Retain the checkpoint and reconcile storage; charges are never reset.");
          report({ status: "storage-failed", matchId: saved.id, executionId });
          throw failure;
        }
        data = next; wake(); return data;
      });
      tail = operation.catch(() => {});
      try { return await operation; }
      catch (cause) { failure ||= cause; throw cause; }
      finally { pendingWrites--; wake(); }
    }
    function markerMatches(a, b) { return !!a && !!b && hashJSON(a) === hashJSON(b); }
    function targetMatches(target) {
      return target?.turn === binding.turn && target.time === binding.time && target.stateHash === binding.stateHash;
    }
    const diagnostic = value => report({ status: "diagnostic", matchId: saved.id, executionId, diagnostic: value });
    async function drain() {
      while (activeOperations || pendingWrites || [...budgets.values()].some(entry => entry.raw.status().active)) {
        if (failure && !activeOperations && !pendingWrites) throw failure;
        await new Promise(resolve => waiters.add(resolve));
      }
      await tail; if (failure) throw failure;
    }
    try {
      try { data = await readJSON(filename, true); }
      catch { throw error("CAPTAIN_WORK_STORAGE", "The required officer checkpoint is corrupt or inaccessible. It cannot be treated as an optional cache miss."); }
      const requirement = saved.officerWorkBudgetRequirement;
      if (!data && requirement)
        throw error("CAPTAIN_WORK_STORAGE", "The authoritative match requires a missing officer checkpoint. Restore or reconcile it; never initialize fresh charges.");
      if (data) {
        if (data.version !== 1 || data.requirement?.matchId !== binding.matchId ||
            data.requirement.buildId !== binding.buildId || data.requirement.profileHash !== binding.profileHash ||
            data.requirement.configurationHash !== binding.configurationHash ||
            !Array.isArray(data.windows) || data.windows.length > 6 || !Number.isSafeInteger(data.sequence) ||
            data.windows.some(entry => !entry || !entry.window || !entry.snapshot ||
              !Number.isSafeInteger(entry.snapshot.sequence) || entry.snapshot.sequence < 0 ||
              entry.snapshot.window?.id !== entry.window.id ||
              entry.snapshot.profileHash !== config.profileHash))
          throw identityError();
        if (requirement && !markerMatches(data.requirement, requirement) &&
            !markerMatches(data.predecessor, requirement)) throw identityError();
        if (!requirement && (data.windows.some(entry => entry.snapshot.sequence !== 0) || data.preparedAcceptance))
          throw identityError();
        if (data.requirement.executionId !== executionId) {
          if (!requirement || !targetMatches(data.preparedAcceptance) ||
              data.requirement.turn + 1 !== binding.turn || data.windows.some(entry => entry.snapshot.active))
            throw identityError();
          const previous = data.windows[data.preparedAcceptance.windowIndex]?.snapshot;
          if (!previous) throw identityError();
          const old = data.requirement;
          await persist(() => ({ version: 1, requirement: { version: 1, ...binding, executionId, nonce: crypto.randomUUID() },
            predecessor: old, fairness: previous, windows: [], currentIndex: null,
            latestEvent: { type: "accepted-execution", executionId } }));
        } else if (!markerMatches(data.requirement, { ...data.requirement, ...binding, executionId }))
          throw identityError();
      } else {
        await persist(() => ({ version: 1, requirement: { version: 1, ...binding, executionId, nonce: crypto.randomUUID() },
          fairness: null, windows: [], currentIndex: null, latestEvent: { type: "execution-created", executionId } }));
      }
      const previousOwner = data.owner;
      for (let index = 0; index < data.windows.length; index++) if (data.windows[index].snapshot.active) {
        const entry = data.windows[index];
        const attestation = await recoverInterrupted?.({ matchId: saved.id, buildId: saved.buildId,
          executionId, owner: cloneJSON(previousOwner), window: cloneJSON(entry.window), snapshot: cloneJSON(entry.snapshot) });
        if (attestation?.previousOwnerStopped !== true)
          throw error("CAPTAIN_WORK_RECOVERY", "Interrupted officer admissions remain active. Explicit stopped-provider ownership attestation is required before recovery.");
        await recoverInterruptedBudget({ profile: config.profile, window: entry.window, previous: entry.snapshot,
          previousOwnerStopped: true, record: (event, snapshot) => persist(current => {
            const next = cloneJSON(current); next.windows[index].snapshot = snapshot; next.latestEvent = event; return next;
          }) });
      }
      await installRequirement(Object.freeze({ ...data.requirement }));
      return {
        drain,
        async onExecutionWindow(window) {
          if (closed || failure) throw failure || error("CAPTAIN_WORK_STORAGE", "Officer execution ownership has ended.");
          if (window.turn !== binding.turn || !Number.isSafeInteger(window.index) || window.index < 0 || window.index >= 6 ||
              !Number.isFinite(window.startTime) || !Number.isFinite(window.endTime) ||
              window.endTime <= window.startTime || window.endTime - window.startTime > 600 + 1e-8 ||
              window.index === 0 && window.startTime !== binding.time)
            throw identityError();
          await drain();
          const index = window.index, interval = { id: "officer-window-" + hashJSON([executionId, index, window.startTime, window.endTime]),
            startTime: window.startTime, endTime: window.endTime };
          const existing = data.windows[index];
          if (existing && hashJSON(existing.window) !== hashJSON(interval) ||
              !existing && (index !== data.windows.length || index > 0 &&
                data.windows[index - 1].window.endTime !== interval.startTime))
            throw identityError();
          let entry = budgets.get(index);
          if (!entry) {
            const record = (event, snapshot) => persist(current => {
              if (current.windows[index]?.window.id !== event.windowId ||
                  snapshot.window.id !== event.windowId) throw identityError();
              const next = cloneJSON(current); next.windows[index].snapshot = snapshot; next.latestEvent = event; return next;
            });
            const raw = createWorkBudget({ profile: config.profile, window: interval,
              ...(existing ? { previous: existing.snapshot } : {
                previousWindow: index ? data.windows[index - 1].snapshot : data.fairness }),
              record, ...(now === undefined ? {} : { now }), onDiagnostic: diagnostic });
            const wrapped = { ...raw, async admitBatch(...args) {
              const batch = await raw.admitBatch(...args);
              return { ...batch, run: (fn, options) => batch.run(typeof fn !== "function" ? fn : async (...values) => {
                activeOperations++;
                try { return await fn(...values); } finally { activeOperations--; wake(); }
              }, options) };
            } };
            entry = { raw, wrapped }; budgets.set(index, entry);
            if (!existing) await persist(current => ({ ...current,
              windows: [...current.windows, { window: interval, snapshot: raw.snapshot() }] }));
          }
          await persist(current => ({ ...current, currentIndex: index, latestEvent: { type: "window-entry", windowId: interval.id } }));
        },
        async workBudgetFor({ turn, time }) {
          const index = data.currentIndex, entry = budgets.get(index), interval = data.windows[index]?.window;
          if (closed || failure) throw failure || error("CAPTAIN_WORK_STORAGE", "Officer execution ownership has ended.");
          if (turn !== binding.turn || !entry || time < interval.startTime - 1e-8 || time > interval.endTime + 1e-8)
            throw identityError();
          return { budget: entry.wrapped, perDecision: config.perDecision };
        },
        async prepareAcceptance(target) {
          await drain();
          if (target.turn !== binding.turn + 1 || target.time <= binding.time || !/^[a-f0-9]{64}$/.test(target.stateHash) ||
              data.currentIndex === null) throw identityError();
          await persist(current => ({ ...current, preparedAcceptance: { ...target, windowIndex: current.currentIndex },
            latestEvent: { type: "acceptance-prepared", executionId } }));
        },
        async close() {
          if (closed) return;
          try { await drain(); } finally { closed = true; await release(); }
        },
      };
    } catch (cause) {
      await release(); report({ status: "blocked", matchId: saved.id, executionId, code: cause.code });
      throw cause;
    }
  }
  return { configured: !!config, assertEngine, open };
}
module.exports = { configuration, createOfficerWorkStore };
