"use strict";
const sideFor = id => typeof id === "string" && /^[ab]-/.test(id) ? id[0] : null;
const finite = value => Number.isFinite(value) ? value : null;
const keyFor = (origin, pulseId) => `${origin}:${pulseId}`;
function stats(values) {
  values = values.filter(Number.isFinite);
  return { count: values.length, min: values.length ? Math.min(...values) : null,
    max: values.length ? Math.max(...values) : null,
    mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null };
}
function laserOutcomes({ pulseLimit = 100000, engagementLimit = 64 } = {}) {
  const pulses = new Map(), withheld = new Map(), seen = new Set();
  let unassociatedOcclusions = 0;
  function receipt(event, origin, absolute = false) {
    const time = absolute ? event.time : origin + event.time;
    const identity = JSON.stringify([origin, event.type, time, event.pulseId, event.actorId,
      event.bodyId, event.moduleId, event.energy, event.bankCost, event.capacity]);
    if (seen.has(identity)) return;
    seen.add(identity);
    if (seen.size > pulseLimit * 32) throw new Error("Laser outcome audit capacity exceeded.");
    const side = sideFor(event.actorId);
    if (event.type === "fire-withheld" && side) {
      const key = `${side}:${event.reason || "unknown"}`;
      const row = withheld.get(key) || { side, reason: event.reason || "unknown", count: 0 };
      row.count++; withheld.set(key, row); return;
    }
    if (typeof event.pulseId !== "string") {
      if (event.type === "beam-occulted") unassociatedOcclusions++;
      return;
    }
    const key = keyFor(origin, event.pulseId);
    if (event.type === "fire" && side && !pulses.has(key)) {
      if (pulses.size >= pulseLimit) throw new Error("Laser outcome audit capacity exceeded.");
      const range = [event.predictedX, event.predictedY, event.originX, event.originY].every(Number.isFinite) ?
        Math.hypot(event.predictedX - event.originX, event.predictedY - event.originY) : null;
      pulses.set(key, { key, origin, pulseId: event.pulseId, side, actorId: event.actorId,
        contactId: event.contactId ?? null, firedAt: time, emittedEnergy: finite(event.energy),
        rangeAtEmissionKm: range, rangeBasis: "origin-to-predicted-aim; not authenticated target range",
        track: { sigmaKm: finite(event.predictedSigma), ageSeconds: finite(event.trackAge),
          hitProbability: finite(event.hitProbability), confidence: finite(event.confidence),
          source: event.trackSource ?? null, observedShieldFacing: event.observedShieldFacing ?? null,
          firePolicy: event.firePolicy ?? "threshold", aimPattern: event.aimPattern ?? null },
        targetAtEmission: null, intersections: [], shields: [], damage: [], resolution: null });
    }
    const pulse = pulses.get(key);
    if (!pulse) return;
    const common = { time, bodyId: event.bodyId ?? null, energy: finite(event.energy),
      targetPose: event.targetPose ?? null };
    if (event.type === "damage") pulse.damage.push(common);
    if (event.type === "shield") pulse.shields.push({ ...common, moduleId: event.moduleId ?? null,
      bankCost: finite(event.bankCost), capacityAfter: finite(event.capacity) });
    if (["hit", "beam-tail"].includes(event.type)) pulse.intersections.push({ ...common,
      type: event.type, offsetKm: finite(event.offset), widthKm: finite(event.width) });
    if (event.type === "miss") pulse.resolution = { ...pulse.resolution, escapedAt: time, hit: event.hit };
    if (event.type === "pulse-resolved") pulse.resolution = { ...pulse.resolution, resolvedAt: time,
      hit: event.hit, missDistanceKm: finite(event.missDistance), endedBy: event.endedBy ?? null };
    if (event.type === "beam-occulted") pulse.resolution = { ...pulse.resolution, endedBy: "obstacle" };
    if (event.type === "laser-aim") {
      pulse.targetAtEmission = event.truthTarget ? { ...event.truthTarget,
        basis: event.truthTargetBasis || "nearest-ballistic-to-aim-not-authenticated" } : null;
      pulse.shooterModuleIds = event.shooterModuleIds || [];
      if (event.truthTarget && event.origin) pulse.truthTargetRangeKm = Math.hypot(
        event.truthTarget.x - event.origin.x, event.truthTarget.y - event.origin.y);
    }
  }
  const relevant = new Set(["fire", "damage", "shield", "hit", "beam-tail", "miss", "pulse-resolved",
    "beam-occulted", "laser-aim", "fire-withheld"]);
  return {
    observe(chunk, origin) {
      for (const event of chunk.events || []) if (relevant.has(event.type)) receipt(event, origin);
    },
    enrich(event) {
      const origin = event.timeOrigin ?? 0, pulse = pulses.get(keyFor(origin, event.pulseId));
      if (event.type === "fire" && pulse && (event.actorId !== pulse.actorId ||
          Math.abs(event.time - pulse.firedAt) > 1e-7 || event.energy !== pulse.emittedEnergy))
        throw new Error("Retained truth fire differs from cold replay.");
      // Native damage/shield receipts are authoritative. Enrichment cannot double-count or replace them.
      if (["laser-aim", "hit", "beam-tail", "miss", "pulse-resolved", "beam-occulted"].includes(event.type))
        receipt(event, origin, true);
      return !!pulse;
    },
    snapshot() {
      const rows = [...pulses.values()].map(pulse => {
        const opposing = row => sideFor(row.bodyId) && sideFor(row.bodyId) !== pulse.side && row.energy > 0;
        const hullDamageEnergy = pulse.damage.filter(opposing).reduce((n, r) => n + r.energy, 0);
        const shieldAbsorbedEnergy = pulse.shields.filter(opposing).reduce((n, r) => n + r.energy, 0);
        const capturedEnergy = pulse.intersections.filter(opposing).reduce((n, r) => n + r.energy, 0);
        let outcome = "occluded/other", reason = "no published terminal/intersection evidence";
        if (hullDamageEnergy > 0) { outcome = "hull-damage"; reason = "positive opposing hardware damage"; }
        else if (shieldAbsorbedEnergy > 0) { outcome = "shield-intercepted"; reason = "opposing shield absorption without hull damage"; }
        else if (pulse.resolution?.endedBy === "obstacle") reason = "physical obstacle";
        else if (!pulse.intersections.length && !pulse.damage.length && !pulse.shields.length &&
            pulse.resolution?.hit === false && pulse.resolution?.escapedAt != null) {
          outcome = "missed"; reason = "escaped without a recorded intersection";
        } else if (pulse.intersections.length || pulse.damage.length || pulse.shields.length)
          reason = "intersection without positive opposing damage/absorption";
        return { ...pulse, outcome, reason, hullDamageEnergy, shieldAbsorbedEnergy, capturedEnergy };
      });
      function summarize(selected) {
        return { pulses: selected.length, outcomes: Object.fromEntries(
          ["hull-damage", "shield-intercepted", "missed", "occluded/other"].map(
            outcome => [outcome, selected.filter(p => p.outcome === outcome).length])),
        emittedEnergy: selected.reduce((n, p) => n + (p.emittedEnergy || 0), 0),
        hullDamageEnergy: selected.reduce((n, p) => n + p.hullDamageEnergy, 0),
        shieldAbsorbedEnergy: selected.reduce((n, p) => n + p.shieldAbsorbedEnergy, 0),
        capturedEnergy: selected.reduce((n, p) => n + p.capturedEnergy, 0),
        rangeAtEmissionKm: stats(selected.map(p => p.rangeAtEmissionKm)),
        truthTargetRangeKm: stats(selected.map(p => p.truthTargetRangeKm)),
        trackSigmaKm: stats(selected.map(p => p.track.sigmaKm)),
        trackAgeSeconds: stats(selected.map(p => p.track.ageSeconds)),
        predictedHitProbability: stats(selected.map(p => p.track.hitProbability)) };
      }
      const engagements = new Map(), shieldRows = new Map();
      for (const pulse of rows) {
        const key = JSON.stringify([pulse.origin, pulse.actorId, pulse.contactId]);
        if (!engagements.has(key)) engagements.set(key, []);
        engagements.get(key).push(pulse);
        for (const hit of pulse.shields) if (hit.energy > 0) {
          const shieldKey = JSON.stringify([hit.bodyId, hit.moduleId]);
          const row = shieldRows.get(shieldKey) || { bodyId: hit.bodyId, moduleId: hit.moduleId,
            hits: 0, absorbedEnergy: 0, bankCost: 0, minCapacityAfter: Infinity,
            firstAt: Infinity, lastAt: -Infinity };
          row.hits++; row.absorbedEnergy += hit.energy; row.bankCost += hit.bankCost || 0;
          if (hit.capacityAfter != null) row.minCapacityAfter = Math.min(row.minCapacityAfter, hit.capacityAfter);
          row.firstAt = Math.min(row.firstAt, hit.time); row.lastAt = Math.max(row.lastAt, hit.time);
          shieldRows.set(shieldKey, row);
        }
      }
      const ordered = [...engagements.values()].sort((a, b) => b.length - a.length);
      return { version: 1, energyUnits: "engine energy units (not SI joules)",
        classification: "Exclusive priority: opposing damage, opposing shield-only, proven no-intersection escape, occluded/other. A residual miss event after a hit is not a miss.",
        targetIdentity: "Truth aim association is diagnostic, not authenticated fire-control identity.",
        nativeOcclusionsWithoutPulseId: unassociatedOcclusions,
        sides: Object.fromEntries(["a", "b"].map(side => [side, { ...summarize(rows.filter(p => p.side === side)),
          withheld: [...withheld.values()].filter(r => r.side === side) }])),
        engagements: ordered.slice(0, engagementLimit).map(group => ({ origin: group[0].origin,
          side: group[0].side, actorId: group[0].actorId, contactId: group[0].contactId,
          firstAt: Math.min(...group.map(p => p.firedAt)), lastAt: Math.max(...group.map(p => p.firedAt)),
          ...summarize(group) })),
        engagementCoverage: { total: ordered.length, retained: Math.min(ordered.length, engagementLimit),
          omittedPulses: ordered.slice(engagementLimit).reduce((n, group) => n + group.length, 0) },
        shields: [...shieldRows.values()].slice(0, 128).map(row => ({ ...row,
          minCapacityAfter: finite(row.minCapacityAfter) })),
        shieldCoverage: { total: shieldRows.size, retained: Math.min(shieldRows.size, 128) },
        pulses: rows };
    },
  };
}
async function enrichFromLedger(counter, dir, { matchId, buildId, time }) {
  const fs = require("node:fs/promises"), path = require("node:path");
  try { await fs.access(dir); } catch (error) {
    if (error.code === "ENOENT") return { available: false, reason: "No retained truth ledger; unproven outcomes remain occluded/other." };
    throw error;
  }
  const { readLedger } = require("./truth-ledger.cjs"), executions = new Map();
  for await (const event of readLedger(dir)) {
    if (event.kind === "header" && (event.matchId !== matchId || event.buildId !== buildId))
      throw new Error("Retained truth ledger identity differs from archive.");
    if (event.type?.startsWith("execution-") && event.execution) executions.set(event.execution, event.type);
  }
  let matchedFires = 0, ignoredUnaccepted = 0;
  for await (const event of readLedger(dir)) {
    if (event.kind !== "event") continue;
    if (event.execution && executions.get(event.execution) !== "execution-accepted" || event.time > time) {
      ignoredUnaccepted++; continue;
    }
    const matched = counter.enrich(event);
    if (event.type === "fire" && matched) matchedFires++;
  }
  let writerStatus = null;
  try { writerStatus = JSON.parse(await fs.readFile(path.join(dir, "status.json"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  return { available: true, source: "retained operator truth ledger; no replay instrumentation/configuration changes",
    matchedFires, ignoredUnaccepted, writerStatus };
}
module.exports = { laserOutcomes, enrichFromLedger };
