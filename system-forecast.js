"use strict";
// Flight projection, clearance assessment, strike routing, propulsion loss, and preview work. Extracted from system-core.js.
function create(ctx, shared) {
  const {
    Combat, Commands, ContactTargeting, EndConditions, Fleet, Formation, Intercept, LocalFleet,
    PatternFlight, Physical, Plans, RULES, SENSOR, Space, SurfaceAvoidance, TAU, acceleration,
    bodyById, bodyPose, clone, continuingGuidance, emptyPlanningContacts, mass, matchLaw, modelBody,
    moduleCount, planningReceiverProjections, spectral, storedRulesVersion,
  } = shared;
function forecastOwnCargo(w, side, ownSlots) {
  const cargo = [];
  for (const ship of w.ships) if (ship.side === side) {
    const slots = ownSlots ? ownSlots[ship.id] ?? [] : ctx.carriedRelics(w, ship);
    for (const slot of slots) {
      const { moduleId, captureOrigin } = typeof slot === "string" ? { moduleId: slot } : slot;
      if (ship.inventory.some(module => module.id === moduleId) &&
          !cargo.some(objective => objective.moduleId === moduleId))
        cargo.push({ kind: "carried", moduleId, carrierId: ship.id, ...(captureOrigin ? { captureOrigin: { ...captureOrigin } } : {}) });
    }
  }
  return w.relics ? { relic: undefined, relics: cargo } : { relic: cargo[0] ?? { kind: "lost" }, relics: undefined };
}
function sameForecastCargoFix(a, b) {
  return a === b || a.epoch === b.epoch && a.x === b.x && a.y === b.y && a.vx === b.vx && a.vy === b.vy;
}
function forecastCargoEstimate(relic, fix) {
  for (const { fix: delivered, track } of relic.forecastEstimates)
    if (sameForecastCargoFix(delivered, fix)) return track.kind === "drifting" ? track : null;
  return null;
}
function settleForecastCargoGeometry(relic) {
  const first = relic.forecastEstimates[0].track;
  if (first.kind === "body" && relic.forecastEstimates.every(({ track }) =>
      track.kind === "body" && track.bodyId === first.bodyId)) {
    Object.assign(relic, first);
    delete relic.forecastEstimates;
    return first.bodyId;
  }
}
function* forecastCaptureTargets(w, contests) {
  const objectives = [...ctx.relics(w)];
  const bodies = new Set(), origins = new Set(), mobile = new Map(), estimates = [];
  for (const { captureOrigin } of objectives) {
    if (captureOrigin?.bodyId) bodies.add(captureOrigin.bodyId);
    if (captureOrigin?.cargoOrigin != null) origins.add(captureOrigin.cargoOrigin);
  }
  const addEstimate = (relic, fix) => {
    if (relic.forecastEstimates.some(row => sameForecastCargoFix(row.fix, fix))) return;
    const { x, y, vx, vy } = fix;
    const track = { kind: "drifting", pose: { x, y, vx, vy } };
    const estimate = { track, fix };
    relic.forecastEstimates.push(estimate);
    estimates.push(estimate);
  };
  const addTarget = (ship, flight, intel) => {
    if (flight?.mode !== "capture") return;
    const bodyId = flight.bodyId ?? (!flight.cargoId && intel.fix?.kind === "body" ? intel.fix.bodyId : null);
    if (bodyId) {
      if (bodies.has(bodyId) || !bodyById(w.bodies, bodyId)) return;
      bodies.add(bodyId);
      objectives.push({ kind: "body", bodyId, hypothetical: true, assumes: "relic-present" });
      return;
    }
    const fix = flight.cargoId ? ctx.receiverCargoFix(ship, flight.cargoId, w.time) :
      intel.fix?.kind === "mobile" ? intel.fix : null;
    if (!fix || !ctx.cargoFixUsable(fix, fix.measurementEpoch ?? fix.epoch, fix.deliveredAt ?? fix.epoch, w.time,
      (!flight.cargoId && intel.settlement?.confirmedAt <= w.time) ? intel.settlement.confirmedAt : -Infinity)) return;
    const cargoOrigin = Fleet.cargoOrigin(fix, ship.id, flight.cargoId);
    if (origins.has(cargoOrigin)) return;
    origins.add(cargoOrigin);
    const relic = { kind: "drifting", captureOrigin: { cargoOrigin, epoch: fix.epoch },
      hypothetical: true, assumes: "relic-present", forecastEstimates: [] };
    objectives.push(relic);
    mobile.set(cargoOrigin, relic);
    addEstimate(relic, fix);
  };
  const addContest = operation => {
    if (!operation?.active || operation.status !== "contested" ||
        contests.get(operation.bodyId)?.contest.opposingPickupTied) return;
    contests.set(operation.bodyId, { bodyId: operation.bodyId, reason: operation.reason,
      contest: clone(operation.contest || {}), assumption: "Delivered local contest persists; no opposing departure is forecast." });
  };
  // Only ordered targets seed the world. Reports on unrelated cargo cannot add
  // a competitor or replace the acting hull's target estimate.
  for (const ship of w.ships) if (ship.alive && ship.inventory.some(m => m.type === "capture" && m.hp > 0)) {
    const intel = ctx.captureIntel(w, ship);
    addContest(ship.extraction);
    if (ship.flight.mode === "sequence") {
      const progress = ship.flightProgress;
      if (!["complete", "failed"].includes(progress?.status))
        for (let i = progress?.index ?? 0; i < ship.flight.legs.length; i++) addTarget(ship, ship.flight.legs[i], intel);
    } else addTarget(ship, ship.flight, intel);
    for (const module of ship.inventory) if (module.type === "capture" && module.hp > 0 && module.captureState) {
      addTarget(ship, module.captureState.flight, intel);
      addContest(module.captureState.extraction);
    }
  }
  // A later bubble join can replace a fix. Keep geometry for delivered versions
  // of these ordered origins, but one shared object, slot and pickup per origin.
  if (mobile.size) for (const ship of w.ships) {
    const picture = Fleet.receiverPicture(ship);
    const visit = (id, fix) => {
      const target = fix && mobile.get(Fleet.cargoOrigin(fix, ship.id, id));
      if (target) addEstimate(target, fix);
    };
    for (const { id } of picture?.survey?.mobile?.tracks ?? []) visit(id, ctx.receiverCargoFix(ship, id, w.time));
    for (const { id, kind } of Object.values(picture?.contacts ?? {}))
      if (kind === "cargo") visit(id, ctx.receiverCargoFix(ship, id, w.time));
  }
  let steps = 0;
  for (const { track, fix } of estimates) for (let at = fix.epoch; at < w.time;) {
    if (++steps % 64 === 0) yield;
    const from = track.pose, dt = ctx.surfaceStepLimit(w.bodies, from, at, Math.min(30, w.time - at));
    const next = ctx.integrate(w.bodies, from, at, dt), hit = ctx.looseCargoImpact(w.bodies, from, next, at, dt);
    if (hit) {
      // Accepted excavation already includes any pre-boundary reset.
      EndConditions.recoverImpact(w, track, hit.body.id, at + dt * hit.fraction, false);
      break;
    }
    track.pose = next;
    at += dt;
  }
  for (const relic of mobile.values()) settleForecastCargoGeometry(relic);
  if (w.relics) w.relics = objectives;
  return objectives;
}
function* projectFlight(w, side, command, horizon, stopAtGoals = false, assessedShipIds = null, trace = {}) {
  yield;
  const RULES = ctx.rulesFor(w);
  const interceptContext = ctx.interceptAPI(w);
  const { world: copy } = yield* ctx.planningProjectionWork(w, side, undefined, { detached: true, captureKnowledge: true });
  const contacts = ctx.contactsFor(copy, side);
  const knownContests = new Map();
  // Forecasts assume no burnout: never step to a hidden burnout threshold.
  copy.noBurnoutForecast = true;
  const rescueSnapshot = () => copy.ships.filter(s => s.side === side && s.alive).map(s => ({ ...s,
      ...(s.extraction ? { extraction: clone(s.extraction) } : {}),
      inventory: s.inventory.map(m => ({ ...m, ...(m.captureState ? { captureState: clone(m.captureState) } : {}) })),
      localFleet: s.localFleetId ? { id: s.localFleetId, members: copy.ships.filter(t => t !== s &&
        t.side === side && t.localFleetId === s.localFleetId).map(t => LocalFleet.status(copy, s, t, ctx.rulesFor(copy))) } : null }));
  const transferOwn = command.reconfigure?.some(op => op.kind === "transfer") ? rescueSnapshot() : null;
  const revisions = !trace.clearanceOnly && new Map(copy.ships.filter(s => s.side === side).map(s => [s.id, s.flightRevision ?? 0]));
  yield* ctx.applyCommandsWork(copy, side, command,
    { assess: false, combatWarnings: false, patternStages: trace.patternStages }, trace.flightEdits);
  const missing = copy.ships.find(ship => ship.side === side && ship.alive && ctx.missingEvasionIdentity(ship));
  if (missing) throw ctx.commandError([{ code: "GUIDANCE_INPUT_UNAVAILABLE", shipId: missing.id, path: "flight",
    message: "This forecast lacks the own module identities needed for the installed evasive schedule.",
    recovery: "Refresh own hardware and repeat the forecast from the server boundary." }]);
  copy.ships = copy.ships.filter(s => s.side === side && !trace.omitShips?.has(s.id));
  const captureContext = { forecast: true, start: w.time, objectives: yield* forecastCaptureTargets(copy, knownContests),
    contests: knownContests, rules: RULES };
  copy.sites = {};
  if (ctx.Skirmish?.secureSkirmish(w.skirmish?.id))
    copy.sites[w.skirmish.bodyId] = { excavation: w.skirmish.excavationDone, lastWorkedAt: w.time };
  const liveReadings = new Map();
  for (const s of copy.ships) for (const operation of [s.extraction,
    ...s.inventory.map(module => module.captureState?.extraction)].filter(Boolean)) {
    if (!Number.isFinite(operation.excavation)) continue;
    const { bodyId, excavation } = operation, latest = liveReadings.get(bodyId);
    const site = copy.sites[bodyId] ||= { excavation: 0, lastWorkedAt: w.time };
    if (operation.active) {
      const at = operation.lastAt ?? w.time;
      if (latest === undefined || at > latest || at === latest && excavation > site.excavation) {
        liveReadings.set(bodyId, at);
        site.excavation = excavation;
      }
    } else if (latest === undefined) site.excavation = Math.max(site.excavation, excavation);
  }
  for (const s of copy.ships) s.carryingRelic = !!ctx.carriedRelic(copy, s);
  const liveCapture = copy.ships.some(s => s.alive && s.inventory.some(m => m.type === "capture" && m.hp > 0));
  const ships = copy.ships.filter(s => s.alive);
  const beforeStep = ships.map(() => ({ time: 0, x: 0, y: 0, carryingRelic: false }));
  // Only these discarded forecast hulls have frozen receiver evidence and aliases.
  // Re-evaluate the join at a future delivery gate; evidence ages still advance.
  for (const ship of ships) planningReceiverProjections.set(ship, { joins: new WeakMap(), layers: new WeakMap() });
  const end = Math.min(w.time + horizon, ctx.timeLimitFor(w) ?? Infinity);
  // Validation consumes blockers and consented-loss advisories, not the
  // advisory paths of unchanged hulls. Keep the original horizon and step
  // semantics (including the chord crossing the last admission window).
  const hasConsent = flight => flight?.mode === "sequence" ? flight.legs.some(hasConsent) : !!flight?.impactBodyId;
  const standingLossPossible = trace.clearanceThrough !== undefined && SurfaceAvoidance.enabled(storedRulesVersion(copy)) &&
    (copy.patterns?.instances?.length || ships.some(ship => ship.systems?.surfaceAvoidance === false ||
      ship.patternDeparture || ship.flightLayers || ship.captain?.flightRecovery || hasConsent(ship.flight)));
  const checkThrough = standingLossPossible ? Infinity : trace.clearanceThrough ?? Infinity;
  const contactSets = new Map();
  const forecastContacts = ship => {
    const previous = contactSets.get(ship);
    if (previous?.flight === ship.flight && copy.time < previous.until) return previous;
    // This projection never delivers new receiver evidence or changes alias topology.
    // Only the delivery-time gate can change the join of the frozen contact records.
    const legs = ship.flight.mode === "sequence" ? ship.flight.legs : [ship.flight];
    const local = RULES.version >= 20 ? legs.some(ctx.navigationUsesContacts) : legs.some(flight => flight.mode === "strike");
    const receiver = local ? ctx.receiverCombatContacts(ship, [], copy.time) : null;
    const guidance = RULES.version >= 20 ? receiver ?? emptyPlanningContacts : ctx.guidanceContactAliases(ship, receiver ?? contacts);
    const entry = { flight: ship.flight, receiver, guidance,
      until: local ? Object.values(Fleet.contactsOf(ship) || {}).reduce((next, contact) =>
        contact.deliveredAt > copy.time ? Math.min(next, contact.deliveredAt) : next, Infinity) : Infinity };
    contactSets.set(ship, entry);
    return entry;
  };
  interceptContext.receiverCombatContacts = ship => forecastContacts(ship).receiver;
  const assessedIds = assessedShipIds ||
    new Set((command.groups || []).filter(group => group.flight).flatMap(group => group.shipIds));
  const safetyIds = new Set(ships.filter(ship => ships.length <= 8 ||
    assessedIds.size <= 8 && assessedIds.has(ship.id)).map(ship => ship.id));
  const deferredSafety = trace.mandatorySafety && safetyIds.size < ships.length;
  const stationShips = ships.filter(ship => ship.flight.mode === "formation" && ship.flight.maintainStation);
  const refreshFormationNavigation = () => {
    if (storedRulesVersion(copy) >= 19) {
      Fleet.refreshFriendlies(copy);
      return;
    }
    for (const ship of stationShips) {
      const lead = copy.ships.find(s => s.id === ship.flight._formation.leadId && s.alive);
      if (lead && Space.sameLayer(ship, lead)) {
        Fleet.setFriendlyFix(ship, lead.id, { id: lead.id, x: lead.x, y: lead.y, vx: lead.vx, vy: lead.vy,
          layer: Space.layer(lead), epoch: copy.time });
      }
    }
  };
  const forecastForce = ship => copy.mode === "tactical" ? ctx.navigation(ship, ship.flight, copy.bodies, copy.time,
    forecastContacts(ship).guidance, ctx.captureIntel(copy, ship).fix, interceptContext) :
    ctx.gatewayForce(ship, copy.bodies, copy.time, forecastContacts(ship).guidance, ctx.captureIntel(copy, ship).fix, interceptContext);
  ctx.dockTargets(copy);
  const sample = s => {
    let flight = captureContext.secured ?
      PatternFlight.waiting(s) || (s.flight.mode === "sequence" ? s.flight.legs[s.flightProgress?.index ?? 0] : s.flight) :
      ctx.activeFlight(s, s.flight, copy.bodies, copy.time, contacts, ctx.captureIntel(copy, s).fix, false);
    if (s.flight.mode === "burn" && flight.mode === "burn" && copy.time - flight.startedAt >= flight.duration)
      flight = PatternFlight.coast;
    return { time: copy.time, x: s.x, y: s.y, vx: s.vx, vy: s.vy, layer: Space.layer(s), segment: s.layerSegment ?? 0,
      legIndex: s.flightProgress?.index ?? null, mode: flight.mode, power: flight.power ?? null,
      ...(flight.emergencyPower === true ? { emergencyPower: true } : {}) };
  };
  const heatSegments = ships.map(() => []);
  const strikeGate = ship => {
    const flight = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index ?? 0] : ship.flight;
    return flight?.mode === "strike" ? Intercept.strikeReadiness(ship, flight, copy.time,
      forecastContacts(ship).receiver || [], interceptContext) : null;
  };
  const strikeReview = !trace.clearanceOnly && !trace.strikeShipId;
  const sampleStrikeLatch = (ship, forecast) => {
    if (forecast.armingSample !== undefined) return;
    const arming = ship.interceptPlan?.execution?.arming, at = arming?.armedAt;
    if (!Number.isFinite(at) || arming.shipId !== ship.id) return;
    forecast.armingSample = null;
    if (Math.abs(at - copy.time) > 1e-8) return;
    const { guidance } = forecastContacts(ship);
    const evidence = arming.pendingEvidence;
    // Terminal arming uses the coast range gate's receiver projection; immediate arming does not require a track.
    const contacts = evidence ? ctx.receiverCombatContacts(ship, guidance, copy.time) : guidance;
    const target = Combat.resolveDeliveredContact(ship, arming.contactId,
      ContactTargeting.preserveBubbleScope(contacts, contacts.filter(c => c.kind === "track" || c.kind === "cargo")), at);
    const observedAt = target && Combat.contactEvidenceEpoch(target), ageSeconds = at - observedAt;
    if (!Number.isFinite(observedAt) || ageSeconds < 0 || ageSeconds > 180 ||
        ![target.x, target.y, target.vx, target.vy, target.epoch].every(Number.isFinite) || target.epoch > at ||
        (evidence && (target.id !== evidence.localContactId || observedAt !== evidence.observedAt))) return;
    forecast.armingSample = { at, observedAt, ageSeconds,
      positionSigmaKm: Commands.strikePositionSigma(target, at, interceptContext.SENSOR.assumedAcceleration) };
  };
  const paths = ships.map(s => ({ id: s.id, points: [sample(s)], collision: false,
    propulsion: { deltaV: 0, lastBurnEnd: null, finalCoast: 0, ratedAcceleration: acceleration(s) },
    milestones: { captureGeometryAt: null, pickupAt: null },
    localFleetId: s.localFleetId ?? null,
    ...(s.docking ? { docking: clone(s.docking), dockingHistory: [{ time: copy.time, ...clone(s.docking) }],
      conditional: "Receiver follows its standing flight; no enemy damage forecast." } : {}) }));
  if (revisions) for (const [i, ship] of ships.entries()) {
    const { flight, progress, captureWork } = continuingGuidance(ship);
    Object.defineProperty(paths[i], "installed", { value: {
      replaced: revisions.get(ship.id) !== (ship.flightRevision ?? 0),
      flight, legIndex: progress?.index, legStartedAt: progress?.startedAt,
      extraction: captureWork.extraction && { ...captureWork.extraction },
    } });
  }
  for (const [i, ship] of ships.entries()) if (
    (ship.flight.mode === "sequence" ? ship.flight.legs.at(-1) : ship.flight)?.mode === "strike")
    Object.defineProperty(paths[i], "finalStrike", { value: true });
  const emissionSegments = ships.map(() => !trace.clearanceOnly && ctx.rulesFor(w).version >= 18 ? [] : null);
  const rescueOwn = paths.some(path => path.docking) || transferOwn ? rescueSnapshot() : null;
  const lossStart = (ship, path, point) => {
    const request = trace.propulsionLoss;
    if (!request || request.shipId !== ship.id || path.propulsionLossStart ||
      request.legIndex !== undefined && request.legIndex !== (point.legIndex ?? 0)) return;
    if (request.legIndex !== undefined && (ship.flightProgress?.status === "failed" ||
      ship.flight.mode === "sequence" && ship.flightProgress?.status === "complete")) return;
    Object.defineProperty(path, "propulsionLossStart", { value: {
      ...point, radius: ship.radius ?? Physical.radius(ship.inventory),
      mass: mass(ship), operationalDrives: moduleCount(ship, "drive"),
      selection: request.legIndex === undefined ? "loss-now" :
        point.time === w.time ? "current-active-leg; loss-now" : "forecast-leg-start",
      carryingRelic: ship.carryingRelic,
      conditionalCargo: ship.carryingRelic && ctx.carriedRelics(copy, ship).some(cargo => cargo.hypothetical),
    } });
  };
  for (const [i, ship] of ships.entries()) lossStart(ship, paths[i], paths[i].points[0]);
  for (const [i, ship] of ships.entries()) {
    const initial = strikeGate(ship);
    if (initial) paths[i].strikeForecast = { legIndex: ship.flightProgress?.index ?? null, initial,
      startedAt: ship.interceptPlan?.execution?.arming?.startedAt ?? ship.interceptPlan?.startedAt ?? copy.time,
      armedAt: initial.arming?.armedAt ?? null,
      ...(Number.isFinite(initial.arming?.rangeKm) ? { closestEstimate: { at: copy.time,
        rangeKm: initial.arming.rangeKm, observedAt: initial.evidence.observedAt, ageSeconds: initial.evidence.ageSeconds,
        resolutionSeconds: 0 }, rangeAssessedThrough: copy.time } : {}) };
  }
  if (!trace.clearanceOnly) for (const [i, ship] of ships.entries()) {
    const legs = ship.flight.mode === "sequence" ? ship.flight.legs : [ship.flight];
    const leg = legs.find(l => l.mode === "capture" && l.bodyId) ||
      legs.find(l => ["orbit", "rendezvous", "station"].includes(l.mode) && l.bodyId) ||
      ship.inventory.filter(m => m.type === "capture" && m.hp > 0).map(m => m.captureState?.flight ?? m.mission)
        .find(l => l?.mode === "capture" && l.bodyId);
    if (!leg) continue;
    paths[i].captureApproach = { bodyId: leg.bodyId, orbitArrival: null, captureReady: null,
      assumptions: "Uncontested own-motion forecast; no enemy fire or future combat damage simulated. Readiness is geometry, not survival or protection.",
      assessedThrough: copy.time, fuel: { modeled: false, use: null, reason: "Drives have no propellant resource in these rules." },
      basis: "Integrated own guidance and public ephemerides; geometry only, not site qualification, occupancy, combat safety or guaranteed pickup." };
    const body = copy.bodies.find(b => b.id === leg.bodyId);
    const conditions = Commands.captureConditions(ship, { ...body, ...bodyPose(copy.bodies, body.id, copy.time) }, ctx.rulesFor(copy));
    paths[i].captureApproach.continuity = { met: ship.alive && conditions?.geometryMet === true,
      regainedAt: ship.alive && conditions?.geometryMet ? copy.time : null, lossCount: 0, firstLoss: null };
    if (ship.alive && conditions?.geometryMet) {
      paths[i].milestones.captureGeometryAt = copy.time;
      paths[i].captureApproach.captureReady = {
        epoch: copy.time, etaSeconds: 0, ...conditions, propulsiveDeltaV: 0, resolutionSeconds: 0 };
    }
  }
  const formationInstances = new Map(), formationByPath = new Map();
  for (const [i, ship] of ships.entries()) if (ship.flight.mode === "formation") {
    paths[i].formation = { ...clone(ship.flight._formation), actualArrivalAt: null, arrivalResidual: null,
      slotAtArrival: Formation.target(ship.flight._formation, ship.flight._formation.arrivalAt,
        (id, at) => bodyPose(copy.bodies, id, at)) };
    const f = paths[i].formation, key = `${f.formationId}\0${f.startedAt}\0${(f.members || []).join("\x01")}`;
    let instance = formationInstances.get(key);
    if (!instance) formationInstances.set(key, instance = { lastArrival: -Infinity, paths: [] });
    instance.lastArrival = Math.max(instance.lastArrival, f.arrivalAt);
    instance.paths.push(paths[i]);
    formationByPath.set(paths[i], instance);
  }
  const pickupCursors = ships.map(s => s.captureReceipts?.length ?? 0);
  const lastGoals = ships.map(s => s.flight.mode === "sequence" ?
    s.flight.legs.findLastIndex(l => !ctx.timedFlight(l)) : -1);
  let forecastSteps = 0;
  while (copy.time < end - 1e-8 && copy.time < checkThrough) {
    if (++forecastSteps % 64 === 0) yield;
    ctx.dockTargets(copy);
    // Forecast refinement keeps its numerical budget when public planning limits change.
    const dt = Math.min(copy.ships.some(s => s.docking && s.docking.kind !== "rendezvous") ? .25 : Infinity,
      copy.mode === "tactical" && horizon <= Math.max(RULES.engagementHorizon,
        Math.min(copy.rules?.executionWindow ?? 180, 180)) ? 0.05 : Infinity,
      ctx.stepSize(copy, end - copy.time, ship => forecastContacts(ship).guidance));
    if (!Number.isFinite(dt) || dt <= 0 || copy.time + dt <= copy.time)
      throw ctx.commandError(ships.filter(s => assessedIds.has(s.id)).map(ship => {
        const legIndex = ship.flightProgress?.index ?? null;
        const leg = ship.flight.mode === "sequence" ? ship.flight.legs[legIndex ?? 0] : ship.flight;
        const groupIndex = command.groups?.findIndex(g => g.shipIds.includes(ship.id)) ?? -1;
        return { code: "FORECAST_NO_CLOCK_PROGRESS", shipId: ship.id, legIndex,
          path: `groups[${groupIndex}].flight${legIndex === null ? "" : `.legs[${legIndex}]`}`,
          goal: { mode: leg.mode, bodyId: leg.bodyId ?? null, condition: ship.flightProgress?.goal?.condition ?? null },
          residuals: ship.flightProgress?.goal ?? ctx.flightGoal(ship, leg, copy.bodies, copy.time, contacts, ctx.captureIntel(copy, ship).fix),
          best: ship.flightProgress?.bestGoal ?? null, predictedTime: copy.time,
          forecastHorizon: copy.time - w.time, requestedHorizon: horizon, time: copy.time, timestep: dt,
          category: "guidance-forecast",
          message: "Trajectory forecast clock stalled; no command was committed. This is not a physical impossibility result.",
          recovery: "Use preview_draft with a shorter horizon to isolate the failing leg. For relic work, try capture directly or an independent capture module mission alongside continuous orbit; report the ship/leg/time if the clock still stalls." };
      }));
    if (stationShips.length || storedRulesVersion(copy) >= 19) refreshFormationNavigation();
    if (!trace.clearanceOnly) for (let i = 0; i < ships.length; i++) {
      const step = beforeStep[i], ship = ships[i];
      step.time = copy.time; step.x = ship.x; step.y = ship.y; step.carryingRelic = ship.carryingRelic;
    }
    for (let i = 0; i < ships.length; i++) {
      const s = ships[i];
      if (!s.alive) continue;
      const fix = ctx.captureIntel(copy, s).fix;
      if (trace.mandatorySafety && safetyIds.has(s.id) && !paths[i].mandatorySafety) {
        const safetyHook = trace.forecastSurfaceSafety || ctx.Captains?.forecastSurfaceSafety;
        const safety = safetyHook ? safetyHook(copy, ctx.systemApi, s) : null;
        if (safety) paths[i].mandatorySafety = safety;
      }
      const crash = ctx.transitionShip(s, s, copy.time, copy.bodies, contacts, fix, true);
      if (crash) paths[i].points.push({ ...crash.before, time: copy.time },
        { time: copy.time, x: s.x, y: s.y, vx: s.vx, vy: s.vy, layer: s.layer, segment: s.layerSegment, mode: "crash-translate" });
      const phaseIndex = s.flight.mode === "sequence" ? s.flightProgress?.index ?? 0 : null;
      const phaseLeg = PatternFlight.waiting(s) || (phaseIndex === null ? s.flight : s.flight.legs[phaseIndex]);
      const from = { ...s }, force = forecastForce(s);
      const strike = paths[i].strikeForecast;
      if (strikeReview && phaseLeg?.mode === "strike" && strike?.legIndex === phaseIndex && strike.armedAt == null &&
          (phaseIndex === null || s.flightProgress?.index === phaseIndex))
        sampleStrikeLatch(s, strike);
      if (Space.layer(s) === 0 && phaseLeg?.arrivalAngle !== undefined)
        trackApproach(paths[i], s, phaseLeg, phaseIndex, copy, contacts, fix);
      const thrust = Math.hypot(force.x, force.y);
      const emissions = emissionSegments[i];
      let emission;
      if (emissions) {
        const mode = s.flightProgress?.status === "failed" || s.flightProgress?.status === "complete" &&
          !["orbit", "rendezvous", "waypoint", "station"].includes(phaseLeg?.mode) ? "coast" : phaseLeg?.mode ?? "coast";
        emission = emissions.at(-1);
        if (!emission || emission.legIndex !== phaseIndex || emission.mode !== mode ||
          (emission.thrustOnSeconds > 0) !== (thrust > 1e-12)) {
          emission = { legIndex: phaseIndex, mode, from: { time: copy.time, x: s.x, y: s.y, layer: Space.layer(s) },
            thrustOnSeconds: 0, thrustOffSeconds: 0, peakForce: 0 };
          emissions.push(emission);
        }
        emission[thrust > 1e-12 ? "thrustOnSeconds" : "thrustOffSeconds"] += dt;
        emission.peakForce = Math.max(emission.peakForce, thrust);
      }
      paths[i].propulsion.deltaV += mass(s) > 0 ? thrust / mass(s) * dt : 0;
      const fraction = Physical.overdriveFraction(Physical.driveThrottle(thrust, moduleCount(s, "drive")));
      paths[i].propulsion.peakAcceleration = Math.max(paths[i].propulsion.peakAcceleration || 0, mass(s) > 0 ? thrust / mass(s) : 0);
      heatSegments[i].push({ fraction, dt, legIndex: s.flightProgress?.index ?? null });
      if (thrust > 1e-12) paths[i].propulsion.lastBurnEnd = copy.time + dt;
      Object.assign(s, ctx.integrate(copy.bodies, s, copy.time, dt, force, mass(s)));
      if (emission) emission.through = { time: copy.time + dt, x: s.x, y: s.y, layer: Space.layer(s) };
      // Opt-in minimum public-surface clearance over each step's relative chord (surface-safety gating).
      const publicSurface = Space.layer(s) === 0;
      const strikeSurface = trace.strikeSurface && phaseIndex !== null && s.id === trace.strikeShipId && publicSurface ?
        trace.strikeSurface[phaseIndex < 2 ? 0 : phaseIndex === 2 ? 1 : 2] : undefined;
      if (trace.surfaceClearance && publicSurface) for (const b of copy.bodies) {
        if (!(b.radius > 0)) continue;
        const p = bodyPose(copy.bodies, b.id, copy.time), q = bodyPose(copy.bodies, b.id, copy.time + dt);
        const x = from.x - p.x, y = from.y - p.y, dx = s.x - q.x - x, dy = s.y - q.y - y;
        const f = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)));
        const km = Math.hypot(x + f * dx, y + f * dy) - b.radius - (s.radius ?? Plans.MODULE_PHYSICS.hull.radius);
        if (!paths[i].surfaceClearance || km < paths[i].surfaceClearance.km)
          paths[i].surfaceClearance = { km, at: copy.time + f * dt, bodyId: b.id };
        if (strikeSurface && (strikeSurface.km === undefined || km < strikeSurface.km)) {
          strikeSurface.km = km; strikeSurface.at = copy.time + f * dt; strikeSurface.bodyId = b.id;
        }
      }
      const hit = publicSurface ? ctx.firstSurfaceHit(copy.bodies, from, s, copy.time, dt,
        s.radius ?? Plans.MODULE_PHYSICS.hull.radius) : null;
      if (strikeSurface) strikeSurface.through = copy.time + (hit?.fraction ?? 1) * dt;
      if (hit) {
        const { body: b, fraction } = hit, impactAt = copy.time + dt * fraction;
        const consented = ctx.surfaceWaived(copy, s, b.id, copy.time);
        paths[i].collision = true; s.alive = false; s.impactBodyId = b.id;
        paths[i].failure = { code: consented ? "EXPECTED_SURFACE_LOSS" : "PREDICTED_SURFACE_IMPACT",
          ...(consented ? { blocking: false, mustSee: true } : {}), legIndex: s.flightProgress?.index ?? 0, time: impactAt, bodyId: b.id,
          category: "guidance-forecast", field: "trajectory.surfaceClearance",
          message: consented ? `Hull loss at ${b.name} (t=${impactAt.toFixed(2)}); route ends at impact.` :
            `The projected trajectory intersects ${b.name}'s surface before completing the plan.`,
          recovery: `This guidance forecast hits ${b.name}; it does not prove all approaches impossible. Preview an outward waypoint/burn or a different arrival angle before the body goal. Raising the target orbit alone does not clear an intervening body. A failed gate coasts unless you explicitly set onFailure to a later, previewed fallback leg.` };
        const p = bodyPose(copy.bodies, b.id, copy.time), q = bodyPose(copy.bodies, b.id, copy.time + dt);
        const x = from.x - p.x, y = from.y - p.y, dx = s.x - q.x - x, dy = s.y - q.y - y;
        const f = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)));
        Object.assign(paths[i].failure, { actual: Math.hypot(x + f * dx, y + f * dy) - b.radius -
          (s.radius ?? Plans.MODULE_PHYSICS.hull.radius), min: 0, unit: "km",
          residualBasis: "Minimum hull clearance on the forecast collision segment's relative straight chord.",
          targetBodyId: (s.flight.mode === "sequence" ? s.flight.legs[s.flightProgress?.index ?? 0] : s.flight).bodyId ?? null });
        const leg = s.flight.mode === "sequence" ? s.flight.legs[s.flightProgress?.index ?? 0] : s.flight;
        if (b.kind === "star" && ["translate", "orbit", "rendezvous", "waypoint", "capture"].includes(leg.mode)) {
          Object.assign(paths[i].failure, ctx.goalGuidanceDiagnostic(s, leg, impactAt,
            s.flightProgress?.startedAt ?? s.flight.startedAt ?? w.time));
          paths[i].failure.recovery = "Use an earlier or outer gateway departure, reduce incoming speed, add propulsion, or plot and preview another route.";
          const center = bodyPose(copy.bodies, b.id, copy.time), radius = Math.hypot(from.x - center.x, from.y - center.y);
          paths[i].failure.residuals = { surfaceClearance: radius - b.radius - (s.radius ?? Plans.MODULE_PHYSICS.hull.radius),
            inwardSpeed: -((from.vx - center.vx) * (from.x - center.x) + (from.vy - center.vy) * (from.y - center.y)) / Math.max(1, radius) };
        }
        if (SurfaceAvoidance.enabled(storedRulesVersion(copy))) {
          for (const k of ["x", "y", "vx", "vy"]) s[k] = from[k] + (s[k] - from[k]) * fraction;
          paths[i].points.push({ x: s.x, y: s.y, vx: s.vx, vy: s.vy, time: impactAt, layer: Space.layer(s),
            segment: s.layerSegment ?? 0, legIndex: paths[i].failure.legIndex, mode: leg.mode });
          paths[i].impact = { x: s.x, y: s.y, time: impactAt, layer: Space.layer(s), bodyId: b.id,
            legIndex: paths[i].failure.legIndex, mode: leg.mode };
          continue;
        }
      }
      const translation = ctx.transitionShip(s, from, copy.time + dt, copy.bodies, contacts, fix, false);
      if (translation) {
        paths[i].points.push({ ...translation.before, time: translation.time, legIndex: s.flightProgress?.index ?? null, mode: "translate" },
          { x: s.x, y: s.y, vx: s.vx, vy: s.vy, time: translation.time, layer: Space.layer(s), segment: s.layerSegment,
            legIndex: s.flightProgress?.index ?? null, mode: s.flight.mode });
      }
    }
    ctx.moveLooseCargo(copy, dt, captureContext.objectives);
    copy.time += dt; ctx.dockingStep(copy, dt);
    if (stationShips.length || storedRulesVersion(copy) >= 19) refreshFormationNavigation();
    const eventCursor = copy.events.length;
    const captureScratch = ctx.beginCapture(copy, captureContext, copy.time);
    ctx.prepareCapturePhysical(copy, captureScratch, captureContext, copy.time);
    ctx.finishCapture(copy, captureScratch, captureContext, copy.time);
    if (copy.patterns) {
      ctx.settlePatternDepartures(copy);
      ctx.updatePatternStations(copy);
    }
    for (const [i, s] of ships.entries()) {
      if (paths[i].impact) continue;
      const fix = ctx.captureIntel(copy, s).fix;
      const current = captureContext.secured ?
        PatternFlight.waiting(s) || (s.flight.mode === "sequence" ? s.flight.legs[s.flightProgress?.index ?? 0] : s.flight) :
        ctx.activeFlight(s, s.flight, copy.bodies, copy.time, contacts, fix, true);
      const guided = !captureContext.secured &&
        (current.mode === "strike" || current.mode === "intercept" && current.profile && current.profile !== "rendezvous");
      if (guided) {
        const intercept = Intercept;
        intercept.guide(s, current, copy.bodies, copy.time, forecastContacts(s).guidance, interceptContext);
        intercept.update(s, current, copy.time, forecastContacts(s).guidance, interceptContext);
        paths[i].intercept = trace.clearanceOnly ? s.interceptPlan : clone(s.interceptPlan);
        const execution = s.interceptPlan?.execution;
        if (current.mode === "strike" && execution?.terminalReason === "detonation-commanded" &&
            execution.complete && !Object.hasOwn(paths[i], "detonatedAt"))
          Object.defineProperty(paths[i], "detonatedAt", { value: execution.endedAt });
      }
      if (trace.clearanceOnly) continue;
      if (paths[i].docking) {
        const merged = copy.events.findLast(e => e.type === "groups-merged" && (e.shipId === s.id || e.rescuerId === s.id));
        paths[i].docking = s.docking ? clone(s.docking) : { ...paths[i].docking,
          ...(merged ? { status: "merged", dwell: RULES.dockDwell, completedAt: merged.time, targetId: merged.targetId } :
            s.friendlyArrival ? { status: s.localFleetId ? "local-fleet" : "matched", dwell: RULES.dockDwell,
              completedAt: s.friendlyArrival.completedAt, targetId: s.friendlyArrival.shipId } : {}) };
        const history = paths[i].dockingHistory, prior = history.at(-1);
        if (copy.time - prior.time >= 1 || prior.status !== paths[i].docking.status) {
          history.push({ time: copy.time, ...clone(paths[i].docking) });
          if (history.length > 512) {
            history.splice(1, 1);
            paths[i].dockingHistoryOmitted = (paths[i].dockingHistoryOmitted || 0) + 1;
          }
        }
      }
      paths[i].localFleetId = s.localFleetId ?? null;
      const approach = paths[i].captureApproach;
      if (approach) {
        if (captureContext.secured?.bodyId === approach.bodyId) {
          paths[i].milestones.securedAt ??= captureContext.secured.at;
          approach.secured = captureContext.secured;
        }
        const body = copy.bodies.find(b => b.id === approach.bodyId);
        const conditions = Commands.captureConditions(s, { ...body, ...bodyPose(copy.bodies, body.id, copy.time) }, ctx.rulesFor(copy));
        const arrival = { epoch: copy.time, etaSeconds: copy.time - w.time, ...conditions, resolutionSeconds: dt,
          propulsiveDeltaV: paths[i].propulsion.deltaV };
        const orbitTransition = s.flightProgress?.transitions?.find(t => ["orbit", "rendezvous"].includes(t.mode) &&
          s.flight.legs?.[t.index]?.bodyId === body.id);
        const orbitGoal = ctx.operationApproach(current, fix) || current;
        if (s.alive && !approach.orbitArrival && (orbitTransition ||
          ["orbit", "rendezvous"].includes(orbitGoal.mode) && orbitGoal.bodyId === body.id &&
          ctx.flightGoal(s, orbitGoal, copy.bodies, copy.time, contacts, fix).reached)) approach.orbitArrival = arrival;
        if (s.alive && conditions?.geometryMet) {
          paths[i].milestones.captureGeometryAt ??= copy.time;
          approach.captureReady ??= arrival;
        }
        const continuity = approach.continuity, met = s.alive && conditions?.geometryMet === true;
        if (met && !continuity.met) continuity.regainedAt = copy.time;
        if (!met && continuity.met) {
          continuity.lossCount++;
          continuity.firstLoss ||= { epoch: copy.time, ...conditions };
          continuity.regainedAt = null;
        }
        continuity.met = met;
        approach.final = conditions;
        approach.assessedThrough = copy.time;
      }
      if (guided) {
        if (current.mode === "strike") {
          const legIndex = s.flightProgress?.index ?? null;
          paths[i].strikeForecast ||= { legIndex, initial: strikeGate(s), startedAt: copy.time };
          if (paths[i].strikeForecast.legIndex === legIndex) {
            const execution = s.interceptPlan?.execution;
            const forecast = paths[i].strikeForecast;
            if (strikeReview && forecast.armedAt == null) sampleStrikeLatch(s, forecast);
            forecast.armedAt ??= execution?.arming?.armedAt ?? null;
            forecast.startedAt = execution?.arming?.startedAt ?? forecast.startedAt;
            forecast.estimatedPass = passOfForecast(execution) ?? forecast.estimatedPass ?? null;
            forecast.assessedThrough = copy.time;
            if (execution?.phase === "terminal" && !execution.trackWarning && Number.isFinite(execution.distance) &&
              (!execution.terminalReason || execution.endedAt === copy.time)) {
              forecast.rangeAssessedThrough = copy.time;
              const closer = !forecast.closestEstimate || execution.distance < forecast.closestEstimate.rangeKm;
              if (closer)
                forecast.closestEstimate = { at: copy.time, rangeKm: execution.distance,
                  observedAt: copy.time - execution.targetAge, ageSeconds: execution.targetAge,
                  resolutionSeconds: dt };
              const pass = execution.predictedPass;
              if (strikeReview && pass && (closer || !forecast.nominalPass))
                forecast.nominalPass = { at: pass.estimatedClosestApproachAt, evaluatedAt: copy.time,
                  missKm: pass.estimatedMiss, positionSigmaKm: execution.positionSigma, ageSeconds: execution.targetAge,
                  ...(pass.withheld !== undefined ? { authoredGates: pass.withheld ? "outside-limits" : "within-limits" } : {}) };
            }
            if (execution?.fuseWithheld && !paths[i].strikeForecast.firstWithheldPass)
              paths[i].strikeForecast.firstWithheldPass = ctx.estimatedPass(execution.fuseWithheld, execution);
          }
        }
      }
      if (s.extraction?.active) {
        paths[i].milestones.captureGeometryAt ??= copy.time;
        const blocked = knownContests.get(s.extraction.bodyId);
        if (blocked && (s.extraction.blockedByOpposing || s.extraction.status === "contested")) paths[i].captureBlocked = blocked;
      }
      for (let j = pickupCursors[i]; j < (s.captureReceipts?.length ?? 0); j++) {
        const { at, legIndex, moduleId, bodyId, cargoId, assumes } = s.captureReceipts[j];
        paths[i].milestones.pickupAt ??= at;
        (paths[i].milestones.pickups ||= []).push({ at, legIndex, moduleId,
          ...(assumes ? { assumes, targetId: bodyId ?? cargoId ?? "legacy" } : {}) });
      }
      pickupCursors[i] = s.captureReceipts?.length ?? 0;
      const point = sample(s), previous = paths[i].points.at(-1);
      if (s.id === trace.strikeShipId) trace.strikeSample(beforeStep[i], point, beforeStep[i].time, point.time);
      if (s.alive) lossStart(s, paths[i], point);
      let scored;
      for (let j = eventCursor; j < copy.events.length; j++)
        if (copy.events[j].type === "relic-extracted" && copy.events[j].shipId === s.id) {
          const { moduleId, assumes } = copy.events[j];
          (scored ||= []).push({ moduleId, conditional: !!assumes, ...(assumes ? { hypothetical: true, assumes } : {}) });
        }
      if (scored) {
        const from = beforeStep[i], dx = point.x - from.x, dy = point.y - from.y, a = dx * dx + dy * dy;
        const b = 2 * (from.x * dx + from.y * dy), c = from.x ** 2 + from.y ** 2 - RULES.outerRadius ** 2;
        const fraction = from.carryingRelic && c < 0 && a > 0 ? Math.max(0, Math.min(1, (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a))) : 1;
        const extraction = { time: from.time + fraction * dt, x: from.x + fraction * dx, y: from.y + fraction * dy,
          conditional: scored.some(cargo => cargo.conditional), resolutionSeconds: dt, cargoCount: scored.length, cargo: scored };
        if (!paths[i].extraction) paths[i].extraction = extraction;
        else (paths[i].laterExtractions ||= []).push(extraction);
      }
      if (point.time >= previous.time + Math.max(trace.sampleSeconds ?? 30, horizon / 350) || point.legIndex !== previous.legIndex ||
        point.mode !== previous.mode || copy.time >= end - 1e-8 || !s.alive) paths[i].points.push(point);
      paths[i].status = s.flightProgress?.status ?? "continuous";
      if (paths[i].formation) {
        const f = paths[i].formation;
        if (s.flightProgress?.arrivedAt !== undefined && f.actualArrivalAt === null) {
          f.actualArrivalAt = s.flightProgress.arrivedAt;
          f.arrivalResidual = clone(s.flightProgress.goal);
        }
        f.finalResidual = clone(s.flightProgress?.goal || null);
        const lastScheduled = formationByPath.get(paths[i]).lastArrival;
        if (copy.time >= lastScheduled && !f.poseAtLastScheduledArrival)
          f.poseAtLastScheduledArrival = { x: s.x, y: s.y, time: copy.time };
      }
      const legIndex = s.flight.mode === "sequence" ? s.flightProgress?.index ?? null : null;
      const leg = s.flight.mode === "sequence" ? s.flightProgress?.status === "running" ? s.flight.legs[legIndex] : null : s.flight;
      const prior = paths[i].approach, done = prior && (prior.insertionAt === null || prior.phase?.requested !== undefined && prior.phase.reachedAt === null) && prior.legIndex !== legIndex &&
        s.flightProgress?.transitions?.find(t => t.index === (prior.legIndex ?? 0));
      if (s.alive && Space.layer(s) === 0 && (done ? s.flight.mode === "sequence" : leg?.bodyId && BODY_GOAL_MODES.includes(leg.mode) &&
        (prior?.legIndex ?? legIndex) === legIndex)) trackApproach(paths[i], s, done ? s.flight.legs[prior.legIndex] : leg, done ? prior.legIndex : legIndex, copy, contacts, fix, done?.time);
      if (s.alive && Space.layer(s) === 0 && s.flight.mode === "sequence")
        for (const station of paths[i].stations || []) if (station.predictedAt === null) {
          const completed = s.flightProgress?.transitions?.find(t => t.index === station.legIndex);
          if (completed) trackApproach(paths[i], s, s.flight.legs[station.legIndex], station.legIndex, copy, contacts, fix, completed.time);
        }
      if (ctx.continuousGoalKind(s.flight)) {
        paths[i].goal = ctx.flightGoal(s, s.flight, copy.bodies, copy.time, contacts, fix);
        const approach = ctx.operationApproach(s.flight, fix);
        if (approach) {
          paths[i].operationGoal = paths[i].goal;
          paths[i].goal = { ...ctx.flightGoal(s, approach, copy.bodies, copy.time, contacts, fix),
            bodyApproach: true, condition: "body approach orbit; pickup or extraction remains conditional" };
        }
        if (paths[i].goal.reached) paths[i].goalReachedAt ??= copy.time;
        const g = paths[i].goal;
        // Forecast-only diagnostic for failure recovery; non-enumerable so previews are unchanged.
        if (Number.isFinite(g.positionError) && !(paths[i].closestGoal?.positionError <= g.positionError))
          Object.defineProperty(paths[i], "closestGoal", { value: { at: copy.time, positionError: g.positionError,
            velocityError: g.velocityError ?? null }, configurable: true, writable: true });
      }
      paths[i].transitions = clone(s.flightProgress?.transitions || []);
      paths[i].fallbacks = clone(s.flightProgress?.fallbacks || []);
      paths[i].failure ||= s.flightProgress?.failure ? clone(s.flightProgress.failure) : null;
      const failure = paths[i].failure;
      if ((failure?.code === "STRIKE_TERMINATED" && failure.terminalReason === "timeout" ||
          failure?.code === "GOAL_TIMEOUT" && s.flight.legs?.[failure.legIndex]?.terminalThrust === "if-needed") &&
          matchLaw(copy).warheadProximityPolicy === "physical-hull-v1")
        failure.blocking = false; // A frozen-evidence preview cannot resolve a physical hit before either deadline.
      paths[i].operationReadiness = ctx.operationReadiness(copy, s);
      if (paths[i].operationReadiness && captureContext.secured?.bodyId === paths[i].operationReadiness.bodyId)
        paths[i].operationReadiness.message = "Relic secured on site. Drill complete.";
      paths[i].propulsion.finalCoast = s.alive ? copy.time - (paths[i].propulsion.lastBurnEnd ?? w.time) : null;
    }
    if (captureContext.secured || ships.every(ship => !ship.alive)) break;
    if (stopAtGoals && ships.every((s, i) => {
      if (!assessedIds.has(s.id) || !s.alive) return true;
      if (s.flight.mode === "formation") return ["complete", "station-keeping", "failed"].includes(s.flightProgress?.status);
      if (s.flight.mode === "strike") return ["complete", "failed"].includes(s.flightProgress?.status);
      if (s.flight.mode === "sequence" && hasCaptureFlight(s.flight)) return s.flightProgress?.status !== "running";
      const kind = ctx.continuousGoalKind(s.flight);
      if (kind) return paths[i].goalReachedAt !== undefined &&
        (kind !== "arrival" || copy.time >= paths[i].goalReachedAt + 600);
      return lastGoals[i] < 0 || s.flightProgress?.status !== "running" || s.flightProgress.index > lastGoals[i];
    })) break;
  }
  for (const [i, ship] of ships.entries())
    if (!paths[i].impact && paths[i].points.at(-1).time < copy.time) paths[i].points.push(sample(ship));
  if (trace.clearanceOnly) for (const [i, ship] of ships.entries()) {
    paths[i].transitions = ship.flightProgress?.transitions;
    paths[i].fallbacks = ship.flightProgress?.fallbacks;
  }
  for (const path of paths) path.surfaceAssessment = {
    status: path.collision ? "impact" : path.points.some(p => (p.layer ?? 0) === 0) ?
      "clear-through-preview" : "no-layer-0-segment",
    from: w.time, through: path.collision ? path.failure.time : copy.time,
    method: "swept public-body chords; no enemy fire or obstacle-avoiding search",
  };
  if (trace.clearanceOnly) return { paths, requestedHorizon: horizon, start: w.time, end: copy.time, warnings: [],
    ...(captureContext.secured ? { stopReason: "skirmish-relic-secured", objectiveResult: captureContext.secured } : {}) };
  for (const path of paths) path.captainSafetyCoverage = {
    status: !trace.mandatorySafety ? "not-requested" : !safetyIds.has(path.id) ? "not-assessed" : "assessed",
    through: !trace.mandatorySafety || !safetyIds.has(path.id) ? null : Math.min(copy.time, path.failure?.time ?? Infinity),
  };
  for (const [i, ship] of ships.entries()) if (ship.flightProgress?.targetBindings?.length)
    paths[i].targetBindings = clone(ship.flightProgress.targetBindings);
  if (ctx.PlayState) {
    const exposureView = ctx.PlayState.commander({ time: w.time, own: w.ships.filter(s => s.side === side),
      contacts, bodies: w.bodies, rules: ctx.rulesFor(w) });
    for (const [i, ship] of ships.entries()) if (emissionSegments[i])
      paths[i].payloadEmissions = ctx.PlayState.payloadEmissionSummary({
        ...exposureView, own: [ship], contacts: ctx.receiverCombatContacts(ship, [], w.time),
      }, ship, emissionSegments[i],
        (id, time) => bodyPose(w.bodies, id, time));
    // Strike review reads the sampled route against the slot's own receiver, not the commander union.
    if (!trace.strikeShipId) for (const path of paths) path.exposure = ctx.PlayState.routeExposure(exposureView, path, 8,
      { requestedThrough: w.time + horizon });
  }
  for (const [i, ship] of ships.entries()) {
    const original = w.ships.find(s => s.id === ship.id), segments = heatSegments[i];
    const drives = (original?.inventory || []).filter(m => m.type === "drive" && m.hp > 0);
    if (!segments.some(g => g.fraction > 0) && !drives.some(m => m.heat > 0)) continue;
    const heats = drives.map(m => m.heat || 0), legs = [];
    for (let k = 0; k < segments.length; k++) if (k === segments.length - 1 || segments[k + 1].legIndex !== segments[k].legIndex) {
      const prefix = Physical.forecastHeat(heats, segments.slice(0, k + 1));
      legs.push({ legIndex: segments[k].legIndex, endHeat: Math.max(0, ...prefix.heat), peakHeat: prefix.peakHeat,
        burnoutProbability: prefix.burnoutProbability, expectedBurnouts: prefix.expectedBurnouts });
    }
    paths[i].heat = { ...Physical.forecastHeat(heats, segments), driveIds: drives.map(m => m.id), legs,
      condition: "Assumes no drive burns out; burnout probability is the planned heat path's risk." };
  }
  const formations = [];
  for (const [i, hull] of ships.entries()) {
    if (hull.patternDeparture) paths[i].departureGate = PatternFlight.goal(hull.patternDeparture);
    const station = hull.patternSlot?.station;
    if (station) paths[i].patternStation = { state: station.status, arrivedAt: station.arrivedAt ?? null,
      residual: { positionKm: station.positionError, velocityKmS: station.velocityError }, deadline: station.deadline,
      failure: station.failure ?? null };
  }
  for (const path of paths.filter(p => p.formation)) {
    const own = w.ships.find(s => s.id === path.id);
    path.encounters = Formation.encounters(path.points, contacts.filter(c => c.ownerId === path.id ||
      c.ownerId === undefined), RULES.engagementRange);
    path.fuel = { modeled: false, use: null, reason: "Drives have no propellant resource in these rules." };
    path.heat ||= { ...Physical.forecastHeat((own?.inventory || []).filter(m => m.type === "drive" && m.hp > 0)
      .map(m => m.heat || 0), heatSegments[paths.indexOf(path)]),
    condition: "Assumes no drive burnout; ordinary rated propulsion adds no emergency heat." };
    const { paths: members, lastArrival: lastAt } = formationByPath.get(path);
    if (path === members[0]) {
      const arrivals = members.map(p => p.formation.actualArrivalAt);
      const complete = arrivals.every(t => t !== null), planned = members.map(p => p.formation.arrivalAt);
      const slotPositions = members.map(p => Formation.target(p.formation, lastAt, (id, at) => bodyPose(w.bodies, id, at)));
      const spread = Math.max(0, ...slotPositions.flatMap(a => slotPositions.map(b => Math.hypot(a.x - b.x, a.y - b.y))));
      const poses = members.map(p => p.formation.poseAtLastScheduledArrival);
      const slowest = members.reduce((a, b) => a.formation.earliestAfter >= b.formation.earliestAfter ? a : b);
      const shipIds = members.map(p => p.id);
      formations.push({ id: path.formation.formationId, shipIds, startedAt: path.formation.startedAt,
        memberOrder: path.formation.members.filter(id => shipIds.includes(id)),
        slowestHull: slowest.id, constraint: slowest.formation.constraint,
        plannedArrivalSpreadSeconds: Math.max(...planned) - Math.min(...planned),
        actualArrivalSpreadSeconds: complete ? Math.max(...arrivals) - Math.min(...arrivals) : null,
        plannedSlotSpreadKm: spread, allArrived: complete,
        actualSpreadAtLastScheduledArrivalKm: poses.every(Boolean) ?
          Math.max(0, ...poses.flatMap(a => poses.map(b => Math.hypot(a.x - b.x, a.y - b.y)))) : null,
        maxArrivalPositionErrorKm: complete ? Math.max(...members.map(p => p.formation.arrivalResidual.positionError)) : null });
    }
  }
  const coordination = [];
  for (let i = 0; i < ships.length; i++) for (let j = i + 1; j < ships.length; j++) {
    const a = ships[i], b = ships[j], p = paths[i].points[0], q = paths[j].points[0], separation = Math.hypot(a.x - b.x, a.y - b.y);
    coordination.push({ shipIds: [a.id, b.id], initialSeparation: Math.hypot(p.x - q.x, p.y - q.y), finalSeparation: separation,
      finalRelativeSpeed: Math.hypot(a.vx - b.vx, a.vy - b.vy), laserDistance: RULES.engagementRange,
      withinLaserDistanceAtEnd: Space.sameLayer(a, b) && a.alive && b.alive && separation <= RULES.engagementRange });
  }
  // Planning-world own hulls after topology commands (split children included) for lane forecasts; not serialized.
  return Object.defineProperties({ paths, coordination, formations, requestedHorizon: horizon, forecastHorizon: copy.time - w.time,
    stopReason: captureContext.secured ? "skirmish-relic-secured" :
      end < w.time + horizon && copy.time >= end - 1e-8 ? "simulated-time-limit" : null,
    ...(captureContext.secured ? { objectiveResult: captureContext.secured } : {}),
    localFleets: ships.filter(s => s.localFleetId && s.alive).map(s => ({
    shipId: s.id, id: s.localFleetId, members: ships.filter(t => t.id !== s.id && t.localFleetId === s.localFleetId && t.alive)
      .map(t => LocalFleet.status(copy, s, t, RULES)) })), start: w.time, end: copy.time,
    warnings: [...(deferredSafety ? [{ code: "CAPTAIN_SAFETY_FORECAST_DEFERRED", blocking: false,
      message: "Fleet routes retain integrated gravity and surface clearance; optional captain-diversion searches assess at most eight selected hulls per call.",
      recovery: "Inspect each ship's captain-timeline or preview its route separately. Runtime captain safety remains active; a clear route does not certify its diversion or return." }] : []),
      ...paths.flatMap(p => (p.payloadEmissions?.rows || []).flatMap(r => r.exposureWarning ? [r.exposureWarning] : [])),
      ...paths.filter(p => SurfaceAvoidance.isImpact(p.failure?.code)).map(p => ({
      shipId: p.id, ...p.failure })),
      ...paths.filter(p => p.failure?.code === "STRIKE_TERMINATED" && p.failure.blocking === false ||
        ctx.conditionalStrikeTimeout(p)).map(ctx.physicalStrikeTimeoutWarning),
      ...paths.filter(p => p.points.some(q => Space.layer(q) > 0 &&
      Math.hypot(q.x, q.y) > RULES.outerRadius * Space.scale(Space.layer(q))))
      .map(p => ({ shipId: p.id, code: "FOLD_BOUNDARY_EXCURSION",
        message: "This path leaves the displayed fold-system boundary. That is not game over or proof a gateway is unreachable; consider steering margin or a different approach speed." })),
      ...paths.filter(p => p.captureBlocked).map(p => ({ shipId: p.id, bodyId: p.captureBlocked.bodyId,
        code: "CAPTURE_CONTESTED", reason: p.captureBlocked.reason,
        message: "Delivered local contest blocks pickup; opposing departure is unknown.",
        recovery: "Review local support or another site; only actual delivered operation changes can clear the contest." }))],
    assumes: "relic-present",
    assumptions: "Own current hardware and public orbital ephemerides only. Contacts use constant-velocity extrapolation; enemy manoeuvres and combat damage are unknown. Formation station forecasts assume current lead navigation at each forecast step; execution uses delayed delivered reports and its configured age limit, so results may differ. The targeted relic is assumed present and pickup uncontested unless delivered evidence indicates a contest. Extraction times interpolate sampled paths. Coordination is geometry only, not weapon readiness or line of sight." },
    { planningShips: { value: ships, enumerable: false }, rescueOwn: { value: rescueOwn, enumerable: false },
      transferOwn: { value: transferOwn, enumerable: false } });
}
function preview(w, side, command, options = {}) {
  return ctx.finishPlanning(previewWork(w, side, command, options));
}
function editsCapture(w, ship, group) {
  if (!group?.moduleMissions || !ship) return false;
  const order = ctx.installedCaptureOrder(ship);
  return ship.inventory.some(module => {
    if (module.type !== "capture" || !Object.hasOwn(group.moduleMissions, module.id)) return false;
    const task = group.moduleMissions[module.id];
    if (task !== null)
      return !ctx.explicitCaptureState(module.captureState) || !ctx.sameCaptureMission(module.captureState.flight, task);
    return !!module.captureState?.flight || spectral(w) && order?.mode === "capture" &&
      (!order.moduleId || order.moduleId === module.id) && !ctx.captureCancelled(ship, module.id);
  });
}
function clearancePlan(w, side, command, topology, flightEdits = ctx.flightGroups(w, side, command)) {
  const groups = command.groups ?? [], authored = new Map(), own = w.ships.filter(ship => ship.side === side && ship.alive);
  for (const group of groups) for (const id of group.shipIds) authored.set(id, group);
  const ids = new Set(topology);
  ids.delete(undefined);
  if (w.forecastContinuationId) ids.add(w.forecastContinuationId);
  const rollout = (command.duration ?? w.forecastRolloutWindow ?? ctx.commandLimits(w, side).defaultDuration) *
    (command.continueWindows ?? 1);
  const cap = ctx.rulesFor(w).maxFlightHorizon, windows = new Map();
  let horizon = 0, canEnterSurfaceLayer = false;
  const inspect = (id, ship, group) => {
    const flightEdit = flightEdits.get(group), newFlight = flightEdit && !flightEdit.continues;
    const standing = continuingGuidance(ship, { includeWork: false });
    const flight = newFlight ? ctx.normalizeFlight(group.flight, Space.layer(ship)) : standing.flight;
    const progress = !newFlight && standing.progress;
    if (newFlight || editsCapture(w, ship, group)) ids.add(id);
    const surface = Space.layer(ship) === 0 || (flight?.mode === "sequence" ? flight.legs : [flight])
      .some(leg => leg?.toLayer === 0 && ["translate", "crash-translate"].includes(leg.mode));
    canEnterSurfaceLayer ||= surface;
    let remaining = 0;
    if (flight?.mode === "sequence" && !["complete", "failed"].includes(progress?.status)) {
      const first = progress?.index ?? 0, legs = flight.legs;
      for (let i = first; i < legs.length; i++) {
        const duration = legs[i].duration ?? legs[i].timeout ?? 0;
        remaining += i === first && Number.isFinite(progress?.startedAt) ?
          Math.max(0, duration - Math.max(0, w.time - progress.startedAt)) : duration;
      }
    }
    const span = Math.min(cap, Math.max(rollout, remaining));
    windows.set(id, { span, end: Math.min(w.time + span, ctx.timeLimitFor(w) ?? Infinity), surface });
    if (surface) horizon = Math.max(horizon, span);
  };
  for (const ship of own) {
    inspect(ship.id, ship, authored.get(ship.id));
  }
  if (!own.length) return null;
  return { ids, own, canEnterSurfaceLayer, horizon, windows };
}
const hasCaptureFlight = flight => flight?.mode === "capture" ||
  flight?.mode === "sequence" && flight.legs.some(leg => leg.mode === "capture");
function* assessClearanceWork(w, side, command, flightEdits, patternStages, admissionOnly = false) {
  command = Commands.normalizeHold(command);
  let effective = w, topology;
  if (command.reconfigure?.length) {
    ({ world: effective, topology } = yield* ctx.planningProjectionWork(w, side, command, { captureKnowledge: true }));
    for (const op of command.reconfigure)
      topology.push(op.shipId, op.targetId ?? w.ships.find(ship => ship.id === op.shipId)?.docking?.targetId);
  }
  const effectiveCommand = flightEdits && !topology ? command : ctx.resolveCommandContacts(effective, side, command).command;
  const plan = clearancePlan(effective, side, effectiveCommand, topology,
    effectiveCommand === command ? flightEdits : undefined);
  if (!plan) return null;
  const { horizon, ids, windows } = plan;
  if (!plan.canEnterSurfaceLayer || !w.bodies?.length) {
    return { paths: plan.own.map(({ id }) => ({ id, surfaceAssessment: {
      status: plan.canEnterSurfaceLayer ? "clear-through-preview" : "no-layer-0-segment",
      from: w.time, through: windows.get(id).end, windowEnd: windows.get(id).end,
      method: "No reachable public surface in the effective rollout.",
    } })), warnings: [], clearanceIssues: [] };
  }
  const clearanceThrough = admissionOnly ? Math.max(w.time, ...[...ids].map(id => {
    const window = windows.get(id);
    return window?.surface ? window.end : w.time;
  })) : undefined;
  const forecast = yield* projectFlight(w, side, command, horizon, false, null,
    { clearanceOnly: true, clearanceThrough, flightEdits, patternStages });
  const issues = [];
  for (const path of forecast.paths) {
    const window = windows.get(path.id);
    path.surfaceAssessment = clippedSurfaceAssessment(path, forecast, window);
    if (!path.surfaceAssessment.hazard) continue;
    forecast.warnings.push({ ...path.failure, shipId: path.id, assumes: "relic-present" });
    if (ids.has(path.id) && path.failure.code !== "EXPECTED_SURFACE_LOSS") issues.push(clearanceIssue(command, path, window, forecast.start));
  }
  Object.defineProperty(forecast, "clearanceIssues", { value: issues });
  return forecast;
}
function assessClearance(w, side, command) {
  w = ctx.planningProjection(w, side).world;
  return ctx.finishPlanning(assessClearanceWork(w, side, Commands.normalizeHold(command)));
}
function rolloutHazard(w, side, command, shipId) {
  return rolloutHazardFor(assessClearance(w, side, command), shipId);
}
function rolloutHazardFor(assessment, shipId) {
  const path = assessment?.paths.find(path => path.id === shipId);
  if (!path) return { status: "unavailable", reason: "no-forecast-path" };
  const { through, hazard, windowEnd } = path.surfaceAssessment;
  if (hazard) return { status: "impact", time: hazard.time, bodyId: hazard.bodyId, windowEnd };
  return { status: "clear", through };
}
function rehearseClearance(w, side, command, shipId) {
  const assessmentOut = {};
  let rejectionCodes;
  try { ctx.validateCommands(w, side, command, { assessmentOut, combatWarnings: false, watchAdmission: true }); }
  catch (error) {
    if (error.code !== "INVALID_COMMAND") throw error;
    rejectionCodes = [...new Set(error.issues.map(issue => issue.code))].sort();
  }
  const clearance = !assessmentOut.surface && rejectionCodes?.length ?
    { status: "unavailable", reason: rejectionCodes[0] } : rolloutHazardFor(assessmentOut.surface, shipId);
  return { clearance, assumes: "relic-present", ...(rejectionCodes?.length && { rejectionCodes }) };
}
function* validationFlight(w, side, command, horizon, ids, trace = {}) {
  return yield* projectFlight(w, side, command, horizon, true, ids, trace);
}
function clearanceIssue(command, path, window, startEpoch) {
  const shipId = path.id, { legIndex, time } = path.failure;
  const groupIndex = (command.groups ?? []).findIndex(group => group.shipIds.includes(shipId));
  const group = command.groups?.[groupIndex], flight = group?.flight;
  const issue = { ...path.failure, shipId, predictedTime: time, forecastHorizon: window.span, forecastThrough: window.end,
    assumes: "relic-present",
    path: groupIndex < 0 ? "reconfigure" : `groups[${groupIndex}].${flight ?
      `flight${flight.mode === "sequence" && legIndex != null ? `.legs[${legIndex}]` : ""}` : "moduleMissions"}` };
  if (flight?.mode === "strike") return Commands.standaloneStrikeImpactDiagnostics(issue, startEpoch);
  const strike = flight?.mode === "sequence" && flight.legs.slice(legIndex).some(row => row.mode === "strike");
  return { ...issue,
    recovery: (strike ? "Shorten or redirect the boost, start terminal steering earlier, or stage beside the blocking body's limb. " : "") +
      (flight?.mode === "sequence" ? "If an earlier gate fails, set onFailure to a later, previewed fallback leg. " : "") +
      "Plot an outward or tangential route that clears the body. This forecast does not prove that every approach is impossible." };
}
function enforceClearance(forecast) {
  if (forecast.clearanceIssues.length) throw ctx.commandError(forecast.clearanceIssues);
}
function clippedSurfaceAssessment(path, forecast, { end, surface }) {
  // A modeled detonation ends exposure; the plot can retain a conditional ballistic tail.
  const impact = SurfaceAvoidance.isImpact(path.failure?.code) ? path.failure : null;
  const hazard = impact && impact.time <= end && !(impact.time > path.detonatedAt) ?
    { time: impact.time, bodyId: impact.bodyId } : null;
  const exposed = surface && path.points.some(point => point.time <= end && point.layer === 0);
  return { ...path.surfaceAssessment, windowEnd: end,
    status: hazard ? "impact" : exposed ? "clear-through-preview" : "no-layer-0-segment",
    through: hazard?.time ?? (surface ? Math.min(forecast.end, end, path.detonatedAt ?? Infinity) : end),
    ...(forecast.objectiveResult ? { terminalCondition: forecast.objectiveResult } : {}),
    ...(hazard && { hazard }) };
}
function previewAsync(w, side, command, options = {}) {
  return ctx.finishPlanningAsync(previewWork(w, side, command, options));
}
function* ballisticAimWork(w, side, request, adapter) {
  const reject = (code, path, message, recovery, limits) => {
    throw ctx.commandError([{ code, path, shipId: request?.shipId, message, recovery, ...(limits ? { limits } : {}) }]);
  };
  try { Commands.validate(request, Commands.ballisticAim, "ballisticAim"); }
  catch (error) { reject("BALLISTIC_AIM_SCHEMA", "ballisticAim", error.message, "Use ballistic_aim's finite typed fields."); }
  const ship = w.ships.find(s => s.id === request.shipId && s.side === side && s.alive);
  if (w.phase !== "planning" || !ship || Space.layer(ship) !== 0)
    reject("BALLISTIC_AIM_CONTEXT", "shipId", "Choose a surviving own layer-0 hull at an ordinary planning boundary.",
      "Use situation's current own hull IDs; translate before plotting this public-body approach.");
  if (!!request.bodyId === !!request.point || (request.arriveAt !== undefined) === (request.coastSeconds !== undefined))
    reject("BALLISTIC_AIM_TARGET", "ballisticAim", "Choose bodyId OR point, and arriveAt OR coastSeconds.",
      "Use one public body and one arrival clock, without a contact prerequisite.");
  const body = request.bodyId && w.bodies.find(b => b.id === request.bodyId);
  if (request.bodyId && !body)
    reject("UNKNOWN_BODY", "bodyId", "Unknown public body.", "Use observation.bodies IDs.");
  const consentRules = SurfaceAvoidance.enabled(storedRulesVersion(w));
  if (request.impactBodyId !== undefined) {
    if (!consentRules) reject("IMPACT_SCOPE_DENIED", "impactBodyId", "Impact consent requires v21.", "Omit impactBodyId.");
    if (!w.bodies.some(b => b.id === request.impactBodyId))
      reject("IMPACT_BODY_UNKNOWN", "impactBodyId", "Unknown public impact body.", "Use observation.bodies IDs.");
  }
  const burn = request.burnSeconds ?? 20, horizon = request.arriveAt !== undefined ?
    request.arriveAt - w.time : burn + request.coastSeconds, arriveAt = w.time + horizon;
  if (!(horizon > burn && horizon <= 3600) || Math.abs(burn * 20 - Math.round(burn * 20)) > 1e-6 ||
      Math.abs(horizon * 20 - Math.round(horizon * 20)) > 1e-6 || arriveAt > (ctx.timeLimitFor(w) ?? Infinity))
    reject("BALLISTIC_AIM_CLOCK", "arriveAt", "Arrival must follow the boost, within 3600s and the match limit, on 0.05s clocks.",
      "Choose a future arrival after burnSeconds; round durations to 0.05s.", { horizonSeconds: 3600, timeResolutionSeconds: .05 });
  const rated = acceleration(ship), maxA = rated * (request.maxPower ?? 1);
  if (!(rated > 0)) reject("BALLISTIC_AIM_PROPULSION", "shipId", "No live rated propulsion.",
    "Choose a powered own hull or transfer a live drive before plotting a boost.");
  const goal = body ? bodyPose(w.bodies, body.id, arriveAt) : request.point;
  const offsetBearing = request.offsetBearingRad ?? Math.atan2(goal.y - ship.y, goal.x - ship.x) + Math.PI / 2;
  const offset = body ? body.radius + (request.offsetKm ?? 1000) : 0;
  const target = { x: goal.x + offset * Math.cos(offsetBearing), y: goal.y + offset * Math.sin(offsetBearing) };
  const hullRadius = ship.radius ?? Physical.radius(ship.inventory), hullMass = mass(ship);
  const tolerance = request.toleranceKm ?? 1, margin = request.minClearanceKm ?? .1;
  const clamp = vector => {
    const n = Math.hypot(vector.x, vector.y), scale = n > maxA && n > 0 ? maxA / n : 1;
    return { x: vector.x * scale, y: vector.y * scale };
  };
  let trials = 0, steps = 0;
  function* trial(vector, sample) {
    trials++;
    let state = { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, layer: 0 }, time = w.time;
    let closest = null, clearance = null, impact = null;
    while (time < arriveAt - 1e-8) {
      if (++steps % 64 === 0) yield;
      const powered = time < w.time + burn - 1e-8;
      const dt = Math.min(.25, arriveAt - time, powered ? w.time + burn - time : Infinity);
      const next = ctx.integrate(w.bodies, state, time, dt, powered ?
        { x: vector.x * hullMass, y: vector.y * hullMass } : { x: 0, y: 0 }, hullMass);
      for (const surface of w.bodies) {
        const p = bodyPose(w.bodies, surface.id, time), q = bodyPose(w.bodies, surface.id, time + dt);
        const rx = state.x - p.x, ry = state.y - p.y;
        const dx = next.x - q.x - rx, dy = next.y - q.y - ry, d2 = dx * dx + dy * dy;
        const fraction = d2 > 0 ? Math.max(0, Math.min(1, -(rx * dx + ry * dy) / d2)) : 0;
        const distance = Math.hypot(rx + dx * fraction, ry + dy * fraction), at = time + fraction * dt;
        const gap = distance - surface.radius - hullRadius;
        if (!clearance || gap < clearance.km) clearance = { bodyId: surface.id, km: gap, at };
        if (surface.id === body?.id && (!closest || distance < closest.centreKm))
          closest = { bodyId: surface.id, centreKm: distance, surfaceKm: distance - surface.radius, at };
        if (!consentRules) {
          const hit = Combat.sweptCircle(state, next, p, q, surface.radius + hullRadius + margin);
          if (hit !== null && (!impact || time + hit * dt < impact.at)) impact = { bodyId: surface.id, at: time + hit * dt };
        }
      }
      if (consentRules) {
        const hit = ctx.firstSurfaceHit(w.bodies, state, next, time, dt, hullRadius);
        if (hit) {
          impact = { bodyId: hit.body.id, at: time + hit.fraction * dt, legIndex: powered ? 0 : 1 };
          for (const k of ["x", "y", "vx", "vy"]) next[k] = state[k] + (next[k] - state[k]) * hit.fraction;
          sample?.(state, next, time, impact.at);
          state = next;
          break;
        }
      }
      sample?.(state, next, time, time + dt);
      state = next; time += dt;
    }
    return { endpoint: state, residual: { x: state.x - target.x, y: state.y - target.y },
      arrivalMissKm: Math.hypot(state.x - target.x, state.y - target.y), closestApproach: closest,
      surfaceClearance: clearance, impact };
  }
  const lever = burn * (horizon - burn / 2);
  const waived = impact => !!impact && consentRules &&
    ((adapter?.clearanceOverride ?? ship.systems.surfaceAvoidance) === false || request.impactBodyId === impact.bodyId ||
      adapter?.surfaceConsent?.legIndex === impact.legIndex && adapter.surfaceConsent.bodyId === impact.bodyId);
  let vector = clamp({ x: (target.x - ship.x - ship.vx * horizon) / lever,
    y: (target.y - ship.y - ship.vy * horizon) / lever }), result, iterations = 0;
  for (; iterations < 6; iterations++) {
    result = yield* trial(vector);
    if (result.arrivalMissKm <= tolerance || waived(result.impact)) break;
    const epsilon = Math.max(1e-5, rated * .001), ex = vector.x >= 0 ? -epsilon : epsilon,
      ey = vector.y >= 0 ? -epsilon : epsilon;
    const px = yield* trial(clamp({ x: vector.x + ex, y: vector.y }));
    const py = yield* trial(clamp({ x: vector.x, y: vector.y + ey }));
    const a = (px.residual.x - result.residual.x) / ex, b = (py.residual.x - result.residual.x) / ey,
      c = (px.residual.y - result.residual.y) / ex, d = (py.residual.y - result.residual.y) / ey, determinant = a * d - b * c;
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-9) break;
    vector = clamp({ x: vector.x - (d * result.residual.x - b * result.residual.y) / determinant,
      y: vector.y - (a * result.residual.y - c * result.residual.x) / determinant });
  }
  result = yield* trial(vector, adapter?.sample);
  const solved = result.arrivalMissKm <= tolerance && !result.impact && (!consentRules || !(result.surfaceClearance?.km < margin));
  const expectedLoss = waived(result.impact);
  const boost = { mode: "burn", heading: Math.atan2(vector.y, vector.x),
    power: Math.min(request.maxPower ?? 1, Math.hypot(vector.x, vector.y) / rated), duration: burn };
  const coast = { mode: "coast", duration: horizon - burn };
  if (expectedLoss && request.impactBodyId === result.impact.bodyId)
    (result.impact.legIndex === 0 ? boost : coast).impactBodyId = request.impactBodyId;
  return { status: solved ? "solved" : expectedLoss ? "expected-surface-loss" : result.impact ? "surface-blocked" : "no-solution-in-search", shipId: ship.id,
    start: w.time, arriveAt, target: { bodyId: body?.id ?? null, ...target,
      ...(body ? { offsetAboveSurfaceKm: request.offsetKm ?? 1000, offsetBearingRad: offsetBearing } : {}) },
    ...(solved || expectedLoss ? { proposal: { boost, coast } } : { candidate: { boost } }),
    ...(expectedLoss ? { warning: { code: "EXPECTED_SURFACE_LOSS", blocking: false, mustSee: true,
      shipId: ship.id, ...result.impact, time: result.impact.at } } : {}),
    ...result, resolutionSeconds: .25, search: { trials, iterations, maxIterations: 6, maxPower: request.maxPower ?? 1 },
    ...(solved ? {} : { recovery: result.impact ?
      "Increase the public-body standoff or change offsetBearingRad/arrival; this finite single-boost search does not route around surfaces." :
      "Change arrival time, increase burnSeconds (up to120), or stage closer. This bounded search is not proof of physical impossibility." }),
    scope: "Own current hardware and public gravity/ephemerides; rated constant-heading boost then zero-thrust coast only through arriveAt. Clearance includes hull radius. No enemy/contact prerequisite, future detection or post-arrival safety proof. Preview any continuation before sealing; plotting issues no orders." };
}
function ballisticAim(w, side, request) { return ctx.finishPlanning(ballisticAimWork(w, side, request)); }
function ballisticAimAsync(w, side, request) { return ctx.finishPlanningAsync(ballisticAimWork(w, side, request)); }
function quickTerminalQualification(flight, strike, failure, effectRadiusKm) {
  const limits = Intercept.strikeArmingGate(flight);
  const first = strike?.initial, armedAt = strike?.armedAt;
  const pass = strike?.estimatedPass, hasPass = Number.isFinite(pass?.estimatedClosestApproachAt) &&
    Number.isFinite(pass?.estimatedMissKm);
  return {
    armingGate: { ...limits, firstSample: first ? { at: first.at,
      rangeKm: first.arming.rangeKm, ageSeconds: first.evidence.ageSeconds } : null },
    latch: { status: Number.isFinite(armedAt) ? "forecast-latched" : strike ? "not-observed-through-preview" : "not-assessed",
      at: armedAt ?? null, assessedThrough: strike?.assessedThrough ?? first?.at ?? null },
    cvPass: { effectRadiusKm, status: !hasPass ? "not-assessed" :
      !Number.isFinite(pass.positionSigmaKm) ? "uncertainty-unavailable" :
        pass.positionSigmaKm > effectRadiusKm ? "sigma-exceeds-effect-radius" : "sigma-within-effect-radius",
      ...(hasPass ? { nominal: pass.estimatedMissKm <= effectRadiusKm ? "within-effect-radius" : "outside-effect-radius" } : {}) },
    fallback: failure ? { status: "recorded", code: failure.code, condition: failure.condition ?? failure.goal?.condition ?? null,
      ...(failure.terminalReason ? { terminalReason: failure.terminalReason } : {}) } : { status: "no-observed-cause" },
  };
}
function* strikeRouteWork(w, side, shipId, flight, systems, horizon, marks, exitSpec, reviewDefensiveExposure) {
  const omitShips = new Set(w.ships.filter(s => s.id !== shipId).map(s => s.id));
  // The route-wide minimum can hide a tight approach or exit. Reuse its chord samples for the decision review.
  const strikeSurface = exitSpec ? [{}, {}, {}] : undefined;
  const result = yield* projectFlight(w, side, { groups: [{ shipIds: [shipId], flight, systems }] },
    horizon, false, new Set([shipId]), { omitShips, strikeShipId: shipId, strikeSample: marks.look,
      surfaceClearance: true, strikeSurface, mandatorySafety: false, patternStages: [] });
  const warning = result.warnings.find(row => row.code === "EXPECTED_SURFACE_LOSS");
  const path = result.paths.find(p => p.id === shipId), execution = path?.intercept?.execution;
  const terminalAt = w.time + flight.legs[0].duration + flight.legs[1].duration;
  const failure = path?.failure, fallback = path?.fallbacks?.find(row => row.fromLeg === 2);
  const strike = path?.strikeForecast, pass = strike?.estimatedPass;
  const clearance = path?.surfaceClearance, surfaceThrough = path?.surfaceAssessment.through;
  const routeIssue = row => ({ code: row.code, time: row.time, bodyId: row.bodyId, legIndex: row.legIndex,
    message: row.message, recovery: row.recovery });
  let exit, terminalFailure = failure;
  if (exitSpec) {
    const startedAt = fallback?.at ?? path?.transitions?.find(row => row.index === 2)?.time;
    // Keep the default coast's old horizon; an authored exit must cover all legs from actual entry.
    const requiredThrough = exitSpec.authored && startedAt !== undefined ? startedAt + exitSpec.seconds : w.time + horizon;
    const through = Math.min(surfaceThrough ?? result.end, requiredThrough);
    const exitFailure = failure?.legIndex >= 3;
    if (exitFailure) terminalFailure = undefined;
    const blocked = exitFailure && failure.time <= requiredThrough + 1e-8;
    const status = blocked ? "blocked" : startedAt === undefined ? "not-reached" :
      through < requiredThrough - 1e-8 ? "unverified" : "clear-through-preview";
    const issue = blocked ? routeIssue(failure) :
      exitSpec.authored && !terminalFailure && status !== "clear-through-preview" ? {
        code: "STRIKE_EXIT_UNVERIFIED", path: "overrides.fallbackLegs", legIndex: 3, time: through,
        message: "The forecast did not cover every authored fallback leg.",
        recovery: "Shorten the fallback or plan an earlier gate; preview the whole exit again.",
      } : undefined;
    exit = { status,
    ...(startedAt === undefined ? {} : { startedAt }), through, requiredThrough, ...(issue ? { issue } : {}) };
    if (!exitSpec.authored && issue?.legIndex === 3 && issue.code === "PREDICTED_SURFACE_IMPACT") {
      // Leg changes already retain the exact forecast boundary; never use a nearby trajectory point.
      const point = path.points.find(p => p.time === startedAt && p.legIndex === 3 && p.mode === "coast" && p.layer === 0);
      const body = w.bodies.find(b => b.id === issue.bodyId);
      if (point && body) {
        const pose = bodyPose(w.bodies, body.id, startedAt);
        const x = point.x - pose.x, y = point.y - pose.y, r = Math.hypot(x, y);
        const ship = w.ships.find(s => s.id === shipId && s.side === side);
        exit.retryState = { outwardHeadingRad: Math.atan2(y, x),
          clearanceKm: r - body.radius - (ship.radius ?? Plans.MODULE_PHYSICS.hull.radius),
          radialSpeedKmS: ((point.vx - pose.vx) * x + (point.vy - pose.vy) * y) / r };
      }
    }
  }
  const terminal = { through: exit ? exit.startedAt ?? terminalFailure?.time ?? exit.through : result.end,
    status: warning ? "expected-surface-loss" :
      terminalFailure ? terminalFailure.code === "GOAL_TIMEOUT" ||
        terminalFailure.terminalReason === "timeout" ? "predicted-timeout" : "route-failure" :
      fallback ? exitSpec?.authored ? "authored-fallback" : "coast-fallback" :
      execution?.complete ? "estimated-pass" : result.end >= terminalAt && execution ? "conditional" : "not-reached",
    ...(Number.isFinite(strike?.startedAt) ? { startedAt: strike.startedAt } : {}),
    ...(Number.isFinite(strike?.armedAt) ? { armedAt: strike.armedAt } : {}),
    ...(Number.isFinite(pass?.estimatedClosestApproachAt) && Number.isFinite(pass.estimatedMissKm) ?
      { estimatedPass: { at: pass.estimatedClosestApproachAt, missKm: pass.estimatedMissKm,
        positionSigmaKm: pass.positionSigmaKm, ageSeconds: pass.trackAgeSeconds } } : {}),
    ...(fallback ? { fallbackAt: fallback.at, fallbackCause: fallback.failure.code } : {}),
    ...(exitSpec ? { qualification: quickTerminalQualification(flight.legs[2], strike, fallback?.failure,
      w.engagement?.config?.blastRadius ?? SENSOR.blastRadius) } : {}),
    ...(terminalFailure ? { issue: routeIssue(terminalFailure) } : {}) };
  let defensiveExposure;
  if (reviewDefensiveExposure && path) {
    const ship = w.ships.find(s => s.side === side && s.id === shipId);
    const contacts = Fleet.receiverContacts(ship);
    defensiveExposure = ctx.PlayState.strikeDefensiveExposure(
      { time: w.time, rules: ctx.rulesFor(w), own: [ship], contacts }, path, terminal, marks.result.gate);
  }
  return { terminal, exit, warning, defensiveExposure, strikeSurface,
    impact: result.warnings.find(row => SurfaceAvoidance.isImpact(row.code)),
    ...(clearance?.at <= surfaceThrough ? { surfaceClearance: { ...clearance,
      through: surfaceThrough, basis: "route-forecast" } } : {}) };
}
function solveStrikeAsync(w, side, plan, slot, signal) {
  const work = ctx.StrikePlans.solve(w, ctx.systemApi, side, plan, slot);
  return ctx.finishPlanningAsync((function* () {
    for (;;) {
      if (signal?.aborted) throw Object.assign(new Error("Strike forecast cancelled."), { code: "PLANNING_CANCELLED", status: 409 });
      const step = work.next();
      if (step.done) return step.value;
      yield;
    }
  })());
}
function emergencyAvailable(w) { return ctx.rulesFor(w).version >= 15; }
function* propulsionLossForecast(w, side, path, request, requestedThrough) {
  const start = path.propulsionLossStart;
  if (!start) return { status: "not-forecast", shipId: path.id, legIndex: request.legIndex ?? null,
    reason: "Selected leg start was not forecast at or after this boundary; it is past, failed or unreached.",
    recovery: "Choose a reached leg, omit legIndex for loss now, or extend the route preview horizon." };
  const end = Math.min(requestedThrough, ctx.timeLimitFor(w) ?? Infinity),
    points = [{ time: start.time, x: start.x, y: start.y, vx: start.vx, vy: start.vy,
      layer: start.layer, segment: start.segment, legIndex: start.legIndex, mode: "coast", power: 0, emergencyPower: false }];
  let state = points[0], time = start.time, impact = null, crossing = null, steps = 0;
  const bodies = start.layer === 0 ? w.bodies : [], edge = ctx.rulesFor(w).outerRadius * Space.scale(start.layer);
  const potential = bodies.reduce((sum, body) => {
    const pose = bodyPose(w.bodies, body.id, time);
    return sum + body.mu / Math.max(body.radius, Math.hypot(state.x - pose.x, state.y - pose.y));
  }, 0);
  const outbound = state.x * state.vx + state.y * state.vy > 0;
  const unbound = start.layer === 0 ? (state.vx ** 2 + state.vy ** 2) / 2 >= potential : null;
  const sampleEvery = Math.max(.25, (end - time) / 350);
  while (time < end - 1e-8 && !impact && !crossing) {
    if (++steps % 64 === 0) yield;
    let dt = Math.min(.25, end - time);
    for (const body of bodies) {
      const pose = bodyPose(w.bodies, body.id, time), distance = Math.hypot(state.x - pose.x, state.y - pose.y);
      if (distance <= body.radius + start.radius) { impact = { bodyId: body.id, at: time, resolutionSeconds: 0 }; break; }
      dt = Math.min(dt, .05 * distance / Math.max(.001, Math.hypot(state.vx - pose.vx, state.vy - pose.vy)),
        body.mu > 0 ? .05 * Math.sqrt(distance ** 3 / body.mu) : Infinity);
    }
    if (impact) break;
    if (!(dt > 0) || time + dt <= time) throw ctx.commandError([{
      code: "PREVIEW_PROPULSION_LOSS_CLOCK", path: "propulsionLoss",
      message: "The conditional coast forecast cannot advance its numerical clock.",
      recovery: "Use a shorter horizon and report the selected ship/leg; this is not proof of a safe or impossible coast." }]);
    const next = { ...state, ...ctx.integrate(w.bodies, state, time, dt), time: time + dt };
    let hit = null;
    for (const body of bodies) {
      const fraction = Combat.sweptCircle(state, next, bodyPose(w.bodies, body.id, time),
        bodyPose(w.bodies, body.id, time + dt), body.radius + start.radius);
      if (fraction !== null && (!hit || fraction < hit.fraction)) hit = { fraction, bodyId: body.id };
    }
    const dx = next.x - state.x, dy = next.y - state.y, a = dx * dx + dy * dy;
    const outside = state.x ** 2 + state.y ** 2 - edge ** 2;
    const boundary = outside <= 0 && Math.hypot(next.x, next.y) >= edge && a > 0 ?
      (-2 * (state.x * dx + state.y * dy) +
        Math.sqrt(Math.max(0, (2 * (state.x * dx + state.y * dy)) ** 2 - 4 * a * outside))) / (2 * a) : null;
    const fraction = Math.min(hit?.fraction ?? 1, boundary ?? 1);
    if (hit && hit.fraction <= (boundary ?? Infinity)) impact = {
      bodyId: hit.bodyId, at: time + fraction * dt, resolutionSeconds: dt };
    else if (boundary !== null) crossing = { at: time + fraction * dt, layer: start.layer,
      kind: start.layer === 0 && start.carryingRelic ? "cargo-extraction-geometry" : "display-boundary-excursion" };
    state = { ...next, ...Object.fromEntries(["x", "y", "vx", "vy"].map(key =>
      [key, state[key] + fraction * (next[key] - state[key])])), time: time + fraction * dt };
    time = state.time;
    if (impact || crossing || time >= end - 1e-8 || time - points.at(-1).time >= sampleEvery) points.push(state);
  }
  if (points.at(-1).time < time) points.push(state);
  const view = ctx.PlayState ? ctx.PlayState.commander({ time: w.time, own: w.ships.filter(s => s.side === side),
    contacts: ctx.contactsFor(w, side), rules: ctx.rulesFor(w) }) : null;
  const exposure = view ? ctx.PlayState.routeExposure(view, { points }, 8, { requestedThrough }) : null;
  return { shipId: path.id, legIndex: request.legIndex ?? null, lossAt: start.time,
    status: impact ? "predicted-body-impact" : crossing ? "boundary-crossing" : "assessed-through-horizon",
    start, through: time, requestedThrough, impact, escape: { outboundAtLoss: outbound,
      atOrBeyondBoundaryAtLoss: Math.hypot(start.x, start.y) >= edge,
      unboundAtLoss: unbound, crossing, cargoAtLoss: start.carryingRelic, conditionalCargo: start.conditionalCargo,
      basis: "Public gravity and outward geometry only. A display excursion is not defeat; a cargo crossing is conditional, not guaranteed extraction." },
    exposure, points, pointCount: points.length,
    assumptions: "All thrust unavailable from the stated own forecast pose; no velocity kick, ablation, gateway actuation or captain rescue. Gravity and public body motion continue. Hull radius remains unchanged. No future combat damage or new observations. This conditional coast does not predict whether or when drives fail." };
}
// Forecast heat of commanded acceleration segments ({acceleration, dt}) on the hull's operational drives.
function formationHeat(ship, segments) {
  return Physical.forecastHeat(ship.inventory.filter(m => m.type === "drive" && m.hp > 0).map(m => m.heat || 0),
    segments.map(({ acceleration: a, dt }) => ({ dt, fraction: Physical.overdriveFraction(Physical.driveThrottle(a * mass(ship), moduleCount(ship, "drive"))) })));
}
// Orbit/capture guidance switches from ephemeris lead-pursuit to radial braking
// plus circular tangent inside this distance of the body surface (flightForce).
const ORBIT_GUIDANCE_NEAR_FIELD = 250000, BODY_GOAL_MODES = ["orbit", "rendezvous", "capture"];
// Forecast-only bookkeeping of the existing body guidance: transfer, braking, insertion and phase.
function trackApproach(path, s, leg, legIndex, w, contacts, fix, completedAt = undefined) {
  const body = w.bodies.find(b => b.id === leg.bodyId);
  if (!body) return;
  const pose = bodyPose(w.bodies, body.id, w.time), dx = s.x - pose.x, dy = s.y - pose.y, r = Math.hypot(dx, dy);
  const speed = Math.hypot(s.vx - pose.vx, s.vy - pose.vy), phase = Math.atan2(dy, dx);
  completedAt ??= s.flightProgress?.transitions?.find(t => t.index === (legIndex ?? 0) && t.mode === leg.mode)?.time;
  if (leg.hold === "station") {
    if (completedAt < path.points[0].time) completedAt = undefined;
    const stations = path.stations ||= [];
    let station = stations.find(p => p.legIndex === (legIndex ?? 0));
    if (!station) stations.push(station = { legIndex: legIndex ?? 0, ...ctx.stationAssessment(s, leg, w.bodies, w.time),
      powerMode: leg.emergencyPower === true ? "emergency" : "rated",
      predictedAt: null, timeToReach: null });
    if (station.predictedAt === null && (completedAt !== undefined || ctx.flightGoal(s, leg, w.bodies, w.time, contacts, fix).reached)) {
      const at = completedAt ?? w.time, assessment = ctx.stationAssessment(s, leg, w.bodies, at);
      Object.assign(station, assessment, { predictedAt: at, timeToReach: at - path.points[0].time,
        achieved: { phase, positionError: Math.hypot(dx - assessment.offset.x, dy - assessment.offset.y), velocityError: speed } });
    }
  }
  const a = path.approach ||= { legIndex, mode: leg.mode, bodyId: body.id, startAt: w.time, startAltitude: r - body.radius,
    brakingFrom: null, brakingEntrySpeed: null, peakRelativeSpeed: 0, insertionAt: null };
  a.peakRelativeSpeed = Math.max(a.peakRelativeSpeed, speed);
  if (a.brakingFrom === null && r < body.radius + ORBIT_GUIDANCE_NEAR_FIELD) Object.assign(a, { brakingFrom: w.time, brakingEntrySpeed: speed });
  if (!["orbit", "rendezvous"].includes(leg.mode)) return;
  const radius = body.radius + (leg.altitude ?? ctx.rulesFor(w).orbitAltitude), direction = leg.direction ?? 1;
  const rate = leg.hold === "station" ? 0 : Math.sqrt(body.mu / radius) / radius, at = completedAt ?? w.time;
  const parent = body.parentId && bodyPose(w.bodies, body.parentId, at), origin = bodyPose(w.bodies, body.id, at);
  a.phase ||= { frame: "body-centred map axes: atan2(hull.y - body.y, hull.x - body.x), counter-clockwise from +x",
    atInsertion: null, direction: leg.hold === "station" ? leg.direction ?? null : direction, periodSeconds: rate ? TAU / rate : null,
    ...(leg.arrivalAngle !== undefined ? { requested: ctx.wrap(leg.arrivalAngle), steering: leg.hold === "station" ? "powered-station" : "powered-shell", reachedAt: null, achieved: null } : {}),
    references: { bodyVelocity: Math.atan2(origin.vy, origin.vx), ...(parent ? { awayFromParent: Math.atan2(origin.y - parent.y, origin.x - parent.x) } : {}) } };
  if (a.insertionAt !== null && (leg.arrivalAngle === undefined || a.phase.reachedAt !== null)) return;
  const goal = ctx.flightGoal(s, leg, w.bodies, w.time, contacts, fix);
  if (a.insertionAt === null && (completedAt !== undefined || (leg.hold === "station" ? goal.reached : goal.altitudeError <= 10 && goal.velocityError <= .5))) {
    a.insertionAt = at;
    a.phase.atInsertion = ctx.wrap(phase - direction * rate * (w.time - at));
  }
  if (leg.arrivalAngle !== undefined && a.phase.reachedAt === null && (completedAt !== undefined || goal.reached)) {
    // Transitions occur at the prior integration boundary; approximate that substep along the circular orbit.
    a.phase.reachedAt = at;
    a.phase.achieved = ctx.wrap(phase - direction * rate * (w.time - at));
  }
}
// Rated versus emergency-power arrival of the existing body guidance, optionally against an arrive-by epoch.
function* arrivalComparison(w, side, command, horizon, result, arriveBy) {
  const available = emergencyAvailable(w);
  const deferred = result.paths.length > 8;
  const pick = (value, keys) => Object.fromEntries(keys.filter(k => value[k] !== undefined).map(k => [k, value[k]]));
  const goals = new Map();
  for (const path of result.paths) {
    const group = command.groups?.find(g => g.flight && g.shipIds.includes(path.id));
    const flight = group?.flight || w.ships.find(s => s.id === path.id)?.flight;
    const legs = flight?.mode === "sequence" ? flight.legs : [flight];
    const index = legs.findIndex(l => l?.bodyId && BODY_GOAL_MODES.includes(l.mode));
    if (index >= 0) goals.set(path.id, { group, legs, index });
  }
  if (!goals.size) return;
  let alternate = null;
  const toggled = command.groups?.map(group => {
    const goal = group.flight && group.shipIds.map(id => goals.get(id)).find(g => g?.group === group);
    if (!goal || !available) return group;
    const emergency = goal.legs[goal.index].emergencyPower !== true;
    const swap = leg => ctx.FLIGHT_FIELDS[leg.mode]?.includes("emergencyPower") ?
      emergency ? { ...leg, emergencyPower: true } : Object.fromEntries(Object.entries(leg).filter(([k]) => k !== "emergencyPower")) : leg;
    const legs = goal.legs.map((leg, i) => i <= goal.index ? swap(leg) : leg);
    return { ...group, flight: group.flight.mode === "sequence" ? { ...group.flight, legs } : legs[0] };
  });
  if (!deferred && toggled?.some((g, i) => g !== command.groups[i])) {
    try { alternate = yield* projectFlight(w, side, { ...command, groups: toggled }, horizon); }
    catch (error) { alternate = { error: { code: error.code ?? "FORECAST_FAILED", message: error.message } }; }
  }
  const when = path => path?.phases?.arrival?.at ?? null;
  // Unknown (null) only when the deadline lies beyond the forecast horizon without an arrival.
  const verdict = (at, p, run) => at !== null ? at <= arriveBy + 1e-8 :
    p?.phases?.arrival?.status === "failed" || arriveBy <= (run?.end ?? result.end) + 1e-8 ? false : null;
  for (const path of result.paths) {
    const goal = goals.get(path.id);
    if (!goal) continue;
    const commandedEmergency = goal.legs?.[goal.index].emergencyPower === true;
    const other = goal.group ? alternate?.paths?.find(p => p.id === path.id) : null;
    if (other) other.horizonLimited = other.status === "running" && !other.failure;
    if (other) other.phases = previewPhases(w, other, goal.legs, alternate, command.duration ?? ctx.commandLimits(w).defaultDuration, command);
    const heat = p => p?.heat ? pick(p.heat, ["peakHeat", "burnoutProbability", "expectedBurnouts"]) : { peakHeat: 0, burnoutProbability: 0, expectedBurnouts: 0 };
    const entry = (p, emergency, run) => ({ at: when(p), etaSeconds: when(p) === null ? null : when(p) - w.time,
      powerMode: emergency ? "emergency" : "rated", status: p?.phases?.arrival?.status ?? "not-forecast", heat: heat(p),
      ...(p?.failure ? { failure: { code: p.failure.code, at: p.failure.time ?? null } } : {}), ...(arriveBy !== undefined ? { meetsArriveBy: verdict(when(p), p, run) } : {}), emergencyPower: emergency });
    const mine = entry(path, commandedEmergency, result);
    const counterpart = !available ? { available: false, reason: "rules version has no emergency power" } :
      deferred ? { available: true, status: "not-assessed", at: null, meetsArriveBy: null,
        reason: "Fleet power comparison deferred; preview a separately authored power variant." } :
      !goal.group ? { available: false, reason: "standing order; resubmit the flight to compare power settings" } :
      alternate?.error ? { available: false, reason: alternate.error.code } : other ? entry(other, !commandedEmergency, alternate) : { available: false, reason: "not forecast" };
    const rated = commandedEmergency ? counterpart : mine, emergency = commandedEmergency ? mine : counterpart;
    path.arrival = { goal: path.phases?.arrival?.goal ?? null, rated, emergency,
      commandedPowerMode: commandedEmergency ? "emergency" : "rated", comparisonThroughLeg: goal.index,
      commandedApproachPower: goal.legs.slice(0, goal.index + 1).map((l, legIndex) => ({
        legIndex, mode: l.mode, emergencyPower: l.emergencyPower === true })),
      powerLabelScope: "Power labels select the first body goal. Earlier commanded legs retain their listed power; the counterpart toggles permitted prefix legs uniformly.",
      emergencyDelaySeconds: Number.isFinite(rated.at) && Number.isFinite(emergency.at) ? emergency.at - rated.at : null,
      basis: deferred ? "Commanded power only; the alternate power setting is not assessed in this fleet summary. Preview an explicitly authored alternative; not a time-optimal search." :
        "Forecasts of the existing guidance at each power setting through the preview horizon; not a time-optimal search.",
      ...(arriveBy !== undefined ? { arriveBy, outcome: rated.meetsArriveBy ? "rated-meets" : emergency.meetsArriveBy ? "emergency-only" :
        rated.meetsArriveBy === null || emergency.meetsArriveBy === null ? "beyond-preview" : "misses",
        ...(rated.meetsArriveBy ? {} : { recovery: emergency.meetsArriveBy ? "Add emergencyPower:true to the approach legs; check emergency.heat.burnoutProbability." :
          "Move the deadline later, reduce the transfer (closer body/altitude) or extend the preview if arrival is beyond it." }) } : {}) };
    for (const station of path.stations || []) {
      const mine = { at: station.predictedAt, etaSeconds: station.timeToReach, powerMode: station.powerMode };
      const paired = available && goal.group && !alternate?.error && station.legIndex <= goal.index &&
        other?.stations?.find(s => s.legIndex === station.legIndex);
      const counterpart = paired ? { at: paired.predictedAt, etaSeconds: paired.timeToReach,
        powerMode: paired.emergencyPower ? "emergency" : "rated" } : {
        at: null, etaSeconds: null, available: false, reason: "This station's alternate power setting was not forecast." };
      station.eta = { commanded: mine,
        rated: station.powerMode === "rated" ? mine : counterpart,
        emergency: station.powerMode === "emergency" ? mine : counterpart,
        scope: `Existing guidance with approach-leg power compared through leg ${goal.index}; later legs keep authored power. Higher power does not guarantee earlier arrival.` };
    }
  }
}
function previewRouteReview(command, flightEdits, forecast, clearance) {
  const edits = new Map();
  let goalHorizon = 0;
  for (const [index, group] of (command.groups ?? []).entries()) {
    if (group.flight?.mode === "sequence" && group.flight.legs.some(leg => !ctx.timedFlight(leg)))
      goalHorizon = Math.max(goalHorizon, group.flight.legs.reduce((sum, leg) => sum + (leg.duration ?? leg.timeout ?? 0), 0));
    if (group.flight && !flightEdits.get(group).continues)
      for (const id of group.shipIds) edits.set(id, { flight: group.flight, index });
  }
  if (!edits.size && !clearance.clearanceIssues?.length) return null;
  const row = (issue, code = issue.code) => ({
    code, shipId: issue.shipId, legIndex: issue.legIndex, path: issue.path,
    at: issue.predictedTime ?? issue.time, ...(issue.bodyId ? { bodyId: issue.bodyId } : {}),
    ...(issue.condition ? { condition: issue.condition } : {}),
  });
  let firstBlocker = clearance.clearanceIssues?.length ? row(clearance.clearanceIssues[0]) : null;
  const consented = clearance.warnings.find(w => w.code === "EXPECTED_SURFACE_LOSS" && edits.has(w.shipId));
  let firstWarning = null;
  if (consented) {
    const { index, flight } = edits.get(consented.shipId);
    firstWarning = row({ ...consented, path: `groups[${index}].flight` +
      (flight.mode === "sequence" ? `.legs[${consented.legIndex}]` : "") });
  }
  // A preview can stop later than the sequence check. Only classify an observed
  // terminal timeout; never infer one from incomplete coverage or a ballistic tail.
  for (const path of forecast.paths) {
    const edit = edits.get(path.id), failure = path.failure;
    if (edit?.flight.mode !== "sequence" || !failure || !(failure.time >= forecast.start)) continue;
    const leg = edit.flight.legs[failure.legIndex];
    if (!leg) continue;
    const issue = { ...ctx.sequenceFailureLocation(path, edit.index), time: failure.time,
      code: failure.code, condition: failure.condition };
    if (ctx.postTerminalRouteRisk(path)) firstWarning ??= row(issue, "POST_TERMINAL_ROUTE_RISK");
    else if (ctx.conditionalRangeTimeout(path, leg)) firstWarning ??= row(issue, "CONDITIONAL_RANGE_GATE");
    else if (ctx.conditionalStrikeTimeout(path) || failure.code === "STRIKE_TERMINATED" &&
        failure.terminalReason === "timeout" && failure.blocking === false)
      firstWarning ??= row(issue, "STRIKE_STANDING_INTENT_TIMEOUT");
    else if (failure.code === "GOAL_TIMEOUT" && failure.time <= forecast.start + goalHorizon + 1e-8 &&
        ctx.sequenceFailureBlocks(path, leg))
      firstBlocker ??= row(issue, "PREDICTED_GOAL_TIMEOUT");
  }
  return { firstBlocker, firstWarning, through: forecast.end };
}
function* previewWork(w, side, command, options) {
  w = (yield* ctx.planningProjectionWork(w, side)).world;
  const preparedOut = {};
  const validation = yield* ctx.validateCommandsWork(w, side, command, { assess: false, combatWarnings: false, preparedOut });
  const recalls = ctx.stagePatternDepartures(w, side, Commands.normalizeHold(command), false);
  const prepared = !recalls && command?.reconfigure === undefined ? preparedOut.groups : undefined;
  if (prepared) command = prepared.authored;
  const horizon = options.horizon ?? command.duration ?? ctx.commandLimits(w).defaultDuration;
  if (!Number.isFinite(horizon) || horizon < 0.05 || horizon > RULES.maxFlightHorizon)
    throw ctx.commandError([{ code: "PREVIEW_HORIZON", path: "horizon", message: `Preview horizon must be 0.05-${RULES.maxFlightHorizon} seconds.`,
      recovery: "Use a finite horizon within this range; preview duration does not change the sealed turn request." }]);
  if (options.arriveBy != null && !(Number.isFinite(options.arriveBy) && options.arriveBy > w.time))
    throw ctx.commandError([{ code: "PREVIEW_ARRIVE_BY", path: "arriveBy", message: `arriveBy must be an absolute match time after ${w.time} s.`,
      recovery: "Pass the deadline in match seconds (current time plus the allowed transfer), or omit arriveBy." }]);
  const loss = options.propulsionLoss;
  if (options.sampleSeconds !== undefined && (!Number.isFinite(options.sampleSeconds) || options.sampleSeconds < 1 || options.sampleSeconds > 30))
    throw ctx.commandError([{ code: "PREVIEW_SAMPLE_SECONDS", path: "sampleSeconds",
      message: "Forecast point spacing must be 1–30 seconds; sampling never changes integration steps.",
      recovery: "Use sampleSeconds:1 for a bounded close-threat projection, or omit it for the default display spacing." }]);
  if (loss !== undefined && (!loss || typeof loss !== "object" || Array.isArray(loss) ||
    typeof loss.shipId !== "string" || !loss.shipId || Object.keys(loss).some(key => !["shipId", "legIndex"].includes(key)) ||
    loss.legIndex !== undefined && (!Number.isInteger(loss.legIndex) || loss.legIndex < 0 || loss.legIndex >= 32)))
    throw ctx.commandError([{ code: "PREVIEW_PROPULSION_LOSS", path: "propulsionLoss",
      message: "Select one own shipId and optionally a zero-based legIndex (0–31).",
      recovery: "Use propulsionLoss:{shipId} for loss now, or add legIndex for loss at a reached route leg." }]);
  const trace = {
    surfaceClearance: options.surfaceClearance !== false, mandatorySafety: options.mandatorySafety !== false,
    forecastSurfaceSafety: options.forecastSurfaceSafety || null,
    propulsionLoss: loss, flightEdits: prepared?.flightEdits,
    sampleSeconds: options.sampleSeconds === undefined ? 30 : Math.max(1, Math.min(30, options.sampleSeconds)) };
  const assessment = !options.localGeometry && !recalls ?
    yield* assessClearanceWork(w, side, command, prepared?.flightEdits) : null;
  const result = yield* projectFlight(w, side, command, horizon, false, null, trace);
  if (recalls) result.patternRecalls = recalls.stages.map(stage => {
    const leadId = w.patterns.instances.find(row => row.id === stage.instanceId).leadId;
    return { instanceId: stage.instanceId, action: stage.action, leadId,
      gate: result.paths.find(path => path.id === leadId)?.departureGate ?? null,
      basis: "Own standing and staged guidance, public gravity and surfaces, actual modeled coupling dwell; no future damage or enemy maneuvers." };
  });
  if (assessment) {
    result.warnings = result.warnings.filter(row => row.code !== "PREDICTED_SURFACE_IMPACT");
    result.warnings.push(...assessment.warnings.filter(row => row.code !== "EXPECTED_SURFACE_LOSS" ||
      !result.warnings.some(warning => warning.code === row.code && warning.shipId === row.shipId)));
    const coverage = new Map(assessment.paths.map(path => [path.id, path]));
    for (const path of result.paths) {
      const assessed = coverage.get(path.id);
      if (assessed) path.surfaceAssessment = assessed.surfaceAssessment;
    }
  }
  if (loss && !result.paths.some(path => path.id === loss.shipId))
    throw ctx.commandError([{ code: "PREVIEW_PROPULSION_LOSS_SHIP", path: "propulsionLoss.shipId",
      message: "The selected ship is not an own live hull in this forecast.",
      recovery: "Choose an own shipId from the preview paths, including an explicitly drafted separation child." }]);
  const terrainWarnings = ctx.Captains ? ctx.Captains.terrainWarnings(result.paths) : [];
  if (terrainWarnings.length) (result.warnings ||= []).push(...terrainWarnings);
  let beamWarnings;
  try { beamWarnings = ctx.friendlyBeamWarnings(w, side, command, result.paths, result.planningShips); }
  catch {
    beamWarnings = result.paths.map(path => ({ code: "PREVIEW_COMBAT_UNAVAILABLE", severity: "warning",
      shipId: path.id, legIndex: null, field: "laser", path: "systems.laser",
      message: "Combat-safety preview is unavailable; this path contains own flight geometry only, not firing eligibility.",
      recovery: "Inspect this ship's current fire-control facet and validate_draft. Flight samples remain inspectable; do not infer clear fire from them." }));
  }
  ctx.reconcileCaptureWarnings(result, w, side, command, result);
  const earlier = (validation.warnings || []).filter(warning =>
    !["FRIENDLY_BEAM_OBSTRUCTION", "CAPTURE_NOT_APPROACHING"].includes(warning.code));
  if (earlier.length || beamWarnings.length) result.warnings.unshift(...earlier, ...beamWarnings);
  const lanes = ctx.laneClearanceSummary(beamWarnings);
  if (lanes) result.laneClearance = lanes;
  if (result.stopReason === "simulated-time-limit")
    result.warnings.push({ code: "FORECAST_TIME_LIMIT", time: result.end, requestedHorizon: horizon,
      forecastHorizon: result.forecastHorizon,
      message: "Forecast stopped at the simulated match limit; unfinished later goals were not checked.",
      recovery: "Inspect capture readiness and work remaining before the limit; extending a leg timeout cannot extend the match." });
  if (w.signalPropagation === "instant-v1") Object.assign(result, { signalPropagation: "instant-v1", experiment: ctx.INSTANT_INFORMATION });
  if (w.signalStrategy) result.signalStrategy = w.signalStrategy;
  result.validation = { scope: "shape-and-preview-horizon", sealingValidated: false,
    ...(validation.contactResolutions ? { contactResolutions: validation.contactResolutions } : {}),
    message: "The clearance assessment covers the effective rollout; this preview does not validate sealing or establish that a later goal will succeed." };
  if (prepared && assessment && !loss && trace.mandatorySafety && trace.surfaceClearance) {
    const review = previewRouteReview(command, prepared.flightEdits, result, assessment);
    if (review) result.validation.routeReview = review;
  }
  for (const path of result.paths) {
    const flight = path.installed.flight;
    const index = path.points.at(-1)?.legIndex ?? 0;
    const legs = flight?.mode === "sequence" ? flight.legs : [flight], leg = legs[index];
    if (path.exposure) {
      path.exposure.plannedLegCount = legs.length;
      path.exposure.unreachedLegIndices = legs.map((_, i) => i)
        .filter(i => !path.exposure.legs.some(leg => leg.legIndex === i));
    }
    if (loss?.shipId === path.id)
      path.propulsionLoss = yield* propulsionLossForecast(w, side, path, loss, w.time + horizon);
    const continuousTail = index === legs.length - 1 && ["coast", "escape", "evasive"].includes(leg?.mode) &&
      leg.duration === undefined;
    path.horizonLimited = !result.objectiveResult && path.status === "running" && !path.failure && !continuousTail;
    path.previewCoverage = { status: path.failure ? "predicted-failure" :
      result.objectiveResult ? "objective-complete" :
      continuousTail || path.status === "continuous" || path.status === "station-keeping" ? "continuing-control" :
        path.horizonLimited ? "not-reached-within-preview" : "complete", through: result.end };
    if (path.approach?.phase) {
      const p = path.approach.phase, legStart = path.approach.legIndex ? path.transitions?.find(t => t.index === path.approach.legIndex - 1)?.time ?? null : w.time;
      if (p.requested !== undefined) {
        p.reachedAt ??= path.transitions?.find(t => t.index === (path.approach.legIndex ?? 0))?.time ?? path.goalReachedAt ?? null;
        p.predictedAt = p.reachedAt;
        p.phaseTransferSeconds = p.reachedAt === null || path.approach.insertionAt === null ? null : Math.max(0, p.reachedAt - path.approach.insertionAt);
      }
      const timeout = legs[path.approach.legIndex ?? 0]?.timeout;
      if (p.requested !== undefined && timeout !== undefined && legStart !== null) p.timeoutAt = legStart + timeout;
    }
    if (legs.length === 1 && legs[0]?.mode === "rendezvous" && legs[0].shipId) {
      const reunion = Commands.rendezvousForecast(path, legs[0].shipId, ctx.rulesFor(w));
      if (reunion.completedDwellAt !== null) {
        // Association switches the live flight to coast before the generic goal sampler runs.
        path.goalReachedAt = reunion.completedDwellAt;
        path.goal = { reached: true, condition: "friendly velocity match and completed coupling dwell" };
      }
    }
    if (legs.some(l => l?.mode && l.mode !== "coast")) path.phases = previewPhases(w, path, legs, result,
      command.duration ?? ctx.commandLimits(w).defaultDuration, command);
    path.rendezvous = rendezvousPreview(w, path, legs, result);
    if (path.failure && ["GOAL_TIMEOUT", "GUIDANCE_NOT_CONVERGED"].includes(path.failure.code)) {
      const failedLeg = legs[path.failure.legIndex ?? index];
      const explicit = ctx.explicitLegEstimate(w, w.ships.find(s => s.id === path.id), failedLeg, result.end, path.closestGoal);
      if (explicit) path.failure.explicitLegs = explicit.estimate;
    }
    if (path.horizonLimited) (result.notices ||= []).push({ shipId: path.id, code: "PREVIEW_HORIZON_LIMIT", severity: "info",
      message: "Remaining sequence goals were not reached within this preview horizon. No failure was predicted; the preview horizon is separate from the requested turn duration.",
      recovery: "Extend the preview to inspect later goals, or validate the full command before sealing." });
  }
  const hasStrikeForecast = result.paths.some(path => path.strikeForecast);
  if (ctx.PlayState && (hasStrikeForecast || result.paths.some(path => path.docking) || command.reconfigure?.some(op => op.kind === "transfer"))) {
    const play = ctx.PlayState, own = result.rescueOwn || w.ships.filter(s => s.side === side);
    const view = play.commander({ time: w.time, phase: w.phase, side, rules: ctx.observationRules(w),
      commandLimits: ctx.commandLimits(w, side), contacts: ctx.contactsFor(w, side),
      ...(w.skirmish ? { scenario: clone(w.skirmish), ownSiteReadings: ctx.siteReadings(w, side) } : {}),
      bodies: w.bodies.map(b => ({ ...b, ...bodyPose(w.bodies, b.id, w.time) })),
      own: own.map(s => ({ ...s, effectiveSensors: Combat.taskGroups(modelBody(s), "sensor"),
        localFleet: result.rescueOwn ? s.localFleet : s.localFleetId ? { id: s.localFleetId, members: own.filter(t => t !== s &&
          t.localFleetId === s.localFleetId).map(t => LocalFleet.status(w, s, t, ctx.rulesFor(w))) } : null })) });
    const rescue = play.rescueReadiness(result.transferOwn ? { ...view, own: result.transferOwn } : view, command, result);
    if (rescue.length) result.rescueReadiness = rescue;
    let terminalView = view;
    if (w.contactBubbles && hasStrikeForecast) {
      const pictureOwners = new Map(ctx.pictureScopedShips(w, side).map(s => [s.id, s.contactPictureOwnerId]));
      terminalView = { ...view, own: view.own.map(s => ({ ...s,
        contactPictureOwnerId: pictureOwners.get(s.id) ?? s.contactPictureOwnerId })) };
    }
    for (const path of result.paths) {
      const ship = terminalView.own.find(s => s.id === path.id);
      if (ship) {
        const terminal = play.terminalReadiness(terminalView, ship, command, path);
        if (terminal) path.terminalReadiness = terminal;
      }
    }
  }
  yield* arrivalComparison(w, side, command, horizon, result, options.arriveBy ?? undefined);
  return result;
}
function passOfForecast(execution) {
  const pass = execution && (execution.fuse || execution.predictedPass || execution.lastPass);
  return pass ? ctx.estimatedPass(pass, execution) : null;
}
function rendezvousPreview(w, path, legs, result) {
  const ship = w.ships.find(s => s.id === path.id), goalIndex = legs.findIndex(l =>
    ["station", "waypoint", "orbit", "rendezvous", "intercept", "capture", "formation"].includes(l?.mode));
  if (goalIndex < 0) return null;
  const leg = legs[goalIndex], point = leg.mode === "waypoint" ? leg.point : null;
  const priorFlight = ship?.flight;
  const replacement = !priorFlight || path.installed.replaced;
  const startedAt = path.installed.legIndex === goalIndex ? path.installed.legStartedAt :
    goalIndex === 0 ? path.installed.flight.startedAt ?? w.time :
      path.transitions?.find(t => t.index === goalIndex - 1)?.time ?? null;
  const reunion = leg.mode === "rendezvous" && leg.shipId ?
    Commands.rendezvousForecast(path, leg.shipId, ctx.rulesFor(w)) : null;
  const goalAt = reunion ? reunion.completedDwellAt : path.transitions?.find(t => t.index === goalIndex)?.time ??
    (legs.length === 1 ? path.goalReachedAt : null) ?? path.formation?.actualArrivalAt ??
    path.approach?.phase?.reachedAt ?? path.approach?.insertionAt ?? null;
  const surface = path.surfaceAssessment, failed = !!path.failure || path.collision || surface?.status === "impact";
  const ready = path.captureApproach?.captureReady?.epoch ?? null;
  const routeAt = leg.mode === "capture" ? ready : goalAt;
  const prior = priorFlight?.mode === "sequence" ? priorFlight.legs[goalIndex] : priorFlight;
  const priorStart = priorFlight?.mode === "sequence" ? ship?.flightProgress?.startedAt : priorFlight?.startedAt;
  const matching = leg.mode !== "capture" && !(leg.mode === "intercept" && ["least-time", "combat-flyby"].includes(leg.profile));
  const round = n => Number.isFinite(n) ? +n.toFixed(3) : null;
  return { goal: leg.mode, bodyId: leg.bodyId ?? path.captureApproach?.bodyId ?? null,
    ...(reunion ? { rendezvous: reunion } : {}),
    safeRoute: { arrivalAt: routeAt, seconds: routeAt === null ? null : round(routeAt - w.time), through: result.end,
      status: failed ? "predicted-failure" : surface?.status === "unresolved" ? "unresolved" :
        routeAt === null ? "not-reached-in-preview" : "forecast-surface-clear",
      ...(surface?.hazard ? { hazard: surface.hazard } : {}),
      basis: "Integrated own route against public surfaces through this horizon; not combat safety or a time-optimal route." },
    velocityMatching: { required: matching, at: matching ? goalAt : null,
      finalResidualKmS: path.goal?.velocityError ?? path.operationReadiness?.relativeSpeed ?? null,
      basis: matching ? "Goal completion requires position and velocity together; no independent earlier matching ETA." :
        "Capture uses its capture-speed gate; least-time/flyby leaves arrival velocity unconstrained." },
    captureReadiness: { at: ready, seconds: ready === null ? null : round(ready - w.time),
      final: path.captureApproach?.final ?? null, geometryOnly: true,
      qualification: "Delivered site/cargo qualification and operational capture hardware still required." },
    ...(path.phases?.operation ? { work: path.phases.operation } : {}),
    ...(point ? { activation: { legIndex: goalIndex, at: startedAt, replacing: replacement,
      priorAt: prior?.mode === "waypoint" && Number.isFinite(priorStart) ? priorStart : null,
      ...(prior?.mode === "waypoint" && Number.isFinite(priorStart) && replacement ? {
        priorTargetNow: { x: prior.point.x + prior.point.vx * (w.time - priorStart),
          y: prior.point.y + prior.point.vy * (w.time - priorStart) } } : {}),
      authoredPoint: point, frame: "point + velocity × elapsed since THIS leg activates",
      warning: replacement ? "Explicit flight replacement/resubmission restarts activation; the same moving point is a new trajectory. System-only edits preserve the clock." :
        "Standing activation retained. A linear waypoint does not follow a body's curved orbit." } } : {}),
    assumptions: { ownHullSurvives: "assumed-not-guaranteed", targetOrSiteSurvives: "assumed-not-guaranteed",
      targetMotion: leg.bodyId ? "public-body-ephemerides" : point ? "linear-from-leg-activation" : "delivered-constant-velocity",
      capture: "continuous-eligible-uncontested-work; future interruptions unknown" } };
}
// Separates turn-window safety, transfer, braking, geometric arrival, operation completion and post-turn hazards.
function previewPhases(w, path, legs, result, turn, command = {}) {
  const RULES = ctx.rulesFor(w), turnEnd = Math.min(w.time + turn, result.end), failure = path.failure;
  const hazard = SurfaceAvoidance.isImpact(failure?.code) ? { code: failure.code, at: failure.time ?? null, legIndex: failure.legIndex ?? null } : null;
  const planFailure = failure && !hazard ? { code: failure.code, at: failure.time ?? null, legIndex: failure.legIndex ?? null } : null;
  const early = hazard && (hazard.at ?? -Infinity) <= turnEnd + 1e-8;
  const f = path.formation, a = path.approach, captureLeg = legs.findIndex(l => l?.mode === "capture");
  const goalLeg = legs.findIndex(l => ["orbit", "rendezvous", "station", "waypoint", "intercept", "formation"].includes(l?.mode));
  const geometry = captureLeg >= 0 ? path.milestones?.captureGeometryAt ?? path.captureApproach?.captureReady?.epoch ?? null :
    f?.actualArrivalAt ?? (goalLeg >= 0 ? path.transitions?.find(t => t.index === goalLeg)?.time ??
      (legs[goalLeg].arrivalAngle !== undefined ? a?.phase?.reachedAt : a?.insertionAt) ??
      (legs.length === 1 ? path.goalReachedAt : null) ?? null : null);
  const phases = {
    immediateSafety: { through: turnEnd, status: early ? hazard.code : "clear",
      scope: "public-surface-geometry-only; no combat damage or hardware-loss forecast", ...(early ? { at: hazard.at } : {}) },
    ...(a ? { transfer: { from: a.startAt, until: a.brakingFrom ?? geometry, startAltitude: a.startAltitude, peakRelativeSpeed: a.peakRelativeSpeed },
      braking: { from: a.brakingFrom, until: geometry, entryRelativeSpeed: a.brakingEntrySpeed,
        condition: `within ${ORBIT_GUIDANCE_NEAR_FIELD} km of the ${a.bodyId} surface` } } : {}),
    arrival: { at: geometry, goal: captureLeg >= 0 ? "capture-ready" : goalLeg >= 0 ? `${legs[goalLeg].mode}-leg-${goalLeg}` : null,
      ...(a?.insertionAt != null && a.insertionAt !== geometry ? { orbitInsertionAt: a.insertionAt } : {}),
      status: geometry !== null ? "forecast" : planFailure || hazard ? "failed" : path.horizonLimited ? "beyond-preview" : "not-forecast",
      ...(geometry === null && (planFailure || hazard) ? { failure: planFailure || hazard } : {}) },
    laterHazards: { from: turnEnd, through: result.end,
      scope: "public-surface-geometry-only; no combat damage or hardware-loss forecast", status: hazard && !early ? hazard.code :
      path.horizonLimited ? "unchecked-beyond-preview" : "clear", ...(hazard && !early ? { at: hazard.at } : {}) },
  };
  const ownShip = w.ships.find(s => s.id === path.id), group = command.groups?.find(g => g.shipIds.includes(path.id));
  const moduleTask = ownShip?.inventory.filter(m => m.type === "capture" && m.hp > 0).map(m =>
    group?.moduleMissions && Object.hasOwn(group.moduleMissions, m.id) ? group.moduleMissions[m.id] :
      ctx.explicitCaptureState(m.captureState) ? m.captureState.flight : null).find(l => l?.mode === "capture" && l.bodyId === path.captureApproach?.bodyId);
  if (captureLeg >= 0 || moduleTask) {
    const leg = captureLeg >= 0 ? legs[captureLeg] : moduleTask, extraction = path.installed.extraction;
    const secured = path.captureApproach?.bodyId === leg.bodyId && path.captureApproach?.secured;
    const prior = extraction?.bodyId === leg.bodyId ? extraction : null;
    const old = ownShip?.extraction;
    const lostCoupling = old?.bodyId === leg.bodyId ? (old?.coupling ?? 0) - (prior?.coupling ?? 0) : 0;
    const restartsCoupling = captureLeg >= 0 && path.installed.replaced && lostCoupling > 0;
    const publicInitial = ctx.Skirmish?.secureSkirmish(w.skirmish?.id) && w.skirmish.bodyId === leg.bodyId ? w.skirmish.excavationDone : 0;
    const mobile = leg.mode === "capture" && !leg.bodyId;
    const work = mobile ? RULES.looseCaptureDwell :
      Math.max(0, RULES.excavationDwell - (prior?.excavation ?? publicInitial)) + Math.max(0, RULES.captureDwell - (prior?.coupling ?? 0));
    const start = captureLeg <= 0 ? w.time : path.transitions?.find(t => t.index === captureLeg - 1)?.time ?? null;
    const timeoutAt = start !== null && leg.timeout !== undefined && legs.length > 1 ? start + leg.timeout : null;
    const ready = captureLeg >= 0 ? geometry : path.captureApproach?.captureReady?.epoch ?? null;
    const earliest = ready !== null ? ready + work : null;
    phases.operation = { bodyId: leg.bodyId ?? null, remainingWorkSeconds: work,
      fullCycleSeconds: mobile ? RULES.looseCaptureDwell : RULES.excavationDwell + RULES.captureDwell,
      progressBasis: mobile ? "loose cargo coupling; no excavation" : prior ? "own delivered operation progress" :
        publicInitial ? "public initial excavation; no later site progress assumed" : "full cycle assumed; current site progress unknown",
      ...(restartsCoupling ? { couplingRestart: { lostSeconds: lostCoupling,
        reason: "This changed flight replaces the standing flight; final coupling restarts at the boundary while excavation is kept." } } : {}),
      earliestCompletionAt: earliest,
      pickupAt: path.milestones?.pickupAt ?? null, legTimeoutAt: timeoutAt,
      ...(secured ? { securedAt: secured.at, securedBy: secured.shipId } : {}),
      status: secured ? "forecast-secured-on-site" : path.milestones?.pickupAt != null ? "forecast-pickup" :
        earliest !== null && timeoutAt !== null && earliest > timeoutAt + 1e-8 ? "timeout-before-work" :
          planFailure?.legIndex === captureLeg ? "failed" : earliest === null || earliest > result.end ? "beyond-preview" : "not-forecast",
      basis: secured ? "Conditional own-fleet on-site secure ends this forecast; no later route costs or clearance assessed." :
        "Uncontested continuous capture geometry; excavation then coupling. Pickup, not arrival, completes a capture leg." };
  }
  return phases;
}
  return {
    BODY_GOAL_MODES, ORBIT_GUIDANCE_NEAR_FIELD, arrivalComparison, assessClearance,
    assessClearanceWork, ballisticAim, ballisticAimAsync, ballisticAimWork, clearanceIssue,
    clearancePlan, clippedSurfaceAssessment, editsCapture, emergencyAvailable, enforceClearance,
    forecastCaptureTargets, forecastCargoEstimate, forecastOwnCargo, formationHeat,
    hasCaptureFlight, passOfForecast, preview, previewAsync, previewPhases, previewRouteReview,
    previewWork, projectFlight, propulsionLossForecast, quickTerminalQualification,
    rehearseClearance, rendezvousPreview, rolloutHazard, rolloutHazardFor, sameForecastCargoFix,
    settleForecastCargoGeometry, solveStrikeAsync, strikeRouteWork, trackApproach, validationFlight,
  };
}
module.exports = { create };
