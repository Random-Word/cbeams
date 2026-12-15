"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { hash } = require("../system-service.cjs");
const { interpolate, nextEvent, activeIntent, cargoCarrier, seekTime, eventName, eventNames, eventKind, eventTicks, pastEvents, reachedEvent, outcomeData, preferences, publicSites, terminalLabel } = require("../replays.js");
const { createReplayService, FORMAT, monitorGeneration } = require("../replay-service.cjs");
const { createSampler, discontinuityEvent, combatEffect, perspectiveEffects, recentEvents, createEffectsCollector } = require("../replay-sampling.cjs");
const { effectsAt } = require("../replays.js");
const { createCapture, instrumentCombat, combatFacings, sampleFacings, projectFacings } = require("../replay-facings.cjs");
const { visibleFacings, drawFacings } = require("../replays.js");

test("replay reads actual independent sensor windows and module missions without changing pinned combat", async () => {
  const Module = require("node:module"), M = require("../combat-model.js"), G = require("../game-model.js");
  const filename = path.resolve("combat-model.js"), source = await fs.readFile(filename, "utf8");
  const capture = createCapture(), loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  global.__cbeamsReplayFacingCapture = capture; global.__cbeamsReplayCombatFacings = combatFacings;
  loaded._compile(instrumentCombat(source), filename);
  const c = M.createFairScenario({ id: "facings", budgetPoints: 20, units: [
    { id: "objective", objective: true, placement: "fleet", modules: { sensor: 2, laser: 1, shield: 2, deceiver: 1 }, doctrine: "coast" },
  ] }, { id: "target", units: [{ id: "target", modules: { shield: 1 }, doctrine: "coast" }] },
  { attackBudgetPoints: 2, duration: 1, seed: 29 });
  Object.assign(c, { mu: 0, centralRadius: 0, weaponsFreeAt: 1, moduleGroups: true,
    scoutDuty: 1, targeterDuty: 1, sampleInterval: .5 });
  for (const [i, body] of c.bodies.entries()) {
    Object.assign(body, { x: 200 + i * 40, y: 0, vx: 0, vy: 0, orders: G.defaultOrders({ heading: 0 }) });
    body.orders.navigation.mode = "coast";
    const P = require("../module-physics.js");
    P.allocate(body.modules);
    Object.assign(body, { hullMass: P.structureMass(body.modules), radius: P.radius(body.modules),
      signature: P.signature(body.modules) });
  }
  const body = c.bodies[0], sensors = body.modules.filter(m => m.type === "sensor");
  body.orders.sensor.groups = sensors.map((m, i) => ({ ...body.orders.sensor, id: "sensor-" + i,
    name: "Sensor " + i, moduleIds: [m.id], mode: i ? "off" : "fixed",
    heading: i ? -1 : .4, width: .8, focusWidth: .4, policy: "coverage",
    schedule: { period: 2, duty: 1, phase: 0 } }));
  const shields = body.modules.filter(m => m.type === "shield");
  shields[0].mission = { ...body.orders.shield, heading: 1.2, width: .6 };
  shields[1].mission = { ...body.orders.shield, heading: -1.2, width: .9, enabled: false };
  const ordinary = M.runScenario(c), observed = loaded.exports.runScenario(c);
  assert.deepEqual(observed.frames, ordinary.frames, "Instrumentation never adds fields to physical frames.");
  assert.deepEqual(observed.events, ordinary.events);
  const frame = observed.frames.at(-1), sampled = capture.get(frame, body.id);
  assert.ok(sampled, "Read-only metadata follows diagnostic clones, outside canonical frame fields.");
  assert.deepEqual(sampled.filter(f => f.type === "sensor" && f.channel === "passive")
    .map(f => [f.heading, f.width, f.state]), [[.4, .8, "on"], [-1, .8, "off"]]);
  assert.deepEqual(sampled.filter(f => f.type === "shield").map(f => [f.heading, f.width, f.state]),
    [[1.2, .6, "on"], [-1.2, .9, "off"]]);
  body.orders.sensor.groups[0].mode = "track";
  body.orders.sensor.groups[0].targetId = "public-target";
  shields[0].mission.mode = "track"; shields[0].mission.targetId = "public-target";
  const runtime = { pointingTarget: (b, id, time) => id === "public-target" ?
    { x: b.x + Math.cos(time), y: b.y + Math.sin(time), vx: 0, vy: 0, epoch: time, layer: 0 } : null };
  const tracked = loaded.exports.runScenario(c, runtime), last = tracked.frames.at(-1);
  const aimed = capture.get(last, body.id).filter(f => f.type === "sensor" && f.channel === "passive" && f.state === "on" ||
    f.type === "shield" && f.state === "on");
  assert.equal(aimed.length, 2);
  assert.ok(aimed.every(f => Math.abs(f.heading - last.time) < .0001),
    "Sensor and per-module shield tracking use the actual reader's current-epoch pointing, not mission fallback headings.");
  body.orders.sensor.groups[0].targetId = "delivered-only";
  shields[0].mission.targetId = "delivered-only";
  const delivered = [{ id: "delivered-only", ownerId: body.id, kind: "bearing", layer: 0,
    bearing: -2.7, epoch: 0, measurementEpoch: 0, deliveredAt: 0 }];
  const deliveredRun = loaded.exports.runScenario(c, { deliveredContacts: b => b.id === body.id ? delivered : [] });
  const deliveredFrame = deliveredRun.frames.at(-1), deliveredFacings = capture.get(deliveredFrame, body.id)
    .filter(f => f.type === "sensor" && f.channel === "passive" && f.state === "on" || f.type === "shield" && f.state === "on");
  assert.ok(deliveredFacings.every(f => Math.abs(f.heading + 2.7) < .0001));
  assert.ok(!deliveredFrame.contacts.some(q => q.id === "delivered-only"), "The display uses physical pointing, not native-only ID lookup.");
  body.orders.sensor.groups[0].targetId = "public-target";
  shields[0].mission.targetId = "public-target";
  const runner = loaded.exports.createInteractiveRun(c, { ...runtime, publishDiagnostics: false });
  try {
    await runner.start();
    const chunk = await runner.advance({}, .5);
    assert.ok(capture.get(chunk.frame, body.id), "Resolved metadata follows the ordinary SYSTEM runner's drained frame.");
    assert.ok(chunk.frames.every(f => capture.get(f, body.id)), "Coarse replay samples use cloned accepted frames.");
  } finally { runner.close(); }
  delete global.__cbeamsReplayFacingCapture; delete global.__cbeamsReplayCombatFacings;
});

test("sampled facing projection is own-only and chronology keeps earlier facings until their actual epoch", () => {
  const capture = createCapture(), physical = { time: 5 };
  const ships = ["a", "b"].map(side => ({ id: side, side, alive: true, inventory: [] }));
  const facings = ships.map((s, i) => ({ id: s.id, facings: [{ id: s.id + "-sensor", type: "sensor",
    heading: i + .5, width: 6.2832, state: "on", mode: "track", channel: "passive" }] }));
  capture.record(physical, facings);
  const common = { time: 5, ships, bodies: [] };
  const views = { a: { ...common, ships: [ships[0]] }, b: { ...common, ships: [ships[1]] }, truth: common };
  const result = projectFacings(views, {}, { time: 5, ships }, physical, capture);
  assert.equal(result.a.ships.length, 1); assert.equal(result.b.ships.length, 1);
  assert.equal(result.a.ships[0].facings[0].heading, .5);
  assert.equal(result.b.ships[0].facings[0].heading, 1.5);
  assert.equal(result.truth.ships.flatMap(s => s.facings).length, 2);
  assert.deepEqual(visibleFacings(result.truth.ships[1], "a"), []);
  const mixed = projectFacings({ ...views, a: { ...views.a, ships: result.truth.ships } },
    {}, { time: 5, ships }, physical, capture);
  assert.equal(mixed.a.ships[1].facings, undefined, "A foreign hull cannot carry truth facings into a side payload.");
  const future = { ...result.a, time: 10, ships: [{ ...result.a.ships[0],
    facings: [{ ...facings[0].facings[0], heading: 2 }] }] };
  assert.equal(interpolate(result.a, future, 9.99).ships[0].facings[0].heading, .5);
});

test("strategic module tracking uses only its receiver evidence and ordinary shield duty", () => {
  const Combat = require("../combat-model.js"), orders = require("../game-model.js").defaultOrders();
  orders.shield = { ...orders.shield, mode: "track", targetId: "delivered", strategy: "cycle",
    schedule: { period: 2, duty: .5, phase: 0 } };
  const ship = { id: "own", side: "a", alive: true, x: 0, y: 0, layer: 0, systems: orders,
    inventory: [{ id: "shield", type: "shield", hp: 10 }] };
  const hidden = { id: "delivered", side: "b", x: 999, y: -999, layer: 0, alive: true };
  const world = { time: .5, ships: [ship, hidden], bodies: [], intel: { a: {
    contacts: [{ ownerId: "own", id: "delivered", kind: "track", x: 0, y: 10, vx: 0, vy: 0, epoch: 0, layer: 0 }] } } };
  const game = { __replayRead: { Combat } }, before = hash(world);
  const on = sampleFacings(game, world, ship);
  assert.equal(on[0].heading, 1.5708); assert.equal(on[0].state, "on");
  assert.equal(hash(world), before);
  world.time = 1.5;
  assert.equal(sampleFacings(game, world, ship)[0].state, "off");
  world.intel.a.contacts = [];
  assert.equal(sampleFacings(game, world, ship)[0].heading, orders.shield.heading,
    "An unavailable delivered target falls back to the declared mission, never its hidden physical identity.");
});

test("strategic sensors project full-circle listening plus configured emission with their actual schedules", async () => {
  const { instrumentProjection } = require("../replay-render.cjs");
  const Module = require("node:module"), filename = path.resolve("system-model.js");
  const loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const raw = await fs.readFile(filename, "utf8");
  loaded._compile(raw.includes("createSystemCore({") ? instrumentProjection(raw) : raw + "\nmodule.exports.__replayRead = { groups };\n", filename);
  const kinds = ["listen", "range", "scheduled", "off", "dead"];
  const ship = { id: "own", side: "a", alive: true, x: 0, y: 0, layer: 0,
    inventory: kinds.map(id => ({ id, type: "sensor", hp: id === "dead" ? 0 : 10 })),
    systems: { sensor: { groups: kinds.map(id => ({
      id, moduleIds: [id], mode: id === "off" ? "off" : "fixed", heading: .5,
      width: 2 * Math.PI, active: id !== "listen",
      ...(id === "scheduled" ? { schedule: { period: 2, duty: .5, phase: 0 } } : {}),
    })) } } };
  const world = { time: .5, ships: [ship], bodies: [], intel: { a: { contacts: [] } } };
  const before = hash(world), sampled = sampleFacings(loaded.exports, world, ship);
  const channels = id => sampled.filter(f => f.id === id).map(f => [f.channel, f.state]);
  assert.deepEqual(channels("listen"), [["passive", "on"]]);
  assert.deepEqual(channels("range"), [["passive", "on"], ["active", "on"]]);
  assert.deepEqual(channels("scheduled"), [["passive", "on"], ["active", "on"]]);
  assert.ok(sampled.every(f => f.width === 6.2832), "Full-circle coverage survives render projection rounding.");
  assert.ok(sampled.filter(f => f.id === "off").every(f => f.state === "off"));
  assert.ok(sampled.filter(f => f.id === "dead").every(f => f.state === "destroyed"));
  assert.equal(hash(world), before, "Read-only projection leaves orders, observations and physics untouched.");
  world.time = 1.5;
  assert.deepEqual(sampleFacings(loaded.exports, world, ship).filter(f => f.id === "scheduled")
    .map(f => [f.channel, f.state]), [["passive", "off"], ["active", "off"]]);
});

test("facing geometry renders full-circle sensor channels without spokes and keeps directional rotation private", () => {
  const arcs = [], lines = [], dashes = [], ctx = { save() {}, restore() {}, beginPath() {}, stroke() {},
    setLineDash(dash) { dashes.push(dash); }, moveTo(...p) { lines.push(p); }, lineTo(...p) { lines.push(p); },
    arc(...args) { arcs.push(args); } };
  const ship = { side: "a", alive: true, facings: [
    { type: "sensor", heading: .5, width: 1, state: "on", channel: "passive" },
    { type: "sensor", heading: 0, width: 6.2832, state: "on", channel: "passive" },
    { type: "sensor", heading: 1, width: 6.2832, state: "on", channel: "passive" },
    { type: "sensor", heading: 0, width: 6.2832, state: "on", channel: "active" },
    { type: "sensor", heading: 0, width: 1, state: "off" },
    { type: "sensor", heading: 0, width: 6.2832, state: "destroyed" },
    { type: "laser", heading: 0, width: 6.2832, state: "on" },
    { type: "shield", heading: 1, width: .6, state: "off" },
    { type: "shield", heading: 1, width: .6, state: "destroyed" },
  ] };
  drawFacings(ctx, { x: 100, y: 200 }, ship, "a", .3);
  assert.equal(arcs.length, 4); assert.equal(lines.length, 4, "Rings have no arbitrary heading spokes.");
  assert.deepEqual(arcs[0], [100, 200, 44, -1.3, -.30000000000000004]);
  assert.deepEqual(arcs.slice(1, 3), [[100, 200, 44, 0, 2 * Math.PI], [100, 200, 38, 0, 2 * Math.PI]]);
  assert.deepEqual(dashes.slice(0, 3), [[2, 4], [2, 4], []], "Listening and emission differ by stroke, not just colour.");
  assert.equal(arcs[3][2], 14);
  arcs.length = 0; drawFacings(ctx, { x: 100, y: 200 }, ship, "b", 0); assert.equal(arcs.length, 0);
  drawFacings(ctx, { x: 100, y: 200 }, { ...ship, alive: false }, "truth", 0); assert.equal(arcs.length, 0);
  dashes.length = 0;
  drawFacings(ctx, { x: 100, y: 200 }, ship, "a", 0, "legacy-unavailable");
  assert.equal(arcs.length, 3, "Legacy channel claims collapse into coverage, not false passive/active pairs.");
  assert.deepEqual(dashes.slice(0, 2), [[6, 3], [6, 3]]);
  assert.deepEqual(arcs.slice(0, 2).map(arc => arc[2]), [44, 44]);
  arcs.length = 0;
  drawFacings(ctx, { x: 100, y: 200 }, ship, "b", 0, "legacy-unavailable");
  assert.equal(arcs.length, 0, "Legacy rendering keeps the same own-only privacy guard.");
  const dead = combatFacings({ id: "h", alive: true, modules: [{ id: "dead", type: "sensor", hp: 0 }] },
    [{ ownerId: "h", moduleIds: ["dead"], heading: 0, width: 1, active: true }], 0, {}, null, null, []);
  assert.equal(dead.length, 1); assert.equal(dead[0].state, "destroyed");
  const cooling = combatFacings({ id: "h", alive: true, orders: { shield: { mode: "fixed", heading: 1, width: .5 } },
    modules: [{ id: "cooling", type: "shield", hp: 10, lastHit: .9 }] }, [], 1, { shieldCooldown: .4, moduleGroups: true },
    part => part.heading, () => true, []);
  assert.equal(cooling[0].state, "cooling");
  for (const [time, cooling] of [[29.9, true], [30.9, false]]) {
    const facings = combatFacings({ id: "h", alive: true, orders: { shield: { mode: "fixed", heading: 1, width: .5 } },
      modules: [{ id: "shield", type: "shield", hp: 10, shieldCharge: 130, lastHit: .9 }] }, [], time,
      { shieldCooldown: 30, moduleGroups: true }, part => part.heading, () => true, []);
    assert.equal(facings[0].state === "cooling", cooling, "replay uses this engine's configured post-hit delay");
  }
  const depleted = combatFacings({ id: "h", alive: true, orders: { shield: { mode: "fixed", heading: 1, width: .5 } },
    modules: [{ id: "empty", type: "shield", hp: 10, shieldCharge: 0 }] }, [], 1, { moduleGroups: true },
    part => part.heading, () => true, []);
  assert.equal(depleted[0].state, "depleted");
  const unpowered = combatFacings({ id: "h", alive: true, modules: [{ id: "sensor", type: "sensor", hp: 10 }] },
    [{ ownerId: "h", moduleIds: ["sensor"], heading: 0, width: 1, active: true, kind: "targeter" }],
    0, { sensorPower: 0 }, null, null, []);
  assert.equal(unpowered[0].state, "off");
  const duty = combatFacings({ id: "h", alive: true, modules: [{ id: "sensor", type: "sensor", hp: 10 }] },
    ["scout", "targeter"].map(kind => ({ ownerId: "h", moduleIds: ["sensor"], heading: 0,
      width: 2 * Math.PI, active: kind === "scout", kind })), 1.9, { sensorPower: 10 }, null, null, []);
  assert.deepEqual(duty.map(f => [f.channel, f.state]), [["passive", "on"], ["active", "off"]],
    "A scheduled-off targeter must not hide a still-listening scout aperture.");
});

test("coarse combat sampling ignores flashes but retains hardware, flight, layer, cargo and order discontinuities", () => {
  const sampler = createSampler(), w = { time: 0, mode: "tactical", phase: "planning",
    ships: [{ id: "a", alive: true, layer: 0, inventory: [{ id: "m", hp: 10 }],
      flight: { mode: "coast" } }], relics: [{ kind: "buried", bodyId: "site" }] };
  assert.equal(sampler.consider(w).boundary, false);
  for (w.time = .5; w.time < 5; w.time += .5) assert.equal(sampler.consider(w), null);
  assert.equal(sampler.consider(w).boundary, false);
  assert.equal(discontinuityEvent({ type: "combat-fire" }), false);
  assert.equal(discontinuityEvent({ type: "combat-shield" }), false);
  assert.equal(discontinuityEvent({ type: "combat-module-destroyed" }), true);
  for (const change of [
    () => { w.ships[0].inventory[0].hp = 0; },
    () => { w.ships[0].layer = 1; },
    () => { w.ships[0].flight = { mode: "burn" }; },
    () => { w.ships[0].flightProgress = { index: 1, status: "running" }; },
    () => { w.ships[0].flightRevision = 2; },
    () => { w.relics[0] = { kind: "carried", moduleId: "m", carrierId: "a" }; },
    () => { w.ships[0].inventory = []; },
    () => { w.phase = "complete"; },
  ]) {
    w.time += .5; change(); assert.equal(sampler.consider(w).boundary, true);
  }
  assert.equal(sampler.consider(w), null);
  assert.equal(sampler.consider(w, true).boundary, true, "Same-epoch order boundaries are never lost.");
  const legacy = { time: 0, mode: "tactical", phase: "planning", ships: [],
    relic: { kind: "buried", bodyId: "old-site" } }, legacySampler = createSampler();
  legacySampler.consider(legacy); legacy.time = .5; legacy.relic.kind = "carried";
  assert.equal(legacySampler.consider(legacy).boundary, true);
  assert.equal(discontinuityEvent({ type: "relic-acquired" }), true);
  assert.equal(discontinuityEvent({ type: "captain-amendment" }), true);
});

test("combat effects use own receipts and visibility epochs, never opposing hidden geometry", () => {
  const ships = [{ id: "a", side: "a", layer: 0 }, { id: "b", side: "b", layer: 0 }];
  const frame = { time: 1, bodies: [{ id: "a", x: 4, y: 5, layer: 0 }, { id: "b", x: 999, y: 999, layer: 0 }] };
  const fire = combatEffect({ type: "fire", time: .5, actorId: "a", contactId: "b",
    originX: 1, originY: 2, predictedX: 30, predictedY: 40, pulseId: "pulse" }, 100, frame, ships);
  assert.deepEqual([fire.targetX, fire.targetY], [30, 40], "Only the emitter's actual aim solution is rendered.");
  assert.ok(!JSON.stringify(fire).includes("999"));
  const transiting = { ...frame, bodies: [{ ...frame.bodies[0], layer: 1, lastTranslation: { time: 100.8 } }] };
  const beforeTransit = combatEffect({ type: "fire", time: .5, actorId: "a",
    originX: 1, originY: 2, predictedX: 30, predictedY: 40 }, 100, transiting, ships);
  const afterTransit = combatEffect({ type: "fire", time: .9, actorId: "a",
    originX: 1, originY: 2, predictedX: 30, predictedY: 40 }, 100, transiting, ships);
  assert.equal(beforeTransit.layer, 0); assert.equal(afterTransit.layer, 1);
  const shield = combatEffect({ type: "shield", time: .75, actorId: "a", bodyId: "b", sourceId: "a", energy: 1 }, 100, frame, ships);
  assert.equal(shield.side, "b"); assert.equal(shield.visibleAt, 101);
  assert.equal(shield.sourceId, undefined);
  const hidden = { ...fire, time: 100, truthOnly: true };
  const streams = Object.fromEntries(["a", "b", "truth"].map(side => [side, perspectiveEffects([hidden, fire, shield], side, 200)
    .sort((a, b) => (a.visibleAt ?? a.time) - (b.visibleAt ?? b.time))]));
  const index = { effectsVersion: 1, effects: streams };
  assert.deepEqual(effectsAt(index, "a", 100.49999), []);
  assert.deepEqual(effectsAt(index, "a", 100.5).map(e => e.kind), ["shot"]);
  assert.deepEqual(effectsAt(index, "b", 100.99), []);
  assert.deepEqual(effectsAt(index, "b", 101).map(e => e.kind), ["shield"]);
  assert.ok(effectsAt(index, "truth", 100).some(e => e.truthOnly));
  assert.deepEqual(effectsAt(index, "a", 101), [], "The half-second shot flash expires exactly.");
  assert.deepEqual(effectsAt(index, "b", 102), []);
  assert.deepEqual(effectsAt(index, "a", 0), [], "Backward scrubbing removes every later effect.");
  assert.deepEqual(effectsAt({ effectsVersion: 99, effects: streams }, "truth", 101), []);
  assert.deepEqual(effectsAt({ effects: streams }, "truth", 101), [], "Legacy frame effects take their separate path.");
  assert.deepEqual(perspectiveEffects([shield], "truth", 100.9), [], "A receipt beyond the verified prefix is excluded.");
  assert.deepEqual(recentEvents([{ time: 2, type: "combat-fire", side: "b" }, { time: 3, at: 4, type: "damage" }], 3, "a"), []);
});

test("effects discard an unaccepted native suffix rather than revealing it in a later accepted window", () => {
  const collector = createEffectsCollector(), ships = [{ id: "a", side: "a", layer: 0 }];
  const shot = time => ({ type: "fire", actorId: "a", time, originX: 0, originY: 0, predictedX: 10, predictedY: 10 });
  const body = { id: "a", x: 0, y: 0, layer: 0 };
  collector.begin({ events: [shot(2), shot(1)] }, 100);
  assert.deepEqual(collector.accept({ time: 1, bodies: [body] }, ships, 100.5), [], "A future frame cannot supply current geometry.");
  assert.deepEqual(collector.accept({ time: 1, bodies: [body] }, ships, 101).map(e => e.time), [101]);
  assert.deepEqual(collector.accept({ time: 1, bodies: [body] }, ships, 101), [], "An accepted receipt is consumed exactly once.");
  // The system stopped at101 and subsequently changed its orders. The earlier
  // candidate's shot at102 was never accepted, even though the new window passes102.
  collector.clear();
  collector.begin({ events: [shot(3)] }, 100);
  assert.deepEqual(collector.accept({ time: 3, bodies: [body] }, ships, 103).map(e => e.time), [103]);
  collector.clear();
  assert.deepEqual(collector.accept({ time: 4, bodies: [body] }, ships, 104), []);
});

for (const relicCount of [1, 3]) test(`replay contact projection keeps private geometry without command forecasts (${relicCount} relics)`, async t => {
  const Module = require("node:module");
  const { instrumentProjection, privateProjection } = require("../replay-render.cjs");
  const { snapshot } = require("../replay-frames.cjs");
  const { createProfile } = require("../replay-profile.cjs");
  const filename = path.resolve("system-model.js"), source = await fs.readFile(filename, "utf8");
  const gameModule = new Module(filename, module);
  gameModule.filename = filename; gameModule.paths = Module._nodeModulePaths(path.dirname(filename));
  gameModule._compile(instrumentProjection(source), filename);
  const game = gameModule.exports, w = game.create(1573, 12,
    { relicCount, victoryTarget: 1, objectiveVisibility: "public-v1", deploymentBudgetPolicy: "exact-v1", simulatedTimeLimit: 30000 });
  for (const side of ["a", "b"]) game.deploy(w, side, game.observe(w, side).plan);
  const own = w.ships.filter(s => s.side === "a"), ship = own[0];
  w.time = 101; w.engagement = { originTime: 100, shipIds: [ship.id] };
  const contact = { id: "receiver-local", ownerId: ship.id, kind: "track", x: 1, y: 2, vx: 3, vy: 4,
    epoch: .5, deliveredAt: .6, layer: ship.layer, positionSigma: 10 };
  w.intel.a.contacts = [{ ...contact, epoch: 0, x: -999 }];
  w.tacticalFrame = { contacts: [contact] };
  // The fixture edits time by hand; settle v20 contact bubbles at that time as advance would.
  require("../fleet-intelligence.js").settleBubbles(w);
  ship.receivedIntel.contacts[contact.id] = { ...contact, epoch: 100.5, deliveredAt: 100.6,
    observations: 2, velocitySigma: 1 };
  const canonical = hash(w);
  const ordinary = Object.fromEntries(["a", "b"].map(side => [side, game.observe(w, side)]));
  const observerTrack = ordinary.a.contacts.find(c => c.id === contact.id);
  assert.equal(observerTrack?.fireControl?.conditional, true);
  assert.equal(observerTrack?.weaponEvidence?.designationEligible, true);
  t.mock.method(require("../system-intercept.js"), "engagement", () => assert.fail("Replay must not run a command forecast."));
  const rendered = snapshot(game, w, w.tacticalFrame, createProfile());
  const fields = ["id", "kind", "x", "y", "vx", "vy", "layer", "epoch", "deliveredAt", "positionSigma", "ownerId", "sensorSourceId", "stale"];
  const pick = c => Object.fromEntries(fields.filter(k => c[k] !== undefined).map(k => [k, c[k]]));
  for (const side of ["a", "b"]) {
    const observed = ordinary[side], frame = rendered[side];
    assert.deepEqual(frame.contacts.map(pick), observed.contacts.map(pick));
    if (side === "a") {
      const retained = frame.contacts.find(c => c.id === contact.id);
      assert.equal(retained?.ownerId, ship.id);
      assert.ok(!Object.hasOwn(retained, "fireControl") && !Object.hasOwn(retained, "weaponEvidence"));
    } else assert.ok(!frame.contacts.some(c => c.id === contact.id));
    const projected = privateProjection(game, w, side, observed.own, w.tacticalFrame);
    if (relicCount === 1) {
      assert.equal(projected, null, "Single-relic replay uses the observation fallback.");
      continue;
    }
    assert.deepEqual(projected.publicRelicSites, observed.publicRelicSites);
    assert.deepEqual(projected.clock, observed.clock);
    assert.deepEqual(projected.outcome, observed.outcome);
    for (const key of ["fix", "ownCargo", "signalState"]) assert.deepEqual(projected.relic[key], observed.relic[key]);
    assert.deepEqual(projected.relic.anchored.fixes, observed.relic.anchored.fixes);
    assert.deepEqual(projected.relic.mobile.tracks, observed.relic.mobile.tracks);
  }
  assert.equal(hash(w), canonical);
  assert.equal(instrumentProjection("unsupported archived source"), "unsupported archived source");
  assert.equal(privateProjection({ ...game, __replayRead: null }, w, "a", own), null);
});

test("replay heap and wall/stall limits reject invalid trusted configurations", () => {
  for (const field of ["replayHeapMb", "replayConcurrency", "replayMemoryMb", "generationTimeoutMs", "stallTimeoutMs"])
    for (const value of [0, -1, NaN, 1.5]) assert.throws(() => createReplayService({ logDir: ".", [field]: value }), /configuration/);
  assert.throws(() => createReplayService({ logDir: ".", replayMemoryMb: 1 }), /reserve at least/);
});

test("parallel replay progress re-arms on a lower-time segment without counting repeated messages", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1000 });
  let terminated = 0;
  const worker = { terminate() { terminated++; } }, job = { status: { status: "generating" } };
  const guard = monitorGeneration(worker, job, { generationTimeoutMs: 1000, stallTimeoutMs: 100 });
  guard.progress({ segment: 2, time: 600, frames: 40 });
  t.mock.timers.tick(80);
  guard.progress({ segment: 1, time: 300, frames: 20 });
  t.mock.timers.tick(70);
  guard.progress({ segment: 1, time: 301, frames: 21 });
  t.mock.timers.tick(60);
  assert.equal(terminated, 0);
  guard.progress({ segment: 1, time: 301, frames: 21 });
  t.mock.timers.tick(100);
  assert.equal(terminated, 1);
  guard.close();
});

test("replay watchdog re-arms only on progress, retains its absolute cap and never cancels verified work", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1000 });
  let terminated = 0;
  const worker = { terminate() { terminated++; } }, job = { status: { status: "generating" } };
  let guard = monitorGeneration(worker, job, { generationTimeoutMs: 1000, stallTimeoutMs: 100 });
  guard.progress({ time: 0, frames: 1 });
  t.mock.timers.tick(80); guard.progress({ time: 0, frames: 1 });
  t.mock.timers.tick(20);
  assert.equal(terminated, 1, "A heartbeat cannot hide a reconstruction stall.");
  assert.match(job.status.error, /no sampled or accepted progress/);
  guard.close();
  job.status = { status: "generating" };
  guard = monitorGeneration(worker, job, { generationTimeoutMs: 1000, stallTimeoutMs: 100 });
  t.mock.timers.tick(80); guard.progress({ time: 5, frames: 2 });
  t.mock.timers.tick(80); assert.equal(job.status.status, "generating");
  t.mock.timers.tick(40); assert.equal(job.status.status, "error");
  guard.close();
  job.status = { status: "generating" };
  guard = monitorGeneration(worker, job, { generationTimeoutMs: 1000, stallTimeoutMs: 10000 });
  t.mock.timers.tick(900); guard.progress({ time: 100, frames: 20 });
  t.mock.timers.tick(100); assert.match(job.status.error, /configured.*limit/);
  guard.close();
  job.status = { status: "ready" };
  guard = monitorGeneration(worker, job, { generationTimeoutMs: 1000, stallTimeoutMs: 100 });
  const before = terminated; t.mock.timers.tick(1000);
  assert.equal(terminated, before); assert.equal(job.status.status, "ready");
  guard.close();
});

test("replay event names cover the system and generated combat schema, with readable unknown fallback", async () => {
  const model = await fs.readFile(path.resolve("system-model.js"), "utf8");
  const combat = await fs.readFile(path.resolve("combat-model.js"), "utf8");
  const types = [...model.matchAll(/record\(w, "([^"]+)"/g)].map(m => m[1]);
  types.push(...[...combat.matchAll(/\bevent\("([^"]+)"/g)].map(m => `combat-${m[1]}`),
    "flight-mode-change", "flight-leg-complete", "strategic-resumed");
  for (const type of new Set(types)) assert.ok(eventNames[type], `Missing readable mapping: ${type}`);
  assert.equal(eventName("fleets-arrived"), "Fleets arrived");
  assert.equal(eventName("unfamiliar_new-event"), "Unfamiliar New Event");
  assert.equal(eventName("constructor"), "Constructor");
  assert.equal(eventName(null), "Event");
  assert.equal(new Set(["relic-extracted", "combat-damage", "relic-captured", "translation", "tactical-interrupt", "fleets-arrived"].map(eventKind)).size, 6);
});

test("replay ticks exclude every future event, including after seeking backwards and with dense events", () => {
  const events = [{ time: 0, type: "fleets-arrived" }, { time: 20, type: "relic-captured" },
    { time: 20.01, type: "combat-damage" }, { time: 60, type: "relic-extracted" }, { time: NaN, type: "unknown" }];
  for (const time of [0, 20, 60, 19.999999, 0]) {
    const ticks = eventTicks(events, time, 60);
    assert.ok(ticks.every(t => t.time <= time && t.events.every(e => e.time <= time)));
    assert.deepEqual(ticks.flatMap(t => t.events), pastEvents(events, time));
  }
  assert.equal(eventTicks(events, 20, 60).flatMap(t => t.events).length, 2);
  assert.equal(eventTicks(events, 60, 60, 20).flatMap(t => t.events).length, 3);
  assert.equal(reachedEvent(events, 60, 60, -1).time, 20.01);
  assert.equal(reachedEvent(events, 20, 20.01, 1).time, 20.01);
  assert.equal(reachedEvent(events, 20.01, 20.01, 1), undefined);
});

test("post-match outcome distinguishes a victory, draw and unfinished archive and accepts optional tallies", () => {
  const complete = { completed: true, winner: "a", duration: 1234, finalScore: { a: 2, b: 1 } };
  assert.equal(outcomeData(complete).result, "Side A won");
  assert.deepEqual(outcomeData(complete).rows.map(r => r.value), ["Extraction target reached", "1234.0 s", "A 2 · B 1"]);
  assert.equal(outcomeData({ ...complete, winner: "draw" }).result, "Draw");
  assert.equal(outcomeData({ ...complete, completed: false }).result, "Unfinished");
  const defect = outcomeData({ ...complete, terminalReason: "defect_reported" });
  assert.equal(defect.result, "Unfinished");
  assert.equal(defect.completed, false);
  assert.equal(defect.rows[0].value, "Game defect reported · unfinished");
  assert.equal(outcomeData({ ...complete, completed: false }).rows[0].value, "Archive ends before a result");
  assert.equal(outcomeData({ ...complete, completed: undefined }).result, "Unfinished");
  const outcome = { reason: "time-limit", winner: "b", score: { a: 1, b: 2 }, materielDestroyed: { a: 4, b: 3 } };
  const timed = outcomeData({ ...complete, outcome });
  assert.equal(timed.result, "Side B won");
  assert.deepEqual(timed.rows.map(r => r.value), ["Time limit reached", "1234.0 s", "A 1 · B 2", "A 4 · B 3"]);
  assert.equal(outcomeData({ ...complete, outcome: { materielDestroyed: { a: Infinity, b: "3" } } }).rows.length, 3);
  assert.equal(outcomeData({ ...complete, outcome: { materielDestroyed: { a: 0 } } }).rows.at(-1).value, "A 0 · B —");
  assert.equal(outcomeData({ ...complete, completed: false, outcome }).rows.length, 3);
});

test("result collapse and forensic preferences persist independently and tolerate unavailable storage", () => {
  const data = new Map(), storage = { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) };
  const initial = preferences(storage);
  assert.equal(initial.collapsed, true); assert.equal(initial.forensic, false);
  initial.setCollapsed(true);
  assert.equal(preferences(storage).collapsed, true); assert.equal(preferences(storage).forensic, false);
  initial.setForensic(true); initial.setCollapsed(false);
  assert.equal(preferences(storage).collapsed, false); assert.equal(preferences(storage).forensic, true);
  const blocked = preferences({ getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } });
  assert.equal(blocked.forensic, false);
  assert.equal(blocked.collapsed, true);
  blocked.setCollapsed(true); assert.equal(blocked.collapsed, true);
});

test("reduced motion disables positional interpolation without changing the replay epoch or data", () => {
  const before = { time: 0, ships: [{ id: "a", x: 0, y: 0, inventory: [] }], bodies: [], events: [] };
  const after = { ...before, time: 10, ships: [{ ...before.ships[0], x: 100 }] };
  assert.equal(interpolate(before, after, 5).ships[0].x, 50);
  const reduced = interpolate(before, after, 5, true);
  assert.equal(reduced.ships[0].x, 0); assert.equal(reduced.time, 0); assert.equal(reduced.approximate, false);
});

test("old fixed-planning replay labels use complete accepted decision chronology or report unavailable", () => {
  const { replayTurn } = require("../replays.js");
  const index = { decisionCadence: "fixed-planning", duration: 930, turn: 2, decisions: [0, 600],
    capture: { mode: "live", complete: true, gaps: [] } };
  assert.equal(replayTurn(index, { time: 598, turn: 7 }), 0);
  assert.equal(replayTurn(index, { time: 600, turn: 1 }), 1);
  assert.equal(replayTurn(index, { time: 930, turn: 2 }), 2);
  assert.equal(replayTurn({ ...index, decisions: [600] }, { time: 598, turn: 7 }), null);
  assert.equal(replayTurn({ ...index, continuation: { turn: 23 }, turn: 25 }, { time: 600, turn: 27 }), 24);
  assert.equal(replayTurn({ ...index, capture: { mode: "live", complete: false } }, { time: 598, turn: 7 }), null);
  assert.equal(replayTurn({ ...index, capture: { mode: "live", complete: false } }, { time: 598, turn: 0, acceptedTurn: 0 }), 0);
  assert.equal(replayTurn({ ...index, decisionCadence: "standard" }, { time: 598, turn: 7 }), 7);
});

test("fractional terminal seek snaps range rounding only, without advancing earlier epochs", () => {
  const duration = 10136.96715325553;
  assert.equal(seekTime(10136.9671532555, duration), duration);
  assert.equal(seekTime(duration, duration), duration);
  assert.equal(seekTime(duration + 1, duration), duration);
  for (const value of [0, -1, duration - 30, duration - 1e-7, 600 - 1e-11])
    assert.equal(seekTime(value, duration), Math.max(0, value));
});
test("replay public facts and terminal ranking come only from the current actual frame", () => {
  const site = { bodyId: "planet2", initialEpoch: 0, knowledge: "public-starting-site" };
  const frame = { time: 0, phase: "planning", bodies: [{ id: "planet2" }], publicRelicSites: [site] };
  assert.deepEqual(publicSites(frame), [site]);
  assert.deepEqual(publicSites({ ...frame, publicRelicSites: undefined }), []);
  assert.deepEqual(publicSites({ ...frame, publicRelicSites: [{ ...site, initialEpoch: 600 }] }), []);
  const outcome = { time: 30000, winner: "a", reason: "simulated-time-limit", materialScore: { a: 12, b: 4 } };
  assert.equal(terminalLabel({ ...frame, outcome }), "");
  assert.equal(terminalLabel(frame, "b"), "", "Legacy metadata is not an early result.");
  assert.match(terminalLabel({ ...frame, phase: "complete", time: 30000 }, "b"), /Side B won/,
    "Older terminal frames without an outcome retain their already-reached result label.");
  assert.equal(terminalLabel({ ...frame, phase: "complete", outcome }), "", "Future terminal payload cannot authorize disclosure.");
  assert.match(terminalLabel({ ...frame, phase: "complete", time: 30000, outcome }), /Side A won.*TIME LIMIT.*material A:B 12:4.*warheads 0/);
  assert.match(terminalLabel({ ...frame, phase: "complete", time: 30000,
    outcome: { ...outcome, winner: "draw", materialScore: { a: 4, b: 4 } } }), /draw.*material A:B 4:4/);
  const before = { ...frame, ships: [], score: { a: 0, b: 0 } };
  const after = { ...before, time: 30000, phase: "complete", outcome, publicRelicSites: [] };
  const between = interpolate(before, after, 29999);
  assert.equal(terminalLabel(between), ""); assert.deepEqual(publicSites(between), [site]);
  assert.equal(nextEvent([{ time: 30000, type: "simulated-time-limit" }], 600).time, 30000);
  const field = { ...outcome, reason: "holds-the-field", message: "The opposing fleet has no operational drives." };
  assert.equal(terminalLabel({ ...frame, outcome: field }), "");
  assert.match(terminalLabel({ ...frame, phase: "complete", time: 30000, outcome: field }), /opposing fleet has no operational drives/);
  assert.ok(outcomeData({ completed: true, outcome: field }).rows.some(row => row.label === "Explanation" && row.value === field.message));
});

test("schema 6/7 retained format 15/16 captures stay source-bound, digest-checked, read-only and channel-labelled", async t => {
  const crypto = require("node:crypto"), zlib = require("node:zlib");
  const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
  const id = "00000000-0000-4000-8000-000000000015";
  for (const format of [15, 16]) await t.test(`format${format}`, async t => {
    const dir = path.resolve(".test-work", `replay-legacy-${process.pid}-${format}`);
    const service = createReplayService({ logDir: dir, isLive: () => true });
    t.after(async () => { service.close(); await fs.rm(dir, { recursive: true, force: true }); });
    const saved = { id, kind: "system-match", schemaVersion: format === 15 ? 6 : 7, phase: "complete", time: 100,
      buildId: "1".repeat(40), boundary: { latest: { revision: 3 } } };
    const revision = `${id}:3`, key = sha(`${format}\0${revision}\0${saved.buildId}\0${revision}`);
    const root = path.join(dir, "replays", id), cache = path.join(root, key);
    const archive = path.join(dir, "matches", id + ".json"), filename = path.join(cache, "index.json");
    const bytes = zlib.gzipSync("[]"), digest = sha(bytes);
    const index = { format, id, cacheKey: key, sourceHash: saved.buildId, stateHash: revision,
      boundaryRevision: 3, duration: 100, completed: true, winner: "a",
      capture: { mode: "live", version: 2, complete: true, gaps: [] },
      chunks: [{ start: 0, end: 100, sha256: { a: digest, b: digest, truth: digest } }] };
    await fs.mkdir(path.dirname(archive), { recursive: true }); await fs.mkdir(cache, { recursive: true });
    const savedBytes = JSON.stringify(saved), indexBytes = JSON.stringify(index);
    await fs.writeFile(archive, savedBytes); await fs.writeFile(filename, indexBytes);
    for (const side of ["a", "b", "truth"]) await fs.writeFile(path.join(cache, `${side}-0.json.gz`), bytes);
    for (const result of [await service.status(id), await service.generate(id)]) {
      assert.equal(result.status, "ready"); assert.equal(result.cacheKey, key); assert.equal(result.index.format, format);
      assert.equal(result.index.sensorChannels, "legacy-unavailable");
      assert.equal(result.index.completed, true); assert.equal(result.index.winner, "a");
      assert.equal(result.index.capture.complete, true); assert.deepEqual(result.index.capture.gaps, []);
    }
    assert.equal((await service.list()).matches[0].ready, true);
    for (const side of ["a", "b", "truth"]) assert.deepEqual(await service.chunk(id, side, 0), bytes);
    assert.equal(await fs.readFile(archive, "utf8"), savedBytes);
    assert.equal(await fs.readFile(filename, "utf8"), indexBytes);
    assert.deepEqual(await fs.readdir(root), [key], "No regenerated/rekeyed cache is written.");
    await fs.writeFile(path.join(cache, "truth-0.json.gz"), "corrupt");
    await assert.rejects(service.chunk(id, "truth", 0), /integrity/);
    await fs.writeFile(path.join(cache, "truth-0.json.gz"), bytes);
    for (const changed of [{ sourceHash: "2".repeat(40) }, { stateHash: `${id}:2` }, { boundaryRevision: 4 }]) {
      await fs.writeFile(filename, JSON.stringify({ ...index, ...changed }));
      assert.equal((await service.status(id)).status, "missing");
      assert.equal((await service.generate(id)).status, "gap", "An unbound cache cannot trigger reconstruction.");
    }
    await fs.writeFile(filename, JSON.stringify({ ...index, chunks: [{ sha256: { a: digest } }] }));
    await assert.rejects(service.status(id), /integrity metadata/);
    await fs.writeFile(filename, JSON.stringify({ ...index, format: 14 }));
    await assert.rejects(service.status(id), /cache index is invalid/);
    await fs.writeFile(filename, indexBytes);
    saved.phase = "planning";
    await fs.writeFile(archive, JSON.stringify(saved));
    for (const call of [() => service.status(id), () => service.generate(id), () => service.chunk(id, "truth", 0)])
      await assert.rejects(call(), error => error.status === 403);
    assert.equal((await service.status(id, { operator: true })).status, "ready");
    const privateList = (await service.list(true)).matches[0];
    assert.equal(privateList.ready, false); assert.equal(privateList.duration, null);
    saved.phase = "complete"; saved.time = 200; saved.boundary.latest.revision = 4;
    await fs.writeFile(archive, JSON.stringify(saved));
    const prefix = await service.status(id);
    assert.equal(prefix.index.completed, false); assert.equal(prefix.index.winner, null);
    assert.deepEqual(prefix.index.capture.gaps, [{ code: "LIVE_CAPTURE_INCOMPLETE", from: 100, to: 200,
      acceptedBoundaryRevision: 4 }]);
    const currentRevision = `${id}:4`, currentKey = require("../replay-cache.cjs").ordinaryKey(currentRevision, saved.buildId, currentRevision);
    const currentCache = path.join(root, currentKey);
    await fs.mkdir(currentCache);
    await fs.writeFile(path.join(currentCache, "index.json"), JSON.stringify({ ...index, format: FORMAT,
      cacheKey: currentKey, stateHash: currentRevision, boundaryRevision: 4, duration: 200 }));
    const current = await service.status(id);
    assert.equal(current.cacheKey, currentKey); assert.equal(current.index.sensorChannels, undefined);
  });
});

test("replay catalog diagnoses corrupt archives, metadata and cache IO without exposing contents", async () => {
  const dir = path.resolve(".test-work", `replay-diagnostics-${process.pid}`);
  const service = createReplayService({ logDir: dir });
  const id = "00000000-0000-4000-8000-000000000010";
  const corruptId = "00000000-0000-4000-8000-000000000011";
  const otherId = "00000000-0000-4000-8000-000000000012";
  const unsupportedId = "00000000-0000-4000-8000-000000000013";
  const inaccessibleId = "00000000-0000-4000-8000-000000000014";
  const marker = "PRIVATE-AUTH-MUST-NOT-APPEAR";
  try {
    assert.deepEqual((await service.list()).matches, []);
    await fs.mkdir(path.join(dir, "matches"), { recursive: true });
    const saved = { id, kind: "system-match", schemaVersion: 4, phase: "complete",
      buildId: "1".repeat(64), stateHash: "2".repeat(64) };
    await fs.writeFile(path.join(dir, "matches", id + ".json"), JSON.stringify(saved));
    await fs.writeFile(path.join(dir, "matches", corruptId + ".json"), `{"auth":"${marker}" trailing`);
    await fs.writeFile(path.join(dir, "matches", otherId + ".json"), JSON.stringify({ kind: "scenario-match" }));
    await fs.writeFile(path.join(dir, "matches", unsupportedId + ".json"), JSON.stringify({ ...saved, id: unsupportedId, schemaVersion: 99 }));
    await fs.mkdir(path.join(dir, "matches", inaccessibleId + ".json"));
    const list = await service.list();
    assert.deepEqual(list.matches.map(s => s.id), [id]);
    assert.deepEqual(list.diagnostics.map(d => d.id).sort(), [corruptId, unsupportedId, inaccessibleId].sort());
    assert.equal(list.diagnostics.find(d => d.id === corruptId).status, 422);
    assert.equal(list.diagnostics.find(d => d.id === inaccessibleId).status, 500);
    assert.ok(!JSON.stringify(list).includes(marker));
    await assert.rejects(service.status(corruptId), error => error.status === 422 && !error.message.includes(marker));
    const metadataPath = path.join(dir, "replays", "catalog", id + ".json");
    const metadata = await fs.readFile(metadataPath);
    const cacheDir = path.join(dir, "replays", id, list.matches[0].cacheKey);
    const indexPath = path.join(cacheDir, "index.json");
    await fs.mkdir(cacheDir, { recursive: true });
    assert.equal((await service.status(id)).status, "missing");
    await fs.writeFile(metadataPath, `{"auth":"${marker}" trailing`);
    let diagnostic = (await service.list()).diagnostics.find(d => d.id === id);
    assert.match(diagnostic.error, /catalog metadata.*invalid JSON/);
    assert.ok(!diagnostic.error.includes(marker));
    await fs.writeFile(metadataPath, "{}");
    assert.match((await service.list()).diagnostics.find(d => d.id === id).error, /catalog metadata is invalid/);
    await fs.rm(metadataPath);
    await fs.mkdir(metadataPath);
    diagnostic = (await service.list()).diagnostics.find(d => d.id === id);
    assert.match(diagnostic.error, /Unable to read replay catalog metadata/);
    await fs.rm(metadataPath, { recursive: true });
    await fs.writeFile(metadataPath, metadata);
    await fs.writeFile(indexPath, `{"auth":"${marker}" trailing`);
    diagnostic = (await service.list()).diagnostics.find(d => d.id === id);
    assert.match(diagnostic.error, /cache index.*invalid JSON/);
    for (const operation of [() => service.status(id), () => service.chunk(id, "truth", 0)])
      await assert.rejects(operation(), error => error.status === 500 && !error.message.includes(marker));
    await fs.writeFile(indexPath, "{}");
    await assert.rejects(service.status(id), /Replay cache index is invalid/);
    await fs.rm(indexPath);
    await fs.mkdir(indexPath);
    await assert.rejects(service.status(id), /Unable to read replay cache index/);
    diagnostic = (await service.list()).diagnostics.find(d => d.id === id);
    assert.match(diagnostic.error, /Unable to read replay cache index/);
    await fs.rm(path.join(dir, "matches"), { recursive: true });
    await fs.writeFile(path.join(dir, "matches"), marker);
    await assert.rejects(service.list(), error => error.status === 500 && error.message === "Unable to list replay archives.");
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("replay interpolation retains epoch inventory and refuses discontinuities", () => {
  const s = { id: "a-1", x: 0, y: 0, layer: 0, alive: true, inventory: [{ id: "m1", hp: 10, cargo: false }] };
  const a = { time: 0, ships: [s], bodies: [], score: { a: 0, b: 0 } };
  const b = { time: 10, ships: [{ ...s, x: 100 }], bodies: [], score: { a: 0, b: 1 } };
  assert.equal(interpolate(a, b, 5).ships[0].x, 50);
  assert.deepEqual(interpolate(a, b, 5).score, a.score);
  assert.equal(interpolate(a, { ...b, boundary: true }, 5).ships[0].x, 0);
  for (const change of [{ layer: 1 }, { alive: false }, { inventory: [] },
    { inventory: [{ id: "m2", hp: 10 }] }, { inventory: [{ id: "m1", hp: 8 }] },
    { inventory: [{ id: "m1", hp: 10, cargo: true }] }]) {
    assert.equal(interpolate(a, { ...b, ships: [{ ...b.ships[0], ...change }] }, 5).ships[0].x, 0);
  }
  assert.equal(nextEvent([{ time: 4, type: "relic-acquired" }, { time: 9, type: "ship-merged" }], 4).time, 9);
  const sequence = { flight: { mode: "sequence", legs: [{ mode: "burn", heading: 1 }, { mode: "coast" }] },
    flightProgress: { index: 0, status: "running" } };
  const unchanged = JSON.stringify(sequence);
  assert.equal(activeIntent(sequence).mode, "burn");
  assert.equal(JSON.stringify(sequence), unchanged);
  assert.equal(activeIntent({ ...sequence, flightProgress: { index: 1, status: "running" } }).mode, "coast");
  assert.equal(activeIntent({ ...sequence, flightProgress: { status: "failed" } }).mode, "coast");
  assert.equal(cargoCarrier([{ id: "old", inventory: [{ id: "slot", cargo: true }] }], "slot").id, "old");
  assert.equal(cargoCarrier([{ id: "old", inventory: [] }, { id: "new", inventory: [{ id: "slot", cargo: true }] }], "slot").id, "new");
  assert.equal(cargoCarrier([{ id: "new", inventory: [{ id: "slot", cargo: false }] }], "slot"), undefined);
});

test("local replay API opens unfinished archives without permission while verifying source and sanitized cache", async () => {
  const dir = path.resolve(".test-work", `replay-api-${process.pid}`);
  await fs.mkdir(dir, { recursive: true });
  // Physics reconstruction of a legacy journal archive is developer-only.
  const server = createGameServer({ logDir: dir, devFlags: { replay: true } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const html = await (await fetch(origin + "/replays.html")).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const { ASSETS, digest } = require("../game-server.cjs"), buildDir = path.join(dir, "builds", build.id);
    const files = Object.fromEntries(await Promise.all(ASSETS.map(async name =>
      [name, await fs.readFile(path.join(__dirname, "..", name), "utf8")])));
    assert.equal(digest(files), build.id);
    await fs.mkdir(buildDir, { recursive: true });
    for (const [name, source] of Object.entries(files)) await fs.writeFile(path.join(buildDir, name), source);
    await fs.writeFile(path.join(buildDir, "manifest.json"), JSON.stringify({ id: build.id, files: ASSETS }));
    assert.match(html, /\/build\/[a-f0-9]{64}\/replays.js/);
    const headers = { Origin: origin };
    const req = (route, method = "GET", extra = {}) => fetch(origin + "/api/replays" + route, { method, headers: { ...headers, ...extra } });
    assert.equal((await fetch(origin + "/api/replays")).status, 200);
    assert.equal((await req("", "GET", { "X-Cbeams-Token": "stale-page-token" })).status, 200);
    assert.equal((await req("", "GET", { Origin: "https://example.com" })).status, 403);
    const foreignHostStatus = await new Promise(resolve => require("node:http").get(origin + "/api/replays",
      { headers: { ...headers, Host: "example.com" } }, response => { response.resume(); resolve(response.statusCode); }));
    assert.equal(foreignHostStatus, 403);
    assert.equal((await req("/..%2F..%2Fcredential")).status, 404);
    const game = require(path.join(dir, "builds", build.id, "system-model.js"));
    const objectiveOptions = { objectiveVisibility: "public-v1", deploymentBudgetPolicy: "exact-v1" };
    const world = game.create(1573, 12, objectiveOptions);
    const planA = game.observe(world, "a").plan, planB = game.observe(world, "b").plan;
    game.deploy(world, "a", planA); game.deploy(world, "b", planB);
    const { continueUnchanged } = require("./helpers/ship-orders.cjs");
    const command = continueUnchanged(game.observe(world, "b"), { duration: 60, groups: [] });
    const aCommand = continueUnchanged(game.observe(world, "a"), { duration: 60,
      groups: [{ shipIds: [world.ships.find(s => s.side === "a").id],
        flight: { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: .1, duration: 10 }, { mode: "coast" }] } }] });
    game.applyCommands(world, "a", aCommand); game.applyCommands(world, "b", command); await game.advance(world, 60);
    const id = "00000000-0000-4000-8000-000000000001";
    const saved = { id, kind: "system-match", schemaVersion: 4, buildId: build.id, seed: 1573, relicSeed: 12,
      phase: "planning", turn: world.turn, mode: world.mode, createdAt: new Date().toISOString(),
      auth: { a: "NEVER-CLIENT-A", b: "NEVER-CLIENT-B" }, stateHash: hash(world), objectiveOptions,
      history: [{ side: "a", phase: "deployment", plan: planA }, { side: "b", phase: "deployment", plan: planB },
        { side: "a", phase: "orders", command: aCommand }, { side: "b", phase: "orders", command }] };
    await fs.mkdir(path.join(dir, "matches"), { recursive: true });
    const filename = path.join(dir, "matches", id + ".json");
    await fs.writeFile(filename, JSON.stringify(saved));
    const sha = bytes => require("node:crypto").createHash("sha256").update(bytes).digest("hex");
    const oldKey = sha(`${FORMAT - 1}\0${sha(await fs.readFile(filename))}\0${saved.buildId}\0${saved.stateHash}`);
    const oldDir = path.join(dir, "replays", id, oldKey);
    await fs.mkdir(oldDir, { recursive: true });
    await fs.writeFile(path.join(oldDir, "index.json"), JSON.stringify({ format: FORMAT - 1, id, cacheKey: oldKey,
      verified: true, chunks: [], completed: false }));
    assert.deepEqual((await (await req("")).json()).matches, []);
    const list = await (await req("?unfinished=1")).json();
    assert.equal(list.matches[0].status, "unfinished");
    assert.equal(list.matches[0].winner, null);
    assert.ok(!JSON.stringify(list).includes("NEVER-CLIENT"));
    const uncached = await (await req(`/${id}`)).json();
    assert.equal(uncached.status, "missing");
    assert.notEqual(uncached.cacheKey, oldKey, "the effects-stream format must not reuse previous-format indexes or chunks");
    assert.equal((await req(`/${id}/chunks/truth/0`)).status, 404);
    const concurrentId = "00000000-0000-4000-8000-000000000002";
    await fs.writeFile(path.join(dir, "matches", concurrentId + ".json"), JSON.stringify({ ...saved, id: concurrentId }));
    const mkdir = fs.mkdir;
    let release, entered;
    const blocked = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    fs.mkdir = async function (filename, ...args) {
      if (String(filename).startsWith(path.join(dir, "replays", id) + path.sep)) {
        entered();
        await gate;
      }
      return mkdir.call(this, filename, ...args);
    };
    let initial;
    try {
      initial = req(`/${id}/generate`, "POST");
      await blocked;
      assert.equal((await req(`/${concurrentId}/generate`, "POST")).status, 429);
      const shared = await req(`/${id}/generate`, "POST");
      assert.equal(shared.status, 202);
      assert.equal((await shared.json()).status, "generating");
    } finally {
      fs.mkdir = mkdir;
      release();
      if (initial) assert.equal((await initial).status, 202);
    }
    async function ready(route) {
      for (let n = 0; n < 600; n++) {
        const result = await (await req(route)).json();
        if (result.status === "error") return result;
        if (result.status === "ready") return result;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error("Generation did not finish.");
    }
    const result = await ready(`/${id}`);
    assert.equal(result.status, "ready", result.error);
    assert.equal(result.index.verified, false);
    assert.deepEqual(result.index.verification, { status: "not-run", warnings: [] });
    assert.equal(result.index.completed, false);
    assert.equal(result.index.outcome, null);
    assert.equal(result.index.stateHash, saved.stateHash);
    const chunk = await (await req(`/${id}/chunks/a/0`)).json();
    for (const side of ["a", "b", "truth"]) {
      const frames = side === "a" ? chunk : await (await req(`/${id}/chunks/${side}/0`)).json();
      assert.deepEqual(frames[0].publicRelicSites, game.publicRelicSites(world),
        "Ordinary exact-budget games retain only their published static starting sites in every replay perspective.");
    }
    assert.equal((await req(`/${id}/chunks/truth/0`)).status, 200);
    assert.equal((await req(`/${id}/cancel`, "POST")).status, 200);
    assert.ok(chunk.every((f, n) => !n || f.time >= chunk[n - 1].time));
    assert.ok(chunk.every(f => f.time <= result.index.duration));
    assert.ok(chunk.some(f => f.time === 10 && f.boundary && f.ships.some(s => s.flightProgress?.index === 1)));
    assert.ok(result.index.events.a.some(e => e.type === "flight-leg-complete" && e.time === 10));
    assert.ok(result.index.events.b.every(e => e.side !== "a"));
    assert.ok(chunk.every(f => f.ships.every(s => s.side === "a")));
    assert.ok(chunk.every(f => f.ships.every(s => s.carryingRelic === s.inventory.some(m => m.cargo))),
      "Own cargo flags are derived from physical module occupancy, not a stale carrier alias.");
    assert.ok(chunk.every(f => !f.relics));
    assert.ok(chunk.every(f => f.events.every(e => !e.truthOnly && (!e.side || e.side === "a") && e.time <= f.time)));
    const serialized = JSON.stringify([result, chunk]);
    assert.ok(!serialized.includes("NEVER-CLIENT"));
    assert.ok(!serialized.includes("relicSeed"));
    assert.ok(!serialized.includes("pendingReports"));
    assert.equal((await (await req(`/${id}/generate`, "POST")).json()).cached, true);
    const indexPath = path.join(dir, "replays", id, result.cacheKey, "index.json");
    const indexBytes = await fs.readFile(indexPath);
    await fs.writeFile(indexPath, '{"auth":"NEVER-CLIENT-A" invalid');
    for (const [route, method] of [[`/${id}`, "GET"], [`/${id}/generate`, "POST"],
      [`/${id}/chunks/a/0`, "GET"]]) {
      const response = await req(route, method);
      assert.equal(response.status, 500);
      assert.ok(!JSON.stringify(await response.json()).includes("NEVER-CLIENT"));
    }
    await fs.writeFile(indexPath, indexBytes);
    const archiveBytes = await fs.readFile(filename);
    const Defect = require("../game-defect.cjs");
    await Defect.publish({ matchId: id, side: "a", report: { summary: "PRIVATE DEFECT TEXT" } }, { logDir: dir });
    const stopped = await (await req(`/${id}`)).json();
    assert.equal(stopped.index.terminalReason, "defect_reported");
    assert.equal(stopped.index.completed, false);
    assert.equal(stopped.index.winner, null);
    assert.equal(stopped.index.outcome, null);
    assert.equal((await (await req(`/${id}/generate`, "POST")).json()).index.terminalReason, "defect_reported");
    const stoppedList = await (await req("?unfinished=1")).json();
    assert.equal(stoppedList.matches.find(match => match.id === id).terminalReason, "defect_reported");
    assert.equal(stoppedList.matches.find(match => match.id === id).status, "unfinished");
    assert.doesNotMatch(JSON.stringify({ stopped, stoppedList }), /PRIVATE DEFECT TEXT/);
    assert.deepEqual(await fs.readFile(filename), archiveBytes, "Stop labels never edit a pinned archive.");
    assert.deepEqual(await fs.readFile(indexPath), indexBytes, "Stop labels are a live metadata projection, not replay cache edits.");
    fs.mkdir = async function (filename, ...args) {
      if (String(filename).startsWith(path.join(dir, "replays", concurrentId) + path.sep))
        throw Object.assign(new Error("NEVER-CLIENT-A"), { code: "EACCES" });
      return mkdir.call(this, filename, ...args);
    };
    try {
      const response = await req(`/${concurrentId}/generate`, "POST");
      assert.equal(response.status, 500);
      assert.equal((await response.json()).error, "Unable to start replay generation.");
    } finally { fs.mkdir = mkdir; }
    assert.equal((await req(`/${concurrentId}/generate`, "POST")).status, 202);
    assert.equal((await ready(`/${concurrentId}`)).status, "ready");
    saved.stateHash = "0".repeat(64);
    await fs.writeFile(filename, JSON.stringify(saved));
    const invalidated = await (await req(`/${id}`)).json();
    assert.equal(invalidated.status, "missing");
    assert.notEqual(invalidated.cacheKey, result.cacheKey);
    await req(`/${id}/generate`, "POST");
    const mismatched = await ready(`/${id}`);
    assert.equal(mismatched.status, "ready");
    assert.deepEqual(mismatched.index.verification, { status: "not-run", warnings: [] },
      "Display never automatically runs whole-timeline terminal-state verification.");
    assert.equal((await req(`/${id}/chunks/truth/0`)).status, 200);
    // Captured frames display without source checks; physics reconstruction still verifies the source.
    await fs.rm(path.join(dir, "replays", id), { recursive: true, force: true });
    await fs.appendFile(path.join(dir, "builds", build.id, "system-model.js"), "\n// tampered");
    assert.equal((await req(`/${id}/generate`, "POST")).status, 422);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
