"use strict";
const { devFlags } = require("./dev-flags.cjs");
const crypto = require("node:crypto");
const { fail } = require("./captain-transport.cjs");

const resources = Object.freeze(["choiceRequests", "conversations", "toolCalls"]);
const { cloneJSON: copy } = require("./json-snapshot.js");
const hash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const counts = () => Object.fromEntries(resources.map(key => [key, 0]));
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
function configuration(message) { throw fail("CAPTAIN_CONFIGURATION", message); }
function limits(value) {
  return object(value) && Object.keys(value).length === resources.length &&
    resources.every(key => Number.isSafeInteger(value[key]) && value[key] >= 0);
}
function validate(profile, window) {
  if (!object(profile) || Object.keys(profile).sort().join(",") !== "cancellationDrainMs,officerResidenceMs,sides,version" ||
      profile.version !== 1 || !Number.isSafeInteger(profile.officerResidenceMs) ||
      profile.officerResidenceMs <= 0 || profile.officerResidenceMs > 2147483647 ||
      !Number.isSafeInteger(profile.cancellationDrainMs) ||
      profile.cancellationDrainMs < 0 || profile.cancellationDrainMs > 2147483647 ||
      !object(profile.sides) || Object.keys(profile.sides).sort().join(",") !== "a,b")
    configuration("Officer work budgets require an explicit versioned profile, both side quotas, residence allowance and cancellation drain allowance.");
  for (const side of ["a", "b"]) {
    const quota = profile.sides[side];
    if (!object(quota) || Object.keys(quota).sort().join(",") !== "limits,reservedUrgent" ||
        !limits(quota.limits) || !limits(quota.reservedUrgent) ||
        resources.some(key => quota.reservedUrgent[key] > quota.limits[key]))
      configuration("Each officer side quota needs finite counts and protected urgent counts no greater than its limits.");
  }
  if (!object(window) || Object.keys(window).sort().join(",") !== "endTime,id,startTime" ||
      typeof window.id !== "string" || !window.id || Buffer.byteLength(window.id) > 256 ||
      !Number.isFinite(window.startTime) || !Number.isFinite(window.endTime) ||
      window.endTime <= window.startTime || window.endTime - window.startTime > 600 + 1e-8)
    configuration("The host must supply a durable officer execution-window identity and its at-most-600s simulation interval.");
}

// Opt-in only. The host owns window identity and durable storage; record(event,
// snapshot) must resolve only after persistence. Keep this ledger beside, not in
// place of, existing captain result records. snapshot/status, onDiagnostic and
// raw batch rejections are operator-only. Receivers get lease diagnostics or the
// captain runtime's same-scope rejection projection, never operator quota totals.
// Counts are admissions, not
// proof of dispatch or provider-internal usage. Unused batch reservations release
// only after draining. A recovered active batch requires explicit reconciliation.
// Callers must pass an admitted lease as officer context.work, consume reactions
// only after successful admission, persist rejected/failed results through the
// ordinary captain recorder, and apply no result if batch.run rejects.
function createWorkBudget({ profile, window, previous, previousWindow, record, signal, now = () => performance.now(),
  onDiagnostic = () => {} } = {}) {
  if (!devFlags.experiment) return null;
  validate(profile, window);
  if (typeof record !== "function" || typeof now !== "function" || typeof onDiagnostic !== "function")
    configuration("Officer work budgets require durable recording and diagnostic callbacks.");
  profile = copy(profile); window = copy(window);
  if (previousWindow) {
    if (previous || previousWindow.schemaVersion !== 1 || previousWindow.window?.id === window.id ||
        !Number.isFinite(previousWindow.window?.startTime) || previousWindow.window.startTime > window.startTime ||
        !Number.isSafeInteger(previousWindow.grants) || previousWindow.grants < 0 || !object(previousWindow.lastGranted) ||
        Object.values(previousWindow.lastGranted).some(n => !Number.isSafeInteger(n) || n < 1 || n > previousWindow.grants))
      configuration("New-window fairness must come from a distinct earlier durable window, not replace this window's ledger.");
    if (previousWindow.active !== null)
      throw fail("CAPTAIN_WORK_DRAINING", "The previous officer window still owns undrained work; do not start another receiver conversation.");
  }
  const profileHash = hash(profile);
  let state = previous ? copy(previous) : {
    schemaVersion: 1, window, profileHash, sequence: 0, grants: previousWindow?.grants || 0,
    used: { a: counts(), b: counts() }, routineUsed: { a: counts(), b: counts() },
    lastGranted: copy(previousWindow?.lastGranted || {}), officerResidenceMs: 0, active: null,
  };
  if (state.schemaVersion !== 1 || hash(state.window) !== hash(window) || state.profileHash !== profileHash ||
      !Number.isSafeInteger(state.sequence) || state.sequence < 0 || !Number.isSafeInteger(state.grants) || state.grants < 0 ||
      !Number.isFinite(state.officerResidenceMs) || state.officerResidenceMs < 0 ||
      state.unmeasuredResidenceReservationMs !== undefined &&
        (!Number.isFinite(state.unmeasuredResidenceReservationMs) || state.unmeasuredResidenceReservationMs < 0) ||
      !object(state.lastGranted) || Object.values(state.lastGranted).some(n => !Number.isSafeInteger(n) || n < 1 || n > state.grants) ||
      !["a", "b"].every(side => limits(state.used?.[side]) && limits(state.routineUsed?.[side]) &&
        resources.every(key => state.routineUsed[side][key] <= state.used[side][key] &&
          state.used[side][key] <= profile.sides[side].limits[key] &&
          state.routineUsed[side][key] <= profile.sides[side].limits[key] - profile.sides[side].reservedUrgent[key])))
    configuration("Officer ledger identity, profile or counters differ; operator reconciliation is required.");
  if (state.active !== null)
    throw fail("CAPTAIN_WORK_RECOVERY", "An officer batch was active at restart. Reconcile its durable admission/result records before resuming; no provider was invoked.");
  state.lastGranted = Object.assign(Object.create(null), state.lastGranted);
  let tail = Promise.resolve(), storageError;
  function diagnostic(error, detail = {}) {
    const value = { code: error.code, ...detail, recovery: "Retain standing orders; inspect this receiver's budget or wait for an explicitly funded execution window." };
    onDiagnostic(copy(value));
    return value;
  }
  function write(type, detail) {
    const event = { schemaVersion: 1, sequence: ++state.sequence, windowId: window.id, type, ...copy(detail) };
    const snapshot = copy(state);
    const pending = tail.then(() => record(event, snapshot));
    tail = pending.catch(() => {
      storageError = fail("CAPTAIN_WORK_STORAGE", "Could not persist the officer work ledger; no further admissions are permitted.");
    });
    return pending.catch(() => { throw storageError; });
  }
  function available() {
    if (storageError) throw storageError;
    if (state.active) throw fail("CAPTAIN_WORK_DRAINING", "An officer batch still owns this window; concurrent or undrained batches cannot share its budget.");
  }
  function rejection(receiver, dimension, detail = {}) {
    const error = fail("CAPTAIN_WORK_EXHAUSTED", "Officer work admission was rejected; retain standing orders.");
    return { receiverId: receiver.receiverId, side: receiver.side, urgent: receiver.urgent,
      ...diagnostic(error, { receiverId: receiver.receiverId, windowId: window.id, dimension, ...detail }) };
  }
  return Object.freeze({
    window: Object.freeze(copy(window)),
    windowId: window.id,
    snapshot() { return copy(state); },
    status() {
      return { window: copy(window), used: copy(state.used), routineUsed: copy(state.routineUsed),
        officerResidenceMs: state.officerResidenceMs,
        unmeasuredResidenceReservationMs: state.unmeasuredResidenceReservationMs ?? 0,
        remainingOfficerResidenceMs: Math.max(0, profile.officerResidenceMs - state.officerResidenceMs -
          (state.unmeasuredResidenceReservationMs || 0)),
        active: state.active ? { id: state.active.id, status: state.active.status } : null,
        storageError: storageError?.code ?? null,
        providerInternalUsage: { modelRounds: null, inputTokens: null, outputTokens: null } };
    },
    async admitBatch(receivers, { time } = {}) {
      available();
      if (!Number.isFinite(time) || time < window.startTime - 1e-8 || time > window.endTime + 1e-8 ||
          !Array.isArray(receivers))
        configuration("A batch needs the host-selected execution window and one current simulation epoch.");
      const ids = new Set();
      receivers = receivers.map(receiver => {
        if (!object(receiver) || typeof receiver.receiverId !== "string" || !receiver.receiverId ||
            Buffer.byteLength(receiver.receiverId) > 256 || !["a", "b"].includes(receiver.side) ||
            typeof receiver.urgent !== "boolean" || !Number.isFinite(receiver.pendingSince) ||
            receiver.pendingSince > time || !limits(receiver.limits) || ids.has(receiver.receiverId))
          configuration("Officer admission needs distinct receiver identities, side, urgency, pending epoch and explicit finite resource reservations.");
        ids.add(receiver.receiverId);
        return copy(receiver);
      });
      receivers.sort((a, b) => Number(b.urgent) - Number(a.urgent) ||
        (state.lastGranted[a.receiverId] ?? -1) - (state.lastGranted[b.receiverId] ?? -1) ||
        a.pendingSince - b.pendingSince || a.receiverId.localeCompare(b.receiverId));
      const remainingMs = Math.max(0, profile.officerResidenceMs - state.officerResidenceMs -
        (state.unmeasuredResidenceReservationMs || 0));
      const held = { a: counts(), b: counts() }, routineHeld = { a: counts(), b: counts() };
      const admitted = [], rejections = [];
      for (const receiver of receivers) {
        const quota = profile.sides[receiver.side], used = state.used[receiver.side], routine = state.routineUsed[receiver.side];
        if (signal?.aborted) {
          rejections.push({ receiverId: receiver.receiverId, side: receiver.side,
            ...diagnostic(fail("CAPTAIN_WORK_CANCELLED", "Officer admission cancelled."), { receiverId: receiver.receiverId, windowId: window.id }) });
          continue;
        }
        const dimension = resources.find(key => receiver.limits[key] > quota.limits[key] - used[key] - held[receiver.side][key] ||
          !receiver.urgent && receiver.limits[key] >
            quota.limits[key] - quota.reservedUrgent[key] - routine[key] - routineHeld[receiver.side][key]);
        if (remainingMs <= 0 || dimension) {
          rejections.push(rejection(receiver, dimension || "officerResidenceMs", dimension ? {
            requested: receiver.limits[dimension], limit: quota.limits[dimension], used: used[dimension],
            reservedUrgent: quota.reservedUrgent[dimension], batchReserved: held[receiver.side][dimension],
          } : { remainingMs }));
          continue;
        }
        for (const key of resources) {
          held[receiver.side][key] += receiver.limits[key];
          if (!receiver.urgent) routineHeld[receiver.side][key] += receiver.limits[key];
        }
        state.lastGranted[receiver.receiverId] = ++state.grants;
        admitted.push({ ...receiver, used: counts() });
      }
      const id = `${window.id}:${state.sequence + 1}`;
      state.active = { id, status: "admitted", time, reservations: copy(admitted) };
      await write("batch-admission", { batchId: id, time, admitted, rejections });
      const controller = new AbortController(), leases = new Map();
      let started = false, running = false, deadline;
      for (const receiver of admitted) {
        leases.set(receiver.receiverId, Object.freeze({
          get signal() { return controller.signal; },
          get deadline() { return deadline; },
          diagnostics() {
            return { receiverId: receiver.receiverId, windowId: window.id, limits: copy(receiver.limits),
              used: copy(receiver.used), deadline: deadline ?? null, providerInternalUsage: null };
          },
          async reserve(resource) {
            if (!resources.includes(resource)) configuration("Unknown officer work admission dimension.");
            if (!running || controller.signal.aborted)
              throw fail("CAPTAIN_WORK_CANCELLED", "This receiver's officer batch is no longer active; retain standing orders.");
            if (receiver.used[resource] >= receiver.limits[resource])
              throw Object.assign(fail("CAPTAIN_WORK_EXHAUSTED", "This receiver exhausted its admitted work reservation; retain standing orders."),
                { diagnostic: rejection(receiver, resource) });
            receiver.used[resource]++;
            state.used[receiver.side][resource]++;
            if (!receiver.urgent) state.routineUsed[receiver.side][resource]++;
            state.active.reservations = copy(admitted);
            await write("work-admission", { batchId: id, receiverId: receiver.receiverId, side: receiver.side,
              resource, count: receiver.used[resource] });
            if (controller.signal.aborted)
              throw fail("CAPTAIN_WORK_CANCELLED", "Officer work was admitted but cancelled before dispatch; its conservative charge is retained.");
          },
        }));
      }
      return Object.freeze({
        leases, rejections: copy(rejections),
        async run(fn, { signal: runSignal } = {}) {
          if (started || typeof fn !== "function") configuration("An admitted officer batch can run exactly once.");
          started = true;
          const parentSignal = signal && runSignal ? AbortSignal.any([signal, runSignal]) : signal || runSignal;
          if (!admitted.length) {
            state.active = null;
            await write("batch-stop", { batchId: id, elapsedMs: 0, cancelled: !!parentSignal?.aborted,
              reason: parentSignal?.aborted ? "parent" : null, draining: false, overrunMs: 0 });
            return;
          }
          running = true;
          const start = now();
          deadline = start + remainingMs;
          let timer, abortListener, notifyAbort;
          const aborted = new Promise(resolve => { notifyAbort = resolve; });
          const cancel = reason => {
            if (!controller.signal.aborted) controller.abort(reason);
            notifyAbort({ aborted: true });
          };
          abortListener = () => cancel("parent");
          parentSignal?.addEventListener("abort", abortListener, { once: true });
          timer = setTimeout(() => cancel("deadline"), remainingMs);
          if (parentSignal?.aborted) cancel("parent");
          const operation = Promise.resolve().then(() => {
            if (controller.signal.aborted) return { cancelledBeforeDispatch: true };
            return fn(leases, { signal: controller.signal, deadline });
          });
          const settled = operation.then(value => ({ value }), error => ({ error }));
          let outcome = await Promise.race([settled, aborted]);
          if (!controller.signal.aborted && now() >= deadline) cancel("deadline");
          if (controller.signal.aborted) {
            let drainTimer;
            try {
              outcome = await Promise.race([settled,
                new Promise(resolve => { drainTimer = setTimeout(() => resolve({ draining: true }), profile.cancellationDrainMs); })]);
            } finally { clearTimeout(drainTimer); }
          }
          clearTimeout(timer); parentSignal?.removeEventListener("abort", abortListener);
          running = false;
          let chargedUntil = now();
          state.officerResidenceMs += Math.max(0, chargedUntil - start);
          const cancelled = controller.signal.aborted;
          const reason = controller.signal.reason;
          controller.abort("finished");
          const overrunMs = Math.max(0, chargedUntil - deadline);
          if (outcome.draining) state.active.status = "draining";
          else state.active = null;
          await write("batch-stop", { batchId: id, elapsedMs: Math.max(0, chargedUntil - start),
            cancelled, reason: cancelled ? reason : null, draining: !!outcome.draining, overrunMs });
          if (outcome.draining) {
            settled.then(async () => {
              const finished = now(), lateResidenceMs = Math.max(0, finished - chargedUntil);
              state.officerResidenceMs += lateResidenceMs;
              state.active = null;
              await write("batch-drained", { batchId: id, lateResidenceMs,
                overrunMs: Math.max(0, finished - deadline) });
              diagnostic(fail("CAPTAIN_WORK_LATE_DRAIN", "Cancelled officer work finished after the drain allowance."),
                { windowId: window.id, batchId: id, lateResidenceMs, overrunMs: Math.max(0, finished - deadline) });
            }).catch(error => {
              storageError ||= fail("CAPTAIN_WORK_STORAGE", "Could not persist late officer cancellation drain.");
              diagnostic(storageError, { windowId: window.id, batchId: id });
            });
          }
          if (cancelled) {
            const error = fail(reason === "deadline" ? "CAPTAIN_WORK_TIMEOUT" : "CAPTAIN_WORK_CANCELLED",
              "Officer batch stopped; retain standing orders and discard late model results.");
            error.diagnostic = diagnostic(error, { windowId: window.id, batchId: id, draining: !!outcome.draining, overrunMs });
            throw error;
          }
          if (outcome.error) throw outcome.error;
          return outcome.value;
        },
      });
    },
  });
}

// Restart-only, never a way to reset or release a live provider's ownership.
// The host must hold its match lock and know the previous owner has stopped.
// Missing usage is unknown: retain charged admissions, reserve every uncertain
// remainder and the unmeasured residence allowance, then resume ordinary replay
// and result recording. No provider is called and no ship order is manufactured.
async function recoverInterruptedBudget({ profile, window, previous, record, previousOwnerStopped } = {}) {
  if (!devFlags.experiment) return null;
  if (previousOwnerStopped !== true || typeof record !== "function" || !previous?.active ||
      !Array.isArray(previous.active.reservations) || typeof previous.active.id !== "string")
    configuration("Interrupted officer recovery requires a stopped-owner attestation, active durable ledger and durable recording.");
  const state = createWorkBudget({ profile, window, previous: { ...copy(previous), active: null }, record: async () => {} }).snapshot();
  const uncertain = [], seen = new Set();
  for (const reservation of previous.active.reservations) {
    if (!object(reservation) || typeof reservation.receiverId !== "string" || seen.has(reservation.receiverId) ||
        !["a", "b"].includes(reservation.side) || typeof reservation.urgent !== "boolean" ||
        !limits(reservation.limits) || !limits(reservation.used) ||
        resources.some(key => reservation.used[key] > reservation.limits[key]))
      configuration("Interrupted officer reservations differ from their finite admission records.");
    seen.add(reservation.receiverId);
    const remaining = counts();
    for (const key of resources) {
      remaining[key] = reservation.limits[key] - reservation.used[key];
      state.used[reservation.side][key] += remaining[key];
      if (!reservation.urgent) state.routineUsed[reservation.side][key] += remaining[key];
    }
    uncertain.push({ receiverId: reservation.receiverId, side: reservation.side, chargedReservations: remaining });
  }
  if (uncertain.length) state.unmeasuredResidenceReservationMs = Math.max(state.unmeasuredResidenceReservationMs || 0,
    profile.officerResidenceMs - state.officerResidenceMs);
  const batchId = previous.active.id;
  state.active = null;
  const event = { schemaVersion: 1, sequence: ++state.sequence, windowId: window.id, type: "batch-recovered",
    batchId, uncertain, unmeasuredResidenceReservationMs: state.unmeasuredResidenceReservationMs ?? 0,
    actualProviderUsage: null, recovery: "Retain standing orders; reconcile recorded results through ordinary replay. Remaining unknown residence is reserved, not measured." };
  createWorkBudget({ profile, window, previous: state, record: async () => {} });
  try { await record(copy(event), copy(state)); }
  catch { throw fail("CAPTAIN_WORK_STORAGE", "Interrupted officer recovery could not be durably recorded; do not reset the ledger or invoke providers."); }
  return state;
}
module.exports = { createWorkBudget, recoverInterruptedBudget, resources };
