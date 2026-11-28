"use strict";
const Combat = require("./combat-model.js");
const Physical = require("./module-physics.js");
const Fleet = require("./fleet-intelligence.js");
const ContactTargeting = require("./contact-targeting.js");
const Commands = require("./play-commands-core.js");
const TERRAIN_MARGIN = .1, TRACK_MAX_AGE = 180, DEFAULT_ARM_RANGE = 100;
const CORRECTION_MAX_AGE = 10, NO_THRUST = Object.freeze({ x: 0, y: 0 });
const strikeArmingGate = flight => ({ rangeLimitKm: flight.armRange ?? DEFAULT_ARM_RANGE, maxAgeSeconds: TRACK_MAX_AGE });
const physicalFuse = S => S.law?.warheadProximityPolicy === "physical-hull-v1";
const moving = (q, time) => ({ x: q.x + q.vx * (time - q.epoch), y: q.y + q.vy * (time - q.epoch), vx: q.vx, vy: q.vy });
const armed = ship => ship.inventory.some(m => m.type === "warhead" && m.hp > 0);
const strikeDeadline = (flight, plan) => (flight.startedAt ?? plan.startedAt) +
  Commands.strikeGuidanceCapSeconds(flight);
const passLead = (radial, vx, vy) => {
  const v2 = vx * vx + vy * vy;
  return v2 > 1e-18 ? radial / v2 : 0;
};
const predictiveFuse = (flight, S) => flight.mode === "strike" &&
  ["closest-approach-v1", "strike-armed-v1"].includes(S.SENSOR.fusePolicy) &&
  flight.fuseRadius === undefined;
function strikeArming(ship, flight, time, contacts, S) {
  if (S.SENSOR.fusePolicy !== "strike-armed-v1") return true;
  const plan = ship.interceptPlan, execution = plan.execution;
  const mode = flight.arm ?? "terminal";
  let state = execution.arming;
  if (!state || state.shipId !== ship.id) state = execution.arming = {
    shipId: ship.id, mode, startedAt: time, contactId: S.strikeContactId(ship, flight), armedAt: null };
  state.contactId = S.strikeContactId(ship, flight);
  if (state.armedAt === null && armed(ship)) {
    if (mode === "immediate") {
      if (time >= state.startedAt + S.SENSOR.proximityArmingDelay - 1e-9)
        state.armedAt = state.startedAt + S.SENSOR.proximityArmingDelay;
    } else {
      const target = Combat.resolveDeliveredContact(ship, state.contactId,
        ContactTargeting.preserveBubbleScope(contacts, contacts.filter(c => ["track", "cargo"].includes(c.kind))), time);
      if (target && [target.x, target.y, target.vx, target.vy, target.epoch].every(Number.isFinite) &&
        target.epoch <= time) {
        const rangeLimitKm = flight.armRange ?? DEFAULT_ARM_RANGE;
        const goal = S.flightGoal(ship, { mode: "coast", until: {
          contactId: state.contactId, range: rangeLimitKm,
        } }, [], time, contacts);
        if (goal.reached) {
          state.armedAt = time;
          state.pendingEvidence = { localContactId: goal.contactId, observedAt: goal.observedAt,
            rangeKm: goal.distance, rangeLimitKm };
        }
      }
    }
  }
  return state.armedAt !== null;
}
function completion(ship, flight, S) {
  const terminal = flight.mode === "strike";
  if (predictiveFuse(flight, S)) return { completionKind: "fuse-range", fuseMode: "closest-approach", completionRange: S.SENSOR.blastRadius };
  return { completionKind: terminal ? "fuse-range" : "weapon-range",
    ...(terminal && flight.fuseRadius !== undefined ? { fuseMode: "fixed-radius" } : {}),
    completionRange: terminal ? flight.fuseRadius ?? S.SENSOR.proximityRange : flight.range ?? S.RULES.engagementRange };
}
// Rules v18 commanded fuse, decided from this warhead's own delivered estimate only.
// Detonate at the estimated closest approach when it falls inside this guidance
// interval (or has already passed) and the estimated miss is within the blast radius
// plus a one-sigma estimate margin capped at one blast radius.
function closestApproachFuse(ship, flight, time, q, S, canDetonate = true) {
  const execution = ship.interceptPlan.execution, cadence = S.guidanceCadence ?? .05, blast = S.SENSOR.blastRadius;
  const rx = q.x - ship.x, ry = q.y - ship.y, vx = q.vx - ship.vx, vy = q.vy - ship.vy;
  const tStar = passLead(-(rx * vx + ry * vy), vx, vy);
  const sigma = execution.positionSigma, margin = Number.isFinite(sigma) ? Math.min(sigma, blast) : 0;
  const threshold = blast + margin;
  const estimatedMiss = Math.hypot(rx + vx * Math.max(0, tStar), ry + vy * Math.max(0, tStar));
  const estimatedCurrentRange = execution.distance, lead = Math.max(0, tStar);
  const imminent = Number.isFinite(tStar) && tStar <= cadence;
  const inRange = Number.isFinite(estimatedMiss) && estimatedMiss <= threshold;
  const physical = physicalFuse(S);
  if (physical && tStar > cadence) execution.fuseAttempted = false;
  // Optional player gate: withhold the commanded detonation while the propagated sigma exceeds fuseMaxSigma.
  // A missing sigma is unknown, not small, so it withholds too. Physical proximity triggers are unaffected.
  const gate = Number.isFinite(flight.fuseMaxSigma) ? flight.fuseMaxSigma : null;
  const ageGate = Number.isFinite(flight.fuseMaxAge) ? flight.fuseMaxAge : null;
  const sigmaExceeded = gate !== null && !(Number.isFinite(sigma) && sigma <= gate);
  const ageExceeded = ageGate !== null && !(Number.isFinite(execution.targetAge) &&
    execution.targetAge >= 0 && execution.targetAge <= ageGate);
  const withhold = sigmaExceeded || ageExceeded;
  execution.predictedPass = { estimatedClosestApproachAt: time + Math.max(0, tStar), estimatedMiss, threshold,
    estimatedCurrentRange, timeToClosestApproach: lead,
    fires: !physical && canDetonate && imminent && inRange && !withhold,
    ...(physical ? { physicalProximityRequiredKm: blast } : {}),
    ...(gate !== null ? { fuseMaxSigma: gate } : {}),
    ...(ageGate !== null ? { fuseMaxAge: ageGate } : {}),
    ...(gate !== null || ageGate !== null ? { withheld: withhold } : {}) };
  if (!canDetonate || !imminent) return false;
  const record = { mode: "closest-approach", commandedAt: time, detonateAt: time + lead, estimatedMiss, threshold,
    estimatedCurrentRange, timeToClosestApproach: lead,
    positionSigma: Number.isFinite(sigma) ? sigma : null, targetAge: execution.targetAge, targetEpoch: execution.targetEpoch };
  if (!inRange) {
    if (tStar >= 0) execution.lastPass = { ...record, detonateAt: null };
    return false;
  }
  if (withhold) {
    const prior = execution.fuseWithheld;
    execution.fuseWithheld = { reason: sigmaExceeded ? "fuse-withheld-uncertain" : "fuse-withheld-age", firstAt: prior?.firstAt ?? time, at: time,
      evaluations: (prior?.evaluations ?? 0) + 1, estimatedMiss, threshold, positionSigma: record.positionSigma,
      fuseMaxSigma: gate, targetAge: execution.targetAge, targetEpoch: execution.targetEpoch,
      ...(ageGate !== null ? { fuseMaxAge: ageGate, ageExceeded, sigmaExceeded } : {}) };
    return false;
  }
  if (physical && execution.fuseAttempted) return false;
  execution.fuse = record;
  if (physical) {
    execution.fuseAttempted = true;
    return false;
  }
  finish(execution, "detonation-commanded", time, true);
  return true;
}
function terrainBlocker(ship, from, to, start, end, bodies, S) {
  if (S.Space.layer(ship) !== 0) return null;
  if (S.law?.surfaceAvoidancePolicy === "commander-consent-v1")
    return S.firstSurfaceHit(bodies, from, to, start, end - start,
      ship.radius ?? Physical.radius(ship.inventory))?.body.id ?? null;
  return bodies.find(b => Combat.sweptCircle(from, to,
    S.bodyPose(bodies, b.id, start), S.bodyPose(bodies, b.id, end),
    b.radius + (ship.radius ?? Physical.radius(ship.inventory)) + TERRAIN_MARGIN) !== null)?.id ?? null;
}
const terrainClear = (...args) => terrainBlocker(...args) === null;
// Why bounded candidates failed: diagnostic counts only, never a search input.
function reject(S, reason, bodyId) {
  const r = S.rejections;
  if (!r) return null;
  if (bodyId) r.terrain[bodyId] = (r.terrain[bodyId] || 0) + 1;
  else r[reason] = (r[reason] || 0) + 1;
  return null;
}
function deliveredTarget(ship, flight, time, contacts, S) {
  if (flight.mode === "strike") return Combat.resolveDeliveredContact(ship, S.strikeContactId(ship, flight),
    ContactTargeting.preserveBubbleScope(contacts, contacts.filter(c => ["track", "cargo"].includes(c.kind))), time);
  let latest;
  const requested = flight.cargoId || flight.contactId;
  const bound = Fleet.resolveContactId(ship, requested);
  const id = contacts.find(c => !c.supersededBy && c.aliases?.includes(bound))?.id ?? bound;
  for (const c of contacts) if ((c.id === id || c.mergedFrom?.includes(id) || c.aliases?.includes(id)) && !c.mergedInto &&
    !c.supersededBy &&
    ["track", "cargo"].includes(c.kind) && S.Space.sameLayer(ship, c) &&
    (c.deliveredAt ?? c.epoch) <= time &&
    (!latest || Fleet.observationEpoch(c) > Fleet.observationEpoch(latest))) latest = c;
  return latest;
}
function finish(execution, reason, time, complete = false) {
  if (execution.terminalReason) return;
  Object.assign(execution, { terminalReason: reason, endedAt: time, status: complete ? "complete" : "failed" });
  if (complete) execution.complete = true;
}
function terminalUpdate(ship, flight, time, target, S, contacts = []) {
  const plan = ship.interceptPlan, execution = plan.execution;
  if (execution.terminalReason) return;
  const canDetonate = strikeArming(ship, flight, time, contacts, S);
  const observedAt = target && Fleet.observationEpoch(target);
  if (!target || !Number.isFinite(observedAt) || time - observedAt > TRACK_MAX_AGE) {
    if (!armed(ship)) return finish(execution, "warhead-lost", time);
    if (!S.acceleration(ship, flight.emergencyPower === true)) return finish(execution, "propulsion-lost", time);
    if (time >= strikeDeadline(flight, plan) - 1e-8) return finish(execution, "timeout", time);
    execution.phase = "waiting-for-track"; execution.trackWarning = target ? "track-too-old" : "none-yet";
    delete execution.heldGuidance;
    delete execution.sample;
    return;
  }
  delete execution.trackWarning;
  if (!armed(ship)) return finish(execution, "warhead-lost", time);
  const q = moving(target, time), distance = Math.hypot(q.x - ship.x, q.y - ship.y);
  Object.assign(execution, { phase: "terminal", distance, targetEpoch: target.epoch,
    targetAge: time - observedAt, positionSigma: Commands.strikePositionSigma(target, time, S.SENSOR.assumedAcceleration),
    relativeSpeed: Math.hypot(ship.vx - q.vx, ship.vy - q.vy) });
  if (predictiveFuse(flight, S)) {
    const finiteEstimate = Number.isFinite(target.x) && Number.isFinite(target.y) &&
      Number.isFinite(target.vx) && Number.isFinite(target.vy) && Number.isFinite(target.epoch);
    if (closestApproachFuse(ship, flight, time, q, S, canDetonate && finiteEstimate)) return;
    if (time >= strikeDeadline(flight, plan) - 1e-8) return finish(execution, "timeout", time);
    if (!S.acceleration(ship, flight.emergencyPower === true)) finish(execution, "propulsion-lost", time);
    return;
  }
  const previous = execution.sample;
  // Sweep against THIS delivered estimate, never connect two different noisy fixes.
  const sameEstimate = previous?.target && previous.target.id === target.id && previous.target.epoch === target.epoch &&
    previous.target.x === target.x && previous.target.y === target.y && previous.target.vx === target.vx && previous.target.vy === target.vy;
  const crossed = sameEstimate && time > previous.time && Combat.sweptCircle(previous, ship,
    moving(target, previous.time), q, plan.completionRange) !== null;
  execution.sample = { x: ship.x, y: ship.y, time,
    target: { id: target.id, epoch: target.epoch, x: target.x, y: target.y, vx: target.vx, vy: target.vy } };
  if (!physicalFuse(S) && canDetonate && (distance <= plan.completionRange || crossed)) {
    execution.enteredAt ??= time;
    return finish(execution, "reached-fuse-range", time, true);
  }
  if (time >= strikeDeadline(flight, plan) - 1e-8) return finish(execution, "timeout", time);
  if (!S.acceleration(ship, flight.emergencyPower === true))
    finish(execution, "propulsion-lost", time);
}
// Engine fuse command for the current strike leg: an override radius and/or a
// detonation epoch commanded during this guidance interval.
function commandedFuse(ship, flight, time, S) {
  if (!["closest-approach-v1", "strike-armed-v1"].includes(S.SENSOR.fusePolicy)) return null;
  const leg = flight?.mode === "sequence" ? flight.legs?.[ship.flightProgress?.index ?? 0] : flight;
  const execution = ship.interceptPlan?.execution;
  const fuse = execution?.fuse;
  const cadence = S.guidanceCadence ?? .05;
  const current = fuse && Math.abs(fuse.commandedAt - time) <= 1e-9;
  const strikeActive = leg?.mode === "strike" && (S.SENSOR.fusePolicy !== "strike-armed-v1" ||
    current || !["complete", "failed"].includes(ship.flightProgress?.status) && execution?.status !== "failed");
  if (!strikeActive) return null;
  const arming = execution?.arming;
  return { ...(S.SENSOR.fusePolicy === "strike-armed-v1" ? { arming:
    arming?.shipId === ship.id && arming.armedAt !== null ? arming : null } : {}),
    ...(leg.fuseRadius !== undefined ? { fuseRadius: leg.fuseRadius } : {}),
    ...(current ? { at: Math.min(time + cadence, Math.max(time, fuse.detonateAt)), estimatedMiss: fuse.estimatedMiss } : {}) };
}
// Read-only current gates. Retained guidance/fuse diagnostics do not veto a new delivered estimate.
function strikeReadiness(ship, flight, time, contacts, S) {
  const execution = ship.interceptPlan?.execution, reasons = [], at = flight?.startedAt ??
    ship.flightProgress?.startedAt ?? ship.interceptPlan?.startedAt;
  const requestedId = flight && S.strikeContactId(ship, flight);
  const target = requestedId ? Combat.resolveDeliveredContact(ship, requestedId,
    ContactTargeting.preserveBubbleScope(contacts, contacts.filter(c => ["track", "cargo"].includes(c.kind))), time) : null;
  const epoch = target && Fleet.observationEpoch(target);
  const active = flight?.mode === "strike" && !["complete", "failed"].includes(ship.flightProgress?.status) &&
    !execution?.terminalReason;
  const mode = flight?.arm ?? "terminal", armRange = flight?.armRange ?? DEFAULT_ARM_RANGE;
  const arming = execution?.arming;
  const latched = arming?.shipId === ship.id && Number.isFinite(arming.armedAt) && arming.armedAt <= time;
  const isArmed = active && (S.SENSOR.fusePolicy !== "strike-armed-v1" || latched);
  const age = Number.isFinite(epoch) ? time - epoch : null;
  const usable = target && Number.isFinite(age) && age >= 0 && age <= TRACK_MAX_AGE &&
    [target.x, target.y, target.vx, target.vy, target.epoch].every(Number.isFinite) && target.epoch <= time;
  const q = usable ? moving(target, time) : null;
  const range = q ? Math.hypot(q.x - ship.x, q.y - ship.y) : null;
  if (!active) reasons.push("outside-active-strike");
  else {
    if (!armed(ship)) reasons.push("warhead-lost");
    if (!S.acceleration(ship, flight.emergencyPower === true)) reasons.push("propulsion-lost");
    if (Number.isFinite(at) && time >= at + Commands.strikeGuidanceCapSeconds(flight))
      reasons.push("timeout");
    if (!usable) reasons.push(target ? "track-too-old" : "no-fresh-ranged-track");
    if (!isArmed) reasons.push(mode === "immediate" ? "arming-delay" : "terminal-arming-not-latched");
  }
  let pass = null;
  if (active && q && predictiveFuse(flight, S)) {
    const rx = q.x - ship.x, ry = q.y - ship.y, vx = q.vx - ship.vx, vy = q.vy - ship.vy;
    const lead = Math.max(0, passLead(-(rx * vx + ry * vy), vx, vy));
    const sigma = Commands.strikePositionSigma(target, time, S.SENSOR.assumedAcceleration);
    const miss = Math.hypot(rx + vx * lead, ry + vy * lead), blast = S.SENSOR.blastRadius;
    const threshold = blast + (Number.isFinite(sigma) ? Math.min(sigma, blast) : 0);
    if (flight.fuseMaxSigma !== undefined && !(Number.isFinite(sigma) && sigma <= flight.fuseMaxSigma))
      reasons.push("fuse-withheld-uncertain");
    if (flight.fuseMaxAge !== undefined && !(Number.isFinite(age) && age >= 0 && age <= flight.fuseMaxAge))
      reasons.push("fuse-withheld-age");
    if (miss > threshold) reasons.push("estimated-miss-outside-trigger");
    if (lead > (S.guidanceCadence ?? .05)) reasons.push("closest-approach-not-yet");
    pass = { estimatedClosestApproachAt: time + lead, estimatedMissKm: miss, positionSigmaKm: sigma,
      estimatedCurrentRangeKm: range, timeToClosestApproachSeconds: lead,
      thresholdKm: threshold, blastRadiusKm: blast };
  } else if (active && q && range > (flight.fuseRadius ?? S.SENSOR.proximityRange))
    reasons.push("outside-estimated-fuse-range");
  return { at: time, status: reasons.length ? "blocked" : "eligible", reasons,
    requestedId: requestedId ?? null, localId: target?.id ?? null,
    evidence: { observedAt: epoch ?? null, ageSeconds: age, maxAgeSeconds: TRACK_MAX_AGE },
    arming: { mode, armed: isArmed, armedAt: isArmed && latched ? arming.armedAt : null, armRangeKm: armRange,
      rangeKm: range, readyAt: mode === "immediate" && Number.isFinite(at) ? at + S.SENSOR.proximityArmingDelay : null },
    ...(pass ? { pass } : {}),
    authored: { fuseRadius: flight?.fuseRadius ?? null, fuseMaxSigma: flight?.fuseMaxSigma ?? null,
      ...(flight?.fuseMaxAge !== undefined ? { fuseMaxAge: flight.fuseMaxAge } : {}) },
    basis: S.law?.warheadProximityPolicy === "physical-hull-v1" ?
      "Current own strike and receiver-delivered estimate. Detonates only if a live non-allied hull is within 12 km; the preview has no physical detector results." :
      "Current own strike and receiver-delivered estimate. Estimated trigger only, not a detonation or hit. Physical contact/proximity triggers and future survival unchecked." };
}
function terminalForce(ship, flight, bodies, time, target, S, conditional) {
  const age = time - target.epoch;
  const rx = (target.x + target.vx * age) - ship.x, ry = (target.y + target.vy * age) - ship.y;
  const vx = target.vx - ship.vx, vy = target.vy - ship.vy, radial = -(rx * vx + ry * vy);
  const gravity = S.gravity(bodies, ship, time);
  const plan = ship.interceptPlan, execution = plan.execution;
  if (conditional) {
    const lead = passLead(radial, vx, vy);
    const radius = Math.min(S.SENSOR.proximityRange, (flight.fuseRadius ?? S.SENSOR.blastRadius) / 2);
    // A gravity-adjusted nominal pass is a thrust decision, not an arming or fuse gate.
    const drift = .5 * lead * lead;
    if (lead > 0 && lead <= strikeDeadline(flight, plan) - time &&
        Math.hypot(rx + vx * lead - gravity.x * drift, ry + vy * lead - gravity.y * drift) <= radius) {
      execution.guidanceMode = "coast-on-pass";
      return NO_THRUST;
    }
    execution.guidanceMode = "correcting";
  }
  const distance = Math.hypot(rx, ry), a = S.acceleration(ship, flight.emergencyPower === true);
  const closing = radial / Math.max(1e-9, distance);
  const cadence = S.guidanceCadence ?? .05;
  const tgo = Math.max(cadence, 2 * distance / Math.max(1e-9, closing + Math.sqrt(closing ** 2 + 2 * a * distance)));
  // Bounded zero-effort-miss acceleration; no uncertainty-derived "hit" promise.
  const ax = 2 * (rx + vx * tgo) / tgo ** 2 - gravity.x;
  const ay = 2 * (ry + vy * tgo) / tgo ** 2 - gravity.y;
  const requested = Math.hypot(ax, ay), scale = Math.min(1, a / Math.max(1e-9, requested));
  const force = { x: ax * scale * S.mass(ship), y: ay * scale * S.mass(ship) };
  Object.assign(execution, { guidanceAt: time, timeToGo: tgo, saturated: scale < 1,
    law: "bounded-zem-v1" });
  return force;
}
function engagement(ship, target, time, S, knowledge = {}) {
  if (!target) return { time, conditional: true, withheldReasons: ["no-delivered-target"], modules: [] };
  const rules = S.SENSOR;
  const friendlyMap = Fleet.friendliesOf(ship);
  const friendlyFixes = knowledge.friendlies ?? (friendlyMap ?
    Object.values(friendlyMap).filter(fix => !fix.ended) : null);
  const contacts = [...new Map([target, ...(knowledge.contacts || [])]
    .filter(q => !q.ownerId || q.ownerId === ship.id).map(q => [q.id, q])).values()];
  // Heading-independent work is shared across modules, aim trials and, through a caller's memo, every
  // forecast of one receiver-local observation: friendly-fix propagation to this time and track-pair
  // indistinguishability. Results are identical to recomputing each; cache entries are keyed by object.
  const memo = knowledge.memo || {}, navigationCache = memo.friendlyNavigation ||= new Map();
  const pairs = memo.indistinguishable ||= new Map();
  if (memo.distanceEpoch !== time) {
    memo.distanceEpoch = time; memo.distanceProjections = new Map(); memo.laserCandidates = new Map();
    memo.contactOrder = new Map((knowledge.contacts || []).map((q, i) => [q.id, i]));
  }
  const indistinguishable = (a, b, epoch) => {
    let row = pairs.get(a);
    if (!row) pairs.set(a, row = new Map());
    let entry = row.get(b);
    if (!entry || entry.epoch !== epoch) row.set(b, entry = {
      epoch, value: Combat.indistinguishableTracks(a, b, epoch, memo.distanceProjections) });
    return entry.value;
  };
  // Pointing depends on this forecast's fixed picture and mission, not on the aim trial.
  const facings = new Map();
  const aim = mission => {
    let facing = facings.get(mission);
    if (!facing) {
      facing = S.systemPointing(ship, mission, time, contacts, knowledge.bodies, friendlyFixes || []);
      facings.set(mission, facing);
    }
    return facing;
  };
  const modules = ship.inventory.filter(m => m.type === "laser" && m.hp > 0).map(m => {
    const mission = m.mission || ship.systems.laser;
    let candidateCache;
    if (mission.mode !== "track" && mission.width >= Math.PI * 2) {
      let hardware = memo.laserCandidates.get(m.id);
      if (!hardware) memo.laserCandidates.set(m.id, hardware = new Map());
      candidateCache = hardware.get(mission);
      if (!candidateCache) hardware.set(mission, candidateCache = new Map());
    }
    const readiness = [];
    if (!mission.enabled) readiness.push("laser-disabled");
    if (mission.mode === "track" && !(mission.targetIds || [mission.targetId])
      .some(id => Combat.contactMatchesId(target, id))) readiness.push("different-designated-target");
    if (!Combat.scheduleOn(mission.schedule, time, rules.pulseDuration)) readiness.push("schedule-closed");
    // Fire control re-polls every cadence even without a solution, so a clock
    // within one cycle is a sub-cadence wait, not a reason the module cannot fire.
    const nextFire = m.nextFire ?? ship.laserNextFire ?? time;
    const cycling = time < nextFire ? { readyAt: nextFire, readyInSeconds: nextFire - time,
      blocking: nextFire - time > rules.laserCadence + 1e-6 } : null;
    if (cycling?.blocking) readiness.push("cadence");
    const shots = m.launchedShotIndex || 0, trials = mission.firePolicy === "eliminate" ?
      Combat.laserAimCandidates(shots, m.laserAimCursor ?? shots) : [{ cursor: 0, center: true }];
    const queue = mission.mode === "track" ? (mission.targetIds || [mission.targetId])
      .map(id => Combat.resolveDeliveredContact(ship, id, contacts, time)).filter(Boolean) : contacts;
    const queued = new Set(queue.map(q => q.id)), solutions = [];
    let evidence, withheldReasons, original;
    for (const contact of queue) {
    if (contact.id !== target.id && (contact.mergedInto || contact.kind !== "track" ||
      (contact.layer ?? 0) !== (ship.layer ?? 0))) continue;
    const candidateMission = mission.mode === "track" && !Combat.contactMatchesId(contact, mission.targetId) ?
      { ...mission, targetId: contact.id } : mission;
    let blocked, attempts = 0;
    for (const trial of trials) {
      const cached = candidateCache?.get(contact);
      evidence = cached ? cached.evidence :
        Combat.laserEvidenceSolution(contact, ship, time, rules, candidateMission, shots, m.actuationGroup || m.id, trial.cursor, trial.center);
      evidence.aimAttempts = ++attempts;
      withheldReasons = [...readiness];
      if (!evidence.eligible) withheldReasons.push(evidence.reason);
      if (evidence.intercept) {
        let visibility = cached?.visibility || Combat.laserSolutionOcclusion(ship, contact, evidence.intercept, time, rules, {
          contacts,
          indistinguishable,
          friendlies: friendlyFixes || [],
          obstacles: (start, end, layer, beam) =>
            S.publicBeamObstacles(knowledge.bodies || [], start, end, layer, beam, S.bodyPose),
        });
        if (cached && visibility.indistinguishableContactIds?.length > 1)
          visibility = { ...visibility, indistinguishableContactIds: visibility.indistinguishableContactIds.slice()
            .sort((a, b) => (a === target.id ? -1 : memo.contactOrder.get(a)) -
              (b === target.id ? -1 : memo.contactOrder.get(b))) };
        evidence.visibility = visibility;
        if (friendlyFixes) {
          const obstruction = cached ? cached.obstruction : Combat.friendlyBeamObstructions(ship, evidence.intercept.heading,
            Combat.friendlyFireNavigation(ship, evidence.intercept.heading, friendlyFixes, time, rules, navigationCache), rules)[0];
          if (obstruction) {
            evidence.friendlyObstruction = Combat.friendlyBeamDiagnostic(obstruction, contact.id, time);
            withheldReasons.push("friendly-beam-obstruction");
          }
          if (candidateCache && !cached) candidateCache.set(contact, { evidence: { ...evidence }, visibility,
            obstruction: evidence.friendlyObstruction?.relation });
        }
        if (visibility.status === "no-solution") {
          withheldReasons.push(visibility.reason);
          const interposer = Combat.laserInterposer(visibility, contacts, rules);
          if (mission.mode === "track" && interposer && !queued.has(interposer.id)) {
            queue.push(interposer); queued.add(interposer.id);
          }
        }
      }
      if (candidateCache && !cached && !evidence.intercept)
        candidateCache.set(contact, { evidence: { ...evidence } });
      if (evidence.intercept) {
        const facing = aim(mission);
        if (Math.abs(Combat.wrapAngle(evidence.intercept.heading - facing.heading)) > facing.width / 2)
          withheldReasons.push("pointing-arc");
      }
      if (evidence.intercept && ship.inventory.some(sh => {
        if (sh.type !== "shield" || sh.hp <= 0) return false;
        const shield = sh.mission || ship.systems.shield;
        const facing = aim(shield);
        return Combat.shieldRaisedAt({ alive: ship.alive, moduleActuator: true, modules: ship.inventory,
          orders: { ...ship.systems, laser: sh.syncedLaserMission || ship.systems.laser, shield } }, time, "own-fire") &&
          Math.abs(Combat.wrapAngle(evidence.intercept.heading - facing.heading)) <= facing.width / 2;
      })) withheldReasons.push("own-active-shield");
      if (mission.firePolicy !== "eliminate" && evidence.capture * rules.laserPower * rules.pulseDuration < .05)
        withheldReasons.push("dose-floor");
      if (contact.id === target.id) original = { evidence, withheldReasons };
      if (!withheldReasons.some(reason => reason !== "target-occluded")) {
        const pose = moving(contact, time), dx = pose.x - ship.x, dy = pose.y - ship.y;
        const range = Math.hypot(dx, dy), closing = -(dx * (pose.vx - ship.vx) + dy * (pose.vy - ship.vy)) / Math.max(1, range);
        const tti = closing > 0 ? range / closing : Infinity;
        const shield = contact.shieldEvidence;
        const facing = !!(shield && shield.raised && time - shield.observedAt <= 10 &&
          Math.abs(Combat.wrapAngle(Math.atan2(ship.y - pose.y, ship.x - pose.x) - shield.heading)) <= shield.width / 2);
        const shieldRank = mission.shieldPriority === "prefer" ? +!facing : mission.shieldPriority === "avoid" ? +facing : 0;
        const solution = { contact, evidence, withheldReasons, visibility: evidence.visibility, shieldRank,
          score: mission.priority === "nearest" ? range : tti, range, tti,
          hitProbability: evidence.hitProbability, capture: evidence.capture };
        solution.utility = Combat.threatUtility(solution, rules.laserPower * rules.pulseDuration, 0) * (shieldRank ? .25 : 1);
        if (evidence.visibility?.status === "no-solution") blocked ||= solution;
        else { solutions.push(solution); blocked = null; break; }
      }
    }
    if (blocked) solutions.push(blocked);
    }
    solutions.sort((a, b) => mission.priority === "threat-utility" ?
      b.utility - a.utility || a.contact.id.localeCompare(b.contact.id) :
      a.shieldRank - b.shieldRank || a.score - b.score || a.contact.id.localeCompare(b.contact.id));
    const chosen = Combat.laserTargetPolicy(solutions, mission, rules).candidates[0];
    ({ evidence, withheldReasons } = chosen || original || {
      evidence: { eligible: false, reason: "no-eligible-target" }, withheldReasons: ["no-eligible-target"] });
    return { moduleId: m.id, ...evidence, ...(chosen ? { engagedContactId: chosen.contact.id } : {}),
      ...(cycling ? { cadence: cycling } : {}),
      ...(chosen?.engagement ? { engagement: chosen.engagement } : {}),
      eligible: withheldReasons.length === 0, withheldReasons,
      reason: chosen?.engagement?.reason || (withheldReasons.includes("target-occluded") ? "target-occluded" : evidence?.reason),
      expectedDose: withheldReasons.some(r => ["target-occluded", "friendly-beam-obstruction"].includes(r)) ? 0 : Number.isFinite(evidence.hitProbability * evidence.capture) ?
        rules.laserPower * rules.pulseDuration * evidence.hitProbability * evidence.capture : null,
      energyPerPulse: rules.laserPower * rules.pulseDuration,
      eligibilityMeaning: "Bounded aim candidates, conditional on this evidence only; actual friendly safety may change the selected candidate. Not launched shots." };
  });
  return { time, conditional: true, trackAge: time - target.deliveredAt, evidenceEpoch: target.epoch, modules,
    withheldReasons: modules.length ? [...new Set(modules.flatMap(m => m.withheldReasons))] : ["no-live-lasers"],
    unchecked: [...(knowledge.bodies ? [] : ["public geometry unavailable"]), "future sensor refresh/manoeuvres",
      "other target allocations", ...(friendlyFixes ? [] : ["friendly swept beam safety (navigation unavailable)"]),
      "unknown or undelivered obstacles", "unknown tracked shield bearings"],
    basis: "Same delivered-track laser solver; no gravity constant-velocity forecast, existing manoeuvre noise. Future cadence here is not a scheduled opportunity. Gaussian confidence is uncalibrated and shots correlated; no cumulative kill probability." };
}
function opportunity(state, ship, time, dt, inRange, rules) {
  const guns = ship.inventory.filter(m => m.type === "laser" && m.hp > 0).length;
  if (!guns || !ship.systems.laser.enabled) { state.next = time; return; }
  const schedule = ship.systems.laser.schedule;
  if (schedule && schedule.duty < 1 && schedule.period * schedule.duty < rules.pulseDuration) { state.next = time; return; }
  state.origin ??= time - dt;
  let next = state.next ?? time;
  while (next <= time + 1e-8) {
    if (!Combat.scheduleOn(schedule, next, rules.pulseDuration)) {
      const opening = schedule.phase + (Math.floor((next - schedule.phase) / schedule.period + 1e-8) + 1) * schedule.period;
      next = state.origin + Math.ceil((opening - state.origin) * 20 - 1e-8) / 20;
      continue;
    }
    const at = next; next += rules.laserCadence;
    if (!inRange || at < Math.max(time - dt, state.rangeStart ?? time) - 1e-8) continue;
    if (rules.laserPower * rules.pulseDuration <= 0) continue;
    state.count = (state.count || 0) + 1;
    (state.times ||= []).push(at);
  }
  state.next = next;
}
function evaluate(ship, target, flight, start, duration, force, S) {
  let pose = { ...ship }, time = start, entry = null, entryPose = null, exit = null, closest = Infinity, closestTime = null, closestPose = null;
  const energy = { next: ship.laserNextFire ?? start, origin: start, lastAt: start, count: 0, times: [] }, window = [];
  let sampleEvery = .5;
  let complete = false;
  const horizon = flight.horizon ?? 21600, end = start + Math.min(horizon, duration + Math.max(60, 12 * S.SENSOR.laserCadence));
  const range = flight.range ?? S.RULES.engagementRange;
  while (time < end - 1e-8) {
    if (S.evaluationBudget.remaining-- <= 0) break;
    const q = moving(target, time), distance = Math.hypot(pose.x - q.x, pose.y - q.y);
    const relativeSpeed = Math.hypot(pose.vx - q.vx, pose.vy - q.vy);
    let dt = Math.min(30, end - time, time < start + duration - 1e-8 ? start + duration - time : Infinity);
    if (distance < range + relativeSpeed * 35) dt = Math.min(dt, .05);
    if (distance < closest) { closest = distance; closestTime = time; closestPose = { ...pose }; }
    const inRange = distance <= range;
    if (inRange && entry === null) { entry = time; entryPose = { ...pose }; }
    energy.rangeStart = entry ?? Infinity;
    if (window.length >= 1024) {
      window.splice(0, window.length, ...window.filter((p, i) => i % 2 === 0)); sampleEvery *= 2;
    }
    if (inRange && (!window.length || time - window.at(-1).time >= sampleEvery - 1e-8))
      window.push({ x: pose.x, y: pose.y, layer: S.Space.layer(ship), time });
    // Strike admission ends at staging entry. Actual terminal guidance/fuses,
    // checked by the full route forecast, do not coast for another 60 s through a moon.
    if (flight.mode === "strike" && inRange) break;
    if (!inRange && entry !== null) { exit = time; window.push({ x: pose.x, y: pose.y, layer: S.Space.layer(ship), time }); break; }
    opportunity(energy, ship, time, time - energy.lastAt, inRange, S.SENSOR); energy.lastAt = time;
    complete ||= inRange && (flight.profile === "least-time" || energy.count >= (flight.opportunities ?? 3));
    const thrust = !complete && time < start + duration - 1e-8 ? force : { x: 0, y: 0 };
    const next = S.integrate(S.Space.layer(ship) ? [] : S.currentBodies, pose, time, dt, thrust, S.mass(ship));
    if (flight.profile === "combat-flyby" && Combat.sweptCircle(pose, next, q, moving(target, time + dt),
      (ship.radius ?? S.SENSOR.assumedTargetRadius) + (target.observedExtent ? target.observedExtent / 2 : S.SENSOR.assumedTargetRadius)) !== null)
      return reject(S, "targetCollision");
    const blocker = terrainBlocker(ship, pose, next, time, time + dt, S.currentBodies, S);
    if (blocker !== null) return reject(S, "terrain", blocker);
    pose = next; time += dt;
    if (S.probe && Math.abs(time - (start + duration)) < 1e-8) S.probe.pose = { x: pose.x, y: pose.y };
  }
  if (entry === null) return reject(S, time < end - 1e-8 ? "searchBudget" : "noRangeEntry");
  if (flight.profile === "combat-flyby" && energy.count < (flight.opportunities ?? 3)) return reject(S, "tooFewOpportunities");
  const at = closestPose, relative = { x: entryPose.vx - target.vx, y: entryPose.vy - target.vy };
  return { entry, exit: exit ?? time, windowDuration: (exit ?? time) - entry, windowComplete: exit !== null,
    opportunities: energy.count, opportunityTimes: energy.times, closestApproach: closest, closestAt: closestTime,
    closestPosition: { x: at.x, y: at.y }, relativeVelocity: relative, relativeSpeed: Math.hypot(relative.x, relative.y),
    arrival: { x: entryPose.x, y: entryPose.y, vx: entryPose.vx, vy: entryPose.vy, time: entry },
    window, layer: S.Space.layer(ship), force, thrustUntil: start + duration,
    targetEpoch: target.epoch, targetSigma: target.positionSigma ?? null,
    projectedTargetSigma: (target.positionSigma ?? 0) + Math.max(0, entry - target.epoch) * (target.velocitySigma ?? S.RULES.maxSpeed),
    horizon, conditional: true, basis: "Delivered constant-velocity target; scheduled cadence opportunities, NOT predicted legal shots or hits." };
}
function solve(ship, target, flight, time, bodies, S, contacts = []) {
  if (flight.mode === "strike") flight = { ...flight, profile: "least-time" };
  const a = S.acceleration(ship, flight.emergencyPower === true), horizon = flight.horizon ?? 21600, range = flight.range ?? S.RULES.engagementRange;
  if (!target || !a) return { status: "not-found", reason: "No local ranged target or operational propulsion." };
  const stepBudget = 250000, evaluationBudget = { remaining: stepBudget };
  const rejections = { terrain: {}, accelerationLimit: 0, speedLimit: 0 };
  const api = { ...S, currentBodies: bodies, evaluationBudget, rejections };
  let best = null, tested = 0;
  // Bounded deterministic search over constant-acceleration/coast candidates.
  // It finds an early entrance, not a proof of globally minimum-time control.
  const attempt = duration => {
    duration = Math.max(.05, Math.round(duration * 20) / 20);
    const q = moving(target, time + duration), dx = q.x - ship.x - ship.vx * duration, dy = q.y - ship.y - ship.vy * duration;
    const offsets = flight.profile === "least-time" ? [0, .8] : [.35, -.35, .65, -.65];
    let found = null;
    for (const miss of offsets) {
      let ox, oy;
      if (flight.profile === "least-time") { const n = Math.max(1, Math.hypot(dx, dy)); ox = -dx / n * range * miss; oy = -dy / n * range * miss; }
      else {
        let rx = ship.vx - target.vx + 2 * dx / duration, ry = ship.vy - target.vy + 2 * dy / duration;
        const n = Math.max(1, Math.hypot(rx, ry)); ox = -ry / n * range * miss; oy = rx / n * range * miss;
      }
      let ax = 2 * (dx + ox) / duration ** 2, ay = 2 * (dy + oy) / duration ** 2;
      // The aim point ignores gravity; up to two shooting corrections remove
      // the measured thrust-end miss when a candidate never enters range.
      for (let correction = 0; correction <= 2; correction++) {
        if (Math.hypot(ax, ay) > a + 1e-9) { rejections.accelerationLimit++; break; }
        if (Math.hypot(ship.vx + ax * duration, ship.vy + ay * duration) > S.RULES.maxSpeed + 1e-8) { rejections.speedLimit++; break; }
        tested++;
        const before = rejections.noRangeEntry || 0;
        api.probe = { pose: null };
        const result = evaluate(ship, target, flight, time, duration, { x: ax * S.mass(ship), y: ay * S.mass(ship) }, api);
        const end = api.probe.pose; api.probe = null;
        if (result) { if (!found || result.entry < found.entry) found = result; break; }
        if ((rejections.noRangeEntry || 0) === before || !end) break;
        const ex = end.x - (ship.x + ship.vx * duration + dx + ox), ey = end.y - (ship.y + ship.vy * duration + dy + oy);
        if (Math.hypot(ex, ey) < range * .25) break;
        ax -= 2 * ex / duration ** 2; ay -= 2 * ey / duration ** 2;
        rejections.gravityCorrections = (rejections.gravityCorrections || 0) + 1;
      }
    }
    return found;
  };
  let low = .05, high = null;
  const now = moving(target, time), rx = now.x - ship.x, ry = now.y - ship.y;
  const rvx = ship.vx - target.vx, rvy = ship.vy - target.vy;
  const ballistic = Math.max(.05, Math.min(horizon, (rx * rvx + ry * rvy) / Math.max(1e-9, rvx ** 2 + rvy ** 2)));
  const coast = evaluate(ship, target, flight, time, ballistic, { x: 0, y: 0 }, api);
  if (coast) { best = coast; high = ballistic; }
  for (let i = 1; i <= 48; i++) {
    if (evaluationBudget.remaining <= 0) break;
    const duration = Math.max(.05, horizon * (i / 48) ** 2), candidate = attempt(duration);
    if (high !== null && duration > high) break;
    if (candidate) { if (!best || candidate.entry < best.entry) best = candidate; high = duration; break; }
    low = duration;
  }
  if (high !== null) for (let i = 0; i < 10; i++) {
    if (evaluationBudget.remaining <= 0) break;
    const mid = (low + high) / 2, candidate = attempt(mid);
    if (candidate) { if (candidate.entry < best.entry) best = candidate; high = mid; } else low = mid;
  }
  const terrainCounts = Object.entries(rejections.terrain).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
  const blockingBodyId = terrainCounts[0]?.[0] ?? null;
  const evidenceTarget = Object.fromEntries(["id", "kind", "layer", "x", "y", "vx", "vy", "epoch", "positionSigma", "velocitySigma"]
    .filter(key => target[key] !== undefined).map(key => [key, target[key]]));
  const accounting = { searchedSteps: stepBudget - Math.max(0, evaluationBudget.remaining), stepBudget,
    searchBudgetExhausted: evaluationBudget.remaining <= 0 };
  return best ? { status: "found", ...best, ...completion(ship, flight, S), ...accounting, searchedCandidates: tested, startedAt: time, target: evidenceTarget,
    terrainMargin: TERRAIN_MARGIN,
    ...(flight.mode === "strike" ? { terminalGuidance: {
      law: "bounded-zem-v1", maxTrackAge: TRACK_MAX_AGE,
      meaning: physicalFuse(S) ? "Entry is staging only. Detonates only if a non-allied hull is physically within 12 km." :
        "Entry is the staging range, not mission completion. Home on latest receiver-delivered estimate until estimated fuse range; not a physical detonation guarantee.",
    } } : {}),
    engagement: { current: engagement(ship, target, time, S, { bodies, contacts }),
      atEntry: engagement({ ...ship, ...best.arrival }, target, best.entry, S, { bodies, contacts }),
      opportunityMeaning: "Hypothetical aggregate standing-laser cadence schedule; not legal shots. Public and delivered occlusion is checked separately per solution; blocked geometry provides no firing solution. Individual module missions and clocks can differ.",
      atEntryMeaning: "Conditional extrapolation of current evidence and weapon state, not a forecast of future sensor refresh or actual firing." },
    mode: flight.mode, profile: flight.profile, signature: `${flight.mode}:${flight.startedAt}:${flight.contactId}:${flight.cargoId}:${flight.profile}${flight.emergencyPower === true ? ":emergency" : ""}` } :
    { status: "not-found", ...accounting, searchedCandidates: tested, horizon,
      engagement: { current: engagement(ship, target, time, S, { bodies, contacts }) },
      diagnostics: { currentRange: Math.hypot(rx, ry), relativeVelocity: { x: target.vx - ship.vx, y: target.vy - ship.vy },
        relativeSpeed: Math.hypot(rvx, rvy), availableAcceleration: a, range, targetEpoch: target.epoch,
        targetAge: time - target.epoch, positionSigma: target.positionSigma ?? null, velocitySigma: target.velocitySigma ?? null,
        searchFamily: "bounded constant-acceleration/coast; no optimal best-miss computed",
        rejections: { ...rejections, terrain: { ...rejections.terrain } }, ...(blockingBodyId ? { blockingBodyId } : {}) },
      ...(blockingBodyId ? { blockingBodyId } : {}),
      reason: blockingBodyId ?
        `No collision-free constant-acceleration/coast candidate found within this horizon: ${rejections.terrain[blockingBodyId]} of ${tested + 1} tested paths would strike public body ${blockingBodyId}. A single arc cannot route around it; stage beside the body first. This is not proof of physical impossibility.` :
        "No collision-free constant-acceleration/coast candidate found within this horizon; this is not proof of physical impossibility." };
}
function guide(ship, flight, bodies, time, contacts, S) {
  const strike = flight.mode === "strike", conditional = strike && flight.terminalThrust === "if-needed";
  const target = deliveredTarget(ship, flight, time, contacts, S);
  const signature = `${flight.mode}:${flight.startedAt}:${flight.contactId}:${flight.cargoId}:${strike ? "least-time" : flight.profile}${flight.emergencyPower === true ? ":emergency" : ""}${conditional ? ":if-needed" : ""}`;
  let plan = ship.interceptPlan;
  const usable = target && time - Fleet.observationEpoch(target) <= TRACK_MAX_AGE;
  if (plan?.signature === signature && plan.execution?.terminalReason) return { x: 0, y: 0 };
  if (strike && !usable) {
    if (!plan || plan.signature !== signature) plan = ship.interceptPlan = {
      ...completion(ship, flight, S), signature, startedAt: time,
      execution: { lastAt: time, opportunities: 0, opportunityTimes: [] } };
    plan.status = "waiting";
    terminalUpdate(ship, flight, time, target, S, contacts);
    if (conditional) plan.execution.guidanceMode = "waiting-for-current-track";
    return NO_THRUST;
  }
  if (!plan || plan.signature !== signature || plan.status === "waiting") {
    const arming = plan?.signature === signature ? plan.execution?.arming : null;
    plan = ship.interceptPlan = { ...solve(ship, target, flight, time, bodies, S, contacts),
      ...completion(ship, flight, S), startedAt: time, signature,
      execution: { opportunities: 0, next: ship.laserNextFire ?? time, origin: time, lastAt: time, opportunityTimes: [],
        ...(arming ? { arming } : {}) } };
    update(ship, flight, time, contacts, S);
  }
  let canCorrect = true;
  if (plan.completionKind === "fuse-range") {
    // The fuse law belongs to the guiding runtime's rules, not whichever caller first built the plan.
    if (!plan.execution.terminalReason) {
      const fuse = completion(ship, flight, S);
      if (!fuse.fuseMode) delete plan.fuseMode;
      Object.assign(plan, fuse);
    }
    terminalUpdate(ship, flight, time, target, S, contacts);
    if (plan.execution.terminalReason) return { x: 0, y: 0 };
    if (conditional) {
      const age = plan.execution.targetAge;
      canCorrect = age >= 0 && age <= CORRECTION_MAX_AGE && target.epoch <= time &&
        Number.isFinite(target.x) && Number.isFinite(target.y) && Number.isFinite(target.vx) && Number.isFinite(target.vy) &&
        !target.crossFix?.suspect;
      if (!canCorrect) plan.execution.guidanceMode = "waiting-for-current-track";
    }
    const held = plan.execution.heldGuidance;
    if (held && held.targetId === target?.id && held.targetEpoch === target?.epoch &&
      (canCorrect ? plan.execution.guidanceMode !== "waiting-for-current-track" : !(held.force.x || held.force.y)) &&
      time < held.until - 1e-8 && held.mass === S.mass(ship) &&
      held.acceleration === S.acceleration(ship, flight.emergencyPower === true)) return held.force;
  }
  const waivedRoute = S.law?.surfaceAvoidancePolicy === "commander-consent-v1" && strike &&
    (ship.systems?.surfaceAvoidance === false || flight.impactBodyId && plan.blockingBodyId === flight.impactBodyId);
  if (plan.status !== "found" && !waivedRoute || plan.execution?.terminalReason || plan.execution?.complete) return { x: 0, y: 0 };
  // A private track may change, but a paused plan's clock does not. Forecasts
  // remain conditional; never manufacture new target identity or hidden state.
  if (!target) return { x: 0, y: 0 };
  const predicted = moving(plan.target ?? target, time), delivered = moving(target, time);
  plan.targetResidual = Math.hypot(predicted.x - delivered.x, predicted.y - delivered.y);
  plan.forecastStale = plan.targetResidual > (flight.range ?? S.RULES.engagementRange);
  const requested = plan.force ? Math.hypot(plan.force.x, plan.force.y) : 0;
  const available = S.acceleration(ship, flight.emergencyPower === true) * S.mass(ship);
  const scale = Math.min(1, available / Math.max(1e-9, requested));
  plan.hardwareLimited = scale < 1;
  const force = plan.completionKind === "fuse-range" ?
    (canCorrect ? terminalForce(ship, flight, bodies, time, target, S, conditional) : NO_THRUST) :
    time < plan.thrustUntil - 1e-8 ? { x: plan.force.x * scale, y: plan.force.y * scale } : { x: 0, y: 0 };
  const cadence = S.guidanceCadence ?? .05;
  const until = plan.startedAt + (Math.floor((time - plan.startedAt) / cadence + 1e-7) + 1) * cadence;
  if (S.Space.layer(ship) === 0) {
    const next = S.integrate(bodies, ship, time, until - time, force, S.mass(ship));
    const blocker = terrainBlocker(ship, ship, next, time, until, bodies, S);
    if (blocker !== null && !(S.law?.surfaceAvoidancePolicy === "commander-consent-v1" &&
        (ship.systems?.surfaceAvoidance === false || blocker === flight.impactBodyId))) {
      plan.execution.blockingBodyId = blocker;
      finish(plan.execution, "terrain-unsafe", time);
      return { x: 0, y: 0 };
    }
  }
  if (plan.completionKind === "fuse-range")
    plan.execution.heldGuidance = { until, force, targetId: target.id, targetEpoch: target.epoch, mass: S.mass(ship),
      acceleration: S.acceleration(ship, flight.emergencyPower === true) };
  return force;
}
function update(ship, flight, time, contacts, S) {
  const plan = ship.interceptPlan;
  if (!plan || plan.status !== "found") return;
  if (plan.completionKind === "fuse-range") {
    terminalUpdate(ship, flight, time, deliveredTarget(ship, flight, time, contacts, S), S, contacts);
    return;
  }
  // Short decision pauses must not insert additional range/cadence samples.
  const elapsedTicks = (time - plan.startedAt) * 20;
  if (Math.abs(elapsedTicks - Math.round(elapsedTicks)) > 1e-6) return;
  const target = deliveredTarget(ship, flight, time, contacts, S);
  if (!target) return;
  const q = moving(target, time), distance = Math.hypot(ship.x - q.x, ship.y - q.y), execution = plan.execution;
  const dt = Math.max(0, time - execution.lastAt); execution.lastAt = time;
  const inRange = distance <= (flight.range ?? S.RULES.engagementRange);
  if (inRange) execution.enteredAt ??= time;
  const energy = { next: execution.next, origin: execution.origin, rangeStart: execution.enteredAt ?? Infinity,
    count: execution.opportunities, times: execution.opportunityTimes };
  opportunity(energy, ship, time, dt, inRange, S.SENSOR);
  Object.assign(execution, { next: energy.next, opportunities: energy.count });
  if (inRange) {
    execution.enteredAt ??= time;
    Object.assign(execution, { relativeSpeed: Math.hypot(ship.vx - q.vx, ship.vy - q.vy), distance });
    if (flight.profile === "least-time" || execution.opportunities >= (flight.opportunities ?? 3))
      finish(execution, flight.profile === "least-time" ? "entered-weapon-range" : "scheduled-opportunities", time, true);
  } else if (execution.enteredAt !== undefined) {
    execution.exitedAt ??= time;
    if (!execution.complete) {
      execution.previousWindow = { enteredAt: execution.enteredAt, exitedAt: time, opportunities: execution.opportunities };
      delete execution.enteredAt; delete execution.exitedAt;
      execution.opportunities = 0; execution.opportunityTimes = [];
    }
  }
}
module.exports = { solve, guide, update, engagement, evaluate, commandedFuse, strikeReadiness, strikeArmingGate };
