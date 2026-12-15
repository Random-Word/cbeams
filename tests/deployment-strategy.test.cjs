"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true });
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const Player = require("../system-acp-player.cjs");
const Play = require("../play-state.js");
const { atomicJSON, readJSON } = require("../durable-store.cjs");
const { serveTools } = require("../officer-acp.cjs");
const { strategy, fleetFit, facets } = require("./helpers/deployment-strategy.cjs");
const clone = value => JSON.parse(JSON.stringify(value));
const digest = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function fixture(t, { phase = "deployment", provider = "sdk" } = {}) {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "deployment-strategy-")), controller = path.join(dir, "controller");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const matchId = crypto.randomUUID(), credential = path.join(dir, "own.json");
  await atomicJSON(credential, { url: "http://127.0.0.1:12345", matchId, side: "a", token: "private-test-only" });
  await Player.initialize({ dir: controller, playerFile: credential, model: "future-model", provider });
  let time = Date.now(), run, lost = false, accepted = null, calls = [], providerCalls = 0;
  const current = { matchId, side: "a", buildId: "immutable-test-build", phase, turn: 0, time: 0,
    own: [], contacts: [], relic: {}, events: [], submitted: false, resolving: false,
    rules: { version: 21, budget: 91, victoryTarget: 1, relicCount: 4, surveyDwell: 137, captureAltitude: 85,
      captureSpeed: 3, excavationDwell: 1400, captureDwell: 41, fixedPlanningWindow: 600, outerRadius: 9000000 },
    objectives: { target: 1, total: 4, score: { a: 0, b: 0 } },
    costs: { drive: 3, sensor: 7, capture: 5, laser: 6, shield: 4, deceiver: 8, warhead: 2 },
    layers: [{ layer: 0, scale: 1 }, { layer: 1, scale: .25 }],
    bodies: [{ id: "public-saffron", parentId: null, x: 123000, y: -45000, radius: 800, layer: 0 }],
    arrival: { layer: 2, speed: 240, maxSpeed: 600, radius: 1000000, bearing: .2, halfWidth: .3 },
    plan: { bearing: .2, heading: 3, speed: 240, ships: [{ id: "a-retriever", name: "Retriever", offset: 0,
      modules: { drive: 2, sensor: 1, capture: 1 }, systems: {} }] } };
  const request = async (url, options) => {
    const body = options.body && JSON.parse(options.body), action = url.split("/").at(-1);
    calls.push({ action, method: options.method, body });
    if (options.method === "GET") return Response.json(current);
    if (action === "validate") return Response.json({ valid: true });
    if (action === "receipt") return Response.json(accepted ? { accepted: true, hash: digest(accepted) } : { accepted: false });
    assert.ok(["deploy", "orders"].includes(action), "Only ordinary explicit mutations are allowed.");
    accepted = body; current.submitted = true;
    if (lost) { lost = false; throw new Error("Injected lost accepted reply"); }
    return Response.json(current);
  };
  return { controller, current, calls, get accepted() { return accepted; }, get providerCalls() { return providerCalls; },
    loseReply: () => { lost = true; },
    step: async fn => {
      run = fn; time += 60000;
      const runtime = Player.playerRuntime(controller, { now: () => time, request,
        provider: { run: async input => {
          providerCalls++;
          return run(require("./helpers/order-tool-input.cjs").scriptedGame(input));
        } } });
      try { return await runtime.step(); } finally { await runtime.close(); }
    } };
}
test("deployment exposes strike fit requirements without opening planning tools", async t => {
  const f = await fixture(t);
  let checked = false;
  await f.step(async ({ tools }) => {
    assert.equal(tools.preview_pattern, undefined);
    assert.equal(tools.stage_pattern, undefined);
    const result = await tools.get_rules.call({ topic: "missile-strike" });
    assert.deepEqual(Object.keys(result), ["topic", "guide", "text"]);
    assert.match(result.text, /open in planning/i);
    assert.doesNotMatch(result.text, /preview_pattern|stage_pattern|orders\(/);
    checked = true;
    return {};
  });
  assert.ok(checked);
  assert.equal(f.calls.filter(call => call.method === "POST").length, 0);
});
test("SDK and ACP commanders receive actual current public context before their authored strategy and fleet choice", async t => {
  for (const provider of ["sdk", "acp"]) {
    const f = await fixture(t, { provider });
    const result = await f.step(async ({ tools, prompt, publicBriefing }) => {
      const brief = JSON.parse(prompt.split("\n")[0]), pub = brief.publicBriefing;
      assert.equal(brief.game, undefined, "The common briefing supplies game framing once.");
      assert.match(publicBriefing, /fictional 2D relic-retrieval strategy game/);
      assert.match(brief.playProcess, /skilled opponent.*fleet design.*arrival trajectories.*sensing geometry.*tactical timing/);
      assert.match(brief.playProcess, /zero simulated time.*arrival limits.*gateways and catalogue.*neutral starting reference/);
      assert.deepEqual(brief.template.ships.map(ship => ship.id), f.current.plan.ships.map(ship => ship.id));
      const fields = Object.keys(brief);
      assert.ok(fields.indexOf("publicBriefing") >= 0 && fields.indexOf("publicBriefing") < fields.indexOf("template"),
        "Current rules/objective precede the editable fleet, after the shared game framing.");
      assert.equal(pub.rules, undefined, "Full mechanics are requested by topic, not repeated in assembly.");
      assert.equal(pub.rulesVersion, f.current.rules.version);
      assert.equal(pub.objective, "Extract 1 of 4 relics to win.");
      assert.equal(pub.resources.budget, 91);
      assert.deepEqual(pub.resources.moduleCosts, f.current.costs);
      assert.equal(pub.mechanics, undefined);
      assert.equal(pub.assemblyProcess, undefined);
      assert.equal(tools.preview_pattern, undefined, "deployment has no strike planner");
      assert.match((await tools.get_rules.call({ topic: "capture" })).text, /layer 0.*qualification.*85 km.*3 km\/s.*1400 s.*41 s/);
      assert.match((await tools.get_rules.call({ topic: "survey" })).text, /137 effective evidence seconds/);
      let navigation = await tools.get_rules.call({ topic: "navigation" }), navigationText = navigation.text;
      while (navigation.next?.arguments.subtopic === "navigation") {
        navigation = await tools.get_rules.call(navigation.next.arguments);
        navigationText += navigation.text;
      }
      assert.match(navigationText, /Cargo carriers cannot translate/);
      assert.match((await tools.get_rules.call({ topic: "combat" })).text, /Use delivered contacts only/);
      assert.deepEqual(pub.resources.operationLimits, { surveyDwell: 137, captureAltitude: 85,
        captureSpeed: 3, outerRadius: 9000000 });
      assert.deepEqual(pub.map.bodies[0], ["public-saffron", null, 123000, -45000, 800]);
      assert.ok(publicBriefing.startsWith(require("../system-player-run.cjs").playerBriefForPhase("deployment")));
      assert.match(prompt, /Action: record strategy → edit fleet → validate → fleet_fit → seal_draft/);
      assert.doesNotMatch(prompt, /pre-match-working-strategy-v1|optional (?:working )?strategy|sleep/i);
      assert.deepEqual(Object.keys(tools), Player.deploymentToolNames);
      assert.equal(tools.orders, undefined);
      const status = await tools.deployment_strategy.call({ stage: "status" });
      assert.equal(status.stage, "strategy");
      await tools.inspect.call({ kind: "map", facet: "deployment" });
      await tools.inspect.call({ kind: "map", facet: "catalogue" });
      await tools.get_rules.call({ topic: "capture" });
      await tools.recovery_status.call({});
      await assert.rejects(tools.draft_edit.call({ snapshotId: status.snapshotId }), error =>
        error.code === "INVALID_COMMAND" && /stage:strategy/.test(error.recovery));
      await assert.rejects(tools.seal_draft.call({ draftId: "not-yet", snapshotId: status.snapshotId }), { code: "INVALID_COMMAND" });
      assert.equal(f.calls.filter(call => call.method === "POST").length, 0);
      const plan = await strategy(tools);
      assert.equal(plan.stage, "fleet"); assert.equal(plan.strategy.author, "same-player-context");
      const draft = await tools.draft_edit.call({ snapshotId: status.snapshotId });
      assert.match(draft.newDraft, /Started draft/);
      assert.match(draft.validation, /^required/);
      assert.deepEqual(draft.next, { tool: "validate_draft", draftId: draft.draftId, snapshotId: draft.snapshotId,
        then: ["deployment_strategy stage:fleet_fit", "seal_draft"] });
      await assert.rejects(tools.deployment_strategy.call({ stage: "fleet_fit", draftId: draft.draftId,
        snapshotId: draft.snapshotId, rationale: " " }), { code: "INVALID_COMMAND" });
      // G25: deployment honours validate:true, then names the exact missing fleet_fit call.
      await assert.rejects(tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId, validate: true }), error =>
        error.code === "INVALID_COMMAND" && error.recovery.includes("deployment_strategy(" +
          JSON.stringify({ stage: "fleet_fit", draftId: draft.draftId, snapshotId: draft.snapshotId }).slice(0, -1)));
      assert.equal((await Player.status(f.controller)).draft.valid, true, "seal_draft validate:true validated the deployment draft");
      const fit = await fleetFit(tools, draft);
      assert.equal(fit.implicitValidation, undefined, "an already validated draft is not revalidated");
      assert.equal(fit.stage, "seal"); assert.equal(fit.fleetFit.draftHash, draft.hash);
      const durable = await Player.status(f.controller);
      assert.equal(durable.deploymentPlanning.stage, "seal");
      const record = durable.deploymentStrategy;
      assert.ok(record.briefing.sequence < record.strategy.sequence);
      assert.ok(record.strategy.sequence < durable.draft.assemblySequence);
      assert.ok(durable.draft.assemblySequence < durable.draft.validation.sequence);
      assert.ok(durable.draft.validation.sequence < record.fleetFit.sequence);
      assert.equal(record.briefing.public.rulesVersion, f.current.rules.version);
      assert.deepEqual(record.briefing.public.resources.operationLimits, pub.resources.operationLimits);
      await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
      return { metadata: { sessionId: "original-conversation" } };
    });
    assert.equal(result.phase, "waiting", JSON.stringify(result.lastError));
    assert.equal(result.metrics.deployments, 1); assert.equal(result.pending, null);
    assert.equal(result.lastReceipt.action, "deploy");
    assert.equal(result.lastReceipt.hash, digest(f.accepted));
    assert.equal(result.deploymentStrategy.fleetFit.submissionHash, result.lastReceipt.hash);
    assert.deepEqual(f.accepted, { plan: f.current.plan });
    assert.equal(f.providerCalls, 1, "The complete workflow fits in the ordinary invocation.");
    assert.equal(f.calls.filter(call => call.action === "deploy").length, 1);
    t.diagnostic(JSON.stringify({ syntheticSequencingProof: {
      provider, briefing: result.deploymentStrategy.briefing,
      strategy: result.deploymentStrategy.strategy,
      assembly: { sequence: result.draft.assemblySequence, draftId: result.draft.id },
      validation: result.draft.validation, fleetFit: result.deploymentStrategy.fleetFit,
      receipt: result.lastReceipt, verification: Player.deploymentStrategyContract.verification,
    } }));
  }
});
test("strategy and exact-fleet fit survive reconnect; draft changes and strategy revisions require a fresh fit", async t => {
  const f = await fixture(t); let original, firstDraft;
  const filename = path.join(f.controller, "state.json"), retained = await readJSON(filename);
  retained.sessionId = "original-conversation"; await atomicJSON(filename, retained);
  const first = await f.step(async ({ tools }) => {
    original = await strategy(tools);
    firstDraft = await tools.draft_edit.call({ snapshotId: original.snapshotId });
    await tools.validate_draft.call({ draftId: firstDraft.draftId, snapshotId: firstDraft.snapshotId });
    await fleetFit(tools, firstDraft);
    throw Object.assign(new Error("Injected disconnect"), { code: "CAPTAIN_TRANSPORT" });
  });
  assert.equal(first.phase, "recovering");
  assert.equal(first.sessionId, "original-conversation");
  const second = await f.step(async ({ tools, prompt }) => {
    const recovered = await tools.deployment_strategy.call({ stage: "status" });
    assert.equal(recovered.stage, "seal"); assert.deepEqual(recovered.strategy, original.strategy);
    assert.match(prompt, new RegExp(original.strategy.id));
    const changed = clone(f.current.plan); changed.ships[0].modules.drive++;
    let draft = await tools.draft_edit.call({ snapshotId: recovered.snapshotId, plan: changed });
    assert.equal((await tools.recovery_status.call({})).deploymentStrategy.fleetFit, null);
    await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
    await assert.rejects(tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId }), { code: "INVALID_COMMAND" });
    await fleetFit(tools, draft);
    const revision = await strategy(tools);
    assert.notEqual(revision.strategy.id, original.strategy.id);
    assert.equal(revision.stage, "fleet"); assert.equal(revision.fleetFit, null);
    await assert.rejects(fleetFit(tools, draft), { code: "INVALID_COMMAND" });
    draft = await tools.draft_edit.call({ snapshotId: recovered.snapshotId });
    // G25: fleet_fit validates an unchanged unvalidated draft instead of refusing.
    await fleetFit(tools, draft);
    assert.equal((await Player.status(f.controller)).draft.valid, true);
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
    return { metadata: { sessionId: "original-conversation" } };
  });
  assert.equal(second.phase, "waiting", JSON.stringify(second.lastError));
  assert.equal(second.sessionId, "original-conversation");
  assert.equal(f.accepted.plan.ships[0].modules.drive, 3);
});
test("G25 a one-ship plan cannot silently replace the staged fleet; reset says it starts a new draft", async t => {
  const f = await fixture(t);
  f.current.plan.ships.push({ id: "a-escort", name: "Escort", offset: 1, modules: { drive: 2, laser: 1 }, systems: {} });
  const result = await f.step(async ({ tools }) => {
    const planned = await strategy(tools);
    const draft = await tools.draft_edit.call({ snapshotId: planned.snapshotId });
    const one = { ...clone(f.current.plan), ships: [clone(f.current.plan.ships[0])] };
    await assert.rejects(tools.draft_edit.call({ snapshotId: planned.snapshotId, plan: one }), error =>
      error.code === "INVALID_COMMAND" && /replaces the whole fleet.*a-escort/.test(error.message) &&
      error.issues[0].code === "PLAN_REPLACES_FLEET" && /resend every ship.*reset:true/.test(error.recovery));
    const unchanged = (await readJSON(path.join(f.controller, "state.json"))).draft;
    assert.equal(unchanged.input.plan.ships.length, 2, "the rejected edit changed nothing");
    assert.equal(unchanged.id, draft.draftId);
    const edited = clone(f.current.plan); edited.ships[0].modules.drive++;
    assert.equal((await tools.draft_edit.call({ snapshotId: planned.snapshotId, plan: edited })).draftId, draft.draftId);
    const replaced = await tools.draft_edit.call({ snapshotId: planned.snapshotId, plan: one, reset: true });
    assert.notEqual(replaced.draftId, draft.draftId);
    assert.match(replaced.newDraft, new RegExp(`replaced draft ${draft.draftId} with new draft ${replaced.draftId}`));
    assert.equal(replaced.next.tool, "validate_draft");
    assert.equal(replaced.deployment.ships.length, 1);
    return {};
  });
  assert.equal(result.lastError.code, "PLAYER_INCOMPLETE");
  assert.equal(f.accepted, null);
});
test("bounded typed strategy rejects blank, foreign and oversized records without disabling reads or changing drafts", async t => {
  const f = await fixture(t);
  const result = await f.step(async ({ tools }) => {
    const state = await tools.deployment_strategy.call({ stage: "status" });
    const content = { stage: "strategy", briefingId: state.briefingId, ...facets };
    for (const patch of [{ briefingId: "foreign" }, { objectivesAndDenial: "  " }, { path: ["hidden"] },
      { objectivesAndDenial: "x".repeat(1001) }, { objectivesAndDenial: "\u0001".repeat(800) }])
      await assert.rejects(tools.deployment_strategy.call({ ...content, ...patch }), { code: "INVALID_COMMAND" });
    for (const key of Object.keys(facets)) {
      const missing = { ...content }; delete missing[key];
      await assert.rejects(tools.deployment_strategy.call(missing), e =>
        e.code === "INVALID_COMMAND" && e.message.includes(key) && /unknown/.test(e.recovery));
    }
    const honest = Object.fromEntries(Object.keys(facets).map(key => [key, "unknown"]));
    assert.deepEqual(Object.keys(await tools.deployment_strategy.call({ ...content, ...honest })).sort(),
      ["briefingId", "nextStage", "strategyId"]);
    assert.equal((await tools.recovery_status.call({})).draft, null);
    for (let i = 0; i < 12; i++)
      await tools.deployment_strategy.call({ ...content, objectivesAndDenial: "Current approach " + i });
    const report = await tools.deployment_strategy.call({ stage: "status" });
    assert.equal(report.strategy.objectivesAndDenial, "Current approach 11");
    assert.equal((await readJSON(path.join(f.controller, "state.json"))).deploymentStrategy.history, undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(report)) < 16384);
    assert.ok((await fs.stat(path.join(f.controller, "state.json"))).size < 80000);
    assert.equal((await fs.stat(path.join(f.controller, "state.json"))).mode & 0o777, 0o600);
    await tools.get_rules.call({});
    return {};
  });
  assert.equal(result.lastError.code, "PLAYER_INCOMPLETE");
  assert.equal(f.accepted, null);
});
test("already-deployed legacy controllers retain ordinary planning tools and offline debrief without strategy records", async t => {
  const f = await fixture(t, { phase: "planning" });
  const planned = await f.step(async ({ tools }) => {
    assert.deepEqual(Object.keys(tools), Player.gameplayToolNames);
    assert.equal(tools.deployment_strategy, undefined);
    assert.ok(!tools.get_rules.inputSchema.properties.topic.enum.includes("missile-strike"));
    assert.doesNotMatch((await tools.get_rules.call({ topic: "combat" })).text, /Whole-strike planning/);
    const snapshotId = (await tools.situation.call({})).snapshotId;
    const draft = await tools.draft_edit.call({ snapshotId });
    await tools.validate_draft.call({ draftId: draft.draftId, snapshotId });
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId,
      hypotheses: [{ claim: "The opposing fleet may scout a gateway." }] });
    return {};
  });
  assert.equal(planned.phase, "waiting");
  assert.equal(planned.deploymentStrategy, undefined);
  const until = Date.now() - 600000;
  await Player.control(f.controller, { playDeadline: new Date(until).toISOString(),
    debriefDeadline: new Date(Date.now() + 600000).toISOString() });
  const before = f.calls.length;
  await f.step(async ({ tools, prompt }) => {
    assert.deepEqual(Object.keys(tools), ["debrief_request", "submit_debrief"]);
    assert.equal(tools.deployment_strategy, undefined);
    assert.doesNotMatch(prompt, /deployment-strategy-v1|Before choosing or editing a fleet/);
    await tools.debrief_request.call({});
    return {};
  });
  assert.equal(f.calls.length, before, "Debrief is offline and retains the existing reflection contract.");
  assert.equal((await Player.status(f.controller)).deploymentPlanning, null);
});
test("uncertain deployment keeps the original mutation receipt and does not repeat strategy or deployment on restart", async t => {
  const f = await fixture(t); f.loseReply();
  const first = await f.step(async ({ tools }) => {
    const record = await strategy(tools), draft = await tools.draft_edit.call({ snapshotId: record.snapshotId });
    await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
    await fleetFit(tools, draft);
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
    return {};
  });
  // a178001 reconciles the lost reply through the own receipt inside the same invocation.
  assert.equal(first.phase, "waiting");
  assert.equal(first.pending, null);
  assert.equal(first.lastReceipt.hash, digest(f.accepted));
  const proof = clone(first.deploymentStrategy);
  const second = await f.step(() => assert.fail("Accepted deployment must not repeat model thinking."));
  assert.equal(second.phase, "waiting");
  assert.equal(second.pending, null);
  assert.equal(second.lastReceipt.hash, first.lastReceipt.hash);
  assert.deepEqual(second.deploymentStrategy, proof);
  assert.equal(f.calls.filter(call => call.action === "deploy").length, 1);
});
test("planning can recover its own recorded deployment plan after conversation compaction", async t => {
  const f = await fixture(t);
  const deployed = await f.step(async ({ tools }) => {
    await strategy(tools);
    const snapshotId = (await tools.situation.call({})).snapshotId;
    const draft = await tools.draft_edit.call({ snapshotId });
    await fleetFit(tools, draft);
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId });
    return {};
  });
  assert.equal(deployed.phase, "waiting");
  Object.assign(f.current, { phase: "planning", submitted: false });
  const retainReason = "Reconsider the second site when the survey arrives. ".repeat(5).trim();
  const planned = await f.step(async ({ tools, prompt }) => {
    const continuity = JSON.parse(prompt.split("\n").find(s => s.startsWith("Own action state:")).slice("Own action state:".length));
    assert.deepEqual(continuity.plan.read, { tool: "recovery_status", field: "deploymentPlan" });
    assert.equal(continuity.plan.openingObjective, facets.objectivesAndDenial);
    assert.equal(continuity.plan.openingReserve, facets.reservePurpose);
    assert.equal(continuity.plan.lastNote, undefined);
    const recovered = (await tools.recovery_status.call({})).deploymentPlan;
    assert.deepEqual(recovered.strategy, deployed.deploymentStrategy.strategy);
    assert.deepEqual(recovered.fleetFit, deployed.deploymentStrategy.fleetFit);
    assert.equal(tools.deployment_strategy, undefined);
    const snapshotId = (await tools.situation.call({})).snapshotId;
    const draft = await tools.draft_edit.call({ snapshotId });
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId, validate: true, retainReason,
      hypotheses: [{ claim: "The opposing fleet may scout a gateway." }] });
    return {};
  });
  assert.equal(planned.phase, "waiting", JSON.stringify(planned.lastError));
  assert.ok(!JSON.stringify(f.accepted).includes("Reconsider"), "Private notes never enter a game command.");
  for (const turn of [1, 2]) {
    Object.assign(f.current, { turn, time: turn * 60, submitted: false });
    const next = await f.step(async ({ tools, prompt }) => {
      const { plan } = JSON.parse(prompt.split("\n").find(s => s.startsWith("Own action state:")).slice("Own action state:".length));
      assert.equal(plan.lastNote.turn, 0);
      assert.match(plan.lastNote.text, /^Reconsider.*\.\.\.$/);
      assert.ok(plan.lastNote.text.length < retainReason.length);
      const recovered = (await tools.recovery_status.call({})).deploymentPlan;
      assert.deepEqual(recovered.recentNotes, [{ turn: 0, text: retainReason }]);
      const { snapshotId } = await tools.situation.call({});
      const draft = await tools.draft_edit.call({ snapshotId });
      await tools.seal_draft.call({ draftId: draft.draftId, snapshotId, validate: true });
      return {};
    });
    assert.equal(next.phase, "waiting", JSON.stringify(next.lastError));
  }
});
test("a legacy already-journaled deployment reconciles without fabricating a retrospective strategy", async t => {
  const f = await fixture(t), filename = path.join(f.controller, "state.json");
  const state = await readJSON(filename), body = { plan: f.current.plan };
  state.pending = { action: "deploy", body, hash: digest(body) };
  await atomicJSON(filename, state);
  const result = await f.step(() => assert.fail("Do not invent a plan for a legacy uncertain mutation."));
  assert.equal(result.phase, "waiting");
  assert.equal(result.lastReceipt.hash, digest(body));
  assert.equal(result.deploymentStrategy, undefined);
});
test("the ordinary 32-call deployment MCP budget reserves its final seal after strategy and exact-fleet rationale", async t => {
  const f = await fixture(t);
  const result = await f.step(async ({ tools, prompt }) => {
    const bridge = await serveTools(tools, AbortSignal.timeout(60000), 32);
    try {
      const call = async (name, args = {}) => {
        const { result: reply, error } = await (await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        })).json();
        assert.ok(reply, `${name}: ${JSON.stringify(error)}`);
        return { error: !!reply.isError, value: JSON.parse(reply.content[0].text),
          budget: reply.content[1] && JSON.parse(reply.content[1].text) };
      };
      const continuity = JSON.parse(prompt.split("\n").find(line => line.startsWith("Own action state:")).slice("Own action state:".length));
      const context = continuity.deploymentStrategy;
      assert.equal((await call("assemble", { snapshotId: context.snapshotId, action: "use-current" })).error, true);
      assert.equal((await call("deployment_strategy", { stage: "strategy", briefingId: context.briefingId,
        ...facets })).error, false);
      const draft = (await call("assemble", { snapshotId: context.snapshotId, action: "use-current" })).value;
      assert.equal((await call("validate_draft", { draftId: draft.draftId, snapshotId: draft.snapshotId })).error, false);
      assert.equal((await call("deployment_strategy", { stage: "fleet_fit", draftId: draft.draftId, snapshotId: draft.snapshotId,
        rationale: "The chosen sensor and two drives support search and rerouting; its capture slot carries the cargo required by my objective." })).error, false);
      while (bridge.calls.length < 31) assert.equal((await call("recovery_status")).error, false);
      const reserved = await call("deployment_strategy", { stage: "status" });
      assert.equal(reserved.error, true); assert.equal(reserved.value.code, "CAPTAIN_TOOL_BUDGET");
      assert.equal(32 - bridge.calls.length, 1);
      assert.equal((await call("seal_draft", { draftId: draft.draftId, snapshotId: draft.snapshotId })).error, false);
      assert.equal(bridge.calls.length, 32);
    } finally { await bridge.close(); }
    return {};
  });
  assert.equal(result.phase, "waiting", JSON.stringify(result.lastError));
  assert.equal(result.metrics.deployments, 1);
});
test("parallel deployment writes preserve strategy, choice, validation and rationale ordering", async t => {
  const f = await fixture(t);
  const result = await f.step(async ({ tools, prompt }) => {
    const context = JSON.parse(prompt.split("\n").find(line => line.startsWith("Own action state:"))
      .slice("Own action state:".length)).deploymentStrategy;
    const [, draft] = await Promise.all([
      tools.deployment_strategy.call({ stage: "strategy", briefingId: context.briefingId,
        ...facets }),
      tools.draft_edit.call({ snapshotId: context.snapshotId }),
    ]);
    await Promise.all([
      tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId }),
      fleetFit(tools, draft),
    ]);
    const saved = await Player.status(f.controller), record = saved.deploymentStrategy;
    assert.ok(record.strategy.sequence < saved.draft.assemblySequence);
    assert.ok(saved.draft.assemblySequence < record.fleetFit.validatedSequence);
    assert.ok(record.fleetFit.validatedSequence < record.fleetFit.sequence);
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
    return {};
  });
  assert.equal(result.phase, "waiting", JSON.stringify(result.lastError));
});
