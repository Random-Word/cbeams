"use strict";
const S = require("./system-model.js"), Game = require("./game-model.js");
const Rules = require("./ordinary-rules.js");
const Orders = require("./captain-orders.js"), Bubbles = require("./fleet-contact-bubbles.js");
const Fleet = require("./fleet-intelligence.js");
const Battle = require("./system-battle.js"), Combat = require("./combat-model.js");
const { nativeCounter, hitDefinition } = require("./replay-combat.cjs");
const { laserOutcomes } = require("./skirmish-outcomes.cjs");
const { createHash } = require("node:crypto");
const SIDES = ["a", "b"];
const fail = (field, message) => Object.assign(new Error(`${field}: ${message}`),
  { code: "TACTICS_SPEC", field });
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
function keys(value, allowed, field) {
  if (!object(value)) throw fail(field, "expected an object");
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw fail(`${field}.${key}`, "unknown field");
}
function number(value, min, max, field, integer = false) {
  if (!Number.isFinite(value) || value < min || value > max || integer && !Number.isInteger(value))
    throw fail(field, `expected ${integer ? "integer " : ""}${min}..${max}`);
  return value;
}
function intent(value = { mode: "hold" }, field = "intent") {
  if (typeof value === "string") value = { mode: value };
  keys(value, ["mode", "range", "power", "maxAge"], field);
  if (!["hold", "approach", "kite", "withdraw"].includes(value.mode)) throw fail(field, "use hold|approach|kite|withdraw");
  return { mode: value.mode, range: number(value.range ?? 1000, 0, 100000, `${field}.range`),
    power: number(value.power ?? 1, .01, 1, `${field}.power`),
    maxAge: number(value.maxAge ?? 15, .5, 180, `${field}.maxAge`) };
}
function normalizeCase(input) {
  keys(input, ["rulesVersion", "duration", "geometry", "sides"], "case");
  const rulesVersion = input.rulesVersion === undefined ? Rules.DEFAULT_VERSION : input.rulesVersion;
  if (!Rules.forVersion(rulesVersion)) throw fail("rulesVersion", Rules.versionError);
  const duration = number(input.duration ?? 120, 60, 600, "duration", true);
  if (duration % 60) throw fail("duration", "use a multiple of the ordinary 60-second commander floor");
  const g = input.geometry ?? {};
  keys(g, ["range", "bearing", "relativeVelocity", "layer", "spacing", "body"], "geometry");
  const geometry = { range: number(g.range ?? 1200, 10, 100000, "geometry.range"),
    bearing: number(g.bearing ?? 0, -Math.PI * 2, Math.PI * 2, "geometry.bearing"),
    layer: number(g.layer ?? 0, 0, 2, "geometry.layer", true),
    spacing: number(g.spacing ?? 20, 5, 10000, "geometry.spacing"),
    relativeVelocity: g.relativeVelocity ?? { x: 0, y: 0 } };
  keys(geometry.relativeVelocity, ["x", "y"], "geometry.relativeVelocity");
  for (const axis of ["x", "y"]) number(geometry.relativeVelocity[axis], -1200, 1200, `geometry.relativeVelocity.${axis}`);
  if (Math.hypot(...Object.values(geometry.relativeVelocity)) > 1200)
    throw fail("geometry.relativeVelocity", "relative speed exceeds twice the ordinary 600 km/s limit");
  if (g.body !== undefined) {
    keys(g.body, ["id", "altitude", "bearing"], "geometry.body");
    if (geometry.layer !== 0 || !S.catalog(1).some(b => b.id === g.body.id))
      throw fail("geometry.body", "use a public body ID in layer 0");
    geometry.body = { id: g.body.id, altitude: number(g.body.altitude ?? 1000, 5, 100000, "geometry.body.altitude"),
      bearing: number(g.body.bearing ?? Math.PI / 2, -2 * Math.PI, 2 * Math.PI, "geometry.body.bearing") };
  }
  keys(input.sides, SIDES, "sides");
  const sides = {};
  for (const side of SIDES) {
    const value = input.sides[side], field = `sides.${side}`;
    keys(value, ["budget", "fleet", "intent"], field);
    if (!Array.isArray(value.fleet) || value.fleet.length < 1 || value.fleet.length > 12)
      throw fail(`${field}.fleet`, "use 1–12 hulls");
    let spent = 0;
    const ids = new Set(), fleet = value.fleet.map((hull, i) => {
      const at = `${field}.fleet[${i}]`;
      keys(hull, ["id", "modules", "systems", "captain", "intent"], at);
      const id = hull.id ?? `${i + 1}`;
      if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,40}$/.test(id) || ids.has(id))
        throw fail(`${at}.id`, "use unique 1–40 character letters/digits/underscore/hyphen IDs");
      ids.add(id);
      keys(hull.modules, Object.keys(S.COSTS).filter(k => k !== "hull"), `${at}.modules`);
      let count = 0;
      const modules = Object.fromEntries(Object.keys(hull.modules).sort().map(type => {
        const n = number(hull.modules[type], 0, 300, `${at}.modules.${type}`, true);
        count += n; spent += n * S.COSTS[type];
        return [type, n];
      }).filter(([, n]) => n));
      if (!count) throw fail(`${at}.modules`, "a hull requires paid physical hardware");
      if (hull.systems !== undefined && !object(hull.systems)) throw fail(`${at}.systems`, "expected ordinary system settings");
      if (hull.captain !== undefined) {
        keys(hull.captain, ["preset", "params", "responses", "doctrines", "doctrine", "doctrineDwellSeconds",
          "reviewSeconds", "authority", "mode"], `${at}.captain`);
        if (Orders.needsCompile(hull.captain)) throw fail(`${at}.captain`, "only deterministic, provider-free programs are permitted");
      }
      return { id, modules, ...(hull.systems ? { systems: hull.systems } : {}),
        ...(hull.captain ? { captain: hull.captain } : {}), intent: intent(hull.intent ?? value.intent, `${at}.intent`) };
    });
    const budget = number(value.budget ?? Math.max(25, Math.ceil(spent / 5) * 5), 25, 300, `${field}.budget`, true);
    if (budget % 5 || spent > budget) throw fail(`${field}.budget`, `allowance must be a multiple of 5 and cover ${spent} spent points`);
    sides[side] = { budget, spent, fleet };
  }
  return { rulesVersion, duration, geometry, sides };
}
function mergeSystems(patch = {}) {
  const defaults = Game.defaultOrders();
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(defaults, key) || !object(value)) throw fail(`systems.${key}`, "use an ordinary system settings object");
    defaults[key] = { ...defaults[key], ...value };
  }
  return defaults;
}
function createWorld(config, seed) {
  const w = S.create(seed, seed ^ 0x9e3779b9, { rulesVersion: config.rulesVersion,
    budget: Math.max(...SIDES.map(side => config.sides[side].budget)), timeLimit: null,
    objectiveVisibility: "public-v1", executionWindow: 60 });
  const g = config.geometry, nx = Math.cos(g.bearing), ny = Math.sin(g.bearing);
  let origin = { x: 2500000, y: 2500000, vx: 0, vy: 0 };
  if (g.body) {
    const body = w.bodies.find(b => b.id === g.body.id), pose = S.bodyPose(w.bodies, body.id, 0);
    origin = { ...pose, x: pose.x + (body.radius + g.body.altitude) * Math.cos(g.body.bearing),
      y: pose.y + (body.radius + g.body.altitude) * Math.sin(g.body.bearing) };
  }
  w.combatLab = "tactics-lab-v1";
  w.rules.timeLimit = config.duration;
  w.arrival = { ...w.arrival, radius: g.range / 2, layer: g.layer, speed: 0, maxSpeed: 600, origin };
  w.entryBearings = { a: g.bearing + Math.PI, b: g.bearing };
  const commands = [];
  for (const side of SIDES) {
    const fleet = config.sides[side].fleet;
    S.deploy(w, side, { bearing: w.entryBearings[side], heading: w.entryBearings[side] + Math.PI, speed: 0,
      layer: g.layer, ships: fleet.map((h, i) => ({ id: `${side}-${h.id}`, name: h.id,
        modules: h.modules, offset: (i - (fleet.length - 1) / 2) * g.spacing / S.Space.scale(g.layer),
        systems: mergeSystems(h.systems) })) });
  }
  for (const ship of w.ships) {
    const sign = ship.side === "a" ? -1 : 1;
    ship.vx = origin.vx + sign * g.relativeVelocity.x / 2;
    ship.vy = origin.vy + sign * g.relativeVelocity.y / 2;
    if (Math.hypot(ship.vx, ship.vy) > 600) throw fail("geometry.relativeVelocity", "body-relative setup exceeds the ordinary absolute speed limit");
    if (g.layer === 0 && w.bodies.some(b => {
      const p = S.bodyPose(w.bodies, b.id, 0);
      return Math.hypot(ship.x - p.x, ship.y - p.y) <= b.radius + ship.radius;
    })) throw fail("geometry", "initial hull intersects a public body");
  }
  // These are initial conditions, before any photons or commands. Replace the
  // same-epoch deployment history so no fictitious pre-lab velocity survives.
  S.remember(w);
  for (const side of SIDES) {
    const groups = config.sides[side].fleet.filter(h => h.captain).map(h => {
      const ship = w.ships.find(s => s.id === `${side}-${h.id}`);
      const captain = Orders.compile(h.captain, ship);
      if (captain.watch) throw fail(`sides.${side}.${h.id}.captain`, "model/watch programs are not supported in a provider-free lab");
      return { shipIds: [ship.id], captain };
    });
    if (groups.length) {
      const command = { groups, continue: w.ships.filter(s => s.side === side &&
        !groups.some(g => g.shipIds.includes(s.id))).map(s => s.id) };
      S.applyCommands(w, side, command);
      commands.push({ time: 0, side, command });
    }
  }
  return { world: w, commands };
}
function commanderCommand(view, config) {
  const groups = [], unchanged = [];
  for (const own of view.own.filter(s => s.alive)) {
    const plan = config.fleet.find(h => `${view.side}-${h.id}` === own.id), policy = plan.intent;
    const contacts = (view.contacts || []).filter(c => c.layer === own.layer &&
      view.time - (c.measurementEpoch ?? c.epoch) <= policy.maxAge && c.deliveredAt <= view.time &&
      (c.kind === "track" && Number.isFinite(c.x) && Number.isFinite(c.y) || Number.isFinite(c.bearing)));
    contacts.sort((a, b) => (a.kind === "track" ? Math.hypot(a.x - own.x, a.y - own.y) : Infinity) -
      (b.kind === "track" ? Math.hypot(b.x - own.x, b.y - own.y) : Infinity));
    const contact = contacts[0];
    if (policy.mode === "hold" || !contact || !own.modules.drive) { unchanged.push(own.id); continue; }
    const ranged = contact.kind === "track", range = ranged ? Math.hypot(contact.x - own.x, contact.y - own.y) : null;
    let direction = policy.mode === "withdraw" ? -1 : 1;
    if (policy.mode === "approach" && ranged && range <= policy.range) direction = 0;
    if (policy.mode === "kite") direction = !ranged ? 0 : range < policy.range ? -1 : range > policy.range * 1.1 ? 1 : 0;
    const heading = ranged ? Math.atan2(contact.y - own.y, contact.x - own.x) : contact.bearing;
    groups.push({ shipIds: [own.id], flight: direction === 0 ? { mode: "coast" } :
      { mode: "burn", heading: heading + (direction < 0 ? Math.PI : 0), power: policy.power, duration: 60 } });
  }
  return { groups, continue: unchanged };
}
async function engage(config, seed) {
  number(seed, 0, 0xffffffff, "seed", true);
  const started = performance.now(), { world: w, commands } = createWorld(config, seed);
  const hooks = require("./replay-live-hooks.cjs");
  hooks.load(__dirname);
  const counter = nativeCounter(), outcomes = laserOutcomes(), shotsByHull = {}, diagnostics = {};
  const firstTracks = Object.fromEntries(w.ships.map(s => [s.id, null]));
  function sample(world, _, frame) {
    if (Object.values(firstTracks).every(Number.isFinite)) return;
    const contacts = frame ? Combat.lastFrameContacts(frame) : world.intel.a.contacts.concat(world.intel.b.contacts);
    const at = frame?.time ?? world.time;
    const accept = (q, receiverId) => {
      if (firstTracks[receiverId] === null && q.kind === "track" &&
        Number.isFinite(q.x) && Number.isFinite(q.y) && (q.deliveredAt ?? q.epoch) <= at + 1e-8)
        firstTracks[receiverId] = at;
    };
    for (const q of contacts) {
      const group = config.rulesVersion >= 20 && Bubbles.groupFor(world.contactBubbles, q.ownerId);
      if (group) for (const member of group.members) accept(q, world.contactBubbles.ids[member]);
      else accept(q, q.ownerId);
    }
    for (const ship of world.ships) if (firstTracks[ship.id] === null)
      for (const q of Object.values(Fleet.contactsOf(ship) || {})) accept(q, ship.id);
  }
  hooks.observers.set(w, { sample, event(event) {
    if (event.type.startsWith("captain-") && ["fallback", "blocked", "dropped"].includes(event.status)) {
      const row = diagnostics[event.error ?? event.type] ??= { count: 0, firstSeconds: event.time, lastSeconds: event.time };
      row.count++; row.lastSeconds = event.time;
    }
  }, combat(chunk, origin) {
    counter.observe(chunk, origin); outcomes.observe(chunk, origin);
    for (const event of chunk.events || []) if (event.type === "fire")
      shotsByHull[event.actorId] = (shotsByHull[event.actorId] ?? 0) + 1;
  } });
  try {
    while (w.phase !== "complete" && w.time < config.duration) {
      // Both commanders decide from the same paused boundary, before either applies.
      const decisions = SIDES.map(side => ({ side, command: commanderCommand(S.observe(w, side), config.sides[side]) }));
      for (const { side, command } of decisions) {
        S.applyCommands(w, side, command);
        commands.push({ time: w.time, side, command });
      }
      await S.advance(w, 60);
      sample(w);
    }
    const native = counter.snapshot(), laser = outcomes.snapshot();
    const sides = Object.fromEntries(SIDES.map(side => {
      const ships = w.ships.filter(s => s.side === side), other = side === "a" ? "b" : "a";
      const lost = ships.flatMap(s => s.inventory).filter(m => m.hp <= 0);
      const tracks = ships.map(s => firstTracks[s.id]).filter(Number.isFinite);
      const armed = config.sides[side].fleet.filter(h => h.modules.laser).map(h => firstTracks[`${side}-${h.id}`]);
      return [side, { spent: config.sides[side].spent,
        pointsLost: lost.reduce((n, m) => n + (m.type === "warhead" ? 0 : S.COSTS[m.type]), 0),
        hulls: ships.length, survivingHulls: ships.filter(s => s.alive && s.inventory.some(m => m.hp > 0)).length,
        ...native[side], firstRangedTrackSeconds: tracks.length ? Math.min(...tracks) : null,
        allArmedRangedTrackSeconds: armed.length && armed.every(Number.isFinite) ? Math.max(...armed) : null,
        rangedByHull: Object.fromEntries(ships.map(s => [s.id, firstTracks[s.id]])),
        pointsLostByHull: Object.fromEntries(ships.map(s => [s.id, s.inventory.filter(m => m.hp <= 0)
          .reduce((n, m) => n + (m.type === "warhead" ? 0 : S.COSTS[m.type]), 0)])),
        shotsByHull: Object.fromEntries(ships.map(s => [s.id, shotsByHull[s.id] ?? 0])),
        shieldOnlyHits: laser.sides[side].outcomes["shield-intercepted"],
        hitRate: native[side].shots ? native[side].hits / native[side].shots : null,
        opponent: other }];
    }));
    for (const side of SIDES) { sides[side].pointsDestroyed = sides[sides[side].opponent].pointsLost; delete sides[side].opponent; }
    const facts = { seed, time: w.time, winner: w.winner, sides, captainDiagnostics: diagnostics,
      hitDefinition, trackTiming: "first sampled delivered ranged track per receiver; 0.5 s tactical sampling",
      stop: w.events.at(-1)?.type ?? "horizon" };
    const resultHash = createHash("sha256").update(JSON.stringify({ facts, commands })).digest("hex");
    return { ...facts, resultHash, wallMs: performance.now() - started, commands };
  } finally { hooks.observers.delete(w); Battle.discard(w); }
}
module.exports = { SIDES, fail, keys, number, normalizeCase, createWorld, commanderCommand, engage };
