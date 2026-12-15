"use strict";
const WakeRules = require("./wake-rules.js");
// Flight/command validation, contact resolution, planning projection, and command application. Extracted from system-core.js.
function create(ctx, shared, Squadrons) {
  const {
    Bubbles, Combat, Commands, ContactTargeting, FUSE_POLICY, Fleet, Formation, Game, INTERRUPTS,
    Intercept, LocalFleet, MissionLedger, PatternInstances, PatternLinks, Physical, RULES, SENSOR,
    Space, SurfaceAvoidance, WatchBudget, acceleration, authoredFlight, bodyPose, clone,
    continuingGuidance, devFlags, formatScalar, planningSideByWorld,
    mass, modelBody, moduleCount, quoteText, sameStringList,
  } = shared;
function validateFlight(w, side, ship, flight, path = "flight", legIndex = null, continuation, squadronCue) {
  const RULES = ctx.rulesFor(w);
  let contactView;
  const localTarget = (id, options) => {
    contactView ??= contactDecisionView(w, side);
    return ctx.PlayState.resolveReceiverContact(contactView, id, ship.id, options).contact;
  };
  function reject(code, field, message, recovery, details = {}) {
    throw ctx.commandError([{ code, shipId: ship.id, legIndex, path: `${path}${field ? "." + field : ""}`, message, recovery, ...details }]);
  }
  function number(field, lo, hi, value = flight?.[field]) {
    if (!Number.isFinite(value) || value < lo || value > hi)
      reject("FIELD_RANGE", field, `${field} must be a finite number between ${lo} and ${hi}.`,
        field === "altitude" ? `Use ${RULES.orbitAltitude} km for the ordinary capture orbit (capture band ≤${RULES.captureAltitude} km); preview the trajectory for intervening surfaces.` :
          `Set ${field} within the stated limits; angles use radians, times seconds, and velocities km/s.`,
        { category: "hard-limit", field, actual: value ?? null, min: lo, max: hi });
  }
  if (!flight || typeof flight !== "object" || Array.isArray(flight))
    reject("FLIGHT_SHAPE", "", "A flight must be an object.", "Use a documented flight mode or a sequence of flight legs.");
  if (Object.hasOwn(flight, "impactBodyId")) {
    if (!SurfaceAvoidance.consentMode(flight.mode))
      reject("IMPACT_SCOPE_DENIED", "impactBodyId", "Impact consent requires a burn, coast or strike leg.",
        "Remove the field or place it on one eligible leg.");
    if (!w.bodies.some(body => body.id === flight.impactBodyId))
      reject("IMPACT_BODY_UNKNOWN", "impactBodyId", "Impact consent must name a public body.",
        "Use an ID from the public body list.", { bodyId: flight.impactBodyId ?? null });
  }
  const fields = ctx.FLIGHT_FIELDS;
  if (!fields[flight.mode]) reject("FLIGHT_MODE", "mode", "Unknown flight mission.", `Use one of: ${Object.keys(fields).join(", ")}.`);
  const timed = ctx.timedFlight(flight);
  const allowed = ["mode", ...fields[flight.mode],
    ...(legIndex === null && ["burn", "strike", "sequence"].includes(flight.mode) ? ["captainFlightLock"] : []),
    ...(legIndex === null && flight.mode === "strike" ? ["coastSeconds"] : []),
    ...(legIndex === null && flight.mode === "station" ? ["brakeFirst"] : []),
    ...(legIndex !== null ? [timed ? "duration" : "timeout", "onFailure", ...(flight.mode === "coast" ? ["until"] : [])] : [])];
  for (const key of Object.keys(flight)) if (!allowed.includes(key))
    reject("UNKNOWN_FIELD", key, `${key} is not a field of ${flight.mode}.`, `Allowed fields: ${allowed.join(", ")}.`);
  if (legIndex === null) {
    if (flight.captainFlightLock !== undefined && flight.captainFlightLock !== "until-pass")
      reject("FIELD_VALUE", "captainFlightLock", "Use until-pass to lock captain flight changes.",
        "Set captainFlightLock:'until-pass' on the complete flight, or omit it.");
    if (flight.coastSeconds !== undefined) number("coastSeconds", .05, RULES.maxFlightHorizon);
    if (flight.brakeFirst !== undefined && flight.brakeFirst !== true)
      reject("FIELD_TYPE", "brakeFirst", "brakeFirst must be true when supplied.", "Omit it for ordinary station guidance.");
    const expanded = ctx.resolveFlightManeuver(w, ship, flight, w.time, reject);
    if (expanded.mode === "sequence" && flight.mode !== "sequence")
      return validateFlight(w, side, ship, expanded, path);
    flight = expanded;
  }
  if (flight.onFailure !== undefined) {
    if (!Number.isInteger(flight.onFailure) || flight.onFailure <= legIndex || flight.onFailure >= ship.flight?.legs?.length)
      reject("FALLBACK_LEG", "onFailure", "Fallback must name a later zero-based leg in this sequence.",
        "Append an explicit coast, burn or body-guidance fallback and name its index; backward jumps are not allowed.");
  }
  if (flight.mode === "coast" && flight.until) {
    if (legIndex === null) reject("COAST_GATE_SEQUENCE", "until", "A range-gated coast is a sequence leg.",
      "Use sequence with a coast until leg and finite timeout, followed by strike or another flight leg.");
    try { Commands.validate(flight.until, Commands.rangeGate, `${path}.until`); }
    catch (error) { reject("COAST_GATE_SCHEMA", "until", error.message, "Supply public bodyId/range, or contactId/range (any-contact needs no prior contact)."); }
    number("until.range", .001, RULES.outerRadius, flight.until.range);
    if (flight.until.bodyId && (Space.layer(ship) !== 0 || !w.bodies.some(b => b.id === flight.until.bodyId)))
      reject("COAST_GATE_BODY", "until.bodyId", "Choose a public body in layer 0.",
        "Route to layer 0 first; use observation.bodies IDs.");
    if (flight.until.contactId === "any-contact" && flight.until.maneuverDeltaV !== undefined)
      reject("COAST_GATE_MANEUVER", "until.maneuverDeltaV", "A manoeuvre cue needs one named contact, not a changing nearest selection.",
        "Remove maneuverDeltaV, or name one delivered contact.");
    if (flight.until.contactId && flight.until.contactId !== "any-contact" && !ctx.knownCombatTarget(w, side, flight.until.contactId))
      reject("RANGED_CONTACT_REQUIRED", "until.contactId", "Choose a known delivered fleet contact.",
        "Inspect your contacts; the coast leg waits for a fresh ranged estimate at its own receiver.");
  }
  if (flight.mode === "station") {
    const targets = ["shipId", "bodyId", "contactId"].filter(key => flight[key] !== undefined);
    if (targets.length !== 1) reject("STATION_TARGET", "", "Station requires exactly one shipId, bodyId or contactId.",
      "Name one own friendly hull, public body or delivered ranged contact.");
    if (!ctx.isObject(flight.offset) || Object.keys(flight.offset).some(key => !["x", "y"].includes(key)))
      reject("STATION_OFFSET", "offset", "Supply offset {x,y} in map-frame km.", "Use x/y offsets, not a hull-relative bearing.");
    for (const key of ["x", "y"]) number(`offset.${key}`, -RULES.outerRadius, RULES.outerRadius, flight.offset[key]);
    if (flight.maxAgeSeconds !== undefined) number("maxAgeSeconds", 0, 180);
    if (flight.shipId) {
      const { ship: target } = Commands.resolveOwnHull(w.ships, flight.shipId, { side, receiver: ship,
        allowSelf: false, sameLayer: true, friendly: continuation ? Fleet.friendlyOf(ship, flight.shipId) : null });
      if (!target)
        reject("STATION_TARGET", "shipId", "Choose another surviving own hull in this layer.", "Use own[].id; station never docks.");
    }
    if (flight.contactId && !["track", "cargo"].includes(localTarget(flight.contactId)?.kind))
      reject("RANGED_CONTACT_REQUIRED", "contactId", "Contact-relative station requires a delivered ranged contact in this layer.",
        "Use a delivered track ID, not bearing-only evidence or a hidden physical ID.");
  }
  if (flight.mode === "formation") {
    const { onFailure, ...spec } = flight;
    try { Commands.validate(spec, Commands.flight, path); }
    catch (error) {
      if (error.issues) throw ctx.commandError(error.issues.map(issue => ({ ...issue, code: "FORMATION_SHAPE", shipId: ship.id, legIndex })));
      reject("FORMATION_SHAPE", "", error.message, "Use a formation ID, one point/body/contact objective and a finite timeout.");
    }
    if (flight.timeout > RULES.maxFlightHorizon)
      reject("PLAN_HORIZON", "timeout", "Formation timeout exceeds the flight horizon.", "Shorten timeout.", { max: RULES.maxFlightHorizon });
    if (flight.objective.point && !["x", "y", "vx", "vy"].every(k => Number.isFinite(flight.objective.point[k])))
      reject("FORMATION_POINT", "objective.point", "A point needs finite x,y,vx,vy.", "Supply local km and km/s.");
    if (legIndex !== null) {
      const layer = Space.layer(ship), objective = flight.objective;
      if (objective.bodyId && (layer !== 0 || !w.bodies.some(b => b.id === objective.bodyId)))
        reject("FORMATION_BODY", "objective.bodyId", "A body-relative objective requires a public body and layer 0.",
          "Choose a public body and translate to layer 0 first.");
      const resolution = objective.contactId && ctx.PlayState.resolveReceiverContact(contactView ??= contactDecisionView(w, side),
        objective.contactId, null, { kind: "track" });
      const reference = objective.point ?? resolution?.contact;
      if (objective.contactId && !reference)
        reject("FORMATION_CONTACT", "objective.contactId", "The objective requires one delivered ranged track.",
          "Choose an acceptedForms address or a public objective.", ContactTargeting.referenceDetails(resolution));
      if (reference && (reference.layer ?? 0) !== layer)
        reject("FORMATION_LAYER", "objective", "This objective is not in the leg's planned layer.", "Choose a target in the planned layer or add a translation first.");
      if (reference && Math.hypot(reference.vx, reference.vy) > RULES.maxSpeed + (flight.velocityTolerance ?? 1))
        reject("FORMATION_VELOCITY_LIMIT", "objective", "Matching this objective velocity exceeds the ship speed limit.", "Choose a slower objective.");
      if (flight.maintainStation && legIndex < ship.flight.legs.length - 1)
        reject("FORMATION_STATION_FINAL", "maintainStation", "Hold station does not advance to another leg.",
          "Disable Hold station or move this formation to the end of the sequence.");
    }
  }
  if (flight.mode === "sequence") {
    if (legIndex !== null) reject("NESTED_SEQUENCE", "mode", "Nested sequences are not supported.", "Put all legs in one sequence.");
    if (!Array.isArray(flight.legs) || flight.legs.length < 1 || flight.legs.length > RULES.maxFlightLegs)
      reject("LEG_COUNT", "legs", `A sequence requires 1-${RULES.maxFlightLegs} legs.`, "Remove excess legs or add a first leg.");
    const issues = [], projected = { ...ship, flight, inventory: clone(ship.inventory) };
    const progress = continuation?.progress;
    let first = progress?.index ?? 0;
    if (progress?.status === "complete") {
      first = flight.legs.length - 1;
      if (!["orbit", "rendezvous", "waypoint", "station"].includes(flight.legs[first].mode)) return;
    } else if (progress?.status === "failed") {
      const fallback = flight.legs[first]?.onFailure;
      if (fallback == null) return;
      first = fallback;
    }
    for (let i = first; i < flight.legs.length; i++) {
      try {
        const legContinuation = continuation?.activeOnly && i !== first ? undefined : continuation;
        validateFlight(w, side, projected, flight.legs[i], `${path}.legs[${i}]`, i, legContinuation, squadronCue);
        if (["translate", "crash-translate", "breach-intercept"].includes(flight.legs[i].mode)) {
          const leg = flight.legs[i], node = Space.nodes(w).find(g => g.id === leg.nodeId);
          const to = leg.toLayer ?? (leg.mode === "breach-intercept" ? 0 : Space.destination(node, Space.layer(projected)));
          if (leg.mode !== "translate" && projected.layer !== to) ctx.damageTranslationDrives(projected);
          projected.layer = to;
        }
        if (flight.legs[i].mode === "capture") {
          (projected.projectedCaptureModuleIds ||= []).push(ctx.captureSlot(w, projected, flight.legs[i].moduleId).id);
          projected.carryingRelic = true;
        }
        if (i < flight.legs.length - 1 && ctx.timedFlight(flight.legs[i]) &&
          ["coast", "escape", "evasive"].includes(flight.legs[i].mode) && flight.legs[i].duration === undefined)
          throw ctx.commandError([{ code: "MISSING_DURATION", shipId: ship.id, legIndex: i, path: `${path}.legs[${i}].duration`,
            message: `Leg ${i + 1} needs a duration before another leg can start.`, recovery: "Supply duration in seconds, or make this the last leg." }]);
      } catch (error) { if (!error.issues) throw error; issues.push(...error.issues); }
    }
    if (issues.length) throw ctx.commandError(issues);
    const horizon = flight.legs.reduce((sum, leg) => sum + (leg.duration ?? leg.timeout ?? 0), 0);
    if (horizon > RULES.maxFlightHorizon) reject("PLAN_HORIZON", "legs", `The worst-case sequence lasts ${horizon} s, beyond ${RULES.maxFlightHorizon} s.`,
      "Shorten durations/timeouts or issue the later legs in a subsequent turn.", { actual: horizon, max: RULES.maxFlightHorizon });
    return;
  }
  if (["burn", "escape"].includes(flight.mode)) number("heading", -1000, 1000);
  if (flight.emergencyPower !== undefined) {
    if (typeof flight.emergencyPower !== "boolean")
      reject("FIELD_TYPE", "emergencyPower", "emergencyPower must be true or false.", "Use true to run drives at 1.5x rated force on this leg, or omit it.");
  }
  const breach = flight.mode === "breach-intercept";
  const emerged = breach && !!continuation?.progress?.breachTerminal;
  if (!emerged && ["translate", "crash-translate", "breach-intercept"].includes(flight.mode)) {
    if (ship.carryingRelic || ctx.carriedRelic(w, ship))
      reject("RELIC_TRANSLATION_FORBIDDEN", "mode", "The relic carrier cannot translate, including emergency translation.",
        "Extract in layer 0; route another vessel through compressed space.");
    const node = Space.nodes(w).find(g => g.id === flight.nodeId), from = Space.layer(ship);
    if (flight.mode === "translate" && (!node || Space.destination(node, from) === null))
      reject("GATEWAY_SOURCE", "nodeId", "Unknown gateway or no endpoint in the vessel's planned source layer.",
        "Choose a public gateway in observation.gateways for the planned source layer.");
    const to = flight.toLayer ?? (breach ? 0 : node && Space.destination(node, from));
    if (!Number.isInteger(to) || !Space.SCALES[to] || Math.abs(to - from) !== 1 ||
      node && to !== Space.destination(node, from))
      reject("NONADJACENT_TRANSLATION", "toLayer", "Translation must connect adjacent layers through the selected pair.",
        "Use 0↔1 or 1↔2. Use a distinct gateway for the second jump.", { fromLayer: from, actual: to ?? null });
    if (breach && !moduleCount(ship, "drive"))
      reject("NO_PROPULSION", "mode", "Breach intercept needs at least one live drive.", "Assign a powered hull.");
    if (legIndex !== null && flight.mode !== "translate")
      number("timeout", Physical.BREACH_SPOOL_SECONDS, RULES.maxFlightHorizon);
  }
  if (breach) {
    const to = flight.toLayer ?? 0;
    const targets = ["contactId", "point", "bodyId"].filter(key => flight[key] !== undefined);
    if (targets.length !== 1) reject("BREACH_TARGET", "mode", "Breach intercept requires exactly one contactId, point or bodyId.",
      "Name one delivered ranged contact, a destination-layer point or a public body.");
    const contact = !continuation && flight.contactId !== undefined && localTarget(flight.contactId, { layer: to, kind: "track" });
    if (!continuation && flight.contactId !== undefined && (!contact ||
        ![contact.x, contact.y, contact.vx, contact.vy, contact.epoch].every(Number.isFinite)))
      reject("RANGED_CONTACT_REQUIRED", "contactId", "No delivered ranged contact with this ID in the destination layer.",
        "Use a delivered destination-layer track, not a bearing or a physical hull ID.");
    if (flight.bodyId !== undefined && (to !== 0 || !w.bodies.some(b => b.id === flight.bodyId)))
      reject("UNKNOWN_BODY", "bodyId", "Breach body targets must be public realspace bodies.", "Choose toLayer:0 and a public body ID.");
    if (flight.point !== undefined) {
      if (!ctx.isObject(flight.point) || Object.keys(flight.point).some(k => !["x", "y", "vx", "vy", "layer"].includes(k)))
        reject("BREACH_POINT", "point", "A breach point needs finite x and y, with optional velocity.", "Supply local destination-layer km.");
      for (const k of ["x", "y", "vx", "vy"]) if (k === "x" || k === "y" || flight.point[k] !== undefined)
        number(`point.${k}`, -RULES.outerRadius * 2, RULES.outerRadius * 2, flight.point[k]);
      if (flight.point.layer !== undefined && flight.point.layer !== to)
        reject("BREACH_POINT_LAYER", "point.layer", "The point is not in the destination layer.", "Use local destination-layer coordinates.");
    }
    if (flight.leadSeconds !== undefined) number("leadSeconds", 0, 180);
    if (flight.closestApproachFuse !== undefined && typeof flight.closestApproachFuse !== "boolean")
      reject("FIELD_TYPE", "closestApproachFuse", "closestApproachFuse must be true or false.", "Omit it for normal strike fuse behavior.");
    if ((flight.closestApproachFuse === false && (flight.fuseMaxSigma !== undefined || flight.fuseMaxAge !== undefined)) ||
        flight.closestApproachFuse === true && flight.fuseRadius !== undefined)
      reject("BREACH_FUSE_CONFLICT", "closestApproachFuse", "Choose either the predictive fuse or a physical proximity trigger.",
        "Use fuseMaxSigma or fuseMaxAge only with closest approach; use fuseRadius for proximity.");
  }
  if (flight.mode === "burn") { number("power", 0, 1); number("duration", 0, RULES.maxFlightHorizon); }
  if (flight.mode === "evasive" && flight.duration !== undefined) number("duration", .05, RULES.maxFlightHorizon);
  if (flight.mode === "strike" || breach) {
    if (!breach && flight.contactId === "gate" && (legIndex === null ||
        ship.flight?.legs?.[legIndex - 1]?.mode !== "coast" || !ship.flight.legs[legIndex - 1].until?.contactId))
      reject("STRIKE_GATE_REQUIRED", "contactId", "gate needs the immediately preceding contact-gated coast.",
        "Use coast until:{contactId:'any-contact',range}, then strike contactId:'gate'; after a body gate use nearest-contact.");
    if (!breach && !moduleCount(ship, "warhead")) reject("STRIKE_REQUIRES_WARHEAD", "mode",
      "Strike requires a surviving warhead; ordinary ship–ship collision damage is not modeled.",
      "Assign a hull carrying live warhead hardware, or use intercept to reach weapon range.");
    if (!breach && !moduleCount(ship, "drive")) reject("NO_PROPULSION", "mode", "Strike needs operational propulsion.",
      "Assign a powered warhead hull, or use coast to retain a ballistic path.");
    if (flight.horizon !== undefined) number("horizon", .05, RULES.maxFlightHorizon);
    if (Object.hasOwn(flight, "terminalThrust")) {
      if (flight.terminalThrust !== "if-needed") reject("TERMINAL_THRUST_MODE", "terminalThrust",
        'terminalThrust must be "if-needed".', 'Use "if-needed", or omit the field.');
    }
    if (flight.fuseRadius !== undefined) number("fuseRadius", 1, SENSOR.blastRadius);
    if (flight.fuseMaxSigma !== undefined) {
      if (flight.fuseRadius !== undefined) reject("FUSE_MAX_SIGMA_WITH_RADIUS", "fuseMaxSigma",
        "fuseRadius replaces the predictive fuse, so fuseMaxSigma would have no effect.",
        "Keep fuseRadius for a sensed proximity trigger, or remove it to gate the predictive fuse with fuseMaxSigma.");
      number("fuseMaxSigma", 1, 2000);
    }
    if (flight.fuseMaxAge !== undefined) {
      if (flight.fuseRadius !== undefined) reject("FUSE_MAX_AGE_WITH_RADIUS", "fuseMaxAge",
        "fuseRadius replaces the predictive fuse, so fuseMaxAge would have no effect.",
        "Keep fuseRadius for sensed proximity, or remove it to use fuseMaxAge.");
      number("fuseMaxAge", 1, 180);
    }
    if (flight.arm !== undefined && !["terminal", "immediate"].includes(flight.arm))
      reject("ARMING_MODE", "arm", "arm must be terminal or immediate.", "Use terminal (default) or immediate.");
    if (flight.armRange !== undefined) number("armRange", 12, 2000);
  }
  // Name every compatible intercept argument set and return complete corrected flights (own delivered evidence only).
  const arrivalFields = ["approachBearing", "relativeSpeed", "velocityTolerance", "positionTolerance"], searchFields = ["horizon", "opportunities"];
  const without = fields => Object.fromEntries(Object.entries(flight).filter(([k]) => !fields.includes(k)));
  const interceptSets = {
    rendezvous: "rendezvous (default): contactId|cargoId, range, approachBearing; optional relativeSpeed, positionTolerance, velocityTolerance; no horizon/opportunities",
    "least-time": "least-time: contactId|cargoId, range; optional horizon; no approachBearing/relativeSpeed/tolerances",
    "combat-flyby": "combat-flyby: contactId|cargoId, range<=2000; optional horizon, opportunities 3-20; enabled lasers; no approachBearing/relativeSpeed/tolerances",
  };
  const suggestedBearing = () => {
    const id = flight.cargoId || flight.contactId, c = id && ctx.knownCombatTarget(w, side, id);
    if (!c || !Space.sameLayer(ship, c) || ![c.x, c.y, ship.x, ship.y].every(Number.isFinite)) return undefined;
    return Math.round(Math.atan2(ship.y - c.y, ship.x - c.x) * 100) / 100;
  };
  const interceptFix = (corrected, alternative) => ({ category: "schema",
    compatibleArgumentSets: Object.values(interceptSets), ...(corrected ? { correctedFlight: corrected } : {}),
    ...(alternative ? { alternativeFlight: alternative } : {}) });
  if (flight.mode === "intercept" && flight.profile !== undefined) {
    if (!["rendezvous", "least-time", "combat-flyby"].includes(flight.profile))
      reject("INTERCEPT_PROFILE", "profile", "Use rendezvous, least-time or combat-flyby.", "Choose a documented named profile.",
        interceptFix());
    if (flight.profile !== "rendezvous") {
      const conflicts = arrivalFields.filter(field => flight[field] !== undefined);
      if (conflicts.length) {
        const bearing = flight.approachBearing ?? suggestedBearing();
        reject("INTERCEPT_CONSTRAINT_CONFLICT", conflicts[0],
          `${flight.profile} leaves arrival velocity unconstrained; remove ${conflicts.join(", ")} (rendezvous-only).`,
          `Use correctedFlight (same ${flight.profile} search), or alternativeFlight (rendezvous keeping your arrival constraints).`,
          { conflictingFields: conflicts, ...interceptFix(without(conflicts),
            { ...without([...searchFields, "profile"]), profile: "rendezvous", ...(bearing !== undefined ? { approachBearing: bearing } : {}) }) });
      }
      if (!moduleCount(ship, "drive")) reject("NO_PROPULSION", "profile", "An intercept search needs operational drives.",
        "Use coast to preserve a ballistic trajectory, or assign a powered vessel.");
      if (flight.horizon !== undefined) number("horizon", .05, RULES.maxFlightHorizon);
      if (flight.opportunities !== undefined && (flight.profile !== "combat-flyby" || !Number.isInteger(flight.opportunities) || flight.opportunities < 3 || flight.opportunities > 20))
        reject("FIRING_OPPORTUNITIES", "opportunities", "Flyby needs an integer 3-20 opportunities.", "Use three or more opportunities only with combat-flyby.");
      if (flight.profile === "combat-flyby" && (!moduleCount(ship, "laser") || !ship.systems.laser.enabled))
        reject("NO_WEAPON", "profile", "Flyby needs enabled surviving laser hardware.", "Enable lasers with a systems patch in this candidate, or use least-time.");
      if (flight.profile === "combat-flyby" && flight.range > RULES.engagementRange)
        reject("WEAPON_RANGE", "range", "Flyby range cannot exceed the effective 2000 km laser envelope.", "Use range at most 2000 km.");
    }
  }
  if (flight.mode === "intercept" && (!flight.profile || flight.profile === "rendezvous")) {
    const conflicts = searchFields.filter(field => flight[field] !== undefined);
    if (conflicts.length) reject("INTERCEPT_CONSTRAINT_CONFLICT", conflicts[0],
      `Rendezvous has no search ${conflicts.join("/")}; these belong to least-time/combat-flyby.`,
      `Use correctedFlight (rendezvous without ${conflicts.join(", ")}), or alternativeFlight (${flight.opportunities !== undefined ? "combat-flyby" : "least-time"} search without arrival constraints).`,
      { conflictingFields: conflicts, ...interceptFix(without(conflicts),
        { ...without([...arrivalFields, "profile"]), profile: flight.opportunities !== undefined ? "combat-flyby" : "least-time" }) });
  }
  if (legIndex !== null) {
    if (!timed) number("timeout", 0.05, RULES.maxFlightHorizon);
    else if (flight.duration !== undefined) number("duration", 0.05, RULES.maxFlightHorizon);
    const seconds = timed ? flight.duration : flight.timeout;
    if (seconds !== undefined && Math.abs(seconds * 20 - Math.round(seconds * 20)) > 1e-6)
      reject("TIME_RESOLUTION", timed ? "duration" : "timeout", "Flight leg timing must use 0.05 s increments.",
        "Round this value to a multiple of 0.05 s, the tactical physics timestep.");
  }
  if (flight.mode === "rendezvous" && flight.shipId !== undefined) {
    if (Object.keys(flight).some(k => !["mode", "shipId", "timeout", "emergencyPower"].includes(k)))
      reject("FRIENDLY_TARGET_SCHEMA", "shipId", "Friendly rendezvous accepts shipId, emergencyPower and sequence timeout.", "Remove body/contact/arrival constraints; own-ship rendezvous matches the named friendly hull.");
    const { ship: target, reason } = Commands.resolveOwnHull(w.ships, flight.shipId, { side, receiver: ship,
      allowSelf: false, sameLayer: true, physical: true, friendly: continuation ? Fleet.friendlyOf(ship, flight.shipId) : null });
    if (reason === "layer") reject("DOCK_LAYER", "shipId", "Friendly rendezvous needs the same layer.", "Route to the target layer first.");
    if (!target) reject("FRIENDLY_TARGET", "shipId", "Choose another surviving own physical ship.", "Use own[].id, not an enemy contact.");
    if (!moduleCount(ship, "drive") && !LocalFleet.eligible(ship, target, RULES))
      reject("DOCK_NO_PROPULSION", "shipId", "No drives to close range or match velocity.", "Order the powered ship to approach instead.");
  }
  if (["orbit", "rendezvous"].includes(flight.mode) && !flight.shipId || !breach && flight.bodyId !== undefined) {
    if (Space.layer(ship) !== 0)
      reject("BODY_LAYER", "bodyId", "Stage through adjacent gateways before approaching a layer-0 body.", ...ctx.bodyLayerRecovery(w, side, ship, flight));
    if (!w.bodies.some(b => b.id === flight.bodyId))
      reject("UNKNOWN_BODY", "bodyId", "Choose a public celestial body.", "Use an ID from observation.bodies.");
  }
  if (flight.altitude !== undefined) number("altitude", 10, 100000);
  if (flight.direction !== undefined && ![-1, 1].includes(flight.direction))
    reject("ORBIT_DIRECTION", "direction", "Orbit direction is -1 or 1.", "Use -1 for clockwise or 1 for counterclockwise.");
  for (const key of ["arrivalAngle", "approachBearing"]) if (flight[key] !== undefined) number(key, -1000, 1000);
  if (flight.hold !== undefined) {
    if (flight.hold !== "station")
      reject("ORBIT_HOLD", "hold", 'The only hold mode is "station".',
        'Use hold:"station" with altitude and arrivalAngle, or omit hold for a continuing circular orbit.', { accepted: ["station"] });
    for (const key of ["altitude", "arrivalAngle"]) if (flight[key] === undefined)
      reject("STATION_POINT_REQUIRED", key, `A station hold requires an explicit ${key}.`,
        'Supply altitude (10–100000 km) and arrivalAngle (-1000 to 1000 radians, counter-clockwise from map +x: atan2(hullY-bodyY, hullX-bodyX)), or omit hold for a continuing circular orbit.');
    const station = ctx.stationAssessment(ship, flight, w.bodies, w.time);
    if (station.obstruction)
      reject("STATION_CLEARANCE", "altitude", `The requested station intersects public body ${station.obstruction} including hull clearance.`,
        "Increase altitude beyond the hull radius or choose a clear arrivalAngle.", { station });
    if (station.requiredAcceleration > station.availableAcceleration)
      reject("STATION_THRUST", "hold", `Station keeping needs ${station.requiredAcceleration} km/s²; available thrust provides ${station.availableAcceleration} km/s².`,
        "Increase altitude or add drives; choose a circular orbit without hold if hovering is infeasible. Explicit emergencyPower is only a temporary thermal-risk option.", { station,
          actual: station.requiredAcceleration, max: station.availableAcceleration });
  }
  if (flight.relativeSpeed !== undefined) number("relativeSpeed", 0, RULES.maxSpeed);
  if (flight.range !== undefined) number("range", 0, RULES.outerRadius);
  if ((flight.relativeSpeed !== undefined || flight.range !== undefined && (!flight.profile || flight.profile === "rendezvous")) && flight.approachBearing === undefined)
    reject("APPROACH_DIRECTION_REQUIRED", "approachBearing", "A constrained intercept needs an approach bearing.",
      flight.mode === "intercept" ? "Add approachBearing (radians from the contact to the arrival point; relative velocity points inward along it): correctedFlight uses the bearing from the delivered estimate to this hull. For range only, alternativeFlight is a least-time search." :
        "Specify the angle from the contact to the arrival point. Relative velocity points inward along this bearing.",
      flight.mode === "intercept" ? (bearing => interceptFix(bearing !== undefined ? { ...flight, approachBearing: bearing } : null,
        flight.relativeSpeed === undefined ? { ...without(arrivalFields), profile: "least-time" } : null))(suggestedBearing()) : {});
  if (flight.positionTolerance !== undefined) number("positionTolerance", 1, 10000);
  if (flight.velocityTolerance !== undefined) number("velocityTolerance", 0.01, RULES.maxSpeed);
  if (flight.mode === "capture" && !moduleCount(ship, "capture"))
    reject("CAPTURE_HARDWARE", "mode", "Capture mission requires an operational capture module.", "Assign this mission to a surviving capture-equipped vessel.");
  if (flight.mode === "capture" && Space.layer(ship) !== 0)
    reject("BODY_LAYER", "mode", "Stage through adjacent gateways before capture.", ...ctx.bodyLayerRecovery(w, side, ship, flight));
  if (flight.mode === "capture" && w.relics && !flight.bodyId && !flight.cargoId)
    reject("CAPTURE_TARGET_REQUIRED", "mode", "Choose a known bodyId or a delivered cargoId.",
      "Use relic.anchored.fixes[].bodyId or relic.mobile.tracks[].id; there is no global relic target.");
  if (flight.mode === "capture" && flight.bodyId && flight.cargoId)
    reject("CAPTURE_TARGET_CONFLICT", "cargoId", "Choose either bodyId or cargoId, not both.", "Remove the other target.");
  const cargo = flight.cargoId && ctx.receiverCargoFix(ship, flight.cargoId, w.time);
  if (!continuation && flight.cargoId && !cargo)
    reject("CARGO_FIX_REQUIRED", "cargoId", "Cargo ID requires an independently delivered mobile fix.", "Use your relic.mobile.tracks[].id.");
  if (flight.mode === "capture" && flight.moduleId !== undefined) {
    const slot = ship.inventory.find(m => m.id === flight.moduleId);
    if (!slot || slot.type !== "capture")
      reject("CAPTURE_MODULE", "moduleId", "Choose an installed capture module owned by this vessel.",
        "Use an operational capture module ID from own[].inventory.");
    if (slot.hp <= 0) reject("CAPTURE_MODULE_DESTROYED", "moduleId", "The selected capture module is destroyed.",
      "Choose another operational empty capture module.");
  }
  if (flight.mode === "capture" && !ctx.captureSlot(w, ship, flight.moduleId))
    reject("CAPTURE_CAPACITY_OCCUPIED", flight.moduleId ? "moduleId" : "mode",
      "No empty operational capture slot is available; each capture module holds one relic.",
      "Select an empty capture module, extract the existing cargo, or assign another vessel.");
  if (!continuation && flight.mode === "capture" && legIndex !== null && !flight.cargoId &&
    (flight.bodyId ? ctx.bodyEvidence(ctx.captureIntel(w, ship), flight.bodyId, w)?.status !== "surveyed" &&
      ship.captureTarget?.bodyId !== flight.bodyId : !ctx.captureIntel(w, ship).fix))
    reject("RELIC_FIX_REQUIRED", "mode", "A capture sequence needs a triangulated relic fix.",
      "Collect separated beacon bearings first. A standalone capture mission can instead wait for identification.");
  if (!w.relics && flight.mode === "capture" && flight.bodyId && ctx.mobileActive(ctx.captureIntel(w, ship)))
    reject("CAPTURE_TARGET_MOVED", "bodyId", "Your delivered mobile beacon fix contradicts a body-bound capture target.",
      "Omit bodyId to pursue the mobile beacon estimate.");
  if (flight.mode === "capture" && flight.bodyId && ["inconsistent", "no-relic-found", "secured"].includes(ctx.bodyEvidence(ctx.captureIntel(w, ship), flight.bodyId, w)?.status))
    reject("CAPTURE_SITE_REFUTED", "bodyId", "Your own evidence refutes this body-bound pickup hypothesis.",
      "Survey another candidate. A completed local search is not evidence of successful pickup.");
  if (!w.relics && flight.mode === "capture" && flight.bodyId && w.ships.some(s => s.side === side && ctx.carriedRelic(w, s)))
    reject("RELIC_ALREADY_ABOARD", "bodyId", "Your fleet already carries the unique relic; a body pickup is impossible.",
      "Escort or extract your carrier.");
  if (["intercept", "strike"].includes(flight.mode) && flight.contactId && flight.cargoId)
    reject("TARGET_CONFLICT", "cargoId", "Choose contactId OR cargoId.", "Remove the other target reference.");
  if (!continuation && flight.mode === "strike" && !cargo && !(squadronCue && squadronCue.id === flight.contactId) &&
      !["gate", "nearest-contact"].includes(flight.contactId) && !["track", "bearing", "cargo"].includes(
      (localTarget(flight.contactId) ?? ctx.knownCombatTarget(w, side, flight.contactId))?.kind))
    reject("RANGED_CONTACT_REQUIRED", "contactId", "Strike requires a known fleet contact.",
      "Choose a delivered fleet contact ID. The ship waits for its own usable ranged track or a delivered relay.");
  if (!continuation && flight.mode === "intercept") {
    const target = cargo || (squadronCue ? squadronCue.id === flight.contactId && squadronCue : localTarget(flight.contactId));
    const elsewhere = !target && ctx.knownCombatTarget(w, side, flight.contactId);
    if ((target || elsewhere) && !Space.sameLayer(ship, target || elsewhere))
      reject("CONTACT_LAYER", "contactId", "This delivered contact belongs to another observation layer.",
        "Translate to its observation layer or acquire a new local track; old evidence is not jump telemetry.");
    if (!cargo && !["track", "cargo"].includes(target?.kind))
      reject("RANGED_CONTACT_REQUIRED", "contactId", "This mission requires a delivered ranged contact.",
        "Use a receiver-delivered track; bearing-only evidence cannot specify a terminal or encounter target.");
  }
  if (flight.mode === "intercept" && flight.approachBearing !== undefined) {
    const target = ctx.flightTarget(flight, w.bodies, w.time, guidanceContacts(w, ship), w.intel[side].fix, ship);
    const speed = target ? Math.hypot(target.vx, target.vy) : 0;
    if (speed > RULES.maxSpeed + (flight.velocityTolerance ?? 1))
      reject("UNREACHABLE_RELATIVE_VELOCITY", "relativeSpeed", `This arrival would require ${speed.toFixed(2)} km/s, above the ${RULES.maxSpeed} km/s speed limit under the delivered track estimate.`,
        "Reduce relativeSpeed, choose a different approachBearing, or wait for a better track estimate.", { actual: speed, max: RULES.maxSpeed });
  }
  if (flight.mode === "waypoint") {
    if (!flight.point || typeof flight.point !== "object" || Array.isArray(flight.point) ||
      Object.keys(flight.point).some(k => !["x", "y", "vx", "vy", "layer"].includes(k)))
      reject("WAYPOINT_SHAPE", "point", "A waypoint requires x,y,vx,vy.", "Supply a position and velocity in km and km/s.");
    for (const k of ["x", "y", "vx", "vy"]) number(`point.${k}`, -RULES.outerRadius * 2, RULES.outerRadius * 2, flight.point[k]);
    const targetLayer = flight.layer ?? flight.point.layer ?? 0;
    if (flight.layer !== undefined && flight.point.layer !== undefined && flight.layer !== flight.point.layer)
      reject("WAYPOINT_LAYER", "layer", "Waypoint layer tags disagree.", "Use one consistent layer tag for the point and flight.");
    if (targetLayer !== Space.layer(ship))
      reject("WAYPOINT_LAYER", "layer", "Waypoint coordinates must belong to the planned local layer.",
        "Tag the waypoint with the planned layer, or translate before approaching it.", { fromLayer: Space.layer(ship), actual: targetLayer });
    const speed = Math.hypot(flight.point.vx, flight.point.vy);
    if (speed > RULES.maxSpeed) reject("UNREACHABLE_VELOCITY", "point", `Requested waypoint speed ${speed.toFixed(2)} km/s exceeds the ${RULES.maxSpeed} km/s speed limit.`,
      "Reduce the waypoint velocity magnitude.", { actual: speed, max: RULES.maxSpeed });
  }
  if (!emerged && !["coast", "capture"].includes(flight.mode) && !(flight.mode === "burn" && flight.power === 0) && !acceleration(ship))
    reject("NO_PROPULSION", "mode", "This mission requires an operational drive.", "Choose coast or a vessel with live propulsion.",
      { acceleration: 0, mass: mass(ship), operationalDrives: 0 });
}
function sameSubmittedFlight(standing, submitted) {
  if (!ctx.isObject(submitted) || standing.mode !== submitted.mode) return false;
  const { startedAt, fromLayer, _formation, _formationMembers, _group, ...order } = standing;
  if (order.mode === "sequence") return Object.keys(submitted).every(key => key === "mode" || key === "legs") &&
    Array.isArray(submitted.legs) && order.legs.length === submitted.legs.length &&
    order.legs.every((leg, i) => sameSubmittedFlight(leg, submitted.legs[i]));
  // An omitted gateway destination meant the other endpoint at submission,
  // not the other endpoint of the hull's current (possibly later) layer.
  if (order.mode === "translate" && submitted.toLayer === undefined) delete order.toLayer;
  if (order.mode === "breach-intercept" && order.toLayer === 0 && submitted.toLayer === undefined) delete order.toLayer;
  if (order.mode === "formation") {
    const { leadId, ...spec } = submitted;
    delete order.leadId; // Compared by effective lead in isContinuation.
    return ctx.sameMission(order, spec);
  }
  return ctx.sameMission(order, submitted);
}
function captureSequenceProgress(ship, flight) {
  const { flight: standing, flightProgress: progress } = ship;
  if (flight?.mode !== "sequence" || !Array.isArray(flight.legs) ||
      ship.patternDeparture?.status && ship.patternDeparture.status !== "released") return;
  if (standing?.mode === "capture" || standing?.mode === "sequence" && progress?.index === 0 && progress.status === "running") {
    const active = ctx.installedCaptureOrder(ship), first = flight.legs[0];
    if (active?.mode !== "capture" || first?.mode !== "capture" || active.bodyId !== first.bodyId ||
        active.cargoId !== first.cargoId || standing.mode === "capture" && ctx.capturePickupReceipt(ship, active) ||
        ship.captureTarget?.status === "invalidated") return;
    if (first.moduleId && (active.moduleId ? first.moduleId !== active.moduleId :
        !ship.inventory.some(m => m.id === first.moduleId && (ship.captureBinding &&
          m.captureState?.binding === ship.captureBinding || ctx.matchesExplicitCapture(m, active))))) return;
    return standing.mode === "sequence" ? progress :
      { index: 0, startedAt: active.startedAt, status: "running", transitions: [] };
  }
  if (standing?.mode !== "sequence" || progress?.status !== "running" ||
      ship.flightLayers || ship.flightTemporarilyAmended) return;
  const { index } = progress, active = standing.legs[index];
  if (active?.mode !== "capture") return;
  // The plot editor submits the remaining legs; commanders can also retain the full prefix.
  if (flight.legs.length > index && standing.legs.slice(0, index).every((leg, i) => sameSubmittedFlight(leg, flight.legs[i])))
    return sameSubmittedFlight(active, flight.legs[index]) ? progress : undefined;
  if (!index) return;
  const rebased = active.onFailure === undefined ? active : { ...active, onFailure: active.onFailure - index };
  if (sameSubmittedFlight(rebased, flight.legs[0])) {
    const { transitions, fallbacks, ...current } = progress;
    return { ...current, index: 0, transitions: [] };
  }
}
function standingInstanceTerminal(ship, at) {
  const { flight, flightProgress: progress } = ship;
  if (progress?.status === "failed") return true;
  switch (flight.mode) {
    case "sequence":
      // A receipt, gateway crossing or terminal intercept can complete a leg,
      // not the sequence that still owns it.
      return progress?.status === "complete";
    case "capture":
      return !!ctx.capturePickupReceipt(ship, flight) ||
        ship.captureTarget?.bodyId === flight.bodyId && ship.captureTarget?.status === "invalidated" ||
        ship.extraction?.bodyId === flight.bodyId && ["no-relic-found", "site-secured"].includes(ship.extraction?.status) ||
        ship.inventory.some(m => m.captureState?.captureTarget?.status === "invalidated" && ctx.matchesExplicitCapture(m, flight));
    case "intercept":
    case "strike": {
      const execution = ship.interceptPlan?.execution;
      return progress?.status === "complete" || !!execution?.terminalReason ||
        execution?.complete === true || execution?.status === "failed";
    }
    case "breach-intercept":
      return !!ship.translationFailure || progress?.status === "complete" ||
        !!progress?.breachTerminal && !!ship.interceptPlan?.execution?.terminalReason;
    case "translate":
    case "crash-translate":
      return !!ship.translationFailure || Space.layer(ship) === flight.toLayer;
    case "rendezvous":
      return progress?.status === "complete" || !!flight.shipId && ship.friendlyArrival?.shipId === flight.shipId &&
        ship.friendlyArrival.startedAt === flight.startedAt;
    case "orbit":
      return flight.hold !== "station" && progress?.status === "complete";
    case "formation":
      return !flight.maintainStation && progress?.status === "complete";
    case "burn":
      return at - flight.startedAt >= flight.duration;
    case "evasive":
      return flight.duration != null && at - flight.startedAt >= flight.duration - 1e-9;
    case "coast":
    case "escape":
    case "waypoint":
    case "station":
      return false; // Continuous orders; reaching a station/waypoint does not end its hold.
    default:
      return true;
  }
}
function isContinuation(w, side, { shipIds, flight, flights, conflict }, at, sequenceCohorts) {
  if (conflict || !shipIds.length) return false;
  const lead = flight.mode === "formation" ? flight.leadId ?? shipIds[0] : null;
  let startedAt;
  return shipIds.every((id, i) => {
    const ship = w.ships.find(s => s.id === id && s.side === side && s.alive);
    const submitted = flights?.get(id) ?? flight;
    if (!ship?.flight || ship.flightLayers || ship.flightTemporarilyAmended || !sameSubmittedFlight(ship.flight, submitted) ||
        standingInstanceTerminal(ship, at)) return false;
    const standing = ship.flight, members = standing._group ?? ship.flightGroup;
    if (members ? !ctx.sameMission(members, shipIds) :
      shipIds.length !== 1 || standing._formation?.members?.length > 1) return false;
    if (lead !== null && standing._formation?.leadId !== lead) return false;
    for (const [index, leg] of (submitted.legs?.entries() ?? [])) if (leg.mode === "formation") {
      const cohort = sequenceCohorts.get(formationKey(leg.id, index)).members;
      const prior = standing.legs[index], priorMembers = prior._formationMembers ?? prior._formation?.members;
      const nextLead = leg.leadId ?? cohort[0], priorLead = prior.leadId ?? priorMembers?.[0];
      if (nextLead !== priorLead || !ctx.sameMission(priorMembers,
        index === 0 ? [nextLead, ...cohort.filter(id => id !== nextLead)] : cohort)) return false;
    }
    if (!i) startedAt = standing.startedAt;
    return standing.startedAt === startedAt;
  });
}
const groupAuthorship = new WeakMap();
function flightGroups(w, side, command, at = w.time) {
  const bySource = new Map(), formations = new Map(), splits = new Map(), sequenceCohorts = new Map();
  for (const source of Array.isArray(command?.groups) ? command.groups : []) {
    if (!ctx.isObject(source?.flight) || !Array.isArray(source.shipIds) || !source.shipIds.length) continue;
    const { flight, shipIds } = source;
    let group;
    if (flight.mode === "formation") {
      group = formations.get(flight.id);
      if (group) {
        group.conflict ||= !ctx.sameMission(group.flight, flight);
        group.shipIds.push(...shipIds);
      } else {
        group = { flight, shipIds: [...shipIds] };
        formations.set(flight.id, group);
      }
    } else {
      const authored = groupAuthorship.get(source);
      if (authored) {
        group = splits.get(authored);
        if (!group) splits.set(authored, group = { flight, shipIds: authored.shipIds, flights: new Map() });
        for (const id of shipIds) group.flights.set(id, flight);
      } else group = { flight, shipIds };
    }
    bySource.set(source, group);
    if (!Array.isArray(flight.legs)) continue;
    for (const [index, leg] of flight.legs.entries()) if (leg?.mode === "formation") {
      const key = formationKey(leg.id, index);
      let cohort = sequenceCohorts.get(key);
      if (!cohort) sequenceCohorts.set(key, cohort = { members: [], groups: new Set() });
      cohort.members.push(...shipIds);
      cohort.groups.add(group);
    }
  }
  for (const group of new Set(bySource.values())) group.continues = isContinuation(w, side, group, at, sequenceCohorts);
  let changed;
  do {
    changed = false;
    for (const { groups } of sequenceCohorts.values()) if ([...groups].some(g => !g.continues))
      for (const group of groups) if (group.continues) { group.continues = false; changed = true; }
  } while (changed);
  return bySource;
}
function validateMissionContinuation(w, ship, { flight, progress }, path = "groups[0].flight") {
  if (["translate", "crash-translate"].includes(flight.mode) && Space.layer(ship) === flight.toLayer) return;
  validateFlight(w, ship.side, ship, authoredFlight(flight), path, null, { progress });
}
function plainCopy(value, seen = new Map()) {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);
  const result = Array.isArray(value) ? [] : {};
  seen.set(value, result);
  for (const key of Object.keys(value)) result[key] = plainCopy(value[key], seen);
  return result;
}
const contactMetadataClocks = new WeakMap();
const contactMetadataClockSlots = new Array(8192);
let contactMetadataClockCursor = 0;
const measurementClockFields = ["epoch", "receivedAt", "deliveredAt", "acceptedAt", "exposureAt", "sentAt", "transmitAt"];
const provenanceClockFields = ["observedAt", "sentAt", "arrivedAt", "availableAt"];
const crossFixClockFields = ["firstRayEpoch", "lastRayEpoch"];
function clockContactMetadata(value, origin, fields, scope) {
  if (scope?.has(value)) return scope.get(value);
  const immutable = Fleet.isSnapshotRecord(value) || (devFlags.checks && Combat.isImmutablePublication(value));
  const prior = immutable ? contactMetadataClocks.get(value) : null, cached = prior?.value.deref();
  if (cached && Object.is(prior.origin, origin) && prior.fields === fields) return cached;
  const result = { ...value };
  for (const key of fields) if (Number.isFinite(result[key])) result[key] += origin;
  scope?.set(value, result);
  if (immutable) {
    Combat.freezeJSON(result);
    const old = contactMetadataClockSlots[contactMetadataClockCursor], key = old?.key.deref();
    if (key && contactMetadataClocks.get(key) === old.entry) contactMetadataClocks.delete(key);
    const entry = { origin, fields, value: new WeakRef(result) };
    contactMetadataClockSlots[contactMetadataClockCursor] = { key: new WeakRef(value), entry };
    contactMetadataClockCursor = (contactMetadataClockCursor + 1) % contactMetadataClockSlots.length;
    contactMetadataClocks.set(value, entry);
  }
  return result;
}
function contactClock(contact, origin, scope) {
  if (!origin) return contact;
  const copy = { ...contact };
  for (const key of ["epoch", "deliveredAt", "receivedAt", "createdAt", "exposureAt", "sentAt",
    "transmitAt", "extentEpoch", "lastEpoch", "lastCuedAt", "measurementEpoch", "stateEpoch", "lastOwnEchoAt"])
    if (Number.isFinite(copy[key])) copy[key] += origin;
  if (copy.measurement) {
    copy.measurement = clockContactMetadata(copy.measurement, origin, measurementClockFields, scope);
  }
  if (Number.isFinite(copy.shieldEvidence?.observedAt))
    copy.shieldEvidence = { ...copy.shieldEvidence, observedAt: copy.shieldEvidence.observedAt + origin };
  if (copy.provenance) copy.provenance = clockContactMetadata(copy.provenance, origin, provenanceClockFields, scope);
  if (copy.crossFix) copy.crossFix = clockContactMetadata(copy.crossFix, origin, crossFixClockFields, scope);
  if (copy.bands) {
    let bands = scope?.get(copy.bands);
    if (!bands) {
      bands = Object.fromEntries(Object.entries(copy.bands).map(([kind, band]) => [kind, {
        ...band, epoch: band.epoch + origin, ...(Number.isFinite(band.presentEpoch) ? { presentEpoch: band.presentEpoch + origin } : {}) }]));
      scope?.set(copy.bands, bands);
    }
    copy.bands = bands;
  }
  return copy;
}
const frameContactClocks = new WeakMap();
function frameContactClock(frame, contact, origin) {
  if (!origin) return contact;
  let scope = frameContactClocks.get(frame);
  if (!scope || scope.origin !== origin)
    frameContactClocks.set(frame, scope = { origin, contacts: new WeakMap(), metadata: new WeakMap() });
  let local = scope.contacts.get(contact);
  if (!local) scope.contacts.set(contact, local = contactClock(contact, origin, scope.metadata));
  return local;
}
function contactAliasIndex(ship, Fleet) {
  const index = new Map();
  for (const id of Object.keys(Fleet.contactAliasesOf(ship) || {})) {
    const target = Fleet.resolveContactId(ship, id);
    if (!index.has(target)) index.set(target, []);
    index.get(target).push(id);
  }
  return index;
}
function contactsFor(w, side, publication = false, includeWeaponEvidence = true) {
  Fleet.settleBubbles(w);
  if (w.contactBubbles) {
    const result = [];
    for (const group of w.contactBubbles.groups) if (group.side === side) {
      const hull = w.ships.find(s => s.id === w.contactBubbles.ids[group.members[0]]);
      if (!includeWeaponEvidence && !publication) {
        const raw = Fleet.contactsOf(hull);
        if (raw) for (const q of Object.values(raw)) {
          if (q.mergedInto || q.supersededBy || !Fleet.passiveVisible(hull, q)) continue;
          const cur = Fleet.currentContact(q, w.time);
          result.push(cur.ownerId === hull.id ? cur : { ...cur, ownerId: hull.id });
        }
      } else {
        for (const c of ctx.receiverCombatContacts(hull, [], w.time, 0, publication)) {
          const q = { ...Fleet.currentContact(c, w.time) };
          if (!w.__replayRender && includeWeaponEvidence) q.weaponEvidence = ctx.weaponEvidence(c, hull);
          result.push(q);
        }
      }
      if (publication || includeWeaponEvidence) for (let i = 1; i < group.members.length; i++) {
        const receiver = Bubbles.hullFor(w.contactBubbles, group.members[i]);
        if (!receiver?.systems.sensor?.excludeFromFusion) continue;
        const raw = Fleet.contactsOf(receiver);
        for (const id in raw) {
          const q = raw[id];
          if (!q._fusionExcluded || q.mergedInto || q.supersededBy || !Fleet.passiveVisible(receiver, q)) continue;
          result.push({ ...Fleet.currentContact(publication ? Fleet.deliveredContact(receiver, q) : q, w.time),
            ownerId: receiver.id, receiverLocal: true });
        }
      }
    }
    return result;
  }
  const own = new Set(w.ships.filter(s => s.side === side).map(s => s.id));
  const tactical = w.tacticalFrame ? w.tacticalFrame.contacts.filter(c => own.has(c.ownerId))
    .map(c => contactClock(c, w.engagement.originTime)) : [];
  const byId = new Map();
  const received = w.ships.filter(s => s.side === side).flatMap(ship =>
    Object.values(Fleet.contactsOf(ship) || {}).map(c => ({ ...c, ownerId: ship.id })));
  for (const c of [...tactical, ...w.intel[side].contacts, ...received]) {
    const ship = w.ships.find(s => s.id === c.ownerId && s.side === side);
    if (c.supersededBy || c.mergedInto || Fleet.resolveContactId(ship, c.id) !== c.id) continue;
    const key = `${c.ownerId}:${c.id}`, old = byId.get(key);
    if (!old || (Fleet.observationEpoch(c) ?? -Infinity) > (Fleet.observationEpoch(old) ?? -Infinity)) byId.set(key, c);
  }
  const aliasIndexes = new Map();
  return [...byId.values()].map(c => {
    const ship = w.ships.find(s => s.id === c.ownerId && s.side === side);
    if (!aliasIndexes.has(ship)) aliasIndexes.set(ship, contactAliasIndex(ship, Fleet));
    const aliases = aliasIndexes.get(ship).get(c.id) || [];
    const q = { ...Fleet.currentContact(c, w.time), ...(aliases.length ? { aliases } : {}),
    layer: Space.layer(c), sensorSourceId: c.sourceId ?? c.ownerId,
    ...(Number.isFinite(c.receivedAt) ? { reportAge: w.time - c.receivedAt } : {}) };
    // Replay observer facades reuse the archived projection's evidence.
    if (!w.__replayRender) q.weaponEvidence = ctx.weaponEvidence(q, w.ships.find(s => s.id === q.ownerId && s.side === side));
    delete q.sourceKey; return q; });
}
function contactMatches(contact, id) {
  return Combat.contactMatchesId(contact, id);
}
function observedContactsFor(w, side) {
  const contacts = contactsFor(w, side, true);
  // The replay contact stream retains delivered geometry, not conditional command forecasts.
  if (w.__replayRender) return contacts.map(c => Fleet.playerContact(c, w.time));
  const memos = new Map();
  return contacts.map(c => {
    const ship = w.ships.find(s => s.id === c.ownerId && s.side === side);
    if (!memos.has(ship)) memos.set(ship, {});
    return { ...Fleet.playerContact(c, w.time), weaponEvidence: c.weaponEvidence,
      ...(ship && ["track", "bearing"].includes(c.kind) ?
      { fireControl: ctx.observedFireControl(w, ship, c, contacts, {}, undefined, undefined, memos.get(ship)) } : {}) };
  });
}
// Recovery for an undeliverable receiver designation: this receiver's freshest delivered contacts and, for a
// commander fleet address, those sharing delivered origin/observation evidence with the addressed report.
// Only this side's delivered contacts are read; association is a hint, never a silent rewrite.
function receiverTargetIssue(w, side, ship, targetId, path) {
  const contacts = contactsFor(w, side);
  const result = ctx.PlayState.resolveReceiverContact(contactDecisionView(w, side, contacts), targetId, ship.id);
  return { code: result.ambiguous ? "CONTACT_ADDRESS_AMBIGUOUS" : "RECEIVER_TARGET_REQUIRED", path, shipId: ship.id,
    message: "No same-layer target estimate has been delivered to this receiver for that designation; own allies or public bodies in layer 0 are alternatives.",
    targetId, ...ContactTargeting.referenceDetails(result), acceptableContactIds: result.options.slice(0, 8).map(row => row.contact.id),
    recovery: `Choose one of acceptedForms from ${ship.id}'s delivered picture, or use an own ally or public layer-0 body. If none is delivered, retain search/fixed pointing and await a relay.` };
}
function pictureScopedShips(w, side) {
  const owners = new Map();
  for (const group of w.contactBubbles?.groups || []) if (group.side === side)
    for (const index of group.members) owners.set(w.contactBubbles.ids[index], w.contactBubbles.ids[group.members[0]]);
  return w.ships.filter(s => s.side === side).map(s => owners.has(s.id) ?
    { ...s, contactPictureOwnerId: owners.get(s.id) } : s);
}
function contactDecisionView(w, side, contacts = contactsFor(w, side)) {
  const byId = new Map(w.ships.filter(ship => ship.side === side).map(ship => [ship.id, ship]));
  return { scope: "commander", time: w.time, own: pictureScopedShips(w, side),
    contacts, intelFor: id => Fleet.receiverPicture(byId.get(id)), source: { intelligence: w.intel?.[side] } };
}
function resolveCommandContacts(w, side, command, deliveredContacts, issues) {
  const Play = ctx.PlayState, resolutions = [];
  const reject = (id, issue) => {
    if (!issues) throw ctx.commandError([issue]);
    issues.push(issue);
    return id;
  };
  let contacts = deliveredContacts, decisionView;
  const groups = (Array.isArray(command?.groups) ? command.groups : []).flatMap((group, groupIndex) => {
    if (!Array.isArray(group?.shipIds)) return [group];
    const moduleEntries = groupModuleEntries(w, side, group);
    const groupResolutionStart = resolutions.length;
    const resolved = group.shipIds.map((shipId, i) => {
      const ship = w.ships.find(s => s.id === shipId && s.side === side);
      const resolve = (id, field, combat, layer) => {
        if (typeof id !== "string") return id;
        if (field.endsWith(".contactId") && (id === "any-contact" && field.endsWith(".until.contactId") ||
            combat && ["gate", "nearest-contact"].includes(id))) return id;
        const pool = (contacts ||= contactsFor(w, side));
        decisionView ||= contactDecisionView(w, side, pool);
        const kind = field.endsWith(".cargoId") ? "cargo" : undefined;
        const ref = ContactTargeting.parseReference(id);
        const resolution = Play.resolveReceiverContact(decisionView, id, shipId, { layer, kind });
        const global = combat && !resolution.contact && !resolution.ambiguous ?
          Play.resolveReceiverContact(decisionView, id, null, { layer, kind }) : null;
        const known = global && !global.ambiguous && ref?.scope === "fleet" &&
          (global.contact || ctx.knownCombatTarget(w, side, id, pool, true));
        const reference = known && ContactTargeting.canonicalAddress(known);
        const pending = combat && !kind && !global?.ambiguous && (ref?.scope === "local" ||
          ref?.scope === "fleet" && reference === ContactTargeting.address("fleet", ref.memberId, ref.localId) &&
            !resolution.options.some(row => row.contact.id === ref.localId));
        if (resolution.ambiguous || !resolution.contact && (!ref || ref.scope !== "local" && !pending)) return reject(id, {
          code: resolution.ambiguous ? resolution.entries.length ? "CONTACT_ADDRESS_AMBIGUOUS" : "CONTACT_ALIAS_AMBIGUOUS" :
            ref?.scope === "receiver" ? "CONTACT_ADDRESS_UNAVAILABLE" : "RECEIVER_TARGET_REQUIRED",
          shipId, path: field, targetId: id,
          message: "The address does not resolve to one delivered target in the required layer for this hull.",
          recovery: "Choose one of acceptedForms from this hull's delivered picture or await a relay.",
          acceptableContactIds: resolution.options.slice(0, 8).map(row => row.contact.id),
          ...ContactTargeting.referenceDetails(resolution) });
        if (global?.ambiguous) return reject(id, { code: "CONTACT_ADDRESS_AMBIGUOUS", shipId, path: field, targetId: id,
          message: "The address matches distinct delivered hypotheses.", recovery: "Choose one of acceptedForms.",
          ...ContactTargeting.referenceDetails(global) });
        const to = resolution.contact?.id ?? (pending ? global?.reference : null) ?? id;
        if (to !== id) resolutions.push({ code: "CONTACT_ALIAS_RESOLVED", shipId, path: field, from: id, to,
          via: resolution.via });
        return to;
      };
      const rewrite = (value, path, combat = false) => {
        if (!value || typeof value !== "object") return value;
        // A formation freezes one commander-delivered objective, not per-receiver homing IDs.
        if (value.mode === "formation") return value;
        if (Array.isArray(value)) return value.map((v, i) => rewrite(v, `${path}[${i}]`, combat));
        if (value.mode === "strike") combat = true;
        return Object.fromEntries(Object.entries(value).map(([key, v]) => {
          if (["contactId", "targetId", "cargoId"].includes(key)) return [key, resolve(v, `${path}.${key}`, combat,
            key === "contactId" && value.mode === "breach-intercept" ? value.toLayer ?? 0 : undefined)];
          if (key === "targetIds" && Array.isArray(v)) {
            const ids = v.map((id, i) => resolve(id, `${path}.${key}[${i}]`, combat));
            // Several commander-visible IDs can name one receiver-local track (merged
            // evidence); keep the first priority position rather than rejecting the list.
            // A literally repeated input ID stays a duplicate for validation to name.
            const unique = new Set(v).size !== v.length ? ids : ids.filter((id, i) => typeof id !== "string" || ids.indexOf(id) === i);
            if (unique.length !== ids.length) resolutions.push({ code: "TARGET_PRIORITY_MERGED", shipId, path: `${path}.${key}`,
              from: v, to: unique, message: "Several listed IDs resolve to the same delivered track on this receiver; it keeps that track's first priority position." });
            return [key, unique];
          }
          const laser = path.endsWith(".systems") && key === "laser" ||
            path.endsWith(".moduleMissions") && ship?.inventory.some(m => m.id === key && m.type === "laser");
          return [key, rewrite(v, `${path}.${key}`, combat || laser)];
        }));
      };
      const local = moduleEntries ? { ...group, moduleMissions: Object.fromEntries(moduleEntries[i]) } : group;
      const rewritten = { ...rewrite(local, `groups[${groupIndex}]`), shipIds: [shipId] };
      const inheritedTargets = (patch, effective, path) => {
        if (!patch || typeof patch !== "object" || Array.isArray(patch) || !effective ||
          (patch.mode ?? effective.mode) !== "track" || Object.hasOwn(patch, "targetId") || Object.hasOwn(patch, "targetIds")) return;
        for (const key of ["targetId", "targetIds"]) {
          if (Object.hasOwn(patch, key) || effective[key] == null) continue;
          const value = effective[key], next = rewrite({ [key]: value }, path, true)[key];
          if (Array.isArray(value) ? value.length !== next.length || value.some((id, i) => id !== next[i]) : value !== next)
            patch[key] = next;
        }
      };
      if (ship && rewritten.systems?.laser) inheritedTargets(rewritten.systems.laser,
        ship.systems.laser, `groups[${groupIndex}].systems.laser`);
      for (const [id, patch] of Object.entries(rewritten.moduleMissions || {})) {
        const module = ship?.inventory.find(m => m.id === id && m.type === "laser");
        if (!module) continue;
        const hull = rewritten.systems?.laser || {}, prior = {
          ...(Commands.resetsModule(group, module) ? ship.systems.laser : module.mission || ship.systems.laser), ...hull };
        if (Object.hasOwn(hull, "targetId") && !Object.hasOwn(hull, "targetIds")) prior.targetIds = null;
        if (Array.isArray(hull.targetIds) && hull.targetIds.length) prior.targetId = hull.targetIds[0];
        inheritedTargets(patch, prior, `groups[${groupIndex}].moduleMissions.${id}`);
      }
      return rewritten;
    });
    if (resolutions.length === groupResolutionStart) return [group];
    if (group.shipIds.length > 1 || groupAuthorship.has(group))
      for (const part of resolved) groupAuthorship.set(part, groupAuthorship.get(group) ?? group);
    return resolved;
  });
  return { command: resolutions.length ? { ...command, groups } : command, resolutions };
}
function groupModuleEntries(w, side, group) {
  if (!Array.isArray(group?.shipIds) || group.shipIds.length < 2 || !ctx.isObject(group.moduleMissions)) return null;
  const ships = group.shipIds.map(id => w.ships.find(s => s.id === id && s.side === side));
  const patches = ships.map(() => []);
  for (const entry of Object.entries(group.moduleMissions)) {
    const owner = ships.findIndex(s => Commands.resolveOwnModule(s?.inventory, entry[0]).module);
    patches[Math.max(0, owner)].push(entry); // Unknown IDs still reach shape validation.
  }
  return patches;
}
function prepareCommandGroups(w, side, command, flightEdits = flightGroups(w, side, command)) {
  const { command: expanded, issues, expansions, sources } = expandCommandShieldStagger(w, side, command);
  return { authored: command, expanded, issues, expansions, flightEdits,
    editFor: group => flightEdits.get(sources?.get(group) ?? group) };
}
function withoutContinuedFlight(group, edit) {
  if (!edit?.continues) return group;
  const { flight, ...systems } = group;
  return systems;
}
function officerFlightEdit(w, ship, patch, command, contacts) {
  if (!patch?.flight) return { patch };
  const side = ship.side ?? ship.id[0];
  const submitted = command ?? { groups: [{ ...patch, shipIds: patch.shipIds ?? [ship.id] }] };
  const resolved = resolveCommandContacts(w, side, submitted, contacts).command;
  const source = resolved.groups?.findLast(group => group.flight && group.shipIds?.includes(ship.id));
  const edits = flightGroups(w, side, resolved), group = edits.get(source);
  const effective = withoutContinuedFlight(patch, group);
  if (effective === patch)
    return { patch: source && source.flight !== patch.flight ? { ...patch, flight: source.flight } : patch,
      group, command: resolved, edits };
  return { patch: Object.keys(effective).some(key => key !== "shipIds" &&
    (!["systems", "moduleMissions"].includes(key) || Object.keys(effective[key] ?? {}).length)) ? effective : undefined };
}
// Expand only system writes; flight installation still uses the whole authored group.
function expandCommandShieldStagger(w, side, command) {
  const groups = command?.groups;
  const stagger = g => ctx.isObject(g?.systems?.shield) && Object.hasOwn(g.systems.shield, "stagger");
  const scopedModules = g => g?.shipIds?.length > 1 && ctx.isObject(g.moduleMissions);
  if (!Array.isArray(groups) || !groups.some(g => stagger(g) || scopedModules(g)))
    return { command, issues: [], expansions: [], sources: null };
  const sources = new Map();
  const issues = [], expansions = [];
  const out = groups.flatMap((group, groupIndex) => {
    if ((!stagger(group) && !scopedModules(group)) || !Array.isArray(group.shipIds) || !group.shipIds.length) return [group];
    const ships = group.shipIds.map(id => w.ships.find(s => s.id === id && s.side === side));
    const patches = groupModuleEntries(w, side, group);
    return group.shipIds.map((shipId, i) => {
      const patch = { ...group, shipIds: [shipId] };
      if (patches) patch.moduleMissions = Object.fromEntries(patches[i]);
      const result = Commands.expandShieldStagger(ships[i] || { id: shipId }, patch, `groups[${groupIndex}].systems.shield`);
      issues.push(...result.issues); if (result.expansion) expansions.push(result.expansion);
      sources.set(result.group, group);
      return result.group;
    });
  });
  return { command: { ...command, groups: out }, issues, expansions, sources };
}
function flybyWindows(w, side) {
  const RULES = ctx.rulesFor(w);
  const result = [];
  for (const c of contactsFor(w, side)) {
    const ship = w.ships.find(s => s.id === c.ownerId && s.side === side && s.alive);
    if (!ship || c.kind !== "track" || c.stale || !Space.sameLayer(ship, c) ||
        ![c.x, c.y, c.vx, c.vy, c.epoch].every(Number.isFinite)) continue;
    const x = c.x + c.vx * (w.time - c.epoch) - ship.x, y = c.y + c.vy * (w.time - c.epoch) - ship.y;
    const vx = c.vx - ship.vx, vy = c.vy - ship.vy, a = vx * vx + vy * vy;
    const b = 2 * (x * vx + y * vy), d = b * b - 4 * a * (x * x + y * y - RULES.engagementRange ** 2);
    if (!(a > 0) || d < 0) continue;
    const entry = (-b - Math.sqrt(d)) / (2 * a), exit = (-b + Math.sqrt(d)) / (2 * a);
    if (exit <= 0 || entry > RULES.flybyLookahead || exit - entry > 180) continue;
    result.push({ shipId: ship.id, contactId: c.id, entry: w.time + Math.max(0, entry), exit: w.time + exit,
      basis: `Delivered enemy ranged track, constant velocity; <=180 s within combat range, entry within ${RULES.flybyLookahead} s. Not a promised engagement.` });
  }
  return result;
}
function commandLimits(w, side) {
  const RULES = ctx.rulesFor(w);
  const interruptPolicy = { version: "commander-floor-v2", minimumWindowSeconds: RULES.minimumCommanderWindow,
    ownChangeCoalescingSeconds: INTERRUPTS.ownChangeBatchSeconds };
  if (w.decisionCadence === "fixed-planning") {
    const { maxMidWindowWakes, fixedPlanningWindow: syncGridSeconds } = RULES;
    const midWindowWakesRemaining = maxMidWindowWakes - (w.planningSchedule?.[side]?.midWindowWakes ?? 0);
    const nextFlybyAt = (Math.floor(w.time / RULES.minimumCommanderWindow + 1e-9) + 1) * RULES.minimumCommanderWindow;
    const nextSyncAt = (Math.floor(w.time / syncGridSeconds + 1e-9) + 1) * syncGridSeconds;
    const fastUnavailableReason = side === undefined ? null : !midWindowWakesRemaining ?
      "No mid-window wakes remain in this sync-grid slot." : nextFlybyAt >= nextSyncAt ?
      "The next brief-flyby tick is the shared sync boundary; choose the sync-grid window." :
      !flybyWindows(w, side).length ?
      "No current delivered enemy ranged track qualifies for an imminent brief flyby; static encounters and passes that have ended do not qualify." : null;
    const fastAvailable = !fastUnavailableReason;
    return { minDuration: RULES.minimumCommanderWindow, maxDuration: RULES.fixedPlanningWindow, defaultDuration: RULES.fixedPlanningWindow,
      maxPreviewHorizon: RULES.maxFlightHorizon,
      durations: fastAvailable ? [RULES.minimumCommanderWindow, RULES.fixedPlanningWindow] : [RULES.fixedPlanningWindow],
      fastRequires: "delivered-flyby", fastAvailable,
      ...(!fastAvailable ? { fastUnavailableReason } : {}),
      midWindowWakesRemaining, maxMidWindowWakes, syncGridSeconds, nextSyncAt,
      maxContinueWindows: 6, interruptPolicy: { version: "own-sync-grid-v1", minimumWindowSeconds: RULES.minimumCommanderWindow } };
  }
  const extended = w.decisionCadence === "extended-tactical";
  const window = w.rules?.executionWindow;
  return { minDuration: RULES.minimumCommanderWindow, maxDuration: extended ? Math.min(window ?? Infinity, 180) : window ?? RULES.maxStrategicTurn,
    defaultDuration: extended ? Math.min(window ?? Infinity, 180) : window ?? RULES.strategicTurn,
    maxPreviewHorizon: RULES.maxFlightHorizon, interruptPolicy };
}
function validateCommandShape(w, side, command, requireAll, temporaryMissions, prepared, issues = []) {
  ctx.sideCheck(side);
  if (w.phase !== "planning") throw new Error("The match is not awaiting commands.");
  if (!command || typeof command !== "object" || Array.isArray(command) ||
    Object.keys(command).some(k => !["duration", "groups", "continue", "hold", "holdPurposes", "reconfigure", "continueWindows", "hypotheses", "patternDirectives", "wakeRules", "squadrons"].includes(k)))
    throw new Error(`Commands accept duration, groups, continue, hold, holdPurposes, reconfigure and squadrons${w.decisionCadence === "fixed-planning" ? ", plus continueWindows and wakeRules" : ""}.`);
  if (command.hypotheses !== undefined) Commands.validate(command.hypotheses, Commands.hypotheses, "hypotheses");
  if (command.patternDirectives !== undefined)
    Commands.validate(command.patternDirectives, Commands.command.properties.patternDirectives, "patternDirectives");
  if (command.continueWindows !== undefined && w.decisionCadence !== "fixed-planning")
    throw ctx.commandError([{ code: "CONTINUATION_WINDOWS", path: "continueWindows", cadence: w.decisionCadence ?? "standard",
      message: `continueWindows does not apply in this match's ${w.decisionCadence ?? "standard"} cadence.`,
      recovery: "Omit continueWindows; submit only this decision." }]);
  const limits = commandLimits(w, side), duration = command.duration ?? limits.defaultDuration, maximum = limits.maxDuration;
  if (command.duration === null || !Number.isInteger(duration) || duration < limits.minDuration || duration > maximum)
    throw ctx.commandError([{ code: "ROLLOUT_DURATION", path: "duration", actual: command.duration ?? null, min: limits.minDuration, max: maximum,
      message: `Rollout duration must be an integer from ${limits.minDuration} to ${maximum} seconds; the commander decision floor is ${limits.minDuration} simulated seconds.`,
      recovery: `Choose a duration within ${limits.minDuration}-${maximum}; flight-leg duration and preview horizon are separate controls.` }]);
  if (w.decisionCadence === "fixed-planning" && !limits.durations.includes(duration))
    throw ctx.commandError([{ code: "FLYBY_WINDOW_REQUIRED", path: "duration", actual: duration, legalDurations: limits.durations,
      message: `${duration} seconds is not currently available. ${limits.fastUnavailableReason ??
        `Only ${limits.minDuration}-second brief-flyby or ${limits.defaultDuration}-second windows are supported.`} Choose ${limits.durations.join(" or ")} seconds.`,
      recovery: `Choose duration:${limits.defaultDuration}, or read current observation.flybyWindows and revalidate a ${limits.minDuration}-second request only when your delivered evidence qualifies.` }]);
  if (command.continueWindows !== undefined && (!Number.isInteger(command.continueWindows) || command.continueWindows < 1 || command.continueWindows > 6 ||
      duration === limits.minDuration && command.continueWindows !== 1))
    throw ctx.commandError([{ code: "CONTINUATION_WINDOWS", path: "continueWindows",
      message: `Fixed planning permits 1-6 upcoming ${limits.defaultDuration}-second sync marks per side; brief-flyby requests cannot continue.`,
      recovery: `Use continueWindows:1 (default), or up to 6 with duration:${limits.defaultDuration} in fixed-planning.` }]);
  if (command.groups !== undefined && !Array.isArray(command.groups)) throw new Error("Invalid command groups.");
  const seen = new Set(), warnings = [];
  const shapeIssue = (path, message, shipId) => issues.push({ code: "COMMAND_SHAPE", path, ...(shipId ? { shipId } : {}), message,
    recovery: "Use groups containing own shipIds and flight and/or systems objects; correct the stated field." });
  for (const kind of ["continue", "hold"]) {
    if (command[kind] !== undefined && (!Array.isArray(command[kind]) || command[kind].some(id => typeof id !== "string")))
      shapeIssue(kind, `${kind} must be an explicit array of own hull IDs; wildcards are not allowed.`);
    for (const [index, id] of (Array.isArray(command[kind]) ? command[kind] : []).entries()) {
      const ship = w.ships.find(s => s.id === id && s.side === side && s.alive && s.inventory.some(m => m.hp > 0));
      if (!ship || seen.has(id)) issues.push({ code: !ship ? "INVALID_OWN_SHIP" : "DUPLICATE_SHIP", shipId: id,
        path: `${kind}[${index}]`, message: !ship ? `${id} is not a commandable own hull.` : `${id} is addressed more than once.`,
        recovery: "List each commandable own hull once, either in continue, hold or in a new-order group." });
      else seen.add(id);
    }
  }
  const statedHolds = new Set(), bareHolds = Array.isArray(command.hold) && command.hold.length ? new Set(command.hold) : null;
  if (command.holdPurposes !== undefined) {
    const held = new Set(Array.isArray(command.hold) ? command.hold : []);
    const holdIssue = (path, message, shipId) => issues.push({ code: "HOLD_PURPOSE", path, ...(shipId ? { shipId } : {}), message,
      recovery: "Use hold:[{shipIds:[held hull IDs],purpose:'why and what commits them',reviewAfterSeconds?:60-86400|untilTurn?:future turn}]; bare hull IDs remain valid." });
    if (!Array.isArray(command.holdPurposes)) holdIssue("holdPurposes", "holdPurposes must be an array.");
    for (const [index, entry] of (Array.isArray(command.holdPurposes) ? command.holdPurposes : []).entries()) {
      const path = `holdPurposes[${index}]`;
      if (!entry || typeof entry !== "object" || !Array.isArray(entry.shipIds) || !entry.shipIds.length ||
        Object.keys(entry).some(k => !["shipIds", "purpose", "reviewAfterSeconds", "untilTurn"].includes(k))) {
        holdIssue(path, "A hold purpose needs shipIds and purpose, with optional reviewAfterSeconds or untilTurn."); continue;
      }
      if (typeof entry.purpose !== "string" || !entry.purpose.trim() || entry.purpose.length > 160)
        holdIssue(`${path}.purpose`, "Purpose must be 1-160 characters.");
      if (entry.reviewAfterSeconds !== undefined && (!Number.isInteger(entry.reviewAfterSeconds) ||
        entry.reviewAfterSeconds < 60 || entry.reviewAfterSeconds > 86400))
        holdIssue(`${path}.reviewAfterSeconds`, "reviewAfterSeconds must be an integer from 60 to 86400.");
      const turn = w.planningSchedule?.[side]?.sideTurn ?? w.turn;
      if (entry.untilTurn !== undefined && (!Number.isInteger(entry.untilTurn) || entry.untilTurn <= turn))
        holdIssue(`${path}.untilTurn`, `untilTurn must be an integer after the current turn ${turn}.`);
      if (entry.untilTurn !== undefined && entry.reviewAfterSeconds !== undefined)
        holdIssue(path, "Use reviewAfterSeconds or untilTurn, not both.");
      for (const id of entry.shipIds) {
        if (typeof id !== "string" || !held.has(id)) holdIssue(`${path}.shipIds`, `${id} is not held in this command.`, typeof id === "string" ? id : undefined);
        else if (statedHolds.has(id)) holdIssue(`${path}.shipIds`, `${id} has more than one hold purpose.`, id);
        else { statedHolds.add(id); bareHolds?.delete(id); }
      }
    }
  }
  for (const [groupIndex, group] of (command.groups || []).entries()) {
    const path = `groups[${groupIndex}]`;
    if (!ctx.isObject(group)) { shapeIssue(path, "Each command group must be an object."); continue; }
    if (!Array.isArray(group.shipIds) || !group.shipIds.length) {
      shapeIssue(`${path}.shipIds`, "A group needs a nonempty shipIds array."); continue;
    }
    if (Object.keys(group).some(k => !["shipIds", "flight", "systems", "moduleMissions", "resetModuleMissions", "captain", "briefing"].includes(k)))
      shapeIssue(path, "A group accepts only shipIds, flight, systems, moduleMissions, resetModuleMissions, captain and briefing.");
    if (group.briefing !== undefined &&
        (typeof group.briefing !== "string" || !group.briefing.trim() || group.briefing.length > 1000))
      shapeIssue(`${path}.briefing`, "Use nonblank briefing text of at most 1000 characters.");
    if (group.resetModuleMissions !== undefined && (!Array.isArray(group.resetModuleMissions) || !group.resetModuleMissions.length ||
        group.resetModuleMissions.some(k => !Commands.permits(null, "resetKind", k)) || new Set(group.resetModuleMissions).size !== group.resetModuleMissions.length))
      issues.push({ code: "MODULE_RESET", path: `${path}.resetModuleMissions`,
        message: "resetModuleMissions lists distinct system kinds (laser, shield) whose per-module overrides return to the hull default.",
        recovery: "Use resetModuleMissions:['shield'] (or ['laser','shield']); to clear single modules use moduleMissions:{ID:null}." });
    if (requireAll && !Commands.hasOrder(group))
      shapeIssue(path, "A group needs an order; use continue:[...shipIds] to retain standing orders.");
    const validSystems = !Object.hasOwn(group, "systems") || ctx.isObject(group.systems);
    if (!validSystems) shapeIssue(`${path}.systems`, "A systems patch must be an object, not null or an array.");
    const projectableTasks = !["sensor", "deceiver"].some(type => {
      const groups = group.systems?.[type]?.groups;
      return groups != null && (!Array.isArray(groups) || groups.some(g => !Array.isArray(g?.moduleIds)));
    });
    for (const id of group.shipIds) {
      if (typeof id !== "string") { shapeIssue(`${path}.shipIds`, "Ship IDs must be strings."); continue; }
      const ship = w.ships.find(s => s.id === id && s.side === side && s.alive && s.inventory.some(m => m.hp > 0));
      const compatibleHold = Commands.canHoldWithGroup(group) && statedHolds.delete(id) ||
        ship && bareHolds?.has(id) && !Commands.hasOrder({ ...group, captain: undefined, briefing: undefined }) &&
        (group.captain === undefined ? group.briefing !== undefined : ctx.isObject(group.captain) &&
          !Commands.effectiveCaptainDirective(ship, group).policyChanged) && bareHolds.delete(id);
      if (!ship || seen.has(id) && !compatibleHold) {
        issues.push({ code: !ship ? "INVALID_OWN_SHIP" : "DUPLICATE_SHIP",
        shipId: id, path: `groups[${groupIndex}].shipIds`, message: !ship ? `${id} is not a surviving own ship.` : `${id} is commanded more than once.`,
        recovery: !ship ? "Use an editable surviving ID from observation.own." : "Combine this ship's changes into one group." });
        continue;
      }
      seen.add(id);
      const priorIssues = issues.length;
      const addHullIssues = (error, path) => {
        if (error.issues) issues.push(...error.issues.map(issue => issue.shipId ? issue : { ...issue, shipId: id }));
        else if (path && error.name !== "TypeError") shapeIssue(path, error.message, id);
        else throw error;
      };
      if (group.captain !== undefined) {
        const addCaptainIssues = error => {
          if (error.code !== "INVALID_COMMAND" && !String(error.code || "").startsWith("CAPTAIN_")) throw error;
          if (error.issues?.length) for (const issue of error.issues)
            issues.push({ ...issue, code: error.code, shipId: id, path: `${path}.captain${issue.path ? "." + issue.path : ""}`,
              message: `${issue.path ? `captain.${issue.path}: ` : ""}${issue.message}${issue.actual !== undefined ? ` (got ${formatScalar(issue.actual)})` : ""}` });
          else shapeIssue(`${path}.captain${error.field ? "." + error.field : ""}`, error.message, id);
        };
        try {
          ctx.Captains.validateProgram(group.captain);
          ctx.CaptainOrders.validateHardware(group.captain, ship);
          if (group.captain.doctrines) {
            const packet = ctx.Captains.observation(w, ctx.systemApi, ship);
            ctx.Captains.validateDoctrines(group.captain, packet, patch =>
              validateCommands(w, side, ctx.Captains.commandFor(id, patch), { assess: false }));
          }
          for (const [optionIndex, option] of (group.captain.watch?.options || []).entries()) {
            if (option.action || option.doctrine !== undefined) continue;
            try { validateCommands(w, side, ctx.Captains.commandFor(id, option.change), { assess: false }); }
            catch (error) {
              if (error.code !== "INVALID_COMMAND") throw error;
              shapeIssue(`${path}.captain.watch.options[${optionIndex}].change`, error.issues?.[0]?.message || "Captain option is invalid.", id);
            }
          }
          for (const response of group.captain.responses) {
            try { validateCommands(w, side, ctx.Captains.commandFor(id, response.orders), { assess: false }); }
            catch (error) { addCaptainIssues(error); }
          }
        } catch (error) { addCaptainIssues(error); }
      }
      for (const kind of Array.isArray(group.resetModuleMissions) ? group.resetModuleMissions : [])
        if (["laser", "shield"].includes(kind) && !ship.inventory.some(m => m.type === kind))
          issues.push({ code: "MODULE_RESET", shipId: id, path: `${path}.resetModuleMissions`,
            message: `${id} has no ${kind} hardware to reset.`, recovery: `Remove '${kind}' from resetModuleMissions for ${id}.` });
      if (group.moduleMissions !== undefined) {
        if (!ctx.isObject(group.moduleMissions)) shapeIssue(`${path}.moduleMissions`, "Module missions must be an object keyed by owned hardware IDs.", id);
        else for (const [moduleId, mission] of Object.entries(group.moduleMissions)) {
          const { module: m } = Commands.resolveOwnModule(ship.inventory, moduleId, { accepts: type => Commands.permits(null, "mission", type) });
          if (!m || ["sensor", "deceiver"].includes(m.type) &&
              !Commands.resolveOwnModule([m], moduleId, { live: true, excludePayload: true }).module) {
            shapeIssue(`${path}.moduleMissions.${moduleId}`, "Use an owned sensor, shield, laser, capture or deceiver module ID.", id); continue;
          }
          try {
            if (["sensor", "deceiver"].includes(m.type)) {
              const { type } = m;
              if (mission !== null) Commands.validate(mission, Commands.capability.moduleMissionSettings[type], `${path}.moduleMissions.${moduleId}`);
              // Invalid group membership cannot be projected; the systems checks below diagnose it.
              if (!projectableTasks) continue;
              const orders = { ...ship.systems, [type]: ctx.planDoctrineMissions(ship, group, {}).hull[type].next };
              ctx.validateSystems(w, orders, modelBody(ship), `${path}.moduleMissions.${moduleId}`);
              const task = Combat.taskGroups(modelBody(ship), type, orders).find(g => g.moduleIds.includes(moduleId));
              const previous = Combat.taskGroups(modelBody(ship), type).find(g => g.moduleIds.includes(moduleId));
              if (task.targetId && (task.targetId !== previous?.targetId || task.mode !== previous?.mode) &&
                  ctx.systemPointing(ship, { ...task, mode: "track" }, w.time, contactsFor(w, side), w.bodies, w.ships).unresolved)
                issues.push(receiverTargetIssue(w, side, ship, task.targetId, `${path}.moduleMissions.${moduleId}.targetId`));
              if (type === "deceiver" && task.signalTargetId !== previous?.signalTargetId &&
                  !Commands.resolveOwnHull(w.ships, task.signalTargetId, { side, receiver: ship, sameLayer: true }).ship)
                shapeIssue(`${path}.moduleMissions.${moduleId}.signalTargetId`, "Deception assignment requires a same-layer ally.", id);
            } else if (m.type === "capture") {
              if (temporaryMissions) {
                issues.push(ctx.temporaryCaptureIssue(ship, `${path}.moduleMissions.${moduleId}`)); continue;
              }
              if (mission === null) continue;
              const before = issues.length;
              for (const field of ["moduleId", "emergencyPower"]) if (Object.hasOwn(mission, field))
                issues.push({ code: "MODULE_TASK_FIELD", shipId: id, path: `${path}.moduleMissions.${moduleId}.${field}`,
                  message: `${field} is not a module task control.`,
                  recovery: field === "moduleId" ? "Select the capture module with the moduleMissions key; use mode, bodyId or cargoId." :
                    "Put emergencyPower on the hull flight (orbit/capture/burn); module tasks never guide or power the hull." });
              if (issues.length !== before) continue;
              validateFlight(w, side, ship, { ...mission, moduleId }, `${path}.moduleMissions.${moduleId}`);
            } else {
              if (mission === null) continue;
              if (!ctx.isObject(mission)) throw ctx.commandError([{ code: "MODULE_MISSION_OBJECT", shipId: id,
                path: `${path}.moduleMissions.${moduleId}`, message: "Hardware mission must be an object, or null to clear this module's override.",
                recovery: `Use moduleMissions:{"${moduleId}":{enabled:false}} to disable, moduleMissions:{"${moduleId}":null} to return it to the hull default, or omit it to retain its mission.` }]);
              Commands.validate(mission, Commands.settings[m.type], `${path}.moduleMissions.${moduleId}`);
              const orders = clone(ship.systems); orders[m.type] = ctx.groupModuleMission(ship, m, { ...group, moduleMissions: { [moduleId]: mission } });
              if (m.type === "laser") ctx.requireEliminateTarget(w, side, ship, orders.laser, `${path}.moduleMissions.${moduleId}`);
              ctx.validateSystems(w, orders, modelBody(ship), `${path}.moduleMissions.${moduleId}`);
              if (m.type === "laser" && orders.laser.mode === "track" &&
                (mission.firePolicy !== undefined || mission.targetId !== undefined || mission.targetIds !== undefined || mission.mode !== undefined))
                ctx.validateEliminateTarget(w, side, ship, orders.laser, `${path}.moduleMissions.${moduleId}`);
              if (m.type === "shield" && orders.shield.targetId &&
                  ctx.systemPointing(ship, { ...orders.shield, mode: "track" }, w.time, contactsFor(w, side), w.bodies, w.ships).unresolved) {
                const issue = receiverTargetIssue(w, side, ship, orders.shield.targetId, `${path}.moduleMissions.${moduleId}.targetId`);
                const previous = m.mission || ship.systems.shield;
                if (previous.targetId === orders.shield.targetId && previous.mode === orders.shield.mode)
                  warnings.push({ ...issue, code: "TARGET_UNRESOLVED", blocking: false, fallback: "full-circle-coverage" });
                else issues.push(issue);
              }
            }
          } catch (error) { addHullIssues(error, `${path}.moduleMissions.${moduleId}`); }
        }
      }
      if (Object.hasOwn(group, "flight")) {
        const candidate = { ...ship, systems: clone(ship.systems) };
        let projected = true;
        try {
          if (validSystems && group.systems) for (const [key, patch] of Object.entries(group.systems))
            if (ctx.isObject(patch) && candidate.systems[key]) candidate.systems[key] = ctx.patchSystemOrder(candidate.systems[key], patch);
        } catch (error) {
          if (error.name === "TypeError") throw error;
          projected = false; // The system block below reports the invalid patch.
        }
        if (projected) try {
          const field = `groups[${groupIndex}].flight`;
          if (prepared.editFor(group)?.continues)
            validateMissionContinuation(w, candidate, continuingGuidance(ship), field);
          else {
            const progress = captureSequenceProgress(ship, group.flight);
            validateFlight(w, side, candidate, group.flight, field, null, progress && { progress, activeOnly: true });
          }
        }
        catch (error) { addHullIssues(error); }
      }
      if (validSystems && group.systems) {
        try {
          for (const field of ["navigation", "launch"]) if (Object.hasOwn(group.systems, field))
            issues.push({ code: "SYSTEM_CONTROL_UNAVAILABLE", shipId: id, path: `${path}.systems.${field}`,
              message: `${field} is not a Relic Run systems control.`,
              recovery: field === "navigation" ? "Use flight with coast, burn, orbit, waypoint, intercept or a sequence." :
                "Use reconfigure kind:'separate' with exact drive/warhead module IDs and a strike or intercept flight. Systems controls are sensor, shield, deceiver and laser." });
          if (Object.keys(group.systems).some(k => k !== "surfaceAvoidance" && !Object.hasOwn(ship.systems, k))) throw new Error("Unknown system.");
          const orders = clone(ship.systems), defaults = Game.defaultOrders();
          for (const [key, fields] of Object.entries(group.systems)) {
            if (["navigation", "launch"].includes(key)) continue;
            if (key === "surfaceAvoidance") {
              ctx.validateSurfaceSetting(w, ship, fields, `${path}.systems.${key}`);
              continue;
            }
            if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error("System patches must be objects.");
            if (key === "deceiver") Commands.validate(fields, Commands.systems.properties.deceiver, `${path}.systems.deceiver`);
            const extra = key === "sensor" ? ["groups", "schedule", "policy", "focusWidth", "pinExpiresAt", "excludeFromFusion"] :
              key === "deceiver" ? ["groups", "schedule", "concealBands", "projectBands", "allocation", "bearingOffset"] :
              key === "laser" ? ["firePolicy", "targetIds", "maxEvidenceAge", "pinExpiresAt"] : [];
            if (Object.keys(fields).some(k => !Object.hasOwn(orders[key], k) &&
              !Object.hasOwn(defaults[key], k) && !extra.includes(k))) throw new Error(`Unknown ${key} field.`);
            orders[key] = ctx.patchSystemOrder(orders[key], fields);
          }
          ctx.requireEliminateTarget(w, side, ship, orders.laser, `${path}.systems.laser`);
          ctx.validateSystems(w, orders, modelBody(ship), `${path}.systems`);
          if (orders.laser.mode === "track" && group.systems.laser &&
            ["firePolicy", "targetId", "targetIds", "mode"].some(k => Object.hasOwn(group.systems.laser, k)))
            ctx.validateEliminateTarget(w, side, ship, orders.laser, `${path}.systems.laser`);
          for (const key of Object.keys(group.systems)) {
            if (!["sensor", "deceiver", "shield", "laser"].includes(key)) continue;
            const parts = ["sensor", "deceiver"].includes(key) ? Combat.taskGroups({ ...modelBody(ship), orders }, key) : [orders[key]];
            const previousParts = ["sensor", "deceiver"].includes(key) ? Combat.taskGroups(modelBody(ship), key) : [ship.systems[key]];
            for (const [partIndex, p] of parts.entries()) {
              const previous = previousParts.find(old => old.id === p.id &&
                sameStringList(old.moduleIds, p.moduleIds));
              const partPath = `${path}.systems.${key}${orders[key].groups ? `.groups[${partIndex}]` : ""}`;
              if (key !== "laser" && p.targetId &&
                ctx.systemPointing(ship, { ...p, mode: "track" }, w.time, contactsFor(w, side), w.bodies, w.ships).unresolved) {
                const issue = receiverTargetIssue(w, side, ship, p.targetId, `${partPath}.targetId`);
                if (p.targetId === previous?.targetId && p.mode === previous.mode)
                  warnings.push({ ...issue, code: "TARGET_UNRESOLVED", blocking: false, fallback: "full-circle-coverage" });
                else issues.push(issue);
              }
              if (key === "deceiver" && p.signalTargetId !== previous?.signalTargetId &&
                  !Commands.resolveOwnHull(w.ships, p.signalTargetId, { side, receiver: ship, sameLayer: true }).ship)
                shapeIssue(`${partPath}.signalTargetId`, "Deception assignment requires a same-layer ally.", id);
            }
          }
        } catch (error) { addHullIssues(error, `${path}.systems`); }
      }
      if (!temporaryMissions && issues.length === priorIssues && (group.systems || group.moduleMissions || group.resetModuleMissions) &&
          (ship.missionLayers && Object.keys(ship.missionLayers).length || ship.inventory.some(m => m.taskLayers || m.missionLayers))) {
        try { ctx.validateStandingMissionPatch(w, ship, group, path); }
        catch (error) { addHullIssues(error); }
      }
    }
  }
  if (requireAll) for (const ship of w.ships.filter(s => s.side === side && s.alive && s.inventory.some(m => m.hp > 0))) {
    if (seen.has(ship.id)) continue;
    issues.push({ code: "SHIP_UNADDRESSED", shipId: ship.id, path: "continue", standing: Commands.standingOrderSummary(ship, w.time),
      message: `${ship.id} awaits an explicit order or continue acknowledgement.`,
      recovery: `Add "${ship.id}" to command.continue or give it a new order in command.groups.`,
      correctiveCall: { tool: "draft_edit", continue: [ship.id] } });
  }
  if (issues.length) throw ctx.commandError(issues);
  return { valid: true, duration, ...(warnings.length ? { warnings } : {}) };
}
function continuousGoalKind(flight) {
  if (flight?.mode === "translate") return "arrival";
  if (["orbit", "waypoint", "station"].includes(flight?.mode) || flight?.mode === "rendezvous" && !flight.shipId) return "goal";
  if (flight?.mode === "capture") return "operation";
  return null;
}
function operationApproach(flight, fix) {
  if (continuousGoalKind(flight) !== "operation") return null;
  const bodyId = flight.bodyId || (flight.mode === "capture" && !flight.cargoId && fix?.kind === "body" ? fix.bodyId : null);
  return bodyId ? { ...flight, mode: "orbit", bodyId } : null;
}
function validateSubmission(w, side, command) {
  return validateCommands(w, side, command, { requireAll: true, watchAdmission: true });
}
function finishPlanning(work) {
  let step;
  do { step = work.next(); } while (!step.done);
  return step.value;
}
async function finishPlanningAsync(work, signal) {
  for (;;) {
    signal?.throwIfAborted();
    const start = Date.now();
    do {
      const step = work.next();
      if (step.done) return step.value;
    } while (Date.now() - start < 8);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}
function validateSubmissionAsync(w, side, command, { signal } = {}) {
  return finishPlanningAsync(validateCommandsWork(w, side, command, { requireAll: true, watchAdmission: true }), signal);
}
function commandTargetSources(w, side, command) {
  const pool = contactsFor(w, side), targetSources = [];
  const Play = ctx.PlayState, view = contactDecisionView(w, side, pool);
  for (const [groupIndex, group] of (command.groups || []).entries()) for (const id of group.shipIds || []) {
    const ship = w.ships.find(s => s.id === id && s.side === side);
    if (!ship) continue;
    const missions = [
      ...(group.systems?.laser ? [{ ...ctx.patchSystemOrder(ship.systems.laser, group.systems.laser), path: `groups[${groupIndex}].systems.laser` }] : []),
      ...Object.entries(group.moduleMissions || {}).filter(([id, patch]) => patch && ship.inventory.some(m => m.id === id && m.type === "laser"))
        .map(([id]) => ({ ...ctx.groupModuleMission(ship, ship.inventory.find(m => m.id === id), group),
          path: `groups[${groupIndex}].moduleMissions.${id}` })),
    ];
    for (const mission of missions) if (mission.mode === "track")
      for (const targetId of mission.targetIds || [mission.targetId]) {
        const target = Play.resolveReceiverContact(view, targetId, ship.id).contact;
        targetSources.push({ shipId: id, targetId, path: mission.path, ...ctx.targetSource(ship, target, w.time, true),
          ...(ctx.weaponEvidence(target, ship).designationEligible ? {} : { warning: "STANDING_TARGET_PENDING",
            recovery: "Keep the standing intent or acquire a usable own/relayed ranged enemy estimate; fire gates still apply." }) });
      }
    for (const [legIndex, flight] of (group.flight?.mode === "sequence" ? group.flight.legs : [group.flight]).entries())
      if (flight?.mode === "strike") {
        const targetId = flight.cargoId || flight.contactId;
        const target = Play.resolveReceiverContact(view, targetId, ship.id,
          { kind: flight.cargoId ? "cargo" : undefined }).contact;
        targetSources.push({ shipId: id, targetId,
          path: `groups[${groupIndex}].flight${group.flight.mode === "sequence" ? `.legs[${legIndex}]` : ""}`,
          ...ctx.targetSource(ship, target, w.time, true),
          ...(!target || target.kind !== "track" && target.kind !== "cargo" || w.time - Combat.contactEvidenceEpoch(target) > 180 ?
            { warning: "STANDING_TARGET_PENDING", recovery: "Strike coasts until a usable delivered track is available." } : {}) });
      }
  }
  return targetSources;
}
const detachedPlanningPictures = new WeakSet();
function scopedPlanningSchedule(w, side) {
  const row = w.planningSchedule?.[side];
  return row && { [side]: { sideTurn: row.sideTurn, midWindowWakes: row.midWindowWakes, wakeRules: row.wakeRules } };
}
function planningEvidenceWorld(w, side) {
  if (detachedPlanningPictures.has(w)) return w;
  const copies = new Map();
  const view = { ...w, ...(w.planningSchedule && { planningSchedule: scopedPlanningSchedule(w, side) }),
    contactBubbles: w.contactBubbles ? Bubbles.detach(w.contactBubbles) : Bubbles.create(),
    ships: w.ships.map(ship => Fleet.detachForPlanning(ship, ship.side === side, copies)) };
  detachedPlanningPictures.add(view);
  return view;
}
function authoredFlightMembers(command, shipId, fallback) {
  const rows = command?.groups ?? [], group = rows.findLast(row => row.flight && row.shipIds?.includes(shipId));
  if (group?.flight.mode === "formation") return rows.filter(row =>
    row.flight?.mode === "formation" && row.flight.id === group.flight.id).flatMap(row => row.shipIds ?? []);
  if (group?.flight.mode === "sequence") {
    const members = new Set(group.shipIds);
    for (const [index, leg] of group.flight.legs.entries()) if (leg.mode === "formation")
      for (const row of rows) if (row.flight?.legs?.[index]?.mode === "formation" && row.flight.legs[index].id === leg.id)
        for (const id of row.shipIds) members.add(id);
    return [...members];
  }
  return group?.shipIds ?? fallback ?? [shipId];
}
// Planning scopes own their mutable hulls. Packets supply evidence and cargo;
// live hulls, when available, supply the whole physical record and controller.
function planningProjection(source, receiverScope, draft, { browser = false } = {}) {
  if (typeof receiverScope === "string")
    return browser ? { world: browserPlanningWorld(source, receiverScope) } :
      finishPlanning(planningProjectionWork(source, receiverScope, draft));
  if (source.ships) {
    const { live, patch, effectivePatch, stage, flightContext } = receiverScope;
    const edit = effectivePatch ? { patch, ...flightContext } : officerFlightEdit(source, live, patch, draft);
    return { patch: edit.patch, ship: stage ? planningPolicyHull(source, live, edit) : live };
  }
  const { side = source.side ?? source.own?.side ?? source.own?.id?.[0] ?? source.own?.[0]?.side, live, guidance, fleet, patch, classify, world: envelope,
    retainPolicy = false, makeWorld = false, allowDraftShape = false, admission = false } = receiverScope;
  const receiver = !Array.isArray(source.own);
  const supplied = fleet ?? (receiver ? [live ?? source.own] : source.own);
  const ownId = receiver ? source.own.id : live?.id;
  const publicInputs = Commands.publicPlanningInputs(source);
  const intelligence = source.intelligence ?? {};
  const contacts = source.contacts ?? [];
  const operations = [], scoped = new Set(supplied.map(ship => ship.id)), participants = new Set(scoped);
  if (receiver) {
    const links = flight => {
      if (flight?.mode === "sequence") for (const leg of flight.legs) links(leg);
      if (flight?.shipId) participants.add(flight.shipId);
      for (const id of flight?._group ?? []) participants.add(id);
    };
    const standing = live ?? source.own;
    links(standing.flight);
    for (const id of standing.flightGroup ?? []) participants.add(id);
    if (source.own.docking?.targetId) participants.add(source.own.docking.targetId);
    for (const id of authoredFlightMembers(draft, ownId)) participants.add(id);
    for (const group of draft?.groups ?? []) if (group.shipIds?.includes(ownId)) links(group.flight);
  }
  let unavailable = receiverScope.unavailable;
  for (const op of draft?.reconfigure ?? []) {
    if (receiver && !participants.has(op.shipId) && !participants.has(op.targetId)) continue;
    if (receiver && (!scoped.has(op.shipId) || op.targetId && !scoped.has(op.targetId))) {
      unavailable ||= "receiver-peer-state-unavailable";
      continue;
    }
    operations.push(op);
    if (op.childId) { scoped.add(op.childId); participants.add(op.childId); }
  }
  const delivered = ship => Fleet.projectPlanningIntel(source, ship, receiver, ownId, contacts, intelligence);
  if (classify) {
    const ships = receiver ? supplied.map(ship => {
      const copyShip = { ...ship };
      Fleet.setProjectedIntel(copyShip, delivered(ship));
      return copyShip;
    }) : supplied;
    const ship = ships.find(ship => ship.id === live.id) ?? live;
    let edit = { patch };
    if (patch?.flight) {
      const groupIds = authoredFlightMembers(draft, ship.id, patch.shipIds);
      if (receiver && groupIds.some(id => !scoped.has(id))) {
        unavailable ||= !ship.interceptPlan && activeFlightNeedsArc(ship, source.time) ?
          "standing-guidance-unavailable" : "receiver-peer-state-unavailable";
        const { flight, shipIds, systems, moduleMissions, ...rest } = patch;
        edit.patch = Object.keys(rest).length || Object.keys(systems ?? {}).length || Object.keys(moduleMissions ?? {}).length ?
          { shipIds: [ship.id], systems, moduleMissions, ...rest } : undefined;
      } else edit = officerFlightEdit({ time: source.time, ships }, ship, patch, draft, contacts);
    }
    if (receiver && !edit.patch?.flight && !ship.interceptPlan && activeFlightNeedsArc(ship, source.time))
      unavailable ||= "standing-guidance-unavailable";
    if (missingEvasionIdentity(ship, edit.patch?.flight))
      unavailable ||= "GUIDANCE_INPUT_UNAVAILABLE";
    const intel = delivered(ship);
    const packet = { time: source.time, own: live, bodies: source.bodies, public: publicInputs,
      contacts: receiver ? contacts : [...contacts.filter(contact => contact.ownerId === live.id), ...Object.values(intel?.contacts ?? {})],
      intelligence: receiver ? intelligence : Fleet.planningIntelligence(ship, intel) };
    let staged = live, world;
    if (edit.patch && !unavailable) {
      ({ world } = planningProjection(packet, { live, retainPolicy: true }));
      try { staged = planningPolicyHull(world, world.ships[0], { ...edit, fleet: ships, contacts }); }
      catch (error) {
        if (error.code !== "INVALID_COMMAND") throw error;
        unavailable = error.issues?.[0]?.code ?? error.code;
      }
    }
    return { patch: edit.patch, unavailable, packet, staged, world };
  }
  if ((!receiver || fleet) && !operations.length && !makeWorld)
    return { ships: supplied, unavailable, public: publicInputs };
  const seed = envelope ?? ctx.create(0, 0), { rules, objectives, publicRelicSites, timeLimit, rolloutWindow, decisionCadence } = publicInputs;
  const w = { ...seed, time: source.time, phase: "planning", mode: "strategic", engagement: null, tacticalFrame: null,
    decisionCadence: decisionCadence ?? seed.decisionCadence,
    bodies: clone(source.bodies ?? []), rules: { ...seed.rules, ...rules, timeLimit: timeLimit ?? rules?.timeLimit },
    skirmish: rules?.scenario && clone(rules.scenario),
    objectives: { ...seed.objectives, total: objectives.total ?? seed.objectives.total,
      target: objectives.target ?? seed.objectives.target, score: { ...seed.objectives.score, ...objectives.score } },
    publicStartingSites: clone(publicRelicSites), forecastRolloutWindow: rolloutWindow, sites: {},
    intel: freshPlanningIntel(), events: [], fleetRadio: { pending: [], published: {} },
    history: {}, moduleHistory: {}, contactBubbles: undefined, localCouplings: {} };
  const slots = Object.fromEntries(supplied.map(ship => {
    const cargo = receiver && ship.id === ownId ? source.own : ship;
    return [ship.id, cargo.cargoSlots ?? cargo.cargoModules ?? []];
  }));
  w.ships = supplied.map(ship => {
    const hull = Combat.copyPublication(Fleet.withoutIntel(ship), Fleet.isSnapshotRecord);
    const evidence = Fleet.planningHullEvidence(ship, !!(envelope && live === ship), delivered(ship));
    Fleet.installPlanningIntel(hull, evidence);
    hull.side ||= side;
    hull.alive ??= true;
    hull.layer = Space.layer(hull);
    if (hull.flightGroup && hull.flight && !hull.flight._group) hull.flight._group = hull.flightGroup.slice();
    delete hull.flightGroup;
    if (receiver && ship.id === ownId) {
      if (source.own.flightTemporarilyAmended || ship.flightLayers) hull.flightTemporarilyAmended = true;
      copyPlanningGuidance(hull, ship, guidance, source.time);
      if (!retainPolicy) {
        delete hull.captain;
        delete hull.captainReview;
      }
      delete hull.captainTrace;
      delete hull.captainClocks;
    }
    Fleet.ensure(hull);
    return hull;
  });
  if (receiver) Object.assign(w.intel[side], ctx.forecastReceiverEvidence(intelligence.survey, intelligence, contacts, ownId));
  else w.intel[side].contacts = clone(contacts);
  if (w.objectives.total === 1) w.relics = undefined;
  Object.assign(w, ctx.systemApi.forecastOwnCargo(w, side, slots));
  // Only own pair coupling is supplied; geometry and ordered topology are still checked by reconfigure.
  for (const hull of supplied) for (const member of hull.localFleet?.members ?? [])
    if (member.sameFleet && member.dwell > 0)
      w.localCouplings[[hull.id, member.shipId].sort().join("|")] = { since: w.time - member.dwell };
  if (admission) {
    let command = draft ?? { groups: [] };
    if (receiver) {
      command = { ...command, groups: (command.groups ?? []).filter(group =>
        group.shipIds?.some(id => scoped.has(id))) };
      if (command.reconfigure !== undefined) command.reconfigure = operations;
      for (const key of ["continue", "hold"]) if (Array.isArray(command[key]))
        command[key] = command[key].filter(id => scoped.has(typeof id === "string" ? id : id.shipId));
    }
    return { world: w, command, unavailable };
  }
  if (operations.length) {
    try { ctx.reconfigure(w, side, operations); }
    catch (error) {
      if (!allowDraftShape || error.code !== "INVALID_COMMAND") throw error;
      // Keep draft ownership editable, but do not use impossible topology for trajectory inputs.
      return { ships: Commands.projectTopology(supplied, { reconfigure: operations }),
        unavailable: error.issues?.[0]?.code ?? error.code, public: publicInputs };
    }
  }
  for (const ship of w.ships) {
    ship.cargoSlots = ctx.ownCargoSlots(w, ship);
    ship.cargoModules = ship.cargoSlots.map(slot => slot.moduleId);
    ship.mass = mass(ship);
    ship.acceleration = acceleration(ship);
    ship.effectiveSensors = ship.systems?.sensor?.groups;
  }
  return { world: w, ships: w.ships, unavailable, public: publicInputs };
}
function browserPlanningWorld(w, side) {
  // The forecast needs own physical state, delivered evidence and public rules,
  // not a redacted copy of the authority's world or execution journals.
  const select = (record, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(record, key))
    .map(key => [key, record[key]]));
  const hulls = w.ships.filter(ship => ship.side === side), ids = new Set(hulls.map(ship => ship.id));
  const contact = Fleet.planningContact;
  const contacts = rows => Object.fromEntries(Object.entries(rows ?? {}).map(([id, row]) => [id, contact(row)]));
  const pictures = new Map(), ships = hulls.map(ship => {
    const picture = Fleet.receiverPicture(ship);
    if (picture && !pictures.has(picture)) {
      const { survey } = picture;
      const { originals, ...mobile } = survey?.mobile ?? {};
      pictures.set(picture, {
        ...select(picture, ["bearings", "operations", "contactAliases", "originContacts", "captureStatus"]),
        contacts: Object.fromEntries(Object.entries(picture.contacts ?? {}).map(([id, row]) =>
          [id, contact(Fleet.deliveredContact(ship, row))])),
        retiredContacts: contacts(picture.retiredContacts),
        ...(survey && { survey: { ...survey, ...(survey.mobile && { mobile }) } }),
      });
    }
    // The serial is derived reversibly from the shared hazard seed. Preview
    // models heat and risk, not the hidden draw; exact evasive guidance stays on the server.
    const { captainReview, fireControlBaseline, receiverIdentityCounters, ...own } = Fleet.withoutIntel(ship);
    const result = { ...own, inventory: ship.inventory.map(({ serial, overdriveExposure, ...module }) => module) };
    Fleet.setProjectedIntel(result, { ...pictures.get(picture), friendly: Fleet.friendliesOf(ship) });
    return result;
  });
  let contactBubbles;
  if (w.contactBubbles) {
    const table = w.contactBubbles, indexes = new Map();
    table.ids.forEach((id, i) => { if (ids.has(id)) indexes.set(i, indexes.size); });
    // Keep own join/split hysteresis without exposing global registration or allocation order.
    const groups = table.groups.filter(group => group.side === side).map((group, i) => ({
      id: i + 1, side, root: indexes.get(group.root), members: group.members.map(index => indexes.get(index)),
    }));
    const membership = Array(indexes.size).fill(-1);
    for (const group of groups) for (const index of group.members) membership[index] = group.root;
    const own = [...indexes.keys()];
    contactBubbles = { ids: own.map(i => table.ids[i]), edges: own.map(i => own.map(j => table.edges[i]?.[j] ?? 0)),
      groups, membership, sequences: own.map(() => 0), nextId: groups.length + 1, tick: table.tick };
  }
  const patterns = w.patterns?.instances.filter(row => row.side === side);
  const definitions = patterns && new Set(patterns.map(row => row.defId));
  const strikes = w.strikes?.instances.filter(row => row.side === side);
  const intel = w.intel[side], ownIntel = {
    ...select(intel, ["bearings", "candidates", "fix", "bodyEvidence", "localSites", "securedSites", "settlement"]),
    contacts: intel.contacts.map(contact),
  };
  for (const key of ["anchored", "mobile"]) if (intel[key]) {
    const { originals, ...channel } = intel[key];
    ownIntel[key] = channel;
  }
  return {
    ...select(w, ["schemaVersion", "rulesVersion", "time", "turn", "phase", "mode", "decisionCadence",
      "rules", "objectiveVisibility", "deploymentBudgetPolicy", "objectives", "publicStartingSites", "bodies",
      "skirmish", "signalPropagation", "signalStrategy", "forecastRolloutWindow"]),
    ...(w.planningSchedule && { turn: w.planningSchedule[side].sideTurn, planningSchedule: scopedPlanningSchedule(w, side) }),
    gateways: Space.SCALES.flatMap((_, layer) => Space.gateways(layer, w)),
    ships, intel: { [side]: ownIntel }, contactBubbles,
    usedShipIds: w.usedShipIds?.filter(id => ids.has(id) || id.startsWith(`${side}-`)),
    localCouplings: Object.fromEntries(Object.entries(w.localCouplings ?? {}).filter(([key]) =>
      key.split("|").every(id => ids.has(id)))),
    ...(patterns?.length && { patterns: { format: w.patterns.format, instances: patterns,
      definitions: w.patterns.definitions.filter(row => definitions.has(row.id)) } }),
    ...(strikes?.length && { strikes: { format: w.strikes.format, instances: strikes } }),
    ...(w.squadrons && { squadrons: { format: w.squadrons.format, nextBySide: { [side]: w.squadrons.nextBySide?.[side] },
      items: w.squadrons.items.filter(row => row.side === side) } }),
    ...(w.engagement && { engagement: { originTime: w.engagement.originTime,
      shipIds: w.engagement.shipIds?.filter(id => ids.has(id)), config: { blastRadius: w.engagement.config?.blastRadius } } }),
    ...(w.tacticalFrame && { tacticalFrame: { contacts: w.tacticalFrame.contacts.filter(row => ids.has(row.ownerId)).map(contact) } }),
    ...ctx.forecastOwnCargo(w, side),
    ...(w.siteReadings?.[side] && { siteReadings: { [side]: w.siteReadings[side] } }),
    events: [], history: {}, moduleHistory: {}, sites: {},
  };
}
let planningIntelTemplate;
function freshPlanningIntel() { return clone(planningIntelTemplate ??= ctx.create(0, 0).intel); }
function activeFlightNeedsArc(ship, time) {
  // An arc is required only for the current leg. Later legs get their own
  // receiver-local acquisition and forecast when the prefix completes.
  const [flight] = Commands.remainingExecutableLegs(ship, time);
  return flight?.mode === "strike" || flight?.mode === "intercept" && flight.profile && flight.profile !== "rendezvous";
}
function missingEvasionIdentity(ship, replacement) {
  const flight = replacement ?? ship.flight, progress = replacement ? undefined : ship.flightProgress;
  const needsSerial = flight?.mode === "evasive" || flight?.mode === "sequence" &&
    !["complete", "failed"].includes(progress?.status) &&
    flight.legs.some((leg, index) => index >= (progress?.index ?? 0) && leg.mode === "evasive");
  return needsSerial && ship.inventory.some(module => !Number.isInteger(module.serial));
}
function copyPlanningGuidance(hull, ship, guidance, at) {
  if (!guidance) return;
  const standing = continuingGuidance(ship);
  const { progress, captureWork, ...controller } = guidance;
  const { progress: _, captureWork: work, ...original } = standing;
  for (const field of Object.keys(original)) hull[field] = Combat.copyPublication(controller[field]);
  hull.flightProgress = Combat.copyPublication(progress);
  if (captureWork) for (const field of Object.keys(work)) hull[field] = Combat.copyPublication(captureWork[field]);
  if (guidance.interceptPlan && guidance.flight !== standing.flight)
    hull.interceptPlan = ctx.resumedInterceptPlan(ship, guidance.interceptPlan, at);
}
function plannedFlight(w, ship, flight, at, group, formations, progress) {
  const first = progress?.index ?? 0;
  const active = first ? { ...flight, legs: flight.legs.slice(first) } :
    ctx.resolveFlightManeuver(w, ship, flight, at, (code, field, message, recovery) => {
      throw ctx.commandError([{ code, path: `flight.${field}`, shipId: ship.id, message, recovery }]);
    });
  const request = { ...ctx.normalizeFlight(active, Space.layer(ship)), startedAt: progress ? ship.flight.startedAt : at };
  if (progress && request.legs[0]?.mode === "capture" && request.legs[0].moduleId === undefined) {
    const moduleId = ctx.installedCaptureOrder(ship)?.moduleId;
    if (moduleId !== undefined) request.legs[0].moduleId = moduleId;
  }
  if (group?.shipIds.length > 1) request._group = group.shipIds.slice();
  for (const [offset, leg] of (request.mode === "sequence" ? request.legs.entries() : [[null, request]])) {
    if (leg.mode !== "formation") continue;
    const index = offset === null ? null : first + offset;
    const row = formations.get(formationKey(leg.id, index));
    if (row.plan) leg._formation = clone(Formation.executionPlan(row.plan.hulls.find(hull => hull.shipId === ship.id)));
    else leg._formationMembers = row.members.slice();
  }
  if (first) request.legs = [...ship.flight.legs.slice(0, first), ...request.legs];
  return request;
}
function installSquadronFlight(w, ship, flight, cue) {
  validateFlight(w, ship.side, ship, flight, "flight", null, undefined, cue);
  const next = plannedFlight(w, ship, flight, w.time);
  ctx.setEffectiveFlight(w, ship, { flight: next }, w.intel[ship.side]);
  ctx.armCaptureApproach(w, ship, next.mode === "sequence" ? next.legs[0] : next, w.time, true);
}
function planningPolicyHull(w, ship, { patch, group, command, edits, formations, fleet, contacts }) {
  if (!patch || !["flight", "systems", "moduleMissions", "resetModuleMissions"].some(key => patch[key])) return ship;
  const probe = Combat.copyPublication(ship, Fleet.isSnapshotRecord);
  if (!probe.systems?.laser || !probe.systems.sensor || !probe.systems.shield || !probe.systems.deceiver)
    probe.systems = { ...Game.defaultOrders(), ...probe.systems };
  const world = { ...w, ships: [probe], events: [], history: {}, moduleHistory: {},
    contactBubbles: undefined, interruptState: {} };
  if (patch.flight) {
    if ((patch.flight.mode === "formation" || patch.flight.legs?.some(leg => leg.mode === "formation")) && !formations) {
      const context = fleet ? { ...w, ships: fleet, intel: { ...w.intel,
        [probe.side]: { ...w.intel[probe.side], contacts } } } : w;
      formations = formationPlans(context, probe.side, command, edits);
    }
    const progress = captureSequenceProgress(probe, patch.flight);
    const request = plannedFlight(world, probe, patch.flight, w.time, group, formations, progress);
    ctx.retireFlightResponseMissions(world, probe);
    ctx.setEffectiveFlight(world, probe, { flight: request, progress, retainActiveCapture: !!progress }, w.intel?.[probe.side]);
    delete probe.flightLayers;
    delete probe.flightTemporarilyAmended;
    if (!progress) ctx.armCaptureApproach(world, probe, request.mode === "sequence" ? request.legs[0] : request, w.time, true);
  }
  const moduleMissions = patch.moduleMissions && Object.fromEntries(Object.entries(patch.moduleMissions)
    .filter(([id]) => probe.inventory.some(module => module.id === id)));
  ctx.applySystemPatch(world, probe, { ...patch, moduleMissions }, { captain: false });
  return probe;
}
function planningEndpoint(ship, point) {
  const hull = { ...ship, x: point.x, y: point.y, vx: point.vx, vy: point.vy, layer: point.layer ?? Space.layer(ship) };
  copyPlanningGuidance(hull, ship, { flight: { mode: "coast" } }, 0);
  delete hull.flightLayers;
  delete hull.flightTemporarilyAmended;
  return hull;
}
function* planningProjectionWork(source, side, draft, { detached = false, captureKnowledge = false } = {}) {
  const w = planningEvidenceWorld(source, side);
  if (!detached && draft?.reconfigure === undefined) return { world: w };
  const world = yield* ctx.detachLegacyPlanningWorld(w, side, captureKnowledge);
  detachedPlanningPictures.add(world);
  const topology = ctx.reconfigure(world, side, draft?.reconfigure);
  return { world, topology };
}
async function projectPatternDraft(w, side, draft) {
  if (!draft.reconfigure?.length) return w;
  return (await finishPlanningAsync(planningProjectionWork(w, side, draft))).world;
}
async function previewPatternSlot(w, side, command, shipId, horizon, siblingIds) {
  const result = await finishPlanningAsync(ctx.projectFlight(w, side, command, horizon, false,
    new Set([shipId]), { surfaceClearance: true, mandatorySafety: false, sampleSeconds: 30, omitShips: new Set(siblingIds) }));
  return { shipId, start: result.start, end: result.end, basis: "Current own orders and public geometry; no future damage.",
    path: result.paths.find(path => path.id === shipId) };
}
function postTerminalRouteRisk(path) {
  const execution = path.intercept?.execution;
  return path.finalStrike && execution?.complete === true &&
    Number.isFinite(execution.endedAt) && path.failure?.time > execution.endedAt;
}
function postTerminalRouteWarning(path) {
  return { ...path.failure, code: "POST_TERMINAL_ROUTE_RISK", shipId: path.id,
    terminalEndedAt: path.intercept.execution.endedAt,
    message: `After estimated terminal completion: ${path.failure.message} Terminal completion is not a confirmed hit; residual coast risk remains.`,
    recovery: "Inspect preview timing and terminal evidence/arming. Revise the whole approach if the payload could survive its estimated terminal pass; do not treat terminal completion as a confirmed detonation." };
}
function conditionalStrikeTimeout(path) {
  const failure = path.failure;
  return failure?.blocking === false && failure.code === "GOAL_TIMEOUT" && failure.goal?.mode === "strike";
}
function conditionalRangeTimeout(path, leg) {
  return path.failure?.code === "GOAL_TIMEOUT" && !!leg?.until?.contactId;
}
function sequenceFailureBlocks(path, leg) {
  return path.failure && path.failure.blocking !== false &&
    !conditionalRangeTimeout(path, leg) && !postTerminalRouteRisk(path);
}
function sequenceFailureLocation(path, groupIndex) {
  const { legIndex } = path.failure;
  return { shipId: path.id, legIndex, path: `groups[${groupIndex}].flight.legs[${legIndex}]` };
}
function physicalStrikeTimeoutWarning(path) {
  return { ...path.failure, shipId: path.id, code: "STRIKE_STANDING_INTENT_TIMEOUT",
    message: "Detonates only with a live non-allied hull within 12 km. The projected strike times out without a physical encounter." };
}
function validateCommands(w, side, command, options) {
  return finishPlanning(validateCommandsWork(w, side, command, options));
}
function validateCommandsAsync(w, side, command, options) {
  return finishPlanningAsync(validateCommandsWork(w, side, command, options));
}
function* validateCommandsWork(w, side, command, { assess = true, requireAll = false, combatWarnings = true, diagnostics = true,
  watchAdmission = false, temporaryMissions = false, clearance = true, preparedOut, assessmentOut, topologyDraft,
  patternStages } = {}, inheritedEdits) {
  w = (yield* planningProjectionWork(w, side)).world;
  command = Commands.normalizeCaptainBriefings(Commands.normalizeHold(command));
  if (!patternStages) {
    const departure = ctx.stagePatternDepartures(w, side, command, temporaryMissions);
    if (departure) command = departure.orders;
    patternStages = departure?.stages ?? [];
  }
  if (command?.reconfigure !== undefined) {
    // Both module partitioning and receiver alias lookup use the proposed owners.
    const { world: projected } = yield* planningProjectionWork(w, side, command);
    let result;
    try {
      result = yield* validateCommandsWork(projected, side,
        Object.fromEntries(Object.entries(command).filter(([k]) => k !== "reconfigure")),
        { assess, requireAll, combatWarnings, diagnostics, watchAdmission, temporaryMissions, clearance,
          preparedOut, assessmentOut, topologyDraft: { world: w, command }, patternStages });
    } catch (error) {
      if (!error.issues) throw error;
      const issues = error.issues.map(issue => {
        if (issue.code !== "INVALID_OWN_SHIP") return issue;
        const before = w.ships.find(s => s.id === issue.shipId && s.side === side);
        const after = projected.ships.find(s => s.id === issue.shipId && s.side === side);
        if (!before?.inventory.some(m => m.hp > 0) || !after || after.inventory.some(m => m.hp > 0)) return issue;
        const recipients = command.reconfigure.filter(op => op.shipId === issue.shipId).map(op => op.targetId || op.childId).filter(Boolean);
        return { ...issue, code: "HULL_EMPTIED_BY_RECONFIGURATION", recipients: [...new Set(recipients)],
          remainingLiveModules: 0,
          message: `${issue.shipId} has no live hardware after the proposed reconfiguration; its ${issue.path} acknowledgement/order is obsolete. The topology edit itself passed.`,
          recovery: `Remove ${issue.shipId} from ${issue.path.split("[")[0]} (reset/recreate the draft if needed), keeping the transfer and the recipient's orders. Address only post-reconfiguration commandable hulls.` };
      });
      if (issues.some((issue, i) => issue !== error.issues[i])) throw ctx.commandError(issues);
      throw error;
    }
    const topologyNotices = projected.events.filter(event => event.type === "captain-authority-adjusted" &&
      event.side === side && event.time === w.time && projected.ships.some(ship => ship.id === event.shipId &&
        ship.alive && ship.inventory.some(module => module.hp > 0)) &&
      !(command.groups || []).some(group => group.shipIds.includes(event.shipId) && group.captain));
    for (const notice of topologyNotices) (result.warnings ||= []).push({ code: "CAPTAIN_TOPOLOGY_AUTHORITY", mustSee: true,
      shipId: notice.shipId, source: notice.source, removedModes: notice.removedModes, removedSystems: notice.removedSystems,
      removedEntries: notice.removedEntries, message: notice.reason, recovery: notice.recovery });
    for (const warning of ctx.Captains?.regroupWarnings(w.ships.filter(s => s.side === side),
      projected.ships.filter(s => s.side === side), command) || [])
      if (!(result.warnings || []).some(row => row.code === warning.code && row.shipId === warning.shipId &&
          row.field === warning.field && row.system === warning.system &&
          sameStringList(row.moduleIds, warning.moduleIds)))
        (result.warnings ||= []).push(warning);
    return result;
  }
  const issues = [];
  const resolved = inheritedEdits ? { command, resolutions: [] } : resolveCommandContacts(w, side, command, undefined, issues);
  command = resolved.command;
  const prepared = prepareCommandGroups(w, side, command, inheritedEdits);
  issues.push(...prepared.issues);
  let result;
  try { result = validateCommandShape(w, side, prepared.expanded, requireAll, temporaryMissions, prepared, issues); }
  catch (error) {
    if (error.name === "TypeError") throw error;
    if (error.issues) throw error;
    throw ctx.commandError([{ code: "COMMAND_SHAPE", path: "command", message: error.message,
      recovery: "Use the current observation's turn, editable own ship IDs, and the documented command fields and limits." }]);
  }
  let wakeRules;
  if (command.wakeRules !== undefined) {
    if (!w.planningSchedule?.[side]) throw ctx.commandError([{ code: "WAKE_RULE_CADENCE", path: "wakeRules",
      message: "Wake rules apply only in fixed planning.", recovery: "Omit wakeRules in this match." }]);
    wakeRules = WakeRules.validatePatch(command.wakeRules, {
      currentRules: WakeRules.standingRules(w, side), ownShipIds: w.ships.filter(s => s.side === side).map(s => s.id),
      bodyIds: w.bodies.map(body => body.id),
    });
  }
  let squadrons;
  if (command.squadrons !== undefined) {
    const admission = Squadrons.prepareMutations(w, side, command.squadrons);
    if (!admission.ok) throw ctx.commandError(admission.errors);
    // The topology preview supplies post-transfer hulls, not the live publication table.
    squadrons = admission.table;
  }
  if (preparedOut) Object.assign(preparedOut, { groups: prepared, resolutions: resolved.resolutions, wakeRules, squadrons });
  if (command.patternDirectives) PatternLinks.commander(topologyDraft?.world ?? w, ctx.systemApi, side, command.patternDirectives);
  if (watchAdmission && command.groups?.length) {
    const issues = WatchBudget.commandProgramIssues(prepared.expanded,
      id => w.ships.find(s => s.id === id && s.side === side && s.alive), { time: w.time });
    if (issues.length) throw ctx.commandError(issues);
  }
  if (resolved.resolutions.length) result.contactResolutions = resolved.resolutions;
  if (prepared.expansions.length) result.shieldStagger = prepared.expansions;
  // Internal deterministic controllers consume validity, not discarded planning
  // reports. Shape validation above retains all current hardware/target checks.
  if (!assess && !diagnostics) return result;
  for (const group of command.groups || []) {
    const legs = group.flight?.mode === "sequence" ? group.flight.legs : [group.flight];
    for (const [legIndex, flight] of legs.entries()) if (flight?.hold === "station")
      for (const shipId of group.shipIds) {
        const ship = w.ships.find(s => s.id === shipId);
        (result.stations ||= []).push({ shipId, legIndex, ...ctx.stationAssessment(ship, flight, w.bodies, w.time),
          predictedAt: null, timeToReach: null });
      }
  }
  const reportStations = forecast => {
    if (Play) {
      const threats = new Map((result.routeThreats || []).map(row => [row.shipId, row]));
      for (const path of forecast.paths) threats.set(path.id, Play.routeThreatSummary(path));
      result.routeThreats = [...threats.values()];
    }
    for (const warning of forecast.warnings.filter(w => w.code === "CAPTAIN_SAFETY_FORECAST_DEFERRED" ||
      w.code === "EXPECTED_SURFACE_LOSS"))
      if (!result.warnings?.some(w => w.code === warning.code && w.shipId === warning.shipId))
        (result.warnings ||= []).push(warning);
    for (const path of forecast.paths) for (const station of path.stations || []) {
      const report = result.stations?.find(s => s.shipId === path.id && s.legIndex === station.legIndex);
      if (report) Object.assign(report, station);
    }
  };
  const applied = { ...command, groups: command.groups?.map(group => withoutContinuedFlight(group, prepared.editFor(group))) };
  const pool = contactsFor(w, side), sources = commandTargetSources(w, side, applied);
  if (sources.length) result.targetSources = sources;
  const Play = ctx.PlayState, decisionView = Play ? Play.commander({
    time: w.time, own: pictureScopedShips(w, side), contacts: pool, rules: ctx.rulesFor(w),
    bodies: w.bodies.map(b => ({ ...b, ...bodyPose(w.bodies, b.id, w.time) })),
  }) : null;
  if (combatWarnings && Play) {
    const fireGates = [];
    for (const ship of decisionView.own.filter(s => s.alive && s.inventory.some(m => m.type === "laser" && m.hp > 0))) {
      const group = prepared.expanded.groups?.find(g => g.shipIds.includes(ship.id)) || {};
      const assessed = [];
      for (const intent of Play.laserIntents(ship, command).filter(i => i.mode === "track"))
        for (const requestedId of (intent.targetIds || [intent.targetId]).filter(Boolean)) {
          const resolvedContact = Play.resolveReceiverContact(decisionView, requestedId, ship.id).contact;
          const contact = resolvedContact && Combat.resolveDeliveredContact(ship, resolvedContact.id,
            ctx.receiverCombatContacts(ship, pool, w.time), w.time);
          if (!contact) continue;
          // Assess this designation independently, retaining all actual own system/module gates.
          // Priority allocation and interposer choices remain execution's responsibility.
          const orders = { ...group, moduleMissions: { ...group.moduleMissions } };
          for (const id of intent.moduleIds) orders.moduleMissions[id] = {
            ...ctx.groupModuleMission(ship, ship.inventory.find(m => m.id === id), group),
            mode: "track", targetId: contact.id, targetIds: null };
          assessed.push({ requestedId, moduleIds: intent.moduleIds,
            forecast: ctx.observedFireControl(w, ship, contact, pool, {}, undefined, orders) });
        }
      // Unlisted fresh delivered tracks on this receiver, assessed under the proposed orders as a track designation.
      const trackIntents = Play.laserIntents(ship, command).filter(i => i.mode === "track" && i.enabled !== false);
      if (trackIntents.length && assessed.length) {
        const listed = new Set(assessed.map(r => r.forecast?.contactId ?? null));
        const listedIds = trackIntents.flatMap(i => (i.targetIds || [i.targetId]).filter(Boolean));
        const unlisted = pool.filter(c => c.ownerId === ship.id && c.kind === "track" && !c.mergedInto && !c.supersededBy &&
          Space.sameLayer(ship, c) && (c.deliveredAt ?? c.epoch) <= w.time && !listedIds.some(id => contactMatches(c, id)) && !listed.has(c.id))
          .sort((a, b) => Combat.contactEvidenceEpoch(b) - Combat.contactEvidenceEpoch(a) || a.id.localeCompare(b.id)).slice(0, 8);
        for (const c of unlisted) {
          const orders = { ...group, moduleMissions: { ...group.moduleMissions } };
          for (const id of trackIntents[0].moduleIds) orders.moduleMissions[id] = {
            ...ctx.groupModuleMission(ship, ship.inventory.find(m => m.id === id), group), mode: "track", targetId: c.id, targetIds: null };
          assessed.push({ unlisted: true, contactId: c.id, moduleIds: trackIntents[0].moduleIds,
            forecast: ctx.observedFireControl(w, ship, c, pool, {}, undefined, orders) });
        }
      }
      const gates = Play.fireGateView(decisionView, ship, command, assessed);
      if (gates) fireGates.push(gates);
    }
    if (fireGates.length) result.fireGates = fireGates;
  }
  const fireWarnings = Play ? [...Play.fireEvidenceWarnings(decisionView, applied), ...Play.guidanceWarnings(decisionView, applied)] : [];
  if (fireWarnings.length) result.warnings = [...(result.warnings || []), ...fireWarnings];
  const unresolved = Play ? sources.filter(source => source.source === "none" && /\.(?:systems\.laser|moduleMissions\.)/.test(source.path)) : [];
  for (const shipId of [...new Set(unresolved.map(source => source.shipId))]) {
    const ship = w.ships.find(s => s.id === shipId && s.side === side), entries = unresolved.filter(source => source.shipId === shipId);
    const candidates = entries.map(entry => ({ targetId: entry.targetId,
      ...Play.resolveReceiverContact(decisionView, entry.targetId, shipId) }));
    const ambiguous = candidates.some(row => row.via === "ambiguous-shared-evidence");
    const local = pool.filter(c => c.ownerId === shipId && c.kind === "track" && Space.sameLayer(ship, c) &&
      (c.deliveredAt ?? -Infinity) <= w.time);
    (result.warnings ||= []).push({ code: "LASER_TARGET_UNRESOLVED", shipId, blocking: false,
      targetIds: [...new Set(entries.map(source => source.targetId))], paths: [...new Set(entries.map(source => source.path))],
      acceptableContactIds: local.slice(0, 8).map(c => c.id),
      ...(ambiguous ? { receiverCandidates: candidates.map(row => ({ targetId: row.targetId, via: row.via,
        ids: row.candidates.slice(0, 8), omitted: Math.max(0, row.candidates.length - 8) })) } : {}),
      message: ambiguous ? `${shipId} holds multiple compatible delivered hypotheses for this designation; the address remains ambiguous and installs no implicit choice.` :
        `${shipId} holds no delivered track for ${entries.length === 1 ? "this laser target" : "these laser targets"}; its laser keeps the standing intent but will not fire on them until a usable track reaches this hull.`,
      recovery: ambiguous ? `Choose a ${shipId} receiver-local ID from receiverCandidates, then validate again; a shared-evidence group is not authenticated target identity.` :
        local.length ? `Target one of ${shipId}'s own delivered tracks (acceptableContactIds), keep the intent and await a relay, or reposition so its own sensors acquire the target.` :
        `${shipId} has no delivered enemy track yet: keep the intent and await a relay, move it within its own sensor reach, or retask its laser.` });
  }
  const captureWarnings = [...ctx.captureResetWarnings(w, side, command, prepared.flightEdits),
    ...ctx.captureTaskWarnings(w, side, command, prepared.flightEdits),
    ...ctx.captureApproachWarnings(w, side, command, undefined, prepared.flightEdits),
    ...ctx.movingWaypointWarnings(w, side, applied), ...(ctx.Captains ? (command.groups || []).flatMap(g => (g.shipIds || []).flatMap(id => {
      const ship = w.ships.find(s => s.id === id && s.side === side), program = g.captain || ship?.captain?.program;
      return [...ctx.Captains.settingWarnings(ship, g), ...(program ?
        ctx.Captains.programWarnings(g.flight && ship ? { ...ship, flight: g.flight } : ship, program, g, { fleet: w.ships.filter(s => s.side === side) }) : [])];
    })) : [])];
  if (captureWarnings.length) (result.warnings ||= []).push(...captureWarnings);
  const { flightEdits } = prepared;
  const formations = formationPlans(w, side, command, flightEdits);
  // Drafted captain programs: per-hull pre-seal resolution (executable/not-now/blocked, gates, escapes, latency).
  const captainRehearsal = assess && w.ships.filter(s => s.side === side && s.alive).length <= 8;
  const captainPolicy = ctx.Captains ? w.ships.filter(s => s.side === side && s.alive && s.captain).map(ship => {
    const group = prepared.expanded.groups?.find(g => g.shipIds?.includes(ship.id));
    const patch = withoutContinuedFlight(group, prepared.editFor(group));
    return ctx.Captains.policyView(w, ctx.systemApi, ship, group?.captain || ship.captain.program, patch,
      captainRehearsal && !!group?.captain, { effectivePatch: true,
        flightContext: { group: prepared.editFor(group), formations } });
  }) : [];
  if (captainPolicy.length) result.captainPolicy = captainPolicy.slice(0, 16);
  if (assess && !captainRehearsal && command.groups?.some(group => group.captain))
    (result.warnings ||= []).push({ code: "CAPTAIN_REHEARSAL_DEFERRED", blocking: false, mustSee: true,
      message: "Captain-program structure and authority were checked; per-hull escape/return rehearsals are not assessed in this fleet validation.",
      recovery: "Inspect each ship's captain-timeline for a selected rehearsal. No escape or return clearance is certified by this summary." });
  for (const policy of captainPolicy) if (command.groups?.some(g => g.captain && g.shipIds.includes(policy.shipId)))
    (result.warnings ||= []).push(...ctx.Captains.returnWarnings(policy));
  for (const policy of captainPolicy) if (command.groups?.some(g => g.captain && g.shipIds.includes(policy.shipId)))
    for (const reflex of policy.reflexes.filter(r => r.gate?.evasion &&
      ["partial", "blocked"].includes(r.escape?.status) && r.escape.incomingBearingsCovered !== undefined))
      (result.warnings ||= []).push({ code: "CAPTAIN_EVASION_SURFACE_RISK", blocking: false, shipId: policy.shipId,
        responseId: reflex.id, actual: reflex.escape.incomingBearingsCovered, threshold: "8/8 sampled directions",
        message: "Current public-body geometry blocks some lateral evasion directions.",
        recovery: "Preview an outward/tangential standing flight or use in-place protection; execution retains the prior program if no safe candidate exists.",
        forecast: reflex.escape });
  const beamWarnings = combatWarnings ? [...Commands.friendlySectorWarnings(w.ships.filter(s => s.side === side),
    ctx.Skirmish?.arrival(w, side, bodyPose)?.threatSector), ...ctx.friendlyBeamWarnings(w, side, command)] : [];
  if (beamWarnings.length) (result.warnings ||= []).push(...beamWarnings);
  const initialFormations = [...formations.values()].filter(row => row.plan);
  if (initialFormations.length) result.formations = initialFormations.map(row => row.plan);
  const own = assess ? new Map(w.ships.filter(s => s.side === side && s.alive).map(ship => [ship.id, ship])) : null;
  const editedFlights = assess ? (command.groups ?? []).flatMap((group, groupIndex) => {
    return group.flight && !flightEdits.get(group).continues ? [{ ...group, groupIndex }] : [];
  }) : [];
  const editedFlightIds = assess ? new Set(editedFlights.flatMap(group => group.shipIds)) : null;
  const avoidanceEdit = assess && command.groups?.some(group => group.systems?.surfaceAvoidance === false);
  const enforceRollout = assess && (topologyDraft || editedFlights.length || command.groups?.some(group =>
    group.shipIds.some(id => ctx.editsCapture(w, own.get(id), group))));
  if (assess && clearance && (assessmentOut || enforceRollout || avoidanceEdit)) {
    const surface = topologyDraft ? yield* ctx.assessClearanceWork(topologyDraft.world, side, topologyDraft.command, undefined, patternStages, !assessmentOut) :
      yield* ctx.assessClearanceWork(w, side, command, flightEdits, patternStages, !assessmentOut);
    if (assessmentOut) assessmentOut.surface = surface;
    if (surface && enforceRollout) ctx.enforceClearance(surface);
    if (surface) (result.warnings ||= []).push(...surface.warnings.filter(row => row.code === "EXPECTED_SURFACE_LOSS"));
  }
  const standaloneFormations = initialFormations.filter(row => row.index === null);
  if (assess && standaloneFormations.length) {
    const ids = new Set(standaloneFormations.flatMap(row => row.members));
    const horizon = Math.max(...standaloneFormations.map(row => row.flight.timeout));
    const forecast = yield* ctx.validationFlight(w, side, command, horizon, ids, { mandatorySafety: true, patternStages });
    reportStations(forecast);
    ctx.reconcileCaptureWarnings(result, w, side, applied, forecast);
    if (ctx.Captains) (result.warnings ||= []).push(...ctx.Captains.terrainWarnings(forecast.paths));
    const issues = forecast.paths.filter(p => ids.has(p.id) && p.failure && p.failure.code !== "EXPECTED_SURFACE_LOSS").map(p => ({
      ...p.failure, shipId: p.id, path: `groups[${command.groups.findIndex(g => g.shipIds.includes(p.id))}].flight`,
      basis: "Actual own guidance forecast, public gravity and frozen delivered contact CV; not an exhaustive trajectory search." }));
    if (issues.length) throw ctx.commandError(issues);
  }
  if (assess) yield* validateGoalDeparture(w, side, command, own, editedFlights, patternStages);
  const goals = (command.groups ?? []).filter(g => g.flight?.mode === "sequence" &&
    g.flight.legs.some(leg => !ctx.timedFlight(leg)));
  if (assess && goals.length) {
    for (const group of goals) for (const [legIndex, leg] of group.flight.legs.entries())
      if (leg.until && leg.onFailure === undefined) (result.warnings ||= []).push({
        code: "BALLISTIC_FALLBACK_UNSET", blocking: false, shipIds: group.shipIds, legIndex,
        path: `groups[${command.groups.indexOf(group)}].flight.legs[${legIndex}].onFailure`,
        message: "Failed acquisition/range gate leaves a ballistic coast under gravity, not a hold or safe orbit.",
        recovery: "Preview beyond timeout for public-body impacts, or append a chosen fallback leg and set onFailure to its later zero-based index. Revalidate fallback clearance; no fallback is chosen automatically.",
      });
    const goalHorizons = new Map(goals.flatMap(g => {
      const span = g.flight.legs.reduce((sum, leg) => sum + (leg.duration ?? leg.timeout ?? 0), 0);
      return g.shipIds.map(id => [id, span]);
    }));
    const horizon = Math.max(...goalHorizons.values()), goalShipIds = new Set(goalHorizons.keys());
    const forecast = yield* ctx.validationFlight(w, side, command, horizon, goalShipIds,
      { mandatorySafety: true, surfaceClearance: true, patternStages, goalHorizons });
    ctx.reconcileCaptureWarnings(result, w, side, applied, forecast);
    if (ctx.Captains) (result.warnings ||= []).push(...ctx.Captains.terrainWarnings(forecast.paths));
    reportStations(forecast);
    const candidatePaths = forecast.paths.filter(p => goalShipIds.has(p.id));
    for (const path of candidatePaths) for (const fallback of path.fallbacks || []) (result.warnings ||= []).push({
      code: "ROUTE_FALLBACK_FORECAST", blocking: false, shipId: path.id, legIndex: fallback.fromLeg,
      fallbackLegIndex: fallback.toLeg, predictedTime: fallback.at, cause: fallback.failure?.code,
      message: `Leg ${fallback.fromLeg} fails in this forecast; authored fallback leg ${fallback.toLeg} executes. The original goal is not certified.`,
      recovery: "Review fallback clearance and propulsion. A fallback is not a successful acquisition or objective arrival.",
    });
    (result.warnings ||= []).push(...candidatePaths.flatMap(p =>
      (p.payloadEmissions?.rows || []).flatMap(row => row.exposureWarning ? [row.exposureWarning] : [])));
    const failedLeg = p => p.failure && command.groups.find(g => g.shipIds.includes(p.id))?.flight.legs[p.failure.legIndex];
    const conditionalGates = candidatePaths.filter(p => conditionalRangeTimeout(p, failedLeg(p)));
    for (const path of conditionalGates) (result.warnings ||= []).push({ code: "CONDITIONAL_RANGE_GATE", shipId: path.id,
      legIndex: path.failure.legIndex, message: "The coast gate does not open in this constant-velocity evidence forecast; later legs remain conditional.",
      recovery: "Inspect receiver evidence and closure; preview beyond the timeout for ballistic impacts. Without an explicit onFailure later-leg index, the hull coasts under gravity after timeout; a safe arrival does not certify this drift." });
    // A strike on a contact without usable range is standing intent: a timeout after this rollout is a
    // whole-program convergence warning, not a rollout-safety blocker. Hardware/collision failures still block.
    const rolloutEnd = w.time + (command.duration ?? commandLimits(w).defaultDuration);
    const standingStrikes = candidatePaths.filter(p => {
      if (p.failure?.code !== "STRIKE_TERMINATED" || p.failure.terminalReason !== "timeout" ||
          !(p.failure.time > rolloutEnd)) return false;
      const group = command.groups.find(g => g.shipIds.includes(p.id)), leg = group?.flight.legs[p.failure.legIndex];
      const ship = w.ships.find(s => s.id === p.id);
      if (leg?.mode !== "strike" || !ship || !moduleCount(ship, "drive") || !moduleCount(ship, "warhead")) return false;
      const target = Combat.resolveDeliveredContact(ship, leg.cargoId || leg.contactId, pool, w.time);
      return !target || target.kind !== "track" || w.time - Combat.contactEvidenceEpoch(target) > 180;
    });
    for (const path of standingStrikes) (result.warnings ||= []).push({ code: "STRIKE_STANDING_INTENT_TIMEOUT", blocking: false,
      shipId: path.id, legIndex: path.failure.legIndex, predictedTime: path.failure.time, rolloutEnd,
      reason: "no-usable-range-at-boundary",
      message: `Strike leg has no usable range now; with frozen evidence it is forecast to time out at t=${Math.round(path.failure.time)}, after this rollout. It remains standing intent and will engage if fresh range arrives.`,
      recovery: "At runtime the timeout stops later legs. Deliver range (cued active sensor or separated passive receivers), lengthen the timeout, or replan at a later boundary." });
    const postTerminal = candidatePaths.filter(postTerminalRouteRisk);
    (result.warnings ||= []).push(...postTerminal.map(postTerminalRouteWarning));
    result.warnings.push(...candidatePaths.filter(conditionalStrikeTimeout).map(physicalStrikeTimeoutWarning));
    const issues = candidatePaths.filter(p => editedFlightIds.has(p.id) && sequenceFailureBlocks(p, failedLeg(p)) &&
      !standingStrikes.includes(p)).map(p => {
      const groupIndex = command.groups.findIndex(g => g.shipIds.includes(p.id));
      const failure = p.failure, goalTimeout = failure.code === "GOAL_TIMEOUT";
      const { condition, limiting, excavationRemaining, couplingRemaining, tolerance, altitude, distance } = failure;
      const legs = command.groups[groupIndex].flight?.legs;
      const leg = legs?.[failure.legIndex], next = legs?.[failure.legIndex + 1];
      const gap = limiting ? { field: limiting.field, remaining: +(limiting.actual - limiting.max).toPrecision(4), unit: limiting.unit } :
        Number.isFinite(altitude) && altitude > tolerance?.altitudeMax ?
          { field: "altitude", remaining: +(altitude - tolerance.altitudeMax).toPrecision(4), unit: "km" } :
        excavationRemaining + couplingRemaining > 0 ?
          { field: "work", remaining: +(excavationRemaining + couplingRemaining).toPrecision(4), unit: "s" } :
        Number.isFinite(distance) && distance > leg?.until?.range ?
          { field: "range", remaining: +(distance - leg.until.range).toPrecision(4), unit: "km" } : null;
      const recovery = leg?.mode === "orbit" && next?.mode === "capture" && leg.bodyId === next.bodyId ?
        "For excavation, skip the precision orbit and capture directly at this body; revalidate." :
        gap?.field === "work" ? "Allow for the remaining uncontested work in this capture leg's timeout; revalidate." :
        leg?.until?.bodyId ? "Replot with ballistic_aim; a coast cannot steer." :
        leg?.until ? "Inspect the receiver's contact apertures for a fresh ranged cue before revalidating." :
        leg?.mode === "waypoint" ? "Increase this waypoint leg's timeout, then revalidate." :
        gap ? "Revise this leg's approach to reduce the remaining gap, then revalidate." :
        "Inspect this hull's flight and revise the failed leg before revalidating.";
      return { ...failure, code: goalTimeout ? "PREDICTED_GOAL_TIMEOUT" : failure.code,
        ...sequenceFailureLocation(p, groupIndex),
        predictedTime: p.failure.time, forecastHorizon: (p.componentEnd ?? forecast.end) - w.time, requestedHorizon: horizon,
        basis: "Own current hardware and public ephemerides; delivered tracks are extrapolated without enemy manoeuvres.",
        message: `Predicted: ${p.failure.message}`, acceleration: acceleration(w.ships.find(s => s.id === p.id)),
        ...(p.failure.bodyId && !goalTimeout ? { recovery: `${p.failure.recovery} For a cold strike, shorten/redirect the boost or stage beside ${p.failure.bodyId}'s limb; increase coast.until.range to start terminal steering earlier. Revalidate every leg, including the ballistic coast and terminal turn.` } : {}),
        ...(goalTimeout ? { condition, ...(gap ? { gap } : {}), recovery } : {}) };
    });
    if (issues.length) throw ctx.commandError(issues);
    result.forecast = candidatePaths.map(p => ({ shipId: p.id, transitions: p.transitions, status: p.status, exposure: p.exposure,
      ...(p.targetBindings?.length ? { targetBindings: p.targetBindings } : {}),
      ...(p.captureApproach ? { captureApproach: p.captureApproach } : {}) }));
    if (forecast.objectiveResult)
      result.forecastCoverage = { complete: false, reason: forecast.stopReason, through: forecast.end,
        objectiveResult: forecast.objectiveResult, forecastHorizon: forecast.forecastHorizon, requestedHorizon: horizon };
    if (forecast.stopReason === "simulated-time-limit") {
      result.forecastCoverage = { complete: false, reason: forecast.stopReason, through: forecast.end,
        forecastHorizon: forecast.forecastHorizon, requestedHorizon: horizon };
      (result.warnings ||= []).push({ code: "FORECAST_TIME_LIMIT", time: forecast.end,
        message: "Forecast stopped at the simulated match limit; unfinished later goals were not checked.",
        recovery: "Inspect capture readiness and work remaining before the limit; extending a timeout cannot extend the match." });
    }
  }
  const continuous = (command.groups ?? []).filter(group => continuousGoalKind(group.flight));
  if (assess && continuous.length) {
    const boundedGoals = continuous.filter(group => group.flight.mode === "station" ? !!group.flight.bodyId :
      continuousGoalKind(group.flight) !== "operation" || group.shipIds.some(id => {
        const ship = w.ships.find(h => h.id === id), intel = ctx.captureIntel(w, ship);
        return operationApproach(group.flight, intel.fix) &&
          ctx.bodyEvidence(intel, group.flight.bodyId || intel.fix?.bodyId, w)?.status === "surveyed";
      }));
    const boundedIds = new Set(boundedGoals.flatMap(group => group.shipIds));
    const horizon = boundedGoals.length ? ctx.rulesFor(w).maxFlightHorizon :
      Math.max(1800, command.duration ?? commandLimits(w).defaultDuration);
    const ids = new Set(continuous.flatMap(group => group.shipIds));
    const forecast = yield* ctx.validationFlight(w, side, command, horizon, ids, { mandatorySafety: true, patternStages });
    ctx.reconcileCaptureWarnings(result, w, side, applied, forecast);
    if (ctx.Captains) (result.warnings ||= []).push(...ctx.Captains.terrainWarnings(forecast.paths));
    reportStations(forecast);
    const paths = forecast.paths.filter(path => ids.has(path.id));
    const issues = [];
    for (const path of paths) {
      const through = path.componentEnd ?? forecast.end;
      const groupIndex = command.groups.findIndex(group => group.shipIds.includes(path.id));
      const flight = command.groups[groupIndex].flight;
      const ship = w.ships.find(ship => ship.id === path.id);
      if (!editedFlightIds.has(ship.id)) continue;
      if (path.failure?.code === "EXPECTED_SURFACE_LOSS") continue;
      const failure = path.failure || (!forecast.objectiveResult && boundedIds.has(path.id) && path.goalReachedAt === undefined ? {
        code: "GUIDANCE_NOT_CONVERGED", time: through, ...path.goal,
        ...ctx.goalGuidanceDiagnostic(ship, flight, through, w.time, path.goal),
        message: `Bounded guidance did not achieve ${path.goal?.condition || flight.mode} within ` +
          (through < w.time + horizon - 1e-6 ? `the ${+(through - w.time).toFixed(2)} s forecast; it stopped at the simulated match limit t=${+through.toFixed(2)}.` :
            `${horizon} s.`) + " No order was applied.",
        recovery: ctx.goalGuidanceDiagnostic(ship, flight, through, w.time, path.goal).recovery ||
          "Choose an earlier or different gateway, relax the arrival constraints, add propulsion, or plot and preview explicit legs. This forecast did not search every possible route.",
      } : null);
      const explicit = failure?.code === "GUIDANCE_NOT_CONVERGED" && ctx.explicitLegEstimate(w, ship, flight, through, path.closestGoal);
      if (explicit) { failure.explicitLegs = explicit.estimate; failure.recovery = `${explicit.text} ${failure.recovery}`; }
      if (failure) issues.push({ ...failure, shipId: path.id, path: `groups[${groupIndex}].flight`,
        predictedTime: failure.time, forecastHorizon: horizon, forecastThrough: through,
        basis: "Own current hardware and public surfaces/ephemerides only; no hidden enemy positions or future commands.",
        message: `Predicted: ${failure.message}`, acceleration: acceleration(ship) });
    }
    if (issues.length) throw ctx.commandError(issues);
    result.routeAssessment = { horizon, arrivalCoastSeconds: 600,
      ...(forecast.objectiveResult ? { objectiveResult: forecast.objectiveResult } : {}), paths: paths.map(path => ({
      shipId: path.id, goalReachedAt: path.goalReachedAt ?? null, goal: path.goal,
      exposure: path.exposure,
      ...(path.captureApproach ? { captureApproach: path.captureApproach } : {}),
      ...(path.operationGoal ? { operationGoal: path.operationGoal } : {}),
      assessedThrough: path.componentEnd ?? forecast.end,
    })), scope: "Bounded current-goal forecast. Translation includes 600 s of the ordered post-arrival coast; this is not a guarantee against later commands, enemy action or all future surface encounters." };
  }
  const searchIssues = [];
  for (const group of editedFlights) {
    const { groupIndex } = group;
    if (group.flight?.mode !== "strike" &&
      (group.flight?.mode !== "intercept" || !["least-time", "combat-flyby"].includes(group.flight.profile))) continue;
    for (const id of group.shipIds) {
      yield;
      const ship = clone(w.ships.find(s => s.id === id));
      const local = prepared.expanded.groups.find(part => part.shipIds.includes(id));
      const missions = new Map(ship.inventory.filter(m => ["laser", "shield"].includes(m.type)).map(m => [m, ctx.groupModuleMission(ship, m, local)]));
      for (const [key, patch] of Object.entries(local.systems || {})) ship.systems[key] = ctx.patchSystemOrder(ship.systems[key], patch);
      for (const [m, mission] of missions) m.mission = mission;
      const targetId = group.flight.cargoId || group.flight.contactId;
      const view = contactDecisionView(w, side, pool);
      const target = ctx.PlayState.resolveReceiverContact(view, targetId, id,
        { kind: group.flight.cargoId ? "cargo" : undefined }).contact;
      if (group.flight.mode === "strike" && (!target || !["track", "cargo"].includes(target.kind) ||
          w.time - Combat.contactEvidenceEpoch(target) > 180)) continue;
      const ownContacts = contactsFor(w, side).filter(c => c.ownerId === ship.id);
      const solution = Intercept.solve(ship, target, group.flight, w.time, w.bodies, ctx.interceptAPI(w), ownContacts);
      if (solution.status !== "found") {
        if (group.flight.mode === "strike" && solution.blockingBodyId &&
            ((ship.systems.surfaceAvoidance === false) ||
              group.flight.impactBodyId === solution.blockingBodyId)) continue;
        const staging = solution.blockingBodyId ?
          interceptStaging(w, ship, target, group.flight, solution.blockingBodyId, ownContacts) : null;
        searchIssues.push({ code: group.flight.mode === "strike" ? "STRIKE_NOT_FOUND" : "INTERCEPT_NOT_FOUND", shipId: id, legIndex: null,
          path: `groups[${groupIndex}].flight.horizon`, message: solution.reason, horizon: solution.horizon,
          diagnostics: solution.diagnostics, searchedSteps: solution.searchedSteps, stepBudget: solution.stepBudget,
          searchBudgetExhausted: solution.searchBudgetExhausted, engagement: solution.engagement,
          plottingModel: "kinematic map sketch is not this public-surface guidance search",
          ...(solution.blockingBodyId ? { bodyId: solution.blockingBodyId } : {}),
          ...(staging ? { suggestedFlight: staging.flight, staging: staging.check } : {}),
          recovery: staging ? `Stage beside ${solution.blockingBodyId} first: draft_edit({snapshotId,shipId:${quoteText(id)},patch:{flight:suggestedFlight}}) — a waypoint ${staging.check.limbClearance} km off its limb, then this ${group.flight.mode} as the second leg (its search from the staging point found range entry; validate re-forecasts the whole sequence). Or orbit ${solution.blockingBodyId} first.` :
            solution.blockingBodyId ? `Every tested arc struck ${solution.blockingBodyId}. Plot a waypoint or orbit leg that clears it, then intercept as a later sequence leg; or choose another delivered target. This is not a universal impossibility result.` :
            "Increase horizon, choose another delivered target, adjust range or laser duty/energy, or plot explicit burns. This is not a universal impossibility result." });
      }
      else (result.intercepts ||= []).push({ shipId: id, ...solution });
    }
  }
  if (searchIssues.length) throw ctx.commandError(searchIssues);
  const strikes = editedFlights.filter(g => g.flight.mode === "strike");
  if (assess && strikes.length) {
    const ids = new Set(strikes.flatMap(g => g.shipIds));
    const horizon = Math.max(...strikes.map(g => g.flight.horizon ?? ctx.rulesFor(w).maxFlightHorizon));
    const forecast = yield* ctx.validationFlight(w, side, command, horizon, ids, { patternStages });
    reportStations(forecast);
    (result.warnings ||= []).push(...forecast.paths.filter(p => ids.has(p.id)).flatMap(p =>
      (p.payloadEmissions?.rows || []).flatMap(row => row.exposureWarning ? [row.exposureWarning] : [])));
    const postTerminal = forecast.paths.filter(path => ids.has(path.id) && postTerminalRouteRisk(path));
    (result.warnings ||= []).push(...postTerminal.map(postTerminalRouteWarning));
    const failures = forecast.paths.filter(path => ids.has(path.id) && path.failure &&
      path.failure.code !== "EXPECTED_SURFACE_LOSS" && !postTerminal.includes(path));
    const issues = failures.filter(path => !((path.failure.terminalReason === "timeout")));
    if (issues.length) throw ctx.commandError(issues.map(path => {
      const issue = { ...path.failure, shipId: path.id,
        path: `groups[${command.groups.findIndex(g => g.shipIds.includes(path.id))}].flight` };
      if (issue.code === "PREDICTED_SURFACE_IMPACT") return Commands.standaloneStrikeImpactDiagnostics(issue, forecast.start);
      return Commands.standaloneStrikeTerrain(issue) ? Commands.forecastDiagnostics(issue, forecast.start) : { ...issue,
        recovery: "The integrated terminal route fails on current delivered CV evidence. Shorten/redirect the boost, increase the terminal gate range, or stage beside the blocking body's limb. Preview and validate the entire sequence; a clear staging entrance does not certify the terminal turn." };
    }));
    for (const path of failures.filter(path => !issues.includes(path)))
      (result.warnings ||= []).push({ ...path.failure, shipId: path.id, code: "STRIKE_STANDING_INTENT_TIMEOUT",
        message: "No physical detonation can be forecast. A live non-allied hull must be within 12 km; otherwise the strike continues until its timeout." });
    result.strikeRoutes = forecast.paths.filter(path => ids.has(path.id)).map(path => ({
      shipId: path.id, status: path.status, through: path.componentEnd ?? forecast.end, terminalReason: path.intercept?.execution?.terminalReason ?? null,
      conditional: !!path.failure }));
  }
  return result;
}
function* validateGoalDeparture(w, side, command, own, editedFlights, patternStages) {
  const departures = new Set();
  for (const { flight, shipIds } of editedFlights) {
    if (!["orbit", "rendezvous", "capture"].includes(flight.mode) || !flight.bodyId) continue;
    for (const id of shipIds) {
      const ship = own.get(id);
      if (Space.layer(ship) !== 0) continue;
      if (w.bodies.some(body => {
        if (body.id === flight.bodyId) return false;
        const centre = bodyPose(w.bodies, body.id, w.time);
        return Math.hypot(ship.x - centre.x, ship.y - centre.y) < body.radius + 2000;
      })) departures.add(id);
    }
  }
  if (!departures.size) return;
  const forecast = yield* ctx.projectFlight(w, side, command, 300, false, departures,
    { clearanceOnly: true, patternStages, partition: "selected" });
  const impacts = forecast.paths.filter(p => departures.has(p.id) && p.failure?.code === "PREDICTED_SURFACE_IMPACT");
  if (impacts.length) throw ctx.commandError(impacts.map(p => ({ ...p.failure, shipId: p.id,
    path: `groups[${command.groups.findIndex(g => g.shipIds.includes(p.id))}].flight`,
    predictedTime: p.failure.time, forecastHorizon: 300, message: `Unsafe close-body departure: ${p.failure.message}`,
    recovery: "Preview an explicit escape or outward burn to clear the departure body, then retarget. This check covers only the next 300 seconds, not the whole route." })));
}
// Concrete two-leg recovery when every bounded intercept arc strikes one public
// body: hold beside its limb, then intercept. Offered only when the second leg's
// own bounded search succeeds from that point on the same delivered evidence.
function interceptStaging(w, ship, target, flight, bodyId, contacts) {
  const body = w.bodies.find(b => b.id === bodyId);
  const accel = acceleration(ship, flight.emergencyPower === true);
  if (!body || !accel || Space.layer(ship) !== 0) return null;
  const B = bodyPose(w.bodies, bodyId, w.time), Q = { x: target.x + target.vx * (w.time - target.epoch), y: target.y + target.vy * (w.time - target.epoch) };
  const lx = Q.x - ship.x, ly = Q.y - ship.y, length = Math.hypot(lx, ly);
  if (length < 1) return null;
  const nx = -ly / length, ny = lx / length, hull = ship.radius ?? Physical.radius(ship.inventory);
  const segmentClearance = (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((B.x - a.x) * dx + (B.y - a.y) * dy) / Math.max(1e-9, dx * dx + dy * dy)));
    return Math.hypot(a.x + dx * t - B.x, a.y + dy * t - B.y) - body.radius - hull;
  };
  const intercept = Intercept, api = ctx.interceptAPI(w);
  const options = [];
  for (const limb of [.25, .5, 1, 2]) for (const sign of [1, -1]) {
    const clearance = Math.max(100, body.radius * limb), P = { x: B.x + sign * nx * (body.radius + clearance), y: B.y + sign * ny * (body.radius + clearance) };
    const margin = Math.min(segmentClearance(ship, P), segmentClearance(P, Q));
    if (margin > clearance * .5) options.push({ clearance, P, margin, path: Math.hypot(P.x - ship.x, P.y - ship.y) + Math.hypot(Q.x - P.x, Q.y - P.y) });
  }
  options.sort((a, b) => a.clearance - b.clearance || a.path - b.path);
  for (const option of options.slice(0, 2)) {
    const P = option.P, distance = Math.hypot(P.x - ship.x, P.y - ship.y);
    const eta = 2 * Math.sqrt(distance / accel) + Math.hypot(ship.vx - B.vx, ship.vy - B.vy) / accel;
    const timeout = Math.ceil(3 * eta + 60), at = w.time + timeout / 3;
    const staged = { ...clone(ship), x: P.x + B.vx * (at - w.time), y: P.y + B.vy * (at - w.time), vx: B.vx, vy: B.vy };
    const solution = intercept.solve(staged, target, flight, at, w.bodies, api, contacts);
    if (solution.status !== "found") continue;
    const horizon = flight.horizon ?? 21600, round = value => Math.round(value * 1000) / 1000;
    const { horizon: _horizon, ...rest } = flight;
    return { flight: { mode: "sequence", legs: [
      { mode: "waypoint", point: { x: round(P.x), y: round(P.y), vx: round(B.vx), vy: round(B.vy) }, positionTolerance: 50, velocityTolerance: 2, timeout },
      { ...rest, horizon, timeout: Math.min(horizon, RULES.maxFlightHorizon - timeout) },
    ] }, check: { bodyId, limbClearance: Math.round(option.clearance), stagingEta: Math.round(eta),
      secondLegEntryAfterStaging: Math.round(solution.entry - at),
      basis: "Straight-line chord clearance at the current public body pose and a bounded intercept search from the staged point on the same delivered constant-velocity evidence; not a guarantee." } };
  }
  return null;
}
function guidanceContacts(w, ship) {
  return ctx.receiverCombatContacts(ship, [], w.time);
}
function strikePhysicsShips(w) {
  return w.ships.filter(ship => {
    if (!ship.alive || ["complete", "failed"].includes(ship.flightProgress?.status)) return false;
    const legs = ship.flight.mode === "sequence" ?
      ship.flight.legs.slice(ship.flightProgress?.index ?? 0) : [ship.flight];
    return ship.flightProgress?.breachTerminal?.mode === "strike" || legs.some(leg => leg.mode === "strike");
  });
}
function guidanceContactAliases(ship, contacts) {
  const aliases = contactAliasIndex(ship, Fleet);
  if (!aliases.size) return contacts;
  return contacts.filter(c => !c.supersededBy && Fleet.resolveContactId(ship, c.id) === c.id).map(c => {
    const inherited = aliases.get(c.id);
    return inherited?.length ? { ...c, aliases: [...new Set([...(c.aliases || []), ...inherited])] } : c;
  });
}
const formationKey = (id, index) => `${index ?? "standalone"}:${id}`;
function formationPlans(w, side, command, flightEdits, at = w.time, force = false) {
  const plans = new Map();
  for (const [source, group] of flightEdits) {
    if (group.continues && !force) continue;
    for (const [index, flight] of (source.flight.legs?.entries() ?? [[null, source.flight]])) {
      if (flight.mode !== "formation") continue;
      const activeMembers = force || !index ? source.shipIds : source.shipIds.filter(id => {
        const ship = w.ships.find(s => s.id === id && s.side === side);
        return !ship || index >= (captureSequenceProgress(ship, source.flight)?.index ?? 0);
      });
      if (!activeMembers.length) continue;
      const key = formationKey(flight.id, index), groupIndex = command.groups.indexOf(source);
      const path = `groups[${groupIndex}].flight${index === null ? "" : `.legs[${index}]`}`;
      const { onFailure, ...spec } = flight, row = plans.get(key);
      if (group.conflict || row && !ctx.sameMission(row.spec, spec))
        throw ctx.commandError([{ code: "FORMATION_CONFLICT", path: `${path}.id`, legIndex: index,
          message: "Every hull sharing a formation ID at this leg must use the same formation specification.",
          recovery: "Apply one formation patch to the explicit selection, or choose distinct IDs for independent approaches." }]);
      if (row) row.members.push(...activeMembers);
      else plans.set(key, { spec, flight, index, path, members: [...activeMembers] });
    }
  }
  for (const row of plans.values()) {
    const { flight, path, index } = row;
    if (index > 0) {
      const issues = Formation.slotIssues(row.members, flight);
      if (issues.length) throw ctx.commandError(issues.map(issue => ({ ...issue,
        path: `${path}${issue.path.slice("flight".length)}`, legIndex: index })));
      continue;
    }
    const members = row.members.map(id => w.ships.find(s => s.id === id && s.side === side));
    const plan = Formation.plan(members, flight, at, {
      acceleration, maxSpeed: ctx.rulesFor(w).maxSpeed, bodies: w.bodies,
      resolveContact: id => ctx.PlayState.resolveReceiverContact(contactDecisionView(w, side), id, null, { kind: "track" }),
      bodyPose: (id, time) => bodyPose(w.bodies, id, time), heat: ctx.formationHeat,
    });
    if (plan.issues.length) throw ctx.commandError(plan.issues.map(issue => ({ ...issue, legIndex: index,
      path: index === null ? path.replace(/\.flight$/, `.${issue.path || "flight"}`) : path })));
    row.plan = plan;
  }
  return plans;
}
function applyCommands(w, side, command, options) {
  return finishPlanning(applyCommandsWork(w, side, command, options));
}
// The authoritative validation completes before any mutation; the async form only
// yields the host event loop during that validation.
function applyCommandsAsync(w, side, command, options) {
  return finishPlanningAsync(applyCommandsWork(w, side, command, options));
}
function* applyCommandsWork(w, side, command, { assess = true, captain = false, validationWorld = w,
  flightOperation, missionOperation, missionChanges, combatWarnings = true, diagnostics = true, patternStage = true,
  patternStages, spawnPositions } = {}, inheritedEdits) {
  const at = w.time;
  const patternInstall = command?.patternInstall;
  if (patternInstall) { const { patternInstall, ...orders } = command; command = orders; }
  const patternStrikeInstall = command?.patternStrikeInstall;
  if (patternStrikeInstall) {
    ctx.StrikePlans.validateInstall(w, patternStrikeInstall);
    const { patternStrikeInstall: _, ...orders } = command;
    command = orders;
  }
  command = Commands.normalizeCaptainBriefings(Commands.normalizeHold(command));
  if (captain && command.squadrons !== undefined)
    throw ctx.commandError([{ code: "SQUADRON_AUTHORITY", path: "squadrons", message: "Only the commander can change squadron assignments.",
      recovery: "Leave squadron mutations to the commander." }]);
  if (captain && flightOperation?.add?.purpose !== "surface") {
    for (const group of command?.groups || []) if (group.flight) for (const id of group.shipIds || []) {
      const ship = w.ships.find(s => s.id === id && s.side === side);
      if (ship && Commands.captainFlightLocked(ship, at))
        throw ctx.commandError([{ code: "CAPTAIN_FLIGHT_LOCKED", shipId: id, path: "flight",
          message: "Captain flight changes are locked during this commander pass.",
          recovery: "Keep delegated system orders, or wait for the pass to end." }]);
    }
  }
  const departure = patternStage && !patternStages ? ctx.stagePatternDepartures(validationWorld, side, command, captain) : null;
  if (departure) command = departure.orders;
  patternStages ??= departure?.stages ?? [];
  // Consent is replaced at each sealed planning boundary, never inherited.
  const continuing = captain && (flightOperation?.removeOnly || flightOperation?.rated);
  const validationCommand = continuing ? { ...command, groups: command.groups?.map(({ flight, ...group }, index) => {
    if (flight) for (const id of group.shipIds) {
      const ship = w.ships.find(s => s.id === id && s.side === side);
      const validationShip = validationWorld.ships.find(s => s.id === id && s.side === side);
      if (!ship || !validationShip) continue;
      const saved = flightOperation.rated ? { flight: { ...flight, startedAt: ship.flight.startedAt }, progress: ship.flightProgress } :
        ctx.planMissionFlight(ship, flightOperation).next.order;
      validateMissionContinuation(validationWorld, validationShip, saved, `groups[${index}].flight`);
    }
    return group;
  }) } : command;
  const preparedOut = {};
  yield* validateCommandsWork(validationWorld, side, validationCommand, { assess, combatWarnings, diagnostics, preparedOut,
    patternStages, temporaryMissions: !!(missionOperation?.add || missionOperation?.removeOnly) },
  continuing || departure ? undefined : inheritedEdits);
  const topologyIds = ctx.reconfigure(w, side, command.reconfigure, { at, spawnPositions }) || [];
  const resolved = continuing ? resolveCommandContacts(w, side, command) : preparedOut;
  for (const resolution of resolved.resolutions || [])
    ctx.record(w, "contact-target-resolved", { side, ...resolution, time: at });
  const prepared = continuing ? prepareCommandGroups(w, side, resolved.command) : preparedOut.groups;
  if (prepared.issues.length) throw ctx.commandError(prepared.issues);
  if (ctx.Captains) for (const ship of w.ships) ctx.Captains.ensure(ship);
  const formations = formationPlans(topologyIds.length ? w : validationWorld, side,
    prepared.authored, prepared.flightEdits, at, !!flightOperation);
  const held = new Set(command.hold);
  const squadronEdits = !captain && (w.squadrons || command.squadrons?.length) ? new Map() : null;
  for (const group of prepared.expanded.groups || []) for (const id of group.shipIds) {
    const ship = w.ships.find(s => s.id === id);
    ctx.Captains?.ensure(ship);
    const hadHold = !captain && !held.has(id) && Number.isFinite(ship.captain?.commanderHoldAt ?? ship.captain?.commanderHold?.at);
    const previousFlight = ship.flight;
    const flightEdit = prepared.editFor(group), orders = flightOperation ? group : withoutContinuedFlight(group, flightEdit);
    const traceBefore = !captain && ctx.Captains ? ctx.Captains.traceFields(ship, orders) : null;
    const effective = !captain ? Commands.effectiveCaptainDirective(ship, group, at) : null;
    if (effective) ctx.Captains?.installCaptainProgram(ship, effective, at, ctx.rulesFor(w), w);
    else if (group.captain !== undefined) ctx.Captains?.assign(ship, group.captain, at, ctx.rulesFor(w));
    if (orders.flight) {
      if (!captain && patternStage && ship.patternDeparture?.status === "failed" &&
          !w.patterns?.instances.some(row => row.leadId === id && row.recall?.beforeLeadFlight === "recall"))
        delete ship.patternDeparture;
      const progress = !flightOperation ? captureSequenceProgress(ship, group.flight) : undefined;
      const request = plannedFlight(w, ship, group.flight, at, flightEdit, formations, progress);
      const flight = flightOperation && ctx.planMissionFlight(ship, flightOperation, flightOperation.removeOnly ? undefined : { flight: request });
      const next = flight?.next.order.flight || request;
      // Replacing a buried layer does not retask the current flight or reset its clocks.
      if (next === ship.flight) ctx.commitMissionFlight(ship, flight, w);
      else {
        const intel = validationWorld.intel[ship.side];
        if (flightOperation?.recovery || flightOperation?.standing || !flight)
          ctx.retireFlightResponseMissions(w, ship, missionChanges);
        if (flight) ctx.commitMissionFlight(ship, flight, w, intel);
        else {
          ctx.setEffectiveFlight(w, ship, { flight: next, progress, retainActiveCapture: !!progress }, intel);
          if (ship.flightLayers) {
            if (!captain) for (const layer of ship.flightLayers.order.layers) if (layer.purpose === "withdrawal")
              ctx.record(w, "captain-return-cancelled", { side, shipId: ship.id, responseId: layer.ownerId, at, time: at, status: "cancelled",
                activity: { source: "response:return", id: layer.ownerId, officer: "core",
                  reason: "A newer flight order replaced the withdrawal.",
                  trigger: { recovery: "Re-issue the objective flight (e.g. resume-capture) if still intended." } } });
            delete ship.flightLayers;
            MissionLedger.reindex(w, ship);
          }
        }
        const first = next.mode === "sequence" ? next.legs[ship.flightProgress?.index ?? 0] : next;
        if (!captain && !progress) ctx.armCaptureApproach(w, ship, first, at, true);
      }
    }
    // Laser/shield module missions: hull patch, then explicit override resets, then module patches.
    const missionPatch = group.systems || group.moduleMissions || group.resetModuleMissions;
    if (squadronEdits) {
      const fields = ["sensor", "deceiver", "laser", "shield"].filter(field => Object.hasOwn(group.systems || {}, field));
      for (const module of ship.inventory) if ((Object.hasOwn(group.moduleMissions || {}, module.id) ||
          Commands.resetsModule(group, module)) && ["sensor", "deceiver", "laser", "shield"].includes(module.type) &&
          !fields.includes(module.type)) fields.push(module.type);
      if (orders.flight || fields.length) squadronEdits.set(id, { ...(orders.flight && { flight: ship.flightRevision ?? 0 }), fields });
    }
    const wasIdle = hadHold && missionPatch && Commands.taskSummary(ship, at).task === "idle-coast";
    const captureEdits = hadHold && group.moduleMissions ? ship.inventory.filter(m =>
      m.type === "capture" && m.hp > 0 && group.moduleMissions[m.id]?.mode === "capture").map(m => [m, m.captureState]) : null;
    if (!captain && ctx.Captains && missionPatch)
      ctx.Captains.commanderMissionTransition(w, ctx.systemApi, ship, () => ctx.applySystemPatch(w, ship, group, { captain, missionChanges }));
    else ctx.applySystemPatch(w,ship,group,{captain, missionChanges, missionOperation:
      (missionOperation?.add || missionOperation?.remove)?.ownerShipId === id ? missionOperation : undefined});
    if (hadHold && (ship.flight !== previousFlight || wasIdle && Commands.taskSummary(ship, at).task !== "idle-coast" ||
        captureEdits?.some(([module, before]) => module.captureState !== before && module.captureState?.flight))) {
      delete ship.captain.commanderHold;
      delete ship.captain.commanderHoldAt;
    }
    if (group.systems?.surfaceAvoidance === false && ctx.releaseWaivedSurfaceProtection(w, ship)) missionChanges?.push(id);
    if (effective) ctx.Captains?.fleetOrders(ship, orders, at, traceBefore, ctx.rulesFor(w), effective, w);
    if (w.strikes && ctx.StrikePlans && !ctx.StrikePlans.abortsHull(w, patternStrikeInstall, id))
      ctx.StrikePlans.refreshOverride(w, ctx.systemApi, ship, orders);
  }
  // A commander hold acknowledges an idle reserve hull until its next idle episode or captain failure.
  // commanderHold records the consecutive-hold streak and any stated purpose/review point
  // (own decision bookkeeping only; no physical effect).
  if (!captain) {
    const purposes = new Map((command.holdPurposes || []).flatMap(entry => entry.shipIds.map(id => [id, entry])));
    for (const id of command.hold || []) {
      const ship = w.ships.find(s => s.id === id && s.side === side);
      if (!ship?.captain) continue;
      ship.captain.commanderHoldAt = at;
      // A hold streak lasts while the hull keeps one idle episode (or one installed flight); a same-boundary
      // reapplication adds no boundary.
      const turn = w.planningSchedule?.[side]?.sideTurn ?? w.turn;
      const prev = ship.captain.commanderHold, same = prev?.turn === turn, stated = purposes.get(id);
      const idle = Commands.taskSummary(ship, at);
      const streak = !!prev && (same || ((idle.task === "idle-coast" ? idle.idleSince : ship.flight?.startedAt) ?? -Infinity) <= prev.at);
      const kept = !stated && streak && prev.purpose && !(Number.isFinite(prev.reviewAt) && prev.reviewAt <= at) &&
        !(Number.isFinite(prev.reviewTurn) && prev.reviewTurn <= turn) ? prev : null;
      ship.captain.commanderHold = { since: streak ? prev.since : at, sinceTurn: streak ? prev.sinceTurn : turn,
        at, turn, boundaries: streak ? prev.boundaries + (same ? 0 : 1) : 1,
        purpose: stated ? stated.purpose.trim() : kept?.purpose ?? null, statedAt: stated ? at : kept?.statedAt ?? null,
        reviewAt: stated ? stated.untilTurn !== undefined ? null : at + (stated.reviewAfterSeconds ?? 3600) : kept?.reviewAt ?? null,
        reviewTurn: stated ? stated.untilTurn ?? null : kept?.reviewTurn ?? null };
    }
  }
  if (spawnPositions) return; // Publish only the final arrival cohort, never coincident or partly built hulls.
  if (!captain) (w.rolloutRequests ||= {})[side] = { turn: w.planningSchedule?.[side]?.sideTurn ?? w.turn,
    duration: command.duration ?? commandLimits(w).defaultDuration,
    windows: w.decisionCadence === "fixed-planning" ? command.continueWindows ?? 1 : 1 };
  if (patternInstall) PatternInstances.install(w, side, patternInstall);
  if (patternStages.length) ctx.installPatternDepartures(w, patternStages);
  if (!captain && command.patternDirectives)
    PatternLinks.commander(w, ctx.systemApi, side, command.patternDirectives, true);
  if (!captain && patternStage && w.patterns) ctx.updatePatternStations(w, side);
  ctx.dockTargets(w);
  if (w.patterns) ctx.settlePatternDepartures(w);
  if (patternStrikeInstall && ctx.StrikePlans) ctx.StrikePlans.apply(w, ctx.systemApi, side, patternStrikeInstall);
  if (!captain && preparedOut.wakeRules) w.planningSchedule[side].wakeRules = preparedOut.wakeRules;
  if (command.squadrons?.length) Squadrons.installMutations(w, command.squadrons, preparedOut.squadrons);
  if (squadronEdits) Squadrons.recordManual(w, side, squadronEdits);
  Fleet.publishPassivePictures(w, ctx.systemApi, true);
  ctx.remember(w);
}
  return {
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
    resolveCommandContacts, contactDecisionView, sameSubmittedFlight, sequenceFailureBlocks, sequenceFailureLocation,
    standingInstanceTerminal, strikePhysicsShips, validateCommandShape,
    validateCommands, validateCommandsAsync, validateCommandsWork, validateFlight,
    validateGoalDeparture, validateMissionContinuation, validateSubmission, validateSubmissionAsync,
    withoutContinuedFlight,
  };
}
module.exports = { create };
