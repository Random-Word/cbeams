"use strict";
const Fleet = require("./fleet-intelligence.js");
const Safety = require("./captain-safety.js");
const Orders = require("./captain-orders.js");
const Commands = require("./play-commands.js");
const SystemCore = require("./system-core.js");
const Topology = require("./module-topology.js");
const { cloneJSON: copy } = require("./json-snapshot.js");
const response = ship => ship.captain?.program?.responses?.find(r => r.mutualAid);
const powered = ship => ship.inventory.some(m => m.type === "drive" && m.hp > 0);
const stateOf = ship => ship.captainReview?.reactions?.mutualAid || {};
const requestId = (ship, at) => `${ship.id}:${at}:${ship.groupTopologyRevision || 0}`;
const recovery = "Inspect captain-timeline and the public-body forecast; change rescue limits/capture permission or command another powered hull.";

function messages(packet) {
  return (packet.intelligence.messages || []).filter(m => m.aid &&
    m.provenance?.originId === m.from &&
    (m.provenance.availableAt ?? m.provenance.arrivedAt) <= packet.time &&
    (m.to === "fleet" || m.to === packet.own.id));
}
function friendly(packet, id) {
  return packet.intelligence.friendly.find(f => f.id === id && !f.ended &&
    f.layer === packet.own.layer && packet.time >= f.epoch && packet.time - f.epoch <= 30);
}
function distress(packet) {
  const latest = new Map();
  for (const m of messages(packet)) if (["distress", "recovered"].includes(m.aid.kind)) latest.set(m.from, m);
  return [...latest.values()].filter(m => m.from !== packet.own.id && m.aid.kind === "distress" &&
    friendly(packet, m.from)).sort((a, b) => {
    const x = friendly(packet, a.from), y = friendly(packet, b.from), own = packet.own;
    return Math.hypot(x.x - own.x, x.y - own.y) - Math.hypot(y.x - own.x, y.y - own.y) ||
      a.from.localeCompare(b.from);
  });
}
function targetHull(packet, report) {
  const fix = friendly(packet, report.from);
  const dt = packet.time - fix.epoch;
  const hull = { id: fix.id, side: packet.own.side, alive: true, layer: fix.layer,
    x: fix.x + fix.vx * dt, y: fix.y + fix.vy * dt, vx: fix.vx, vy: fix.vy,
    radius: fix.radius, flight: { mode: "coast", startedAt: packet.time },
    systems: packet.own.systems, inventory: [{ id: `${fix.id}:forecast-mass`, type: "sensor", hp: 1, maxHp: 1,
      mass: report.aid.mass, structureMass: 0, coldSignature: 0, crossSection: fix.radius ** 2 }] };
  Topology.derive(hull);
  Fleet.ensure(hull);
  return hull;
}
function captureActive(packet) {
  return Orders.objectiveWork(packet.own, packet.time).some(w => w.active && !w.complete) ||
    (packet.own.flight.mode === "sequence" ?
      packet.own.flight.legs[packet.own.flightProgress?.index || 0] : packet.own.flight).mode === "capture" ||
    packet.own.inventory.some(m => m.hp > 0 && m.type === "capture" && m.mission?.mode === "capture");
}
function installDock(w, S, ship, targetId, config, request) {
  S.reconfigure(w, ship.side, [{ kind: "dock", shipId: ship.id, targetId }], { inFlight: true });
  ship.docking.kind = "mutual-aid";
  ship.docking.rescue = { config, request, until: w.time + config.maxAwaySeconds,
    flightRevision: ship.flightRevision || 0, captainRevision: ship.captain?.revision || 0 };
}
function forecast(packet, report, config, systemApi) {
  const own = packet.own;
  const blocked = reason => ({ feasible: false, reason });
  if (Commands.captainFlightLocked(own, packet.time)) return blocked("captain-flight-locked");
  if (!packet.standingOrders.authority.dock) return blocked("dock-authority");
  if (!packet.standingOrders.authority.communicate) return blocked("communication-authority");
  if (!["coast", "station"].every(m => packet.standingOrders.authority.flightModes.includes(m)))
    return blocked("recovery-flight-authority");
  if (!powered(own)) return blocked("no-operational-drives");
  if (!config.abandonCapture && captureActive(packet)) return blocked("capture-departure-not-permitted");
  const fix = friendly(packet, report.from);
  if (!fix) return blocked("no-authenticated-friendly-navigation");
  const distance = Math.hypot(own.x - fix.x, own.y - fix.y);
  if (distance > config.maxDetourKm) return blocked("outside-detour-budget");
  const S = systemApi || SystemCore.activeSystem();
  const w = Safety.planningWorld(packet, packet.own, undefined, S), rescuer = w.ships[0], target = targetHull(packet, report);
  // The target contributes only its own reported surviving mass, never its hidden inventory/health.
  w.ships.push(target);
  installDock(w, S, rescuer, target.id, config, report.aid.request);
  const preview = S.preview(w, own.side, { groups: [] },
    { horizon: config.maxAwaySeconds + 30, sampleSeconds: 1, surfaceClearance: true, mandatorySafety: false });
  const path = preview.paths.find(p => p.id === own.id), stranded = preview.paths.find(p => p.id === target.id);
  const completedAt = path?.docking?.completedAt;
  if (!completedAt) return { ...blocked(stranded?.failure?.code === "PREDICTED_SURFACE_IMPACT" ?
    "infeasible-before-public-surface-impact" : "no-rendezvous-within-away-budget"),
    rendezvous: path?.docking, impact: stranded?.failure ?? null };
  if (completedAt > packet.time + config.maxAwaySeconds + 1e-8) return blocked("outside-away-budget");
  if (stranded.failure && stranded.failure.time < completedAt) return blocked("infeasible-before-public-surface-impact");
  if (path.failure || path.surfaceClearance?.km < config.minClearanceKm)
    return blocked("rescue-or-merged-flight-public-clearance");
  const baseline = Safety.standingPath(packet, { horizon: completedAt - packet.time, system: S });
  let detourKm = distance;
  for (const point of path.points.filter(p => p.time <= completedAt)) {
    const route = baseline?.points.findLast(p => p.time <= point.time);
    if (route) detourKm = Math.max(detourKm, Math.hypot(point.x - route.x - route.vx * (point.time - route.time),
      point.y - route.y - route.vy * (point.time - route.time)));
  }
  if (detourKm > config.maxDetourKm) return blocked("outside-detour-budget");
  return { feasible: true, completedAt, seconds: completedAt - packet.time, distanceKm: distance, detourKm,
    minClearanceKm: path.surfaceClearance?.km ?? null, ratedAcceleration: own.acceleration,
    mergedRatedAcceleration: own.acceleration * own.mass / (own.mass + report.aid.mass),
    assumption: "Target coasts under public gravity; reported surviving mass, unchanged hardware, no new attacks/burnout. Includes 10s coupling and 30s post-dock forecast." };
}
function receipt(w, S, ship, at, status, reason, detail, noteTrace, orders = {}) {
  const activity = { source: "response:friendly-distress", id: "mutual-aid", officer: "core", reason,
    trigger: { ...detail, ...(status === "blocked" ? { couldNot: reason, recovery } : {}) } };
  S.record(w, status === "blocked" ? "captain-attention" : "captain-decision",
    { side: ship.side, shipId: ship.id, time: at, at, status, activity });
  noteTrace?.(ship, at, "mutual-aid", "friendly-distress", status, reason, orders, { inputs: activity.trigger });
}

// Each hull reads one pre-decision receiver packet. The stranded hull alone awards a bid:
// independently delayed pictures can never send two rescuers on the same request.
async function review(w, S, runtime, packetFor, at = w.time) {
  if (w.phase !== "planning") return;
  const decisions = [];
  const subscribed = new Set(w.ships.filter(s => s.alive && response(s)).map(s => s.side));
  const subjects = w.ships.filter(s => s.alive && s.inventory.length &&
    (response(s) || s.docking?.rescue || stateOf(s).request ||
      subscribed.has(s.side) && !powered(s) && s.inventory.some(m => m.type === "drive")));
  for (const ship of subjects) S.Captains.ensure(ship);
  const packets = new Map(subjects.map(ship => {
    let navigation;
    return [ship.id, { time: at,
      own: { id: ship.id, side: ship.side, layer: S.Space.layer(ship),
        x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy },
      intelligence: { messages: Fleet.ensure(ship).messages,
        get friendly() { return navigation ||= Fleet.friendlyFrame(w, ship, at); } } }];
  }));
  for (const ship of subjects) {
    const packet = packets.get(ship.id), prior = stateOf(ship), config = response(ship)?.mutualAid;
    let state = prior;
    const edit = () => { if (state === prior) state = copy(prior); };
    let full;
    const forecastPacket = () => full ||= packetFor(ship);
    const out = [], send = (to, aid) => out.push({ from: ship.id, to, epoch: at, text: `Mutual aid: ${aid.kind}`, aid });
    let act = null, result = null;
    if (ship.docking?.rescue) {
      const dock = ship.docking, saved = dock.rescue;
      if (!config || !ship.captain.program.authority.dock || !powered(ship) || at >= saved.until ||
          saved.flightRevision !== (ship.flightRevision || 0) || saved.captainRevision !== ship.captain.revision ||
          !friendly(packet, dock.targetId) || !distress(packet).some(m => m.aid.request === saved.request)) {
        act = { kind: "cancel" };
        send(dock.targetId, { kind: "decline", request: saved.request });
        result = { status: "blocked", reason: "rescue-superseded-unavailable-or-away-budget", targetId: dock.targetId };
      }
    } else if (!powered(ship)) {
      if (state.bid) {
        edit(); send(state.bid.targetId, { kind: "decline", request: state.bid.request }); delete state.bid;
      }
      if (!state.request) {
        edit();
        state.request = { id: requestId(ship, at), since: at };
        send("fleet", { kind: "distress", request: state.request.id, mass: S.mass(ship) });
        if (ship.docking) act = { kind: "cancel" };
        result = { status: "applied", reason: "Own telemetry: no operational drives; rescue requested." };
      }
      if (!state.request.awarded) {
        const bids = messages(packet).filter(m => m.aid.kind === "bid" && m.aid.request === state.request.id &&
          friendly(packet, m.from));
        if (bids.length) {
          if (state.request.chooseAt === undefined) { edit(); state.request.chooseAt = at + 2; }
          if (at >= state.request.chooseAt) {
            edit();
            bids.sort((a, b) => a.aid.completedAt - b.aid.completedAt || a.from.localeCompare(b.from));
            const best = bids[0];
            state.request.awarded = best.from;
            send(best.from, { kind: "award", request: state.request.id, targetId: ship.id });
            result = { status: "applied", reason: `Rescue assigned to ${best.from}.`, completedAt: best.aid.completedAt };
          }
        }
      }
      const decline = messages(packet).find(m => m.aid.kind === "decline" && m.aid.request === state.request.id &&
        m.from === state.request.awarded);
      if (decline) {
        edit();
        delete state.request;
        result = { status: "blocked", reason: "Assigned rescuer declined; requesting new offers." };
      }
    } else if (state.request && !config) {
      edit();
      send("fleet", { kind: "recovered", request: state.request.id }); delete state.request;
    } else if (config) {
      if (state.captainRevision !== ship.captain.revision) {
        edit();
        state.captainRevision = ship.captain.revision; delete state.attempted; delete state.notice;
      }
      if (state.request) { edit(); send("fleet", { kind: "recovered", request: state.request.id }); delete state.request; }
      const reports = distress(packet);
      if (!reports.length && state.notice !== "no-legitimate-distress") {
        edit();
        state.notice = "no-legitimate-distress";
        result = { status: "blocked", reason: "no-legitimate-distress",
          basis: "Exact friendly navigation contains no module-health claim; awaiting an authenticated own-telemetry distress report." };
      }
      const award = state.bid && messages(packet).find(m => m.aid.kind === "award" &&
        m.aid.request === state.bid.request && m.from === state.bid.targetId);
      if (award) {
        edit();
        const report = reports.find(m => m.aid.request === state.bid.request);
        const plan = report ? forecast(forecastPacket(), report, config, S) : { feasible: false, reason: "distress-no-longer-current" };
        if (plan.feasible) {
          act = { kind: "dock", targetId: report.from, config, request: report.aid.request };
          result = { status: "applied", reason: `Rendezvous and dock ${report.from}.`, targetId: report.from, forecast: plan };
        } else {
          send(award.from, { kind: "decline", request: state.bid.request });
          result = { status: "blocked", reason: plan.reason, targetId: award.from };
        }
        delete state.bid;
      } else if (!state.bid || at >= state.bid.expiresAt) {
        if (state.bid) { edit(); delete state.bid; }
        const flightLocked = Commands.captainFlightLocked(ship, at);
        for (const report of reports) {
          if (state.attempted?.[report.from] === report.aid.request) continue;
          if (flightLocked) {
            if (state.notice !== "captain-flight-locked") {
              edit();
              result = { status: "blocked", reason: "captain-flight-locked", targetId: report.from };
              state.notice = result.reason;
            }
            break;
          }
          edit();
          (state.attempted ||= {})[report.from] = report.aid.request; state.notice = report.aid.request;
          const plan = forecast(forecastPacket(), report, config, S);
          if (!plan.feasible) {
            result = { status: "blocked", reason: plan.reason, targetId: report.from };
            continue;
          }
          state.bid = { request: report.aid.request, targetId: report.from, expiresAt: at + 15 };
          send(report.from, { kind: "bid", request: report.aid.request, completedAt: plan.completedAt });
          result = { status: "applied", reason: `Feasible rescue offer for ${report.from}; awaiting assignment.`, forecast: plan };
          break;
        }
      }
    }
    if (out.length || act || result || state !== prior)
      decisions.push({ turn: runtime.turn, key: `mutual-aid:${at}:${ship.id}`, shipId: ship.id, time: at,
        decision: { kind: "continue", officer: "core" }, status: "decided",
        strategy: { id: "mutual-aid", version: "1" }, state, messages: out, act, result });
  }
  if (!decisions.length) return;
  const entries = decisions.map(d => {
    const saved = runtime.entries.find(e => e.turn === d.turn && e.key === d.key);
    if (runtime.replay && !saved) throw Object.assign(new Error("Missing recorded mutual-aid decision."), { code: "CAPTAIN_REPLAY" });
    if (saved && runtime.replay) (runtime.consumed ||= new Set()).add(saved);
    return saved || d;
  });
  if (!runtime.recordProvider || runtime.record) {
    const fresh = entries.filter(d => !runtime.entries.includes(d));
    if (fresh.length) {
      if (runtime.record) await runtime.record(copy(fresh));
      runtime.entries.push(...copy(fresh));
    }
  }
  if (runtime.signal?.aborted) throw Object.assign(new Error("Captain execution cancelled."), { code: "CAPTAIN_ABORTED" });
  return { at, entries };
}
function apply(w, S, prepared, noteTrace) {
  if (!prepared) return [];
  const { at, entries } = prepared, changed = [];
  for (const d of entries) {
    const ship = w.ships.find(s => s.id === d.shipId);
    ((ship.captainReview ||= {}).reactions ||= { active: {}, pending: {}, dispatched: {}, lastDispatch: null }).mutualAid = d.state;
    if (d.act?.kind === "dock") {
      try { installDock(w, S, ship, d.act.targetId, d.act.config, d.act.request); changed.push(ship.id); }
      catch (error) {
        if (error.code !== "INVALID_COMMAND") throw error;
        Fleet.transmit(w, S, ship, "message", { from: ship.id, to: d.act.targetId, epoch: at,
          text: "Mutual aid: decline", aid: { kind: "decline", request: d.act.request } }, [d.act.targetId], { at });
        receipt(w, S, ship, at, "blocked", error.issues[0].code, { targetId: d.act.targetId }, noteTrace);
        continue;
      }
    }
    if (d.act?.kind === "cancel") { delete ship.docking; changed.push(ship.id); }
    for (const message of d.messages) Fleet.transmit(w, S, ship, "message", message,
      message.to === "fleet" ? undefined : [message.to], { at });
    if (d.result) {
      const { status, reason, ...detail } = d.result;
      receipt(w, S, ship, at, status, reason, detail, noteTrace);
    }
  }
  return changed;
}

function complete(w, S, ship, rescue) {
  delete ship.docking;
  // Docking never replaced the flight: retain its original start/progress when it still clears
  // public surfaces at the new mass. Otherwise take an ordinary forecast-checked recovery.
  const C = S.Captains, packet = C.observation(w, S, ship);
  const forecast = Safety.surfaceForecast(packet, { horizon: 30, requiredKm: rescue.config.minClearanceKm });
  let reason = "Docked; prior flight and clocks retained.", fallback;
  if (ship.layer === 0 && forecast.status !== "clear" && !Commands.captainFlightLocked(ship, w.time)) {
    const hold = Safety.recovery(packet, { own: ship, reason: "Merged hull needs public-surface clearance." });
    S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: hold.flight }] },
      { assess: false, captain: true });
    ship.flightOwner = { kind: "reflex", id: "mutual-aid", at: w.time };
    fallback = hold;
    ship.captain.flightRecovery = { ...hold.state, at: w.time, flightRevision: ship.flightRevision || 0,
      code: "CAPTAIN_RESCUE_RESUME_BLOCKED" };
    reason = `Docked; prior flight unsafe at combined mass; ${hold.flight.mode} recovery (${hold.state.forecast}).`;
  }
  receipt(w, S, ship, w.time, fallback?.state.status === "needs-orders" ? "blocked" : "applied", reason,
    { resumed: !fallback, forecast, ...(fallback ? { fallback } : {}) },
    C.noteCaptainTrace, fallback ? { flight: fallback.flight } : {});
}
module.exports = { review, apply, forecast, complete };
