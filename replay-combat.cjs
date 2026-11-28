"use strict";
const hitDefinition = "Unique laser pulses causing positive-energy damage to at least one opposing hull. Shield-only interception is not a damaging hit.";
function nativeCounter({ limit = Infinity } = {}) {
  const shots = new Map(), hits = new Set(), rows = {
    a: { shots: 0, hits: 0, firstFireSeconds: null }, b: { shots: 0, hits: 0, firstFireSeconds: null } };
  const sideFor = id => typeof id === "string" && /^[ab]-/.test(id) ? id[0] : null;
  return {
    observe(chunk, origin) {
      for (const event of chunk.events || []) {
        if (typeof event.pulseId !== "string") continue;
        const actor = sideFor(event.actorId), target = sideFor(event.bodyId);
        const key = `${origin}:${event.actorId}:${event.pulseId}`;
        if (event.type === "fire" && actor && !shots.has(key)) {
          shots.set(key, actor); rows[actor].shots++;
          rows[actor].firstFireSeconds = Math.min(rows[actor].firstFireSeconds ?? Infinity, origin + event.time);
        }
        if (event.type === "damage" && actor && target && actor !== target && event.energy > 0) hits.add(key);
        if (shots.size + hits.size > limit)
          throw Object.assign(new Error("Live combat summary capacity exceeded."), { code: "LIVE_REPLAY_CAPACITY" });
      }
    },
    snapshot() {
      const result = { a: { ...rows.a }, b: { ...rows.b } };
      for (const key of hits) if (shots.has(key)) result[shots.get(key)].hits++;
      return result;
    },
  };
}
function boundarySummary(w, start, startTurn, own) {
  return { startTurn, turn: w.turn, start, time: w.time, mode: w.mode, phase: w.phase, score: { ...w.objectives.score },
    rollout: w.lastAdvance ? { agreed: w.lastAdvance.agreedDuration, actual: w.lastAdvance.actualDuration,
      causes: (w.lastAdvance.causes || []).map(c => ({ reason: c.reason, side: c.side })) } : null,
    events: w.events.filter(e => (e.at ?? e.time) > start).slice(-32).map(e => ({
      type: e.type, time: e.at ?? e.time, side: e.side, shipId: e.shipId, status: e.status, reason: e.reason })),
    own };
}
module.exports = { nativeCounter, boundarySummary, hitDefinition };
