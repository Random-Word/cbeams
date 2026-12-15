"use strict";
const Schema = require("./squadron-schema.js");
const Commands = require("./play-commands-core.js");
const Fleet = require("./fleet-intelligence.js");
const Bubbles = require("./fleet-contact-bubbles.js");
const Formation = require("./system-formation.js");
const Targeting = require("./contact-targeting.js");

const { FORMAT } = Schema;
const DEG = Math.PI / 180, EXCHANGE = .5, EPS = 1e-8;
const KEEP = Symbol("keep current directive");
const SYSTEMS = ["sensor", "deceiver", "laser", "shield"];
const MODULES = ["drive", ...SYSTEMS, "warhead", "capture"];
const CUSTOM_FLIGHTS = new Set(["waypoint", "intercept", "coast", "escape", "translate", "capture"]);
const BLOCK_LOG = "squadron-block-log", BLOCK_ERROR = "squadron-block-error";
const ESCALATION_COOLDOWN = 60, BLOCKED_SALVO_SECONDS = 5;
const TIMED_SYSTEMS = { sensor: "squadronPing", deceiver: "squadronJam" };
const TIMED_SYSTEM_ENTRIES = Object.entries(TIMED_SYSTEMS);
const alive = ship => ship?.alive && ship.inventory.some(m => m.hp > 0);
const has = (ship, type) => ship.inventory.some(m => m.type === type && m.hp > 0);
const layer = value => value?.layer ?? 0;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const bearing = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const ownShip = (w, side, id) => w.ships.find(s => s.id === id && s.side === side && alive(s));
const ownEntry = (record, key) => record && Object.hasOwn(record, key) ? record[key] : undefined;
const ownSet = (record, key, value) =>
  Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });
const pick = (record, fields) => Object.fromEntries(fields.filter(key => record?.[key] !== undefined).map(key => [key, record[key]]));
const initialRuntime = () => ({ issued: {}, manual: {}, memberStatus: {}, recentEvents: [], hulls: {}, lost: 0,
  withdrawals: {}, interceptCommits: {}, pings: {} });

function restore(w) {
  if (w.squadrons && (w.squadrons.format !== FORMAT || !Array.isArray(w.squadrons.items)))
    throw Object.assign(new Error("Unsupported squadron save format."), { code: "SAVE_SQUADRON_SCHEMA", status: 409 });
}
function event(sq, at, type, fields) {
  const rows = sq.runtime.recentEvents;
  rows.push({ at, type, ...fields });
  if (rows.length > 16) rows.shift();
}
function setPhase(sq, phase, at) {
  if (sq.activePhase === phase) return;
  sq.activePhase = phase;
  sq.phaseEnteredAt = at;
  sq.runtime.lastReviewAt = null;
  delete sq.runtime.acquiredObjective;
  delete sq.runtime.salvoBlockedSince;
  event(sq, at, "phase-changed", { phase });
}
function clearEscalationHold(sq, at) {
  if (!sq.runtime.escalationHold) return;
  delete sq.runtime.escalationHold;
  delete sq.runtime.salvoBlockedSince;
  sq.runtime.lastReviewAt = null;
  event(sq, at, "escalation-cleared");
}
function retainMembers(sq, members) {
  const ids = new Set(members.map(row => row.shipId));
  const runtime = { ...sq.runtime };
  for (const key of ["issued", "manual", "memberStatus", "hulls", "withdrawals", "pings", "interceptCommits"])
    runtime[key] = Object.fromEntries(Object.entries(runtime[key]).filter(([id]) => ids.has(id)));
  const pendingDirectives = sq.pendingDirectives.flatMap(row => {
    if (!ids.has(row.shipId)) return [];
    const station = row.fields.flight?.value;
    if (station?.mode !== "station" || ids.has(station.shipId)) return [row];
    const { flight, ...fields } = row.fields;
    const [remaining] = Object.values(fields);
    return remaining ? [{ ...row, fields, blockType: remaining.blockType }] : [];
  });
  return { ...sq, members, leaderId: ids.has(sq.leaderId) ? sq.leaderId : Schema.chooseLeader(members),
    runtime, pendingDirectives };
}
function customKey(block, index, blocks) {
  if (block.id) return block.id;
  let key = `custom[${index}]`;
  while (blocks.some(row => row.id === key)) key = `@${key}`;
  return key;
}
function compileBlocks(compileSquadronBlock, blocks, path, input, patch = false) {
  const compile = (block, field) => {
    if (block.type !== "custom" || patch && block.params?.source === undefined) return;
    try {
      if (!compileSquadronBlock) throw new Error("Custom squadron blocks are unavailable in this host.");
      compileSquadronBlock(block.params.source);
    }
    catch (cause) { throw Object.assign(new Error(cause.message), { path: `${path}.${field}.params.source` }); }
  };
  if (input?.extraBlocks) input.extraBlocks.forEach((block, i) => compile(block, `extraBlocks[${i}]`));
  blocks.forEach((block, i) => compile(block, `${patch ? "patchBlocks" : "blocks"}[${i}]`));
}
function reconcileCustomRuntime(sq, blocks) {
  const prior = new Map(), next = new Map();
  for (const [rows, map] of [[sq.blocks, prior], [blocks, next]])
    rows.forEach((b, i) => { if (b.type === "custom") map.set(customKey(b, i, rows), b); });
  for (const field of ["customState", "customErrors", "customErrorSignatures", "customSalvoRetryAt"]) {
    const stored = sq.runtime[field];
    if (stored) sq.runtime[field] = Object.fromEntries(Object.entries(stored).filter(([key]) => {
      const before = prior.get(key), after = next.get(key);
      return before && after && (field === "customState" ?
        before.id === after.id && (after.id || before.params.source === after.params.source) : sameValue(before, after));
    }));
  }
}
function admit(compileSquadronBlock, table, w, side, raw, path) {
  const { kind, reassign, createId, ...input } = Schema.validateMutation(raw);
  const reject = (field, message) => { throw Object.assign(new Error(message), { path: `${path}.${field}` }); };
  if (createId !== undefined && (input.id !== undefined ||
      !new RegExp(`^${side}-squadron-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$`).test(createId) ||
      table.items.some(sq => sq.id === createId)))
    reject("createId", "Choose a new own squadron ID or omit createId for automatic allocation.");
  const index = input.id === undefined ? -1 : table.items.findIndex(sq => sq.side === side && sq.id === input.id);
  const previous = table.items[index];
  if (kind !== "upsert" || input.id !== undefined) {
    if (!previous) throw Object.assign(new Error("Choose an existing own squadron ID; omit id to create one."), { path: "mutation.id" });
    if (kind === "remove") { table.items.splice(index, 1); return; }
    if (kind === "set-phase") {
      if (!previous.phases.some(row => row.id === input.phase))
        throw Object.assign(new Error("Choose a defined squadron phase."), { path: "mutation.phase" });
      const sq = { ...previous, runtime: { ...previous.runtime, recentEvents: [...previous.runtime.recentEvents] } };
      setPhase(sq, input.phase, w.time);
      clearEscalationHold(sq, w.time);
      table.items[index] = sq;
      return;
    }
  }
  const ships = w.ships.filter(s => s.side === side && alive(s));
  const config = Schema.normalizeSquadron(input, { ships, previous });
  compileBlocks(compileSquadronBlock, config.blocks, path, input);
  const members = new Set(config.members.map(m => m.shipId));
  const rebased = config.members.filter(m => !ships.some(s => s.id === m.shipId));
  if (rebased.length) reject("members", "Every squadron member must be a surviving own hull.");
  const { objective } = config;
  if (objective?.kind === "body" && !w.bodies.some(b => b.id === objective.bodyId))
    reject("objective.bodyId", "Choose a public body.");
  if (objective?.kind === "friendly" && !ships.some(s => s.id === objective.shipId))
    reject("objective.shipId", "Choose a surviving own hull.");
  for (const other of table.items) {
    if (other === previous || other.side !== side || !other.members.some(m => members.has(m.shipId))) continue;
    if (!reassign) reject("members", "A member already belongs to a squadron. Remove it first or set reassign:true.");
  }
  if (!previous && table.items.filter(row => row.side === side).length >= 64) reject("id", "Remove an own squadron before creating another.");
  let sq;
  if (previous) {
    sq = retainMembers(previous, config.members);
    sq.runtime.recentEvents = [...sq.runtime.recentEvents];
    setPhase(sq, config.activePhase, w.time);
    if (!sameValue(sq.objective, config.objective)) {
      delete sq.runtime.objectiveMissing;
      delete sq.runtime.acquiredObjective;
    }
    reconcileCustomRuntime(sq, config.blocks);
    Object.assign(sq, config);
    clearEscalationHold(sq, w.time);
    if (!sq.enabled) sq.pendingDirectives = [];
    sq.runtime.lastReviewAt = null;
    table.items[index] = sq;
  } else {
    const serial = table.nextBySide[side] ?? 1;
    if (!createId) table.nextBySide[side] = serial + 1;
    table.nextId++;
    sq = { ...config, id: createId ?? `${side}-squadron-${serial}`, side, phaseEnteredAt: w.time,
      runtime: initialRuntime(), pendingDirectives: [] };
    table.items.push(sq);
  }
  if (reassign) table.items = table.items.flatMap(other => {
    if (other === sq || other.side !== side) return [other];
    const kept = other.members.filter(m => !members.has(m.shipId));
    if (kept.length === other.members.length) return [other];
    return kept.length ? [retainMembers(other, kept)] : [];
  });
  for (const member of sq.members) sq.runtime.hulls[member.shipId] ||= hullSample(ships.find(s => s.id === member.shipId));
}
function prepareMutations(compileSquadronBlock, w, side, mutations) {
  const errors = [];
  const table = { format: FORMAT, nextId: w.squadrons?.nextId ?? 1, nextBySide: { ...w.squadrons?.nextBySide },
    items: [...(w.squadrons?.items ?? [])] };
  if (!Array.isArray(mutations) || mutations.length > 16)
    return { ok: false, errors: [{ code: "SQUADRON_MUTATION", path: "squadrons", message: "Supply at most 16 squadron mutations.", recovery: "Submit an array of squadron mutations." }] };
  for (const [i, raw] of mutations.entries()) {
    const path = `squadrons[${i}]`;
    try { admit(compileSquadronBlock, table, w, side, raw, path); }
    catch (error) {
      if (!error.path) throw error;
      errors.push({ code: "SQUADRON_MUTATION", path: error.path.startsWith(path) ? error.path :
        `${path}${error.path.replace(/^(mutation|squadron)/, "")}`, message: error.message,
      recovery: "Correct this own squadron mutation; no squadron changes were applied." });
      break;
    }
  }
  return { ok: !errors.length, errors, ...(errors.length ? {} : { table }) };
}
function validateMutations(compileSquadronBlock, w, side, mutations, { preview = false } = {}) {
  const { ok, errors, table } = prepareMutations(compileSquadronBlock, w, side, mutations);
  return { ok, errors, ...(preview && ok ? { table } : {}) };
}
function planningWorld(observation) {
  const { side, time, bodies } = observation;
  return { time, bodies, ships: observation.own.map(ship => ({ ...ship, side })),
    squadrons: { items: (observation.squadrons || []).map(sq => ({ ...sq, side,
      phaseEnteredAt: sq.status?.phaseEnteredAt ?? time, runtime: initialRuntime(), pendingDirectives: [] })) } };
}
function installMutations(w, mutations, table) {
  if (mutations.length) w.squadrons = table;
}
function applyMutations(compileSquadronBlock, w, side, mutations) {
  const { ok, errors, table } = prepareMutations(compileSquadronBlock, w, side, mutations);
  if (!ok) throw Object.assign(new Error(errors[0].message), { code: "INVALID_COMMAND", status: 400, issues: errors });
  installMutations(w, mutations, table);
}

function link(w, leader, ship) {
  if (leader === ship) return true;
  const group = w.contactBubbles && Bubbles.groupFor(w.contactBubbles, leader.id);
  return layer(leader) === layer(ship) && !!group && group === Bubbles.groupFor(w.contactBubbles, ship.id);
}
function eligible(contact, at, includeCargo = false) {
  const observed = Targeting.evidenceEpoch(contact);
  return !contact.allied && !contact.authenticated && !contact.mergedInto && !contact.supersededBy &&
    (includeCargo || contact.kind !== "cargo") && Number.isFinite(observed) && observed <= at &&
    (contact.deliveredAt ?? contact.provenance?.arrivedAt ?? observed) <= at &&
    (contact.stateEpoch ?? contact.epoch ?? observed) <= at && !Targeting.expired(contact, at);
}
function address(target) {
  return target.origin?.observerId != null && target.origin?.trackId != null ?
    `fleet:${Targeting.encodePair(target.origin.observerId, target.origin.trackId)}` : target.id;
}
function resolve(ship, id, contacts, at) {
  if (!id) return;
  const alias = Fleet.contactAliasesOf(ship)?.[id];
  if (Array.isArray(alias)) return;
  return Targeting.resolve(ship, alias ?? id, contacts, at);
}
function pose(target, at) {
  if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) return null;
  const vx = target.vx ?? 0, vy = target.vy ?? 0, dt = at - (target.stateEpoch ?? target.epoch ?? at);
  return { x: target.x + vx * dt, y: target.y + vy * dt, vx, vy, layer: layer(target) };
}
function nearest(rows, score) {
  let best, low = Infinity;
  for (const row of rows) { const n = score(row); if (n < low) { best = row; low = n; } }
  return best;
}
function direction(ship, target, at) {
  if (!target || layer(target) !== layer(ship)) return null;
  const p = pose(target, at);
  return p ? bearing(ship, p) : Number.isFinite(target.bearing) ? target.bearing : null;
}
function distanceTo(ship, target, at) {
  const p = pose(target, at);
  return p && layer(ship) === layer(p) ? distance(ship, p) : Infinity;
}
function publicObjective(w, S, sq, leader, at) {
  const obj = sq.objective;
  if (obj?.kind === "body") return { ...S.bodyPose(w.bodies, obj.bodyId, at), layer: 0 };
  if (obj?.kind === "friendly") return ownShip(w, sq.side, obj.shipId);
  if (obj?.kind === "point") return { ...obj, vx: 0, vy: 0, layer: obj.layer ?? layer(leader) };
}
function rank(contacts, anchor, at, policy) {
  return nearest(contacts, target => {
    const range = distanceTo(anchor, target, at);
    if (!Number.isFinite(range) || policy === "nearest") return range;
    const p = pose(target, at);
    const closing = range ? ((anchor.vx - p.vx) * (p.x - anchor.x) + (anchor.vy - p.vy) * (p.y - anchor.y)) / range : 0;
    if (policy === "time-to-impact") return closing > 0 ? range / closing : range + 1e8;
    return range / (1 + Math.max(0, closing) / 100);
  });
}
function hullSample(ship) {
  return { hp: Object.fromEntries(ship.inventory.map(m => [m.id, m.hp])), carrying: false, damage: 0 };
}
function monitor(w, S, sq, ships, at) {
  let picked = false, carrying = false, underFire = false;
  for (const ship of ships) {
    const row = sq.runtime.hulls[ship.id] ||= hullSample(ship);
    let before = 0, lost = 0, shields = 0, charge = 0, cargo = false, capture = false;
    for (const m of ship.inventory) {
      const hp = row.hp[m.id] ?? m.hp;
      before += hp;
      lost += Math.max(0, hp - m.hp);
      row.hp[m.id] = m.hp;
      if (m.hp > 0 && m.type === "shield") { shields++; charge += m.shieldCharge ?? S.SENSOR.shieldCapacity; }
      if (m.hp > 0 && m.type === "capture") {
        capture = true;
        cargo ||= !!m.cargo;
      }
    }
    for (const id in row.hp) if (!ship.inventory.some(m => m.id === id)) delete row.hp[id];
    if (lost > 0) {
      row.damage = 1 - (1 - row.damage) * (1 - lost / Math.max(before, 1));
      row.damagedAt = at;
    }
    row.shield = shields ? charge / (shields * S.SENSOR.shieldCapacity) : null;
    underFire ||= at - (row.damagedAt ?? -Infinity) <= sq.reviewSeconds;
    if (capture && !cargo) cargo = S.relics(w).some(relic => relic.kind === "carried" &&
      ship.inventory.some(m => m.type === "capture" && m.hp > 0 && m.id === relic.moduleId));
    if (cargo && !row.carrying) { picked = true; event(sq, at, "relic-picked-up", { shipId: ship.id }); }
    row.carrying = cargo;
    carrying ||= cargo;
  }
  return { picked, carrying, underFire };
}
function inbound(sq, w, at, withinSeconds) {
  const salvo = sq.runtime.salvo;
  if (!salvo) return false;
  return salvo.strikerIds.some(id => {
    const arrives = salvo.arrivals[id], ship = ownShip(w, sq.side, id);
    return ship && at >= arrives - withinSeconds && at <= arrives + 2 + EPS &&
      Commands.captainFlightLocked(ship, at) && (ship.flightRevision ?? 0) === sq.runtime.issued[id]?.salvoRevision;
  });
}
function gate(when, c) {
  const { at, sq, target, leader, w } = c, salvo = sq.runtime.salvo;
  switch (when.type) {
    case "always": return true;
    case "target-acquired": return !!target && (when.maxSigmaKm === undefined || target.positionSigma <= when.maxSigmaKm);
    case "salvo-launched": return !!salvo && at >= salvo.launchedAt && at <= salvo.arriveAt + (when.withinSeconds ?? 2);
    case "salvo-terminal": return inbound(sq, w, at, when.withinSeconds ?? 15);
    case "threat-within-km": return c.contacts.some(row => distanceTo(leader, row, at) <= (when.radiusKm ?? 3000));
    case "under-fire": return c.underFire;
    case "relic-picked-up": return c.carrying;
    case "member-lost": return sq.runtime.lost >= (when.minLost ?? 1);
    case "phase-elapsed": return at - sq.phaseEnteredAt + EPS >= (when.seconds ?? 0);
    default: return false;
  }
}
function bodyNear(c, point) {
  if (layer(point) !== 0) return null;
  return nearest(c.bodies, row => distance(row, point) - row.radius);
}
function clearPoint(c, projectile, p, from) {
  if (layer(projectile) !== 0) return p;
  for (const body of c.bodies) {
    const clearance = body.radius + (projectile.radius ?? 0) + 10;
    if (distance(p, body) >= clearance) continue;
    const a = distance(p, body) > 1e-6 ? bearing(body, p) : bearing(body, from);
    p = { ...p, x: body.x + clearance * Math.cos(a), y: body.y + clearance * Math.sin(a) };
  }
  return p;
}
function waypoint(c, ship, point, params, cold = false) {
  const { positionTolerance = 150, velocityTolerance = 4 } = params;
  const p = clearPoint(c, ship, point, ship);
  if (distance(p, ship) <= positionTolerance && Math.hypot(ship.vx - p.vx, ship.vy - p.vy) <= velocityTolerance)
    return cold ? { mode: "coast" } : oldWaypoint(ship) ? KEEP : null;
  const old = ship.flight?.mode === "waypoint" ? ship.flight : null;
  if (old && distance(p, pose({ ...old.point, epoch: old.startedAt }, c.at)) <= positionTolerance &&
      Math.hypot(p.vx - (old.point.vx ?? 0), p.vy - (old.point.vy ?? 0)) <= velocityTolerance) return KEEP;
  return { mode: "waypoint", point: p, positionTolerance, velocityTolerance, ...(params.emergency && { emergencyPower: true }) };
}
const oldWaypoint = ship => ship.flight?.mode === "waypoint";
function geometry(block, c, members, offer) {
  const p = block.params, { sq, leader, at } = c;
  if (block.type === "screen-formation") {
    const anchor = c.ships.find(s => c.roles.get(s.id) === p.anchorRole) ?? leader;
    const body = p.frame === "body-normal" && bodyNear(c, anchor);
    const frame = (p.frame === "threat-facing" ? direction(anchor, c.target, at) :
      p.frame === "velocity" ? Math.atan2(anchor.vy, anchor.vx) :
        body ? bearing(body, anchor) : 0) ?? 0;
    const slots = members.filter(s => s !== anchor && layer(s) === layer(anchor));
    const offsets = Formation.offsets(slots.length + 1, p.pattern === "flank" || p.pattern === "arc" ? "line" : p.pattern, p.spacingKm);
    for (const [i, ship] of slots.entries()) {
      const slot = offsets[i + 1];
      const theta = p.pattern === "arc" ? slot.lateral / Math.max(p.spacingKm, p.standoffKm, 1) : 0;
      const offset = Formation.rotate(p.pattern === "arc" ?
        { forward: p.standoffKm * Math.cos(theta), lateral: p.standoffKm * Math.sin(theta) } :
        { forward: slot.forward + (p.pattern === "flank" ? 0 : p.standoffKm),
          lateral: slot.lateral + (p.pattern === "flank" ? Math.sign(slot.lateral) * p.standoffKm : 0) }, frame + p.angleOffsetDeg * DEG);
      const clear = clearPoint(c, ship, { x: anchor.x + offset.x, y: anchor.y + offset.y }, anchor);
      const flight = ship.flight;
      offset.x = clear.x - anchor.x; offset.y = clear.y - anchor.y;
      offer(ship, "flight", flight.mode === "station" && flight.shipId === anchor.id && distance(flight.offset, offset) <= p.positionTolerance ?
        KEEP : { mode: "station", shipId: anchor.id, offset,
        positionTolerance: p.positionTolerance, velocityTolerance: p.velocityTolerance });
    }
    return;
  }
  const isLoiter = block.type === "loiter-stage";
  const anchor = isLoiter ? c.objective ?? c.targetPose ?? leader : c.targetPose ?? c.objective ?? leader;
  const a = p.baseBearingDeg === null ? bearing(anchor, leader) : p.baseBearingDeg * DEG;
  for (const [i, ship] of members.entries()) {
    if (layer(ship) !== layer(anchor)) continue;
    const damaged = at - (sq.runtime.hulls[ship.id].damagedAt ?? -Infinity) <= sq.reviewSeconds;
    const radius = !isLoiter && (damaged || distance(ship, anchor) < p.minStandoffKm) ?
      Math.max(p.standoffKm, p.minStandoffKm) + p.positionTolerance : p.standoffKm;
    const theta = a + i * p.spreadDeg * DEG;
    offer(ship, "flight", waypoint(c, ship, { x: anchor.x + radius * Math.cos(theta), y: anchor.y + radius * Math.sin(theta),
      vx: anchor.vx ?? 0, vy: anchor.vy ?? 0, layer: layer(ship) }, p, isLoiter));
  }
}
function withdraw(block, c, members, offer) {
  const p = block.params, { sq, at } = c;
  const state = sq.runtime.withdrawals;
  const trigger = ship => {
    const row = sq.runtime.hulls[ship.id];
    return p.onDamageFraction > 0 && row.damage >= p.onDamageFraction && at - row.damagedAt <= sq.reviewSeconds ||
      p.onShieldFraction > 0 && row.shield !== null && row.shield <= p.onShieldFraction ||
      p.onLostMembers > 0 && sq.runtime.lost - (state[ship.id]?.lost ?? 0) >= p.onLostMembers ||
      p.onThreatRangeKm > 0 && c.contacts.some(row => distanceTo(ship, row, at) <= p.onThreatRangeKm);
  };
  const squadron = p.scope === "squadron" && c.ships.some(trigger);
  for (const ship of members) {
    const row = state[ship.id] ||= { lost: 0 };
    if (squadron || p.scope === "member" && trigger(ship)) {
      row.lost = sq.runtime.lost;
      row.quietAt = null;
      if (!row.point) {
        const from = pose(rank(c.contacts, ship, at, "nearest"), at) ?? bodyNear(c, ship) ?? { x: 0, y: 0 };
        const a = bearing(from, ship);
        row.point = { x: ship.x + p.distanceKm * Math.cos(a), y: ship.y + p.distanceKm * Math.sin(a), vx: 0, vy: 0, layer: layer(ship) };
        event(sq, at, "withdrawal-started", { shipId: ship.id });
      }
    } else if (row.point && at - (row.quietAt ??= at) >= p.returnAfterQuietSeconds) {
      delete row.point;
      sq.runtime.hulls[ship.id].damage = 0;
      (c.releasedFlights ||= new Map()).set(ship.id, block.type);
      event(sq, at, "withdrawal-ended", { shipId: ship.id });
    }
    if (row.point) offer(ship, "flight", waypoint(c, ship, row.point, p, true));
  }
}
function targetOrder(ship, target, c, value) {
  const heading = direction(ship, target, c.at);
  return { ...value, ...(heading !== null ? { heading } : {}),
    ...(target && { mode: "track", targetId: address(target) }) };
}
function sensing(block, c, members, offer) {
  const { at, sq, w } = c, p = block.params;
  const terminal = block.type === "cued-terminal-ping" && inbound(sq, w, at, p.withinSeconds);
  const target = terminal ? c.salvoTarget : c.target;
  for (const ship of members) {
    if (!has(ship, "sensor")) continue;
    if (block.type === "passive-triangulate") {
      // A bearing-only cue is measured from one receiver, not from every
      // station in the array. Keep the baseline listening until it fixes range.
      const fresh = p.preferNarrow && target?.kind === "track" && direction(ship, target, at) !== null &&
        at - Targeting.evidenceEpoch(target) <= p.staleSeconds;
      offer(ship, "sensor", fresh ? targetOrder(ship, target, c, { width: p.trackWidthDeg * DEG, active: false, schedule: null }) :
        { mode: "auto", targetId: null, width: p.wideWidthDeg * DEG, focusWidth: p.wideWidthDeg * DEG, active: false, schedule: null });
      continue;
    }
    const state = (sq.runtime.pings[ship.id] ||= {})[block.id ?? c.blockIndex] ||= {};
    const cue = target && (terminal || p.activeRangeKm > 0 && distanceTo(ship, target, at) <= p.activeRangeKm);
    const key = cue ? `${address(target)}:${terminal ? sq.runtime.salvo.launchedAt : "range"}` : null;
    if (key !== state.key) { state.key = key; state.endsAt = key === null ? null : at + p.pingSeconds; }
    if (cue && at < state.endsAt - EPS)
      offer(ship, "sensor", targetOrder(ship, target, c, { width: p.trackWidthDeg * DEG, active: true, schedule: null }),
        { expiresAt: state.endsAt });
    else
      offer(ship, "sensor", { ...ship.squadronPing?.resume, active: false, schedule: null }, { priority: -1 });
  }
}
function ew(block, c, members, offer) {
  const { at, sq } = c, p = block.params, salvo = sq.runtime.salvo;
  const target = p.trigger === "on-salvo-launch" ? c.salvoTarget : c.target;
  for (const ship of members) {
    if (!has(ship, "deceiver")) continue;
    const active = target && (p.trigger === "always" || p.trigger === "on-incoming-fire" && c.underFire ||
      p.trigger === "on-threat-range" && distanceTo(ship, target, at) <= p.rangeKm ||
      p.trigger === "on-salvo-launch" && salvo && at >= salvo.launchedAt && at < salvo.arriveAt + p.postArrivalSeconds);
    const idle = { effect: p.cloakWhenIdle ? "conceal" : "none", mode: "fixed", targetId: null, enabled: p.cloakWhenIdle,
      ...(p.cloakWhenIdle && { allocation: "cloak-vessel", concealBands: null, projectBands: null }), signalTargetId: "self", schedule: null };
    if (active && direction(ship, target, at) !== null)
      offer(ship, "deceiver", targetOrder(ship, target, c,
        { effect: "jam", enabled: true, signalTargetId: "self", width: p.widthDeg * DEG, schedule: null }),
      p.trigger === "on-salvo-launch" ? { expiresAt: salvo.arriveAt + p.postArrivalSeconds, resume: idle } : undefined);
    else offer(ship, "deceiver", idle);
  }
}
function ewScreen(block, c, members, offer) {
  const { at, sq, roles, ships, leader } = c, p = block.params, salvo = sq.runtime.salvo;
  const target = p.trigger === "on-salvo-launch" ? c.salvoTarget : c.target;
  const incoming = p.trigger === "on-incoming-fire" && c.w.incomingLight?.[leader.id]?.some(row =>
    row.at <= at && at - row.at <= sq.reviewSeconds);
  const idle = { effect: "none", mode: "fixed", targetId: null, enabled: false,
    signalTargetId: "self", concealBands: null, projectBands: null, schedule: null };
  for (const ship of members) {
    if (!has(ship, "deceiver")) continue;
    const heading = direction(ship, target, at);
    const active = heading !== null && (p.trigger === "always" ||
      p.trigger === "on-threat-range" && distanceTo(ship, target, at) <= p.rangeKm ||
      incoming ||
      p.trigger === "on-salvo-launch" && salvo && at >= salvo.launchedAt && at < salvo.arriveAt);
    if (!active) { offer(ship, "deceiver", idle); continue; }
    const project = p.mode === "project-phantom", displace = p.mode === "displace-ally";
    const allies = ships.filter(s => layer(s) === layer(ship));
    const protect = allies.find(s => roles.get(s.id) === p.protectRole) ??
      allies.find(s => roles.get(s.id) === "lead") ?? allies.find(s => roles.get(s.id) === "carrier") ??
      allies.find(s => roles.get(s.id) !== "jammer");
    if (!project && !protect) { offer(ship, "deceiver", idle); continue; }
    const offset = p.bearingOffsetDeg;
    const bearingOffset = (project && Math.abs(offset) < 1 ? (offset < 0 ? -1 : 1) : offset) * DEG;
    const targetId = address(target) || null;
    offer(ship, "deceiver", { ...idle, heading, mode: targetId ? "track" : "fixed", targetId,
      width: p.widthDeg * DEG, enabled: true, signalTargetId: project ? "self" : protect.id,
      ...(project ? { effect: "project", bearingOffset, projectBands: p.projectBands } :
        displace ? { effect: "displace", bearingOffset } :
          { effect: "conceal", allocation: p.mode === "hide-identity" ? "hide-identity" : "cloak-vessel" }) },
      p.trigger === "on-salvo-launch" ? { expiresAt: salvo.arriveAt, resume: idle } : undefined);
  }
}
function focusFire(block, c, members, offer) {
  const p = block.params;
  for (const ship of members) {
    const target = p.targetPolicy === "objective" ? c.target : rank(c.contacts, ship, c.at, p.targetPolicy);
    const laser = has(ship, "laser");
    if (laser) offer(ship, "laser", { enabled: !p.holdFire, firePolicy: "standard",
      mode: target ? "track" : "auto", targetId: target ? address(target) : null });
    if (!has(ship, "shield")) continue;
    const strategy = p.shieldMode === "auto" ? laser ? "sync-open" : "steady" : p.shieldMode;
    offer(ship, "shield", targetOrder(ship, target, c, { mode: "fixed", targetId: null, enabled: true,
      strategy, ...((strategy === "sync-open" || strategy === "sync-closed") && { syncSystem: "laser", syncGroupId: null }) }));
  }
}
function intercept(block, c, members, offer) {
  const p = block.params, { sq, at, contacts } = c, anchor = c.objective ?? c.leader;
  const commits = sq.runtime.interceptCommits;
  const targets = contacts.filter(row => distanceTo(anchor, row, at) <= p.defenseRadiusKm);
  const best = rank(targets, anchor, at, "threat-utility");
  let used = 0;
  const offerContact = (ship, target) => offer(ship, "flight", { mode: "intercept", contactId: address(target) });
  for (const ship of members) {
    const target = resolve(c.leader, commits[ship.id], contacts, at);
    if (!target || layer(target) !== layer(ship) || distanceTo(anchor, target, at) > p.releaseRadiusKm ||
        used >= p.maxCommit || flightBlocked(c.S, sq, ship, at)) {
      if (commits[ship.id]) (c.releasedFlights ||= new Map()).set(ship.id, block.type);
      delete commits[ship.id];
      continue;
    }
    used++;
    offerContact(ship, target);
  }
  for (const ship of members) {
    if (!best || used >= p.maxCommit) break;
    if (commits[ship.id] || flightBlocked(c.S, sq, ship, at) || layer(ship) !== layer(best) || !has(ship, "drive")) continue;
    commits[ship.id] = address(best);
    used++;
    offerContact(ship, best);
  }
}
function capture(block, c, members, offer) {
  const { sq, w, S, at, roles } = c, p = block.params;
  const bodyId = sq.objective?.kind === "body" ? sq.objective.bodyId : null;
  for (const ship of members) {
    if (c.carrying || sq.activePhase === p.egressPhase) {
      if (!p.escapeEscorts && roles.get(ship.id) !== "extractor") continue;
      const gateway = nearest(S.Space.gateways(layer(ship), w).filter(g => g.toLayer === layer(ship) + 1), g => distance(ship, g));
      if (layer(ship) === 0) {
        const heading = Commands.bodyClearEscapeHeading(ship, w.bodies, at, gateway && bearing(ship, gateway));
        if (heading !== null) offer(ship, "flight", { mode: "escape", heading });
      } else if (gateway) offer(ship, "flight", { mode: "translate", nodeId: gateway.id, toLayer: layer(ship) + 1 });
    } else if (bodyId && layer(ship) === 0 && roles.get(ship.id) === "extractor" && has(ship, "capture")) {
      const current = Commands.remainingExecutableLegs(ship, at)[0];
      offer(ship, "flight", current?.bodyId === bodyId && ["capture", "capture-approach"].includes(current.mode) ||
        ship.inventory.some(m => m.type === "capture" && m.hp > 0 && m.captureState?.flight?.bodyId === bodyId) ?
        KEEP : { mode: "capture", bodyId });
    }
  }
}

function localContacts(ship, at, includeCargo = false) {
  return Targeting.markBubbleScoped(Object.values(Fleet.contactsOf(ship) || {}).filter(q => Fleet.passiveVisible(ship, q))
    .map(q => Fleet.deliveredContact(ship, q))
    .filter(q => eligible(q, at, includeCargo)));
}
function flightBlocked(S, sq, ship, at) {
  const manual = sq.runtime.manual[ship.id];
  if (manual?.flight !== undefined && S.squadronFlightComplete(ship, at)) delete manual.flight;
  return Commands.captainFlightLocked(ship, at) || !!ship.flightLayers?.order.layers.length || manual?.flight !== undefined;
}
function recordManual(w, side, edits) {
  if (!edits?.size || !w.squadrons) return;
  for (const [id, edit] of edits) if (edit.fields.some(field => Object.hasOwn(TIMED_SYSTEMS, field))) {
    const ship = ownShip(w, side, id);
    if (ship) for (const field of edit.fields) if (Object.hasOwn(TIMED_SYSTEMS, field)) delete ship[TIMED_SYSTEMS[field]];
  }
  for (const sq of w.squadrons.items) if (sq.side === side) for (const member of sq.members) {
    const edit = edits.get(member.shipId);
    if (!edit) continue;
    const manual = sq.runtime.manual[member.shipId] ||= {};
    if (edit.flight !== undefined) manual.flight = edit.flight;
    if (edit.fields.length) manual.systems = [...new Set([...(manual.systems || []), ...edit.fields])];
    const status = sq.runtime.memberStatus[member.shipId];
    if (status) status.overriddenFields = [...new Set([...status.overriddenFields, ...edit.fields,
      ...(edit.flight !== undefined ? ["flight"] : [])])];
  }
}
function blocked(S, sq, ship, field, at) {
  return field === "flight" ? flightBlocked(S, sq, ship, at) : sq.runtime.manual[ship.id]?.systems?.includes(field);
}
function sameValue(a, b) {
  return a === b || a != null && b != null && typeof a === "object" && typeof b === "object" &&
    Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k =>
      k === "heading" && Number.isFinite(a[k]) && Number.isFinite(b[k]) ?
        Math.abs(Math.atan2(Math.sin(a[k] - b[k]), Math.cos(a[k] - b[k]))) < .02 : sameValue(a[k], b[k]));
}
function updateStatus(w, S, sq, leader, ship, at) {
  const status = sq.runtime.memberStatus[ship.id] ||= {};
  status.linkStatus = link(w, leader, ship) ? "in-bubble" : "light-delayed";
  status.overriddenFields = ["flight", ...SYSTEMS].filter(field => blocked(S, sq, ship, field, at));
  return status;
}
const expiryChanged = (ship, field, intent) => Object.hasOwn(TIMED_SYSTEMS, field) &&
  ship[TIMED_SYSTEMS[field]]?.endsAt !== intent.expiresAt;
function canWrite(ship, sq, field, intent) {
  const prior = sq.runtime.issued[ship.id]?.[field];
  if (field === "flight") return !(prior?.revision === (ship.flightRevision ?? 0) && sameValue(prior.value, intent.value));
  return !prior || !sameValue(prior.value, intent.value) || expiryChanged(ship, field, intent) ||
    intent.value.targetId && prior.boundMode !== "track" ||
    Object.keys(prior.applied).some(key => !sameValue(ship.systems[field]?.[key], prior.applied[key]));
}
function bindValue(ship, field, value, at, sourceEpoch, contacts) {
  if (field === "flight") {
    if (value.mode === "waypoint") {
      if (layer(value.point) !== layer(ship)) return;
      const { vx, vy } = value.point, dt = at - sourceEpoch;
      return dt > 0 ? { ...value, point: { ...value.point, x: value.point.x + vx * dt, y: value.point.y + vy * dt } } : value;
    }
    if (value.mode === "intercept") {
      const target = resolve(ship, value.contactId, contacts(), at);
      return target?.kind === "track" && layer(target) === layer(ship) ? { ...value, contactId: target.id } : undefined;
    }
    return value;
  }
  if (!value.targetId || value.mode !== "track") return value;
  const target = resolve(ship, value.targetId, contacts(), at);
  if (target && layer(target) === layer(ship)) return { ...value, targetId: target.id };
  if (field === "laser") return { enabled: value.enabled };
  if (Number.isFinite(value.heading)) return { ...value, mode: "fixed", targetId: null };
}
function applyDirective(w, S, sq, leader, ship, at, directive, changed) {
  const status = updateStatus(w, S, sq, leader, ship, at), installed = [];
  let local;
  const contacts = () => local ||= localContacts(ship, at);
  for (const [field, intent] of Object.entries(directive.fields)) {
    if (blocked(S, sq, ship, field, at) || intent.expiresAt !== undefined && at >= intent.expiresAt - EPS ||
        !canWrite(ship, sq, field, intent)) continue;
    if (field === "flight" ? intent.value.mode !== "coast" && !has(ship, "drive") : !has(ship, field)) continue;
    let value = bindValue(ship, field, intent.value, at, directive.sourceEpoch, contacts);
    if (!value) continue;
    if (field === "laser" && value.mode === undefined && value.enabled === ship.systems.laser.enabled) continue;
    const prior = sq.runtime.issued[ship.id]?.[field];
    if (field !== "flight" && !expiryChanged(ship, field, intent) && sameValue(value, prior?.bound) &&
        Object.keys(prior.applied).every(key => sameValue(ship.systems[field]?.[key], prior.applied[key]))) continue;
    if (intent.salvo && at > directive.sourceEpoch + EPS) {
      const { target, arrivalAt, armRange } = intent.salvo;
      const elapsed = Math.round((arrivalAt - at) * 20) / 20;
      if (elapsed <= 20.55 || !has(ship, "warhead") || layer(ship) !== 0) continue;
      try {
        const plot = S.coordinateSquadronSalvo(w, sq.side, {
          target: { contactId: target.reference }, arriveAt: at + elapsed,
          entries: [{ shipId: ship.id, terminalStrike: { arm: "terminal", armRange } }],
        }, target);
        if (!plot.solved) continue;
        value = plot.command.groups[0].flight;
      } catch (error) {
        if (error.code !== "INVALID_COMMAND") throw error;
        status.rejected = { field, blockType: intent.blockType, code: error.issues?.[0]?.code ?? error.code, at };
        continue;
      }
    }
    const timed = Object.hasOwn(TIMED_SYSTEMS, field) ? TIMED_SYSTEMS[field] : null;
    const resume = timed && intent.expiresAt !== undefined ? intent.resume ?? ship[timed]?.resume ??
      Object.fromEntries(Object.keys(value).map(k => [k, ship.systems[field][k]]).filter(([, v]) => v !== undefined)) : null;
    try {
      if (field === "flight") {
        const cue = intent.salvo ? { id: intent.salvo.target.reference } :
          value.mode === "intercept" ? resolve(ship, value.contactId, contacts(), at) : undefined;
        S.installSquadronFlight(w, ship, value, cue);
      }
      else {
        const patch = { systems: { [field]: value } };
        if (intent.blockType === "custom") S.validateReflexSystems(w, ship, patch);
        S.applySystemPatch(w, ship, patch);
      }
    }
    catch (error) {
      if (error.code !== "INVALID_COMMAND") throw error;
      status.rejected = { field, blockType: intent.blockType, code: error.issues?.[0]?.code ?? error.code, at };
      continue;
    }
    const issued = sq.runtime.issued[ship.id] ||= {};
    const revision = ship.flightRevision ?? 0;
    if (intent.salvo) issued.salvoRevision = revision;
    issued[field] = { value: intent.value, blockType: intent.blockType, ...(field === "flight" ? { revision } : {
      bound: value, boundMode: value.mode,
      applied: Object.fromEntries(Object.keys(value).map(k => [k, ship.systems[field][k]])),
    }) };
    if (resume) ship[timed] = { endsAt: intent.expiresAt, resume, applied: issued[field].applied };
    else if (timed) delete ship[timed];
    if (status.rejected?.field === field) delete status.rejected;
    status.lastDirectiveAt = at;
    installed.push(field);
  }
  if (installed.length) {
    if (w.mode !== "tactical") S.remember(w, ship, true);
    if (!changed.includes(ship.id)) changed.push(ship.id);
  }
  return installed;
}
function dispatch(w, S, sq, leader, ship, at, fields, changed) {
  const status = updateStatus(w, S, sq, leader, ship, at);
  const queued = sq.pendingDirectives.some(d => d.shipId === ship.id);
  const ready = {};
  for (const [field, intent] of Object.entries(fields))
    if (intent.value !== KEEP && !blocked(S, sq, ship, field, at) && canWrite(ship, sq, field, intent)) ready[field] = intent;
  const names = Object.keys(ready);
  if (!names.length) return names;
  const directive = { shipId: ship.id, deliverAt: at, fields: ready, sourceEpoch: at, blockType: ready[names[0]].blockType };
  if (status.linkStatus === "in-bubble") {
    // An earlier directive in flight must not override this newer local order.
    if (queued) sq.pendingDirectives = sq.pendingDirectives.flatMap(d => {
      if (d.shipId !== ship.id) return [d];
      const fields = Object.fromEntries(Object.entries(d.fields).filter(([field]) => !Object.hasOwn(ready, field)));
      return Object.keys(fields).length ? [{ ...d, fields }] : [];
    });
    return applyDirective(w, S, sq, leader, ship, at, directive, changed);
  }
  if (queued) return [];
  const mapped = layer(leader) === layer(ship) ? leader : S.Space.mapPosition(leader, layer(ship));
  directive.deliverAt += EXCHANGE + distance(mapped, ship) / S.RULES.lightSpeed;
  for (const field of names) if (ready[field].expiresAt !== undefined && directive.deliverAt >= ready[field].expiresAt - EPS ||
      ready[field].salvo && directive.deliverAt >= ready[field].salvo.arrivalAt - 20.55) delete ready[field];
  const accepted = Object.keys(ready);
  if (accepted.length) sq.pendingDirectives.push(directive);
  return accepted;
}
function releaseSalvo(block, c, members, winners, offer, custom) {
  const { w, S, at, sq, leader, target } = c, p = block.params, old = sq.runtime.salvo;
  const monitoring = !custom && (sq.escalation === "captain" || sq.escalation === "hold");
  if (!qualifiedSalvo(target, p, leader, at) || (old?.count ?? 0) >= p.maxSalvos ||
      at < (old?.launchedAt ?? -Infinity) + p.cooldownSeconds || at <= (old?.arriveAt ?? -Infinity) + 2) {
    if (monitoring) delete sq.runtime.salvoBlockedSince;
    return;
  }
  const retry = custom ? ownEntry(sq.runtime.customSalvoRetryAt, custom) : sq.runtime.retrySalvoAt;
  if (at < (retry ?? -Infinity)) return;
  const ready = members.filter(s => layer(s) === 0 && has(s, "drive") && has(s, "warhead") &&
    !flightBlocked(S, sq, s, at) && !sq.pendingDirectives.some(q => q.shipId === s.id) &&
    (winners.get(s.id)?.flight?.priority ?? -1) < block.priority).slice(0, 16);
  if (ready.length < p.minStrikers) {
    if (monitoring) sq.runtime.salvoBlockedSince ??= at;
    return;
  }
  const mixed = ready.some(s => has(s, "shield")) && ready.some(s => !has(s, "shield"));
  const offset = Math.round(p.vanguardLeadSeconds * 20) / 20;
  const reference = address(target);
  // Only the leader's exact delivered estimate can seed the solve. Terminal arming is still receiver-local.
  const estimate = { contact: Object.fromEntries(["id", "kind", "x", "y", "vx", "vy", "epoch", "stateEpoch", "layer"]
    .filter(k => target[k] !== undefined).map(k => [k, target[k]])), reference,
  observedAt: Targeting.evidenceEpoch(target), stateAt: target.stateEpoch ?? target.epoch };
  const request = { target: { contactId: reference },
    entries: ready.map(ship => ({ shipId: ship.id, offsetSeconds: mixed && !has(ship, "shield") ? offset : 0,
      terminalStrike: { arm: "terminal", armRange: p.armRangeKm } })) };
  if (p.arriveAfterSeconds != null) request.arriveAt = at + Math.round(p.arriveAfterSeconds * 20) / 20;
  if (p.coastSeconds != null) request.coastSeconds = Math.round(p.coastSeconds * 20) / 20;
  let plot;
  try { plot = S.coordinateSquadronSalvo(w, sq.side, request, estimate); }
  catch (error) {
    if (error.code !== "INVALID_COMMAND") throw error;
    event(sq, at, "salvo-unavailable", { code: error.issues?.[0]?.code ?? error.code });
  }
  if (!plot?.solved) {
    if (monitoring) sq.runtime.salvoBlockedSince ??= at;
    const retryAt = at + Math.max(sq.reviewSeconds, p.cooldownSeconds);
    if (custom) ownSet(sq.runtime.customSalvoRetryAt ||= {}, custom, retryAt);
    else sq.runtime.retrySalvoAt = retryAt;
    if (plot) event(sq, at, "salvo-unavailable", { shipId: plot.limitingHull });
    return;
  }
  if (monitoring) delete sq.runtime.salvoBlockedSince;
  for (const { shipIds: [id], flight } of plot.command.groups) {
    const ship = ready.find(s => s.id === id), timing = plot.timing.find(row => row.shipId === id);
    offer(ship, "flight", flight, { salvo: { target: estimate, arrivalAt: timing.arriveAt, armRange: p.armRangeKm } });
  }
  return { targetContactId: target.id, targetAddress: reference };
}
function qualifiedSalvo(target, p, leader, at) {
  return target?.kind === "track" && layer(target) === 0 && !target.suspect &&
    [target.x, target.y, target.vx, target.vy, target.stateEpoch ?? target.epoch, target.positionSigma].every(Number.isFinite) &&
    target.positionSigma <= p.maxSigmaKm && at - Targeting.evidenceEpoch(target) <= p.maxAgeSeconds &&
    distanceTo(leader, target, at) <= p.maxRangeKm;
}
function selectTarget(sq, leader, contacts, objective, at) {
  if (sq.objective?.kind === "contact") return resolve(leader, sq.objective.contactId, contacts, at);
  const sameLayer = contacts.filter(q => layer(q) === layer(leader));
  return (objective && rank(sameLayer, objective, at, "nearest")) ?? rank(sameLayer, leader, at, "nearest") ?? sameLayer[0];
}
function activeBlocks(sq) {
  const listed = sq.phases.find(row => row.id === sq.activePhase)?.blocks;
  return sq.blocks.map((block, index) => ({ block, index })).filter(({ block }) => activeBlock(sq, block, listed))
    .sort((a, b) => b.block.priority - a.block.priority || a.index - b.index);
}
function activeBlock(sq, block, listed) {
  return block.enabled &&
    !(sq.runtime.escalationHold && block.type === "salvo-release") &&
    (!block.phase || block.phase === sq.activePhase) && (!block.phases || block.phases.includes(sq.activePhase)) &&
    (!listed || listed.includes(block.id) || listed.includes(block.type));
}
function delegatedHulls(w) {
  let ids;
  for (const sq of w.squadrons?.items || []) if (sq.enabled) {
    const listed = sq.phases.find(row => row.id === sq.activePhase)?.blocks;
    if (sq.blocks.some(block => activeBlock(sq, block, listed)))
      for (const member of sq.members) (ids ||= new Set()).add(member.shipId);
  }
  return ids;
}
function deadline(sq, at, blocks) {
  let next = at + sq.reviewSeconds;
  const include = t => { if (t > at + EPS) next = Math.min(next, t); };
  const salvo = sq.runtime.salvo;
  const terminal = within => {
    if (!salvo) return;
    for (const arrival of Object.values(salvo.arrivals)) {
      include(arrival - within);
      include(arrival + 2 + EXCHANGE);
    }
  };
  const gateDeadline = when => {
    if (when.type === "phase-elapsed") include(sq.phaseEnteredAt + (when.seconds ?? 0));
    if (when.type === "salvo-terminal") terminal(when.withinSeconds ?? 15);
  };
  for (const transition of sq.phases.find(row => row.id === sq.activePhase)?.transitions || [])
    gateDeadline(transition.when);
  for (const { block } of blocks) {
    gateDeadline(block.when);
    if (block.type === "cued-terminal-ping") terminal(block.params.withinSeconds);
    if (salvo && block.type === "off-axis-jam") include(salvo.arriveAt + block.params.postArrivalSeconds);
  }
  for (const byBlock of Object.values(sq.runtime.pings))
    for (const ping of Object.values(byBlock)) include(ping.endsAt);
  return next;
}
function salvoView(salvo) {
  return salvo ? pick(salvo, ["count", "launchedAt", "arriveAt", "targetContactId", "strikerIds"]) : null;
}
function customContext(c) {
  const { w, S, sq, leader, ships, at, roles, target, bodies } = c;
  const allMembers = ships.map(ship => {
    const hp = sq.runtime.hulls[ship.id];
    const modules = Object.fromEntries(MODULES.map(type => [type, 0]));
    for (const m of ship.inventory) if (m.hp > 0 && Object.hasOwn(modules, m.type)) modules[m.type]++;
    return { id: ship.id, role: roles.get(ship.id), isLeader: ship === leader, layer: layer(ship),
      x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, speed: Math.hypot(ship.vx, ship.vy),
      linkStatus: link(w, leader, ship) ? "in-bubble" : "light-delayed", flightLocked: flightBlocked(S, sq, ship, at),
      damageFraction: hp.damage, shieldFraction: hp.shield, carrying: hp.carrying,
      has: Object.fromEntries(MODULES.map(type => [type, modules[type] > 0])), modules,
      // Health track IDs refer to the leader's delivered picture, like sq.contacts.
      sensorHealth: Fleet.sensorHealth(ship, at, leader), systems: pick(ship.systems, SYSTEMS), flightMode: (ship.flight?.mode === "sequence" ?
        ship.flight.legs[ship.flightProgress?.index ?? 0]?.mode : ship.flight?.mode) ?? "coast" };
  });
  const contacts = localContacts(leader, at, true);
  const projectContact = raw => {
    const p = raw.kind !== "bearing" && pose(raw, at), sameLayer = layer(raw) === layer(leader);
    return { id: raw.id, address: address(raw), kind: raw.kind, layer: layer(raw),
      x: p?.x ?? null, y: p?.y ?? null, vx: p ? raw.vx ?? null : null, vy: p ? raw.vy ?? null : null,
      bearing: p && sameLayer ? bearing(leader, p) : raw.bearing ?? null, bearingSigma: raw.bearingSigma ?? null,
      range: sameLayer ? p ? distance(leader, p) : raw.range ?? null : null,
      positionSigma: raw.positionSigma ?? null, velocitySigma: raw.velocitySigma ?? null,
      age: at - Targeting.evidenceEpoch(raw), suspect: !!raw.suspect };
  };
  const obj = sq.objective, op = obj?.kind === "contact" ? pose(target, at) : c.objective;
  return { contacts, view: { id: sq.id, name: sq.name, time: at, phase: sq.activePhase, phaseElapsed: at - sq.phaseEnteredAt,
    leader: allMembers.find(row => row.isLeader), allMembers,
    objective: op ? { ...pick(obj, ["kind", "bodyId", "shipId", "contactId"]), ...pick(op, ["x", "y", "vx", "vy"]),
      layer: layer(op), ...(obj.kind === "body" ? { radius: w.bodies.find(b => b.id === obj.bodyId).radius } : {}) } : null,
    target: target ? projectContact(target) : null, contacts: contacts.map(projectContact),
    bodies: bodies.map((body, i) => ({ id: w.bodies[i].id, name: w.bodies[i].name, ...body, layer: 0 })),
    gateways: S.Space.gateways(layer(leader), w).map(g => pick(g, ["id", "x", "y", "layer", "toLayer"])),
    salvo: salvoView(sq.runtime.salvo) } };
}
const resultIssue = (path, message) => { throw Object.assign(new Error(message), { path }); };
function resultObject(value, fields, path) {
  if (!Schema.plainObject(value)) resultIssue(path, "Expected a plain object.");
  for (const field of Object.keys(value)) if (!fields.includes(field)) resultIssue(`${path}.${field}`, "Unknown field.");
}
const salvoSchema = Commands.object({ targetId: { type: "string", minLength: 1, maxLength: 512 },
  shipIds: { type: "array", items: { type: "string", minLength: 1, maxLength: 128 }, minItems: 1, maxItems: 16, uniqueItems: true },
  vanguardLeadSeconds: { type: "number", minimum: 0, maximum: 3600 },
  armRangeKm: { type: "number", minimum: 12, maximum: 2000 },
  arriveAfterSeconds: { type: "number", minimum: .05, maximum: 3600 }, coastSeconds: { type: "number", minimum: .05, maximum: 3600 },
}, ["targetId"]);
function customResult(c, members, contacts, result, logs) {
  if (result === null) return { logs };
  resultObject(result, ["orders", "salvo", "setPhase", "state", "log"], "result");
  const { sq, leader, at } = c;
  const eligible = new Map(members.map(s => [s.id, s]));
  const orders = [];
  if (Object.hasOwn(result, "orders")) {
    resultObject(result.orders, [...eligible.keys()], "result.orders");
    for (const [id, fields] of Object.entries(result.orders)) {
      const path = `result.orders.${id}`, ship = eligible.get(id);
      resultObject(fields, ["flight", ...SYSTEMS], path);
      for (const [field, value] of Object.entries(fields)) {
        const key = `${path}.${field}`;
        if (Schema.plainObject(value) && value.keep === true && Object.keys(value).length === 1) {
          orders.push([ship, field, KEEP]);
          continue;
        }
        let next = value;
        if (field === "flight") {
          if (!CUSTOM_FLIGHTS.has(value?.mode)) resultIssue(`${key}.mode`, "Choose waypoint, intercept, coast, escape, translate or capture.");
          Commands.validate(value, Commands.flight, key);
          if (value.mode === "waypoint") next = { ...value, point: { ...value.point, layer: value.point.layer ?? value.layer ?? layer(ship) } };
          if (value.mode === "intercept") {
            const cue = resolve(leader, value.contactId, contacts, at);
            if (cue?.kind !== "track") resultIssue(`${key}.contactId`, "Choose a track delivered to the leader.");
            next = { ...value, contactId: address(cue) };
          }
          if (value.mode === "capture" && value.cargoId && resolve(leader, value.cargoId, contacts, at)?.kind !== "cargo")
            resultIssue(`${key}.cargoId`, "Choose mobile cargo delivered to the leader.");
        } else {
          Commands.validate(value, Commands.settings[field], key);
          if (field === "deceiver") next = Commands.normalizeDeceiver(value);
          if (next.mode === "track" && next.targetId) {
            const cue = resolve(leader, next.targetId, contacts, at);
            if (cue) next = { ...next, targetId: address(cue) };
          }
        }
        orders.push([ship, field, next]);
      }
    }
  }
  if (Object.hasOwn(result, "setPhase") && !sq.phases.some(row => row.id === result.setPhase))
    resultIssue("result.setPhase", "Choose a defined phase.");
  if (Object.hasOwn(result, "state")) Schema.boundedJSON(result.state, "result.state", 16, 2048);
  let salvo, target;
  if (Object.hasOwn(result, "salvo")) {
    salvo = Commands.validate(result.salvo, salvoSchema, "result.salvo");
    if (salvo.arriveAfterSeconds != null && salvo.coastSeconds != null)
      resultIssue("result.salvo", "Choose an arrival or a coast clock, not both.");
    if (salvo.shipIds?.some(id => !eligible.has(id))) resultIssue("result.salvo.shipIds", "Choose eligible members of this block.");
    target = resolve(leader, salvo.targetId, contacts, at);
    if (!target) resultIssue("result.salvo.targetId", "Choose a contact delivered to the leader.");
  }
  if (Object.hasOwn(result, "log")) {
    const log = typeof result.log === "string" ? { message: result.log } : result.log;
    resultObject(log, ["message", "key"], "result.log");
    if (typeof log.message !== "string" || log.key !== undefined && typeof log.key !== "string")
      resultIssue("result.log", "Supply a message and optional string key.");
    const message = log.message.slice(0, 160).trim();
    if (message && logs.length < 2) logs.push({ message, key: log.key?.slice(0, 48).trim() ?? "" });
  }
  return { orders, salvo, target, phase: result.setPhase, state: result.state, logs };
}
function customNotice(c, block, key, type, details) {
  const { w, S, sq, at } = c;
  const info = { blockId: key, blockName: block.params.name, ...details };
  event(sq, at, type, info);
  S.record(w, type, { side: sq.side, squadronId: sq.id, at, time: at, ...info });
}
function customError(c, block, key, diagnostic) {
  const { sq, at } = c, errors = sq.runtime.customErrors ||= {};
  const matches = prior => prior?.code === diagnostic.code && prior.field === diagnostic.field && prior.message === diagnostic.message;
  if (!matches(ownEntry(errors, key))) ownSet(errors, key, { ...diagnostic, at });
  const byBlock = sq.runtime.customErrorSignatures ||= {};
  const seen = ownEntry(byBlock, key) ?? [];
  if (seen.length >= 16 || seen.some(matches) || at - (seen.at(-1)?.at ?? -Infinity) < 30) return;
  if (!seen.length) ownSet(byBlock, key, seen);
  seen.push({ ...diagnostic, at });
  if (sq.escalation === "captain") sq.runtime.pendingBlockFault = true;
  customNotice(c, block, key, BLOCK_ERROR, { ...diagnostic, severity: "warning" });
}
function customLogs(c, block, blockKey, logs, changedOrders) {
  const { w, sq, at } = c;
  const ledger = sq.runtime.logState ||= { turn: w.turn, count: 0, lastByKey: {}, lastEmitAt: null };
  if (ledger.turn !== w.turn) Object.assign(ledger, { turn: w.turn, count: 0 });
  for (const { message, key: explicit } of logs) {
    const key = explicit || message.slice(0, 48);
    const previous = ownEntry(ledger.lastByKey, key);
    if (ledger.count >= 6 || (previous?.message === message && at - previous.at < 300) ||
        (!changedOrders && (previous && at - previous.at < 30 || ledger.lastEmitAt != null && at - ledger.lastEmitAt < 5))) continue;
    if (!previous) {
      const keys = Object.keys(ledger.lastByKey);
      if (keys.length >= 16) {
        const oldest = nearest(keys, k => ledger.lastByKey[k].at);
        delete ledger.lastByKey[oldest];
      }
    }
    ownSet(ledger.lastByKey, key, { message, at });
    ledger.count++;
    ledger.lastEmitAt = at;
    customNotice(c, block, blockKey, BLOCK_LOG, { message, key, changedOrders });
  }
}
function evaluateCustom(runSquadronBlock, block, key, c, data, members, winners, salvos, offer) {
  const { sq } = c;
  const ids = new Set(members.map(s => s.id));
  const result = runSquadronBlock(block, { ...data.view, params: block.params.config,
    state: ownEntry(sq.runtime.customState, key) ?? {}, members: data.view.allMembers.filter(row => ids.has(row.id)) },
  sq.runtime.customFuel ||= {});
  if (result.error) { customError(c, block, key, result.error); return; }
  let validated;
  try { validated = customResult(c, members, data.contacts, result.value, result.logs); }
  catch (error) {
    customError(c, block, key, { code: "SQUADRON_BLOCK_OUTPUT", field: (error.path ?? error.issues?.[0]?.path ?? "result").slice(0, 200),
      message: error.message.slice(0, 240) });
    return;
  }
  const { orders, salvo, target, phase, state, logs } = validated;
  if (sq.runtime.customErrors) delete sq.runtime.customErrors[key];
  if (state !== undefined) ownSet(sq.runtime.customState ||= {}, key, state);
  const choose = (ship, field, value, timing) => offer(ship, field, value, { ...timing, customKey: key });
  for (const order of orders ?? []) choose(...order);
  if (salvo && !salvos.length && !sq.runtime.escalationHold) {
    const launch = releaseSalvo({ ...block, params: { minStrikers: 1, maxAgeSeconds: 180, maxSigmaKm: Infinity,
      maxRangeKm: Infinity, vanguardLeadSeconds: 0, armRangeKm: 100, cooldownSeconds: 5, ...salvo } },
    { ...c, target }, salvo.shipIds ? members.filter(ship => salvo.shipIds.includes(ship.id)) : members, winners, choose, key);
    if (launch) salvos.push(launch);
  }
  return { phase, logs };
}
function evaluate(runSquadronBlock, w, S, sq, leader, ships, at, sample, changed, contacts = localContacts(leader, at)) {
  const objective = publicObjective(w, S, sq, leader, at);
  const target = selectTarget(sq, leader, contacts, objective, at);
  sq.runtime.targetContactId = target?.id ?? null;
  const bodies = w.bodies.map(body => ({ ...S.bodyPose(w.bodies, body.id, at), radius: body.radius }));
  const salvoTarget = resolve(leader, sq.runtime.salvo?.targetAddress ?? sq.runtime.salvo?.targetContactId, contacts, at);
  const c = { w, S, sq, at, leader, ships, contacts, objective, target, targetPose: pose(target, at), salvoTarget, bodies, ...sample,
    roles: new Map(sq.members.map(m => [m.shipId, m.role])) };
  const cycle = sample.picked && activeBlocks(sq).find(({ block }) => block.type === "capture-escort-cycle" && gate(block.when, c));
  const transition = sq.phases.find(row => row.id === sq.activePhase)?.transitions?.find(t => gate(t.when, c));
  if (transition) setPhase(sq, transition.to, at);
  if (cycle) setPhase(sq, cycle.block.params.egressPhase, at);
  const blocks = activeBlocks(sq);
  if (cycle && !blocks.some(row => row.block === cycle.block)) {
    blocks.push(cycle);
    blocks.sort((a, b) => b.block.priority - a.block.priority || a.index - b.index);
  }
  const winners = new Map(), salvos = [];
  let custom, phase, logs;
  for (const { block, index } of blocks) {
    if (!gate(block.when, c)) continue;
    const members = ships.filter(s => block.roles.includes("*") || block.roles.includes(c.roles.get(s.id)) ||
      s === leader && block.roles.includes("lead"));
    c.blockIndex = index;
    const offer = (ship, field, value, timing) => {
      if (!value) return;
      let fields = winners.get(ship.id);
      if (!fields) winners.set(ship.id, fields = {});
      const priority = timing?.priority ?? block.priority;
      if (fields[field]?.priority >= priority) return;
      fields[field] = { blockType: block.type, value, ...timing, priority };
    };
    switch (block.type) {
      case "triangulate-array": case "screen-formation": case "loiter-stage": geometry(block, c, members, offer); break;
      case "withdraw-reposition": withdraw(block, c, members, offer); break;
      case "passive-triangulate": case "cued-terminal-ping": sensing(block, c, members, offer); break;
      case "off-axis-jam": ew(block, c, members, offer); break;
      case "ew-screen": ewScreen(block, c, members, offer); break;
      case "focus-fire-cue": focusFire(block, c, members, offer); break;
      case "intercept-threat": intercept(block, c, members, offer); break;
      case "capture-escort-cycle": capture(block, c, members, offer); break;
      case "custom": {
        const key = customKey(block, index, sq.blocks);
        const result = evaluateCustom(runSquadronBlock, block, key, c, custom ||= customContext(c), members, winners, salvos, offer);
        phase ??= result?.phase;
        if (result?.logs.length) (logs ||= []).push({ block, key, entries: result.logs });
        break;
      }
      case "salvo-release": {
        if (!salvos.length) {
          const launch = releaseSalvo(block, c, members, winners, offer);
          if (launch) salvos.push(launch);
        }
        break;
      }
    }
  }
  const arrivals = {}, changedBlocks = logs ? new Set() : null;
  for (const ship of ships) {
    const fields = winners.get(ship.id) ?? {}, ping = ship.squadronPing;
    const released = c.releasedFlights?.get(ship.id), issued = sq.runtime.issued[ship.id]?.flight;
    if (!fields.flight && released && issued?.blockType === released && issued.revision === (ship.flightRevision ?? 0))
      fields.flight = { priority: -1, blockType: released, value: { mode: "coast" } };
    if (!fields.sensor && ping)
      fields.sensor = { priority: -1, blockType: "terminal-ping-ended", value: { ...ping.resume, active: ping.resume?.active ?? false } };
    const accepted = dispatch(w, S, sq, leader, ship, at, fields, changed);
    if (changedBlocks) for (const field of accepted) if (fields[field]?.customKey !== undefined) changedBlocks.add(fields[field].customKey);
    if (fields.flight?.salvo && accepted.includes("flight")) arrivals[ship.id] = fields.flight.salvo.arrivalAt;
  }
  const strikerIds = Object.keys(arrivals);
  if (strikerIds.length) {
    sq.runtime.salvo = { count: (sq.runtime.salvo?.count ?? 0) + 1, launchedAt: at, arriveAt: Math.max(...Object.values(arrivals)),
      targetContactId: salvos[0].targetContactId, targetAddress: salvos[0].targetAddress, strikerIds, arrivals };
    event(sq, at, "salvo-launched", { strikerIds });
  }
  if (logs) for (const { block, key, entries } of logs) customLogs(c, block, key, entries, changedBlocks.has(key));
  const phaseChanged = phase !== undefined && phase !== sq.activePhase;
  if (phaseChanged) setPhase(sq, phase, at);
  sq.runtime.lastReviewAt = at;
  sq.runtime.nextReviewAt = strikerIds.length || phaseChanged ? at + EXCHANGE : deadline(sq, at, activeBlocks(sq));
}
function escalationEvents(w, S, sq, leader, at, lost, lostLeader, contacts) {
  const runtime = sq.runtime, triggers = [];
  if (runtime.pendingBlockFault) {
    triggers.push("block-fault");
    delete runtime.pendingBlockFault;
  }
  if (lostLeader) triggers.push("leader-lost");
  else if (lost && runtime.lost * 3 >= sq.members.length + runtime.lost) triggers.push("heavy-loss");
  if (!leader || !contacts) return triggers;
  const failed = leader.flightProgress?.status === "failed", leaderDamage = runtime.hulls[leader.id]?.damage || 0;
  if (failed && !runtime.leaderFlightFailed) triggers.push("leader-flight-failed");
  if (leaderDamage >= .2 && !runtime.leaderHeavyDamage) triggers.push("leader-heavy-damage");
  runtime.leaderFlightFailed = failed;
  runtime.leaderHeavyDamage = leaderDamage >= .2;
  const salvos = activeBlocks(sq).filter(({ block }) => block.type === "salvo-release");
  const objective = publicObjective(w, S, sq, leader, at), target = selectTarget(sq, leader, contacts, objective, at);
  const qualified = salvos.some(({ block }) => qualifiedSalvo(target, block.params, leader, at));
  const objectiveMissing = sq.objective?.kind === "contact" ? !target :
    sq.objective?.kind === "friendly" ? !objective : false;
  if (objectiveMissing && !runtime.objectiveMissing || !sq.runtime.escalationHold && !qualified && runtime.acquiredObjective)
    triggers.push("objective-lost");
  runtime.objectiveMissing = objectiveMissing;
  runtime.acquiredObjective = qualified;
  if (!qualified) delete runtime.salvoBlockedSince;
  const blocked = qualified && at >= (runtime.salvoBlockedSince ?? Infinity) + BLOCKED_SALVO_SECONDS;
  if (blocked && !runtime.salvoBlockedReported) triggers.push("salvo-blocked");
  runtime.salvoBlockedReported = blocked;
  return triggers;
}
function md1Options(sq, triggers) {
  const options = [];
  const add = (axis, id, description, change) => options.push({ axis, id, description, change });
  const blocks = activeBlocks(sq).map(({ block }) => block);
  const patch = (type, axis, id, description, params) => {
    const matches = blocks.filter(block => block.type === type), [block] = matches;
    if (matches.length !== 1 || Object.entries(params).every(([key, value]) => block.params[key] === value)) return;
    add(axis, id, description, { patchBlocks: [{ type, ...(block.id ? { id: block.id } : {}), params }] });
  };
  if (triggers.includes("objective-lost") && sq.objective?.kind === "contact")
    add("target", "release-stale-pin", "Release the lost contact pin and let existing blocks choose from leader-delivered evidence.", { setObjective: null });
  patch("passive-triangulate", "sensor", "listen-wide", "Widen passive listening when formation coverage or reacquisition suffers.",
    { preferNarrow: false });
  patch("off-axis-jam", "ew", "conceal-between-jams", "Conceal between planned jam windows when signature matters.", { cloakWhenIdle: true });
  patch("ew-screen", "ew", "protect-identity", "Protect the escorted hull's identifying bands instead of presenting a phantom.", { mode: "hide-identity" });
  if (triggers.some(type => /lost|loss|damage|blocked/.test(type)))
    patch("withdraw-reposition", "posture", "withdraw-together", "Regroup the squadron after a loss instead of sending isolated hulls away.",
      { scope: "squadron", onLostMembers: 1 });
  return options;
}
function escalationNotice(sq, at, triggers) {
  if (!triggers.length) return null;
  const runtime = sq.runtime, ledger = runtime.escalationLedger ||= {};
  const eligible = triggers.filter(type => at >= (ledger[type]?.at ?? -Infinity) + ESCALATION_COOLDOWN);
  if (!eligible.length) return null;
  for (const type of eligible) {
    ledger[type] = { at, status: sq.escalation === "hold" ? "hold" : "alert" };
    event(sq, at, type, { escalation: sq.escalation });
  }
  if (sq.escalation === "hold") runtime.escalationHold ??= { at, type: eligible[0] };
  return eligible;
}
function escalationJob(compileSquadronBlock, w, S, sq, leader, ships, at, triggers, contacts) {
  const receiverId = `squadron:${sq.id}`;
  const target = selectTarget(sq, leader, contacts, publicObjective(w, S, sq, leader, at), at);
  const delivered = (target ? [target, ...contacts.filter(row => row !== target)] : contacts).slice(0, 32);
  const contactFields = ["id", "kind", "layer", "x", "y", "vx", "vy", "epoch", "measurementEpoch",
    "deliveredAt", "positionSigma", "velocitySigma", "bearing", "bearingSigma", "suspect"];
  return {
    key: `${receiverId}:${at}:${triggers.join(",")}`, receiverId, side: sq.side, at,
    packet: { kind: "squadron-escalation", receiverId, time: at, leaderId: leader.id, events: [...triggers],
      squadron: { ...squadronView(sq), hulls: ships.map(({ id, x, y, vx, vy, layer }) =>
        ({ id, x, y, vx, vy, layer, damageFraction: sq.runtime.hulls[id].damage })) },
      contacts: delivered.map(contact => {
        const row = Fleet.playerContact(contact);
        return Object.fromEntries(contactFields.filter(key => row[key] != null).map(key => [key, row[key]]));
      }),
      ...(delivered.length < contacts.length ? { omittedContacts: contacts.length - delivered.length } : {}),
      md1Options: md1Options(sq, triggers),
      authority: { setPhase: sq.phases.map(row => row.id), setObjective: true, patchBlocks: true, enabled: true } },
    prepare(raw) {
      const decision = Schema.validateEscalation(raw);
      const { setPhase: phase, setObjective, patchBlocks, enabled } = decision;
      if (setObjective?.kind === "body" && !w.bodies.some(b => b.id === setObjective.bodyId) ||
          setObjective?.kind === "friendly" && !ownShip(w, sq.side, setObjective.shipId) ||
          setObjective?.kind === "contact" && !delivered.some(row => row.id === setObjective.contactId))
        throw Object.assign(new Error("Choose a public or own objective, or a contact delivered to the leader."), { path: "decision.setObjective" });
      if (!Object.keys(decision).length) return { decision };
      if (patchBlocks) compileBlocks(compileSquadronBlock, patchBlocks, "decision", null, true);
      const config = Schema.normalizeSquadron({ ...(phase === undefined ? {} : { activePhase: phase }),
        ...(setObjective === undefined ? {} : { objective: setObjective }),
        ...(patchBlocks ? { blocks: Schema.patchBlocks(sq.blocks, patchBlocks, { existingOnly: true }) } : {}),
        ...(enabled === undefined ? {} : { enabled }),
      }, { previous: sq });
      return { decision, config };
    },
    apply(config, status) {
      if (config) {
        setPhase(sq, config.activePhase, at);
        if (!sameValue(sq.objective, config.objective)) {
          delete sq.runtime.objectiveMissing;
          delete sq.runtime.acquiredObjective;
        }
        reconcileCustomRuntime(sq, config.blocks);
        Object.assign(sq, config);
        if (!sq.enabled) sq.pendingDirectives = [];
      }
      for (const type of triggers) sq.runtime.escalationLedger[type] = { at, status };
      event(sq, at, "escalation-reviewed", { triggers, status });
    },
  };
}
function review({ compileSquadronBlock, runSquadronBlock }, w, S, at, _frame, changed, decide) {
  if (!w.squadrons || w.phase === "complete") return;
  let jobs;
  for (const ship of w.ships) for (const [field, key] of TIMED_SYSTEM_ENTRIES) {
    const expiry = ship[key];
    if (!expiry || at < expiry.endsAt - EPS) continue;
    delete ship[key];
    // The receiver owns the expiry; no later transmission or leader is needed to stop emitting.
    if (!alive(ship) || !has(ship, field) ||
        Object.entries(expiry.applied).some(([k, v]) => !sameValue(ship.systems[field][k], v))) continue;
    const resume = field === "sensor" ? { ...expiry.resume, active: expiry.resume.active ?? false } : expiry.resume;
    S.applySystemPatch(w, ship, { systems: { [field]: resume } });
    if (w.mode !== "tactical") S.remember(w, ship, true);
    if (!changed.includes(ship.id)) changed.push(ship.id);
  }
  for (let i = 0; i < w.squadrons.items.length; i++) {
    let sq = w.squadrons.items[i];
    if (!sq.enabled || !sq.members.length) continue;
    const ships = [], survivors = [];
    let lost = false, lostLeader = false;
    const previous = sq.leaderId;
    for (const member of sq.members) {
      const ship = w.ships.find(s => s.id === member.shipId && s.side === sq.side);
      if (alive(ship)) { survivors.push(member); ships.push(ship); }
      else if (ship?.mergedInto) event(sq, at, "member-merged", { shipId: member.shipId, targetId: ship.mergedInto });
      else {
        lost = true;
        if (member.shipId === previous) lostLeader = true;
        sq.runtime.lost++;
        event(sq, at, "member-lost", { shipId: member.shipId });
      }
    }
    const removed = survivors.length !== sq.members.length;
    if (removed) {
      w.squadrons.items[i] = sq = retainMembers(sq, survivors);
      if (sq.leaderId && sq.leaderId !== previous) event(sq, at, "leader-promoted", { shipId: sq.leaderId });
    }
    const monitored = sq.escalation === "hold" || sq.escalation === "captain";
    const leader = ships.find(s => s.id === sq.leaderId);
    if (!leader) {
      if (lost && monitored) escalationNotice(sq, at, [lostLeader ? "leader-lost" : "heavy-loss"]);
      continue;
    }
    let delivered = false;
    if (sq.pendingDirectives.length) sq.pendingDirectives = sq.pendingDirectives.filter(row => {
      if (row.deliverAt > at + EPS) return true;
      const ship = ships.find(s => s.id === row.shipId);
      if (ship) {
        const installed = applyDirective(w, S, sq, leader, ship, at, row, changed);
        if (row.fields.flight?.salvo && !installed.includes("flight"))
          event(sq, at, "salvo-directive-dropped", { shipId: ship.id });
      }
      delivered = true;
      return false;
    });
    const sample = monitor(w, S, sq, ships, at);
    if (removed || delivered || sample.picked || sq.runtime.pendingBlockFault || sq.runtime.lastReviewAt == null || at >= sq.runtime.nextReviewAt - EPS) {
      const contacts = monitored ? localContacts(leader, at) : undefined;
      const triggers = monitored && escalationNotice(sq, at,
        escalationEvents(w, S, sq, leader, at, lost, lostLeader, contacts));
      if (triggers && sq.escalation === "captain" && decide) {
        const job = escalationJob(compileSquadronBlock, w, S, sq, leader, ships, at, triggers, contacts);
        (jobs ||= []).push({ job, evaluate: () => {
          if (sq.enabled) evaluate(runSquadronBlock, w, S, sq, leader, ships, at, sample, changed, contacts);
        } });
      } else evaluate(runSquadronBlock, w, S, sq, leader, ships, at, sample, changed, contacts);
    }
  }
  if (jobs) return settleEscalations(jobs, decide).then(() => Fleet.publishPassivePictures(w, S, true));
  Fleet.publishPassivePictures(w, S, true);
}
async function settleEscalations(jobs, decide) {
  const results = [];
  for (const { job } of jobs) results.push(await decide(job));
  for (const [i, { job, evaluate }] of jobs.entries()) {
    const { config, status } = results[i];
    job.apply(config, status);
    evaluate();
  }
}
function nextReviewDeadline(w) {
  let next = Infinity;
  for (const ship of w.ships) for (const [, key] of TIMED_SYSTEM_ENTRIES) if (ship[key]?.endsAt > w.time + EPS)
    next = Math.min(next, ship[key].endsAt);
  for (const sq of w.squadrons?.items ?? []) if (sq.enabled && sq.members.length) {
    const due = sq.runtime.lastReviewAt == null ? w.time + EXCHANGE : sq.runtime.nextReviewAt;
    if (due > w.time + EPS) next = Math.min(next, due);
    for (const directive of sq.pendingDirectives) if (directive.deliverAt > w.time + EPS)
      next = Math.min(next, directive.deliverAt);
  }
  return next;
}
function squadronView(sq, includeSource = false) {
  const { id, name, leaderId, members, objective, playbook, blocks, phases, activePhase, escalation, enabled, reviewSeconds, runtime } = sq;
  const displayBlocks = includeSource ? blocks : blocks.map(block => block.type !== "custom" ? block :
    { ...block, params: pick(block.params, ["name", "config"]) });
  const customErrors = Object.entries(runtime.customErrors ?? {});
  return Schema.copy({ id, name, leaderId, members, objective, playbook, blocks: displayBlocks, phases, activePhase, escalation, enabled, reviewSeconds,
    status: { phase: activePhase, phaseEnteredAt: sq.phaseEnteredAt, targetContactId: runtime.targetContactId ?? null,
      salvo: salvoView(runtime.salvo), memberStatus: runtime.memberStatus, recentEvents: runtime.recentEvents,
      ...(customErrors.length ? { customErrors: Object.fromEntries(customErrors.map(([key, error]) =>
        [key, pick(error, ["at", "code", "field", "message"])])) } : {}),
      ...(runtime.escalationHold ? { escalationHold: runtime.escalationHold } : {}) } });
}
function ownView(w, side, { includeSource = false } = {}) {
  return (w.squadrons?.items ?? []).filter(sq => sq.side === side).map(sq => squadronView(sq, includeSource));
}
function create(doctrine = {}) {
  const compiler = doctrine.compileSquadronBlock;
  return { FORMAT, Schema, restore, planningWorld, installMutations, recordManual, nextReviewDeadline, ownView, delegatedHulls,
    validateMutations: validateMutations.bind(null, compiler), prepareMutations: prepareMutations.bind(null, compiler),
    applyMutations: applyMutations.bind(null, compiler), review: review.bind(null, doctrine) };
}
module.exports = { ...create(), create };
