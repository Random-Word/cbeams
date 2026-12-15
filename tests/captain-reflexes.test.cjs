"use strict";
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js"), O = require("../captain-orders.js");
const R = require("../captain-reflexes.js"), F = require("../fleet-intelligence.js");
const P = require("../play-state.js"), Commands = require("../play-commands.js");
const Law = require("../spectral-law.js");
const { flightResponse } = require("../mission-ledger.cjs");
function qualityFixture(actions = ["hold-fire"], extra = {}) {
  const f = fixture({ drive: 2, laser: 2, sensor: 1 });
  const ids = f.ship.inventory.filter(m => m.type === "laser").map(m => m.id);
  const program = install(f, "fire-quality", { moduleIds: [ids[0]], actions, probabilityFloor: .22, belowSeconds: 2,
    ...(actions.includes("range") ? { sensorModuleIds: f.ship.inventory.filter(m => m.type === "sensor").map(m => m.id) } : {}), ...extra });
  const packet = C.observation(f.w, S, f.ship);
  packet.standingOrders = program;
  const target = { ...track("local37"), x: 1800, positionSigma: 1.7,
    fireControl: { evaluatedAt: 0, batteries: [{ moduleIds: [ids[0]], eligible: false,
      reasons: ["hit-probability-floor", "target-occluded"], blocker: { kind: "contact", id: "local36" },
      standardProbability: { value: .077, threshold: .22 } }] } };
  packet.contacts = [target];
  return { ...f, ids, program, packet, target, response: program.responses[0] };
}
test("G40 G39-derived poor/occluded fire needs consecutive receiver evaluations, named authority and an authored action", () => {
  const f = qualityFixture(), state = { responses: {} };
  let plan = R.plan(f.response, f.packet, state);
  assert.equal(plan.reason, "quality-dwell");
  state.responses[f.response.id] = { conditionState: plan.conditionState };
  f.packet.time = 2; f.target.fireControl.evaluatedAt = 2;
  plan = R.plan(f.response, f.packet, state);
  assert.equal(plan.value.probability, .077);
  assert.deepEqual(plan.orders.moduleMissions, { [f.ids[0]]: { enabled: false } });
  assert.equal(plan.orders.moduleMissions[f.ids[1]], undefined);
  assert.equal(plan.value.action, "hold-fire");
  const snapshot = JSON.stringify(state); R.rehearsal(f.program, f.packet, state, O);
  assert.equal(JSON.stringify(state), snapshot, "preview cannot advance the dwell");
  f.packet.time = 5; f.target.fireControl.evaluatedAt = 5;
  assert.equal(R.plan(f.response, f.packet, state).reason, "quality-dwell", "unobserved gaps reset persistence");
  f.packet.standingOrders = { ...f.program, authority: { ...f.program.authority, moduleMissions: false } };
  assert.equal(R.plan(f.response, f.packet, state).reason, "authority-denied");
  assert.throws(() => O.compile({ preset: "fire-quality", params: { probabilityFloor: .22, belowSeconds: 2 } }, f.ship),
    e => e.code === "CAPTAIN_PROGRAM" && /actions/.test(e.field));
});
test("G40 quality actions retask manual cues and respect priority, ally provenance and the lateral envelope", () => {
  const f = qualityFixture(["range", "next-target", "hold-fire"], {
    contactIds: ["local37", "next"], cooldown: 1 });
  const sensor = f.ship.inventory.find(m => m.type === "sensor");
  f.response.fireQuality.sensorModuleIds = [sensor.id];
  Object.assign(f.packet.own.systems.sensor, { mode: "track", targetId: "prior", schedule: { period: 4, duty: .25, phase: 1 } });
  f.packet.own.systemOwners = { sensor: { mode: { kind: "commander" }, targetId: { kind: "commander" } } };
  const next = { ...track("next"), x: 1900, fireControl: { evaluatedAt: 2, batteries: [{
    moduleIds: [f.ids[0]], eligible: true, reasons: [], standardProbability: { value: .66, threshold: .22 } }] } };
  // The next contact is outside the current explicit intent, but inside the authored replacement list.
  f.packet.own.inventory.find(m => m.id === f.ids[0]).mission = { mode: "track", targetId: "local37" };
  f.packet.contacts.push(next); f.packet.time = 2; f.target.fireControl.evaluatedAt = 2;
  const review = { responses: { [f.response.id]: { conditionState: { since: 0, lastAt: 1 } } } };
  const plan = R.plan(f.response, f.packet, review);
  assert.equal(plan.value.action, "range");
  assert.equal(plan.orders.systems.sensor.groups[0].targetId, "local37");
  assert.equal(plan.orders.systems.sensor.groups[0].schedule, null);
  f.response.fireQuality.actions = ["next-target"];
  assert.deepEqual(R.plan(f.response, f.packet, review).orders.moduleMissions[f.ids[0]].targetIds, ["next"]);
  f.response.fireQuality.actions = ["ally-fix"];
  f.response.fireQuality.allyIds = ["a-relay"];
  assert.equal(R.plan(f.response, f.packet, review).reason, "awaiting-authorized-delivered-ally-fix");
  next.origin = { observerId: "a-relay", trackId: "foreign-local" };
  assert.equal(R.plan(f.response, f.packet, review).orders.moduleMissions[f.ids[0]].targetId, "next");
  f.response.fireQuality.actions = ["lateral"];
  f.response.fireQuality.lateral = { side: -1, power: .5, seconds: 2, maxDisplacementKm: .01 };
  f.packet.standingOrders.authority.flightModes.push("burn");
  assert.equal(R.plan(f.response, f.packet, review).reason, "lateral-displacement-budget");
  f.response.fireQuality.lateral.maxDisplacementKm = 10;
  f.packet.own.flight = { mode: "capture" };
  assert.equal(R.plan(f.response, f.packet, review).reason, "capturing-site-held");
});
test("G40 cold hunter explains isolation, sigma, closure/range and authority; fail-closed holds bypass exhausted engagement budget", () => {
  const f = fixture({ laser: 1, sensor: 1 }), laser = f.ship.inventory.find(m => m.type === "laser");
  const sensor = f.ship.inventory.find(m => m.type === "sensor");
  const program = install(f, "cold-hunter", { isolationKm: 100, maxSigmaKm: 1, rangeKm: 1500,
    minClosingKmS: 1, sensorModuleIds: [sensor.id], maxCount: 1 });
  const packet = C.observation(f.w, S, f.ship), r = program.responses[0];
  packet.standingOrders = program;
  const candidate = { ...track("hunter-local"), vx: -2, positionSigma: .87, fireControl: {
    evaluatedAt: 0, batteries: [{ moduleIds: [laser.id], eligible: true, reasons: [], standardProbability: { value: .66 } }] } };
  packet.contacts = [candidate];
  assert.equal(R.plan(r, packet).reason, undefined, "a guard hold is an ordinary applied order even when the engage predicate is false");
  assert.equal(R.plan(r, packet).met, false);
  assert.equal(R.plan(r, packet).orders.moduleMissions[laser.id].enabled, false);
  packet.own.inventory.find(m => m.id === laser.id).mission = { enabled: false };
  packet.contacts.push({ ...track("companion"), x: 1000 });
  let plan = R.plan(r, packet);
  assert.equal(plan.met, true); assert.equal(plan.orders.moduleMissions[laser.id].enabled, true);
  assert.equal(plan.orders.systems.sensor.groups.find(g => g.moduleIds.includes(sensor.id)).active, false);
  candidate.positionSigma = 1.7;
  assert.equal(R.plan(r, packet).predicate.condition, "sigma-too-large");
  candidate.positionSigma = .87; candidate.x = 1600;
  assert.equal(R.plan(r, packet).met, false);
  candidate.x = 500; candidate.vx = 2;
  assert.equal(R.plan(r, packet).met, false);
  candidate.vx = -2;
  packet.standingOrders = { ...program, authority: { systems: [], flightModes: [] } };
  assert.equal(R.plan(r, packet).reason, "authority-denied");
  packet.standingOrders = program;
  const held = R.plan(r, packet, { responses: { [r.id]: { count: 1, threat: { id: candidate.id } } } });
  assert.equal(held.met, true, "an admitted engagement may finish after consuming its one episode");
  packet.contacts[1].x = 520;
  packet.own.inventory.find(m => m.id === laser.id).mission.enabled = true;
  const stopped = R.plan(r, packet, { responses: { [r.id]: { count: 1, at: 0 } } });
  assert.equal(stopped.orders.moduleMissions[laser.id].enabled, false);
  assert.equal(stopped.guardHold, true);
  assert.equal(R.plan(r, packet).predicate.condition, "no-isolated-contact",
    "an ambiguous delivered companion still prevents a false claim of isolation");
  packet.contacts[1].x = 1000; candidate.measurementEpoch = -20; candidate.deliveredAt = packet.time;
  assert.equal(R.plan(r, packet).met, false, "a recent relay never freshens the original measurement");
});
test("G40 production quality dwell holds only authored lasers, records before applying, and restores without overwriting newer edits", async () => {
  const f = fixture({ drive: 2, laser: 2, sensor: 1 }), lasers = f.ship.inventory.filter(m => m.type === "laser");
  install(f, "fire-quality", { moduleIds: [lasers[0].id], probabilityFloor: .22, belowSeconds: 2,
    actions: ["hold-fire"], duration: 3, cooldown: 5 });
  let providers = 0, persisted = 0;
  f.runtime.strategy = { id: "quality-is-prepared", version: "1", coreReflexes: true, async decide(packet) {
    if (packet.own.id === f.ship.id) { providers++; throw Error("Unexpected provider"); }
    return { kind: "continue" };
  } };
  const enabled = m => Commands.moduleSettings(f.ship, m).enabled;
  f.runtime.record = async entries => {
    if (entries.some(e => e.shipId === f.ship.id && e.decision?.actionId === "fire-quality")) {
      persisted++; assert.notEqual(enabled(lasers[0]), false);
    }
  };
  deliver(f, { ...track("local37"), x: 1800, positionSigma: 3 });
  const before = S.clone(f.w);
  const forecast = C.observation(f.w, S, f.ship).contacts[0].fireControl;
  assert.ok(forecast.estimatedHitProbability < .22 && forecast.reasons.includes("hit-probability-floor"));
  for (const at of [0, 1, 2]) await review(f, at);
  assert.equal(enabled(lasers[0]), false); assert.notEqual(enabled(lasers[1]), false);
  assert.equal(providers, 0); assert.equal(persisted, 1);
  const receipt = f.ship.captain.trace.entries.findLast(e => e.id === "fire-quality" && e.status === "applied");
  assert.ok(receipt); assert.match(JSON.stringify(receipt), /hold-fire/);
  assert.equal(f.ship.captainReview.responses["fire-quality"].count, 1);
  const replay = { w: before, ship: before.ships[0], runtime: Object.assign(C.createRuntime({
    replay: true, entries: S.clone(f.runtime.entries), strategy: C.algorithms }), { turn: 0 }) };
  for (const at of [0, 1, 2]) await review(replay, at);
  assert.deepEqual(replay.w, f.w, "the native monitoring state and recorded action replay without any provider");
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    moduleMissions: { [lasers[0].id]: { enabled: false, heading: 1 } } }] }, { assess: false });
  await review(f, 5);
  assert.equal(enabled(lasers[0]), false, "a newer commander hold survives cue expiry");
  assert.equal(Commands.moduleSettings(f.ship, lasers[0]).heading, 1);
  assert.equal(f.ship.captainReview.responses["fire-quality"].cueEndsAt, undefined);
});
test("G40 timed ranging scopes group changes to named sensors and restores the original acquisition without a provider", async () => {
  const f = fixture({ drive: 2, laser: 1, sensor: 2 }), sensors = f.ship.inventory.filter(m => m.type === "sensor");
  const sensor = { id: "search", name: "Search", moduleIds: sensors.map(m => m.id), mode: "fixed",
    heading: 1, width: 1.2, focusWidth: .8, policy: "coverage", active: false, targetId: null };
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { sensor: { groups: [sensor] } } }] }, { assess: false });
  install(f, "fire-quality", { probabilityFloor: .22, belowSeconds: 1, actions: ["range"], duration: 2,
    sensorModuleIds: [sensors[0].id] });
  const original = S.clone(f.ship.systems.sensor), other = Commands.moduleSettings(f.ship, sensors[1]);
  deliver(f, { ...track("local37"), x: 1800, positionSigma: 3 });
  await review(f, 0); await review(f, 1);
  assert.equal(Commands.moduleSettings(f.ship, sensors[0]).targetId, "local37");
  assert.equal(Commands.moduleSettings(f.ship, sensors[0]).active, true);
  assert.deepEqual(Commands.moduleSettings(f.ship, sensors[1]), other);
  assert.equal(f.ship.captainReview.responses["fire-quality"].schemaSuspension, undefined);
  await review(f, 3);
  assert.deepEqual(f.ship.systems.sensor, original);
});
test("G40 cold installation and runtime enforce isolation, passive-before-first-fire and finite provider-free engagements", async () => {
  const f = fixture({ laser: 1, sensor: 2 }), laser = f.ship.inventory.find(m => m.type === "laser");
  const sensors = f.ship.inventory.filter(m => m.type === "sensor");
  const params = { isolationKm: 100, maxSigmaKm: 1, rangeKm: 1500, minClosingKmS: 1,
    sensorModuleIds: [sensors[0].id], maxCount: 1, cooldown: 5 };
  const view = P.commander(S.observe(f.w, "a"));
  const program = O.compile({ preset: "cold-hunter", params }, f.ship);
  const draft = Commands.compose({ phase: "orders", command: { groups: [] } },
    { shipId: f.ship.id, patch: { captain: program, ...O.presetPatch("cold-hunter", params, f.ship) } }, { own: view.own });
  assert.doesNotThrow(() => S.validateCommands(f.w, "a", draft.command, { assess: false }));
  S.applyCommands(f.w, "a", draft.command, { assess: false });
  assert.equal(Commands.moduleSettings(f.ship, laser).enabled, false);
  assert.equal(Commands.moduleSettings(f.ship, sensors[0]).active, false);
  const other = Commands.moduleSettings(f.ship, sensors[1]);
  let providers = 0; f.runtime.strategy = { id: "hunter-is-prepared", version: "1", coreReflexes: true,
    async decide(packet) {
      if (packet.own.id === f.ship.id) { providers++; throw Error("Unexpected provider"); }
      return { kind: "continue" };
    } };
  const contact = { ...track("hunter-local"), vx: -2, positionSigma: .87 };
  deliver(f, contact); await review(f, 0);
  assert.equal(f.ship.captainReview.responses["cold-hunter"].predicateTrace.latest.condition, "no-isolated-contact");
  replaceDeliveredContacts(f.w, "a", [...f.w.intel.a.contacts, { ...track("companion"), x: 1000, ownerId: f.ship.id }]);
  await review(f, 1);
  assert.equal(Commands.moduleSettings(f.ship, laser).enabled, true);
  assert.equal(Commands.moduleSettings(f.ship, laser).targetId, contact.id);
  assert.equal(f.ship.captainReview.responses["cold-hunter"].count, 1);
  replaceDeliveredContacts(f.w, "a", [f.w.intel.a.contacts[0], { ...f.w.intel.a.contacts[1], x: 520 }]);
  await review(f, 2);
  assert.equal(Commands.moduleSettings(f.ship, laser).enabled, false);
  assert.equal(f.ship.captainReview.responses["cold-hunter"].count, 1);
  assert.equal(f.ship.captainReview.responses["cold-hunter"].predicateTrace.latest.met, false);
  assert.deepEqual(Commands.moduleSettings(f.ship, sensors[1]), other);
  f.ship.fireLedger = { ...f.ship.fireLedger, lastFireAt: 1.5 };
  await review(f, 3);
  assert.equal(f.ship.captainReview.responses["cold-hunter"].conditionState.fired, true,
    "actual own fire, not an enabled weapon or an inferred enemy pulse, releases the passive guard");
  assert.equal(Commands.moduleSettings(f.ship, sensors[0]).active, false, "release does not auto-activate");
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    ...R.sensorOrders(f.ship, [sensors[0].id], { active: true }) }] }, { assess: false });
  await review(f, 4);
  assert.equal(Commands.moduleSettings(f.ship, sensors[0]).active, true, "the fired guard no longer overrides explicit activation");
  assert.equal(providers, 0);
});
test("G40 a commander replacement cue immediately supersedes an implicit temporary fire-quality group", async () => {
  const f = fixture({ drive: 2, laser: 1, sensor: 1 }), sensor = f.ship.inventory.find(m => m.type === "sensor");
  install(f, "fire-quality", { probabilityFloor: .22, belowSeconds: 1, actions: ["range"], duration: 2,
    sensorModuleIds: [sensor.id] });
  deliver(f, { ...track("local37"), x: 1800, positionSigma: 3 });
  await review(f, 0); await review(f, 1);
  assert.equal(Commands.moduleSettings(f.ship, sensor).targetId, "local37");
  replaceDeliveredContacts(f.w, "a", [...f.w.intel.a.contacts, { ...track("replacement", 1), ownerId: f.ship.id }]);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    systems: { sensor: { mode: "track", targetId: "replacement" } } }] }, { assess: false });
  assert.equal(Commands.moduleSettings(f.ship, sensor).targetId, "replacement");
  await review(f, 3);
  assert.equal(Commands.moduleSettings(f.ship, sensor).targetId, "replacement");
});
test("G40 a scoped ranging reflex replaces a manual module cue and schedule, then restores both", async () => {
  const f = fixture({ drive: 2, laser: 1, sensor: 2 }), sensors = f.ship.inventory.filter(m => m.type === "sensor");
  const groups = [{ id: "range", name: "Ranging", moduleIds: [sensors[0].id], mode: "track", targetId: "protected",
    heading: .1, width: .12, focusWidth: .12, active: true, policy: "coverage" },
  { id: "search", name: "Search", moduleIds: [sensors[1].id], mode: "fixed", targetId: null,
    heading: 1, width: 1.2, focusWidth: .8, active: true, policy: "coverage" }];
  deliver(f, track("protected"));
  const schedule = { period: 4, duty: .25, phase: 1 };
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { sensor: { groups } },
    moduleMissions: { [sensors[0].id]: { heading: .25, schedule } } }] }, { assess: false });
  const original = S.clone(f.ship.systems.sensor);
  const program = install(f, "range-the-shooter", { groupIds: ["range"], duration: 5, maxCount: 1 });
  const warning = C.programWarnings(f.ship, program).find(row => row.code === "CAPTAIN_SCHEDULE_OVERRIDE");
  assert.deepEqual(warning.moduleIds, [sensors[0].id]);
  assert.deepEqual(warning.schedule, schedule);
  assert.throws(() => O.compile({ preset: "range-the-shooter", params: { groupIds: ["missing"] } }, f.ship),
    error => error.code === "CAPTAIN_PROGRAM" && /groupIds/.test(error.field));
  const missing = C.observation(f.w, S, f.ship); missing.standingOrders = program;
  missing.own.systems.sensor.groups[0].id = "replacement";
  const unavailable = R.plan(program.responses[0], missing);
  assert.equal(unavailable.reason, "authorized-sensor-group-unavailable");
  assert.equal(unavailable.orders, undefined, "a missing authorization cannot widen to the remaining search group");
  beam(f, 0, .4); await review(f, 0);
  const ranged = Commands.moduleSettings(f.ship, sensors[0]);
  assert.equal(ranged.heading, .4);
  assert.equal(ranged.targetId, null);
  assert.deepEqual(ranged.schedule, { period: 2, duty: .5, phase: 0 });
  assert.deepEqual(Commands.moduleSettings(f.ship, sensors[1]),
    Object.fromEntries(Object.entries(groups[1]).filter(([key]) => !["id", "name", "moduleIds"].includes(key))));
  const timeline = P.inspect(P.commander(S.observe(f.w, "a")), { kind: "ship", id: f.ship.id, facet: "captain-timeline" }).data;
  assert.match(JSON.stringify(timeline), /through-group/);
  assert.match(JSON.stringify(timeline), /range-the-shooter/);
  assert.equal(sensors[1].taskLayers, undefined, "carried-through search groups do not become response-owned");
  await review(f, 5);
  assert.deepEqual(f.ship.systems.sensor, original);
});
test("G40 a same-order group wins over the hull default without blocking either setting", async () => {
  for (const withShield of [false, true]) {
    const f = fixture({ sensor: 1, shield: 1 }), sensor = f.ship.inventory.find(m => m.type === "sensor");
    const group = { id: "range", name: "Range", moduleIds: [sensor.id], mode: "fixed",
      heading: .1, width: .4, focusWidth: .4, active: true, policy: "coverage" };
    S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: {
      sensor: { groups: [group] }, shield: { enabled: false } } }] }, { assess: false });
    const program = O.compile({ responses: [{ id: "group-bearing", when: "incoming-beams", description: "Cue the bearing.",
      orders: { systems: { sensor: { heading: 1, groups: [group] }, ...(withShield ? { shield: { enabled: true } } : {}) } } }] }, f.ship);
    C.assign(f.ship, program);
    beam(f, 0); await review(f, 0);
    assert.equal(Commands.moduleSettings(f.ship, sensor).heading, .1);
    assert.equal(f.ship.systems.shield.enabled, withShield, JSON.stringify(f.runtime.entries.findLast(e => e.shipId === f.ship.id)?.error));
    const receipt = f.ship.captain.trace.entries.findLast(row => row.id === "group-bearing" && row.status === "applied");
    assert.equal(receipt.receipt.evidenceAt, 0);
    assert.ok(receipt.receipt.appliedFields.includes("systems.sensor.heading"));
    assert.equal(f.ship.captainReview.responses["group-bearing"].at, 0);
    assert.equal(f.ship.systems.sensor.heading, 1);
  }
});
test("G40 whole-system retasking reaches existing groups; explicit conflicting group/module writers name their actual winner", () => {
  const f = fixture({ sensor: 1, laser: 1 }), sensor = f.ship.inventory.find(m => m.type === "sensor");
  const laser = f.ship.inventory.find(m => m.type === "laser");
  f.ship.systems.sensor.groups = [{ id: "range", moduleIds: [sensor.id], mode: "fixed", heading: 0 }];
  const through = { id: "retask", orders: { systems: { sensor: { heading: 1 } } } };
  assert.ok(Commands.responseWriteRoutes(f.ship, through).every(row => row.status === "through-group"));
  const conflict = { id: "conflict", orders: { systems: { sensor: { heading: 1,
    groups: [{ id: "replacement", moduleIds: [sensor.id], mode: "fixed", heading: 2 }] }, laser: { enabled: true } },
    moduleMissions: { [laser.id]: { enabled: false } } } };
  const rows = Commands.responseWriteRoutes(f.ship, conflict).filter(row => row.status === "same-order-override");
  assert.equal(rows.find(row => row.moduleId === sensor.id).owner.scope, "group:replacement");
  assert.equal(rows.find(row => row.moduleId === laser.id).owner.scope, `module:${laser.id}`);
  assert.ok(rows.every(row => row.owner.kind === "captain-response" && row.owner.id === "conflict"));
});
test("authorized AI hull writes replace commander sensor tasks and exact shield settings", async () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1, sensor: 1 });
  const sensor = f.ship.inventory.find(m => m.type === "sensor"), shield = f.ship.inventory.find(m => m.type === "shield");
  const schedule = { period: 4, duty: .25, phase: 1 };
  const groups = [{ id: "survey", name: "Survey", moduleIds: [sensor.id], mode: "track", heading: 1,
    width: 1, focusWidth: .5, active: true, schedule, policy: "coverage", targetId: "survey-target" }];
  deliver(f, track("survey-target"));
  const program = O.compile({ orders: "Retask sensing and protection when needed.",
    authority: { flightModes: [], systems: ["sensor", "shield"], moduleMissions: false } }, f.ship);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], captain: program,
    systems: { sensor: { groups } },
    moduleMissions: { [shield.id]: { enabled: false, strategy: "cycle", schedule } } }] }, { assess: false });
  const directive = S.clone(f.ship.captain.fleetDirective);
  const decision = { kind: "propose", orders: { systems: {
    sensor: { mode: "fixed", targetId: null, heading: .5, active: false, schedule: null },
    shield: { enabled: true, strategy: "steady" } } } };
  f.runtime.strategy = { id: "test-captain", version: "1", async decide(packet) {
    return packet.own.id === f.ship.id ? decision : { kind: "continue" };
  } };
  await review(f, 0);
  assert.equal(f.runtime.entries.findLast(e => e.shipId === f.ship.id)?.status, "decided",
    JSON.stringify(f.runtime.entries.findLast(e => e.shipId === f.ship.id)?.error));
  assert.deepEqual(f.ship.systems.sensor.groups[0], { ...groups[0], ...decision.orders.systems.sensor });
  assert.equal(Commands.moduleSettings(f.ship, shield).enabled, true);
  assert.equal(Commands.moduleSettings(f.ship, shield).strategy, "steady");
  assert.deepEqual(Commands.moduleSettings(f.ship, shield).schedule, schedule, "unwritten fields stay installed");
  assert.deepEqual(f.ship.captain.fleetDirective, directive);
  const packet = { ...C.observation(f.w, S, f.ship), standingOrders: program };
  assert.throws(() => C.authorize({ kind: "propose", orders: { moduleMissions: { [shield.id]: { enabled: false } } } }, packet),
    { code: "CAPTAIN_AUTHORITY" });
});
test("shield-on-fire replaces exact shield settings and restores them after quiet", async () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 });
  const shield = f.ship.inventory.find(m => m.type === "shield");
  const schedule = { period: 4, duty: .25, phase: 1 };
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    moduleMissions: { [shield.id]: { enabled: false, strategy: "cycle", heading: 1, width: 1, schedule } } }] }, { assess: false });
  const prior = Commands.moduleSettings(f.ship, shield);
  install(f, "shield-on-fire", { shieldMode: "steady", clearSeconds: 20 });
  beam(f, 0, .4);
  await review(f, 0);
  assert.deepEqual(Commands.moduleSettings(f.ship, shield), { ...prior, enabled: true, strategy: "steady", heading: .4 });
  await review(f, 21);
  assert.deepEqual(Commands.moduleSettings(f.ship, shield), prior);
});
test("G38 lost or transferred hardware degrades coverage without rewriting programs; prune is an explicit validated edit", async () => {
  const f = fixture({ drive: 2, sensor: 1, shield: 1 });
  const program = install(f, ["hold-site", "range-the-shooter"]);
  const original = S.clone(program), sensor = f.ship.inventory.find(m => m.type === "sensor");
  await review(f, 0); sensor.hp = 0; await review(f, 1);
  assert.deepEqual(f.ship.captain.program, original);
  const view = P.commander(S.observe(f.w, "a"));
  const { orders } = require("../order-tool-registry.cjs").planning({ commitFields: {}, duration: Commands.command.properties.duration });
  const context = { pruneCaptainCorrection: orders.pruneCaptain };
  const coverage = P.inspect(view, { kind: "ship", id: f.ship.id, facet: "effective-captain" }, context).data.coverage;
  assert.equal(coverage.eligible, original.responses.length - 1);
  assert.ok(coverage.unavailable.some(r => r.id === "range-the-shooter" && r.reason === "no-live-sensor"));
  const warning = P.situation(view, context).notices.captainCoverage.rows[0];
  assert.equal(warning.code, "CAPTAIN_COVERAGE_DEGRADED");
  const brief = P.decisionBriefing(view).state;
  assert.equal(brief.notices.captainCoverage.rows[0].shipId, f.ship.id);
  assert.equal(P.situationSummary(P.decisionSituation(view)).notices.captainCoverage.rows[0].code, "CAPTAIN_COVERAGE_DEGRADED");
  for (const source of [coverage, warning]) {
    assert.equal(source.correctiveCall.tool, orders.name);
    orders.validate(source.correctiveCall.arguments);
  }
  const [prune] = orders.decode(coverage.correctiveCall.arguments).steps;
  const corrected = Commands.compose({ phase: "orders", command: { groups: [] } }, prune, { own: view.own });
  assert.ok(!corrected.command.groups[0].captain.responses.some(r => r.ranging));
  assert.doesNotThrow(() => S.validateCommands(f.w, "a", corrected.command, { assess: false }));
  assert.deepEqual(f.ship.captain.program, original, "a suggestion/edit does not install itself");
  const call = prune;
  const reordered = Commands.compose({ phase: "orders", command: { groups: [] } },
    { ...call, patch: { pruneCaptain: true, captain: original } }, { own: view.own });
  assert.deepEqual(reordered.command.groups[0].captain, corrected.command.groups[0].captain,
    "explicit prune applies to the final staged program, independent of patch field ordering");
  sensor.hp = sensor.maxHp; await review(f, 2);
  assert.equal(O.liveCoverage(f.ship.captain.program, f.ship).degraded, false);
  install(f, "evade-on-fire");
  const saved = S.clone(f.ship.captain.program);
  S.applyCommands(f.w, "a", { groups: [], reconfigure: [{ kind: "separate", shipId: f.ship.id,
    childId: "a-tender-drive", moduleIds: f.ship.inventory.filter(m => m.type === "drive").map(m => m.id) }] }, { assess: false });
  await review(f, 3);
  assert.deepEqual(f.ship.captain.program, saved);
  assert.equal(O.liveCoverage(saved, f.ship).eligible, 0);
  assert.ok(f.ship.captain.capabilityRecovery.missing.includes("drive"));
  const child = P.inspect(P.commander(S.observe(f.w, "a")), { kind: "ship", id: "a-tender-drive", facet: "effective-captain" });
  assert.equal(child.data.coverage.prepared, 0, "a split child's default model coverage is not a prepared reflex");
});
test("G38 exact-module reflexes become ineligible on transfer even when another module preserves the capability", () => {
  const f = fixture({ drive: 2, sensor: 2 }), module = f.ship.inventory.find(m => m.type === "sensor");
  const program = O.compile({ responses: [{ id: "exact", when: "incoming-beams", description: "Cue this sensor.",
    orders: { moduleMissions: { [module.id]: { active: true } } } }] }, f.ship);
  f.ship.inventory = f.ship.inventory.filter(m => m !== module);
  assert.equal(O.liveCoverage(program, f.ship).eligible, 0);
  assert.equal(O.liveCoverage(program, f.ship).unavailable[0].id, "exact");
});
test("G38 G37-derived three-module scout and shield reflex actuate at the next fast review without a provider", async () => {
  const measurements = [];
  for (const preset of ["evade-on-fire", "shield-on-fire"]) {
    const f = fixture(preset === "evade-on-fire" ? { drive: 2, sensor: 1 } : { drive: 2, sensor: 1, shield: 1, laser: 1 });
    const p = O.compile({ preset }, f.ship);
    C.assign(f.ship, { ...p, reviewSeconds: 300, watch: { verbs: [], points: [], decisionSeconds: 300, escalations: [] } });
    let providerCalls = 0;
    f.runtime.strategy = { id: "g38-provider-must-not-run-reflex", version: "1", coreReflexes: true,
      async decide(packet) { if (packet.own.id === f.ship.id) { providerCalls++; assert.equal(packet.actions.length, 0); } return { kind: "continue" }; } };
    await review(f, 650.75);
    const before = providerCalls, receivedAt = 650.853;
    beam(f, receivedAt, .4);
    const begin = performance.now(); await review(f, 651);
    const entry = f.runtime.entries.find(e => e.shipId === f.ship.id && e.time === 651);
    assert.equal(entry.status, "decided");
    assert.equal(entry.routing.reason, "reflex-first");
    assert.equal(entry.routing.conversationInvoked, false);
    assert.equal(providerCalls, before);
    if (preset === "evade-on-fire") assert.equal(f.ship.flight.mode, "burn");
    else assert.equal(f.ship.inventory.find(m => m.type === "shield").mission.heading, .4);
    assert.ok(!f.ship.captain.pending);
    measurements.push({ preset, receivedAt, appliedAt: entry.time, simulatedLatencySeconds: +(entry.time - receivedAt).toFixed(3),
      reviewResidenceMs: +(performance.now() - begin).toFixed(3), providerCalls: providerCalls - before });
    assert.ok(entry.time - receivedAt <= .5);
  }
  console.log("G38_FAST_PATH_LATENCY", JSON.stringify(measurements));
});
test("G37 payload near-misses retain the failed authored gate without changing admission", () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 });
  const program = install(f, "payload-defense", { minConfidence: .6 });
  const contact = payload({ bands: { warhead: { state: "weak", confidence: .43, snr: 2.824, epoch: 0 } } });
  const packet = payloadPacket(f, contact), before = JSON.stringify(packet);
  const planned = R.plan(program.responses[0], packet);
  assert.equal(planned.met, false);
  assert.equal(planned.reason, "payload-band-gate");
  assert.equal(planned.predicate.nearMisses[0].contactId, contact.id);
  assert.ok(Math.abs(planned.predicate.nearMisses[0].actual.confidence - .43) < .001);
  assert.equal(planned.predicate.nearMisses[0].threshold.minConfidence, .6);
  assert.equal(JSON.stringify(packet), before);
  for (const [patch, condition] of [
    [{ x: 1200 }, "range"], [{ vx: 10 }, "closing-speed"], [{ vx: -1 }, "time-to-closest-approach"],
    [{ y: 300 }, "miss-distance"], [{ measurementEpoch: -20 }, "measurement-age"],
  ]) {
    const diagnostics = [], p = payloadPacket(f, payload(patch));
    assert.deepEqual(R.payloadThreats(p, R.payloadDefaults, diagnostics), []);
    assert.equal(diagnostics[0].condition, condition);
  }
  const many = { ...packet, contacts: Array.from({ length: 30 }, (_, i) => ({ ...contact, id: `own-${i}` })) };
  const misses = []; R.payloadThreats(many, { ...R.payloadDefaults, minConfidence: .6 }, misses);
  assert.equal(misses.length, 8); assert.equal(misses.omitted, 22);
});
test("G37 payload misses persist in the existing journal and only the latest turn's own report", async () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 });
  install(f, "payload-defense", { minConfidence: .6 });
  deliver(f, payload({ bands: { warhead: { state: "weak", confidence: .43, snr: 2.824, epoch: 0 } } }));
  await review(f, 0);
  const trace = f.ship.captain.trace.entries.find(e => e.id === "payload-defense" && e.status === "skipped");
  assert.equal(trace.inputs.predicate.nearMisses[0].contactId, "pay");
  const observation = S.observe(f.w, "a");
  observation.turnReport = { startTime: 0 };
  const report = P.situation(P.commander(observation)).ships.find(s => s.id === f.ship.id).captainTriggerMisses;
  assert.equal(report.rows[0].responseId, "payload-defense");
  assert.equal(report.rows[0].condition, "payload-band-gate");
  const data = P.inspect(P.commander(observation), { kind: "ship", id: f.ship.id, facet: "effective-captain" }).data;
  assert.match(data.responses[0].threshold, /range<=1000km.*closing/);
  assert.equal(data.responses[0].wouldFire, false);
  assert.match(data.responses[0].writes, /laser track threat/);
  observation.turnReport.startTime = 1;
  assert.equal(P.situation(P.commander(observation)).ships[0].captainTriggerMisses, undefined);
});
test("G37 effective-captain names the group winner and one ordinary correction preserves independent groups", () => {
  const f = fixture({ drive: 2, sensor: 2, shield: 1 });
  const program = install(f, "range-the-shooter");
  const ids = f.ship.inventory.filter(m => m.type === "sensor").map(m => m.id);
  const command = { groups: [{ shipIds: [f.ship.id], captain: program, systems: { sensor: { width: .8,
    groups: ids.map((id, i) => ({ ...f.ship.systems.sensor, groups: undefined, id: `independent-${i}`, name: `Independent ${i}`,
      moduleIds: [id], width: .2 + i * .1, focusWidth: .1, policy: "coverage" })) } } }] };
  S.applyCommands(f.w, "a", command, { assess: false });
  const view = P.commander(S.observe(f.w, "a"));
  const { orders } = require("../order-tool-registry.cjs").planning({ commitFields: {}, duration: Commands.command.properties.duration });
  const effective = P.inspect(view, { kind: "ship", id: f.ship.id, facet: "effective-captain" },
    { shadowCaptainCorrection: (at, id) => orders.captainControl(at, id, undefined, "resolve-shadows") }).data;
  assert.equal(effective.directive.source.kind, "hull");
  assert.equal(effective.shadowed.find(r => r.field === "sensor.width").owner, "group:independent-0");
  assert.equal(effective.shadowed.find(r => r.field === "sensor.width").effective, .2);
  assert.equal(effective.correction.tool, orders.name);
  const [edit] = orders.decode(effective.correction.arguments).steps;
  const corrected = Commands.compose({ phase: "orders", command: { groups: [] } }, edit, { own: view.own });
  const sensor = corrected.command.groups[0].systems.sensor;
  assert.deepEqual(sensor.groups.map(g => g.moduleIds), ids.map(id => [id]));
  assert.ok(sensor.groups.every(g => g.width === .8));
  assert.equal(corrected.command.groups[0].resolveShadows, undefined);
  assert.equal(corrected.command.groups[0].captain, undefined, "a correction cannot silently replace installed reflexes");
  assert.doesNotThrow(() => S.validateCommands(f.w, "a", corrected.command, { assess: false }));
});
test("G37 regroup warns when transferred hardware changes captains and both aliases show the same receiver program", () => {
  const f = fixture({ drive: 2, sensor: 2, shield: 1 });
  const moduleIds = f.ship.inventory.filter(m => m.type === "sensor").map(m => m.id);
  S.applyCommands(f.w, "a", { groups: [], reconfigure: [{ kind: "separate", shipId: f.ship.id,
    childId: "a-reserve", moduleIds }] }, { assess: false });
  const child = f.w.ships.find(s => s.id === "a-reserve");
  f.w.time = 10;
  f.w.localCouplings = { [[f.ship.id, child.id].sort().join("|")]: { since: 0 } };
  C.assign(child, O.compile({ orders: "Keep independent acquisition on the reserve.", responses: [],
    authority: { flightModes: [], systems: ["sensor"] } }, child));
  const command = { groups: [], reconfigure: [{ kind: "dock", shipId: child.id, targetId: f.ship.id, moduleIds }] };
  const validation = S.validateCommands(f.w, "a", command, { assess: false });
  const warning = validation.warnings.find(w => w.code === "CAPTAIN_REGROUP_SHADOWED");
  assert.equal(warning.sourceShipId, child.id); assert.equal(warning.shipId, f.ship.id);
  assert.ok(warning.fields.includes("orders")); assert.equal(warning.mustSee, true);
  const docking = { groups: [], reconfigure: [{ kind: "dock", shipId: child.id, targetId: f.ship.id }] };
  const dockWarning = S.validateCommands(f.w, "a", docking, { assess: false }).warnings.find(w => w.code === "CAPTAIN_REGROUP_SHADOWED");
  assert.equal(dockWarning.applies, "at-boundary");
  const view = P.commander(S.observe(f.w, "a")), selector = { kind: "ship", facet: "effective-captain" };
  const target = P.inspect(view, { ...selector, id: f.ship.id }, { command }).data;
  assert.deepEqual(P.inspect(view, { ...selector, id: child.id }, { command }).data, target);
  assert.equal(target.shipId, f.ship.id);
  const review = P.decisionReview(view, command);
  assert.deepEqual(review.plan.rows.map(row => row[0]), [f.ship.id],
    "the planning projection applies topology once and does not keep an emptied source as a live hull");
  assert.equal(P.decisionReview(view, docking).plan.rows.length, 1, "an already-coupled full dock merges immediately");
  f.w.localCouplings = {};
  const pendingWarning = S.validateCommands(f.w, "a", docking, { assess: false }).warnings.find(w => w.code === "CAPTAIN_REGROUP_SHADOWED");
  assert.equal(pendingWarning.applies, "on-successful-docking");
  assert.match(pendingWarning.message, /current captain remains active/);
  assert.equal(P.decisionReview(P.commander(S.observe(f.w, "a")), docking).plan.rows.length, 2);
  const groupProgram = O.standingOrders();
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id, child.id], captain: groupProgram }] }, { assess: false });
  const grouped = P.commander(S.observe(f.w, "a"));
  const a = P.inspect(grouped, { ...selector, id: f.ship.id }).data;
  const b = P.inspect(grouped, { ...selector, id: child.id }).data;
  assert.equal(a.directive.source.kind, "group");
  assert.deepEqual(a.directive, b.directive); assert.deepEqual(a.authority, b.authority);
});
test("G23 weak warhead fallback needs explicit consent and bounded delivered CPA uncertainty", () => {
  const f = fixture({ drive: 2, shield: 1 });
  const contact = { ...track("weak", 0), x: 627, y: 5.2, vx: -10, vy: 0,
    positionSigma: 35.3, velocitySigma: 0,
    bands: { warhead: { state: "weak", confidence: .268, snr: 2.38, epoch: 0 } } };
  const packet = payloadPacket(f, contact, 0), c = { ...R.payloadDefaults, minConfidence: .4, missKm: 120 };
  assert.deepEqual(R.payloadThreats(packet, c), []);
  const admitted = R.payloadThreats(packet, { ...c, weakPayloadFallback: true })[0];
  assert.equal(admitted.admission, "opt-in-weak-warhead-CPA-v1");
  assert.equal(admitted.bandConfidence, .268);
  assert.equal(admitted.positionSigmaAtCPAKm, 35.3);
  for (const patch of [{ positionSigma: null }, { positionSigma: 101 }, { x: 1000 }, { y: 200 },
    { measurementEpoch: -20 }, { observations: 1 }, { layer: 0 },
    { bands: { warhead: { state: "weak", confidence: .09, epoch: 0 } } }])
    assert.deepEqual(R.payloadThreats({ ...packet, contacts: [{ ...contact, ...patch }] }, { ...c, weakPayloadFallback: true }), []);
  const program = O.compile({ preset: "payload-defense", params: { minConfidence: .4, weakPayloadFallback: true } }, f.ship);
  assert.doesNotThrow(() => Commands.validate(program, Commands.captain));
  const planned = R.plan(program.responses[0], { ...packet, standingOrders: program });
  assert.equal(planned.value.admission, "opt-in-weak-warhead-CPA-v1");
  assert.match(planned.threshold, /OR weak warhead/);
});
test("G23 CURRENT opens with the effective-order diff, scoped owners, native auto and physical admission", () => {
  const f = fixture({ drive: 2, shield: 1, sensor: 1 });
  const program = install(f, "range-the-shooter", { duration: 5 });
  const sensor = f.ship.inventory.find(m => m.type === "sensor");
  Object.assign(f.ship.systems.sensor, { mode: "auto", width: .3 });
  sensor.missionOwners = { width: { kind: "reflex", id: "range-the-shooter", at: 0 } };
  const view = P.commander(S.observe(f.w, "a")), saved = structuredClone(view.source);
  const result = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "current" },
    { command: { groups: [{ shipIds: [f.ship.id], systems: { sensor: { width: .8 } }, captain: program }] } });
  const row = result.data[0];
  assert.match(row[0], /EFFECTIVE ORDER DIFF/);
  assert.match(JSON.stringify(row[1]), /reflex:range-the-shooter/);
  assert.ok(row[2].diff.rows.some(r => r.field === "sensor.width" && r.effective === .3));
  assert.equal(row[2].nativeAuto.count, 1);
  assert.equal(row[3].rows[0].id, "range-the-shooter");
  assert.equal(row[4].conditions.rows[0].duration, 5);
  assert.match(JSON.stringify(row[7]), /rechecked at trigger/);
  assert.ok(result.fields && result.next);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
  assert.deepEqual(view.source, saved);
});
test("G23 empty incoming-fire responses identify a concrete writable shield field", () => {
  const f = fixture({ drive: 2, shield: 1 }), program = O.compile({ preset: "hold-site" }, f.ship);
  for (const orders of [{}, { systems: { shield: {} } }]) {
    program.responses[0].orders = orders;
    assert.throws(() => C.validateProgram(program), error =>
      error.issues.some(issue => /strategy:'steady'/.test(issue.recovery) && /shield-on-fire/.test(issue.recovery)));
  }
});
function fixture(modules = { drive: 2, laser: 1, sensor: 1, warhead: 1 }, options = {}) {
  const w = S.create(1573, 12, { rulesVersion: 21, ...options });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = modules;
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0];
  for (const [i, s] of w.ships.entries()) {
    Object.assign(s, { layer: 2, x: i * 100000, y: 0, vx: 0, vy: 0 });
    s.systems.shield.enabled = false;
    F.ensure(s);
  }
  return { w, ship, runtime: Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 }) };
}
const track = (id = "local", epoch = 0) => ({ id, kind: "track", layer: 2, x: 500, y: 0, vx: 0, vy: 0,
  observations: 10, epoch, measurementEpoch: epoch, deliveredAt: epoch, positionSigma: .001, velocitySigma: 0 });
function install(f, preset, params = {}) {
  const p = O.compile({ preset, params }, f.ship);
  assert.doesNotThrow(() => C.validateProgram(p));
  assert.doesNotThrow(() => Commands.validate(p, Commands.captain));
  C.assign(f.ship, p);
  return p;
}
async function review(f, time) {
  f.w.time = time;
  F.settleBubbles(f.w);
  return C.review(f.w, S, f.runtime);
}
function beam(f, time, bearing = .4) {
  S.record(f.w, "combat-light-received", { side: f.ship.side, shipId: f.ship.id,
    time, incidenceBearing: bearing, incidenceBearingSigma: .01, energy: 1 });
}
test("withdraw-on-fire opens range on own damage or low reserve without a saved-flight return", async () => {
  for (const trigger of ["damage", "shield-low"]) {
    const f = fixture({ drive: 2, shield: 2 });
    const shields = f.ship.inventory.filter(m => m.type === "shield");
    Object.assign(f.ship.systems.shield, { enabled: true, mode: "fixed", heading: 0, width: Math.PI });
    for (const bank of shields) bank.shieldCharge = S.SENSOR.shieldCapacity;
    install(f, "withdraw-on-fire", { evadeSeconds: 10, shield: false,
      ...(trigger === "shield-low" ? { shieldFraction: .25, shieldBasis: "any-facing" } : {}) });
    await review(f, 0);
    beam(f, .5, 0);
    if (trigger === "damage") f.ship.inventory.find(m => m.type === "drive").hp -= 1;
    else {
      shields[0].shieldCharge *= .1;
      assert.ok(O.shieldFraction(f.ship, S.SENSOR) > .25, "one depleted facing bank does not imply low aggregate");
    }
    await review(f, .5);
    assert.equal(f.ship.flight.mode, "burn");
    assert.ok(Math.cos(f.ship.flight.heading) < -.99, "burn points away from incoming fire");
    const departure = f.ship.flightRevision;
    await review(f, 60);
    assert.equal(f.ship.flightRevision, departure, "withdrawal never reapplies the saved route");
    assert.equal(f.w.events.some(e => e.type === "captain-return-armed"), false);
  }
});
test("evade-on-fire defaults to a lateral jink and accepts one-way lateral or opening burns", async () => {
  for (const params of [{}, { return: false }, { direction: "away", return: false }]) {
    const f = fixture({ drive: 2 });
    install(f, "evade-on-fire", params);
    await review(f, 0); beam(f, 1, 0); await review(f, 1);
    assert.equal(f.ship.flight.mode, "burn");
    assert.ok(params.direction === "away" ? Math.cos(f.ship.flight.heading) < -.99 : Math.abs(Math.cos(f.ship.flight.heading)) < .01);
    const revision = f.ship.flightRevision;
    await review(f, 12);
    if (params.return === false) assert.equal(f.ship.flightRevision, revision);
    else assert.equal(f.ship.flight.mode, "coast");
  }
});
test("escape-on-pickup acts immediately on the own capture slot and does not repeat for retained cargo", async () => {
  const f = fixture({ drive: 2, capture: 1 });
  const body = f.w.bodies.find(b => b.parentId);
  const pose = S.bodyPose(f.w.bodies, body.id, 0);
  const radial = Math.atan2(pose.y, pose.x);
  const gap = body.radius * 5 + 150;
  Object.assign(f.ship, { layer: 0, x: pose.x - gap * Math.cos(radial), y: pose.y - gap * Math.sin(radial),
    vx: pose.vx, vy: pose.vy, flight: { mode: "coast" } });
  const program = install(f, "escape-on-pickup");
  assert.deepEqual(program.authority.flightModes, ["escape"]);
  const slot = f.ship.inventory.find(m => m.type === "capture");
  const relic = f.w.relics?.[0] || f.w.relic;
  await review(f, 0);
  f.ship.carryingRelic = true;
  await review(f, .5);
  assert.notEqual(f.ship.flight.mode, "escape", "a cached cargo flag is not inventory");
  Object.assign(relic, { kind: "carried", moduleId: slot.id });
  const packet = C.observation(f.w, S, f.ship);
  packet.standingOrders = program;
  const plan = R.plan(program.responses[0], packet);
  assert.ok(plan.orders, plan.reason);
  const heading = plan.orders.flight.heading;
  assert.ok(Math.cos(heading - radial) > 0, "heading still opens radially outward");
  assert.ok(gap * Math.abs(Math.sin(heading - radial)) > body.radius, "direct radial ray would hit the public body");
  await review(f, 1);
  assert.equal(f.ship.flight.mode, "escape", "pickup forces review before the five-second routine cadence");
  const revision = f.ship.flightRevision;
  await review(f, 1.5);
  assert.equal(f.ship.flightRevision, revision);
  assert.equal(f.ship.captainReview.responses["escape-on-pickup"].count, 1);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: { mode: "coast" } }] }, { assess: false });
  await review(f, 2);
  assert.equal(f.ship.flight.mode, "coast", "a commander retask does not create another pickup");
  relic.kind = "loose";
  await review(f, 2.5);
  relic.kind = "carried";
  await review(f, 3);
  assert.equal(f.ship.flight.mode, "escape", "a fresh pickup re-arms the same physical slot");
});
test("withdraw shield cue retasks manual facing while its default leaves posture unchanged", () => {
  for (const shield of [undefined, true, false]) {
    const f = fixture({ drive: 2, shield: 1 });
    const program = install(f, "withdraw-on-fire", shield === undefined ? {} : { shield });
    const packet = C.observation(f.w, S, f.ship);
    packet.standingOrders = program;
    packet.own.systems.shield = { enabled: true, mode: "fixed", heading: 1.2, strategy: "steady", width: Math.PI };
    packet.own.systemOwners = { shield: { heading: { kind: "commander" } } };
    packet.own.incomingBeams = { groups: [{ bearing: 0, lastAt: 0 }] };
    const response = program.responses.find(r => r.steadyShield);
    if (shield === false) assert.equal(response, undefined);
    else if (shield === true) assert.equal(Object.values(R.plan(response, packet).orders.moduleMissions)[0].heading, 0);
    else assert.deepEqual(Object.values(R.plan(response, packet).orders.moduleMissions)[0], { mode: "fixed", heading: 0 });
  }
});
test("captain rehearsal discloses a proposed shield posture override without changing commander orders", () => {
  const f = fixture({ drive: 2, shield: 1, laser: 1, sensor: 1 });
  const program = install(f, "armed-escort");
  const command = { groups: [{ shipIds: [f.ship.id], systems: { shield: { strategy: "steady" }, laser: { enabled: false } } }] };
  const view = P.commander(S.observe(f.w, "a"));
  for (const facet of ["policy", "rehearsal"]) {
    const preview = P.inspect(view, { kind: "officers", id: f.ship.id, facet }, { command }).data;
    assert.deepEqual(preview.effectivePreview.armedReflexes.map(r => [r.id, r.trigger, r.flightChanging]),
      program.responses.map(r => [r.id, r.when, false]));
    assert.deepEqual(preview.conflicts.map(c => c.field), ["systems.shield.strategy", "systems.laser.enabled"]);
    assert.match(preview.conflicts[1].effect, /does not re-enable/);
  }
  const capture = fixture({ drive: 2, capture: 1 });
  const held = install(capture, "withdraw-on-fire");
  assert.equal(O.effectivePreview(held, capture.ship).conflicts[0].field, "params.allowFlightChange");
  assert.deepEqual(held.authority.flightModes, []);
});
function deliver(f, contact) {
  replaceDeliveredContacts(f.w, "a", [{ ...contact, ownerId: f.ship.id }]);
}
function captureTrack(id, epoch, extra = {}) {
  const snr = Array(Law.BAND_COUNT).fill(0), band = Law.bandOf("capture");
  snr[band] = 12;
  return { ...track(id, epoch), bands: Law.fuseBands(null, { snr, present: 1 << band, theta: 3 }, epoch, 16), ...extra };
}
test("G20 ranging can select the manually cued group without disturbing independent search", async () => {
  const f = fixture({ drive: 2, sensor: 2 }), ids = f.ship.inventory.filter(m => m.type === "sensor").map(m => m.id);
  deliver(f, track("T16"));
  const groups = [
    { id: "commander-cue", name: "Commander cue", moduleIds: [ids[0]], mode: "track", targetId: "T16",
      heading: 0, width: .8, focusWidth: .8, policy: "coverage", active: true },
    { id: "search", name: "Search", moduleIds: [ids[1]], mode: "fixed", targetId: null,
      heading: 0, width: 2 * Math.PI, focusWidth: .8, policy: "coverage", active: true }
  ];
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { sensor: { groups } } }] }, { assess: false });
  const program = install(f, "range-the-shooter");
  beam(f, 0, 1);
  const plan = R.plan(program.responses[0], { ...C.observation(f.w, S, f.ship), standingOrders: program });
  assert.equal(plan.orders.systems.sensor.groups[0].heading, 1);
  assert.deepEqual(plan.orders.systems.sensor.groups[1], groups[1]);
  await review(f, 0);
  assert.deepEqual(f.ship.systems.sensor.groups, plan.orders.systems.sensor.groups);
});
test("G28 ranging normalizes inherited focus with the commander's merge law and restores the original aperture", async () => {
  const f = fixture({ drive: 2, sensor: 2 }), ids = f.ship.inventory.filter(m => m.type === "sensor").map(m => m.id);
  const groups = ids.map((id, i) => ({ id: `search-${i}`, name: `Search ${i}`, moduleIds: [id],
    mode: "fixed", targetId: null, heading: 0, width: Math.PI, focusWidth: Math.PI / 4,
    policy: "coverage", active: true }));
  const command = { groups: [{ shipIds: [f.ship.id], systems: { sensor: { groups } } }] };
  assert.doesNotThrow(() => S.validateCommands(f.w, "a", command, { assess: false }));
  S.applyCommands(f.w, "a", command, { assess: false });
  install(f, "range-the-shooter", { duration: 5, width: .4, maxWidth: .4 });
  beam(f, 0, 1);
  await review(f, 0);
  const narrowed = f.ship.systems.sensor.groups.find(g => g.width === .4);
  assert.equal(narrowed.focusWidth, .4);
  assert.equal(f.ship.captainReview.responses["range-the-shooter"].schemaSuspension, undefined);
  assert.ok(f.ship.captain.trace.entries.some(e => e.id === "range-the-shooter" && e.status === "applied"));
  await review(f, 5);
  assert.deepEqual(f.ship.systems.sensor.groups, groups);
  const invalid = S.clone(command);
  invalid.groups[0].systems.sensor.groups[0].width = .4;
  assert.throws(() => S.validateCommands(f.w, "a", invalid, { assess: false }), error =>
    error.issues.some(i => i.path.endsWith("focusWidth") && i.actual === Math.PI / 4 && i.max === .4));
});
test("G20 a new commander cue retires implicit temporary search groups without restoring an old target", async () => {
  const f = fixture({ drive: 2, sensor: 4 });
  Object.assign(f.ship.systems.sensor, { mode: "track", targetId: "old-native-cue", width: .2 });
  f.ship.systemOwners = { sensor: { targetId: { kind: "native" } } };
  deliver(f, track("old-native-cue"));
  install(f, "range-the-shooter", { duration: 5, maxWidth: Math.PI });
  await review(f, 45);
  assert.ok(f.ship.systems.sensor.groups.length > 1);
  assert.equal(require("../mission-ledger.cjs").responseExpiry(f.ship, "range-the-shooter", f.w).audit.hull.sensor.groups.beforeImplicit, true);
  deliver(f, track("T16", 45));
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    systems: { sensor: { mode: "track", targetId: "T16", width: .8 } } }] }, { assess: false });
  assert.equal(f.ship.systems.sensor.groups, undefined);
  assert.equal(f.ship.systems.sensor.targetId, "T16");
  assert.ok(f.ship.captain.trace.entries.some(e => e.trigger === "cue-precedence"));
  beam(f, 50, 1); await review(f, 50);
  assert.equal(f.ship.systems.sensor.groups, undefined);
  assert.equal(f.ship.systems.sensor.targetId, "T16");
});
test("G20 own ranged evidence supports a band-neutral uncertainty-overlap warning without identifying a payload", () => {
  const f = fixture({ drive: 2, shield: 1 });
  Object.assign(f.ship, { layer: 0, x: 2115713.3908184012, y: 1651553.39053448,
    vx: -18.933551648026764, vy: 23.950631529021397 });
  const contact = { ...track("contact-b-1-41", 120), layer: 0, x: 2115969.3390700226, y: 1651587.255950232,
    vx: -64.79865488091839, vy: 13.266494418242148, observations: 9,
    measurementEpoch: 117.49874710778244, deliveredAt: 117.85, positionSigma: 1.7206949091993726, velocitySigma: .5041237244106166,
    bands: { warhead: { state: "weak", confidence: .0735, snr: 1.55, epoch: 117.5 } } };
  const packet = payloadPacket(f, contact, 120), gate = { ...R.payloadDefaults, minConfidence: .35, maxAgeSeconds: 8,
    rangeKm: 800, ttcaSeconds: 60, missKm: 12 };
  assert.deepEqual(R.payloadThreats(packet, gate), [], "The commander's authored .35 warhead threshold does not qualify.");
  const response = O.compile({ preset: "payload-defense", params: { ...gate, missKm: 100 } }, f.ship).responses[0];
  assert.equal(R.plan(response, packet).reason, "payload-band-gate");
  assert.ok(R.plan(response, packet).predicate.actual[0].confidence > 0);
  assert.ok(R.plan(response, packet).predicate.actual[0].confidence < .35);
  const closing = { ...gate, band: "any", uncertaintySigma: 3 };
  const threat = R.payloadThreats(packet, closing)[0];
  assert.ok(threat.tcaSeconds > 5.45 && threat.tcaSeconds < 5.46);
  assert.ok(threat.missKm > 25 && threat.missKm < threat.envelopeKm);
  assert.deepEqual(threat.evidence, {});
  for (const patch of [{ kind: "bearing" }, { deliveredAt: 121 }, { measurementEpoch: 100 },
    { observations: 1 }, { layer: 2 }, { positionSigma: null }])
    assert.deepEqual(R.payloadThreats({ ...packet, contacts: [{ ...contact, ...patch }] }, closing), []);
  replaceDeliveredContacts(f.w, "a", [{ ...contact, ownerId: "other-hull" }]);
  assert.deepEqual(R.payloadThreats(C.observation(f.w, S, f.ship), closing), []);
});
test("G20 newly delivered closing threats react before the five-second review, with finite count and recorded actuation", async () => {
  const f = fixture({ drive: 2, sensor: 1 });
  const program = install(f, "payload-defense", { band: "any", uncertaintySigma: 3, missKm: 12,
    laser: false, shield: false, evade: true, allowFlightChange: true, evadeSeconds: 1,
    duration: 5, cooldown: 10, maxCount: 1 });
  const initial = S.clone(f.w), times = [0, .5, 1.5, 2, 6];
  const deliverAt = (f, at) => {
    if (at === .5 || at === 2) deliver(f, { ...track(at === .5 ? "closing" : "later", at),
      x: 100, y: 15, vx: -10, positionSigma: 5 });
  };
  f.runtime.record = async () => { if (f.w.time === .5) assert.equal(f.ship.flight.mode, "coast"); };
  for (const at of times) { deliverAt(f, at); await review(f, at);
    if (at === .5) {
      assert.equal(f.ship.flight.mode, "burn");
      assert.equal(f.ship.captainReview.responses["payload-defense"].at, .5);
      const row = O.rehearse(program, C.observation(f.w, S, f.ship), f.ship.captainReview)[0];
      assert.ok(row.value.ratedDisplacementByCPAKm >= 0);
    }
    if (at === 2) assert.equal(f.ship.captainReview.time, 1.5, "Exhausted count cannot force repeated urgent reviews.");
  }
  assert.equal(f.ship.captainReview.responses["payload-defense"].count, 1);
  const replay = { w: initial, ship: initial.ships[0], runtime: Object.assign(C.createRuntime({
    replay: true, entries: S.clone(f.runtime.entries), strategy: C.algorithms }), { turn: 0 }) };
  for (const at of times) { deliverAt(replay, at); await review(replay, at); }
  assert.deepEqual(replay.w, f.w);
});
test("G20 one policy rehearsal shows native auto after reflex removal, ownership, predicates and return proof without changing orders", () => {
  const f = fixture({ drive: 2, sensor: 1 });
  install(f, "range-the-shooter");
  C.assign(f.ship, O.compile({ orders: "Keep sensing.", responses: [] }, f.ship));
  deliver(f, track());
  const before = S.clone(f.w), view = P.commander(S.observe(f.w, "a"));
  const result = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "rehearsal" }).data;
  assert.equal(result.responses.length, 0);
  assert.equal(result.nativeAutomation[0].automatic, true);
  assert.equal(result.nativeAutomation[0].independentOfCaptain, true);
  assert.match(result.nativeAutomation[0].currentProjection.basis, /not a retained native/);
  assert.equal(result.nativeAutomation[0].nativeRevisitAt, null);
  assert.ok(result.effective && result.authority && result.control);
  assert.deepEqual(f.w, before);
  const fixed = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "rehearsal" }, { command: {
    groups: [{ shipIds: [f.ship.id], systems: { sensor: { mode: "fixed", heading: 1, width: 2 } } }] } }).data;
  assert.equal(fixed.nativeAutomation[0].automatic, false, "The dry-run includes staged system edits, not just a staged program.");
  assert.equal(fixed.status, "draft-not-installed");
});
test("G20 a withheld closing burn reports lost propulsion and coalesces until routine review", async () => {
  const f = fixture({ drive: 2, sensor: 1 });
  install(f, "payload-defense", { band: "any", uncertaintySigma: 3,
    laser: false, shield: false, evade: true, allowFlightChange: true });
  await review(f, 0);
  f.ship.inventory.filter(m => m.type === "drive").forEach(m => { m.hp = 0; });
  deliver(f, { ...track("closing", .5), x: 100, vx: -10 });
  await review(f, .5);
  assert.equal(f.ship.flight.mode, "coast");
  assert.match(JSON.stringify(f.ship.captain.trace), /no-rated-drive/);
  await review(f, 1);
  assert.equal(f.ship.captainReview.time, .5, "The same denied threat does not demand another between-cadence review.");
});
test("G18 depletion opt-in reacts within a commander window, latches its episode, rearms and replays", async () => {
  const f = fixture({ drive: 6, sensor: 1 });
  const program = install(f, "depletion-under-fire", { duration: 5, cooldown: 6, maxCount: 2,
    depletion: { moduleLosses: 2, shieldBelow: null } });
  assert.deepEqual(program.responses.map(r => r.when), ["depletion-under-fire"]);
  const before = S.clone(f.w);
  const changes = (f, at) => {
    const drives = f.ship.inventory.filter(m => m.type === "drive");
    if ([1, 3, 9, 21, 23].includes(at)) beam(f, at);
    if (at === 2) drives[0].hp = 0;
    if (at === 3) drives[1].hp = 0;
    if (at === 21) drives[2].hp = 0;
    if (at === 23) drives[3].hp = 0;
  };
  const times = [0, 1, 2, 3, 8, 9, 20, 21, 23];
  for (const at of times) {
    changes(f, at); await review(f, at);
    if (at < 3) assert.equal(f.ship.flight.mode, "coast");
    if (at === 3) {
      assert.equal(f.ship.flight.mode, "burn", "act at sustained own-fire/loss threshold, not the 60s boundary");
      assert.equal(f.ship.captainReview.responses["depletion-under-fire"].depletionMet, true);
      assert.equal(f.ship.captainReview.evasionHistory.count, 1);
      assert.equal(S.observe(f.w, "b").events.some(e => e.alert?.event === "depletion-under-fire"), false);
    }
    if (at === 9) {
      assert.equal(f.ship.captainReview.evasionHistory.count, 1, "continuing fire does not reset the same loss episode");
      const view = P.commander(S.observe(f.w, "a")), card = fullCurrent(view, { kind: "officers", id: f.ship.id, facet: "current" });
      assert.match(JSON.stringify(card), /threshold must clear|threshold clears before rearm/);
      assert.equal(R.rehearsal(program, C.observation(f.w, S, f.ship), f.ship.captainReview, O)[0].wouldFire, false);
    }
  }
  assert.equal(f.ship.captainReview.evasionHistory.count, 2);
  const replay = { w: before, ship: before.ships[0], runtime: Object.assign(C.createRuntime({
    replay: true, entries: S.clone(f.runtime.entries), strategy: C.algorithms }), { turn: 0 }) };
  for (const at of times) { changes(replay, at); await review(replay, at); }
  assert.deepEqual(replay.w, f.w);
});
test("G18 depletion requires sustained own fire, ignores transfers, retains finite evidence and never grants capture departure", async () => {
  const f = fixture({ drive: 4, sensor: 1, shield: 1 });
  const program = install(f, "depletion-under-fire", { duration: 5, cooldown: 5, maxCount: 1,
    depletion: { moduleLosses: null, shieldBelow: .2 } });
  await review(f, 0);
  const transfer = f.ship.inventory.find(m => m.type === "drive");
  S.applyCommands(f.w, "a", { reconfigure: [{ kind: "separate", shipId: f.ship.id,
    moduleIds: [transfer.id], childId: "a-reserve" }] }, { assess: false });
  const shield = f.ship.inventory.find(m => m.type === "shield"); shield.shieldCharge = 0;
  beam(f, 1); await review(f, 1);
  assert.equal(f.ship.flight.mode, "coast", "depletion without sustained fire is insufficient");
  assert.equal(f.ship.captainReview.reactions.depletionLosses.length, 0, "a live transfer is not a destroyed module");
  const count = f.ship.captainReview.reactions.depletionFire.reduce((n, b) => n + b.receipts, 0);
  await review(f, 2);
  assert.equal(f.ship.captainReview.reactions.depletionFire.reduce((n, b) => n + b.receipts, 0), count);
  beam(f, 3); await review(f, 3);
  assert.equal(f.ship.flight.mode, "burn", JSON.stringify(f.ship.captainReview.responses));
  await review(f, 70);
  assert.deepEqual(f.ship.captainReview.reactions.depletionFire, []);
  const packet = C.observation(f.w, S, f.ship), gate = O.depletionGate(program.responses[0], packet, f.ship.captainReview);
  assert.equal(gate.met, false); assert.equal(gate.receiptCountLowerBound, 0);
  const capture = fixture({ drive: 4, capture: 1 });
  assert.throws(() => O.compile({ preset: "depletion-under-fire" }, capture.ship), /allowFlightChange/);
  const p = install(capture, "depletion-under-fire", { allowFlightChange: true, whileExtracting: "hold",
    depletion: { shieldBelow: null } });
  capture.ship.flight = { mode: "capture", bodyId: "planet-4-moon-1" };
  capture.ship.extraction = { bodyId: "planet-4-moon-1", active: true, coupling: 17,
    requiredCoupling: 300, excavation: 123, requiredExcavation: 3600 };
  const row = R.rehearsal(p, C.observation(capture.w, S, capture.ship), {}, O)[0];
  assert.equal(row.objectivePreview.flight, "hold-site");
  assert.equal(row.objectivePreview.couplingLost, 0);
  for (const depletion of [{ windowSeconds: Infinity }, { minReceipts: 0 },
    { minFireSeconds: 16 }, { moduleLosses: null, shieldBelow: null }])
    assert.throws(() => O.compile({ preset: "depletion-under-fire", params: { depletion } }, f.ship));
  const ordinary = fixture({ drive: 4, sensor: 1 });
  await review(ordinary, 0); beam(ordinary, 1); beam(ordinary, 3);
  ordinary.ship.inventory.find(m => m.type === "drive").hp = 0;
  await review(ordinary, 3);
  assert.equal(ordinary.ship.flight.mode, "coast", "no new escape or telemetry exists without authored opt-in");
  assert.equal(ordinary.ship.captainReview.reactions.depletionObservedAt, undefined);
});
test("G18 body cues remain installed and formerly ungrouped sensors produce valid named complementary search", async () => {
  const f = fixture({ drive: 2, sensor: 3 });
  Object.assign(f.ship.systems.sensor, { mode: "track", targetId: "planet-4-moon-1", active: true, width: .4 });
  install(f, "range-the-shooter", { duration: 5, maxWidth: 1.2 });
  const original = S.clone(f.ship.systems.sensor);
  for (const at of [0, 5, 10]) await review(f, at);
  assert.deepEqual(f.ship.systems.sensor, original, "public ephemerides are not lost contact cues");
  assert.equal(f.w.events.filter(e => e.shipId === f.ship.id && e.type === "captain-attention").length, 0);
  f.ship.systems.sensor.targetId = "lost-local-cue";
  deliver(f, track("lost-local-cue", 0));
  const before = S.clone(f.ship.systems.sensor);
  await review(f, 45);
  const groups = f.ship.systems.sensor.groups;
  assert.ok(groups, JSON.stringify(f.ship.captain.lastDecision?.error || f.ship.captainReview.responses));
  assert.equal(groups.length, 3);
  assert.ok(groups.every(g => typeof g.name === "string" && g.name.length));
  assert.equal(new Set(groups.flatMap(g => g.moduleIds)).size, 3);
  assert.equal(f.ship.captainReview.responses["range-the-shooter"].outcome, "applied");
  await review(f, 50);
  assert.equal(f.ship.systems.sensor.groups, undefined, "expiry reveals the ungrouped base");
  const [restored] = require("../combat-model.js").taskGroups({ modules: f.ship.inventory, orders: f.ship.systems }, "sensor");
  assert.equal(restored.id, "sensor-all");
  assert.equal(restored.targetId, before.targetId);
  assert.equal(restored.width, before.width);
  assert.equal(restored.heading, before.heading);
  assert.equal(restored.schedule, before.schedule, "no schedule is invented for the restored whole-system task");
  assert.equal(restored.moduleIds.length, 3);
  assert.equal(f.ship.captainReview.responses["range-the-shooter"].outcome, "restored");
});
test("G18 unavailable original cue reports a rejected restoration once without rewriting standing intent", async () => {
  const f = fixture({ drive: 2, sensor: 2 });
  Object.assign(f.ship.systems.sensor, { mode: "track", targetId: "unavailable-cue", active: true });
  install(f, "range-the-shooter", { duration: 5 });
  await review(f, 0);
  assert.ok(f.ship.systems.sensor.groups?.length);
  await review(f, 5);
  const failed = f.ship.captainReview.responses["range-the-shooter"];
  assert.equal(failed.outcome, "restore-blocked");
  assert.equal(failed.lastAttempt.code, "RECEIVER_TARGET_REQUIRED");
  assert.equal(require("../mission-ledger.cjs").responseExpiry(f.ship, "range-the-shooter", f.w), undefined);
  for (const time of [10, 15, 20]) await review(f, time);
  assert.equal(f.ship.systems.sensor.mode, "track");
  assert.equal(f.ship.systems.sensor.targetId, "unavailable-cue");
  assert.equal(f.ship.systems.sensor.groups, undefined);
  assert.equal(f.w.events.filter(e => e.shipId === f.ship.id && e.type === "captain-attention" && e.status === "fallback").length, 1);
  assert.match(JSON.stringify(fullCurrent(P.commander(S.observe(f.w, "a")),
    { kind: "officers", id: f.ship.id, facet: "current" })), /restore-blocked/);
});
test("cue retirement preserves unavailable target intent and temporary width ownership", async () => {
  const f = fixture({ drive: 2, sensor: 2 });
  const [a, b] = f.ship.inventory.filter(m => m.type === "sensor");
  const group = { width: 1, focusWidth: .5, policy: "coverage", heading: 1.2, active: false,
    schedule: { period: 2, duty: .5, phase: 0 } };
  const search = { ...group, id: "search", name: "Search", mode: "fixed", targetId: null, moduleIds: [b.id] };
  S.applySystemPatch(f.w, f.ship, { systems: { sensor: { groups: [
    { ...group, id: "cue", name: "Cue", mode: "track", targetId: "unavailable", moduleIds: [a.id] }, search,
  ] } } });
  install(f, "range-the-shooter", { groupIds: ["cue"], duration: 5 });
  const owner = { ownerKind: "doctrine", ownerShipId: f.ship.id, ownerId: "narrow" };
  S.applySystemPatch(f.w, f.ship, { systems: { sensor: { width: .6 } } },
    { missionOperation: { add: { ...owner, expiry: { kind: "doctrine-review" } } } });
  await review(f, 0);
  assert.equal(f.ship.systems.sensor.groups.find(g => g.id === "cue").mode, "fixed");
  await review(f, 5);
  assert.deepEqual(f.ship.systems.sensor.groups.find(g => g.id === "search"), { ...search, width: .6 });
  const cue = f.ship.systems.sensor.groups.find(g => g.id === "cue");
  assert.equal(cue.mode, "track");
  assert.equal(cue.targetId, "unavailable");
  assert.equal(cue.width, .6);
  assert.ok(!a.taskLayers.targetId, "an unavailable standing target needs no synthetic owner");
  f.w.time = 10;
  S.retireDoctrineMissions(f.ship, f.w, owner);
  assert.deepEqual(f.ship.systems.sensor.groups.find(g => g.id === "cue"), { ...cue, width: 1 });
  assert.deepEqual(f.ship.systems.sensor.groups.find(g => g.id === "search"), search);
});
test("expiring an armed laser and shield cue retains unresolved base targets", () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 });
  const laser = f.ship.inventory.find(m => m.type === "laser"), shield = f.ship.inventory.find(m => m.type === "shield");
  const patch = id => ({ moduleMissions: { [laser.id]: { mode: "track", targetId: id },
    [shield.id]: { mode: "track", targetId: id } } });
  S.applySystemPatch(f.w, f.ship, patch("unavailable"));
  S.applySystemPatch(f.w, f.ship, patch("temporary"), { missionOperation: { add: {
    ownerShipId: f.ship.id, ownerKind: "response", ownerId: "cue", expiry: { kind: "cue", at: 5 }
  } } });
  f.w.time = 5;
  C.applyReview(f.w, S, { at: 5, results: [] });
  for (const module of [laser, shield]) {
    assert.equal(module.mission.mode, "track");
    assert.equal(module.mission.targetId, "unavailable");
    assert.equal(module.missionLayers, undefined);
  }
});
test("an unrelated laser cue expiry does not erase the shield's temporarily off-layer body target", () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 });
  const laser = f.ship.inventory.find(m => m.type === "laser"), shield = f.ship.inventory.find(m => m.type === "shield");
  f.ship.layer = 0;
  S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id],
    moduleMissions: { [shield.id]: { mode: "track", targetId: "star" } } }] }, { assess: false });
  S.applySystemPatch(f.w, f.ship, { moduleMissions: { [laser.id]: { width: .3 } } }, { missionOperation: { add: {
    ownerShipId: f.ship.id, ownerKind: "response", ownerId: "laser-width", expiry: { kind: "cue", at: 5 }
  } } });
  f.ship.layer = 1;
  f.w.time = 5;
  C.applyReview(f.w, S, { at: 5, results: [] });
  const command = { groups: [{ shipIds: [f.ship.id], moduleMissions: { [shield.id]: { width: .7 } } }] };
  const validation = S.validateCommands(f.w, f.ship.side, command, { assess: false });
  assert.ok(validation.valid);
  assert.ok(validation.warnings.some(warning => warning.code === "TARGET_UNRESOLVED"));
  assert.equal(shield.mission.mode, "track");
  assert.equal(shield.mission.targetId, "star");
});
test("losing one sensor group repairs buried synchronization despite surviving sensor capability", async () => {
  const f = fixture({ drive: 2, sensor: 2, shield: 1 });
  const [paint, reserve] = f.ship.inventory.filter(m => m.type === "sensor");
  const shield = f.ship.inventory.find(m => m.type === "shield");
  const groups = [paint, reserve].map((m, i) => ({ id: i ? "reserve" : "paint", name: `Sensor ${i}`, moduleIds: [m.id],
    mode: "fixed", heading: 0, width: 1, focusWidth: .5, policy: "coverage", targetId: null, active: true,
    schedule: { period: 2, duty: .5, phase: 0 } }));
  S.applySystemPatch(f.w, f.ship, { systems: { sensor: { groups } },
    moduleMissions: { [shield.id]: { strategy: "sync-open", syncSystem: "sensor", syncGroupId: "paint" } } });
  const owner = { ownerShipId: f.ship.id, ownerKind: "response", ownerId: "steady" };
  S.applySystemPatch(f.w, f.ship, { moduleMissions: { [shield.id]: { strategy: "steady" } } },
    { missionOperation: { add: { ...owner, expiry: { kind: "cue", at: 5 } } } });
  await review(f, 0);
  paint.hp = 0;
  await review(f, 1);
  assert.equal(shield.missionLayers.strategy.base.value, "steady");
  assert.equal(shield.mission.syncGroupId, null);
  paint.hp = paint.maxHp;
  await review(f, 5);
  assert.equal(shield.mission.strategy, "steady");
  assert.equal(shield.mission.syncGroupId, null);
});
test("G18 malformed sensor admission suspends its own component after recording, preserves shields and replays", async t => {
  const f = fixture({ drive: 2, sensor: 2, shield: 1, laser: 1 });
  const program = install(f, ["shield-on-fire", "range-the-shooter"], {
    "range-the-shooter": { duration: 5 } });
  Object.assign(f.ship.systems.sensor, { mode: "track", targetId: "missing-cue", active: true });
  const sensors = S.clone(f.ship.systems.sensor), originalPlan = R.plan;
  t.mock.method(R, "plan", (...args) => {
    const result = originalPlan(...args);
    if (args[0].ranging && result?.orders?.systems?.sensor?.groups)
      for (const group of result.orders.systems.sensor.groups) delete group.name;
    return result;
  });
  beam(f, 0); const before = S.clone(f.w);
  f.runtime.record = async entries => {
    if (entries.some(e => e.shipId === f.ship.id && e.schemaFailure))
      assert.equal(f.ship.captainReview.responses?.["range-the-shooter"]?.schemaSuspension, undefined);
  };
  await review(f, 0);
  const suspension = f.ship.captainReview.responses["range-the-shooter"].schemaSuspension;
  assert.equal(suspension.code, "SYSTEMS_SCHEMA");
  assert.match(suspension.issues[0].field, /sensor\.groups.*name/);
  assert.equal(f.ship.captainReview.responses["shield-on-fire"]?.schemaSuspension, undefined);
  for (const at of [1, 5, 10, 15]) { beam(f, at); await review(f, at); }
  assert.deepEqual(f.ship.systems.sensor, sensors);
  assert.ok(f.ship.captain.trace.entries.some(e => e.id === "shield-on-fire" && e.status === "applied"));
  assert.equal(f.w.events.filter(e => e.shipId === f.ship.id && e.type === "captain-attention" && e.status === "fallback").length, 1);
  const current = fullCurrent(P.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "current" });
  assert.match(JSON.stringify(current), /schema-suspended.*SYSTEMS_SCHEMA|SYSTEMS_SCHEMA.*schema-suspended/);
  const replay = { w: before, ship: before.ships[0], runtime: Object.assign(C.createRuntime({
    replay: true, entries: S.clone(f.runtime.entries), strategy: C.algorithms }), { turn: 0 }) };
  await review(replay, 0);
  for (const at of [1, 5, 10, 15]) { beam(replay, at); await review(replay, at); }
  assert.deepEqual(replay.w, f.w, "the exact pinned generator replays rejected commands and suspension without providers");
  t.mock.restoreAll();
  const installed = S.clone(f.ship.captain.program);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: { mode: "coast" } }] }, { assess: false });
  assert.ok(f.ship.captainReview.responses["range-the-shooter"].schemaSuspension, "unrelated edits do not retry a rejected generator");
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    systems: { sensor: { mode: "fixed", targetId: null, width: 1.2, focusWidth: .3 } } }] }, { assess: false });
  assert.deepEqual(f.ship.captain.program, installed, "settings repair does not replace the captain program");
  assert.equal(f.ship.captainReview.responses["range-the-shooter"].schemaRecovery.status, "recheck-next-trigger");
  beam(f, 16); await review(f, 16);
  assert.equal(f.ship.captainReview.responses["range-the-shooter"].schemaSuspension, undefined);
  assert.equal(f.ship.captainReview.responses["range-the-shooter"].outcome, "applied");
});
function conditionalStrike(f, strikePolicy, horizon = 120, flight = {}) {
  const program = O.compile({ responses: [{ id: "capture-strike", when: "contact-band",
    contactBand: { band: "capture", minConfidence: .8, maxAgeSeconds: 10, rangeKm: 6000 },
    description: "Strike qualifying capture evidence.", orders: { flight: { mode: "strike", contactId: "old28", horizon, arm: "immediate", ...flight } },
    ...(strikePolicy ? { strikePolicy } : {}) }] }, f.ship);
  C.assign(f.ship, program);
  return program;
}
test("G17 conditional strikes bind qualifying local contacts and only explicitly rebind a running strike", async () => {
  for (const rebind of ["episode", "new-contact"]) {
    const f = fixture();
    conditionalStrike(f, { rebind });
    deliver(f, captureTrack("old28", 0));
    await review(f, 0);
    assert.equal(f.ship.flight.contactId, "old28");
    const start = f.ship.flight.startedAt;
    replaceDeliveredContacts(f.w, "a", [...f.w.intel.a.contacts, { ...captureTrack("new37", 1), ownerId: f.ship.id }, { ...captureTrack("foreign", 1), ownerId: f.w.ships[1].id }]);
    f.runtime.record = async entries => {
      if (entries.some(e => e.shipId === f.ship.id && e.decision.actionId === "capture-strike"))
        assert.equal(f.ship.flight.contactId, "old28", "persist the new decision before target actuation");
    };
    await review(f, 1);
    assert.equal(f.ship.flight.contactId, rebind === "episode" ? "old28" : "new37");
    assert.equal(f.ship.flight.startedAt, rebind === "episode" ? start : 1);
    assert.equal(C.responseState(f.ship.captain.program, f.ship.captainReview, f.ship)[0].runtime.boundContactId, f.ship.flight.contactId);
  }
  const f = fixture(), p = conditionalStrike(f);
  const packet = { own: f.ship, time: 1, contacts: [track("old28", 1), captureTrack("new37", 1)] };
  assert.equal(O.responseOrders(p.responses[0], packet).flight.contactId, "new37");
  assert.equal(O.strikeTarget({ ...p.responses[0], strikePolicy: { binding: "designated" } }, packet), null,
    "a designated target must itself qualify, not borrow another track's predicate");
  assert.equal(O.strikeTarget(p.responses[0], { ...packet, contacts: [captureTrack("stale-range", 1, { measurementEpoch: -20 })] }), null,
    "fresh band evidence cannot freshen the original ranged measurement");
  assert.throws(() => conditionalStrike(f, { maxFailures: 9 }), /maxFailures/);
});
test("G17 rejected strike forecasts exhaust finite admissions, retain flight and replay the suspension", async () => {
  const f = fixture(), p = conditionalStrike(f, { maxFailures: 2 }, 1);
  deliver(f, captureTrack("new37", 0, { x: 5000, vx: 600 }));
  const before = S.clone(f.w), flight = S.clone(f.ship.flight);
  const times = [0, .5, 1, 5, 60, 120];
  f.runtime.record = async entries => {
    if (entries.some(e => e.responseFailure))
      assert.ok((f.ship.captainReview.responses?.["capture-strike"]?.strikeFailures || 0) < 2,
        "persist failed admission before updating the suspension ledger");
  };
  for (const at of times) {
    deliver(f, captureTrack("new37", at, { x: 5000, vx: 600 }));
    await review(f, at);
  }
  const failures = f.runtime.entries.filter(e => e.responseFailure);
  assert.equal(failures.length, 2);
  assert.ok(failures.every(e => e.responseFailure.code === "STRIKE_NOT_FOUND" && e.responseFailure.contactId === "new37"));
  assert.deepEqual(f.ship.flight, flight, "no rejected forecast launches a strike");
  const state = C.responseState(p, f.ship.captainReview, f.ship)[0];
  assert.equal(state.state, "strike-suspended");
  assert.equal(state.runtime.strikeSuspension.fallback, "retain-standing-flight");
  assert.equal(O.rehearse(p, { ...C.observation(f.w, S, f.ship), standingOrders: p }, f.ship.captainReview)[0].wouldFire, false);
  const current = fullCurrent(P.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "current" });
  assert.match(JSON.stringify(current), /SUSPENDED STRIKE_NOT_FOUND/);
  assert.match(JSON.stringify(current), /failed admissions=2\/2/);
  const replay = { w: before, ship: before.ships[0], runtime: Object.assign(C.createRuntime({
    replay: true, entries: f.runtime.entries, strategy: C.algorithms }), { turn: 0 }) };
  for (const at of times) {
    deliver(replay, captureTrack("new37", at, { x: 5000, vx: 600 }));
    await review(replay, at);
  }
  assert.deepEqual(S.clone(replay.w), S.clone(f.w));
  C.assign(f.ship, p);
  assert.equal(f.ship.captainReview, undefined, "only explicit program replacement resets the ledger");
});
test("G17 a rejected composed or partially feasible strike consumes one admission without discarding sensor work", async () => {
  for (const composition of ["same-response", "composed"]) {
    const f = fixture(), p = conditionalStrike(f, { maxFailures: 2 }, 1);
    if (composition === "same-response") p.responses[0].orders.systems = { sensor: { active: false } };
    else p.responses.push({ id: "quiet-sensor", when: "contact-band", contactBand: p.responses[0].contactBand,
      description: "Keep sensor quiet.", orders: { systems: { sensor: { active: false } } } });
    C.assign(f.ship, p);
    f.ship.systems.sensor.active = true;
    for (const at of [0, .5, 1, 30]) {
      deliver(f, captureTrack("new37", at, { x: 5000, vx: 600 }));
      await review(f, at);
    }
    assert.equal(f.runtime.entries.filter(e => e.responseFailure).length, 2, composition);
    assert.equal(f.ship.captainReview.responses["capture-strike"].strikeFailures, 2);
    assert.equal(f.ship.systems.sensor.active, false);
    assert.equal(f.ship.flight.mode, "coast");
    assert.equal(f.ship.captainReview.responses["capture-strike"].boundContactId, undefined, "no claimed launch");
  }
});
test("G17 coordinated capture evasion previews and preserves the explicitly selected worker", async () => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 2);
    for (const s of plan.ships) s.modules = { drive: 2, capture: 1, shield: 1 };
    S.deploy(w, side, plan);
  }
  const ships = w.ships.filter(s => s.side === "a"), keeper = ships[0];
  const body = w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(w.bodies, body.id, 0);
  for (const s of ships) {
    Object.assign(s, { layer: 0, x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx,
      vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
    S.applyCommands(w, "a", { groups: [{ shipIds: [s.id], flight: { mode: "capture", bodyId: body.id } }] }, { assess: false });
    s.extraction = { bodyId: body.id, active: true, coupling: 240, requiredCoupling: 300,
      excavation: 400, requiredExcavation: 3600, complete: false };
  }
  const request = { ships: ships.map(s => s.id), preset: "evade-on-fire",
    params: { duration: 5, allowFlightChange: true, preserveWorkerId: keeper.id } };
  assert.equal(O.coordinatePreserveWorker(request, ships), request);
  assert.throws(() => O.coordinatePreserveWorker(request, [ships[1]]), /keeper/);
  assert.throws(() => O.compile({ ...request, params: { ...request.params, whileExtracting: "hold" } }, keeper), /do not combine/);
  const lost = S.clone(keeper); lost.inventory.filter(m => m.type === "drive").forEach(m => m.hp = 0);
  assert.throws(() => O.coordinatePreserveWorker(request, [lost, ships[1]]), /drive/,
    "a failed keeper compile rejects coordination rather than skipping it");
  for (const s of ships) {
    const p = O.compile(request, s); C.assign(s, p);
    const f = { w, ship: s }; beam(f, 0);
    const packet = { ...C.observation(w, S, s), standingOrders: p };
    const rehearsed = O.rehearse(p, packet).find(r => r.id === "evade-fire");
    assert.equal(rehearsed.objectivePreview.couplingLost, s === keeper ? 0 : 240);
    if (s === keeper) assert.match(rehearsed.preserves, /coupling/);
    const v = C.policyView(w, S, s, p, { captain: p });
    assert.equal(v.card.captureCoordination.keeperId, keeper.id);
    assert.equal(v.card.captureCoordination.whileExtracting, s === keeper ? "hold" : "depart");
    const warning = C.programWarnings(s, p, {}, { fleet: ships }).find(r => r.responseId === "evade-fire");
    assert.equal(warning.code, s === keeper ? "CAPTAIN_CAPTURE_HELD" : "CAPTAIN_ESCAPE_ABANDONS_SITE");
  }
  const started = keeper.flight.startedAt;
  await C.review(w, S, Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 }));
  assert.equal(keeper.flight.mode, "capture");
  assert.equal(keeper.flight.startedAt, started);
  assert.equal(keeper.extraction.coupling, 240);
  assert.equal(ships[1].flight.mode, "burn");
});
function blockedPacket(id = "a-1", blocker = "a-2") {
  const own = { id, layer: 2, x: 0, y: 0, vx: 0, vy: 0, acceleration: 1, flight: { mode: "coast", startedAt: 0 },
    systems: {}, inventory: [{ id: `${id}:drive`, type: "drive", hp: 10 }, { id: `${id}:laser`, type: "laser", hp: 10 }] };
  const program = O.compile({ preset: "clear-fire-lane", params: { maxSeconds: 30 } }, own);
  return { time: 0, own, standingOrders: program, contacts: [{ ...track(), fireControl: { evaluatedAt: 0, batteries: [{
    eligible: false, reasons: ["friendly-beam-obstruction"], friendlyObstruction: {
      blocker: { kind: "friendly-hull", id: blocker }, relation: { at: 0, alongKm: 250,
        clearanceKm: 0, requiredClearanceKm: 1, suggestedSeparationKm: 2 } } }] } }] };
}
test("lane reflex coordinates opposite stable-ID sides, conservatively scales the shooter's displacement and holds capture", () => {
  const a = blockedPacket(), b = blockedPacket("a-2", "a-1");
  const pa = R.plan(a.standingOrders.responses[0], a), pb = R.plan(b.standingOrders.responses[0], b);
  assert.ok(Math.sin(pa.orders.flight.heading) * Math.sin(pb.orders.flight.heading) < 0);
  assert.equal(pa.orders.flight.power, .5);
  assert.equal(.5 * a.own.acceleration * .5 * pa.duration ** 2, 4);
  a.own.flight = { mode: "capture", bodyId: "public-site" };
  const held = R.plan(a.standingOrders.responses[0], a);
  assert.equal(held.reason, "capturing-lane-held"); assert.equal(held.orders, undefined);
  assert.ok(R.plan(b.standingOrders.responses[0], b).orders, "The non-capturing hull keeps its own authorised sidestep.");
  a.own.flight = { mode: "coast" }; a.standingOrders.responses[0].laneClearance.allowFlightChange = false;
  assert.equal(R.plan(a.standingOrders.responses[0], a).reason, "flight-not-authorised");
});
test("lane reflex rejects non-friendly blockers, other fire gates, old geometry and inadequate drive budgets", () => {
  const p = blockedPacket(), r = p.standingOrders.responses[0], battery = p.contacts[0].fireControl.batteries[0];
  battery.reasons.push("hit-probability-floor"); assert.equal(R.plan(r, p).met, false);
  battery.reasons.pop(); battery.friendlyObstruction.blocker.kind = "contact"; assert.equal(R.plan(r, p).met, false);
  battery.friendlyObstruction.blocker.kind = "friendly-hull"; p.time = 6; assert.equal(R.plan(r, p).met, false);
  p.time = 0; r.laneClearance.maxSeconds = 1;
  assert.equal(R.plan(r, p).reason, "lane-exceeds-burn-budget");
  r.laneClearance.maxSeconds = 30; p.standingOrders.authority.flightModes = [];
  assert.equal(R.plan(r, p).reason, "authority-denied");
});
test("real friendly fire-control gate produces a lane burn through ordinary commands and restores prior clocks", async () => {
  const f = fixture();
  const program = install(f, "clear-fire-lane", { maxSeconds: 30, maxCount: 1 });
  deliver(f, track());
  f.ship.receivedIntel.friendly = { "a-blocker": { id: "a-blocker", layer: 2, x: 250, y: 0, vx: 0, vy: 0,
    radius: 1, epoch: 0, accelerationBound: 0, positionSigma: 0 } };
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    flight: { mode: "sequence", legs: [{ mode: "coast", duration: 100 }, { mode: "burn", heading: 0, power: .1, duration: 5 }] } }] }, { assess: false });
  const flight = S.clone(f.ship.flight), progress = S.clone(f.ship.flightProgress);
  const packet = C.observation(f.w, S, f.ship);
  assert.ok(packet.contacts[0].fireControl.batteries[0].reasons.includes("friendly-beam-obstruction"));
  const plan = R.plan(program.responses[0], { ...packet, standingOrders: program });
  assert.ok(plan.orders);
  deliver(f, track("local", 5));
  await review(f, 5);
  assert.equal(f.ship.flight.mode, "burn");
  assert.equal(f.ship.captainReview.responses["clear-fire-lane"].count, 1);
  await review(f, flightResponse(f.ship, "evasion").expiry.at);
  assert.deepEqual(f.ship.flight, flight);
  assert.deepEqual(f.ship.flightProgress, progress);
  await review(f, 40);
  assert.equal(f.ship.captainReview.responses["clear-fire-lane"].count, 1);
});
test("launch-on-threat waits for delivered range, then designates ordinary strike/fuse without changing systems", async () => {
  for (const fuse of [{ fuseRadius: 4 }, { fuseMaxSigma: 12, fuseMaxAge: 10 }]) {
    const f = fixture({ drive: 2, warhead: 1, sensor: 1 });
    install(f, "launch-on-threat", { rangeKm: 100, horizon: 60, ...fuse });
    const systems = S.clone(f.ship.systems);
    beam(f, 0); await review(f, 0);
    assert.equal(f.ship.flight.mode, "coast");
    assert.equal(f.ship.captainReview.responses["launch-on-threat"].outcome, "waiting-ranged-enemy-track");
    assert.ok(f.w.events.some(e => e.type === "captain-reflex-waiting"));
    deliver(f, track("incident-ranged", 5));
    await review(f, 5);
    assert.equal(f.ship.flight.mode, "strike"); assert.equal(f.ship.flight.contactId, "incident-ranged");
    assert.equal(f.ship.flight.fuseRadius, fuse.fuseRadius);
    assert.equal(f.ship.flight.fuseMaxSigma, fuse.fuseMaxSigma);
    assert.equal(f.ship.flight.fuseMaxAge, fuse.fuseMaxAge);
    assert.equal(f.ship.flight.arm, "immediate");
    assert.deepEqual(f.ship.systems, systems);
    assert.equal(f.ship.captainReview.responses["launch-on-threat"].count, 1);
    await review(f, 70);
    assert.equal(f.ship.captainReview.responses["launch-on-threat"].count, 1);
  }
});
test("a plotted pass suppresses reflex flight without suppressing shields, then releases the helm", async () => {
  const f = fixture({ drive: 2, warhead: 1, shield: 1, sensor: 1 });
  install(f, ["launch-on-threat", "hold-site"], { "launch-on-threat": { rangeKm: 100, horizon: 60 } });
  const plot = { mode: "sequence", captainFlightLock: "until-pass", legs: [
    { mode: "burn", heading: 0, power: .1, duration: 5 }, { mode: "coast", duration: 5 },
  ] };
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: plot }] }, { assess: false });
  const installed = f.ship.flight, revision = f.ship.flightRevision;
  const inspect = (kind = "flight") => P.inspect(P.commander(S.observe(f.w, "a")), { kind, id: f.ship.id }).data;
  assert.equal(inspect().captainFlightLocked, true);
  assert.deepEqual(inspect().effectiveWriters, { flight: "commander", shield: "commander", sensor: "commander", laser: null });
  beam(f, .5);
  deliver(f, track("incident-ranged", .5));
  await review(f, .5);
  assert.equal(f.ship.flight, installed);
  assert.equal(f.ship.flightRevision, revision);
  assert.ok(f.w.events.some(e => e.type === "captain-rule-suppressed" && e.activity.id === "launch-on-threat" &&
    e.activity.reason === "captain-flight-locked"));
  assert.equal(f.ship.inventory.find(m => m.type === "shield").mission.enabled, true);
  const guarded = inspect("ship");
  assert.equal(guarded.effectiveWriters.flight, "commander");
  assert.match(JSON.stringify(guarded.effectiveWriters.shield), /preset:hold-site/);
  S.activeFlight(f.ship, f.ship.flight, f.w.bodies, 5);
  await review(f, 5);
  assert.equal(inspect().captainFlightLocked, true, "the coast leg belongs to the same pass");
  S.activeFlight(f.ship, f.ship.flight, f.w.bodies, 10);
  f.w.time = 10;
  assert.equal(f.ship.flightProgress.status, "complete");
  assert.equal(inspect().captainFlightLocked, false);
  deliver(f, track("incident-ranged", 10));
  await review(f, 10);
  assert.equal(f.ship.flight.mode, "strike");
  assert.match(inspect().effectiveWriters.flight, /preset:launch-on-threat/);
});
test("a captain watch can still change systems when its proposed flight is locked", async () => {
  const f = fixture({ drive: 2, shield: 1 });
  C.assign(f.ship, { ...C.standingOrders(), authority: { flightModes: ["burn"], systems: ["shield"] } });
  const locked = { mode: "burn", heading: 0, power: .1, duration: 10, captainFlightLock: "until-pass" };
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: locked }] }, { assess: false });
  const revision = f.ship.flightRevision;
  f.runtime = Object.assign(C.createRuntime({ strategy: {
    id: "watch-flight", version: "1",
    decide: p => p.own.id === f.ship.id ? { kind: "propose", officer: "watch", orders: {
      flight: { mode: "burn", heading: 1, power: .1, duration: 10 }, systems: { shield: { enabled: true } },
    } } : { kind: "continue" },
  } }), { turn: 0 });
  await review(f, 0);
  assert.equal(f.ship.flightRevision, revision);
  assert.equal(f.ship.flight.heading, 0);
  assert.equal(f.ship.systems.shield.enabled, true);
  assert.equal(f.ship.captain.lastDecision.flightSuppression, "captain-flight-locked");
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: { mode: "coast" } }] }, { assess: false });
  assert.equal(Commands.captainFlightLocked(f.ship, f.w.time), false);
  assert.equal(f.ship.systems.shield.enabled, true);
});
test("overlapping recovery responses restore original effective module settings and owners in either recovery order", async () => {
  for (const reverse of [false, true]) {
    const f = fixture({ drive: 2, laser: 6, shield: 2 });
    const patch = group => S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], ...group }] }, { assess: false });
    patch({ systems: { laser: { enabled: true }, shield: { enabled: true, strategy: "sync-open", syncSystem: "laser" } } });
    const modules = f.ship.inventory.filter(m => ["shield", "laser"].includes(m.type));
    const state = () => modules.map(m => ({ id: m.id, mission: S.clone(m.mission || f.ship.systems[m.type]),
      owners: S.clone(m.missionOwners || {}) }));
    const before = state();
    C.assign(f.ship, O.compile({ reviewSeconds: 5, responses: [
      { id: "damage", when: "damage", minHpLoss: 1, description: "Recover under damage.",
        orders: { systems: { laser: { enabled: false }, shield: { strategy: "cycle" } } },
        revert: { afterSeconds: reverse ? 30 : 20, quiet: "damage", restore: "pre-response" } },
      { id: "bank", when: "shield-low", shieldBelow: .5, description: "Recover low bank.",
        orders: { systems: { laser: { enabled: false }, shield: { strategy: "cycle" } } },
        revert: { afterSeconds: reverse ? 20 : 30, quiet: "damage", restore: "pre-response" } }
    ] }, f.ship));
    for (const m of modules.filter(m => m.type === "shield")) m.shieldCharge = S.SENSOR.shieldCapacity;
    await review(f, 0);
    f.ship.inventory.find(m => m.type === "drive").hp -= 1;
    await review(f, 1);
    for (const m of modules.filter(m => m.type === "shield")) m.shieldCharge = .1;
    await review(f, 2);
    for (const m of modules.filter(m => m.type === "shield")) m.shieldCharge = S.SENSOR.shieldCapacity;
    await review(f, 22); await review(f, 33);
    assert.deepEqual(state(), before);
    assert.equal(f.ship.systems.laser.enabled, true);
    assert.equal(f.ship.systems.shield.strategy, "sync-open");
    const audits = C.responseState(f.ship.captain.program, f.ship.captainReview, f.ship).map(r => r.effectiveTransition);
    assert.ok(audits.some(a => a?.firingGate?.enabled === 6));
    assert.ok(audits.some(a => a?.skipped?.some(s => s.reason === "owner-changed")));
    assert.equal(S.observe(f.w, "b").events.some(e => e.effectiveTransition), false);
    const rows = P.inspect(P.commander(S.observe(f.w, "a")),
      { kind: "officers", id: f.ship.id, facet: "defence" }).data;
    assert.ok(rows.some(r => r.record === "effective-transition"));
  }
});
test("recovery keeps newer commander module ownership but explicitly alerts when intended lasers remain disabled", async () => {
  const f = fixture({ drive: 2, laser: 1 });
  C.assign(f.ship, O.compile({ responses: [{ id: "recover", when: "damage", description: "Hold fire temporarily.",
    orders: { systems: { laser: { enabled: false } } },
    revert: { afterSeconds: 5, quiet: "damage", restore: "pre-response" } }] }, f.ship));
  await review(f, 0); f.ship.inventory[0].hp -= 1; await review(f, 1);
  f.w.time = 2;
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { laser: { enabled: false } } }] }, { assess: false });
  await review(f, 6);
  assert.equal(f.ship.inventory.find(m => m.type === "laser").mission.enabled, false);
  const alert = f.w.events.find(e => e.error === "CAPTAIN_RESTORATION_DISABLED");
  assert.ok(alert); assert.match(alert.recovery, /module owners/);
  const audit = f.ship.captainReview.responses.recover.effectiveTransition;
  assert.equal(audit.firingGate.enabled, 0); assert.ok(audit.skipped.every(s => s.reason === "owner-changed"));
  assert.equal(audit.modules[0].after.owner.enabled.kind, "commander");
  assert.equal(S.observe(f.w, "b").events.some(e => e.error === "CAPTAIN_RESTORATION_DISABLED"), false);
});
test("physical tactical imports retain module field ownership through overlapping response recovery", async () => {
  const B = require("../system-battle.js"), f = fixture({ drive: 2, laser: 2, shield: 2, capture: 1 });
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    systems: { shield: { enabled: true, strategy: "sync-open", syncSystem: "laser" } } }] }, { assess: false });
  const before = f.ship.inventory.filter(m => ["shield", "laser"].includes(m.type)).map(m =>
    ({ id: m.id, enabled: m.mission.enabled, strategy: m.mission.strategy, owners: S.clone(m.missionOwners || {}) }));
  for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = .1;
  const orders = { systems: { laser: { enabled: false }, shield: { strategy: "cycle" } } };
  C.assign(f.ship, O.compile({ reviewSeconds: 5, responses: [
    { id: "fire", when: "incoming-beams", description: "Recover under fire.", orders,
      revert: { afterSeconds: 1, restore: "pre-response" } },
    { id: "bank", when: "shield-low", shieldBelow: .5, description: "Recover reserve.", orders,
      revert: { afterSeconds: 2, restore: "pre-response" } }
  ] }, f.ship));
  await B.enter(f.w, S, [f.w.ships.map(s => s.id)]);
  beam(f, 0); await review(f, 0);
  const owner = S.clone(f.ship.inventory.find(m => m.type === "laser").missionOwners);
  await B.advance(f.w, S, .5, f.runtime);
  const laser = f.ship.inventory.find(m => m.type === "laser");
  assert.ok(laser.missionOwners, "runner-import must not erase the policy owner");
  assert.ok(["fire", "bank"].includes(laser.missionOwners.enabled.id));
  assert.equal(owner.enabled.id, "fire");
  for (let i = 0; i < 30 && f.w.time < 12.5; i++)
    await B.advance(f.w, S, 12.5 - f.w.time, f.runtime);
  assert.ok(f.w.time >= 12.5, `physical fixture stopped at ${f.w.time}`);
  const after = f.ship.inventory.filter(m => ["shield", "laser"].includes(m.type)).map(m =>
    ({ id: m.id, enabled: m.mission.enabled, strategy: m.mission.strategy, owners: S.clone(m.missionOwners || {}) }));
  assert.deepEqual(after, before);
  assert.ok(f.ship.captainReview.responses.fire.revertedAt !== undefined);
  assert.ok(f.ship.captainReview.responses.bank.revertedAt !== undefined);
});
test("protected hull/point launch uses only authenticated delivered reports and original measurement age", () => {
  const f = fixture(), program = install(f, "launch-on-threat", { protectedIds: ["a-protected"], rangeKm: 10 });
  const packet = { ...C.observation(f.w, S, f.ship), time: 5, standingOrders: program };
  packet.contacts = [{ ...track("nearest", 5), x: 200 }, { ...track("farther", 5), x: 400 }];
  assert.equal(R.plan(program.responses[0], packet).met, false);
  packet.intelligence.friendly = [{ id: "a-protected", layer: 2, epoch: 5, x: 1000, y: 0, vx: 0, vy: 0,
    threat: { lastBeamAt: 4 } }];
  assert.equal(R.plan(program.responses[0], packet).orders.flight.contactId, "nearest");
  packet.contacts.forEach(c => c.measurementEpoch = -100);
  assert.equal(R.plan(program.responses[0], packet).reason, "waiting-ranged-enemy-track");
  packet.contacts = [track("near-point", 5)];
  program.responses[0].launch.protectedIds = [];
  program.responses[0].launch.point = { x: 500, y: 0, vx: 0, vy: 0, layer: 2 };
  assert.equal(R.plan(program.responses[0], packet).orders.flight.contactId, "near-point");
});
test("launch rehearsal names failed predicates, forecasts delivered closure and bounds coalesced review transitions", () => {
  const f = fixture({ drive: 2, warhead: 1 }), program = install(f, "launch-on-threat", { rangeKm: 100 });
  const p = { ...C.observation(f.w, S, f.ship), time: 0, standingOrders: program };
  const r = program.responses[0];
  p.contacts = [{ ...track(), kind: "bearing" }];
  let plan = R.plan(r, p), trace = R.trace(null, plan, 0);
  assert.equal(plan.predicate.condition, "ranged-track");
  assert.equal(O.rehearse(program, p)[0].forecast.usableLaunchSeconds, null);
  p.contacts = [{ ...track() }];
  plan = R.plan(r, p); trace = R.trace(trace, plan, 1);
  assert.deepEqual(plan.predicate, { condition: "protected-threat-range", actual: 500, threshold: 100 });
  for (let i = 0; i < 50; i++) trace = R.trace(trace, plan, i + 2);
  assert.equal(trace.transitions.length, 2);
  assert.equal(trace.latest.at, 51);
  for (let i = 0; i < 20; i++) trace = R.trace(trace,
    { ...plan, predicate: { condition: i % 2 ? "protected-threat-range" : "measurement-age", actual: i, threshold: 10 } }, 60 + i);
  assert.equal(trace.transitions.length, 8); assert.ok(trace.omitted > 0);
  p.contacts = [{ ...track(), x: 90, vx: -1 }];
  const rehearsal = O.rehearse(program, p)[0];
  assert.equal(rehearsal.wouldFire, true, "No sensor hardware is required for delivered ranged evidence.");
  assert.equal(rehearsal.forecast.usableLaunchSeconds, 0);
  assert.ok(rehearsal.forecast.threatArrivalSeconds > 0);
  assert.match(rehearsal.forecast.basis, /Forecast only/);
  p.contacts = [{ ...track(), x: 110, vx: -1 }];
  const future = O.rehearse(program, p)[0].forecast;
  assert.equal(future.rangeGateEntrySeconds, 10);
  assert.equal(future.usableLaunchSeconds, 10);
  assert.ok(future.threatArrivalSeconds > future.usableLaunchSeconds);
  p.contacts[0].x = 150;
  assert.equal(O.rehearse(program, p)[0].forecast.usableLaunchSeconds, null,
    "Without new evidence, expiry prevents forecasting a usable launch at the later range gate.");
  p.contacts = [{ ...track(), x: 90 }];
  r.launch.allowFlightChange = false;
  assert.deepEqual(R.plan(r, p).predicate,
    { condition: "flight-not-authorised", actual: false, threshold: true, met: false });
  r.launch.allowFlightChange = true;
  p.own.inventory.find(m => m.type === "warhead").hp = 0;
  assert.equal(R.plan(r, p).predicate.actual.warheads, 0);
  assert.deepEqual(R.plan(r, p).predicate.threshold, { warheads: ">=1", acceleration: ">0" });
  const before = S.clone(p); O.rehearse(program, p); assert.deepEqual(p, before);
});
test("protected damage/fire telemetry uses existing delayed friendly transport, never direct fleet incidents", async () => {
  const f = fixture(), protectedHull = S.clone(f.ship);
  protectedHull.id = "a-protected"; protectedHull.x = 200000;
  protectedHull.captainReview = null; protectedHull.receivedIntel = null;
  protectedHull.captain = null;
  for (const m of protectedHull.inventory) m.id = protectedHull.id + ":" + m.type;
  f.w.ships.push(protectedHull);
  install(f, "launch-on-threat", { protectedIds: [protectedHull.id], rangeKm: 10 });
  const ownFlight = S.clone(f.ship.flight);
  deliver(f, track());
  S.record(f.w, "combat-light-received", { side: "a", shipId: protectedHull.id, time: 0, incidenceBearing: 0, energy: 1 });
  await review(f, 0);
  assert.deepEqual(f.ship.flight, ownFlight, "undelivered same-side incident is not a trigger");
  const report = f.w.fleetRadio.pending.find(p => p.receiverId === f.ship.id && p.originId === protectedHull.id && p.data.threat);
  assert.ok(report); assert.equal(report.data.threat.lastBeamAt, 0);
  assert.equal(report.kind, "friendly-threat");
  assert.equal(report.data.x, undefined);
  assert.equal(report.data.vx, undefined);
  assert.equal(protectedHull.captainReview.reactions.protectedNavigationSentAt, undefined);
  F.receiveAndFuse(f.w, S, f.ship, report, { at: 5, arrivedAt: 1, availableAt: 5 });
  await review(f, 5);
  const fix = C.observation(f.w, S, f.ship).intelligence.friendly.find(p => p.id === protectedHull.id);
  assert.equal(fix.epoch, 5);
  assert.equal(fix.threat.lastBeamAt, 0);
  assert.equal(fix.threatProvenance.observedAt, 0);
  assert.equal(fix.threatProvenance.arrivedAt, 1);
  assert.equal(fix.threatProvenance.availableAt, 5);
  assert.notEqual(fix.threat, f.ship.receivedIntel.friendly[protectedHull.id].threat);
  assert.notEqual(fix.threatProvenance, f.ship.receivedIntel.friendly[protectedHull.id].threatProvenance);
  assert.equal(f.ship.flight.mode, "strike");
});
test("sensorless launch uses exact protected navigation without a delegated beacon cadence", async () => {
  const f = fixture({ drive: 2, warhead: 1 }), protectedHull = S.clone(f.ship);
  protectedHull.id = "a-protected"; protectedHull.x = 100;
  protectedHull.captainReview = null; protectedHull.receivedIntel = null; protectedHull.captain = null;
  for (const [i, module] of protectedHull.inventory.entries()) module.id = protectedHull.id + ":" + i;
  f.w.ships.push(protectedHull);
  install(f, "launch-on-threat", { protectedIds: [protectedHull.id], maxAgeSeconds: 10, rangeKm: 1000 });
  f.w.time = 20;
  F.receiveAndFuse(f.w, S, f.ship, { id: "delivered-allied-track", kind: "contact", originId: protectedHull.id,
    data: track("allied-target", 20), observedAt: 20, sentAt: 20 }, { at: 20, arrivedAt: 20, availableAt: 20 });
  await review(f, 20);
  assert.equal(f.ship.flight.mode, "strike");
  assert.ok(!(f.w.fleetRadio?.pending || []).some(report => report.kind === "friendly"));
  assert.equal(protectedHull.captainReview.reactions.protectedNavigationSentAt, undefined);
});
test("range-the-shooter cues the fresh incident bearing, restores settings on time, and respects newer edits", async () => {
  for (const supersede of [false, true]) {
    const f = fixture({ drive: 2, sensor: 1 });
    install(f, "range-the-shooter", { duration: 5, duty: .25, active: false });
    const before = S.clone(f.ship.systems.sensor), flight = S.clone(f.ship.flight);
    beam(f, 0, 1.2); await review(f, 0);
    assert.equal(f.ship.systems.sensor.mode, "fixed");
    assert.equal(f.ship.systems.sensor.heading, 1.2);
    assert.equal(f.ship.systems.sensor.active, false);
    assert.equal(f.ship.systems.sensor.schedule.duty, .25);
    assert.deepEqual(f.ship.flight, flight);
    if (supersede) S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
      systems: { sensor: { heading: .7 } } }] }, { assess: false });
    await review(f, 5);
    assert.equal(f.ship.systems.sensor.heading, supersede ? .7 : before.heading);
    assert.equal(f.ship.systems.sensor.mode, before.mode);
    assert.equal(f.ship.systems.sensor.active, before.active);
    assert.deepEqual(f.ship.systems.sensor.schedule, before.schedule);
    assert.equal(f.ship.captainReview.responses["range-the-shooter"].outcome, "restored");
  }
});
test("ranging overrides the selected schedule, preserves other groups, and stops when the bearing has range", async () => {
  const f = fixture({ drive: 2, sensor: 2 });
  const ids = f.ship.inventory.filter(m => m.type === "sensor").map(m => m.id);
  const groups = ids.map((id, i) => ({ id: "g" + i, name: "Sensor " + i, moduleIds: [id], mode: "fixed", heading: 0,
    width: 1, active: true, policy: "coverage", focusWidth: .1, targetId: null, schedule: { period: 4, duty: .25, phase: i } }));
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { sensor: { groups } } }] }, { assess: false });
  install(f, "range-the-shooter", { duration: 5 }); beam(f, 0, 0); await review(f, 0);
  assert.notDeepEqual(f.ship.systems.sensor.groups[0], groups[0]);
  assert.deepEqual(f.ship.systems.sensor.groups[1], groups[1]);
  await review(f, 5); assert.deepEqual(f.ship.systems.sensor.groups, groups);
  const packet = { ...C.observation(f.w, S, f.ship), time: 5, standingOrders: f.ship.captain.program,
    contacts: [track("ranged", 5)] };
  assert.equal(R.plan(f.ship.captain.program.responses[0], packet).met, false);
});
test("default ranging re-arms after cooldown across late engagements while an explicit lifetime cap remains finite", async () => {
  for (const maxCount of [null, 1]) {
    const f = fixture({ drive: 2, sensor: 1 });
    const program = install(f, "range-the-shooter", maxCount === null ? {} : { maxCount });
    assert.equal(program.responses[0].ranging.maxCount, maxCount);
    const before = S.clone(f.ship.systems.sensor);
    for (const [index, time] of [0, 30, 60, 3600].entries()) {
      beam(f, time, .7);
      await review(f, time);
      const state = f.ship.captainReview.responses["range-the-shooter"];
      const active = maxCount === null || index === 0;
      assert.equal(state.count, maxCount === null ? index + 1 : 1);
      assert.equal(f.ship.systems.sensor.heading, active ? .7 : before.heading);
      if (!active) assert.equal(state.outcome, "count-exhausted");
      if (active) {
        await review(f, time + 1);
        assert.equal(state.count, maxCount === null ? index + 1 : 1, "an active response never repeats");
      }
      await review(f, time + 10);
      assert.equal(f.ship.systems.sensor.heading, before.heading);
      assert.equal(f.ship.systems.sensor.mode, before.mode);
      assert.equal(f.ship.systems.sensor.active, before.active);
      assert.deepEqual(f.ship.systems.sensor.schedule, before.schedule);
    }
  }
});
test("G14 ranging widens a delivered covariance cue without incoming fire and preserves independent search", async () => {
  const f = fixture({ drive: 2, sensor: 2 }), sensors = f.ship.inventory.filter(m => m.type === "sensor");
  const contact = { ...track(), x: 100, covariance: [[100, 0, 0, 0], [0, 100, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
    stateEpoch: 0, positionSigma: 10, velocitySigma: 0 };
  deliver(f, contact);
  const groups = [
    { id: "search", name: "Search", moduleIds: [sensors[0].id], mode: "fixed", heading: 0, width: 2 * Math.PI,
      active: true, policy: "coverage", focusWidth: 1, targetId: null, schedule: { period: 2, duty: 1, phase: 0 } },
    { id: "range", name: "Range", moduleIds: [sensors[1].id], mode: "track", heading: 0, width: .2,
      active: true, policy: "coverage", focusWidth: .2, targetId: "local", schedule: { period: 2, duty: 1, phase: 0 } }
  ];
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { sensor: { groups } } }] }, { assess: false });
  const program = install(f, "range-the-shooter", { duration: 5, maxCount: 1 });
  const packet = { ...C.observation(f.w, S, f.ship), standingOrders: program, contacts: [contact] };
  const saved = structuredClone(packet), plan = R.plan(program.responses[0], packet);
  assert.deepEqual(packet, saved, "Rehearsal never changes the delivered packet.");
  assert.equal(plan.value.reason, "aperture-reacquisition");
  assert.ok(Math.abs(plan.orders.systems.sensor.groups[1].width - 2 * Math.asin(.3)) < 1e-12);
  assert.deepEqual(plan.orders.systems.sensor.groups[0], groups[0]);
  await review(f, 0);
  assert.ok(f.ship.systems.sensor.groups[1].width > .2);
  assert.equal(f.ship.captainReview.responses["range-the-shooter"].count, 1);
  await review(f, 5);
  assert.deepEqual(f.ship.systems.sensor.groups, groups, "Timed recovery restores the exact group configuration.");
  await review(f, 40);
  assert.equal(f.ship.captainReview.responses["range-the-shooter"].count, 1, "Reacquisition keeps its finite count budget.");
});
test("G14 ranging searches stale cues within the width cap and respects sensor authority", () => {
  const own = { id: "a", layer: 2, x: 0, y: 0, systems: { sensor: { mode: "track", targetId: "local",
    width: .2, heading: .4, active: true, schedule: { period: 2, duty: 1, phase: 0 } } },
    inventory: [{ id: "s", type: "sensor", hp: 10 }] };
  const p = O.compile({ preset: "range-the-shooter", params: { maxWidth: 1 } }, own);
  const packet = { own, time: 45, contacts: [track()], standingOrders: p };
  const r = p.responses[0], plan = R.plan(r, packet);
  assert.equal(plan.value.reason, "stale-cue-search"); assert.equal(plan.orders.systems.sensor.width, 1);
  assert.equal(plan.orders.systems.sensor.targetId, null);
  for (const maxWidth of [6.2832, 6.29]) {
    const program = O.compile({ preset: "range-the-shooter", params: {
      maxWidth } }, own);
    assert.equal(R.plan(program.responses[0], { ...packet, standingOrders: program }).orders.systems.sensor.width, 2 * Math.PI);
  }
  assert.throws(() => O.compile({ preset: "range-the-shooter", params: { maxWidth: 6.5 } }, own),
    { field: "response.ranging.maxWidth" });
  assert.equal(R.rehearsal(p, packet, {}, O)[0].reason, undefined, "A resolved executable fallback does not claim an unknown current value.");
  p.authority.systems = [];
  assert.equal(R.plan(r, packet).reason, "authority-denied");
  p.authority.systems = ["sensor"]; r.ranging.reacquire = false;
  assert.equal(R.plan(r, packet).met, false);
  assert.throws(() => O.compile({ preset: "range-the-shooter", params: { width: 1, maxWidth: .5 } }, own),
    { field: "response.ranging.maxWidth", message: /at least as wide as width/ });
});
test("G16 stale ranging covers complementary uncovered sectors, conserves hardware and restores provider-free", async () => {
  const f = fixture({ drive: 2, sensor: 4 }), ids = f.ship.inventory.filter(m => m.type === "sensor").map(m => m.id);
  deliver(f, track());
  const groups = [
    { id: "range-reacquire-1", name: "Independent", moduleIds: [ids[0]], mode: "fixed", heading: -Math.PI / 2,
      width: Math.PI, focusWidth: .2, policy: "coverage", active: true, targetId: null, schedule: { period: 2, duty: 1, phase: 0 } },
    { id: "range", name: "Ranging", moduleIds: ids.slice(1), mode: "track", targetId: "local", heading: 0, width: .2,
      focusWidth: .2, policy: "coverage", active: true, schedule: { period: 2, duty: 1, phase: 0 } }
  ];
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { sensor: { groups } } }] }, { assess: false });
  const program = install(f, "range-the-shooter", { duration: 5, maxWidth: Math.PI, maxCount: 1 });
  deliver(f, track()); f.w.time = 45;
  const packet = { ...C.observation(f.w, S, f.ship), standingOrders: program }, before = S.clone(packet), plan = R.plan(program.responses[0], packet);
  const assigned = plan.orders.systems.sensor.groups.slice(1);
  assert.deepEqual(packet, before);
  assert.equal(assigned.length, 3);
  assert.equal(new Set(plan.orders.systems.sensor.groups.map(g => g.id)).size, 4, "Generated group IDs avoid independent groups.");
  assert.deepEqual(plan.orders.systems.sensor.groups[0], groups[0]);
  assert.deepEqual(assigned.flatMap(g => g.moduleIds).sort(), ids.slice(1).sort());
  assigned.forEach(g => {
    assert.ok(g.heading >= 0 && g.heading <= Math.PI);
    assert.ok(g.width <= Math.PI);
    assert.equal(g.targetId, null);
  });
  for (let i = 1; i < assigned.length; i++)
    assert.ok(assigned[i].heading - assigned[i - 1].heading >= (assigned[i].width + assigned[i - 1].width) / 2 - 1e-8);
  assert.ok(Math.abs(plan.value.search.assignedRadians - Math.PI) < .001);
  assert.equal(plan.value.search.remainingUncoveredRadians, 0);
  assert.equal(plan.value.search.durationSeconds, 5);
  const replay = S.clone(f.w), records = [];
  f.runtime.record = async row => {
    if (records.length < 2) assert.equal(f.ship.systems.sensor.groups.length, records.length ? 4 : 2, "Record precedes each actuation.");
    records.push(S.clone(row));
  };
  await review(f, 45); await review(f, 50);
  assert.deepEqual(f.ship.systems.sensor.groups, groups);
  const runtime = Object.assign(C.createRuntime({ replay: true, entries: f.runtime.entries, strategy: C.algorithms }), { turn: 0 });
  for (const at of [45, 50]) await review({ w: replay, runtime }, at);
  assert.deepEqual(S.clone(replay), S.clone(f.w));
  await review(f, 90);
  assert.equal(f.ship.captainReview.responses["range-the-shooter"].count, 1);
});
test("G16 complementary search preserves auto coverage without claiming it and keeps finite sector count", () => {
  const f = fixture({ drive: 1, sensor: 6 }), ids = f.ship.inventory.filter(m => m.type === "sensor").map(m => m.id);
  const groups = [
    { id: "auto", moduleIds: [ids[0]], mode: "auto", heading: 0, width: 2 * Math.PI, active: true, policy: "coverage" },
    { id: "range", moduleIds: ids.slice(1), mode: "track", targetId: "local", heading: 0, width: .2, active: true }
  ];
  const program = install(f, "range-the-shooter", { maxWidth: 1 });
  const packet = { ...C.observation(f.w, S, f.ship), time: 45, standingOrders: program, contacts: [track()],
    own: { ...f.ship, systems: { ...f.ship.systems, sensor: { groups } } } };
  const plan = R.plan(program.responses[0], packet);
  assert.equal(plan.value.search.groups.length, 4);
  assert.ok(plan.value.search.uncoveredRadians > 6.28);
  assert.ok(plan.value.search.remainingUncoveredRadians > 2);
  assert.deepEqual(plan.orders.systems.sensor.groups[0], groups[0]);
  assert.equal(plan.orders.systems.sensor.groups.slice(1).flatMap(g => g.moduleIds).length, 5);
  program.authority.systems = [];
  assert.equal(R.plan(program.responses[0], packet).reason, "authority-denied");
  program.authority.systems = ["sensor"];
  groups[0] = { ...groups[0], mode: "fixed", width: 2 * Math.PI - .02 };
  const tiny = R.plan(program.responses[0], packet);
  assert.ok(tiny.value.search.minimumWindowOverlapRadians > 0);
  assert.ok(tiny.orders.systems.sensor.groups.slice(1).every(g => g.width >= .05 && g.focusWidth >= .05));
  packet.own.inventory = packet.own.inventory.filter(m => m.type !== "sensor" || m.id === ids[1]);
  packet.own.systems.sensor = { mode: "track", targetId: "local", heading: 0, width: .2, active: true };
  program.responses[0].ranging.maxWidth = 2 * Math.PI;
  const fullCircle = R.plan(program.responses[0], packet);
  assert.equal(fullCircle.orders.systems.sensor.width, 2 * Math.PI);
  assert.equal(fullCircle.orders.systems.sensor.focusWidth, Math.PI, "Full-circle search retains valid focusWidth.");
});
test("compact policy card and pure rehearsal show current gates/counts without enlarging routine situation", () => {
  const f = fixture({ drive: 2, shield: 1, sensor: 1 });
  const shield = f.ship.inventory.find(m => m.type === "shield");
  shield.shieldCharge = S.SENSOR.shieldCapacity;
  const program = O.compile({ responses: [{ id: "low-bank", when: "shield-low", shieldBelow: .7, shieldBasis: "lowest",
    description: "Raise bank.", orders: { moduleMissions: { [shield.id]: { strategy: "steady" } } } }] }, f.ship);
  C.assign(f.ship, program);
  const view = P.commander(S.observe(f.w, "a")), before = structuredClone(f.w);
  const card = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "policy" }).data;
  assert.ok(Buffer.byteLength(JSON.stringify(card)) <= 625, JSON.stringify(card));
  assert.equal(card.md1Budget, undefined, "a reflex without a watch cannot spend Decision-1 calls");
  assert.match(card.rows[0][1], /shield-low\(lowest\):1\/"<0.7"/);
  assert.equal(card.rows[0][2], "not-met");
  const rehearsal = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "rehearsal" }).data;
  assert.equal(rehearsal.pure, true); assert.equal(rehearsal.responses[0].wouldFire, false);
  assert.deepEqual(f.w, before);
  shield.shieldCharge = .5 * S.SENSOR.shieldCapacity;
  const next = P.commander(S.observe(f.w, "a"));
  assert.equal(P.inspect(next, { kind: "officers", id: f.ship.id, facet: "rehearsal" }).data.responses[0].wouldFire, true);
  const validation = S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], captain: program }] }, { assess: false });
  assert.ok(Buffer.byteLength(JSON.stringify(P.validationSummary(validation).captainPolicy[0])) <= 600);
  assert.equal(P.situation(next).captainCards, undefined);
  assert.ok(P.inspect(next, { kind: "officers", id: f.ship.id, facet: "policy-detail" }).data.effective);
});
test("received-fire protective presets face every known-width bank, sync-open and restore without touching flight/capture clocks", async () => {
  for (const name of ["hold-site", "shield-on-fire"]) {
    const f = fixture({ drive: 2, laser: 1, shield: 2, capture: 1 });
    Object.assign(f.ship.systems.shield, { enabled: false, mode: "fixed", heading: 1.08, width: Math.PI, strategy: "cycle" });
    S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: { mode: "sequence",
      legs: [{ mode: "coast", duration: 100 }, { mode: "burn", heading: 0, power: .1, duration: 5 }] } }] }, { assess: false });
    const capture = f.ship.inventory.find(m => m.type === "capture");
    capture.mission = { mode: "capture", bodyId: f.w.bodies[0].id };
    f.ship.extraction = { excavation: 123, coupling: 17, complete: false };
    const shields = f.ship.inventory.filter(m => m.type === "shield");
    for (const m of shields) m.mission = { ...f.ship.systems.shield, heading: m === shields[0] ? 1.08 : 2.4, width: m === shields[0] ? Math.PI : .5 };
    const baseline = shields.map(m => S.clone(m.mission)), flight = S.clone(f.ship.flight),
      progress = S.clone(f.ship.flightProgress), work = S.clone(f.ship.extraction), captureMission = S.clone(capture.mission);
    const program = install(f, name);
    await review(f, 0); beam(f, 5, -2.17); await review(f, 5);
    shields.forEach((m, i) => {
      assert.equal(m.mission.heading, -2.17); assert.equal(m.mission.mode, "fixed");
      assert.equal(m.mission.width, baseline[i].width);
      assert.equal(m.mission.strategy, "sync-open"); assert.equal(m.mission.syncSystem, "laser");
    });
    assert.deepEqual(f.ship.flight, flight); assert.deepEqual(f.ship.flightProgress, progress);
    assert.deepEqual(f.ship.extraction, work); assert.deepEqual(capture.mission, captureMission);
    await review(f, 35);
    assert.deepEqual(shields.map(m => m.mission), baseline);
    assert.deepEqual(f.ship.flight, flight); assert.deepEqual(f.ship.flightProgress, progress);
    assert.deepEqual(f.ship.extraction, work); assert.deepEqual(capture.mission, captureMission);
    const packet = C.observation(f.w, S, f.ship); packet.time = 36;
    assert.equal(O.responseOrders(program.responses[0], packet).moduleMissions, undefined, "old/future light is not fresh facing evidence");
    packet.time = 4;
    assert.equal(O.responseOrders(program.responses[0], packet).moduleMissions, undefined);
    const kept = O.compile({ preset: name, params: { facing: "keep" } }, f.ship);
    packet.time = 5;
    assert.equal(O.responseOrders(kept.responses[0], packet).moduleMissions, undefined);
  }
});
test("deterministic compositions compile, retain per-component parameters and reject competing writers with recovery", () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1, sensor: 1, warhead: 1 });
  for (const names of [["hold-site", "range-the-shooter"], ["evade-on-fire", "range-the-shooter"], ["hold-site", "launch-on-threat"]]) {
    const program = install(f, names, { [names[1]]: { cooldown: 45 } });
    assert.equal(O.needsCompile(program), false);
    assert.equal(f.ship.captain.compilation.status, "deterministic");
    assert.deepEqual(program.preset, names);
    assert.equal(program.presetParameters[names[1]].values.cooldown, 45);
    assert.ok(program.presetParameters[names[1]].defaults.includes("maxCount"));
    assert.ok(!program.presetParameters[names[1]].defaults.includes("cooldown"));
    assert.ok(program.responses.some(r => program.entrySources.responses[r.id] === `preset:${names[1]}`));
  }
  for (const names of [["evade-on-fire", "launch-on-threat"], ["hold-site", "shield-on-fire"]])
    assert.throws(() => O.compile({ preset: names }, f.ship), e => e.issues[0].code === "CAPTAIN_PRESET_CONFLICT" &&
      e.issues[0].presets.length === 2 && e.issues[0].conflictingPreset === names[1]);
  assert.throws(() => O.compile({ preset: ["hold-site", "range-the-shooter"], params: { cooldown: 30 } }, f.ship),
    e => e.issues[0].path === "params" && !e.issues[0].conflictingPreset);
  assert.throws(() => O.compile({ preset: ["evade-on-fire", "range-the-shooter"],
    authority: { flightModes: [], systems: ["sensor"] } }, f.ship), /burn authority/);
  assert.throws(() => O.compile({ preset: ["hold-site", "range-the-shooter"] },
    { ...f.ship, inventory: f.ship.inventory.filter(m => m.type !== "sensor") }), e => e.missingHardware === "sensor");
  assert.throws(() => O.compile({ preset: "hold-site", authority: { flightModes: [], systems: ["shield"], moduleMissions: false } }, f.ship),
    /moduleMissions authority/);
  assert.doesNotThrow(() => O.compile({ preset: "hold-site", params: { facing: "keep" },
    authority: { flightModes: [], systems: ["shield"], moduleMissions: false } }, f.ship));
  assert.throws(() => C.validateProgram(O.compile({ preset: ["hold-site", "range-the-shooter"], responses: [
    { id: "composed-presets", when: "incoming-beams", orders: { systems: { sensor: { enabled: true } } } }] }, f.ship)),
    /unique/);
});
test("composed protection and ranging act in the same review and replay each component's restoration exactly", async () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1, sensor: 1 });
  Object.assign(f.ship.systems.shield, { mode: "fixed", width: Math.PI, heading: 1, enabled: false });
  f.ship.inventory.find(m => m.type === "shield").mission = S.clone(f.ship.systems.shield);
  Object.assign(f.ship.systems.sensor, { mode: "off", active: false, schedule: null });
  install(f, ["hold-site", "range-the-shooter"], { "range-the-shooter": { duration: 5, maxCount: 1 } });
  const initial = S.clone(f.w);
  const sensorBefore = S.clone(f.ship.systems.sensor), flight = S.clone(f.ship.flight);
  await review(f, 0); beam(f, 5, -2); await review(f, 5);
  assert.equal(f.ship.systems.sensor.heading, -2);
  assert.equal(f.ship.inventory.find(m => m.type === "shield").mission.heading, -2);
  assert.equal(f.ship.captainReview.responses["range-the-shooter"].count, 1);
  assert.equal(f.ship.captainReview.responses["hold-site-fire"].at, 5);
  await review(f, 10); assert.deepEqual(f.ship.systems.sensor, sensorBefore);
  await review(f, 35); assert.equal(f.ship.inventory.find(m => m.type === "shield").mission.heading, 1);
  assert.deepEqual(f.ship.flight, flight);
  const replay = { w: initial, ship: initial.ships[0], runtime: Object.assign(C.createRuntime({
    strategy: C.algorithms, replay: true, entries: f.runtime.entries }), { turn: 0 }) };
  await review(replay, 0); beam(replay, 5, -2); await review(replay, 5); await review(replay, 10); await review(replay, 35);
  assert.deepEqual(replay.w, f.w);
});
test("a waiting watch receives fire evidence without retriggering protection or delaying shield restoration", async () => {
  const f = fixture({ drive: 2, shield: 1 });
  const before = { ...f.ship.systems.shield, mode: "fixed", heading: 1, width: Math.PI, enabled: false };
  f.ship.systems.shield = S.clone(before);
  const shield = f.ship.inventory.find(m => m.type === "shield");
  shield.mission = S.clone(before);
  const program = O.compile({ preset: "hold-site" }, f.ship);
  C.assign(f.ship, { ...program, watch: { verbs: [], points: [], decisionSeconds: 30, escalations: [] } });
  const delivered = [];
  f.runtime = Object.assign(C.createRuntime({ strategy: {
    id: "waiting-watch", version: "1", coreReflexes: true,
    decide(packet) { delivered.push(...packet.events); return { kind: "continue" }; },
  } }), { turn: 0 });
  await review(f, 0);
  beam(f, 5, -2);
  await review(f, 5);
  assert.equal(shield.mission.heading, -2);
  assert.equal(shield.mission.enabled, true);
  assert.ok(f.ship.captainReview.pendingEvents.includes("incoming-beams"));
  for (let time = 5.5; time < 35; time += .5) await review(f, time);
  assert.equal(shield.mission.heading, -2);
  await review(f, 35);
  assert.deepEqual(shield.mission, before);
  assert.equal(delivered.filter(event => event === "incoming-beams").length, 1);
  assert.deepEqual(f.runtime.entries.filter(entry => entry.decision.actionId === "hold-site-fire").map(entry => entry.time), [5, 35]);
});
test("one stationary contact triggers a watched response once and the officer receives one crossing", async () => {
  const f = fixture({ drive: 2, shield: 1 });
  f.ship.inventory.find(m => m.type === "shield").mission = S.clone(f.ship.systems.shield);
  const program = O.compile({ preset: "hold-site", params: { facing: "keep" } }, f.ship);
  program.responses = [{ ...program.responses[0], when: "contacts" }];
  C.assign(f.ship, { ...program, watch: { verbs: [], points: [], decisionSeconds: 30, escalations: [] } });
  const crossings = [];
  f.runtime = Object.assign(C.createRuntime({ strategy: {
    id: "contact-watch", version: "1", coreReflexes: true,
    decide(packet) { if (packet.events.includes("contacts")) crossings.push(packet.time); return { kind: "continue" }; },
  } }), { turn: 0 });
  await review(f, 0);
  deliver(f, track("stationary", 5));
  await review(f, 5);
  assert.equal(f.ship.systems.shield.enabled, true);
  for (let time = 5.5; time < 35; time += .5) await review(f, time);
  assert.equal(f.ship.systems.shield.enabled, true);
  await review(f, 35);
  assert.deepEqual(f.runtime.entries.filter(entry => entry.decision.actionId === "hold-site-fire").map(entry => entry.time), [5, 35]);
  assert.equal(f.ship.systems.shield.enabled, false);
  assert.equal(crossings.length, 1);
});
test("a callback that selects the beam response receives that inbox only once", async () => {
  const f = fixture({ drive: 2, shield: 1 });
  const program = O.compile({ preset: "hold-site" }, f.ship);
  C.assign(f.ship, { ...program, watch: { verbs: [], points: [], decisionSeconds: 30, escalations: [] } });
  const deliveries = new Map();
  f.runtime = Object.assign(C.createRuntime({ strategy: {
    id: "beam-watch", version: "1", coreReflexes: false,
    decide(packet) {
      if (packet.own.id === f.ship.id) deliveries.set(packet.time, packet.events);
      return packet.actions.length ? { kind: "select", actionId: packet.actions[0].id } : { kind: "continue" };
    },
  } }), { turn: 0 });
  await review(f, 0);
  beam(f, 5);
  await review(f, 5);
  assert.equal(f.ship.systems.shield.enabled, true);
  await review(f, 30);
  assert.ok(deliveries.get(5)?.includes("incoming-beams"));
  assert.ok(deliveries.has(30));
  assert.ok(!deliveries.get(30).includes("incoming-beams"));
});
test("replay uses acknowledged beam delivery even when a non-delegating adapter reports reflex-first", async () => {
  const live = fixture({ drive: 2, shield: 1 });
  const program = O.compile({ preset: "hold-site" }, live.ship);
  C.assign(live.ship, { ...program, watch: { verbs: [], points: [], decisionSeconds: 30, escalations: [] } });
  const world = S.clone(live.w);
  const adapter = require("../officer-policy.cjs").officers({ decision: { id: "inbox-fixture", version: "1",
    prepare({ states }) { return states.next().value; },
    async choose({ questions }) { return { [questions.action ? "action" : "duty"]: { choice: "continue" } }; },
  } });
  live.runtime = Object.assign(C.createRuntime({ strategy: { ...adapter, coreReflexes: false } }), { turn: 0 });
  const play = async f => {
    await review(f, 0);
    beam(f, 5);
    await review(f, 5);
    await review(f, 30);
  };
  await play(live);
  const receipt = live.runtime.entries.find(entry => entry.shipId === live.ship.id && entry.time === 5);
  assert.equal(receipt.routing.reason, "reflex-first");
  assert.equal(receipt.decision.actionId, "hold-site-fire");
  const replay = { w: world, ship: world.ships[0],
    runtime: Object.assign(C.createRuntime({ entries: live.runtime.entries, replay: true }), { turn: 0 }) };
  await play(replay);
  assert.equal(receipt.inboxAcknowledged, true);
  assert.equal(C.hash(replay.w), C.hash(live.w));
});
test("local builtin decisions retain unchanged shield provenance and respond to new bearings and hardware losses", async () => {
  const recorded = fixture({ drive: 2, shield: 1 });
  const before = { ...recorded.ship.systems.shield, mode: "fixed", heading: .4, enabled: true, strategy: "steady" };
  recorded.ship.systems.shield = S.clone(before);
  recorded.ship.inventory.find(m => m.type === "shield").mission = S.clone(before);
  install(recorded, "hold-site");
  const world = S.clone(recorded.w), local = { w: world, ship: world.ships[0],
    runtime: Object.assign(C.createRuntime({ recordProvider() { assert.fail("A builtin cannot write a provider receipt."); } }),
      { turn: 0 }) };
  for (const f of [recorded, local]) {
    const shield = f.ship.inventory.find(m => m.type === "shield");
    beam(f, 0);
    await review(f, 0);
    assert.equal(f.w.captainLog.at(-1).effectiveTransition.writeEffect, "no-op");
    beam(f, 5, -2);
    await review(f, 5);
    assert.equal(shield.mission.heading, -2);
    shield.hp = 0;
    beam(f, 36, 1);
    await review(f, 36);
    assert.equal(shield.mission.heading, .4, "capability loss retires the response, even on dead hardware");
    assert.ok(!f.w.captainLog.some(row => row.time === 36 && row.decision.actionId === "hold-site-fire"));
  }
  assert.ok(recorded.w.captainLog.some(entry => entry.requestHash));
  assert.ok(!world.captainLog.some(entry => Object.hasOwn(entry, "requestHash")));
  assert.deepEqual(local.ship.captain.trace, recorded.ship.captain.trace);
  assert.deepEqual(world.captainLog, recorded.w.captainLog.map(({ requestHash, ...entry }) => entry));
});
test("compact cards distinguish configured cooldown from remaining wait, staged from installed and no-op writes", async () => {
  const f = fixture({ drive: 2, shield: 1, laser: 1, sensor: 1 });
  const program = install(f, "evade-on-fire", { cooldown: 30 });
  let view = P.commander(S.observe(f.w, "a"));
  let card = P.captainPolicyCard(view, view.own[0], program);
  assert.equal(card.parameters["evade-on-fire"].values.cooldown, 30);
  assert.deepEqual(card.rows[0][5], [0, 30]);
  assert.match(card.columns[5], /Left\/configured/);
  Object.assign(f.ship.systems.shield, { enabled: true, strategy: "sync-open", syncSystem: "laser", mode: "fixed", heading: .4, width: Math.PI });
  const shield = f.ship.inventory.find(m => m.type === "shield");
  shield.mission = S.clone(f.ship.systems.shield);
  install(f, "hold-site", { facing: "keep" });
  await review(f, 0); beam(f, 5); await review(f, 5);
  view = P.commander(S.observe(f.w, "a"));
  card = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "policy" }).data;
  assert.equal(card.state, "installed"); assert.equal(card.last[0].writeEffect, "no-op");
  assert.equal(card.last[0].responseId, "hold-site-fire");
  const staged = O.compile({ preset: ["hold-site", "range-the-shooter"] }, f.ship);
  card = P.captainPolicyCard(view, view.own[0], staged, { captain: staged });
  assert.equal(card.state, "staged"); assert.equal(card.installed.preset, "hold-site");
  assert.deepEqual(card.preset, ["hold-site", "range-the-shooter"]);
  assert.match(card.feasibility?.options || "", /range-the-shooter/);
  assert.ok(Buffer.byteLength(JSON.stringify(card)) < 4096);
});
test("evade deterministically chooses the public-surface-clear lateral candidate and warns on installation", async () => {
  const f = fixture({ drive: 2, laser: 1 });
  f.w.bodies = [{ id: "rock", name: "Rock", kind: "moon", radius: 1000, mu: 100000 }];
  f.w.rules.executionWindow = 60;
  f.w.relics = []; f.w.relic = { kind: "lost" }; f.w.sites = {}; f.w.publicStartingSites = [];
  Object.assign(f.ship, { layer: 0, x: 1020, y: 0, vx: 0, vy: 0 });
  const program = install(f, "evade-on-fire", { duration: 10 });
  const command = { groups: [{ shipIds: [f.ship.id], captain: program }] };
  const unassessed = S.validateCommands(f.w, "a", command, { assess: false });
  assert.equal(unassessed.captainPolicy[0].reflexes[0].escape.status, "rechecked-at-trigger");
  assert.ok(!unassessed.warnings?.some(w => w.code === "CAPTAIN_EVASION_SURFACE_RISK"),
    "Skipping a rehearsal is not evidence that public geometry blocks evasion.");
  const validation = S.validateCommands(f.w, "a", command);
  const warning = validation.warnings.find(w => w.code === "CAPTAIN_EVASION_SURFACE_RISK");
  assert.ok(warning);
  assert.equal(warning.actual, validation.captainPolicy[0].reflexes[0].escape.incomingBearingsCovered);
  assert.ok(warning.forecast.blockedBearings.length > 0);
  beam(f, 0, Math.PI / 2);
  await review(f, 0);
  assert.equal(f.ship.flight.mode, "burn");
  assert.ok(Math.cos(f.ship.flight.heading) > .99, "inward lateral candidate collides; outward candidate wins");
  assert.equal(f.ship.captain.lastDecision.status, "decided");
});
test("no validated evasion candidate retains the installed program and standing flight with a structured recovery", async () => {
  const f = fixture({ drive: 2, laser: 1 }), program = install(f, "evade-on-fire");
  const prior = S.clone(f.ship.flight), validate = S.validateCommands;
  S.validateCommands = (w, side, command, options) => {
    if (command.groups?.some(g => g.flight?.mode === "burn")) throw Object.assign(new Error("Blocked candidate"),
      { code: "INVALID_COMMAND", issues: [{ code: "PREDICTED_SURFACE_IMPACT" }] });
    return validate(w, side, command, options);
  };
  try { beam(f, 0); await review(f, 0); }
  finally { S.validateCommands = validate; }
  assert.deepEqual(f.ship.flight, prior); assert.deepEqual(f.ship.captain.program, program);
  assert.notEqual(f.ship.captain.lastDecision.status, "fallback");
  const event = f.w.events.find(e => e.type === "captain-escape-blocked");
  assert.ok(event.activity.trigger.blocked.every(b => b.reason === "PREDICTED_SURFACE_IMPACT"));
  assert.match(event.activity.trigger.recovery, /safe flight/);
});
test("evade restoration validates preserved sequence clocks rather than restarting a goal from leg zero", async () => {
  const f = fixture({ drive: 2, laser: 1 });
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 100 }, { mode: "burn", heading: 0, power: .1, duration: 1000 }] } }] }, { assess: false });
  f.ship.flightProgress.index = 1;
  const prior = S.clone(f.ship.flight), progress = S.clone(f.ship.flightProgress);
  install(f, "evade-on-fire", { duration: 5 });
  beam(f, 0); await review(f, 0);
  const validate = S.validateCommands;
  S.validateCommands = (w, side, command, options) => {
    // Surface-impact forecasts are assessment-only; the apply-equivalent hardware check (assess:false) still runs.
    if (options?.assess !== false && command.groups?.some(g => g.flight?.mode === "sequence")) throw Object.assign(new Error("Restart collides"),
      { code: "INVALID_COMMAND", issues: [{ code: "PREDICTED_SURFACE_IMPACT" }] });
    return validate(w, side, command, options);
  };
  try { await review(f, 5); }
  finally { S.validateCommands = validate; }
  assert.deepEqual(f.ship.flight, prior); assert.deepEqual(f.ship.flightProgress, progress);
  assert.equal(flightResponse(f.ship, "evasion"), undefined);
  assert.equal(f.ship.captain.lastDecision.status, "decided");
});
test("rehearsal measures shield drain and pressure/coverage, names exact writes and never mutates trend state", () => {
  const f = fixture({ drive: 2, shield: 1, sensor: 1 }), shield = f.ship.inventory.find(m => m.type === "shield");
  shield.shieldCharge = .5 * S.SENSOR.shieldCapacity;
  const patch = { moduleMissions: { [shield.id]: { enabled: true } } };
  const program = O.compile({ responses: [
    { id: "drain", when: "shield-draining", secondsToEmpty: 5, description: "Protect reserve.", orders: patch },
    { id: "coverage", when: "coverage-loss", coverageBelow: .7, description: "Raise bank.", orders: patch }
  ] }, f.ship);
  const packet = { ...C.observation(f.w, S, f.ship), time: 2, lastDamageAt: 2 };
  const review = { reactions: { shieldTrend: { at: 0, fraction: 1 } } }, before = structuredClone(review);
  const rows = O.rehearse(program, packet, review);
  assert.equal(rows[0].value, 2); assert.equal(rows[0].wouldFire, true);
  assert.equal(rows[1].value, 0); assert.equal(rows[1].wouldFire, true);
  assert.equal(rows[1].writes, `${shield.id}.enabled`);
  assert.deepEqual(review, before);
  packet.lastDamageAt = -100;
  assert.equal(O.rehearse(program, packet, review)[1].wouldFire, false);
  assert.equal(O.rehearse(program, packet, {})[0].reason, "current-value-unavailable");
});
test("execution restores a short cue at expiry rather than its later review cadence", async () => {
  const f = fixture({ drive: 2, sensor: 1, capture: 1 });
  const program = install(f, "range-the-shooter", { duration: 3, maxCount: 1 });
  program.reviewSeconds = 15; C.assign(f.ship, program);
  const before = S.clone(f.ship.systems.sensor);
  beam(f, 0); await review(f, 0);
  await S.advance(f.w, 60, { strategy: C.algorithms });
  const last = f.ship.captainReview.responses["range-the-shooter"];
  assert.equal(last.revertedAt, 3);
  assert.equal(last.count, 1);
  assert.equal(f.ship.systems.sensor.mode, before.mode);
  assert.equal(f.ship.systems.sensor.heading, before.heading);
  assert.equal(f.w.time, 60, "A reflex does not shorten the commander's shared window.");
});
test("losing the sensor retires its outstanding cue before repair", async () => {
  const f = fixture({ drive: 2, sensor: 1 });
  install(f, "range-the-shooter", { duration: 5, maxCount: 1 });
  const before = S.clone(f.ship.systems.sensor), sensor = f.ship.inventory.find(m => m.type === "sensor");
  beam(f, 0, -.8); await review(f, 0);
  const expiry = () => require("../mission-ledger.cjs").responseExpiry(f.ship, "range-the-shooter", f.w);
  assert.equal(expiry()?.at, 5);
  sensor.hp = 0;
  await review(f, 1);
  assert.equal(expiry(), undefined);
  assert.deepEqual(f.ship.systems.sensor, before);
  sensor.hp = sensor.maxHp;
  await review(f, 40);
  assert.deepEqual(f.ship.systems.sensor, before);
  assert.equal(expiry(), undefined);
});
test("hidden enemy pose changes cannot change deterministic choices with identical delivered evidence", async () => {
  for (const preset of ["clear-fire-lane", "launch-on-threat", "range-the-shooter"]) {
    const f = fixture(); install(f, preset);
    deliver(f, track());
    f.ship.receivedIntel.friendly = { friend: { id: "friend", layer: 2, x: 250, y: 0, vx: 0, vy: 0,
      radius: 1, epoch: 0, accelerationBound: 0, positionSigma: 0 } };
    beam(f, 0);
    const other = { w: S.clone(f.w), runtime: Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 }) };
    other.ship = other.w.ships[0];
    Object.assign(other.w.ships[1], { x: -9e8, y: 8e8, vx: 333, vy: -222 });
    await review(f, 0); await review(other, 0);
    assert.deepEqual(other.ship.flight, f.ship.flight, preset);
    assert.deepEqual(other.ship.systems, f.ship.systems, preset);
    assert.deepEqual(other.runtime.entries, f.runtime.entries, preset);
  }
});
const payload = (over = {}) => ({ ...track("pay"), vx: -10,
  bands: { warhead: { state: "present", confidence: .99, snr: 10, epoch: 0 } }, ...over });
function payloadPacket(f, contact = payload(), time = 0) {
  deliver(f, contact); f.w.time = time;
  return { ...C.observation(f.w, S, f.ship), time };
}
test("drive/shield proxy requires both original fresh bands without claiming payload identity", () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 }), gates = { ...R.payloadDefaults,
    band: "drive", requireBands: ["shield"], minConfidence: .5, minClosingKmS: 5 };
  const c = payload({ bands: { drive: { state: "present", confidence: .99, snr: 20, epoch: 0 },
    shield: { state: "present", confidence: .99, snr: 10, epoch: 0 },
    warhead: { state: "weak", confidence: .08, snr: .1, epoch: 0 } } });
  assert.equal(R.payloadThreats(payloadPacket(f, c), gates).length, 1);
  assert.deepEqual(R.payloadThreats(payloadPacket(f, { ...c, bands: { drive: c.bands.drive } }), gates), []);
  assert.deepEqual(R.payloadThreats(payloadPacket(f, { ...c, bands: { ...c.bands,
    shield: { ...c.bands.shield, epoch: -20 } } }), gates), [], "a fresh relay does not freshen an old band");
  assert.deepEqual(R.payloadThreats(payloadPacket(f, { ...c, vx: 10 }), gates), []);
  replaceDeliveredContacts(f.w, "a", [{ ...c, ownerId: "other-receiver" }]);
  assert.deepEqual(R.payloadThreats(C.observation(f.w, S, f.ship), gates), []);
});
test("CURRENT groups actual owners/apertures and current fire gates before historical notices", () => {
  const f = fixture({ drive: 3, sensor: 2, shield: 2, laser: 2 });
  install(f, ["hold-site", "range-the-shooter", "payload-defense"]);
  deliver(f, { ...track("local"), fireControl: { evaluatedAt: 0, eligible: true, reasons: [] } });
  const own = S.observe(f.w, "a"), s = own.own[0], sensors = s.inventory.filter(m => m.type === "sensor");
  s.effectiveSensors = [{ moduleIds: sensors.map(m => m.id), mode: "fixed", heading: .4, width: .25, active: true,
    schedule: { period: 2, duty: .4, phase: 0 } }];
  sensors[0].missionOwners = { mode: { kind: "reflex", id: "cue", at: 0 } };
  s.captain.trace = { entries: [{ at: -5, id: "old", status: "blocked", reason: "historical-rejection" }], omitted: 0 };
  s.systems.laser = { ...s.systems.laser, enabled: true, mode: "track", targetId: "local", targetIds: ["local"] };
  const pictureOwner = s.contactPictureOwnerId ?? s.id;
  own.contacts = [{ ...track("local"), ownerId: pictureOwner, fireControl: { evaluatedAt: 0, eligible: true, reasons: [] } }];
  s.fireControl = { targets: [{ contactId: "local", at: -5, withheld: { "target-occluded": 10 }, pulsesEmitted: 0 }] };
  own.own.push({ ...S.clone(s), id: "dead", alive: false });
  const view = P.commander(own), current = P.inspect(view, { kind: "officers", facet: "current" });
  while (current.next) {
    const page = P.inspect(view, current.next);
    current.data.push(...page.data); current.next = page.next;
  }
  assert.equal(current.next, null);
  assert.ok(current.data.every(row => !row[0].includes("(dead)") && !JSON.stringify(row).includes("historical-rejection")));
  const sensorRows = current.data.filter(row => row[0].includes("/ sensor"));
  assert.equal(sensorRows.length, 2, "different field owners do not merge");
  assert.ok(sensorRows.every(row => row[2].includes("aperture=0.25rad")));
  assert.ok(sensorRows.every(row => row[2].includes("duty=0.4")));
  assert.ok(sensorRows.some(row => row[1].includes("reflex:cue")));
  const laser = current.data.find(row => row[0].includes("/ laser"));
  assert.match(laser[3], /payload-defense:warhead/);
  assert.match(laser[5], /local:eligible/);
  assert.doesNotMatch(laser[5], /target-occluded/, "a historical rejection is not a current veto");
  s.systems.laser.mode = "auto";
  const aged = { ...track("old-local", -30), ownerId: pictureOwner };
  own.contacts.push(aged);
  s.receivedIntel = { ...s.receivedIntel, contacts: { ...s.receivedIntel.contacts, [aged.id]: aged } };
  const auto = P.inspect(P.commander(own), { kind: "officers", id: s.id, facet: "current" });
  while (auto.next) {
    const page = P.inspect(P.commander(own), auto.next);
    auto.data.push(...page.data); auto.next = page.next;
  }
  const autoLaser = auto.data.find(row => row[0].includes("/ laser"));
  assert.doesNotMatch(autoLaser[5], /old-local:/);
  assert.match(autoLaser[5], /aged\/bearing candidates/);
  const trace = P.inspect(view, { kind: "officers", id: s.id, facet: "trace" });
  assert.equal(trace.data[0].record, "CURRENT");
  assert.equal(trace.data[0].rows.length + trace.data[0].omittedRows, current.total - 1);
  assert.equal(P.inspect(view, trace.history).data[0].reason, "historical-rejection");
  assert.ok(Buffer.byteLength(JSON.stringify(new (require("../officer-context.cjs").ResultStore)().publish(trace, 4096))) <= 4096);
});
function fullCurrent(view, query, context = {}) {
  const result = P.inspect(view, query, context);
  while (result.next) {
    const page = P.inspect(view, result.next, context);
    result.data.push(...page.data); result.next = page.next;
  }
  result.data = result.data.filter(row => !Array.isArray(row) || !row[0].includes("/ EFFECTIVE ORDER DIFF"));
  return result;
}
test("G16 CURRENT joins per-field authored/effective/draft owner, trigger and restoration with explicit fire floors", async () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 }), laser = f.ship.inventory.find(m => m.type === "laser");
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { laser: { maxEvidenceAge: 20 } } }] }, { assess: false });
  const program = O.compile({ responses: [{ id: "tight-age", when: "incoming-beams", description: "Temporarily tighten firing age.",
    orders: { moduleMissions: { [laser.id]: { maxEvidenceAge: 6 } } }, revert: { afterSeconds: 5, restore: "pre-response" } }] }, f.ship);
  C.assign(f.ship, program); beam(f, 0); await review(f, 0);
  const view = P.commander(S.observe(f.w, "a")), command = { groups: [{ shipIds: [f.ship.id],
    moduleMissions: { [laser.id]: { maxEvidenceAge: 30, firePolicy: "eliminate" } } }] };
  const context = { command, draft: { id: "own-draft", revision: 2, hash: "draft-two", snapshotId: P.snapshot(view) } };
  const saved = S.clone({ view, command }), current = fullCurrent(view, { kind: "officers", id: laser.id, facet: "current" }, context);
  const age = current.data.find(row => row[0].includes("field laser.maxEvidenceAge"));
  assert.equal(age[2].authored, 20); assert.equal(age[2].effective, 6);
  assert.equal(age[1].id, "tight-age");
  assert.equal(age[2].nextBoundary.authored, 30); assert.equal(age[2].nextBoundary.effective, 30);
  assert.equal(age[2].nextBoundary.owner.kind, "commander");
  assert.equal(age[2].nextBoundary.owner.status, "staged-not-installed");
  assert.equal(age[3].lastFireAt, 0); assert.equal(age[4].condition.quietSeconds, 5);
  assert.match(age[4].boundaryEffect, /supersedes/);
  const floor = current.data.find(row => row[0].includes("field laser.expectedHitFloor"));
  assert.equal(floor[2].effective.probability, view.rules.combat.hitThreshold);
  assert.equal(floor[2].effective.comparison, ">=");
  assert.equal(floor[2].nextBoundary.effective.probability, 0);
  assert.equal(floor[2].nextBoundary.effective.comparison, ">");
  assert.equal(floor[2].nextBoundary.effective.standardThresholdBypassed, true);
  assert.equal(floor[2].nextBoundary.owner.policyOwner.kind, "commander");
  assert.equal(current.draft.hash, context.draft.hash);
  const first = P.inspect(view, { kind: "officers", id: laser.id, facet: "current" }, context);
  assert.equal(first.fields.draftHash, "draft-two");
  assert.throws(() => P.inspect(view, first.fields, { ...context, draft: { ...context.draft, hash: "draft-three" } }), /boundary diff changed/);
  const capped = fullCurrent(view, { kind: "officers", id: laser.id, facet: "current" }, {
    command: { groups: [{ shipIds: [f.ship.id], moduleMissions: { [laser.id]: { maxEvidenceAge: 30 } } }] } });
  const cap = capped.data.find(row => row[0].includes("field laser.maxEvidenceAge"))[2].nextBoundary;
  assert.equal(cap.authored, 30); assert.equal(cap.effective, 8);
  assert.equal(cap.owner.id, "standard-fire-age"); assert.equal(cap.owner.authoredOwner.kind, "commander");
  assert.deepEqual(S.clone({ view, command }), saved);
});
test("G16 CURRENT projects actual topology cue clearing and split authority without altering own state", () => {
  const f = fixture({ drive: 2, sensor: 1 }), sensor = f.ship.inventory.find(m => m.type === "sensor");
  deliver(f, track("donor-local"));
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { sensor: {
    mode: "track", targetId: "donor-local", width: .2, active: true } } }] }, { assess: false });
  const command = { reconfigure: [{ kind: "separate", shipId: f.ship.id, moduleIds: [sensor.id], childId: "a-child" }], groups: [] };
  const view = P.commander(S.observe(f.w, "a")), saved = S.clone(view);
  const result = fullCurrent(view, { kind: "officers", id: sensor.id, facet: "current" }, { command });
  const mode = result.data.find(row => row[0].includes("field sensor.mode"));
  assert.equal(mode[2].effective, "track"); assert.equal(mode[2].nextBoundary.effective, "off");
  assert.equal(mode[2].nextBoundary.shipId, "a-child"); assert.equal(mode[2].nextBoundary.action, "transfer");
  assert.equal(mode[2].nextBoundary.owner.source, "topology");
  assert.equal(mode[7].nextSource, "split-default");
  const target = result.data.find(row => row[0].includes("field sensor.targetId"));
  assert.equal(target[2].nextBoundary.effective, null);
  assert.deepEqual(S.clone(view), saved);
  const actual = S.clone(f.w);
  S.applyCommands(actual, "a", command, { assess: false });
  assert.equal(actual.ships.find(s => s.id === "a-child").systems.sensor.groups[0].mode, mode[2].nextBoundary.effective);
});
test("G14 CURRENT names actual group owners, permissions, firing/rearm gates and newest retained field writes", () => {
  const f = fixture({ drive: 2, sensor: 1 });
  install(f, "range-the-shooter");
  const own = S.observe(f.w, "a"), s = own.own[0], sensor = s.inventory.find(m => m.type === "sensor");
  s.systems.sensor.groups = [{ id: "range", moduleIds: [sensor.id], mode: "fixed", active: true, width: .8, heading: 1 }];
  s.effectiveSensors = structuredClone(s.systems.sensor.groups);
  sensor.missionOwners = { heading: { kind: "commander", at: 1 } };
  s.systemOwners ||= {}; s.systemOwners.sensor ||= {};
  s.systemOwners.sensor.groups = { kind: "reflex", id: "range-the-shooter", at: 25 };
  s.captain.responseState = [{ id: "range-the-shooter", runtime: { at: 25, count: 1, rearmPending: true,
    lastSkip: { at: 40, reason: "cooldown" } } }];
  s.captain.trace = { omitted: 0, entries: [
    { at: 5, id: "old", status: "skipped", reason: "old-review" },
    { at: 25, id: "range-the-shooter", status: "applied", changes: [{ field: `modules.${sensor.id}.width`,
      before: { value: .2 }, after: { value: .8 } }] },
    { at: 30, lastAt: 40, id: "range-the-shooter", status: "skipped", reason: "cooldown", inputs: { evaluatedAt: 30 },
      latestInputs: { evaluatedAt: 40 }, latestClocks: { at: 40 } }
  ] };
  own.time = 40;
  const view = P.commander(own), current = fullCurrent(view, { kind: "officers", id: s.id, facet: "current" });
  const row = current.data.find(r => r[0].includes("/ sensor"));
  assert.match(row[1], /reflex:range-the-shooter@25/);
  assert.doesNotMatch(row[1], /commander@1/);
  assert.match(row[2], /group=range \(overrides hull fields\)/);
  assert.match(row[3], /last fire@25.*rearm=pending.*cooldown/);
  assert.match(row[6], /range-the-shooter@25 applied.*0.2→0.8/);
  assert.match(row[7], /sensor: delegated/);
  const trace = P.inspect(view, { kind: "officers", id: s.id, facet: "trace" });
  const history = P.inspect(view, trace.history).data;
  assert.equal(history[0].at, 40); assert.equal(history[0].firstAt, 30);
  assert.equal(history[0].inputs.evaluatedAt, 40); assert.equal(history[0].clocks.at, 40);
  assert.equal(s.captain.trace.entries[2].at, 30, "The projection preserves the stored chronological trace.");
  const patch = { systems: { sensor: { heading: 2 } } };
  assert.equal(Commands.moduleOwner(s, sensor, "heading", patch).status, "staged-not-installed", "A new whole-system edit retasks the group field.");
});
test("G14 a replacement program never coalesces its reviews into an older same-ID response", async () => {
  const f = fixture({ drive: 2, shield: 1, laser: 1 });
  install(f, "shield-on-fire", { clearSeconds: 30 });
  await review(f, 0); await review(f, 15);
  const before = structuredClone(f.ship.captain.trace.entries.filter(e => e.id === "shield-on-fire"));
  assert.ok(before.length);
  install(f, "shield-on-fire", { clearSeconds: 60 });
  await review(f, 30);
  const entries = f.ship.captain.trace.entries.filter(e => e.id === "shield-on-fire");
  assert.ok(entries.length > before.length);
  assert.notEqual(entries.at(-1).programRevision, before.at(-1).programRevision);
  assert.deepEqual(entries.slice(0, before.length), before);
});
test("CURRENT bounds many installed triggers with counted detail disclosures", () => {
  const f = fixture({ drive: 3, sensor: 1 });
  C.assign(f.ship, O.compile({ authority: { flightModes: ["burn"], systems: [] },
    responses: Array.from({ length: 16 }, (_, i) => ({ id: `damage-response-${i}-${"x".repeat(25)}`,
      when: "damage", minHpLoss: i + 1, description: "Prepared bounded burn",
      orders: { flight: { mode: "burn", power: 1, heading: 0, duration: 1 } } })) }, f.ship));
  const view = P.commander(S.observe(f.w, "a")), current = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "current" });
  assert.ok(current.data[0][3].omitted > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(current)) <= 4096);
  const trace = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "trace" });
  assert.ok(Buffer.byteLength(JSON.stringify(new (require("../officer-context.cjs").ResultStore)().publish(trace, 4096))) <= 4096);
  const rows = [], id = f.ship.inventory.find(m => m.type === "drive").id;
  let page = P.inspect(view, { kind: "ship", id: f.ship.id, facet: "captain-timeline" });
  do {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096, "Sixteen conditional writers remain bounded.");
    rows.push(...page.data);
    page = page.next && P.inspect(view, page.next);
  } while (page);
  const conditional = rows.filter(r => r.moduleId === id).flatMap(r => r.conditional ||
    (r.record === "module-field" && r.path[0] === "conditional" ? Array.isArray(r.value) ? r.value : [r.value] : []));
  assert.deepEqual(new Set(conditional.map(r => r.id)), new Set(f.ship.captain.program.responses.map(r => r.id)));
});
test("CURRENT and validation separate authored laser age from module overrides and the standard age law", () => {
  const f = fixture({ drive: 2, laser: 2 });
  const guns = f.ship.inventory.filter(m => m.type === "laser");
  deliver(f, track());
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    systems: { laser: { enabled: true, mode: "track", targetId: "local", firePolicy: "standard", maxEvidenceAge: 20 } } }] });
  const validate = patch => S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], ...patch }] });
  const capped = validate({ systems: { laser: { maxEvidenceAge: 20 } } }).warnings.find(w => w.code === "LASER_EVIDENCE_AGE_CAPPED");
  assert.equal(capped.authored, 20); assert.equal(capped.effective, 8);
  assert.equal(capped.owner.id, "standard-fire-age");
  assert.equal(capped.mustSee, true); assert.match(capped.message, /8 s.*eligibility/);
  const standardReceipt = Commands.effectiveOrderTable(f.ship).rows.find(r => r.moduleId === guns[0].id);
  assert.equal(standardReceipt.authored.maxEvidenceAge, 20);
  assert.equal(standardReceipt.effective.maxEvidenceAge, 8);
  assert.equal(standardReceipt.writer.maxEvidenceAge, "rule:standard-fire-age");
  let current = fullCurrent(P.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "current" });
  assert.match(current.data.find(r => r[0].includes("/ laser"))[2], /age authored=20s, effective=8s/);
  assert.match(current.data.find(r => r[0].includes("/ laser"))[2], /rule:standard-fire-age/);
  assert.ok(!(validate({ systems: { laser: { firePolicy: "eliminate" } } }).warnings || []).some(w => w.code === "LASER_EVIDENCE_AGE_CAPPED"));
  guns[0].mission = { ...f.ship.systems.laser, firePolicy: "eliminate", maxEvidenceAge: 6 };
  guns[0].missionOwners = { maxEvidenceAge: { kind: "preset", id: "age-stop", at: 0 } };
  const shadow = validate({}).warnings.find(w => w.code === "CAPTAIN_SETTING_SHADOWED" && w.field === "maxEvidenceAge");
  assert.equal(shadow.authored, 20); assert.equal(shadow.effective, 6); assert.equal(shadow.owner.id, "age-stop");
  assert.deepEqual(shadow.inspect, { kind: "ship", id: f.ship.id, facet: "captain-timeline" });
  assert.deepEqual(P.validationSummary(validate({})).byCode.find(w => w.code === "CAPTAIN_SETTING_SHADOWED").inspect[0], shadow.inspect);
  const receipt = fullCurrent(P.commander(S.observe(f.w, "a")), { kind: "ship", id: f.ship.id, facet: "captain-timeline" });
  const bank = receipt.data.find(r => r.record === "module-table" && r.moduleId === guns[0].id);
  assert.equal(bank.authored.maxEvidenceAge, 20);
  assert.equal(bank.effective.maxEvidenceAge, 6);
  assert.match(bank.writer.maxEvidenceAge, /age-stop/);
  assert.match(receipt.data[0].control.override, /winning group\/module.*resolveShadows:true.*hull defaults can remain shadowed/i);
  current = fullCurrent(P.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "current" });
  assert.match(current.data.find(r => r[0].includes(guns[0].id))[2], /maxEvidenceAge=20→6 \(preset:age-stop@0\)/);
  const reset = validate({ systems: { laser: { firePolicy: "eliminate", maxEvidenceAge: 20 } }, resetModuleMissions: ["laser"] });
  assert.ok(!(reset.warnings || []).some(w => /SETTING_SHADOWED|EVIDENCE_AGE_CAPPED/.test(w.code)));
  delete f.ship.systems.laser.maxEvidenceAge;
  delete f.ship.captain.fleetDirective.systems.laser.maxEvidenceAge;
  for (const gun of guns) gun.mission = { firePolicy: "standard", maxEvidenceAge: 15 };
  const moduleCap = validate({}).warnings.find(w => w.code === "LASER_EVIDENCE_AGE_CAPPED");
  assert.equal(moduleCap.authored, 15); assert.equal(moduleCap.effective, 8);
  assert.match(moduleCap.message, /module/);
  current = fullCurrent(P.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "current" });
  assert.match(current.data.find(r => r[0].includes("/ laser"))[2], /age authored=15s, effective=8s/);
});
test("G39 control receipt joins group ownership, original cue age, alias resolution and per-module trigger gates", () => {
  const f = fixture({ drive: 2, sensor: 1, shield: 1 });
  const sensor = f.ship.inventory.find(m => m.type === "sensor");
  deliver(f, { ...track("resolved", 5), aliases: ["old-cue"], deliveredAt: 124 });
  f.w.time = 124;
  f.ship.systems.sensor = { mode: "track", targetId: "resolved", active: true, width: .3,
    groups: [{ id: "sensor-all", moduleIds: [sensor.id], mode: "track", targetId: "old-cue", active: true, width: .3 }] };
  install(f, "range-the-shooter");
  const receipt = fullCurrent(P.commander(S.observe(f.w, "a")), { kind: "ship", id: f.ship.id, facet: "captain-timeline" });
  const row = receipt.data.find(r => r.record === "module-table" && r.moduleId === sensor.id);
  assert.equal(receipt.data[0].purpose, "effective-control-receipt");
  assert.equal(row.effective.targetId, "old-cue");
  assert.equal(row.shadows["hull.targetId"], "resolved");
  assert.match(typeof row.writer === "string" ? row.writer : row.writer.targetId, /group:sensor-all/);
  assert.equal(row.aliases[0].authored, "old-cue");
  assert.equal(row.aliases[0].resolved, "resolved");
  assert.equal(row.aliases[0].ageSeconds, 119, "delivery does not freshen the original measurement");
  assert.equal(row.cue.cueOriginalAgeSeconds, 119);
  assert.equal(row.blocked, undefined);
  assert.ok(row.conditional.some(c => c.now.eligible && c.writeRoutes.some(route =>
    route.status === "through-group" && route.effective.targetId === "old-cue" && route.proposed.targetId === null)));
  assert.ok(!JSON.stringify(receipt).includes("b-1"));
});
test("G39 receipt preserves an authored cleared cue instead of attributing a captain cue to the commander", () => {
  const f = fixture({ drive: 2, sensor: 1 });
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    systems: { sensor: { mode: "auto", targetId: null } },
    captain: O.compile({ preset: "range-the-shooter" }, f.ship) }] }, { assess: false });
  Object.assign(f.ship.systems.sensor, { mode: "track", targetId: "local" });
  (f.ship.systemOwners ||= {}).sensor = { targetId: { kind: "reflex", id: "range-the-shooter", at: 0 } };
  (f.ship.inventory.find(m => m.type === "sensor").missionOwners ||= {}).targetId = f.ship.systemOwners.sensor.targetId;
  const row = Commands.effectiveOrderTable(f.ship).rows.find(r => r.type === "sensor");
  assert.equal(row.authored.targetId, null);
  assert.equal(row.effective.targetId, "local");
  assert.equal(row.shadows["commander.targetId"], null);
  assert.match(row.writer.targetId, /reflex:range-the-shooter/);
});
test("topology restores a live cue only on sensors that stayed with its receiver", async () => {
  const f = fixture({ drive: 2, sensor: 3, capture: 1 }), sensors = f.ship.inventory.filter(m => m.type === "sensor");
  const receiver = S.Topology.split(f.w, f.ship, [sensors[2].id, f.ship.inventory[0].id], "a-receiver");
  deliver(f, track("local"));
  const { groups, ...sensorDefaults } = f.ship.systems.sensor;
  const baseline = { ...sensorDefaults, id: "cue", name: "Donor cue", moduleIds: sensors.slice(0, 2).map(m => m.id),
    mode: "track", targetId: "local", heading: 0, width: .5, policy: "coverage", focusWidth: .5,
    schedule: { period: 2, duty: 1, phase: 0 } };
  f.ship.systems.sensor.groups = [baseline];
  C.assign(f.ship, O.compile({ responses: [{ id: "temporary", when: "damage", description: "Temporary sensor pointing",
    orders: { systems: { sensor: { groups: [{ ...baseline, mode: "fixed", targetId: null, heading: 1 }] } } },
    revert: { afterSeconds: 1, quiet: "beams", restore: "pre-response" } }] }, f.ship));
  await review(f, 0); f.ship.inventory.find(m => m.type === "drive").hp -= 1; await review(f, 1);
  assert.equal(Commands.moduleSettings(f.ship, sensors[0]).heading, 1);
  S.Topology.transfer(f.w, f.ship, receiver, [sensors[0].id]);
  await review(f, 6);
  assert.equal(Commands.moduleSettings(receiver, sensors[0]).targetId, null);
  assert.equal(Commands.moduleSettings(receiver, sensors[0]).heading, baseline.heading);
  assert.equal(Commands.moduleSettings(f.ship, sensors[1]).targetId, "local");
  assert.ok(!f.ship.systems.sensor.groups?.some(g => g.moduleIds.includes(sensors[0].id)));
  assert.ok(f.ship.captainReview.responses.temporary.effectiveTransition.skipped.some(s =>
    s.field === "hull.sensor.groups" && s.reason === "owner-changed"),
  JSON.stringify(f.ship.captainReview.responses.temporary));
});
test("sensor group recovery restores exact field owners as well as values", async () => {
  const f = fixture({ drive: 2, sensor: 1 }), sensor = f.ship.inventory.find(m => m.type === "sensor");
  const baseline = { ...f.ship.systems.sensor, id: "baseline", name: "Baseline sensor", moduleIds: [sensor.id],
    mode: "fixed", heading: .2, width: .5, policy: "coverage", focusWidth: .5,
    schedule: { period: 2, duty: 1, phase: 0 } };
  f.ship.systems.sensor.groups = [baseline];
  f.ship.systemOwners = { sensor: { groups: { kind: "preset", id: "old-cue", at: -5 } } };
  sensor.missionOwners = { width: { kind: "commander", at: 0 } };
  C.assign(f.ship, O.compile({ responses: [{ id: "temporary", when: "damage", description: "Temporary pointing",
    orders: { systems: { sensor: { groups: [{ ...baseline, heading: 1, width: .8 }] } } },
    revert: { afterSeconds: 5, quiet: "beams", restore: "pre-response" } }] }, f.ship));
  await review(f, 0); f.ship.inventory[0].hp -= 1; await review(f, 1);
  assert.equal(Commands.moduleOwner(f.ship, sensor, "width").id, "temporary");
  f.ship.inventory[0].hp -= 1; await review(f, 6);
  assert.equal(f.ship.captainReview.responses.temporary.at, 6, "a repeated temporary assignment keeps the original recovery owners");
  await review(f, 12);
  assert.equal(Commands.moduleSettings(f.ship, sensor).width, .5);
  assert.deepEqual(Commands.moduleOwner(f.ship, sensor, "width"), { kind: "commander", at: 0 });
  assert.equal(Commands.moduleOwner(f.ship, sensor, "mode").id, "old-cue");
});
test("payload-defense triggers only on fresh, delivered, closing payload-band tracks inside its gates", () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 }), gates = R.payloadDefaults;
  const threats = contact => R.payloadThreats(payloadPacket(f, contact), gates);
  const [hit] = threats(payload());
  assert.equal(hit.id, "pay"); assert.ok(Math.abs(hit.tcaSeconds - 50) < .5); assert.ok(hit.missKm < 1);
  assert.deepEqual(threats(payload({ bands: {} })), [], "no warhead band evidence");
  assert.equal(R.payloadThreats(payloadPacket(f, payload({ bands: {} })), { ...gates, band: "any" }).length, 1);
  assert.deepEqual(threats(payload({ vx: 10 })), [], "opening");
  assert.deepEqual(threats(payload({ x: 5000 })), [], "outside rangeKm");
  assert.deepEqual(threats(payload({ y: 600 })), [], "closest approach misses by more than missKm");
  assert.deepEqual(threats(payload({ deliveredAt: 3 })), [], "not yet delivered");
  assert.deepEqual(R.payloadThreats(payloadPacket(f, payload({ x: 700 }), 20), gates), [], "older than maxAgeSeconds");
  replaceDeliveredContacts(f.w, "a", [{ ...payload(), ownerId: "a-elsewhere" }]);
  assert.deepEqual(R.payloadThreats({ ...C.observation(f.w, S, f.ship), time: 0 }, gates), [], "another receiver's copy");
});
test("payload-defense composes with hold-site, retargets lasers and shields at the payload, then restores without touching capture work", async () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1, capture: 1 });
  const capture = f.ship.inventory.find(m => m.type === "capture");
  capture.mission = { mode: "capture", bodyId: f.w.bodies[0].id };
  f.ship.extraction = { excavation: 123, coupling: 17, complete: false };
  const program = install(f, ["hold-site", "payload-defense"]);
  assert.equal(O.needsCompile(program), false);
  assert.equal(program.presetParameters["payload-defense"].values.evade, false);
  const flight = S.clone(f.ship.flight), work = S.clone(f.ship.extraction), captureMission = S.clone(capture.mission);
  const laser = S.clone(f.ship.systems.laser), shield = S.clone(f.ship.systems.shield);
  deliver(f, payload()); await review(f, 0);
  assert.equal(f.ship.systems.laser.mode, "track"); assert.equal(f.ship.systems.laser.targetIds[0], "pay");
  assert.equal(f.ship.systems.shield.enabled, true); assert.equal(f.ship.systems.shield.strategy, "sync-open");
  const state = f.ship.captainReview.responses["payload-defense"];
  assert.equal(state.count, 1); assert.equal(state.threat.id, "pay");
  await review(f, 5);
  assert.equal(f.ship.captainReview.responses["payload-defense"].count, 1, "a held engagement is not a new trigger");
  assert.deepEqual(f.ship.flight, flight); assert.deepEqual(f.ship.extraction, work); assert.deepEqual(capture.mission, captureMission);
  replaceDeliveredContacts(f.w, "a", []); await review(f, 30);
  // A restored formerly-absent nullable list is written as null (cleared), the same setting.
  const settled = o => JSON.parse(JSON.stringify(o, (k, v) => v === null ? undefined : v));
  assert.deepEqual(settled(f.ship.systems.laser), settled(laser)); assert.deepEqual(f.ship.systems.shield, shield);
  assert.deepEqual(f.ship.flight, flight); assert.deepEqual(f.ship.extraction, work); assert.deepEqual(capture.mission, captureMission);
  for (const names of [["payload-defense", "range-the-shooter"], ["hold-site", "payload-defense", "range-the-shooter"]]) {
    const g = fixture({ drive: 2, laser: 1, shield: 1, sensor: 1, capture: 1 });
    assert.equal(O.needsCompile(install(g, names)), false, names.join("+"));
  }
  assert.throws(() => O.compile({ preset: "payload-defense", params: { evade: true } }, f.ship),
    e => e.issues?.some(i => /params\.|allowFlightChange|evade/.test(`${i.path} ${i.message}`)), "capture hulls need explicit flight permission to evade");
  assert.throws(() => O.compile({ preset: "payload-defense", params: { rangeKm: -1 } }, f.ship), e => e.issues?.[0].path === "params.rangeKm");
});
test("payload defense can replace commander laser priorities or append when ordered", () => {
  for (const fallback of [false, true]) {
    const f = fixture({ drive: 2, laser: 1, shield: 1 });
    const program = O.compile({ preset: "payload-defense", params: { urgentThreatFallback: fallback, shield: false } }, f.ship);
    const packet = payloadPacket(f);
    const own = { ...packet.own, systems: { ...packet.own.systems, laser: { ...packet.own.systems.laser, enabled: true, mode: "track", targetId: "listed", targetIds: ["listed"] } },
      inventory: packet.own.inventory.map(m => m.type === "laser" ? { ...m, mission: undefined } : m) };
    const result = R.plan(program.responses.find(r => r.payloadDefense), { ...packet, own, standingOrders: program });
    if (!fallback) {
      assert.equal(result.orders.systems.laser.targetIds[0], "pay");
    } else {
      const missions = Object.values(result.orders.moduleMissions);
      assert.deepEqual(missions[0].targetIds, ["listed", "pay"], "listed targets keep precedence");
    }
  }
});
test("payload-defense evasion is a bounded rated burn away from the forecast miss vector", () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 });
  const program = O.compile({ preset: "payload-defense", params: { evade: true, evadeSeconds: 6, power: .5 } }, f.ship);
  const packet = payloadPacket(f, payload({ y: 50 }));
  const result = R.plan(program.responses.find(r => r.payloadDefense), { ...packet, standingOrders: program });
  assert.equal(result.orders.flight.mode, "burn");
  assert.ok(Math.abs(result.orders.flight.heading + Math.PI / 2) < 1e-3, "away from the payload's +y miss side");
  assert.equal(result.orders.flight.power, .5); assert.equal(result.flightDuration ?? result.orders.flight.duration, 6);
});
test("C2G3 payload-defense rehearsal states the actual departure behavior while capturing vs not", () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 });
  const program = O.compile({ preset: "payload-defense", params: { evade: true, evadeSeconds: 6, power: .5 } }, f.ship);
  const packet = payloadPacket(f, payload({ y: 50 }));
  const free = O.rehearse(program, packet, {}).find(r => r.id === "payload-defense");
  assert.match(free.preserves, /evade burn interrupts flight, then restores it/);
  assert.doesNotMatch(free.preserves, /no departure/);
  const own = { ...packet.own, flight: { mode: "capture", bodyId: f.w.bodies[0].id } };
  const held = O.rehearse(program, { ...packet, own }, {}).find(r => r.id === "payload-defense");
  assert.match(held.preserves, /capture held: departure burn withheld while capturing.*return:\{/);
});
test("steady-shield holds the shield on the most urgent delivered threat and refuses hulls with live lasers", async () => {
  const f = fixture({ drive: 2, shield: 1, sensor: 1 });
  const sensor = S.clone(f.ship.systems.sensor), flight = S.clone(f.ship.flight);
  const program = install(f, ["steady-shield", "range-the-shooter"]);
  assert.equal(O.needsCompile(program), false);
  deliver(f, { ...track("far"), x: 0, y: 1500, vx: 0, vy: 0 });
  replaceDeliveredContacts(f.w, "a", [...f.w.intel.a.contacts, { ...track("near"), x: -400, y: 0, vx: 5, ownerId: f.ship.id }]);
  await review(f, 0);
  assert.equal(f.ship.systems.shield.enabled, true); assert.equal(f.ship.systems.shield.strategy, "steady");
  assert.equal(f.ship.captainReview.responses["steady-shield"].threat.id, "near");
  assert.deepEqual(f.ship.systems.sensor, sensor); assert.deepEqual(f.ship.flight, flight);
  const bank = f.ship.inventory.find(m => m.type === "shield").mission;
  if (bank?.mode === "fixed") assert.ok(Math.abs(Math.cos(bank.heading) + 1) < 1e-3, "faces the closing near track");
  const armed = fixture({ drive: 2, laser: 1, shield: 1 });
  assert.throws(() => O.compile({ preset: "steady-shield" }, armed.ship), /laser/);
});
test("payload-defense ignores undelivered hidden enemy hulls and pose changes", async () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 }); install(f, "payload-defense");
  Object.assign(f.w.ships[1], { x: 300, y: 0, vx: -10, vy: 0 });
  replaceDeliveredContacts(f.w, "a", []);
  const laser = S.clone(f.ship.systems.laser), shield = S.clone(f.ship.systems.shield);
  await review(f, 0);
  assert.deepEqual(f.ship.systems.laser, laser); assert.deepEqual(f.ship.systems.shield, shield);
  assert.equal(f.ship.captainReview.responses?.["payload-defense"]?.count ?? 0, 0);
});
test("protected-terminal stays target-facing and passive until own delivered fire, then resumes exact strike clocks/owner", async () => {
  const f = fixture({ drive: 2, warhead: 1, deceiver: 1, sensor: 1, laser: 1, shield: 1 });
  deliver(f, track("terminal"));
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    flight: { mode: "strike", contactId: "terminal", horizon: 120, arm: "terminal", armRange: 100 },
    systems: { sensor: { active: true }, deceiver: { effect: "jam", heading: 2, width: 1 } } }] }, { assess: false });
  const flight = S.clone(f.ship.flight), progress = f.ship.flightProgress && S.clone(f.ship.flightProgress), owner = S.clone(f.ship.flightOwner);
  const program = install(f, "protected-terminal", { width: .15, evadeSeconds: 15, maxCount: 1 });
  const original = S.clone(f.w);
  await review(f, 0);
  assert.deepEqual(f.ship.flight, flight, "Another hull nearby is not evidence that this missile is being tracked.");
  assert.equal(f.ship.systems.sensor.active, false);
  assert.equal(f.ship.systems.laser.enabled, false); assert.equal(f.ship.systems.shield.enabled, false);
  assert.equal(f.ship.systems.deceiver.effect, "conceal");
  assert.equal(f.ship.systems.deceiver.heading, 0); assert.equal(f.ship.systems.deceiver.width, .15);
  assert.deepEqual(f.ship.systems.deceiver.concealBands, ["drive", "warhead", "deceiver"]);
  assert.equal(program.presetParameters["protected-terminal"].values.maxCount, 1);
  f.w.time = 5; beam(f, 5); await review(f, 5);
  assert.equal(f.ship.flight.mode, "burn");
  assert.equal(f.ship.flight.power, 1); assert.equal(f.ship.flight.duration, 15);
  assert.equal(f.ship.captainReview.evasionHistory.count, 1);
  for (const at of [10, 15]) {
    await review(f, at);
    assert.equal(f.ship.flight.mode, "burn");
    assert.equal(f.ship.systems.deceiver.effect, "conceal", "Five-second protection cues refresh during the 15-second evasion.");
  }
  await review(f, 20);
  assert.deepEqual(f.ship.flight, flight); assert.deepEqual(f.ship.flightProgress, progress);
  assert.deepEqual(f.ship.flightOwner, owner);
  assert.equal(f.ship.systems.deceiver.effect, "conceal", "Strike resumes under uninterrupted concealment.");
  assert.equal(f.ship.systems.sensor.active, false);
  f.w.time = 40; beam(f, 40); deliver(f, track("terminal", 40)); await review(f, 40);
  assert.deepEqual(f.ship.flight, flight, "Exhausted jinks never abandon cold terminal protection.");
  assert.equal(f.ship.systems.sensor.active, false);
  const row = O.rehearse(program, { ...C.observation(f.w, S, f.ship), standingOrders: program }, f.ship.captainReview)[0];
  assert.ok(row.skipped.includes("count-exhausted"));
  assert.ok(f.ship.captain.trace.entries.some(e => e.status === "resumed" && e.owners.some(o => o[0] === "flight" && o[1] === "commander")));
  assert.equal(S.observe(f.w, "b").events.some(e => e.shipId === f.ship.id && e.type.startsWith("captain")), false);
  const replay = S.clone(original), runtime = Object.assign(C.createRuntime({ replay: true, entries: f.runtime.entries, strategy: C.algorithms }), { turn: 0 });
  await C.review(replay, S, runtime);
  replay.time = 5;
  S.record(replay, "combat-light-received", { side: "a", shipId: f.ship.id, time: 5,
    incidenceBearing: .4, incidenceBearingSigma: .01, energy: 1 });
  await C.review(replay, S, runtime);
  for (const at of [10, 15, 20]) { replay.time = at; await C.review(replay, S, runtime); }
  replay.time = 40;
  S.record(replay, "combat-light-received", { side: "a", shipId: f.ship.id, time: 40,
    incidenceBearing: .4, incidenceBearingSigma: .01, energy: 1 });
  replaceDeliveredContacts(replay, "a", [{ ...track("terminal", 40), ownerId: f.ship.id }]);
  await C.review(replay, S, runtime);
  assert.deepEqual(replay, f.w, "Recorded captain results replay provider-free with the same private trace.");
});
test("protected-terminal does not treat active emitters, foreign receivers, stale or future receipts as tracking", () => {
  const f = fixture({ drive: 2, warhead: 1, deceiver: 1, sensor: 1 });
  const program = install(f, "protected-terminal");
  const packet = { ...C.observation(f.w, S, f.ship), time: 50, standingOrders: program };
  packet.own.flight = { mode: "strike", contactId: "terminal", arm: "terminal", horizon: 120 };
  packet.contacts = [{ ...track("terminal", 50), source: "active-emitter" }];
  const r = program.responses[0];
  assert.equal(R.plan(r, packet).orders.flight, undefined);
  for (const at of [0, 51]) {
    packet.own.incomingBeams = { groups: [{ lastAt: at, bearing: .3 }] };
    assert.equal(R.plan(r, packet).orders.flight, undefined);
  }
  packet.own.incomingBeams = null; packet.lastDamageAt = 50;
  assert.equal(R.plan(r, packet).orders.flight.mode, "burn");
  packet.contacts[0].measurementEpoch = 0; delete packet.lastDamageAt;
  const stale = R.plan(r, packet);
  assert.equal(stale.orders.flight, undefined); assert.ok(stale.skipped.includes("target-estimate-unavailable"));
  assert.equal(stale.orders.systems.sensor.active, false);
  replaceDeliveredContacts(f.w, "a", [{ ...track("terminal"), ownerId: "a-other" }]);
  assert.equal(C.observation(f.w, S, f.ship).contacts.some(t => t.id === "terminal"), false);
  assert.throws(() => O.compile({ preset: ["protected-terminal", "range-the-shooter"] }, f.ship), /both write/);
});
test("payload-defense capture escape uses existing quiet/shield/timeout return, without abandoning work on nonthreats", async () => {
  for (const scenario of ["quiet", "shield", "timeout", "superseded"]) {
    const f = fixture({ drive: 2, capture: 1, shield: 1 });
    const body = f.w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(f.w.bodies, body.id, 0);
    Object.assign(f.ship, { layer: 0, x: pose.x + body.radius + 80, y: pose.y,
      vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
    S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: { mode: "capture", bodyId: body.id } }] }, { assess: false });
    const capture = f.ship.inventory.find(m => m.type === "capture");
    capture.mission = { mode: "capture", bodyId: body.id };
    const mission = S.clone(capture.mission), flight = S.clone(f.ship.flight), owner = S.clone(f.ship.flightOwner);
    const config = { band: "any", laser: false, shield: false, evade: true, allowFlightChange: true, evadeSeconds: 5,
      return: { quietSeconds: 5, maxAwaySeconds: 30, ...(scenario === "shield" ? { shieldAtLeast: .7 } : {}) } };
    const p = install(f, "payload-defense", config);
    await review(f, 0);
    assert.deepEqual(f.ship.flight, flight, "No delivered closing payload means no departure.");
    const contact = time => ({ ...track("payload", time), layer: 0, x: f.ship.x - 50, y: f.ship.y + 700,
      vx: f.ship.vx, vy: f.ship.vy - 10 });
    deliver(f, contact(5)); await review(f, 5);
    assert.equal(f.ship.flight.mode, "burn", scenario);
    assert.ok(flightResponse(f.ship, "withdrawal"));
    assert.equal(flightResponse(f.ship, "evasion"), undefined, "Return uses the withdrawal layer, not a second flight restore.");
    assert.deepEqual(capture.mission, mission);
    if (scenario === "superseded") {
      S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: { mode: "coast" } }] }, { assess: false });
      await review(f, 10);
      assert.equal(f.ship.flight.mode, "coast"); assert.equal(flightResponse(f.ship, "withdrawal"), undefined);
      continue;
    }
    deliver(f, contact(10)); await review(f, 10);
    assert.equal(f.ship.flight.mode, "burn", "Fresh qualifying payload evidence prevents a quiet return.");
    replaceDeliveredContacts(f.w, "a", []);
    const bank = f.ship.inventory.find(m => m.type === "shield");
    if (scenario === "shield") bank.shieldCharge = .1;
    if (scenario === "timeout") {
      deliver(f, contact(35)); await review(f, 35);
    } else {
      await review(f, 15);
      if (scenario === "shield") {
        assert.equal(f.ship.flight.mode, "burn", "Quiet alone cannot bypass a configured shield gate.");
        bank.shieldCharge = S.SENSOR.shieldCapacity;
        await review(f, 16);
      }
    }
    assert.deepEqual(f.ship.flight, flight); assert.deepEqual(f.ship.flightOwner, owner);
    assert.deepEqual(capture.mission, mission); assert.equal(flightResponse(f.ship, "withdrawal"), undefined);
    assert.match(O.rehearse(p, { ...C.observation(f.w, S, f.ship), standingOrders: p })[0].preserves, /returns to the saved flight/);
  }
});
test("authored contact-band escape compiles with explicit return and uses delivered bands only", () => {
  const f = fixture({ drive: 2, capture: 1, shield: 1 });
  const p = O.compile({ responses: [{ id: "payload-escape", when: "contact-band",
    contactBand: { band: "warhead", minConfidence: .5, maxAgeSeconds: 15, closing: true },
    description: "Escape delivered closing payload evidence, then return.",
    orders: {}, escape: { alternatives: [{ from: "nearestContact", offset: Math.PI / 2, seconds: 5 }],
      return: { quietSeconds: 10, maxAwaySeconds: 60 } } }] }, f.ship);
  assert.doesNotThrow(() => C.validateProgram(p));
  assert.doesNotThrow(() => Commands.validate(p, Commands.captain));
});
test("captain trace explains shared evasion ownership, skipped fire and prior-order resume; stays bounded and paged", async () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 });
  install(f, "evade-on-fire", { duration: 5, cooldown: 30, maxCount: 16 });
  beam(f, 0); await review(f, 0);
  beam(f, 1); f.ship.inventory[0].hp -= 1; await review(f, 1);
  assert.ok(f.ship.captain.trace.entries.some(e => e.id === "evade-fire" && e.status === "skipped" && e.reason === "response-active"));
  await review(f, 5);
  assert.ok(f.ship.captain.trace.entries.some(e => e.status === "resumed"));
  for (let i = 1; i <= 12; i++) {
    const at = 40 * i; beam(f, at); await review(f, at); await review(f, at + 5);
  }
  const trace = f.ship.captain.trace;
  assert.ok(trace.entries.length <= 16); assert.ok(trace.omitted > 0);
  assert.ok(trace.entries.some(e => e.owners.some(o => o[0] === "flight")));
  const view = P.commander(S.observe(f.w, "a"));
  const history = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "history" });
  assert.deepEqual(history.data.trace, trace);
  let page = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "trace", cursor: 9 }), rows = [];
  assert.equal(page.retention.omitted, trace.omitted);
  do {
    rows.push(...page.data);
    if (!page.next) break;
    assert.equal(page.next.snapshotId, P.snapshot(view));
    page = P.inspect(view, page.next);
  } while (true);
  assert.deepEqual(rows.filter(r => r.record === "transition").map(r => [r.at, r.id, r.status]),
    trace.entries.toSorted((a, b) => (b.lastAt ?? b.at) - (a.lastAt ?? a.at)).slice(8)
      .map(r => [r.lastAt ?? r.at, r.id, r.status]));
  assert.ok(rows.some(r => r.record === "current-flight" && r.owner.kind === "commander"));
  assert.ok(rows.some(r => r.record === "current-setting" && r.scope.includes("shield")));
  assert.deepEqual(C.observation(f.w, S, f.ship).own.captainTrace, trace);
});
test("unified captain timeline attributes commander edits, delivered triggers and restoration that keeps newer fields", async () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 });
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    systems: { shield: { enabled: true, mode: "fixed", heading: 2, width: 1, strategy: "sync-open", syncSystem: "laser" } } }] }, { assess: false });
  install(f, "hold-site", { clearSeconds: 5 });
  beam(f, 0); await review(f, 0);
  const firing = f.ship.captain.trace.entries.find(e => e.id === "hold-site-fire" && e.status === "applied");
  assert.equal(firing.inputs.incoming.lastAt, 0);
  assert.equal(firing.inputs.incoming.source, "own-light-receipt");
  const heading = firing.changes.find(c => c.field.startsWith("modules.") && c.field.endsWith(".heading"));
  assert.equal(heading.before.value, 2);
  assert.equal(heading.after.value, .4);
  assert.equal(heading.before.owner.kind, "commander");
  assert.equal(heading.after.owner.kind, "preset");
  f.w.time = 1;
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { shield: { heading: 1.5 } } }] }, { assess: false });
  const commander = f.ship.captain.trace.entries.at(-1);
  assert.equal(commander.id, "commander");
  const edited = commander.changes.find(c => c.field.startsWith("modules.") && c.field.endsWith(".heading"));
  assert.equal(edited.before.owner.kind, "preset");
  assert.equal(edited.after.owner.at, 1);
  await review(f, 6);
  assert.equal(f.ship.systems.shield.heading, 1.5);
  const restore = f.ship.captain.trace.entries.findLast(e => e.status === "restored");
  assert.equal(restore.restoration.status, "restored");
  assert.ok(restore.restoration.keptNewerFields.some(r => r.field.includes("heading") && r.reason === "owner-changed"));
  const view = P.commander(S.observe(f.w, "a")), rows = [], store = new (require("../officer-context.cjs").ResultStore)();
  let page = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "trace" });
  const firstNext = page.next;
  assert.equal(page.data[0].record, "CURRENT");
  assert.equal(P.inspect(view, page.current).columns[1], "owner now");
  assert.match(P.inspect(view, page.current).data[0][0], /EFFECTIVE ORDER DIFF/);
  assert.ok(P.inspect(view, page.clocks).data[0].record.endsWith("-clock"));
  do {
    assert.ok(Buffer.byteLength(JSON.stringify(store.publish(page, 4096))) <= 4096);
    rows.push(...page.data);
    if (!page.next) break;
    page = P.inspect(view, page.next);
  } while (true);
  const current = rows.find(r => r.record === "current-setting" && r.scope === "systems.shield" && r.field === "heading");
  assert.equal(current.owner.kind, "commander"); assert.equal(current.owner.at, 1);
  assert.equal(current.value, 1.5);
  assert.ok(rows.some(r => r.record === "response-clock" && r.responseId === "hold-site-fire"));
  assert.throws(() => P.inspect(P.commander(S.observe(f.w, "b")), { kind: "officers", id: f.ship.id, facet: "trace" }), /own ship/);
  f.w.time = 7;
  assert.throws(() => P.inspect(P.commander(S.observe(f.w, "a")), firstNext), /different snapshot/);
});
test("captain clocks agree across preview, receiver packet, mission, rehearsal and paged timeline; staged programs reset only their latches", () => {
  const f = fixture({ drive: 2, capture: 1, shield: 1 });
  const program = install(f, "hold-site"), r = program.responses[0], bodyId = f.w.bodies.find(b => b.kind === "moon").id;
  f.w.time = 180;
  f.ship.flight = { mode: "sequence", startedAt: 100, legs: [
    { mode: "burn", duration: 60, power: 1, heading: 0 }, { mode: "orbit", bodyId, timeout: 240 }] };
  f.ship.flightProgress = { index: 1, startedAt: 160, status: "running", goal: { condition: "orbit", reached: false } };
  f.ship.extraction = { bodyId, active: true, complete: false, lastAt: 180, excavation: 3600,
    requiredExcavation: 3600, coupling: 210, requiredCoupling: 300 };
  f.ship.inventory.find(m => m.type === "capture").captureState =
    { flight: { mode: "capture", cargoId: "delivered-cargo" }, captureSince: 175, captureProgress: 5 };
  f.ship.docking = { kind: "rendezvous", targetId: "a-2", status: "dwelling", since: 173, dwell: 7 };
  f.ship.captainReview = { time: 180, responses: { [r.id]: { at: 170 } }, reactions: {} };
  const clocks = C.clockView(f.ship, f.w.time, S.rulesFor(f.w));
  assert.equal(clocks.flight.startedAt, 160); assert.equal(clocks.flight.deadlineAt, 400);
  assert.equal(clocks.flight.remainingSeconds, 220);
  assert.equal(clocks.capture[0].couplingLeft, 90);
  assert.equal(clocks.capture[0].earliestCompletionAt, 270);
  assert.equal(clocks.looseCapture[0].deadlineAt, 195);
  assert.equal(clocks.docking.deadlineAt, 183);
  assert.equal(clocks.docking.remainingSeconds, 3);
  const observation = S.observe(f.w, "a"), view = P.commander(observation), own = view.own.find(s => s.id === f.ship.id);
  assert.deepEqual(C.observation(f.w, S, f.ship).own.captainClocks, clocks);
  assert.deepEqual(P.mission(view, own).clocks, clocks);
  assert.deepEqual(C.policyView(f.w, S, f.ship, program, null, false).control.clocks, clocks);
  const rehearsed = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "rehearsal" }).data.responses[0];
  assert.deepEqual(rehearsed.clocks.flight, clocks.flight);
  assert.deepEqual(rehearsed.clocks.capture, clocks.capture);
  assert.equal(rehearsed.clocks.response.firedAt, 170);
  const staged = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "rehearsal" },
    { command: { groups: [{ shipIds: [f.ship.id], captain: program }] } }).data.responses[0];
  assert.equal(staged.clocks.response.firedAt, null, "A staged installation does not inherit the old override's clocks.");
  assert.equal(staged.clocks.flight.startedAt, 160, "A captain-only edit preserves the flight clock.");
});
test("compact per-turn captain activity omits ordinary system writes but retains suppressed rules and flight changes", () => {
  const f = fixture({ drive: 2, shield: 1 }), ship = f.ship.id;
  const o = S.observe(f.w, "a");
  o.turnReport = { captainActivity: { [ship]: { entries: [
    { at: 1, source: "response:incoming-beams", status: "decided", applied: "systems:shield" }], omitted: 0 } } };
  let view = P.commander(o);
  assert.equal(P.situation(view).notices?.captainActivity, undefined);
  o.turnReport.captainActivity[ship].entries.push({ at: 2, source: "response:damage", id: "evade-damage",
    status: "suppressed", reason: "cooldown" });
  view = P.commander(o);
  assert.match(JSON.stringify(P.situation(view).notices.captainActivity), /cooldown/);
  assert.doesNotMatch(JSON.stringify(P.situation(view).notices.captainActivity), /systems:shield/);
});
test("payload-defense burn end resumes only flight the hull can still fly, entering validated recovery after drive loss", async () => {
  const f = fixture({ drive: 2, laser: 1, shield: 1 });
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: { mode: "waypoint",
    point: { layer: 2, x: 0, y: 0, vx: 0, vy: 0 }, positionTolerance: 25, velocityTolerance: 1 } }] }, { assess: false });
  install(f, "payload-defense", { evade: true, evadeSeconds: 6 });
  deliver(f, payload({ x: 50, y: 0 })); await review(f, 0);
  assert.equal(f.ship.flight.mode, "burn");
  assert.equal(O.savedReturn(f.ship).flight.mode, "waypoint");
  for (const m of f.ship.inventory) if (m.type === "drive") m.hp = 0;
  await review(f, 6);
  assert.equal(f.ship.flight.mode, "coast");
  assert.equal(flightResponse(f.ship, "evasion"), undefined);
  assert.equal(f.ship.captain.flightRecovery.reason, "Resume blocked: NO_PROPULSION.");
  assert.equal(f.ship.captain.flightRecovery.issues[0].code, "NO_PROPULSION");
});
