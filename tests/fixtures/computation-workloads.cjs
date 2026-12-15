"use strict";
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { sensingFleet } = require("./strategic-sensing-perf.cjs");
const { replaceDeliveredContacts } = require("../helpers/delivered-contact.cjs");

// Reuse named gameplay witnesses with their assertions, without running a
// second test runner or unrelated cases from their files.
async function gameplayCases(file, predicates, overrides = {}) {
  const filename = path.resolve(__dirname, "..", `${file}.test.cjs`);
  const callbacks = [];
  function register(name, options, run) {
    if (typeof options === "function") [run, options] = [options, {}];
    if (!options?.skip && !options?.todo) callbacks.push({ name, run });
  }
  register.test = register;
  register.skip = register.todo = () => {};
  const mod = new Module(filename, module), localRequire = Module.createRequire(filename);
  mod.filename = filename;
  mod.paths = module.paths;
  mod.require = id => id === "node:test" ? register : overrides[id] ?? localRequire(id);
  mod._compile(readFileSync(filename, "utf8"), filename);
  for (const predicate of predicates) {
    const cases = callbacks.filter(({ name }) => typeof predicate === "string" ? name === predicate : predicate.test(name));
    assert.ok(cases.length, `${file}: no test matched ${predicate}`);
    for (const { name, run } of cases) {
      const cleanups = [], context = {
        after: cleanup => cleanups.push(cleanup),
        diagnostic() {},
        skip(reason) { assert.fail(`${name} skipped: ${reason}`); },
        async test(name, options, run) {
          if (typeof options === "function") [run, options] = [options, {}];
          assert.ok(!options?.skip && !options?.todo, `${name} skipped`);
          await run(context);
        },
      };
      try { await run(context); }
      catch (error) { throw new Error(`${file}: ${name}`, { cause: error }); }
      finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
    }
  }
}

function flightWorkload(System) {
  const world = sensingFleet(System);
  const [ship, wing] = world.ships;
  const body = world.bodies.find(b => b.parentId);
  const pose = System.bodyPose(world.bodies, body.id, world.time);
  const gate = System.Space.nodes(world.bodies).find(g => System.Space.destination(g, 2) === 1);
  const flight = {
    coast: {},
    burn: { heading: 0, power: 1, duration: 10, emergencyPower: true },
    escape: { heading: 0 },
    evasive: { duration: 10 },
    strike: { contactId: "perf-target", horizon: 30, arm: "immediate" },
    orbit: { bodyId: body.id, altitude: 100 },
    rendezvous: { bodyId: body.id, altitude: 100, arrivalAngle: 0 },
    capture: { bodyId: body.id },
    intercept: { contactId: "perf-target", horizon: 30, profile: "least-time", range: 100 },
    waypoint: { point: { x: 7000, y: 100, vx: 0, vy: 0, layer: 2 } },
    sequence: { legs: [{ mode: "burn", heading: 0, power: .5, duration: 1 }, { mode: "coast", duration: 2 }] },
    station: { shipId: wing.id, offset: { x: 100, y: 100 } },
    translate: { nodeId: gate.id, toLayer: 1 },
    "crash-translate": { toLayer: 1 },
    "breach-intercept": { toLayer: 1, point: { x: 12050, y: 0 } },
  };
  const hit = new Set();
  for (const [mode, fields] of Object.entries(flight)) {
    const bodyFlight = ["orbit", "rendezvous", "capture"].includes(mode);
    Object.assign(ship, { layer: bodyFlight ? 0 : 2, x: bodyFlight ? pose.x + body.radius + 100 : 3000,
      y: bodyFlight ? pose.y : 0, vx: bodyFlight ? pose.vx : 0, vy: bodyFlight ? pose.vy : 0 });
    replaceDeliveredContacts(world, "a", [{ id: "perf-target", ownerId: ship.id, kind: "track", layer: 2,
      x: 3080, y: 0, vx: 0, vy: 0, epoch: world.time, deliveredAt: world.time,
      observations: 4, positionSigma: 1, velocitySigma: .1 }]);
    const command = { groups: [{ shipIds: [ship.id], flight: { mode, ...fields } }] };
    const result = System.preview(world, "a", command, { horizon: 2, localGeometry: true, mandatorySafety: false });
    const affected = result.paths.find(p => p.id === ship.id);
    assert.equal(affected.installed.flight.mode, mode);
    assert.ok(affected.points.length > 1, `${mode} produced no projected step`);
    if (mode === "burn") assert.ok(affected.heat?.peakHeat > 0, "emergency power did not heat a drive");
    hit.add(mode);
  }
  return hit;
}

async function ballisticWorkload(System) {
  const world = sensingFleet(System), ship = world.ships[0];
  const body = world.bodies.find(b => b.id === "planet-4-moon-1");
  const arriveAt = world.time + 80, pose = System.bodyPose(world.bodies, body.id, arriveAt);
  const request = { shipId: ship.id, bodyId: body.id, arriveAt, burnSeconds: 15,
    offsetKm: 1000, offsetBearingRad: Math.PI / 2, toleranceKm: .01 };
  await assert.rejects(System.ballisticAimAsync(world, "a", request),
    error => error.issues?.some(issue => issue.code === "BALLISTIC_AIM_CONTEXT"));
  Object.assign(ship, { layer: 0, x: pose.x - 240 * 80, y: pose.y + body.radius + 900, vx: 240, vy: 0 });
  const result = await System.ballisticAimAsync(world, "a", request);
  assert.equal(result.status, "solved");
  assert.ok(result.surfaceClearance.km > 990 && result.arrivalMissKm < .01);
}

function associationWorkload(System) {
  const world = sensingFleet(System), ship = world.ships[0];
  const Fleet = require("../../fleet-intelligence.js");
  Fleet.settleBubbles(world);
  const observation = (id, x, scanId) => ({
    id, kind: "track", layer: 2, ownerId: ship.id, sourceId: ship.id, scanId, x, y: 1, vx: 0, vy: 0,
    epoch: world.time, receivedAt: world.time, deliveredAt: world.time, positionSigma: 20, velocitySigma: .1,
  });
  const picture = Fleet.ensure(ship);
  Fleet.setContact(picture, "a-near", observation("a-near", 3999, "first"));
  Fleet.setContact(picture, "a-far", observation("a-far", 4020, "first"));
  world.pendingReports = [{ side: "a", type: "contact", availableAt: world.time, data: observation("update", 4000, "second") }];
  System.deliver(world);
  assert.equal(picture.contacts["a-near"].scanId, "second");
  assert.equal(picture.contacts["a-far"].scanId, "first");
}

function unionWorkload() {
  const Bubbles = require("../../fleet-contact-bubbles.js"), aliases = {};
  const rows = Bubbles.unionContacts([
    [{ id: "older", observationId: 1, epoch: 0 }, { id: "donor", observationId: 2, epoch: 10 }],
    [{ id: "older", observationId: 2, epoch: 5 }],
  ], aliases);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "older");
  assert.equal(rows[0].epoch, 10);
  assert.deepEqual(aliases, { donor: "older" });
}

function equalFitWorkload() {
  const Combat = require("../../combat-model.js");
  const point = [50000, 0], owners = [[0, -10000], [-20000, 0], [0, 10000]], contacts = [];
  for (let layer = 0; layer < 2; layer++) for (const [source, [x, y]] of owners.entries()) {
    const rays = Array.from({ length: 8 }, (_, i) => ({
      sourceId: `source-${source}`, observationId: i, receiverX: x, receiverY: y,
      epoch: .5 + i * .5, receivedAt: .5 + i * .5, deliveredAt: .5 + i * .5,
      kind: "bearing", channel: "scout", bearing: Math.atan2(point[1] - y, point[0] - x),
      bearingSigma: .000001, angularSpread: 0,
      spectrum: { snr: [100, 0, 0, 0, 0, 0, 0, 0] },
    }));
    contacts.push({ ...rays.at(-1), id: `bearing-${layer}-${source}`, layer, _passiveRays: rays });
  }
  const policy = { ...Combat.DEFAULTS, maxSpeed: 600, signalPropagation: "instant-v1", rulesVersion: 21 };
  const fit = Combat.passiveCrossFixes(contacts, 4, policy);
  assert.equal(fit.length, 2);
  assert.ok(fit.every(g => g.status === "localized" && g.contacts.length === 3 &&
    g.contacts.every(q => q.layer === g.contacts[0].layer)));
}

function covarianceWorkload() {
  const { DEFAULTS, FAIR_MODULE_PHYSICS } = require("../../combat-model.js");
  const Physical = require("../../module-physics.js");
  const Targeting = require("../../contact-targeting.js");
  const { multiply, transpose, addMatrix, gravityJacobian } = require("../../combat-passive.js")
    .create({ DEFAULTS, Physical, FAIR_MODULE_PHYSICS, Targeting });
  const gradient = gravityJacobian(2, 0, 8);
  assert.deepEqual(gradient, [[2, 0], [0, -1]]);
  const jacobian = [[1, 2], [0, 1]], covariance = [[1, 0], [0, 2]], noise = [[1, 0], [0, 1]];
  assert.deepEqual(addMatrix(multiply(multiply(jacobian, covariance), transpose(jacobian)), noise),
    [[10, 4], [4, 3]]);
}

function bodyFormationWorkload(System) {
  const world = sensingFleet(System), ship = world.ships[0], body = world.bodies.find(b => b.parentId);
  const pose = System.bodyPose(world.bodies, body.id, world.time), offset = body.radius + 10000;
  Object.assign(ship, { layer: 0, x: pose.x + offset + 100, y: pose.y, vx: pose.vx, vy: pose.vy });
  const flight = { mode: "sequence", legs: [{ mode: "coast", duration: 1 }, {
    mode: "formation", id: "body-approach", pattern: "line", approachBearing: 0,
    objective: { bodyId: body.id, offset: { forward: offset, lateral: 0 } }, timeout: 600,
  }] };
  System.applyCommands(world, "a", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false });
  world.time++;
  System.activeFlight(ship, ship.flight, world.bodies, world.time, [], null, false, world);
  assert.equal(ship.flightProgress.index, 1);
  assert.equal(ship.flight.legs[1]._formation.bodyId, body.id);
}

function topologyWorkload(System) {
  const world = sensingFleet(System), source = world.ships[0], childId = "a-perf-child";
  world.ships.filter(s => s.side === "a").forEach(s => { s.flight = { mode: "coast", startedAt: world.time }; });
  world.ships.filter(s => s.side === "b").forEach(s => { s.x -= 1000000; });
  const laser = source.inventory.find(m => m.type === "laser"), shield = source.inventory.find(m => m.type === "shield");
  const drive = source.inventory.find(m => m.type === "drive");
  const op = (kind, shipId, fields = {}) => ({ kind, shipId, ...fields });
  const apply = (...reconfigure) => System.applyCommands(world, "a", { reconfigure }, { assess: false });
  assert.throws(() => apply(op("cancel-dock", "a-missing")), e => e.issues?.some(i => i.code === "INVALID_OWN_SHIP"));
  const cue = () => ({ ...source.systems.laser, mode: "track", targetId: "donor-local-contact" });
  laser.mission = cue();
  apply(op("separate", source.id, { childId, moduleIds: [drive.id, laser.id, shield.id] }));
  const child = world.ships.find(s => s.id === childId);
  assert.equal(laser.mission.targetId, null);
  const settle = () => {
    for (let i = 0; i < 12; i++) {
      System.moveShips(world, 1); System.afterStep(world, 1);
    }
  };
  settle();
  laser.mission = cue();
  apply(op("dock", childId, { targetId: source.id, moduleIds: [laser.id] }));
  assert.ok(source.inventory.includes(laser));
  assert.equal(laser.mission.targetId, null);
  laser.mission = cue();
  apply(op("dock", source.id, { targetId: childId }));
  assert.equal(source.inventory.length, 0);
  assert.ok(child.inventory.includes(laser));
  assert.equal(laser.mission.targetId, null);
  assert.equal(System.observe(world, "a").events.filter(e => e.type === "module-cue-cleared").length, 3);
}

async function nativeOverdriveWorkload(System) {
  const Battle = require("../../system-battle.js"), Combat = require("../../combat-model.js");
  const world = sensingFleet(System);
  const [ship, target] = ["a-1", "b-1"].map(id => world.ships.find(s => s.id === id));
  world.ships = [ship, target];
  world.time = 200;
  Object.assign(ship, { x: 0, y: 0 });
  Object.assign(target, { x: 500, y: 0 });
  delete target.systems.sensor.groups;
  ship.flight = { mode: "burn", heading: 0, power: 1, duration: 3, startedAt: world.time, emergencyPower: true };
  const capture = ship.inventory.find(m => m.type === "capture");
  capture.captureState = { extraction: { active: true } };
  Object.assign(ship.systems.deceiver, { mode: "fixed", heading: 0, width: Math.PI / 4,
    effect: "conceal", allocation: "cloak-vessel", signalTargetId: "self" });
  const measurement = { observationId: 123, kind: "bearing", bearing: .25, bearingSigma: .001,
    epoch: 0, receiverX: 0, receiverY: 0, receivedAt: 0, deliveredAt: 0, channel: "scout", layer: 2 };
  replaceDeliveredContacts(world, "a", [{ ...measurement, id: "expired", ownerId: ship.id, sourceId: ship.id, measurement }]);
  world.history = {}; world.moduleHistory = {}; System.remember(world);
  try {
    await Battle.enter(world, System, [[ship.id, target.id]]);
    await Battle.advance(world, System, .5);
    assert.ok(ship.inventory.filter(m => m.type === "drive").some(m => m.heat > 0));
    assert.ok(!world.tacticalFrame.contacts.some(q => q.id === "expired"));
    const config = Battle.makeConfig(world, System);
    const run = Combat.createInteractiveRun(config, { settlementFrames: true, startTime: world.time });
    try {
      const { frame } = await run.start();
      assert.equal(typeof Object.getOwnPropertyDescriptor(frame, "contacts")?.get, "function");
      assert.ok(Array.isArray(frame.contacts));
    } finally { run.close(); }
  } finally { Battle.discard(world); }
}

async function captainHashWorkload(System) {
  const filename = require.resolve("../../captain-model.js"), nativeRequire = Module.createRequire(filename);
  const json = nativeRequire("./json-snapshot.js");
  let packetHashes = 0;
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.require = id => id === "./json-snapshot.js" ? { ...json, hashValue(value) {
    if (value?.version === 1 && value.own && Array.isArray(value.actions) && Array.isArray(value.events)) packetHashes++;
    return json.hashValue(value);
  } } : nativeRequire(id);
  mod._compile(readFileSync(filename, "utf8"), filename);
  const captain = mod.exports;
  const world = sensingFleet(System);
  const runtime = captain.createRuntime({ record() { assert.fail("inert review dispatched"); } });
  runtime.turn = 0;
  await captain.review(world, System, runtime);
  assert.equal(packetHashes, 0);
  assert.ok(world.ships.every(s => s.captain.lastDecision?.decision.kind === "continue"));
  await gameplayCases("captain-work-budget", [/every immutable epoch packet/], { "../captain-model.js": captain });
  assert.equal(packetHashes, 2, "one hash per successfully dispatched receiver");
}

const AGED_RELIC_RUN = Object.freeze({ seed: 322, relicSeed: 7, rulesVersion: 21, budget: 125,
  hulls: 28, turns: 4, turnSeconds: 600, site: "planet-4-moon-2" });
async function agedRelicRun() {
  const { loadIsolatedSystem } = require("../helpers/load-system.cjs");
  const Combat = require("../../combat-model.js"), Commands = require("../../play-commands.js");
  const Game = require("../../game-model.js");
  const work = { rulesQueries: 0, ruleBuilds: 0, cones: 0, sharedCones: 0 };
  const hooks = { world: null, work };
  const System = loadIsolatedSystem({
    stubs: { "./combat-model.js": { ...Combat, retardedSample(history, receiver, time, speed, indexed) {
      if (hooks.world) {
        work.cones++;
        if (indexed) work.sharedCones++;
      }
      return Combat.retardedSample(history, receiver, time, speed, indexed);
    } } },
    patch: { "system-core.js": source => {
      const entry = "function rulesFor(w) {", miss = "const selected = RULES;";
      assert.ok(source.includes(entry) && source.includes(miss), "update the rules lookup and cache-miss meters together");
      return source.replace(entry, "$&\n  if (w === __hooks.world) __hooks.work.rulesQueries++;")
        .replace(miss, "if (w === __hooks.world) __hooks.work.ruleBuilds++;\n  $&");
    } },
    hooks,
  });
  const { seed, relicSeed, budget, rulesVersion, hulls, turns, turnSeconds, site } = AGED_RELIC_RUN;
  const world = System.create(seed, relicSeed, { rulesVersion, budget, deploymentBudgetPolicy: "exact-v1",
    decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = System.observe(world, side).plan;
    plan.ships = Array.from({ length: hulls / 2 }, (_, i) => ({
      id: `${side}-${i + 1}`, name: `Fleet ${i + 1}`, offset: (i - 6.5) * 15000, systems: Game.defaultOrders(),
      modules: i < 4 ? { drive: 6, sensor: 1, laser: 1, shield: 1 } :
        i < 6 ? { drive: 7, capture: 1, sensor: 1, shield: 1, laser: 1 } : { drive: i === 13 ? 2 : 3, sensor: 1 },
    }));
    System.deploy(world, side, plan);
  }
  const elapsed = [];
  for (let turn = 0; turn < turns; turn++) {
    for (const side of ["a", "b"]) {
      const { own, gateways, bodies, rules } = System.observe(world, side);
      // Separate the insertion spokes to age quiet histories instead of converging on one aperture.
      const entries = !turn && side === "b" ? gateways.filter(g => g.layer === 2 && g.id.startsWith("gate-1-2-2-")) : null;
      const command = turn ? { duration: turnSeconds, groups: [], continue: own.map(ship => ship.id) } :
        { duration: turnSeconds, groups: own.map(ship => {
          let via;
          if (entries) {
            const range = g => Math.hypot(g.x - ship.x, g.y - ship.y);
            const entry = entries.reduce((a, b) => range(a) < range(b) ? a : b);
            via = [entry.id, `gate-0-1-2-${entry.id.split("-").at(-1)}`];
          }
          return { shipIds: [ship.id], flight: Commands.captureApproach({ bodyId: site, capture: false, gateways: via },
            { own, gateways, bodies, rules, shipId: ship.id }) };
        }) };
      System.applyCommands(world, side, command, { assess: false });
    }
    hooks.world = world;
    const start = performance.now();
    await System.advance(world, turnSeconds);
    elapsed.push(performance.now() - start);
    hooks.world = null;
    assert.equal(world.turn, turn + 1, "the owner must accept each aged boundary");
    const causes = ["a", "b"].flatMap(side => world.planningSchedule[side].lastAdvance?.causes ?? []);
    assert.equal(world.time, (turn + 1) * turnSeconds,
      `each fixed-planning window must run in full: ${causes.map(c => c.reason).join(", ")}`);
  }
  return { System, world, elapsed, work };
}

async function skirmishHeuristicTurn(System) {
  const Policy = require("../../system-policy.js");
  const world = System.create(1573, 1573, { scenario: "skirmish-v3", defenderSide: "a", rulesVersion: 21, budget: 125,
    deploymentBudgetPolicy: "exact-v1", objectiveVisibility: "public-v1" });
  for (const side of ["a", "b"]) System.deploy(world, side, Policy.decide(System.observe(world, side)).plan);
  const commands = ["a", "b"].map(side => Policy.decide(System.observe(world, side),
    command => System.validateSubmission(world, side, command)).command);
  for (const [i, side] of ["a", "b"].entries()) System.applyCommands(world, side, commands[i], { assess: false });
  assert.equal(commands[0].duration, commands[1].duration);
  await System.advance(world, commands[0].duration);
  return { world, duration: commands[0].duration };
}

function agedLightConeProbe(world, Combat, lightSpeed) {
  const spansOf = history => {
    const spans = [];
    for (let i = 0; i < history.length; i++) {
      const { layer, segment } = history[i], tail = spans.at(-1);
      if (tail?.layer === layer && tail.segment === segment) tail.end = i;
      else spans.push({ layer, segment, start: i, end: i });
    }
    return spans.filter(span => span.end - span.start >= 8);
  };
  const histories = Object.values(world.history);
  const history = histories.find(rows => new Set(spansOf(rows).map(span => span.layer)).size >= 2);
  assert.ok(history, "the age fixture must retain usable trajectory spans on both sides of a gateway");
  let reads = 0, queries = 0, maxReads = 0;
  const indexed = new Proxy(history, { get(target, key, receiver) {
    if (typeof key === "string" && /^\d+$/.test(key)) reads++;
    return Reflect.get(target, key, receiver);
  } });
  for (const { start, end, layer } of spansOf(history)) {
    for (let i = start + 1; i <= end; i += Math.ceil((end - start) / 8)) {
      const a = history[i - 1], b = history[i];
      if (!(a.time < b.time)) continue;
      const epoch = (a.time + b.time) / 2, receiver = { x: b.x + 1200, y: b.y - 400, layer };
      const receivedAt = epoch + Math.hypot((a.x + b.x) / 2 - receiver.x, (a.y + b.y) / 2 - receiver.y) / lightSpeed;
      // The first lookup builds the history index. Subsequent receivers/epochs
      // must solve from its matching span without scanning the retained prefix.
      reads = 0;
      const sample = Combat.retardedSample(indexed, receiver, receivedAt, lightSpeed, true);
      assert.ok(sample && Math.abs(sample.epoch - epoch) < 1e-6,
        `aged light cone should find the exact linear root in layer ${layer} at ${epoch}`);
      if (queries > 0) maxReads = Math.max(maxReads, reads);
      queries++;
    }
  }
  return { queries, maxReads };
}

module.exports = { gameplayCases, flightWorkload, ballisticWorkload, associationWorkload,
  unionWorkload, equalFitWorkload, covarianceWorkload, bodyFormationWorkload, topologyWorkload,
  nativeOverdriveWorkload, AGED_RELIC_RUN, agedRelicRun, agedLightConeProbe, skirmishHeuristicTurn, captainHashWorkload };
