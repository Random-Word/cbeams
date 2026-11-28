"use strict";
const Public = require("./relic-casualties.js");
const { createEphemeris } = require("./celestial-ephemeris.js");
const { sweptCircle } = require("./orbital-kinematics.js");
const { secureSkirmish } = require("./ordinary-rules.js");
const sides = ["a", "b"], ephemerides = new WeakMap();
const objectives = world => world.relics || [world.relic];
const operational = module => module.hp > 0 &&
  (module.type !== "drive" || module.burnedOutAt === undefined);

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
function coast(physics, state, time, dt) {
  const derivative = (s, at) => {
    const g = physics.gravity(s, at);
    return { x: s.vx, y: s.vy, vx: g.x, vy: g.y };
  };
  const add = (s, d, h) => Object.fromEntries(["x", "y", "vx", "vy"].map(k => [k, s[k] + h * d[k]]));
  const a = derivative(state, time), b = derivative(add(state, a, dt / 2), time + dt / 2),
    c = derivative(add(state, b, dt / 2), time + dt / 2), d = derivative(add(state, c, dt), time + dt);
  const next = Object.fromEntries(["x", "y", "vx", "vy"].map(k =>
    [k, state[k] + dt / 6 * (a[k] + 2 * b[k] + 2 * c[k] + d[k])]));
  const speed = Math.hypot(next.vx, next.vy);
  if (speed > 600) { next.vx *= 600 / speed; next.vy *= 600 / speed; }
  return next;
}
// Only public ephemerides and zero thrust enter this forecast. Unknown numerical
// coverage preserves play; failure to prove escape is not proof of an impact.
function ballisticEscape(world, state, at = world.time) {
  if ((state.layer ?? 0) !== 0 || !["x", "y", "vx", "vy"].every(k => Number.isFinite(state[k]))) return false;
  const bodies = world.bodies, physics = ephemeris(bodies), radius = state.radius || 0;
  const edge = world.rules?.outerRadius ?? 4000000;
  const unbound = (p, time) => {
    let potential = 0;
    for (const body of bodies) {
      const q = physics.pose(body.id, time);
      const distance = Math.hypot(p.x - q.x, p.y - q.y);
      if (distance <= body.radius + radius) return false;
      potential += body.mu / distance;
    }
    return p.x * p.vx + p.y * p.vy > 0 && (p.vx ** 2 + p.vy ** 2) / 2 >= potential;
  };
  if (!unbound(state, at)) return false;
  let pose = state, time = at;
  for (let step = 0; step < 65536; step++) {
    if (Math.hypot(pose.x, pose.y) >= edge) return true;
    let dt = Math.min(60, Math.max(.001, (edge - Math.hypot(pose.x, pose.y)) /
      Math.max(.001, Math.hypot(pose.vx, pose.vy))));
    for (const body of bodies) {
      const q = physics.pose(body.id, time), distance = Math.hypot(pose.x - q.x, pose.y - q.y);
      const speed = Math.hypot(pose.vx - q.vx, pose.vy - q.vy);
      dt = Math.min(dt, .05 * distance / Math.max(.001, speed),
        body.mu > 0 ? .05 * Math.sqrt(distance ** 3 / body.mu) : Infinity);
    }
    if (!(dt > 0) || time + dt === time) return true;
    let next;
    for (;;) {
      const full = coast(physics, pose, time, dt), middle = coast(physics, pose, time, dt / 2);
      next = coast(physics, middle, time + dt / 2, dt / 2);
      if (Math.hypot(next.x - full.x, next.y - full.y) <= .001 || dt <= .00001) break;
      dt /= 2;
    }
    for (const body of bodies) {
      const before = physics.pose(body.id, time), after = physics.pose(body.id, time + dt), surface = body.radius + radius;
      if (sweptCircle(pose, next, before, after, Math.max(0, surface - .001)) !== null) return false;
      if (sweptCircle(pose, next, before, after, surface + .001) !== null) return true;
    }
    pose = next; time += dt;
    // Moving-body gravity has no conserved global orbital energy. A future
    // sign change is unresolved here; adjudicate again at the actual epoch.
    if (!unbound(pose, time)) return true;
  }
  return true;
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
function adjudicate(world, costs, at = world.time, context = {}) {
  if (world.phase === "deployment" || world.phase === "complete") return false;
  const caps = capabilities(context.ships ? { ships: context.ships } : world);
  const end = (reason, winner, message) => finish(world, costs, at, reason, winner, message, context.ships);
  // The opt-in combat laboratory has no relic objective. Hardware, damage and
  // sensing still use the ordinary engine; only its stopping condition differs.
  if (world.combatLab === "tactics-lab-v1") {
    const ships = context.ships || world.ships;
    if (at >= world.rules.timeLimit || sides.some(side =>
      !ships.some(ship => ship.side === side && ship.alive && ship.inventory.some(m => m.hp > 0))))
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
module.exports = { operational, capabilities, ballisticEscape, escapingCargo, recoverImpact, adjudicate };
