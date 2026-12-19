(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ?
    require("./module-physics.js").EMISSIONS : root.ModulePhysics?.EMISSIONS,
    typeof module === "object" && module.exports ? require("./fleet-catalogue.js") : root.CbeamsFleetCatalogue,
    typeof module === "object" && module.exports ? require("./module-physics.js").DRIVE : root.ModulePhysics?.DRIVE,
    typeof module === "object" && module.exports ? require("./play-commands.js") : root.CbeamsPlayCommands,
    typeof module === "object" && module.exports ? require("./captain-orders.js") : root.CbeamsCaptainOrders,
    typeof module === "object" && module.exports ? require("./captain-reflexes.js") : root.CbeamsCaptainReflexes,
    typeof module === "object" && module.exports ? require("./spectral-law.js") : root.SpectralLaw,
    typeof module === "object" && module.exports ? require("./module-physics.js") : root.ModulePhysics,
    typeof module === "object" && module.exports ? require("./ordinary-parameters.js") : root.CbeamsOrdinaryParameters,
    typeof module === "object" && module.exports ? require("./contact-targeting.js") : root.ContactTargeting,
    typeof module === "object" && module.exports ? require("./ordinary-rules.js") : root.CbeamsOrdinaryRules,
    typeof module === "object" && module.exports ? require("./json-snapshot.js") : null,
    typeof module === "object" && module.exports ? require("./receiver-diagnostics.js") : root.CbeamsReceiverDiagnostics,
    typeof module === "object" && module.exports ? require("./play-state-combat.js") : root.CbeamsPlayStateCombat,
    typeof module === "object" && module.exports ? require("./play-state-situation.js") : root.CbeamsPlayStateSituation,
    typeof module === "object" && module.exports ? require("./play-state-inspect.js") : root.CbeamsPlayStateInspect,
    typeof module === "object" && module.exports ? require("./play-state-routes.js") : root.CbeamsPlayStateRoutes);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsPlayStateCore = api;
})(typeof globalThis === "object" ? globalThis : this, function (emissionDefaults, Catalogue, drive, Commands, CaptainOrders, Reflexes, Spectral, Physical, Parameters, Targeting, OrdinaryRules, JsonSnapshot, ReceiverDiag, PlayStateCombat, PlayStateSituation, PlayStateInspect, PlayStateRoutes) {
  "use strict";
  function createPlayState(hooks = {}) {
  const ctx = {};
  const deps = { CaptainOrders, Catalogue, Commands, JsonSnapshot, OrdinaryRules, Parameters, Physical, ReceiverDiag, Reflexes, Spectral, Targeting, drive, emissionDefaults, hooks };
  const combatApi = PlayStateCombat.create(ctx, deps);
  const {
    SHIELD_TIMELINE_BASIS, acquisitionCompareId, acquisitionCue, acquisitionDiagnostic,
    acquisitionFreshSeconds, acquisitionGate, acquisitionHullOrder, acquisitionIdOrder,
    acquisitionLine, acquisitionOrder, acquisitionPayload, acquisitionPicture, acquisitionRecovery,
    acquisitionSummary, acquisitionWarning, activeEchoBeams, apertureCoverage, apertureMatrix,
    bearingAcquisition, bearingRangeDiagnosis, blockerFixAge, boundaryFireForecast,
    contactAcquisition, contactDirection, contactGuidance, cueDirection, currentAcquisitionEvidence,
    editableAutoSensor, engagementContacts, engagementForecast, engagementLineage, engagementMatrix,
    engagementRecovery, engagementSummary, evidenceFireControl, fireBlocker, fireControl,
    fireEvidence, fireGateView, fixedRefreshAperture, fixedRefreshCue, fresherCue, friendlyOccluder,
    guidanceWarnings, hardwareCapabilityWarning, jammedEchoReference, jammingSummary,
    jammingWarnings, linkedSensorGroup, localAcquisitionContact, ownFire, ownFireHeadlines,
    ownNoiseReports, passiveRangeRecovery, patternOccupiedHulls, presentAge, rangingDiagnosis,
    rangingSensors, rankFireReasons, receiverDiagHelpers, receiverFireTargets,
    receiverNoiseDiagnostic, receiverNoiseWarning, receiverTracks, sensingDiagnostics,
    sensorApertures, sensorCueDiagnostics, sensorCueSummary, sensorRecovery, sensorShieldCoupling, sensorTrustAnomalies,
    sensorWriter, sensorWriters, shieldCoverage, shieldCoverageWarnings, shieldFireWarnings,
    shieldLaserPlan, shieldRechargeClock, shieldTimeline, shieldTimelineWarnings,
    strikeRefreshAcquisition, strikeTerminalRefresh, uniqueContacts, unlistedFireTargets,
    viewJamCeiling,
  } = combatApi;
  const situationApi = PlayStateSituation.create(ctx, deps);
  const {
    acceptedStrikeReceipts, activeStrikeReview, activeStrikeSlotReview, armingEvidenceMeaning,
    attentionKinds, attentionRollup, boundaryReviewFacts, boundedInspectionRows, captainAttention, captainBriefings,
    captainCoverage, captainHardwareAdvisory, captainOwnState, captainPolicy, captainPolicyCard,
    captainPolicyProbe, captainStatus, captainTrace, captainTriggerReport, coalesceReviews,
    coalescedReviews, combatSummary, commanderDecisionBrief, commitmentLedger, compactCommitment,
    compactMission, compactNumbers, compactPolicy, compactSealReview, compileOutcome, concern,
    consultation, contactMotion, decisionBriefing, decisionReview, decisionSituation,
    decisionTurnBrief, draftedCaptain, effectiveCaptain, effectiveOrderOverview, firstPlanningGaps,
    flightLabel, guidanceRefreshExample, idleHullBrief, incomingBeams, incomingPayloadWarning,
    isStrikeExecutionReceipt, isSurfaceImpact, laserListWarning, lossesSinceBoundary,
    lostStrikePropulsion, materialReview, missingStandingGuidance, notDone, officerBoundary,
    officerFailing, officerFailureDecision, officerFailures, officerFlightForecast, officerNotice, officerPlanningSource,
    officerRecovery, officerRollout, operational, outcomeSummary, ownCombatHulls,
    ownDamageSummary, ownIncoming, ownStrikeExecution, ownStrikeOutcome,
    ownStrikeReceiptNotice, passiveRangeQualification, pauseOwners, payloadHypotheses,
    payloadSummary, planHazards, planSummary, planningSensing, policyActions, policyLine,
    previousReview, processWarnings, programPolicy, programSummary, projectStrikeReceipts,
    pruneCaptainCall, r1, regionId, regions, requiresCaptainBrief, resolvedPolicy,
    responseDiagnosticText, responseReadiness, responseTrace, responseTrigger,
    retainGuidanceRefresh, reviewSubjects, rolloutExplanation, routingWhy, savedPreviewStatus,
    sealReview, sensingStagnationWarning, shieldSummary, shieldTerm, situation,
    situationSummary, stagedProgram, strikeExecutionReceipts,
    strikeExecutionTypes, strikeFuseWarning, strikeReceiptAt, strikeReceiptFields,
    strikeReceiptIndex, strikeReceiptMeaning, tAt, taskInspection, taskOrderTable,
    terminalDecisionInput, terminalExplanation, terminalReasonText, textOnly, timeToThreat,
    triggerText, underFireWithoutRange, unrangedEvidence, unrangedOptions, unsealedDecision,
    updatePlanningMemory, urgentTargetExclusions, urgentTargetWarning, validationSummary,
    watchActive,
  } = situationApi;
  const inspectApi = PlayStateInspect.create(ctx, deps);
  const {
    agentEvidence, captainClocks, captainOrderTimeline, captainTimeline, compactAgentObservation,
    defencePatch, defenceSummary, defenceTable, defenceWarnings, effectiveSchedules,
    evidenceHistoryCounts, inspect, officerCurrentColumns, officerCurrentRows, reflexWarnings,
    rules, tacticsGuide,
  } = inspectApi;
  const routesApi = PlayStateRoutes.create(ctx, deps);
  const {
    situationBoard, orderStatus, ownHullDecisions, strategicOverview, compactOverview,
    briefing, captureForecastReadiness, compactAgentPreview, compactReadiness, coordinationSummary,
    freshLaserBand, objectiveBasis, objectiveTiming, patternKit, payloadApproach,
    payloadEmissionSummary, preArmExposure, previewComparison, previewObjective, previewSummary,
    protectiveOptions, publicSurfaceStatus, readinessAssumptions, receiverPreview, rescueReadiness,
    routeExposure, routeSafety, routeThreatSummary, strikeDefensiveExposure, strikeRunout,
    terminalDecision, terminalReadiness, terminalWarning, trimStrikePreview,
  } = routesApi;


  const { secureSkirmish } = OrdinaryRules;
  const clone = JsonSnapshot ? JsonSnapshot.cloneJSON : value => {
    if (value === null || value === undefined) return value;
    const type = typeof value;
    if (type === "number") return Number.isFinite(value) ? (value === 0 ? 0 : value) : null;
    if (type !== "object") return value;
    if (typeof value.toJSON === "function") return clone(value.toJSON());
    if (Array.isArray(value)) return value.map(x => x === undefined || typeof x === "symbol" || typeof x === "function" ? null : clone(x));
    const out = {};
    for (const k of Object.keys(value)) if (value[k] !== undefined && typeof value[k] !== "symbol" && typeof value[k] !== "function") out[k] = clone(value[k]);
    return out;
  };
  // Own drive heat only: burnout risk for one more minute at full emergency
  // power, conditional on surviving so far (the hidden threshold is unknown).
  function minuteRisk(heat) {
    if (!drive || !finite(heat)) return null;
    const k = drive.hazardCoefficient / (3 * drive.heatRate), next = heat + 60 * drive.heatRate;
    return 1 - Math.exp(-k * (next ** 3 - heat ** 3));
  }
  // Alive own hulls without an effective task (coasting, ended burn, failed leg; no capture or targeted systems).
  // A commander hold acknowledges one idle episode; a later captain failure or new idle episode re-raises it.
  function idleHulls(view) {
    return view.own.filter(ship => ship.alive !== false && !ship.cargoCount && !ship.carryingRelic &&
      (!ship.inventory || ship.inventory.some(m => m.hp > 0))).flatMap(ship => {
      const task = Commands.taskSummary(ship, view.time, view);
      if (task.task !== "idle-coast") return [];
      const captain = ship.captain || {}, last = officerFailureDecision(ship, view), program = captain.program;
      const failed = Number.isFinite(last?.time);
      const holdAt = holdRecord(ship)?.at;
      const acknowledged = Number.isFinite(holdAt) && holdAt >= (task.idleSince ?? -Infinity) && !(failed && last.time > holdAt);
      const r = Math.hypot(ship.x, ship.y), radial = [ship.x, ship.y, ship.vx, ship.vy].every(finite) && r > 0 ?
        (ship.x * ship.vx + ship.y * ship.vy) / r : null;
      return [{ shipId: ship.id, idleSince: task.idleSince, acknowledged,
        drift: radial === null ? "unknown" : radial > 0 ? "outbound" : "inbound", radialKmS: radial === null ? null : +radial.toFixed(1),
        captain: program?.mode === "hold" ? "hold/no-captain" : ship.officerRouting?.mode === "captain-default" ? "captain-default" :
          program?.watch ? "watch" : program?.responses?.length ? "deterministic" : "none",
        ...(failed ? { captainFailure: { code: last.error?.code || last.status, at: last.time,
          rewakeAt: captain.coalescedWake?.failure ? captain.coalescedWake.availableAt ?? null : null } } : {}) }];
    });
  }
  function noEffectiveOrders(view) {
    const all = idleHulls(view), open = all.filter(row => !row.acknowledged)
      .sort((a, b) => !!b.captainFailure - !!a.captainFailure || String(a.shipId).localeCompare(String(b.shipId)));
    const held = all.filter(row => row.acknowledged).map(row => row.shipId), failed = open.filter(row => row.captainFailure);
    return { count: open.length, shipIds: open.slice(0, 8).map(row => row.shipId), omitted: Math.max(0, open.length - 8),
      ...(failed.length ? { captainFailures: failed.slice(0, 4).map(row => ({ shipId: row.shipId, captain: row.captain, ...row.captainFailure })) } : {}),
      ...(held.length ? { heldIdle: { count: held.length, shipIds: held.slice(0, 8),
        ...(reserve => reserve.length ? { purposes: reserve } : {})(reservePurposes(view, held)) } } : {}),
      ...(open.length ? { recovery: "Coasting with no flight task, capture or targeted system. Assign a task or captain preset, or give these hulls a hold action with a reserve purpose. Hold does not brake. Listed until a task or hold is accepted." } : {}) };
  }
  // Reserve review: a purposeless hold re-raises after this many planning boundaries or simulated seconds;
  // a stated purpose re-raises at its own review point (default 3600 s after it was stated).
  const reserveReview = Object.freeze({ boundaries: 3, seconds: 3600 });
  function holdRecord(ship) {
    const c = ship?.captain || {};
    if (c.commanderHold && finite(c.commanderHold.at)) return c.commanderHold;
    return finite(c.commanderHoldAt) ? { since: c.commanderHoldAt, sinceTurn: null, at: c.commanderHoldAt, purpose: null } : null;
  }
  // Own hold bookkeeping only: how long a hull has been held, with what stated purpose, and whether it is due for review.
  function holdStatus(view, ship, since = -Infinity) {
    const hold = holdRecord(ship);
    if (!hold || hold.at < since) return null;
    const turn = view.source?.turn, heldTurns = finite(turn) && finite(hold.sinceTurn) ? Math.max(0, turn - hold.sinceTurn) : null;
    const heldSeconds = finite(hold.since) ? Math.max(0, view.time - hold.since) : null;
    const stated = !!hold.purpose && (finite(hold.reviewAt) || finite(hold.reviewTurn)) && (hold.statedAt ?? -Infinity) >= since;
    const due = stated ? finite(hold.reviewAt) && view.time >= hold.reviewAt || finite(hold.reviewTurn) && finite(turn) && turn >= hold.reviewTurn :
      (heldTurns ?? 0) >= reserveReview.boundaries || (heldSeconds ?? 0) >= reserveReview.seconds;
    return { heldSince: hold.since ?? hold.at, heldTurns, heldSeconds, purpose: stated ? hold.purpose : null,
      ...(stated ? { reviewAt: hold.reviewAt ?? null, reviewTurn: hold.reviewTurn ?? null } : {}), due };
  }
  function reservePurposes(view, shipIds) {
    const idle = idleHulls(view);
    return shipIds.flatMap(id => {
      const row = idle.find(r => r.shipId === id), status = holdStatus(view, view.own.find(s => s.id === id), row?.idleSince ?? -Infinity);
      return status?.purpose ? [{ shipId: id, purpose: status.purpose, ...pick(status, ["reviewAt", "reviewTurn"]), due: status.due }] : [];
    }).slice(0, 6);
  }
  // Compress sorted IDs sharing a prefix into ranges: b-5..b-14.
  function idList(ids, max = 6) {
    const parts = [], rows = [...ids].map(id => ({ id, m: /^(.*?)(\d+)$/.exec(id) }))
      .sort((a, b) => String(a.m?.[1] ?? a.id).localeCompare(String(b.m?.[1] ?? b.id)) || (a.m?.[2] ?? 0) - (b.m?.[2] ?? 0));
    for (const row of rows) {
      const last = parts.at(-1);
      if (last && row.m && last.m && last.m[1] === row.m[1] && +row.m[2] === +last.end + 1) last.end = row.m[2];
      else parts.push({ id: row.id, m: row.m, end: row.m?.[2] });
    }
    const text = parts.map(p => p.m && p.end !== p.m[2] ? `${p.id}..${p.m[1]}${p.end}` : p.id);
    return text.slice(0, max).join(",") + (text.length > max ? ` +${text.length - max}` : "");
  }
  // Delivered/own facts only. Returns {at, reason, basis} when a public site's objective is known to be gone:
  // own secured pickup, own completed search with no relic, or (inferred, not authenticated) an unambiguous
  // delivered opposing extraction at that body followed by mobile cargo evidence not attributable to own cargo.
  function siteObjectiveGone(view, bodyId) {
    const relic = view.relic || {}, secured = relic.securedSites?.[bodyId], local = relic.localSites?.[bodyId];
    if (secured && !secured.supersededAt) return { at: secured.acquiredAt ?? null, reason: "own pickup secured", basis: "own" };
    if (local && !local.supersededAt) return { at: local.confirmedAt ?? null, reason: "own search found no relic", basis: "own" };
    const ops = (relic.operations || []).filter(o => finite(o.receivedAt));
    const op = ops.find(o => o.bodyId === bodyId && !o.alternativeBodyIds?.length);
    if (!op) return null;
    // Distance from a known carrier cannot establish ownership of a noisy mobile fix.
    if (relic.ownCargo?.length) return null;
    const mobile = relic.mobile || {};
    // Mobile evidence that began after the operation (complete retained history only, so older cargo cannot qualify).
    const at = mobile.bearings?.length < 64 ? mobile.bearings[0]?.receivedAt : null;
    if (!finite(at) || at <= op.receivedAt) return null;
    if (ops.some(o => o.bodyId !== bodyId && o.receivedAt > op.receivedAt && o.receivedAt <= at)) return null;
    if (relic.settlement?.bodyId === bodyId && (relic.settlement.confirmedAt ?? -Infinity) > at) return null;
    return { at, reason: "inferred: opposing extraction then mobile cargo evidence (not authenticated)", basis: "inferred" };
  }
  // Standing support tasks whose public site objective is gone, or whose own escort target is lost.
  // Receiver-local contact targets are not judged here.
  function staleTasks(view) {
    return view.own.filter(ship => ship.alive !== false && !ship.cargoCount && !ship.carryingRelic &&
      ship.inventory?.some(m => m.hp > 0)).flatMap(ship => {
      const flight = active(ship);
      if (!["station", "orbit", "rendezvous"].includes(flight.mode)) return [];
      let gone = null, target = flight.bodyId || flight.shipId;
      if (flight.bodyId && view.publicRelicSites?.some(s => s.bodyId === flight.bodyId)) gone = siteObjectiveGone(view, flight.bodyId);
      else if (flight.shipId && flight.mode !== "orbit") {
        const escort = view.own.find(s => s.id === flight.shipId);
        if (!escort || escort.alive === false || escort.inventory && !escort.inventory.some(m => m.hp > 0))
          gone = { at: null, reason: "escorted own hull lost", basis: "own" };
      }
      if (!gone) return [];
      const hold = holdStatus(view, ship, Math.max(gone.at ?? -Infinity, ship.flight?.startedAt ?? -Infinity));
      if (hold && !hold.due) return [];
      return [{ shipId: ship.id, mode: flight.mode, target, ...gone, ...(hold?.purpose ? { purpose: hold.purpose } : {}) }];
    });
  }
  // One coalesced, non-blocking must-see line for reserves due for review and stale support tasks.
  function reserveReviewWarning(view) {
    if (view.scope !== "commander") return null;
    const due = idleHulls(view).filter(r => r.acknowledged).flatMap(row => {
      const status = holdStatus(view, view.own.find(s => s.id === row.shipId), row.idleSince ?? -Infinity);
      return status?.due ? [{ shipId: row.shipId, ...status }] : [];
    }), stale = staleTasks(view), parts = [];
    const held = rows => {
      const turns = rows.map(r => r.heldTurns).filter(finite), seconds = rows.map(r => r.heldSeconds).filter(finite);
      return turns.length ? `${Math.max(...turns)} turns` : seconds.length ? `${Math.round(Math.max(...seconds))} s` : "since an earlier boundary";
    };
    const bare = due.filter(r => !r.purpose), overdue = due.filter(r => r.purpose);
    if (bare.length) parts.push(`reserve review: ${bare.length} hull${bare.length > 1 ? "s" : ""} held ${held(bare)} (${idList(bare.map(r => r.shipId))}), no stated purpose`);
    if (overdue.length) parts.push(`reserve review: ${idList(overdue.map(r => r.shipId))} past review point, purpose "${overdue[0].purpose}"`);
    if (stale.length) parts.push(`stale task: ${stale.slice(0, 3).map(s => `${s.shipId} ${s.mode} ${s.target} (${s.reason})`).join("; ")}` +
      (stale.length > 3 ? ` +${stale.length - 3}` : ""));
    if (!parts.length) return null;
    const ids = [...due, ...stale].map(r => r.shipId), example = JSON.stringify(ids.slice(0, 3));
    return { code: "RESERVE_REVIEW", blocking: false, message: parts.join("; ") + ".", shipIds: ids.slice(0, 12),
      [reviewSubjects]: [...bare.map(row => `${row.shipId}:no-purpose`), ...overdue.map(row => `${row.shipId}:due`),
        ...stale.map(row => `${row.shipId}:${row.mode}:${row.target}`)],
      ...(ids.length > 12 ? { omittedShips: ids.length - 12 } : {}),
      ...(stale.length ? { staleTasks: stale.slice(0, 4).map(s => pick(s, ["shipId", "mode", "target", "at", "basis"])) } : {}),
      recovery: `Assign a task, or stage orders changes:[{hulls:${example},actions:[{action:'hold',purpose:'...',reviewAfterSeconds:3600}]}]. ` +
        `Bare holds re-raise after ${reserveReview.boundaries} boundaries/${reserveReview.seconds} s.` };
  }
  // Current-formation friendly occlusion from this boundary's receiver-local fire forecasts (must-see, every turn it persists).
  function friendlyOcclusion(view) {
    const rows = view.own.filter(ship => ship.alive !== false).flatMap(ship => {
      const standing = laserIntents(ship);
      if (!standing.some(s => s.enabled !== false)) return [];
      const blocker = fireBlocker(view, ship, receiverFireTargets(view, ship, standing), standing);
      if (!blocker || !["target-occluded", "friendly-beam-obstruction"].includes(blocker.reason)) return [];
      const own = blocker.friendlyOccluder;
      return own?.blockerId ? [{ shooterId: ship.id, blockerId: own.blockerId, contactId: blocker.contactId, reason: blocker.reason,
        ...pick(own, ["offsetKm", "alongKm", "lateralNeededKm"]), recovery: blocker.recovery }] : [];
    });
    const installed = id => view.own.find(s => s.id === id)?.captain?.program?.responses?.some(r => r.laneClearance);
    return { count: rows.length, rows: rows.slice(0, 4), omitted: Math.max(0, rows.length - 4),
      ...(rows.length ? { basis: "Current boundary only: own navigation + delivered target estimates.",
        reflex: { preset: "clear-fire-lane", unprepared: rows.filter(r => !installed(r.shooterId)).map(r => r.shooterId),
          installed: rows.filter(r => installed(r.shooterId)).map(r => r.shooterId),
          recovery: "Review/append clear-fire-lane via set_captain_orders; burn authority required. Capture stays held. Preview laneClearance before sealing." } } : {}) };
  }
  function sectorObstruction(view, plan = view.source?.plan) {
    if (view.source?.phase === "deployment" && !view.source.arrival) return [];
    const ships = view.source?.phase === "deployment" && plan ?
      Commands.deploymentPositions(plan, view.source.arrival) : view.own;
    return Commands.friendlySectorWarnings(ships, view.source?.arrival?.threatSector, view.rules?.engagementRange ?? 2000);
  }
  function sectorObstructionSummary(view, plan) {
    const warnings = sectorObstruction(view, plan);
    return warnings.length ? { count: warnings.length, rows: warnings.slice(0, 4)
      .map(w => pick(w, ["shipId", "blockedFraction", "sector", "suggestedLateralSpacingKm"])),
      omitted: Math.max(0, warnings.length - 4),
      basis: "Own geometry + conservative navigation margin, not enemy occupancy. Inspect deployment/validate for lanes." } : null;
  }
  // Surface-safety overrides of a standing flight in the last resolution: which plan, the forecast that failed, recovery.
  function surfaceOverrides(view) {
    const rows = Object.entries(view.source.turnReport?.surfaceOverrides || {}).sort(([a], [b]) => a.localeCompare(b))
      .map(([shipId, row]) => ({ shipId, ...clone(row), inspect: { kind: "flight", id: shipId, facet: "full" } }));
    return { count: rows.length, rows: rows.slice(0, 4), omitted: Math.max(0, rows.length - 4) };
  }
  function idleOutbound(view) {
    const all = idleHulls(view).filter(row => row.drift === "outbound"), ships = all.filter(row => !row.acknowledged);
    return { count: ships.length, shipIds: ships.slice(0, 8).map(ship => ship.shipId), omitted: Math.max(0, ships.length - 8),
      ...(all.length > ships.length ? { held: all.length - ships.length } : {}),
      ...(ships.length ? { reason: "Idle outbound drift: coasting away from the star with no task",
        recovery: "Assign a task or brake (a burn or orbit order). Hold does not brake; it only acknowledges the drift. Captain status: notices.noEffectiveOrders.",
        inspect: { kind: "board", facet: "full" } } : {}) };
  }
  function driftingOrder(view, ship) {
    if (ship.alive === false || ![ship.x, ship.y, ship.vx, ship.vy].every(finite)) return null;
    if (Commands.sequenceInProgress(ship, view.time)) return null;
    const status = flightStatus(ship, view.time), f = active(ship);
    if (!["coasting", "complete-coasting", "failed"].includes(status) &&
        !(ship.flight?.mode === "sequence" && ship.flightProgress?.status === "complete" && !["orbit", "station", "capture", "rendezvous", "waypoint"].includes(f.mode))) return null;
    if (captureTasks(ship).some(t => !t.loaded)) return null;
    const since = idleClock(ship, view.time), captain = ship.captain || {};
    if (finite(captain.commanderHoldAt) && captain.commanderHoldAt >= (since ?? -Infinity) ||
        finite(since) && captain.fleetDirective?.issuedAt >= since) return null;
    const references = [
      ...(ship.layer === 0 ? view.bodies.filter(b => b.kind !== "star") : []),
      ...view.own.filter(s => s.id !== ship.id && s.alive !== false && s.layer === ship.layer),
    ].filter(r => [r.x, r.y, r.vx, r.vy].every(finite)).map(r => {
      const dx = ship.x - r.x, dy = ship.y - r.y, distance = Math.hypot(dx, dy);
      return { id: r.id, distance, rate: distance > 0 ? (dx * (ship.vx - r.vx) + dy * (ship.vy - r.vy)) / distance : 0 };
    }).filter(r => r.distance <= nominalCoverageRadiusKm);
    if (!references.length || references.some(r => r.rate <= .05)) return null;
    const nearest = references.sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id))[0];
    return { shipId: ship.id, code: "IDLE_DRIFT", referenceId: nearest.id, rangeKm: rounded(nearest.distance),
      rangeRateKmS: rounded(nearest.rate), since,
      recovery: "Apply hold-station with a public bodyId or friendlyId and offset, or issue a station order. Hold acknowledges; it does not brake." };
  }
  function driftWarnings(view) {
    const rows = view.own.map(ship => driftingOrder(view, ship)).filter(Boolean);
    return { count: rows.length, rows: rows.slice(0, 8), omitted: Math.max(0, rows.length - 8) };
  }
  function driveHeat(ship) {
    const drives = (ship.inventory || []).filter(m => m.type === "drive");
    const hot = drives.filter(m => m.hp > 0 && m.heat > 0), burned = drives.filter(m => finite(m.burnedOutAt));
    if (!hot.length && !burned.length) return null;
    const peak = hot.reduce((n, m) => Math.max(n, m.heat), 0);
    return { peakHeat: peak, hotDrives: hot.length, burnedOut: burned.map(m => ({ moduleId: m.id, at: m.burnedOutAt })),
      nextMinuteRisk: hot.length ? 1 - hot.reduce((n, m) => n * (1 - minuteRisk(m.heat)), 1) : 0,
      unit: "heat = minutes of full emergency power; cools with a 120 s time constant at or below rated thrust" };
  }
  const pick = (value, keys) => Object.fromEntries(keys.filter(k => value?.[k] !== undefined).map(k => [k, value[k]]));
  // Own delivered-estimate pass geometry only; a triggered pass is not a confirmed outcome.
  const passOf = (e, blastRadius) => {
    const held = e?.predictedPass?.withheld === true;
    const pass = e && (held ? e.predictedPass : e.fuse || e.predictedPass || e.lastPass), n = v => Number.isFinite(v) ? v : null;
    return pass ? Commands.fusePassReport({ basis: "own-delivered-estimate", estimatedMissKm: n(pass.estimatedMiss), thresholdKm: n(pass.threshold),
      estimatedClosestApproachAt: n(pass.estimatedClosestApproachAt ?? pass.detonateAt), triggered: !held && !!e.fuse,
      ...(pass.withheld !== undefined ? { withheld: pass.withheld } : {}),
      positionSigmaKm: n(pass.positionSigma ?? e.positionSigma), trackAgeSeconds: n(pass.targetAge ?? e.targetAge) }, e, blastRadius) : null;
  };
  const finite = Number.isFinite;
  const nominalCoverageRadiusKm = 35000;
  const nominalCoverage = Object.freeze({ radiusKm: nominalCoverageRadiusKm,
    model: `Fixed-radius proximity: enabled omnidirectional sensors within ${nominalCoverageRadiusKm} km in the same layer. Not sensor coverage or detection; duty, noise, delay and occlusion remain unassessed.` });
  const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
  function assemblyBudget(view, plan = view.source.plan) {
    const spent = (plan?.ships || []).reduce((total, ship) =>
      total + Object.entries(ship.modules || {}).reduce((sum, [type, count]) => sum + view.source.costs?.[type] * count, 0), 0);
    const budget = view.rules.budget ?? null, templateCost = finite(spent) ? spent : null;
    const remaining = finite(budget) && finite(templateCost) ? budget - templateCost : null;
    const fullSpendRequired = view.rules.deploymentBudgetPolicy === "exact-v1";
    return { budget, spent: templateCost, remaining, allowance: budget, templateCost, templateUnspent: remaining, fullSpendRequired,
      ...(remaining > 0 ? { mustSee: { code: "DEPLOYMENT_BUDGET_UNSPENT", blocking: fullSpendRequired,
        message: `${remaining} hardware points unspent.`, recovery: "Review loadout fit and spend deliberately before deployment; no purchases during play." } } : {}),
      deploymentBudgetPolicy: view.rules.deploymentBudgetPolicy || "at-most",
      ...(fullSpendRequired ? { requirement: `Spend exactly ${budget} points on chosen legal hardware before initial deployment; no purchases during play.`,
        ...(remaining !== null && remaining !== 0 ? { recovery: "Edit the fleet with assemble({snapshotId,action:'fit',plan}), then validate_draft and seal_draft. Optional examples: inspect({kind:'map',facet:'catalogue'})." } : {}) } : {}) };
  }
  const failureCue = failure => {
    if (!failure || typeof failure !== "object") return failure;
    const cue = pick(failure, ["code", "status", "reason", "legIndex", "path", "message", "recovery"]);
    for (const key of Object.keys(cue)) if (typeof cue[key] === "string" && cue[key].length > 160) {
      cue[key] = cue[key].slice(0, 160); cue.excerpt = true;
    }
    return { ...cue, detail: "inspect flight/officers for complete diagnostics" };
  };
  const kinds = ["ship", "flight", "modules", "survey", "contact", "region", "map", "orders", "officers", "events", "rules", "evidence", "changes", "board", "wakes", "squadron"];
  const receiverKinds = kinds.filter(kind => !["board", "wakes", "squadron"].includes(kind));
  const facets = ["summary", "full", "directive", "authority", "standing", "policy", "policy-detail", "rehearsal", "history", "trace", "doctrine", "captain-timeline", "effective-captain", "current", "escape", "bodies", "gateways", "layers", "deployment", "catalogue",
    "contacts", "bearings", "operations", "messages", "friendly", "survey", "cargo", "public", "actions", "conditions", "resources", "groups", "routes", "fire-control", "fire-control-detail", "fire-history", "engagement", "report", "lineage", "addresses", "schedules", "defence", "effective-orders", "acquisition", "sensing", "cues", "noise", "payload-risk", "threats", "audit", "jamming", "lookup", "briefing", "picture", "apertures", "feasibility", "strikes", "crisis", "experiments", "experiment-detail", "departure", "defense", "pattern", "facets"];
  const receiverFacets = facets.filter(f => !["deployment", "catalogue", "payload-risk", "picture", "strikes"].includes(f));
  const kindFacets = { ship: ["summary", "full", "conditions", "resources", "fire-control", "fire-control-detail", "fire-history", "engagement", "acquisition", "sensing", "cues", "noise", "jamming", "doctrine", "captain-timeline", "effective-captain", "effective-orders", "crisis", "experiments", "experiment-detail", "departure", "defense", "pattern"], flight: ["summary", "full", "history", "routes", "feasibility", "strikes"], modules: ["summary", "full"],
    orders: ["summary", "full", "schedules", "defence", "effective-orders"], officers: ["summary", "full", "directive", "authority", "standing", "policy", "policy-detail", "rehearsal", "history", "trace", "current", "escape", "schedules", "defence", "effective-orders"],
    survey: ["summary", "full", "history", "cargo"], contact: ["summary", "full", "history", "lineage", "addresses", "fire-control", "payload-risk", "audit", "lookup", "picture", "apertures", "acquisition"], region: ["summary", "full"],
    map: ["summary", "full", "bodies", "gateways", "layers", "deployment", "catalogue"], events: ["summary", "full", "history", "groups", "report"],
    changes: ["summary", "full"], board: ["summary", "full", "groups", "threats", "briefing"],
    rules: ["summary", "full", "facets"], wakes: ["summary"], squadron: ["summary"],
    evidence: ["summary", "full", "contacts", "bearings", "operations", "messages", "friendly", "survey", "public", "actions"] };
  const topics = ["basics", "objectives", "navigation", "survey", "capture", "combat", "orders", "officers", "cadence", "tactics", "regroup", "reconfigure"];
  const endRules = "Relic Run end conditions: a side without a live, unburnt drive anywhere (missiles included) is immobile. If it has loaded cargo on an unbound, outbound, body-clear ballistic exit, play continues until extraction or loss of that escape trajectory; unfinished excavation gives no reprieve. Otherwise a mobile opponent with capture hardware and an unextracted relic holds the field and wins. All other immobility endings, loss of both sides' capture capability, or extraction of all relics end on score: extractions, then destroyed opposing paid hardware points, then draw; warheads score 0. Capture hardware and propulsion may occupy different hulls. With both fleets mobile and capture-capable, only the objective, concession or an optional time limit ends play. End reasons and materiel totals become public at completion.";
  const topologyRules = "Splitting and combining: command.reconfigure separates chosen modules into a new hull. Dock with moduleIds to move a subset, or omit them to merge. A ready local pair docks at the seal; otherwise the source approaches and holds coupling for 10 seconds. Modules retain damage, resources, missions and cargo; regrouping creates no hardware. A split inherits position and velocity. You can leave capture hardware excavating, move a loaded capture module, or rejoin a drive to a weapon. These are options, not required tactics.";
  const basicRules = "cbeams is a 2D relic-retrieval game. New games default to 125 hardware points per player, three relics and two extractions to win; the current public rules give this match's actual equal budget and objective counts. Starting relic body sites are public by default and qualify without survey, but do not reveal current occupancy, enemy hardware or mobile cargo. Hidden-site profiles still need delivered qualification. Commanders may voluntarily concede; captains cannot. An optional simulated time limit ends play exactly at that time: more extractions wins, then more destroyed opponent hardware points (warheads always 0), otherwise draw; materiel totals are revealed only after play. Relics occupy distinct planet/moon families in layer 0; extraction scores cargo. Relics are indestructible: destroyed carriers drop recoverable cargo; an impact at any body, including the star, returns cargo to an orbital excavation site there. Positions and velocities use local layer coordinates (km, km/s); time is in seconds. Unknown sites are not empty. Survey evidence, capture geometry, excavation and coupling are independent requirements. Opposing eligible active extractors at the same site stop unfinished excavation; departure resumes unit-rate work, other sites are independent, and extra modules add capacity, not speed. Tied opposing coupling has no tiebreak. Emergency power (per flight leg) gives 1.5× drive thrust but heats drives that may burn out; see rules combat. Forecasts describe assumptions, not guaranteed outcomes. " + endRules + " " + topologyRules;
  const laserTargeting = "Weapons free is the default. Set systems.laser.enabled:false to hold ship laser fire and its firing emissions; true restores weapons free. moduleMissions[laserId].enabled controls one laser. Posture edits preserve flight and target priorities; other emitters remain separately controlled. Captains can use hold-fire or weapons-free under their delegated systems authority. Assign laser/strike intent by fleet contact ID. Each hull uses its own fresher associated track, otherwise a relay actually delivered to it; an unresolved known target waits as standing intent. Relay latency never refreshes observation age; aim and hit estimates propagate the delivered covariance to shot arrival. Standard fire still withholds stale/uncertain, out-of-range or blocked solutions. Prefer clear higher-priority eligible contacts, otherwise engage a non-allied delivered interposer through its own eligible solution, including for explicit targets. engaged-interposer names intended/engaged local IDs; coalesced twins do not self-occlude. Authenticated allied hulls and public bodies still block; every non-allied contact, including a decoy or projection, is a valid target. inspect({kind:'contact',facet:'fire-control',id?,shipId?}) combines aliases, original/delivery age, sigma/aperture overlap and current standing gates; follow next for pages. Conditional retargets and historical rejections are separate.";
  const formationBrief = "For a coordinated approach, put a formation action in orders with hulls listing the participating ships. Identical IDs/specifications coordinate the addressed hulls; omitted hulls keep their orders. Omit arrivalAfter for a slowest-hull clock; echelonSeconds staggers arrivals. Slots use forward/lateral km, lead first; custom offsets supply one per hull. Preview before sealing for actual arrival spread, slot residuals, per-hull delta-v/heat and CV-contact range entries. Fuel is not modeled. maintainStation:true follows fresh delivered lead navigation after arrival; timeout or missing lead reports stop that hull with diagnostics. Formation does not install weapon orders.";
  const signatureBrief = " Module signatures: active ranging is a round-trip echo that falls with the square of both outbound and return range, so it reaches far less than passive detection; wide or 360° sweeps range markedly shorter than a narrow cued beam; jamming gives every active receiver a finite burn-through range; an active beam reveals its emitter to enemy passive receivers far beyond the range at which it can range them; and a jammer reveals its own bearing and type (not range) to the receivers it jams."
  const receiverFormationBrief = "Follow your own hull's assigned formation and use delivered lead navigation. Formation does not install weapon orders.";
  const tacticsBrief = "Ordinary-engine options: flight:{mode:'station',shipId:'a-lead',offset:{x:3000,y:0}} holds a map-frame km offset without docking; replace shipId with bodyId or contactId for another reference. Friendly/contact references need fresh receiver-delivered navigation. A sequence coast leg can use until:{contactId,range},timeout before a strike; it applies no thrust and stops later legs on timeout. Deceivers can jam, conceal self or a same-layer ally, displace a real bearing, or project a passive phantom from self. Narrow the transmit cone for stronger displacement or projection; bearingOffset sets the signed angle in radians. laser mode:'auto' selects eligible contacts; priority:'time-to-impact' favors incoming threats, without a small-target-only filter. Passive probes can cross-fix range from fresh delivered bearings with separated geometry; ambiguity revokes the fix." +
    " Contact-following payloads need receiver refresh: sensor mode:'track',targetId:DELIVERED_LOCAL_ID,active:true cues the contact, not its nearby public body. With sensor groups, edit the group's fields. Read rules tactics for tested cheap-hardware plays and order recipes.";
  const commanderGameBrief = basicRules + " " + formationBrief + " " + laserTargeting + " Intercept least-time stops thrust at weapon range; strike needs live warhead and drives and homes on fresh receiver-delivered range (180s maximum age). Warheads are inert outside strike. arm:'terminal' (default) latches at fresh own target range ≤armRange (100km default,12–2000); arm:'immediate' arms 0.5s after the strike leg starts, for counter-missiles. Separation/regrouping never inherits arming. A live opposing hull in physical fuse range is required even if delivered closest approach predicts a pass. fuseRadius:1–12 sets the physical trigger radius; fuseMaxSigma:1–2000 km withholds the predictive timing request while own target σ exceeds it. Unarmed warheads do not detonate; decoys cannot satisfy the physical detector. A blast removes every hull, own or opposing, within 12km of its surface, ignoring shields; an estimate is no confirmed hit. Lasers reach about 2,000 km and need ranged tracks. Optional editable example doctrines exist at selected budgets; exact-v1 deployments must spend the full allowance. Every module has mass 1; each drive gives 1.1 force, so acceleration is 1.1 × drives ÷ modules. Strategy guidance: ordinary armed/cargo hulls usually sit near 0.64–0.68 km/s²; light probes, darts and decoys can run faster, and surplus points often buy more capability than extra drives.";
  const { minimumCommanderWindow } = Parameters;
  const interruptBrief = ` Plan fleet intent at paused boundaries; captains react in-turn on receiver-local evidence under standing authority. Nonterminal commander decisions are at least ${minimumCommanderWindow} simulated seconds apart, even in combat or after severe loss. Standard and extended-tactical share decisions and the shorter sealed request wins. In fixed planning, normal requests end on the shared 600-second grid. Your private wake rules select own events that can wake only you at a ${minimumCommanderWindow}-second tick, with at most three mid-window wakes per slot. Inspect kind:wakes and use orders.wakeRules to edit them. Capped or late triggers coalesce at the next grid mark. Your report keeps original event times and nonmatching notices; another side's private wake does not shorten your rollout. New reachable ranged contacts, site qualifications, operation evidence, cargo changes and own failures can interrupt. Redundant public-site fixes, alternate parent/moon associations and initial capture-approach waiting do not. Damage episodes re-arm after 60 seconds quiet; a first destruction does not mask worsening material loss. A sequence capture leg waits for its own pickup before departure. Own losses need not identify the attacker; public sites never certify remaining occupancy.`;
  const captainReflexBrief = " Prepared responses and JS doctrines run before Luna, which handles material exceptions within delegated authority and the wake budget. Hold and pattern-local hulls do not wake Luna. Extractor-evac keeps steady shields on threats; emergency departure requires explicit permission, active capture and critical reserve or internal damage. Armed-escort faces shields and re-cues stale narrow sensor beams without changing flight or laser intent. Inspect officers for trigger, action, authority, reset and the last-window intervention; rehearsal does not act.";
  const strikeIntentBrief = " A known bearing/home-on-jam contact ID is valid standing strike intent on a powered warhead hull, not bearing-only homing: without usable range it coasts and waits within its timeout. A timed sequence coast before strike cuts drive emission, not sensor or other emissions; those remain separate system orders. Use strike or sequence in orders.";
  const gameFraming = "cbeams is a fictional turn-based tactics board game. Spacecraft, modules, damage and orders refer only to simulated game pieces and rules.";
  const bubbleBrief = " Allied same-layer chains share one contact picture: links join below150,000 local km and drop above180,000. Separate bubbles receive reports after processing plus nearest-member light delay; copying never freshens evidence, and each hull uses its own geometry for firing and strike arming.";
  const commanderBrief = gameFraming + " " + commanderGameBrief + strikeIntentBrief + signatureBrief + interruptBrief + " " + tacticsBrief + captainReflexBrief + bubbleBrief;
  const planningQuestion = "Review drift, coverage, reserves and captain intent. Revise 1–3 current opponent hypotheses against delivered evidence. Prefer tests that could disprove them without jeopardizing your mission; no detection without coverage proves nothing. Revise or deliberately retain, then seal.";
  const orderLifecycle = "orders seals typed changes inline. Include continueRest:true to keep orders on unaddressed hulls. Set stage:true to edit without sealing, then optionally preview_draft before seal_draft with validate:true. IDLE_CONTINUE flags untasked hulls; hold/continue preserves clocks, not position. First commander seal needs 1–3 hypotheses and briefs for available captains. After material change revise hypotheses or affirm hypothesesStill:true. Rejection installs nothing.";
  const originalContacts = new WeakMap();
  const measurementEpoch = Targeting.evidenceEpoch;
  const measurementChannel = c => {
    if (typeof c?.channel === "string") return c.channel;
    const scanId = c?.measurement?.scanId ?? c?.scanId;
    const channel = typeof scanId === "string" ? scanId.split(":").at(-1) : null;
    return channel === "scout" || channel === "targeter" || channel === "flash" ? channel : null;
  };
  const contactAge = (view, c) => finite(measurementEpoch(c)) && finite(view.time) ? Math.max(0, view.time - measurementEpoch(c)) : null;
  const ageState = age => age === null ? "unknown" : age <= 10 ? "current" : age <= 180 ? "aging" : "stale";
  const contactState = (view, c) => ageState(contactAge(view, c));
  function contactPins(view, contact, drafts = [], includeEdits = false) {
    const pins = [];
    for (const ship of view.own) {
      if (ship.alive === false) continue;
      const owner = ship.contactPictureOwnerId ?? ship.id;
      const matches = id => typeof id === "string" && (Targeting.matches(contact, id, true, ship.id) ||
        owner !== ship.id && Targeting.matches(contact, id, true, owner));
      const draft = drafts.find(group => group.shipIds.includes(ship.id)), tasks = [], systems = {}, moduleMissions = {};
      function missionPatch(mission, type) {
        const primary = matches(mission?.targetId), targets = mission?.targetIds?.filter(id => !matches(id));
        if (!primary && targets?.length === mission?.targetIds?.length) return;
        const patch = {};
        if (mission.targetIds) patch.targetIds = targets.length ? targets : null;
        if (primary) {
          patch.targetId = targets?.[0] ?? null;
          if (!patch.targetId && mission.mode === "track") patch.mode = "fixed";
          if (!patch.targetId && type === "laser" && mission.firePolicy === "eliminate") patch.firePolicy = "standard";
        }
        return patch;
      }
      function withoutTarget(flight, leg = false) {
        if (!flight) return;
        if (flight.mode === "sequence") {
          const progress = draft?.flight ? undefined : ship.flightProgress;
          if (progress?.status === "failed") return;
          if (["complete", "completed"].includes(progress?.status)) return withoutTarget(active(ship));
          const first = progress?.index ?? 0, remaining = flight.legs.slice(first);
          const replacements = remaining.map(row => withoutTarget(row, true));
          if (replacements.some(Boolean)) return { mode: "sequence", legs: remaining.map((row, i) => {
            const { startedAt, fromLayer, _formation, _formationMembers, _group, ...authored } = row;
            const next = replacements[i] ?? authored;
            if (next.onFailure !== undefined) next.onFailure -= first;
            const start = progress?.startedAt ?? startedAt ?? flight.startedAt;
            if (i === 0 && !draft?.flight && finite(start)) {
              const elapsed = Math.max(0, view.time - start);
              if (next.mode === "waypoint") {
                const { point } = next;
                next.point = { ...point, x: point.x + point.vx * elapsed, y: point.y + point.vy * elapsed };
              }
              const clock = finite(next.duration) ? "duration" : finite(next.timeout) ? "timeout" : null;
              if (clock) next[clock] = Math.max(.05, next[clock] - elapsed);
            }
            return next;
          }) };
        } else if (matches(flight.targetId) || matches(flight.contactId) || matches(flight.until?.contactId) ||
            matches(flight.objective?.contactId)) {
          const coast = { mode: "coast" };
          if (leg) {
            coast.duration = flight.duration ?? flight.timeout ?? 1;
            if (flight.onFailure !== undefined) coast.onFailure = flight.onFailure;
          }
          return coast;
        }
      }
      const flight = withoutTarget(draft?.flight ?? ship.flight);
      if (flight) tasks.push("flight");
      for (const type of ["laser", "shield", "sensor", "deceiver"]) {
        const mission = Commands.mergeMission(ship.systems?.[type] || {}, draft?.systems?.[type] || {});
        const patch = missionPatch(mission, type);
        const groupPatches = mission.groups?.map(group => missionPatch(group, type));
        if (patch || groupPatches?.some(Boolean)) {
          systems[type] = patch ?? {};
          if (groupPatches) systems[type].groups = mission.groups.map((group, i) =>
            groupPatches[i] ? { ...group, ...groupPatches[i] } : group);
          tasks.push(type);
        }
      }
      for (const module of ship.inventory || []) {
        if (!(module.hp > 0) || !(module.mission || draft?.moduleMissions?.[module.id])) continue;
        const mission = Commands.moduleSettings(ship, module, draft);
        const patch = missionPatch(mission, module.type);
        if (patch) {
          moduleMissions[module.id] = patch;
          if (!tasks.includes(module.type)) tasks.push(module.type);
        }
      }
      if (tasks.length) pins.push({ shipId: ship.id, shipName: ship.name ?? ship.id, tasks,
        ...(includeEdits && { flight, systems, moduleMissions }) });
    }
    return pins;
  }
  const staleFireSeconds = 30;
  const groupedEvidenceMeaning = "Delivered reports grouped once across own receivers; not hulls (one hull can make several groups, one group can hide several). No distinct-ship estimate exists.";
  // Evidence-quality rejections share one remedy, so they collapse into one
  // family instead of crowding out geometric or own-hardware reasons.
  const hitConfirmation = "Unavailable by design: current rules deliver no impact flash, hit, damage or kill receipt to the shooter. Indirect only: later delivered tracks of the same contact (changed acceleration, dimmer drive/emission, a hull that stops maneuvering) and changes in enemy fire you receive. Track loss, stale support or a quiet contact is not a kill. Transient light from a discharge or detonation is ordinary received evidence, never a casualty receipt. Own pulses are reported per execution window (combat.fireStatus pulsesEmitted, pulsesPerMinute, fired targets), never per hit.";
  const evidenceWhileFiringScope = "other unranged/stale hypotheses while own lasers fired at ranged tracks; not a blocker of the fired targets";
  const trackEvidenceReasons = new Set(["stale-track", "max-evidence-age", "ranged-track-required", "designated-track-not-delivered"]);
  const rejectionHints = {
    "insufficient-track-evidence": "Needs a fresh ranged track delivered to this hull on its layer; bearings, old or undelivered reports are not fire solutions.",
    "bearing-only-no-range": "Bearing-only hypothesis: no range. Inspect own sensor orders and receiver-local contacts for ranging options.",
    "pulse-reach": "Target estimate beyond pulse reach; closer range or a nearer delivered track can qualify.",
    "target-occluded": "Line of sight blocked; see occluders for the blocker and a clear-sight geometry.",
    "own-active-shield": "Own shield covers the firing bearing; link it with sync-open to the laser or adjust shield duty/facing.",
    "friendly-beam-obstruction": "Own hull in the beam path; validate/preview names it and a separation.",
    "pointing-arc": "Target outside the laser pointing arc for this hull's attitude.",
    "hit-probability-floor": "Estimated hit probability below the fire policy floor; uncertainty or range too large.",
    "no-finite-light-intercept": "No light-time intercept for the estimated motion.",
    cadence: "Laser clock is more than one fire-control cycle away; inspect the module nextFire. A wait within one cycle is not reported as a block.",
  };
  // Concrete ways to qualify a target for the dominant withheld-fire family; physics is unchanged.
  const fireRemedies = {
    "insufficient-track-evidence": "Standard fire needs >=2 ranged observations <=8s old on this hull's layer; maxEvidenceAge can tighten, not extend, that cap. Aim own/ally active sensors or close range; bearings never qualify.",
    "hit-probability-floor": "Hit probability below the floor: close range or refresh ranged observations.",
    "pulse-reach": "Beyond pulse reach: close range.",
    "target-occluded": "A body blocked line of sight; see hulls[].blocker.",
    "friendly-beam-obstruction": "Own hull in the beam path; see hulls[].friendlyObstruction.",
    "own-active-shield": "Own shield raised; link it sync-open with syncSystem:'laser'.",
  };
  // Line-of-fire gates run only after a target's evidence and reach
  // qualified, so any occurrence is the actual blocker of a fireable solution;
  // it leads the summary even when bearing/stale-hypothesis rejections outnumber it.
  const lineOfFireReasons = new Set(["target-occluded", "friendly-beam-obstruction", "own-active-shield"]);
  const rejectionFamily = reason => trackEvidenceReasons.has(reason) ? "insufficient-track-evidence" : reason;
  // Actionable families (line of fire, then reach/probability) lead; evidence insufficiency repeats
  // for every retained stale or bearing-only hypothesis, so its raw count does not make it the blocker.
  const actionable = reason => lineOfFireReasons.has(reason) ? 2 : rejectionFamily(reason) === "insufficient-track-evidence" ? 0 : 1;
  // Optional per-target rows add distinct target counts and the freshest example per family,
  // so repeated evaluations of many hypotheses read as one bounded reason.
  function rejectionSummary(withheld = {}, limit = 3, targetRows = null) {
    const families = new Map();
    for (const [reason, count] of Object.entries(withheld || {})) {
      if (!(count > 0)) continue;
      const key = rejectionFamily(reason);
      const row = families.get(key) || { reason: key, count: 0 };
      row.count += count;
      if (key !== reason) (row.parts ||= {})[reason] = (row.parts[reason] || 0) + count;
      families.set(key, row);
    }
    const examples = new Map();
    for (const target of targetRows || []) for (const [reason, count] of Object.entries(target.withheld || {})) {
      if (!(count > 0)) continue;
      const key = rejectionFamily(reason), entry = examples.get(key) || { targets: new Set(), latest: null };
      entry.targets.add(target.contactId);
      const age = target.currentEvidence?.age ?? target.evidenceAge, best = entry.latest;
      if (!best || (target.at ?? -Infinity) > (best.at ?? -Infinity) || (target.at ?? -Infinity) === (best.at ?? -Infinity) &&
          ((age ?? Infinity) < (best.evidenceAge ?? Infinity) || (age ?? Infinity) === (best.evidenceAge ?? Infinity) && String(target.contactId) < String(best.contactId)))
        entry.latest = { contactId: target.contactId, reason, at: target.at ?? null,
          evidenceAge: finite(age) ? +age.toFixed(1) : null, ...(target.currentEvidence?.kind ? { kind: target.currentEvidence.kind } : {}) };
      examples.set(key, entry);
    }
    const rows = [...families.values()].sort((a, b) => actionable(b.reason) - actionable(a.reason) ||
      b.count - a.count || a.reason.localeCompare(b.reason));
    const total = rows.reduce((n, r) => n + r.count, 0), top = rows.slice(0, limit);
    // Keep the most frequent family visible even when actionable rows fill the list.
    const largest = rows.reduce((a, r) => !a || r.count > a.count ? r : a, null);
    if (limit > 1 && largest && !top.includes(largest)) top[top.length - 1] = largest;
    return { total, ...(targetRows ? { targets: new Set(targetRows.filter(t => Object.values(t.withheld || {}).some(n => n > 0)).map(t => t.contactId)).size } : {}),
      top: top.map(r => ({ ...r, ...(examples.has(r.reason) ? { targets: examples.get(r.reason).targets.size, latest: examples.get(r.reason).latest } : {}),
        ...(rejectionHints[r.reason] ? { hint: rejectionHints[r.reason] } : {}) })),
      omittedReasons: rows.length - top.length, omittedEvaluations: total - top.reduce((n, r) => n + r.count, 0) };
  }
  const matchesContact = (c, id) => Targeting.matches(c, id, true);
  function receiverHoldsContact(view, ship, contact, allowUnowned = false, layer = ship?.layer ?? 0) {
    if (!ship) return false;
    const pictureOwner = ship.contactPictureOwnerId ?? ship.receivedIntel?.contactsSource?.ownerId;
    const owner = contact.ownerId ?? contact.receiverId ?? (view.scope === "receiver" ? ship.id : null);
    if (contact.receiverLocal) return owner === ship.id && (contact.layer ?? 0) === layer;
    if (pictureOwner !== undefined) {
      const stored = ship.receivedIntel?.contacts;
      return owner === pictureOwner && (!stored || Object.hasOwn(stored, contact.id)) &&
        (contact.layer ?? 0) === layer;
    }
    return owner === ship.id || allowUnowned && owner === null;
  }
  function receiverContacts(view, ship, { layer, kind, localOnly, anyLayer, unowned = true } = {}) {
    const intel = view.intelFor?.(ship.id) ?? (view.scope === "receiver" ? view.source?.intelligence : ship.receivedIntel);
    const rows = view.contacts.filter(c => receiverHoldsContact(view, ship, c, unowned && !localOnly, anyLayer ? c.layer ?? 0 : layer));
    return kind === "cargo" ? Targeting.cargoContacts(rows, intel?.survey, view.time, Targeting.pictureOwner(ship)) : rows;
  }
  function resolveReceiverContact(view, id, ownerId = null, { localOnly = false, layer, kind, requireDelivery, identityOnly } = {}) {
    const ref = Targeting.parseReference(id);
    kind ??= ref?.localId.startsWith("cargo-") ? "cargo" : undefined;
    const related = !localOnly && !kind && view.scope === "commander" && ((raw, ship, rows) => {
      // Different pictures can name the same independently delivered observation.
      // Association requires positive shared evidence, never proximity or a local ID match.
      if (!receiverGroupViews.has(view)) receiverGroupViews.set(view, { ...view,
        contacts: view.contacts.filter(c => Targeting.delivered(c, view.time)) });
      const groups = fleetContactGroups(receiverGroupViews.get(view));
      return rows.filter(c => groups.some(group => group.includes(c) && group.some(q => matchesContact(q, raw))));
    });
    return Targeting.resolveReference(id, { at: view.time, receivers: view.own, receiverId: ownerId,
      kind, layer, requireDelivery, identityOnly, related,
      contactsFor: ship => receiverContacts(view, ship, { layer, kind, localOnly, unowned: ownerId !== null,
        anyLayer: ownerId === null && layer === undefined }),
      unowned: ownerId === null && view.scope === "commander" ? view.contacts.filter(c =>
        (c.ownerId ?? c.receiverId) == null && !c.receiverLocal) : undefined,
      aliasesFor: ship => view.intelFor?.(ship.id)?.contactAliases ?? ship.receivedIntel?.contactAliases ??
        view.source?.intelligence?.contactAliases });
  }
  function canonicalContact(view, id, ownerId = null) {
    return resolveReceiverContact(view, id, ownerId).contact;
  }
  function contactLookup(view, id, receiverId = null) {
    const picture = view.scope === "commander" ? fleetPicture(view) : null;
    const group = picture?.rows.find(g => g.id === id || g.members.some(c => matchesContact(c, id)));
    const global = resolveReceiverContact(view, id, receiverId);
    const receivers = receiverId ? [receiverId] : [...new Set(global.entries.map(row => row.receiverId).filter(Boolean))];
    const rows = receivers.map(owner => {
      const resolution = resolveReceiverContact(view, id, owner), c = resolution.contact;
      const hull = view.own.find(s => s.id === owner);
      return { receiverId: owner, receiverStatus: hull?.alive === false ? "destroyed-own-receiver" : "own-receiver",
        localId: c?.id ?? null, resolution: resolution.via, reference: resolution.reference,
        address: c ? Targeting.address("receiver", owner, c.id) : null,
        ...(!c ? { ...Targeting.referenceDetails(resolution),
          recovery: "Choose an acceptedForms address and preview/validate. This selects delivered evidence, not a confirmed physical identity." } : {}),
        evidence: c ? { kind: c.kind, status: contactState(view, c), observedAt: measurementEpoch(c),
          ageSeconds: contactAge(view, c), stateEpoch: c.stateEpoch ?? c.epoch ?? null,
          deliveredAt: c.deliveredAt ?? null } : null,
        inspect: { kind: "contact", id: c ? Targeting.address("receiver", owner, c.id) : id,
          shipId: owner, facet: "audit" } };
    });
    return { requestedId: id, fleetId: global.reference ?? group?.id ?? null, receiverHypotheses: group?.members.length ?? rows.length,
      ...(!global.contact ? Targeting.referenceDetails(global) : {}),
      rows, total: rows.length,
      meaning: "IDs, aliases and receiver names identify evidence addresses, not authenticated enemy hulls. A destroyed own receiver's name in an address does not make a fresh relayed estimate a destroyed target. Original age and local resolution remain separate.",
      ...(!rows.length ? { recovery: "Inspect contact facet:lookup without id for the ranked fleet index; map aliases require map lookup with their snapshotId." } : {}) };
  }
  function resolveReceiverDesignations(view, command) {
    const resolutions = [], unresolved = [], pendingShipIds = new Set();
    if (!Array.isArray(command?.groups)) return { command, resolutions, unresolved, pendingShipIds: [] };
    const stagedChildren = new Set();
    for (const op of Array.isArray(command.reconfigure) ? command.reconfigure : [])
      if (op?.kind === "separate" && typeof op.childId === "string" && !view.own.some(ship => ship.id === op.childId))
        stagedChildren.add(op.childId);
    const next = clone(command);
    for (const [groupIndex, group] of next.groups.entries()) {
      const resolve = (id, path, fieldPath, layer) => {
        if (typeof id !== "string" || ["gate", "nearest-contact", "any-contact"].includes(id)) return id;
        const shipIds = group.shipIds || [], ref = Targeting.parseReference(id);
        // Delivery to a staged child is unknown, but an exact address for another hull is already wrong.
        if (ref?.scope === "receiver" && shipIds.some(shipId => shipId !== ref.memberId)) {
          for (const shipId of shipIds) {
            if (shipId === ref.memberId) continue;
            const child = stagedChildren.has(shipId);
            unresolved.push({ code: "CONTACT_RECEIVER_MISMATCH", shipId, path: fieldPath, targetId: id,
              qualifiedReceiverId: ref.memberId,
              message: `This address belongs to ${ref.memberId}, not ${shipId}.`,
              ...(child ? { conditionalTargetId: Targeting.address("receiver", shipId, ref.localId) } : {}),
              recovery: (child ? "The conditional address is not evidence of inheritance; preview/validate it after the split." :
                "Choose this hull's exact address from contact lookup.") +
                " For shared intent use a delivered fleet hypothesis and verify each recipient." });
          }
          return id;
        }
        const qualified = ref?.scope !== "local";
        const addressed = shipIds.map(shipId => {
          if (!stagedChildren.has(shipId)) return [shipId, resolveReceiverContact(view, id, shipId, {
            layer, kind: fieldPath.endsWith("cargoId") ? "cargo" : undefined })];
          pendingShipIds.add(shipId);
          return [shipId, null];
        });
        const common = addressed[0]?.[1]?.contact?.id;
        const shared = common !== undefined && addressed.every(([, r]) => r?.contact?.id === common);
        for (const [shipId, r] of addressed) if (r && (r.ambiguous ||
          qualified && !r.contact || !shared && addressed.length > 1 && r.contact && r.contact.id !== id)) unresolved.push({
          code: r.ambiguous ? "FLEET_DESIGNATION_AMBIGUOUS" : r.contact ? "FLEET_DESIGNATION_SHARED_GROUP" :
            ref?.scope === "receiver" ? "CONTACT_RECEIVER_MISMATCH" : "FLEET_DESIGNATION_NOT_DELIVERED",
          shipId, path: fieldPath, fleetId: id, targetId: id, ...Targeting.referenceDetails(r),
          recovery: "Choose an acceptedForms address from this receiver’s delivered picture, then preview/validate." });
        if (!shared || common === id) return id;
        for (const [shipId, r] of addressed)
          resolutions.push({ code: "FLEET_DESIGNATION_RESOLVED", shipId, path, from: id, to: common, basis: r.via });
        return common;
      };
      const walk = (value, path, fieldPath) => {
        if (!value || typeof value !== "object") return;
        for (const [key, field] of Object.entries(value)) {
          const nextPath = `${path}.${key}`;
          const nextField = Array.isArray(value) ? `${fieldPath}[${key}]` : fieldPath ? `${fieldPath}.${key}` : key;
          if (["contactId", "cargoId", "targetId"].includes(key)) value[key] = resolve(field, nextPath, nextField,
            key === "contactId" && value.mode === "breach-intercept" ? value.toLayer ?? 0 : undefined);
          else if (key === "targetIds" && Array.isArray(field)) value[key] = field.map((id, i) => resolve(id, `${nextPath}[${i}]`, `${nextField}[${i}]`));
          else walk(field, nextPath, nextField);
        }
      };
      walk(group, `groups[${groupIndex}]`, "");
    }
    return { command: resolutions.length ? next : command, resolutions, unresolved, pendingShipIds: [...pendingShipIds] };
  }
  function laserIntents(ship, command = {}) {
    command ??= {};
    const patches = (command.groups || []).filter(g => g.shipIds?.includes(ship.id));
    const whole = Object.assign({}, ...patches.map(g => g.systems?.laser));
    const exact = Object.assign({}, ...patches.map(g => g.moduleMissions));
    const rows = new Map();
    for (const m of ship.inventory || []) {
      if (m.type !== "laser" || !(m.hp > 0)) continue;
      const base = m.mission || ship.systems?.laser;
      const intent = Commands.mergeMission(Commands.mergeMission(exact[m.id] === null ? ship.systems?.laser : base, whole), exact[m.id] || {});
      const value = pick(intent, ["enabled", "mode", "targetId", "targetIds", "priority", "firePolicy", "maxEvidenceAge",
        ...(intent.mode === "fixed" ? ["heading", "width"] : [])]);
      const key = JSON.stringify(value);
      if (!rows.has(key)) rows.set(key, { ...value, moduleIds: [] });
      rows.get(key).moduleIds.push(m.id);
    }
    return [...rows.values()];
  }
  function localLaserContacts(view, ship, intent) {
      const local = receiverContacts(view, ship);
      const listed = intent.mode === "track" ? new Set((intent.targetIds || [intent.targetId]).flatMap(id =>
        resolveReceiverContact(view, id, ship.id).entries.map(entry => entry.contact))) : null;
      return local.filter(c => c.kind === "track" && c.observations >= 2 && Targeting.delivered(c, view.time) &&
        (!listed || listed.has(c)));
  }
  function fireEvidenceWarnings(view, command = {}, ships = view.own) {
    const warnings = [];
    for (const ship of ships) for (const intent of laserIntents(ship, command)) {
      if (!intent.enabled || intent.firePolicy !== "eliminate") continue;
      for (const c of localLaserContacts(view, ship, intent)) {
        const age = view.time - measurementEpoch(c);
        if (!(age > staleFireSeconds) || intent.maxEvidenceAge != null && age > intent.maxEvidenceAge) continue;
        if (warnings.some(w => w.shipId === ship.id && w.contactId === c.id)) continue;
        warnings.push({ code: "STALE_FIRE_EVIDENCE", shipId: ship.id, contactId: c.id, evidenceAge: age,
          thresholdSeconds: staleFireSeconds, firePolicy: "eliminate",
          message: `Standing eliminate intent may fire on evidence ${Math.round(age)} s old; not proof the target survives.`,
          alternatives: ["Refresh receiver sensing", "Retarget", "Set systems.laser.maxEvidenceAge", "Disable laser intent"] });
      }
    }
    return warnings;
  }
  function combatEffectivenessWarnings(view, ship, command = {}) {
    if (ship.alive === false || !ship.inventory?.some(m => m.hp > 0)) return [];
    const patches = (command.groups || []).filter(g => g.shipIds?.includes(ship.id));
    const patch = defencePatch(ship, command), program = stagedProgram(ship, patches);
    const live = ship.inventory.filter(m => m.hp > 0), warnings = [];
    const staleCues = sensorCueDiagnostics(view, ship, command).filter(c => c.staleIndependentAcquisition);
    if (staleCues.length) warnings.push({ code: "STALE_INDEPENDENT_ACQUISITION", blocking: false, mustSee: true,
      shipId: ship.id, cues: staleCues.slice(0, 3).map(c => ({ moduleId: c.moduleId, cue: c.cue,
        originalAgeSeconds: c.cueOriginalAgeSeconds, independentAgeSeconds: c.independentAgeSeconds,
        freshestDeliveredAgeSeconds: c.evidenceAgeSeconds })),
      omittedCues: Math.max(0, staleCues.length - 3),
      message: `${ship.id}: stale independent acquisition; own sensors remain tied to an old cue. Delivered relays remain usable.`,
      recovery: "Re-cue or widen this hull's own sensors, or explicitly retain reliance on delivered allied ranging.",
      inspect: { kind: "ship", id: ship.id, facet: "sensing" } });
    for (const intent of laserIntents(ship, command).filter(i => i.enabled !== false)) {
      const ids = (intent.targetIds || [intent.targetId]).filter(Boolean);
      const contacts = view.contacts.filter(c => (!c.ownerId || c.ownerId === ship.id) &&
        (c.deliveredAt ?? view.time) <= view.time && (measurementEpoch(c) ?? Infinity) <= view.time &&
        (intent.mode !== "track" || ids.some(id => matchesContact(c, id) ||
          canonicalContact(view, id, ship.id)?.id === c.id)));
      const cap = Math.min(8, intent.maxEvidenceAge ?? 8);
      const ranged = contacts.filter(c => c.kind === "track" && c.observations >= 2 &&
        [c.x, c.y, c.vx, c.vy].every(finite));
      if (!contacts.length || ranged.some(c => view.time - measurementEpoch(c) <= cap)) continue;
      warnings.push({ code: "WEAPON_RANGE_INADEQUATE", blocking: false, mustSee: true, shipId: ship.id,
        moduleIds: intent.moduleIds.slice(0, 8), omittedModules: Math.max(0, intent.moduleIds.length - 8),
        reason: ranged.length ? "only-stale-range" : "bearing-only-or-unqualified-range",
        freshAgeSeconds: cap, youngestRangeAgeSeconds: ranged.length ? Math.min(...ranged.map(c => view.time - measurementEpoch(c))) : null,
        message: `${ship.id}: weapons have ${ranged.length ? "only stale range" : "bearings/unqualified range"}; legal intent is not fresh range.`,
        recovery: "Refresh own/delivered allied ranging; inspect acquisition for age and firing gates.",
        inspect: { kind: "ship", id: ship.id, facet: "acquisition" } });
    }
    const sensor = Commands.mergeMission(ship.systems?.sensor, patch.systems?.sensor || {});
    const ranges = s => s && s.mode !== "off" && s.active === true && s.schedule?.duty !== 0;
    const rangingResponses = (program?.responses || []).filter(r => r.ranging?.active !== false && r.ranging);
    const rangeIntent = ranges(sensor) || sensor.groups?.some(ranges) || rangingResponses.length > 0;
    if (rangeIntent && !live.some(m => m.type === "sensor" && !m.payloadId) &&
        (ship.inventory.some(m => m.type === "sensor") || patch.systems?.sensor || rangingResponses.length))
      warnings.push({ code: "RANGING_NO_LIVE_SENSOR", blocking: false, mustSee: true, shipId: ship.id,
        responseIds: rangingResponses.map(r => r.id).slice(0, 8),
        message: `${ship.id}: active ranging is ordered, but this hull has no operational sensor. A ranging intent cannot refresh target evidence.`,
        recovery: "Regroup a live sensor onto this hull or use reports actually delivered to it; disable/remove the ineffective ranging task if it is not intended." });
    for (const intent of laserIntents(ship, command).filter(i => i.enabled !== false && i.mode === "track")) {
      const ids = (intent.targetIds || [intent.targetId]).filter(Boolean);
      const tracks = ids.map(id => canonicalContact(view, id, ship.id));
      const cap = intent.firePolicy === "eliminate" ? intent.maxEvidenceAge ?? Infinity : Math.min(intent.maxEvidenceAge ?? Infinity, 8);
      const ages = tracks.map(c => c?.kind === "track" ? view.time - measurementEpoch(c) : null);
      if (!ids.length || !finite(cap) || !ages.every(age => finite(age) && age > cap)) continue;
      warnings.push({ code: "LASER_DESIGNATIONS_STALE", blocking: false, mustSee: true, shipId: ship.id,
        moduleIds: intent.moduleIds.slice(0, 8), omittedModules: Math.max(0, intent.moduleIds.length - 8),
        targetIds: ids.slice(0, 8), omittedTargets: Math.max(0, ids.length - 8),
        authoredMaxEvidenceAge: intent.maxEvidenceAge ?? null, effectiveMaxEvidenceAge: cap,
        youngestEvidenceAge: Math.min(...ages),
        message: `${ship.id}: all ${ids.length} designated tracks for this laser group exceed the effective ${cap}s original-evidence age cap; authored cap ${intent.maxEvidenceAge ?? "none"}. This group cannot fire at them now.`,
        recovery: "Refresh receiver-local ranging or designate a fresh delivered eligible track. Standard fire caps age at8s; increasing maxEvidenceAge cannot relax it. Explicit eliminate uses different eligibility gates, not refreshed evidence." });
    }
    const shieldResponses = (program?.responses || []).some(r => r.orders?.systems?.shield?.enabled === true ||
      r.payloadDefense?.shield || r.steadyShield);
    const banks = live.filter(m => m.type === "shield" && !m.payloadId &&
      (shieldResponses || Commands.moduleSettings(ship, m, patch).enabled !== false));
    if (banks.length && banks.every(m => finite(m.shieldCharge) && m.shieldCharge <= 0))
      warnings.push({ code: "SHIELD_BANKS_EMPTY", blocking: false, mustSee: true, shipId: ship.id,
        moduleIds: banks.slice(0, 8).map(m => m.id), omittedModules: Math.max(0, banks.length - 8),
        message: `${ship.id}: all ${banks.length} tasked operational shield banks have zero charge now. Facing/scheduling them cannot provide current absorption.`,
        recovery: `Reduce delivered-fire exposure or face a charged bank if available. Recharge waits${view.rules?.shieldCooldown ?? "unknown"}s without hits, then restores${view.rules?.shieldRecharge ?? "unknown"} charge/s up to${view.rules?.shieldCapacity ?? "unknown"}; schedules do not restore charge. Inspect ship resources for each bank's clock.` });
    return warnings;
  }
  // Fixed laser mode is an arc limit on automatic targeting, never area fire along a bearing.
  const fixedArcMeaning = "fixed = automatic fire only at eligible ranged tracks inside heading ± width/2; never area fire along the bearing, and bearing-only (unranged) contacts in the arc cannot be fired on.";
  function fixedArcs(ship, command = {}) {
    return laserIntents(ship, command).filter(i => i.enabled !== false && i.mode === "fixed" && finite(i.heading) && finite(i.width))
      .map(i => ({ moduleIds: i.moduleIds, heading: +i.heading.toFixed(3), width: +i.width.toFixed(3) }));
  }
  function arcContacts(view, ship, arc) {
    const inArc = bearing => Math.abs(Math.atan2(Math.sin(bearing - arc.heading), Math.cos(bearing - arc.heading))) <= arc.width / 2;
    const receiver = c => c.ownerId ?? c.receiverId ?? null;
    const pool = [...view.contacts.filter(c => !c.mergedInto && [null, ship.id].includes(receiver(c))),
      ...Object.values(ship.receivedIntel?.contacts || {})];
    const ranged = [], bearingOnly = [];
    for (const c of pool) {
      const bearing = c.bearing ?? c.angle;
      if (c.kind === "track" && finite(c.x) && finite(c.y)) {
        if (!ranged.includes(c.id) && inArc(Math.atan2(c.y - ship.y, c.x - ship.x))) ranged.push(c.id);
      } else if (c.kind === "bearing" && finite(bearing) && receiver(c) === ship.id &&
        !bearingOnly.includes(c.id) && inArc(bearing)) bearingOnly.push(c.id);
    }
    return { rangedInArc: ranged.slice(0, 4), bearingOnlyInArc: bearingOnly.slice(0, 4) };
  }
  function fixedArcWarnings(view, command = {}, ships = view.own) {
    command ??= {};
    const warnings = [];
    for (const ship of ships) {
      const patches = (command.groups || []).filter(g => g.shipIds?.includes(ship.id));
      const drafted = patches.some(p => p.systems?.laser?.mode === "fixed" ||
        Object.entries(p.moduleMissions || {}).some(([id, m]) => m?.mode === "fixed" && ship.inventory?.some(h => h.id === id && h.type === "laser")));
      if (!drafted) continue;
      for (const arc of fixedArcs(ship, command)) {
        const seen = arcContacts(view, ship, arc);
        warnings.push({ code: "LASER_FIXED_ARC", shipId: ship.id, ...arc, ...seen,
          message: `${ship.id}: fixed laser arc ${arc.heading}±${+(arc.width / 2).toFixed(3)} rad fires only at eligible ranged tracks inside it; it is not area fire along the bearing.` +
            (seen.bearingOnlyInArc.length ? ` Bearing-only in arc (no range, cannot be fired on): ${seen.bearingOnlyInArc.join(", ")}.` : "") +
            (seen.rangedInArc.length ? ` Ranged tracks in arc that may receive pulses: ${seen.rangedInArc.join(", ")}.` : " No delivered ranged track is currently in the arc.") });
      }
    }
    return warnings;
  }
  // Only signatures delivered to this shooter qualify; struck-owner receipts never do.
  function targetShieldSignal(view, ship, id, window = [null, null]) {
    const c = canonicalContact(view, id, ship.id), owner = c?.ownerId ?? c?.receiverId;
    if (!c || owner !== ship.id && !(owner == null && (view.scope === "receiver" || view.own.length === 1)) ||
      !finite(c.deliveredAt) || c.deliveredAt > view.time) return null;
    const signals = [], shield = c.shieldEvidence, band = c.bands?.shield;
    if (typeof shield?.raised === "boolean" && finite(shield.observedAt) && finite(shield.receivedAt) &&
      shield.observedAt <= shield.receivedAt && shield.receivedAt <= c.deliveredAt) {
      signals.push({ kind: "raised-state", state: shield.raised ? "raised-observed" : "lowered-observed",
        observedAt: shield.observedAt, receivedAt: shield.receivedAt });
    }
    if (["present", "weak", "not-detected"].includes(band?.state) && finite(band.epoch) &&
      band.epoch <= c.deliveredAt && (!finite(c.receivedAt) ||
        band.epoch <= c.receivedAt && c.receivedAt <= c.deliveredAt)) {
      signals.push({ kind: "shield-band", state: band.state, exposureAt: band.epoch,
        receivedAt: finite(c.receivedAt) ? c.receivedAt : null });
    }
    const epoch = s => s.observedAt ?? s.exposureAt;
    const signal = signals.sort((a, b) => epoch(b) - epoch(a))[0];
    const provenance = fireEvidence(view, ship, c);
    return signal ? { ...signal, source: provenance.source, photonObserverId: provenance.originId,
      deliveredAt: c.deliveredAt, ageSeconds: +(view.time - epoch(signal)).toFixed(3),
      observedInWindow: finite(window[0]) && finite(window[1]) ?
        epoch(signal) >= window[0] && epoch(signal) <= window[1] : null } : null;
  }
  const targetEffectMeaning = "Own emitted pulses only. Remote shield-interception and hull-damage light is not modelled: null means unavailable, not zero. Shield sensing is not pulse attribution, charge or damage; a shield band can be cold hardware or a projection.";
  const shieldSeenDuringFire = signal => signal?.observedInWindow === true &&
    ["raised-observed", "present"].includes(signal.state);
  function shieldCounterNote(view) {
    const { shieldCapacity: buffer, shieldCooldown: pause, shieldRecharge: recharge } = view.rules || {};
    if (![buffer, pause, recharge].every(finite)) return null;
    return `If fire is meeting a shield: public buffer ≈${buffer} per module; on-arc hits less than ${pause} s apart drain it; ` +
      `≥${pause} s without hits permits ${recharge}/s recharge; outside-arc bearings and payload blasts bypass shields. Rules math, not measured absorption or a required tactic.`;
  }
  function fireLedgerSummary(view, ship, limit = 3) {
    const ledger = ship.fireLedger;
    if (!ledger?.pulsesEmitted) return null;
    const rows = [...ledger.targets].sort((a, b) => b.pulsesEmitted - a.pulsesEmitted || a.contactId.localeCompare(b.contactId));
    const effect = id => {
      const e = targetShieldSignal(view, ship, id);
      return e?.state === "raised-observed" ? `target shield observed raised at t=${Math.round(e.observedAt)}` :
        e?.kind === "shield-band" && ["present", "weak"].includes(e.state) ?
          `shield band ${e.state} at exposure t=${Math.round(e.exposureAt)}; not an interception` : "none delivered";
    };
    return { pulses: ledger.pulsesEmitted, since: ledger.firstFireAt, lastAt: ledger.lastFireAt,
      targets: rows.slice(0, limit).map(t => [canonicalContact(view, t.contactId, ship.id)?.id ?? t.contactId, t.pulsesEmitted, effect(t.contactId)]),
      ...(rows.length > limit || ledger.omittedTargets ? { otherTargets: rows.length - Math.min(limit, rows.length) + ledger.omittedTargets } : {}),
      effectEvidence: "Own pulses spent since first fire, never hits: rules deliver no hit, damage or kill receipt. Only ordinary delivered evidence (e.g. an active return showing a raised target shield) is listed." };
  }
      // Shared laser-window/shield-raised timeline for one ship under a draft command.
      // Per-ship shield coverage across scheduled laser fire windows for one draft rollout.
  // Descriptive tradeoff evidence, not a recommendation: open shields pass own pulses but leave hardware exposed.
    // Effective per-bank shield timeline for one rollout from own orders: when each bank of identical
  // effective settings is raised, lowered or pulse-gated, which owner's setting governs it, which installed
  // responses can replace it, and its current charge. Scheduled exposure is not survivability.
              // Own installed ranging sensors whose effective task is active (not passive/off).
            // A bearing aligned with a ranged track is consistency, not authenticated association.
    // Most actionable present reason leads: line of fire, then reach, other gates, evidence insufficiency last.
    // A captain receiver does not know allied hardware: alliedHardware:false reports that instead of
  // inferring that no ally can range.
            // Fresh delivered ranged tracks on this receiver that qualify for an explicit track intent but are not on its list.
  // Each delivered hypothesis is its own row (no collinear merging); eligibility is the same conditional boundary forecast.
                  // Why an armed hull holding fresh delivered enemy hypotheses emitted no pulses. Receiver-local evidence, own
  // hardware/orders and this boundary's conditional fire forecasts only; it reads existing gates, never re-derives physics.
                                    // Direction and 3-sigma half-angle of a delivered hypothesis from this hull now (bearing parallax since measurement is unknown).
                                                                // An own hull occluding an own laser line: exact own positions plus the delivered target estimate.
  // The runtime fire gate sweeps the friendly navigation radius; the conservative preview gate is larger.
    // Current blockers come only from this boundary's delivered forecasts, never rollout counters.
      // Age labels are derived at the current snapshot; a relayed packet's stored label is not current evidence.
  // Exact delivered rows stay lossless; only age labels a relayed packet itself carries are restated at present age.
      const fleetPictures = new WeakMap(), fleetGroups = new WeakMap(), receiverGroupViews = new WeakMap(), trackPictures = new WeakMap();
  function receiverWeaponEvidence(view, members) {
    return view.own.filter(ship => ship.alive !== false &&
      ship.inventory?.some(m => ["laser", "warhead"].includes(m.type) && m.hp > 0)).map(ship => {
      const contact = members.filter(c => receiverHoldsContact(view, ship, c) &&
        (c.deliveredAt ?? Infinity) <= view.time)
        .sort((a, b) => measurementEpoch(b) - measurementEpoch(a) ||
          Number(a.fireControl?.source !== "own") - Number(b.fireControl?.source !== "own"))[0];
      const evidence = contact?.weaponEvidence;
      const missing = evidence?.missing ?? [contact ? "qualification-unavailable" : "receiving-ship-contact-required"];
      const rangeless = contact?.kind === "bearing" && evidence?.designationEligible !== true ? bearingRangeDiagnosis(view, contact) : null;
      const along = rangeless?.alongRangedTracks[0];
      const next = !contact ? "Acquire a local ranged track or await an allied track actually delivered to this hull." :
        rangeless ? `No range on a bearing-only track${along ? `; it lies along ranged track ${along.contactId}, which fire control evaluates separately` : ""}. ` +
          rangeless.recoveries.join(" ") :
        missing.includes("two-weapon-ranging-observations-required") || missing.includes("finite-ranged-state-required") ?
          "Acquire further receiver-local weapon-ranging observations or await a delivered qualifying relay." :
        missing.includes("same-layer-required") ? "Acquire a same-layer ranged estimate." :
        missing.length ? "Inspect this receiver's exact contact evidence; qualification is unavailable." :
          "Evidence qualifies; current range, freshness, pointing, line of fire and cadence still govern firing.";
      return { shipId: ship.id, contactId: contact?.id ?? null,
        designationEligible: contact ? evidence?.designationEligible ?? null : false,
        observations: evidence?.observations ?? null,
        requiredObservations: evidence?.requiredObservations ?? null,
        missing, ...(rangeless ? { blocker: rangeless.reason, ...(along ? { alongRangedTrack: along.contactId } : {}) } : {}),
        nextObtainableEvidence: next };
    });
  }
  function fleetContactGroups(view) {
    if (fleetGroups.has(view)) return fleetGroups.get(view);
    const parents = view.contacts.map((_, i) => i), identities = new Map();
    const agesByContact = new Map(view.contacts.map(c => [c, contactAge(view, c)]));
    const statesByContact = new Map(view.contacts.map(c => [c, ageState(agesByContact.get(c))]));
    const age = c => agesByContact.get(c);
    const state = c => statesByContact.get(c);
    const live = view.contacts.map(c => state(c) === "current" ? [c] : []);
    const versions = view.contacts.map(() => 0), rejected = new Map();
    const find = i => {
      while (parents[i] !== i) { parents[i] = parents[parents[i]]; i = parents[i]; }
      return i;
    };
    const compatible = (a, b) => {
      if (a.kind !== b.kind || a.layer !== b.layer) return false;
      const scan = c => c.measurement?.scanId ?? c.scanId;
      if (scan(a) !== undefined && scan(a) === scan(b) && a.observationId !== undefined &&
          b.observationId !== undefined && a.observationId !== b.observationId) return false;
      if (a.kind === "bearing") return a.sourceId === b.sourceId;
      if (![a, b].every(c => [c.x, c.y, c.vx, c.vy, c.epoch, c.positionSigma, c.velocitySigma].every(finite)))
        return ["x", "y", "vx", "vy", "epoch"].every(k => a[k] === b[k]);
      const dt = c => view.time - c.epoch;
      const sigma = c => c.positionSigma + Math.abs(dt(c)) * c.velocitySigma;
      return Math.hypot(a.x + a.vx * dt(a) - b.x - b.vx * dt(b),
        a.y + a.vy * dt(a) - b.y - b.vy * dt(b)) <= 4 * (sigma(a) + sigma(b)) &&
        Math.hypot(a.vx - b.vx, a.vy - b.vy) <= 4 * (a.velocitySigma + b.velocitySigma);
    };
    const join = (i, j) => {
      const a = find(i), b = find(j);
      if (a === b) return;
      const lo = Math.min(a, b), hi = Math.max(a, b), key = lo * parents.length + hi;
      const previous = rejected.get(key);
      if (previous && previous[0] === versions[lo] && previous[1] === versions[hi]) return;
      // Old shared support cannot bridge two now-distinct current estimates.
      // Require complete-link agreement, not transitive geometric proximity.
      if (!live[a].every(x => live[b].every(y => compatible(x, y)))) {
        rejected.set(key, [versions[lo], versions[hi]]);
        return;
      }
      parents[a] = b;
      for (const contact of live[a]) live[b].push(contact);
      live[a] = [];
      versions[b]++;
    };
    view.contacts.forEach((c, i) => {
      const keys = [c.observationId, ...(c.evidenceIds || [])].filter(id => id !== undefined && id !== null)
        .map(id => JSON.stringify([c.kind, "observation", id]));
      for (const origin of [c.origin, ...(c.lineageOrigins || c.lineage || [])].filter(Boolean))
        keys.push(JSON.stringify([c.kind, "origin", origin.observerId, origin.trackId]));
      // Repeating a key cannot enable a previously refused complete-link join.
      for (const key of new Set(keys)) {
        const roots = [], seen = new Set();
        // Keep the first occurrence of each root, in the original prior order.
        // Merges only grow roots, so another copy cannot reverse a refusal.
        for (const prior of identities.get(key) || []) {
          const root = find(prior);
          if (seen.has(root)) continue;
          seen.add(root);
          roots.push(root);
          join(i, root);
        }
        roots.push(i);
        identities.set(key, roots);
      }
    });
    const grouped = new Map();
    view.contacts.forEach((c, i) => {
      const key = find(i);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(c);
    });
    const groups = [...grouped.values()];
    fleetGroups.set(view, groups);
    return groups;
  }
  function fleetPicture(view) {
    if (fleetPictures.has(view)) return fleetPictures.get(view);
    const age = c => contactAge(view, c), state = c => ageState(age(c));
    const own = new Map(view.own.map(s => [s.id, s]));
    const sharedPictures = view.own.some(s => s.contactPictureOwnerId !== undefined ||
      s.receivedIntel?.contactsSource && s.receivedIntel.contactsSource.ownerId !== s.id);
    const rows = fleetContactGroups(view).map(members => {
      // These are copies/revisions of delivered evidence, not independent
      // measurements to fuse, nor a claim about the physical source count.
      members.sort((a, b) => (age(a) ?? Infinity) - (age(b) ?? Infinity) ||
        (a.positionSigma ?? Infinity) - (b.positionSigma ?? Infinity) || String(a.id).localeCompare(String(b.id)));
      const best = members[0], addresses = members.map(c => [c.ownerId ?? c.receiverId ?? null, c.id])
        .map(address => ({ address, key: JSON.stringify(address) }))
        .sort((a, b) => a.key.localeCompare(b.key)).map(row => row.address);
      const freshByReceiver = new Map();
      let receivers, eligible;
      if (sharedPictures) {
        receivers = view.own.filter(s => members.some(c => receiverHoldsContact(view, s, c))).map(s => s.id);
        eligible = view.own.filter(s => s.alive !== false).flatMap(s => members.filter(c =>
          receiverHoldsContact(view, s, c) && c.weaponEvidence?.designationEligible === true).map(c => [s.id, c.id]));
        for (const [receiver, id] of eligible) {
          const c = members.find(c => c.id === id && receiverHoldsContact(view, own.get(receiver), c));
          if (state(c) === "current" && !freshByReceiver.has(receiver)) freshByReceiver.set(receiver, [receiver, id]);
        }
      } else {
        receivers = [...new Set(addresses.map(a => a[0]).filter(Boolean))];
        eligible = members.filter(c => own.get(c.ownerId)?.alive !== false && own.has(c.ownerId) &&
          c.weaponEvidence?.designationEligible === true).map(c => [c.ownerId, c.id]);
        for (const c of members) if (state(c) === "current" && own.get(c.ownerId)?.alive !== false &&
            own.has(c.ownerId) && c.weaponEvidence?.designationEligible === true && !freshByReceiver.has(c.ownerId))
          freshByReceiver.set(c.ownerId, [c.ownerId, c.id]);
      }
      const hypothesisAges = { current: 0, aging: 0, stale: 0, unknown: 0 };
      for (const c of members) hypothesisAges[state(c)]++;
      const ages = members.map(age).filter(finite);
      const recent = members.filter(c => state(c) === "current" && [c.x, c.y, c.vx, c.vy, c.epoch].every(finite));
      const project = c => [c.x + c.vx * (view.time - c.epoch), c.y + c.vy * (view.time - c.epoch)];
      const [x, y] = recent.length ? project(recent[0]) : [];
      const spread = recent.length ? Math.max(...recent.map(c => {
        const [cx, cy] = project(c); return Math.hypot(cx - x, cy - y);
      })) : null;
      return { id: `fleet:${JSON.stringify(addresses[0])}`, representative: best, members, receivers, estimateSpreadKm: spread,
        weaponEvidence: receiverWeaponEvidence(view, members),
        designationTargets: [...freshByReceiver.values()], designationAddressCount: eligible.length, hypothesisAges,
        ageRangeSeconds: ages.length ? [Math.min(...ages), Math.max(...ages)] : null,
        status: state(best), evidenceAge: age(best),
        receiverHypotheses: members.length, association: members.length > 1 ? "shared-delivered-evidence" : "single-receiver-report" };
    });
    const distance = c => {
      if (c.kind === "bearing" || ![c.x, c.y, c.vx, c.vy, c.epoch].every(finite)) return Infinity;
      const dt = view.time - c.epoch, x = c.x + c.vx * dt, y = c.y + c.vy * dt;
      const sites = view.bodies.filter(b => view.publicRelicSites.some(s => s.bodyId === b.id));
      return Math.min(Infinity, ...[...view.own.filter(s => s.alive !== false), ...sites]
        .filter(o => o.layer === c.layer && finite(o.x) && finite(o.y)).map(o => Math.hypot(o.x - x, o.y - y)));
    };
    const rank = { current: 0, aging: 1, unknown: 2, stale: 3 };
    rows.sort((a, b) => rank[a.status] - rank[b.status] ||
      Number(b.representative.kind === "track") - Number(a.representative.kind === "track") ||
      Math.floor((a.evidenceAge ?? Infinity) / 5) - Math.floor((b.evidenceAge ?? Infinity) / 5) ||
      distance(a.representative) - distance(b.representative) ||
      (a.representative.positionSigma ?? Infinity) - (b.representative.positionSigma ?? Infinity) || a.id.localeCompare(b.id));
    const counts = { receiverHypotheses: view.contacts.length, fleetReports: rows.length, current: 0, aging: 0, stale: 0, unknown: 0 };
    for (const row of rows) counts[row.status]++;
    const result = { rows, counts };
    fleetPictures.set(view, result);
    return result;
  }
  function fleetContactRow(view, group, full = false, weaponLimit = 4) {
    const exact = contactRow(view, group.representative);
    const row = full ? exact : pick(exact, ["kind", "layer", "epoch", "stateEpoch", "measurementEpoch", "age", "exposureAt", "receivedAt", "deliveredAt",
      "x", "y", "vx", "vy", "positionSigma", "velocitySigma", "wedge", "siteRay", "evidenceAge", "stale", "sweptClear", "pinnedBy", "motion", "weaponEvidence", "bands"]);
    if (exact.crossFix) Object.assign(row, { crossFix: exact.crossFix, provenance: exact.provenance });
    delete row.weaponEvidence;
    const fireControl = view.own.filter(s => s.alive !== false &&
      (full || s.inventory?.some(m => m.type === "laser" && m.hp > 0))).map(ship => {
      const candidates = group.members.filter(c => c.ownerId === (ship.contactPictureOwnerId ?? ship.id) && c.layer === ship.layer &&
        (c.deliveredAt ?? Infinity) <= view.time).sort((a, b) => measurementEpoch(b) - measurementEpoch(a) ||
          Number(a.fireControl?.source !== "own") - Number(b.fireControl?.source !== "own"));
      const contact = candidates[0];
      const readiness = (contact?.ownerId === ship.id && boundaryFireForecast(view, contact)) || (contact ? {
        source: (contact.estimateReceiverId ?? contact.origin?.observerId ?? contact.ownerId) === ship.id ? "own" : "relayed",
        contactId: contact.id, evidenceAge: contact.evidenceAge, eligible: false,
        reasons: contact.weaponEvidence?.missing?.length ? contact.weaponEvidence.missing : ["forecast-unavailable"],
      } : { source: "none", eligible: false, reasons: ["none-yet"] });
      return { shipId: ship.id, ...(full ? readiness :
        pick(readiness, ["source", "evidenceAge", "eligible", "estimatedHitProbability", "reasons"])) };
    });
    return { ...row, id: group.id, commandable: true, association: group.association,
      representativeEvidence: { contactId: group.representative.id,
        receiverId: group.representative.ownerId ?? group.representative.receiverId ?? null,
        observedAt: measurementEpoch(group.representative) ?? null },
      status: group.status, evidenceAge: group.evidenceAge, receivers: group.receivers,
      receiverHypotheses: group.receiverHypotheses, designationTargets: group.designationTargets,
      designationAddressCount: group.designationAddressCount, hypothesisAges: group.hypothesisAges,
      ageRangeSeconds: group.ageRangeSeconds,
      estimateSpreadKm: group.estimateSpreadKm,
      fireControl, weaponEvidence: group.weaponEvidence.slice(0, weaponLimit),
      omittedWeaponReceivers: Math.max(0, group.weaponEvidence.length - weaponLimit),
      weaponEvidenceDetails: { kind: "contact", id: group.id, facet: "summary" },
      fireControlDetails: { kind: "contact", id: group.id, facet: "fire-control" },
      ...(full ? { targeting: "Fleet ID is standing laser/strike intent. Each hull uses its own fresher track or an actually delivered relay; none yet means wait, never instant sharing. Eligibility is conditional, not a shot." } : {}),
      ...(group.status === "stale" ? { retirement: { reason: "no-delivered-support-for-180s",
        at: measurementEpoch(group.representative) + 180, evidenceRetained: true } } : {}),
      ...(full ? { members: group.members.map(c => ({ ...contactRow(view, c),
        receiverId: c.ownerId ?? c.receiverId ?? null })) } : {}),
      addresses: { kind: "contact", id: group.id, facet: "addresses" },
      lineage: { kind: "contact", id: group.id, facet: "lineage" },
      details: { kind: "contact", id: group.id, facet: "full" } };
  }
  function trackPictureGroups(view) {
    if (trackPictures.has(view)) return trackPictures.get(view);
    const groups = [], buckets = new Map();
    let unassessedReports = 0;
    for (const report of fleetPicture(view).rows.filter(r => ["current", "aging"].includes(r.status))) {
      const c = report.representative, epoch = c.stateEpoch ?? c.epoch;
      if (!(report.evidenceAge >= 0) || measurementEpoch(c) > view.time ||
          (c.deliveredAt ?? c.receivedAt ?? -Infinity) > view.time || epoch > view.time) continue;
      let key = null, bounds = null, angle = null;
      if (c.kind === "track" && [c.x, c.y, c.vx, c.vy, epoch, c.positionSigma, c.velocitySigma].every(finite) &&
          c.positionSigma >= 0 && c.velocitySigma >= 0) {
        const dt = view.time - epoch, sigma = Commands.strikePositionSigma(c, view.time, view.rules.sensing?.assumedAcceleration ?? Parameters.assumedAcceleration);
        if (finite(sigma) && sigma >= 0) {
          key = `track:${c.layer ?? 0}`;
          bounds = [c.x + c.vx * dt, c.y + c.vy * dt, c.vx, c.vy]
            .map((x, i) => [x - 2 * (i < 2 ? sigma : c.velocitySigma), x + 2 * (i < 2 ? sigma : c.velocitySigma)]);
        }
      } else if (c.kind === "bearing") {
        const x = c.receiverX ?? c.originX, y = c.receiverY ?? c.originY, sigma = c.bearingSigma ?? c.sigma;
        angle = c.bearing ?? c.angle;
        // Different receiver poses cannot share an angular association without range/parallax.
        if ([x, y, angle, sigma].every(finite) && sigma >= 0 && sigma < Math.PI / 4) {
          key = JSON.stringify(["bearing", c.layer ?? 0, x, y]);
          bounds = [[angle - 2 * sigma, angle + 2 * sigma]];
        }
      }
      const scans = new Map();
      const addresses = new Set(), separated = new Set();
      for (const member of report.members) {
        const receiver = member.ownerId ?? member.receiverId;
        addresses.add(JSON.stringify([receiver, member.id]));
        for (const id of member.resolvedWith || []) separated.add(JSON.stringify([receiver, id]));
        const scan = member.measurement?.scanId ?? member.scanId;
        if (scan === undefined || member.observationId === undefined) continue;
        const key = JSON.stringify([member.origin?.observerId ?? member.ownerId ?? member.receiverId, scan]);
        if (!scans.has(key)) scans.set(key, new Set());
        scans.get(key).add(member.observationId);
      }
      const candidates = key === null ? [] : buckets.get(key) || [];
      let joined = null;
      // Bound display association work; untested rows stay separate, never disappear.
      for (const candidate of candidates.slice(-64)) {
        const shift = angle === null ? 0 : Math.round((candidate.angle - angle) / (2 * Math.PI)) * 2 * Math.PI;
        const adjusted = bounds.map(([lo, hi]) => [lo + shift, hi + shift]);
        if ([...separated].some(id => candidate.addresses.has(id)) ||
            [...addresses].some(id => candidate.separated.has(id))) continue;
        if ([...scans].some(([scan, ids]) => {
          const other = candidate.scans.get(scan);
          return other && (other.size !== ids.size || [...ids].some(id => !other.has(id)));
        })) continue;
        if (!adjusted.every(([lo, hi], i) => lo <= candidate.bounds[i][1] && hi >= candidate.bounds[i][0])) continue;
        // A common intersection prevents a chain of overlapping estimates from bridging distinct tracks.
        candidate.bounds = adjusted.map(([lo, hi], i) => [Math.max(lo, candidate.bounds[i][0]), Math.min(hi, candidate.bounds[i][1])]);
        joined = candidate; break;
      }
      if (!joined) {
        if (candidates.length > 64) unassessedReports++;
        joined = { representative: report, reports: [], bounds, angle, scans: new Map(), addresses: new Set(), separated: new Set() };
        groups.push(joined);
        if (key !== null) { candidates.push(joined); buckets.set(key, candidates); }
      }
      if (report.evidenceAge < joined.representative.evidenceAge) joined.representative = report;
      joined.reports.push(report);
      for (const address of addresses) joined.addresses.add(address);
      for (const address of separated) joined.separated.add(address);
      for (const [scan, ids] of scans) {
        if (!joined.scans.has(scan)) joined.scans.set(scan, new Set());
        for (const observation of ids) joined.scans.get(scan).add(observation);
      }
    }
    const result = { groups, unassessedReports };
    trackPictures.set(view, result);
    return result;
  }
  function trackPictureRow(view, group) {
    const best = group.representative, c = best.representative, raw = group.reports.reduce((n, r) => n + r.receiverHypotheses, 0);
    const ageRanges = group.reports.map(r => r.ageRangeSeconds).filter(Boolean);
    return compactNumbers({ id: best.id, kind: c.kind, layer: c.layer ?? 0, status: best.status,
      evidenceAgeSeconds: best.evidenceAge, observedAt: measurementEpoch(c) ?? null,
      ...bearingSiteCue(view, c),
      estimate: c.kind === "bearing" ? { originX: c.receiverX ?? c.originX ?? null, originY: c.receiverY ?? c.originY ?? null } :
        { ...pick(c, ["x", "y", "vx", "vy"]), at: c.stateEpoch ?? c.epoch ?? null, model: "delivered-CV-estimate-not-fused" },
      uncertainty: c.kind === "bearing" ? { bearingRad: c.bearing ?? c.angle ?? null,
        sigmaRad: c.bearingSigma ?? c.sigma ?? null, rangeKm: null } :
        { positionSigmaKm: Commands.strikePositionSigma(c, view.time, view.rules.sensing?.assumedAcceleration ?? Parameters.assumedAcceleration),
          velocitySigmaKmS: c.velocitySigma ?? null, at: view.time },
      likelySameObject: { reports: group.reports.length, receiverHypotheses: raw,
        ageRangeSeconds: ageRanges.length ? [Math.min(...ageRanges.map(a => a[0])), Math.max(...ageRanges.map(a => a[1]))] : null,
        basis: group.reports.length > 1 ? "overlapping-delivered-2sigma-state-boxes; association-hypothesis" : best.association,
        fused: false, distinctHullCount: "unknown" },
      members: { kind: "contact", id: best.id, facet: "picture", snapshotId: snapshot(view) },
      target: { kind: "contact", id: best.id, facet: "lookup" } });
  }
  function trackPicture(view, limit = 4) {
    const picture = trackPictureGroups(view);
    return { rows: picture.groups.slice(0, limit).map(g => trackPictureRow(view, g)),
      total: picture.groups.length, omitted: Math.max(0, picture.groups.length - limit),
      fleetReports: picture.groups.reduce((n, g) => n + g.reports.length, 0),
      receiverHypotheses: view.contacts.length, unassessedAssociations: picture.unassessedReports,
      inspect: { kind: "contact", facet: "picture", snapshotId: snapshot(view) },
      raw: { kind: "contact", facet: "full", snapshotId: snapshot(view) },
      meaning: "Likely-same-object display groups, not confirmed identities or hull counts. No fusion or targeting alias changes. Age and uncertainty remain those of delivered estimates; unknown/stale reports remain in history/full." };
  }
  function fleetContacts(view) { return fleetPicture(view).rows.map(group => fleetContactRow(view, group, true)); }
  // Facet names players naturally reach for on a kind that spells them differently.
  const facetAliases = { contact: { groups: "summary" }, orders: { standing: "summary", directive: "summary", history: "full" } };
  function commanderInspectSchema(phase) {
    const kinds = phase === "deployment" ? ["map", "rules", "board"] : Object.keys(kindFacets);
    const text = { type: "string" }, time = { since: eventFilterFields.since, until: eventFilterFields.until };
    const base = { cursor: { type: "integer", minimum: 0 }, snapshotId: { ...text, maxLength: 2048 } };
    const fields = {
      board: { id: { ...text, description: "Public site or own hull-group ID. Omit for an index (including threats)." } },
      contact: { id: { ...text, description: "Delivered contact address. To list tracks available to an own hull, use shipId instead." },
        shipId: { ...text, description: "Own receiving hull; omit for fleet evidence." } },
      events: eventFilterFields,
      evidence: time,
      changes: { baselineId: { ...text, maxLength: 2048 } },
      flight: { bodyId: { ...Commands.routeTarget, description: "Only for flight facet routes." } },
      ship: { referenceId: { ...text, description: "Own hull for experiments, experiment-detail or crisis separation." } },
    };
    const root = { kind: { type: "string", enum: kinds },
      facet: { type: "string", description: "Choose a facet of the selected kind." }, ...base,
      id: { ...text, description: "Subject ID: own hull for orders, own hull or physical module for modules, public site for board, delivered address for contact, delivered mobile track for survey facet cargo. Omit for an index." },
      ...(phase === "deployment" ? {} : { ...eventFilterFields, ...fields.flight, ...fields.ship, ...fields.changes,
        shipId: { ...fields.contact.shipId, description: "For contact, selects an own receiver; for events, filters the subject. For modules or orders use id instead." },
        draftHash: { ...text, maxLength: 128 } }) };
    return { type: "object", properties: root, additionalProperties: false, required: ["kind"], anyOf: kinds.map(kind => {
      const allowed = { ...base, ...(["evidence", "changes", "wakes"].includes(kind) ? {} : { id: text }), ...fields[kind],
        ...(["ship", "orders", "officers"].includes(kind) ? { draftHash: root.draftHash } : {}) };
      return { properties: {
        kind: { const: kind }, facet: { type: "string", enum: [...kindFacets[kind], ...Object.keys(facetAliases[kind] || {})] },
        ...Object.fromEntries(Object.keys(root).filter(key => !["kind", "facet"].includes(key) && !Object.hasOwn(allowed, key))
          .map(key => [key, false])) },
        ...(kind === "evidence" ? { if: { anyOf: [{ required: ["since"] }, { required: ["until"] }] },
          then: { required: ["facet"], properties: { facet: { const: "operations" } } } } : {}) };
    }) };
  }
  function facetError(message, alternatives, retry) {
    const failure = error("facet", message, alternatives);
    failure.correctiveCall = { tool: "inspect", arguments: retry };
    failure.issues[0].recovery = `Retry with a supported facet, e.g. inspect ${JSON.stringify(retry)}.`;
    failure.issues[0].retry = retry;
    failure.issues[0].correctiveCall = { tool: "inspect", ...retry };
    failure.issues[0].validFacets = alternatives;
    return failure;
  }
  function error(field, message, alternatives) {
    return Object.assign(new Error(message), { code: "INVALID_COMMAND", status: 400, issues: [{
      code: "DECISION_FIELD", path: field, message, ...(alternatives ? { alternatives } : {}),
      recovery: alternatives?.length ? `Choose from: ${alternatives.join(", ")}.` :
        "Inspect the relevant kind without id for its current index; an empty index means no objects are available.",
    }] });
  }
  function commander(observation) {
    const contacts = (observation.contacts || []).map(c => c.lineageOriginRefs ? { ...c,
      lineageOrigins: c.lineageOriginRefs.map(index => observation.contactOrigins?.[index]).filter(Boolean) } : c);
    const byPicture = new Map();
    const own = (observation.own || []).map(ship => {
      if (!ship.receivedIntel?.contactsSource) return ship;
      const ownerId = ship.receivedIntel.contactsSource.ownerId;
      if (!byPicture.has(ownerId)) byPicture.set(ownerId, Object.fromEntries(contacts
        .filter(c => c.ownerId === ownerId && !c.receiverLocal).map(c => [c.id, c])));
      const local = ship.sensorHealth?.excluded ? contacts.filter(c => c.receiverLocal && c.ownerId === ship.id) : null;
      const sharedContacts = byPicture.get(ownerId);
      const intel = { ...ship.receivedIntel, contacts: local?.length ?
        { ...sharedContacts, ...Object.fromEntries(local.map(c => [c.id, c])) } : sharedContacts };
      for (const [field, index] of Object.entries(intel.shared || {})) {
        const store = observation.receiverIntel?.[index];
        if (store?.field === field && store.receivers?.includes(ship.id)) intel[field] = store.value;
      }
      return { ...ship, contactPictureOwnerId: ship.contactPictureOwnerId ?? ownerId, receivedIntel: intel };
    });
    return { scope: "commander", source: observation, own, time: observation.time,
      bodies: observation.bodies || [], contacts: uniqueContacts(contacts, observation.time), relic: observation.relic || {},
      publicRelicSites: observation.publicRelicSites || [],
      rules: observation.rules || {}, events: observation.events || [] };
  }
  function captain(packet) {
    // This adapter never consults commander observations or other hulls' stores.
    const own = { ...packet.own, alive: true, cargoCount: packet.own.cargoModules?.length ?? 0,
      cargoCapacity: packet.own.inventory?.filter(m => m.type === "capture" && m.hp > 0).length,
      captain: { program: packet.standingOrders, fleetDirective: packet.fleetDirective } };
    return { scope: "receiver", source: packet, own: [own], time: packet.time,
      bodies: packet.bodies || [], contacts: uniqueContacts(packet.contacts || [], packet.time, packet.intelligence?.contactAliases),
      relic: packet.intelligence?.survey || {}, publicRelicSites: packet.public?.publicRelicSites || [], rules: packet.public?.rules || {},
      events: packet.events || [] };
  }
  function snapshot(view) {
    const s = view.source;
    const identity = [s.matchId ?? s.buildId ?? null, view.scope,
      s.side ?? view.own[0]?.id, s.turn ?? null, s.time ?? null, s.phase ?? "execution",
      !!s.submitted, !!s.resolving];
    // Compact boundary handle, not authentication or an archive/state proof.
    return `d2-${checksum(identity).toString(36)}-${checksum(["boundary", identity]).toString(36)}`;
  }
  function active(ship) {
    const flight = ship.flight || { mode: "coast" };
    if (flight.mode === "strike" && ["complete", "failed"].includes(ship.flightProgress?.status))
      return { mode: "coast" };
    if (flight.mode !== "sequence") return flight.mode === "capture" && ship.captureTarget?.status === "invalidated" &&
      ship.captureTarget.bodyId === flight.bodyId ? { mode: "coast" } : flight;
    if (ship.flightProgress?.status === "failed") return { mode: "coast" };
    if (["complete", "completed"].includes(ship.flightProgress?.status)) {
      const last = flight.legs?.at(-1);
      return ["orbit", "rendezvous", "waypoint", "station"].includes(last?.mode) ||
        last?.mode === "formation" && last.maintainStation ? { ...last, startedAt: ship.flightProgress.startedAt } : { mode: "coast" };
    }
    const leg = flight.legs?.[ship.flightProgress?.index || 0];
    return leg ? { ...leg, startedAt: ship.flightProgress?.startedAt ?? flight.startedAt } : { mode: "coast" };
  }
  function flightStatus(ship, time) {
    if (ship.flightProgress?.status === "complete" && active(ship).mode === "station")
      return ship.flightProgress.stationStatus || "station-keeping";
    if (ship.flightProgress?.status) return ship.flightProgress.status === "complete" &&
      active(ship).mode === "coast" ? "complete-coasting" : ship.flightProgress.status;
    const f = active(ship);
    if (f.mode === "coast") return "coasting";
    if (f.mode === "burn" && finite(f.startedAt) && time >= f.startedAt + f.duration) return "complete-coasting";
    return "active";
  }
  function candidates(view) {
    return view.relic.anchored?.candidates || view.relic.candidates ||
      view.relic.anchored?.identification?.candidates || [];
  }
  function fixes(view) {
    return view.relic.anchored?.fixes ||
      [view.relic.anchored?.fix || view.relic.fix].filter(fix => fix?.kind === "body");
  }
  function captureSlots(view, ship) {
    if (!Array.isArray(ship.inventory)) return { status: "unknown", capacity: null, loaded: null, free: null };
    const occupied = new Set([...(ship.cargoModules || []), ...(view.relic.ownCargo || []).map(c => c.moduleId),
      ...ship.inventory.filter(m => m.cargo).map(m => m.id)]);
    const hardware = ship.inventory.filter(m => m.type === "capture"), live = hardware.filter(m => m.hp > 0);
    const unknown = hardware.some(m => !finite(m.hp));
    const reported = Array.isArray(ship.cargoModules) || Array.isArray(view.relic.ownCargo);
    const unknownOccupancy = new Set(hardware.filter(m => !reported && typeof m.cargo !== "boolean" && !occupied.has(m.id)).map(m => m.id));
    return { status: unknown || unknownOccupancy.size ? "unknown" : "known", capacity: unknown ? null : live.length,
      loaded: unknownOccupancy.size ? null : hardware.filter(m => occupied.has(m.id)).length,
      free: unknown || live.some(m => unknownOccupancy.has(m.id)) ? null : live.filter(m => !occupied.has(m.id)).length,
      occupied, hardware, unknownOccupancy };
  }
  function cargoMargins(slots) {
    return { status: slots.hardware?.length === 0 ? "not-applicable" : slots.status,
      capacity: slots.capacity, loaded: slots.loaded, free: slots.free,
      loadedInoperable: !slots.hardware || slots.hardware.some(m => !finite(m.hp) && slots.occupied.has(m.id) ||
        m.hp <= 0 && slots.unknownOccupancy.has(m.id)) ? null :
        slots.hardware.filter(m => m.hp <= 0 && slots.occupied.has(m.id)).length };
  }
  function surveyRow(view, body) {
    const candidate = candidates(view).find(c => c.bodyId === body.id);
    const evidence = view.relic.anchored?.bodyEvidence?.[body.id] || view.relic.bodyEvidence?.[body.id];
    const local = view.relic.localSites?.[body.id]?.supersededAt ? null : view.relic.localSites?.[body.id];
    const fix = fixes(view).find(c => c.bodyId === body.id);
    const publicSite = view.publicRelicSites?.find(site => site.bodyId === body.id);
    const secured = view.relic.securedSites?.[body.id];
    const ownResult = secured && !secured.supersededAt || local;
    return { bodyId: body.id, status: ownResult ? local ? "no-relic-found" : "secured" :
      publicSite ? "public-starting-site" : evidence?.status ?? fix?.status ?? candidate?.status ?? "unknown",
      ...(candidate ? pick(candidate, ["evidenceSeconds", "evidenceSpan", "requiredEvidenceSeconds", "observations", "resolution"]) : {}),
      ...(publicSite ? { publicSite, qualified: !ownResult } : fix ? { qualified: true } : {}),
      ...(evidence ? { evidence } : {}), ...(local ? { localSearch: local } : {}),
      age: finite(candidate?.updatedAt ?? evidence?.updatedAt) ? view.time - (candidate?.updatedAt ?? evidence.updatedAt) : null };
  }
  function geometry(view, ship, f = active(ship)) {
    const body = view.bodies.find(b => b.id === (f.bodyId || f.until?.bodyId));
    const binding = ship.flightProgress?.targetBinding, dynamic = f.mode === "strike" && ["gate", "nearest-contact"].includes(f.contactId);
    const localOnly = f.mode === "station" || !!f.until || dynamic;
    const contactId = dynamic ? binding && binding.legIndex === ship.flightProgress?.index && binding.selector === f.contactId ?
      binding.contactId : null : f.contactId || f.cargoId || f.until?.contactId;
    const friendly = f.mode === "station" ? ship.receivedIntel?.friendly?.[f.shipId] ||
      view.source.intelligence?.friendly?.find(fix => fix.id === f.shipId) : view.own.find(s => s.id === f.shipId);
    const target = body || friendly ||
      (contactId ? canonicalContact(view, contactId, ship.id) ||
        (!localOnly ? canonicalContact(view, contactId) : null) : null) || f.point ||
      (view.source.gateways || view.source.public?.gateways || []).find(g => g.id === f.nodeId && g.layer === ship.layer);
    if (!target) return { targetId: f.bodyId || f.until?.bodyId || f.shipId || contactId || f.contactId || f.nodeId || null,
      ...(dynamic ? { targetBinding: binding || { selector: f.contactId, status: "waiting-for-receiver-range" } } : {}) };
    const layer = body ? 0 : target.layer ?? f.layer ?? 0;
    if (layer !== ship.layer) return { targetId: target.id, comparable: false, targetLayer: layer, reason: "different-local-frames" };
    if (target.kind === "bearing" || ![ship.x, ship.y, target.x, target.y].every(finite)) return {
      targetId: target.id, comparable: false, reason: "bearing-only-or-missing-position" };
    const velocityKnown = [target.vx, target.vy, ship.vx, ship.vy].every(finite);
    const age = f.point ? view.time - (f.startedAt ?? ship.flightProgress?.startedAt ?? view.time) :
      body || !finite(target.epoch) ? 0 : view.time - target.epoch;
    const dx = target.x + (velocityKnown ? target.vx * age : 0) + (f.mode === "station" ? f.offset?.x || 0 : 0) - ship.x,
      dy = target.y + (velocityKnown ? target.vy * age : 0) + (f.mode === "station" ? f.offset?.y || 0 : 0) - ship.y;
    const range = Math.hypot(dx, dy);
    const dvx = (target.vx || 0) - (ship.vx || 0), dvy = (target.vy || 0) - (ship.vy || 0);
    const requested = f.contactId || f.cargoId;
    return { targetId: target.id ?? "point", ...(requested && target.id && target.id !== requested ? { requestedId: requested } : {}), comparable: true, range,
      ...(body && f.mode !== "station" ? { altitude: range - body.radius } : {}), relativeSpeed: velocityKnown ? Math.hypot(dvx, dvy) : null,
      rangeRate: velocityKnown ? range ? (dx * dvx + dy * dvy) / range : 0 : null,
      basis: !velocityKnown ? "reported-position-at-evidence-epoch; velocity-unknown" :
        body || !finite(target.epoch) ? "instantaneous-relative-state" : "delivered-estimate-constant-velocity",
      ...(finite(target.epoch) ? { evidenceEpoch: target.epoch, age } : {}) };
  }
  const routeAssumptions = "Estimate only: straight segments at current own local speed, instant steering and gateway crossing, frozen public body poses; ignores gravity, acceleration, braking, obstacles and combat. Not a guidance forecast or proof of feasibility.";
  const poweredRouteAssumptions = "Estimate only: accelerate from rest once, carry speed through instant gateway crossings, and add turn time at junctions. Frozen public target; no terminal braking. Ignores current velocity, gravity, obstacles and combat. Not a guidance forecast. Transit rank can differ from orbit arrival order. Preview the first orbit leg for its goal time.";
  function poweredLimits(view, ship) {
    const a = ship.acceleration, cap = ship.maxSpeed ?? view.rules.maxSpeed ?? Parameters.maxSpeed;
    if (!(finite(a) && a > 0 && finite(cap) && cap > 0)) return null;
    return { acceleration: a, maxSpeed: cap };
  }
  function publicGatewayScales(view) {
    const layers = view.source.layers || view.source.public?.layers || [];
    const scales = view.source.layerScales || view.source.public?.layerScales || view.rules.layerScales;
    return { ...scales, ...Object.fromEntries(layers.filter(l => finite(l.scale)).map(l => [l.layer, l.scale])) };
  }
  function publicRoutes(view, ship, bodyId, { cruise = false } = {}) {
    const body = view.bodies.find(b => b.id === bodyId);
    const speed = [ship.vx, ship.vy].every(finite) ? Math.hypot(ship.vx, ship.vy) : null;
    const powered = !cruise && poweredLimits(view, ship), layer = ship.layer ?? 0;
    const loaded = ship.carryingRelic || ship.cargoCount > 0 || ship.cargoModules?.length || captureSlots(view, ship).loaded > 0;
    const report = { shipId: ship.id, bodyId, epoch: view.time, speed,
      assumptions: powered ? poweredRouteAssumptions : routeAssumptions, routes: [] };
    if (!body || ![ship.x, ship.y, body.x, body.y].every(finite))
      return { ...report, status: "unavailable", reason: "Public target or own position unavailable." };
    if (layer !== 0 && loaded)
      return { ...report, status: "blocked", reason: "Cargo carriers cannot translate; extract in layer 0 before translating." };
    if (layer !== 0 && !cruise && ship.acceleration === 0)
      return { ...report, status: "blocked", reason: "No operational propulsion for gateway translation." };
    const gateways = loaded || !cruise && ship.acceleration === 0 ? [] : view.source.gateways || view.source.public?.gateways || [];
    const paths = Commands.gatewayRoutes(gateways, ship, layer, body, { toLayer: 0, powered,
      layerScales: publicGatewayScales(view), arrivalRadius: (body.radius || 0) + (view.rules.captureAltitude ?? 160) });
    report.routes = paths.map(p => {
      let eta = view.time;
      const steps = p.steps.map(step => {
        const transitSeconds = powered ? step.transitSeconds : speed > 0 ? step.distance / speed : null;
        return { ...step, transitSeconds, eta: transitSeconds === null ? null : eta += transitSeconds };
      });
      const transitSeconds = powered ? p.seconds : speed > 0 ? p.total / speed : p.total === 0 ? 0 : null;
      return { id: `route:${ship.id}:${body.id}:${steps.map(s => s.nodeId).join("/") || "direct"}`, bodyId: body.id,
        exitNodeId: steps.at(-1)?.nodeId ?? null, steps, finalDistance: p.finalDistance, distance: p.total, transitSeconds,
        eta: transitSeconds !== null ? view.time + transitSeconds : null };
    }).sort((a, b) => (a.transitSeconds ?? Infinity) - (b.transitSeconds ?? Infinity) || a.distance - b.distance || a.id.localeCompare(b.id));
    return { ...report, status: !paths.length ? "unavailable" : powered || speed > 0 ? "estimated" : "speed-unavailable",
      ...(!paths.length ? { reason: "No complete adjacent-layer public gateway endpoint chain is available." } :
        !powered && !(speed > 0) ? { reason: "Own speed is zero or unknown; distances are available but transit times are unknown." } : {}) };
  }
  function captureTasks(ship) {
    const current = active(ship);
    const legs = ship.flight?.mode === "sequence" ? ship.flight.legs.slice(ship.flightProgress?.index || 0) : [ship.flight];
    const tasks = legs.filter(f => f?.mode === "capture").map(f => ({ flight: f,
      operation: f.bodyId && ship.extraction?.bodyId === f.bodyId ? ship.extraction : null,
      captureProgress: current.mode === "capture" && current.cargoId === f.cargoId ? ship.captureProgress : 0 }));
    for (const module of ship.inventory || []) {
      const state = module.captureState;
      if (state?.flight?.mode !== "capture" || tasks.some(t => t.flight.bodyId === state.flight.bodyId &&
          t.flight.cargoId === state.flight.cargoId && (!t.flight.moduleId || t.flight.moduleId === module.id))) continue;
      tasks.push({ flight: { ...state.flight, moduleId: module.id },
        operation: state.flight.bodyId && state.extraction?.bodyId === state.flight.bodyId ? state.extraction : null,
        captureProgress: state.captureProgress, moduleTask: true });
    }
    if (!tasks.length && (ship.carryingRelic || ship.cargoCount > 0 || ship.cargoModules?.length || ship.inventory?.some(m => m.cargo)))
      tasks.push({ flight: { mode: "escape" }, loaded: true });
    return tasks.map(t => ({ ...t, id: `capture:${ship.id}:${t.flight.moduleId || "hull"}:${t.flight.bodyId || t.flight.cargoId || "escape"}` }));
  }
  function currentBubbleCaptureReport(view, row) {
    if (view.scope !== "receiver" || view.own[0]?.layer !== 0 ||
        !view.source.intelligence?.captureMembers?.includes(row.shipId) ||
        view.own.some(ship => ship.id === row.shipId)) return false;
    const friendly = view.source.intelligence?.friendly?.find(ship => ship.id === row.shipId);
    return !friendly?.ended && (friendly?.layer ?? 0) === 0;
  }
  function captureBlockages(view) {
    const records = [];
    if (view.scope === "receiver") for (const row of Object.values(view.source.intelligence?.captureStatus || {}))
      if (row.blocked && currentBubbleCaptureReport(view, row)) records.push(row);
    // Commander and own-hull state never inherit a receiver's retained reports or hull summaries from the module lane.
    for (const ship of view.own) {
      if (ship.alive === false || ship.layer !== 0) continue;
      const modules = (ship.inventory || []).filter(m => m.type === "capture" && m.hp > 0);
      const operations = modules.filter(m =>
        m.captureState?.flight?.mode === "capture" && m.captureState.flight.bodyId === m.captureState.extraction?.bodyId)
        .map(m => ({ moduleId: m.id, operation: m.captureState.extraction }));
      for (const { moduleId, operation: op } of operations) {
        if (op?.active !== true || op.status !== "contested") continue;
        records.push({ shipId: ship.id, ...(moduleId ? { moduleId } : {}), bodyId: op.bodyId,
          reason: op.reason, epoch: op.changedAt ?? null });
      }
    }
    return records.map(row => {
      const excavation = row.reason === "opposing-excavation-interference";
      return { ...pick(row, ["shipId", "moduleId", "bodyId", "epoch"]), since: row.blockedSince ?? row.epoch,
        stage: excavation ? "excavation-frozen" : "coupling-tied",
        message: excavation ? "Excavation frozen by opposing eligible attendance." : "Pickup coupling tied; waiting alone cannot break the tie." };
    });
  }
  function captureBlockageWarning(view) {
    const rows = captureBlockages(view);
    if (!rows.length) return null;
    return { code: "CAPTURE_BLOCKED", count: rows.length, rows: rows.slice(0, 4), omitted: Math.max(0, rows.length - 4),
      message: rows.slice(0, 2).map(row => `${row.shipId} · ${row.bodyId}: ${row.stage.replaceAll("-", " ")}${finite(row.since) ? ` since t=${row.since}` : ""}`).join("; "),
      recovery: "Review local support or disrupt opposing eligible attendance using delivered evidence and standing authority. Other sites are independent.",
      basis: view.scope === "receiver" ? "Own current operations and current shared-bubble reports only; no opposing identity or progress." : "Own current extractor operations only.",
      inspect: { kind: "evidence", facet: "full" } };
  }
  const travelAssumptions = "Public body routes accelerate from rest once, carry speed through gateways and allow for turns but not terminal braking. Loose cargo estimates include braking. Without rated acceleration, travel uses current speed. Targets are frozen; gravity, obstacles and combat are omitted.";
  const timelineAssumptions = `Estimate, not a forecast: ${travelAssumptions} Escape assumes radial L0 travel regardless of standing orders, accelerating from current speed to the cap without braking, or coasting at current speed without drives. Dwell assumes qualified, uncontested, continuously eligible work. Additional capture modules add capacity, not speed. Unknown stages are not zero.`;
  function radialEscapeSeconds(view, ship, distance, speed) {
    if (distance === null || distance === 0) return distance;
    const a = ship.acceleration, cap = ship.maxSpeed ?? view.rules.maxSpeed ?? Parameters.maxSpeed;
    if (!(finite(a) && a > 0)) return speed > 0 ? distance / speed : null;
    if (!(finite(cap) && cap > 0)) return null;
    const initial = Math.min(cap, speed ?? 0), rampTime = (cap - initial) / a;
    const rampDistance = (initial + cap) * rampTime / 2;
    return distance <= rampDistance ? 2 * distance / (initial + Math.sqrt(initial ** 2 + 2 * a * distance)) :
      rampTime + (distance - rampDistance) / cap;
  }
  function bodyCaptureConditions(view, ship, flight) {
    return flight.bodyId && Commands?.captureConditions(ship, view.bodies.find(b => b.id === flight.bodyId), view.rules);
  }
  const securingAssumptions = `Skirmish securing estimate: ${travelAssumptions} Remaining excavation and coupling assume qualified, uncontested, continuously eligible work; no escape flight is required. Unknown stages are not zero.`;
  // Skirmish-v2 goals: the defender secures on site; the attacker may deny by extracting (it also wins at the limit).
  function captureGoal(view) {
    const sc = view.source.scenario;
    if (!secureSkirmish(sc?.id)) return null;
    return view.source.side === sc.defenderSide ? "secure-on-site" : "extract-to-deny";
  }
  function captureTimelines(view, ship) {
    const goal = captureGoal(view), securing = goal === "secure-on-site" ? securingProgress(view) : null;
    const limit = view.source.scenario?.timeLimit ?? view.source.timeLimit ?? view.rules.timeLimit ?? view.rules.simulatedTimeLimit;
    const timeRemaining = finite(limit) ? Math.max(0, limit - view.time) : null;
    const speed = [ship.vx, ship.vy].every(finite) ? Math.hypot(ship.vx, ship.vy) : null;
    return captureTasks(ship).map(task => {
      const f = task.flight, g = geometry(view, ship, f), conditions = bodyCaptureConditions(view, ship, f);
      const op = task.operation && (!f.bodyId || task.operation.bodyId === f.bodyId) ? task.operation : null;
      const loaded = task.loaded || op?.status === "cargo-acquired";
      const eligible = op?.active && ["working", "coupling"].includes(op.status) || g.comparable &&
        (f.cargoId ? g.range <= (view.rules.looseCaptureRange ?? 100) : g.altitude >= 0 && g.altitude <= (view.rules.captureAltitude ?? 160)) &&
        finite(conditions?.captureSpeedResidual ?? g.relativeSpeed) &&
        (conditions?.captureSpeedResidual ?? g.relativeSpeed) <= (f.cargoId ? view.rules.looseCaptureSpeed ?? 1 : view.rules.captureSpeed ?? 8);
      const route = f.bodyId && !loaded && !eligible ? publicRoutes(view, ship, f.bodyId) : null;
      let travel = null;
      if (loaded || eligible) travel = 0;
      else if (route) travel = route.routes[0]?.transitSeconds ?? null;
      else if (g.comparable) {
        const distance = Math.max(0, g.range - (view.rules.looseCaptureRange ?? 100));
        const limits = poweredLimits(view, ship);
        if (limits) {
          const { acceleration: a, maxSpeed: cap } = limits;
          travel = distance <= cap ** 2 / a ? 2 * Math.sqrt(distance / a) : distance / cap + cap / a;
        } else if (speed > 0) travel = distance / speed;
      }
      // Without an own operation at the scenario site, shared work starts from the latest own reading or public start.
      const siteWork = op?.excavation ?? (securing && f.bodyId === securing.bodyId ?
        securing.latestOwnReading?.siteExcavation ?? securing.publicStart.siteExcavation : 0);
      const excavation = loaded || f.cargoId ? 0 : Math.max(0, (op?.requiredExcavation ?? view.rules.excavationDwell ?? 3600) - (siteWork ?? 0));
      const coupling = loaded ? 0 : Math.max(0, (f.cargoId ? view.rules.looseCaptureDwell ?? 20 :
        op?.requiredCoupling ?? view.rules.captureDwell ?? 300) - (f.cargoId ? task.captureProgress ?? 0 : op?.coupling ?? 0));
      const target = loaded ? ship.layer === 0 ? ship : null : view.bodies.find(b => b.id === f.bodyId) ||
        resolveReceiverContact(view, f.cargoId, ship.id, { kind: "cargo" }).contact;
      const escapeDistance = target && [target.x, target.y].every(finite) ?
        Math.max(0, (view.rules.outerRadius ?? 4000000) - Math.hypot(target.x, target.y)) : null;
      const onSite = goal === "secure-on-site";
      const escape = onSite ? null : radialEscapeSeconds(view, ship, escapeDistance, speed);
      const contested = !loaded && op?.status === "contested";
      const blocked = !loaded && (contested || ["invalidated", "no-relic-found", "site-secured"].includes(op?.status) ||
        f.bodyId && ["secured", "no-relic-found"].includes(surveyRow(view, { id: f.bodyId }).status));
      const total = !blocked && travel !== null && (onSite || escape !== null) ? travel + excavation + coupling + (onSite ? 0 : escape) : null;
      return { id: task.id, shipId: ship.id, ...(f.moduleId ? { moduleId: f.moduleId } : {}), ...(goal ? { goal } : {}),
        targetId: f.bodyId || f.cargoId || null, travel, excavation, coupling, ...(onSite ? {} : { escape }), total,
        ...(onSite && securing?.contestActive ? { contestActive: true } : {}),
        eta: total === null ? null : view.time + total, timeRemaining, ...(blocked ? { blocked: contested ?
          "Delivered local contest blocks completion; opposing departure is unknown." : "Own delivered site result requires retasking." } : {}),
        risk: timeRemaining === null ? null : (total ?? excavation + coupling) > timeRemaining ? "over-limit" :
          total === null ? "unknown" : total >= timeRemaining * .8 ? "tight" : "within-estimate",
        assumptions: onSite ? securingAssumptions : goal === "extract-to-deny" ?
          `Optional denial: the attacker also wins at the limit. ${timelineAssumptions}` : timelineAssumptions };
    });
  }
  // Why a body capture task is not yet in capture geometry, from own state and
  // public ephemerides only. null means geometry is met (or not a body task).
  function captureReadiness(view, ship, flight) {
    if (!flight?.bodyId || ship.alive === false) return null;
    const legs = Commands.remainingExecutableLegs(ship, view.time, true), current = active(ship);
    const steersToBody = leg => leg?.bodyId === flight.bodyId && ["orbit", "capture", "rendezvous"].includes(leg.mode);
    const steers = legs.some(steersToBody) || ship.flightProgress?.status === "complete" && steersToBody(current);
    const call = `draft_edit patch:{flightPreset:{kind:'capture-approach',bodyId:'${flight.bodyId}'${flight.moduleId ? `,moduleId:'${flight.moduleId}'` : ""}}}`;
    if ((ship.layer ?? 0) !== 0) {
      const chain = publicRoutes(view, ship, flight.bodyId, { cruise: true }).routes[0]?.steps.map(s => s.nodeId) || [];
      return { reason: `layer-${ship.layer}`, steering: steers,
        detail: steers ? `Gateway transit pending${chain.length ? ` (shortest public chain ${chain.join(" → ")})` : ""}; body legs follow in layer 0.` :
          `No flight leg reaches ${flight.bodyId}; ${call} prepends public gateway legs.` };
    }
    const conditions = bodyCaptureConditions(view, ship, flight);
    if (!conditions) return { reason: "geometry-unknown", steering: steers, detail: "Own pose or public body state unavailable." };
    if (conditions.geometryMet) return null;
    const text = conditions.conditions.filter(c => !c.met).map(c => `${c.field} ${c.actual.toFixed(c.field === "altitude" ? 0 : 2)}/≤${c.max}`).join(", ");
    return { reason: steers ? "approaching" : "not-steering", steering: steers,
      detail: steers ? `Approach in progress: ${text}.` : `${text}; the hull's flight does not steer to ${flight.bodyId}. Use ${call}.` };
  }
  function captureAttention(view, ship) {
    const current = active(ship);
    return captureTasks(ship).filter(t => t.flight.mode === "capture" && (t.moduleTask ||
      current.mode === "capture" && current.bodyId === t.flight.bodyId && current.cargoId === t.flight.cargoId ||
      ["invalidated", "no-relic-found", "site-secured"].includes(t.operation?.status))).flatMap(task => {
      const f = task.flight, op = task.operation, slots = captureSlots(view, ship), g = geometry(view, ship, f);
      const conditions = bodyCaptureConditions(view, ship, f), speed = conditions?.captureSpeedResidual ?? g.relativeSpeed;
      if (["working", "coupling", "cargo-acquired", "secured"].includes(op?.status) && (op.active || op.complete)) return [];
      let reason, recovery, rule;
      if (op?.status === "contested") {
        reason = "contested";
        const excavationBlocked = op.reason === "opposing-excavation-interference" || op.contest?.excavationBlocked;
        rule = excavationBlocked ? "Opposing eligible active extractors at this same site stop excavation; unrelated sites are independent." :
          "Tied opposing eligible pickups cannot complete coupling while attendance remains tied.";
        recovery = excavationBlocked ? "Review local support or another site; work resumes when only one side remains eligible." :
          "Review local support or another pickup; waiting alone does not break the tie.";
      } else if (["invalidated", "no-relic-found", "site-secured"].includes(op?.status)) {
        reason = op.status; recovery = op.action || "Inspect this body's delivered survey results and explicitly retask to another qualified body or delivered cargo.";
      } else if (slots.capacity === 0 || f.moduleId && slots.hardware?.some(m => m.id === f.moduleId && m.hp <= 0)) {
        reason = "no-live-capture-hardware"; recovery = "Inspect ship resources; use another live extractor or transfer suitable owned hardware.";
      } else if (slots.free === 0 || f.moduleId && slots.occupied?.has(f.moduleId)) {
        reason = "no-empty-capture-slot"; recovery = "Extract loaded cargo or explicitly task another empty live capture module.";
      } else if (ship.layer !== 0) {
        const chain = publicRoutes(view, ship, f.bodyId).routes[0]?.steps.map(s => s.nodeId) || [];
        reason = "body-layer-required"; recovery = `Bodies are in layer 0. draft_edit patch:{flightPreset:{kind:'capture-approach',bodyId:'${f.bodyId}'${f.moduleId ? `,moduleId:'${f.moduleId}'` : ""}}} prepends public gateway legs${chain.length ? ` (shortest public chain ${chain.join(" → ")})` : ""}; validate and preview before sealing.`;
      } else if (op?.status === "awaiting-evidence" || !f.cargoId &&
          !surveyRow(view, { id: f.bodyId }).qualified && surveyRow(view, { id: f.bodyId }).status !== "surveyed") {
        reason = "awaiting-qualification"; recovery = "Inspect survey for this body; collect sustained resolved survey evidence or choose a public starting site.";
      } else if (!g.comparable || g.relativeSpeed === null) {
        reason = "geometry-unknown"; recovery = "Inspect the target's delivered evidence and current own flight; obtain a ranged estimate before retasking.";
      } else if ((f.cargoId ? g.range > (view.rules.looseCaptureRange ?? 100) : g.altitude < 0 || g.altitude > (view.rules.captureAltitude ?? 160)) ||
          finite(speed) && speed > (f.cargoId ? view.rules.looseCaptureSpeed ?? 1 : view.rules.captureSpeed ?? 8)) {
        reason = "out-of-position"; recovery = f.cargoId ?
          `Preview an approach within ${view.rules.looseCaptureRange ?? 100} km and at most ${view.rules.looseCaptureSpeed ?? 1} km/s relative speed; validate replacement guidance before changing course.` :
          `Altitude ${g.altitude.toFixed(1)} km / ≤${view.rules.captureAltitude ?? 160}; velocity residual ${speed.toFixed(2)} km/s / ≤${view.rules.captureSpeed ?? 8}. ` +
          "Preserve useful approach guidance or draft_edit patch:{flightPreset:{kind:'capture-approach',bodyId}}; validate and preview each hull before sealing.";
      } else if (op?.status === "paused" || op?.active === false) {
        reason = op.reason || "capture-paused";
        recovery = `${op.action ? `${op.action} ` : ""}${pauseOwners(ship)}inspect({kind:'officers',id:'${ship.id}',facet:'effective-orders'}) shows the unified task, owners, captain restoration clocks and last captain action; ` +
          "restore eligible capture work or explicitly retask.";
      } else return [];
      return [{ taskId: task.id, targetId: f.bodyId || f.cargoId, ...(f.moduleId ? { moduleId: f.moduleId } : {}),
        reason, recovery, ...(reason === "out-of-position" && conditions ? { conditions: conditions.conditions } : {}), ...(rule ? { rule } : {}) }];
    });
  }
  function effectiveDeceivers(view, ship) {
    const hull = ship.systems?.deceiver;
    if (!hull || ship.alive === false) return [];
    const row = task => ({
      effect: task.effect ?? "none", signalTargetId: task.signalTargetId ?? "self",
      allocation: task.allocation ?? null, concealBands: task.concealBands?.slice() ?? null,
      projectBands: task.projectBands?.slice() ?? null, bearingOffset: task.bearingOffset ?? null,
      mode: task.mode ?? "fixed", targetId: task.targetId ?? null, width: task.width ?? null,
      enabled: task.enabled !== false,
    });
    const fallback = row(hull);
    return (ship.inventory || []).filter(m => m.type === "deceiver" && m.hp > 0 && !m.payloadId).map(m => {
      const settings = row(Commands.moduleSettings(ship, m));
      const moduleScoped = m.mission || hull.groups?.some(g => g.moduleIds?.includes(m.id)) &&
        (m.missionOwners?.groups || Object.entries(settings).some(([key, value]) => Array.isArray(value) ?
          value.length !== fallback[key]?.length || value.some((band, i) => band !== fallback[key][i]) : value !== fallback[key]));
      const target = settings.mode === "track" && settings.targetId ?
        Commands.trackedTargetStatus(resolveReceiverContact(view, settings.targetId, ship.id).contact, view.time) : null;
      return { moduleId: m.id, ...settings, ...target, source: moduleScoped ? "module" : "hull" };
    });
  }
  function mission(view, ship, includeModules = true) {
    const f = active(ship), conditions = bodyCaptureConditions(view, ship, f);
    const readiness = conditions ? { ...ship.operationReadiness, ...conditions } : ship.operationReadiness;
    const g = geometry(view, ship);
    const capture = f.mode === "capture";
    const installed = ship.inventory?.filter(m => m.type === "capture" && m.hp > 0);
    const row = f.bodyId ? surveyRow(view, { id: f.bodyId }) : null;
    const progress = ship.extraction;
    const prerequisites = {};
    if (capture) {
      const slots = captureSlots(view, ship), unknown = slots.hardware?.some(m => !finite(m.hp) && (!f.moduleId || m.id === f.moduleId));
      const hasHardware = installed?.some(m => !f.moduleId || m.id === f.moduleId);
      prerequisites.hardware = hasHardware ? true : unknown ? null : installed ? false :
        !f.moduleId && finite(ship.modules?.capture) ? ship.modules.capture > 0 : null;
      const cargoModules = slots.occupied || new Set();
      const free = installed?.some(m => (!f.moduleId || m.id === f.moduleId) && !cargoModules.has(m.id) && !slots.unknownOccupancy.has(m.id));
      const unknownSlot = slots.hardware?.some(m => (!f.moduleId || m.id === f.moduleId) && !cargoModules.has(m.id) &&
        (!finite(m.hp) || m.hp > 0 && slots.unknownOccupancy.has(m.id)));
      prerequisites.emptySlot = free ? true : unknownSlot ? null : installed ? false : null;
      prerequisites.layer = ship.layer === 0;
      prerequisites.evidence = f.cargoId ? "delivered-mobile-target" :
        row?.qualified || row?.status === "surveyed" ? "qualified" : row?.status || "unknown";
      if (f.cargoId) prerequisites.range = { actual: g.comparable ? g.range : null,
        max: view.rules.looseCaptureRange ?? 100, met: g.comparable ? g.range <= (view.rules.looseCaptureRange ?? 100) : null };
      else prerequisites.altitude = g.comparable ? {
        actual: readiness?.altitude ?? g.altitude ?? null, max: readiness?.altitudeLimit ?? view.rules.captureAltitude ?? 160,
        minExclusive: ship.radius ?? 0,
        met: finite(readiness?.altitude ?? g.altitude) ? (readiness?.altitude ?? g.altitude) > (ship.radius ?? 0) &&
          (readiness?.altitude ?? g.altitude) <= (readiness?.altitudeLimit ?? view.rules.captureAltitude ?? 160) : null } : { met: null, reason: g.reason };
      prerequisites.relativeSpeed = g.comparable ? {
        actual: readiness?.captureSpeedResidual ?? g.relativeSpeed,
        basis: f.cargoId ? "delivered-cargo-relative-speed" : "station-keeping-or-either-circular-orbit-residual",
        max: f.cargoId ? view.rules.looseCaptureSpeed ?? 1 : readiness?.speedLimit ?? view.rules.captureSpeed ?? 8,
        met: finite(readiness?.captureSpeedResidual ?? g.relativeSpeed) ? (readiness?.captureSpeedResidual ?? g.relativeSpeed) <=
          (f.cargoId ? view.rules.looseCaptureSpeed ?? 1 : readiness?.speedLimit ?? view.rules.captureSpeed ?? 8) : null } : { met: null, reason: g.reason };
      if (!f.cargoId) prerequisites.excavation = { actual: progress?.excavation ?? 0, required: progress?.requiredExcavation ?? view.rules.excavationDwell ?? 3600 };
      prerequisites.coupling = { actual: f.cargoId ? ship.captureProgress ?? 0 : progress?.coupling ?? 0,
        required: f.cargoId ? view.rules.looseCaptureDwell ?? 20 : progress?.requiredCoupling ?? view.rules.captureDwell ?? 300 };
    }
    const moduleOperations = includeModules ? (ship.inventory || []).filter(m => m.type === "capture" && m.captureState?.flight &&
      !(capture && m.captureState.flight.bodyId === f.bodyId && m.captureState.flight.cargoId === f.cargoId &&
        (!f.moduleId || f.moduleId === m.id))).map(m => {
      const state = m.captureState;
      const task = mission(view, { ...ship, flight: { ...state.flight, moduleId: m.id }, flightProgress: undefined, operationReadiness: undefined,
        extraction: state.extraction, captureTarget: state.captureTarget, captureProgress: state.captureProgress }, false);
      return { moduleId: m.id, flight: task.activeFlight, prerequisites: task.prerequisites,
        geometry: task.geometry, extraction: state.extraction ?? null, cargo: !!m.cargo };
    }) : [];
    const lastFailure = officerFailureDecision(ship, view);
    const attention = captainAttention(ship, view) || lastFailure?.error || (lastFailure && { status: lastFailure.status });
    return { id: ship.id, alive: ship.alive, layer: ship.layer, activeFlight: pick(f, [
      "mode", "bodyId", "cargoId", "shipId", "nodeId", "toLayer", "contactId", "duration", "timeout", "heading", "power", "altitude",
      "offset", "until", "maxAgeSeconds", "emergencyPower"]),
    flightStatus: flightStatus(ship, view.time), clocks: captainClocks(view, ship),
    ...(view.scope === "commander" && ship.departureGate ? { departureGate: ship.departureGate } : {}),
    ...(ship.flight?.mode === "sequence" ? { legIndex: ship.flightProgress?.index ?? 0, ultimateGoal: pick(ship.flight.legs.at(-1),
      ["mode", "bodyId", "shipId", "cargoId", "nodeId", "toLayer", "contactId", "offset", "until"]), legStartedAt: ship.flightProgress?.startedAt ?? null } : {}),
    ...(Object.keys(prerequisites).length ? { prerequisites } : {}),
    ...(g.targetId ? { geometry: g } : {}), goal: ship.flightProgress?.goal || goal(view, ship, f, g),
    ...(readiness ? { operationReadiness: readiness } : {}),
    ...(ship.flightProgress?.failure ? { failure: ship.flightProgress.failure } : {}),
    ...(moduleOperations.length ? { moduleOperations } : {}),
    cargo: { count: ship.cargoCount ?? (ship.carryingRelic ? 1 : 0), capacity: ship.cargoCapacity ?? null },
    hardware: ship.inventory ? Object.fromEntries([...new Set(ship.inventory.map(m => m.type))].map(type =>
      [type, ship.inventory.filter(m => m.type === type && m.hp > 0).length])) : ship.modules ?? {},
    hasWatch: !!ship.captain?.program?.watch, captain: captainStatus(view, ship),
    ...(ship.incomingBeams ? { incomingBeams: ship.incomingBeams } : {}),
    ...(ship.flightRecovery || ship.captain?.flightRecovery ? { flightRecovery: ship.flightRecovery || ship.captain.flightRecovery } : {}),
    ...(laserIntents(ship).length || ship.fireControl?.targets.length ? { fireControl: fireControl(view, ship) } : {}),
    ...(driveHeat(ship) ? { driveHeat: driveHeat(ship) } : {}),
    ...(attention ? { officerAttention: attention } : {}),
    ...(ship.captureTarget ? { captureTarget: ship.captureTarget } : {}),
    ...(captureTasks(ship).length ? { captureTimelines: captureTimelines(view, ship) } : {}),
    ...(captureAttention(view, ship).length ? { captureAttention: captureAttention(view, ship) } : {}),
    next: [{ kind: "ship", id: ship.id, facet: "conditions" }, { kind: "ship", id: ship.id, facet: "resources" }] };
  }
  function goal(view, ship, f, g) {
    const startedAt = ship.flight?.mode === "sequence" ? ship.flightProgress?.startedAt : f.startedAt;
    const timing = { ...(finite(startedAt) ? { elapsed: view.time - startedAt } : {}),
      ...(finite(f.timeout) ? { timeout: f.timeout } : {}) };
    if (f.mode === "station" || f.until) return {
      condition: f.until ? "receiver-local-contact-range" : "relative-station",
      comparable: !!g.comparable, range: g.comparable ? g.range : null,
      ...(f.until ? { requiredRange: f.until.range } : { offset: f.offset,
        positionTolerance: f.positionTolerance ?? 10, velocityTolerance: f.velocityTolerance ?? 1 }),
      relativeSpeed: g.comparable ? g.relativeSpeed : null, ...timing };
    if (f.mode === "burn" || f.mode === "coast" || f.mode === "escape") return {
      condition: finite(f.duration) ? "scheduled-duration" : f.mode === "escape" ? "layer-0-extraction-boundary" : "indefinite-coast",
      ...timing, ...(finite(f.duration) ? { required: f.duration } : {}),
      ...(f.mode === "escape" ? { radius: Math.hypot(ship.x, ship.y), requiredRadius: view.rules.outerRadius ?? 4000000, layer: ship.layer } : {}) };
    if (f.mode === "orbit" || f.mode === "rendezvous" && f.bodyId) {
      const body = view.bodies.find(b => b.id === f.bodyId);
      if (!body || !g.comparable) return { condition: "body-orbit", comparable: false, ...timing };
      const dx = ship.x - body.x, dy = ship.y - body.y, range = Math.hypot(dx, dy);
      const speed = Math.sqrt(body.mu / (body.radius + (f.altitude ?? 80))), direction = f.direction ?? 1;
      const desiredVx = body.vx - dy / Math.max(1, range) * speed * direction, desiredVy = body.vy + dx / Math.max(1, range) * speed * direction;
      const velocityResidual = Math.hypot(ship.vx - desiredVx, ship.vy - desiredVy);
      const altitudeResidual = Math.abs(g.altitude - (f.altitude ?? 80));
      let angleResidual;
      if (finite(f.arrivalAngle)) angleResidual = Math.abs(Math.atan2(Math.sin(Math.atan2(dy, dx) - f.arrivalAngle), Math.cos(Math.atan2(dy, dx) - f.arrivalAngle)));
      return { condition: "body-orbit", altitudeResidual, altitudeTolerance: 10, velocityResidual, velocityTolerance: .5,
        ...(angleResidual !== undefined ? { angleResidual, angleTolerance: .05 } : {}),
        met: altitudeResidual <= 10 && velocityResidual <= .5 && (angleResidual === undefined || angleResidual <= .05), ...timing };
    }
    if (f.mode === "strike" || f.mode === "intercept" && f.profile && f.profile !== "rendezvous") {
      const terminal = f.mode === "strike";
      return {
        condition: terminal ? ship.interceptPlan?.fuseMode === "closest-approach" ? "estimated-closest-approach-trigger-not-confirmed-outcome" :
          "estimated-fuse-range-not-confirmed-detonation" :
          f.profile === "least-time" ? "entered-weapon-range-velocity-unrestricted" : "scheduled-energy-opportunities-not-guaranteed-shots",
        requiredRange: ship.interceptPlan?.completionRange ?? (terminal ? null : f.range ?? null),
        ...(ship.interceptPlan?.execution ? { execution: pick(ship.interceptPlan.execution,
          ["phase", "status", "terminalReason", "distance", "targetAge", "positionSigma", "guidanceAt", "saturated"]) } : {}),
        ...(terminal && ship.interceptPlan?.fuseMode ? { fuseMode: ship.interceptPlan.fuseMode } : {}),
        ...(terminal && f.fuseRadius !== undefined ? { fuseRadius: f.fuseRadius } : {}),
        ...(terminal && f.fuseMaxSigma !== undefined ? { fuseMaxSigma: f.fuseMaxSigma } : {}),
        ...(terminal && f.fuseMaxAge !== undefined ? { fuseMaxAge: f.fuseMaxAge } : {}),
        ...(terminal && passOf(ship.interceptPlan?.execution) ? { estimatedPass: passOf(ship.interceptPlan.execution, view.rules.blastRadius) } : {}),
        ...(f.profile === "combat-flyby" ? { requiredOpportunities: f.opportunities ?? 3 } : {}), ...timing };
    }
    if (["waypoint", "intercept", "rendezvous"].includes(f.mode)) {
      const positionTolerance = f.shipId ? view.rules.dockRange ?? 1 : f.positionTolerance ?? 10;
      const velocityTolerance = f.shipId ? view.rules.dockSpeed ?? .1 : f.velocityTolerance ?? 1;
      let dwell;
      if (f.shipId) {
        dwell = ship.localFleet?.members?.find(member => member.shipId === f.shipId)?.dwell;
        if (!finite(dwell)) {
          const target = view.own.find(s => s.id === f.shipId);
          dwell = target?.localFleet?.members?.find(member => member.shipId === ship.id)?.dwell;
        }
        if (!finite(dwell)) dwell = g.comparable && (g.range > positionTolerance || g.relativeSpeed > velocityTolerance) ? 0 : null;
      }
      return {
        condition: f.shipId ? "friendly-rendezvous-and-dwell" : "position-and-velocity",
        comparable: !!g.comparable, range: g.comparable ? g.range : null, relativeSpeed: g.comparable ? g.relativeSpeed : null,
        positionTolerance, velocityTolerance,
        ...(f.mode === "intercept" && finite(f.approachBearing) ? { approachBearing: f.approachBearing,
          requiredRange: f.range ?? 100, requiredRelativeSpeed: f.relativeSpeed ?? 0,
          residualMeaning: "range/speed shown to contact center, not the offset arrival goal" } : {}),
        ...(f.shipId ? { requiredDwell: view.rules.dockDwell ?? 10, dwell } : {}),
        basis: "current residuals, not a guidance forecast or future completion", ...timing };
    }
    return { condition: f.mode === "capture" ? "cargo-actually-loaded" :
      ["translate", "crash-translate", "breach-intercept"].includes(f.mode) ? "layer-transition" : f.mode, ...timing };
  }
  function conditions(view, ship, full = false) {
    const m = mission(view, ship), remaining = [];
    const add = (field, actual, required, met, basis, recovery) => {
      if (met !== true) remaining.push({ field, status: met === false ? "unmet" : "unknown",
        actual: typeof actual === "number" && !finite(actual) ? null : actual ?? null,
        required: typeof required === "number" && !finite(required) ? null : required ?? null,
        ...(basis ? { basis } : {}), ...(recovery ? { recovery } : {}) });
    };
    const prerequisites = (values, moduleId) => {
      for (const [key, value] of Object.entries(values || {})) {
        const start = remaining.length;
        if (value && typeof value === "object") add(key, value.actual, value.max ?? value.required,
          value.met ?? (finite(value.actual) && finite(value.required) ? value.actual >= value.required : null), value.reason,
          ["excavation", "coupling"].includes(key) ? "Keep the delivered capture task eligible; progress is not an arrival forecast." : undefined);
        else if (key === "evidence") add(key, value, "qualified", value === "unknown" ? null : ["qualified", "not-required", "delivered-mobile-target"].includes(value),
          "delivered-private-evidence", "Maintain sensor coverage or inspect survey; awaiting evidence is not proof the route is impossible.");
        else add(key, value, true, typeof value === "boolean" ? value : null);
        if (moduleId && remaining.length > start) remaining.at(-1).moduleId = moduleId;
      }
    };
    prerequisites(m.prerequisites);
    for (const operation of m.moduleOperations || []) prerequisites(operation.prerequisites, operation.moduleId);
    const g = m.goal;
    if (!Object.keys(m.prerequisites || {}).length) {
      if (g.condition === "scheduled-duration") add("duration", g.elapsed, g.required,
        finite(g.elapsed) && finite(g.required) ? g.elapsed >= g.required : null, "standing-flight-clock");
      else if (g.condition === "body-orbit") {
        for (const [actual, required] of [["altitudeResidual", "altitudeTolerance"], ["velocityResidual", "velocityTolerance"],
          ["angleResidual", "angleTolerance"]]) if (g[required] !== undefined || actual !== "angleResidual") {
          add(actual, g[actual], g[required], finite(g[actual]) && finite(g[required]) ? g[actual] <= g[required] : null,
            g.comparable === false ? "incomparable-local-frames-or-missing-target" : "current-own-residual");
        }
      } else if (g.condition === "position-and-velocity" || g.condition === "friendly-rendezvous-and-dwell") {
        for (const [actual, required] of [["range", "positionTolerance"], ["relativeSpeed", "velocityTolerance"], ["dwell", "requiredDwell"]]) {
          if (g[required] !== undefined) add(actual, g[actual], g[required],
            finite(g[actual]) && finite(g[required]) ? actual === "dwell" ? g[actual] >= g[required] : g[actual] <= g[required] : null,
            g.residualMeaning || g.basis);
        }
      } else if (g.condition !== "indefinite-coast") add("goal", g.met ?? null, g.condition, g.met,
        "completion-not-established-by-current-state", "Inspect flight or request a bounded numerical preview.");
    }
    const failure = ship.flightProgress?.failure;
    if (failure) add("guidance", failure.code || "failed", "successful-current-leg", false,
      "bounded-guidance-failure-not-global-unreachability", failure.recovery);
    if (["invalidated", "contested", "no-relic-found"].includes(ship.operationReadiness?.stage)) add("operation",
      ship.operationReadiness.stage, "available-delivered-target", false, "delivered-operation-outcome",
      ship.operationReadiness.message || "Inspect survey and the current flight target before retasking.");
    return { id: ship.id, stage: ship.operationReadiness?.stage ?? m.flightStatus, mission: m.activeFlight,
      ...(m.legIndex !== undefined ? { legIndex: m.legIndex } : {}), remaining: full ? remaining : remaining.slice(0, 8), total: remaining.length,
      omitted: full ? 0 : Math.max(0, remaining.length - 8),
      counts: { unmet: remaining.filter(c => c.status === "unmet").length, unknown: remaining.filter(c => c.status === "unknown").length },
      next: remaining.length > 8 ? { kind: "ship", id: ship.id, facet: "conditions", cursor: 8 } : null,
      status: failure ? "failed-guidance" : remaining.some(c => c.status === "unmet") ? "waiting" :
        remaining.length ? "unknown" : "no-known-unmet-conditions",
      ...(failure ? { failure: failureCue(failure) } : {}),
      authorization: "Conditions are not command validation or delegated authority.",
      details: { kind: "flight", id: ship.id }, resources: { kind: "ship", id: ship.id, facet: "resources" } };
  }
  function resourceTypes(rows) {
    const stats = values => values.length ? { min: Math.min(...values), mean: values.reduce((a, b) => a + b, 0) / values.length } : null;
    const types = [...new Set(rows.map(r => r.type))].sort();
    return Object.fromEntries(types.map(type => {
      const of = rows.filter(r => r.type === type), count = status => of.filter(r => r.status === status).length;
      const charge = of.filter(r => r.status === "operational" && finite(r.charge?.current));
      return [type, { count: of.length, operational: count("operational"),
        damaged: of.filter(r => r.status === "operational" && r.health.damage > 0).length,
        destroyed: count("inoperable"), ...(count("burned-out") ? { burnedOut: count("burned-out") } : {}),
        ...(count("unknown") ? { unknown: count("unknown") } : {}),
        health: stats(of.filter(r => r.status === "operational" && finite(r.health.current)).map(r => r.health.current)),
        ...(type === "shield" ? { charge: { ...stats(charge.map(r => r.charge.current)),
          capacity: charge[0]?.charge.capacity ?? null, coolingDown: of.filter(r => r.cooldown?.remaining > 0).length } } : {}),
        ...(type === "drive" && of.some(r => r.heat) ? { maxHeat: Math.max(...of.map(r => r.heat?.current || 0)) } : {}) }];
    }));
  }
  function flightFeasibility(view, ship, command = {}, flightRecipe) {
    const flight = command.groups?.findLast(g => g.flight && g.shipIds?.includes(ship.id))?.flight ?? ship.flight;
    const legs = flight?.mode === "sequence" ? flight.legs || [] : [flight], currentIndex =
      flight === ship.flight && flight?.mode === "sequence" ? ship.flightProgress?.index ?? 0 : 0;
    const rows = [];
    for (let index = currentIndex; index < legs.length && rows.length < 8; index++) {
      const leg = legs[index];
      if (!["station", "strike"].includes(leg?.mode)) continue;
      const body = leg.bodyId && view.bodies.find(b => b.id === leg.bodyId), friendly = leg.shipId && view.own.find(s => s.id === leg.shipId);
      const contact = leg.contactId && canonicalContact(view, leg.contactId, ship.id);
      const age = contact && contactAge(view, contact);
      const usable = contact && contact.kind !== "bearing" && finite(age) && age >= 0 && age <= (leg.maxAgeSeconds ?? 180) &&
        (contact.layer ?? 0) === (ship.layer ?? 0) && (contact.deliveredAt ?? contact.epoch) <= view.time &&
        (contact.stateEpoch ?? contact.epoch) <= view.time;
      const target = body && (ship.layer ?? 0) === 0 ? body : friendly && friendly.layer === ship.layer ? friendly : usable ? contact : null;
      const braking = target && Commands.brakingEstimate(ship, target, leg.mode === "station" ? leg.velocityTolerance ?? .5 : 0);
      const staged = index !== currentIndex;
      const startedAt = !staged && flight === ship.flight ? flight.mode === "sequence" ?
        ship.flightProgress?.startedAt : leg.startedAt : null;
      const authoredWindow = leg.timeout ?? (leg.mode === "strike" ? leg.horizon ?? 600 : null);
      const windowSeconds = finite(authoredWindow) ? Math.max(0, authoredWindow -
        (finite(startedAt) ? view.time - startedAt : 0)) :
        finite(view.source.timeRemaining) ? view.source.timeRemaining : null;
      const row = { legIndex: index, mode: leg.mode, targetId: leg.bodyId ?? leg.shipId ?? leg.contactId,
        stateBasis: staged ? "current-state reference only; preceding legs change the start state" : "current-own-state",
        frame: body ? `body-relative:${body.id}` : "delivered-target-velocity-relative",
        braking: braking ?? { status: "unavailable; own thrust/velocity or usable target velocity missing" },
        windowSeconds, windowBasis: finite(authoredWindow) ? "authored leg window minus known elapsed leg time" : "remaining match limit; standalone station has no authored timeout",
        assessment: staged ? "staged-start-unforecast" : !braking ? "unassessed" :
          finite(windowSeconds) && braking.minimumBrakingSeconds > windowSeconds ?
            "rated-braking-bound-exceeds-window" : "braking-bound-fits; position/guidance-unproven" };
      let preset;
      if (leg.mode === "station" && body) preset = { kind: "station", brakeFirst: true, bodyId: body.id, offset: { ...leg.offset ?? { x: 0, y: 0 } },
        positionTolerance: leg.positionTolerance ?? 20, velocityTolerance: leg.velocityTolerance ?? .5 };
      if (leg.mode === "strike") {
        const hardware = (ship.inventory || []).filter(m => m.hp > 0),
          canStrike = hardware.some(m => m.type === "drive") && hardware.some(m => m.type === "warhead");
        const range = usable && [target?.x, target?.y, ship.x, ship.y].every(finite) ? Math.hypot(target.x - ship.x, target.y - ship.y) : null;
        const a = braking?.ratedAccelerationKmS2, closing = range > 0 && braking ?
          (braking.relativeVelocityKmS.x * (target.x - ship.x) + braking.relativeVelocityKmS.y * (target.y - ship.y)) / range : null;
        const distance = finite(range) ? Math.max(0, range - (leg.armRange ?? 100)) : null;
        const seconds = !canStrike ? null : leg.arm === "immediate" ? .5 : distance === 0 ? 0 : distance !== null && a > 0 ?
          (Math.sqrt(closing ** 2 + 2 * a * distance) - closing) / a : null;
        row.arming = { mode: leg.arm ?? "terminal", armRangeKm: leg.armRange ?? 100, estimatedRangeKm: range,
          originalEvidenceAgeSeconds: finite(age) ? age : null,
          positionSigmaKm: usable ? Commands.strikePositionSigma(contact, view.time, view.rules.sensing?.assumedAcceleration) : null,
          optimisticSecondsToArmRange: seconds,
          status: !canStrike ? "payload-or-propulsion-unavailable" : staged ? "staged-start-unforecast" : seconds === null ? "fresh-ranged-estimate-or-thrust-missing" :
            seconds > windowSeconds ? "optimistic-bound-misses-window" : "optimistic-bound-fits; latch-unproven",
          assumptions: "Current delivered CV estimate, instantaneous radial thrust, unchanged mass; ignores speed cap, gravity, obstacles and enemy fire. Future terminal latch still needs fresh delivered range. Preview through arming." };
        if (typeof leg.contactId === "string") {
          preset = { kind: "strike", contactId: leg.contactId, coastSeconds: 10,
            horizon: leg.horizon ?? 240, arm: leg.arm ?? "terminal", armRange: leg.armRange ?? 100 };
        }
      }
      compactNumbers(row);
      const recipe = preset && flightRecipe?.(snapshot(view), ship.id, preset);
      if (recipe) {
        row.recipe = recipe;
        if (leg.mode === "strike") row.recipeNote = "Edit the 10s staging coast; this template neither finds safe cover nor promises fresh range.";
      }
      rows.push(row);
    }
    return { shipId: ship.id, rows, unassessedLegs: Math.max(0, legs.length - currentIndex -
      rows.length), qualification: "Kinematic aids, not route forecasts. Failed bounded guidance is not proof that all trajectories are impossible. Recipes replace the whole flight; preview and validate via ordinary guidance." };
  }
  function savedManeuvers(view, preview, command = {}, metadata = {}) {
    return (preview.paths || []).slice(0, 64).map(path => {
      const shipId = path.id ?? path.shipId, ship = view.own.find(s => s.id === shipId);
      const flight = command.groups?.findLast(g => g.flight && g.shipIds?.includes(shipId))?.flight ?? ship?.flight;
      const legs = flight?.mode === "sequence" ? flight.legs || [] : [flight], goal = legs.at(-1);
      const surface = publicSurfaceStatus(path), arrival = path.arrival?.[goal?.emergencyPower ? "emergency" : "rated"];
      const at = path.phases?.arrival?.at ?? arrival?.at ?? null;
      return { shipId, snapshotId: snapshot(view), forecastAt: preview.start ?? view.time, ...metadata,
        goal: pick(goal, ["mode", "shipId", "bodyId", "contactId"]), goalAt: at,
        status: path.failure || path.collision ? "predicted-failure" : finite(at) ? "conditional-goal" : "goal-unforecast",
        failure: path.failure ? pick(path.failure, ["code", "time", "legIndex"]) : null,
        clearance: pick(surface, ["status", "through", "at", "km", "bodyId", "hazard"]),
        eligibleAt: path.captureApproach?.captureReady?.epoch ?? null,
        eligibility: captureForecastReadiness(path),
        armedAt: path.strikeForecast?.armedAt ?? null,
        ...(finite(path.extraction?.time) ? { escapeCrossingAt: path.extraction.time } : {}),
        through: path.previewCoverage?.through ?? path.points?.at(-1)?.time ?? null };
    });
  }
  function currentManeuvers(view, context) {
    return (context.guidedManeuvers || []).filter(r => r.snapshotId === snapshot(view) &&
      r.draftHash === context.draft?.hash);
  }
  function shieldUrgency(view, ship, context = {}) {
    const shields = (ship.inventory || []).filter(m => m.type === "shield" && m.hp > 0);
    if (!shields.length) return null;
    const charge = shields.every(m => finite(m.shieldCharge)) ? shields.reduce((n, m) => n + m.shieldCharge, 0) : null;
    const report = view.source.turnReport, start = report?.startTime, end = report?.endTime;
    const seconds = finite(start) && finite(end) && end <= view.time && end > start ? end - start : null;
    const records = eventRecords(view).filter(r => r.source === "events").map(r => r.event).filter(e =>
      e.type === "combat-shield" && e.shipId === ship.id && finite(e.energy) &&
      finite(seconds) && (e.at ?? e.time) > start && (e.at ?? e.time) <= end);
    const expected = report?.ships?.[ship.id]?.counts?.["combat-shield"];
    const complete = Number.isInteger(expected) && records.length === expected && seconds !== null;
    const debits = records.reduce((n, e) => n + e.energy, 0), rate = complete ? debits / seconds : null;
    const emptyIn = charge === 0 ? 0 : charge > 0 && rate > 0 ? charge / rate : null;
    const options = currentManeuvers(view, context).filter(r => r.status === "conditional-goal" &&
      finite(r.goalAt) && r.goalAt >= view.time && (r.shipId === ship.id || r.goal?.shipId === ship.id))
      .sort((a, b) => a.goalAt - b.goalAt);
    const intervention = options[0], before = finite(emptyIn) && intervention && view.time + emptyIn < intervention.goalAt;
    return compactNumbers({ shipId: ship.id, charge, measuredDebitEnergy: debits, measuredWindow: seconds ? [start, end] : null,
      debitCoverage: complete ? "complete retained own absorption receipts" : "incomplete; no rate inferred",
      debitRatePerSecond: rate, conditionalSecondsToEmpty: emptyIn,
      emptyAt: finite(emptyIn) ? view.time + emptyIn : null,
      status: charge === 0 ? "already-empty" : before ? "depletion-before-intervention" : rate > 0 ? "measured-depletion" : "rate-unavailable-or-no-measured-debit",
      intervention: intervention ? { shipId: intervention.shipId, at: intervention.goalAt,
        secondsFromNow: intervention.goalAt - view.time, candidate: intervention.alternative ?? "current draft",
        kind: intervention.shipId === ship.id ? "own maneuver goal; protection unassessed" : "rendezvous/station support; protection unassessed" } :
        { status: "no-current-integrated-intervention; preview selected withdrawal/support" },
      warning: charge === 0 || before ? { code: before ? "SHIELD_EMPTY_BEFORE_INTERVENTION" : "SHIELD_RESERVE_EMPTY",
        shipId: ship.id, blocking: false, message: before ?
          `${ship.id}: shield depletion ${r1(emptyIn)}s; earliest assessed maneuver/support ${r1(intervention.goalAt - view.time)}s. Protection is unassessed.` :
          `${ship.id}: live shield reserve is empty; no absorption reserve now.`,
        recovery: "Review withdrawal/support ETA and objective slack; preview an earlier intervention. No predicted survival." } : null,
      assumptions: "Own absorbed-energy receipts only. Extrapolates the measured gross debit, without recharge, future fire or destruction prediction. Independent banks do not pool protection; per-bank debit allocation is unknown." });
  }
  // Per-contact own firsts joined with own emission samples; IDs are this receiver's local hypotheses, never hulls.
  function contactMeasurementFacts(view, ship) {
    const recorded = ship.receivedIntel?.experimentFacts?.contacts || {}, aliases = ship.receivedIntel?.contactAliases || {};
    const ledger = ship.fireLedger, quality = ledger?.emissionQuality;
    const resolve = id => { for (const seen = new Set(); aliases[id] !== undefined && !seen.has(id);) { seen.add(id); id = aliases[id]; } return id; };
    const ids = [...new Set([...Object.keys(recorded), ...(ledger?.targets || []).map(t => t.contactId),
      ...(quality?.targets || []).map(t => t.contactId)])];
    return ids.map(id => {
      const r = recorded[id] || {}, fired = ledger?.targets?.find(t => t.contactId === id);
      const sampled = quality?.targets.find(t => t.contactId === id), currentId = resolve(id);
      const live = view.contacts.find(c => c.id === currentId && (c.ownerId ?? c.receiverId ?? ship.id) === ship.id &&
        (!finite(c.deliveredAt) || c.deliveredAt <= view.time));
      const direction = live && (live.layer ?? 0) === (ship.layer ?? 0) ? contactDirection(view, ship, live) : null;
      const firstShot = sampled?.first ? pick(sampled.first, ["at", "estimatedRangeKm", "positionSigmaKm", "trackAgeSeconds", "predictedHitProbability"]) :
        finite(fired?.firstFireAt) ? { at: fired.firstFireAt, estimatedRangeKm: null } : null;
      return { contactId: id, ...(currentId !== id ? { currentId } : {}),
        firstDetection: r.firstDetection ?? null, firstRangedFix: r.firstRangedFix ?? null, firstShot,
        lifetimePulses: fired?.pulsesEmitted ?? (sampled ? null : 0), lastFireAt: fired?.lastFireAt ?? sampled?.last?.at ?? null,
        currentEstimate: live ? { rangeKm: direction?.rangeKm ?? null, ageSeconds: contactAge(view, live) } : null };
    }).sort((a, b) => Math.max(b.lastFireAt ?? -Infinity, b.firstRangedFix?.observedAt ?? -Infinity, b.firstDetection?.observedAt ?? -Infinity) -
      Math.max(a.lastFireAt ?? -Infinity, a.firstRangedFix?.observedAt ?? -Infinity, a.firstDetection?.observedAt ?? -Infinity) ||
      a.contactId.localeCompare(b.contactId));
  }
  function experimentFacts(view, ship, referenceId) {
    const recorded = ship.receivedIntel?.experimentFacts || {}, firstShot = ship.fireLedger?.firstShotEvidence;
    const facts = { firstDetection: recorded.firstDetection ?? null, firstRangedFix: recorded.firstRangedFix ?? null,
      firstOwnShot: firstShot ?? (finite(ship.fireLedger?.firstFireAt) ?
      { at: ship.fireLedger.firstFireAt, estimatedRangeKm: null, basis: "own emission ledger; original shot range unavailable" } : null) };
    const contacts = contactMeasurementFacts(view, ship);
    const reference = referenceId && view.own.find(s => s.id === referenceId);
    if (referenceId && !reference) throw error("referenceId", "Choose an own hull from this delivered snapshot.", view.own.map(s => s.id));
    const separation = reference ? { referenceId, at: view.time, rangeKm:
      (reference.layer ?? 0) === (ship.layer ?? 0) && [ship.x, ship.y, reference.x, reference.y].every(finite) ?
        Math.hypot(ship.x - reference.x, ship.y - reference.y) : null,
      basis: "same-epoch own navigation; cross-layer distance unavailable" } : null;
    return compactNumbers({ shipId: ship.id, ...facts, ...(separation ? { separation } : {}),
      contacts: { columns: ["contactId", "currentId", "firstDetectionAt", "firstDetectionRangeKm", "firstFixAt", "firstFixRangeKm",
        "firstShotAt", "firstShotRangeKm", "firstShotHitProbability", "lifetimePulses", "currentRangeKm", "currentAgeSeconds"],
        rows: contacts.slice(0, 4).map(c => [c.contactId, c.currentId ?? c.contactId, c.firstDetection?.observedAt ?? null,
          c.firstDetection?.estimatedRangeKm ?? null, c.firstRangedFix?.observedAt ?? null, c.firstRangedFix?.estimatedRangeKm ?? null,
          c.firstShot?.at ?? null, c.firstShot?.estimatedRangeKm ?? null, c.firstShot?.predictedHitProbability ?? null,
          c.lifetimePulses, c.currentEstimate?.rangeKm ?? null, c.currentEstimate?.ageSeconds ?? null]),
        total: contacts.length, omitted: Math.max(0, contacts.length - 4),
        ...(finite(recorded.contactCapReachedAt) ? { latchCapReachedAt: recorded.contactCapReachedAt } : {}),
        meaning: "Own local hypotheses, latest activity first. Ranges are own estimates, not hidden distances; current range is the delivered estimate now. Null is unknown." },
      coverage: Object.keys(recorded).length ? "latched original own measurements; relays cannot replace them" :
        "first own detection/fix not recorded by this source; current contacts cannot reconstruct their original ranges",
      detail: { kind: "ship", id: ship.id, facet: "experiment-detail" },
      reference: "Pass referenceId:<own hull ID> for realized current same-layer separation. Estimated detection/shot ranges are not hidden physical ranges." });
  }
  function hullCrisis(view, ship, context = {}, referenceId) {
    const resource = resources(view, ship), urgency = shieldUrgency(view, ship, context);
    const threats = engagementContacts(view, ship).filter(c => !c.mergedInto && !c.supersededBy &&
      (c.deliveredAt ?? c.epoch) <= view.time).map(c => ({ contactId: c.id, kind: c.kind,
      ageSeconds: contactAge(view, c), bearingRad: cueDirection(view, ship, c)?.bearing ?? null,
      estimatedRangeKm: hasRangedPosition(c) ? contactDirection(view, ship, c)?.rangeKm ?? null : null,
      positionSigmaKm: c.kind !== "bearing" ? Commands.strikePositionSigma(c, view.time, view.rules.sensing?.assumedAcceleration) : null }))
      .sort((a, b) => (a.estimatedRangeKm ?? Infinity) - (b.estimatedRangeKm ?? Infinity) ||
        (a.ageSeconds ?? Infinity) - (b.ageSeconds ?? Infinity));
    const routes = currentManeuvers(view, context).filter(r => r.shipId === ship.id);
    return compactNumbers({ shipId: ship.id, at: view.time, objective: objectiveClock(view, context),
      ownFire: pick(ownFire(view, ship, 0), ["windowPulses", "lifetimePulses", "lastEmission", "detail"]),
      ...(urgency ? { urgency } : {}), hardware: { byType: resource.byType, total: resource.total,
        drives: (ship.inventory || []).filter(m => m.type === "drive").sort((a, b) => a.hp - b.hp).slice(0, 4)
          .map(m => pick(m, ["id", "hp", "maxHp", "heat", "burnedOutAt"])),
        banks: (ship.inventory || []).filter(m => m.type === "shield").slice(0, 4).map(m => ({
          id: m.id, hp: m.hp, charge: m.shieldCharge ?? null, recharge: shieldRechargeClock(view, m) })),
        detail: { kind: "ship", id: ship.id, facet: "resources" } },
      decision: hullDecisionReport(view, ship, context.command || context.draft?.input?.command || view.source.ownPending || {}, context),
      route: { status: flightStatus(ship, view.time), active: pick(active(ship), ["mode", "bodyId", "shipId", "contactId"]),
        assessed: routes.slice(0, 2), omitted: Math.max(0, routes.length - 2),
        ...(routes.length ? {} : { qualification: "No compatible saved integrated forecast; preview this draft." }),
        inspect: { kind: "flight", id: ship.id, facet: "feasibility" } },
      threats: { rows: threats.slice(0, 3), omitted: Math.max(0, threats.length - 3),
        detail: { kind: "contact", shipId: ship.id, facet: "fire-control" } },
      effectiveWriters: { receipt: { kind: "ship", id: ship.id, facet: "captain-timeline" },
        fields: { kind: "orders", id: ship.id, facet: "effective-orders" } },
      facts: { kind: "ship", id: ship.id, facet: "experiments", ...(referenceId ? { referenceId } : {}) },
      assumptions: "Delivered own state and evidence; integrated options retain their own assumptions. Maneuver completion, shields and legality are not protection or survival." });
  }
  function hullDecisionReport(view, ship, command = {}, context = {}, path = null, row = null) {
    const authored = command.groups?.findLast(g => g.flight && g.shipIds?.includes(ship.id))?.flight;
    const flight = authored ?? ship.flight, legs = flight?.mode === "sequence" ? flight.legs || [] : [flight];
    const goal = row?.activeLeg ? legs[row.activeLeg.legIndex] : legs.findLast(l => l?.contactId || l?.bodyId || l?.shipId);
    const requestedId = row?.activeLeg ? row.targetId : row?.targetId ?? goal?.contactId ?? goal?.bodyId ?? goal?.shipId ?? null;
    const binding = path?.targetBindings?.findLast(b => b.selector === requestedId);
    const contact = requestedId && goal?.contactId && canonicalContact(view, binding?.contactId ?? requestedId, ship.id);
    const saved = currentManeuvers(view, context).find(r => r.shipId === ship.id && r.alternative === undefined);
    const start = active(ship).startedAt;
    const alternative = context.alternative !== undefined;
    const validated = context.draft?.valid === true && context.draft.snapshotId === snapshot(view) &&
      context.draft.validation?.hash === context.draft.hash && context.draft.validation?.snapshotId === snapshot(view) && !alternative;
    return compactNumbers({ shipId: ship.id,
      target: { requestedId, localId: contact?.id ?? null,
        kind: contact?.kind ?? row?.targetKind ?? (requestedId ? goal?.bodyId ? "public-body" : goal?.shipId ? "own-hull" : null : null),
        originalObservedAt: contact ? measurementEpoch(contact) : null,
        originalAgeSeconds: contact ? contactAge(view, contact) : null, deliveredAt: contact?.deliveredAt ?? null,
        origin: contact?.origin ? pick(contact.origin, ["observerId", "trackId"]) : null,
        lineageCount: contact?.lineage?.length ?? 0,
        ...(contact ? { detail: { kind: "contact", id: `receiver:${JSON.stringify([ship.id, contact.id])}`, facet: "lineage" } } : {}) },
      flightClock: { installedMode: active(ship).mode, status: flightStatus(ship, view.time),
        legIndex: ship.flightProgress?.index ?? null, legStartedAt: finite(start) ? start : null,
        elapsedSeconds: finite(start) ? Math.max(0, view.time - start) : null,
        draft: authored ? { mode: authored.mode, state: "replacement-not-started" } : { state: "standing-clocks-retained" },
        forecastGoalAt: row?.activeLeg ? row.arrivalAt : row?.arrivalAt ?? saved?.goalAt ?? path?.goalReachedAt ?? null,
        failure: row?.result ? row.failure ?? null : path?.failure ? pick(path.failure, ["code", "time", "legIndex"]) : null },
      clearance: row?.routeSafety?.clearance ?? (path ? publicSurfaceStatus(path) : saved?.clearance ?? { status: "unassessed" }),
      continuousEligibility: row?.activeLeg && row.activeLeg.mode !== "capture" ? { status: "not-current-leg" } :
        row?.capability?.captureReadiness ?? (path ? captureForecastReadiness(path) : saved?.eligibility) ??
        { status: "unassessed; first eligibility does not establish continuous attendance" },
      sealReadiness: { wholeDraft: validated ? "validated-current-draft" :
        alternative ? "alternative-not-applied-or-validated" : "not-validated-at-this-snapshot",
        submitted: !!view.source.submitted,
        maySealWholeDraft: validated && view.source.phase === "planning" && !view.source.submitted && !view.source.resolving,
        ...(!row?.result ? { forecast: row?.status ?? saved?.status ?? "unassessed" } : {}),
        meaning: "One clear hull is not whole-fleet authorization; preview is not validation or protection." },
      feasibility: { kind: "flight", id: ship.id, facet: "feasibility" } });
  }
  function resources(view, ship, full = false) {
    const slots = captureSlots(view, ship), inventory = ship.inventory;
    const modules = (inventory || []).map(m => {
      const hp = finite(m.hp) ? m.hp : null, max = finite(m.maxHp) ? m.maxHp : null;
      const row = { id: m.id, type: m.type, status: hp === null ? "unknown" : hp > 0 ? "operational" : "inoperable",
        health: { current: hp, capacity: max, damage: hp !== null && max !== null ? Math.max(0, max - hp) : null } };
      if (m.type === "drive" && (m.heat > 0 || finite(m.burnedOutAt))) {
        row.heat = { current: finite(m.heat) ? m.heat : 0, nextMinuteRisk: hp > 0 ? minuteRisk(m.heat || 0) : null };
        if (finite(m.burnedOutAt)) { row.status = "burned-out"; row.burnedOutAt = m.burnedOutAt; }
      }
      if (m.type === "capture") row.cargo = { occupied: slots.unknownOccupancy.has(m.id) ? null : slots.occupied.has(m.id), usable: hp !== null ? hp > 0 : null };
      if (m.type === "shield") {
        const field = "shieldCharge", capacity = m.shieldCapacity ?? view.rules.shieldCapacity;
        row.charge = { current: finite(m[field]) ? m[field] : null, capacity: finite(capacity) ? capacity : null,
          headroom: finite(capacity) && finite(m[field]) ? capacity - m[field] : null };
        row.cooldown = shieldRechargeClock(view, m);
      }
      row.details = { kind: "modules", id: m.id };
      return row;
    }).sort((a, b) => {
      const priority = m => m.status === "inoperable" ? 0 : m.health.damage > 0 ? 1 : m.status === "unknown" ? 2 : 3;
      return priority(a) - priority(b) || a.type.localeCompare(b.type);
    });
    return { id: ship.id, basis: "current-owned-module-state; independent shield charges are not a pooled usable bank",
      inventory: inventory ? "known" : "unknown", cargo: cargoMargins(slots), byType: resourceTypes(modules),
      modules: full ? modules : modules.slice(0, 8), total: modules.length, omitted: full ? 0 : Math.max(0, modules.length - 8),
      next: modules.length > 8 ? { kind: "ship", id: ship.id, facet: "resources", cursor: 8 } : null,
      unavailable: "Absent capacities, charge clocks and fuel budgets remain unknown; no future recharge or fire permission is inferred." };
  }
  const squadronBlockEventTypes = ["squadron-block-error", "squadron-block-log"];
  function squadronBlockNotices(report) {
    const notes = report?.notices?.filter(n => squadronBlockEventTypes.includes(n.type)) || [];
    const count = squadronBlockEventTypes.reduce((sum, type) =>
      sum + (report?.counts?.[type] ?? notes.filter(n => n.type === type).length), 0);
    if (!count) return;
    const rows = notes.slice(-3).map(n => pick(n, ["at", "type", "squadronId", "blockId", "blockName", "message", "code", "field", "changedOrders"]));
    return { rows, omitted: Math.max(0, count - rows.length),
      inspect: { kind: "events", facet: "report", eventTypes: squadronBlockEventTypes } };
  }
  function eventRecords(view) {
    const records = [];
    let privateNotes;
    const add = (source, items) => (items || []).forEach((event, index) => {
      if (event?.truthOnly || finite(event?.at ?? event?.time) && finite(view.time) && (event.at ?? event.time) > view.time) return;
      if (event?.type === "captain-doctrine-log" || squadronBlockEventTypes.includes(event?.type)) {
        const key = JSON.stringify([event.type, event.shipId ?? event.squadronId, event.at, event.doctrineId ?? event.blockId,
          event.key, event.field, event.message]);
        const duplicateCount = privateNotes?.get(key) || 0;
        if (source === "events") (privateNotes ||= new Map()).set(key, duplicateCount + 1);
        else if (source === "notices" && duplicateCount) {
          privateNotes.set(key, duplicateCount - 1);
          return;
        }
      }
      if (event?.type === "warhead-armed" && Object.hasOwn(event, "armingEvidence")) {
        const { armingEvidence, ...generalEvent } = event;
        event = generalEvent;
      }
      records.push({ eventId: `${source}:${index}`, source, index, event });
    });
    add("events", view.events);
    add("notices", view.source.turnReport?.notices);
    add("alerts", view.source.alerts);
    if (view.source.transitionFailure) add("transitionFailure", [view.source.transitionFailure]);
    return records.sort((a, b) => (a.event?.at ?? a.event?.time ?? -Infinity) -
      (b.event?.at ?? b.event?.time ?? -Infinity) || a.source.localeCompare(b.source) || a.index - b.index);
  }
  function eventTimeLabel(view, at) {
    const seconds = t => Math.round(t * 100) / 100;
    return finite(at) && at <= view.time ? `t=${seconds(at)} s (${seconds(view.time - at)} s ago)` : null;
  }
  function eventSeverity(event) {
    if (event?.severity) return event.severity;
    const type = typeof event === "string" ? event : `${event?.type || ""} ${event?.reason || ""} ${event?.status || ""}`;
    return /destroy|kill|lost|fatal|failed|failure|danger|invalid|timeout/i.test(type) ? "critical" :
      /damage|attention|threat|interrupt|warning/i.test(type) ? "warning" : "info";
  }
  function checksum(value) {
    let hash = 14695981039346656037n;
    for (const byte of new TextEncoder().encode(JSON.stringify(value))) {
      hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n);
    }
    return hash;
  }
  function collectionSignature() {
    let count = 0, sum = 0n, xor = 0n;
    return { add(value) { const h = checksum(value); count++; sum = BigInt.asUintN(64, sum + h); xor ^= h; },
      value() { return `${count}:${sum.toString(16)}:${xor.toString(16)}`; } };
  }
  function eventGroupId(key, members) {
    // Content addressing prevents an old ordinal from selecting new members at
    // the same accepted boundary. These checksums are not authentication tokens.
    return `event-group:${checksum([key, members]).toString(16).padStart(16, "0")}`;
  }
  const eventFilterFields = {
    eventTypes: { type: "array", items: { type: "string", minLength: 1, maxLength: 100 }, minItems: 1, maxItems: 16, uniqueItems: true },
    shipId: { type: "string", minLength: 1, maxLength: 512 },
    since: { type: "number" },
    until: { type: "number" },
  };
  function filteredEvents(view, filter = {}) {
    return eventRecords(view).filter(({ event }) => {
      const time = event?.at ?? event?.time;
      return (!filter.eventTypes || filter.eventTypes.includes(event?.type)) &&
        (!filter.shipId || [event?.shipId, event?.ownBodyId, event?.receiverId].includes(filter.shipId)) &&
        (filter.since === undefined || finite(time) && time >= filter.since) &&
        (filter.until === undefined || finite(time) && time <= filter.until);
    });
  }
  function groupedEvents(view, filter) {
    const groups = new Map();
    for (const record of filteredEvents(view, filter)) {
      const event = record.event, severity = eventSeverity(event);
      const fields = typeof event === "string" ? { type: event } :
        pick(event, ["type", "shipId", "actorId", "targetId", "receiverId", "sourceId", "ownerId", "moduleId", "targetShipId",
          "targetModuleId", "bodyId", "siteId", "cargoId", "contactId", "reason", "status", "code", "squadronId", "blockId"]);
      const key = JSON.stringify({ severity, ...fields });
      if (!groups.has(key)) groups.set(key, { id: `event-group:${groups.size}`, severity, ...fields,
        count: 0, firstAt: null, lastAt: null, members: [] });
      const group = groups.get(key), time = event?.at ?? event?.time;
      group.count++; group.members.push(record);
      if (finite(time)) { group.firstAt = Math.min(group.firstAt ?? Infinity, time); group.lastAt = Math.max(group.lastAt ?? -Infinity, time); }
    }
    return [...groups].map(([key, group]) => ({ ...group, identityId: eventGroupId(key, []), id: eventGroupId(key, group.members) }));
  }
  function eventGroups(view, filter) {
    const priority = severity => ["critical", "error", "fatal"].includes(severity) ? 0 : severity === "info" ? 2 : 1;
    const all = groupedEvents(view, filter).map(({ members, identityId, ...group }) => {
      const excerptFields = [];
      for (const [field, value] of Object.entries(group)) if (typeof value === "string" && value.length > 160) {
        group[field] = value.slice(0, 160); excerptFields.push(field);
      }
      return { ...group, ...(excerptFields.length ? { excerptFields } : {}),
        details: { kind: "events", id: group.id, facet: "history", ...filter, snapshotId: snapshot(view) } };
    })
      .sort((a, b) => priority(a.severity) - priority(b.severity) || (a.firstAt ?? -Infinity) - (b.firstAt ?? -Infinity) || a.id.localeCompare(b.id));
    const warnings = all.filter(g => priority(g.severity) < 2);
    return { groups: all, warnings: warnings.slice(0, 8), warningGroups: warnings.length,
      omittedWarningGroups: Math.max(0, warnings.length - 8),
      records: all.reduce((n, g) => n + g.count, 0), groupsTotal: all.length,
      omittedRecords: view.source.turnReport?.omittedNotices ?? 0,
      meaning: "Delivered records grouped by severity, subject and reason; sources may describe the same physical event." };
  }
  const cargoFields = ["kind", "layer", "epoch", "x", "y", "vx", "vy", "positionSigma", "velocitySigma",
    "centroidSigma", "extentSigma", "observations", "baseline"];
  const cargoKey = id => JSON.stringify(["mobile", null, id, null]);
  const cargoStatuses = {
    "need-bearings": "More bearings needed.", "need-mobile-bearings": "Too few mobile bearings.",
    "need-baseline": "Insufficient sensor separation.", "poor-mobile-geometry": "Poor bearing geometry or fit quality.",
    "unreliable-motion-fit": "Motion fit rejected.", "need-unambiguous-association": "No unambiguous mobile association.",
    "independent-cargo-tracks": null, "mobile-fix": null,
  };
  function deliveredCargo(view) {
    return (view.relic?.mobile?.tracks || []).filter(t => t.id && t.fix &&
      (!t.fix.kind || t.fix.kind === "mobile") && !(t.fix.epoch > view.time) &&
      !(t.deliveredAt > view.time || t.fix.deliveredAt > view.time));
  }
  function snapshotIdentity(view, scopeId) {
    const s = view.source;
    return { scope: view.scope, matchId: s.matchId ?? null, buildId: s.buildId ?? null, side: s.side ?? null,
      receiverId: view.scope === "receiver" ? view.own[0]?.id ?? null : null, scopeId };
  }
  // The channel contains rays for *all* mobile hypotheses. Its latest measurement
  // is neither evidence of association with this track nor a new motion epoch.
  function cargoIntelligence(input, { id, limit = 3, cursor = 0, baseline, scopeId = null } = {}) {
    const view = input.scope ? input : { scope: "commander", source: input, time: input.time, relic: input.relic };
    const mobile = view.relic?.mobile;
    if (!mobile) return null;
    const tracks = deliveredCargo(view).filter(t => id === undefined || id === t.id);
    const measured = t => finite(t) && t <= view.time;
    const rays = (mobile.bearings || []).filter(ray => ray.anchored !== true && measured(ray.receivedAt) && !(ray.deliveredAt > view.time));
    const rawEpoch = rays.reduce((at, ray) => at === null || ray.receivedAt > at ? ray.receivedAt : at,
      measured(mobile.lastReceivedAt) ? mobile.lastReceivedAt : null);
    if (!tracks.length && (id !== undefined || rawEpoch === null)) return null;
    const rawAgeSeconds = rawEpoch === null ? null : view.time - rawEpoch;
    const status = mobile.identification?.status;
    const rawStatus = Object.hasOwn(cargoStatuses, status) ? status : "unknown";
    const reason = cargoStatuses[rawStatus] || null;
    const comparable = baseline?.schemaVersion === 2 && baseline.epoch <= view.time && Array.isArray(baseline.evidence) &&
      JSON.stringify(baseline.identity) === JSON.stringify(snapshotIdentity(view, scopeId));
    const prior = new Map();
    if (comparable) for (const row of baseline.evidence) if (row.state.kind === "mobile") prior.set(row.id, row.state.fix);
    const ranked = tracks.map(track => {
      const fix = track.fix, old = prior.get(cargoKey(track.id));
      const change = old ? cargoFields.some(k => old[k] !== fix[k]) ? "changed" : "unchanged" :
        comparable && baseline.omitted?.evidence === 0 ? "new" : "unknown";
      return { track, change, updated: change === "new" || change === "changed" };
    }).sort((a, b) => b.updated - a.updated || b.track.fix.epoch - a.track.fix.epoch || a.track.id.localeCompare(b.track.id));
    const rows = ranked.slice(cursor, cursor + limit).map(({ track, change }) => {
      const { fix } = track, { x, y, vx, vy } = fix;
      const fitEpoch = measured(fix.epoch) ? fix.epoch : null, age = fitEpoch === null ? null : view.time - fitEpoch;
      const rawLeadSeconds = rawEpoch === null || fitEpoch === null ? null : rawEpoch - fitEpoch;
      const settled = measured(track.settlement?.confirmedAt) && track.settlement.confirmedAt >= fitEpoch;
      const stale = age === null || age > 180 || fix.stale === true;
      const newer = rawLeadSeconds > 0 ? rays.filter(r => r.receivedAt > fitEpoch) : [];
      const observers = new Set(newer.map(r => r.observerId).filter(Boolean)).size;
      let cv = null;
      if (!settled && age !== null && [x, y, vx, vy].every(finite)) {
        const px = x + age * vx, py = y + age * vy, radiusKm = Math.hypot(px, py);
        const radialKmS = radiusKm ? (px * vx + py * vy) / radiusKm : null;
        cv = { x: px, y: py, vx, vy, speedKmS: Math.hypot(vx, vy), radiusKm, radialKmS,
          trend: radialKmS === null ? "unknown" : radialKmS > 0 ? "outward" : radialKmS < 0 ? "inward" : "tangential" };
      }
      const projectedSigmaKm = !cv ? null : fix.projectedPositionSigma ?? (age === 0 ? fix.positionSigma ?? null :
        finite(fix.positionSigma) && finite(fix.velocitySigma) ? fix.positionSigma + age * fix.velocitySigma : null);
      return { id: track.id, change, layer: fix.layer ?? 0, fitEpoch, fitAgeSeconds: age, stale, rawLeadSeconds,
        fit: pick(fix, ["x", "y", "vx", "vy", "observations", "baseline"]),
        positionSigmaKm: fix.positionSigma ?? null, velocitySigmaKmS: fix.velocitySigma ?? null, projectedSigmaKm,
        ...(finite(fix.extentSigma) ? { extentSigmaKm: fix.extentSigma } : {}), cv,
        ...(newer.length ? { newerRetainedRays: newer.length, newerObservers: observers } : {}),
        reason: settled ? "Settlement inferred; historical fit only." : age === null ? "Fit epoch unknown." :
          rawLeadSeconds > 0 ? "Newer rays may belong to another track. " +
            (reason || (observers === 1 ? "Only one identified observer in newer retained rays; cause unknown." :
              "No unique update reported; cause unknown.")) :
          stale ? "No newer fit delivered; cause unknown." : null };
    });
    return { rawEpoch, rawAgeSeconds, rawStatus, reason: reason || (!tracks.length ? "No delivered motion fit; cause unknown." : null),
      retainedRays: rays.length, tracks: rows, total: ranked.length, omitted: Math.max(0, ranked.length - cursor - rows.length),
      meaning: "Channel rays are not track updates. CV assumes constant velocity; sigma excludes manoeuvres. Ownership, pickup and site occupancy unknown.",
      ...(!tracks.length || rows.some(r => r.rawLeadSeconds > 0 || r.stale) ? {
        guidance: "Seek overlapping looks from separated observers. A unique fit needs at least two observers with three consistent rays each; retained rays alone cannot identify the failed gate." } : {}),
      inspect: { kind: "survey", facet: "cargo" } };
  }
  function cargoBrief(view, context) {
    const cargo = cargoIntelligence(view, { baseline: context.baseline, scopeId: context.scopeId, limit: 2 });
    if (!cargo) return {};
    return { mobileCargo: { ...pick(cargo, ["rawEpoch", "rawAgeSeconds", "rawStatus", "total", "omitted", "inspect"]),
      ...(cargo.tracks.length ? { tracks: cargo.tracks.map(row => ({
        ...pick(row, ["id", "change", "fitEpoch", "fitAgeSeconds", "stale"]),
        projectedSigmaKm: rounded(row.projectedSigmaKm),
        ...(row.cv ? { conditionalCV: { trend: row.cv.trend, radiusKm: rounded(row.cv.radiusKm), radialKmS: rounded(row.cv.radialKmS) } } : {}),
        ...(row.reason ? { reason: row.reason } : {}) })), ownership: "unknown" } : { reason: cargo.reason }) } };
  }
  function semanticEvidence(view) {
    const cargo = deliveredCargo(view);
    const rows = [], stats = { keyed: 0, unkeyed: 0, messages: 0, operations: 0, friendly: 0,
      bearings: view.relic.bearings?.length || 0, mobile: cargo.length };
    const signature = collectionSignature();
    for (const track of cargo) {
      const row = { id: cargoKey(track.id), facet: "survey", cargoId: track.id,
        state: { kind: "mobile", fix: pick(track.fix, cargoFields) } };
      signature.add(row);
      stats.keyed++;
      if (rows.length < 1024) rows.push(row);
    }
    const list = value => Array.isArray(value) ? value : Object.values(value || {});
    const add = (kind, values, facet, receiverId = null) => {
      for (const value of list(values)) {
        const id = value.id ?? value.evidenceId ?? value.provenance?.evidenceId;
        const row = { id: JSON.stringify([kind, receiverId, id ?? null, value.bodyId ?? null]), facet,
          state: { kind, ...(receiverId ? { receiverId } : {}), ...pick(value, ["bodyId", "status", "reason", "epoch", "sentAt"]),
            ...(value.provenance?.originId ? { originId: value.provenance.originId } : {}),
            content: checksum(pick(value, ["type", "shipId", "senderId", "from", "text", "message", "subject", "code", "reason",
              "status", "bodyId", "cargoId", "progress", "excavation", "coupling", "stage", "amount", "value"])).toString(16),
            ...(kind === "friendly" ? pick(value, ["layer", "x", "y", "vx", "vy", "alive", "ended"]) : {}) } };
        signature.add(row);
        if (!id) { stats.unkeyed++; continue; }
        stats.keyed++;
        if (rows.length < 1024) rows.push(row);
      }
    };
    if (view.scope === "commander") {
      stats.operations += view.relic.operations?.length || 0;
      add("operation", view.relic.operations, "operations");
    }
    const stores = view.scope === "receiver" ? [{ id: view.own[0]?.id, intel: view.source.intelligence || {} }] :
      view.own.filter(s => s.receivedIntel).map(s => ({ id: s.id, intel: s.receivedIntel }));
    for (const { id, intel } of stores) {
      stats.messages += list(intel.messages).length; stats.operations += list(intel.operations).length;
      stats.friendly += list(intel.friendly).length; stats.bearings += list(intel.bearings).length;
      add("message", intel.messages, view.scope === "receiver" ? "messages" : "full", id);
      add("operation", intel.operations, view.scope === "receiver" ? "operations" : "full", id);
      add("friendly", intel.friendly, view.scope === "receiver" ? "friendly" : "full", id);
    }
    return { rows, stats, signature: signature.value() };
  }
  // Why a capture task has no operation yet, from own hardware/flight and public body state only.
  function captureWait(view, ship, task) {
    const f = task.flight, slots = captureSlots(view, ship), unmet = [];
    const call = `draft_edit patch:{flightPreset:{kind:'capture-approach',bodyId:'${f.bodyId}'${f.moduleId ? `,moduleId:'${f.moduleId}'` : ""}}}`;
    if (slots.capacity === 0 || f.moduleId && slots.hardware?.some(m => m.id === f.moduleId && m.hp <= 0))
      return { unmet: [{ condition: "live-capture-module", met: false }], recovery: "Task another hull's live empty capture module." };
    if (slots.free === 0) return { unmet: [{ condition: "empty-capture-slot", met: false }], recovery: "Extract or unload cargo, or task another hull's empty capture module." };
    if (ship.flightProgress?.status === "failed")
      return { unmet: [{ condition: "flight-running", met: false, failure: ship.flightProgress.failure?.code ?? null }],
        recovery: f.bodyId ? `The flight failed before its capture leg; re-plot with ${call}.` : "The flight failed; re-plot the pickup." };
    const legs = ship.flight?.mode === "sequence" ? ship.flight.legs : [ship.flight], index = ship.flight?.mode === "sequence" ? ship.flightProgress?.index ?? 0 : 0;
    const captureIndex = task.moduleTask ? -1 : legs.indexOf(f), pendingLeg = captureIndex > index;
    const remaining = Commands.remainingExecutableLegs(ship, view.time, true);
    if (pendingLeg && !remaining.includes(f))
      return { unmet: [{ condition: "capture-leg-reachable", met: false, currentLeg: index + 1, captureLeg: captureIndex + 1 }],
        recovery: f.bodyId ? `The preceding legs cannot lead to this capture as ordered; preview or re-plot with ${call}.` :
          "The preceding legs cannot lead to this pickup as ordered; preview or re-plot from the current state." };
    if ((ship.layer ?? 0) !== 0 && f.bodyId) unmet.push({ condition: "layer", actual: ship.layer, required: 0 });
    const conditions = f.bodyId ? bodyCaptureConditions(view, ship, f) : null;
    for (const c of conditions?.conditions || []) if (!c.met)
      unmet.push({ condition: c.field, actual: rounded(c.actual), ...(c.minExclusive !== undefined ? { minExclusive: rounded(c.minExclusive) } : {}), max: c.max, unit: c.unit });
    if (f.bodyId && (ship.layer ?? 0) === 0 && !conditions) unmet.push({ condition: "geometry", actual: null, note: "own pose or public body state unavailable" });
    if (f.cargoId) {
      const g = geometry(view, ship, f);
      if (!g.comparable) unmet.push({ condition: "cargo-fix", actual: null, note: "no comparable delivered cargo estimate" });
      else {
        if (g.range > (view.rules.looseCaptureRange ?? 100)) unmet.push({ condition: "range", actual: rounded(g.range), max: view.rules.looseCaptureRange ?? 100, unit: "km" });
        if (finite(g.relativeSpeed) && g.relativeSpeed > (view.rules.looseCaptureSpeed ?? 1))
          unmet.push({ condition: "relativeSpeed", actual: rounded(g.relativeSpeed), max: view.rules.looseCaptureSpeed ?? 1, unit: "km/s" });
      }
    }
    const steers = l => l && (l.bodyId === f.bodyId && f.bodyId || l.cargoId === f.cargoId && f.cargoId) &&
      ["orbit", "capture", "rendezvous"].includes(l.mode);
    const steering = remaining.some(steers) || ship.flightProgress?.status === "complete" && steers(active(ship));
    if (pendingLeg) unmet.push({ condition: "capture-leg-started", met: false, currentLeg: index + 1, captureLeg: captureIndex + 1,
      currentMode: legs[index]?.mode ?? null, goal: ship.flightProgress?.goal?.condition ?? null,
      meaning: "Queued hull leg, not a ban on arming an independent module capture task." });
    const text = unmet.filter(u => finite(u.actual) && finite(u.max)).map(u => `${u.condition} ${u.actual}${u.unit ? ` ${u.unit}` : ""} > ${u.max}`).join(", ");
    const recovery = !unmet.length ? "Capture geometry is met; the operation starts at the next capture review." :
      (ship.layer ?? 0) !== 0 && f.bodyId ? `Bodies are in layer 0; ${call} prepends public gateway legs.` :
      steering ? `${pendingLeg ? `Leg ${index + 1} (${legs[index]?.mode}) must reach its goal before capture leg ${captureIndex + 1} starts` : "Approach in progress"}${text ? `: ${text}` : ""}. ` +
        `Preview this hull to see when it reaches the band; if it is not converging, re-plot with ${call}.` :
        f.bodyId ? `The hull's flight does not steer to ${f.bodyId}${text ? ` (${text})` : ""}. Use ${call} (orbit, then capture).` :
          "Preview a rendezvous with the delivered cargo estimate within the pickup range and speed.";
    return { unmet, recovery: recovery + (pendingLeg ?
      " A moduleMissions capture task can be armed now without replacing flight, but never steers or excavates outside the altitude/speed limits." : "") };
  }
  function decisionCaptureRows(view, ship) {
    return captureTasks(ship).map(task => ({ id: task.id, shipId: ship.id,
      ...pick(task.flight, ["bodyId", "cargoId", "moduleId"]), loaded: !!task.loaded,
      ...pick(task.operation, ["status", "reason", "excavation", "requiredExcavation", "coupling", "requiredCoupling", "blockedByOpposing"]),
      ...(task.operation ? {} : task.loaded ? { status: "cargo-held" } :
        { status: "awaiting-operating-conditions", ...(ship.alive === false ? {} : captureWait(view, ship, task)) }) }));
  }
  function stationCaptureStatus(view, ship) {
    const flight = active(ship), tasks = captureTasks(ship);
    const maintained = flight.mode === "station" || flight.mode === "orbit" && flight.hold === "station" ||
      flight.mode === "formation" && flight.maintainStation;
    if (!maintained && !tasks.length && !ship.inventory?.some(m => m.type === "capture" && m.hp > 0)) return null;
    let station = null;
    if (maintained) {
      const formation = flight.mode === "formation" ? flight._formation : null;
      const follower = formation && ship.id !== formation.leadId && finite(ship.flightProgress?.arrivedAt) && view.time >= formation.arrivalAt;
      const bodyId = flight.bodyId || (!follower ? formation?.bodyId : null);
      const body = view.bodies.find(b => b.id === bodyId), friendlyId = flight.shipId || (follower ? formation.leadId : null);
      const reference = body || (friendlyId ? ship.receivedIntel?.friendly?.[friendlyId] :
        flight.contactId ? canonicalContact(view, flight.contactId, ship.id) : formation?.reference);
      const requested = flight.mode === "orbit" && body && finite(flight.altitude) && finite(flight.arrivalAngle) ?
        { x: (body.radius + flight.altitude) * Math.cos(flight.arrivalAngle),
          y: (body.radius + flight.altitude) * Math.sin(flight.arrivalAngle) } : follower ? formation.leadOffset : flight.offset || formation?.offset;
      const at = reference?.stateEpoch ?? reference?.epoch ?? view.time, dt = view.time - at;
      const position = reference && [reference.x, reference.y, reference.vx, reference.vy].every(finite) &&
        reference.kind !== "bearing" && !reference.ended && reference.alive !== false &&
        at <= view.time && (reference.deliveredAt ?? reference.epoch ?? view.time) <= view.time &&
        (body ? ship.layer === 0 : (reference.layer ?? 0) === ship.layer);
      const actual = position ? { x: ship.x - reference.x - (body ? 0 : (reference.vx || 0) * dt),
        y: ship.y - reference.y - (body ? 0 : (reference.vy || 0) * dt) } : null;
      const errorKm = actual && requested ? Math.hypot(actual.x - requested.x, actual.y - requested.y) : null;
      const velocityError = position && [reference.vx, reference.vy, ship.vx, ship.vy].every(finite) ?
        Math.hypot(ship.vx - reference.vx, ship.vy - reference.vy) : null;
      const age = body || formation && !follower ? null : reference ? contactAge(view, reference) : null;
      const maxAge = follower ? flight.leadMaxAge ?? 120 : flight.maxAgeSeconds ?? 120;
      const met = finite(errorKm) && finite(velocityError) && (age === null || age <= maxAge) &&
        (!formation || view.time >= formation.arrivalAt) &&
        errorKm <= (flight.positionTolerance ?? 10) &&
        velocityError <= (flight.velocityTolerance ?? (flight.mode === "orbit" ? .5 : 1));
      station = { referenceId: bodyId || friendlyId || flight.contactId || formation?.reference?.id || null,
        status: met ? "maintained-station" : age !== null && age > maxAge ? "stale-reference" : actual ? "approaching-or-correcting" : "reference-unavailable",
        requestedOffsetKm: requested ?? null, actualOffsetKm: actual, positionErrorKm: errorKm, velocityErrorKmPerS: velocityError,
        ...(age !== null ? { observationAgeSeconds: age, maxEvidenceAgeSeconds: maxAge } : {}),
        programStatus: ship.flightProgress?.status ?? null,
        meaning: "Complete means arrival followed by maintained station, not idle. Geometry is current own pose against public or receiver-delivered navigation." };
    }
    const timelines = captureTimelines(view, ship), clock = objectiveClock(view);
    const capture = tasks.map(task => {
      const geometry = bodyCaptureConditions(view, ship, task.flight), timeline = timelines.find(t => t.id === task.id);
      return { targetId: task.flight.bodyId || task.flight.cargoId || null, moduleId: task.flight.moduleId ?? null,
        status: task.operation?.status ?? (task.loaded ? "cargo-held" : "awaiting-operating-conditions"),
        ...(geometry ? { geometry } : {}),
        remainingWorkSeconds: timeline ? timeline.excavation + timeline.coupling : null,
        estimatedCompletionAt: timeline?.eta ?? null,
        slackSeconds: timeline?.eta !== null && finite(timeline?.eta) && finite(timeline.timeRemaining) ?
          view.time + timeline.timeRemaining - timeline.eta : null };
    });
    const laneWarnings = engagementContacts(view, ship).flatMap(c => {
      const forecast = boundaryFireForecast(view, c, ship);
      if (!forecast?.reasons?.some(r => ["target-occluded", "friendly-beam-obstruction"].includes(r))) return [];
      const blocker = forecast.blocker ?? forecast.batteries?.find(b => b.blocker)?.blocker ?? null;
      return [{ contactId: c.id, reasons: forecast.reasons.filter(r => ["target-occluded", "friendly-beam-obstruction"].includes(r)),
        blocker: blocker && clone(blocker) }];
    });
    if (view.scope === "commander") for (const row of friendlyOcclusion(view).rows || [])
      if (row.blockerId === ship.id && row.shooterId !== ship.id) laneWarnings.push({
        shooterId: row.shooterId, blockerId: ship.id, reasons: ["friendly-beam-obstruction"],
        ...(finite(row.lateralNeededKm) ? { lateralNeededKm: row.lateralNeededKm } : {}) });
    return compactNumbers({ shipId: ship.id, at: view.time, station, capture: capture.slice(0, 4),
      omittedTasks: Math.max(0, capture.length - 4),
      ...(clock ? { objective: pick(clock, ["role", "bodyId", "slackSeconds", "earliestIfResumedNow", "defenderLowerBound", "holdContestPast", "basis"]) } : {}),
      beamClearance: { warnings: laneWarnings.slice(0, 3), omittedWarnings: Math.max(0, laneWarnings.length - 3),
        scope: "This boundary's receiver-local conditional fire forecast; no forecast is not a clear lane." },
      assumptions: "Capture ETA is an uncontested transit and dwell estimate, not a navigation or survival forecast. Opposing occupancy/progress is unknown.",
      inspect: { kind: "ship", id: ship.id, facet: "conditions" } });
  }
  function hasRangedPosition(c) {
    return !!c && c.kind !== "bearing" && !c.suspect && !c.crossFix?.suspect && finite(c.x) && finite(c.y);
  }
  function projectedCrossFix(c) {
    const meta = c.crossFix;
    if (c.suspect || meta?.suspect) return { ...meta, status: "suspect", suspect: true };
    if (meta?.status === "localized" && !hasRangedPosition(c)) return { ...meta, status: "linked-track" };
    return meta;
  }
  function contactProximity(ships, contact, epoch) {
    if (!hasRangedPosition(contact)) return null;
    const age = finite(contact.epoch) && [contact.vx, contact.vy].every(finite) ? epoch - contact.epoch : 0;
    const x = contact.x + (contact.vx || 0) * age, y = contact.y + (contact.vy || 0) * age;
    const candidates = ships.filter(s => s.alive !== false && s.layer === contact.layer && [s.x, s.y].every(finite))
      .map(s => ({ shipId: s.id, rangeKm: Math.hypot(s.x - x, s.y - y) }));
    return candidates.sort((a, b) => a.rangeKm - b.rangeKm)[0] ?? null;
  }
  function semanticSnapshot(view, { scopeId = null } = {}) {
    const s = view.source, evidence = semanticEvidence(view);
    const current = { schemaVersion: 2, snapshotId: snapshot(view), epoch: view.time,
      identity: snapshotIdentity(view, scopeId),
      commit: pick(s, ["phase", "submitted", "resolving", "outcome", "objectives"]),
      ships: view.own.map(ship => {
        const slots = captureSlots(view, ship), nav = hullNavigation(view, ship);
        return { id: ship.id, pose: pick(ship, ["x", "y", "vx", "vy", "layer", "alive"]),
        captures: decisionCaptureRows(view, ship).slice(0, 64),
        state: { ...pick(ship, ["alive", "layer"]), inventoryAvailable: Array.isArray(ship.inventory), flight: pick(active(ship), [
          "mode", "bodyId", "shipId", "contactId", "cargoId", "nodeId", "toLayer", "heading", "power", "duration", "timeout"]),
          program: ship.flight ?? null, systems: ship.systems ?? null,
          status: flightStatus(ship, view.time), coastingSince: idleClock(ship, view.time), legIndex: ship.flightProgress?.index ?? null,
          navigationAttention: ship.alive === false ? [] : [nav.boundary === "outside" ? "outside-boundary" : null,
            ["coasting", "complete-coasting"].includes(flightStatus(ship, view.time)) && nav.radialMotion === "receding" ? "coasting-away" : null].filter(Boolean),
          failure: pick(ship.flightProgress?.failure, ["code", "legIndex", "reason"]),
          cargo: cargoMargins(slots),
          ...(operational(ship, "sensor") ? { sensing: planningSensing(view, ship) } : {}) },
        modules: (ship.inventory || []).map(m => [m.id, m.type, m.hp ?? null,
          slots.unknownOccupancy?.has(m.id) ? null : slots.occupied?.has(m.id) ?? null, m.mission ?? m.captureState?.flight ?? null])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        moduleCount: ship.inventory?.length ?? null };
      }),
      contacts: view.contacts.map(c => {
        const crossFix = projectedCrossFix(c);
        return { id: JSON.stringify([c.id, c.ownerId ?? null, c.sourceId ?? null]),
          contactId: c.id, receiverId: c.ownerId ?? c.receiverId ?? null,
          state: { ...pick(c, ["kind", "layer", "epoch", "x", "y", "vx", "vy", "bearing", "angle", "bearingSigma", "sigma", "receiverX", "receiverY",
            "positionSigma", "velocitySigma", "covariance", "firstObservedAt", "lastObservedAt", "signalEndedAt"]),
            ...(crossFix ? { crossFix } : {}),
            ...(c.weaponEvidence ? { weapon: pick(c.weaponEvidence, ["designationEligible", "missing", "observations", "requiredObservations"]) } : {}) },
          measurementEpoch: measurementEpoch(c), evidenceId: c.evidenceId ?? c.provenance?.evidenceId ?? null };
      }),
      survey: view.bodies.map(b => {
        const row = surveyRow(view, b);
        return { id: b.id, state: pick(row, ["status", "qualified", "evidenceSeconds", "evidenceSpan", "requiredEvidenceSeconds"]),
          localStatus: row.localSearch?.status ?? null };
      }),
      evidence: evidence.rows,
      events: groupedEvents(view).map(g => ({ id: g.identityId, eventGroupId: g.id,
        state: { ...pick(g, ["severity", "type", "shipId", "actorId", "targetId", "moduleId", "bodyId", "reason", "status", "count",
          "firstAt", "lastAt"]), content: g.id } })),
      captainCoverage: captainCoverage(view)?.signature ?? null,
      coverage: { ships: view.own.length, contacts: view.contacts.length,
        survey: view.bodies.length,
        evidence: evidence.stats.keyed, unkeyedEvidence: evidence.stats.unkeyed,
        deliveredEvents: eventRecords(view).length, deliveredBearings: evidence.stats.bearings,
        deliveredOperations: evidence.stats.operations, deliveredMessages: evidence.stats.messages, deliveredFriendly: evidence.stats.friendly,
        mobileTracks: evidence.stats.mobile } };
    if (view.scope === "commander" && s.phase === "planning") current.review = boundaryReviewFacts(view);
    if (view.scope === "commander") current.boardSites = view.publicRelicSites.map(site => {
      const row = siteRow(view, site);
      return { bodyId: site.bodyId, lastMeasurementEpoch: row.lastMeasurementEpoch,
        coverage: { receivers: row.coverage.receivers } };
    });
    current.coverage.events = current.events.length;
    current.coverage.modules = current.ships.reduce((n, ship) => n + (ship.moduleCount || 0), 0);
    current.signatures = { evidence: evidence.signature };
    const priority = row => {
      const age = view.time - row.measurementEpoch, near = contactProximity(view.own, row.state, view.time);
      return (age >= 0 && age <= 10 ? 4 : 0) + (near?.rangeKm <= (view.rules.engagementRange ?? 2000) ? 2 : 0);
    };
    const priorities = new Map(current.contacts.map(row => [row, priority(row)]));
    current.contacts.sort((a, b) => priorities.get(b) - priorities.get(a) || a.id.localeCompare(b.id));
    for (const [key, limit] of [["ships", 256], ["contacts", 1024], ["survey", 256], ["events", 512]]) {
      const signature = collectionSignature();
      for (const row of current[key]) {
        if (key === "contacts" && row.evidenceId) {
          const state = { ...row.state }; delete state.epoch;
          signature.add({ ...row, state });
        } else signature.add(row);
      }
      current.signatures[key] = signature.value();
      current[key] = current[key].slice(0, limit);
    }
    for (const ship of current.ships) ship.modules = ship.modules.slice(0, 64);
    // Bound retained semantic rows, not authoritative observations. A missing row
    // in a partial index must never be interpreted as disappearance.
    let retainedBytes = bytes(current);
    for (const key of ["contacts", "evidence", "events", "ships", "survey"]) {
      while (retainedBytes > 250000 && current[key].length) {
        const row = current[key].pop();
        // A nonempty array also loses the comma before its removed last row.
        retainedBytes -= bytes(row) + (current[key].length ? 1 : 0);
      }
    }
    current.omitted = Object.fromEntries(["ships", "contacts", "survey", "evidence", "events"].map(k => [k, current.coverage[k] - current[k].length]));
    current.omitted.modules = current.coverage.modules - current.ships.reduce((n, ship) => n + ship.modules.length, 0);
    return clone(current);
  }
  function changes(current, previous, { baselineStatus } = {}) {
    const base = { snapshotId: current.snapshotId, baselineId: previous?.snapshotId ?? baselineStatus?.baselineId ?? null,
      coverage: current.coverage, omittedBaselineRows: previous?.omitted ?? null, omittedCurrentRows: current.omitted,
      meaning: "Semantic changes only; ordinary motion, elapsed clocks and relay-arrival bookkeeping are excluded. Missing contacts are not destruction or known signal cessation." };
    if (!previous) return { ...base, status: "unavailable",
      reason: baselineStatus?.reason || "first-publication", ...pick(baselineStatus, ["recovery"]), changes: [], total: 0 };
    if (previous.schemaVersion !== 2 || !previous.identity || !previous.omitted ||
        ["ships", "contacts", "survey", "evidence", "events"].some(key => !Array.isArray(previous[key]))) {
      return { ...base, status: "unavailable", reason: "incompatible-baseline", changes: [], total: 0 };
    }
    if (JSON.stringify(current.identity) !== JSON.stringify(previous.identity)) return { ...base, status: "unavailable", reason: "scope-mismatch", changes: [], total: 0 };
    if (current.epoch < previous.epoch) return { ...base, status: "unavailable", reason: "out-of-order", changes: [], total: 0 };
    if (current.snapshotId === previous.snapshotId) return { ...base, status: "same-snapshot", changes: [], total: 0 };
    const rows = [], equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const push = (subject, id, field, before, after, extra = {}) => rows.push({ subject, ...(id ? { id } : {}), field,
      before: before ?? null, after: after ?? null, ...extra });
    if (!equal(current.commit, previous.commit)) push("commit", null, "state", previous.commit, current.commit);
    for (const key of ["ships", "contacts", "survey", "evidence", "events"]) {
      if (current.signatures?.[key] && current.signatures[key] === previous.signatures?.[key]) continue;
      const prior = new Map(previous[key].map(row => [row.id, row])), now = new Map(current[key].map(row => [row.id, row]));
      for (const row of current[key]) {
        const old = prior.get(row.id), id = row.contactId ?? row.cargoId ?? row.id;
        const details = key === "ships" ? { kind: "ship", id } : key === "contacts" ?
          { kind: "contact", id, ...(row.receiverId ? { shipId: row.receiverId } : {}) } :
          row.cargoId ? { kind: "survey", facet: "cargo", id } : key === "evidence" ? { kind: "evidence", facet: row.facet } : key === "events" ?
            { kind: "events", id: row.eventGroupId, facet: "history", snapshotId: current.snapshotId } : { kind: "survey", id };
        if (!old && key === "ships" && previous.commit?.phase === "deployment" && current.commit?.phase === "planning") continue;
        if (!old) { push(key, id, previous.omitted[key] ? "not-in-retained-baseline" : "newly-in-delivered-index", null, row.state,
          { details, ...(previous.omitted[key] ? { interpretation: "partial-baseline; prior-state-unknown" } : {}) }); continue; }
        const state = { ...row.state }, before = { ...old.state };
        if (key === "ships") for (const field of ["coastingSince", "orderChangedAt", "navigationAttention"]) {
          delete state[field]; delete before[field];
        }
        if (key === "contacts" && row.evidenceId && row.evidenceId === old.evidenceId) {
          delete state.epoch; delete before.epoch;
        }
        for (const field of new Set([...Object.keys(before), ...Object.keys(state)])) {
          if (!equal(before[field], state[field])) push(key, id, field, before[field], state[field], { details });
        }
        if (key === "ships" && old.moduleCount !== null && row.moduleCount !== null && !equal(old.modules, row.modules)) push(key, id, "owned-hardware", old.modules, row.modules,
          { details: { kind: "modules", id }, basis: "physical-module-ids; regrouping-is-not-purchased-hardware",
            ...(old.moduleCount > old.modules.length || row.moduleCount > row.modules.length ?
              { partial: true, beforeTotal: old.moduleCount, afterTotal: row.moduleCount } : {}) });
        if (key === "survey" && old.localStatus !== row.localStatus) push(key, id, "localStatus", old.localStatus, row.localStatus, { details });
      }
      if (!current.omitted[key]) for (const old of previous[key]) if (!now.has(old.id)) {
        push(key, old.contactId ?? old.cargoId ?? old.id, ["contacts", "evidence", "events"].includes(key) ? "no-longer-in-delivered-index" : "no-longer-in-own-index", old.state, null,
          { interpretation: key === "contacts" ? "not-destruction-or-known-signal-end" : ["evidence", "events"].includes(key) ?
            "not-present-in-current-collection; not-proof-of-retraction-or-destruction" :
            "inspect-current-topology; not-proof-of-hardware-destruction" });
      }
      if ((current.omitted[key] || previous.omitted[key] || key === "ships" && (current.omitted.modules || previous.omitted.modules)) &&
          current.signatures?.[key] !== previous.signatures?.[key]) {
        push(key, null, "collection-semantic-change", previous.signatures?.[key], current.signatures?.[key],
          { interpretation: "Whole delivered collection changed; retained rows are partial, so do not infer which omitted objects changed.",
            details: key === "ships" ? { kind: "ship" } : key === "contacts" ? { kind: "contact" } : key === "events" ?
              { kind: "events", facet: "groups" } : key === "survey" ? { kind: "survey" } : { kind: "evidence" } });
      }
    }
    for (const [key, facet] of [["deliveredBearings", "bearings"], ["deliveredOperations", "operations"],
      ["deliveredMessages", "messages"], ["deliveredFriendly", "friendly"], ["mobileTracks", "survey"]]) {
      if (current.coverage[key] !== previous.coverage?.[key]) push("evidence-count", null, key, previous.coverage?.[key], current.coverage[key],
        { details: { kind: "evidence", facet }, interpretation: "current-delivered-collection-size; not-a-physical-object-count" });
    }
    const priority = row => row.subject === "ships" && (row.field === "failure" && row.after || row.field === "alive" && row.after === false) ||
      row.subject === "events" && /fail|block|gate|reject/.test(String(row.after?.type || row.after?.reason || "")) ? 0 :
      row.subject === "contacts" && row.field === "weapon" || row.details?.facet === "cargo" ? 1 :
      ["ships", "survey"].includes(row.subject) ? 2 : 3;
    rows.sort((a, b) => priority(a) - priority(b));
    return { ...base, status: "compared", changes: rows, total: rows.length };
  }
  function changeDigest(comparison, limit = 4) {
    const ownReports = comparison.changes.filter(row => row.subject === "evidence" &&
      row.field === "newly-in-delivered-index" && row.after?.kind === "friendly");
    const ownIds = new Set(ownReports.map(row => {
      try { return JSON.parse(row.id)[2]; } catch { return row.id; }
    }));
    const ownReportUpdates = comparison.changes.filter(row => row.subject === "evidence" &&
      ["epoch", "x", "y", "vx", "vy"].includes(row.field) && (() => {
        try { return JSON.parse(row.id)[0] === "friendly"; } catch { return false; }
      })());
    const navigation = comparison.changes.filter(row => ownReportUpdates.includes(row) ||
      ["ship", "ships"].includes(row.subject) &&
      /(?:^|\.)(?:x|y|vx|vy|pose|kinematics)(?:\.|$)/.test(row.field));
    const visible = comparison.changes.filter(row => !navigation.includes(row) && !ownReports.includes(row)).filter(row => {
      if (row.details?.facet === "cargo") return true;
      const summarize = v => Array.isArray(v) ? { items: v.length } : v && typeof v === "object" ?
        pick(v, ["code", "status", "reason", "mode", "bodyId", "contactId", "legIndex", "kind", "missing"]) : v;
      return JSON.stringify(summarize(row.before)) !== JSON.stringify(summarize(row.after));
    });
    const bySubject = {};
    for (const row of comparison.changes) bySubject[row.subject] = (bySubject[row.subject] || 0) + 1;
    const value = v => v?.kind === "mobile" ? { kind: "mobile", ...pick(v.fix || v, ["epoch", "x", "y", "vx", "vy", "positionSigma", "velocitySigma"]) } :
      Array.isArray(v) ? { items: v.length } : v && typeof v === "object" ?
      pick(v, ["code", "status", "reason", "mode", "bodyId", "contactId", "legIndex", "kind", "missing"]) : v;
    return { status: comparison.status, total: comparison.total, bySubject,
      ...(navigation.length ? { navigationUpdates: navigation.length } : {}),
      ...(ownReportUpdates.length ? { ownReportUpdates: ownReportUpdates.length } : {}),
      ...(ownReports.length ? { newOwnShips: ownIds.size, newOwnReports: ownReports.length } : {}),
      changes: visible.slice(0, limit).map(row => ({ subject: row.subject, id: row.id,
        field: row.field, before: value(row.before), after: value(row.after), inspect: row.details })),
      omitted: Math.max(0, comparison.total - ownReports.length - navigation.length - Math.min(visible.length, limit)),
      meaning: "Failures and gates first; coordinate updates counted, not repeated. Exact before/after values remain in changes full pages." };
  }
  // Rules v18 fused band evidence: delivered measured readouts only. Lists
  // band kinds by state; not-detected carries the readout's upper bound on that
  // band's share of the return, never a claim of absence or concealment.
  function bandSummary(view, bands) {
    const present = {}, weak = {}, notDetected = [];
    let epoch = null, upperBound = null;
    for (const [kind, v] of Object.entries(bands).slice(0, 8)) {
      if (!v || typeof v !== "object") continue;
      if (finite(v.epoch)) epoch = Math.max(epoch ?? -Infinity, v.epoch);
      if (v.state === "present") present[kind] = rounded(v.confidence);
      else if (v.state === "weak") weak[kind] = rounded(v.confidence);
      else if (v.state === "not-detected") { notDetected.push(kind); if (finite(v.upperBound)) upperBound = v.upperBound; }
    }
    return { present, weak, notDetected, ...(notDetected.length ? { upperBound } : {}),
      epoch, ageSeconds: finite(epoch) ? view.time - epoch : null };
  }
  function bearingSiteCue(view, c, bodyPose = hooks.system?.bodyPose) {
    if (c.kind !== "bearing" || c.layer !== 0 || !view.publicRelicSites?.length || c.stale ||
        c.sweptClear || c.retiredAt != null || c.mergedInto || c.supersededBy || Targeting.expired(c, view.time)) return;
    const at = measurementEpoch(c), angle = c.bearing ?? c.angle;
    const x = c.receiverX ?? c.originX, y = c.receiverY ?? c.originY;
    if (![at, angle, x, y, c.deliveredAt, view.time, view.rules?.captureAltitude].every(finite) ||
        at > view.time || c.deliveredAt > view.time) return;
    const dx = Math.cos(angle), dy = Math.sin(angle), sites = [];
    for (const { bodyId } of view.publicRelicSites) {
      const body = view.bodies.find(b => b.id === bodyId);
      if (!body || !finite(body.radius)) continue;
      const p = at === view.time ? body : body.parentId && bodyPose?.(view.bodies, bodyId, at);
      if (!p || !finite(p.x) || !finite(p.y)) continue;
      const rx = p.x - x, ry = p.y - y, radius = body.radius + view.rules.captureAltitude;
      // A receiver inside the shell sees an intersection in every direction.
      if (rx * dx + ry * dy <= 0 || Math.hypot(rx, ry) <= radius) continue;
      const miss = Math.abs(rx * dy - ry * dx);
      if (miss <= radius) sites.push({ bodyId, centerMissKm: Math.round(miss) });
    }
    if (sites.length) return { siteRay: { at, sites, basis: "Ray crosses public capture zone; no range or occupancy inferred." } };
  }
  function contactRow(view, c) {
    const row = pick(c, ["id", "kind", "bodyId", "evidenceId", "layer", "epoch", "exposureAt", "receivedAt", "deliveredAt", "x", "y", "vx", "vy",
      "positionSigma", "velocitySigma", "covariance", "positionCovariance", "velocityCovariance",
      "provenance", "sourceId", "ownerId", "sensorSourceId", "hypotheses", "firstObservedAt", "lastObservedAt",
      "origin", "lineageOmitted", "details", "lastMerge", "resolvedWith", "evidenceAge", "stale", "status", "sweptClear"]);
    if (c.stale || c.sweptClear) row.pinnedBy = contactPins(view, c);
    const crossFix = projectedCrossFix(c);
    if (crossFix) {
      row.crossFix = crossFix;
      row.rangeQualification = passiveRangeQualification(view, c);
    }
    const historyCounts = Object.fromEntries(["lineage", "lineageOrigins", "aliases", "mergedFrom"].map(k => [k, c[k]?.length || 0]));
    // Empty history has nothing to page; keep ordinary summaries smaller than the raw contact.
    if (Object.values(historyCounts).some(Boolean)) {
      row.historyCounts = historyCounts; row.lineage = { kind: "contact", id: c.id, facet: "lineage" };
    }
    Object.assign(row, { age: contactAge(view, c), measurementEpoch: measurementEpoch(c) ?? null,
      stateEpoch: c.stateEpoch ?? c.epoch ?? null });
    if (c.kind === "bearing" || !finite(c.x) || !finite(c.y)) {
      Object.assign(row, bearingSiteCue(view, c));
      row.wedge = { origin: { x: c.receiverX ?? c.originX ?? c.x, y: c.receiverY ?? c.originY ?? c.y }, direction: c.bearing ?? c.angle,
        uncertainty: c.sigma ?? c.bearingSigma, range: null };
    }
    row.motion = contactMotion(c);
    if (c.bands && typeof c.bands === "object") row.bands = bandSummary(view, c.bands);
    row.evidence = { signalEnd: finite(c.signalEndedAt) ? c.signalEndedAt : null,
      status: finite(c.signalEndedAt) ? "ended-by-delivered-evidence" :
        finite(measurementEpoch(c)) ? measurementEpoch(c) < view.time ? "last-observed" : "observed-at-epoch" : "epoch-unknown" };
    if (c.weaponEvidence) row.weaponEvidence = { ...pick(c.weaponEvidence,
      ["designationEligible", "missing", "observations", "requiredObservations"]),
      firePermission: "not-implied" };
    if (finite(c.observations)) row.observations = c.observations;
    row.omitted = { ...(Array.isArray(c.observations) ? { observations: c.observations.length } : {}),
      ...(c.weaponEvidence ? { weaponEvidenceFields: Object.keys(c.weaponEvidence).filter(k =>
        !Object.hasOwn(row.weaponEvidence, k)).length } : {}) };
    if (!Object.keys(row.omitted).length) delete row.omitted;
    row.details = { kind: "contact", id: c.id, facet: "full" };
    return row;
  }
  const rounded = n => finite(n) ? Number(n.toPrecision(6)) : null;
  function publicGeometry(value, field = "") {
    if (typeof value === "number" && finite(value)) return ["x", "y", "radius", "orbitRadius", "aperture", "altitude", "period"].includes(field) ?
      Math.round(value) : ["vx", "vy", "speed"].includes(field) ? Number(value.toFixed(3)) :
        ["bearing", "heading", "angle", "arc", "entryBearing", "phase", "centre", "halfWidth"].includes(field) ? Number(value.toFixed(5)) :
          field === "mu" ? Number(value.toPrecision(6)) : value;
    if (Array.isArray(value)) return value.map(v => publicGeometry(v, field));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, publicGeometry(v, k)]));
  }
  function evidenceClocks(view, evidence) {
    const epoch = measurementEpoch(evidence);
    const deliveryEpoch = evidence.deliveredAt ?? evidence.provenance?.arrivedAt;
    return { measurementEpoch: finite(epoch) ? epoch : null,
      measurementAgeSeconds: finite(epoch) ? view.time - epoch : null,
      deliveryEpoch: finite(deliveryEpoch) ? deliveryEpoch : null,
      deliveryAgeSeconds: finite(deliveryEpoch) ? view.time - deliveryEpoch : null };
  }
  function hullNavigation(view, ship) {
    const radius = [ship.x, ship.y].every(finite) ? Math.hypot(ship.x, ship.y) : null;
    const scale = (view.source.layers || view.source.public?.layers || []).find(l => l.layer === ship.layer)?.scale ??
      (view.source.layerScales || view.source.public?.layerScales || view.rules.layerScales)?.[ship.layer];
    const boundary = (view.source.layers || view.source.public?.layers || []).find(l => l.layer === ship.layer)?.outerRadius ??
      (finite(scale) ? (view.rules.outerRadius ?? 4000000) * scale :
      ship.layer === 0 ? view.rules.outerRadius ?? 4000000 : null);
    const radialVelocity = radius > 0 && [ship.vx, ship.vy].every(finite) ? (ship.x * ship.vx + ship.y * ship.vy) / radius : null;
    const speed = [ship.vx, ship.vy].every(finite) ? Math.hypot(ship.vx, ship.vy) : null;
    const gates = (view.source.gateways || view.source.public?.gateways || []).filter(g => g.layer === ship.layer && [g.x, g.y].every(finite))
      .map(g => ({ id: g.id, distanceKm: radius !== null ? Math.hypot(g.x - ship.x, g.y - ship.y) : null }))
      .filter(g => finite(g.distanceKm)).sort((a, b) => a.distanceKm - b.distanceKm || a.id.localeCompare(b.id));
    const nearest = gates[0];
    const estimate = distance => !finite(distance) || !(speed > 0) ? "unknown" :
      distance / speed <= 600 ? "within-600s-cruise" : distance / speed <= 3600 ? "within-hour-cruise" : "multi-hour-cruise";
    const bodyId = active(ship).bodyId ?? view.source.scenario?.bodyId;
    const body = view.bodies.find(b => b.id === bodyId);
    const siteRelative = body && Commands.captureConditions(ship, body, view.rules);
    return { layer: ship.layer, velocityFrame: "barycentric-local",
      ...(siteRelative ? { siteRelative: pick(siteRelative, ["bodyId", "relativeVelocity", "relativeSpeed",
        "captureSpeedResidual", "velocityFrame", "bodyVelocity"]) } : {}),
      radiusKm: rounded(radius), boundaryKm: boundary, boundaryRatio: boundary > 0 ? rounded(radius / boundary) : null,
      boundary: boundary !== null && radius !== null ? radius > boundary ? "outside" : "inside" : "unknown",
      radialVelocityKmPerSecond: rounded(radialVelocity), radialMotion: radialVelocity === null ? "unknown" :
        radialVelocity > 0 ? "receding" : radialVelocity < 0 ? "closing" : "tangential",
      nearestGateway: nearest ? { ...nearest, distanceKm: rounded(nearest.distanceKm),
        cruiseSeconds: speed > 0 ? rounded(nearest.distanceKm / speed) : null, etaClass: estimate(nearest.distanceKm) } : null,
      relicRoutes: view.publicRelicSites.map(site => {
        const route = publicRoutes(view, ship, site.bodyId, { cruise: true }).routes[0];
        return { bodyId: site.bodyId, distanceKm: rounded(route?.distance),
          cruiseSeconds: rounded(route?.transitSeconds), etaClass: estimate(route?.distance) };
      }),
      estimateBasis: "Current-speed geometric cruise only, instant steering and gateways; not an ETA or a guidance forecast." };
  }
  function idleClock(ship, time) {
    const f = ship.flight || { mode: "coast" }, status = flightStatus(ship, time);
    if (!["coasting", "complete-coasting", "failed"].includes(status)) return null;
    const at = status === "complete-coasting" && f.mode === "burn" ? f.startedAt + f.duration :
      f.mode === "sequence" ? ship.flightProgress?.transitions?.at(-1)?.time ?? ship.flightProgress?.failure?.time : f.startedAt;
    return finite(at) ? at : null;
  }
  function siteCoverage(view, body) {
    if (!body) return { receivers: [], model: "unknown" };
    const receivers = view.own.filter(ship => ship.alive !== false && ship.layer === 0 &&
      ship.inventory?.some(m => m.type === "sensor" && m.hp > 0) && [ship.x, ship.y].every(finite) &&
      Math.hypot(ship.x - body.x, ship.y - body.y) <= nominalCoverage.radiusKm &&
      (ship.effectiveSensors || [ship.systems?.sensor]).some(sensor => sensor && sensor.mode !== "off" &&
        sensor.width >= 2 * Math.PI && (!sensor.schedule || sensor.schedule.duty > 0))).map(ship => ship.id);
    return { receivers, model: nominalCoverage.model };
  }
  const TWO_PI = 2 * Math.PI;
  // Pure bearing-union geometry. arcs: [{heading, width, moduleId?, shipId?}]; width ≥ 2π is a full circle.
  // Returns uncovered fraction, merged gaps (wraparound joined) and the minimum number of distinct
  // modules and hulls covering any bearing.
  function arcCoverage(arcs) {
    const norm = a => (a % TWO_PI + TWO_PI) % TWO_PI;
    const spans = (arcs || []).filter(a => finite(a?.width) && a.width > 0).map((a, i) => ({ module: a.moduleId ?? `arc-${i}`,
      hull: a.shipId ?? null, ...(a.width >= TWO_PI - 1e-9 ? { full: true } :
        { start: norm((a.heading ?? 0) - a.width / 2), end: norm((a.heading ?? 0) + a.width / 2) }) }));
    const cuts = [...new Set([0, TWO_PI, ...spans.filter(s => !s.full).flatMap(s => [s.start, s.end])])].sort((a, b) => a - b);
    const segments = [];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const from = cuts[i], to = cuts[i + 1], mid = (from + to) / 2;
      if (to - from < 1e-12) continue;
      const over = spans.filter(s => s.full || (s.start <= s.end ? mid >= s.start && mid <= s.end : mid >= s.start || mid <= s.end));
      segments.push({ from, to, modules: new Set(over.map(s => s.module)).size, hulls: new Set(over.map(s => s.hull)).size });
    }
    const gaps = [];
    for (const seg of segments.filter(s => !s.modules)) {
      const last = gaps.at(-1);
      if (last && Math.abs(last.to - seg.from) < 1e-12) last.to = seg.to; else gaps.push({ from: seg.from, to: seg.to });
    }
    if (gaps.length > 1 && gaps[0].from === 0 && gaps.at(-1).to === TWO_PI) {
      const first = gaps.shift(); gaps.at(-1).to = TWO_PI + first.to;
    }
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), r2 = n => Math.round(n * 100) / 100;
    const uncovered = gaps.reduce((n, g) => n + g.to - g.from, 0);
    return { uncoveredFraction: Math.min(1, uncovered / TWO_PI),
      gaps: gaps.sort((a, b) => (b.to - b.from) - (a.to - a.from)).map(g => g.to - g.from >= TWO_PI - 1e-9 ? [-Math.PI, Math.PI].map(r2) :
        [r2(wrap(g.from)), r2(wrap(g.to))]),
      minModules: segments.length ? Math.min(...segments.map(s => s.modules)) : 0,
      minHulls: segments.length ? Math.min(...segments.map(s => s.hulls)) : 0 };
  }
  function deliberatelyPointed(view, ship, aperture) {
    if (aperture.mode === "track") return !!aperture.cue && aperture.status !== "cue-not-on-receiver";
    if (aperture.mode !== "fixed" || !finite(aperture.heading)) return false;
    const module = ship.inventory.find(m => m.id === aperture.moduleId);
    const setting = ship.effectiveSensors?.find(s => s.id === aperture.groupId && s.moduleIds?.includes(module.id)) ??
      Commands.moduleSettings(ship, module);
    const id = setting.targetId ?? active(ship).bodyId;
    if (!id) return false;
    const target = view.bodies.find(b => b.id === id && (b.layer ?? 0) === (ship.layer ?? 0)) ??
      (setting.targetId ? canonicalContact(view, id, ship.id) : null);
    if (!target || (target.layer ?? 0) !== (ship.layer ?? 0)) return false;
    const bearing = target.kind === "bearing" ? target.bearing ?? target.angle :
      [target.x, target.y].every(finite) ? Math.atan2(target.y - ship.y, target.x - ship.x) : null;
    if (!finite(bearing)) return false;
    const delta = bearing - aperture.heading;
    return Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) <= Math.min(.05, aperture.width / 2);
  }
  function sensorControl(view, ship, aperture) {
    const module = ship.inventory.find(m => m.id === aperture.moduleId);
    const setting = ship.effectiveSensors?.find(g => g.moduleIds?.includes(module.id)) ?? Commands.moduleSettings(ship, module);
    const active = Targeting.withPinFallback(setting, view.time, "sensor");
    const focus = aperture.mode === "auto" && !active.targetId && !!aperture.cue && aperture.width < active.width;
    const writer = field => Commands.ownerLabel(Commands.moduleOwner(ship, module, field, null, view.time));
    return { shipId: ship.id, moduleId: module.id, mode: aperture.mode, status: aperture.status,
      widthRad: aperture.width, configuredWidthRad: setting.width, autoFocused: focus,
      widthWriter: writer(focus ? "focusWidth" : "width"),
      pointingWriter: writer(active.mode === "fixed" ? "heading" : active.targetId ? "targetId" : "mode"),
      ...(active.targetId && ["auto", "track"].includes(active.mode) && finite(active.pinExpiresAt) &&
        active.pinExpiresAt > view.time && { pinExpiresAt: active.pinExpiresAt }) };
  }
  function sensorControls(view, ship) {
    return sensorApertures(view, ship).map(aperture => sensorControl(view, ship, aperture));
  }
  // Own-state only. A fleet group is same-layer live own hulls single-linked within the nominal coverage radius.
  // Significant: two or more hulls, or a lone hull carrying cargo or a live capture/laser module.
  function sensorCoverage(view, { limit = 4, shipId } = {}) {
    const live = view.own.filter(s => s.alive !== false && s.inventory?.some(m => m.hp > 0) && [s.x, s.y].every(finite));
    const root = live.map((_, i) => i), find = i => root[i] === i ? i : root[i] = find(root[i]);
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++)
      if ((live[i].layer ?? 0) === (live[j].layer ?? 0) &&
        Math.hypot(live[i].x - live[j].x, live[i].y - live[j].y) <= nominalCoverage.radiusKm) root[find(i)] = find(j);
    const groups = new Map();
    live.forEach((ship, i) => { const k = find(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(ship); });
    const groupsToInspect = shipId === undefined ? [...groups.values()] : [...groups.values()].filter(members => members.some(s => s.id === shipId));
    const rows = groupsToInspect.map(members => {
      const significant = members.length >= 2 || members.some(s => s.cargoCount > 0 || s.carryingRelic ||
        s.inventory.some(m => m.hp > 0 && !m.payloadId && ["capture", "laser"].includes(m.type)));
      const apertures = members.flatMap(s => sensorApertures(view, s).filter(a => a.status !== "off").map(a => ({ ship: s, a })));
      const arcs = apertures.filter(({ a }) => a.status === "active" || a.status === "passive-only")
        .map(({ ship, a }) => ({ heading: a.heading ?? 0, width: a.width, moduleId: a.moduleId, shipId: ship.id }));
      const cover = arcCoverage(arcs);
      const pointed = apertures.length && apertures.every(({ ship, a }) => deliberatelyPointed(view, ship, a));
      const ids = members.map(s => s.id).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
      return { shipIds: ids.slice(0, 8), label: idList(ids, 3), ...(ids.length > 8 ? { omittedShips: ids.length - 8 } : {}), hulls: members.length,
        layer: members[0].layer ?? 0, significant, sensors: arcs.length, uncoveredFraction: Math.round(cover.uncoveredFraction * 100) / 100,
        gaps: cover.gaps.slice(0, 3), ...(cover.gaps.length > 3 ? { omittedGaps: cover.gaps.length - 3 } : {}),
        minModules: cover.minModules, minHulls: cover.minHulls, ...(pointed ? { deliberatelyPointed: true } : {}),
        sensorHulls: members.filter(s => s.inventory.some(m => m.type === "sensor" && m.hp > 0 && !m.payloadId)).map(s => s.id) };
    }).sort((a, b) => Number(b.significant) - Number(a.significant) || b.uncoveredFraction - a.uncoveredFraction ||
      a.shipIds[0].localeCompare(b.shipIds[0]));
    return { rows: rows.slice(0, limit), omitted: Math.max(0, rows.length - limit),
      rule: `Group: same-layer own hulls within ${nominalCoverage.radiusKm} km of each other; significant if 2+ hulls or cargo/capture/laser. Union of enabled sensor arcs; cued arcs at their current direction; off/duty-0 excluded; ignores range and body occlusion. Bearings ccw rad.` };
  }
  // Short recoveries kept when a byte budget forces the advisory awareness warnings down to one line.
  const advisoryRecovery = Object.freeze({ SENSOR_COVERAGE_GAP: "Optional: widen or turn a sensor arc onto the gap (patch.systems.sensor).",
    SENSOR_COVERAGE_BLIND: "No live sensor: join a sensor hull or accept the blind bearings.",
    RESERVE_REVIEW: "Assign a task, or hold with a purpose and review point.",
    CAPTAIN_BRIEFING_MISSING: "set_captain_orders({ships,snapshotId,briefing}); validate and seal.",
    LAYER2_PURPOSE_REVIEW: "Assign a task or hold:[{shipIds,purpose,reviewAfterSeconds}]." });
  const shortRecovery = w => advisoryRecovery[w.code === "SENSOR_COVERAGE_GAP" && /^No live sensor/.test(w.recovery || "") ? "SENSOR_COVERAGE_BLIND" : w.code];
  // Non-blocking must-see when a significant own group has uncovered approach bearings (≥2% of the circle).
  function sensorCoverageWarning(view, coverage = sensorCoverage(view, { limit: Infinity })) {
    // A sensorless group warns only when another own hull has a live sensor it could join; fleet-wide loss is HARDWARE_CAPABILITY_LOST.
    const anySensor = coverage.rows.some(r => r.sensorHulls.length) || coverage.omitted > 0;
    const open = coverage.rows.filter(r => r.significant && !(view.scope === "commander" && r.deliberatelyPointed) &&
      r.uncoveredFraction >= .02 && (r.sensorHulls.length || anySensor));
    if (!open.length) return null;
    const g = open[0], who = g.hulls === 1 ? `hull ${g.shipIds[0]}` : `${g.hulls} hulls ${g.label}`;
    const sensorShip = g.sensorHulls.map(id => view.own.find(s => s.id === id)).find(Boolean);
    const focused = sensorShip && sensorControls(view, sensorShip).find(a => a.autoFocused && a.status !== "off");
    const patch = "{systems:{sensor:{mode:'fixed',width:6.2832,active:false}}}";
    const recovery = !sensorShip ? "No live sensor in this group: join a sensor hull to it, or accept the blind bearings." :
      sensorShip.systems?.sensor?.groups?.length ? `Optional: on ${sensorShip.id} set one patch.systems.sensor.groups entry mode:'fixed',width:6.2832,active:false (passive watch); keep the others.` :
        view.scope === "commander" ? `Optional passive watch: draft_edit({snapshotId,shipId:${JSON.stringify(sensorShip.id)},patch:${patch}}); or turn another arc onto the gap.` :
          `Optional, within authority: stage_orders(${patch}).`;
    return { code: "SENSOR_COVERAGE_GAP", blocking: false, shipIds: g.shipIds,
      ...(focused && { autoFocus: focused }),
      [reviewSubjects]: open.flatMap(group => group.shipIds.flatMap(id =>
        Array.from({ length: Math.ceil(group.uncoveredFraction * 4) }, (_, level) => `${id}:${level}`))),
      message: `coverage gap: ${who} (L${g.layer}), ${Math.round(g.uncoveredFraction * 100)}% of bearings uncovered` +
        `${g.uncoveredFraction < 1 ? ` [${g.gaps.map(([a, b]) => `${a}..${b}`).join(", ")} rad ccw]` : ""}` +
        `${open.length > 1 ? `; ${open.length - 1} more group${open.length > 2 ? "s" : ""}` : ""}.`, recovery };
  }
  const captureStageOrder = ["coupling", "excavation", "contested", "approach", "travel", "flight-failed"];
  const captureStageRank = stage => {
    const rank = captureStageOrder.indexOf(stage);
    return rank < 0 ? captureStageOrder.length : rank;
  };
  // One status per public site so an untasked objective is obvious even when
  // ownTasks is trimmed: the most advanced own capture stage wins.
  function siteTasking(view, tasks, cargo, operations) {
    const capture = tasks.filter(t => operations.has(t)), support = tasks.filter(t => !operations.has(t));
    const stage = captureStageOrder.find(s => capture.some(t => t.stage === s)) ?? capture[0]?.stage ?? null;
    const status = stage === "excavation" ? "excavating" : stage === "travel" || stage === "approach" ? "en-route" :
      stage ?? (cargo.length ? "cargo-held" : support.length ? "support-only" : "none");
    const lead = capture.filter(t => t.stage === stage).sort((a, b) => (b.excavation ?? 0) - (a.excavation ?? 0))[0];
    const hulls = new Set(tasks.map(t => t.shipId)).size;
    return { status, ...(hulls ? { hulls } : {}),
      ...(["coupling", "excavating", "contested"].includes(status) && lead ? { progress: {
        excavation: [lead.excavation ?? null, operations.get(lead)?.requiredExcavation ?? view.rules.excavationDwell ?? 3600],
        coupling: [lead.coupling ?? null, operations.get(lead)?.requiredCoupling ?? view.rules.captureDwell ?? 300] } } : {}),
      ...(capture.some(t => t.notInCaptureGeometry) ? { notInCaptureGeometry: capture.filter(t => t.notInCaptureGeometry).length } : {}) };
  }
  // Skirmish-v2 securing clock from public starting work and this side's own extractor readings only:
  // site excavation is shared, so an own active/contested extractor reads it; opposing progress stays private.
  function securingProgress(view) {
    const src = view.source || {}, sc = src.scenario;
    if (!secureSkirmish(sc?.id) || !sc.bodyId) return null;
    const round = n => Math.round(n * 100) / 100;
    const dwell = view.rules.excavationDwell ?? 3600, coupling = view.rules.captureDwell ?? 300, now = view.time, limit = sc.timeLimit;
    const row = src.ownSiteReadings?.[sc.bodyId] || null, open = row?.contestSince !== null && row?.contestSince !== undefined;
    const contestSeconds = row ? Math.round(row.contestSeconds + (open ? Math.max(0, now - row.contestSince) : 0)) : 0;
    const reading = row && Number.isFinite(row.excavation) ? { at: round(row.at), siteExcavation: round(row.excavation), shipId: row.shipId } : null;
    const base = reading || { at: 0, siteExcavation: sc.excavationDone };
    const remaining = Math.max(0, dwell - base.siteExcavation) + coupling;
    // The defender knows its own coupling and pauses, so its clock is "own work continuing or resuming now";
    // the attacker's lower bound assumes unobserved defender work since its own reading.
    const defender = src.side === sc.defenderSide, work = defender ? ownSiteWork(view, sc.bodyId) : null;
    const earliest = defender ? round(now + Math.max(0, dwell - Math.max(base.siteExcavation, work.excavation ?? -Infinity)) +
      coupling - work.coupling) : base.siteExcavation >= dwell ? null : round((open ? now : base.at) + remaining);
    // Contest freezes shared excavation, so from contestSince the margin falls one second per second; each sample is
    // the same exact own-reading clock evaluated at contest start, this window's start and now.
    const windowStart = src.turnReport?.startTime;
    const trend = open && earliest !== null && finite(limit) ? [row.contestSince, ...(finite(windowStart) && windowStart > row.contestSince &&
      windowStart < now ? [windowStart] : []), now].map(t => [round(t), round(limit - t - remaining)]) : null;
    return { bodyId: sc.bodyId, publicStart: { siteExcavation: sc.excavationDone, remainingWork: sc.remainingSecureTime },
      latestOwnReading: reading, observedContestSeconds: contestSeconds, contestActive: open,
      ...(open ? { contestSince: round(row.contestSince) } : {}),
      conditionalEarliestSecureAt: earliest, timeLimit: limit,
      ...(earliest !== null && finite(limit) ? { beforeLimit: earliest <= limit, marginSeconds: round(limit - earliest) } : {}),
      ...(trend ? { marginTrend: { samples: trend, secondsPerContestedSecond: -1,
        ...(trend[0][1] > 0 && trend.at(-1)[1] <= 0 ? { crossedLimitAt: round(limit - remaining) } : {}),
        interference: { reason: "opposing-excavation-interference", since: round(row.contestSince),
          ownExtractorsReporting: row.contestShips.slice(0, 4), ...(row.contestShips.length > 4 ? { omittedExtractors: row.contestShips.length - 4 } : {}),
          observedContestSeconds: contestSeconds },
        meaning: "[t, margin s]: conditional margin from own delivered extractor readings; shared excavation is frozen while contested." } } : {}),
      basis: defender ? open ? "Own clock: if the contest ended now and own work resumed at once: remaining excavation plus fresh coupling." :
        `Own clock: remaining shared excavation plus ${work.coupling > 0 ? "remaining own coupling" : "a fresh coupling"} if own work ${["working", "coupling"].includes(work.state) ? "continues" : "resumed now"} without pause.` :
        earliest === null ? "Site excavation complete at the reading: defender coupling progress is private." :
        open ? "If contest ended now and defender resumed at once: remaining excavation plus fresh coupling." :
          reading ? "If defender worked without pause since the reading." : "Public start; if defender worked without pause since t=0." };
  }
  // Own extractor state at one site from own operations only (ship and module capture states).
  function ownSiteWork(view, bodyId) {
    const dwell = view.rules.excavationDwell ?? 3600, seen = new Set(), rows = [];
    for (const ship of view.own) if (ship.alive !== false)
      for (const op of [ship.extraction, ...(ship.inventory || []).map(m => m.captureState?.extraction)]) {
        if (!op || op.bodyId !== bodyId || seen.has(op)) continue;
        seen.add(op);
        const state = !op.active ? "paused" : op.blockedByOpposing || op.status === "contested" ? "contested" :
          op.excavation >= (op.requiredExcavation ?? dwell) ? "coupling" : "working";
        rows.push({ shipId: ship.id, state, excavation: op.excavation, coupling: state === "coupling" ? op.coupling || 0 : 0,
          since: finite(op.changedAt) ? op.changedAt : null, reason: op.reason ?? null });
      }
    const rank = { coupling: 4, working: 3, contested: 2, paused: 1 };
    rows.sort((a, b) => rank[b.state] - rank[a.state] || b.coupling - a.coupling || (b.since ?? -Infinity) - (a.since ?? -Infinity));
    const lead = rows[0];
    return { state: lead?.state ?? "not-on-site", shipId: lead?.shipId ?? null, since: lead?.since ?? null, reason: lead?.reason ?? null,
      excavation: rows.length ? Math.max(...rows.map(r => r.excavation).filter(finite)) : null, coupling: lead?.coupling ?? 0,
      extractors: rows.length };
  }
  const planningWindow = view => view.source.commandLimits?.defaultDuration ?? view.source.commandLimits?.maxDuration ?? 60;
  function objectiveEligibility(view, bodyId, deadline, context = {}) {
    const body = view.bodies.find(b => b.id === bodyId);
    const candidates = view.own.filter(s => {
      const slots = captureSlots(view, s);
      return s.alive !== false && slots.free !== 0 &&
        (slots.capacity > 0 || slots.hardware?.some(m => !finite(m.hp)));
    });
    const rows = candidates.map(ship => {
      const geometry = body && Commands.captureConditions(ship, body, view.rules);
      const eligible = (ship.layer ?? 0) === 0 && geometry?.geometryMet === true;
      const travel = eligible ? 0 : publicRoutes(view, ship, bodyId).routes[0]?.transitSeconds;
      const guided = context.guidedReadiness?.find(r => r.shipId === ship.id && r.bodyId === bodyId);
      return { shipId: ship.id, eligibleNow: eligible, estimatedAt: finite(travel) ? view.time + travel : null,
        estimateKind: eligible ? "current-own-geometry" : poweredLimits(view, ship) ?
          "non-guided-accel-brake; not readiness" : "non-guided-current-speed; not readiness",
        guided: guided ? { eligibleAt: guided.eligibleAt, forecastAt: guided.forecastAt,
          snapshotId: guided.snapshotId, currentDraft: guided.snapshotId === snapshot(view) && guided.draftHash === context.draft?.hash,
          basis: "Saved integrated draft forecast; stale snapshots/drafts are historical, not current arrival predictions." } :
          null,
        captureAvailability: captureSlots(view, ship).status };
    }).sort((a, b) => (a.estimatedAt ?? Infinity) - (b.estimatedAt ?? Infinity));
    const at = rows[0]?.estimatedAt ?? null;
    return { captureHulls: candidates.length, earliestEstimatedAt: at,
      ...(candidates.length ? { estimateKind: "non-guided-reference" } : {}),
      gapSeconds: finite(at) && finite(deadline) ? deadline - at : null,
      status: !candidates.length ? "infeasible-no-capture-hardware" : rows[0]?.captureAvailability !== "known" ? "capture-availability-unknown" :
        rows[0]?.eligibleNow ? "geometry-ready-task-required" :
        !finite(at) ? "eligibility-unforecast" : finite(deadline) && at >= deadline ? "estimate-misses-lower-bound" : "estimate-before-lower-bound",
      rows: rows.slice(0, 3), omittedHulls: Math.max(0, rows.length - 3),
      basis: "Per row: current geometry or non-guided transit reference; no gravity, clearance or survival assessment." };
  }
  // Must-see objective clock: the exact public win rule plus this side's own securing forecast, never hidden opposing progress.
  function objectiveClock(view, context = {}) {
    const src = view.source || {}, sc = src.scenario, now = view.time, r = n => Math.round(n * 100) / 100;
    const t = n => `t=${r(n)}`, s = n => `${r(n)} s`;
    const threshold = 2 * planningWindow(view);
    if (secureSkirmish(sc?.id) && sc.bodyId) {
      const p = securingProgress(view), limit = sc.timeLimit, dwell = view.rules.excavationDwell ?? 3600, couplingDwell = view.rules.captureDwell ?? 300;
      const altitude = view.rules.captureAltitude ?? 160, speed = view.rules.captureSpeed ?? 8;
      const inspect = { tool: "inspect", kind: "board", id: sc.bodyId, facet: "full" };
      if (src.side === sc.defenderSide) {
        const work = ownSiteWork(view, sc.bodyId), reading = p.latestOwnReading;
        const known = Math.max(sc.excavationDone ?? 0, reading?.siteExcavation ?? 0, work.excavation ?? 0);
        const excavationRemaining = r(Math.max(0, dwell - known)), couplingRemaining = r(couplingDwell - work.coupling);
        const progressing = ["working", "coupling"].includes(work.state), earliest = r(now + excavationRemaining + couplingRemaining);
        const slack = r(limit - earliest);
        // Without a live own extractor, opposing work could advance shared excavation unseen; "impossible" must hold anyway.
        const unseen = progressing || work.state === "contested" ? 0 : Math.max(0, now - (reading?.at ?? 0));
        const impossible = now + Math.max(0, excavationRemaining - unseen) + couplingRemaining > limit;
        const level = impossible ? "impossible" : slack < threshold ? "low" : "ok";
        const travel = progressing || work.state === "contested" ? null : (() => {
          const values = view.own.filter(x => x.alive !== false).flatMap(x => captureTimelines(view, x))
            .filter(row => row.targetId === sc.bodyId && finite(row.travel)).map(row => row.travel);
          return values.length ? r(Math.min(...values)) : null;
        })();
        const workText = work.state === "contested" ? `work frozen since ${t(p.contestSince ?? work.since ?? now)} by contest (own extractor ${work.shipId} reports opposing interference)` :
          work.state === "paused" ? `own extractor ${work.shipId} paused${finite(work.since) ? ` since ${t(work.since)}` : ""} (${work.reason ?? "outside operating conditions"}); a pause restarts coupling` :
            work.state === "not-on-site" ? `no own extractor at the site${finite(travel) ? ` (travel estimate ${s(travel)})` : ""}` :
              `own ${work.state === "coupling" ? "coupling" : "excavation"} progressing on ${work.shipId}; any pause or contest restarts coupling`;
        const latestResumeAt = progressing || limit - excavationRemaining - couplingDwell < now ? null : r(limit - excavationRemaining - couplingDwell);
        const line = `WIN: secure ${sc.bodyId} by ${t(limit)} (shared excavation, then ${s(couplingDwell)} unbroken coupling; done at the limit counts) ` +
          `keeping capture hardware and a drive operational, or leave the opposing fleet without operational drives. OWN: ${s(excavationRemaining)} excavation + ${s(couplingRemaining)} coupling left; ${workText}; ` +
          `${progressing ? "secure at" : "if resumed now secure at"} ${t(earliest)} → slack ${s(slack)}${latestResumeAt !== null ? ` (resume by ${t(latestResumeAt)})` : ""}` +
          (level === "impossible" ? "; securing impossible before the limit." : ".");
        return { scenario: sc.id, role: "defender", level, line, bodyId: sc.bodyId, timeLimit: limit,
          publicWork: { excavationSeconds: Math.max(0, dwell - (sc.excavationDone ?? 0)), couplingSeconds: couplingDwell },
          captureEligibility: objectiveEligibility(view, sc.bodyId, earliest, context),
          opposingDenialEligibility: "Unknown; opposing routes and capability are private.",
          ownWork: { state: work.state, ...(work.shipId ? { shipId: work.shipId } : {}),
            ...(work.state === "contested" ? { frozenSince: r(p.contestSince ?? work.since ?? now) } : finite(work.since) ? { since: r(work.since) } : {}) },
          excavationRemaining, couplingRemaining, earliestIfResumedNow: earliest, slackSeconds: slack,
          ...(latestResumeAt !== null ? { latestResumeAt } : {}), ...(finite(travel) ? { travelEstimateSeconds: travel } : {}),
          warnThresholdSeconds: threshold, inspect };
      }
      const reading = p.latestOwnReading, complete = (reading?.siteExcavation ?? sc.excavationDone) >= dwell;
      const excavationRemaining = r(Math.max(0, dwell - (reading?.siteExcavation ?? sc.excavationDone)));
      const bound = p.conditionalEarliestSecureAt, holdPast = p.contestActive ? r(limit - excavationRemaining - couplingDwell) : null;
      const deadlineAssured = !complete && bound > limit;
      let level = complete ? p.contestActive ? "ok" : "risk" : deadlineAssured ? "denial-assured" :
        !p.contestActive && bound - now < threshold ? "risk" : "ok";
      const eligibility = objectiveEligibility(view, sc.bodyId, complete ? null : bound, context);
      if (!p.contestActive && !deadlineAssured &&
          ["infeasible-no-capture-hardware", "estimate-misses-lower-bound"].includes(eligibility.status)) level = "risk";
      const need = complete ? `site excavation complete at ${reading ? `own reading ${t(reading.at)}` : "public start"}; defender coupling is private, so securing could complete at any time` :
        `≥${s(excavationRemaining)} excavation + ${s(couplingDwell)} unbroken coupling (public rules${reading ? ` + own reading ${t(reading.at)}` : " + public start"}); ` +
        (p.contestActive ? `own extractor contests since ${t(p.contestSince)} (unfinished excavation frozen); earliest defender securing ≥ ${t(bound)} if contest ended now` +
          (holdPast < now ? "; securing before the limit is already impossible" : `; holding contest past ${t(holdPast)} makes securing before the limit impossible`) :
          `earliest defender securing ≥ ${t(bound)}${bound > limit ? " (after the limit)" : ""}`);
      const denial = deadlineAssured ? "securing lower bound exceeds the time limit; capture eligibility is informational only" :
        !eligibility.captureHulls ? "capture denial infeasible: no live empty own capture module; mobility alone cannot contest" :
        eligibility.earliestEstimatedAt === null ? "own capture eligibility unknown; preview the complete route" :
          `own earliest geometry ${eligibility.rows[0].eligibleNow ? "now" : `estimate ${t(eligibility.earliestEstimatedAt)} (not a guidance forecast)`}` +
          (eligibility.gapSeconds !== null ? `; gap ${s(eligibility.gapSeconds)} before the securing lower bound` : "") +
          "; activate capture in eligible geometry before securing; only unfinished excavation can be frozen";
      const line = `WIN: deny securing until ${t(limit)}, remove all opposing capture modules or all opposing drive modules from play, or extract first; ` +
        `keep a live drive (attacker immobility loses). DEFENDER NEEDS: ${need}. OWN DENIAL: ${denial}.`;
      return { scenario: sc.id, role: "attacker", level, line, bodyId: sc.bodyId, timeLimit: limit,
        publicWork: { excavationSeconds: Math.max(0, dwell - (sc.excavationDone ?? 0)), couplingSeconds: couplingDwell },
        captureEligibility: eligibility,
        defenderLowerBound: complete ? null : bound, ownContest: !!p.contestActive,
        ...(p.contestActive ? { contestSince: p.contestSince, ...(holdPast !== null ? { holdContestPast: holdPast } : {}) } : {}),
        basis: "Public rules and own extractor readings only; defender position, progress, pauses and coupling are never inferred.",
        warnThresholdSeconds: threshold, inspect, captureGeometry: { altitudeKm: altitude, speedResidualKmPerS: speed } };
    }
    const objectives = src.objectives;
    if (!objectives?.target || !src.side) return null;
    const other = src.side === "a" ? "b" : "a", limit = src.timeLimit ?? src.clock?.simulatedTimeLimit ?? null;
    const etas = view.own.filter(x => x.alive !== false).flatMap(x => captureTimelines(view, x)).map(row => row.eta).filter(finite);
    const earliest = etas.length ? r(Math.min(...etas)) : null;
    const line = `WIN: first to extract ${objectives.target} of ${objectives.total} relics` +
      (finite(limit) ? `; at ${t(limit)}: more extractions, then more destroyed enemy materiel (purchase points, warheads 0), else draw` : "") +
      `. SCORE own ${objectives.score?.[src.side] ?? 0}, opposing ${objectives.score?.[other] ?? 0}` +
      (finite(limit) ? `; ${s(Math.max(0, limit - now))} left` : "; no time limit") +
      (earliest !== null ? `; own earliest extraction estimate ${t(earliest)} (conditional radial departure, not an order or forecast)` : "") + ".";
    return { scenario: "relic-run", level: "info", line, ...(finite(limit) ? { timeLimit: limit } : {}),
      ...(earliest !== null ? { ownEarliestExtractionEstimate: earliest } : {}) };
  }
  // Escalation for the objective clock: concrete public-rule recoveries, never a mandated tactic.
  function objectiveWarning(view, clock) {
    if (!clock || !["impossible", "low", "risk"].includes(clock.level)) return null;
    const r = n => Math.round(n * 100) / 100, effective = id => `inspect({kind:'officers',id:'${id}',facet:'effective-orders'})`;
    if (clock.role === "defender") {
      const work = clock.ownWork, approach = `draft_edit patch:{flightPreset:{kind:'capture-approach',bodyId:'${clock.bodyId}'}}`;
      const drives = "destroying every attacker drive needs fresh delivered ranged tracks (inspect ship facet:engagement)";
      const immobility = `Attacker immobility also wins: ${drives}.`;
      const recovery = work.state === "contested" ? `Excavation stays frozen while an opposing eligible extractor is active here; it resumes only when no opposing extractor remains eligible. ` +
        `An opposing extractor must hold altitude ≤${view.rules.captureAltitude ?? 160} km at ${clock.bodyId}: inspect board ${clock.bodyId} facet:full for delivered contacts there. ${immobility}` :
        work.state === "paused" ? `Restore capture geometry on ${work.shipId} (altitude above the surface and ≤${view.rules.captureAltitude ?? 160} km, speed residual ≤${view.rules.captureSpeed ?? 8} km/s) or ${approach}; ` +
          `${(() => { const hull = view.own.find(s => s.id === work.shipId); return hull ? pauseOwners(hull) : ""; })()}${effective(work.shipId)} shows the unified task, owners, restoration clocks and last captain action. ${immobility}` :
          work.state === "not-on-site" ? `No own extractor is working at ${clock.bodyId}: ${approach}, then capture. ${immobility}` :
            `Work is progressing; any pause or contest longer than the slack, or any coupling break, forfeits securing before the limit. ${immobility}`;
      return clock.level === "impossible" ? { code: "SECURING_IMPOSSIBLE", bodyId: clock.bodyId,
        message: `Securing cannot finish by t=${clock.timeLimit}: even resuming now completes at t=${clock.earliestIfResumedNow} (slack ${clock.slackSeconds} s).`,
        recovery: `Remaining defender win path: attacker immobility; ${drives}.`, inspect: clock.inspect } :
        { code: "SECURING_SLACK_LOW", bodyId: clock.bodyId,
          message: `Securing slack ${clock.slackSeconds} s is under ${clock.warnThresholdSeconds} s (two planning windows): own work ${work.state}` +
            `${work.frozenSince !== undefined ? ` (frozen since t=${work.frozenSince})` : ""}${clock.latestResumeAt !== undefined ? `; resume by t=${clock.latestResumeAt}` : ""}.`,
          recovery, inspect: clock.inspect };
    }
    if (clock.role === "attacker") return { code: "DEFENDER_SECURING_POSSIBLE", bodyId: clock.bodyId,
      message: (clock.defenderLowerBound === null ? "Site excavation is complete: defender coupling is private and securing could complete at any time." :
        `Defender could secure as early as t=${r(clock.defenderLowerBound)} (limit t=${clock.timeLimit}); no own extractor reports interference.`) +
        (clock.captureEligibility.status === "infeasible-no-capture-hardware" ? " CAPTURE DENIAL UNAVAILABLE: no operational empty own capture module." :
          clock.captureEligibility.gapSeconds < 0 ? ` Own capture-eligibility estimate is ${Math.abs(clock.captureEligibility.gapSeconds)}s after that lower bound (not an impossibility proof).` : ""),
      recovery: `Public game paths: remove all opposing capture modules or all opposing drive modules from play${clock.defenderLowerBound === null ? "" :
        `, or contest with an own eligible extractor at ${clock.bodyId} (altitude ≤${clock.captureGeometry.altitudeKm} km, speed residual ≤${clock.captureGeometry.speedResidualKmPerS} km/s); contest freezes only unfinished excavation`}.`,
      inspect: clock.inspect };
    return null;
  }
  function siteDeparture(view, ship, legs, forecast, loaded = false) {
    const program = ship.captain?.program;
    const departureWatch = program?.responses?.find(r => r.when === "cargo-acquired" &&
      (r.pickupEscape?.allowFlightChange === true || r.orders?.flight?.mode && r.orders.flight.mode !== "capture"))?.id ?? null;
    const escapeOrdered = legs.some(f => f?.mode === "escape");
    const status = flightStatus(ship, view.time);
    const remaining = Commands.remainingExecutableLegs(ship, view.time);
    const escapeStatus = ctx.plannedDeparture(view, ship, remaining) ??
      (["failed", "stale", "invalid", "stalled"].includes(status) && escapeOrdered ? status :
        loaded && Commands.outboundCoastOrders(ship, view.time) ? "outward-coast" : "no-escape-order");
    return { departureWatch, ...(loaded || escapeOrdered || forecast ? { escapeStatus,
      escapeCrossingAt: forecast?.escapeCrossingAt ?? null,
      ...(forecast ? { escapeCrossingBasis: "conditional draft forecast" } : {}) } : {}) };
  }
  function siteRow(view, site, departureForecasts = new Map()) {
    const body = view.bodies.find(b => b.id === site.bodyId), tasks = [], losses = [], cargo = [], operations = new Map();
    const departures = new Map();
    for (const ship of view.own) {
      const assignments = captureTasks(ship).filter(t => t.flight.bodyId === site.bodyId);
      if (ship.alive !== false) {
        const current = active(ship);
        const flights = ship.flight?.mode === "sequence" ? ship.flight.legs.slice(ship.flightProgress?.index || 0) : [ship.flight];
        departures.set(ship.id, { ship, flights });
        const supportAtSite = f => f?.bodyId === site.bodyId && f.mode !== "capture";
        const remaining = Commands.remainingExecutableLegs(ship, view.time, true);
        const support = supportAtSite(current) ? current : remaining.find(supportAtSite);
        const candidates = assignments.map(task => {
          const operation = task.operation, ongoing = task.moduleTask || current.mode === "capture" && current.bodyId === site.bodyId;
          const stage = !task.moduleTask && (ship.flightProgress?.status === "failed" ||
            !ongoing && !remaining.includes(task.flight)) ? "flight-failed" : !ongoing ? "travel" :
            operation?.status === "contested" ? "contested" : operation?.active ?
              operation.excavation >= (operation.requiredExcavation ?? view.rules.excavationDwell ?? 3600) ? "coupling" : "excavation" :
              operation?.status ?? "approach";
          return { task, operation, stage };
        }).sort((a, b) => captureStageRank(a.stage) - captureStageRank(b.stage) ||
          (b.operation?.coupling || 0) - (a.operation?.coupling || 0) ||
          (b.operation?.excavation || 0) - (a.operation?.excavation || 0));
        if (candidates.length) {
          const { task, operation, stage } = candidates[0];
          const moduleIds = [...new Set(assignments.map(t => t.flight.moduleId).filter(Boolean))];
          const ready = operation?.active ? null : captureReadiness(view, ship, task.flight);
          const row = { shipId: ship.id, ...(support ? { mission: support.mode } : {}), stage,
            ...(task.flight.moduleId ? { moduleId: task.flight.moduleId } : {}),
            ...(moduleIds.length > 1 ? { moduleIds } : {}),
            ...(operation ? { excavation: rounded(operation.excavation), coupling: rounded(operation.coupling) } : {}),
            ...(ready ? { notInCaptureGeometry: ready } : {}),
            ...siteDeparture(view, ship, flights, departureForecasts.get(ship.id)) };
          tasks.push(row); operations.set(row, operation);
        } else if (support) tasks.push({ shipId: ship.id, mission: support.mode,
          stage: support === current ? support.mode : "travel" });
      }
      const nearSite = body && ship.layer === 0 && [ship.x, ship.y].every(finite) &&
        Math.hypot(ship.x - body.x, ship.y - body.y) <= nominalCoverage.radiusKm;
      const siteAssigned = assignments.length || ship.extraction?.bodyId === site.bodyId || nearSite;
      if (siteAssigned && (ship.alive === false || ship.inventory?.some(m => m.hp <= 0))) losses.push({
        shipId: ship.id, destroyed: ship.alive === false, modulesLost: ship.inventory?.filter(m => m.hp <= 0).length ?? null,
        basis: nearSite ? "Own hardware at last reported pose near public body." : "Own site assignment/operation; loss location not necessarily the body." });
    }
    for (const c of view.relic.ownCargo || []) {
      const secured = view.relic.securedSites?.[site.bodyId];
      const receipt = view.own.flatMap(s => s.captureReceipts || []).find(r => r.moduleId === c.moduleId && r.bodyId === site.bodyId);
      if (c.bodyId !== site.bodyId && c.originBodyId !== site.bodyId && secured?.moduleId !== c.moduleId && !receipt) continue;
      const carrier = view.own.find(s => s.inventory?.some(m => m.id === c.moduleId));
      const departure = departures.get(carrier?.id);
      if (departure) cargo.push({ shipId: carrier.id, moduleId: c.moduleId,
        ...siteDeparture(view, carrier, departure.flights, departureForecasts.get(carrier.id), true) });
    }
    tasks.sort((a, b) => Number(operations.has(b)) - Number(operations.has(a)) ||
      captureStageRank(a.stage) - captureStageRank(b.stage));
    // Bearings never acquire a range by association with a public starting site.
    const enemy = body ? fleetPicture(view).rows.filter(g => g.status === "current").map(g =>
      ({ ...g.representative, fleetId: g.id, receiverHypotheses: g.receiverHypotheses })).filter(c => c.layer === 0 && hasRangedPosition(c)).map(c => {
        const age = finite(c.epoch) && [c.vx, c.vy].every(finite) ? view.time - c.epoch : 0;
        return { c, range: Math.hypot(c.x + (c.vx || 0) * age - body.x, c.y + (c.vy || 0) * age - body.y) };
      }).filter(r => r.range <= nominalCoverage.radiusKm).sort((a, b) => a.range - b.range).map(({ c, range }) => ({
        contactId: c.fleetId, receiverHypotheses: c.receiverHypotheses, rangeKm: rounded(range),
        positionSigmaKm: c.positionSigma ?? null, ...evidenceClocks(view, c),
        basis: "Delivered ranged hypothesis, constant-velocity extrapolation; not physical opponent count or capture capability." })) : [];
    const ownResult = view.relic.securedSites?.[site.bodyId] || view.relic.localSites?.[site.bodyId];
    const evidence = [...(view.relic.operations || []).filter(o => o.bodyId === site.bodyId), ...enemy];
    const measured = evidence.map(e => e.measurementEpoch ?? e.provenance?.observedAt ?? e.exposureAt ?? e.epoch).filter(finite);
    return { bodyId: site.bodyId, name: body?.name ?? site.name ?? site.bodyId, ownTasking: siteTasking(view, tasks, cargo, operations),
      ownTasks: tasks, ownCargo: cargo, ownLosses: losses,
      ownResult: ownResult?.status ?? (view.relic.securedSites?.[site.bodyId] ? "secured" : null),
      occupancy: "unknown", enemyEvidence: enemy, enemyEvidenceCount: enemy.length,
      historicalEvidence: { ...pick(fleetPicture(view).counts, ["aging", "stale", "unknown"]),
        scope: "fleet reports; historical CV positions are not current threats", inspect: { kind: "contact", facet: "history" } },
      lastMeasurementEpoch: measured.length ? Math.max(...measured) : null, coverage: siteCoverage(view, body),
      inspect: { kind: "board", id: site.bodyId, facet: "full" } };
  }
  function boardHulls(view, context = {}) {
    return view.own.map(ship => {
      const history = context.current?.ships?.find(s => s.id === ship.id)?.state;
      const status = ship.alive === false ? "destroyed" : ship.flightProgress?.status === "failed" ? "failed" : ship.cargoCount > 0 ? "cargo" :
        captureTasks(ship).some(t => !t.loaded) ? "tasked" :
          Commands.taskSummary(ship, view.time, view).task === "idle-coast" ? "coasting" : "tasked";
      const since = history?.coastingSince ?? idleClock(ship, view.time);
      const nav = hullNavigation(view, ship), orderChangedAt = history?.orderChangedAt ?? null;
      const attention = captainAttention(ship, view);
      return { shipId: ship.id, status, ...nav,
        ...(status === "coasting" ? { cue: since === null ? "coasting, no task; start unknown" : `coasting, no task since t=${since}`,
          noTaskSinceEpoch: since, idleSeconds: since === null ? null : view.time - since } : {}),
        lastOrderChangeEpoch: orderChangedAt, orderAgeSeconds: orderChangedAt === null ? null : view.time - orderChangedAt,
        flightProgramSinceEpoch: ship.flight?.startedAt ?? null,
        flightProgramAgeSeconds: finite(ship.flight?.startedAt) ? view.time - ship.flight.startedAt : null,
        attention: ship.alive === false ? [] : [nav.boundary === "outside" ? "outside-boundary" : null,
          driftingOrder(view, ship) || status === "coasting" && nav.radialMotion === "receding" ? "coasting-away" : null,
          status === "failed" ? "flight-failed" : null, attention ? "officer-attention" : null,
          ...captureAttention(view, ship).map(a => `capture-${a.reason}`)].filter(Boolean),
        ...(ship.flightProgress?.failure ? { failure: failureCue(ship.flightProgress.failure) } : {}),
        ...(attention ? { officerAttention: failureCue(attention) } : {}),
        ...(driftingOrder(view, ship) ? { navigationWarning: driftingOrder(view, ship) } : {}),
        inspect: { kind: "ship", id: ship.id } };
    });
  }
  Object.assign(ctx, combatApi, situationApi, inspectApi, routesApi, {
    actionable, active, advisoryRecovery, ageState, arcContacts, assemblyBudget, basicRules, boardHulls, bubbleBrief,
    bytes, candidates, canonicalContact, captain, captureAttention, captureBlockageWarning, captureGoal, captureSlots,
    captureTimelines, cargoBrief, cargoIntelligence, cargoMargins, changeDigest, changes, clone, combatEffectivenessWarnings, commander, commanderBrief,
    conditions, contactAge, contactLookup, contactMeasurementFacts, contactPins, contactProximity, contactRow, contactState,
    currentBubbleCaptureReport, decisionCaptureRows, driftWarnings, driftingOrder, effectiveDeceivers, endRules, error, eventFilterFields,
    parseReference: Targeting.parseReference, referenceDetails: Targeting.referenceDetails, referenceAddress: Targeting.address,
    eventGroups, eventRecords, eventTimeLabel, squadronBlockEventTypes, squadronBlockNotices,
    evidenceWhileFiringScope, experimentFacts, facetAliases, facetError, facets, failureCue,
    filteredEvents, finite, fireEvidenceWarnings, fireLedgerSummary, fireRemedies, fixedArcMeaning, fixedArcWarnings,
    fixedArcs, fixes, fleetContactRow, fleetPicture, flightFeasibility, flightStatus, formationBrief, friendlyOcclusion,
    geometry, groupedEvents, groupedEvidenceMeaning, hasRangedPosition, hitConfirmation, holdStatus, hullCrisis, idleHulls, idleOutbound,
    interruptBrief, kindFacets, kinds, laserIntents, laserTargeting, lineOfFireReasons, matchesContact,
    bearingSiteCue, measurementChannel, measurementEpoch, minimumCommanderWindow, mission, noEffectiveOrders, nominalCoverage,
    objectiveClock, objectiveWarning, orderLifecycle, originalContacts, passOf, pick, planningQuestion, planningWindow,
    projectedCrossFix, publicGeometry, publicRoutes, receiverFacets, receiverKinds, receiverFormationBrief, receiverHoldsContact, rejectionFamily,
    rejectionHints, rejectionSummary, reserveReviewWarning, resolveReceiverContact, resources, rounded,
    sectorObstruction, sectorObstructionSummary, secureSkirmish, securingProgress, semanticSnapshot, sensorControl, sensorCoverage,
    sensorCoverageWarning, shieldCounterNote, shieldSeenDuringFire, shieldUrgency, shortRecovery, siteRow, snapshot,
    staleFireSeconds, stationCaptureStatus, surfaceOverrides, surveyRow, tacticsBrief, targetEffectMeaning,
    targetShieldSignal, topics, topologyRules, trackEvidenceReasons, trackPicture, trackPictureGroups, trackPictureRow,
  });
  return {
    commander, captain, patternKit, captainOwnState, publicGeometry, snapshot, situation, inspect,
    commanderInspectSchema, resolveReceiverDesignations, mission, geometry, publicRoutes, routeAssumptions,
    captureTasks, captureTimelines, timelineAssumptions, captureAttention, captureReadiness, captureBlockages, cargoIntelligence,
    rules, briefing, basicRules, commanderBrief, gameFraming, incomingPayloadWarning, kinds, facets, kindFacets,
    receiverFacets, receiverKinds, topics, commitmentLedger, savedPreviewStatus,
    jammingSummary, jammingWarnings, receiverNoiseDiagnostic, receiverNoiseWarning, sensorTrustAnomalies, hardwareCapabilityWarning,
    payloadApproach, payloadEmissionSummary,
    agentEvidence, compactAgentObservation, compactAgentPreview, receiverPreview, coordinationSummary,
    previewSummary, previewComparison, rescueReadiness, terminalReadiness, resolveReceiverContact, contactLookup,
    bearingRangeDiagnosis, rankFireReasons, trackEvidenceReasons, semanticSnapshot, changes, conditions, resources,
    eventGroups, assemblyBudget, flightFeasibility, savedManeuvers, shieldUrgency, experimentFacts, hullCrisis,
    hullDecisionReport,
    situationBoard, strategicOverview, compactOverview, hullNavigation, decisionReview, validationSummary, planHazards, payloadHypotheses,
    passiveRangeQualification, compactSealReview, defenceSummary, reflexWarnings, defenceWarnings,
    updatePlanningMemory, planningQuestion, orderLifecycle, nominalCoverage, fleetContacts, contactAge, contactPins,
    captainBriefings,
    laserIntents, fireGateView, routeExposure, strikeDefensiveExposure, routeSafety, routeThreatSummary,
    bearingSiteCue, trackPicture, stationCaptureStatus, unsealedDecision,
    orderStatus, situationSummary, outcomeSummary, ownStrikeExecution, isStrikeExecutionReceipt,
    activeStrikeSlotReview, decisionSituation, decisionBriefing, decisionTurnBrief, materialReview,
    firstPlanningGaps, compactCommitment, previewObjective, officerFailureDecision,
    fireControl, engagementMatrix, programPolicy, programSummary, captainPolicyCard, planSummary,
    fireEvidenceWarnings, fixedArcWarnings, shieldFireWarnings, shieldCoverage, shieldCoverageWarnings,
    shieldTimeline, shieldTimelineWarnings, ownDamageSummary, lossesSinceBoundary, underFireWithoutRange,
    rolloutExplanation, eventFilterFields,
    driftWarnings, driftingOrder, effectiveSchedules, guidanceWarnings, sectorObstruction,
    sectorObstructionSummary,
    bearingAcquisition, strikeRefreshAcquisition, strikeTerminalRefresh, patternOccupiedHulls,
    combatEffectivenessWarnings, sensorCueDiagnostics, arcCoverage, sensorCoverage, sensorCoverageWarning, sensorControls,
    reserveReview, holdStatus, siteObjectiveGone, staleTasks, reserveReviewWarning,
  };
  }
  let wiredInstance = null;
  function bindWiredPlayState(instance) {
    if (!instance || typeof instance !== "object") throw new TypeError("bindWiredPlayState requires a PlayState instance.");
    wiredInstance = instance;
    return instance;
  }
  function wiredPlayState() {
    if (!wiredInstance) {
      throw Object.assign(
        new Error("PlayState has not been wired by system-model.js."),
        { code: "PLAY_STATE_UNBOUND" },
      );
    }
    return wiredInstance;
  }
  const pure = createPlayState();
  return { ...pure, createPlayState, bindWiredPlayState, wiredPlayState };
});
