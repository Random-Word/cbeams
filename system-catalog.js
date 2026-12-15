"use strict";

const Combat = require("./combat-model.js");
const Game = require("./game-model.js");
const Plans = require("./fair-plans.js");
const Physical = require("./module-physics.js");
const Catalogue = require("./fleet-catalogue.js");
const Primitives = require("./system-primitives.js");

const { TAU, RULES, COSTS, SENSOR, matchLaw } = Primitives;
const wrap = Combat.wrapAngle;

function createHull(input, side, layer, pose, systems) {
  const coldSignature = matchLaw().spectralLaw.coldSignature;
  const inventory = Object.entries(input.modules).flatMap(([type, n]) => Array.from({ length: n }, (_, i) => ({
    id: `${input.id}:${type}-${i + 1}`, type, hp: Plans.MODULE_PHYSICS[type].hp,
    maxHp: Plans.MODULE_PHYSICS[type].hp, mass: Plans.MODULE_PHYSICS[type].mass,
  })));
  if (coldSignature !== null) for (const module of inventory) module.coldSignature = coldSignature;
  Physical.allocate(inventory);
  return { id: input.id, name: input.name, side, alive: true, inventory, layer, ...pose, systems,
    flight: { mode: "coast", startedAt: 0 }, captureProgress: 0,
    shieldBank: SENSOR.shieldCapacity * (input.modules.shield || 0), shieldLastHit: -1e9 };
}

function random(seed) {
  let x = seed >>> 0;
  return () => {
    x += 0x6D2B79F5;
    let t = Math.imul(x ^ x >>> 15, 1 | x);
    t ^= t + Math.imul(t ^ t >>> 7, 61 | t);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function noise(seed, text) {
  let h = seed >>> 0;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return 2 * random(h)() - 1;
}

function normalNoise(seed, text) {
  let h = seed >>> 0;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const draw = random(h);
  return Math.sqrt(-2 * Math.log(Math.max(1e-12, draw()))) * Math.cos(TAU * draw());
}

function catalog(seed, context = {}) {
  const captureAltitude = context.rules?.captureAltitude ?? RULES.captureAltitude;
  const orbitAltitude = context.rules?.orbitAltitude ?? RULES.orbitAltitude;
  const band = Math.max(captureAltitude, orbitAltitude);
  const rand = random(seed), star = { id: "star", name: "Cinder", kind: "star", parentId: null, radius: 100000, mu: 2500000 };
  const bodies = [star];
  const radii = [625000, 1075000, 1775000, 2725000];
  radii.forEach((a, i) => {
    const p = {
      id: `planet-${i + 1}`, name: ["Ember", "Vesper", "Morrow", "Rime"][i], kind: "planet", parentId: "star",
      radius: 700 + rand() * 1300, mu: 6000 + rand() * 22000, orbitRadius: a * (0.96 + rand() * 0.08),
      phase: rand() * TAU, direction: 1,
    };
    p.period = TAU * Math.sqrt(p.orbitRadius ** 3 / star.mu); bodies.push(p);
    for (let j = 0; j < (i === 0 ? 1 : 2); j++) {
      const moon = {
        id: `${p.id}-moon-${j + 1}`, name: `${p.name} ${j + 1}`, kind: "moon", parentId: p.id,
        radius: 60 + rand() * 100, mu: 30 + rand() * 120, orbitRadius: (j ? 32500 : 14000) * (0.9 + rand() * 0.2),
        phase: rand() * TAU, direction: 1,
      };
      const tides = p.mu / moon.orbitRadius ** 3 + star.mu / (p.orbitRadius - moon.orbitRadius) ** 3;
      moon.mu = Math.max(moon.mu, 3 * tides * (4 * (moon.radius + band)) ** 3);
      moon.period = TAU * Math.sqrt(moon.orbitRadius ** 3 / p.mu); bodies.push(moon);
    }
  });
  return bodies;
}

function bodyOrbitDiagnostics(bodies, context = {}) {
  const captureAltitude = context.rules?.captureAltitude ?? RULES.captureAltitude;
  const orbitAltitude = context.rules?.orbitAltitude ?? RULES.orbitAltitude;
  const byId = new Map(bodies.map(b => [b.id, b]));
  function edges(body) {
    const result = [];
    while (body.parentId) {
      result.push(body);
      body = byId.get(body.parentId);
      if (!body || result.length >= bodies.length) throw new Error("Invalid celestial parent chain.");
    }
    return result;
  }
  function separation(a, b) {
    const left = edges(a), right = edges(b);
    while (left.length && right.length && left.at(-1) === right.at(-1)) { left.pop(); right.pop(); }
    const lengths = [...left, ...right].map(edge => edge.orbitRadius);
    return Math.max(0, 2 * Math.max(...lengths) - lengths.reduce((sum, r) => sum + r, 0));
  }
  return bodies.filter(b => b.parentId).map(body => {
    const chain = edges(body), ancestors = new Set(chain.map(edge => edge.parentId));
    let residual = 0, offset = 0, tides = 0;
    for (const edge of chain) {
      const parent = byId.get(edge.parentId), distance = edge.orbitRadius - offset;
      if (!(distance > parent.radius)) throw new Error(`Invalid celestial radial envelope: ${body.id}.`);
      residual += Math.abs(parent.mu / edge.orbitRadius ** 2 - (TAU / edge.period) ** 2 * edge.orbitRadius);
      residual += 2 * parent.mu * offset / distance ** 3;
      tides += parent.mu / distance ** 3;
      offset += edge.orbitRadius;
    }
    const parentChainResidual = residual;
    for (const other of bodies) if (other !== body && !ancestors.has(other.id)) {
      const distance = separation(body, other);
      if (!(distance > body.radius + other.radius))
        throw new Error(`Invalid celestial radial envelope: ${body.id}/${other.id}.`);
      residual += other.mu / distance ** 2;
    }
    const orbitRadius = body.radius + orbitAltitude, captureRadius = body.radius + captureAltitude;
    const orbitGravity = body.mu / orbitRadius ** 2, captureGravity = body.mu / captureRadius ** 2;
    return {
      bodyId: body.id, orbitRadius, captureRadius, orbitGravity, captureGravity,
      parentChainResidualBound: parentChainResidual, frameResidualBound: residual,
      orbitResidualFraction: residual / orbitGravity, captureResidualFraction: residual / captureGravity,
      hillRadius: Math.cbrt(body.mu / (3 * tides)),
    };
  });
}

function validateBodyOrbits(bodies, context = {}) {
  if (bodies.some(body => !Number.isFinite(body.mu) || body.mu <= 0))
    throw new Error("Invalid celestial gravity: positive finite gravitational parameters required.");
  for (const row of bodyOrbitDiagnostics(bodies, context)) {
    if (!(row.captureResidualFraction <= .1) || !(row.orbitResidualFraction <= .1))
      throw new Error(`Invalid celestial frame residual: ${row.bodyId} exceeds 10% of local orbit/capture gravity.`);
    if (!(row.hillRadius >= 3 * Math.max(row.orbitRadius, row.captureRadius)))
      throw new Error(`Invalid celestial Hill sphere: ${row.bodyId} needs three orbit/capture radii.`);
  }
}

function moduleCount(ship, type) {
  let count = 0;
  for (const module of ship.inventory) if (module.type === type && module.hp > 0) count++;
  return count;
}

function mass(ship) {
  if (!ship.inventory.length) return 0;
  if (ship.inventory.some(m => m.structureMass !== undefined)) return Physical.mass(ship.inventory);
  const live = ship.inventory.filter(m => m.hp > 0);
  return Plans.MODULE_PHYSICS.hull.mass * live.length / ship.inventory.length + live.reduce((n, m) => n + m.mass, 0);
}

function driveForce(ship, emergency = false) { return Physical.driveForceLimit(moduleCount(ship, "drive"), emergency); }
function acceleration(ship, emergency = false) { return mass(ship) ? driveForce(ship, emergency) / mass(ship) : 0; }
function flightUsesEmergency(flight) {
  return flight?.emergencyPower === true || flight?.mode === "sequence" && !!flight.legs?.some(leg => leg.emergencyPower === true);
}
function accelerationBound(ship) { return acceleration(ship, flightUsesEmergency(ship.flight)); }
function modules(ship) { return Object.fromEntries(Object.keys(COSTS).map(type => [type, type === "hull" ? +!!ship.inventory.length : moduleCount(ship, type)])); }
function cost(counts) { return Object.entries(counts).reduce((n, [type, count]) => n + COSTS[type] * count, 0); }
function modelBody(ship) { return { ...ship, modules: ship.inventory, orders: ship.systems }; }

const FALLBACK_DESIGNS = Object.freeze([
  { name: "Relic courier", modules: { drive: 5, sensor: 1, capture: 1, shield: 1 } },
  { name: "Escort", modules: { drive: 3, sensor: 1, laser: 1 } },
  { name: "Survey wing", modules: { drive: 3, sensor: 1, deceiver: 1 } },
  { name: "Deep survey", modules: { drive: 6, sensor: 3, shield: 1 } },
  { name: "Extraction reserve", modules: { drive: 6, sensor: 2, capture: 1, shield: 1 } },
  { name: "Screen", modules: { drive: 7, sensor: 1, laser: 2, shield: 1, deceiver: 1 } },
]);
const FALLBACK_SPECIALISTS = Object.freeze([
  { name: "Probe", modules: { drive: 2, sensor: 1 } },
  { name: "Laser picket", modules: { drive: 3, sensor: 1, laser: 1 } },
  { name: "Decoy", modules: { drive: 2, deceiver: 1 } },
  { name: "Relic carrier", modules: { drive: 5, sensor: 1, capture: 1, shield: 1 } },
  { name: "Gunship", modules: { drive: 9, sensor: 2, laser: 3, shield: 1 } },
]);
const FALLBACK_DART = Object.freeze({ name: "Dart", modules: { drive: 2, warhead: 1 } });

function initialFleetPlan(side, bearing, arrival = { layer: RULES.arrivalLayer, speed: RULES.arrivalSpeed }, context = {}) {
  const designs = FALLBACK_DESIGNS.map(d => ({ name: d.name, modules: { ...d.modules } }));
  const plan = { ...(arrival.layer === undefined ? {} : { layer: arrival.layer }), bearing, heading: wrap(bearing + Math.PI), speed: arrival.speed };
  const finish = ships => {
    const spacing = Math.min(15000, 90000 / Math.max(1, ships.length - 1));
    plan.ships = ships.map((d, i) => {
      const systems = Game.defaultOrders({ heading: bearing + Math.PI });
      systems.deceiver.effect = d.modules.deceiver ? "displace" : "none";
      Catalogue.shieldDefaults(systems, d.modules);
      return { id: `${side}-${i + 1}`, ...d, offset: (i - (ships.length - 1) / 2) * spacing, systems };
    });
    return plan;
  };
  const budget = typeof context === "number" ? context :
    (context.rules?.budget ?? context.fleetBudget ?? (context.ships && !context.rules ? 75 : RULES.budget));
  if ((context.deploymentBudgetPolicy === "exact-v1") &&
      Catalogue.defaults[budget])
    return Catalogue.instantiate(Catalogue.defaults[budget], finish(designs.slice(0, 1)),
      { side, costs: COSTS, budget, phase: "deployment" });
  const spent = () => designs.reduce((sum, ship) => sum + cost(ship.modules), 0);
  while (designs.length > 1 && spent() > budget) designs.pop();
  if (cost(designs[0].modules) > budget) designs[0].modules = { drive: budget >= 8 ? 3 : 1, sensor: 1, capture: 1 };
  if (context.deploymentBudgetPolicy !== "exact-v1" && typeof context !== "number") return finish(designs);
  let remaining = budget - spent();
  const serial = {};
  for (let i = 0; remaining >= COSTS.drive * 2 + COSTS.sensor; i++) {
    const pick = FALLBACK_SPECIALISTS.map((_, k) => FALLBACK_SPECIALISTS[(i + k) % FALLBACK_SPECIALISTS.length])
      .find(d => cost(d.modules) <= remaining);
    serial[pick.name] = (serial[pick.name] || 0) + 1;
    designs.push({ name: `${pick.name} ${serial[pick.name]}`, modules: { ...pick.modules } });
    remaining -= cost(pick.modules);
  }
  if (remaining === cost(FALLBACK_DART.modules)) {
    designs.push({ name: FALLBACK_DART.name, modules: { ...FALLBACK_DART.modules } });
    remaining = 0;
  }
  const light = designs.filter(d => Object.keys(d.modules).length === 2);
  for (let i = 0; remaining >= COSTS.drive; i++, remaining -= COSTS.drive)
    (light.length ? light[i % light.length] : designs[i % designs.length]).modules.drive++;
  return finish(designs);
}

module.exports = {
  random, noise, normalNoise,
  catalog, bodyOrbitDiagnostics, validateBodyOrbits,
  moduleCount, mass, driveForce, acceleration, flightUsesEmergency, accelerationBound,
  modules, cost, modelBody, createHull,
  FALLBACK_DESIGNS, FALLBACK_SPECIALISTS, FALLBACK_DART, initialFleetPlan,
};
