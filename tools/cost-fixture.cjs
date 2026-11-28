"use strict";
const VERSION = "cbeams-portable-commands@1";
const { cloneJSON: copy } = require("../json-snapshot.js");
const SIDES = ["a", "b"];
function validateLog(log) {
  if (log?.version !== VERSION || !Number.isInteger(log.seed) || !Number.isInteger(log.relicSeed) ||
      !log.options || log.options.engineProfile !== undefined ||
      !Number.isSafeInteger(log.options.rulesVersion) || !log.plans ||
      !Array.isArray(log.boundaries) || log.controller !== "public-site-capture-and-cover@1" ||
      log.providers !== "none" || !SIDES.every(side => Array.isArray(log.plans[side]?.ships) &&
        log.plans[side].ships.length)) throw new Error("INVALID_PORTABLE_LOG");
  let nextTime = 0, nextTurn = 0;
  for (const entry of log.boundaries) {
    if (entry.time !== nextTime || entry.turn !== nextTurn || !entry.commands ||
        !SIDES.every(side => entry.commands[side] && Number.isInteger(entry.commands[side].duration) &&
          entry.commands[side].duration > 0) ||
        !Number.isFinite(entry.acceptedTime) || entry.acceptedTime <= entry.time ||
        entry.acceptedTime > entry.time + Math.min(...SIDES.map(side => entry.commands[side].duration)) + 1e-6 ||
        entry.acceptedTurn !== entry.turn + 1 || !Array.isArray(entry.captainResults) ||
        entry.captainResults.length) throw new Error("INVALID_PORTABLE_BOUNDARY");
    nextTime = entry.acceptedTime; nextTurn = entry.acceptedTurn;
  }
  if (log.pendingBoundary) {
    const pending = log.pendingBoundary;
    if (pending.time !== nextTime || pending.turn !== nextTurn || pending.acceptedTime !== undefined ||
        pending.acceptedTurn !== undefined ||
        !SIDES.every(side => Number.isInteger(pending.commands?.[side]?.duration) &&
          pending.commands[side].duration > 0) || !Array.isArray(pending.captainResults) ||
        pending.captainResults.length) throw new Error("INVALID_PORTABLE_PENDING_BOUNDARY");
  }
  if (log.deploymentPoses && !SIDES.every(side => log.plans[side].ships.every(ship => {
    const pose = log.deploymentPoses[ship.id];
    return pose && ["x", "y", "vx", "vy"].every(key => Number.isFinite(pose[key]));
  }))) throw new Error("INVALID_PORTABLE_GEOMETRY");
  return log;
}
// Versioned so soak results name the exact composition/timeline they measured.
const SOAK_VERSION = "engaged-soak@1";
function makeLog(S, { totalHulls = 28, shape = "default", rulesVersion = 19 } = {}) {
  const soak = shape === "engaged-soak";
  const options = { scenario: "skirmish-v2", defenderSide: "b", rulesVersion, budget: 125,
    controllers: { a: "external", b: "external" }, objectiveVisibility: "public-v1",
    decisionCadence: "standard", executionWindow: 60, signalPropagation: "finite-v1",
    relicCount: 1, victoryTarget: 1, fusePolicy: "strike-armed-v1",
    excavationDone: 2950, attackerDistance: 6000, attackerSpeed: 40, engagementMargin: 750,
    timeLimit: 1350, ...(soak ? { excavationDone: 2250, timeLimit: 1650 } : {}) };
  let world = S.create(1573, 73, options);
  let plans = Object.fromEntries(SIDES.map(side => [side, copy(S.observe(world, side).plan)]));
  let deploymentPoses;
  if (soak) {
    if (totalHulls !== 28) throw new Error("SOAK_FIXTURE_HAS_28_HULLS");
    // Weapons-free stock fleets: each laser (3 points) becomes a sensor plus a drive (2 + 1).
    for (const side of SIDES) for (const ship of plans[side].ships) if (ship.modules.laser) {
      const lasers = ship.modules.laser;
      delete ship.modules.laser;
      ship.modules.sensor = (ship.modules.sensor ?? 0) + lasers;
      ship.modules.drive = (ship.modules.drive ?? 0) + lasers;
    }
  } else if (shape !== "default") {
    if (!["clustered", "dispersed"].includes(shape) || !Number.isInteger(totalHulls) || totalHulls < 2)
      throw new Error("INVALID_SWEEP_FIXTURE");
    const sizes = { a: Math.floor(totalHulls / 2), b: Math.ceil(totalHulls / 2) };
    options.budget = Math.max(25, Math.ceil((Math.max(...Object.values(sizes)) * 8 + 3) / 5) * 5);
    world = S.create(1573, 73, options);
    plans = Object.fromEntries(SIDES.map(side => {
      const plan = copy(S.observe(world, side).plan);
      const systems = copy(plan.ships[0].systems);
      plan.ships = Array.from({ length: sizes[side] }, (_, i) => ({
        id: `${side}-${i + 1}`, name: `Cost fixture ${i + 1}`, offset: i * 10, systems: copy(systems),
        modules: { drive: 3, sensor: 1, laser: 1, ...(i === 0 ? { capture: 1 } : {}) },
      }));
      const spent = sizes[side] * 8 + 3;
      for (let i = 0; i < options.budget - spent; i++) plan.ships[i % sizes[side]].modules.drive++;
      return [side, plan];
    }));
    deploymentPoses = {};
    const body = world.bodies.find(body => body.id === world.skirmish.bodyId);
    const centre = S.bodyPose(world.bodies, body.id, 0), bearing = plans.a.bearing;
    for (const side of SIDES) for (const [i, ship] of plans[side].ships.entries()) {
      const count = sizes[side], group = shape === "clustered" ? i % Math.min(2, count) : i;
      const groups = shape === "clustered" ? Math.min(2, count) : count;
      const along = (group - (groups - 1) / 2) * (shape === "clustered" ? 1000 : 400);
      const local = shape === "clustered" ? Math.floor(i / 2) * 10 : 0;
      const radius = side === "a" ? 6000 : body.radius + 80;
      const angle = bearing;
      const speed = side === "a" ? 40 : Math.sqrt(body.mu / radius);
      const heading = angle + (side === "a" ? Math.PI : Math.PI / 2);
      deploymentPoses[ship.id] = {
        x: centre.x + radius * Math.cos(angle) - (along + local) * Math.sin(angle),
        y: centre.y + radius * Math.sin(angle) + (along + local) * Math.cos(angle),
        vx: centre.vx + speed * Math.cos(heading), vy: centre.vy + speed * Math.sin(heading),
      };
    }
  } else if (totalHulls !== 28) throw new Error("DEFAULT_FIXTURE_HAS_28_HULLS");
  return validateLog({ version: VERSION, seed: 1573, relicSeed: 73, options, plans,
    deploymentPoses, controller: "public-site-capture-and-cover@1", providers: "none", boundaries: [],
    fixture: { totalHulls, shape, ...(soak ? { version: SOAK_VERSION } : {}),
      geometry: shape === "default" || soak ? "stock-skirmish-v2" : "synthetic-explicit-predeploy-poses-v1",
    note: shape === "default" ? "Frozen stock 125-point fleet; 60 s requests." : soak ?
      "Stock 125-point fleets and spawn with every laser replaced by sensor+drive (same points); excavation starts at 2250 s with a 1650 s limit, so the site stays contested and both fleets stay in tactical contact past 1350 s. Measures sensing/tracking/guidance soak, not weapon cost." :
      "Four task forces (two per side) or separated singletons; equal per-side budget, ~one sensor/laser per hull. Explicit poses replace scenario spawn only, before history exists." } });
}
function deployLog(S, log) {
  validateLog(log);
  const world = S.create(log.seed, log.relicSeed, log.options);
  const commands = require("../play-commands.js"), original = commands.deploymentPosition;
  if (log.deploymentPoses) commands.deploymentPosition = (ship, ...args) =>
    log.deploymentPoses[ship.id] ? copy(log.deploymentPoses[ship.id]) : original(ship, ...args);
  try { for (const side of SIDES) S.deploy(world, side, log.plans[side]); }
  finally { commands.deploymentPosition = original; }
  return world;
}
function commandFor(view, duration = 60) {
  const own = view.own.filter(ship => ship.editable !== false && ship.alive !== false && ship.inventory.length);
  if (view.time === 0 && view.turn === 0) return { duration, groups: own.map(ship => ({
    shipIds: [ship.id], flight: ship.inventory.some(m => m.type === "capture" && m.hp > 0) ?
      { mode: "capture", bodyId: "planet-4-moon-1" } :
      { mode: "orbit", bodyId: "planet-4-moon-1", altitude: 80, direction: 1 },
  })) };
  return { duration, groups: [], continue: own.map(ship => ship.id) };
}
module.exports = { VERSION, SOAK_VERSION, validateLog, makeLog, deployLog, commandFor };
