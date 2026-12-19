"use strict";
const Combat = require("./combat-model.js");
const Parameters = require("./ordinary-parameters.js");
const OrdinaryRules = require("./ordinary-rules.js");
const { devFlags } = require("./dev-flags.cjs");
const Game = require("./game-model.js");
const Plans = require("./fair-plans.js");
const Physical = require("./module-physics.js");
const Spectral = require("./spectral-law.js");
const Topology = require("./module-topology.js");
const LocalFleet = require("./local-fleet.js");
const WakeRules = require("./wake-rules.js");
const Fleet = require("./fleet-intelligence.js");
const Bubbles = require("./fleet-contact-bubbles.js");
const FleetCatalogue = require("./fleet-catalogue.js");
const Commands = require("./play-commands-core.js");
const { cloneJSON, cloneJSONWork, deepEqual, quoteText, formatScalar, hashValue } = require("./json-snapshot.js");
const ContactTargeting = require("./contact-targeting.js");
const scheduleKey = s => `${s.period}:${s.duty}:${s.phase}`;
const sameStringList = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]));
const SignalHistory = require("./signal-history.js");
const SignalStrategy = require("./signal-strategy.js");
const PublicRelics = require("./public-relic-rules.js");
const EndConditions = require("./end-conditions.js");
const { FOLD_SPACE_ID, foldTransitEvidence } = require("./tutorial-scenario.js");
const CaptureGeometry = require("./capture-geometry.js");
const Formation = require("./system-formation.js");
const PatternInstances = require("./pattern-instance.js");
const DefaultSquadrons = require("./squadron-engine.js");
const PatternFlight = require("./pattern-flight.js");
const PatternBind = require("./pattern-bind.js");
const PatternLinks = require("./pattern-links.js");
const FireControlFeedback = require("./fire-control-feedback.js");
const SurfaceAvoidance = require("./surface-avoidance.js");
const MissionLedger = require("./mission-ledger.cjs");
const Intercept = require("./system-intercept.js");
const Battle = require("./system-battle.js");
const WatchBudget = require("./officer-watch-budget.cjs");
const DefaultSkirmish = require("./skirmish-scenario.js");
const SystemSensing = require("./system-sensing.js");
const SystemNavigation = require("./system-navigation.js");
const SystemValidation = require("./system-validation.js");
const SystemForecast = require("./system-forecast.js");
const { isDeepStrictEqual } = require("node:util");
const physicalSteps = new WeakMap();
const ORDINARY_RELIC_HISTORY_POLICY = "ordinary-recovery-phase-v1";
// Operator observers are deliberately outside canonical/checkpoint state.
const truthObservers = new WeakMap();
function attachTruthLedger(w, observer) {
  if (observer) truthObservers.set(w, observer); else truthObservers.delete(w);
}
function truthObserver(w) { return truthObservers.get(w); }
const interruptBoundaries = new WeakMap(), operatorAlarmSinks = new WeakMap(), commanderWindows = new WeakMap();
// Discarded legacy planning copies: the side whose forecast/validation they serve.
const planningSideByWorld = new WeakMap();
const planningReceiverProjections = new WeakMap(), emptyPlanningContacts = Object.freeze([]);
const Primitives = require("./system-primitives.js");
const SystemCatalog = require("./system-catalog.js");
const {
  random, noise, normalNoise,
  catalog, bodyOrbitDiagnostics, validateBodyOrbits,
  moduleCount, mass, driveForce, acceleration, flightUsesEmergency, accelerationBound,
  modules, cost, modelBody, createHull,
  FALLBACK_DESIGNS, FALLBACK_SPECIALISTS, FALLBACK_DART, initialFleetPlan,
} = SystemCatalog;
const {
  TAU, SIDES, ownTrailSeconds, INTERRUPTS, Space, RULES, COSTS, SENSOR,
  FUSE_POLICY, DECEPTION_OCCLUSION_POLICY,
  matchLaw, isSyncMark,
  bodyById, bodyPose, flightEphemeris, publicEphemeris, sensingEphemerides, sensingSources,
  sensingBodyPose, attachSensingSources, authoredFlight, continuingGuidance,
} = Primitives;
const clone = cloneJSON;
const sharedDeps = {
  Combat, Parameters, OrdinaryRules, devFlags, Game, Plans, Physical, Spectral, Topology,
  LocalFleet, Fleet, Bubbles, FleetCatalogue, Commands, deepEqual,
  quoteText, formatScalar, hashValue, ContactTargeting, scheduleKey, sameStringList, SignalHistory,
  SignalStrategy, PublicRelics, EndConditions, CaptureGeometry, Formation, PatternInstances,
  PatternFlight, PatternBind, PatternLinks, FireControlFeedback, SurfaceAvoidance, MissionLedger,
  Intercept, Battle, WatchBudget, isDeepStrictEqual, ORDINARY_RELIC_HISTORY_POLICY,
  planningSideByWorld, planningReceiverProjections, emptyPlanningContacts, random, noise,
  normalNoise, catalog, bodyOrbitDiagnostics, validateBodyOrbits, moduleCount, mass, driveForce,
  acceleration, flightUsesEmergency, accelerationBound, modules, cost, modelBody, TAU, SIDES,
  ownTrailSeconds, INTERRUPTS, Space, RULES, COSTS, SENSOR, FUSE_POLICY,
  DECEPTION_OCCLUSION_POLICY, matchLaw,
  bodyById, bodyPose, flightEphemeris, publicEphemeris, sensingEphemerides, sensingSources,
  sensingBodyPose, attachSensingSources, authoredFlight, continuingGuidance, clone,
};
function createSystemCore(hooks = {}) {
  const {
    Captains = null, CaptainOrders = null, Reactions = null,
    MutualAid = null, PlayState = null, Skirmish = DefaultSkirmish, StrikePlans = null, Squadrons = DefaultSquadrons,
  } = hooks;
  const topologyHooks = {
    repairMissionReferences: (...args) => repairMissionReferences(...args),
    reconcileFlightCapture: (...args) => reconcileFlightCapture(...args),
    retireDoctrineMissions: (...args) => retireDoctrineMissions(...args)
  };
  const boundTopology = {
    ...Topology,
    split: (w, ship, ids, childId, name, opts) => Topology.split(w, ship, ids, childId, name, { hooks: topologyHooks, ...opts }),
    transfer: (w, source, target, ids, opts) => Topology.transfer(w, source, target, ids, { hooks: topologyHooks, ...opts }),
    merge: (w, source, target, opts) => Topology.merge(w, source, target, { hooks: topologyHooks, ...opts })
  };
  const ctx = {};
  const sensingApi = SystemSensing.create(ctx, sharedDeps);
  const {
    MOBILE_ASSOCIATION_POLICY, STRATEGIC_SCOUT_INTERVAL, activeTransmitter,
    associateDeliveredOriginals, associateMobileEpoch, blocked, bodyEvidence, bodySurveyStats,
    captureIntel, committedCapture, compareMobileOriginals, copySurveyState, deliver,
    emptyCaptureIntel, freezeSurveyState, groupValueEqual, groups, inferTrackSettlement, localEmpty,
    localSecured, mobileActive, mobileKnown, mobileOriginalId, nextStrategicScoutScan,
    observedChannel, observedFix, passiveRay, publicBodyTarget, publicSiteEvidence, remember,
    rememberBodyEvidence, replaceSiteEvidence, sameGroupKey, sense, senseFiniteExposure,
    senseReceiver, solve, spectralField, spectralRay, strategicScoutScans, surveyBaseline,
    surveyBaselines, surveyGeometry, surveyMatch, systemPointing, triangulate, triangulateEvidence,
    triangulateMobileTracks, trimSystemHistories,
  } = sensingApi;
  const navigationApi = SystemNavigation.create(ctx, sharedDeps);
  const {
    FLIGHT_FIELDS, HOLD_MODES, acceptPatternRecall, activeFlight, activePatternGate,
    bindStrikeTarget, bodyLayerRecovery, celestialAcceleration, centralGoalDetour, commandError, damageTranslationDrives,
    couplingGravityBound, couplingReachable, departureDeadline, dockTargets, dockingCadence,
    dockingStep, driveSlots, evasionJink, explicitLegEstimate, flightForce, flightGoal,
    flightTarget, friendlyStationForce, gatewayForce, goalGuidanceDiagnostic, hasReturningChildren,
    installPatternDepartures, navigation, navigationUsesContacts, nearestDeliveredContact, normalizeFlight,
    patternReferences, patternSamplePose, patternSampleTarget, propulsionLost, reconfigure,
    resolveFlightManeuver, sequenceGoal, settlePatternDepartures, stagePatternDepartures, stationAssessment,
    stationScratch, stationTarget, strikeContactId, timedFlight, transitionShip, updatePatternStations,
  } = navigationApi;
  const validationApi = SystemValidation.create(ctx, sharedDeps, Squadrons);
  const {
    activeFlightNeedsArc, applyCommands, applyCommandsAsync, applyCommandsWork,
    authoredFlightMembers, captureSequenceProgress, clockContactMetadata, commandLimits, commandTargetSources,
    conditionalRangeTimeout, conditionalStrikeTimeout, contactAliasIndex, contactClock,
    contactMatches, contactMetadataClockCursor, contactMetadataClockSlots, contactMetadataClocks,
    contactsFor, continuousGoalKind, copyPlanningGuidance, crossFixClockFields,
    detachedPlanningPictures, expandCommandShieldStagger, finishPlanning, finishPlanningAsync,
    flightGroups, flybyWindows, formationPlans, frameContactClock, frameContactClocks,
    freshPlanningIntel, groupAuthorship, groupModuleEntries, guidanceContactAliases,
    guidanceContacts, installSquadronFlight, interceptStaging, isContinuation, measurementClockFields,
    missingEvasionIdentity, observedContactsFor, officerFlightEdit, operationApproach,
    physicalStrikeTimeoutWarning, pictureScopedShips, plainCopy, plannedFlight, planningEndpoint,
    planningEvidenceWorld, planningIntelTemplate, planningPolicyHull, planningProjection,
    planningProjectionWork, postTerminalRouteRisk, postTerminalRouteWarning, prepareCommandGroups,
    previewPatternSlot, projectPatternDraft, provenanceClockFields, receiverTargetIssue,
    resolveCommandContacts, sameSubmittedFlight, sequenceFailureBlocks, sequenceFailureLocation,
    standingInstanceTerminal, strikePhysicsShips, validateCommandShape,
    validateCommands, validateCommandsAsync, validateCommandsWork, validateFlight,
    validateGoalDeparture, validateMissionContinuation, validateSubmission, validateSubmissionAsync,
    withoutContinuedFlight,
  } = validationApi;
  const forecastApi = SystemForecast.create(ctx, sharedDeps);
  const {
    BODY_GOAL_MODES, ORBIT_GUIDANCE_NEAR_FIELD, arrivalComparison, assessClearance,
    assessClearanceWork, ballisticAim, ballisticAimAsync, ballisticAimWork, clearanceIssue,
    coordinateSalvo, coordinateSalvoAsync, coordinateSquadronSalvo, salvoCoordinateWork,
    clearancePlan, clippedSurfaceAssessment, editsCapture, enforceClearance,
    forecastCaptureTargets, forecastCargoEstimate, forecastOwnCargo, formationHeat,
    hasCaptureFlight, passOfForecast, preview, previewAsync, previewPhases, previewRouteReview,
    previewWork, projectFlight, propulsionLossForecast, quickTerminalQualification,
    rehearseClearance, rendezvousPreview, rolloutHazard, rolloutHazardFor, sameForecastCargoFix,
    settleForecastCargoGeometry, solveStrikeAsync, strikeRouteWork, trackApproach, validationFlight,
  } = forecastApi;
  function ownCargoSlots(w, ship) {
    return carriedRelics(w, ship).map(({ moduleId, captureOrigin }) =>
      ({ moduleId, ...(captureOrigin ? { captureOrigin: { ...captureOrigin } } : {}) }));
  }
const INSTANT_INFORMATION = "EXPERIMENTAL instant-v1: sensing, beacons and communications have zero travel delay; lasers and fire-control geometry remain finite-light. Sensor clocks, processing, range, noise and occlusion still apply. Active coded ranging retains nominal-c distance resolution, not a travel-time clock.";
// Player/captain rule projection: world rules plus the per-module shield constants
// that own shield telemetry is measured against, and the pulse timing that opens linked shields.
// Own-estimate pass geometry for player views: never truth, never a confirmed outcome.
function estimatedPass(pass, execution) {
  const finite = value => Number.isFinite(value) ? value : null;
  const result = { basis: "own-delivered-estimate", estimatedMissKm: finite(pass.estimatedMiss), thresholdKm: finite(pass.threshold),
    estimatedClosestApproachAt: finite(pass.estimatedClosestApproachAt ?? pass.detonateAt),
    triggered: !!execution?.fuse, positionSigmaKm: finite(pass.positionSigma ?? execution?.positionSigma),
    trackAgeSeconds: finite(pass.targetAge ?? execution?.targetAge) };
  return Commands.fusePassReport(result, execution, SENSOR.blastRadius);
}
function observationRules(w) {
  return { ...rulesFor(w), shieldCapacity: SENSOR.shieldCapacity, shieldRecharge: SENSOR.shieldRecharge, shieldCooldown: SENSOR.shieldCooldown,
    pulseDuration: SENSOR.pulseDuration, laserCadence: SENSOR.laserCadence, combat: { hitThreshold: SENSOR.hitThreshold, standardMaxEvidenceAge: 8 },
    fusePolicy: FUSE_POLICY, blastRadius: SENSOR.blastRadius };
}
function publicPlanningState(w, side) {
  const rules = observationRules(w), rollout = w.rolloutRequests?.[side];
  return Commands.publicPlanningInputs({ rules,
    objectives: { total: rules.relicCount, target: rules.victoryTarget, score: { a: 0, b: 0, ...w.objectives?.score } },
    publicRelicSites: publicRelicSites(w), timeLimit: timeLimitFor(w), decisionCadence: w.decisionCadence,
    rolloutWindow: w.forecastRolloutWindow ?? (rollout && rollout.turn === sideTurn(w, side) ?
      rollout.duration * rollout.windows : commandLimits(w).defaultDuration) });
}
const ruleViews = new WeakMap();
function sameRuleFields(current, previous, count) {
  if (!current || !previous) return !current && !previous;
  for (const key in current) if (Object.hasOwn(current, key)) {
    if (!Object.hasOwn(previous, key) || !Object.is(current[key], previous[key])) return false;
    count--;
  }
  return count === 0;
}
function rulesFor(w) {
  const overrides = w.rules, skirmish = w.skirmish;
  const budgetFallback = w.fleetBudget ?? (w.ships && !overrides ? 75 : RULES.budget);
  const relicCount = w.objectives?.total ?? w.relicCount ?? RULES.relicCount;
  const victoryTarget = w.objectives?.target ?? w.victoryTarget ?? RULES.victoryTarget;
  const { objectiveVisibility, deploymentBudgetPolicy, signalPropagation, signalStrategy } = w;
  const timeLimit = PublicRelics.timeLimit(w), cached = ruleViews.get(w);
  // Configuration records are flat, but tools and restored worlds can edit or
  // replace them. Check the actual inputs rather than relying on their identities.
  if (cached && cached.budgetFallback === budgetFallback && cached.relicCount === relicCount &&
      cached.victoryTarget === victoryTarget && cached.objectiveVisibility === objectiveVisibility &&
      cached.deploymentBudgetPolicy === deploymentBudgetPolicy && cached.signalPropagation === signalPropagation &&
      cached.signalStrategy === signalStrategy && cached.timeLimit === timeLimit &&
      sameRuleFields(overrides, cached.overrides, cached.overrideCount) &&
      sameRuleFields(skirmish, cached.result.scenario, cached.scenarioCount)) return cached.result;

  const selected = RULES;
  const law = matchLaw().spectralLaw;
  const scenario = skirmish && Object.freeze({ ...skirmish });
  const secure = Skirmish?.secureSkirmish(scenario?.id);
  const rules = { ...selected, ...overrides, version: selected.version,
    budget: overrides?.budget ?? budgetFallback, relicCount, victoryTarget,
    sensing: Object.freeze({ minSNR: SENSOR.minSNR, signalScale: SENSOR.signalScale, sensorPower: SENSOR.sensorPower,
      assumedAcceleration: SENSOR.assumedAcceleration,
      maxGain: 8, gainFloorWidth: .05, targeterDuty: SENSOR.targeterDuty,
      activeReferenceKm: law.activeReference, reflection: law.reflection,
      moduleCrossSection: law.moduleCrossSection, jamCeiling: law.jamCeiling, maxTaskBands: law.maxTaskBands,
      homeOnJamCap: law.homeOnJamCap, homeOnActiveCap: law.homeOnActiveCap }),
    ...(scenario ? { scenario,
      victoryPolicy: secure ?
        "Mobile defender wins by securing the relic on site or neutralizing attacker mobility; attacker wins at the finite limit or on loss of defender mobility or capture hardware." :
        "Mobile defender wins by extracting one relic or neutralizing attacker mobility; attacker wins at the finite limit or on loss of defender mobility or capture hardware." } : {}),
    ...(objectiveVisibility === "public-v1" ? { objectiveVisibility: "public-starting-sites-v1" } : {}),
    casualtyPolicy: selected.casualtyPolicy || "Destroyed non-warhead paid hardware counts once by original module identity. ALL warhead modules score zero, whether expended or intercepted; destroyed non-warhead missile support retains purchase-point value. Opposing totals are terminal-only.",
    timeLimitRanking: Object.freeze(scenario ? [secure ? "attacker-prevents-securing" : "attacker-prevents-extraction"] :
      ["extracted-relics", "opposing-destroyed-module-purchase-points", "draw"]),
    ...(timeLimit === null ? {} : { simulatedTimeLimit: timeLimit }),
  };
  if (deploymentBudgetPolicy === "exact-v1") {
    rules.defaultFleetPreset = FleetCatalogue.defaults[rules.budget] || "fitted-proposal";
    rules.deploymentBudgetPolicy = "exact-v1";
  }
  if (timeLimit === null) { delete rules.timeLimit; delete rules.simulatedTimeLimit; }
  rules.signatureLaw = law.id;
  if (signalPropagation === "instant-v1") {
    rules.signalPropagation = "instant-v1";
    rules.experiment = INSTANT_INFORMATION;
  }
  if (signalStrategy) rules.signalStrategy = signalStrategy;
  const result = Object.freeze(rules);
  const snapshot = overrides && { ...overrides };
  ruleViews.set(w, { budgetFallback, relicCount, victoryTarget, objectiveVisibility, deploymentBudgetPolicy,
    signalPropagation, signalStrategy, timeLimit, overrides: snapshot, overrideCount: snapshot ? Object.keys(snapshot).length : 0,
    scenarioCount: scenario ? Object.keys(scenario).length : 0, result });
  return result;
}
function surfaceWaived(w, ship, bodyId, at, guidance) {
  if (!guidance && PatternFlight.waiting(ship) && ship.systems?.surfaceAvoidance !== false) return false;
  return SurfaceAvoidance.waived(ship, bodyId, at, guidance);
}
const commandedFuse = (...args) => Intercept.commandedFuse(...args);
function timeLimitFor(w) {
  return PublicRelics.timeLimit(w);
}
const nextGridMark = time => WakeRules.nextMark(time, RULES.fixedPlanningWindow);
const nextFlybyMark = time => WakeRules.nextMark(time, RULES.minimumCommanderWindow);
const sideTurn = (w, side) => w.planningSchedule?.[side]?.sideTurn ?? w.turn;
const awaiting = (w, side) => w.planningSchedule?.[side]?.awaiting ?? true;
const createPlanningSchedule = () => WakeRules.createSchedule(SIDES, RULES.fixedPlanningWindow);
const nextPlanningStop = w => WakeRules.nextStop(w, SIDES);
const nextPlanningTick = w => w.planningSchedule ? nextFlybyMark(w.time) : Infinity;
function executionEnd(w, seconds) {
  const end = w.time + seconds, limit = timeLimitFor(w);
  return limit !== null && limit - end <= 1e-8 ? limit : end;
}
function materielDestroyed(w) {
  return PublicRelics.materialScore(w);
}
function finishTimeLimit(w) {
  PublicRelics.adjudicate(w, COSTS);
}
const publicRelicSites = PublicRelics.sites;
function interceptAPI(w) {
  const config = w.engagement?.config;
  return { ...systemApi,
    law: matchLaw(),
    guidanceCadence: .05,
    SENSOR: { ...SENSOR, ...Battle.laserConfig(config),
      rulesVersion: RULES.version,
      blastRadius: config?.blastRadius ?? SENSOR.blastRadius,
      fusePolicy: FUSE_POLICY,
      proximityRange: config?.proximityRange ?? SENSOR.proximityRange } };
}
const wrap = Combat.wrapAngle;
const finite = (x, name, limit = 1e9) => { if (!Number.isFinite(x) || Math.abs(x) > limit) throw new Error(`${name} must be finite and within ${limit}.`); };
function sideCheck(side) { if (!SIDES.includes(side)) throw new Error("Side must be a or b."); }
function objectiveFamilies(bodies, arrival, axis, count, context = {}) {
  const RULES = rulesFor(context);
  const invalid = () => { throw new Error("Invalid generated scenario: distinct planetary objective families require separated normal-space capture surfaces and valid arrival/gateway geometry."); };
  const star = bodies.find(b => b.kind === "star"), planets = bodies.filter(b => b.kind === "planet");
  if (!star || planets.length < count || new Set(bodies.map(b => b.id)).size !== bodies.length ||
    !Number.isFinite(axis) || !Number.isFinite(arrival.radius) || arrival.radius <= 0 ||
    !Space.SCALES[arrival.layer] || arrival.radius / Space.scale(arrival.layer) !== RULES.arrivalRadius ||
    RULES.arrivalRadius >= RULES.outerRadius ||
    Space.nodes(context).some(g => !Number.isFinite(g.anchor.x) || !Number.isFinite(g.anchor.y) ||
      g.upper !== g.lower + 1 || !Space.SCALES[g.lower] || !Space.SCALES[g.upper] ||
      Math.hypot(g.anchor.x, g.anchor.y) <= star.radius + Space.APERTURE ||
      Math.hypot(g.anchor.x, g.anchor.y) + Space.APERTURE >= RULES.outerRadius)) invalid();
  const families = planets.map(planet => {
    const members = [planet, ...bodies.filter(b => b.kind === "moon" && b.parentId === planet.id)];
    if (planet.parentId !== star.id || members.some(b => !Number.isFinite(b.radius) || b.radius <= 0 ||
      !Number.isFinite(b.orbitRadius) || b.orbitRadius <= 0 || !Number.isFinite(b.period) || b.period <= 0 ||
      !Number.isFinite(b.phase) || Math.abs(b.direction) !== 1)) invalid();
    // Radial envelopes prove separation for every orbital phase, including capture altitude.
    const shell = b => b.radius + RULES.captureAltitude;
    const moons = members.slice(1).sort((a, b) => a.orbitRadius - b.orbitRadius);
    let extent = shell(planet);
    for (const moon of moons) {
      if (moon.orbitRadius - shell(moon) <= extent) invalid();
      extent = moon.orbitRadius + shell(moon);
    }
    return { members, inner: planet.orbitRadius - extent, outer: planet.orbitRadius + extent };
  }).sort((a, b) => a.inner - b.inner);
  if (families.reduce((n, f) => n + f.members.length, 1) !== bodies.length) invalid();
  let edge = star.radius + RULES.captureAltitude;
  for (const family of families) {
    if (family.inner <= edge || family.outer >= RULES.arrivalRadius) invalid();
    edge = family.outer;
  }
  // Reject frames that would strip a coasting hull out of an otherwise valid capture orbit.
  validateBodyOrbits(bodies, context);
  return families;
}
const beamBodyPhases = new WeakMap();
function publicBeamObstacles(bodies, start, end, layer = 0, beam, poseAt = bodyPose) {
  if (layer !== 0) return [];
  let phase = beamBodyPhases.get(bodies);
  if (!phase || phase.at !== start || phase.poseAt !== poseAt) {
    const byId = new Map(bodies.map(b => [b.id, b])), speeds = new Map();
    function speed(body) {
      if (!speeds.has(body.id)) speeds.set(body.id, body.parentId ?
        speed(byId.get(body.parentId)) + Math.abs(TAU * body.orbitRadius / body.period) : 0);
      return speeds.get(body.id);
    }
    phase = { at: start, poseAt, rows: bodies.map(body =>
      ({ body, from: poseAt(bodies, body.id, start), speed: speed(body) })) };
    beamBodyPhases.set(bodies, phase);
  }
  const result = [];
  for (const { body, from, speed } of phase.rows) {
    // Every endpoint of the prescribed orbit stays inside this speed envelope.
    // The exact endpoint/swept-circle test still decides every retained candidate.
    const margin = body.radius + speed * Math.abs(end - start) + 1e-7;
    if (beam && (from.x < Math.min(beam.from.x, beam.to.x) - margin ||
      from.x > Math.max(beam.from.x, beam.to.x) + margin ||
      from.y < Math.min(beam.from.y, beam.to.y) - margin ||
      from.y > Math.max(beam.from.y, beam.to.y) + margin)) continue;
    result.push({ id: body.id, layer: 0, radius: body.radius, from,
      to: poseAt(bodies, body.id, end) });
  }
  return result;
}
function gravity(bodies, state, time, poseAt = bodyPose, out) {
  if (Space.layer(state) !== 0) {
    if (!out) return { x: 0, y: 0 };
    out.x = out.y = 0;
    return out;
  }
  const poses = poseAt.posesAt?.(time);
  let x = 0, y = 0;
  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i], p = poses ? poses[i] : poseAt(bodies, body.id, time, out);
    const dx = p.x - state.x, dy = p.y - state.y;
    const r = Math.max(body.radius, Math.hypot(dx, dy)), factor = body.mu / r ** 3;
    x += dx * factor; y += dy * factor;
  }
  if (!out) return { x, y };
  out.x = x; out.y = y;
  return out;
}
function integrate(bodies, state, time, dt, force = { x: 0, y: 0 }, mass = 1, maxSpeed = RULES.maxSpeed, poseAt = bodyPose) {
  const derivative = (s, t) => {
    const g = gravity(bodies, s, t, poseAt);
    return { x: s.vx, y: s.vy, vx: g.x + (mass > 0 ? force.x / mass : 0), vy: g.y + (mass > 0 ? force.y / mass : 0) };
  };
  const add = (s, d, h) => ({ layer: Space.layer(state),
    x: s.x + d.x * h, y: s.y + d.y * h, vx: s.vx + d.vx * h, vy: s.vy + d.vy * h });
  const a = derivative(state, time), b = derivative(add(state, a, dt / 2), time + dt / 2);
  const c = derivative(add(state, b, dt / 2), time + dt / 2), d = derivative(add(state, c, dt), time + dt);
  const next = {
    x: state.x + dt / 6 * (a.x + 2 * b.x + 2 * c.x + d.x),
    y: state.y + dt / 6 * (a.y + 2 * b.y + 2 * c.y + d.y),
    vx: state.vx + dt / 6 * (a.vx + 2 * b.vx + 2 * c.vx + d.vx),
    vy: state.vy + dt / 6 * (a.vy + 2 * b.vy + 2 * c.vy + d.vy),
  };
  return { ...Combat.limitSpeed(next, maxSpeed), layer: Space.layer(state) };
}
// Burnout/jink noise must not be predictable from the public catalogue seed:
// mix in the hidden placement seed (drive-burnout-v1 policy).
function hazardSeed(w) { return Physical.noiseWord(w.relicSeed >>> 0, [0xb0a7, w.seed >>> 0]); }
function initialPlan(side, bearing, arrival = { layer: RULES.arrivalLayer, speed: RULES.arrivalSpeed }, context = {}) {
  return Skirmish.plan(context, side, initialFleetPlan(side, bearing, arrival, context), bodyPose);
}
function create(seed = 1573, relicSeed = seed ^ 0x9e3779b9, options = {}) {
  const requestedRules = options.rulesVersion === undefined ? OrdinaryRules.DEFAULT_VERSION : options.rulesVersion;
  const law = OrdinaryRules.forVersion(requestedRules);
  if (!law) throw new Error(OrdinaryRules.versionError);
  if (options.fusePolicy !== undefined && !law.fusePolicies.includes(options.fusePolicy))
    throw new Error(`fusePolicy must be ${FUSE_POLICY}.`);
  if (options.arrivalScenario !== undefined && options.arrivalScenario !== "fold-arrival")
    throw new Error("arrivalScenario must be fold-arrival.");
  options = { ...options, rulesVersion: requestedRules };
  Skirmish?.validate({ ...options, seed });
  const scenario = options.scenario ?? options.skirmish?.id, secureSkirmish = Skirmish?.secureSkirmish(scenario);
  const skirmishDefaults = Skirmish?.defaultsFor(scenario) || {};
  if (Skirmish?.selected(options)) options = { ...options, relicCount: 1, victoryTarget: 1,
    objectiveVisibility: "public-v1", deploymentBudgetPolicy: "exact-v1",
    ...(secureSkirmish && (options.decisionCadence ?? "standard") === "standard" ?
      { executionWindow: options.executionWindow ?? skirmishDefaults.executionWindow } : {}),
    timeLimit: options.timeLimit ?? (secureSkirmish ? skirmishDefaults.timeLimit : 21600) };
  const RULES = rulesFor(options);
  if (!secureSkirmish && options.timeLimit != null && !RULES.timeLimits.includes(options.timeLimit))
    throw new Error("Game time limit must be null or 21600, 43200, 86400, 172800 simulated seconds.");
  if (options.objectiveVisibility !== undefined && !["public-v1", "hidden-v1"].includes(options.objectiveVisibility))
    throw new Error("objectiveVisibility must be public-v1 or hidden-v1.");
  const signalSelection = SignalStrategy.selection(options);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || !Number.isInteger(relicSeed)) throw new Error("Seeds must be unsigned 32-bit integers.");
  const decisionCadence = options.decisionCadence === undefined ? "standard" : options.decisionCadence;
  if (!["standard", "extended-tactical", "fixed-planning"].includes(decisionCadence))
    throw new Error("decisionCadence must be standard, extended-tactical or fixed-planning.");
  const budget = options.budget ?? RULES.budget;
  if (!Number.isInteger(budget) || budget < 25 || budget > 300 || budget % 5)
    throw new Error("Fleet budget must be 25–300 points in steps of 5; both sides receive the same allowance.");
  if (options.executionWindow !== undefined && (decisionCadence !== "standard" ||
    !Number.isInteger(options.executionWindow) || options.executionWindow < RULES.minimumCommanderWindow ||
    options.executionWindow > RULES.maxStrategicTurn || options.executionWindow % 30))
    throw new Error(`Execution window must be ${RULES.minimumCommanderWindow}–3600 seconds in steps of 30 with standard order windows.`);
  const relicCount = options.relicCount ?? RULES.relicCount, victoryTarget = options.victoryTarget ?? RULES.victoryTarget;
  const arrival = { layer: RULES.arrivalLayer, speed: RULES.arrivalSpeed,
    maxSpeed: RULES.maxArrivalSpeed, radius: RULES.arrivalRadius * Space.scale(RULES.arrivalLayer) };
  if (!Number.isInteger(relicCount) || relicCount < 1 || relicCount > 3 ||
    !Number.isInteger(victoryTarget) || victoryTarget < 1 || victoryTarget > relicCount) throw new Error("Use 1-3 relics and a victory target within that count.");
  const bodies = catalog(seed, options), rand = random(relicSeed);
  const axis = random(seed ^ 237)() * TAU;
  const drill = options.tutorialDrill;
  const pool = drill ? [] : objectiveFamilies(bodies, arrival, axis, relicCount, options);
  const placed = drill ? [] : Skirmish?.selected(options) ?
    [{ kind: "body", bodyId: "planet-4-moon-1", carrierId: null, moduleId: null, history: [] }] :
    Array.from({ length: relicCount }, () => {
    const family = pool.splice(Math.floor(rand() * pool.length), 1)[0];
    const body = family.members[Math.floor(rand() * family.members.length)];
    return { kind: "body", bodyId: body.id, carrierId: null, moduleId: null, history: [] };
  });
  const world = { schemaVersion: 2, rulesVersion: RULES.version, seed, relicSeed: relicSeed >>> 0, decisionCadence, time: 0, turn: 0, mode: "strategic", phase: "deployment",
    ...(decisionCadence === "fixed-planning" ? { planningSchedule: createPlanningSchedule() } : {}),
    ...(Skirmish?.selected(options) ? { skirmish: { id: options.scenario ?? options.skirmish.id, defenderSide: options.defenderSide ?? "a", bodyId: placed[0].bodyId } } : {}),
    rules: { version: RULES.version, budget, gatewayLayout: RULES.gatewayLayout,
      bodyOrbitPolicy: RULES.bodyOrbitPolicy, gravityPolicy: RULES.gravityPolicy,
      fusePolicy: FUSE_POLICY, relicHistoryPolicy: ORDINARY_RELIC_HISTORY_POLICY,
      deceptionOcclusionPolicy: DECEPTION_OCCLUSION_POLICY,
      ...(options.timeLimit == null ? {} : { timeLimit: options.timeLimit }),
      ...(options.executionWindow === undefined ? {} : { executionWindow: options.executionWindow }) },
    objectiveVisibility: options.objectiveVisibility ?? (options.deploymentBudgetPolicy === "exact-v1" ? "public-v1" : "hidden-v1"),
    ...(options.objectiveVisibility === "public-v1" || options.objectiveVisibility !== "hidden-v1" &&
      options.deploymentBudgetPolicy === "exact-v1" ? {
      publicStartingSites: placed.map(({ bodyId }) => ({ bodyId, initialEpoch: 0, knowledge: "public-starting-site" })) } : {}),
    ...(options.deploymentBudgetPolicy === "exact-v1" ? { deploymentBudgetPolicy: "exact-v1" } : {}),
    ...signalSelection,
    bodies,
    arrival, entryBearings: { a: axis, b: wrap(axis + Math.PI) }, ships: [], plans: { a: null, b: null },
    deploymentZones: { a: { centre: axis, halfWidth: Math.PI / 4 }, b: { centre: wrap(axis + Math.PI), halfWidth: Math.PI / 4 } },
    ...(placed.length === 1 ? { relic: placed[0] } : { relics: placed }),
    objectives: { total: placed.length, target: drill ? 0 : victoryTarget, score: { a: 0, b: 0 } },
    sites: {}, relicHistory: [], history: {}, intel: Object.fromEntries(SIDES.map(s => [s, { bearings: [], contacts: [], candidates: [], fix: null, nextId: 1 }])),
    pendingReports: [], nextSense: 0, events: [], winner: null, engagement: null, tacticalFrame: null, quietSince: null };
  if (world.skirmish) Skirmish?.configure(world, bodyPose, options);
  if (drill) {
    drill(world, createHull, Game.defaultOrders);
    registerDeploymentHardware(world);
    finishDeployment(world);
    world.turn = 1;
  } else Bubbles.settle(world.contactBubbles = Bubbles.create(), world.ships, 0);
  return world;
}
function ownSiteReading(w, side, bodyId) {
  const sites = ((w.siteReadings ||= {})[side] ||= {});
  return sites[bodyId] ||= { contestSeconds: 0, contestSince: null, contestShips: [] };
}
// Eligible module tasks publish scalars into side-owned memory before a pause,
// task replacement or lost hull can discard their last local measurement.
function noteSiteSample(w, ship, work, at) {
  const row = ownSiteReading(w, ship.side, work.bodyId);
  if (row.at > at || row.at === at && row.excavation >= work.excavation) return;
  row.at = at; row.excavation = work.excavation; row.shipId = ship.id;
}
function restoreActiveSiteReadings(w) {
  if (!w.relic && !w.relics) return;
  const seed = (ship, work) => {
    if (work?.active && work.bodyId && Number.isFinite(work.lastAt) && Number.isFinite(work.excavation))
      noteSiteSample(w, ship, work, work.lastAt);
  };
  for (const ship of w.ships) {
    seed(ship, ship.extraction);
    for (const module of ship.inventory) seed(ship, module.captureState?.extraction);
  }
}
// Contest intervals follow own state changes, independently of measurement age.
function noteSiteContest(w, e) {
  const at = e.at ?? e.time ?? w.time, sites = ((w.siteReadings ||= {})[e.side] ||= {});
  for (const [bodyId, row] of Object.entries(sites)) if (bodyId !== e.bodyId && row.contestShips.includes(e.shipId)) {
    row.contestShips = row.contestShips.filter(id => id !== e.shipId);
    if (!row.contestShips.length) { row.contestSeconds += Math.max(0, at - row.contestSince); row.contestSince = null; }
  }
  const row = ownSiteReading(w, e.side, e.bodyId);
  const contested = e.status === "contested" && e.reason === "opposing-excavation-interference";
  if (contested && !row.contestShips.includes(e.shipId)) {
    if (!row.contestShips.length) row.contestSince = at;
    row.contestShips.push(e.shipId);
  } else if (!contested && row.contestShips.includes(e.shipId)) {
    row.contestShips = row.contestShips.filter(id => id !== e.shipId);
    if (!row.contestShips.length) { row.contestSeconds += Math.max(0, at - row.contestSince); row.contestSince = null; }
  }
}
function siteReadings(w, side) {
  const sites = w.siteReadings?.[side] || {}, result = {};
  for (const [bodyId, row] of Object.entries(sites)) result[bodyId] = { ...row, contestShips: row.contestShips.slice() };
  return result;
}
// Legacy forecasts own their mutable state, but need neither causal history
// nor another receiver's private contact picture.
function* detachLegacyPlanningWorld(w, side, captureKnowledge) {
  const opposing = new Set(w.ships.filter(ship => ship.side !== side).map(ship => ship.id));
  const source = { ...w, ships: w.ships.map(ship => Fleet.stripForPlanning(ship, opposing.has(ship.id))) };
  if (w.history) source.history = {};
  delete source.exposureSchedulePrefixes;
  if (w.moduleHistory) source.moduleHistory = {};
  if (w.engagement?.journal || w.engagement?.config?.moduleHistories) source.engagement = { ...w.engagement,
    ...(w.engagement.journal ? { journal: [] } : {}),
    ...(w.engagement.config?.moduleHistories ? { config: { ...w.engagement.config, moduleHistories: {} } } : {}) };
  if (w.tacticalFrame?.contacts) source.tacticalFrame = { ...w.tacticalFrame,
    contacts: w.tacticalFrame.contacts.filter(contact => !opposing.has(contact.ownerId)) };
  if (w.intel) source.intel = Object.fromEntries(Object.entries(w.intel).map(([key, intel]) =>
    [key, key === side || !intel?.contacts ? intel : { ...intel, contacts: [] }]));
  delete source.contactBubbles;
  if (captureKnowledge)
    Object.assign(source, forecastOwnCargo(w, side), { sites: {}, relicHistory: [], events: [] });
  const copy = yield* cloneJSONWork(source);
  if (w.contactBubbles) copy.contactBubbles = Bubbles.detach(w.contactBubbles);
  planningSideByWorld.set(copy, side);
  return copy;
}
// Live replay observes this one module instance through a process-wide registry
// (replay-live-hooks.cjs), so load order can never create a second engine copy.
function liveReplay(w, method, ...args) { globalThis[Symbol.for("cbeams.liveReplayHooks")]?.dispatch(w, method, ...args); }
function record(w, type, details = {}, noticeFields) {
  if (!type.startsWith("combat-") && /relic|extract|captur|translation|burnout|destroy|surface-impact|immobile|time-limit|concession|field|terminal/.test(type))
    truthObservers.get(w)?.event(details.at ?? details.time ?? w.time, type, details);
  if (["surface-impact", "drive-burnout", "translation"].includes(type))
    truthObservers.get(w)?.systemLoss(w, details.at ?? details.time ?? w.time, type, details);
  w.events.push({ time: w.time, type, ...details });
  if (type === "translation" && w.foldTransitMilestones) {
    // Earned milestones outlive the bounded event log, and publish with the accepted boundary.
    for (const ref of foldTransitEvidence(w.events.at(-1)))
      if (!w.foldTransitMilestones.includes(ref)) w.foldTransitMilestones.push(ref);
  }
  liveReplay(w, "event", w.events.at(-1));
  if (type === "combat-fire" && details.shipId) FireControlFeedback.noteEmission(w, details);
  if (type === "combat-light-received" && details.shipId && Number.isFinite(details.incidenceBearing))
    Reactions.noteIncomingLight(w, details);
  PublicRelics.noteLoss(w, type, details);
  if ((w.turnReport || w.planningSchedule) && !details.truthOnly) for (const side of SIDES) {
    if (details.side && details.side !== side) continue;
    const report = w.planningSchedule?.[side]?.execution?.report ?? w.turnReport?.sides[side];
    if (!report) continue;
    report.counts[type] = (report.counts[type] || 0) + 1;
    if (details.shipId) {
      const ship = report.ships[details.shipId] ||= { counts: {}, firstAt: details.at ?? w.time, lastAt: details.at ?? w.time };
      ship.counts[type] = (ship.counts[type] || 0) + 1;
      ship.firstAt = Math.min(ship.firstAt, details.at ?? w.time);
      ship.lastAt = Math.max(ship.lastAt, details.at ?? w.time);
    }
    // Captain failures stay must-see for the whole turn, beyond the bounded notice ring.
    if (type === "captain-attention" && details.shipId) {
      const row = (report.captainAttention ||= {})[details.shipId] ||= { count: 0, firstAt: details.at ?? w.time };
      Object.assign(row, { count: row.count + 1, lastAt: details.at ?? w.time, status: details.status ?? null,
        error: details.error ?? null, commandRevision: details.commandRevision,
        ...Object.fromEntries(["inputBytes", "limitBytes", "omitted", "recovery", "rewakeAt", "diagnostic"]
          .filter(key => details[key] !== undefined).map(key => [key, clone(details[key])])),
        ...(details.issues?.[0] ? { issue: Object.fromEntries(["code", "path", "message", "recovery"]
          .filter(key => details.issues[0][key] !== undefined).map(key => [key, details.issues[0][key]])) } : {}) });
    }
    // A surface-safety override of a standing flight stays must-see for the whole turn: which plan, why, recovery.
    if (type === "captain-decision" && details.shipId && details.activity?.id === "surface-safety" && details.activity.trigger?.forecast) {
      const t = details.activity.trigger;
      (report.surfaceOverrides ||= {})[details.shipId] = { at: details.at ?? w.time, bodyId: t.bodyId ?? null,
        ...(t.overrode ? { overrode: clone(t.overrode) } : {}), forecast: Object.fromEntries(["status", "minClearanceKm", "minClearanceAt",
          "requiredKm", "impactAt", "reason", "horizonSeconds"].filter(k => t.forecast[k] !== undefined).map(k => [k, t.forecast[k]])),
        ...(t.escape ? { escape: clone(t.escape) } : {}),
        reason: t.reason ?? null, recovery: t.recovery ?? null, status: details.status ?? null };
    }
    // Bounded per-hull captain trace: what fired, its own-state trigger, what it applied and the result.
    if (["captain-decision", "captain-doctrine-log", "captain-attention", "captain-thinking", "captain-wake-suppressed", "captain-md1-suppressed",
      "captain-result-dropped", "captain-escape-blocked", "captain-surface-deferred", "captain-return-armed", "captain-return-cancelled",
      "captain-return-blocked", "captain-heat-guard-blocked", "captain-rule-suppressed", "captain-reflex-waiting"].includes(type) && details.shipId && details.activity) {
      const trace = (report.captainActivity ||= {})[details.shipId] ||= { entries: [], omitted: 0 };
      const a = details.activity, t = a.trigger;
      const blocked = ["captain-wake-suppressed", "captain-result-dropped", "captain-escape-blocked", "captain-return-blocked",
        "captain-rule-suppressed", "captain-heat-guard-blocked"].includes(type) ||
        type === "captain-attention" || t?.rejectedWrites?.length;
      if (a.replacedOrder || blocked) {
        const old = trace.intervention;
        const count = (old?.count || 0) + 1;
        if (old?.flightChanged && a.resumeStatus === "resumed") {
          old.count = count;
          old.resumeStatus = "resumed";
        } else if (old?.flightChanged && !a.flightChanged && type !== "captain-return-blocked") old.count = count;
        else trace.intervention = { count, at: details.at ?? w.time,
          trigger: { event: t?.event || a.source?.replace(/^response:/, "") || type, ...(a.id ? { ruleId: a.id } : {}),
            ...((Number.isFinite(t?.value) || typeof t?.value === "string" || Number.isFinite(t?.shield) || Number.isFinite(t?.hpLoss)) ?
              { value: t.shield ?? t.hpLoss ?? t.value } : {}),
            ...((Number.isFinite(t?.threshold) || typeof t?.threshold === "string" || Number.isFinite(t?.below)) ?
              { threshold: t.below ?? t.threshold } : {}) },
          action: a.applied || (blocked ? details.status === "suppressed" ? "suppressed" : "blocked" : "orders changed"),
          replacedOrder: a.replacedOrder ?? null, resumeStatus: a.resumeStatus ||
            (type === "captain-return-blocked" ? "manual-review-required" : "standing-retained"),
          ...(a.flightChanged || type === "captain-return-blocked" ? { flightChanged: true } : {}) };
      }
      trace.entries.push({ at: details.at ?? w.time, ...clone(details.activity), status: details.status ?? null,
        ...(details.error ? { error: details.error } : {}),
        ...(details.diagnostic ? { diagnostic: clone(details.diagnostic) } : {}) });
      if (trace.entries.length > 8) { trace.entries.shift(); trace.omitted++; }
    }
    if (!["combat-fire", "combat-shield", "combat-damage", "combat-light-received", "combat-fire-withheld"].includes(type)) {
      report.notices.push({ time: details.at ?? w.time, type, ...clone(noticeFields ? { ...details, ...noticeFields } : details) });
      if (report.notices.length > 100) { report.notices.shift(); report.omittedNotices++; }
    }
  }
  if (w.events.length > 500) {
    // Late receipts after a finish must not prune the public terminal reason out of the bounded log.
    const terminal = w.phase === "complete" ? w.events.findLast(event => TERMINAL_EVENTS.includes(event.type)) : null;
    w.events.splice(0, w.events.length - 500);
    if (terminal && !w.events.includes(terminal)) { w.events.shift(); w.events.unshift(terminal); }
  }
}
const TERMINAL_EVENTS = ["relic-extracted", "no-capture-hardware", "concession", "simulated-time-limit", "time-limit", "drill-fleet-destroyed",
  "drill-threat-neutralized", "drill-weapons-lost", "drill-stalemate", "drill-bastion-lost", "drill-salvo-defeated",
  "drill-strike-spent", "drill-time-limit", "drill-courier-damaged", "drill-fold-space-complete", "holds-the-field", "both-sides-immobile", "side-immobile",
  "no-relics-remaining", "skirmish-defender-immobile", "skirmish-attacker-neutralized", "skirmish-capture-hardware-destroyed", "skirmish-time-limit", "skirmish-relic-secured", "skirmish-relic-denied"];
function validationError(code, issues) {
  return Object.assign(new Error(issues.map(i => `${i.shipId ? i.shipId + ": " : ""}${i.message}`).join(" ")),
    { status: 400, code, issues });
}
const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);
function weaponEvidence(target, ship) {
  const missing = [];
  if (!target || !ship || target.ownerId !== ship.id) missing.push("receiving-ship-contact-required");
  if (target && ship && !Space.sameLayer(ship, target)) missing.push("same-layer-required");
  if (target?.kind !== "track" || !Number.isFinite(target?.observations) || target.observations < 2)
    missing.push("two-weapon-ranging-observations-required");
  if (!target || ![target.x, target.y, target.vx, target.vy, target.epoch, target.positionSigma, target.velocitySigma].every(Number.isFinite))
    missing.push("finite-ranged-state-required");
  return { designationEligible: missing.length === 0, missing,
    observations: Number.isFinite(target?.observations) ? target.observations : null, requiredObservations: 2,
    meaning: "Firing-evidence qualification, not a restriction on standing fleet designation. Range, pointing, uncertainty and safety still apply.",
    recovery: missing.length ? "Keep the known fleet target as standing intent. Acquire or await a delivered ranged enemy track; navigation/operation estimates alone cannot authorize firing." :
      "Target evidence qualifies. Inspect the per-module engagement forecast for firing constraints." };
}
function requireEliminateTarget(w, side, ship, order, path) {
  if (order?.firePolicy !== "eliminate" || order.mode === "track" && order.targetId) return;
  const ready = contactsFor(w, side).filter(c => c.kind === "track" && !c.mergedInto && !c.supersededBy && Space.sameLayer(ship, c) &&
    (c.deliveredAt ?? -Infinity) <= w.time).map(c => c.id);
  throw commandError([{ code: "ELIMINATE_TARGET_REQUIRED", shipId: ship.id, path: `${path}.targetId`,
    message: `Eliminate mode fires across a target's uncertainty zone and requires one designated enemy target first (${order.mode === "auto" && !order.targetId ? "currently on automatic targeting" : `mode ${formatScalar(order.mode)} has ${order.targetId ? "that" : "no"} target`}).`,
    acceptableContactIds: [...new Set(ready)].slice(0, 8),
    recovery: ready.length ? `Set laser {mode:"track", targetId:${quoteText(ready[0])}, firePolicy:"eliminate"} (delivered ranged enemies: ${[...new Set(ready)].slice(0, 4).join(", ")}), or keep automatic targeting with firePolicy:"standard".` :
      'No delivered ranged enemy track is available to designate; keep automatic targeting with firePolicy:"standard" and designate once a ranged enemy track is delivered.' }]);
}
function validateEliminateTarget(w, side, ship, order, path) {
  const pool = contactsFor(w, side);
  for (const [index, id] of (order.targetIds || [order.targetId]).entries()) {
    const target = PlayState.resolveReceiverContact(ctx.contactDecisionView(w, side, pool), id, ship.id).contact ??
      knownCombatTarget(w, side, id, pool, true);
    if (!target || !["track", "bearing"].includes(target.kind) || w.ships.some(s => s.side === side && s.id === id))
      throw validationError("INVALID_COMMAND", [{ code: "UNKNOWN_OR_FRIENDLY_TARGET", shipId: ship.id,
        path: order.targetIds ? `${path}.targetIds[${index}]` : `${path}.targetId`,
        message: "Choose a known fleet contact, not an unknown ID or authenticated friendly navigation/cargo.",
        recovery: "Inspect delivered fleet contacts. A known contact can be standing intent while its receiver track is unavailable." }]);
  }
}
function knownCombatTarget(w, side, id, pool = contactsFor(w, side), identityOnly = false) {
  const view = ctx.contactDecisionView(w, side, pool);
  // Standing intent can name delivered evidence whose newer projected state is not yet usable.
  const current = PlayState.resolveReceiverContact(view, id, null, { identityOnly });
  if (current.contact || current.ambiguous) return current.contact;
  const retired = new Map();
  return ContactTargeting.resolveReference(id, { at: w.time, receivers: view.own,
    contactsFor: s => {
      const records = view.intelFor(s.id)?.retiredContacts;
      if (!retired.has(records)) retired.set(records, Object.values(records || {})
        .map(c => ({ ...c, ownerId: ContactTargeting.pictureOwner(s), mergedInto: null, supersededBy: null })));
      return retired.get(records);
    } }).contact;
}
function targetSource(ship, target, at, explain = false) {
  if (!target) return { source: "none", evidenceAge: null, reason: "none-yet",
    standing: "Wait for a usable own or relayed delivered track; no estimate is sent with this order." };
  return { source: Combat.contactSource(target, ship.id), contactId: target.id,
    evidenceAge: at - Combat.contactEvidenceEpoch(target),
    observedAt: Combat.contactEvidenceEpoch(target), deliveredAt: target.deliveredAt,
    originId: target.estimateReceiverId ?? target.originReceiverId ?? target.measurement?.originReceiverId ??
      target._measurement?.originReceiverId ?? target.origin?.observerId ?? target.ownerId,
    ...(explain ? { selection: "Freshest delivered receiver-local evidence matching this designation; own sensing breaks equal-age ties. Target priority order is unchanged." } : {}),
    relayLatency: target.provenance ? (target.provenance.availableAt ?? target.deliveredAt) - target.provenance.sentAt : 0,
    positionSigma: target.positionSigma, velocitySigma: target.velocitySigma };
}
const receiverCaches = new WeakMap();
function receiverCombatContacts(ship, contacts, at, origin = 0, publication = false) {
  if (ship.contactBubbleVersion === 20) {
    const rawContacts = Fleet.contactsOf(ship);
    const bubbleInput = Combat.isBubbleScopedContacts?.(contacts);
    const cache = receiverCaches.get(contacts);
    if (!origin && rawContacts && cache) {
      let byInput = cache.get(contacts);
      if (!byInput) cache.set(contacts, byInput = new Map());
      const key = publication ? `p:${ship.id}` : ship.id;
      const cached = byInput.get(key);
      if (cached) return cached;
      let aliasIndex = cache.get(rawContacts);
      if (!aliasIndex) {
        aliasIndex = contactAliasIndex(ship, Fleet);
        cache.set(rawContacts, aliasIndex);
      }
      const byId = new Map();
      for (let i = 0; i < contacts.length; i++) {
        const q = contacts[i];
        if ((bubbleInput || q.ownerId === ship.id) && !q.mergedInto && !q.supersededBy && Fleet.passiveVisible(ship, q)) byId.set(q.id, q);
      }
      for (const source of Object.values(rawContacts)) {
        const q = publication ? Fleet.deliveredContact(ship, source) : source;
        if (q.mergedInto || q.supersededBy || !Fleet.passiveVisible(ship, source)) continue;
        const old = byId.get(q.id);
        if (!old || Combat.contactEvidenceEpoch(q) >= Combat.contactEvidenceEpoch(old)) byId.set(q.id, q);
      }
      const list = [];
      for (const q of byId.values()) {
        const extra = aliasIndex.get(q.id);
        const aliases = !extra?.length && !q.mergedFrom?.length ? (q.aliases ? [...new Set(q.aliases)] : []) :
          [...new Set([...(q.aliases || []), ...(q.mergedFrom || []), ...(extra || [])])];
        list.push({ ...q, ownerId: ship.id, aliases });
      }
      byInput.set(key, list);
      return list;
    }
    const byId = new Map();
    for (let i = 0; i < contacts.length; i++) {
      const q = contacts[i];
      if ((bubbleInput || q.ownerId === ship.id) && !q.mergedInto && !q.supersededBy && Fleet.passiveVisible(ship, q)) byId.set(q.id, q);
    }
    for (const source of Object.values(rawContacts || {})) {
      const q = publication ? Fleet.deliveredContact(ship, source) : source;
      if (q.mergedInto || q.supersededBy || !Fleet.passiveVisible(ship, source)) continue;
      const local = origin ? contactClock(q, -origin) : q, old = byId.get(q.id);
      if (!old || Combat.contactEvidenceEpoch(local) >= Combat.contactEvidenceEpoch(old)) byId.set(q.id, local);
    }
    const aliases = contactAliasIndex(ship, Fleet);
    const list = [];
    for (const q of byId.values()) {
      const extra = aliases.get(q.id);
      const merged = !extra?.length && !q.mergedFrom?.length ? (q.aliases ? [...new Set(q.aliases)] : []) :
        [...new Set([...(q.aliases || []), ...(q.mergedFrom || []), ...(extra || [])])];
      list.push({ ...q, ownerId: ship.id, aliases: merged });
    }
    return list;
  }
  const projections = origin ? undefined : planningReceiverProjections.get(ship)?.joins;
  const key = contacts.length ? contacts : emptyPlanningContacts;
  const previous = projections?.get(key);
  if (previous && at >= previous.at && at < previous.until) return previous.contacts;
  const delivered = guidanceContactAliases(ship, Object.values(Fleet.contactsOf(ship) || {}))
    .map(c => ({ ...(origin ? contactClock(c, -origin) : c), ownerId: ship.id }));
  const merged = Combat.mergeDeliveredContacts(ship, contacts, delivered, at);
  if (projections) {
    let from = -Infinity, until = Infinity;
    for (const list of [contacts, delivered]) for (const contact of list) {
      if (contact.deliveredAt <= at) from = Math.max(from, contact.deliveredAt);
      else if (contact.deliveredAt > at) until = Math.min(until, contact.deliveredAt);
    }
    projections.set(key, { at: from, until, contacts: merged });
  }
  return merged;
}
function observedFireControl(w, ship, target, contacts, patch = {}, moduleId, orders, memo) {
  const source = targetSource(ship, target, w.time);
  if (!ship?.inventory.some(m => m.type === "laser" && m.hp > 0)) return { ...source,
    eligible: false, reasons: ["no-live-lasers"] };
  const mission = { ...ship.systems.laser, ...patch, enabled: true, mode: "track", targetId: target.id,
    targetIds: null, pinExpiresAt: null };
  let subject = { ...ship, systems: { ...ship.systems, laser: mission },
    inventory: ship.inventory.map(m => m.type === "laser" ? { ...m, mission: { ...(m.mission || mission), ...patch,
      enabled: true, mode: "track", targetId: target.id, targetIds: null, pinExpiresAt: null } } : m) };
  if (orders) {
    const systems = { ...ship.systems };
    for (const [type, fields] of Object.entries(orders.systems || {}))
      systems[type] = patchSystemOrder(ship.systems[type], fields);
    subject = { ...ship, systems, inventory: ship.inventory.map(m => {
      let mission = m.mission;
      if (["laser", "shield"].includes(m.type)) mission = groupModuleMission(ship, m, orders);
      else if (Object.hasOwn(orders.moduleMissions || {}, m.id) && orders.moduleMissions[m.id] === null) mission = null;
      return { ...m, ...(mission !== undefined ? { mission } : {}) };
    }) };
  }
  const forecast = Intercept.engagement(subject, target, w.time, interceptAPI(w),
    { bodies: w.bodies, contacts: contacts.filter(c => c.ownerId === ship.id), memo,
      ...(({ friendlies: Fleet.friendlyFrame(w, ship) })) });
  const modules = forecast.modules.filter(m => !moduleId || m.moduleId === moduleId);
  const eligible = modules.some(m => m.eligible);
  const obstruction = modules.find(m => m.withheldReasons.includes("friendly-beam-obstruction"))?.friendlyObstruction;
  const occlusion = modules.find(m => m.withheldReasons.includes("target-occluded"))?.visibility;
  const reach = modules.find(m => m.withheldReasons.includes("pulse-reach"))?.reach;
  const batteries = [];
  for (const m of modules) {
    const row = { eligible: m.eligible, reasons: m.withheldReasons,
      standardProbability: { result: m.firePolicy === "eliminate" ? "not-applied" : Number.isFinite(m.hitProbability) ?
        m.hitProbability >= SENSOR.hitThreshold ? "passed" : "blocked" : "unknown",
        value: m.hitProbability ?? null, threshold: SENSOR.hitThreshold, policy: m.firePolicy ?? null,
        basis: m.probabilityBasis ?? "not-evaluated", evaluatedAt: w.time,
        contactId: m.engagedContactId ?? target.id, evidenceEpoch: m.evidenceEpoch ?? null,
        predictedAt: Number.isFinite(m.intercept?.delay) ? w.time + m.intercept.delay : null,
        predictedSigmaKm: m.predictedSigma ?? null, aimPattern: m.aimPattern ?? null,
        aimSample: m.aimSample ?? null, aimNormalizedRadius: m.aimNormalizedRadius ?? null },
      ...(m.engagedContactId ? { engagedContactId: m.engagedContactId } : {}),
      ...(m.engagement ? { engagement: m.engagement } : {}),
      ...(m.cadence ? { cadenceReadyAt: m.cadence.readyAt } : {}),
      ...(m.visibility?.blocker ? { blocker: m.visibility.blocker } : {}),
      ...(m.friendlyObstruction ? { friendlyObstruction: {
        blocker: m.friendlyObstruction.blocker, relation: m.friendlyObstruction.relation } } : {}),
      laneClearance: m.intercept ? m.visibility?.status === "no-solution" || m.friendlyObstruction ? "blocked" : "clear" : "unknown",
      ...(m.reach || m.intercept ? { reach: { result: m.withheldReasons.includes("pulse-reach") ? "blocked" : "passed",
        ...(m.reach || { rangeKm: m.intercept.range, limitKm: 2000, shortfallKm: 0 }) } } : {}) };
    let entry = batteries.find(b => deepEqual(b.row, row));
    if (!entry) { entry = { row, out: { ...row, moduleIds: [] } }; batteries.push(entry); }
    entry.out.moduleIds.push(m.moduleId);
  }
  const result = { ...source, eligible,
    evaluatedAt: w.time,
    batteries: batteries.map(b => b.out),
    ...(!eligible && (obstruction?.blocker || occlusion?.blocker) ? {
      blocker: obstruction?.blocker || occlusion.blocker } : {}),
    ...(!eligible && reach ? { reach } : {}),
    estimatedHitProbability: Math.max(0, ...modules.map(m => m.hitProbability || 0)),
    reasons: [...new Set(modules.flatMap(m => m.withheldReasons))], conditional: true,
    ...(forecast.modules.some(m => m.cadence) ? { cadenceReadyAt: Math.min(...forecast.modules.filter(m => m.cadence).map(m => m.cadence.readyAt)) } : {}),
    basis: "Conditional designation forecast; schedules, cadence and safety still apply. A cadenceReadyAt within one fire-control cycle is a normal re-poll wait, not a block. Not a launched shot.",
    unchecked: forecast.unchecked };
  const strongest = modules.filter(m => Number.isFinite(m.hitProbability))
    .sort((a, b) => b.hitProbability - a.hitProbability)[0];
  if (strongest) result.probabilitySummary = {
    aggregation: "maximum selected-aim probability across assessed own laser modules",
    policy: strongest.firePolicy, basis: strongest.probabilityBasis, evaluatedAt: w.time,
    contactId: strongest.engagedContactId ?? target.id, evidenceEpoch: strongest.evidenceEpoch,
    predictedAt: Number.isFinite(strongest.intercept?.delay) ? w.time + strongest.intercept.delay : null,
    predictedSigmaKm: strongest.predictedSigma ?? null, aimPattern: strongest.aimPattern,
    aimSample: strongest.aimSample, aimNormalizedRadius: strongest.aimNormalizedRadius,
  };
  if (!orders) {
    const standing = observedFireControl(w, ship, target, contacts, {}, moduleId, {}, memo);
    result.standing = { evaluatedAt: w.time, eligible: standing.eligible, batteries: standing.batteries,
      reasons: standing.reasons, unchecked: standing.unchecked,
      ...(standing.blocker ? { blocker: standing.blocker } : {}),
      ...(standing.reach ? { reach: standing.reach } : {}),
      estimatedHitProbability: standing.estimatedHitProbability,
      ...(standing.cadenceReadyAt !== undefined ? { cadenceReadyAt: standing.cadenceReadyAt } : {}) };
  }
  return result;
}
function topologyCueNotice(w, row, at = w.time) {
  record(w, "module-cue-cleared", { time: at, ...row, reason: "receiver-changed",
    recovery: "Retask these physical modules using this hull's own delivered contact IDs. Whole-system fields update existing groups; explicit groups replace assignments." });
}
function patchSystemOrder(previous, fields, write, clamp = true) {
  if (fields.maxEvidenceAge != null && (!Number.isFinite(fields.maxEvidenceAge) || fields.maxEvidenceAge < 0 ||
    fields.maxEvidenceAge > 86400)) throw new Error("Laser maxEvidenceAge must be null or 0..86400 seconds.");
  return Commands.mergeMission(previous, clone(fields), write, clamp);
}
function groupModuleMission(ship, m, group) {
  const hull = group?.systems?.[m.type] ? patchSystemOrder(ship.systems[m.type], group.systems[m.type]) : ship.systems[m.type];
  return Commands.patchModuleMission(m, m.mission, group, Commands.resetsModule(group, m) ? clone(hull) : hull, patchSystemOrder);
}
const { isDeepStrictEqual: sameMission } = require("node:util");
const taskTypes = ["sensor", "deceiver"];
const hasRemoval = (stacks, operation) => operation.remove && MissionLedger.has(stacks, operation.remove);
function doctrineOperation(ship, at) {
  const definition = ship.captain?.doctrineState?.active;
  const remove = { ownerKind: "doctrine", ownerShipId: ship.id };
  return { remove, add: { ...remove, ownerId: definition, purpose: "doctrine", startedAt: at, expiry: { kind: "doctrine-review" },
    owner: { kind: "reflex", id: `$doctrine:${definition}`, at } } };
}
function planDoctrineMissions(ship, group, operation = doctrineOperation(ship), inspectBase = false) {
  const hull = {}, modules = new Map(), synced = new Map(), tasks = new Map();
  const repair = type => operation.repair?.(type);
  const projectStack = stacks => inspectBase && !!stacks || hasRemoval(stacks, operation);
  for (const type of new Set([...Object.keys(group.systems || {}), ...Object.keys(ship.missionLayers || {}),
    ...(operation.repair ? ["sensor", "deceiver", "laser", "shield"] : [])])) {
    if (type === "surfaceAvoidance") continue;
    const fields = group.systems?.[type], stacks = ship.missionLayers?.[type];
    if (!fields && !repair(type) && !projectStack(stacks)) continue;
    hull[type] = MissionLedger.plan(ship.systems[type], stacks,
      fields && ((base, write) => patchSystemOrder(base, fields, (field, groupId) => {
        if (groupId === undefined && field !== "groups") write(field);
      }, type !== "sensor")), operation, ship.systemOwners?.[type], type === "sensor" ? MissionLedger.constrainSensor : undefined, repair(type));
  }
  for (const type of taskTypes) {
    const authored = group.systems?.[type];
    const { excludeFromFusion: _exclude, ...sensorTask } = authored || {};
    const patch = type === "sensor" && authored ? (Object.keys(sensorTask).length ? sensorTask : undefined) : authored;
    const local = m => group.moduleMissions?.[m.id];
    if (!patch && !repair(type) && !ship.inventory.some(m => m.type === type && (local(m) !== undefined || projectStack(m.taskLayers)))) continue;
    const previous = ship.systems[type].groups, replacing = Object.hasOwn(patch || {}, "groups");
    const assignment = (groups, id) => {
      const task = Array.isArray(groups) && groups.find(g => g.moduleIds.includes(id));
      if (!task) return {};
      const { moduleIds, ...settings } = task;
      return Physical.normalizeArcSettings(type === "deceiver" ? Commands.normalizeDeceiver(settings) : settings);
    };
    const constrain = type === "sensor" ? MissionLedger.constrainSensor : undefined;
    const row = hull[type] ||= MissionLedger.plan(ship.systems[type], ship.missionLayers?.[type], null, operation,
      ship.systemOwners?.[type], constrain);
    const assemble = (key, order) => {
      const groups = [];
      const { groups: _, excludeFromFusion, ...fallback } = row[key];
      const members = [...tasks].filter(([m]) => m.type === type);
      if (!members.some(([, task]) => task[key].id !== undefined)) return groups;
      for (const [m, taskRow] of members) {
        const value = taskRow[key];
        const settings = value.id !== undefined ? value : { ...fallback, ...value, id: `${type}-all`, name: `All ${type}s` };
        if (type === "sensor") {
          settings.policy ??= "coverage";
          settings.focusWidth ??= Math.min(settings.width, .7);
        }
        let task = groups.find(g => sameMission(g.settings, settings));
        if (!task) groups.push(task = { settings, ids: [] });
        task.ids.push(m.id);
      }
      const ordering = new Map((order || []).map((g, i) => [g.id, i]));
      groups.sort((a, b) => (ordering.get(a.settings.id) ?? Infinity) - (ordering.get(b.settings.id) ?? Infinity));
      const used = new Set();
      return groups.map(({ settings, ids }) => {
        let id = settings.id;
        if (used.has(id)) { id = `${id}:${ids[0]}`; while (used.has(id)) id += ":"; }
        used.add(id);
        return { ...settings, id, moduleIds: ids };
      });
    };
    for (const m of ship.inventory) if (m.type === type) {
      const { excludeFromFusion, ...implicitSensor } = type === "sensor" ? ship.systems.sensor : {};
      const current = previous === undefined ? (type === "sensor" ? implicitSensor : ship.systems[type]) : assignment(previous, m.id);
      const exact = type === "deceiver" ? Commands.normalizeModuleTask(local(m)) : local(m);
      tasks.set(m, MissionLedger.inheritModuleOwners(MissionLedger.plan(current, m.taskLayers, (patch || exact !== undefined) && ((base, write) => {
        let next = base;
        if (replacing) {
          next = assignment(patch.groups, m.id);
          // A scoped reflex copies independent groups for schema completeness, not to take ownership of them.
          if (!operation.preserveUnchangedTasks || !sameMission(base, next))
            for (const field of new Set([...Object.keys(base), ...Object.keys(next)])) write(field);
        } else if (patch) next = patchSystemOrder(base, patch, write, !constrain);
        if (exact === undefined) return next;
        const { groups: _, excludeFromFusion, ...fallback } = row.next;
        if (exact === null) {
          for (const field of new Set([...Object.keys(next), ...Object.keys(fallback)])) write(field);
          return fallback;
        }
        if (next.id === undefined) {
          write("id"); write("name");
          next = { ...fallback, ...next, id: `${type}-all`, name: `All ${type}s` };
        }
        return patchSystemOrder(next, exact, write, !constrain);
      }), operation, { ...m.missionOwners, id: m.missionOwners?.groups ?? ship.systemOwners?.[type]?.groups }, constrain, repair(type)),
      operation, replacing || exact === null ? null : m.missionOwners, exact, ["id", "name"]));
    }
    for (const key of ["next", "base"]) {
      const groups = assemble(key, replacing ? patch.groups : previous);
      if (groups.length) row[key].groups = groups;
      else if (replacing && !operation.add && patch.groups?.length === 0 && row[key].effect !== "none") row[key].groups = [];
      else delete row[key].groups;
    }
    const membership = [...tasks].filter(([m, task]) => m.type === type && Object.hasOwn(task.owners, "id"));
    if (membership.length)
      row.owners.groups = membership.find(([, task]) => task.owners.id)?.[1].owners.id;
    else if (replacing) row.owners.groups = operation.add?.owner ?? operation.baseOwner;
  }
  const inheritedMission = type => {
    const row = hull[type] ?? (ship.missionLayers?.[type] &&
      MissionLedger.plan(ship.systems[type], ship.missionLayers[type], null, operation));
    return row?.[operation.add ? "next" : "base"] ?? ship.systems[type];
  };
  for (const m of ship.inventory) {
    if (!["laser", "shield"].includes(m.type)) continue;
    const fields = group.systems?.[m.type], local = group.moduleMissions?.[m.id], reset = Commands.resetsModule(group, m);
    const writing = fields || local || reset;
    if (!writing && !repair(m.type) && !projectStack(m.missionLayers)) continue;
    const current = m.mission ?? ship.systems[m.type];
    const row = MissionLedger.plan(current, m.missionLayers, writing && ((base, write) => {
      const inherited = reset ? inheritedMission(m.type) : ship.systems[m.type];
      if (reset) for (const key of new Set([...Object.keys(base), ...Object.keys(inherited)])) write(key);
      return Commands.patchModuleMission(m, base, group, reset ? { ...inherited } : inherited,
        (value, patch) => patchSystemOrder(value, patch, write));
    }), operation, m.missionOwners, undefined, repair(m.type));
    modules.set(m, m.type === "shield" && writing ? MissionLedger.inheritModuleOwners(row, operation, reset ? null : m.missionOwners, local) : row);
  }
  for (const m of ship.inventory) {
    if (m.type !== "shield") continue;
    const reset = group.systems?.shield?.syncSystem === "laser" ||
      Commands.resetsModule(group, m) && modules.get(m)?.next.syncSystem === "laser";
    const fields = m.mission?.syncSystem === "laser" && group.systems?.laser;
    const fix = m.syncedLaserMission && repair("laser");
    if (!reset && !fields && !fix && !hasRemoval(m.syncedLaserLayers, operation)) continue;
    const inherited = reset ? inheritedMission("laser") : ship.systems.laser;
    synced.set(m, MissionLedger.plan(m.syncedLaserMission ?? inherited, m.syncedLaserLayers, (reset || fields) && ((base, write) => {
      if (reset) {
        for (const key of new Set([...Object.keys(base), ...Object.keys(inherited)])) write(key);
        return { ...inherited };
      }
      return fields ? patchSystemOrder(base, fields, write) : base;
    }), operation, undefined, undefined, fix));
  }
  if (hull.sensor || hull.deceiver || hull.shield || group.moduleMissions || group.resetModuleMissions ||
      hasRemoval(ship.missionLayers?.shield, operation) ||
      operation.remove && ship.inventory.some(m => m.type === "shield" && modules.has(m))) {
    const orders = { ...ship.systems };
    for (const type of taskTypes) if (hull[type]) orders[type] = hull[type].next;
    const shieldPlan = (current, stacks, owners) =>
      MissionLedger.plan(current, stacks, null, operation, owners);
    if (hull.shield || ship.inventory.some(m => m.type === "shield" && m.hp > 0)) {
      hull.shield ||= shieldPlan(ship.systems.shield, ship.missionLayers?.shield, ship.systemOwners?.shield);
      projectShieldBinding(ship, orders, hull.shield, ship.systemOwners?.shield);
      for (const m of ship.inventory) if (m.type === "shield") {
        const row = modules.get(m) ?? shieldPlan(m.mission ?? ship.systems.shield, m.missionLayers, m.missionOwners);
        projectShieldBinding(ship, orders, row, m.missionOwners);
        modules.set(m, row);
      }
    }
  }
  return { hull, modules, synced, tasks, operation };
}
function shieldGroupExists(ship, orders, shield) {
  const { syncSystem, syncGroupId } = shield;
  return Combat.taskGroups(modelBody(ship), syncSystem, orders).some(g => g.id === syncGroupId &&
    ship.inventory.some(m => m.type === syncSystem && m.hp > 0 && g.moduleIds.includes(m.id)));
}
function projectShieldBinding(ship, orders, row, provenance) {
  const shield = row.next;
  if (!taskTypes.includes(shield.syncSystem) || shieldGroupExists(ship, orders, shield)) return;
  if (shield.syncGroupId != null) MissionLedger.constrainField(row, "syncGroupId", null, provenance);
  if (shield.strategy?.startsWith("sync-")) MissionLedger.constrainField(row, "strategy", "steady", provenance);
}
function repairMissionReferences(w, ship) {
  if (!ship.inventory.some(m => m.type === "shield") &&
      !ship.systems.shield.strategy?.startsWith("sync-") && !ship.missionLayers?.shield) return;
  const validGroups = new Map(["sensor", "deceiver"].map(type => {
    const live = ship.inventory.filter(m => m.type === type && m.hp > 0);
    const ids = new Set(Combat.taskGroups(modelBody(ship), type).filter(g =>
      g.moduleIds.some(id => live.some(m => m.id === id))).map(g => g.id));
    for (const m of live) if (m.taskLayers?.id) {
      const { base, layers } = m.taskLayers.id;
      for (const entry of [base, ...layers]) ids.add(entry.value ?? `${type}-all`);
    }
    return [type, ids];
  }));
  const group = (type, id) => validGroups.get(type)?.has(id) ? id : null;
  const plan = planDoctrineMissions(ship, {}, { repair: type => type === "shield" ? { type, group } : undefined });
  if (plan.hull.shield.repaired?.length || !sameMission(plan.hull.shield.next, ship.systems.shield) ||
      [...plan.modules].some(([m, row]) => row.repaired?.length || !sameMission(row.next, m.mission))) {
    commitDoctrineMissions(ship, plan, w);
    return true;
  }
}
function commitDoctrineMissions(ship, plan, w) {
  const note = (row, owners) => {
    for (const [field, owner] of Object.entries(row.owners)) {
      if (owner) owners[field] = owner;
      else delete owners[field];
    }
  };
  const store = (owner, key, value) => {
    if (value) owner[key] = value;
    else delete owner[key];
  };
  for (const [type, row] of Object.entries(plan.hull)) {
    const priorExclusion = type === "sensor" && !!ship.systems.sensor?.excludeFromFusion;
    ship.systems[type] = row.next;
    if (type === "sensor" && w && priorExclusion !== !!row.next.excludeFromFusion)
      Fleet.passiveTrustChanged(w, ship);
    if (ship.missionLayers || row.stacks) store(ship.missionLayers ||= {}, type, row.stacks);
    if (Object.keys(row.owners).length) note(row, ((ship.systemOwners ||= {})[type] ||= {}));
  }
  for (const [m, row] of plan.modules) {
    m.mission = row.next;
    store(m, "missionLayers", row.stacks);
    if (Object.keys(row.owners).length) note(row, (m.missionOwners ||= {}));
  }
  for (const [m, row] of plan.tasks) {
    store(m, "taskLayers", row.stacks);
    if (Object.hasOwn(row.owners, "id")) row.owners.groups = row.owners.id;
    delete row.owners.id;
    delete row.owners.name;
    if (Object.keys(row.owners).length) note(row, (m.missionOwners ||= {}));
  }
  for (const [m, row] of plan.synced) {
    m.syncedLaserMission = row.next;
    store(m, "syncedLaserLayers", row.stacks);
  }
  MissionLedger.responseLifecycle(ship, plan.operation);
  MissionLedger.reindex(w, ship, !!plan.operation.add);
  if (w && plan.operation.remove && plan.tasks.size && !plan.operation.repair) repairMissionReferences(w, ship);
}
function removeRemoteMissionLayers(w, ship, selector, missionChanges) {
  const targets = MissionLedger.remoteTargets(w, ship, selector);
  if (targets) for (const other of targets) {
    const plan = planDoctrineMissions(other, {}, { remove: selector });
    if (Object.keys(plan.hull).length || plan.modules.size || plan.synced.size) {
      commitDoctrineMissions(other, plan, w);
      missionChanges?.push(other.id);
    }
  }
}
function resumedInterceptPlan(ship, interceptPlan, at) {
  if (!interceptPlan?.execution || interceptPlan.execution.terminalReason) return interceptPlan;
  // A paused arc keeps its solution, but no fuse sample or range window spans the departure.
  return { ...interceptPlan, execution: { lastAt: at, opportunities: 0, opportunityTimes: [],
    next: Math.max(at, ship.laserNextFire ?? at), origin: interceptPlan.startedAt } };
}
function planMissionFlight(ship, operation, next) {
  // An interrupted coupling clock is physical work, not restorable flight state.
  const current = { order: continuingGuidance(ship, { includeWork: false }) };
  if (operation.rated) {
    const order = { ...current.order, flight: { ...next.flight, startedAt: ship.flight.startedAt } };
    return { next: { order }, owners: { order: ship.flightOwner }, stacks: MissionLedger.reviseFlight(ship.flightLayers, order) };
  }
  // Only the ledger's saved effective order carries this revision, never a reissue.
  if (Number.isFinite(ship.flightRevision)) current.order.savedFlightRevision = ship.flightRevision;
  const stacks = MissionLedger.reviseFlight(ship.flightLayers, current.order);
  if (operation.standing) {
    const owner = operation.add.owner;
    return MissionLedger.plan({ order: next }, undefined, (_, write) => {
      write("order");
      return { order: next };
    }, operation, { order: owner });
  }
  const plan = MissionLedger.plan(current, stacks, next && !operation.fresh && ((_, write) => {
    write("order");
    return { order: next };
  }), operation, { order: ship.flightOwner });
  if (operation.fresh) {
    plan.next.order = next;
    if (operation.recovery) {
      plan.stacks = undefined;
      plan.owners.order = { kind: "reflex", id: "flight-recovery", at: next.flight.startedAt };
    } else plan.stacks = MissionLedger.reviseFlight(plan.stacks, next);
  }
  return plan;
}
function commitMissionFlight(ship, plan, w, intel) {
  if (plan.stacks) ship.flightLayers = plan.stacks;
  else delete ship.flightLayers;
  const changed = setEffectiveFlight(w, ship, plan.next.order, intel, plan.stacks);
  if (Object.hasOwn(plan.owners, "order")) {
    if (plan.owners.order) ship.flightOwner = plan.owners.order;
    else delete ship.flightOwner;
  }
  MissionLedger.reindex(w, ship, !!plan.stacks);
  return changed;
}
function setEffectiveFlight(w, ship, { flight: next, progress, interceptPlan, friendlyArrival, translationFailure,
  captureTarget, captureCancellations, savedFlightRevision, retainActiveCapture }, intel, flightLayers) {
  const changed = ship.flight !== next;
  if (changed && progress?.breachSpool) {
    progress = { ...progress };
    delete progress.breachSpool;
  }
  if (w.strikes && StrikePlans) StrikePlans.flightChanged(w, ship, changed, savedFlightRevision, flightLayers);
  let retainedCapture = false;
  if (changed) {
    const { startedAt: previousAt, ...previous } = ship.flight;
    const { startedAt, ...effectiveFlight } = next;
    const sameOrder = sameMission(previous, effectiveFlight);
    retainedCapture = retainActiveCapture || (sameOrder && previous.mode === "capture");
    if (!sameOrder && !retainedCapture) pauseUntaskedCapture(ship);
    const previousTarget = retainedCapture && (retainActiveCapture || ship.captureTarget?.status !== "invalidated") ?
      ship.captureTarget : undefined;
    const previousIndex = ship.flightProgress?.index ?? 0;
    const previousCapture = retainActiveCapture && installedCaptureOrder(ship);
    const pickup = previousCapture && capturePickupReceipt(ship, previousCapture);
    for (const key of ["interceptPlan", "captureTarget", "friendlyArrival", "translationFailure"]) delete ship[key];
    if (ship.docking?.kind === "rendezvous" || ship.docking?.patternRecall) delete ship.docking;
    if (ship.captain) delete ship.captain.flightRecovery;
    ship.flight = next;
    if (interceptPlan) ship.interceptPlan = resumedInterceptPlan(ship, interceptPlan, w.time);
    if (friendlyArrival) ship.friendlyArrival = friendlyArrival;
    if (translationFailure) ship.translationFailure = translationFailure;
    ship.flightRevision = (ship.flightRevision ?? 0) + 1;
    if (pickup) ship.captureLegCompletion = { ...pickup, revision: ship.flightRevision, index: progress.index };
    if (!retainedCapture) delete ship.captureBinding;
    if (captureTarget || previousTarget) ship.captureTarget = captureTarget ?? previousTarget;
    if (captureCancellations) ship.captureCancellations = captureCancellations;
    else if (retainActiveCapture && ship.captureCancellations?.index === previousIndex)
      ship.captureCancellations = { ...ship.captureCancellations, index: progress.index };
    else delete ship.captureCancellations;
  }
  if (progress) ship.flightProgress = progress;
  else delete ship.flightProgress;
  if (changed) {
    const order = installedCaptureOrder(ship);
    if (!retainActiveCapture && order?.mode === "capture") {
      const commitment = committedCapture(w, ship, order);
      // Only a checked reissue can refresh an independent extractor's verdict.
      if (intel && commitment?.status === "committed") {
        for (const m of ship.inventory) {
          if (matchesExplicitCapture(m, order) && m.captureState.captureTarget?.status === "invalidated" &&
              !carriedRelics(w, ship).some(r => r.moduleId === m.id))
            m.captureState.captureTarget = clone(commitment);
        }
      }
    }
    reconcileFlightCapture(w, ship, order);
  }
  return changed;
}
function retireFlightResponseMissions(w, ship, missionChanges) {
  for (const layer of ship.flightLayers?.order.layers || []) {
    if (layer.ownerKind !== "flight-response" || !MissionLedger.responseExpiry(ship, layer.ownerId, w)) continue;
    const remove = { ownerShipId: ship.id, ownerKind: "response", ownerId: layer.ownerId };
    commitDoctrineMissions(ship, planDoctrineMissions(ship, {}, { remove }), w);
    removeRemoteMissionLayers(w, ship, remove, missionChanges);
  }
}
function commitRetirementRecovery(w, ship, recovery, responseId, missionChanges, recoveryHooks = Captains) {
  const plan = planMissionFlight(ship, { fresh: true, recovery: true },
    { flight: { ...recovery.flight, startedAt: w.time } });
  retireFlightResponseMissions(w, ship, missionChanges);
  commitMissionFlight(ship, plan, w);
  recoveryHooks?.recordFlightRecovery(w, systemApi, ship, recovery, responseId);
}
function retireDoctrineMissions(ship, w, remove = { ownerShipId: ship.id }, missionChanges, recoveryHooks = Captains) {
  if (remove.ownerKind === "flight-response") remove = MissionLedger.responseOwners(ship, remove.ownerId);
  const plan = planDoctrineMissions(ship, {}, { remove }), flight = hasRemoval(ship.flightLayers, { remove });
  commitDoctrineMissions(ship, plan, w);
  if (flight) {
    const top = ship.flightLayers.order.layers.at(-1);
    const exposed = MissionLedger.sameOwner(top, remove);
    const planned = planMissionFlight(ship, { remove });
    const recovery = exposed && w && ship.alive &&
      recoveryHooks?.retiredFlightRecovery(w, systemApi, ship, planned.next.order);
    if (recovery) commitRetirementRecovery(w, ship, recovery, top.ownerId, missionChanges, recoveryHooks);
    else commitMissionFlight(ship, planned, w);
  }
  if (flight || Object.keys(plan.hull).length || plan.modules.size || plan.synced.size) missionChanges?.push(ship.id);
  removeRemoteMissionLayers(w, ship, remove, missionChanges);
}
function releaseWaivedSurfaceProtection(w, ship) {
  const top = ship.flightLayers?.order.layers.at(-1);
  if (top?.ownerKind !== "flight-response" || top.purpose !== "surface") return false;
  const lower = MissionLedger.flightBelow(ship, top);
  if (!lower || !surfaceWaived(w, ship, top.bodyId, w.time, lower)) return false;
  commitMissionFlight(ship, planMissionFlight(ship, { remove: top }), w);
  return true;
}
function validateRestoredMissionFlights(w) {
  // Restore validation can retire a layer before the native runner is installed.
  if (w.strikes) StrikePlans.restore(w);
  // Retain exact active samples before restored flight reconciliation can clear a task.
  restoreActiveSiteReadings(w);
  for (const ship of w.ships) {
    if ((w.relic || w.relics)) reconcileFlightCapture(w, ship);
    if (w.phase !== "planning") continue;
    const top = ship.flightLayers?.order.layers.at(-1);
    if (!top || !ship.alive) continue;
    const recovery = Captains.retiredFlightRecovery(w, systemApi, ship, top.value);
    if (recovery) {
      retireDoctrineMissions(ship, w, top.ownerKind === "flight-response" ? MissionLedger.responseOwners(ship, top.ownerId) : top);
      if (top.ownerKind === "doctrine" && ship.captain?.doctrineState) {
        delete ship.captain.doctrineState.lastPatch;
        ship.captain.doctrineState.needsReview = true;
      }
    }
  }
}
let reflexSystemDefaults;
function validateReflexSystems(w, ship, patch, missionPlan) {
  const orders = { ...ship.systems, ...Object.fromEntries(Object.entries(missionPlan?.hull || {}).map(([kind, row]) => [kind, row.next])) };
  const check = (type,value,path) => {
    const related = new Set([type]);
    const shield = type==="shield" ? value : orders.shield;
    if (shield.strategy?.startsWith("sync-") && shield.syncSystem!=="laser" &&
        (type==="shield" || type===shield.syncSystem)) { related.add("shield");related.add(shield.syncSystem); }
    const settings = { ...(reflexSystemDefaults ||= Game.defaultOrders()) };
    for (const kind of related) settings[kind] = kind===type ? value : orders[kind];
    const inventory = ship.inventory.filter(m=>related.has(m.type)).map(m=>missionPlan?.modules.has(m) ?
      { ...m, mission: missionPlan.modules.get(m).next } : m.type===type&&m.mission && !missionPlan ?
      {...m,mission:Commands.mergeMission(m.mission,value)} : m);
    validateSystems(w,settings,{id:ship.id,inventory,modules:inventory},path);
  };
  for (const [type, fields] of Object.entries(patch.systems || {})) {
    if (type === "surfaceAvoidance") {
      validateSurfaceSetting(w, ship, fields, "systems.surfaceAvoidance");
      continue;
    }
    if (!["sensor","shield","deceiver","laser"].includes(type) || !ship.inventory.some(m=>m.type===type&&m.hp>0))
      throw Object.assign(new Error("Use an installed operational system."), { code:"INVALID_COMMAND", field:`systems.${type}` });
    Commands.validate(fields, Commands.settings[type], `systems.${type}`);
    if (!missionPlan) orders[type] = patchSystemOrder(orders[type],fields);
    check(type,orders[type],"systems");
  }
  for (const [id, mission] of Object.entries(patch.moduleMissions || {})) {
    const m = ship.inventory.find(m=>m.id===id&&m.hp>0);
    if (!m || !Commands.permits(null, "mission", m.type))
      throw Object.assign(new Error("Use an operational owned sensor, shield, laser, capture or deceiver module."), {code:"INVALID_COMMAND",field:`moduleMissions.${id}`});
    if (mission === null) continue;
    if (m.type === "capture") {
      Commands.validate({[id]:mission},Commands.moduleMissions,"moduleMissions");
      if (mission.mode !== "capture")
        throw Object.assign(new Error("Capture hardware tasks require mode:'capture'."),{code:"INVALID_COMMAND",field:`moduleMissions.${id}.mode`});
      for (const key of ["moduleId","emergencyPower"]) if (Object.hasOwn(mission,key))
        throw Object.assign(new Error("Capture hardware tasks do not control "+key+"."),{code:"INVALID_COMMAND",field:`moduleMissions.${id}.${key}`});
    }
    else if (taskTypes.includes(m.type)) {
      Commands.validate(mission, Commands.capability.moduleMissionSettings[m.type], `moduleMissions.${id}`);
      check(m.type, (missionPlan ?? planDoctrineMissions(ship, patch, {})).hull[m.type].next, `moduleMissions.${id}`);
    } else {
      Commands.validate(mission,Commands.settings[m.type],`moduleMissions.${id}`);
      check(m.type, missionPlan ? missionPlan.modules.get(m)?.next ?? orders[m.type] :
        groupModuleMission(ship,m,patch),`moduleMissions.${id}`);
    }
  }
  if (missionPlan) for (const [type, row] of Object.entries(missionPlan.hull))
    if (!patch.systems?.[type] && ship.inventory.some(m => m.type === type && m.hp > 0)) check(type, row.next, "systems");
}
function validateStandingMissionPatch(w, ship, group, path) {
  const plan = planDoctrineMissions(ship, group, {}, true);
  for (const facet of ["base", "next"]) {
    const settings = { ...ship.systems };
    for (const [type, row] of Object.entries(plan.hull)) settings[type] = row[facet];
    const standingShield = (order, patch) => {
      if (facet !== "base" || ["strategy", "syncSystem", "syncGroupId"].some(k => Object.hasOwn(patch || {}, k)) ||
          !order.strategy?.startsWith("sync-") || !taskTypes.includes(order.syncSystem) ||
          shieldGroupExists(ship, settings, order)) return order;
      return { ...order, strategy: "steady", syncGroupId: null };
    };
    settings.shield = standingShield(settings.shield, group.systems?.shield);
    const code = facet === "base" ? "MISSION_BASE_INVALID" : "INVALID_COMMAND";
    if (plan.hull.sensor) {
      for (const [sensor, suffix] of [[settings.sensor, ""],
        ...(settings.sensor.groups || []).map((task, i) => [task, `.groups[${i}]`])])
        if (sensor.focusWidth > sensor.width && (suffix ? group.systems?.sensor?.groups : Object.hasOwn(group.systems?.sensor || {}, "focusWidth")))
          throw commandError([{ code, shipId: ship.id,
            path: `${path}.systems.sensor${suffix}.focusWidth`, actual: sensor.focusWidth, max: sensor.width,
            message: `Focus exceeds the ${facet === "base" ? "standing" : "effective"} sensor width.`,
            recovery: "Set a smaller focus, or explicitly widen the standing sensor arc in the same command." }]);
    }
    if (facet === "base" && plan.hull.sensor) {
      const sensor = settings.sensor;
      MissionLedger.constrainSensor(sensor);
      sensor.groups?.forEach(MissionLedger.constrainSensor);
    }
    const moduleOrder = (m, row) => m.type === "shield" ?
      standingShield(row[facet], group.moduleMissions?.[m.id] || group.systems?.shield) : row[facet];
    const model = modelBody(ship);
    model.inventory = model.modules = ship.inventory.map(m =>
      plan.modules.has(m) ? { ...m, mission: moduleOrder(m, plan.modules.get(m)) } : m);
    validateSystems(w, settings, model, `${path}.systems`, code);
    for (const [m, row] of plan.modules) {
      const order = moduleOrder(m, row);
      if (!sameMission(order, settings[m.type]))
        validateSystems(w, { ...settings, [m.type]: order }, model, path + `.moduleMissions.${m.id}`, code);
    }
  }
}
function temporaryCaptureIssue(ship, path) {
  return { code: "TEMPORARY_CAPTURE_MISSION", shipId: ship.id, path,
    message: "Temporary capture-module assignments are not supported.",
    recovery: "Issue a standing capture-module assignment or an authorized capture flight instead." };
}
function applySystemPatch(w, ship, group, { captain = true, missionPlan, missionOperation, missionChanges } = {}) {
  const at = w.time;
  if ((typeof group.systems?.surfaceAvoidance === "boolean") &&
      !missionOperation?.removeOnly)
    ship.systems.surfaceAvoidance = group.systems.surfaceAvoidance;
  if ((missionPlan?.operation.add || missionOperation?.add) && group.moduleMissions) {
    const capture = ship.inventory.find(m => m.type === "capture" && Object.hasOwn(group.moduleMissions, m.id));
    if (capture) throw commandError([temporaryCaptureIssue(ship, `moduleMissions.${capture.id}`)]);
  }
  if (!missionPlan && (missionOperation || group.systems || group.moduleMissions || group.resetModuleMissions))
    missionPlan = planDoctrineMissions(ship, missionOperation?.removeOnly ? {} : group,
      missionOperation || { baseOwner: { kind: captain ? "captain-response" : "commander", at } });
  if (missionPlan) {
    commitDoctrineMissions(ship, missionPlan, w);
    if (missionPlan.operation.remove) removeRemoteMissionLayers(w, ship, missionPlan.operation.remove, missionChanges);
  }
  let captureChanged = false;
  for (const [moduleId, mission] of Object.entries(group.moduleMissions || {})) {
    const m = ship.inventory.find(m => m.id === moduleId);
    if (m.type === "capture") {
      captureChanged = true;
      if (mission === null) {
        const order = installedCaptureOrder(ship);
        if ((order?.mode === "capture") && (!order.moduleId || order.moduleId === moduleId)) {
          const index = ship.flightProgress?.index ?? 0;
          if (ship.captureCancellations?.index !== index) ship.captureCancellations = { index, moduleIds: [] };
          if (!ship.captureCancellations.moduleIds.includes(moduleId)) ship.captureCancellations.moduleIds.push(moduleId);
        }
        clearCaptureTask(m);
      } else if (!explicitCaptureState(m.captureState) || !sameCaptureMission(m.captureState.flight, mission)) {
        if (!captain) armCaptureApproach(w, ship, mission, at);
        m.captureState = { flight: { ...clone(mission), moduleId, startedAt: at },
          flightRevision: (m.captureState?.flightRevision || 0) + 1, originId: ship.id, binding: `explicit:${moduleId}:${at}`, boundAt: at,
          captureSince: null, captureProgress: 0, extraction: null, captureTarget: null };
      }
    }
  }
  if (captureChanged) {
    reconcileFlightCapture(w, ship);
    if (!ship.inventory.some(m => m.type === "capture" && m.hp > 0 && m.captureState?.flight))
      pauseUntaskedCapture(ship);
  }
}
function validateSystems(w, orders, body, path = "systems", code = "INVALID_COMMAND") {
  const installed = type =>
    Array.isArray(body.inventory) ? body.inventory.some(m => m.type === type && m.hp > 0) : (body.modules?.[type] || 0) > 0;
  orders = Commands.defaultInactiveSystems(orders, installed, Game.defaultOrders());
  const issues = [], issue = (field, message, actual, allowed = { expectedType: "object" }) => issues.push({ code: "SYSTEMS_SCHEMA", shipId: body.id,
    path: `${path}${field ? "." + field : ""}`, field: field.split(".").at(-1), actual: actual ?? null, ...allowed, message,
    recovery: "Supply settings for installed active hardware from observation.plan; absent/disabled systems default automatically. Task groups need named missions and installed moduleIds." });
  if (!isObject(orders)) issue("", "A vessel requires a systems object.", orders);
  else for (const key of ["navigation", "sensor", "deceiver", "shield", "laser", "launch"]) {
    const part = orders[key];
    if (!isObject(part)) { issue(key, `${key} requires an order object for installed active hardware.`, part); continue; }
    if (!["sensor", "deceiver"].includes(key) || part.groups === undefined) continue;
    if (part.groups === null) { const { groups, ...hull } = part; orders[key] = hull; continue; }
    if (!Array.isArray(part.groups)) { issue(`${key}.groups`, "Task groups must be an array.", part.groups, { expectedType: "array" }); continue; }
    for (const [i, group] of part.groups.entries()) {
      const field = `${key}.groups[${i}]`;
      if (!isObject(group)) { issue(field, "Each task group must be an object.", group); continue; }
      if (!Array.isArray(group.moduleIds) || !group.moduleIds.length || group.moduleIds.some(id => typeof id !== "string"))
        issue(`${field}.moduleIds`, "A task group requires a nonempty array of installed module ID strings.", group.moduleIds,
          { minItems: 1, itemType: "string" });
      for (const name of ["id", "name", "mode"])
        if (typeof group[name] !== "string") issue(`${field}.${name}`, `A task group requires a string ${name}.`, group[name], { expectedType: "string" });
    }
  }
  if (!isObject(orders)) throw validationError(code, issues);
  if (isObject(orders.deceiver)) {
    const law = matchLaw().spectralLaw;
    const tasks = [[orders.deceiver, "deceiver"], ...(Array.isArray(orders.deceiver.groups) ?
      orders.deceiver.groups.map((g, i) => [g, `deceiver.groups[${i}]`]) : [])];
    for (const [g, field] of tasks) {
      if (!isObject(g)) continue;
      const taskIssue = Spectral.deceptionIssue(g, law) ||
        (Spectral.selfRadiating(g) && g.signalTargetId !== "self" && g.signalTargetId !== body.id ?
          ["signalTargetId", "Jam and project emit from this hull; use self or this hull's ID."] : null);
      if (!taskIssue && (g.effect !== "conceal" || g.concealBands == null && g.projectBands == null)) continue;
      const bandField = `${field}.${taskIssue?.[0] ?? (g.concealBands != null ? "concealBands" : "projectBands")}`;
      const spectralIssue = (message, recovery) => issues.push({ code: "SPECTRAL_TASK", shipId: body.id, path: `${path}.${bandField}`,
        field: bandField.split(".").at(-1), actual: g[bandField.split(".").at(-1)], message, recovery });
      if (taskIssue) spectralIssue(taskIssue[1], taskIssue[1]);
      else try { Spectral.taskBands(g, law); }
      catch (error) { spectralIssue(error.message, `List at most ${law.maxTaskBands} distinct bands from ${Spectral.BANDS.slice(0, 7).join(", ")}; default concealBands is ['deceiver'].`); }
    }
  }
  const hardwareFor = { navigation: "drive", sensor: "sensor", deceiver: "deceiver", shield: "shield", laser: "laser", launch: "warhead" };
  const absentHint = issuePath => {
    const key = String(issuePath || "").split(".")[0], type = hardwareFor[key];
    return type && !installed(type) ? ` ${body.id} has no installed ${type} hardware: omit ${path}.${key} and it defaults automatically.` : "";
  };
  try {
    Commands.validate(orders.deceiver, Commands.settings.deceiver, "deceiver");
    Combat.validateOrders(orders, matchLaw().spectralLaw);
    Combat.validateTaskGroups({ ...body, orders });
  } catch (error) {
    const additional = error.issues ? error.issues.map(issue => ({ ...issue, shipId: body.id,
      path: `${path}.${issue.path}`,
      ...(issue.path === "navigation.duration" ? {
        recovery: `Set ${path}.navigation.duration to 0..120 seconds. This is a standing burn setting, not the rollout duration; use command.duration for planning windows.`,
      } : { recovery: `Correct ${path}.${issue.path}. ${issue.recovery}${absentHint(issue.path)}` }) })) :
      [{ code: "SYSTEMS_SETTINGS", shipId: body.id, path, message: error.message,
        recovery: "Use observation.plan settings for installed hardware and valid module groups; correct the stated mission, arc, or timing setting." }];
    throw validationError(code, [...issues, ...additional.filter(row =>
      !issues.some(issue => row.path === issue.path || row.path.startsWith(issue.path + ".")))]);
  }
  if (issues.length) throw validationError(code, issues);
}
function validateDeployment(w, side, plan, definitions) {
  return prepareDeployment(w, side, plan, definitions).review;
}
function prepareDeployment(w, side, plan, definitions) {
  try {
    plan = Commands.normalizeDeployment(plan, Game.defaultOrders());
    const review = validateDeploymentShape(w, side, plan);
    const formed = plan.ships.some(ship => ship.deployFormed !== undefined) ?
      planFormedDeployment(w, side, plan, definitions) : null;
    if (formed) review.formed = formed.review;
    return { plan, review, formed };
  }
  catch (error) {
    if (error.issues) throw error;
    throw commandError([{ code: "DEPLOYMENT_SCHEMA", path: "plan", message: error.message,
      recovery: "Use observation.plan as a complete deployment template; provide valid arrival fields, ships, modules and systems." }]);
  }
}
function deploymentArrivals(w, side, plan) {
  const editablePhase = Skirmish.defenderPlacement(w, side);
  const explicit = plan.arrivalGroups !== undefined, groups = explicit ? plan.arrivalGroups :
    [{ id: "G1", entryBearing: plan.bearing, heading: plan.heading, speed: plan.speed }];
  const issues = [], ids = new Set();
  const reject = (code, path, actual, message, recovery, limits = {}) =>
    issues.push({ code, path, actual: actual ?? null, ...limits, message, recovery });
  if (!Array.isArray(groups) || !groups.length)
    throw commandError([{ code: "ARRIVAL_GROUPS", path: "plan.arrivalGroups", actual: groups, min: 1,
      message: "Provide at least one arrival group.", recovery: "Add a group and assign ships to it, or omit arrivalGroups for a legacy single-vector plan." }]);
  for (const [index, group] of groups.entries()) {
    const base = explicit ? `plan.arrivalGroups[${index}]` : "plan";
    if (!isObject(group)) {
      reject("ARRIVAL_GROUP", base, group, "Arrival group must be an object.", "Supply {id,entryBearing,heading,speed}.");
      continue;
    }
    if (typeof group.id !== "string" || !/^[a-zA-Z0-9_-]{1,40}$/.test(group.id) || ids.has(group.id))
      reject("ARRIVAL_GROUP_ID", `${base}.id`, group.id, "Use unique arrival group IDs of 1-40 letters, digits, underscores or hyphens.",
        "Give this group a unique ID and update its ships' arrivalGroup.", { min: 1, max: 40 });
    ids.add(group.id);
    for (const [field, path] of [["entryBearing", explicit ? `${base}.entryBearing` : "plan.bearing"], ["heading", `${base}.heading`]]) {
      if (!Number.isFinite(group[field]) || Math.abs(group[field]) > 1e9)
        reject("ARRIVAL_ANGLE", path, group[field], "Arrival angles must be finite radians within ±1e9.",
          "Supply a finite world-space angle in radians.", { min: -1e9, max: 1e9 });
    }
    if (!Number.isFinite(group.speed) || group.speed < 0 || group.speed > w.arrival.maxSpeed)
      reject("ARRIVAL_SPEED", `${base}.speed`, group.speed, `Local approach speed must be 0-${w.arrival.maxSpeed} km/s.`,
        "Choose a finite group speed in this range; 0 is legal and propulsion does not restrict arrival speed.",
        { min: 0, max: w.arrival.maxSpeed });
    const delta = wrap(group.entryBearing - w.entryBearings[side]);
    if (!editablePhase && Number.isFinite(group.entryBearing) && Math.abs(delta) > RULES.arrivalHalfWidth + 1e-9)
      reject("ARRIVAL_ARC", explicit ? `${base}.entryBearing` : "plan.bearing", group.entryBearing,
        "Entry must be inside your public ±π/4-radian deployment arc.",
        "Choose an entry within observation.arrival.halfWidth of observation.arrival.bearing.",
        { min: w.entryBearings[side] - RULES.arrivalHalfWidth, max: w.entryBearings[side] + RULES.arrivalHalfWidth,
          boundsMeaning: "World radians modulo 2π; residual is wrapped displacement from the arc centre.",
          residual: delta, tolerance: RULES.arrivalHalfWidth });
    const outward = Math.cos(group.heading - group.entryBearing);
    if (!editablePhase && group.speed > 0 && Number.isFinite(outward) && outward > 1e-12)
      reject("ARRIVAL_OUTBOUND", `${base}.heading`, group.heading,
        "Nonzero arrival velocity must be inward or tangential.",
        "Turn heading inward or tangential relative to entryBearing, or set speed to 0.",
        { min: -1, max: 0, residual: outward });
  }
  if (issues.length) throw commandError(issues);
  return { explicit, groups, byId: new Map(groups.map(group => [group.id, group])) };
}
function arrivalHulls(w, side, plan, arrivals = deploymentArrivals(w, side, plan)) {
  const arrival = Skirmish.arrival(w, side, bodyPose);
  const slots = Commands.deploymentSlots(plan.ships, arrival);
  return plan.ships.map((input, index) => {
    const group = arrivals.explicit ? arrivals.byId.get(input.arrivalGroup) : arrivals.groups[0];
    const pose = Commands.deploymentPosition(input, group, slots?.[index].index ?? index, slots?.[index].size ?? plan.ships.length, arrival);
    return createHull(input, side, w.arrival.layer, pose, clone(input.systems));
  });
}
const arrivalClearance = (layer, a, b) => Math.max(a === b ? 0 : 2.4, 5 * Space.scale(layer));
function planFormedDeployment(w, side, plan, definitions) {
  const arrivals = deploymentArrivals(w, side, plan), ships = arrivalHulls(w, side, plan, arrivals);
  const usedShipIds = ships.map(s => s.id), preview = { ...w, phase: "planning", ships, usedShipIds };
  const arrival = Skirmish.arrival(w, side, bodyPose);
  const origin = arrival.origin || { x: 0, y: 0, vx: 0, vy: 0 };
  const scale = Space.scale(arrival.layer);
  const bodies = arrival.placement?.phase ? w.bodies.map(body => ({ ...body, ...bodyPose(w.bodies, body.id, w.time) })) : null;
  const centre = w.entryBearings[side], halfWidth = RULES.arrivalHalfWidth;
  const groupOf = input => arrivals.explicit ? input.arrivalGroup : arrivals.groups[0].id;
  const occupied = ships.map((ship, i) => ({ id: ship.id, group: groupOf(plan.ships[i]), x: ship.x, y: ship.y }));
  const command = { groups: [], reconfigure: [] }, installs = [], positions = {}, review = [];
  const bindings = rows => Object.fromEntries((rows || []).map(({ key, bodyId }) => [key, bodyId]));
  for (const [i, input] of plan.ships.entries()) {
    if (input.deployFormed === undefined) continue;
    const path = `plan.ships[${i}].deployFormed`, shipId = input.id, lead = ships[i];
    const def = definitions?.get(shipId);
    if (!def)
      PatternBind.reject(path, "unresolved", "rules supporting tactical sorties and own saved pattern revision", "Choose a pattern from your private library.");
    const ref = input.deployFormed;
    let bound;
    try {
      bound = PatternBind.planDetach(systemApi, preview, side, def.lowered, {
        shipId, formation: ref.formation, source: def.source, inputs: bindings(ref.inputs),
        variants: ref.variants?.map(row => ({ ...row, inputs: bindings(row.inputs) })),
      });
    } catch (error) {
      if (error.issues) error.issues = error.issues.map(issue => ({ ...issue, shipId, path: `${path}${issue.path.slice(1)}` }));
      throw error;
    }
    if (bound.omissions.length) throw commandError([{ code: "ARRIVAL_FORMED_KIT", path: `${path}.formation`, shipId,
      actual: bound.omissions, message: "Deploy formed requires hardware for every selected slot.",
      recovery: "Stock the named slots or choose a smaller formation." }]);
    const group = groupOf(input), slotPoses = new Map([[shipId, lead]]);
    const slots = bound.slots.map(slot => {
      const { childId, member, parentId, flight } = slot, parent = slotPoses.get(parentId), field = `${path}.slots.${member}`;
      const x = parent.x + flight.offset.x, y = parent.y + flight.offset.y;
      const dx = x - origin.x, dy = y - origin.y, radius = Math.hypot(dx, dy), bearing = wrap(Math.atan2(dy, dx) - centre);
      const radialSpeed = ((lead.vx - origin.vx) * dx + (lead.vy - origin.vy) * dy) / radius;
      const reject = (name, actual, min, max, message, other = {}) => {
        throw commandError([{ code: "ARRIVAL_FORMED_SLOT", path: `${field}.${name}`, field: name, shipId, slot: member,
          actual, min, max, message: `${member}: ${message}`, ...other,
          recovery: "Edit the group approach or choose a formation whose exact slot offsets fit." }]);
      };
      if (!bodies && Math.abs(bearing) > halfWidth + 1e-9)
        reject("bearing", bearing, -halfWidth, halfWidth, "Slot is outside the public entry arc (radians from arc centre).");
      const radialIssue = Commands.formedRadialIssue(arrival, scale, lead, { member, x, y });
      if (radialIssue) throw commandError([{ ...radialIssue, path: `${field}.radiusKm`, shipId }]);
      const clearanceIssue = bodies && Commands.defenderPlacementIssue(arrival, bodies, { x, y }, radius);
      if (clearanceIssue) throw commandError([{ ...clearanceIssue, path: `${field}.radiusKm`, shipId, slot: member }]);
      if (arrival.placement?.role !== "defender" && radialSpeed > 1e-9)
        reject("radialSpeedKmS", radialSpeed, -arrival.maxSpeed, 0, "Inherited arrival velocity points outward at this slot.");
      for (const other of occupied) {
        const clearance = arrivalClearance(arrival.layer, group, other.group), separation = Math.hypot(x - other.x, y - other.y);
        if (separation < clearance - 1e-9)
          reject("separationKm", separation, clearance, null, `Slot overlaps ${other.id}.`, { otherShipId: other.id });
      }
      occupied.push({ id: childId, group, x, y });
      const pose = { x, y, vx: lead.vx, vy: lead.vy, layer: lead.layer };
      slotPoses.set(childId, pose);
      usedShipIds.push(childId);
      positions[childId] = { x, y };
      return { member, shipId: childId, parentId, ...pose };
    });
    const expanded = PatternBind.expand({}, bound, preview);
    const lasers = new Set(lead.inventory.filter(m => m.type === "laser").map(m => m.id));
    const posture = enabled => enabled ? "weapons-free" : "hold-fire";
    for (const [j, slot] of bound.slots.entries()) {
      if (!slot.moduleIds.some(id => lasers.has(id))) {
        slots[j].laserPosture = "no-laser";
        continue;
      }
      const group = expanded.groups[j], laser = group.systems.laser;
      const enabled = laser?.enabled ?? Game.defaultOrders().laser.enabled;
      // Formed slots buy a new hull posture, not the carrier's standing fire switch.
      group.systems = { ...group.systems, laser: { ...laser, enabled } };
      slots[j].laserPosture = posture(enabled);
    }
    command.groups.push(...expanded.groups);
    command.reconfigure.push(...expanded.reconfigure);
    installs.push(expanded.patternInstall);
    const { x, y, vx, vy, layer } = lead;
    const laserPosture = bound.remainder.some(id => lasers.has(id)) ? posture(lead.systems.laser.enabled) : "no-laser";
    review.push({ shipId, title: bound.definition.title, formation: bound.formation, lead: { x, y, vx, vy, layer, laserPosture },
      slots, leadBefore: bound.leadBefore,
      leadAfter: bound.leadAfter, slowestSeconds: bound.slowestSeconds, envelopeSeconds: bound.envelopeSeconds });
  }
  validateCommands({ ...preview, usedShipIds: ships.map(s => s.id) }, side, command,
    { assess: false, diagnostics: false, combatWarnings: false });
  return { command, installs, positions, review };
}
function validateDeploymentShape(w, side, plan) {
  const RULES = rulesFor(w);
  sideCheck(side);
  const budget = rulesFor(w).budget;
  const reject = (path, actual, message, recovery, limits = {}, shipId) => {
    throw commandError([{ code: "DEPLOYMENT_SCHEMA", ...(shipId ? { shipId } : {}),
      path, field: path.split(".").at(-1), actual: actual ?? null, ...limits, message, recovery }]);
  };
  if (w.phase !== "deployment" || w.plans[side])
    reject("phase", w.phase, "Deployment already sealed.", "Read the current observation; do not resend a sealed deployment.",
      { allowed: "unsealed deployment" });
  if (!isObject(plan)) reject("plan", plan, "Deployment plan must be an object.",
    "Copy observation.plan, then edit its arrival groups and ships.", { expectedType: "object" });
  const arrivals = deploymentArrivals(w, side, plan);
  const arrival = Skirmish.arrival(w, side, bodyPose);
  const editablePlacement = arrival.placement?.phase;
  const bodies = editablePlacement && w.bodies.map(body => ({ ...body, ...bodyPose(w.bodies, body.id, w.time) }));
  if (plan.layer !== undefined && plan.layer !== w.arrival.layer)
    throw commandError([{ code: "ARRIVAL_LAYER", path: "plan.layer", message: `This scenario starts in layer ${w.arrival.layer}, not ${plan.layer}.`,
      recovery: "Copy observation.plan.layer. Ascend through explicit gateway missions; deployment cannot insert you into another layer." }]);
  if (!Array.isArray(plan.ships) || !plan.ships.length)
    reject("plan.ships", plan.ships, "Deploy nonempty physical module groupings.",
      "Add at least one ship with functional modules to plan.ships.", { minItems: 1 });
  const slots = Commands.deploymentSlots(plan.ships, arrival);
  let spent = 0; const ids = new Set(), positions = [], occupied = new Set();
  for (const [shipIndex, ship] of plan.ships.entries()) {
    const path = `plan.ships[${shipIndex}]`;
    if (!isObject(ship)) reject(path, ship, `${path} must be a ship object.`,
      "Replace this entry with a ship from observation.plan.", { expectedType: "object" });
    if (typeof ship.id !== "string" || !new RegExp(`^${side}-[a-zA-Z0-9_-]{1,40}$`).test(ship.id) || ids.has(ship.id))
      reject(`${path}.id`, ship.id, "Use unique side-prefixed vessel IDs.",
        `Set a unique ${side}-prefixed ID followed by 1..40 letters, digits, underscores or hyphens.`,
        { pattern: `^${side}-[a-zA-Z0-9_-]{1,40}$`, unique: true }, ship.id);
    ids.add(ship.id);
    if (typeof ship.name !== "string" || ship.name.length > 60)
      reject(`${path}.name`, ship.name, "Ship name must be at most 60 characters.",
        "Set a string name of at most 60 characters.", { expectedType: "string", maxLength: 60 }, ship.id);
    if (!Number.isFinite(ship.offset) || Math.abs(ship.offset) > 100000)
      reject(`${path}.offset`, ship.offset, "Fleet offset must be finite and within ±100000 normal-alignment km.",
        "Set this ship's lateral offset within -100000..100000.", { min: -100000, max: 100000 }, ship.id);
    const group = arrivals.explicit ? arrivals.byId.get(ship.arrivalGroup) : arrivals.groups[0];
    if (!group || !arrivals.explicit && ship.arrivalGroup !== undefined && ship.arrivalGroup !== group.id)
      throw commandError([{ code: "ARRIVAL_MEMBERSHIP", shipId: ship.id, path: `plan.ships[${shipIndex}].arrivalGroup`,
        actual: ship.arrivalGroup ?? null, alternatives: arrivals.groups.map(g => g.id),
        message: "Every ship must belong to exactly one known arrival group.",
        recovery: "Set arrivalGroup to one of plan.arrivalGroups[].id; omit membership for a legacy single-vector plan." }]);
    occupied.add(group.id);
    if (ship.placement !== undefined) {
      if (!editablePlacement) throw commandError([{ code: "ARRIVAL_PLACEMENT_UNAVAILABLE", path: `${path}.placement`, shipId: ship.id,
        message: "Per-hull placement is available only to the Skirmish v3 defender.",
        recovery: "Remove placement and use your scenario's arrival controls." }]);
      try { Commands.validate(ship.placement, Commands.defenderPlacement, `${path}.placement`); }
      catch (error) {
        throw commandError([{ code: "ARRIVAL_PLACEMENT_SCHEMA", path: error.issues?.[0]?.path || `${path}.placement`, shipId: ship.id,
          message: error.message, recovery: "Supply only finite radiusKm and bearing (radians), and mode: stationary, prograde or retrograde." }]);
      }
    }
    const pose = Commands.deploymentPosition(ship, group, slots?.[shipIndex].index ?? shipIndex,
      slots?.[shipIndex].size ?? plan.ships.length, arrival);
    if (ship.placement !== undefined) {
      const issue = Commands.defenderPlacementIssue(arrival, bodies, pose, ship.placement.radiusKm);
      if (issue) throw commandError([{ ...issue, path: `${path}.placement.${issue.field}`, shipId: ship.id }]);
    }
    // Preserve same-vector formation spacing; independent entries must clear both allocated 1.2 km hulls.
    const clearanceFor = other => arrivalClearance(w.arrival.layer, group.id, other.groupId);
    const overlap = positions.find(other => Math.hypot(other.x - pose.x, other.y - pose.y) < clearanceFor(other) - 1e-9);
    if (overlap) {
      const subject = !ship.placement && overlap.placement ? overlap : { id: ship.id, index: shipIndex, placement: ship.placement };
      const groupIndex = arrivals.groups.indexOf(group);
      const field = editablePlacement ? subject.placement ? `plan.ships[${subject.index}].placement` :
        arrivals.explicit ? `plan.arrivalGroups[${groupIndex}].entryBearing` : "plan.bearing" : `${path}.offset`;
      throw commandError([{ code: "ARRIVAL_OVERLAP", shipId: subject.id, path: field,
        ...(editablePlacement ? {} : { actual: ship.offset, min: -100000, max: 100000 }),
        separation: Math.hypot(overlap.x - pose.x, overlap.y - pose.y),
        requiredSeparation: clearanceFor(overlap), otherShipId: subject.id === ship.id ? overlap.id : ship.id,
        message: `Arrival hulls ${ship.id} and ${overlap.id} overlap or violate formation clearance.`,
        recovery: editablePlacement ? "Move the placed hull or separate group orbital phases." :
          `Separate group entries or change lateral offsets; coincident entries need offsets at least ${clearanceFor(overlap) / Space.scale(w.arrival.layer)} normal-alignment km apart.` }]);
    }
    positions.push({ ...pose, id: ship.id, groupId: group.id, index: shipIndex, placement: ship.placement });
    let count = 0;
    if (!isObject(ship.modules)) reject(`${path}.modules`, ship.modules, `${path}.modules must be a module-count object.`,
      "Copy the module-count object from observation.plan and edit its counts.", { expectedType: "object" }, ship.id);
    for (const [type, n] of Object.entries(ship.modules)) {
      if (!Object.hasOwn(COSTS, type) || type === "hull" || !Number.isSafeInteger(n) || n < 0)
        reject(`${path}.modules.${type}`, n, "Use nonnegative safe-integer functional module counts.",
          `Use a functional module type from observation.costs (not hull), with an integer count from 0..${Number.MAX_SAFE_INTEGER}.`,
          { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true, alternatives: Object.keys(COSTS).filter(k => k !== "hull") }, ship.id);
      count += n;
    }
    if (!count) reject(`${path}.modules`, ship.modules, "A grouping requires at least one physical module.",
      "Install at least one functional module, or remove this empty ship.", { minTotal: 1 }, ship.id);
    spent += cost(ship.modules);
  }
  const remaining = RULES.budget - spent;
  if (remaining < 0 || remaining > 0 && RULES.deploymentBudgetPolicy === "exact-v1")
    throw commandError([{ code: remaining < 0 ? "FLEET_BUDGET_EXCEEDED" : "FLEET_BUDGET_UNSPENT",
      category: "deployment-budget", path: "plan.ships", actual: spent, spent, remaining, allowance: RULES.budget,
      message: `Fleet costs ${spent}; allowance is ${RULES.budget}. ${remaining < 0 ?
        `Refund ${-remaining} excess point${remaining === -1 ? "" : "s"} before deployment.` :
        `Spend all ${remaining} remaining point${remaining === 1 ? "" : "s"} before deployment.`}`,
      recovery: "Edit plan.ships modules to match the allowance. Optional inspect({kind:'map',facet:'catalogue'}) lists budget-labelled examples. Use draft_edit({snapshotId,plan}), then validate_draft and seal_draft; direct API clients validate then deploy the corrected plan." }]);
  const systemIssues = [];
  for (const [shipIndex, ship] of plan.ships.entries()) {
    try { validateSystems(w, ship.systems, ship, `plan.ships[${shipIndex}].systems`); }
    catch (error) {
      if (!error.issues) throw error;
      systemIssues.push(...error.issues); continue;
    }
    for (const key of ["navigation", "sensor", "deceiver", "shield", "laser"]) {
      const parts = ["sensor", "deceiver"].includes(key) ? Combat.taskGroups({ ...ship, orders: ship.systems }, key) : [ship.systems[key]];
      const partIndex = parts.findIndex(p => p.targetId);
      if (partIndex >= 0) reject(`plan.ships[${shipIndex}].systems.${key}${ship.systems[key].groups ? `.groups[${partIndex}]` : ""}.targetId`,
        parts[partIndex].targetId, "There are no enemy contacts during deployment.",
        "Clear targetId to null; designate delivered contacts during planning.", { allowed: null }, ship.id);
    }
  }
  if (systemIssues.length) throw commandError(systemIssues);
  for (const [index, group] of arrivals.groups.entries()) if (!occupied.has(group.id))
    throw commandError([{ code: "ARRIVAL_EMPTY_GROUP", path: `plan.arrivalGroups[${index}].id`, actual: group.id,
      message: "Empty arrival groups are not deployable.", recovery: "Assign at least one ship to this group or remove it." }]);
  for (const [shipIndex, ship] of plan.ships.entries()) for (const [index, g] of Combat.taskGroups({ ...ship, orders: ship.systems }, "deceiver").entries()) {
    const path = `plan.ships[${shipIndex}].systems.deceiver${ship.systems.deceiver.groups ? `.groups[${index}]` : ""}.signalTargetId`;
    if (g.signalTargetId !== "self" && !ids.has(g.signalTargetId))
      reject(path, g.signalTargetId, "Deception must protect a deployed ally.",
        "Use self or a deployed allied ship ID for signalTargetId.", { alternatives: ["self", ...ids] }, ship.id);
    if (Spectral.selfRadiating(g) && g.signalTargetId !== "self" && g.signalTargetId !== ship.id)
      reject(path, g.signalTargetId, "Jam and project emit from their own ship.",
        "Set signalTargetId to self or this hull's ID.", { alternatives: ["self", ship.id] }, ship.id);
  }
  const fixed = Skirmish.ignoredPlacement(w, side, plan, arrivals.groups, bodyPose);
  const sector = Skirmish.arrival(w, side, bodyPose).threatSector;
  const warnings = [...(fixed ? [fixed] : []), ...Commands.friendlySectorWarnings(positions.map((position, index) =>
    ({ ...plan.ships[index], ...position, layer: w.arrival.layer })), sector)];
  return { valid: true, spent, unspent: budget - spent, ...(warnings.length ? { warnings } : {}) };
}
function registerDeploymentHardware(w) {
  w.usedShipIds = w.ships.map(s => s.id);
  for (const s of w.ships) { Topology.saveResources(s); Topology.derive(s); }
  // Stable numeric identity for burnout and jink noise follows the physical module.
  let serial = 0;
  for (const ship of [...w.ships].sort((x, y) => x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    for (const m of ship.inventory) m.serial = Physical.moduleSerial(hazardSeed(w), ++serial);
}
function deploy(w, side, plan, prepared = prepareDeployment(w, side, plan)) {
  w.plans[side] = prepared.plan;
  if (prepared.formed) {
    const { review, ...pending } = prepared.formed;
    (w.formedDeployments ||= {})[side] = pending;
  }
  if (!SIDES.every(s => w.plans[s])) return;
  for (const team of SIDES) {
    w.ships.push(...arrivalHulls(w, team, w.plans[team]));
    registerDeploymentHardware(w);
  }
  if (w.formedDeployments) {
    w.phase = "planning"; // Admit the prepared detach using the ordinary planning command pipeline.
    for (const team of SIDES) {
      const formed = w.formedDeployments[team];
      if (!formed) continue;
      applyCommands(w, team, formed.command, { assess: false, diagnostics: false, combatWarnings: false,
        patternStage: false, spawnPositions: formed.positions });
      for (const install of formed.installs) PatternInstances.install(w, team, install, { formed: true });
    }
    delete w.formedDeployments;
  }
  finishDeployment(w);
}
function finishDeployment(w) {
  for (const ship of w.ships) Captains.ensure(ship);
  PublicRelics.updateCasualties(w, COSTS);
  for (let i = 0; i < w.ships.length; i++) for (let j = i + 1; j < w.ships.length; j++)
    if (LocalFleet.eligible(w.ships[i], w.ships[j], RULES)) LocalFleet.join(w, w.ships[i], w.ships[j]);
  LocalFleet.before(w, RULES);
  w.phase = "planning";
  remember(w);
  Fleet.settleBubbles(w);
  record(w, "fleets-arrived");
}
function relics(w) { return w.relics || [w.relic]; }
function cargoOwner(w, relic) {
  if (relic.kind !== "carried") return null;
  for (const ship of w.ships) for (const module of ship.inventory) if (module.id === relic.moduleId) return ship;
}
function carriedRelics(w, ship) {
  const ids = new Set(ship.inventory.map(m => m.id));
  return relics(w).filter(r => r.kind === "carried" && ids.has(r.moduleId));
}
// Compatibility aggregate only; occupancy is the carried objective's moduleId.
function carriedRelic(w, ship) { return carriedRelics(w, ship)[0]; }
function moduleCarries(w, moduleId) {
  if (w.relics) {
    for (const relic of w.relics) if (relic.kind === "carried" && relic.moduleId === moduleId) return true;
    return false;
  }
  return w.relic?.kind === "carried" && w.relic.moduleId === moduleId;
}
function hullCarries(w, ship) {
  for (const module of ship.inventory) if (moduleCarries(w, module.id)) return true;
  return false;
}
function captureSlot(w, ship, moduleId, eligible) {
  for (const m of ship.inventory) if (m.type === "capture" && m.hp > 0 && (!moduleId || m.id === moduleId) &&
      !moduleCarries(w, m.id) && !ship.projectedCaptureModuleIds?.includes(m.id) && (!eligible || eligible(m))) return m;
}
function captureTaskSlot(w, ship, order) {
  if (order.mode !== "capture") return;
  if (ship.captureModule) {
    const m = ship.captureModule;
    if (m.hp > 0 && (!order.moduleId || order.moduleId === m.id) && !moduleCarries(w, m.id) &&
        captureTaskMatches(m.captureState?.flight, order)) return m;
    return;
  }
  return captureSlot(w, ship, order.moduleId, m => captureTaskMatches(m.captureState?.flight, order));
}
function captureTaskMatches(task, order) {
  return task?.mode === order.mode &&
    task?.bodyId === order.bodyId && task?.cargoId === order.cargoId;
}
function updateLooseCaptureDwell(ship, order, eligible, at) {
  const target = order.cargoId || "legacy";
  if (eligible && ship.looseCaptureTarget !== target) ship.captureSince = null;
  ship.looseCaptureTarget = eligible ? target : null;
  ship.captureSince = eligible ? ship.captureSince ?? at : null;
  ship.captureProgress = eligible ? at - ship.captureSince : 0;
}
function pauseUntaskedCapture(ship) {
  if (ship.extraction) {
    ship.extraction.active = false; ship.extraction.lastAt = null;
    if (!["cargo-acquired", "secured", "site-secured", "no-relic-found"].includes(ship.extraction.status)) {
      ship.extraction.coupling = 0; ship.extraction.complete = false;
    }
  }
  ship.captureSince = null; ship.captureProgress = 0;
}
function relicPose(w, time = w.time, relic = w.relic) {
  if (!relic) throw new Error("Choose a physical relic explicitly in a multi-objective world.");
  if (relic.kind === "body") return bodyPose(w.bodies, relic.bodyId, time);
  if (relic.kind === "carried") {
    const ship = cargoOwner(w, relic);
    if (!ship) throw new Error(`Carried relic has no physical module owner: ${relic.moduleId}.`);
    return { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy };
  }
  return relic.pose;
}
const sourceAllocations = new WeakMap();
// [extracted to SystemSensing]
// [extracted to SystemNavigation]
// [extracted to SystemValidation]
function sitePickupDeadline(work, excavation, excavationDwell, captureDwell) {
  return work.lastAt + Math.max(0, excavationDwell - excavation) + Math.max(0, captureDwell - work.coupling);
}
function siteOperation(w, ship, body, eligible, opposing, at, excavationDwell, captureDwell, forecast) {
  const old = ship.extraction;
  if (!eligible || !body) {
    if (old) { old.active = false; old.lastAt = null; old.coupling = 0; old.complete = false; old.blockedByOpposing = false; ship.captureProgress = 0; }
    return false;
  }
  const site = (w.sites ||= {})[body.id] ||= { excavation: 0, lastWorkedAt: at };
  const blocked = opposing && site.excavation < excavationDwell;
  const continued = old?.active && old.bodyId === body.id && old.lastAt !== null;
  const elapsed = continued ? Math.max(0, at - old.lastAt) : 0;
  let coupling = 0, deadlineReached = false;
  if (blocked) site.lastAccountedAt = at;
  else {
    if (site.workEpoch !== at) { site.before = site.excavation; site.workEpoch = at; site.frameWork = 0; }
    const excavatedBefore = site.before;
    site.frameWork = Math.max(site.frameWork, elapsed);
    site.excavation = Math.min(excavationDwell, excavatedBefore + site.frameWork);
    site.lastWorkedAt = at;
    coupling = (continued ? old.coupling : 0) + Math.max(0, elapsed - Math.max(0, excavationDwell - excavatedBefore));
    // Settle at the same representable epoch the integrator stepped to, even
    // when subtracting absolute epochs makes elapsed one ULP short.
    deadlineReached = continued && at >= sitePickupDeadline(old, excavatedBefore, excavationDwell, captureDwell);
    if (deadlineReached) site.excavation = excavationDwell;
  }
  const work = old?.bodyId === body.id ? old : (ship.extraction = { bodyId: body.id });
  work.active = true; work.lastAt = at; work.excavation = site.excavation;
  work.requiredExcavation = excavationDwell; work.requiredCoupling = captureDwell;
  work.coupling = deadlineReached ? captureDwell : Math.min(captureDwell, coupling);
  work.complete = work.coupling >= captureDwell;
  work.blockedByOpposing = blocked;
  ship.captureProgress = work.coupling;
  if (!forecast) noteSiteSample(w, ship, work, at);
  return work.complete;
}
const EXTRACTION_RESULTS = {
  working: ["excavating", "Maintain low orbit to finish excavation."],
  coupling: ["final-coupling", "Maintain uninterrupted low orbit for coupling."],
  contested: ["opposing-coupling-interference", "Opposing pickup is tied at this site. Bring local weapon support or disrupt opposing attendance; waiting alone cannot break the tie."],
  "no-relic-found": ["completed-local-search-empty", "This completed local search found no relic. Survey another candidate; the machine cycle was not a pickup."],
  "cargo-acquired": ["relic-aboard", "Plot an extraction burn and escort the carrier."],
  secured: ["cargo-extracted", "Cargo secured beyond the boundary. This vessel is free to return or translate; no refit or respawn occurred."],
  "site-secured": ["ally-acquired-this-site", "An ally acquired this site's relic. Other independently surveyed sites remain available; explicitly retask this vessel."],
  "awaiting-evidence": ["site-not-surveyed", "Survey this committed body with sustained consistent evidence before extraction."],
  invalidated: ["committed-evidence-invalidated", "Stop this pickup plan. Survey another candidate and explicitly replan; later fixes do not silently resume it."],
  paused: ["outside-operating-conditions", "Restore live capture hardware, capture mission, altitude above the surface and at most 160 km, and speed residual from station keeping or a circular orbit at most 8 km/s."],
};
function extractionResult(w, ship, status, reason = EXTRACTION_RESULTS[status][0], at = w.time) {
  const operation = ship.extraction;
  if (!operation) return;
  const changed = operation.status !== status || operation.reason !== reason;
  operation.status = status; operation.reason = reason; operation.action = EXTRACTION_RESULTS[status][1];
  if (status === "cargo-acquired" && Skirmish?.secureSkirmish(w.skirmish?.id) && w.winner === ship.side)
    operation.action = "Relic secured on site. Drill complete.";
  if (status === "paused") operation.action = !ship.alive ? "This vessel is destroyed; its extractor cannot operate." :
    !moduleCount(ship, "capture") ? "No live capture hardware remains; bring another extractor or transfer suitable hardware." :
    (ship.flight.mode === "sequence" ?
      ship.flight.legs[ship.flightProgress?.index || 0]?.mode : ship.flight.mode) !== "capture" ?
      "No active capture mission; explicitly retask the extractor if work should resume." :
    `Capture hardware is intact. ${operation.excavation > 0 ? "Work is paused; recover" : "Approaching; reach"} altitude above the surface and at most ${RULES.captureAltitude} km, with speed residual from station keeping or a circular orbit at most ${RULES.captureSpeed} km/s. Preserve useful guidance; preview a replacement before changing course.`;
  if (status === "contested" && reason === "opposing-excavation-interference") {
    operation.action = "Opposing eligible extractors are active at this site. Excavation resumes when only one side remains eligible; other sites are independent.";
    operation.contest = { basis: "opposing-eligible-active-extractors", excavationBlocked: true };
  } else if (status === "contested") operation.contest = { basis: "local-coupling-interference", opposingPickupTied: true };
  else delete operation.contest;
  const approach = w.interruptState?.capture?.[ship.physicalGroup?.id || ship.id]?.[operation.bodyId];
  if (approach?.pending) {
    approach.pending = false;
    if (changed && status === "paused" && reason === "outside-operating-conditions" && ship.alive &&
        moduleCount(ship, "capture")) approach.expectedPauseAt = at;
  }
  if (changed) {
    operation.changedAt = at;
    record(w, "extraction-state-changed", { side: ship.side, shipId: ship.id, bodyId: operation.bodyId,
      status, reason, action: operation.action, ...(at !== w.time ? { at, time: at } : {}) });
    if (w.skirmish) noteSiteContest(w, { side: ship.side, shipId: ship.id, bodyId: operation.bodyId, status, reason, at });
  }
}
function operationGeometry(w, ship, body, at = w.time, pose) {
  if (Space.layer(ship) !== 0 || !body) return false;
  const target = pose ?? bodyPose(w.bodies, body.id, at), distance = Math.hypot(ship.x - target.x, ship.y - target.y);
  return ship.alive && moduleCount(ship, "capture") && distance > body.radius + (ship.radius ?? Plans.MODULE_PHYSICS.hull.radius) &&
    distance <= body.radius + RULES.captureAltitude && CaptureGeometry.speedResidual(ship, target, body) <= RULES.captureSpeed;
}
function movingWaypointWarnings(w, side, command) {
  const warnings = [];
  for (const [groupIndex, group] of (command.groups || []).entries()) {
    const legs = group.flight?.mode === "sequence" ? group.flight.legs : group.flight ? [group.flight] : [];
    for (const [legIndex, leg] of legs.entries()) {
      if (leg.mode !== "waypoint" || !Math.hypot(leg.point.vx, leg.point.vy)) continue;
      for (const ship of w.ships.filter(s => s.side === side && group.shipIds.includes(s.id))) {
        const tasks = ship.inventory.filter(m => m.type === "capture" && m.hp > 0).map(m =>
          group.moduleMissions && Object.hasOwn(group.moduleMissions, m.id) ?
            group.moduleMissions[m.id] : m.captureState?.flight ?? m.mission);
        const body = w.bodies.find(b => tasks.some(task => task?.mode === "capture" && task.bodyId === b.id));
        const elapsed = Math.min(leg.timeout ?? 600, 600), at = w.time + elapsed;
        const pose = body && bodyPose(w.bodies, body.id, at);
        const altitude = pose && (leg.layer ?? leg.point.layer ?? Space.layer(ship)) === 0 && legIndex === 0 ?
          Math.hypot(leg.point.x + leg.point.vx * elapsed - pose.x, leg.point.y + leg.point.vy * elapsed - pose.y) - body.radius : null;
        warnings.push({ code: "MOVING_WAYPOINT_FRAME", blocking: false, shipId: ship.id, legIndex,
          path: `groups[${groupIndex}].flight${group.flight.mode === "sequence" ? `.legs[${legIndex}]` : ""}.point`,
          frame: "barycentric-linear", epochBasis: "Actual activation of this leg, not decision or arrival epoch.",
          ...(altitude !== null ? { bodyId: body.id, sample: { elapsedSeconds: elapsed, altitudeKm: altitude,
            captureBandKm: RULES.captureAltitude, withinBand: altitude > ship.radius && altitude <= RULES.captureAltitude,
            basis: "Target point only, assuming activation now; not the guided hull's forecast." } } : {}),
          message: "Moving waypoint = point + velocity × seconds since leg activation; it does not follow a body's orbit.",
          recovery: body ? `For capture-band work at ${body.id}, use orbit/capture bodyId or the capture-approach preset. Preview the actual hull's altitude and velocity residual, not just this moving target.` :
            "For body-relative work use orbit/capture bodyId. Otherwise supply barycentric x,y,vx,vy at leg activation and preview the route." });
      }
    }
  }
  return warnings;
}
// Advisory: a module task never steers its hull. Own state and public
// ephemerides only; no forecast is run here.
function captureTaskWarnings(w, side, command, flightEdits) {
  const warnings = [], groups = command.groups || [];
  for (const ship of w.ships.filter(s => s.side === side && s.alive)) {
    const index = groups.findIndex(g => g.shipIds?.includes(ship.id)), group = groups[index];
    const edit = group?.flight && !flightEdits?.get(group)?.continues && group.flight, flight = edit || ship.flight;
    const retained = edit && captureSequenceProgress(ship, flight);
    if (!edit && flight?.mode === "sequence" && ["complete", "failed"].includes(ship.flightProgress?.status)) continue;
    const legIndex = edit ? retained?.index ?? 0 : ship.flightProgress?.index || 0;
    const leg = flight?.mode === "sequence" ? flight.legs[legIndex] : flight;
    const occupied = new Set(carriedRelics(w, ship).map(r => r.moduleId));
    if (leg?.mode === "capture") {
      const eligible = ship.inventory.filter(m => m.type === "capture" && m.hp > 0 && !occupied.has(m.id) &&
        (!leg.moduleId || leg.moduleId === m.id));
      const tasked = eligible.some(m => {
        const requested = group?.moduleMissions && Object.hasOwn(group.moduleMissions, m.id);
        const task = requested ? group.moduleMissions[m.id] : m.captureState?.flight;
        return captureTaskMatches(task, leg) &&
          !(edit && !retained && !requested && m.captureState?.originId === ship.id && !explicitCaptureState(m.captureState));
      });
      const implicit = eligible.some(m => ((edit && !retained) || !captureCancelled(ship, m.id)) &&
        !explicitCaptureState(m.captureState) && !Object.hasOwn(group?.moduleMissions || {}, m.id));
      if (tasked || implicit) continue;
      warnings.push({ code: "CAPTURE_MODULE_TASK_REQUIRED", blocking: false, mustSee: true, shipId: ship.id,
        ...(leg.bodyId ? { bodyId: leg.bodyId } : {}), ...(leg.moduleId ? { moduleId: leg.moduleId } : {}),
        path: edit ? `groups[${index}].flight${flight.mode === "sequence" ? `.legs[${legIndex}]` : ""}` : "standing.flight",
        message: `${ship.id}'s capture flight will not excavate or acquire cargo: no live capture module is tasked to this target.`,
        recovery: "Assign a live moduleMissions capture task to this target, or change this hull's flight." });
    }
  }
  return warnings;
}
function captureApproachWarnings(w, side, command, paths, flightEdits) {
  const warnings = [], groups = Array.isArray(command?.groups) ? command.groups : [];
  for (const ship of w.ships.filter(s => s.side === side && s.alive && s.inventory?.length)) {
    const groupIndex = groups.findIndex(g => Array.isArray(g?.shipIds) && g.shipIds.includes(ship.id)), group = groups[groupIndex];
    const edit = group?.flight && !flightEdits?.get(group)?.continues && group.flight, flight = edit || ship.flight;
    const first = edit ? captureSequenceProgress(ship, flight)?.index ?? 0 : ship.flightProgress?.index ?? 0;
    const legs = flight?.mode === "sequence" ? flight.legs.slice(first) : flight ? [flight] : [];
    const tasks = [];
    const carried = new Set(carriedRelics(w, ship).map(r => r.moduleId));
    for (const m of ship.inventory.filter(m => m.type === "capture" && m.hp > 0 && !m.cargo && !carried.has(m.id))) {
      const requested = group?.moduleMissions && Object.hasOwn(group.moduleMissions, m.id) ? group.moduleMissions[m.id] : undefined;
      const mission = requested !== undefined ? requested : m.mission?.mode === "capture" ? m.mission :
        explicitCaptureState(m.captureState) ? m.captureState.flight : null;
      if (mission?.mode === "capture" && mission.bodyId) tasks.push({ moduleId: m.id, bodyId: mission.bodyId,
        path: requested !== undefined ? `groups[${groupIndex}].moduleMissions.${m.id}` : null });
    }
    const drives = moduleCount(ship, "drive") > 0;
    if (!drives) for (const [i, leg] of legs.entries()) if (leg?.mode === "capture" && leg.bodyId)
      tasks.push({ moduleId: leg.moduleId ?? null, bodyId: leg.bodyId, flightLeg: true,
        path: edit ? `groups[${groupIndex}].flight${flight.mode === "sequence" ? `.legs[${first + i}]` : ""}` : null });
    for (const task of tasks) {
      const body = w.bodies.find(b => b.id === task.bodyId);
      const path = paths?.find(p => p.id === ship.id && p.captureApproach?.bodyId === task.bodyId);
      if (body && path) {
        if (path.captureApproach.secured) continue;
        const proof = CaptureGeometry.captureReadiness(path, task.bodyId);
        if (proof.status === "validated") continue;
        const reached = Number.isFinite(proof.regainedAt);
        warnings.push({ code: reached ? "CAPTURE_APPROACH_INTERRUPTED" : "CAPTURE_GEOMETRY_NOT_ESTABLISHED",
          blocking: false, shipId: ship.id, bodyId: task.bodyId, ...(task.moduleId ? { moduleId: task.moduleId } : {}),
          forecast: proof,
          message: reached ? `${ship.id} reaches capture geometry at t=${proof.regainedAt}, but the same integrated forecast does not retain eligibility through t=${proof.assessedThrough}; unfinished coupling can restart.` :
            `${ship.id}'s integrated forecast does not establish capture eligibility through t=${proof.assessedThrough}; this is not proof every approach is impossible.`,
          recovery: "Inspect this forecast's final altitude/speed residual and continuity; preview a replacement using surviving drives. Geometry does not prove site qualification, contest or survival." });
        continue;
      }
      if (!body || operationGeometry(w, ship, body)) continue;
      const steers = drives && legs.some(leg => leg?.bodyId === task.bodyId && ["orbit", "capture", "rendezvous", "station"].includes(leg.mode));
      if (steers) continue;
      const layer = Space.layer(ship), pose = bodyPose(w.bodies, body.id, w.time);
      const altitude = layer === 0 ? Math.hypot(ship.x - pose.x, ship.y - pose.y) - body.radius : null;
      const residual = layer === 0 ? CaptureGeometry.speedResidual(ship, pose, body) : null;
      const where = layer !== 0 ? `is in layer ${layer} (bodies are in layer 0)` :
        `is outside capture geometry (altitude ${altitude.toFixed(0)} km / ≤${RULES.captureAltitude}; velocity residual ${residual.toFixed(2)} km/s / ≤${RULES.captureSpeed})`;
      const why = !drives ? "has no live drive to approach" : task.flightLeg ? "cannot approach" :
        `has no flight leg steering to ${task.bodyId}; a module capture task never steers its hull`;
      warnings.push({ code: "CAPTURE_NOT_APPROACHING", blocking: false, shipId: ship.id, bodyId: task.bodyId,
        ...(task.moduleId ? { moduleId: task.moduleId } : {}), ...(task.path ? { path: task.path } : {}),
        layer, ...(altitude !== null ? { altitudeKm: altitude, captureSpeedResidual: residual } : {}),
        message: `${ship.id} ${where} and ${why}; ${task.moduleId ? `${task.moduleId}'s ` : "its "}capture at ${task.bodyId} will wait without excavating.`,
        recovery: !drives ? "Task a hull with live drives for this site, or transfer the capture module to one." :
          `Use draft_edit({snapshotId,shipId:${quoteText(ship.id)},patch:{flightPreset:{kind:"capture-approach",bodyId:${quoteText(task.bodyId)}${task.moduleId ? `,moduleId:${quoteText(task.moduleId)}` : ""}}}}) (it prepends public gateway legs from deeper layers), or give this hull a flight that orbits ${task.bodyId} in the capture band; then validate and preview.` });
    }
  }
  return warnings;
}
function reconcileCaptureWarnings(result, w, side, command, forecast) {
  const ids = new Set(forecast.paths.map(p => p.id));
  result.warnings = (result.warnings || []).filter(warning =>
    !["CAPTURE_NOT_APPROACHING", "CAPTURE_APPROACH_INTERRUPTED", "CAPTURE_GEOMETRY_NOT_ESTABLISHED"].includes(warning.code) ||
      !ids.has(warning.shipId));
  result.warnings.push(...captureApproachWarnings(w, side, command, forecast.paths).filter(warning => ids.has(warning.shipId)));
}
// Excavation is shared persistent site work (w.sites) and survives task changes;
// only uninterrupted final coupling restarts. Label each consequence explicitly.
function captureResetWarnings(w, side, command, flightEdits) {
  const RULES = rulesFor(w), warnings = [];
  const progressed = state => state && (state.extraction?.active || state.extraction?.excavation > 0 ||
    state.extraction?.coupling > 0 || state.captureProgress > 0);
  const capturesAt = (group, ship, bodyId) => {
    const legs = group.flight?.mode === "sequence" ? group.flight.legs : group.flight ? [group.flight] : [];
    return legs.some(leg => leg?.mode === "capture" && leg.bodyId === bodyId) ||
      Object.entries(group.moduleMissions || {}).some(([id, mission]) => mission?.mode === "capture" && mission.bodyId === bodyId &&
        ship.inventory.some(m => m.id === id && m.type === "capture"));
  };
  const effect = (ship, group, m, state, task, path) => {
    const bodyId = state.extraction?.bodyId ?? state.flight?.bodyId ?? null;
    const excavation = state.extraction?.excavation ?? 0, coupling = state.extraction?.coupling ?? 0;
    const cargo = carriedRelics(w, ship), loaded = cargo.some(r => r.moduleId === m.id);
    if (loaded || state.extraction?.complete) return {
      code: loaded ? "CAPTURE_TASK_ENDED_WITH_CARGO" : "CAPTURE_TASK_ENDED", blocking: false,
      shipId: ship.id, moduleId: m.id, path, bodyId, task, work: "ended",
      excavation, excavationStatus: "retained", coupling, couplingStatus: "complete",
      cargoStatus: loaded ? "retained-aboard" : "not-on-this-module",
      message: `${ship.id}: ${loaded ? "authenticated cargo stays aboard; only the site task ends" :
        "the completed site task ends; completed coupling is not reset (a completed cycle alone is not proof of cargo)"}. Site excavation is retained.`,
    };
    const resumes = task !== "restarted" && bodyId !== null && capturesAt(group, ship, bodyId);
    const work = task === "restarted" ? "continues" : resumes ? "paused-until-new-task-active" : "paused-until-retasked";
    const site = bodyId ?? "its site";
    const consequence = [
      `site excavation ${excavation.toFixed(1)}/${RULES.excavationDwell} s is retained at ${site}`,
      coupling > 0 ? `${coupling.toFixed(1)} s of final coupling is reset (coupling restarts from 0 of ${RULES.captureDwell} s)` : null,
    ].filter(Boolean).join("; ");
    const action = task === "cancelled" ? `cancels ${m.id}'s capture task at ${site}` :
      task === "restarted" ? `restarts ${m.id}'s capture task at ${site}` : `moves ${m.id}'s capture task away from ${site}`;
    const pause = work === "continues" ? "" : work === "paused-until-new-task-active" ?
      ` Work there pauses until the new capture task at ${site} is active and in capture geometry.` :
      ` Work there pauses until a capture task at ${site} is assigned again.`;
    return { code: coupling > 0 ? "CAPTURE_PROGRESS_RESET" : "CAPTURE_TASK_PAUSED", blocking: false, shipId: ship.id, moduleId: m.id, path,
      bodyId, task, work, excavation, excavationStatus: "retained", coupling, couplingStatus: coupling > 0 ? "reset" : "none",
      message: `${ship.id}: this edit ${action}; ${consequence}.${pause}${cargo.length ? " Other authenticated cargo stays aboard." : ""}` };
  };
  for (const [groupIndex, group] of (Array.isArray(command?.groups) ? command.groups : []).entries())
    for (const id of Array.isArray(group?.shipIds) ? group.shipIds : []) {
      const ship = w.ships.find(s => s.id === id && s.side === side);
      if (!ship) continue;
      if (group.flight && !flightEdits.get(group)?.continues && !captureSequenceProgress(ship, group.flight)) {
        const loss = Commands.captureFlightWarning(ship, group, groupIndex);
        for (const m of ship.inventory.filter(m => m.type === "capture" && m.captureState?.originId === ship.id &&
          (m.captureState.flight || m.captureState.flightRevision === ship.flightRevision) &&
          !explicitCaptureState(m.captureState) && progressed(m.captureState))) {
          if (loss?.moduleId === m.id && !moduleCarries(w, m.id)) { warnings.push(loss); continue; }
          const warning = effect(ship, group, m, m.captureState, "cancelled", `groups[${groupIndex}].flight`);
          warnings.push({ ...warning, recovery: warning.work === "ended" ?
            "Continue the departure if intended; any authenticated cargo remains bound to its capture module." :
            `Omit flight for ${id} to keep the capture uninterrupted, or assign moduleMissions.${m.id} {mode:"capture",bodyId} so the module task survives later flight edits.` });
        }
      }
      for (const [moduleId, mission] of Object.entries(group.moduleMissions || {})) {
        const m = ship.inventory.find(m => m.id === moduleId && m.type === "capture");
        if (!m || !progressed(m.captureState)) continue;
        if (mission !== null && explicitCaptureState(m.captureState) && sameCaptureMission(m.captureState.flight, mission)) continue;
        const bodyId = m.captureState.extraction?.bodyId ?? m.captureState.flight?.bodyId ?? null;
        const task = mission === null ? "cancelled" : mission.bodyId === bodyId && mission.mode === m.captureState.flight?.mode ? "restarted" : "moved";
        const warning = effect(ship, group, m, m.captureState, task, `groups[${groupIndex}].moduleMissions.${moduleId}`);
        if (task === "restarted" && warning.couplingStatus === "none") continue;
        warnings.push({ ...warning,
          recovery: warning.work === "ended" ? "End or retask the completed site task if intended; any authenticated cargo stays aboard." :
            `Omit moduleMissions.${moduleId} (or resend the identical mission) to keep the current capture task uninterrupted.` });
      }
    }
  return warnings;
}
// Advisory planning check only: the runtime friendly-beam gate is unchanged.
// It uses own exact hull geometry/forecast paths and delivered contact CV
// estimates; the margin approximates an aged own navigation fix.
const FRIENDLY_BEAM = { navigationAge: 5, reachFactor: 1.25, laneStepSeconds: .5, laneSamples: 240 };
function friendlyBeamWarnings(w, side, command, paths = null, planningShips = null) {
  const pool = contactsFor(w, side), groups = Array.isArray(command?.groups) ? command.groups : [];
  const own = (planningShips || w.ships).filter(s => s.side === side && s.alive !== false);
  const groupFor = id => groups.find(g => Array.isArray(g?.shipIds) && g.shipIds.includes(id));
  const pathOf = new Map((paths || []).map(p => [p.id, p.points]));
  const pose = (ship, t) => {
    const points = pathOf.get(ship.id);
    if (!points?.length || t <= points[0].time) return points?.[0] ? { ...points[0] } : { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, layer: Space.layer(ship) };
    const j = points.findIndex(p => p.time >= t);
    if (j < 0) return { ...points.at(-1) };
    const a = points[j - 1], b = points[j], h = b.time - a.time, u = h > 0 ? (t - a.time) / h : 1;
    if (a.layer !== b.layer || a.segment !== b.segment) return { ...(u < .5 ? a : b) };
    const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
    return { x: h00 * a.x + h10 * h * a.vx + h01 * b.x + h11 * h * b.vx, y: h00 * a.y + h10 * h * a.vy + h01 * b.y + h11 * h * b.vy,
      vx: a.vx + (b.vx - a.vx) * u, vy: a.vy + (b.vy - a.vy) * u, layer: a.layer };
  };
  const shooters = [];
  for (const ship of own) {
    const lasers = ship.inventory.filter(m => m.type === "laser" && m.hp > 0);
    if (!lasers.length) continue;
    const group = groupFor(ship.id);
    const missions = lasers.map(m => ContactTargeting.withPinFallback(groupModuleMission(ship, m, group), w.time));
    const targets = new Map();
    for (const mission of missions) {
      if (!mission || mission.enabled === false) continue;
      const local = () => pool.filter(c => c.ownerId === ship.id && ContactTargeting.preferAutoTrack(c, undefined, Space.layer(ship), w.time));
      const found = mission.mode === "track" ? (mission.targetIds || [mission.targetId]).filter(Boolean)
        .map(id => Combat.resolveDeliveredContact(ship, id, pool, w.time)).filter(Boolean) :
        mission.mode === "auto" ? local().sort((p, q) => Combat.contactEvidenceEpoch(q) - Combat.contactEvidenceEpoch(p) ||
          (p.id < q.id ? -1 : p.id > q.id ? 1 : 0)).slice(0, 2) : [];
      for (const c of found) if (c.x !== undefined) targets.set(c.id, c);
    }
    if (targets.size) shooters.push({ ship, targets: [...targets.values()] });
  }
  if (!shooters.length || own.length < 2) return [];
  const reach = RULES.engagementRange, found = new Map(), lineTimes = new Map(), horizonEnd = new Map();
  for (const { ship, targets } of shooters) {
    const sampled = (pathOf.get(ship.id) || []).map(p => p.time), last = sampled.length ? Math.max(...sampled) : w.time;
    // Interpolated lane grid so a clearing time is not limited to sparse coast samples.
    const step = Math.max(FRIENDLY_BEAM.laneStepSeconds, (last - w.time) / FRIENDLY_BEAM.laneSamples), grid = [];
    for (let t = w.time + step; t < last; t += step) grid.push(+t.toFixed(3));
    const times = [...new Set([w.time, ...sampled, ...grid])].sort((a, b) => a - b);
    const lines = [];
    lineTimes.set(ship.id, lines); horizonEnd.set(ship.id, times.at(-1));
    for (const t of times) {
      const origin = pose(ship, t);
      for (const target of targets) {
        const age = t - (target.epoch ?? w.time);
        const tx = target.x + (target.vx || 0) * age, ty = target.y + (target.vy || 0) * age;
        const range = Math.hypot(tx - origin.x, ty - origin.y);
        if (!(range > 0) || range > reach * FRIENDLY_BEAM.reachFactor) continue;
        if (lines.at(-1) !== t) lines.push(t);
        const ux = (tx - origin.x) / range, uy = (ty - origin.y) / range, length = Math.min(range, reach);
        for (const friend of own) {
          if (friend.id === ship.id) continue;
          const p = pose(friend, t);
          if ((p.layer ?? Space.layer(friend)) !== (origin.layer ?? Space.layer(ship))) continue;
          const along = (p.x - origin.x) * ux + (p.y - origin.y) * uy;
          if (along <= 0 || along > length) continue;
          const clearance = Math.abs((p.x - origin.x) * uy - (p.y - origin.y) * ux);
          const required = friend.radius + 3 * Combat.beamRadius(along, SENSOR.beamWaist, SENSOR.beamDivergence) +
            .5 * accelerationBound(friend) * FRIENDLY_BEAM.navigationAge ** 2;
          if (clearance >= required) continue;
          const key = `${ship.id}\u0000${friend.id}`, entry = found.get(key);
          if (entry) { entry.lastAt = t; entry.samples++; if (!entry.targetIds.includes(target.id)) entry.targetIds.push(target.id); continue; }
          found.set(key, { code: "FRIENDLY_BEAM_OBSTRUCTION", blocking: false, shipId: ship.id, blockerId: friend.id,
            targetIds: [target.id], firstAt: t, lastAt: t, samples: 1, alongKm: along, clearanceKm: clearance, requiredClearanceKm: required,
            suggestedSeparationKm: Math.ceil(required - clearance + 1),
            basis: paths ? "Own preview paths and delivered contact constant-velocity estimates; advisory, not the runtime fire gate." :
              "Own hull positions at this boundary and delivered contact estimates; advisory, not the runtime fire gate." });
        }
      }
    }
  }
  const byId = new Map(own.map(s => [s.id, s]));
  const separation = (f, t) => { const a = pose(byId.get(f.shipId), t), b = pose(byId.get(f.blockerId), t);
    return +Math.hypot(a.x - b.x, a.y - b.y).toFixed(1); };
  return [...found.values()].map(f => {
    // Lane clearance: the first sampled line after the last obstructed sample. Clearing happened in (lastAt, clearAt].
    const lines = lineTimes.get(f.shipId), end = horizonEnd.get(f.shipId), clearAt = lines.find(t => t > f.lastAt);
    const lane = !paths ? "current-boundary-only" : clearAt !== undefined ? "clears" :
      f.lastAt >= end ? "obstructed-at-horizon-end" : "no-line-after-last-obstruction";
    const clearance = { lane, obstructedAtStart: f.firstAt <= w.time, lastObstructedAt: f.lastAt,
      ...(clearAt !== undefined ? { clearAt, clearAfterSeconds: +(clearAt - w.time).toFixed(2) } : { clearAt: null }),
      separationKm: { atFirstObstruction: separation(f, f.firstAt), ...(clearAt !== undefined ? { atClear: separation(f, clearAt) } : {}),
        ...(paths ? { atHorizonEnd: separation(f, end) } : {}) },
      ...(paths ? { horizonEnd: end, sampleSeconds: +Math.max(FRIENDLY_BEAM.laneStepSeconds, (end - w.time) / FRIENDLY_BEAM.laneSamples).toFixed(2) } : {}) };
    const when = lane === "clears" ? ` Lane predicted clear by t=${clearAt.toFixed(1)} s (${(clearAt - w.time).toFixed(1)} s from now; ` +
      `separation ${clearance.separationKm.atClear} km).` : lane === "obstructed-at-horizon-end" ?
      ` Still obstructed at the forecast end (t=${end.toFixed(1)} s).` : lane === "no-line-after-last-obstruction" ?
      ` After t=${f.lastAt.toFixed(1)} s no delivered target is within reach, so no lane time is forecast.` :
      " Current positions only; preview_draft forecasts when this lane clears.";
    return { ...f, ...clearance,
      alongKm: +f.alongKm.toFixed(1), clearanceKm: +f.clearanceKm.toFixed(2), requiredClearanceKm: +f.requiredClearanceKm.toFixed(2),
      message: `${f.blockerId} is predicted to sit in ${f.shipId}'s laser line toward ${f.targetIds.join(", ")} ` +
        `(${f.clearanceKm.toFixed(1)} km off the line, ${f.alongKm.toFixed(0)} km downrange; about ${f.requiredClearanceKm.toFixed(1)} km clearance needed). ` +
        `${f.shipId}'s laser will withhold fire (friendly-beam-obstruction) while this geometry lasts; no energy is spent.` + when,
      assumptions: LANE_ASSUMPTIONS,
      recovery: `Separate ${f.blockerId} from ${f.shipId}'s firing line by at least ${f.suggestedSeparationKm} km more: ` +
        "change one hull's orbit altitude or phase, offset its formation slot sideways, or retarget so the line no longer crosses the blocker." };
  });
}
const LANE_ASSUMPTIONS = "Own hulls follow these orders exactly; delivered target tracks hold constant velocity; current laser targeting. " +
  "No enemy manoeuvre, fire, damage or shield state is modelled. Lane clearance is fire geometry only, not a survival forecast.";
// Compact per-pair lane-clearance summary for previews: when each own hull stops occluding another's firing line.
function laneClearanceSummary(warnings) {
  const rows = warnings.filter(w => w.code === "FRIENDLY_BEAM_OBSTRUCTION");
  if (!rows.length) return null;
  return { pairs: rows.slice(0, 8).map(w => ({ shooterId: w.shipId, blockerId: w.blockerId, targetIds: w.targetIds.slice(0, 3),
    lane: w.lane, obstructedAtStart: w.obstructedAtStart, lastObstructedAt: w.lastObstructedAt, clearAt: w.clearAt,
    ...(w.clearAfterSeconds !== undefined ? { clearAfterSeconds: w.clearAfterSeconds } : {}), ...(w.sampleSeconds ? { sampleSeconds: w.sampleSeconds } : {}), separationKm: w.separationKm })),
    omitted: Math.max(0, rows.length - 8), assumptions: LANE_ASSUMPTIONS };
}
function explicitCaptureState(state) {
  return typeof state?.binding === "string" && state.binding.startsWith("explicit:");
}
function cargoOutcome(operation) {
  return operation?.status === "cargo-acquired" || operation?.status === "secured";
}
function clearCaptureTask(module) {
  const { extraction, originId, flightRevision } = module.captureState || {};
  if (cargoOutcome(extraction)) module.captureState = { extraction, originId, flightRevision };
  else delete module.captureState;
}
function sameCaptureMission(flight, mission) {
  const { moduleId, startedAt, ...stored } = flight || {};
  const { moduleId: ignored, ...requested } = mission || {};
  return deepEqual(stored, requested, { ignoreUndefined: true });
}
function operationReadiness(w, ship) {
  const RULES = rulesFor(w);
  const current = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
  const pickup = current.mode === "capture" && capturePickupReceipt(ship, current);
  const task = (pickup && ship.inventory.find(m => m.id === pickup.moduleId)?.captureState) ||
    ship.inventory.find(m => m.captureState?.flight &&
      (current.moduleId === m.id || ship.captureBinding && m.captureState.binding === ship.captureBinding))?.captureState ||
    ship.inventory.find(m => m.captureState?.extraction?.active)?.captureState ||
    ship.inventory.find(m => m.captureState?.flight)?.captureState;
  const flight = task?.flight || current;
  const operation = task?.extraction || ship.extraction ||
    ship.inventory.find(m => cargoOutcome(m.captureState?.extraction))?.captureState.extraction;
  const bodyId = (["capture", "orbit", "rendezvous"].includes(flight.mode) && flight.bodyId) ||
    (cargoOutcome(operation) && operation.bodyId);
  if (!bodyId) return null;
  const body = w.bodies.find(b => b.id === bodyId);
  if (!body || Space.layer(ship) !== 0) return null;
  const pose = bodyPose(w.bodies, body.id, w.time);
  const altitude = Math.hypot(ship.x - pose.x, ship.y - pose.y) - body.radius;
  const relativeSpeed = Math.hypot(ship.vx - pose.vx, ship.vy - pose.vy);
  const conditions = Commands.captureConditions(ship, { ...body, ...pose }, RULES);
  const captureMission = flight.mode === "capture";
  const result = ["cargo-acquired", "secured", "site-secured", "no-relic-found", "invalidated", "contested"].includes(operation?.status);
  return { bodyId: body.id, altitude, relativeSpeed, captureSpeedResidual: CaptureGeometry.speedResidual(ship, pose, body),
    conditions: conditions?.conditions,
    captureGeometry: operationGeometry(w, ship, body),
    altitudeLimit: RULES.captureAltitude, speedLimit: RULES.captureSpeed,
    stage: result ? operation.status : !captureMission ? "survey-approach" : ship.extraction?.active ?
      ship.extraction.excavation < RULES.excavationDwell ? "working" : "coupling" :
      ship.extraction?.excavation > 0 ? "paused" : "approaching",
    message: result ? operation.action : !captureMission ? "Survey evidence can accumulate during a flyby; exact orbit completion is not required." :
      !moduleCount(ship, "capture") ? "No live capture hardware." :
      ship.captureTarget?.status === "awaiting-evidence" ? "Awaiting delivered body qualification; approach alone is not excavation." :
      operationGeometry(w, ship, body) ? "Capture geometry met; inspect evidence, excavation and coupling state." :
      `Outside capture geometry: altitude ${altitude.toFixed(1)} km (above hull clearance, ≤${RULES.captureAltitude}); velocity residual ${conditions?.captureSpeedResidual.toFixed(2)} km/s (≤${RULES.captureSpeed}). ` +
      "Preserve useful guidance or preview capture-approach before replacing it; these current residuals are not an ETA." };
}
function captureBindingKey(ship, order) {
  return `${ship.id}:${ship.flightRevision || 0}:${ship.flightProgress?.index || 0}:${hashValue(order)}`;
}
function pickupMatches(receipt, order, moduleId) {
  return receipt.at >= (order.startedAt ?? 0) && (!moduleId || receipt.moduleId === moduleId) &&
    (order.bodyId ? receipt.bodyId === order.bodyId : order.cargoId ? receipt.cargoId === order.cargoId : true);
}
function capturePickupReceipt(ship, order) {
  const moduleId = ship.captureModule?.id ?? order.moduleId;
  const completion = ship.captureLegCompletion, revision = ship.flightRevision ?? 0;
  if (!ship.captureModule) return completion?.revision === revision &&
    completion.index === (ship.flightProgress?.index ?? 0) && pickupMatches(completion, order, moduleId) ? completion : undefined;
  const receipts = ship.captureReceipts;
  for (let i = 0; i < (receipts?.length ?? 0); i++) {
    const r = receipts[i];
    if (r.originId === ship.id && r.taskRevision === revision &&
        pickupMatches(r, order, moduleId)) return r;
  }
}
function recordCapturePickup(ship, moduleId, bodyId, cargoId, at, assumes) {
  const receipt = { moduleId, bodyId, cargoId, at, originId: ship.id };
  const hull = ship.physicalGroup ?? ship, order = installedCaptureOrder(hull);
  const credited = order?.mode === "capture" && pickupMatches(receipt, order, order.moduleId) &&
    !capturePickupReceipt(hull, order);
  if (credited)
    completeHullCapture(hull, receipt);
  (ship.captureReceipts ||= []).push({ ...receipt, taskRevision: ship.flightRevision ?? 0,
    legIndex: credited ? hull.flightProgress?.index ?? 0 : null, ...(assumes ? { assumes } : {}) });
}
function completeHullCapture(ship, { moduleId, bodyId, cargoId, at, originId = ship.id }) {
  ship.captureLegCompletion = { moduleId, bodyId, cargoId, at, originId,
    revision: ship.flightRevision ?? 0, index: ship.flightProgress?.index ?? 0 };
}
function installedCaptureOrder(ship) {
  const hold = PatternFlight.waiting(ship);
  if (hold) return hold;
  const { flight, flightProgress: progress } = ship;
  if (flight.mode !== "sequence") return flight;
  if (progress?.status === "complete" || progress?.status === "failed") return null;
  const leg = flight.legs[progress?.index ?? 0];
  return leg?.mode === "capture" ? { ...leg, startedAt: progress?.startedAt ?? flight.startedAt } : null;
}
function installedCaptureModule(ship, order) {
  if (order?.mode !== "capture") return;
  let first, working;
  for (const m of ship.inventory) {
    const state = m.captureState;
    if (m.type !== "capture" || m.hp <= 0 || !state?.flight ||
        order.moduleId && order.moduleId !== m.id || !captureTaskMatches(state.flight, order)) continue;
    if (m.id === order.moduleId || state.binding && state.binding === ship.captureBinding) return m;
    first ??= m;
    if (state.extraction?.active || state.captureSince != null) working ??= m;
  }
  return working ?? first;
}
function captureCancelled(ship, moduleId, index = ship.flightProgress?.index ?? 0, group) {
  const cancelled = ship.captureCancellations;
  return !group?.flight && cancelled?.index === index && cancelled.moduleIds.includes(moduleId);
}
function activeExplicitCapture(ship, order) {
  for (const m of ship.inventory) {
    if (matchesExplicitCapture(m, order)) return true;
  }
  return false;
}
function matchesExplicitCapture(m, order) {
  return m.type === "capture" && m.hp > 0 && (!order.moduleId || order.moduleId === m.id) &&
    explicitCaptureState(m.captureState) && captureTaskMatches(m.captureState.flight, order);
}
function flightCaptureSlot(w, ship, order) {
  if (order?.mode !== "capture" || !w?.relic && !w?.relics) return;
  for (const m of ship.inventory) {
    if (m.type !== "capture" || m.hp <= 0 || order.moduleId && order.moduleId !== m.id ||
        explicitCaptureState(m.captureState) || captureCancelled(ship, m.id) ||
        ship.projectedCaptureModuleIds?.includes(m.id)) continue;
    if (!moduleCarries(w, m.id)) return m;
  }
}
function reconcileFlightCapture(w, ship, order = installedCaptureOrder(ship), inspectBindings = true, intel, at = w.time) {
  const prior = ship.captureBinding;
  const completed = (order?.mode === "capture" ? capturePickupReceipt(ship, order) :
    ship.flight.mode === "capture" && capturePickupReceipt(ship, ship.flight));
  const explicit = order?.mode === "capture" && activeExplicitCapture(ship, order);
  const slot = completed || explicit ? undefined : flightCaptureSlot(w, ship, order);
  const installed = slot?.captureState;
  const sameTask = !!prior && installed?.binding === prior && installed.originId === ship.id &&
    installed.flight?.moduleId === slot.id && captureTaskMatches(installed.flight, order);
  if (!inspectBindings && (sameTask && installed.flightRevision === (ship.flightRevision || 0) &&
      installed.flight.startedAt === order.startedAt || !slot && !prior)) return;
  const key = slot ? captureBindingKey(ship, order) : null;
  for (const m of ship.inventory) {
    const state = m.captureState;
    if (m.type !== "capture" || !state?.flight || explicitCaptureState(state)) continue;
    if (m !== slot || !sameTask) clearCaptureTask(m);
  }
  if (sameTask) {
    if (key !== prior) {
      installed.binding = key;
      installed.flight = { ...clone(order), moduleId: slot.id };
      installed.flightRevision = ship.flightRevision || 0;
    }
    if (ship.captureTarget?.bodyId === order.bodyId && ship.captureTarget?.status === "committed" &&
        (key !== prior || !installed.captureTarget || installed.captureTarget.status === "awaiting-evidence"))
      installed.captureTarget = clone(ship.captureTarget);
    ship.captureBinding = key;
    return;
  }
  delete ship.captureBinding;
  if (!slot) {
    if (prior && !completed && !explicit) pauseUntaskedCapture(ship);
    return;
  }
  if (order.bodyId && ship.captureTarget?.bodyId !== order.bodyId) committedCapture(w, ship, order, { intel, at });
  const commitment = order.bodyId && ship.captureTarget?.bodyId === order.bodyId ? ship.captureTarget : null;
  const body = commitment?.status === "committed" && w.bodies.find(b => b.id === order.bodyId);
  const nowWorking = body && ship.extraction?.active && ship.extraction.bodyId === body.id &&
    operationGeometry(w, ship, body, at);
  // Preserve the site's excavation, not the previous module's coupling or attendance clock.
  const extraction = nowWorking ? { bodyId: body.id, active: true, lastAt: at, coupling: 0, complete: false } : null;
  pauseUntaskedCapture(ship);
  slot.captureState = { flight: { ...clone(order), moduleId: slot.id }, flightRevision: ship.flightRevision || 0,
    originId: ship.id, binding: key, boundAt: at, captureTarget: clone(commitment), extraction,
    captureSince: null, captureProgress: 0 };
  ship.captureBinding = key;
}
function updatedCaptureLeg(w, ship, at, intel) {
  const index = ship.flightProgress?.index, status = ship.flightProgress?.status;
  const order = activeFlight(ship, ship.flight, w.bodies, at, intel.contacts, intel.fix, true);
  if (ship.flight.mode === "sequence" && (index !== ship.flightProgress?.index || status !== ship.flightProgress?.status)) return order;
}
const captureFields = ["extraction", "captureSince", "captureProgress", "captureTarget", "looseCaptureTarget"];
const captureWorkspaces = new WeakMap(), emptyCaptureContext = Object.freeze({});
function captureWorkspace(w) {
  let scratch = captureWorkspaces.get(w);
  if (!scratch) {
    scratch = { world: w, actors: [], moduleActors: new WeakMap(), summarized: new Set(), changedLeg: new Map(),
      operations: new Map(), operationRows: new WeakMap(), blockedSites: new Set(), attendance: new Map(),
      contested: new Set(), acquired: new Set(), dropped: new Set(), looseEligible: new Map(), looseActors: [],
      objectiveOrder: [], candidates: [],
      pose: {}, evidenceOptions: {} };
    scratch.intelFor = ship => scratch.context.intelligenceFor?.(ship) ?? captureIntel(w, ship);
    captureWorkspaces.set(w, scratch);
  }
  return scratch;
}
function captureActor(scratch, ship, module) {
  let actor = scratch.moduleActors.get(module);
  if (!actor || actor.physicalGroup !== ship) {
    actor = Object.create(ship);
    actor.captureModule = module;
    actor.physicalGroup = ship;
    scratch.moduleActors.set(module, actor);
  }
  const state = module.captureState;
  // The actor borrows hull geometry and edits only its own module's task records.
  for (const key of captureFields) actor[key] = state[key] ?? null;
  actor.flight = state.flight; actor.flightRevision = state.flightRevision;
  actor.flightProgress = undefined;
  actor.captureReceipts = ship.captureReceipts ||= [];
  return actor;
}
function publishCaptureStatus(w, ship, captureModule, operation, at) {
  const owner = captureModule || ship, prior = owner.captureNotice;
  const status = !ship.alive || captureModule && captureModule.hp <= 0 ? "unavailable" :
    !operation ? "inactive" : !operation.active && operation.status === "contested" ? "paused" : operation.status;
  const blocked = status === "contested";
  if (!prior && !blocked) return;
  const bodyId = operation?.bodyId ?? prior.bodyId, reason = operation?.reason ?? null;
  if (prior && prior.status === status && prior.reason === reason && prior.bodyId === bodyId && prior.shipId === ship.id) return;
  const epoch = !prior && status === operation?.status && Number.isFinite(operation.changedAt) ? operation.changedAt : at;
  const row = { shipId: ship.id,
    ...(captureModule ? { moduleId: captureModule.id } : {}), bodyId, status, reason, blocked,
    epoch, revision: (prior?.revision || 0) + 1,
    ...(blocked ? { blockedSince: prior?.blocked && prior.bodyId === bodyId && prior.reason === reason ? prior.blockedSince : epoch } : {}) };
  Fleet.transmit(w, systemApi, ship, "capture-status", row, undefined, { at });
  owner.captureNotice = Fleet.storeRecord(row);
}
function settleCaptureActor(actor) {
  const { captureState } = actor.captureModule;
  for (const key of captureFields) captureState[key] = actor[key] ?? null;
}
function summarizeCapture(ship, actor) {
  const work = actor.extraction;
  if (work) {
    const view = ship.extraction !== work && ship.extraction?.bodyId === work.bodyId ? ship.extraction : (ship.extraction = {});
    Object.assign(view, work);
    if (!work.contest) delete view.contest;
  } else ship.extraction = null;
  ship.captureSince = actor.captureSince; ship.captureProgress = actor.captureProgress;
  const target = actor.captureTarget, prior = ship.captureTarget;
  if (target?.bodyId !== prior?.bodyId || target?.status !== prior?.status || target?.evidenceEpoch !== prior?.evidenceEpoch ||
      target?.invalidatedAt !== prior?.invalidatedAt || target?.reason !== prior?.reason || target?.basis !== prior?.basis)
    ship.captureTarget = target ? { ...target } : null;
}
function capture(w, dt, context = emptyCaptureContext) {
  const at = context.at ?? w.time;
  const scratch = beginCapture(w, context, at);
  prepareCapturePhysical(w, scratch, context, at);
  finishCapture(w, scratch, context, at);
}
function beginCapture(w, context, at) {
  const subjects = context.ships ?? w.ships;
  const scratch = captureWorkspace(w), { actors, intelFor, summarized, changedLeg } = scratch;
  scratch.context = context;
  actors.length = 0; summarized.clear(); changedLeg.clear();
  for (const ship of subjects) {
    if (!ship.inventory.length) continue;
    const intel = intelFor(ship);
    const current = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    const order = activeFlight(ship, ship.flight, w.bodies, at, intel.contacts, intel.fix, true);
    reconcileFlightCapture(w, ship, order, false, intel, at);
    if ((current.mode === "capture") && !capturePickupReceipt(ship, current) &&
        (!ship.inventory.some(m => m.type === "capture" && m.hp > 0 && (!current.moduleId || current.moduleId === m.id) &&
          captureTaskMatches(m.captureState?.flight, current)) || ship.extraction?.bodyId !== current.bodyId)) {
      pauseUntaskedCapture(ship);
    }
    const first = actors.length;
    for (const m of ship.inventory) if (m.type === "capture") {
      if (m.captureState?.flight) actors.push(captureActor(scratch, ship, m));
      else if (!context.forecast && m.captureNotice) publishCaptureStatus(w, ship, m, null, at);
    }
    if (actors.length > first && !context.forecast && ship.captureNotice)
      publishCaptureStatus(w, ship, undefined, null, at);
    if (actors.length === first && (!context.forecast || current.mode === "capture" ||
        order.mode === "capture" || ship.extraction)) actors.push(ship);
  }
  return scratch;
}
function finishCapture(w, scratch, context, at) {
  const subjects = context.ships ?? w.ships;
  const { actors, intelFor, summarized, changedLeg } = scratch;
  capturePhysical(w, scratch, context, at);
  truthObservers.get(w)?.captures(w, at, actors);
  if (context.secured) {
    // Store the pickup, but do not advance any standing route after the projected match end.
    for (const actor of actors) if (actor.captureModule) {
      settleCaptureActor(actor);
      actor.physicalGroup.carryingRelic = hullCarries(w, actor.physicalGroup);
      if (scratch.acquired.has(actor)) summarizeCapture(actor.physicalGroup, actor);
    }
    scratch.context = emptyCaptureContext;
    return;
  }
  for (const actor of actors) {
    if (!context.forecast) publishCaptureStatus(w, actor.physicalGroup ?? actor, actor.captureModule, actor.extraction, at);
    if (!actor.captureModule) continue;
    const m = actor.captureModule, ship = actor.physicalGroup;
    settleCaptureActor(actor);
    ship.carryingRelic = hullCarries(w, ship);
    const current = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    const pickup = (current.mode === "capture") && capturePickupReceipt(ship, current);
    const matching = (current.mode !== "capture") ||
      m.hp > 0 && (!pickup || pickup.moduleId === m.id) && captureTaskMatches(m.captureState.flight, current);
    if (matching && (current.moduleId === m.id || m.captureState.binding === ship.captureBinding)) {
      summarizeCapture(ship, actor);
      summarized.add(ship);
      const order = updatedCaptureLeg(w, ship, at, intelFor(ship));
      if (order) changedLeg.set(ship, order);
      else if (ship.captureBinding && pickup?.at === at)
        changedLeg.set(ship, installedCaptureOrder(ship));
    }
  }
  for (const ship of subjects) if (!summarized.has(ship)) {
    const current = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    const pickup = (current.mode === "capture") && capturePickupReceipt(ship, current);
    let actor;
    for (const m of ship.inventory) {
      if (!m.captureState?.flight) continue;
      const a = scratch.moduleActors.get(m);
      if (!a || a.physicalGroup !== ship || (current.mode === "capture") &&
        (m.hp <= 0 || current.moduleId && current.moduleId !== m.id || !captureTaskMatches(a.flight, current))) continue;
      if (pickup ? m.id === pickup.moduleId : a.extraction?.active) { actor = a; break; }
      if (!pickup && !actor) actor = a;
    }
    if (actor) {
      summarizeCapture(ship, actor);
      if ((current.mode === "capture")) {
        const order = updatedCaptureLeg(w, ship, at, intelFor(ship));
        if (order) changedLeg.set(ship, order);
      }
    }
  }
  for (const [ship, order] of changedLeg) reconcileFlightCapture(w, ship, order, false, intelFor(ship), at);
  scratch.context = emptyCaptureContext;
  if (!context.ships && !context.forecast) PublicRelics.adjudicate(w, COSTS, at);
}
function prepareCapturePhysical(w, scratch, context, at) {
  if (w.phase === "complete") return;
  const { actors, intelFor, operations, blockedSites, attendance, contested, acquired,
    looseEligible, looseActors, pose, evidenceOptions } = scratch;
  evidenceOptions.at = at;
  operations.clear(); blockedSites.clear(); attendance.clear();
  looseActors.length = 0; contested.clear(); acquired.clear(); looseEligible.clear(); scratch.dropped.clear();
  if (context.contests) for (const bodyId of context.contests.keys()) blockedSites.add(bodyId);
  for (const ship of actors) {
    const intel = intelFor(ship), fix = intel.fix;
    const order = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    if ((order.mode === "capture") && capturePickupReceipt(ship, order)) continue;
    evidenceOptions.intel = intel;
    const committed = committedCapture(w, ship, order, evidenceOptions);
    const flight = activeFlight(ship, ship.flight, w.bodies, at, intel.contacts, fix, true);
    const body = bodyById(w.bodies, order.bodyId ?? (!order.cargoId && fix?.kind === "body" ? fix.bodyId : null));
    const slot = captureTaskSlot(w, ship, order);
    const working = slot && flight.mode === "capture" &&
      (committed ? committed.status === "committed" : fix?.kind === "body" && fix.bodyId === body?.id);
    if (body && working && operationGeometry(w, ship, body, at, bodyPose(w.bodies, body.id, at, pose)))
      attendance.set(body.id, (attendance.get(body.id) || 0) | (ship.side === "a" ? 1 : 2));
  }
}
function capturePhysical(w, scratch, context, at) {
  if (w.phase === "complete") return;
  const { excavationDwell = RULES.excavationDwell, captureDwell = RULES.captureDwell,
    looseCaptureRange = RULES.looseCaptureRange, looseCaptureSpeed = RULES.looseCaptureSpeed,
    looseCaptureDwell = RULES.looseCaptureDwell, outerRadius = RULES.outerRadius } = context.rules ?? w.rules ?? RULES;
  const { actors, intelFor, operations, operationRows, blockedSites, attendance, contested, acquired,
    looseEligible, looseActors, objectiveOrder, candidates, pose, evidenceOptions } = scratch;
  for (const [bodyId, sides] of attendance) if (sides === 3) blockedSites.add(bodyId);
  for (const ship of actors) {
    const intel = intelFor(ship), fix = intel.fix;
    const order = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    if ((order.mode === "capture") && capturePickupReceipt(ship, order)) continue;
    evidenceOptions.intel = intel;
    const committed = committedCapture(w, ship, order, evidenceOptions);
    const flight = activeFlight(ship, ship.flight, w.bodies, at, intel.contacts, fix, true);
    const body = bodyById(w.bodies, order.bodyId ?? (!order.cargoId && fix?.kind === "body" ? fix.bodyId : null));
    const ownCargo = hullCarries(w, ship);
    const emptySlot = captureTaskSlot(w, ship, order);
    const working = !!emptySlot && flight.mode === "capture" &&
      (committed ? committed.status === "committed" : fix?.kind === "body" && fix.bodyId === body?.id);
    const terminal = ship.extraction?.status === "cargo-acquired" && ownCargo &&
      (!emptySlot || ship.extraction.bodyId === body?.id && localSecured(intel, body?.id)) ||
      ship.extraction?.status === "secured" && (order.mode !== "capture" ||
        ship.captureModule && ship.extraction.bodyId === body?.id) ||
      ship.extraction?.status === "site-secured" && order.mode === "capture" && ship.extraction.bodyId === body?.id &&
      localSecured(intel, body?.id) ||
      ship.extraction?.status === "no-relic-found" && order.mode === "capture" && ship.extraction.bodyId === body?.id &&
      localEmpty(intel, body?.id);
    if (!terminal) {
      if (body && order.mode === "capture" && ship.extraction?.bodyId !== body.id) ship.extraction = { bodyId: body.id, active: false,
        excavation: w.siteReadings?.[ship.side]?.[body.id]?.excavation ?? 0, requiredExcavation: excavationDwell,
        coupling: 0, requiredCoupling: captureDwell, complete: false };
      siteOperation(w, ship, body, !!body && working && operationGeometry(w, ship, body, at,
        bodyPose(w.bodies, body.id, at, pose)), blockedSites.has(body?.id), at, excavationDwell, captureDwell, context.forecast);
    }
    if (ship.extraction && !terminal) {
      let row = operationRows.get(ship);
      if (!row) operationRows.set(ship, row = {});
      row.flight = flight; row.body = body; row.committed = committed;
      operations.set(ship, row);
    }
  }
  evidenceOptions.intel = null;
  for (const ship of actors) {
    const order = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    if (order.mode === "capture" && !order.bodyId && (order.cargoId || intelFor(ship).fix?.kind === "mobile"))
      looseActors.push(ship);
  }
  objectiveOrder.length = 0;
  for (const relic of context.objectives || relics(w)) objectiveOrder.push(relic);
  objectiveOrder.sort(captureObjectiveOrder);
  let looseConsulted = false;
  for (const relic of objectiveOrder) {
  if (relic.kind === "extracted" || relic.kind === "lost") continue;
  if (relic.kind === "carried") {
    const carrier = context.ownerFor ? context.ownerFor(relic.moduleId) : cargoOwner(w, relic);
    if (!carrier) throw new Error(`Carried relic has no physical module owner: ${relic.moduleId}.`);
    if (context.ships && !context.ships.some(s => s.id === carrier.id)) continue;
    const slot = carrier.inventory.find(m => m.id === relic.moduleId);
    relic.carrierId = carrier.id;
    if (!carrier.alive || !slot || slot.hp <= 0) {
      Object.assign(relic, { kind: "drifting", pose: { x: carrier.x, y: carrier.y, vx: carrier.vx, vy: carrier.vy }, carrierId: null, moduleId: null });
      scratch.dropped.add(relic);
      if (carrier.impactBodyId) EndConditions.recoverImpact(w, relic, carrier.impactBodyId, at);
      carrier.carryingRelic = !!carriedRelic(w, carrier);
      captureEvent(w, at, "relic-dropped", { side: carrier.side, shipId: carrier.id });
    } else if (Space.layer(carrier) === 0 && Math.hypot(carrier.x, carrier.y) >= outerRadius - 1e-7) {
      Object.assign(relic, { kind: "extracted", pose: { x: carrier.x, y: carrier.y, vx: carrier.vx, vy: carrier.vy },
        extractedAt: at, extractedBy: carrier.side, carrierId: null, moduleId: null });
      carrier.carryingRelic = !!carriedRelic(w, carrier);
      const extractor = actors.find(a => a.physicalGroup === carrier && a.captureModule?.id === slot.id);
      if (extractor) {
        if (extractor.extraction?.status === "cargo-acquired") extractionResult(w, extractor, "secured", undefined, at);
      } else {
        const extraction = slot.captureState?.extraction;
        if (extraction?.status === "cargo-acquired") {
          extractionResult(w, { ...carrier, extraction }, "secured", undefined, at);
          if (!carrier.extraction || carrier.extraction.bodyId === extraction.bodyId) carrier.extraction = { ...extraction };
        } else if (carrier.extraction?.status === "cargo-acquired") extractionResult(w, carrier, "secured", undefined, at);
      }
      const objectives = w.objectives ||= { total: 1, target: 1, score: { a: 0, b: 0 } };
      objectives.score[carrier.side]++;
      captureEvent(w, at, "relic-extracted", { side: carrier.side, shipId: carrier.id, score: objectives.score[carrier.side],
        moduleId: slot.id, ...(context.forecast && relic.assumes ? { assumes: relic.assumes } : {}) });
      if (!context.forecast && objectives.score[carrier.side] >= objectives.target && (!w.skirmish ||
          !Skirmish?.secureSkirmish(w.skirmish.id) && carrier.side === w.skirmish.defenderSide)) {
        if (!w.skirmish || EndConditions.capabilities(w)[carrier.side].drive) {
          w.winner = carrier.side; w.phase = "complete";
        }
        // Finish this hull's simultaneous crossing, including every loaded slot.
        // Preserve the existing deterministic between-fleet winning precedence.
        for (const cargo of carriedRelics(w, carrier)) {
          const module = carrier.inventory.find(m => m.id === cargo.moduleId);
          if (module.hp <= 0) {
            Object.assign(cargo, { kind: "drifting", pose: { x: carrier.x, y: carrier.y, vx: carrier.vx, vy: carrier.vy },
              carrierId: null, moduleId: null });
            captureEvent(w, at, "relic-dropped", { side: carrier.side, shipId: carrier.id });
          } else {
            Object.assign(cargo, { kind: "extracted", pose: { x: carrier.x, y: carrier.y, vx: carrier.vx, vy: carrier.vy },
              extractedAt: at, extractedBy: carrier.side, carrierId: null, moduleId: null });
            objectives.score[carrier.side]++;
            captureEvent(w, at, "relic-extracted", { side: carrier.side, shipId: carrier.id, score: objectives.score[carrier.side],
              moduleId: module.id });
          }
        }
        carrier.carryingRelic = false;
        break;
      }
    }
    continue;
  }
  const body = relic.kind === "body" ? bodyById(w.bodies, relic.bodyId) : null;
  // Carried cargo (including drops) is handled first. Settle each loose task's dwell
  // from its whole eligible set before any loose transfer changes that set.
  if (!body && !looseConsulted) {
    consultLooseDwell(w, scratch, context, at, looseCaptureRange, looseCaptureSpeed);
    looseConsulted = true;
  }
  const target = body && bodyPose(w.bodies, body.id, at, pose);
  candidates.length = 0;
  for (const ship of body ? actors : looseActors) {
    if (acquired.has(ship)) continue;
    if (!body) {
      if (looseEligible.get(ship) === relic && at >= ship.captureSince + looseCaptureDwell) candidates.push(ship);
      continue;
    }
    const intel = intelFor(ship), fix = intel.fix;
    const order = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    if (order.cargoId) continue;
    if ((order.mode === "capture") && capturePickupReceipt(ship, order)) continue;
    const slot = captureTaskSlot(w, ship, order);
    const flight = activeFlight(ship, ship.flight, w.bodies, at, intel.contacts, fix, true);
    const eligible = slot && flight.mode === "capture" && (!flight.bodyId || flight.bodyId === body.id) &&
      operationGeometry(w, ship, body, at, target) &&
      (ship.captureTarget?.bodyId === body.id && ship.captureTarget.status === "committed" ||
        fix?.kind === "body" && fix.bodyId === body.id);
    if (eligible && ship.extraction?.bodyId === body.id && ship.extraction.complete) candidates.push(ship);
  }
  if (candidates.length) {
    candidates.sort(captureCandidateOrder);
    const deliveredTie = body && context.contests?.get(body.id)?.contest.opposingPickupTied;
    if (deliveredTie || tiedPickup(candidates, candidates[0])) {
      for (const candidate of candidates) contested.add(candidate);
      continue;
    }
    for (const ship of candidates) {
      const order = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
      const slot = captureTaskSlot(w, ship, order);
      if (!slot) continue;
      settleCapturePickup(w, scratch, ship, slot, relic, body?.id, order.cargoId, at);
      if (context.secured) {
        ship.extraction.active = false;
        extractionResult(w, ship, "cargo-acquired", undefined, at);
        return;
      }
      break;
    }
  }
  }
  if (!looseConsulted) for (const ship of looseActors) {
    ship.captureSince = null; ship.captureProgress = 0; ship.looseCaptureTarget = null;
  }
  for (const [ship, { flight, body, committed }] of operations) {
    const operation = ship.extraction;
    let status, reason;
    if (committed?.status === "invalidated") { status = "invalidated"; reason = committed.reason; }
    else if (committed?.status === "awaiting-evidence") status = "awaiting-evidence";
    else if (!operation.active) status = "paused";
    else if (operation.blockedByOpposing) { status = "contested"; reason = "opposing-excavation-interference"; }
    else if (!operation.complete) status = operation.excavation < excavationDwell ? "working" : "coupling";
    else if (acquired.has(ship)) { operation.active = false; status = "cargo-acquired"; }
    else if (contested.has(ship)) status = "contested";
    else if (body && localSecured(intelFor(ship), body.id)) { operation.active = false; status = "site-secured"; }
    else if (body && flight.mode === "capture") {
      operation.active = false; status = "no-relic-found";
      publishCaptureSite(scratch, ship, at, "localSites", { bodyId: body.id, confirmedAt: at,
        result: status, basis: "local-completed-extraction" });
    }
    if (status) extractionResult(w, ship, status, reason, at);
  }
}
function consultLooseDwell(w, scratch, context, at, range, speedLimit) {
  const { intelFor, looseActors, looseEligible, objectiveOrder } = scratch;
  for (const ship of looseActors) {
    const order = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    const intel = intelFor(ship), fix = intel.fix;
    const slot = ship.alive && Space.layer(ship) === 0 && captureTaskSlot(w, ship, order);
    const mobile = slot && (order.cargoId ? receiverCargoFix(ship.physicalGroup ?? ship, order.cargoId, at) :
      fix?.kind === "mobile" && fix);
    let eligible;
    if (mobile && !scratch.acquired.has(ship) && !(capturePickupReceipt(ship, order)) &&
        activeFlight(ship, ship.flight, w.bodies, at, intel.contacts, fix, true).mode === "capture") {
      const receiver = ship.physicalGroup ?? ship;
      const origin = context.forecast ? Fleet.cargoOrigin(mobile, receiver.id, order.cargoId) : undefined;
      for (const relic of objectiveOrder) {
        if (relic.kind !== "drifting" || scratch.dropped.has(relic)) continue;
        if (context.forecast && relic.captureOrigin?.cargoOrigin !== origin) continue;
        const pose = relic.forecastEstimates && context.forecast ? forecastCargoEstimate(relic, mobile)?.pose : relic.pose;
        if (!pose) continue;
        if (Math.hypot(ship.x - pose.x, ship.y - pose.y) > range ||
            Math.hypot(ship.vx - pose.vx, ship.vy - pose.vy) > speedLimit) continue;
        if (context.forecast ? withinMobileCaptureGate(pose, mobile, at, range) :
          !w.relics || uniqueMobileCapture(w.relics, pose, mobile, at, range, relic)) {
          eligible = relic;
          break;
        }
      }
    }
    if (eligible) looseEligible.set(ship, eligible);
    updateLooseCaptureDwell(ship, order, !!eligible, at);
  }
}
function settleCapturePickup(w, scratch, ship, slot, relic, bodyId, cargoId, at) {
  if (scratch.context.forecast && !w.relics) w.relic = relic;
  Object.assign(relic, { kind: "carried", bodyId: null, carrierId: ship.id, moduleId: slot.id });
  if (relic.forecastEstimates) delete relic.forecastEstimates;
  scratch.acquired.add(ship);
  recordCapturePickup(ship, slot.id, bodyId || null, cargoId || null, at, relic.assumes);
  ship.carryingRelic = true; ship.captureSince = null;
  if (bodyId && w.relics)
    publishCaptureSite(scratch, ship, at, "securedSites", { bodyId, acquiredAt: at, shipId: ship.id, moduleId: slot.id });
  if (!scratch.context.forecast) {
    const receiver = ship.physicalGroup ?? ship;
    const fix = !bodyId && (cargoId ? receiverCargoFix(receiver, cargoId, at) : scratch.intelFor(ship).fix);
    const target = bodyId ? { bodyId } : { cargoOrigin: Fleet.cargoOrigin(fix, receiver.id, cargoId) };
    relic.captureOrigin = { ...target, epoch: at };
  }
  captureEvent(w, at, "relic-captured", { side: ship.side, shipId: ship.id, moduleId: slot.id });
  if (Skirmish?.secure(w, ship, slot, bodyId, at) && scratch.context.forecast &&
      EndConditions.capabilities(w)[ship.side].drive) {
    scratch.context.secured = { status: "secured-on-site", bodyId, at, etaSeconds: at - scratch.context.start,
      winner: ship.side, shipId: (ship.physicalGroup ?? ship).id, moduleId: slot.id, conditional: true,
      ...(relic.assumes ? { assumes: relic.assumes } : {}) };
  }
}
function captureEvent(w, at, type, details) {
  if (at !== w.time) { details.at = at; details.time = at; }
  record(w, type, details);
}
function publishCaptureSite(scratch, ship, at, field, entry) {
  // Read adapters may return disposable projections; publication needs explicit durable owners.
  let owners = scratch.context.captureEvidenceFor?.(ship, at);
  if (!owners) {
    const survey = Fleet.ensureSurvey(ship.physicalGroup ?? ship);
    owners = [survey, scratch.world.intel[ship.side]];
  }
  const record = Fleet.storeRecord(entry);
  for (const intel of new Set(owners)) {
    intel[field] ||= {};
    if (Object.isFrozen(intel[field])) intel[field] = { ...intel[field] };
    intel[field][entry.bodyId] = record;
    if (field !== "localSites") continue;
    for (const key of [null, "anchored"]) {
      if (key && !intel[key]) continue;
      const channel = key ? Object.isFrozen(intel[key]) ? { ...intel[key] } : intel[key] : intel;
      if (channel.candidates) channel.candidates = Fleet.storeRecord(channel.candidates.map(candidate =>
        candidate.bodyId === entry.bodyId ? { ...candidate, status: "no-relic-found", localResult: record } : candidate));
      if (channel.fix?.kind === "body" && channel.fix.bodyId === entry.bodyId) channel.fix = null;
      if (channel.fixes) channel.fixes = Fleet.storeRecord(channel.fixes.filter(fix => fix.bodyId !== entry.bodyId));
      if (key) intel[key] = channel;
    }
  }
}
function captureObjectiveOrder(a, b) {
  return +(b.kind === "carried") - +(a.kind === "carried") || (a.carrierId || "").localeCompare(b.carrierId || "");
}
function captureCandidateOrder(a, b) {
  return b.captureProgress - a.captureProgress || a.id.localeCompare(b.id);
}
function tiedPickup(candidates, winner) {
  for (const ship of candidates)
    if (ship.side !== winner.side && Math.abs(ship.captureProgress - winner.captureProgress) < 1e-8) return true;
  return false;
}
function withinMobileCaptureGate(pose, mobile, at, range) {
  const age = at - mobile.epoch, dx = mobile.vx * age, dy = mobile.vy * age;
  const gate = Math.max(range, 4 * ((mobile.positionSigma ?? 0) + Math.abs(age) * (mobile.velocitySigma ?? 0)));
  return Math.hypot(pose.x - mobile.x - dx, pose.y - mobile.y - dy) <= gate;
}
function uniqueMobileCapture(objectives, target, mobile, at, range, sought) {
  if (!withinMobileCaptureGate(target, mobile, at, range)) return false;
  let matches = 0, found = false;
  for (const relic of objectives) {
    if (relic.kind !== "drifting" || !withinMobileCaptureGate(relic.pose, mobile, at, range)) continue;
    if (++matches > 1) return false;
    found = relic === sought;
  }
  return matches === 1 && found;
}
function rememberTranslationDamage(w, ship, transition) {
  if (!transition.lostDrives.length) return;
  // Close old-layer light at the left limit, then record the damaged right limit.
  for (const m of ship.inventory) {
    const history = (w.moduleHistory ||= {})[m.id] ||= [], previous = history.at(-1);
    if (previous && previous.time < transition.time)
      history.push({ ...previous, ...transition.before, time: transition.time });
  }
  const { captain, captainReview, ...physical } = Fleet.withoutIntel(ship);
  const after = { ...physical, ...Space.mapPosition(transition.before, transition.toLayer),
    layerSegment: transition.before.segment + 1 };
  remember({ ...w, time: transition.time }, after);
}
// Drive heat follows each physical module; the hazard exposure is exact for the
// step's constant force, so step size cannot change burnout odds. stepSize ends
// a step at the predicted crossing, so burnout applies at that epoch.
function heatDrives(w, ship, force, dt) {
  const drives = ship.inventory.filter(m => m.type === "drive" && m.hp > 0);
  if (!drives.length) return;
  const fraction = Physical.overdriveFraction(Physical.driveThrottle(Math.hypot(force.x, force.y), drives.length));
  if (!(fraction > 0) && !drives.some(m => m.heat)) return;
  const lost = [];
  for (const m of drives) {
    Physical.advanceHeat(m, fraction, dt);
    if (fraction > 0 && Number.isInteger(m.serial) && m.overdriveExposure >= Physical.burnoutThreshold(hazardSeed(w), m.serial) - 1e-12) lost.push(m);
  }
  if (!lost.length) return;
  const at = w.time + dt;
  for (const m of lost) { m.hp = 0; m.alive = false; m.burnedOutAt = at; }
  Topology.geometry(ship);
  if (!ship.inventory.some(m => m.hp > 0)) ship.alive = false;
  for (const m of lost) record(w, "drive-burnout", { time: at, side: ship.side, shipId: ship.id, moduleId: m.id, heat: m.heat });
}
// Earliest emergency-power burnout among a ship's drives at constant fraction.
function burnoutHorizon(w, ship, force) {
  const drives = ship.inventory.filter(m => m.type === "drive" && m.hp > 0 && Number.isInteger(m.serial));
  const fraction = drives.length ? Physical.overdriveFraction(Physical.driveThrottle(Math.hypot(force.x, force.y), drives.length)) : 0;
  if (!(fraction > 0)) return Infinity;
  const seed = hazardSeed(w);
  return Math.min(...drives.map(m => Physical.timeToBurnout(m, fraction, Physical.burnoutThreshold(seed, m.serial))));
}
function firstSurfaceHit(bodies, from, to, at, dt, radius, poseAt = bodyPose) {
  const start = poseAt.posesAt?.(at), end = poseAt.posesAt?.(at + dt);
  let hit = null;
  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i], p = start ? start[i] : poseAt(bodies, body.id, at);
    const q = end ? end[i] : poseAt(bodies, body.id, at + dt);
    const fraction = Combat.sweptCircle(from, to, p, q, body.radius + radius);
    if (fraction !== null && (!hit || fraction < hit.fraction)) hit = { body, fraction };
  }
  return hit;
}
function validateSurfaceSetting(w, ship, value, path) {
  if ((typeof value !== "boolean"))
    throw commandError([{ code: "SYSTEMS_SCHEMA",
      shipId: ship.id, path, field: "surfaceAvoidance", message: "Collision avoidance requires a boolean.",
      recovery: "Use true or false, or omit the setting to retain the current posture." }]);
}
function planMotions(w, dt, excluded = new Set()) {
  const interceptContext = interceptAPI(w);
  dockTargets(w);
  const motions = [];
  for (const ship of w.ships) {
    if (!ship.inventory.length) continue;
    if (excluded.has(ship.id)) continue;
    const order = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index ?? 0] : ship.flight;
    const contacts = order?.mode === "breach-intercept" ? guidanceContacts(w, ship) : w.intel[ship.side].contacts;
    transitionShip(ship, ship, w.time, w.bodies, contacts, captureIntel(w, ship).fix, true);
    Fleet.refreshFriendlies(w, { receiver: ship });
    const before = { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy };
    const result = gatewayForce(ship, w.bodies, w.time, contacts, captureIntel(w, ship).fix, interceptContext);
    const force = order?.mode === "breach-intercept" ? { ...result } : result;
    if (ship.flightLayers) MissionLedger.syncFlightProgress(ship);
    const next = integrate(w.bodies, ship, w.time, dt, force, mass(ship));
    const hit = Space.layer(ship) === 0 ? firstSurfaceHit(w.bodies, before, next, w.time, dt,
      ship.radius ?? Plans.MODULE_PHYSICS.hull.radius) : null;
    motions.push({ ship, before, force, next, hit });
  }
  return motions;
}
function physicalStep(w, span) {
  const motions = planMotions(w, span);
  const fraction = Math.min(1, ...motions.filter(motion => motion.ship.alive && motion.hit)
    .map(motion => motion.hit.fraction));
  const dt = span * fraction;
  physicalSteps.set(w, { motions, span, fraction });
  return dt;
}
function moveShips(w, dt, excluded = new Set()) {
  const planned = physicalSteps.get(w);
  physicalSteps.delete(w);
  const motions = planned?.motions || planMotions(w, dt, excluded);
  const fraction = planned?.fraction ?? 1, span = planned?.span ?? dt;
  for (const { ship, before, force, next, hit } of motions) {
    if (fraction < 1) for (const key of ["x", "y", "vx", "vy"])
      ship[key] = before[key] + (next[key] - before[key]) * fraction;
    else Object.assign(ship, next);
    if (hit && ship.alive && w.time + span * hit.fraction <= w.time + dt) {
      ship.alive = false; ship.impactBodyId = hit.body.id;
      for (const module of ship.inventory) { module.hp = 0; module.alive = false; }
      for (const k of ["x", "y", "vx", "vy"]) ship[k] = before[k] + (next[k] - before[k]) * hit.fraction;
      Topology.geometry(ship);
      record(w, "surface-impact", { time: w.time + span * hit.fraction, side: ship.side, shipId: ship.id, bodyId: hit.body.id });
    }
    const translated = transitionShip(ship, before, w.time + dt, w.bodies,
      w.intel[ship.side].contacts, captureIntel(w, ship).fix, false,
      ship.flightProgress?.breachSpool ? (w.emissionEvents ||= []) : undefined, w.time);
    if (translated) {
      const history = w.history[ship.id] ||= [];
      history.push({ ...(history.at(-1) || {}), ...translated.before, time: translated.time });
      rememberTranslationDamage(w, ship, translated);
      record(w, "translation", { side: ship.side, shipId: ship.id, ...translated, at: translated.time });
    }
    heatDrives(w, ship, force, dt);
    Topology.saveResources(ship);
    for (const m of ship.inventory.filter(m => m.hp > 0)) {
      if (m.type === "shield") {
        const recharge = Math.max(0, w.time + dt - Math.max(w.time, (m.lastHit ?? -1e9) + SENSOR.shieldCooldown));
        m.shieldCharge = Math.min(SENSOR.shieldCapacity, (m.shieldCharge || 0) + SENSOR.shieldRecharge * recharge);
      }
    }
    ship.shieldBank = Physical.bank(ship.inventory, "shield", "shieldCharge");
  }
  moveLooseCargo(w, dt);
}
function moveLooseCargo(w, dt, objectives = relics(w)) {
  const time = w.time;
  for (const relic of objectives) if (relic.kind === "drifting") {
    if (relic.forecastEstimates) {
      for (const { track } of relic.forecastEstimates) if (track.kind === "drifting") {
        const next = integrate(w.bodies, track.pose, time, dt);
        const hit = looseCargoImpact(w.bodies, track.pose, next, time, dt);
        if (hit) EndConditions.recoverImpact(w, track, hit.body.id, time + dt * hit.fraction, false);
        else track.pose = next;
      }
      const bodyId = settleForecastCargoGeometry(relic);
      if (bodyId) delete w.sites[bodyId];
      continue;
    }
    const from = relic.pose, next = integrate(w.bodies, from, time, dt);
    const hit = looseCargoImpact(w.bodies, from, next, time, dt);
    if (hit) settleLooseCargoImpact(w, relic, from, next, time, dt, hit);
    else relic.pose = next;
  }
}
function looseCargoImpact(bodies, from, next, time, dt) {
  let first = Infinity, hit;
  for (const body of bodies) {
    const fraction = Combat.sweptCircle(from, next, bodyPose(bodies, body.id, time), bodyPose(bodies, body.id, time + dt), body.radius);
    if (fraction !== null && fraction < first) { first = fraction; hit = body; }
  }
  return hit && { body: hit, fraction: first };
}
function settleLooseCargoImpact(w, relic, from, next, time, dt, { body, fraction }) {
  const at = time + dt * fraction;
  const history = w.relics ? relic.history ||= [] : w.relicHistory;
  const segment = history?.at(-1)?.segment ?? 0;
  {
    const left = { time: at, layer: 0, segment, alive: true, anchored: false, bodyId: relic.bodyId,
      phase: "drifting", limit: "left", historyPolicy: ORDINARY_RELIC_HISTORY_POLICY };
    for (const key of ["x", "y", "vx", "vy"]) left[key] = from[key] + (next[key] - from[key]) * fraction;
    if (history.at(-1)?.time === at && (history.at(-1)?.segment ?? 0) === segment) history[history.length - 1] = left;
    else history.push(left);
  }
  EndConditions.recoverImpact(w, relic, body.id, at);
  history.push({ ...relic.pose, time: at, layer: 0, segment: segment + 1,
    alive: true, anchored: true, bodyId: body.id, phase: "body", limit: "right",
    historyPolicy: ORDINARY_RELIC_HISTORY_POLICY });
}
function reachable(a, b, horizon = RULES.engagementHorizon, range = RULES.engagementRange,
  accel = acceleration(a) + acceleration(b)) {
  if (!Space.sameLayer(a, b)) return false;
  const rx = b.x - a.x, ry = b.y - a.y, vx = b.vx - a.vx, vy = b.vy - a.vy;
  for (let t = 0; t <= horizon; t += 2) if (Math.hypot(rx + vx * t, ry + vy * t) <= range + 0.5 * accel * t ** 2) return true;
  const closest = Math.max(0, Math.min(horizon, -(rx * vx + ry * vy) / Math.max(1e-9, vx * vx + vy * vy)));
  return Math.hypot(rx + vx * closest, ry + vy * closest) <= range + 0.5 * accel * closest ** 2;
}
function threatPairs(w, requireEvidence = true) {
  // Notification seeds name only own receivers, never an association to a
  // hidden opposing hull. Truth pairs remain available to physical diagnostics.
  if (requireEvidence) return [...new Set(threatEvidence(w).map(ref => ref.shipId))].map(id => [id]);
  const pairs = [];
  for (const a of w.ships.filter(s => s.alive && s.side === "a")) for (const b of w.ships.filter(s => s.alive && s.side === "b")) {
    const weapons = moduleCount(a, "laser") + moduleCount(b, "laser");
    const range = weapons ? RULES.engagementRange : Math.max(SENSOR.blastRadius, SENSOR.proximityRange);
    if (!reachable(a, b, RULES.engagementHorizon, range)) continue;
    pairs.push([a.id, b.id]);
  }
  return pairs;
}
function threatEvidence(w) {
  const opposingAcceleration = Physical.driveRatedForce(1) / Plans.MODULE_PHYSICS.drive.mass;
  return SIDES.flatMap(side => contactsFor(w, side, false, false).flatMap(c => {
    const ship = w.ships.find(s => s.id === c.ownerId && s.side === side && s.alive);
    const epoch = Fleet.observationEpoch(c), age = w.time - epoch, deliveryAge = w.time - c.deliveredAt;
    if (!ship || c.kind !== "track" || !Space.sameLayer(ship, c) ||
        ![c.x, c.y, c.vx, c.vy, epoch, c.deliveredAt].every(Number.isFinite) ||
        age < 0 || age > INTERRUPTS.evidenceAge || deliveryAge < 0 || deliveryAge >= INTERRUPTS.deliveryAge) return [];
    const uncertainty = INTERRUPTS.sigma * (Math.max(0, c.positionSigma || 0) + age * Math.max(0, c.velocitySigma || 0));
    const estimate = { ...c, x: c.x + c.vx * age, y: c.y + c.vy * age };
    if (!reachable(ship, estimate, RULES.engagementHorizon, RULES.engagementRange + uncertainty,
      acceleration(ship) + opposingAcceleration)) return [];
    return [{ side, shipId: ship.id, contactId: c.id, deliveredAt: c.deliveredAt, ranged: true,
      rangeKm: Math.hypot(estimate.x - ship.x, estimate.y - ship.y),
      ...(c.evidenceId ? { evidenceId: c.evidenceId } : {}) }];
  }));
}
function surfaceStepLimit(bodies, pose, at, dt, poseAt = bodyPose) {
  const poses = poseAt.posesAt?.(at);
  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i], p = poses ? poses[i] : poseAt(bodies, body.id, at);
    const distance = Math.hypot(pose.x - p.x, pose.y - p.y);
    const speed = Math.hypot(pose.vx - p.vx, pose.vy - p.vy);
    dt = Math.min(dt, Math.max(0.25, (distance - body.radius) / Math.max(1, speed) / 8));
  }
  return dt;
}
function strikeAccelerationBound(w, ship) {
  return acceleration(ship, true) + couplingGravityBound(w);
}
function stepSize(w, remaining, contactProvider = ship => guidanceContacts(w, ship), projection) {
  if (!projection || projection.needsFriendlies) Fleet.refreshFriendlies(w);
  const RULES = rulesFor(w);
  let interceptContext = projection?.interceptContext, preciseApproach = projection?.prescribedGravity;
  if (!projection || projection.needsDocking) dockTargets(w);
  let dt = Math.min(30, remaining, w.strikes && StrikePlans ? StrikePlans.deadline(w, strikeAccelerationBound) - w.time : Infinity);
  if (!projection && w.squadrons) dt = Math.min(dt, Squadrons.nextReviewDeadline(w) - w.time);
  for (const ship of w.ships) {
    const applyAt = Math.min(ship.captain?.pending?.applyAt ?? Infinity, MissionLedger.responseDeadline(ship, w.time, w));
    if (applyAt > w.time + 1e-8) dt = Math.min(dt, applyAt - w.time);
    const wakeAt = ship.captain?.coalescedWake && ship.captain.coalescedWake.availableAt;
    if (wakeAt > w.time + 1e-8) dt = Math.min(dt, wakeAt - w.time);
  }
  for (const ship of w.ships) {
    if (!ship.alive) continue;
    const flight = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    if (flight?.mode !== "intercept" || !["least-time", "combat-flyby"].includes(flight.profile)) continue;
    const contacts = contactProvider(ship);
    const target = flightTarget(flight, w.bodies, w.time, contacts, null, ship);
    if (!target) continue;
    const distance = Math.hypot(ship.x - target.x, ship.y - target.y), speed = Math.hypot(ship.vx - target.vx, ship.vy - target.vy);
    const range = flight.range ?? RULES.engagementRange;
    dt = Math.min(dt, Math.max(.05, (distance - range) / Math.max(1, speed) / 4));
    if (distance < range + speed * 35) {
      const origin = flight.startedAt ?? ship.interceptPlan?.startedAt ?? w.time;
      const tick = origin + (Math.floor((w.time - origin) * 20 + 1e-7) + 1) / 20;
      dt = Math.min(dt, tick - w.time);
    }
    const endThrust = ship.interceptPlan?.thrustUntil;
    if (endThrust > w.time + 1e-8) dt = Math.min(dt, endThrust - w.time);
  }
  for (const ship of w.ships) if (ship.alive) {
    const flight = activeFlight(ship, ship.flight, w.bodies, w.time, w.intel[ship.side].contacts, captureIntel(w, ship).fix, false, w);
    if (flight.mode === "strike")
      dt = Math.min(dt, Intercept.strikeStep(ship, flight, w.time, contactProvider(ship), RULES.engagementRange,
        interceptContext ?? systemApi, projection?.nextDelivery?.(ship)));
    if (projection && Space.layer(ship) === 0 && !preciseApproach)
      preciseApproach = (flight.mode === "orbit" || flight.mode === "rendezvous") &&
        (ship.flight.mode !== "sequence" || ship.flightProgress?.status === "running") || flight.mode === "capture" ||
        ship.inventory.some(m => m.hp > 0 && m.captureState?.flight?.mode === "capture");
    const boundary = (flight.startedAt ?? w.time) + (flight.duration ?? flight.timeout ?? Infinity);
    if (boundary > w.time + 1e-8) dt = Math.min(dt, boundary - w.time);
    if (flight.mode === "formation") {
      dt = Math.min(dt, .5);
      const arrival = flight._formation?.arrivalAt;
      if (arrival > w.time + 1e-8) dt = Math.min(dt, arrival - w.time);
    }
    if (flight.mode === "coast" && flight.until) dt = Math.min(dt, .05);
    if (["waypoint", "station"].includes(flight.mode)) {
      const a = acceleration(ship, flight.emergencyPower === true);
      if (a > 0) {
        const target = flight.mode === "station" ? stationTarget(ship, flight, w.bodies, w.time,
          flight.contactId ? contactProvider(ship) : emptyPlanningContacts) :
          flightTarget(flight, w.bodies, w.time, [], null);
        if (!target) { dt = Math.min(dt, .5); continue; }
        const distance = Math.hypot(ship.x - target.x, ship.y - target.y);
        const speed = Math.hypot(ship.vx - target.vx, ship.vy - target.vy);
        // Resolve the feedback response instead of holding a ten-second law for thirty seconds.
        dt = Math.min(dt, Math.max(10, 2 * Math.sqrt(Math.max(1, distance) / a), 2 * speed / a) / 4);
      }
    }
    if (flight.mode === "evasive") {
      const jink = evasionJink(ship, flight, w.time);
      for (const edge of [jink.end, jink.next]) if (edge > w.time + 1e-8) dt = Math.min(dt, edge - w.time);
    }
    if (flight.emergencyPower === true && !w.noBurnoutForecast) {
      interceptContext ??= interceptAPI(w);
      const contacts = flight.mode === "breach-intercept" || ship.flightProgress?.breachTerminal ?
        contactProvider(ship) : w.intel[ship.side].contacts;
      const force = gatewayForce(ship, w.bodies, w.time, contacts, captureIntel(w, ship).fix, interceptContext);
      const horizon = burnoutHorizon(w, ship, force);
      if (horizon < dt) dt = Math.max(1e-6, horizon);
    }
  }
  for (const ship of w.ships) if (ship.alive && Space.layer(ship) === 0)
    dt = surfaceStepLimit(w.bodies, ship, w.time, dt, projection?.poseAt);
  // Flight projections only contain the requesting side's hulls.
  if (!projection) for (const a of w.ships.filter(s => s.alive && s.side === "a")) for (const b of w.ships.filter(s => s.alive && s.side === "b")) {
    if (!Space.sameLayer(a, b)) continue;
    const distance = Math.hypot(a.x - b.x, a.y - b.y), speed = Math.hypot(a.vx - b.vx, a.vy - b.vy);
    dt = Math.min(dt, Math.max(0.25, (distance - 15000) / Math.max(1, speed) / 4));
  }
  for (const ship of w.ships) if (ship.alive) {
    const flight = activeFlight(ship, ship.flight, w.bodies, w.time, w.intel[ship.side].contacts, captureIntel(w, ship).fix, false);
    const spool = ship.flightProgress?.breachSpool;
    if (spool) dt = Math.min(dt, spool.startedAt + Physical.BREACH_SPOOL_SECONDS - w.time);
    else if (flight.mode === "crash-translate" && !ship.translationFailure && Space.layer(ship) !== flight.toLayer)
      dt = Math.min(dt, Physical.BREACH_SPOOL_SECONDS);
    else if (flight.mode === "breach-intercept") dt = Math.min(dt, .5);
    if (flight.mode !== "translate" || Space.layer(ship) === flight.toLayer) continue;
    const node = Space.nodes(w).find(g => g.id === flight.nodeId);
    if (!node) continue;
    interceptContext ??= interceptAPI(w);
    const force = w.mode === "tactical" ? navigation(ship, ship.flight, w.bodies, w.time,
      w.intel[ship.side].contacts, captureIntel(w, ship).fix, interceptContext) :
      gatewayForce(ship, w.bodies, w.time, w.intel[ship.side].contacts, captureIntel(w, ship).fix, interceptContext);
    if (w.mode !== "tactical") dt = Math.min(dt, ship.gatewayGuidance.until - w.time);
    const target = Space.endpoint(node, Space.layer(ship));
    const next = integrate(w.bodies, ship, w.time, dt, force, mass(ship), undefined, projection?.poseAt);
    const entry = Combat.sweptCircle(ship, next, target, target, Space.APERTURE);
    if (entry !== null) {
      const crossingAt = Math.max((Math.floor(w.time * 20 + 1e-8) + 1) / 20,
        Math.ceil((w.time + entry * dt) * 20 - 1e-8) / 20);
      dt = Math.min(dt, crossingAt - w.time);
    }
  }
  dt = scoringStep(w, captureStepLimit(w, Math.min(dt, remaining), RULES), RULES, interceptContext, projection);
  if ((projection && !projection.captureClock) && w.mode !== "tactical") {
    // Fine actuation for body acquisition and prescribed gravity. Else use
    // the physical step bound, landing on minute marks shared by long plots.
    const span = preciseApproach ? 2 : 60;
    return Math.min(dt, (Math.floor(w.time / span) + 1) * span - w.time);
  }
  // Capture attendance starts at a sampled epoch. Retain its established
  // initial and recurring step boundaries, without running any scout scans.
  if ((!projection || projection.captureClock) && strategicScoutScans(w) &&
    w.ships.some(s => s.alive && moduleCount(s, "sensor"))) {
    const next = w.nextScoutSense ?? w.nextSense;
    dt = Math.min(dt, (next > w.time ? next : nextStrategicScoutScan(w.time)) - w.time);
    if (w.nextSense > w.time) dt = Math.min(dt, w.nextSense - w.time);
  }
  if (projection) return dt;
  dt = Bubbles.settlementStep(w.contactBubbles, w.ships, w.time, dt, RULES.maxSpeed);
  for (const r of w.pendingReports) if (r.availableAt > w.time) dt = Math.min(dt, r.availableAt - w.time);
  for (const r of w.fleetRadio?.pending || []) if (r.deliveredAt > w.time) dt = Math.min(dt, r.deliveredAt - w.time);
  return dt;
}
function captureStepLimit(w, dt, rules) {
  const at = w.time;
  for (const ship of w.ships) {
    if (!ship.alive || Space.layer(ship) !== 0) continue;
    for (const module of ship.inventory) {
      if (module.hp <= 0 || !module.captureState?.flight) continue;
      dt = captureDeadlineStep(w, rules, module.captureState, at, dt);
    }
  }
  return dt;
}
function captureDeadlineStep(w, rules, actor, at, dt) {
  const op = actor.extraction;
  let deadline;
  if (op?.active && !op.complete && !op.blockedByOpposing && Number.isFinite(op.lastAt)) {
    deadline = sitePickupDeadline(op, w.sites?.[op.bodyId]?.excavation ?? op.excavation, rules.excavationDwell, rules.captureDwell);
  } else if (actor.looseCaptureTarget && Number.isFinite(actor.captureSince)) {
    deadline = actor.captureSince + rules.looseCaptureDwell;
  }
  return deadline > at + 1e-8 ? Math.min(dt, deadline - at) : dt;
}
function scoringStep(w, dt, RULES = rulesFor(w), interceptContext, projection) {
  if (RULES.simulatedTimeLimit !== undefined) dt = Math.min(dt, Math.max(0, RULES.simulatedTimeLimit - w.time));
  if (!projection || projection.needsDocking) {
    dockTargets(w);
    dt = departureDeadline(w, dt);
    const gravityBound = couplingGravityBound(w);
    if (LocalFleet.pairs(w).some(([a, b]) => couplingReachable(a, b, dt,
      accelerationBound(a) + accelerationBound(b) + (Space.layer(a) === 0 ? 2 * gravityBound : 0))))
      dt = Math.min(dt, (Math.floor(w.time * 4 + 1e-8) + 1) / 4 - w.time);
  } else if (w.patterns) dt = departureDeadline(w, dt);
  for (const ship of w.ships.filter(s => s.alive && s.inventory.length && s.docking?.targetPose)) {
    const p = ship.docking.targetPose;
    ship.docking.before = { distance: Math.hypot(ship.x - p.x, ship.y - p.y), speed: Math.hypot(ship.vx - p.vx, ship.vy - p.vy) };
    if (ship.docking.kind === "rendezvous") {
      interceptContext ??= interceptAPI(w);
      navigation(ship, ship.flight, w.bodies, w.time,
        w.intel[ship.side].contacts, captureIntel(w, ship).fix, interceptContext);
      dt = Math.min(dt, ship.docking.guidance.until - w.time);
    } else if (projection) {
      // Only a reachable close approach needs quarter-second guidance and dwell checks.
      dt = Math.min(dt, dockingCadence(ship));
    } else dt = Math.min(dt, ship.docking.before.distance < 20 ? .25 :
      Math.min(30, Math.sqrt(ship.docking.before.distance / Math.max(.001, accelerationBound(ship))) / 8));
    if (ship.docking.since !== null && ship.docking.since + RULES.dockDwell > w.time)
      dt = Math.min(dt, ship.docking.since + RULES.dockDwell - w.time);
  }
  for (const ship of w.ships.filter(s => s.alive && Space.layer(s) === 0 && (s.carryingRelic || carriedRelic(w, s)))) {
    if (Math.hypot(ship.x, ship.y) >= RULES.outerRadius - 1e-7) continue;
    const force = w.mode === "tactical" ? navigation(ship, ship.flight, w.bodies, w.time,
      w.intel[ship.side].contacts, captureIntel(w, ship).fix, interceptContext) : gatewayForce(ship, w.bodies, w.time,
      w.intel[ship.side].contacts, captureIntel(w, ship).fix, interceptContext);
    const outside = seconds => {
      const p = integrate(w.bodies, ship, w.time, seconds, force, mass(ship));
      return Math.hypot(p.x, p.y) >= RULES.outerRadius;
    };
    if (!outside(dt)) continue;
    let lo = 0, hi = dt;
    for (let i = 0; i < 45; i++) { const mid = (lo + hi) / 2; if (outside(mid)) hi = mid; else lo = mid; }
    dt = w.mode === "tactical" ? Math.min(dt, Math.max(0.05,
      Math.ceil((w.time + hi) * 20 - 1e-8) / 20 - w.time)) : hi;
  }
  return dt;
}
function afterStep(w, dt, frame) {
  w.time += dt; dockingStep(w, dt);
  Fleet.refreshFriendlies(w);
  capture(w, dt);
  if (w.patterns) {
    settlePatternDepartures(w);
    updatePatternStations(w);
  }
  finishTimeLimit(w);
  for (const ship of w.ships) {
    ship.carryingRelic = !!carriedRelic(w, ship);
    const current = PatternFlight.waiting(ship) || ship.flightProgress?.breachTerminal ||
      (ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight);
    if ((current?.mode === "strike" || current?.mode === "intercept" && current.profile && current.profile !== "rendezvous") &&
      ship.alive)
      Intercept.update(ship, current, w.time, guidanceContacts(w, ship), interceptAPI(w));
    activeFlight(ship, ship.flight, w.bodies, w.time,
      w.intel[ship.side].contacts, captureIntel(w, ship).fix, false, w);
    if (ship.flightLayers) MissionLedger.syncFlightProgress(ship);
    const p = ship.flightProgress;
    for (const fallback of p?.fallbacks || []) if (!fallback.reported) {
      record(w, "flight-plan-failed", { side: ship.side, shipId: ship.id, ...fallback.failure,
        fallback: { legIndex: fallback.toLeg, startedAt: fallback.at, explicitlyAuthored: true } });
      fallback.reported = true;
    }
    if (p?.status === "failed" && !p.reported) {
      record(w, "flight-plan-failed", { side: ship.side, shipId: ship.id, ...p.failure }); p.reported = true;
    }
    if (ship.translationFailure && !ship.translationFailure.reported) {
      record(w, "translation-failed", { side: ship.side, shipId: ship.id, ...ship.translationFailure });
      ship.translationFailure.reported = true;
    }
  }
  truthObservers.get(w)?.sample(w);
  remember(w);
  const survey = w.time >= w.nextSense;
  const scoutDue = strategicScoutScans(w) && w.time >= (w.nextScoutSense ?? w.nextSense);
  const scout = w.mode !== "tactical" && (survey || scoutDue);
  if (survey || scout) sense(w, { survey, scout });
  if (survey) w.nextSense = w.time + (w.mode === "tactical" ? 1 : RULES.beaconInterval);
  if (scoutDue) w.nextScoutSense = nextStrategicScoutScan(w.time);
  deliver(w);
  Fleet.advance(w, systemApi, frame, dt, ctx.sweepCoverage);
  PublicRelics.updateCasualties(w, COSTS);
  PublicRelics.adjudicate(w, COSTS);
}
function settleStrikePlans(w, origin) {
  if (w.strikes && w.phase !== "complete") return StrikePlans.settle(w, systemApi, origin);
}
function decisionState(w) {
  const encounters = threatEvidence(w);
  const score = `${w.objectives?.score?.a ?? 0}:${w.objectives?.score?.b ?? 0}`;
  const buildSide = side => {
    const intel = w.intel[side];
    const bodyFixes = [];
    if (w.relics && intel.anchored?.fixes) {
      const seen = new Set();
      for (const f of intel.anchored.fixes) if (!seen.has(f.bodyId)) { seen.add(f.bodyId); bodyFixes.push(f.bodyId); }
    }
    const candidates = [];
    if (intel.candidates) for (const c of intel.candidates)
      if (c.confidence >= 0.25 || c.status === "inconsistent")
        candidates.push(`${c.bodyId}:${c.status === "inconsistent" ? "inconsistent" : "candidate"}`);
    const operations = [], operationEvidence = [];
    if (intel.operations) for (const o of intel.operations) {
      operations.push(o.bodyId);
      operationEvidence.push({ bodyId: o.bodyId, evidenceId: o.evidenceId });
    }
    const cargoTracks = [];
    if (intel.mobile?.tracks) for (const t of intel.mobile.tracks) cargoTracks.push(t.id);
    return {
      encounters: [],
      fix: intel.fix ? (intel.fix.kind === "body" ? intel.fix.bodyId : "mobile") : null,
      bodyFixes,
      mobile: mobileActive(intel),
      candidates,
      operations,
      operationEvidence,
      hardware: { modules: {}, hulls: {} },
      failures: [],
      ...(w.planningSchedule && { completedPlans: [] }),
      cargo: [],
      translationFailures: [],
      translations: [],
      burnouts: [],
      score,
      cargoTracks,
      extraction: [],
    };
  };
  const state = { a: buildSide("a"), b: buildSide("b") };
  for (let i = 0; i < encounters.length; i++) {
    const ref = encounters[i], bucket = state[ref.side];
    if (bucket) bucket.encounters.push(ref);
  }
  for (let i = 0; i < w.ships.length; i++) {
    const s = w.ships[i], bucket = state[s.side];
    if (!bucket) continue;
    bucket.hardware.hulls[s.id] = s.alive;
    const inv = s.inventory;
    for (let j = 0; j < inv.length; j++) {
      const m = inv[j];
      bucket.hardware.modules[m.id] = m.hp;
      if (m.burnedOutAt !== undefined) bucket.burnouts.push(m.id);
    }
    if (s.flightProgress?.failure) bucket.failures.push(flightFailureKey(s));
    if (bucket.completedPlans && s.flightProgress?.status === "complete") bucket.completedPlans.push(s.id);
    const carried = carriedRelics(w, s);
    for (let j = 0; j < carried.length; j++) bucket.cargo.push(carried[j].moduleId);
    if (s.translationFailure?.reported) bucket.translationFailures.push(`${s.id}:${s.translationFailure.time}`);
    bucket.translations.push(`${s.id}:${s.layerSegment ?? 0}`);
    if (s.extraction) {
      const st = s.extraction.status;
      if (st === "contested" || st === "no-relic-found" || st === "invalidated" || st === "paused" || st === "cargo-acquired")
        bucket.extraction.push(`${s.id}:${s.extraction.bodyId}:${st}:${s.extraction.reason}`);
    }
  }
  return state;
}
function redundantOwnCargoFix(fix, at, ships, cargo) {
  if (!fix || !cargo.length) return false;
  const age = at - fix.epoch, centroid = fix.centroidSigma ?? fix.positionSigma;
  // A resolved own position does not explain an extended formation or a different velocity.
  if (fix.extentSigma > centroid) return false;
  const sigma = centroid + Math.abs(age) * (fix.velocitySigma ?? 0);
  const x = age === 0 ? fix.x : fix.x + age * fix.vx, y = age === 0 ? fix.y : fix.y + age * fix.vy;
  return ships.some(ship => ship.alive && Space.layer(ship) === 0 &&
    ship.inventory.some(m => m.type === "capture" && m.hp > 0 && cargo.includes(m.id)) &&
    Math.hypot(ship.x - x, ship.y - y) <= 3 * sigma &&
    (!Number.isFinite(fix.velocitySigma) || Math.hypot(ship.vx - fix.vx, ship.vy - fix.vy) <= 3 * fix.velocitySigma));
}
function decisionPoints(w, before, ownLossReceipts = [], now = decisionState(w)) {
  const causes = [];
  for (const side of SIDES) {
    const intel = w.intel[side], ships = w.ships.filter(s => s.side === side), cargo = now[side].cargo;
    const publicSites = new Set(publicRelicSites(w).map(site => site.bodyId));
    physicalDecisionPoints(w, side, ships, before[side], causes);
    for (const cause of causes.filter(c => c.side === side &&
      ["own-physical-change", "own-material-damage"].includes(c.reason))) {
      const receipt = ownLossReceipts.findLast(r => r.side === side && r.shipId === cause.shipId &&
        r.at <= w.time && ["blast", "laser", "surface", "drive-burnout"].includes(r.cause));
      if (receipt) Object.assign(cause, { cause: receipt.cause, causeAt: receipt.at,
        causeBasis: "delivered-own-loss-receipt",
        message: `Own ${receipt.cause} loss; review remaining capability and exposure.` });
    }
    const add = (reason, message, refs = [{}]) => {
      for (const ref of refs) causes.push({ side, reason, at: w.time, ...ref, message });
    };
    const newEncounters = now[side].encounters.filter(ref => !(before[side].encounters || [])
      .some(old => old.shipId === ref.shipId && old.contactId === ref.contactId));
    for (const { side: owner, ...ref } of newEncounters) {
      const message = "New delivered contact entered the reachable encounter envelope; review standing plans.";
      record(w, "reachable-contact", { side, ...ref, reason: message });
      add("reachable-contact", message, [ref]);
    }
    if (now[side].score !== before[side].score)
      add("relic-scored", "A relic crossed the extraction boundary. Read objectives.score.");
    add("relic-acquired", "Own cargo acquired; inspect the carrier and plan its departure.", ships.flatMap(ship =>
      carriedRelics(w, ship).filter(r => !(before[side].cargo || []).includes(r.moduleId))
        .map(r => WakeRules.pickupReference(ship, r.moduleId, w.time))));
    add("cargo-fix", "New delivered mobile cargo fix.", now[side].cargoTracks.filter(id => !before[side].cargoTracks.includes(id) &&
      !redundantOwnCargoFix(intel.mobile?.tracks?.find(track => track.id === id)?.fix, w.time, ships, cargo))
      .map(cargoId => ({ cargoId })));
    if (now[side].fix && now[side].fix !== before[side].fix && !publicSites.has(now[side].fix) &&
      (intel.fix?.kind === "body" || !redundantOwnCargoFix(intel.fix, w.time, ships, cargo)))
      add("relic-fix", "New delivered relic fix.", [intel.fix?.kind === "body" ? { bodyId: intel.fix.bodyId } : { channel: "mobile" }]);
    for (const bodyId of now[side].bodyFixes.filter(id => !publicSites.has(id) && !(before[side].bodyFixes || []).includes(id)))
      add("relic-fix", "Newly qualified delivered body survey.", [{ bodyId }]);
    if (now[side].mobile !== before[side].mobile)
      add("beacon-state-changed", now[side].mobile ?
        "New delivered mobile cargo evidence; anchored candidates remain independent." :
        "Delivered trajectory and sustained survey support an inferred body settlement.", [{
          channel: now[side].mobile ? "mobile" : "anchored",
          ...(now[side].mobile ? { receivedAt: intel.mobile?.lastReceivedAt ?? intel.bearings?.findLast(r => !r.anchored)?.receivedAt } :
            { bodyId: intel.settlement?.bodyId }) }]);
    const announced = w.intel[side].announcedSurvey ||= [];
    const newCandidates = now[side].candidates.filter(c => !before[side].candidates.includes(c) && !announced.includes(c));
    announced.push(...newCandidates);
    add("survey-evidence", "Delivered survey supports or contradicts a candidate.", (intel.candidates || [])
      .filter(c => !publicSites.has(c.bodyId) && newCandidates.includes(`${c.bodyId}:${c.status === "inconsistent" ? "inconsistent" : "candidate"}`))
      .map(c => ({ bodyId: c.bodyId, status: c.status })));
    const operations = [...(before[side].operationEvidence || before[side].operations.map(bodyId => ({ bodyId })))];
    for (const operation of intel.operations || []) {
      if (!redundantOperation(w, operation, operations))
        add("extraction-observed", "Delivered extraction-like operation; success unknown.", [{ bodyId: operation.bodyId,
          ...(operation.evidenceId ? { evidenceId: operation.evidenceId } : {}) }]);
      operations.push(operation);
    }
    for (const ship of ships)
      flightFailureInterrupt(w, ship, causes, before[side].failures);
    if (now[side].completedPlans) add("flight-plan-complete", "An own queued flight plan completed.",
      now[side].completedPlans.filter(id => !before[side].completedPlans.includes(id)).map(shipId => ({ shipId })));
    add("drive-burnout", "Own drive burned out; review remaining thrust.", ships.flatMap(s => s.inventory
      .filter(m => m.burnedOutAt !== undefined && !(before[side].burnouts || []).includes(m.id))
      .map(m => ({ shipId: s.id, moduleId: m.id, at: m.burnedOutAt }))));
    add("own-translation", "Own translation; local coordinates changed, velocity unchanged.", ships
      .filter(s => !before[side].translations.includes(`${s.id}:${s.layerSegment ?? 0}`)).map(s => ({ shipId: s.id, layer: s.layer })));
    add("translation-failed", "Own translation lost required propulsion; inspect translationFailure and replan.", ships
      .filter(s => s.translationFailure?.reported && !before[side].translationFailures.includes(`${s.id}:${s.translationFailure.time}`))
      .map(s => ({ shipId: s.id, at: s.translationFailure.time })));
    add("extraction-state-changed", "Own extractor condition changed; inspect extraction.reason and action.", ships
      .filter(s => s.extraction && !expectedCapturePause(w, s.id, s.extraction.bodyId, s.extraction.changedAt, s.extraction.status) &&
        now[side].extraction.includes(`${s.id}:${s.extraction.bodyId}:${s.extraction.status}:${s.extraction.reason}`) &&
        !before[side].extraction.includes(`${s.id}:${s.extraction.bodyId}:${s.extraction.status}:${s.extraction.reason}`))
      .map(s => ({ shipId: s.id, bodyId: s.extraction.bodyId, status: s.extraction.status })));
  }
  return causes;
}
function flightFailureKey(ship) {
  const failure = ship.flightProgress?.failure;
  const leg = ship.flight?.mode === "sequence" ? ship.flight.legs[failure?.legIndex] : ship.flight;
  return { shipId: ship.id, code: failure?.code, legIndex: failure?.legIndex, mode: leg?.mode,
    bodyId: leg?.bodyId, contactId: leg?.contactId, x: leg?.point?.x, y: leg?.point?.y,
    vx: leg?.point?.vx, vy: leg?.point?.vy, terminalReason: failure?.terminalReason };
}
function sameFlightFailure(a, b) {
  return !!a && !!b && ["shipId", "code", "legIndex", "mode", "bodyId", "contactId", "x", "y", "vx", "vy", "terminalReason"]
    .every(field => a[field] === b[field]);
}
function flightFailureInterrupt(w, ship, causes, known = []) {
  if (!ship) return;
  const failure = ship.flightProgress?.failure;
  if (!failure) {
    // Re-arm only after actual successful guidance, not an edit that fails immediately again.
    if (ship.flightProgress?.status === "running" || ship.flightProgress?.status === "complete")
      delete w.interruptState?.flightFailures?.[ship.id];
    return;
  }
  const notices = (w.interruptState ||= {}).flightFailures ||= {};
  const key = flightFailureKey(ship);
  if (sameFlightFailure(notices[ship.id], key)) return;
  notices[ship.id] = key;
  if (known.some(old => sameFlightFailure(old, key))) return;
  causes.push({ side: ship.side, shipId: ship.id, reason: "flight-plan-failed", at: failure.time,
    code: failure.code, legIndex: failure.legIndex,
    message: "Own flight sequence stopped; inspect flight failure and replan." });
}
function batchOwnInterrupts(w, causes, startTime, seconds, pending) {
  if (w.planningSchedule) return WakeRules.batch(w, causes, RULES, SIDES);
  for (const cause of causes) {
    if (!pending.some(old => ["side", "shipId", "reason", "at", "moduleId", "bodyId", "cargoId",
      "contactId", "evidenceId", "code", "legIndex"].every(key => old[key] === cause[key]))) pending.push(cause);
  }
  const floorAt = commanderWindows.get(w)?.floorAt ?? startTime + rulesFor(w).minimumCommanderWindow;
  return w.phase === "complete" || w.time >= floorAt - 1e-8 ? [...pending] : [];
}
function armCaptureApproach(w, ship, flight, at, reset = false) {
  const capture = ((w.interruptState ||= {}).capture ||= {});
  if (reset) delete capture[ship.id];
  if (["capture", "orbit"].includes(flight.mode) && flight.bodyId)
    (capture[ship.id] ||= {})[flight.bodyId] = { commandedAt: at, pending: true };
}
function expectedCapturePause(w, shipId, bodyId, at, status) {
  return status === "paused" && Number.isFinite(at) && w.interruptState?.capture?.[shipId]?.[bodyId]?.expectedPauseAt === at;
}
function redundantOperation(w, operation, previous) {
  return previous.some(old => old.bodyId === operation.bodyId ||
    operation.evidenceId && old.evidenceId === operation.evidenceId ||
    w.bodies.some(body => body.kind === "moon" &&
      (body.id === old.bodyId && body.parentId === operation.bodyId ||
        body.id === operation.bodyId && body.parentId === old.bodyId)));
}
function physicalInterrupt(w, side, shipId, eventType, at, causes, details = {}) {
  if (!SIDES.includes(side) || !shipId) return;
  const state = w.interruptState ||= {}, episodes = state.physical ||= {};
  const episode = episodes[shipId] ||= { lastAt: at };
  if (at - episode.lastAt >= INTERRUPTS.physicalQuietSeconds) {
    episode.damage = false; episode.loss = false;
  }
  const loss = ["combat-module-destroyed", "combat-kill", "surface-impact"].includes(eventType);
  const newlyRelevant = !episode.damage || loss && !episode.loss;
  episode.lastAt = Math.max(episode.lastAt, at); episode.damage = true;
  if (loss) episode.loss = true;
  const refs = Object.fromEntries(["moduleId", "receiptId"].filter(key => details[key] !== undefined)
    .map(key => [key, details[key]]));
  const existing = causes.find(cause => cause.side === side && cause.shipId === shipId && cause.reason === "own-physical-change");
  const severity = type => type === "combat-kill" ? 2 : type === "combat-module-destroyed" ? 1 : 0;
  if (existing && severity(eventType) > severity(existing.eventType))
    Object.assign(existing, { eventType, at, ...refs, message: "Own hardware or hull lost; review remaining capability." });
  const boundary = w.planningSchedule ? sideTurn(w, side) : interruptBoundaries.get(w) ?? w.turn;
  if (!newlyRelevant || (state.physicalNotified ||= {})[side] === boundary) return;
  state.physicalNotified[side] = boundary;
  causes.push({ side, shipId, reason: "own-physical-change", eventType, at, ...refs,
    message: loss ? "Own hardware or hull lost; review remaining capability." :
      "Own damage episode began; review hardware and standing orders. Source may be unknown." });
}
// Own shield charge per hull at a window start: own hardware telemetry only.
function shieldReserves(w, side) {
  return Object.fromEntries(w.ships.filter(s => s.side === side && s.alive &&
    s.inventory.some(m => m.type === "shield" && m.hp > 0))
    .map(s => [s.id, Physical.bank(s.inventory, "shield", "shieldCharge")]));
}
// A depleting shield reserve under sustained incoming energy is a decision
// point while propulsion remains; it informs, never orders, evasion.
const SHIELD_DEPLETION = Object.freeze({ fraction: .25, rearmFraction: .5, windowSeconds: 30, drainFraction: .25 });
function shieldDepletionInterrupt(w, side, ship, causes) {
  const state = (w.interruptState ||= {}).shieldReserve ||= {};
  const shields = ship.alive === false ? [] : ship.inventory.filter(m => m.type === "shield" && m.hp > 0);
  if (!shields.length) { delete state[ship.id]; return; }
  const capacity = shields.length * SENSOR.shieldCapacity, charge = Physical.bank(ship.inventory, "shield", "shieldCharge");
  const fraction = capacity > 0 ? charge / capacity : 0;
  const entry = state[ship.id] ||= { armed: true, samples: [] };
  entry.samples = entry.samples.filter(([at]) => at >= w.time - SHIELD_DEPLETION.windowSeconds && at <= w.time);
  // Bounded buckets keep each interval's peak charge; the current charge is read directly.
  const last = entry.samples.at(-1);
  if (last && w.time - last[0] < SHIELD_DEPLETION.windowSeconds / 32) last[1] = Math.max(last[1], charge);
  else entry.samples.push([w.time, charge]);
  if (entry.samples.length > 40) entry.samples.splice(0, entry.samples.length - 40);
  if (fraction >= SHIELD_DEPLETION.rearmFraction) entry.armed = true;
  const peak = Math.max(...entry.samples.map(([, value]) => value)), drained = peak - charge;
  const propulsion = ship.inventory.filter(m => m.type === "drive" && m.hp > 0 && m.burnedOutAt === undefined).length;
  if (!entry.armed || fraction > SHIELD_DEPLETION.fraction || drained < SHIELD_DEPLETION.drainFraction * capacity || !propulsion) return;
  entry.armed = false;
  const span = Math.max(1e-9, w.time - entry.samples[0][0]);
  causes.push({ side, shipId: ship.id, reason: "own-shield-depleting", at: w.time,
    shieldCharge: charge, shieldCapacity: capacity, shieldFraction: Math.round(fraction * 1000) / 1000,
    drainedRecently: drained, drainWindowSeconds: Math.round(span * 10) / 10, operationalDrives: propulsion,
    message: "Own shield reserve is nearly depleted under sustained incoming energy while propulsion remains; review exposure, facing and withdrawal options. Advisory, not an order." });
}
// Material damage tiers are separate from cargo, flight and capture-hull
// capability interrupts; commanded burnout is not a combat-damage tier.
const MATERIAL_DAMAGE_FRACTION = .2;
function materialDamageInterrupt(w, side, shipId, eventType, at, causes, previous = {}) {
  if ((!SIDES.includes(side) || !shipId)) return;
  const ship = w.ships.find(s => s.id === shipId && s.side === side);
  if (!ship?.inventory.length) return;
  const state = w.interruptState ||= {}, samples = state.materialHP ||= {}, episodes = state.material ||= {};
  let episode = episodes[shipId];
  if (!episode || at - episode.lastAt >= INTERRUPTS.physicalQuietSeconds)
    episode = episodes[shipId] = { startedAt: at, lastAt: at, tier: 0, start: {} };
  episode.lastAt = Math.max(episode.lastAt, at);
  let lost = 0, total = 0, destroyed = 0, alive = false;
  for (const module of ship.inventory) {
    const max = Math.max(0, module.maxHp ?? Plans.MODULE_PHYSICS[module.type]?.hp ?? module.hp);
    const before = episode.start[module.id] ??= samples[module.id] ?? previous[module.id] ?? max;
    samples[module.id] = module.hp; total += max;
    if (module.burnedOutAt !== undefined) continue;
    alive ||= before > 0;
    lost += Math.max(0, before - Math.max(0, module.hp));
    if (before > 0 && module.hp <= 0) destroyed++;
  }
  const killed = alive && (ship.alive === false || ship.inventory.every(module => module.hp <= 0 && module.burnedOutAt === undefined));
  const fraction = total > 0 ? lost / total : 0;
  const tier = killed ? 100 : Math.max(destroyed ? 1 : 0, Math.floor(fraction / MATERIAL_DAMAGE_FRACTION + 1e-9));
  const criticalCapabilitiesLost = ["drive", "capture"].filter(type => {
    const hardware = ship.inventory.filter(m => m.type === type && m.burnedOutAt === undefined);
    return hardware.some(m => episode.start[m.id] > 0) && hardware.every(m => m.hp <= 0);
  });
  const severe = (killed || fraction >= MATERIAL_DAMAGE_FRACTION || criticalCapabilitiesLost.length > 0);
  const criticalModules = ship.inventory.filter(m => criticalCapabilitiesLost.includes(m.type) &&
    m.hp <= 0 && episode.start[m.id] > 0 && m.burnedOutAt === undefined).map(m => m.id);
  const newCritical = criticalModules.some(id => !episode.criticalNotified?.includes(id));
  if (w.decisionCadence !== "fixed-planning" && !severe) return;
  if (tier <= episode.tier && !(severe && (!episode.severeNotified || newCritical))) return;
  episode.tier = Math.max(tier, episode.tier);
  if (severe) {
    episode.severeNotified = true;
    episode.criticalNotified = [...new Set([...(episode.criticalNotified || []), ...criticalModules])];
  }
  const severity = killed ? "hull-lost" : destroyed ? "hardware-lost" : "hp-loss";
  causes.push({ side, shipId, reason: "own-material-damage", eventType, at, severity,
    modulesLost: destroyed, hpLostFraction: Math.round(fraction * 1000) / 1000, episodeStartedAt: episode.startedAt,
    ...(severe ? { severeLoss: true, criticalCapabilitiesLost } : {}),
    message: severity === "hull-lost" ? "Own hull lost; review remaining fleet capability." :
      severity === "hardware-lost" ? "Own hardware destroyed; review remaining capability and orders." :
        "Own hull lost significant hardware HP; review exposure and orders." });
}
function physicalDecisionPoints(w, side, ships, before, causes) {
  const state = w.interruptState ||= {}, samples = state.physicalSamples ||= {};
  const previous = samples[side] || before.hardware || { modules: {}, hulls: {} };
  const current = {
    modules: Object.fromEntries(ships.flatMap(s => s.inventory.map(m => [m.id, m.hp]))),
    hulls: Object.fromEntries(ships.map(s => [s.id, s.alive])),
  };
  for (const ship of ships) {
    shieldDepletionInterrupt(w, side, ship, causes);
    const damaged = ship.inventory.some(m => current.modules[m.id] < previous.modules[m.id]);
    const lost = ship.inventory.some(m => previous.modules[m.id] > 0 && m.hp <= 0);
    const killed = previous.hulls[ship.id] === true && ship.alive === false && ship.inventory.length > 0;
    if (damaged || lost || killed) {
      const eventType = killed ? "combat-kill" : lost ? "combat-module-destroyed" : "combat-damage";
      physicalInterrupt(w, side, ship.id, eventType, w.time, causes);
      materialDamageInterrupt(w, side, ship.id, eventType, w.time, causes, previous.modules);
      captureHardwareInterrupt(w, ship, ship.inventory.filter(m => previous.modules[m.id] > 0 && m.hp <= 0)
        .map(m => m.id), w.time, causes);
    }
  }
  samples[side] = current;
}
function captureHardwareInterrupt(w, ship, ids, at, causes) {
  if (w.decisionCadence !== "fixed-planning" || !ship?.inventory.some(m => m.type === "capture")) return;
  const notified = (w.interruptState ||= {}).captureLosses ||= {};
  const lost = ship.inventory.filter(m => ids.includes(m.id) && ["drive", "capture"].includes(m.type) &&
    m.hp <= 0 && m.burnedOutAt === undefined && !notified[m.id]);
  if (!lost.length) return;
  for (const m of lost) notified[m.id] = true;
  const material = list => list?.some(c => c.reason === "own-material-damage" && c.shipId === ship.id);
  if (material(causes)) return;
  causes.push({ side: ship.side, shipId: ship.id, moduleIds: lost.map(m => m.id), reason: "own-capture-hardware-lost", at,
    message: "Own capture hull lost capture/drive hardware; inspect remaining capability and replan." });
}
function deferredInterrupts(w, startTime, causes) {
  const floorAt = commanderWindows.get(w)?.floorAt ?? startTime + rulesFor(w).minimumCommanderWindow;
  return causes.filter(c => Number.isFinite(c.at) && c.at < floorAt &&
    c.reason !== "match-complete").map(c => ({ ...c,
      deferredBy: "minimum-commander-window", deliveredAt: w.time }));
}
function finishAdvance(w, start, seconds, causes) {
  if (w.planningSchedule) return w;
  w.lastAdvance = { startTime: start.time, endTime: w.time, requestedDuration: seconds, agreedDuration: seconds, actualDuration: w.time - start.time,
    minimumCommanderWindow: rulesFor(w).minimumCommanderWindow, deferred: deferredInterrupts(w, start.time, causes),
    shortenedByAgreement: false,
    ...(start.requests ? { requests: start.requests } : {}),
    defaultDuration: commandLimits(w).defaultDuration,
    interrupted: w.time < start.time + seconds - 1e-8,
    causes: causes.length ? causes : [{ reason: "agreed-window", message: "The agreed rollout window completed." }] };
  w.turn++; return w;
}
function rolloutRequests(w, seconds) {
  return Object.fromEntries(SIDES.map(side => {
    const request = w.rolloutRequests?.[side];
    return [side, request?.turn === w.turn ? request.duration * request.windows : seconds];
  }));
}
function reportStart(w, side) {
  return { counts: {}, ships: {}, notices: [], omittedNotices: 0, lightReceiptCoverage: "hardware-interception-v1",
    shieldAtStart: shieldReserves(w, side) };
}
const ownHardware = (w, side) => w.ships.filter(s => !side || s.side === side)
  .flatMap(s => s.inventory.map(m => ({ side: s.side, shipId: s.id, moduleId: m.id, hp: m.hp })));
function hardwareLoss(initial, finalHP) {
  return initial.filter(m => finalHP.has(m.moduleId) && finalHP.get(m.moduleId) < m.hp).map(m => ({
    shipIdAtStart: m.shipId, moduleId: m.moduleId, before: m.hp, after: finalHP.get(m.moduleId),
    hpLost: m.hp - finalHP.get(m.moduleId), basis: "Own hardware change during execution, including non-combat costs; not enemy damage feedback." }));
}
const fixedReports = { ownHardware, hardwareLoss, start: reportStart, beginFireControl: FireControlFeedback.begin };
async function advanceFixed(w, seconds, captains, captainOptions) {
  WakeRules.beginRuns(w, seconds, RULES, fixedReports);
  const turn = w.turn, startTime = w.time;
  const notifyWindow = captainOptions?.onExecutionWindow;
  if (notifyWindow) {
    const endTime = Math.min(nextGridMark(startTime), executionEnd(w, nextPlanningStop(w) - w.time));
    let window = { turn, index: 0, startTime, endTime };
    await notifyWindow(window);
    captains.beforeExecutionReview = async () => {
      if (w.time <= window.endTime + 1e-8) return;
      window = { turn, index: window.index + 1, startTime: window.endTime, endTime: nextGridMark(window.endTime) };
      await notifyWindow(window);
    };
  }
  await Captains.review(w, systemApi, captains);
  await advanceWindow(w, nextPlanningStop(w) - w.time, captains);
  if (w.tutorialDrill === FOLD_SPACE_ID) EndConditions.finishFoldDrill(w, COSTS);
  WakeRules.finishRuns(w, RULES, isSyncMark(w.time, RULES.fixedPlanningWindow), fixedReports, captainOptions);
  if (w.time <= startTime && w.phase !== "complete") throw new Error("Execution did not advance; restore the last accepted state.");
  w.turn++;
}
async function advance(w, seconds, captainOptions) {
  if (w.phase !== "planning") throw new Error("Cannot roll out this phase.");
  const limits = commandLimits(w);
  if (!Number.isInteger(seconds) || seconds < limits.minDuration || seconds > limits.maxDuration)
    throw new Error(`Invalid rollout length. Commander floor is ${limits.minDuration}s; choose an integer from ${limits.minDuration} to ${limits.maxDuration} seconds.`);
  if (w.planningSchedule && !limits.durations.includes(seconds))
    throw new Error(`Fixed planning requires a ${limits.defaultDuration}s window or a validated ${limits.minDuration}s flyby window.`);
  const turn = w.turn;
  operatorAlarmSinks.set(w, captainOptions?.onOperatorAlarm);
  const captains = Captains.createRuntime(captainOptions);
  captains.turn = turn;
  const notifyWindow = captainOptions?.onExecutionWindow;
  if (notifyWindow !== undefined && typeof notifyWindow !== "function")
    throw Captains.fail("CAPTAIN_CONFIGURATION", "Execution-window notification must be a host callback.");
  if (w.planningSchedule) await advanceFixed(w, seconds, captains, captainOptions);
  else {
    const start = { time: w.time, mode: w.mode, requests: rolloutRequests(w, seconds) }, end = executionEnd(w, seconds);
    commanderWindows.set(w, { startTime: start.time, floorAt: start.time + rulesFor(w).minimumCommanderWindow });
    interruptBoundaries.set(w, turn);
    w.turnReport = { startTime: w.time, endTime: w.time,
      sides: Object.fromEntries(SIDES.map(side => [side, reportStart(w, side)])) };
    FireControlFeedback.begin(w);
    if (notifyWindow) {
      let window = { turn, index: 0, startTime: start.time, endTime: Math.min(end, start.time + Math.min(seconds, 600)) };
      await notifyWindow(window);
      captains.beforeExecutionReview = async () => {
        while (w.time > window.endTime + 1e-8 && window.endTime < end - 1e-8) {
          window = { turn, index: window.index + 1, startTime: window.endTime, endTime: Math.min(end, window.endTime + 600) };
          await notifyWindow(window);
        }
      };
    }
    await Captains.review(w, systemApi, captains);
    const initialHP = ownHardware(w);
    await advanceWindow(w, seconds, captains);
    if (w.time <= start.time) throw new Error("Execution did not advance; restore the last accepted state.");
    if (w.tutorialDrill === FOLD_SPACE_ID && EndConditions.finishFoldDrill(w, COSTS))
      w.lastAdvance.causes.push({ reason: "match-complete", message: "Fold space drill complete." });
    w.turnReport.endTime = w.time;
    const finalHP = new Map(w.ships.flatMap(s => s.inventory.map(m => [m.id, m.hp])));
    for (const side of SIDES) w.turnReport.sides[side].hardwareLoss = hardwareLoss(initialHP.filter(m => m.side === side), finalHP);
    w.lastAdvance.requests = start.requests;
    delete w.rolloutRequests;
    commanderWindows.delete(w);
    interruptBoundaries.delete(w);
  }
  if (captains.replay && captains.entries.some(e => e.turn === turn && !captains.consumed.has(e)))
    throw Captains.fail("CAPTAIN_REPLAY", "Recorded captain decisions remained unused after replay.");
  if (w.strikes) StrikePlans.retainTerminalEntries(w);
  trimSystemHistories(w);
  return w;
}
async function advanceWindow(w, seconds, captains) {
  if (w.mode !== "tactical") {
    const evidence = threatEvidence(w);
    if (evidence.length) {
      await Battle.enter(w, systemApi, [...new Set(evidence.map(ref => ref.shipId))].map(id => [id]));
      return Battle.advance(w, systemApi, seconds, captains);
    }
  }
  if (w.mode !== "tactical") {
    const strikes = strikePhysicsShips(w);
    // Choose physical fuse resolution from own orders, never hidden encounter geometry.
    if (strikes.length) await Battle.enter(w, systemApi, strikes.map(ship => [ship.id]));
  }
  if (w.mode === "tactical") return Battle.advance(w, systemApi, seconds, captains);
  const start = { time: w.time, mode: w.mode }, end = executionEnd(w, seconds);
  const terminalWindow = end === timeLimitFor(w);
  let before = decisionState(w);
  let causes = [];
  const pendingInterrupts = [];
  let lastYield = Date.now();
  while (w.time < end - (terminalWindow ? 0 : 1e-8) && w.time < nextPlanningStop(w) - 1e-8 && w.phase !== "complete") {
    const floorAt = commanderWindows.get(w)?.floorAt ?? start.time + rulesFor(w).minimumCommanderWindow;
    const remaining = w.planningSchedule ? Math.min(end, nextPlanningStop(w), nextPlanningTick(w)) - w.time :
      pendingInterrupts.length && w.time < floorAt ?
      Math.min(end - w.time, floorAt - w.time) : end - w.time;
    const dt = physicalStep(w, stepSize(w, remaining)); moveShips(w, dt); afterStep(w, dt);
    if (!w.strikes) liveReplay(w, "sample", w);
    if (captains?.beforeExecutionReview) await captains.beforeExecutionReview();
    if (captains) await Captains.review(w, systemApi, captains);
    if (w.strikes) { settleStrikePlans(w); liveReplay(w, "sample", w); }
    causes = decisionPoints(w, before);
    before = decisionState(w);
    const pairs = threatPairs(w);
    if (!pairs.length)
      for (const ship of strikePhysicsShips(w)) pairs.push([ship.id]);
    if (pairs.length && w.phase !== "complete") {
      await Battle.enter(w, systemApi, pairs);
    }
    if (w.phase === "complete") causes.push({ reason: "match-complete", message: "The match reached a terminal outcome." });
    causes = batchOwnInterrupts(w, causes, start.time, seconds, pendingInterrupts);
    if (causes.length) break;
    if (w.mode === "tactical") return Battle.advance(w, systemApi, end - w.time, captains,
      { start, seconds, before, pendingInterrupts });
    if (Date.now() - lastYield > 15) { await new Promise(resolve => setTimeout(resolve, 0)); lastYield = Date.now(); }
  }
  return finishAdvance(w, start, seconds, causes);
}
function validateConcession(w, side, input) {
  const reject = (code, message, recovery) => { throw Object.assign(new Error(message), { code, status: 409, recovery }); };
  if (!SIDES.includes(side)) reject("CONCESSION_AUTHORITY", "Use your own player credential.", "Authenticate as a player.");
  if (w.phase === "complete") reject("MATCH_COMPLETE", "The terminal outcome is immutable.", "Read the completed observation.");
  if (!input || Object.keys(input).some(key => !["phase", "turn"].includes(key)) ||
      !["deployment", "planning"].includes(input.phase) || !Number.isSafeInteger(input.turn) || input.turn < 0)
    reject("INVALID_CONCESSION", "Concession requires exactly {phase,turn} from your current observation.", "Observe, then explicitly submit concede with that phase and turn.");
  if (input.phase !== w.phase || input.turn !== sideTurn(w, side))
    reject("STALE_CONCESSION", "The concession addresses a different accepted boundary.", "Observe the current boundary and reconsider before issuing a new concession.");
}
function concede(w, side, input) {
  validateConcession(w, side, input);
  PublicRelics.updateCasualties(w, COSTS);
  w.phase = "complete"; w.winner = side === "a" ? "b" : "a";
  record(w, "concession", { concededBy: side, winner: w.winner });
}
function terminalOutcome(w) {
  if (w.phase !== "complete") return null;
  const terminal = w.events.findLast(event => TERMINAL_EVENTS.includes(event.type));
  return { winner: w.winner, reason: terminal?.type || "unknown-terminal-reason", time: terminal?.time ?? w.time,
    ...(terminal?.message ? { message: terminal.message } : {}),
    ...(({ materialScore: PublicRelics.materialScore(w),
      materielDestroyed: materielDestroyed(w), score: { ...w.objectives.score },
      opposingMaterielDestroyedBy: materielDestroyed(w),
      lossCauseDisclosure: "post-match",
      lossesBySide: Object.fromEntries(SIDES.map(side => [side, PublicRelics.lossSummary(w, side)])),
      ...(terminal?.ranking ? { ranking: terminal.ranking } : {}) })),
    ...(terminal?.type === "concession" ? { concededBy: terminal.concededBy } : {}) };
}
function standingCueOrders(ship) {
  let rows;
  for (const module of ship.inventory) {
    const type = module.type;
    if (module.hp <= 0 || module.payloadId || type !== "sensor" && type !== "laser") continue;
    const hull = ship.systems[type];
    const group = type === "sensor" && (hull.groups?.find(g => g.moduleIds?.includes(module.id)) ||
      hull.groups?.find(g => !g.moduleIds));
    const current = group || (type === "laser" && module.mission) || hull;
    const layers = type === "sensor" ? (group?.moduleIds ? module.taskLayers : ship.missionLayers?.sensor) :
      module.mission ? module.missionLayers : ship.missionLayers?.laser;
    if (!layers) continue;
    const standing = {};
    for (const field of ["mode", "targetId", "width", type === "sensor" ? "active" : "enabled", "pinExpiresAt"]) {
      const value = layers[field] ? layers[field].base.value : current[field];
      if (value !== undefined) standing[field] = value;
    }
    (rows ||= {})[module.id] = standing;
  }
  return rows;
}
function observedOwnShip(w, ship, contactCopies) {
  const projected = { ...ship, layerSegment: ship.layerSegment ?? 0,
    laserNextFire: Math.max(w.time, ship.laserNextFire ?? w.time) };
  delete projected.fireControlBaseline;
  delete projected.receiverIdentityCounters;
  delete projected.captureNotice;
  delete projected.missionLayers;
  delete projected.flightLayers;
  delete projected.patternDeparture;
  const standingCues = standingCueOrders(ship);
  if (standingCues) projected.standingCues = standingCues;
  if (ship.patternDeparture) projected.departureGate = PatternFlight.goal(ship.patternDeparture);
  if (ship.patternSlot) {
    delete projected.patternSlot;
    projected.pattern = PatternLinks.view(ship);
  }
  if (ship.flight?._group) projected.flightGroup = ship.flight._group;
  if (ship.flightLayers) projected.flightTemporarilyAmended = true;
  projected.inventory = ship.inventory.map(({ missionLayers, taskLayers, syncedLaserLayers, captureNotice, ...module }) => module);
  if (ship.captain?.doctrineState) projected.captain = { ...ship.captain,
    doctrineState:Object.fromEntries(["active","switchedAt","lastAt","error"]
      .filter(key=>ship.captain.doctrineState[key]!==undefined).map(key=>[key,ship.captain.doctrineState[key]])) };
  projected.fireControl = FireControlFeedback.playerReport(w, ship);
  const picture = Fleet.receiverPicture(ship);
  let intel = picture ? Object.fromEntries(Object.keys(picture)
    .filter(key => !["seen", "surveyDirty", "numericSeen", "tacticalStore", "tacticalSweeps", "originContacts", "evidenceRevision"].includes(key))
    .map(key => [key, picture[key]])) : null;
  intel = { ...intel,
    friendly: Object.fromEntries(Fleet.friendlyFrame(w, ship).map(fix => [fix.id, fix])) };
  const contacts = intel.contacts && Fleet.observationContacts(ship, intel.contacts, w.time, contactCopies);
  if (contacts) intel = { ...intel, contacts: contactCopies ? null : contacts };
  if (intel?.retiredContacts) intel = { ...intel, retiredContacts:
    Object.fromEntries(Object.entries(intel.retiredContacts)
      .map(([id, c]) => [id, Fleet.playerContact(c, w.time)])) };
  Fleet.setProjectedIntel(projected, intel);
  const result = clone(projected);
  if (result.flight?._group) delete result.flight._group;
  if (result.interceptPlan?.execution?.arming?.pendingEvidence)
    delete result.interceptPlan.execution.arming.pendingEvidence;
  if (contactCopies && contacts) Fleet.setProjectedContacts(result, contacts);
  return result;
}
function observedTrail(w, ship) {
  const history = w.history[ship.id] || [], points = [];
  const from = Math.max(0, Math.ceil((w.time - ownTrailSeconds) / 30) * 30);
  for (let time = from; time <= w.time; time += 30) {
    if (!history.length || time < history[0].time) continue;
    const pose = Combat.sampleHistory(history, time);
    if (pose) points.push({ time, x: pose.x, y: pose.y, layer: Space.layer(pose), segment: pose.segment ?? 0 });
  }
  return points;
}
function observe(w, side) {
  const schedule = w.planningSchedule?.[side];
  const publishedReport = schedule ? schedule.turnReport : w.turnReport ?
    { ...w.turnReport.sides?.[side], startTime: w.turnReport.startTime, endTime: w.turnReport.endTime } : null;
  sideCheck(side);
  const planning = publicPlanningState(w, side);
  const RULES = planning.rules;
  const contactCopies = new Map();
  const ownSources = w.ships.filter(s => s.side === side);
  const own = ownSources.map(s => {
    const cargoSlots = ownCargoSlots(w, s);
    return {
      ...observedOwnShip(w, s, contactCopies),
      localFleet: s.localFleetId ? { id: s.localFleetId, members: w.ships.filter(t => t.side === side &&
        t.localFleetId === s.localFleetId && t.id !== s.id && t.alive && t.inventory.length)
        .map(t => LocalFleet.status(w, s, t, RULES)) } : null,
      inventory: s.inventory.map(m => {
        // Serial determines this own module's evasive guidance schedule.
        const { overdriveExposure, nextSample, shieldUpdatedAt, missionLayers, taskLayers, syncedLaserLayers, ...record } = m;
        const visible = clone(record);
        if (Number.isFinite(m.nextFire)) visible.nextFire = Math.max(w.time, m.nextFire);
        return { ...visible, alive: m.hp > 0, cargo: cargoSlots.some(r => r.moduleId === m.id) };
      }),
      cargoSlots, cargoCount: cargoSlots.length, cargoCapacity: moduleCount(s, "capture"),
      modules: modules(s), mass: mass(s),
      acceleration: acceleration(s), carryingRelic: cargoSlots.length > 0, operationReadiness: operationReadiness(w, s),
      layer: Space.layer(s), normalAlignment: { x: s.x / Space.scale(Space.layer(s)), y: s.y / Space.scale(Space.layer(s)) },
      trail: observedTrail(w, s),
      effectiveSensors: clone(Combat.taskGroups(modelBody(s), "sensor")),
      sensorHealth: Fleet.sensorHealth(s, w.time),
      ...(w.incomingLight?.[s.id]?.some(r => r.at > w.time - Reactions.LIGHT_RETENTION.seconds) ?
        { incomingBeams: Reactions.incomingBeams(w, s, { from: w.time - Reactions.LIGHT_RETENTION.seconds }) } : {}),
      editable: s.alive && s.inventory.length > 0,
    };
  });
  const intel = w.intel[side];
  for (const [i, ship] of own.entries()) {
    if (ship.captain) {
      ship.captain.damage = CaptainOrders.damageReport(ship,
        publishedReport);
      const activeWarning = ownSources[i].flightLayers && Captains.flightRecoveryStatus(ownSources[i]);
      if (activeWarning) ship.captain.flightRecovery = clone(activeWarning);
    }
    const flightLayers = ownSources[i].flightLayers;
    const clockSubject = flightLayers ? { ...ship, flightLayers } : ship;
    if (ship.captain?.program?.responses?.length) ship.captain.responseState = Captains.responseState(ship.captain.program, ship.captainReview, clockSubject, w.time, observationRules(w), w);
    if (ship.captain) ship.captain.clocks = Captains.clockView(clockSubject, w.time, rulesFor(w));
    if (ship.captain?.pending) ship.captain.pending.state = Captains.pendingStatus(ship, ship.captain.pending, w.phase);
    if (ship.captain?.wakeLedger) ship.captain.wakeBudget = Captains.wakeBudget(ship, w.time,
      ship.captain.wakePolicy.windowSeconds, ship.captain.wakePolicy.limits);
    if (ship.captain?.md1Ledger) {
      ship.captain.md1Budget = Captains.retainedMd1Budget(ship);
      delete ship.captain.md1Ledger;
      delete ship.captain.md1Policy;
    }
    delete ship.captainReview;
    ship.officerRouting = Captains.routingStatus(ship);
  }
  for (const ship of own) if (ship.interceptPlan?.engagement) {
    ship.interceptPlan.forecast = { kind: "retained-at-order", plannedAt: ship.interceptPlan.startedAt ?? null,
      age: Number.isFinite(ship.interceptPlan.startedAt) ? w.time - ship.interceptPlan.startedAt : null,
      meaning: "Entry/exit and opportunity times are the accepted plan, not a newly solved intercept. Current weapon evidence is refreshed separately. Preview a replacement to replan." };
    const targetId = ship.interceptPlan.target?.id;
    const localContacts = receiverCombatContacts(ship, contactsFor(w, side), w.time);
    const target = ship.interceptPlan.target?.kind === "cargo" ? receiverCargoFix(ship, targetId, w.time) :
      ContactTargeting.resolve(ship, targetId, localContacts, w.time, ["track", "cargo"]);
    ship.interceptPlan.engagement.current = Intercept.engagement(ship, target, w.time, interceptAPI(w),
      { bodies: w.bodies, contacts: localContacts,
        // Own hull losses are own telemetry; a destroyed hull is not a beam obstruction.
        friendlies: Object.values(Fleet.friendliesOf(ship) || {})
          .filter(fix => !fix.ended && w.ships.find(s => s.id === fix.id && s.side === side)?.alive !== false) });
  }
  if (!w.relics && !intel.fix) intel.fix = (mobileActive(intel) ? intel.mobile : intel.anchored)?.fix || null;
  const carrier = !w.relics && own.find(s => s.carryingRelic);
  const channel = (key, kind, anchored) => intel[key] || {
    bearings: intel.bearings.filter(r => r.anchored === anchored), fix: intel.fix?.kind === kind ? intel.fix : null,
    identification: intel.fix?.kind === kind ? intel.identification : null,
  };
  const outcome = terminalOutcome(w);
  const lastAdvance = schedule ? schedule.lastAdvance : w.lastAdvance;
  const rollout = lastAdvance ? clone(lastAdvance) : null;
  if (rollout) {
    rollout.requestedDuration = rollout.requests?.[side] ?? rollout.requestedDuration ?? rollout.agreedDuration;
    if (!schedule) rollout.shortenedByAgreement = rollout.requestedDuration - rollout.agreedDuration > 1e-8;
    delete rollout.requests;
    rollout.causes = rollout.causes.filter(c => !c.side || c.side === side).map(({ side: owner, ...cause }) => cause);
    if (!schedule && !rollout.causes.length)
      rollout.causes = [{ reason: "other-side-decision", message: "The other side reached a decision point; its observations remain private." }];
    if (rollout.notices) rollout.notices = rollout.notices.filter(c => !c.side || c.side === side)
      .map(({ side: owner, ...notice }) => notice);
    rollout.deferred = (rollout.deferred || []).filter(c => schedule || c.side === side)
      .map(({ side: owner, ...notice }) => notice);
  }
  const observedContacts = observedContactsFor(w, side);
  if (w.contactBubbles) {
    const pictures = new Map(own.map(ship => [ship.id, ship]));
    const { ids, groups } = w.contactBubbles;
    for (const group of groups) if (group.side === side) for (const index of group.members)
      pictures.get(ids[index]).contactPictureOwnerId = ids[group.members[0]];
  }
  for (const ship of own) if (ship.inventory.some(m => m.type === "warhead" && m.hp > 0)) {
    const subject = w.ships.find(s => s.id === ship.id), flight = subject.flight?.mode === "sequence" ?
      subject.flight.legs[subject.flightProgress?.index ?? 0] : subject.flight;
    ship.payloadReadiness = Intercept.strikeReadiness(subject, flight, w.time,
      observedContacts.filter(c => c.ownerId === ship.id), interceptAPI(w));
  }
  const turnReport = publishedReport && clone(publishedReport);
  if (turnReport) {
    const Play = PlayState, view = Play.commander({
      time: w.time, own, contacts: observedContacts, bodies: w.bodies, rules: RULES,
    });
    delete turnReport.counts["combat-fire-withheld"];
    turnReport.notices = turnReport.notices.filter(e => e.type !== "combat-fire-withheld");
    for (const ship of own) {
      const row = turnReport.ships[ship.id] ||= { counts: {}, firstAt: turnReport.startTime, lastAt: w.time };
      delete row.counts["combat-fire-withheld"];
      row.fireControl = Play.fireControl(view, ship, true);
    }
  }
  const patternInstances = PatternInstances.ownView(w, side);
  const squadrons = w.squadrons && Squadrons.ownView(w, side, { includeSource: !w.__replayRender });
  return { version: 2, side, time: w.time, turn: sideTurn(w, side), phase: w.phase, winner: w.winner,
    ...(patternInstances?.length ? { patternInstances } : {}),
    ...(squadrons?.length ? { squadrons } : {}),
    strikePlans: StrikePlans.ownView(w, side, !w.__replayRender), strikePresets: Commands.strikePresets,
    ...(planning.timeLimit === null ? {} : { timeLimit: planning.timeLimit, timeRemaining: Math.max(0, planning.timeLimit - w.time) }),
    ...(w.signalPropagation ? { signalPropagation: w.signalPropagation, experiment: INSTANT_INFORMATION } : {}),
    ...(w.signalStrategy ? { signalStrategy: w.signalStrategy } : {}),
    decisionCadence: w.decisionCadence ?? "standard", commandLimits: commandLimits(w, side),
    ...(schedule ? { wakeRules: clone(schedule.wakeRules ??= WakeRules.defaultRules()) } : {}),
    ...(w.decisionCadence === "fixed-planning" ? { flybyWindows: flybyWindows(w, side) } : {}),
    outcome: outcome && { ...outcome, score: clone(w.objectives?.score || {}),
      ...(planning.timeLimit === null ? {} : { materielDestroyed: materielDestroyed(w) }) }, rollout,
    turnReport: turnReport ? { ...turnReport, rollout,
      ...(patternInstances?.length ? { patternInstances } : {}),
      ...(outcome ? { outcome: clone(outcome) } : {}),
      nextDecision: w.phase === "planning" ? { cadence: w.decisionCadence ?? "standard", limits: commandLimits(w, side) } : null } : null,
    objectives: planning.objectives, rolloutWindow: planning.rolloutWindow,
    ...(side === "a" && w.foldTransitMilestones ? { foldTransitMilestones: [...w.foldTransitMilestones] } : {}),
    ...(planning.publicRelicSites.length ? { publicRelicSites: planning.publicRelicSites,
      ownLosses: PublicRelics.losses(w, side), ...(planning.timeLimit === null ? {} : { clock: { simulatedTimeLimit: planning.timeLimit,
        remaining: Math.max(0, planning.timeLimit - w.time) } }) } : {}),
    rules: planning.rules,
    costs: COSTS, physics: Plans.MODULE_PHYSICS,
    gateways: Space.SCALES.flatMap((_, n) => Space.gateways(n, w)), layers: Space.SCALES.map((scale, layer) => ({ layer, scale, outerRadius: RULES.outerRadius * scale })),
    bodies: w.bodies.map(b => ({ ...b, ...bodyPose(w.bodies, b.id, w.time) })),
    deploymentZones: clone(w.deploymentZones || Object.fromEntries(SIDES.map(s => [s, { centre: w.entryBearings[s], halfWidth: Math.PI / 4 }]))),
    ...(w.skirmish ? { scenario: clone(w.skirmish), missionBriefing: Skirmish.briefing(side, w.skirmish.defenderSide, w.skirmish),
      ownSiteReadings: siteReadings(w, side) } : {}),
    arrival: { ...Skirmish.arrival(w, side, bodyPose), bearing: w.entryBearings[side], halfWidth: RULES.arrivalHalfWidth, legacyHalfWidth: RULES.arrivalHalfWidth },
    plan: clone(w.plans[side] || initialPlan(side, w.entryBearings[side], w.arrival, w)),
    own, contacts: plainCopy(observedContacts),
    relic: { bearings: clone(intel.bearings.slice(-64)), fix: observedFix(intel.fix, w.time),
      anchored: { ...observedChannel(channel("anchored", "body", true), w.time, w), candidates: clone(intel.anchored?.candidates || intel.candidates || []),
        fixes: clone(intel.anchored?.fixes || []).map(f => observedFix(f, w.time)), bodyEvidence: clone(intel.bodyEvidence || {}) },
      mobile: { ...observedChannel(channel("mobile", "mobile", false), w.time, w),
        tracks: (intel.mobile?.tracks || []).map(t => ({ id: t.id, ...observedChannel(t, w.time, w),
          settlement: clone(t.settlement || null) })) }, settlement: clone(intel.settlement || null),
      candidates: clone(intel.candidates || []),
      operations: clone(intel.operations || []).map(o => ({ ...o, age: w.time - o.receivedAt,
        hypothesis: true, alternativeBodyIds: (intel.operations || []).filter(other =>
          other.evidenceId && other.evidenceId === o.evidenceId && other.bodyId !== o.bodyId).map(other => other.bodyId),
        meaning: "Body association hypothesis, not a separate confirmed operation. Shared evidenceId means alternative explanations of one measurement." })),
      localSites: clone(intel.localSites || {}),
      securedSites: clone(intel.securedSites || {}),
      ownCargo: own.flatMap(s => carriedRelics(w, s).map(r => ({ kind: "own-carrier", shipId: s.id, moduleId: r.moduleId, layer: s.layer,
        x: s.x, y: s.y, vx: s.vx, vy: s.vy, epoch: w.time, positionSigma: 0 }))),
      carriedByOwn: carrier?.id || null,
      location: carrier ? { kind: "own-carrier", shipId: carrier.id, x: carrier.x, y: carrier.y, vx: carrier.vx, vy: carrier.vy, epoch: w.time, positionSigma: 0 } :
        intel.fix ? { ...observedFix(intel.fix, w.time), source: "delivered-sensor-estimate" } : null,
      signalState: carrier ? "aboard" : mobileActive(intel) ? "mobile" : intel.bearings.length ? "anchored" : "unknown",
      identification: clone(intel.identification || { status: "need-bearings", observations: 0, requiredObservations: 2, baseline: 0, requiredBaseline: RULES.triangulationBaseline }) },
    events: w.events.filter(e => !["tactical-interrupt", "strategic-resumed"].includes(e.type) &&
      (!e.truthOnly || w.phase === "complete") && (!e.side || e.side === side)).slice(-40)
      .map(e => { const copy = clone(e); delete copy.truthOnly; return copy; }),
    limitations: ["Celestial orbits are prescribed circular ephemerides; ships experience their combined gravity.",
      "Plan fleet intent at paused boundaries. Captains react in-turn within standing authority; newly delivered decision-relevant evidence can interrupt after the 60-second commander floor.",
      "Buried relic candidates need sustained resolution and spectral consistency. Mobile cargo radiation cannot be forged, concealed or displaced.",
      "One abstract excavation site per body, serviced from low orbit; no surface map or synchronous-orbit requirement. Excavation persists, final coupling resets on interruption.",
      w.signalPropagation === "instant-v1" ? INSTANT_INFORMATION :
        "Fleet-wide paused command planning is an abstraction, not FTL communications. In-turn captains use receiver-local evidence. Layers 1 and 2 are empty and gravity-free; all velocities, acceleration, sensors, weapons and c remain local.",
      w.signalPropagation === "instant-v1" ? "All surviving own ships can be retasked at a planning boundary. Instant information is still receiver-local, never omniscience or instantaneous weapon damage." :
        "All surviving own ships can be retasked at a planning boundary, including distant ships. This is fleet-wide command abstraction, not instantaneous sensor or weapon evidence."] };
}
const surveyContainers = new Set(["anchored", "mobile", "bodyEvidence", "localSites", "securedSites"]);
const { cargoFixUsable } = ContactTargeting;
function receiverCargoFix(ship, id, at) {
  if (!ship || typeof id !== "string") return;
  const picture = Fleet.receiverPicture(ship);
  if (ContactTargeting.referenceScope(id) !== "local")
    return ContactTargeting.resolveReference(id, { at, receivers: [ship], receiverId: ship.id, kind: "cargo",
      contactsFor: () => ContactTargeting.cargoContacts(Object.values(picture?.contacts ?? {}), picture?.survey, at, ship.id),
      aliasesFor: () => Fleet.contactAliasesOf(ship) }).contact;
  if (Fleet.contactAliasesOf(ship)?.[id] !== undefined) id = Fleet.resolveContactId(ship, id);
  if (id == null) return;
  const layer = Space.layer(ship), tracks = layer === 0 ? picture?.survey?.mobile?.tracks : undefined;
  let track, handoff;
  for (let i = 0; i < (tracks?.length ?? 0); i++) if (tracks[i].id === id) { track = tracks[i]; break; }
  for (let i = 0; i < (ship.cargoGuidance?.length ?? 0); i++)
    if (ship.cargoGuidance[i].id === id) { handoff = ship.cargoGuidance[i]; break; }
  return ContactTargeting.cargoFix(track, picture?.contacts?.[id], at, handoff, layer);
}
const cargoGuidanceSources = new WeakMap();
function cargoGuidance(ship, at, previous) {
  const legs = ship.flight.mode === "sequence" ? ship.flight.legs : null;
  let result, count = 0;
  for (let i = 0; i < (legs?.length ?? 1); i++) {
    const flight = legs ? legs[i] : ship.flight;
    if (!flight.cargoId) continue;
    const fix = receiverCargoFix(ship, flight.cargoId, at);
    if (!fix) continue;
    const prior = previous?.[count];
    if (prior?.id === flight.cargoId && cargoGuidanceSources.get(prior) === fix) result?.push(prior);
    else {
      result ||= previous?.slice(0, count) ?? [];
      const { x, y, vx, vy, epoch, measurementEpoch, deliveredAt = epoch, positionSigma, velocitySigma, layer } = fix;
      const cargoOrigin = Fleet.cargoOrigin(fix, ship.id, flight.cargoId);
      const row = { id: flight.cargoId, x, y, vx, vy, epoch, measurementEpoch, deliveredAt, positionSigma, velocitySigma, layer, cargoOrigin };
      cargoGuidanceSources.set(row, fix);
      result.push(row);
    }
    count++;
  }
  return result ?? (!count ? undefined : count === previous?.length ? previous : previous.slice(0, count));
}
function forecastReceiverEvidence(survey, packetIntel, contacts, receiverId) {
  // Captain packets own frozen records; only their mutable containers need private copies.
  const evidence = {};
  for (const [key, value] of Object.entries(survey || {}))
    evidence[key] = surveyContainers.has(key) && Fleet.isSnapshotRecord(value) ? { ...value } :
      Combat.copyPublication(value, item => Fleet.isSnapshotRecord(item));
  const copyRecord = value => Combat.copyPublication(value, item => Fleet.isSnapshotRecord(item));
  if (packetIntel.bearings?.length || !evidence.bearings)
    evidence.bearings = Array.from(packetIntel.bearings || [], copyRecord);
  evidence.operations = Array.from(packetIntel.operations || [], copyRecord);
  evidence.contacts = (contacts || []).map(c => ({ ...Combat.copyPublication(c, Object.isFrozen), ownerId: receiverId }));
  return evidence;
}
// [extracted to SystemForecast]
function causalSample(w, history, receiver, at, sourceId) {
  if (w.signalPropagation !== "instant-v1") return Combat.retardedSample(history, receiver, at, RULES.lightSpeed);
  const result = SignalHistory.solveInstant(history, receiver, at, { tail: "closed" });
  if (result.kind === "sample") {
    const sample = result.sample;
    return { ...sample,
      ...(sample.side === undefined && sample.team ? { side: sample.team === "friendly" ? "a" : "b" } : {}),
      ...(sample.effects === undefined && sample.deceptionGroups ? {
        effects: sample.deceptionGroups.map(group => ({ ...group, signalTargetId: group.targetId })) } : {}) };
  }
  if (result.kind === "need-history")
    throw Object.assign(new Error("Instant information requires a same-epoch source prefix."),
      { code: "INSTANT_NEED_HISTORY", result, sourceId });
  return null;
}
  const systemApi = { attachSensingSources, ownCargoSlots, standingCueOrders, expandCommandShieldStagger, normalizeCaptainBriefings: Commands.normalizeCaptainBriefings,
  planDoctrineMissions, doctrineOperation, retireDoctrineMissions, planMissionFlight, commitMissionFlight, commitRetirementRecovery,
  validateRestoredMissionFlights, repairMissionReferences, reconcileFlightCapture,
  authoredFlight, validateMissionContinuation, continuingGuidance, resumedInterceptPlan, publicPlanningState, planningProjection, planningEndpoint, rolloutHazard, rehearseClearance,
  DECEPTION_OCCLUSION_POLICY, commandedFuse, interceptAPI, matchLaw, surfaceWaived, releaseWaivedSurfaceProtection, firstSurfaceHit, Spectral, spectralField, spectralRay, runtimeCacheVersion: 1, executionWindowVersion: 1, attachTruthLedger, truthObserver,
  exportRuntime: w => Battle.exportRuntime(w, systemApi),
  exportRuntimeIdle: (w, options) => Battle.exportRuntimeIdle(w, systemApi, options),
  restoreRuntime: (w, checkpoint) => Battle.restoreRuntime(w, systemApi, checkpoint),
  restoreStrikePlans: StrikePlans?.restore,
  trimSystemHistories,
  warmTutorialDrill: w => Battle.warmup(w, systemApi, 8),
  RULES, rulesFor, observationRules, hazardSeed, timeLimitFor, executionEnd, nextPlanningStop, nextPlanningTick, COSTS, SENSOR, Captains, publicRelicSites, flightFields: FLIGHT_FIELDS, ORDINARY_RELIC_HISTORY_POLICY, create, commandLimits, catalog, bodyOrbitDiagnostics, validateBodyOrbits, bodyPose, publicEphemeris, gravity, integrate, initialPlan, validateDeployment, prepareDeployment, deploy,
  moduleCount, mass, driveForce, acceleration, modules, modelBody, navigationUsesContacts, navigation, friendlyStationForce, validateCommands, validateSubmission, validateCommandsAsync, validateSubmissionAsync, applyCommands, applyCommandsAsync, validateReflexSystems, applySystemPatch, validateConcession, concede, observe, preview, previewAsync, ballisticAim, ballisticAimAsync, ballisticAimWork, strikeRouteWork, solveStrikeAsync, advance, projectPatternDraft, previewPatternSlot,
  coordinateSalvo, coordinateSalvoAsync, salvoCoordinateWork, coordinateSquadronSalvo, Squadrons, SquadronSchema: Squadrons.Schema,
  squadronFlightComplete: standingInstanceTerminal, installSquadronFlight,
  record, remember, relicPose, relics, cargoOwner, carriedRelics, carriedRelic, captureSlot, forecastOwnCargo, forecastReceiverEvidence,
  cargoGuidance, receiverCargoFix, assessClearance, scoringStep, capture, moveShips, afterStep, settleStrikePlans, threatPairs, reachable, triangulate, copySurveyState, sense, senseReceiver, deliver, clone,
  reconfigure, dockTargets, dockingStep, acceptPatternRecall, Physical, Topology: boundTopology, topologyHooks,
  activeFlight, flightGoal, flightTarget, strikeContactId, decisionState, decisionPoints, flightFailureKey, sameFlightFailure, batchOwnInterrupts, finishAdvance,
  Space, transitionShip, rememberTranslationDamage, normalizeFlight, stepSize, gatewayForce, publicBodyTarget, publicBeamObstacles, contactClock, frameContactClock, guidanceContacts, strikePhysicsShips,
  receiverCombatContacts, systemPointing, observedFireControl, targetSource, operatorAlarm: (w, alarm) => {
    const sink = operatorAlarmSinks.get(w);
    if (typeof sink === "function") sink(alarm);
  }, };
// Replay observer reads exist only while live replay hooks are installed, exactly
// as on the in-memory instrumented builds; other hosts keep observe()-based frames.
  Object.assign(ctx, sensingApi, navigationApi, validationApi, forecastApi, {
    CaptainOrders, Captains, INSTANT_INFORMATION, MutualAid, PlayState, Skirmish, StrikePlans,
    applySystemPatch, armCaptureApproach, beginCapture, captureApproachWarnings, captureCancelled,
    capturePickupReceipt, captureResetWarnings, captureSlot, captureTaskWarnings, cargoFixUsable,
    carriedRelic, carriedRelics, causalSample, commitMissionFlight, create, damageTranslationDrives, detachLegacyPlanningWorld,
    estimatedPass, explicitCaptureState, extractionResult, finishCapture, firstSurfaceHit,
    forecastReceiverEvidence, friendlyBeamWarnings, gravity, groupModuleMission,
    installedCaptureModule, installedCaptureOrder, integrate, interceptAPI, isObject, knownCombatTarget,
    laneClearanceSummary, looseCargoImpact, matchesExplicitCapture, moveLooseCargo,
    movingWaypointWarnings, normalizeFlight, observationRules, observedFireControl, resolveFlightManeuver,
    operationReadiness, ownCargoSlots, patchSystemOrder, planDoctrineMissions, planMissionFlight,
    prepareCapturePhysical, receiverCargoFix, receiverCombatContacts, reconcileCaptureWarnings,
    record, releaseWaivedSurfaceProtection, relicPose, relics, requireEliminateTarget,
    resumedInterceptPlan, retireFlightResponseMissions, rulesFor, sameCaptureMission, sameMission,
    receiverCaches, setEffectiveFlight, sideCheck, siteReadings, sourceAllocations, stepSize, surfaceStepLimit,
    surfaceWaived, systemApi, targetSource, temporaryCaptureIssue, timeLimitFor, topologyCueNotice,
    topologyHooks, transitionShip, validateEliminateTarget,
    validateStandingMissionPatch, validateSurfaceSetting, validateSystems, validationError,
    weaponEvidence, wrap,
  });
const replayRead = Object.freeze({ contactsFor, observedFix, observedChannel, terminalOutcome, mobileActive, groups, Combat,
  observedContactsFor, contactsOf: Fleet.contactsOf });
Object.defineProperty(systemApi, "__replayRead", { enumerable: true, configurable: true,
  get: () => (hooks.exposeReplayRead || globalThis[Symbol.for("cbeams.liveReplayHooks")]) ? replayRead : undefined,
  // Reconstruction's in-memory instrumentation assigns its own reader.
  set: value => Object.defineProperty(systemApi, "__replayRead",
    { value, writable: true, enumerable: true, configurable: true }) });

  return systemApi;
}
let boundSystemApi = null;
function bindSystem(api) {
  if (!api || typeof api !== "object") throw new TypeError("bindSystem requires a wired system API.");
  boundSystemApi = api;
  return api;
}
function activeSystem() {
  if (!boundSystemApi) {
    throw Object.assign(
      new Error("System API has not been bound by system-model.js; require system-model.js before invoking system-dependent helpers."),
      { code: "SYSTEM_UNBOUND" },
    );
  }
  return boundSystemApi;
}
module.exports = { createSystemCore, bindSystem, activeSystem };
