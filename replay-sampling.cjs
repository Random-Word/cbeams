"use strict";
const { cloneJSON: copy, deepEqual, formatScalar } = require("./json-snapshot.js");
const discontinuityEvent = event => /translation|damage|destroy|kill|burnout|captur|acquir|pickup|dropped|extract|merg|separat|flight|captain|lost|time-limit|arrived|localized|^pattern-(?:independent-departure|departure-released)$/.test(event.type);

function signature(w, eventRevision = 0) {
  const score = w.objectives && w.objectives.score;
  let out = (w.phase || "") + "\x1f" + (score ? score.a + ":" + score.b : "") + "\x1f" + eventRevision;
  const ships = w.ships;
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i], fp = s.flightProgress;
    out += "\x1e" + s.id + (s.alive ? "1" : "0") + (s.layer || 0) + ":" + (s.layerSegment || 0) + ":" +
      (s.flight ? s.flight.mode : "") + ":" + (s.flightRevision || 0) + ":" +
      (fp ? fp.index + ":" + fp.status : "") + ":" + (s.extraction ? s.extraction.status : "");
    const inv = s.inventory;
    for (let j = 0; j < inv.length; j++) {
      const m = inv[j];
      out += "\x1f" + m.id + ":" + m.hp;
      if (m.cargo != null) out += ":" + (typeof m.cargo === "object" ? formatScalar(m.cargo) : m.cargo);
    }
  }
  const relics = w.relics || (w.relic ? [w.relic] : null);
  if (relics) {
    for (let i = 0; i < relics.length; i++) {
      const r = relics[i];
      out += "\x1d" + (r.kind || "") + ":" + (r.bodyId || "") + ":" + (r.moduleId || "") + ":" + (r.carrierId || "");
    }
  }
  return out;
}
function snapshotEquals(last, w, revision) {
  const score = w.objectives && w.objectives.score;
  const ships = w.ships;
  const relics = w.relics || (w.relic ? [w.relic] : null);
  const relicCount = relics ? relics.length : 0;
  let k = 0;
  if (last[k++] !== w.phase) return false;
  if (last[k++] !== (score ? score.a : undefined)) return false;
  if (last[k++] !== (score ? score.b : undefined)) return false;
  if (last[k++] !== revision) return false;
  if (last[k++] !== ships.length) return false;
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i], fp = s.flightProgress, inv = s.inventory;
    if (last[k++] !== s.id || last[k++] !== s.alive || last[k++] !== s.layer || last[k++] !== s.layerSegment ||
      last[k++] !== (s.flight ? s.flight.mode : undefined) || last[k++] !== s.flightRevision ||
      last[k++] !== (fp ? fp.index : undefined) || last[k++] !== (fp ? fp.status : undefined) ||
      last[k++] !== (s.extraction ? s.extraction.status : undefined) || last[k++] !== inv.length) return false;
    for (let j = 0; j < inv.length; j++) {
      const m = inv[j];
      if (last[k++] !== m.id || last[k++] !== m.hp) return false;
      const prevCargo = last[k++];
      if (prevCargo !== m.cargo && (typeof m.cargo !== "object" || typeof prevCargo !== "object" || !deepEqual(prevCargo, m.cargo))) return false;
    }
  }
  if (last[k++] !== relicCount) return false;
  for (let i = 0; i < relicCount; i++) {
    const r = relics[i];
    if (last[k++] !== r.kind || last[k++] !== r.bodyId || last[k++] !== r.moduleId || last[k++] !== r.carrierId) return false;
  }
  return k === last.length;
}
function recordSnapshot(last, w, revision) {
  const score = w.objectives && w.objectives.score;
  const ships = w.ships;
  const relics = w.relics || (w.relic ? [w.relic] : null);
  const relicCount = relics ? relics.length : 0;
  let k = 0;
  last[k++] = w.phase;
  last[k++] = score ? score.a : undefined;
  last[k++] = score ? score.b : undefined;
  last[k++] = revision;
  last[k++] = ships.length;
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i], fp = s.flightProgress, inv = s.inventory;
    last[k++] = s.id; last[k++] = s.alive; last[k++] = s.layer; last[k++] = s.layerSegment;
    last[k++] = s.flight ? s.flight.mode : undefined; last[k++] = s.flightRevision;
    last[k++] = fp ? fp.index : undefined; last[k++] = fp ? fp.status : undefined;
    last[k++] = s.extraction ? s.extraction.status : undefined; last[k++] = inv.length;
    for (let j = 0; j < inv.length; j++) {
      const m = inv[j];
      last[k++] = m.id; last[k++] = m.hp;
      last[k++] = m.cargo && typeof m.cargo === "object" ? copy(m.cargo) : m.cargo;
    }
  }
  last[k++] = relicCount;
  for (let i = 0; i < relicCount; i++) {
    const r = relics[i];
    last[k++] = r.kind; last[k++] = r.bodyId; last[k++] = r.moduleId; last[k++] = r.carrierId;
  }
  last.length = k;
}
function createSampler({ seconds = 5, contactsOf } = {}) {
  let lastTime = -Infinity, initialized = false;
  const last = [];
  let fixes = [], nextFixes = [];
  const pictures = new Set();
  function collectFixes(contacts, owner, time) {
    for (const id in contacts) {
      const c = contacts[id];
      if (c.kind !== "track" || !Number.isFinite(c.x) || c.mergedInto || c.supersededBy ||
          (c.deliveredAt ?? c.receivedAt ?? time) > time) continue;
      nextFixes.push(owner ?? c.ownerId, c.id, c.layer, c.crossFix?.status === "localized");
    }
  }
  return {
    consider(w, forced = false, revision = 0) {
      // Borrow admitted receiver pictures, not projected observations. Only the
      // set of ranged contacts (not their changing positions) breaks cadence.
      nextFixes.length = 0;
      if (contactsOf) for (const ship of w.ships) {
        const contacts = contactsOf(ship);
        if (!contacts || pictures.has(contacts)) continue;
        pictures.add(contacts);
        collectFixes(contacts, ship.id, w.time);
      }
      pictures.clear();
      if (!w.contactBubbles) {
        collectFixes(w.intel?.a?.contacts, undefined, w.time);
        collectFixes(w.intel?.b?.contacts, undefined, w.time);
      }
      const changed = initialized && (!snapshotEquals(last, w, revision) ||
        fixes.length !== nextFixes.length || fixes.some((value, i) => value !== nextFixes[i]));
      if (!forced && !changed && w.time - lastTime < seconds - 1e-8) return null;
      lastTime = w.time;
      initialized = true;
      recordSnapshot(last, w, revision);
      const previous = fixes; fixes = nextFixes; nextFixes = previous;
      return { boundary: forced || changed };
    },
  };
}
const privateReplayEvent = ({ type }) =>
  type === "captain-doctrine-log" || type === "squadron-block-log" || type === "squadron-block-error";
function visibleEvent(event, side) {
  if (privateReplayEvent(event)) return null;
  if (["tactical-interrupt", "strategic-resumed"].includes(event.type)) return null;
  if (event.type === "relic-extracted" && event.side && event.side !== side)
    return { time: event.time, type: event.type, side: event.side };
  return !event.truthOnly && (!event.side || event.side === side) ? copy(event) : null;
}
function recentEvents(events, time, side = "truth", limit = 16) {
  const result = [];
  for (let i = events.length - 1; i >= 0 && result.length < limit; i--) {
    if (privateReplayEvent(events[i])) continue;
    if ((events[i].time ?? 0) > time || (events[i].at ?? events[i].time ?? 0) > time) continue;
    const event = side === "truth" ? copy(events[i]) : visibleEvent(events[i], side);
    if (event) result.push(event);
  }
  return result.reverse();
}

// Geometry is taken only from the recorded emitter or affected own hull.
// Never resolve a private contact ID against the opposing physical fleet.
function combatEffect(event, origin, frame, ships) {
  const time = origin + event.time;
  const affected = ["shield", "damage"].includes(event.type);
  const actor = ships.find(s => s.id === (affected ? event.bodyId : event.actorId));
  if (!actor || !Number.isFinite(time)) return null;
  const body = frame.bodies.find(b => b.id === actor.id);
  const pulse = frame.beams?.find(p => p.id === event.pulseId);
  const layer = affected ? body?.layer ?? actor.layer ?? 0 :
    pulse?.layer ?? (body?.lastTranslation?.time <= time ? body.layer : actor.layer) ?? 0;
  if (event.type === "fire" && [event.originX, event.originY, event.predictedX, event.predictedY].every(Number.isFinite)) {
    return { kind: "shot", time, side: actor.side, layer, x: event.originX, y: event.originY,
      targetX: event.predictedX, targetY: event.predictedY, duration: 0.5,
      basis: "emitted-aim-ray", id: event.pulseId, shipId: actor.id };
  }
  if (["shield", "damage"].includes(event.type) && body && event.energy > 0) {
    return { kind: event.type, time, visibleAt: Math.max(time, origin + frame.time),
      side: actor.side, layer, x: body.x, y: body.y, duration: 1, shipId: actor.id, pulseId: event.pulseId,
      ...(event.type === "shield" ? { heading: event.heading, width: event.width } : { hp: event.energy }) };
  }
  if (event.type === "blast" && [event.x, event.y, event.radius].every(Number.isFinite)) {
    return { kind: "blast", time, side: actor.side, layer, x: event.x, y: event.y,
      radius: event.radius, duration: 1 };
  }
  return null;
}
function perspectiveEffects(effects, side, endTime) {
  return effects.filter(e => e.time <= endTime && (e.visibleAt ?? e.time) <= endTime &&
    (side === "truth" || !e.truthOnly && (!e.side || e.side === side)));
}
function createEffectsCollector() {
  let pending;
  return {
    begin(chunk, origin) {
      pending = { origin, events: chunk.events.filter(e => ["fire", "shield", "damage", "blast"].includes(e.type))
        .slice().sort((a, b) => a.time - b.time), cursor: 0 };
    },
    accept(frame, ships, time) {
      if (!pending || !frame || pending.origin + frame.time > time) return [];
      const effects = [];
      while (pending.cursor < pending.events.length && pending.origin + pending.events[pending.cursor].time <= time) {
        const effect = combatEffect(pending.events[pending.cursor++], pending.origin, frame, ships);
        if (effect) effects.push(effect);
      }
      return effects;
    },
    clear() { pending = null; },
  };
}
module.exports = { signature, createSampler, discontinuityEvent, visibleEvent, recentEvents, privateReplayEvent,
  combatEffect, perspectiveEffects, createEffectsCollector };
