"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js"), P = require("../play-state.js");
const O = require("../officer-policy.cjs"), Commands = require("../play-commands.js");
const Registry = require("../order-tool-registry.cjs"), Format = require("../agent-surface-format.cjs");
function packet() {
  const world = S.create(1573, 25);
  for (const side of ["a", "b"]) S.deploy(world, side, S.initialPlan(side, world.entryBearings[side], world.arrival));
  const p = { ...C.observation(world, S, world.ships[0]), actions: [], events: [], hpLoss: 0 };
  p.standingOrders = { ...p.standingOrders,
    authority: { flightModes: ["burn", "coast", "waypoint"], systems: ["shield"], moduleMissions: true, amendOrders: true } };
  return p;
}
test("low-clock advice seals only a validated current draft; stale drafts use one-call continuation", () => {
  const p = packet(), view = P.commander({ phase: "planning", turn: 1, rules: p.public.rules, own: [p.own],
    bodies: p.bodies, contacts: [], planningClock: { remainingSeconds: 15, lowBank: true } });
  const snapshotId = P.snapshot(view);
  for (const draft of [undefined, { id: "old", valid: true, snapshotId: "old" },
    { id: "current", valid: true, stale: true, snapshotId }]) {
    const call = P.decisionTurnBrief(view, { draft }).decisionBrief.mustSee.correctiveCall;
    assert.deepEqual(call, { tool: "continue_orders", arguments: { snapshotId } });
  }
  const call = P.decisionTurnBrief(view, { draft: { id: "current", valid: true, snapshotId } })
    .decisionBrief.mustSee.correctiveCall;
  assert.deepEqual(call, { tool: "seal_draft", arguments: { draftId: "current", snapshotId } });
  assert.deepEqual(P.decisionTurnBrief(view, { draft: { id: "current", valid: false, snapshotId } })
    .decisionBrief.mustSee.correctiveCall, { tool: "validate_draft", arguments: { draftId: "current", snapshotId } });
});
test("compilation registers the closed advanced grammar only after the editor opens", async () => {
  const p = packet();
  p.captainTask = { planning: true, compile: true };
  const { tools, readTools } = O.toolsFor(p, { tools: {} });
  assert.equal(tools.stage_actions, undefined);
  assert.equal(tools.revise_watch, undefined);
  await tools.open_program_editor.call({});
  const schema = readTools().revise_watch.inputSchema;
  assert.ok(schema.properties.program);
  assert.doesNotMatch(JSON.stringify(schema), /Same shape as|additionalProperties":true/);
  const decision = O.toolsFor({ ...p, captainTask: {} }, { tools: {} }).tools;
  const refs = value => {
    if (!value || typeof value !== "object") return;
    if (value.$ref) assert.ok(schema.$defs[value.$ref.slice(8)], value.$ref);
    for (const child of Object.values(value)) refs(child);
  };
  refs(schema);
  assert.deepEqual(decision.preview_orders.inputSchema.properties, {});
});
test("argument-free captain previews retain standing orders without authorizing an empty mutation", async () => {
  const world = S.create(1573, 25);
  for (const side of ["a", "b"]) S.deploy(world, side, S.initialPlan(side, world.entryBearings[side], world.arrival));
  const ship = world.ships.find(s => s.side === "a"), p = C.observation(world, S, ship), before = C.hash(world);
  const forecast = await C.decisionTools(world, S, ship, p).preview({});
  assert.ok(forecast.paths.some(path => path.id === ship.id));
  assert.equal(C.hash(world), before);
  assert.throws(() => C.validateOrders({}), { code: "CAPTAIN_AUTHORITY" });
});
test("rules preserve authored sentence order and advance across metadata sections without cutting words", () => {
  const Rules = require("../agent-rules-pages.cjs");
  const sentences = Array.from({ length: 60 }, (_, i) => `Officer ${i} may assess weapons, sensors and capture only within authority. `);
  const full = { topic: "officers", text: sentences.join(""), budgets: { calls: 16 } };
  let args = {}, text = "", seenBudgets = false;
  do {
    const page = Rules.read(full, args);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 3072);
    if (page.text) {
      text += page.text;
      if (page.next?.arguments.subtopic === "officers") assert.match(page.text, /[.!?]\s*$/);
    }
    if (page.subtopic === "budgets") seenBudgets = true;
    args = page.next?.arguments;
  } while (args);
  assert.equal(text, full.text);
  assert.ok(seenBudgets);
  assert.deepEqual(Object.keys(Rules.sections(full)), ["officers", "budgets"]);
});
test("captain module rows retain typed capture and shield fields without description fragments", () => {
  const p = packet(), tools = O.toolsFor(p, { tools: {} }).tools;
  const stage = tools.stage_actions;
  for (const [kind, settings] of [
    ["capture", { mode: "capture", bodyId: "planet-1" }],
    ["shield", { mode: "fixed", heading: 1.2, strategy: "steady" }],
  ]) stage.validate({ changes: [{ action: "module", mission: { moduleId: "owned-module", kind, settings } }] });
  function descriptions(value) {
    if (!value || typeof value !== "object") return;
    if (typeof value.description === "string") assert.doesNotMatch(value.description, /…$|\.{3}$/);
    for (const child of Object.values(value)) descriptions(child);
  }
  descriptions(stage.inputSchema);
  const { assemble } = Registry.deployment();
  for (const plan of [
    { bearing: 0, heading: 0, speed: 240, ships: [{ id: "own", name: "Own", offset: 0, modules: { drive: 1 } }] },
    { arrivalGroups: [{ id: "arrival", entryBearing: 0, heading: 0, speed: 240 }],
      ships: [{ id: "own", name: "Own", offset: 0, arrivalGroup: "arrival", modules: { drive: 1 } }] },
  ]) assemble.validate({ snapshotId: "current", action: "fit", plan });
});
test("assembly summaries can omit systems without losing existing hull settings or rejecting new installed sensors", () => {
  const defaults = require("../game-model.js").defaultOrders();
  const original = { bearing: 0, heading: 0, speed: 240, ships: [
    { id: "existing", name: "Own", offset: 0, modules: { drive: 1, sensor: 1 },
      systems: { ...defaults, sensor: { ...defaults.sensor, active: false, heading: 1.23456789 } } },
  ] };
  const { systems, ...assembly } = original.ships[0];
  const next = Commands.compose({ phase: "deployment", plan: original }, { plan: { ...original, ships: [
    assembly, { ...assembly, id: "new" },
  ] } }, { systemDefaults: defaults });
  assert.deepEqual(next.plan.ships[0].systems.sensor, systems.sensor);
  assert.deepEqual(next.plan.ships[1].systems.sensor, defaults.sensor);
  assert.equal(original.ships.length, 1);
});
test("forecast assumption codes retain exact on-demand text and hoist shared route assumptions", () => {
  const assumptions = ["Delivered contacts follow constant velocity.", "Capture assumes no opposing contest."];
  const raw = { previewId: "preview", paths: [], routes: [{ shipId: "one", assumptions }, { shipId: "two", assumptions }] };
  const shown = Format.project("preview_draft", raw), catalogue = Format.assumptionCatalogue(raw);
  assert.deepEqual(shown.routeAssumptions.map(code => catalogue.find(row => row.code === code).text), assumptions);
  assert.equal(shown.routes[0].assumptions, undefined);
  assert.deepEqual(shown.assumptionAccess, { tool: "inspect_preview", arguments: { previewId: "preview", facet: "assumptions" } });
  assert.deepEqual(raw.routes[0].assumptions, assumptions);
});
test("effective module tables expand exactly and displayed reset/sentinels do not mutate receiver inventory", async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ record: "module-table", moduleId: `drive-${i}`, type: "drive",
    effective: { mode: "coast" }, writer: { mode: "commander" }, conditional: [], blocked: [] }));
  const value = { kind: "orders", facet: "effective-orders", data: [{ record: "overview" }, ...rows] };
  assert.deepEqual(Format.expand(Format.project("inspect", value)), value);
  const p = packet(), original = JSON.stringify(p.own.inventory), { tools } = O.toolsFor(p, { tools: {} });
  const result = await tools.inspect.call({ kind: "modules", id: p.own.id });
  assert.doesNotMatch(JSON.stringify(result), /-1000000000/);
  assert.equal(JSON.stringify(p.own.inventory), original);
  const ship = await tools.inspect.call({ kind: "ship" });
  for (const key of ["posKm", "velKmS", "hp", "cargo", "task"]) assert.ok(Object.hasOwn(ship.data, key), key);
  const state = P.briefing(P.captain(p)).state;
  assert.equal(state.notices.ownDamage, undefined);
});
test("native reflection contract matches the retained artifact while the model projection omits duplicated schema", async t => {
  const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
  const Debrief = require("../system-player-run.cjs");
  const { devFlags } = require("../dev-flags.cjs"), previous = devFlags.experiment;
  devFlags.experiment = true; t.after(() => { devFlags.experiment = previous; });
  const dir = path.resolve(".test-work", `round4-reflection-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { recursive: true }); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const playerFile = path.join(dir, "own.json");
  await fs.writeFile(playerFile, JSON.stringify({ matchId: "fixture", side: "a", token: "private-fixture-token" }));
  const saved = await Debrief.prepare({ playerFile, terminalReason: "decision_limit" });
  const request = saved.request, native = require("../agent-reflection-schema.cjs").inputSchema(request.schema);
  assert.deepEqual(request.inputSchema, native);
  const shown = Debrief.presentRequest(request, { nativeInputSchema: native });
  assert.equal(shown.schema, undefined); assert.equal(shown.inputSchema, undefined);
  assert.ok(request.schema.strategicIntent);
  assert.throws(() => Debrief.presentRequest(request, { nativeInputSchema: {} }), { code: "DEBRIEF_INVALID" });
  const phaseBrief = Debrief.playerBriefForPhase("deployment");
  assert.doesNotMatch(phaseBrief, /PLANNING:|CAPTAINS:|Fischer|planning clock/i);
});
