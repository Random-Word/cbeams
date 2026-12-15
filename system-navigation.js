"use strict";
// Flight goals, navigation forces, pattern departures/recalls, docking, and reconfiguration. Extracted from system-core.js.
function create(ctx, shared) {
  const {
    Combat, Commands, ContactTargeting, Fleet, Formation, Intercept, LocalFleet, MissionLedger,
    PatternFlight, PatternInstances, Physical, RULES, SENSOR, Space, TAU, Topology, acceleration,
    accelerationBound, bodyById, bodyPose, clone, driveForce, mass, moduleCount,
    planningReceiverProjections, planningSideByWorld,
  } = shared;
function stationTarget(ship, flight, bodies, time, contacts) {
  const slot = PatternFlight.installedStation(ship, flight);
  if (slot) return PatternFlight.targetInto(slot, ship, patternReferences.get(ship), bodies, time, 0, bodyPose, {}, {});
  let reference;
  if (flight.bodyId) reference = ctx.publicBodyTarget(bodies, flight.bodyId, time);
  else if (flight.shipId) {
    const fix = Fleet.friendlyOf(ship, flight.shipId);
    if (fix && !fix.ended && fix.alive !== false) reference = fix;
  } else reference = Combat.resolveDeliveredContact(ship, flight.contactId,
    ctx.receiverCombatContacts(ship, contacts, time).filter(c => ["track", "cargo"].includes(c.kind)), time);
  const evidenceAge = reference && time - Combat.contactEvidenceEpoch(reference);
  if (!reference || !Space.sameLayer(ship, reference) ||
      ![reference.x, reference.y, reference.vx, reference.vy, reference.epoch].every(Number.isFinite) ||
      reference.epoch > time || (reference.deliveredAt ?? reference.provenance?.arrivedAt ?? reference.epoch) > time ||
      !Number.isFinite(evidenceAge) || evidenceAge < 0 || evidenceAge > (flight.maxAgeSeconds ?? 120)) return null;
  const age = time - reference.epoch;
  return { x: reference.x + reference.vx * age + flight.offset.x,
    y: reference.y + reference.vy * age + flight.offset.y, vx: reference.vx, vy: reference.vy };
}
const { timedFlight } = Commands;
function resolveFlightManeuver(w, ship, flight, at, reject) {
  if (flight.mode === "escape" && flight.heading === undefined) {
    const heading = moduleCount(ship, "drive") ? Commands.bodyClearEscapeHeading(ship, w.bodies, at) : null;
    if (heading === null) reject("ESCAPE_CLEAR", "heading", "No body-clear outward heading for an own layer-0 hull with live drives.",
      "Choose a powered layer-0 hull, or plot and preview an explicit departure.");
    return { ...flight, heading };
  }
  if (flight.mode === "orbit" && flight.hold === "station" && flight.altitude === undefined && Space.layer(ship) === 0) {
    const body = w.bodies.find(body => body.id === flight.bodyId);
    if (body) {
      const { x, y } = bodyPose(w.bodies, body.id, at);
      return { mode: "sequence", legs: [{ ...flight, altitude: Math.max(10, Math.hypot(ship.x - x, ship.y - y) - body.radius),
        arrivalAngle: flight.arrivalAngle ?? Math.atan2(ship.y - y, ship.x - x), timeout: 1200 }] };
    }
  }
  if (flight.mode === "strike" && flight.coastSeconds !== undefined) {
    const { coastSeconds, captainFlightLock, ...strike } = flight, horizon = strike.horizon ?? 240;
    return { mode: "sequence", ...(captainFlightLock && { captainFlightLock }),
      legs: [{ mode: "coast", duration: coastSeconds }, { ...strike, horizon, timeout: horizon }] };
  }
  if (flight.mode === "station" && flight.brakeFirst === true) {
    const { brakeFirst, ...station } = flight;
    const body = w.bodies.find(body => body.id === flight.bodyId);
    const reference = body && Space.layer(ship) === 0 && ctx.publicBodyTarget(w.bodies, body.id, at);
    const estimate = reference && Commands.brakingEstimate(ship, reference);
    if (!estimate) reject("BRAKING_STATE_UNAVAILABLE", "brakeFirst", "Braking requires a layer-0 hull with live drives and a public body reference.",
      "Use a public bodyId and a powered layer-0 hull, or remove brakeFirst.");
    const duration = Math.round(estimate.minimumBrakingSeconds * 20) / 20;
    return { mode: "sequence", legs: [
      ...(duration > 0 ? [{ mode: "burn", heading: estimate.brakingHeadingRad, power: 1, duration }] : []),
      { offset: { x: 0, y: 0 }, positionTolerance: 20, velocityTolerance: .5, ...station, timeout: 600 },
    ] };
  }
  return flight;
}
function flightTarget(flight, bodies, time, contacts, fix, ship) {
  if (flight.mode === "formation" && flight._formation)
    return Formation.target(flight._formation, time, (id, at) => bodyPose(bodies, id, at));
  if (flight.mode === "translate") {
    const node = Space.nodes(bodies).find(g => g.id === flight.nodeId);
    return node ? Space.endpoint(node, flight.fromLayer ?? (flight.toLayer === node.lower ? node.upper : node.lower)) : null;
  }
  if (flight._breachCoordinate) {
    if (flight.point) {
      const { x, y, vx = 0, vy = 0 } = flight.point, elapsed = time - flight.pointEpoch;
      return { x: x + elapsed * vx, y: y + elapsed * vy, vx, vy };
    }
    const body = bodyById(bodies, flight.bodyId);
    if (!body) return null;
    const p = bodyPose(bodies, body.id, time);
    return { x: p.x + flight.offsetX, y: p.y + flight.offsetY, vx: p.vx, vy: p.vy };
  }
  const bodyId = flight.bodyId || (flight.mode === "capture" && !flight.cargoId && fix?.kind === "body" ? fix.bodyId : null);
  if (bodyId) return { ...bodyPose(bodies, bodyId, time), body: bodyById(bodies, bodyId) };
  if (flight.mode === "waypoint") {
    const age = time - (flight.startedAt ?? time);
    return { ...flight.point, x: flight.point.x + flight.point.vx * age, y: flight.point.y + flight.point.vy * age };
  }
  const q = flight.cargoId ? ctx.receiverCargoFix(ship, flight.cargoId, time) :
    flight.mode === "capture" ? fix?.kind === "mobile" && fix :
    ship ? ContactTargeting.resolve(ship, flight.contactId, contacts, time, ["track", "cargo"]) :
      ContactTargeting.resolveReference(flight.contactId, { at: time, receivers: [],
        unowned: contacts.filter(c => c.kind === "track" || c.kind === "cargo") }).contact;
  if (!q) return null;
  const target = { ...q, x: q.x + q.vx * (time - q.epoch), y: q.y + q.vy * (time - q.epoch) };
  if (flight.mode === "intercept" && (!flight.profile || flight.profile === "rendezvous") && flight.approachBearing !== undefined) {
    target.motionVx = target.vx; target.motionVy = target.vy;
    const x = Math.cos(flight.approachBearing), y = Math.sin(flight.approachBearing);
    target.x += (flight.range ?? 100) * x; target.y += (flight.range ?? 100) * y;
    target.vx -= (flight.relativeSpeed ?? 0) * x; target.vy -= (flight.relativeSpeed ?? 0) * y;
  }
  return target;
}
function nearestDeliveredContact(ship, contacts, time, range = Infinity, maxAge = 180) {
  let best;
  for (const target of ctx.receiverCombatContacts(ship, contacts, time)) {
    const age = time - Combat.contactEvidenceEpoch(target);
    if (!["track", "cargo"].includes(target.kind) || target.mergedInto || target.supersededBy ||
        !Space.sameLayer(ship, target) ||
        !(age >= 0 && age <= maxAge) || (target.deliveredAt ?? target.provenance?.arrivedAt ?? target.epoch) > time ||
        ![target.x, target.y, target.vx, target.vy, target.epoch].every(Number.isFinite) || target.epoch > time) continue;
    const distance = Math.hypot(target.x + target.vx * (time - target.epoch) - ship.x,
      target.y + target.vy * (time - target.epoch) - ship.y);
    if (distance <= range && (!best || distance < best.distance)) best = { target, distance, age };
  }
  return best;
}
function strikeContactId(ship, flight) {
  const selector = flight.cargoId || flight.contactId;
  if (!["gate", "nearest-contact"].includes(selector)) return selector;
  const binding = ship.flightProgress?.targetBinding;
  return binding?.selector === selector && binding.legIndex === ship.flightProgress.index &&
    binding.startedAt === (flight.startedAt ?? ship.flightProgress.startedAt) ? binding.contactId : undefined;
}
function bindStrikeTarget(ship, flight, time, contacts) {
  if (!["gate", "nearest-contact"].includes(flight.contactId)) return;
  const progress = ship.flightProgress ||= { index: 0, startedAt: flight.startedAt ?? time,
    status: "running", transitions: [] };
  if (strikeContactId(ship, flight)) return;
  const gate = progress.gateTarget;
  const selected = flight.contactId === "gate" ? gate?.legIndex === progress.index - 1 && gate.contactId ?
    { target: Combat.resolveDeliveredContact(ship, gate.contactId, ctx.receiverCombatContacts(ship, contacts, time), time) } : null :
    nearestDeliveredContact(ship, contacts, time);
  const target = selected?.target, age = target && time - Combat.contactEvidenceEpoch(target);
  if (!target || !["track", "cargo"].includes(target.kind) || !(age >= 0 && age <= 180) ||
      (target.deliveredAt ?? target.provenance?.arrivedAt ?? target.epoch) > time ||
      ![target.x, target.y, target.vx, target.vy, target.epoch].every(Number.isFinite) || target.epoch > time ||
      !Space.sameLayer(ship, target)) return;
  const binding = { selector: flight.contactId, contactId: target.id, legIndex: progress.index,
    startedAt: flight.startedAt ?? progress.startedAt, at: time, observedAt: Combat.contactEvidenceEpoch(target),
    deliveredAt: target.deliveredAt ?? target.provenance?.arrivedAt ?? target.epoch };
  progress.targetBinding = binding;
  (progress.targetBindings ||= []).push(binding);
}
function flightGoal(ship, flight, bodies, time, contacts, fix) {
  if (flight.mode === "coast" && flight.until) {
    if (flight.until.bodyId) {
      const body = bodyById(bodies, flight.until.bodyId), pose = body && bodyPose(bodies, body.id, time);
      const reference = flight.until.reference ?? "surface";
      const distance = pose && Space.layer(ship) === 0 ? Math.hypot(ship.x - pose.x, ship.y - pose.y) -
        (reference === "surface" ? body.radius : 0) : null;
      return { reached: distance !== null && distance <= flight.until.range, distance, bodyId: flight.until.bodyId,
        reference, evidenceAvailable: distance !== null, targetAge: 0,
        condition: `within ${flight.until.range} km of the public body's ${reference}` };
    }
    const target = flight.until.contactId === "any-contact" ?
      nearestDeliveredContact(ship, contacts, time, flight.until.range, flight.until.maxAgeSeconds ?? 180)?.target :
      Combat.resolveDeliveredContact(ship, flight.until.contactId,
        ctx.receiverCombatContacts(ship, contacts, time).filter(c => ["track", "cargo"].includes(c.kind)), time);
    const age = target && time - Combat.contactEvidenceEpoch(target);
    const usable = target && Space.sameLayer(ship, target) && age >= 0 &&
      age <= (flight.until.maxAgeSeconds ?? 180);
    const distance = usable ? Math.hypot(ship.x - target.x - target.vx * (time - target.epoch),
      ship.y - target.y - target.vy * (time - target.epoch)) : null;
    let maneuver = null;
    if (flight.until.maneuverDeltaV !== undefined && usable) {
      const progress = ship.flightProgress;
      if (progress && (progress.coastReference?.startedAt !== flight.startedAt ||
          progress.coastReference?.contactId !== flight.until.contactId)) progress.coastReference = {
        startedAt: flight.startedAt, contactId: flight.until.contactId,
        observedAt: Combat.contactEvidenceEpoch(target), vx: target.vx, vy: target.vy,
        velocitySigma: target.velocitySigma ?? null };
      const baseline = progress?.coastReference, epoch = Combat.contactEvidenceEpoch(target);
      const uncertainty = baseline && Number.isFinite(baseline.velocitySigma) && baseline.velocitySigma >= 0 &&
        Number.isFinite(target.velocitySigma) && target.velocitySigma >= 0 ?
        3 * Math.hypot(baseline.velocitySigma, target.velocitySigma) : null;
      const deltaV = baseline ? Math.hypot(target.vx - baseline.vx, target.vy - baseline.vy) : null;
      maneuver = { triggered: !!baseline && uncertainty !== null && epoch > baseline.observedAt &&
        deltaV > flight.until.maneuverDeltaV + uncertainty, deltaV, uncertainty,
        baselineObservedAt: baseline?.observedAt ?? null, observedAt: epoch,
        basis: "Newer receiver-delivered velocity departure, not authenticated target acceleration." };
    }
    return { reached: distance !== null && distance <= flight.until.range || maneuver?.triggered === true, distance,
      targetAge: age ?? null, evidenceAvailable: !!usable,
      ...(usable ? { contactId: target.id, observedAt: Combat.contactEvidenceEpoch(target) } : {}),
      ...(maneuver ? { maneuver } : {}),
      condition: "fresh receiver-delivered target estimate within coast gate range" +
        (flight.until.maneuverDeltaV !== undefined ? " or a significant newly delivered velocity change" : "") };
  }
  if (flight.mode === "formation")
    return Formation.goal(ship, flight, time, (id, at) => bodyPose(bodies, id, at), Fleet.friendlyOf);
  if (flight.mode === "rendezvous" && flight.shipId)
    return { reached: ship.friendlyArrival?.shipId === flight.shipId &&
      ship.friendlyArrival.startedAt === flight.startedAt, condition: "friendly velocity match and continuous 10 s coupling dwell" };
  if (flight.mode === "breach-intercept")
    return { reached: false, condition: "a breach and terminal intercept" };
  if (["translate", "crash-translate"].includes(flight.mode))
    return { reached: Space.layer(ship) === flight.toLayer, condition: `actual translation to layer ${flight.toLayer}` };
  if (flight.mode === "capture") {
    const receipt = ctx.capturePickupReceipt(ship, flight);
    const body = bodyById(bodies, flight.bodyId);
    const geometry = body && Commands.captureConditions(ship, { ...body, ...bodyPose(bodies, body.id, time) }, RULES);
    return { reached: !!receipt, condition: "specified relic acquired by a capture module",
      ...(geometry ? { altitude: geometry.altitude, velocityError: geometry.captureSpeedResidual,
        tolerance: { altitudeMinExclusive: ship.radius ?? 0, altitudeMax: RULES.captureAltitude, velocity: RULES.captureSpeed } } : {}),
      ...(flight.bodyId && ship.extraction?.bodyId === flight.bodyId ? {
        excavationRemaining: Math.max(0, RULES.excavationDwell - (ship.extraction.excavation ?? 0)),
        couplingRemaining: Math.max(0, RULES.captureDwell - (ship.extraction.coupling ?? 0)),
        operationStatus: ship.extraction.status } : {}) };
  }
  if (flight.mode === "strike" || flight.mode === "intercept" && flight.profile && flight.profile !== "rendezvous") {
    const plan = ship.interceptPlan, execution = plan?.execution;
    const pass = flight.mode === "strike" && (execution?.fuse || execution?.predictedPass || execution?.lastPass);
    return { reached: !!execution?.complete, failed: execution?.status === "failed",
      terminalReason: execution?.terminalReason ?? null,
      ...(execution?.blockingBodyId ? { bodyId: execution.blockingBodyId } : {}),
      ...(pass ? { estimatedPass: ctx.estimatedPass(pass, execution) } : {}),
      condition: flight.mode === "strike" ? plan?.fuseMode === "closest-approach" ?
        "trigger at estimated closest approach of the delivered track; not a confirmed outcome" :
        "estimated fuse-range entrance; not confirmed detonation" :
        flight.profile === "least-time" ? "entered weapon range of delivered target (velocity unrestricted)" :
          `${flight.opportunities ?? 3} scheduled cadence opportunities inside delivered target's range; no shot guarantee` };
  }
  const target = flight.mode === "station" ? stationTarget(ship, flight, bodies, time, contacts) :
    flightTarget(flight, bodies, time, contacts, fix, ship);
  if (!target) return { reached: false, condition: flight.mode === "station" ?
    "fresh receiver navigation for the relative station unavailable" : "ranged target unavailable" };
  const dx = ship.x - target.x, dy = ship.y - target.y, distance = Math.hypot(dx, dy);
  if (target.body) {
    const altitude = flight.altitude ?? RULES.orbitAltitude, radius = target.body.radius + altitude;
    if (flight.hold === "station") {
      const positionError = Math.hypot(dx - radius * Math.cos(flight.arrivalAngle), dy - radius * Math.sin(flight.arrivalAngle));
      const velocityError = Math.hypot(ship.vx - target.vx, ship.vy - target.vy);
      return { reached: positionError <= 10 && velocityError <= .5, positionError, velocityError,
        altitudeError: Math.abs(distance - radius), angleError: Math.abs(ctx.wrap(Math.atan2(dy, dx) - flight.arrivalAngle)),
        tolerance: { position: 10, velocity: .5 }, condition: "fixed body-relative station and hover velocity" };
    }
    const ux = dx / Math.max(1, distance), uy = dy / Math.max(1, distance);
    const circular = Math.sqrt(target.body.mu / radius) * (flight.direction ?? 1);
    const velocityError = Math.hypot(ship.vx - target.vx + uy * circular, ship.vy - target.vy - ux * circular);
    const altitudeError = Math.abs(distance - radius);
    const angleError = flight.arrivalAngle === undefined ? 0 : Math.abs(ctx.wrap(Math.atan2(dy, dx) - flight.arrivalAngle));
    return { reached: altitudeError <= 10 && velocityError <= 0.5 && angleError <= 0.05, altitudeError, velocityError, angleError,
      tolerance: { altitude: 10, velocity: 0.5, angle: 0.05 }, condition: "specified orbit and arrival phase" };
  }
  const velocityError = Math.hypot(ship.vx - target.vx, ship.vy - target.vy);
  return { reached: distance <= (flight.positionTolerance ?? 10) && velocityError <= (flight.velocityTolerance ?? 1),
    positionError: distance, velocityError, tolerance: { position: flight.positionTolerance ?? 10, velocity: flight.velocityTolerance ?? 1 },
    condition: "target-relative position and velocity" };
}
// Holding guidance needs continuous thrust. A hull that loses every drive coasts (navigation already applies no
// force) and its standing hold reports a private PROPULSION_LOST failure, as an active sequence leg does.
const HOLD_MODES = ["orbit", "rendezvous", "waypoint", "station"];
function propulsionLost(ship, progress, legIndex, mode, time) {
  if (progress.status === "failed") return;
  progress.status = "failed";
  progress.failure = { code: "PROPULSION_LOST", legIndex, time,
    message: `Standing ${mode} hold requires propulsion; no operational drives remain. The hull is coasting.`,
    recovery: "Issue coast orders or use another vessel." };
}
function sequenceGoal(ship, leg, next, bodies, time, contacts, fix) {
  if (leg.mode === "orbit" && next?.mode === "capture" && leg.bodyId === next.bodyId &&
      leg.arrivalAngle === undefined && (leg.altitude ?? RULES.orbitAltitude) <= RULES.captureAltitude) {
    const body = bodyById(bodies, leg.bodyId);
    const ready = Commands.captureConditions(ship, { ...body, ...bodyPose(bodies, body.id, time) }, RULES);
    return { reached: ready?.geometryMet === true, condition: "capture-ready geometry",
      altitude: ready?.altitude ?? null, velocityError: ready?.captureSpeedResidual ?? null,
      tolerance: { altitudeMinExclusive: ship.radius ?? 0, altitudeMax: RULES.captureAltitude, velocity: RULES.captureSpeed } };
  }
  return flightGoal(ship, leg, bodies, time, contacts, fix);
}
function activateFormation(w, ship, route, index, at) {
  const leg = route.legs[index], ids = leg._formationMembers ?? [ship.id];
  const leadId = leg.leadId ?? ids[0], order = [leadId, ...ids.filter(id => id !== leadId)];
  const peers = order.map(id => w.ships.find(h => h.id === id && h.side === ship.side && h.alive &&
    Space.sameLayer(h, ship) && h.flight.startedAt === route.startedAt &&
    h.flight.legs?.[index]?.id === leg.id && ctx.sameMission(h.flight.legs[index]._formationMembers, ids)));
  const active = peers.filter(h => h?.flightProgress?.index === index && h.flightProgress.status === "running");
  const cohort = active.filter(h => h.flightProgress.startedAt === ship.flightProgress.startedAt && !h.flight.legs[index]._formation);
  const existing = peers.map(h => h?.flight.legs[index]._formation).find(p => p?.arrivalAt > at);
  const slots = Formation.offsets(order.length, leg.pattern ?? "line", leg.spacing ?? 500, leg.offsets);
  let contactView;
  const api = { acceleration, maxSpeed: ctx.rulesFor(w).maxSpeed, bodies: w.bodies,
    resolveContact: id => ctx.PlayState.resolveReceiverContact(contactView ??= ctx.contactDecisionView(w, ship.side),
      id, null, { kind: "track" }),
    slotIndex: id => order.indexOf(id),
    bodyPose: (id, time) => bodyPose(w.bodies, id, time), heat: ctx.formationHeat };
  const { spacing, ...spec } = leg;
  const members = cohort.includes(ship) ? cohort : [ship];
  const selectedLead = members[0].id;
  const request = { ...spec, pattern: "custom", leadId: selectedLead, offsets: members.map(h => slots[order.indexOf(h.id)]) };
  let plan, clockAt;
  if (existing) {
    const commonArrivalAt = existing.clockAt ?? existing.arrivalAt - order.indexOf(existing.shipId) * (leg.echelonSeconds ?? 0);
    const after = commonArrivalAt - at;
    if (after + order.indexOf(selectedLead) * (leg.echelonSeconds ?? 0) >= 5) {
      plan = Formation.plan(members, { ...request, arrivalAfter: after,
        ...(leg.objective.point ? { objective: { ...leg.objective, point: { ...existing.reference,
          x: existing.reference.x + existing.reference.vx * (at - existing.reference.epoch),
          y: existing.reference.y + existing.reference.vy * (at - existing.reference.epoch) } } } : {}) }, at, api);
      if (!plan.issues.length) clockAt = commonArrivalAt;
    }
  }
  if (!plan || plan.issues.length) plan = Formation.plan(members, request, at, api);
  if (plan.issues.length && members.length > 1)
    plan = Formation.plan([ship], { ...request, leadId: ship.id, offsets: [slots[order.indexOf(ship.id)]] }, at, api);
  if (plan.issues.length) return plan.issues.find(issue => issue.shipId === ship.id) ?? plan.issues[0];
  for (const hull of plan.hulls) {
    const installed = Formation.executionPlan(hull);
    installed.clockAt = clockAt ?? at + plan.arrivalAfter;
    installed.clockMembers = order;
    members.find(h => h.id === hull.shipId).flight.legs[index]._formation = installed;
  }
  return null;
}
function terminateSequenceLeg(progress, leg, goal, time) {
  const label = leg.mode === "formation" ? "Formation" : leg.mode === "strike" ? "Strike" : "Intercept";
  progress.status = "failed";
  progress.failure = {
    code: leg.mode === "formation" && goal.terminalReason === "lead-navigation-unavailable" ?
      "FORMATION_LEAD_UNAVAILABLE" : `${label.toUpperCase()}_TERMINATED`,
    legIndex: progress.index, time, ...goal,
    message: `${label} ended: ${goal.terminalReason}. Subsequent legs were not executed.`,
    recovery: "Inspect own propulsion and delivered target evidence, then issue a new route or coast.",
  };
}
function activeFlight(ship, flight, bodies, time, contacts = [], fix = null, deferCaptureTimeout = false, formationWorld = null) {
  if (ship.alive === false) return PatternFlight.coast;
  const hold = PatternFlight.waiting(ship);
  if (hold) {
    if (hold.mode === "capture" && (ship.captureTarget?.status === "invalidated" && ship.captureTarget.bodyId === hold.bodyId ||
        ctx.capturePickupReceipt(ship, hold)?.at < time)) return PatternFlight.coast;
    return hold;
  }
  if (PatternFlight.installedStation(ship, flight)) return flight;
  if (flight.mode === "breach-intercept") {
    if (ship.flightProgress?.status === "failed") return PatternFlight.coast;
    flight = ship.flightProgress?.breachTerminal ?? flight;
    if (flight.mode === "intercept") {
      const progress = ship.flightProgress;
      if (progress.status === "complete") return PatternFlight.coast;
      const goal = flightGoal(ship, flight, bodies, time, contacts, fix);
      if (goal.reached) {
        progress.status = "complete";
        progress.transitions.push({ index: progress.index, time, mode: "intercept" });
        return PatternFlight.coast;
      }
    }
  }
  if (flight.mode === "strike") bindStrikeTarget(ship, flight, time, contacts);
  if (HOLD_MODES.includes(flight.mode) && !moduleCount(ship, "drive")) {
    propulsionLost(ship, ship.flightProgress ||= { index: 0, startedAt: flight.startedAt ?? time, transitions: [] }, 0, flight.mode, time);
    return { mode: "coast" };
  }
  if (flight.mode === "station") {
    const progress = ship.flightProgress ||= { index: 0, startedAt: flight.startedAt ?? time, transitions: [] };
    const goal = flightGoal(ship, flight, bodies, time, contacts, fix);
    progress.goal = goal;
    progress.status = goal.reached ? "station-keeping" :
      stationTarget(ship, flight, bodies, time, contacts) ? "approaching" : "waiting-for-navigation";
    return flight;
  }
  if (["orbit", "rendezvous"].includes(flight.mode) && flight.bodyId && flight.arrivalAngle !== undefined) {
    const progress = ship.flightProgress ||= { index: 0, startedAt: flight.startedAt ?? time, status: "running", transitions: [] };
    if (progress.arrivedAt === undefined) {
      progress.goal = flightGoal(ship, flight, bodies, time, contacts, fix);
      if (progress.goal.reached) {
        progress.arrivedAt = time;
        progress.status = "complete";
        progress.transitions.push({ index: 0, time, mode: flight.mode });
      }
    }
    return flight;
  }
  if (flight.mode === "formation") {
    const progress = ship.flightProgress ||= { index: 0, startedAt: flight.startedAt, status: "running", transitions: [] };
    if (progress.status === "failed") return { mode: "coast" };
    const goal = flightGoal(ship, flight, bodies, time, contacts, fix);
    progress.goal = goal;
    if (goal.reached && progress.arrivedAt === undefined) {
      progress.arrivedAt = time;
      progress.transitions.push({ index: 0, time, mode: "formation" });
    }
    if (goal.failed || !moduleCount(ship, "drive") || progress.arrivedAt === undefined && time >= flight.startedAt + flight.timeout) {
      progress.status = "failed";
      progress.failure = { code: goal.failed ? "FORMATION_LEAD_UNAVAILABLE" : !moduleCount(ship, "drive") ? "PROPULSION_LOST" : "FORMATION_TIMEOUT",
        shipId: ship.id, legIndex: 0, time, ...goal,
        message: goal.failed ? "Fresh delivered lead navigation is unavailable; station keeping stopped." :
          "The hull did not achieve its timed formation slot; it is coasting.",
        recovery: "Inspect own propulsion and lead reports; explicitly replot the selected formation, increase timeout or relax slot tolerances." };
      return { mode: "coast" };
    }
    progress.status = progress.arrivedAt === undefined ? "running" : flight.maintainStation ? "station-keeping" : "complete";
    return flight;
  }
  if (flight.mode === "strike" && ship.interceptPlan?.execution?.terminalReason) {
    if (!ship.flightProgress || ship.flightProgress.breachTerminal && ship.flightProgress.status === "running") {
      const goal = flightGoal(ship, flight, bodies, time, contacts, fix);
      const progress = ship.flightProgress ||= { index: 0, startedAt: flight.startedAt ?? ship.interceptPlan.startedAt, transitions: [] };
      progress.status = goal.failed ? "failed" : "complete"; progress.goal = goal;
      if (goal.failed) ship.flightProgress.failure = { code: "STRIKE_TERMINATED", legIndex: null,
        time: ship.interceptPlan.execution.endedAt, terminalReason: goal.terminalReason,
        ...(goal.bodyId ? { bodyId: goal.bodyId } : {}),
        message: `Strike ended: ${goal.terminalReason}. The hull is coasting.`,
        recovery: "Inspect own propulsion, warhead hardware and delivered target evidence, then issue a new flight order." };
    }
    return { mode: "coast" };
  }
  if (flight.mode !== "sequence") {
    if (flight.mode !== "capture") return flight;
    if (flight.bodyId && ship.captureTarget?.bodyId === flight.bodyId && ship.captureTarget.status === "invalidated")
      return { mode: "coast" };
    const pickup = ctx.capturePickupReceipt(ship, flight);
    return pickup && pickup.at < time ? { mode: "coast" } : flight;
  }
  const progress = ship.flightProgress ||= { index: 0, startedAt: flight.startedAt ?? time, status: "running", transitions: [] };
  const failedFlight = () => {
    delete progress.breachSpool;
    delete progress.breachTerminal;
    const next = flight.legs[progress.index]?.onFailure;
    if (!Number.isInteger(next) || next <= progress.index || next >= flight.legs.length) return { mode: "coast" };
    (progress.fallbacks ||= []).push({ fromLeg: progress.index, toLeg: next, at: time, failure: clone(progress.failure) });
    progress.index = next; progress.startedAt = time; progress.status = "running";
    delete progress.failure; delete progress.reported; delete progress.bestGoal; delete progress.goal; delete ship.interceptPlan;
    return activeFlight(ship, flight, bodies, time, contacts, fix, deferCaptureTimeout, formationWorld);
  };
  if (progress.status === "failed") return failedFlight();
  if (progress.status === "complete") {
    const last = flight.legs.at(-1);
    if (HOLD_MODES.includes(last.mode) && !moduleCount(ship, "drive")) {
      propulsionLost(ship, progress, flight.legs.length - 1, last.mode, time);
      return { mode: "coast" };
    }
    if (last.mode === "station") {
      const current = { ...last, startedAt: progress.startedAt };
      progress.goal = flightGoal(ship, current, bodies, time, contacts, fix);
      progress.stationStatus = progress.goal.reached ? "station-keeping" :
        stationTarget(ship, current, bodies, time, contacts) ? "approaching" : "waiting-for-navigation";
    }
    if (last.mode === "formation" && last.maintainStation) {
      const current = { ...last, startedAt: progress.startedAt };
      progress.goal = flightGoal(ship, current, bodies, time, contacts, fix);
      if (progress.goal.failed) {
        terminateSequenceLeg(progress, current, progress.goal, time);
        return failedFlight();
      }
      return current;
    }
    return ["orbit", "rendezvous", "waypoint", "station"].includes(last.mode) ?
      { ...last, startedAt: progress.startedAt } : { mode: "coast" };
  }
  for (let tries = 0; tries <= flight.legs.length; tries++) {
    const current = flight.legs[progress.index];
    if (current.mode === "formation" && !current._formation) {
      // Only plan at the shared epoch, after all hulls have completed the previous motion step.
      if (!formationWorld) return { mode: "coast" };
      const issue = activateFormation(formationWorld, ship, flight, progress.index, time);
      if (issue) {
        progress.status = "failed";
        progress.failure = { ...issue, legIndex: progress.index, time, goal: { mode: "formation" } };
        return failedFlight();
      }
    }
    const leg = progress.breachTerminal ?? { ...current, startedAt: progress.startedAt };
    if (leg.mode === "strike") bindStrikeTarget(ship, leg, time, contacts);
    const timed = timedFlight(leg);
    if (leg.mode === "capture" && leg.bodyId && fix?.kind === "mobile" && !ship.carryingRelic) {
      progress.status = "failed"; progress.failure = { code: "CAPTURE_TARGET_MOVED", legIndex: progress.index, time,
        message: `Delivered beacon evidence no longer places the relic on ${leg.bodyId}. Later legs were not executed.`,
        recovery: "Replan capture without bodyId to use your mobile beacon fix, or pursue the new estimated position." };
      return failedFlight();
    }
    if (leg.mode === "capture" && leg.bodyId && ship.captureTarget?.bodyId === leg.bodyId &&
      ship.captureTarget.status === "invalidated" && !ship.carryingRelic) {
      progress.status = "failed"; progress.failure = { code: "CAPTURE_TARGET_INVALIDATED", legIndex: progress.index, time,
        targetReason: ship.captureTarget.reason,
        message: `Committed site ${leg.bodyId} was invalidated by ${ship.captureTarget.reason}. Later legs were not executed.`,
        recovery: "Survey another candidate and explicitly replan; an unrelated preferred body fix does not invalidate a committed site." };
      return failedFlight();
    }
    const next = flight.legs[progress.index + 1];
    const goal = timed ? null : sequenceGoal(ship, leg, next, bodies, time, contacts, fix);
    progress.goal = goal;
    if (goal) {
      const score = goalScore(goal);
      if (progress.bestGoal?.legIndex !== progress.index || score < progress.bestGoal.score)
        progress.bestGoal = { legIndex: progress.index, at: time, score, ...goal };
    }
    if (goal?.failed) {
      terminateSequenceLeg(progress, leg, goal, time);
      return failedFlight();
    }
    const tolerance = 1e-8;
    if (goal?.reached || timed && leg.duration !== undefined && time >= progress.startedAt + leg.duration - tolerance) {
      const completedAt = timed ? progress.startedAt + leg.duration : time;
      progress.transitions.push({ index: progress.index, time: completedAt, mode: leg.mode,
        ...(leg.mode === "formation" ? { formationArrival: { ...goal } } : {}),
        ...(goal?.contactId ? { contactId: goal.contactId, observedAt: goal.observedAt } : {}) });
      if (leg.mode === "coast" && leg.until) progress.gateTarget = {
        legIndex: progress.index, at: completedAt, contactId: goal.contactId ?? null,
        bodyId: goal.bodyId ?? null, observedAt: goal.observedAt ?? null };
      if (progress.index === flight.legs.length - 1) {
        progress.status = "complete";
        if (leg.mode === "station") progress.stationStatus = "station-keeping";
        if (leg.mode === "formation" && leg.maintainStation) progress.arrivedAt = time;
        return ["orbit", "rendezvous", "waypoint", "station"].includes(leg.mode) || leg.mode === "formation" && leg.maintainStation ?
          leg : { mode: "coast" };
      }
      delete progress.breachTerminal;
      progress.index++; progress.startedAt = completedAt; continue;
    }
    if (!timed && !(leg.mode === "capture" && deferCaptureTimeout) &&
      !(progress.breachSpool && progress.breachSpool.startedAt + Physical.BREACH_SPOOL_SECONDS <= progress.startedAt + leg.timeout) &&
      time >= progress.startedAt + leg.timeout - tolerance) {
      progress.status = "failed";
      progress.failure = { code: "GOAL_TIMEOUT", legIndex: progress.index, time, ...goal,
        shipId: ship.id, goal: { mode: leg.mode, bodyId: leg.bodyId ?? leg.until?.bodyId ?? null, condition: goal.condition },
        best: clone(progress.bestGoal), elapsed: time - progress.startedAt, timeout: leg.timeout,
        message: `Leg ${progress.index + 1} did not achieve ${goal.condition} within ${leg.timeout} s. Subsequent legs were not executed.`,
        recovery: leg.until?.bodyId ? "This zero-thrust coast does not enter the public-body range. Use ballistic_aim to change boost/arrival/standoff, or revise the gate range and timeout; preview complete surface clearance. A coast cannot steer." :
          leg.until ? "No qualifying fresh receiver-delivered range opened this cold gate. Review range/age and receiver support, or replot; the timeout stops later legs without issuing a strike." :
          leg.bodyId ? "For relic work, use a capture leg directly, or orbit followed by capture at the same body without arrivalAngle (capture-ready completion). Alternatively issue an independent capture module mission alongside continuous orbit. For a precise orbit, extend timeout and preview; this forecast is not proof every route is impossible." :
          "Increase this leg's timeout, relax its arrival constraints, or add propulsion. Replan from the current observed state." };
      if (["orbit", "rendezvous", "waypoint", "capture"].includes(leg.mode))
        Object.assign(progress.failure, goalGuidanceDiagnostic(ship, leg, time, progress.startedAt, goal));
      return failedFlight();
    }
    function goalScore(goal) {
      const tolerance = goal.tolerance || {};
      const values = [["altitudeError", "altitude"], ["positionError", "position"], ["velocityError", "velocity"], ["angleError", "angle"]]
        .filter(([field, limit]) => Number.isFinite(goal[field]) && tolerance[limit] > 0)
        .map(([field, limit]) => goal[field] / tolerance[limit]);
      if (Number.isFinite(goal.altitude) && tolerance.altitudeMax > 0)
        values.push(goal.altitude > tolerance.altitudeMinExclusive ? goal.altitude / tolerance.altitudeMax :
          1 + (tolerance.altitudeMinExclusive - goal.altitude) / tolerance.altitudeMax);
      return values.length ? Math.max(0, ...values) : Number.MAX_VALUE;
    }
    if (!moduleCount(ship, "drive") && !["coast", "capture"].includes(leg.mode) && !(leg.mode === "burn" && leg.power === 0)) {
      progress.status = "failed"; progress.failure = { code: "PROPULSION_LOST", legIndex: progress.index, time,
        message: `Leg ${progress.index + 1} requires propulsion; no operational drives remain. Subsequent legs were not executed.`,
        recovery: "Issue coast orders or use another vessel." };
      return failedFlight();
    }
    return leg;
  }
  throw new Error("Flight sequence did not advance consistently.");
}
function goalGuidanceDiagnostic(ship, flight, time, startedAt, goal = ship.flightProgress?.goal) {
  const unmet = [["altitudeError", "altitude", "km"], ["positionError", "position", "km"],
    ["velocityError", "velocity", "km/s"], ["angleError", "angle", "rad"]].flatMap(([field, tolerance, unit]) =>
    Number.isFinite(goal?.[field]) && goal.tolerance?.[tolerance] > 0 && goal[field] > goal.tolerance[tolerance] ?
      [{ field, actual: goal[field], max: goal.tolerance[tolerance], unit }] : []);
  const limiting = [...unmet].sort((a, b) => b.actual / b.max - a.actual / a.max)[0];
  return { scope: "Bounded goal guidance using public surfaces; not an exhaustive search or proof that every route is impossible.",
    ...(unmet.length ? { unmet, limiting,
      recovery: `${limiting.field} is ${limiting.actual.toPrecision(4)} ${limiting.unit}; required ≤${limiting.max} ${limiting.unit}. ` +
        (flight.mode === "orbit" || flight.mode === "rendezvous" && flight.bodyId ?
          "For excavation use capture directly, or orbit → capture at the same body without arrivalAngle for capture-ready completion; a precise cover orbit must also match circular velocity and phase. Otherwise change approach/phase or extend timeout and preview again." :
          flight.mode === "waypoint" ? "A waypoint follows linear barycentric motion from this leg's start, not a body's curved orbit. Use orbit/capture bodyId for body-relative work, or replot and preview the moving point." :
            "Relax the arrival constraint or change approach and preview again.") + " This timeout is not an ETA or proof all routes are impossible." } : {}),
    limits: { acceleration: acceleration(ship, flight.emergencyPower === true), mass: mass(ship), maxSpeed: RULES.maxSpeed,
      ...(flight.emergencyPower === true ? { emergencyPower: true } : {}),
      timeout: flight.timeout ?? null, elapsed: time - startedAt } };
}
// Open-loop rest-to-rest estimate from own state and public ephemerides; guidance text only, never a command.
function explicitLegEstimate(w, ship, flight, forecastEnd, closest) {
  if (!ship || !["station", "waypoint", "orbit", "rendezvous"].includes(flight?.mode)) return null;
  const body = flight.bodyId && w.bodies.find(b => b.id === flight.bodyId);
  const pose = body && bodyPose(w.bodies, body.id, w.time);
  const angle = flight.arrivalAngle ?? (pose ? Math.atan2(ship.y - pose.y, ship.x - pose.x) : 0);
  const target = flight.mode === "station" ? stationTarget(ship, flight, w.bodies, w.time, []) :
    flight.mode === "waypoint" ? flightTarget({ ...flight, startedAt: w.time }, w.bodies, w.time, [], null) :
      pose ? { x: pose.x + (body.radius + (flight.altitude ?? ctx.rulesFor(w).orbitAltitude)) * Math.cos(angle),
        y: pose.y + (body.radius + (flight.altitude ?? ctx.rulesFor(w).orbitAltitude)) * Math.sin(angle), vx: pose.vx, vy: pose.vy } : null;
  const a = acceleration(ship, flight.emergencyPower === true);
  if (!target || !(a > 0) || ![target.x, target.y, target.vx, target.vy].every(Number.isFinite)) return null;
  const dx = target.x - ship.x, dy = target.y - ship.y, distance = Math.hypot(dx, dy);
  const rvx = ship.vx - target.vx, rvy = ship.vy - target.vy, relativeSpeed = Math.hypot(rvx, rvy);
  const round = (v, n = 3) => +v.toFixed(n);
  const nullSeconds = relativeSpeed / a;
  // Relative drift while nulling velocity shifts the remaining offset.
  const rx = dx - rvx * nullSeconds / 2, ry = dy - rvy * nullSeconds / 2, remaining = Math.hypot(rx, ry);
  const half = Math.sqrt(remaining / a), heading = Math.atan2(ry, rx);
  const duration = seconds => Math.max(.05, round(seconds, 1));
  const legs = [...(relativeSpeed > .05 ? [{ mode: "burn", heading: round(Math.atan2(-rvy, -rvx)), power: 1, duration: duration(nullSeconds) }] : []),
    { mode: "burn", heading: round(heading), power: 1, duration: duration(half) },
    { mode: "burn", heading: round(ctx.wrap(heading + Math.PI)), power: 1, duration: duration(half) }];
  const estimatedSeconds = legs.reduce((sum, leg) => sum + leg.duration, 0);
  const peakSpeed = Math.max(Math.hypot(ship.vx, ship.vy), Math.hypot(target.vx, target.vy),
    Math.hypot(target.vx + a * half * Math.cos(heading), target.vy + a * half * Math.sin(heading)));
  const { startedAt, ...finalGoal } = flight;
  const available = Number.isFinite(forecastEnd) ? forecastEnd - w.time : null;
  const estimate = { distanceKm: round(distance, 1), relativeSpeed: round(relativeSpeed), acceleration: round(a, 4),
    legs, estimatedSeconds: round(estimatedSeconds, 1), forecastSeconds: available === null ? null : round(available, 2),
    frame: body ? `body-relative:${body.id}` : "target-velocity-relative",
    speedCap: { limitKmS: RULES.maxSpeed, peakOpenLoopKmS: round(peakSpeed),
      status: peakSpeed > RULES.maxSpeed ? "would-limit-open-loop; burn pair timing invalid" : "within-kinematic-bound" },
    ...(flight.emergencyPower === true ? { emergencyPower: true } : {}),
    phases: [...(relativeSpeed > .05 ? ["null-relative-velocity"] : []), "accelerate", "brake"],
    suggestedFlight: { mode: "sequence", legs: [...legs.map(l => flight.emergencyPower === true ? { ...l, emergencyPower: true } : l),
      { ...finalGoal, timeout: Math.max(flight.timeout ?? 0, 600) }] },
    finalVelocity: ["orbit", "rendezvous"].includes(flight.mode) && flight.hold !== "station" ?
      "Burn pair ends near body-relative rest; final body goal must still insert circular velocity and requested phase." : "match target velocity",
    ...(closest ? { closest: { at: round(closest.at, 2), positionErrorKm: round(closest.positionError, 1),
      velocityError: closest.velocityError === null ? null : round(closest.velocityError) } } : {}),
    basis: "Own state, selected rated/emergency acceleration and public target motion now; ignores differential gravity, target curvature, surfaces and combat. Preview and validate the suggested sequence; this is no safe-route proof." };
  const fmt = leg => `burn heading ${leg.heading} rad power 1 for ${leg.duration} s`;
  const text = `Target is ${round(distance, 0)} km away at ${round(relativeSpeed, 2)} km/s relative; ` +
    (closest ? `closest forecast approach ${round(closest.positionError, 0)} km at t=${round(closest.at, 1)}. ` : "") +
    `Explicit rest-to-rest at ${round(a, 3)} km/s²: ${legs.map(fmt).join(", then ")} (~${round(estimatedSeconds, 0)} s), ` +
    `then the same ${flight.mode} leg with a timeout, as one sequence; preview it because the target's curved motion is not included.` +
    (available !== null && estimatedSeconds > available ? ` That estimate exceeds the ${round(available, 0)} s forecast before the match limit; choose a nearer goal or another hull.` : "");
  return { estimate, text };
}
function centralGoalDetour(ship, target, body, pose, a, direction, out, docking = false) {
  const targetRadius = Math.hypot(target.x - pose.x, target.y - pose.y);
  // The old fixed buffer enclosed compact-system destinations, so its moving
  // lookahead could circle forever without ever releasing the actual goal.
  const margin = Math.min(150000, Math.max(1000, (targetRadius - body.radius) / 4));
  let clearance = Math.max(body.radius + (ship.radius || 0) + margin,
    Math.min(Math.sqrt(body.mu / (a * .5)), body.radius + Math.max(1000, (targetRadius - body.radius) / 2)));
  // A falling rendezvous target can enter the nominal buffer before coupling.
  // Leave a direct approach to it without shrinking the physical exclusion radius.
  if (docking) clearance = Math.min(clearance,
    Math.max(body.radius + (ship.radius || 0), (targetRadius + body.radius) / 2));
  if (Combat.sweptCircle(ship, target, pose, pose, clearance) === null) return null;
  const radius = Math.hypot(ship.x - pose.x, ship.y - pose.y);
  const ux = (ship.x - pose.x) / Math.max(1, radius), uy = (ship.y - pose.y) / Math.max(1, radius);
  // A buffer is not a wall: a near-surface hull can depart directly outward.
  if ((target.x - ship.x) * ux + (target.y - ship.y) * uy > 0) return null;
  const cross = (ship.x - pose.x) * (target.y - pose.y) - (ship.y - pose.y) * (target.x - pose.x);
  const angular = (ship.x - pose.x) * (ship.vy - pose.vy) - (ship.y - pose.y) * (ship.vx - pose.vx);
  // Preserve an established turn as the destination moves, without a resettable planner cache.
  const turn = (Math.abs(angular) > radius ? Math.sign(angular) : Math.sign(cross)) || direction;
  const angle = turn * .6, c = Math.cos(angle), s = Math.sin(angle);
  // 1.4*cos(.6)>1 keeps the lookahead's radial projection outside the buffer, avoiding a trapped inner circle.
  out ||= {};
  out.x = pose.x + (ux * c - uy * s) * clearance * 1.4;
  out.y = pose.y + (uy * c + ux * s) * clearance * 1.4;
  out.vx = pose.vx; out.vy = pose.vy; out.centralDetour = true;
  return out;
}
const stationScratch = new WeakMap(), patternReferences = new WeakMap();
const patternSampleTarget = {}, patternSamplePose = {};
const dockingTarget = {}, dockingBodyPose = {};
function friendlyStationForce(ship, inventory, reference, flight, bodies, time, age, poseAt, target, out, pose, slot) {
  out.x = out.y = 0;
  if (!reference || !Space.sameLayer(ship, reference) || !ship.alive) return out;
  const m = Physical.mass(inventory), a = m ? Physical.driveForceLimit(driveSlots(inventory), flight.emergencyPower === true) / m : 0;
  if (!a) return out;
  target.centralDetour = false;
  if (slot) {
    if (!PatternFlight.targetInto(slot, ship, reference, bodies, time, age, poseAt, target, pose)) return out;
  } else {
    target.vx = reference.vx; target.vy = reference.vy;
    target.x = reference.x + reference.vx * age + flight.offset.x;
    target.y = reference.y + reference.vy * age + flight.offset.y;
  }
  let dx = target.x - ship.x, dy = target.y - ship.y;
  const dv = Math.hypot(ship.vx - target.vx, ship.vy - target.vy);
  const tgo = Math.max(10, 2 * Math.sqrt(Math.max(1, Math.hypot(dx, dy)) / a), 2 * dv / a);
  target.x += target.vx * tgo; target.y += target.vy * tgo;
  let gx = 0, gy = 0, avoid = true;
  if (Space.layer(ship) === 0) for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i];
    const p = poseAt(bodies, body.id, time, pose), bx = p.x - ship.x, by = p.y - ship.y;
    const distance = Math.hypot(bx, by), r = Math.max(body.radius, distance), factor = body.mu / r ** 3;
    gx += bx * factor; gy += by * factor;
    if (!avoid) continue;
    if (body.kind === "star") {
      if (centralGoalDetour(ship, target, body, p, a, flight.direction ?? 1, target)) avoid = false;
    } else {
      const clearance = body.radius + 1000;
      if (Combat.sweptCircle(ship, target, p, p, clearance) !== null && distance > clearance * 1.1) {
        const ux = -bx / distance, uy = -by / distance;
        const sign = (target.x - ship.x) * by - (target.y - ship.y) * bx >= 0 ? 1 : -1;
        target.x = p.x + (ux - sign * uy) * clearance * 1.6;
        target.y = p.y + (uy + sign * ux) * clearance * 1.6;
        target.vx = p.vx; target.vy = p.vy; avoid = false;
      }
    }
  }
  dx = target.x - ship.x; dy = target.y - ship.y;
  let ax, ay;
  if (target.centralDetour) {
    const d = Math.hypot(dx, dy), speed = Math.min(RULES.maxSpeed,
      Math.max(Math.hypot(ship.vx - target.vx, ship.vy - target.vy), Math.sqrt(a * d)));
    ax = (target.vx + dx / Math.max(1, d) * speed - ship.vx) / 30;
    ay = (target.vy + dy / Math.max(1, d) * speed - ship.vy) / 30;
  } else {
    ax = 6 * (dx - ship.vx * tgo) / tgo ** 2 - 2 * (target.vx - ship.vx) / tgo;
    ay = 6 * (dy - ship.vy * tgo) / tgo ** 2 - 2 * (target.vy - ship.vy) / tgo;
  }
  ax -= gx; ay -= gy;
  const n = Math.hypot(ax, ay), scale = n > a ? a / n : 1;
  out.x = ax * scale * m; out.y = ay * scale * m;
  return out;
}
function driveSlots(inventory) {
  let n = 0;
  for (let i = 0; i < inventory.length; i++) {
    const m = inventory[i];
    if (m.type === "drive" && m.hp > 0) n++;
  }
  return n;
}
function celestialAcceleration(bodies, body, time, poseAt = bodyPose) {
  let x = 0, y = 0;
  // Differentiate the prescribed ephemerides, which need not equal gravity evaluated at the body's center.
  while (body.parentId) {
    const parent = bodies.find(b => b.id === body.parentId);
    const p = poseAt(bodies, body.id, time), q = poseAt(bodies, parent.id, time), n = TAU / body.period;
    x -= n * n * (p.x - q.x); y -= n * n * (p.y - q.y);
    body = parent;
  }
  return { x, y };
}
function stationAssessment(ship, flight, bodies, time) {
  const body = bodies.find(b => b.id === flight.bodyId), pose = bodyPose(bodies, body.id, time);
  const radius = body.radius + flight.altitude, offset = { x: radius * Math.cos(flight.arrivalAngle), y: radius * Math.sin(flight.arrivalAngle) };
  const point = { x: pose.x + offset.x, y: pose.y + offset.y, vx: pose.vx, vy: pose.vy, layer: 0 };
  const center = celestialAcceleration(bodies, body, time), g = ctx.gravity(bodies, point, time);
  const required = { x: center.x - g.x, y: center.y - g.y };
  const obstruction = bodies.find(b => Math.hypot(point.x - bodyPose(bodies, b.id, time).x,
    point.y - bodyPose(bodies, b.id, time).y) <= b.radius + (ship.radius ?? 0));
  return { bodyId: body.id, epoch: time, frame: "body-centred map axes; counter-clockwise from +x",
    altitude: flight.altitude, arrivalAngle: ctx.wrap(flight.arrivalAngle), offset, point,
    requiredAcceleration: Math.hypot(required.x, required.y), accelerationVector: required,
    ratedAcceleration: acceleration(ship), availableAcceleration: acceleration(ship, flight.emergencyPower === true),
    emergencyPower: flight.emergencyPower === true, ...(obstruction ? { obstruction: obstruction.id } : {}),
    accelerationScope: "Instantaneous public ephemerides and combined gravity at this epoch; later geometry or hardware damage can change feasibility." };
}
function navigationUsesContacts(flight) {
  if (flight.mode === "station") return !!flight.contactId;
  return !["coast", "burn", "escape", "evasive", "orbit"].includes(flight.mode) &&
    !(flight.mode === "capture" && !flight.cargoId);
}
const breachNoThrust = Object.freeze({ x: 0, y: 0 });
function breachIntercept(ship, flight, bodies, time, contacts, force) {
  const toLayer = flight.toLayer ?? 0, fromLayer = Space.layer(ship);
  if (Math.abs(toLayer - fromLayer) !== 1) return force ? breachNoThrust : false;
  const horizon = Physical.BREACH_SPOOL_SECONDS + (flight.leadSeconds ?? 0);
  const ratio = Space.scale(fromLayer) / Space.scale(toLayer);
  let x, y, vx, vy;
  if (flight.contactId) {
    const target = ContactTargeting.resolve(ship, flight.contactId, contacts, time, ["track"], toLayer);
    if (!target || !(time - Fleet.observationEpoch(target) <= 180)) return force ? breachNoThrust : false;
    const age = time + horizon - target.epoch;
    vx = target.vx; vy = target.vy; x = target.x + vx * age; y = target.y + vy * age;
  } else if (flight.bodyId) {
    const body = bodyById(bodies, flight.bodyId), target = body && bodyPose(bodies, body.id, time + horizon);
    if (!target) return force ? breachNoThrust : false;
    const dx = ship.x / ratio - target.x, dy = ship.y / ratio - target.y;
    const distance = Math.hypot(dx, dy), standoff = body.radius + (ship.radius ?? 0) + 100;
    x = target.x + (distance ? dx / distance : 1) * standoff;
    y = target.y + (distance ? dy / distance : 0) * standoff;
    vx = target.vx; vy = target.vy;
  } else {
    const point = flight.point, age = time + horizon - (flight.startedAt ?? time);
    vx = point.vx ?? 0; vy = point.vy ?? 0;
    x = point.x + vx * age; y = point.y + vy * age;
  }
  const coast = fromLayer === 0 && ctx.integrate(bodies, ship, time, Physical.BREACH_SPOOL_SECONDS, breachNoThrust);
  const dx = x * ratio - (coast ? coast.x : ship.x + ship.vx * Physical.BREACH_SPOOL_SECONDS);
  const dy = y * ratio - (coast ? coast.y : ship.y + ship.vy * Physical.BREACH_SPOOL_SECONDS);
  if (!force) return Math.hypot(dx, dy) <= ratio *
    (moduleCount(ship, "warhead") && moduleCount(ship, "drive") === 1 ? (flight.fuseRadius ?? SENSOR.blastRadius) / 2 : 100);
  const a = acceleration(ship, flight.emergencyPower === true);
  const response = Math.max(Physical.BREACH_SPOOL_SECONDS, Math.sqrt(Math.hypot(dx, dy) / Math.max(a, 1e-9)));
  const ax = 2 * dx / response ** 2 + (vx * ratio - ship.vx) / response;
  const ay = 2 * dy / response ** 2 + (vy * ratio - ship.vy) / response;
  const scale = mass(ship) * Math.min(1, a / Math.max(1e-12, Math.hypot(ax, ay)));
  force.x = ax * scale; force.y = ay * scale;
  return force;
}
const breachForce = {};
function damageTranslationDrives(ship) {
  const drives = ship.inventory.filter(m => m.type === "drive" && m.hp > 0).sort((a, b) => a.id.localeCompare(b.id));
  const lost = drives.slice(0, Math.ceil(drives.length / 2));
  for (const m of lost) { m.hp = 0; m.alive = false; }
  Topology.geometry(ship);
  if (!ship.inventory.some(m => m.hp > 0)) ship.alive = false;
  return lost.map(m => m.id);
}
function normalizeFlight(flight, sourceLayer) {
  const copy = clone(flight);
  if (copy.mode === "sequence") {
    copy.legs = copy.legs.map(leg => {
      const normalized = normalizeFlight(leg, sourceLayer);
      if (["translate", "crash-translate", "breach-intercept"].includes(leg.mode)) sourceLayer = normalized.toLayer;
      return normalized;
    });
  } else if (["translate", "crash-translate", "breach-intercept"].includes(copy.mode)) {
    const node = Space.GATEWAYS.find(g => g.id === copy.nodeId);
    copy.fromLayer = sourceLayer; copy.toLayer ??= copy.mode === "breach-intercept" ? 0 : Space.destination(node, sourceLayer);
  }
  return copy;
}
function transitionShip(ship, from, time, bodies, contacts = [], fix = null, crashOnly = false,
  emissions, fromTime, origin = 0) {
  const progress = ship.flightProgress, spool = progress?.breachSpool;
  const installed = ship.flight.mode === "sequence" ? ship.flight.legs[progress?.index ?? 0] : ship.flight;
  if (crashOnly && !spool && !["crash-translate", "breach-intercept"].includes(installed?.mode)) return null;
  const hasCargo = Array.isArray(ship.cargoModuleIds) ? ship.cargoModuleIds.length > 0 : ship.carryingRelic;
  if (spool && Space.layer(ship) === spool.fromLayer) {
    if (emissions && !crashOnly) Physical.recordBreachEmission(emissions, ship, from, fromTime, time, spool, Space.SCALES, origin);
    if (!ship.alive || hasCargo || !moduleCount(ship, "drive")) {
      delete progress.breachSpool;
      progress.status = "failed";
      ship.translationFailure = progress.failure = { code: "PROPULSION_LOST", time, legIndex: progress.index,
        message: "Emergency breach aborted: the hull no longer has propulsion or is carrying a relic.",
        recovery: "Remain in the current layer and issue a new route to an eligible powered hull." };
      return null;
    }
  }
  const flight = activeFlight(ship, ship.flight, bodies, time, contacts, fix, false);
  const emergency = flight.mode === "crash-translate" || flight.mode === "breach-intercept";
  if (spool && (!emergency || progress.index !== spool.index)) delete progress.breachSpool;
  if (crashOnly && !emergency) return null;
  if (ship.flight.mode !== "sequence" && (emergency || flight.mode === "translate") &&
    Space.layer(ship) !== flight.toLayer && !moduleCount(ship, "drive"))
    ship.translationFailure ||= { code: "PROPULSION_LOST", time, message: "Armed translation cannot execute: no operational drives remain.",
      recovery: "Coast in the current layer, or route another vessel. There is no automatic crash fallback." };
  if (!ship.alive || hasCargo || (!emergency && flight.mode !== "translate") ||
    Math.abs(Space.layer(ship) - flight.toLayer) !== 1 || !moduleCount(ship, "drive")) return null;
  if (emergency) {
    if (ship.translationFailure) return null;
    const active = ship.flightProgress?.breachSpool;
    if (!active) {
      if (crashOnly && (flight.mode === "crash-translate" || breachIntercept(ship, flight, bodies, time, contacts))) {
        const progress = ship.flightProgress ||= { index: 0, startedAt: flight.startedAt ?? time, status: "running", transitions: [] };
        progress.breachSpool = { startedAt: time, index: progress.index, fromLayer: Space.layer(ship), toLayer: flight.toLayer };
      }
      return null;
    }
    if (crashOnly || time < active.startedAt + Physical.BREACH_SPOOL_SECONDS) return null;
    delete ship.flightProgress.breachSpool;
  } else {
    const node = Space.nodes(bodies).find(g => g.id === flight.nodeId);
    if (!node || Space.destination(node, Space.layer(ship)) !== flight.toLayer) return null;
    const target = Space.endpoint(node, Space.layer(ship));
    if (Combat.sweptCircle(from, ship, target, target, Space.APERTURE) === null) return null;
  }
  const before = { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, layer: Space.layer(ship), segment: ship.layerSegment ?? 0 };
  const lostDrives = emergency ? damageTranslationDrives(ship) : [];
  Object.assign(ship, Space.mapPosition(before, flight.toLayer), { layerSegment: before.segment + 1 });
  const result = { time, fromLayer: before.layer, toLayer: ship.layer, nodeId: flight.nodeId ?? null,
    emergency, lostDrives, before };
  ship.lastTranslation = result;
  if (flight.mode === "breach-intercept") {
    const terminal = { startedAt: time };
    if (flight.emergencyPower !== undefined) terminal.emergencyPower = flight.emergencyPower;
    if (moduleCount(ship, "warhead")) {
      Object.assign(terminal, { mode: "strike", contactId: flight.contactId ?? "nearest-contact", _breachBallistic: !moduleCount(ship, "drive") });
      for (const key of ["arm", "armRange", "fuseRadius", "fuseMaxSigma", "fuseMaxAge", "terminalThrust", "closestApproachFuse"])
        if (flight[key] !== undefined) terminal[key] = flight[key];
    } else if (flight.contactId) Object.assign(terminal, { mode: "intercept", profile: "least-time", contactId: flight.contactId, range: 100 });
    else {
      Object.assign(terminal, { mode: "intercept", pointEpoch: flight.startedAt ?? time, _breachCoordinate: true });
      if (flight.point) terminal.point = flight.point;
      if (flight.bodyId) {
        terminal.bodyId = flight.bodyId;
        const body = bodyById(bodies, flight.bodyId), p = bodyPose(bodies, body.id, time);
        const dx = ship.x - p.x, dy = ship.y - p.y, distance = Math.hypot(dx, dy);
        const standoff = body.radius + (ship.radius ?? 0) + 100;
        terminal.offsetX = (distance ? dx / distance : 1) * standoff;
        terminal.offsetY = (distance ? dy / distance : 0) * standoff;
      }
    }
    if (flight.timeout !== undefined) terminal.timeout = Math.max(0, flight.startedAt + flight.timeout - time);
    ship.flightProgress.breachTerminal = terminal;
    delete ship.interceptPlan;
  } else if (emergency && ship.flight.mode !== "sequence") ship.flightProgress.status = "complete";
  activeFlight(ship, ship.flight, bodies, time, contacts, fix, false);
  return result;
}
function navigation(ship, flight, bodies, time, contacts = [], fix = null, interceptContext = ctx.systemApi) {
  if (!ship.inventory.length || !ship.alive) return { x: 0, y: 0 };
  if (ship.flightProgress?.breachSpool) return breachNoThrust;
  if (ship.docking?.targetPose) {
    const dock = ship.docking, leg = flight.mode === "sequence" ? flight.legs[ship.flightProgress?.index ?? 0] : flight;
    const emergency = dock.rescue ? dock.rescue.config.emergencyPower : dock.kind === "rendezvous" && leg?.emergencyPower === true;
    const power = dock.rescue?.config.maxPower ?? 1, m = mass(ship);
    const limit = driveForce(ship, emergency) * power, layer = Space.layer(ship);
    const previous = dock.guidance;
    if (dock.kind === "rendezvous" && previous?.targetId === dock.targetId && previous.layer === layer &&
      previous.mass === m && previous.limit === limit && previous.emergency === emergency &&
      time < previous.until - 1e-8) return previous.force;
    const p = dock.targetPose, age = time - (p.epoch ?? time), a = m ? limit / m : 0;
    let dx = p.x + p.vx * age - ship.x, dy = p.y + p.vy * age - ship.y, d = Math.hypot(dx, dy);
    let vx = p.vx, vy = p.vy, detouring = false;
    if (layer === 0 && d >= 20 && a > 0) {
      dockingTarget.x = p.x + p.vx * age; dockingTarget.y = p.y + p.vy * age;
      const poseAt = interceptContext.flightPoseAt ?? bodyPose;
      for (const body of bodies) {
        const pose = poseAt(bodies, body.id, time, dockingBodyPose);
        if (!centralGoalDetour(ship, dockingTarget, body, pose, a, 1, dockingTarget, true)) continue;
        dx = dockingTarget.x - ship.x; dy = dockingTarget.y - ship.y; d = Math.hypot(dx, dy);
        vx = dockingTarget.vx; vy = dockingTarget.vy;
        detouring = true;
        break;
      }
    }
    // Rescue needs braking margin before a falling hull's deadline, not the old
    // full-speed pursuit followed by a long velocity-error settling tail.
    const approach = Math.min(RULES.maxSpeed, Math.sqrt((dock.rescue ? 1 : 2) * a * Math.max(0, d - .35)));
    const response = Math.max(.25, Math.min(dock.rescue ? 2 : 10, d / Math.max(1, approach)));
    let fx = m * (vx + (d ? dx / d * approach : 0) - ship.vx) / response;
    let fy = m * (vy + (d ? dy / d * approach : 0) - ship.vy) / response;
    if (detouring) {
      const g = ctx.gravity(bodies, ship, time, interceptContext.flightPoseAt ?? bodyPose, dockingBodyPose);
      fx -= m * g.x; fy -= m * g.y;
    }
    const size = Math.hypot(fx, fy);
    const bounded = size > limit ? { x: fx * limit / size, y: fy * limit / size } : { x: fx, y: fy };
    if (emergency && (bounded.x || bounded.y)) bounded.emergencyPower = true;
    if (dock.kind === "rendezvous") {
      const period = dockingCadence(ship);
      // Re-test the moving line of sight at each physical sample, including
      // the first clear sample past the limb; a player pause doesn't replan it.
      dock.guidance = { targetId: dock.targetId, layer, mass: m, limit, emergency, period,
        until: (Math.floor(time / period + 1e-8) + 1) * period, force: bounded };
    }
    return bounded;
  }
  flight = PatternFlight.waiting(ship) || flight;
  if (flight.mode === "station" && flight.shipId) {
    let scratch = stationScratch.get(ship);
    if (!scratch) stationScratch.set(ship, scratch = { target: {}, out: {}, pose: {} });
    const slot = PatternFlight.installedStation(ship, flight);
    const reference = slot ? patternReferences.get(ship) : Fleet.friendlyOf(ship, flight.shipId);
    const age = slot ? 0 : time - reference?.epoch, evidenceAge = reference && time - Combat.contactEvidenceEpoch(reference);
    const usable = slot || reference && !reference.ended && reference.alive !== false && age >= 0 &&
      evidenceAge >= 0 && evidenceAge <= (flight.maxAgeSeconds ?? 120) &&
      (reference.deliveredAt ?? reference.provenance?.arrivedAt ?? reference.epoch) <= time;
    const force = friendlyStationForce(ship, ship.inventory, usable ? reference : null, flight, bodies, time, age,
      bodyPose, scratch.target, scratch.out, scratch.pose, slot);
    if (flight.emergencyPower === true && (force.x || force.y)) force.emergencyPower = true;
    else delete force.emergencyPower;
    return force;
  }
  flight = activeFlight(ship, flight, bodies, time, contacts, fix, false);
  if (flight.mode === "strike" && Fleet.contactsOf(ship) && !interceptContext.receiverLocalContacts)
    contacts = (interceptContext.receiverCombatContacts || ctx.receiverCombatContacts)(ship, [], time);
  const force = flightForce(ship, flight, bodies, time, contacts, fix, interceptContext, Space.nodes(bodies));
  // The flag tells the tactical runner to clamp at the emergency limit.
  return flight.emergencyPower === true && (force.x || force.y) ? { x: force.x, y: force.y, emergencyPower: true } : force;
}
// Seeded lateral jinks: each interval starts a 2-4 s burn perpendicular to the
// current velocity on a hashed side. The key mixes the seed-scrambled module
// serial, so a tracker cannot derive the schedule from public evidence.
function evasionJink(ship, flight, time) {
  const E = RULES.evasion, origin = flight.startedAt ?? 0, elapsed = Math.max(0, time - origin);
  const bucket = Math.floor(elapsed / E.interval + 1e-9), start = origin + bucket * E.interval;
  let key = 0xffffffff;
  for (const m of ship.inventory) if (Number.isInteger(m.serial) && m.serial < key) key = m.serial;
  const u = Physical.noiseWord(key, [0xe7a5, Math.round(origin * 20) >>> 0, bucket]);
  const steps = Math.round((E.maxBurn - E.minBurn) / E.burnStep);
  const burn = E.minBurn + E.burnStep * ((u >>> 8) % (steps + 1));
  return { side: u & 1 ? 1 : -1, angle: (u >>> 16) / 65536 * TAU, start, end: start + burn, next: start + E.interval };
}
function gatewayGuidancePeriod(distance, speed) {
  return distance <= Math.max(Space.APERTURE * 4, speed * 30) ? 1 : 30;
}
function flightForce(ship, flight, bodies, time, contacts, fix, interceptContext, gateways) {
  const poseAt = interceptContext.flightPoseAt ?? bodyPose;
  if (flight.mode === "formation") return Formation.force(ship, flight, time, {
    bodyPose: (id, at) => poseAt(bodies, id, at), gravity: (s, at) => ctx.gravity(bodies, s, at, poseAt),
    mass, acceleration, guidanceCadence: interceptContext.guidanceCadence, friendlyOf: Fleet.friendlyOf,
  });
  if (flight.mode === "rendezvous" && flight.shipId) return { x: 0, y: 0 };
  const layer = Space.layer(ship);
  if (flight.mode === "breach-intercept")
    return ship.flightProgress?.breachSpool ? breachNoThrust : breachIntercept(ship, flight, bodies, time, contacts, breachForce);
  if (["translate", "crash-translate"].includes(flight.mode)) {
    if (layer === flight.toLayer || flight.mode === "crash-translate") return { x: 0, y: 0 };
    const node = gateways.find(g => g.id === flight.nodeId), target = node && Space.endpoint(node, layer);
    if (!target) return { x: 0, y: 0 };
    const dx = target.x - ship.x, dy = target.y - ship.y, distance = Math.hypot(dx, dy);
    const speed = Math.hypot(ship.vx, ship.vy), eta = distance / Math.max(1, speed);
    const miss = Math.hypot(dx - ship.vx * eta, dy - ship.vy * eta);
    const a = acceleration(ship, flight.emergencyPower === true);
    if (!a || !distance || miss <= Space.APERTURE * 0.8 && speed >= Math.min(RULES.maxSpeed, Math.sqrt(a * distance)))
      return { x: 0, y: 0 };
    const ux = dx / distance, uy = dy / distance;
    const vr = ship.vx * ux + ship.vy * uy, vtx = ship.vx - vr * ux, vty = ship.vy - vr * uy;
    const vt = Math.hypot(vtx, vty), closing = Math.max(0, vr);
    const period = gatewayGuidancePeriod(distance, speed);
    const tgo = 2 * distance / (Math.sqrt(closing ** 2 + 2 * a * distance) + closing);
    const response = Math.max(period, tgo / 2);
    let lateral = Math.min(a, vt / response), radial;
    if (vr * vt > a * distance) {
      // The hull can pass the gate before it sheds its sideways motion. Share thrust
      // between delaying that pass and turning, rather than braking aligned arrivals.
      radial = -Math.min(a, vr ** 2 / (2 * distance));
      const scale = a / Math.max(a, Math.hypot(radial, lateral));
      radial *= scale; lateral *= scale;
    } else {
      if (vr <= 0) lateral = Math.min(lateral, a * Math.SQRT1_2);
      const remainingVt = vt - lateral * period;
      const radialCap = Math.sqrt(Math.max(0, RULES.maxSpeed ** 2 - remainingVt ** 2));
      radial = Math.min(Math.sqrt(Math.max(0, a ** 2 - lateral ** 2)), Math.max(0, (radialCap - vr) / period));
    }
    const m = mass(ship), cancel = vt ? lateral / vt : 0;
    return { x: m * (ux * radial - vtx * cancel), y: m * (uy * radial - vty * cancel) };
  }
  const projection = planningReceiverProjections.get(ship);
  let layers = projection?.layers.get(contacts);
  if (projection && !layers) projection.layers.set(contacts, layers = new Map());
  if (layers && !layers.has(layer)) layers.set(layer, ContactTargeting.preserveBubbleScope(contacts, contacts.filter(c => Space.sameLayer(ship, c))));
  contacts = layers ? layers.get(layer) : ContactTargeting.preserveBubbleScope(contacts, contacts.filter(c => Space.sameLayer(ship, c)));
  if (layer !== 0) { bodies = []; fix = null; }
  const a = acceleration(ship, flight.emergencyPower === true), force = a * mass(ship);
  if (ship.alive && (flight.mode === "strike" || flight.mode === "intercept" && flight.profile && flight.profile !== "rendezvous"))
    return Intercept.guide(ship, flight, bodies, time, contacts, interceptContext);
  if (!ship.alive || !a || flight.mode === "coast") return { x: 0, y: 0 };
  if (flight.mode === "evasive") {
    if (flight.duration !== undefined && time - flight.startedAt >= flight.duration - 1e-9) return { x: 0, y: 0 };
    const jink = evasionJink(ship, flight, time);
    if (time >= jink.end - 1e-9) return { x: 0, y: 0 };
    const speed = Math.hypot(ship.vx, ship.vy), heading = speed > 1e-6 ? Math.atan2(ship.vy, ship.vx) : jink.angle;
    const angle = heading + jink.side * Math.PI / 2;
    return { x: force * Math.cos(angle), y: force * Math.sin(angle) };
  }
  if (flight.mode === "burn") {
    const amount = time - flight.startedAt < flight.duration ? force * flight.power : 0;
    return { x: amount * Math.cos(flight.heading), y: amount * Math.sin(flight.heading) };
  }
  if (flight.mode === "escape") {
    const ex = Math.cos(flight.heading), ey = Math.sin(flight.heading);
    for (const body of bodies) {
      const p = poseAt(bodies, body.id, time), dx = ship.x - p.x, dy = ship.y - p.y, r = Math.hypot(dx, dy);
      const ux = dx / Math.max(1, r), uy = dy / Math.max(1, r), radial = (ship.vx - p.vx) * ux + (ship.vy - p.vy) * uy;
      // Start clearing before the braking envelope, not only inside a fixed surface buffer.
      const stoppingDistance = radial < 0 ? radial ** 2 / (2 * a) : 0;
      if (r - body.radius >= 10000 + stoppingDistance || radial >= 0 && ex * ux + ey * uy >= 0.2) continue;
      const urgent = stoppingDistance > (r - body.radius) / 4;
      const direction = Math.sign(-ex * uy + ey * ux) || 1, tangent = urgent ? 0 : direction * 20;
      const ax = (p.vx + 20 * ux - tangent * uy - ship.vx) / 5;
      const ay = (p.vy + 20 * uy + tangent * ux - ship.vy) / 5;
      const length = Math.hypot(ax, ay);
      return { x: ax / Math.max(a, length) * force, y: ay / Math.max(a, length) * force };
    }
    return { x: force * ex, y: force * ey };
  }
  let target, celestial;
  if (["orbit", "rendezvous"].includes(flight.mode) || flight.mode === "capture" && flight.bodyId) {
    celestial = bodyById(bodies, flight.bodyId); target = poseAt(bodies, flight.bodyId, time);
  } else if (flight.mode === "capture") {
    if (flight.cargoId) target = flightTarget(flight, bodies, time, contacts, fix, ship);
    else if (fix?.kind === "body") { celestial = bodyById(bodies, fix.bodyId); target = poseAt(bodies, fix.bodyId, time); }
    else if (fix?.kind === "mobile") target = { ...fix, x: fix.x + fix.vx * (time - fix.epoch), y: fix.y + fix.vy * (time - fix.epoch) };
  } else if (flight.mode === "intercept") {
    target = flightTarget(flight, bodies, time, contacts, fix, ship);
  } else if (flight.mode === "station") {
    target = stationTarget(ship, flight, bodies, time, contacts);
  } else if (flight.mode === "waypoint") {
    const age = time - (flight.startedAt ?? time);
    target = { ...flight.point, x: flight.point.x + flight.point.vx * age, y: flight.point.y + flight.point.vy * age };
  }
  if (!target) return { x: 0, y: 0 };
  if (celestial && Math.hypot(target.x - ship.x, target.y - ship.y) < celestial.radius + 250000)
    for (const body of bodies) if (body.kind === "star" && body !== celestial) {
      const detour = centralGoalDetour(ship, target, body, poseAt(bodies, body.id, time), a, flight.direction ?? 1);
      if (detour) { target = detour; break; }
    }
  let dx = target.x - ship.x, dy = target.y - ship.y, distance = Math.hypot(dx, dy);
  let ax, ay;
  if (celestial && !target.centralDetour && distance < celestial.radius + 250000) {
    const ux = -dx / Math.max(1, distance), uy = -dy / Math.max(1, distance), altitude = distance - celestial.radius;
    const desiredAltitude = flight.altitude ?? RULES.orbitAltitude;
    const error = altitude - desiredAltitude, tracking = 30;
    // Smooth the braking profile near zero error; its far-field limit retains the original stopping margin.
    const radial = -Math.max(-150, Math.min(150, error / Math.sqrt((4 * tracking) ** 2 + 2 * Math.abs(error) / a)));
    let tangent = Math.sqrt(celestial.mu / (celestial.radius + desiredAltitude)) * (flight.direction ?? 1);
    const station = flight.hold === "station";
    const steerPhase = flight.arrivalAngle !== undefined && ship.flightProgress?.status !== "complete";
    if (station) {
      let remaining = ctx.wrap(flight.arrivalAngle - Math.atan2(uy, ux));
      if (flight.direction !== undefined) {
        remaining = ((flight.direction * remaining % TAU) + TAU) % TAU;
        if (remaining > TAU - .5) remaining -= TAU;
        remaining *= flight.direction;
      }
      const arc = remaining * distance;
      const desired = arc / Math.sqrt((2 * tracking) ** 2 + 2 * Math.abs(arc) / (a * .15));
      const limit = Math.min(150, Math.sqrt(a * distance * .2));
      tangent = Math.max(-limit, Math.min(limit, desired));
    } else if (steerPhase) {
      const direction = flight.direction ?? 1;
      let remaining = ((direction * (flight.arrivalAngle - Math.atan2(uy, ux)) % TAU) + TAU) % TAU;
      // Keep braking through the terminal phase instead of wrapping to another lap.
      if (remaining > TAU - .5) remaining -= TAU;
      const braking = a * .15, circular = Math.abs(tangent);
      const arc = remaining * distance - circular * tracking;
      // Compensate the velocity servo's lag along a constant-deceleration envelope.
      const desired = Math.sqrt(Math.max(0, circular ** 2 + 2 * braking * arc)) - braking * tracking;
      const limit = Math.max(Math.abs(tangent), Math.sqrt(a * distance * .2));
      tangent = direction * Math.max(Math.max(0, circular - .2), Math.min(limit, desired));
    }
    // Phase relocation follows the shell, never a chord through the body.
    const measuredTangent = -(ship.vx - target.vx) * uy + (ship.vy - target.vy) * ux;
    const center = celestialAcceleration(bodies, celestial, time, poseAt);
    const centripetal = (station || steerPhase ? measuredTangent ** 2 : tangent ** 2) / Math.max(1, distance);
    ax = center.x - centripetal * ux + (target.vx + radial * ux - tangent * uy - ship.vx) / tracking;
    ay = center.y - centripetal * uy + (target.vy + radial * uy + tangent * ux - ship.vy) / tracking;
  } else {
    const dv = Math.hypot(ship.vx - target.vx, ship.vy - target.vy);
    const tgo = Math.max(10, 2 * Math.sqrt(Math.max(1, distance) / a), 2 * dv / a);
    if (!target.centralDetour) {
      if (celestial) target = bodyPose(bodies, celestial.id, time + tgo);
      else target = { ...target, x: target.x + (target.motionVx ?? target.vx) * tgo, y: target.y + (target.motionVy ?? target.vy) * tgo };
    }
    for (const body of target.centralDetour ? [] : bodies) {
      if (body === celestial) continue;
      const p = poseAt(bodies, body.id, time), clearance = body.radius + 1000;
      if (body.kind === "star") {
        const detour = centralGoalDetour(ship, target, body, p, a, flight.direction ?? 1);
        if (!detour) continue;
        target = detour;
        break;
      }
      if (Combat.sweptCircle(ship, target, p, p, clearance) !== null && Math.hypot(ship.x - p.x, ship.y - p.y) > clearance * 1.1) {
        const ux = (ship.x - p.x) / Math.hypot(ship.x - p.x, ship.y - p.y), uy = (ship.y - p.y) / Math.hypot(ship.x - p.x, ship.y - p.y);
        const sign = (target.x - ship.x) * (p.y - ship.y) - (target.y - ship.y) * (p.x - ship.x) >= 0 ? 1 : -1;
        target = { x: p.x + (ux - sign * uy) * clearance * 1.6, y: p.y + (uy + sign * ux) * clearance * 1.6, vx: p.vx, vy: p.vy };
        break;
      }
    }
    dx = target.x - ship.x; dy = target.y - ship.y;
    if (target.centralDetour) {
      // A moving arc lookahead needs a local steering response, not the far body's arrival clock.
      const d = Math.hypot(dx, dy), speed = Math.min(RULES.maxSpeed,
        Math.max(Math.hypot(ship.vx - target.vx, ship.vy - target.vy), Math.sqrt(a * d)));
      ax = (target.vx + dx / Math.max(1, d) * speed - ship.vx) / 30;
      ay = (target.vy + dy / Math.max(1, d) * speed - ship.vy) / 30;
    } else {
      ax = 6 * (dx - ship.vx * tgo) / tgo ** 2 - 2 * (target.vx - ship.vx) / tgo;
      ay = 6 * (dy - ship.vy * tgo) / tgo ** 2 - 2 * (target.vy - ship.vy) / tgo;
    }
  }
  const g = ctx.gravity(bodies, ship, time, poseAt);
  ax -= g.x; ay -= g.y;
  const n = Math.hypot(ax, ay), scale = n > a ? a / n : 1;
  return { x: ax * scale * mass(ship), y: ay * scale * mass(ship) };
}
function gatewayForce(ship, bodies, time, contacts = [], fix = null, interceptContext = ctx.systemApi) {
  const flight = activeFlight(ship, ship.flight, bodies, time, contacts, fix, false);
  if (flight.mode !== "translate") {
    delete ship.gatewayGuidance;
    return navigation(ship, ship.flight, bodies, time, contacts, fix, interceptContext);
  }
  const signature = `${Space.layer(ship)}\0${flight.nodeId}\0${flight.toLayer}\0${flight.startedAt}\0${ship.flightProgress?.index}\0${moduleCount(ship, "drive")}\0${mass(ship)}\0${ship.alive}`;
  const previous = ship.gatewayGuidance;
  if (previous?.signature === signature && time >= previous.at - 1e-8 && time < previous.until - 1e-8)
    return previous.force;
  const node = Space.nodes(bodies).find(g => g.id === flight.nodeId);
  const target = node && Space.endpoint(node, Space.layer(ship));
  const distance = target ? Math.hypot(target.x - ship.x, target.y - ship.y) : 0;
  const period = gatewayGuidancePeriod(distance, Math.hypot(ship.vx, ship.vy));
  const until = (Math.floor(time / period + 1e-8) + 1) * period;
  // Guidance samples are physical clock events, not player-pause events. Retain
  // the held force through partial steps; hardware/leg changes invalidate it.
  ship.gatewayGuidance = { signature, at: time, until, force: navigation(ship, ship.flight, bodies, time, contacts, fix, interceptContext) };
  return ship.gatewayGuidance.force;
}
function commandError(issues) {
  return ctx.validationError("INVALID_COMMAND", issues);
}
function hasReturningChildren(gate, shipId) {
  for (const member of gate.goalSet)
    if (!member.merged && member.parentId === shipId) return true;
  return false;
}
function stagePatternDepartures(w, side, command, captain) {
  const stated = command && Object.hasOwn(command, "patternRecalls"), requests = command?.patternRecalls;
  if (!stated && (!w.patterns?.instances.length || !Array.isArray(command?.groups) || !command.groups.some(g => g?.flight) || captain))
    return null;
  const reject = (code, message, recovery, shipId) => {
    throw commandError([{ code, path: "patternRecalls", shipId, message, recovery }]);
  };
  if (stated) {
    try { Commands.validate(requests, Commands.command.properties.patternRecalls, "patternRecalls"); }
    catch (error) { reject("PATTERN_RECALL_SCHEMA", error.message, "Use a bounded list of own instance IDs and recall or release."); }
    if (captain) reject("PATTERN_RECALL_AUTHORITY", "Recall belongs to the commander.", "Request a commander order.");
  }
  if (command.reconfigure !== undefined && !Array.isArray(command.reconfigure))
    reject("RECONFIGURATION_SCHEMA", "Reconfiguration must be an ordered array.", "Use separate, dock or cancel-dock operations.");
  if (command.groups !== undefined && !Array.isArray(command.groups))
    reject("PATTERN_RECALL_SCHEMA", "Orders must be an array of groups.", "Name own hulls in each order group.");
  const instances = w.patterns?.instances || [], explicit = new Map(), stages = [];
  for (const request of requests || []) {
    if (explicit.has(request.instanceId) || !instances.some(i => i.id === request.instanceId && i.side === side))
      reject("PATTERN_RECALL_INSTANCE", "Recall requires a distinct active own pattern instance.", "Refresh your own pattern list.");
    if (request.action === "release" && Array.isArray(command.patternDirectives) &&
        command.patternDirectives.some(d => d?.instanceId === request.instanceId && d.template === "recall"))
      reject("PATTERN_RECALL_CONFLICT", "The same instance is ordered to recall and depart independently.",
        "Remove the addressed recall or the release order.");
    explicit.set(request.instanceId, request.action);
  }
  const operations = [...(command.reconfigure || [])], deferred = new Set(), covered = new Set();
  for (const instance of instances) {
    if (instance.side !== side) continue;
    const lead = w.ships.find(s => s.id === instance.leadId && s.alive);
    const groups = command.groups?.filter(g => g?.flight && Array.isArray(g.shipIds) && g.shipIds.includes(instance.leadId));
    const group = groups?.[0];
    const route = group?.flight && lead && !ctx.sameSubmittedFlight(lead.flight, group.flight) ? group.flight : null;
    const action = explicit.get(instance.id) ?? (route && instance.recall?.beforeLeadFlight === "recall" ? "recall" : null);
    if (!action) continue;
    if (!lead) reject("PATTERN_RECALL_LEAD_LOST", "The lead is no longer operational.", "Retask surviving children independently.");
    if (groups?.length > 1)
      reject("PATTERN_RECALL_CONFLICT", "The lead has multiple flight assignments.", "Submit one continuation route for this lead.", lead.id);
    const children = instance.slots.map(slot => w.ships.find(s => s.id === slot.shipId));
    const awaitsChildren = action === "recall" ? new Set(instance.slots.map(slot => slot.parentId ?? lead.id)) : null;
    let flight;
    if (route && action === "recall") {
      if (route.mode === "formation") reject("PATTERN_RECALL_FLIGHT", "A grouped formation cannot start behind one lead's recall.",
        "Queue an individual route, or merge first and seal a new formation.", lead.id);
      const combined = { ...lead, inventory: [...lead.inventory, ...children.flatMap(s => s?.alive ? s.inventory : [])] };
      ctx.validateFlight(w, side, combined, route, "patternRecall.departure");
      flight = ctx.normalizeFlight(route, Space.layer(lead));
      deferred.add(lead.id);
    }
    if (action === "recall" && lead.patternDeparture?.status === "recalling" && !route)
      reject("PATTERN_RECALL_ACTIVE", "This recall is already running.", "Continue it, cancel a dock, or explicitly release the children.", lead.id);
    for (const [i, child] of children.entries()) {
      if (!child?.alive) {
        if (action === "release") continue;
        reject("PATTERN_RECALL_MEMBER_LOST", `Slot ${instance.slots[i].member} no longer has a surviving hull.`,
          "Explicitly release the children to depart without this slot.", lead.id);
      }
      const parentId = instance.slots[i].parentId ?? lead.id;
      if (action === "recall") {
        if (command.groups?.some(g => g?.flight && Array.isArray(g.shipIds) && g.shipIds.includes(child.id) && !ctx.sameSubmittedFlight(child.flight, g.flight)) ||
            operations.some(op => op.shipId === child.id))
          reject("PATTERN_RECALL_CONFLICT", `Slot ${instance.slots[i].member} has a conflicting flight or topology order.`,
            "Remove the competing order or release the slot and order it independently.", child.id);
        if (awaitsChildren.has(child.id)) {
          if (child.docking && child.docking.kind !== "rendezvous")
            reject("PATTERN_RECALL_CONFLICT", `Slot ${instance.slots[i].member} must receive its own children before returning.`,
              "Cancel this slot's existing dock before recalling the tree.", child.id);
        } else if (!child.docking || child.docking.targetId !== parentId || child.docking.kind === "rendezvous")
          operations.push({ kind: "dock", shipId: child.id, targetId: parentId });
      } else if (child.docking?.targetId === parentId && child.docking.patternRecall === instance.id &&
          !operations.some(op => op.shipId === child.id))
        operations.push({ kind: "cancel-dock", shipId: child.id });
      covered.add(child.id);
    }
    covered.add(lead.id);
    stages.push({ instanceId: instance.id, action, flight });
  }
  if (!stages.length) return null;
  const { patternRecalls, ...orders } = command;
  orders.groups = (command.groups || []).flatMap(group => {
    if (!group?.flight || !Array.isArray(group.shipIds) || !group.shipIds.some(id => deferred.has(id))) return [group];
    const { flight, shipIds, ...rest } = group;
    const others = shipIds.filter(id => !deferred.has(id));
    return [...(others.length ? [{ ...group, shipIds: others }] : []),
      ...(Object.keys(rest).length ? [{ ...rest, shipIds: shipIds.filter(id => deferred.has(id)) }] : [])];
  });
  const addressed = new Set([...(orders.continue || []), ...(orders.hold || []), ...orders.groups.flatMap(g => g?.shipIds ?? [])]);
  orders.continue = [...(orders.continue || []), ...[...covered].filter(id => !addressed.has(id))];
  if (operations.length) orders.reconfigure = operations;
  return { orders, stages };
}
function installPatternDepartures(w, stages) {
  w.patterns.format = PatternInstances.FORMAT;
  for (const { instanceId, action, flight } of stages) {
    const instance = w.patterns.instances.find(i => i.id === instanceId);
    const lead = w.ships.find(s => s.id === instance.leadId), existing = lead.patternDeparture;
    if (action === "release") {
      for (const slot of instance.slots) {
        const child = w.ships.find(s => s.id === slot.shipId), station = child?.patternSlot?.station;
        if (station) { station.failure = "released"; station.status = "independent"; }
      }
      instance.recall = { ...instance.recall, beforeLeadFlight: "independent" };
      instance.releasedAt = w.time;
      if (!existing || existing.revision !== (lead.flightRevision ?? 0)) { delete lead.patternDeparture; continue; }
      existing.status = "recalling";
      existing.independent = true;
      continue;
    }
    const queued = existing && existing.instanceId === instanceId && existing.status !== "released";
    const gate = !flight && activePatternGate(existing) ? existing :
      PatternFlight.arm(lead, instance, w.time, flight, flight ? 0 : (existing?.index ?? (lead.flightProgress?.index ?? 0)));
    if (!flight && (!queued || existing.noRoute)) gate.noRoute = true;
    gate.status = "recalling";
    gate.deadline ??= w.time + (instance.recall?.timeoutSeconds ?? 1200);
    for (const member of gate.goalSet) {
      if (member.merged) continue;
      const child = w.ships.find(s => s.id === member.shipId);
      if (hasReturningChildren(gate, member.shipId))
        member.waitingForChildren = child.flightRevision ?? 0;
      else if (child?.docking?.targetId === member.parentId) child.docking.patternRecall = instance.id;
    }
  }
}
function acceptPatternRecall(w, { instance, slot, ship, intent, at }) {
  const lead = w.ships.find(s => s.id === instance.leadId), gate = lead?.patternDeparture;
  const parentId = slot.parentId ?? instance.leadId;
  const parent = parentId === lead?.id ? lead : w.ships.find(s => s.id === parentId);
  if (!lead?.alive || !parent?.alive || !ship.alive || !Space.sameLayer(ship, parent) ||
      ship.patternSlot?.instanceId !== instance.id || slot.shipId !== ship.id) return false;
  const existing = ship.docking?.targetId === parentId && ship.docking.status !== "failed" &&
    ship.docking.kind !== "rendezvous";
  if (gate?.instanceId === instance.id && gate.status === "recalling" && !gate.independent)
    return at <= gate.deadline && existing && ship.docking.patternRecall === instance.id;
  if (intent?.commanderStaged !== true || intent.issuedAt <= (instance.releasedAt ?? -Infinity)) return false;
  const awaiting = gate?.instanceId === instance.id && gate.status === "awaiting-recall";
  const member = awaiting && gate.goalSet.find(m => m.shipId === ship.id && m.parentId === parentId && !m.merged);
  if (awaiting && (!member || at > (gate.deadline ?? Infinity))) return false;
  if (member && hasReturningChildren(gate, ship.id)) {
    if (ship.docking && ship.docking.kind !== "rendezvous") return false;
    member.waitingForChildren ??= ship.flightRevision ?? 0;
  } else {
    if (!member && instance.slots.some(row => row.parentId === ship.id)) return false;
    if (!existing) {
      if (ship.docking && ship.docking.kind !== "rendezvous") return false;
      try { reconfigure(w, ship.side, [{ kind: "dock", shipId: ship.id, targetId: parentId }], { at, inFlight: true }); }
      catch (error) {
        if (!error.issues) throw error;
        return false;
      }
    }
    ship.docking.patternRecall = instance.id;
  }
  if (member) {
    member.linkRecall = true;
    gate.deadline ??= at + (instance.recall?.timeoutSeconds ?? 1200);
    if (gate.goalSet.every(m => m.merged || m.linkRecall)) gate.status = "recalling";
  }
  return true;
}
function updatePatternStations(w, reviewingSide) {
  for (const instance of w.patterns?.instances || []) {
    const lead = w.ships.find(s => s.id === instance.leadId);
    for (const row of instance.slots) {
      const child = w.ships.find(s => s.id === row.shipId);
      if (!child?.alive || child.docking) continue;
      const station = PatternFlight.installedStation(child, child.flight);
      if (!station) continue;
      const parent = station.leadId === lead?.id ? lead : w.ships.find(s => s.id === station.leadId);
      patternReferences.set(child, parent);
      const before = station.failure, status = station.status;
      if (before === "released") continue;
      if (reviewingSide === child.side || station.sampledAt !== w.time || station.leadSegment === null)
        PatternFlight.sample(station, child, parent, w.bodies, w.time, bodyPose, patternSampleTarget, patternSamplePose,
          reviewingSide === child.side);
      if (!moduleCount(child, "drive") && !station.failure) {
        station.failure = "hardware-lost";
        station.status = "failed";
      }
      if (before === station.failure && status === station.status && child.flightProgress) continue;
      const progress = child.flightProgress ||= { index: 0, startedAt: child.flight.startedAt, transitions: [] };
      progress.status = station.status;
      if (!station.failure) { delete progress.failure; delete progress.reported; continue; }
      progress.status = "failed";
      progress.failure = { code: station.failure === "timed-out" ? "PATTERN_STATION_TIMEOUT" :
        station.failure === "hardware-lost" ? "PROPULSION_LOST" : "PATTERN_FRAME_UNAVAILABLE",
        time: station.failure === "timed-out" ? station.deadline : w.time,
        legIndex: 0, positionError: station.positionError, velocityError: station.velocityError,
        message: `The pattern station stopped: ${station.failure}. The hull is coasting.`,
        recovery: "Review lead navigation and hull propulsion; continue once the same-layer frame is available, recall, or issue new flight orders." };
      delete progress.reported;
    }
  }
}
function departureDeadline(w, dt) {
  if (!w.patterns) return dt;
  for (const ship of w.ships) {
    const gate = ship.patternDeparture;
    const station = ship.patternSlot?.station && PatternFlight.installedStation(ship, ship.flight);
    const deadline = Math.min(activePatternGate(gate) ? gate.deadline ?? Infinity : Infinity,
      station && !station.failure && station.arrivedAt === undefined && !ship.docking ? station.deadline : Infinity);
    if (deadline > w.time + 1e-8) dt = Math.min(dt, deadline - w.time);
    if (station?.frame.kind === "leadVelocity" && !station.failure && !ship.docking) {
      const sampleAt = station.rateAt + .5;
      if (sampleAt > w.time + 1e-8) dt = Math.min(dt, sampleAt - w.time);
    }
  }
  return dt;
}
const activePatternGate = gate => gate?.status === "recalling" || gate?.status === "awaiting-recall";
function settlePatternDepartures(w) {
  if (!w.patterns) return;
  for (const lead of w.ships) {
    const gate = lead.patternDeparture;
    if (!activePatternGate(gate)) continue;
    let remaining = 0, failure;
    if (!lead.alive) failure = "PATTERN_RECALL_LEAD_LOST";
    else if (gate.revision !== (lead.flightRevision ?? 0)) failure = "PATTERN_RECALL_ORDER_CHANGED";
    for (const member of gate.independent ? [] : gate.goalSet) {
      if (member.merged) continue;
      remaining++;
      const child = w.ships.find(s => s.id === member.shipId);
      const parent = member.parentId === lead.id ? lead : w.ships.find(s => s.id === member.parentId);
      if (!child?.alive || !child.inventory.length || !parent?.alive)
        failure ||= "PATTERN_RECALL_MEMBER_LOST";
      else if (gate.status === "recalling" || member.linkRecall) {
        if (!Space.sameLayer(child, parent)) failure ||= "PATTERN_RECALL_INTERRUPTED";
        else if (member.waitingForChildren !== undefined) {
          if ((child.flightRevision ?? 0) !== member.waitingForChildren || child.docking && child.docking.kind !== "rendezvous")
            failure ||= "PATTERN_RECALL_INTERRUPTED";
        } else if (child.docking?.targetId !== parent.id || child.docking.status === "failed")
          failure ||= "PATTERN_RECALL_INTERRUPTED";
      }
    }
    if (!failure && !remaining) {
      try {
        const route = gate.route || lead.flight;
        const previous = !gate.route && route.mode === "sequence" ? lead.flightProgress : null;
        const prior = previous && previous.index < gate.index ? route.legs[previous.index] : null;
        const priorRunning = prior && (timedFlight(prior) ? w.time < previous.startedAt + prior.duration - 1e-8 :
          !sequenceGoal(lead, { ...prior, startedAt: previous.startedAt }, route.legs[gate.index], w.bodies,
            w.time, w.intel[lead.side].contacts, ctx.captureIntel(w, lead).fix).reached);
        const index = priorRunning ? previous.index : gate.index;
        const next = gate.noRoute ? null : route.mode === "sequence" ? route.legs[index] : route;
        if (next) {
          if (Space.layer(lead) === 0) {
            const obstruction = ctx.firstSurfaceHit(w.bodies, lead, lead, w.time, 0, lead.radius);
            if (obstruction) throw commandError([{ code: "PATTERN_DEPARTURE_SURFACE", bodyId: obstruction.body.id,
              shipId: lead.id, message: "The recombined hull does not clear a public surface." }]);
          }
          lead.carryingRelic = !!ctx.carriedRelic(w, lead);
          const progress = route.mode === "sequence" ? { index, startedAt: priorRunning ? previous.startedAt : w.time, status: "running",
            transitions: gate.route ? [] : lead.flightProgress?.transitions ?? [] } : undefined;
          ctx.validateMissionContinuation(w, lead, { flight: route, progress }, "patternRecall.departure");
          gate.status = "released";
          if (priorRunning && previous.status !== "failed") lead.flightProgress = previous;
          else {
            ctx.setEffectiveFlight(w, lead, { flight: { ...route, startedAt: w.time }, progress });
            delete lead.flightLayers;
            MissionLedger.reindex(w, lead);
            ctx.armCaptureApproach(w, lead, next, w.time, true);
          }
        } else gate.status = "released";
        gate.releasedAt = w.time;
        delete gate.route;
        ctx.record(w, gate.independent ? "pattern-independent-departure" : "pattern-departure-released", { side: lead.side, shipId: lead.id, instanceId: gate.instanceId,
          generation: gate.generation, legIndex: gate.index });
        continue;
      } catch (error) {
        if (!error.issues) throw error;
        gate.issue = error.issues[0]?.code;
        failure = "PATTERN_DEPARTURE_INELIGIBLE";
      }
    }
    if (!failure && gate.deadline !== undefined && w.time >= gate.deadline - 1e-8) failure = "PATTERN_RECALL_TIMEOUT";
    if (!failure && !gate.independent) {
      for (const member of gate.goalSet) {
        if (member.waitingForChildren === undefined || hasReturningChildren(gate, member.shipId)) continue;
        const ship = w.ships.find(s => s.id === member.shipId);
        try {
          reconfigure(w, lead.side, [{ kind: "dock", shipId: ship.id, targetId: member.parentId }], { inFlight: true });
          ship.docking.patternRecall = gate.instanceId;
          delete member.waitingForChildren;
        } catch (error) {
          if (!error.issues) throw error;
          gate.issue = error.issues[0]?.code;
          failure = "PATTERN_RECALL_INTERRUPTED";
          break;
        }
      }
    }
    if (!failure) continue;
    gate.status = "failed";
    const diagnostic = gate.failure = { code: failure, shipId: lead.id, legIndex: gate.index,
      time: failure === "PATTERN_RECALL_TIMEOUT" ? gate.deadline : w.time,
      remaining: PatternFlight.remaining(gate), ...(gate.issue ? { eligibility: gate.issue } : {}),
      message: "Pattern recall did not authorize departure. Later legs will not run.",
      recovery: "Inspect remaining slots and hardware; cancel docks, stage a new recall, or explicitly release children and replot." };
    ctx.record(w, "flight-plan-failed", { side: lead.side, ...diagnostic });
    const progress = lead.flightProgress ||= { index: gate.index, startedAt: w.time, transitions: [] };
    progress.status = "failed"; progress.failure = diagnostic; progress.reported = true;
  }
}
function completeDock(w, source, receiver, { at = w.time, moduleIds, rescue } = {}) {
  const options = { at, onCueClear: row => ctx.topologyCueNotice(w, row, at), hooks: ctx.topologyHooks };
  const result = moduleIds ? Topology.transfer(w, source, receiver, moduleIds, options) :
    Topology.merge(w, source, receiver, options);
  if (moduleIds) delete source.docking;
  else {
    PatternFlight.merged(w, source, receiver);
    PatternInstances.removeSlot(w, source);
  }
  if (rescue) delete receiver.docking;
  for (const member of [source, receiver]) {
    const diagnostic = ctx.Captains?.topologyAuthority(member, at, ctx.rulesFor(w), { world: w });
    if (diagnostic) ctx.record(w, "captain-authority-adjusted", { side: receiver.side, time: at, ...diagnostic });
  }
  ctx.record(w, moduleIds ? "modules-transferred" : "groups-merged", {
    side: receiver.side, time: at, shipId: source.id, targetId: receiver.id, ...result,
    ...(moduleIds ? { moduleIds } : {}), ...(rescue ? { rescuerId: receiver.id } : {}),
  });
  if (rescue) ctx.MutualAid?.complete(w, ctx.systemApi, receiver, rescue);
}
function reconfigure(w, side, operations, { at = w.time, spawnPositions, inFlight = false } = {}) {
  if (operations === undefined) return;
  if (!Array.isArray(operations)) throw commandError([{ code: "RECONFIGURATION_SCHEMA", path: "reconfigure",
    message: "reconfigure must be an ordered array.", recovery: "Use separate, dock or cancel-dock operations." }]);
  const selected = new Set(), physical = new Set();
  const shipFor = id => w.ships.find(ship => ship.id === id);
  for (const [i, op] of operations.entries()) {
    const path = `reconfigure[${i}]`;
    const reject = (code, field, message, recovery) => { throw commandError([{ code, path: `${path}${field ? "." + field : ""}`,
      shipId: op?.shipId, targetId: op?.targetId, moduleIds: op?.moduleIds, message, recovery }]); };
    if (!ctx.isObject(op) || !["separate", "dock", "cancel-dock"].includes(op.kind))
      reject("RECONFIGURATION_SCHEMA", "", "Use separate, dock or cancel-dock.", "Correct the operation kind.");
    const fields = op.kind === "separate" ? ["kind", "shipId", "moduleIds", "childId", "name"] :
      op.kind === "dock" ? ["kind", "shipId", "targetId", "moduleIds"] : ["kind", "shipId"];
    if (Object.keys(op).some(k => !fields.includes(k))) reject("RECONFIGURATION_SCHEMA", "", "Unknown operation field.", `Allowed: ${fields.join(", ")}.`);
    const ship = shipFor(op.shipId);
    if (!ship || ship.side !== side || !ship.inventory.length)
      reject("INVALID_OWN_SHIP", "shipId", "The source must be a physical own grouping.", "Use a surviving own inventory grouping, not a contact or merged shell.");
    if (op.kind === "separate") {
      if (!Array.isArray(op.moduleIds) || !op.moduleIds.length)
        reject("EMPTY_PARTITION", "moduleIds", "Select a nonempty proper subset.", "Select physical installed module IDs.");
      if (new Set(op.moduleIds).size !== op.moduleIds.length || op.moduleIds.some(id => selected.has(id)))
        reject("DUPLICATE_MODULE", "moduleIds", "A module cannot be selected twice across partitions.", "Remove duplicate module IDs.");
      if (op.moduleIds.some(id => typeof id !== "string" || !ship.inventory.some(m => m.id === id)))
        reject("MODULE_NOT_OWNED", "moduleIds", "Every module must belong to this source grouping.", "Use exact IDs from this ship's inventory.");
      if (op.moduleIds.length === ship.inventory.length)
        reject("ALL_MODULES_PARTITION", "moduleIds", "Separation must leave physical inventory in the parent.", "To transfer the whole grouping, dock/merge it; do not create an empty ship.");
      let n = 1, id = op.childId;
      const used = new Set(w.usedShipIds || w.ships.map(s => s.id));
      if (id === undefined) { do { id = `${side}-detached-${n++}`; } while (used.has(id)); }
      if (!Commands.validSeparationChildId(id, side) || used.has(id))
        reject("CHILD_ID", "childId", "Child IDs must be unique, owned and never previously used.", "Omit childId for automatic allocation, or choose a new side-prefixed ID.");
      if (op.name !== undefined && (typeof op.name !== "string" || op.name.length > 60))
        reject("CHILD_NAME", "name", "Child name must be at most 60 characters.", "Use a short display name.");
      for (const id of op.moduleIds) selected.add(id);
      // The receiver's own tactical tracks can be newer than its retained relay store.
      // Separation inherits delivered memory, never another hull's undelivered observations.
      const inheritedContacts = ctx.receiverCombatContacts(ship, ctx.contactsFor(w, side), at);
      const child = Topology.split(w, ship, op.moduleIds, id, op.name,
        { at, onCueClear: row => ctx.topologyCueNotice(w, row, at), hooks: ctx.topologyHooks });
      if (spawnPositions) Object.assign(child, spawnPositions[id]);
      for (const [member, splitFrom] of [[ship, undefined], [child, ship.id]]) {
        const diagnostic = ctx.Captains?.topologyAuthority(member, at, ctx.rulesFor(w), { splitFrom, world: w });
        if (diagnostic) ctx.record(w, "captain-authority-adjusted", { side, time: at, ...diagnostic });
      }
      Fleet.inheritChildContacts(child, ship.id, inheritedContacts, clone);
      physical.add(ship.id); physical.add(child.id);
      if (!spawnPositions) { LocalFleet.join(w, ship, child, {}); LocalFleet.before(w, RULES, {}); }
      if (w.engagement?.shipIds.includes(ship.id)) w.engagement.shipIds.push(child.id);
      ctx.record(w, "modules-separated", { time: at, side, shipId: ship.id, childId: child.id, moduleIds: op.moduleIds });
    } else if (op.kind === "cancel-dock") {
      if (ship.patternSlot) {
        const instance = w.patterns?.instances.find(row => row.id === ship.patternSlot.instanceId);
        const gate = instance && shipFor(instance.leadId)?.patternDeparture;
        if (gate?.instanceId === instance?.id && gate?.status === "recalling") {
          const member = gate.goalSet.find(row => row.shipId === ship.id);
          if (member) delete member.waitingForChildren;
        }
      }
      if (ship.docking?.kind === "rendezvous") {
        delete ship.flightLayers;
        MissionLedger.reindex(w, ship);
        ctx.setEffectiveFlight(w, ship, { flight: { mode: "coast", startedAt: at } });
      }
      delete ship.docking;
    }
    else {
      const target = shipFor(op.targetId);
      if (!target || target.side !== side || !target.alive || !target.inventory.length || target === ship)
        reject("DOCK_TARGET", "targetId", "Docking requires another physical friendly grouping.", "Choose an own ship, never an enemy or historical contact.");
      if (!Space.sameLayer(ship, target)) reject("DOCK_LAYER", "targetId", "Docking requires the same spatial layer.", "Route both groups into the same layer first.");
      if (!ship.alive) reject("INVALID_OWN_SHIP", "shipId", "An inactive shell cannot dock.", "Use a surviving physical ship.");
      if (op.moduleIds !== undefined) {
        if (!Array.isArray(op.moduleIds) || !op.moduleIds.length || new Set(op.moduleIds).size !== op.moduleIds.length)
          reject("DOCK_MODULES", "moduleIds", "Select nonempty unique exact module IDs.", "Select installed modules or omit moduleIds to merge.");
        if (op.moduleIds.some(id => typeof id !== "string" || !ship.inventory.some(m => m.id === id)))
          reject("MODULE_NOT_OWNED", "moduleIds", "Every module must belong to the source.", "Use exact owned IDs.");
      }
      if (!inFlight && LocalFleet.status(w, ship, target, RULES, { at }).ready) {
        completeDock(w, ship, target, { at, moduleIds: op.moduleIds?.length < ship.inventory.length ? op.moduleIds : undefined });
        physical.add(ship.id); physical.add(target.id);
        continue;
      }
      if (PatternFlight.waiting(ship)) reject("PATTERN_RECALL_LEAD_DOCKING", "shipId",
        "A lead held for pattern recall cannot start another dock.", "Complete recall or explicitly release its children first.");
      if (target.docking) reject("DOCK_TARGET_BUSY", "targetId", "The receiver is already docking elsewhere.", "Cancel its docking order or select a free receiver.");
      const distance = Math.hypot(ship.x - target.x, ship.y - target.y), speed = Math.hypot(ship.vx - target.vx, ship.vy - target.vy);
      if (!moduleCount(ship, "drive") && (distance > RULES.dockRange || speed > RULES.dockSpeed))
        reject("DOCK_NO_PROPULSION", "shipId", "This source cannot autonomously close the docking geometry without live drives.",
          "Command the powered grouping to dock with this picket, or first establish the docking geometry.");
      ship.docking = { targetId: target.id, startedAt: at, since: null,
        distance, relativeSpeed: speed, dwell: 0, status: "rendezvous",
        ...(op.moduleIds ? { moduleIds: [...op.moduleIds] } : {}) };
    }
  }
  for (const ship of w.ships) ship.carryingRelic = !!ctx.carriedRelic(w, ship);
  return [...physical];
}
function dockTargets(w) {
  if (w.patterns) updatePatternStations(w);
  LocalFleet.before(w, RULES);
  const gravityBound = couplingGravityBound(w), planningSide = planningSideByWorld.get(w);
  for (const ship of w.ships.filter(s => s.alive && s.inventory.length && (planningSide === undefined || s.side === planningSide))) {
    if (ship.docking?.rescue) continue;
    if (ship.docking && ship.docking.kind !== "rendezvous") continue;
    const flight = activeFlight(ship, ship.flight, w.bodies, w.time,
      w.intel[ship.side].contacts, ctx.captureIntel(w, ship).fix, false);
    if (ship.flightLayers) MissionLedger.syncFlightProgress(ship);
    if (flight.mode === "rendezvous" && flight.shipId) {
      if (ship.friendlyArrival?.shipId === flight.shipId && ship.friendlyArrival.startedAt === flight.startedAt) continue;
      if (ship.docking?.kind !== "rendezvous" || ship.docking.targetId !== flight.shipId)
        ship.docking = { kind: "rendezvous", targetId: flight.shipId, startedAt: flight.startedAt, since: null, dwell: 0 };
    } else if (ship.docking?.kind === "rendezvous") delete ship.docking;
  }
  for (const ship of w.ships.filter(s => s.docking)) {
    const target = w.ships.find(s => s.id === ship.docking.targetId && s.alive && s.inventory.length);
    if (!ship.alive || !ship.inventory.length || !target || !Space.sameLayer(ship, target)) {
      ship.docking.status = "failed"; ship.docking.reason = !ship.alive || !ship.inventory.length ?
        "Source no longer operational." : "Friendly target unavailable or in another layer.";
      ship.docking.since = null; ship.docking.dwell = 0;
      delete ship.docking.guidance;
      delete ship.docking.targetPose; continue;
    }
    ship.docking.targetPose = { x: target.x, y: target.y, vx: target.vx, vy: target.vy, epoch: w.time,
      accelerationBound: (target.docking?.rescue?.config.emergencyPower ?
        acceleration(target, true) : accelerationBound(target)) + (Space.layer(target) === 0 ? gravityBound : 0),
      sourceGravityBound: Space.layer(ship) === 0 ? gravityBound : 0 };
    ship.docking.before = { distance: Math.hypot(ship.x - target.x, ship.y - target.y),
      speed: Math.hypot(ship.vx - target.vx, ship.vy - target.vy) };
  }
}
function couplingGravityBound(w) {
  // Collisions bound external gravity at each public body's surface.
  return w.bodies.reduce((sum, body) => sum + body.mu / body.radius ** 2, 0);
}
function couplingReachable(a, b, seconds, accelerationBound) {
  if (!Space.sameLayer(a, b)) return false;
  return Math.hypot(a.x - b.x, a.y - b.y) <= 20 +
    Math.hypot(a.vx - b.vx, a.vy - b.vy) * seconds + .5 * accelerationBound * seconds ** 2;
}
function dockingCadence(ship) {
  const dock = ship.docking, p = dock.targetPose, distance = Math.hypot(ship.x - p.x, ship.y - p.y);
  if (distance < 20) return .25;
  const thrust = dock.rescue?.config.emergencyPower ? acceleration(ship, true) : accelerationBound(ship);
  const adaptive = Math.min(30, Math.sqrt(distance / Math.max(.001, thrust)) / 8);
  // Quantize adaptive docking samples to physical epochs, never pause boundaries.
  const period = adaptive >= 30 ? 30 : adaptive >= 16 ? 16 : adaptive >= 8 ? 8 :
    adaptive >= 4 ? 4 : adaptive >= 2 ? 2 : adaptive >= 1 ? 1 : adaptive >= .5 ? .5 : .25;
  const bound = thrust + (p.sourceGravityBound || 0) + (p.accelerationBound || 0);
  const speed = Math.hypot(ship.vx - p.vx, ship.vy - p.vy);
  return distance <= 20 + speed * period + .5 * bound * period ** 2 ? .25 : period;
}
function dockingStep(w, dt) {
  LocalFleet.step(w, dt, RULES);
  for (const ship of w.ships.filter(s => s.alive && s.docking?.targetPose && s.inventory.length)) {
    const dock = ship.docking, target = w.ships.find(s => s.id === dock.targetId);
    if (!target?.alive || !target.inventory.length) continue;
    dock.distance = Math.hypot(ship.x - target.x, ship.y - target.y);
    dock.relativeSpeed = Math.hypot(ship.vx - target.vx, ship.vy - target.vy);
    if (dock.kind === "rendezvous") Object.assign(dock.targetPose, { x: target.x, y: target.y, vx: target.vx, vy: target.vy, epoch: w.time });
    const start = dock.before;
    const eligible = Space.sameLayer(ship, target) && dock.distance <= RULES.dockRange && dock.relativeSpeed <= RULES.dockSpeed &&
      start?.distance <= RULES.dockRange && start?.speed <= RULES.dockSpeed;
    dock.since = eligible ? dock.since ?? w.time - dt : null;
    dock.dwell = dock.since === null ? 0 : w.time - dock.since;
    dock.status = eligible ? "coupling" : "rendezvous";
    if (!eligible && !moduleCount(ship, "drive")) {
      dock.status = "failed"; dock.reason = "No operational drives to close range or match velocity.";
    } else delete dock.reason;
    if (dock.dwell + 1e-8 >= RULES.dockDwell) {
      if (dock.kind === "rendezvous") {
        const following = ship.flight.mode === "sequence" && (ship.flightProgress?.index || 0) < ship.flight.legs.length - 1;
        ship.friendlyArrival = { shipId: target.id, startedAt: dock.startedAt, completedAt: w.time };
        if (!following) {
          const fleetId = LocalFleet.join(w, ship, target);
          LocalFleet.before(w, RULES);
          const entry = w.localCouplings[[ship.id, target.id].sort().join("|")];
          entry.since = dock.since;
          ctx.record(w, "local-fleet-joined", { side: ship.side, shipId: ship.id, targetId: target.id, fleetId });
        }
        delete ship.docking;
        continue;
      }
      const rescue = dock.rescue, source = rescue ? target : ship, receiver = rescue ? ship : target;
      let moduleIds;
      if (dock.moduleIds) {
        const live = source.inventory.filter(m => m.hp > 0);
        const selected = live.filter(m => dock.moduleIds.includes(m.id));
        if (!selected.length) {
          delete ship.docking;
          ctx.record(w, "dock-failed", { side: ship.side, shipId: ship.id, targetId: target.id,
            reason: "No selected modules survived to coupling." });
          continue;
        }
        if (selected.length < live.length) {
          moduleIds = selected.map(m => m.id);
          LocalFleet.join(w, source, receiver);
          LocalFleet.before(w, RULES);
          w.localCouplings[[source.id, receiver.id].sort().join("|")].since = dock.since;
        }
      }
      completeDock(w, source, receiver, { moduleIds, rescue });
    }
  }
}
const FLIGHT_FIELDS = {
  coast: ["impactBodyId"], burn: ["heading", "power", "duration", "emergencyPower", "impactBodyId", "captainFlightLock"], escape: ["heading", "emergencyPower"],
  evasive: ["duration", "emergencyPower"],
  strike: ["contactId", "cargoId", "horizon", "terminalThrust", "fuseRadius", "fuseMaxSigma", "fuseMaxAge", "arm", "armRange", "emergencyPower", "impactBodyId", "captainFlightLock"],
  "breach-intercept": ["contactId", "point", "bodyId", "toLayer", "leadSeconds", "terminalThrust", "fuseRadius", "fuseMaxSigma", "fuseMaxAge", "arm", "armRange", "closestApproachFuse", "emergencyPower"],
  orbit: ["bodyId", "altitude", "direction", "arrivalAngle", "hold", "emergencyPower"], rendezvous: ["bodyId", "shipId", "altitude", "direction", "arrivalAngle", "emergencyPower"],
  capture: ["bodyId", "cargoId", "moduleId", "emergencyPower"], intercept: ["contactId", "cargoId", "profile", "horizon", "opportunities", "approachBearing", "relativeSpeed", "range", "positionTolerance", "velocityTolerance", "emergencyPower"],
  waypoint: ["point", "layer", "positionTolerance", "velocityTolerance", "emergencyPower"], sequence: ["legs", "captainFlightLock"],
  station: ["shipId", "bodyId", "contactId", "offset", "maxAgeSeconds", "positionTolerance", "velocityTolerance", "emergencyPower"],
  formation: ["id", "objective", "leadId", "pattern", "spacing", "offsets", "approachBearing", "arrivalAfter",
    "echelonSeconds", "timeout", "maintainStation", "leadMaxAge", "positionTolerance", "velocityTolerance", "emergencyPower"],
  translate: ["nodeId", "toLayer", "emergencyPower"], "crash-translate": ["toLayer"],
};
// Concrete route-first recovery for a body leg plotted outside layer 0. The
// suggested chain is a public straight-line estimate, not a forecast.
function bodyLayerRecovery(w, side, ship, flight) {
  const layer = Space.layer(ship);
  const gateways = Space.SCALES.flatMap((_, n) => Space.gateways(n, w));
  const body = w.bodies.find(b => b.id === flight.bodyId), target = body && bodyPose(w.bodies, body.id, w.time);
  const projected = ship.layer !== w.ships.find(s => s.id === ship.id)?.layer;
  const route = projected ? null : Commands.gatewayRoutes(gateways, ship, layer, target)[0];
  const chain = route?.steps.map(s => s.nodeId);
  const layers = route ? [layer, ...route.steps.map(s => s.toLayer)] : Array.from({ length: layer + 1 }, (_, i) => layer - i);
  const canTravel = moduleCount(ship, "drive") > 0 && !ctx.carriedRelic(w, ship);
  const slot = flight.mode === "capture" && ctx.captureSlot(w, ship, flight.moduleId);
  const surveyed = body && ctx.bodyEvidence(w.intel[side], body.id, w)?.status === "surveyed";
  const capture = !!(slot && surveyed);
  const preset = body && canTravel ? { kind: "capture-approach", bodyId: body.id, capture,
    ...(capture && flight.moduleId ? { moduleId: flight.moduleId } : {}) } : null;
  const replacement = flight.mode === "capture" && !slot && w.ships.find(s => s.id !== ship.id && s.side === side &&
    s.alive && ctx.captureSlot(w, s) && (Space.layer(s) === 0 || moduleCount(s, "drive") && !ctx.carriedRelic(w, s)));
  const unmet = [!canTravel && "this hull needs propulsion and must not carry cargo",
    !slot && (replacement ? `${replacement.id} has an empty capture slot` : "choose a hull with an empty operational capture slot"),
    !surveyed && "use delivered surveyed site evidence"].filter(Boolean);
  return [`${preset ? "Apply the capture-approach patch for" : "Plot"} public gateway legs ${layers.join("→")}${preset ? " and validate" : " with an eligible hull"}.` +
    (flight.mode === "capture" && (!capture || !preset) ? ` Capture is not staged: ${unmet.join("; ")}.` : ""),
    { category: "route-required", layer, ...(chain ? { suggestedGateways: chain } : {}),
      ...(preset ? { suggestedPreset: preset,
        correctiveCall: { tool: "draft_edit", shipId: ship.id, patch: { flightPreset: preset } } } : {}) }];
}
  return {
    FLIGHT_FIELDS, HOLD_MODES, acceptPatternRecall, activeFlight, activePatternGate, breachIntercept,
    bindStrikeTarget, bodyLayerRecovery, celestialAcceleration, centralGoalDetour, commandError, damageTranslationDrives,
    couplingGravityBound, couplingReachable, departureDeadline, dockTargets, dockingCadence,
    dockingStep, driveSlots, evasionJink, explicitLegEstimate, flightForce, flightGoal,
    flightTarget, friendlyStationForce, gatewayForce, goalGuidanceDiagnostic, hasReturningChildren,
    installPatternDepartures, navigation, navigationUsesContacts, nearestDeliveredContact, normalizeFlight,
    patternReferences, patternSamplePose, patternSampleTarget, propulsionLost, reconfigure,
    resolveFlightManeuver, sequenceGoal, settlePatternDepartures, stagePatternDepartures, stationAssessment,
    stationScratch, stationTarget, strikeContactId, timedFlight, transitionShip, updatePatternStations,
  };
}
module.exports = { create };
