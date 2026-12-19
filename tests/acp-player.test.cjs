"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true, metrics: true });
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), os = require("node:os");
const { EventEmitter } = require("node:events"), { PassThrough, Writable } = require("node:stream");
const { isDeepStrictEqual } = require("node:util");
const { createGameServer } = require("../game-server.cjs");
const { initialize, playerRuntime: runtime, status, control, recovery, commandBrief, prepareCloseout } = require("../system-acp-player.cjs");
const { playerBriefForPhase, startupStrategyGuide } = require("../system-player-run.cjs");
const { copilotACP, serveTools } = require("../officer-acp.cjs");
const { readJSON, atomicJSON, lock } = require("../durable-store.cjs");
const { strategy, fleetFit } = require("./helpers/deployment-strategy.cjs");
const playerRuntime = require("./helpers/order-tool-input.cjs").gameRuntime(runtime);
const openingHypotheses = [{ claim: "A scout may be surveying an approach.", test: "Review delivered survey bearings." }];
async function fixture(t, { side = "a", options = {} } = {}) {
  const workspace = path.resolve(".test-work");
  await fs.mkdir(workspace, { recursive: true });
  const dir = await fs.mkdtemp(path.join(workspace, "cbeams-player-test-"));
  const server = createGameServer({ logDir: path.join(dir, "logs"), devFlags: { experiment: true, metrics: true } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true }); });
  const html = await (await fetch(url + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const game = await (await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
    body: JSON.stringify({ seed: 1573, decisionCadence: "fixed-planning", controllers: { a: "external", b: "external" }, ...options }) })).json();
  const player = { url, matchId: game.matchId, ...game.players[side] }, playerFile = path.join(dir, "credential.json");
  await atomicJSON(playerFile, player);
  const controller = path.join(dir, "controller");
  await initialize({ dir: controller, playerFile, model: "test" });
  return { dir, controller, player, game, server };
}
const deployProvider = { async run({ tools }) {
  await strategy(tools);
  const observation = await tools.situation.call({});
  const draft = await tools.draft_edit.call({ snapshotId: observation.snapshotId });
  await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: observation.snapshotId });
  await fleetFit(tools, draft);
  await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: observation.snapshotId });
  return { metadata: { sessionId: "retained-player" } };
} };
test("an unclassified provider failure retains diagnostics without a prior tool failure", async t => {
  const f = await compactController(t);
  const result = await f.step(async () => { throw new TypeError("Synthetic provider contract failure"); });
  assert.equal(result.phase, "blocked");
  assert.equal(result.lastError.code, "PLAYER_INTERNAL");
  assert.equal(result.lastError.message, "Synthetic provider contract failure");
  assert.match(result.lastError.recovery, /recovery_status/);
});
test("briefing-only edits preserve the staged preset and later preset edits preserve its briefing", async t => {
  const ship = { id: "a-1", alive: true, layer: 2, x: 0, y: 0, vx: 0, vy: 0,
    flight: { mode: "coast" }, systems: { shield: { enabled: false }, sensor: { mode: "auto" } },
    captain: { program: { ...require("../captain-model.js").standingOrders(), briefing: "Previously installed brief." } },
    inventory: [{ id: "drive", type: "drive", hp: 10 }, { id: "shield", type: "shield", hp: 35 },
      { id: "sensor", type: "sensor", hp: 35 }] };
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: { own: [ship], contacts: [] } });
  const result = await f.step(async ({ tools }) => {
    const snapshotId = (await tools.situation.call({})).snapshotId;
    let draft = await tools.set_captain_orders.call({ ships: [ship.id], snapshotId, preset: "hold-site" });
    const read = async () => (await tools.read_draft.call({ draftId: draft.draftId, facet: "input" })).input.command.groups[0];
    const preset = await read(), briefing = "Guard the route, watch every approach, report gaps; withdraw only by commander order.";
    assert.equal(preset.briefing, undefined, "Inherited text is not a new edit.");
    draft = await tools.set_captain_orders.call({ ships: [ship.id], snapshotId, briefing });
    assert.deepEqual(await read(), { ...preset, briefing });
    draft = await tools.set_captain_orders.call({ ships: [ship.id], snapshotId, preset: "range-the-shooter" });
    assert.equal((await read()).briefing, briefing);
    assert.equal((await read()).captain.briefing, undefined);
    await tools.set_captain_orders.call({ ships: [ship.id], snapshotId, orders: "Retain the survey route.", briefing });
    const policy = { ...require("../captain-model.js").standingOrders(), mode: "hold" };
    await tools.draft_edit.call({ shipId: ship.id, snapshotId, patch: { captain: policy } });
    assert.equal((await read()).briefing, briefing, "A raw policy-only replacement keeps the latest authored brief.");
    assert.equal((await read()).captain.briefing, undefined);
    assert.equal(require("../captain-orders.js").needsCompile((await read()).captain), false);
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId, validate: true });
    return {};
  });
  assert.equal(result.phase, "waiting", JSON.stringify(result.lastError));
});
test("command briefing retains current missions and received qualifications without raw history or hidden fields", () => {
  const own = { id: "a-1", alive: true, layer: 0, flight: { mode: "capture", bodyId: "received-site" },
    flightProgress: { status: "complete", index: 0 }, captain: { program: { orders: "Extract the received relic.", watch: {} } },
    receivedIntel: { raw: "large receiver history" }, inventory: [{ id: "own-module" }] };
  const observation = { phase: "planning", turn: 9, time: 5400, own: [own], secret: "not a briefing field",
    relic: { anchored: { fixes: [{ bodyId: "received-site" }] } } };
  const result = commandBrief(observation);
  assert.match(result.playProcess, /skilled opponent.*arrival trajectories.*sensing geometry.*tactical timing/);
  assert.match(result.playProcess, /get_rules, inspect, map and preview_draft freely; they advance zero simulated time/);
  assert.match(result.playProcess, /delivered threats, sensor acquisition blockers and idle reserves/);
  const task = result.decisionBrief.tasks.rows[0];
  assert.equal(task[result.decisionBrief.tasks.columns.indexOf("activeFlight")], "capture");
  assert.equal(task[result.decisionBrief.tasks.columns.indexOf("status")], "complete");
  assert.equal(result.decisionBrief.inspection, undefined, "Static facet directories live in describe.");
  assert.equal(JSON.stringify(result).includes("large receiver history"), false);
  assert.equal(result.secret, undefined);
  assert.equal(task[0], own.id);
  const receipt = commandBrief(observation, { action: "orders", turn: 8, boundaryTime: 4800, reconciled: true }).acceptedReceipt;
  assert.match(receipt.message, /^Your turn-8 orders were accepted at boundary t=4800 s \(own receipt confirmed after an uncertain/);
});
test("deployment brief presents the template as a neutral reference and names the checks before assembly", () => {
  const { playProcess } = commandBrief({ phase: "deployment", own: [] });
  assert.match(playProcess, /get_rules, map and inspect freely; they advance zero simulated time/);
  assert.match(playProcess, /arrival limits.*gateway geometry.*gateways and catalogue.*neutral starting reference/);
  assert.doesNotMatch(playProcess, /preview_draft/);
});
test("command briefing exposes each shield recharge epoch from its own last hit", () => {
  const observation = { phase: "planning", turn: 1, time: 29, rules: { shieldCapacity: 130, shieldRecharge: 12, shieldCooldown: 30 },
    own: [{ id: "a-1", alive: true, inventory: [
      { id: "first", type: "shield", hp: 35, shieldCharge: 0, lastHit: 0 },
      { id: "second", type: "shield", hp: 35, shieldCharge: 70, lastHit: 20 },
    ], systems: { shield: { enabled: true, strategy: "steady" } } }] };
  const result = commandBrief(observation), Play = require("../play-state.js");
  assert.equal(result.decisionBrief.inspection, undefined);
  const resources = Play.resources(Play.commander(observation), observation.own[0], true).modules;
  assert.deepEqual(resources.map(m => [m.id, m.charge.current, m.cooldown.remaining, m.cooldown.resumesAt]),
    [["first", 0, 1, 30], ["second", 70, 21, 50]]);
});
test("durable effective-order draft facet exposes unchanged module phases and replacement writes through named pages", async t => {
  const O = require("../captain-orders.js"), ship = {
    id: "a-1", alive: true, layer: 2, x: 0, y: 0, vx: 0, vy: 0, flight: { mode: "coast" },
    systems: { shield: { enabled: true, strategy: "scheduled", schedule: { period: 2, duty: .5, phase: 0 } },
      laser: { enabled: true } },
    inventory: Array.from({ length: 18 }, (_, i) => ({ id: `shield-${i}`, type: "shield", hp: 10,
      mission: { enabled: true, strategy: "scheduled", schedule: { period: 2, duty: .5, phase: i / 18 } } })),
  };
  ship.inventory.push({ id: "laser", type: "laser", hp: 10 });
  ship.captain = { program: O.compile({ responses: [{ id: "reserve", when: "shield-low", shieldBelow: .3,
    description: "Protect", orders: { systems: { shield: { strategy: "steady" } } } }] }, ship) };
  const f = await compactController(t, { observationOverrides: { own: [ship], contacts: [] } });
  await f.step(async ({ tools }) => {
    assert.ok(tools.read_draft.inputSchema.properties.facet.enum.includes("effective-orders"));
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.set_captain_orders.call({ ships: [ship.id], snapshotId, responses: [{
      id: "reserve", when: "shield-low", shieldBelow: .3, description: "Hold fire", orders: { systems: { laser: { enabled: false } } } }] });
    const rows = [];
    let next = { draftId: draft.draftId, shipId: ship.id, facet: "effective-orders" };
    while (next) { const page = await tools.read_draft.call(next); rows.push(...page.data); next = page.next;
      assert.ok(Buffer.byteLength(JSON.stringify(page)) < 4096); }
    assert.equal(rows.filter(r => r.record === "module-table").length, 19);
    assert.deepEqual(rows.filter(r => r.record === "response-write").map(r => r.moduleId), ["laser"]);
    assert.ok(rows.some(r => r.record === "program-change" && r.operation === "remove" && r.path.endsWith("shield.strategy")));
    const named = await tools.inspect.call({ kind: "officers", id: ship.id, facet: "effective-orders" });
    assert.deepEqual(named.data, rows.slice(0, named.data.length));
    await assert.rejects(tools.read_draft.call({ draftId: "other", shipId: ship.id, facet: "effective-orders" }),
      e => e.code === "INVALID_COMMAND");
    const firstPage = await tools.read_draft.call({ shipId: ship.id, facet: "effective-orders" });
    await tools.draft_edit.call({ draftId: draft.draftId, snapshotId, ships: [ship.id], patch: { systems: { laser: { enabled: true } } } });
    await assert.rejects(tools.read_draft.call(firstPage.next), e =>
      e.code === "INVALID_COMMAND" && /draft changed/.test(e.message));
  });
  assert.ok(f.requests.every(method => method === "GET"));
});
async function compactController(t, { side = "a", matchId = require("node:crypto").randomUUID(), allowSubmissions = false, respond,
  observationOverrides = {}, playerOverrides = {}, settings = {}, opening = false } = {}) {
  const root = path.resolve(".test-work");
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "published-views-")), controller = path.join(dir, "controller");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const player = { url: "http://127.0.0.1:1", matchId, side, token: "test-only", ...playerOverrides };
  const credential = path.join(dir, "own.json");
  await atomicJSON(credential, player);
  await initialize({ dir: controller, playerFile: credential, model: "test", ...settings });
  if (!opening) {
    const file = path.join(controller, "state.json");
    const state = await readJSON(file);
    await atomicJSON(file, { ...state, metrics: { decisions: 1 } });
  }
  let epoch = 0, clock = Date.now(), script, requests = [];
  const observation = () => ({ matchId: player.matchId, side: player.side, buildId: "view-test",
    phase: "planning", turn: opening ? epoch : Math.max(1, epoch), time: 1000 + epoch * 600, submitted: false, resolving: false,
    own: [{ id: "a-1", alive: true, layer: 2, x: 0, y: 0, vx: 1, vy: 0,
      flight: { mode: epoch >= 2 ? "burn" : "coast", heading: 0, power: .5, duration: 60 },
      inventory: [{ id: "drive", type: "drive", hp: 10, maxHp: 10 }], systems: {},
      ...(opening ? { officerRouting: { mode: "deterministic", available: { choice: false, conversation: false } } } : {}),
      trail: [{ diagnostic: "RAW_TRAIL_MUST_NOT_BE_CACHED" }],
      receivedIntel: { seen: { RAW_SEEN_MUST_NOT_BE_CACHED: true } } }],
    contacts: Array.from({ length: 12 }, (_, i) => ({ id: `track-${i}`, kind: "track", epoch: 900,
      layer: 2, x: i * 20, y: 0, vx: 0, vy: 0,  })),
    bodies: [], relic: {}, rules: {},
    events: [...Array.from({ length: 40 }, (_, i) => ({ type: "warning", shipId: "a-1", reason: "resource", time: i,
      exactDetail: `record-${i}` })), { type: "future-must-not-leak", time: 999999 }, { type: "truth-must-not-leak", truthOnly: true }],
    ...observationOverrides,
  });
  const provider = { async run(input, budget) { return script(input, budget); } };
  const request = async (url, options) => {
    requests.push(options.method);
    const response = await respond?.(url, options);
    if (response) return response;
    if (allowSubmissions && options.method === "POST") {
      if (url.endsWith("/validate")) return Response.json({ valid: true });
      assert.ok(url.endsWith("/orders"));
      return Response.json({ ...observation(), submitted: true });
    }
    assert.equal(options.method, "GET", "Named views must never issue orders or validate drafts automatically.");
    return Response.json(observation());
  };
  return { controller, player, setEpoch: value => { epoch = value; }, advanceClock: ms => { clock += ms; }, now: () => clock, requests,
    step: async fn => {
      script = fn; clock += 60000;
      const runtime = playerRuntime(controller, { provider, request, now: () => clock });
      try { return await runtime.step(); } finally { await runtime.close(); }
    } };
}
test("staged orders, validation and preview flag active capture lost to an in-shell orbit", async t => {
  const S = require("../system-model.js"), Fleet = require("../fleet-intelligence.js");
  const w = S.create(1573, 25, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = [plan.ships[0]];
    plan.ships[0].modules = { drive: 2, capture: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], bodyId = w.relics[0].bodyId;
  const body = w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(ship, { layer: 0, x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy });
  Fleet.ensureSurvey(ship).bodyEvidence = w.intel.a.bodyEvidence = { [bodyId]: { bodyId, status: "surveyed", epoch: w.time } };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  S.capture(w, 0);
  assert.equal(ship.extraction.active, true);
  const f = await compactController(t, { observationOverrides: S.observe(w, "a"), respond(url, opts) {
    if (opts.method !== "POST") return;
    const { command, horizon } = JSON.parse(opts.body);
    if (url.endsWith("/validate")) return Response.json(S.validateSubmission(w, "a", command));
    assert.ok(url.endsWith("/preview"));
    return Response.json(S.preview(w, "a", command, { horizon }));
  } });
  let verified = false;
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const staged = await tools.orders.call({ snapshotId, stage: true, changes: [
      { hulls: [ship.id], actions: [{ action: "orbit", bodyId, altitude: 80 }] }] });
    const warning = staged.warnings.find(w => w.dropsCaptureEligibility);
    assert.equal(warning.code, "CAPTURE_TASK_PAUSED");
    assert.equal(warning.blocking, false);
    assert.match(warning.message, /contest unfinished excavation/);
    assert.doesNotMatch(warning.message, /opposing|enemy|occupied|contested/);
    assert.match(tools.orders.summary(staged).warnings.find(w => w.code === warning.code).message, /contest/);
    const ids = { snapshotId, draftId: staged.draftId };
    const checked = await tools.validate_draft.call(ids);
    assert.equal(checked.valid, true);
    assert.match(checked.byCode.find(w => w.dropsCaptureEligibility).message, /contest eligibility/);
    assert.match(tools.validate_draft.summary(checked).warnings.find(w => w.code === warning.code).message, /contest/);
    const mixed = require("../play-state.js").validationSummary({ valid: true, warnings: [warning,
      { code: warning.code, shipId: "other", path: "groups[1].moduleMissions.slot", message: "Module task cancelled." }] });
    for (const rows of [mixed.byCode, tools.validate_draft.summary({ ...mixed, ...ids }).warnings]) {
      assert.deepEqual(rows.find(row => row.message?.includes("contest eligibility")).shipIds, [ship.id]);
      assert.deepEqual(rows.find(row => row.shipIds.includes("other")).shipIds, ["other"]);
    }
    const preview = await tools.preview_draft.call({ ...ids, horizon: 60 });
    assert.equal(preview.warnings.rows.find(w => w.dropsCaptureEligibility).shipId, ship.id);
    const restored = await tools.orders.call({ ...ids, stage: true, changes: [
      { hulls: [ship.id], actions: [{ action: "capture", bodyId }] }] });
    assert.ok(!restored.warnings.some(w => w.dropsCaptureEligibility));
    const comparison = await tools.preview_encounter.call({ ...ids, intent: { bodyId, after: 100, minCoast: 0,
      timeLocked: true, groups: [{ shipIds: [ship.id], x: body.radius + 500, y: 0, vx: 0, vy: 0,
        spacingKm: 0, offsetSeconds: 0 }] } });
    const fit = comparison.options.find(o => o.feasible);
    assert.ok(fit, JSON.stringify(comparison.options));
    const encounter = await tools.stage_encounter.call(fit.next.arguments);
    assert.equal(encounter.warnings.find(w => w.dropsCaptureEligibility)?.shipId, ship.id);
    verified = true;
  });
  assert.ok(verified, JSON.stringify(result.lastError));
  assert.equal(ship.extraction.active, true);
});
async function encounterController(t, { locked = false, opening = false } = {}) {
  const S = require("../system-model.js");
  const w = opening ? S.create(9668, 2654428285, { deploymentBudgetPolicy: "exact-v1", decisionCadence: "fixed-planning" }) :
    S.create(1573, 25, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    if (opening) {
      S.deploy(w, side, S.observe(w, side).plan);
      continue;
    }
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
    plan.ships[0].modules = { drive: 2, capture: 1, shield: 1 };
    if (side === "a") plan.ships[1].modules = { drive: 1 };
    S.deploy(w, side, plan);
  }
  const [lead, wing] = w.ships;
  if (!opening) {
    w.time = 1000;
    Object.assign(lead, { layer: 2, x: 60000, y: 0, vx: 0, vy: 1 });
    if (locked) lead.flight = { mode: "burn", heading: 0, power: .1, startedAt: w.time, duration: 60, captainFlightLock: "until-pass" };
    require("./helpers/delivered-contact.cjs").replaceDeliveredContacts(w, "a", [
      { id: "encounter-track", ownerId: lead.id, kind: "track", layer: 2, epoch: 999,
        x: 60010, y: 10, vx: 0, vy: 1, positionSigma: 6, velocitySigma: .03 },
    ]);
  }
  const observation = S.observe(w, "a"), calls = [];
  const f = await compactController(t, { opening, allowSubmissions: true, settings: { experiment: false },
    observationOverrides: { ...observation, boundaryRevision: 7 }, respond: async (url, opts) => {
    if (opts.method !== "POST") return;
    const { turn, command, horizon } = JSON.parse(opts.body);
    const action = url.split("/").at(-1);
    calls.push({ action, command });
    if (action === "preview") {
      assert.equal(turn, observation.turn);
      return Response.json(await S.previewAsync(w, "a", command, { horizon }));
    }
  } });
  if (opening) return { ...f, observation, calls, lead: lead.id };
  const intent = { contactId: "encounter-track", ownerId: lead.id, after: 120, minCoast: 12, timeLocked: true,
    groups: [{ shipIds: [lead.id], x: 118, y: -9, vx: 1, vy: .2, spacingKm: 0, offsetSeconds: 0 }] };
  return { ...f, intent, calls, lead: lead.id, wing: wing.id, shield: lead.inventory.find(m => m.type === "shield").id };
}
test("opening encounter example previews and stages a public-body arrival from layer 2 without contacts", async t => {
  const f = await encounterController(t, { opening: true });
  assert.deepEqual(f.observation.contacts, []);
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId, decisionBrief: { encounter } } = JSON.parse(prompt.split("\n")[0]);
    assert.ok(Buffer.byteLength(JSON.stringify({ encounter })) <= 512);
    assert.match(tools.preview_draft.description, /preview_encounter/);
    assert.match(encounter.use, /Optional.*stage_encounter.*validate and seal/);
    const { tool, arguments: args } = encounter.example;
    assert.equal(tool, "preview_encounter");
    assert.equal(args.snapshotId, snapshotId);
    const wire = require("../provider-schema.cjs").providerSchema(tools[tool].inputSchema);
    require("../closed-tool-schema.cjs").validate(args, wire, { tool });
    const { intent } = args, [group] = intent.groups;
    const body = f.observation.bodies.find(b => b.id === intent.bodyId);
    assert.equal(body.id, f.observation.publicRelicSites[0].bodyId);
    assert.ok(["planet", "moon"].includes(body.kind) && Math.hypot(group.x, group.y) > body.radius);
    assert.deepEqual(group.shipIds, [f.lead]);
    const preview = patch => tools[tool].call({ ...args, intent: { ...intent, ...patch } });
    await assert.rejects(preview({ ownerId: f.lead }), { code: "INVALID_COMMAND" });
    await assert.rejects(preview({ groups: [{ ...group, shipIds: ["b-1"] }] }), { code: "INVALID_COMMAND" });
    await assert.rejects(tools[tool].call({ ...args, snapshotId: "old" }), e => e.issues?.[0]?.code === "ENCOUNTER_STALE");
    for (const bodyId of ["star", "not-a-body"]) {
      const invalid = await preview({ bodyId });
      assert.ok(invalid.options.every(option => !option.feasible && !option.next && option.issue));
    }
    assert.deepEqual(f.calls, []);
    const response = await tools[tool].call(args);
    assert.equal(response.staged, false);
    assert.equal(response.bodyId, body.id);
    assert.match(response.basis, /ephemeris.*no occupancy/i);
    assert.ok(!response.columns.includes("trackSigmaKm"));
    assert.ok(Buffer.byteLength(JSON.stringify(response)) < tools[tool].resultBytes);
    const option = response.options.find(option => option.feasible);
    assert.ok(option, JSON.stringify(response.options));
    assert.equal(option.rows[0].length, response.columns.length);
    const staged = await tools.stage_encounter.call(option.next.arguments);
    assert.ok(staged.validationRequired && !staged.sealed);
    const { input } = await tools.read_draft.call({ draftId: staged.draftId, facet: "input" });
    const { flight } = input.command.groups.find(g => g.shipIds.includes(f.lead));
    assert.deepEqual(flight.legs.filter(leg => leg.mode === "translate").map(leg => leg.toLayer), [1, 0]);
    assert.ok(f.calls.every(call => call.action === "preview"));
    assert.ok(f.calls.some(call => isDeepStrictEqual(call.command, input.command)));
    await assert.rejects(tools.stage_encounter.call(option.next.arguments), e => e.issues?.[0]?.code === "ENCOUNTER_STALE");
    return {};
  });
  assert.equal(result.lastError?.code, "PLAYER_INCOMPLETE", JSON.stringify(result.lastError));
  const later = await compactController(t, { observationOverrides: { ...f.observation, turn: 1 } });
  const next = await later.step(async ({ prompt }) => {
    assert.equal(JSON.parse(prompt.split("\n")[0]).decisionBrief.encounter, undefined);
    return {};
  });
  assert.equal(next.lastError?.code, "PLAYER_INCOMPLETE", JSON.stringify(next.lastError));
});
test("encounter preview stages only an exact reviewed flight and leaves validation and seal separate", async t => {
  const f = await encounterController(t);
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId, decisionBrief: { encounter } } = JSON.parse(prompt.split("\n")[0]);
    assert.match(encounter.use, /Optional.*preview_encounter.*constant-velocity.*preview_draft.*Neither stages.*stage_encounter.*validate and seal/);
    assert.deepEqual(encounter.exampleIds, { contactId: f.intent.contactId, ownerId: f.intent.ownerId, shipIds: [f.lead] });
    assert.equal(encounter.draftId, undefined);
    assert.ok(Buffer.byteLength(JSON.stringify({ encounter })) <= 512);
    const { contactId, ownerId, shipIds } = encounter.exampleIds;
    const intent = { ...f.intent, contactId, ownerId, groups: [{ ...f.intent.groups[0], shipIds }] };
    const unavailable = await tools.preview_encounter.call({ snapshotId, intent: { ...f.intent, contactId: "undelivered-track" } });
    assert.ok(unavailable.options.every(option => !option.feasible && !option.next));
    assert.match(unavailable.options[0].issue, /track|contact/i);
    assert.deepEqual(f.calls, []);
    const undrafted = await tools.preview_encounter.call({ snapshotId, intent });
    assert.equal(undrafted.draftId, null);
    assert.ok(undrafted.options[0].next);
    const setup = { snapshotId, shipId: f.lead, patch: { flight: { mode: "coast" }, systems: { shield: { enabled: false } },
      moduleMissions: { [f.shield]: { enabled: false } }, briefing: "Hold the existing captain remit." },
    hold: [{ shipIds: [f.wing], purpose: "Reserve." }] };
    const policy = await tools.set_captain_orders.call({ snapshotId, ships: [f.lead], preset: "hold-site" });
    const first = await tools.draft_edit.call({ ...setup, draftId: policy.draftId });
    await assert.rejects(tools.stage_encounter.call(undrafted.options[0].next.arguments),
      error => error.issues?.[0]?.code === "ENCOUNTER_STALE");
    const read = () => tools.read_draft.call({ draftId: first.draftId, facet: "input" });
    const before = (await read()).input.command;
    assert.ok(before.groups.some(g => g.shipIds.includes(f.lead) && g.captain?.authority));
    const bound = { snapshotId, draftId: first.draftId, intent: f.intent };
    await assert.rejects(tools.preview_encounter.call({ snapshotId, intent: f.intent }),
      error => error.issues?.[0]?.code === "DRAFT_MISMATCH");
    const preview = await tools.preview_encounter.call(bound);
    assert.equal(preview.revision, first.revision);
    assert.equal(preview.staged, false);
    assert.ok(preview.options[0].feasible, JSON.stringify(preview.options));
    const [row] = preview.options[0].rows;
    assert.ok(row[preview.columns.indexOf("trackSigmaKm")] > 0);
    const burns = row[preview.columns.findIndex(c => c.startsWith("driveBurns"))];
    assert.ok(burns.length && burns.every(([from, through, level]) => through > from && level > 0));
    assert.ok(Buffer.byteLength(JSON.stringify(preview)) < tools.preview_encounter.resultBytes);
    assert.doesNotMatch(JSON.stringify(preview), /"path":|"points":|"flights":/);
    assert.deepEqual((await read()).input.command, before, "preview did not change the draft");
    const same = await tools.draft_edit.call({ ...setup, draftId: first.draftId });
    assert.equal(same.hash, first.hash, "the repeated edit keeps the command hash");
    await assert.rejects(tools.stage_encounter.call(preview.options[0].next.arguments),
      error => error.issues?.[0]?.code === "ENCOUNTER_STALE");
    const reviewed = await tools.preview_encounter.call(bound);
    const next = reviewed.options[0].next;
    assert.equal(next.tool, "stage_encounter");
    await assert.rejects(tools.stage_encounter.call({ ...next.arguments, flight: { mode: "coast" } }), { code: "INVALID_COMMAND" });
    const staged = await tools.stage_encounter.call(next.arguments);
    assert.equal(staged.sealed, false);
    assert.equal(staged.validationRequired, true);
    const after = (await read()).input.command;
    const flight = after.groups.find(group => group.shipIds.includes(f.lead)).flight;
    assert.equal(flight.mode, "sequence");
    assert.equal(flight.captainFlightLock, undefined);
    assert.ok(f.calls.length > 0 && f.calls.every(call => call.action === "preview"));
    assert.ok(f.calls.some(call => isDeepStrictEqual(call.command, after)),
      "staged command used the exact flight from an ordinary preview");
    assert.deepEqual(after, { ...before, groups: before.groups.map(group => group.shipIds.includes(f.lead) ? { ...group, flight } : group) });
    await assert.rejects(tools.stage_encounter.call(next.arguments), error => error.issues?.[0]?.code === "ENCOUNTER_STALE");
    await assert.rejects(tools.seal_draft.call({ draftId: staged.draftId, snapshotId }),
      error => error.issues?.[0]?.code === "DRAFT_NOT_VALIDATED");
    assert.equal((await tools.validate_draft.call(staged.next.arguments)).valid, true);
    await tools.seal_draft.call({ draftId: staged.draftId, snapshotId });
    return {};
  });
  assert.equal(result.phase, "waiting", JSON.stringify(result.lastError));
  assert.deepEqual(f.calls.filter(call => call.action !== "preview").map(call => call.action), ["validate", "orders"]);
});
test("encounter discovery excludes ineligible evidence, ambiguous addresses and unavailable layers", async t => {
  const own = [{ id: "a-1", alive: true, layer: 2, x: 0, y: 0, vx: 0, vy: 0, mass: 1,
    inventory: [{ id: "drive", type: "drive", hp: 10 }], systems: {}, flight: { mode: "coast" } }];
  const contacts = [{ kind: "bearing" }, { stale: true }, { suspect: true }, { retiredAt: 995 }, { sweptClear: true },
    { measurementEpoch: 800 }, { deliveredAt: 1001 }, { stateEpoch: 1001 }, { vx: null }, { ownerId: "other" },
    { id: "duplicate" }, { id: "duplicate" }, { layer: 0 }, { id: "界".repeat(160) }].map((patch, i) => ({
    id: `track-${i}`, ownerId: own[0].id, kind: "track", layer: 2, epoch: 999, x: 20, y: 30, vx: 1, vy: 0, ...patch }));
  const f = await compactController(t, { observationOverrides: { own, contacts } });
  const result = await f.step(async ({ prompt }) => {
    assert.equal(JSON.parse(prompt.split("\n")[0]).decisionBrief.encounter, undefined);
    return {};
  });
  assert.equal(result.lastError?.code, "PLAYER_INCOMPLETE", JSON.stringify(result.lastError));
  assert.ok(f.requests.every(method => method === "GET"));
});
test("encounter rejects other sides' hulls and active or drafted captain flight locks", async t => {
  const f = await encounterController(t, { locked: true });
  let staged;
  const initial = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    staged = await tools.draft_edit.call({ snapshotId, shipId: f.wing, patch: { flight: { mode: "coast" } } });
    return {};
  });
  assert.equal(initial.lastError?.code, "PLAYER_INCOMPLETE", JSON.stringify(initial.lastError));
  const result = await f.step(async ({ tools, prompt }) => {
    const { encounter } = JSON.parse(prompt.split("\n")[0]).decisionBrief;
    assert.equal(encounter.draftId, staged.draftId);
    assert.deepEqual(encounter.exampleIds.shipIds, [f.wing]);
    const { snapshotId } = await tools.situation.call({});
    const preview = intent => tools.preview_encounter.call({ snapshotId, draftId: encounter.draftId, intent });
    await assert.rejects(preview({ ...f.intent, groups: [{ ...f.intent.groups[0], shipIds: ["b-1"] }] }), { code: "INVALID_COMMAND" });
    await assert.rejects(preview({ ...f.intent, groups: [f.intent.groups[0], f.intent.groups[0]] }), /one encounter slot/);
    await assert.rejects(preview(f.intent), error => error.issues?.[0]?.code === "ENCOUNTER_CAPTAIN_LOCK");
    await assert.rejects(preview({ bodyId: "planet-1", after: 7200, minCoast: 20, groups: f.intent.groups }),
      error => error.issues?.[0]?.code === "ENCOUNTER_CAPTAIN_LOCK");
    const { draftId } = await tools.draft_edit.call({ snapshotId, draftId: staged.draftId, shipId: f.wing,
      patch: { flight: { mode: "burn", heading: 0, power: .1, duration: 60, captainFlightLock: "until-pass" } } });
    await assert.rejects(tools.preview_encounter.call({ snapshotId, draftId, intent: { ...f.intent,
      groups: [{ ...f.intent.groups[0], shipIds: [f.wing] }] } }), error => error.issues?.[0]?.code === "ENCOUNTER_CAPTAIN_LOCK");
    const { input } = await tools.read_draft.call({ draftId, facet: "input" });
    assert.equal(input.command.groups[0].flight.captainFlightLock, "until-pass");
    return {};
  });
  assert.equal(result.lastError?.code, "PLAYER_INCOMPLETE", JSON.stringify(result.lastError));
  const retry = await f.step(async ({ prompt }) => {
    assert.equal(JSON.parse(prompt.split("\n")[0]).decisionBrief.encounter, undefined, "Both flights are locked.");
    return {};
  });
  assert.equal(retry.lastError?.code, "PLAYER_INCOMPLETE", JSON.stringify(retry.lastError));
  assert.deepEqual(f.calls, []);
});
test("ordinary and experiment commanders receive optional strategy in both gameplay phases", async t => {
  const S = require("../system-model.js");
  for (const experiment of [false, true]) {
    for (const phase of ["deployment", "planning"]) {
      await t.test(`${experiment ? "experiment" : "ordinary"} ${phase}`, async t => {
        const deployment = phase === "deployment" ? S.observe(S.create(1573, 25), "a") : {};
        const matchId = require("node:crypto").randomUUID();
        const f = await compactController(t, { matchId, settings: { experiment }, opening: true,
          observationOverrides: { ...deployment, matchId, phase } });
        let delivered;
        const result = await f.step(async ({ publicBriefing, tools }) => {
          assert.ok(tools.get_rules);
          delivered = publicBriefing;
          return {};
        });
        assert.ok(delivered, JSON.stringify(result.lastError));
        assert.ok(delivered.startsWith(playerBriefForPhase(phase)));
        assert.equal(delivered.split(startupStrategyGuide(phase)).length, 2);
      });
    }
  }
});
const strikeReceipt = (type, at, properties = {}) => ({ shipId: "a-1", side: "a", type, at, ...properties });
async function strikeCloseoutController(t, settings) {
  let observation;
  const f = await compactController(t, { settings, respond: () => Response.json(observation) });
  return { ...f, historyFile: path.join(f.controller, "strike-receipt-history.json"),
    async observe(window, notices, overrides = {}, run = assert.fail) {
      observation = { matchId: f.player.matchId, side: "a", buildId: "view-test",
        phase: "planning", time: window[1], turn: Math.ceil(window[1] / 600), submitted: true, saved: true,
        own: [{ id: "a-1" }, { id: "a-2" }], contacts: [{ id: "MUST-NOT-RETAIN-CONTACTS" }],
        turnReport: { startTime: window[0], endTime: window[1], notices, omittedNotices: 1 }, ...overrides };
      return f.step(run);
    } };
}
test("offline experiment strike history keeps two durable own windows over rollback, empty final window and reconnect", async t => {
  const f = await strikeCloseoutController(t), blast = [600, 1200], miss = [1200, 1800], end = [1800, 2400];
  const events = [
    strikeReceipt("warhead-armed", 1100.25, { mode: "terminal", contactId: "MUST-NOT-RETAIN-TRACK" }),
    strikeReceipt("combat-blast", 1113.58, { time: 1200, damage: "MUST-NOT-RETAIN-DAMAGE" }),
    strikeReceipt("combat-blast", 1113.57, { shipId: "a-2" }),
    strikeReceipt("combat-blast", 1160, { side: "b" }),
    strikeReceipt("combat-blast", 1161, { truthOnly: true }),
    strikeReceipt("combat-blast", 1162, { shipId: "b-1" }),
  ];
  assert.equal((await f.observe(blast, events)).phase, "waiting");
  const first = await fs.readFile(f.historyFile);
  await f.observe(blast, events, { boundaryRevision: 111 });
  assert.deepEqual(await fs.readFile(f.historyFile), first, "duplicate report at a different revision did not count");

  await f.observe([1200, 1810], [strikeReceipt("combat-blast", 1809.02)], { saved: false });
  assert.deepEqual(await fs.readFile(f.historyFile), first, "candidate must not affect the durable high-water mark");
  for (const foreign of [{ matchId: "wrong-match" }, { side: "b" }]) {
    const rejected = await f.observe(miss, [strikeReceipt("combat-blast", 1700.01)], foreign);
    assert.equal(rejected.lastError.code, "PLAYER_CONFIGURATION");
    assert.deepEqual(await fs.readFile(f.historyFile), first);
    await control(f.controller, { paused: false });
  }
  await f.observe(miss, [strikeReceipt("warhead-fuse-miss", 1555.75)]);
  await f.observe(end, []);
  await control(f.controller, { playDeadline: new Date(f.now() - 1).toISOString() });
  const requests = f.requests.length, proofFile = path.join(f.controller, "debrief.json");
  let context;
  const firstCloseout = await f.step(async ({ tools, prompt, publicBriefing }) => {
    context = (await tools.debrief_request.call({})).context;
    assert.ok(prompt.includes(JSON.stringify(context)));
    assert.equal(tools.situation, undefined);
    assert.equal(publicBriefing, "");
    assert.ok(!prompt.includes(startupStrategyGuide("planning")));
    throw Object.assign(new Error("fixture reconnect"), { code: "CAPTAIN_TRANSPORT" });
  });
  assert.equal(firstCloseout.lastError.code, "CAPTAIN_TRANSPORT");
  assert.equal(context.strikeExecution.status, "no-record");
  const history = context.strikeReceiptHistory;
  assert.deepEqual(history.windows, [
    { window: blast, receipts: [
      { shipId: "a-1", type: "warhead-armed", at: 1100.25 },
      { shipId: "a-1", type: "combat-blast", at: 1113.58 },
    ], omittedProjectedReceipts: 1, omittedHulls: 0, reportNoticesOmitted: 1 },
    { window: miss, receipts: [{ shipId: "a-1", type: "warhead-fuse-miss", at: 1555.75 }],
      omittedProjectedReceipts: 0, omittedHulls: 0, reportNoticesOmitted: 1 },
  ]);
  assert.equal(history.omittedWindows, 0);
  assert.match(history.meaning, /not a complete log.*not its trigger, target or damage.*may overlap/);
  const original = await fs.readFile(proofFile, "utf8");
  assert.doesNotMatch(original + await fs.readFile(f.historyFile, "utf8"), /MUST-NOT-RETAIN|1809|1700/);
  const retried = await f.step(async ({ tools }) => {
    assert.deepEqual((await tools.debrief_request.call({})).context, context);
    return {};
  });
  assert.equal(retried.lastError.code, "PLAYER_INCOMPLETE");
  assert.equal(f.requests.length, requests, "offline closeout and reconnect made no game requests");
  assert.equal(await fs.readFile(proofFile, "utf8"), original);

  const lastObservation = await readJSON(path.join(f.controller, "observation.json"));
  const opts = { playerFile: path.join(f.controller, "player.json"), out: proofFile,
    terminalReason: "experiment_budget", lastObservation };
  assert.deepEqual(await prepareCloseout(opts), JSON.parse(original));
  const legacy = { ...opts, out: path.join(f.controller, "legacy-debrief.json") };
  const prior = await require("../system-player-run.cjs").prepare(legacy);
  assert.deepEqual(await prepareCloseout(legacy), prior, "legacy payload remains unchanged");
  const stored = await readJSON(f.historyFile);
  stored.windows[0].receipts[1].at += .001;
  await atomicJSON(f.historyFile, stored);
  await assert.rejects(prepareCloseout(opts), /changed closeout/);
  stored.side = "b";
  await atomicJSON(f.historyFile, stored);
  await assert.rejects(prepareCloseout(opts), /only your own perspective/);
  assert.equal(await fs.readFile(proofFile, "utf8"), original);
});
test("experiment strike history prefers early blast and miss windows; unsaved terminal receipts stay out", async t => {
  const f = await strikeCloseoutController(t);
  for (const [i, type] of ["combat-blast", "warhead-fuse-miss", "combat-blast", "warhead-armed", "warhead-armed"].entries())
    await f.observe([600 * i, 600 * (i + 1)], [strikeReceipt(type, 600 * i + 55.125)]);
  // A poll for an excluded window doesn't increment the eviction count.
  await f.observe([2400, 3000], [strikeReceipt("warhead-armed", 2455.125)]);
  let context;
  await f.observe([3000, 3600], [strikeReceipt("combat-blast", 3555.125)], {
    phase: "complete", saved: false, outcome: { winner: "a", reason: "time-limit" },
  }, async ({ tools }) => {
    context = (await tools.debrief_request.call({})).context;
    return {};
  });
  assert.equal(context.strikeExecution.status, "unavailable");
  assert.match(context.strikeExecution.meaning, /not durably saved/);
  assert.deepEqual(context.strikeReceiptHistory.windows.map(w => w.receipts[0].at), [55.125, 655.125, 1255.125]);
  assert.equal(context.strikeReceiptHistory.omittedWindows, 2);
  assert.equal(f.requests.length, 7);
});
test("ordinary commander does not retain experiment strike history", async t => {
  const f = await strikeCloseoutController(t, { experiment: false });
  assert.equal((await f.observe([0, 600], [strikeReceipt("combat-blast", 555.125)])).phase, "waiting");
  assert.equal(await readJSON(f.historyFile, true), null);
});
test("controller-created closeout persists configured questions before constructing its closing prompt", async t => {
  const f = await compactController(t, { settings: { debriefBriefing: "OWN-PRIVATE-CLOSEOUT-QUESTIONS" },
    observationOverrides: { phase: "complete", outcome: { winner: "a", reason: "time-limit" } } });
  const result = await f.step(async ({ tools, prompt }) => {
    assert.match(prompt, /OWN-PRIVATE-CLOSEOUT-QUESTIONS/);
    const request = await tools.debrief_request.call({});
    assert.equal(request.debriefBriefing, "OWN-PRIVATE-CLOSEOUT-QUESTIONS");
    assert.deepEqual(request.context.strikeReceiptHistory.windows, []);
    const reflection = structuredClone((await readJSON(path.join(f.controller, "debrief.json"))).request.schema);
    for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
      reflection[key] = [{ claim: "Own fixture experience is unknown.", confidence: "unknown", evidence: "Retained context",
        ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
    await tools.submit_debrief.call({ reflection });
    return { metadata: { sessionId: "original-closeout-session" } };
  });
  assert.equal(result.phase, "complete");
  assert.equal((await readJSON(path.join(f.controller, "debrief.json"))).request.debriefBriefing, "OWN-PRIVATE-CLOSEOUT-QUESTIONS");
});
test("debrief shape failures name field types and retain only bounded offline recovery diagnostics", async t => {
  const f = await compactController(t, {
    observationOverrides: { phase: "complete", outcome: { winner: "a", reason: "time-limit" } },
  });
  let callbackError, reflection;
  const first = await f.step(async ({ tools }) => { try {
    reflection = structuredClone((await readJSON(path.join(f.controller, "debrief.json"))).request.schema);
    for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
      reflection[key] = [{ claim: "Unknown", confidence: "unknown", evidence: "Own fixture context",
        ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
    const cases = [
      [{ reflection: "PRIVATE-PROSE-".padEnd(1594, "x") }, "input.reflection", "object", "string"],
      [null, "input", "object", "null"],
      [{}, "input.reflection", "object", "missing"],
      [{ reflection: null }, "input.reflection", "object", "null"],
      [{ reflection: [] }, "input.reflection", "object", "array"],
      [{ reflection, extra: true }, "input.extra", "absent", "boolean"],
      [{ reflection: { ...reflection, strategicIntent: [] } }, "input.reflection.strategicIntent", "string", "array"],
      [{ reflection: { ...reflection, beliefs: "unknown" } }, "input.reflection.beliefs", "array", "string"],
      [{ reflection: { ...reflection, beliefs: [{ ...reflection.beliefs[0], claim: 42 }] } },
        "input.reflection.beliefs[0].claim", "string", "number"],
    ];
    cases.push(cases[0]);
    for (const [args, path, expectedType, actualType] of cases)
      await assert.rejects(tools.submit_debrief.call(args), error => {
        const wire = require("../officer-context.cjs").toolError(error, { tools: Object.keys(tools) });
        assert.equal(wire.code, "DEBRIEF_INVALID");
        assert.ok(wire.issues?.some(i => i.path === path && i.expectedType === expectedType && i.actualType === actualType),
          JSON.stringify(wire));
        assert.match(wire.recovery, /debrief_request.*submit_debrief/);
        assert.match(wire.recovery, /same.*conversation/);
        assert.doesNotMatch(JSON.stringify(wire), /PRIVATE-PROSE|recovery_status|validate_draft|seal_draft/);
        return true;
      });
    return { metadata: { sessionId: "retained-closeout-context" } };
  } catch (error) { callbackError = error; throw error; } });
  if (callbackError) throw callbackError;
  assert.equal(first.phase, "recovering", JSON.stringify(first.lastError));
  assert.equal(first.lastError.code, "PLAYER_INCOMPLETE");
  assert.match(first.lastError.recovery, /debrief_request.*submit_debrief/);
  assert.doesNotMatch(JSON.stringify(first.lastError), /PRIVATE-PROSE|recovery_status|validate_draft|seal_draft/);
  assert.equal(first.toolFailure, undefined);
  assert.equal(await readJSON(path.join(f.controller, "debrief.json.complete.json"), true), null);
  const requests = f.requests.length;
  const second = await f.step(async ({ tools, prompt }) => { try {
    const prior = JSON.parse(prompt.split("\n").find(line => line.startsWith("Previous debrief validation: ")).slice(29));
    assert.deepEqual(prior.issues, [{ path: "input.reflection", expectedType: "object", actualType: "string" }]);
    assert.ok(Buffer.byteLength(JSON.stringify(prior)) <= 2048);
    assert.doesNotMatch(prompt, /PRIVATE-PROSE|recovery_status|validate_draft|seal_draft/);
    await tools.debrief_request.call({});
    await assert.rejects(tools.submit_debrief.call({ reflection: { ...reflection, author: "replacement-context" } }),
      { code: "DEBRIEF_INVALID" });
    await tools.submit_debrief.call({ reflection });
    return { metadata: { sessionId: "retained-closeout-context" } };
  } catch (error) { callbackError = error; throw error; } });
  if (callbackError) throw callbackError;
  assert.equal(second.phase, "complete", JSON.stringify(second.lastError));
  assert.equal(second.sessionId, "retained-closeout-context");
  assert.equal(second.lastError, null);
  assert.equal(f.requests.length, requests, "Offline debrief retries never contact the game.");
  assert.equal((await readJSON(path.join(f.controller, "debrief.json.complete.json"))).reflection.author, "same-player-context");
});
test("stopped debrief retries retain bounded validation summaries without gameplay recovery", async t => {
  const f = await strikeCloseoutController(t);
  await f.observe([0, 600], [strikeReceipt("combat-blast", 555.125)]);
  t.mock.method(require("../game-defect.cjs"), "stop", async () => ({ stopped: true }));
  let issueCount, callbackError;
  const first = await f.step(async ({ tools }) => { try {
    const stopped = await tools.debrief_request.call({});
    assert.equal(stopped.evidence.terminalReason, "opponent_stopped");
    assert.equal(stopped.context.strikeReceiptHistory.windows[0].receipts[0].at, 555.125);
    await assert.rejects(tools.submit_debrief.call({ reflection: {} }), error => {
      assert.equal(error.code, "DEBRIEF_INVALID");
      issueCount = error.issues.length;
      return true;
    });
    return {};
  } catch (error) { callbackError = error; throw error; } });
  if (callbackError) throw callbackError;
  assert.equal(first.lastError.code, "PLAYER_INCOMPLETE", JSON.stringify(first.lastError));
  assert.ok(issueCount > 4);
  const second = await f.step(async ({ prompt }) => { try {
    const prior = JSON.parse(prompt.split("\n").find(line => line.startsWith("Previous debrief validation: ")).slice(29));
    assert.equal(prior.issues.length, 4);
    assert.equal(prior.omittedIssues, issueCount - 4);
    assert.ok(Buffer.byteLength(JSON.stringify(prior)) <= 2048);
    return {};
  } catch (error) { callbackError = error; throw error; } });
  if (callbackError) throw callbackError;
  assert.equal(second.lastError.code, "PLAYER_INCOMPLETE");
  assert.equal(second.lastError.fields.debriefValidation.omittedIssues, issueCount - 4);
  assert.match(second.lastError.recovery, /debrief_request.*submit_debrief/);
  assert.doesNotMatch(second.lastError.recovery, /recovery_status|validate_draft|seal_draft/);
  assert.equal(f.requests.length, 1, "defect stop did not make another game request");
});
test("G23 planning compilation keeps a newer staged brief when adopting the recorded compiled draft", async t => {
    let ready = false, submitted, compileCalls = 0;
    const old = "Report damage.", latest = "Report damage and lost survey coverage.";
    const ship = { id: "a-1", alive: true, layer: 2, x: 0, y: 0, vx: 1, vy: 0,
      flight: { mode: "coast" }, inventory: [{ id: "drive", type: "drive", hp: 10, maxHp: 10 }], systems: {},
      officerRouting: { mode: "captain-default", available: { choice: true, conversation: true } } };
    const f = await compactController(t, { allowSubmissions: true, observationOverrides: { own: [ship] },
      respond: async (url, options) => {
        if (url.endsWith("/compile")) {
          compileCalls++;
          const { program, shipId } = JSON.parse(options.body), id = "a".repeat(64);
          if (!ready) return Response.json({ id, shipId, status: "compiling", startedAt: Date.now(),
            deadline: Date.now() + 150000, remainingMs: 150000, recovery: "Validate again." });
          const compiled = { ...program, watch: { options: [], wakeWhen: [{ id: "damage",
            condition: { type: "hp-loss", amount: 1 } }] } };
          compiled.compiled = { id, policyHash: require("../captain-model.js").policyHash(compiled) };
          return Response.json({ id, shipId, status: "compiled", program: compiled });
        }
        if (url.endsWith("/orders")) submitted = JSON.parse(options.body).command;
      } });
    await f.step(async ({ tools }) => {
      const situation = await tools.situation.call({});
      const draft = await tools.set_captain_orders.call({ ships: ["a-1"], orders: "Retain course; reassess after damage.",
        briefing: old, snapshotId: situation.snapshotId });
      assert.equal(draft.captainCompilation[0].status, "compiling");
      const args = { draftId: draft.draftId, snapshotId: situation.snapshotId };
      const waiting = await tools.validate_draft.call(args);
      assert.equal(waiting.valid, false);
      assert.equal(waiting.captainCompilation[0].status, "compiling");
      const notSealed = await tools.seal_draft.call({ ...args, validate: true });
      assert.equal(notSealed.sealed, false);
      assert.equal(submitted, undefined);
      await tools.set_captain_orders.call({ ...args, ships: ["a-1"], briefing: latest });
      ready = true;
      const checked = await tools.validate_draft.call(args);
      assert.equal(checked.valid, true);
      assert.equal(checked.captainCompilation[0].status, "compiled");
      await tools.seal_draft.call({ ...args, hash: checked.hash });
      assert.ok(submitted.groups[0].captain.compiled);
      return { metadata: { sessionId: "planning-compile-player" } };
    });
    assert.ok(compileCalls >= 3);
    assert.equal(submitted?.groups[0].captain.briefing, undefined);
    assert.equal(submitted?.groups[0].briefing, latest);
});
test("an explicit later captain briefing beats a previously staged text override", async t => {
  const C = require("../captain-model.js"), ship = reviewShip("a-1", { captain: { program: C.standingOrders() } });
  let submitted;
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: { own: [ship] },
    respond(url, options) { if (url.endsWith("/orders")) submitted = JSON.parse(options.body).command; } });
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const { draftId } = await tools.set_captain_orders.call({ ships: [ship.id], snapshotId, briefing: "Old brief." });
    await tools.draft_edit.call({ shipId: ship.id, draftId, snapshotId,
      patch: { captain: { ...C.standingOrders(), briefing: "Latest replacement." } } });
    assert.equal((await tools.seal_draft.call({ draftId, snapshotId, validate: true })).sealed, true);
  });
  const group = submitted?.groups[0];
  assert.ok(group, JSON.stringify(result.lastError));
  assert.equal(group.briefing, "Latest replacement.");
  assert.equal(group.captain.briefing, undefined);
});
test("failed read polls retry safely without escalating provider or uncertain-submission recovery", async t => {
    let attempts = 0;
    const f = await compactController(t, { observationOverrides: { submitted: true },
      respond: async () => { if (++attempts <= 3) throw new Error("read transport timeout"); } });
    const file = path.join(f.controller, "state.json"), initial = await readJSON(file);
    await atomicJSON(file, { ...initial, failures: 8 });
    const failed = await f.step(() => { throw new Error("waiting polls must not invoke provider"); });
    assert.equal(attempts, 3);
    assert.equal(failed.phase, "recovering");
    assert.equal(failed.lastError.readOnly, true);
    assert.equal(failed.failures, 8, "reads do not escalate the provider recovery exponent");
    assert.ok(failed.nextAttemptAt - failed.updatedAt <= 1000);
    const waiting = await f.step(() => { throw new Error("sealed player must wait"); });
    assert.equal(waiting.phase, "waiting");
    assert.equal(waiting.failures, 0);
});
test("full contact inspection follows the authenticated evidence path instead of returning routine excerpts", async t => {
    let inspected = 0;
    const f = await compactController(t, { observationOverrides: { observationFormat: "routine-v1" },
      respond: async (url, options) => {
        if (!url.endsWith("/inspect")) return;
        inspected++;
        const args = JSON.parse(options.body);
        assert.equal(args.kind, "contact"); assert.equal(args.facet, "full");
        assert.ok(args.snapshotId);
        return Response.json({ schemaVersion: 1, kind: "contact", facet: "full",
          data: [{ id: "track-0", lineage: [{ retained: "complete-receiver-provenance" }] }], next: null });
      } });
    await f.step(async ({ tools }) => {
      const result = await tools.inspect.call({ kind: "contact", id: "track-0", facet: "full" });
      assert.ok(JSON.stringify(result).includes("complete-receiver-provenance"));
      return { metadata: { sessionId: "retained-player" } };
    });
    assert.equal(inspected, 1);
});
test("an exhausted read tool reports its error without aborting the current model invocation", async t => {
    let unavailable = false;
    const f = await compactController(t, { allowSubmissions: true, respond: async (_url, options) => {
      if (unavailable && options.method === "GET") throw new Error("read unavailable");
    } });
    const result = await f.step(async ({ tools }) => {
      unavailable = true;
      await assert.rejects(tools.situation.call({}), error => {
        assert.equal(error.readOnly, true);
        assert.match(error.recovery, /Retry the same read/); return true;
      });
      assert.equal((await readJSON(path.join(f.controller, "state.json"))).toolFailure, undefined);
      unavailable = false;
      await tools.situation.call({});
      await tools.orders.call({ turn: 0, command: { duration: 60, groups: [], continue: ["a-1"] } });
      return { metadata: { sessionId: "retained-player" } };
    });
    assert.equal(result.phase, "waiting");
    assert.equal(result.sessionId, "retained-player");
    assert.equal(f.requests.filter(method => method === "POST").length, 1);
});
test("a forecast timeout remains a structured retryable MCP result with remaining budget in the same model turn", async t => {
  let timeouts = 0, unavailable = false;
  const f = await compactController(t, { allowSubmissions: true, respond(url) {
    if (unavailable && url.endsWith("/validate")) { timeouts++; throw new DOMException("Fixture request timeout", "TimeoutError"); }
  } });
  const result = await f.step(async ({ tools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
    const bridge = await require("../officer-acp.cjs").serveTools(tools, signal, 8);
    try {
      unavailable = true;
      const response = await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "validate_draft", arguments: { snapshotId, draftId: draft.draftId } } }) });
      const rpc = await response.json(), error = JSON.parse(rpc.result.content[0].text);
      assert.equal(rpc.result.isError, true); assert.equal(error.code, "PLAYER_TRANSPORT");
      assert.equal(error.readOnly, true); assert.equal(error.retryable, true);
      assert.equal(error.remainingToolCalls, 7); assert.equal(error.remainingNonCompletionCalls, 6);
      assert.match(error.recovery, /No order was issued/);
      assert.equal(signal.aborted, false);
      assert.equal((await readJSON(path.join(f.controller, "state.json"))).toolFailure, undefined);
      unavailable = false;
      await tools.validate_draft.call({ snapshotId, draftId: draft.draftId });
      await tools.seal_draft.call({ snapshotId, draftId: draft.draftId });
      return { metadata: { sessionId: "same-model-turn" } };
    } finally { await bridge.close(); }
  });
  assert.equal(timeouts, 3); assert.equal(result.phase, "waiting"); assert.equal(result.sessionId, "same-model-turn");
});
test("commander forecast preserves terminal commitment caveats through inspection", async t => {
  const P = require("../play-state.js");
  const obs = { time: 0, phase: "planning", side: "a", rules: { version: 21 }, bodies: [],
    own: [{ id: "a-1", alive: true, layer: 0, x: 0, y: 0, vx: 0, vy: 0,
      flight: { mode: "strike", contactId: "local", fuseMaxSigma: 3, fuseMaxAge: 10 }, systems: {},
      inventory: [{ id: "sensor", type: "sensor", hp: 35 }] }],
    contacts: [{ id: "local", ownerId: "a-1", kind: "track", layer: 0,
      x: 100, y: 0, vx: 0, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: 30, velocitySigma: 0 }] };
  const path = { id: "a-1", points: [] };
  const terminal = P.terminalReadiness(P.commander(obs), obs.own[0], {}, path);
  const f = await compactController(t, { respond(url) {
    if (url.endsWith("/preview")) return Response.json({ start: 0, end: 60,
      paths: [{ ...path, terminalReadiness: terminal }] });
  } });
  let checked = false;
  await f.step(async ({ tools }) => {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
    const preview = await tools.preview_draft.call({ snapshotId, draftId: draft.draftId, horizon: 60 });
    const history = await tools.inspect_preview.call({ previewId: preview.previewId, shipId: "a-1", facet: "history" });
    const compact = history.terminalReadiness;
    assert.equal(compact.flightSource, "standing");
    assert.equal(compact.assessment, "forecast");
    assert.equal(compact.evidence.predictiveGate, "withheld-if-unchanged");
    assert.equal(compact.evidence.fuseMaxAgeSeconds, 10);
    assert.equal(compact.rangingSupport.rows[0].moduleId, "sensor");
    assert.match(compact.physicalTriggers, /Once armed.*regardless/);
    const detail = history;
    assert.equal(detail.terminalReadiness.evidence.ageGate, "currently-within-limit");
    assert.match(detail.terminalReadiness.physicalTriggers, /regardless of contactId or fuseMaxSigma/);
    checked = true; return { metadata: { sessionId: "same-readiness-turn" } };
  });
  assert.equal(checked, true);
});
test("commander optional propulsion-loss facets forward finite selection and retain bounded lossless sample pages", async t => {
  let selection;
  const points = Array.from({ length: 75 }, (_, time) => ({ time, x: 20 + time, y: 0, vx: 1, vy: 0, layer: 0 }));
  const f = await compactController(t, { respond(url, options) {
    if (url.endsWith("/preview")) {
      selection = JSON.parse(options.body).propulsionLoss;
      return Response.json({ paths: [{ id: "a-1", points, propulsionLoss: {
        status: "assessed-through-horizon", lossAt: 0, through: 74, points, pointCount: 75,
        assumptions: "Conditional zero-thrust coast, not survival." } }] });
    }
  } });
  let checked = false;
  await f.step(async ({ tools }) => {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
    const preview = await tools.preview_draft.call({ snapshotId, draftId: draft.draftId, horizon: 74,
      propulsionLoss: { shipId: "a-1", legIndex: 1 } });
    assert.deepEqual(selection, { shipId: "a-1", legIndex: 1 });
    const history = await tools.inspect_preview.call({ previewId: preview.previewId, shipId: "a-1", facet: "history" });
    const summary = history.propulsionLoss;
    assert.equal(summary.points, undefined); assert.equal(summary.pointCount, 75);
    const detail = await tools.inspect_preview.call({ previewId: preview.previewId, shipId: "a-1" });
    assert.equal(detail.propulsionLoss.facet, "propulsion-loss");
    let args = { previewId: preview.previewId, shipId: "a-1", facet: "propulsion-loss" }, collected = [];
    do {
      const page = await tools.inspect_preview.call(args);
      assert.ok(page.points.length <= 24); assert.ok(Buffer.byteLength(JSON.stringify(page)) < 16384);
      assert.match(page.assumptions, /not survival/); collected.push(...page.points); args = page.next;
    } while (args);
    assert.deepEqual(collected, points);
    checked = true; return { metadata: { sessionId: "same-coast-preview-session" } };
  });
  assert.equal(checked, true);
  test("G23 commander payload emission pages retain every leg without inflating routine route reads", async t => {
    const rows = Array.from({ length: 16 }, (_, legIndex) => ({ legIndex, mode: "coast",
      from: { time: legIndex * 2 }, through: { time: legIndex * 2 + 2 }, drive: "cold-drive; zero thrust",
      thrustOnSeconds: 0, thrustOffSeconds: 2, ownBands: [{ band: "drive", activity: "cold-baseline" }],
      concealment: [] }));
    const f = await compactController(t, { respond(url) {
      if (url.endsWith("/preview")) return Response.json({ paths: [{ id: "a-1", points: [], payloadEmissions: {
        rows, total: rows.length, unreachedLegs: [], coldDriveSeconds: 32, thrustOnSeconds: 0,
        basis: "Own thrust and receiver evidence only." } }] });
    } });
    let checked = false;
    await f.step(async ({ tools }) => {
      const { snapshotId } = await tools.situation.call({});
      const draft = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
      const preview = await tools.preview_draft.call({ snapshotId, draftId: draft.draftId, horizon: 32 });
      assert.equal(preview.forecast, undefined);
      const route = await tools.inspect_preview.call({ previewId: preview.previewId, shipId: "a-1" });
      assert.equal(route.payloadEmissions, undefined);
      assert.equal(route.emissions.facet, "emissions");
      let args = { previewId: preview.previewId, shipId: "a-1", facet: "emissions" }, all = [];
      do {
        const page = await tools.inspect_preview.call(args);
        assert.ok(Buffer.byteLength(JSON.stringify(page)) < 16384);
        all.push(...page.rows); args = page.next;
      } while (args);
      assert.deepEqual(all, rows);
      checked = true; return { metadata: { sessionId: "same-emission-session" } };
    });
    assert.equal(checked, true);
  });
});
test("commander rescue facet keeps joint docking gates and bounded exact history pages", async t => {
  const samples = Array.from({ length: 75 }, (_, time) => ({ time, targetId: "a-pod",
    distance: 874 - time, relativeSpeed: 64, status: "rendezvous" }));
  const rows = [{ shipId: "a-1", targetId: "a-pod", closestApproach: {
    at: 74, distanceKm: 800, relativeSpeedKmS: 64, distanceGate: "not-met", speedGate: "not-met",
    limits: { distanceKm: 1, relativeSpeedKmS: .1 } },
    transfer: { status: "not-forecast" }, survival: { combatSurvival: "unknown" } }];
  const f = await compactController(t, { respond(url) {
    if (url.endsWith("/preview")) return Response.json({ start: 0, end: 75,
      rescueReadiness: rows, paths: [{ id: "a-1", points: [], dockingHistory: samples }] });
  } });
  let checked = false;
  await f.step(async ({ tools }) => {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
    const preview = await tools.preview_draft.call({ snapshotId, draftId: draft.draftId, horizon: 75 });
    const route = await tools.inspect_preview.call({ previewId: preview.previewId, shipId: "a-1" });
    assert.equal(route.dockingHistory, undefined); assert.equal(route.rescue.facet, "rescue");
    let args = { previewId: preview.previewId, shipId: "a-1", facet: "rescue" }, all = [];
    do {
      const page = await tools.inspect_preview.call(args);
      assert.ok(Buffer.byteLength(JSON.stringify(page)) < 16384);
      assert.equal(page.rows[0].transfer.status, "not-forecast");
      assert.equal(page.rows[0].survival.combatSurvival, "unknown");
      all.push(...page.samples); args = page.next;
    } while (args);
    assert.deepEqual(all, samples);
    checked = true; return { metadata: { sessionId: "same-rescue-preview-session" } };
  });
  assert.equal(checked, true);
});
test("rescue facet retains an emptied source's chain without inventing a source route, and exposes regroup rules", async t => {
  const row = { shipId: "a-1", targetId: "a-recipient", kind: "transfer",
    chain: { status: "conditional; not-survival", gates: { operationalAt: 0 }, risk: [] } };
  const f = await compactController(t, { respond(url) {
    if (url.endsWith("/preview")) return Response.json({ start: 0, end: 60,
      rescueReadiness: [row], paths: [{ id: "a-recipient", points: [] }] });
  } });
  await f.step(async ({ tools }) => {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
    const preview = await tools.preview_draft.call({ snapshotId, draftId: draft.draftId, horizon: 60 });
    const index = await tools.inspect_preview.call({ previewId: preview.previewId, facet: "rescue" });
    assert.deepEqual(index.ships, ["a-1"]);
    const detail = await tools.inspect_preview.call({ previewId: preview.previewId, facet: "rescue", shipId: "a-1" });
    assert.deepEqual(detail.rows, [row]); assert.deepEqual(detail.samples, []);
    await assert.rejects(tools.inspect_preview.call({ previewId: preview.previewId, shipId: "a-1" }),
      e => e.code === "INVALID_COMMAND");
    const rules = await tools.get_rules.call({ topic: "reconfigure" });
    assert.equal(rules.topic, "regroup"); assert.match(rules.text, /operational/);
    await assert.rejects(tools.inspect.call({ kind: "rules", id: "unknown-topic", facet: "full" }),
      e => /Valid topics:.*regroup, reconfigure/.test(e.message));
    return { metadata: { sessionId: "same-empty-source-preview-session" } };
  });
});
for (const edit of ["program", "hold"]) test(`stale preview after ${edit} stays correctable and seals in the same MCP invocation`, async t => {
  let writes = 0;
  const f = await compactController(t, { allowSubmissions: true, respond(url) {
    if (url.endsWith("/preview")) return Response.json({ paths: [{ id: "a-1", points: [] }] });
    if (url.endsWith("/orders")) writes++;
  } });
  const state = await f.step(async ({ tools, readTools }, { signal }) => {
    for (const tool of Object.values(tools)) assert.equal(typeof tool.mutating, "boolean");
    assert.equal(tools.orders.mutating, true, "orders is an atomic commit, not a read");
    const bridge = await require("../officer-acp.cjs").serveTools(tools, signal, 16, undefined, undefined, readTools);
    try {
      const call = async (name, args = {}) => {
        const rpc = await (await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        })).json();
        return { error: rpc.result.isError === true, ...JSON.parse(rpc.result.content[0].text) };
      };
      const { snapshotId } = await call("situation");
      const stage = (binding, action) => call("orders", { ...binding, stage: true, changes: [{ hulls: ["a-1"], actions: [action] }] });
      const draft = await stage({ snapshotId }, { action: "hold" });
      const args = { snapshotId, draftId: draft.draftId };
      const preview = await call("preview_draft", { ...args, horizon: 60 });
      assert.equal(preview.error, false);
      if (edit === "program") await call("open_program_editor", { snapshotId });
      const revised = edit === "program" ? await call("edit_program", { ...args, hulls: ["a-1"], program: { mode: "hold" } }) :
        await stage(args, { action: "hold", purpose: "Reserve until the next report." });
      assert.equal(revised.error, false);
      assert.equal(revised.draftId, draft.draftId);
      assert.equal(revised.revision, draft.revision + 1);
      const stale = await call("inspect_preview", { previewId: preview.previewId, shipId: "a-1" });
      assert.equal(stale.error, true);
      assert.equal(stale.code, "STALE_PREVIEW");
      assert.equal(stale.correctable, true);
      assert.equal(stale.readOnly, undefined, "a stale read needs revised arguments, not a retry of the same read");
      assert.match(stale.recovery, /Run preview_draft with the current draftId and snapshotId/);
      assert.ok(stale.remainingToolCalls > 0);
      assert.equal(signal.aborted, false);
      assert.equal((await readJSON(path.join(f.controller, "state.json"))).toolFailure, undefined);
      const accepted = await call("seal_draft", { ...args, validate: true });
      assert.equal(accepted.error, false);
      return { metadata: { sessionId: "same-stale-preview-session" } };
    } finally { await bridge.close(); }
  });
  assert.equal(state.phase, "waiting", JSON.stringify(state.lastError));
  assert.equal(state.toolFailure, undefined);
  assert.equal(state.metrics.decisions, 2);
  assert.equal(state.sessionId, "same-stale-preview-session");
  assert.equal(writes, 1);
});
test("pre-send draft and seal rejections preserve structured errors and permit a corrected seal", async t => {
  const f = await compactController(t, { allowSubmissions: true });
  const state = await f.step(async ({ tools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
    const args = { snapshotId, draftId: draft.draftId };
    for (const reject of [
      () => tools.draft_edit.call({ ...args, shipId: "unknown", patch: { flight: { mode: "coast" } } }),
      () => tools.set_captain_orders.call({ snapshotId, ships: ["unknown"], mode: "hold" }),
      () => tools.seal_draft.call({ ...args, hash: "old-review" }),
      () => tools.seal_draft.call(args),
    ]) await assert.rejects(reject(), error => {
      assert.equal(error.correctable, true);
      assert.ok(error.issues.length);
      assert.ok(error.recovery);
      assert.equal(signal.aborted, false);
      return true;
    });
    assert.equal((await readJSON(path.join(f.controller, "state.json"))).draft.revision, draft.revision);
    await tools.seal_draft.call({ ...args, validate: true });
    return {};
  });
  assert.equal(state.phase, "waiting", JSON.stringify(state.lastError));
  assert.equal(state.toolFailure, undefined);
});
for (const receiptFailure of ["transport", "http"]) test(`an uncertain seal with ${receiptFailure} receipt failure preserves toolFailure until reconciliation`, async t => {
  let submitted, writes = 0, receiptCalls = 0, receiptAvailable = false;
  const observationOverrides = {};
  const f = await compactController(t, { allowSubmissions: true, observationOverrides, respond(url, options) {
    if (url.endsWith("/orders")) {
      writes++; submitted = JSON.parse(options.body); throw new Error("Lost seal reply");
    }
    if (url.endsWith("/receipt")) {
      receiptCalls++;
      if (!receiptAvailable) {
        if (receiptFailure === "http") return Response.json({ message: "Receipt unavailable" }, { status: 503 });
        throw new Error("Receipt unavailable");
      }
      return Response.json({ accepted: true,
        hash: require("node:crypto").createHash("sha256").update(JSON.stringify(submitted)).digest("hex") });
    }
  } });
  const uncertain = await f.step(async ({ tools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
    await assert.rejects(tools.seal_draft.call({ snapshotId, draftId: draft.draftId, validate: true }), error => {
      assert.equal(error.code, receiptFailure === "http" ? "PLAYER_HTTP" : "PLAYER_TRANSPORT");
      assert.equal(error.acceptance, "unknown");
      assert.notEqual(error.correctable, true);
      assert.equal(error.readOnly, false);
      return true;
    });
    assert.equal(signal.aborted, true);
    const saved = await readJSON(path.join(f.controller, "state.json"));
    assert.equal(saved.toolFailure.code, receiptFailure === "http" ? "PLAYER_HTTP" : "PLAYER_TRANSPORT");
    assert.equal(saved.toolFailure.acceptance, "unknown");
    assert.deepEqual(saved.pending.body, submitted);
    return { metadata: { sessionId: "same-uncertain-seal-session" } };
  });
  assert.equal(uncertain.phase, "recovering");
  assert.equal(uncertain.toolFailure.code, receiptFailure === "http" ? "PLAYER_HTTP" : "PLAYER_TRANSPORT");
  assert.equal(writes, 1);
  assert.equal(receiptCalls, 3, "only read-only receipts retry within their original bound");
  receiptAvailable = true;
  observationOverrides.submitted = true;
  const recovered = await f.step(() => { assert.fail("a reconciled sealed boundary waits without a new model invocation"); });
  assert.equal(recovered.phase, "waiting");
  assert.equal(recovered.pending, null);
  assert.equal(recovered.lastReceipt.reconciled, true);
  assert.equal(recovered.toolFailure, undefined);
  assert.equal(writes, 1, "an accepted receipt never resends the seal");
});
test("seal preflight validation rejection is correctable even inside a mutating tool", async t => {
  let valid = false, writes = 0;
  const f = await compactController(t, { allowSubmissions: true, respond(url) {
    if (url.endsWith("/validate") && !valid) return Response.json({ code: "INVALID_COMMAND",
      message: "Fixture invalid flight", issues: [{ code: "FLIGHT", path: "flight", recovery: "Correct flight." }] }, { status: 400 });
    if (url.endsWith("/orders")) writes++;
  } });
  const state = await f.step(async ({ tools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
    const args = { snapshotId, draftId: draft.draftId, validate: true };
    await assert.rejects(tools.seal_draft.call(args), error => {
      assert.equal(error.correctable, true);
      assert.equal(error.issues[0].code, "FLIGHT");
      assert.equal(signal.aborted, false);
      return true;
    });
    assert.equal(writes, 0);
    valid = true;
    await tools.seal_draft.call(args);
    return {};
  });
  assert.equal(state.phase, "waiting", JSON.stringify(state.lastError));
  assert.equal(state.toolFailure, undefined);
  assert.equal(writes, 1);
});
test("an authority rejection from a non-mutating situation still blocks the controller", async t => {
  let forbidden = false;
  const f = await compactController(t, { respond() {
    if (forbidden) return Response.json({ code: "FORBIDDEN", message: "Fixture authority rejection" }, { status: 403 });
  } });
  const state = await f.step(async ({ tools }, { signal }) => {
    forbidden = true;
    await assert.rejects(tools.situation.call({}), error => {
      assert.equal(error.hostFailure, true);
      assert.notEqual(error.correctable, true);
      assert.equal(error.httpStatus, 403);
      return true;
    });
    assert.equal(signal.aborted, true);
    return {};
  });
  assert.equal(state.phase, "blocked");
  assert.equal(state.toolFailure.code, "PLAYER_CONFIGURATION");
  assert.equal(state.toolFailure.httpStatus, 403);
});
test("a non-mutating preview publication storage failure still blocks the controller", async t => {
  const f = await compactController(t, { allowSubmissions: true, respond(url) {
    if (url.endsWith("/preview")) return Response.json({ paths: [] });
  } });
  const nativeFS = require("node:fs"), rename = nativeFS.renameSync;
  t.mock.method(nativeFS, "renameSync", (from, to) => {
    if (to === path.join(f.controller, "preview.json"))
      throw Object.assign(new Error("Fixture storage failure"), { code: "ENOSPC", syscall: "rename" });
    return rename(from, to);
  });
  const state = await f.step(async ({ tools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
    await assert.rejects(tools.preview_draft.call({ snapshotId, draftId: draft.draftId, horizon: 60 }),
      { code: "ENOSPC", hostFailure: true });
    assert.equal(signal.aborted, true);
    return {};
  });
  assert.equal(state.phase, "blocked");
  assert.equal(state.toolFailure.code, "ENOSPC");
  assert.equal(state.pending, null);
});
test("a lost mutation reply returns the matching own receipt without aborting or resending", async t => {
  let submitted, writes = 0;
  const f = await compactController(t, { respond(url, options) {
    if (url.endsWith("/orders")) { writes++; submitted = JSON.parse(options.body); throw new Error("Lost accepted response"); }
    if (url.endsWith("/receipt")) return Response.json({ accepted: true,
      hash: require("node:crypto").createHash("sha256").update(JSON.stringify(submitted)).digest("hex") });
  } });
  const state = await f.step(async ({ tools }, { signal }) => {
    const result = await tools.orders.call({ turn: 0, command: { groups: [] } });
    assert.equal(result.submission.acceptance, "accepted"); assert.equal(result.submission.reconciled, true);
    assert.equal(result.acceptedReceipt.accepted, true); assert.equal(result.submission.receipt, undefined);
    assert.equal(signal.aborted, false);
    return {};
  });
  assert.equal(state.phase, "waiting"); assert.equal(state.pending, null); assert.equal(writes, 1);
});
test("mission and private notebook live only in session-start context, also available to a fresh reconnect", async t => {
  const mission = "MISSION_CONTEXT_SENT_ONCE", notebook = "MY_PRIVATE_EARLIER_GAME_LESSONS";
  const f = await compactController(t, { settings: { briefing: mission, notebook, campaign: true } });
  for (const epoch of [0, 1]) {
    f.setEpoch(epoch);
    await f.step(async ({ publicBriefing, prompt }) => {
      assert.equal(publicBriefing.split(mission).length, 2);
      assert.equal(publicBriefing.split(notebook).length, 2);
      assert.match(publicBriefing, /written by you; advice to yourself, not orders/);
      assert.match(publicBriefing, /verify against current rules/);
      assert.ok(!prompt.includes(mission));
      assert.ok(!prompt.includes(notebook));
      return { metadata: { sessionId: "same-player" } };
    });
  }
  const saved = await readJSON(path.join(f.controller, "state.json"));
  assert.equal(saved.notebook, notebook);
  assert.equal(saved.campaign, true);
  await control(f.controller, { playDeadline: new Date(Date.now() - 1).toISOString(),
    debriefDeadline: new Date(Date.now() + 300000).toISOString() });
  let callbackError;
  const result = await f.step(async ({ tools, prompt, publicBriefing }) => {
    try {
    assert.ok(prompt.includes(notebook)); assert.ok(prompt.includes(f.player.matchId));
    assert.ok(!prompt.includes(mission)); assert.ok(!publicBriefing.includes(mission));
    const request = await tools.debrief_request.call({});
    const native = tools.submit_debrief.inputSchema;
    const input = native.properties.reflection.$ref ?
      native.$defs[native.properties.reflection.$ref.slice(8)] : native.properties.reflection;
    assert.ok(!input.required.includes("notebook")); assert.equal(input.properties.notebook.maxLength, 8000);
    assert.ok(tools.submit_debrief.inputSchema.anyOf.some(branch => branch.required?.includes("notebookEdit")));
    assert.equal(request.submission.notebook.maxLength, 8000);
    assert.equal(request.submission.notebook.current, notebook.length);
    assert.equal(request.submission.requiredShape, undefined, "The native schema supplies the shape once.");
    assert.match(tools.submit_debrief.description, /8000/);
    const improvements = input.properties.improvements.$ref ?
      tools.submit_debrief.inputSchema.$defs[input.properties.improvements.$ref.split("/").at(-1)] : input.properties.improvements;
    assert.equal(improvements.minItems, 3);
    assert.equal(improvements.maxItems, 3);
    const reflection = structuredClone((await readJSON(path.join(f.controller, "debrief.json"))).request.schema);
    for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
      reflection[key] = [{ claim: "Unknown", confidence: "unknown", evidence: "Injected own context",
        ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
    reflection.notebook = `Game ${f.player.matchId}: revised own lesson. Confidence low; interpretation, not a verified mechanic.`;
    for (const args of [reflection, { ...reflection, reflection }, { reflection: null }])
      await assert.rejects(tools.submit_debrief.call(args), error => {
        assert.equal(error.code, "DEBRIEF_INVALID");
        assert.ok(error.issues.some(issue => issue.path.startsWith("input.")));
        assert.match(error.recovery, /debrief_request.*submit_debrief/);
        return true;
      });
    await assert.rejects(tools.submit_debrief.call({ reflection: { ...reflection, notebook: "x".repeat(8123) } }), error => {
      const wire = require("../officer-context.cjs").toolError(error);
      assert.match(wire.message, /8123.*8000/);
      assert.equal(wire.issues[0].actual, 8123);
      assert.equal(wire.issues[0].max, 8000);
      assert.equal(wire.issues[0].current, notebook.length);
      assert.equal(wire.issues[0].remaining, 8000 - notebook.length);
      return true;
    });
    await assert.rejects(tools.submit_debrief.call({ reflection: { ...reflection, notebook: undefined },
      notebookEdit: { append: "\nOwn authored lesson." } }), /not both/);
    const { notebook: _notebook, ...withoutNotebook } = reflection;
    await assert.rejects(tools.submit_debrief.call({ reflection: withoutNotebook,
      notebookEdit: { replace: { find: "missing-section", text: "replacement" } } }), /exactly one section/);
    await assert.rejects(tools.submit_debrief.call({ reflection: withoutNotebook,
      notebookEdit: { append: "x".repeat(8000) } }), error => {
      assert.equal(error.issues[0].actual, notebook.length + 8000);
      assert.equal(error.issues[0].current, notebook.length);
      return true;
    });
    const args = { reflection: withoutNotebook, notebookEdit: { append: "\nOwn authored lesson." } };
    require("../play-commands.js").validate(args, tools.submit_debrief.inputSchema);
    await tools.submit_debrief.call(args);
    const completed = await readJSON(path.join(f.controller, "debrief.json.complete.json"));
    assert.equal(completed.reflection.notebook, notebook + "\nOwn authored lesson.");
    return { metadata: { sessionId: "same-player" } };
    } catch (error) { callbackError = error; throw error; }
  });
  if (callbackError) throw callbackError;
  assert.equal(result.phase, "complete", JSON.stringify(result.lastError));
});
test("empty notebooks add no gameplay context; oversized notebooks are rejected", async t => {
  const f = await compactController(t);
  await f.step(async ({ publicBriefing }) => {
    assert.doesNotMatch(publicBriefing, /own notebook from earlier games|Additional mission/);
    return {};
  });
  test("G20 authored notebook section replacement preserves other source lessons and writes the complete reflection", async t => {
    const notebook = "SOURCE A: earlier lesson.\nSOURCE B: retain this lesson.";
    const f = await compactController(t, { settings: { notebook, campaign: true },
      observationOverrides: { phase: "complete", outcome: { winner: "a", reason: "time-limit" } } });
    let callbackError;
    const state = await f.step(async ({ tools }) => { try {
      const request = await tools.debrief_request.call({}),
        reflection = structuredClone((await readJSON(path.join(f.controller, "debrief.json"))).request.schema);
      delete reflection.notebook;
      for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
        reflection[key] = [{ claim: "Unknown", confidence: "unknown", evidence: "Fixture own context",
          ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
      const args = { reflection, notebookEdit: { replace: { find: "SOURCE A: earlier lesson.",
        text: "SOURCE A: revised interpretation, low confidence." } } };
      require("../play-commands.js").validate(args, tools.submit_debrief.inputSchema);
      await tools.submit_debrief.call(args);
      return {};
    } catch (error) { callbackError = error; throw error; } });
    if (callbackError) throw callbackError;
    assert.equal(state.phase, "complete");
    const proof = await readJSON(path.join(f.controller, "debrief.json.complete.json"));
    assert.equal(proof.reflection.notebook, "SOURCE A: revised interpretation, low confidence.\nSOURCE B: retain this lesson.");
    assert.equal((await readJSON(path.join(f.controller, "state.json"))).notebook, notebook);
  });
  await assert.rejects(compactController(t, { settings: { notebook: "x".repeat(8001) } }), { code: "PLAYER_CONFIGURATION" });
});
test("persistent commander drafts and seals the public standard default, not a fixed 600-second window", async t => {
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: {
    decisionCadence: "standard",
    commandLimits: { minDuration: 60, defaultDuration: 900, maxDuration: 3600 },
  } });
  const state = await f.step(async ({ tools }) => {
    assert.equal(tools.orders.inputSchema.properties.continueWindows, undefined);
    await assert.rejects(tools.orders.call({ snapshotId: "unused", stage: true,
      changes: [{ actions: [{ action: "rollout", duration: 900, continueWindows: 1 }] }] }),
      error => error.issues.some(i => i.path === "input.changes[0].actions[0].continueWindows"));
    const view = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId: view.snapshotId, continue: ["a-1"] });
    assert.equal(draft.rollout.continueWindows, undefined);
    const exact = await tools.read_draft.call({ draftId: draft.draftId, facet: "input" });
    assert.equal(exact.input.command.duration, 900);
    await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
    return { metadata: { sessionId: "standard-tactical-context" } };
  });
  assert.equal(state.metrics.decisions, 2);
});
test("MCP deployment to planning refreshes definitions and capabilities without resetting the invocation budget", async t => {
    const S = require("../system-model.js"), { serveTools } = require("../officer-acp.cjs");
    const world = S.create(1573, 12);
    let matchId;
    const observe = () => ({ ...S.observe(world, "a"), matchId, buildId: "view-test" });
    const f = await compactController(t, { observationOverrides: S.observe(world, "a"), respond(url, options) {
      if (url.endsWith("/validate")) return Response.json({ valid: true });
      if (url.endsWith("/deploy")) {
        S.deploy(world, "a", JSON.parse(options.body).plan);
        S.deploy(world, "b", S.observe(world, "b").plan);
      }
      return Response.json(observe());
    } });
    matchId = f.player.matchId;
    const state = await f.step(async ({ tools, readTools }) => {
      const bridge = await serveTools(tools, AbortSignal.timeout(10000), 32, undefined, undefined, readTools);
      let reader;
      try {
        const rpc = async (method, params) => (await (await fetch(bridge.config.url, {
          method: "POST", headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        })).json()).result;
        const call = async (name, args = {}) => {
          const reply = await rpc("tools/call", { name, arguments: args });
          assert.equal(!!reply.isError, false, JSON.stringify(reply));
          return JSON.parse(reply.content[0].text);
        };
        const adapted = Object.fromEntries(Object.keys(tools).map(name => [name, { call: args => call(name, args) }]));
        assert.ok((await rpc("tools/list")).tools.find(t => t.name === "assemble").inputSchema.properties.plan);
        const subscription = await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 17, method: "subscriptions/listen" }) });
        reader = subscription.body.getReader();
        assert.match(Buffer.from((await reader.read()).value).toString(), /subscriptions\/acknowledged/);
        await strategy(adapted);
        const draft = await call("assemble", { snapshotId: (await call("situation")).snapshotId, action: "use-current" });
        await call("validate_draft", { draftId: draft.draftId, snapshotId: draft.snapshotId });
        await fleetFit(adapted, draft);
        await call("seal_draft", { draftId: draft.draftId, snapshotId: draft.snapshotId });
        assert.match(Buffer.from((await reader.read()).value).toString(), /tools\/list_changed/);
        assert.equal(bridge.calls.length, 9, "Live refresh retains call history, including the two explicit strategy-status reads.");
        const listed = (await rpc("tools/list")).tools, edit = listed.find(t => t.name === "orders");
        for (const field of ["changes", "continue", "hold", "stage"]) assert.ok(edit.inputSchema.properties[field], field);
        assert.equal(edit.inputSchema.additionalProperties, false);
        assert.equal(edit.inputSchema.properties.plan, undefined);
        assert.ok(!listed.some(t => ["assemble", "describe", "edit_program"].includes(t.name)));
        assert.ok(!listed.some(t => t.name === "deployment_strategy"));
        const receipt = await call("report_game_defect", { summary: "Fixture planning boundary defect",
          observed: "Own turn-zero planning evidence is contradictory.", expected: "Consistent delivered observations." });
        assert.equal(receipt.status, "unfinished");
      } finally { await reader?.cancel(); await bridge.close(); }
      return { metadata: { sessionId: "retained-acp" } };
    });
    assert.equal(state.terminalReason, "defect_reported", JSON.stringify(state.lastError));
    assert.equal(state.sessionId, "retained-acp");
  });
test("post-commit defect rejection names its sealed boundary and feasible next-invocation recovery", async t => {
    const f = await compactController(t, { allowSubmissions: true });
    await f.step(async ({ tools }) => {
      await tools.orders.call({ turn: 0, command: { continue: ["a-1"] } });
      await assert.rejects(tools.report_game_defect.call({ summary: "Fixture", observed: "Fixture", expected: "Fixture" }), error => {
        assert.equal(error.issues[0].code, "DEFECT_BOUNDARY");
        assert.equal(error.issues[0].submitted, true);
        assert.match(error.recovery, /Return control.*next invocation.*next unsealed boundary/);
        return true;
      });
      return {};
    });
    assert.equal(await readJSON(path.join(f.controller, "defect-report.json"), true), null);
  });
test("409 rejection reaches the commander intact after a negative receipt without retrying the mutation", async t => {
      const actions = [], problem = { code: "STALE_TURN", error: "Stale turn: use turn 3.", fields: { turn: 3 } };
      const f = await compactController(t, { respond(url, options) {
        if (options.method !== "POST") return;
        const action = url.split("/").at(-1); actions.push(action);
        if (action === "orders") return Response.json(problem, { status: 409 });
        if (action === "receipt") return Response.json({ accepted: false });
      } });
      await f.step(async ({ tools }) => {
        await assert.rejects(tools.orders.call({ turn: 0, command: { groups: [] } }), error => {
          assert.equal(error.code, "INVALID_COMMAND"); assert.equal(error.message, problem.error);
          assert.deepEqual(error.serverError, { code: problem.code, message: problem.error, fields: problem.fields });
          assert.match(error.recovery, /receipt.*not accepted.*Read situation/);
          assert.deepEqual(require("../officer-context.cjs").toolError(error).serverError, error.serverError);
          return true;
        });
        const recovered = await tools.recovery_status.call({});
        assert.equal(recovered.rejected.serverError.code, "STALE_TURN");
        assert.equal((await tools.situation.call({})).phase, "planning");
        return {};
      });
      assert.deepEqual(actions, ["orders", "receipt"]);
      const stored = await readJSON(path.join(f.controller, "state.json"));
      assert.equal(stored.pending, null); assert.equal(stored.toolFailure, undefined);
    });
test("planning carries the draft lifecycle into whole-decision review and acceptance closes additions", async t => {
  const f = await compactController(t, { allowSubmissions: true });
  await f.step(async ({ tools, prompt }) => {
        const briefing = JSON.parse(prompt.split("\n")[0]);
        assert.equal(briefing.decisionBrief.commitment.status, "unsealed");
        assert.equal(briefing.decisionBrief.commitment.atomicCommit.tool, "orders");
        assert.match(prompt, /revise or explicitly retain this whole-fleet decision/);
        assert.match(tools.validate_draft.description, /Read-only whole-decision review.*Installs nothing/);
        assert.match(tools.validate_draft.description, /read_draft\(\{draftId,facet:"validation"\}\)/);
        assert.doesNotMatch(tools.validate_draft.description, /detail:true retains full diagnostics/);
        const draft = await tools.draft_edit.call({ snapshotId: briefing.snapshotId, continue: ["a-1"] });
        const validated = await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId, detail: true });
        assert.equal(validated.valid, true); assert.equal(validated.commitOccurred, false);
        assert.equal(validated.review.sealReview.commandValidity, "valid-command-not-safe");
        assert.equal(validated.review.sealReview.commitment, "not-sealed");
        assert.equal(validated.review.sealReview.coverage.unaddressed, 0);
        const detailed = await tools.read_draft.call(validated.review.details.arguments);
        assert.equal(detailed.review.ships[0].change, "continued");
        assert.equal(detailed.review.ships[0].untouchedCoasting, true);
        const accepted = await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
        assert.equal(accepted.decisionBrief.sealReview.commitment, "sealed");
        assert.match(accepted.decisionLifecycle, /Accepted whole decision.*no further additions/);
        await assert.rejects(tools.orders.call({ turn: 0, command: { groups: [] } }), e => {
          assert.match(e.message, /already submitted.*sealed the whole decision/);
          assert.match(e.recovery, /next unsealed boundary.*do not retry/); return true;
        });
        return {};
  });
  assert.equal(f.requests.filter(method => method === "POST").length, 2, "Only read-only validation and one explicit commit.");
});
test("commander situation and validate_draft distinguish idle continue and let deliberate hold clear its advisory warning", async t => {
  let validations = 0, reachedEnd = false, callbackError;
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: {
    own: [{ id: "a-1", alive: true, layer: 2, flight: { mode: "coast", startedAt: 0 },
      inventory: [{ id: "s", type: "sensor", hp: 10 }, { id: "c", type: "capture", hp: 10 }],
      systems: { sensor: { mode: "auto" } } }],
  }, respond(url) {
    if (url.endsWith("/validate") && validations++ === 0)
      return Response.json({ code: "INVALID_COMMAND", error: "Another draft field needs correction.",
        issues: [{ code: "COMMAND_SHAPE", path: "duration", message: "Invalid duration." }] }, { status: 400 });
  } });
  const result = await f.step(async ({ tools }) => { try {
    const s = await tools.situation.call({});
    let draft = await tools.draft_edit.call({ snapshotId: s.snapshotId, continue: ["a-1"] });
    const situation = await tools.situation.call({});
    assert.equal(situation.orderCoverage.idleContinuedCount, 1);
    assert.equal(situation.ownHulls.rows[0][situation.ownHulls.columns.indexOf("task")], "idle-no-task");
    const detailedIdle = require("../agent-surface-format.cjs").expand(await tools.inspect.call({ kind: "modules", id: "a-1", facet: "full" }));
    assert.equal(detailedIdle.data.filter(m => ["capture", "sensor"].includes(m.type)).length, 2);
    await assert.rejects(tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId }),
      error => error.issues[0].code === "COMMAND_SHAPE" && error.warnings[0].code === "IDLE_CONTINUE");
    let validation = await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
    assert.equal(validation.valid, true);
    assert.deepEqual(validation.warnings[0].shipIds, ["a-1"]);
    assert.equal(validation.warnings[0].code, "IDLE_CONTINUE");
    assert.equal(validation.warnings[0].blocking, false);
    assert.match(validation.warnings[0].recovery, /formation.*escort.*intercept.*orbit.*sensor/);
    const { tool, ...hold } = validation.warnings[0].correctiveCall;
    assert.equal(tool, "draft_edit");
    draft = await tools.draft_edit.call(hold);
    validation = await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
    assert.deepEqual(validation.warnings, []);
    assert.deepEqual(validation.hulls, { held: ["a-1"] });
    assert.equal((await tools.situation.call({})).orderCoverage.idleContinuedCount, 0);
    assert.deepEqual((await tools.read_draft.call({ shipId: "a-1", facet: "input" })).held, true);
    let ruleArgs = { topic: "orders" }, ruleText = "";
    do { const page = await tools.get_rules.call(ruleArgs); ruleText += page.text || ""; ruleArgs = page.next?.arguments; } while (ruleArgs);
    assert.match(ruleText, /IDLE_CONTINUE.*hold/);
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
    reachedEnd = true;
    return {};
  } catch (error) { callbackError = error; throw error; }
  });
  if (callbackError) throw callbackError;
  assert.ok(reachedEnd, JSON.stringify(result.lastError));
});
test("draft identity is stable across edits while revisions gate validation and sealing", async t => {
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: {
    own: [{ id: "a-1", alive: true, layer: 2, flight: { mode: "coast", startedAt: 0 }, inventory: [], systems: {} },
      { id: "a-2", alive: true, layer: 2, flight: { mode: "coast", startedAt: 0 }, inventory: [], systems: {} }],
  } });
  await f.step(async ({ tools }) => {
    const s = await tools.situation.call({});
    const first = await tools.draft_edit.call({ snapshotId: s.snapshotId, hold: ["a-1"] });
    assert.equal(first.commitment.status, "staged-not-installed");
    assert.equal(first.commitment.preview.status, "absent");
    assert.deepEqual(first.commitment.deliberateReserves, ["a-1"]);
    const [second, third] = await Promise.all([
      tools.draft_edit.call({ snapshotId: s.snapshotId, draftId: first.draftId, continue: ["a-2"] }),
      tools.draft_edit.call({ snapshotId: s.snapshotId, draftId: first.draftId, hold: ["a-2"] })]);
    assert.equal(second.draftId, first.draftId); assert.equal(third.draftId, first.draftId);
    assert.deepEqual([first.revision, second.revision, third.revision], [1, 2, 3]);
    assert.deepEqual(third.hold, ["a-1", "a-2"], "Concurrent edits compose in call order instead of losing one.");
    const { tool: validationTool, ...validationArgs } = third.commitment.next;
    const validated = await tools[validationTool].call(validationArgs);
    assert.equal(validated.valid, true); assert.equal(validated.revision, 3);
    assert.equal(validated.commitment.validation.status, "passed");
    assert.equal(validated.commitment.validation.latest.revision, validated.revision);
    assert.equal(validated.commitment.hash, validated.hash);
    assert.equal(validated.commitment.next.tool, "seal_draft");
    const edited = await tools.draft_edit.call({ snapshotId: s.snapshotId, draftId: first.draftId, continue: ["a-2"] });
    assert.equal(edited.commitment.validation.status, "required");
    assert.equal(edited.commitment.validation.latest.hash, validated.hash);
    assert.equal(edited.commitment.validation.stale, true);
    assert.deepEqual(edited.commitment.retainStanding, ["a-2"]);
    await assert.rejects(tools.seal_draft.call({ draftId: first.draftId, snapshotId: s.snapshotId }),
      error => error.issues[0].code === "DRAFT_NOT_VALIDATED" && /validate_draft/.test(error.recovery));
    const again = await tools.validate_draft.call({ draftId: first.draftId, snapshotId: s.snapshotId });
    await assert.rejects(tools.seal_draft.call({ draftId: first.draftId, snapshotId: s.snapshotId, hash: validated.hash }),
      error => error.issues[0].code === "DRAFT_CHANGED" && error.issues[0].current.revision === 4);
    await assert.rejects(tools.draft_edit.call({ snapshotId: s.snapshotId, draftId: "older", hold: ["a-2"] }),
      error => error.issues[0].code === "DRAFT_MISMATCH" && error.issues[0].recovery.includes(first.draftId));
    assert.equal((await tools.draft_edit.call({ snapshotId: s.snapshotId, reset: true, hold: ["a-1", "a-2"] })).revision, 1);
    assert.notEqual((await tools.read_draft.call({})).draftId, first.draftId, "reset:true starts a new draft lineage.");
    assert.equal(edited.revision, 4); assert.equal(again.hash, edited.hash);
    return {};
  });
});
test("G15 regression: DRAFT_NOT_VALIDATED names the invalidating edit and seal_draft validate:true seals only a valid draft", async t => {
  let accept = false, orders = 0, reached = false;
  const f = await compactController(t, { allowSubmissions: true, respond: async (url, options) => {
    if (options.method !== "POST") return;
    if (url.endsWith("/validate")) return Response.json(accept ? { valid: true } :
      { valid: false, issues: [{ code: "PREDICTED_GOAL_TIMEOUT", shipId: "a-1", message: "Goal not reached." }] });
    if (url.endsWith("/orders")) orders++;
  } });
  let failure;
  await f.step(async ({ tools }) => { try {
    const s = await tools.situation.call({});
    const draft = await tools.set_captain_orders.call({ snapshotId: s.snapshotId, ships: ["a-1"], orders: "Hold and report." });
    const ids = { draftId: draft.draftId, snapshotId: draft.snapshotId };
    await assert.rejects(tools.seal_draft.call(ids), error => {
      assert.equal(error.issues[0].code, "DRAFT_NOT_VALIDATED");
      assert.match(error.message, /edit_program \(captain\) on a-1 created revision 1/);
      assert.deepEqual(error.lastEdit, { revision: 1, tool: "edit_program", fields: ["captain"], shipIds: ["a-1"] });
      assert.ok(error.recovery.includes(`seal_draft(${JSON.stringify({ ...ids, validate: true })})`), error.recovery);
      assert.ok(error.recovery.includes(`validate_draft(${JSON.stringify(ids)})`));
      return true;
    });
    test("G9 validation separates authored flight replacement information from actionable evidence warnings", async t => {
      const f = await compactController(t, { allowSubmissions: true, respond: async (url, options) => {
        if (options.method === "POST" && url.endsWith("/validate")) return Response.json({ valid: true,
          warnings: [{ code: "STALE_FIRE_EVIDENCE", shipId: "a-1", message: "Delivered evidence is old.", recovery: "Refresh sensing." }] });
      } });
      let reached = false;
      await f.step(async ({ tools }) => {
        const current = await tools.situation.call({});
        const draft = await tools.draft_edit.call({ snapshotId: current.snapshotId, shipId: "a-1", patch: { flight: { mode: "coast" } } });
        const review = await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: current.snapshotId });
        assert.equal(review.byCode.find(r => r.code === "FLIGHT_PROGRAM_REPLACED").severity, "information");
        assert.equal(review.byCode.find(r => r.code === "STALE_FIRE_EVIDENCE").severity, "warning");
        assert.equal(review.warnings.some(r => r.code === "FLIGHT_PROGRAM_REPLACED"), false);
        assert.ok(review.warnings.some(r => r.code === "STALE_FIRE_EVIDENCE"));
        const full = await tools.read_draft.call({ draftId: draft.draftId, facet: "validation" });
        assert.equal(full.review.ships[0].information[0].authored, true);
        reached = true; return {};
      });
      assert.equal(reached, true);
    });
    const refused = await tools.seal_draft.call({ ...ids, validate: true });
    assert.equal(refused.valid, false); assert.equal(refused.sealed, false); assert.equal(refused.commitOccurred, false);
    assert.deepEqual(refused.byCode.filter(r => r.severity === "blocker"),
      [{ severity: "blocker", code: "PREDICTED_GOAL_TIMEOUT", count: 1, shipIds: ["a-1"] }]);
    assert.ok(refused.byCode.some(r => r.code === "NO_PREPARED_REFLEXES"));
    assert.deepEqual(refused.reflexGaps.groups[0].correctiveCall, { tool: "orders", arguments: {
      ...ids, stage: true, changes: [{ hulls: ["a-1"], actions: [{ action: "captain", program: { presets: ["evade-on-fire"] } }] }],
    } });
    assert.equal(orders, 0, "an invalid draft is never sealed");
    await assert.rejects(tools.seal_draft.call(ids), error => /failed its latest validation/.test(error.message) &&
      /read_draft/.test(error.recovery));
    await assert.rejects(tools.draft_edit.call({ ...ids, hold: ["a-1"] }), error => error.issues[0].code === "ACKNOWLEDGEMENT_REPLACES_PATCH");
    const edited = await tools.draft_edit.call({ ...ids, hold: ["a-1"], replaceStaged: true });
    assert.deepEqual(edited.edits, [], "replaceStaged:true explicitly discards the staged captain patch");
    await assert.rejects(tools.seal_draft.call(ids), error => /orders \(hold,replaceStaged\) on a-1 created revision 2/.test(error.message));
    accept = true;
    const sealed = await tools.seal_draft.call({ ...ids, validate: true, hash: edited.hash });
    assert.match(sealed.decisionLifecycle, /^Accepted whole decision/); assert.equal(orders, 1);
    reached = true;
    return {};
  } catch (error) { failure = error; return {}; } });
  if (failure) throw failure;
  assert.ok(reached, "every in-step assertion ran");
});
test("G43 regression: continue over staged captain orders is refused with diagnostics; compacted results lead with blockers", async t => {
  const dart = i => ({ id: `a-${i}`, alive: true, layer: 2, x: i * 50, y: 0, vx: 1, vy: 0, flight: { mode: "coast" }, systems: {},
    inventory: [...[1, 2, 3].map(d => ({ id: `a-${i}-drive-${d}`, type: "drive", hp: 10, maxHp: 10 })),
      { id: `a-${i}-warhead`, type: "warhead", hp: 10, maxHp: 10 }] });
  const own = Array.from({ length: 23 }, (_, i) => dart(i + 1)), darts = own.slice(0, 16).map(s => s.id), rest = own.slice(16).map(s => s.id);
  const sealed = [];
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: { own, events: [] }, respond: async (url, options) => {
    if (options.method === "POST" && url.endsWith("/orders")) sealed.push(JSON.parse(options.body));
  } });
  const { ResultStore } = require("../officer-context.cjs");
  let failure, reached = false;
  await f.step(async ({ tools }) => { try {
    const s = await tools.situation.call({});
    const draft = await tools.set_captain_orders.call({ snapshotId: s.snapshotId, ships: darts, preset: "evade-on-fire" });
    assert.equal(draft.valid, false); assert.match(draft.validation, /^required: .*not a failure/);
    const page = new ResultStore().publish(draft, 4096, tools.orders.summary(draft));
    assert.equal(page.compacted, true, "the fixture reproduces G43's compacted result");
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096, "first page stays within 4096 bytes");
    assert.equal(page.valid, false); assert.match(page.validation, /not a failure/);
    assert.deepEqual(page.unaddressed.shipIds, rest);
    assert.deepEqual(page.unaddressed.correctiveCall.arguments.changes[0].hulls, rest);
    assert.equal(page.captain.applied, 16); assert.equal(page.staged.hulls, 16); assert.ok(page.staged.fields.includes("captain"));
    const ids = { snapshotId: draft.snapshotId, draftId: draft.draftId };
    // A failed detail:true validation compacts with every blocking code, its hulls, path and recovery on page one.
    const failed = { ...ids, revision: 3, hash: "h", valid: false, commitOccurred: false, review: { ships: own.map(s => ({ shipId: s.id, padding: "x".repeat(900) })) },
      issues: own.map(s => ({ code: "SHIP_UNADDRESSED", shipId: s.id, path: "command.continue", message: "No order.", recovery: `Patch ${s.id} or continue it.` })),
      warnings: [{ code: "NO_PREPARED_REFLEXES", shipIds: darts }], next: { tool: "draft_edit", ...ids } };
    const report = new ResultStore().publish(failed, tools.validate_draft.resultBytes, tools.validate_draft.summary(failed));
    assert.equal(report.compacted, true); assert.ok(Buffer.byteLength(JSON.stringify(report)) <= 4096);
    assert.equal(report.valid, false); assert.equal(report.validation, "failed");
    assert.deepEqual(report.blockers.map(b => [b.code, b.count, b.shipCount, b.path]), [["SHIP_UNADDRESSED", 23, 23, "command.continue"]]);
    assert.equal(report.blockers[0].shipIds.length, 12); assert.match(report.blockers[0].recovery, /^Patch a-1 /);
    const full = { ...failed, review: { ships: own.map(s => ({ shipId: s.id,
      captainPolicy: { responseId: `reflex-${s.id}`, owner: "commander", diagnostic: "é".repeat(3000) } })) } };
    const results = new ResultStore(), bounded = results.publish(full, tools.validate_draft.resultBytes, tools.validate_draft.summary(full));
    assert.ok(Buffer.byteLength(JSON.stringify(full)) > 116000);
    assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 4096);
    assert.equal(bounded.valid, false); assert.equal(bounded.blockers[0].code, "SHIP_UNADDRESSED");
    const recovered = [];
    let offset = 0, validationPage;
    do {
      validationPage = results.readResult({ resultId: bounded.resultId, path: ["review", "ships"], offset, limit: 12 });
      assert.ok(Buffer.byteLength(JSON.stringify(validationPage)) <= 4096);
      for (const item of validationPage.items) {
        const hull = results.readResult({ resultId: bounded.resultId, path: item.path, limit: 12 });
        assert.ok(Buffer.byteLength(JSON.stringify(hull)) <= 4096);
        recovered.push(hull.items.find(item => item.key === "shipId").value);
      }
      offset = validationPage.nextOffset;
    } while (offset !== null);
    assert.deepEqual(recovered, own.map(s => s.id), "Lossless pages retain every hull behind the bounded validation verdict.");
    const text = [];
    offset = 0;
    do {
      const part = results.readResult({ resultId: bounded.resultId,
        path: ["review", "ships", "0", "captainPolicy", "diagnostic"], offset });
      assert.ok(Buffer.byteLength(JSON.stringify(part)) <= 4096);
      text.push(part.value); offset = part.nextOffset;
    } while (offset !== null);
    assert.equal(text.join(""), full.review.ships[0].captainPolicy.diagnostic);
    // G43: continue over every hull, including the 16 with staged captain orders, silently discarded them.
    await assert.rejects(tools.draft_edit.call({ ...ids, continue: own.map(s => s.id), rollout: { duration: 600 } }), error => {
      const [issue] = error.issues;
      assert.equal(issue.code, "ACKNOWLEDGEMENT_REPLACES_PATCH"); assert.equal(issue.path, "continue");
      assert.deepEqual(issue.shipIds, [...darts].sort()); assert.equal(issue.count, 16); assert.ok(issue.fields.includes("captain"));
      assert.deepEqual(issue.correctiveCall, { tool: "orders", arguments: { ...ids, stage: true, changes: [
        { actions: [{ action: "rollout", duration: 600 }] }, { hulls: rest, actions: [{ action: "continue" }] },
      ] } });
      assert.match(error.recovery, /Nothing changed.*replaceStaged:true/);
      return true;
    });
    const unchanged = await tools.read_draft.call({});
    assert.equal(unchanged.revision, draft.revision, "the refused acknowledgement changed nothing");
    const corrected = await tools.draft_edit.call({ ...ids, continue: rest, rollout: { duration: 600 } });
    assert.ok(darts.every(id => corrected.edits.some(e => e.shipIds.includes(id) && e.fields.includes("captain"))));
    const result = await tools.seal_draft.call({ ...ids, validate: true });
    assert.equal(result.commitOccurred ?? true, true);
    assert.equal(sealed.length, 1);
    const groups = sealed[0].command.groups;
    for (const id of darts) assert.equal(groups.find(g => g.shipIds.includes(id))?.captain?.preset, "evade-on-fire", id);
    assert.deepEqual([...sealed[0].command.continue].sort(), [...rest].sort());
    reached = true;
    return {};
  } catch (error) { failure = error; return {}; } });
  if (failure) throw failure;
  assert.ok(reached, "every in-step assertion ran");
});
test("the open program editor explains preset params and accepts text-only orders for compilation", async t => {
  const f = await compactController(t);
  let failure, reached = false;
  await f.step(async ({ tools }) => { try {
    const s = await tools.situation.call({});
    await assert.rejects(tools.set_captain_orders.call({ snapshotId: s.snapshotId, ships: ["a-1"],
      preset: "hold-and-defend", params: { body: "planet-4-moon-1" } }), error => {
      assert.equal(error.issues[0].path, "input.program.presets[0].params.body");
      assert.ok(error.issues[0].allowedFields.includes("bodyId"));
      return true;
    });
    const text = await tools.set_captain_orders.call({ snapshotId: s.snapshotId, ships: ["a-1"],
      orders: "Fire lasers at confident enemy tracks in range.", reviewSeconds: 15 });
    assert.ok(!(text.warnings || []).some(w => w.code === "CAPTAIN_TEXT_ONLY"));
    assert.equal(text.captainEffect[0].tier, "prose-pending-compile");
    assert.equal(text.captainEffect[0].compile, "pending-validate");
    assert.match(text.captainEffect[0].effect, /^uncompiled prose; .*validate_draft to compile/);
    const preset = await tools.set_captain_orders.call({ snapshotId: s.snapshotId, ships: ["a-1"], orders: "Hold.", preset: "hold-and-defend" });
    assert.ok(!preset.warnings.some(w => w.code === "CAPTAIN_TEXT_ONLY"));
    assert.equal(preset.captainEffect[0].tier, "prose-pending-compile");
    assert.match(preset.captainEffect[0].effect, /validate_draft to compile/);
    // G25: an explicit hold is classified as hold immediately, never as uncompiled prose.
    const held = await tools.set_captain_orders.call({ snapshotId: s.snapshotId, ships: ["a-1"], mode: "hold" });
    assert.deepEqual([held.captainEffect[0].tier, held.captainEffect[0].compile], ["hold", "not-required"]);
    assert.match(held.captainEffect[0].effect, /^Hold \(commander only\); no model wakes/);
    assert.doesNotMatch(JSON.stringify(held.captainEffect), /uncompiled prose|validate_draft to compile/);
    reached = true;
    return {};
  } catch (error) { failure = error; return {}; } });
  if (failure) throw failure;
  assert.ok(reached, "every in-step assertion ran");
});
test("evasive flight is distinct from captain presets and briefing-only edits preserve the program", async t => {
  const f = await compactController(t);
  let failure, reached = false;
  await f.step(async ({ tools }) => { try {
    const s = await tools.situation.call({});
    const stage = action => tools.orders.call({ snapshotId: s.snapshotId, stage: true,
      changes: [{ hulls: ["a-1"], actions: [action] }] });
    await assert.rejects(stage({ action: "preset", name: "capture-approach" }), error =>
      error.code === "INVALID_COMMAND" && error.issues[0].path.endsWith(".action") &&
        error.issues[0].allowedValues.includes("captain"));
    const flown = await tools.draft_edit.call({ snapshotId: s.snapshotId,
      shipIds: ["a-1"], patch: { flight: { mode: "evasive", duration: 60 } } });
    assert.match(flown.flightOnly.note, /^Set flight only\. Captain orders are unchanged/);
    assert.deepEqual(flown.flightOnly.columns, ["shipId", "captainTier", "source"]);
    assert.equal(flown.flightOnly.rows[0][0], "a-1");
    assert.equal(flown.flightOnly.rows[0][2], "installed");
    assert.notEqual(flown.flightOnly.rows[0][1], "deterministic", "a flight template installs no captain orders");
    await tools.set_captain_orders.call({ snapshotId: s.snapshotId, ships: ["a-1"], preset: "evade-and-shield" });
    const both = await tools.draft_edit.call({ snapshotId: s.snapshotId,
      shipIds: ["a-1"], patch: { flight: { mode: "evasive" } } });
    assert.equal(both.flightOnly.rows[0][2], "drafted", "the report names the drafted captain program separately from flight");
    const read = async draftId => (await tools.read_draft.call({ draftId, facet: "input" })).input.command.groups[0];
    const before = await read(both.draftId);
    assert.ok(before.captain?.responses?.length || before.captain?.doctrines?.length);
    const briefed = await stage({ action: "captain", program: { briefing: "Screen the trailing carrier." } });
    const after = await read(briefed.draftId);
    assert.equal(after.briefing, "Screen the trailing carrier.");
    assert.deepEqual(after.captain, before.captain);
    reached = true;
    return {};
  } catch (error) { failure = error; return {}; } });
  if (failure) throw failure;
  assert.ok(reached, "every in-step assertion ran");
});
test("actual rejected commander validation names exhausted forecast clocks and retains the exact draft", async t => {
  const raw = { code: "PREDICTED_GOAL_TIMEOUT", shipId: "a-1", legIndex: 2, time: 74696.05, reached: false,
        limits: { elapsed: 50000, timeout: 50000 }, scope: "Bounded, other trajectories untested." };
  const f = await compactController(t, { respond(url, options) {
        if (options.method === "POST" && url.endsWith("/validate")) return Response.json({ valid: false, issues: [raw] });
  } });
  let reached = false;
  await f.step(async ({ tools }) => {
        const s = await tools.situation.call({}), draft = await tools.draft_edit.call({ snapshotId: s.snapshotId });
        const result = await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
        assert.equal(result.valid, false);
        assert.equal(result.issues[0].startEpoch, 1000);
        assert.equal(result.issues[0].forecastEndEpochSeconds, 74696.05);
        assert.equal(result.issues[0].estimatedCompletionEpoch, null);
        assert.deepEqual(result.byCode.filter(r => r.severity === "blocker"),
          [{ severity: "blocker", code: "PREDICTED_GOAL_TIMEOUT", count: 1, shipIds: ["a-1"] }]);
        assert.ok(result.byCode.some(r => r.code === "NO_PREPARED_REFLEXES"));
        assert.equal((await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId, detail: true }))
          .review.ships[0].blockers[0].goalReached, false);
        assert.match(result.issues[0].clockMeaning, /not an ETA/);
        await assert.rejects(tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId }), { code: "INVALID_COMMAND" });
        assert.equal((await tools.read_draft.call({ facet: "validation" })).review.ships[0].blockers[0].legIndex, 2);
        reached = true;
        return {};
  });
  assert.ok(reached, "every in-step assertion ran");
  const stored = await readJSON(path.join(f.controller, "state.json"));
  assert.equal(stored.draft.valid, false); assert.equal(stored.pending, null); assert.equal(stored.lastReceipt, undefined);
});
test("manual strike preview distinguishes an observed seal blocker from a short horizon and a physical warning", async t => {
  const S = require("../system-model.js"), { deliverContact } = require("./helpers/delivered-contact.cjs");
  const w = S.create(1573, 16, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, warhead: 2 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], contactId = "local-track", posts = [];
  Object.assign(ship, { layer: 0, x: 4000000, y: 0, vx: 0, vy: 0 });
  deliverContact(w, { id: contactId, ownerId: ship.id, kind: "track", layer: 0, x: ship.x + 1800, y: ship.y, vx: 0, vy: 0,
    epoch: 0, measurementEpoch: -2, deliveredAt: 0, positionSigma: 1, velocitySigma: .1, observations: 4 });
  const f = await compactController(t, { observationOverrides: S.observe(w, "a"), respond(url, options) {
    if (options.method !== "POST") return;
    const endpoint = url.split("/").at(-1), { command, horizon } = JSON.parse(options.body);
    posts.push(endpoint);
    if (endpoint === "preview") return Response.json(S.preview(w, "a", command, { horizon }));
    assert.equal(endpoint, "validate");
    try { return Response.json(S.validateSubmission(w, "a", command)); }
    catch (error) { return Response.json({ code: error.code, error: error.message, issues: error.issues }, { status: error.status }); }
  } });
  let verified = false, failure;
  await f.step(async ({ tools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    const bridge = await serveTools(tools, signal, 16);
    try {
      const call = async (name, args, isError = false) => {
        const response = await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
        const { result } = await response.json(), payload = JSON.parse(result.content[0].text);
        assert.equal(!!result.isError, isError, JSON.stringify(payload));
        return payload;
      };
      const stage = (fields, draftId) => call("orders", { snapshotId, ...(draftId ? { draftId } : {}),
        stage: true, changes: [{ actions: [{ action: "rollout", duration: 60 }] },
          { hulls: [ship.id], actions: [{ action: "sequence", legs: [
          { mode: "coast", duration: 2 }, { mode: "strike", contactId, horizon: 5, timeout: 5, arm: "terminal",
            armRange: 150, emergencyPower: true, ...fields },
        ] }] }] });
      const draft = await stage({ fuseMaxAge: 1, fuseMaxSigma: 2 }), binding = { draftId: draft.draftId, snapshotId };
      const preview = horizon => call("preview_draft", { ...binding, horizon, shipId: ship.id });
      const short = await preview(3);
      assert.equal(short.routeReview.firstBlocker, null);
      assert.ok(short.routeReview.through < 7);
      const terminal = await preview(8), { firstBlocker, firstWarning } = terminal.routeReview;
      assert.equal(firstWarning, null);
      assert.deepEqual([firstBlocker.code, firstBlocker.shipId, firstBlocker.legIndex, firstBlocker.path],
        ["PREDICTED_GOAL_TIMEOUT", ship.id, 1, "groups[0].flight.legs[1]"]);
      assert.match(firstBlocker.condition, /closest approach/);
      assert.match(terminal.routeReview.scope, /not a seal validation/i);
      assert.equal(firstBlocker.edit.fallback, "no-reachable-authored-fallback");
      const exact = await call(firstBlocker.edit.read.tool, firstBlocker.edit.read.arguments);
      assert.equal(firstBlocker.edit.read.arguments.revision, draft.revision);
      assert.equal(exact.shipId, ship.id);
      assert.equal(exact.patch.flight.legs[1].onFailure, undefined);
      assert.deepEqual(posts, ["preview", "preview"], "neither preview nor inspection invokes validation");
      const rejected = await call("validate_draft", binding, true);
      assert.deepEqual(rejected.firstBlocker, firstBlocker);
      assert.match(rejected.firstBlocker.edit.recovery, /No clear exit is established/);
      const changed = await stage({ terminalThrust: "if-needed", fuseRadius: 8 }, draft.draftId);
      assert.ok(changed.revision > draft.revision);
      const advisory = await preview(8);
      assert.equal(advisory.routeReview.firstBlocker, null);
      assert.deepEqual([advisory.routeReview.firstWarning.code, advisory.routeReview.firstWarning.legIndex],
        ["STRIKE_STANDING_INTENT_TIMEOUT", 1]);
      assert.deepEqual(posts, ["preview", "preview", "validate", "preview"]);
      verified = true;
      return {};
    } catch (error) { failure = error; return {}; }
    finally { await bridge.close(); }
  });
  if (failure) throw failure;
  assert.ok(verified, "every in-step assertion ran");
});
test("a reconciled accepted commit remains model-visible when its following observation rejects", async t => {
  const actions = [];
  let digest;
  let accepted = false;
  const f = await compactController(t, { respond(url, options) {
    if (options.method === "GET" && accepted) return Response.json({ code: "VIEW_UNAVAILABLE", error: "View unavailable." }, { status: 409 });
    if (options.method !== "POST") return;
    const action = url.split("/").at(-1); actions.push(action);
    if (action === "orders") {
      digest = require("node:crypto").createHash("sha256").update(options.body).digest("hex");
      return Response.json({ code: "ALREADY_SEALED", error: "Decision already sealed." }, { status: 409 });
    }
    if (action === "receipt") { accepted = true; return Response.json({ accepted: true, hash: digest }); }
  } });
  await f.step(async ({ tools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    const result = await tools.orders.call({ snapshotId, continueRest: true });
    assert.equal(result.submission.acceptance, "accepted"); assert.equal(result.acceptedReceipt.hash, digest);
    assert.equal(result.observationUnavailable.serverError.code, "VIEW_UNAVAILABLE");
    assert.equal(signal.aborted, false);
    return {};
  });
  const state = await readJSON(path.join(f.controller, "state.json"));
  assert.equal(state.lastReceipt.hash, digest); assert.equal(state.pending, null);
  assert.equal(state.lastRejection, undefined, "An accepted receipt is not a rejected/uninstalled decision.");
  assert.deepEqual(actions, ["orders", "receipt"], "The controller reconciles once without resending.");
});
test("a delayed exact rejection clears an uncertain command without resending after restart", async t => {
  let writes = 0, finished = false, submitted;
  const problem = { code: "INVALID_COMMAND", message: "Forecast intersects the public moon.",
    issues: [{ code: "PREDICTED_SURFACE_IMPACT", shipId: "a-1", path: "groups[0].flight" }] };
  const f = await compactController(t, { respond(url, options) {
    if (url.endsWith("/orders")) {
      writes++; submitted = JSON.parse(options.body);
      throw new DOMException("Fixture request timeout", "TimeoutError");
    }
    if (url.endsWith("/receipt")) {
      const request = JSON.parse(options.body);
      const hash = require("node:crypto").createHash("sha256").update(JSON.stringify(submitted)).digest("hex");
      assert.equal(request.hash, hash);
      return Response.json(finished ? { accepted: false, rejected: true, hash, error: problem } :
        { accepted: false, pending: true });
    }
  } });
  const uncertain = await f.step(async ({ tools }) => {
    await assert.rejects(tools.orders.call({ turn: 0, command: { groups: [] } }), { code: "PLAYER_TRANSPORT" });
    return {};
  });
  assert.ok(uncertain.pending);
  finished = true;
  const recovered = await f.step(async ({ tools }) => {
    const status = await tools.recovery_status.call({});
    assert.equal(status.rejected.serverError.code, "INVALID_COMMAND");
    assert.deepEqual(status.rejected.issues, problem.issues);
    return {};
  });
  assert.equal(recovered.pending, null); assert.equal(writes, 1);
  assert.equal(recovered.lastSubmission.status, "not-accepted");
});
test("an admitted but unfinished mutation stays unknown after either a lost reply or a 409", async t => {
  for (const conflict of [false, true]) await t.test(conflict ? "409" : "transport", async t => {
    let writes = 0;
    const f = await compactController(t, { respond(url) {
      if (url.endsWith("/orders")) {
        writes++;
        if (conflict) return Response.json({ code: "TURN_RESOLVING", error: "Checking orders." }, { status: 409 });
        throw new DOMException("Fixture request timeout", "TimeoutError");
      }
      if (url.endsWith("/receipt")) return Response.json({ accepted: false, pending: true });
    } });
    const result = await f.step(async ({ tools }) => {
      await assert.rejects(tools.orders.call({ turn: 0, command: { groups: [] } }), error => {
        assert.equal(error.code, "PLAYER_TRANSPORT"); assert.equal(error.acceptance, "unknown");
        assert.match(error.recovery, /Do not resend/); return true;
      });
      return {};
    });
    assert.equal(writes, 1); assert.equal(result.phase, "recovering"); assert.ok(result.pending);
    assert.equal(result.lastSubmission.status, "unknown");
  });
});
    test("409 with a conflicting accepted receipt retains the exact journal and structured operator recovery", async t => {
      const f = await compactController(t, { respond(url, options) {
        if (options.method !== "POST") return;
        if (url.endsWith("/orders")) return Response.json({ code: "ALREADY_SEALED", error: "Decision already sealed with different contents." }, { status: 409 });
        if (url.endsWith("/receipt")) return Response.json({ accepted: true, hash: "different-payload" });
      } });
      await f.step(async ({ tools }) => {
        await assert.rejects(tools.orders.call({ turn: 0, command: { groups: [] } }), error => {
          assert.equal(error.code, "PLAYER_CONFLICT"); assert.equal(error.serverError.code, "ALREADY_SEALED");
          assert.match(error.recovery, /operator reconciliation/); return true;
        });
        return {};
      });
      const state = await readJSON(path.join(f.controller, "state.json"));
      assert.equal(state.pending.action, "orders");
      assert.equal(state.lastError.serverError.code, "ALREADY_SEALED");
      assert.match(state.lastError.recovery, /operator reconciliation/);
    });
test("exhausted read retries preserve a 409 rejection across restart without resending rejected orders", async t => {
  const actions = [], problem = { code: "STALE_TURN", error: "Stale turn.", fields: { turn: 3 } };
  let receiptReads = 0;
  const f = await compactController(t, { respond(url, options) {
    if (options.method !== "POST") return;
    const action = url.split("/").at(-1); actions.push(action);
    if (action === "orders") return Response.json(problem, { status: 409 });
    if (action === "receipt") {
      if (++receiptReads <= 3) throw new Error("receipt transport unavailable");
      return Response.json({ accepted: false });
    }
  } });
  const first = await f.step(async ({ tools }) => {
    await assert.rejects(tools.orders.call({ turn: 0, command: { groups: [] } }), error => {
      assert.equal(error.code, "PLAYER_TRANSPORT");
      assert.equal(error.serverError.code, problem.code);
      assert.match(error.recovery, /Do not resend.*receipt/);
      return true;
    });
    return {};
  });
  assert.equal(first.phase, "recovering", JSON.stringify(first.lastError));
  assert.deepEqual(first.lastError.serverError.fields, problem.fields);
  assert.equal(first.pending.rejection.serverError.code, problem.code);
  await f.step(async ({ tools }) => {
    const recovered = await tools.recovery_status.call({});
    assert.equal((await readJSON(path.join(f.controller, "state.json"))).pending, null);
    assert.equal(recovered.rejected.serverError.code, problem.code);
    assert.match(recovered.rejected.recovery, /receipt.*not accepted/);
    return {};
  });
  assert.deepEqual(actions, ["orders", "receipt", "receipt", "receipt", "receipt"]);
  assert.equal((await readJSON(path.join(f.controller, "state.json"))).pending, null);
});
test("409 validation diagnostics remain available by draft and recovery status without sealing", async t => {
  const problem = { code: "TURN_RESOLVING", error: "Wait for execution.", fields: { turn: 3 },
    turn: 3, recovery: "Wait for the accepted boundary, then read situation.",
    issues: [{ code: "BOUNDARY", path: "turn", recovery: "Read situation." }] };
  const f = await compactController(t, { respond(url, options) {
    if (url.endsWith("/validate")) return Response.json(problem, { status: 409 });
    if (options.method === "POST") assert.fail("Validation must not seal or look up a mutation receipt.");
  } });
  await f.step(async ({ tools }) => {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId });
    await assert.rejects(tools.validate_draft.call({ draftId: draft.draftId, snapshotId }), error => {
      assert.equal(error.code, "INVALID_COMMAND"); assert.deepEqual(error.serverError.issues, problem.issues);
      assert.match(error.recovery, /Read situation/); return true;
    });
    const recovered = await tools.recovery_status.call({});
    assert.equal(recovered.draft.valid, false);
    assert.equal(recovered.rejected.serverError.code, problem.code);
    assert.deepEqual(recovered.rejected.serverError.fields, problem.fields);
    assert.equal(recovered.rejected.serverError.turn, problem.turn);
    assert.equal(recovered.rejected.serverError.recovery, problem.recovery);
    assert.equal((await tools.read_draft.call({ draftId: draft.draftId, facet: "validation" })).rejected.serverError.code,
      problem.code);
    return {};
  });
});
test("non-conflict server recovery and boundary diagnostics reach the model and durable error unchanged", async t => {
  const problem = { code: "TRANSITION_FAILED", error: "Execution failed.", turn: 3,
    recovery: "Preserve the accepted archive and request host recovery; do not resubmit." };
  const f = await compactController(t, { respond(url, options) {
    if (url.endsWith("/orders")) return Response.json(problem, { status: 500 });
  } });
  const result = await f.step(async ({ tools }) => {
    await assert.rejects(tools.orders.call({ turn: 0, command: { groups: [] } }), error => {
      assert.equal(error.code, "PLAYER_HTTP");
      assert.equal(error.serverError.code, problem.code);
      assert.equal(error.serverError.turn, problem.turn);
      assert.equal(error.recovery, problem.recovery);
      return true;
    });
    return {};
  });
  assert.equal(result.phase, "recovering");
  assert.equal(result.lastError.serverError.recovery, problem.recovery);
  assert.equal(result.lastError.recovery, problem.recovery);
  assert.equal(result.pending.action, "orders");
});
test("commander drafts surface own shield obstruction before validation and keep it advisory", async t => {
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: { own: [{
    id: "a-1", alive: true, layer: 0, x: 0, y: 0, vx: 0, vy: 0, flight: { mode: "coast" },
    inventory: [{ id: "drive", type: "drive", hp: 10 }, { id: "laser", type: "laser", hp: 10 },
      { id: "shield", type: "shield", hp: 10 }],
    systems: { laser: { enabled: true }, shield: { enabled: true, strategy: "steady" } },
  }] } });
  let failure;
  const result = await f.step(async ({ tools }) => { try {
    const s = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId: s.snapshotId, continue: ["a-1"] });
    assert.equal(draft.warnings[0].reason, "own-shield-blocking");
    const review = await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: s.snapshotId });
    assert.equal(review.valid, true);
    const obstruction = review.warnings.find(w => w.reason === "own-shield-blocking");
    assert.ok(obstruction, JSON.stringify(review));
    assert.equal(obstruction.shipId, "a-1");
    assert.equal(review.commitOccurred, false);
    return { metadata: { sessionId: "shield-review-context" } };
  } catch (error) { failure = error; return {}; }
  });
  if (failure) throw failure;
  assert.equal(result.lastError.code, "PLAYER_INCOMPLETE");
});
  test("short no-tool refusals get bounded distinct continuations and never seal", async t => {
    const f = await compactController(t), prompts = [];
    for (let attempt = 1; attempt <= 4; attempt++) {
      const result = await f.step(async ({ prompt }) => {
        prompts.push(prompt);
        assert.equal(JSON.parse(prompt.split("\n")[0]).role, "fleet commander");
        return { text: "I'm sorry, but I cannot assist with that request.", metadata: { sessionId: "retained-refusal-session", toolCalls: [] } };
      });
      assert.equal(result.lastError.code, "PROVIDER_REFUSAL");
      assert.equal(result.metrics.providerRefusals, attempt);
      assert.equal(result.lastError.refusalAttempts, attempt);
      assert.equal(result.phase, attempt < 4 ? "recovering" : "blocked");
    }
    assert.ok(prompts[1].length < prompts[0].length / 2);
    assert.notEqual(prompts[1], prompts[2], "continuations identify their finite attempt");
    assert.deepEqual(JSON.parse(prompts[1].split("\n")[0]).inspect, { tool: "inspect", kind: "board", facet: "briefing" });
    const saved = await status(f.controller);
    assert.equal(saved.metrics.providerRefusalRetries, 3);
    assert.equal(saved.lastError.retryExhausted, true);
    assert.match(saved.lastError.recovery, /Operator review/);
    assert.equal(saved.lastReceipt, undefined);
    await f.step(() => assert.fail("An exhausted refusal loop requires operator review"));
    assert.ok(f.requests.every(method => method === "GET"));
  });
  test("an ordinary controller completes when a planning read observes the terminal match", async t => {
    let terminal = false;
    const f = await compactController(t, { settings: { experiment: false }, respond(url, options) {
      if (terminal && options.method === "GET") return Response.json({
        matchId: f.player.matchId, side: "a", buildId: "view-test", phase: "complete", turn: 7, time: 420, own: [],
        planningClock: { flagFall: { turn: 1, continued: true } },
        outcome: { winner: "a", reason: "concession", concededBy: "b" },
      });
    } });
    const result = await f.step(async ({ tools }) => {
      await tools.situation.call({});
      terminal = true;
      assert.equal((await tools.situation.call({})).phase, "complete");
      return {};
    });
    assert.equal(result.phase, "complete");
    assert.equal(result.lastError, null);
    assert.equal(result.lastReceipt, undefined);
    assert.equal(result.flagFalls[0].turn, 1, "The delivered flag fall is reconciled before terminal handoff.");
  });
  test("a terminal observation during planning hands off without an incomplete error or losing the original debrief session", async t => {
    let terminal = false, calls = 0, staged;
    const deadline = Date.now();
    const f = await compactController(t, { settings: {
      playDeadline: new Date(deadline + 90000).toISOString(), debriefDeadline: new Date(deadline + 180000).toISOString(),
    }, respond(url, options) {
      if (terminal && options.method === "GET") return Response.json({
        matchId: f.player.matchId, side: "a", buildId: "view-test", phase: "complete", turn: 7, time: 420, own: [],
        outcome: { winner: "a", reason: "concession", concededBy: "b" },
      });
    } });
    const first = await f.step(async ({ tools, prompt }) => {
      calls++;
      assert.equal(JSON.parse(prompt.split("\n")[0]).role, "fleet commander");
      const planning = await tools.situation.call({});
      assert.equal(planning.sameAsTurnPrompt, planning.snapshotId);
      await tools.draft_edit.call({ snapshotId: planning.snapshotId, shipId: "a-1", patch: { flight: { mode: "coast" } } });
      staged = await readJSON(path.join(f.controller, "state.json")).then(state => state.draft);
      terminal = true;
      const ended = await tools.situation.call({});
      assert.equal(ended.phase, "complete");
      return { text: "I'm sorry, but I cannot assist with that request.",
        metadata: { sessionId: "terminal-original-session", toolCalls: [] } };
    });
    assert.equal(first.phase, "debriefing", JSON.stringify(first.lastError));
    assert.equal(first.lastError, null);
    assert.equal(first.lastReceipt, undefined, "A terminal read is not a fabricated commit receipt.");
    assert.equal(first.sessionId, "terminal-original-session");
    assert.deepEqual(first.draft, staged, "The terminal handoff preserves the staged draft exactly.");
    assert.equal(first.metrics.providerRefusals, undefined);
    const out = path.join(f.controller, "debrief.json");
    const pending = await require("../system-player-run.cjs").status({ playerFile: path.join(f.controller, "player.json"), out });
    assert.equal(pending.debriefStatus, "pending");
    assert.equal(pending.closeout.terminalReason, "complete");
    assert.ok(pending.request);
    const requestsBeforeDebrief = f.requests.length;

    const complete = await f.step(async ({ tools, prompt }) => {
      calls++;
      assert.match(prompt, /closeoutHash/);
      assert.equal((await tools.debrief_request.call({})).debriefBriefing, undefined);
      const reflection = structuredClone((await readJSON(path.join(f.controller, "debrief.json"))).request.schema);
      for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
        reflection[key] = [{ claim: "This fixture provides no gameplay findings.", confidence: "unknown", evidence: "Injected provider fixture",
          ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
      await tools.submit_debrief.call({ reflection });
      return { metadata: { sessionId: "terminal-original-session" } };
    });
    assert.equal(calls, 2);
    assert.equal(complete.phase, "complete");
    assert.equal(complete.sessionId, "terminal-original-session");
    assert.equal(complete.lastError, null);
    assert.ok(f.now() >= deadline + 90000, "The debrief runs after the gameplay deadline.");
    assert.equal(f.requests.length, requestsBeforeDebrief, "The debrief step requires no gameplay observation.");
    assert.ok(f.requests.every(method => method === "GET"), "The invocation never issues orders after terminal state.");
  });
  test("refusal text after a tool call remains incomplete and the full game brief has named bounded inspection", async t => {
    const f = await compactController(t);
    const result = await f.step(async ({ tools, prompt }) => {
      const original = JSON.parse(prompt.split("\n")[0]);
      const full = await tools.inspect.call({ kind: "board", facet: "briefing" });
      assert.equal(full.data.role, "fleet commander");
      assert.equal(full.data.decisionBrief.mustSee.code, original.decisionBrief.mustSee.code);
      assert.ok(Buffer.byteLength(JSON.stringify(full)) < 16384);
      assert.doesNotMatch(JSON.stringify(full), /RAW_SEEN_MUST_NOT_BE_CACHED|RAW_TRAIL_MUST_NOT_BE_CACHED|truth-must-not-leak/);
      return { text: "I'm sorry, but I cannot assist with that request." };
    });
    assert.equal(result.lastError.code, "PLAYER_INCOMPLETE");
    assert.equal(result.metrics.providerRefusals, undefined);
    const { isProviderRefusal } = require("../system-acp-player.cjs");
    assert.equal(isProviderRefusal("I’m sorry, but I can’t help with that request."), true);
    assert.equal(isProviderRefusal("I cannot assist with that request.", 1), false);
    assert.equal(isProviderRefusal("I cannot assist with that request. The server connection failed."), false);
    assert.equal(isProviderRefusal("I cannot seal this draft because validation failed."), false);
    assert.equal(isProviderRefusal("Done, but I cannot assist with that request."), false);
  });
  test("commander invocation follows its own planning clock; only a low bank says seal, truthfully, and an aborted validated draft resumes with one seal", async t => {
    const planningClock = { initialSeconds: 1200, incrementSeconds: 90, remainingSeconds: 1447, turnElapsedSeconds: 30,
      netDeltaSeconds: 247, lastTurnSpentSeconds: 24,
      state: "running", lowBankSeconds: 180, lowBank: false, flagged: false, flagFalls: 0, deployment: "untimed" };
    const f = await compactController(t, { allowSubmissions: true,
      observationOverrides: { planningClock, decisionCadence: "fixed-planning" } });
    let draftId, snapshotId;
    const haste = /submit early|seal (it )?now|hurry|quickly|as soon as possible|aborts? at/i;
    const first = await f.step(async ({ tools, prompt, publicBriefing }, { deadlineAt, timing }) => {
      assert.equal(deadlineAt, f.now() + 1447000 + 30000, "the invocation deadline is the own bank plus transport grace");
      const brief = JSON.parse(prompt.split("\n")[0]);
      assert.deepEqual(brief.planningClock, { remainingSeconds: 1447, incrementSeconds: 90, turnElapsedSeconds: 30, state: "running" });
      assert.equal(timing.text(),
        "Planning clock: 24:07 in your bank (+4:07 vs start; last turn used 0:24; +1:30 at each 600 s sync boundary).");
      assert.doesNotMatch(prompt + timing.text(), haste, "a healthy bank adds no haste wording");
      assert.match(publicBriefing, /Batch independent reads or edits in parallel/);
      assert.match(publicBriefing, /thinking bank of 20:00, \+1:30 at each 600 s sync boundary\. Mid-window wakes add no increment\..*At 0.*not a loss/s);
      assert.doesNotMatch(publicBriefing, /spend more|spend less/i);
      assert.deepEqual(timing.fields(), { planningClock: { state: "running", bankSecondsRemaining: 1447,
        incrementSeconds: 90, netDeltaSeconds: 247, lastTurnSpentSeconds: 24 } });
      snapshotId = (await tools.situation.call({})).snapshotId;
      const draft = await tools.draft_edit.call({ snapshotId, shipId: "a-1", patch: { flight: { mode: "coast" } } });
      draftId = draft.draftId;
      const before = await tools.validate_draft.call({ draftId, snapshotId });
      assert.equal(before.mustSee, undefined);
      f.advanceClock(1327000);
      const after = await tools.validate_draft.call({ draftId, snapshotId });
      assert.equal(after.mustSee.code, "SEAL_DEADLINE");
      assert.equal(after.mustSee.limit, "planning-clock");
      assert.equal(after.mustSee.secondsRemaining, 120);
      assert.match(after.mustSee.message, /2:00 left.*continue-standing-orders for every hull and discards unsealed drafts; it is not a loss/);
      assert.doesNotMatch(after.mustSee.message, /invocation aborts/);
      assert.match(timing.text(), /2:00 in your bank \(-18:00 vs start; last turn used 0:24;/);
      assert.equal(timing.fields().planningClock.netDeltaSeconds, -1080);
      assert.equal(timing.fields().planningClock.atZero, after.mustSee.message.match(/At 0[^]*increment\./)[0]);
      assert.equal(after.commitOccurred, false);
      assert.deepEqual(after.mustSee.correctiveCall, { tool: "seal_draft", draftId, snapshotId });
      throw Object.assign(new Error("Fixture invocation timeout"), { code: "CAPTAIN_ABORTED" });
    });
    assert.equal(first.phase, "recovering", JSON.stringify(first.lastError));
    assert.equal((await status(f.controller)).draft.valid, true);
    const next = await f.step(async ({ tools, prompt }) => {
      const brief = JSON.parse(prompt.split("\n")[0]);
      assert.equal(brief.decisionBrief.mustSee.correctiveCall.tool, "seal_draft");
      await tools.seal_draft.call({ draftId, snapshotId });
      return {};
    });
    assert.equal(next.phase, "waiting");
    assert.equal(next.metrics.decisions, 2);
  });
  test("untimed invocations use a liveness watchdog without publishing a host deadline", async t => {
    const f = await compactController(t);
    await f.step(async ({ publicBriefing }, { deadlineAt, timing }) => {
      assert.equal(deadlineAt, f.now() + 1800000);
      assert.equal(timing.text(), "Untimed match: no planning clock.");
      assert.doesNotMatch(publicBriefing, /planning clock/i);
      return {};
    });
    const { planningTiming } = require("../system-acp-player.cjs");
    const near = planningTiming({ clock: null, observedAt: 0, now: () => 0, playDeadline: 30000 });
    assert.equal(near.limitAt, 30000);
    assert.equal(near.text(), "Untimed match: no planning clock.");
    assert.deepEqual(near.fields(), { planningClock: null });
    assert.equal(near.isLow(), false);
  });
  test("a nearer experiment deadline stays host-only and does not change validation warnings", { timeout: 5000 }, async t => {
    const planningClock = { initialSeconds: 200, incrementSeconds: 90, remainingSeconds: 200, state: "running",
      lowBankSeconds: 180, lastTurnSpentSeconds: null };
    const f = await compactController(t, { allowSubmissions: true, observationOverrides: { planningClock },
      settings: { experiment: true } });
    const end = f.now() + 90000, deadline = new Date(end).toISOString();
    let cancelled = false;
    await control(f.controller, { playDeadline: deadline });
    const result = await f.step(async ({ tools, prompt, publicBriefing }, { deadlineAt, signal, timing }) => {
      assert.equal(deadlineAt, end, "the nearer host deadline still bounds the invocation");
      assert.ok(!`${prompt}${publicBriefing}`.includes(deadline));
      assert.doesNotMatch(prompt + publicBriefing, /experiment|deadline/i);
      assert.equal(timing.text(), "Planning clock: 3:20 in your bank (0:00 vs start; +1:30 at each 600 s sync boundary).");
      assert.deepEqual(timing.fields(), { planningClock: { state: "running", bankSecondsRemaining: 200,
        incrementSeconds: 90, netDeltaSeconds: 0 } });
      const { snapshotId } = await tools.situation.call({});
      const { draftId } = await tools.draft_edit.call({ snapshotId, shipId: "a-1", patch: { flight: { mode: "coast" } } });
      assert.equal((await tools.validate_draft.call({ draftId, snapshotId })).mustSee, undefined);
      f.advanceClock(25000);
      const { mustSee } = await tools.validate_draft.call({ draftId, snapshotId });
      assert.deepEqual([mustSee.code, mustSee.limit, mustSee.secondsRemaining], ["SEAL_DEADLINE", "planning-clock", 175]);
      assert.match(mustSee.message, /Your planning clock has 2:55 left/);
      assert.doesNotMatch(mustSee.message + JSON.stringify(timing.fields()), /experiment|0:05/i);
      f.advanceClock(6000);
      await assert.rejects(tools.situation.call({}), { code: "CAPTAIN_ABORTED", message: "This tool invocation has ended." });
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      cancelled = true;
      throw Object.assign(new Error("Fixture invocation aborted"), { code: "CAPTAIN_ABORTED" });
    });
    assert.equal(result.lastError.code, "PLAYER_PLAY_ENDED");
    assert.ok(cancelled, "the host closes ongoing requests and cancels the provider at its deadline");
  });
  test("flag fall discards and records the unsealed draft without blocking the controller", async t => {
    let flagged = false;
    const planningClock = () => ({ initialSeconds: 2700, incrementSeconds: 90, remainingSeconds: flagged ? 0 : 100,
      turnElapsedSeconds: 100, state: flagged ? "sealed" : "running", lowBankSeconds: 180, lowBank: !flagged, flagged,
      flagFalls: flagged ? 1 : 0, deployment: "untimed",
      ...(flagged ? { flagFall: { turn: 0, sealed: "continue-standing-orders", continued: ["a-1"], draftsDiscarded: true, message: "flag" } } : {}) });
    const f = await compactController(t, { opening: true, allowSubmissions: true,
      observationOverrides: { get planningClock() { return planningClock(); }, get submitted() { return flagged; } },
      respond: async url => {
        if (!url.endsWith("/orders")) return;
        flagged = true;
        return Response.json({ error: "Your planning clock reached 0:00 at this boundary; the server sealed continue-standing-orders for every hull.",
          code: "PLANNING_CLOCK_EXPIRED", turn: 0, recovery: "Your unsealed draft was discarded; standing orders continue. This is not a loss." }, { status: 409 });
      } });
    await f.step(async ({ tools }) => {
      const snapshotId = (await tools.situation.call({})).snapshotId;
      const draft = await tools.draft_edit.call({ snapshotId,
        hold: [{ shipIds: ["a-1"], purpose: "Stand by for survey cue.", untilTurn: 1 }] });
      await tools.validate_draft.call({ draftId: draft.draftId, snapshotId });
      await assert.rejects(tools.seal_draft.call({ draftId: draft.draftId, snapshotId,
        briefingDeferral: "Captains are not configured.", hypotheses: openingHypotheses }), error =>
        error.serverError?.code === "PLANNING_CLOCK_EXPIRED" && /not a loss/.test(error.recovery));
      return {};
    });
    const after = await status(f.controller);
    assert.equal(after.pending, null);
    assert.equal(after.draft, null, "a flagged boundary never seals or keeps the draft");
    assert.equal(after.flagFalls.length, 1);
    assert.equal(after.flagFalls[0].turn, 0);
    assert.equal(after.flagFalls[0].discardedDraft.validated, true);
    assert.notEqual(after.phase, "blocked");
  });
  test("tool footers expose elapsed/remaining seconds on success and bounded errors", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: 1000000 });
    const { serveTools } = require("../officer-acp.cjs");
    const bridge = await serveTools({ inspect: { inputSchema: { type: "object", properties: {}, additionalProperties: false },
      call: async () => ({ own: true }) } }, undefined, 4);
    t.after(() => bridge.close());
    bridge.setDeadline(Date.now() + 60000, Date.now() - 240000);
    const call = async args => (await (await fetch(bridge.config.url, { method: "POST",
      headers: { ...bridge.config.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "inspect", arguments: args } }) })).json()).result;
    const ok = await call({});
    const budget = JSON.parse(ok.content[1].text);
    assert.ok(budget.wallSecondsElapsed >= 240);
    assert.ok(budget.wallSecondsRemaining <= 60 && budget.wallSecondsRemaining >= 59);
    const bad = await call({ unexpected: true });
    const error = JSON.parse(bad.content[0].text);
    assert.equal(bad.isError, true);
    assert.ok((error.wallSecondsElapsed ?? budget.wallSecondsElapsed) >= 240);
    assert.ok((error.wallSecondsRemaining ?? budget.wallSecondsRemaining) <= 60);
    assert.equal(error.wallSecondsElapsed, undefined, "Unchanged budget fields are not repeated on errors.");
    assert.match(bridge.budgetText(), /elapsed, .*remaining/);
    bridge.setDeadline(Date.now() + 300000);
    assert.equal(JSON.parse((await call({})).content[1].text).wallSecondsElapsed, 0,
      "each invocation starts a new elapsed clock");
    bridge.setDeadline(Date.now() + 1230000, Date.now(), { text: () => "Planning clock: 20:00 in your bank (0:00 vs start; +1:30 at each 600 s sync boundary).",
      fields: () => ({ planningClock: { state: "running", bankSecondsRemaining: 1200, incrementSeconds: 90 } }) });
    const clocked = JSON.parse((await call({})).content[1].text);
    assert.deepEqual(clocked.planningClock, { state: "running", bankSecondsRemaining: 1200, incrementSeconds: 90 });
    assert.equal(clocked.wallSecondsRemaining, undefined, "a commander clock replaces the invocation wall budget");
    assert.match(bridge.budgetText(), /Planning clock: 20:00 in your bank/);
    assert.doesNotMatch(bridge.budgetText(), /submit early|Wall-clock budget/);
  });
test("ending a validated but unsealed decision retains a must-see reminder through status and same-session retry", async t => {
  const f = await compactController(t, { allowSubmissions: true });
  let draftId, snapshotId;
  const first = await f.step(async ({ tools }) => {
    snapshotId = (await tools.situation.call({})).snapshotId;
    const draft = await tools.draft_edit.call({ snapshotId, shipId: "a-1", patch: { flight: { mode: "coast" } } });
    draftId = draft.draftId;
    assert.equal((await tools.validate_draft.call({ draftId, snapshotId })).valid, true);
    assert.equal((await tools.situation.call({})).mustSee.code, "DECISION_NOT_SEALED");
    return { metadata: { sessionId: "same-unsealed-context" } };
  });
  assert.equal(first.lastError.code, "PLAYER_INCOMPLETE");
  assert.equal(first.lastError.mustSee.decisionEndedWithoutCommit, true);
  const persisted = await status(f.controller);
  assert.equal(persisted.mustSee.validated, true);
  assert.equal(persisted.mustSee.correctiveCall.tool, "seal_draft");
  assert.equal(persisted.draft.id, draftId);
  assert.equal(persisted.lastReceipt, undefined, "ending a model turn never auto-seals");
  const second = await f.step(async ({ tools, prompt }) => {
    const brief = JSON.parse(prompt.split("\n")[0]);
    assert.equal(brief.decisionBrief.mustSee.code, "DECISION_NOT_SEALED");
    assert.equal((await tools.recovery_status.call({})).mustSee.draftId, draftId);
    await tools.seal_draft.call({ draftId, snapshotId });
    assert.equal((await tools.recovery_status.call({})).mustSee, undefined);
    return { metadata: { sessionId: "same-unsealed-context" } };
  });
  assert.equal(second.phase, "waiting");
  assert.equal((await status(f.controller)).mustSee, undefined);
});
test("actual commander inspect tools retain published baselines, ignore unseen polls, page exact event groups and preserve drafts", async t => {
  const f = await compactController(t); let firstId, currentId;
  await f.step(async ({ tools, prompt }) => {
    const initial = JSON.parse(prompt.split("\n")[0]);
    firstId = initial.state.snapshotId;
    assert.equal(initial.publication.reason, "first-publication");
    const draft = await tools.draft_edit.call({ snapshotId: firstId });
    const savedDraft = (await readJSON(path.join(f.controller, "state.json"))).draft;
    f.setEpoch(1);
    await assert.rejects(tools.validate_draft.call({ draftId: draft.draftId, snapshotId: firstId }), { code: "INVALID_COMMAND" });
    assert.equal((await readJSON(path.join(f.controller, "snapshots.json"))).current.snapshotId, firstId,
      "An unseen HTTP poll must not become a comparison snapshot.");
    f.setEpoch(2);
    const delta = await tools.inspect.call({ kind: "changes" });
    currentId = delta.snapshotId;
    assert.equal(delta.data.baselineId, firstId);
    assert.equal(delta.publication.baselineId, firstId);
    const exactChanges = await tools.inspect.call({ kind: "changes", facet: "full", baselineId: firstId, snapshotId: currentId });
    assert.ok(exactChanges.data.some(row => row.subject === "contacts" && row.id === "track-11"));
    const gates = await tools.inspect.call({ kind: "ship", id: "a-1", facet: "conditions" });
    const margins = await tools.inspect.call({ kind: "ship", id: "a-1", facet: "resources" });
    assert.ok(gates.data && margins.data);
    const grouped = await tools.inspect.call({ kind: "events", facet: "groups" });
    assert.equal(grouped.records, 40);
    assert.equal(grouped.data[0].count, 40);
    const filtered = await tools.inspect.call({ kind: "events", shipId: "a-1", eventTypes: ["warning"], since: 20 });
    assert.equal(filtered.records, 20);
    const exactFiltered = await tools.inspect.call(filtered.data[0].details);
    assert.equal(exactFiltered.total, 20);
    assert.ok(exactFiltered.data.every(r => r.event.time >= 20));
    const id = grouped.data[0].id;
    await assert.rejects(tools.inspect.call({ kind: "events", facet: "history", id }), { code: "INVALID_COMMAND" });
    const members = [];
    let largestEventPageBytes = 0;
    let next = { kind: "events", facet: "history", id, snapshotId: currentId };
    while (next) { const page = await tools.inspect.call(next); members.push(...page.data); next = page.next;
      largestEventPageBytes = Math.max(largestEventPageBytes, Buffer.byteLength(JSON.stringify(page))); }
    assert.deepEqual(members.map(member => member.event.exactDetail), Array.from({ length: 40 }, (_, i) => `record-${i}`));
    const before = await readJSON(path.join(f.controller, "state.json"));
    assert.deepEqual(before.draft, savedDraft);
    assert.equal(before.pending, null); assert.equal(before.lastReceipt, undefined);
    const pair = await readJSON(path.join(f.controller, "snapshots.json"));
    assert.equal(pair.current.snapshotId, currentId); assert.equal(pair.previous.snapshotId, firstId);
    assert.doesNotMatch(JSON.stringify(pair), /RAW_TRAIL_MUST_NOT_BE_CACHED|RAW_SEEN_MUST_NOT_BE_CACHED/);
    assert.ok(Buffer.byteLength(JSON.stringify(pair)) < 16000);
    t.diagnostic(JSON.stringify({ bytes: { changes: Buffer.byteLength(JSON.stringify(delta)),
      conditions: Buffer.byteLength(JSON.stringify(gates)), resources: Buffer.byteLength(JSON.stringify(margins)),
      eventGroups: Buffer.byteLength(JSON.stringify(grouped)), largestEventPage: largestEventPageBytes,
      retainedPair: Buffer.byteLength(JSON.stringify(pair)) } }));
    return {};
  });
  await f.step(async ({ tools, prompt }) => {
    assert.equal(JSON.parse(prompt.split("\n")[0]).publication.baselineId, firstId);
    const delta = await tools.inspect.call({ kind: "changes", baselineId: firstId });
    assert.equal(delta.snapshotId, currentId);
    f.setEpoch(3);
    await assert.rejects(tools.inspect.call({ kind: "events", id: "event-group:0", facet: "history", snapshotId: currentId }),
      { code: "INVALID_COMMAND" });
    const pair = await readJSON(path.join(f.controller, "snapshots.json"));
    assert.equal(pair.current.snapshotId, currentId, "A rejected stale drilldown must not publish the new polled frame.");
    const newer = await tools.inspect.call({ kind: "changes" });
    assert.equal(newer.data.baselineId, currentId);
    await assert.rejects(tools.inspect.call({ kind: "changes", baselineId: firstId }), { code: "INVALID_COMMAND" });
    await assert.rejects(tools.inspect.call({ kind: "changes", baselineId: "opponent-or-unpublished-id" }), { code: "INVALID_COMMAND" });
    assert.equal(f.requests.every(method => method === "GET"), true);
    return {};
  });
});
test("commander baseline stores cannot be reused by the other private side", async t => {
  const a = await compactController(t), b = await compactController(t, { side: "b", matchId: a.player.matchId });
  await a.step(async () => ({}));
  const foreign = await readJSON(path.join(a.controller, "snapshots.json"));
  await atomicJSON(path.join(b.controller, "snapshots.json"), foreign);
  await b.step(async ({ tools, prompt }) => {
    assert.equal(JSON.parse(prompt.split("\n")[0]).publication.reason, "storage-error");
    const result = await tools.inspect.call({ kind: "changes" });
    assert.equal(result.data.status, "unavailable");
    assert.equal(result.publication.reason, "storage-error");
    assert.equal(result.data.baselineId, null);
    assert.equal((await status(b.controller)).snapshotWarning.reason, "storage-error");
    return {};
  });
  assert.deepEqual(await readJSON(path.join(b.controller, "snapshots.json")), foreign, "A mismatched cache must not be silently rebound.");
});
test("derived cache failure remains visible without blocking an explicitly validated authoritative submission", async t => {
  const f = await compactController(t, { allowSubmissions: true });
  await fs.mkdir(path.join(f.controller, "snapshots.json"));
  const result = await f.step(async ({ tools }) => {
    const situation = await tools.situation.call({});
    assert.equal(situation.publication.reason, "storage-error");
    const draft = await tools.draft_edit.call({ snapshotId: situation.snapshotId });
    const validated = await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: situation.snapshotId });
    assert.equal(validated.valid, true);
    const accepted = await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: situation.snapshotId });
    assert.equal(accepted.publication.reason, "storage-error");
    return {};
  });
  assert.equal(result.phase, "waiting");
  assert.equal(result.pending, null);
  assert.equal(result.metrics.decisions, 2);
  assert.equal(result.snapshotWarning.reason, "storage-error");
  assert.equal(f.requests.filter(method => method === "POST").length, 2, "Only explicit validation and sealing issue mutations.");
});
test("named rules reads and exact validated drafts survive a restart without regenerating commands", async t => {
  const f = await fixture(t); let time = Date.now(), original, draftId, snapshotId;
  const first = await playerRuntime(f.controller, { now: () => time, provider: { async run({ tools }) {
    let args = { topic: "officers" }, text = "";
    do { const page = await tools.get_rules.call(args); text += page.text || ""; args = page.next?.arguments; } while (args);
    assert.match(text, /advanced (?:program )?editor/);
    assert.doesNotMatch(text, /\bset_captain_orders\b/);
    await strategy(tools);
    snapshotId = (await tools.situation.call({})).snapshotId;
    original = (await tools.inspect.call({ kind: "map", facet: "deployment" })).data.plan;
    const draft = await tools.draft_edit.call({ snapshotId, plan: original });
    original = (await tools.read_draft.call({ draftId: draft.draftId, facet: "input" })).input.plan;
    const result = await tools.validate_draft.call({ draftId: draft.draftId, snapshotId });
    assert.equal(result.valid, true); draftId = result.draftId;
    throw Object.assign(new Error("lost model reply"), { code: "CAPTAIN_TRANSPORT" });
  } } }).step();
  assert.equal(first.phase, "recovering", JSON.stringify(first.lastError));
  time += 60000;
  const second = await playerRuntime(f.controller, { now: () => time, provider: { async run({ tools }) {
    const report = await tools.recovery_status.call({});
    assert.equal(report.draft.id, draftId); assert.equal(report.draft.valid, true);
    await assert.rejects(tools.seal_draft.call({ draftId: "wrong", snapshotId }), { code: "INVALID_COMMAND" });
    await assert.rejects(tools.inspect.call({ kind: "ship", id: "__proto__" }), { code: "INVALID_COMMAND" });
    await fleetFit(tools, { draftId, snapshotId });
    await tools.seal_draft.call({ draftId, snapshotId });
    return {};
  } } }).step();
  assert.equal(second.phase, "waiting");
  assert.deepEqual((await readJSON(path.join(f.controller, "state.json"))).draft.input.plan, original);
  assert.equal((await status(f.controller)).metrics.deployments, 1);
});
test("invalid validation diagnostics and their exact draft remain available after compaction or restart", async t => {
  const f = await fixture(t);
  const result = await playerRuntime(f.controller, { provider: { async run({ tools }) {
    await strategy(tools);
    const snapshotId = (await tools.situation.call({})).snapshotId;
    const plan = (await tools.inspect.call({ kind: "map", facet: "deployment" })).data.plan;
    plan.speed = 9999;
    const draft = await tools.draft_edit.call({ snapshotId, plan });
    await assert.rejects(tools.validate_draft.call({ draftId: draft.draftId, snapshotId }), { code: "INVALID_COMMAND" });
    const recovery = await tools.recovery_status.call({});
    assert.equal(recovery.rejected.action, "validate");
    assert.equal(recovery.draft.valid, false);
    await assert.rejects(tools.seal_draft.call({ draftId: recovery.draft.id, snapshotId }), { code: "INVALID_COMMAND" });
    return {};
  } } }).step();
  assert.equal(result.phase, "recovering");
  assert.equal((await readJSON(path.join(f.controller, "state.json"))).draft.valid, false);
});
test("a validated draft cannot be sealed at a different planning boundary", async t => {
  const f = await fixture(t), stateFile = path.join(f.controller, "state.json");
  const state = await readJSON(stateFile);
  state.draft = { id: "old-turn", valid: true, input: { phase: "orders", turn: 0, command: { duration: 600, groups: [] } } };
  await atomicJSON(stateFile, state);
  await playerRuntime(f.controller, { request: async (_url, options) => {
    assert.equal(options.method, "GET", "A stale draft must never reach the mutation transport.");
    return Response.json({ matchId: f.player.matchId, buildId: "fixture", side: "a", own: [], phase: "planning", turn: 1 });
  }, provider: { async run({ tools }) {
    await assert.rejects(tools.seal_draft.call({ draftId: "old-turn", snapshotId: "old-boundary" }), { code: "INVALID_COMMAND" });
    return {};
  } } }).step();
});
for (const tool of ["continue_orders", "seal_draft", "orders"]) {
  test(`G31 ${tool} returns the terminal concession when a held planning snapshot completes`, async t => {
    let completed = false, mutations = 0;
    const f = await compactController(t, { allowSubmissions: true, respond(url, options) {
      if (url.endsWith("/orders")) mutations++;
      if (completed && options.method === "GET") return Response.json({
        matchId: f.player.matchId, side: "a", buildId: "view-test", phase: "complete", turn: 7, time: 420, own: [],
        outcome: { winner: "a", reason: "concession", concededBy: "b" },
      });
    } });
    await f.step(async ({ tools }) => {
      const situation = await tools.situation.call({});
      let args = { snapshotId: situation.snapshotId, duration: 60 };
      if (tool === "seal_draft") {
        const draft = await tools.draft_edit.call({ snapshotId: situation.snapshotId, continue: ["a-1"] });
        await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: situation.snapshotId });
        args = { draftId: draft.draftId, snapshotId: situation.snapshotId };
      } else if (tool === "orders") args = { turn: situation.turn, command: { duration: 60, continue: ["a-1"], groups: [] } };
      completed = true;
      await assert.rejects(tools[tool].call(args), error => {
        const wire = require("../officer-context.cjs").toolError(error);
        assert.equal(wire.code, "INVALID_COMMAND");
        assert.equal(wire.terminal.completed, true);
        assert.equal(wire.terminal.phase, "complete");
        assert.equal(wire.terminal.reason, "concession");
        assert.equal(wire.terminal.time, 420);
        assert.equal(wire.terminal.result.result, "won");
        assert.match(wire.message, /opponent conceded/);
        assert.match(wire.recovery, /Do not retry orders.*debrief_request/);
        assert.equal(wire.next.tool, "debrief_request");
        assert.equal(wire.issues[0].code, "MATCH_COMPLETE");
        assert.ok(Buffer.byteLength(JSON.stringify(wire)) < 4096);
        return true;
      });
      return {};
    });
    assert.equal(mutations, 0);
    assert.equal((await readJSON(path.join(f.controller, "state.json"))).pending, null);
  });
}
test("G31 a terminal race after submission reconciles rejection once without resending orders", async t => {
  let completed = false, mutations = 0, receipts = 0;
  const f = await compactController(t, { respond(url, options) {
    if (url.endsWith("/orders")) {
      mutations++; completed = true;
      return Response.json({ code: "MATCH_COMPLETE", message: "Match ended." }, { status: 409 });
    }
    if (url.endsWith("/receipt")) { receipts++; return Response.json({ accepted: false }); }
    if (completed && options.method === "GET") return Response.json({
      matchId: f.player.matchId, side: "a", buildId: "view-test", phase: "complete", turn: 7, time: 420, own: [],
      outcome: { winner: "a", reason: "concession", concededBy: "b" },
    });
  } });
  await f.step(async ({ tools }) => {
    await assert.rejects(tools.orders.call({ turn: 0, command: { duration: 60, groups: [], continue: ["a-1"] } }), error => {
      assert.equal(error.terminal?.reason, "concession");
      assert.match(error.message, /opponent conceded/);
      return true;
    });
    return {};
  });
  assert.equal(mutations, 1);
  assert.equal(receipts, 1);
  assert.equal((await readJSON(path.join(f.controller, "state.json"))).pending, null);
});
test("lost accepted mutation response reconciles in the same model invocation without another deployment", async t => {
  const f = await fixture(t); let posts = 0, time = Date.now();
  const first = playerRuntime(f.controller, { provider: deployProvider, now: () => time,
    request: async (url, options) => {
      const response = await fetch(url, options);
      if (url.endsWith("/deploy")) { posts++; assert.equal(response.status, 200); throw new Error("Lost reply"); }
      return response;
    } });
  const reconciled = await first.step();
  assert.equal(reconciled.phase, "waiting");
  assert.equal((await status(f.controller)).pending, null);
  time += 60000;
  const second = playerRuntime(f.controller, { now: () => time, provider: { run() { assert.fail("Do not replay thinking while already sealed."); } },
    request: (url, options) => { if (url.endsWith("/deploy")) posts++; return fetch(url, options); } });
  assert.equal((await second.step()).phase, "waiting");
  assert.equal((await status(f.controller)).pending, null);
  assert.equal(posts, 1);
  assert.equal((await status(f.controller)).metrics.deployments, 1);
  assert.ok((await status(f.controller)).metrics.acpMs >= 0);
  const own = await (await fetch(`${f.player.url}/api/system/matches/${f.player.matchId}/receipt`, {
    method: "POST", headers: { Authorization: `Bearer ${f.game.players.b.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "deploy" }),
  })).json();
  assert.equal(own.accepted, false, "Opponent cannot query this player's receipt.");
});
test("a negative own receipt returns a not-accepted outcome without automatically retrying the mutation", async t => {
  let submissions = 0;
  const f = await compactController(t, { respond(url, options) {
    if (url.endsWith("/orders")) { submissions++; throw new Error("Connection lost before send"); }
    if (url.endsWith("/receipt")) return Response.json({ accepted: false });
  } });
  await f.step(async ({ tools }) => {
    await assert.rejects(tools.orders.call({ turn: 0, command: { groups: [] } }), error => {
      assert.equal(error.code, "INVALID_COMMAND"); assert.equal(error.acceptance, "not-accepted");
      assert.match(error.recovery, /own receipt.*not accepted/); return true;
    });
    assert.equal((await tools.recovery_status.call({})).uncertainSubmission, undefined);
    assert.ok(await tools.situation.call({}));
    return {};
  });
  assert.equal(submissions, 1);
  assert.equal((await readJSON(path.join(f.controller, "state.json"))).pending, null);
});
test("lost sealed orders reconcile across JSON field order without replaying a turn", async t => {
  const f = await fixture(t);
  await playerRuntime(f.controller, { provider: deployProvider }).step();
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${f.game.players.b.token}` };
  const route = `${f.player.url}/api/system/matches/${f.player.matchId}`;
  const b = await (await fetch(route, { headers })).json();
  assert.equal((await fetch(route + "/deploy", { method: "POST", headers, body: JSON.stringify({ plan: b.plan }) })).status, 200);
  let time = Date.now(), orders = 0;
  const runtime = playerRuntime(f.controller, { now: () => time,
    provider: { async run({ tools, prompt }) {
      const own = await tools.situation.call({});
      await tools.orders.call({ command: { groups: [], duration: 600,
        hold: [{ shipIds: own.orderCoverage.unaddressed, purpose: "Stand by for survey cue.", untilTurn: 1 }] },
        turn: JSON.parse(prompt.split("\n")[0]).turn, briefingDeferral: "No captain provider configured.",
        hypotheses: openingHypotheses });
      return {};
    } },
    request: async (url, options) => {
      const result = await fetch(url, options);
      if (url.endsWith("/orders")) { orders++; assert.equal(result.status, 200); throw new Error("Lost"); }
      return result;
    } });
  assert.equal((await runtime.step()).phase, "waiting");
  time += 60000;
  assert.equal((await runtime.step()).phase, "waiting");
  assert.equal((await status(f.controller)).pending, null);
  assert.equal(orders, 1);
  const bOwn = await (await fetch(route, { headers })).json();
  const sealed = await fetch(route + "/orders", { method: "POST", headers, body: JSON.stringify({ turn: 0,
    command: { groups: [], continue: bOwn.own.filter(ship => ship.alive).map(ship => ship.id), duration: 600 } }) });
  assert.equal(sealed.status, 200, await sealed.text());
  for (let i = 0; i < 600; i++) {
    const next = await (await fetch(route, { headers })).json();
    if (next.phase === "planning" && next.turn === 1 && !next.resolving) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  let seen;
  const next = playerRuntime(f.controller, { now: () => time, provider: { async run({ tools, prompt }) {
    seen = { prompt, situation: await tools.situation.call({}) };
    throw Object.assign(new Error("stop"), { code: "CAPTAIN_ABORTED" });
  } } });
  await next.step();
  assert.equal(JSON.parse(seen.prompt.split("\n")[0]).turn, 1);
  assert.equal(seen.situation.sameAsTurnPrompt, JSON.parse(seen.prompt.split("\n")[0]).snapshotId);
  assert.equal(seen.situation.acceptedReceipt, undefined, "The same-snapshot prompt already carries this receipt.");
  const actionState = seen.prompt.split("\n").find(line => line.startsWith("Own action state: "));
  const receipt = JSON.parse(actionState.slice("Own action state: ".length)).lastAccepted;
  const { action, turn, boundaryTime, reconciled } = receipt;
  assert.deepEqual({ action, turn, boundaryTime, reconciled },
    { action: "orders", turn: 0, boundaryTime: 0, reconciled: true });
  assert.match(receipt.message, /^Your turn-0 orders were accepted at boundary t=0 s \(own receipt confirmed/);
  assert.doesNotMatch(receipt.message, /\bresend (it|them|this)\b/i);
  assert.match(seen.prompt, /Your turn-0 orders were accepted at boundary t=0 s/);
});
test("retryable model failures preserve the controller; operator pause and resume do not change the match", async t => {
  const f = await fixture(t); let time = Date.now();
  const runtime = playerRuntime(f.controller, { now: () => time, provider: { async run() {
    throw Object.assign(new Error("upstream"), { code: "CAPTAIN_RESPONSE", rpcCode: -32603 });
  } } });
  assert.equal((await runtime.step()).phase, "recovering");
  assert.equal(await readJSON(path.join(f.controller, "debrief.json"), true), null);
  await control(f.controller, { paused: true });
  assert.equal((await runtime.step()).phase, "paused");
  await control(f.controller, { paused: false });
  assert.equal((await playerRuntime(f.controller, { provider: deployProvider }).step()).phase, "waiting");
  assert.equal(recovery({ code: "CAPTAIN_RESPONSE", rpcCode: -32602 }), "blocked");
  assert.equal(recovery({ code: "PLAYER_HTTP", httpStatus: 503 }), "recovering");
  assert.equal(recovery({ code: "PLAYER_HTTP", httpStatus: 401 }), "blocked");
});
test("commander configuration diagnostics block operator repair instead of transport retry", async t => {
  const f = await fixture(t), error = require("../officer-sdk.cjs").sdkError({
    response: { status: 400 }, message: "Invalid schema for function 'game-draft_edit' token=SECRET",
  });
  const result = await playerRuntime(f.controller, { provider: { async run() { throw error; } } }).step();
  assert.equal(result.phase, "blocked");
  assert.equal(result.nextAttemptAt, 0);
  assert.equal(result.lastError.code, "CAPTAIN_CONFIGURATION");
  assert.deepEqual(result.lastError.diagnostic, { category: "configuration" });
  assert.doesNotMatch(JSON.stringify(result.lastError), /SECRET|game-draft_edit/);
  assert.equal(recovery({ code: "CAPTAIN_TRANSPORT", diagnostic: { category: "configuration" } }), "blocked");
  for (const category of ["dns", "connectivity", "timeout", "unknown"])
    assert.equal(recovery({ code: "CAPTAIN_TRANSPORT", diagnostic: { category } }), "recovering");
});
test("ACP invalid function schema rejection keeps provider prose private and blocks recovery", async t => {
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".acp-schema-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const launch = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null;
    child.kill = () => { if (child.exitCode === null) { child.exitCode = 0; child.emit("exit", 0); } };
    child.stdin = new Writable({ write(data, _encoding, done) {
      const m = JSON.parse(data);
      let result;
      if (m.method === "initialize") result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
      else if (m.method === "session/new") result = { sessionId: "same-schema-session" };
      else if (m.method === "session/set_config_option")
        result = { configOptions: [{ id: m.params.configId, currentValue: m.params.value }] };
      const response = m.method === "session/prompt" ? { error: { code: -32603,
        message: "Provider HTTP 400: Invalid schema for function 'game-draft_edit'. https://provider.example token=SECRET" } } :
        { result };
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...response }) + "\n");
      done();
    } });
    return child;
  };
  const provider = copilotACP({ model: "test", namespace: "game", agentFile: path.join(__dirname, "../.github/agents/cbeams-player.md"),
    sessionDirectory: path.join(dir, "session"), launch });
  t.after(() => provider.close());
  await assert.rejects(provider.run({ mode: "commander", prompt: "Plan.", publicBriefing: "Own public rules.",
    tools: { inspect: { description: "Inspect own evidence.", inputSchema: { type: "object", properties: {} },
      call: async () => ({ own: true }) } } }, { signal: AbortSignal.timeout(5000) }), error => {
    assert.equal(error.code, "CAPTAIN_CONFIGURATION");
    assert.deepEqual(error.diagnostic, { category: "configuration" });
    assert.equal(recovery(error), "blocked");
    assert.doesNotMatch(error.message + JSON.stringify(error), /SECRET|https:|provider\.example|game-draft_edit/);
    return true;
  });
  assert.equal((await readJSON(path.join(dir, "session/session.json"))).sessionId, "same-schema-session");
});
test("experiment expiry creates offline closeout without game I/O; normal controllers have no deadline", async t => {
  const f = await fixture(t), future = Date.now() + 60000;
  assert.equal((await status(f.controller)).control.playDeadline, null);
  await control(f.controller, { playDeadline: new Date(future).toISOString(), debriefDeadline: new Date(future + 300000).toISOString() });
  let requestSeen;
  const result = await playerRuntime(f.controller, { now: () => future + 1, request() { assert.fail("No post-deadline game I/O."); },
    provider: { async run({ tools }) {
      assert.equal(tools.orders, undefined);
      requestSeen = await tools.debrief_request.call({});
      throw Object.assign(new Error("temporary"), { code: "CAPTAIN_TRANSPORT" });
    } } }).step();
  assert.equal(requestSeen.evidence.terminalReason, "experiment_budget");
  assert.match(requestSeen.context.reason, /wall-clock/);
  assert.equal(result.phase, "recovering", "A failed debrief connection is resumable.");
});
for (const kind of ["accepted", "uncertain", "rejected"]) test(`expiry explains ${kind} final seal from durable own records without I/O`, async t => {
  const f = await compactController(t), stateFile = path.join(f.controller, "state.json");
  const own = { matchId: f.player.matchId, side: "a", phase: "planning", turn: 8, time: 1200,
    submitted: true, resolving: true, own: [], timeLimit: 21600, timeRemaining: 20400 };
  await atomicJSON(path.join(f.controller, "observation.json"), own);
  const old = await readJSON(stateFile), receipt = { action: "orders", turn: 8, hash: "own-receipt" };
  await atomicJSON(stateFile, { ...old, lastReceipt: receipt,
    ...(kind === "uncertain" ? { pending: { action: "orders", body: { turn: 9 }, hash: "uncertain" } } : {}),
    ...(kind === "rejected" ? { lastSubmission: { action: "orders", turn: 9, status: "not-accepted" } } : {}) });
  await control(f.controller, { playDeadline: new Date(Date.now() - 1).toISOString(),
    debriefDeadline: new Date(Date.now() + 300000).toISOString() });
  await f.step(async ({ tools, prompt }) => {
    const request = await tools.debrief_request.call({});
    assert.equal(request.evidence.terminalReason, "experiment_budget");
    const submission = request.context.lastSubmission;
    assert.equal(submission.status, kind === "accepted" ? "accepted" : kind === "rejected" ? "not-accepted" : "unknown");
    assert.equal(submission.execution, kind === "accepted" ? "pending/draining" : "unknown");
    assert.match(prompt, /wall-clock/);
    assert.ok(prompt.includes(JSON.stringify(request.context)));
    assert.equal(request.evidence.lastKnown.timeRemaining, 20400);
    return {};
  });
  assert.equal(f.requests.length, 0);
});
test("private storage rejects concurrent owners and keeps lock failures non-destructive", async t => {
  const f = await fixture(t), release = await lock(f.controller);
  await assert.rejects(lock(f.controller), { code: "STORE_LOCKED" });
  await release();
  const again = await lock(f.controller); await again();
  await atomicJSON(path.join(f.controller, "process.lock"), { pid: 2147483647, id: "exited-process" });
  const recovered = await lock(f.controller); await recovered();
});
test("gameplay expiry during a model operation advances to offline debrief rather than remaining paused", async t => {
  const f = await fixture(t); let time = Date.now();
  await control(f.controller, { playDeadline: new Date(time + 1000).toISOString(),
    debriefDeadline: new Date(time + 301000).toISOString() });
  const runtime = playerRuntime(f.controller, { now: () => time, provider: { async run() {
    time += 2000; throw Object.assign(new Error("deadline cancellation"), { code: "CAPTAIN_ABORTED" });
  } } });
  assert.equal((await runtime.step()).phase, "ready");
  let sawDebrief = false;
  await playerRuntime(f.controller, { now: () => time, request() { assert.fail("No gameplay after expiry."); },
    provider: { async run({ tools }) {
      sawDebrief = !!tools.debrief_request;
      throw Object.assign(new Error("retry later"), { code: "CAPTAIN_TRANSPORT" });
    } } }).step();
  assert.equal(sawDebrief, true);
});
test("parallel and late tool requests cannot leave stale activity or write after the controller step", async t => {
  const f = await fixture(t);
  const runtime = playerRuntime(f.controller, { provider: { async run({ tools }) {
    await Promise.all([tools.situation.call({}), tools.inspect.call({ kind: "map" })]);
    await strategy(tools);
    const own = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId: own.snapshotId });
    await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: own.snapshotId });
    await fleetFit(tools, draft);
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: own.snapshotId });
    tools.situation.call({}).catch(() => {});
    return {};
  } }, request: async (url, options) => {
    if (options.method === "GET") await new Promise(resolve => setTimeout(resolve, 25));
    return fetch(url, options);
  } });
  await runtime.step();
  assert.equal((await status(f.controller)).activity, null);
  const saved = await fs.readFile(path.join(f.controller, "state.json"), "utf8");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(await fs.readFile(path.join(f.controller, "state.json"), "utf8"), saved);
  assert.equal((await status(f.controller)).metrics.deployments, 1);
});
test("restart revalidates the private credential origin before any request", async t => {
  const f = await fixture(t);
  await atomicJSON(path.join(f.controller, "player.json"), { ...f.player, url: "https://example.com" });
  const result = await playerRuntime(f.controller, { request() { assert.fail("Never send credentials to another origin."); } }).step();
  assert.equal(result.phase, "blocked");
  assert.equal(result.lastError.code, "PLAYER_CONFIGURATION");
});
test("the pinned HTTPS origin retains its mount for SYSTEM and pattern requests and fails closed on restart", async t => {
  const url = "https://cbeams.example/cbeams", patternReadCapability = "p".repeat(32);
  const patternURL = `${url}/api/patterns?limit=2`, seen = [];
  const f = await compactController(t, {
    settings: { allowRemoteOrigin: "https://CBEAMS.example:443/" },
    playerOverrides: { url, patternReadCapability }, observationOverrides: { patternSorties: true },
    respond(url, options) {
      seen.push([url, options.headers.Authorization, options.redirect]);
      if (url === patternURL) return Response.json({ rows: [], count: 0, next: null });
    },
  });
  assert.equal((await status(f.controller)).allowRemoteOrigin, "https://cbeams.example");
  let patterns;
  await f.step(async ({ tools }) => { patterns = await tools.list_patterns.call({ limit: 2 }); return {}; });
  assert.equal(patterns.count, 0);
  assert.deepEqual(seen, [
    [`${url}/api/system/matches/${f.player.matchId}`, `Bearer ${f.player.token}`, "error"],
    [patternURL, `Bearer ${patternReadCapability}`, "error"],
  ]);
  await atomicJSON(path.join(f.controller, "player.json"), { ...f.player, url: "https://evil.example/cbeams" });
  const result = await f.step(() => assert.fail("Never invoke the provider for a changed origin."));
  assert.equal(result.phase, "blocked");
  assert.equal(result.lastError.code, "PLAYER_CONFIGURATION");
  assert.equal(seen.length, 2, "Neither private credential was sent after tampering.");
});
test("initialization rejects invalid HTTPS origin pins", async t => {
  for (const allowRemoteOrigin of ["http://cbeams.example", "https://cbeams.example/cbeams", "https://cbeams.example/..",
    "https://user@cbeams.example", "https://cbeams.example/?", "https://cbeams.example/#"]) {
    const url = `${new URL(allowRemoteOrigin).origin}/cbeams`;
    await assert.rejects(compactController(t, { settings: { allowRemoteOrigin }, playerOverrides: { url } }),
      { code: "PLAYER_CONFIGURATION" });
  }
});
test("a pinned origin does not permit unsafe mount paths", async t => {
  const allowRemoteOrigin = "https://cbeams.example";
  for (const suffix of ["/cbeams/../admin", "/cbeams//admin", "/cbeams%2Fadmin", "/cbeams\n/admin", "/cbeams?debug"]) {
    await assert.rejects(compactController(t, { settings: { allowRemoteOrigin },
      playerOverrides: { url: allowRemoteOrigin + suffix } }), { code: "PLAYER_CONFIGURATION" });
  }
});
test("schema-heavy native ACP tasks have no separate admission or host-driven compaction", async t => {
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".acp-startup-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let compactions = 0, missions = 0, launches = 0, loads = 0;
  const launch = (_command, args) => {
    const invocation = ++launches;
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null;
    child.kill = () => { if (child.exitCode === null) { child.exitCode = 0; child.emit("exit", 0); } };
    const emit = value => child.stdout.write(JSON.stringify(value) + "\n");
    const update = value => emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fresh-session", update: value } });
    child.stdin = new Writable({ write(data, _encoding, done) {
      Promise.resolve().then(async () => {
        const m = JSON.parse(data);
        const reply = result => emit({ jsonrpc: "2.0", id: m.id, result });
        if (m.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
        else if (m.method === "session/new") {
          update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] });
          reply({ sessionId: "fresh-session" });
        } else if (m.method === "session/load") {
          loads++; assert.equal(m.params.sessionId, "fresh-session");
          update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] });
          reply({});
        } else if (m.method === "session/set_config_option")
          reply({ configOptions: [{ id: m.params.configId, currentValue: m.params.value }] });
        else if (m.method === "session/prompt") {
          const text = m.params.prompt[0].text;
          if (text === "/compact") compactions++;
          else if (text === "Public game rules and resources.") {
            assert.doesNotMatch(text, /READY|handshake|initialization|acknowledge/i);
          } else {
            missions++;
            if (invocation === 2) {
              const config = JSON.parse(await fs.readFile(args[args.indexOf("--additional-mcp-config") + 1].slice(1), "utf8")).mcpServers.ship;
              for (let i = 0; i < 6; i++) {
                const response = await (await fetch(config.url, { method: "POST",
                  headers: { ...config.headers, "Content-Type": "application/json" },
                  body: JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: "tools/call",
                    params: { name: "inspect", arguments: {} } }),
                })).json();
                assert.equal(response.result.isError, undefined);
                const value = JSON.parse(response.result.content[0].text);
                assert.equal(value.evidence.length, 8000);
                assert.equal(value.compacted, undefined);
              }
            }
          }
          update({ sessionUpdate: "usage_update", used: invocation === 1 ? 16875 : text === "/compact" ? 20000 : 40000, size: 272000 });
          reply({ stopReason: "end_turn" });
        }
      }).then(() => done(), error => done(error));
    } });
    return child;
  };
  const provider = copilotACP({ model: "fixture-model", agentFile: path.join(__dirname, "../.github/agents/cbeams-player.md"),
    sessionDirectory: dir, launch, limits: { windowTokens: 1000000, inputTokens: 872000,
      outputTokens: 128000, framingTokens: 32768, source: "test catalogue" } });
  t.after(() => provider.close());
  const input = { publicBriefing: "Public game rules and resources.", prompt: "Play one decision.", tools: { inspect: { description: "Complete typed static schema.", resultBytes: 16384,
    inputSchema: { type: "object", properties: {}, additionalProperties: false, description: "x".repeat(57000) },
    call: async () => ({ evidence: "x".repeat(8000) }) } } };
  const result = await provider.run(input, { signal: AbortSignal.timeout(5000) });
  assert.equal(result.metadata.context.nativeManaged, true);
  assert.equal(result.metadata.nativeUsage.used, 16875);
  assert.equal(compactions, 0);
  assert.equal(missions, 1);
  await provider.close();
  const resumed = await provider.run(input, { signal: AbortSignal.timeout(5000) });
  assert.equal(compactions, 0);
  assert.equal(loads, 1);
  assert.equal(missions, 2);
  assert.equal(resumed.metadata.sessionId, result.metadata.sessionId);
  assert.equal(resumed.metadata.toolCalls.length, 6);
  assert.equal(resumed.metadata.context.nativeManaged, true);
  await provider.close();
});
test("persistent commander prompt front-loads the same actionable warnings as detailed situation without altering orders", async t => {
  const own = { id: "a-1", alive: true, layer: 0, x: 0, y: 0, vx: 0, vy: 0, flight: { mode: "coast" },
    systems: { laser: { enabled: true, mode: "auto" }, sensor: { mode: "off", active: false } },
    inventory: [{ id: "drive", type: "drive", hp: 10 }, { id: "laser", type: "laser", hp: 10 },
      { id: "sensor", type: "sensor", hp: 10 }, { id: "warhead", type: "warhead", hp: 10 }] };
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: { own: [own],
    contacts: [], rules: { version: 21 }, world: { hiddenEnemy: "never-in-prompts" } } });
  f.setEpoch(1);
  await f.step(async ({ tools, prompt, publicBriefing }) => {
    const briefing = JSON.parse(prompt.split("\n")[0]), situation = await tools.situation.call({});
    assert.equal(situation.sameAsTurnPrompt, briefing.snapshotId);
    assert.equal(situation.mustSee, undefined, "The same-snapshot prompt already carries this warning.");
    assert.equal(situation.decisionBrief, undefined);
    for (const key of ["acceptedReceipt", "sites", "captainCoverage", "score", "ownLosses"])
      assert.equal(situation[key], undefined, key);
    assert.doesNotMatch(publicBriefing, /"objectiveRules":/);
    const detailed = await tools.inspect.call({ kind: "board", facet: "briefing" });
    assert.equal(detailed.data.decisionBrief.weapons.currentBlockers.total, 1);
    assert.match(detailed.data.decisionBrief.weapons.rangeRecovery.options[0], /sensor.*off\/passive.*action:'sensor'/);
    assert.match(detailed.data.decisionBrief.payloads.rules, /standing strike intent.*not bearing-only homing/);
    assert.equal(briefing.decisionBrief.inspection, undefined);
    assert.ok(publicBriefing.includes(require("../system-player-run.cjs").playerBriefForPhase("planning")));
    assert.doesNotMatch(prompt, /never-in-prompts/);
    assert.equal(own.systems.sensor.active, false);
    const retained = await tools.continue_orders.call({ snapshotId: situation.snapshotId });
  });
  assert.equal((await status(f.controller)).metrics.decisions, 2, "retaining orders remains a normal explicit decision");
});
test("one-call continuation reviews hypotheses without demanding prose after material change", async t => {
  const ship = id => ({ id, alive: true, layer: 2, x: 0, y: 0, flight: { mode: "coast" },
    inventory: [{ id: `${id}:drive`, hp: 10, type: "drive" }] });
  const reserve = ship("a-2"), own = [ship("a-1"), reserve], observationOverrides = { own, contacts: [] };
  const f = await compactController(t, { allowSubmissions: true, observationOverrides });
  f.setEpoch(1);
  const snapshot = prompt => JSON.parse(prompt.split("\n")[0]);
  const continued = async ({ tools, prompt }) => {
    await tools.continue_orders.call({ snapshotId: snapshot(prompt).snapshotId });
    return {};
  };
  assert.equal((await f.step(continued)).lastReceipt.turn, 1);
  own[0] = { ...own[0], alive: false };
  observationOverrides.hypotheses = openingHypotheses;
  f.setEpoch(2);
  const after = await f.step(async ({ tools, prompt }) => {
    const b = snapshot(prompt), before = f.requests.filter(x => x === "POST").length;
    assert.equal(b.decisionBrief.mustSee.code, "MATERIAL_CHANGE_REVIEW");
    await assert.rejects(tools.orders.call({ snapshotId: b.snapshotId, continueRest: true,
      changes: [{ hulls: ["a-2"], actions: [{ action: "burn", heading: 0, power: .1, duration: 30 }] }] }),
      error => error.issues?.[0]?.code === "HYPOTHESES_REVIEW_REQUIRED");
    const retainReason = "The remaining ship will wait for survey data. ".repeat(6).trim();
    await assert.rejects(tools.continue_orders.call({ snapshotId: b.snapshotId, retainReason }),
      error => error.issues?.[0]?.code === "HYPOTHESES_REVIEW_REQUIRED" &&
        error.issues[0].changes[0].shipIds.includes("a-1"));
    assert.equal(f.requests.filter(x => x === "POST").length, before, "rejection did not validate or seal");
    await tools.continue_orders.call({ snapshotId: b.snapshotId, retainReason, hypothesesStill: true });
    return {};
  });
  assert.equal(after.lastReceipt.turn, 2, JSON.stringify(after.lastError));
  assert.match(after.lastReceipt.decisionNotes.retainReason, /^The remaining ship/);
  assert.ok(after.lastReceipt.decisionNotes.retainReason.length > 240);
  assert.equal(after.lastReceipt.decisionNotes.hypothesesStill, true);
  f.setEpoch(3);
  assert.equal((await f.step(continued)).lastReceipt.turn, 3);
});

test("inline coverage rejection offers one explicit retry preserving the edited hull", async t => {
  const own = ["a-1", "a-2", "a-3"].map(id => ({ id, alive: true, layer: 2, x: 0, y: 0,
    flight: { mode: "coast" }, inventory: [{ id: `${id}:drive`, hp: 10, type: "drive" }] }));
  const snapshot = { own, contacts: [] };
  let submissions = 0;
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: snapshot, respond: async (url, opts) => {
    if (!url.endsWith("/orders")) return;
    submissions++;
    const { command } = JSON.parse(opts.body);
    if (submissions === 1) return Response.json({ code: "INVALID_COMMAND", message: "Some hulls were not addressed.",
      issues: ["a-2", "a-3"].map(shipId => ({ code: "SHIP_UNADDRESSED", shipId, path: "continue" })) }, { status: 400 });
    assert.deepEqual(command.continue, ["a-2", "a-3"]);
    assert.deepEqual(command.groups, [{ shipIds: ["a-1"], flight: { mode: "coast" } }]);
  } });
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    let retry;
    await assert.rejects(tools.orders.call({ snapshotId, changes: [
      { hulls: ["a-1"], actions: [{ action: "coast" }] },
    ] }), error => {
      assert.deepEqual(error.fields.unaddressedHullIds, ["a-2", "a-3"]);
      assert.match(error.recovery, /continueRest:true/);
      retry = error.correctiveCall;
      return true;
    });
    assert.equal(submissions, 1, "the proposed repair is not automatically sent");
    assert.equal((await tools[retry.tool].call(retry.arguments)).sealed, true);
  });
  assert.equal(submissions, 2, JSON.stringify(result.lastError));
});

test("commander inspects private wake rules and seals only a wake patch with continueRest", async t => {
  const S = require("../system-model.js"), WakeRules = require("../wake-rules.js");
  const w = S.create(1573, 12, { decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    S.deploy(w, side, plan);
  }
  const view = S.observe(w, "a"), shipId = view.own[0].id;
  const wakeRules = { toggle: [{ id: "survey-evidence", enabled: true }] };
  let submitted;
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: view, respond(url, options) {
    if (url.endsWith("/orders")) {
      submitted = JSON.parse(options.body).command;
      S.validateSubmission(w, "a", submitted);
    }
  } });
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    assert.deepEqual((await tools.situation.call({})).wakes, { enabled: 13, disabled: 3, total: 16 });
    const { data } = await tools.inspect.call({ kind: "wakes", snapshotId });
    assert.deepEqual(data.wakeRules, WakeRules.defaultRules());
    assert.equal(data.midWindowWakesRemaining, 3);
    assert.equal(data.maxMidWindowWakes, 3);
    assert.equal(data.nextSyncAt, 600);
    assert.ok(data.catalog.events.some(row => row[0] === "survey-evidence"));
    assert.equal((await tools.orders.call({ snapshotId, continueRest: true, wakeRules })).sealed, true);
    return {};
  });
  assert.deepEqual(submitted?.wakeRules, wakeRules, JSON.stringify(result.lastError));
  assert.deepEqual(submitted.continue, [shipId]);
  assert.deepEqual(submitted.groups, []);
});
test("commander can stage successive wake edits without unstaging a bound sortie", async t => {
  const Play = require("../play-state.js"), WakeRules = require("../wake-rules.js");
  const matchId = require("node:crypto").randomUUID(), shipId = "a-1", draftId = "sortie-draft";
  const observation = { matchId, side: "a", buildId: "view-test", phase: "planning", turn: 1, time: 600,
    decisionCadence: "fixed-planning", commandLimits: { minDuration: 60, defaultDuration: 600, maxDuration: 600 },
    wakeRules: WakeRules.defaultRules() };
  const snapshotId = Play.snapshot(Play.commander(observation)), patternDetach = "0".repeat(24);
  const input = { phase: "orders", turn: 1, command: { duration: 600, groups: [], patternDetach } };
  const f = await compactController(t, { matchId, observationOverrides: observation });
  const stateFile = path.join(f.controller, "state.json");
  const state = await readJSON(stateFile);
  await atomicJSON(stateFile, { ...state, draft: { id: draftId, snapshotId, revision: 1, valid: false, input,
    hash: require("node:crypto").createHash("sha256").update(JSON.stringify(input)).digest("hex"), sortieShipIds: [shipId] } });
  const result = await f.step(async ({ tools }) => {
    const stage = wakeRules => tools.orders.call({ snapshotId, draftId, stage: true, wakeRules });
    const a = await stage({ add: [{ id: "my-wake", event: "flight-plan-complete", shipIds: [shipId] }] });
    const b = await stage({ toggle: [{ id: "my-wake", enabled: false }] });
    assert.equal(a.unstagedPattern ?? b.unstagedPattern, undefined);
    const { input: updated } = await tools.read_draft.call({ draftId, facet: "input" });
    assert.equal(updated.command.patternDetach, patternDetach);
    assert.deepEqual(updated.command.wakeRules.replace.at(-1), {
      id: "my-wake", event: "flight-plan-complete", shipIds: [shipId], enabled: false });
    return {};
  });
  assert.equal(result.lastError?.code, "PLAYER_INCOMPLETE", JSON.stringify(result.lastError));
  assert.deepEqual((await readJSON(stateFile)).draft.sortieShipIds, [shipId]);
});

for (const tool of ["continue_orders", "orders", "seal_draft"]) {
  test(`first-seal ${tool} repairs missing hypotheses and preserves unaffected orders`, async t => {
    const S = require("../system-model.js"), fixed = tool !== "continue_orders";
    const w = S.create(1573, 12, fixed ? { decisionCadence: "fixed-planning" } : {});
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
      plan.ships = plan.ships.slice(0, 3);
      for (const ship of plan.ships) ship.modules = { drive: 1, laser: 1 };
      S.deploy(w, side, plan);
    }
    const [existing, reserve, active] = w.ships.filter(s => s.side === "a");
    active.flight = { mode: "sequence", legs: [{ mode: "coast", duration: 180 }], startedAt: w.time };
    const hold = [{ shipIds: [existing.id], purpose: "Wait for the survey cue.", untilTurn: 3 }];
    const rollout = fixed ? { duration: 600, continueWindows: 2 } : { duration: 120 };
    const systems = { laser: { enabled: false } };
    const flight = { mode: "sequence", legs: [{ mode: "coast" }] };
    const reserveHold = { shipIds: [reserve.id], purpose: "Cover the arrival lane from reserve.", untilTurn: 2 };
    const extraHold = { shipIds: [active.id], purpose: "Review after the next transit cue.", untilTurn: 3 };
    const briefingDeferral = "No captain provider configured.";
    let submitted, submissions = 0, validations = 0;
    const observed = S.observe(w, "a");
    for (const ship of observed.own)
      ship.officerRouting = { available: { choice: false, conversation: false } };
    const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: observed,
      respond(url, options) {
        if (options.method !== "POST") return;
        const { command } = JSON.parse(options.body);
        S.validateSubmission(w, "a", command);
        if (url.endsWith("/validate")) validations++;
        if (url.endsWith("/orders")) { submitted = command; submissions++; }
      } });
    const result = await f.step(async ({ tools, prompt }) => {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      let args;
      if (tool === "continue_orders") args = { snapshotId, ...rollout, hold };
      if (tool === "orders") args = { turn: 0, command: { ...rollout, hold, continue: [active.id],
        groups: [{ shipIds: [reserve.id], systems, flight }] } };
      if (tool === "seal_draft") {
        const { draftId } = await tools.draft_edit.call({ snapshotId, hold, rollout, continue: [active.id],
          shipId: reserve.id, patch: { systems } });
        const { hash } = await tools.validate_draft.call({ snapshotId, draftId });
        args = { snapshotId, draftId, hash, validate: false, briefingDeferral };
      }
      let repair;
      await assert.rejects(tools[tool].call(args), error => {
        assert.deepEqual(error.issues.map(i => i.code), ["FIRST_SEAL_HYPOTHESES", "FIRST_SEAL_IDLE_TASK"]);
        assert.deepEqual(error.issues.at(-1).shipIds, [reserve.id]);
        repair = error.correctiveCall;
        return true;
      });
      assert.equal(submissions, 0);
      assert.equal(repair.tool, "orders");
      assert.deepEqual(Object.keys(repair.arguments), ["repairId"]);
      await assert.rejects(tools.orders.call({ repairId: repair.arguments.repairId }), error => {
        assert.ok(error.issues.some(issue => issue.code === "FIRST_SEAL_HYPOTHESES"));
        assert.equal(error.correctiveCall.arguments.repairId, repair.arguments.repairId);
        return true;
      });
      assert.equal(submissions, 0);
      await tools[repair.tool].call({ ...repair.arguments, hypotheses: openingHypotheses,
        hold: tool === "orders" ? [reserveHold, extraHold] : [reserveHold] });
    });
    assert.equal(result.lastReceipt?.turn, 0, JSON.stringify(result.lastError));
    assert.equal(submissions, 1);
    assert.equal(submitted.duration, rollout.duration);
    assert.equal(submitted.continueWindows, rollout.continueWindows);
    assert.deepEqual(submitted.hypotheses, openingHypotheses);
    assert.deepEqual(submitted.continue, tool === "orders" ? [] : [active.id]);
    assert.deepEqual(submitted.holdPurposes.find(entry => entry.shipIds.includes(existing.id)), hold[0]);
    assert.deepEqual(submitted.holdPurposes.find(entry => entry.shipIds.includes(reserve.id)), reserveHold);
    if (tool === "orders") assert.deepEqual(submitted.holdPurposes.find(entry => entry.shipIds.includes(active.id)), extraHold);
    if (fixed) assert.deepEqual(submitted.groups, [{ shipIds: [reserve.id], systems, ...(tool === "orders" ? { flight } : {}) }]);
    if (tool === "seal_draft") {
      assert.equal(validations, 2, "the validated draft is rechecked after adding the hold");
      assert.equal(result.lastReceipt.decisionNotes.briefingDeferral, briefingDeferral);
    }
  });
}

test("a large six-hull orders repair stays inline and seals canonical orders on the reserved final call", async t => {
  const S = require("../system-model.js"), w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 6);
    for (const ship of plan.ships) ship.modules = { drive: 2 };
    S.deploy(w, side, plan);
  }
  const ships = w.ships.filter(s => s.side === "a"), groups = ships.map(s => ({ shipIds: [s.id],
    captain: { ...s.captain.program, briefing: `${s.id}: Retain delivered awareness; withdraw if isolated. `.repeat(25).slice(0, 980) } }));
  const command = { groups, duration: 120, hypotheses: openingHypotheses };
  assert.ok(Buffer.byteLength(JSON.stringify(command)) > 4096);
  assert.equal(S.validateSubmission(w, "a", command).valid, true);
  let checked = false;
  const submissions = [], f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: S.observe(w, "a"),
    respond(url, options) {
      if (!url.endsWith("/orders")) return;
      const { command } = JSON.parse(options.body);
      assert.equal(S.validateSubmission(w, "a", command).valid, true);
      submissions.push(command);
    } });
  const result = await f.step(async ({ tools }) => {
    const { snapshotId } = await tools.situation.call({});
    const bridge = await serveTools(tools, undefined, 2);
    const invoke = async (name, args) => {
      const response = await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      return (await response.json()).result;
    };
    try {
      const rejection = await invoke("orders", { snapshotId, duration: 120, hypotheses: openingHypotheses,
        changes: groups.map(({ shipIds: hulls, captain }) => ({ hulls, actions: [{ action: "captain", program: { briefing: captain.briefing } }] })) });
      assert.equal(rejection.isError, true);
      const text = rejection.content[0].text, verdict = JSON.parse(text);
      assert.ok(Buffer.byteLength(text) < 4096);
      assert.equal(verdict.resultId, undefined);
      assert.equal(verdict.remainingToolCalls, 1);
      assert.equal(verdict.remainingNonCompletionCalls, 0);
      assert.deepEqual(verdict.issues.map(i => [i.code, i.shipIds]), [["FIRST_SEAL_IDLE_TASK", ships.map(s => s.id)]]);
      assert.deepEqual(Object.keys(verdict.correctiveCall.arguments), ["repairId"]);
      assert.equal(verdict.correctiveCall.tool, "orders");
      assert.equal(submissions.length, 0);
      const blocked = await invoke("read_context_result", { resultId: "unused" });
      assert.equal(JSON.parse(blocked.content[0].text).code, "CAPTAIN_TOOL_BUDGET");
      const newHold = { shipIds: [ships[0].id], purpose: "Hold until our first contact review.", untilTurn: 2 };
      const sealed = await invoke(verdict.correctiveCall.tool, { ...verdict.correctiveCall.arguments, hold: [newHold] });
      assert.equal(JSON.parse(sealed.content[0].text).sealed, true);
      const canonical = groups.map(({ shipIds, captain: { briefing } }) => ({ shipIds, briefing }));
      assert.deepEqual(submissions, [{ ...command, groups: canonical, continue: [], hold: ships.map(s => s.id),
        holdPurposes: [{ shipIds: ships.slice(1).map(s => s.id), ...verdict.issues[0].change }, newHold] }]);
      checked = true;
    } finally { await bridge.close(); }
  });
  assert.ok(checked, JSON.stringify(result.lastError));
  assert.equal(result.lastReceipt?.turn, 0, JSON.stringify(result.lastError));
});

for (const change of ["draft revision", "planning boundary"]) {
  test(`retained orders repair cannot confirm after a changed ${change}`, async t => {
    const f = await compactController(t, { opening: true });
    let checked = false;
    const result = await f.step(async ({ tools, prompt }) => {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const { draftId } = await tools.draft_edit.call({ snapshotId, continue: ["a-1"] });
      let repair;
      await assert.rejects(tools.orders.call({ turn: 0, command: { continue: ["a-1"] } }), error => {
        repair = error.correctiveCall;
        assert.ok(error.issues.some(i => i.code === "FIRST_SEAL_HYPOTHESES"));
        return true;
      });
      if (change === "draft revision") await tools.draft_edit.call({ snapshotId, draftId, rollout: { duration: 120 } });
      else f.setEpoch(1);
      await assert.rejects(tools.orders.call(repair.arguments), error => error.issues?.[0]?.code === "STALE_ORDERS_REPAIR");
      checked = true;
    });
    assert.ok(checked, JSON.stringify(result.lastError));
    assert.ok(!f.requests.includes("POST"));
  });
}

test("a real staged captain briefing can coexist with a purposeful reserve on the first seal", async t => {
  let command;
  const f = await compactController(t, { opening: true, allowSubmissions: true, respond(url, options) {
    if (url.endsWith("/orders")) command = JSON.parse(options.body).command;
  } });
  const result = await f.step(async ({ tools }) => {
    const { snapshotId } = await tools.situation.call({});
    const { draftId } = await tools.set_captain_orders.call({ snapshotId, ships: ["a-1"],
      briefing: "Watch the approach, retain delivered awareness and leave if pressed." });
    await assert.rejects(tools.seal_draft.call({ snapshotId, draftId, validate: true, hypotheses: openingHypotheses }), error =>
      error.issues.length === 1 && error.issues[0].code === "FIRST_SEAL_IDLE_TASK");
    await tools.draft_edit.call({ snapshotId, draftId, hold: [{ shipIds: ["a-1"], purpose: "Wait for first survey cue.", untilTurn: 2 }] });
    await tools.seal_draft.call({ snapshotId, draftId, validate: true, hypotheses: openingHypotheses });
  });
  assert.equal(result.lastReceipt?.turn, 0, JSON.stringify(result.lastError));
  assert.match(command.groups[0].briefing, /Watch the approach/);
  assert.equal(command.holdPurposes[0].untilTurn, 2);
});
test("ordinary orders install inline captain presets, responses, metered doctrines and MD-1 without the editor", async t => {
  const S = require("../system-model.js"), C = require("../captain-model.js"), Orders = require("../captain-orders.js");
  const world = S.create(1573, 73);
  for (const side of ["a", "b"]) {
    const plan = S.observe(world, side).plan;
    plan.speed = 0;
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, shield: 1, sensor: 1 };
    S.deploy(world, side, plan);
  }
  const ship = world.ships[0];
  ship.systems.sensor.active = false;
  const { own } = S.observe(world, "a");
  let command;
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: { own },
    respond(url, options) {
      assert.ok(!url.endsWith("/compile"), "inline authoring never invokes the prose compiler");
      if (url.endsWith("/orders")) command = JSON.parse(options.body).command;
    } });
  const result = await f.step(async ({ tools, readTools }) => {
    assert.equal(readTools().edit_program, undefined);
    const { snapshotId } = await tools.situation.call({});
    await tools.orders.call({ snapshotId, continueRest: true,
      changes: [{ hulls: [ship.id], actions: [{ action: "coast" }, { action: "captain", program: {
        presets: [{ name: "hold-site" }],
        responses: [{ id: "listen-on-damage", when: "damage", minHpLoss: 1, description: "Listen under fire.",
          orders: { systems: { sensor: { active: true } } } }],
        doctrines: [{ id: "listen", source: "s => ({systems:{sensor:{active:true}}})", fuel: 200 }],
        doctrine: "listen", doctrineDwellSeconds: 10,
        watch: { options: [{ id: "listen", label: "Listen", chooseWhen: "Always", doctrine: "listen" }],
          wakeWhen: [{ id: "damage", condition: { type: "hp-loss", amount: 1 } }] },
      } }] }] });
  });
  assert.ok(command, JSON.stringify(result.lastError));
  const program = command.groups[0].captain;
  assert.equal(Orders.needsCompile(program), false);
  assert.equal(program.preset, "hold-site");
  assert.ok(program.responses.some(row => row.id === "listen-on-damage"));
  assert.equal(program.watch.options[0].doctrine, "listen");
  assert.equal(program.doctrineDwellSeconds, 10);
  S.applyCommands(world, "a", command, { assess: false });
  await C.review(world, S, C.createRuntime({ strategy: C.algorithms }));
  assert.deepEqual(ship.captain.program.watch, program.watch);
  assert.equal(ship.systems.sensor.active, true, "the admitted doctrine runs against the hull at tactical review");
});
test("later seals can hold a reserve and continue untouched hulls without replacing staged orders", async t => {
  const ship = (id, hp = 10) => ({ id, alive: true, x: 0, y: 0, flight: { mode: "coast" },
    inventory: [{ id: `${id}:drive`, hp, type: "drive" }] });
  const sent = [], validation = [];
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: {
    own: [ship("a-1"), ship("a-2"), ship("a-3"), ship("a-4", 0), ship("a-5")], contacts: [],
  }, respond(url, options) {
    if (url.endsWith("/orders")) sent.push(JSON.parse(options.body).command);
    if (url.endsWith("/validate")) {
      const { command } = JSON.parse(options.body);
      validation.push(command);
      const unaddressed = ["a-2", "a-5"].filter(id => !command.continue?.includes(id) && !command.hold?.includes(id));
      if (unaddressed.length) return Response.json({ valid: false,
        issues: unaddressed.map(shipId => ({ code: "SHIP_UNADDRESSED", shipId, path: "continue" })) });
    }
  } });
  const result = await f.step(async ({ tools }) => {
    const { snapshotId } = await tools.situation.call({});
    const changes = [{ hulls: ["a-1"], actions: [{ action: "burn", heading: 0, power: .1, duration: 30 }] },
      { hulls: ["a-3"], actions: [{ action: "continue" }] }];
    const { draftId, hash } = await tools.orders.call({ snapshotId, stage: true, changes });
    const args = { draftId, snapshotId, hash };
    const review = await tools.validate_draft.call({ draftId, snapshotId });
    assert.equal(review.valid, false);
    assert.match(review.recovery, /seal_draft.*continueRest:true/);
    assert.deepEqual(review.next, { tool: "seal_draft", draftId, snapshotId, continueRest: true });
    const missing = await tools.seal_draft.call({ ...args, validate: true });
    assert.equal(missing.sealed, false);
    assert.ok(missing.byCode.some(row => row.code === "SHIP_UNADDRESSED"));
    assert.match(missing.recovery, /seal_draft.*continueRest:true/);
    assert.equal(sent.length, 0);
    await assert.rejects(tools.continue_orders.call({ snapshotId }), error =>
      error.issues[0].code === "DRAFT_HAS_EDITS" && /seal_draft.*continueRest:true/.test(error.recovery));
    await assert.rejects(tools.orders.call({ snapshotId, changes, continueRest: true }), error =>
      error.issues[0].code === "DRAFT_HAS_EDITS" && /replaceDraft:true.*continueRest:true/.test(error.recovery));
    await assert.rejects(tools.seal_draft.call({ ...args, hold: ["a-4"], continueRest: true }), error =>
      error.issues[0].code === "INVALID_OWN_SHIP");
    await assert.rejects(tools.seal_draft.call({ ...args, hold: ["a-1"], continueRest: true }), error =>
      error.issues[0].code === "ACKNOWLEDGEMENT_REPLACES_PATCH");
    await tools.seal_draft.call({ ...args, hold: [{ shipIds: ["a-5"], purpose: "Retain as reserve.", untilTurn: 3 }], continueRest: true });
    return {};
  });
  assert.equal(sent.length, 1, JSON.stringify(result.lastError));
  assert.deepEqual(sent[0].continue, ["a-3", "a-2"]);
  assert.deepEqual(sent[0].hold, ["a-5"]);
  assert.deepEqual(sent[0].holdPurposes, [{ shipIds: ["a-5"], purpose: "Retain as reserve.", untilTurn: 3 }]);
  assert.deepEqual(sent[0].groups, validation[0].groups);
  assert.deepEqual(sent[0], validation.at(-1));
});

test("closed commander orders stage and forecast scoped alternatives without changing the draft", async t => {
  const previewRequests = [];
  const f = await compactController(t, { respond(url, options) {
    if (!url.endsWith("/preview")) return;
    previewRequests.push(JSON.parse(options.body));
    return Response.json({ start: 1000, end: 1060, paths: [] });
  } });
  let verified = false;
  const result = await f.step(async ({ tools, readTools }) => {
    const { snapshotId } = await tools.situation.call({});
    assert.equal(tools.describe, undefined);
    assert.equal(readTools().edit_program, undefined);
    const stage = (action, other = {}) => tools.orders.call({ snapshotId, stage: true,
      changes: [{ hulls: ["a-1"], actions: [action] }], ...other });
    await assert.rejects(stage({ action: "burn", heading: 0, power: .1, durationSeconds: 30 }), error => {
      assert.equal(error.correctiveCall.tool, "orders");
      assert.equal(error.correctiveCall.arguments.changes[0].actions[0].duration, 30);
      assert.ok(error.issues.some(issue => issue.path.endsWith(".durationSeconds") && issue.allowedFields.includes("duration")));
      return true;
    });
    const { draftId, hash } = await stage({ action: "burn", heading: 0, power: .1, duration: 30 });
    const { branchId } = await stage({ action: "coast" }, { draftId, branch: "Retain momentum" });
    assert.equal((await tools.read_draft.call({ draftId })).hash, hash);
    await tools.preview_draft.call({ snapshotId, draftId, horizon: 60, alternatives: [branchId] });
    assert.deepEqual(previewRequests[0].alternatives[0].command.groups[0].flight, { mode: "coast" });
    await stage({ action: "burn", heading: 0, power: .2, duration: 30 }, { draftId });
    await assert.rejects(tools.preview_draft.call({ snapshotId, draftId, horizon: 60, alternatives: [branchId] }),
      error => error.issues[0].code === "FORECAST_BRANCH");
    await tools.open_program_editor.call({ snapshotId, draftId });
    assert.ok(readTools().edit_program);
    assert.deepEqual([...Object.keys(readTools())].filter(k => !Object.keys(tools).includes(k)), ["edit_program"]);
    verified = true;
    return {};
  });
  assert.ok(verified, JSON.stringify(result.lastError));
});
  test("one inline seal combines flight, sensor, hold-fire, briefAll with an override and purposeful reserve", async t => {
    const ship = (id, inventory, captain) => ({ id, alive: true, layer: 2, x: 0, y: 0, vx: 1, vy: 0,
      flight: { mode: "coast" }, systems: { sensor: { mode: "auto", active: false }, laser: { enabled: true } },
      inventory: inventory.map(type => ({ id: `${id}:${type}`, type, hp: 10 })), ...(captain ? { captain } : {}) });
    const Orders = require("../captain-orders.js");
    const first = ship("a-1", ["drive", "sensor", "laser"]);
    const program = Orders.compile({ briefing: "Old intent." }, first);
    first.captain = { program, fleetDirective: { program } };
    const ships = [first, ship("a-2", ["drive"]), ship("a-3", ["drive"]), ship("a-4", ["drive"])];
    const hypotheses = [{ claim: "The opposing fleet is waiting near a gateway.".padEnd(320, "x"),
      test: "Survey the approach.".padEnd(320, "x") }];
    const sent = [];
    const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own: ships },
      respond(url, options) { if (url.endsWith("/orders")) sent.push(JSON.parse(options.body)); } });
    const result = await f.step(async ({ tools, prompt }) => {
      const snapshotId = JSON.parse(prompt.split("\n")[0]).snapshotId;
      for (const field of ["claim", "test"]) await assert.rejects(tools.orders.call({ snapshotId, continueRest: true,
        hypotheses: [{ ...hypotheses[0], [field]: "x".repeat(321) }] }), error => error.issues[0].path.endsWith(`.${field}`));
      await assert.rejects(tools.orders.call({ snapshotId, continueRest: true,
        edits: [{ shipIds: ["b-1"], briefing: "Foreign hull." }] }), error => error.issues[0].code === "INVALID_OWN_SHIP");
      const accepted = await tools.orders.call({ snapshotId, briefAll: "Shared intent; report gateway evidence.", edits: [
        { shipIds: ["a-1"], briefing: "New intent; report evidence for or against the gateway hypothesis." },
        { shipIds: ["a-1"], patch: { systems: { laser: { enabled: false }, sensor: { mode: "fixed", active: true, heading: 1 } } } },
        { shipIds: ["a-2"], patch: { flight: { mode: "burn", heading: 0, power: .1, duration: 30 } } },
      ], hold: [{ shipIds: ["a-1", "a-3", "a-4"], purpose: "Reserve; review after the first window.", untilTurn: 1 }],
      continueRest: true, hypotheses });
      assert.ok(accepted.sealed);
      return {};
    });
    assert.equal(result.lastReceipt?.action, "orders", JSON.stringify(result.lastError));
    assert.equal(sent.length, 1);
    assert.equal(f.requests.filter(method => method === "POST").length, 1);
    const { groups, hold, hypotheses: saved } = sent[0].command;
    assert.equal(groups[0].captain, undefined);
    assert.equal(groups[0].briefing, "New intent; report evidence for or against the gateway hypothesis.");
    assert.deepEqual(groups[0].systems, { laser: { enabled: false }, sensor: { mode: "fixed", active: true, heading: 1 } });
    assert.equal(groups[1].flight.duration, 30);
    assert.deepEqual(groups.slice(1).flatMap(group => group.shipIds.map(() => group.briefing)),
      Array(3).fill("Shared intent; report gateway evidence."));
    assert.deepEqual(hold, ["a-1", "a-3", "a-4"]);
    assert.deepEqual(saved, hypotheses);
  });

const reviewShip = (id, fields = {}) => ({ id, alive: true, layer: 0, x: 0, y: 0, vx: 0, vy: 0,
  flight: { mode: "coast" }, systems: {},
  inventory: [{ id: `${id}:drive`, hp: 10, type: "drive" }, { id: `${id}:capture`, hp: 10, type: "capture" }],
  ...fields });
const failedCapture = shipId => ({ code: "PREDICTED_GOAL_TIMEOUT", shipId, legIndex: 0,
  gap: { field: "work", remaining: 100 }, message: "Excavation did not finish." });
const captureFlight = timeout => ({ mode: "sequence", legs: [{ mode: "capture", bodyId: "test-moon", timeout }] });
const forecastRejection = issues => Response.json({ code: "INVALID_COMMAND", error: "Forecast rejected.", issues }, { status: 400 });

test("commander inspect offers exact own-subject recovery for the recorded modules and orders reads", async t => {
  const ship = reviewShip("a-2", { flight: { mode: "burn", heading: 0, power: .5, duration: 60 } });
  const f = await compactController(t, { observationOverrides: { own: [reviewShip("a-1"), ship],
    events: [{ type: "warning", shipId: ship.id, time: 920 }, { type: "warning", shipId: "a-1", time: 925 }] } });
  let verified = false;
  const run = await f.step(async ({ tools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    assert.match(tools.inspect.description, /Use id for the subject.*shipId selects an own contact receiver or filters events/);
    assert.match(tools.inspect.inputSchema.properties.id.description, /own hull for orders.*physical module for modules/);
    assert.match(tools.inspect.inputSchema.properties.shipId.description, /For contact.*for events.*modules or orders use id/);
    const { ResultStore } = require("../officer-context.cjs");
    const bridge = await require("../officer-acp.cjs").serveTools(tools, signal, 16, new ResultStore());
    try {
      const inspect = async (args, isError = false) => {
        const { result } = await (await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "inspect", arguments: args } }) })).json();
        const payload = JSON.parse(result.content[0].text);
        assert.equal(!!result.isError, isError, JSON.stringify(payload));
        return payload;
      };
      for (const kind of ["modules", "orders"]) {
        const malformed = { kind, facet: "full", shipId: ship.id };
        const error = await inspect(malformed, true);
        assert.equal(error.code, "INVALID_COMMAND");
        assert.deepEqual(error.issues.map(i => [i.code, i.path]), [["DECISION_FIELD", "shipId"]]);
        assert.match(error.message, new RegExp(`Use id for the ${kind} subject`));
        assert.doesNotMatch(error.recovery, /recovery_status/);
        assert.deepEqual(error.correctiveCall, { tool: "inspect", arguments: { kind, facet: "full", id: ship.id } });
        const fixed = await inspect(error.correctiveCall.arguments);
        assert.equal(fixed.id, ship.id);
        if (kind === "modules") assert.deepEqual(fixed.data, ship.inventory);
        else assert.deepEqual(fixed.data.flight, ship.flight);
      }

      const malformed = { kind: "modules", facet: "full", shipId: ship.id };
      const bound = await inspect({ ...malformed, snapshotId, cursor: 1 }, true);
      assert.deepEqual(bound.correctiveCall?.arguments, { kind: "modules", facet: "full", snapshotId, cursor: 1, id: ship.id });
      assert.deepEqual((await inspect(bound.correctiveCall.arguments)).data, ship.inventory.slice(1));
      for (const patch of [{ id: "a-1" }, { shipId: "b-2" }, { shipId: ship.inventory[0].id }])
        assert.notEqual((await inspect({ ...malformed, ...patch }, true)).correctiveCall?.tool, "inspect");
      const stale = await inspect({ ...malformed, snapshotId: "expired" }, true);
      assert.equal(stale.issues[0].path, "snapshotId");
      assert.notEqual(stale.correctiveCall?.tool, "inspect");
      const mixed = await inspect({ ...malformed, since: 910 }, true);
      assert.equal(mixed.issues[0].path, "kind");
      assert.match(mixed.message, /Event filters apply only to events/);
      assert.notEqual(mixed.correctiveCall?.tool, "inspect");
      const filter = { kind: "events", facet: "full", shipId: ship.id, since: 910, until: 940 };
      assert.equal((await inspect(filter)).coverage.matchingRecords, 1);
      assert.equal((await inspect({ ...filter, since: 950 }, true)).issues[0].path, "since");
      assert.equal((await inspect({ kind: "contact", facet: "picture", shipId: ship.id })).kind, "contact");
      verified = true;
    } finally { await bridge.close(); }
  });
  assert.ok(verified, JSON.stringify(run.lastError));
  assert.ok(f.requests.every(method => method === "GET"));
});

test("preset conflicts recover through the live editor without sealing", async t => {
  const ship = reviewShip("a-1");
  ship.inventory.push({ id: "s1", type: "shield", hp: 10 }, { id: "l1", type: "laser", hp: 10 },
    { id: "r1", type: "sensor", hp: 10 });
  const f = await compactController(t, { observationOverrides: { own: [ship] } });
  let verified = false;
  const result = await f.step(async ({ tools, prompt, readTools }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const presets = ["hold-site", "shield-on-fire", { name: "range-the-shooter", params: { cooldown: 40 } }];
    const authority = { flightModes: [], systems: ["shield", "sensor"], moduleMissions: true, moduleSystems: ["shield"], amendOrders: true };
    const responses = [{ id: "manual", when: "damage", description: "Preserve this authored response.",
      orders: { systems: { shield: { enabled: true } } } }];
    const conflict = { snapshotId, hulls: [ship.id], program: { presets, authority, responses } };
    const check = (toolName, args) => readTools()[toolName].call(args).catch(error => {
      assert.equal(error.issues[0].code, "CAPTAIN_PRESET_CONFLICT", JSON.stringify(error.issues));
      const { tool, arguments: correction } = error.correctiveCall;
      assert.ok(readTools()[tool]);
      readTools()[tool].validate(correction);
      return error.correctiveCall;
    });
    const open = await check("orders", { snapshotId, stage: true, changes: [{ hulls: [ship.id],
      actions: [{ action: "captain", program: { presets } }] }] });
    assert.equal(open.tool, "open_program_editor");
    await tools[open.tool].call(open.arguments);
    const edit = await check("edit_program", conflict);
    assert.equal(edit.tool, "edit_program");
    assert.deepEqual(edit.arguments, { ...conflict, program: { ...conflict.program, presets: [presets[0], presets[2]] } });
    const staged = await readTools()[edit.tool].call(edit.arguments);
    assert.ok(staged.draftId);
    const { input } = await tools.read_draft.call({ draftId: staged.draftId, facet: "input" });
    const program = input.command.groups[0].captain;
    assert.deepEqual(program.authority, authority);
    assert.ok(program.responses.some(response => response.id === "manual"));
    assert.deepEqual(program.preset, [presets[0], presets[2].name]);
    verified = true;
  });
  assert.ok(verified, JSON.stringify(result.lastError));
  assert.ok(!f.requests.includes("POST"));
});

test("commander stages ordered topology and checks inline and authored missions against its projected hardware", async t => {
  const own = [reviewShip("a-1"), reviewShip("a-2")];
  own[0].inventory.push({ id: "l1", type: "laser", hp: 10 });
  own[1].inventory.push({ id: "s1", type: "shield", hp: 10 });
  const f = await compactController(t, { observationOverrides: { own } });
  let verified = false;
  const result = await f.step(async ({ tools, prompt, readTools }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const stage = (changes, draftId) => tools.orders.call({ snapshotId, stage: true, changes, ...(draftId ? { draftId } : {}) });
    const split = { action: "separate", shipId: "a-1", childId: "a-child", moduleIds: ["l1"] };
    const dock = { action: "dock", shipId: "a-child", targetId: "a-2" };
    const laser = { moduleId: "l1", kind: "laser", settings: { enabled: false } };
    const mission = (id, mission) => ({ hulls: [id], actions: [{ action: "module", mission }] });
    await assert.rejects(stage([mission("a-1", { ...laser, kind: "shield" })]), e => e.issues[0].code === "INVALID_OWN_MODULE");
    const { draftId } = await stage([{ actions: [split] }, mission("a-child", laser)]);
    await assert.rejects(stage([mission("a-1", laser)], draftId), e => e.issues[0].code === "INVALID_OWN_MODULE");
    await stage([{ actions: [dock] }], draftId);
    await tools.open_program_editor.call({ snapshotId, draftId });
    const edit = readTools().edit_program;
    const authored = { snapshotId, draftId, hulls: ["a-child"], program: { responses: [{ id: "hold-fire",
      when: "damage", description: "Hold fire on damage.", orders: { moduleMissions: [{ ...laser, kind: "shield" }] } }] } };
    await assert.rejects(edit.call(authored), e =>
      e.issues[0].path === "input.program.responses[0].orders.moduleMissions[0].moduleId");
    const { input: { command } } = await tools.read_draft.call({ draftId, facet: "input" });
    assert.deepEqual(command.reconfigure, [split, dock].map(({ action: kind, ...rest }) => ({ kind, ...rest })));
    assert.deepEqual(command.groups, [{ shipIds: ["a-child"], moduleMissions: { l1: { enabled: false } } }]);
    const reset = await stage([{ actions: [{ action: "reset" }] }], draftId);
    const emptied = await tools.read_draft.call({ draftId: reset.draftId, facet: "input" });
    assert.equal(emptied.input.command.reconfigure, undefined);
    verified = true;
  });
  assert.ok(verified, JSON.stringify(result.lastError));
  assert.ok(!f.requests.includes("POST"));
});

test("ordinary orders reject a misnamed split without changing the draft and stage the corrected child flight", async t => {
  const parent = reviewShip("a-1");
  const f = await compactController(t, { observationOverrides: { own: [parent] } });
  let verified = false;
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const stage = changes => tools.orders.call({ snapshotId, stage: true, changes });
    const { draftId } = await stage([{ hulls: [parent.id], actions: [{ action: "coast" }] }]);
    const read = () => tools.read_draft.call({ draftId, facet: "input" });
    const before = await read();
    const batch = childId => [
      { actions: [{ action: "separate", shipId: parent.id, moduleIds: [parent.inventory[0].id], childId }] },
      { hulls: [childId], actions: [{ action: "burn", heading: .5, power: .1, duration: 30 }] },
    ];
    let example;
    await assert.rejects(stage(batch("dart-vanguard")), error => {
      const [issue] = error.issues;
      assert.equal(error.code, "INVALID_COMMAND");
      assert.equal(issue.code, "CHILD_ID");
      assert.equal(issue.path, "input.changes[0].actions[0].childId");
      assert.match(issue.recovery, /a-split-1.*update any references.*Nothing changed/);
      example = issue.exampleChildId;
      return true;
    });
    assert.deepEqual(await read(), before);
    const corrected = await stage(batch(example));
    assert.equal(corrected.draftId, draftId, "the existing draft needs no reset");
    const after = await read();
    assert.equal(after.input.command.reconfigure[0].childId, "a-split-1");
    assert.deepEqual(after.input.command.groups.find(row => row.shipIds.includes(example)).flight,
      { mode: "burn", heading: .5, power: .1, duration: 30 });
    await assert.rejects(stage(batch(example)), e => e.issues[0].code === "CHILD_ID");
    assert.deepEqual(await read(), after);
    verified = true;
  });
  assert.ok(verified, JSON.stringify(result.lastError));
  assert.ok(!f.requests.includes("POST"));
});

test("default provider validation retains a matching cue's aperture miss under first-seal pressure", async t => {
  const P = require("../play-state.js"), { serveTools } = require("../officer-acp.cjs");
  const parent = "a-1", reserve = "a-reserve", contactId = "contact-a-1-1";
  const own = [reviewShip(parent, { x: 2_500_000, systems: {
    sensor: { mode: "track", targetId: contactId, active: true, width: .7 },
    shield: { mode: "fixed", heading: 0, enabled: true, width: .7 },
  }, inventory: [
    { id: "drive-1", hp: 10, type: "drive" }, { id: "drive-2", hp: 10, type: "drive" },
    { id: "ranger", hp: 10, type: "sensor" }, { id: "payload", hp: 10, type: "warhead" },
    { id: "shield", hp: 10, type: "shield", charge: 0 },
  ], officerRouting: { mode: "deterministic", available: { choice: false, conversation: false } } })];
  const contacts = [{ id: contactId, ownerId: parent, kind: "track", layer: 0, x: 2_501_000, y: 0,
    vx: 0, vy: 0, epoch: 999, measurementEpoch: 998, deliveredAt: 999, positionSigma: 1, velocitySigma: 3,
    origin: { observerId: parent, trackId: contactId } }];
  const planningClock = { initialSeconds: 2700, incrementSeconds: 90, remainingSeconds: 125,
    turnElapsedSeconds: 70, state: "running", lowBankSeconds: 180, lowBank: true, flagged: false, flagFalls: 0, deployment: "untimed" };
  const codes = ["POWERED_PAYLOAD_APPROACH", "STRIKE_STANDING_INTENT_TIMEOUT",
    "CAPTAIN_TOPOLOGY_AUTHORITY", "SHIELD_BANKS_EMPTY", "STRIKE_TERMINAL_RISK", "SHIELD_BANK_DEPLETED"];
  const warnings = codes.map(code => ({ code, shipId: parent, blocking: false, message: "Conditional outcome under this draft." }));
  const assessment = { valid: true, warnings,
    targetSources: [{ shipId: parent, targetId: contactId, source: "local", observedAt: 998, deliveredAt: 999 }],
    captainPolicy: [{ shipId: parent, card: { status: "unprepared" } }],
    forecast: [{ shipId: parent, status: "conditional" }],
    routeThreats: [{ shipId: parent, through: 1060, status: "conditional-reference-screen" }],
    hazards: { contacts: [{ shipId: parent, contactId, scope: "conditional CV approach" }] },
  };
  const endpoints = [];
  const f = await compactController(t, { opening: true,
    observationOverrides: { own, contacts, planningClock, events: [], rules: { version: 21 } },
    respond(url, options) {
      if (options.method !== "POST") return;
      const endpoint = new URL(url).pathname.split("/").at(-1);
      endpoints.push(endpoint);
      assert.equal(endpoint, "validate");
      return Response.json(assessment);
    } });
  let verified = false;
  const result = await f.step(async ({ tools }, { signal }) => {
    const snapshotId = (await tools.situation.call({})).snapshotId;
    const stage = await tools.orders.call({ snapshotId, stage: true, changes: [
      { actions: [{ action: "separate", shipId: parent, childId: reserve, moduleIds: ["drive-2"] }] },
      { hulls: [parent], actions: [{ action: "sequence", legs: [{ mode: "coast", duration: 10 },
        { mode: "strike", contactId: `receiver:${JSON.stringify([parent, contactId])}`, arm: "terminal", horizon: 60, timeout: 60 }] }] },
      { hulls: [reserve], actions: [{ action: "hold", purpose: "Reserve; await delivered evidence.", untilTurn: 1 }] },
    ] });
    const { draftId } = stage, args = { snapshotId, draftId };
    const bridge = await serveTools(tools, signal, 8);
    try {
      const read = async (name, args) => {
        const { result } = await (await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json();
        const payload = JSON.parse(result.content[0].text);
        assert.ok(!result.isError, JSON.stringify(payload));
        return payload;
      };
      const compact = await read("validate_draft", args);
      const detailReport = await tools.validate_draft.call({ ...args, detail: true });
      const { draft: { review: rawReview } } = await readJSON(path.join(f.controller, "state.json"));
      const { commitment, ...report } = compact;
      assert.ok(Buffer.byteLength(JSON.stringify(compact)) <= 16384);
      const guidance = compact.byCode.find(r => r.code === "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED");
      assert.ok(guidance?.sample, "the default wire result explains the missed aperture, not just its code");
      assert.ok(Buffer.byteLength(JSON.stringify(report)) <= 4096,
        `summary on wire: ${Buffer.byteLength(JSON.stringify(report))} bytes`);
      assert.equal(compact.valid, true);
      assert.equal(compact.commitOccurred, false);
      assert.equal(compact.mustSee.code, "SEAL_DEADLINE");
      assert.equal(compact.plan.rollout.duration, 600);
      assert.deepEqual(compact.postReconfiguration.hulls.map(h => h.shipId), [parent, reserve]);
      assert.equal(compact.reflexGaps.groups.length + compact.reflexGaps.omittedGroups, 2);
      assert.equal(compact.hazards.counts.contacts, 1);
      assert.equal(commitment.status, "staged-not-installed");
      assert.equal(commitment.validation.status, "passed");
      assert.deepEqual([report.draftId, report.snapshotId, report.revision, report.hash],
        [draftId, snapshotId, stage.revision, detailReport.hash]);
      assert.ok(report.hash);
      assert.equal(guidance.severity, "warning");
      assert.equal(guidance.sample.shipId, parent);
      assert.equal(guidance.sample.legIndex, 1);
      assert.deepEqual(guidance.sample.delivered, { receiverId: parent, contactId, kind: "track", observedAt: 998 });
      assert.equal(guidance.sample.matchingCue, true);
      assert.deepEqual(guidance.sample.nominalCvAperture,
        { cause: "3sigma-uncertainty", secondsFromBoundary: 150, widthRad: .7, requiredWidthRad: 1.8812 });
      assert.match(guidance.sample.review, /detail:true.*not plotted flight or a detection forecast/);
      assert.ok(codes.every(code => compact.byCode.some(row => row.code === code)));
      const detail = await read("read_draft", compact.detail.arguments);
      assert.deepEqual(detail.review.terminalReadiness, rawReview.terminalReadiness);
      assert.ok(detail.review.warnings.some(w => w.code === guidance.code));
      assert.equal(detail.review.warnings.find(w => w.code === "NO_PREPARED_REFLEXES").ships.length, 2);
      const exact = detailReport.warnings.find(w => w.code === guidance.code).ships.find(w => w.shipId === parent);
      assert.deepEqual(exact.receivers.find(r => r.shipId === parent).sensors[0].firstFailedSample, guidance.sample.nominalCvAperture);

      const blocker = { code: "BODY_LAYER", shipId: reserve, path: "flight.bodyId", recovery: "Select a body in the recipient's layer." };
      const blocked = P.validationSummary({ ...detailReport, ...assessment, warnings: [...warnings, ...rawReview.warnings], review: rawReview,
        valid: false, mustSee: undefined, issues: [blocker] });
      assert.ok(Buffer.byteLength(JSON.stringify(blocked)) <= 4096);
      assert.equal(blocked.valid, false);
      assert.equal(blocked.blockers, 1);
      assert.equal(blocked.issues.length + blocked.omitted.issueRows, 1);
      const blockingCode = blocked.byCode.find(r => r.severity === "blocker");
      assert.deepEqual([blockingCode.code, blockingCode.count, blockingCode.shipIds], [blocker.code, 1, [reserve]]);
      assert.deepEqual(blocked.detail, compact.detail);
      assert.ok(blocked.byCode.some(row => row.code === guidance.code && (row.sample || blocked.guidanceRefresh)));
    } finally { await bridge.close(); }
    verified = true;
  });
  assert.ok(verified, JSON.stringify(result.lastError));
  assert.deepEqual(endpoints, ["validate", "validate"]);
});

test("rejected standalone strikes offer a guarded stage-and-preview, not a seal or standing-flight claim", async t => {
  const S = require("../system-model.js"), Fleet = require("../fleet-intelligence.js");
  const w = S.create(1573, 16, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = side === "a" ? { drive: 2, warhead: 2 } : { drive: 2 };
    S.deploy(w, side, plan);
  }
  w.time = 1080;
  const [ship, enemy] = w.ships, body = w.bodies.find(b => b.id === "planet-4-moon-1");
  const moon = S.bodyPose(w.bodies, body.id, w.time);
  const standing = { mode: "burn", heading: Math.PI, power: .3, duration: 600, startedAt: 1000 };
  Object.assign(ship, { layer: 0, x: moon.x - body.radius - 1600, y: moon.y + .8 * body.radius,
    vx: moon.vx + 10, vy: moon.vy, flight: standing });
  Object.assign(enemy, { layer: 0, x: moon.x + body.radius + 200, y: moon.y - body.radius, vx: moon.vx, vy: moon.vy });
  const track = { id: "local-track", ownerId: ship.id, kind: "track", layer: 0, x: enemy.x, y: enemy.y,
    vx: moon.vx, vy: moon.vy, epoch: w.time, measurementEpoch: w.time, deliveredAt: w.time, positionSigma: .1, velocitySigma: .01 };
  Fleet.receive(w, ship, { id: "local-track", kind: "contact", receiverLocal: true, originId: ship.id,
    observedAt: w.time, sentAt: w.time, data: track }, { at: w.time });
  w.intel.a.contacts = [track];
  const posts = [];
  const f = await compactController(t, { observationOverrides: S.observe(w, "a"),
    respond(url, options) {
      if (options.method !== "POST") return;
      const { command, horizon } = JSON.parse(options.body), endpoint = new URL(url).pathname.split("/").at(-1);
      posts.push({ endpoint, command });
      if (endpoint === "preview") return Response.json(S.preview(w, "a", command, { horizon }));
      assert.ok(["orders", "validate"].includes(endpoint));
      try { S.validateCommands(w, "a", command); }
      catch (error) {
        assert.equal(error.code, "INVALID_COMMAND");
        return Response.json({ code: error.code, error: error.message, issues: error.issues }, { status: 400 });
      }
      assert.fail("This fixture must not seal a command.");
    } });
  const stateFile = path.join(f.controller, "state.json");
  const initial = await readJSON(stateFile), receipt = { action: "orders", turn: -1, hash: "prior-accepted" };
  await atomicJSON(stateFile, { ...initial, lastReceipt: receipt });
  const before = JSON.stringify(w);
  assert.equal(S.validateCommands(w, "a", { duration: 60, continue: [ship.id] }).valid, true);
  let verified = false;
  const run = await f.step(async ({ tools, readTools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    const changes = horizon => [{ hulls: [ship.id], actions: [
      { action: "strike", contactId: `receiver:${JSON.stringify([ship.id, track.id])}`, horizon },
    ] }];
    const bridge = await require("../officer-acp.cjs").serveTools(tools, signal, 16);
    try {
      const call = async (name, args, isError = false) => {
        const { result } = await (await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json();
        const payload = JSON.parse(result.content[0].text);
        assert.equal(!!result.isError, isError, JSON.stringify(payload));
        return payload;
      };
      const reject = (horizon, extra = {}) => call("orders", { snapshotId, duration: 60, changes: changes(horizon), ...extra }, true);
      const first = await reject(400), second = await reject(150);
      for (const [horizon, result] of [[400, first], [150, second]]) {
        assert.equal(result.code, "INVALID_COMMAND");
        assert.equal(result.acceptance, "not-accepted");
        assert.match(result.message, /public body planet-4-moon-1 at t=1141\.05 s \(\+61\.05 s from this boundary\).*standing orders unchanged/i);
        assert.doesNotMatch(result.message + result.recovery, /the hull is coasting|boost|terminal gate/i);
        const [issue] = result.issues;
        assert.deepEqual([issue.code, issue.terminalReason, issue.shipId, issue.bodyId, issue.path],
          ["STRIKE_TERMINATED", "terrain-unsafe", ship.id, body.id, "groups[0].flight"]);
        assert.equal(issue.startEpoch, w.time);
        assert.equal(issue.forecastEndEpochSeconds, issue.time);
        assert.equal(issue.forecastElapsedSeconds, issue.time - w.time);
        assert.match(result.recovery, /shorter horizon.*does not clear.*preview_draft/i);
        assert.deepEqual(result.correctiveCall, { tool: "orders", arguments: { snapshotId, stage: true, draftHash: null,
          changes: [...changes(horizon), { actions: [{ action: "rollout", duration: 60 }] }] } });
        readTools().orders.validate(result.correctiveCall.arguments);
      }
      assert.equal(first.issues[0].time, second.issues[0].time, "shortening the deadline did not change terrain");
      const rejected = await readJSON(stateFile);
      assert.equal(rejected.draft ?? null, null);
      assert.equal(rejected.pending, null);
      assert.deepEqual(rejected.lastReceipt, receipt);
      const stage = await call(second.correctiveCall.tool, second.correctiveCall.arguments);
      const { draftId, revision } = stage, review = { draftId, snapshotId };
      const original = await call("read_draft", { draftId, revision, facet: "input" });
      assert.deepEqual(original.input.command, posts[1].command, "the typed stage preserves the rejected flight and rollout exactly");
      const preview = await call("preview_draft", { ...review, shipId: ship.id, horizon: 150 });
      assert.ok(preview.previewId);
      const [route] = preview.routes;
      assert.equal(route.failure.bodyId, body.id);
      assert.equal(route.terminal.localId, track.id);
      assert.ok(Math.abs(route.failure.time - second.issues[0].time) < .05, "preview shows the same obstruction");
      const failed = await call("validate_draft", review, true);
      const issue = failed.issues?.[0] ?? Object.fromEntries((await call("read_context_result",
        { resultId: failed.resultId, path: ["issues", "0"], limit: 12 })).items.map(({ key, value }) => [key, value]));
      assert.equal(issue.bodyId, body.id);
      assert.equal(issue.forecastElapsedSeconds, second.issues[0].forecastElapsedSeconds);
      const { draft: reviewedDraft } = await readJSON(stateFile);

      const stale = await call(first.correctiveCall.tool, first.correctiveCall.arguments, true);
      assert.equal(stale.issues[0].code, "DRAFT_CHANGED");
      const replacement = await reject(400, { replaceDraft: true });
      assert.deepEqual(replacement.correctiveCall, { tool: "read_draft", arguments: { draftId, revision, facet: "input" } });
      assert.deepEqual(await call(replacement.correctiveCall.tool, replacement.correctiveCall.arguments), original);

      const different = await reject(400, { replaceDraft: true, duration: 600 });
      assert.equal(different.issues[0].code, "PREDICTED_SURFACE_IMPACT");
      assert.notEqual(different.correctiveCall.tool, "orders");
      const foreign = { ...second.correctiveCall.arguments, changes: [{ ...changes(150)[0], hulls: [enemy.id] }] };
      const unauthorized = await call("orders", foreign, true);
      assert.doesNotMatch(unauthorized.message, /terrain check|standing orders unchanged/i);
      assert.deepEqual(await call("read_draft", { draftId, revision, facet: "input" }), original);
      const after = await readJSON(stateFile);
      assert.equal(after.pending, null);
      assert.deepEqual(after.lastReceipt, receipt);
      assert.deepEqual(after.draft, reviewedDraft, "the current draft revision and its review are preserved");
      assert.deepEqual(ship.flight, standing);
      assert.equal(JSON.stringify(w), before, "forecast, rejected submit and staging never install a flight");
      assert.deepEqual(posts.map(p => p.endpoint), ["orders", "orders", "preview", "validate", "orders", "orders"]);
      verified = true;
    } finally { await bridge.close(); }
  });
  assert.ok(verified, JSON.stringify(run.lastError));
});

test("a compound direct strike rejected for surface impact offers exact guarded review for the whole order", async t => {
  const S = require("../system-model.js"), Fleet = require("../fleet-intelligence.js");
  const w = S.create(1573, 16, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 3 : 1);
    for (const [i, hull] of plan.ships.entries()) hull.modules = side === "a" && i !== 1 ? { drive: 2, warhead: 2 } : { drive: 2 };
    S.deploy(w, side, plan);
  }
  w.time = 240;
  const [lead, picket, wing] = w.ships, body = w.bodies.find(b => b.name === "Rime 1");
  const moon = S.bodyPose(w.bodies, body.id, w.time);
  const contactId = "contact-a-2-1", x = moon.x + body.radius + 200, y = moon.y - body.radius;
  const standing = { mode: "sequence", startedAt: 210, legs: [
    { mode: "coast", duration: 20 }, { mode: "strike", contactId, horizon: 180, timeout: 180 },
  ] };
  const progress = { index: 1, startedAt: 230, status: "running", transitions: [] };
  Object.assign(lead, { layer: 0, x: moon.x - body.radius - 1600, y: moon.y + .8 * body.radius,
    vx: moon.vx + 10, vy: moon.vy, flight: standing, flightProgress: progress });
  Object.assign(wing, { layer: 0, x: x + 150, y, vx: moon.vx - 2, vy: moon.vy, flight: S.clone(standing), flightProgress: S.clone(progress) });
  for (const hull of [lead, wing]) Fleet.receive(w, hull, { id: contactId, kind: "contact", receiverLocal: true,
    originId: hull.id, observedAt: w.time, sentAt: w.time, data: { id: contactId, ownerId: hull.id, kind: "track",
      layer: 0, x, y, vx: moon.vx, vy: moon.vy, epoch: w.time, measurementEpoch: w.time, deliveredAt: w.time,
      positionSigma: .1, velocitySigma: .01 } }, { at: w.time });
  const posts = [];
  let observed, rawIssue;
  const f = await compactController(t, { observationOverrides: S.observe(w, "a"),
    respond(url, options) {
      if (options.method === "GET") return observed && Response.json(observed);
      const { command, horizon } = JSON.parse(options.body), endpoint = new URL(url).pathname.split("/").at(-1);
      posts.push({ endpoint, command });
      if (endpoint === "preview") return Response.json(S.preview(w, "a", command, { horizon }));
      assert.equal(endpoint, "orders");
      try { S.validateCommands(w, "a", command); }
      catch (error) {
        assert.equal(error.code, "INVALID_COMMAND");
        assert.equal(error.issues.length, 1, "only the leading hull triggers the surface gate");
        [rawIssue] = error.issues;
        return Response.json({ code: error.code, error: error.message, issues: error.issues }, { status: 400 });
      }
      assert.fail("This fixture must not seal a command.");
    } });
  const stateFile = path.join(f.controller, "state.json"), initial = await readJSON(stateFile);
  const receipt = { action: "orders", turn: -1, hash: "prior-accepted" };
  await atomicJSON(stateFile, { ...initial, lastReceipt: receipt });
  const before = JSON.stringify(w), changes = [{ hulls: [lead.id, wing.id], actions: [{ action: "strike", contactId, horizon: 180 }] }];
  let verified = false;
  const run = await f.step(async ({ tools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    const bridge = await require("../officer-acp.cjs").serveTools(tools, signal, 24);
    try {
      const call = async (name, args, isError = false) => {
        const { result } = await (await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json();
        const payload = JSON.parse(result.content[0].text);
        assert.equal(!!result.isError, isError, JSON.stringify(payload));
        if (isError) assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= 4096);
        return payload;
      };
      // Include the impact in rollout clearance; the isolated terminal forecast can
      // stop steering at its terrain gate just before the swept surface encounter.
      const request = { snapshotId, duration: 600, changes, continueRest: true };
      const error = await call("orders", request, true);
      assert.equal(error.code, "INVALID_COMMAND");
      assert.equal(error.acceptance, "not-accepted");
      assert.match(error.message, /a-1: .*Rime 1.*Forecast impact:.*standing orders unchanged/);
      const [issue] = error.issues;
      assert.deepEqual([rawIssue.code, issue.code, issue.shipId, issue.bodyId, issue.legIndex],
        ["PREDICTED_SURFACE_IMPACT", "PREDICTED_SURFACE_IMPACT", lead.id, body.id, 0]);
      assert.equal(rawIssue.forecastThrough, w.time + request.duration);
      assert.ok(rawIssue.time > w.time + 60 && rawIssue.time < w.time + 180);
      assert.deepEqual([issue.startEpoch, issue.forecastEndEpochSeconds, issue.forecastElapsedSeconds],
        [240, rawIssue.time, rawIssue.time - 240]);
      assert.doesNotMatch(error.message + error.recovery + issue.recovery, /terrain check|boost|terminal gate|sequence/i);
      assert.match(error.recovery, /preview_draft.*horizon:180.*defer the strike/);
      assert.deepEqual(error.correctiveCall, { tool: "orders", arguments: { snapshotId, draftHash: null, stage: true, changes: [
        ...changes, { actions: [{ action: "rollout", duration: request.duration }] }, { hulls: [picket.id], actions: [{ action: "continue" }] },
      ] } });
      const use = ({ tool, arguments: args }, isError) => call(tool, args, isError);
      const rejected = await readJSON(stateFile);
      assert.equal(rejected.draft ?? null, null);
      assert.equal(rejected.pending, null);
      assert.deepEqual(rejected.lastReceipt, receipt);
      assert.equal(rejected.lastRejection.commitOccurred, false);
      const actual = await use(error.fields.standingFlightReview);
      assert.deepEqual(actual.data.flight, standing);
      assert.deepEqual(actual.data.progress, progress);
      const geometry = await use(error.fields.publicBodyReview);
      assert.equal(geometry.id, body.id);
      assert.deepEqual(posts.map(p => p.endpoint), ["orders"], "offering and using the read-only branches issues no forecast or mutation");
      assert.deepEqual((await readJSON(stateFile)).lastRejection, rejected.lastRejection);

      const { draftId, revision } = await use(error.correctiveCall);
      const staged = await call("read_draft", { draftId, revision, facet: "input" });
      assert.deepEqual(staged.input.command, posts[0].command);
      assert.equal((await use(error.correctiveCall, true)).issues[0].code, "DRAFT_CHANGED");
      const preview = await call("preview_draft", { draftId, snapshotId, shipId: lead.id, horizon: 180 });
      assert.ok(Math.abs(preview.routes.find(r => r.shipId === lead.id).failure.time - rawIssue.time) < .001);
      const other = await call("inspect_preview", { previewId: preview.previewId, shipId: wing.id, facet: "route" });
      assert.equal(other.routes?.[0]?.shipId, wing.id, "review still includes the other member");

      const existing = await call("orders", { ...request, duration: 480, replaceDraft: true }, true);
      assert.equal(existing.issues[0].forecastThrough, 720, "the replacement gets its own rollout clearance forecast");
      assert.deepEqual(await use(existing.correctiveCall), staged);
      assert.deepEqual((await readJSON(stateFile)).draft.input, staged.input, "failed replacement does not alter the draft");
      await call("orders", { snapshotId, draftId, stage: true, changes: [{ actions: [{ action: "rollout", duration: 900 }] }] });
      assert.equal((await use(existing.correctiveCall, true)).issues[0].code, "DRAFT_CHANGED");
      const latest = (await readJSON(stateFile)).draft;
      observed = { ...S.observe(w, "a"), matchId: f.player.matchId, buildId: "view-test", turn: staged.input.turn + 1, time: 300 };
      assert.match((await use(error.correctiveCall, true)).message, /stale.*snapshot/i);
      assert.equal((await use(error.fields.publicBodyReview, true)).issues[0].path, "snapshotId");
      const after = await readJSON(stateFile);
      assert.deepEqual(after.draft, latest);
      assert.deepEqual(after.lastReceipt, receipt);
      assert.equal(after.pending, null);
      assert.deepEqual(posts.map(p => p.endpoint), ["orders", "preview", "orders"]);
      assert.equal(JSON.stringify(w), before, "the only forecast and both rejected orders leave actual flight untouched");
      verified = true;
    } finally { await bridge.close(); }
  });
  assert.ok(verified, JSON.stringify(run.lastError));
});

test("v21 commander stages only complete explicit sensor partitions and can retask without replacing membership", async t => {
  const S = require("../system-model.js"), Fleet = require("../fleet-intelligence.js");
  const w = S.create(1573, 16, { rulesVersion: 21, budget: 25 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 2);
    plan.ships[0].modules = { drive: 4, sensor: 6, shield: 1 };
    plan.ships[1].modules = { drive: 2, sensor: 1, laser: 1 };
    S.deploy(w, side, plan);
  }
  const [ship, scout] = w.ships.filter(s => s.side === "a"), enemy = w.ships.find(s => s.side === "b");
  const sensors = ship.inventory.filter(m => m.type === "sensor");
  const ids = sensors.map(m => m.id);
  sensors[0].hp = 0;
  const group = (id, moduleIds, settings = {}) => ({ id, name: id, moduleIds, mode: "fixed", heading: 0,
    width: .7, active: true, policy: "coverage", focusWidth: .5, ...settings });
  ship.systems.sensor.groups = [group("fore", ids.slice(0, 3)), group("aft", ids.slice(3), { heading: Math.PI })];
  for (const [member, x, y] of [[ship, 2_500_000, 100], [scout, 2_500_000, 400_000], [enemy, 2_500_180, 100]])
    Object.assign(member, { layer: 0, x, y, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
  const track = { id: "lantern-local", kind: "track", ownerId: ship.id, layer: 0, x: enemy.x, y: enemy.y,
    vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0, positionSigma: .1, velocitySigma: .01 };
  Fleet.receive(w, ship, { id: track.id, kind: "contact", receiverLocal: true, originId: ship.id,
    sentAt: 0, observedAt: 0, data: track }, { at: 0 });
  w.intel.a.contacts = [track];
  const trackSettings = { mode: "track", targetId: track.id, active: true, width: .7 };
  const retained = [group("forward-search", [ids[4]]), group("wide-search", [ids[5]], { width: 2 * Math.PI })];
  const shipEdit = (groups, hulls = [ship.id]) => ({ hulls, actions: [{ action: "sensor",
    settings: { ...trackSettings, ...(groups !== undefined ? { groups } : {}) } }] });
  const posts = [];
  const f = await compactController(t, { observationOverrides: S.observe(w, "a"),
    respond(url, options) {
      if (options.method !== "POST") return;
      assert.ok(url.endsWith("/validate"), "staging must never issue orders");
      const { command } = JSON.parse(options.body);
      posts.push(command);
      try { return Response.json(S.validateCommands(w, "a", command, { assess: false })); }
      catch (error) {
        assert.equal(error.code, "INVALID_COMMAND");
        return Response.json({ code: error.code, error: error.message, issues: error.issues }, { status: 400 });
      }
    } });
  const stateFile = path.join(f.controller, "state.json"), before = JSON.stringify(w);
  const initial = await readJSON(stateFile), receipt = { action: "orders", turn: -1, hash: "prior-accepted" };
  await atomicJSON(stateFile, { ...initial, lastReceipt: receipt });
  let verified = false;
  const run = await f.step(async ({ tools }, { signal }) => {
    const { snapshotId } = await tools.situation.call({});
    const bridge = await require("../officer-acp.cjs").serveTools(tools, signal, 16);
    try {
      const call = async (name, args, isError = false) => {
        const { result } = await (await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json();
        const payload = JSON.parse(result.content[0].text);
        assert.equal(!!result.isError, isError, JSON.stringify(payload));
        return payload;
      };
      const stage = (changes, binding = {}, fail = false) =>
        call("orders", { snapshotId, stage: true, changes, ...binding }, fail);
      const start = await stage([{ hulls: [ship.id], actions: [{ action: "shield", settings: { enabled: true } }] }]);
      const { draftId } = start, binding = { draftId };
      const original = (await readJSON(stateFile)).draft;
      const rejected = await stage([shipEdit(retained)], binding, true);
      assert.equal(rejected.code, "INVALID_COMMAND");
      assert.match(rejected.message, new RegExp(`${ship.id}.*4 installed module.*No draft changes`));
      assert.match(rejected.recovery, /exactly one explicit group, or omit groups.*preserves assignments.*do not assign/);
      const [issue] = rejected.issues;
      assert.deepEqual([issue.code, issue.shipId, issue.path, issue.requiredAssignments],
        ["SYSTEMS_SETTINGS", ship.id, "systems.sensor.groups", ids.slice(0, 4)]);
      assert.ok(!JSON.stringify(rejected).includes(scout.inventory.find(m => m.type === "sensor").id));
      assert.throws(() => S.validateCommands(w, "a", { duration: 600, groups: [{ shipIds: [ship.id],
        systems: { sensor: { ...trackSettings, groups: retained } } }] }, { assess: false }),
      error => error.issues.some(row => row.code === issue.code && row.shipId === ship.id &&
        row.path === `groups[0].${issue.path}` && JSON.stringify(row.requiredAssignments) === JSON.stringify(issue.requiredAssignments)));
      const combine = shipEdit(undefined);
      combine.actions.push({ action: "continue" });
      const continueError = await stage([combine], binding, true);
      assert.match(continueError.recovery, /Remove the continue.*System-only edits retain standing flight and its clocks/);
      assert.deepEqual((await readJSON(stateFile)).draft, original, "rejected edits preserve exact durable draft and revision");
      assert.deepEqual(posts, [], "membership errors need no server validation request");

      const whole = await stage([shipEdit(undefined)], binding);
      assert.equal(whole.revision, start.revision + 1);
      const wholeApplied = structuredClone(w);
      const wholeCommand = (await readJSON(stateFile)).draft.input.command;
      S.applyCommands(wholeApplied, "a", wholeCommand);
      const mission = wholeApplied.ships.find(s => s.id === ship.id);
      assert.deepEqual(mission.systems.sensor.groups.map(g => [g.id, g.moduleIds, g.targetId]),
        ship.systems.sensor.groups.map(g => [g.id, g.moduleIds, track.id]));
      assert.deepEqual(mission.flight, ship.flight);

      const completed = await stage([shipEdit([group("track", ids.slice(0, 4), trackSettings), ...retained])], binding);
      assert.equal(completed.revision, whole.revision + 1);
      assert.equal((await call("validate_draft", { snapshotId, draftId })).valid, true);

      const childId = "a-lantern-child", split = { actions: [{ action: "separate", shipId: ship.id, childId,
        moduleIds: [ship.inventory.find(m => m.type === "drive").id, ...ids.slice(0, 2)] }] };
      const parent = shipEdit([group("remaining", ids.slice(2))]);
      const child = moduleIds => ({ hulls: [childId], actions: [{ action: "sensor", settings: { groups: [group("child", moduleIds)] } }] });
      const unchanged = (await readJSON(stateFile)).draft;
      const missingChild = await stage([split, parent, child([ids[1]])], binding, true);
      assert.deepEqual(missingChild.issues.map(i => [i.shipId, i.path, i.requiredAssignments]),
        [[childId, "systems.sensor.groups", [ids[0]]]], "check the explicit child and parent against their proposed physical owners");
      assert.deepEqual((await readJSON(stateFile)).draft, unchanged);
      const fixed = await stage([split, parent, child(ids.slice(0, 2))], binding);
      assert.equal(fixed.revision, completed.revision + 1);
      assert.equal((await call("validate_draft", { snapshotId, draftId })).valid, true);
      assert.equal(posts.length, 2, "only explicit validation reaches the engine");
      assert.deepEqual((await readJSON(stateFile)).lastReceipt, receipt);
      assert.equal(JSON.stringify(w), before, "no standing order or topology was applied");
      verified = true;
    } finally { await bridge.close(); }
  });
  assert.ok(verified, JSON.stringify(run.lastError));
});

test("v21 commander rejects a copied parent strike address before staging, then verifies child and fleet recovery", async t => {
  const S = require("../system-model.js"), Fleet = require("../fleet-intelligence.js");
  const w = S.create(1573, 16, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
    plan.ships[0].modules = side === "a" ? { drive: 2, warhead: 2, sensor: 1, shield: 1 } : { drive: 2 };
    if (side === "a") plan.ships[1].modules = { drive: 1, sensor: 1 };
    S.deploy(w, side, plan);
  }
  const [parent, scout] = w.ships.filter(s => s.side === "a");
  const enemy = w.ships.find(s => s.side === "b"), childId = "a-dart-1";
  for (const [ship, x, y] of [[parent, 2_500_000, 100], [scout, 2_500_000, 400_000], [enemy, 2_500_180, 100]]) {
    Object.assign(ship, { layer: 0, x, y, vx: 0, vy: 0, flight: { mode: "coast" }, nextFleetReport: 10000 });
    Object.assign(ship.systems.sensor, { mode: "off", active: false });
  }
  w.time = 480;
  const admit = (ship, id, x, y, observedAt) => {
    const deliveredAt = observedAt + .5;
    const c = { id, ownerId: ship.id, origin: { observerId: ship.id, trackId: id }, kind: "track",
      layer: ship.layer, x, y, vx: 0, vy: 0, epoch: observedAt, measurementEpoch: observedAt, deliveredAt, receivedAt: deliveredAt,
      observations: 10, positionSigma: .1, velocitySigma: .01 };
    Fleet.receive(w, ship, { id: `own:${id}`, kind: "contact", receiverLocal: true,
      originId: ship.id, sentAt: observedAt, observedAt, data: c }, { at: deliveredAt });
    return c;
  };
  const local = admit(parent, "contact-a-1-1", enemy.x, enemy.y, 479);
  const scoutOnly = admit(scout, "scout-local", scout.x + 5_000, scout.y + 7_000, 478);
  w.intel.a.contacts = [local, scoutOnly];
  const address = (scope, shipId, id) => `${scope}:${JSON.stringify([shipId, id])}`;
  const parentExact = address("receiver", parent.id, local.id), childExact = address("receiver", childId, local.id);
  const parentFleet = address("fleet", parent.id, local.id), posts = [];
  const controls = await compactController(t, { observationOverrides: S.observe(w, "a"),
    respond(url, options) {
      if (options.method !== "POST") return;
      const { command, horizon } = JSON.parse(options.body), endpoint = new URL(url).pathname.split("/").at(-1);
      posts.push({ endpoint, command });
      try {
        if (endpoint === "preview") return Response.json(S.preview(w, "a", command, { horizon }));
        if (endpoint === "validate") return Response.json(S.validateCommands(w, "a", command, { assess: false }));
        assert.fail(`Unexpected mutation: ${endpoint}`);
      } catch (error) {
        if (error.code !== "INVALID_COMMAND") throw error;
        return forecastRejection(error.issues);
      }
    } });
  let verified = false;
  const result = await controls.step(async ({ tools, prompt }) => {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const opening = decisionBrief.missileStrike.directDraft.stage;
    const copied = opening.arguments.changes[0].actions[0].contactId;
    assert.equal(copied, parentExact);
    const start = await tools[opening.tool].call(opening.arguments), { draftId } = start;
    const binding = { snapshotId, draftId };
    const read = revision => tools.read_draft.call({ draftId, revision, facet: "input" });
    const original = await read(start.revision), before = JSON.stringify(w);
    const opponent = S.observe(w, "b");
    const moduleIds = ["drive", "warhead", "sensor", "shield"].map(type => parent.inventory.find(m => m.type === type).id);
    const split = { actions: [{ action: "separate", shipId: parent.id, childId, moduleIds }] };
    const strike = (contactId, hulls = [childId]) => ({ hulls, actions: [{ action: "sequence", legs: [
      { mode: "strike", contactId, arm: "terminal", horizon: 60, timeout: 60 },
    ] }] });
    let conditional;
    const mismatch = error => {
      assert.equal(error.code, "INVALID_COMMAND");
      assert.equal(error.correctable, true);
      assert.equal(error.issues.length, 1, "the matching receiver is not reported as wrong");
      const [issue] = error.issues;
      assert.deepEqual([issue.code, issue.shipId, issue.path, issue.qualifiedReceiverId, issue.targetId],
        ["CONTACT_RECEIVER_MISMATCH", childId, "flight.legs[0].contactId", parent.id, copied]);
      assert.equal(issue.conditionalTargetId, childExact);
      assert.match(issue.recovery, /not evidence of inheritance.*preview\/validate.*fleet hypothesis/);
      assert.doesNotMatch(JSON.stringify(error.issues), /scout-local|contact lookup|acceptedForms/);
      conditional = issue.conditionalTargetId;
      return true;
    };
    await assert.rejects(tools.orders.call({ ...binding, stage: true, changes: [split, strike(copied)] }), mismatch);
    await assert.rejects(tools.orders.call({ ...binding, stage: true, changes: [split, strike(copied, [parent.id, childId])] }), mismatch);
    await assert.rejects(tools.orders.call({ snapshotId, replaceDraft: true, changes: [split, strike(copied)] }), mismatch);
    assert.deepEqual(await read(start.revision), original, "neither rejected split nor inline replacement changes the draft");
    assert.deepEqual(posts, [], "the mismatch is definitive without preview, validation or submission");

    const systems = id => ({ hulls: [childId], actions: [
      { action: "sensor", settings: { mode: "track", targetId: id, active: false, width: .4 } },
      { action: "shield", settings: { mode: "track", targetId: id, enabled: true, width: .4 } },
    ] });
    const check = async (stage, id) => {
      assert.equal(stage.designations.unresolved, undefined);
      assert.equal(stage.designations.resolved, undefined);
      const { pendingVerification: pending } = stage.designations;
      assert.deepEqual(pending.children, [{ shipId: childId, code: "FLEET_DESIGNATION_PENDING_VERIFICATION" }]);
      assert.deepEqual(pending.next, { tool: "validate_draft", arguments: binding });
      assert.deepEqual(tools.orders.summary(stage).designations.pendingVerification, pending);
      assert.doesNotMatch(JSON.stringify(pending), /acceptedForms|scout-local/);
      const { input: { command } } = await read(stage.revision);
      const group = command.groups.find(row => row.shipIds.includes(childId));
      assert.deepEqual([group.flight.legs[0].contactId, group.systems.sensor.targetId, group.systems.shield.targetId], [id, id, id]);
      return command;
    };
    const corrected = await tools.orders.call({ ...binding, stage: true, changes: [split, strike(conditional), systems(conditional)] });
    assert.equal(corrected.revision, start.revision + 1);
    const command = await check(corrected, childExact);
    const preview = await tools.preview_draft.call({ ...binding, shipId: childId, horizon: 60 });
    assert.ok(preview.routes.some(row => row.shipId === childId));
    const checked = await tools.validate_draft.call({ ...binding, detail: true });
    const source = checked.targetSources.find(row => row.shipId === childId);
    assert.equal(checked.valid, true);
    assert.deepEqual([source.shipId, source.targetId, source.source, source.originId, source.observedAt, source.deliveredAt],
      [childId, local.id, "relayed", parent.id, 479, 479.5]);
    assert.deepEqual(posts, [{ endpoint: "preview", command }, { endpoint: "validate", command }]);

    const fleet = await tools.orders.call({ ...binding, stage: true, changes: [strike(parentFleet), systems(parentFleet)] });
    assert.equal(S.validateCommands(w, "a", await check(fleet, parentFleet), { assess: false }).valid, true);
    const foreign = address("fleet", scout.id, scoutOnly.id);
    const absent = await tools.orders.call({ ...binding, stage: true, changes: [strike(foreign), systems(foreign)] });
    const absentCommand = await check(absent, foreign);
    assert.throws(() => S.validateCommands(w, "a", absentCommand, { assess: false }),
      e => e.issues.some(issue => issue.code === "RECEIVER_TARGET_REQUIRED" && issue.shipId === childId));
    assert.equal(JSON.stringify(w), before, "rejection, validation and preview do not install topology or alter evidence");
    assert.deepEqual(S.observe(w, "b"), opponent);
    verified = true;
  });
  assert.ok(verified, JSON.stringify(result.lastError));
});

for (const tool of ["orders", "seal_draft", "continue_orders"])
  test(`oversized ${tool} first-seal diagnostics leave a confirmable reserved final call`, async t => {
    const own = Array.from({ length: 60 }, (_, i) => reviewShip(`a-${i + 1}-${"reserve".repeat(12)}`));
    for (const ship of own) ship.officerRouting = { available: { choice: false, conversation: false } };
    const ids = own.map(s => s.id);
    let submitted, verified = false;
    const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own },
      respond(url, options) { if (url.endsWith("/orders")) submitted = JSON.parse(options.body).command; } });
    const result = await f.step(async ({ tools, prompt, readTools }) => {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      let args = { snapshotId, ...(tool === "orders" ? { continueRest: true } : {}) };
      if (tool === "seal_draft") {
        const { draftId } = await tools.orders.call({ snapshotId, stage: true,
          changes: [{ hulls: ids, actions: [{ action: "continue" }] }] });
        args = { snapshotId, draftId, validate: true };
      }
      const bridge = await serveTools(tools, undefined, 2, undefined, undefined, readTools);
      async function invoke(name, args) {
        const response = await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
        const { content, isError } = (await response.json()).result, text = content[0].text;
        if (isError) assert.ok(Buffer.byteLength(text) <= 4096);
        return JSON.parse(text);
      }
      try {
        const rejection = await invoke(tool, args);
        assert.ok(rejection.originalBytes > 4096, JSON.stringify(rejection));
        assert.match(rejection.recovery, /No read is required/);
        assert.equal(rejection.remainingToolCalls, 1);
        assert.equal(rejection.remainingNonCompletionCalls, 0);
        assert.equal(rejection.correctiveCall.tool, "orders");
        assert.equal(submitted, undefined);
        assert.equal((await invoke("read_context_result", { resultId: rejection.resultId })).code, "CAPTAIN_TOOL_BUDGET");
        const sealed = await invoke("orders", { ...rejection.correctiveCall.arguments, hypotheses: openingHypotheses });
        assert.equal(sealed.sealed, true, JSON.stringify(sealed));
        assert.deepEqual(submitted.hold, ids);
        assert.deepEqual(submitted.hypotheses, openingHypotheses);
        verified = true;
      } finally { await bridge.close(); }
    });
    assert.ok(verified, JSON.stringify(result.lastError));
  });

test("degraded-captain corrections use the registered planning tool and stage without sealing", async t => {
  const ship = reviewShip("a-1");
  ship.inventory.push({ id: "s1", type: "sensor", hp: 10 });
  const captain = require("../captain-orders.js").compile({ preset: "range-the-shooter" }, ship);
  ship.captain = { program: captain };
  ship.inventory.at(-1).hp = 0;
  const { programWarnings } = require("../captain-model.js");
  const f = await compactController(t, { observationOverrides: { own: [ship] },
    respond(url) {
      if (url.endsWith("/validate")) return Response.json({ valid: true, warnings: programWarnings(ship, captain) });
      assert.ok(!url.endsWith("/orders"));
    } });
  let verified = false;
  const result = await f.step(async ({ tools, readTools }) => {
    const situation = await tools.situation.call({});
    const warning = situation.notices.captainCoverage.rows[0];
    const inspection = await tools.inspect.call({ kind: "ship", id: ship.id, facet: "effective-captain" });
    const suggested = warning.correctiveCall;
    assert.deepEqual(inspection.data.coverage.correctiveCall, suggested);
    const snapshotId = situation.snapshotId;
    const { draftId } = await tools.orders.call({ snapshotId, stage: true,
      changes: [{ hulls: [ship.id], actions: [{ action: "coast" }] }] });
    const validation = await tools.validate_draft.call({ draftId, snapshotId, detail: true });
    const forecastWarning = validation.warnings.find(row => row.code === "CAPTAIN_COVERAGE_DEGRADED").ships[0];
    for (const source of [warning, inspection.data.coverage, forecastWarning]) {
      const { tool, arguments: args } = source.correctiveCall;
      assert.equal(tool, "orders");
      assert.equal(args.stage, true);
      readTools()[tool].validate(args);
    }
    assert.equal(forecastWarning.correctiveCall.arguments.draftId, draftId);
    await tools.orders.call(forecastWarning.correctiveCall.arguments);
    const { input } = await tools.read_draft.call({ draftId, facet: "input" });
    assert.ok(!input.command.groups[0].captain.responses.some(row => row.ranging));
    verified = true;
  });
  assert.ok(verified, JSON.stringify(result.lastError));
  assert.equal(f.requests.filter(method => method === "POST").length, 1, "the only POST was explicit validation");
});

test("the reserved final call can seal an oversized route repair without reading a result page", async t => {
  const own = Array.from({ length: 28 }, (_, i) => reviewShip(`a-${i + 1}`));
  const bodyId = ship => `moon-${ship.id}`;
  let attempts = 0, submitted;
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own,
    bodies: own.map(ship => ({ id: bodyId(ship), layer: 0 })) },
    respond(url, options) {
      if (!url.endsWith("/orders")) return;
      if (++attempts === 1) return forecastRejection(own.map(ship => failedCapture(ship.id)));
      submitted = JSON.parse(options.body).command;
    } });
  let verified = false;
  const result = await f.step(async ({ tools, prompt, readTools }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const bridge = await serveTools(tools, undefined, 2, undefined, undefined, readTools);
    async function rpc(method, params) {
      const request = await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      return (await request.json()).result;
    }
    const invoke = async (name, args) => JSON.parse((await rpc("tools/call", { name, arguments: args })).content[0].text);
    try {
      const before = JSON.stringify(await rpc("tools/list"));
      const error = await invoke("orders", { snapshotId, hypotheses: openingHypotheses,
        briefAll: "Capture at your assigned site. Report new contacts; hold fire unless engaged and withdraw if isolated.",
        changes: own.map(ship => ({ hulls: [ship.id], actions: [
          { action: "sequence", legs: [{ mode: "capture", bodyId: bodyId(ship), timeout: 3800 }] },
        ] })) });
      assert.equal(error.compacted, true, JSON.stringify(error));
      assert.ok(error.originalBytes > 4096);
      assert.equal(error.remainingToolCalls, 1);
      assert.equal(error.remainingNonCompletionCalls, 0);
      assert.deepEqual(error.repairChangeCounts, { extendTimeout: own.length });
      assert.ok(error.omittedRepairChanges > 0);
      assert.equal(error.correctiveCall.tool, "orders");
      assert.deepEqual(Object.keys(error.correctiveCall.arguments), ["repairId"]);
      assert.match(error.recovery, /No read is required/);
      assert.equal(JSON.stringify(await rpc("tools/list")), before);
      assert.equal((await invoke("read_context_result", { resultId: error.resultId })).code, "CAPTAIN_TOOL_BUDGET");
      const sealed = await invoke(error.correctiveCall.tool, error.correctiveCall.arguments);
      assert.equal(sealed.sealed, true, JSON.stringify(sealed));
      assert.deepEqual(submitted.groups.map(group => [group.shipIds[0], group.flight.legs[0].timeout]),
        own.map(ship => [ship.id, 4500]));
      verified = true;
    } finally { await bridge.close(); }
  });
  assert.ok(verified, JSON.stringify(result.lastError));
  assert.equal(result.lastReceipt?.action, "orders");
});

for (const followUp of [false, true]) test(`review regression: a stale ${followUp ? "repair forecast" : "validation"} cannot publish a repair for a superseded draft`, async t => {
  let enter, unblock;
  const entered = new Promise(resolve => { enter = resolve; });
  const release = new Promise(resolve => { unblock = resolve; });
  let sends = 0, forecasts = 0;
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own: [reviewShip("a-1")],
    bodies: [{ id: "test-moon", radius: 25, mu: 100 }] },
    async respond(url) {
      if (url.endsWith("/orders")) sends++;
      if (!url.endsWith("/validate")) return;
      if (++forecasts === 1 && followUp) return forecastRejection([{ code: "BODY_LAYER", shipId: "a-1",
        suggestedPreset: { kind: "capture-approach", bodyId: "test-moon" }, message: "Body needs a route." }]);
      enter();
      await release;
      return followUp ? Response.json({ valid: true }) : forecastRejection([failedCapture("a-1")]);
    } });
  let checked = false;
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const { draftId } = await tools.draft_edit.call({ snapshotId, shipId: "a-1", patch: { flight: captureFlight(4000) } });
    const validating = tools.validate_draft.call({ snapshotId, draftId }).catch(error => error);
    try {
      await Promise.race([entered, validating.then(error => assert.fail(`Forecast did not start: ${JSON.stringify(error)}`))]);
      await tools.draft_edit.call({ snapshotId, draftId, shipId: "a-1", patch: { flight: { mode: "coast" } } });
    } finally { unblock(); }
    const error = await validating;
    assert.equal(error.correctiveCall, undefined, "an older forecast must not mint a repair for the new draft");
    const stored = await tools.read_draft.call({ draftId, facet: "input" });
    assert.equal(stored.input.command.groups[0].flight.mode, "coast");
    checked = true;
    return {};
  });
  assert.ok(checked, JSON.stringify(result.lastError));
  assert.equal(sends, 0);
  assert.equal(forecasts, followUp ? 2 : 1);
});

test("review regression: a flag fall does not satisfy the first AI decision gates", async t => {
  const own = [reviewShip("a-1", { officerRouting: { mode: "captain-default", available: { conversation: true } } })];
  const flagFall = { turn: 0, sealed: "continue-standing-orders", continued: ["a-1"], draftsDiscarded: true };
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own, planningClock: {
    initialSeconds: 2700, incrementSeconds: 90, remainingSeconds: 90, state: "running", flagFalls: 1, flagFall } } });
  f.setEpoch(1);
  let checked = false;
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    let repair;
    await assert.rejects(tools.orders.call({ snapshotId, continueRest: true }), error => {
      assert.deepEqual(error.issues.map(issue => issue.code), ["FIRST_SEAL_HYPOTHESES", "FIRST_SEAL_BRIEFING", "FIRST_SEAL_IDLE_TASK"]);
      repair = error.correctiveCall;
      return true;
    });
    assert.equal((await tools.orders.call({ ...repair.arguments, hypotheses: openingHypotheses, briefAll: "Watch the approach." })).sealed, true);
    checked = true;
    return {};
  });
  assert.ok(checked, JSON.stringify(result.lastError));
  assert.equal(result.lastReceipt?.turn, 1, JSON.stringify(result.lastError));
  assert.equal(result.metrics.decisions, 1);
  assert.equal(result.flagFalls[0].turn, 0);
});

test("review regression: briefAll preserves the live captain amendment, not the old directive program", async t => {
  const { standingOrders } = require("../captain-orders.js");
  const original = { ...standingOrders(), reviewSeconds: 15 }, amended = { ...original, reviewSeconds: 45 };
  const own = [reviewShip("a-1", { captain: { program: amended, fleetDirective: { program: original } } })];
  let body;
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own },
    respond(url, options) { if (url.endsWith("/orders")) body = JSON.parse(options.body); } });
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    await tools.orders.call({ snapshotId, continueRest: true, briefAll: "Watch the approach.", hypotheses: openingHypotheses,
      hold: [{ shipIds: ["a-1"], purpose: "Reserve; review next turn.", untilTurn: 1 }] });
    return {};
  });
  assert.equal(result.lastReceipt?.action, "orders", JSON.stringify(result.lastError));
  assert.deepEqual(body.command.groups[0], { shipIds: ["a-1"], briefing: "Watch the approach." });
  require("../captain-model.js").assignBriefing(own[0], body.command.groups[0].briefing);
  assert.deepEqual(own[0].captain.program, { ...amended, briefing: "Watch the approach." });
  assert.deepEqual(own[0].captain.fleetDirective.program, { ...original, briefing: "Watch the approach." });
});

test("brief requirements follow staged captain routing, not published pre-edit routing", () => {
  const Play = require("../play-state.js"), Orders = require("../captain-orders.js");
  const standing = Orders.standingOrders(), held = Orders.compile({ mode: "hold" }, reviewShip("a-1"));
  const route = (mode, choice, conversation, modelEnabled) => ({ mode, modelEnabled, available: { choice, conversation } });
  const own = [
    reviewShip("a-1", { captain: { program: standing }, officerRouting: route("captain-default", false, true, true) }),
    reviewShip("a-2", { captain: { program: held }, officerRouting: route("hold/no-captain", false, true, false) }),
    reviewShip("a-3", { captain: { program: standing }, officerRouting: route("captain-default", false, true, true) }),
    reviewShip("a-4", { captain: { program: { ...standing, orders: Orders.reflexOrders } },
      officerRouting: route("deterministic", true, true, false) }),
  ];
  const view = Play.commander({ own, contacts: [], phase: "planning", turn: 0, time: 0 });
  const command = { groups: [{ shipIds: ["a-1"], captain: held }, { shipIds: ["a-2"], captain: standing },
    { shipIds: ["a-3"], captain: { ...standing, watch: { verbs: ["rendezvous"], points: [] } } }] };
  // a-4 has deterministic reflexes with conversation:true, so Luna exception coverage still requires a brief.
  assert.deepEqual(Play.firstPlanningGaps(view, command).requiresBrief, ["a-2", "a-3", "a-4"]);
});

test("first-seal deferral cannot skip briefing a newly detached default captain", async t => {
  const S = require("../system-model.js"), C = require("../captain-model.js"), Orders = require("../captain-orders.js");
  const w = S.create(1573, 12), capabilities = { choice: true, conversation: true };
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 6 };
    S.deploy(w, side, plan);
  }
  const parent = w.ships.find(s => s.side === "a"), childId = "a-detached";
  C.assign(parent, Orders.compile({ mode: "hold" }, parent));
  const observed = S.observe(w, "a");
  observed.own[0].officerRouting = C.routingStatus(parent, capabilities);
  const args = { turn: 0, hypotheses: openingHypotheses, command: { groups: [],
    hold: [{ shipIds: [parent.id, childId], purpose: "Reserve; review next turn.", untilTurn: 1 }],
    reconfigure: [{ kind: "separate", shipId: parent.id, childId, moduleIds: [parent.inventory[0].id] }] } };
  let submitted;
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: observed,
    respond(url, options) { if (url.endsWith("/orders")) submitted = JSON.parse(options.body).command; } });
  let confirmed = false;
  const result = await f.step(async ({ tools }) => {
    let repair;
    await assert.rejects(tools.orders.call({ ...args, briefingDeferral: "The parent captain is held." }), error => {
      assert.deepEqual(error.issues.find(issue => issue.code === "BRIEFING_DEFERRAL_UNAVAILABLE").shipIds, [childId]);
      assert.deepEqual(error.issues.find(issue => issue.code === "FIRST_SEAL_BRIEFING").shipIds, [childId]);
      repair = error.correctiveCall;
      return true;
    });
    assert.equal(submitted, undefined);
    assert.equal((await tools.orders.call({ ...repair.arguments, briefAll: "Report changes along the approach." })).sealed, true);
    confirmed = true;
    return {};
  });
  assert.ok(confirmed, JSON.stringify(result.lastError));
  S.applyCommands(w, "a", submitted, { assess: false });
  const child = w.ships.find(s => s.id === childId);
  assert.equal(C.routingStatus(child, capabilities).mode, "captain-default");
  assert.equal(child.captain.program.briefing, "Report changes along the approach.");
  assert.equal(C.routingStatus(parent, capabilities).mode, "hold/no-captain");
});

test("briefAll after a sensor split updates text without resubmitting the parent's policy", async t => {
  const S = require("../system-model.js"), C = require("../captain-model.js");
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 4, sensor: 1 };
    S.deploy(w, side, plan);
  }
  const parent = w.ships.find(s => s.side === "a"), childId = "a-detached";
  const policy = { ...C.standingOrders(), authority: { flightModes: [], systems: ["sensor"] } };
  C.assign(parent, policy);
  const command = { groups: [], hold: [{ shipIds: [parent.id, childId],
    purpose: "Reserve; review next turn.", untilTurn: 1 }], reconfigure: [{ kind: "separate", shipId: parent.id, childId,
    moduleIds: [parent.inventory.find(m => m.type === "sensor").id] }] };
  const plain = S.validateSubmission(w, "a", command);
  let submitted, validation;
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: S.observe(w, "a"),
    respond(url, options) {
      if (!url.endsWith("/orders")) return;
      const { command: next } = JSON.parse(options.body);
      try { validation = S.validateSubmission(w, "a", next); }
      catch (error) { return forecastRejection(error.issues); }
      submitted = next;
    } });
  const briefAll = "Report sensor coverage changes.";
  let checked = false;
  const result = await f.step(async ({ tools }) => {
    const replacement = { ...command, groups: [{ shipIds: [parent.id], captain: { ...policy, reviewSeconds: 45 } }] };
    assert.throws(() => S.validateSubmission(w, "a", replacement), error =>
      error.issues.some(issue => issue.code === "CAPTAIN_PROGRAM" && /operational sensor/.test(issue.message)));
    assert.equal((await tools.orders.call({ turn: 0, command, briefAll })).sealed, true);
    checked = true;
  });
  assert.ok(checked, JSON.stringify(result.lastError));
  assert.deepEqual(submitted.groups, [{ shipIds: [parent.id, childId], briefing: briefAll }]);
  assert.deepEqual(validation.warnings, plain.warnings);
  S.applyCommands(w, "a", submitted, { assess: false });
  assert.deepEqual(parent.captain.program, { ...policy, briefing: briefAll });
  assert.equal(w.ships.find(s => s.id === childId).captain.program.briefing, briefAll);
  const revision = parent.captain.revision;
  S.applyCommands(w, "a", { groups: [{ shipIds: [parent.id], flight: { mode: "coast" }, briefing: briefAll }],
    continue: [childId] }, { assess: false });
  assert.equal(parent.captain.revision, revision + 1);
});

for (const bounded of [false, true]) {
  test(bounded ? "briefing gate never binds a navigation choice under bounded evasion authority" :
    "choice-only routing does not require briefs even with a bindable watch", async t => {
    const C = require("../captain-model.js");
    const program = { ...C.standingOrders(), authority: { flightModes: ["waypoint"], systems: [],
      ...(bounded ? { evasion: { maxBurnSeconds: 10, maxPower: .5, maxAwaySeconds: 60,
        maxCouplingLossSeconds: 0, maxObjectiveDelaySeconds: 30 } } : {}) },
    watch: { verbs: ["rendezvous"], options: [], wakeWhen: [],
      points: [{ id: "station", name: "Station", layer: 2, x: 100, y: 0, vx: 0, vy: 0 }] } };
    C.validateProgram(program);
    const own = reviewShip("a-1", { layer: 2, captain: { program } });
    own.officerRouting = C.routingStatus(own, { choice: true, conversation: false });
    const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own: [own] } });
    const result = await f.step(async ({ tools, prompt }) => {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      assert.equal((await tools.orders.call({ snapshotId, hypotheses: openingHypotheses,
        ...(bounded ? {} : { briefingDeferral: "No conversation provider configured." }),
        hold: [{ shipIds: [own.id], purpose: "Reserve; review next turn.", untilTurn: 1 }] })).sealed, true);
      return {};
    });
    assert.equal(result.lastReceipt?.action, "orders", JSON.stringify(result.lastError));
    assert.equal(f.requests.filter(method => method === "POST").length, 1);
  });
}

test("unknown conversation configuration cannot defer but a fleet brief still seals", async t => {
  const own = [reviewShip("a-1", { officerRouting: { mode: "deterministic", availabilityBasis: "last-recorded-policy",
    available: { choice: true, conversation: false } } })];
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own } });
  let confirmed = false;
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    let repair;
    await assert.rejects(tools.orders.call({ snapshotId, hypotheses: openingHypotheses, briefingDeferral: "Last recorded provider had no conversation.",
      hold: [{ shipIds: ["a-1"], purpose: "Reserve; review next turn.", untilTurn: 1 }] }), error => {
      assert.deepEqual(error.issues.map(i => i.code), ["BRIEFING_DEFERRAL_UNAVAILABLE", "FIRST_SEAL_BRIEFING"]);
      assert.match(error.issues[0].recovery, /Omit briefingDeferral.*even if already briefed/);
      repair = error.correctiveCall;
      return true;
    });

    assert.equal((await tools.orders.call({ ...repair.arguments, briefAll: "Report changes along the approach." })).sealed, true);
    confirmed = true;
    return {};
  });
  assert.ok(confirmed, JSON.stringify(result.lastError));
  assert.equal(result.lastReceipt?.action, "orders", JSON.stringify(result.lastError));
});

test("unknown conversation configuration can defer a reflex-only captain briefing", async t => {
  const { standingOrders, reflexOrders } = require("../captain-orders.js");
  const own = [reviewShip("a-1", { captain: { program: { ...standingOrders(), orders: reflexOrders } } })];
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own } });
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    assert.equal((await tools.orders.call({ snapshotId, hypotheses: openingHypotheses, briefingDeferral: "Reflexes only.",
      hold: [{ shipIds: ["a-1"], purpose: "Reserve; review next turn.", untilTurn: 1 }] })).sealed, true);
  });
  assert.equal(result.lastReceipt?.decisionNotes?.briefingDeferral, "Reflexes only.", JSON.stringify(result.lastError));
});

test("invalid JS doctrine syntax returns a correctable error without blocking the controller", async t => {
  const own = [reviewShip("a-1")];
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own } });
  let rejected = false;
  const result = await f.step(async ({ tools, prompt, readTools }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    await tools.open_program_editor.call({ snapshotId });
    const edit = readTools().edit_program;
    await assert.rejects(edit.call({
      snapshotId, hulls: ["a-1"],
      program: {
        doctrine: "bad",
        doctrines: [{ id: "bad", source: "42" }],
      },
    }), error => {
      assert.equal(error.correctable, true);
      assert.equal(error.issues?.[0]?.code, "CAPTAIN_DOCTRINE_COMPILE");
      assert.match(error.issues?.[0]?.message || "", /Supply one synchronous function/);
      rejected = true;
      return true;
    });
    assert.equal((await tools.orders.call({ snapshotId, hypotheses: openingHypotheses, briefAll: "Watch the approach.",
      hold: [{ shipIds: ["a-1"], purpose: "Reserve; review next turn.", untilTurn: 1 }] })).sealed, true);
    return {};
  });
  assert.ok(rejected, JSON.stringify(result.lastError));
  assert.equal(result.phase, "waiting", JSON.stringify(result.lastError));
  assert.equal(result.lastReceipt?.action, "orders", JSON.stringify(result.lastError));
});

test("review regression: an inline brief preserves a compiled policy and its validation", async t => {
  const C = require("../captain-model.js"), Orders = require("../captain-orders.js");
  const policy = { ...Orders.standingOrders(), watch: { options: [], wakeWhen: [{ id: "damage",
    condition: { type: "hp-loss", amount: 1 } }] } };
  const compiled = { id: "b".repeat(64), policyHash: C.policyHash(policy) };
  const own = [reviewShip("a-1", { captain: { program: { ...policy, compiled } } })];
  const ship = { ...structuredClone(own[0]), captainReview: { nextOfficerAt: 85 } };
  let installed, validationFailure;
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own },
    respond(url, options) {
      if (!url.endsWith("/orders")) return;
      const { captain, briefing } = JSON.parse(options.body).command.groups[0];
      assert.equal(captain, undefined);
      C.assignBriefing(ship, briefing);
      try { C.validateProgram(ship.captain.program); }
      catch (error) { validationFailure = error.message; return forecastRejection([{ code: error.code, message: error.message }]); }
      installed = ship.captain.program;
    } });
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    await tools.orders.call({ snapshotId, continueRest: true, hypotheses: openingHypotheses,
      edits: [{ shipIds: ["a-1"], briefing: "Report changes in coverage." }],
      hold: [{ shipIds: ["a-1"], purpose: "Reserve; review next turn.", untilTurn: 1 }] });
    return {};
  });
  assert.equal(validationFailure, undefined);
  assert.equal(result.lastReceipt?.action, "orders", JSON.stringify(result.lastError));
  const { briefing, compiled: attestation, ...actual } = installed;
  assert.equal(briefing, "Report changes in coverage.");
  assert.deepEqual(actual, policy);
  assert.equal(attestation.id, compiled.id);
  assert.equal(ship.captainReview.nextOfficerAt, 85);
  assert.doesNotThrow(() => C.validateProgram(ship.captain.fleetDirective.program));
  assert.throws(() => C.updateBriefing({ ...own[0].captain.program, reviewSeconds: 45 }, briefing),
    { code: "CAPTAIN_PROGRAM", field: "compiled" });
});

for (const canExtend of [true, false]) test(`review regression: duplicate repair ${canExtend ? "retains one capture route" : "is withheld without a viable route"}`, async t => {
  let attempts = 0, submitted;
  const own = ["a-1", "a-2"].map(id => reviewShip(id,
    { officerRouting: { available: { choice: false, conversation: false } } }));
  const f = await compactController(t, { opening: true, allowSubmissions: true,
    observationOverrides: { own, rules: { maxFlightHorizon: 4600 } }, respond(url, options) {
      if (!url.endsWith("/orders")) return;
      if (++attempts === 1) return forecastRejection(own.map(ship => failedCapture(ship.id)));
      submitted = JSON.parse(options.body).command;
    } });
  let checked = false;
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    let repair;
    await assert.rejects(tools.orders.call({ snapshotId, hypotheses: openingHypotheses, briefingDeferral: "No provider.",
      edits: [{ shipIds: ["a-1"], patch: { flight: captureFlight(4100) } },
        { shipIds: ["a-2"], patch: { flight: captureFlight(canExtend ? 3800 : 4100) } }] }), error => {
      repair = error.correctiveCall;
      return error.issues?.every(issue => issue.code === "PREDICTED_GOAL_TIMEOUT");
    });
    if (canExtend) {
      assert.equal((await tools.orders.call(repair.arguments)).sealed, true);
      assert.deepEqual(submitted.groups.map(group => [group.shipIds, group.flight]), [[["a-2"], captureFlight(4500)]]);
      assert.deepEqual(submitted.hold, ["a-1"]);
    } else assert.equal(repair, undefined);
    checked = true;
    return {};
  });
  assert.ok(checked, JSON.stringify(result.lastError));
});

test("review regression: fleet briefing preserves a bare hold without inventing a purpose", async t => {
  const S = require("../system-model.js"), w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 6 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(s => s.side === "a");
  ship.flight = { mode: "sequence", legs: [{ mode: "coast", duration: 180 }], startedAt: w.time };
  let command, validationFailure;
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: S.observe(w, "a"),
    respond(url, options) {
      if (!url.endsWith("/orders")) return;
      command = JSON.parse(options.body).command;
      try { S.validateSubmission(w, "a", command); }
      catch (error) { validationFailure = error.issues?.map(issue => issue.code) || error.message;
        return forecastRejection(error.issues || [{ message: error.message }]); }
    } });
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    await tools.orders.call({ snapshotId, continueRest: true, hold: [ship.id], briefAll: "Watch the approach.", hypotheses: openingHypotheses });
    return {};
  });
  assert.equal(validationFailure, undefined);
  assert.equal(result.lastReceipt?.action, "orders", JSON.stringify(result.lastError));
  assert.deepEqual(command.hold, [ship.id]);
  assert.ok(!command.holdPurposes?.length);
  assert.equal(command.groups[0].briefing, "Watch the approach.");
  assert.throws(() => S.validateSubmission(w, "a", { ...command, groups: [
    { ...command.groups[0], captain: { ...ship.captain.program, reviewSeconds: 45 } },
  ] }), error => error.issues?.some(issue => issue.code === "DUPLICATE_SHIP"));
});

test("first-seal repair replaces invalid deferral with one fleet brief and authored hypotheses", async t => {
  const ship = (id, mode, conversation) => ({ id, alive: true, layer: 2, x: 0, y: 0,
    flight: { mode: "coast" }, inventory: [{ id: `${id}:drive`, hp: 10, type: "drive" }],
    officerRouting: { mode, available: { choice: false, conversation } } });
  const own = [ship("a-1", "captain-default", true), ship("a-2", "deterministic", false)];
  let command;
  const f = await compactController(t, { opening: true, allowSubmissions: true, observationOverrides: { own },
    respond(url, options) { if (url.endsWith("/orders")) command = JSON.parse(options.body).command; } });
  const result = await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    let repair;
    await assert.rejects(tools.orders.call({ snapshotId, continueRest: true, hypotheses: [],
      briefingDeferral: "Not now." }), error => {
      assert.deepEqual(error.issues.map(i => i.code), ["FIRST_SEAL_HYPOTHESES", "BRIEFING_DEFERRAL_UNAVAILABLE",
        "FIRST_SEAL_BRIEFING", "FIRST_SEAL_IDLE_TASK"]);
      assert.deepEqual(error.issues[2].shipIds, ["a-1"]);
      repair = error.correctiveCall;
      return true;
    });
    assert.deepEqual(Object.keys(repair.arguments), ["repairId"]);
    await assert.rejects(tools.orders.call(repair.arguments),
      error => error.issues?.some(i => i.code === "FIRST_SEAL_HYPOTHESES") &&
        error.issues.some(i => i.code === "FIRST_SEAL_BRIEFING"));
    assert.equal(command, undefined);
    const briefAll = "Maintain the reserve; monitor the gateway; retain weapons posture and withdraw if isolated.";
    assert.equal((await tools.orders.call({ ...repair.arguments, briefAll, hypotheses: openingHypotheses })).sealed, true);
    assert.deepEqual(command.groups, [{ shipIds: ["a-1", "a-2"], briefing: briefAll }]);
    assert.deepEqual(command.hypotheses, openingHypotheses);
    assert.deepEqual(command.hold, ["a-1", "a-2"]);
  });
  assert.equal(result.lastReceipt?.action, "orders", JSON.stringify(result.lastError));
  assert.equal(result.lastReceipt.decisionNotes?.briefingDeferral, undefined);
  assert.equal(f.requests.filter(method => method === "POST").length, 1);
});

for (const direct of [false, true]) {
  test(`three capture routes seal after dropping the duplicate (${direct ? "direct flight" : "preset"})`, async t => {
    const f = await fixture(t, { side: "b", options: { seed: 981763927, relicSeed: 1662053481, budget: 125 } });
    async function call(side, action, body) {
      const r = await fetch(`${f.player.url}/api/system/matches/${f.game.matchId}${action ? "/" + action : ""}`, {
        headers: { Authorization: `Bearer ${f.game.players[side].token}`, "Content-Type": "application/json" },
        ...(action ? { method: "POST", body: JSON.stringify(body) } : {}) });
      const result = await r.json(); assert.ok(r.ok, JSON.stringify(result)); return result;
    }
    for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan });
    const reserve = Array.from({ length: 10 }, (_, i) => `b-${i + 5}`);
    const intent = [["b-1", "planet-1-moon-1"], ["b-3", "planet-3-moon-2"], ["b-4", "planet-4-moon-2"]];
    const runtime = playerRuntime(f.controller, { provider: { async run({ tools, prompt }) {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const changes = intent.map(([id, bodyId], i) => ({
        hulls: i ? [id] : [id, "b-2"],
        actions: [direct ? { action: "capture", bodyId } :
          { action: "capture-approach", bodyId,
            transitTimeout: 10000, approachTimeout: 10000, captureTimeout: 10000 }],
      }));
      const request = { snapshotId, changes,
        hold: [{ shipIds: reserve, purpose: "Reserve; review next turn.", untilTurn: 1 }],
        briefingDeferral: "No captain is configured.", hypotheses: openingHypotheses };
      let repair;
      await assert.rejects(tools.orders.call(request), error => {
        repair = error.correctiveCall;
        assert.equal(error.issues[0].code, direct ? "BODY_LAYER" : "CAPTURE_TARGET_INVALIDATED");
        if (!direct) {
          assert.equal(error.issues[0].shipId, "b-2");
          assert.equal(error.issues[0].targetReason, "secured");
        }
        assert.ok(error.repairChanges.some(change => change.shipId === "b-2" && /reserve/.test(change.route)));
        assert.equal(repair.tool, "orders");
        return true;
      });
      assert.equal((await call("b")).submitted, false);
      assert.equal((await tools.orders.call(repair.arguments)).sealed, true);
      return {};
    } } });
    try {
      const result = await runtime.step();
      assert.equal(result.lastReceipt?.action, "orders", JSON.stringify(result.lastError));
      const { ownPending } = await call("b");
      assert.deepEqual(ownPending.groups.map(g => [g.shipIds[0], g.flight.legs.find(l => l.mode === "capture").bodyId]), intent);
      assert.deepEqual(new Set(ownPending.hold), new Set([...reserve, "b-2"]));
    } finally { await runtime.close(); }
  });
}

  test("hypotheses committed through seal_draft and continue_orders survive a boundary restore only for their own side", async t => {
    const f = await fixture(t, { options: { budget: 25, decisionCadence: "standard", executionWindow: 60 } });
    let url = f.player.url;
    const call = async (side, action, body) => {
      const r = await fetch(`${url}/api/system/matches/${f.game.matchId}${action ? "/" + action : ""}`, {
        headers: { Authorization: `Bearer ${f.game.players[side].token}`, "Content-Type": "application/json" },
        ...(action ? { method: "POST", body: JSON.stringify(body) } : {}) });
      const result = await r.json(); assert.ok(r.ok, JSON.stringify(result)); return result;
    };
    for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan });
    const hypotheses = [{ claim: "PRIVATE A: a scout may advance.", test: "Survey the gateway." }];
    const provider = { async run({ tools, prompt }) {
      const brief = JSON.parse(prompt.split("\n")[0]), { snapshotId, turn } = brief;
      if (turn === 0) {
        const { own } = await call("a");
        const { draftId } = await tools.draft_edit.call({ snapshotId,
          hold: [{ shipIds: own.map(s => s.id), purpose: "Reserve; review next turn.", untilTurn: 1 }] });
        assert.equal((await tools.seal_draft.call({ draftId, snapshotId, validate: true,
          briefingDeferral: "Review next turn.", hypotheses })).sealed, true);
      } else {
        assert.deepEqual(brief.decisionBrief.hypotheses, hypotheses);
        assert.equal(brief.decisionBrief.newEvidenceSince.sinceEpoch, 0);
        assert.equal((await tools.continue_orders.call({ snapshotId })).sealed, true);
      }
      return {};
    } };
    const runtime = playerRuntime(f.controller, { provider });
    const otherHypotheses = [{ claim: "PRIVATE B: a picket may be waiting." }];
    const finish = async (turn, server) => {
      const { own } = await call("b");
      await call("b", "orders", { turn, command: { duration: 60, continue: own.map(s => s.id),
        ...(turn === 1 ? { hypotheses: otherHypotheses } : {}) } });
      const deadline = Date.now() + 30000;
      while ((await call("a")).turn === turn) {
        assert.ok(Date.now() < deadline, "Expected the next saved boundary.");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await server.waitForSave(f.game.matchId);
    };
    try {
      const first = await runtime.step();
      assert.equal(first.lastReceipt?.action, "orders", JSON.stringify(first.lastError));
      assert.doesNotMatch(JSON.stringify(await call("b")), /PRIVATE A/);
      await finish(0, f.server);
      assert.deepEqual((await call("a")).hypotheses, hypotheses);
      assert.doesNotMatch(JSON.stringify(await call("b")), /PRIVATE A/);
      const second = await runtime.step();
      assert.equal(second.lastReceipt?.turn, 1, JSON.stringify(second.lastError));
      await finish(1, f.server);
      assert.deepEqual((await call("a")).hypotheses, hypotheses);
    } finally { await runtime.close(); }
    await f.server.shutdown();
    const restored = createGameServer({ logDir: path.join(f.dir, "logs"), liveReplay: false });
    await new Promise(resolve => restored.listen(0, "127.0.0.1", resolve));
    try {
      url = `http://127.0.0.1:${restored.address().port}`;
      assert.equal((await call("a")).turn, 2);
      assert.deepEqual((await call("a")).hypotheses, hypotheses);
      assert.deepEqual((await call("b")).hypotheses, otherHypotheses);
      assert.doesNotMatch(JSON.stringify(await call("a")), /PRIVATE B/);
      assert.doesNotMatch(JSON.stringify(await call("b")), /PRIVATE A/);
    } finally { await restored.shutdown(); }
  });
test("continuation cannot bypass review when situation publishes a new boundary mid-invocation", async t => {
  const own = ["a-1", "a-2"].map(id => ({ id, alive: true, layer: 2, x: 0, y: 0,
    flight: { mode: "coast" }, inventory: [{ id, hp: 10, type: "drive" }] }));
  const f = await compactController(t, { allowSubmissions: true, observationOverrides: { own, contacts: [] } });
  f.setEpoch(1);
  await f.step(async ({ tools }) => {
    f.setEpoch(2);
    own[0] = { ...own[0], alive: false };
    const { snapshotId } = await tools.situation.call({});
    await assert.rejects(tools.continue_orders.call({ snapshotId }), error => error.issues?.[0]?.code === "DECISION_BOUNDARY_CHANGED");
  });
  assert.ok(!f.requests.includes("POST"));
  await f.step(async ({ tools, prompt }) => {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    await assert.rejects(tools.continue_orders.call({ snapshotId }), error => error.issues?.[0]?.code === "HYPOTHESES_REVIEW_REQUIRED");
    await tools.continue_orders.call({ snapshotId, hypotheses: openingHypotheses });
  });
});

test("v21 deployment rules distinguish minimum missile fit from optional support", async t => {
  const f = await compactController(t, { observationOverrides: { phase: "deployment", rules: { version: 21 } } });
  let reviewed = false;
  const state = await f.step(async ({ tools }) => {
    const rules = await tools.get_rules.call({ topic: "missile-strike" });
    const { text, recipe } = rules;
    assert.match(text, /Minimum missile fit: drive \+ warhead/);
    assert.match(text, /optional onboard deceiver can conceal emitted bands, not active echoes/);
    assert.match(text, /Sensor support can come from another hull in the same delivered contact picture/);
    assert.match(text, /Optional jammer support uses a deceiver in jam mode to raise sensor noise, not to cloak/);
    assert.match(text, /Timed previews open in planning.*fresh ranged designation/);
    assert.equal(recipe, undefined);
    assert.equal(tools.preview_pattern, undefined);
    const bytes = Buffer.byteLength(JSON.stringify(rules));
    assert.ok(bytes <= tools.get_rules.resultBytes);
    t.diagnostic(`deployment rules: ${bytes}/${tools.get_rules.resultBytes} bytes`);
    reviewed = true;
    return {};
  });
  assert.ok(reviewed, JSON.stringify(state.lastError));
});

test("fleet fit commits only named hulls and carries that split into first planning", async t => {
  const S = require("../system-model.js"), w = S.create(1573, 25);
  const plan = S.initialPlan("a", w.entryBearings.a, w.arrival, w), ids = plan.ships.map(s => s.id);
  assert.ok(ids.length > 1);
  const own = plan.ships.map(s => ({ id: s.id, alive: true, layer: 2, x: 0, y: 0,
    flight: { mode: "coast" }, inventory: [{ id: `${s.id}:drive`, hp: 10, type: "drive" }],
    officerRouting: { available: { choice: false, conversation: false } } }));
  const observationOverrides = { phase: "deployment", plan, rules: { budget: 25 }, own, costs: S.COSTS, contacts: [] };
  const matchId = require("node:crypto").randomUUID();
  const f = await compactController(t, { opening: true, matchId, observationOverrides, allowSubmissions: true,
    respond(url, options) { if (url.endsWith("/deploy") && options.method === "POST")
      return Response.json({ ...observationOverrides, matchId, side: "a", buildId: "view-test", turn: 0, time: 1000, submitted: true }); } });
  const fitted = await f.step(async ({ tools }) => {
    await strategy(tools);
    const { snapshotId } = await tools.situation.call({});
    const { draftId } = await tools.draft_edit.call({ snapshotId });
    const fit = await tools.deployment_strategy.call({ stage: "fleet_fit", draftId, snapshotId,
      committed: [ids[0]], rationale: "First hull surveys; unassigned hulls hold until the first delivered fix." });
    assert.deepEqual(fit.roles, { committed: [ids[0]], unassigned: ids.slice(1) });
    await tools.seal_draft.call({ draftId, snapshotId });
    return {};
  });
  assert.equal(fitted.lastReceipt?.action, "deploy", JSON.stringify(fitted.lastError));
  observationOverrides.phase = "planning";
  const first = await f.step(async ({ tools, prompt }) => {
    const b = JSON.parse(prompt.split("\n")[0]);
    assert.deepEqual(b.decisionBrief.fleetFit, { committed: [ids[0]], unassigned: ids.slice(1) });
    assert.match(prompt, /briefAll.*briefingDeferral/s);
    assert.ok(own.every(s => s.flight.mode === "coast"));
    await tools.continue_orders.call({ snapshotId: b.snapshotId, briefingDeferral: "No captain provider configured.",
      hypotheses: openingHypotheses,
      hold: [{ shipIds: ids, purpose: "Await site evidence before assigning routes.", untilTurn: 1 }] });
    return {};
  });
  assert.equal(first.lastReceipt?.turn, 0, JSON.stringify(first.lastError));
  assert.match(first.lastReceipt.decisionNotes.briefingDeferral, /no captain/i);
});
test("fleet fit uses validated formed child IDs, including on implicit validation", async t => {
  const S = require("../system-model.js"), F = require("./fixtures/pattern-sortie.cjs");
  const w = S.create(1573, 83), current = S.observe(w, "a");
  const plan = F.deployment("a", w.entryBearings.a);
  const source = { id: require("node:crypto").randomUUID(), revision: 1 };
  plan.ships[0].deployFormed = { patternId: source.id, revision: source.revision, formation: "box" };
  const definitions = new Map([[plan.ships[0].id, { lowered: require("../pattern-compile.cjs").lower(F.bundle()), source }]]);
  const ids = [...plan.ships.map(s => s.id), ...S.validateDeployment(w, "a", plan, definitions).formed[0].slots.map(s => s.shipId)];
  const child = ids.at(-1), nonexistent = "a-picket-999";
  let validations = 0;
  const f = await compactController(t, { opening: true, observationOverrides: { ...current, plan }, allowSubmissions: true,
    respond(url, options) {
      if (url.endsWith("/validate") && options.method === "POST") {
        validations++;
        return Response.json(S.validateDeployment(w, "a", JSON.parse(options.body).plan, definitions));
      }
    } });
  await f.step(async ({ tools }) => {
    await strategy(tools);
    const { snapshotId } = await tools.situation.call({});
    const { draftId } = await tools.draft_edit.call({ snapshotId });
    const args = { stage: "fleet_fit", draftId, snapshotId, rationale: "One picket screens; the rest watch." };
    const fit = await tools.deployment_strategy.call({ ...args, committed: [child] });
    assert.deepEqual(fit.roles, { committed: [child], unassigned: ids.slice(0, -1) });
    await assert.rejects(() => tools.deployment_strategy.call({ ...args, committed: [nonexistent] }),
      e => e.code === "INVALID_COMMAND" && /validat/i.test(e.recovery));
    assert.equal(validations, 1);
  });
  assert.equal(validations, 1);
});

test("ACP reloads the same durable session and exact paged results after process loss", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-acp-reload-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let launches = 0, loads = 0, creates = 0, compactions = 0, missions = 0, reference, loadSupported = true, compactUsage = 100;
  const launch = (_command, args) => {
    launches++;
    const invocation = launches, child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null;
    child.kill = () => { if (child.exitCode === null) { child.exitCode = 0; child.emit("exit", 0); } };
    const emit = value => child.stdout.write(JSON.stringify(value) + "\n");
    const reply = (id, result) => emit({ jsonrpc: "2.0", id, result });
    const update = value => emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "durable-session", update: value } });
    child.stdin = new Writable({ write(data, _encoding, done) {
      Promise.resolve().then(async () => {
        const m = JSON.parse(data);
        if (m.method === "initialize") reply(m.id, { protocolVersion: 1, agentCapabilities: { loadSession: loadSupported } });
        else if (m.method === "session/new") { creates++; reply(m.id, { sessionId: "durable-session" }); }
        else if (m.method === "session/load") {
          loads++; assert.equal(m.params.sessionId, "durable-session");
          assert.equal(m.params.mcpServers[0].type, "http");
          update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] });
          reply(m.id, {});
        } else if (m.method === "session/set_config_option") reply(m.id, { configOptions: [{ id: m.params.configId, currentValue: m.params.value }] });
        else if (m.method === "session/prompt") {
          if (m.params.prompt[0].text === "/compact") {
            compactions++;
            update({ sessionUpdate: "usage_update", used: compactUsage, size: 100000 });
            reply(m.id, { stopReason: "end_turn" }); return;
          }
          const publicBriefing = m.params.prompt[0].text === "Public game rules.";
          if (!publicBriefing) {
            missions++;
            const config = JSON.parse(await fs.readFile(args[args.indexOf("--additional-mcp-config") + 1].slice(1), "utf8")).mcpServers.ship;
            const response = await (await fetch(config.url, { method: "POST",
              headers: { ...config.headers, "Content-Type": "application/json" }, body: JSON.stringify({
                jsonrpc: "2.0", id: 1, method: "tools/call", params: invocation === 1 ?
                  { name: "observe", arguments: {} } :
                  { name: "read_context_result", arguments: { resultId: reference, path: ["privateValue"] } },
              }) })).json();
            const value = JSON.parse(response.result.content[0].text);
            if (invocation === 1) {
              reference = value.resultId; assert.ok(reference);
              child.kill(); return;
            }
            assert.equal(value.value, "private evidence");
          }
          update({ sessionUpdate: "usage_update", used: 1000, size: 100000 });
          reply(m.id, { stopReason: "end_turn" });
        }
      }).then(() => done(), error => done(error));
    } });
    return child;
  };
  const options = { model: "fixture-model", agentFile: path.join(__dirname, "../.github/agents/cbeams-player.md"),
    sessionDirectory: dir, launch, limits: { windowTokens: 100000, inputTokens: 90000, outputTokens: 10000,
      framingTokens: 16384, source: "test" } };
  const input = { publicBriefing: "Public game rules.", prompt: "Observe", tools: { observe: { description: "Own evidence",
    inputSchema: { type: "object", description: "x".repeat(18000) },
    call: async () => ({ privateValue: "private evidence", large: "x".repeat(10000) }) } } };
  await assert.rejects(copilotACP(options).run(input, { signal: AbortSignal.timeout(5000) }), { code: "CAPTAIN_TRANSPORT" });
  const provider = copilotACP(options); t.after(() => provider.close());
  const resumed = await provider.run(input, { signal: AbortSignal.timeout(5000) });
  assert.equal(resumed.metadata.sessionId, "durable-session");
  assert.equal(creates, 1); assert.equal(loads, 1);
  assert.equal(compactions, 0);
  assert.equal(resumed.metadata.context.nativeManaged, true);
  assert.equal((await readJSON(path.join(dir, "session.json"))).sessionId, "durable-session");
  const saturated = await readJSON(path.join(dir, "session.json"));
  await provider.close();
  saturated.context.usedUpperBound = "invalid legacy counter";
  await atomicJSON(path.join(dir, "session.json"), saturated);
  const compacted = await provider.run(input, { signal: AbortSignal.timeout(5000) });
  assert.equal(compactions, 0);
  assert.equal(compacted.metadata.sessionId, "durable-session");
  assert.equal(compacted.metadata.context.nativeManaged, true);
  await provider.close();
  loadSupported = false;
  await assert.rejects(copilotACP(options).run(input, { signal: AbortSignal.timeout(5000) }), { code: "CAPTAIN_CONFIGURATION" });
  assert.equal(creates, 1, "An unavailable original session must not be silently replaced.");
});
function publicACP(options = {}) {
  const requests = [], launches = [], directories = [];
  const launch = (_command, args, launchOptions) => {
    launches.push(args);
    directories.push(launchOptions.cwd);
    const sessionId = options.uniqueSessions ? `fixture-session-${launches.length}` : "same-game-session";
    const child = new EventEmitter(); let subscription;
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null;
    child.kill = () => { subscription?.abort(); if (child.exitCode === null) { child.exitCode = 0; child.emit("exit", 0); } };
    const emit = value => child.stdout.write(JSON.stringify(value) + "\n");
    const update = value => emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
    const usage = () => update({ sessionUpdate: "usage_update", used: 1000, size: options.window || 272000 });
    child.stdin = new Writable({ write(data, _encoding, done) {
      Promise.resolve().then(async () => {
        const m = JSON.parse(data); requests.push(m);
        const reply = result => emit({ jsonrpc: "2.0", id: m.id, result });
        if (m.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
        else if (m.method === "session/new") reply({ sessionId });
        else if (m.method === "session/load") {
          if (options.replayUsage) update({ sessionUpdate: "usage_update", used: 999999, size: 1 });
          reply({});
        } else if (m.method === "session/set_config_option") {
          if (m.params.configId === "model" && options.metadata) usage();
          reply({ configOptions: [{ id: m.params.configId, currentValue: m.params.value }] });
        } else if (m.method === "session/prompt") {
          const text = m.params.prompt[0].text;
          const config = JSON.parse(await fs.readFile(args[args.indexOf("--additional-mcp-config") + 1].slice(1), "utf8"));
          const [namespace, broker] = Object.entries(config.mcpServers)[0];
          const call = async (name, arguments_ = {}) => (await (await fetch(broker.url, { method: "POST",
            headers: { ...broker.headers, "Content-Type": "application/json" }, body: JSON.stringify({
              jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: arguments_ },
            }) })).json()).result;
          if (!subscription) {
            subscription = new AbortController();
            const stream = await fetch(broker.url, { headers: broker.headers, signal: subscription.signal });
            (async () => {
              for await (const chunk of stream.body) if (Buffer.from(chunk).toString().includes("list_changed"))
                await fetch(broker.url, { method: "POST", headers: { ...broker.headers, "Content-Type": "application/json" },
                  body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list" }) });
            })().catch(() => {});
          }
          if (text === "Public game rules and purchases.") {
            await options.onPublic?.({ call, namespace });
            if (!options.noUsage) usage();
          } else {
            await options.onMission?.({ text, call, namespace, update });
            if (!options.noUsage) usage();
          }
          update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The supplied game information is available." } });
          reply({ stopReason: "end_turn" });
        }
      }).then(() => done(), done);
    } });
    return child;
  };
  return { launch, requests, launches, directories };
}
test("ACP captain native parallel cohorts count once across separate HTTP callbacks", async t => {
  const S = require("../system-model.js"), C = require("../captain-model.js");
  const O = require("../officer-policy.cjs"), Orders = require("../captain-orders.js");
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, sensor: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0];
  C.assign(ship, Orders.compile({ orders: "Keep sensors passive; watch for danger." }, ship));
  const fixture = publicACP({ onMission: async ({ call, update }) => {
    let id = 0;
    const cohort = async entries => {
      const ids = entries.map(() => String(++id));
      for (const toolCallId of ids) update({ sessionUpdate: "tool_call", toolCallId, status: "in_progress" });
      await Promise.all(entries.map(([name, args]) => call(name, args)));
      for (const toolCallId of ids) update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    };
    await cohort([["situation", {}], ["get_rules", { topic: "basics" }], ["open_program_editor", {}]]);
    await cohort([["revise_watch", { program: { watch: { options: [], wakeWhen: [] }, responses: [] } }],
      ["stage_actions", { changes: [{ action: "sensor", settings: { active: false } }] }]]);
    await cohort([["submit_decision", { reason: "Compiled passive watch." }]]);
  } });
  const provider = copilotACP({ model: "test-model", agentFile: path.join(__dirname, "../.github/agents/cbeams-captain.md"),
    launch: fixture.launch });
  t.after(() => provider.close());
  const runtime = Object.assign(C.createRuntime({ strategy: O.officers({
    decision: { id: "unused", version: "1", prepare() { assert.fail("Compiler does not need the watch"); }, choose() {} },
    conversation: provider, conversationScope: "acp-round-test" }) }), { turn: 0 });
  await C.review(w, S, runtime);
  assert.equal(ship.captain.pending?.applyAt, 15, ship.captain.lastDecision?.error?.code);
  assert.deepEqual(ship.captain.pending.entry.providerMetadata.toolCalls.map(call => call.round), [1, 1, 1, 2, 2, 3]);
});
test("shared no-directory ACP conversations isolate concurrent receivers and clean every owned workspace", async () => {
  const fixture = publicACP({ uniqueSessions: true, onMission: async ({ text, call }) => {
    const expected = text.includes("PRIVATE_A") ? "PRIVATE_A" : "PRIVATE_B";
    const result = JSON.parse((await call("inspect")).content[0].text);
    assert.equal(result.mission, expected);
    assert.ok(!text.includes(expected === "PRIVATE_A" ? "PRIVATE_B" : "PRIVATE_A"));
  } });
  const provider = copilotACP({ model: "test-model", agentFile: path.join(__dirname, "../.github/agents/cbeams-captain.md"),
    launch: fixture.launch });
  try {
    const results = await Promise.all(["PRIVATE_A", "PRIVATE_B"].map(mission => provider.run({
      receiverId: mission, prompt: mission, tools: { inspect: { inputSchema: { type: "object" },
        description: "Own scoped evidence", call: async () => ({ mission }) } },
    })));
    assert.notEqual(results[0].metadata.sessionId, results[1].metadata.sessionId);
    assert.equal(fixture.launches.length, 2);
    assert.equal(new Set(fixture.directories).size, 2);
    assert.equal(fixture.requests.filter(request => request.method === "session/load").length, 0);
    for (const dir of fixture.directories) await assert.rejects(fs.access(dir), { code: "ENOENT" });
  } finally { await provider.close(); }
});
test("persistent ACP rejects another receiver scope before any new model request", async t => {
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".acp-receiver-test-"));
  const fixture = publicACP(), options = { model: "test-model",
    agentFile: path.join(__dirname, "../.github/agents/cbeams-captain.md"), sessionDirectory: dir, launch: fixture.launch };
  const provider = copilotACP(options);
  t.after(async () => { await provider.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const input = { receiverId: '["match-a/side-a","ship-a"]', prompt: "PRIVATE_A", tools: {} };
  await provider.run(input);
  await assert.rejects(provider.run({ ...input, receiverId: '["match-a/side-a","ship-b"]' }), { code: "CAPTAIN_CONFIGURATION" });
  assert.equal(fixture.requests.filter(request => request.method === "session/prompt").length, 1);
  const cold = copilotACP(options);
  try {
    await assert.rejects(cold.run({ ...input, receiverId: '["match-b/side-a","ship-a"]' }), { code: "CAPTAIN_CONFIGURATION" });
    assert.equal(fixture.launches.length, 1);
    await cold.run(input);
    assert.equal(fixture.launches.length, 2);
    assert.equal(fixture.requests.filter(request => request.method === "session/new").length, 1);
  } finally { await cold.close(); }
});
test("warm ACP decisions reuse one connection with no admission model turns; namespaces remain pinned", async t => {
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".acp-public-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let missions = 0;
  const fixture = publicACP({ metadata: true, onMission: async ({ text, call, namespace }) => {
    if (++missions === 1) assert.match(text, /Public game rules and purchases/);
    else assert.doesNotMatch(text, /Public game rules and purchases/);
    assert.match(text, /CURRENT_OWN_STATE/);
    if (missions < 3) {
      assert.match(text, new RegExp(`ROUND_TIMING_${missions}`));
      assert.doesNotMatch(text, new RegExp(`ROUND_TIMING_${missions === 1 ? 2 : 1}`));
    } else {
      assert.doesNotMatch(text, /ROUND_TIMING_/);
      assert.match(text, /Wall-clock budget:/);
    }
    assert.equal(namespace, "game");
    assert.equal((await call(missions < 3 ? "inspect" : "submit_debrief")).isError, undefined);
    if (missions === 3) assert.equal((await call("inspect")).isError, true);
  } });
  const limits = { source: "test catalogue", windowTokens: 1000000, inputTokens: 872000,
    outputTokens: 128000, framingTokens: 32768 };
  const options = { model: "test-model", agentFile: path.join(__dirname, "../.github/agents/cbeams-player.md"),
    namespace: "game", sessionDirectory: dir, launch: fixture.launch, limits };
  const input = { publicBriefing: "Public game rules and purchases.", prompt: "CURRENT_OWN_STATE",
    tools: { inspect: { description: "Current state", inputSchema: { type: "object" }, call: async () => ({ own: true }) } } };
  const provider = copilotACP(options); t.after(() => provider.close());
  const timing = n => ({ text: () => `ROUND_TIMING_${n}`, fields: () => ({
    planningClock: { state: n === 1 ? "deployment" : "running-low", bankSecondsRemaining: n === 1 ? 2700 : 12 } }) });
  const first = await provider.run(input, { signal: AbortSignal.timeout(5000), timing: timing(1) });
  assert.equal(first.metadata.publicBriefingSent, false);
  assert.equal(first.metadata.context.nativeManaged, true);
  assert.equal(fixture.requests.filter(m => m.method === "session/prompt").length, 1);
  const args = fixture.launches[0];
  assert.ok(args.includes("--no-custom-instructions"));
  assert.ok(args.includes("--disable-builtin-mcps"));
  assert.match(args.find(a => a.startsWith("--available-tools=")), /game\/\*/);
  assert.doesNotMatch(args.find(a => a.startsWith("--available-tools=")), /ship-|bash|view/);
  const saved = await readJSON(path.join(dir, "session.json"));
  assert.equal(saved.namespace, "game");
  fixture.requests.length = 0;
  const resumed = await provider.run(input, { signal: AbortSignal.timeout(5000), timing: timing(2) });
  assert.equal(resumed.metadata.sessionId, first.metadata.sessionId);
  assert.equal(resumed.metadata.namespace, "game");
  assert.equal(fixture.requests.some(m => m.method === "session/load"), false);
  assert.equal(fixture.launches.length, 1);
  assert.equal(fixture.requests.filter(m => m.method === "session/prompt").length, 1);
  assert.doesNotMatch(JSON.stringify(fixture.requests), /READY|handshake|acknowledge/);
  await provider.run({ ...input, tools: { submit_debrief: { description: "Offline reflection", inputSchema: { type: "object" },
    call: async () => ({ completed: true }) } } }, { signal: AbortSignal.timeout(5000) });
  assert.equal(fixture.launches.length, 1);
  await provider.close();
  await assert.rejects(copilotACP({ ...options, namespace: "different" }).run(input), { code: "CAPTAIN_CONFIGURATION" });
});
test("ACP private tools are independent of replayed native usage and brief only once", async t => {
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".acp-public-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let privateReads = 0, publicBriefings = 0;
  const options = { replayUsage: true, onPublic: async ({ call }) => {
    publicBriefings++;
    const denied = await call("inspect");
    assert.equal(denied.isError, true);
    const error = JSON.parse(denied.content[0].text);
    assert.equal(error.code, "CAPTAIN_CONTEXT_UNREADY");
    assert.ok(error.recovery);
    assert.doesNotMatch(error.message + error.recovery, /READY|handshake|acknowledge/);
  }, onMission: async ({ call }) => assert.equal((await call("inspect")).isError, undefined) };
  const fixture = publicACP(options);
  const provider = copilotACP({ model: "test-model", agentFile: path.join(__dirname, "../.github/agents/cbeams-captain.md"),
    sessionDirectory: dir, launch: fixture.launch, limits: { source: "test catalogue", windowTokens: 1000000,
      inputTokens: 872000, outputTokens: 128000, framingTokens: 32768 } });
  t.after(() => provider.close());
  const input = { publicBriefing: "Public game rules and purchases.", prompt: "RECEIVER_OWN_STATE",
    tools: { inspect: { description: "Own state", inputSchema: { type: "object" }, call: async () => { privateReads++; return {}; } } } };
  const first = await provider.run(input, { signal: AbortSignal.timeout(5000) });
  assert.equal(first.metadata.publicBriefingSent, false);
  assert.equal(privateReads, 1);
  await provider.close();
  const filename = path.join(dir, "session.json"), record = await readJSON(filename);
  delete record.namespace;
  await atomicJSON(filename, record);
  const second = await provider.run(input, { signal: AbortSignal.timeout(5000) });
  assert.equal(second.metadata.namespace, "ship", "Legacy sessions retain their original namespace.");
  assert.equal(second.metadata.sessionId, first.metadata.sessionId);
  assert.equal(second.metadata.context.nativeManaged, true);
  assert.equal(publicBriefings, 0);
  assert.equal(privateReads, 2);
  assert.equal(fixture.requests.filter(m => m.method === "session/new").length, 1);
  const changedPersona = path.join(dir, "changed.md");
  await fs.writeFile(changedPersona, (await fs.readFile(path.join(__dirname, "../.github/agents/cbeams-captain.md"), "utf8")) + "\n");
  await provider.close();
  await assert.rejects(copilotACP({ model: "test-model", agentFile: changedPersona, sessionDirectory: dir,
    launch: fixture.launch }).run(input, { signal: AbortSignal.timeout(5000) }), { code: "CAPTAIN_CONFIGURATION" });
  assert.equal(fixture.launches.length, 2, "Persona/hash mismatch blocks before launch; no silent migration.");
});
test("missing or small native-window telemetry never blocks an ACP task", async t => {
  for (const options of [{ noUsage: true }, { window: 160000 }]) {
    const dir = await fs.mkdtemp(path.join(process.cwd(), ".acp-public-test-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    let missions = 0;
    const fixture = publicACP({ ...options, onMission: () => { missions++; } });
    const provider = copilotACP({ model: "test-model", agentFile: path.join(__dirname, "../.github/agents/cbeams-player.md"),
      sessionDirectory: dir, launch: fixture.launch, limits: { source: "test catalogue", windowTokens: 1000000,
        inputTokens: 872000, outputTokens: 128000, framingTokens: 32768 } });
    t.after(() => provider.close());
    await provider.run({ publicBriefing: "Public game rules and purchases.", prompt: "CURRENT_OWN_STATE", tools: {} },
      { signal: AbortSignal.timeout(5000) });
    assert.equal(missions, 1);
    assert.equal(fixture.requests.filter(m => m.method === "session/prompt").length, 1);
    await provider.close();
  }
});
test("durable decision activity counts commander decision tools, including rejected calls, but not polls or restarts", async t => {
  const f = await fixture(t);
  const aborted = () => Object.assign(new Error("timeout"), { code: "CAPTAIN_ABORTED" });
  await playerRuntime(f.controller, { provider: { async run({ tools }) {
    await tools.deployment_strategy.call({ stage: "status" });
    await strategy(tools);
    const observation = await tools.situation.call({});
    await assert.rejects(tools.draft_edit.call({ snapshotId: "stale-snapshot" }));
    const draft = await tools.draft_edit.call({ snapshotId: observation.snapshotId });
    await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: observation.snapshotId });
    await tools.situation.call({});
    throw aborted();
  } } }).step();
  const first = (await status(f.controller)).decisionActivity;
  assert.equal(first.calls, 4, "strategy, rejected edit, edit and validation; status/situation reads are polls");
  assert.equal(first.tool, "validate_draft");
  assert.equal(first.phase, "deployment");
  await playerRuntime(f.controller, { provider: { async run({ tools }) {
    await tools.situation.call({}); await tools.deployment_strategy.call({ stage: "status" });
    throw aborted();
  } } }).step();
  assert.deepEqual((await status(f.controller)).decisionActivity, first);
});
