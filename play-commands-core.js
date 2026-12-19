(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("./fleet-catalogue.js") : root.CbeamsFleetCatalogue,
    typeof module === "object" && module.exports ? require("./module-physics.js") : root.ModulePhysics,
    typeof module === "object" && module.exports ? require("./ordinary-parameters.js") : root.CbeamsOrdinaryParameters,
    typeof module === "object" && module.exports ? require("./json-snapshot.js") : null,
    typeof module === "object" && module.exports ? require("./captain-schema.js") : root.CbeamsCaptainSchema,
    typeof module === "object" && module.exports ? require("./orbital-kinematics.js") : root.CbeamsOrbitalKinematics,
    typeof module === "object" && module.exports ? require("./celestial-ephemeris.js") : root.CelestialEphemeris,
    typeof module === "object" && module.exports ? require("./wake-rules.js") : root.CbeamsWakeRules,
    typeof module === "object" && module.exports ? require("./squadron-schema.js") : root.CbeamsSquadronSchema);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsPlayCommandsCore = api;
})(typeof globalThis === "object" ? globalThis : this, function (Catalogue, Physics, Parameters, JsonSnapshot, CaptainSchema, Kinematics, Celestial, WakeRules, SquadronSchema) {
  "use strict";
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
  const object = (properties = {}, required = []) => ({ type: "object", properties, required, additionalProperties: false });
  const array = (items, extra = {}) => ({ type: "array", items, ...extra });
  const str = { type: "string" }, num = { type: "number" }, bool = { type: "boolean" };
  const integer = { type: "integer" }, nullable = s => ({ anyOf: [s, { type: "null" }] });
  const enumeration = values => ({ type: "string", enum: values });
  const ids = array(str), layer = { type: "integer", enum: [0, 1, 2] };
  const routeLayer = { type: "integer", minimum: 0 };
  const point = object({ x: num, y: num, vx: num, vy: num, layer }, ["x", "y", "vx", "vy"]);
  const emergencyPower = { ...bool, description: "Rules 15+: drives may run at 1.5x rated force on this leg. Heat builds while above rated; long overdrive can burn out drives (destroyed hardware)." };
  function publicPlanningInputs(source) {
    const { rules, objectives, relicScore, publicRelicSites, timeLimit, scenario, rolloutWindow, decisionCadence } = source.public ?? source;
    return { rules, objectives: objectives ?? { total: rules?.relicCount, target: rules?.victoryTarget, score: relicScore },
      publicRelicSites: publicRelicSites ?? [], timeLimit: timeLimit ?? scenario?.timeLimit ?? null, rolloutWindow, decisionCadence };
  }
  const slot = object({ forward: num, lateral: num }, ["forward", "lateral"]);
  const rangeGate = { oneOf: [object({ contactId: { ...str,
    description: "Receiver contact ID, or any-contact: nearest fresh receiver-delivered enemy ranged estimate. No pre-existing contact required for any-contact." },
    range: { ...num, exclusiveMinimum: 0 },
    maneuverDeltaV: { ...num, exclusiveMinimum: 0, maximum: 1200,
      description: "Optional km/s: also end coast on a newer receiver-delivered velocity change exceeding this plus 3sigma combined velocity error. Baseline is the first usable estimate on this leg; relays do not freshen it. Unknown velocity uncertainty cannot trigger." },
    maxAgeSeconds: { ...num, minimum: 0, maximum: 180 } }, ["contactId", "range"]),
    object({ bodyId: str, range: { ...num, exclusiveMinimum: 0 },
      reference: { ...enumeration(["surface", "center"]), description: "Public ephemeris distance; surface is default." } }, ["bodyId", "range"])] };
  rangeGate.description = "Ordinary zero-thrust coast. until:{bodyId,range,reference?} uses public ephemerides; until:{contactId:'any-contact',range} waits for fresh own/relayed enemy range. Strike contactId:'gate' binds the contact gate's chosen local ID; nearest-contact waits/binds without a prior gate. Named contacts also allow maneuverDeltaV. Finite timeout stops later legs; preview whole-route clearance.";
  const formationObjective = { oneOf: [
    object({ point, offset: slot }, ["point"]),
    object({ bodyId: str, offset: slot }, ["bodyId"]),
    object({ contactId: str, offset: slot }, ["contactId"]),
  ] };
  const formationFields = {
    id: { ...str, minLength: 1, maxLength: 64, description: "Identical formation IDs/specifications in this command coordinate all explicitly addressed hulls. Continuing other hulls does not retask them." },
    objective: formationObjective, leadId: str, pattern: enumeration(["line", "column", "wedge", "custom"]),
    spacing: { ...num, minimum: 0, maximum: 100000 }, offsets: array(slot, { minItems: 1, maxItems: 256 }),
    approachBearing: num, arrivalAfter: { ...num, minimum: 5, maximum: 86400 },
    echelonSeconds: { ...num, minimum: 0, maximum: 86400 }, timeout: { ...num, minimum: 5, maximum: 86400 },
    maintainStation: bool, leadMaxAge: { ...num, minimum: 1, maximum: 3600 },
    positionTolerance: { ...num, minimum: 1, maximum: 10000 }, velocityTolerance: { ...num, minimum: .01, maximum: 600 },
  };
  const impactBodyId = { ...str, minLength: 1, maxLength: 100,
    description: "v21 commander only: allow physical impact with this public body on this leg only. Hull loss, no surface-triggered blast." };
  const flightFields = {
    coast: { impactBodyId }, burn: { heading: num, power: num, duration: num, impactBodyId },
    escape: { heading: { ...num, description: "Radians. Omit on a standalone layer-0 escape to choose a body-clear outward heading at the planning boundary." } },
    evasive: { duration: num },
    strike: { impactBodyId, contactId: { ...str, description: "Local contact; gate binds the preceding contact coast gate; nearest-contact binds once to the nearest fresh receiver-delivered enemy range. Missing evidence means zero-thrust wait." }, cargoId: str, horizon: num,
      terminalThrust: { const: "if-needed", description: "Coast on a timely, close predicted pass; correct only on a current receiver-delivered ranged estimate. Omit for ordinary powered homing." },
      fuseRadius: { ...num, minimum: 1, maximum: 12, description: "Armed trigger radius km; omit for delivered-estimate closest approach. Effect radius stays 12 km." },
      fuseMaxSigma: { ...num, minimum: 1, maximum: 2000, description: "Optional km: withhold the predictive detonation while own propagated target sigma exceeds this; the warhead keeps homing. Not with fuseRadius. Omit for the ordinary fuse." },
      fuseMaxAge: { ...num, minimum: 1, maximum: 180, description: "Optional seconds: withhold predictive detonation when the original delivered measurement is older than this. State propagation/relays do not refresh age. Not with fuseRadius; does not disarm physical proximity/contact. Default off." },
      arm: { ...enumeration(["terminal", "immediate"]), description: "strike-armed-v1 only: terminal (default) latches at fresh own delivered target range; immediate arms 0.5s after this strike starts. Otherwise inert, including contact." },
      armRange: { ...num, minimum: 12, maximum: 2000, description: "Terminal arming range km, centre-to-centre; default 100. Evidence age ≤180s, ranged, delivered to this hull; never bearings or truth." } },
    orbit: { bodyId: str,
      altitude: { ...num, description: "Altitude in km (10–100000)." },
      direction: { type: "integer", enum: [-1, 1] },
      arrivalAngle: { ...num, description: 'Body-relative map radians (-1000 to 1000), counter-clockwise from +x.' },
      hold: { ...enumeration(["station"]), description: "Hover at altitude and arrivalAngle; omit both on a standalone station hold to match the current body-relative altitude and angle. Omit hold for circular orbit." } },
    rendezvous: { bodyId: str, shipId: str, altitude: num, direction: { type: "integer", enum: [-1, 1] }, arrivalAngle: num },
    capture: { bodyId: { ...str, description: "Public starting-site bodyId or independently qualified body. Static public knowledge satisfies survey qualification, not geometry or current occupancy." },
      cargoId: { ...str, description: "Receiver-local delivered mobile cargo ID; never a public starting-site ID." }, moduleId: str },
    intercept: { contactId: str, cargoId: str,
      profile: { ...enumeration(["rendezvous", "least-time", "combat-flyby"]),
        description: "least-time finishes at weapon-range entry regardless of carried hardware; combat-flyby seeks laser cadence opportunities; rendezvous matches velocity. Use mode:strike for explicit warhead terminal homing." },
      horizon: num, opportunities: integer, approachBearing: num, relativeSpeed: num, range: num,
      positionTolerance: num, velocityTolerance: num },
    waypoint: { point: { ...point, properties: { ...point.properties, layer: routeLayer }, description: "Barycentric local position/velocity at actual leg activation. Target = position + velocity × elapsed leg seconds; not a body-relative orbit. Use orbit/capture bodyId for body-relative work." },
      layer: routeLayer, positionTolerance: num, velocityTolerance: num },
    station: { shipId: str, bodyId: str, contactId: str,
      offset: object({ x: num, y: num }, ["x", "y"]),
      maxAgeSeconds: { ...num, minimum: 0, maximum: 180 }, positionTolerance: num, velocityTolerance: num },
    formation: formationFields,
    "breach-intercept": { contactId: str, bodyId: str, point: object({ x: num, y: num, vx: num, vy: num, layer }, ["x", "y"]),
      toLayer: { ...layer, description: "Adjacent destination layer; defaults to 0." }, leadSeconds: { ...num, minimum: 0, maximum: 180 },
      terminalThrust: { const: "if-needed" }, fuseRadius: { ...num, minimum: 1, maximum: 12 },
      fuseMaxSigma: { ...num, minimum: 1, maximum: 2000 }, fuseMaxAge: { ...num, minimum: 1, maximum: 180 },
      arm: enumeration(["terminal", "immediate"]), armRange: { ...num, minimum: 12, maximum: 2000 },
      closestApproachFuse: bool },
    translate: { nodeId: str, toLayer: routeLayer }, "crash-translate": { toLayer: layer },
  };
  for (const mode of Object.keys(flightFields)) if (!["coast", "crash-translate"].includes(mode)) flightFields[mode].emergencyPower = emergencyPower;
  const requiredFields = {
    coast: [], burn: ["heading", "power", "duration"], escape: [], evasive: [], orbit: ["bodyId"],
    rendezvous: [], capture: [], intercept: [], strike: [], waypoint: ["point"],
    translate: ["nodeId"], "crash-translate": ["toLayer"], "breach-intercept": [],
    formation: ["id", "objective", "timeout"], station: [],
  };
  function flightVariant(mode, leg = false, brakingStation = false) {
    const fallback = { type: "integer", minimum: 0, maximum: 15,
      description: "Optional zero-based later leg index to execute if this leg fails/times out. Explicit fallback only; preview its gravity/clearance. Without it later legs stop and the hull coasts." };
    if (mode === "coast" && leg) return { oneOf: [
      object({ mode: { const: mode }, until: rangeGate, timeout: num, onFailure: fallback, impactBodyId }, ["mode", "until", "timeout"]),
      object({ mode: { const: mode }, duration: num, onFailure: fallback, impactBodyId }, ["mode"]),
    ] };
    const timed = ["coast", "burn", "escape", "evasive"].includes(mode);
    const shorthand = leg ? {} : mode === "strike" ? {
      coastSeconds: { ...num, minimum: .05, description: "Timed zero-thrust coast before terminal homing starts. No strike arming or fuse during staging." },
    } : brakingStation ? {
      brakeFirst: { const: true, description: "With a public bodyId, first cancel current body-relative velocity with a rated burn, then station. Preview clearance; the burn estimate ignores gravity." },
    } : {};
    const schema = object({ mode: { const: mode, ...(mode === "strike" ? {
      description: "Terminal homing; live drive/warhead. Contact-free cold route: ballistic_aim for one boost, coast until:{contactId:'any-contact',range}, then strike contactId:'gate'. Or coast to public bodyId/range, then nearest-contact. Unknown/stale range waits cold. Validate full clearance; orbit/approach are powered guidance, not coast. Systems are separate; cold is not invisible.",
    } : mode === "breach-intercept" ? {
      description: "Approach the mapped projection of a destination-layer contact, point or public body. Coast through a loud 10-second breach, lose half the live drives (rounded up), then strike or intercept using destination-layer evidence.",
    } : mode === "station" ? {
      description: "Ordinary engine only. Approach and continuously hold a map-frame offset (km) from exactly one shipId, public bodyId or delivered ranged contactId. Friendly navigation/contact evidence is receiver-local, age-limited and extrapolated; unavailable evidence means no thrust. Unlike rendezvous this never docks. Use orbit hold:station for a surface-relative shell approach.",
    } : {}) }, ...flightFields[mode], ...shorthand, ...(leg ? { [timed ? "duration" : "timeout"]: num, onFailure: fallback } : {}) },
      [...new Set(["mode", ...requiredFields[mode], ...(leg && !timed ? ["timeout"] : []),
        ...(leg && mode === "escape" ? ["heading"] : []),
        ...(mode === "station" ? brakingStation ? ["bodyId", "brakeFirst"] : ["offset"] : [])])]);
    if (mode === "orbit" && leg) schema.dependencies = { hold: ["altitude", "arrivalAngle"] };
    if (mode === "breach-intercept") {
      const { contactId, point, bodyId, ...common } = schema.properties;
      return { oneOf: Object.entries({ contactId, point, bodyId }).map(([field, value]) =>
        object({ ...common, [field]: value }, [...schema.required, field])) };
    }
    return schema;
  }
  const leg = { oneOf: Object.keys(flightFields).map(mode => flightVariant(mode, true)) };
  const captainFlightLock = { const: "until-pass", description: "Commander only. Hold captain flight changes through this burn, strike or full sequence; systems remain delegated. Ends on completion, failure or replacement." };
  const delegatedFlight = { description: "Use duration for timed burns; goal timeouts belong to sequence legs. Order editors accept a standalone goal timeout as shorthand for a one-leg sequence.", oneOf: [...Object.keys(flightFields).flatMap(mode => {
    const schema = flightVariant(mode);
    return schema.oneOf ?? [schema];
  }), flightVariant("station", false, true),
    { ...object({ mode: { const: "sequence" }, legs: array(leg, { minItems: 1, maxItems: 16 }) }, ["mode", "legs"]),
      description: "To depart after live pickup, put the same active capture first (same target and compatible module), then escape. This keeps the capture clock; timeout is measured from the original start." }] };
  const flight = { ...delegatedFlight, oneOf: delegatedFlight.oneOf.map(schema =>
    ["burn", "strike", "sequence"].includes(schema.properties.mode.const) ?
      { ...schema, properties: { ...schema.properties, captainFlightLock } } : schema) };
  const schedule = object({ period: num, duty: num, phase: num }, ["period", "duty", "phase"]);
  const arcWidth = { ...num, minimum: .05, maximum: Physics.MAX_ARC_INPUT };
  const aimId = { ...str, minLength: 1, maxLength: 256 };
  const aimTarget = { contactId: aimId, bodyId: aimId, point: object({ x: num, y: num }, ["x", "y"]) };
  const aimClock = { arriveAt: num, coastSeconds: { ...num, exclusiveMinimum: 0, maximum: 3600 } };
  const aimBurn = {
    burnSeconds: { ...num, minimum: .05, maximum: 120 },
    loftSide: enumeration(["auto", "left", "right", "direct"]),
  };
  const aimPower = { ...num, minimum: 0, maximum: 1 };
  const { arm, armRange, fuseRadius, fuseMaxSigma, fuseMaxAge, terminalThrust } = flightFields.strike;
  const aimTerminal = {
    terminalStrike: { oneOf: [bool, object({ arm, armRange, fuseRadius, fuseMaxSigma, fuseMaxAge, terminalThrust,
      closestApproachFuse: { ...bool, description: "Default true (predictive fuse unless fuseRadius is supplied). False uses proximity; radius defaults to 12 km." } })],
    description: "Optional conditional terminal leg for a powered warhead hull. It needs its own delivered range to steer or arm by range." },
    terminalLeadSeconds: { ...num, minimum: .5, maximum: 120 },
  };
  const ballisticAim = object({ shipId: aimId, ...aimTarget, ...aimClock, ...aimBurn, ...aimTerminal, impactBodyId,
    offsetKm: { ...num, minimum: 0, maximum: 100000 },
    offsetBearingRad: num, toleranceKm: { ...num, minimum: .01, maximum: 100 },
    minClearanceKm: { ...num, minimum: 0, maximum: 10000 }, maxPower: aimPower }, ["shipId"]);
  ballisticAim.description = "Plot a rated boost and coast to a delivered ranged contact, public body offset, or point. Own hulls in layer 0 only. Choose arriveAt or coastSeconds. Reports miss, clearance, conditional terminal evidence and a suggested feasible arrival when found. Evidence quality does not gate the solve. Optional terminalStrike needs a live warhead. No orders issued.";
  const coordinateSalvo = object({ target: { oneOf: Object.entries(aimTarget).map(([field, schema]) =>
    object({ [field]: schema }, [field])) }, ...aimClock, ...aimBurn, window: object({ earliestAt: num, latestAt: num }),
  entries: array(object({ shipId: aimId, role: enumeration(["vanguard", "striker", "jammer", "sensor", "breach"]),
    arrivalOffsetSeconds: { ...num, minimum: -3600, maximum: 3600 },
    offsetSeconds: { ...num, minimum: -3600, maximum: 3600, description: "Arrival offset from the salvo epoch; alias for arrivalOffsetSeconds." },
    toLayer: { const: 0 }, leadSeconds: { ...num, minimum: 0, maximum: 180 }, ...aimBurn, maxPower: aimPower, ...aimTerminal,
    shieldHeading: enumeration(["target", "auto"]), jamTarget: bool,
    sensorMode: enumeration(["passive", "active"]), sensorWidthRad: arcWidth }, ["shipId"]), { minItems: 1, maxItems: 16 }) },
  ["target", "entries"]);
  coordinateSalvo.description = "Coordinate up to 16 own hulls with arrival offsets and shield, jammer or sensor tasking. Omit arriveAt and coastSeconds to search for the first feasible salvo, optionally within window:{earliestAt?,latestAt?}. Each solved entry reports conditional terminal evidence, separately from route feasibility. A failed explicit plot reports limiting hulls and a suggested arrival when found. role:breach schedules a layer-1 hull's spool to layer 0 before its pass (optional leadSeconds). Support retains flight unless given ballistic settings. No orders issued.";
  const common = { heading: num, width: arcWidth, targetId: nullable(str), schedule: nullable(schedule) };
  // Rules v18 module bands (spectral-law.js BANDS); quantum-endpoint is sensed but not deception-taskable.
  const moduleBands = ["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead", "quantum-endpoint"];
  const taskBand = nullable(array(enumeration(moduleBands.slice(0, 7)), { maxItems: 7, uniqueItems: true }));
  const pinExpiresAt = { ...nullable({ ...num, minimum: 0 }),
    description: "Absolute simulated seconds. At expiry a pin falls back to auto without changing activity, fire enablement or flight. null clears expiry. Replacing or clearing a target clears its old expiry unless supplied again." };
  const settings = {
    navigation: object({ mode: enumeration(["coast", "guided", "burn", "evasive"]), heading: num, power: num, duration: num, targetId: nullable(str) }),
    sensor: object({ ...common, mode: enumeration(["auto", "fixed", "track", "off"]), active: bool,
      policy: enumeration(["coverage", "precision", "pursuit"]), focusWidth: arcWidth, pinExpiresAt }),
    shield: object({ ...common, mode: enumeration(["fixed", "track"]), enabled: bool,
      strategy: enumeration(["steady", "cycle", "sync-open", "sync-closed"]), syncSystem: enumeration(["laser", "sensor", "deceiver"]),
      syncGroupId: { ...nullable(str), description: "Required for sensor/deceiver task windows (implicit sensor-all/deceiver-all); not laser." } }),
    deceiver: object({ ...common, mode: enumeration(["fixed", "track", "jam"]), enabled: bool,
      effect: enumeration(["none", "conceal", "displace", "jam", "project"]), signalTargetId: { ...str,
        description: "Self or a same-layer allied hull for conceal/displace. Jam and project emit from self (or this hull's own ID)." },
      bearingOffset: { ...num, minimum: -.5, maximum: .5,
        description: "Signed radians. Displace: optional cap, default positive at full capability. Project: magnitude at least .01, default +.15." } }),
    laser: object({ ...common, mode: enumeration(["auto", "fixed", "track"]),
      pinExpiresAt,
      enabled: { ...bool, description: "Weapons free (true, default) or hold laser fire (false, suppresses firing emissions). Ship systems patches apply to all lasers; moduleMissions can task one laser. Retains target priority and flight." },
      priority: enumeration(["time-to-impact", "nearest", "threat-utility"]), shieldPriority: enumeration(["ignore", "prefer", "avoid"]),
      firePolicy: { ...enumeration(["standard", "eliminate"]),
        description: "eliminate needs mode track + targetId" }, targetIds: {
        ...nullable(array(str, { minItems: 1, maxItems: 64, uniqueItems: true })),
        description: "Prioritized track IDs; targetId defaults to the first. Fleet/alias IDs resolve per hull, and IDs naming one merged track keep its first position. null clears; changing primary/mode clears inherited lists. Missing receiver evidence waits. Clear eligible alternatives precede enemy interposers." },
      maxEvidenceAge: { ...nullable({ ...num, minimum: 0, maximum: 86400 }),
        description: "Stop beyond original measurement age (s), not relay age. null/omitted: unchanged defaults. Ship/module intent." } }),
    launch: object({ priority: enumeration(["first", "grouped", "larger"]) }),
  };
  for (const type of ["sensor", "deceiver"]) {
    const task = object({ ...settings[type].properties, id: str, name: str, moduleIds: ids },
      ["id", "name", "moduleIds", "mode", "heading", "width", ...(type === "sensor" ? ["active", "policy", "focusWidth"] : ["effect", "signalTargetId"])]);
    settings[type].properties.groups = array(task, { description: `Replaces ${type} assignments: include every installed ${type} module ID exactly once, including ablated hardware. Hull fields do not assign omitted modules. Omit groups to retask all current groups without changing membership.` });
  }
  settings.sensor.properties.excludeFromFusion = { ...bool,
    description: "Exclude this hull's passive bearings from shared cross-fixes. Local reception and active ranging continue. Defaults false." };
  // Assembly omits deception band tasking (planning-time, rules v18); the server still validates it.
  const deploymentSystems = object({ ...settings });
  const bandFields = {
    concealBands: { ...taskBand, description: "Manual conceal only; null = ['deceiver']; combined cap with projectBands: 7." },
    projectBands: { ...taskBand, description: "Project: 1–7 phantom bands, default drive and laser. Manual conceal: add bands to the hull spectrum." },
    allocation: { ...enumeration(["manual", "cloak-vessel", "hide-identity"]),
      description: "Conceal only, default manual. Automatic presets protect self or a same-layer ally; clear both manual lists with null in the same patch." } };
  const deceiverTask = settings.deceiver.properties.groups.items;
  settings.deceiver = object({ ...settings.deceiver.properties, ...bandFields,
    groups: { ...settings.deceiver.properties.groups,
      description: `${settings.deceiver.properties.groups.description} An empty list with effect:none clears the explicit groups.`,
      items: { ...deceiverTask, properties: { ...deceiverTask.properties, ...bandFields } } } });
  settings.deceiver.properties.mode = { ...settings.deceiver.properties.mode,
    description: "Fixed uses heading; track follows a delivered/public/friendly targetId. Conceal and displace affect signalTargetId, not the pointing target. Narrow beams strengthen displacement and passive phantom projection." };
  settings.laser = object({ ...settings.laser.properties, mode: { ...settings.laser.properties.mode,
    description: "auto selects eligible delivered enemy contacts; priority time-to-impact favors incoming threats, without a size filter. track uses targetId/targetIds. Range, evidence, cadence and clear sight still apply." } });
  settings.sensor = object({ ...settings.sensor.properties, targetId: { ...common.targetId,
    description: "track + targetId cues a delivered contact; body IDs cue bodies, not nearby contacts." } });
  // stagger is a command-time instruction, never a stored hull setting: it expands into per-module cycle phases.
  const shieldPatch = object({ ...settings.shield.properties, stagger: { type: "boolean", const: true,
    description: "With strategy cycle and a schedule {period,duty,phase}: phase the hull's enabled live shield modules (ID order) at phase+i*period/N so their on-windows stagger instead of opening together. Expands into per-module schedule overrides; needs two or more enabled live shields. Reissue after shield losses to restagger the remaining modules." } });
  const taskingPatch = type => object({ ...settings[type].properties,
    groups: nullable({ ...settings[type].properties.groups,
      description: `${settings[type].properties.groups.description} Use null to clear assignments and inherit the hull settings.` }) });
  const systems = object({ sensor: taskingPatch("sensor"), shield: shieldPatch, deceiver: taskingPatch("deceiver"), laser: settings.laser,
    surfaceAvoidance: { ...bool, description: "Collision avoidance for this hull. Defaults on. Off allows fatal impacts, not weapon discharge through surfaces." } });
  const moduleTask = mode => {
    const schema = flightVariant(mode);
    for (const field of ["moduleId", "emergencyPower"]) delete schema.properties[field];
    return schema;
  };
  const moduleMissionSettings = { laser: settings.laser, shield: settings.shield, capture: moduleTask("capture"),
    ...Object.fromEntries(["sensor", "deceiver"].map(type => [type,
      object(Object.fromEntries(Object.entries(settings[type].properties).filter(([field]) =>
        field !== "groups" && field !== "excludeFromFusion")))])) };
  const moduleMissionKinds = Object.keys(moduleMissionSettings);
  const moduleResetKinds = ["laser", "shield"];
  const moduleMission = nullable({ anyOf: Object.values(moduleMissionSettings) });
  const moduleMissions = { type: "object", additionalProperties: moduleMission,
    description: "Per-module overrides keyed by owned hardware ID. null cancels a capture task or returns a sensor, shield, laser or deceiver to the hull default. Deceiver jam, project and none default to signalTargetId:'self' when set by a module override." };
  const resetModuleMissions = { ...array(enumeration(moduleResetKinds), { maxItems: 2 }),
    description: "Clear every per-module laser and/or shield override on the hull back to the hull default (after this group's systems patch); moduleMissions in the same group then apply on top." };
  const watchEvents = ["orders", "damage", "cargo", "flight-failed", "flight-complete", "contacts", "messages",
    "capability-lost", "navigation-danger", "threat-proximity", "shield-low", "shield-draining", "coverage-loss", "sustained-cover", "incoming-beams", "depletion-under-fire"];
  const responseEvents = [...watchEvents, "contact-band", "drive-heat", "fire-lane-blocked", "protected-threat", "bearing-threat", "payload-threat", "threat-bearing", "terminal-protection", "fire-quality", "isolated-shot", "friendly-distress", "cargo-acquired"];
  const escalationEvents = responseEvents.filter(event => !["incoming-beams", "contact-band", "drive-heat"].includes(event));
  const contactBand = object({ band: enumeration(moduleBands), minConfidence: { ...num, exclusiveMinimum: 0, maximum: 1 },
    maxAgeSeconds: { ...num, minimum: 0, maximum: 600 }, rangeKm: { ...num, exclusiveMinimum: 0 }, closing: bool },
  ["band", "minConfidence", "maxAgeSeconds"]);
  contactBand.description = "Delivered non-friendly contact with band confidence ≥ minConfidence and age ≤ maxAgeSeconds; rangeKm/closing need a ranged estimate.";
  const watchReserveAlternatives = fields => [
    object({ ...fields, reserveSignals: { ...fields.reserveSignals, minItems: 1 } }),
    object({ ...fields, reserveDecisions: { const: 0 } }, ["reserveDecisions"]),
  ];
  const watch = object({
    verbs: array(enumeration(["orbit", "intercept", "rendezvous", "evade", "tail", "point"])),
    points: array(object({ id: str, name: str, ...point.properties }, ["id", "name", "x", "y", "vx", "vy", "layer"]), { maxItems: 16 }),
    decisionSeconds: { ...num, minimum: 15, maximum: 600 },
    reserveDecisions: { type: "integer", minimum: 0, maximum: 10, default: CaptainSchema.DEFAULT_MD1_RESERVE,
      description: "Per own turn, protect this many MD-1 calls from routine use." },
    reserveSignals: array(enumeration(CaptainSchema.MD1_RESERVE_SIGNALS), { minItems: 0, maxItems: 16, uniqueItems: true,
      default: CaptainSchema.DEFAULT_MD1_RESERVE_SIGNALS,
      description: "Receiver-local reserve triggers. An empty list requires reserveDecisions: 0." }),
    escalations: array(object({ when: enumeration(escalationEvents), minHpLoss: num, description: str }, ["when", "description"]), { maxItems: 16 }),
  });
  const range = (minimum, maximum) => ({ type: "number", minimum, maximum });
  const count = (minimum, maximum) => ({ type: "integer", minimum, maximum });
  const fitsNumber = (value, { type, minimum, maximum, exclusiveMinimum }) => Number.isFinite(value) &&
    (type !== "integer" || Number.isInteger(value)) &&
    !(value < minimum || value > maximum || value <= exclusiveMinimum);
  const evasionBudget = object({
    maxBurnSeconds: range(1, 30), maxPower: range(.01, 1), maxAwaySeconds: range(30, 600),
    maxCouplingLossSeconds: range(0, 3600), maxObjectiveDelaySeconds: range(0, 86400),
    maxDisplacementKm: range(.01, 100000), maxHeat: range(0, 10), minClearanceKm: range(0, 100000),
  }, ["maxBurnSeconds", "maxPower", "maxAwaySeconds", "maxCouplingLossSeconds", "maxObjectiveDelaySeconds"]);
  const authorityBound = field => field === "minClearanceKm" ? "minimum" : "maximum";
  const delegatedBounds = (budget, fields = Object.keys(evasionBudget.properties)) => Object.fromEntries(fields
    .filter(field => Number.isFinite(budget?.[field])).map(field =>
      [field, { type: "number", [authorityBound(field)]: budget[field] }]));
  const evasionNumbers = { power: { ...num, exclusiveMinimum: 0, maximum: 1 }, duration: range(1, 600),
    cooldown: range(1, 600), maxCount: count(1, 16) };
  const evasionBurn = { duration: "maxBurnSeconds", power: "maxPower" };
  const payloadBurn = { evadeSeconds: "maxBurnSeconds", power: "maxPower", "return.maxAwaySeconds": "maxAwaySeconds" };
  const authoredBurnBounds = (budget, fields) => Object.entries(fields).flatMap(([path, field]) =>
    Number.isFinite(budget?.[field]) ? [{ path: path.split("."), field, maximum: budget[field] }] : []);
  const burnExcess = (input, budget, fields) => authoredBurnBounds(budget, fields).find(({ path, maximum }) =>
    path.reduce((row, key) => row?.[key], input) > maximum);
  const authority = object({ flightModes: array(enumeration([...Object.keys(flightFields).filter(m => m !== "formation"), "sequence"])),
    systems: array(enumeration(["sensor", "laser", "shield", "deceiver"])), moduleMissions: bool,
    moduleSystems: array(enumeration(["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead"])),
    amendOrders: bool, communicate: bool, separate: bool, dock: bool,
    surfaceAvoidance: { ...bool, description: "Explicit v21 grant to disable collision avoidance on this captain's own hull. Re-enabling requires no grant." },
    evasion: evasionBudget },
  ["flightModes", "systems"]);
  const childOrders = object({ flight: delegatedFlight, systems, moduleMissions, resetModuleMissions });
  const separation = object({ moduleIds: ids, childId: str, name: str, orders: childOrders }, ["moduleIds", "childId"]);
  const scopedOrders = object({ flight: delegatedFlight, systems, moduleMissions, resetModuleMissions,
    messages: array(object({ to: str, text: str }, ["to", "text"]), { maxItems: 4 }),
    separations: array(separation, { maxItems: 4 }) });
  const flightWrite = mode => ["flight", mode], systemWrite = kind => ["system", kind], moduleWrite = kind => ["module", kind];
  const template = (verb, requires, operands = {}, required = [], select) =>
    ({ verb, requires, schema: object({ verb: { const: verb }, ...operands }, ["verb", ...required]), select });
  const templates = [
    template("evade", [flightWrite("burn")], { from: str, seconds: num }, ["from"]),
    ...["break-off", "rendezvous"].flatMap(verb => [["body", "orbit"], ["point", "waypoint"]].map(([prefix, mode]) => {
      const pattern = `^${prefix}:[\\s\\S]+$`;
      return template(verb, [flightWrite(mode)], { to: { ...str, pattern }, ...(prefix === "body" ? { altitude: num } : {}) },
        ["to"], action => new RegExp(pattern).test(action.to));
    })),
    template("resume-capture", [flightWrite("capture")], { site: str }, ["site"]),
    template("abandon-capture", [flightWrite("coast"), moduleWrite("capture")]),
    template("hold-fire", [systemWrite("laser")]),
    template("weapons-free", [systemWrite("laser")], { targets: str }),
    template("shield-schedule", [systemWrite("shield"), moduleWrite("shield")],
      { preset: enumeration(["alternate-pairs", "all-on", "facing:incoming"]), period: num }, ["preset"]),
    template("sensor", [systemWrite("sensor")], { mode: enumeration(["auto", "off", "fixed", "track"]), target: str, active: bool, heading: num }, ["mode"]),
    template("rejoin", [flightWrite("waypoint")], { ship: str }, ["ship"]),
    template("screen", [flightWrite("waypoint")], { ship: str, rangeKm: num }, ["ship", "rangeKm"]),
    template("orbit", [flightWrite("orbit")], { bodyId: str, altitude: num }, ["bodyId"]),
    template("intercept", [flightWrite("intercept")],
      { target: str, rangeKm: num, profile: enumeration(["rendezvous", "least-time", "combat-flyby"]), horizon: num }, ["target"]),
    template("tail", [flightWrite("waypoint")], { target: str, rangeKm: num }, ["target"]),
    ...Object.keys(systems.properties).map(kind => template("point", [systemWrite(kind)],
      { system: enumeration([kind]), target: str }, ["system", "target"], action => action.system === kind)),
  ];
  const capability = {
    templates, moduleMissionSettings, moduleMissionKinds, moduleResetKinds,
    responses: {
      mutualAid: { event: "friendly-distress", needs: [["dock"], ["communicate"], ["delegatedFlight", "coast"], ["delegatedFlight", "station"]] },
      laneClearance: { event: "fire-lane-blocked", needs: [["delegatedFlight", "burn"]] },
      launch: { event: "protected-threat", needs: [["delegatedFlight", "strike"]] },
      ranging: { event: "bearing-threat", needs: [systemWrite("sensor")] },
      steadyShield: { event: "threat-bearing", needs: [systemWrite("shield")],
        operands: { facingOnly: [moduleWrite("shield")] } },
      pickupEscape: { event: "cargo-acquired", needs: [["delegatedFlight", "escape"]] },
      protectedTerminal: { event: "terminal-protection", needs: [["delegatedFlight", "burn"], ["moduleMissions"]],
        operationalSystems: kind => [systemWrite(kind), moduleWrite(kind)] },
      payloadDefense: { event: "payload-threat", operationalOperands: ["laser", "shield"], operands: { laser: [systemWrite("laser")],
        shield: [systemWrite("shield")], evade: [["delegatedFlight", "burn"]] } },
      fireQuality: { event: "fire-quality", needs: [systemWrite("laser"), moduleWrite("laser")],
        operands: { sensorModuleIds: [systemWrite("sensor"), moduleWrite("sensor")], lateral: [["delegatedFlight", "burn"]] } },
      coldHunter: { event: "isolated-shot", needs: [systemWrite("laser"), moduleWrite("laser")],
        operands: { sensorModuleIds: [systemWrite("sensor"), moduleWrite("sensor")] } },
      evasion: { needs: [["delegatedFlight", "burn"]] },
      cover: { event: "sustained-cover", needs: [systemWrite("shield"), moduleWrite("shield")] },
      shieldFacing: { operands: { incoming: [systemWrite("shield"), moduleWrite("shield")] } },
      heatGuard: { event: "drive-heat" },
    },
    permits: {
      delegatedFlight: (a, mode) => !!a?.flightModes?.includes(mode),
      flight: (a, mode) => !a?.evasion && capability.permits.delegatedFlight(a, mode),
      system: (a, kind) => !!a?.systems?.includes(kind),
      module: (a, kind) => a?.moduleMissions === true && (!a.moduleSystems || a.moduleSystems.includes(kind)),
      mission: (a, kind) => moduleMissionKinds.includes(kind) && (!a || capability.permits.module(a, kind)),
      resetKind: (a, kind) => moduleResetKinds.includes(kind) && (!a || capability.permits.module(a, kind)),
      installedDoctrine: (packet, id) => !!packet?.standingOrders?.doctrines?.some(d => id === undefined || d.id === id),
    },
  };
  const permits = (a, action, kind) => capability.permits[action]?.(a, kind) ?? a?.[action] === true;
  const doctrineEligibleAt = packet => Number.isFinite(packet?.own?.doctrineState?.switchedAt) ?
    packet.own.doctrineState.switchedAt + (packet.standingOrders.doctrineDwellSeconds ?? 30) : undefined;
  const doctrineDwellIssue = packet => {
    const eligibleAt = doctrineEligibleAt(packet);
    if (packet.time < eligibleAt) return { code: "DOCTRINE_DWELL", eligibleAt, actual: packet.time,
      message: `Doctrine dwell: switch eligible at t=${eligibleAt}s.`, recovery: "Retain the active doctrine until an eligible review." };
  };
  const permitsAll = (a, needs = []) => !a || needs.every(([action, kind]) => permits(a, action, kind));
  const permittedTemplate = (row, a) => permitsAll(a, row.requires);
  const permittedResponse = (a, kind, operand, operational = []) => {
    const row = capability.responses[kind];
    return permitsAll(a, operand ? row?.operands?.[operand] : row?.needs) &&
      (!row?.operationalSystems || operational.every(type => permitsAll(a, row.operationalSystems(type))));
  };
  const actionVariant = a => templates.find(row => row.verb === a.verb && (!row.select || row.select(a)));
  const actionTemplate = { anyOf: templates.map(row => row.schema) };
  const captainOption = object({ id: { ...str, minLength: 1, maxLength: 64 },
    axis: { ...str, pattern: CaptainSchema.watchAxisPattern,
      description: "Optional MD-1 question key, e.g. doctrine, target, sensor, shield, ew, flight or posture. Up to six; use separate axes for compatible writes. The engine owns escalation." },
    label: { ...str, minLength: 1, maxLength: 100 }, chooseWhen: { ...str, minLength: 1, maxLength: 1000 },
    change: scopedOrders, action: actionTemplate, doctrine: { ...str,
      description: "Switch to this already-installed named JS doctrine; exclusive with action/change. Minimum dwell applies." } }, ["id", "label", "chooseWhen"]);
  const shieldBasis = { ...enumeration(["aggregate", "weakest", "lowest", "facing", "any-facing"]), description: "aggregate = summed bank; weakest = weakest facing bank, else weakest live bank; lowest = weakest live bank; facing = combined facing banks; any-facing = weakest enabled facing bank (zero if uncovered, aggregate without received bearing)." };
  const wakeCondition = { oneOf: [
    { ...object({ type: { const: "hp-loss" }, amount: { ...num, exclusiveMinimum: 0 },
      fraction: { ...num, exclusiveMinimum: 0, maximum: 1 } }, ["type"]),
      anyOf: [{ required: ["amount"] }, { required: ["fraction"] }] },
    object({ type: { const: "shield-below" }, fraction: { ...num, exclusiveMinimum: 0, maximum: 1 }, basis: shieldBasis }, ["type", "fraction"]),
    object({ type: { const: "capability-lost" }, capability: enumeration(["drive", "weapon", "sensor", "capture", "shield"]) }, ["type", "capability"]),
    ...["cargo-picked-up", "cargo-lost", "flight-failed", "incoming-beams"].map(type => object({ type: { const: type } }, ["type"])),
    object({ type: { const: "contact-within" }, rangeKm: { ...num, exclusiveMinimum: 0 },
      maxAgeSeconds: { ...num, minimum: 0, maximum: 600 } }, ["type", "rangeKm"]),
    object({ type: { const: "contact-at-site" }, bodyId: str, rangeKm: { ...num, exclusiveMinimum: 0 },
      seconds: { ...num, exclusiveMinimum: 0 }, maxAgeSeconds: { ...num, minimum: 0, maximum: 600 } }, ["type", "bodyId", "rangeKm", "seconds"]),
    { ...object({ type: { const: "contact-band" }, ...contactBand.properties }, ["type", ...contactBand.required]), description: contactBand.description },
    object({ type: { const: "text" }, text: { ...str, minLength: 1, maxLength: 1000 } }, ["type", "text"]),
  ] };
  const captainWake = object({ id: { ...str, minLength: 1, maxLength: 64 }, condition: wakeCondition, authority }, ["id", "condition"]);
  captainOption.properties.precondition = { oneOf: wakeCondition.oneOf.filter(schema =>
    ["contact-within", "incoming-beams", "contact-band"].includes(schema.properties.type.const)) };
  watch.properties.options = array(captainOption, { maxItems: 16 });
  watch.properties.wakeWhen = array(captainWake, { maxItems: 16 });
  watch.anyOf = watchReserveAlternatives(watch.properties);
  const captainPreset = enumeration(CaptainSchema.presets);
  const captainPresetSelection = { oneOf: [captainPreset, array(captainPreset, { minItems: 1, maxItems: 4, uniqueItems: true })],
    description: "Single preset or 1–4 disjoint deterministic presets. Array params are keyed by preset name. Conflicting writers reject; explicit responses replace matching IDs. mutual-aid: powered hull offers receiver-local distress rescue; the stranded hull awards one earliest feasible bidder. Ordinary rendezvous +10s dock retains modules/cargo and prior flight/clocks or safe recovery at combined mass. Params maxDetourKm:2000,maxAwaySeconds:180,minClearanceKm:2,maxPower:1,emergencyPower:false,abandonCapture:false; opt in to capture departure explicitly." };
  const returnSpec = { ...object({ quietSeconds: { ...num, minimum: 5, maximum: 600 }, shieldAtLeast: { ...num, exclusiveMinimum: 0, maximum: 1 },
    shieldBasis: enumeration(["aggregate", "weakest", "lowest", "facing"]), maxAwaySeconds: { ...num, minimum: 30, maximum: 1800 },
    maxPauseSeconds: { ...num, minimum: 0, maximum: 86400 }, maxCouplingLossSeconds: { ...num, minimum: 0, maximum: 3600 },
    maxContestExposureSeconds: { ...num, minimum: 0, maximum: 86400 }, maxObjectiveDelaySeconds: { ...num, minimum: 0, maximum: 86400 },
    returnBy: { ...num, minimum: 0 } }),
    description: "Restore the saved flight/task once quiet/shield gates hold, or force an attempt after maxAwaySeconds (default300). Optional finite objective pause/coupling/contest/completion-delay limits and absolute simulated returnBy admit only a budgeted forecast; an earlier forced return overrides quiet/shield gates. returnBy means forecast body-objective geometry regain (otherwise saved-flight restoration), not burn end. Newer flight cancels return. Excavation kept; unfinished coupling restarts; future damage/contest can invalidate forecasts." };
  const depletionPolicy = object({ windowSeconds: { ...num, minimum: 5, maximum: 60 },
    minReceipts: { type: "integer", minimum: 1, maximum: 64 }, minFireSeconds: { ...num, minimum: 0, maximum: 60 },
    moduleLosses: nullable({ type: "integer", minimum: 1, maximum: 64 }),
    shieldBelow: nullable({ ...num, minimum: 0, maximum: 1 }), shieldBasis: enumeration(["aggregate", "weakest", "lowest"]) });
  const fireFields = { moduleIds: array(str, { minItems: 1, maxItems: 64, uniqueItems: true }),
    sensorModuleIds: array(str, { minItems: 1, maxItems: 64, uniqueItems: true }),
    contactIds: array(str, { minItems: 1, maxItems: 64, uniqueItems: true }),
    maxAgeSeconds: num, cooldown: num, maxCount: num };
  const qualityFields = { ...fireFields, probabilityFloor: num, belowSeconds: num, maxGapSeconds: num,
    actions: array(enumeration(["range", "face", "lateral", "next-target", "hold-fire", "ally-fix"]), { minItems: 1, maxItems: 6, uniqueItems: true }),
    width: num, duration: num,
    lateral: object({ side: { type: "integer", enum: [-1, 1] }, power: num, seconds: num, maxDisplacementKm: num },
      ["side", "power", "seconds", "maxDisplacementKm"]),
    allyIds: array(str, { minItems: 1, maxItems: 64, uniqueItems: true }) };
  const hunterFields = { ...fireFields, isolationKm: num, maxSigmaKm: num, rangeKm: num,
    minClosingKmS: num, allowSingleContact: bool };
  const aidFields = { maxDetourKm: { ...num, minimum: 1, maximum: 100000 },
    maxAwaySeconds: { ...num, minimum: 10, maximum: 600 }, minClearanceKm: { ...num, minimum: 0, maximum: 10000 },
    maxPower: { ...num, minimum: .01, maximum: 1 }, emergencyPower: bool,
    abandonCapture: { ...bool, description: "mutual-aid only: explicitly permit departure from own active capture/excavation (default false). Excavation persists; unfinished coupling can restart." } };
  const captainParameters = object({ bodyId: str, friendlyId: str, contactId: str, point, rangeKm: num,
    trigger: enumeration(["incoming-beams", "damage", "shield-low", "contact-band"]), contactBand,
    budget: { ...evasionBudget, required: Object.keys(evasionBudget.properties) },
    whileExtracting: enumeration(["hold", "depart", "only", "never", "any"]), preserveWorkerId: { ...str, minLength: 1, maxLength: 100 },
    escapeBelow: { ...num, exclusiveMinimum: 0, maximum: 1 },
    depletion: depletionPolicy,
    withdrawal: { ...object({ shieldBelow: { ...num, exclusiveMinimum: 0, maximum: 1 },
      shieldBasis: enumeration(["aggregate", "weakest", "lowest", "facing"]),
      alternatives: array(object({ from: enumeration(["bearing:incoming", "nearestContact"]), offset: num, heading: num,
        brake: str, to: str, altitude: num, seconds: { ...num, minimum: 1, maximum: 30 } }), { minItems: 1, maxItems: 4 }),
      return: { ...returnSpec, required: ["quietSeconds", "maxAwaySeconds"] } },
      ["shieldBelow", "shieldBasis", "alternatives", "return"]),
      description: "hold-site withdrawal before shield exhaustion (return requires quietSeconds/maxAwaySeconds; capture hulls need allowFlightChange:true)." },
    horizon: num, heading: num, evadeSeconds: num, minHpLoss: num, hpLossFraction: num, shieldFraction: num,
    shieldBasis: enumeration(["aggregate", "weakest", "lowest", "facing", "any-facing"]), threatRangeKm: num,
    reserveSeconds: num, clearSeconds: num, resume: bool, heatAbove: { ...num, minimum: .1, maximum: 10 }, fallback: enumeration(["none", "coast"]), return: { oneOf: [bool, returnSpec] }, power: num, duration: num, cooldown: num, allowFlightChange: bool,
    direction: enumeration(["lateral", "away"]),
    maxSeconds: num, protectedIds: array(str, { maxItems: 16 }), maxAgeSeconds: num, fuseRadius: num, fuseMaxSigma: { ...num, minimum: 1, maximum: 2000 }, fuseMaxAge: { ...num, minimum: 1, maximum: 180 },
    arm: enumeration(["terminal", "immediate"]), armRange: { ...num, minimum: 12, maximum: 2000 },
    duty: num, width: num, active: bool,
    groupIds: array(str, { minItems: 1, maxItems: 64, uniqueItems: true }),
    uncertaintySigma: { type: "number", minimum: 0, maximum: 6 }, weakPayloadFallback: bool, reacquire: bool, maxWidth: num, concealBands: taskBand,
    offset: object({ x: num, y: num }, ["x", "y"]),
    priority: enumeration(["time-to-impact", "nearest", "threat-utility"]),
    facing: enumeration(["incoming", "keep"]),
    band: enumeration([...moduleBands, "any"]), requireBands: array(enumeration(moduleBands), { minItems: 1, maxItems: 3, uniqueItems: true }),
    minConfidence: num, minClosingKmS: num, ttcaSeconds: num, missKm: num, laser: bool, shield: bool, evade: bool,
    urgentThreatFallback: { ...bool, description: "payload-defense: append threats after existing laser lists instead of leading with threats (default false)." },
    ...qualityFields, ...hunterFields, ...aidFields,
    maxCount: { ...nullable(num), description: "Finite cap (range-the-shooter defaults to null)." },
    shieldMode: { ...enumeration(["auto", "steady", "sync-open"]),
      description: "auto (default) sync-opens with lasers else steady; steady blocks own pulses." } });
  const presetParamOverrides = {
    "withdraw-on-fire": { minHpLoss: { ...num, exclusiveMinimum: 0 }, shieldFraction: { ...num, exclusiveMinimum: 0, maximum: 1 },
      shieldBasis: enumeration(["aggregate", "any-facing"]), evadeSeconds: range(10, 180),
      whileExtracting: enumeration(["only", "never", "any"]), return: bool },
    "evade-on-fire": { return: bool },
  };
  const perPresetParameters = object(Object.fromEntries(captainPreset.enum
    .map(name => [name, Object.hasOwn(presetParamOverrides, name) ? presetParametersFor(name) : captainParameters])));
  const requestParameters = object({ ...captainParameters.properties, ...perPresetParameters.properties });
  const normalizedPresetParameters = object(Object.fromEntries(captainPreset.enum.map(name =>
    [name, object({ values: captainParameters, defaults: array(str, { maxItems: 32 }) }, ["values", "defaults"])])));
  const reflexNumbers = {
    laneClearance: { power: range(.01, 1), maxSeconds: range(1, 30) },
    launch: { rangeKm: range(1, 1000000), maxAgeSeconds: range(1, 180), horizon: range(1, 600),
      fuseRadius: range(1, 12), fuseMaxSigma: range(1, 2000), fuseMaxAge: range(1, 180), armRange: range(12, 2000) },
    ranging: { duration: range(1, 30), duty: range(.01, 1), width: range(.01, Math.PI), maxWidth: range(.01, Physics.MAX_ARC_INPUT) },
    payloadDefense: { minConfidence: range(0, 1), rangeKm: range(1, 100000), maxAgeSeconds: range(1, 60),
      minClosingKmS: range(0, 1000), ttcaSeconds: range(1, 600), missKm: range(1, 10000), uncertaintySigma: range(0, 6),
      power: range(.01, 1), evadeSeconds: range(1, 30), duration: range(5, 120) },
    steadyShield: { maxAgeSeconds: range(1, 60), rangeKm: range(1, 100000), duration: range(5, 120) },
    protectedTerminal: { width: range(.01, Math.PI / 2), maxAgeSeconds: range(1, 60),
      power: range(.01, 1), evadeSeconds: range(1, 30) },
    fireQuality: { maxAgeSeconds: range(.1, 8), probabilityFloor: range(.001, 1), belowSeconds: range(.5, 120),
      maxGapSeconds: range(.5, 30), duration: range(1, 30), width: range(.01, Math.PI) },
    coldHunter: { maxAgeSeconds: range(.1, 8), isolationKm: range(1, 100000), maxSigmaKm: range(.001, 1000),
      rangeKm: range(1, 2000), minClosingKmS: range(0, 1000) },
  };
  const lateralNumbers = { power: range(.01, 1), seconds: range(1, 10),
    maxDisplacementKm: { ...num, exclusiveMinimum: 0, maximum: 100 } };
  const preparedResponse = object({ id: str, when: enumeration(responseEvents), minHpLoss: num,
    mutualAid: object(aidFields, Object.keys(aidFields)),
    fireQuality: object(qualityFields, ["moduleIds", "probabilityFloor", "belowSeconds", "maxGapSeconds", "maxAgeSeconds",
      "actions", "width", "duration", "cooldown", "maxCount"]),
    coldHunter: object(hunterFields, ["moduleIds", "isolationKm", "maxSigmaKm", "rangeKm", "minClosingKmS",
      "maxAgeSeconds", "allowSingleContact", "cooldown", "maxCount"]),
    whileExtracting: { ...enumeration(["hold", "depart", "only", "never", "any"]), description: "'only' limits an escape response to active site work; 'never' suppresses it there." },
    pickupEscape: object({ heading: num, allowFlightChange: bool, maxCount: { const: 1 } }, ["allowFlightChange", "maxCount"]),
    depletion: { ...depletionPolicy, required: Object.keys(depletionPolicy.properties) },
    shieldFacing: { ...enumeration(["incoming", "keep"]), description: "Shield-only responses: incoming points all known-width live banks at fresh own received beams, preserving width and the response strategy. No flight/capture changes." },
    laneClearance: object({ power: num, maxSeconds: num, cooldown: num, maxCount: num, allowFlightChange: bool },
      ["power", "maxSeconds", "cooldown", "maxCount", "allowFlightChange"]),
    launch: object({ protectedIds: array(str, { maxItems: 16 }), point, rangeKm: num, maxAgeSeconds: num, horizon: num,
      fuseRadius: num, fuseMaxSigma: { ...num, minimum: 1, maximum: 2000 }, fuseMaxAge: { ...num, minimum: 1, maximum: 180 }, arm: enumeration(["terminal", "immediate"]), armRange: { ...num, minimum: 12, maximum: 2000 },
      cooldown: num, maxCount: num, allowFlightChange: bool },
      ["protectedIds", "rangeKm", "maxAgeSeconds", "horizon", "cooldown", "maxCount", "allowFlightChange"]),
    ranging: object({ duration: num, duty: num, width: num, active: bool, cooldown: num, maxCount: nullable(num),
      groupIds: array(str, { minItems: 1, maxItems: 64, uniqueItems: true }),
      reacquire: bool, maxWidth: num, reacquireOnly: bool },
      ["duration", "duty", "width", "active", "cooldown", "maxCount"]),
    evasion: object({ ...evasionNumbers, allowFlightChange: bool, direction: enumeration(["lateral", "away"]), return: bool,
      budget: { ...evasionBudget, required: Object.keys(evasionBudget.properties) } },
      ["power", "duration", "cooldown", "maxCount", "allowFlightChange"]),
    protectedTerminal: object({ width: num, concealBands: taskBand, maxAgeSeconds: num, power: num, evadeSeconds: num,
      cooldown: num, maxCount: num, allowFlightChange: bool },
      ["width", "concealBands", "maxAgeSeconds", "power", "evadeSeconds", "cooldown", "maxCount", "allowFlightChange"]),
    payloadDefense: object({ band: enumeration([...moduleBands, "any"]), requireBands: array(enumeration(moduleBands), { minItems: 1, maxItems: 3, uniqueItems: true }),
      minConfidence: num, rangeKm: num, maxAgeSeconds: num,
      minClosingKmS: num, ttcaSeconds: num, missKm: num, laser: bool, shield: bool, evade: bool, power: num, evadeSeconds: num,
      duration: num, cooldown: num, maxCount: num, allowFlightChange: bool, urgentThreatFallback: bool,
      uncertaintySigma: { type: "number", minimum: 0, maximum: 6 }, weakPayloadFallback: bool, return: returnSpec },
      ["band", "minConfidence", "rangeKm", "maxAgeSeconds", "minClosingKmS", "ttcaSeconds", "missKm", "laser", "shield", "evade",
        "power", "evadeSeconds", "duration", "cooldown", "maxCount", "allowFlightChange", "urgentThreatFallback"]),
    steadyShield: object({ maxAgeSeconds: num, rangeKm: num, duration: num, cooldown: num, maxCount: num, posture: enumeration(["steady", "laser-sync"]), facingOnly: bool },
      ["maxAgeSeconds", "rangeKm", "duration", "cooldown", "maxCount"]),
    contactBand: { ...contactBand, description: "Required for when:'contact-band'; fires once per episode." },
    strikePolicy: { ...object({ binding: enumeration(["trigger", "designated"]), rebind: enumeration(["episode", "new-contact"]),
      maxFailures: { type: "integer", minimum: 1, maximum: 8 } }),
      description: "Strike: contact-band binds its qualifying local track (default trigger); designated requires that track to qualify. Rebind only at trigger (episode) or explicitly on new-contact. Default 2 failed flight admissions per installed response; suspend and retain standing flight until program replacement." },
    shieldBelow: { ...num, exclusiveMinimum: 0, maximum: 1, description: "Required for when:'shield-low': own live shield charge/capacity fraction; fires once below it, re-arms five percentage points above it on the same basis unless rearm replaces that gate." },
    shieldBasis, secondsToEmpty: { ...num, exclusiveMinimum: 0, maximum: 600, description: "Required for when:'shield-draining'." },
    coverageBelow: { ...num, exclusiveMinimum: 0, maximum: 1, description: "Required for when:'coverage-loss': fires once when usable protective coverage (charge of enabled banks raised by their own schedule and covering the latest received bearing, over installed shield capacity, worst instant of the next 2–10 s schedule cycle) is below it while under recent own received fire or own damage. Evaluated every own review, no model; coverage is not survivability." },
    heatAbove: { ...num, minimum: .1, maximum: 10, description: "Required for when:'drive-heat' (preset heat-guard): own peak live drive heat in minutes of full emergency power while the flight requests emergencyPower." },
    heatGuard: object({ fallback: enumeration(["none", "coast"]) }, ["fallback"]),
    pressureSeconds: { ...num, minimum: 1, maximum: 300, description: "coverage-loss only: how recent an own received beam or own HP loss counts as pressure (default 30 s)." },
    cover: object({ reserveFraction: num, reserveSeconds: num, clearSeconds: num, resume: bool, return: returnSpec, shieldBasis: enumeration(["aggregate", "weakest", "lowest", "facing"]),
      withdrawal: { oneOf: ["burn", "waypoint", "orbit"].map(mode => flightVariant(mode)) } },
      ["reserveFraction", "reserveSeconds", "clearSeconds", "resume", "withdrawal"]),
    escape: { ...object({ alternatives: array(object({ from: enumeration(["bearing:incoming", "nearestContact"]),
      offset: num, heading: num, brake: str, to: str, seconds: num, altitude: num }), { minItems: 1, maxItems: 6 }),
      sustainSeconds: num, return: returnSpec, authoredOnly: { ...bool, description: "Use only authored alternatives; do not generate additional threat-relative headings." } }, ["alternatives"]),
      description: "Escape candidates for shield-low|shield-draining|coverage-loss|damage|incoming-beams|sustained-cover|contact-band: one of from (bearing:incoming|nearestContact, optional offset radians), heading, brake (body:<id>), to (body:<id> orbit). Body clearance is mandatory (burn +120 s coast); clear candidates rank by delivered-threat separation/exit time. No fresh geometry: authored-order ties. None clear: systems only with diagnostic. Omit orders.flight." },
    revert: { ...object({ afterSeconds: { ...num, minimum: 1, maximum: 600 }, orders: object({ systems, moduleMissions, resetModuleMissions }),
      restore: { const: "pre-response", description: "Instead of orders: restore exactly the hull and module fields this response changed, as they were when it fired, but only fields still holding this response's value; fields edited after it fired (e.g. by the commander) are the new baseline and stay (flight/capture unchanged)." },
      quiet: { ...enumeration(["beams", "damage"]), description: "Quiet clock: beams (default) = no received beam; damage = no own hardware HP loss." },
      shieldAtLeast: { ...num, exclusiveMinimum: 0, maximum: 1, description: "Optional: also require own shield reserve (shieldBasis) at or above this fraction." }, shieldBasis },
      ["afterSeconds"]),
      description: "Optional recovery phase: once quiet for afterSeconds (from firing and latest received beam or own damage) and any shieldAtLeast holds, apply exactly one of orders or restore:'pre-response'. Re-arm readiness is independent. Example: {afterSeconds:30,quiet:'damage',shieldAtLeast:.6,restore:'pre-response'}." },
    rearm: { ...object({ shieldAtLeast: { ...num, exclusiveMinimum: 0, maximum: 1 }, shieldBasis,
      cooldownSeconds: { ...num, minimum: 1, maximum: 600 } }),
      description: "Explicit re-arm policy replaces condition-clear re-arming; all gates must hold. shieldAtLeast requires own charge first below then crossing the threshold in shieldBasis (default aggregate). cooldownSeconds counts simulated seconds after firing and alone permits repeats while low. Re-arming never restores orders. Default shield-low clears 5 percentage points above shieldBelow, same basis." },
    description: str, orders: scopedOrders }, ["id", "when", "description", "orders"]);
  for (const [kind, numbers] of Object.entries(reflexNumbers)) {
    Object.assign(numbers, { cooldown: range(1, 600), maxCount: count(1, 16) });
    const fields = preparedResponse.properties[kind].properties;
    for (const [field, limit] of Object.entries(numbers))
      fields[field] = kind === "ranging" && field === "maxCount" ? nullable(limit) : limit;
  }
  Object.assign(preparedResponse.properties.fireQuality.properties.lateral.properties, lateralNumbers);
  preparedResponse.description = "Deterministic contingency: changes only the named fields when its trigger fires, otherwise preserves commander module schedules. Effects persist until another order changes them; re-arming does not restore schedules. Exact-bank example: {id:'reserve',when:'shield-low',shieldBelow:0.3,description:'Steady this bank',orders:{moduleMissions:{'OWN_SHIELD_ID':{strategy:'steady'}}}}. damage uses minHpLoss; shield-draining uses secondsToEmpty; coverage-loss uses coverageBelow (raised, facing, charged banks under recent fire) e.g. {id:'cover',when:'coverage-loss',coverageBelow:.25,description:'Hold banks up under fire',orders:{systems:{shield:{strategy:'steady'}}}}. get_rules topic:officers has an instant no-model call. With orders/preset/options/wakeWhen omitted, responses alone form a deterministic reflex-only program.";
  const captainMode = { ...enumeration(["auto", "hold"]),
    description: "Omit by default; 'hold' is commander only." };
  const doctrine = object({ id: { ...str, pattern: "^[a-z][a-z0-9_-]{0,47}$" },
    description: { type: "string", minLength: 1, maxLength: 240 },
    source: { ...str, minLength: 1, maxLength: 8000 },
    fuel: { type: "integer", minimum: 50, maximum: 10000, default: 2000 } }, ["id", "source"]);
  doctrine.description = `JS doctrine: describe what it writes and when in one plain-English sentence. Source is "(s) => patch"; synchronous, stateless, deterministic. Loops/callbacks/functions consume fuel; timeout discards this invocation, retaining standing orders. No imports, globals/I/O, Date, random, async, new, regex or constructors. Normal JS arrays/Math/Object work. Frozen receiver-local signature (km,s,radians; unknown=null):
s = {time, own:{id,layer,x,y,vx,vy,mass,acceleration,flight,flightProgress,captureTarget,extraction,cargoModules,incomingBeams,resources,sensorHealth},
 inventory:[m], contacts:[c], friendly:[{id,layer,x,y,vx,vy,epoch}], bodies:[{id,name,layer,x,y,vx,vy,radius}], sites:[{bodyId}], authority,
 modules(type?):operational m[], merge(...patches|patch[]):patch, hold():{}, log(message,key?):void,
 fire(contactsOrIds[]):laser-priority patch (empty=>{}), evade(contactOrBearing,{seconds=5,power=1}?):away-burn patch,
 escort(friendly,{x=0,y=0}?):station-flight patch}
m = {id,type,hp,operational,settings,resources:{shieldCharge?,shieldCooldownUntil?,driveHeat?,nextFire?,cargo?},
 aim(contactOrBearing,{width}?):fixed-heading patch, set(settings):patch}
c = {id,kind,layer,age,ranged,range,bearing,pose:{x,y,vx,vy}|null,sigma,closing:km/s|null,tca:seconds|null,
 bands:{[kind]:{confidence,epoch}}, has(kind,minConfidence=.5):boolean}
modules() excludes dead hardware. contacts are non-allied delivered hypotheses, not truth; bearing-only range/pose/closing/tca=null. Filter age and layer explicitly; use ranged before range comparisons. has means positive evidence, never absence. m.set/aim support shield/laser/sensor; system patches use existing schemas. Return {systems?,moduleMissions?,flight?,resetModuleMissions?,log?}, null/{} to restore prior writes; merge fragments with s.merge. Flight changes require delegated authority and ordinary safety validation. No program switching in source; watch.options:{id,label,chooseWhen,doctrine:NAME} switches installed names after dwell.
Log a decision with s.log(message,key?) or patch.log as a string or {message,key?}. Logs are own-side notes, not orders; they also work with s.hold(). Text is trimmed (message max 160, explicit key max 48, default key is the message). Calls consume fuel by text length; at most two entries per invocation. Identical messages for a key wait 300s, changed messages wait 30s per key, and all notes are spaced 5s apart unless orders change (identical messages still wait). At most six per hull per turn; previews and dry runs emit none.
Examples:
(s) => s.merge(s.modules("shield").map((m,i) => {const c=s.contacts.filter(c=>c.layer===s.own.layer&&c.ranged&&c.age<=30&&c.has("laser")).sort((a,b)=>a.range-b.range)[i];return c?m.aim(c,{width:.2}):{};}))
(s) => s.contacts.some(c=>c.layer===s.own.layer&&c.ranged&&c.age<=10&&c.range<500)?{systems:{sensor:{active:true}}}:s.hold()
(s) => s.fire(s.contacts.filter(c=>c.layer===s.own.layer&&c.ranged&&c.age<=15).sort((a,b)=>a.range-b.range).slice(0,8))`;
  const doctrineFields = { doctrines: array(doctrine, { minItems: 1, maxItems: 8 }),
    doctrine: { ...str, description: "Initial active doctrine ID; must occur in doctrines." },
    doctrineDwellSeconds: { ...num, minimum: 5, maximum: 600, default: 30 } };
  const authoredWatch = object({ options: watch.properties.options, wakeWhen: watch.properties.wakeWhen,
    points: watch.properties.points, decisionSeconds: watch.properties.decisionSeconds,
    reserveDecisions: watch.properties.reserveDecisions, reserveSignals: watch.properties.reserveSignals });
  authoredWatch.anyOf = watchReserveAlternatives(authoredWatch.properties);
  const captainOrderFields = { ships: array(str, { minItems: 1, maxItems: 256, uniqueItems: true }), mode: captainMode,
    briefing: { ...str, minLength: 1, maxLength: 1000,
      description: "Commander tactical context for these captains: intent, tactics, watch/SA, ROE and withdrawal. No compilation, model wake or extra authority. Alone it preserves the current program; alongside presets it supplies their intent." },
    ...doctrineFields,
    orders: { ...str, minLength: 1, maxLength: 4000 }, preset: captainPresetSelection, params: requestParameters,
    watch: authoredWatch,
    options: array(captainOption, { maxItems: 16 }), wakeWhen: array(captainWake, { maxItems: 16 }),
    responses: array(preparedResponse, { maxItems: 16, description: "Deterministic responses run without model calls; add to the preset's (same id replaces)." }),
    points: watch.properties.points,
    reviewSeconds: { ...num, minimum: 5, maximum: 600 }, authority };
  // orders may be omitted with mode:'hold', a deterministic preset (evade-and-shield) or responses alone
  // (a deterministic reflex-only program); those need no model compile.
  const setCaptainOrders = object({ ...captainOrderFields, snapshotId: str, draftId: str }, ["ships", "snapshotId"]);
  const captain = object({ mode: captainMode, briefing: captainOrderFields.briefing,
    orders: { ...str, minLength: 1, maxLength: 4000 }, preset: captainPresetSelection,
    ...doctrineFields,
    presetParameters: normalizedPresetParameters, reviewSeconds: num, fallback: { const: "continue" }, authority, watch,
    authoritySource: enumeration(["explicit", "preset-scoped", "own-hardware-default", "topology-inherited", "split-default"]),
    compiled: object({ id: { type: "string", pattern: "^[a-f0-9]{64}$" },
      policyHash: { type: "string", pattern: "^[a-f0-9]{64}$" } }, ["id", "policyHash"]),
    entrySources: object(Object.fromEntries(["responses", "options", "wakeWhen"].map(field => [field,
      { type: "object", maxProperties: 16, additionalProperties: enumeration(["commander/explicit",
        ...captainPreset.enum.map(preset => `preset:${preset}`)]) }]))),
    responses: array(preparedResponse, { maxItems: 16 }),
    reactions: object({ cooldownSeconds: num, damageFraction: num, navigationSeconds: num,
      proximity: nullable(object({ range: num, horizon: num, maxAge: num },
        ["range", "horizon", "maxAge"])) }),
  }, ["orders", "reviewSeconds", "responses", "authority"]);
  captain.description = "Exact program, installed only on seal. Reflexes run without model calls. MD-1 reviews material events and can wake Luna for judgment. With mode:'hold' the model tiers do not run.";
  const patch = object({ flight, systems, moduleMissions, resetModuleMissions, captain,
    briefing: captainOrderFields.briefing });
  const defaultGatewayHops = 8, maxSequenceLegs = 16;
  const validRouteLayer = n => Number.isInteger(n) && n >= 0;
  const localDistance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function pairedGateways(gateways, scales) {
    const layers = new Map();
    for (const g of gateways) {
      if (!validRouteLayer(g?.layer) || !validRouteLayer(g.toLayer) || Math.abs(g.layer - g.toLayer) !== 1) continue;
      const { layer, id } = g, scale = scales?.[layer];
      const entry = [g.x, g.y].every(Number.isFinite) ? g : { ...g, x: g.anchor?.x * scale, y: g.anchor?.y * scale };
      if (![entry.x, entry.y].every(Number.isFinite)) continue;
      if (!layers.has(layer)) layers.set(layer, new Map());
      layers.get(layer).set(id, { entry, exit: null, labels: [] });
    }
    for (const endpoints of layers.values()) for (const gate of endpoints.values()) {
      const { entry } = gate, exit = layers.get(entry.toLayer)?.get(entry.id)?.entry;
      if (exit?.toLayer === entry.layer) gate.exit = exit;
      else endpoints.delete(entry.id);
    }
    return layers;
  }
  function gatewayRoutes(gateways = [], start, fromLayer = 0, target = null, options = {}) {
    const finite = Number.isFinite;
    const { maxHops = defaultGatewayHops, powered, layerScales, arrivalRadius = 0 } = options;
    const toLayer = options.toLayer ?? target?.layer ?? 0;
    if (!start || ![start.x, start.y].every(finite) || ![fromLayer, toLayer].every(validRouteLayer) ||
        !Number.isSafeInteger(maxHops) || maxHops < 0) return [];
    const { acceleration: a, maxSpeed: cap } = powered || {};
    const rampDistance = powered ? cap ** 2 / (2 * a) : 0;
    const driveTime = d => d <= rampDistance ? Math.sqrt(2 * d / a) : d / cap + cap / (2 * a);
    const legCost = (from, distance, heading) => {
      if (!powered) return distance;
      const speed = Math.min(cap, Math.sqrt(2 * a * from.distance));
      const turn = from.heading === null || heading === null ? 0 :
        2 * speed * Math.abs(Math.sin((heading - from.heading) / 2)) / a;
      return driveTime(from.distance + distance) - driveTime(from.distance) + turn;
    };
    const layers = pairedGateways(gateways, layerScales), arrivals = new Map();
    const hasTarget = target && [target.x, target.y].every(finite);
    const compare = (a, b) => a.cost - b.cost || a.distance - b.distance || a.steps.length - b.steps.length || a.key.localeCompare(b.key);
    let frontier = [{ position: start, layer: fromLayer, cost: 0, distance: 0, steps: [], key: "",
      deepest: fromLayer, heading: null }];
    // At a given exit retain different approach headings, fold depths and
    // nondominated hop counts: a cheap prefix can face the wrong way or be too long.
    for (let hops = 0; frontier.length; hops++) {
      const next = [];
      for (const from of frontier) {
        if (from.gate && from.gate.labels[from.deepest].get(from.heading)[hops] !== from) continue;
        if (from.layer === toLayer) {
          const finalDistance = hasTarget ? Math.max(0, localDistance(from.position, target) - arrivalRadius) : 0;
          const heading = powered && finalDistance > 1e-8 ?
            Math.atan2(target.y - from.position.y, target.x - from.position.x) : from.heading;
          const cost = from.cost + legCost(from, finalDistance, heading);
          const key = from.gate ? `${from.gate.entry.id}:${from.deepest}` : "";
          const prior = arrivals.get(key), total = from.distance + finalDistance;
          if (!prior || cost < prior.cost || cost === prior.cost && (total < prior.total ||
              total === prior.total && compare(from, prior.from) < 0))
            arrivals.set(key, { from, cost, finalDistance, total });
        }
        if (hops === maxHops) continue;
        for (const gate of layers.get(from.layer)?.values() ?? []) {
          const { entry, exit, labels } = gate;
          if (from.steps.some(s => s.nodeId === entry.id)) continue;
          const distance = localDistance(from.position, entry);
          const heading = powered && distance > 1e-8 ?
            Math.atan2(entry.y - from.position.y, entry.x - from.position.x) : from.heading;
          const transitSeconds = legCost(from, distance, heading), cost = from.cost + transitSeconds;
          if (!finite(cost)) continue;
          const deepest = powered ? Math.max(from.deepest, exit.layer) : fromLayer;
          const byHeading = labels[deepest] ??= new Map(), prior = byHeading.get(heading);
          const cumulative = from.distance + distance;
          if (prior?.some(p => p.cost < cost || p.cost === cost && p.distance < cumulative)) continue;
          const step = { nodeId: entry.id, fromLayer: entry.layer, toLayer: exit.layer, distance,
            ...(powered ? { transitSeconds } : {}) };
          const path = { gate, position: exit, layer: exit.layer, distance: cumulative,
            cost, deepest, heading, steps: [...from.steps, step], key: `${from.key}/${entry.id}` };
          if (prior?.some(p => compare(p, path) <= 0)) continue;
          if (prior) prior[hops + 1] = path;
          else {
            const paths = [];
            paths[hops + 1] = path;
            byHeading.set(heading, paths);
          }
          next.push(path);
        }
      }
      frontier = next;
    }
    return [...arrivals.values()].sort((a, b) => a.cost - b.cost || a.total - b.total || a.from.key.localeCompare(b.from.key))
      .map(({ from: { position, distance, steps }, finalDistance, total, cost }) =>
        ({ position, distance, steps, finalDistance, total, ...(powered ? { seconds: cost } : {}) }));
  }
  function carriesCargo(ship) {
    return !!(ship?.carryingRelic || ship?.cargoCount > 0 || ship?.cargoModules?.length || ship?.inventory?.some(m => m.cargo));
  }
  function flightPresetReject(code, field, message, details, recovery) {
    throw Object.assign(new Error(message), { code: "INVALID_COMMAND", issues: [{
      code, category: "command-template", field, path: `patch.flightPreset.${field}`, message, recovery, ...details,
    }] });
  }
  const positiveFlightTime = value => Number.isFinite(value) && value >= .05 && Math.abs(value * 20 - Math.round(value * 20)) <= 1e-6;
  function gatewayLegs(context, ship, target, toLayer, gateways, timeout, followingLegs, followingTime, reject, routeField, powered) {
    const fromLayer = ship.layer ?? 0, publicGates = context.gateways || [];
    const scales = context.layerScales ?? context.rules?.layerScales;
    const maxHops = (context.rules?.maxFlightLegs ?? maxSequenceLegs) - followingLegs;
    let steps;
    if (gateways !== undefined) {
      if (!Array.isArray(gateways) || gateways.length > maxHops)
        reject("gateways", `Use at most ${maxHops} public gateway IDs in flight order.`, { max: maxHops });
      const layers = pairedGateways(publicGates, scales);
      let layer = fromLayer;
      steps = gateways.map((nodeId, i) => {
        const endpoints = layers.get(layer), gate = endpoints?.get(nodeId);
        if (!gate) reject(`gateways[${i}]`, `${nodeId} is not a public adjacent-layer gateway from layer ${layer}.`,
          { alternatives: [...(endpoints?.keys() ?? [])] }, "Choose a public gateway for the current layer, in flight order.");
        layer = gate.exit.layer;
        return { nodeId, toLayer: layer };
      });
      if (layer !== toLayer) reject("gateways", `The chain ends in layer ${layer}, not layer ${toLayer}.`,
        { actual: layer, required: toLayer }, "Continue the chain through adjacent public gateways to the destination layer.");
    } else {
      const timeBudget = (context.rules?.maxFlightHorizon ?? 86400) - followingTime;
      const route = gatewayRoutes(publicGates, ship, fromLayer, target, {
        toLayer, powered, layerScales: scales, maxHops: Math.min(maxHops, Math.floor(timeBudget / timeout)),
      }).find(p => p.steps.length);
      if (!route) reject(routeField, `No complete public gateway chain from layer ${fromLayer} to layer ${toLayer} fits the leg and time limits for ${ship.id}.`,
        {}, "Choose a reachable layer, shorten timeouts, supply explicit gateways, or plot an ordinary same-layer flight.");
      steps = route.steps;
    }
    return steps.map(({ nodeId, toLayer }) => ({ mode: "translate", nodeId, toLayer, timeout }));
  }
  function captureApproach({ bodyId, approachTimeout = 21600, captureTimeout, moduleId, capture, gateways,
    viaGateways = false, transitTimeout = 7200 }, context = {}) {
    const body = context.bodies?.find(b => b.id === bodyId), rules = context.rules || {};
    const ship = context.shipId ? context.own?.find(s => s.id === context.shipId) : null, layer = ship?.layer ?? 0;
    // Omitted capture tasks capture on a hull with a live empty capture module and orbits otherwise; capture:false always orbits only.
    capture ??= !ship?.inventory || ship.inventory.some(m => m.type === "capture" && m.hp > 0 && !m.cargo);
    const reject = (field, message, details = {}, recovery = "Use a public body from the current observation, inspect capture limits, then edit and preview the approach. This template does not search around intervening bodies.") =>
      flightPresetReject("CAPTURE_APPROACH", field, message, details, recovery);
    if (!body || !Number.isFinite(body.radius) || !Number.isFinite(body.mu))
      reject("bodyId", "Capture approach needs the current public body's radius and gravity.");
    const altitude = rules.orbitAltitude ?? 80, altitudeLimit = rules.captureAltitude ?? 160;
    // Capture guidance uses this same default orbit; a different altitude on the
    // first leg would be silently abandoned when the capture leg starts.
    if (altitude < 10 || altitude + 10 > altitudeLimit)
      reject("bodyId", "The default capture orbit plus its 10 km arrival tolerance does not fit the capture band.",
        { category: "hard-limit", actual: altitude + 10, max: altitudeLimit });
    captureTimeout ??= (rules.excavationDwell ?? 3600) + (rules.captureDwell ?? 300) + 600;
    for (const [field, value] of Object.entries({ approachTimeout, captureTimeout, transitTimeout }))
      if (!positiveFlightTime(value))
        reject(field, "Transit, approach and capture timeouts must be positive multiples of 0.05 seconds.", { actual: value });
    let transit = [];
    const approachTime = capture ? 2 * approachTimeout + captureTimeout : approachTimeout;
    if (gateways !== undefined || viaGateways || layer !== 0) {
      if (!ship) reject("gateways", "Gateway routing needs a single own hull at this boundary.", {},
        "Apply the flight preset with shipId (or per hull in shipIds) at the current snapshot.");
      if (carriesCargo(ship))
        reject("bodyId", `${ship.id} carries cargo in layer ${layer}; cargo carriers cannot translate through gateways.`, { category: "hard-limit" },
          "Unload or extract the cargo first, or task an empty hull for this site.");
      transit = gatewayLegs(context, ship, body, 0, gateways, transitTimeout, capture ? 3 : 1, approachTime, reject, "bodyId");
    }
    const total = transit.length * transitTimeout + approachTime;
    if (total > (rules.maxFlightHorizon ?? 86400))
      reject(transit.length ? "transitTimeout" : "approachTimeout", "The combined gateway transit, approach and capture timeouts exceed the flight horizon.",
        { actual: total, max: rules.maxFlightHorizon ?? 86400 });
    const orbit = { mode: "orbit", bodyId, altitude, direction: 1, timeout: approachTimeout };
    return { mode: "sequence", legs: [...transit, orbit, ...(capture ? [
      { mode: "capture", bodyId, ...(moduleId ? { moduleId } : {}), timeout: captureTimeout },
      { ...orbit },
    ] : [])] };
  }
  function hasOperationalDrive(ship) {
    return Array.isArray(ship?.inventory) ? ship.inventory.some(m => m.type === "drive" && m.hp > 0) :
      (ship?.acceleration ?? ship?.modules?.drive ?? 0) > 0;
  }
  function ftlTransit({ bodyId, point, toLayer, gateways, transitTimeout = 7200, finalLeg }, context = {}) {
    const ship = context.own?.find(s => s.id === context.shipId), rules = context.rules || {};
    const reject = (field, message, details = {}, recovery = "Use an empty own hull with a live drive and paired public gateways; preview the sequence.") =>
      flightPresetReject("FTL_TRANSIT", field, message, details, recovery);
    if (!ship || !hasOperationalDrive(ship) || carriesCargo(ship))
      reject("kind", "FTL transit requires an own hull with operational propulsion and no cargo.");
    if (!positiveFlightTime(transitTimeout))
      reject("transitTimeout", "Transit timeout must be a positive multiple of 0.05 seconds.", { actual: transitTimeout });
    const body = context.bodies?.find(b => b.id === bodyId);
    if (bodyId !== undefined && (!body || point))
      reject("bodyId", "Choose a public body or a point, not both.");
    toLayer ??= point?.layer ?? 0;
    if (!validRouteLayer(toLayer) || (body && toLayer !== 0) || (point?.layer !== undefined && point.layer !== toLayer))
      reject("toLayer", "Choose the destination layer of the point, or layer 0 for a public body.");
    finalLeg ??= body ? "orbit" : point ? "waypoint" : undefined;
    if (finalLeg !== undefined && finalLeg !== "coast" &&
        !(finalLeg === "orbit" && body || finalLeg === "waypoint" && point))
      reject("finalLeg", "An orbit needs a public body; a waypoint needs a point.");
    const timeout = 21600;
    const final = finalLeg === "orbit" ? { mode: "orbit", bodyId, altitude: rules.orbitAltitude ?? 80, timeout } :
      finalLeg === "waypoint" ? { mode: "waypoint", point: { ...point, vx: point.vx ?? 0, vy: point.vy ?? 0, layer: toLayer }, layer: toLayer, timeout } :
      finalLeg === "coast" ? { mode: "coast" } : null;
    const acceleration = ship.acceleration ?? (ship.inventory && Physics.driveRatedForce(
      ship.inventory.filter(m => m.type === "drive" && m.hp > 0).length) / Physics.mass(ship.inventory));
    const maxSpeed = ship.maxSpeed ?? rules.maxSpeed ?? Parameters.maxSpeed;
    const powered = Number.isFinite(acceleration) && acceleration > 0 && Number.isFinite(maxSpeed) && maxSpeed > 0 ?
      { acceleration, maxSpeed } : null;
    const legs = gatewayLegs(context, ship, body ?? point, toLayer, gateways, transitTimeout, Number(!!final),
      final?.timeout ?? 0, reject, "toLayer", powered);
    if (!legs.length) reject("gateways", "FTL transit needs at least one gateway.", {}, "Use an ordinary flight for direct same-layer travel.");
    if (final) legs.push(final);
    const total = legs.reduce((sum, leg) => sum + (leg.timeout ?? 0), 0);
    if (total > (rules.maxFlightHorizon ?? 86400))
      reject("transitTimeout", "The combined transit and final timeouts exceed the flight horizon.",
        { actual: total, max: rules.maxFlightHorizon ?? 86400 });
    return { mode: "sequence", legs };
  }
  function bodyClearEscapeHeading(ship, bodies = [], time = 0, preferredHeading) {
    if (!ship || (ship.layer ?? 0) !== 0 || ![ship.x, ship.y, time].every(Number.isFinite)) return null;
    const radial = Math.atan2(ship.y, ship.x), preferred = Number.isFinite(preferredHeading) ? preferredHeading : radial;
    const delta = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
    let poses;
    if (bodies.some(b => ![b.x, b.y].every(Number.isFinite))) {
      try { poses = Celestial.createEphemeris(bodies).frame(time); }
      catch (error) {
        if (!["INVALID_CATALOG", "INVALID_EPOCH"].includes(error.code)) throw error;
        return null;
      }
    }
    const hullRadius = ship.radius ?? Physics.radius(ship.inventory ?? []);
    const margin = 1e-6, outwardLimit = Math.PI / 2 - margin;
    const candidates = [preferred, radial, radial - outwardLimit, radial + outwardLimit], blocked = [];
    for (const [i, body] of bodies.entries()) {
      if (!(body.radius > 0) || (body.layer ?? 0) !== 0) continue;
      const { x, y } = poses?.[i] ?? body;
      const dx = x - ship.x, dy = y - ship.y, range = Math.hypot(dx, dy), radius = body.radius + hullRadius;
      if (range <= radius) return null;
      const heading = Math.atan2(dy, dx), half = Math.asin(Math.min(radius + 1, range) / range);
      blocked.push({ heading, half });
      candidates.push(heading - half - margin, heading + half + margin);
    }
    let best = null, offset = Infinity;
    for (const heading of candidates) {
      const deviation = Math.abs(delta(heading - preferred));
      if (deviation >= offset || Math.abs(delta(heading - radial)) >= Math.PI / 2 ||
          blocked.some(b => Math.abs(delta(heading - b.heading)) <= b.half)) continue;
      best = delta(heading); offset = deviation;
    }
    return best;
  }
  function captureConditions(ship, body, rules = {}) {
    if (!body || (ship.layer ?? 0) !== 0 || ![ship.x, ship.y, ship.vx, ship.vy,
      body.x, body.y, body.vx, body.vy, body.radius, body.mu].every(Number.isFinite)) return null;
    const x = ship.x - body.x, y = ship.y - body.y, radius = Math.hypot(x, y);
    const vx = ship.vx - body.vx, vy = ship.vy - body.vy, circular = radius > 0 ? Math.sqrt(body.mu / radius) : 0;
    const tx = radius > 0 ? -y / radius * circular : 0, ty = radius > 0 ? x / radius * circular : 0;
    const altitude = radius - body.radius, relativeSpeed = Math.hypot(vx, vy);
    const speedResidual = Math.min(relativeSpeed, Math.hypot(vx - tx, vy - ty), Math.hypot(vx + tx, vy + ty));
    const altitudeLimit = rules.captureAltitude ?? 160, speedLimit = rules.captureSpeed ?? 8;
    const conditions = [
      { field: "altitude", actual: altitude, minExclusive: ship.radius ?? 0, max: altitudeLimit,
        unit: "km", met: altitude > (ship.radius ?? 0) && altitude <= altitudeLimit },
      { field: "captureSpeedResidual", actual: speedResidual, max: speedLimit, unit: "km/s", met: speedResidual <= speedLimit },
    ];
    return { bodyId: body.id, altitude, relativeSpeed, captureSpeedResidual: speedResidual,
      velocityFrame: "body-relative", relativeVelocity: { x: vx, y: vy },
      bodyVelocity: { x: body.vx, y: body.vy },
      altitudeLimit, speedLimit, conditions, geometryMet: conditions.every(c => c.met),
      speedBasis: "Minimum velocity residual against body station keeping or either local circular orbit." };
  }
  function brakingEstimate(ship, target, velocityTolerance = 0) {
    const live = (ship.inventory || []).filter(m => m.hp > 0);
    const mass = live.every(m => Number.isFinite(m.mass)) ? Physics.mass(live) :
      Number.isFinite(ship.mass) ? ship.mass : null;
    const acceleration = mass > 0 ? Physics.driveRatedForce(live.filter(m => m.type === "drive").length) / mass : null;
    if (![ship.vx, ship.vy, target?.vx, target?.vy, acceleration].every(Number.isFinite) || !(acceleration > 0)) return null;
    const vx = ship.vx - target.vx, vy = ship.vy - target.vy, speed = Math.hypot(vx, vy);
    const residual = Math.min(speed, Math.max(0, velocityTolerance));
    return { relativeVelocityKmS: { x: vx, y: vy }, relativeSpeedKmS: speed,
      ratedAccelerationKmS2: acceleration, minimumBrakingSeconds: (speed - residual) / acceleration,
      minimumBrakingDistanceKm: (speed ** 2 - residual ** 2) / (2 * acceleration),
      brakingHeadingRad: speed > 0 ? Math.atan2(-vy, -vx) : null,
      assumptions: "Straight relative-velocity cancellation at constant current rated thrust/mass; no gravity, target acceleration, speed cap, obstacles or combat. A conditional bound, not a guidance or impossibility proof." };
  }
  // Flight presets expand into ordinary, editable engine flights; they install nothing and never
  // change captain orders (captain presets are set_captain_orders preset).
  const presets = {
    "capture-approach": captureApproach,
    "ftl-transit": ftlTransit,
  };
  const preset = { description: "Flight template only (patch.flightPreset): expands into this hull's flight and replaces patch.flight. It does not set captain orders; captain presets such as evade-and-shield are set_captain_orders preset.", oneOf: [
    object({ kind: { const: "capture-approach",
      description: "Orbit in the capture band, then capture with a live empty slot and hold orbit. capture:false stages orbit only. Gateways are ordered IDs ending in layer 0; viaGateways requests an automatic chain even from layer 0. Preview each hull." },
      bodyId: str, capture: bool, approachTimeout: num, captureTimeout: num, transitTimeout: num, gateways: array(str, { maxItems: maxSequenceLegs }), viaGateways: bool, moduleId: str }, ["kind", "bodyId"]),
    object({ kind: { const: "ftl-transit" }, bodyId: str, point: object({ x: num, y: num, vx: num, vy: num, layer: routeLayer }, ["x", "y"]),
      toLayer: routeLayer, gateways: array(str, { maxItems: maxSequenceLegs }), transitTimeout: num,
      finalLeg: enumeration(["orbit", "waypoint", "coast"]) }, ["kind"]),
  ] };
  // Omitting watch in an edit keeps the installed watch; watch:null removes it explicitly.
  const editCaptain = object({ ...captain.properties, watch: { ...nullable(watch),
    description: "Omit to keep the installed/drafted watch; null removes authored watch entries. Prose still installs an implicit watch; use mode:'hold' to disable model officers." } }, captain.required);
  const sensorCue = { ...object({ moduleId: str, targetId: str }, ["moduleId", "targetId"]),
    description: "Re-cue this live sensor's existing group (shared hull sensors when ungrouped). Preserves widths, schedules, flight and other explicit groups. Expands to ordinary systems.sensor orders; validate/seal still required." };
  const editPatch = object({ ...patch.properties, captain: editCaptain, flightPreset: preset, sensorCue,
    pruneCaptain: { const: true, description: "Explicitly remove hardware-ineligible captain entries and permissions for the projected hull. Keeps feasible entries and directive text; validate/seal still required." },
    resolveShadows: { const: true, description: "Reapply this hull's authored values through shadowing groups/module overrides; preserves independent group membership and conditional captain responses." } });
  // patch.preset was ambiguous between flight templates and captain presets; name the two replacements.
  function rejectAmbiguousPreset(change) {
    const patches = change && typeof change === "object" ? [change.patch].filter(p => p && typeof p === "object" && Object.hasOwn(p, "preset")) : [];
    if (!patches.length) return;
    const kind = patches[0].preset?.kind, captainKind = captainPreset.enum.includes(kind) || typeof patches[0].preset === "string";
    const recovery = captainKind ? "Captain presets use set_captain_orders({ships,preset,snapshotId})." :
      "Use patch.flight for ordinary maneuvers or patch.flightPreset for capture-approach/ftl-transit gateway routes.";
    throw Object.assign(new Error("patch.preset is not a field: use patch.flightPreset for flight templates or set_captain_orders preset for captain orders."),
      { code: "INVALID_COMMAND", recovery, issues: [{ code: "AMBIGUOUS_PRESET", path: "patch.preset", message: "Flight and captain presets are separate.", recovery }] });
  }
  const separationChildIdPattern = /^[ab]-[a-zA-Z0-9_-]{1,40}$/;
  const validSeparationChildId = (id, side) => typeof id === "string" && separationChildIdPattern.test(id) &&
    (side === undefined || id[0] === side);
  const reconfigureChildId = { ...str,
    description: "Side prefix (a- or b-) + 1–40 ASCII chars (e.g. a-split-1); server checks history. Omit for automatic allocation." };
  const reconfigure = array({ oneOf: [
    object({ kind: { const: "separate" }, shipId: str, moduleIds: ids, childId: reconfigureChildId, name: str }, ["kind", "shipId", "moduleIds"]),
    object({ kind: { const: "dock", description: "Merge into an own receiver, or transfer only the selected source modules. Execute at the boundary if already coupled; otherwise rendezvous and couple first." },
      shipId: str, targetId: str, moduleIds: { ...ids, uniqueItems: true } }, ["kind", "shipId", "targetId"]),
    object({ kind: { const: "cancel-dock" }, shipId: str }, ["kind", "shipId"]),
  ] });
  const continueIds = { ...ids, uniqueItems: true, description: "Explicit own hull IDs acknowledging unchanged standing orders at this boundary. No wildcard; every commandable hull needs a new order or this acknowledgement." };
  const holdPurpose = object({ shipIds: { ...ids, minItems: 1, uniqueItems: true },
    purpose: { type: "string", minLength: 1, maxLength: 160, description: "Why these hulls wait and what commits them, e.g. 'layer-2 relay picket; reaction force for Morrow'." },
    reviewAfterSeconds: { type: "integer", minimum: 60, maximum: 86400, description: "Simulated seconds until this reserve is re-raised for review (default 3600)." },
    untilTurn: { type: "integer", minimum: 1, description: "Re-raise at this future planning turn instead of after reviewAfterSeconds." } }, ["shipIds", "purpose"]);
  const holdList = { type: "array", items: { anyOf: [str, holdPurpose] }, uniqueItems: true, description: "Own reserve hull IDs, or {shipIds,purpose,reviewAfterSeconds?|untilTurn?}. Hold itself preserves orders and clocks; it does not stop or coast the hull. A stated purpose can accompany systems, captain, or indefinite-coast edits. Reserves without purpose or past review are raised again." };
  const hypothesisText = { type: "string", minLength: 1, maxLength: 320, description: "Up to 320 characters." };
  const hypotheses = array(object({ claim: hypothesisText, test: hypothesisText }, ["claim"]), {
    maxItems: 3, description: "Private current opponent hypotheses; optional test names an own action. Omit to keep; [] clears." });
  const patternToken = { type: "string", pattern: "^[0-9a-f]{24}$" };
  const strikeKey = { ...str, pattern: "^[a-z][a-z0-9_-]{0,31}$" };
  const strikeId = { ...str, minLength: 1, maxLength: 128 };
  const bounded = (minimum, maximum) => ({ ...num, minimum, maximum });
  const positive = maximum => ({ ...num, exclusiveMinimum: 0, maximum });
  const radians = bounded(-Math.PI, Math.PI);
  const tagged = (kind, fields = {}, required = Object.keys(fields)) =>
    object({ kind: { const: kind }, ...fields }, ["kind", ...required]);
  const either = (...oneOf) => ({ oneOf });
  const strikePresets = freezePatternDTO({
    missile: { label: "Missile", requires: ["warhead"],
      writes: ["surfaceAvoidance", "sensor", "deceiver", "laser", "terminalFlight.arm"] },
    probe: { label: "Probe", requires: ["sensor"], writes: ["surfaceAvoidance", "sensor", "deceiver"] },
    line: { label: "Line ship", requires: ["laser"], writes: ["surfaceAvoidance", "sensor", "laser"] },
    picket: { label: "Picket", requires: ["sensor"], writes: ["surfaceAvoidance", "sensor", "flight"] },
    cold: { label: "Cold sensors", requires: ["sensor"], writes: ["sensor"] },
    "active-cued": { label: "Active cued", requires: ["sensor"], writes: ["sensor"] },
    "jam-on": { label: "Jam cover", requires: ["deceiver"], writes: ["deceiver"] },
    "jam-off": { label: "Stop jamming", requires: ["deceiver"], writes: ["deceiver"] },
    "hold-fire": { label: "Hold fire", requires: ["laser"], writes: ["laser"] },
    "weapons-free": { label: "Weapons free", requires: ["laser"], writes: ["laser"] },
  });
  const formationRolePreset = enumeration(["missile", "probe", "line", "picket"]);
  const postureKey = enumeration(Object.keys(strikePresets));
  const deliveredStrikeTarget = tagged("delivered-track", { sourceHullId: strikeId, contactId: strikeId });
  const strikeTarget = either(tagged("public-body", { bodyId: strikeId }),
    tagged("public-body-point", { bodyId: strikeId, altitudeKm: bounded(0, 100000), bearingRad: radians }),
    deliveredStrikeTarget);
  const quickFallbackMaxSeconds = 300;
  const quickFallbackDuration = bounded(.05, quickFallbackMaxSeconds);
  const quickFallbackLeg = either(object({ mode: { const: "coast" }, duration: quickFallbackDuration }, ["mode", "duration"]),
    object({ mode: { const: "burn" }, duration: quickFallbackDuration, heading: radians, power: bounded(0, 1) },
      ["mode", "duration", "heading", "power"]));
  const missileStrikeRequest = tagged("missile-strike", {
    shipIds: { ...array(strikeId, { minItems: 1, maxItems: 16 }), uniqueItems: true },
    target: deliveredStrikeTarget, arriveAt: num, toleranceSeconds: bounded(0, 600),
    proposalId: { ...patternToken, description: "Optional binding from an offered earlier-gate or same-clock hull recovery preview. Omit for an independent preview." },
    arriveBy: { ...num, description: "Optional latest gate epoch. Try arriveAt first; after a rated-boost miss only, compare one calculated later epoch at or before arriveBy. Review the returned arriveAt; not an earliest-arrival guarantee." },
    continueUnassigned: { ...bool, description: "Opt in to continuing standing orders for otherwise unaddressed own hulls only. Review continuedShipIds before staging. Omit or false to require explicit coverage." },
    overrides: array(object({ shipId: strikeId,
      axisRad: { ...radians, description: "Approach sector bearing relative to the track, from map +x in radians." },
      arrivalOffsetSeconds: { ...bounded(-3600, 3600), description: "Offset from the shared arriveAt, on the existing 0.05-second grid." },
      terminalSensor: { const: "active-at-arrival",
        description: "Opt this hull's live onboard sensors into active receiver-local auto at the first eligible SYSTEM exchange at or after its planned gate time. May emit, search wide or cue another local contact; does not change terminal flight or arming. Omit to stay passive." },
      fallbackLegs: array(quickFallbackLeg, { minItems: 1, maxItems: 2,
        description: "Replace the default coast with one or two ordinary timed rated burn/coast legs, at most 300 seconds total. They start on ordinary terminal exit; no impact consent." }),
    }, ["shipId"]), { minItems: 1, maxItems: 16, description: "Optional changes for distinct hulls in shipIds. Omitted fields retain quick defaults." }),
  }, ["shipIds", "target", "arriveAt", "toleranceSeconds"]);
  const strikeSupport = tagged("strike-support", { proposalId: patternToken });
  const strikeRequest = tagged("strike", {
    target: strikeTarget, arriveAt: num, toleranceSeconds: bounded(0, 600), gateRadiusKm: positive(100000),
    slots: array(object({
      slotKey: strikeKey, shipId: strikeId, role: enumeration(["feint", "jam-cover", "cold-striker", "escort"]),
      axisRad: radians, axisToleranceRad: positive(Math.PI), arrivalOffsetSeconds: bounded(-3600, 3600),
      timedMark: either(tagged("sector-gate"), tagged("objective-pass", { maxMissKm: bounded(.01, 100) })),
      baselinePresetKey: postureKey,
      transition: object({ when: either(tagged("at-offset", { secondsFromSlotArrival: bounded(-3600, 3600) }),
        tagged("on-local-range", { maxRangeKm: positive(100000), maxEvidenceAgeSeconds: bounded(0, 180) })),
      posturePresetKey: postureKey }, ["when", "posturePresetKey"]),
      terminalFlight: flightVariant("strike", true),
      surfaceConsent: object({ legIndex: { ...integer, minimum: 0, maximum: 2 }, bodyId: strikeId }, ["legIndex", "bodyId"]),
    }, ["slotKey", "shipId", "role", "axisRad", "axisToleranceRad", "arrivalOffsetSeconds", "timedMark"]),
    { minItems: 1, maxItems: 16 }),
    solveAll: { type: "boolean" },
  }, ["target", "arriveAt", "toleranceSeconds", "gateRadiusKm", "slots"]);
  const strikeSolve = tagged("solve-slot", { proposalId: patternToken, slotKey: strikeKey });
  const strikeStage = tagged("strike", { proposalId: patternToken });
  const strikeAbort = tagged("abort-strike", { instanceId: { ...integer, minimum: 1 },
    slots: array(object({ slotKey: strikeKey, exit: either(tagged("end-role-coast"),
      tagged("replacement-draft", { replacementDraftRevision: { ...integer, minimum: 0 } })) }, ["slotKey", "exit"]),
    { minItems: 1, maxItems: 16 }) });
  const stageFormationRole = tagged("formation-role", { shipId: strikeId, presetKey: formationRolePreset,
    bodyId: strikeId }, ["shipId", "presetKey"]);
  const strikeEnvelope = object({
    snapshotId: strikeId, draftId: strikeId, turn: { ...integer, minimum: 0 }, boundaryRevision: { ...integer, minimum: 0 },
    draftRevision: { ...integer, minimum: 0 }, command: { type: "object" },
    request: either(missileStrikeRequest, strikeSupport, strikeRequest, strikeSolve, strikeAbort, stageFormationRole,
      tagged("stage-strike", { proposalId: patternToken })),
  }, ["snapshotId", "draftId", "turn", "boundaryRevision", "draftRevision", "command", "request"]);
  function freezePatternDTO(schema) {
    for (const value of Object.values(schema)) if (value && typeof value === "object" && !Object.isFrozen(value))
      freezePatternDTO(value);
    return Object.freeze(schema);
  }
  const patternPath = freezePatternDTO(array({ ...str, maxLength: 32, pattern: "^[a-z][a-z0-9_-]*$" },
    { minItems: 1, maxItems: 2 }));
  const patternInputs = { type: "object", maxProperties: 1, additionalProperties: { ...str, maxLength: 128 } };
  const patternDirectives = freezePatternDTO(array(object({ instanceId: { type: "integer", minimum: 1 },
    issuerHull: { ...str, maxLength: 128 },
    recipientPath: patternPath, template: { ...str, maxLength: 44,
      pattern: "^(cue|clear-cue|resume-slot|recall|revoke|set-posture:[a-z][a-z0-9_-]{0,31})$" },
    contactId: { ...str, maxLength: 128 }, ttlSeconds: { type: "number", minimum: 5, maximum: 86400 },
    field: enumeration(["cue", "set-posture", "flight"]) },
    ["instanceId", "issuerHull", "recipientPath", "template", "ttlSeconds"]), { minItems: 1, maxItems: 16 }));
  const patternVariants = freezePatternDTO(array(object({ path: patternPath, formation: { ...str, maxLength: 32 }, inputs: patternInputs },
    ["path", "formation"]), { maxItems: 16 }));
  const patternRecalls = freezePatternDTO(array(object({
    instanceId: { type: "integer", minimum: 1 }, action: enumeration(["recall", "release"]),
  }, ["instanceId", "action"]), { minItems: 1, maxItems: 16 }));
  const patternPreview = object({ shipId: str, patternId: { ...str, minLength: 36, maxLength: 36 },
    revision: { type: "integer", minimum: 1 }, formation: { ...str, maxLength: 32 },
    inputs: patternInputs,
    variants: patternVariants,
    acceptedOmissions: array({ ...str, maxLength: 65 }, { maxItems: 16, uniqueItems: true }),
    turn: integer, boundaryRevision: integer, draftRevision: { type: "integer", minimum: 0 },
    command: { type: "object" }, forecastSlot: { ...str, maxLength: 65 }, token: patternToken },
    ["turn", "boundaryRevision", "draftRevision", "command"]);
  const command = object({ duration: integer, continue: continueIds, hold: holdList, holdPurposes: array(holdPurpose), continueWindows: { type: "integer", minimum: 1, maximum: 6 }, reconfigure, hypotheses,
    patternDetach: patternToken, patternStrike: patternToken, patternDirectives, patternRecalls, wakeRules: WakeRules.patchSchema,
    squadrons: array(SquadronSchema.MUTATION_SCHEMA, { maxItems: 16 }),
    groups: array(object({ shipIds: array(str, { minItems: 1 }), ...patch.properties }, ["shipIds"])) });
  const arrivalGroup = object({ id: { type: "string", minLength: 1, maxLength: 40 },
    entryBearing: num, heading: num, speed: { type: "number", minimum: 0 } }, ["id", "entryBearing", "heading", "speed"]);
  const defenderPlacement = object({ radiusKm: { ...num, description: "Distance from the moon centre, up to 15,000 km." },
    bearing: { ...range(-1e9, 1e9), description: "World angle in radians from the moon centre." },
    mode: { ...enumeration(["stationary", "prograde", "retrograde"]),
      description: "Moon-relative stationary, positive-angle circular orbit, or negative-angle circular orbit." } },
  ["radiusKm", "bearing", "mode"]);
  const formationKey = { ...str, maxLength: 32, pattern: "^[a-z][a-z0-9_-]*$" };
  const deploymentBindings = array(object({ key: formationKey, bodyId: { ...str, minLength: 1, maxLength: 128 } },
    ["key", "bodyId"]), { maxItems: 1 });
  const deployFormed = object({
    patternId: { ...str, pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" },
    revision: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, formation: formationKey,
    inputs: deploymentBindings,
    variants: array(object({ path: patternPath, formation: formationKey, inputs: deploymentBindings },
      ["path", "formation"]), { maxItems: 16 }),
  }, ["patternId", "revision", "formation"]);
  const deploymentShip = object({ id: str, name: str, offset: num, arrivalGroup: str,
      modules: object(Object.fromEntries(["drive", "sensor", "warhead", "shield", "deceiver", "laser", "capture"].map(k =>
        [k, { type: "integer", minimum: 0 }]))), systems: deploymentSystems, deployFormed, placement: defenderPlacement },
    ["id", "name", "offset", "modules"]);
  const deploymentFields = { bearing: num, heading: num, speed: num, layer,
    ships: array(deploymentShip, { minItems: 1 }) };
  const deployment = { oneOf: [
    object(deploymentFields, ["bearing", "heading", "speed", "ships"]),
    object({ ...deploymentFields, arrivalGroups: array(arrivalGroup, { minItems: 1 }),
      ships: array({ ...deploymentShip, properties: { ...deploymentShip.properties },
        required: [...deploymentShip.required, "arrivalGroup"] }, { minItems: 1 }) },
    ["arrivalGroups", "ships"]),
  ] };
  function deploymentFor(phase = false) {
    return { oneOf: deployment.oneOf.map(({ properties: { ships, ...fields }, required }) => {
      const { placement, ...shipFields } = ships.items.properties;
      const groups = fields.arrivalGroups;
      if (groups && phase) fields.arrivalGroups = { ...groups, items: { ...groups.items, properties: {
        ...groups.items.properties, entryBearing: { ...num, description: "Private orbital phase in world radians; full circle." },
      } } };
      return object({ ...fields, ships: { ...ships, items: { ...ships.items, properties: phase ? { ...shipFields, placement } : shipFields } } }, required);
    }) };
  }
  const validation = object({ phase: enumeration(["deployment", "orders"]), turn: integer, plan: deployment, command }, ["phase"]);
  const edit = object({ snapshotId: str, draftId: str, shipId: str,
    shipIds: { ...ids, minItems: 1, uniqueItems: true, description: "Apply the same patch to this explicit own selection; use instead of shipId for coordinated formation flights." },
    patch: editPatch, continue: continueIds, hold: holdList,
    rollout: object({ duration: integer, continueWindows: { type: "integer", minimum: 1, maximum: 6 } }),
    plan: deployment, doctrineId: str, reconfigure, reset: bool, wakeRules: WakeRules.patchSchema,
    replaceStaged: { type: "boolean", description: "With continue/hold only: deliberately discard staged patches on those hulls. Without it, acknowledging a hull that has a staged patch is refused and nothing changes." } }, ["snapshotId"]);
  function forObservation(observation) {
    const fixed = observation.decisionCadence === "fixed-planning", limits = observation.commandLimits || {};
    const floor = limits.minDuration ?? observation.rules?.minimumCommanderWindow ?? Parameters.minimumCommanderWindow;
    const duration = { type: "integer", minimum: floor, maximum: limits.maxDuration ?? 3600,
      default: limits.defaultDuration ?? (fixed ? observation.rules?.fixedPlanningWindow ?? 600 : floor),
      description: `Simulated seconds; commander floor ${floor}s; only terminal outcomes may end earlier; delegate faster reactions through set_captain_orders. Requested upper bound.` };
    if (fixed) duration.enum = limits.durations || [limits.defaultDuration ?? observation.rules?.fixedPlanningWindow ?? 600];
    const properties = { duration, ...(fixed ? { continueWindows: command.properties.continueWindows } : {}) };
    const scopedCommand = object({ ...command.properties, ...properties });
    if (!fixed) {
      delete scopedCommand.properties.continueWindows;
      delete scopedCommand.properties.wakeRules;
    }
    const plan = deploymentFor(observation.arrival?.placement?.phase === true);
    const scopedEdit = object({ ...edit.properties, rollout: object(properties), plan }, ["snapshotId"]);
    if (!fixed) delete scopedEdit.properties.wakeRules;
    return { command: scopedCommand, validation: object({ ...validation.properties, command: scopedCommand, plan }, ["phase"]),
      edit: scopedEdit };
  }
  function editForPhase(observation) {
    const deploymentPhase = observation.phase === "deployment", scoped = forObservation(observation).edit;
    const fields = deploymentPhase ? ["snapshotId", "draftId", "plan", "doctrineId", "reset"] :
      Object.keys(scoped.properties).filter(key => !["plan", "doctrineId"].includes(key));
    return object(Object.fromEntries(fields.map(key => [key, scoped.properties[key]])), ["snapshotId"]);
  }
  function validateEditPhase(change, observation, snapshotId) {
    if (!change || typeof change !== "object" || Array.isArray(change)) return;
    rejectAmbiguousPreset(change);
    const deploymentPhase = observation.phase === "deployment";
    const wrong = Object.keys(change).find(key => deploymentPhase ?
      ["shipId", "shipIds", "patch", "continue", "hold", "rollout", "reconfigure", "replaceStaged", "wakeRules"].includes(key) : ["plan", "doctrineId"].includes(key));
    if (!wrong) return;
    const correctiveCall = deploymentPhase ? { tool: "draft_edit", snapshotId } :
      { tool: "draft_edit", snapshotId, continue: orderCoverage(observation.own || []).unaddressed.map(s => s.shipId) };
    const recovery = deploymentPhase ? "Use draft_edit({snapshotId,plan}) for assembly after deployment_strategy; flight and continuations require planning." :
      "Use draft_edit({snapshotId,shipId,patch:{flight:{mode:'capture',bodyId}}}) for a capture order, or continue:[own hull IDs] to preserve orders. Hardware plan/doctrineId edits require deployment.";
    throw Object.assign(new Error(`${wrong} is unavailable during ${observation.phase}.`), { code: "INVALID_COMMAND",
      recovery, issues: [{ code: "EDIT_PHASE", path: wrong, phase: observation.phase, recovery, correctiveCall }] });
  }
  // Expands one hull's systems.shield.stagger into explicit per-module shield cycle overrides. Pure: reads only the
  // hull's own standing settings and live inventory. Returns the rewritten group (without stagger) and issues.
  function expandShieldStagger(ship, group, path = "systems.shield") {
    const patch = group?.systems?.shield;
    if (!patch || typeof patch !== "object" || !Object.hasOwn(patch, "stagger")) return { group, issues: [] };
    const issues = [], issue = (field, actual, message, recovery, extra = {}) =>
      issues.push({ code: "SHIELD_STAGGER", shipId: ship?.id, path: `${path}${field ? "." + field : ""}`, actual: actual ?? null, ...extra, message, recovery });
    const { stagger, ...rest } = patch, hull = { ...(ship?.systems?.shield || {}), ...rest };
    if (stagger !== true) issue("stagger", stagger, "stagger must be true when present.", "Use stagger:true or omit it.");
    if (hull.strategy !== "cycle") issue("strategy", hull.strategy, "stagger phases a cycle schedule; this hull's shield strategy would not be cycle.",
      "Add strategy:'cycle' and schedule:{period,duty,phase} to the same shield patch.", { allowed: ["cycle"] });
    const sch = hull.schedule;
    if (!sch || ![sch.period, sch.duty, sch.phase].every(Number.isFinite))
      issue("schedule", sch, "stagger needs the hull schedule {period,duty,phase} it distributes.", "Add schedule:{period:4,duty:.5,phase:0} (example values).");
    const reset = (group.resetModuleMissions || []).includes("shield"), modulePatch = id => group.moduleMissions?.[id];
    const live = (ship?.inventory || []).filter(m => m.type === "shield" && m.hp > 0).sort((a, b) => a.id.localeCompare(b.id));
    for (const m of live) for (const field of ["strategy", "schedule"]) if (modulePatch(m.id) && Object.hasOwn(modulePatch(m.id), field))
      issue("", modulePatch(m.id)[field], `moduleMissions.${m.id}.${field} conflicts with stagger, which sets every enabled shield module's ${field}.`,
        `Remove moduleMissions.${m.id}.${field}, or drop stagger and phase modules individually.`, { moduleId: m.id });
    const effective = m => {
      const p = modulePatch(m.id), base = reset || p === null || !m.mission ? hull : { ...m.mission, ...rest };
      return p ? { ...base, ...p } : base;
    };
    const enabled = live.filter(m => effective(m).enabled !== false);
    if (enabled.length < 2) issue("stagger", stagger, `stagger needs at least two enabled live shield modules; ${ship?.id} would have ${enabled.length}.`,
      "Omit stagger and set schedule directly for a single shield.", { enabledShields: enabled.length, min: 2 });
    if (issues.length) return { group, issues };
    const n = enabled.length, phases = enabled.map((m, i) => [m.id, Math.round((((sch.phase + i * sch.period / n) % sch.period) + sch.period) % sch.period * 1e6) / 1e6]);
    const moduleMissions = { ...(group.moduleMissions || {}) };
    for (const [id, phase] of phases) moduleMissions[id] = { ...(moduleMissions[id] || {}), strategy: "cycle",
      schedule: { period: sch.period, duty: sch.duty, phase } };
    return { group: { ...group, systems: { ...group.systems, shield: rest }, moduleMissions }, issues,
      expansion: { shipId: ship.id, period: sch.period, duty: sch.duty, modules: Object.fromEntries(phases),
        ...(live.length > n ? { disabledModules: live.filter(m => !enabled.includes(m)).map(m => m.id) } : {}) } };
  }
  function validate(value, definition, path = "input") {
    const issues = [];
    function walk(v, s, p) {
      if (s.$ref) {
        const name = s.$ref.match(/^#\/\$defs\/([^/]+)$/)?.[1];
        if (!name || !definition.$defs?.[name]) throw new Error("Unresolved local command schema.");
        return walk(v, definition.$defs[name], p);
      }
      if (s.oneOf || s.anyOf) {
        const options = s.oneOf || s.anyOf;
        const variants = v && Object.hasOwn(v, "arrivalGroups") && options.some(option => option.properties?.arrivalGroups) ?
          options.filter(option => option.properties?.arrivalGroups) :
          options.filter(option => option.properties?.mode?.const === v?.mode || option.properties?.kind?.const === v?.kind);
        const choices = variants.length ? variants : options;
        const attempts = choices.map(option => {
          const start = issues.length; walk(v, option, p); return issues.splice(start);
        });
        const valid = attempts.filter(a => !a.length);
        if (!valid.length) { issues.push(...attempts.sort((a, b) => a.length - b.length)[0]); return; }
        const { oneOf, anyOf, ...siblings } = s;
        if (Object.keys(siblings).length) walk(v, siblings, p);
        return;
      }
      const issue = message => issues.push({ code: "TYPED_FIELD", path: p, message,
        ...(s.enum ? { alternatives: s.enum } : {}),
        ...Object.fromEntries(["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]
          .filter(k => s[k] !== undefined).map(k => [k, s[k]])),
        recovery: "Correct this field using the tool schema; the previous draft is unchanged." });
      if (Object.hasOwn(s, "const") && v !== s.const) { issue(`Expected ${JSON.stringify(s.const)}.`); return; }
      if (s.enum && !s.enum.includes(v)) { issue(`Choose ${s.enum.join(", ")}.`); return; }
      if (s.type === "null") { if (v !== null) issue("Expected null."); return; }
      if (s.type === "object") {
        if (!v || typeof v !== "object" || Array.isArray(v)) { issue("Expected an object."); return; }
        for (const key of s.required || []) if (!Object.hasOwn(v, key)) {
          issues.push({ code: "TYPED_FIELD", path: `${p}.${key}`, message: "Required field missing.", recovery: "Supply the required field." });
        }
        if (s.dependencies) for (const [field, keys] of Object.entries(s.dependencies)) {
          if (!Array.isArray(keys) || !Object.hasOwn(v, field)) continue;
          for (const key of keys) if (!Object.hasOwn(v, key)) {
            const schema = s.properties?.[key], property = schema?.$ref ?
              definition.$defs?.[schema.$ref.split("/").at(-1)] : schema;
            issues.push({ code: "TYPED_FIELD", path: `${p}.${key}`, message: `${key} is required with ${field}.`,
              recovery: property?.description || `Supply ${key} or omit ${field}.` });
          }
        }
        for (const key of Object.keys(v)) {
          const definition = s.properties?.[key] || (typeof s.additionalProperties === "object" ? s.additionalProperties : null);
          if (["__proto__", "constructor", "prototype"].includes(key) || !definition && s.additionalProperties === false)
            issues.push(key === "continueWindows" && s.properties?.duration?.description?.startsWith("Simulated seconds;") ?
              { code: "CONTINUATION_WINDOWS", path: `${p}.${key}`,
                message: "continueWindows does not apply in this match's cadence.", recovery: "Omit continueWindows; submit only this decision." } :
              { code: "TYPED_FIELD", path: `${p}.${key}`, message: `Unknown field. Allowed: ${Object.keys(s.properties || {}).join(", ")}.`,
                recovery: "Remove or correct the unknown field; the previous draft is unchanged." });
          else if (definition) walk(v[key], definition, `${p}.${key}`);
        }
      } else if (s.type === "array") {
        if (!Array.isArray(v)) { issue("Expected an array."); return; }
        if (s.minItems !== undefined && v.length < s.minItems || s.maxItems !== undefined && v.length > s.maxItems) issue("Array length outside the documented limits.");
        if (s.uniqueItems && new Set(v).size !== v.length) issue("Array entries must be unique.");
        v.forEach((item, index) => walk(item, s.items, `${p}[${index}]`));
      } else if (s.type) {
        if (s.type === "number" || s.type === "integer") {
          if (!Number.isFinite(v) || s.type === "integer" && !Number.isInteger(v)) { issue(`Expected a finite ${s.type}.`); return; }
          if (s.minimum !== undefined && v < s.minimum || s.maximum !== undefined && v > s.maximum) issue("Value outside the documented limits.");
        } else if (typeof v !== s.type) issue(`Expected ${s.type}.`);
        else if (s.type === "string" && (s.minLength !== undefined && v.length < s.minLength || s.maxLength !== undefined && v.length > s.maxLength))
          issue("Text length outside the documented limits.");
      }
    }
    walk(value, definition, path);
    if (issues.length) throw Object.assign(new Error(issues[0].message), { code: "INVALID_COMMAND", issues });
    return value;
  }
  const clampsFocus = fields => Number.isFinite(fields.width) && !Object.hasOwn(fields, "focusWidth");
  const clearsBand = (fields, field) => fields.effect !== undefined && fields.effect !== "conceal" &&
    !(fields.effect === "project" && field === "projectBands") && !Object.hasOwn(fields, field);
  function normalizeDeceiver(fields) {
    if (fields?.mode !== "jam" || fields.effect !== undefined && fields.effect !== "jam") return fields;
    return { ...fields, mode: fields.targetId ? "track" : "fixed", targetId: fields.targetId ?? null,
      effect: "jam", signalTargetId: fields.signalTargetId ?? "self", schedule: fields.schedule ?? null, enabled: fields.enabled ?? true };
  }
  function normalizeModuleTask(fields) {
    if (fields && ["jam", "project", "none"].includes(fields.effect) && !Object.hasOwn(fields, "signalTargetId"))
      return { ...fields, signalTargetId: "self" };
    return fields;
  }
  function mergeMission(previous = {}, fields, write, clamp = true) {
    if (typeof fields === "boolean") return fields;
    if (typeof previous === "boolean") return previous;
    fields = Physics.normalizeArcSettings(normalizeDeceiver(fields));
    if (Array.isArray(fields.groups) && fields.groups.some(group => group?.mode === "jam"))
      fields = { ...fields, groups: fields.groups.map(normalizeDeceiver) };
    const next = { ...previous, ...fields };
    if (write) for (const field of Object.keys(fields)) write(field);
    if (clamp && clampsFocus(fields) && previous.focusWidth > fields.width) {
      next.focusWidth = fields.width;
      write?.("focusWidth");
    }
    const hasTarget = Object.hasOwn(fields, "targetId");
    const untracks = fields.mode !== undefined && fields.mode !== "track";
    if (Array.isArray(fields.targetIds) && fields.targetIds.length && !hasTarget) {
      next.targetId = fields.targetIds[0];
      write?.("targetId");
    } else if (untracks && !hasTarget && previous.targetId != null) {
      next.targetId = null;
      write?.("targetId");
    }
    if (Array.isArray(previous.targetIds) && !Object.hasOwn(fields, "targetIds") &&
        (untracks || hasTarget && fields.targetId !== previous.targetId)) {
      next.targetIds = null;
      write?.("targetIds");
    }
    if (previous.pinExpiresAt != null && !Object.hasOwn(fields, "pinExpiresAt") &&
        (next.targetId !== previous.targetId || untracks && !hasTarget)) {
      next.pinExpiresAt = null;
      write?.("pinExpiresAt");
    }
    if (fields.effect !== undefined && fields.effect !== "conceal")
      for (const key of ["concealBands", "projectBands"])
        if (previous[key] != null && (clearsBand(fields, key) ||
            key === "projectBands" && fields.effect === "project" && previous.effect !== "project" && !Object.hasOwn(fields, key))) {
          next[key] = null;
          write?.(key);
        }
    if (clearsBand(fields, "allocation") && Object.hasOwn(previous, "allocation")) {
      delete next.allocation;
      write?.("allocation");
    }
    if (fields.effect !== undefined && fields.effect !== previous.effect &&
        !Object.hasOwn(fields, "bearingOffset") && Object.hasOwn(previous, "bearingOffset")) {
      delete next.bearingOffset;
      write?.("bearingOffset");
    }
    // Whole-system fields retask existing groups; explicit groups replace the assignments.
    if (Array.isArray(previous.groups) && !Object.hasOwn(fields, "groups"))
      next.groups = previous.groups.map(group => mergeMission(group, fields, write && (field => write(field, group.id)), clamp));
    if (next.effect === "none" && Array.isArray(next.groups) && !next.groups.length) {
      delete next.groups;
      write?.("groups");
    }
    return next;
  }
  const overrideModule = type => type === "laser" || type === "shield";
  const resetsModule = (group, m) => overrideModule(m.type) &&
    (group?.moduleMissions?.[m.id] === null || Array.isArray(group?.resetModuleMissions) && group.resetModuleMissions.includes(m.type));
  function patchModuleMission(m, previous, group, hull, apply = mergeMission) {
    const hullPatch = group?.systems?.[m.type], patch = group?.moduleMissions?.[m.id];
    const retained = resetsModule(group, m) ? undefined : previous && hullPatch ? apply(previous, hullPatch) : previous;
    return patch ? apply(retained || hull, patch) : retained ?? hull;
  }
  function withCaptainBriefing(program, briefing) {
    if (program.briefing === briefing) return program;
    const { compiled, ...policy } = program;
    const hash = compiled ? CaptainSchema.policyHash : null;
    const reattest = hash && hash(policy) === compiled.policyHash;
    if (briefing !== undefined) policy.briefing = briefing;
    else delete policy.briefing;
    if (!compiled) return policy;
    // Browser projections never submit the merged program as an attested policy.
    return { ...policy, compiled: reattest ? { ...compiled, policyHash: hash(policy) } : compiled };
  }
  function normalizeCaptainGroup(group, adoptCompilation = false) {
    const brief = group?.captain?.briefing;
    if (typeof brief !== "string" || !brief.trim() || brief.length > 1000) return group;
    const captain = withCaptainBriefing(group.captain, undefined);
    // Let ingress reject a mismatched attestation against exactly what was supplied.
    if (captain.compiled && captain.compiled === group.captain.compiled) return group;
    return { ...group, captain,
      ...(group.briefing === undefined && !adoptCompilation ? { briefing: brief } : {}) };
  }
  function normalizeCaptainBriefings(command) {
    if (!Array.isArray(command?.groups) || !command.groups.some(g => g?.captain?.briefing !== undefined)) return command;
    return { ...command, groups: command.groups.map(g => normalizeCaptainGroup(g)) };
  }
  function executableCaptainProgram(program) {
    return !program.watch && CaptainSchema.needsCompile({ ...program, compiled: undefined }) ?
      { ...program, watch: { options: [], wakeWhen: [] } } : program;
  }
  function samePolicyFields(a, b) {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && samePolicyFields(a[k], b[k]));
  }
  function briefingOnlyUpdate(previous, next) {
    if (!next || next.briefing === previous?.briefing) return false;
    const { briefing: _old, compiled: oldCompile, ...priorActuation } = previous || CaptainSchema.standingOrders();
    const { briefing: _new, compiled: newCompile, ...actuation } = next;
    return oldCompile?.id === newCompile?.id && samePolicyFields(priorActuation, actuation);
  }
  // Borrow the prior directive and patch; publish a detached copy only on installation.
  function effectiveCaptainDirective(ship, group = {}, time = 0) {
    group = normalizeCaptainGroup(group);
    const captain = ship?.captain, installed = captain?.program || CaptainSchema.standingOrders();
    const prior = captain?.fleetDirective || {}, original = prior.program || installed;
    let program = group.captain === undefined ? installed : executableCaptainProgram(group.captain);
    if (group.briefing !== undefined || group.captain !== undefined)
      program = withCaptainBriefing(program, group.briefing ?? original.briefing ?? installed.briefing);
    const policyChanged = group.captain !== undefined && !briefingOnlyUpdate(installed, program);
    const briefingStaged = group.briefing !== undefined || group.captain !== undefined && !policyChanged;
    const briefingChanged = briefingStaged &&
      (program.briefing !== installed.briefing || program.briefing !== original.briefing);
    if (!policyChanged) program = briefingChanged ? withCaptainBriefing(installed, program.briefing) : installed;
    const directiveProgram = policyChanged ? program : briefingChanged ? withCaptainBriefing(original, program.briefing) : original;
    const previousSystems = prior.systems || ship?.systems;
    const systems = { ...previousSystems }, moduleMissions = { ...prior.moduleMissions };
    for (const [type, patch] of Object.entries(group.systems || {}))
      systems[type] = mergeMission(systems[type], patch);
    if (group.systems || group.resetModuleMissions || group.moduleMissions) for (const m of ship?.inventory || []) {
      if (overrideModule(m.type)) {
        const override = moduleMissions[m.id], patch = group.moduleMissions?.[m.id], reset = resetsModule(group, m);
        if (!patch && !reset && (!override || !group.systems?.[m.type])) continue;
        if (reset && !patch) { delete moduleMissions[m.id]; continue; }
        const existing = !reset && override;
        const hull = systems[m.type], mission = patchModuleMission(m,
          existing ? { ...previousSystems?.[m.type], ...existing } : undefined, group, hull);
        // Keep authored overrides sparse; include any coupled field the shared patch changed from the hull.
        const authored = { ...existing, ...(existing && group.systems?.[m.type]), ...patch };
        moduleMissions[m.id] = Object.fromEntries(Object.entries(mission)
          .filter(([key, value]) => Object.hasOwn(authored, key) || value !== hull?.[key]));
      } else if (Object.hasOwn(group.moduleMissions || {}, m.id)) {
        const mission = group.moduleMissions[m.id];
        if (mission === null) delete moduleMissions[m.id];
        else moduleMissions[m.id] = mission;
      }
    }
    const revision = (captain?.revision || 0) + Number(policyChanged || briefingChanged || !!(
      group.flight || group.systems || group.moduleMissions || group.resetModuleMissions));
    return { program, policyChanged, briefingStaged, briefingChanged, directive: {
      ...prior, issuedAt: time, revision, program: directiveProgram, flight: group.flight || prior.flight || ship?.flight,
      systems, moduleMissions } };
  }
  function normalizeDeployment(plan, defaults, absentDefaults = defaults) {
    if (!plan || typeof plan !== "object" || !Array.isArray(plan.ships)) return plan;
    const next = clone(plan);
    for (const ship of next.ships || []) {
      if (!ship || typeof ship !== "object") continue;
      const shieldStrategy = ship.systems?.shield?.strategy;
      ship.systems = defaultInactiveSystems(ship.systems ?? {}, type => ship.modules?.[type] > 0, defaults, absentDefaults);
      for (const key of ["sensor", "deceiver", "shield", "laser"])
        if (ship.systems?.[key]) ship.systems[key] = Physics.normalizeArcSettings(ship.systems[key]);
      for (const key of ["navigation", "shield", "laser"]) {
        if (!(ship.modules?.[key === "navigation" ? "drive" : key] > 0)) continue;
        const part = ship.systems?.[key], source = defaults?.[key];
        if (!source || part !== undefined && (!part || typeof part !== "object" || Array.isArray(part))) continue;
        ship.systems[key] = { ...clone(source), ...part };
        if (key === "shield" && shieldStrategy === undefined) {
          const synced = ship.modules.laser > 0;
          ship.systems.shield.strategy = synced ? "sync-open" : "steady";
          if (synced) Object.assign(ship.systems.shield, { syncSystem: "laser", syncGroupId: null });
        }
      }
    }
    return next;
  }
  function deploymentDefaults(plan, normalized) {
    const rows = [];
    for (const [index, ship] of (normalized?.ships || []).entries()) {
      for (const [system, settings] of Object.entries(ship.systems || {})) {
        if (!settings || typeof settings !== "object" || Array.isArray(settings)) continue;
        const previous = plan?.ships?.[index]?.systems?.[system];
        const values = Object.fromEntries(Object.entries(settings).filter(([field]) => previous?.[field] === undefined));
        if (Object.keys(values).length) rows.push({ shipId: ship.id, path: `plan.ships[${index}].systems.${system}`, values });
      }
    }
    return rows;
  }
  function defaultInactiveSystems(systems, has, defaults, absentDefaults = defaults) {
    if (!systems || typeof systems !== "object" || Array.isArray(systems)) return systems;
    const next = clone(systems);
    for (const [key, type] of Object.entries({ navigation: "drive", sensor: "sensor", deceiver: "deceiver",
      shield: "shield", laser: "laser", launch: "warhead" })) {
      const part = next[key], absent = !has(type);
      const inactive = part?.enabled === false || key === "sensor" && (part?.active === false || part?.mode === "off") ||
        key === "deceiver" && part?.effect === "none" || key === "navigation" && part?.mode === "coast";
      const source = absent ? absentDefaults : defaults;
      if ((!absent && !inactive) || !source?.[key] || part !== undefined &&
          (!part || typeof part !== "object" || Array.isArray(part))) continue;
      next[key] = { ...clone(source[key]), ...part };
      if (absent && ["shield", "laser"].includes(key) && part?.enabled === undefined) next[key].enabled = false;
      if (absent && key === "sensor" && part?.active === undefined) next[key].active = false;
      if (absent && key === "deceiver" && part?.effect === undefined) next[key].effect = "none";
      if (key === "deceiver" && next[key].effect === "none" && Array.isArray(next[key].groups) && !next[key].groups.length)
        delete next[key].groups;
    }
    return next;
  }
  function compose(input, change, deploymentContext, projectAuthority = null) {
    if (change.shipIds !== undefined) {
      if (change.shipId !== undefined || !change.patch || !Array.isArray(change.shipIds) || !change.shipIds.length ||
        new Set(change.shipIds).size !== change.shipIds.length)
        throw Object.assign(new Error("Use unique shipIds with patch, instead of shipId."), { code: "INVALID_COMMAND" });
      const { shipIds, patch, ...shared } = change;
      let next;
      try { next = compose(input, shared, deploymentContext, projectAuthority); }
      catch (error) {
        for (const issue of error.issues || []) if (issue.code === "ACKNOWLEDGEMENT_REPLACES_PATCH")
          issue.correctiveCall = { ...(issue.correctiveCall || { tool: "draft_edit" }), shipIds, patch };
        throw error;
      }
      for (const shipId of shipIds) next = compose(next, { shipId, patch }, deploymentContext, projectAuthority);
      return next;
    }
    const next = clone(input);
    if (next.command) next.command = normalizeCaptainBriefings(next.command);
    if (change.doctrineId !== undefined) {
      if (change.plan !== undefined || next.phase !== "deployment" || !deploymentContext)
        throw Object.assign(new Error("doctrineId requires deployment and cannot be combined with plan."), {
          code: "INVALID_COMMAND", issues: [{ code: "FLEET_DOCTRINE_EDIT", path: "doctrineId",
            message: "Apply a doctrine only at an unsealed deployment boundary, without plan.",
            recovery: "Use draft_edit({snapshotId,doctrineId}); edit the returned draft separately with plan." }] });
      next.plan = Catalogue.instantiate(change.doctrineId, next.plan, deploymentContext);
    }
    if (change.plan !== undefined) {
      const template = input.plan?.ships?.[0]?.systems, canonical = deploymentContext?.systemDefaults;
      const absent = canonical || template;
      const fresh = absent?.shield ? { ...absent, shield: { ...absent.shield } } : absent;
      if (fresh?.shield) delete fresh.shield.strategy;
      const previous = new Map((input.plan?.ships || []).map(ship => [ship.id, ship.systems]));
      const plan = Array.isArray(change.plan?.ships) ? { ...change.plan, ships: change.plan.ships.map(ship =>
        ship?.systems === undefined ? { ...ship, systems: previous.get(ship?.id) || fresh } : ship) } : change.plan;
      next.phase = "deployment"; next.plan = normalizeDeployment(plan, canonical || template, absent); delete next.command; delete next.turn;
      deploymentContext?.filledDefaults?.push(...deploymentDefaults(change.plan, next.plan));
    }
    if (["patch", "rollout", "reconfigure", "continue", "hold", "replaceStaged", "wakeRules"].some(key => change[key] !== undefined)) {
      if (next.phase !== "orders") throw Object.assign(new Error("Ship patches and rollout require a planning boundary."), { code: "INVALID_COMMAND" });
      next.command ||= { groups: [] };
      // An acknowledgement cannot discard a staged patch unless replaceStaged:true.
      // Purposeful reserve metadata can coexist with compatible patches.
      const changeHold = change.hold === undefined ? undefined : holdIds(change, { unique: false });
      const acknowledging = [...new Set([...(change.continue || []), ...(changeHold || [])])];
      const purposeful = new Set((change.hold || []).flatMap(entry => typeof entry === "object" ? entry.shipIds : []));
      if (change.replaceStaged !== undefined && !acknowledging.length)
        throw Object.assign(new Error("replaceStaged applies only with continue or hold."), { code: "INVALID_COMMAND",
          issues: [{ code: "TYPED_FIELD", path: "replaceStaged", recovery: "Remove replaceStaged, or name the hulls in continue/hold whose staged patches should be discarded." }] });
      if (acknowledging.length && change.replaceStaged !== true) {
        const staged = new Map();
        for (const group of next.command.groups || []) if (hasOrder(group)) for (const id of group.shipIds)
          if (acknowledging.includes(id) && !(!change.continue?.includes(id) &&
              (briefingOnlyGroup(group) || purposeful.has(id) && canHoldWithGroup(group)))) {
            const fields = staged.get(id) || new Set();
            for (const key of Object.keys(group)) if (key !== "shipIds") fields.add(key);
            staged.set(id, fields);
          }
        if (staged.size) {
          const shipIds = [...staged.keys()].sort(), fields = [...new Set([...staged.values()].flatMap(f => [...f]))].sort();
          const remaining = { continue: (change.continue || []).filter(id => !staged.has(id)), hold: withoutHeld(change.hold || [], staged) };
          const { continue: _c, hold: _h, replaceStaged: _r, ...rest } = change;
          const correctiveCall = { tool: "draft_edit", ...rest, ...(remaining.continue.length ? { continue: remaining.continue } : {}),
            ...(remaining.hold.length ? { hold: remaining.hold } : {}) };
          const useful = Object.keys(correctiveCall).some(key => !["tool", "snapshotId", "draftId"].includes(key));
          const recovery = `Nothing changed. ${shipIds.length} hull(s) already have staged ${fields.join("/")} patches, which seal installs while keeping their unpatched flight and clocks; they need no acknowledgement. ` +
            (useful ? "Send correctiveCall: the same edit without those hulls. " : "Validate or seal the draft as it stands. ") +
            "To discard those staged patches deliberately, repeat this edit with replaceStaged:true.";
          throw Object.assign(new Error(`continue/hold would discard staged ${fields.join("/")} patches on ${shipIds.length} hull(s): ${shipIds.slice(0, 12).join(", ")}${shipIds.length > 12 ? ` +${shipIds.length - 12}` : ""}.`), {
            code: "INVALID_COMMAND", recovery, issues: [{ code: "ACKNOWLEDGEMENT_REPLACES_PATCH", path: change.continue?.some(id => staged.has(id)) ? "continue" : "hold",
              shipIds, count: shipIds.length, fields, recovery, ...(useful ? { correctiveCall } : {}),
              alternative: { tool: "draft_edit", replaceStaged: true, note: "repeat the same continue/hold with replaceStaged:true to discard these hulls' staged patches" } }] });
        }
      }
      for (const kind of ["continue", "hold"]) if (change[kind] !== undefined) {
        const listed = kind === "hold" ? changeHold : change[kind];
        const acknowledged = new Set(listed), other = kind === "continue" ? "hold" : "continue";
        next.command.groups = (next.command.groups || []).map(group => ({ ...group,
          shipIds: group.shipIds.filter(id => !acknowledged.has(id) ||
            kind === "hold" && change.replaceStaged !== true &&
              (briefingOnlyGroup(group) || purposeful.has(id) && canHoldWithGroup(group))) })).filter(group => group.shipIds.length);
        if (next.command[other]) next.command[other] = next.command[other].filter(id => !acknowledged.has(id));
        next.command[kind] = [...new Set([...(next.command[kind] || []), ...listed])];
        // A stated purpose replaces that hull's earlier draft purpose; a bare re-hold keeps it.
        const stated = kind === "hold" ? change.hold.filter(entry => entry && typeof entry === "object") : [];
        const replaced = kind === "continue" ? acknowledged : new Set(stated.flatMap(entry => entry.shipIds));
        pruneHoldPurposes(next.command, replaced);
        if (stated.length) next.command.holdPurposes = [...(next.command.holdPurposes || []), ...stated.map(holdPurposeEntry)];
      }
      if (change.patch !== undefined) {
        if (!change.shipId) throw Object.assign(new Error("patch requires shipId."), { code: "INVALID_COMMAND" });
        next.command.continue = (next.command.continue || []).filter(id => id !== change.shipId);
        const groups = next.command.groups ||= [];
        let group = groups.find(g => g.shipIds.includes(change.shipId));
        if (group && group.shipIds.length > 1) {
          group.shipIds = group.shipIds.filter(id => id !== change.shipId);
          group = { ...clone(group), shipIds: [change.shipId] }; groups.push(group);
        }
        if (!group) { group = { shipIds: [change.shipId] }; groups.push(group); }
        rejectAmbiguousPreset(change);
        if (change.patch.flightPreset !== undefined && change.patch.flight !== undefined)
          throw Object.assign(new Error("Use either patch.flightPreset or patch.flight, not both."), { code: "INVALID_COMMAND",
            issues: [{ code: "TYPED_FIELD", path: "patch.flightPreset", message: "flightPreset replaces flight.", recovery: "Remove patch.flight or patch.flightPreset." }] });
        if (change.patch.sensorCue && change.patch.systems?.sensor)
          throw Object.assign(new Error("Use sensorCue or systems.sensor in one edit, not both."), { code: "INVALID_COMMAND",
            issues: [{ code: "TYPED_FIELD", path: "patch.sensorCue",
              recovery: "Use sensorCue to retain the selected group's settings, or author systems.sensor explicitly." }] });
        if (group.moduleMissions && change.patch.resetModuleMissions) {
          const own = projectTopology(deploymentContext?.own || [], next.command, projectAuthority);
          const { ship: hull } = resolveOwnHull(own, change.shipId);
          for (const m of hull?.inventory || [])
            if (change.patch.resetModuleMissions.includes(m.type)) delete group.moduleMissions[m.id];
          if (!Object.keys(group.moduleMissions).length) delete group.moduleMissions;
        }
        for (const [key, value] of Object.entries(change.patch)) {
          if (key === "resolveShadows") continue;
          if (key === "sensorCue") {
            validate(value, sensorCue, "patch.sensorCue");
            const own = projectTopology(deploymentContext?.own || [], next.command, projectAuthority);
            const { ship } = resolveOwnHull(own, change.shipId);
            if (!resolveOwnModule(ship?.inventory, value.moduleId, { accepts: type => type === "sensor", live: true, excludePayload: true }).module)
              throw Object.assign(new Error("sensorCue needs a live sensor on this projected own hull."), { code: "INVALID_COMMAND",
                issues: [{ code: "SENSOR_CUE_MODULE", shipId: change.shipId, path: "patch.sensorCue.moduleId",
                  recovery: "Inspect this hull's post-reconfiguration modules and choose its live sensor ID." }] });
            group.systems ||= {};
            const settings = mergeMission(ship.systems?.sensor || {}, group.systems.sensor || {});
            if (settings.groups) settings.groups = settings.groups.map(g => ({ ...g, name: g.name ?? g.id }));
            const selected = settings.groups?.find(g => g.moduleIds.includes(value.moduleId));
            const cue = { mode: "track", targetId: value.targetId };
            const expanded = selected ? { groups: settings.groups.map(g => g === selected ? { ...g, ...cue } : { ...g }) } :
              { ...settings, ...cue };
            group.systems.sensor = mergeMission(group.systems.sensor, expanded);
          } else if (key === "flightPreset") {
            validate(value, preset, "patch.flightPreset");
            try { group.flight = presets[value.kind](value, { ...deploymentContext, shipId: change.shipId }); }
            catch (error) {
              if (error.issues) error.issues = error.issues.map(issue => ({ ...issue, shipId: change.shipId }));
              throw error;
            }
          } else if (key === "pruneCaptain") {
            continue;
          } else if (key === "systems") {
            group.systems ||= {};
            for (const [type, settings] of Object.entries(value)) group.systems[type] = mergeMission(group.systems[type], settings);
          } else if (key === "moduleMissions") {
            group.moduleMissions ||= {};
            for (const [id, mission] of Object.entries(value))
              group.moduleMissions[id] = mission === null || mission?.mode === "capture" ? mission :
                mergeMission(group.moduleMissions[id] || {}, normalizeModuleTask(mission));
          } else if (key === "resetModuleMissions") {
            group.resetModuleMissions = [...new Set([...(group.resetModuleMissions || []), ...value])];
          } else if (key === "captain") {
            const authored = normalizeCaptainGroup({ captain: clone(value), briefing: change.patch.briefing },
              deploymentContext?.adoptCompilation);
            const program = authored.captain;
            if (program.watch === null) delete program.watch;
            else if (program.watch === undefined) {
              const kept = group.captain ? group.captain.watch :
                deploymentContext?.own?.find(s => s.id === change.shipId)?.captain?.program?.watch;
              if (kept) program.watch = clone(kept);
            }
            group.captain = program;
            if (authored.briefing !== undefined) group.briefing = authored.briefing;
          } else group[key] = value;
        }
        if (!(briefingOnlyGroup(group) ||
            canHoldWithGroup(group) && next.command.holdPurposes?.some(entry => entry.shipIds.includes(change.shipId)))) {
          if (next.command.hold) next.command.hold = next.command.hold.filter(id => id !== change.shipId);
          pruneHoldPurposes(next.command, new Set([change.shipId]));
        }
        if (change.patch.resolveShadows) {
          const own = projectTopology(deploymentContext?.own || [], next.command, projectAuthority);
          const ship = own.find(s => s.id === change.shipId);
          if (!ship) throw Object.assign(new Error("resolveShadows requires a live own hull from this snapshot."), { code: "INVALID_OWN_SHIP" });
          const correction = shadowCorrection(ship, group);
          for (const [type, settings] of Object.entries(correction.systems || {}))
            (group.systems ||= {})[type] = mergeMission(group.systems[type], settings);
          for (const [id, settings] of Object.entries(correction.moduleMissions || {}))
            (group.moduleMissions ||= {})[id] = mergeMission(group.moduleMissions[id] || {}, settings);
        }
      }
      if (change.rollout) Object.assign(next.command, change.rollout);
      if (change.reconfigure) next.command.reconfigure = change.reconfigure;
      if (change.wakeRules !== undefined) {
        const { own, bodies, wakeRules } = deploymentContext || {};
        const prior = next.command.wakeRules;
        const currentRules = prior ? WakeRules.validatePatch(prior, { currentRules: wakeRules }) : wakeRules;
        const resulting = WakeRules.validatePatch(change.wakeRules, { currentRules, bodyIds: bodies?.map(b => b.id),
          ownShipIds: own && [...own.map(s => s.id), ...(next.command.reconfigure || [])
            .filter(op => op.kind === "separate" && op.childId !== undefined).map(op => op.childId)] });
        next.command.wakeRules = prior ? { replace: resulting } : clone(change.wakeRules);
      }
      if (change.patch?.pruneCaptain) {
        const group = next.command.groups.findLast(g => g.shipIds?.includes(change.shipId));
        const own = projectTopology(deploymentContext?.own || [], next.command, projectAuthority).find(s => s.id === change.shipId);
        const program = group.captain || own?.captain?.program;
        if (!own || !program) throw new Error("pruneCaptain needs an own hull with an installed or staged captain program.");
        group.captain = projectAuthority(program, own).program;
      }
    }
    validate(next, validation);
    return next;
  }
  function shadowCorrection(ship, patch = {}) {
    const correction = {}, copy = clone;
    for (const m of (ship.inventory || []).filter(m => m.hp > 0)) {
      const hullPatch = patch.systems?.[m.type];
      const groups = Object.hasOwn(hullPatch || {}, "groups") ? hullPatch.groups : ship.systems?.[m.type]?.groups;
      const group = groups?.find(g => g.moduleIds?.includes(m.id));
      for (const effect of settingEffects(ship, m, patch)) {
        if (effect.owner.kind === "rule") continue;
        if (group) {
          const system = (correction.systems ||= {})[m.type] ||= { groups: copy(groups) };
          system.groups.find(g => g.id === group.id)[effect.field] = copy(effect.authored);
        } else ((correction.moduleMissions ||= {})[m.id] ||= {})[effect.field] = copy(effect.authored);
      }
    }
    return correction;
  }
  function terminalCoast(flight, index) {
    const legs = flight?.legs, leg = legs?.[index];
    return flight?.mode === "sequence" && index === legs?.length - 1 &&
      leg?.mode === "coast" && leg.duration === undefined && !leg.until;
  }
  function canHoldWithGroup(group) {
    return !group.flight || group.flight.mode === "coast" || terminalCoast(group.flight, 0);
  }
  function hasOrder(group) {
    return !!(group.flight || group.captain || group.briefing ||
      Object.keys(group.moduleMissions || {}).length || group.resetModuleMissions?.length ||
      typeof group.systems?.surfaceAvoidance === "boolean" ||
      Object.values(group.systems || {}).some(patch => patch && typeof patch === "object" && Object.keys(patch).length));
  }
  function briefingOnlyGroup(group) {
    return !!group.briefing && !hasOrder({ ...group, briefing: undefined });
  }
  // Only the flight-bound extractor is retired by a flight edit. An explicit
  // module mission survives even if its hull is no longer steering for the site.
  function capturesAt(group, ship, bodyId) {
    const sameSite = leg => leg?.mode === "capture" && leg.bodyId === bodyId;
    const legs = group.flight?.mode === "sequence" ? group.flight.legs : [group.flight];
    return legs.some(sameSite) || Object.entries(group.moduleMissions || {}).some(([id, mission]) =>
      sameSite(mission) && ship.inventory.some(m => m.id === id && m.type === "capture"));
  }
  function captureFlightWarning(ship, group, groupIndex) {
    const index = ship.flightProgress?.index ?? 0;
    const current = ship.flight?.mode === "sequence" ? ship.flight.legs[index] : ship.flight;
    if (ship.alive === false || current?.mode !== "capture" || !current.bodyId || !group.flight) return;
    const legs = group.flight.mode === "sequence" ? group.flight.legs : [group.flight];
    const sameSite = leg => leg?.mode === "capture" && leg.bodyId === current.bodyId;
    if (!legs?.length || legs[0].mode === "capture") return;
    const slot = ship.inventory?.find(m => {
      const state = m.captureState;
      return m.type === "capture" && m.hp > 0 && !m.cargo && state?.originId === ship.id &&
        !state.binding?.startsWith("explicit:") && sameSite(state.flight) && state.extraction?.active &&
        state.extraction.bodyId === current.bodyId && !state.extraction.complete;
    });
    if (!slot || sameSite(group.moduleMissions?.[slot.id])) return;
    const { bodyId, excavation, coupling = 0 } = slot.captureState.extraction;
    const resumes = capturesAt(group, ship, bodyId);
    return { code: coupling > 0 ? "CAPTURE_PROGRESS_RESET" : "CAPTURE_TASK_PAUSED", blocking: false,
      mustSee: true, dropsCaptureEligibility: true, shipId: ship.id, moduleId: slot.id, bodyId,
      path: `groups[${groupIndex}].flight`, task: "cancelled", work: resumes ? "paused-until-new-task-active" : "paused-until-retasked",
      excavation, excavationStatus: "retained", coupling, couplingStatus: coupling > 0 ? "reset" : "none",
      message: `Switching to ${legs[0].mode} stops this module's capture work at ${bodyId} and its eligibility to contest unfinished excavation, even in capture geometry. Site excavation is retained.` +
        (coupling > 0 ? ` ${coupling.toFixed(1)} s of final coupling is reset.` : ""),
      recovery: `Omit flight to keep capture uninterrupted, or assign moduleMissions.${slot.id} {mode:"capture",bodyId:"${bodyId}"} and maintain capture geometry.` };
  }
  function captureFlightWarnings(own, command) {
    const warnings = [];
    if (command.reconfigure?.length) own = projectTopology(own, command);
    for (const [index, group] of (command.groups || []).entries()) {
      if (!group.flight) continue;
      for (const id of group.shipIds) {
        const ship = own.find(s => s.id === id);
        const warning = ship && captureFlightWarning(ship, group, index);
        if (!warning) continue;
        // The plot editor may keep the completed prefix before the live capture.
        // Validation resolves exact clock continuity after order normalization.
        const active = ship.flightProgress?.index;
        if (active && group.flight.legs?.[active]?.mode === "capture" &&
            ship.flight.legs?.slice(0, active + 1).every((leg, i) =>
              Object.entries(group.flight.legs[i]).every(([k, v]) => samePolicyFields(leg[k], v)))) continue;
        warnings.push(warning);
      }
    }
    return warnings;
  }
  function standingOrderSummary(ship, time = 0) {
    const flight = ship.flight?.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index ?? 0] ??
      (["complete", "completed"].includes(ship.flightProgress?.status) ? ship.flight.legs.at(-1) : null) : ship.flight;
    return { mode: ship.flight?.mode ?? "coast", activeMode: flight?.mode ?? "coast",
      progress: ship.flightProgress?.status ?? (flight?.mode === "coast" || !flight ? "idle-coasting" :
        flight.mode === "burn" && time >= flight.startedAt + flight.duration ? "complete-coasting" : "active"),
      layer: ship.layer ?? 0 };
  }
  function timedFlight(flight) {
    const mode = flight.mode;
    return (mode === "coast" || mode === "burn" || mode === "escape" || mode === "evasive") && !flight.until;
  }
  // Follow the normal completion path only. A timeout bounds a gate; it doesn't
  // predict success or activate an onFailure branch before the engine does.
  function remainingExecutableLegs(ship, time, includeElapsedTimedPrefix = false) {
    const flight = ship.flight, progress = ship.flightProgress, sequence = flight?.mode === "sequence";
    if (!flight || ship.alive === false || progress?.failure || progress?.goal?.failed ||
        ["failed", "complete", "completed", "complete-coasting", "invalid", "stale", "stalled",
          "waiting-for-navigation"].includes(progress?.status)) return [];
    const index = sequence ? progress?.index ?? 0 : 0, legs = sequence ? flight.legs || [] : [flight];
    const liveModule = type => !Array.isArray(ship.inventory) ||
      ship.inventory.some(m => m.type === type && m.hp > 0 && !m.payloadId);
    const powered = liveModule("drive"), result = [];
    const startedAt = sequence ? progress?.startedAt ?? flight.startedAt : flight.startedAt;
    if (Number.isFinite(time) && Number.isFinite(startedAt) && time < startedAt) return result;
    for (let i = index; i < legs.length; i++) {
      const leg = i === index ? progress?.breachTerminal ?? legs[i] : legs[i];
      if (!leg) break;
      const translates = ["translate", "crash-translate", "breach-intercept"].includes(leg.mode);
      if (translates && carriesCargo(ship)) break;
      if (!powered && leg.mode !== "capture" && leg.mode !== "coast" && !(leg.mode === "burn" && leg.power === 0) &&
          !(i === index && leg.mode === "rendezvous" && leg.shipId && ship.docking?.status === "dwelling") &&
          !(i === index && progress?.breachTerminal && leg._breachBallistic)) break;
      if (leg.mode === "capture" && (!liveModule("capture") || leg.bodyId && ship.captureTarget?.bodyId === leg.bodyId &&
          ship.captureTarget.status === "invalidated")) break;
      if (i === index && (leg.mode === "rendezvous" && leg.shipId && ship.docking?.status === "failed" ||
          translates && ship.translationFailure)) break;
      const timed = timedFlight(leg), bound = timed ? leg.duration : leg.timeout;
      const bounded = Number.isFinite(bound) && bound >= 0;
      if (i === index && bounded && (sequence || timed) && Number.isFinite(startedAt) && time >= startedAt + bound &&
          !(includeElapsedTimedPrefix && timed && i + 1 < legs.length)) break;
      result.push(leg);
      if (!bounded || leg.mode === "formation" && leg.maintainStation) break;
    }
    return result;
  }
  function sequenceInProgress(ship, time) {
    if (ship.flight?.mode !== "sequence") return false;
    // At a timed boundary the engine may not yet have published the next index.
    // The pending goal still constitutes a task, not a ballistic coast.
    const legs = remainingExecutableLegs(ship, time, true), first = legs[0];
    return !!first && (first.mode !== "coast" || first.until || Number.isFinite(first.duration));
  }
  function outboundCoastOrders(ship, time) {
    if (ship.alive === false || (ship.layer ?? 0) !== 0 || !(ship.x * ship.vx + ship.y * ship.vy > 0)) return false;
    const f = ship.flight || { mode: "coast" }, p = ship.flightProgress;
    const complete = ["complete", "completed"].includes(p?.status);
    const leg = f.mode === "sequence" ? complete ? f.legs?.at(-1) : f.legs?.[p?.index ?? 0] : f;
    if (sequenceInProgress(ship, time)) {
      // The index can still point at the burn at its exact end. A timed coast
      // tail stays ballistic through completion, but never assume a future turn.
      let index = p?.index ?? 0;
      if (leg.mode === "burn" && time === (p?.startedAt ?? f.startedAt) + leg.duration) index++;
      return index < f.legs.length && f.legs.slice(index).every(l => l.mode === "coast" && !l.until);
    }
    return !leg || leg.mode === "coast" ||
      leg.mode === "burn" && (leg.power === 0 || f.mode !== "sequence" && time >= leg.startedAt + leg.duration) ||
      p?.status === "failed" && ["sequence", "strike"].includes(f.mode) ||
      complete && f.mode === "sequence" && !["orbit", "rendezvous", "waypoint", "station"].includes(leg.mode) &&
        !(leg.mode === "formation" && leg.maintainStation);
  }
  function ballisticDeparture(ship, time, context) {
    const publicBodies = context?.bodies, rules = context?.rules;
    if (!Array.isArray(publicBodies) || !outboundCoastOrders(ship, time)) return false;
    try {
      // Production observations carry the same public Kepler catalogue as adjudication.
      const bodies = publicBodies.some(b => b.mu === undefined) ? publicBodies.map(b => ({ ...b, mu: b.mu ?? 0 })) : publicBodies;
      let physics = Celestial.createEphemeris(bodies);
      if (bodies.some(b => !b.parentId && (b.x || b.y || b.vx || b.vy))) {
        // Standalone snapshots can supply independent linear bodies instead of a Kepler catalogue.
        if (bodies.some(b => b.parentId || ![b.x, b.y, b.vx ?? 0, b.vy ?? 0].every(Number.isFinite))) return false;
        const byId = new Map(bodies.map(b => [b.id, b]));
        const pose = (id, t) => {
          const b = byId.get(id), vx = b.vx ?? 0, vy = b.vy ?? 0;
          return { x: b.x + vx * (t - time), y: b.y + vy * (t - time), vx, vy };
        };
        physics = { pose, gravity(state, t) {
          let x = 0, y = 0;
          for (const b of bodies) {
            const q = pose(b.id, t), dx = q.x - state.x, dy = q.y - state.y;
            const pull = b.mu / Math.max(b.radius, Math.hypot(dx, dy)) ** 3;
            x += dx * pull; y += dy * pull;
          }
          return { x, y };
        } };
      }
      return Kinematics.outboundCoast(bodies, physics, ship, time, rules?.outerRadius ?? 4000000,
        rules?.maxSpeed ?? Parameters.maxSpeed, 2048) === true;
    } catch (error) {
      if (error.code !== "INVALID_CATALOG" && error.code !== "INVALID_EPOCH") throw error;
      return false;
    }
  }
  function taskSummary(ship, time = 0, context) {
    const f = ship.flight || { mode: "coast" }, progress = ship.flightProgress;
    const complete = ["complete", "completed"].includes(progress?.status);
    const leg = f.mode === "sequence" ? complete ? f.legs?.at(-1) : f.legs?.[progress?.index ?? 0] : f;
    const failed = progress?.status === "failed";
    const maintains = ["orbit", "rendezvous", "waypoint", "station"].includes(leg?.mode) ||
      leg?.mode === "formation" && leg.maintainStation;
    const endedBurn = leg?.mode === "burn" && Number.isFinite(leg.startedAt ?? progress?.startedAt) &&
      time >= (leg.startedAt ?? progress.startedAt) + leg.duration;
    const live = (ship.inventory || []).filter(m => m.hp > 0);
    const assignedSystems = ["sensor", "laser", "deceiver"].some(type => live.some(m => m.type === type) &&
      [ship.systems?.[type], ...live.filter(m => m.type === type).map(m => m.mission)].some(s => s &&
        (s.groups?.some(g => g.mode !== "off" && g.schedule?.duty !== 0) ||
          s.schedule?.duty !== 0 && ["fixed", "track"].includes(s.mode) && (type === "sensor" ?
            s.targetId || s.width > 0 && s.width < 2 * Math.PI :
            type === "laser" ? s.enabled !== false && (s.targetId || s.targetIds?.length) :
              s.effect && s.effect !== "none" && (s.targetId || s.bodyId || s.signalTargetId && s.signalTargetId !== "self")))));
    const moduleTask = live.some(m => (m.mission || m.captureState?.flight)?.mode === "capture" && !m.cargo);
    const loaded = carriesCargo(ship) || context?.relic?.ownCargo?.some(c => live.some(m => m.id === c.moduleId && m.type === "capture"));
    const running = sequenceInProgress(ship, time);
    const idle = !running && (failed || !leg || leg.mode === "coast" || endedBurn ||
      (complete ? !maintains : f.mode === "sequence" || !remainingExecutableLegs(ship, time).length)) &&
      !moduleTask && !assignedSystems && !(loaded && ballisticDeparture(ship, time, context));
    const since = !idle ? null : failed ? progress?.failure?.time :
      endedBurn ? (leg.startedAt ?? progress.startedAt) + leg.duration :
        complete ? progress?.transitions?.at(-1)?.time : progress?.startedAt ?? f.startedAt;
    return { task: idle ? "idle-coast" : "active-mission", idleSince: Number.isFinite(since) ? since : null,
      idleSeconds: idle && Number.isFinite(since) ? Math.max(0, time - since) : null,
      capabilities: Object.fromEntries([...new Set(live.map(m => m.type))].sort().map(type =>
        [type, live.filter(m => m.type === type).length])) };
  }
  function deploymentPosition(ship, group, index, count, arrival) {
    const origin = arrival.origin || { x: 0, y: 0, vx: 0, vy: 0 }, placement = arrival.placement;
    if (!placement?.fixed) {
      const offset = ship.offset * (arrival.scale ?? [1, .25, .0625][arrival.layer ?? 0]);
      return { x: origin.x + arrival.radius * Math.cos(group.entryBearing) - offset * Math.sin(group.entryBearing),
        y: origin.y + arrival.radius * Math.sin(group.entryBearing) + offset * Math.cos(group.entryBearing),
        vx: origin.vx + group.speed * Math.cos(group.heading), vy: origin.vy + group.speed * Math.sin(group.heading) };
    }
    const defender = placement.role === "defender";
    const orbitSpeed = radius => placement.mu === undefined ?
      arrival.speed * Math.sqrt(arrival.radius / radius) : Math.sqrt(placement.mu / radius);
    if (placement.phase && ship.placement) {
      const { radiusKm, bearing, mode } = ship.placement;
      const speed = mode === "stationary" ? 0 : orbitSpeed(radiusKm);
      const heading = bearing + (mode === "retrograde" ? -Math.PI / 2 : Math.PI / 2);
      return { x: origin.x + radiusKm * Math.cos(bearing), y: origin.y + radiusKm * Math.sin(bearing),
        vx: origin.vx + speed * Math.cos(heading), vy: origin.vy + speed * Math.sin(heading) };
    }
    const capacity = Math.floor(2 * Math.PI * arrival.radius / 10), rings = defender ? Math.ceil(count / capacity) : 1;
    const ring = defender ? Math.floor(index / capacity) : 0;
    const members = defender ? Math.min(capacity, count - ring * capacity) : count, slot = defender ? index % capacity : index;
    const radius = arrival.radius + (ring - (rings - 1) / 2) * 5;
    const phase = defender && !placement.phase ? arrival.bearing : group.entryBearing;
    const angle = (placement.phase && Math.abs(phase) > Math.PI ? Math.atan2(Math.sin(phase), Math.cos(phase)) : phase) +
      (slot - (members - 1) / 2) * placement.formationSpacing / radius;
    const speed = defender ? orbitSpeed(radius) : arrival.speed;
    const heading = angle + (defender ? Math.PI / 2 : Math.PI);
    return { x: origin.x + radius * Math.cos(angle), y: origin.y + radius * Math.sin(angle),
      vx: origin.vx + speed * Math.cos(heading), vy: origin.vy + speed * Math.sin(heading) };
  }
  function deploymentPositions(plan, arrival) {
    const groups = new Map((plan.arrivalGroups || []).map(group => [group.id, group]));
    const single = { entryBearing: plan.bearing, heading: plan.heading, speed: plan.speed };
    const slots = deploymentSlots(plan.ships, arrival);
    return plan.ships.map((ship, index) => {
      return { ...ship, layer: arrival.layer,
        ...deploymentPosition(ship, groups.get(ship.arrivalGroup) || single, slots?.[index].index ?? index,
          slots?.[index].size ?? plan.ships.length, arrival) };
    });
  }
  function deploymentSlots(ships, arrival) {
    if (!arrival.placement?.phase) return null;
    const counts = new Map();
    const slots = ships.map(ship => {
      const group = ship?.arrivalGroup;
      const index = counts.get(group) ?? 0;
      counts.set(group, index + 1);
      return { index, group };
    });
    for (const slot of slots) slot.size = counts.get(slot.group);
    return slots;
  }
  function defenderPlacementIssue(arrival, bodies, pose, radiusKm) {
    const { radiusKm: max, clearanceKm } = arrival.placement;
    if (radiusKm < 0 || radiusKm > max)
      return { code: "ARRIVAL_PLACEMENT_RADIUS", field: "radiusKm", actual: radiusKm, min: 0, max,
        message: `Placement must be within ${max} km of the moon centre.`,
        recovery: "Decrease radiusKm, or omit placement to use the group ring." };
    for (const body of bodies) {
      const actual = Math.hypot(pose.x - body.x, pose.y - body.y) - body.radius;
      if (actual < clearanceKm - 1e-9)
        return { code: "ARRIVAL_PLACEMENT_BODY", field: "radiusKm", bodyId: body.id, actual, min: clearanceKm,
          message: `Placement must clear ${body.name || body.id} by at least ${clearanceKm} km.`,
          recovery: "Move outside the body's surface plus clearance, or return to the ring." };
    }
    return null;
  }
  function formedRadialIssue(arrival, layerScale, lead, slot) {
    const origin = arrival.origin || { x: 0, y: 0 }, placement = arrival.placement;
    const radius = p => Math.hypot(p.x - origin.x, p.y - origin.y);
    const nominal = placement?.role === "defender" ? radius(lead) : arrival.radius;
    const depth = placement?.formedHalfDepth ?? 100000 * layerScale;
    const min = Math.max(nominal - depth, placement?.formedMinRadius ?? 0),
      max = Math.min(nominal + depth, placement?.radiusKm ?? Infinity);
    const actual = radius(slot);
    if (actual >= min - 1e-9 && actual <= max + 1e-9 && actual >= (placement?.formedMinRadius ?? 0)) return null;
    const radialExcessKm = actual - (actual < min ? min : max);
    const km = value => Number(value.toFixed(2));
    const shift = Math.max(.01, Math.ceil(Math.abs(radialExcessKm) * 100 - 1e-7) / 100);
    return { code: "ARRIVAL_FORMED_SLOT", field: "radiusKm", slot: slot.member, actual, min, max, radialExcessKm,
      message: `${slot.member}: radius ${km(actual)} km; allowed ${km(min)}–${km(max)} km.`,
      recovery: `Move the slot at least ${shift} km ${radialExcessKm < 0 ? "outward" : "inward"} radially, or choose offsets that fit.` };
  }
  // Angular union, not a probability of enemy presence or a forecast of shots.
  function friendlySectorWarnings(ships, sector = null, reachKm = 2000) {
    const own = ships.filter(s => s.alive !== false && (!s.inventory || s.inventory.some(m => m.hp > 0)) &&
      [s.x, s.y].every(Number.isFinite));
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    return own.flatMap(ship => {
      const live = (ship.inventory || []).filter(m => m.hp > 0);
      if (!(ship.modules?.laser > 0 || live.some(m => m.type === "laser"))) return [];
      const half = sector?.halfWidth ?? Math.PI, centre = sector?.centre ?? 0, intervals = [], blockers = [];
      let separation = 0;
      for (const friend of own) {
        if (friend.id === ship.id || friend.layer !== ship.layer) continue;
        const dx = friend.x - ship.x, dy = friend.y - ship.y, distance = Math.hypot(dx, dy);
        if (!(distance > 0) || distance > reachKm) continue;
        // Same conservative five-second own-navigation acceleration margin as the targeted lane advisory.
        const modules = friend.modules || Object.fromEntries([...new Set((friend.inventory || []).map(m => m.type))]
          .map(type => [type, (friend.inventory || []).filter(m => m.type === type && m.hp > 0).length]));
        const acceleration = friend.acceleration ?? (Object.values(modules).reduce((a, n) => a + n, 0) ?
          Physics.driveForceLimit(modules.drive || 0) / Object.values(modules).reduce((a, n) => a + n, 0) : 0);
        const clearance = (friend.radius ?? Parameters.assumedTargetRadius) +
          3 * Math.hypot(Parameters.beamWaist, Parameters.beamDivergence * distance) + .5 * acceleration * 25;
        const width = Math.asin(Math.min(1, clearance / distance)), bearing = wrap(Math.atan2(dy, dx) - centre);
        let intersects = false;
        for (const shift of [-2 * Math.PI, 0, 2 * Math.PI]) {
          const a = Math.max(-half, bearing + shift - width), b = Math.min(half, bearing + shift + width);
          if (b > a) { intervals.push([a, b]); intersects = true; }
        }
        if (intersects) { blockers.push(friend.id); separation = Math.max(separation, clearance + 1); }
      }
      intervals.sort((a, b) => a[0] - b[0]);
      let covered = 0, end = -Infinity;
      for (const [a, b] of intervals) { covered += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); }
      const fraction = Math.min(1, covered / (2 * half));
      if (fraction < .25) return [];
      const suggestedLateralSpacingKm = Math.ceil(separation);
      return [{ code: "FRIENDLY_THREAT_SECTOR_OBSTRUCTION", blocking: false, shipId: ship.id,
        blockedFraction: +fraction.toFixed(2), blockerIds: blockers.slice(0, 4), omittedBlockers: Math.max(0, blockers.length - 4),
        sector: sector ? "public-attacker-approach" : "all-directions", suggestedLateralSpacingKm,
        message: `${ship.id}: own hulls obstruct about ${Math.round(fraction * 100)}% of ${sector ? "the public approach sector" : "directions"}; advisory, not a target solution.`,
        recovery: `Preview at least ${suggestedLateralSpacingKm} km lateral clearance from the firing lane. For fixed scenario spawns, separate with flight orders after deployment.`,
        basis: "Current own geometry; five-second conservative navigation margin. No enemy position or occupancy used." }];
    });
  }
  function dockReady(source, target) {
    return source.alive !== false && target.alive !== false && (source.layer ?? 0) === (target.layer ?? 0) &&
      !!source.localFleet?.members?.some(row => row.shipId === target.id && row.ready);
  }
  function resolveOwnHull(own, id, { side, receiver, allowSelf = !!receiver, sameLayer = false,
    stagedIds, friendly, physical = false } = {}) {
    const targetId = allowSelf && id === "self" ? receiver?.id : id;
    const eligible = s => s.id === targetId && (side === undefined || s.side === side) &&
      s.alive !== false && !s.ended && (!physical || s.inventory?.length);
    const ship = own instanceof Set ? (own.has(targetId) || stagedIds?.has(targetId) ? { id: targetId } : null) :
      own?.find(eligible) ?? (friendly && !friendly.ended && friendly.alive !== false ? friendly : null);
    if (!ship || !allowSelf && targetId === receiver?.id) return { id: targetId, ship: null, reason: "unavailable" };
    if (sameLayer && (receiver?.layer ?? 0) !== (ship.layer ?? 0)) return { id: targetId, ship: null, reason: "layer" };
    return { id: targetId, ship, reason: null };
  }
  function resolveOwnModule(inventory, id, { accepts = () => true, live = false, excludePayload = false } = {}) {
    const eligible = m => accepts(m.type) && (!live || m.hp === undefined || m.hp > 0) && (!excludePayload || !m.payloadId);
    const modules = inventory instanceof Map ? [...inventory].map(([id, type]) => ({ id, type })) : inventory || [];
    return { module: modules.find(m => m.id === id && eligible(m)) ?? null, alternatives: () => modules.filter(eligible).map(m => m.id) };
  }
  // Inventory/task projection only. Coupling, IDs and physical geometry remain engine validation's job.
  function projectTopology(own, command = {}, projectAuthority = null, { assumeDocked = false } = {}) {
    command ??= {};
    const ships = own.map(ship => ({ ...ship, inventory: ship.inventory?.slice(),
      systems: { ...ship.systems } }));
    const used = new Set(ships.map(ship => ship.id));
    const revokeConsent = ship => {
      const strip = leg => { const { impactBodyId, ...rest } = leg; return rest; };
      if (ship.flight?.mode === "sequence" && ship.flight.legs.some(leg => leg.impactBodyId !== undefined))
        ship.flight = { ...ship.flight, legs: ship.flight.legs.map(strip) };
      else if (ship.flight?.impactBodyId !== undefined) ship.flight = strip(ship.flight);
    };
    const tasks = ship => Object.fromEntries(["sensor", "deceiver"].map(type => [type,
      ship.systems?.[type]?.groups || (type === "sensor" ? ship.effectiveSensors : null) ||
      [{ ...ship.systems?.[type], id: `${ship.id}-${type}`, moduleIds: (ship.inventory || []).filter(m => m.type === type).map(m => m.id) }]]));
    const setTasks = (ship, settings) => {
      const owned = new Set(ship.inventory.map(m => m.id));
      for (const type of ["sensor", "deceiver"]) {
        const groups = settings[type].map(g => ({ ...g, moduleIds: (g.moduleIds || []).filter(id => owned.has(id)) })).filter(g => g.moduleIds.length);
        ship.systems[type] = { ...ship.systems[type], groups };
        if (type === "sensor") ship.effectiveSensors = groups;
      }
      ship.alive = ship.inventory.some(m => m.hp > 0);
      ship.cargoCapacity = ship.inventory.filter(m => m.type === "capture" && m.hp > 0).length;
      ship.cargoCount = ship.inventory.filter(m => m.cargo).length;
      ship.carryingRelic = ship.cargoCount > 0;
    };
    for (const op of command.reconfigure || []) {
      const { ship: source } = resolveOwnHull(ships, op.shipId);
      if (!source?.inventory) continue;
      const incoming = tasks(source);
      if (op.kind === "separate") {
        revokeConsent(source);
        let id = op.childId, n = 1;
        if (!id) { do { id = `${source.side || source.id.split("-")[0]}-detached-${n++}`; } while (used.has(id)); }
        used.add(id);
        const child = { ...source, id, systems: { ...source.systems }, flight: { mode: "coast" }, flightProgress: undefined,
          inventory: source.inventory.filter(module => op.moduleIds.includes(module.id)) };
        delete child.systems.surfaceAvoidance;
        delete child.captain; delete child.captainReview; delete child.localFleet; delete child.docking;
        child.captain = { program: { ...CaptainSchema.standingOrders(),
          authoritySource: "split-default" }, topologyAuthority: { source: "split-default", splitFrom: source.id,
          inheritedFlightPermission: false, removedModes: [], removedSystems: [], removedEntries: [] } };
        const available = source.officerRouting?.available ?? null;
        child.officerRouting = { ...CaptainSchema.programRouting(child.captain.program, available), available,
          availabilityBasis: source.officerRouting?.availabilityBasis ?? "unknown" };
        ships.push(child);
        source.inventory = source.inventory.filter(module => !op.moduleIds.includes(module.id));
        setTasks(source, incoming); setTasks(child, incoming);
        if (source.captain?.program && projectAuthority) {
          const projected = projectAuthority(source.captain.program, source);
          if (projected.changed) source.captain = { ...source.captain, topologyAuthority: {
            source: "topology-inherited", removedModes: projected.removedModes, removedSystems: projected.removedSystems,
            removedEntries: projected.removedEntries } };
        }
      } else if (op.kind === "cancel-dock") delete source.docking;
      else if (op.kind === "dock") {
        const { ship: target } = resolveOwnHull(ships, op.targetId);
        if (!target?.inventory) continue;
        if (!assumeDocked && !dockReady(source, target)) {
          source.docking = { targetId: target.id, status: "rendezvous", dwell: 0,
            ...(op.moduleIds ? { moduleIds: op.moduleIds.slice() } : {}) };
          continue;
        }
        revokeConsent(source); revokeConsent(target);
        const moduleIds = op.moduleIds ?? source.inventory.map(m => m.id);
        const settings = tasks(target);
        for (const type of ["sensor", "deceiver"]) {
          settings[type] = settings[type].slice();
          for (const g of incoming[type]) {
            const movedIds = (g.moduleIds || []).filter(id => moduleIds.includes(id));
            if (!movedIds.length) continue;
            let id = g.id, n = 1;
            while (settings[type].some(q => q.id === id)) id = `${g.id}-joined-${n++}`;
            settings[type].push({ ...g, id, moduleIds: movedIds });
          }
        }
        target.inventory.push(...source.inventory.filter(module => moduleIds.includes(module.id)));
        source.inventory = source.inventory.filter(module => !moduleIds.includes(module.id));
        delete source.docking;
        if (!source.inventory.length) source.assemblyTargetId = source.mergedInto = target.id;
        setTasks(source, incoming); setTasks(target, settings);
        for (const member of [source, target]) if (member.captain?.program && projectAuthority) {
          const projected = projectAuthority(member.captain.program, member);
          if (projected.changed) member.captain = { ...member.captain, topologyAuthority: {
            source: "topology-inherited", removedModes: projected.removedModes, removedSystems: projected.removedSystems,
            removedEntries: projected.removedEntries } };
        }
      }
    }
    return ships;
  }
  // Hold entries are hull IDs or {shipIds,purpose,reviewAfterSeconds?|untilTurn?}; the canonical
  // command keeps string hold IDs plus holdPurposes so ID consumers stay unchanged.
  function holdIds(command, { unique = true } = {}) {
    const listed = (Array.isArray(command?.hold) ? command.hold : []).flatMap(entry => typeof entry === "string" ? [entry] :
      Array.isArray(entry?.shipIds) ? entry.shipIds : []);
    return unique ? [...new Set(listed)] : listed;
  }
  function holdPurposeEntry(entry) {
    return { shipIds: [...entry.shipIds], purpose: entry.purpose,
      ...(entry.reviewAfterSeconds !== undefined ? { reviewAfterSeconds: entry.reviewAfterSeconds } : {}),
      ...(entry.untilTurn !== undefined ? { untilTurn: entry.untilTurn } : {}) };
  }
  function normalizeHold(command) {
    if (!command || typeof command !== "object" || !Array.isArray(command.hold) ||
      command.hold.every(entry => typeof entry === "string")) return command;
    const stated = command.hold.filter(entry => entry && typeof entry === "object" && !Array.isArray(entry));
    return { ...command, hold: holdIds(command, { unique: false }),
      holdPurposes: [...(Array.isArray(command.holdPurposes) ? command.holdPurposes : []), ...stated.map(holdPurposeEntry)] };
  }
  function patternParticipantConflict(before, after, shipIds, { fleetBrief = false, patternInstances = [] } = {}) {
    const ids = new Set(shipIds);
    const operations = command => (command.reconfigure || []).filter(op =>
      ids.has(op.shipId) || ids.has(op.targetId) || ids.has(op.childId));
    if (!samePolicyFields(operations(before), operations(after))) return true;
    if (patternInstances.length) {
      const instanceIds = new Set(patternInstances.filter(row =>
        ids.has(row.leadId) || row.slots.some(slot => ids.has(slot.shipId))).map(row => row.id));
      for (const key of ["patternDirectives", "patternRecalls"]) {
        const relevant = command => (command[key] || []).filter(row => instanceIds.has(row.instanceId));
        if (!samePolicyFields(relevant(before), relevant(after))) return true;
      }
    }
    before = normalizeCaptainBriefings(normalizeHold(before));
    after = normalizeCaptainBriefings(normalizeHold(after));
    const rows = (command, key, id) => (command[key] || []).flatMap(({ shipIds, ...patch }) =>
      shipIds.includes(id) ? [patch] : []);
    const count = (command, key, id) => (command[key] || []).filter(shipId => shipId === id).length;
    for (const id of ids) {
      const prior = rows(before, "groups", id), next = rows(after, "groups", id);
      let continued = count(after, "continue", id);
      // Seal-time briefAll only fills a missing brief and may replace a continue acknowledgement.
      if (fleetBrief && next.length === 1 && prior.length <= 1 && prior[0]?.briefing === undefined) {
        const { briefing, ...patch } = next[0];
        if (typeof briefing === "string" && briefing.trim()) {
          if (prior.length) next[0] = patch;
          else if (!Object.keys(patch).length) {
            next.pop();
            if (!continued) continued = count(before, "continue", id);
          }
        }
      }
      if (!samePolicyFields(prior, next) || continued !== count(before, "continue", id) ||
          count(before, "hold", id) !== count(after, "hold", id) ||
          !samePolicyFields(rows(before, "holdPurposes", id), rows(after, "holdPurposes", id))) return true;
    }
    return false;
  }
  function pruneHoldPurposes(command, removed) {
    if (!command.holdPurposes) return;
    command.holdPurposes = command.holdPurposes.map(entry => ({ ...entry, shipIds: entry.shipIds.filter(id => !removed.has(id)) }))
      .filter(entry => entry.shipIds.length);
    if (!command.holdPurposes.length) delete command.holdPurposes;
  }
  function withoutHeld(entries, removed) {
    return entries.flatMap(entry => typeof entry === "string" ? removed.has(entry) ? [] : [entry] : (() => {
      const shipIds = (entry.shipIds || []).filter(id => !removed.has(id));
      return shipIds.length ? [{ ...entry, shipIds }] : [];
    })());
  }
  function orderCoverage(own, command = {}, time = 0, patternShipIds = [], context) {
    command ??= {};
    const ships = projectTopology(own, command);
    const addressed = new Set([...patternShipIds, ...(command.continue || []), ...holdIds(command), ...(command.groups || [])
      .filter(hasOrder).flatMap(group => group.shipIds)]);
    const commandable = ships.filter(ship => ship.alive !== false &&
      (!ship.inventory || ship.inventory.some(module => module.hp > 0)));
    const summary = ship => ({ shipId: ship.id, ...standingOrderSummary(ship, time), ...taskSummary(ship, time, context) });
    const continued = commandable.filter(ship => command.continue?.includes(ship.id) && !patternShipIds.includes(ship.id)).map(summary);
    return { total: commandable.length, addressed: commandable.filter(ship => addressed.has(ship.id)).length,
      unaddressed: commandable.filter(ship => !addressed.has(ship.id)).map(summary),
      idle: commandable.map(summary).filter(ship => ship.task === "idle-coast"),
      idleContinued: continued.filter(ship => ship.task === "idle-coast"),
      activeContinued: continued.filter(ship => ship.task === "active-mission"),
      held: commandable.filter(ship => holdIds(command).includes(ship.id) && !patternShipIds.includes(ship.id)).map(summary),
      ...(command.reconfigure?.length ? { postReconfiguration: {
        basis: "Proposed ordered inventory/task projection; coupling and geometry rechecked by validation/seal.",
        hulls: ships.filter(ship => (command.reconfigure || []).some(op => [op.shipId, op.targetId, op.childId].includes(ship.id)) ||
          !own.some(s => s.id === ship.id)).map(ship => ({ shipId: ship.id, commandable: commandable.includes(ship),
          liveModules: (ship.inventory || []).filter(m => m.hp > 0).length,
          capabilities: taskSummary(ship, time).capabilities })),
        invalidAddresses: [...addressed].filter(id => !commandable.some(s => s.id === id)),
        recovery: "Remove acknowledgements/patches for emptied hulls from the draft input (reset and recreate if needed); preserve the transfer and address each surviving recipient/child."
      } } : {}) };
  }
  function idleWarnings(coverage) {
    return coverage.idleContinued.length ? [{ code: "IDLE_CONTINUE", blocking: false,
      shipIds: coverage.idleContinued.map(row => row.shipId), ships: coverage.idleContinued,
      message: `${coverage.idleContinued.length} continued hulls have no active task.`,
      recovery: "Review formation, escort, intercept, orbit or sensor tasking. To keep a reserve, add its purpose and reviewAfterSeconds or untilTurn to the hold. Hold changes no orders or clocks.",
      correctiveCall: { tool: "draft_edit", hold: coverage.idleContinued.map(row => row.shipId) } }] : [];
  }
  function wireSchema(definition, { compactRefs = false } = {}) {
    const counts = new Map(), seen = new Set(), labels = new Map([
      [flight, "flight"], [delegatedFlight, "delegatedFlight"], [leg, "flightLeg"], [systems, "systemsPatch"], [doctrine, "captainDoctrine"],
      [captain, "captainProgram"], [authority, "captainAuthority"], [point, "positionVelocity"],
      [schedule, "dutySchedule"], [watch, "captainWatch"], [scopedOrders, "scopedOrders"],
      ...Object.entries(settings).map(([name, schema]) => [schema, `${name}Mission`])]);
    const maps = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"]);
    const lists = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
    const singles = new Set(["items", "additionalItems", "additionalProperties", "unevaluatedItems",
      "unevaluatedProperties", "contains", "not", "if", "then", "else", "propertyNames", "contentSchema"]);
    function children(s, schema, data) {
      return Object.fromEntries(Object.entries(s).map(([key, value]) => {
        if (maps.has(key) && value && typeof value === "object" && !Array.isArray(value))
          return [key, Object.fromEntries(Object.entries(value).map(([name, child]) =>
            [name, Array.isArray(child) ? data(child) : schema(child)]))];
        if ((lists.has(key) || key === "items") && Array.isArray(value))
          return [key, value.map(schema)];
        return [key, singles.has(key) ? schema(value) : data(value)];
      }));
    }
    function count(s, label = "schema") {
      if (!s || typeof s !== "object" || Array.isArray(s)) return;
      counts.set(s, (counts.get(s) || 0) + 1);
      if (seen.has(s)) return;
      if (!labels.has(s)) labels.set(s, label);
      seen.add(s);
      for (const [key, value] of Object.entries(s)) {
        if (maps.has(key) && value && !Array.isArray(value))
          for (const [name, child] of Object.entries(value)) count(child, `${name}Schema`);
        else if (lists.has(key) && Array.isArray(value)) value.forEach((v, i) => count(v, `${label}Variant${i + 1}`));
        else if (singles.has(key)) count(value, key === "items" ? `${label}Item` : `${label}${key}`);
      }
    }
    count(definition);
    const names = new Map(), defs = {};
    let nextName = 1;
    function data(s) {
      if (!s || typeof s !== "object") return s;
      return Array.isArray(s) ? s.map(data) : Object.fromEntries(Object.entries(s).map(([k, v]) => [k, data(v)]));
    }
    function copy(s, top = false) {
      if (!s || typeof s !== "object") return s;
      if (Array.isArray(s)) return data(s);
      const count = counts.get(s);
      if (!top && count > 1 && (compactRefs ?
        (count - 1) * JSON.stringify(s).length > count * 24 + 8 : JSON.stringify(s).length > 100)) {
        if (!names.has(s)) {
          let name;
          const base = compactRefs ? `d${(nextName++).toString(36)}` :
            (labels.get(s) || "schema").replace(/[^a-zA-Z0-9_]/g, "") || "schema";
          name = base;
          while (Object.hasOwn(definition.$defs || {}, name) || Object.hasOwn(defs, name)) name = `${base}${nextName++}`;
          names.set(s, name); defs[name] = copy(s, true);
        }
        return { $ref: `#/$defs/${names.get(s)}` };
      }
      return children(s, v => copy(v), data);
    }
    const result = copy(definition, true);
    return Object.keys(defs).length ? { ...result, $defs: { ...result.$defs, ...defs } } : result;
  }
  const concession = object({ phase: enumeration(["deployment", "planning"]), turn: { type: "integer", minimum: 0 } }, ["phase", "turn"]);
  const routeTarget = { type: "string", description: "Public body ID for inspect kind:flight facet:routes with an own ship id. Read-only geometric cruise estimates; never issues or validates orders." };
  function standaloneStrikeTerrain(issue) {
    return issue?.code === "STRIKE_TERMINATED" && issue.terminalReason === "terrain-unsafe" && issue.legIndex === null;
  }
  function standaloneStrikeImpactDiagnostics(issue, startEpoch) {
    if (Object.hasOwn(issue, "forecastEndEpochSeconds")) return issue;
    const end = Number.isFinite(issue.time) ? issue.time : Number.isFinite(issue.predictedTime) ? issue.predictedTime : null;
    const start = Number.isFinite(issue.startEpoch) ? issue.startEpoch : Number.isFinite(startEpoch) ? startEpoch : null;
    const elapsed = end !== null && start !== null ? end - start : null;
    const message = issue.message || `The projected strike trajectory intersects ${issue.bodyId || "an unidentified public body"}.`;
    return { ...issue, startEpoch: start, forecastEndEpochSeconds: end, forecastElapsedSeconds: elapsed,
      message: `${message} Forecast impact: ${end === null ? "epoch unknown" : `t=${+end.toFixed(2)} s`}` +
        ` (${elapsed === null ? "elapsed unknown" : `+${+elapsed.toFixed(2)} s from forecast start`}).`,
      recovery: "Review standing flight or preview a different route around the public body before revalidating. Other approaches are untested." };
  }
  function forecastDiagnostics(issue, startEpoch) {
    if (standaloneStrikeTerrain(issue)) {
      if (Object.hasOwn(issue, "forecastEndEpochSeconds")) return issue;
      const end = Number.isFinite(issue.time) ? issue.time : null;
      const start = Number.isFinite(startEpoch) ? startEpoch : null;
      const elapsed = end !== null && start !== null ? end - start : null;
      return { ...issue, category: "guidance-forecast", startEpoch: start, forecastEndEpochSeconds: end,
        forecastElapsedSeconds: elapsed,
        message: `Standalone strike forecast stopped at the terrain check${issue.bodyId ? ` for public body ${issue.bodyId}` : ""}` +
          `${end !== null ? ` at t=${+end.toFixed(2)} s` : ""}${elapsed !== null ? ` (+${+elapsed.toFixed(2)} s from this boundary)` : ""}.`,
        recovery: "A shorter horizon can stop the attempt before this check; it does not clear the geometry. " +
          "Preview the failed approach, then revise the route or select another delivered target and revalidate." };
    }
    if (issue && /PREDICTED_GOAL_TIMEOUT|GOAL_TIMEOUT|GUIDANCE_NOT_CONVERGED/.test(issue.code || "")) issue = {
      ...issue, category: "guidance-forecast", field: "timeout",
      actual: issue.limits?.elapsed ?? null, max: issue.limits?.timeout ?? issue.forecastHorizon ?? null,
    };
    if (!issue || !/PREDICTED_GOAL_TIMEOUT|GOAL_TIMEOUT|GUIDANCE_NOT_CONVERGED/.test(issue.code || "")) return issue;
    if (Object.hasOwn(issue, "forecastEndEpochSeconds")) return issue;
    const { time, reached, ...fields } = issue;
    return { ...fields, startEpoch: Number.isFinite(startEpoch) ? startEpoch : null,
      forecastEndEpochSeconds: Number.isFinite(time) ? time : null,
      forecastElapsedSeconds: Number.isFinite(time) && Number.isFinite(startEpoch) ? time - startEpoch : null,
      legElapsedSeconds: issue.limits?.elapsed ?? null, legTimeoutSeconds: issue.limits?.timeout ?? null,
      legStartEpoch: Number.isFinite(time) && Number.isFinite(issue.limits?.elapsed) ? time - issue.limits.elapsed : null,
      goalReached: reached === true, estimatedCompletionEpoch: reached === true && Number.isFinite(time) ? time : null,
      clockMeaning: reached === true ? "Absolute simulation epoch." : "Forecast stopped without reaching the goal. This is not an ETA or a minimum passing timeout.",
      recovery: issue.recovery || "Inspect flight facet:routes for this ship/body; edit route/settings or timeout, validate_draft, then preview_draft. Other trajectories remain untested." };
  }
  function forecastResult(result, startEpoch) {
    if (!result || typeof result !== "object") return result;
    const start = result.start ?? startEpoch;
    return { ...result,
      ...(result.issues ? { issues: result.issues.map(i => forecastDiagnostics(i, start)) } : {}),
      ...(result.paths ? { paths: result.paths.map(p => ({ ...p, ...(p.failure ? { failure: forecastDiagnostics(p.failure, start) } : {}) })) } : {}),
      ...(result.alternatives ? { alternatives: result.alternatives.map(a => ({ ...a,
        ...(a.error ? { error: forecastResult(a.error, start) } : { forecast: forecastResult(a.forecast, start) }) })) } : {}) };
  }
  // Per-hull order ownership: who holds each system now (after the drafted group), what each standing response
  // would override or preserve, and conflicts (responses disagreeing on a field; a response replacing module overrides).
  const ownershipSystems = ["shield", "laser", "sensor", "deceiver"];
  function ownerLabel(o) {
    if (!o) return "commander";
    if (o.kind === "preset" && o.source) return `${o.source}/${o.id}`;
    return `${o.kind}${o.id ? ":" + o.id : ""}`;
  }
  function moduleSettings(ship, m, patch = null) {
    const hull = mergeMission(ship.systems?.[m.type] || {}, patch?.systems?.[m.type] || {});
    if (["sensor", "deceiver"].includes(m.type)) {
      let settings = hull.groups?.find(g => g.moduleIds?.includes(m.id)) || hull.groups?.find(g => !g.moduleIds) || hull;
      const exact = patch?.moduleMissions?.[m.id];
      if (exact !== undefined) settings = exact === null ? hull : mergeMission(settings, normalizeModuleTask(exact));
      return Object.fromEntries(Object.entries(settings).filter(([k]) =>
        !["id", "name", "moduleIds", "groups", "excludeFromFusion"].includes(k)));
    }
    if (overrideModule(m.type)) return { ...patchModuleMission(m, m.mission, patch, hull) };
    return { ...(patch?.moduleMissions?.[m.id] !== undefined ? patch.moduleMissions[m.id] : m.mission || hull) };
  }
  function moduleOwner(ship, m, field, patch, time = null) {
    const hullPatch = patch?.systems?.[m.type];
    const groupsWritten = Object.hasOwn(hullPatch || {}, "groups");
    const groups = groupsWritten ? hullPatch.groups : ship.systems?.[m.type]?.groups;
    const grouped = ["sensor", "deceiver"].includes(m.type) && groups?.some(g => g.moduleIds?.includes(m.id));
    if (grouped) {
      if (groupsWritten || Object.hasOwn(hullPatch || {}, field) || patch?.moduleMissions?.[m.id] === null ||
          Object.hasOwn(patch?.moduleMissions?.[m.id] || {}, field))
        return { kind: "commander", status: "staged-not-installed", at: time };
      const groupOwner = m.missionOwners?.groups || ship.systemOwners?.[m.type]?.groups;
      const fieldOwner = m.missionOwners?.[field];
      return fieldOwner && (!groupOwner || (fieldOwner.at ?? -Infinity) >= (groupOwner.at ?? -Infinity)) ?
        fieldOwner : groupOwner || { kind: "commander" };
    }
    const draft = Object.hasOwn(patch?.moduleMissions?.[m.id] || {}, field) ||
      groupsWritten || Object.hasOwn(hullPatch || {}, field) ||
      patch?.resetModuleMissions?.includes(m.type) || patch?.moduleMissions?.[m.id] === null;
    return draft ? { kind: "commander", status: "staged-not-installed", at: time } :
      m.missionOwners?.[field] || (grouped ? ship.systemOwners?.[m.type]?.groups : null) ||
      ship.systemOwners?.[m.type]?.[field] || { kind: "commander" };
  }
  function shieldScheduleDiagnostics(ship, patch = null, program = null) {
    const live = (ship.inventory || []).filter(m => m.type === "shield" && m.hp > 0);
    const rows = [], meaning = strategy => strategy === "sync-open" ?
      "sync-open follows own laser pulses; period/duty/phase do not govern shield openings." :
      "steady holds the enabled shield up; period/duty/phase do not govern openings.";
    for (const m of live) {
      const authored = patch?.moduleMissions?.[m.id]?.schedule ?? patch?.systems?.shield?.schedule;
      const effective = moduleSettings(ship, m, patch);
      if (authored && ["steady", "sync-open"].includes(effective.strategy)) rows.push({
        code: "SHIELD_SCHEDULE_INACTIVE", shipId: ship.id, moduleId: m.id, path: "systems.shield.schedule",
        severity: "information", authored, effectiveStrategy: effective.strategy,
        owner: moduleOwner(ship, m, "strategy", patch), message: meaning(effective.strategy),
        recovery: "Choose strategy:'cycle' for period/duty/phase control, or omit the unused schedule." });
    }
    const before = live.map(m => moduleSettings(ship, m).schedule?.phase), after = live.map(m => moduleSettings(ship, m, patch).schedule?.phase);
    if (live.length > 1 && new Set(before.filter(Number.isFinite)).size > 1 &&
        after.every(Number.isFinite) && new Set(after).size === 1) rows.push({
      code: "SHIELD_PHASES_SYNCHRONIZED", shipId: ship.id, path: "systems.shield.schedule", mustSee: true,
      moduleIds: live.map(m => m.id), beforePhases: before, afterPhase: after[0],
      message: "This edit replaces distinct shield phases with one common phase.",
      recovery: "Keep the individual schedules, or set strategy:'cycle', stagger:true with one hull schedule. Do not combine stagger with individual strategy/schedule writes." });
    for (const r of program?.responses || []) {
      const shield = r.orders?.systems?.shield;
      if (!["steady", "sync-open"].includes(shield?.strategy) ||
          !live.some(m => moduleSettings(ship, m, patch).strategy === "cycle")) continue;
      rows.push({ code: "CAPTAIN_SHIELD_CYCLE_SUSPENDED", shipId: ship.id, responseId: r.id,
        path: "captain.responses", message: `${r.id}: ${meaning(shield.strategy)} Individual cycle phases remain stored but inactive while this response owns strategy.`,
        recovery: "Keep cycle strategy in the response to preserve cycling, or accept the conditional override and inspect its restoration gates." });
    }
    return rows;
  }
  function settingEffects(ship, m, patch = null) {
    const directive = ship.captain?.fleetDirective;
    const authored = mergeMission(directive?.systems?.[m.type] || ship.systems?.[m.type] || {},
      patch?.systems?.[m.type] || {});
    const settings = moduleSettings(ship, m, patch), rows = [];
    for (const [field, value] of Object.entries(authored)) {
      if (["groups", "id", "name", "moduleIds"].includes(field)) continue;
      let effective = settings[field], owner = moduleOwner(ship, m, field, patch);
      const stored = effective;
      if (m.type === "laser" && field === "maxEvidenceAge" && settings.firePolicy !== "eliminate") {
        if (value == null && stored == null) continue;
        effective = Math.min(effective ?? Infinity, 8);
        if (effective !== stored && (stored == null || stored > 8))
          owner = { kind: "rule", id: "standard-fire-age" };
      }
      if (JSON.stringify(value ?? null) !== JSON.stringify(effective ?? null))
        rows.push({ field, authored: value ?? null, effective: effective ?? null, stored: stored ?? null, owner });
    }
    if (m.type === "laser" && settings.firePolicy !== "eliminate" && settings.maxEvidenceAge > 8 &&
        !rows.some(row => row.field === "maxEvidenceAge"))
      rows.push({ field: "maxEvidenceAge", authored: settings.maxEvidenceAge, effective: 8, stored: settings.maxEvidenceAge,
        authoredScope: "module", owner: { kind: "rule", id: "standard-fire-age" } });
    return rows;
  }
  function responseWrites(ship, response, patch = null) {
    const orders = expandShieldStagger(ship, response.orders || {}).group, out = [];
    for (const m of (ship.inventory || []).filter(m => m.hp > 0)) {
      const hull = { ...ship.systems?.[m.type], ...patch?.systems?.[m.type], ...orders.systems?.[m.type] };
      let fields = { ...orders.systems?.[m.type] };
      if (["sensor", "deceiver"].includes(m.type) && hull.groups) {
        const group = orders.systems?.[m.type]?.groups?.find(g => g.moduleIds.includes(m.id));
        fields = group ? Object.fromEntries(Object.entries(group).filter(([k]) => !["id", "name", "moduleIds"].includes(k))) :
          Object.fromEntries(Object.entries(fields).filter(([k]) => k !== "groups"));
      }
      if (orders.resetModuleMissions?.includes(m.type) || orders.moduleMissions?.[m.id] === null) fields = { ...hull };
      Object.assign(fields, orders.moduleMissions?.[m.id]);
      if (response.cover && m.type === "shield") fields = { enabled: true, strategy: "steady", ...fields,
        mode: "fixed", heading: "latest received beam bearing" };
      if (Object.keys(fields).length) out.push({ moduleId: m.id, type: m.type, fields });
    }
    return out;
  }
  // Lossless details are published only through the paged schedules facet, never the routine situation.
  function responseAudit(ship, program = ship.captain?.program, patch = null) {
    const responses = (program?.responses || []).map(r => ({ r, writes: responseWrites(ship, r, patch) }));
    return responses.flatMap(({ r, writes }) => writes.map(row => {
      const m = ship.inventory.find(m => m.id === row.moduleId);
      const current = moduleSettings(ship, m, patch);
      return { responseId: r.id, moduleId: m.id, type: m.type, fields: Object.entries(row.fields).map(([field, value]) => {
        const owner = moduleOwner(ship, m, field, patch);
        const conflicts = responses.filter(other => other.r.id !== r.id &&
          other.writes.some(w => w.moduleId === m.id && Object.hasOwn(w.fields, field) &&
            JSON.stringify(w.fields[field]) !== JSON.stringify(value))).map(other => other.r.id);
        return { path: field, value, replaces: { value: current[field] ?? null, owner },
          ...(conflicts.length ? { conflicts } : {}) };
      }) };
    }));
  }
  function responseWriteRoutes(ship, response, patch = null) {
    const systems = { ...ship.systems };
    for (const [type, fields] of Object.entries(patch?.systems || {})) systems[type] = mergeMission(systems[type], fields);
    const probe = { ...ship, systems }, orders = response.orders || {}, rows = [];
    const ranging = response.ranging || (response.fireQuality?.actions?.includes("range") ? response.fireQuality : null);
    for (const m of (ship.inventory || []).filter(m => m.hp > 0)) {
      const current = moduleSettings(ship, m, patch), hull = systems[m.type] || {};
      const group = ["sensor", "deceiver"].includes(m.type) && hull.groups?.find(g => g.moduleIds.includes(m.id));
      const ownerOf = field => ({ ...moduleOwner(ship, m, field, patch),
        scope: group ? `group:${group.id}` : m.mission ? `module:${m.id}` : "hull" });
      if (ranging && m.type === "sensor") {
        const c = ranging;
        if (response.fireQuality && !(c.sensorModuleIds || []).includes(m.id)) continue;
        if (c.groupIds?.length && !c.groupIds.includes(group?.id || "sensor-all")) continue;
        const proposed = response.ranging ? {
          mode: "fixed", targetId: null, heading: "fresh delivered bearing/reacquisition", width: c.width,
          ...(!c.reacquireOnly ? { active: c.active, schedule: { period: 2, duty: c.duty, phase: "trigger epoch modulo 2s" } } : {})
        } : { mode: "track", targetId: "delivered fire target", width: c.width, focusWidth: c.width, active: true, schedule: null };
        rows.push({ responseId: response.id, moduleId: m.id, field: "sensor.groups",
          owner: ownerOf("groups"), status: group ? "through-group" : "hull", proposed,
          effective: Object.fromEntries(Object.keys(proposed).map(field => [field, current[field] ?? null])),
          ...(group ? { groupId: group.id } : {}) });
      }
      const projected = moduleSettings(probe, { ...m, mission: current }, orders);
      const projectedGroup = ["sensor", "deceiver"].includes(m.type) &&
        mergeMission(hull, orders.systems?.[m.type] || {}).groups?.find(g => g.moduleIds.includes(m.id));
      for (const [scope, fields] of [["hull", orders.systems?.[m.type]], ["module", orders.moduleMissions?.[m.id]]])
        for (const [field, proposed] of Object.entries(fields || {})) {
          if (field === "groups") continue;
          const overridden = scope === "hull" && (Object.hasOwn(orders.moduleMissions?.[m.id] || {}, field) ||
            Object.hasOwn(orders.systems?.[m.type] || {}, "groups") && projectedGroup) &&
            JSON.stringify(projected[field] ?? null) !== JSON.stringify(proposed ?? null);
          if (!overridden && !group && !m.mission && scope === "hull") continue;
          const winner = overridden && Object.hasOwn(orders.moduleMissions?.[m.id] || {}, field) ?
            { kind: "captain-response", id: response.id, scope: `module:${m.id}` } :
            overridden && projectedGroup ?
              { kind: "captain-response", id: response.id, scope: `group:${projectedGroup.id}` } : ownerOf(field);
          rows.push({ responseId: response.id, moduleId: m.id, field: `${m.type}.${field}`, authoredScope: scope,
            status: overridden ? "same-order-override" : projectedGroup ? "through-group" : "through-module",
            owner: winner, proposed, effective: projected[field] ?? null,
            ...(projectedGroup ? { groupId: projectedGroup.id } : {}) });
        }
    }
    return rows;
  }
  function responseScope(r, ship) {
    const live = type => (ship.inventory || []).filter(m => m.type === type && m.hp > 0).map(m => m.id);
    const sets = new Map(), o = r.orders || {};
    const add = (key, value, moduleIds = []) => {
      const row = sets.get(key) || { value, moduleIds: new Set() };
      for (const id of moduleIds) row.moduleIds.add(id);
      sets.set(key, row);
    };
    if (r.pickupEscape?.allowFlightChange) add("flight", "escape on own layer-zero pickup; no automatic return");
    else if (r.evasion) add("flight", `${r.evasion.direction || "lateral"} burn ${r.evasion.power}×${r.evasion.duration}s; ${
      r.evasion.return === false ? "no automatic return" : "resume prior flight"}`);
    else if (r.laneClearance) add("flight", "bounded rated lateral burn; capture held; resume prior clocks");
    else if (r.launch) add("flight", "strike on delivered ranged target; ordinary fuse/arming");
    else if (r.protectedTerminal) add("flight", "received fire/damage only: bounded jink then saved strike/clocks");
    else if (r.payloadDefense?.evade) add("flight", r.payloadDefense.return ?
      "delivered payload threat: withdraw and return to saved task/clocks" : "bounded burn; capture held; resume prior clocks");
    else if (r.escape) add("flight", "escape course");
    else if (r.heatGuard) add("flight", "same flight at rated power when own drives overheat");
    else if (r.cover?.withdrawal) add("flight", "withdrawal when reserve low");
    else if (o.flight) add("flight", o.flight.mode ?? o.flight);
    if (r.ranging) add("sensor.groups", `received-bearing cue${r.ranging.reacquire !== false ? "; coverage-aware widen/search" : ""} for ${r.ranging.duration}s; restore unchanged settings`,
      r.ranging.groupIds ? (ship.systems?.sensor?.groups || [{ id: "sensor-all", moduleIds: live("sensor") }])
        .filter(g => r.ranging.groupIds.includes(g.id)).flatMap(g => g.moduleIds) : live("sensor"));
    if (r.fireQuality || r.coldHunter) {
      const c = r.fireQuality || r.coldHunter;
      if (r.coldHunter || c.actions.some(a => ["hold-fire", "next-target", "ally-fix"].includes(a)))
        add("laser.enabled", r.coldHunter ? "withheld until authored isolated shot is eligible" : `only authored actions: ${c.actions.join(",")}`, c.moduleIds);
      for (const field of [...(r.coldHunter || c.actions.some(a => ["next-target", "ally-fix"].includes(a)) ? ["mode", "targetId", "targetIds"] : []),
        ...(c.actions?.includes("face") ? ["heading"] : [])])
        add(`laser.${field}`, "authored receiver-local fire contingency only", c.moduleIds);
      if (c.sensorModuleIds?.length) add("sensor.active", r.coldHunter ? "passive until actual own first fire" : "authored ranging only", c.sensorModuleIds);
      if (r.fireQuality?.actions.includes("range")) for (const field of ["mode", "targetId", "width", "focusWidth", "schedule"])
        add(`sensor.${field}`, "authored timed ranging cue", c.sensorModuleIds);
      if (c.lateral) add("flight", "authored bounded lateral burn; capture held; ordinary clearance and prior-flight restoration");
    }
    if (r.payloadDefense?.laser) {
      add("laser.mode", "track delivered threats", live("laser"));
      add("laser.targetIds", "qualifying receiver-local threats", live("laser"));
    }
    if (r.payloadDefense?.shield || r.steadyShield) {
      if (!r.steadyShield?.facingOnly) add("shield.enabled", true, live("shield"));
      add("shield.heading", "fresh received beam or delivered threat bearing", live("shield"));
    }
    if (r.protectedTerminal) {
      add("sensor.active", false, live("sensor")); add("laser.enabled", false, live("laser"));
      add("shield.enabled", false, live("shield"));
      for (const field of ["effect", "heading", "width", "concealBands", "projectBands"])
        add(`deceiver.${field}`, ({ effect: "conceal", heading: "delivered target bearing", width: r.protectedTerminal.width,
          concealBands: r.protectedTerminal.concealBands, projectBands: null })[field], live("deceiver"));
    }
    for (const [type, patch] of Object.entries(o.systems || {}))
      for (const [field, value] of Object.entries(patch || {}))
        field === "stagger" ? add(`${type}.schedule`, "staggered per module", live(type)) : add(`${type}.${field}`, value, live(type));
    for (const [id, patch] of Object.entries(o.moduleMissions || {})) {
      const m = (ship.inventory || []).find(h => h.id === id);
      if (!m) continue;
      if (patch === null) add(`${m.type}.override`, "cleared", [id]);
      else for (const [field, value] of Object.entries(patch)) add(`${m.type}.${field}`, value, [id]);
    }
    for (const type of o.resetModuleMissions || []) add(`${type}.override`, "cleared", live(type));
    if (r.cover) for (const [field, value] of Object.entries({ enabled: true, strategy: "steady",
      ...o.systems?.shield, mode: "fixed", heading: "incoming bearing" }))
      add(`shield.${field}`, value, live("shield"));
    return sets;
  }
  // One line per system: effective owner (hull patch vs module overrides), the triggers that can write it with
  // their readiness, and how to clear module overrides. Own installed state only; bounded to 6 systems × 4 triggers.
  function ownerView(ship, group = null, program = ship.captain?.program) {
    const own = orderOwnership(ship, group, program), states = new Map((ship.captain?.responseState || []).map(r => [r.id, r]));
    const writers = new Map();
    for (const r of program?.responses || []) for (const key of responseScope(r, ship).keys()) {
      const system = key.split(".")[0];
      if (!writers.has(system)) writers.set(system, []);
      if (!writers.get(system).includes(r)) writers.get(system).push(r);
    }
    const readiness = r => {
      const row = states.get(r.id);
      if (!row) return "armed";
      return row.state === "armed" ? "armed" : `${row.state}${Number.isFinite(row.lastFiredAt) ? ` t=${Math.round(row.lastFiredAt)}` : ""}` +
        `${row.state !== "armed" && row.rearm ? `; re-arms ${row.rearm}` : ""}${row.evasion?.state === "cooldown" && Number.isFinite(row.evasion.cooldownEndsAt) ? `; cooldown until t=${Math.round(row.evasion.cooldownEndsAt)}` : ""}` +
        `${Number.isFinite(row.rearmProgress?.cooldownEndsAt) && row.state !== "armed" ? `; cooldown until t=${Math.round(row.rearmProgress.cooldownEndsAt)}` : ""}`;
    };
    const rows = Object.entries(own.owners).slice(0, 6).map(([system, owner]) => {
      const mixed = ["laser", "shield"].includes(system) && / · \d+\/\d+ module override/.test(owner);
      const triggers = (writers.get(system) || []).slice(0, 4);
      return { system, owner, ...(triggers.length ? { triggers: triggers.map(r => `${r.id} ${r.when}: ${readiness(r)}`) } : {}),
        ...((writers.get(system) || []).length > 4 ? { omittedTriggers: writers.get(system).length - 4 } : {}),
        ...(mixed ? { reset: `resetModuleMissions:["${system}"] returns every ${system} module to the hull setting; moduleMissions:{<id>:null} clears one` } : {}) };
    });
    return { rows, ...(own.conflicts?.length ? { conflicts: own.conflicts.slice(0, 3).map(c => c.message) } : {}),
      lines: rows.map(r => `${r.system}: ${r.owner}${r.triggers ? ` · triggers ${r.triggers.join("; ")}` : ""}${r.reset ? ` · reset ${r.reset}` : ""}`) };
  }
  function orderOwnership(ship, group = null, program = ship.captain?.program) {
    const stable = v => JSON.stringify(v);
    const inventory = (ship.inventory || []).filter(m => m.hp > 0);
    const has = type => inventory.some(m => m.type === type);
    const effective = m => {
      const patch = group?.systems?.[m.type], hull = patch ? mergeMission(ship.systems?.[m.type] || {}, patch) : ship.systems?.[m.type] || {};
      let mission = m.mission ? patch ? mergeMission(m.mission, patch) : m.mission : hull;
      if (group?.resetModuleMissions?.includes(m.type) || group?.moduleMissions?.[m.id] === null) mission = hull;
      if (group?.moduleMissions?.[m.id]) mission = mergeMission(mission, group.moduleMissions[m.id]);
      return { hull, mission };
    };
    // Module fields that differ from the hull default, with their owner (draft edits count as the commander's).
    const overrideOwner = (m, field) => group?.moduleMissions?.[m.id]?.[field] !== undefined ? "draft" : ownerLabel(m.missionOwners?.[field]);
    const overridden = m => {
      if (group?.resetModuleMissions?.includes(m.type) || group?.moduleMissions?.[m.id] === null) {
        if (!group?.moduleMissions?.[m.id]) return {};
      }
      const { hull, mission } = effective(m);
      return Object.fromEntries(Object.entries(mission).filter(([k, v]) => v !== undefined && stable(v) !== stable(hull[k]))
        .map(([k]) => [k, overrideOwner(m, k)]));
    };
    const owners = {};
    const flight = group?.flight ? "draft" : ownerLabel(ship.flightOwner);
    owners.flight = flight;
    const task = group?.flight || ship.flight, legs = task?.mode === "sequence" ? task.legs || [] : [task];
    const captureModules = inventory.filter(m => m.type === "capture" && (effective(m).mission?.mode === "capture"));
    if (has("capture")) owners.capture = legs.some(l => l?.mode === "capture") ? `flight capture leg (${flight})` :
      captureModules.length ? `${captureModules.length} module task${captureModules.length > 1 ? "s" : ""} [${[...new Set(captureModules
        .map(m => group?.moduleMissions?.[m.id] ? "draft" : ownerLabel(m.missionOwners?.mode)))].join(",")}]` : "none tasked";
    for (const type of ownershipSystems) {
      const live = inventory.filter(m => m.type === type);
      if (!live.length) continue;
      const fieldOwners = {};
      for (const [field, o] of Object.entries(ship.systemOwners?.[type] || {})) fieldOwners[field] = ownerLabel(o);
      for (const field of Object.keys(group?.systems?.[type] || {})) fieldOwners[field] = "draft";
      const byOwner = {};
      for (const [field, label] of Object.entries(fieldOwners)) (byOwner[label] ||= []).push(field);
      const nonCommander = Object.entries(byOwner).filter(([label]) => label !== "commander");
      const modules = live.map(overridden).filter(o => Object.keys(o).length);
      const moduleOwners = [...new Set(modules.flatMap(o => Object.values(o)))].sort();
      owners[type] = `hull ${nonCommander.length ? ["commander", ...nonCommander.map(([label, fields]) => `${label}(${fields.sort().join(",")})`)].join("; ") : "commander"}` +
        (modules.length ? ` · ${modules.length}/${live.length} module override${live.length > 1 ? "s" : ""} [${moduleOwners.join(",")}]` : "");
    }
    const responses = [], conflicts = [], scopes = [];
    const systemsHeld = ["flight", ...(has("capture") ? ["capture"] : []), ...ownershipSystems.filter(has)];
    for (const r of program?.responses || []) {
      const scope = responseScope(r, ship), source = program.entrySources?.responses?.[r.id] || "reflex";
      scopes.push({ r, scope, source });
      const touched = new Set([...scope.keys()].map(k => k.split(".")[0]));
      if (touched.has("flight") && has("capture") && legs.some(l => l?.mode === "capture")) touched.add("capture");
      responses.push({ id: r.id, source, when: r.when, overrides: [...scope.entries()].map(([key, row]) =>
        row.moduleIds.size ? `${key}(${row.moduleIds.size})` : key),
        preserves: systemsHeld.filter(t => !touched.has(t)),
        restore: r.revert?.restore === "pre-response" ? "pre-response" : r.revert?.orders ? "revert orders" : "none" });
      // A response that rewrites a module-overridden field replaces those overrides when it fires.
      const replaced = new Map();
      for (const [key, row] of scope) {
        const [type, field] = key.split(".");
        if (!field || !row.moduleIds.size) continue;
        for (const id of row.moduleIds) {
          const m = inventory.find(h => h.id === id);
          if (!m) continue;
          const over = overridden(m);
          const fields = field === "override" ? Object.keys(over) : over[field] ? [field] : [];
          for (const f of fields) {
            if (over[f] === `${source}/${r.id}` || over[f].endsWith(`:${r.id}`)) continue;
            const entry = replaced.get(type) || { fields: new Set(), modules: new Set(), owners: new Set() };
            entry.fields.add(f); entry.modules.add(id); entry.owners.add(over[f]);
            replaced.set(type, entry);
          }
        }
      }
      for (const [type, e] of replaced) {
        const restores = r.revert?.restore === "pre-response";
        const key = stable([type, [...e.fields].sort(), [...e.modules].sort(), [...e.owners].sort(), restores]);
        const same = conflicts.find(c => c.key === key);
        if (same) { same.responseIds.push(r.id); continue; }
        conflicts.push({ key, code: "RESPONSE_REPLACES_MODULE_OVERRIDES", responseIds: [r.id], system: type, fields: [...e.fields].sort(),
          modules: e.modules.size, moduleIds: [...e.modules].sort().slice(0, 4),
          ...(e.modules.size > 4 ? { omittedModuleIds: e.modules.size - 4,
            inspect: { kind: "officers", id: ship.id, facet: "schedules" } } : {}),
          overriddenBy: [...e.owners].sort(), restores });
      }
    }
    for (const c of conflicts) {
      c.message = `${c.responseIds.join(", ")} set${c.responseIds.length > 1 ? "" : "s"} ${c.system} ${c.fields.join(",")} on ${c.modules} module${c.modules > 1 ? "s" : ""} ` +
        `that carry their own override [${c.overriddenBy.join(",")}] when ${c.responseIds.length > 1 ? "they fire" : "it fires"}; ` +
        (c.restores ? "pre-response restore returns fields still holding the response value." : "the overrides stay replaced until another order changes them.");
      delete c.key; delete c.restores;
    }
    // Responses that set the same field to different values: whichever applies later holds it.
    const flightValues = new Map();
    for (const { r, scope } of scopes) if (scope.has("flight")) {
      const value = stable(r.orders?.flight || scope.get("flight").value);
      flightValues.set(value, [...(flightValues.get(value) || []), r.id]);
    }
    if (flightValues.size > 1) conflicts.push({ code: "RESPONSE_FIELD_CONFLICT", field: "flight", shipId: ship.id,
      values: [...flightValues].map(([value, responseIds]) => ({ value: JSON.parse(value)?.mode || JSON.parse(value), responseIds })),
      inspect: { kind: "officers", id: ship.id, facet: "schedules" },
      message: "Prepared flight responses conflict; the response applied last holds flight control. Inspect schedules for exact fields." });
    const fieldValues = new Map();
    for (const { r } of scopes) for (const row of responseWrites(ship, r)) for (const [field, value] of Object.entries(row.fields)) {
      const key = `${row.moduleId}.${field}`, values = fieldValues.get(key) || new Map(), v = stable(value);
      values.set(v, [...(values.get(v) || []), r.id]);
      fieldValues.set(key, values);
    }
    const sharedConflicts = new Map();
    for (const [key, values] of fieldValues) if (values.size > 1) {
      const split = key.lastIndexOf("."), moduleId = key.slice(0, split), type = inventory.find(m => m.id === moduleId).type;
      const field = `${type}.${key.slice(split + 1)}`, identity = stable([field, [...values]]);
      if (sharedConflicts.has(identity)) { sharedConflicts.get(identity).moduleIds.push(moduleId); continue; }
      sharedConflicts.set(identity, { code: "RESPONSE_FIELD_CONFLICT", field, moduleIds: [moduleId],
        values: [...values].map(([v, ids]) => ({ value: JSON.parse(v), responseIds: ids })),
        message: `${field}: ${[...values].map(([v, ids]) => `${ids.join(",")}→${JSON.parse(v)}`).join("; ")}; the response applied last holds the field.` });
    }
    for (const conflict of sharedConflicts.values()) {
      const count = conflict.moduleIds.length;
      conflicts.push({ ...conflict, modules: count, moduleIds: conflict.moduleIds.slice(0, 4),
        ...(count > 4 ? { omittedModuleIds: count - 4, inspect: { kind: "officers", id: ship.id, facet: "schedules" } } : {}) });
    }
    return { owners, ...(responses.length ? { responses: responses.slice(0, 8), ...(responses.length > 8 ? { omittedResponses: responses.length - 8 } : {}) } : {}),
      ...(conflicts.length ? { conflicts: conflicts.slice(0, 6), ...(conflicts.length > 6 ? { omittedConflicts: conflicts.length - 6 } : {}) } : {}) };
  }
  // Grouped laser/shield effective orders for one hull: hull default, modules following it, override groups
  // (identical differing fields counted once, with the owners that set them), drafted resets and response
  // restores. group is this hull's drafted command group (null = installed now). Own hardware only.
  function moduleOrderPreview(ship, group = null, program = ship.captain?.program, review = ship.captainReview) {
    const out = {}, stable = v => JSON.stringify(v);
    const owner = o => o ? `${o.kind}${o.id ? ":" + o.id : ""}` : "commander";
    for (const type of ["shield", "laser"]) {
      const live = (ship.inventory || []).filter(m => m.type === type && m.hp > 0);
      if (!live.length) continue;
      const patch = group?.systems?.[type];
      const hull = patch ? mergeMission(ship.systems?.[type] || {}, patch) : ship.systems?.[type] || {};
      const cleared = live.filter(m => group?.resetModuleMissions?.includes(type) || group?.moduleMissions?.[m.id] === null).map(m => m.id);
      const groups = new Map();
      let following = 0;
      for (const m of live) {
        let mission = m.mission ? patch ? mergeMission(m.mission, patch) : m.mission : hull;
        if (cleared.includes(m.id)) mission = hull;
        if (group?.moduleMissions?.[m.id]) mission = mergeMission(mission, group.moduleMissions[m.id]);
        const differs = Object.fromEntries(Object.entries(mission).filter(([k, v]) => v !== undefined && stable(v) !== stable(hull[k])));
        if (!Object.keys(differs).length) { following++; continue; }
        const key = stable(differs);
        if (!groups.has(key)) groups.set(key, { differs, count: 0, moduleIds: [], owners: new Set() });
        const row = groups.get(key);
        row.count++; if (row.moduleIds.length < 4) row.moduleIds.push(m.id);
        for (const field of Object.keys(differs))
          row.owners.add(group?.moduleMissions?.[m.id]?.[field] !== undefined ? "draft" : owner(m.missionOwners?.[field]));
      }
      const pick = ["enabled", "strategy", "mode", "syncSystem", "heading", "width", "targetId", "firePolicy", "schedule"];
      out[type] = { modules: live.length,
        hullDefault: Object.fromEntries(pick.filter(k => hull[k] !== undefined && hull[k] !== null).map(k => [k, hull[k]])),
        followingHull: following,
        overrides: [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 6)
          .map(g => ({ count: g.count, differs: g.differs, moduleIds: g.moduleIds, ...(g.count > g.moduleIds.length ? { more: g.count - g.moduleIds.length } : {}),
            setBy: [...g.owners].sort() })),
        ...(groups.size > 6 ? { omittedOverrideGroups: groups.size - 6 } : {}),
        ...(cleared.length ? { clearedAtBoundary: cleared.length } : {}) };
    }
    out.ownership = orderOwnership(ship, group, program);
    if (!["shield", "laser"].some(t => out[t])) return out;
    const restores = (program?.responses || []).filter(r => r.revert).map(r => {
      const last = review?.responses?.[r.id];
      return { id: r.id, state: last?.revertPending ? "pending" : "armed", afterSeconds: r.revert.afterSeconds,
        quiet: r.revert.quiet || "beams", ...(r.revert.shieldAtLeast !== undefined ? { shieldAtLeast: r.revert.shieldAtLeast,
          shieldBasis: r.revert.shieldBasis || "aggregate" } : {}),
        restores: r.revert.restore === "pre-response" ? "pre-response values of fields it changed that still hold its value; later edits kept (flight/capture unchanged)" :
          Object.keys(r.revert.orders || {}).join("+") };
    });
    if (restores.length) out.restores = restores;
    out.reset = "Clear overrides with patch.resetModuleMissions:[\"shield\"|\"laser\"] (after any systems patch) or moduleMissions:{<id>:null}.";
    return out;
  }
  // One-line text form for plan rows: "shield 19: 12 hull, 7 override(strategy) [reflex:evade]".
  function moduleOrderLine(preview) {
    const own = preview?.ownership;
    const held = Object.entries(own?.owners || {}).filter(([t, o]) => t !== "capture" &&
      (t === "flight" ? !["commander", "draft"].includes(o) : o.startsWith("hull commander; "))).map(([t, o]) => `${t} ${t === "flight" ? o : o.slice(16).split(" · ")[0]}`);
    const conflicts = (held.length ? `; held by ${held.join("; ")}` : "") +
      (own?.conflicts?.length ? `; ${own.conflicts.length + (own.omittedConflicts || 0)} ownership conflict(s)` : "");
    if (!preview || !["shield", "laser"].some(t => preview[t])) return conflicts ? conflicts.slice(2) : "n/a";
    return ["shield", "laser"].filter(t => preview[t]).map(t => {
      const p = preview[t], over = p.overrides.reduce((n, g) => n + g.count, 0);
      return `${t} ${p.modules}: ${p.followingHull} hull${over ? `, ${over} override(${[...new Set(p.overrides.flatMap(g => Object.keys(g.differs)))].join(",")}) [${[...new Set(p.overrides.flatMap(g => g.setBy))].join(",")}]` : ""}${p.clearedAtBoundary ? `, ${p.clearedAtBoundary} cleared` : ""}`;
    }).join("; ") + (preview.restores?.length ? `; restores ${preview.restores.map(r => `${r.id}${r.state === "pending" ? " (pending)" : ""}`).join(",")}` : "") + conflicts;
  }
  function presetParametersFor(name) {
    return object(Object.fromEntries(CaptainSchema.presetParams(name).map(key => {
      if (!Object.hasOwn(captainParameters.properties, key)) throw new Error(`Missing typed preset parameter ${name}.${key}`);
      return [key, presetParamOverrides[name]?.[key] ?? captainParameters.properties[key]];
    })));
  }
  // Exponentially scaled modified Bessel I0 (Abramowitz & Stegun 9.8.1/9.8.2).
  function besselI0e(x) {
    const ax = Math.abs(x);
    if (ax < 3.75) {
      const t = (x / 3.75) ** 2;
      return Math.exp(-ax) * (1 + t * (3.5156229 + t * (3.0899424 + t * (1.2067492 + t * (.2659732 + t * (.0360768 + t * .0045813))))));
    }
    const t = 3.75 / ax;
    return (.39894228 + t * (.01328592 + t * (.00225319 + t * (-.00157565 + t * (.00916281 + t * (-.02057706 +
      t * (.02635537 + t * (-.01647633 + t * .00392377)))))))) / Math.sqrt(ax);
  }
  // P(|X| <= radius) for X ~ N(miss, sigma^2 I2): the Rice CDF by Simpson quadrature.
  function circularHitProbability(miss, sigma, radius) {
    if (![miss, sigma, radius].every(Number.isFinite) || sigma <= 0 || radius <= 0) return null;
    const n = 2 * Math.min(2048, Math.max(32, Math.ceil(2 * radius / sigma))), h = radius / n, s2 = sigma * sigma;
    const f = r => r / s2 * Math.exp(-((r - miss) ** 2) / (2 * s2)) * besselI0e(r * miss / s2);
    let sum = f(0) + f(radius);
    for (let i = 1; i < n; i++) sum += (i % 2 ? 4 : 2) * f(i * h);
    return Math.min(1, Math.max(0, sum * h / 3));
  }
  const strikeGuidanceCapSeconds = flight => Math.min(flight.timeout ?? Infinity, flight.horizon ?? 21600);
  const captainFlightLocked = (ship, time) => {
    const flight = ship.flight, progress = ship.flightProgress;
    if (flight?.captainFlightLock !== "until-pass" || ship.alive === false || progress?.status === "complete" ||
        progress?.status === "failed" || progress?.fallbacks?.length) return false;
    if (flight.mode === "burn") return time < flight.startedAt + flight.duration;
    if (flight.mode === "strike") return !ship.interceptPlan?.execution?.terminalReason;
    if (flight.mode !== "sequence") return false;
    const leg = flight.legs[progress?.index ?? 0];
    return !!leg && (!timedFlight(leg) || Number.isFinite(leg.duration));
  };
  // Scalar strike extrapolation from the reported state epoch, which may already include filter process noise.
  function strikePositionSigma(contact, time, accelerationNoise = Parameters.assumedAcceleration) {
    const epoch = contact?.stateEpoch ?? contact?.epoch, dt = time - epoch;
    if (!Number.isFinite(contact?.positionSigma) || !Number.isFinite(contact?.velocitySigma) ||
      !Number.isFinite(epoch) || !Number.isFinite(time) || !Number.isFinite(accelerationNoise) ||
      dt < 0 || contact.positionSigma < 0 || contact.velocitySigma < 0 || accelerationNoise < 0) return null;
    return Math.hypot(contact.positionSigma, contact.velocitySigma * dt, .5 * accelerationNoise * dt ** 2);
  }
  // Fuse quality of a reported pass from own delivered covariance only: never truth or a confirmed outcome.
  function fuseQuality(pass, blastRadius) {
    const sigma = pass?.positionSigmaKm, miss = pass?.estimatedMissKm;
    if (!Number.isFinite(sigma) || !Number.isFinite(blastRadius)) return null;
    const p = circularHitProbability(miss ?? 0, sigma, blastRadius), ratio = sigma / blastRadius;
    const poor = ratio > 2;
    return { basis: "own-delivered-covariance-estimate-not-truth", sigmaKm: Math.round(sigma * 10) / 10, blastRadiusKm: blastRadius,
      sigmaOverBlast: Math.round(ratio * 100) / 100, trackAgeSeconds: Number.isFinite(pass.trackAgeSeconds) ? Math.round(pass.trackAgeSeconds * 10) / 10 : null,
      effectProbabilityEstimate: p === null ? null : Math.round(p * 1000) / 1000,
      model: "isotropic 2D Gaussian (per-axis propagated sigma) at the estimated miss; R = blast",
      ...(poor ? { quality: "poor", recovery: `Sigma ${Math.round(sigma)} km vs ${blastRadius} km blast: refresh ranging (cue an own active sensor mode:track on the target), set strike fuseMaxSigma to withhold detonation until sigma shrinks, use fuseRadius for a sensed proximity trigger, or delay the strike.` } :
        { quality: ratio > 1 ? "marginal" : "good" }) };
  }
  // A reported pass plus its own-covariance quality, optional fuseMaxSigma gate and private withholding diagnostic.
  function fusePassReport(pass, execution, blastRadius) {
    const quality = fuseQuality(pass, blastRadius), held = execution?.fuseWithheld, gate = execution?.predictedPass?.fuseMaxSigma,
      ageGate = execution?.predictedPass?.fuseMaxAge;
    return { ...pass, ...(execution?.predictedPass?.physicalProximityRequiredKm ? { requiresPhysicalHullWithinKm: blastRadius,
      meaning: `Detonates only if a non-allied hull is physically within ${blastRadius} km.` } : {}),
      ...(quality ? { fuseQuality: quality } : {}), ...(Number.isFinite(gate) ? { fuseMaxSigmaKm: gate } : {}),
      ...(Number.isFinite(ageGate) ? { fuseMaxAgeSeconds: ageGate } : {}),
      ...(held ? { fuseWithheld: { reason: held.reason, firstAt: held.firstAt, lastAt: held.at, evaluations: held.evaluations,
        positionSigmaKm: held.positionSigma, fuseMaxSigmaKm: held.fuseMaxSigma, estimatedMissKm: held.estimatedMiss,
        ...(Number.isFinite(held.fuseMaxAge) ? { fuseMaxAgeSeconds: held.fuseMaxAge, trackAgeSeconds: held.targetAge,
          ageExceeded: held.ageExceeded, sigmaExceeded: held.sigmaExceeded } : {}) } } : {}) };
  }
  function rendezvousForecast(path, targetId, rules = {}, { jointHullCoverage = true } = {}) {
    const docking = path?.docking, paired = jointHullCoverage && !!docking && docking.targetId === targetId;
    const impactAt = path?.impact?.time ?? (path?.failure?.code === "PREDICTED_SURFACE_IMPACT" ? path.failure.time : null);
    const validAt = at => Number.isFinite(at) && (!Number.isFinite(impactAt) || at < impactAt);
    const limits = { distanceKm: rules.dockRange ?? 1, relativeSpeedKmS: rules.dockSpeed ?? .1,
      dwellSeconds: rules.dockDwell ?? 10 };
    const match = (jointHullCoverage ? path?.dockingHistory || [] : []).find(s => s.targetId === targetId && validAt(s.time) &&
      s.status !== "failed" && Number.isFinite(s.distance ?? s.before?.distance) &&
      Number.isFinite(s.relativeSpeed ?? s.before?.speed) &&
      (s.distance ?? s.before.distance) <= limits.distanceKm &&
      (s.relativeSpeed ?? s.before.speed) <= limits.relativeSpeedKmS);
    const completedAt = paired && ["matched", "local-fleet", "merged"].includes(docking.status) &&
      validAt(docking.completedAt) ? docking.completedAt : null;
    return { targetId, status: paired ? docking.status : "unassessed", limits, jointHullCoverage,
      firstSampledMatchAt: match?.time ?? null, completedDwellAt: completedAt,
      associationAt: paired && ["local-fleet", "transferred"].includes(docking.status) ? completedAt : null,
      mergeAt: paired && docking.status === "merged" ? completedAt : null,
      transferAt: paired && docking.status === "transferred" ? completedAt : null,
      basis: jointHullCoverage ?
        "Integrated own docking forecast; sampled matching alone is not completed coupling." :
        "Receiver-local route only; delivered friendly navigation cannot verify joint docking. Ask the commander to preview both own hulls." };
  }
  return { publicPlanningInputs, concession, routeTarget, object, array, flight, delegatedFlight, leg, systems, settings, moduleMissions, resetModuleMissions, watch, captain, responseEvents, escalationEvents,
    actionTemplate, captainOption, captainWake, captainOrderFields, setCaptainOrders, presetParametersFor,
    capability, permits, permittedTemplate, permittedResponse, actionVariant, preparedResponse,
    evasionBudget, evasionNumbers, evasionBurn, payloadBurn, authoredBurnBounds, burnExcess, delegatedBounds, fitsNumber,
    reflexNumbers, lateralNumbers, normalizeArcWidth: Physics.normalizeArcWidth, normalizeDeceiver, normalizeModuleTask,
    doctrineEligibleAt, doctrineDwellIssue,
    childOrders, separation, scopedOrders, patch, editPatch, preset, presets, reconfigure, reconfigureChildId, validSeparationChildId, hypotheses, command, patternPreview, strikeEnvelope,
    missileStrikeRequest, quickFallbackMaxSeconds, strikeSupport, strikeRequest, strikeSolve, strikeStage, strikeAbort, stageFormationRole, strikePresets,
    arrivalGroup, deployFormed, deployment, deploymentFor, validation, edit, forObservation, validate, compose, wireSchema, rangeGate, ballisticAim, coordinateSalvo, projectTopology, resolveOwnHull, resolveOwnModule, canHoldWithGroup,
    ownerLabel, overrideModule, moduleOrderPreview, moduleOrderLine, orderOwnership, ownerView, responseScope, shieldScheduleDiagnostics, normalizeDeployment, deploymentDefaults, defaultInactiveSystems, captureApproach, captureConditions, brakingEstimate, gatewayRoutes, ftlTransit, bodyClearEscapeHeading, standaloneStrikeTerrain, standaloneStrikeImpactDiagnostics, forecastDiagnostics, forecastResult, capturesAt, captureFlightWarning, captureFlightWarnings, standingOrderSummary, timedFlight, remainingExecutableLegs, sequenceInProgress, outboundCoastOrders, ballisticDeparture, taskSummary, deploymentPosition, deploymentPositions, deploymentSlots, defenderPlacement, defenderPlacementIssue, formedRadialIssue, friendlySectorWarnings, orderCoverage, holdIds, normalizeHold, withoutHeld, idleWarnings, hasOrder,
    strikeGuidanceCapSeconds, captainFlightLocked, strikePositionSigma, fuseQuality, fusePassReport, rendezvousForecast, circularHitProbability, editForPhase, validateEditPhase, expandShieldStagger, responseWrites, responseAudit, responseWriteRoutes, moduleSettings, moduleOwner, mergeMission, settingEffects, shadowCorrection,
    effectiveCaptainDirective, withCaptainBriefing, executableCaptainProgram, patchModuleMission, resetsModule, samePolicyFields,
    normalizeCaptainBriefings, patternParticipantConflict };
});
