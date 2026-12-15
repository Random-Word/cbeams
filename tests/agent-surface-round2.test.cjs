"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js"), P = require("../play-state.js");
const O = require("../officer-policy.cjs"), Commands = require("../play-commands.js");
const Registry = require("../order-tool-registry.cjs"), { toolError } = require("../officer-context.cjs");
function packet() {
  const world = S.create(1573, 25);
  for (const side of ["a", "b"]) S.deploy(world, side, S.initialPlan(side, world.entryBearings[side], world.arrival));
  return { ...C.observation(world, S, world.ships[0]), actions: [], events: [], hpLoss: 0 };
}
test("registered actions accept complete orbit orders and reject missing orbit targets", () => {
  const { edit_actions: orders } = Registry.planning();
  const orbit = { action: "orbit", bodyId: "moon-1", altitude: 80 };
  const input = { snapshotId: "current", changes: [{ hulls: ["a-1"], actions: [orbit] }] };
  orders.validate(input);
  delete orbit.bodyId;
  assert.throws(() => orders.validate(input), { code: "INVALID_COMMAND" });
});
test("captain tool registration carries receiver-only facets and action authority", async () => {
  const p = packet();
  p.standingOrders = { ...p.standingOrders, authority: { systems: ["shield"], flightModes: [], amendOrders: false } };
  const { tools } = O.toolsFor(p, { tools: {} });
  assert.equal(tools.describe, undefined);
  const offered = tools.inspect.inputSchema.anyOf;
  assert.ok(offered.every(b => b.properties.facet.enum.every(f => P.receiverFacets.includes(f))));
  assert.throws(() => tools.stage_actions.validate({ changes: [{ action: "orbit", bodyId: "moon-1" }] }));
  p.standingOrders.authority.amendOrders = true;
  const amended = O.toolsFor(p, { tools: {} });
  assert.equal(amended.tools.revise_watch, undefined);
  await amended.tools.open_program_editor.call({});
  const editor = amended.readTools().revise_watch;
  assert.throws(() => editor.validate({ program: { watch: { options: [{
    id: "x", label: "x", chooseWhen: "x", change: { systems: { laser: { enabled: false } } },
  }] } } }));
  p.standingOrders.authority = { flightModes: [], systems: [], amendOrders: false };
  const readonly = O.toolsFor(p, { tools: {} }).tools;
  assert.doesNotThrow(() => readonly.stage_actions.validate({ changes: [{ action: "collision-avoidance", enabled: true }] }));
  assert.throws(() => readonly.stage_actions.validate({ changes: [{ action: "collision-avoidance", enabled: false }] }));
  assert.throws(() => readonly.stage_actions.validate({ changes: [{ action: "orbit", bodyId: "moon-1" }] }));
});
test("captain definitions stay byte-identical across calls and equivalent receiver authority", async () => {
  const p = packet(), authority = { flightModes: ["coast", "sequence"], systems: ["shield", "laser"] };
  p.standingOrders = { ...p.standingOrders, authority };
  const { tools, readTools } = O.toolsFor(p, { tools: {} });
  const definitions = catalogue => JSON.stringify(Object.entries(catalogue).map(([name, { description, inputSchema }]) =>
    [name, description, inputSchema]));
  const before = definitions(tools);
  await tools.stage_actions.call({ changes: [{ action: "sequence", legs: [{ mode: "coast", duration: 7 }] }] });
  assert.equal(definitions(readTools()), before);
  const next = O.toolsFor({ ...p, own: { ...p.own, id: "another-own-hull" },
    standingOrders: { ...p.standingOrders, authority: { flightModes: [...authority.flightModes].reverse(),
      systems: [...authority.systems].reverse() } } }, { tools: {} });
  assert.equal(definitions(next.tools), before);
});
test("captain briefing retains own pose, health, acceleration, banks and active headings without fleet planning boilerplate", () => {
  const p = packet(), view = P.captain(p);
  const briefing = P.briefing(view), own = P.captainOwnState(view);
  assert.deepEqual(briefing.state.own, own);
  assert.deepEqual(own.positionKm, [Number(p.own.x.toFixed(1)), Number(p.own.y.toFixed(1))]);
  assert.ok(own.hp > 0 && own.maxHp >= own.hp);
  assert.ok(own.ratedAccelerationKmS2 > 0);
  assert.ok(own.shieldBanks.length && own.activeModuleHeadings.length);
  assert.equal(briefing.state.orderCoverage, undefined);
  const s = P.situation(view);
  assert.deepEqual(s.ships[0], own);
  assert.equal(s.orderCoverage, undefined);
});
test("Decision1 first state is typed, keeps delivered geometry, rounds public bodies and retains offered target geometry in minimal views", () => {
  const p = packet();
  const contact = { id: "local", kind: "ranged", layer: p.own.layer, x: 12345.678912345, y: 7.123456789,
    vx: 1.234567891, vy: -2.123456789, epoch: p.time, positionSigma: .123456789, velocitySigma: .0123456789 };
  p.contacts = [contact];
  const candidates = p.bodies.map(b => ({ verb: "orbit", target: b.id }));
  const states = [...O.watchStates(p, candidates)];
  assert.equal(states[0].level, "typed-evidence");
  assert.doesNotMatch(JSON.stringify(states[0].state), /detailAccess|evaluationCoverage/);
  const { columns, rows } = states[0].state.contacts;
  assert.equal(rows[0][columns.indexOf("x")], contact.x);
  assert.equal(rows[0][columns.indexOf("velocitySigma")], contact.velocitySigma);
  for (const state of states.filter(s => s.level.startsWith("minimal")))
    for (const body of p.bodies) assert.ok(state.state.bodies.some(b => b.id === body.id), `${state.level}: ${body.id}`);
  assert.ok(states[0].state.bodies.every(b => Number.isInteger(b.x)));
  assert.equal(p.contacts[0].x, contact.x);
});
test("public map summaries round geometry; full map retains exact public ephemerides", () => {
  const p = packet(), view = P.captain(p);
  const summary = P.inspect(view, { kind: "map" }).data;
  const exact = P.inspect(view, { kind: "map", facet: "full" }).data;
  assert.ok(summary.bodies.every(b => Number.isInteger(b.x)));
  assert.equal(exact.bodies[0].x, p.bodies[0].x);
});
test("flag-fall ignores only the expired draft; errors expose one canonical inspect retry", () => {
  const p = packet(), view = P.commander({ phase: "planning", side: "a", turn: 3, time: p.time,
    rules: p.public.rules, own: [p.own], bodies: p.bodies, contacts: [] });
  view.source.planningClock = { flagFall: { turn: 2 } };
  const old = { id: "old", input: { turn: 2 }, snapshotId: P.snapshot(view), valid: true };
  assert.equal(P.unsealedDecision(view, { draft: old }), null);
  const fresh = { ...old, id: "fresh", input: { turn: 3 } };
  assert.ok(P.unsealedDecision(view, { draft: fresh }));
  let failure;
  try { P.inspect(P.captain(p), { kind: "ship", id: p.own.id, facet: "not-real" }); } catch (e) { failure = e; }
  const presented = toolError(failure, { tools: ["inspect"] });
  assert.equal(presented.correctiveCall.tool, "inspect");
  assert.equal(presented.next, undefined);
  assert.ok(presented.issues.every(i => !i.correctiveCall && !i.retry && !i.validFacets));
});
test("deployment emits no reflex installation warning; captain tactics omit assembly recipes", () => {
  const p = packet(), view = P.commander({ phase: "deployment", side: "a", turn: 0, time: 0,
    own: [p.own], bodies: p.bodies, rules: p.public.rules });
  assert.deepEqual(P.reflexWarnings(view), []);
  const tactics = P.rules(P.captain(p), "tactics");
  assert.ok(tactics.counterplay.length);
  assert.equal(tactics.recipes, undefined);
  assert.doesNotMatch(JSON.stringify(tactics), /set_captain_orders|draft_edit/);
});
test("debrief presentation deduplicates equal outcome/context without rewriting the durable request", () => {
  const { presentRequest } = require("../system-player-run.cjs");
  const context = { reason: "decision_limit", outcome: { winner: "a" } };
  const request = { context, instructions: "Reflect.", evidence: { stopContext: structuredClone(context),
    lastKnown: { outcome: { summary: structuredClone(context.outcome) } } } };
  const presented = presentRequest(request, { instructions: false });
  assert.equal(presented.instructions, undefined);
  assert.deepEqual(presented.evidence.stopContext, { sameAs: "context" });
  assert.deepEqual(request.evidence.stopContext, context);
});
test("captain forecast sample links read exact arrays, including a staged forecast prefix", () => {
  const { ResultStore } = require("../officer-context.cjs");
  const points = [{ time: 0, x: 1.123456, y: 2, vx: 3, vy: 4, layer: 0 }];
  const preview = { start: 0, end: 60, paths: [{ id: "own", points }] };
  for (const prefix of [[], ["forecast"]]) {
    const store = new ResultStore(), original = prefix.length ? { forecast: preview } : preview;
    const resultId = store.retain(original);
    const projected = P.receiverPreview(preview, { tool: "read_context_result", resultId, ...(prefix.length ? { path: prefix } : {}) });
    const { tool, ...args } = projected.paths[0].sampleAccess;
    assert.equal(tool, "read_context_result");
    assert.deepEqual(args.path, [...prefix, "paths", "0", "points"]);
    assert.ok(store.readResult(args));
    assert.equal(points[0].x, 1.123456);
  }
});
