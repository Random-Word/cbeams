"use strict";
// Cumulative CORE counters are differenced at existing publication seams.
// Counts are aim evaluations, not hypothetical cadence opportunities.
function copy(value) {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) out[i] = copy(value[i]);
    return out;
  }
  const out = {};
  for (const key in value) {
    const v = value[key];
    if (v !== undefined) out[key] = copy(v);
  }
  return out;
}
const ledgerTargets = 8;
const newLedger = () => ({ pulsesEmitted: 0, firstFireAt: null, lastFireAt: null, targets: [], omittedTargets: 0, omittedPulses: 0 });
// Same retention order as the engine counters: pulses, then eligible or specifically blocked
// targets, ahead of bearing-only/stale hypotheses that cannot qualify without fresh ranging.
const evidenceOnly = new Set(["ranged-track-required", "stale-track", "target-layer"]);
const rank = (pulses, eligible, withheld) => pulses > 0 ? 2 : eligible > 0 ||
  Object.keys(withheld || {}).some(reason => withheld[reason] > 0 && !evidenceOnly.has(reason)) ? 1 : 0;
function begin(w, side) {
  for (const ship of w.ships) if (!side || ship.side === side) {
    ship.fireControl = { startTime: w.time, endTime: w.time, targets: [], omittedEvaluations: 0 };
  }
}
function accept(w, ship, counters, origin = 0, at = w.time) {
  if (!counters) return;
  const source = counters.startedAt + origin, previous = ship.fireControlBaseline;
  const baseline = previous?.source === source ? previous : null;
  const report = ship.fireControl ||= { startTime: w.time, endTime: w.time, targets: [], omittedEvaluations: 0 };
  report.endTime = at;
  if (counters.moduleTargetCoverage) report.moduleTargetCoverage = counters.moduleTargetCoverage;
  const delta = (n, old) => Math.max(0, n - (old || 0));
  if (Number.isFinite(counters.pulsesEmitted))
    report.pulsesEmitted = (report.pulsesEmitted || 0) + delta(counters.pulsesEmitted, baseline?.pulsesEmitted);
  if (counters.modules) {
    report.modules ||= {};
    for (const [id, incoming] of Object.entries(counters.modules)) {
      const pulses = delta(incoming.pulsesEmitted, baseline?.modules?.[id]?.pulsesEmitted);
      if (!pulses) continue;
      const row = report.modules[id] ||= { pulsesEmitted: 0 };
      row.pulsesEmitted += pulses;
      for (const field of ["lastFireAt", "nextFire"]) if (Number.isFinite(incoming[field])) row[field] = incoming[field] + origin;
    }
  }
  for (const incoming of counters.targets) {
    const old = baseline?.targets.find(t => t.contactId === incoming.contactId);
    const pulses = delta(incoming.pulsesEmitted, old?.pulsesEmitted);
    const evaluated = delta(incoming.evaluated, old?.evaluated);
    const withheld = Object.fromEntries(Object.entries(incoming.withheld).map(([k, n]) => [k, delta(n, old?.withheld[k])]));
    if (!pulses && !evaluated && !Object.values(withheld).some(Boolean)) continue;
    let row = report.targets.find(t => t.contactId === incoming.contactId);
    if (!row) {
      if (report.targets.length >= 64) {
        let index = -1, worst = rank(pulses, delta(incoming.eligible, old?.eligible), withheld);
        report.targets.forEach((t, i) => { const r = rank(t.pulsesEmitted, t.eligible, t.withheld); if (r < worst) { worst = r; index = i; } });
        if (index < 0) { report.omittedEvaluations += evaluated; continue; }
        report.omittedSummaryEvaluations = (report.omittedSummaryEvaluations || 0) + report.targets[index].evaluated;
        report.targets.splice(index, 1);
      }
      report.targets.push(row = { contactId: incoming.contactId, pulsesEmitted: 0, evaluated: 0, eligible: 0, withheld: {} });
    }
    for (const key of ["firePolicy", "maxEvidenceAge", "evidenceAge", "uncertaintyRadiusKm"])
      if (incoming[key] !== undefined) row[key] = copy(incoming[key]);
    if (withheld["pulse-reach"] && incoming.reach) row.reach = copy(incoming.reach);
    if (withheld["target-occluded"] && incoming.occlusion) {
      row.occlusion = copy(incoming.occlusion);
      if (Number.isFinite(row.occlusion.blocker?.evidenceEpoch)) row.occlusion.blocker.evidenceEpoch += origin;
      if (Number.isFinite(row.occlusion.relation?.at)) row.occlusion.relation.at += origin;
    }
    if (withheld["friendly-beam-obstruction"] && incoming.friendlyObstruction) {
      row.friendlyObstruction = copy(incoming.friendlyObstruction);
      if (Number.isFinite(row.friendlyObstruction.blocker?.evidenceEpoch)) row.friendlyObstruction.blocker.evidenceEpoch += origin;
      if (Number.isFinite(row.friendlyObstruction.relation?.at)) row.friendlyObstruction.relation.at += origin;
      if (Number.isFinite(row.friendlyObstruction.relation?.knowledgeEpoch)) row.friendlyObstruction.relation.knowledgeEpoch += origin;
    }
    if (pulses) { row.firedEvidenceAge = incoming.firedEvidenceAge; row.firedUncertaintyRadiusKm = incoming.firedUncertaintyRadiusKm; }
    if (Number.isFinite(incoming.firstFireAt))
      row.firstFireAt = Math.min(row.firstFireAt ?? Infinity, incoming.firstFireAt + origin);
    for (const key of ["at", "evidenceEpoch", "lastFireAt"])
      if (Number.isFinite(incoming[key])) row[key] = incoming[key] + origin;
    row.pulsesEmitted += pulses; row.evaluated += evaluated;
    row.eligible += delta(incoming.eligible, old?.eligible);
    for (const [key, count] of Object.entries(withheld)) if (count) row.withheld[key] = (row.withheld[key] || 0) + count;
    if (incoming.modules) {
      row.modules ||= {};
      for (const [id, next] of Object.entries(incoming.modules)) {
        const prior = old?.modules?.[id], module = row.modules[id] ||= { pulsesEmitted: 0, evaluated: 0, eligible: 0, withheld: {} };
        for (const key of ["pulsesEmitted", "evaluated", "eligible"]) module[key] += delta(next[key], prior?.[key]);
        for (const [reason, count] of Object.entries(next.withheld))
          module.withheld[reason] = (module.withheld[reason] || 0) + delta(count, prior?.withheld?.[reason]);
      }
    }
  }
  report.omittedEvaluations += delta(counters.omittedEvaluations, baseline?.omittedEvaluations);
  // Lifetime own-emission ledger across windows: pulses spent per contact, never hits.
  const hullPulses = Number.isFinite(counters.pulsesEmitted) ? delta(counters.pulsesEmitted, baseline?.pulsesEmitted) : 0;
  if (hullPulses) (ship.fireLedger ||= newLedger()).pulsesEmitted += hullPulses;
  for (const incoming of counters.targets) {
    const old = baseline?.targets.find(t => t.contactId === incoming.contactId);
    const pulses = delta(incoming.pulsesEmitted, old?.pulsesEmitted);
    if (!pulses) continue;
    const ledger = ship.fireLedger ||= newLedger();
    let row = ledger.targets.find(t => t.contactId === incoming.contactId);
    if (!row) {
      if (ledger.targets.length >= ledgerTargets) {
        const least = ledger.targets.reduce((m, t, i) => t.pulsesEmitted < ledger.targets[m].pulsesEmitted ? i : m, 0);
        ledger.omittedTargets++; ledger.omittedPulses += ledger.targets[least].pulsesEmitted;
        ledger.targets.splice(least, 1);
      }
      ledger.targets.push(row = { contactId: incoming.contactId, pulsesEmitted: 0, firstFireAt: null, lastFireAt: null });
    }
    row.pulsesEmitted += pulses;
    if (!Number.isFinite(counters.pulsesEmitted)) ledger.pulsesEmitted += pulses;
    const first = Number.isFinite(incoming.firstFireAt) ? incoming.firstFireAt + origin : at;
    const last = Number.isFinite(incoming.lastFireAt) ? incoming.lastFireAt + origin : at;
    row.firstFireAt = Math.min(row.firstFireAt ?? Infinity, first); row.lastFireAt = Math.max(row.lastFireAt ?? -Infinity, last);
    ledger.firstFireAt = Math.min(ledger.firstFireAt ?? Infinity, first); ledger.lastFireAt = Math.max(ledger.lastFireAt ?? -Infinity, last);
  }
  ship.fireControlBaseline = { source, targets: copy(counters.targets), omittedEvaluations: counters.omittedEvaluations,
    pulsesEmitted: counters.pulsesEmitted ?? null, ...(counters.modules ? { modules: copy(counters.modules) } : {}) };
  const sideReport = w.planningSchedule?.[ship.side]?.execution?.report ?? w.turnReport?.sides[ship.side];
  if (sideReport && (report.targets.length || report.pulsesEmitted)) {
    const ownReport = sideReport.ships[ship.id] ||= { counts: {}, firstAt: w.time, lastAt: w.time };
    ownReport.fireControl = copy(report);
  }
}
function noteEmission(w, event) {
  const ship = w.ships.find(s => s.id === event.shipId && s.side === event.side);
  if (!ship) return;
  const ledger = ship.fireLedger ||= newLedger();
  const measured = n => Number.isFinite(n) ? n : null;
  const sample = { at: event.at, contactId: event.contactId,
    evidenceEpoch: measured(event.evidenceEpoch), positionSigmaKm: measured(event.predictedSigma),
    trackAgeSeconds: measured(event.trackAge), predictedHitProbability: measured(event.hitProbability),
    estimatedRangeKm: measured(event.estimatedRangeKm) };
  if (!ledger.firstShotEvidence && Number.isFinite(sample.estimatedRangeKm) &&
      (!Number.isFinite(ledger.firstFireAt) || event.at <= ledger.firstFireAt))
    ledger.firstShotEvidence = { ...sample, basis: "own launch to delivered predicted intercept; not true target distance" };
  const quality = ledger.emissionQuality ||= { pulsesRecorded: 0, targets: [], omittedTargetSegments: 0 };
  let target = quality.targets.find(t => t.contactId === event.contactId);
  if (!target) {
    if (quality.targets.length >= ledgerTargets) {
      const least = quality.targets.reduce((m, t, i) => t.pulsesRecorded < quality.targets[m].pulsesRecorded ? i : m, 0);
      quality.targets.splice(least, 1); quality.omittedTargetSegments++;
    }
    quality.targets.push(target = { contactId: event.contactId, pulsesRecorded: 0 });
  }
  for (const row of [quality, target]) {
    row.pulsesRecorded++;
    // Separate copies: canonical state must not alias one record from several slots.
    if (!row.first || event.at < row.first.at) row.first = { ...sample };
    if (!row.last || event.at >= row.last.at) row.last = { ...sample };
    for (const key of ["positionSigmaKm", "trackAgeSeconds", "predictedHitProbability"]) {
      if (!Number.isFinite(sample[key])) continue;
      const stat = row[key] ||= { measured: 0, sum: 0, min: sample[key], max: sample[key] };
      stat.measured++; stat.sum += sample[key];
      stat.min = Math.min(stat.min, sample[key]); stat.max = Math.max(stat.max, sample[key]);
    }
  }
}
function playerReport(w, ship) {
  const report = ship.fireControl;
  const targets = (report?.targets || []).filter(t => t.pulsesEmitted > 0).map(t => {
    const row = { contactId: t.contactId, pulsesEmitted: t.pulsesEmitted, withheld: {} };
    for (const key of ["firstFireAt", "lastFireAt", "evidenceEpoch", "firedEvidenceAge", "firedUncertaintyRadiusKm"])
      if (t[key] !== undefined) row[key] = t[key];
    row.modules = Object.fromEntries(Object.entries(t.modules || {}).map(([id, m]) => [id, {
      pulsesEmitted: m.pulsesEmitted }]));
    return row;
  });
  const modules = Object.fromEntries(Object.entries(report?.modules || {}).map(([id, m]) => [id, {
    pulsesEmitted: m.pulsesEmitted, lastFireAt: m.lastFireAt, nextFire: Math.max(w.time, m.nextFire) }]));
  return { startTime: report?.startTime ?? w.turnReport?.startTime ?? w.time, endTime: w.time,
    pulsesEmitted: report?.pulsesEmitted || targets.reduce((n, t) => n + t.pulsesEmitted, 0), targets, modules,
    moduleTargetCoverage: "module-target-emissions-v1", evaluationCoverage: "operator-only" };
}
module.exports = { begin, accept, noteEmission, playerReport };
