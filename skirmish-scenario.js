"use strict";
const { minimumCommanderWindow } = require("./ordinary-parameters.js");
const Rules = require("./ordinary-rules.js");
const Commands = require("./play-commands-core.js");
const PatternSchema = require("./pattern-schema.js");
const FairPlans = require("./fair-plans.js");
const EndConditions = require("./end-conditions.js");
const { SKIRMISH_V2: ID, SKIRMISH_V1: LEGACY_ID, SKIRMISH_V3: V3_ID, secureSkirmish } = Rules;
// Close-start combat test: the attacker reaches laser range in about95 s with two paused
// approach boundaries; secure work keeps the nominal arrival + 750 s engagement margin.
const DEFAULTS = Object.freeze({ excavationDone: 2950, attackerDistance: 6000, attackerSpeed: 40,
  engagementMargin: 750, timeLimit: 1350, executionWindow: minimumCommanderWindow });
const V3_DEFAULTS = Object.freeze({ ...DEFAULTS, excavationDone: 0, attackerDistance: 24000, timeLimit: 4500 });
const PLACEMENT_RADIUS = 15000, PLACEMENT_CLEARANCE = 1.2;
const defaultsFor = id => id === V3_ID ? V3_DEFAULTS : DEFAULTS;
const defenderPlacement = (world, side) => world.skirmish?.id === V3_ID && world.rules?.version === 21 &&
  world.skirmish.defenderSide === side;
const PARAMETERS = Object.freeze(["excavationDone", "attackerDistance", "attackerSpeed", "engagementMargin"]);
const PATTERN_TEST = Object.freeze({ excavationDone: 0, attackerDistance: 90000, attackerSpeed: 60,
  engagementMargin: 750, timeLimit: 3900, executionWindow: 120 });
function patternTestOptions(options) {
  const ref = options.patternTest;
  if (!ref || typeof ref !== "object" || Object.keys(ref).some(k => !["id", "revision", "formation", "side"].includes(k)) ||
      typeof ref.id !== "string" || !/^[a-f0-9-]{36}$/.test(ref.id) || !Number.isSafeInteger(ref.revision) || ref.revision < 1 ||
      typeof ref.formation !== "string" || !/^[a-z][a-z0-9_-]{0,31}$/.test(ref.formation) || !["a", "b"].includes(ref.side))
    throw new Error("Choose a saved pattern revision, formation and test side.");
  return { ...options, ...PATTERN_TEST, scenario: ID, defenderSide: "a", patternSorties: true, relicSeed: options.seed ?? 1573,
    controllers: { a: ref.side === "a" ? "external" : "heuristic", b: ref.side === "b" ? "external" : "heuristic" } };
}
function patternTestKit(bundle, formationKey, side, budget) {
  const root = bundle.nodes.find(n => n.key === bundle.root);
  const variant = root.formations.find(f => f.key === formationKey && f.slots.length);
  if (!variant) throw new Error("Choose a saved formation with deployed slots.");
  const { total } = PatternSchema.patternKit(bundle, formationKey);
  const carrier = { ...total, drive: Math.max(1, total.drive || 0) };
  if (side === "a") carrier.capture = Math.max(1, carrier.capture || 0);
  const costs = FairPlans.MODULE_COSTS;
  const spend = Object.entries(carrier).reduce((sum, [kind, count]) => sum + costs[kind] * count, 0);
  if (spend > budget) throw new Error(`Carrier kit needs ${spend} points; allowance is ${budget}. Increase the budget or choose a smaller formation.`);
  const remaining = budget - spend, reserve = {};
  if (remaining > 0) {
    const weapons = Math.floor((remaining - 1) / 8);
    if (weapons) Object.assign(reserve, { laser: weapons, sensor: weapons, shield: weapons });
    reserve.drive = remaining - weapons * 7;
  }
  return { title: bundle.title, label: variant.label, carrier, reserve, spend };
}
function patternTestDeployment(test, side, plan) {
  if (!test || test.side !== side) return;
  if (!plan.ships?.some(ship => ship.id === `${side}-pattern` &&
    Object.entries(test.carrier).every(([kind, count]) => ship.modules?.[kind] >= count)))
    throw Object.assign(new Error("The test carrier no longer matches the pinned formation kit. Restore its missing modules before Start test."),
      { code: "PATTERN_TEST_FLEET", status: 400 });
}
function selected(options) {
  const law = Rules.forVersion(options.rules?.version ?? options.rulesVersion ?? Rules.DEFAULT_VERSION) ?? Rules.legacy;
  return law.skirmishScenarios.includes(options.scenario ?? options.skirmish?.id);
}
const Primitives = require("./system-primitives.js");
const SystemCatalog = require("./system-catalog.js");
const MODULE_PHYSICS = FairPlans.MODULE_PHYSICS;
function approach(options, distance, speed, id) {
  const budget = options.budget ?? Primitives.RULES.budget;
  if (!Number.isInteger(budget) || budget < 25 || budget > 300 || budget % 5)
    throw new Error("Fleet budget must be 25–300 points in steps of 5.");
  const plan = SystemCatalog.initialFleetPlan("a", 0, { layer: 0, speed: 0 },
    { rules: { version: Primitives.RULES.version, budget }, deploymentBudgetPolicy: "exact-v1" });
  const acceleration = Math.min(...plan.ships.map(ship => SystemCatalog.acceleration({ inventory:
    Object.entries(ship.modules).flatMap(([type, count]) =>
      Array.from({ length: count }, () => ({ type, hp: 1, mass: MODULE_PHYSICS[type].mass }))) })));
  const body = SystemCatalog.catalog(options.seed ?? 1573).find(body => body.id === "planet-4-moon-1");
  const radius = body.radius + 80, orbitSpeed = Math.sqrt(body.mu / radius);
  const brakeTime = speed / acceleration, brakeDistance = speed ** 2 / (2 * acceleration);
  const coastDistance = distance - radius - brakeDistance;
  if (coastDistance < 0)
    throw new Error(`${id} needs ${brakeDistance.toFixed(1)} km to brake at the default fleet's rated acceleration. Increase attackerDistance or lower attackerSpeed.`);
  const coastTime = coastDistance / speed, orbitInsertionTime = orbitSpeed / acceleration;
  const weaponEntry = brakeDistance <= 2000 ? (distance - radius - 2000) / speed :
    coastTime + (speed - Math.sqrt(2 * acceleration * 2000)) / acceleration;
  return { approachModel: "coast-brake-orbit-v1", approachFleetBudget: budget, approachAcceleration: acceleration,
    approachCoastTime: coastTime, approachBrakeTime: brakeTime, approachBrakeDistance: brakeDistance,
    approachOrbitInsertionTime: orbitInsertionTime, nominalWeaponRangeEntryTime: Math.ceil(Math.max(0, weaponEntry)),
    nominalApproachTime: Math.ceil(coastTime + brakeTime + orbitInsertionTime) };
}
function parameters(options = {}) {
  const id = options.scenario ?? options.skirmish?.id ?? ID, defaults = defaultsFor(id);
  const p = Object.fromEntries(PARAMETERS.map(key => [key, options[key] === undefined ? defaults[key] : options[key]]));
  if (!Number.isFinite(p.excavationDone) || p.excavationDone < 0 || p.excavationDone > 3600 ||
      !Number.isFinite(p.attackerDistance) || p.attackerDistance <= 2000 ||
      !Number.isFinite(p.attackerSpeed) || p.attackerSpeed <= 0 || p.attackerSpeed > 600 ||
      !Number.isFinite(p.engagementMargin) || p.engagementMargin < 0)
    throw new Error(`${id} requires excavationDone 0..3600 s, attackerDistance >2000 km, attackerSpeed >0..600 km/s, and engagementMargin >=0 s.`);
  p.remainingSecureTime = 3600 - p.excavationDone + 300;
  p.strategicPlanningWindow = (options.decisionCadence ?? "standard") === "standard" ?
    options.executionWindow ?? defaults.executionWindow : null;
  Object.assign(p, approach(options, p.attackerDistance, p.attackerSpeed, id));
  if (p.remainingSecureTime < p.nominalApproachTime + p.engagementMargin)
    throw new Error(`${id} remaining secure time ${p.remainingSecureTime}s must be >= nominal approach ${p.nominalApproachTime}s + engagement margin ${p.engagementMargin}s. Reduce excavationDone or attackerDistance; inspect the coast/brake reference before changing speed.`);
  p.timeLimit = options.timeLimit === undefined ? defaults.timeLimit : options.timeLimit;
  if (!Number.isInteger(p.timeLimit) || p.timeLimit < p.remainingSecureTime || p.timeLimit > 172800)
    throw new Error(`${id} needs a finite whole-second timeLimit >= remaining secure time (${p.remainingSecureTime}s) and <=172800s.`);
  return p;
}
function validate(options) {
  const version = options.rulesVersion ?? Rules.DEFAULT_VERSION;
  const scenario = options.scenario ?? options.skirmish?.id;
  if (scenario !== undefined) {
    if (!Rules.forVersion(version)?.skirmishScenarios.includes(scenario))
      throw new Error(`Unknown scenario or unavailable under rules v${version}.`);
  } else {
    if (options.defenderSide !== undefined || PARAMETERS.some(key => options[key] !== undefined))
      throw new Error("Skirmish role and timing parameters require a skirmish scenario.");
    return;
  }
  if (options.pacingProfile || options.objectiveVisibility === "hidden-v1" ||
      options.relicCount !== undefined && options.relicCount !== 1 ||
      options.victoryTarget !== undefined && options.victoryTarget !== 1 ||
      options.defenderSide !== undefined && !["a", "b"].includes(options.defenderSide))
    throw new Error("Skirmish requires one public relic, one objective to win, no pacing profile, and defenderSide a or b.");
  if (options.timeLimit === null) throw new Error("Skirmish requires a finite simulated time limit.");
  if (secureSkirmish(scenario)) parameters({ ...options, scenario });
  else if (PARAMETERS.some(key => options[key] !== undefined))
    throw new Error("Initial excavation and approach parameters require skirmish-v2 or skirmish-v3.");
}
function configure(world, pose, options = {}) {
  const defenderSide = world.skirmish.defenderSide, body = world.bodies.find(b => b.id === world.skirmish.bodyId);
  const centre = pose(world.bodies, body.id, 0), bearing = Math.atan2(centre.y, centre.x);
  world.entryBearings = { a: bearing, b: bearing };
  world.deploymentZones = Object.fromEntries(["a", "b"].map(side => [side, { centre: bearing, halfWidth: Math.PI / 4 }]));
  world.arrival = { layer: 0, speed: 120, maxSpeed: 600, radius: 120000 };
  world.skirmish = { ...world.skirmish, attackerSide: defenderSide === "a" ? "b" : "a",
    defenderAltitude: 80, attackerRadius: 120000, attackerSpeed: 120, extractionBoundary: "ordinary-system-edge",
    extractionRadius: 4000000 };
  if (secureSkirmish(world.skirmish.id)) {
    const p = parameters({ ...options, scenario: world.skirmish.id, seed: world.seed });
    if (p.attackerDistance <= body.radius + world.skirmish.defenderAltitude + 2000)
      throw new Error(`${world.skirmish.id} attackerDistance must leave at least 2,000 km clear of the defender's starting orbit.`);
    world.arrival.radius = p.attackerDistance; world.arrival.speed = p.attackerSpeed;
    world.skirmish = { ...world.skirmish, ...p, attackerRadius: p.attackerDistance,
      extractionBoundary: "secure-on-site" };
    delete world.skirmish.extractionRadius;
    world.sites[body.id] = { excavation: p.excavationDone, lastWorkedAt: 0 };
  }
}
function arrival(world, side, pose) {
  if (!world.skirmish) return world.arrival;
  const body = world.bodies.find(b => b.id === world.skirmish.bodyId);
  const defender = side === world.skirmish.defenderSide, editable = defenderPlacement(world, side);
  const radius = defender ? body.radius + world.skirmish.defenderAltitude : world.skirmish.attackerRadius;
  return { ...world.arrival, radius, bearing: world.entryBearings[side], origin: pose(world.bodies, body.id, world.time),
    speed: defender ? Math.sqrt(body.mu / radius) : world.skirmish.attackerSpeed,
    placement: { policy: "skirmish-local-v1", fixed: true, bodyId: body.id,
      role: defender ? "defender" : "attacker",
      formationSpacing: defender ? 10 : 200,
      formedHalfDepth: 100,
      ...(defender ? { formedMinRadius: body.radius, mu: body.mu } : {}),
      ...(editable ? { phase: true, radiusKm: PLACEMENT_RADIUS, clearanceKm: PLACEMENT_CLEARANCE } : {}),
      editable: defender && !editable ? [] : ["entryBearing"] },
    ...(defender ? { threatSector: { ...world.deploymentZones[world.skirmish.attackerSide],
      basis: "Public attacker approach arc; not the attacker's selected entry or current position." } } : {}) };
}
function fixedOffset(world, side, index, count) {
  return (index - (count - 1) / 2) * (side === world.skirmish.defenderSide ? 10 : 200);
}
function plan(world, side, value, pose) {
  if (!world.skirmish) return value;
  const a = arrival(world, side, pose), defender = side === world.skirmish.defenderSide;
  value.heading = value.bearing + (defender ? Math.PI / 2 : Math.PI);
  value.speed = a.speed;
  value.ships.forEach((ship, index) => { ship.offset = fixedOffset(world, side, index, value.ships.length); });
  return value;
}
// Deployment fields the scenario overrides. They stay legal plan input but are reported, never silently honoured.
function ignoredPlacement(world, side, plan, groups, pose) {
  if (!world.skirmish) return null;
  const defender = side === world.skirmish.defenderSide, a = arrival(world, side, pose), fields = [];
  const offsets = plan.ships.filter((ship, i) => Math.abs(ship.offset - fixedOffset(world, side, i, plan.ships.length)) > 1e-9);
  if (offsets.length) fields.push("offset");
  const vector = groups.filter(g => Math.abs(g.speed - a.speed) > 1e-9 ||
    Math.abs(Math.atan2(Math.sin(g.heading - (a.placement.phase ? a.bearing : g.entryBearing) - (defender ? Math.PI / 2 : Math.PI)),
      Math.cos(g.heading - (a.placement.phase ? a.bearing : g.entryBearing) - (defender ? Math.PI / 2 : Math.PI)))) > 1e-9);
  if (vector.length) fields.push("heading/speed");
  if (defender && !a.placement.phase && groups.some(g => Math.abs(Math.atan2(Math.sin(g.entryBearing - world.entryBearings[side]),
    Math.cos(g.entryBearing - world.entryBearings[side]))) > 1e-9)) fields.push("entryBearing");
  if (!fields.length) return null;
  const appliedPositions = Commands.deploymentPositions(plan, a);
  const positions = plan.ships.map((ship, index) => {
    const group = groups.find(g => g.id === ship.arrivalGroup) || groups[0];
    const applied = appliedPositions[index];
    const x = a.origin.x + a.radius * Math.cos(group.entryBearing) - ship.offset * Math.sin(group.entryBearing);
    const y = a.origin.y + a.radius * Math.sin(group.entryBearing) + ship.offset * Math.cos(group.entryBearing);
    return [ship.id, ship.offset, fixedOffset(world, side, index, plan.ships.length),
      ...[x, y, applied.x, applied.y].map(n => +n.toFixed(3))];
  });
  return { code: "SKIRMISH_PLACEMENT_FIXED", blocking: false, fields,
    shipIds: offsets.map(ship => ship.id), spacingKm: a.placement.formationSpacing,
    positions: { columns: ["shipId", "requestedOffsetKm", "appliedArcOffsetKm", "requestedXKm", "requestedYKm", "appliedXKm", "appliedYKm"],
      rows: positions, frame: "Layer-0 world km; requested is the ordinary tangent-offset interpretation, applied is scenario circular placement." },
    message: `${world.skirmish.id === V3_ID ? V3_ID : ID} fixes ${defender ? a.placement.phase ? "ring spacing and derived velocities" : "defender positions and velocities" : "attacker distance, inward speed and formation spacing"}; ` +
      `edited ${fields.join(", ")} will not change spawn (${a.placement.formationSpacing} km spacing${defender ? "" : "; only entryBearing applies"}).`,
    recovery: "Inspect positions for requested versus applied spawn. Leave fixed fields at template values. After deployment, separate hulls with ordinary flight orders " +
      "(and preview FRIENDLY_BEAM_OBSTRUCTION) if spacing matters." };
}
function secure(world, ship, slot, bodyId, at) {
  if (!secureSkirmish(world.skirmish?.id) || world.phase === "complete" || !world.bodies.some(body => body.id === bodyId) ||
      at > world.rules.timeLimit || ship.side !== world.skirmish.defenderSide ||
      !ship.alive || slot.type !== "capture" || slot.hp <= 0) return false;
  world.skirmish.securedAt = at;
  return true;
}
function adjudicate(world, at = world.time) {
  return !!world.skirmish && EndConditions.adjudicate(world,
    FairPlans.MODULE_COSTS, at);
}
function briefing(side, defenderSide = "a", scenario = { id: ID, ...parameters() }) {
  if (secureSkirmish(scenario.id)) return `Scenario ${scenario.id}. You are the ${side === defenderSide ? "defender" : "attacker"}. ` +
    (side === defenderSide ? "Secure the relic on Rime 1: complete excavation and coupling on site with operational capture hardware to win. " :
      "Stop the defender securing the relic on Rime 1. Destroy all defender capture hardware or deny securing until the time limit to win. ") +
    `Public initial excavation: ${scenario.excavationDone}/3600 s; coupling: 300 s; remaining secure work: ${scenario.remainingSecureTime} s. ` +
    `Attacker starts ${scenario.attackerDistance} km from the body at ${scenario.attackerSpeed} km/s. ` +
    `Default ${scenario.approachFleetBudget}-point fleet reference: ${scenario.approachAcceleration.toFixed(3)} km/s² rated acceleration; ` +
    `coast ${Math.round(scenario.approachCoastTime)} s, brake ${Math.round(scenario.approachBrakeTime)} s over ${Math.round(scenario.approachBrakeDistance)} km, then orbital insertion ${scenario.approachOrbitInsertionTime.toFixed(1)} s. ` +
    `Nominal brake-to-orbit arrival ${scenario.nominalApproachTime} s; weapon-range entry ${scenario.nominalWeaponRangeEntryTime} s (fire can start earlier); engagement margin ${scenario.engagementMargin} s. ` +
    (scenario.strategicPlanningWindow === null ? "" :
      `Strategic and tactical requests default to ${scenario.strategicPlanningWindow} s. `) +
    `Every nonterminal execution window has a minimum of ${minimumCommanderWindow} s. ` +
    "This body-relative coast/brake reference ignores gravity and target curvature, not a guidance guarantee; edited fleets and trajectories can differ. " +
    `Simulated time limit: ${scenario.timeLimit} s. Securing at the limit wins for the defender; otherwise attacker wins, with no materiel tiebreak. ` +
    (scenario.id === V3_ID ?
      `The defender's default is a circular orbit at 80 km altitude. ${side === defenderSide ?
        `Privately choose a group orbital phase with entryBearing or pre-place individual hulls within ${PLACEMENT_RADIUS.toLocaleString("en-US")} km of the moon centre, stationary relative to the moon or circular in either direction. Keep at least ${PLACEMENT_CLEARANCE} km clear of public body surfaces and avoid overlapping your hulls. ` : ""}` +
      "Attacker distance, inward speed and formation spacing are fixed; the public approach arc is not a selected entry. Both sides have the same editable fleet allowance. " :
      "Defender starts at 80 km altitude in a local circular orbit. Deployment fixes defender positions and velocities and attacker distance, inward speed and formation spacing; only the attacker's entry bearing is editable. Doctrine offsets and arrival-group flight edits cannot move the defender away. Both sides have the same editable fleet allowance. ") +
    "Issue capture orders to work; pauses and opposing active extractors can extend the secure time. No edge flight is required. " +
    "The attacker also wins if the relic leaves the system before on-site securing. " +
    "Defender needs operational capture hardware and an unburnt live drive anywhere in its fleet, on any hulls. Loss of defender mobility gives attacker victory; loss of attacker mobility gives the mobile, capture-capable defender victory, even if attacker weapons survive. Unfinished excavation cannot save an immobile defender. Leaving capture to manoeuvre and resuming later is legal. " +
    "Split/merge with command.reconfigure: leave capture + drive (+ shield) excavating while other modules detach to fight, move loaded capture modules between hulls, recover dropped cargo, or rejoin drives to weapons. Hardware keeps damage, resources, missions and cargo; merging needs coupling. " +
    "Relics are indestructible. Carrier impacts at planets, moons or the star return relics to an orbital excavation site there; securing at that recovery site also counts. There is no star-disposal victory. " +
    "Ordinary sensing, weapons, damage and capture contest apply. Starting progress is public, not live enemy occupancy or progress.";
  return `Scenario skirmish-v1. You are the ${side === defenderSide ? "defender" : "attacker"}. ` +
    (side === defenderSide ? "Your objective is to extract the single relic before the simulated limit. " :
      "Your objective is to prevent defender extraction until the simulated limit, or destroy every operational defender capture module. ") +
    "The public site is Rime 1 (planet-4-moon-1). Defender starts at 80 km altitude in a local circular orbit; " +
    "attacker starts 120,000 km from that body at 120 km/s body-relative, outside weapon range. " +
    "Deployment fixes defender positions and velocities and attacker distance, inward speed and formation spacing; only the attacker's entry bearing is editable. Both sides have the same editable fleet allowance. Excavation takes 3,600 s plus 300 s coupling. " +
    "Cargo must cross the ordinary 4,000,000 km system boundary in realspace to score; acquisition is not extraction. " +
    "Defender needs operational capture hardware and a live, unburnt drive anywhere in its fleet, on any hulls. An immobile defender loses; a mobile, capture-capable defender wins when attacker drives are gone, even if weapons survive. Unfinished excavation gives no reprieve. " +
    "Split/merge with command.reconfigure: leave capture + drive (+ shield) excavating while other hardware detaches to fight, transfer loaded modules, recover dropped cargo, or rejoin drives to weapons. Hardware keeps damage, resources, missions and cargo; merging needs coupling. " +
    "Relics survive carrier loss and every body impact, including the star; recover them from that body's ordinary orbital excavation site. " +
    "Ordinary sensing, weapons, damage, capture contest and order limits apply. Read the match's simulated time limit and commandLimits.";
}
module.exports = { ID, LEGACY_ID, V3_ID, DEFAULTS, V3_DEFAULTS, defaultsFor, defenderPlacement, secureSkirmish,
  PARAMETERS, patternTestOptions, patternTestKit, patternTestDeployment,
  selected, parameters, validate, configure, arrival, plan, ignoredPlacement, secure, adjudicate, briefing };
