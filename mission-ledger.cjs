"use strict";

const { continuingGuidance } = require("./system-primitives.js");
const slot = (object, key) => Object.hasOwn(object, key) ? { value: object[key] } : {};
function put(object, key, row) {
  if (Object.hasOwn(row, "value")) object[key] = row.value;
  else delete object[key];
}
const sameOwner = (layer, owner) => layer.ownerShipId === owner.ownerShipId &&
  (!owner.ownerKind || layer.ownerKind === owner.ownerKind) &&
  (!owner.ownerKinds || owner.ownerKinds.includes(layer.ownerKind)) &&
  (owner.ownerId === undefined || layer.ownerId === owner.ownerId);
const responseOwners = (ship, ownerId) => ({ ownerShipId: ship.id, ownerId, ownerKinds: ["response", "flight-response"] });

function plan(current, stacks, project, operation, provenance = {}, constraint, repair) {
  const { add, remove, baseOwner } = operation;
  const next = { ...current }, base = { ...current }, input = { ...current };
  const rows = {}, owners = {};
  for (const [field, row] of Object.entries(stacks || {})) {
    const layers = remove ? row.layers.filter(layer => !sameOwner(layer, remove)) : row.layers;
    if (layers.length) rows[field] = { base: row.base, layers };
    const top = layers.at(-1) || row.base;
    put(base, field, row.base);
    put(next, field, top);
    owners[field] = top.owner;
    // A doctrine cannot read or displace the response layer above it.
    const below = add?.ownerKind === "doctrine" ? layers.findLast(layer => layer.ownerKind === "doctrine") : layers.at(-1);
    put(input, field, below || row.base);
  }
  if (project) {
    const fields = new Set(), changed = project(input, field => fields.add(field));
    if (add) {
      for (const field of fields) {
        const row = rows[field], layers = (row?.layers || []).filter(layer => !sameOwner(layer, add));
        const index = add.ownerKind === "doctrine" ?
          layers.findIndex(layer => layer.ownerKind !== "doctrine" && layer.ownerKind !== "target-recovery") : -1;
        const layer = { ...add, ...slot(changed, field) };
        layers.splice(index < 0 ? layers.length : index, 0, layer);
        const baseline = row?.base || stacks?.[field]?.base || { ...slot(current, field), owner: provenance[field] };
        rows[field] = { base: baseline, layers };
        put(next, field, layers.at(-1));
        owners[field] = layers.at(-1).owner;
      }
    } else {
      const baseFields = new Set();
      const changedBase = stacks ? project(base, field => baseFields.add(field)) : changed;
      for (const field of [...fields, ...baseFields]) {
        const value = slot(baseFields.has(field) ? changedBase : changed, field);
        delete rows[field];
        put(base, field, value);
        put(next, field, value);
        owners[field] = baseOwner;
      }
    }
  }
  const repaired = repair && repairReferences(base, next, rows, provenance, owners, repair);
  if (constraint && constraint(next) && !rows.focusWidth)
    rows.focusWidth = { base: { ...slot(base, "focusWidth"), owner: owners.focusWidth ?? provenance.focusWidth }, layers: [] };
  return { next, base, owners, stacks: Object.keys(rows).length ? rows : undefined, repaired };
}

// A materialized hull order is not an independently authored module order.
function inheritModuleOwners(row, operation, provenance, fields, keep = []) {
  if (!operation.add) for (const field of Object.keys(row.owners))
    if (!Object.hasOwn(provenance || {}, field) && !Object.hasOwn(fields || {}, field) &&
        !row.stacks?.[field]?.layers.length && !keep.includes(field)) row.owners[field] = undefined;
  return row;
}

// Walk the standing order and each ownership boundary, not just the published order.
// Cross-field fallbacks belong to the layer that made them necessary.
function repairReferences(base, next, rows, provenance, owners, { type, target, group, moved = false, baseOwner }) {
  const fields = ["targetId", "targetIds", "signalTargetId", "mode", "active", "enabled", "firePolicy", "effect", "concealBands", "projectBands",
    "syncGroupId", "syncSystem", "strategy"];
  const writes = new Set(), boundaries = [];
  for (const field of fields) for (const layer of rows[field]?.layers || [])
    if (!boundaries.some(owner => sameOwner(owner, layer))) boundaries.push(layer);
  const priority = layer => layer.ownerKind === "doctrine" ? 0 : 1;
  boundaries.sort((a, b) => priority(a) - priority(b) || (a.owner?.at ?? 0) - (b.owner?.at ?? 0));
  // A renewed layer can have an older provenance clock; the stack decides precedence.
  const ordered = [];
  while (boundaries.length) {
    const index = boundaries.findIndex(owner => fields.every(field => {
      const layers = rows[field]?.layers;
      const i = layers?.findIndex(layer => sameOwner(layer, owner)) ?? -1;
      return i < 1 || layers.slice(0, i).every(layer => ordered.some(entry => sameOwner(entry, layer)));
    }));
    ordered.push(boundaries.splice(Math.max(0, index), 1)[0]);
  }
  const raw = { ...base }, state = { ...base };
  for (const owner of [null, ...ordered]) {
    if (owner) for (const field of fields) {
      const entry = rows[field]?.layers.find(layer => sameOwner(layer, owner));
      if (entry) { put(raw, field, entry); put(state, field, entry); }
    }
    const write = (field, value) => {
      const current = state[field];
      if (Object.is(current, value) || Array.isArray(current) && Array.isArray(value) &&
          current.length === value.length && current.every((item, index) => item === value[index])) return;
      state[field] = value;
      writes.add(field);
      const row = rows[field];
      if (!owner) {
        base[field] = value;
        if (row) rows[field] = { ...row, base: { ...row.base, value, owner: baseOwner ?? row.base.owner } };
        if (baseOwner) owners[field] = baseOwner;
        return;
      }
      const layers = row?.layers.slice() || [];
      const i = layers.findIndex(entry => sameOwner(entry, owner));
      if (i !== -1) layers[i] = { ...layers[i], value };
      else {
        const after = layers.findIndex(entry => ordered.findIndex(layer => sameOwner(layer, entry)) > ordered.indexOf(owner));
        const { value: _, ...metadata } = owner;
        layers.splice(after < 0 ? layers.length : after, 0, { ...metadata, value });
      }
      rows[field] = { base: row?.base ?? { ...slot(base, field), owner: owners[field] ?? provenance[field] }, layers };
    };
    const bad = (id, field) => typeof id === "string" && target && !target(id, field);
    if (target) {
      const radioMoves = moved && type === "deceiver" && (raw.effect === "jam" || raw.effect === "project");
      const badSingle = bad(raw.targetId, "targetId"), badSignal = !radioMoves && bad(raw.signalTargetId, "signalTargetId");
      const usable = raw.targetIds?.some(id => bad(id, "targetIds")) ? raw.targetIds.filter(id => !bad(id, "targetIds")) : raw.targetIds;
      const lost = badSingle || badSignal || usable !== raw.targetIds;
      const id = badSingle ? usable?.[0] ?? null : raw.targetId;
      if (raw.targetIds !== undefined) write("targetIds", usable?.length ? usable : null);
      if (raw.targetId !== undefined) write("targetId", id);
      if (raw.signalTargetId !== undefined) write("signalTargetId", badSignal || radioMoves ? "self" : raw.signalTargetId);
      const uncued = lost && !id && !usable?.length;
      if (raw.mode !== undefined) write("mode", uncued && (raw.mode === "track" || moved) ?
        type === "navigation" ? "coast" : type === "sensor" ? (moved ? "off" : "auto") :
          type === "laser" && !moved ? "auto" : "fixed" : raw.mode);
      if (type === "laser" && raw.firePolicy !== undefined)
        write("firePolicy", uncued && raw.firePolicy === "eliminate" ? "standard" : raw.firePolicy);
      // Remove automatic retargeting from a moved standing cue, but do not assume authority over an enable overlay.
      if (!owner && uncued && moved) {
        if (type === "sensor") write("active", false);
        if (["laser", "shield"].includes(type)) write("enabled", false);
      }
      if (type === "deceiver") for (const [field, value] of [["effect", "none"], ["concealBands", null], ["projectBands", null]])
        if (raw[field] != null) write(field, uncued && moved ? value : raw[field]);
    }
    if (group && raw.syncSystem !== undefined) {
      const needsGroup = raw.syncSystem === "sensor" || raw.syncSystem === "deceiver";
      const id = needsGroup && raw.syncGroupId != null ? group(raw.syncSystem, raw.syncGroupId) : null;
      if (raw.syncGroupId !== undefined) write("syncGroupId", id);
      if (raw.strategy !== undefined) write("strategy",
        needsGroup && raw.syncGroupId != null && id == null && raw.strategy.startsWith("sync-") ? "steady" : raw.strategy);
    }
  }
  for (const field of writes) {
    const top = rows[field]?.layers.at(-1);
    put(next, field, top || slot(base, field));
    if (top) owners[field] = top.owner;
  }
  return [...writes];
}

function constrainSensor(mission) {
  if (!(mission.focusWidth > mission.width)) return false;
  mission.focusWidth = mission.width;
  return true;
}
function constrainField(row, field, value, provenance) {
  row.stacks ||= {};
  row.stacks[field] ||= { base: { ...slot(row.base, field), owner: row.owners[field] ?? provenance?.[field] }, layers: [] };
  row.next[field] = value;
}

function has(stacks, selector) {
  return !!stacks && Object.values(stacks).some(row => row.layers.some(layer => sameOwner(layer, selector)));
}
function flightResponse(ship, purpose, id) {
  return ship?.flightLayers?.order.layers.findLast(layer => layer.ownerKind === "flight-response" &&
    (purpose === undefined || layer.purpose === purpose) && (id === undefined || layer.ownerId === id));
}
function flightUnder(ship, layer) {
  const row = ship.flightLayers.order, index = row.layers.indexOf(layer);
  const next = index > 0 ? row.layers[index - 1] : row.base;
  return { ...next.value, owner: next.owner };
}
function flightBelow(ship, owner) {
  const row = ship.flightLayers?.order;
  if (!row || !owner) return undefined;
  const top = row.layers.at(-1), lower = row.layers.findLast(layer => !sameOwner(layer, owner));
  if (top === lower) return { ...continuingGuidance(ship), owner: ship.flightOwner };
  const entry = lower || row.base;
  return { ...entry.value, owner: entry.owner };
}

function ownsSavedFlight(stacks, revision) {
  const row = stacks?.order;
  return !!row && Number.isFinite(revision) && (row.base.value?.savedFlightRevision === revision ||
    row.layers.some((layer, index) => index < row.layers.length - 1 && layer.value?.savedFlightRevision === revision));
}

function reviseFlight(stacks, order) {
  if (!stacks) return undefined;
  const row = stacks.order, layers = row.layers.slice();
  layers[layers.length - 1] = { ...layers.at(-1), value: order };
  const top = layers.at(-1);
  const base = top.purpose === "cover-no-return" || top.purpose === "escape-no-return" ? { ...row.base, value: order } : row.base;
  return { order: { base, layers } };
}
function syncFlightProgress(ship) {
  const top = ship.flightLayers?.order.layers.at(-1);
  if (top && top.value.progress !== ship.flightProgress) top.value.progress = ship.flightProgress;
}

// Derived links use the saved layers as their source; only edited hulls are reindexed.
const indexes = new WeakMap();
const ownerKey = owner => `${owner.ownerKind}:${owner.ownerId}`;
function indexShip(index, ship) {
  for (const entry of index.ships.get(ship) || []) {
    entry.targets.delete(ship);
    if (!entry.targets.size) {
      const entries = index.issuers.get(entry.ownerShipId);
      entries.delete(ownerKey(entry));
      if (!entries.size) index.issuers.delete(entry.ownerShipId);
    }
  }
  index.ships.delete(ship);
  const visit = stacks => {
    if (!stacks) return;
    for (const field in stacks) for (const layer of stacks[field].layers) {
      let issuer = index.issuers.get(layer.ownerShipId);
      if (!issuer) index.issuers.set(layer.ownerShipId, issuer = new Map());
      const key = ownerKey(layer);
      let entry = issuer.get(key);
      if (!entry) {
        const { ownerShipId, ownerId, ownerKind, expiry } = layer;
        issuer.set(key, entry = { ownerShipId, ownerId, ownerKind, expiry, targets: new Set() });
      } else entry.expiry = layer.expiry;
      entry.targets.add(ship);
      let entries = index.ships.get(ship);
      if (!entries) index.ships.set(ship, entries = new Set());
      entries.add(entry);
    }
  };
  for (const type in ship.missionLayers) visit(ship.missionLayers[type]);
  visit(ship.flightLayers);
  visit(ship.responseLayers);
  if (ship.inventory) for (const module of ship.inventory) {
    visit(module.missionLayers);
    visit(module.taskLayers);
    visit(module.syncedLaserLayers);
  }
}
function indexFor(world) {
  let index = indexes.get(world);
  if (!index) {
    indexes.set(world, index = { ships: new Map(), issuers: new Map() });
    for (const ship of world.ships) indexShip(index, ship);
  }
  return index;
}
function reindex(world, ship, adding = false) {
  if (!world) return;
  const index = indexes.get(world);
  if (index) indexShip(index, ship);
  else if (adding) indexFor(world);
}
function remoteTargets(world, ship, selector) {
  const issuer = world && indexFor(world).issuers.get(selector.ownerShipId);
  let result;
  if (issuer) for (const entry of issuer.values()) if (sameOwner(entry, selector))
    for (const target of entry.targets) if (target !== ship) (result ||= new Set()).add(target);
  return result;
}
function hasIssuer(world, id) { return world ? indexFor(world).issuers.has(id) : false; }
function issued(world, ship) { return world && indexFor(world).issuers.get(ship.id); }
function responseDeadline(ship, after, world) {
  let deadline = Infinity;
  if (ship.flightLayers) for (const layer of ship.flightLayers.order.layers)
    if (layer.expiry?.at > after + 1e-8) deadline = Math.min(deadline, layer.expiry.at);
  if (ship.alive && ship.captain?.program.responses.some(r => r.mutualAid))
    deadline = Math.min(deadline, (Math.floor(after * 2 + 1e-8) + 1) / 2);
  const owners = issued(world, ship);
  if (owners) for (const response of owners.values())
    if (response.ownerKind === "response") {
      const next = response.expiry.at ?? response.expiry.notBefore;
      if (next > after + 1e-8) deadline = Math.min(deadline, next);
    }
  return deadline;
}
function responseExpiry(ship, id, world) {
  if (!ship) return undefined;
  if (world) return issued(world, ship)?.get(`response:${id}`)?.expiry;
  const selector = { ownerKind: "response", ownerId: id, ownerShipId: ship.id };
  const expiry = stacks => {
    if (stacks) for (const field in stacks)
      for (const layer of stacks[field].layers) if (sameOwner(layer, selector)) return layer.expiry;
  };
  for (const type in ship.missionLayers) {
    const active = expiry(ship.missionLayers[type]);
    if (active) return active;
  }
  const lifecycle = ship.responseLayers?.[id]?.layers[0];
  if (lifecycle) return lifecycle.expiry;
  for (const module of ship.inventory || []) {
    const active = expiry(module.missionLayers) || expiry(module.taskLayers) || expiry(module.syncedLaserLayers);
    if (active) return active;
  }
}
function responseLifecycle(ship, operation) {
  const { add, remove, recoveryOnly } = operation;
  if (remove && ship.responseLayers) {
    for (const [id, row] of Object.entries(ship.responseLayers))
      if (sameOwner(row.layers[0], remove)) delete ship.responseLayers[id];
    if (!Object.keys(ship.responseLayers).length) delete ship.responseLayers;
  }
  if (add?.ownerKind === "response" && recoveryOnly)
    (ship.responseLayers ||= {})[add.ownerId] = { layers: [add] };
}
function queueRetirement(pending, ship, remove) {
  (pending ||= []).push({ ship, remove });
  return pending;
}

function migrateStandingResponse(world, ship, response, review) {
  if (ship.flightLayers || ship.flightOwner?.id !== response.id) return;
  const saved = review.responses?.[response.id], cover = review.reactions?.cover?.[response.id];
  if (!saved) return;
  let lifecycle;
  if (response.cover && !response.cover.resume && !response.cover.return && cover?.phase &&
      Number.isFinite(cover.lastBeamAt)) {
    const seconds = response.cover.clearSeconds;
    lifecycle = { purpose: "cover-no-return", phase: "withdraw", startedAt: ship.flight.startedAt,
      expiry: { kind: "received-fire-quiet", seconds, requires: ["shield"], at: cover.lastBeamAt + seconds } };
  } else if (response.escape && saved.escaped && saved.flightRevision === (ship.flightRevision || 0) &&
      saved.captainRevision === ship.captain.revision) {
    const startedAt = saved.escapeStartedAt ?? saved.at;
    lifecycle = { purpose: "escape-no-return", startedAt, burnEndsAt: saved.at + (ship.flight.duration ?? Infinity),
      expiry: { kind: "sustain-limit", at: startedAt + (response.escape.sustainSeconds ?? 180) } };
  }
  if (!(lifecycle?.expiry.at > world.time)) return;
  const base = { owner: ship.flightOwner, value: { flight: ship.flight,
    ...(ship.flightProgress ? { progress: ship.flightProgress } : {}) } };
  ship.flightLayers = { order: { base, layers: [{ ...base, ...lifecycle,
    ownerKind: "flight-response", ownerShipId: ship.id, ownerId: response.id }] } };
}

function assertSupported(world) {
  const nonempty = row => row && Object.values(row).some(fields => fields && Object.keys(fields).length);
  const unsupported = () => Object.assign(new Error("Legacy temporary captain settings require the original build to finish recovery before resuming here."),
    { code: "SAVE_SCHEMA", status: 409 });
  let legacy;
  for (const ship of world?.ships || []) {
    const state = ship.captain?.doctrineState;
    const review = ship.captainReview;
    const pending = review?.responses;
    const reactions = review?.reactions;
    if (nonempty(state?.held) || nonempty(state?.missions) || state?.flight ||
        reactions?.evasion?.active || reactions?.escapeReturn ||
        reactions?.surfaceSafety?.flight || reactions?.surfaceSafety?.layered ||
        ship.flightLayers?.order.layers.some(layer => layer.ownerKind === "flight-response" && !layer.purpose) ||
        ship.captain?.program?.responses?.some(r => r.cover?.resume && !r.cover.return &&
          reactions?.cover?.[r.id]?.phase === "withdraw" && reactions.cover[r.id].flight) ||
        Object.values(pending || {}).some(row => row.revertPending !== undefined ||
          row.cueEndsAt != null && row.preResponse && !row.preResponse.stack))
      throw unsupported();
    if (reactions?.evasion) {
      const { count, startedAt } = reactions.evasion;
      if (count) review.evasionHistory ??= { count, startedAt };
      delete reactions.evasion;
    }
    if (reactions?.surfaceSafety) delete reactions.surfaceSafety;
    if (review) for (const response of ship.captain?.program?.responses || [])
      migrateStandingResponse(world, ship, response, review);
    if (reactions?.cover) for (const row of Object.values(reactions.cover)) {
      delete row.phase;
      delete row.appliedPhase;
    }
    if (pending) for (const [id, row] of Object.entries(pending)) {
      if (row.cueEndsAt !== undefined || row.preResponse) {
        let rows = (legacy ||= new Map()).get(ship.id);
        if (!rows) legacy.set(ship.id, rows = new Map());
        rows.set(id, { row, found: false });
      }
      delete row.escapeStartedAt;
      delete row.escaped;
    }
    if (review) delete review.timedActionEnd;
  }
  if (!legacy) return;
  for (const ship of world.ships) {
    const visit = stacks => {
      if (stacks) for (const field in stacks) for (const layer of stacks[field].layers) {
        if (layer.ownerKind !== "response") continue;
        const old = legacy.get(layer.ownerShipId)?.get(layer.ownerId);
        if (!old) continue;
        old.found = true;
        const { row } = old;
        const expiry = layer.expiry;
        expiry.startedAt ??= row.at ?? layer.owner.at;
        if (expiry.kind === "cue") expiry.threat ??= row.threat;
        else expiry.captainRevision ??= row.captainRevision;
        if (row.preResponse) {
          expiry.audit ??= row.preResponse;
          expiry.requires ??= [...new Set([...Object.keys(row.preResponse.hull),
            ...Object.values(row.preResponse.modules).map(m => m.type)])];
        }
      }
    };
    for (const type in ship.missionLayers) visit(ship.missionLayers[type]);
    visit(ship.responseLayers);
    for (const m of ship.inventory || []) {
      visit(m.missionLayers);
      visit(m.taskLayers);
      visit(m.syncedLaserLayers);
    }
  }
  for (const rows of legacy.values()) for (const { row, found } of rows.values()) {
    if (row.cueEndsAt != null && !found) throw unsupported();
    delete row.cueEndsAt;
    delete row.preResponse;
  }
}

module.exports = { plan, inheritModuleOwners, has, sameOwner, flightResponse, flightUnder, flightBelow, ownsSavedFlight, reviseFlight, syncFlightProgress, constrainSensor, constrainField, reindex, remoteTargets, hasIssuer, issued, responseDeadline, responseExpiry, responseOwners, responseLifecycle,
  queueRetirement, assertSupported, restoreIndex: indexFor };
