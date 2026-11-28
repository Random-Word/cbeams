/*
 * Dependency-free bounded training instrument, not a game. Coordinates, seconds,
 * mass and energy use internally consistent illustrative units, not SI calibration.
 * API: createScenario(id, flatOverrides), createPlanScenario(defense, attack, options),
 * createFairScenario(defense, attack, options),
 * runScenario(config),
 * runScenarioAsync(config, {signal,onProgress(fraction),yieldMs}).
 * Immutable result: {scenario,frames,events,observations,diagnostics,summary,limitations}.
 * observations are delivered evidence; diagnostics are offline truth-only errors.
 * frame: {time,t,bodies,contacts,windows,beams}; bodies are developer truth.
 * contacts have generated IDs, never truth IDs; bearing-only contacts have null
 * position. Only delivered immutable local/relayed observations feed fire control.
 * Contact epoch/stateEpoch describe the projected state; measurementEpoch and
 * measurement retain the original last-admitted observation's identity and clocks.
 * PRESETS/DEFAULTS/PARAMETER_SCHEMA describe supported flat configuration keys.
 * Plan studies export PLAN_CONTRACT/MODULE_CATALOG; resourceLedger uses actual
 * installed points. missions/noDefenseValidity/bodyOutcomes are offline audits,
 * not private evidence packets. contactAllocations record contact-only decisions.
 */
(function (root, factory) {
  "use strict";
  const node = typeof module === "object" && module.exports;
  const api = factory(node ? require("./module-physics.js") : root.ModulePhysics,
    node ? require("./contact-targeting.js") : root.ContactTargeting,
    node ? require("./ordinary-rules.js") : root.CbeamsOrdinaryRules,
    node ? require("./orbital-kinematics.js") : root.CbeamsOrbitalKinematics,
    node ? require("./spectral-law.js") : root.SpectralLaw,
    node ? require("./fair-combat.js") : root.FairCombat,
    node ? require("./signal-strategy.js") : root.SignalStrategy,
    node ? require("./ordinary-history.js") : root.OrdinaryHistory,
    node ? require("./fleet-contact-bubbles.js") : root.FleetContactBubbles,
    node ? require("./combat-checkpoint.js") : null,
    node ? require("./dev-flags.cjs") : null,
    node ? require("./combat-passive.js") : root.CombatPassive,
    node ? require("./combat-fire-control.js") : root.CombatFireControl,
    node ? require("./combat-validation.js") : root.CombatValidation,
    node ? require("./combat-helpers.js") : root.CombatHelpers);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CombatModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Physical, Targeting, OrdinaryRules, Kinematics, SpectralLawMod, FairCombatMod, SignalStrategyMod, OrdinaryHistoryMod, FleetContactBubblesMod, CombatCheckpointMod, DevFlagsMod, CombatPassiveMod, CombatFireControlMod, CombatValidationMod, CombatHelpersMod) {
  "use strict";
  // Spectral sensing is enabled by the run config, not the host default.
  // (`module` is shadowed by a local fixture helper in this factory.)
  const spectralLawApi = () => globalThis.SpectralLaw || SpectralLawMod || null;
  const {
    TAU,
    FIRE_POLICIES,
    ATTACK_BUDGET,
    MODULE_CATALOG,
    FAIR_MODULE_PHYSICS,
    driveRatedForce,
    PLAN_CONTRACT,
    LIMITS,
    DEFAULTS,
    PRESETS,
    experimentDefaults,
    PARAMETER_SCHEMA,
    LIMITATIONS,
    developmentMetrics,
    clone,
    deepEqual,
    quoteText,
    developmentChecks,
    certifyPublication,
    freeze,
    copyPublication,
    contactEstimators,
    settlementFrames,
    liveReplay,
    replayClone,
    INCIDENCE_BEARING_SIGMA,
    contactEstimateBase,
    retainContactEstimate,
    contactEstimator,
    frameSettlement,
    materializeFrame,
    publishScopedFrameContacts,
    frameContactView,
    frameOwnerContacts,
    sharedFrameContacts,
    lastFrameContacts,
    wrapAngle,
    clamp,
    POWER_NOISE_DB,
    powerNoiseFactor,
    rng,
    seedHash,
    uniformRng,
    expectedCommitment,
    threatUtility,
    allocationProbabilities,
    gravityAcceleration,
    limitSpeed,
    integrateStep,
    sweptCircle,
    collisionOrder,
    sampleHistory,
    sampleHistoryValue,
    retardedSample,
    activeGeometry,
    beamRadius,
    predictIntercept,
    contactCapacityComposition,
    contactCapacityAlarm,
    contactCapacityError,
    createRunners,
  } = CombatHelpersMod;
  const {
    gravityJacobian, matrix, transpose, multiply, addMatrix, axisSigma,
    solveBearingNormal, fitPassiveBearings, passiveCrossFixes, publishPassiveFixes,
    appendPassiveRay, PASSIVE_CROSS_FIX, PASSIVE_RESOLUTION, BEARING_ASSOCIATION, TRACK_COALESCENCE,
    acceptedMeasurement, allocateContactId, associateBearingScan, associateScanReturns,
    associationForecastReach, associationGate, coalesceTrackPicture, coalesceTracks, coalescenceReach,
    contactEvidenceEpoch, contactExpired, contactIsTarget, contactMatchesId, contactOrigins, contactSource,
    estimateTrack, evidenceIds, evidenceStates, firstContactById, fleetContactAddress,
    indexEvidence, indistinguishableTracks, insertEvidence, invalidateDeliveredContacts,
    mergeDeliveredContacts, pointingSolution, propagateTrack, propagateTrackInto,
    rangedFreshTracks, replayCache, resolveDeliveredContact, trackDistance2, trackEvidenceOrder,
    trackScratch, updateBearingRate, updateTrack,
    normalizedInnovation, fixCovariance, epochSeparated, velocityInitiated,
    crossSourceDisagreement, crossSourceGate, replayedSuffixGate, sourceHandoff,
  } = CombatPassiveMod.create({ DEFAULTS, FAIR_MODULE_PHYSICS, spectralLawApi, wrapAngle, Targeting, Physical });
  const {
    outsideFriendlyBeamEnvelope, friendlyFireNavigation, withFriendlyFireNavigation,
    friendlyBeamObstructions, friendlyBeamDiagnostic, laserSolutionOcclusion, laserInterposer,
    laserTargetPolicy, beamCaptureFraction, shieldDeflection, apparentExtentMeasurement,
    activeCovariance, activeAngularCurvature, activeAngularCovariance, activePositionMeasurement,
    predictOrbitalIntercept, earliestLaserReach, unreachableRange,
    laserAimCandidates, laserEvidenceSolution,
  } = CombatFireControlMod.create({
    DEFAULTS, TAU, activeGeometry, beamRadius, clamp, integrateStep, predictIntercept,
    sweptCircle, wrapAngle, Physical, Targeting,
    matrix, contactEvidenceEpoch, contactMatchesId, contactSource, indistinguishableTracks,
    propagateTrack, propagateTrackInto, trackScratch,
  });
  const {
    module, ship, plannedCourse, burnForce, advanceProgram, experimentBodies,
    createScenario, pointLedger, validatePlanVehicle, solvePlanMission, auditPlanApproaches,
    createPlanScenario, createFairScenario, validateConfig, validateSchedule,
    taskGroupAssignmentIssue, validateTaskGroups, shieldRaisedAt, validateOrders,
    dutyOn, scheduleOn, sensorResponse, homingSensorResponse,
    moduleInventory, taskGroups, groupStrength, fairHelpers,
    checkpointConfigEqual, withoutEntryHistories, factorEntryHistories,
  } = CombatValidationMod.create({
    ATTACK_BUDGET, DEFAULTS, FAIR_MODULE_PHYSICS, FIRE_POLICIES, LIMITS, MODULE_CATALOG,
    PLAN_CONTRACT, PRESETS, TAU, clamp, clone, experimentDefaults, integrateStep, limitSpeed,
    quoteText, rng, spectralLawApi, sweptCircle, wrapAngle,
    Physical, FairCombatMod, OrdinaryRules, SignalStrategyMod,
  });
  function *core(input, runtime = {}) {
    const moduleHistoryStore = globalThis.OrdinaryHistory || OrdinaryHistoryMod || null;
    let emptyModuleTasks = Object.freeze([]);
    // Interned receiver aperture IDs are checkpointed so resumed and continued worlds retain identical aliasing.
    let measurementApertures = [];
    const restoring = !!runtime.restoreCheckpoint;
    let c = clone(input); validateConfig(c);
    const law = OrdinaryRules.forVersion(c.rulesVersion) ?? OrdinaryRules.legacy;
    const physicalProximity = law.warheadProximityPolicy === "physical-hull-v1";
    if (c.moduleGroups && !moduleHistoryStore) throw new Error("Module sensing requires ordinary-history.js before combat-model.js.");
    const exactAllies = c.fairMode && c.rulesVersion >= 19;
    const bubbleRules = c.fairMode && c.rulesVersion >= 20;
    const Bubbles = globalThis.FleetContactBubbles || FleetContactBubblesMod || null;
    let contactBubbles = bubbleRules ? Bubbles.copy(c.contactBubbles || Bubbles.create()) : null;
    const navigationCaches = new WeakMap();
    const study = !runtime.continuous, publishDiagnostics = study || runtime.publishDiagnostics !== false;
    let noise = rng(c.seed), bodies = clone(c.bodies), events = [], frames = [], pulses = [], pending = [];
    let observations = publishDiagnostics ? [] : null, diagnostics = study ? [] : null;
    let trackEvaluations = publishDiagnostics ? [] : null, shotEvaluations = publishDiagnostics ? [] : null, recentBlasts = [];
    let contactAllocations = publishDiagnostics ? [] : null, contactShotEnergy = publishDiagnostics ? [] : null;
    let histories = new Map(), observers = new Map(), pendingNavigation = [];
    const bubbleAdapter = bubbleRules ? {
        make: () => ({ contacts: [], seen: new Map(), trackCoalescence: [] }),
        merge: pictures => {
          if (pictures.length === 1) return pictures[0];
          const aliases = {}, contacts = Bubbles.unionContacts(pictures.map(p => p.contacts), aliases);
          const seen = new Map();
          for (const p of pictures) for (const [id, epoch] of p.seen) if (!seen.has(id)) seen.set(id, epoch);
          return { contacts, seen, trackCoalescence: pictures.flatMap(p => p.trackCoalescence || []), mergePending: true };
        },
        bind: (body, picture) => {
          const obs = observers.get(body.id);
          if (!obs) return;
          obs.contacts = picture.contacts; obs.seen = picture.seen; obs.trackCoalescence = picture.trackCoalescence;
          invalidateContactRead(obs);
        },
    } : null;
    function settleBubblePictures(at) {
      if (!bubbleRules) return;
      const previous = contactBubbles.groups;
      Bubbles.settle(contactBubbles, bodies, at + (c.bubbleEpoch || 0), bubbleAdapter);
      if (previous !== contactBubbles.groups) for (const group of contactBubbles.groups) {
        const picture = group.picture;
        if (!picture.mergePending) continue;
        delete picture.mergePending;
        const receiver = bodies.find(b => b.id === contactBubbles.ids[group.root]), obs = observers.get(receiver.id);
        picture.trackCoalescence = coalesceTracks(picture.contacts, at, picture.trackCoalescence,
          q => q.covariance ? propagateTrack(q, at, c.mu, c.assumedAcceleration, c.trackerMode) : q, true,
          (q, epoch) => coalescenceReach(q, epoch, c.mu, c.assumedAcceleration, c.trackerMode)).pairs;
        if (obs) publishPassiveFixes(obs, receiver, at, c, passivePublisher);
        for (const i of group.members) {
          const member = observers.get(contactBubbles.ids[i]);
          if (member) { member.trackCoalescence = picture.trackCoalescence; invalidateContactRead(member); }
        }
      }
    }
    function retireBubbleContacts(at) {
      for (const group of contactBubbles.groups) {
        const contacts = group.picture.contacts;
        let retained = 0, changed = false;
        for (const q of contacts) {
          let retire = !!q.mergedInto;
          if (!retire && contactExpired(q, at)) {
            retire = !group.members.some(i => {
              const body = bodyIndex.get(contactBubbles.ids[i]), orders = body.orders;
              if (runtime.retainContact?.(body, q)) return true;
              if (orders?.navigation?.targetId && contactMatchesId(q, orders.navigation.targetId)) return true;
              for (const m of body.modules || []) {
                const mission = m.mission || orders?.[m.type];
                if (m.hp > 0 && mission?.targetId && contactMatchesId(q, mission.targetId)) return true;
              }
              return false;
            });
          }
          if (retire) changed = true;
          else contacts[retained++] = q;
        }
        if (!changed) continue;
        contacts.length = retained;
        for (const i of group.members) invalidateContactRead(observers.get(contactBubbles.ids[i]));
      }
    }
    let observationOriginIds = bubbleRules ? contactBubbles.ids : (c.observationOriginIds || c.bodies.map(b => b.id).sort()).slice();
    let observationOrigins = bubbleRules ? contactBubbles : { ids: observationOriginIds };
    const originSide = id => { const body = indexedBodies().get(id); return body && Bubbles.side(body); };
    function newBubbleObservation(obs) {
      const id = decodeURIComponent(obs.contactNamespace);
      let i = observationOriginIds.indexOf(id);
      if (i < 0) { i = observationOriginIds.length; observationOriginIds.push(id); }
      const sequence = Math.max(obs.localObservationCounter, bubbleRules ? contactBubbles.sequences[i] || 0 : 0) + 1;
      obs.localObservationCounter = sequence;
      if (bubbleRules) contactBubbles.sequences[i] = sequence;
      // The receiver frontier persists across both integrators.
      return Bubbles.originWord(observationOrigins, i, originSide) * 4294967296 + 2 * sequence;
    }
    function hullContact(q, body, at) {
      if (!bubbleRules) return q;
      return { ...q, ownerId: body.id };
    }
    let { histories: moduleHistories, trajectories: moduleTrajectories } = moduleHistoryStore && !restoring ?
      runtime.continuous ? factorEntryHistories(moduleHistoryStore, runtime) : moduleHistoryStore.factorModules(c.moduleHistories || {}) :
      { histories: new Map(), trajectories: new Map() };
    let trajectoryMembers = new Map();
    const receiverGeometry = new WeakMap();
    let geometryRevision = 0;
    const moduleRays = Physical.createRayScratch();
    const spectralRay = { band: 0, bandPower: 0, extra: null, extraScale: 0 };
    const moduleArrivals = { length: 0, capacity: 64, states: [], poses: [], effects: [],
      range: new Float64Array(64), bearing: new Float64Array(64), jamShare: new Float64Array(64) };
    function appendModuleArrival(state, pose, range, bearing, receiver) {
      const a = moduleArrivals;
      if (a.length === a.capacity) {
        a.capacity *= 2;
        for (const key of ["range", "bearing", "jamShare"]) {
          const grown = new Float64Array(a.capacity); grown.set(a[key]); a[key] = grown;
        }
      }
      const i = a.length++;
      a.states[i] = state; a.poses[i] = pose; a.range[i] = range; a.bearing[i] = bearing;
      a.effects[i] = state.deceptionGroups?.length ? state.deceptionGroups.filter(g => g.count > 0 &&
        Math.abs(wrapAngle(Math.atan2(receiver.y - pose.y, receiver.x - pose.x) - g.heading)) <= g.width / 2) : emptyModuleTasks;
    }
    function indexModuleTrajectories() {
      trajectoryMembers = new Map();
      for (const [id, history] of moduleHistories) for (const span of history.entries()) {
        let members = trajectoryMembers.get(span.trajectory);
        if (!members) trajectoryMembers.set(span.trajectory, members = new Map());
        members.set(id, history);
      }
    }
    if (moduleHistoryStore) indexModuleTrajectories();
    let footprints = new Map(); const ownModuleHealth = new WeakMap();
    let emissionEvents = clone(c.emissionEvents || []);
    const guidanceController = c.fairMode ? runtime.guidanceController || fairHelpers().commandFor : null;
    if (c.fairMode && typeof guidanceController !== "function") throw new Error("Fair mode requires a pure guidance controller.");
    const declaredFleet = !c.fairMode && c.mission && c.bodies.find(b => b.id === c.mission.targetId);
    let missionEphemeris = declaredFleet ? { ...clone(declaredFleet), epoch: 0,
      mass: declaredFleet.hullMass + declaredFleet.modules.reduce((sum, m) => sum + m.mass, 0) } : null;
    // This instrument declares friendly initial coasting orbits, not live remote
    // poses, health, or future burn schedules. Unknown friendly maneuvers require
    // a separate authenticated navigation/uncertainty model.
    let friendlyEphemerides = c.fairMode ? [] : c.bodies.filter(b => b.team === "friendly").map(b => ({
      id: b.id, x: b.x, y: b.y, vx: b.vx, vy: b.vy, radius: b.radius, epoch: 0,
    }));
    let contactCounter = 0, pulseCounter = 0, observationCounter = 0, time = 0, nextFrame = 0, segment = null, ablationRevision = 0;
    // Rules v18 spectral signatures are implemented only by the module lane.
    const Spectral = c.spectralLaw ? spectralLawApi() : null;
    // Rules v20 resolution-limited passive pictures (spec #passive-resolution).
    const passiveResolutionRules = !!Spectral && c.rulesVersion >= 20;
    if (c.spectralLaw && !Spectral) throw new Error("Rules v18 sensing requires spectral-law.js to be loaded before combat-model.js.");
    const bodyIndex = new Map();
    const pointingPrediction = trackScratch(), associationPrediction = trackScratch(),
      replayPrediction = trackScratch(), activePropagation = trackScratch(), activePredictions = [];
    let activePredictionCursor = 0;
    function indexedBodies(force = false) {
      if (force || bodyIndex.size !== bodies.length) {
        bodyIndex.clear();
        for (const body of bodies) bodyIndex.set(body.id, body);
      }
      return bodyIndex;
    }
    function queueArray(kind) {
      return kind === "report" ? pending : kind === "navigation" ? pendingNavigation : pendingCoordination;
    }
    let deliveryCohorts = null;
    function enqueue(kind, message) {
      queueArray(kind).push(message);
      if (kind === "report" && deliveryCohorts) deliveryBucket(message, true).push(message);
    }
    function causalSample(history, receiver, at, speed) {
      if (c.signalPropagation === "instant-v1") {
        const point = sampleHistory(history, at);
        return point && (point.layer ?? 0) === (receiver.layer ?? 0) ? { ...point, epoch: at, delay: 0, residual: 0 } : null;
      }
      return retardedSample(history, receiver, at, speed);
    }
    function informationSample(history, receiver, at, speed) {
      return c.signalPropagation === "instant-v1" ? causalSample(history, receiver, at, speed) :
        retardedSample(history, receiver, at, speed);
    }
    function appendPoint(history, point) {
      try {
        // A pointing-only publication can revisit an already covered lattice
        // epoch without moving the hull. Its emissions live in module spans.
        if (history.hullHistory && point.time < history.timeAt(-1) && history.samePose(point)) return;
        if (history.hullHistory && history.sameKinematics(point)) history.replaceTail(point);
        else if (history.append) history.append(point); else history.push(point);
      } catch (error) {
        const previous = history.at(-1);
        let sourceId = null;
        for (const [id, owned] of histories) if (owned === history) { sourceId = id; break; }
        const adjacent = [history.at(-2), previous, point].filter(Boolean).map(sample =>
          ({ time: sample.time, layer: sample.layer ?? 0, segment: sample.segment ?? 0 }));
        Object.defineProperty(error, "operatorContext", { enumerable: false, value: {
          v: 1, producer: "combat.appendPoint", sourceId, at: point.time, adjacent,
          displacement: previous ? { x: point.x - previous.x, y: point.y - previous.y,
            distance: Math.hypot(point.x - previous.x, point.y - previous.y) } : null,
          velocityDifference: previous ? { x: point.vx - previous.vx, y: point.vy - previous.vy } : null,
        } });
        throw error;
      }
    }
    function projectedContact(contact, id, at) {
      if (contact._publicationSource)
        contact = { ...contact._publicationSource };
      const raw = contact._measurement ||
        contact._evidence?.find(message => message.observationId === contact.observationId) ||
        (contact.kind === "bearing" ? contact : null);
      if (!raw) throw Object.assign(new Error("A contact cannot infer missing measurement provenance from its projected state."),
        { code: "MEASUREMENT_PROVENANCE", receiverId: id, contactId: contact.id });
      const measurement = acceptedMeasurement(raw, raw.acceptedAt ?? contact.deliveredAt);
      const evidence = contact._evidence || [measurement];
      const evidenceIds = [...new Set(evidence.slice(-32).map(message => message.observationId).filter(Boolean))];
      const evidenceCount = contact.kind === "track" ? contact.observations : evidence.length;
      const copied = { ...contact, ownerId: id, receiverId: id,
        ...(measurement.originReceiverId && measurement.originReceiverId !== id ?
          { originReceiverId: measurement.originReceiverId } : {}),
        measurement, measurementEpoch: measurement.epoch, observationId: measurement.observationId,
        ...(contact._measurementRangeObservationId === measurement.observationId &&
          Number.isFinite(contact._measurementRangeEstimateKm) ?
          { measurementRangeEstimateKm: contact._measurementRangeEstimateKm } : {}),
        stale: at - contact.deliveredAt > 10, reportAge: at - contact.receivedAt,
        evidenceIds, evidenceIdsOmitted: Math.max(0, evidenceCount - evidenceIds.length) };
      const age = at - contact.epoch;
      if (contact.kind === "track") {
        if (contact.covariance) Object.assign(copied, propagateTrack(contact, at, c.mu, c.assumedAcceleration, c.trackerMode));
        else Object.assign(copied, { x: contact.x + contact.vx * age, y: contact.y + contact.vy * age,
          epoch: at, positionSigma: Math.hypot(contact.positionSigma, contact.velocitySigma * age,
            c.assumedAcceleration * age ** 2 / 2) });
      }
      delete copied._anchor; delete copied._evidence; delete copied._measurement; delete copied._coalescenceEvidence;
      delete copied._measurementRangeObservationId; delete copied._measurementRangeEstimateKm;
      delete copied._numericModules; delete copied._numericMeasurement; delete copied._numericProvenance;
      delete copied._numericEvidenceIds;
      delete copied._passiveRays; delete copied._crossFix; delete copied._passiveEstimator;
      delete copied._passiveSchedule; delete copied._passiveSeen;
      delete copied._estimateBase;
      if (!copied.provenance && contact._publicationProvenance?.observationId === contact.observationId)
        copied.provenance = contact._publicationProvenance.value;
      delete copied._publicationProvenance;
      copied.stateEpoch = copied.epoch;
      copied.pos = contact.kind === "track" ? [copied.x, copied.y] : null;
      copied.vel = [copied.vx, copied.vy];
      copied.sigmaM = copied.positionSigma;
      copied.state = contact.kind === "bearing" ? "detected" : contact.observations >= 3 ? "locked" : "tracked";
      copied.source = contact.channel;
      contactEstimators.set(copied, contact);
      return copied;
    }
    const summary = study ? { outcome: "", survived: true, shots: 0, hits: 0, misses: 0, neutralizedMissiles: 0, detonations: 0, shipsLost: 0, deflectedEnergy: 0, damageEnergy: 0, detections: 0, tracksCreated: 0, rejectedRanges: 0, penetrations: 0, energyJ: 0, kills: 0, firstDetectT: null, firstTrackT: null, firstFireT: null } : null;
    if (study) Object.assign(summary, { budgetLedger: clone(c.budgetLedger || []), mission: clone(c.mission || null), noDefenseImpact: c.mission ? c.mission.noDefenseImpact : null,
      centralCrashes: 0, centralWarheadCrashes: 0, laserNeutralizations: 0, courseMiss: 0, reportsSent: 0, reportsDelivered: 0, lateReports: 0,
      maneuverImpulse: 0, maneuverDeltaV: 0, maneuverBurnTime: 0, peakManeuverForce: 0, peakManeuverAcceleration: 0, maneuverFuel: null,
      burnSchedule: bodies.filter(b => b.team === "enemy").flatMap(b => (b.burns || []).map(burn => ({ bodyId: b.id, ...burn }))),
      trackRMS: null, shotPredictionRMS: null, contactAllocations, contactShotEnergy,
      fireInhibitions: 0, beamEnergyCaptured: 0, beamEnergyEscaped: 0, beamEnergyDiscarded: 0,
      guidanceCommands: 0, payloadLaunches: 0, teamMetrics: {
        friendly: { shots: 0, energy: 0, hullsLost: 0, warheadsNeutralized: 0, detonations: 0 },
        enemy: { shots: 0, energy: 0, hullsLost: 0, warheadsNeutralized: 0, detonations: 0 },
      },
      reportLatency: { count: 0, mean: 0, max: 0 } });
    if (study && c.planStudy) Object.assign(summary, {
      planStudy: clone(c.planStudy), resourceLedger: clone(c.resourceLedger), missions: clone(c.missions),
      bodyOutcomes: [],
      noDefenseValidity: { feasible: c.missions.every(m => m.feasible), approachViable: c.missions.every(m => m.approachViable),
        plannedArmedImpacts: c.missions.filter(m => m.noDefenseImpact).length, vehicleCount: c.missions.length,
        emptyAttack: !c.missions.length, method: "Independent no-fire swept-course audit against declared friendly orbital trajectories; blast interactions are evaluated by runScenario with noDefense=true." },
    });
    const truthPulses = new WeakMap();
    const truthEnabled = () => runtime.onTruthEvent && (!runtime.truthEnabled || runtime.truthEnabled());
    function finishTruthPulse(pulse, at) {
      const diagnostic = truthPulses.get(pulse);
      if (!diagnostic) return;
      truthPulses.delete(pulse);
      try { runtime.onTruthEvent("pulse-resolved", diagnostic.stoppedAt ?? at, { ...diagnostic,
        pulseId: pulse.id, missDistance: Number.isFinite(diagnostic.minDistance) ? diagnostic.minDistance : null,
        coverage: "closest centerline pass within physical linear spans and beam range; diagnostic aim association" }, bodies); } catch {}
    }
    function truthDetails(details, t) {
      const body = details.bodyId && bodyIndex.get(details.bodyId), a = body && segment?.old.get(body.id), z = body && segment?.end.get(body.id);
      if (!a || !z) return details;
      const fraction = segment.dt > 0 ? clamp((t - segment.start) / segment.dt, 0, 1) : 0;
      return { ...details, targetPose: Object.fromEntries(["x", "y", "vx", "vy"].map(k => [k, a[k] + (z[k] - a[k]) * fraction])) };
    }
    function event(type, t, details = {}) {
      if (truthEnabled() && ["fire", "hit", "beam-tail", "miss", "shield", "damage", "module-destroyed", "kill",
        "blast", "proximity-trigger", "beam-occulted", "surface-absorbed", "translation", "drive-burnout",
        "fire-withheld", "fire-inhibited", "pulse-resolved"].includes(type)) {
        try { runtime.onTruthEvent(type, t, truthDetails(details, t), bodies); } catch {}
      }
      // Continuous runs drain diagnostics between integration steps, not orders.
      // A legal order can produce more than a finite scenario's entire event cap.
      if (!runtime.continuous && events.length >= LIMITS.maxEvents) throw new Error("Event safety limit exceeded.");
      if (runtime.continuous && runtime.eventTypes && !runtime.eventTypes.has(type) && type !== "blast") return;
      const entry = { type, time: t, t, ...details, actor: details.actorId, target: details.bodyId || details.contactId, detail: details };
      if (!runtime.eventTypes || runtime.eventTypes.has(type)) events.push(entry);
      if (runtime.continuous && type === "blast") recentBlasts.push(entry);
    }
    if (study && c.fairMode) { summary.fairStudy = clone(c.fairStudy); summary.resourceLedger = clone(c.resourceLedger); }
    function has(b, type) { return b.modules.some(m => m.type === type && !m.payloadId && m.hp > 0); }
    function rememberHealth(b) {
      if (c.moduleGroups) ownModuleHealth.set(b, freeze(b.modules.map(m => ({ id: m.id, hp: m.hp }))));
    }
    function refreshGeometry(b) {
      const previousMass = b.mass, previousRadius = b.radius;
      if (c.moduleGroups) {
        b.hullMass = Physical.structureMass(b.modules);
        b.radius = Physical.radius(b.modules);
        b.signature = Physical.signature(b.modules);
      } else {
        const footprint = footprints.get(b.id), live = b.modules.filter(m => !m.payloadId && m.hp > 0).length;
        const fraction = footprint.count ? live / footprint.count : 0;
        const visible = footprint.geometryCount ? b.modules.filter(m => m.type !== "hull" && m.hp > 0).length / footprint.geometryCount : 0;
        b.hullMass = footprint.mass * fraction;
        b.radius = footprint.radius * Math.sqrt(visible);
        b.signature = footprint.signature * visible;
      }
      b.mass = b.hullMass + b.modules.reduce((n, m) => n + (m.hp > 0 ? m.mass : 0), 0);
      // Stored payload hull markers have no HP. Their paid structure ablates
      // with their own hardware, not with the carrier's independent inventory.
      for (const hull of b.modules.filter(m => m.payloadId && m.type === "hull")) {
        const hardware = b.modules.filter(m => m.payloadId === hull.payloadId && m.type !== "hull");
        const fraction = hardware.length ? hardware.filter(m => m.hp > 0).length / hardware.length : 0;
        b.mass += hull.mass * fraction;
      }
      rememberHealth(b);
      if (previousMass !== b.mass || previousRadius !== b.radius) ablationRevision++;
    }
    // Every same-team hull relays its own source-frame bearings, so a
    // receiver legitimately holds about one live hypothesis per
    // (relaying source, opposing body) pair. Allow two per pair for one
    // superseded/transient/decoy hypothesis inside the live window; the
    // limit stays finite because bodies are bounded.
    function contactCapacity(receiver) {
      let own = 0, opposing = 0;
      for (const b of bodies) if (b.team === receiver?.team) own++; else opposing++;
      return Math.max(LIMITS.maxContacts, LIMITS.contactsPerSourceTarget * own * opposing);
    }
    // Each report is relayed once per same-team receiver. One in-flight burst
    // holds at most a scout bearing and a targeter track per scatterer on
    // every ordered (source, receiver) relay path, so the queue limit follows
    // the engagement's bounded composition rather than a six-hull fleet.
    let pendingCapacityCache = null, capacityAlarms = new Map();
    function pendingCapacity() {
      if (pendingCapacityCache?.bodies === bodies.length) return pendingCapacityCache.limit;
      const teams = new Map();
      for (const b of bodies) teams.set(b.team, (teams.get(b.team) || 0) + 1);
      let paths = 0;
      for (const n of teams.values()) paths += n * (n - 1);
      const limit = Math.max(LIMITS.maxPending, LIMITS.pendingPerRelayPathBody * paths * bodies.length);
      pendingCapacityCache = { bodies: bodies.length, limit };
      return limit;
    }
    function checkContactCapacity(obs, t, receiver) {
      // Retained historical evidence is not the finite scenario's live-contact
      // budget. Keep it intact for stale targeting and later reassociation.
      const live = obs.contacts.filter(q => !q.mergedInto &&
        (!(runtime.continuous && runtime.retainContacts) || t - q.deliveredAt <= 10)).length;
      const limit = contactCapacity(receiver);
      if (live >= limit || capacityAlarms.has(receiver?.id ?? null)) contactCapacityAlarm(capacityAlarms,
        runtime.onOperatorAlarm, receiver, obs, t, live, limit, runtime.continuous && runtime.retainContacts);
    }
    const pointingScratch = {}, nativeContactViews = new WeakMap(), noContacts = [];
    function pointingState(contact, at) {
      return propagateTrackInto(contact, at, pointingPrediction, c.mu, c.assumedAcceleration, c.trackerMode);
    }
    function resolvedPointing(body, obs, part) {
      const local = part.mode === "fixed" || part.mode === "off" ? noContacts :
        fireControlContacts(body, obs, time, part.mode === "auto" && !part.targetId);
      return pointingSolution(body, part, local, time, obs?.friendlyNavigation,
        runtime.pointingTarget, pointingScratch, pointingState);
    }
    function pointing(body, obs, part) {
      return resolvedPointing(body, obs, part).heading;
    }
    function pointingWidth(body, obs, part) {
      return resolvedPointing(body, obs, part).width;
    }
    const contactReadRevisions = new WeakMap();
    function invalidateContactRead(obs) {
      if (obs) invalidateDeliveredContacts(obs.contacts);
      const state = obs && contactReadRevisions.get(bubbleRules ? obs.contacts : obs);
      if (state) state.revision++;
    }
    function fireControlContacts(body, obs, at, firstTrack = false) {
      if (!obs) return runtime.deliveredContacts ? runtime.deliveredContacts(body, noContacts, at) : noContacts;
      const native = observers.get(body.id), owner = bubbleRules ? obs.contacts :
        native?.contacts === obs.contacts ? native : obs;
      if (!contactReadRevisions.has(owner)) contactReadRevisions.set(owner, { revision: 0 });
      const revision = contactReadRevisions.get(owner);
      if (runtime.deliveredContacts) return runtime.deliveredContacts(body, obs.contacts, at, revision, firstTrack);
      if (!bubbleRules) return obs.contacts;
      const receiver = native || obs;
      let views = nativeContactViews.get(receiver);
      if (!views || views.source !== obs.contacts || views.revision !== revision.revision) {
        views = { source: obs.contacts, revision: revision.revision, contacts: obs.contacts.map(q =>
          (q.ownerId ?? q.observerId) === body.id ? q : { ...q, ownerId: body.id, observerId: body.id,
            origin: q.origin || { observerId: q.ownerId ?? q.observerId, trackId: q.id } }) };
        nativeContactViews.set(receiver, views);
      }
      return views.contacts;
    }
    function inheritReceiverContact(contact, receiverId) {
      const copy = clone(contact);
      copy.observerId = receiverId;
      if (contact.ownerId !== undefined) copy.ownerId = receiverId;
      copy.origin = contact.origin || { observerId: contact.ownerId ?? contact.observerId, trackId: contact.id };
      if (contact.lineage) copy.lineage = contact.lineage;
      return copy;
    }
    function deceptionTasks(body, t) {
      return taskGroups(body, "deceiver").map(g => {
        const obs = observers.get(body.id);
        const solved = !body.orders && body.deceptionHeading !== undefined && body.deceptionWidth !== undefined ? null :
          resolvedPointing(body, obs, g);
        return { id: g.id,
          heading: !body.orders && body.deceptionHeading === undefined ? c.deceptionHeading : solved ? solved.heading : g.heading,
          width: !body.orders && body.deceptionWidth === undefined ? c.deceptionWidth : solved ? solved.width : g.width,
          effect: !body.orders && body.deceptionMode === undefined ? c.deceptionMode : g.effect,
        targetId: g.signalTargetId === "self" ? body.id : g.signalTargetId,
        count: body.alive && scheduleOn(g.schedule, t) ? groupStrength(body, g) : 0,
        ...(Spectral && g.concealBands ? { concealBands: g.concealBands } : {}),
        ...(Spectral && g.projectBands ? { projectBands: g.projectBands } : {}),
        ...(Spectral && law.spectralLaw.automaticAllocation && g.allocation !== undefined ? { allocation: g.allocation } : {}) };
      });
    }
    function historic(b, t) {
      const effects = deceptionTasks(b, t);
      return { time: t, layer: b.layer ?? 0, segment: (b.layerSegment ?? 0) + (b.historySegment ?? 0), x: b.x, y: b.y, vx: b.vx, vy: b.vy, alive: b.alive,
        signature: b.signature, radius: b.radius,
        drive: has(b, "drive"), ...driveEmission(b, t),
        deceiver: has(b, "deceiver"), shieldOn: has(b, "shield") && shieldRaisedAt(b, t, "signature"),
        shieldHeading: b.shield ? b.shield.heading : b.shieldHeading || 0,
        shieldWidth: b.shield ? b.shield.width : c.shieldWidth,
        sensorOn: has(b, "sensor") && taskGroups(b, "sensor").some(g => g.mode !== "off"),
        deceptionGroups: effects,
        deceptionHeading: b.deceptionHeading, deceptionWidth: b.deceptionWidth,
        deceptionMode: b.deceptionMode, deceptionTargetId: b.deceptionTargetId,
        sensorCount: b.modules.filter(m => m.type === "sensor" && !m.payloadId && m.hp > 0).length,
        navigationAccelerationBound: b.mass > 0 ? Physical.driveForceLimit(b.modules.filter(m => m.type === "drive" && !m.payloadId && m.hp > 0).length,
          b.controlEmergency === true) / b.mass : 0 };
    }
    // Drive brightness scales with produced thrust: driveLevel is actual force
    // per live drive over rated force (1.5 at full emergency power). Scripted
    // study burns bypass drive ratings and keep their on/off level of 1.
    function driveEmission(b, t) {
      if (!b.alive || !has(b, "drive")) return { driveOn: false, driveLevel: 0 };
      const force = burnForce(b, t, c), magnitude = Math.hypot(force.x, force.y);
      const level = !(magnitude > 0) ? 0 : b.fairControlled ?
        Physical.driveThrottle(magnitude, b.modules.filter(m => m.type === "drive" && !m.payloadId && m.hp > 0).length) : 1;
      return { driveOn: level > 0, driveLevel: level };
    }
    function recordChange(b, t) {
      if (!segment) return;
      const a = segment.old.get(b.id), z = segment.end.get(b.id),
        f = segment.dt > 0 ? clamp((t - segment.start) / segment.dt, 0, 1) : 0;
      const state = historic(b, t);
      for (const key of ["x", "y", "vx", "vy"]) state[key] = a[key] + (z[key] - a[key]) * f;
      appendPoint(histories.get(b.id), state);
      recordModules(t, b, state);
    }
    function rechargeShield(b, t) {
      if (c.moduleGroups) {
        for (const m of b.modules.filter(m => m.type === "shield")) {
          const elapsed = Math.max(0, t - Math.max(m.shieldUpdatedAt ?? t, (m.lastHit ?? -1e9) + c.shieldCooldown));
          if (m.hp > 0) m.shieldCharge = Math.min(c.shieldCapacity, (m.shieldCharge || 0) + elapsed * c.shieldRecharge);
          m.shieldUpdatedAt = t;
        }
        if (b.shield) b.shield.capacity = Physical.bank(b.modules, "shield", "shieldCharge");
        return;
      }
      if (!b.shield) return;
      const s = b.shield;
      if (b.alive && has(b, "shield")) {
        const count = b.modules.filter(m => m.type === "shield" && !m.payloadId && m.hp > 0).length;
        s.maxCapacity = c.shieldCapacity * count;
        const elapsed = Math.max(0, t - Math.max(s.lastUpdate, s.lastHit + c.shieldCooldown));
        s.capacity = Math.min(s.maxCapacity, s.capacity + elapsed * c.shieldRecharge * count);
      }
      s.lastUpdate = t;
    }
    function initializeBody(b, t = 0) {
      if (c.fairMode) {
        if (!b.controller && c.guidancePolicies && c.guidancePolicies[b.id]) {
          const policy = c.guidancePolicies[b.id];
          b.controller = { type: policy.doctrine, prior: policy.prior, cadence: policy.cadence, parameters: policy.parameters };
        }
      }
      initializeFairBody(b, t);
      bodyIndex.set(b.id, b);
    }
        function regroup(specs, t) {
          recordModules(t);
          for (const obs of observers.values()) invalidateContactRead(obs);
          const old = clone(bodies), oldObservers = new Map(observers);
          const owner = new Map(old.flatMap(b => b.modules.map(m => [m.id, b.id])));
          const remaining = new Set(specs.map(b => b.id));
          for (const spec of specs) {
            let b = bodies.find(b => b.id === spec.id), created = !b;
            const predecessors = [...new Set(spec.modules.map(m => owner.get(m.id)).filter(Boolean))];
            const changed = !b || b.modules.length !== spec.modules.length || spec.modules.some(m => owner.get(m.id) !== b.id);
            const historySegment = (b?.historySegment ?? 0) + (b && changed ? 1 : 0);
            if (!b) { b = clone(spec); bodies.push(b); initializeBody(b, t); }
            else Object.assign(b, clone(spec));
            b.historySegment = historySegment;
            refreshGeometry(b);
            b.installedSensors = b.modules.filter(m => m.type === "sensor").length;
            b.installedLasers = b.modules.filter(m => m.type === "laser").length;
            b.assignedLaserPower = b.installedLasers * c.laserPower;
            const obs = observers.get(b.id);
            if (obs) {
              if (created) {
                const parent = oldObservers.get(predecessors[0]);
                if (parent) {
                  obs.contacts = parent.contacts.map(contact => inheritReceiverContact(contact, b.id)); obs.seen = new Map(parent.seen);
                  obs.commitments = clone(parent.commitments); obs.coordination = clone(parent.coordination);
                  obs.relayFireState = clone(parent.relayFireState || {});
                  obs.activity = clone(parent.activity); obs.sensorTasks = clone(parent.sensorTasks);
                  obs.nextSample = parent.nextSample; obs.nextFire = parent.nextFire;
                }
              } else for (const id of predecessors.filter(id => id !== b.id)) {
                const parent = oldObservers.get(id);
                if (parent) for (const contact of parent.contacts)
                  if (!obs.contacts.some(q => q.id === contact.id)) obs.contacts.push(inheritReceiverContact(contact, b.id));
              }
              obs.nextFire = Math.max(t, ...b.modules.filter(m => m.type === "laser").map(m => m.nextFire || t));
              obs.nextSample = Math.max(t, ...b.modules.filter(m => m.type === "sensor").map(m => m.nextSample || t));
            }
            const shields = b.modules.filter(m => m.type === "shield" && m.hp > 0);
            if (shields.length) b.shield = { ...(b.shield || {}), capacity: spec.initialShield.capacity,
              maxCapacity: shields.length * c.shieldCapacity, lastHit: spec.initialShield.lastHit, lastUpdate: t,
              heading: b.orders.shield.heading, width: b.orders.shield.width };
            else b.shield = null;
            b.controlForce = { fx: 0, fy: 0 }; b.nextGuidance = t;
            appendPoint(histories.get(b.id), historic(b, t));
          }
          for (let i = bodies.length - 1; i >= 0; i--) if (!remaining.has(bodies[i].id)) {
            observers.delete(bodies[i].id); bodies.splice(i, 1);
          }
          for (const packet of [...pending, ...pendingNavigation]) if (!remaining.has(packet.receiverId)) {
            const destination = bodies.find(b => b.modules.some(m => (packet.sensorModuleIds || []).includes(m.id))) ||
              bodies.find(b => b.modules.some(m => owner.get(m.id) === packet.receiverId));
            if (destination) packet.receiverId = destination.id;
          }
          event("modules-regrouped", t, { reason: "Physical inventory reparented at the paused integration boundary; banks, photons and historical evidence retained." });
        }
    function initializeFairBody(b, t = 0) {
      footprints.set(b.id, { count: b.modules.filter(m => !m.payloadId).length,
        mass: b.hullMass, radius: b.radius, signature: b.signature });
      if (c.fairMode) {
        b.fairControlled = true; b.nextGuidance = t; b.controlForce = { fx: 0, fy: 0 };
        for (const payload of b.payloads || []) {
          b.modules.push({ id: `${payload.body.id}:hull`, type: "hull", mass: payload.body.hullMass, hp: 0, maxHp: 0, alive: false, payloadId: payload.body.id });
          for (const m of payload.body.modules) b.modules.push({ ...m, sourceModuleId: m.id,
            id: m.id.startsWith(`${payload.body.id}:`) ? m.id : `${payload.body.id}:${m.id}`, payloadId: payload.body.id });
        }
      }
      footprints.get(b.id).geometryCount = b.modules.filter(m => m.type !== "hull").length;
      b.mass = b.hullMass + b.modules.reduce((sum, m) => sum + m.mass, 0);
      if (b.modules.some(m => !m.payloadId && m.hp <= 0) || b.modules.some(m => m.payloadId && m.type !== "hull" && m.hp <= 0))
        refreshGeometry(b);
      if (b.modules.length && !b.modules.some(m => m.hp > 0)) b.alive = false;
      for (const m of b.modules) { m.maxHp = m.maxHp === undefined ? m.hp : m.maxHp; m.alive = m.hp > 0; }
      rememberHealth(b);
      const shieldCount = b.modules.filter(m => m.type === "shield" && !m.payloadId && m.hp > 0).length;
      b.shield = shieldCount ? { heading: (b.shieldHeading || 0) + c.shieldHeadingOffset, width: c.shieldWidth,
        capacity: c.shieldCapacity * shieldCount, maxCapacity: c.shieldCapacity * shieldCount, lastHit: -1e9, lastUpdate: 0 } : null;
      if (runtime.continuous && b.shield && b.initialShield) Object.assign(b.shield, {
        capacity: Math.min(b.shield.maxCapacity, b.initialShield.capacity), lastHit: b.initialShield.lastHit, lastUpdate: t,
      });
      if (c.moduleGroups) for (const m of b.modules) {
        if (["laser", "shield"].includes(m.type)) {
          m.mission ??= clone(b.orders[m.type]); m.actuationGroup ??= b.id;
          if (m.type === "shield" && m.mission.syncSystem === "laser") m.syncedLaserMission ??= clone(b.orders.laser);
        }
        if (m.type === "shield") { m.shieldCharge ??= (b.shield?.capacity || 0) / shieldCount; m.shieldUpdatedAt ??= t; }
      }
      histories.set(b.id, c.moduleGroups ? moduleHistoryStore.createHullHistory([historic(b, t)]) : [historic(b, t)]);
      if (c.moduleGroups) moduleTrajectories.set(b.id, histories.get(b.id));
      b.installedSensors = b.modules.filter(m => m.type === "sensor" && !m.payloadId).length;
      b.installedLasers = b.modules.filter(m => m.type === "laser" && !m.payloadId).length;
      b.assignedLaserPower = c.laserPower * b.installedLasers;
      const identity = b.receiverIdentityCounters ?? { contacts: 0, observations: 0, scans: 0 };
      if (!identity || ["contacts", "observations", "scans"].some(key =>
        !Number.isSafeInteger(identity[key]) || identity[key] < 0))
        throw new Error("Receiver identity counters must retain their nonnegative safe-integer allocation frontier.");
      if ((b.team === "friendly" || c.fairMode) && (has(b, "sensor") || has(b, "laser") || c.fairMode && b.controller)) observers.set(b.id, {
        contacts: [], cue: null, nextSample: 0, nextFire: 0, activity: [], seen: new Map(),
        commitments: [], policyRandom: uniformRng(seedHash(c.seed, `policy:${b.id}`)), nextCue: 0,
        scanCounter: identity.scans, cueHoldUntil: 0,
        coordination: [], nextCoordination: t, sensorCoordination: [], nextSensorCoordination: t, sensorTasks: {},
        localContactCounter: identity.contacts, localObservationCounter: identity.observations, contactNamespace: encodeURIComponent(b.id),
        friendlyNavigation: exactAllies ? [] : c.fairMode ? clone((c.friendlyKnowledgeByTeam || {})[b.team] || []) : friendlyEphemerides,
        ...(exactAllies ? {} : { nextNavigation: t }),
      });
      if (c.moduleGroups && observers.has(b.id)) {
        observers.get(b.id).nextFire = Math.max(t, b.initialNextFire || t, ...b.modules.filter(m => m.type === "laser").map(m => m.nextFire || t));
        observers.get(b.id).nextSample = Math.max(t, ...b.modules.filter(m => m.type === "sensor").map(m => m.nextSample || t));
      }
      if (study && summary.nodeEpochs && observers.has(b.id)) summary.nodeEpochs.push({
        nodeId: b.id, firstDetectT: null, firstTrackT: null, firstFireT: null, firstReportT: null,
      });
      if (c.fairMode && !exactAllies && observers.has(b.id)) for (const navigation of observers.get(b.id).friendlyNavigation) {
        const declaration = c.bodies.find(d => d.id === navigation.id && d.team === b.team);
        if (declaration) navigation.accelerationBound = driveRatedForce(declaration.modules.filter(m => m.type === "drive" && !m.payloadId).length) /
          (declaration.hullMass + declaration.modules.filter(m => !m.payloadId).reduce((sum, m) => sum + m.mass, 0));
      }
    }
    for (const b of bodies) initializeBody(b, runtime.startTime || 0);
    if (study) {
      summary.budgetLedger = bodies.filter(b => b.team === "friendly").map(b => ({
        nodeId: b.id, sensors: b.installedSensors, lasers: b.installedLasers,
        drives: b.modules.filter(m => m.type === "drive").length, hullMass: b.hullMass,
        moduleMass: b.modules.reduce((sum, m) => sum + m.mass, 0), assignedLaserPower: b.assignedLaserPower,
        assignedSensorPower: b.installedSensors * c.sensorPower,
      }));
      summary.budgetTotals = summary.budgetLedger.reduce((a, b) => {
        for (const key of ["sensors", "lasers", "drives", "hullMass", "moduleMass", "assignedLaserPower", "assignedSensorPower"]) a[key] = (a[key] || 0) + b[key];
        a.hulls++; return a;
      }, { hulls: 0 });
      summary.budgetTotals.totalMass = summary.budgetTotals.hullMass + summary.budgetTotals.moduleMass;
      summary.budgetTotals.totalAssignedPower = summary.budgetTotals.assignedLaserPower + summary.budgetTotals.assignedSensorPower;
      summary.nodeEpochs = [...observers.keys()].map(nodeId => ({ nodeId, firstDetectT: null, firstTrackT: null, firstFireT: null, firstReportT: null }));
    }
    function newContactId(obs) {
      if (!c.fairMode) return `contact-${++contactCounter}`;
      const counters = { contacts: obs.localContactCounter };
      const id = allocateContactId(decodeURIComponent(obs.contactNamespace), counters);
      obs.localContactCounter = counters.contacts;
      return id;
    }
    function sensorTasks(receiver, obs) {
      return taskGroups(receiver, "sensor").map(group => {
        const explicit = !!receiver.orders?.sensor.groups;
        if (explicit && !obs.sensorTasks[group.id]) obs.sensorTasks[group.id] = { cue: null, nextCue: 0, cueHoldUntil: 0, lastCuedAt: {} };
        return { group, state: explicit ? obs.sensorTasks[group.id] : obs, explicit };
      });
    }
    function measurementTasks(tasks) {
      const combined = new Map();
      const scalar = v => v == null ? "\x01" : `${typeof v}:${v}`;
      for (const task of tasks) {
        const g = task.group;
        const key = `${scalar(g.mode)}\0${scalar(g.heading)}\0${scalar(g.width)}\0${scalar(g.active)}\0${scalar(g.targetId)}\0${scalar(g.focusWidth)}\0${scalar(g.schedule?.period)}\0${scalar(g.schedule?.duty)}\0${scalar(g.schedule?.phase)}\0${scalar(task.state.cue?.contactId)}`;
        const existing = combined.get(key);
        if (existing) {
          existing.group.moduleIds.push(...g.moduleIds);
          existing.members.push(task);
        } else combined.set(key, { ...task, group: { ...g, moduleIds: [...g.moduleIds] }, members: [task] });
      }
      return [...combined.values()];
    }
    function windowAt(obs, t, task) {
      const receiver = bodies.find(b => observers.get(b.id) === obs);
      task = task || sensorTasks(receiver, obs)[0];
      if (!task) return { scout: { heading: 0, width: TAU, active: false }, targeter: { heading: 0, width: TAU, active: false } };
      const { group: order, state, explicit } = task, cue = state.cue;
      let heading = receiver.sensorHeading || 0;
      if (cue) {
        const track = (c.planStudy || c.fairMode) && firstContactById(obs.contacts, cue.contactId, receiver, "track");
        if (track) {
          const state = track.covariance ? propagateTrackInto(track, t, pointingPrediction, c.mu, c.assumedAcceleration, c.trackerMode) :
            { x: track.x + track.vx * (t - track.epoch), y: track.y + track.vy * (t - track.epoch) };
          heading = Math.atan2(state.y - receiver.y, state.x - receiver.x);
        } else if (Number.isFinite(cue.x) && Number.isFinite(cue.y)) heading = Math.atan2(cue.y - receiver.y, cue.x - receiver.x);
        else if (cue.sourceId === receiver.id) heading = cue.bearing;
      }
      if (order.mode !== "auto" || order.targetId || !cue) heading = pointing(receiver, obs, order);
      const count = groupStrength(receiver, order), enabled = order.mode !== "off" && count > 0;
      const width = order.mode !== "auto" || order.targetId ? pointingWidth(receiver, obs, order) :
        cue ? order.focusWidth || c.targeterWidth : order.width;
      const scheduled = scheduleOn(order.schedule, t);
      return { scout: { heading: explicit ? heading : receiver.sensorHeading || 0,
          width: explicit ? width : receiver.sensorWidth || c.scoutWidth, count,
          active: enabled && scheduled && (order.schedule ? true : dutyOn(t, c.scoutDuty, 2)),
          duty: order.schedule ? order.schedule.duty : c.scoutDuty },
        targeter: { heading, width, count, schedule: order.schedule,
          active: enabled && order.active && scheduled && (order.schedule ? true : dutyOn(t, c.targeterDuty, 2)),
          duty: order.schedule ? order.schedule.duty : c.targeterDuty } };
    }
    function activityAt(obs, t, groupId) {
      let lo = 0, hi = obs.activity.length - 1;
      if (hi < 0 || t < obs.activity[0].time) return null;
      while (lo < hi) { const m = Math.ceil((lo + hi) / 2); if (obs.activity[m].time <= t) lo = m; else hi = m - 1; }
      const a = obs.activity[lo];
      if (!groupId) return a;
      const group = a.groups.find(g => g.groupId === groupId);
      return group ? { ...group, active: group.available &&
        (group.schedule ? scheduleOn(group.schedule, t) : dutyOn(t, c.targeterDuty, 2)) } : null;
    }
    function visibleDeceptions(scatter, receiver) {
      const departing = Math.atan2(receiver.y - scatter.y, receiver.x - scatter.x);
      return (scatter.deceptionGroups || []).filter(g => g.count > 0 &&
        Math.abs(wrapAngle(departing - g.heading)) <= g.width / 2);
    }
    function signalOccluded(from, to, start, end) {
      if ((from.layer ?? 0) !== (to.layer ?? 0)) return true;
      return runtime.obstacles && runtime.obstacles(start, end, from.layer ?? 0).some(obstacle =>
        (obstacle.layer ?? 0) === (from.layer ?? 0) && sweptCircle(from, to, obstacle.from, obstacle.to, obstacle.radius) !== null);
    }
    function deceptionEffect(receiver, targetId, t, arrivals) {
      let concealers = 0, bias = 0, noise = 1;
      for (const emitter of bodies) {
        if (emitter.team === receiver.team || !emitter.modules.some(m => m.type === "deceiver" && !m.payloadId)) continue;
        let source = arrivals && arrivals.find(a => a.targetId === emitter.id);
        if (!arrivals) {
          const scatter = causalSample(histories.get(emitter.id), receiver, t, c.c);
          if (!scatter || !scatter.alive || !scatter.deceiver || signalOccluded(scatter, receiver, scatter.epoch, t)) continue;
          source = { effects: visibleDeceptions(scatter, receiver),
            range: Math.hypot(receiver.x - scatter.x, receiver.y - scatter.y) };
        }
        if (!source) continue;
        for (const effect of source.effects) {
          if (effect.effect === "jam") noise += effect.count * c.jamPower * c.signalScale / Math.max(1, source.range ** 2);
          if ((effect.targetId || emitter.id) !== targetId) continue;
          if (effect.effect === "conceal") concealers += effect.count;
          if (effect.effect === "displace") bias += effect.count * c.displacement;
        }
      }
      return { attenuation: concealers ? c.concealFactor / concealers : 1, bias, noise: Spectral ? 1 + Spectral.jamNoise(noise - 1, law.spectralLaw) : noise };
    }
    function measure(receiver, obs, t, task) {
      if (c.moduleGroups) { measureModules(receiver, obs, t, task); return; }
      const wins = windowAt(obs, t, task), arrivals = [], exposureId = `scan:${receiver.id.length}:${receiver.id}:${++obs.scanCounter}`;
      for (const target of bodies) {
        if (target.id === receiver.id || target.team === receiver.team) continue;
        const scatter = causalSample(histories.get(target.id), receiver, t, c.c);
        if (!scatter || !scatter.alive || signalOccluded(scatter, receiver, scatter.epoch, t)) continue;
        const range = Math.hypot(scatter.x - receiver.x, scatter.y - receiver.y);
        const trueBearing = Math.atan2(scatter.y - receiver.y, scatter.x - receiver.x);
        const departing = Math.atan2(receiver.y - scatter.y, receiver.x - scatter.x), effects = visibleDeceptions(scatter, receiver);
        const source = observers.get(target.id);
        const emission = c.fairMode && source ? activityAt(source, scatter.epoch) : null;
        const sensorEmission = emission ? emission.groups.reduce((sum, g) => {
          const active = activityAt(source, scatter.epoch, g.groupId);
          return sum + (active && active.active && Math.abs(wrapAngle(departing - g.heading)) <= g.width / 2 ? g.count * c.sensorPower / 10 : 0);
        }, 0) : 0;
        arrivals.push({ scatter, range, trueBearing, effects, targetId: target.id,
          physicalRadius: target.radius, sensorEmission, noiseKey: c.planStudy || c.fairMode ? c.bodies.findIndex(body => body.id === target.id) : target.id });
      }
      const transientRays = emissionEvents.filter(e => e.team !== receiver.team).map(e => informationSample(Physical.emissionHistory(e), receiver, t, c.c))
        .filter(s => s && !signalOccluded(s, receiver, s.epoch, t)).map(scatter => {
          const range = Math.hypot(scatter.x - receiver.x, scatter.y - receiver.y);
          return { scatter, range, bearing: Math.atan2(scatter.y - receiver.y, scatter.x - receiver.x),
            power: scatter.signature / Math.max(1, range ** 2), epoch: scatter.epoch };
        });
      if (transientRays.length) {
        const win = wins.scout, rays = arrivals.map(a => {
          const field = deceptionEffect(receiver, a.targetId, t, arrivals), s = a.scatter;
          const strength = s.signature + c.warmSignature * (s.driveLevel || 0) + (s.shieldOn ? c.shieldBrightness : 0) +
            a.sensorEmission + a.effects.filter(e => e.effect === "jam").reduce((n, e) => n + e.count * c.jamPower, 0);
          return { ...a, bearing: wrapAngle(a.trueBearing + field.bias), originalBearing: a.trueBearing,
            power: strength * field.attenuation / Math.max(1, a.range ** 2), epoch: s.epoch };
        });
        for (const ray of transientRays) {
          const field = ray.scatter.emissionKind === "warhead" ? { bias: 0, attenuation: 1 } :
            deceptionEffect(receiver, ray.scatter.groupId, t, arrivals);
          rays.push({ ...ray, originalBearing: ray.bearing, bearing: wrapAngle(ray.bearing + field.bias), power: ray.power * field.attenuation });
        }
        const resolution = Math.max(.0005, c.bearingNoise / Math.sqrt(Math.max(1, Math.min(8, TAU / Math.max(.05, win.width)))));
        const passive = Physical.resolveReturns(rays.filter(r => Math.abs(wrapAngle(r.originalBearing - win.heading)) <= win.width / 2 &&
          Math.abs(wrapAngle(r.bearing - win.heading)) <= win.width / 2), resolution).map((pooled, index) => {
          const first = pooled.rays[0];
          return { scatter: { ...first.scatter, transient: true, driveOn: false, driveLevel: 0, shieldOn: false,
            signature: pooled.power * Math.max(1, first.range ** 2) }, range: first.range, trueBearing: pooled.bearing,
            effects: [], targetId: null, sensorEmission: 0, noiseKey: index };
        });
        measureLegacyReturns(receiver, obs, t, task, { ...wins, targeter: { ...wins.targeter, active: false } }, passive, exposureId, arrivals);
        measureLegacyReturns(receiver, obs, t, task, { ...wins, scout: { ...wins.scout, active: false } }, arrivals, exposureId);
        return;
      }
      measureLegacyReturns(receiver, obs, t, task, wins, arrivals, exposureId);
    }
      const cloakSources = new WeakMap();
      function recordModules(t, onlyBody = null, at = null) {
        if (!c.moduleGroups) return;
        geometryRevision++;
        for (const b of onlyBody ? [onlyBody] : bodies) {
          const state = at || historic(b, t), obs = observers.get(b.id);
          const trajectory = histories.get(b.id);
          const taskWindows = obs ? sensorTasks(b, obs).map(task => {
            const wins = windowAt(obs, t, task);
            return { task, wins, window: wins.targeter };
          }) : [];
          const point = { groupId: b.id, team: b.team, alive: false, signature: 0, radius: 0,
            sensors: emptyModuleTasks, deceptionGroups: emptyModuleTasks, driveOn: false, shieldOn: false };
          let cloak = null, deferred = 0;
          if (Spectral && law.spectralLaw.automaticAllocation && state.deceptionGroups.some(Spectral.automatic)) {
            cloak = cloakSources.get(b);
            if (!cloak) {
              cloak = { work: Spectral.workspace(), bands: new Float64Array(Spectral.BAND_COUNT), pending: [],
                moduleGroups: new Map(), reserveThrough: -Infinity };
              cloakSources.set(b, cloak);
            }
            if (cloak.orders !== b.orders || cloak.modules !== b.modules) {
              const groups = taskGroups(b, "deceiver");
              cloak.moduleGroups.clear();
              for (let i = 0; i < groups.length; i++) for (const id of groups[i].moduleIds) cloak.moduleGroups.set(id, i);
              while (cloak.pending.length < cloak.moduleGroups.size) cloak.pending.push({ point: {} });
              cloak.orders = b.orders; cloak.modules = b.modules;
              cloak.reserveThrough = -Infinity;
            }
            const boundary = Math.floor(t * 2);
            if (boundary > cloak.reserveThrough) {
              let count = 0;
              for (const task of state.deceptionGroups) if (Spectral.automatic(task)) count++;
              Spectral.reserveLoads(cloak.work, count * (Math.ceil(.5 / c.dt) + 2 * b.modules.length + 4), count);
              cloak.reserveThrough = boundary;
            }
            cloak.bands.fill(0);
          }
          for (const m of b.modules) {
            const history = moduleHistories.get(m.id) || moduleHistoryStore.createModuleHistory();
            const sensors = m.type === "sensor" && m.hp > 0 ? taskWindows
              .filter(({ task }) => task.group.moduleIds.includes(m.id))
              .map(({ window }) => ({ ...window, moduleIds: [m.id] })) : emptyModuleTasks;
            point.alive = b.alive && m.hp > 0;
            point.signature = m.hp > 0 ? m.coldSignature || 0 : 0;
            point.radius = m.hp > 0 ? Math.sqrt(m.crossSection || 0) : 0;
            point.sensors = sensors;
            const groupIndex = cloak?.moduleGroups.get(m.id);
            const sourceEffect = groupIndex === undefined ? null : state.deceptionGroups[groupIndex];
            point.deceptionGroups = m.type !== "deceiver" || !(m.hp > 0) ? emptyModuleTasks : cloak ?
              sourceEffect?.count > 0 ? [{ ...sourceEffect, count: 1 }] : emptyModuleTasks :
              state.deceptionGroups.filter(g => taskGroups(b, "deceiver").find(q => q.id === g.id)
                ?.moduleIds.includes(m.id) && (!law.spectralLaw.automaticAllocation || g.count > 0)).map(g => ({ ...g, count: 1 }));
            if (m.type === "drive" && m.hp > 0) point.signature += c.warmSignature * (state.driveLevel || 0);
            if (m.type === "shield" && m.hp > 0 && shieldRaisedAt({ ...b, moduleActuator: true,
              orders: { ...b.orders, laser: m.syncedLaserMission || b.orders.laser, shield: m.mission || b.orders.shield } }, t, "signature")) point.signature += c.shieldBrightness;
            if (Spectral) {
              // Rules v18: immutable per-kind band; laser/deceiver activity per the shared law.
              point.band = Spectral.bandOf(m.type);
              if (m.hp > 0 && m.type === "laser" && (m.mission || m.syncedLaserMission || b.orders?.laser)?.enabled)
                point.signature += Spectral.ACTIVITY.laserEnabled;
              if (m.hp > 0 && m.type === "deceiver" && point.deceptionGroups.some(g => g.count > 0 && g.effect && g.effect !== "none"))
                point.signature += Spectral.ACTIVITY.deceiverTasked;
              if (cloak && point.alive && point.band >= 0)
                cloak.bands[point.band] += point.signature + (m.type === "capture" ? runtime.captureEmission?.(m.id) || 0 : 0);
            }
            point.driveOn = point.shieldOn = false;
            if (cloak && point.deceptionGroups.some(Spectral.automatic)) {
              const row = cloak.pending[deferred++];
              row.history = history; row.groupIndex = groupIndex; Object.assign(row.point, point);
            } else history.record(t, trajectory, point);
            let members = trajectoryMembers.get(trajectory);
            if (!members) trajectoryMembers.set(trajectory, members = new Map());
            members.set(m.id, history);
            moduleHistories.set(m.id, history);
          }
          if (deferred) {
            Spectral.allocateGroups(cloak.work, cloak.bands, taskWindows, state.deceptionGroups, b.id, c.sensorPower, law.spectralLaw);
            for (let i = 0; i < deferred; i++) {
              const row = cloak.pending[i];
              const task = row.point.deceptionGroups[0], source = state.deceptionGroups[row.groupIndex];
              task.autoLoads = source.autoLoads; task.autoShare = source.autoShare;
              row.history.record(t, trajectory, row.point);
              row.history = null; row.point.deceptionGroups = emptyModuleTasks;
            }
          }
        }
      }
      function recordTranslationDamage(b, transition, t) {
        if (!c.moduleGroups || !transition.lostDrives?.length) return;
        const trajectory = moduleTrajectories.get(b.id);
        if (trajectory && trajectory.at(-1)?.time < t)
          trajectory.append({ ...historic(b, t), ...transition.before, time: t });
        recordModules(t, b);
      }
      // Rules v18: one deception field per receiver window. Conceal/project
      // tasks of every visible deceiver are finished into T_b/p_b tables.
      function spectralField(arrivals, win) {
        const targets = new Map();
        for (let i = 0; i < arrivals.length; i++) for (const effect of arrivals.effects[i]) {
          if (effect.effect !== "conceal" && effect.effect !== "displace") continue;
          let target = targets.get(effect.targetId);
          if (!target) targets.set(effect.targetId, target = Spectral.fieldTarget());
          if (effect.effect === "displace") target.displace += effect.count * c.displacement;
          else Spectral.addConcealTask(target, effect, law.spectralLaw);
        }
        for (const target of targets.values()) Spectral.finishTarget(target, win.width, law.spectralLaw);
        return { targets, projected: new Set() };
      }
      function spectralModuleRay(arrivals, index, kind, field, win, t, roundTrip) {
        const scatter = arrivals.poses[index], state = arrivals.states[index], range = arrivals.range[index],
          bearing = arrivals.bearing[index], effects = arrivals.effects[index], jamShare = arrivals.jamShare[index];
        const target = state.emissionKind === "warhead" ? null : field.targets.get(state.groupId);
        const bias = target?.displace || 0;
        if (Math.abs(wrapAngle(bearing - win.heading)) > win.width / 2 ||
          Math.abs(wrapAngle(bearing + bias - win.heading)) > win.width / 2) return null;
        // Round trip: every transmitting module of this group illuminates the
        // scatterer at its own emission epoch (R_tx, beam gain of its actual
        // active window); the first one supplies the coded delay.
        let transmit = null, illumination = 0;
        if (kind === "targeter") {
          if (state.transient) return null;
          for (const emitted of roundTrip(scatter)) {
            if (!emitted?.alive) continue;
            const toward = Math.atan2(scatter.y - emitted.y, scatter.x - emitted.x);
            let width = Infinity;
            for (const g of emitted.sensors) if (g.active && Math.abs(wrapAngle(toward - g.heading)) <= g.width / 2) width = Math.min(width, g.width);
            if (width === Infinity) continue;
            transmit ||= emitted;
            illumination += Spectral.illumination(width, Math.hypot(scatter.x - emitted.x, scatter.y - emitted.y));
          }
          if (!transmit) return null;
        }
        const emission = state.signature + (kind === "scout" ? (state.sensors || []).reduce((n, g) =>
          n + (g.active && Math.abs(wrapAngle(bearing + Math.PI - g.heading)) <= g.width / 2 ? Spectral.activeEmission(g.width, c.sensorPower) : 0), 0) : 0);
        let jam = 0;
        for (const g of effects) if (g.effect === "jam") jam += Spectral.jamEmission(g.count, g.width, c.jamPower);
        const band = state.transient ? Spectral.emissionBand(state.emissionKind) : state.band;
        const inverse = 1 / Math.max(1, range ** 2);
        const ray = spectralRay;
        ray.extra = null; ray.extraScale = 0;
        let power = Spectral.emitRay(ray, band, emission, target?.T ? target.T[band] : 1, jam, inverse);
        if (target?.P && !field.projected.has(state.groupId)) {
          field.projected.add(state.groupId);
          power += Spectral.projectRay(ray, target, inverse);
        }
        const echo = kind === "targeter" ? Spectral.echo(Spectral.moduleCrossSection(state.radius > 0 ? 1 : 0), illumination, range) : 0;
        power += echo;
        moduleRays.add(power, wrapAngle(bearing + bias), scatter.epoch, transmit ?
          c.signalPropagation === "instant-v1" ? 2 * range / c.c : t - transmit.epoch : undefined,
          range, echo, jamShare, state.radius, state.transient, transmit, ray.band, ray.bandPower, ray.extra, ray.extraScale);
      }
      function measureModules(receiver, obs, t, task) {
        const wins = windowAt(obs, t, task), exposureId = `scan:${receiver.id.length}:${receiver.id}:${++obs.scanCounter}`;
        const arrivals = moduleArrivals;
        arrivals.length = 0; arrivals.states.length = arrivals.poses.length = arrivals.effects.length = 0;
        const incoming = new Map(), outgoing = new Map();
        function roundTrip(scatter) {
          if (outgoing.has(scatter)) return outgoing.get(scatter);
          const samples = [], geometries = new Map(),
            transmitters = receiver.modules.filter(m => task.group.moduleIds.includes(m.id));
          for (const m of transmitters) {
            const history = moduleHistories.get(m.id);
            if (!history) continue;
            for (const trajectory of history.trajectories) {
              if (geometries.has(trajectory)) continue;
              if (!trajectory.supportsLayer(scatter.layer)) continue;
              const emitted = informationSample(trajectory, scatter, scatter.epoch, c.c);
              geometries.set(trajectory, emitted && !signalOccluded(emitted, scatter, emitted.epoch, scatter.epoch) ? emitted : null);
            }
          }
          for (const m of transmitters) {
            const history = moduleHistories.get(m.id);
            if (!history) continue;
            let latest = null;
            for (const [trajectory, pose] of geometries) {
              const sample = pose && history.sampleOn(trajectory, pose);
              if (sample?.alive && (!latest || sample.epoch > latest.epoch)) latest = sample;
            }
            if (latest) samples.push(latest);
          }
          outgoing.set(scatter, samples);
          return samples;
        }
        const cached = receiverGeometry.get(receiver);
        if (cached?.t === t && cached.revision === geometryRevision && cached.x === receiver.x && cached.y === receiver.y && cached.layer === receiver.layer) {
          for (const [trajectory, pose] of cached.incoming) incoming.set(trajectory, pose);
        } else {
          for (const [trajectory, members] of trajectoryMembers) {
            if (!trajectory.supportsLayer(receiver.layer)) continue;
            let eligible = false;
            for (const history of members.values()) if (history.eligible(trajectory, t, receiver.team)) { eligible = true; break; }
            if (!eligible) continue;
            const pose = informationSample(trajectory, receiver, t, c.c);
            if (pose && !signalOccluded(pose, receiver, pose.epoch, t)) incoming.set(trajectory, pose);
          }
          receiverGeometry.set(receiver, { t, revision: geometryRevision, x: receiver.x, y: receiver.y, layer: receiver.layer, incoming });
        }
        // Keep physical module order: unresolved summation/noise assignment must
        // not change merely because historical trajectories were factored.
        for (const [moduleId, history] of moduleHistories) {
          const span = history.stateAt(t);
          if (span?.state.team === receiver.team) continue;
          let state = null, geometry = null;
          for (const trajectory of history.trajectories) {
            const pose = incoming.get(trajectory);
            if (!pose) continue;
            const span = history.stateAt(pose.epoch);
            if (span?.trajectory === trajectory && span.state.alive && (!geometry || pose.epoch > geometry.epoch)) {
              state = span.state; geometry = pose;
            }
          }
          if (!state) continue;
          const range = Math.hypot(geometry.x - receiver.x, geometry.y - receiver.y),
            bearing = Math.atan2(geometry.y - receiver.y, geometry.x - receiver.x);
          appendModuleArrival(state, geometry, range, bearing, receiver);
        }
        for (const event of emissionEvents) {
          if (event.team === receiver.team) continue;
          const scatter = informationSample(Physical.emissionHistory(event), receiver, t, c.c);
          if (!scatter || signalOccluded(scatter, receiver, scatter.epoch, t)) continue;
          appendModuleArrival(scatter, scatter, Math.hypot(scatter.x - receiver.x, scatter.y - receiver.y),
            Math.atan2(scatter.y - receiver.y, scatter.x - receiver.x), receiver);
        }
        for (const kind of ["scout", "targeter"]) {
          const win = wins[kind];
          if (!win.active) continue;
          const resolution = Math.max(.0005, c.bearingNoise / Math.sqrt(Math.max(1, Math.min(8, TAU / Math.max(.05, win.width)))));
          // v18: each jammer module's share is weighted by both windows (spectral-law jamAt).
          let rawJam = 0, totalJam = 0;
          for (let i = 0; i < arrivals.length; i++) {
            const effects = arrivals.effects[i], range = arrivals.range[i], bearing = arrivals.bearing[i];
            const share = Spectral ? effects.reduce((n, g) => g.effect !== "jam" ? n :
              n + Spectral.jamAt(g.count, range, { jamPower: c.jamPower, signalScale: c.signalScale, jammerWidth: g.width,
                rxWidth: win.width, inWindow: Math.abs(wrapAngle(bearing - win.heading)) <= win.width / 2 }), 0) : 0;
            arrivals.jamShare[i] = share; totalJam += share;
            if (!Spectral) rawJam += effects.filter(g => g.effect === "jam").reduce((s, g) => s + g.count, 0) *
              c.jamPower * c.signalScale / Math.max(1, range ** 2);
          }
          moduleRays.clear();
          const jam = Spectral ? Spectral.jamNoise(totalJam, law.spectralLaw) : rawJam;
          const field = Spectral ? spectralField(arrivals, win) : null;
          for (let i = 0; i < arrivals.length; i++) {
            if (field) {
              spectralModuleRay(arrivals, i, kind, field, win, t, roundTrip);
              continue;
            }
            const scatter = arrivals.poses[i], state = arrivals.states[i], range = arrivals.range[i],
              bearing = arrivals.bearing[i], effects = arrivals.effects[i];
            if (Math.abs(wrapAngle(bearing - win.heading)) > win.width / 2) continue;
            let bias = 0, conceal = 0;
            for (let j = 0; j < arrivals.length; j++) for (const effect of arrivals.effects[j]) {
              if (state.emissionKind === "warhead" || effect.targetId !== state.groupId) continue;
              if (effect.effect === "conceal") conceal += effect.count;
              if (effect.effect === "displace") bias += effect.count * c.displacement;
            }
            if (Math.abs(wrapAngle(bearing + bias - win.heading)) > win.width / 2) continue;
            let transmit = null;
            if (kind === "targeter") {
              if (state.transient) continue;
              for (const emitted of roundTrip(scatter)) {
                if (emitted?.alive && emitted.sensors.some(g => g.active &&
                  Math.abs(wrapAngle(Math.atan2(scatter.y - emitted.y, scatter.x - emitted.x) - g.heading)) <= g.width / 2)) { transmit = emitted; break; }
              }
              if (!transmit) continue;
            }
            const emission = kind === "scout" ? (state.sensors || []).reduce((n, g) =>
              n + (g.active && Math.abs(wrapAngle(bearing + Math.PI - g.heading)) <= g.width / 2 ? c.sensorPower / 10 : 0), 0) : 0;
            const strength = state.signature + emission + effects.filter(g => g.effect === "jam").reduce((n, g) => n + g.count * c.jamPower, 0);
            moduleRays.add(strength / Math.max(1, range ** 2) * (conceal ? c.concealFactor / conceal : 1),
              wrapAngle(bearing + bias), scatter.epoch, transmit ?
                c.signalPropagation === "instant-v1" ? 2 * range / c.c : t - transmit.epoch : undefined,
              range, 0, 0, state.radius, state.transient, transmit);
          }
          // v20 passive picture (R82): this receiver separates two emitters only
          // beyond k=3 of its own bearing σ; a chain of closer emitters (one hull
          // or ten) is one smear. Transient flashes pool apart from module rays.
          const pictured = kind === "scout" && passiveResolutionRules;
          const angularResolution = pictured ? PASSIVE_RESOLUTION.k * Math.max(.0005, c.bearingNoise /
            Math.sqrt(Math.max(.1, win.duty * Math.min(8, TAU / Math.max(win.width, .05))))) * Math.sqrt((1 + jam) / win.count) : resolution;
          const resolved = !pictured ? Physical.resolveRayScratch(moduleRays, resolution, kind === "targeter" ? 3 * c.delayNoise / Math.sqrt(win.count) : Infinity) :
            [...Physical.resolveRayScratch(moduleRays, angularResolution, Infinity, true, false),
              ...Physical.resolveRayScratch(moduleRays, angularResolution, Infinity, true, true)];
          for (const [index, returnRay] of resolved.entries()) {
            // v18: only the pooled round-trip echo can range; target emission
            // brightens the bearing/spectrum but cannot fake a coded return.
            // Own jam still masks the echo (no range) but is passive bearing
            // signal: home-on-jam uses J_other (spectral-law otherJam).
            const homing = field && kind === "scout" ? { own: returnRay.ownJam,
              jam: Spectral.jamNoise(Math.max(0, totalJam - returnRay.ownJam), law.spectralLaw) } : null;
            const noiseKey = `${task.group.moduleIds.slice().sort().join(",")}:${t}:${returnRay.flash ? "flash" : kind}:${index}`;
            const flux = c.rulesVersion >= 20 ? powerNoiseFactor(rng(seedHash(c.seed, `module-power:${noiseKey}`))()) : 1;
            const response = homingSensorResponse({ range: 1, strength: field && kind === "targeter" ?
              returnRay.echo : returnRay.power, count: win.count, width: win.width,
              duty: win.duty, jam: homing ? homing.jam : jam, active: kind === "targeter" },
              homing?.own > 0 ? law.spectralLaw.homeOnJamCap : 0, c, flux);
            if (!response) continue;
            const random = rng(seedHash(c.seed, `module-exposure:${noiseKey}`));
            // v20: the smear width is itself a noisy readout (noise σ/√2 per axis),
            // so a point emitter and a tight formation are statistically alike.
            const spread = pictured ? Math.abs(returnRay.angularSpread + random() * response.sigma / Math.SQRT2) : returnRay.angularSpread;
            const sigma = Math.hypot(response.sigma, spread);
            const bearing = wrapAngle(returnRay.bearing + random() * sigma);
            const report = { observationId: newBubbleObservation(obs),
              kind: "bearing", layer: receiver.layer ?? 0, observerId: receiver.id, sourceId: receiver.id, receiverId: receiver.id,
              exposureId, scanId: `${exposureId}:${returnRay.flash ? "flash" : kind}`, exposureAt: t, receivedAt: t, deliveredAt: t + c.processingLatency,
              bearing, bearingSigma: sigma, epoch: t, measuredSNR: response.snr, measuredPower: returnRay.power * flux,
              measuredNoise: 1 + (homing ? homing.jam : jam), channel: returnRay.flash ? "flash" : kind,
              ...(pictured ? { angularSpread: spread, angularResolution } : {}), receiverX: receiver.x, receiverY: receiver.y,
              receiverVx: receiver.vx, receiverVy: receiver.vy, sensorModules: win.count,
              sensorModuleIds: task.group.moduleIds, sensorGroupId: task.group.id, sensorGroupIds: task.members.map(q => q.group.id) };
            // v18: lazy band readout for this admitted pooled return only.
            // v20: the band readout sees the same received-flux gain error as power/SNR.
            if (returnRay.bands) report.spectrum = Spectral.spectrumEvidence(Spectral.readout(flux === 1 ? returnRay.bands :
              Array.from(returnRay.bands, power => power * flux), { width: win.width,
              count: win.count, duty: win.duty, jam, signalScale: c.signalScale * (kind === "targeter" ? c.sensorPower / 10 : 1) },
              Spectral.stringSeed(seedHash(c.seed, "spectrum"), noiseKey)));
            if (kind === "targeter") {
              const transmit = returnRay.transmit, delayNoise = c.delayNoise / Math.sqrt(win.count);
              const delay = returnRay.delay + random() * delayNoise;
              const est = activePositionMeasurement(receiver, transmit, bearing, delay, t, c.c, sigma, delayNoise);
              if (!est) continue;
              if (c.signalPropagation === "instant-v1") est.epoch = t;
              const { positionCovariance } = est;
              Object.assign(report, est, { kind: "track", codedDelay: delay,
                transmitAt: c.signalPropagation === "instant-v1" ? t : t - returnRay.delay,
                positionCovariance, positionSigma: axisSigma(positionCovariance), incomingRange: est.incomingRange });
              const angularSigma = Math.max(.00001, sigma / Math.sqrt(2));
              const crossSection = returnRay.crossSection, range = returnRay.range;
              const angularExtent = 2 * Math.asin(Math.min(1, Math.sqrt(crossSection) / Math.max(1e-9, range))) + random() * angularSigma;
              const rangeSigma = Math.max(.02, Math.sqrt(Math.max(0, positionCovariance[0][0] + positionCovariance[1][1])));
              Object.assign(report, apparentExtentMeasurement(angularExtent, angularSigma, est.incomingRange, rangeSigma, win.width));
            }
            enqueue("report", report);
            if (study) {
              summary.detections++;
              if (summary.firstDetectT === null) summary.firstDetectT = t;
              const epoch = summary.nodeEpochs.find(e => e.nodeId === receiver.id);
              if (epoch && epoch.firstDetectT === null) epoch.firstDetectT = t;
            }
          }
        }
      }
    function measureLegacyReturns(receiver, obs, t, task, wins, arrivals, exposureId, noiseArrivals = arrivals) {
      for (const { scatter, range, trueBearing, effects, targetId, noiseKey, sensorEmission, physicalRadius } of arrivals) {
        const { attenuation, bias } = scatter.transient ? { attenuation: 1, bias: 0 } : deceptionEffect(receiver, targetId, t, arrivals);
        const strength = scatter.signature + c.warmSignature * (scatter.driveLevel || 0) + (scatter.shieldOn ? c.shieldBrightness : 0) +
          effects.filter(e => e.effect === "jam").reduce((sum, e) => sum + e.count * c.jamPower, 0);
        for (const kind of ["scout", "targeter"]) {
          const missionKey = task.explicit ? `:${[...task.group.moduleIds].sort().join(",")}` : "";
          const measurementNoise = c.planStudy || c.fairMode ? rng(seedHash(c.seed, `sensor:${receiver.id}:${noiseKey}:${Math.round(t / c.dt)}:${kind}${missionKey}`)) : noise;
          const w = { ...wins[kind] }, duty = w.duty;
          if (!w.active || Math.abs(wrapAngle(trueBearing - w.heading)) > w.width / 2 ||
            Math.abs(wrapAngle(trueBearing + bias - w.heading)) > w.width / 2) continue;
          let transmit = null;
          if (kind === "targeter") {
            if (scatter.transient) continue;
            transmit = informationSample(histories.get(receiver.id), scatter, scatter.epoch, c.c);
            if (!transmit || !transmit.sensorOn || signalOccluded(transmit, scatter, transmit.epoch, scatter.epoch)) continue;
            const outgoing = Math.atan2(scatter.y - transmit.y, scatter.x - transmit.x);
            w.count = task.members.reduce((sum, member) => {
              const at = activityAt(obs, transmit.epoch, member.group.id);
              return sum + (at?.active && Math.abs(wrapAngle(outgoing - at.heading)) <= at.width / 2 ?
                Math.min(groupStrength(receiver, member.group), at.count) : 0);
            }, 0);
            if (!w.count) continue;
          }
          const jam = noiseArrivals.reduce((sum, source) => sum + (Math.abs(wrapAngle(source.trueBearing - w.heading)) <= w.width / 2 ?
            source.effects.filter(e => e.effect === "jam").reduce((s, e) => s + e.count, 0) *
              c.jamPower * c.signalScale / Math.max(1, source.range ** 2) : 0), 0);
          const channelStrength = strength + (kind === "scout" ? sensorEmission : 0);
          const response = sensorResponse({ range, strength: channelStrength, count: w.count, width: w.width,
            duty, jam, attenuation, active: kind === "targeter" }, c);
          if (!response) continue;
          const { sigma } = response;
          const bearing = wrapAngle(trueBearing + bias + measurementNoise() * sigma);
          const snr = response.snr * (c.rulesVersion >= 20 ?
            powerNoiseFactor(rng(seedHash(c.seed, `sensor-power:${receiver.id}:${noiseKey}:${Math.round(t / c.dt)}:${kind}${missionKey}`))()) : 1);
          const report = { observationId: newBubbleObservation(obs),
            kind: "bearing", layer: receiver.layer ?? 0, observerId: receiver.id, sourceId: receiver.id, receiverId: receiver.id,
            exposureId, scanId: `${exposureId}:${kind}`, exposureAt: t,
            bearing, bearingSigma: sigma, receivedAt: t, deliveredAt: t + c.processingLatency, epoch: t, measuredSNR: snr, measuredNoise: 1 + jam, channel: kind,
            receiverX: receiver.x, receiverY: receiver.y, receiverVx: receiver.vx, receiverVy: receiver.vy,
            sensorGroupId: task.group.id, sensorGroupIds: task.members.map(m => m.group.id), sensorModules: w.count,
            shieldEvidence: { raised: scatter.shieldOn, heading: scatter.shieldHeading, width: scatter.shieldWidth,
              observedAt: scatter.epoch, receivedAt: t } };
          if (kind === "targeter") {
            const delayNoise = c.delayNoise / Math.sqrt(w.count);
            const delay = (c.signalPropagation === "instant-v1" ? 2 * range / c.c : t - transmit.epoch) + measurementNoise() * delayNoise;
            const est = activePositionMeasurement(receiver, transmit, bearing, delay, t, c.c, sigma, delayNoise);
            if (!est) {
              if (pending.length >= pendingCapacity()) throw new Error(`Pending report safety limit exceeded: ${pending.length} queued (limit ${pendingCapacity()}).`);
              enqueue("report", { ...report, kind: "rejected", codedDelay: delay });
              continue;
            }
            if (c.signalPropagation === "instant-v1") est.epoch = t;
            const { positionCovariance } = est;
            Object.assign(report, est, { kind: "track", codedDelay: delay, transmitAt: transmit.epoch, positionCovariance,
              positionSigma: c.trackerMode === "legacy" ? Math.max(0.08, Math.hypot(est.incomingRange * sigma, c.c * delayNoise / 2)) :
                axisSigma(positionCovariance), incomingRange: est.incomingRange });
            if (c.fairMode) {
              const angularSigma = Math.SQRT2 * sigma;
              const angularExtent = 2 * Math.asin(Math.min(1, physicalRadius / Math.max(1e-9, range))) + measurementNoise() * angularSigma;
              const u = [Math.cos(bearing), Math.sin(bearing)];
              const rangeSigma = Math.sqrt(Math.max(0, u[0] ** 2 * positionCovariance[0][0] +
                2 * u[0] * u[1] * positionCovariance[0][1] + u[1] ** 2 * positionCovariance[1][1]));
              Object.assign(report, apparentExtentMeasurement(angularExtent, angularSigma, est.incomingRange, rangeSigma, w.width),
                { extentEpoch: est.epoch, extentMethod: "Noisy active angular silhouette and coded-range conversion; not calibrated imaging or luminosity-derived size." });
            }
          }
          if (pending.length >= pendingCapacity()) throw new Error(`Pending report safety limit exceeded: ${pending.length} queued (limit ${pendingCapacity()}).`);
          enqueue("report", report);
          if (study) {
            summary.detections++;
            if (summary.firstDetectT === null) summary.firstDetectT = t;
            const epochs = summary.nodeEpochs.find(e => e.nodeId === receiver.id);
            if (epochs.firstDetectT === null) epochs.firstDetectT = t;
          }
        }
      }
    }
    function replayState(q, epoch = Infinity) {
      const evidence = q._evidence || [], cached = replayCache.get(q);
      const states = cached && cached.anchor === q._anchor && cached.evidence === evidence ?
        cached.states : evidenceStates(q, evidence, c);
      replayCache.set(q, { anchor: q._anchor, evidence, states });
      let s = q._anchor ? { ...q._anchor } : null;
      for (let i = 0; i < evidence.length && evidence[i].epoch <= epoch; i++) s = states[i];
      return s;
    }
    function assimilate(q, m, receiver, t) {
      if (q._anchor && m.epoch <= q._anchor.epoch) {
        if (study) summary.lateReports++;
        event("late-report", t, { actorId: receiver.id, observationId: m.observationId, sourceId: m.sourceId,
          epoch: m.epoch, anchorEpoch: q._anchor.epoch, reason: "Outside bounded replay lag: retained in evidence archive, not fused into newer posterior." });
        return false;
      }
      const estimate = estimateTrack(q, bubbleRules ? m : clone(m), c);
      if (estimate.rejected) {
          event("association-rejected", t, { actorId: receiver.id, contactId: q.id, observationId: m.observationId,
            scanId: m.scanId, reason: "Chronological replay would require posterior speed incompatible with its uncertainty. Evidence archived, posterior unchanged." });
          return false;
      }
      const s = estimate.state;
      q._evidence = estimate.evidence;
      if (estimate.anchor) q._anchor = estimate.anchor;
      indexEvidence(q._evidence, true).posterior = s;
      Object.assign(q, s, { positionSigma: axisSigma(s.covariance), velocitySigma: axisSigma(s.covariance, 2),
        observations: q.observations + 1, deliveredAt: t, receivedAt: m.receivedAt, bearing: m.bearing, channel: m.channel,
        sourceId: m.sourceId, measuredNoise: m.measuredNoise, observationId: m.observationId,
        _measurement: acceptedMeasurement(m, t) });
      if (m.shieldEvidence && (!q.shieldEvidence || m.shieldEvidence.observedAt >= q.shieldEvidence.observedAt))
        q.shieldEvidence = clone(m.shieldEvidence);
      if (c.fairMode) {
        const sizeFix = q._evidence[q._evidence.length - 1];
        for (const key of ["observedExtent", "extentSigma", "extentResolved", "extentEpoch"]) q[key] = sizeFix[key];
      }
      const state = propagateTrackInto(q, t, associationPrediction, c.mu, c.assumedAcceleration, c.trackerMode);
      q.confidence = Math.min(0.95, 0.3 + q.observations * 0.08);
      obsCue(receiver.id, state, m, t);
      return true;
    }
    function obsCue(id, state, m, t) {
      if (c.planStudy || c.fairMode) return;
      observers.get(id).cue = { x: state.x, y: state.y, sourceId: m.sourceId, receivedAt: m.receivedAt, deliveredAt: t };
    }
    function selectPlanCue(receiver, obs, t, task) {
      const state = task.state, group = task.group;
      if (t + 1e-9 < state.nextCue || group.mode !== "auto") return;
      state.nextCue = t + c.sensorCadence;
      const pursuitId = receiver.orders?.navigation.targetId || receiver.guidanceTrackId;
      const pursuit = pursuitId ? resolveDeliveredContact(receiver, pursuitId, fireControlContacts(receiver, obs, t), t)?.id : undefined;
      const tracks = obs.contacts.filter(q => !q.mergedInto && (q.layer ?? 0) === (receiver.layer ?? 0) && q.kind === "track" &&
        (t - q.deliveredAt <= 5 || task.explicit && state.cue?.contactId === q.id && t < state.cueHoldUntil ||
          task.explicit && group.policy === "pursuit" && contactMatchesId(q, pursuit) && t - q.deliveredAt <= 10)).map(q => {
        const state = q.covariance ? propagateTrack(q, t, c.mu, c.assumedAcceleration, c.trackerMode) :
          { x: q.x + q.vx * (t - q.epoch), y: q.y + q.vy * (t - q.epoch), vx: q.vx, vy: q.vy, positionSigma: q.positionSigma };
        const range = Math.hypot(state.x - receiver.x, state.y - receiver.y), defended = missionEphemeris || receiver;
        const dx = state.x - defended.x, dy = state.y - defended.y, distance = Math.hypot(dx, dy);
        const closing = -((state.vx - defended.vx) * dx + (state.vy - defended.vy) * dy) / Math.max(1, distance);
        const urgency = closing > 0 ? 1 / (1 + distance / closing / 6) : 0;
        const dwell = Math.min(8, Math.max(2 * c.sensorCadence, 2 * range / c.c + c.processingLatency + 2 * c.sensorCadence));
        return { q, state, bearing: Math.atan2(state.y - receiver.y, state.x - receiver.x), dwell,
          score: 1 + urgency + Math.min(1, (state.positionSigma || 0) / Math.max(1, range * c.targeterWidth)) };
      });
      const candidates = [...tracks, ...obs.contacts.filter(q => (q.layer ?? 0) === (receiver.layer ?? 0) && q.kind === "bearing" && q.sourceId === receiver.id &&
        t - q.deliveredAt <= 5 && !tracks.some(track => Math.abs(wrapAngle(track.bearing - q.bearing)) < 0.12))
        .map(q => ({ q, bearing: q.bearing,
          dwell: Math.min(8, Math.max(2 * c.sensorCadence, 2 * PLAN_CONTRACT.launchDistance / c.c + c.processingLatency + 2 * c.sensorCadence)),
          score: Number.isFinite(q.measuredSNR) && q.channel !== "incident-beam" ? Math.min(1, q.measuredSNR / (1 + q.measuredSNR)) : 1 }))];
      const held = state.cue && candidates.find(candidate => candidate.q.id === state.cue.contactId);
      if (held && t < state.cueHoldUntil - 1e-9 &&
        !(group.policy === "pursuit" && pursuit && pursuit !== held.q.id)) return;
      for (const candidate of candidates) {
        const last = task.explicit ? state.lastCuedAt[candidate.q.id] : candidate.q.lastCuedAt;
        candidate.revisitAge = Math.max(0, t - (last === undefined ? candidate.q.createdAt : last));
        candidate.overdue = candidate.revisitAge >= 2 * candidate.dwell;
        candidate.claims = 0;
        if (task.explicit && candidate.q.kind === "track") {
          candidate.claims = sensorTasks(receiver, obs).filter(other => other.group.id !== group.id &&
            other.group.mode === "auto" && other.state.cue?.contactId === candidate.q.id &&
            groupStrength(receiver, other.group) > 0).length;
          let baseline = 0;
          for (const peer of obs.sensorCoordination.filter(p => t - p.sentAt <= 10 &&
            (group.policy === "precision" || p.sourceId.localeCompare(receiver.id) < 0)))
            for (const claim of peer.claims) {
              const age = Math.max(0, t - claim.target.epoch);
              if (Math.hypot(candidate.state.x - claim.target.x - claim.target.vx * age,
                candidate.state.y - claim.target.y - claim.target.vy * age) <=
                Math.max(4, 3 * ((candidate.state.positionSigma || 0) + (claim.target.positionSigma || 0)))) {
                candidate.claims++;
                const peerBearing = Math.atan2(candidate.state.y - peer.sendY, candidate.state.x - peer.sendX);
                baseline = Math.max(baseline, Math.abs(Math.sin(candidate.bearing - peerBearing)));
              }
            }
          if (group.policy === "precision") candidate.score += Math.min(4, candidate.state.positionSigma || 0) * (1 + baseline);
        }
      }
      candidates.sort((a, b) => (group.policy === "pursuit" ? +(b.q.id === pursuit) - +(a.q.id === pursuit) : 0) ||
        (task.explicit && group.policy !== "precision" ? a.claims - b.claims : 0) || +b.overdue - +a.overdue ||
        (a.overdue && b.overdue ? b.revisitAge - a.revisitAge : b.score + b.revisitAge / b.dwell - a.score - a.revisitAge / a.dwell) ||
        a.bearing - b.bearing);
      const selected = candidates[0];
      if (!selected) { state.cue = null; return; }
      const previous = state.cue && firstContactById(obs.contacts, state.cue.contactId);
      const rangeHandover = previous && previous.kind === "bearing" && selected.q.kind === "track" &&
        Math.abs(wrapAngle(previous.bearing - selected.bearing)) < c.targeterWidth / 2;
      if (task.explicit) state.lastCuedAt[selected.q.id] = t;
      else { selected.q.lastCuedAt = t; invalidateContactRead(obs); }
      state.cueHoldUntil = t + selected.dwell;
      state.cue = { ...(selected.state || { bearing: selected.bearing }), sourceId: selected.q.sourceId,
        contactId: selected.q.id, receivedAt: selected.q.receivedAt, deliveredAt: t };
      event("targeter-cue", t, { actorId: receiver.id, groupId: group.id, contactId: selected.q.id, bearing: selected.bearing,
        eligibleContactIds: candidates.map(candidate => candidate.q.id), holdUntil: state.cueHoldUntil, dwell: selected.dwell,
        mode: selected.q.kind === "track" && selected.q.observations >= 3 ? "maintenance" : "acquisition",
        handoverFrom: rangeHandover ? previous.id : null,
        reason: "Hold through nominal acquisition/return time; then rank delivered urgency/uncertainty and age, prioritizing overdue revisits. Held tracks propagate continuously; remote bearings cannot cue local optics." });
    }
    function recordTrackEvaluation(q, t) {
      if (!publishDiagnostics) return;
      const state = q.covariance ? propagateTrack(q, t, c.mu, c.assumedAcceleration, c.trackerMode) :
        { x: q.x + q.vx * (t - q.epoch), y: q.y + q.vy * (t - q.epoch) };
      trackEvaluations.push({ kind: "delivered-track", time: t, observerId: q.observerId, contactId: q.id,
        x: state.x, y: state.y, positionSigma: state.positionSigma || q.positionSigma, evidenceEpoch: q.epoch,
        evidenceX: q.x, evidenceY: q.y, observations: q.observations });
    }
    function relay(m, source, t, contact) {
      if (bubbleRules) {
        if (m.sentAt !== undefined || m.kind === "rejected") return;
        const ready = m.deliveredAt;
        const pose = sampleHistory(histories.get(source.id), ready) || source;
        for (const destination of Bubbles.destinations(contactBubbles, bodies, { ...source, ...pose }, ready,
          c.signalPropagation === "instant-v1" ? Infinity : c.c))
          enqueue("report", { ...m, ...destination, sentAt: ready, transport: "bubble" });
        return;
      }
      const link = c.fairMode ? (c.reportLinkByTeam || {})[source.team] || "local" : c.reportLink;
      if (c.fairMode && (c.shareSensorReportsByTeam || {})[source.team] === false) return;
      if (link === "local" || m.sentAt !== undefined || m.kind === "rejected") return;
      for (const [id] of observers) {
        if (id === source.id) continue;
        const receiver = bodies.find(b => b.id === id);
        if ((receiver.layer ?? 0) !== (source.layer ?? 0) || receiver.team !== source.team || c.fairMode && link === "quantum" && (!(source.quantumEndpointCount > 0) || !(receiver.quantumEndpointCount > 0))) continue;
        const transport = c.hybridQuantum && source.quantumEndpointCount > 0 && receiver.quantumEndpointCount > 0 ? "quantum" : link;
        if (pending.length >= pendingCapacity()) throw new Error(`Pending report safety limit exceeded: ${pending.length} queued (limit ${pendingCapacity()}).`);
        enqueue("report", { ...clone(m), ...(contact ? { origin: contact.origin, lineage: contact.lineage } : {}),
          receiverId: id, sentAt: t, sendX: source.x, sendY: source.y,
          deliveredAt: transport === "quantum" ? t + (c.hybridQuantum ? c.processingLatency : 0) : null, transport });
        if (study) summary.reportsSent++;
        event("report-sent", t, { actorId: source.id, sourceId: source.id, receiverId: id, observationId: m.observationId,
          sentAt: t, receivedAt: m.receivedAt, epoch: m.epoch, sendX: source.x, sendY: source.y, transport });
      }
    }
    function radioArrival(message, receiverId, t) {
      if (c.signalPropagation === "instant-v1") {
        const receiver = bodyIndex.get(receiverId);
        return receiver?.alive && (receiver.layer ?? 0) === (message.layer ?? 0) && message.sentAt <= t ? message.sentAt : null;
      }
      const history = histories.get(receiverId), start = Math.max(message.sentAt, t - c.dt);
      const first = sampleHistory(history, start), last = sampleHistory(history, t);
      if (!first || !last || (first.layer ?? 0) !== (message.layer ?? 0) ||
        (last.layer ?? 0) !== (message.layer ?? 0) || (first.segment ?? 0) !== (last.segment ?? 0)) return null;
      const residual = at => {
        const p = sampleHistory(histories.get(receiverId), at);
        return p && (p.layer ?? 0) === (message.layer ?? 0) ? Math.hypot(p.x - message.sendX, p.y - message.sendY) - c.c * (at - message.sentAt) : Infinity;
      };
      if (residual(t) > 1e-8) return null;
      let lo = start, hi = t;
      if (residual(lo) < -1e-8) return null;
      for (let k = 0; k < 30; k++) { const mid = (lo + hi) / 2; if (residual(mid) > 0) lo = mid; else hi = mid; }
      return (lo + hi) / 2;
    }
    let pendingCoordination = [];
    function deliverCoordination(t) {
      const messages = queueArray("coordination");
      for (let i = 0; i < messages.length;) {
        const message = messages[i];
        if (message.deliveredAt === null) {
          const arrival = radioArrival(message, message.receiverId, t);
          if (arrival !== null) message.deliveredAt = arrival + c.processingLatency;
        }
        if (message.deliveredAt === null || message.deliveredAt > t + 1e-9) {
          i++; continue;
        }
        messages.splice(i, 1);
        const obs = observers.get(message.receiverId);
        if (!obs) continue;
        const field = message.kind === "sensor" ? "sensorCoordination" : "coordination";
        const previous = obs[field].find(p => p.sourceId === message.sourceId);
        if (previous && previous.sentAt >= message.sentAt) continue;
        obs[field] = obs[field].filter(p => p.sourceId !== message.sourceId && t - p.sentAt <= 10);
        obs[field].push(message);
        event("coordination-delivered", t, { actorId: message.receiverId, sourceId: message.sourceId,
          sentAt: message.sentAt, deliveredAt: message.deliveredAt, transport: message.transport,
          reason: "Delivered own-capability and target-estimate commitment; no enemy truth identity or kill feedback." });
      }
    }
    function announceCommitment(body, obs, packet, command, t) {
      const link = (c.reportLinkByTeam || {})[body.team] || "local";
      if (link === "local" || !has(body, "warhead") || t + 1e-9 < obs.nextCoordination) return;
      obs.nextCoordination = t + 1;
      const target = packet.tracks.find(q => q.id === command.trackId);
      const recipients = [];
      for (const [id] of observers) {
        const receiver = bodies.find(b => b.id === id);
        if ((receiver.layer ?? 0) !== (body.layer ?? 0) || id === body.id || receiver.team !== body.team || link === "quantum" &&
          (!(body.quantumEndpointCount > 0) || !(receiver.quantumEndpointCount > 0))) continue;
        const transport = c.hybridQuantum && body.quantumEndpointCount > 0 && receiver.quantumEndpointCount > 0 ? "quantum" : link;
        if (pendingCoordination.length >= LIMITS.maxPending) throw new Error("Coordination pending safety limit exceeded.");
        const message = { layer: body.layer ?? 0, sourceId: body.id, receiverId: id, transport, sentAt: t,
          sendX: body.x, sendY: body.y, deliveredAt: transport === "quantum" ? t + c.processingLatency : null,
          own: clone(packet.own), force: { fx: command.fx, fy: command.fy },
          target: target ? clone(target) : null, interceptAt: command.interceptFeasible ? t + command.timeToGo : null };
        enqueue("coordination", message);
        recipients.push(id);
      }
      if (recipients.length) event("coordination-sent", t, { actorId: body.id, receiverIds: recipients, transport: c.hybridQuantum ? "per-recipient paid link" : link,
        contactId: command.trackId || null, interceptAt: command.interceptFeasible ? t + command.timeToGo : null });
    }
    function announceSensorTasks(body, obs, t) {
        const link = (c.reportLinkByTeam || {})[body.team] || "local";
        if (!body.orders?.sensor.groups || link === "local" || !body.alive || t < obs.nextSensorCoordination) return;
        obs.nextSensorCoordination = t + 1;
        const claims = sensorTasks(body, obs).flatMap(task => {
          const q = firstContactById(obs.contacts, task.state.cue?.contactId, null, "track");
          if (!q || !task.group.active || task.group.mode !== "auto" || !groupStrength(body, task.group) ||
            !scheduleOn(task.group.schedule, t)) return [];
          return [{ groupId: task.group.id, target: { x: q.x, y: q.y, vx: q.vx, vy: q.vy,
            epoch: q.epoch, positionSigma: q.positionSigma } }];
        });
        for (const [id] of observers) {
          const receiver = bodies.find(b => b.id === id);
          if ((receiver.layer ?? 0) !== (body.layer ?? 0) || id === body.id || receiver.team !== body.team || link === "quantum" &&
            (!(body.quantumEndpointCount > 0) || !(receiver.quantumEndpointCount > 0))) continue;
          const transport = c.hybridQuantum && body.quantumEndpointCount > 0 && receiver.quantumEndpointCount > 0 ? "quantum" : link;
          if (pendingCoordination.length >= LIMITS.maxPending) throw new Error("Coordination pending safety limit exceeded.");
          enqueue("coordination", { kind: "sensor", layer: body.layer ?? 0, sourceId: body.id, receiverId: id, transport,
            sentAt: t, sendX: body.x, sendY: body.y, claims: clone(claims),
            deliveredAt: transport === "quantum" ? t + c.processingLatency : null });
        }
      }
    // v18: fuse a delivered report's band readout into its contact summary.
    function fuseContactBands(contact, m) {
      if (Spectral && m.spectrum) contact.bands = Spectral.fuseBands(contact.bands, m.spectrum, m.exposureAt ?? m.epoch, m.measuredSNR);
      if (m.kind === "track" && contact._crossFix) {
        delete contact._crossFix; delete contact.crossFix; delete contact.provenance;
      }
    }
    const passivePublisher = { changed: invalidateContactRead,
      newContact(obs, receiver, t) { checkContactCapacity(obs, t, receiver); return newContactId(obs); } };
    // v20: a same-source track this scan could not hold apart from a current
    // return (within that receiver's k·σ resolution) is one smear; retire it into
    // the track that received the return. Rays are not copied across.
    function mergeUnresolvedBearings({ obs, m, assigned }, t) {
      const live = [...assigned].filter(a => !a.mergedInto && a.scanId === m.scanId);
      for (const q of obs.contacts) {
        if (q.kind !== "bearing" || q.channel !== "scout" || q.mergedInto || q._crossFix || assigned.has(q) ||
            q.sourceId !== m.sourceId || (q.layer ?? 0) !== (m.layer ?? 0) || q.scanId === m.scanId ||
            !(m.epoch - (q._passiveRays?.at(-1)?.epoch ?? -Infinity) <= PASSIVE_CROSS_FIX.windowSeconds)) continue;
        const dt = m.epoch - q.epoch;
        if (!(dt >= 0)) continue;
        const predicted = q.bearing + (Number.isFinite(q.bearingRate) ? q.bearingRate * dt : 0);
        let survivor = null, best = Infinity;
        for (const a of live) {
          const d = Math.abs(wrapAngle(a.bearing - predicted));
          if (d <= m.angularResolution && d < best) { best = d; survivor = a; }
        }
        if (!survivor) continue;
        q.mergedInto = survivor.id; q.retiredAt = t;
        survivor.mergedFrom = [...new Set([...(survivor.mergedFrom || []), q.id, ...(q.mergedFrom || [])])].sort();
        q.mergeDiagnostic = survivor.lastMerge = { survivorId: survivor.id, retiredId: q.id, time: t,
          reason: "unresolved-bearing-merge" };
        invalidateContactRead(obs);
      }
    }
    function deliveryBucket(m, create = false) {
      let receiver = deliveryCohorts.get(m.receiverId);
      if (!receiver && create) deliveryCohorts.set(m.receiverId, receiver = new Map());
      if (!receiver) return [];
      const family = m.kind === "bearing" ? m.sourceId : m.kind;
      let source = receiver.get(family);
      if (!source && create) receiver.set(family, source = new Map());
      if (!source) return [];
      let rows = source.get(m.scanId);
      if (!rows && create) source.set(m.scanId, rows = []);
      return rows || [];
    }
    function deliver(t) {
      settleBubblePictures(t);
      const scanAssignments = new Map(), arrivals = new Map(), trackReceivers = new Set();
      const passiveReceivers = new Set(), resolutionScans = new Map();
      if (c.trackerMode === "legacy" && c.reportLink === "local") pending.sort((a, b) =>
        b.observationId - a.observationId);
      const messages = queueArray("report");
      deliveryCohorts = new Map();
      for (const m of messages) deliveryBucket(m, true).push(m);
      for (let i = 0; i < messages.length;) {
        const queued = messages[i], receiver = bodyIndex.get(queued.receiverId) || bodies.find(b => b.id === queued.receiverId);
        if (queued.transport === "em" && queued.deliveredAt === null) {
          // One transmission reaches a receiver once: every report relayed in
          // the same send event shares this exact arrival solution.
          const key = `${receiver.id}|${queued.sentAt}|${queued.sendX}|${queued.sendY}|${queued.layer ?? 0}`;
          if (!arrivals.has(key)) arrivals.set(key, radioArrival(queued, receiver.id, t));
          queued.deliveredAt = arrivals.get(key);
        }
        // A rounded laser opening can precede arrival by one ULP. Keep the
        // original queued until arrival, rather than accepting future evidence.
        if (queued.deliveredAt === null || queued.deliveredAt > t) {
          i++; continue;
        }
        const m = messages.splice(i, 1)[0], obs = observers.get(m.receiverId);
        if (!receiver?.alive || !obs || bubbleRules && !Bubbles.live(receiver) ||
            (!c.fairMode && !has(receiver, "sensor") && !has(receiver, "laser"))) continue;
        if (obs.seen.has(m.observationId)) continue;
        obs.seen.set(m.observationId, t);
        invalidateContactRead(obs);
        if (publishDiagnostics) observations.push({ ...clone(m), controllerAt: t });
        if (m.transport) {
          if (study) {
            summary.reportsDelivered++;
            const epochs = summary.nodeEpochs.find(e => e.nodeId === receiver.id);
            if (epochs.firstReportT === null) epochs.firstReportT = m.deliveredAt;
            const age = m.deliveredAt - m.receivedAt, latency = summary.reportLatency;
            latency.mean = (latency.mean * latency.count + age) / (latency.count + 1); latency.count++; latency.max = Math.max(latency.max, age);
          }
          event("report-delivered", m.deliveredAt, { actorId: receiver.id, sourceId: m.sourceId, receiverId: receiver.id,
            observationId: m.observationId, sentAt: m.sentAt, deliveredAt: m.deliveredAt, controllerAt: t,
            receivedAt: m.receivedAt, epoch: m.epoch, sendX: m.sendX, sendY: m.sendY, transport: m.transport });
        }
        if (m.kind === "rejected") {
          if (study) summary.rejectedRanges++;
          event("range-rejected", t, { actorId: receiver.id, bearing: m.bearing, codedDelay: m.codedDelay, receivedAt: m.receivedAt, reason: "No nonnegative scatter range satisfies the noisy coded-delay ellipse." });
          continue;
        }
        if (m.kind === "bearing") {
          if (!c.planStudy && !c.fairMode && m.sourceId === receiver.id) obs.cue = { bearing: m.bearing, sourceId: m.sourceId, receivedAt: m.receivedAt, deliveredAt: m.deliveredAt };
          let bearingContact;
          if (c.bearingAssociation === BEARING_ASSOCIATION) {
            const key = `bearing:${m.receiverId}:${m.sourceId}:${m.scanId || m.observationId}`;
            if (!scanAssignments.has(key)) {
              const scan = [m, ...(m.scanId ? deliveryBucket(m).filter(report => report !== m && report.receiverId === m.receiverId &&
                report.kind === "bearing" && report.sourceId === m.sourceId && report.scanId === m.scanId && !obs.seen.has(report.observationId) &&
                (report.deliveredAt !== null && report.deliveredAt <= t ||
                  report.transport === "em" && report.sentAt === m.sentAt && report.sendX === m.sendX && report.sendY === m.sendY)) : [])];
              scanAssignments.set(key, associateBearingScan(scan, obs.contacts));
            }
            bearingContact = scanAssignments.get(key).get(m.observationId) || null;
          } else bearingContact = obs.contacts.find(q => (q.layer ?? 0) === (m.layer ?? 0) && q.kind === "bearing" && q.sourceId === m.sourceId &&
            m.epoch - q.epoch <= 180 &&
            (!m.scanId || q.scanId !== m.scanId) && (q.channel === "flash") === (m.channel === "flash") &&
            Math.abs(wrapAngle(q.bearing - m.bearing)) < 0.12);
          if (bearingContact?._crossFix) bearingContact = null;
          if (bearingContact && c.bearingAssociation === BEARING_ASSOCIATION) updateBearingRate(bearingContact, m);
          if (!bearingContact) {
            checkContactCapacity(obs, t, receiver);
            bearingContact = { id: newContactId(obs), kind: "bearing", observerId: receiver.id, createdAt: t,
              x: null, y: null, vx: 0, vy: 0, positionSigma: null, velocitySigma: null, observations: 0 }; obs.contacts.push(bearingContact);
          }
          Object.assign(bearingContact, m, { observerId: receiver.id, confidence: 0.3,
            observations: bearingContact.observations + 1, _measurement: acceptedMeasurement(m, t) });
          fuseContactBands(bearingContact, m);
          bindContactOrigin(bearingContact, m, receiver);
          // v18 only.
          if (Spectral && m.channel === "scout") {
            bearingContact._passiveRays = appendPassiveRay(bearingContact._passiveRays || [], bubbleRules ? m : clone(m), t);
            passiveReceivers.add(obs);
            if (passiveResolutionRules && m.angularResolution > 0) {
              const key = `${m.receiverId}:${m.sourceId}:${m.scanId}`;
              if (!resolutionScans.has(key)) resolutionScans.set(key, { obs, m, assigned: new Set() });
              resolutionScans.get(key).assigned.add(bearingContact);
            }
          }
          if (!m.transport) relay(m, receiver, t, bearingContact);
          event("cue", t, { actorId: receiver.id, contactId: bearingContact.id, observationId: m.observationId, sourceId: m.sourceId,
            bearing: m.bearing, reason: m.channel === "incident-beam" ? "Received directed-energy incidence bearing; unauthenticated, no range or emitter identity." :
              m.sourceId === receiver.id ? "Delivered local passive bearing cues targeting window; no range." : "Remote bearing retained in source frame; no local cue or range fix." });
          continue;
        }
        let best = null, distance = Infinity;
        trackReceivers.add(obs);
        if (c.trackerMode !== "legacy") {
          const key = `${bubbleRules ? Bubbles.groupFor(contactBubbles, m.receiverId).id : m.receiverId}:${m.scanId || m.observationId}`;
          if (!scanAssignments.has(key)) {
            const scan = [m, ...deliveryBucket(m).filter(report => report !== m && report.receiverId === m.receiverId && report.kind === "track" &&
              report.scanId === m.scanId && !obs.seen.has(report.observationId) &&
              (report.deliveredAt !== null && report.deliveredAt <= t ||
                report.transport === "em" && report.sentAt === m.sentAt && report.sendX === m.sendX && report.sendY === m.sendY))];
            activePredictionCursor = 0;
            scanAssignments.set(key, associateScanReturns(scan, obs.contacts.filter(q => !q.mergedInto && q.kind === "track"), (q, epoch) => {
              const earlier = replayState(q, epoch);
              if (!earlier || earlier.epoch > epoch) return null;
              const out = activePredictions[activePredictionCursor] ||= trackScratch();
              activePredictionCursor++;
              return propagateTrackInto(earlier, epoch, out, c.mu, c.assumedAcceleration, c.trackerMode);
            }, c.maxSpeed, (state, epoch) => propagateTrackInto(state, epoch, activePropagation, c.mu, c.assumedAcceleration, c.trackerMode),
              !runtime.eventTypes || runtime.eventTypes.has("association"),
              (state, first, last) => associationForecastReach(state, first, last, c.mu, c.assumedAcceleration, c.trackerMode)));
          }
          const association = scanAssignments.get(key);
          best = association.assignments.get(m.observationId) || null;
          event("association", t, { actorId: receiver.id, observationId: m.observationId, scanId: m.scanId,
            contactId: best ? best.id : null, disposition: best ? "assigned" : "new-contact",
            rejectedGates: association.gates.get(m.observationId),
            policy: "scan-likelihood-v1",
            reason: "Scan-wide sorted uncertainty-penalized likelihood edges, one distinct return per contact per source exposure/channel. Unmatched evidence initializes a separate hypothesis." });
        } else for (const q of obs.contacts) {
          if (q.mergedInto || m.epoch - (q._measurement?.epoch ?? q.epoch) > 180 ||
            (q.layer ?? 0) !== (m.layer ?? 0) || q.kind !== "track" || (c.trackerMode === "legacy" && q.deliveredAt >= m.deliveredAt + 1e-9)) continue;
          const age = m.epoch - q.epoch;
          let predicted = null;
          if (c.trackerMode !== "legacy") {
            const earlier = replayState(q, m.epoch);
            if (earlier && earlier.epoch <= m.epoch) predicted = propagateTrack(earlier, m.epoch, c.mu, c.assumedAcceleration, c.trackerMode);
          }
          const d = predicted ? Math.hypot(m.x - predicted.x, m.y - predicted.y) : Math.hypot(m.x - q.x - q.vx * age, m.y - q.y - q.vy * age);
          const gate = Math.max(6, 4 * (q.positionSigma + m.positionSigma) + c.maxSpeed * Math.min(1, Math.abs(age)));
          if (d < gate && d < distance) { best = q; distance = d; }
        }
        if (!best) {
          checkContactCapacity(obs, t, receiver);
          best = { id: newContactId(obs), layer: m.layer ?? 0, observerId: receiver.id, kind: "track", x: m.x, y: m.y, vx: 0, vy: 0,
            createdAt: t,
            epoch: m.epoch, observations: 0, velocitySigma: c.maxSpeed / 2, positionSigma: m.positionSigma, confidence: 0.3, estimatedDamage: 0 };
          obs.contacts.push(best);
          event("track", t, { actorId: receiver.id, contactId: best.id, reason: "Coded two-leg active return creates a geometrically associated estimate." });
          if (study) {
            summary.tracksCreated++;
            if (summary.firstTrackT === null) summary.firstTrackT = t;
            const epochs = summary.nodeEpochs.find(e => e.nodeId === receiver.id);
            if (epochs.firstTrackT === null) epochs.firstTrackT = t;
          }
        }
        if (c.trackerMode !== "legacy") {
          if (assimilate(best, m, receiver, t)) {
            fuseContactBands(best, m);
            bindContactOrigin(best, m, receiver);
            if (!m.transport) relay(m, receiver, t, best);
            event("detect", t, { actorId: receiver.id, contactId: best.id, observationId: m.observationId,
              sourceId: m.sourceId, scanId: m.scanId, epoch: m.epoch, receivedAt: m.receivedAt, deliveredAt: m.deliveredAt, transmitAt: m.transmitAt,
              codedDelay: m.codedDelay, bearing: m.bearing, positionSigma: best.positionSigma, velocitySigma: best.velocitySigma,
              vx: best.vx, vy: best.vy, trackerMode: c.trackerMode });
            recordTrackEvaluation(best, t);
          } else if (!m.transport) relay(m, receiver, t);
          continue;
        }
        const age = m.epoch - best.epoch;
        if (age > 0.05 && best.observations > 0) {
          const measuredVx = (m.x - best.lastX) / (m.epoch - best.lastEpoch), measuredVy = (m.y - best.lastY) / (m.epoch - best.lastEpoch);
          const velocityGain = best.observations < 3 ? 0.85 : 0.45;
          best.vx += velocityGain * (clamp(measuredVx, -c.maxSpeed, c.maxSpeed) - best.vx);
          best.vy += velocityGain * (clamp(measuredVy, -c.maxSpeed, c.maxSpeed) - best.vy);
          best.velocitySigma = Math.max(0.08, Math.SQRT2 * m.positionSigma / Math.max(0.5, m.epoch - best.lastEpoch));
        }
        const rx = m.x - m.receiverX, ry = m.y - m.receiverY, r = Math.hypot(rx, ry);
        const closing = -((best.vx - receiver.vx) * rx + (best.vy - receiver.vy) * ry) / Math.max(1, r);
        best.observations++;
        Object.assign(best, { x: m.x, y: m.y, epoch: m.epoch, lastX: m.x, lastY: m.y, lastEpoch: m.epoch,
          positionSigma: m.positionSigma, confidence: Math.min(0.95, 0.3 + best.observations * 0.08), bearing: m.bearing,
          receivedAt: m.receivedAt, deliveredAt: m.deliveredAt, measuredNoise: m.measuredNoise, channel: "targeter",
          observationId: m.observationId, _measurement: acceptedMeasurement(m, t) });
        fuseContactBands(best, m);
        bindContactOrigin(best, m, receiver);
        if (!m.transport) relay(m, receiver, t, best);
        best._evidence = insertEvidence((best._evidence || []).filter(fix => fix.epoch >= t - TRACK_COALESCENCE.liveSeconds), m, trackEvidenceOrder);
        indexEvidence(best._evidence, true);
        if (m.shieldEvidence && (!best.shieldEvidence || m.shieldEvidence.observedAt >= best.shieldEvidence.observedAt))
          best.shieldEvidence = clone(m.shieldEvidence);
        event("detect", t, { actorId: receiver.id, contactId: best.id, epoch: m.epoch, receivedAt: m.receivedAt, deliveredAt: m.deliveredAt,
          observationId: m.observationId, sourceId: m.sourceId, transmitAt: m.transmitAt, codedDelay: m.codedDelay, bearing: m.bearing, measuredNoise: m.measuredNoise });
        recordTrackEvaluation(best, t);
      }
      deliveryCohorts = null;
      for (const scan of resolutionScans.values()) mergeUnresolvedBearings(scan, t);
      const passivePictures = new Set();
      for (const obs of passiveReceivers) {
        // Bubble members share obs.contacts; one evaluation updates the whole picture.
        if (passivePictures.has(obs.contacts)) continue;
        passivePictures.add(obs.contacts);
        const receiver = bodyIndex.get(obs.contacts[0]?.observerId);
        if (receiver) publishPassiveFixes(obs, receiver, t, c, passivePublisher);
      }
      const trackPictures = new Map();
      for (const obs of trackReceivers) {
        const { pairs, merges } = coalesceTrackPicture(trackPictures, obs.contacts, t, obs.trackCoalescence,
          (q, at) => q.covariance ? propagateTrack(q, at, c.mu, c.assumedAcceleration, c.trackerMode) : q, bubbleRules,
          (q, epoch) => coalescenceReach(q, epoch, c.mu, c.assumedAcceleration, c.trackerMode));
        obs.trackCoalescence = pairs;
        if (bubbleRules) {
          const owner = obs.contacts[0]?.observerId;
          const group = owner && Bubbles.groupFor(contactBubbles, owner);
          if (group) group.picture.trackCoalescence = pairs;
        }
        for (const merge of merges) {
          for (const shot of obs.commitments || []) if (shot.contactId === merge.retiredId) shot.contactId = merge.survivorId;
          event("track-merged", t, { actorId: obs.contacts.find(q => q.id === merge.survivorId).observerId, ...merge });
        }
      }
      if (c.planStudy || c.fairMode) for (const [id, obs] of observers) {
        const receiver = bodies.find(b => b.id === id);
        for (const task of sensorTasks(receiver, obs)) selectPlanCue(receiver, obs, t, task);
      }
    }
    function bindContactOrigin(contact, measurement, receiver) {
      if (measurement.kind === "track" && [measurement.x, measurement.y, measurement.receiverX, measurement.receiverY].every(Number.isFinite)) {
        contact._measurementRangeObservationId = measurement.observationId;
        contact._measurementRangeEstimateKm = Math.hypot(measurement.x - measurement.receiverX, measurement.y - measurement.receiverY);
      } else {
        delete contact._measurementRangeObservationId;
        delete contact._measurementRangeEstimateKm;
      }
      if (bubbleRules) {
        contact.origin ||= { observerId: measurement.sourceId, trackId: contact.id };
        contact.estimateReceiverId = measurement.sourceId;
        return;
      }
      const origin = measurement.transport ? measurement.origin : { observerId: receiver.id, trackId: contact.id };
      if (!origin) return;
      if (!measurement.transport || !contact.origin) contact.origin = origin;
      contact.estimateReceiverId = origin.observerId;
    }
    function navigateFriendlies(t) {
      if (!c.fairMode) return;
      if (exactAllies) {
        const current = new Map();
        for (const body of bodies) current.set(body.id, body);
        for (const [id, obs] of observers) {
          const receiver = current.get(id);
          if (!receiver) continue;
          let cache = navigationCaches.get(obs);
          if (!cache || cache.navigation !== obs.friendlyNavigation) {
            cache = { navigation: obs.friendlyNavigation, fixes: new Map() };
            for (const fix of cache.navigation) cache.fixes.set(fix.id, fix);
            navigationCaches.set(obs, cache);
          }
          for (const body of bodies) if (body.team === receiver.team && !cache.fixes.has(body.id)) {
            const fix = { id: body.id };
            cache.fixes.set(body.id, fix); cache.navigation.push(fix);
          }
          for (const fix of cache.navigation) {
            const body = current.get(fix.id);
            if (body?.team === receiver.team) {
              fix.layer = body.layer ?? 0;
              fix.x = body.x; fix.y = body.y; fix.vx = body.vx; fix.vy = body.vy;
              fix.radius = body.radius;
              fix.ended = !body.alive;
            } else fix.ended = true;
            fix.epoch = t;
            fix.accelerationBound = 0;
          }
        }
        return;
      }
      const messages = queueArray("navigation");
      for (let i = 0; i < messages.length;) {
        const report = messages[i];
        if (report.deliveredAt > t + 1e-9) { i++; continue; }
        messages.splice(i, 1);
        const obs = observers.get(report.receiverId);
        if (!obs) continue;
        let navigation = obs.friendlyNavigation.find(n => n.id === report.id);
        if (navigation && report.epoch <= navigation.epoch) continue;
        if (report.ended && !navigation) continue;
        if (!navigation) {
          navigation = { id: report.id, radius: report.radius, accelerationBound: report.accelerationBound };
          obs.friendlyNavigation.push(navigation);
        }
        if (report.ended) {
          // Own-hull telemetry ends at its retarded loss/regroup epoch; the
          // last fix is retained as evidence but no longer gates fire.
          Object.assign(navigation, { ended: true, endedAt: report.epoch });
        } else {
          Object.assign(navigation, { layer: report.layer ?? 0, x: report.x, y: report.y, vx: report.vx, vy: report.vy, epoch: report.epoch,
            accelerationBound: report.accelerationBound });
          if (navigation.ended) { delete navigation.ended; delete navigation.endedAt; }
        }
        if (report.ended) event("friendly-navigation-ended", t, { actorId: report.receiverId, friendlyId: report.id,
          epoch: report.epoch, deliveredAt: t,
          reason: "Authenticated own hull telemetry ended (all hardware destroyed or hull regrouped); its last fix no longer gates fire." });
        else event("friendly-navigation", t, { actorId: report.receiverId, friendlyId: report.id, epoch: report.epoch,
          deliveredAt: t, reason: c.signalPropagation === "instant-v1" ?
            "Authenticated hull-radio beacon; same-epoch emission pose plus processing delay, no health/kill report." :
            "Authenticated hull-radio beacon; retarded emission pose plus processing delay, no health/kill report." });
      }
      for (const [id, obs] of observers) {
        if (t + 1e-9 < obs.nextNavigation) continue;
        obs.nextNavigation = t + c.sensorCadence;
        const receiver = bodies.find(b => b.id === id);
        if (!receiver.alive) continue;
        for (const sender of bodies) {
          if (sender.id === id || sender.team !== receiver.team) continue;
          const sample = causalSample(histories.get(sender.id), receiver, t, c.c);
          if (!sample) continue;
          if (!sample.alive) {
            const known = obs.friendlyNavigation.find(n => n.id === sender.id);
            if (!known || known.ended || known.epoch >= sample.epoch ||
                messages.some(m => m.ended && m.receiverId === id && m.id === sender.id)) continue;
            if (pendingNavigation.length >= LIMITS.maxPending) throw new Error("Navigation pending safety limit exceeded.");
            enqueue("navigation", { layer: sample.layer ?? 0, receiverId: id, id: sender.id, ended: true,
              epoch: sample.epoch, deliveredAt: t + c.processingLatency });
            continue;
          }
          if (pendingNavigation.length >= LIMITS.maxPending) throw new Error("Navigation pending safety limit exceeded.");
          enqueue("navigation", { layer: sample.layer ?? 0, receiverId: id, id: sender.id, x: sample.x, y: sample.y, vx: sample.vx, vy: sample.vy,
            epoch: sample.epoch, deliveredAt: t + c.processingLatency, radius: sample.radius ?? sender.radius,
            accelerationBound: sample.navigationAccelerationBound || 0 });
        }
      }
    }
    function launchPayload(carrier, obs, request, t) {
      if (t < (c.weaponsFreeAt || 0)) return;
      if (!request || c.noDefense && carrier.team === "friendly" || !carrier.alive) return;
      const payload = (carrier.payloads || []).find(p => !p.launched && p.body.id === request.reserveId);
      const contact = resolveDeliveredContact(carrier, request.trackId, fireControlContacts(carrier, obs, t), t);
      if (!payload || contact?.kind !== "track" || t - contact.deliveredAt > 8 || contact.observations < 3) return;
      if (bodies.length >= LIMITS.maxBodies) { event("launch-inhibited", t, { actorId: carrier.id, reason: "Body safety cap; purchased payload stays attached." }); return; }
      const parts = carrier.modules.filter(m => m.payloadId === payload.body.id), hull = parts.find(m => m.type === "hull");
      if (!hull || !parts.some(m => m.type !== "hull" && m.hp > 0)) return;
      const child = clone(payload.body), mount = payload.mountAngle || 0, separation = carrier.radius + child.radius + 1e-5;
      child.controller.parameters = { ...child.controller.parameters, defendId: carrier.id };
      Object.assign(child, { x: carrier.x + Math.cos(mount) * separation, y: carrier.y + Math.sin(mount) * separation,
        vx: carrier.vx, vy: carrier.vy, alive: true, birthTime: t, orderEpoch: t });
      child.modules = parts.filter(m => m !== hull).map(m => {
        const part = { ...m, id: m.sourceModuleId || m.id };
        delete part.payloadId; delete part.sourceModuleId; return part;
      });
      if (obs.friendlyNavigation.some(n => {
        if (n.id === carrier.id || n.id === child.id || n.ended ||
          exactAllies && (n.layer ?? 0) !== (child.layer ?? 0)) return false;
        let state = { ...n }, left = Math.max(0, t - n.epoch);
        while (left > 1e-9) { const h = Math.min(0.1, left); state = integrateStep(state, h, c.mu); left -= h; }
        return Math.hypot(state.x - child.x, state.y - child.y) <= n.radius + child.radius +
          0.5 * (n.accelerationBound || 0) * Math.max(0, t - n.epoch) ** 2;
      })) {
        event("launch-inhibited", t, { actorId: carrier.id, reserveId: child.id, reason: "Known attachment release pose overlaps another friendly hull; payload remains attached." });
        return;
      }
      const beforeMass = carrier.mass;
      carrier.modules = carrier.modules.filter(m => m.payloadId !== child.id);
      footprints.get(carrier.id).geometryCount = carrier.modules.filter(m => m.type !== "hull").length;
      refreshGeometry(carrier);
      appendPoint(histories.get(carrier.id), historic(carrier, t));
      payload.launched = true;
      bodies.push(child); initializeBody(child, t);
      const childObserver = observers.get(child.id);
      if (childObserver && !exactAllies) {
        const parentFix = childObserver.friendlyNavigation.find(n => n.id === carrier.id);
        if (parentFix) Object.assign(parentFix, { x: carrier.x, y: carrier.y, vx: carrier.vx, vy: carrier.vy, epoch: t,
          accelerationBound: driveRatedForce(carrier.modules.filter(m => m.type === "drive" && !m.payloadId).length) / carrier.mass });
      }
      if (exactAllies) navigateFriendlies(t);
      else obs.friendlyNavigation.push({ id: child.id, x: child.x, y: child.y, vx: child.vx, vy: child.vy, radius: child.radius, epoch: t,
        accelerationBound: driveRatedForce(child.modules.filter(m => m.type === "drive").length) / child.mass });
      if (study) summary.payloadLaunches++;
      event("payload-launched", t, { actorId: carrier.id, bodyId: child.id, team: child.team, contactId: contact.id,
        beforeMass, carrierMass: carrier.mass, payloadMass: child.mass,
        armed: has(child, "warhead"), selectionMeaning: request.selectionMeaning || null,
        vx: child.vx, vy: child.vy, carrierVx: carrier.vx, carrierVy: carrier.vy,
        reason: "Purchased attached parts detach with their damaged HP and exact carrier velocity; no launch kick or truth-based intercept course." });
    }
    const directionalSystems = ["sensor", "deceiver"];
    function checkTargetDiagnostic(body, obs, part, system, id, t, diagnostics) {
      if (!part.targetId || !resolvedPointing(body, obs, part).unresolved) return diagnostics;
      id ||= `${system}-all`;
      const previous = body.targetingDiagnostics?.find(q => q.system === system && q.id === id && q.targetId === part.targetId);
      const diagnostic = previous || { code: "target-unresolved", system, id, targetId: part.targetId,
        fallback: system === "laser" ? "hold-fire-for-target" : "full-circle-coverage",
        recovery: "Inspect this hull's current delivered contacts and select a current target ID, or clear targetId and use auto/coverage." };
      (diagnostics ||= []).push(diagnostic);
      if (!previous) event("target-unresolved", t, { actorId: body.id, ...diagnostic });
      return diagnostics;
    }
    function directionalOrders(body, obs, t) {
      if (!body.orders) return;
      const order = body.orders;
      let autoSolved = false, autoTarget = undefined, autoHeading = 0;
      const resolvePart = part => {
        if (part.mode === "fixed" || part.mode === "off") return part;
        if (part.mode === "auto" && !part.targetId) {
          if (!autoSolved) {
            const solved = resolvedPointing(body, obs, part);
            autoSolved = true; autoTarget = solved.target; autoHeading = solved.heading;
          }
          pointingScratch.target = autoTarget;
          pointingScratch.unresolved = false;
          pointingScratch.heading = autoTarget ? autoHeading : part.heading;
          pointingScratch.width = part.width;
          return pointingScratch;
        }
        return resolvedPointing(body, obs, part);
      };
      const sensor = resolvePart(order.sensor);
      body.sensorHeading = sensor.heading;
      body.sensorWidth = sensor.width;
      body.shieldEnabled = shieldRaisedAt(body, t);
      if (body.shield) {
        const shield = resolvePart(order.shield);
        body.shield.heading = shield.heading;
        body.shield.width = shield.width;
      }
      const deceiver = resolvePart(order.deceiver);
      body.deceptionHeading = deceiver.heading;
      body.deceptionWidth = deceiver.width;
      body.deceptionMode = order.deceiver.effect;
      body.deceptionTargetId = order.deceiver.signalTargetId === "self" ? body.id : order.deceiver.signalTargetId;
      body.laserHeading = resolvePart(order.laser).heading;
      let diagnostics;
      for (const type of directionalSystems) {
        if (order[type].groups) for (const part of order[type].groups) {
          if (!part.targetId) continue;
          let live = false;
          for (const module of body.modules)
            if (!module.payloadId && module.hp > 0 && part.moduleIds.includes(module.id)) { live = true; break; }
          if (live) diagnostics = checkTargetDiagnostic(body, obs, part, type, part.id, t, diagnostics);
        }
        else if (order[type].targetId) for (const module of body.modules)
          if (!module.payloadId && module.hp > 0 && module.type === type) {
            diagnostics = checkTargetDiagnostic(body, obs, order[type], type, null, t, diagnostics); break;
          }
      }
      for (const module of body.modules) if (!module.payloadId && module.hp > 0 && (module.type === "laser" || module.type === "shield"))
        diagnostics = checkTargetDiagnostic(body, obs, module.mission || order[module.type], module.type, module.id, t, diagnostics);
      if (diagnostics || body.targetingDiagnostics?.length) body.targetingDiagnostics = diagnostics || [];
      appendPoint(histories.get(body.id), historic(body, t));
    }
    const guidanceTrackCache = new WeakMap();
    const guidanceTrackKeys = ["id", "kind", "layer", "x", "y", "vx", "vy", "epoch", "receivedAt", "deliveredAt", "createdAt", "covariance",
      "positionSigma", "velocitySigma", "observations", "confidence", "bearing", "bearingSigma", "sourceId",
      "observedExtent", "extentSigma", "extentResolved", "extentEpoch"];
    guidanceTrackKeys.push("crossFix", "provenance");
    function guidanceTrack(q) {
      const prior = guidanceTrackCache.get(q);
      if (prior && guidanceTrackKeys.every((key, i) => q[key] === prior.values[i])) return prior.snapshot;
      const clean = {};
      for (const key of guidanceTrackKeys) if (q[key] !== undefined)
        clean[key] = typeof q[key] === "object" && q[key] !== null ? clone(q[key]) : q[key];
      clean.ranged = q.kind === "track";
      const snapshot = freeze(clean);
      guidanceTrackCache.set(q, { values: guidanceTrackKeys.map(key => q[key]), snapshot });
      return snapshot;
    }
    const noStationFuse = Object.freeze({});
    function controlBodies(t) {
      if (!c.fairMode) return;
      for (let i = 0, count = bodies.length; i < count; i++) {
        const body = bodies[i];
        if (!body.alive || !body.controller || t + 1e-9 < body.nextGuidance) continue;
        const cadence = body.controller.cadence === undefined ? 0.5 : body.controller.cadence;
        if (!Number.isFinite(cadence) || cadence < c.dt || cadence > 10) throw new Error("Invalid guidance cadence.");
        body.nextGuidance = t + cadence;
        const defendedId = runtime.guidanceFriendlyTarget?.(body, t) ?? body.controller.parameters?.defendId;
        const navMode = body.orders?.navigation?.mode;
        if (exactAllies && defendedId && runtime.guidanceStation && (!navMode || navMode === "coast") && !study &&
            runtime.continuous && runtime.eventTypes && !runtime.eventTypes.has("guidance")) {
          const ownReference = bodyIndex.get(defendedId);
          if (runtime.guidanceStation(body, ownReference?.team === body.team && ownReference.alive ? ownReference : null, t)) {
            commandFuse(body, noStationFuse, t, cadence);
            body.guidanceTrackId = null;
            continue;
          }
        }
        const obs = observers.get(body.id), driveCount = body.modules.filter(m => m.type === "drive" && !m.payloadId && m.hp > 0).length;
        const needsTracks = !runtime.continuous || !runtime.eventTypes || runtime.eventTypes.has("guidance") ||
          runtime.guidanceUsesContacts?.(body) !== false;
        const delivered = needsTracks ? fireControlContacts(body, obs, t) : noContacts;
        let tracks;
        if (bubbleRules && runtime.guidanceAcceptsBubbleContacts && Targeting.isBubbleScoped(delivered)) {
          let hasMerged = false;
          for (let i = 0; i < delivered.length; i++) if (delivered[i].mergedInto) { hasMerged = true; break; }
          tracks = hasMerged ? Targeting.markBubbleScoped(delivered.filter(q => !q.mergedInto)) : delivered;
        } else {
          tracks = delivered.filter(q => !q.mergedInto)
            .map(q => {
              if (!bubbleRules) return guidanceTrack(q);
              const contact = hullContact(q, body, t);
              contact.ranged = q.kind === "track";
              return contact;
            });
        }
        const defended = obs && obs.friendlyNavigation.find(n => n.id === defendedId && (!exactAllies || !n.ended));
        const navigation = body.orders && body.orders.navigation;
        const controller = navigation ? { ...body.controller } : body.controller;
        if (navigation) {
          controller.type = navigation.mode === "burn" ? "coast" : navigation.mode;
          controller.parameters = { ...controller.parameters,
            guidanceTargetId: resolveDeliveredContact(body, navigation.targetId, delivered, t)?.id || navigation.targetId };
        }
        const packet = {
          own: { id: body.id, layer: body.layer ?? 0, layerSegment: body.layerSegment ?? 0, team: body.team, x: body.x, y: body.y, vx: body.vx, vy: body.vy,
          mass: body.mass, radius: body.radius, driveCount,
          ...(c.moduleGroups ? { moduleHealth: ownModuleHealth.get(body) } : {}),
          ...(runtime.guidanceUsesOwnedModules ? { inventory: body.modules } : {}),
          laserCount: body.modules.filter(m => m.type === "laser" && !m.payloadId && m.hp > 0).length,
          laserNextFire: obs?.nextFire ?? t, warhead: has(body, "warhead"),
          maxDriveForce: Math.min(LIMITS.maxThrust, Physical.driveForceLimit(driveCount, navigation?.emergencyPower === true)),
          emergencyDriveForce: Math.min(LIMITS.maxThrust, Physical.driveForceLimit(driveCount, true)) },
        tracks,
        controller, prior: body.controller.prior || c.fairStudy && c.fairStudy.publicPrior || {},
        time: t, defended: defended || null,
        lockedTrackId: body.guidanceTrackId || null,
        peers: obs ? obs.coordination.filter(p => t - p.sentAt <= 10) : [],
        physics: { mu: c.mu, c: c.c, maxSpeed: c.maxSpeed, blastRadius: c.blastRadius, centralRadius: c.centralRadius },
        payloads: (body.payloads || []).map(p => ({ id: p.body.id, standingOrder: p.standingOrder,
          available: !p.launched && body.modules.some(m => m.payloadId === p.body.id && m.hp > 0) })) };
        let command = guidanceController(packet);
        if (navigation && navigation.mode === "burn") {
          const force = t - (body.orderEpoch || 0) < navigation.duration ? packet.own.maxDriveForce * navigation.power : 0;
          command = { ...command, fx: Math.cos(navigation.heading) * force, fy: Math.sin(navigation.heading) * force, mode: "ordered-burn" };
        }
        if (!command || !Number.isFinite(command.fx) || !Number.isFinite(command.fy)) throw new Error("Guidance controller must return finite fx/fy.");
        if (command.trackId && !tracks.some(q => q.id === command.trackId)) throw new Error("Guidance selected an unavailable private contact.");
        // A standing emergency-power order or a controller's per-leg flag
        // raises the clamp to the emergency limit; nothing else does.
        const emergencyPower = command.emergencyPower === true || navigation?.emergencyPower === true;
        const requested = Math.hypot(command.fx, command.fy), limit = emergencyPower ? packet.own.emergencyDriveForce : packet.own.maxDriveForce;
        const scale = requested > 0 ? Math.min(1, limit / requested) : 0;
        body.controlForce = { fx: command.fx * scale, fy: command.fy * scale };
        if (emergencyPower) body.controlEmergency = true; else delete body.controlEmergency;
        commandFuse(body, command, t, cadence);
        body.guidanceTrackId = command.trackId || null;
        if (obs) announceCommitment(body, obs, packet, command, t);
        if (study) summary.guidanceCommands++;
        event("guidance", t, { actorId: body.id, team: body.team, ...body.controlForce, maxDriveForce: limit, driveCount,
          trackId: command.trackId || null, mode: command.mode || body.controller.type,
          timeToGo: command.timeToGo, interceptFeasible: command.interceptFeasible,
          predictedMiss: command.predictedMiss, protectedDeadline: command.protectedDeadline,
          selectionReason: command.selectionReason,
          reportAge: command.reportAge, lastKnown: command.lastKnown,
          selectionMeaning: command.selectionMeaning || null,
          deliveredContactIds: tracks.map(q => q.id), reason: "Sealed local order boundary: own state and delivered evidence only." });
        if (obs) launchPayload(body, obs, command.launch && { ...command.launch, selectionMeaning: command.launchSelectionMeaning }, t);
      }
    }
    // Rules v18 commanded fuse: the warhead's own guidance chooses a detonation epoch
    // from its delivered estimate (never truth), or a player fuse radius restores a
    // fixed-radius proximity trigger. The physical detector and blast law are unchanged.
    function commandFuse(body, command, t, cadence) {
      if (c.fusePolicy === "strike-armed-v1") {
        const arming = command.arming;
        if (arming && (!Number.isFinite(arming.armedAt) || arming.armedAt > t + 1e-9 ||
          !Number.isFinite(arming.startedAt) || arming.startedAt > arming.armedAt ||
          !["terminal", "immediate"].includes(arming.mode) || arming.shipId !== body.id))
          throw new Error("Strike arming requires this hull's mode and elapsed strike epochs.");
        const previous = body.strikeArming;
        if (!arming || !previous || previous.startedAt !== arming.startedAt || previous.contactId !== arming.contactId)
          proximityReturns.delete(body.id);
        body.strikeArming = arming ? clone(arming) : null;
        if (arming && (!previous || previous.startedAt !== arming.startedAt || previous.armedAt !== arming.armedAt))
          event("warhead-armed", arming.armedAt, { actorId: body.id, mode: arming.mode, contactId: arming.contactId,
            ...(arming.mode === "terminal" && command.armingEvidence ? { armingEvidence: command.armingEvidence } : {}) });
      }
      if (command.fuse === undefined && command.fuseRadius === undefined) { delete body.fuseRadius; return; }
      if (!["closest-approach-v1", "strike-armed-v1"].includes(c.fusePolicy))
        throw new Error("Commanded fuses require a commanded fuse policy.");
      if (command.fuseRadius !== undefined) {
        if (!(command.fuseRadius > 0 && command.fuseRadius <= c.blastRadius)) throw new Error("Fuse radius must be positive and fit the blast radius.");
        body.fuseRadius = command.fuseRadius;
      } else delete body.fuseRadius;
      const fuse = command.fuse;
      if (!fuse || !has(body, "warhead") || proximityReturns.has(body.id) ||
        c.fusePolicy === "strike-armed-v1" && !body.strikeArming) return;
      if (!Number.isFinite(fuse.at) || fuse.at < t - 1e-9 || fuse.at > t + cadence + 1e-9)
        throw new Error("A commanded fuse epoch must lie within the current guidance interval.");
      proximityReturns.set(body.id, { targetId: null, sensedAt: t, time: Math.max(t, fuse.at), commanded: true,
        estimatedMiss: Number.isFinite(fuse.estimatedMiss) ? fuse.estimatedMiss : null });
    }
    function fire(receiver, obs, t) {
      receiver.fireControlCounters ||= { startedAt: runtime.startTime || 0, targets: [], omittedEvaluations: 0 };
      receiver.fireControlCounters.moduleTargetCoverage = "module-target-counters-v1";
      return withFriendlyFireNavigation(owner => fireEvaluation(receiver, obs, t, owner));
    }
    // Bounded rows keep decision-relevant targets: emitted pulses, then eligible or specifically blocked
    // tracks, ahead of bearing-only/stale hypotheses that can never qualify without fresh ranging.
    const evidenceOnlyRejections = new Set(["ranged-track-required", "stale-track", "target-layer"]);
    const fireRowRanks = new WeakMap(), fireCounterMaps = new WeakMap();
    const fireRowRank = row => {
      if (row.pulsesEmitted > 0) return 2;
      const cached = fireRowRanks.get(row);
      if (cached !== undefined) return cached;
      let rank = row.eligible > 0 ? 1 : 0;
      if (!rank) for (const reason in row.withheld) {
        if (row.withheld[reason] > 0 && !evidenceOnlyRejections.has(reason)) { rank = 1; break; }
      }
      fireRowRanks.set(row, rank);
      return rank;
    };
    function fireCounterIndex(counters) {
      let map = fireCounterMaps.get(counters);
      if (!map || map.size !== counters.targets.length) {
        map = new Map();
        for (let i = 0; i < counters.targets.length; i++) map.set(counters.targets[i].contactId, counters.targets[i]);
        fireCounterMaps.set(counters, map);
      }
      return map;
    }
    function fireControlRow(receiver, contact, order, t, evidence, visibility, emitted = false, reason = null) {
      const counters = receiver.fireControlCounters;
      const indexMap = fireCounterIndex(counters);
      let row = indexMap.get(contact.id);
      if (!row) {
        if (counters.targets.length >= 64) {
          const rank = emitted ? 2 : reason && !evidenceOnlyRejections.has(reason) ? 1 : 0;
          let index = -1, worst = rank;
          for (let i = 0; i < counters.targets.length; i++) {
            const r = fireRowRank(counters.targets[i]);
            if (r < worst) { worst = r; index = i; if (r === 0) break; }
          }
          if (index < 0) return null;
          const evicted = counters.targets[index];
          counters.omittedEvaluations += evicted.evaluated;
          counters.targets.splice(index, 1);
          indexMap.delete(evicted.contactId);
        }
        row = { contactId: contact.id, pulsesEmitted: 0, evaluated: 0, eligible: 0, withheld: {} };
        counters.targets.push(row);
        indexMap.set(contact.id, row);
        fireRowRanks.set(row, emitted ? 2 : reason && !evidenceOnlyRejections.has(reason) ? 1 : 0);
      }
      const evidenceEpoch = contactEvidenceEpoch(contact);
      Object.assign(row, { at: t, firePolicy: order?.firePolicy || "standard",
        maxEvidenceAge: order?.maxEvidenceAge ?? null, evidenceEpoch,
        evidenceAge: t - evidenceEpoch,
        uncertaintyRadiusKm: evidence?.predictedSigma ?? (Number.isFinite(contact.positionSigma) ?
          Math.hypot(contact.positionSigma, (contact.velocitySigma || 0) * Math.max(0, t - contact.epoch),
            .5 * c.assumedAcceleration * Math.max(0, t - contact.epoch) ** 2) : null) });
      if (evidence?.reach) row.reach = evidence.reach;
      if (visibility?.status === "no-solution") row.occlusion = visibility;
      return row;
    }
    function fireModuleRow(row, id) {
      row.modules ||= {};
      return row.modules[id] ||= { pulsesEmitted: 0, evaluated: 0, eligible: 0, withheld: {} };
    }
    function fireEvaluationCount(counter, eligible, rejection, visibility) {
      counter.evaluated++;
      if (eligible) {
        counter.eligible++;
        if (fireRowRanks.get(counter) === 0) fireRowRanks.set(counter, 1);
      } else {
        const reason = rejection || "no-solution"; counter.withheld[reason] = (counter.withheld[reason] || 0) + 1;
        if (!evidenceOnlyRejections.has(reason) && fireRowRanks.get(counter) === 0) fireRowRanks.set(counter, 1);
        if (visibility?.reason === "target-occluded" && reason !== "target-occluded") {
          counter.withheld["target-occluded"] = (counter.withheld["target-occluded"] || 0) + 1;
          if (fireRowRanks.get(counter) === 0) fireRowRanks.set(counter, 1);
        }
      }
    }
    const centerTrialList = Object.freeze([Object.freeze({ cursor: 0, center: true })]);
    const fireGeometry = new WeakMap(), fireReachWakes = new WeakMap();
    function fireEvaluation(receiver, obs, t, navigationOwner) {
      obs.relayFireState ||= {};
      if (c.moduleGroups && !receiver.moduleActuator) {
        let ready = null;
        for (let i = 0; i < receiver.modules.length; i++) {
          const m = receiver.modules[i];
          if (m.type === "laser" && m.hp > 0 && t + 1e-9 >= (m.nextFire || 0)) {
            if (!ready) ready = [m];
            else ready.push(m);
          }
        }
        if (!ready) return;
        let groupsList;
        if (ready.length === 1) {
          groupsList = [ready];
        } else {
          const firstOrder = ready[0].mission || receiver.orders.laser;
          let singleCohort = firstOrder.firePolicy !== "eliminate";
          if (singleCohort) {
            const firstGroup = ready[0].actuationGroup;
            for (let i = 1; i < ready.length; i++) {
              if (ready[i].actuationGroup !== firstGroup || (ready[i].mission || receiver.orders.laser) !== firstOrder) {
                singleCohort = false; break;
              }
            }
          }
          if (singleCohort) {
            groupsList = [ready];
          } else {
            const cohorts = [];
            for (const m of ready) {
              const order = m.mission || receiver.orders.laser;
              const elim = order.firePolicy === "eliminate";
              const shot = elim ? m.launchedShotIndex || 0 : 0;
              const cursor = elim ? m.laserAimCursor ?? m.launchedShotIndex ?? 0 : 0;
              let bucket = null;
              for (let i = 0; i < cohorts.length; i++) {
                const c = cohorts[i];
                if (c.actuationGroup === m.actuationGroup && c.elim === elim && c.shot === shot &&
                    c.cursor === cursor && (c.order === order || deepEqual(c.order, order))) {
                  bucket = c.list; break;
                }
              }
              if (!bucket) cohorts.push({ actuationGroup: m.actuationGroup, order, elim, shot, cursor, list: bucket = [] });
              bucket.push(m);
            }
            groupsList = cohorts.map(c => c.list);
          }
        }
        for (const hardware of groupsList) {
          const mission = hardware[0].mission || receiver.orders.laser;
          if (!mission.enabled) continue;
          let nextFire = hardware[0].nextFire || 0;
          for (let i = 1; i < hardware.length; i++) {
            const nf = hardware[i].nextFire || 0;
            if (nf < nextFire) nextFire = nf;
          }
          const local = { ...obs, nextFire };
          const actuator = { ...receiver, moduleActuator: true, modules: hardware, shieldModules: receiver.modules,
            orders: { ...receiver.orders, laser: mission }, laserHeading: pointing(receiver, obs, mission, mission.heading, true) };
          fireEvaluation(actuator, local, t, navigationOwner);
          for (const m of hardware) m.nextFire = local.nextFire;
        }
        return;
      }
      const order = receiver.orders && receiver.orders.laser;
      const eliminate = order?.firePolicy === "eliminate";
      if (t < (c.weaponsFreeAt || 0) || order && !order.enabled) return;
      if (order && !scheduleOn(order.schedule, t, c.pulseDuration)) return;
      if (c.noDefense && (!c.fairMode || receiver.team === "friendly") || t + 1e-9 < obs.nextFire || !receiver.alive || !has(receiver, "laser")) return;
      const sourceContacts = fireControlContacts(receiver, obs, t), freshTracks = rangedFreshTracks(sourceContacts, t);
      const relay = obs.relayFireState;
      let hasRelay = false;
      for (const _ in relay) { hasRelay = true; break; }
      let contacts = sourceContacts, sources = null;
      if (hasRelay) {
        let mutated = false;
        for (let i = 0; i < sourceContacts.length; i++) {
          const q = sourceContacts[i];
          let damage = q.estimatedDamage || 0;
          const d0 = relay[q.id];
          if (d0 > damage) damage = d0;
          const aliases = q.aliases;
          if (aliases) for (let j = 0; j < aliases.length; j++) {
            const dj = relay[aliases[j]];
            if (dj > damage) damage = dj;
          }
          const result = q.estimatedDamage === damage ? q : { ...q, estimatedDamage: damage };
          if (result !== q) {
            if (!mutated) {
              mutated = true;
              contacts = sourceContacts.slice(0, i);
              if (bubbleRules || Targeting.isBubbleScoped(sourceContacts)) Targeting.markBubbleScoped(contacts);
              sources = new WeakMap();
            }
            sources.set(result, q);
          }
          if (mutated) contacts.push(result);
        }
      }
      let geometry = bubbleRules && fireGeometry.get(obs.contacts);
      if (!geometry || geometry.epoch !== t) {
        const projections = new Map();
        if (bubbleRules) projections.byId = true;
        projections.returns = new Map();
        geometry = { epoch: t, projections };
        if (bubbleRules) fireGeometry.set(obs.contacts, geometry);
      }
      const distanceProjections = geometry.projections;
      if (obs.commitments.length) {
        let keep = 0;
        for (let i = 0; i < obs.commitments.length; i++) {
          if (t < obs.commitments[i].releaseAt) obs.commitments[keep++] = obs.commitments[i];
        }
        if (keep !== obs.commitments.length) obs.commitments.length = keep;
      }
      const priority = order ? order.priority : c.priority;
      const candidates = [], uncertaintyPolicy = priority === "threat-utility" || priority === "weighted-threat";
      const laserModules = [];
      for (let i = 0; i < receiver.modules.length; i++) {
        const m = receiver.modules[i];
        if (m.type === "laser" && !m.payloadId && m.hp > 0) laserModules.push(m);
      }
      const power = laserModules.length * c.laserPower;
      const energy = power * c.pulseDuration;
      const shotIndex = c.moduleGroups ? laserModules[0]?.launchedShotIndex || 0 : receiver.launchedShotIndex || 0;
      const aimCursor = c.moduleGroups ? laserModules[0]?.laserAimCursor ?? shotIndex : receiver.laserAimCursor ?? shotIndex;
      const actuatorId = c.moduleGroups ? laserModules[0]?.actuationGroup || laserModules[0]?.id : receiver.id;
      const feedbackState = c.moduleGroups ? laserModules[0] : receiver;
      const readRevision = contactReadRevisions.get(bubbleRules ? obs.contacts : observers.get(receiver.id))?.revision;
      let wakes = fireReachWakes.get(feedbackState);
      if (!wakes || wakes.order !== order || wakes.source !== sourceContacts || wakes.revision !== readRevision ||
          wakes.receiverId !== receiver.id || wakes.layer !== receiver.layer || wakes.layerSegment !== receiver.layerSegment) {
        wakes = { order, source: sourceContacts, revision: readRevision, receiverId: receiver.id,
          layer: receiver.layer, layerSegment: receiver.layerSegment, targets: new Map() };
        fireReachWakes.set(feedbackState, wakes);
      }
      let friendlyNavigationCache = null;
      const getFriendlyNavigation = () => {
        if (friendlyNavigationCache) return friendlyNavigationCache;
        const ownHullIds = c.fairMode ? new Set(bodies.filter(b => b.team === receiver.team).map(b => b.id)) : null;
        return friendlyNavigationCache = obs.friendlyNavigation.filter(q => !q.ended && (!ownHullIds || ownHullIds.has(q.id)));
      };
      const matchReceiverId = bubbleRules ? receiver.id : undefined;
      let withheld = "designated-track-not-delivered", occluded, friendlyBlocked;
      const trackMode = order?.mode === "track";
      const queue = trackMode ? [...new Set((order.targetIds || [order.targetId])
        .map(id => resolveDeliveredContact(receiver, id, contacts, t)).filter(Boolean))] : contacts;
      if (trackMode) for (const id of order.targetIds || [order.targetId]) {
        if (queue.some(q => contactMatchesId(q, id, false, matchReceiverId))) continue;
        const row = fireControlRow(receiver, { id }, order, t, undefined, undefined, false, "designated-track-not-delivered");
        if (row) { row.evidenceAge = null; row.evidenceEpoch = null;
          row.withheld["designated-track-not-delivered"] = (row.withheld["designated-track-not-delivered"] || 0) + 1;
          for (const m of laserModules) {
            const module = fireModuleRow(row, m.id);
            module.withheld["designated-track-not-delivered"] = (module.withheld["designated-track-not-delivered"] || 0) + 1;
          } }
        else receiver.fireControlCounters.omittedEvaluations++;
      }
      const queued = trackMode ? new Set(queue.map(contact => contact.id)) : null;
      for (let qi = 0; qi < queue.length; qi++) {
        const contact = queue[qi];
        if (contact.mergedInto) continue;
        if (!trackMode && !(contact.deliveredAt <= t)) continue;
        if ((contact.layer ?? 0) !== (receiver.layer ?? 0)) continue;
        const candidateOrder = trackMode && !contactMatchesId(contact, order.targetId, false, matchReceiverId) ?
          { ...order, targetId: contact.id } : order;
        const trials = eliminate ? laserAimCandidates(shotIndex, aimCursor) : centerTrialList;
        let attempt = 0, presentState, blockedCandidate, clearCandidate = false;
        for (const trial of trials) {
        let rejection, trialEvidence, trialVisibility, eligible = false;
        try {
        const evidence = eliminate ? laserEvidenceSolution(contact, receiver, t, c, candidateOrder, shotIndex, actuatorId, trial.cursor, trial.center) : null;
        trialEvidence = evidence;
        if (evidence) evidence.aimAttempts = ++attempt;
        if (order?.maxEvidenceAge != null && t - contactEvidenceEpoch(contact) > order.maxEvidenceAge) {
          rejection = withheld = "max-evidence-age"; continue;
        }
        if (evidence && !evidence.eligible) { rejection = withheld = evidence.reason; continue; }
        const source = sources ? sources.get(contact) || contact : contact;
        if (!eliminate && !freshTracks.has(source)) {
          rejection = withheld = contact.kind !== "track" || !Number.isFinite(contact.observations) || contact.observations < 2 ?
            "ranged-track-required" : "stale-track"; continue;
        }
        const wake = !eliminate && wakes.targets.get(contact.id);
        if (wake && wake.source === source && wake.covariance === source.covariance && wake.epoch === source.epoch &&
            wake.measurementEpoch === contactEvidenceEpoch(source) && t < wake.at) {
          const predictedRange = unreachableRange(contact, receiver, t, c), age = t - contact.epoch;
          const range = predictedRange ?? Math.hypot(contact.x + contact.vx * age - receiver.x,
            contact.y + contact.vy * age - receiver.y);
          trialEvidence = { reach: { rangeKm: range, limitKm: runtime.beamRange || 2000,
            shortfallKm: Math.max(0, range - (runtime.beamRange || 2000)) } };
          rejection = withheld = "pulse-reach"; continue;
        }
        const intercept = evidence?.intercept || (c.trackerMode === "legacy" ? predictIntercept(contact, receiver, t, c.c) :
          predictOrbitalIntercept(contact, receiver, t, c.c, c.mu, c.assumedAcceleration, c.trackerMode));
        if (!intercept) {
          const age = t - contact.epoch, range = Math.hypot(contact.x + contact.vx * age - receiver.x,
            contact.y + contact.vy * age - receiver.y);
          trialEvidence = { reach: { rangeKm: range, limitKm: runtime.beamRange || 2000,
            shortfallKm: Math.max(0, range - (runtime.beamRange || 2000)) } };
          if (!eliminate && range > (runtime.beamRange || 2000)) wakes.targets.set(contact.id, {
            source, covariance: source.covariance, epoch: source.epoch, measurementEpoch: contactEvidenceEpoch(source),
            at: earliestLaserReach(contact, receiver, t, c, runtime.beamRange || 2000,
              runtime.integrateBody ? runtime.fireReachOwnSpeedBound?.(receiver, t) ?? NaN : c.maxSpeed) });
          rejection = withheld = range > (runtime.beamRange || 2000) ? "pulse-reach" : "no-finite-light-intercept"; continue;
        }
        if (intercept.range > (runtime.beamRange || 2000)) {
          trialEvidence = { ...evidence, reach: { rangeKm: intercept.range, limitKm: runtime.beamRange || 2000,
            shortfallKm: intercept.range - (runtime.beamRange || 2000) } };
          if (!eliminate) wakes.targets.set(contact.id, {
            source, covariance: source.covariance, epoch: source.epoch, measurementEpoch: contactEvidenceEpoch(source),
            at: earliestLaserReach(contact, receiver, t, c, runtime.beamRange || 2000,
              runtime.integrateBody ? runtime.fireReachOwnSpeedBound?.(receiver, t) ?? NaN : c.maxSpeed) });
          rejection = withheld = "pulse-reach"; continue;
        }
        const visibility = laserSolutionOcclusion(receiver, contact, intercept, t, c, {
          obstacles: runtime.targetingObstacles, contacts, friendlies: getFriendlyNavigation(),
          indistinguishable: (a, b, epoch) => indistinguishableTracks(a, b, epoch, distanceProjections) });
        trialVisibility = visibility;
        if (visibility.status === "no-solution") {
          rejection = withheld = visibility.reason; occluded ||= { ...visibility, contactId: contact.id };
          const interposer = laserInterposer(visibility, contacts);
          if (order?.mode === "track" && interposer && !queued.has(interposer.id)) {
            queue.push(interposer); queued.add(interposer.id);
          }
        }
        if (order && Math.abs(wrapAngle(intercept.heading - receiver.laserHeading)) > pointingWidth(receiver, obs, order) / 2) { rejection = withheld = "pointing-arc"; continue; }
        const age = t + intercept.delay - contact.epoch;
        const sigma = evidence?.predictedSigma || intercept.positionSigma || Math.hypot(contact.positionSigma, contact.velocitySigma * age, 0.5 * c.assumedAcceleration * age ** 2);
        trialEvidence = { ...trialEvidence, predictedSigma: sigma };
        const hitProbability = evidence?.hitProbability ?? (1 - Math.exp(-(c.assumedTargetRadius ** 2) / (2 * sigma ** 2)));
        const present = presentState ||= contact.covariance ? propagateTrack(contact, t, c.mu, c.assumedAcceleration, c.trackerMode) :
          { x: contact.x + contact.vx * (t - contact.epoch), y: contact.y + contact.vy * (t - contact.epoch), vx: contact.vx, vy: contact.vy };
        const defended = uncertaintyPolicy && missionEphemeris ? missionEphemeris : receiver;
        const relativeVx = present.vx - defended.vx, relativeVy = present.vy - defended.vy;
        const dx = present.x - defended.x, dy = present.y - defended.y;
        const range = Math.hypot(dx, dy), closing = -(dx * relativeVx + dy * relativeVy) / Math.max(range, 1);
        const shieldEvidence = contact.shieldEvidence;
        const observedShieldFacing = !!(shieldEvidence && shieldEvidence.raised && t - shieldEvidence.observedAt <= 10 &&
          Math.abs(wrapAngle(Math.atan2(receiver.y - present.y, receiver.x - present.x) - shieldEvidence.heading)) <= shieldEvidence.width / 2);
        const shieldPriority = order && order.shieldPriority || "ignore";
        const shieldRank = shieldPriority === "ignore" ? 0 : shieldPriority === "prefer" ? +!observedShieldFacing : +observedShieldFacing;
        const tti = closing > 0 ? range / closing : Infinity;
        const capture = evidence?.capture ?? (1 - Math.exp(-2 * c.assumedTargetRadius ** 2 / beamRadius(intercept.range, c.beamWaist, c.beamDivergence) ** 2));
        if ((!eliminate && (hitProbability < c.hitThreshold || capture * energy < 0.05)) ||
          eliminate && (!(hitProbability * capture * energy > 0) ||
            !Number.isFinite(hitProbability * capture * energy))) {
          rejection = withheld = !eliminate && hitProbability < c.hitThreshold ? "hit-probability-floor" : "no-positive-estimated-harm"; continue;
        }
        if (c.moduleGroups && c.ownShieldBlocksFire && (receiver.shieldModules || receiver.modules).some(m => {
          if (m.type !== "shield" || m.hp <= 0) return false;
          const shieldMission = m.mission || receiver.orders.shield;
          if (!shieldRaisedAt({ ...receiver, moduleActuator: true, orders: { ...receiver.orders,
            laser: m.syncedLaserMission || receiver.orders.laser, shield: shieldMission } }, t, "own-fire")) return false;
          const solved = resolvedPointing(receiver, obs, shieldMission);
          return Math.abs(wrapAngle(intercept.heading - solved.heading)) <= solved.width / 2;
        })) { rejection = withheld = "own-active-shield"; continue; }
        if (!c.moduleGroups && c.ownShieldBlocksFire && receiver.shield && shieldRaisedAt(receiver, t, "own-fire") && has(receiver, "shield") &&
          Math.abs(wrapAngle(intercept.heading - receiver.shield.heading)) <= receiver.shield.width / 2) {
          if (study) summary.fireInhibitions++;
          rejection = "own-active-shield";
          event("fire-inhibited", t, { actorId: receiver.id, contactId: contact.id, reason: "Own active shield covers the outgoing laser bearing; checking other targets or waiting for a shield-open window." });
          continue;
        }
        // Explicit own topology retires hull aliases for committed fire, not
        // sensed contacts or remote kill/health evidence. Standard is unchanged.
        // Projection reuse belongs to this immutable firing evaluation only.
        // Recheck the heading-dependent bound for every target/aim trial.
        const navigation = c.fairMode ? friendlyFireNavigation(receiver, intercept.heading,
          getFriendlyNavigation(), t, c, navigationOwner.cache ||= new Map()) : friendlyEphemerides;
        const obstructions = friendlyBeamObstructions(receiver, intercept.heading, navigation, c);
        if (obstructions.length) {
          rejection = withheld = "friendly-beam-obstruction";
          friendlyBlocked = friendlyBeamDiagnostic(obstructions[0], contact.id, t);
          const row = fireControlRow(receiver, contact, order, t, trialEvidence, trialVisibility, false, rejection);
          if (row) row.friendlyObstruction = friendlyBlocked;
          if (study) summary.fireInhibitions++;
          event("fire-inhibited", t, { actorId: receiver.id, contactId: contact.id, predictedHeading: intercept.heading,
            predictedArrival: t + intercept.delay, obstructions,
            reason: "Swept beam envelope intersects authenticated declared friendly coasting ephemeris. No energy spent; no remote truth/kill feedback." });
          continue;
        }
        const commitment = expectedCommitment(obs.commitments, contact.id, t);
        const candidate = { contact, intercept, hitProbability, sigma, tti, range, capture, evidence, visibility, committedEnergy: commitment,
          observedShieldFacing, shieldRank,
          predictedArrival: t + intercept.delay,
          score: priority === "nearest" ? range : priority === "weakest" ? -contact.estimatedDamage : tti };
        candidate.utility = uncertaintyPolicy ? threatUtility(candidate, energy, commitment) * (shieldRank ? 0.25 : 1) : null;
        if (visibility.status === "no-solution") { blockedCandidate ||= candidate; continue; }
        candidates.push(candidate);
        eligible = true;
        clearCandidate = true;
        break;
        } finally {
          const row = fireControlRow(receiver, contact, order, t, trialEvidence, trialVisibility, false,
            eligible ? "eligible" : rejection || "no-solution");
          if (row) {
            fireEvaluationCount(row, eligible, rejection, trialVisibility);
            for (const m of laserModules) fireEvaluationCount(fireModuleRow(row, m.id), eligible, rejection, trialVisibility);
          } else receiver.fireControlCounters.omittedEvaluations++;
        }
        }
        if (!clearCandidate && blockedCandidate) candidates.push(blockedCandidate);
      }
      candidates.sort((a, b) => uncertaintyPolicy ? b.utility - a.utility || a.contact.id.localeCompare(b.contact.id) :
        a.shieldRank - b.shieldRank || a.score - b.score || a.contact.id.localeCompare(b.contact.id));
      const targetPolicy = laserTargetPolicy(candidates, order, c, matchReceiverId);
      candidates.splice(0, candidates.length, ...targetPolicy.candidates);
      let candidate = candidates[0], selectedProbability = 1, policyDraw = null, probabilities = candidates.map((_, i) => +(i === 0));
      if (!candidate || energy <= 0) {
        // Keep legacy acquisition polling cadence; geometric no-solutions never debit a shot.
        if (!occluded && withheld !== "pulse-reach") {
          obs.nextFire = t + c.laserCadence;
          if (c.moduleGroups) for (const m of laserModules) m.nextFire = obs.nextFire;
        }
        if (candidate) withheld = "zero-pulse-energy";
        const diagnostic = occluded || friendlyBlocked || null;
        const reason = diagnostic?.reason || withheld;
        const key = diagnostic ? `${reason}\0${diagnostic.contactId}\0${diagnostic.blocker.kind}\0${diagnostic.blocker.id}` : reason;
        if ((order?.mode === "track" || diagnostic) && feedbackState.fireWithheldReason !== key) {
          feedbackState.fireWithheldReason = key;
          event("fire-withheld", t, { actorId: receiver.id, contactId: diagnostic?.contactId || order?.targetId, firePolicy: order?.firePolicy || "standard",
            reason, ...(diagnostic ? { solution: diagnostic } : {}) });
        }
        return;
      }
      if (priority === "weighted-threat") {
        probabilities = allocationProbabilities(candidates.map(q => q.utility));
        policyDraw = obs.policyRandom();
        let cumulative = 0, index = candidates.length - 1;
        for (let i = 0; i < candidates.length; i++) {
          cumulative += probabilities[i];
          if (policyDraw < cumulative) { index = i; break; }
        }
        candidate = candidates[index]; selectedProbability = probabilities[index];
      }
      obs.nextFire = t + c.laserCadence;
      if (c.moduleGroups) for (const m of laserModules) m.nextFire = obs.nextFire;
      // The committed emission interval opens any linked sync-open shield on this hull.
      for (const m of laserModules) { m.pulseAt = t; m.pulseEnd = t + c.pulseDuration; }
      emissionEvents.push(Physical.emission("laser", receiver, t, laserModules.map(m => m.id)));
      const fireCounters = receiver.fireControlCounters;
      fireCounters.pulsesEmitted = (fireCounters.pulsesEmitted || 0) + 1;
      fireCounters.modules ||= {};
      for (const m of laserModules) {
        const row = fireCounters.modules[m.id] ||= { pulsesEmitted: 0 };
        row.pulsesEmitted++; row.lastFireAt = t; row.nextFire = obs.nextFire;
      }
      const fireRow = fireControlRow(receiver, candidate.contact, order, t,
        { predictedSigma: candidate.sigma }, candidate.visibility, true);
      if (fireRow) { fireRow.pulsesEmitted++; fireRow.lastFireAt = t;
        for (const m of laserModules) fireModuleRow(fireRow, m.id).pulsesEmitted++;
        fireRow.firedUncertaintyRadiusKm = candidate.sigma;
        fireRow.firedEvidenceAge = t - contactEvidenceEpoch(candidate.contact); fireRow.firstFireAt ??= t; }
      if (c.moduleGroups) for (const m of laserModules) {
        m.launchedShotIndex = (m.launchedShotIndex || 0) + 1;
        if (eliminate) m.laserAimCursor = candidate.evidence.aimSequenceIndex + 1;
      } else {
        receiver.launchedShotIndex = shotIndex + 1;
        if (eliminate) receiver.laserAimCursor = candidate.evidence.aimSequenceIndex + 1;
      }
      delete feedbackState.fireWithheldReason;
      const { intercept, contact, hitProbability } = candidate;
      if (candidate.engagement) event("engaged-interposer", t, { actorId: receiver.id, ...candidate.engagement });
      if (publishDiagnostics) shotEvaluations.push({ kind: "shot-prediction", time: t + intercept.delay, firedAt: t, observerId: receiver.id, contactId: contact.id,
        x: intercept.x, y: intercept.y, evidenceEpoch: contact.epoch, evidenceX: contact.x, evidenceY: contact.y });
      const nextDamage = (contact.estimatedDamage || 0) + energy * hitProbability * candidate.capture;
      if (!bubbleRules && !Object.isFrozen(contact)) contact.estimatedDamage = nextDamage;
      obs.relayFireState[contact.id] = nextDamage;
      const retained = obs.contacts.find(q => q.id === contact.id);
      if (retained && retained !== contact && !Object.isFrozen(retained)) retained.estimatedDamage = nextDamage;
      invalidateContactRead(observers.get(receiver.id));
      const releaseAt = t + 2 * intercept.delay + c.processingLatency + c.sensorCadence;
      const expectedEnergy = energy * hitProbability * candidate.capture;
      const eligibleContactIds = candidates.map(q => q.contact.id);
      const allocationWeights = candidates.map(q => uncertaintyPolicy ? q.utility : null);
      const allocation = publishDiagnostics || !runtime.eventTypes || runtime.eventTypes.has("allocation") ? { time: t, actorId: receiver.id, policy: priority, contactId: contact.id,
        ...(targetPolicy.priorityRestricted ? { priorityRestriction: "prefer-clear-before-interposer" } : {}),
        selectedProbability, policyDraw, probabilityFloor: priority === "weighted-threat" ? 0.05 : 0,
        eligibleContactIds,
        eligible: candidates.map((q, i) => ({ contactId: q.contact.id, weight: uncertaintyPolicy ? q.utility : null,
          observedShieldFacing: q.observedShieldFacing,
          score: Number.isFinite(q.score) ? q.score : null, probability: probabilities[i], hitProbability: q.hitProbability,
          capture: q.capture, tti: Number.isFinite(q.tti) ? q.tti : null, predictedArrival: q.predictedArrival,
          expectedInFlightEnergy: q.committedEnergy })),
        predictedArrival: t + intercept.delay, expectedEnergy, commitmentReleaseAt: releaseAt,
        outstandingCommitments: clone(obs.commitments),
        reason: uncertaintyPolicy ? "Delivered-track expected capture × confidence × urgency, discounted by outstanding expected dose; no physical hit/kill feedback." :
          "Legacy contact-only priority; allocations are logged without changing its ordering.",
      } : null;
      if (publishDiagnostics) contactAllocations.push(allocation);
      obs.commitments.push({ contactId: contact.id, firedAt: t, predictedArrival: t + intercept.delay, releaseAt, expectedEnergy });
      if (publishDiagnostics) {
        let contactEnergy = contactShotEnergy.find(row => row.actorId === receiver.id && row.contactId === contact.id);
        if (!contactEnergy) { contactEnergy = { actorId: receiver.id, contactId: contact.id, shots: 0, energy: 0, expectedEnergy: 0 }; contactShotEnergy.push(contactEnergy); }
        contactEnergy.shots++; contactEnergy.energy += energy; contactEnergy.expectedEnergy += expectedEnergy;
      }
      pulses.push({ id: `pulse-${++pulseCounter}`, layer: receiver.layer ?? 0, actorId: receiver.id, contactId: contact.id, x: receiver.x, y: receiver.y, originX: receiver.x, originY: receiver.y,
        dx: Math.cos(intercept.heading), dy: Math.sin(intercept.heading), energy, firedAt: t, traveled: 0, alive: true, encounters: [],
        emitterModules: c.moduleGroups ? (receiver.shieldModules || receiver.modules).map(m => m.id) : [], hit: false });
      if (truthEnabled()) {
        // Contact identity is intentionally not an authenticated physical ID.
        // This ballistic aim association is diagnostic only, never fire control.
        let nearest = null, aimError = Infinity;
        const truthCandidates = [];
        for (const body of bodies) if (body.alive && body.team !== receiver.team && (body.layer ?? 0) === (receiver.layer ?? 0)) {
          const error = Math.hypot(body.x + body.vx * intercept.delay - intercept.x, body.y + body.vy * intercept.delay - intercept.y);
          truthCandidates.push({ id: body.id, x: body.x, y: body.y, vx: body.vx, vy: body.vy, ballisticAimError: error });
          if (error < aimError) { nearest = body; aimError = error; }
        }
        truthPulses.set(pulses[pulses.length - 1], { shooterModuleIds: laserModules.map(m => m.id), actorId: receiver.id,
          contactId: contact.id, targetId: nearest?.id ?? null, firedAt: t, minDistance: Infinity, closestAt: null, hit: false });
        try { runtime.onTruthEvent("laser-aim", t, { actorId: receiver.id, pulseId: `pulse-${pulseCounter}`,
          shooterModuleIds: laserModules.map(m => m.id), contactId: contact.id,
          aim: { x: intercept.x, y: intercept.y }, origin: { x: receiver.x, y: receiver.y, vx: receiver.vx, vy: receiver.vy },
          lightTime: intercept.delay, range: Math.hypot(intercept.x - receiver.x, intercept.y - receiver.y),
          truthCandidates,
          truthTargetBasis: "nearest-ballistic-to-aim-not-authenticated",
          truthTarget: nearest ? { id: nearest.id, x: nearest.x, y: nearest.y, vx: nearest.vx, vy: nearest.vy,
            layer: nearest.layer ?? 0, ballisticAimError: aimError } : null }, bodies); } catch {}
      }
      if (study) {
        summary.shots++; summary.energyJ += energy;
        summary.teamMetrics[receiver.team].shots++; summary.teamMetrics[receiver.team].energy += energy;
        if (summary.firstFireT === null) summary.firstFireT = t;
        const epochs = summary.nodeEpochs.find(e => e.nodeId === receiver.id);
        if (epochs.firstFireT === null) epochs.firstFireT = t;
      }
      event("fire", t, { actorId: receiver.id, contactId: contact.id, energy, hitProbability, predictedX: intercept.x,
        evidenceEpoch: contactEvidenceEpoch(contact), trackAge: t - contactEvidenceEpoch(contact),
        trackSource: contactSource(contact, receiver.id),
        relayLatency: contact.provenance ? (contact.provenance.availableAt ?? contact.deliveredAt) - contact.provenance.sentAt : 0,
        ...(candidate.engagement ? { engagement: candidate.engagement } : {}),
        ...(order?.targetId && order.targetId !== contact.id && contactMatchesId(contact, order.targetId) ? {
          targetResolution: { requestedId: order.targetId, contactId: contact.id,
            reason: contact.mergedFrom?.includes(order.targetId) ? "merged-contact" : "contact-alias" } } : {}),
        ...(eliminate ? { firePolicy: "eliminate", aimPattern: candidate.evidence.aimPattern, aimSample: candidate.evidence.aimSample,
          aimSequenceIndex: candidate.evidence.aimSequenceIndex, aimNormalizedRadius: candidate.evidence.aimNormalizedRadius,
          aimAngle: candidate.evidence.aimAngle, aimAttempts: candidate.evidence.aimAttempts,
          aimOffset: candidate.evidence.aimOffset,
          predictedSigma: candidate.evidence.predictedSigma, probabilityBasis: candidate.evidence.probabilityBasis, actuatorId, shotIndex,
          emitterLaserModuleIds: laserModules.map(m => m.id) } : {}),
        pulseId: `pulse-${pulseCounter}`,
        predictedY: intercept.y, originX: receiver.x, originY: receiver.y,
        hitEpoch: t + intercept.delay, predictedSigma: candidate.sigma, trackerMode: c.trackerMode,
        selectedProbability, eligibleContactIds, allocationWeights,
        shieldPriority: order && order.shieldPriority || "ignore", observedShieldFacing: candidate.observedShieldFacing,
        expectedInFlightEnergy: candidate.committedEnergy, commitmentReleaseAt: releaseAt,
        priority: c.priority, reason: eliminate ? "Explicit enemy target commitment; speculative Gaussian region sampling, positive estimated harm; no hit/health feedback." :
          "Delivered non-allied track passes physical fire-control gates." });
      if (allocation && (uncertaintyPolicy || c.planStudy)) event("allocation", t, allocation);
    }
    function kill(b, t, reason, cause = {}) {
      if (!b.alive) return;
      const armed = has(b, "warhead");
      const truthLost = truthEnabled() ? b.modules.filter(m => m.hp > 0).map(m => ({ moduleId: m.id, module: m.type })) : null;
      b.alive = false; b.modules.forEach(m => { m.hp = 0; m.alive = false; });
      refreshGeometry(b);
      recordChange(b, t);
      if (truthLost) for (const module of truthLost) try {
        runtime.onTruthEvent("module-destroyed", t, truthDetails({ ...module, bodyId: b.id, reason, ...cause }, t), bodies);
      } catch {}
      if (study) {
        summary.kills++;
        if (reason === "Central-body surface impact.") { summary.centralCrashes++; if (armed) summary.centralWarheadCrashes++; }
        if (b.team === "friendly" && b.kind === "ship") summary.shipsLost++;
        summary.teamMetrics[b.team].hullsLost++;
        if (armed && reason.startsWith("All modules ablated")) summary.neutralizedMissiles++;
      }
      event("kill", t, { bodyId: b.id, reason, ...cause });
    }
    function damage(b, dose, t, pulse, inventory = b.modules) {
      let energy = dose, changed = false, destroyed = false;
      for (const m of inventory) {
        if (m.hp <= 0 || energy <= 0) continue;
        const before = m.hp;
        const ablated = Math.min(m.hp, energy); m.hp -= ablated; energy -= ablated;
        if (truthEnabled()) try { runtime.onTruthEvent("module-damage", t, truthDetails({ actorId: pulse.actorId,
          bodyId: b.id, moduleId: m.id, pulseId: pulse.id ?? null, damage: ablated, beforeHp: before, hp: m.hp,
          incidence: Number.isFinite(pulse.dx) ? { x: -pulse.dx, y: -pulse.dy } : null }, t), bodies); } catch {}
        if (m.hp <= 1e-9) {
          destroyed = true;
          m.hp = 0; m.alive = false;
          event("module-destroyed", t, { actorId: pulse.actorId, bodyId: b.id, module: m.type, moduleId: m.id, payloadId: m.payloadId || null });
          if (m.type === "warhead") {
            if (study) {
              if (!c.fairMode || b.team === "enemy") { summary.neutralizedMissiles++; summary.laserNeutralizations++; }
              summary.teamMetrics[b.team].warheadsNeutralized++;
            }
            event("neutralized", t, { bodyId: b.id, team: b.team, payloadId: m.payloadId || null, actorId: pulse.actorId,
              reason: "Warhead module ablated; inert wreck cannot detonate." });
          }
        }
        changed ||= m.hp < before;
      }
      if (!changed) return;
      if (study) summary.damageEnergy += dose - energy;
      if (destroyed) refreshGeometry(b); else rememberHealth(b);
      recordChange(b, t);
      event("damage", t, { actorId: pulse.actorId, bodyId: b.id, pulseId: pulse.id, energy: dose - energy });
      if (b.modules.every(m => m.hp <= 0)) kill(b, t, "All modules ablated; inert wreck follows its ballistic history.",
        { cause: "laser", actorId: pulse.actorId });
    }
    function blast(missile, target, t, positions, trigger = "contact", simultaneousFuses = new Set(), fusedModules = null) {
      if (!has(missile, "warhead") && !simultaneousFuses.has(missile.id)) return;
      const p = positions.get(missile.id), targetPosition = target && positions.get(target.id);
      emissionEvents.push(Physical.emission("warhead", { ...missile, ...p }, t,
        fusedModules || missile.modules.filter(m => m.type === "warhead" && m.hp > 0).map(m => m.id)));
      const targetInBlast = trigger === "contact" || !!targetPosition && Math.hypot(targetPosition.x - p.x, targetPosition.y - p.y) <= c.blastRadius + target.radius;
      const affected = bodies.filter(b => {
        const q = positions.get(b.id);
        return (b.layer ?? 0) === (missile.layer ?? 0) && b.alive && (Math.hypot(q.x - p.x, q.y - p.y) <= c.blastRadius + b.radius ||
          trigger === "contact" && b.id === target?.id || b.id === missile.id);
      });
      if (study) {
        summary.detonations++;
        summary.teamMetrics[missile.team].detonations++;
        if ((!c.fairMode || missile.team === "enemy") && targetInBlast) summary.penetrations++;
      }
      const commanded = trigger === "proximity" && !target;
      event("blast", t, { actorId: missile.id, bodyId: target?.id ?? null, trigger, affectedBodyIds: affected.map(b => b.id),
        x: p.x, y: p.y, radius: c.blastRadius, ...(commanded ? { fuseMode: "closest-approach" } : {}),
        reason: trigger === "contact" ? "Swept armed-hull contact. Shield cannot stop blast." : commanded ?
          "Own guidance commanded detonation at its estimated closest approach. Shield cannot stop blast; allies can be damaged." :
          "Integral short-range proximity return triggers detonation. Shield cannot stop blast; allies can be damaged." });
      // Operator truth only: the actual distance to the nearest opposing hull at detonation.
      if (truthEnabled()) try {
        let nearest = null;
        for (const b of bodies) {
          const q = positions.get(b.id);
          if (!q || b.team === missile.team || !b.alive || (b.layer ?? 0) !== (missile.layer ?? 0)) continue;
          const distance = Math.hypot(q.x - p.x, q.y - p.y);
          if (!nearest || distance < nearest.distance) nearest = { bodyId: b.id, distance, radius: b.radius };
        }
        runtime.onTruthEvent("warhead-truth", t, { actorId: missile.id, trigger, fuseMode: commanded ? "closest-approach" :
          trigger === "proximity" ? (missile.fuseRadius !== undefined ? "fixed-radius" : "proximity") : "contact",
          nearestOpposingId: nearest?.bodyId ?? null, actualMissDistance: nearest?.distance ?? null,
          withinBlast: !!nearest && nearest.distance <= c.blastRadius + nearest.radius, blastRadius: c.blastRadius,
          basis: "Post-detonation truth: nearest opposing hull, not authenticated as the strike target." }, bodies);
      } catch {}
      for (const b of affected) {
        if (b.alive) {
          if (c.fairMode && b.team !== missile.team && has(b, "warhead") && !simultaneousFuses.has(b.id)) {
            if (study) {
              summary.teamMetrics[b.team].warheadsNeutralized++;
              if (b.team === "enemy") summary.neutralizedMissiles++;
            }
            event("neutralized", t, { actorId: missile.id, bodyId: b.id, team: b.team,
              cause: "opposing-warhead-blast", reason: "Opposing paid interceptor blast disables the armed hull." });
          }
          kill(b, t, b.id === missile.id ? "warhead detonation" : "Within warhead blast radius.",
            { cause: "blast", actorId: missile.id, trigger });
        }
      }
    }
    let proximityReturns = new Map();
    // Work on the accepted step's relative chord; only actual fuse events enter
    // the collision queue. No observation, emission or target identity is used.
    function physicalFuseFraction(a, z, b, q, lo, hi, radius, fixed, impact) {
      if (hi < lo) return Infinity;
      const x = a.x - b.x, y = a.y - b.y, dx = z.x - q.x - x, dy = z.y - q.y - y;
      const v2 = dx * dx + dy * dy, dot = x * dx + y * dy, r2 = radius * radius;
      if (fixed) {
        const lx = x + dx * lo, ly = y + dy * lo, gap = lx * lx + ly * ly - r2;
        if (gap <= 0) return lo;
        const closing = lx * dx + ly * dy, disc = closing * closing - v2 * gap;
        if (!(closing < 0 && disc >= 0)) return Infinity;
        const entry = lo + gap / (-closing + Math.sqrt(disc));
        return entry <= hi ? entry : Infinity;
      }
      const closest = Math.max(lo, v2 > 0 ? -dot / v2 : lo);
      if (closest > hi && !impact) return Infinity;
      const f = Math.min(closest, hi), px = x + dx * f, py = y + dy * f;
      return px * px + py * py <= r2 ? f : Infinity;
    }
    function accountManeuver(b, force, h, mass) {
      if (!study || b.team !== "enemy") return;
      const magnitude = Math.hypot(force.x, force.y), impulse = magnitude * h;
      summary.maneuverImpulse += impulse; summary.maneuverDeltaV += mass > 0 ? impulse / mass : 0;
      if (magnitude > 0) summary.maneuverBurnTime += h;
      summary.peakManeuverForce = Math.max(summary.peakManeuverForce, magnitude);
      summary.peakManeuverAcceleration = Math.max(summary.peakManeuverAcceleration, mass > 0 ? magnitude / mass : 0);
    }
    // Emergency-power heat follows physical drive modules. The burnout
    // threshold is fixed per (seed, module serial); the hazard integral is
    // exact for the step's constant force, so only the reported epoch is
    // rounded to the step end, never the probability.
    let nextDriveSerial = 2 ** 31;
    function driveSerial(m) { return m.serial ??= nextDriveSerial++; }
    function heatDrives(b, force, from, to) {
      const dt = to - from;
      if (!(dt > 0) || !b.alive || !force) return;
      const drives = b.modules.filter(m => m.type === "drive" && !m.payloadId && m.hp > 0);
      if (!drives.length) return;
      const fraction = b.controlEmergency ? Physical.overdriveFraction(Physical.driveThrottle(Math.hypot(force.x, force.y), drives.length)) : 0;
      if (!fraction && !drives.some(m => m.heat)) return;
      const burned = [];
      for (const m of drives) {
        Physical.advanceHeat(m, fraction, dt);
        if (fraction > 0 && m.overdriveExposure >= Physical.burnoutThreshold(c.hazardSeed ?? c.seed, driveSerial(m))) burned.push(m);
      }
      if (!burned.length) return;
      for (const m of burned) {
        m.hp = 0; m.alive = false; m.burnedOutAt = to;
        event("drive-burnout", to, { actorId: b.id, bodyId: b.id, team: b.team, moduleId: m.id, heat: m.heat,
          reason: "Emergency-power heat burned out this drive; it ablates like destroyed hardware." });
      }
      refreshGeometry(b);
      recordChange(b, to);
      if (b.modules.every(m => m.hp <= 0)) kill(b, to, "All modules ablated; inert wreck follows its ballistic history.", { cause: "drive-burnout" });
    }
    const ZERO_FORCE = Object.freeze({ x: 0, y: 0 }), ORIGIN_PT = Object.freeze({ x: 0, y: 0 });
    const advanceHeatScratch = new Map(), advanceOldScratch = new Map(), advanceEndScratch = new Map();
    const advanceOldPool = new Map(), advanceEndPool = new Map(), advanceCollisionsScratch = [];
    const advanceP0 = { x: 0, y: 0 }, advanceP1 = { x: 0, y: 0 };
    let advanceDepth = 0;
    function pulseAllModulesBlocked(pulse, modules) {
      const enc = pulse.encounterModules, emit = pulse.emitterModules;
      const hasEnc = enc && enc.length > 0, hasEmit = emit && emit.length > 0;
      if (!hasEnc && !hasEmit) return false;
      for (let i = 0; i < modules.length; i++) {
        const mid = modules[i].id;
        if (!(hasEnc && enc.includes(mid)) && !(hasEmit && emit.includes(mid))) return false;
      }
      return true;
    }
    function advance(dt, epoch = time, endEpoch = epoch + dt) {
      const topLevel = advanceDepth++ === 0;
      try {
      const time = epoch, revision = ablationRevision, pendingFuses = proximityReturns.size ? new Map(proximityReturns) : null;
      const heatForces = topLevel ? advanceHeatScratch : new Map();
      const old = topLevel ? advanceOldScratch : new Map();
      const end = topLevel ? advanceEndScratch : new Map();
      const collisions = topLevel ? advanceCollisionsScratch : [];
      if (topLevel) {
        heatForces.clear(); old.clear(); end.clear(); collisions.length = 0;
      }
      const advancing = bodies;
      const advancingPulses = pulses;
      const maneuverBefore = study ? Object.fromEntries(["maneuverImpulse", "maneuverDeltaV", "maneuverBurnTime",
        "peakManeuverForce", "peakManeuverAcceleration"].map(key => [key, summary[key]])) : null;
      const maneuverSpans = study ? [] : null;
      for (let i = 0; i < advancing.length; i++) {
        const b = advancing[i];
        let slot;
        if (topLevel) {
          slot = advanceOldPool.get(b.id);
          if (!slot) advanceOldPool.set(b.id, slot = { x: 0, y: 0, vx: 0, vy: 0, layer: 0 });
          slot.x = b.x; slot.y = b.y; slot.vx = b.vx; slot.vy = b.vy; slot.layer = b.layer ?? 0;
        } else {
          slot = { x: b.x, y: b.y, vx: b.vx, vy: b.vy, layer: b.layer ?? 0 };
        }
        old.set(b.id, slot);
      }
      for (let i = 0; i < advancing.length; i++) {
        const b = advancing[i];
        if (b.centralCrash) { end.set(b.id, old.get(b.id)); continue; }
        let s = b, elapsed = 0;
        while (elapsed < dt - 1e-9) {
          let h = dt - elapsed;
          const burns = b.burns;
          if (burns && burns.length) {
            for (let bi = 0; bi < burns.length; bi++) {
              const burn = burns[bi];
              if (burn.start > time + elapsed + 1e-9 && burn.start - time - elapsed < h) h = burn.start - time - elapsed;
              if (burn.end > time + elapsed + 1e-9 && burn.end - time - elapsed < h) h = burn.end - time - elapsed;
            }
          }
          const force = b.alive && has(b, "drive") ? burnForce(b, time + elapsed, c) : ZERO_FORCE;
          if (!heatForces.has(b)) heatForces.set(b, force);
          if (study) {
            accountManeuver(b, force, h, b.mass);
            maneuverSpans.push({ b, force, start: elapsed, h, mass: b.mass });
          }
          s = runtime.integrateBody ? runtime.integrateBody(s, h, time + elapsed, force, b.mass, c.maxSpeed) :
            integrateStep(s, h, c.mu, force, b.mass, c.maxSpeed);
          elapsed += h;
        }
        let endpoint;
        if (topLevel) {
          endpoint = advanceEndPool.get(b.id);
          if (!endpoint) advanceEndPool.set(b.id, endpoint = { x: 0, y: 0, vx: 0, vy: 0, surfaceFraction: undefined });
          endpoint.x = s.x; endpoint.y = s.y; endpoint.vx = s.vx; endpoint.vy = s.vy; endpoint.surfaceFraction = undefined;
        } else {
          endpoint = { x: s.x, y: s.y, vx: s.vx, vy: s.vy };
        }
        end.set(b.id, endpoint);
        b.x = s.x; b.y = s.y; b.vx = s.vx; b.vy = s.vy;
        if (!b.centralCrash && (b.layer ?? 0) === 0) {
          const oldPose = old.get(b.id);
          const crossing = sweptCircle(oldPose, endpoint, ORIGIN_PT, ORIGIN_PT, c.centralRadius + b.radius);
          if (crossing !== null) {
            collisions.push({ f: crossing, type: "central", b });
            if (physicalProximity) endpoint.surfaceFraction = crossing;
          }
          if (runtime.obstacles) for (const obstacle of runtime.obstacles(time, endEpoch, b.layer ?? 0)) {
            if ((b.layer ?? 0) !== (obstacle.layer ?? 0)) continue;
            const f = sweptCircle(oldPose, endpoint, obstacle.from, obstacle.to, obstacle.radius + b.radius);
            if (f !== null) {
              collisions.push({ f, type: "central", b, obstacleId: obstacle.id });
              if (physicalProximity && f < (endpoint.surfaceFraction ?? Infinity)) endpoint.surfaceFraction = f;
            }
          }
        }
      }
      segment = { old, end, start: time, dt };
      for (let pi = 0; pi < advancingPulses.length; pi++) {
        const pulse = advancingPulses[pi];
        if (!pulse.alive) continue;
        const p0x = pulse.x, p0y = pulse.y, p1x = p0x + pulse.dx * c.c * dt, p1y = p0y + pulse.dy * c.c * dt;
        advanceP0.x = p0x; advanceP0.y = p0y; advanceP1.x = p1x; advanceP1.y = p1y;
        const pulseLayer = pulse.layer ?? 0;
        if (runtime.obstacles) for (const obstacle of runtime.obstacles(time, endEpoch, pulseLayer)) {
          if (pulseLayer !== (obstacle.layer ?? 0)) continue;
          const f = sweptCircle(advanceP0, advanceP1, obstacle.from, obstacle.to, obstacle.radius);
          if (f !== null && (!runtime.beamRange || pulse.traveled + c.c * dt * f <= runtime.beamRange))
            collisions.push({ f, type: "occulted", pulse, obstacleId: obstacle.id });
        }
        const width = beamRadius(pulse.traveled + c.c * dt, c.beamWaist, c.beamDivergence);
        for (let bi = 0; bi < advancing.length; bi++) {
          const b = advancing[bi];
          if ((b.layer ?? 0) !== pulseLayer || !b.alive ||
            (!c.moduleGroups && (b.id === pulse.actorId || pulse.encounters.includes(b.id))) ||
            c.moduleGroups && pulseAllModulesBlocked(pulse, b.modules)) continue;
          const a = old.get(b.id), z = end.get(b.id);
          const entry = sweptCircle(advanceP0, advanceP1, a, z, b.radius + 3 * width);
          if (entry === null) continue;
          const rx = p0x - a.x, ry = p0y - a.y;
          const dx = p1x - p0x - (z.x - a.x), dy = p1y - p0y - (z.y - a.y);
          const closest = -(rx * dx + ry * dy) / Math.max(1e-20, dx * dx + dy * dy);
          if (closest > 1 + 1e-10) continue;
          const f = clamp(closest, 0, 1);
          if (runtime.beamRange && pulse.traveled + c.c * dt * f > runtime.beamRange) continue;
          collisions.push({ f, type: "laser", b, pulse, p0: { x: p0x, y: p0y }, p1: { x: p1x, y: p1y }, width });
        }
        pulse.x = p1x; pulse.y = p1y; pulse.traveled += c.c * dt;
      }
      for (const missile of advancing) {
        if (time < (c.weaponsFreeAt || 0)) continue;
        if (c.fusePolicy === "strike-armed-v1" && !missile.strikeArming) continue;
        const pendingFuse = proximityReturns.get(missile.id);
        if (physicalProximity) {
          if (!missile.alive || !has(missile, "warhead") || c.noDefense && missile.team === "friendly") continue;
          const a = old.get(missile.id), z = end.get(missile.id);
          const armedAt = c.fusePolicy === "strike-armed-v1" ? missile.strikeArming.armedAt :
            (missile.birthTime || 0) + c.proximityArmingDelay;
          if (!Number.isFinite(armedAt)) continue;
          const lo = dt > 0 ? Math.max(0, (armedAt - time) / dt) : 0;
          let closest = Infinity;
          if (lo <= 1) for (const target of advancing) {
            if (!target.alive || target.team === missile.team || (target.layer ?? 0) !== (missile.layer ?? 0)) continue;
            const b = old.get(target.id), q = end.get(target.id);
            const contact = sweptCircle(a, z, b, q, missile.radius + target.radius);
            const hi = Math.min(1, z.surfaceFraction ?? Infinity, q.surfaceFraction ?? Infinity, contact ?? Infinity);
            const f = physicalFuseFraction(a, z, b, q, lo, hi,
              Math.min(missile.fuseRadius ?? c.blastRadius, c.blastRadius),
              missile.fuseRadius !== undefined, contact !== null && contact === hi);
            if (f < closest) closest = f;
          }
          if (closest <= 1) collisions.push({ f: closest, type: "proximity", missile, target: missile });
          if (pendingFuse?.commanded && pendingFuse.time <= endEpoch) {
            collisions.push({ f: dt > 0 ? clamp((pendingFuse.time - time) / dt, 0, 1) : 0, type: "proximity", missile,
              target: missile, commanded: true, sensedAt: pendingFuse.sensedAt, estimatedMiss: pendingFuse.estimatedMiss });
            proximityReturns.delete(missile.id);
          }
          continue;
        }
        // A commanded fuse has no target body; the missile stands in for the same-layer check.
        if (pendingFuse?.commanded && pendingFuse.time <= time + dt + 1e-9) {
          const { id } = missile;
          collisions.push({ f: dt > 0 ? clamp((pendingFuse.time - time) / dt, 0, 1) : 0, type: "proximity", missile,
            target: missile, sensedAt: pendingFuse.sensedAt, commanded: true, estimatedMiss: pendingFuse.estimatedMiss });
          proximityReturns.delete(id);
        } else if (pendingFuse && pendingFuse.time <= time + dt + 1e-9 &&
          (missile.layer ?? 0) === (bodies.find(b => b.id === pendingFuse.targetId)?.layer ?? 0)) {
          collisions.push({ f: dt > 0 ? clamp((pendingFuse.time - time) / dt, 0, 1) : 0, type: "proximity", missile,
            target: bodies.find(b => b.id === pendingFuse.targetId), sensedAt: pendingFuse.sensedAt });
          proximityReturns.delete(missile.id);
        }
        if (!missile.alive || !has(missile, "warhead")) continue;
        let proximityCandidate = null;
        for (const target of advancing) {
          if ((target.layer ?? 0) !== (missile.layer ?? 0) || !target.alive || target.team === missile.team || target.id === missile.id) continue;
          const f = sweptCircle(old.get(missile.id), end.get(missile.id), old.get(target.id), end.get(target.id), missile.radius + target.radius);
          if (f !== null) collisions.push({ f, type: "impact", missile, target });
          const armedAt = c.fusePolicy === "strike-armed-v1" ? missile.strikeArming.armedAt :
            (missile.birthTime || 0) + c.proximityArmingDelay;
          const fuseRange = missile.fuseRadius ?? c.proximityRange;
          if (!fuseRange || pendingFuse || c.noDefense && missile.team === "friendly" || armedAt > time + dt) continue;
          const field = deceptionEffect({ ...old.get(missile.id), team: missile.team }, target.id, time);
          const detectionRange = field.attenuation === 0 ? 0 : Math.min(fuseRange,
            Math.sqrt(target.signature * c.signalScale * field.attenuation / (Math.max(1e-12, c.minSNR) * field.noise)));
          if (!(detectionRange > 0)) continue;
          const start = dt > 0 ? clamp((armedAt - time) / dt, 0, 1) : 0;
          const atStart = body => {
            const a = old.get(body.id), z = end.get(body.id);
            return { x: a.x + (z.x - a.x) * start, y: a.y + (z.y - a.y) * start };
          };
          const near = sweptCircle(atStart(missile), end.get(missile.id), atStart(target), end.get(target.id), detectionRange);
          if (near === null) continue;
          const sensedAt = time + dt * (start + (1 - start) * near);
          if (!proximityCandidate || sensedAt < proximityCandidate.sensedAt) proximityCandidate = {
            targetId: target.id, sensedAt,
            // Numerical subdivisions must not create faster proximity-processing opportunities.
            time: Math.max(endEpoch, sensedAt + (c.signalPropagation === "instant-v1" ? 0 : 2 * fuseRange / c.c)),
          };
        }
        if (proximityCandidate) {
          proximityReturns.set(missile.id, proximityCandidate);
        }
      }
      if (collisions.length > 1) collisions.sort(collisionOrder);
      let fuseTime = -Infinity, simultaneousFuses = null, simultaneousWarheads = null;
      let splitAt = null, previousFraction = 0;
      function detectsHull(missile, f) {
        const a = old.get(missile.id), z = end.get(missile.id);
        const r2 = c.blastRadius * c.blastRadius;
        for (const target of advancing) {
          if (!target.alive || target.team === missile.team || (target.layer ?? 0) !== (missile.layer ?? 0)) continue;
          const b = old.get(target.id), q = end.get(target.id);
          const x = a.x - b.x, y = a.y - b.y;
          const dx = x + (z.x - q.x - x) * f, dy = y + (z.y - q.y - y) * f;
          if (dx * dx + dy * dy <= r2) return true;
        }
        return false;
      }
      function updateTruthClosest() {
        if (!truthEnabled()) return;
        for (const pulse of advancingPulses) {
          const diagnostic = truthPulses.get(pulse), target = diagnostic && bodyIndex.get(diagnostic.targetId);
          const a = target && old.get(target.id), z = target && end.get(target.id);
          if (!a || !z || (target.layer ?? 0) !== (pulse.layer ?? 0) || !(dt > 0)) continue;
          const traveled = pulse.traveled - c.c * dt;
          const px = pulse.x - pulse.dx * c.c * dt, py = pulse.y - pulse.dy * c.c * dt;
          const rx = px - a.x, ry = py - a.y;
          const dx = pulse.dx * c.c * dt - z.x + a.x, dy = pulse.dy * c.c * dt - z.y + a.y;
          const fraction = clamp(-(rx * dx + ry * dy) / Math.max(1e-20, dx * dx + dy * dy), 0,
            Math.max(0, Math.min(splitAt ?? 1, ((runtime.beamRange || 2000) - traveled) / (c.c * dt),
              diagnostic.stoppedAt == null ? 1 : (diagnostic.stoppedAt - time) / dt)));
          const distance = Math.hypot(rx + fraction * dx, ry + fraction * dy);
          if (distance < diagnostic.minDistance) {
            diagnostic.minDistance = distance; diagnostic.closestAt = time + dt * fraction;
          }
        }
      }
      function resumeAfterAblation() {
        // Preserve same-epoch fuse/damage ordering, then discard speculative
        // future intersections and resolve only the changed tick's remainder.
        const elapsed = dt * splitAt, t = time + elapsed, remaining = dt - elapsed;
        const fraction = splitAt;
        updateTruthClosest();
        if (truthEnabled()) for (const pulse of advancingPulses) if (!pulse.alive) finishTruthPulse(pulse, t);
        if (study) {
          Object.assign(summary, maneuverBefore);
          for (const span of maneuverSpans)
            if (span.start < elapsed) accountManeuver(span.b, span.force, Math.min(span.h, elapsed - span.start), span.mass);
        }
        for (const b of advancing) {
          if (!b.centralCrash) {
            const a = old.get(b.id), z = end.get(b.id);
            for (const key of ["x", "y", "vx", "vy"]) b[key] = a[key] + (z[key] - a[key]) * fraction;
          }
          heatDrives(b, heatForces.get(b), time, t);
          rechargeShield(b, t);
          appendPoint(histories.get(b.id), historic(b, t));
        }
        recordModules(t);
        for (const pulse of advancingPulses) if (pulse.alive) {
          pulse.x -= pulse.dx * c.c * remaining; pulse.y -= pulse.dy * c.c * remaining;
          pulse.traveled -= c.c * remaining;
        }
        const sensed = [...proximityReturns].filter(([, q]) => q.sensedAt <= t && q.time > t);
        proximityReturns.clear();
        for (const [id, q] of [...(pendingFuses || []), ...sensed]) if (q.time > t) proximityReturns.set(id, q);
        segment = null;
        if (runtime.terminalOnPhysical?.(bodies, t)) {
          runtime.terminalAt = t; runtime.pauseAt = t;
          return;
        }
        if (remaining > 1e-9) advance(remaining, t, endEpoch);
      }
      for (const collision of collisions) {
        if (ablationRevision !== revision && splitAt === null) splitAt = previousFraction;
        if (splitAt !== null && (runtime.terminalOnPhysical ?
          time + dt * collision.f > time + dt * splitAt : collision.f > splitAt + 1e-9)) {
          resumeAfterAblation(); return;
        }
        previousFraction = collision.f;
        const t = time + dt * collision.f;
        if (collision.type === "occulted") {
          if (collision.pulse.alive) {
            collision.pulse.alive = false;
            const diagnostic = truthPulses.get(collision.pulse);
            if (diagnostic) { diagnostic.stoppedAt = t; diagnostic.endedBy = "obstacle"; }
            event("beam-occulted", t, { actorId: collision.pulse.actorId, obstacleId: collision.obstacleId });
          }
          continue;
        }
        if (collision.type === "central") {
          const b = collision.b, a = old.get(b.id), z = end.get(b.id);
          b.impactBodyId = collision.obstacleId;
          kill(b, t, "Central-body surface impact.", { cause: "surface", obstacleId: collision.obstacleId });
          const fraction = collision.f;
          Object.assign(b, { centralCrash: true, x: a.x + (z.x - a.x) * fraction,
            y: a.y + (z.y - a.y) * fraction, vx: 0, vy: 0 });
          event("surface-absorbed", t, { bodyId: b.id, x: b.x, y: b.y,
            reason: "Hull or wreck absorbed at the central-body surface; no through-planet trajectory." });
          continue;
        }
        if (collision.type === "impact" || collision.type === "proximity") {
          if (collision.type === "proximity" && (physicalProximity ? t !== fuseTime : Math.abs(t - fuseTime) > 1e-9)) {
            fuseTime = t;
            simultaneousFuses = new Set(collisions.filter(q => q.type === "proximity" &&
              (physicalProximity ? time + dt * q.f === t : Math.abs(time + dt * q.f - t) <= 1e-9) &&
              q.missile.alive && has(q.missile, "warhead") && (!physicalProximity || detectsHull(q.missile, q.f))).map(q => q.missile.id));
            simultaneousWarheads = new Map(advancing.filter(b => simultaneousFuses.has(b.id))
              .map(b => [b.id, b.modules.filter(m => m.type === "warhead" && m.hp > 0).map(m => m.id)]));
          }
          if (physicalProximity && !simultaneousFuses?.has(collision.missile.id)) {
            if (collision.commanded && collision.missile.alive && has(collision.missile, "warhead"))
              event("warhead-fuse-miss", t, { actorId: collision.missile.id, estimatedMiss: collision.estimatedMiss,
                reason: "No non-allied hull within the physical fuse radius; strike continues." });
            continue;
          }
          if (physicalProximity && !simultaneousWarheads?.get(collision.missile.id)?.length) continue;
          if ((collision.missile.layer ?? 0) !== (collision.target.layer ?? 0)) continue;
          if (collision.type === "proximity" ? !simultaneousFuses?.has(collision.missile.id) :
            !collision.missile.alive || !collision.target.alive || !has(collision.missile, "warhead")) continue;
          const positions = new Map(advancing.map(b => { const a = old.get(b.id), z = end.get(b.id); return [b.id, { x: a.x + (z.x - a.x) * collision.f, y: a.y + (z.y - a.y) * collision.f }]; }));
          if (collision.type === "proximity") event("proximity-trigger", t, physicalProximity ? { actorId: collision.missile.id,
            bodyId: null, detectorRange: c.blastRadius, fuseMode: collision.commanded ? "closest-approach" :
              collision.missile.fuseRadius !== undefined ? "fixed-radius" : "physical-closest-approach",
            reason: "A non-allied hull was physically within blast range." } : collision.commanded ? { actorId: collision.missile.id,
            bodyId: null, sensedAt: collision.sensedAt, fuseMode: "closest-approach", estimatedMiss: collision.estimatedMiss,
            reason: "Own guidance commanded detonation at the estimated closest approach of its delivered track; not a confirmed hit." } :
            { actorId: collision.missile.id,
            bodyId: collision.target.id, sensedAt: collision.sensedAt, detectorRange: collision.missile.fuseRadius ?? c.proximityRange,
            ...(collision.missile.fuseRadius !== undefined ? { fuseMode: "fixed-radius" } : {}),
            reason: "Warhead-local omnidirectional proximity detector with local friendly identification; no long-range track supplied." });
          blast(collision.missile, physicalProximity || collision.commanded ? null : collision.target, t, positions, collision.type === "proximity" ? "proximity" : "contact",
            collision.type === "proximity" ? simultaneousFuses : new Set(),
            collision.type === "proximity" ? simultaneousWarheads.get(collision.missile.id) : null);
          if (physicalProximity) simultaneousWarheads.delete(collision.missile.id);
          continue;
        }
        const { b, pulse, p0, p1 } = collision;
        if (!pulse.alive || !b.alive) continue;
        // Evaluate dose at the closest relative approach, not at the beam skirt entry.
        const a = old.get(b.id), z = end.get(b.id), rx = p0.x - a.x, ry = p0.y - a.y;
        const dx = p1.x - p0.x - (z.x - a.x), dy = p1.y - p0.y - (z.y - a.y);
        const f = clamp(-(rx * dx + ry * dy) / Math.max(1e-20, dx * dx + dy * dy), collision.f, 1);
        const offset = Math.hypot(rx + f * dx, ry + f * dy);
        const range = Math.hypot(p0.x + f * (p1.x - p0.x) - pulse.originX, p0.y + f * (p1.y - p0.y) - pulse.originY);
        const width = beamRadius(range, c.beamWaist, c.beamDivergence);
        const untouched = c.moduleGroups ? b.modules.filter(m => !(pulse.encounterModules || []).includes(m.id) &&
          !(pulse.emitterModules || []).includes(m.id)) : b.modules;
        const capture = beamCaptureFraction(c.moduleGroups ? Physical.radius(untouched) : b.radius, offset, width);
        let dose = pulse.energy * capture;
        pulse.encounters.push(b.id);
        if (c.moduleGroups) {
          pulse.encounterModules ||= [];
          for (const m of untouched) if (!pulse.encounterModules.includes(m.id)) pulse.encounterModules.push(m.id);
        }
        pulse.energy = Math.max(0, pulse.energy - dose);
        if (study) summary.beamEnergyCaptured += dose;
        if (pulse.energy <= 1e-9) {
          if (study) summary.beamEnergyDiscarded += pulse.energy;
          pulse.energy = 0; pulse.alive = false;
          const diagnostic = truthPulses.get(pulse);
          if (diagnostic) { diagnostic.stoppedAt = t; diagnostic.endedBy = "absorbed"; }
        }
        if (dose <= 0) continue;
        // Received light arrives from the emitter: its incidence direction is physically delivered at the
        // struck hull. Range, emitter identity and affiliation are not. Keyed noise leaves shared streams alone.
        const incidence = Math.atan2(-pulse.dy, -pulse.dx) +
          INCIDENCE_BEARING_SIGMA * rng(seedHash(c.seed, `incidence:${b.id}:${pulse.id}`))();
        event("light-received", t, { bodyId: b.id, energy: dose, phenomenon: "directed-energy",
          incidenceBearing: wrapAngle(incidence), incidenceBearingSigma: INCIDENCE_BEARING_SIGMA });
        const struck = observers.get(b.id);
        if (struck) {
          // The same received photons enter ordinary bearing-only fusion: no range, emitter or authentication.
          const exposureId = `${b.id}:incident-beam:${pulse.id}`;
          if (pending.length >= pendingCapacity()) throw new Error(`Pending report safety limit exceeded: ${pending.length} queued (limit ${pendingCapacity()}).`);
          enqueue("report", { observationId: newBubbleObservation(struck),
            kind: "bearing", layer: b.layer ?? 0, observerId: b.id, sourceId: b.id, receiverId: b.id,
            exposureId, scanId: exposureId, exposureAt: t, bearing: wrapAngle(incidence), bearingSigma: INCIDENCE_BEARING_SIGMA,
            receivedAt: t, deliveredAt: t + c.processingLatency, epoch: t, channel: "incident-beam",
            receiverX: a.x + f * (z.x - a.x), receiverY: a.y + f * (z.y - a.y),
            receiverVx: a.vx + f * (z.vx - a.vx), receiverVy: a.vy + f * (z.vy - a.vy) });
        }
        if (dose >= 0.05 && !pulse.hit) { if (study) summary.hits++; pulse.hit = true; }
        event(dose >= 0.05 ? "hit" : "beam-tail", t, { actorId: pulse.actorId, bodyId: b.id, pulseId: pulse.id,
          energy: dose, remainingEnergy: pulse.energy, offset, width,
          reason: "One closest-pass capture per body; residual finite pulse energy continues. Residual transverse profile is approximated as Gaussian." });
        const truthPulse = truthPulses.get(pulse);
        if (truthPulse && dose >= .05) truthPulse.hit = true;
        rechargeShield(b, t);
        if (c.moduleGroups) for (const m of untouched.filter(m => m.type === "shield" && m.hp > 0)) {
          if (dose <= 0) break;
          const mission = m.mission || b.orders.shield, solved = resolvedPointing(b, observers.get(b.id), mission),
            heading = solved.heading, width = solved.width;
          if (!shieldRaisedAt({ ...b, moduleActuator: true, orders: { ...b.orders, laser: m.syncedLaserMission || b.orders.laser, shield: mission } }, t) ||
            Math.abs(wrapAngle(Math.atan2(-pulse.dy, -pulse.dx) - heading)) > width / 2) continue;
          const deflection = shieldDeflection(dose, m.shieldCharge || 0, width);
          m.shieldCharge = Math.max(0, (m.shieldCharge || 0) - deflection.bankCost);
          m.lastHit = t; dose -= deflection.absorbed;
          if (study) summary.deflectedEnergy += deflection.absorbed;
          event("shield", t, { actorId: b.id, bodyId: b.id, moduleId: m.id, pulseId: pulse.id,
            energy: deflection.absorbed, bankCost: deflection.bankCost, capacity: m.shieldCharge });
        }
        if (c.moduleGroups && b.shield) {
          b.shield.capacity = Physical.bank(b.modules, "shield", "shieldCharge");
          b.shield.lastHit = Math.max(-1e9, ...b.modules.filter(m => m.type === "shield").map(m => m.lastHit ?? -1e9));
        }
        if (!c.moduleGroups && b.shield && shieldRaisedAt(b, t) && has(b, "shield") && Math.abs(wrapAngle(Math.atan2(-pulse.dy, -pulse.dx) - b.shield.heading)) <= b.shield.width / 2) {
          const deflection = shieldDeflection(dose, b.shield.capacity, b.shield.width);
          const absorbed = deflection.absorbed;
          b.shield.capacity = Math.max(0, b.shield.capacity - deflection.bankCost); b.shield.lastHit = t; dose -= absorbed;
          if (c.moduleGroups) for (const m of b.modules.filter(m => m.type === "shield" && m.hp > 0)) m.lastHit = t;
          if (study) summary.deflectedEnergy += absorbed;
          event("shield", t, { actorId: b.id, bodyId: b.id, energy: absorbed, bankCost: deflection.bankCost,
            sourceId: pulse.actorId, pulseId: pulse.id,
            arcGain: deflection.gain, referenceWidth: DEFAULTS.shieldWidth, excess: dose, capacity: b.shield.capacity,
            reason: dose > 0 ? "Finite directional capacity saturated." : "Within protected arc; inverse-width deflection cost debited." });
        }
        if (dose > 0) damage(b, dose, t, pulse, untouched);
        if (ablationRevision !== revision && splitAt === null) splitAt = collision.f;
      }
      if (ablationRevision !== revision && splitAt === null) splitAt = previousFraction;
      if (splitAt !== null && splitAt < 1 - 1e-9) { resumeAfterAblation(); return; }
      updateTruthClosest();
      for (const b of advancing) {
        heatDrives(b, heatForces.get(b), time, endEpoch);
        rechargeShield(b, endEpoch);
        appendPoint(histories.get(b.id), historic(b, endEpoch));
        if (runtime.transitionBody) {
          const transition = runtime.transitionBody(b, old.get(b.id), endEpoch);
          if (transition) {
            refreshGeometry(b);
            recordTranslationDamage(b, transition, endEpoch);
            appendPoint(histories.get(b.id), historic(b, endEpoch));
            proximityReturns.delete(b.id);
            const obs = observers.get(b.id);
            if (obs) {
              obs.cue = null;
              for (const task of Object.values(obs.sensorTasks)) task.cue = null;
            }
            b.guidanceTrackId = null;
            event("translation", endEpoch, { actorId: b.id, team: b.team, ...transition });
            b.nextGuidance = endEpoch;
          }
        }
      }
      if (ablationRevision !== revision && runtime.terminalOnPhysical?.(bodies, endEpoch)) {
        runtime.terminalAt = endEpoch; runtime.pauseAt = endEpoch;
      }
      segment = null;
      for (const pulse of advancingPulses) if (pulse.alive && pulse.traveled > (runtime.beamRange || 2000)) {
        pulse.alive = false;
        if (study) { summary.beamEnergyEscaped += pulse.energy; if (!pulse.hit) summary.misses++; }
        event("miss", endEpoch, { actorId: pulse.actorId, contactId: pulse.contactId, pulseId: pulse.id, hit: pulse.hit,
          reason: pulse.hit ? "Residual pulse energy leaves the domain after a physical hit." : "Pulse leaves the domain without a substantial hull hit." });
      }
      for (let i = pulses.length - 1; i >= 0; i--) if (!pulses[i].alive) {
        finishTruthPulse(pulses[i], endEpoch);
        pulses.splice(i, 1);
      }
      if (!c.moduleGroups) for (const obs of observers.values()) {
        if (obs.cue && time - (c.planStudy ? (obs.contacts.find(q => q.id === obs.cue.contactId) || obs.cue).deliveredAt : obs.cue.deliveredAt) > 5) obs.cue = null;
      }
      } finally { advanceDepth--; }
    }
    function immediateTransitions(t) {
      if (!runtime.immediateTransitionBody) return;
      for (const b of bodies) {
        const transition = runtime.immediateTransitionBody(b, t);
        if (!transition) continue;
        refreshGeometry(b);
        recordTranslationDamage(b, transition, t);
        appendPoint(histories.get(b.id), historic(b, t));
        proximityReturns.delete(b.id);
        const obs = observers.get(b.id);
        if (obs) {
          obs.cue = null;
          for (const task of Object.values(obs.sensorTasks)) task.cue = null;
        }
        b.guidanceTrackId = null; b.nextGuidance = t;
        event("translation", t, { actorId: b.id, team: b.team, ...transition });
      }
    }
    const settlementReads = new WeakMap();
    const settlementDerivedFields = new Set(["epoch", "positionSigma", "velocitySigma",
      "stateEpoch", "measurement", "measurementEpoch", "provenance", "_publicationSource"]);
    function settlementContacts(contacts, at) {
      let scope = settlementReads.get(contacts);
      if (!scope) settlementReads.set(contacts, scope = { records: new WeakMap(), contacts: [], at: null });
      if (scope.at === at) return scope.contacts;
      scope.at = at;
      scope.contacts.length = 0;
      for (const q of contacts) {
        if (q.mergedInto) continue;
        let record = scope.records.get(q);
        if (!record) {
          record = { view: {}, prediction: trackScratch() };
          scope.records.set(q, record);
        }
        const view = record.view;
        for (const key in view) if (!settlementDerivedFields.has(key) && !Object.hasOwn(q, key)) delete view[key];
        Object.assign(view, q);
        if (q.kind === "track") {
          if (q.covariance) {
            const pred = propagateTrackInto(q, at, record.prediction, c.mu, c.assumedAcceleration, c.trackerMode);
            view.x = pred.x; view.y = pred.y; view.vx = pred.vx; view.vy = pred.vy;
            view.epoch = pred.epoch; view.positionSigma = pred.positionSigma;
            view.velocitySigma = pred.velocitySigma; view.covariance = pred.covariance;
          } else {
            const age = at - q.epoch;
            view.x += q.vx * age; view.y += q.vy * age; view.epoch = at;
            view.positionSigma = Math.hypot(q.positionSigma, q.velocitySigma * age, c.assumedAcceleration * age ** 2 / 2);
          }
        }
        view.stateEpoch = view.epoch;
        view.measurement = q._measurement;
        view.measurementEpoch = q._measurement?.epoch ?? q.epoch;
        // Persist the first public boundary so cold restore cannot freshen an old receipt.
        if (!q.provenance && q._publicationProvenance?.observationId !== q.observationId)
          q._publicationProvenance = { observationId: q.observationId, value: {
            evidenceId: q.observationId, originId: q.sourceId, observedAt: view.measurementEpoch,
            sentAt: q.deliveredAt, arrivedAt: at, availableAt: at } };
        view.provenance = q.provenance || q._publicationProvenance?.value;
        view._publicationSource = q;
        scope.contacts.push(view);
      }
      return scope.contacts;
    }
    function snapshot(t, settlement = runtime.settlementFrames) {
      settleBubblePictures(t);
      if (exactAllies) navigateFriendlies(t);
      if (settlement && bubbleRules) {
        const owners = [];
        for (const [id, obs] of observers) {
          const body = bodyIndex.get(id);
          body.laserNextFire = obs.nextFire;
          body.receiverIdentityCounters ||= {};
          body.receiverIdentityCounters.contacts = obs.localContactCounter;
          body.receiverIdentityCounters.observations = obs.localObservationCounter;
          body.receiverIdentityCounters.scans = obs.scanCounter;
          owners.push({ id, contacts: settlementContacts(obs.contacts, t) });
        }
        const frame = { time: t, t, bodies, emissionEvents };
        let materialized;
        const materialize = () => materialized ||= snapshot(t, false);
        settlementFrames.set(frame, { owners, materialize,
          project: (contact, id) => projectedContact(contact, id, t) });
        Object.defineProperty(frame, "contacts", { enumerable: true, get: () => materialize().contacts });
        frames.push(frame);
        return frame;
      }
      const contacts = [], windows = [];
      const scoped = runtime.scopedFrames && bubbleRules ? { groups: [], owners: [] } : null;
      const contactGroups = scoped ? new Map() : null;
      for (const [id, obs] of observers) {
        const b = bodies.find(q => q.id === id);
        for (const task of sensorTasks(b, obs)) {
          const wins = windowAt(obs, t, task);
          for (const kind of ["scout", "targeter"]) windows.push({ observerId: id, ownerId: id,
            groupId: task.group.id, groupName: task.group.name, moduleIds: task.group.moduleIds,
            kind, mode: kind, ...wins[kind], active: wins[kind].active && b.alive && has(b, "sensor"),
            dir: wins[kind].heading, halfAngleRad: wins[kind].width / 2, rangeM: 500 });
        }
        let owner;
        if (scoped) {
          let group = contactGroups.get(obs.contacts);
          if (!group) {
            group = { contacts: [], fields: [], owners: [] };
            contactGroups.set(obs.contacts, group); scoped.groups.push(group);
          }
          owner = { id, order: scoped.owners.length, live: Bubbles.live(b), group };
          group.owners.push(owner); scoped.owners.push(owner);
        }
        for (const q of obs.contacts) {
          if (q.mergedInto) continue;
          const stale = t - q.deliveredAt > 10;
          if (stale && !runtime.retainContacts && !(b.orders && b.orders.navigation.mode === "guided" && contactMatchesId(q, b.orders.navigation.targetId))) continue;
          if (scoped) {
            if (owner.group.owners.length === 1) {
              owner.group.contacts.push(projectedContact({ ...q, ownerId: id }, id, t));
              owner.group.fields.push({ receiverId: q.covariance ? q.receiverId : undefined,
                originReceiverId: q.covariance ? q.originReceiverId : undefined,
                originalOriginReceiverId: q.originReceiverId });
            }
          } else contacts.push(projectedContact(hullContact(q, bodyIndex.get(id), t), id, t));
        }
      }
      const truth = bodies.map(b => {
        if (c.moduleGroups) {
          const obs = observers.get(b.id);
          for (const m of b.modules) {
            if (m.type === "laser") m.nextFire ??= obs?.nextFire || t;
            if (m.type === "sensor") m.nextSample ??= obs?.nextSample || t;
            if (m.type === "shield") m.lastHit ??= b.shield?.lastHit ?? -1e9;
          }
        }
        const shield = b.shield ? { ...b.shield, cap: b.shield.capacity, max: b.shield.maxCapacity,
          up: b.alive && has(b, "shield") && shieldRaisedAt(b, t), halfWidthRad: b.shield.width / 2, centerRad: b.shield.heading } : null;
        const observer = observers.get(b.id);
        return { ...b, ...(runtime.continuous ? {
          laserNextFire: observer?.nextFire ?? t,
          ...(observer ? { receiverIdentityCounters: {
            contacts: observer.localContactCounter, observations: observer.localObservationCounter,
            scans: observer.scanCounter } } : {}) } : {}),
          shield, deceptionGroups: deceptionTasks(b, t), pos: [b.x, b.y], vel: [b.vx, b.vy], radiusM: b.radius, side: b.team === "friendly" ? "defender" : "attacker", hp: b.modules.reduce((s, m) => s + m.hp, 0) };
      });
      const beams = pulses.filter(p => p.alive).map(p => ({ ...p, from: [p.originX, p.originY], dir: [p.dx, p.dy], headPos: [p.x, p.y], tailPos: [p.x, p.y], widthM: beamRadius(p.traveled, c.beamWaist, c.beamDivergence), status: "traveling" }));
      const blasts = (runtime.continuous ? recentBlasts : events).filter(e => e.type === "blast" && t - e.time >= 0 && t - e.time < 1).map(e => ({ id: `blast-${e.actorId}`, pos: [e.x, e.y], radiusM: e.radius, age: t - e.time, maxAge: 1 }));
      const frame = copyPublication({ time: t, t, ...(c.signalStrategy ? { signalStrategy: c.signalStrategy } : {}),
        bodies: truth, ...(runtime.scopedFrames ? {} : { contacts }), windows, beams, pulses: beams, sensorCones: windows, blasts,
        emissionEvents: emissionEvents.filter(e => e.time <= t) });
      // SYSTEM reads this projection while the runner is paused. Published
      // contact metadata is replaced, not mutated; escape to a retained view copies.
      if (scoped) {
        publishScopedFrameContacts(frame, scoped);
      } else if (runtime.scopedFrames) frame.contacts = contacts;
      if (settlement !== false || !runtime.settlementFrames) frames.push(frame);
      const replay = liveReplay();
      if (replay) replay.facings.record(frame, bodies.map(b => ({
        id: b.id, facings: replay.combatFacings(b, windows, t, c,
          (part, previous) => pointing(b, observers.get(b.id), part, previous),
          m => shieldRaisedAt({ ...b, moduleActuator: true, orders: { ...b.orders,
            laser: m.syncedLaserMission || b.orders?.laser, shield: m.mission || b.orders?.shield } }, t),
          deceptionTasks(b, t), part => pointingWidth(b, observers.get(b.id), part))
      })));
      return frame;
    }
    function drainDiagnostics() {
      return { frames: frames.splice(0), ...copyPublication({ events: events.splice(0), ...(publishDiagnostics ? { observations: observations.splice(0),
        trackEvaluations: trackEvaluations.splice(0), shotEvaluations: shotEvaluations.splice(0),
        contactAllocations: contactAllocations.splice(0), contactShotEnergy: contactShotEnergy.splice(0) } :
        { diagnosticPublication: "omitted" }) }) };
    }
    function causalRetentionSpan() {
      let retention = Math.max(c.replayLag + 10, ...bodies.map(b => Math.hypot(b.x, b.y) * 4 / c.c + 10));
      if (bodies.some(b => b.layerSegment)) for (const history of histories.values()) {
        // x ↦ x * 4 / c + 10 is monotone, so the largest retained radius gives the same maximum.
        if (history.maxRadius) { retention = Math.max(retention, history.maxRadius() * 4 / c.c + 10); continue; }
        for (let i = 0; i < history.length; i++) {
          const point = history.at(i);
          retention = Math.max(retention, Math.hypot(point.x, point.y) * 4 / c.c + 10);
        }
      }
      return retention;
    }
    function retainCausalHistory() {
      emissionEvents = Physical.retainEmissions(emissionEvents, bodies, time, c.c, bodies.some(b => b.layer !== undefined) ? 16 : 1);
      const cutoff = time - causalRetentionSpan();
      for (const history of [...histories.values(), ...moduleHistories.values()]) {
        if (history.ordinaryHistoryVersion === 1) { history.retainFrom(cutoff); continue; }
        if (history.retainFrom) {
          history.retainFrom(Math.max(history.stats().retainedFrom,
            Math.min(cutoff, history.at(-1)?.time ?? cutoff)));
          continue;
        }
        let cut = 0; while (cut + 1 < history.length && history[cut + 1].time < cutoff) cut++;
        if (cut) history.splice(0, cut);
      }
      for (const trajectory of trajectoryMembers.keys()) trajectory.retainFrom(cutoff);
      if (moduleHistoryStore) {
        indexModuleTrajectories();
        for (const id of moduleTrajectories.keys()) if (!bodies.some(body => body.id === id)) moduleTrajectories.delete(id);
      }
      const inFlight = new Set(pending.map(m => `${m.receiverId}:${m.observationId}`));
      for (const [id, obs] of observers) {
        // Keep the predecessor so historical aperture lookup is continuous.
        let cut = 0; while (cut + 1 < obs.activity.length && obs.activity[cut + 1].time < cutoff) cut++;
        if (cut) obs.activity.splice(0, cut);
        if (!bubbleRules) for (const [observationId, deliveredAt] of obs.seen)
          if (deliveredAt < cutoff && !inFlight.has(`${id}:${observationId}`)) obs.seen.delete(observationId);
        for (const task of Object.values(obs.sensorTasks)) for (const contactId of Object.keys(task.lastCuedAt))
          if (!obs.contacts.some(q => q.id === contactId)) delete task.lastCuedAt[contactId];
      }
      for (let i = recentBlasts.length - 1; i >= 0; i--) if (time - recentBlasts[i].time >= 1) recentBlasts.splice(i, 1);
    }
    // CHECKPOINT RESTORE BEGIN
    function restoreCore() {
      if (!runtime.continuous || !c.fairMode) throw new Error("Checkpoints require a continuous fair battle.");
      const { restoreCheckpoint: checkpoint, entryModuleHistories: seed } = runtime;
      runtime.restoreCheckpoint = runtime.entryModuleHistories = undefined;
      if (![1, 2].includes(checkpoint.version) ||
        !checkpointConfigEqual(checkpoint.config, checkpoint.version === 1 ? { ...input, moduleHistories: seed } : input) ||
        checkpoint.publishDiagnostics !== publishDiagnostics || checkpoint.frameHistory !== (runtime.frameHistory !== false) ||
        !checkpointConfigEqual(checkpoint.policy, { retainContacts: !!runtime.retainContacts,
          beamRange: runtime.beamRange ?? null, eventTypes: runtime.eventTypes ? [...runtime.eventTypes].sort() : null }))
        throw new Error("Combat checkpoint configuration mismatch.");
      const state = CombatCheckpointMod.unpack(checkpoint.state,
        v => v.kind === "normal" ? rng(v.state) : uniformRng(v.state));
      const fields = ["step", "c", "noise", "bodies", "events", "frames", "pulses", "pending", "observations", "diagnostics",
        "trackEvaluations", "shotEvaluations", "recentBlasts", "contactAllocations", "contactShotEnergy", "histories",
        "observers", ...(exactAllies ? [] : ["pendingNavigation"]), "moduleHistories", "footprints", "emissionEvents", "missionEphemeris",
        "friendlyEphemerides", "contactCounter", "pulseCounter", "observationCounter", "time", "nextFrame",
        "segment", "ablationRevision", "pendingCoordination", "proximityReturns", "emptyModuleTasks", "measurementApertures", "observationOriginIds",
        ...(bubbleRules ? ["contactBubbles"] : [])];
      if (!state || Object.keys(state).length !== fields.length || fields.some(key => !Object.hasOwn(state, key)) ||
        !Number.isSafeInteger(state.step) || state.step < 0 ||
        (!Number.isFinite(state.time) || state.time < (runtime.startTime || 0)) ||
        !Array.isArray(state.bodies) || !(state.observers instanceof Map) || !(state.histories instanceof Map) ||
        !checkpointConfigEqual(withoutEntryHistories(state.c), input) ||
        ["pulses", "pending", "pendingCoordination", ...(exactAllies ? [] : ["pendingNavigation"]), "emissionEvents", "frames", "events", "recentBlasts"]
          .some(key => !Array.isArray(state[key])) ||
        ["moduleHistories", "footprints", "proximityReturns"].some(key => !(state[key] instanceof Map)) ||
        !Array.isArray(state.emptyModuleTasks) || state.emptyModuleTasks.length !== 0 ||
        !Array.isArray(state.measurementApertures) || state.measurementApertures.length > 128 ||
        state.measurementApertures.some(ids => !Array.isArray(ids) || ids.length > 128 || ids.some(id =>
          !(typeof id === "string" || Number.isSafeInteger(id) && id > 0))) ||
        ["contactCounter", "pulseCounter", "observationCounter", "ablationRevision"].some(key =>
          !Number.isSafeInteger(state[key]) || state[key] < 0) ||
        typeof state.noise !== "function" ||
        new Set(state.bodies.map(b => b.id)).size !== state.bodies.length ||
        state.bodies.some(b => typeof b.id !== "string" || !Array.isArray(b.modules)) ||
        [...state.observers.keys()].some(id => !state.bodies.some(b => b.id === id)))
        throw new Error("Invalid combat checkpoint boundary.");
      ({ noise, bodies, events, frames, pulses, pending, observations, diagnostics, trackEvaluations, shotEvaluations,
        recentBlasts, contactAllocations, contactShotEnergy, histories, observers, pendingNavigation = [], moduleHistories,
        footprints, emissionEvents, missionEphemeris, friendlyEphemerides, contactCounter, pulseCounter,
        observationCounter, time, nextFrame, segment, ablationRevision, pendingCoordination, proximityReturns, emptyModuleTasks, measurementApertures } = state);
      c = withoutEntryHistories(state.c);
      if (moduleHistoryStore) {
        moduleTrajectories = new Map();
        for (const history of moduleHistories.values()) {
          const span = history.entries().at(-1);
          if (span) moduleTrajectories.set(span.state.groupId, span.trajectory);
        }
        indexModuleTrajectories();
      }
      Object.freeze(emptyModuleTasks);
      if (bubbleRules) contactBubbles = state.contactBubbles;
      observationOriginIds = state.observationOriginIds;
      observationOrigins = bubbleRules ? contactBubbles : { ids: observationOriginIds };
      for (const ids of measurementApertures) Object.freeze(ids);
      indexedBodies(true);
      runtime.pauseAt = time;
      for (const b of bodies) rememberHealth(b);
      return state.step;
    }
    const firstStep = restoring ? restoreCore() : 0;
    // CHECKPOINT RESTORE END
    let ordinaryEpoch = restoring ? time : runtime.startTime || 0;
    settleBubblePictures(ordinaryEpoch);
    if (!restoring) for (const seed of c.contactSeeds || []) {
      const obs = observers.get(seed.receiverId);
      if (!obs) continue;
      for (const contact of seed.contacts) {
        const q = clone(contact);
        if (q.kind === "track") {
          const posterior = q._evidence?.length ? evidenceStates(q, q._evidence, c).at(-1) : q._anchor;
          if (posterior) Object.assign(q, posterior);
          else if (q.covariance) q._anchor = { x: q.x, y: q.y, vx: q.vx, vy: q.vy,
            epoch: q.epoch, covariance: q.covariance };
        }
        q._measurement = q.measurement || acceptedMeasurement(q, q.deliveredAt);
        delete q.measurement; delete q.measurementEpoch; delete q.stateEpoch;
        delete q.evidenceIds; delete q.evidenceIdsOmitted;
        q.createdAt ??= q.deliveredAt;
        q.estimatedDamage ??= 0;
        q.observations ??= 0;
        obs.contacts.push(q);
        for (const m of q._evidence || [q._measurement]) obs.seen.set(m.observationId, m.epoch);
      }
      invalidateContactRead(obs);
    }
    if (!restoring) for (const measurement of c.pendingMeasurements || []) {
      const obs = observers.get(measurement.receiverId);
      pending.push({ ...measurement, observationId: measurement.observationId ?? newBubbleObservation(obs) });
    }
    function ordinaryLaserBoundary(order, ready, at, next) {
      const s = order?.schedule;
      if (!order?.enabled || !(s?.duty > 0 && s.duty < 1) || s.period * s.duty + 1e-9 < c.pulseDuration) return next;
      const cycle = Math.floor((at - s.phase) / s.period + 1e-9) + 1;
      const opening = s.phase + cycle * s.period;
      if (opening > at + 1e-9) next = Math.min(next, opening);
      if (ready > at + 1e-9 && scheduleOn(s, ready, c.pulseDuration)) next = Math.min(next, ready);
      return next;
    }
    function nextOrdinaryEpoch(at) {
      const origin = runtime.startTime || 0;
      const lattice = origin + (Math.floor((at - origin) / c.dt + 1e-8) + 1) * c.dt;
      let next = Math.min(lattice, runtime.continuous ? runtime.terminalAt ?? Infinity : c.duration,
        runtime.terminalOnPhysical && runtime.pauseAt < lattice - 1e-9 ? runtime.pauseAt : Infinity);
      for (const body of bodies) {
        if (!body.alive) continue;
        if (c.moduleGroups) {
          for (const m of body.modules) if (m.type === "laser" && m.hp > 0)
            next = ordinaryLaserBoundary(m.mission || body.orders?.laser, m.nextFire, at, next);
        } else next = ordinaryLaserBoundary(body.orders?.laser, observers.get(body.id)?.nextFire, at, next);
      }
      return next;
    }
    for (let step = firstStep; ; step++) {
      time = Math.min(ordinaryEpoch, runtime.terminalAt ?? Infinity);
      if (runtime.terminalOnPhysical && time > runtime.pauseAt + 1e-9)
        throw new Error("Ordinary physical execution passed its adjudication fence.");
      if (runtime.pauseAt !== undefined && Math.abs(time - runtime.pauseAt) < 1e-9) {
        // Local event density must not choose another group's history cutoff.
        snapshot(time);
        const drained = runtime.continuous ? drainDiagnostics() : null;
        if (runtime.continuous) runtime.readSensingSources = () => moduleHistories;
        // CHECKPOINT CAPTURE BEGIN
        // Version 2 omits the entry module histories: construction consumed them into the
        // packed live moduleHistories, and the caller retains the identical input config.
        if (runtime.continuous) runtime.captureCheckpoint = (pack = CombatCheckpointMod.pack) => ({
          version: 2,
          config: clone(withoutEntryHistories(input)), publishDiagnostics, frameHistory: runtime.frameHistory !== false,
          policy: { retainContacts: !!runtime.retainContacts, beamRange: runtime.beamRange ?? null,
            eventTypes: runtime.eventTypes ? [...runtime.eventTypes].sort() : null },
          state: pack({ step, c: withoutEntryHistories(c), noise, bodies, events, frames, pulses,
            pending: queueArray("report"),
            observations, diagnostics, trackEvaluations, shotEvaluations, recentBlasts, contactAllocations, contactShotEnergy,
            histories, observers, ...(bubbleRules ? { contactBubbles } : {}),
            ...(exactAllies ? {} : { pendingNavigation: queueArray("navigation") }),
            moduleHistories, footprints, emissionEvents, missionEphemeris,
            friendlyEphemerides, contactCounter, pulseCounter, observationCounter, time, nextFrame, segment, measurementApertures, observationOriginIds,
            ablationRevision, pendingCoordination: queueArray("coordination"), proximityReturns, emptyModuleTasks }),
        });
        // CHECKPOINT CAPTURE END
        const pause = { phase: "orders", time,
          frame: drained ? drained.frames.at(-1) : replayClone(frames.at(-1)), ...drained };
        let updates = yield runtime.settlementFrames ? pause : freeze(pause);
        if (!runtime.continuous) frames.pop();
        if (updates?.__topology) regroup(updates.__topology, time);
        for (const body of bodies)
          body.fireControlCounters = { startedAt: time, targets: [], omittedEvaluations: 0 };
        for (const body of bodies.flatMap(b => [b, ...(b.payloads || []).filter(p => !p.launched).map(p => p.body)])) {
          const order = updates && updates[body.id] || c.engagementOrders && c.engagementOrders[body.id];
          if (!order) continue;
          if (!deepEqual(body.orders?.sensor.groups, order.sensor.groups) && observers.has(body.id))
            observers.get(body.id).sensorTasks = {};
          body.orders = clone(order); body.orderEpoch = time; body.nextGuidance = time;
          if (c.moduleGroups && order.moduleMissions) for (const m of body.modules)
            if (order.moduleMissions[m.id]) m.mission = clone(order.moduleMissions[m.id]);
          if (c.moduleGroups && order.moduleSyncMissions) for (const m of body.modules)
            if (order.moduleSyncMissions[m.id]) m.syncedLaserMission = clone(order.moduleSyncMissions[m.id]);
          for (const payload of body.payloads || []) Object.assign(payload.standingOrder, body.orders.launch);
        }
        event("orders-locked", time, { team: runtime.playerTeam, reason: "Orders changed at the paused live-state boundary; physical state and delayed evidence retained." });
      }
      immediateTransitions(time);
      for (const friendly of friendlyEphemerides) {
        if (time <= friendly.epoch) continue;
        Object.assign(friendly, integrateStep(friendly, time - friendly.epoch, c.mu), { epoch: time });
      }
      navigateFriendlies(time);
      deliverCoordination(time);
      if (missionEphemeris && time > missionEphemeris.epoch) {
        missionEphemeris = integrateStep(missionEphemeris, time - missionEphemeris.epoch, c.mu,
          burnForce(declaredFleet, missionEphemeris.epoch, c), missionEphemeris.mass, c.maxSpeed);
        missionEphemeris.epoch = time;
      }
      if (bubbleRules && runtime.continuous) retireBubbleContacts(time);
      else for (const [id, obs] of observers) {
        const body = bodies.find(b => b.id === id), navigation = body.orders?.navigation;
        const retainedTargets = new Set((body.modules || []).filter(m => m.type === "laser" && m.hp > 0 &&
          (m.mission || body.orders?.laser)?.firePolicy === "eliminate").map(m => (m.mission || body.orders.laser).targetId));
        if (!runtime.retainContacts && !bubbleRules) obs.contacts = obs.contacts.filter(q => time - q.deliveredAt <= 10 ||
          [...retainedTargets].some(id => contactMatchesId(q, id)) ||
          navigation?.mode === "guided" && contactMatchesId(q, navigation.targetId) && q.kind === "track" || runtime.retainContacts);
      }
      recordModules(time);
      deliver(time);
      for (const [id, obs] of observers) directionalOrders(bodyIndex.get(id) || bodies.find(b => b.id === id), obs, time);
      for (const [id, obs] of observers) {
        const b = bodies.find(q => q.id === id);
        const tasks = sensorTasks(b, obs);
        const activity = { time, groups: tasks.map(task => ({ ...windowAt(obs, time, task).targeter,
          groupId: task.group.id, available: b.alive && groupStrength(b, task.group) > 0 &&
            task.group.mode !== "off" && task.group.active })) };
        obs.activity.push(activity);
        if (b.alive && has(b, "sensor") && (c.moduleGroups ?
          b.modules.some(m => m.type === "sensor" && m.hp > 0 && time + 1e-9 >= (m.nextSample || 0)) : time + 1e-9 >= obs.nextSample)) {
          const due = c.moduleGroups ? tasks.map(task => ({ ...task, group: { ...task.group,
            moduleIds: task.group.moduleIds.filter(id => b.modules.some(m => m.id === id && time + 1e-9 >= (m.nextSample || 0))) } }))
            .filter(task => task.group.moduleIds.length) : tasks;
          const exposures = measurementTasks(due);
          for (const task of exposures) measure(b, obs, time, task);
          if (c.moduleGroups) for (const m of b.modules.filter(m => m.type === "sensor" && m.hp > 0 && time + 1e-9 >= (m.nextSample || 0)))
            m.nextSample = time + c.sensorCadence;
          obs.nextSample = time + c.sensorCadence;
          if (c.trackerMode === "legacy") deliver(time);
        }
        if (!b.orders && b.shield && c.shieldHeadingMode === "contact") {
          const q = obs.contacts.find(q => !q.mergedInto && q.kind === "track" && time - q.deliveredAt < 5);
          if (q) b.shield.heading = Math.atan2(q.y + q.vy * (time - q.epoch) - b.y, q.x + q.vx * (time - q.epoch) - b.x);
        }
        if (c.trackerMode === "legacy") fire(b, obs, time);
        if (c.fairMode) announceSensorTasks(b, obs, time);
      }
      if (c.trackerMode !== "legacy") {
        deliver(time);
        controlBodies(time);
        for (const [id, obs] of observers) fire(bodyIndex.get(id) || bodies.find(b => b.id === id), obs, time);
      }
      const finished = !runtime.continuous && time >= c.duration;
      if (time + 1e-9 >= nextFrame || finished) {
        if (runtime.frameHistory !== false) snapshot(time);
        nextFrame = time + c.sampleInterval;
      }
      if (finished) break;
      // Keep the ordinary integration lattice, splitting only at laser openings
      // so a complete pulse can fit even when the opening is narrower than dt.
      ordinaryEpoch = nextOrdinaryEpoch(time);
      const dt = runtime.continuous ? Math.min(c.dt, (runtime.terminalAt ?? Infinity) - time) : Math.min(c.dt, c.duration - time);
      if (Math.abs(ordinaryEpoch - time - dt) < 1e-9) advance(dt);
      else advance(ordinaryEpoch - time, time, ordinaryEpoch);
      if (runtime.continuous && (step % 32 === 0 || events.length >= LIMITS.maxEvents / 2 ||
        publishDiagnostics && observations.length >= LIMITS.maxMeasurements / 2)) {
        retainCausalHistory();
        yield freeze({ phase: "diagnostics", ...drainDiagnostics() });
      } else if (step % 32 === 0) yield time / c.duration;
    }
    summary.survived = bodies.some(b => b.team === "friendly" && (c.fairMode ? b.objective : b.kind === "ship") && b.alive);
    summary.fleetLosses = bodies.filter(b => b.team === "friendly" && !b.alive && (c.fairMode ?
      b.objective : b.kind === "ship" && b.role !== "detached orbital picket" && b.role !== "detached sensor-only relay")).length;
    summary.picketLosses = c.fairMode ? bodies.filter(b => b.team === "friendly" && !b.alive && /picket/.test(b.role)).length : summary.shipsLost - summary.fleetLosses;
    if (c.mission && c.duration >= c.mission.impactAt && !summary.penetrations && !summary.neutralizedMissiles && !summary.centralWarheadCrashes) {
      summary.courseMiss = bodies.filter(b => b.team === "enemy" && b.alive && has(b, "warhead")).length;
    }
    if (c.planStudy) {
      summary.bodyOutcomes = c.missions.map(mission => {
        const body = bodies.find(b => b.id === mission.bodyId), armedInitially = c.bodies.find(b => b.id === body.id).modules.some(m => m.type === "warhead");
        const detonation = events.find(e => e.type === "blast" && e.actorId === body.id);
        const centralCrash = events.some(e => e.type === "kill" && e.bodyId === body.id && e.reason === "Central-body surface impact.");
        const neutralized = events.some(e => e.type === "neutralized" && e.bodyId === body.id);
        const selfMiss = armedInitially && body.alive && has(body, "warhead") && c.duration >= mission.impactAt;
        return { bodyId: body.id, templateId: mission.templateId, armedInitially, alive: body.alive,
          armedRemaining: has(body, "warhead"), neutralized, centralCrash, selfMiss,
          feasible: mission.feasible, plannedNoDefenseImpact: mission.noDefenseImpact,
          actualCollision: detonation ? { bodyId: detonation.bodyId, time: detonation.time } : null,
          outcome: detonation ? "detonated" : centralCrash ? "central-crash" : neutralized ? "laser-neutralized" :
            !body.alive ? "destroyed" : !mission.feasible ? "infeasible" : selfMiss ? "course-miss" : "surviving",
        };
      });
      summary.selfMisses = summary.bodyOutcomes.filter(b => b.selfMiss).length;
      summary.courseMiss = summary.selfMisses;
      summary.collisionOutcomes = summary.bodyOutcomes.filter(b => b.actualCollision).map(b => ({
        attackerId: b.bodyId, targetId: b.actualCollision.bodyId, time: b.actualCollision.time,
      }));
      summary.actualNoDefenseImpacts = c.noDefense ? summary.collisionOutcomes.length : null;
    }
    if (c.fairMode) {
      summary.bodyOutcomes = bodies.map(b => {
        const impact = events.find(e => e.type === "blast" && e.actorId === b.id);
        const neutralization = events.find(e => e.type === "neutralized" && e.bodyId === b.id && !e.payloadId);
        const neutralized = !!neutralization;
        const centralCrash = events.some(e => e.type === "kill" && e.bodyId === b.id && e.reason === "Central-body surface impact.");
        return { bodyId: b.id, team: b.team, objective: !!b.objective,
          alive: b.alive, armedRemaining: has(b, "warhead"), birthTime: b.birthTime || 0, neutralized, centralCrash,
          neutralizationCause: neutralization ? neutralization.cause || "laser" : null,
          actualCollision: impact && impact.trigger !== "proximity" ? { bodyId: impact.bodyId, time: impact.time } : null,
          detonation: impact ? { bodyId: impact.bodyId, time: impact.time, trigger: impact.trigger } : null,
          outcome: impact ? "detonated" : centralCrash ? "central-crash" : neutralized ?
            neutralization.cause === "opposing-warhead-blast" ? "warhead-intercepted" : "laser-neutralized" :
            !b.alive ? "destroyed" : has(b, "warhead") ? "armed-no-impact-within-horizon" : "surviving" };
      });
      summary.payloadOutcomes = bodies.flatMap(b => (b.payloads || []).map(p => {
        const deployedBody = p.launched && bodies.find(child => child.id === p.body.id);
        return {
          bodyId: p.body.id, carrierId: b.id, team: b.team, deployed: !!p.launched,
          attachedMass: b.modules.filter(m => m.payloadId === p.body.id).reduce((sum, m) => sum + m.mass, 0),
          warheadRemaining: deployedBody ? has(deployedBody, "warhead") :
            b.modules.some(m => m.payloadId === p.body.id && m.type === "warhead" && m.hp > 0),
        };
      }));
      summary.navigationMisses = summary.bodyOutcomes.filter(b => b.team === "enemy" && b.armedRemaining && b.alive).length;
      summary.navigationMissDefinition = "Surviving enemy armed bodies with no contact before the sampled horizon; not a guaranteed permanent miss or defensive kill.";
      summary.interceptions = events.filter(e => e.type === "neutralized" && e.team === "enemy" &&
        bodies.some(b => b.id === e.actorId && b.team === "friendly")).length;
      summary.objectiveImpacts = events.filter(e => e.type === "blast" && e.trigger !== "proximity" && bodies.some(b => b.id === e.bodyId &&
        b.team === "friendly" && b.objective)).length;
      summary.objectiveBlastHits = events.filter(e => e.type === "blast" && bodies.some(b =>
        e.affectedBodyIds.includes(b.id) && b.team === "friendly" && b.objective)).length;
      summary.proximityDetonations = events.filter(e => e.type === "blast" && e.trigger === "proximity").length;
      summary.friendlyOtherLosses = summary.teamMetrics.friendly.hullsLost - summary.fleetLosses - summary.picketLosses;
    }
    summary.outcome = summary.penetrations ? "Defense penetrated" : summary.shipsLost ? "Friendly losses" : summary.neutralizedMissiles ? "Warheads neutralized" :
      summary.centralWarheadCrashes ? "Approach lost: central-body crash" : summary.courseMiss ? "Approach missed mission" :
      c.mission && !c.mission.feasible ? "Infeasible planned approach" : c.id === "covert-pass" ? bodies.some(b => b.team === "enemy" && b.alive) ? "Orbital pass completed" : "Covert intruder disabled" : "No armed contact within horizon";
    if (c.planStudy && !c.mission.feasible) summary.outcome = "Infeasible planned approach; physical outcomes retained separately";
    summary.shieldRemaining = bodies.reduce((sum, b) => sum + (b.shield ? b.shield.capacity : 0), 0);
    summary.pulsesInFlight = pulses.length;
    summary.beamEnergyInFlight = pulses.reduce((sum, pulse) => sum + pulse.energy, 0);
    function evaluate(record) {
      let truthId = null, closest = Infinity;
      for (const b of bodies) {
        if (b.team !== "enemy") continue;
        const sample = sampleHistory(histories.get(b.id), record.evidenceEpoch);
        if (!sample) continue;
        const distance = Math.hypot(record.evidenceX - sample.x, record.evidenceY - sample.y);
        if (distance < closest) { closest = distance; truthId = b.id; }
      }
      const truth = truthId && sampleHistory(histories.get(truthId), record.time);
      if (!truth) return;
      diagnostics.push({ ...record, truthBodyId: truthId, truthX: truth.x, truthY: truth.y, truthAlive: truth.alive,
        error: Math.hypot(record.x - truth.x, record.y - truth.y) });
    }
    trackEvaluations.forEach(evaluate); shotEvaluations.forEach(evaluate);
    const rms = kind => {
      const selected = diagnostics.filter(d => d.kind === kind && (kind !== "delivered-track" || d.observations >= 3 && d.truthAlive));
      return selected.length ? Math.sqrt(selected.reduce((sum, d) => sum + d.error ** 2, 0) / selected.length) : null;
    };
    summary.trackRMS = rms("delivered-track"); summary.shotPredictionRMS = rms("shot-prediction");
    summary.trackRMSSamples = diagnostics.filter(d => d.kind === "delivered-track" && d.observations >= 3 && d.truthAlive).length;
    summary.shotPredictionSamples = diagnostics.filter(d => d.kind === "shot-prediction").length;
    summary.actualMissionImpact = events.some(e => e.type === "blast" && (!c.mission || e.bodyId === c.mission.targetId));
    if (c.fairMode) {
      summary.actualMissionImpact = summary.objectiveBlastHits > 0;
      summary.outcome = !summary.survived ? "Protected objective lost" : summary.objectiveImpacts ? "Objective impacted" :
        summary.interceptions ? "Objective survives; enemy warheads neutralized" : summary.navigationMisses ?
          "Objective survives; armed approaches unresolved at horizon" : "Objective survives within horizon";
    }
    events.sort((a, b) => a.time - b.time);
    const limitations = c.signalPropagation === "instant-v1" ? [
      "EXPERIMENTAL instant-v1: sensing, reflections, beacons and communications have zero travel delay. Lasers, fire-control geometry, sensor/processing clocks and imperfect information remain unchanged. Active coded ranging retains nominal-c distance resolution.",
      ...LIMITATIONS.map(text => text
        .replace("Coded active illumination uses an explicit transmitter activity history and both propagation legs.",
          "Coded active illumination uses same-epoch transmitter activity and noisy nominal-c coded distance, not elapsed travel time.")
        .replace("Ordinary relay uses a wavefront from the actual sending pose to the moving receiver; quantum removes only report transport, not incoming rays or processing.",
          "This variant transports eligible information at emission within its existing layer/link permissions; processing is unchanged.")
        .replace("normalized retarded, cone/duty-limited", "normalized instantaneous, cone/duty-limited")),
    ] : [...LIMITATIONS];
    if (exactAllies) for (let i = 0; i < limitations.length; i++) limitations[i] = limitations[i]
      .replace("Friendly craft carry declared authenticated beacons excluded from enemy tracking; this filter reveals neither enemy identity nor position.",
        "Same-side hull kinematics and ended state are exact at the current epoch, across layers; allied module health is not shared. Friendly hulls remain excluded from enemy tracking.")
      .replace("Friendly-fire inhibition protects the full bounded pulse path using declared initial friendly coasting orbits, never remote live poses or kill events. Unknown future friendly burns require delivered authenticated navigation and bounded uncertainty; initial declarations alone cannot guarantee maneuvering-friend safety.",
        "Friendly-fire inhibition starts from exact current allied kinematics and forecasts a swept coast path. Future friendly maneuvers remain unknown.")
      .replace("Hull-included authenticated teammate navigation beacons carry no kill/health feedback.",
        "Allied navigation has no radio delay or uncertainty growth; hull-ended state is exact, without allied module-health sharing.");
    return freeze({ scenario: c, frames, events, observations, diagnostics, summary, limitations });
  }
  const { runScenario, runScenarioAsync, createPhasedRun, createInteractiveRun } = createRunners({
    core, OrdinaryRules, CombatCheckpointMod, createScenario, validateConfig,
    validateOrders, validateTaskGroups, taskGroups, resolveDeliveredContact,
    withoutEntryHistories,
  });
  const physics = Object.freeze({ gravityAcceleration, gravityJacobian, limitSpeed, integrateStep, sweptCircle, sampleHistory, retardedSample, activeGeometry, activeCovariance,
    beamRadius, predictIntercept, propagateTrack, propagateTrackInto, trackScratch, updateTrack, estimateTrack, allocateContactId, contactEstimator,
    predictOrbitalIntercept, laserEvidenceSolution, laserAimCandidates, advanceProgram, wrapAngle });
  return freeze({ VERSION: "1.2.0", DEFAULTS, PRESETS, PARAMETER_SCHEMA, LIMITS, MODULE_CATALOG, FAIR_MODULE_PHYSICS, driveRatedForce, ATTACK_BUDGET, PLAN_CONTRACT, FIRE_POLICIES,
    solveBearingNormal, fitPassiveBearings, passiveCrossFixes, publishPassiveFixes, appendPassiveRay, PASSIVE_CROSS_FIX, PASSIVE_RESOLUTION,
    createScenario, createPlanScenario, createFairScenario, validateConfig, validatePlanVehicle, pointLedger, auditPlanApproaches,
    expectedCommitment, threatUtility, allocationProbabilities, associationGate, associateScanReturns, associationForecastReach,
    contactMatchesId, firstContactById, invalidateDeliveredContacts, frameSettlement, materializeFrame,
    isBubbleScopedContacts: Targeting.isBubbleScoped, markBubbleScopedContacts: Targeting.markBubbleScoped,
    contactEstimateBase, retainContactEstimate, contactExpired, contactIsTarget, trackDistance2, coalesceTracks, coalesceTrackPicture,
    fleetContactAddress, contactOrigins, contactEvidenceEpoch, contactSource, resolveDeliveredContact, pointingSolution, mergeDeliveredContacts, rangedFreshTracks, earliestLaserReach,
    freezeJSON: freeze, copyPublication, sharedFrameContacts, lastFrameContacts,
    isImmutablePublication: value => !!value && typeof value === "object" && certifyPublication(value),
    friendlyFireNavigation, withFriendlyFireNavigation, friendlyBeamObstructions, indistinguishableTracks, friendlyBeamDiagnostic, laserSolutionOcclusion, laserInterposer, laserTargetPolicy,
    beamCaptureFraction, shieldDeflection, apparentExtentMeasurement, sensorResponse, homingSensorResponse, runScenario, runScenarioAsync, createPhasedRun, createInteractiveRun, validateOrders,
    moduleInventory, taskGroups, groupStrength, taskGroupAssignmentIssue, validateTaskGroups, validateSchedule, scheduleOn, shieldRaisedAt, collisionOrder, POWER_NOISE_DB, powerNoiseFactor, physics, ...physics });
});
