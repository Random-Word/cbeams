"use strict";
const { formatScalar } = require("./json-snapshot.js");
const Fleet = require("./fleet-intelligence.js");
const Orders = require("./captain-orders.js");
const defaults = Object.freeze({ cooldownSeconds: 30, damageFraction: .2, navigationSeconds: 30, proximity: null });
const hardwareReads = new WeakMap();
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const between = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
function issues(value) {
  if (value === undefined) return [];
  const out = [], range = (field, v, min, max) => v !== undefined && !between(v, min, max) &&
    out.push({ path: `reactions.${field}`, actual: v, min, max, message: `reactions.${field} must be a number from ${min} to ${max}.`,
      recovery: `Set reactions.${field} within ${min}–${max} or omit it for the default ${formatScalar(defaults[field.split(".").pop()] ?? null)}.` });
  if (!object(value)) return [{ path: "reactions", actual: value, message: "reactions must be an object.", recovery: "Omit reactions or supply an object." }];
  for (const k of Object.keys(value)) if (!Object.hasOwn(defaults, k))
    out.push({ path: `reactions.${k}`, message: `Unknown reaction field ${k}.`, allowed: Object.keys(defaults), recovery: `Remove reactions.${k}.` });
  range("cooldownSeconds", value.cooldownSeconds, 5, 120);
  range("damageFraction", value.damageFraction, .05, 1);
  range("navigationSeconds", value.navigationSeconds, 5, 120);
  const p = value.proximity;
  if (p === undefined || p === null) return out;
  if (!object(p)) return [...out, { path: "reactions.proximity", actual: p, message: "reactions.proximity must be an object or null.", recovery: "Use null to disable proximity alerts." }];
  for (const k of Object.keys(p)) if (!["range", "horizon", "maxAge"].includes(k))
    out.push({ path: `reactions.proximity.${k}`, message: `Unknown proximity field ${k}.`, recovery: `Remove reactions.proximity.${k}.` });
  for (const [k, min, max] of [["range", 1, 1000000], ["horizon", 0, 300], ["maxAge", 1, 600]])
    if (!between(p[k], min, max)) out.push({ path: `reactions.proximity.${k}`, actual: p[k] ?? null, min, max,
      message: `reactions.proximity.${k} is required, from ${min} to ${max}.`, recovery: `Set reactions.proximity.${k} within ${min}–${max}.` });
  return out;
}
function valid(value) { return !issues(value).length; }
function closest(x, y, vx, vy, horizon) {
  const speed2 = vx * vx + vy * vy;
  const time = speed2 ? Math.max(0, Math.min(horizon, -(x * vx + y * vy) / speed2)) : 0;
  return { time, distance: Math.hypot(x + vx * time, y + vy * time) };
}
function surfaceDangers(w, S, ship, at, active = {}) {
  if (S.Space.layer(ship) !== 0) return [];
  const settings = { ...defaults, ...ship.captain?.program?.reactions };
  const g = S.gravity(w.bodies, ship, at), rated = S.acceleration(ship), navigation = [];
  for (const body of w.bodies) {
    const pose = S.bodyPose(w.bodies, body.id, at);
    const x = ship.x - pose.x, y = ship.y - pose.y, vx = ship.vx - pose.vx, vy = ship.vy - pose.vy;
    const radius = Math.hypot(x, y), closing = radius ? -(x * vx + y * vy) / radius : 0;
    const horizon = settings.navigationSeconds * (active[`navigation:${body.id}`] ? 1.2 : 1);
    const approach = closest(x, y, vx, vy, horizon);
    const inwardGravity = radius ? -(g.x * x + g.y * y) / radius : 0;
    const braking = Math.max(1e-9, rated - Math.max(0, inwardGravity));
    const stopping = closing > 0 ? closing * closing / (2 * braking) : 0;
    // Two review intervals plus one interval of possible inward thrust before the stopping envelope.
    const latency = 2, clearance = radius - body.radius - (ship.radius ?? 1.2);
    const margin = Math.max(2, closing * latency + .5 * (rated + Math.max(0, inwardGravity)) * latency ** 2);
    if (closing > .01 && approach.distance < body.radius + (ship.radius ?? 1.2) && clearance <= stopping + margin)
      navigation.push({ bodyId: body.id, clearance, closingSpeed: closing, braking, heading: Math.atan2(y, x),
        requiredClearanceKm: Math.max(2, .5 * (rated + Math.max(0, inwardGravity)) * latency ** 2),
        stoppingDistance: stopping, latencyMargin: margin, severity: (radius - body.radius) / closing <= 5 ? 2 : 1 });
  }
  return navigation;
}
const BEAM_BASIS = "World-frame direction (radians, atan2 y/x) from this hull toward where received directed-energy light came from, from the physical pulse direction at own hardware, with measurement sigma. Directed energy did reach own hardware from about this bearing. Unauthenticated incoming-beam bearing: no range, emitter identity or affiliation. The same receipts are fused as own bearing-only contacts (source incident-beam).";
const LIGHT_RETENTION = Object.freeze({ seconds: 120, receipts: 96 });
function latestBeamAt(w, ship, after, at) {
  let latest = after;
  const rows = w.incomingLight ? w.incomingLight[ship.id] : w.events;
  if (rows) for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i], when = row.at ?? row.time;
    if (when <= latest || when > at) continue;
    if (w.incomingLight || row.type === "combat-light-received" && row.shipId === ship.id && Number.isFinite(row.incidenceBearing))
      latest = when;
  }
  return latest;
}
// Own delivered incidence receipts, retained per receiving hull outside the bounded public event ring:
// a busy engagement's per-module shield receipts otherwise evict the bearings a reflex needs within seconds.
function noteIncomingLight(w, e) {
  const at = e.at ?? e.time, rows = (w.incomingLight ||= {})[e.shipId] ||= [];
  rows.push({ at, bearing: e.incidenceBearing, sigma: Number.isFinite(e.incidenceBearingSigma) ? e.incidenceBearingSigma : null,
    energy: Number.isFinite(e.energy) ? e.energy : null });
  let drop = Math.max(0, rows.length - LIGHT_RETENTION.receipts);
  while (drop < rows.length && rows[drop].at < at - LIGHT_RETENTION.seconds) drop++;
  if (drop) rows.splice(0, drop);
}
// Own hardware light receipts in (from, at], clustered by arrival direction.
function incomingBeams(w, ship, { from = -Infinity, at = w.time, limit = 3 } = {}) {
  const rows = [];
  if (w.incomingLight) {
    for (const r of w.incomingLight[ship.id] || []) if (r.at > from && r.at <= at) rows.push({ ...r });
  } else {
    const events = w.events || [];
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i], when = e.at ?? e.time;
      if (e.type !== "combat-light-received" || e.shipId !== ship.id || !Number.isFinite(e.incidenceBearing) ||
          !(when > from && when <= at)) continue;
      rows.push({ at: when, bearing: e.incidenceBearing, sigma: e.incidenceBearingSigma, energy: e.energy });
    }
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a.at - b.at);
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), clusters = [];
  for (const row of rows) {
    const gate = 3 * Math.max(row.sigma || 0, .01);
    let cluster = clusters.find(c => Math.abs(wrap(row.bearing - Math.atan2(c.sy, c.sx))) <= gate);
    if (!cluster) clusters.push(cluster = { sx: 0, sy: 0, rows: [] });
    cluster.sx += Math.cos(row.bearing); cluster.sy += Math.sin(row.bearing); cluster.rows.push(row);
  }
  const groups = clusters.map(c => {
    const bearing = Math.atan2(c.sy, c.sx), last = c.rows.at(-1);
    return { bearing, bearingSigma: Number.isFinite(last.sigma) ? last.sigma : null, receipts: c.rows.length,
      firstAt: c.rows[0].at, lastAt: last.at, age: at - last.at,
      receivedEnergy: c.rows.reduce((n, r) => n + (Number.isFinite(r.energy) ? r.energy : 0), 0) };
  }).sort((a, b) => b.lastAt - a.lastAt);
  return { receipts: rows.length, groups: groups.slice(0, limit), omittedGroups: Math.max(0, groups.length - limit), basis: BEAM_BASIS };
}
function reportThreat(w, S, ship, at, recipients) {
  const state = (ship.captainReview ||= {}).reactions ||= { active: {}, pending: {}, dispatched: {}, lastDispatch: null };
  const damage = ship.inventory.some(m => (state.hp?.[m.id] ?? m.hp) > m.hp);
  const fire = incomingBeams(w, ship, { from: at - 30, at })?.groups?.[0];
  const threatDue = (fire || damage) && at >= (state.threatSentAt ?? -Infinity) + 5;
  if (!threatDue) return;
  Fleet.transmit(w, S, ship, "friendly-threat", { id: ship.id, epoch: at,
    ...((fire || damage || Number.isFinite(state.lastDamage)) ? { threat: { ...(fire ? { lastBeamAt: fire.lastAt } : {}),
      ...(damage || Number.isFinite(state.lastDamage) ? { lastDamageAt: damage ? at : state.lastDamage } : {}) } } : {}),
  }, recipients, { at });
  state.threatSentAt = at;
}
function monitor(w, S, ship, { at = w.time, defaultCaptain = false, exceptionFallback = false } = {}) {
  if (!Number.isFinite(at))
    throw Object.assign(new Error("Captain reactions require a finite receiver epoch."), { code: "CAPTAIN_LOCAL_CLOCK" });
  const settings = { ...defaults, ...ship.captain.program.reactions };
  ship.captainReview ||= {};
  const state = ship.captainReview.reactions ||= { active: {}, pending: {}, dispatched: {}, lastDispatch: null };
  const priorHardware = hardwareReads.get(state);
  const hardwareChanged = !priorHardware || priorHardware.hp !== state.hp ||
    priorHardware.ids.length !== ship.inventory.length ||
    ship.inventory.some((m, i) => priorHardware.ids[i] !== m.id ||
      !Object.hasOwn(state.hp, m.id) || state.hp[m.id] !== m.hp);
  const hp = hardwareChanged ? Object.fromEntries(ship.inventory.map(m => [m.id, m.hp])) : state.hp;
  const hardwareEdited = hardwareChanged && state.hp && (Object.keys(state.hp).length !== ship.inventory.length ||
    ship.inventory.some(m => state.hp[m.id] !== m.hp));
  if (hardwareChanged) {
    const carried = Object.fromEntries(Object.entries(state.carriedHistory || {}).filter(([id]) => Object.hasOwn(hp, id)));
    for (const m of ship.inventory) if (state.hp && !Object.hasOwn(state.hp, m.id) && m.maxHp > m.hp)
      carried[m.id] = { moduleId: m.id, hpLostBeforeAdmission: m.maxHp - m.hp, admittedAt: at };
    state.carriedHistory = carried;
  }
  const types = hardwareChanged ? Object.fromEntries(["drive", "sensor", "shield", "laser", "capture"].map(type =>
    [type, ship.inventory.filter(m => m.type === type && m.hp > 0).length])) : state.types;
  const conditions = [];
  const alert = (id, event, severity, core, detail) => conditions.push({ id, event, severity, core, detail, detectedAt: at, active: true });
  const depletion = (ship.captain.program.responses || []).filter(r => r.depletion);
  if (depletion.length) {
    const window = Math.max(...depletion.map(r => r.depletion.windowSeconds));
    state.depletionObservedAt ??= at;
    state.depletionLosses = (state.depletionLosses || []).filter(row => row.at > at - window);
    for (const m of ship.inventory) if (state.hp?.[m.id] > 0 && m.hp <= 0)
      state.depletionLosses.push({ id: m.id, type: m.type, at });
    // One-second bins retain observed receipt lower bounds across the bounded light ring.
    // Re-reading a receipt cannot make sustained fire newer or add another receipt.
    state.depletionFire = (state.depletionFire || []).filter(row => row.lastAt > at - window);
    const fresh = (w.incomingLight?.[ship.id] || []).filter(row => row.at <= at &&
      row.at > (state.depletionLastBeamAt ?? -Infinity) && row.at > at - window);
    for (const row of fresh) {
      const second = Math.floor(row.at);
      let bin = state.depletionFire.find(b => b.second === second);
      if (!bin) state.depletionFire.push(bin = { second, firstAt: row.at, lastAt: row.at, receipts: 0 });
      bin.firstAt = Math.min(bin.firstAt, row.at); bin.lastAt = Math.max(bin.lastAt, row.at); bin.receipts++;
    }
    if (fresh.length) state.depletionLastBeamAt = Math.max(...fresh.map(row => row.at));
    const own = { ...ship,
      incomingBeams: incomingBeams(w, ship, { from: at - window, at }) };
    const packet = { time: at, own, public: { rules: S.observationRules(w) } };
    for (const r of depletion) {
      const gate = Orders.depletionGate(r, packet, { reactions: state });
      if (gate.met) alert(`depletion:${r.id}`, "depletion-under-fire", 2, true, gate);
    }
  }
  if (defaultCaptain) {
    const incoming = incomingBeams(w, ship, { from: at - 60, at });
    const reserve = Orders.shieldReserve({ ...ship, incomingBeams: incoming },
      { shieldCapacity: S.SENSOR?.shieldCapacity }, "weakest");
    if (reserve && reserve.fraction < (state.active["shield-reserve"] ? .35 : .3))
      alert("shield-reserve", "shield-low", reserve.fraction <= 0 ? 2 : 1, true,
        { fraction: reserve.fraction, basis: "weakest-facing-own-received-fire", below: .3 });
  } else if (exceptionFallback) {
    let fraction = Infinity;
    for (const m of ship.inventory) if (m.hp > 0 && m.type === "shield") {
      const reserve = m.shieldCharge / (m.shieldCapacity ?? S.SENSOR?.shieldCapacity);
      if (reserve < fraction) fraction = reserve;
    }
    if (fraction < (state.active["shield-reserve"] ? .35 : .3))
      alert("shield-reserve", "shield-low", fraction <= 0 ? 2 : 1, true,
        { fraction, basis: "lowest", below: .3 });
  }
  const damage = hardwareChanged ? ship.inventory.reduce((n, m) => n + Math.max(0, (state.hp?.[m.id] ?? m.hp) - m.hp), 0) : 0;
  state.damageSince ??= at;
  state.hpLoss = (state.hpLoss || 0) + damage;
  if (damage > 0) {
    const receipts = (w.events || []).filter(e => e.shipId === ship.id &&
      ["combat-damage", "combat-module-destroyed", "drive-burnout", "surface-impact"].includes(e.type) &&
      (e.at ?? e.time) > (state.observedAt ?? -Infinity) && (e.at ?? e.time) <= at);
    state.lastDamageEvidenceAt = receipts.length ? Math.max(...receipts.map(e => e.at ?? e.time)) : at;
    state.lastDamageEvidenceBasis = receipts.length ? "own-incident-receipt" : "review-observation";
    if (state.lastDamage === undefined || at - state.lastDamage > settings.cooldownSeconds * 2) {
      state.episodeLoss = 0;
      state.episodeHP = Object.values(state.hp || hp).reduce((n, v) => n + v, 0);
      delete state.active.damage;
    }
    state.episodeLoss += damage; state.lastDamage = at;
  }
  if (state.lastDamage !== undefined && at - state.lastDamage <= settings.cooldownSeconds * 2) {
    const beams = incomingBeams(w, ship, { from: at - settings.cooldownSeconds * 2, at });
    alert("damage", "damage", 1 + Math.floor(state.episodeLoss / Math.max(1, state.episodeHP * settings.damageFraction)),
      true, { episodeHpLoss: state.episodeLoss, lastDamageAt: state.lastDamageEvidenceAt ?? state.lastDamage,
        ...(beams ? { incomingBeams: beams } : {}) });
  }
  for (const type of Object.keys(types)) {
    if (state.types?.[type] > 0 && types[type] === 0 &&
        ship.inventory.some(m => m.type === type && state.hp?.[m.id] > 0 && m.hp <= 0)) {
      state.lost ||= {};
      state.lost[type] = at;
    }
    if (types[type] > 0 && state.lost) delete state.lost[type];
    if (state.lost?.[type] !== undefined)
      alert(`capability:${type}`, "capability-lost", 2, true, { moduleType: type, lostAt: state.lost[type] });
  }
  if (ship.flightProgress?.status === "failed")
    alert(`flight:${ship.flightRevision || 0}`, "flight-failed", 2, true, { status: "failed" });
  const cargo = S.carriedRelics(w, ship).map(r => r.moduleId).sort().join(",");
  if (state.cargo !== undefined && state.cargo !== cargo) {
    const current = cargo.split(",").filter(Boolean);
    // Exclude only the exact slots that this hull scored since its last monitor pass.
    const prior = state.cargo.split(",").filter(id => id && (current.includes(id) || !(w.events || []).some(e =>
      e.type === "relic-extracted" && e.side === ship.side && e.shipId === ship.id && e.moduleId === id &&
      (e.at ?? e.time) >= state.observedAt && (e.at ?? e.time) <= at)));
    if (prior.join(",") !== cargo) {
      state.cargoRevision = (state.cargoRevision ?? 0) + 1;
      alert("cargo", "cargo", prior.length > current.length ? 2 : 1,
        true, { carrying: !!cargo, previousCarrying: prior.length > 0, count: current.length, previousCount: prior.length });
    }
  }
  const dangers = surfaceDangers(w, S, ship, at, state.active);
  const navigation = dangers.filter(row => !S.surfaceWaived?.(w, ship, row.bodyId, at))
    .map(({ stoppingDistance, latencyMargin, severity, ...row }) => row);
  for (const { bodyId, clearance, closingSpeed, stoppingDistance, latencyMargin, severity } of dangers) {
    const waived = S.surfaceWaived?.(w, ship, bodyId, at);
    alert(`navigation:${bodyId}`, "navigation-danger", severity, !waived,
      { bodyId, clearance, closingSpeed, stoppingDistance, latencyMargin,
        ...(waived ? { avoidanceWaived: true } : {}),
        basis: "Projected surface crossing within the warning horizon; rated radial braking distance plus two-second actuation margin. Not a full trajectory forecast." });
  }
  const p = settings.proximity;
  if (p) for (const contact of Object.values(Fleet.contactsOf(ship) || {})) {
    if (contact.layer !== S.Space.layer(ship) || contact.kind === "friendly" ||
        !["x", "y", "vx", "vy", "epoch"].every(k => Number.isFinite(contact[k]))) continue;
    const age = at - contact.epoch;
    if (age < 0 || age > p.maxAge) continue;
    const approach = closest(contact.x + contact.vx * age - ship.x, contact.y + contact.vy * age - ship.y,
      contact.vx - ship.vx, contact.vy - ship.vy, p.horizon);
    const sigma = Math.max(0, contact.positionSigma || 0) +
      Math.max(0, contact.velocitySigma || 0) * (age + approach.time);
    const id = `proximity:${contact.id}`, limit = p.range * (state.active[id] ? 1.2 : 1);
    if (approach.distance - sigma <= limit)
      alert(id, "threat-proximity", approach.distance + sigma <= p.range ? 2 : 1, false,
        { contactId: contact.id, epoch: contact.epoch, age, closestApproach: approach.distance, secondsToClosest: approach.time,
          positionSigma: sigma, basis: "Received constant-velocity estimate and uncertainty, not enemy truth." });
  }
  const active = {};
  for (const condition of conditions) {
    const old = state.active[condition.id];
    active[condition.id] = { severity: condition.severity };
    if (!old || condition.severity > old.severity) {
      const prior = state.pending[condition.id];
      const notified = state.dispatched[condition.id];
      state.pending[condition.id] = { ...condition, bypassCooldown: condition.core &&
        (!notified || condition.severity > notified.severity || at - notified.time >= settings.cooldownSeconds),
        detectedAt: prior?.detectedAt ?? condition.detectedAt };
      S.record(w, "captain-alert", { side: ship.side, shipId: ship.id, alert: condition,
        ...(at !== w.time ? { at, time: at } : {}) });
    } else if (state.pending[condition.id]) state.pending[condition.id].detail = condition.detail;
  }
  for (const [id, pending] of Object.entries(state.pending)) if (!active[id]) pending.active = false;
  state.active = active; state.hp = hp; state.types = types; state.cargo = cargo;
  if (hardwareChanged) hardwareReads.set(state, { hp, ids: ship.inventory.map(m => m.id) });
  state.observedAt = at;
  const alerts = Object.values(state.pending);
  const urgent = alerts.some(a => a.active && a.bypassCooldown) ||
    alerts.some(a => a.active) && (state.lastDispatch === null || at - state.lastDispatch >= settings.cooldownSeconds);
  let consumed;
  return { alerts, urgent, navigation, hardwareEdited, cargoRevision: state.cargoRevision ?? 0, consume() {
    consumed = { dispatched: { ...state.dispatched }, lastDispatch: state.lastDispatch };
    for (const a of alerts) state.dispatched[a.id] = { severity: a.severity, time: at };
    if (alerts.length) state.lastDispatch = at;
    state.pending = {};
    for (const [id, value] of Object.entries(state.dispatched))
      if (!active[id] && at - value.time >= settings.cooldownSeconds) delete state.dispatched[id];
  }, restore() {
    if (consumed) {
      state.dispatched = consumed.dispatched; state.lastDispatch = consumed.lastDispatch;
      consumed = undefined;
    }
    for (const alert of alerts) {
      const pending = state.pending[alert.id];
      if (!pending || pending.severity <= alert.severity) state.pending[alert.id] = { ...alert };
    }
  } };
}
function admitHardware(ship, at, { newReceiver = false } = {}) {
  if (newReceiver) {
    ship.captainReview ||= {};
    ship.captainReview.reactions ||= { active: {}, pending: {}, dispatched: {}, lastDispatch: null,
      hp: {}, damageSince: at, hpLoss: 0 };
  }
  const state = ship.captainReview?.reactions;
  if (!state?.hp) return;
  hardwareReads.delete(state);
  const ids = new Set(ship.inventory.map(m => m.id));
  state.carriedHistory = Object.fromEntries(Object.entries(state.carriedHistory || {}).filter(([id]) => ids.has(id)));
  for (const id of Object.keys(state.hp)) if (!ids.has(id)) delete state.hp[id];
  for (const m of ship.inventory) if (!Object.hasOwn(state.hp, m.id)) {
    if (m.maxHp > m.hp) state.carriedHistory[m.id] = {
      moduleId: m.id, hpLostBeforeAdmission: m.maxHp - m.hp, admittedAt: at };
    state.hp[m.id] = m.hp;
  }
}
module.exports = { defaults, valid, issues, monitor, admitHardware, surfaceDangers, reportThreat, incomingBeams, latestBeamAt, noteIncomingLight, LIGHT_RETENTION };
