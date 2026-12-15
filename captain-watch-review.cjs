"use strict";

const { isDeepStrictEqual } = require("node:util");
const { randomBytes } = require("node:crypto");
const C = require("./captain-model.js");
const Orders = require("./captain-orders.js");
const { receiverPacket } = require("./captain-planning.cjs");
const { cloneJSON } = require("./json-snapshot.js");

const empty = Object.freeze(Object.create(null));
const maxQueued = 256;
const refinements = Object.freeze({
  responses: "reflexes", watch: "MD-1 watch", doctrines: "JS doctrines", doctrine: "active doctrine",
  doctrineDwellSeconds: "doctrine dwell", reviewSeconds: "review cadence", reactions: "reaction triggers",
});
const freeze = value => {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};

function windowFor(ship, report, losses) {
  const activity = report?.captainActivity?.[ship.id];
  const lastIntervention = Orders.lastIntervention(ship, report);
  const counts = report?.ships?.[ship.id]?.counts;
  const damage = { hpLost: losses?.hpLost || 0, modulesLost: losses?.modulesLost || 0,
    shieldHits: counts?.["combat-shield"] || 0, incomingFire: counts?.["combat-light-received"] || 0 };
  const flightFailed = ship.flightProgress?.status === "failed";
  if (!(activity?.entries?.length || lastIntervention || flightFailed || counts?.["combat-damage"] ||
    Object.values(damage).some(Boolean))) return null;
  return { startTime: report?.startTime, endTime: report?.endTime, damage, flightFailed,
    ...(lastIntervention ? { lastIntervention } : {}),
    ...(activity?.entries?.length ? { captainActivity: activity.entries.slice(-4).map(row => ({
      at: row.at, id: row.id, source: row.source, status: row.status, applied: row.applied,
      event: row.trigger?.event, error: row.error, resumeStatus: row.resumeStatus,
    })), omitted: (activity.omitted || 0) + Math.max(0, activity.entries.length - 4) } : {}) };
}

function createWatchReviewer({ strategy, timeoutMs = 45000, maxConcurrent = 2,
  enabled = process.env.CBEAMS_WATCH_REVIEW !== "0" } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 0x7fffffff ||
      !Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) throw new TypeError("Invalid watch-review work limits.");
  const matches = new Map(), queue = new Set();
  let running = 0, deferred, closed = false;
  const defer = () => {
    if (deferred || closed || running >= maxConcurrent || queue.size === 0) return;
    deferred = setImmediate(() => {
      deferred = null;
      while (running < maxConcurrent && queue.size) {
        const job = queue.values().next().value;
        queue.delete(job);
        run(job);
      }
    });
  };
  const publish = (group, id, fields) => {
    const row = Object.freeze({ turn: group.turn, boundaryRevision: group.revision, at: group.time, ...fields });
    group.rows = Object.freeze(Object.assign(Object.create(null), group.rows, { [id]: row }));
    return row;
  };
  const remove = (group, id) => {
    if (!Object.hasOwn(group.rows, id)) return;
    const rows = Object.assign(Object.create(null), group.rows);
    delete rows[id];
    group.rows = Object.freeze(rows);
  };
  function run(job) {
    const { group, id, observation, matchStrategy, matchId, side, program, lastWindow, stop } = job;
    const current = () => !stop.signal.aborted && matches.get(matchId)?.[side] === group;
    running++;
    const timer = setTimeout(() => {
      if (current()) publish(group, id, { status: "failed" });
      stop.abort();
    }, timeoutMs);
    timer.unref();
    job.timer = timer;
    Promise.resolve().then(async () => {
      if (!current()) return;
      const packet = receiverPacket(observation, id, program);
      delete packet.own.captain?.watchReview;
      packet.captainTask.watchReview = true;
      packet.captainTask.lastWindow = cloneJSON(lastWindow);
      const installed = cloneJSON(packet.standingOrders);
      const authorizeProgram = (result, proposed) => {
        if (Object.keys(result.orders).length !== 1 || !proposed ||
            !isDeepStrictEqual(proposed.authority, installed.authority) ||
            [...new Set([...Object.keys(proposed), ...Object.keys(installed)])].some(key =>
              key !== "compiled" && !Object.hasOwn(refinements, key) && !isDeepStrictEqual(proposed[key], installed[key])))
          throw C.fail("CAPTAIN_AUTHORITY", "Post-watch review can only refine the installed doctrine, watch and reflex settings.");
        C.authorize(result, packet);
        C.validateProgram(proposed);
        C.validateDoctrines(proposed, packet);
        Orders.validateHardware(proposed, packet.own);
      };
      const result = await matchStrategy.decide(packet, { signal: stop.signal, timeoutMs, matchId, side,
        tools: { validate: async orders => {
          authorizeProgram({ kind: "propose", orders }, orders.captain);
          return { valid: true };
        } } });
      if (!current()) return;
      const proposed = result?.orders?.captain;
      if (result?.kind === "continue") C.authorize(result, packet);
      else if (result?.orders) authorizeProgram(result, proposed);
      const note = typeof result?.reason === "string" ? result.reason.slice(0, 360) : "";
      const changed = proposed && Object.keys(refinements).filter(key => !isDeepStrictEqual(proposed[key], installed[key]));
      if (!changed?.length) {
        publish(group, id, { status: "keep", note });
      } else {
        const { compiled: _, ...unmarked } = proposed;
        const offered = cloneJSON(C.executableProgram(unmarked));
        if (Orders.needsCompile(offered))
          offered.compiled = { id: randomBytes(32).toString("hex"), policyHash: C.policyHash(offered) };
        C.validateProgram(offered);
        const policyCard = Object.freeze(Orders.compactPolicyCard(offered, { conversation: true }));
        publish(group, id, { status: "proposal", summary: `Refine ${changed.map(key => refinements[key]).join(", ")}`, rationale: note,
          program: freeze(offered), policyCard });
      }
    }).catch(() => {
      if (current()) publish(group, id, { status: "failed" });
    }).finally(() => {
      clearTimeout(timer);
      group.jobs.delete(id);
      running--;
      defer();
    });
  }

  function cancel({ matchId, side, shipId, forget = false }) {
    const match = matches.get(matchId);
    if (!match) return;
    for (const name of side === undefined ? ["a", "b"] : [side]) {
      const group = match[name];
      if (!group) continue;
      if (shipId === undefined) group.cancelled = true;
      for (const [id, job] of group.jobs) if (shipId === undefined || shipId === id) {
        if (queue.delete(job)) group.jobs.delete(id);
        clearTimeout(job.timer);
        job.stop.abort();
        if (group.rows[id]?.status === "reviewing") remove(group, id);
      }
      if (shipId !== undefined && group.rows[shipId]?.status === "proposal") remove(group, shipId);
      if (forget) delete match[name];
    }
    if (!match.a && !match.b) matches.delete(matchId);
  }
  return {
    schedule({ matchId, side, observation, matchStrategy = strategy }) {
      if (!enabled || closed || !["a", "b"].includes(side) || observation?.phase !== "planning" || !(observation.turn >= 1) ||
          observation.submitted || observation.resolving || observation.operatorPaused ||
          !Number.isSafeInteger(observation.boundaryRevision) ||
          matchStrategy?.capabilities?.conversation !== true || typeof matchStrategy.decide !== "function") return;
      const revision = observation.boundaryRevision;
      const prior = matches.get(matchId)?.[side];
      if (prior && prior.revision >= revision) return;
      cancel({ matchId, side });
      const match = matches.get(matchId) || Object.create(null);
      matches.set(matchId, match);
      const group = match[side] = { revision, turn: observation.turn, time: observation.time, jobs: new Map(), rows: empty };
      const losses = new Map(), rows = Object.create(null);
      for (const row of observation.turnReport?.hardwareLoss || []) {
        let loss = losses.get(row.shipIdAtStart);
        if (!loss) losses.set(row.shipIdAtStart, loss = { hpLost: 0, modulesLost: 0 });
        loss.hpLost += row.hpLost || 0;
        if (row.after <= 0) loss.modulesLost++;
      }
      for (const ship of observation.own || []) {
        if (queue.size >= maxQueued) break;
        const program = ship.captain?.program;
        if (!ship.alive || ship.editable === false || ship.locked || !program || program.mode === "hold" || ship.patternSlot ||
            ship.officerRouting?.mode === "deterministic-only" || ship.officerRouting?.deterministicOnly) continue;
        const lastWindow = windowFor(ship, observation.turnReport, losses.get(ship.id));
        if (!lastWindow) continue;
        const job = { group, id: ship.id, observation, matchStrategy, matchId, side, program, lastWindow, stop: new AbortController() };
        group.jobs.set(ship.id, job);
        queue.add(job);
        rows[ship.id] = Object.freeze({ turn: group.turn, boundaryRevision: revision, at: group.time, status: "reviewing" });
      }
      if (group.jobs.size) group.rows = Object.freeze(rows);
      defer();
    },
    cancel,
    snapshot({ matchId, side, boundaryRevision }) {
      const group = matches.get(matchId)?.[side];
      return group && group.revision === boundaryRevision && !group.cancelled ? group.rows : empty;
    },
    decide({ matchId, side, boundaryRevision, shipId, decision }) {
      const group = matches.get(matchId)?.[side], row = group?.rows[shipId];
      if (!group || group.revision !== boundaryRevision || group.cancelled || !["applied", "dismiss", "dismissed"].includes(decision)) return null;
      const status = decision === "applied" ? "applied" : "dismissed";
      if (row?.status === status) return row;
      if (row?.status !== "proposal") return null;
      return publish(group, shipId, { status });
    },
    close() {
      closed = true;
      clearImmediate(deferred);
      deferred = null;
      for (const matchId of matches.keys()) cancel({ matchId, forget: true });
    },
  };
}

module.exports = { createWatchReviewer };
