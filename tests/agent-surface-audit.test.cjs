"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { generate } = require("../agent-surface-audit.cjs");
const { assertToolBudget } = require("./helpers/token-budget.cjs");
const Player = require("../system-acp-player.cjs"), Play = require("../play-state.js");
const size = value => Buffer.byteLength(JSON.stringify(value));
const retiredTools = ["describe", "command_brief", "draft_edit", "edit_actions", "stage_orders",
  "set_captain_orders", "revise_watch_orders", "send_message", "separate_modules"];
const retiredMentions = new RegExp(`\\b(?:${retiredTools.filter(name => name.includes("_")).join("|")}|(?:game|ship)[.-]describe)\\b`, "g");

function unavailableToolProse(value, active, known, source) {
  if (typeof value !== "string") {
    return value && typeof value === "object" ? Object.entries(value)
      .flatMap(([key, child]) => unavailableToolProse(child, active, known, `${source}.${key}`)) : [];
  }
  const found = [
    ...[...value.matchAll(/(?<![.\w-])(?:(?:game|ship)[.-])?([a-z][a-z0-9_]*)\(/g)].map(([, name]) => name),
    ...[...value.matchAll(/(?<![.\w-])(?:(?:game|ship)[.-])?([a-z][a-z0-9_]*)\s+\{/g)]
      .map(([, name]) => name).filter(name => known.has(name) || name.includes("_")),
    ...[...value.matchAll(/`([a-z][a-z0-9_]*)`/g)]
      .map(([, name]) => name).filter(name => known.has(name)),
    ...[...value.matchAll(retiredMentions)].map(([name]) => name.replace(/^(?:game|ship)[.-]/, "")),
  ];
  return [...new Set(found)].filter(name => !active.has(name) &&
    (known.has(name) || !source.endsWith(".doctrineReference") && !["min", "max", "sqrt", "abs"].includes(name)))
    .map(name => `${source}: unregistered call to ${name}`);
}

test("no-model audit captures native phase contracts, real outcomes, complete prompts and exact sizes", { timeout: 180000 }, async t => {
  const root = path.resolve(".test-work", `surface-audit-test-${crypto.randomUUID()}`), out = path.join(root, "pack");
  await fs.mkdir(root, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const summary = await generate({ out });
  const read = async file => JSON.parse(await fs.readFile(path.join(out, file), "utf8"));
  const tools = await read("tools.json"), calls = await read("calls.json"), index = await fs.readFile(path.join(out, "INDEX.md"), "utf8");
  assert.ok(summary.itemCount >= 60 && summary.itemCount <= 160, `Gradable item count: ${summary.itemCount}`);
  assert.equal(new Set(summary.items.map(i => i.id)).size, summary.itemCount);
  assert.equal(summary.provenance.noModel, true);
  assert.doesNotMatch(index, /\[undefined\]/);
  const startup = require("../system-player-run.cjs").startupStrategyGuide("deployment");
  for (const [id, limit] of Object.entries({ "commander/persona": 250, "captain/persona": 720, "commander/player-brief": 2250,
    "captain/default-wake": 2300, "captain/decision": 2780,
    "commander/deployment:ordinary": 7100 + Buffer.byteLength(startup) + 1, "commander/turn:ordinary": 4700 })) {
    const prompt = summary.prompts.find(p => p.id === `prompt:${id}`);
    assert.ok(prompt && prompt.bytes <= limit, `${id}: ${prompt?.bytes} bytes exceeds ${limit}`);
    if (id === "commander/deployment:ordinary")
      assert.ok((await fs.readFile(path.join(out, prompt.path), "utf8")).includes(startup));
  }
  for (const phase of tools.phases) {
    const budgets = phase.phase.startsWith("planning") ? [65500, 71000] : phase.phase.startsWith("deployment") ? [11900, 12400] :
      phase.phase.startsWith("debrief") ? [5800, 7300] : phase.phase === "captain-default" ? [8100, 8250] :
      phase.phase === "captain-compilation" ? [5150, 5150] : [15900, 17900];
    assertToolBudget(phase.sdkTools, budgets, phase.phase);
    assert.equal(phase.bytes, size(phase.sdkTools));
    assert.equal(phase.mcpBytes, size(phase.mcpTools));
    assert.equal(phase.estimatedTokens, Math.ceil(phase.bytes / 4));
    if (phase.namespace === "game") {
      const debrief = phase.phase.startsWith("debrief"), deployment = phase.phase.startsWith("deployment");
      const expected = [...(debrief ? ["debrief_request", "submit_debrief"] :
        Player.gameplayToolNamesFor(deployment ? "deployment" : "planning")), "read_context_result"];
      if (!debrief && !deployment) expected.push("preview_pattern", "stage_pattern");
      assert.deepEqual(phase.mcpTools.map(t => t.name).sort(), expected.sort());
    }
    const editorBudgets = { planning: [135500, 156500], "captain-decision": [46000, 52500],
      "captain-compilation": [35100, 39700], "captain-compilation-in-turn": [46000, 52500] };
    assert.deepEqual(new Set(tools.editors.map(e => e.phase)), new Set(Object.keys(editorBudgets)));
    for (const editor of tools.editors) {
      const base = tools.phases.find(p => p.phase === editor.phase && p.namespace === editor.namespace);
      const active = editor.toolSizes.map(({ name }) => editor.changed.find(t => t.name === name) ?? base.sdkTools.find(t => t.name === name));
      assertToolBudget(active, editorBudgets[editor.phase], `${editor.phase} after open`);
    }
    for (const tool of phase.mcpTools) {
      assert.ok(summary.items.some(i => i.id === `tool:${phase.namespace}/${tool.name}:description`));
      assert.ok(summary.items.some(i => i.id === `tool:${phase.namespace}/${tool.name}:schema`));
      assert.ok(calls.some(c => c.namespace === phase.namespace && c.tool === tool.name), `Uncaptured ${phase.namespace}/${tool.name}`);
      const callback = phase.sdkTools.find(t => t.name === `${phase.namespace}-${tool.name}`);
      assert.deepEqual(callback.parameters, tool.inputSchema);
    }
  }
  const returned = summary.items.filter(i => i.id.startsWith("return:"));
  const captures = (await Promise.all(returned.map(i => read(i.path)))).flat();
  const contracts = new Map(tools.phases.map(p => [`${p.namespace}/${p.phase}`, new Set(p.mcpTools.map(t => t.name))]));
  const known = new Set([...retiredTools, ...[...contracts.values()].flatMap(names => [...names])]);
  const assertRegistered = (value, names, path) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "tool" && typeof child === "string") assert.ok(names.has(child), `${path}: unregistered ${child}`);
      assertRegistered(child, names, `${path}.${key}`);
    }
  };
  for (const c of captures) {
    assert.equal(c.textBytes, Buffer.byteLength(c.result.textResultForLlm));
    assert.equal(c.nativeBytes, size(c.result));
    assert.equal(c.estimatedTextTokens, Math.ceil(c.textBytes / 4));
    assert.doesNotMatch(c.result.textResultForLlm, /Bearer [0-9a-f]{24,}/i);
    const names = contracts.get(`${c.namespace}/${c.phase}`);
    assert.ok(names, `Missing ${c.namespace}/${c.phase} contract`);
    const body = JSON.parse(c.result.textResultForLlm.split("\n")[0]);
    assertRegistered(body, names, `${c.namespace}/${c.phase}/${c.tool}`);
    if (c.tool === "get_rules") assert.deepEqual(unavailableToolProse(body, names, known, `${c.namespace}/${c.phase}/${c.tool}`), []);
  }
  assert.equal(captures.length, calls.length);
  const exactReview = captures.find(c => c.namespace === "game" && c.tool === "read_draft" && c.arguments.facet === "validation");
  assert.ok(exactReview.textBytes <= 11000, `Exact three-hull validation review: ${exactReview.textBytes} native bytes`);
  const decisionReview = captures.find(c => c.namespace === "game" && c.tool === "validate_draft" && c.arguments.detail);
  assert.ok(decisionReview.textBytes <= 6144, `Expanded three-hull decision summary: ${decisionReview.textBytes} native bytes`);
  for (const namespace of ["game", "ship"]) {
    const kinds = namespace === "ship" ? Play.kinds.filter(k => !["board", "wakes", "squadron"].includes(k)) : Play.kinds;
    if (namespace === "ship") for (const phase of tools.phases.filter(p => p.namespace === namespace))
      assert.deepEqual(phase.mcpTools.find(t => t.name === "inspect").inputSchema.properties.kind.enum, kinds);
    for (const kind of kinds)
      assert.ok(captures.some(c => c.namespace === namespace && c.tool === "inspect" &&
        c.arguments.kind === kind && c.resultType === "success"), `${namespace} inspect ${kind}`);
    for (const facet of ["departure", "defense"])
      assert.ok(captures.some(c => c.namespace === namespace && c.tool === "inspect" &&
        c.arguments.kind === "ship" && c.arguments.facet === facet && c.resultType === "success"));
    assert.ok(captures.some(c => c.namespace === namespace && c.tool === "read_context_result" && c.resultType === "success"),
      `${namespace} needs real successful lossless pages`);
  }
  for (const code of ["PLANNING_CLOCK_EXPIRED", "SEAL_DEADLINE", "DRAFT_MISMATCH"])
    assert.ok(captures.some(c => c.result.textResultForLlm.includes(code)), `Missing real ${code} outcome`);
  for (const tool of ["orders", "seal_draft", "concede", "report_game_defect", "submit_debrief", "submit_decision"])
    assert.ok(captures.some(c => c.tool === tool && c.resultType === "success"), `Missing successful ${tool}`);
  assert.ok(captures.some(c => c.tool === "stage_actions" && c.resultType === "success" &&
    c.arguments.changes?.some(action => action.action === "message")), "Missing successful receiver message staging");
  for (const item of summary.items) {
    assert.equal((await fs.readFile(path.join(out, item.path))).length, item.bytes, item.id);
    assert.ok(index.includes(`\`${item.id}\``), item.id);
    for (const v of item.variants || []) assert.equal((await fs.readFile(path.join(out, v.path))).length, v.bytes);
  }
  for (const p of summary.prompts.filter(p => p.phase)) {
    assert.ok(p.variants?.some(v => v.transport === "ACP"), `Missing real ACP framing for ${p.id}`);
    const text = await fs.readFile(path.join(out, p.path), "utf8");
    if (p.namespace === "game") {
      assert.match(text, /Batch independent reads in parallel\.|Your turn ended without calling/);
      assert.doesNotMatch(text, /Tool-call budget:/);
    } else assert.match(text, /Tool-call budget:|Your turn ended without calling/);
    const names = contracts.get(`${p.namespace}/${p.phase}`);
    assert.ok(names, `Missing ${p.namespace}/${p.phase} contract`);
    assert.deepEqual(unavailableToolProse(text, names, known, p.id), []);
    for (const variant of p.variants.filter(v => v.transport === "ACP")) {
      const acp = await fs.readFile(path.join(out, variant.path), "utf8");
      assert.deepEqual(unavailableToolProse(acp, names, known, `${p.id}/ACP`), []);
    }
    const firstLine = text.split("\n")[0];
    if (firstLine.startsWith("{")) {
      assertRegistered(JSON.parse(firstLine), names, p.id);
    }
  }
  const threat = summary.prompts.find(p => p.id === "prompt:commander/turn:new-threat");
  const brief = threat.variants.find(v => v.variant?.startsWith("command_brief"));
  const delivered = await read(brief.path);
  assert.ok(JSON.stringify(delivered).includes("CARGO_DEPARTURE_REVIEW"));
  const flagFall = JSON.parse((await fs.readFile(path.join(out, "prompts/commander/turn--flag-fall.txt"), "utf8")).split("\n")[0]);
  assert.notEqual(flagFall.decisionBrief.mustSee?.code, "DECISION_NOT_SEALED",
    "A delivered server continuation completes the expired decision without a stale sealing warning.");
  assert.equal(flagFall.decisionBrief.mustSee.code, "PLANNING_CLOCK_FLAG_FALL");
  assert.equal(flagFall.decisionBrief.mustSee.draftsDiscarded, true);
  const lowClock = JSON.parse((await fs.readFile(path.join(out, "prompts/commander/turn--clock-expiring.txt"), "utf8")).split("\n")[0]);
  assert.equal(lowClock.planningClock.remainingSeconds, 15);
  assert.equal(lowClock.planningClock.lowBank, true);
  const decision = await read("prompts/decision1/routine-action.txt");
  const questions = new Set(decision.flatMap(r => Object.keys(r.questions)));
  for (const kind of ["wake-0", "action"]) assert.ok(questions.has(kind), kind);
  for (const p of summary.profiles)
    assert.equal(p.combinedFirstExchangeTokens, p.contractTokens + p.firstPrompt.estimatedTokens + p.typicalReturn.estimatedTokens);
  const before = await fs.readFile(path.join(out, "manifest.json"), "utf8");
  await assert.rejects(generate({ out }), /Refusing to overwrite/);
  assert.equal(await fs.readFile(path.join(out, "manifest.json"), "utf8"), before);
});

test("all rule topics name only tools available in the role and phase that reads them", async () => {
  const S = require("../system-model.js"), C = require("../captain-model.js"), O = require("../officer-policy.cjs");
  const Registry = require("../order-tool-registry.cjs"), Commands = require("../play-commands.js");
  const Recovery = require("../tool-recovery.cjs"), Brief = require("../system-player-run.cjs");
  const world = S.create(1573, 25);
  const deployment = Play.commander(S.observe(world, "a"));
  for (const side of ["a", "b"]) S.deploy(world, side, S.observe(world, side).plan);
  const planning = Play.commander(S.observe(world, "a"));
  const packet = { ...C.observation(world, S, world.ships[0]), standingOrders: C.standingOrders() };
  const cases = [];
  for (const [phase, view, advanced] of [["deployment", deployment, false],
    ["planning", planning, false], ["planning", planning, true]]) {
    const selectors = Object.fromEntries(Player.gameplayToolNamesFor(phase).map(name => [name, true]));
    if (advanced) delete selectors.open_program_editor;
    const registry = { ...selectors, ...(phase === "planning" ? Registry.planning({ advanced, commitFields: {},
      duration: Commands.command.properties.duration, continueWindows: Commands.command.properties.continueWindows }) : Registry.deployment()) };
    cases.push({ label: `${phase}${advanced ? "/advanced" : ""}`, view, registry, brief: Brief.playerBriefForPhase(phase) });
  }
  for (const compile of [false, true]) {
    const p = { ...packet, captainTask: { planning: compile, compile }, standingOrders: { ...packet.standingOrders,
      authority: { ...packet.standingOrders.authority, amendOrders: true } } };
    const officer = O.toolsFor(p, { tools: { validate: async () => ({ valid: true }) } });
    cases.push({ label: compile ? "ship/compile" : "ship/decision", view: Play.captain(p), registry: officer.readTools() });
    await officer.tools.open_program_editor.call({});
    cases.push({ label: compile ? "ship/compile/advanced" : "ship/decision/advanced", view: Play.captain(p), registry: officer.readTools() });
  }
  const known = new Set([...retiredTools, ...cases.flatMap(({ registry }) => Object.keys(registry))]);
  const unavailable = [];
  const personas = Object.fromEntries(await Promise.all(["player", "captain"].map(async role => [role,
    await fs.readFile(path.join(__dirname, `../.github/agents/cbeams-${role}.md`), "utf8")])));
  for (const { label, view, registry, brief } of cases) {
    const active = new Set(Object.keys(registry)), call = Recovery.forRegistry(registry);
    if (brief) {
      unavailable.push(...unavailableToolProse(brief, active, known, `${label}/brief`));
      const strategy = Brief.startupStrategyGuide(label.split("/")[0]);
      unavailable.push(...unavailableToolProse(strategy, active, known, `${label}/startup-strategy`));
      assert.ok(Buffer.byteLength(strategy) >= 2400 && Buffer.byteLength(strategy) <= 3600);
      assert.match(strategy.split("\n")[0], /optional.*v21/i);
      assert.match(strategy, /adapt or ignore/i);
    }
    unavailable.push(...unavailableToolProse(personas[label.startsWith("ship/") ? "captain" : "player"], active, known, `${label}/persona`));
    for (const topic of Play.topics) {
      const read = Play.rules(view, topic, call);
      unavailable.push(...unavailableToolProse(read, active, known, `${label}/${topic}`));
      if (topic === "orders" && label.startsWith("planning")) {
        const [, args] = read.text.match(/Jam via `orders\(([^`]+)\)`/);
        const { mode, width } = registry.orders.decode(JSON.parse(args)).steps[0].patch.systems.deceiver;
        assert.deepEqual({ mode, width }, { mode: "jam", width: .35 });
      }
      if (topic === "tactics" && label.startsWith("planning")) {
        assert.match(read.counterplay.at(-1), label.endsWith("/advanced") ? /`edit_program`/ : /`open_program_editor\(/);
        const reference = Play.rules(view, topic);
        for (const [i, { example }] of read.recipes.entries()) {
          const decoded = registry[example.tool].decode(example.arguments);
          const expected = JSON.parse(reference.recipes[i].snippet).groups
            .map(({ shipIds, ...patch }) => ({ hulls: shipIds, patch }));
          assert.deepEqual(decoded.steps.map(({ shipId, patch }) => ({ hulls: [shipId], patch })), expected);
        }
      }
    }
  }
  assert.deepEqual(unavailable, []);
});
