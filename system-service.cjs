"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { createRecordedHistory } = require("./recorded-history.cjs");
const { hashJSON, hashJSONAsync } = require("./json-hash.cjs");
const { cloneJSON } = require("./json-snapshot.js");
const Observation = require("./system-observation.cjs");
const { devFlags, setDevFlags } = require("./dev-flags.cjs");
const { minimumCommanderWindow } = require("./ordinary-parameters.js");
const OrdinaryRules = require("./ordinary-rules.js");
const { isSyncMark } = require("./system-primitives.js");
const BoundaryState = require("./boundary-state.cjs");
const Clock = require("./planning-clock.cjs");
const PatternBind = require("./pattern-bind.js");
const PatternInstances = require("./pattern-instance.js");
const Squadrons = require("./squadron-engine.js");
const StrikePlans = require("./pattern-strike.js");
const Tutorial = require("./tutorial-scenario.js");
const TutorialDrills = require("./tutorial-drills.js");
const DrillDirector = require("./tutorial-director.cjs");
const { syncDirectory, syncFile } = require("./durable-store.cjs");
const detachEqual = require("node:util").isDeepStrictEqual;
const { patternParticipantConflict } = require("./play-commands-core.js");
const SIDES = ["a", "b"];
const awaiting = (world, side) => world.planningSchedule?.[side]?.awaiting ?? true;
const sideTurn = (world, side) => world.planningSchedule?.[side]?.sideTurn ?? world.turn;
const readyToResolve = e => SIDES.every(side => !awaiting(e.world, side) || !!e.pending[side]);
function playerRevision(e, side) {
  // Durability uses global revisions; a player's draft must not count unseen pauses.
  return e.world.planningSchedule && e.world.phase !== "deployment" && e.saved.planningStartRevision !== undefined ?
    e.saved.planningStartRevision + sideTurn(e.world, side) + Number(e.world.phase === "complete") : e.saved.boundary?.latest.revision ?? null;
}
function pendingOrders(saved, world) {
  return Object.fromEntries(SIDES.map(side => {
    const row = world.phase === "planning" && awaiting(world, side) && saved.history.findLast(h =>
      h.phase === "orders" && h.side === side && h.turn === sideTurn(world, side));
    return [side, row ? row.resolvedCommand ?? row.command : null];
  }));
}
function withoutInstall(command) {
  if (!command?.patternInstall && !command?.patternStrikeInstall) return command;
  const { patternInstall, patternStrikeInstall, ...orders } = command;
  return orders;
}
function summarizeOwnOrders(history, side) {
  const rows = [];
  let total = 0;
  const short = value => typeof value === "string" ? value.slice(0, 48) : undefined;
  for (let i = history.length - 1; i >= 0; i--) {
    const row = history[i];
    if (row.side !== side || !["deployment", "orders"].includes(row.phase)) continue;
    total++;
    if (rows.length === 24) continue;
    const entry = { phase: row.phase, turn: row.turn ?? null, ...(Number.isFinite(row.time) ? { time: row.time } : {}) };
    if (row.phase === "deployment") {
      const { ships = [], arrivalGroups } = row.plan || {};
      entry.plan = { shipCount: ships.length, arrivalGroups: arrivalGroups?.length ?? Number(ships.length > 0),
        ships: ships.slice(0, 4).map(({ id, name }) => ({ id: short(id), name: short(name) })),
        omittedShips: Math.max(0, ships.length - 4) };
    } else {
      const command = row.command || {}, groups = command.groups || [];
      entry.command = { groupCount: groups.length, continued: command.continue?.length ?? 0, held: command.hold?.length ?? 0,
        ...(Number.isFinite(command.rollout?.duration ?? command.duration) ? { duration: command.rollout?.duration ?? command.duration } : {}),
        groups: groups.slice(0, 2).map(group => ({ shipIds: (group.shipIds || []).slice(0, 2).map(short),
          omittedShips: Math.max(0, (group.shipIds?.length ?? 0) - 2), flight: short(group.flight?.mode),
          systems: Object.keys(group.systems || {}).slice(0, 8).map(short), retaskedModules: Object.keys(group.moduleMissions || {}).length })),
        omittedGroups: Math.max(0, groups.length - 2) };
    }
    rows.push(entry);
  }
  rows.reverse();
  for (let i = 0; i < rows.length; i++) rows[i].index = total - rows.length + i + 1;
  return { available: true, rows, total, omitted: total - rows.length };
}
function reviewScheduledStrikeSensor(result, command) {
  const install = command.patternStrikeInstall;
  if (install?.kind !== "install" || !result.warnings?.length) return result;
  const slots = install.plan.slots;
  if (!slots.some(slot => slot.terminalSensor === "active-at-arrival")) return result;
  const ownedSensors = new Set(slots.filter(slot => slot.baseline.sensor || slot.trigger?.next?.sensor).map(slot => slot.shipId));
  return { ...result, warnings: result.warnings.map(warning => {
    if (warning.code !== "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED" || warning.responseId) return warning;
    const slot = slots.find(row => row.shipId === warning.shipId && row.terminalSensor === "active-at-arrival");
    const sensorDueAt = slot?.trigger?.dueAt;
    if (!Number.isFinite(sensorDueAt)) return warning;
    // Match the compiled terminal leg using the validator's receiver-local address.
    const groupIndex = command.groups.findIndex(group => group.shipIds.includes(slot.shipId));
    const flight = command.groups[groupIndex]?.flight;
    const leg = flight?.legs?.[warning.legIndex];
    if (leg?.mode !== "strike") return warning;
    const path = `groups[${groupIndex}].flight.legs[${warning.legIndex}].contactId`;
    const resolved = result.contactResolutions?.find(row => row.shipId === slot.shipId && row.path === path && row.from === leg.contactId);
    if (warning.contactId !== (resolved?.to ?? leg.contactId)) return warning;
    const { correctiveEdit, ...rest } = warning;
    return { ...rest, scheduledSensor: { slotKey: slot.slotKey, terminalSensor: slot.terminalSensor, sensorDueAt },
      receivers: warning.receivers.map(row => ownedSensors.has(row.shipId) ? { ...row,
        sensors: row.sensors.map(({ correctivePatch, ...sensor }) => sensor) } : row),
      message: "No nominal active ranging support over the planned horizon with currently authored tasks and delivered CV evidence. " +
        "This check excludes the scheduled retask, its aperture and future returns; it does not say current evidence is absent.",
      recovery: "Keep the reviewed task, or unstage and re-preview to change it." };
  }) };
}
function serializationDiagnostics(value, maxObjects = 100000) {
  const memo = new WeakMap(), active = new WeakSet();
  let objects = 0, fieldsVisited = 0, complete = true;
  const textSize = text => {
    if (text.length > 65536) { complete = false; return text.length + 2; }
    let length = text.length + 2;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 34 || code === 92 || [8, 9, 10, 12, 13].includes(code)) length++;
      else if (code < 32) length += 5;
      else if (code >= 0xd800 && code <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) i++;
      else if (code >= 0xd800 && code <= 0xdfff) length += 5;
    }
    return length;
  };
  const size = (v, depth = 0) => {
    if (typeof v === "string") return textSize(v);
    if (v === null || typeof v !== "object") return JSON.stringify(v)?.length || 0;
    if (memo.has(v)) return memo.get(v);
    if (depth > 128 || active.has(v) || objects++ >= maxObjects) { complete = false; return 0; }
    active.add(v);
    const array = Array.isArray(v);
    let n = 2, count = 0;
    function *entries() { for (const key in v) if (Object.hasOwn(v, key)) yield [key, v[key]]; }
    for (const [key, item] of array ? v.entries() : entries()) {
      if (fieldsVisited++ >= maxObjects * 8) { complete = false; break; }
      if (!array && (item === undefined || typeof item === "function" || typeof item === "symbol")) continue;
      n += (count++ ? 1 : 0) + (array ? 0 : textSize(key) + 1) + (size(item, depth + 1) || (array ? 4 : 0));
    }
    active.delete(v); memo.set(v, n); return n;
  };
  const characters = size(value);
  const fields = []; let fieldCount = 0;
  if (value && typeof value === "object") for (const field in value) if (Object.hasOwn(value, field)) {
    if (fieldCount++ >= maxObjects * 8) { complete = false; break; }
    fields.push({ field: field.length > 128 ? `${field.slice(0, 125)}...` : field, characters: size(value[field]) });
    fields.sort((a, b) => b.characters - a.characters);
    if (fields.length > 8) fields.pop();
  }
  const journalCharacters = value?.engagement?.journal ? size(value.engagement.journal) : null;
  return { characters, complete, visitedObjects: Math.min(objects, maxObjects),
    visitedFields: Math.min(fieldsVisited, maxObjects * 8), journalCharacters,
    largestFields: fields, omittedFields: Math.max(0, fieldCount - 8),
    limitCharacters: require("node:buffer").constants.MAX_STRING_LENGTH };
}
const hash = value => {
  try { return hashJSON(value); }
  catch (error) {
    if (!(error instanceof RangeError) || !/Invalid string length/.test(error.message)) throw error;
    throw Object.assign(new Error("World serialization exceeded the runtime string limit; no partial state was accepted. Inspect retained journal growth before retrying.", { cause: error }),
      { code: "STATE_SERIALIZATION_LIMIT", diagnostics: serializationDiagnostics(value),
        recovery: "Stop resubmitting the same resolution. Preserve the accepted archive and diagnose its largest retained fields; do not discard evidence or increase the string limit." });
  }
};
const tokenHash = value => crypto.createHash("sha256").update(value).digest("hex");
const newToken = () => crypto.randomBytes(32).toString("hex");
function newInvite() {
  const token = newToken(), expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  return { token, invite: { hash: tokenHash(token), expiresAt, used: false, claimedAt: null } };
}
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
// Source-pinned schema-3/4/5 engines may predate per-world cadence limits.
const defaultDuration = (game, world) => game.commandLimits ? game.commandLimits(world).defaultDuration :
  world.mode === "tactical" ? 30 : 900;
function protocol(S) {
  const tactical = require("./game-ai.cjs").protocol(require("./game-model.js"));
  return {
    protocolVersion: 16, description: "Private-information fleet planning, urgent receiver-local captain reactions, durable player receipts and fixed planning rounds.",
    units: S.RULES.units, rules: S.RULES, costs: S.COSTS,
    supportedRulesVersions: OrdinaryRules.supportedVersions,
    rulesScope: `New ordinary matches default to rulesVersion:${OrdinaryRules.DEFAULT_VERSION}. This is the only supported live ruleset. Separate contact bubbles receive light-delayed reports; allied kinematics remain exact. Historical replays show retained frames.`,
    phases: ["deployment", "planning", "complete"],
    systemEnums: {
      ...Object.fromEntries(Object.entries(tactical.orderEnums).filter(([key]) => !["navigationMode", "launchPriority"].includes(key))),
      shieldMode: ["fixed", "track"], deceiverMode: ["fixed", "track"], laserMode: ["auto", "fixed", "track"],
      shieldSyncSystem: ["laser", "sensor", "deceiver"],
    },
    commands: {
      create: `POST /api/system/matches {seed?,rulesVersion?:${OrdinaryRules.supportedVersions.join("|")},budget?:125,relicCount?:3,victoryTarget?:2,executionWindow?,timeLimit?:null|21600|43200|86400|172800,planningClock?:null|bank|{a:null|bank,b:null|bank},decisionCadence?:'standard'|'extended-tactical'|'fixed-planning', controllers?: {a:'external'|'heuristic',b:'external'|'heuristic'}}. A bank is {initialSeconds:60..86400,incrementSeconds:0..3600}. Equal budget 25–300 points, step5. Defaults 3 relics / 2 to win, standard cadence. Optional executionWindow:${S.RULES.minimumCommanderWindow}–3600 seconds, step30, sets standard default/maximum. extended-tactical selects 180-second planning windows. fixed-planning uses the shared 600-second sync grid and own-side ${S.RULES.minimumCommanderWindow}-second wake ticks. Optional timeLimit is simulated seconds: exact ending, more extractions then destroyed opposing hardware purchase points (warheads 0), otherwise draw; final outcome reveals both tallies. New deployments require deploymentBudgetPolicy:exact-v1. Starting relic sites are public by default; objectiveVisibility:hidden-v1 opts into hidden sites. No model-opponent creation API. Local X-Cbeams-Token required. Returns separate player credentials.`,
      continue: "Restart the same host/log directory to restore its latest complete accepted-boundary save and original credentials. Only the interrupted window re-executes, consuming already-recorded provider results. Archive migration and input-log reconstruction are retired.",
      tutorial: `Create with {preset} only (curriculum order: ${Tutorial.CURRICULUM.map(({ id }) => id).join(", ")}). Settings and the private side-B director are pinned; only Player A receives a credential. Predeployed drills start on turn 1 after an 8-second physical warmup, on the layer in observation.simulation.arena. Their public brief, landmarks and milestone descriptions are in observation.simulation; judge progress on delivered own evidence. Ember Watch starts in deployment.`,
      receipt: "Private read-only POST /api/system/matches/:id/receipt {action:'deploy'|'orders'|'concede',turn?:<original orders/concession turn>,hash?:<original payload SHA256>} returns {accepted,hash,action,turn}, pending:true during admission, or rejected:true with the exact persisted validation error. Hash is SHA256 of JSON.stringify({plan}), JSON.stringify({turn,command}) or JSON.stringify({phase,turn}) respectively. Accepted history takes precedence. Rejected receipts are private, immutable, fsynced and survive restart separately from physical match records. Reconcile a durable local pending command before retrying; never replace uncertain orders.",
      observe: "GET /api/system/matches/:id. Authorization: Bearer <player token>.",
      planningClock: "Optional wall-clock thinking bank: pass {initialSeconds,incrementSeconds} for uniform settings, or {a,b} with a bank or null per side. Unsealed own planning decisions charge the bank; deployment, sleeping, execution, operator holds and downtime are free. Fixed planning grants increments only at the first decision and sync-grid wakes. At zero the server seals continue-standing-orders and discards unsealed drafts; it is not a loss. Observations show only your own bank; both histories are post-match only.",
      inspect: "POST .../inspect with named {kind,id?,facet?,cursor?,snapshotId?}. Read-only, authenticated own evidence. Full/history contact and full evidence inspection retain original lineage and raw receiver stores omitted from routine-v1 polls; use returned cursors and controller read_page for oversized results. Cold loading returns 503 MATCH_LOADING with Retry-After:1, never partial observations.",
      history: "GET /api/system/matches/:id/history with the same own player credential. Accepted observations survive browser and server restart. Query from/to or asOf simulation availability epochs; after sequence and limit 1..32 page the exact boundary index. sequence selects an exact snapshot; cursor continues its base64 JSON field-byte pages. Coverage reports pending writes, gaps, caps and unavailable raw supplemental evidence. No interpolation, origin-epoch backdating, operator token, archive truth or gameplay durability barrier.",
      invite: "For an external human Player B, create with inviteMode:true to receive only Player A's credential and a 24-hour invite. POST .../claim-invite {inviteToken} once to obtain a fresh Player B credential. GET .../invite checks status and POST .../invite replaces an unclaimed link; both require Player A's credential.",
      deploy: "POST .../deploy {plan}. Use observation.plan as a complete editable template. Optional arrivalGroups:[{id,entryBearing,heading,speed}] with ships[].arrivalGroup gives independent group vectors; omit groups for legacy bearing/heading/speed. Each group must be nonempty; IDs unique, ships assigned exactly once. Entry within observation.arrival.bearing ± halfWidth (π/4); local speed 0..arrival.maxSpeed, nonzero velocity inward/tangential. Lateral offsets must avoid overlapping hulls, including across groups. Sealed until the other side deploys.",
      skirmishV3: "Create with {scenario:'skirmish-v3',rulesVersion:21,defenderSide:'a'|'b'}. Defender deployment only: group entryBearing (or implicit plan.bearing) sets the private full-circle phase on the default orbit; ships[].placement:{radiusKm,bearing,mode:'stationary'|'prograde'|'retrograde'} overrides a hull's initial pose relative to the moon. Radius ≤15000 km; clear surfaces and own hulls. Validate before sealing. Neither side sees the other's selected placement.",
      deployFormed: "Pattern-enabled matches: set ships[].deployFormed:{patternId,revision,formation,inputs?,variants?} using your private pattern library. Choose a root formation with slots; validate via {phase:'deployment',plan}. The formed preview returns exact lead and slot poses. Slot geometry must fit the public arrival or scenario bounds and ordinary clearance. Every slot starts on station at the lead's velocity; no slots move or disappear to fit.",
      concede: "POST .../concede {phase:'deployment'|'planning',turn:<observed turn>}, using only your own credential. Voluntary and irreversible opponent win, outcome.reason:'concession', concededBy:<own side>. Scores, cargo, hardware, evidence and simulation time are preserved. May concede while sealed waiting, never during resolution: wait for the next accepted boundary and reconsider. Stale boundaries and existing terminal outcomes reject. Exact retries are idempotent; receipt {action:'concede',turn} returns SHA256(JSON.stringify({phase,turn})) for your own accepted concession. Commander tool concede({snapshotId}) uses the same mutation journal; captains have no concession authority.",
      orders: "POST .../orders {turn,command:{duration,continue:[explicit hull IDs],groups:[{shipIds,flight?,systems?,moduleMissions?,captain?}],reconfigure?:[...]}}. Every surviving own hull with live hardware, including separation children, needs new orders or an explicit continue acknowledgement; no wildcard. continue preserves exact standing clocks. Both sides seal; the shorter legal duration wins. Read commandLimits. Identical retries are idempotent. Ordered reconfigure operations apply before group patches. Validation is transactional.",
      staff: "POST .../staff {turn,shipId,text}. Requires a server-configured staff drafting strategy. Returns {turn,shipId,baseRevision,requiresPlayerApproval:true,program}; never seals or applies commands. Review, then explicitly stage program as groups[].captain in normal orders. Drafts have no authority over another ship.",
      validate: "POST .../validate {phase:'deployment',plan} or {phase:'orders',turn,command}. No commitment.",
      preview: "POST .../preview {turn,command,horizon?}. Own trajectory projection for up to 86400 seconds; horizon does NOT change command.duration. Alternatively {turn,horizon,alternatives:[{name,command}]} compares 1-4 uniquely named courses at the same snapshot with common horizon .05..21600. Each returns forecast or explicit error. This is comparison, not joint optimization or a promise of synchronized arrival. Not hidden enemy simulation.",
      ballistic: "POST .../ballistic {turn,request}. Plot one own layer-0 boost and coast to a delivered ranged contact, public body, or point, with optional loft direction and terminal strike. Read only.",
      salvo: "POST .../salvo {turn,request}. Coordinate layer-0 ballistic arrivals and repeating support windows. Returns per-hull timing and a command only if all entries are solved. Read only.",
      planningWorld: "GET .../planning-world using the player bearer token. Private own hardware, delivered evidence and public geometry at the current durable planning boundary, for use by the browser forecast worker. Does not validate or issue commands.",
      forecastFailure: "Predicted surface impacts remain path.failure diagnostics; an inactive docking source stops guidance and coupling. FORECAST_NO_CLOCK_PROGRESS is an INVALID_COMMAND issue containing physical time and timestep when forecast integration cannot advance; no command is committed.",
      step: "POST .../step {turn}. Advances one sealed turn when both registered controllers are heuristic; either player credential can drive this loop.",
    },
    signalPropagation: "Creation-only signalPropagation:'instant-v1' explicitly selects experimental instantaneous information (sensing, beacons, communications); lasers remain finite-light. Omitted or 'finite-v1' preserves ordinary rules. Public observation.rules labels the mode. Active coded ranging retains noisy nominal-c distance resolution without travel delay. Existing matches and continuations cannot switch modes.",
    flightModes: {
      coast: "{mode:'coast'}",
      burn: "{mode:'burn',heading:<radians>,power:0..1,duration:<seconds>}",
      strike: "{mode:'strike',contactId OR cargoId,horizon?:21600,emergencyPower?:false}. Requires surviving warhead and propulsion, including on a payload separated in the same submission. Homes on the latest receiver-delivered ranged estimate to configured fuse range (normally 6 km), not weapon-range entry or a confirmed hit. Missing or >180s-old measured evidence ends guidance with lost-track and coasts until a new order. Resolved relay aliases retain target identity. Unarmed collision damage is not modeled; unarmed strike rejects with STRIKE_REQUIRES_WARHEAD. Sequence legs also require timeout.",
      rendezvous: "{mode:'rendezvous',shipId:<own physical ship ID>} OR legacy {mode:'rendezvous',bodyId}. Friendly ship target must be alive and same-layer. Reuses autonomous docking guidance: approach and match velocity, ≤1 km and ≤0.1 km/s continuously for 10 s. Only with no following flight legs does completion associate separate hulls in a local fleet. Receiver keeps its flight. No magic approach without drives. Body target retains 80 km low-orbit behavior; preview departures for collisions.",
      orbit: "{mode:'orbit',bodyId,altitude?:80,direction?:1,arrivalAngle?,hold?:'station'}. Altitude 10-100000 km; direction +/-1. arrivalAngle: radians counter-clockwise from map +x, body-centred (atan2 of hull minus body), not rotating with its parent orbit. Without hold, standing orders and sequence legs power around the shell toward this phase, then circularize within 0.05 rad/10 km/0.5 km/s and continue the requested orbit. hold:'station' requires explicit altitude and arrivalAngle: acquire within 10 km/0.5 km/s of body-hover, then continuously cancel combined gravity and track body motion at that fixed offset. direction selects the approach arc; omitted station direction takes the shortest arc. A following leg starts on acquisition; a final/standing station keeps holding. Capture-compatible at altitude <=160 km with an active capture module mission. Rated power unless emergencyPower:true. Preview paths[].stations and validation stations report point, predictedAt, timeToReach and requiredAcceleration (km/s², instantaneous public geometry); insufficient thrust or surface clearance rejects with recovery. Preview approach.phase reports achieved angle/reachedAt; timeout or horizon can still prevent arrival.",
      capture: "{mode:'capture',bodyId:'planet-2-moon-1',moduleId?:'a-1:capture-1'} OR {mode:'capture',cargoId:'cargo-a-1',moduleId?}. Choose publicRelicSites[].bodyId, another independently qualified body, or your delivered mobile track ID. Public starting-site knowledge qualifies both standalone and sequence capture without survey; it never promises remaining cargo. Other standalone body captures can wait for evidence; sequences need qualification. No implicit global target in multi-objective matches. Each operational capture module holds one relic; a hull may carry multiple loaded modules. Optional moduleId selects an empty owned slot; omission picks the first empty installed slot. Unknown, foreign, destroyed or occupied slots fail with structured diagnostics. Additional modules provide capacity/redundancy, never faster shared excavation.",
      escape: "{mode:'escape',heading:<radians>}. Clear nearby celestial surfaces, then sustain thrust on this heading. A cargo crossing layer-0 rules.outerRadius scores once (default 4,000,000 km). First extraction continues; the second wins. Scored ships remain physically present, cargo-free and can return/translate without refit.",
      intercept: "{mode:'intercept',contactId OR cargoId,profile?:'rendezvous'|'least-time'|'combat-flyby',range?,horizon?:21600,opportunities?:3}. Legacy/no-profile rendezvous preserves explicit approachBearing,relativeSpeed,positionTolerance,velocityTolerance. Fast/flyby profiles reject those relative constraints and leave arrival velocity unrestricted. least-time finds an early range entrance among bounded constant-acceleration/coast candidates (not global optimality). combat-flyby needs enabled surviving lasers and predicts ≥3 scheduled cadence opportunities inside range≤2000, NOT guaranteed legal shots/hits; standard retains 12% floor/8s freshness, eliminate is explicitly opt-in. Sensor uncertainty, pointing, friendly safety and shields still apply. horizon .05..86400 s; no-found is actionable, not universal impossibility. Target must be a delivered same-layer ranged contact or private cargo track. Sequence legs support the same profiles plus timeout.",
      laserEngagement: "{systems:{laser:{mode:'track',targetId:'<this ship delivered enemy ranged contact>',firePolicy:'eliminate',enabled:true}}}, or the same patch under moduleMissions[exact own laser ID]. standard is default: 12% estimated hit floor, 8s delivered freshness, center aim. eliminate accepts only finite positive estimated harm and retained ranged enemy evidence; uses continuing deterministic low-discrepancy covariance-cloud angles/interior radii out to 2.5 normalized sigma, with a periodic center attempt every ninth launched shot. Up to five fixed candidates per opportunity include a center fallback; unsafe/unreachable/nonconvergent candidates are skipped without launching. The persistent cursor commits past the chosen candidate only on actual launch; all blocked means hold with no cursor advancement.       Prefers explicit targetIds priorities, then independently eligible non-allied interposers with engaged-interposer diagnostics; never attacks authenticated own cargo. Uses propagated covariance or isotropic evidence fallback and existing manoeuvre noise. Pulse energy/cadence, pointing, own shield, friendly swept beam safety, body occlusion and 2000km pulse reach remain. Gaussian disk probability lower bound is conservative and uncalibrated; errors are correlated, not independent cumulative kill chances. No laser energy storage or recharge; firing may expose ship, stale region speculative. Private combat-fire/combat-fire-withheld explain policy/aim/sequence index/radius/attempts/evidence or withholding without damage/hidden health feedback.",
      engagementForecast: "interceptPlan.engagement.current and atEntry expose per-module policy, age, propagated sigma, aim-dependent estimated probability/dose and withheldReasons (staleness/threshold/cadence/schedule/shield/pointing/no lasers where calculable). Runtime and preview share a finite-light straight-beam occlusion gate against moving public planet/moon geometry and this receiver's delivered ranged hull/friendly navigation estimates. target-occluded means no solution: eligible:false, expectedDose:0 and visibility:{status:'no-solution',reason,blocker,recovery}. Private combat-fire-withheld retains this solution; blockers identify only public bodies/local contact IDs/authenticated friendly IDs, never hidden physical enemy IDs. Occluded attempts launch nothing and do not spend cadence, advance aim or increment estimatedDamage.       A clear higher-priority eligible alternative wins over a enemy interposer; otherwise even explicit targets may engage a non-allied delivered interposer through its own eligible solution, with engaged-interposer diagnostics. targetIds:[A,B,C] is optional in track mode, begins with targetId and allows 1..64 unique receiver-local IDs; aliases resolve before duplicate validation, null clears, and changing the primary or leaving track clears an inherited list unless explicitly supplied. Coalesced twins do not self-occlude; authenticated friendly hulls and public bodies still block. Unknown objects can still physically block an emitted pulse. atEntry extrapolates current evidence/state, not future sensor refresh or actual firing. unchecked lists unresolved friendly beam-envelope safety, unknown/undelivered obstacles, future manoeuvres and other allocations. opportunities are hypothetical aggregate standing cadence schedules, not predicted legal shots; individual module missions can differ. not-found diagnostics expose computed relative state, available acceleration, horizon/budget and uncertainty; no optimal best miss is claimed.",
      waypoint: "{mode:'waypoint',layer?:0,point:{x,y,vx,vy,layer?:0}}. Local coordinates; tag deep waypoints with their planned layer.",
      translate: "{mode:'translate',nodeId,toLayer?}. Approach the public fixed node and translate only when its armed 2000 km LOCAL aperture is crossed. toLayer defaults to the paired adjacent endpoint. No speed tax or normal drive damage.",
      "crash-translate": "{mode:'crash-translate',toLayer}. Coast for a loud 10-second spool, then jump to the corresponding position in an adjacent layer and destroy ceil(liveDrives/2), sorted by module ID. Ordinary passive sensors can receive the spool in both layers. No hidden fallback; may strand the ship. Relic carriers cannot translate.",
      "breach-intercept": "{mode:'breach-intercept',contactId|point|bodyId,toLayer?:0,leadSeconds?,arm?,armRange?,fuseRadius?,fuseMaxSigma?,fuseMaxAge?,terminalThrust?,closestApproachFuse?,emergencyPower?}. Use a delivered destination-layer ranged contact or public geometry. Approach a mapped 10-second coast intersection, then spool as for crash-translate. Terminal strike with a live warhead otherwise intercept; a one-drive breach continues ballistically. Coordinates do not supply arming evidence.",
      sequence: "{mode:'sequence',legs:[...flight legs...]}. 1-16 flat legs, at most 86400 s total worst-case duration. burn/coast/escape legs end after duration seconds; final coast/escape may omit duration to continue indefinitely. orbit/rendezvous/capture/intercept/waypoint legs need timeout seconds and advance only when their goal is achieved. All leg times use 0.05 s increments.",
    },
    flightPlans: {
      shipSeparate: { duration: S.RULES.minimumCommanderWindow, reconfigure: [{ kind: "separate", shipId: "a-1",
        moduleIds: ["a-1:drive-1", "a-1:warhead-1"], childId: "a-missile" }],
        groups: [{ shipIds: ["a-missile"], flight: { mode: "burn", heading: 0, power: 1, duration: 30 } }] },
      shipSeparateUsage: "Use exact installed IDs from own[].inventory, never module counts. The source must retain at least one physical module. Child inherits local pose/velocity and defaults to coast; this example explicitly burns the detached paid drive/warhead.",
      shipMerge: { duration: S.RULES.minimumCommanderWindow, reconfigure: [{ kind: "dock", shipId: "a-missile", targetId: "a-1" }], groups: [] },
      localFleetTransfer: { duration: S.RULES.minimumCommanderWindow, reconfigure: [{ kind: "dock", shipId: "a-1", targetId: "a-2",
        moduleIds: ["a-1:laser-1"] }], groups: [] },
      localFleetUsage: "own[].localFleetId and localFleet.members show private readiness, not shared hull orders. Dock with exact, nonempty, unique moduleIds transfers a subset. Omit moduleIds (or select every module) for a merge. At a coupled boundary the change precedes group patches; otherwise the source rendezvouses and completes after coupling. Modules retain health, cargo, resources and clocks; regrouping conserves mass, momentum and centre of mass.",
      shipMergeUsage: "Own same-layer target. If not already coupled, approach within 1 km and 0.1 km/s continuously for 10 seconds. Receiver retains flight and clocks; an empty source becomes a historical hull. cancel-dock restores source standing flight, not an impulse. An unpowered source must already meet docking geometry or choose a powered source.",
      moduleMissions: { duration: S.RULES.minimumCommanderWindow, groups: [{ shipIds: ["a-1"], moduleMissions: {
        "a-1:laser-1": { enabled: false },
        "a-1:capture-2": { mode: "capture", bodyId: "planet-2-moon-1" }
      } }] },
      moduleMissionsUsage: "groups[].moduleMissions maps exact own laser/shield/capture IDs to patches. Laser/shield patches preserve unpatched intent/clocks; lasers use enabled, not active. Capture tasks a named body or delivered cargo, or null cancels; no moduleId override or emergencyPower on a module task. Receiver flight remains unchanged: put approach/power controls on flight. Explicit group systems edits patch all installed corresponding hardware. Planning systems are sensor, shield, deceiver and laser; use flight for navigation and reconfigure separate plus strike for a paid warhead, not launch settings.",
      compressedRoute: { mode: "sequence", legs: [{ mode: "coast", duration: 1 },
        { mode: "translate", nodeId: "gate-1-2-2-0", toLayer: 1, timeout: 24000 },
        { mode: "translate", nodeId: "gate-0-1-2-0", toLayer: 0, timeout: 24000 },
        { mode: "coast", duration: 60 }] },
      multiBurn: { mode: "sequence", legs: [{ mode: "coast", duration: 120 }, { mode: "burn", heading: 0, power: 0.5, duration: 60 },
        { mode: "coast", duration: 30 }, { mode: "burn", heading: Math.PI / 2, power: 1, duration: 90 }] },
      captureSecondCargo: { duration: 900, groups: [{ shipIds: ["a-1"],
        flight: { mode: "capture", bodyId: "planet-2-moon-1", moduleId: "a-1:capture-2" } }] },
      captureSecondCargoUsage: "After acquiring the first cargo, choose another actually surveyed body from relic.anchored.fixes and an installed empty capture module from own[].inventory. Preview travel first; this example names a body, not a promise of occupancy or reachability.",
      semantics: "Leg clocks start when that leg becomes active, not when a turn begins. Empty groups and system-only patches preserve progress. Supplying flight replaces the whole plan and restarts its clock, even if identical.",
      goals: "Orbit: altitude within 10 km, tangential velocity within 0.5 km/s; optional arrivalAngle within 0.05 rad. Waypoint/rendezvous intercept: position/velocity tolerances. Intercept least-time: enter weapon range then stop thrust. Strike: estimated fuse-range entrance, not confirmed detonation. Capture: relic actually aboard, not merely predicted pickup. Final orbit/waypoint holds the achieved target; final burn ends in coast.",
      failures: "A failed goal timeout or loss of required propulsion stops the sequence in coast, records flight-plan-failed, and exposes own[].flightProgress.failure. Later legs are NOT run from the wrong state.",
      validation: "400 errors carry code:'INVALID_COMMAND' and issues[] with shipId, legIndex (zero-based), path, code, message, recovery and measured limits/residuals where applicable. Goal-sequence validation projects the complete candidate command using your own current hardware and reports forecast failures only for its submitted goal-sequence ships; unrelated standing plans do not block replacements. PREDICTED_GOAL_TIMEOUT is a guidance prediction, NOT proof that every possible trajectory is impossible.",
      uncertainty: "Ranged tracks are extrapolated at constant velocity. Future enemy manoeuvres/damage and contested pickup cannot be guaranteed. A capture sequence requires a fix; standalone capture may wait for identification. Forecasts are numerical predictions, not guarantees of future evidence or execution.",
      gatewayGuidance: "Strategic gateway steering samples a held force on physical clock boundaries: 30 s far away, 1 s within max(8000 km, speed*30 s) of the node. Empty orders and decision pauses retain the sample. Explicit flight replacement, leg/layer changes and live-drive/mass changes invalidate it immediately. Preview shares these events; pauses do not restart steering. Strategic swept crossings round to the next absolute 0.05 s boundary.",
      preview: "paths[].points include time,x,y,vx,vy,layer,segment,legIndex,mode,power. Never connect different segments as a physical line. transitions give completed-leg times; failure gives predicted failure details. Predictions do not advance the match.",
      extraction: "paths[].extraction gives an estimated crossing time/position, interpolation resolution and whether pickup is still conditional. Forecasts may continue beyond the crossing.",
      coordination: "preview.coordination lists own-ship initial/final separation, final relative speed and whether the endpoint is within laser distance. This is geometry, not a promise of defensive coverage or formation keeping. Each path.propulsion reports integrated propulsive deltaV, lastBurnEnd and finalCoast within the forecast (null coast after destruction); no stealth guarantee. milestones.captureGeometryAt and pickupAt are conditional, discrete-step forecast times; null means not reached within the horizon, not impossible. operationReadiness exposes current public-body altitude/speed residuals and approach/operation stage, not an inferred ETA.",
    },
    contracts: {
      captainFormat: S.Captains.programGuide(),
      captainReactions: "Optional captain.reactions:{cooldownSeconds:30,damageFraction:0.2,navigationSeconds:30,proximity:null}. Core own damage, destroyed last drive/sensor/shield/laser/capture capability, cargo changes, failed flight and imminent surface danger are always monitored at execution boundaries, BEFORE quiet reviewSeconds and watch.decisionSeconds. First core alerts and worsening severity bypass quiet/cooldown gates; repeated episodes coalesce and re-arm. cooldownSeconds 5..120; damageFraction .05..1 is the fraction of episode-start HP per worsening severity band, not a minimum first-hit threshold. navigationSeconds 5..120 checks a constant-relative-velocity surface crossing plus insufficient maximum-thrust stopping distance, not a full forecast. Optional proximity:{range:<km,1..1000000>,horizon:<s,0..300>,maxAge:<s,1..600>,} uses only delivered same-layer ranged contacts with finite velocity and epoch, propagates age/uncertainty to closest approach, and rearms outside a 20% margin. Bearing-only and friendly reports do not qualify. New events: capability-lost, navigation-danger, threat-proximity. Packets carry urgent and alerts with active/cleared status. Monitoring, choice-provider triage, captain deliberation and action authorization are separate; no mandatory evade, hidden enemy lookup, extra player turn or expanded authority. Core alerts permit the watch to escalate even without a custom escalation rule. Observe private captain-alert and captain-decision/attention receipts.",
      officers: "Author presets, responses, JS doctrines and MD-1 watch inline with the captain action in orders, or compile prose first. Programs install only on seal. Reflexes run first; Decision1 chooses a feasible bound action, continue or wake-captain without tools. chooseWhen is model judgment, not a hard predicate. Luna handles unhandled material exceptions when available unless mode:'hold'. Missing hooks, fire-control failures and unauthorized options have omission reasons. Inspect officers facet:policy for thresholds, changed/preserved effects and sources. captainFormat gives typed templates and defaults.",
      captainAuthority: "Text orders grant no permissions. set_captain_orders infers flightModes/systems and moduleMissions/communicate/separate from concrete options and action templates, checking operational hull hardware. Optional authority grants additional explicit permissions. A wake's optional authority only narrows the program; simultaneous wake limits intersect. Captain amendments cannot expand fleet authority or add watch verbs. Messages (up to4) require received friendly addresses; separations (up to4) use owned module IDs and explicit child IDs. Child orders cannot install authority. Engine validators still enforce physical validity. Original commander orders remain in captain.fleetDirective; attributed amendments and decision receipts retain times/reasons. Commander sealing and continuation consent remain separate.",
      receivedFleetIntelligence: "Officers receive their own sensor evidence only after processing and ALL allied reports actually delivered to their receiver. Ordinary finite-v1 hull EM radio uses an expanding wavefront from the sending pose to the moving same-layer receiver; no FTL fleet lookup or free quantum links. Leaving the receiving layer/segment invalidates an in-flight report. Experimental instant-v1 delivers at emission to eligible same-layer receivers without removing processing, provenance or deduplication. Strategic sensor reports, relic bearings, extraction-like observations, periodic60s friendly navigation and explicit captain messages use this transport. Tactical fire control already transports raw sensor observations; its delivered contacts are ingested without rebroadcasting fused tracks. Reports retain original epoch/receivedAt plus provenance originId, evidenceId, sentAt, arrivedAt; duplicates do not freshen or corroborate evidence. Survey inference uses only that receiver's retained rays (1024 per channel, matching the existing survey history bound); derived survey evidence persists. No new layer-crossing communications network or quantum hardware is implemented.",
      decisionInterface: "Shared play-state.js projects delivered commander observations or receiver-local captain packets, never hidden truth. Start with situation; inspect stable IDs for ship/flight/modules/survey/contact/region/map/orders/officers/events/rules. Officer facets directive/authority/standing expose complete orders, not excerpts. Public human guide: /spec.html#player-guide. get_rules includes cadence and tactics. Typed orders are scoped to current cadence and duration limits. Commander draft_edit composes per-ship patches and rollout {duration}; no-patch drafts retain all standing clocks. validate_draft and seal_draft use exact durable IDs/hash/current snapshot. continue_orders({snapshotId,duration,hold?}) explicitly reaffirms unchanged standing orders; it is refused over staged edits. Optional bounded preview_draft compares 1–4 named commands. No automatic preview, idle acknowledgements or resealing.",
      captainProviders: "Choice providers implement prepare({states,questions}) to select a representation within their model budget, then choose({state,questions},{signal}) -> typed answers; choose rechecks admission independently. Conversation providers implement run({prompt,tools},{signal}). Game capabilities and staged transactions remain in officer-policy.cjs. officer-providers.cjs implements Decision1 batching for ONE receiver; forced single choices resolve locally, actual choices have2-255 options. officer-acp.cjs confirms the captain persona/model in an isolated workspace with scoped MCP tools. officer-sdk.cjs provides pinned Copilot SDK conversations with an exact replacement game persona, isolated storage, and scoped callbacks through the same MCP validator/pager. Reads: situation, inspect, get_rules; inspect evidence has finite received-section facets and an optional lossless full packet. Only oversized optional results use read_context_result. No arbitrary observation paths. Typed actions: preview_orders, stage_orders, submit_decision, plus delegated revise_watch_orders/send_message/separate_modules. Native coding/filesystem tools are excluded. Authentication never enters world state. Failures expose safe provider/status/budget diagnostics, not credentials or provider bodies. Recorded decisions retain provider identity and runtime metadata; replay needs no live inference.",
      officerContext: "ModelContext applies only to stateless fixed-limit providers. Decision1 retains32768 context per question,64000 aggregate,1 output token and8192 framing reserve per question, with independent fit/assertRequests. Original directives and authority are never shortened. SDK and ACP conversations use native automatic compaction and warm sessions: no admission turn, rolling host token budget, active-window prerequisite or budget-driven manual compaction/restart. Native usage is optional telemetry. SDK infiniteSessions is enabled at80% background/95% blocking; ACP uses its native enabled default with explicit80%/95% threshold environment. Tools depend on active lifecycle/phase and private scope, not context metadata. ResultStore independently bounds UTF-8 JSON payloads to4096 bytes (selected tools16384); Unicode-safe lossless pages4096, initial pages at most2048. Call-budget footer and protocol framing are additional, not included in those payload caps. Oversized errors and previews remain inspectable by resultId across reconnect, including legacy IDs. Compact agent projections remove internal received-report dedup bookkeeping, retain uncertainty/epochs and describe sampled forecasts without pretending numerical trajectories are analytic solutions. Raw engine state, archives and forecast samples are unchanged. Finite calls reserve explicit completion; no automatic submission, authority expansion or game-time shortcut.",
      agentViews: "Existing inspect exposes changes, ship facets conditions/resources and events facet groups. Event-group history requires its exact current snapshotId and pages exact delivered members, never a future frame. Changes compare current publication with the retained previous distinct published snapshot; explicit baselineId must be that retained scoped ID, not an unseen poll, expired snapshot or another receiver. First/no-baseline and storage failures are explicit, never fabricated unchanged. Commander snapshots.json holds only current/previous bounded derived semantic projections (at most256 KiB each), scoped to own match/side; a separate controller publication pointer detects interrupted cache writes across reconnect. Polling, draft validation and repeated same-ID reads do not rotate history. Raw observations, orders, drafts, receipts and simulation remain authoritative. Captains compare only with explicit stable conversationScope plus receiver identity, bounded to64 receiver histories per strategy; without that scope changes are unavailable and the other views remain receiver-local. Captain histories are in-memory host state, not world/replay data, and restart with explicit no-baseline.",
      captains: "Captains execute standing orders between commander decisions. A compiled program has orders, reviewSeconds, responses, authority, fallback:'continue' and optional watch:{options,wakeWhen,points?}. New text orders replace intent; pinned archives keep their original reader. Named options and wake conditions are each limited to16. The captain receives the commander's full text, its wake reason, bounded authority, own hardware/cargo, public ephemerides and only intelligence delivered to that receiver, including allied relays and noisy incoming-beam bearings. Bearings do not identify a shooter or range. Without watch, the deterministic captain chooses the first eligible prepared event response or continues. New watches review even without a material signature change. Failed/invalid/timed-out decisions retain orders with private attention; receipt recording precedes asynchronous application. Replay consumes recorded decisions without providers. Direct commander orders remain available.",
      fixedPlanning: `Normal seals end on the shared ${S.RULES.fixedPlanningWindow}-second sync grid; continueWindows:1..6 counts that side's upcoming grid marks (default1). A side's private command.wakeRules patch changes which own events wake it at the next eligible ${S.RULES.minimumCommanderWindow}-second tick, not which notices are reported. Each side can take at most ${S.RULES.maxMidWindowWakes} mid-window wakes per slot. Later triggers or exhausted budgets coalesce at the next grid mark. Delivered flyby eligibility can authorize one brief-flyby tick if strictly before that mark and a wake remains. Sleeping sides retain standing orders and their last accepted private view. turnReport.rollout retains own causes and original epochs across pauses. Captains still react in-turn under standing authority.`,
      executionFeedback: "turnReport contains complete per-side event counts and per-ship counts for the last execution even if the recent-event ring overflows; hardwareLoss compares exact own installed IDs from start to end, includes non-combat costs, and is not damage dealt to enemies. Up to100 significant notices with omittedNotices accounting; captainAttention keeps every hull's captain failure count, latest code/status and input bytes for the whole execution. events is only the last40 receipts. effectiveSensors is the actual task-group assignment; explicit sensor.groups override hull defaults. Operation hypotheses sharing evidenceId are alternate body associations of one observation, not multiple confirmed enemies. A retained intercept's forecast label distinguishes accepted entry/exit estimates from updated current weapon evidence. preview.validation.sealingValidated is false: horizon-limited paths leave later goals unchecked; use validate for full sealing checks.",
      actionableFeedback: "Receiver contacts[].weaponEvidence reports designationEligible, missing criteria, actual/required qualifying observations from delivered evidence. Fleet contact rows instead expose weaponEvidence per armed receiving hull: shipId, contactId, designationEligible, missing criteria and nextObtainableEvidence. Another hull's ranged estimate must actually be delivered before it can support firing. Compact rows count omitted receivers and link to exact contact summary inspection. Designation is not firing permission. Any delivered non-allied contact is a valid target, including stationary/co-orbiting contacts and decoys; relays must actually arrive at the firing hull. commandLimits exposes current legal rollout choices separately from preview horizon. Healthy extractors are not told to repair intact hardware. Body retargets within2000km of another surface receive a300s safety forecast; predicted impacts reject commitment. Explicit burn/escape remains available. Preview surface failures are also warnings; safety beyond the forecast horizon is not guaranteed.",
      decisionCadence: `Public observation.decisionCadence is standard (default), extended-tactical, or fixed-planning. commandLimits is authoritative. All use rules.minimumCommanderWindow (${S.RULES.minimumCommanderWindow} simulated seconds). Standard defaults to ${S.RULES.strategicTurn}s/max ${S.RULES.maxStrategicTurn}s, or the configured executionWindow; extended-tactical defaults/max180s throughout the match. These two cadences share decisions; the shorter request wins and an opponent-only interrupt is opaque. Fixed planning uses the ${S.RULES.fixedPlanningWindow}s sync grid and own-side wakes. commandLimits.durations lists the current legal choices and midWindowWakesRemaining gives the own budget. Only match-terminal outcomes may end before the floor. Cadence is immutable during a match.`,
      bodyPointing: "Sensor/deceiver/shield {mode:'track',targetId:<public body ID>} continuously follows public orbital ephemerides in layer0, including sensor/deceiver task groups. Not a contact, hidden relic fix or permission to fire. Bodies cannot be sensed through layers. Survey evidence already accumulates during flybys without exact orbital completion; surface-position surveying is not implemented.",
      arrivals: "Default arrivals start in layer 2 at local radius450000 km (normal arrivalRadius*.0625), opposite equal public 90° arcs. Each arrival group independently chooses entryBearing anywhere within ±π/4 of observation.arrival.bearing, heading and speed (240 km/s default, editable 0..600); ships[].arrivalGroup selects its group. Nonzero velocity must be inward/tangential; 0 is legal. Legacy plan.bearing/heading/speed is one implicit group. Empty groups and physically overlapping hull placements are rejected with structured diagnostics; lateral offsets remain normal-alignment km, scaled about each group's bearing. Opposing choices are private, not public arc geometry. Arrival speed is not hardware-dependent; weak/no drives may strand a fleet. Swept armed gateway crossings preserve local vx/vy with no docking-speed limit beyond world600. Excursions beyond displayed fold boundary are warnings, not defeat. Bodies/sites exist only in layer0. Explicit one-relic compatibility fixtures retain normal-layer 120 default/150 maximum; default real game cannot deploy into layer0 via plan.layer.",
      interceptProfiles: "Private own[].interceptPlan and preview.paths[].intercept expose target epoch/sigma, earliest-found entry/exit/window duration, closest approach, arrival relative vector/speed, opportunity count/times, horizon and conditional basis. Constant-acceleration/coast candidate search preserves speed cap and existing thrust, rejects projected surface collisions, and includes ballistic flythroughs. Runtime success for least-time is actual entrance into the delivered target estimate's range, not velocity matching; flyby completes after ≥3 scheduled cadence opportunities, not waiting at matched velocity outside range. Plans retain clocks through empty/system-only orders; explicit replacement resets. Tactical journals persist profile state and half-second boundaries. Predictions cannot guarantee unknown future target manoeuvres, shooting eligibility or hits.",
      interceptBounds: "Search uses up to48 duration candidates and10 refinements, .05 s burn/progress clocks and a shared250000 integration-step budget. searchedSteps,stepBudget,searchBudgetExhausted expose limits; windowComplete:false marks a truncated/lower-bound window. Standing plans preserve clocks rather than auto-reoptimizing: forecastStale,targetResidual,hardwareLimited flag revised evidence/hardware; replace flight explicitly to replan. Current evidence controls runtime goals. Scheduled opportunity energy reserves this target's hypothetical pulses, not unrelated future shots or damage.",
      objectives: "observation.version:2; objectives:{total:3,target:2,score:{a,b}} is public durable extraction score, not claims. Public starting sites (the default; objectiveVisibility:hidden-v1 opts out) publish three immutable genuine starting BODY locations in publicRelicSites, satisfying initial qualification without certifying a remaining pickup; hidden-site matches retain hidden placement. relic.anchored.fixes contains independently qualified body fixes; relic.mobile.tracks contains private evidence IDs with fix,bearings,identification,age/stale. relic.ownCargo contains exact own-carrier positions; relic.securedSites contains only locally authenticated own pickups. No hidden objective IDs or mobile routes become public. Multi-objective relic.fix/location/carriedByOwn are null: legacy implicit aliases apply only to explicit single-relic fixtures. Body captures on other sites remain valid when one cargo is picked up or observed. Mobile tracks are associated from measured angular continuity and unambiguous cross-observer motion fits, never source IDs; ambiguous associations withhold fixes rather than merge rays. Historical cargo evidence is retained after scoring, not enemy scoring telemetry.",
      cargoModules: "Carried objective.moduleId is the authoritative occupancy reference; its current group/owner is resolved from physical inventory. Internal carrierId is a cached compatibility alias, not ownership authority. own[].inventory[].cargo is a derived exact own occupancy boolean; own[].cargoCount and cargoCapacity are aggregates, as is carryingRelic (any loaded slot). relic.ownCargo has one record per loaded module, including moduleId. Destroying one slot drops only its cargo; group destruction drops all cargo. Any loaded slot forbids translation. Each surviving loaded slot scores once at a layer-0 boundary crossing, including multiple slots on the winning hull at the same physical time; scoring clears cargo without refitting. Between fleets the existing deterministic winning precedence remains unchanged. Capture goals require a receipt for the specified body/cargo/module and current mission clock, not merely any old cargo aboard.",
      compressedSpace: "Default own[].layer starts at 2. Scales [1,.25,.0625]; all ship positions and velocities are LOCAL in a common barycentric frame. Normal alignment x/scale,y/scale is UI context only. Empty deep layers have no gravity, bodies, sites, collision surfaces or extraction. Velocity components, thrust, physical weapon/sensor ranges and c do not scale. Fleet-wide commands are explicitly an abstraction, not FTL communications or captains in ordinary finite-v1 games. Local boundary is outerRadius*scale; only a relic carrier in 0 can score.",
      gateways: "observation.gateways lists both endpoints with layer,toLayer,x,y,aperture. Eight sectors at multiples of pi/4, three normal anchor rings 900000,3000000,6500000 km. Separate 1↔2 anchors are 40000 km farther outward on inner/middle rings and 40000 km inward on outer ring. They never overlap 0↔1 nodes in shared layer 1. Both ends scale one fixed barycentric anchor; no gateway motion/velocity exchange. Translation maps local position (including aperture offset) by scale ratio, preserves vx,vy, and is quantized to the next 0.05 s crossing boundary: ≤0.05 s / ≤30 km ballistic entry error at speed cap. Swept detection cannot skip a 600 km/s crossing in a coarse strategic step.",
      layerEvidence: "Contacts retain their observation layer and delivered epoch after an emitter leaves. No enemy translation telemetry or reassignment of identities between layers. Sensors, deception, illumination, rays, pulses, blasts, fuses, collisions and reachability are layer-local; photons never cross gateways. Historical track commands in another layer are rejected. All surviving own hulls remain editable at a planning boundary, including distant hulls.",
      observation: "version,side,time,turn,phase,mode,winner,outcome,rollout,rules,costs,physics,bodies,deploymentZones,arrival,plan,own,contacts,relic,events,limitations,readiness; public starting sites add publicRelicSites and ownLosses, plus clock when a time limit applies. Opposing material totals appear only in terminal outcome.materialScore.",
      deployment: "Read public objectives/rules and choose a strategy before choosing hardware; confirm the current fleet fit, not a stale earlier template. Use observation.rules.budget: new games default to125 points, configurable25–300 in steps of5. New matches publish deploymentBudgetPolicy:exact-v1 and require exactly the full allowance before initial deployment, never refitting after damage/loss. Marker-absent worlds retain at-most-budget validation. Editable defaults spend the full allowance (Armed Pathfinders125; other budgets use a fitting full-budget template); no automatic purchases after edits or submission. Assembly inspection and draft reports expose actual spent/remaining points. FLEET_BUDGET_UNSPENT/EXCEEDED issues give spent, remaining, allowance and corrective calls; these are budget errors, not flight infeasibility. No artificial grouping or modules/group cap. Physical inventory bounds count. The assembly palette limits fresh purchases to eight/type; consolidated inventory may exceed eight/type. IDs start a- or b-. Fleet offsets +/-100,000 km. No quantum endpoints. Optional inspect map facet:catalogue lists finite public hardware examples; inspect its id for an editable plan, then draft_edit/validate_draft/seal_draft. Choose any legal exact-budget fleet; examples and tactics are not required.",
      topology: "Every module has mass 1; hulls add no structure mass. Each original group's .3 cold signature and radius² cross-section are allocated once among its initial modules. Splitting/merging sums these persistent allocations, HP and shield banks; no new container resources. Merge position/velocity is mass weighted; relative kinetic energy is dissipated, not banked. Empty merged shells retain historical IDs but cannot act. Sensor/deceiver task groups follow exact module IDs; conflicting names are suffixed. Any loaded capture module locks its current group against translation.",
      hardwareMissions: "Laser/shield modules retain missions and individual cadence/cooldown epochs across reparenting. Laser actuation cohorts preserve original physical actuationGroup and exact intent: merging never silently makes independently configured arrays coherent. Only cadence-ready hardware participates; lasers have no stored charge. Shields retain charge and individually obey facing/schedule/cooldown and debit only their own banks. CaptureState retains target/extraction clocks; detached or incoming capture missions continue at the grouping's actual pose, pause/reset final coupling outside operating geometry, and resume without shared excavation-rate multiplication. Explicit flight replacement cancels this group's originating capture task, not an incoming foreign-origin task; moduleMissions targets or cancels exact hardware.",
      measuredReturns: "Ordinary finite-v1 evaluates per-module retarded emission histories; experimental instant-v1 samples the current emission epoch. Both evaluate layer-local direction and occlusion before receiver-resolution power pooling and private contact association. Unresolved photons combine power, bearing/epoch and spread; passive co-angular rays cannot be split using hidden range. Active coded delay resolves only within delivered timing resolution (nominal-c coded distance, not propagation delay, in instant-v1). No enemy group/module/objective IDs are association keys.",
      visibility: "Public ephemerides, arrival sectors and fold gateways are validated together before sealed deployment, independently of the hidden placement seed. Public starting sites are permanent knowledge, NOT live pickup status, enemy position or mobile cargo. Matches choose three of four distinct planet-and-moon families uniformly without replacement, then a body uniformly within each family; hidden choices appear only through delivered evidence. Star excluded; explicit single-/two-relic fixtures retain legacy distinct-family selection. Invalid scenario geometry fails explicitly. Geographic spacing is not equal travel-time fairness: phases, fold routes and hardware still matter. Active excavation uses ordinary loud physical emissions, receiver-local sensing and occlusion; no tracking truth is injected. Cargo beacon is bright and cannot be forged or suppressed.",
      buriedSignal: "Compact system, distances in local km: buried emission strength 50 in the prototype's relative signal units. An isolated buried beacon reaches the raw minSNR=.08 threshold at 100000 km for one full-duty sensor pointed at the source with maximum gain 8 (width<=2*pi/8 rad), signalScale=2000000, same layer, clear sight and no jamming. One 360-degree sensor reaches about 35355 km; coherent paid sensors scale range by sqrt(N): four focused sensors 200000 km, eight 282843 km. No hard radial cutoff or near-body gate; power, pointing, duty, light travel (finite-v1 only), occlusion and jamming govern detection. This is a raw bearing threshold, not an identified body fix; identification still needs 120 effective evidence seconds, 120 s span and resolution/spectral consistency. Projections retain relative buried-signal power; extraction-like activity and mobile cargo retain strength 200000000, with exact own-cargo navigation.",
      identification: "relic.candidates keeps separate public-body hypotheses from angular gating and measured spectrum consistency, never source truth. evidenceSeconds integrates dt * min(1,(2000 km / single-bearing resolution)^2) per observer/aperture; confidence needs 120 equivalent seconds AND a 120 s span. resolution (also bestBearingResolution) is the best individual bearing's transverse sigma, NOT a hard 2000 km cutoff or fused position error. Coarser repeated bearings can qualify. At most 1800 s of recent evidence contributes. A unique surveyed consistent candidate produces a body fix. Mobile fits require 20,000 km baseline and report geometry-derived covariance.",
      intelligence: [
        "Protocol-6 multi-objective collections are authoritative as described in contracts.objectives. The legacy singleton alias/settlement clauses below apply ONLY to explicitly configured one-relic fixtures; unrelated mobile evidence never invalidates a different body's commitment in three-relic matches.",
        "relic.anchored:{bearings,fix,lastReceivedAt,age,stale,identification,candidates} is the independent public-body survey stream; relic.mobile:{bearings,fix,lastReceivedAt,age,stale,identification} is the cargo stream.",
        "Each bearings array contains its last 64 delivered rays; relic.bearings is the last 64 mixed delivered rays. Rays contain observerId,apertureId,x,y,receivedAt,anchored,spectrum,spectrumSigma,bearing,sigma, never source truth.",
        "Channel lastReceivedAt and age are null without evidence; stale is false without evidence, otherwise age > 180 s. identification explains missing bearings/baseline, ambiguous public-body hypotheses or mobile-fit geometry; it can fail to refresh a retained historical fix.",
        "fix is null or a body estimate {kind:'body',bodyId,epoch,baseline,observations,confidence,age,stale}, or a mobile estimate {kind:'mobile',x,y,vx,vy,epoch,baseline,positionSigma,velocitySigma,observations,age,stale,projectedPositionSigma,uncertaintyBasis}. Fix age is measured from its retained epoch, not the channel's latest ray; stale means age > 180 s. Mobile projectedPositionSigma = positionSigma + age * velocitySigma (maxSpeed fallback if velocitySigma is absent); this is constant-velocity uncertainty growth, not a bound on unknown manoeuvres.",
        "Legacy relic.candidates aliases anchored.candidates. relic.fix and relic.identification select mobile once any mobile evidence is known, even if mobile.fix is null or stale, unless relic.settlement exists; otherwise they select anchored. Anchored evidence never clears the retained mobile fix.",
        "relic.settlement is null or {bodyId,confirmedAt,mobileEpoch,basis}: a conservative inference, not authenticated cargo or pickup. It requires a unique sustained anchored survey using only rays after the last mobile evidence, at least surveyDwell after that evidence, and a retained mobile trajectory crossing the surveyed body's surface from outside within 1800 s of the last mobile evidence, with projected sigma no larger than the body's radius. A mobile ray newer than confirmedAt clears settlement and restores mobile alias selection; the mobile stream is retained throughout.",
        "relic.signalState distinguishes unknown/anchored/mobile/aboard from accepted intelligence, not the latest ray: stale mobile remains mobile without settlement. relic.location prefers exact own-carrier navigation {kind:'own-carrier',shipId,x,y,vx,vy,epoch,positionSigma:0}; otherwise it is the selected historical fix with source:'delivered-sensor-estimate', or null.",
        "An empty local search is historical, not a permanent ban on that body. Renewed anchored rays cannot erase it. Only a conservative settlement inference from mobile evidence later than that search can mark relic.localSites[bodyId].supersededAt and supersededBy:'inferred-settlement', retaining the search history. Invalidated commitments still require explicit replanning.",
      ].join(" "),
      decisionPoints: `New delivered reachable contacts, relic fixes, qualified body surveys, operation evidence, cargo changes and own failures can interrupt after the${S.RULES.minimumCommanderWindow}s commander floor. A contact delivered only to the opponent grants you no contact notice. Multi-objective surveys interrupt independently by body ID; refreshing an already qualified body's epoch does not repeat the interrupt. Captains keep reacting in-turn under standing authority. Standing orders and mission clocks persist. Opponent-only reasons appear as other-side-decision, not leaked enemy evidence.`,
      rollout: "rollout reports requestedDuration (your request), agreedDuration (shorter request), actualDuration, shortenedByAgreement, interrupted and private-safe causes. rollout.deferred lists only your own interrupts deferred by minimumCommanderWindow, with original at and boundary deliveredAt epochs; opponent-only causes remain opaque other-side-decision. outcome reports the terminal winner/reason/time to BOTH players.",
      capture: `One abstract site per body, operated from low orbit: above surface, at most 160 km altitude and 8 km/s body-relative speed. ${S.RULES.excavationDwell} s excavation persists at site; ${S.RULES.captureDwell} s final coupling requires uninterrupted attendance. own[].extraction reports status, reason, action, changedAt and local work, never opponent IDs/progress. It summarizes the flight-bound capture module, or an independently working module when no flight binding exists; inventory[].captureState retains every individual mission. Independent module missions emit the same extraction signature as flight-bound work. status is working/coupling/contested/no-relic-found/cargo-acquired, or awaiting-evidence/paused/invalidated. complete means machine cycle, NOT successful pickup. A tied opposing pickup reports local coupling interference and requires disrupting attendance or local weapon support, never an arbitrary tiebreak. Only a completed local search learns no-relic-found. relic.localSites retains that side's empty search result and refutes its corresponding survey hypothesis, not a remote opponent's evidence. own[].captureTarget retains explicit independently surveyed body evidence; anchored.bodyEvidence retains separate delivered survey qualifications when the preferred fix changes. Absence/aging of new bearings alone does not contradict that commitment; spectral inconsistency, mobile cargo evidence or local empty search does. Invalidation stops the mission until explicitly replanned; it never silently resumes. extraction-state-changed is private and emitted once per status/reason transition; consequential result/invalid/paused transitions interrupt rollout. Free relic: 20 s within 100 km and 1 km/s. No synchronous orbit required. Prototype response-window tuning, not balanced travel-time equivalence.`,
      deception: "Automatic cloak-vessel and hide-identity protect self or a same-layer ally. Manual conceal splits power across up to seven concealBands and projectBands. Narrow beams strengthen signed displace and passive phantom project. Project emits from self with projectBands and bearingOffset (default drive/laser at +0.15 radians), without an active echo. Residual jam caps at 120. Transmit/receive cones, schedules, light delay and occlusion apply.",
      operations: "relic.operations reports delivered extraction activity, body hypothesis, observer and evidence age, not successful enemy pickup or excavation progress. New activity and meaningful survey threshold transitions interrupt once, not on each refresh.",
      destruction: "Relic survives carrier/capture-module loss and inherits carrier velocity. Simultaneous opposing pickups remain contested.",
      encounters: "New delivered reachable contacts merit a private decision notice. Reachability checks estimated relative velocity and acceleration over120s against nominal laser reach2,000km and uncertainty; it does not certify weapon eligibility or an enemy identity. Captains use their delivered evidence within the turn. Unchanged ships retain queued orders and clocks.",
      contactProvenance: "Contact sourceId and sensorSourceId identify the OWN sensor vessel that measured the evidence, not the unidentified target. ownerId is the receiving controller. Own IDs here are expected for both teams, including relayed enemy tracks. Authenticated allies are excluded from enemy measurements; stray beams/blasts can still physically hit allies.",
      transitionFailure: "Commands/receipts persist before background execution; resolving:true serves cached private accepted views. Failure restores the accepted save and preserves sealed commands/provider results under an operator pause. Do not resubmit sealed commands. After repair, clearing that pause retries only the interrupted window. SAVE_RESTORE_FAILED and RECOVERY_PERSIST_FAILED block mutations until storage is repaired. CONTACT_CAPACITY also pauses for operator review. No partial physics is accepted.",
      resolving: "When resolving:true, poll without resealing. In fixed planning it also covers sleeping through the opponent's private decision; the view stays at your own last accepted boundary. Own wakes are observable at once with saved:false while the boundary is written. Validation and seals wait for that save; a failed save returns the match to its last durable boundary and pauses it for an operator.",
      systems: "Patches to sensor, shield, deceiver and laser standing orders; use flight, not systems.navigation, for navigation. Sensor auto mode may narrow the configured aperture to focusWidth (default 0.7 rad) around an existing delivered track, including retained stale tracks; use fixed mode for a deliberate survey aperture. Beacon reception is passive radiation even with active:true; pointing and occlusion still matter. Explicit per-module sensor/deceiver groups use the same physical module IDs as tactical play. Validate newly changed target references (and newly activated tracking or reassigned groups) against that receiving ship's delivered contacts or permitted own allies. Unchanged aging references in standing orders do not block unrelated patches or require resetting those orders.",
      shieldTiming: "Read systemEnums for legal system modes and strategies. enabled:false always lowers the shield. steady holds it raised; cycle follows schedule:{period:1..120,duty:0..1,phase:0..120} in seconds, e.g. {strategy:'cycle',schedule:{period:4,duty:0.5,phase:0}} raises it for the first two seconds of each four-second cycle. sensor/deceiver sync-open lowers it while that system's scheduled activity is on; sync-closed raises it during that activity. Both require syncSystem:'laser'|'sensor'|'deceiver'; sensor/deceiver additionally require an installed syncGroupId. {strategy:'sync-open',syncSystem:'laser'} instead stays raised and lowers only for each actual emitted pulse; withheld fire keeps it raised. No guarantee of safe firing or protection.",
      replay: "Schema6 saves retain latest and previous complete accepted boundaries, durable commands/receipts, bounded recorded provider results and a plain build identifier; old archive files remain untouched but are unsupported. stateHash identifies the accepted save revision, not a full-state commitment. Live render capture publishes accepted revisions without physics replay/proof gates; missing spans retain available prefixes and label gaps. All developer checks/proofs/reconstruction/metrics/experiments default off.",
    },
    defaultSystems: require("./game-model.js").defaultOrders(),
  };
}
// These are verified JSON-data bases, not mutable engine state. Do not serialize
// the combined runtime record: a continuation contains the base AND live world.
function cloneWorld(world, game) {
  const checkpoint = world.engagement?.runnerCheckpoint;
  if (!checkpoint) return cloneJSON(world);
  const copy = cloneJSON({ ...world, engagement: { ...world.engagement, runnerCheckpoint: null } });
  copy.engagement.runnerCheckpoint = checkpoint;
  return copy;
}
async function replayRecord(saved, game, { onInitialState } = {}) {
  if (saved.schemaVersion === 5 && (!saved.continuation ||
    hash(saved.initialState) !== saved.continuation.stateHash || hash(saved.initialPending) !== saved.continuation.pendingHash))
    throw new Error("Continuation checkpoint hash mismatch.");
  const world = saved.schemaVersion === 5 ? cloneWorld(saved.initialState, game) :
    game.create(saved.seed, saved.relicSeed, saved.objectiveOptions || {});
  const pending = saved.schemaVersion === 5 ? game.clone(saved.initialPending) : { a: null, b: null };
  if (saved.schemaVersion === 5) onInitialState?.(world);
  return replayActions(saved, game, world, pending);
}
async function replayActions(saved, game, world, pending, from = 0, to = saved.history.length) {
  for (let index = from; index < to; index++) {
    const action = saved.history[index];
    // Older pinned engines may normalize inputs in place; the journal is immutable.
    if (action.phase === "concession") game.concede(world, action.side, { phase: action.fromPhase, turn: action.turn });
    else if (action.phase === "deployment") game.deploy(world, action.side, game.clone(action.plan));
    else {
      pending[action.side] = game.clone(action.resolvedCommand ?? action.command);
      if (pending.a && pending.b) {
        if (saved.resolutionPending && index === saved.history.length - 1) break;
        for (const side of ["a", "b"]) game.applyCommands(world, side, pending[side]);
        const duration = defaultDuration(game, world);
        await game.advance(world, Math.min(pending.a.duration ?? duration, pending.b.duration ?? duration),
          saved.captainDecisions ? { entries: saved.captainDecisions, replay: true,
            recordedStrategy: saved.captainStrategy } : undefined);
        pending.a = pending.b = null;
      }
    }
  }
  if (to === saved.history.length && saved.resolutionPending &&
      (world.decisionCadence !== "fixed-planning" && saved.resolutionPolicy !== "background-v1" &&
        !saved.officerWorkBudgetRequirement || !pending.a || !pending.b))
    throw new Error("Invalid pending fixed-planning resolution.");
  return { world, pending };
}
function createSystemService({ logDir, captureBuild, atomicJSON, model, captainStrategy, captainTimeoutMs, captainAckConfigured,
  staffOfficer, onStorageWrite, resourceRecorder,
  officerWorkBudget, onOfficerWorkBudget, recoverOfficerWorkBudget, liveReplay, onLiveReplay, isManagedOpponent,
  backgroundResolution = false, onOperatorAlarm, truthLedger, onTruthLedgerError, devFlags: flags = {}, saveFault,
  planningClockSource = { now: Date.now, setTimeout, clearTimeout } }) {
  setDevFlags({ checks: false, proof: false, replay: false, metrics: false, experiment: false, ...flags });
  if (typeof backgroundResolution !== "boolean") throw new TypeError("backgroundResolution must be boolean.");
  if (onOperatorAlarm !== undefined && typeof onOperatorAlarm !== "function") throw new TypeError("onOperatorAlarm must be a function.");
  const live = require("./replay-live.cjs").createLiveReplay({ logDir, config: liveReplay ?? true, onEvent: onLiveReplay });
  const loadGame = model ? () => model : () => live.load(__dirname);
  const validatedSeals = new WeakMap();
  if (onStorageWrite !== undefined && typeof onStorageWrite !== "function") throw new TypeError("onStorageWrite must be a function.");
  if (resourceRecorder !== undefined && (!resourceRecorder || typeof resourceRecorder !== "object" ||
      typeof resourceRecorder.recordTurn !== "function")) throw new TypeError("resourceRecorder must provide recordTurn.");
  if (captainStrategy || captainTimeoutMs !== undefined)
    require("./captain-model.js").createRuntime({ strategy: captainStrategy, timeoutMs: captainTimeoutMs });
  const { createBoundaryStore, SCHEMA } = require("./boundary-store.cjs");
  const store = createBoundaryStore(logDir,
    { fault: saveFault, metrics: devFlags.metrics || !!onStorageWrite });
  const truth = devFlags.metrics && truthLedger ?
    require("./truth-ledger-store.cjs").createTruthLedger({ logDir, config: truthLedger, onError: onTruthLedgerError }) :
    { open() {}, close: async () => {}, flush: async () => {}, status: () => ({ status: "disabled" }) };
  const planningCompiler = require("./captain-planning.cjs").createPlanningCompiler({ logDir, strategy: captainStrategy, write: atomicJSON });
  const watchReviewer = require("./captain-watch-review.cjs").createWatchReviewer({ strategy: captainStrategy });
  const watchReviewProjections = new WeakMap();
  function attachTruth(e) {
    if (!devFlags.metrics || !truthLedger || !e.game.attachTruthLedger) return;
    e.truth ||= truth.open({ matchId: e.saved.id, buildId: e.saved.buildId,
      scenario: e.saved.objectiveOptions?.scenario || "relic-run", seed: e.saved.seed,
      sourceCommit: sourceCommit(), startTime: e.world.time, startTurn: e.world.turn });
    e.game.attachTruthLedger(e.world, e.truth);
  }
  let commitIdentity;
  function sourceCommit() {
    if (commitIdentity !== undefined) return commitIdentity;
    try { commitIdentity = require("node:child_process").execFileSync("git", ["rev-parse", "HEAD"],
      { cwd: __dirname, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { commitIdentity = null; }
    return commitIdentity;
  }
  const officerStore = devFlags.experiment ? require("./officer-work-store.cjs").createOfficerWorkStore({ logDir, config: officerWorkBudget,
    onEvent: onOfficerWorkBudget, recoverInterrupted: recoverOfficerWorkBudget, writeJSON: atomicJSON }) :
    { configured: false, assertEngine() {} };
  const entries = new Map(), queues = new Map(), loading = new Map();
  const operatorFailures = require("./operator-failure.cjs").createOperatorFailures(logDir);
  let closing = false, closePromise;
  function recordHistory(entry, owner = entry) {
    if (entry.saved.resolutionPending) return;
    owner.recordedHistory ||= Object.fromEntries(["a", "b"].map(side => [side, createRecordedHistory({
      directory: path.join(logDir, "recorded-history", entry.saved.id, side),
    })]));
    if (owner.historyIdentity === entry.saved.stateHash) return;
    owner.historyIdentity = entry.saved.stateHash;
    for (const side of SIDES) if (entry.world.phase !== "planning" || awaiting(entry.world, side)) owner.recordedHistory[side].record({
      identity: entry.world.planningSchedule ? `${entry.saved.id}:${playerRevision(entry, side)}` : entry.saved.stateHash,
      time: entry.world.time, turn: sideTurn(entry.world, side), phase: entry.world.phase,
      observation: () => projection(entry, side, owner).full,
    });
  }
  const physicalStorage = new Map();
  let creating = 0;
  const filename = id => path.join(logDir, "matches", id + ".json");
  const telemetryError = (...args) => { try { console.error(...args); } catch {} };
  async function save(saved, kind, entry) {
    await store.update(saved);
    physicalStorage.set(saved.id, { head: `${saved.id}:${saved.boundary?.latest.revision || 0}`,
      records: { history: saved.history } });
  }
  function reportTurn(entry, timing) {
    if (entry.turnStorage) {
      entry.turnStorage.nonOfficerResidenceMs += timing.nonOfficerResidenceMs;
      const { turn, ...measured } = entry.turnStorage;
      // A shrinking archive is measured but the recorder currently accepts only nonnegative values.
      if (measured.archiveGrowthBytes < 0) delete measured.archiveGrowthBytes;
      if (resourceRecorder) {
        try { require("./resource-monitor.cjs").recordSafely(resourceRecorder, "recordTurn", measured, {
          turn: timing.turn, simulatedSeconds: timing.actualDurationSeconds, completedAt: Date.now(), matchId: entry.saved.id }); }
        catch { telemetryError("Operator turn resource reporting failed after a durable commit; the mutation remains accepted."); }
      }
    }
    if (timing.status === "accepted") delete entry.turnStorage;
  }
  // Engine operator alarms are bounded per execution and never enter saved
  // state, observations or replay; a failing sink cannot fail the turn.
  const operatorAlarmsPerExecution = 32;
  function operatorAlarm(e, alarm, { force = false } = {}) {
    const budget = e.operatorAlarmBudget ||= { emitted: 0, suppressed: 0 };
    if (!force && budget.emitted >= operatorAlarmsPerExecution) { budget.suppressed++; return; }
    if (!force) budget.emitted++;
    const event = { ...alarm, matchId: e.saved.id, turn: e.world.turn, at: alarm.at ?? null };
    try {
      if (onOperatorAlarm) onOperatorAlarm(event)?.catch?.(() => telemetryError("Operator alarm sink failed.", { matchId: e.saved.id }));
      else telemetryError("Operator alarm:", JSON.stringify(event));
    } catch { telemetryError("Operator alarm sink failed.", { matchId: e.saved.id }); }
  }
  function finishOperatorAlarms(e) {
    const budget = e.operatorAlarmBudget;
    delete e.operatorAlarmBudget;
    if (budget?.suppressed) operatorAlarm(e, { v: 1, producer: "system.operatorAlarm", type: "alarms-coalesced",
      suppressed: budget.suppressed, emitted: budget.emitted }, { force: true });
  }
  // A runaway evidence fence deterministically recurs from the same boundary
  // and orders, so it pauses the match for an operator instead of inviting a
  // resubmission that would restore and fail again.
  function operatorPauseFailure(pause) {
    if (pause.code === "OPERATOR_HOLD") return { code: pause.code, turn: pause.turn, operatorPaused: true,
      message: "An operator placed this match on hold. Planning clocks are stopped.",
      recovery: "Wait for the operator to lift the hold; your draft and planning bank are unchanged." };
    if (pause.code === "TRANSITION_FAILED" && pause.cause === "CAPTAIN_CONFIGURATION")
      return { code: pause.code, cause: pause.cause, turn: pause.turn, operatorPaused: true,
        message: "Execution failed; the accepted boundary, sealed commands and provider results are retained.",
        recovery: "Restore the captain strategy, reflex delegation and watch-absent routing pinned to the sealed window before resuming." };
    return { code: pause.code, turn: pause.turn, operatorPaused: true,
      message: "Execution stopped at an engine safety limit. The last planning boundary was restored and the match is paused for operator review.",
      recovery: "Do not resubmit. No partial execution was accepted; an operator must review this match before play can continue." };
  }
  function pauseForContactCapacity(e, error) {
    e.saved.operatorPause = { code: "CONTACT_CAPACITY", turn: e.world.turn, time: e.world.time, pausedAt: new Date().toISOString() };
    e.transitionFailure = operatorPauseFailure(e.saved.operatorPause);
    operatorAlarm(e, { v: 1, producer: "combat.contactCapacity", type: "contact-capacity", state: "hard-limit",
      ...(error.operatorContext || {}) }, { force: true });
  }
  function assertOfficerExecution(e) {
    if (e.transitionFailure?.code === "OFFICER_OWNERSHIP_BLOCKED" || e.transitionFailure?.officerWorkBlocked)
      throw fail("Officer ownership cleanup requires operator reconciliation before new orders.", 409);
    officerStore.assertEngine(e.game, e.saved.officerWorkBudgetRequirement);
    if (officerStore.configured && typeof (captainStrategy || e.game.Captains?.algorithms)?.workDemand !== "function")
      throw e.game.Captains.fail("CAPTAIN_CONFIGURATION", "Configured officer work requires a budget-aware strategy.");
  }
  async function prepareOfficers(e) {
    if (!e.officerExecution) return;
    const stateHash = devFlags.proof ? await hashJSONAsync(e.world) :
      tokenHash(`${e.saved.id}:${e.saved.boundary.latest.revision}:${e.world.turn}:${e.world.time}`);
    await e.officerExecution.prepareAcceptance({ turn: e.world.turn, time: e.world.time, stateHash });
    e.officerPrepared = { world: e.world, stateHash };
  }
  async function closeOfficers(e, committed = false) {
    const session = e.officerExecution;
    if (!session) return;
    try { await session.close(); }
    catch (error) {
      if (!committed) throw error;
      if (e.transitionFailure) {
        telemetryError("Restored boundary remains saved; required officer storage or ownership needs operator attention.", { code: error.code });
        e.transitionFailure = { ...e.transitionFailure, cause: e.transitionFailure.cause || error.code, officerWorkBlocked: true,
          recovery: "The accepted boundary was restored. Reconcile required officer storage and stopped-provider ownership before new orders." };
        return;
      }
      telemetryError("Accepted execution remains saved; officer ownership cleanup needs operator attention.", { code: error.code });
      e.transitionFailure = { code: "OFFICER_OWNERSHIP_BLOCKED", turn: e.world.turn,
        message: "Execution was saved, but officer ownership cleanup requires operator attention.",
        recovery: "Do not submit further orders until operator ownership and required checkpoint storage are reconciled." };
    } finally { delete e.officerExecution; delete e.officerPrepared; }
  }
  function captainWindowPolicy(strategy, builtin) {
    return { coreReflexes: strategy.coreReflexes === true, watchAbsentLocal: strategy !== builtin &&
      !!require("./officer-policy.cjs").watchAbsentCapabilities(strategy.decide) };
  }
  const matchCaptainStrategy = e => e.saved.captainStrategy?.builtin === true ?
    e.game.Captains.algorithms : captainStrategy || e.game.Captains.algorithms;
  function sealedCaptainStrategy(e) {
    if (!e.game.Captains) return null;
    const strategy = matchCaptainStrategy(e);
    const expected = e.saved.captainStrategy;
    if (expected && (expected.id !== strategy.id || expected.version !== strategy.version ||
        expected.builtin !== undefined && expected.builtin !== (strategy === e.game.Captains.algorithms)))
      throw e.game.Captains.fail("CAPTAIN_CONFIGURATION", "Restore this match's configured captain strategy before executing another turn.");
    const policy = captainWindowPolicy(strategy, e.game.Captains.algorithms), pinned = e.saved.captainWindow;
    if (pinned?.coreReflexes !== policy.coreReflexes || pinned?.watchAbsentLocal !== policy.watchAbsentLocal)
      throw e.game.Captains.fail("CAPTAIN_CONFIGURATION", "Restore the reflex delegation and watch-absent routing pinned by these sealed commands.");
    return { strategy, ...policy };
  }
  async function captainOptions(e, policy) {
    if (!policy) return undefined;
    const { strategy } = policy;
    assertOfficerExecution(e);
    if (officerStore.configured) e.officerExecution = await officerStore.open({ saved: e.saved, world: e.world, game: e.game,
      async installRequirement(requirement) {
        if (e.saved.officerWorkBudgetRequirement &&
            hash(e.saved.officerWorkBudgetRequirement) === hash(requirement)) return;
        const saved = { ...e.saved, officerWorkBudgetRequirement: requirement };
        await save(saved, "officer-budget-requirement", e); e.saved = saved;
      } });
    const journal = strategy === e.game.Captains.algorithms ? null : await store.captainJournal(e.saved);
    return { ...policy, timeoutMs: captainTimeoutMs, matchId: e.saved.id,
      ...(e.officerExecution ? { onExecutionWindow: e.officerExecution.onExecutionWindow,
        workBudgetFor: e.officerExecution.workBudgetFor } : {}),
      entries: [...(e.saved.captainDecisions || []), ...(journal?.records || [])],
      onTiming(timing) {
        if (!e.executionTiming) return;
        e.executionTiming.officerMs += timing.elapsedMs;
        e.executionTiming.reviews += timing.reviews;
        e.executionTiming.urgentReviews += timing.urgentReviews;
        e.executionTiming.elidedReviews += timing.elidedReviews || 0;
        if (timing.suppressedWakes?.length) {
          e.executionTiming.suppressedCaptainWakes = (e.executionTiming.suppressedCaptainWakes || 0) + timing.suppressedWakes.length;
          e.executionTiming.suppressedCaptainWakeSamples = [
            ...(e.executionTiming.suppressedCaptainWakeSamples || []), ...timing.suppressedWakes].slice(-24);
        }
      },
      onContinuationStop(stop) {
        // Gameplay feedback, not metrics: retained whether or not timing is recorded.
        e.continuationStop = stop;
        if (e.executionTiming) e.executionTiming.continuationStop = stop;
      },
      onOperatorAlarm(alarm) { operatorAlarm(e, alarm); },
      async recordProvider(records) {
        const bytes = await journal.append(records);
        if (e.executionTiming) e.executionTiming.incrementalRecordingBytes += bytes;
        await saveFault?.("provider-recorded", { id: e.saved.id, turn: e.world.turn });
      } };
  }
  async function restoreBoundary(game, { world, modules, native }) {
    const version = world.rules?.version ?? world.rulesVersion;
    if (!OrdinaryRules.forVersion(version))
      throw Object.assign(fail(`Unsupported saved rules version ${version}. ${OrdinaryRules.versionError}`, 409), { code: "SAVE_SCHEMA" });
    PatternInstances.restore(world);
    Squadrons.restore(world);
    if (world.strikes && !game.restoreStrikePlans)
      throw Object.assign(fail("The saved build does not support strike plans.", 409), { code: "SAVE_PATTERN_SCHEMA" });
    await BoundaryState.restore(world, modules);
    require("./fleet-intelligence.js").settleBubbles?.(world);
    if (native) await game.restoreRuntime(world, native);
    if (world.strikes) game.restoreStrikePlans(world);
    game.trimSystemHistories?.(world);
  }
  // The accepted snapshot (native export, module capture and the synchronous
  // head-frame encode) is taken before anyone can observe the new boundary.
  // With `background`, gzip, file I/O, fsync and manifest publication continue
  // after return; `durable` settles when the manifest names the new save.
  async function persist(entry, measurementEntry = entry, { unchangedWorld = false, background = false } = {}) {
    const game = entry.game || measurementEntry.game;
    entry.saved.phase = entry.world.phase; entry.saved.turn = entry.world.turn;
    entry.saved.mode = entry.world.mode; entry.saved.time = entry.world.time;
    if (!unchangedWorld || !entry.saved.boundary) {
      const started = devFlags.metrics || onStorageWrite ? performance.now() : null;
      const native = entry.world.engagement ? await game.exportRuntime(entry.world) : null;
      const modules = await BoundaryState.capture(entry.world);
      if (devFlags.proof) entry.saved.devProof = await hashJSONAsync(entry.world);
      else delete entry.saved.devProof;
      const revision = (entry.saved.boundary?.latest.revision || 0) + 1;
      if (entry.world.phase === "planning" && entry.world.planningSchedule) entry.saved.planningStartRevision ??= revision;
      if (entry.world.phase === "complete") delete entry.saved.sleepingObservations;
      const encoded = store.encode({ world: require("./system-battle.js").saveView(entry.world, native), native, modules,
        buildId: entry.saved.buildId, pending: entry.pending || measurementEntry.pending }, revision);
      const snapshotMs = started === null ? null : performance.now() - started;
      entry.saved.stateHash = `${entry.saved.id}:${revision}`;
      const durable = (async () => {
        const metrics = await store.publish(entry.saved, encoded);
        metrics.snapshotMs = snapshotMs;
        metrics.totalElapsedMs = started === null ? null : performance.now() - started;
        if (metrics.retentionWarning)
          telemetryError("Accepted boundary saved; an older save could not be retired.", { code: metrics.retentionWarning });
        measurementEntry.lastSave = metrics;
        try {
          onStorageWrite?.({ matchId: entry.saved.id, kind: "boundary", ...metrics, committed: true })?.catch?.(() => {});
        } catch {}
        persisted(entry, measurementEntry);
      })();
      durable.catch(() => {});
      if (background) return { revision, durable };
      await durable;
      return { revision };
    }
    await save(entry.saved, "state", measurementEntry);
    persisted(entry, measurementEntry);
    return { revision: entry.saved.boundary.latest.revision };
  }
  function persisted(entry, measurementEntry) {
    const revision = entry.saved.boundary.latest.revision;
    measurementEntry.durability = { ...measurementEntry.durability, acceptedRevision: revision, durableRevision: revision,
      state: "durable", durableAt: new Date().toISOString() };
    delete measurementEntry.durability.savingSince;
    physicalStorage.set(entry.saved.id, { head: entry.saved.stateHash, records: { history: entry.saved.history } });
    attachTruth(measurementEntry);
    const sink = measurementEntry.truth;
    if (sink) {
      for (const accepted of entry.saved.history.slice(measurementEntry.truthHistoryLength || 0)) {
        const { hypotheses, ...command } = accepted.command || {};
        sink.event(measurementEntry.truthSealTimes?.get(`${accepted.phase}:${accepted.side}:${accepted.turn}`) ?? entry.world.time,
          accepted.phase === "orders" ? "order-sealed" : `accepted-${accepted.phase}`,
          { side: accepted.side, turn: accepted.turn ?? entry.world.turn, command: accepted.command ? command : null });
      }
      measurementEntry.truthSealTimes?.clear();
      measurementEntry.truthHistoryLength = entry.saved.history.length;
      if (!entry.saved.resolutionPending) sink.accept(entry.world);
    }
    recordHistory({ ...entry, game: entry.game || measurementEntry.game }, measurementEntry);
    live.accept({ ...entry, game: entry.game || measurementEntry.game }, physicalStorage.get(entry.saved.id).head);
  }
  async function load(id, offThread = backgroundResolution) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw fail("Invalid match ID.");
    if (entries.has(id)) return entries.get(id);
    if (loading.has(id)) return loading.get(id);
    const promise = (async () => {
      const { saved, state: boundary } = await store.read(id);
      if (saved.kind !== "system-match" || boundary.buildId !== saved.buildId ||
          saved.preset !== undefined && (!Tutorial.isTutorialPreset(saved.preset) ||
            saved.tutorialPolicyVersion !== DrillDirector.VERSION)) {
        await store.release(id);
        throw Object.assign(fail("Unsupported or mixed boundary save.", 409), { code: "SAVE_SCHEMA" });
      }
      const world = boundary.world;
      const pending = pendingOrders(saved, world);
      const game = loadGame(), policy = require("./system-policy.js");
      try { await restoreBoundary(game, boundary); }
      catch (error) {
        await store.release(id);
        throw error;
      }
      saved.stateHash = `${id}:${saved.boundary.latest.revision}`;
      const entry = { saved, game, policy, world, pending,
        ...(saved.operatorPause ? { transitionFailure: operatorPauseFailure(saved.operatorPause) } : {}) };
      physicalStorage.set(id, { head: saved.stateHash, records: { history: saved.history } });
      entries.set(id, entry);
      attachTruth(entry); entry.truthHistoryLength = saved.history.length;
      if (saved.phase !== "complete") live.attach(entry, false);
      recordHistory(entry);
      if (saved.resolutionPending && !saved.operatorPause) await startResolution(entry);
      else scheduleLocalDecision(entry);
      clockSync(entry);
      return entry;
    })();
    loading.set(id, promise);
    try { return await promise; } finally { loading.delete(id); }
  }
  function projection(e, side, owner = e) {
    const sleeping = e.world.phase === "planning" && e.saved.sleepingObservations?.[side];
    if (sleeping) return sleepingProjection(sleeping);
    if ((owner.resolving || owner.restoreFailure) && owner.acceptedProjections &&
        e.saved.stateHash === owner.acceptedSaved?.stateHash) return owner.acceptedProjections[side];
    owner.observations ||= {};
    let cached = owner.observations[side];
    if (cached?.world === e.world && cached.hash === e.saved.stateHash) return cached;
    const observation = e.game.observe(e.world, side);
    if (e.saved.preset === Tutorial.PRESET_ID && side === "a" && observation.phase === "deployment" && !e.world.plans.a)
      observation.plan = Tutorial.SUGGESTED_FLEET(observation);
    if (observation.phase === "planning") {
      const hypotheses = e.saved.history.findLast(h => h.side === side && h.phase === "orders" &&
        h.turn < observation.turn && h.command.hypotheses !== undefined)?.command.hypotheses;
      if (hypotheses?.length) observation.hypotheses = hypotheses.map(row => ({ ...row }));
    }
    if (typeof e.game.Captains?.routingStatus === "function") {
      const strategy = matchCaptainStrategy(e);
      for (const ship of observation.own || []) {
        ship.officerRouting = e.game.Captains.routingStatus(ship, strategy.capabilities || { choice: false, conversation: false });
        ship.officerRouting.available.planningCompiler = ship.officerRouting.available.conversation && typeof strategy.decide === "function";
      }
    }
    if (observation.rollout) {
      const last = e.saved.history.findLast(h => h.side === side && h.phase === "orders" && h.turn === observation.turn - 1);
      observation.rollout.requestedDuration ??= (last?.command.duration ?? observation.rollout.defaultDuration) *
        (e.world.decisionCadence === "fixed-planning" ? last?.command.continueWindows ?? 1 : 1);
      if (!e.world.planningSchedule)
        observation.rollout.shortenedByAgreement = observation.rollout.requestedDuration > observation.rollout.agreedDuration;
      if (!e.world.planningSchedule && observation.decisionCadence === "fixed-planning" && !observation.rollout.interrupted &&
          observation.rollout.actualDuration < observation.rollout.agreedDuration - 1e-8 && observation.phase !== "complete") {
        const stop = e.saved.continuationStop?.turn === e.world.turn - 1 ? e.saved.continuationStop : null;
        observation.rollout.causes = stop ? stop.causes.filter(c => !c.side || c.side === side)
          .map(({ side: owner, ...cause }) => cause) : [{
            reason: "continuation-boundary",
            message: "Quiet continuation ended at a planning boundary; this source-pinned run did not retain its specific trigger.",
          }];
        if (!observation.rollout.causes.length) observation.rollout.causes = [{
          reason: "other-side-decision", message: "The other side received a significant change; its observations remain private.",
        }];
      }
      if (observation.turnReport?.rollout) observation.turnReport.rollout = observation.rollout;
    }
    const clock = owner.saved.planningClock;
    const flagFall = clock && observation.turnReport && clock.history.findLast(h => h.side === side && h.outcome === "flag-fall");
    if (flagFall && flagFall.turn === observation.turn - 1) observation.turnReport.planningClock = { flagFall: Clock.flagFallReport(flagFall) };
    cached = { world: e.world, hash: e.saved.stateHash, full: observation, compact: Observation.compact(observation) };
    owner.observations[side] = cached;
    return cached;
  }
  const sleepingProjections = new WeakMap();
  function sleepingProjection(snapshot) {
    let projected = sleepingProjections.get(snapshot);
    if (!projected) {
      projected = { full: snapshot, compact: Observation.cache(Observation.compact(snapshot)) };
      sleepingProjections.set(snapshot, projected);
    }
    return projected;
  }
  function state(entry, side, full = false) {
    const sleeping = entry.resolving ? entry.resolutionViews?.[side] :
      entry.world.phase === "planning" && entry.saved.sleepingObservations?.[side];
    if (sleeping) return sleepingProjection(sleeping)[full ? "full" : "compact"];
    const e = entry.resolving || entry.restoreFailure ?
      { ...entry, saved: entry.acceptedSaved, world: entry.resolutionWorld } : entry;
    const projected = projection(e, side, entry), durability = entry.durability;
    const unsaved = ["saving", "restoring"].includes(durability?.state) && !entry.resolving;
    const voiceAvailable = e.saved.controllers[side] === "external" && !e.saved.automatedSides?.includes(side);
    const acknowledgements = captainAckConfigured && voiceAvailable && captainAckConfigured(e.saved);
    const key = [projected, e.pending.a, e.pending.b, e.transitionFailure, !!e.resolving, e.saved.continuation,
      unsaved, e.saved.boundary, voiceAvailable, acknowledgements];
    const previous = projected[full ? "fullState" : "state"];
    const clock = clockView(entry, e, side);
    const withClock = value => {
      if (!entry.watchReviewStopped && value.phase === "planning" && !value.submitted && !value.resolving && !value.operatorPaused) {
        const reviews = watchReviewer.snapshot({ matchId: value.matchId, side, boundaryRevision: value.boundaryRevision });
        if (Object.keys(reviews).length) {
          let cached = watchReviewProjections.get(value);
          if (cached?.reviews !== reviews) {
            const observation = { ...value, own: value.own.map(ship => Object.hasOwn(reviews, ship.id) ?
              { ...ship, captain: { ...ship.captain, watchReview: reviews[ship.id] } } : ship) };
            if (!full) Observation.cache(observation);
            cached = { reviews, observation };
            watchReviewProjections.set(value, cached);
          }
          value = cached.observation;
        }
      }
      return clock ? Observation.extend(value, "planningClock", clock) : value;
    };
    if (previous && key.every((part, i) => part === previous.key[i])) return withClock(previous.value);
    const simulation = Tutorial.getSimulation(e.saved.preset);
    const value = { matchId: e.saved.id, buildId: e.saved.buildId, ...(full ? projected.full : projected.compact),
      preset: e.saved.preset || null, voiceAvailable,
      ...(acknowledgements !== undefined ? { captainCapabilities: { acknowledgements } } : {}),
      ...(simulation?.predeployed ? { simulation } : {}),
      boundaryRevision: e.world.planningSchedule ? playerRevision(e, side) :
        unsaved ? durability.acceptedRevision : e.saved.boundary?.latest.revision ?? null,
      saved: !!e.saved.boundary && !unsaved,
      operatorPaused: !!e.saved.operatorPause || !!e.restoreFailure,
      ...(side === "a" && e.saved.controllers.b === "external" && !e.saved.patternTest ? { canInvitePlayerB: true } : {}),
      ...(e.saved.continuation ? { continuation: e.game.clone(e.saved.continuation) } : {}),
      readiness: Object.fromEntries(SIDES.map(s => [s, e.world.phase === "deployment" ? !!e.world.plans[s] :
        (!e.world.planningSchedule || s === side) && !!e.pending[s]])),
      submitted: e.world.phase === "deployment" ? !!e.world.plans[side] : !!e.pending[side],
      ownPending: withoutInstall(e.game.normalizeCaptainBriefings?.(e.pending[side]) ?? e.pending[side]) ?? null,
      patternSorties: e.saved.patternSorties === true,
      ...(e.saved.patternTest?.side === side ? { patternTest: e.saved.patternTest } : {}),
      transitionFailure: e.transitionFailure && e.world.planningSchedule ?
        { ...e.transitionFailure, turn: sideTurn(e.world, side) } : e.transitionFailure || null,
      ...(e.world.decisionCadence === "fixed-planning" || e.resolving ? { resolving: !!e.resolving } : {}) };
    if (!full) Observation.cache(value);
    projected[full ? "fullState" : "state"] = { key, value };
    if (!entry.watchReviewStopped && e.game.Captains) watchReviewer.schedule({ matchId: value.matchId, side, matchStrategy: matchCaptainStrategy(e),
      observation: full ? value : { ...value, own: projected.full.own, contacts: projected.full.contacts } });
    return withClock(value);
  }
  const rejectionFile = (id, side, requestHash) =>
    path.resolve(logDir, "submission-receipts", id, side, requestHash + ".json");
  async function recordRejection(id, side, action, body, error) {
    const requestHash = hash(body), file = rejectionFile(id, side, requestHash);
    try { await fs.access(file); return; } catch (existing) { if (existing.code !== "ENOENT") throw existing; }
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await atomicJSON(file, { action, turn: body.turn ?? null, hash: requestHash,
      accepted: false, rejected: true, error: {
        code: error.code, message: error.message, issues: error.issues || [],
        recovery: "Read this rejection, revise the draft, validate it, then explicitly seal. Do not retry the rejected payload.",
      } });
    await syncFile(file);
    for (let directory = path.dirname(file); ; directory = path.dirname(directory)) {
      await syncDirectory(directory);
      if (directory === path.resolve(logDir)) break;
    }
  }
  const privateReads = new Set(["inspect", "history", "receipt", "captain-ack-orders", "captain-status"]);
  async function readAction(e, side, action, body) {
    if (action === "captain-status") {
      const observation = state(e, side);
      const { ownShips } = require("./captain-ack.cjs"), { kinds, collect, selector } = require("./captain-comms.js");
      if (Object.keys(body).some(key => !["reports", "turn"].includes(key)) ||
          !Number.isSafeInteger(body.turn) || body.turn < 0 ||
          !Array.isArray(body.reports) || body.reports.length < 1 || body.reports.length > 2 ||
          body.reports.some(row => !row || Object.keys(row).some(key => !["shipId", "kind", "at", "contactId"].includes(key)) ||
            typeof row.shipId !== "string" || !kinds.includes(row.kind) ||
            row.at !== null && !Number.isFinite(row.at) ||
            row.contactId !== null && (typeof row.contactId !== "string" || !row.contactId.length || row.contactId.length > 256) ||
            row.kind === "new-contact" && row.contactId === null))
        throw fail("Expected the accepted turn and one or two exact private report selections.");
      ownShips(observation, body.reports.map(row => row.shipId));
      const turn = observation.turn;
      if (body.turn !== turn || observation.resolving || observation.submitted ||
          !observation.captainCapabilities?.acknowledgements || observation.turnReport?.endTime !== observation.time)
        return { observation, turn, ships: [] };
      const contactIds = new Map(body.reports.filter(row => row.kind === "new-contact").map(row => [row.shipId, row.contactId]));
      const candidates = collect(observation, undefined, undefined, contactIds);
      const ships = body.reports.map(requested => candidates.find(row => {
        const choice = selector(row);
        return choice.shipId === requested.shipId && choice.kind === requested.kind &&
          choice.at === requested.at && choice.contactId === requested.contactId;
      })).filter(Boolean);
      return { observation, turn, ships };
    }
    if (action === "captain-ack-orders") {
      const observation = state(e, side);
      const turn = body.turn ?? (observation.ownPending ? observation.turn : observation.turn - 1);
      if (turn < 0 || turn < observation.turn - 1 || turn > observation.turn) return { observation, turn };
      const history = physicalStorage.get(e.saved.id)?.records.history || e.saved.history;
      const prior = history.findLast(row => row.phase === "orders" && row.side === side && row.turn === turn);
      return { observation, turn, orders: prior?.command ?? (turn === observation.turn ? observation.ownPending : null) };
    }
    if (action === "inspect") {
      const play = require("./play-state.js"), view = play.commander(state(e, side, true));
      if (body.kind === "pattern" && (view.source.patternSorties || view.source.strikePresets)) {
        if (Object.keys(body).some(k => !["kind", "id", "facet", "cursor", "snapshotId"].includes(k)) ||
            body.id !== undefined && typeof body.id !== "string" ||
            body.facet !== undefined && !["state", "slots", "recall", "intent", "assignments", "deviations"].includes(body.facet) ||
            body.cursor !== undefined && (!Number.isSafeInteger(body.cursor) || body.cursor < 0))
          throw fail("Inspect a named own pattern with id, facet and optional cursor.");
        if (body.snapshotId !== undefined && body.snapshotId !== play.snapshot(view))
          throw fail("Pattern inspection addresses a different accepted boundary. Refresh the own observation.", 409);
        return require("./pattern-inspect.js").inspect(view, body);
      }
      return play.inspect(view, body);
    }
    if (action === "history") {
      if (!e.recordedHistory) throw Object.assign(fail("History has no captured accepted boundary in this live host.", 503),
        { code: "HISTORY_UNAVAILABLE" });
      return e.recordedHistory[side].read(body);
    }
    if (!["deploy", "orders", "concede"].includes(body.action) ||
        body.action !== "deploy" && (!Number.isSafeInteger(body.turn) || body.turn < 0) ||
        Object.keys(body).some(k => !["action", "turn", "hash"].includes(k)) ||
        body.hash !== undefined && !/^[a-f0-9]{64}$/.test(body.hash))
      throw fail("Receipts require deploy, orders or concede, the original orders/concession turn, and optionally the original 64-hex payload hash.");
    const phase = body.action === "deploy" ? "deployment" : body.action === "concede" ? "concession" : "orders";
    const history = physicalStorage.get(e.saved.id)?.records.history || e.saved.history;
    const prior = history.find(h => h.side === side && h.phase === phase &&
      (phase === "deployment" || h.turn === body.turn)) ||
      (phase === "orders" && body.turn === e.saved.initialState?.turn && e.saved.initialPending?.[side] ?
        { turn: body.turn, command: e.saved.initialPending[side] } : null);
    const pending = [...(e.admissions || []), e.activeMutation].some(m => m?.side === side && m.action === body.action &&
      (body.action === "deploy" || m.turn === body.turn) && (!body.hash || m.hash === body.hash));
    if (!prior && pending) return { action: body.action, turn: body.turn ?? null, accepted: false, pending: true, hash: null };
    if (!prior && body.hash) {
      try {
        const receipt = JSON.parse(await fs.readFile(rejectionFile(e.saved.id, side, body.hash), "utf8"));
        if (receipt.action === body.action && receipt.turn === (body.turn ?? null)) return receipt;
      } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    const flag = phase === "orders" && prior && e.saved.planningClock?.history.findLast(
      h => h.side === side && h.turn === body.turn && h.outcome === "flag-fall");
    return { action: body.action, turn: body.turn ?? null, accepted: !!prior,
      ...(flag ? { autoContinued: Clock.flagFallReport(flag) } : {}),
      hash: prior ? hash(phase === "deployment" ? { plan: prior.plan } : phase === "concession" ?
        { phase: prior.fromPhase, turn: prior.turn } : { turn: prior.turn, command: prior.command }) : null };
  }
  async function forecast(e, run) {
    e.forecasting = true;
    try { return await run(); }
    finally { e.forecasting = false; }
  }
  async function preview(e, side, command, options) {
    try { return await forecast(e, () => (e.game.previewAsync || e.game.preview)(e.world, side,
      withoutInstall(resolvePatternOrders(e, side, command)), options)); }
    catch (error) { throw planningFailure(error, command, "preview"); }
  }
  const disconnectedForecast = message => Object.assign(fail(message, 499),
    { code: "CLIENT_DISCONNECTED", recovery: "Retry the same read if it is still needed. No order was issued." });
  async function validatePlanning(e, side, command, signal) {
    try { return await forecast(e, () => (e.game.validateSubmissionAsync || e.game.validateSubmission ||
      e.game.validateCommands)(e.world, side, withoutInstall(command), { signal })); }
    catch (error) {
      if (signal?.aborted) throw disconnectedForecast("The requesting client disconnected; the forecast was stopped.");
      throw planningFailure(error, command, "validation");
    }
  }
  const sortieParticipants = plan => [plan.shipId, ...plan.slots.map(slot => slot.childId)];
  const reviewedParticipantsChanged = (e, before, after, shipIds, fleetBrief = false) =>
    patternParticipantConflict(before, after, shipIds, { fleetBrief, patternInstances: e.world.patterns?.instances });
  const validatePatternCommand = command => {
    const C = require("./play-commands.js");
    C.validate(command, C.command);
  };
  function resolveSortie(e, side, command, { slotForecast = false } = {}) {
    if (!command?.patternDetach) return command;
    validatePatternCommand(command);
    const { patternDetach, ...draft } = command, preview = e.patternPreviews?.[side];
    if (!preview || preview.token !== patternDetach || preview.world !== e.world ||
        preview.plan.turn !== sideTurn(e.world, side) || preview.plan.boundaryRevision !== playerRevision(e, side) ||
        reviewedParticipantsChanged(e, preview.draft, draft, sortieParticipants(preview.plan), !slotForecast))
      PatternBind.reject("$.patternDetach", "stale proposal", "current boundary and unchanged sortie participants",
        "Preview the sortie again after a boundary or participant change.", "PATTERN_STALE");
    if (!preview.plan.confirmed && !slotForecast) PatternBind.reject("$.acceptedOmissions", [], preview.plan.omissions,
      "Explicitly accept the named empty slots and preview again.", "PATTERN_OMISSIONS");
    return PatternBind.expand(draft, preview.plan, e.world);
  }
  function resolvePatternOrders(e, side, command) {
    if (!command?.patternStrike) return resolveSortie(e, side, command);
    validatePatternCommand(command);
    const { patternStrike, ...physical } = command;
    const review = e.strikeDrafts?.[side]?.staged;
    if (physical.patternDetach || !review || review.token !== patternStrike || review.world !== e.world ||
        review.turn !== sideTurn(e.world, side) || review.boundaryRevision !== playerRevision(e, side) ||
        reviewedParticipantsChanged(e, review.command, physical, review.shipIds, true))
      StrikePlans.reject("STRIKE_STALE", "patternStrike", "changed participant or boundary", "current staged plan",
        "Preview and stage the plan again before validating or sealing.");
    return { ...StrikePlans.addOrders(physical, review.additions), patternStrikeInstall: review.install };
  }
  const strikeIssue = ({ code, path, shipId, legIndex, bodyId, predictedTime, message, recovery, scheduledSensor, contactId }) =>
    ({ code, path, shipId, legIndex, bodyId, predictedTime, message, recovery,
      ...(scheduledSensor ? { scheduledSensor, contactId } : {}) });
  function strikeExitIssue(slot, result) {
    const exit = result?.exitForecast?.issue;
    const issue = slot.authoredFallback ? exit ?? result?.terminalForecast?.issue :
      exit?.legIndex === 3 && exit.code === "PREDICTED_SURFACE_IMPACT" ? exit : null;
    return issue && strikeIssue({ ...issue, shipId: slot.shipId, predictedTime: issue.time });
  }
  async function reviewStrike(e, side, current, routeReview) {
    if (current.review) return current.review;
    const { plan, stageCommand: command = current.command, results } = current;
    const actors = plan.slots.map(slot => slot.shipId);
    const { command: reviewedCommand, awaitingOrders, continuedShipIds } = strikeCoverage(e, side, command, current);
    if (!plan.slots.every(slot => results.get(slot.slotKey)?.flight)) {
      const issues = plan.slots.flatMap(slot => {
        const result = results.get(slot.slotKey);
        const issue = result?.flight && strikeExitIssue(slot, result);
        return issue ? [issue] : [];
      });
      return { awaitingOrders, continuedShipIds, issues, stageable: false };
    }
    const compiled = StrikePlans.stage(e.world, side, reviewedCommand, plan, results);
    let issues = [], warnings = [], sensorWarnings = [], coverage;
    try {
      const assessment = await e.game.validateCommandsAsync(e.world, side, compiled.orders,
        { diagnostics: false, combatWarnings: false, assess: !routeReview });
      warnings = routeReview?.warnings ?? (assessment.warnings ?? []).filter(row => actors.includes(row.shipId)).map(strikeIssue);
      sensorWarnings = (reviewScheduledStrikeSensor(assessment, { ...compiled.orders, patternStrikeInstall: compiled.install }).warnings ?? [])
        .filter(row => row.scheduledSensor).map(strikeIssue);
      coverage = routeReview?.coverage ?? assessment.forecastCoverage;
    } catch (error) {
      if (!error.issues?.length) throw error;
      issues = error.issues.map(strikeIssue);
    }
    // Ordinary goal validation can stop on entering the exit; the slot forecast checks the remaining terrain.
    for (const slot of plan.slots) {
      const issue = strikeExitIssue(slot, results.get(slot.slotKey));
      if (issue && !issues.some(row => row.shipId === slot.shipId)) issues.push(issue);
      const exitImpact = slot.fallbackLegs && issues.find(row =>
        row.shipId === slot.shipId && row.legIndex >= 3 && row.code === "PREDICTED_SURFACE_IMPACT");
      if (exitImpact)
        exitImpact.recovery = "Set or revise this hull's overrides[].fallbackLegs with timed rated burn/coast legs, or change its approach axis or arrival offset. Preview all three phases again.";
    }
    return current.review = { issues, warnings, sensorWarnings, awaitingOrders, continuedShipIds, coverage, stageable: !issues.length };
  }
  function strikeCoverage(e, side, command, { plan, continueUnassigned }) {
    const { unaddressed } = require("./play-commands.js").orderCoverage(e.world.ships.filter(s => s.side === side),
      command, e.world.time, plan.slots.map(slot => slot.shipId));
    const ids = unaddressed.map(ship => ship.shipId);
    return continueUnassigned ?
      { command: ids.length ? { ...command, continue: [...(command.continue || []), ...ids] } : command,
        awaitingOrders: [], continuedShipIds: ids } :
      { command, awaitingOrders: ids };
  }
  const strikeParticipants = current => [...current.plan.slots.map(slot => slot.shipId),
    ...(current.supportRetask ? [current.supportRetask.shipId] : [])];
  const withStrikeSupport = (command, support) => support ? StrikePlans.addOrders(command,
    [{ shipIds: [support.shipId], systems: { sensor: support.settings } }]) : command;
  function strikeProposal(current, assessment = {}) {
    const { token, plan, results, timeChoice, requested, earlierRequest, comparisonOf, supportFor, supportRetask, draftRevision } = current;
    const { issues = [], warnings = [], stageable = false, awaitingOrders, continuedShipIds, coverage } = assessment;
    return { proposalId: token, target: plan.target, arriveAt: plan.arriveAt, gateRadiusKm: plan.gateRadiusKm,
      toleranceSeconds: plan.toleranceSeconds, transitionResolutionSeconds: .5, stageable, awaitingOrders,
      ...(earlierRequest ? { earlierGateAt: earlierRequest.arriveAt } : {}),
      ...(comparisonOf ? { comparisonOf } : {}),
      ...(supportFor ? { supportFor, supportRetask, draftRevision } : {}),
      ...(continuedShipIds ? { continuedShipIds } : {}),
      ...(timeChoice ? { timeChoice: { ...timeChoice, ...(requested ? {
        requestedSlots: requested.plan.slots.map(({ slotKey, shipId, arriveAt }) => {
          const { status, gate, issue, terminalForecast, defensiveExposure, exitForecast, surfaceClearance } = requested.results.get(slotKey);
          return { shipId, arriveAt, status, gate, issue, terminalForecast, defensiveExposure, exitForecast, surfaceClearance };
        }),
      } : {}) }, friendlyClearance: "not-forecast" } : {}),
      scope: "A failed bounded boost-and-coast search does not prove unreachability. Gates use the source's delivered estimate; terminal uses each hull's delivered estimate. Target velocity is held constant. " +
        (timeChoice ?
          "Stageable is route admission, not terminal success. Local evidence ages are at the planning boundary; armingGate.firstSample is at its own forecast epoch; estimatedPass.ageSeconds is at evaluation, not closest approach. A latch can precede fallback. " :
          "Ages are at the planning boundary except estimatedPass.ageSeconds (forecast evaluation, not terminal entry or pass time). ") +
        "Public surface clearance does not assess friendly terminal separation. Future motion, delivery, damage and encounters are unknown; a pass is not a hit.",
      ...(plan.slots.some(slot => slot.reviewDefensiveExposure) ? {
        defensiveExposureBasis: "Own route samples vs. each hull's currently delivered laser-band hypotheses at constant velocity. First crossing is nominal; first possible uses the public laser reference plus 3σ, not a maneuver bound. Unassessed seconds reflect route gaps or insufficient range/uncertainty. Cover, unseen threats, firing, damage and survival are not forecast.",
      } : {}),
      ...(coverage ? { forecastCoverage: coverage } : {}), issues: issues.filter(row => !plan.slots.some(s => s.shipId === row.shipId)),
      slots: plan.slots.map(slot => {
        const { slotKey, shipId, role, acceleration, arriveAt, axisRad, notApplicable, waitingForLocalFix, baseline, localEvidence,
          terminalSensor, arrivalOffsetSeconds } = slot;
        const { status, gate, terminalForecast, ...result } = results.get(slotKey) ?? {};
        const blocked = issues.find(row => row.shipId === shipId);
        return { slotKey, shipId,
          status: blocked ? slot.fallbackLegs && blocked.legIndex >= 3 ? "fallback-blocked" :
            terminalForecast && blocked.legIndex === 2 ? "terminal-blocked" : "route-blocked" :
            status ?? (waitingForLocalFix ? "waiting-for-local-fix" : "unsolved"),
          ...(localEvidence ? { localEvidence } : {}),
          ...(terminalSensor ? { terminalSensor, sensorDueAt: arriveAt } : {}),
          ...(gate ? { gate } : {}), ...(terminalForecast ? { terminalForecast } : {}),
          role, acceleration, arriveAt, ...(timeChoice ? { arrivalOffsetSeconds } : {}), axisRad,
          notApplicable, posture: baseline, ...result,
          ...(blocked ? { validationIssue: blocked } : {}),
          warnings: warnings.filter(row => row.shipId === shipId) };
      }) };
  }
  async function strikePattern(e, side, body, signal) {
    const C = require("./play-commands.js");
    C.validate(body, C.strikeEnvelope);
    C.validate(body.command, C.command);
    if (!e.game.solveStrikeAsync)
      StrikePlans.reject("STRIKE_UNAVAILABLE", "kind", body.request.kind, "strike-plan capability", "Use a Relic Run or Skirmish match.");
    if (e.pending[side] || body.turn !== sideTurn(e.world, side) || body.boundaryRevision !== playerRevision(e, side) ||
        e.world.phase !== "planning" || body.command.patternDetach || body.command.patternStrike)
      StrikePlans.reject("STRIKE_STALE", "draftRevision", body.draftRevision, "unsealed current boundary and no other staged application",
        "Refresh planning and unstage the competing pattern.");
    const { request, snapshotId, draftId, draftRevision, boundaryRevision } = body;
    const { hypotheses, ...command } = body.command;
    const entry = (e.strikeDrafts ||= {})[side] ||= {};
    const primary = entry.proposal, earlier = entry.comparison;
    const variant = request.kind === "stage-strike" &&
      [primary?.supportVariant, earlier?.supportVariant].find(row => row?.token === request.proposalId);
    const current = variant || (earlier && request.proposalId === earlier.token ? earlier : primary);
    if (request.proposalId !== undefined && (!current || current.token !== request.proposalId || current.world !== e.world ||
        current.snapshotId !== snapshotId || current.draftId !== draftId || current.draftRevision > draftRevision ||
        current.boundaryRevision !== boundaryRevision ||
        reviewedParticipantsChanged(e, current.command, command, strikeParticipants(current))))
      StrikePlans.reject("STRIKE_STALE", "proposalId", request.proposalId, "proposal for this boundary and unchanged participants",
        ["missile-strike", "strike-support"].includes(request.kind) ? "Run an independent preview at the current snapshot and review its new recovery." :
          "Preview the edited plan before solving or staging.");
    if (request.kind === "strike-support") {
      if (current.supportVariant) {
        const alternative = current.supportVariant;
        if (reviewedParticipantsChanged(e, alternative.command, command, strikeParticipants(alternative)))
          StrikePlans.reject("STRIKE_STALE", "proposalId", request.proposalId, "unchanged reviewed support hull",
            "Preview the strike again to review support for the current draft.");
        const { awaitingOrders, continuedShipIds } = strikeCoverage(e, side, withStrikeSupport(command, alternative.supportRetask), alternative);
        return strikeProposal(alternative, { ...alternative.review, awaitingOrders, continuedShipIds });
      }
      const { review } = current;
      const unavailable = () => StrikePlans.reject("STRIKE_SUPPORT_UNAVAILABLE", "proposalId", request.proposalId,
        "stageable timed strike with an admitted fixed support cue",
        "The original proposal is unchanged. Review it and use only the exact offered cue.");
      if (!current.timeChoice || !review?.stageable) unavailable();
      const Play = require("./play-state.js");
      const slots = current.plan.slots.map(({ slotKey, shipId, localEvidence }) =>
        ({ ...current.results.get(slotKey), shipId, localEvidence }));
      const { acquisition } = Play.strikeTerminalRefresh(projection(e, side).compact, command, slots);
      if (!acquisition?.fixedTrack) unavailable();
      const { shipId, settings } = acquisition;
      const supportRetask = { shipId, settings };
      const stageCommand = withStrikeSupport(command, supportRetask);
      C.validate(stageCommand, C.command);
      const proposal = { ...current, command, draftRevision, token: crypto.randomBytes(12).toString("hex"), review: undefined,
        earlierRequest: undefined, comparisonOf: undefined, supportFor: current.token, supportRetask, stageCommand };
      // The sensor-only edit is outside the strike wing; reuse its held-track routes, check the changed orders.
      const alternative = await forecast(e, () => reviewStrike(e, side, proposal, review));
      if (alternative.issues.length) throw Object.assign(new Error("The support retask failed order checks; the original proposal is unchanged."),
        { code: "INVALID_COMMAND", status: 409, issues: alternative.issues });
      if (signal?.aborted) throw disconnectedForecast("The requesting client disconnected; the support preview was stopped.");
      current.supportVariant = proposal;
      return strikeProposal(proposal, alternative);
    }
    if (request.kind === "strike" || request.kind === "missile-strike") {
      if (current?.world === e.world && current.snapshotId === snapshotId && current.draftId === draftId &&
          draftRevision < current.draftRevision)
        StrikePlans.reject("STRIKE_STALE", "draftRevision", draftRevision, current.draftRevision, "Use the latest draft edit.");
      const { proposalId, ...selection } = request;
      const comparison = primary?.earlierRequest && proposalId === primary.token && detachEqual(selection, primary.earlierRequest);
      if (comparison && entry.comparison) return strikeProposal(entry.comparison, entry.comparison.review);
      const plan = StrikePlans.prepare(e.world, e.game, side, command, request);
      const same = current?.world === e.world && current.snapshotId === snapshotId && current.draftId === draftId &&
        detachEqual(command, current.command);
      const token = crypto.randomBytes(12).toString("hex");
      const quick = request.kind === "missile-strike";
      const continueUnassigned = quick && request.continueUnassigned === true;
      const trial = async plan => {
        const results = new Map();
        const attempts = same ? [current, current.requested].filter(previous => previous &&
          plan.gateRadiusKm === previous.plan.gateRadiusKm && plan.toleranceSeconds === previous.plan.toleranceSeconds &&
          detachEqual(plan.target, previous.plan.target)) : [];
        for (const slot of plan.slots) {
          const previous = attempts.find(attempt => attempt.results.has(slot.slotKey) &&
            attempt.plan.slots.some(row => row.slotKey === slot.slotKey && detachEqual(row, slot)));
          if (previous) results.set(slot.slotKey, previous.results.get(slot.slotKey));
          else if (quick || request.solveAll) results.set(slot.slotKey, await e.game.solveStrikeAsync(e.world, side, plan, slot, signal));
        }
        return { plan, results };
      };
      let proposal;
      const review = await forecast(e, async () => {
        const requested = await trial(plan);
        let selected = requested, timeChoice;
        if (quick) {
          const { arriveAt, arriveBy } = request;
          const unresolved = [...requested.results.values()].filter(result => !result.flight);
          const canRetry = unresolved.length > 0 && unresolved.every(result => result.issue?.actual?.ratedBoostMiss === true);
          const suggestedAt = canRetry && unresolved.every(result => Number.isFinite(result.issue.actual.suggestedAt)) ?
            Math.max(...unresolved.map(result => result.issue.actual.suggestedAt - (result.requestedAt - arriveAt))) : undefined;
          const latest = canRetry ? Math.min(e.world.time + 3600, e.game.timeLimitFor(e.world) ?? Infinity) -
            Math.max(0, ...plan.slots.map(slot => slot.arrivalOffsetSeconds)) : undefined;
          if (canRetry && arriveBy !== undefined) {
            const later = Math.min(suggestedAt ?? arriveBy, arriveBy, latest);
            if (later > arriveAt)
              selected = await trial({ ...plan, arriveAt: later,
                slots: plan.slots.map(slot => ({ ...slot, arriveAt: later + slot.arrivalOffsetSeconds })) });
          }
          timeChoice = { requestedAt: arriveAt, ...(arriveBy === undefined ? {} : { arriveBy }),
            triedAt: selected === requested ? [arriveAt] : [arriveAt, selected.plan.arriveAt],
            ...(suggestedAt === undefined ? {} : { suggestedAt, latestRetryAt: latest, basis: "rated-boost-retry-estimate" }) };
        }
        proposal = { token, world: e.world, command, snapshotId, draftId, draftRevision, boundaryRevision,
          continueUnassigned, ...selected, timeChoice, ...(selected === requested ? {} : { requested }) };
        if (signal?.aborted) throw Object.assign(new Error("Strike forecast cancelled."), { code: "PLANNING_CANCELLED", status: 409 });
        return reviewStrike(e, side, proposal);
      });
      if (comparison) {
        proposal.comparisonOf = primary.token;
        proposal.review = review;
        entry.comparison = proposal;
      } else {
        if (quick && review.stageable) {
          const earlierGateAt = StrikePlans.earlierQuickGate(e.world, e.game, proposal.plan, request.arriveAt);
          if (earlierGateAt !== undefined) {
            const { arriveBy, ...exactSelection } = selection;
            proposal.earlierRequest = { ...exactSelection, arriveAt: earlierGateAt };
          }
        }
        entry.proposal = proposal;
        entry.comparison = undefined;
      }
      return strikeProposal(proposal, review);
    }
    if (request.kind === "solve-slot") {
      const slot = current.plan.slots.find(s => s.slotKey === request.slotKey);
      if (!slot) StrikePlans.reject("STRIKE_SLOT", "slotKey", request.slotKey, "slot in this private proposal", "Choose an offered slot.");
      if (!current.results.has(slot.slotKey))
        current.results.set(slot.slotKey, await forecast(e, () => e.game.solveStrikeAsync(e.world, side, current.plan, slot, signal)));
      const review = await forecast(e, () => reviewStrike(e, side, current));
      const { stageable, awaitingOrders, issues, slots } = strikeProposal(current, review);
      return { ...slots.find(row => row.slotKey === slot.slotKey), stageable, awaitingOrders, issues,
        slotIssues: slots.filter(row => row.validationIssue).map(({ slotKey, status, validationIssue }) =>
          ({ slotKey, status, validationIssue })) };
    }
    let compiled, warnings, continuedShipIds, stageCommand = command;
    if (request.kind === "stage-strike") {
      const review = await forecast(e, () => reviewStrike(e, side, current));
      ({ command: stageCommand, continuedShipIds } = strikeCoverage(e, side, withStrikeSupport(command, current.supportRetask), current));
      compiled = StrikePlans.stage(e.world, side, stageCommand, current.plan, current.results);
      if (review.issues.length) throw Object.assign(new Error("The reviewed route has blocking forecast issues."),
        { code: "INVALID_COMMAND", status: 409, issues: review.issues });
      warnings = [...review.warnings.filter(row => !review.sensorWarnings?.some(sensor =>
        sensor.code === row.code && sensor.shipId === row.shipId && sensor.legIndex === row.legIndex)), ...(review.sensorWarnings || [])];
    } else {
      compiled = request.kind === "formation-role" ? StrikePlans.formationRole(e.world, e.game, side, command, request) :
        StrikePlans.abort(e.world, side, command, request, draftRevision);
      const review = await forecast(e, () => e.game.validateCommandsAsync(e.world, side, compiled.orders,
        { assess: false, combatWarnings: false, diagnostics: false }));
      warnings = review.warnings ?? [];
    }
    if (compiled.install?.kind === "install") for (const row of compiled.install.plan.slots) {
      const ship = e.world.ships.find(s => s.id === row.shipId && s.side === side);
      e.game.validateReflexSystems(e.world, ship, { systems: row.baseline });
      if (row.next) e.game.validateReflexSystems(e.world, ship, { systems: row.next });
    }
    if (!compiled.install) return { command: { ...compiled.orders, ...(hypotheses === undefined ? {} : { hypotheses }) },
      assignments: compiled.review, warnings, validationRequired: true };
    const token = crypto.randomBytes(12).toString("hex");
    const shipIds = compiled.review.map(row => row.shipId);
    if (current?.supportRetask && request.kind === "stage-strike") shipIds.push(current.supportRetask.shipId);
    entry.staged = { token, world: e.world, turn: body.turn, boundaryRevision, command: cloneJSON(stageCommand), shipIds,
      additions: compiled.additions, install: compiled.install };
    return { token, assignments: compiled.review, warnings, validationRequired: true,
      ...(stageCommand !== command ? { command: { ...stageCommand, ...(hypotheses === undefined ? {} : { hypotheses }) } } : {}),
      ...(variant ? { supportRetask: variant.supportRetask } : {}),
      ...(continuedShipIds ? { continuedShipIds } : {}) };
  }
  async function patternPreview(e, side, body, readLibrary) {
    const C = require("./play-commands.js");
    C.validate(body, C.patternPreview);
    C.validate(body.command, C.command);
    if (!e.saved.patternSorties || !e.game.projectPatternDraft)
      PatternBind.reject("$.pattern", "disabled", "pattern-enabled two-player match", "Enable tactical sorties in a new match.");
    if (e.pending[side] || body.turn !== sideTurn(e.world, side) || body.boundaryRevision !== playerRevision(e, side) ||
        e.world.phase !== "planning" || body.command.patternDetach || body.command.patternStrike)
      PatternBind.reject("$.boundaryRevision", body.boundaryRevision, playerRevision(e, side),
        "Use an unsealed current planning draft.", "PATTERN_STALE");
    if (body.forecastSlot !== undefined) {
      const current = e.patternPreviews?.[side];
      if (!current || body.token !== current.token || body.draftRevision < current.plan.draftRevision)
        PatternBind.reject("$.token", body.token, "current reviewed sortie", "Preview the sortie again.", "PATTERN_STALE");
      const orders = resolveSortie(e, side, { ...body.command, patternDetach: body.token }, { slotForecast: true });
      const slot = current.plan.slots.find(row => row.member === body.forecastSlot);
      if (!slot) PatternBind.reject("$.forecastSlot", body.forecastSlot, "filled slot", "Choose a filled slot in the preview.");
      const siblingIds = current.plan.slots.filter(row => row !== slot && !slot.member.startsWith(row.member + "/")).map(row => row.childId);
      return await forecast(e, () => e.game.previewPatternSlot(e.world, side, orders, slot.childId, slot.frame.timeout, siblingIds));
    }
    if (typeof body.patternId !== "string" || !body.revision || typeof body.shipId !== "string" || !readLibrary)
      PatternBind.reject("$.patternId", null, "private library revision", "Select an exact revision from your private library.");
    const pinned = e.saved.patternTest;
    if (pinned && (pinned.side !== side || pinned.id !== body.patternId || pinned.revision !== body.revision ||
        pinned.formation !== body.formation || body.shipId !== `${side}-pattern`))
      PatternBind.reject("$.patternId", "different revision, formation or carrier", "pinned skirmish sortie",
        "Use the pinned formation on the test carrier, or start another test from the workshop.");
    const library = readLibrary();
    const profiles = e.patternProfiles ||= {};
    if (profiles[side] && profiles[side] !== library)
      PatternBind.reject("$.patternId", "unbound library", "this side's own pattern library", "Use the original player profile.", "PATTERN_LIBRARY_SCOPE");
    profiles[side] = library;
    return await forecast(e, async () => {
      const definitions = e.patternDefinitions ||= {};
      let selected = definitions[side];
      if (selected?.source.id !== body.patternId || selected.source.revision !== body.revision) {
        const record = await library.get(body.patternId, body.revision);
        selected = definitions[side] = { source: { id: record.id, revision: record.revision },
          lowered: require("./pattern-compile.cjs").lower(record.bundle) };
      }
      const { source, lowered } = selected;
      const projected = await e.game.projectPatternDraft(e.world, side, body.command);
      const plan = PatternBind.planDetach(e.game, e.world, side, lowered, { ...body, draft: body.command, source }, projected);
      const orders = withoutInstall(PatternBind.expand(body.command, plan, e.world));
      await e.game.validateCommandsAsync(e.world, side, orders, { assess: false, diagnostics: false, combatWarnings: false });
      const token = crypto.randomBytes(12).toString("hex");
      const { hypotheses, ...physicalDraft } = body.command;
      (e.patternPreviews ||= {})[side] = { token, world: e.world, plan, draft: cloneJSON(physicalDraft) };
      const { definition, ...review } = plan;
      return cloneJSON({ token, title: definition.title, ...review });
    });
  }
  async function formedDeployment(e, side, plan, readLibrary) {
    if (!Array.isArray(plan?.ships) || !plan.ships.some(ship => ship?.deployFormed !== undefined)) return;
    if (!e.saved.patternSorties || !e.game.prepareDeployment || !readLibrary)
      PatternBind.reject("plan.ships.deployFormed", "unavailable", "pattern-enabled match and private library access",
        "Connect your pattern library in a tactical-pattern match.", "PATTERN_LIBRARY_SCOPE");
    const library = readLibrary(), profiles = e.patternProfiles ||= {};
    if (profiles[side] && profiles[side] !== library)
      PatternBind.reject("plan.ships.deployFormed", "different library", "this side's own pattern library",
        "Use the original player profile.", "PATTERN_LIBRARY_SCOPE");
    const C = require("./play-commands.js"), loaded = new Map(), definitions = new Map(), pinned = e.saved.patternTest;
    // Admit the ordinary fit before any external library reads.
    e.game.validateDeployment(e.world, side, { ...plan, ships: plan.ships.map(ship => {
      if (!ship || typeof ship !== "object") return ship;
      const { deployFormed, ...stowed } = ship;
      return stowed;
    }) });
    for (const [i, ship] of plan.ships.entries()) {
      const ref = ship.deployFormed;
      if (ref === undefined) continue;
      const at = `plan.ships[${i}].deployFormed`;
      C.validate(ref, C.deployFormed, at);
      if (pinned && (pinned.side !== side || pinned.id !== ref.patternId || pinned.revision !== ref.revision ||
          pinned.formation !== ref.formation || ship.id !== `${side}-pattern`))
        PatternBind.reject(at, "different revision, formation or carrier", "pinned skirmish pattern",
          "Use the pinned formation on the test carrier.");
      const key = `${ref.patternId}:${ref.revision}`;
      if (!loaded.has(key)) {
        const record = await library.get(ref.patternId, ref.revision);
        loaded.set(key, { source: { id: record.id, revision: record.revision },
          lowered: require("./pattern-compile.cjs").lower(record.bundle) });
      }
      definitions.set(ship.id, loaded.get(key));
    }
    profiles[side] = library;
    return e.game.prepareDeployment(e.world, side, plan, definitions);
  }
  function planningFailure(error, command, operation) {
      if (error.name !== "TypeError" && (error.code || error.status)) return error;
      const groups = Array.isArray(command?.groups) ? command.groups : [];
      const subjects = [...groups.flatMap((group, index) => {
        const path = `groups[${index}]`;
        const fields = [...(group?.flight ? [{ path: `${path}.flight`, field: "flight" }] : []),
          ...Object.keys(group?.systems || {}).map(field => ({ path: `${path}.systems.${field}`, field })),
          ...Object.keys(group?.moduleMissions || {}).map(moduleId =>
            ({ path: `${path}.moduleMissions.${moduleId}`, field: "moduleMissions", moduleId }))];
        return (Array.isArray(group?.shipIds) ? group.shipIds : []).flatMap(shipId =>
          (fields.length ? fields : [{ path, field: "command" }]).map(field => ({ shipId, ...field })));
      }),
      ...[...(Array.isArray(command?.continue) ? command.continue : []),
        ...(Array.isArray(command?.hold) ? command.hold : []).flatMap(entry => typeof entry === "string" ? [entry] : entry?.shipIds || [])].map(shipId =>
        ({ shipId, path: "standing.flight", field: "flight" }))];
      const isPreview = operation === "preview", code = isPreview ? "PREVIEW_UNAVAILABLE" : "VALIDATION_INTERNAL_ERROR";
      const recovery = isPreview ?
        "Keep the validated draft. Inspect this ship's requested fields and validation forecasts; retry preview later or report the preview defect. Do not change a validated maneuver solely for this error." :
        "Keep the draft unchanged and unsealed. Report the validation defect with this ship/field and snapshot; retry validation after the host/source fix. No command was accepted.";
      const scoped = subjects.length ? subjects : [{ shipId: null, path: "command", field: "command" }];
      const failure = Object.assign(fail(`The ${operation} could not be produced; the draft has not changed.`, 500), {
        code, omittedSubjects: Math.max(0, scoped.length - 4),
        issues: scoped.slice(0, 4).map(subject => ({
          code, ...subject, legIndex: null, scope: "requested-input; exact-failing-field-unknown",
          message: `An internal ${operation} failure prevented this command's forecast; it is not an invalid-order diagnosis.`,
          recovery,
        })),
        recovery: isPreview ?
          "Keep the draft and its validation; inspect the affected ship and validate_draft for per-ship forecasts, or report the preview defect." : recovery,
      });
      Object.defineProperty(failure, "cause", { value: error });
      return failure;
  }
  // Settles once the background save is durable or its failure has been
  // handled; never rejects. Mutations and resolutions await it.
  function trackSave(e, revision, durable) {
    const job = durable.then(() => closeOfficers(e, true), error => saveFailed(e, revision, error)).catch(error => {
      telemetryError("Background save fence failed unexpectedly.", { code: safeCode(error.code, "SAVE_FENCE") });
    }).finally(() => {
      if (e.saving === job) delete e.saving;
      if (e.durability?.state === "durable") scheduleLocalDecision(e);
    });
    return job;
  }
  const safeCode = (code, fallback) => typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code) ? code : fallback;
  // A failed background save returns play to the last durable boundary: a
  // rolled-back window reruns from its recorded inputs after operator review.
  async function saveFailed(e, revision, error) {
    watchReviewer.cancel({ matchId: e.saved.id, forget: true });
    const code = safeCode(error?.code, "SAVE_FAILED"), turn = e.world.turn;
    e.durability = { ...e.durability, state: "restoring",
      lastFailure: { code, revision, turn, at: new Date().toISOString() } };
    telemetryError("Background boundary save failed; restoring the last durable boundary.", { code });
    try { await operatorFailures.record(e.saved.id, { turn, time: e.world.time }, error); } catch {}
    try { await e.officerExecution?.drain(); } catch {}
    e.truth?.outcome(e.world.time, "execution-rolled-back", { turn, code });
    live.abort(e);
    let restored, world;
    try {
      restored = await store.read(e.saved.id);
      world = restored.state.world;
      await restoreBoundary(e.game, restored.state);
    } catch {
      e.acceptedProjections = Object.fromEntries(["a", "b"].map(side => [side, projection(e, side)]));
      e.acceptedSaved = e.saved;
      e.resolutionWorld = { phase: e.world.phase, turn: e.world.turn, mode: e.world.mode,
        plans: e.world.plans, decisionCadence: e.world.decisionCadence };
      e.restoreFailure = true;
      e.transitionFailure = { code: "SAVE_RESTORE_FAILED", turn,
        message: "The accepted save could not be restored. Only the cached accepted view remains available.",
        recovery: "Preserve both save revisions and repair storage; gameplay is paused." };
      e.durability.state = "failed";
      await closeOfficers(e, true);
      return;
    }
    const discarded = e.world;
    e.world = world; e.saved = restored.saved; delete e.observations;
    require("./system-battle.js").discard(discarded);
    e.pending = pendingOrders(e.saved, world);
    physicalStorage.set(e.saved.id, { head: e.saved.stateHash, records: { history: e.saved.history } });
    live.attach(e, false);
    const durableRevision = e.saved.boundary.latest.revision;
    e.durability = { ...e.durability, acceptedRevision: durableRevision, durableRevision };
    if (!e.saved.resolutionPending) {
      // The manifest already names the new save; only its acknowledgement failed.
      e.durability.state = "durable";
      e.transitionFailure = { code: "SAVE_ACK_UNCERTAIN", turn: e.world.turn,
        message: "The new accepted save published, but its final acknowledgement failed.",
        recovery: "Reconcile your own receipt and current boundary; do not resubmit the completed turn." };
      await closeOfficers(e, true);
      return;
    }
    e.transitionFailure = { code: "TRANSITION_FAILED", cause: code, turn: e.world.turn, operatorPaused: true,
      message: "The new boundary could not be saved; the match returned to its last durable boundary with sealed commands and provider results retained.",
      recovery: "Repair the reported storage failure, then clear the operator pause to rerun this window. Do not resubmit sealed commands." };
    e.saved.operatorPause = { code: "TRANSITION_FAILED", turn: e.world.turn, time: e.world.time };
    try { await persist(e, e, { unchangedWorld: true }); }
    catch (persistError) {
      telemetryError("Could not persist restored system boundary.", { code: safeCode(persistError.code, "RECOVERY_PERSIST_FAILED") });
      e.transitionFailure = { ...e.transitionFailure, code: "RECOVERY_PERSIST_FAILED",
        recovery: "Recovery could not be saved. Stop submitting orders and repair storage before restarting." };
    }
    e.durability.state = "failed";
    await closeOfficers(e, true);
  }
  async function startResolution(e) {
    if (e.resolving || !e.saved.resolutionPending) return;
    // Callers fence on e.saving; a resolution must never mutate a world whose
    // previous boundary is not yet durable.
    if (e.saving || e.durability?.state === "saving")
      throw Object.assign(fail("The previous boundary is still being saved.", 409), { code: "SAVE_FENCE" });
    watchReviewer.cancel({ matchId: e.saved.id, forget: true });
    e.acceptedProjections = Object.fromEntries(["a", "b"].map(side => [side, projection(e, side)]));
    if (e.world.planningSchedule) e.resolutionViews = Object.fromEntries(SIDES.map(side => {
      const current = state(e, side, true);
      if (!awaiting(e.world, side)) return [side, current];
      return [side, { ...current, submitted: true, resolving: true,
        ...(current.planningClock && { planningClock: { ...current.planningClock, state: "resolving" } }) }];
    }));
    e.acceptedSaved = e.saved;
    e.resolutionWorld = { phase: e.world.phase, turn: e.world.turn, mode: e.world.mode,
      plans: e.world.plans, decisionCadence: e.world.decisionCadence };
    e.resolving = true;
    let resolutionFinished;
    e.resolutionDone = new Promise(resolve => { resolutionFinished = resolve; });
    let officersDeferred = false;
    setImmediate(async () => {
      const started = devFlags.metrics ? performance.now() : null;
      const simulationStartTime = e.world.time;
      e.executionTiming = devFlags.metrics ? { turn: e.world.turn, startedAt: new Date().toISOString(),
        officerMs: 0, reviews: 0, urgentReviews: 0, elidedReviews: 0,
        logicalWriteBytes: 0, incrementalRecordingBytes: 0, archiveGrowthBytes: 0 } : null;
      const finishTiming = status => {
        const elapsedMs = performance.now() - started;
        return { ...e.executionTiming, status, finishedAt: new Date().toISOString(), elapsedMs,
          actualDurationSeconds: status === "accepted" ? e.world.time - simulationStartTime : 0,
          residenceBudgetComparison: "Nominal 600-second target applies only to actual 600-second executions; raw residence is not normalized.",
          nonOfficerResidenceMs: Math.max(0, elapsedMs - e.executionTiming.officerMs) };
      };
      try {
        const policy = sealedCaptainStrategy(e);
        attachTruth(e); e.truth?.begin(e.world.turn, e.world.time);
        for (const side of ["a", "b"]) {
          const command = e.pending[side];
          if (!command) continue;
          const seal = validatedSeals.get(command);
          // Applying A can settle shared docking/pattern bookkeeping and advance
          // standing goals. Reassess B if its clearance inputs can have changed.
          const stable = side === "a" || !e.world.patterns?.instances?.length &&
            e.world.ships.every(ship => ship.side !== side || !ship.alive ||
              !ship.docking && !ship.flightLayers && ["coast", "burn", "translate", "crash-translate"].includes(ship.flight?.mode));
          const options = stable && seal?.world === e.world && seal.revision === e.saved.boundary.latest.revision ?
            { assess: false } : undefined;
          if (e.game.applyCommandsAsync) await e.game.applyCommandsAsync(e.world, side, command, options);
          else e.game.applyCommands(e.world, side, command, options);
        }
        const duration = defaultDuration(e.game, e.world);
        const windowDuration = Math.min(...SIDES.filter(side => e.pending[side]).map(side => e.pending[side].duration ?? duration));
        if (e.executionTiming) {
          e.executionTiming.windowDurationSeconds = windowDuration;
          e.executionTiming.requestedDurationSeconds = windowDuration *
            (e.world.decisionCadence === "fixed-planning" && windowDuration === 600 ?
              Math.min(...SIDES.filter(side => e.pending[side]).map(side => e.pending[side].continueWindows ?? 1)) : 1);
        }
        await e.game.advance(e.world, windowDuration, await captainOptions(e, policy));
        await prepareOfficers(e);
        const saved = { ...e.saved }; delete saved.resolutionPending; delete saved.captainWindow;
        if (e.world.planningSchedule && e.world.phase === "planning") {
          saved.sleepingObservations = Object.fromEntries(SIDES.filter(side => !awaiting(e.world, side))
            .map(side => [side, e.resolutionViews[side]]));
          if (!Object.keys(saved.sleepingObservations).length) delete saved.sleepingObservations;
        }
        saved.captainDecisions = [];
        if (e.continuationStop) saved.continuationStop = e.continuationStop; else delete saved.continuationStop;
        if (e.executionTiming) saved.executionTiming = [...(saved.executionTiming || []), finishTiming("accepted")].slice(-24);
        // Players observe the new boundary once its snapshot is encoded; the
        // durable write continues behind the save fence (see trackSave).
        const { revision, durable } = await persist({ saved, world: e.world, pending: { a: null, b: null } }, e,
          { background: true });
        e.saved = saved; e.pending = { a: null, b: null }; e.transitionFailure = null;
        e.durability = { acceptedRevision: revision, durableRevision: e.durability?.durableRevision ??
          e.acceptedSaved.boundary?.latest.revision ?? null, state: "saving", savingSince: new Date().toISOString(),
          lastFailure: e.durability?.lastFailure || null };
        officersDeferred = true;
        e.saving = trackSave(e, revision, durable);
        if (e.executionTiming) reportTurn(e, saved.executionTiming.at(-1));
      } catch (error) {
        await operatorFailures.record(e.saved.id, { turn: e.resolutionWorld.turn,
          time: simulationStartTime }, error);
        e.truth?.outcome(e.world.time, "execution-rolled-back", { turn: e.world.turn, code: error.code || "TRANSITION_FAILED" });
        telemetryError("Asynchronous system transition failed; restoring accepted boundary.", {
          code: typeof error.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "TRANSITION_FAILED",
        });
        try { await e.officerExecution?.drain(); } catch {}
        live.abort(e);
        let restored;
        try {
          restored = await store.read(e.saved.id);
          require("./system-battle.js").discard(e.world);
          e.world = restored.state.world;
          await restoreBoundary(e.game, restored.state);
        }
        catch {
          e.restoreFailure = true;
          e.transitionFailure = { code: "SAVE_RESTORE_FAILED", turn: e.resolutionWorld.turn,
            message: "The accepted save could not be restored. Only the cached accepted view remains available.",
            recovery: "Preserve both save revisions and repair storage; gameplay is paused." };
          return;
        }
        e.saved = restored.saved;
        live.attach(e, false);
        if (!e.saved.resolutionPending) {
          e.pending = { a: null, b: null };
          e.transitionFailure = { code: "SAVE_ACK_UNCERTAIN", turn: e.world.turn,
            message: "The new accepted save published, but its final acknowledgement failed.",
            recovery: "Reconcile your own receipt and current boundary; do not resubmit the completed turn." };
          return;
        }
        if (e.executionTiming) e.saved.executionTiming = [...(e.saved.executionTiming || []), finishTiming("rolled-back")].slice(-24);
        e.transitionFailure = { code: "TRANSITION_FAILED", turn: e.world.turn,
          operatorPaused: true,
          message: "Execution failed; the accepted boundary, sealed commands and provider results are retained.",
          recovery: "Repair the reported host/storage failure, then clear the operator pause to rerun this interrupted window. Do not resubmit sealed commands." };
        e.saved.operatorPause = { code: "TRANSITION_FAILED", turn: e.world.turn, time: e.world.time };
        if (error.code === "CONTACT_CAPACITY") pauseForContactCapacity(e, error);
        if (error.code === "STATE_SERIALIZATION_LIMIT") Object.assign(e.transitionFailure, {
          cause: error.code, diagnostics: error.diagnostics, recovery: error.recovery });
        if (error.code === "CAPTAIN_CONFIGURATION") {
          e.saved.operatorPause.cause = error.code;
          e.transitionFailure = operatorPauseFailure(e.saved.operatorPause);
        }
        if (String(error.code || "").startsWith("CAPTAIN_WORK_")) Object.assign(e.transitionFailure, {
          cause: error.code, recovery: "Operator reconciliation of required officer storage or ownership is necessary; no partial execution was accepted." });
        try { await persist(e, e, { unchangedWorld: true }); }
        catch (persistError) {
          telemetryError("Could not persist restored system boundary.", {
            code: typeof persistError.code === "string" && /^[A-Z0-9_]{1,64}$/.test(persistError.code) ?
              persistError.code : "RECOVERY_PERSIST_FAILED",
          });
          e.transitionFailure = { ...e.transitionFailure, code: "RECOVERY_PERSIST_FAILED",
            recovery: "Recovery could not be saved. Stop submitting orders and repair storage before restarting." };
        }
        if (e.executionTiming) reportTurn(e, e.saved.executionTiming.at(-1));
      } finally {
        finishOperatorAlarms(e);
        try {
          if (!officersDeferred) await closeOfficers(e, true);
          e.resolving = false; delete e.executionTiming; delete e.continuationStop;
          if (!e.restoreFailure) {
            delete e.resolutionWorld; delete e.resolutionViews; delete e.acceptedProjections; delete e.acceptedSaved; delete e.observations;
          }
        } finally { resolutionFinished(); delete e.resolutionDone; clockSync(e); }
      }
    });
  }
  async function act(e, side, action, readLibrary, boundaryRevision = e.saved.boundary?.latest.revision) {
    attachTruth(e);
    if (e.truth) (e.truthSealTimes ||= new Map()).set(`${action.phase}:${side}:${action.turn}`, e.world.time);
    if (action.phase === "deployment") {
      const prepared = await formedDeployment(e, side, action.plan, readLibrary);
      require("./skirmish-scenario.js").patternTestDeployment(e.saved.patternTest, side, action.plan);
      e.game.deploy(e.world, side, action.plan, prepared);
    } else {
      assertOfficerExecution(e);
      if (!awaiting(e.world, side)) throw fail("This side has no open planning decision.", 409);
      if (action.turn !== sideTurn(e.world, side)) throw fail("Stale turn.", 409);
      if (e.pending[side]) throw fail("This side already sealed its orders.", 409);
      const resolved = resolvePatternOrders(e, side, action.command);
      const world = e.world;
      await validatePlanning(e, side, resolved);
      if (resolved !== action.command) action = { ...action, resolvedCommand: resolved };
      e.pending[side] = e.game.clone(e.game.normalizeCaptainBriefings?.(resolved) ?? resolved);
      watchReviewer.cancel({ matchId: e.saved.id, side });
      if (boundaryRevision !== undefined) validatedSeals.set(e.pending[side], { world, revision: boundaryRevision });
      if (e.saved.planningClock) {
        clockFold(e);
        if (e.clockRun) e.clockRun[side] = null;
        Clock.close(e.saved.planningClock, side, "sealed");
      }
    }
    // Keep the submitted payload in history for exact receipt reconciliation.
    e.saved.history.push({ ...e.game.clone(action), side });
    if (readyToResolve(e)) {
      e.saved.resolutionPending = true;
      if (e.game.Captains)
        e.saved.captainWindow = captainWindowPolicy(matchCaptainStrategy(e), e.game.Captains.algorithms);
    }
  }
  async function automatic(e, boundaryRevision) {
    if (e.world.phase === "complete") return;
    if (Tutorial.isTutorialPreset(e.saved.preset)) {
      if (e.world.phase === "deployment" ? !e.world.plans.b : awaiting(e.world, "b") && !e.pending.b)
        await DrillDirector.submit(e.game.observe(e.world, "b"), action => act(e, "b", action, undefined, boundaryRevision),
          e.saved.preset);
      return;
    }
    for (const side of ["a", "b"]) if (e.saved.controllers[side] === "heuristic" &&
      (e.world.phase === "deployment" ? !e.world.plans[side] : awaiting(e.world, side) && !e.pending[side])) {
      const action = e.policy.decide(e.game.observe(e.world, side), command =>
        (e.game.validateSubmission || e.game.validateCommands)(e.world, side, command));
      await act(e, side, action, undefined, boundaryRevision);
    }
  }
  function scheduleLocalDecision(e) {
    const side = SIDES.find(s => awaiting(e.world, s));
    const eligible = () => !closing && e.world.phase === "planning" && !!e.world.planningSchedule &&
      !e.saved.operatorPause && !e.saved.resolutionPending && !e.transitionFailure && !e.resolving && !e.saving &&
      side && awaiting(e.world, side) && !awaiting(e.world, side === "a" ? "b" : "a") &&
      e.saved.controllers[side] === "heuristic" && SIDES.some(s => e.saved.controllers[s] === "external");
    if (!eligible()) return;
    const world = e.world, { id } = e.saved;
    void enqueue(id, async () => {
      if (e.world !== world || !eligible() || await require("./game-defect.cjs").stop(null, id, logDir)) return;
      const saved = { ...e.saved, history: e.saved.history.slice() }, pending = { ...e.pending };
      try {
        await automatic(e);
        await persist(e, e, { unchangedWorld: true });
        await closeOfficers(e, true);
        await startResolution(e);
      } catch (error) {
        Object.assign(e, { saved, pending });
        await operatorFailures.record(id, { turn: world.turn, time: world.time }, error);
        e.saved.operatorPause = { code: "TRANSITION_FAILED", turn: world.turn, time: world.time };
        e.transitionFailure = operatorPauseFailure(e.saved.operatorPause);
        await persist(e, e, { unchangedWorld: true });
      }
    }).catch(error => telemetryError("Could not run a registered policy's private decision.", {
      matchId: id, code: safeCode(error.code, "TRANSITION_FAILED"),
    }));
  }
  // Planning clock (planning-clock.cjs). Only wall time with an unsealed own
  // decision at a live planning boundary is charged: never deployment,
  // resolution, operator pauses, or time before this host loaded the match.
  function enqueue(id, task) {
    const job = (queues.get(id) || Promise.resolve()).catch(() => {}).then(task);
    queues.set(id, job);
    return job.finally(() => { if (queues.get(id) === job) queues.delete(id); });
  }
  function clockEligible(e, side) {
    const c = e.saved.planningClock, turn = sideTurn(e.world, side), own = c?.sides[side];
    return !!own && !closing && !e.clockStopped && !e.resolving && !e.saved.resolutionPending && !e.saved.operatorPause &&
      !e.restoreFailure && e.world.phase === "planning" && awaiting(e.world, side) && !e.pending[side] &&
      e.saved.controllers[side] === "external" && own.turn === turn && (own.bankMs > 0 || e.clockAttended?.[side] === turn) &&
      c.history.findLast(h => h.side === side && h.turn === turn)?.outcome === "open";
  }
  function clockFold(e, now = planningClockSource.now()) {
    const c = e.saved.planningClock;
    if (!c || !e.clockRun) return;
    for (const side of ["a", "b"]) if (e.clockRun[side] != null) {
      Clock.charge(c, side, now - e.clockRun[side]);
      e.clockRun[side] = now;
    }
  }
  function clockSync(e) {
    const c = e.saved.planningClock;
    if (!c) return;
    const now = planningClockSource.now();
    clockFold(e, now);
    e.clockRun ||= { a: null, b: null };
    const settled = !e.resolving && !e.saved.resolutionPending;
    for (const side of ["a", "b"]) {
      const own = c.sides[side], turn = sideTurn(e.world, side);
      if (!own) continue;
      if (settled && own.turn != null && (own.turn !== turn || e.world.phase !== "planning" || !awaiting(e.world, side)))
        Clock.close(c, side, e.saved.history.some(h => h.phase === "orders" && h.side === side && h.turn === own.turn) ? "sealed" : "ended");
      else if (own.turn === turn && e.pending[side]) Clock.close(c, side, "sealed");
      if (settled && !e.clockStopped && e.world.phase === "planning" && e.saved.controllers[side] === "external" &&
          awaiting(e.world, side) && !e.pending[side] && own.turn !== turn)
        Clock.begin(c, side, turn, { grantIncrement: e.world.decisionCadence !== "fixed-planning" ||
          isSyncMark(e.world.time, e.game.RULES.fixedPlanningWindow) });
      const eligible = clockEligible(e, side);
      if (!eligible) e.clockRun[side] = null;
      else if (e.clockRun[side] == null) e.clockRun[side] = now;
    }
    if (e.clockTimer) { planningClockSource.clearTimeout(e.clockTimer); e.clockTimer = null; }
    const running = ["a", "b"].filter(side => e.clockRun[side] != null);
    if (!running.length || closing) return;
    // Checkpoint at least once a minute; a crash credits at most that interval to the player.
    const delay = Math.max(0, Math.min(60000, ...running.map(side => c.sides[side].bankMs)));
    e.clockTimer = planningClockSource.setTimeout(() => {
      e.clockTimer = null;
      if (closing || entries.get(e.saved.id) !== e) return;
      enqueue(e.saved.id, () => clockTick(e, true)).catch(error =>
        telemetryError("Planning clock tick failed.", { matchId: e.saved.id, code: /^[A-Z0-9_]{1,64}$/.test(String(error.code)) ? error.code : "CLOCK_TICK_FAILED" }));
    }, delay);
    e.clockTimer.unref?.();
  }
  async function clockTick(e, checkpoint = false) {
    const c = e.saved.planningClock;
    if (!c || closing || entries.get(e.saved.id) !== e) return;
    // Clock checkpoints and flag-fall seals respect the background save fence.
    if (e.saving) await e.saving;
    if (closing || entries.get(e.saved.id) !== e) return;
    clockFold(e);
    let flagged = false;
    for (const side of SIDES) if (c.sides[side]?.bankMs <= 0 && clockEligible(e, side)) { flagged = true; await flagFall(e, side); }
    if (!flagged && checkpoint && ["a", "b"].some(side => e.clockRun?.[side] != null)) await save(e.saved, "state", e);
    clockSync(e);
  }
  // An authenticated request at this boundary marks the side as attended. An
  // exhausted bank seals standing orders only for an attended side, so a host
  // left running after a controller or browser stops never plays on for it.
  function clockAttend(e, side) {
    if (!e.saved.planningClock?.sides[side] || e.world.phase !== "planning" || !awaiting(e.world, side)) return;
    (e.clockAttended ||= {})[side] = sideTurn(e.world, side);
  }
  async function flagFall(e, side) {
    const c = e.saved.planningClock, turn = sideTurn(e.world, side);
    e.clockRun[side] = null;
    if (await require("./game-defect.cjs").stop(null, e.saved.id, logDir)) {
      e.clockStopped = true;
      e.watchReviewStopped = true;
      watchReviewer.cancel({ matchId: e.saved.id, forget: true });
      return;
    }
    c.sides[side].bankMs = 0;
    c.sides[side].flagFalls++;
    const command = { groups: [], continue: e.world.ships.filter(ship => ship.side === side && ship.alive !== false &&
      (!ship.inventory || ship.inventory.some(module => module.hp > 0))).map(ship => ship.id) };
    const record = { continued: command.continue.length, draftsDiscarded: true };
    const rollback = { saved: { ...e.saved, history: e.saved.history.slice() }, pending: { ...e.pending } };
    try {
      await act(e, side, { phase: "orders", turn, command });
      Clock.close(c, side, "flag-fall", record, true);
      await automatic(e);
      await persist(e, e, { unchangedWorld: true });
    } catch (error) {
      Object.assign(e, rollback);
      const code = /^[A-Z0-9_]{1,64}$/.test(String(error.code)) ? error.code : "SEAL_FAILED";
      Clock.close(c, side, "flag-fall-unsealed", { ...record, draftsDiscarded: false, sealError: code }, true);
      operatorAlarm(e, { v: 1, producer: "system.planningClock", type: "flag-fall-unsealed", side, code }, { force: true });
      try { await save(e.saved, "state", e); } catch {}
      return;
    }
    e.transitionFailure = null;
    await closeOfficers(e, true);
    await startResolution(e);
  }
  function flagFallRejection(e, side, turn, command) {
    const entry = e.saved.planningClock?.history.findLast(h => h.side === side && h.turn === turn);
    if (entry?.outcome !== "flag-fall") return null;
    const sealed = e.saved.history.find(h => h.phase === "orders" && h.side === side && h.turn === turn);
    if (sealed && hash(sealed.command) === hash(command)) return null;
    return Object.assign(fail("Your planning clock reached 0:00 at this boundary; the server sealed continue-standing-orders for every hull.", 409), {
      code: "PLANNING_CLOCK_EXPIRED", turn,
      recovery: "Your unsealed draft was discarded; standing orders continue. This is not a loss. Observe your next planning decision." });
  }
  function clockView(entry, e, side) {
    const c = entry.saved.planningClock;
    const phase = e.world.phase, pause = e.saved.operatorPause || entry.saved.operatorPause;
    if (!c?.sides[side]) return phase === "complete" && SIDES.some(s => !!c?.sides[s]) ?
      { state: "complete", history: Clock.publicHistory(c) } : null;
    const status = phase === "deployment" ? "deployment-untimed" : phase === "complete" ? "complete" :
      entry.clockStopped ? "stopped" : e.pending[side] ? "sealed" : entry.resolving || e.saved.resolutionPending ? "resolving" :
      pause || entry.restoreFailure ? "paused" : entry.clockRun?.[side] != null ? "running" : "stopped";
    const value = Clock.view(c, side, { runningSince: entry.clockRun?.[side] ?? null, now: planningClockSource.now(),
      state: status, phase, turn: sideTurn(e.world, side), fixedPlanning: e.world.decisionCadence === "fixed-planning" });
    if (phase === "complete") value.history = Clock.publicHistory(c);
    return value;
  }
  async function loadInviteMatch(id) {
    try { return await load(id); }
    catch (error) {
      if (error.code === "ENOENT") throw fail("Match not found.", 404);
      throw error;
    }
  }
  async function fenceInviteWrite(e) {
    if (e.resolutionDone) await e.resolutionDone;
    if (e.saving) await e.saving;
    if (e.restoreFailure || e.transitionFailure?.code === "RECOVERY_PERSIST_FAILED")
      throw fail("Match storage is unavailable. Try again after the host repairs the save.", 503);
  }
  const service = {
    async help() { return protocol(require("./system-model.js")); },
    async create(options = {}, patternLibrary) {
      if (closing) throw fail("Host is closing; no new match can be admitted.", 503);
      if (!options || typeof options !== "object" || Array.isArray(options)) throw fail("Expected match options.");
      if (options.resumeMigration !== undefined || options.resumeFrom !== undefined)
        throw fail("Archive migration is retired; restart this host with the same log directory to resume its save.", 409);
      const preset = options.preset;
      const simulation = Tutorial.getSimulation(preset);
      if (options.inviteMode !== undefined && typeof options.inviteMode !== "boolean" ||
          options.inviteMode && (preset !== undefined || options.patternTest !== undefined || options.controllers?.b !== "external"))
        throw fail("Invite mode requires an external Player B and a non-preset match.");
      if (preset !== undefined) {
        if (!simulation) throw fail("Unknown system-match preset.");
        const pinned = { ...simulation.config, aiOpponent: false };
        for (const [key, value] of Object.entries(options)) {
          if (key === "preset" || key === "inviteMode") continue;
          if (!Object.hasOwn(pinned, key)) throw fail(`${simulation.title} accepts only its pinned match settings.`);
          if (value !== pinned[key]) throw fail(`${simulation.title} does not accept a conflicting ${key} override.`);
        }
        const { aiOpponent, ...config } = pinned;
        options = { ...config, controllers: { a: "external", b: "heuristic" } };
      }
      const skirmish = require("./skirmish-scenario.js");
      if (Object.keys(options).some(k => !["seed", "relicSeed", "controllers", "automatedSides", "budget", "relicCount", "victoryTarget", "arrivalScenario", "executionWindow", "timeLimit", "decisionCadence", "objectiveVisibility", "signalPropagation", "resumeStateHash", "scenario", "defenderSide", "rulesVersion", "planningClock", "patternSorties", "patternTest", "inviteMode", ...skirmish.PARAMETERS].includes(k))) throw fail("Unknown system-match option.");
      let test, testLibrary;
      if (options.patternTest !== undefined) {
        if (Object.keys(options).some(k => !["seed", "budget", "patternTest", "inviteMode"].includes(k)))
          throw fail("Pattern tests accept only seed, budget and the pinned pattern and side.");
        try { options = skirmish.patternTestOptions(options); }
        catch (error) { throw fail(error.message); }
        testLibrary = patternLibrary?.();
        if (!testLibrary) throw fail("Open your private workshop library before testing a pattern.", 403);
        const { id, revision, formation, side } = options.patternTest;
        const { bundle } = await testLibrary.get(id, revision);
        try { test = { ...options.patternTest, ...skirmish.patternTestKit(bundle, formation, side, options.budget ?? 125) }; }
        catch (error) { throw fail(error.message); }
      }
      const rulesVersion = options.rulesVersion === undefined ? OrdinaryRules.DEFAULT_VERSION : options.rulesVersion;
      if (!OrdinaryRules.forVersion(rulesVersion)) throw fail(OrdinaryRules.versionError);
      skirmish.validate(options);
      const planningClock = Clock.create(options.planningClock);
      if (!skirmish.secureSkirmish(options.scenario) && options.timeLimit != null && !require("./system-model.js").RULES.timeLimits.includes(options.timeLimit))
        throw fail("Game time limit must be null or 21600, 43200, 86400, 172800 simulated seconds.");
      if (options.arrivalScenario !== undefined && options.arrivalScenario !== "fold-arrival")
        throw fail("arrivalScenario must be fold-arrival.");
      if (options.signalPropagation !== undefined && !["finite-v1", "instant-v1"].includes(options.signalPropagation))
        throw fail("signalPropagation must be finite-v1 or instant-v1.");
      if (options.decisionCadence !== undefined && !["standard", "extended-tactical", "fixed-planning"].includes(options.decisionCadence))
        throw fail("decisionCadence must be standard, extended-tactical or fixed-planning.");
      if (options.budget !== undefined && (!Number.isInteger(options.budget) || options.budget < 25 || options.budget > 300 || options.budget % 5))
        throw fail("Fleet budget must be 25–300 points in steps of 5; both sides receive the same allowance.");
      if (options.executionWindow !== undefined && ((options.decisionCadence ?? "standard") !== "standard" ||
        !Number.isInteger(options.executionWindow) || options.executionWindow < minimumCommanderWindow ||
        options.executionWindow > 3600 || options.executionWindow % 30))
        throw fail(`Execution window must be ${minimumCommanderWindow}–3600 seconds in steps of 30 with standard order windows.`);
      const count = options.relicCount ?? 3, target = options.victoryTarget ?? 2;
      if (!Number.isInteger(count) || count < 1 || count > 3 || !Number.isInteger(target) || target < 1 || target > count)
        throw fail("Choose 1–3 relics and an extraction target from 1 to the relic count.");
      const controllers = options.controllers || { a: "external", b: "heuristic" };
      if (!["a", "b"].every(s => ["external", "heuristic"].includes(controllers[s])) ||
        Object.keys(controllers).some(s => !["a", "b"].includes(s))) throw fail("Choose external or heuristic for both sides.");
      const externalCount = Number(controllers.a === "external") + Number(controllers.b === "external");
      const automatedSides = options.automatedSides ?? [];
      if (!Array.isArray(automatedSides) || automatedSides.length > 2 || new Set(automatedSides).size !== automatedSides.length ||
          automatedSides.some(side => side !== "a" && side !== "b") || options.inviteMode && automatedSides.length)
        throw fail("Automated sides must be distinct registered sides and cannot use human invitations.");
      if (options.patternSorties !== undefined && (typeof options.patternSorties !== "boolean" ||
          options.patternSorties && !options.patternTest && externalCount === 0))
        throw fail("Tactical sorties require at least one external side.");
      if (options.seed !== undefined && (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > 0xffffffff)) throw fail("Seed must be an unsigned 32-bit integer.");
      if (options.relicSeed !== undefined && (!Number.isInteger(options.relicSeed) || options.relicSeed < 0 || options.relicSeed > 0xffffffff))
        throw fail("Relic seed must be an unsigned 32-bit integer.");
      if (closing) throw fail("Host is closing; no new match can be admitted.", 503);
      if (creating + [...entries.values()].filter(e => e.world.phase !== "complete").length >= 16) throw fail("16 live system matches are already loaded.", 429);
      creating++;
      try {
      const build = { id: sourceCommit() || "development" }, id = crypto.randomUUID();
      const game = loadGame(), policy = require("./system-policy.js");
      const seed = options.seed ?? 1573, relicSeed = options.relicSeed ?? crypto.randomBytes(4).readUInt32LE();
      const objectiveOptions = { deploymentBudgetPolicy: "exact-v1", objectiveVisibility: options.objectiveVisibility ?? "public-v1", relicCount: options.relicCount ?? (options.scenario ? 1 : game.RULES.relicCount),
        victoryTarget: options.victoryTarget ?? (options.scenario ? 1 : game.RULES.victoryTarget), decisionCadence: options.decisionCadence ?? "standard",
        ...(options.scenario ? { scenario: options.scenario, defenderSide: options.defenderSide ?? "a" } : {}),
        ...Object.fromEntries(require("./skirmish-scenario.js").PARAMETERS.filter(key => options[key] !== undefined).map(key => [key, options[key]])),
        budget: options.budget ?? game.RULES.budget,
        ...(options.signalPropagation === "instant-v1" ? { signalPropagation: "instant-v1" } : {}),
        ...(options.timeLimit === undefined ? {} : { timeLimit: options.timeLimit }),
        ...(options.arrivalScenario === undefined ? {} : { arrivalScenario: options.arrivalScenario }),
        ...(options.executionWindow === undefined ? {} : { executionWindow: options.executionWindow }),
        rulesVersion };
      const world = game.create(seed, relicSeed, simulation?.predeployed ?
        { ...objectiveOptions, tutorialDrill: (world, createHull, defaultOrders) =>
          TutorialDrills.configure(world, simulation, createHull, defaultOrders) } : objectiveOptions), players = {};
      if (simulation?.predeployed) await game.warmTutorialDrill(world);
      const auth = {};
      for (const side of ["a", "b"]) { const token = newToken(); players[side] = { side, token }; auth[side] = tokenHash(token); }
      const link = options.inviteMode ? newInvite() : null;
      const saved = { schemaVersion: SCHEMA, kind: "system-match", id, buildId: build.id, seed, relicSeed, objectiveOptions,
        controllers, auth, history: [], createdAt: new Date().toISOString(),
        ...(automatedSides.length && { automatedSides }),
        ...(link ? { invite: link.invite } : {}),
        ...(preset ? { preset, tutorialPolicyVersion: DrillDirector.VERSION } : {}),
        ...(options.patternSorties ? { patternSorties: true } : {}),
        ...(test ? { patternTest: test } : {}),
        ...(planningClock ? { planningClock } : {}),
        ...(backgroundResolution ? { resolutionPolicy: "background-v1" } : {}) };
      if (game.Captains) {
        saved.captainDecisions = [];
        const strategy = (!preset || preset === Tutorial.AI_CAPTAINS_ID) && captainStrategy || game.Captains.algorithms;
        saved.captainStrategy = { id: strategy.id, version: strategy.version, builtin: strategy === game.Captains.algorithms,
          defaultCaptains: !!strategy.capabilities?.conversation };
      }
      const entry = { saved, world, game, policy, pending: { a: null, b: null } };
      if (test) entry.patternProfiles = { [test.side]: testLibrary };
      attachTruth(entry);
      live.attach(entry);
      await fs.mkdir(path.dirname(filename(id)), { recursive: true, mode: 0o700 });
      await automatic(entry, 1); await persist(entry);
      entries.set(id, entry);
      await startResolution(entry);
      clockSync(entry);
      return { matchId: id, buildId: build.id, players: preset || link ? { a: players.a } : test ? { [test.side]: players[test.side] } : players, logPath: filename(id),
        ...(link ? { invite: { token: link.token, expiresAt: link.invite.expiresAt } } : {}),
        ...(saved.continuation ? { continuation: saved.continuation } : {}) };
      } finally { creating--; }
    },
    async claimInvite(id, inviteToken) {
      if (closing) throw fail("Host is closing; no new request can be admitted.", 503);
      if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) throw fail("Invalid match ID.");
      if (typeof inviteToken !== "string" || !/^[a-f0-9]{64}$/.test(inviteToken)) throw fail("Malformed invite link.");
      return enqueue(id, async () => {
        const e = await loadInviteMatch(id);
        await fenceInviteWrite(e);
        const { invite } = e.saved;
        if (!invite) throw fail("This match does not have an invite link.");
        if (invite.used) throw fail("This invite link has already been used.", 410);
        if (Date.now() > invite.expiresAt) throw fail("This invite link has expired. Ask Player A to generate a new invite.", 410);
        if (!crypto.timingSafeEqual(Buffer.from(tokenHash(inviteToken), "hex"), Buffer.from(invite.hash, "hex")))
          throw fail("Invalid invite link.", 403);
        const token = newToken(), auth = { ...e.saved.auth, b: tokenHash(token) };
        const claimed = { ...invite, used: true, claimedAt: new Date().toISOString() };
        await store.update({ ...e.saved, auth, invite: claimed });
        Object.assign(e.saved, { auth, invite: claimed });
        return { matchId: id, side: "b", token };
      });
    },
    async inviteStatus(id, token) {
      if (closing) throw fail("Host is closing; no new request can be admitted.", 503);
      const e = await loadInviteMatch(id);
      if (typeof token !== "string" || tokenHash(token) !== e.saved.auth.a) throw fail("Wrong Player A credential.", 403);
      const { invite } = e.saved;
      return { inviteMode: !!invite, claimed: !!invite?.used, claimedAt: invite?.claimedAt || null, expiresAt: invite?.expiresAt || null };
    },
    async regenerateInvite(id, token) {
      if (closing) throw fail("Host is closing; no new request can be admitted.", 503);
      return enqueue(id, async () => {
        const e = await loadInviteMatch(id);
        if (typeof token !== "string" || tokenHash(token) !== e.saved.auth.a) throw fail("Wrong Player A credential.", 403);
        await fenceInviteWrite(e);
        if (e.saved.controllers.b !== "external" || await isManagedOpponent?.(id))
          throw fail("Invite links require an external, human Player B.");
        if (e.saved.invite?.used) throw fail("Player B has already joined this match.", 409);
        const link = newInvite();
        await store.update({ ...e.saved, invite: link.invite });
        e.saved.invite = link.invite;
        return { token: link.token, expiresAt: link.invite.expiresAt };
      });
    },
    async playbackSide(id, token) {
      if (closing) throw fail("Host is closing; no new request can be admitted.", 503);
      if (typeof token !== "string") throw fail("Wrong player credential.", 403);
      const { saved } = entries.get(id) ?? await loadInviteMatch(id);
      const digest = tokenHash(token);
      const side = ["a", "b"].find(s => digest === saved.auth[s]);
      if (!side) throw fail("Wrong player credential.", 403);
      return side;
    },
    async orderHistory(id, token, signal) {
      if (closing) throw fail("Host is closing; no new request can be admitted.", 503);
      if (typeof token !== "string") throw fail("Wrong player credential.", 403);
      return enqueue(id, async () => {
        signal?.throwIfAborted();
        const e = await loadInviteMatch(id), digest = tokenHash(token);
        const side = ["a", "b"].find(s => digest === e.saved.auth[s]);
        if (!side) throw fail("Wrong player credential.", 403);
        signal?.throwIfAborted();
        return summarizeOwnOrders(e.saved.history, side);
      });
    },
    async stopWatchReviews(id, token) {
      const e = await load(id);
      if (!["a", "b"].some(side => typeof token === "string" && tokenHash(token) === e.saved.auth[side]))
        throw fail("Wrong player credential.", 403);
      e.watchReviewStopped = true;
      watchReviewer.cancel({ matchId: id, forget: true });
    },
    async request(id, token, action, body = {}, { nonblockingLoad = false, signal = null, patternLibrary } = {}) {
      if (closing) throw fail("Host is closing; no new request can be admitted.", 503);
      if (action === "compile") {
        const observation = await service.request(id, token, "", {}, { nonblockingLoad: true, signal });
        if (!body || body.turn !== observation.turn || typeof body.shipId !== "string" ||
            body.boundaryRevision !== undefined && body.boundaryRevision !== observation.boundaryRevision ||
            Object.keys(body).some(k => !["turn", "boundaryRevision", "shipId", "program", "context"].includes(k)))
          throw Object.assign(fail("Compilation requires the current turn, own shipId and exact program."), { code: "CAPTAIN_COMPILE_REQUEST" });
        if (observation.own.find(ship => ship.id === body.shipId)?.officerRouting?.mode === "deterministic-only")
          throw Object.assign(fail("Pattern children use reviewed local policies only.", 409), { code: "PATTERN_LOCAL_ONLY" });
        const entry = entries.get(id);
        signal?.throwIfAborted();
        watchReviewer.cancel({ matchId: id, side: observation.side, shipId: body.shipId });
        return planningCompiler.request({ matchId: id, observation, shipId: body.shipId, program: body.program, context: body.context,
          ...(entry?.game.Captains ? { matchStrategy: matchCaptainStrategy(entry) } : {}) });
      }
      if (nonblockingLoad && !entries.has(id)) {
        let timer;
        try {
          // A missing archive falls through to the queued path's history-unavailable handling.
          const ready = await Promise.race([load(id, true).catch(error => {
            if (error.code === "ENOENT") return "missing";
            throw error;
          }), new Promise(resolve => {
            timer = setTimeout(() => resolve(null), 50);
          })]);
          if (!ready) throw Object.assign(fail("Match is loading its verified accepted boundary; retry this read.", 503), {
            code: "MATCH_LOADING", retryAfter: 1,
            recovery: "Retry the same read. Do not retry an uncertain submission; reconcile its receipt after loading.",
          });
        } finally { clearTimeout(timer); }
      }
      // Forecasts own the mutation queue, not the accepted observation. Keep both
      // players' reads responsive while a long read-only projection yields.
      const current = entries.get(id);
      if (action === "watch-review" || action === "watch-review-cancel") {
        const e = current || await load(id);
        const side = ["a", "b"].find(s => typeof token === "string" && tokenHash(token) === e.saved.auth[s]);
        if (!side) throw fail("Wrong player credential.", 403);
        signal?.throwIfAborted();
        const cancel = action === "watch-review-cancel";
        const fields = cancel ? ["shipId", "boundaryRevision"] : ["shipId", "boundaryRevision", "decision"];
        if (!body || Object.keys(body).some(k => !fields.includes(k)) || typeof body.shipId !== "string" ||
            !body.shipId || body.shipId.length > 128 || !Number.isSafeInteger(body.boundaryRevision) ||
            (!cancel && !["dismiss", "applied"].includes(body.decision))) throw fail("Invalid watch-review request.");
        const observation = state(e, side);
        if (observation.phase !== "planning" || observation.resolving || observation.submitted || observation.operatorPaused ||
            body.boundaryRevision !== observation.boundaryRevision)
          throw fail("Watch review requires your current unsealed planning boundary.", 409);
        if (!observation.own.some(ship => ship.id === body.shipId && ship.alive && ship.editable !== false && !ship.locked))
          throw fail("Choose a surviving own hull.", 404);
        if (cancel) {
          watchReviewer.cancel({ matchId: id, side, shipId: body.shipId });
          return { shipId: body.shipId, boundaryRevision: body.boundaryRevision, status: "cancelled" };
        }
        const review = watchReviewer.decide({ matchId: id, side, ...body });
        if (!review) throw fail("No current watch-review proposal for this hull.", 409);
        return { shipId: body.shipId, ...review };
      }
      let admission;
      if (current && ["deploy", "orders", "concede"].includes(action)) {
        const side = ["a", "b"].find(s => typeof token === "string" && tokenHash(token) === current.saved.auth[s]);
        if (!side) throw fail("Wrong player credential.", 403);
        admission = { side, action, turn: body.turn, hash: hash(body) };
        (current.admissions ||= new Set()).add(admission);
      }
      if ((!action || privateReads.has(action)) &&
          (current?.forecasting || current?.resolving || current?.saving)) {
        const side = ["a", "b"].find(s => typeof token === "string" && tokenHash(token) === current.saved.auth[s]);
        if (!side) throw fail("Wrong player credential.", 403);
        clockAttend(current, side);
        if (action) return readAction(current, side, action, body);
        const value = state(current, side);
        return nonblockingLoad ? value : cloneJSON(value);
      }
      const previous = queues.get(id) || Promise.resolve();
      const job = previous.catch(() => {}).then(async () => {
        let e;
        try { e = await load(id); }
        catch (error) {
          if (action === "history" && error.code === "ENOENT")
            throw Object.assign(fail("No live history context is available for this match.", 404),
              { code: "HISTORY_UNAVAILABLE" });
          throw error;
        }
        const side = ["a", "b"].find(s => typeof token === "string" && tokenHash(token) === e.saved.auth[s]);
        if (!side) throw fail("Wrong player credential.", 403);
        clockAttend(e, side);
        await clockTick(e);
        if (!action) return state(e, side);
        if (privateReads.has(action)) return readAction(e, side, action, body);
        // Save fence: no forecast, seal or resolution runs until the observed
        // boundary is durable (or its failed save has been rolled back).
        if (e.saving) await e.saving;
        // A forecast whose client already gave up would only delay the retry queued behind it.
        if (signal?.aborted && ["validate", "preview", "ballistic", "salvo", "pattern"].includes(action))
          throw disconnectedForecast("The requesting client disconnected before this forecast started; it was skipped.");
        if (e.transitionFailure?.code === "RECOVERY_PERSIST_FAILED") throw fail(e.transitionFailure.recovery, 500);
        if (e.restoreFailure) throw Object.assign(fail(e.transitionFailure.message, 503), e.transitionFailure);
        const sleeping = e.world.phase === "planning" && !awaiting(e.world, side) && action !== "step";
        if (!sleeping && e.saved.operatorPause && ["deploy", "orders", "step", "concede", "staff"].includes(action))
          throw Object.assign(fail("This match is paused for operator review; no command was accepted.", 409), {
            code: "OPERATOR_PAUSED", cause: e.saved.operatorPause.code, turn: sideTurn(e.world, side),
            recovery: operatorPauseFailure(e.saved.operatorPause).recovery });
        if (e.resolving || sleeping) {
          const prior = action === "orders" && e.saved.history.find(h =>
            h.side === side && h.phase === "orders" && h.turn === body.turn);
          if (prior && hash(prior.command) === hash(body.command)) return state(e, side);
          if (action === "orders") { const expired = flagFallRejection(e, side, body.turn, body.command); if (expired) throw expired; }
          throw Object.assign(fail("Your orders are sealed and execution is resolving. Observe without resubmitting; reconsider concession at your next planning decision.", 409),
            { code: "TURN_RESOLVING", recovery: "Wait for the next accepted boundary, observe, then reconsider your action." });
        }
        if (action !== "step" && e.saved.controllers[side] !== "external") throw fail("This side is controlled by its registered policy.", 409);
        if (action === "planning-world") {
          if (e.world.phase !== "planning")
            throw Object.assign(fail("Client planning is unavailable at this boundary.", 409), { code: "PLANNING_BOUNDARY_UNAVAILABLE" });
          const project = e.game.planningProjection;
          // Live replay wraps mutating methods, not the current engine's private projection.
          if (e.saved.sourceDir || typeof project !== "function" || project !== loadGame().planningProjection)
            throw Object.assign(fail("This match does not support client planning.", 409), { code: "PLANNING_WORKER_UNSUPPORTED" });
          const { world } = e.game.planningProjection(e.world, side, undefined, { browser: true });
          return { matchId: id, side, turn: sideTurn(e.world, side), boundaryRevision: playerRevision(e, side), world };
        }
        const before = e.saved.history.length;
        const mutating = ["deploy", "orders", "step", "concede"].includes(action);
        const pendingOnly = ["orders", "step"].includes(action) && e.world.phase === "planning";
        let rollback;
        if (mutating) e.activeMutation = { action, side, turn: body.turn, hash: hash(body) };
        try {
          rollback = mutating ? { saved: { ...e.saved, history: e.saved.history.slice() },
            world: e.world, pending: { ...e.pending } } : null;
          if (action === "concede") {
            if (typeof e.game.concede !== "function") throw Object.assign(fail("This source-pinned match predates voluntary concession.", 409),
              { code: "CONCESSION_UNAVAILABLE", recovery: "Continue the original match normally; new matches support concession. Do not edit archived sources." });
            const prior = e.saved.history.find(h => h.side === side && h.phase === "concession" && h.turn === body.turn);
            if (prior) {
              if (Object.keys(body).some(key => !["phase", "turn"].includes(key)) ||
                  hash({ phase: body.phase, turn: body.turn }) !== hash({ phase: prior.fromPhase, turn: prior.turn }))
                throw fail("Concession already accepted with different contents.", 409);
              return state(e, side);
            }
            e.game.concede(e.world, side, body);
            watchReviewer.cancel({ matchId: id, forget: true });
            e.saved.history.push({ phase: "concession", fromPhase: body.phase, turn: body.turn, side });
            await persist(e); e.transitionFailure = null;
            return state(e, side);
          }
          if (action === "staff") {
            if (!staffOfficer || !e.game.Captains) throw fail("No staff-officer drafting strategy is configured.", 503);
            const ship = e.world.ships.find(s => s.id === body.shipId && s.side === side && s.alive);
            if (ship?.patternSlot) throw Object.assign(fail("Pattern children use reviewed local policies only.", 409), { code: "PATTERN_LOCAL_ONLY" });
            if (!ship || typeof body.text !== "string" || !body.text.trim() || body.text.length > 4000 ||
                body.turn !== sideTurn(e.world, side) || Object.keys(body).some(k => !["shipId", "text", "turn"].includes(k)))
              throw fail("Staff drafts require current turn, a surviving own shipId, and text of1-4000 characters.");
            const proposal = await e.game.Captains.draftStandingOrders(staffOfficer, {
              text: body.text, observation: e.game.Captains.observation(e.world, e.game, ship),
              currentProgram: e.game.clone(e.game.Captains.ensure(ship).program),
              schema: { captain: protocol(e.game).contracts.captains, flight: protocol(e.game).flightModes },
            }, { timeoutMs: captainTimeoutMs ?? 10000 });
            e.game.validateCommands(e.world, side, { groups: [{ shipIds: [ship.id], captain: proposal.program }] });
            return { turn: sideTurn(e.world, side), shipId: ship.id, baseRevision: ship.captain.revision, ...proposal };
          }
          if (action === "step") {
            if (!["a", "b"].every(s => e.saved.controllers[s] === "heuristic")) throw fail("Step requires two registered heuristic controllers.");
            if (body.turn !== sideTurn(e.world, side)) throw fail("Stale turn.", 409);
            await automatic(e, e.saved.boundary.latest.revision + 1);
            await persist(e); e.transitionFailure = null; await closeOfficers(e, true);
            await startResolution(e); return state(e, side);
          }
          if (action === "pattern") return body.request ? await strikePattern(e, side, body, signal) : await patternPreview(e, side, body, patternLibrary);
          if (action === "validate") {
            if (body.phase === "deployment") {
              const formed = await formedDeployment(e, side, body.plan, patternLibrary);
              const result = formed?.review ?? e.game.validateDeployment(e.world, side, body.plan);
              require("./skirmish-scenario.js").patternTestDeployment(e.saved.patternTest, side, body.plan);
              const build = __dirname, Commands = require("./play-commands.js");
              if (!Commands.deploymentDefaults) return result;
              const normalized = Commands.normalizeDeployment(body.plan, require(path.join(build, "game-model.js")).defaultOrders());
              return { ...result, defaults: Commands.deploymentDefaults(body.plan, normalized) };
            }
            if (body.phase !== "orders") throw Object.assign(fail("Validation requires a top-level phase: deployment or orders."), {
              code: "INVALID_COMMAND", issues: [{ code: "VALIDATION_PHASE", path: "phase", actual: body.phase ?? null,
                message: "Validation requires a top-level phase: deployment or orders.",
                recovery: 'Use {"phase":"orders","turn":<current turn>,"command":{...}}; for deployment use {"phase":"deployment","plan":{...}}.' }],
            });
            if (body.turn !== sideTurn(e.world, side)) throw fail("Stale turn.", 409);
            require("./captain-planning.cjs").assertReady(body.command, e.game.Captains && matchCaptainStrategy(e).capabilities);
            const command = resolvePatternOrders(e, side, body.command);
            const result = await validatePlanning(e, side, command, signal);
            return body.command?.patternStrike ? reviewScheduledStrikeSensor(result, command) : result;
          }
          if (action === "ballistic" || action === "salvo") {
            if (body.turn !== sideTurn(e.world, side) || e.world.phase !== "planning") throw fail("Stale or non-planning boundary.", 409);
            const helper = action === "ballistic" ? e.game.ballisticAimAsync : e.game.coordinateSalvoAsync;
            if (typeof helper !== "function")
              throw Object.assign(fail(`This pinned source has no ${action === "ballistic" ? "ballistic aim" : "salvo coordination"} helper.`, 409), {
                code: action === "ballistic" ? "BALLISTIC_AIM_UNAVAILABLE" : "SALVO_UNAVAILABLE",
                recovery: "Keep the archive unchanged; use its existing complete route previews." });
            try { return await forecast(e, () => helper(e.world, side, body.request, { signal })); }
            catch (error) {
              if (signal?.aborted) throw disconnectedForecast("The requesting client disconnected; the forecast was stopped.");
              const subjects = action === "ballistic" ? [body.request] : body.request?.entries;
              throw planningFailure(error, { groups: Array.isArray(subjects) ?
                subjects.map(entry => ({ shipIds: [entry?.shipId], flight: entry })) : [] }, "preview");
            }
          }
          if (action === "preview") {
            if (body.turn !== sideTurn(e.world, side)) throw fail("Stale turn.", 409);
            if (body.alternatives !== undefined) {
              if (body.command !== undefined || !Array.isArray(body.alternatives) || body.alternatives.length < 1 ||
                body.alternatives.length > 4 || !Number.isFinite(body.horizon) || body.horizon < .05 || body.horizon > 21600 ||
                body.alternatives.some(a => !a || typeof a.name !== "string" || !a.name.trim() || a.name.length > 80 || !a.command) ||
                new Set(body.alternatives.map(a => a.name)).size !== body.alternatives.length)
                throw Object.assign(fail("Compare 1-4 uniquely named command alternatives with an explicit common horizon of .05-21600 seconds; omit command."), {
                  code: "INVALID_COMMAND", issues: [{ code: "PREVIEW_ALTERNATIVES", path: "alternatives",
                    message: "Invalid bounded route comparison.", recovery: "Supply {turn,horizon,alternatives:[{name,command}]}." }] });
              const alternatives = [];
              for (const a of body.alternatives) {
                try { alternatives.push({ name: a.name, forecast: await preview(e, side, a.command,
                  { horizon: body.horizon, arriveBy: body.arriveBy, propulsionLoss: body.propulsionLoss }) }); }
                catch (error) {
                  if (!["INVALID_COMMAND", "PREVIEW_UNAVAILABLE"].includes(error.code)) throw error;
                  alternatives.push({ name: a.name, error: { code: error.code, message: error.message, issues: error.issues } });
                }
              }
              return { turn: sideTurn(e.world, side), start: e.world.time, horizon: body.horizon,
                basis: "Independent forecasts from the same own-information snapshot, not an optimized or synchronized course.",
                alternatives };
            }
            return await preview(e, side, body.command, { horizon: body.horizon, arriveBy: body.arriveBy,
              propulsionLoss: body.propulsionLoss });
          }
          let decision;
          if (action === "deploy") decision = { phase: "deployment", plan: body.plan };
          else if (action === "orders") {
            if (Object.hasOwn(body.command ?? {}, "patternInstall") || Object.hasOwn(body.command ?? {}, "patternStrikeInstall"))
              PatternBind.reject("$.patternInstall", "internal field", "reviewed proposal token", "Stage a reviewed tactical pattern instead.");
            decision = { phase: "orders", turn: body.turn, command: body.command };
            const expired = flagFallRejection(e, side, body.turn, body.command);
            if (expired) throw expired;
          } else throw fail("Unknown system action.", 404);
          const prior = e.saved.history.find(h => h.side === side && h.phase === decision.phase &&
            (h.phase === "deployment" || h.turn === decision.turn)) ||
            (decision.phase === "orders" && decision.turn === e.saved.initialState?.turn && e.saved.initialPending?.[side] ?
              { phase: "orders", turn: decision.turn, command: e.saved.initialPending[side], side } : null);
          if (prior) {
            const { resolvedCommand, ...receipt } = prior;
            if (hash(receipt) !== hash({ ...decision, side })) throw fail("Decision already sealed with different contents.", 409);
            return state(e, side);
          }
          if (decision.phase === "orders" && e.world.phase === "planning") {
            require("./captain-planning.cjs").assertReady(decision.command, e.game.Captains && matchCaptainStrategy(e).capabilities);
          }
          await act(e, side, decision, patternLibrary);
          await automatic(e, e.saved.boundary.latest.revision + Number(!pendingOnly));
          await persist(e, e, { unchangedWorld: pendingOnly }); e.transitionFailure = null;
          await closeOfficers(e, true);
          // A fixed-planning order seal changes pending inputs, not the accepted world.
          await startResolution(e);
          return state(e, side);
        } catch (error) {
          if (mutating) e.truth?.outcome(e.world.time, "execution-rolled-back", { turn: e.world.turn, code: error.code || "TRANSITION_FAILED" });
          if (rollback && e.saved.history.length !== before) {
            try { await e.officerExecution?.drain(); } catch {}
            live.abort(e);
            Object.assign(e, rollback);
            const restored = await store.read(id);
            require("./system-battle.js").discard(e.world);
            e.world = restored.state.world;
            e.saved = restored.saved;
            e.pending = pendingOrders(e.saved, e.world);
            await restoreBoundary(e.game, restored.state);
            live.attach(e, false);
            e.transitionFailure = { code: "TRANSITION_FAILED", turn: e.world.turn,
              message: "The transition failed. Your last accepted state and sealed inputs are intact.",
              recovery: "Read readiness; retry or revise your unsealed command. No failed-transition progress was accepted." };
            console.error("System transition failed; restored accepted in-memory state:", error);
            if (error.code === "CONTACT_CAPACITY") {
              pauseForContactCapacity(e, error); finishOperatorAlarms(e);
              try { await persist(e); }
              catch { e.transitionFailure = { ...e.transitionFailure, code: "RECOVERY_PERSIST_FAILED" }; }
            }
            if (officerStore.configured) {
              try { await persist(e); }
              catch { e.transitionFailure.code = "RECOVERY_PERSIST_FAILED"; }
              await closeOfficers(e, true);
            }
            throw Object.assign(fail(e.transitionFailure.message, 500), e.transitionFailure);
          }
          if (mutating && error.code === "INVALID_COMMAND" && e.saved.history.length === before) {
            await recordRejection(id, side, action, body, error);
          }
          if (error.status) throw error;
          throw Object.assign(fail(error.message), String(error.code || "").startsWith("CAPTAIN_") ? { code: error.code } : {});
        } finally {
          if (mutating) { delete e.activeMutation; if (!e.resolving) finishOperatorAlarms(e); }
          clockSync(e);
        }
      });
      queues.set(id, job);
      try {
        const value = await job;
        return nonblockingLoad ? value : cloneJSON(value);
      } finally {
        if (admission) current.admissions.delete(admission);
        if (queues.get(id) === job) queues.delete(id);
      }
    },
    async close() {
      closing = true;
      watchReviewer.close();
      return closePromise ||= (async () => {
        await planningCompiler.close();
        await Promise.allSettled([...queues.values(), ...loading.values()]);
        while (creating) await new Promise(resolve => setImmediate(resolve));
        await Promise.all([...entries.values()].map(e => e.resolutionDone));
        await Promise.all([...entries.values()].map(e => e.saving));
        for (const e of entries.values()) if (e.saved.planningClock) {
          clockFold(e); e.clockRun = { a: null, b: null };
          if (e.clockTimer) { planningClockSource.clearTimeout(e.clockTimer); e.clockTimer = null; }
          if (!e.restoreFailure && !e.saved.resolutionPending) try { await save(e.saved, "state", e); }
          catch { telemetryError("Planning clock checkpoint failed at shutdown.", { matchId: e.saved.id }); }
        }
        await Promise.all([...entries.values()].flatMap(e => Object.values(e.recordedHistory || {}).map(h => h.close())));
        await live.close();
        await truth.close();
        for (const e of entries.values()) require("./system-battle.js").discard(e.world);
        await store.close();
        return [];
      })();
    },
    // Operator-only: lift a durable pause after review. Its exact code and
    // turn are required; play then resumes from the restored boundary.
    async clearOperatorPause(id, { code, turn } = {}) {
      if (closing) throw fail("Host is closing; no new request can be admitted.", 503);
      const previous = queues.get(id) || Promise.resolve();
      const job = previous.catch(() => {}).then(async () => {
        const e = await load(id);
        if (e.resolutionDone) await e.resolutionDone;
        if (e.saving) await e.saving;
        const pause = e.saved.operatorPause;
        if (!pause || pause.code !== code || pause.turn !== turn)
          throw Object.assign(fail("No operator pause with that code and turn.", 409), { code: "OPERATOR_PAUSE_MISMATCH" });
        delete e.saved.operatorPause;
        e.transitionFailure = null;
        await persist(e, e, { unchangedWorld: true });
        await startResolution(e);
        scheduleLocalDecision(e);
        clockSync(e);
        return { matchId: id, cleared: { ...pause } };
      });
      queues.set(id, job);
      try { return await job; }
      finally { if (queues.get(id) === job) queues.delete(id); }
    },
    // Operator-only hold: rejects commands and stops both planning clocks
    // until clearOperatorPause(id, {code:"OPERATOR_HOLD", turn}).
    async setOperatorPause(id, { code } = {}) {
      if (closing) throw fail("Host is closing; no new request can be admitted.", 503);
      if (code !== "OPERATOR_HOLD") throw Object.assign(fail("Only an OPERATOR_HOLD pause can be set.", 400), { code: "OPERATOR_PAUSE_CODE" });
      return enqueue(id, async () => {
        const e = await load(id);
        if (e.saved.operatorPause) throw Object.assign(fail("This match is already paused for operator review.", 409),
          { code: "OPERATOR_PAUSED", cause: e.saved.operatorPause.code });
        if (e.resolutionDone) await e.resolutionDone;
        clockFold(e);
        watchReviewer.cancel({ matchId: id });
        e.saved.operatorPause = { code, turn: e.world.turn, time: e.world.time, pausedAt: new Date().toISOString() };
        e.transitionFailure = operatorPauseFailure(e.saved.operatorPause);
        clockSync(e);
        await persist(e, e, { unchangedWorld: true });
        return { matchId: id, paused: { ...e.saved.operatorPause } };
      });
    },
    checkpointStatus() { return { status: "retired", replacement: "accepted-boundary-save" }; },
    operatorFailureStatus(id) { return operatorFailures.status(id); },
    // Operator-only: the observed (accepted) boundary versus the boundary the
    // manifest durably names. Accepted may lead durable only while saving.
    saveStatus(id) {
      const e = entries.get(id);
      if (!e) return null;
      const durable = e.saved.boundary?.latest.revision ?? null, d = e.durability || {};
      return { matchId: id, state: d.state || (durable === null ? "unsaved" : "durable"),
        acceptedRevision: d.state === "saving" ? d.acceptedRevision : durable,
        durableRevision: d.state === "saving" ? d.durableRevision : durable,
        savingSince: d.savingSince || null, durableAt: d.durableAt || null, lastFailure: d.lastFailure || null,
        lastSave: e.lastSave ? { revision: e.lastSave.revision, bytes: e.lastSave.bytes,
          expandedBytes: e.lastSave.expandedBytes ?? null, snapshotMs: e.lastSave.snapshotMs ?? null,
          elapsedMs: e.lastSave.elapsedMs ?? null, totalElapsedMs: e.lastSave.totalElapsedMs ?? null } : null };
    },
    async waitForSave(id) { await entries.get(id)?.saving; return service.saveStatus(id); },
    truthLedgerStatus(id) { return truth.status(id); },
    // Truth-ledger samples are recorded after durability; drain pending saves first.
    async waitForTruthLedger() {
      await Promise.all([...entries.values()].map(e => e.saving));
      return truth.flush();
    },
    runtimeCacheStatus() { return { status: "retired", replacement: "accepted-boundary-save" }; },
    liveReplayStatus(id) { return live.status(id); },
    liveReplayActive(id) { return live.isActive(id); },
    // Replay acceptance follows durability, so drain pending background saves first.
    async waitForLiveReplay() {
      await Promise.all([...entries.values()].map(e => e.saving));
      return live.idle();
    },
    async waitForCheckpoint() {},
    async waitForRuntimeCache() {},
  };
  return service;
}
module.exports = { createSystemService, replayRecord, replayActions, protocol, hash, serializationDiagnostics };
