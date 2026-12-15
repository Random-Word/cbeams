"use strict";
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js");
const P = require("../captain-strategies.cjs"), B = require("../system-battle.js");
const Orders = require("../captain-orders.js");

function world(modules = { drive: 2, capture: 1, sensor: 1, laser: 1 }) {
  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.speed = 0;
    plan.ships[0].modules = { ...modules };
    plan.ships[0].systems.laser.enabled = false;
    S.deploy(w, side, plan);
  }
  w.nextSense = 1e9;
  return w;
}
function runtime(options) { return Object.assign(C.createRuntime(options), { turn: 0 }); }
test("captain observations share immutable public gateway geometry without caching mutable rules", () => {
  const w = world(), ship = w.ships[0], first = C.observation(w, S, ship);
  const before = JSON.stringify(first.public);
  const scoped = C.observation(w, S, ship, null, { scoped: true });
  assert.equal(scoped.public.gateways, first.public.gateways);
  assert.throws(() => { scoped.public.gateways[0].anchor.x = 999; }, TypeError);
  assert.throws(() => { scoped.public.gateways.pop(); }, TypeError);
  w.rules = { ...w.rules, timeLimit: 12345 };
  const next = C.observation(w, S, ship);
  assert.equal(next.public.rules.simulatedTimeLimit, 12345);
  assert.equal(JSON.stringify(first.public), before);
  assert.equal(next.public.gateways, first.public.gateways);
});
test("captain publications detach mutable hull/contact state and retain copy-on-write trace epochs", async () => {
  const w = world(), ship = w.ships[0], r = runtime();
  replaceDeliveredContacts(w, "a", [{ id: "local", ownerId: ship.id, kind: "track", epoch: 0, x: 100, y: 100, vx: 0, vy: 0,
    covariance: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] }]);
  const view = C.observation(w, S, ship);
  assert.throws(() => { view.contacts[0].covariance[0][0] = 99; }, TypeError);
  view.own.inventory[0].hp = 0;
  assert.equal(w.intel.a.contacts[0].covariance[0][0], 1);
  assert.ok(ship.inventory[0].hp > 0);
  C.assign(ship, { ...C.standingOrders(), reviewSeconds: 5,
    responses: [{ id: "damage-only", when: "damage", minHpLoss: 1, description: "Retain sensor duty",
      orders: { systems: { sensor: { enabled: true } } } }], authority: { flightModes: [], systems: ["sensor"] } });
  await C.review(w, S, r);
  w.time = 5; await C.review(w, S, r);
  const first = C.observation(w, S, ship).own.captainTrace, before = JSON.stringify(first);
  assert.equal(first, ship.captain.trace, "publish the immutable stored trace without a shadow copy");
  assert.equal(C.observation(w, S, ship).own.captainTrace, first);
  ship.inventory[0].hp = 0;
  w.time = 10; await C.review(w, S, r);
  const next = C.observation(w, S, ship).own.captainTrace;
  assert.notEqual(next, first);
  assert.equal(JSON.stringify(first), before);
  assert.throws(() => { first.entries[0].at = 999; }, TypeError);
  assert.ok(next.entries.some(row => row.lastAt === 10 || row.at === 10));
});
test("inapplicable captain-template controls name their working alternatives", () => {
  for (const [action, field, alternative] of [
    [{ verb: "shield-schedule", preset: "all-on", period: 10 }, "period", /alternate-pairs/],
    [{ verb: "shield-schedule", preset: "facing:incoming", period: 10 }, "period", /alternate-pairs/],
    [{ verb: "sensor", mode: "auto", target: "body:planet-1" }, "target", /track/],
    [{ verb: "sensor", mode: "off", target: "nearestContact" }, "target", /track/],
    [{ verb: "sensor", mode: "track", target: "body:planet-1", heading: 1 }, "heading", /fixed/],
    [{ verb: "sensor", mode: "auto", heading: 1 }, "heading", /fixed/],
  ]) assert.throws(() => Orders.validateAction(action),
    e => e.code === "CAPTAIN_PROGRAM" && e.field === "action." + field && alternative.test(e.message));
  assert.doesNotThrow(() => Orders.validateAction({ verb: "shield-schedule", preset: "alternate-pairs", period: 10 }));
  assert.doesNotThrow(() => Orders.validateAction({ verb: "sensor", mode: "fixed", heading: 1 }));
});
function response(when = "orders", orders = { flight: { mode: "coast" } }) {
  return { id: "respond", when, description: "Execute the approved response.", orders };
}
function packet() {
  return { actions: [response()], standingOrders: C.standingOrders(), own: { id: "a-1" } };
}
const transport = replies => ({ endpoint: "http://localhost/intelligence", model: "synthetic",
  headers: async () => ({}), limiter: { acquire: async () => {} },
  fetch: async (_url, options) => {
    const reply = replies.shift();
    return Response.json(typeof reply === "function" ? reply(JSON.parse(options.body)) : reply);
  } });
const context = () => ({ signal: new AbortController().signal });

test("captains are core defaults; standing programs and nested authority are validated", () => {
  const w = world(), a = w.ships[0];
  assert.deepEqual(a.captain.program, C.standingOrders());
  const program = { ...C.standingOrders(), responses: [response()] };
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], captain: program }] });
  assert.equal(a.captain.revision, 1);
  assert.throws(() => C.authorize({ kind: "propose", orders: { flight: { mode: "escape", heading: 0 } } }, packet()),
    { code: "CAPTAIN_AUTHORITY" });
  const p = packet(); p.standingOrders.authority.flightModes = ["sequence", "coast"];
  assert.throws(() => C.authorize({ kind: "propose", orders: { flight: { mode: "sequence", legs: [null] } } }, p),
    { code: "CAPTAIN_AUTHORITY" });
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [a.id],
    captain: { ...program, responses: [response("orders", { systems: { laser: { nonexistent: true } } })] } }] }),
  { code: "INVALID_COMMAND" });
  assert.throws(() => C.validateProgram({ ...program, responses: [response(), response()] }), { code: "CAPTAIN_PROGRAM" });
});
test("captain presets compile to editable hardware-validated complete programs", () => {
  const ship = { id: "own", inventory: ["drive", "capture", "laser", "sensor", "shield", "shield", "warhead", "deceiver"]
    .map((type, i) => ({ id: String(i), type, hp: 100 })) };
  const point = { x: 100, y: 200, vx: 0, vy: 0, layer: 0 };
  const params = { "excavate-under-fire": { bodyId: "moon" }, escort: { friendlyId: "ally" },
    strike: { contactId: "received-target" }, picket: { point }, "hold-and-defend": { point }, withdraw: { point },
    "hold-station": { bodyId: "moon", offset: { x: 200, y: 0 } }, "evade-on-fire": { allowFlightChange: true },
    "evade-and-shield": { allowFlightChange: true }, "sustained-cover": { allowFlightChange: true },
    "protected-terminal": { allowFlightChange: true }, "depletion-under-fire": { allowFlightChange: true },
    "fire-quality": { probabilityFloor: .22, belowSeconds: 2, actions: ["hold-fire"] },
    "cold-hunter": { isolationKm: 100, maxSigmaKm: 2, rangeKm: 800, minClosingKmS: 0 },
    "evade-and-return": { trigger: "incoming-beams", allowFlightChange: true, budget: {
      maxBurnSeconds: 8, maxPower: 1, maxAwaySeconds: 120, maxCouplingLossSeconds: 0,
      maxObjectiveDelaySeconds: 120, maxDisplacementKm: 500, maxHeat: 1, minClearanceKm: 10 } } };
  for (const preset of Orders.presets) {
    const text = "Keep excavating unless unsafe.\n  Preserve these exact orders. ";
    const program = Orders.compile({ orders: text, preset, params: params[preset] },
      preset === "steady-shield" ? { ...ship, inventory: ship.inventory.filter(m => m.type !== "laser") } : ship);
    C.validateProgram(program);
    assert.equal(program.orders, text); assert.equal(program.preset, preset);
    assert.equal(program.reviewSeconds, 15);
    assert.ok(preset === "hold-station" || program.watch.options.length || program.responses.length);
    if (program.watch.options.length) program.watch.options[0].chooseWhen = "Edited by commander";
    assert.equal(ship.captain, undefined, "Compilation installs nothing.");
  }
  assert.throws(() => Orders.compile({ orders: "Attack", preset: "strike", params: params.strike }, {
    id: "unarmed", inventory: ship.inventory.filter(m => m.type !== "laser") }),
  e => e.code === "CAPTAIN_PROGRAM" && e.issues[0].shipId === "unarmed" && /authority/.test(e.field));
  assert.throws(() => Orders.compile({ orders: "x".repeat(4001) }, ship), e => e.field === "orders");
  assert.throws(() => Orders.compile({ orders: "Patrol", options: [{ id: "evade", label: "Evade", chooseWhen: "Unsafe",
    action: { verb: "evade", from: "hidden-enemy" } }] }, ship), e => e.field.endsWith(".from"));
});
test("action templates bind finite receiver-local hooks, audit omissions and preserve deterministic ordering", () => {
  const w = world(), ship = w.ships[0], p = C.observation(w, S, ship);
  Object.assign(p.own, { layer: 0, x: 4000000, y: 4000000, vx: 0, vy: 0 });
  p.time = 10;
  p.contacts = [{ id: "enemy", kind: "track", layer: 0, x: 4000100, y: 4000000, vx: 0, vy: 0, epoch: 10 },
    { id: "no-range", kind: "bearing", layer: 0, x: 0, y: 0, vx: 0, vy: 0, epoch: 10 }];
  const option = (id, action) => ({ id, label: id, chooseWhen: "Commander criterion", action });
  const program = Orders.compile({ orders: "Evade received threats; rejoin only on received navigation.",
    options: [option("z-rejoin", { verb: "rejoin", ship: "undelivered-ally" }),
      option("a-evade", { verb: "evade", from: "nearestContact", seconds: 20 }),
      option("beam", { verb: "evade", from: "bearing:incoming" }),
      option("no-range", { verb: "intercept", target: "contact:no-range" })] }, ship);
  p.standingOrders = program;
  const bound = Orders.bindActions(program, p, orders => C.authorize({ kind: "propose", orders }, p));
  assert.deepEqual(bound.actions.map(a => a.target), ["a-evade"]);
  const evade = bound.actions[0].decision.orders.flight;
  assert.equal(evade.mode, "sequence");
  assert.equal(evade.legs[0].heading, Math.PI);
  assert.ok(["station", "waypoint", "coast"].includes(evade.legs[1].mode));
  assert.deepEqual(bound.omitted.map(o => o.reason), ["incoming-bearing-unavailable", "ranged-contact-unavailable",
    "fresh-same-layer-navigation-unavailable"]);
  p.own.incomingBeams = { groups: [{ bearing: .25, lastAt: 9 }] };
  const next = Orders.bindActions(program, p, orders => C.authorize({ kind: "propose", orders }, p));
  assert.deepEqual(next.actions.map(a => a.target), ["a-evade", "beam"]);
  assert.ok(Math.abs(next.actions[1].decision.orders.flight.legs[0].heading - (.25 - Math.PI)) < 1e-10);
  const unpowered = { ...p, own: { ...p.own, inventory: p.own.inventory.map(m => m.type === "drive" ? { ...m, hp: 0 } : m) } };
  assert.equal(Orders.bindActions(program, unpowered, () => {}).actions.length, 0);
});
test("tactical watch protects own lasers, keeps passive coverage wide, and can release a fire hold", () => {
  const w = world({ drive: 2, capture: 1, sensor: 1, laser: 1, shield: 1, deceiver: 1 }), ship = w.ships[0];
  const setup = { systems: { laser: { enabled: true, mode: "fixed", heading: 1 },
    sensor: { mode: "fixed", width: .7, active: true } } };
  const apply = orders => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], ...orders }] }, { assess: false });
  apply(setup);
  const config = { prefix: "watch", systems: ["shield", "sensor", "deceiver", "laser"], evade: true, target: true };
  const options = Orders.tacticalOptions(ship, config);
  const program = Orders.compile({ orders: "Keep station and manage emissions.", options }, ship);
  const bind = () => {
    const packet = { ...C.observation(w, S, ship), standingOrders: program };
    return Orders.bindActions(program, packet, orders => C.authorize({ kind: "propose", orders }, packet)).actions;
  };
  const select = name => bind().find(option => option.target === `watch-${name}`);
  apply(select("steady").decision.orders);
  assert.equal(ship.systems.shield.strategy, "sync-open");
  assert.equal(ship.systems.shield.syncSystem, "laser");
  apply(select("passive").decision.orders);
  assert.equal(ship.systems.sensor.mode, "fixed");
  assert.equal(ship.systems.sensor.width, Math.PI * 2);
  assert.equal(ship.systems.sensor.active, false);
  assert.equal(ship.systems.sensor.targetId, null);
  const hold = select("hold-fire");
  apply(hold.decision.orders);
  assert.equal(ship.systems.laser.enabled, false);
  const release = select("weapons-free");
  assert.equal(release.axis, hold.axis);
  apply(release.decision.orders);
  assert.equal(ship.systems.laser.enabled, true);
  assert.equal(ship.systems.laser.mode, "fixed");
  assert.equal(ship.systems.laser.heading, 1);
  const unarmed = { ...ship, inventory: ship.inventory.filter(m => m.type !== "laser") };
  assert.equal(Orders.tacticalOptions(unarmed, config).find(o => o.id === "watch-steady").change.systems.shield.strategy, "steady");
});
test("structured wakes use own telemetry and delivered ranged evidence, with dwell, coalescing and rearming", () => {
  const own = { id: "own", layer: 0, x: 0, y: 0, inventory: [
    { id: "drive", type: "drive", hp: 10, maxHp: 10 }, { id: "shield", type: "shield", hp: 10, maxHp: 10, shieldCharge: 20, shieldCapacity: 100 }] };
  const program = Orders.compile({ orders: "Assess danger", wakeWhen: [
    { id: "reserve", condition: { type: "shield-below", fraction: .3 } },
    { id: "hull", condition: { type: "hp-loss", fraction: .2 } },
    { id: "enemy", condition: { type: "contact-within", rangeKm: 2000 } },
    { id: "site", condition: { type: "contact-at-site", bodyId: "moon", rangeKm: 1000, seconds: 20 } },
  ] }, own);
  const p = { own, time: 0, hpLoss: 5, contacts: [{ id: "unknown", kind: "track", layer: 0,
    x: 100, y: 0, vx: 0, vy: 0, epoch: 0 }], bodies: [{ id: "moon", x: 0, y: 0 }] };
  const state = {};
  assert.deepEqual(Orders.evaluate(program, p, state).map(w => w.id), ["reserve", "hull", "enemy"]);
  assert.deepEqual(Orders.evaluate(program, { ...p, time: 10 }, state), []);
  assert.deepEqual(Orders.evaluate(program, { ...p, time: 20 }, state).map(w => w.id), ["site"]);
  p.own.inventory[1].shieldCharge = 80;
  Orders.evaluate(program, { ...p, time: 21 }, state);
  p.own.inventory[1].shieldCharge = 20;
  assert.deepEqual(Orders.evaluate(program, { ...p, time: 22 }, state).map(w => w.id), ["reserve"]);
  const bearing = { ...p.contacts[0], kind: "bearing" };
  assert.equal(Orders.evaluate(program, { ...p, contacts: [bearing] }, {}).some(w => w.id === "enemy"), false);
});
test("each action family binds patches accepted by ordinary receiver-local engine validation", () => {
  const w = world(), ship = w.ships[0], body = w.bodies.find(b => b.kind === "moon");
  ship.layer = 0;
  for (let i = 0; i < 2; i++) ship.inventory.push({ ...S.clone(ship.inventory[0]), id: `own-shield-${i}`, type: "shield", shieldCharge: 100 });
  const p = C.observation(w, S, ship);
  p.contacts = [{ id: "received-target", kind: "track", layer: 0, x: ship.x + 10000, y: ship.y,
    vx: 0, vy: 0, epoch: 0, deliveredAt: 0, fireControl: { eligible: true, reasons: [] } }];
  replaceDeliveredContacts(w, "a", p.contacts.map(c => ({ ...c, ownerId: ship.id })));
  p.intelligence.friendly = [{ id: "received-friendly", layer: 0, x: ship.x + 2000, y: ship.y, vx: 0, vy: 0, epoch: 0 }];
  p.own.incomingBeams = { groups: [{ bearing: .25, lastAt: 0 }] };
  p.fleetDirective = { flight: { mode: "capture", bodyId: body.id } };
  const actions = [
    { verb: "evade", from: "nearestContact" }, { verb: "break-off", to: "point:safe" },
    { verb: "rendezvous", to: "body:" + body.id, altitude: 80 }, { verb: "abandon-capture" },
    { verb: "resume-capture", site: "current" }, { verb: "hold-fire" }, { verb: "weapons-free", targets: "contact:received-target" },
    ...["alternate-pairs", "all-on", "facing:incoming"].map(preset => ({ verb: "shield-schedule", preset })),
    { verb: "sensor", mode: "track", target: "contact:received-target" }, { verb: "rejoin", ship: "received-friendly" },
    { verb: "screen", ship: "received-friendly", rangeKm: 500 }, { verb: "orbit", bodyId: body.id },
    { verb: "intercept", target: "nearestContact" }, { verb: "tail", target: "contact:received-target" },
    { verb: "point", system: "shield", target: "bearing:incoming" },
  ];
  for (const action of actions) {
    const activeFlight = p.own.flight, laserWasEnabled = p.own.systems.laser.enabled;
    if (action.verb === "abandon-capture") p.own.flight = { mode: "capture", bodyId: body.id };
    if (action.verb === "hold-fire") p.own.systems.laser.enabled = true;
    p.standingOrders = Orders.compile({ orders: "Use only delivered navigation and authorized hardware.",
      points: [{ id: "safe", name: "Safe", layer: 0, x: ship.x + 3000, y: ship.y, vx: 0, vy: 0 }],
      options: [{ id: "act", label: action.verb, chooseWhen: "Commander criterion", action }] }, ship);
    C.validateProgram(p.standingOrders);
    const bound = Orders.bindActions(p.standingOrders, p, orders => C.authorize({ kind: "propose", orders }, p));
    p.own.flight = activeFlight;
    p.own.systems.laser.enabled = laserWasEnabled;
    assert.deepEqual(bound.omitted, [], JSON.stringify(action));
    assert.equal(bound.actions.length, 1, JSON.stringify(action));
    assert.doesNotThrow(() => S.validateCommands(w, "a",
      { groups: [{ shipIds: [ship.id], ...bound.actions[0].decision.orders }] }, { assess: false }), JSON.stringify(action));
    if (action.verb === "weapons-free") {
      const applied = S.clone(w), laser = applied.ships[0].systems.laser;
      Object.assign(laser, { firePolicy: "eliminate", targetId: "obsolete", targetIds: ["obsolete"] });
      S.applyCommands(applied, "a", { groups: [{ shipIds: [ship.id], ...bound.actions[0].decision.orders }] }, { assess: false });
      assert.equal(applied.ships[0].systems.laser.targetId, "received-target");
      assert.equal(applied.ships[0].systems.laser.targetIds, null);
      assert.equal(applied.ships[0].systems.laser.firePolicy, "standard");
    }
  }
  for (const preset of Orders.presets.filter(name => !["clear-fire-lane", "launch-on-threat", "range-the-shooter", "payload-defense", "protected-terminal", "steady-shield", "heat-guard"].includes(name))) {
    const params = preset === "fire-quality" ? { probabilityFloor: .22, belowSeconds: 2, actions: ["hold-fire"] } :
      preset === "cold-hunter" ? { isolationKm: 100, maxSigmaKm: 2, rangeKm: 800, minClosingKmS: 0 } :
      preset === "evade-and-return" ? { trigger: "incoming-beams", allowFlightChange: true, budget: {
      maxBurnSeconds: 8, maxPower: 1, maxAwaySeconds: 120, maxCouplingLossSeconds: 0,
      maxObjectiveDelaySeconds: 120, maxDisplacementKm: 500, maxHeat: 1, minClearanceKm: 10 } } :
      ["evade-on-fire", "withdraw-on-fire", "depletion-under-fire"].includes(preset) ? { allowFlightChange: true } :
      preset === "escape-on-pickup" ? {} : preset === "hold-station" ? { bodyId: body.id, offset: { x: 200, y: 0 } } :
      preset === "excavate-under-fire" ? { bodyId: body.id } : ["evade-and-shield", "shield-on-fire", "hold-site", "mutual-aid", "extractor-evac", "armed-escort"].includes(preset) ? {} : preset === "escort" ? { friendlyId: "received-friendly" } :
      preset === "strike" ? { contactId: "received-target" } : { point: { x: ship.x + 3000, y: ship.y, vx: 0, vy: 0, layer: 0 } };
    if (["evade-and-shield", "sustained-cover"].includes(preset)) params.allowFlightChange = true;
    if (["escort", "strike", "picket"].includes(preset)) params.threatRangeKm = 20000;
    p.standingOrders = Orders.compile({ orders: "Retain the mission within these alternatives.", preset, params }, ship);
    const bound = Orders.bindActions(p.standingOrders, p, orders => C.authorize({ kind: "propose", orders }, p));
    assert.deepEqual(bound.omitted, [], preset);
    for (const action of bound.actions) assert.doesNotThrow(() => S.validateCommands(w, "a",
      { groups: [{ shipIds: [ship.id], ...action.decision.orders }] }, { assess: false }), preset);
  }
});
test("watch validation identifies option and exact illegal event fields", () => {
  const p = C.programGuide().template;
  assert.doesNotThrow(() => C.validateProgram(p));
  p.watch.options = [{ id: "evade", label: "Evade", change: { flight: { mode: "coast" } } }];
  assert.throws(() => C.validateProgram(p), error => error.code === "CAPTAIN_PROGRAM" &&
    error.field === "watch.options[0].chooseWhen");
  p.watch.options = [];
  p.watch.escalations = [{ when: "mission", description: "Retask when the mission needs it." }];
  assert.throws(() => C.validateProgram(p), error => error.field === "watch.escalations[0].when" &&
    error.message.includes("flight-failed"));
  const w = world(), ship = w.ships[0];
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], captain: p }] }),
    error => error.issues.some(issue => issue.path.endsWith(".captain.watch.escalations[0].when")));
  p.watch.escalations = [];
  p.watch.options = Array.from({ length: 7 }, (_, i) => ({ id: `look-${i}`, axis: `axis-${i}`, label: "Look",
    chooseWhen: "Ranging is needed.", action: { verb: "sensor", mode: "auto" } }));
  assert.throws(() => C.validateProgram(p), error => error.field === "watch.options" && /six decision axes/.test(error.message));
  p.watch.options = [{ ...p.watch.options[0], axis: "escalate" }];
  assert.throws(() => C.validateProgram(p), error => error.field === "watch.options[0].axis");
});

test("prepared responses apply once per material event without renewing continuation consent", async () => {
  const w = world(), a = w.ships[0], r = runtime();
  C.assign(a, { ...C.standingOrders(), reviewSeconds: .5,
    responses: [response("damage", { flight: { mode: "escape", heading: 0 } })] });
  w.executionWindows = { a: 4, b: 3 };
  await C.review(w, S, r);
  w.time = .5; a.inventory[0].hp -= 1;
  assert.deepEqual(await C.review(w, S, r), [a.id]);
  const flightRevision = a.flightRevision;
  w.time = 1; await C.review(w, S, r);
  assert.equal(a.flight.mode, "escape"); assert.equal(a.flightRevision, flightRevision);
  assert.deepEqual(w.executionWindows, { a: 4, b: 3 });
  assert.equal(S.observe(w, "b").events.some(e => e.type === "captain-decision"), false);
  assert.equal(S.observe(w, "a").own[0].captainReview, undefined);
});

test("same-epoch snapshots are immutable and decisions commit only after durable recording", async () => {
  const w = world(), original = S.clone(w.ships);
  const started = new Set();
  let release;
  const allStarted = new Promise(resolve => { release = resolve; });
  for (const s of w.ships) C.assign(s, { ...C.standingOrders(), responses: [response("orders",
    { flight: { mode: "escape", heading: 0 } })] });
  const strategy = P.algorithm({ id: "test", async decide(p) {
    assert.ok(Object.isFrozen(p.own.inventory));
    assert.ok(w.ships.every(s => s.flight.mode === "coast"));
    started.add(p.own.id);
    if (started.size === w.ships.length) release();
    await allStarted;
    if (p.own.id === "a-1") await new Promise(resolve => setTimeout(resolve, 3));
    return { kind: "select", actionId: "respond" };
  } });
  let recorded;
  await C.review(w, S, runtime({ strategy, timeoutMs: 1000, record: async entries => {
    assert.equal(started.size, w.ships.length, "Independent same-epoch decisions must start before either completes.");
    assert.ok(w.ships.every(s => s.flight.mode === "coast")); recorded = entries;
  } }));
  assert.deepEqual(recorded.map(e => e.shipId), ["a-1", "b-1"]);
  assert.ok(w.ships.every(s => s.flight.mode === "escape"));
  assert.equal(original[0].flight.mode, "coast");
});

test("prepared responses bypass provider adapters and provider-only cascades without querying transport", async () => {
  const w = world();
  for (const ship of w.ships) C.assign(ship, { ...C.standingOrders(),
    responses: [response("orders", { systems: { laser: { enabled: true } } })] });
  let calls = 0;
  const provider = P.decision1({ ...transport([]), fetch: async () => {
    calls++;
    throw new Error("A prepared response must not query a provider.");
  } });
  const r = runtime({ strategy: P.cascade([provider]) }), initial = S.clone(w);
  await C.review(w, S, r);
  assert.equal(calls, 0);
  for (const ship of w.ships) {
    assert.equal(ship.systems.laser.enabled, true);
    assert.equal(ship.captain.lastDecision.routing.reason, "reflex-first");
  }
  await C.review(initial, S, runtime({ entries: r.entries, replay: true }));
  assert.equal(C.hash(initial), C.hash(w));
});

test("captain packets and tool forecasts cannot use hidden or fleet-wide knowledge", async () => {
  const w = world(), a = w.ships[0];
  C.assign(a, { ...C.standingOrders(), authority: { flightModes: ["coast"], systems: [] } });
  const c = { id: "local", ownerId: a.id, layer: a.layer, kind: "track", x: 100, y: 10,
    vx: 0, vy: 0, epoch: 0, deliveredAt: 0, observations: 2 };
  replaceDeliveredContacts(w, "a", [...w.intel.a.contacts, c]);
  const hidden = S.clone(w);
  hidden.ships[1].x += 99999;
  replaceDeliveredContacts(hidden, "a", [...hidden.intel.a.contacts, { ...c, id: "remote-secret", ownerId: "a-remote" }]);
  hidden.intel.a.fix = { kind: "mobile", x: 87654321, y: 0, vx: 0, vy: 0, epoch: 0 };
  hidden.relics.forEach(r => { r.bodyId = "hidden-body"; });
  const outputs = [];
  const strategy = P.algorithm({ id: "private-preview", async decide(p, ctx) {
    if (p.own.id === a.id) outputs.push({ packet: p, forecast: await ctx.tools.preview({ flight: { mode: "coast" } }) });
    return { kind: "continue" };
  } });
  await C.review(w, S, runtime({ strategy }));
  await C.review(hidden, S, runtime({ strategy }));
  assert.deepEqual(outputs[0], outputs[1]);
  assert.equal(outputs[0].forecast.paths.length, 1);
  assert.doesNotMatch(JSON.stringify(outputs[1]), /remote-secret|hidden-body|87654321/);
});

test("committed retrieval captains can forecast and apply responses with private body evidence", async () => {
  const w = world(), a = w.ships[0], bodyId = w.relics[0].bodyId;
  const body = w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(w.bodies, bodyId, 0);
  Object.assign(a, { layer: 0, x: pose.x + body.radius + 80, y: pose.y,
    vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
  w.intel.a.bodyEvidence = { [bodyId]: { bodyId, status: "surveyed", epoch: 0 } };
  const Fleet = require("../fleet-intelligence.js");
  Fleet.settleBubbles(w);
  Fleet.ensureSurvey(a).bodyEvidence = S.clone(w.intel.a.bodyEvidence);
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "capture", bodyId } }] });
  assert.equal(a.captureTarget.status, "committed");
  const orders = { systems: { laser: { enabled: true } } };
  C.assign(a, { ...C.standingOrders(), authority: { flightModes: [], systems: ["laser"] },
    responses: [response("orders", orders)] });
  const initial = structuredClone(w), intelBefore = C.hash(w.intel);
  let forecast;
  const r = runtime({ strategy: P.algorithm({ id: "retrieval-review", async decide(p, ctx) {
    if (p.own.id !== a.id) return { kind: "continue" };
    forecast = await ctx.tools.preview(orders);
    return { kind: "select", actionId: "respond" };
  } }) });
  await C.review(w, S, r);
  assert.equal(a.captain.lastDecision.status, "decided");
  assert.equal(a.systems.laser.enabled, true);
  assert.equal(a.flight.mode, "capture");
  assert.equal(a.captureTarget.status, "committed");
  assert.equal(forecast.paths.length, 1);
  assert.equal(C.hash(w.intel), intelBefore, "private forecast evidence must not modify fleet intel");
  await C.review(initial, S, runtime({ entries: r.entries, replay: true }));
  assert.equal(C.hash(initial), C.hash(w));
});

test("invalid orders and timed-out strategies retain orders with explicit private receipts", async () => {
  const w = world(), a = w.ships[0];
  a.captain.program.authority.flightModes = ["burn"];
  await C.review(w, S, runtime({ strategy: P.algorithm({ id: "invalid", decide: async p =>
    p.own.id === a.id ? { kind: "propose", orders: { flight: { mode: "burn", throttle: 99 } } } : { kind: "continue" } }) }));
  assert.equal(a.flight.mode, "coast");
  assert.equal(a.captain.lastDecision.error.code, "CAPTAIN_INVALID_ORDERS");
  assert.equal(a.captain.lastDecision.error.issues[0].code, "UNKNOWN_FIELD");
  assert.equal(a.captain.lastDecision.attemptedDecision.kind, "propose");
  const toolWorld = world();
  toolWorld.ships[0].captain.program.authority.flightModes = ["burn"];
  await C.review(toolWorld, S, runtime({ strategy: P.algorithm({ id: "invalid-preview", async decide(p, context) {
    if (p.own.id === a.id) await context.tools.preview({ flight: { mode: "burn", heading: 0, power: 99 } });
    return { kind: "continue" };
  } }) }));
  assert.equal(toolWorld.ships[0].captain.lastDecision.error.code, "CAPTAIN_INVALID_ORDERS");
  assert.equal(toolWorld.ships[0].captain.lastDecision.error.issues[0].code, "FIELD_RANGE");
  const late = world();
  await C.review(late, S, runtime({ timeoutMs: 2, strategy: P.algorithm({ id: "late", async decide() {
    await new Promise(resolve => setTimeout(resolve, 15)); return { kind: "continue" };
  } }) }));
  assert.ok(late.ships.every(s => s.captain.lastDecision.error.code === "CAPTAIN_TIMEOUT"));
  const accepted = C.hash(late);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(C.hash(late), accepted);
  const failed = world();
  for (const s of failed.ships) s.captain.program.responses = [response()];
  await assert.rejects(C.review(failed, S, runtime({ record: async () => { throw new Error("disk unavailable"); } })), /disk unavailable/);
  assert.ok(failed.ships.every(s => s.flightRevision === undefined && !s.captain.lastDecision));
});

test("damage withdrawal without drives explains the rejected order privately and replays exactly", async () => {
  const w = world(), a = w.ships[0], r = runtime();
  C.assign(a, { ...C.standingOrders(), reviewSeconds: .5,
    responses: [{ ...response("damage", { flight: { mode: "escape", heading: 0 } }), minHpLoss: 1 }] });
  await C.review(w, S, r);
  w.time = .5;
  for (const module of a.inventory.filter(m => m.type === "drive")) module.hp = 0;
  const initial = structuredClone(w), intelBefore = C.hash(w.intel);
  await C.review(w, S, r);
  const last = a.captain.lastDecision;
  assert.equal(last.status, "fallback");
  assert.equal(last.error.issues[0].code, "NO_PROPULSION");
  assert.equal(last.error.issues[0].operationalDrives, 0);
  assert.match(last.error.issues[0].recovery, /coast/);
  assert.deepEqual(last.attemptedDecision, { kind: "select", actionId: "respond" });
  assert.deepEqual(last.decision, { kind: "continue" });
  assert.equal(a.flight.mode, "coast");
  assert.equal(C.hash(w.intel), intelBefore);
  const receipt = S.observe(w, "a").events.find(e => e.type === "captain-attention");
  assert.equal(receipt.issues[0].code, "NO_PROPULSION");
  assert.equal(receipt.attemptedDecision.actionId, "respond");
  assert.equal(S.observe(w, "b").events.some(e => e.type === "captain-attention"), false);
  await C.review(initial, S, runtime({ entries: r.entries, replay: true }));
  for (const side of ["a", "b"]) S.observe(initial, side);
  assert.deepEqual(initial, w);
});

test("recorded decisions replay without providers, detect mismatches and preserve pending prefixes", async () => {
  const initial = world(), live = S.clone(initial), records = [];
  const options = { strategy: P.algorithm({ id: "external", decide: async () => ({ kind: "continue", confidence: .5 }) }),
    record: async batch => records.push(...batch) };
  await S.advance(live, 600, options);
  const replay = S.clone(initial);
  await S.advance(replay, 600, { entries: records, replay: true,
    strategy: P.algorithm({ id: "offline", decide: async () => { throw new Error("must not call"); } }) });
  assert.equal(C.hash(replay), C.hash(live));
  const resumed = S.clone(initial);
  await S.advance(resumed, 600, { ...options, entries: S.clone(records) });
  assert.equal(C.hash(resumed), C.hash(live));
  await assert.rejects(S.advance(S.clone(initial), 600, { entries: [], replay: true,
    recordedStrategy: { id: options.strategy.id, version: options.strategy.version } }), { code: "CAPTAIN_REPLAY" });
  await assert.rejects(S.advance(S.clone(initial), 600, { entries: [...records, { turn: 0, key: "unused" }], replay: true }),
    { code: "CAPTAIN_REPLAY" });
  const changed = S.clone(initial); changed.ships[0].x++;
  await assert.rejects(S.advance(changed, 600, { entries: records, replay: true }), { code: "CAPTAIN_REPLAY" });
});

test("tactical captain system changes reach the runner and reconstruct at identical epochs", async () => {
  const w = world(), [a, b] = w.ships;
  Object.assign(a, { x: 0, y: 0 }); Object.assign(b, { x: 500, y: 0 });
  a.systems.sensor.active = b.systems.sensor.active = true;
  a.systems.sensor.width = b.systems.sensor.width = Math.PI * 2;
  for (const s of w.ships) C.assign(s, { ...C.standingOrders(), reviewSeconds: .5,
    authority: { flightModes: [], systems: ["laser"] } });
  const r = runtime({ strategy: P.algorithm({ id: "contact-action", decide: async p => p.time > 0 ?
    { kind: "propose", orders: { systems: { laser: { enabled: true } } } } : { kind: "continue" } }) });
  w.history = {}; S.remember(w); await B.enter(w, S, [[a.id, b.id]]);
  await C.review(w, S, r);
  await B.advance(w, S, 5, r);
  assert.ok(w.ships.some(s => s.systems.laser.enabled));
  assert.ok(w.tacticalFrame.bodies.some(s => s.orders.laser.enabled), "mid-window orders reach actual combat controls");
  const reconstructed = await require("./helpers/native-boundary.cjs")(w);
  await B.advance(w, S, 2); await B.advance(reconstructed, S, 2);
  assert.deepEqual(S.observe(reconstructed, "a"), S.observe(w, "a"));
});

test("Decision 1 choices and algorithm cascades share the authority contract", async () => {
  const p = packet();
  const strategy = P.decision1(transport([body => {
    assert.equal(body.model, "synthetic");
    assert.equal(Object.keys(body.questions).length, 1);
    assert.deepEqual(body.state, p);
    return { answers: { action: { type: "choice", choice: "respond", confidence: .8 } } };
  }]));
  const cascade = P.cascade([P.algorithm({ id: "rule", decide: async () => ({ kind: "escalate" }) }), strategy]);
  assert.deepEqual(await cascade.decide(p, context()), { kind: "select", actionId: "respond", confidence: .8 });
  await assert.rejects(P.decision1(transport([null])).decide(p, context()), { code: "CAPTAIN_RESPONSE" });
});

test("chat adapters allow bounded read-only tools and reject malformed or repeated calls", async () => {
  const tool = { id: "preview-1", type: "function", function: { name: "preview", arguments: '{"orders":{"flight":{"mode":"coast"}}}' } };
  const message = m => ({ choices: [{ message: { role: "assistant", ...m } }] });
  let calls = 0;
  const ctx = { ...context(), tools: { preview: async () => { calls++; return { horizon: 600 }; } } };
  const strategy = P.chatCompletion(transport([message({ tool_calls: [tool] }), message({ content: '{"kind":"continue"}' })]));
  assert.deepEqual(await strategy.decide(packet(), ctx), { kind: "continue" }); assert.equal(calls, 1);
  for (const tool_calls of [{ length: 1 }, [null], [tool, tool]]) {
    await assert.rejects(P.chatCompletion(transport([message({ tool_calls })])).decide(packet(), ctx), { code: "CAPTAIN_TOOL" });
  }
  await assert.rejects(P.chatCompletion({ ...transport([message({ tool_calls: [tool] })]), maxToolCalls: 0 })
    .decide(packet(), ctx), { code: "CAPTAIN_TOOL_BUDGET" });
  await assert.rejects(P.chatCompletion({ ...transport([message({ tool_calls: [tool] })]), maxRounds: 1 })
    .decide(packet(), ctx), { code: "CAPTAIN_ROUND_BUDGET" });
});

test("transport redacts auth errors, does not retry rate limits, and paces request starts", async () => {
  const options = transport([]);
  options.headers = async () => { throw new Error("sensitive-auth-detail"); };
  await assert.rejects(P.decision1(options).decide(packet(), context()), e =>
    e.code === "CAPTAIN_AUTHENTICATION" && !e.message.includes("sensitive-auth-detail"));
  let requests = 0;
  options.headers = async () => ({});
  options.fetch = async () => { requests++; return new Response("", { status: 429 }); };
  await assert.rejects(P.decision1(options).decide(packet(), context()), { code: "CAPTAIN_RATE_LIMIT" });
  assert.equal(requests, 1);
  const limiter = P.requestLimiter({ requestsPerMinute: 6000 }), started = [];
  await Promise.all([0, 1, 2].map(async () => { await limiter.acquire(); started.push(performance.now()); }));
  assert.ok(started[2] - started[0] >= 17);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(limiter.acquire(abort.signal), { code: "CAPTAIN_ABORTED" });
});

test("staff drafts are immutable proposals, never live commands", async () => {
  const w = world(), before = C.hash(w);
  const draft = await C.draftStandingOrders({ draft: async () => ({ ...C.standingOrders(), orders: "Avoid loud emissions." }) },
    { observation: C.observation(w, S, w.ships[0]) });
  assert.equal(draft.requiresPlayerApproval, true);
  assert.ok(Object.isFrozen(draft.program));
  assert.equal(C.hash(w), before);
});

test("G14 regression: an active damage response does not restart its burn on every later damage review", async () => {
  const w = world(), a = w.ships[0], r = runtime();
  C.assign(a, { ...C.standingOrders(), reviewSeconds: 5,
    responses: [{ ...response("damage", { flight: { mode: "evasive", duration: 45 } }), id: "damage-jink", minHpLoss: 1 }] });
  await C.review(w, S, r);
  const hit = loss => { const m = a.inventory.find(m => m.type === "sensor"); m.hp -= loss; };
  const amendments = () => (a.captain.amendments || []).length;
  for (const [time, loss] of [[5, 2], [10, 2], [15, 0], [20, 3], [25, .5]]) {
    w.time = time; if (loss) hit(loss);
    await C.review(w, S, r);
  }
  assert.equal(amendments(), 1, "repeated damage while the evasive burn is active must not re-apply it");
  const started = a.flight.startedAt, revision = a.flightRevision;
  assert.equal(started, 5);
  w.time = 55; await C.review(w, S, r);
  assert.equal(amendments(), 1, "no new loss since the response fired");
  w.time = 60; hit(.5); await C.review(w, S, r);
  assert.equal(amendments(), 1, "new loss below minHpLoss since the response fired");
  w.time = 65; hit(1); await C.review(w, S, r);
  assert.equal(amendments(), 2, "material new loss after the burn ended re-arms the response");
  assert.equal(a.flight.startedAt, 65);
  assert.equal(a.flightRevision, revision + 1);
});

test("G14 regression: an impossible flight part still applies feasible systems and is must-see", async () => {
  const w = world(), a = w.ships[0], r = runtime();
  w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side => [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  C.assign(a, { ...C.standingOrders(), reviewSeconds: .5, authority: { ...C.standingOrders().authority, systems: ["laser"] },
    responses: [{ ...response("damage", { flight: { mode: "evasive", duration: 45 }, systems: { laser: { enabled: true } } }), minHpLoss: 1 }] });
  await C.review(w, S, r);
  w.time = .5;
  for (const module of a.inventory.filter(m => m.type === "drive")) module.hp = 0;
  const initial = structuredClone(w);
  await C.review(w, S, r);
  const last = a.captain.lastDecision;
  assert.equal(last.status, "partial");
  assert.equal(last.error.code, "CAPTAIN_PARTIAL_ORDERS");
  assert.deepEqual(last.partial.omitted, ["flight"]);
  assert.equal(last.error.issues[0].code, "NO_PROPULSION");
  assert.equal(a.systems.laser.enabled, true, "feasible systems are applied");
  assert.equal(a.flight.mode, "coast", "the impossible flight is not applied");
  const receipt = S.observe(w, "a").events.find(e => e.type === "captain-attention");
  assert.equal(receipt.error, "CAPTAIN_PARTIAL_ORDERS");
  assert.deepEqual(receipt.omitted, ["flight"]);
  const row = w.turnReport.sides.a.captainAttention[a.id];
  assert.equal(row.error, "CAPTAIN_PARTIAL_ORDERS");
  assert.equal(row.issue.code, "NO_PROPULSION");
  assert.equal(w.turnReport.sides.b.captainAttention, undefined);
  await C.review(initial, S, runtime({ entries: r.entries, replay: true }));
  for (const side of ["a", "b"]) {
    S.observe(initial, side); S.observe(w, side);
  }
  assert.deepEqual(initial, w);
});

test("G14 regression: an unavailable officer still runs the commander's prepared responses", async () => {
  const w = world(), a = w.ships[0];
  const r = runtime({ strategy: P.algorithm({ id: "too-large", async decide() {
    throw Object.assign(new Error("input"), { code: "CAPTAIN_INPUT_LIMIT", inputBytes: 98368, limitBytes: 24575 });
  } }) });
  C.assign(a, { ...C.standingOrders(), reviewSeconds: .5, responses: [response("damage", { flight: { mode: "coast" } })] });
  await C.review(w, S, r);
  w.time = .5; a.inventory.find(m => m.type === "sensor").hp -= 1;
  await C.review(w, S, r);
  const last = a.captain.lastDecision;
  assert.equal(last.status, "fallback");
  assert.equal(last.error.code, "CAPTAIN_INPUT_LIMIT");
  assert.equal(last.error.inputBytes, 98368);
  assert.deepEqual(last.decision, { kind: "select", actionId: "respond" });
  assert.equal(a.captain.amendments.at(-1).orders.flight.mode, "coast");
});
test("G14 regression: invalid captain programs name each failing field, value, range and recovery", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a");
  // Sol's t=60 patch: only the reactions were out of range, but the old error blamed orders/reviewSeconds/responses.
  const sol = { orders: "Continue the assigned capture approach.", reviewSeconds: 15, fallback: "continue",
    authority: { flightModes: [], systems: ["laser"] },
    responses: [{ id: "damage-defense", when: "damage", minHpLoss: .1, description: "Hold fire on damage.",
      orders: { systems: { laser: { enabled: false } } } }],
    reactions: { cooldownSeconds: 1, damageFraction: .001 } };
  assert.throws(() => C.validateProgram(sol), error => {
    assert.equal(error.code, "CAPTAIN_PROGRAM");
    assert.deepEqual(error.issues.map(i => i.path), ["reactions.cooldownSeconds", "reactions.damageFraction"]);
    assert.deepEqual(pickRange(error.issues[0]), { actual: 1, min: 5, max: 120 });
    assert.deepEqual(pickRange(error.issues[1]), { actual: .001, min: .05, max: 1 });
    assert.ok(error.issues.every(i => i.recovery));
    assert.match(error.message, /reactions\.cooldownSeconds/); assert.doesNotMatch(error.message, /orders \(1–4000/);
    return true;
  });
  const bad = { ...sol, reactions: undefined, authority: { flightModes: ["warp"], systems: ["laser"] },
    responses: [{ ...sol.responses[0], when: "orders" }] };
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], captain: bad }] }), error => {
    const paths = error.issues.map(i => i.path);
    assert.deepEqual(paths, ["groups[0].captain.authority.flightModes[0]", "groups[0].captain.responses[0].minHpLoss"]);
    assert.ok(error.issues.every(i => i.shipId === ship.id && i.recovery));
    assert.equal(error.issues[0].actual, "warp"); assert.ok(error.issues[0].allowed.includes("evasive"));
    assert.match(error.message, /captain\.responses\[0\]\.minHpLoss/);
    return true;
  });
  function pickRange(i) { return { actual: i.actual, min: i.min, max: i.max }; }
});
test("G14 regression: the worked example keeps preset entries and adds explicit options/wakes", () => {
  const ship = { id: "a-1", inventory: ["drive", "capture", "laser", "sensor", "shield", "shield"]
    .map((type, i) => ({ id: String(i), type, hp: 100 })) };
  const example = C.programGuide().actionLanguage.example;
  const presetOnly = Orders.compile({ orders: example.orders, preset: example.preset, params: { bodyId: "moon" } }, ship);
  const program = Orders.compile({ ...example, params: { bodyId: "moon" } }, ship);
  C.validateProgram(program);
  const ids = field => program.watch[field].map(e => e.id);
  for (const field of ["options", "wakeWhen"]) for (const entry of presetOnly.watch[field])
    assert.ok(ids(field).includes(entry.id), `preset ${field} ${entry.id} is kept`);
  assert.ok(ids("options").includes("jink")); assert.ok(ids("wakeWhen").includes("drive-lost"));
  const replaced = Orders.compile({ ...example, params: { bodyId: "moon" },
    options: [{ ...presetOnly.watch.options[0], label: "Commander edit" }] }, ship);
  assert.equal(replaced.watch.options.filter(o => o.id === presetOnly.watch.options[0].id).length, 1);
  assert.equal(replaced.watch.options.find(o => o.id === presetOnly.watch.options[0].id).label, "Commander edit");
});
test("G15 regression: a deterministic shield-low response fires once before hull loss, re-arms on recovery and validates its field", async () => {
  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.speed = 0;
    plan.ships[0].modules = { drive: 2, capture: 1, sensor: 1, shield: 2 };
    S.deploy(w, side, plan);
  }
  w.nextSense = 1e9;
  const a = w.ships[0], r = runtime(), shields = a.inventory.filter(m => m.type === "shield");
  const reserve = fraction => { for (const m of shields) m.shieldCharge = fraction * S.SENSOR.shieldCapacity; };
  const hp = () => a.inventory.reduce((n, m) => n + m.hp, 0), startHp = hp();
  const protect = { id: "shield-protect", when: "shield-low", shieldBelow: .45, description: "Protect.",
    orders: { flight: { mode: "evasive", duration: 10 }, systems: { shield: { enabled: true, strategy: "steady" } } } };
  C.assign(a, { ...C.standingOrders(), reviewSeconds: .5, responses: [protect] });
  reserve(1); await C.review(w, S, r);
  const amendments = () => (a.captain.amendments || []).length;
  const at = async (time, fraction) => { w.time = time; reserve(fraction); await C.review(w, S, r); };
  await at(.5, .5); assert.equal(amendments(), 0, "above the reserve");
  await at(1, .4); assert.equal(amendments(), 1, "fires on crossing below shieldBelow");
  assert.equal(a.flight.mode, "evasive"); assert.equal(hp(), startHp, "no hull loss was needed to trigger it");
  for (const [time, fraction] of [[1.5, .3], [2, .2], [12, .1], [12.5, .44]]) await at(time, fraction);
  assert.equal(amendments(), 1, "stays latched while the reserve remains low, including after its burn ended");
  await at(13, .5); assert.equal(amendments(), 1, "recovery five percentage points above the threshold re-arms without firing");
  await at(13.5, .4); assert.equal(amendments(), 2, "a new crossing fires again");
  assert.equal(a.flight.startedAt, 13.5);
  const bad = when => ({ ...C.standingOrders(), responses: [{ ...protect, ...when }] });
  const paths = program => { try { C.validateProgram(program); return []; } catch (e) { return e.issues.map(i => [i.path, i.actual]); } };
  assert.deepEqual(paths(bad({ shieldBelow: undefined })), [["responses[0].shieldBelow", null]]);
  assert.deepEqual(paths(bad({ shieldBelow: 1.5 })), [["responses[0].shieldBelow", 1.5]]);
  assert.deepEqual(paths(bad({ when: "damage" })), [["responses[0].shieldBelow", .45]]);
  const ship = { id: "a-1", inventory: ["drive", "capture", "shield", "shield"].map((type, i) => ({ id: String(i), type, hp: 10 })) };
  const compiled = Orders.compile({ orders: "Dig.", preset: "excavate-under-fire", params: { bodyId: "moon", shieldFraction: .4 } }, ship);
  C.validateProgram(compiled);
  assert.deepEqual(compiled.responses.map(r => [r.id, r.when, r.shieldBelow]), [["shield-protect", "shield-low", .4]]);
  const unshielded = Orders.compile({ orders: "Hold.", preset: "hold-and-defend", params: { point: { x: 0, y: 0, vx: 0, vy: 0 } } },
    { id: "a-2", inventory: [{ id: "d", type: "drive", hp: 10 }] });
  assert.deepEqual(unshielded.responses, []);
  const replaced = Orders.compile({ orders: "Dig.", preset: "excavate-under-fire", params: { bodyId: "moon" },
    responses: [{ ...protect, shieldBelow: .6 }] }, ship);
  assert.deepEqual(replaced.responses.map(r => r.shieldBelow), [.6], "an explicit response with the preset id replaces it");
});
test("G20 regression: a weakest/facing shield-low trigger fires while the aggregate reserve still looks healthy", async () => {
  const cap = S.SENSOR.shieldCapacity, charges = [0, 72.6 / 130 * cap, cap, cap];
  const shield = (id, i, heading) => ({ id, type: "shield", hp: 10, shieldCharge: charges[i],
    mission: { enabled: true, mode: "fixed", heading, width: 2.2 } });
  const own = { inventory: [shield("east-0", 0, 0), shield("east-1", 1, 0), shield("west-2", 2, Math.PI), shield("west-3", 3, Math.PI)] };
  const rules = { shieldCapacity: cap }, beam = bearing => ({ ...own, incomingBeams: { groups: [{ bearing, lastAt: 5 }] } });
  assert.equal(+Orders.shieldReserve(own, rules).fraction.toFixed(3), .64, "the G20 aggregate looked healthy");
  assert.deepEqual(Orders.shieldReserve(own, rules, "weakest"), { fraction: 0, basis: "weakest", moduleId: "east-0" });
  assert.deepEqual(Orders.shieldReserve(beam(0.1), rules, "weakest"), { fraction: 0, basis: "facing", moduleId: "east-0", bearing: 0.1 });
  assert.deepEqual(Orders.shieldReserve(beam(Math.PI - .1), rules, "weakest"),
    { fraction: 1, basis: "facing", moduleId: "west-2", bearing: Math.PI - .1 }, "fire from the full side does not trip");
  assert.equal(Orders.shieldReserve(beam(Math.PI / 2), rules, "weakest").basis, "weakest", "no shield faces the bearing: minimum module");

  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.speed = 0;
    plan.ships[0].modules = { drive: 2, sensor: 1, shield: 4 };
    S.deploy(w, side, plan);
  }
  w.nextSense = 1e9;
  const a = w.ships[0], r = runtime(), shields = a.inventory.filter(m => m.type === "shield");
  const protect = (id, extra) => ({ id, when: "shield-low", shieldBelow: .3, description: "Protect.",
    orders: { systems: { shield: { enabled: true, strategy: "steady" } } }, ...extra });
  C.assign(a, { ...C.standingOrders(), reviewSeconds: .5, responses: [protect("aggregate"), protect("weakest", { shieldBasis: "weakest" })] });
  await C.review(w, S, r);
  w.time = .5; shields.forEach((m, i) => { m.shieldCharge = charges[i]; }); await C.review(w, S, r);
  assert.deepEqual(Object.keys(a.captainReview.responses || {}), ["weakest"], "only the module-aware trigger fires at 64% aggregate");
  assert.equal(a.captainReview.responses.weakest.at, .5);
  assert.deepEqual(C.responseState(a.captain.program, a.captainReview).map(s => s.state), ["armed", "fired-awaiting-rearm"]);

  const ship = { id: "a-1", inventory: ["drive", "capture", "laser", "shield", "shield"].map((type, i) => ({ id: String(i), type, hp: 10 })) };
  const held = Orders.compile({ orders: "Hold.", preset: "hold-and-defend" }, ship);
  C.validateProgram(held);
  assert.equal(held.responses.find(x => x.id === "shield-protect").shieldBasis, "weakest");
  assert.equal(held.watch.wakeWhen.find(x => x.id === "shield-reserve").condition.basis, "weakest");
  const cover = Orders.compile({ orders: "Cover.", preset: "sustained-cover", params: { shieldBasis: "aggregate", allowFlightChange: true } }, ship);
  C.validateProgram(cover);
  assert.equal(cover.responses[0].cover.shieldBasis, "aggregate");
  assert.throws(() => Orders.compile({ orders: "Hold.", preset: "hold-and-defend", params: { shieldBasis: "min" } }, ship), /shieldBasis/);
  const paths = program => { try { C.validateProgram(program); return []; } catch (e) { return e.issues.map(i => i.path); } };
  assert.deepEqual(paths({ ...C.standingOrders(), responses: [protect("x", { shieldBasis: "min" })] }), ["responses[0].shieldBasis"]);
});
test("presets compile with minimal params and text-only orders install a usable watch", () => {
  const shielded = { id: "a-1", inventory: ["drive", "capture", "laser", "shield"].map((type, i) => ({ id: String(i), type, hp: 10 })) };
  const textOnly = Orders.compile({ orders: "Fire at confident enemy tracks." }, shielded);
  C.validateProgram(textOnly);
  assert.deepEqual(textOnly.watch, { options: [], wakeWhen: [] }, "built-in continue/wake-captain make this watch usable");
  const bare = Orders.compile({ orders: "Hold and defend.", preset: "hold-and-defend" }, shielded);
  C.validateProgram(bare);
  const hold = bare.watch.options.find(o => o.id === "hold");
  assert.ok(hold && !hold.change.flight, "no params keeps the current flight and raises defenses");
  assert.deepEqual(bare.responses.map(r => r.id), ["shield-protect"]);
  const body = Orders.compile({ orders: "Hold.", preset: "hold-and-defend", params: { bodyId: "moon" } }, shielded);
  C.validateProgram(body);
  assert.equal(body.watch.options.find(o => o.id === "hold").change.flight.bodyId, "moon");
  Orders.compile({ orders: "Dig.", preset: "excavate-under-fire" }, shielded);
  assert.throws(() => Orders.compile({ orders: "Hold.", preset: "hold-and-defend", params: { site: "moon" } }, shielded),
    e => e.code === "CAPTAIN_PROGRAM" && /site/.test(e.message) && /bodyId/.test(e.message) && /point/.test(e.message));
  assert.throws(() => Orders.compile({ orders: "Go.", preset: "withdraw" }, shielded), e => /point or params\.bodyId/.test(e.message));
});
test("G16 regression: preset parameter errors list accepted params with types, examples and what is inferred", () => {
  const ship = { id: "a-1", inventory: ["drive", "capture", "laser", "shield"].map((type, i) => ({ id: String(i), type, hp: 10 })) };
  const reject = (params, preset = "hold-and-defend") => {
    try { Orders.compile({ orders: "Hold.", preset, params }, ship); } catch (e) { assert.equal(e.code, "CAPTAIN_PROGRAM"); return e; }
    assert.fail("expected rejection");
  };
  for (const [params, path] of [[{ body: "planet-4-moon-1" }, "params"], [{ bodyId: 7 }, "params.bodyId"],
    [{ evadeSeconds: 900 }, "params"], [{ shieldFraction: 2 }, "params.shieldFraction"]]) {
    const e = reject(params);
    assert.equal(e.field, path);
    assert.match(e.message, /bodyId:string public body ID \(e\.g\. "planet-4-moon-1"\)/, "names accepted params with type and example");
    assert.match(e.message, /point:\{x,y,vx,vy,layer\?\}/);
    assert.doesNotMatch(e.message, /evadeSeconds:seconds<=600/, "removed evade responses no longer advertise an inert parameter");
    assert.match(e.message, /All optional\. Without point\/bodyId it keeps the hull's current flight \(its current orbit or capture body\)/,
      "says what is inferred");
  }
  assert.match(reject({ body: "x" }).message, /^hold-and-defend does not accept body\./);
  const escort = reject({}, "escort");
  assert.equal(escort.field, "params.friendlyId");
  assert.match(escort.message, /requires params\.friendlyId.*friendlyId:string own ship ID \(e\.g\. "a-2"\).*Requires friendlyId\. Nothing is inferred\./);
});
test("G16 regression: a shield-draining response fires once on a fast drain before the reserve is low, traces and re-arms", async () => {
  const Play = require("../play-state.js");
  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "standard" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.speed = 0;
    plan.ships[0].modules = { drive: 2, capture: 1, sensor: 1, shield: 2 };
    S.deploy(w, side, plan);
  }
  w.nextSense = 1e9;
  w.turnReport = { startTime: 0, endTime: 0, sides: Object.fromEntries(["a", "b"].map(side =>
    [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  const a = w.ships[0], r = runtime(), shields = a.inventory.filter(m => m.type === "shield");
  const reserve = fraction => { for (const m of shields) m.shieldCharge = fraction * S.SENSOR.shieldCapacity; };
  const protect = { id: "drain-protect", when: "shield-draining", secondsToEmpty: 30, description: "Protect early.",
    orders: { flight: { mode: "evasive", duration: 10 }, systems: { shield: { enabled: true, strategy: "steady" } } } };
  C.assign(a, { ...C.standingOrders(), reviewSeconds: .5, responses: [protect] });
  const amendments = () => (a.captain.amendments || []).length;
  const at = async (time, fraction) => { w.time = time; reserve(fraction); await C.review(w, S, r); };
  await at(0, 1);
  await at(1, .98); assert.equal(amendments(), 0, "slow drain: 49 s to empty is not below 30 s");
  await at(1.5, .5); assert.equal(amendments(), 0, "the rate needs a baseline at least 1 s old");
  await at(2, .7); assert.equal(amendments(), 1, "fast drain fires while the reserve is still 70%");
  assert.equal(a.flight.mode, "evasive");
  await at(3, .5); assert.equal(amendments(), 1, "coalesced while still draining");
  const obs = S.observe(w, "a");
  assert.deepEqual(obs.own[0].captain.responseState.map(s => [s.id, s.state]), [["drain-protect", "fired-awaiting-rearm"]]);
  const trace = obs.turnReport.captainActivity[a.id].entries[0];
  assert.equal(trace.source, "response:shield-draining"); assert.equal(trace.id, "drain-protect");
  assert.deepEqual(trace.trigger, { shield: .7, drainPerSecond: .28, secondsToEmpty: 2.5, below: 30 });
  assert.equal(trace.applied, "flight:evasive,systems:shield→steady");
  assert.equal(S.observe(w, "b").turnReport.captainActivity, undefined, "the opponent sees no trace");
  const situation = Play.decisionSituation(Play.commander(obs));
  assert.match(situation.notices.captainActivity.rows[0].fired[0],
    /^t=2 drain-protect \[shield 0\.7 draining 0\.28\/s, empty in 2.5s < 30s\] → flight:evasive,systems:shield→steady decided$/);
  const status = Play.inspect(Play.commander(obs), { kind: "officers", id: a.id }).data;
  assert.match(status.policy, /^Standing \(model officers offline\); .*shield empty in <30s → drain-protect$/);
  assert.equal(status.installed, "deterministic");
  assert.match(status.responses[0], /^drain-protect fired t=2; re-arms/);
  await at(4, .5); await at(5, .3);
  assert.equal(amendments(), 1, "a new drain during the response's own burn coalesces");
  await at(12.5, .3); await at(13.5, .1);
  assert.equal(amendments(), 2, "a stopped drain re-arms; a new fast drain fires again");
  assert.equal(a.flight.startedAt, 13.5);
  const paths = program => { try { C.validateProgram(program); return []; } catch (e) { return e.issues.map(i => [i.path, i.actual]); } };
  const bad = patch => ({ ...C.standingOrders(), responses: [{ ...protect, ...patch }] });
  assert.deepEqual(paths(bad({ secondsToEmpty: undefined })), [["responses[0].secondsToEmpty", null]]);
  assert.deepEqual(paths(bad({ secondsToEmpty: 601 })), [["responses[0].secondsToEmpty", 601]]);
  assert.deepEqual(paths(bad({ when: "damage" })), [["responses[0].secondsToEmpty", 30]]);
});

test("captain validation worlds share frozen evidence records and match a fully copied packet", async () => {
  const F = require("../fleet-intelligence.js");
  const w = world(), a = w.ships[0];
  C.assign(a, { ...C.standingOrders(), authority: { flightModes: ["coast", "burn"], systems: [] } });
  F.receive(w, a, { id: 1, kind: "beacon", originId: a.id, observedAt: 0, sentAt: 0,
    data: { receivedAt: 0, anchored: true, spectrum: [1, 2], x: a.x, y: a.y, bearing: .3, sigma: .01 } },
  { arrivedAt: 0, availableAt: 0 });
  const ray = a.receivedIntel.bearings[0];
  a.receivedIntel.survey = { anchored: { bearings: [ray], lastReceivedAt: 0 }, mobile: { tracks: [] } };
  const packet = { ...C.observation(w, S, a), standingOrders: a.captain.program, actions: [] };
  assert.equal(packet.intelligence.bearings[0], ray, "the packet publishes the stored frozen record");
  const before = JSON.stringify(packet.intelligence), orders = { flight: { mode: "coast" } };
  const shared = C.decisionTools(w, S, a, packet), copied = C.decisionTools(w, S, a, JSON.parse(JSON.stringify(packet)));
  assert.deepEqual(await shared.validate(orders), await copied.validate(orders));
  const first = await shared.preview(orders);
  assert.deepEqual(first, await copied.preview(orders));
  assert.deepEqual(await shared.preview(orders), first, "repeated validation worlds never reuse mutated state");
  assert.equal(JSON.stringify(packet.intelligence), before);
  assert.ok(Object.isFrozen(packet.intelligence.bearings[0]) && packet.intelligence.bearings[0] === ray);
});

test("captain validation leaves authoritative contact bubbles and seen ledgers byte-identical", async () => {
  const w = S.create(1573, 24, { rulesVersion: 21 }), F = require("../fleet-intelligence.js");
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan, template = plan.ships[0];
    plan.speed = 0;
    plan.ships = Array.from({ length: 3 }, (_, i) => ({ ...S.clone(template),
      id: `${side}-${i + 1}`, offset: (template.offset || 0) + i * 20, modules: { drive: 3, sensor: 1, capture: 1 } }));
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 2, x: ship.side === "a" ? 100 + (i === 1 ? 100 : 0) : 2100,
      y: 100 + (i === 2 ? 100 : 0), vx: 0, vy: 0, flight: { mode: "coast" } });
    Object.assign(ship.systems.sensor, { mode: "fixed", width: Math.PI * 2, heading: 0,
      active: true, schedule: { period: 2, duty: 1, phase: 0 } });
    for (const module of ship.inventory) if (module.type === "sensor") module.mission = S.clone(ship.systems.sensor);
  }
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  await B.enter(w, S, [["a-1", "b-1"]]);
  const a = w.ships.find(ship => ship.id === "a-1"), framed = [], rt = runtime();
  rt.beforeExecutionReview = () => { if (framed.length < 8) framed.push([F.snapshot(a), F.snapshot(a)]); };
  await B.advance(w, S, 12, rt);
  assert.ok(w.contactBubbles.groups.some(group => group.members.length > 1), "fixture settles a shared bubble");
  assert.ok(Object.keys(a.receivedIntel.seen).length, "fixture delivers evidence");
  C.assign(a, { ...C.standingOrders(), authority: { flightModes: ["coast", "burn"], systems: [] } });
  const authoritative = () => JSON.stringify({ bubbles: w.contactBubbles,
    ships: w.ships.map(ship => [ship.id, ship.receivedIntel?.seen, ship.receivedIntel?.contacts, F.snapshot(ship)]) });
  const pictures = () => w.contactBubbles.groups.map(group => group.picture);
  const membership = () => [...w.contactBubbles.membership];
  const before = authoritative(), picturesBefore = pictures(), membershipBefore = membership();
  const packet = { ...C.observation(w, S, a), standingOrders: a.captain.program, actions: [] };
  const tools = C.decisionTools(w, S, a, packet), orders = { flight: { mode: "coast" } };
  await tools.validate(orders);
  await tools.preview(orders);
  assert.deepEqual(membership(), membershipBefore);
  assert.equal(authoritative(), before);
  pictures().forEach((picture, i) => assert.equal(picture, picturesBefore[i], "validation never rebinds real pictures"));
  B.discard(w);
  // In-frame snapshots share one frozen list and record per settlement projection.
  const [first, second] = framed.find(([snap]) => snap.contacts.some(c => Object.isFrozen(c.measurement))) || [];
  assert.ok(first, "fixture snapshots a settlement projection");
  const index = first.contacts.findIndex(c => Object.isFrozen(c.measurement)), contact = first.contacts[index];
  assert.equal(second.contacts, first.contacts);
  assert.ok(Object.isFrozen(contact));
  assert.throws(() => { contact.ownerId = "edited"; }, TypeError);
  assert.throws(() => { contact.measurement.epoch = -1; }, TypeError);
});
