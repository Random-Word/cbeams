"use strict";
const Public = require("./relic-casualties.js");
const { createEphemeris } = require("./celestial-ephemeris.js");
const { outboundCoast } = require("./orbital-kinematics.js");
const { secureSkirmish } = require("./ordinary-rules.js");
const { FOLD_SPACE_ID, FOLD_TRANSIT_REFS, MISSILE_DEFENSE_ID, MISSILE_ATTACK_ID, combatThreatDrill } = require("./tutorial-scenario.js");
const { blastRadius } = require("./ordinary-parameters.js");
const sides = ["a", "b"], ephemerides = new WeakMap();
const objectives = world => world.relics || [world.relic];
const operational = module => module.hp > 0 &&
  (module.type !== "drive" || module.burnedOutAt === undefined);
const hasLiveWeapon = ship => ship.alive &&
  ship.inventory.some(m => (m.type === "laser" || m.type === "warhead" || m.type === "missile") && operational(m));

function capabilities(world) {
  const result = { a: { drive: false, capture: false, weapon: false },
    b: { drive: false, capture: false, weapon: false } };
  for (const ship of world.ships) if (ship.alive) for (const module of ship.inventory) {
    if (!operational(module)) continue;
    const side = result[ship.side];
    if (module.type === "drive") side.drive = true;
    if (module.type === "capture") side.capture = true;
    if (["drive", "laser", "missile", "warhead"].includes(module.type)) side.weapon = true;
  }
  return result;
}
function ephemeris(bodies) {
  let value = ephemerides.get(bodies);
  if (!value) { value = createEphemeris(bodies); ephemerides.set(bodies, value); }
  return value;
}
// Only public ephemerides and zero thrust enter this forecast. Unknown numerical
// coverage preserves play; failure to prove escape is not proof of an impact.
function ballisticEscape(world, state, at = world.time) {
  if ((state.layer ?? 0) !== 0 || !["x", "y", "vx", "vy"].every(k => Number.isFinite(state[k]))) return false;
  return outboundCoast(world.bodies, ephemeris(world.bodies), state, at, world.rules?.outerRadius ?? 4000000) !== false;
}
function escapingCargo(world, side, at = world.time, context = {}) {
  for (const relic of objectives(world)) {
    if (relic.kind !== "carried") continue;
    const owner = context.ownerFor ? context.ownerFor(relic.moduleId) :
      world.ships.find(ship => ship.inventory.some(m => m.id === relic.moduleId));
    if (!owner?.alive || owner.side !== side) continue;
    const module = owner.inventory.find(m => m.id === relic.moduleId);
    if (module.type !== "capture" || !operational(module)) continue;
    const pose = context.poseAt ? { ...owner, ...context.poseAt(owner.id, at) } : owner;
    if (ballisticEscape(world, pose, at)) return true;
  }
  return false;
}
function recoverImpact(world, relic, bodyId, at, updateSite = true) {
  const body = world.bodies.find(body => body.id === bodyId);
  if (!body) throw new Error("Relic impact requires a public body.");
  Object.assign(relic, { kind: "body", bodyId, carrierId: null, moduleId: null,
    pose: ephemeris(world.bodies).pose(bodyId, at) });
  if (updateSite) delete world.sites[bodyId];
}
function finish(world, costs, at, reason, winner, message, ships = world.ships) {
  Public.updateCasualties(world, costs, ships, at);
  const score = { ...world.objectives.score }, material = Public.materialScore(world);
  const ranking = winner === undefined ? score.a !== score.b ? "extracted-relics" :
    material.a !== material.b ? "opposing-destroyed-module-purchase-points" : "draw" : "scenario";
  if (winner === undefined) {
    const difference = score.a - score.b || material.a - material.b;
    winner = difference > 0 ? "a" : difference < 0 ? "b" : "draw";
  }
  world.winner = winner; world.phase = "complete";
  world.events.push({ type: reason, time: at, winner, message, score, materielDestroyed: material, ranking });
  return true;
}
function finishFoldDrill(world, costs) {
  if (world.phase === "planning" && FOLD_TRANSIT_REFS.every(ref => world.foldTransitMilestones?.includes(ref)))
    return finish(world, costs, world.time, "drill-fold-space-complete", "a", "Fold space drill complete.");
  return false;
}
function salvoThreat(missile, bastion) {
  if (missile.inventory.some(m => m.type === "drive" && operational(m))) return true;
  const dx = missile.x - bastion.x, dy = missile.y - bastion.y;
  return Math.hypot(dx, dy) <= blastRadius + (bastion.radius ?? 0) ||
    dx * (missile.vx - bastion.vx) + dy * (missile.vy - bastion.vy) < 0;
}
function adjudicate(world, costs, at = world.time, context = {}) {
  if (world.phase === "deployment" || world.phase === "complete") return false;
  const caps = capabilities(context.ships ? { ships: context.ships } : world);
  const end = (reason, winner, message) => finish(world, costs, at, reason, winner, message, context.ships);
  // Neither practice arena has relic objectives; ordinary capture-capability
  // adjudication would stop the match before its first tactical exercise.
  if (world.combatLab === "tactics-lab-v1" || world.tutorialDrill) {
    const ships = context.ships || world.ships;
    const operationalHull = ship => ship.alive && ship.inventory.some(m => m.hp > 0);
    const survives = side => ships.some(ship => ship.side === side && operationalHull(ship));
    const aSurvives = survives("a"), bSurvives = survives("b");
    const peaceful = world.tutorialDrill === "drill-nav-regroup-v1" || world.tutorialDrill === FOLD_SPACE_ID;
    const fleetDestroyed = !aSurvives || !bSurvives && !peaceful;
    if (world.tutorialDrill) {
      if (combatThreatDrill(world.tutorialDrill)) {
        const aArmed = ships.some(ship => ship.side === "a" && hasLiveWeapon(ship));
        const bArmed = ships.some(ship => ship.side === "b" && hasLiveWeapon(ship));
        if (!aArmed && !bArmed)
          return end("drill-stalemate", "draw", "Neither side has operational weapons remaining.");
        if (!bArmed && aSurvives)
          return end("drill-threat-neutralized", "a", "Opposing combat threat neutralized. No armed enemy hulls remain.");
        if (!aArmed && bArmed)
          return end("drill-weapons-lost", "b", "Training fleet lost all operational weapons.");
      }
      const liveWarhead = ship => ship.alive && ship.inventory.some(m => m.type === "warhead" && operational(m));
      if (world.tutorialDrill === MISSILE_DEFENSE_ID) {
        const bastion = ships.find(ship => ship.id === "a-training-1");
        if (!bastion || !operationalHull(bastion))
          return end("drill-bastion-lost", "b", "Bastion was lost. Keep it alive through the salvo.");
        if (!ships.some(ship => ship.side === "b" && liveWarhead(ship) && salvoThreat(ship, bastion)))
          return end("drill-salvo-defeated", "a", "Bastion survived. The incoming salvo is no longer a threat.");
      }
      if (world.tutorialDrill === MISSILE_ATTACK_ID && bSurvives && !ships.some(ship => ship.side === "a" && liveWarhead(ship)))
        return end("drill-strike-spent", "b", "Bulwark survived. The attack has no live warheads.");
      if (world.tutorialDrill === "drill-blockade-v1") {
        const courier = ships.find(ship => ship.id === "a-training-1");
        if (courier && (!operationalHull(courier) || courier.inventory.some(m => m.hp < m.maxHp)))
          return end("drill-courier-damaged", "b", "Courier took damage. Cross the rally line intact.");
      }
      if (fleetDestroyed) return end("drill-fleet-destroyed", aSurvives ? "a" : bSurvives ? "b" : "draw", "A training fleet was destroyed.");
      const limit = Public.timeLimit(world);
      if (limit !== null && at >= limit) return end("drill-time-limit", undefined, "The simulation time limit was reached.");
    } else if (fleetDestroyed || at >= world.rules.timeLimit)
      return end("combat-lab-ended", undefined, "Combat laboratory horizon or fleet destruction reached.");
    return false;
  }
  if (world.skirmish) {
    const { defenderSide: defender, attackerSide: attacker } = world.skirmish;
    if (!caps[defender].capture) return end("skirmish-capture-hardware-destroyed", attacker, "All defender capture hardware is gone.");
    if (!caps[defender].drive) return end("skirmish-defender-immobile", attacker,
      "The defender has no operational drives. Unfinished excavation cannot prevent defeat.");
    if (Number.isFinite(world.skirmish.securedAt) && world.skirmish.securedAt <= world.rules.timeLimit)
      return end("skirmish-relic-secured", defender, "The mobile defender secured the relic on site.");
    if (secureSkirmish(world.skirmish.id) && world.relic.kind === "extracted")
      return end("skirmish-relic-denied", attacker, "The relic was extracted before on-site securing.");
    if (at >= world.rules.timeLimit) return end("skirmish-time-limit", attacker, "The defender did not secure its objective before the time limit.");
    if (!caps[attacker].drive || !caps[attacker].weapon) return end("skirmish-attacker-neutralized", defender,
      "The defender retains capture hardware and mobility; the attacker has no operational drives.");
    return false;
  }
  const limit = Public.timeLimit(world);
  if (limit !== null && at >= limit) {
    if (at !== limit) throw new Error("Adjudication must occur exactly at the simulated-time limit.");
    return end("time-limit", undefined, "The simulated time limit was reached.");
  }
  const immobile = sides.filter(side => !caps[side].drive);
  if (immobile.some(side => escapingCargo(world, side, at, context))) return false;
  if (immobile.length === 2) return end("both-sides-immobile", undefined, "Neither side has an operational drive or escaping cargo.");
  const remaining = objectives(world).some(relic => relic.kind !== "extracted");
  if (immobile.length === 1) {
    const mobile = immobile[0] === "a" ? "b" : "a";
    if (caps[mobile].capture && remaining) return end("holds-the-field", mobile,
      "The opponent is immobile without escaping cargo; the mobile fleet retains capture hardware and recoverable relics.");
    return end("side-immobile", undefined, "One side is immobile without escaping cargo; no fleet can claim the remaining field.");
  }
  if (!caps.a.capture && !caps.b.capture && !sides.some(side => escapingCargo(world, side, at, context)))
    return end("no-capture-hardware", undefined, "Neither side has operational capture hardware or escaping cargo.");
  if (!remaining && !objectives(world).some(relic => relic.kind === "carried"))
    return end("no-relics-remaining", undefined, "No recoverable relics or cargo in flight remain.");
  return false;
}
module.exports = { operational, capabilities, ballisticEscape, escapingCargo, recoverImpact, adjudicate, finishFoldDrill };
