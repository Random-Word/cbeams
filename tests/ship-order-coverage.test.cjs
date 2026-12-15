"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../play-commands.js"), P = require("../play-state.js");
const { ResultStore } = require("../officer-context.cjs");

function world() {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 2);
    for (const ship of plan.ships) ship.modules = { drive: 2, capture: 1 };
    S.deploy(w, side, plan);
  }
  return w;
}

test("every commandable hull needs orders or explicit continue, with actionable diagnostics", () => {
  const w = world();
  const command = { groups: [{ shipIds: ["a-1"], flight: { mode: "coast" } }] };
  assert.throws(() => S.validateSubmission(w, "a", command), error => {
    assert.equal(error.code, "INVALID_COMMAND");
    assert.deepEqual(error.issues.map(issue => issue.shipId), ["a-2"]);
    assert.deepEqual(error.issues[0].standing, { mode: "coast", activeMode: "coast", progress: "idle-coasting", layer: 2 });
    assert.deepEqual(error.issues[0].correctiveCall, { tool: "draft_edit", continue: ["a-2"] });
    return true;
  });
  command.continue = ["a-2"];
  assert.equal(S.validateSubmission(w, "a", command).valid, true);
  assert.throws(() => S.validateSubmission(w, "a", { continue: "*" }), { code: "INVALID_COMMAND" });
  assert.throws(() => S.validateSubmission(w, "a", { ...command, continue: ["a-1", "a-2"] }),
    error => error.issues.some(issue => issue.code === "DUPLICATE_SHIP"));
  w.ships.find(ship => ship.id === "a-2").alive = false;
  assert.equal(S.validateSubmission(w, "a", { continue: ["a-1"] }).valid, true);
  const ship = w.ships.find(ship => ship.id === "a-2"); ship.alive = true;
  ship.inventory.forEach(module => { module.hp = 0; });
  assert.equal(S.validateSubmission(w, "a", { continue: ["a-1"] }).valid, true);
  assert.throws(() => S.validateSubmission(w, "a", { groups: [{ shipIds: ["a-1"] }] }),
    error => error.issues.some(issue => /use continue/.test(issue.message)));
  assert.throws(() => S.validateSubmission(w, "a", { groups: [{ shipIds: ["a-1"], systems: { sensor: {} } }] }),
    error => error.issues.some(issue => /use continue/.test(issue.message)));
  assert.deepEqual(C.orderCoverage(S.observe(w, "a").own, { groups: [{ shipIds: ["a-1"], moduleMissions: {} }] })
    .unaddressed.map(row => row.shipId), ["a-1"]);
});

test("continue preserves an in-progress burn, capture dwell and module clocks exactly", () => {
  const w = world(), [burn, capture] = w.ships.filter(ship => ship.side === "a");
  burn.flight = { mode: "burn", heading: 1, power: .5, duration: 600, startedAt: -30 };
  burn.flightRevision = 7;
  capture.layer = 0;
  capture.flight = { mode: "capture", bodyId: w.bodies.find(body => body.kind === "planet").id, startedAt: -900 };
  capture.captureSince = -120; capture.captureProgress = 120;
  capture.extraction = { active: true, excavation: 600, coupling: 120, lastAt: 0 };
  capture.captureBinding = "retained-site";
  const module = capture.inventory.find(module => module.type === "capture");
  module.captureState = { flight: { ...capture.flight }, captureSince: -120, captureProgress: 120,
    extraction: { ...capture.extraction }, originId: capture.id };
  const before = structuredClone([burn, capture]);
  S.applyCommands(w, "a", { continue: [burn.id, capture.id] });
  for (const [index, ship] of [burn, capture].entries()) for (const key of
    ["flight", "flightProgress", "flightRevision", "captureSince", "captureProgress", "captureBinding", "extraction", "inventory"])
    assert.deepEqual(ship[key], before[index][key], key);
  S.applyCommands(w, "a", { continue: [capture.id], groups: [{ shipIds: [burn.id], systems: { sensor: { active: false } } }] });
  assert.deepEqual(burn.flight, before[0].flight, "system edits also retain the burn clock");
  assert.deepEqual(module.captureState, before[1].inventory.find(module => module.type === "capture").captureState);
});
test("deliberate hold addresses idle hulls without changing orders or physics", () => {
  const w = world(), ordinary = S.clone(w), ids = S.observe(w, "a").own.map(ship => ship.id);
  const before = structuredClone(w.ships);
  assert.equal(S.validateSubmission(w, "a", { hold: ids }).valid, true);
  assert.throws(() => S.validateSubmission(w, "a", { hold: ids, continue: [ids[0]] }),
    error => error.issues.some(i => i.code === "DUPLICATE_SHIP"));
  assert.throws(() => S.validateSubmission(w, "a", { hold: "*" }), { code: "INVALID_COMMAND" });
  S.applyCommands(w, "a", { hold: ids });
  S.applyCommands(ordinary, "a", { continue: ids });
  for (const id of ids) {
    const record = w.ships.find(ship => ship.id === id).captain.commanderHold;
    assert.deepEqual(record, { since: w.time, sinceTurn: w.turn, at: w.time, turn: w.turn, boundaries: 1, purpose: null,
      statedAt: null, reviewAt: null, reviewTurn: null }, "a bare hold records a purposeless reserve");
    for (const ship of [before.find(s => s.id === id), ordinary.ships.find(s => s.id === id)])
      Object.assign(ship.captain, { commanderHoldAt: w.time, commanderHold: structuredClone(record) });
  }
  assert.deepEqual(w.ships, before);
  assert.deepEqual(S.observe(w, "a"), S.observe(ordinary, "a"));
  assert.deepEqual(C.idleWarnings(C.orderCoverage(S.observe(w, "a").own, { hold: ids }, 500)), []);
});

test("ungated terminal coast is idle only once reached and without an independent task", () => {
  const drift = { mode: "coast" }, timed = { mode: "coast", duration: 60 };
  const ship = { flight: { mode: "sequence", legs: [drift], startedAt: 0 } };
  assert.equal(C.taskSummary(ship, 90).task, "idle-coast");
  ship.flight.legs.unshift(timed);
  assert.equal(C.taskSummary(ship, 0).task, "active-mission", "timed coast is a planned leg");
  ship.flightProgress = { index: 1, startedAt: 60 };
  assert.equal(C.taskSummary(ship, 90).idleSince, 60, "the current idle episode starts at the transition");
  ship.flight.legs[1] = { ...drift, until: { contactId: "any-contact", range: 100 }, timeout: 60 };
  assert.equal(C.taskSummary(ship, 90).task, "active-mission", "range-gated coast still has a task");
  ship.flight.legs[1] = drift;
  ship.inventory = [{ type: "sensor", hp: 1, mission: { mode: "fixed", width: Math.PI } }];
  assert.equal(C.taskSummary(ship, 90).task, "active-mission", "a live system can remain tasked during coast");
});

test("a purposeful reserve hold and a laser hold-fire edit apply together without changing flight", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 2);
    for (const ship of plan.ships) ship.modules = { drive: 3, laser: 1 };
    S.deploy(w, side, plan);
  }
  const [ship, other] = w.ships.filter(s => s.side === "a");
  const hold = [{ shipIds: [ship.id], purpose: "Maintain a silent reserve pending the survey.", untilTurn: 2 }];
  const edit = { shipId: ship.id, patch: { systems: { laser: { enabled: false } } } };
  const input = { phase: "orders", turn: w.turn, command: { groups: [], continue: [other.id] } };
  const amend = (first, second) => C.compose(C.compose(input, first), second).command;
  const command = amend(edit, { hold });
  assert.deepEqual(amend({ hold }, edit), command);
  assert.equal(S.validateSubmission(w, "a", command).valid, true);
  assert.throws(() => S.validateSubmission(w, "a", { ...command, groups: [...command.groups, ...command.groups] }),
    error => error.issues.some(i => i.code === "DUPLICATE_SHIP"));
  const flight = structuredClone(ship.flight);
  S.applyCommands(w, "a", command);
  assert.deepEqual(ship.flight, flight);
  assert.equal(ship.systems.laser.enabled, false);
  assert.equal(ship.captain.commanderHold.purpose, hold[0].purpose);
  assert.equal(ship.captain.commanderHold.reviewTurn, 2);
});
test("a new commander flight or independent capture mission retires a prior hold, but a continuation does not", () => {
  const w = world(), [ship, other] = w.ships.filter(s => s.side === "a"), hold = { hold: [ship.id], continue: [other.id] };
  const edit = patch => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], ...patch }], continue: [other.id] }, { assess: false });
  const assertCleared = () => assert.deepEqual([ship.captain.commanderHold, ship.captain.commanderHoldAt], [undefined, undefined]);
  S.applyCommands(w, "a", hold);
  edit({ flight: { mode: "burn", heading: 1, power: .5, duration: 60 } });
  assertCleared();
  const flight = ship.flight;
  S.applyCommands(w, "a", hold);
  edit({ flight: { mode: "burn", heading: 1, power: .5, duration: 60 } });
  assert.equal(ship.flight, flight);
  assert.equal(ship.captain.commanderHoldAt, w.time);
  ship.layer = 0;
  const slot = ship.inventory.find(m => m.type === "capture");
  const bodyId = w.bodies.find(body => body.kind === "planet").id;
  edit({ moduleMissions: { [slot.id]: { mode: "capture", bodyId } } });
  assert.equal(ship.flight, flight);
  assertCleared();
});

test("separation children count at this same boundary, before any mutation", () => {
  const w = world(), ship = w.ships[0], before = S.observe(w, "a");
  const command = { reconfigure: [{ kind: "separate", shipId: ship.id,
    moduleIds: [ship.inventory[0].id], childId: "a-child" }], continue: ["a-1", "a-2"] };
  assert.throws(() => S.validateSubmission(w, "a", command), error =>
    error.issues.some(issue => issue.code === "SHIP_UNADDRESSED" && issue.shipId === "a-child"));
  assert.deepEqual(S.observe(w, "a"), before, "failed validation does not split hardware");
  assert.deepEqual(C.orderCoverage(before.own, command).unaddressed.map(row => row.shipId), ["a-child"]);
  command.continue.push("a-child");
  S.validateSubmission(w, "a", command);
  S.applyCommands(w, "a", command);
  assert.ok(w.ships.find(ship => ship.id === "a-child").alive);
  assert.deepEqual(S.observe(w, "a").own.find(ship => ship.id === "a-child").flight.mode, "coast");
});

test("typed durable composition enumerates continuations and invalidates only deliberate replacement patches", () => {
  const input = { phase: "orders", turn: 0, command: { groups: [{ shipIds: ["a-1", "a-2"], flight: { mode: "coast" } }] } };
  assert.throws(() => C.compose(input, { continue: ["a-1", "a-3"] }), error => {
    const [issue] = error.issues;
    assert.equal(issue.code, "ACKNOWLEDGEMENT_REPLACES_PATCH");
    assert.deepEqual([issue.shipIds, issue.fields, issue.correctiveCall], [["a-1"], ["flight"], { tool: "draft_edit", continue: ["a-3"] }]);
    return true;
  });
  assert.equal(input.command.continue, undefined, "a refused acknowledgement changes nothing");
  const continued = C.compose(input, { continue: ["a-1", "a-3"], replaceStaged: true });
  assert.deepEqual(continued.command.continue, ["a-1", "a-3"]);
  assert.deepEqual(continued.command.groups[0].shipIds, ["a-2"]);
  const patched = C.compose(continued, { shipId: "a-1", patch: { systems: { sensor: { active: false } } } });
  assert.deepEqual(patched.command.continue, ["a-3"]);
  assert.equal(patched.command.groups[1].flight, undefined);
  assert.throws(() => C.compose(input, { replaceStaged: true, rollout: { duration: 600 } }), { code: "INVALID_COMMAND" });
  assert.throws(() => C.validate({ continue: "*" }, C.command), { code: "INVALID_COMMAND" });
  assert.throws(() => C.validate({ continue: ["a-1", "a-1"] }, C.command), { code: "INVALID_COMMAND" });
});
test("idle continuations expose duration and capabilities separately from active missions; hold is a per-decision acknowledgement", () => {
  const own = S.observe(world("ordinary"), "a").own;
  own[0].inventory.push({ id: "s", type: "sensor", hp: 10 }, { id: "l", type: "laser", hp: 10 },
    { id: "destroyed", type: "laser", hp: 0 });
  own[1].flight = { mode: "capture", bodyId: "public-body", startedAt: 0 };
  const command = { continue: own.map(ship => ship.id) }, coverage = C.orderCoverage(own, command, 1200);
  assert.deepEqual(coverage.idleContinued.map(row => row.shipId), ["a-1"]);
  assert.equal(coverage.idleContinued[0].idleSeconds, 1200);
  assert.equal(coverage.idleContinued[0].idleSince, 0);
  assert.deepEqual(coverage.idleContinued[0].capabilities, { capture: 1, drive: 2, laser: 1, sensor: 1 });
  assert.deepEqual(coverage.activeContinued.map(row => row.shipId), ["a-2"]);
  assert.equal(C.idleWarnings(coverage)[0].blocking, false);
  assert.deepEqual(C.idleWarnings(coverage)[0].shipIds, ["a-1"]);
  let draft = C.compose({ phase: "orders", turn: 1, command }, { hold: ["a-1"] });
  assert.deepEqual(draft.command.continue, ["a-2"]);
  assert.deepEqual(draft.command.hold, ["a-1"]);
  assert.deepEqual(C.idleWarnings(C.orderCoverage(own, draft.command, 1200)), []);
  draft = C.compose(draft, { continue: ["a-1"] });
  assert.deepEqual(draft.command.hold, []);
  assert.equal(C.idleWarnings(C.orderCoverage(own, draft.command, 1200))[0].code, "IDLE_CONTINUE");
  draft = C.compose(draft, { hold: ["a-1"] });
  draft = C.compose(draft, { shipId: "a-1", patch: { systems: { sensor: { mode: "fixed", active: false } } } });
  assert.deepEqual(draft.command.hold, []);
  own[0].systems.sensor = { mode: "fixed", width: Math.PI / 4, active: false };
  assert.equal(C.orderCoverage(own, command, 1300).idleContinued.length, 0, "A directed passive sensor task is real work.");
  delete own[0].flight.startedAt;
  own[0].systems.sensor = { mode: "auto" };
  own[0].inventory.push({ id: "d", type: "deceiver", hp: 10 });
  own[0].systems.deceiver = { mode: "fixed", effect: "displace", signalTargetId: "self" };
  assert.equal(C.orderCoverage(own, command, 1300).idleContinued.length, 1, "Default self emissions do not assign a hull role.");
  assert.equal(C.orderCoverage(own, command, 1300).idleContinued[0].idleSeconds, null, "Unknown start is not t=0.");
  own[1].flight = { mode: "sequence", legs: [{ mode: "orbit", bodyId: "public-body" }] };
  own[1].flightProgress = { index: 1, status: "complete" };
  assert.deepEqual(C.orderCoverage(own, command, 1300).activeContinued.map(row => row.shipId), ["a-2"],
    "Completed persistent orbit maintenance is not idle coast.");
});
test("coasting hulls retain real module-local capture tasks in idle classification", () => {
  const own = S.observe(world("ordinary"), "a").own, ship = own[0];
  const extractor = ship.inventory.find(m => m.type === "capture");
  extractor.captureState = { binding: `explicit:${extractor.id}:0`, flight: { mode: "capture", bodyId: "site" },
    extraction: { status: "excavating", active: true, excavation: 100 } };
  const command = { continue: [ship.id] };
  assert.equal(C.orderCoverage(own, command, 1200).activeContinued[0].shipId, ship.id);
  assert.deepEqual(C.idleWarnings(C.orderCoverage(own, command, 1200)), []);
  extractor.hp = 0;
  assert.equal(C.orderCoverage(own, command, 1200).idleContinued[0].shipId, ship.id);
  extractor.hp = 10; extractor.cargo = "relic";
  assert.equal(C.orderCoverage(own, command, 1200).idleContinued[0].shipId, ship.id);
});

test("coverage uses current time for completed burns and the post-transfer live inventory", () => {
  const w = world("ordinary"), own = S.observe(w, "a").own;
  own[0].flight = { mode: "burn", startedAt: 0, duration: 60 };
  own[1].localFleet = { members: [{ shipId: own[0].id, ready: true }] };
  const coverage = C.orderCoverage(own, { reconfigure: [{ kind: "dock", shipId: own[1].id,
    targetId: own[0].id, moduleIds: own[1].inventory.map(module => module.id) }] }, 100);
  assert.equal(coverage.total, 1);
  assert.equal(coverage.unaddressed[0].progress, "complete-coasting");
  assert.equal(coverage.idle[0].shipId, own[0].id);
  const situation = P.situation(P.commander({ ...S.observe(w, "a"), time: 100, own }));
  assert.equal(situation.orderCoverage.idleCount, 2);
});

test("machine situations prominently retain awaiting and idle IDs; all fourteen rejection diagnostics stay inline", () => {
  const w = world("ordinary"), o = S.observe(w, "a");
  o.own = Array.from({ length: 14 }, (_, index) => ({ ...o.own[0], id: `a-${index + 1}` }));
  const situation = P.situation(P.commander(o), { command: { continue: ["a-1"] } });
  assert.equal(situation.orderCoverage.awaitingCount, 13);
  assert.deepEqual(situation.orderCoverage.unaddressed, o.own.slice(1).map(ship => ship.id));
  assert.equal(situation.orderCoverage.idleCount, 14);
  const issues = o.own.map(ship => ({ code: "SHIP_UNADDRESSED", shipId: ship.id,
    standing: { mode: "coast", progress: "idle-coasting", layer: 2 },
    recovery: `Add "${ship.id}" to command.continue or give it a new order in command.groups.`,
    correctiveCall: { tool: "draft_edit", continue: [ship.id] } }));
  const result = new ResultStore().publishError({ code: "INVALID_COMMAND", message: "Ships await orders", issues });
  assert.equal(result.compacted, undefined);
  assert.deepEqual(result.issues, issues);
});
