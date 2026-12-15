"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true });
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const SDK = require("../officer-sdk.cjs"), Player = require("../system-acp-player.cjs"), Match = require("../system-acp-match.cjs");
const { atomicJSON, readJSON, lock } = require("../durable-store.cjs");
const runtime = { sdkVersion: SDK.SDK_VERSION, runtimeVersion: SDK.RUNTIME_VERSION,
  sdkHash: "fixture-sdk", runtimeHash: "fixture-runtime", nativeHash: "fixture-native" };
const schema = { type: "object", properties: {}, additionalProperties: false };
test("SDK exposes commander deadlines, caps them by the invocation, and retains captain defaults", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000000 });
  const f = await fixture(t), budgets = [];
  f.state.mission = async tools => {
    const result = await tools.find(tool => tool.name.endsWith("-inspect")).handler({});
    budgets.push(JSON.parse(result.textResultForLlm.split("\n").at(-1)));
  };
  const commander = f.provider("player", { operationTimeoutMs: 300000 });
  await commander.run(f.input, { deadlineAt: Date.now() + 45000 });
  assert.ok(budgets[0].wallSecondsRemaining <= 45 && budgets[0].wallSecondsRemaining >= 44);
  assert.ok(budgets[0].wallSecondsElapsed >= 0);
  await commander.run(f.input, { deadlineAt: Date.now() + 900000 });
  assert.ok(budgets[1].wallSecondsRemaining <= 300 && budgets[1].wallSecondsRemaining >= 299);
  assert.match(f.sent.at(-1), /Wall-clock budget: \d+s elapsed, \d+s remaining/);
  await f.provider("captain", { sessionDirectory: path.join(f.dir, "captain") }).run(f.input);
  assert.ok(budgets[2].wallSecondsRemaining <= 120 && budgets[2].wallSecondsRemaining >= 119);
});
async function fixture(t, options = {}) {
  const dir = path.resolve(".test-work", `sdk-test-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const sessions = new Map(), configs = [], sent = [], providers = [], state = {
    creates: 0, loads: 0, compactions: 0, stops: 0, clients: 0, directories: [], ...options };
  t.after(async () => {
    state.beforeClose?.();
    for (const p of providers) await p.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const createClient = async clientOptions => {
    state.clients++;
    assert.equal(clientOptions.mode, "empty"); assert.equal(clientOptions.useLoggedInUser, false);
    assert.ok(clientOptions.baseDirectory.startsWith(dir) ||
      clientOptions.baseDirectory.startsWith(path.resolve(".test-work", "officer-")));
    state.directories.push(path.dirname(clientOptions.baseDirectory));
    assert.equal(clientOptions.env.HOME, clientOptions.baseDirectory);
    return {
      start: async () => {}, forceStop: async () => { state.forceStops = (state.forceStops || 0) + 1; }, stop: async () => {
        state.stops++;
        if (state.stopError) throw new Error("Fixture SDK shutdown failed");
      },
      getStatus: async () => ({ version: state.version || SDK.RUNTIME_VERSION, protocolVersion: 3 }),
      createSession: async config => {
        state.creates++;
        if (state.createError) throw new Error("Connection lost during creation");
        const record = { id: state.creates === 1 ? "original-session" : `original-session-${state.creates}`, events: [], prompts: [] };
        sessions.set(record.id, record);
        return session(record, config);
      },
      resumeSession: async (id, config) => {
        state.loads++;
        if (state.loadError) throw state.loadError instanceof Error ? state.loadError : new Error("Session not found");
        assert.equal(id, "original-session"); return session(sessions.get(id), config);
      },
    };
  };
  function session(record, config) {
    configs.push(config);
    let currentTools = config.tools;
    const listeners = new Set();
    const emit = e => { for (const l of listeners) l(e); };
    return {
      sessionId: record.id, on: callback => { listeners.add(callback); return () => listeners.delete(callback); },
      abort: async () => state.abort?.(), disconnect: async () => state.disconnect?.(),
      setTools: async tools => { currentTools = tools; },
      rpc: { tools: {
        initializeAndValidate: async () => {},
        getCurrentMetadata: async () => ({ tools: [
          ...[...new Set([...currentTools.filter(tool => !state.objectRootMetadata || tool.parameters?.type === "object")
            .map(tool => tool.name), ...(record.requestTools || [])])].map(name => ({ name })),
          ...(state.extraTool ? [{ name: "bash" }] : []),
        ] }),
      }, model: { getCurrent: async () => ({ modelId: state.currentModel ?? (state.wrongModel ? "wrong-model" : config.model),
        reasoningEffort: state.effectiveEffort ?? config.reasoningEffort }) },
      metadata: { contextInfo: async () => ({ contextInfo: state.noInfo ? null : {
        modelName: "fixture-model", limit: 272000, totalTokens: state.nativeUsage || 1000 } }) },
      eventLog: { read: async () => ({ events: record.events.slice(-1) }) },
      history: { compact: async () => { state.compactions++; throw new Error("Host must never compact."); } } },
      sendAndWait: async ({ prompt }) => {
        sent.push(prompt);
        record.prompts.push(prompt);
        record.requestTools = currentTools.map(tool => tool.name);
        if (state.sendAndWait) return state.sendAndWait(currentTools, { emit });
        const event = { type: "system.message", data: { role: "system",
          content: state.badPrompt ? config.systemMessage.content + "\nCoding scaffolding" : config.systemMessage.content } };
        record.events.push(event); if (!state.suppressPromptEvent) emit(event);
        emit({ type: "session.usage_info", data: { currentTokens: state.nativeUsage || 1000, tokenLimit: 272000 } });
        emit({ type: "session.compaction_start", data: {} });
        await state.mission?.(currentTools, { prompt, record, getTools: () => currentTools, emit });
        emit({ type: "session.compaction_complete", data: { success: true } });
        return { data: { content: "Done." } };
      },
    };
  }
  const provider = (role = "captain", extra = {}) => {
    const p = SDK.copilotSDK({ model: "fixture-model", agentFile: path.resolve(`.github/agents/cbeams-${role}.md`),
      sessionDirectory: path.join(dir, "session"), namespace: role === "player" ? "game" : "ship",
      createClient, runtimeInfo: async () => runtime, ...extra });
    providers.push(p); return p;
  };
  return { dir, sessions, configs, sent, state, provider, input: {
    publicBriefing: "Public game rules and resources.", prompt: "Received own mission only.",
    tools: { inspect: { description: "Read scoped evidence.", inputSchema: schema, call: async () => ({ own: true }) } },
  } };
}
test("SDK pins installed package/runtime hashes", async () => {
  const actual = await SDK.installedRuntime();
  assert.equal(actual.sdkVersion, "1.0.22"); assert.equal(actual.runtimeVersion, "1.0.98");
  for (const key of ["sdkHash", "runtimeHash", "nativeHash"]) assert.match(actual[key], /^[a-f0-9]{64}$/);
});
test("commander SDK reads do not count toward a completion limit", async t => {
  const f = await fixture(t);
  const commander = f.provider("player", { maxToolCalls: Player.COMMANDER_TOOL_CALLS, reasoningEffort: "high" });
  f.input.tools.orders = { description: "Seal the decision.", completion: true, inputSchema: schema,
    call: async () => ({ accepted: true }) };
  f.state.mission = async tools => {
    const inspect = tools.find(tool => tool.name === "game-inspect"), orders = tools.find(tool => tool.name === "game-orders");
    for (let i = 0; i < 81; i++) {
      const reply = await inspect.handler({});
      assert.equal(reply.resultType, "success", reply.textResultForLlm);
      assert.doesNotMatch(reply.textResultForLlm, /remainingToolCalls|remainingNonCompletionCalls|completionTools/);
    }
    assert.equal((await orders.handler({})).resultType, "success");
  };
  const { metadata } = await commander.run(f.input, { timing: { text: () => "Planning clock: 30 minutes.",
    fields: () => ({ planningClock: { bankSecondsRemaining: 1800 } }) } });
  assert.equal(metadata.toolCalls.length, 82);
  assert.deepEqual(metadata.reasoningEffort, { requested: "high", effective: "high" });
  assert.match(f.sent[0], /Batch independent reads in parallel\. Planning clock: 30 minutes\./);
  assert.doesNotMatch(f.sent[0], /Tool-call budget:/);
});
test("commander phase contracts stay bounded and both wire formats register in the pinned SDK without a model request", async t => {
  const { serveTools } = require("../officer-acp.cjs");
  const { geminiWireSchema } = require("../provider-schema.cjs");
  const { CopilotClient } = await import("@github/copilot-sdk");
  const dir = path.resolve(".test-work", `contract-native-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const platform = `${process.platform}-${process.arch}`;
  const nativeRoot = path.dirname(require.resolve(`@github/copilot-sdk-${platform}/package.json`));
  const client = new CopilotClient({ mode: "empty", baseDirectory: dir, workingDirectory: dir,
    connection: { kind: "stdio", path: path.join(nativeRoot, "prebuilds", platform,
      process.platform === "win32" ? "copilot-runtime.exe" : "copilot-runtime") },
    builtinPluginDirectories: [], logLevel: "error", useLoggedInUser: false,
    env: { PATH: process.env.PATH, HOME: dir, COPILOT_HOME: dir, TMPDIR: dir } });
  let session;
  t.after(async () => { try { await session?.disconnect(); await client.stop(); }
    finally { await fs.rm(dir, { recursive: true, force: true }); } });
  await client.start();
  assert.equal((await client.getStatus()).version, SDK.RUNTIME_VERSION);
  // r4 baseline (2fcad3696), complete SDK callback configuration including flags:
  // deployment 16,703; planning 339,426; debrief 3,185 bytes. After: 16,307 / 128,243 / 3,185.
  // The planning diet is ~125 KiB,
  // not a claim about native/provider token accounting or gameplay latency.
  // The canonical typed reflection schema replaces the embedded prompt copy.
  const budgets = { deployment: 17000, planning: 132000, debrief: 8192 };
  for (const phase of Object.keys(budgets)) {
    const playerFile = path.join(dir, `${phase}.json`), controller = path.join(dir, phase);
    const own = { url: "http://127.0.0.1:1", matchId: crypto.randomUUID(), side: "a", token: "fixture",
      ...(phase === "planning" ? { patternReadCapability: "x".repeat(32) } : {}) };
    await atomicJSON(playerFile, own);
    await Player.initialize({ dir: controller, playerFile, model: "test" });
    const observation = { ...own, token: undefined, phase: phase === "debrief" ? "complete" : phase,
      turn: 1, time: 600, own: [{ id: "a-1", alive: true, layer: 2, x: 0, y: 0, vx: 1, vy: 0,
        flight: { mode: "coast" }, inventory: [{ id: "drive", type: "drive", hp: 10 }], systems: {} }],
      contacts: [], bodies: [], relic: {}, rules: {}, events: [], plan: { ships: [] }, patternSorties: phase === "planning" };
    let checked = false;
    const runtime = Player.playerRuntime(controller, { request: async () => Response.json(observation),
      provider: { run: async ({ tools }) => {
        const expected = phase === "debrief" ? ["debrief_request", "submit_debrief"] : [...Player.gameplayToolNamesFor(phase),
          ...(phase === "planning" ? ["list_patterns", "inspect_pattern", "preview_pattern", "stage_pattern"] : [])];
        assert.deepEqual(Object.keys(tools), expected, "Injected and production providers have the identical phase inventory.");
        assert.equal(tools.describe, undefined);
        assert.equal(tools.edit_program, undefined, "Advanced definitions register only on request.");
        const bridge = await serveTools(tools);
        try {
          const callbacks = bridge.schemas.map(s => ({ name: `game-${s.name}`, description: s.description, parameters: s.inputSchema,
            skipPermission: true, ...(bridge.completionTools.includes(s.name) ? { isTerminal: true } : {}),
            handler: async () => ({ textResultForLlm: "No model calls in this test.", resultType: "success" }) }));
          const bytes = Buffer.byteLength(JSON.stringify(callbacks));
          assert.ok(bytes < budgets[phase], `${phase}: ${bytes} SDK callback bytes exceeds ${budgets[phase]}`);
          t.diagnostic(`${phase}: ${bytes} SDK callback bytes, ${callbacks.length} tools.`);
          const options = SDK.sessionOptions({
            model: "gpt-6.2-sol", persona: "Local schema-registration fixture.", cwd: dir, tools: callbacks });
          if (!session) session = await client.createSession(options);
          else await session.setTools(callbacks);
          await session.rpc.tools.initializeAndValidate();
          const assertMetadata = async expected => {
            const native = (await session.rpc.tools.getCurrentMetadata()).tools;
            assert.deepEqual(native.map(t => t.name).sort(), expected.map(t => t.name).sort());
            for (const callback of expected) assert.deepEqual(native.find(t => t.name === callback.name).input_schema, callback.parameters,
              "The pinned native transport preserves $defs/$ref rather than inlining them.");
          };
          await assertMetadata(callbacks);
          const gemini = callbacks.map(callback => ({ ...callback,
            parameters: geminiWireSchema(tools[callback.name.slice(5)]?.inputSchema ?? callback.parameters, { objectRoot: true }),
          }));
          await session.setTools(gemini);
          await session.rpc.tools.initializeAndValidate();
          await assertMetadata(gemini);
          checked = true;
        } finally { await bridge.close(); }
        return {};
      } } });
    try { const state = await runtime.step(); if (!checked) t.diagnostic(JSON.stringify(state.lastError)); } finally { await runtime.close(); }
    assert.equal(checked, true);
  }
  assert.equal((await session.getEvents()).some(e => ["user.message", "session.usage_record"].includes(e.type)), false);
});
test("Gemini SDK callbacks publish normalized parameters but still enforce original closed commands", async t => {
  const f = await fixture(t, { objectRootMetadata: true });
  const { planning } = require("../order-tool-registry.cjs"), { geminiWireSchema } = require("../provider-schema.cjs");
  const tool = planning({ rulesVersion: 21 }).edit_actions;
  const makeInput = action => ({ snapshotId: "boundary", changes: [{ hulls: ["a-1"], actions: [action] }] });
  let applied = 0;
  f.state.mission = async tools => {
    const callback = tools.find(row => row.name === "game-edit_actions");
    assert.deepEqual(callback.parameters, geminiWireSchema(tool.inputSchema, { objectRoot: true }));
    const rejected = await callback.handler(makeInput({ action: "intercept", contactId: "track", cargoId: "cargo" }));
    assert.equal(rejected.resultType, "failure");
    assert.match(rejected.textResultForLlm, /INVALID_COMMAND/);
    assert.equal(applied, 0);
    assert.equal((await callback.handler(makeInput({ action: "intercept", contactId: "track" }))).resultType, "success");
  };
  await f.provider("player", { model: "gemini-4-neon" }).run({ ...f.input, tools: {
    [tool.name]: { ...tool, call: async () => ({ applied: ++applied }) },
  } });
  assert.equal(applied, 1);
});
test("Gemini SDK advertises and delivers numeric continue_orders duration", async t => {
  const f = await fixture(t, { objectRootMetadata: true });
  const { command } = require("../play-commands.js").forObservation({
    decisionCadence: "fixed-planning", commandLimits: { durations: [60, 600], defaultDuration: 600 },
  });
  const inputSchema = { type: "object", additionalProperties: false, properties: {
    snapshotId: { type: "string" }, duration: command.properties.duration,
  }, required: ["snapshotId"] };
  const applied = [];
  f.state.mission = async tools => {
    const callback = tools.find(row => row.name === "game-continue_orders");
    const durations = callback.parameters.properties.duration.anyOf;
    assert.deepEqual(durations.map(({ type, minimum, maximum }) => [type, minimum, maximum]),
      [["integer", 60, 60], ["integer", 600, 600]]);
    const args = { snapshotId: "boundary" };
    assert.equal((await callback.handler({ ...args, duration: "600" })).resultType, "failure");
    assert.equal((await callback.handler({ ...args, duration: 600 })).resultType, "success");
  };
  await f.provider("player", { model: "gemini-4-neon" }).run({ ...f.input, tools: {
    continue_orders: { inputSchema, call: async ({ duration }) => { applied.push(duration); return { duration }; } },
  } });
  assert.deepEqual(applied, [600]);
});
test("SDK pins and confirms explicit effort across creation and cold resume", async t => {
  const f = await fixture(t);
  const first = f.provider("captain", { reasoningEffort: "low" });
  const result = await first.run(f.input);
  assert.equal(f.configs[0].reasoningEffort, "low");
  assert.deepEqual(result.metadata.reasoningEffort, { requested: "low", effective: "low" });
  await first.close();
  const resumed = f.provider("captain", { reasoningEffort: "low" });
  await resumed.run(f.input);
  assert.equal(f.state.loads, 1);
  assert.equal(f.configs.at(-1).reasoningEffort, "low");
  await resumed.close();
  await assert.rejects(f.provider("captain", { reasoningEffort: "medium" }).run(f.input),
    { code: "CAPTAIN_CONFIGURATION" });
  assert.equal(f.state.creates, 1);
});
test("SDK rejects an ignored or changed effort before sending a task", async t => {
  const f = await fixture(t, { effectiveEffort: "medium" });
  await assert.rejects(f.provider("captain", { reasoningEffort: "low" }).run(f.input), error => {
    assert.equal(error.code, "CAPTAIN_CONFIGURATION");
    assert.deepEqual(error.providerMetadata.reasoningEffort, { requested: "low", effective: "medium" });
    return true;
  });
  assert.equal(f.sent.length, 0);
  assert.throws(() => f.provider("captain", { reasoningEffort: "minimal" }), { code: "CAPTAIN_CONFIGURATION" });
});
test("captain latency counts tool-bearing native SDK turns, including parallel callbacks and submission", async t => {
  const f = await fixture(t), provider = f.provider();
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
  f.state.mission = async (tools, { emit, getTools }) => {
    const call = (name, args) => getTools().find(tool => tool.name === `ship-${name}`).handler(args);
    emit({ type: "assistant.turn_start", data: { turnId: "1" } });
    assert.ok(!tools.some(tool => tool.name === "ship-revise_watch"));
    await Promise.all([call("situation", {}), call("get_rules", { topic: "basics" }), call("open_program_editor", {})]);
    emit({ type: "assistant.turn_start", data: { turnId: "2" } });
    await Promise.all([call("revise_watch", { program: { watch: { options: [], wakeWhen: [] }, responses: [] } }),
      call("stage_actions", { changes: [{ action: "sensor", settings: { active: false } }] })]);
    emit({ type: "assistant.turn_start", data: { turnId: "3" } });
    await call("submit_decision", { reason: "Compiled passive watch." });
  };
  const strategy = O.officers({ decision: { id: "unused", version: "1",
    prepare() { assert.fail("Compilation needs no watch question."); }, choose() {} }, conversation: provider,
    conversationScope: "sdk-round-test" });
  const runtime = Object.assign(C.createRuntime({ strategy }), { turn: 0 });
  await C.review(w, S, runtime);
  assert.equal(ship.captain.pending.applyAt, 15);
  assert.deepEqual(ship.captain.pending.entry.providerMetadata.toolCalls.map(call => call.round), [1, 1, 1, 2, 2, 3]);
  assert.equal(ship.captain.pending.entry.thinking.rounds, 3);
});
test("SDK deployment strategy survives native object-root metadata registration before commander input", async t => {
  const f = await fixture(t, { objectRootMetadata: true }), provider = f.provider("player");
  const playerFile = path.join(f.dir, "synthetic.json"), controller = path.join(f.dir, "controller");
  const matchId = "11111111-1111-1111-1111-111111111111";
  await atomicJSON(playerFile, { side: "a", token: "synthetic", matchId, url: "http://127.0.0.1:1" });
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "fixture-model" });
  f.state.mission = async tools => {
    assert.deepEqual(tools.map(tool => tool.name).sort(),
      [...Player.deploymentToolNames, "read_context_result"].map(name => "game-" + name).sort());
  };
  const runtime = Player.playerRuntime(controller, {
    request: async () => Response.json({
      side: "a", matchId, phase: "deployment", turn: 1, time: 0, own: [],
      buildId: "synthetic", rules: { fixedPlanningWindow: 300, budget: 125 },
      costs: { drive: 1, sensor: 1, warhead: 1, shield: 1, deceiver: 1, laser: 1, capture: 1 },
      plan: { bearing: 0, heading: 0, speed: 240, ships: [
        { id: "fixture", name: "fixture", offset: 0, modules: { drive: 1 }, systems: {} },
      ] },
    }),
    provider,
  });
  try {
    const state = await runtime.step();
    assert.equal(f.sent.length, 1, "The complete deployment inventory must pass scope validation before input.");
    assert.equal(state.lastError.code, "PLAYER_INCOMPLETE", "No order was issued by this metadata fixture.");
  } finally { await runtime.close(); }
});
test("SDK controller retains its original session and captain questions through typed debrief recovery", async t => {
  const f = await fixture(t), D = require("../system-player-run.cjs"), Gate = require("../skirmish-captain-gate.cjs");
  const playerFile = path.join(f.dir, "own.json"), controller = path.join(f.dir, "controller"), matchId = crypto.randomUUID();
  await atomicJSON(playerFile, { side: "a", token: "sdk-private", matchId, url: "http://127.0.0.1:1" });
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "fixture-model",
    briefing: "LIVE-MISSION-ONLY", debriefBriefing: "OWN-EXISTING-QUESTIONS" });
  const observation = { side: "a", matchId, buildId: "gate-fixture", phase: "planning", turn: 0, time: 0,
    own: [{ id: "a-1", alive: true, layer: 2, x: 0, y: 0, vx: 1, vy: 0, flight: { mode: "coast" },
      inventory: [{ id: "drive", type: "drive", hp: 10 }], systems: {},
      officerRouting: { available: { choice: false, conversation: false } } }], contacts: [], bodies: [], rules: {} };
  const request = async (_url, options) => Response.json({ ...observation, submitted: options.method === "POST" });
  const provider = () => f.provider("player", { sessionDirectory: path.join(controller, "sdk") });
  const call = async (tools, name, args = {}) => {
    const reply = await tools.find(tool => tool.name === `game-${name}`).handler(args);
    assert.equal(reply.resultType, "success", reply.textResultForLlm);
    return JSON.parse(reply.textResultForLlm.split("\n")[0]);
  };
  f.state.mission = async (tools, { prompt }) => {
    assert.match(prompt, /LIVE-MISSION-ONLY/);
    assert.doesNotMatch(prompt, /OWN-EXISTING-QUESTIONS|What did you intend your captains|captain_orders_missing/);
    const { snapshotId } = await call(tools, "situation");
    await call(tools, "orders", { snapshotId, briefingDeferral: "No captain provider configured.",
      hypotheses: [{ claim: "The opposing fleet may be holding beyond sensor coverage." }],
      duration: 600, hold: [{ shipIds: ["a-1"], purpose: "Stand by for survey cue.", untilTurn: 1 }] });
  };
  const live = Player.playerRuntime(controller, { provider: provider(), request });
  try { assert.equal((await live.step()).phase, "waiting"); } finally { await live.close(); }
  const ownState = await readJSON(path.join(controller, "state.json"));
  const options = { playerFile: path.join(controller, "player.json"), out: path.join(controller, "debrief.json") };
  const prepared = await D.prepare({ ...options, terminalReason: "decision_limit", operatorStop: "first-planning-seal",
    debriefBriefing: Gate.questions(ownState.debriefBriefing), lastObservation: { ...observation, submitted: true },
    lastSubmission: D.submissionState(ownState, { ...observation, submitted: true }) });
  // Closing prompts must use the immutable request, not a later state-file edit.
  await atomicJSON(path.join(controller, "state.json"), { ...ownState, debriefBriefing: "MUTATED-MUST-NOT-REPLACE",
    draft: { id: "retained-draft", snapshotId: "previous-boundary", valid: true, input: { phase: "orders" } } });
  const prose = "Fixture-only plain prose, not a structured reflection. ".repeat(40).slice(0, 1594);
  f.state.mission = async (tools, { record }) => {
    assert.equal(record.id, "original-session");
    const submit = tools.find(tool => tool.name === "game-submit_debrief");
    for (let attempt = 0; attempt < 3; attempt++) {
      const reply = await submit.handler({ reflection: prose });
      assert.equal(reply.resultType, "failure", reply.textResultForLlm);
      const error = JSON.parse(reply.textResultForLlm.split("\n")[0]);
      assert.equal(error.code, "DEBRIEF_INVALID");
      assert.match(error.message, /input\.reflection.*object/);
      assert.equal(error.issues[0].path, "input.reflection");
      assert.equal(error.issues[0].expectedType, "object");
      assert.equal(error.issues[0].actualType, "string");
      assert.match(error.recovery, /debrief_request.*submit_debrief/);
      assert.match(error.recovery, /same.*conversation/);
      assert.doesNotMatch(reply.textResultForLlm, /Fixture-only|recovery_status|validate_draft|seal_draft/);
    }
  };
  let time = Date.now();
  const closing = Player.playerRuntime(controller, {
    provider: provider(), now: () => time, request() { assert.fail("Closing is offline."); },
  });
  t.after(() => closing.close());
  const incomplete = await closing.step();
  assert.equal(incomplete.phase, "recovering", JSON.stringify(incomplete.lastError));
  assert.equal(incomplete.lastError.code, "PLAYER_INCOMPLETE");
  assert.match(incomplete.lastError.recovery, /debrief_request.*submit_debrief/);
  assert.doesNotMatch(JSON.stringify(incomplete.lastError), /Fixture-only|recovery_status|validate_draft|seal_draft/);
  assert.equal((await D.status(options)).debriefStatus, "pending");
  f.state.mission = async (tools, { prompt, record }) => {
    assert.equal(record.id, "original-session");
    assert.deepEqual(tools.map(tool => tool.name).sort(),
      ["game-debrief_request", "game-read_context_result", "game-submit_debrief"]);
    assert.ok(prompt.includes(Gate.debriefBriefing)); assert.match(prompt, /OWN-EXISTING-QUESTIONS/);
    assert.match(prompt, /Gameplay stopped by the experiment operator after the first planning seal/);
    assert.doesNotMatch(prompt, /LIVE-MISSION-ONLY|MUTATED-MUST-NOT-REPLACE|captain_orders_missing|failingSides|decision_limit/);
    const prior = JSON.parse(prompt.split("\n").find(line => line.startsWith("Previous debrief validation: ")).slice(29));
    assert.deepEqual(prior.issues, [{ path: "input.reflection", expectedType: "object", actualType: "string" }]);
    assert.ok(Buffer.byteLength(JSON.stringify(prior)) <= 2048);
    assert.doesNotMatch(prompt, /Fixture-only|recovery_status|validate_draft|seal_draft/);
    const published = await call(tools, "debrief_request");
    assert.equal(published.resultId, undefined, "A small complete reflection request stays inline.");
    assert.equal(published.debriefBriefing, prepared.request.debriefBriefing);
    assert.equal(published.context.reason, prepared.request.context.reason);
    const reflection = structuredClone(prepared.request.schema);
    for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
      reflection[key] = [{ claim: "Own fixture captain experience is unknown.", confidence: "unknown", evidence: "Retained own turn zero",
        ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
    await call(tools, "submit_debrief", { reflection });
  };
  time += 60000;
  try { assert.equal((await closing.step()).phase, "complete"); } finally { await closing.close(); }
  assert.equal(f.state.creates, 1); assert.equal(f.state.loads, 1);
  assert.equal((await D.status(options)).debriefStatus, "complete");
  assert.equal((await readJSON(options.out + ".complete.json")).reflection.author, "same-player-context");
});
test("SDK missing object-root metadata remains fail closed before any commander input", async t => {
  const f = await fixture(t, { objectRootMetadata: true });
  f.input.tools.inspect.inputSchema = { oneOf: [schema] };
  await assert.rejects(f.provider().run(f.input), error => {
    assert.equal(error.code, "CAPTAIN_CONFIGURATION");
    assert.deepEqual(error.providerMetadata.actualTools, ["ship-read_context_result"]);
    assert.deepEqual(error.providerMetadata.expectedTools, ["ship-inspect", "ship-read_context_result"]);
    return true;
  });
  assert.equal(f.sent.length, 0);
});
test("SDK registers all closed tactical-pattern variants for commanders and lead captains", async t => {
  const f = await fixture(t, { objectRootMetadata: true });
  const { planningPatterns, captainPattern } = require("../order-tool-registry.cjs");
  const planning = planningPatterns(), lead = captainPattern();
  const input = tools => ({ ...f.input, tools: Object.fromEntries(tools.map(tool => [tool.name, {
    ...tool, call: async () => ({}) }])) });
  const commander = await f.provider("player").run(input(Object.values(planning)));
  assert.ok(commander.metadata.metadataToolNames.includes("game-preview_pattern"));
  assert.ok(commander.metadata.metadataToolNames.includes("game-stage_pattern"));
  const captain = await f.provider("captain", { sessionDirectory: path.join(f.dir, "lead") }).run(input([lead]));
  assert.ok(captain.metadata.metadataToolNames.includes("ship-stage_link_order"));
  assert.throws(() => lead.validate({ path: ["picket"], templateKey: "cue" }), { code: "INVALID_COMMAND" });
  assert.throws(() => planning.stage_pattern.validate({ draftId: "draft", snapshotId: "turn",
    instanceId: 1, action: "release", proposalId: "0".repeat(24) }), { code: "INVALID_COMMAND" });
});
test("SDK deployment to turn-zero planning refreshes advertised tools within the same request and permits defect reporting", { timeout: 30000 }, async t => {
    const f = await fixture(t), provider = f.provider("player"), S = require("../system-model.js");
    const world = S.create(1573, 12), matchId = crypto.randomUUID(), controller = path.join(f.dir, "controller");
    const credential = path.join(f.dir, "own.json");
    await atomicJSON(credential, { side: "a", token: "synthetic", matchId, url: "http://127.0.0.1:1" });
    await Player.initialize({ dir: controller, playerFile: credential, provider: "sdk", model: "fixture-model" });
    const Defect = require("../game-defect.cjs"), record = Defect.record, readFile = fs.readFile;
    let holdingReceipt = false, observedStop;
    const stopObserved = new Promise(resolve => { observedStop = resolve; });
    fs.readFile = async (filename, ...args) => {
      const value = await readFile(filename, ...args);
      if (holdingReceipt && String(filename) === path.join(controller, "defect-report.json")) observedStop();
      return value;
    };
    Defect.record = async (...args) => {
      const entry = await record(...args);
      holdingReceipt = true;
      await stopObserved;
      await new Promise(resolve => setImmediate(resolve));
      holdingReceipt = false;
      return entry;
    };
    f.state.beforeClose = () => { observedStop(); Defect.record = record; fs.readFile = readFile; };
    const observe = () => ({ ...S.observe(world, "a"), matchId, buildId: "phase-fixture" });
    const request = async (url, options) => {
      if (url.endsWith("/validate")) return Response.json({ valid: true });
      if (url.endsWith("/deploy")) {
        S.deploy(world, "a", JSON.parse(options.body).plan);
        S.deploy(world, "b", S.observe(world, "b").plan);
      }
      return Response.json(observe());
    };
    f.state.mission = async (initial, { getTools }) => {
      const call = async (name, args = {}) => {
        const reply = await getTools().find(tool => tool.name === `game-${name}`).handler(args, { sessionId: "original-session" });
        return { result: JSON.parse(reply.textResultForLlm.split("\n")[0]), error: reply.resultType === "failure" };
      };
      const tools = Object.fromEntries(initial.map(tool => [tool.name.slice(5), { call: async args => {
        const reply = await call(tool.name.slice(5), args);
        assert.equal(reply.error, false, JSON.stringify(reply.result)); return reply.result;
      } }]));
      const before = getTools().find(t => t.name === "game-assemble");
      assert.ok(before.parameters.properties.plan);
      assert.equal(before.parameters.properties.patch, undefined);
      const wrongDeployment = await call("assemble", { snapshotId: "stale", action: "use-current", continue: ["a-1"] });
      assert.equal(wrongDeployment.result.issues[0].code, "TYPED_FIELD");
      assert.equal(wrongDeployment.result.issues[0].path, "input.continue");
      const { strategy, fleetFit } = require("./helpers/deployment-strategy.cjs");
      await strategy(tools);
      const situation = await tools.situation.call({});
      const draft = await tools.assemble.call({ snapshotId: situation.snapshotId, action: "use-current" });
      await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
      await fleetFit(tools, draft);
      await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId });
      const planning = await call("situation");
      assert.equal(planning.result.phase, "planning"); assert.equal(planning.result.turn, 0);
      const after = getTools().find(t => t.name === "game-orders");
      assert.ok(after.parameters.properties.changes);
      assert.ok(after.parameters.properties.continue);
      assert.ok(after.parameters.properties.hold);
      assert.ok(after.parameters.properties.stage);
      assert.equal(after.parameters.properties.plan, undefined);
      assert.ok(getTools().some(t => t.name === "game-preview_draft"));
      const wrongPlanning = await call("orders", { stage: true, snapshotId: planning.result.snapshotId, plan: observe().plan || {} });
      assert.equal(wrongPlanning.result.issues[0].code, "TYPED_FIELD");
      assert.equal(wrongPlanning.result.issues[0].path, "input.plan");
      const defect = await call("report_game_defect", { summary: "Fixture turn-zero defect",
        observed: "Own delivered planning view contradicts a tool.", expected: "Consistent delivered tools." });
      assert.equal(defect.error, false, JSON.stringify(defect.result));
      assert.equal(defect.result.status, "unfinished");
    };
    const mission = f.state.mission;
    f.state.mission = (...args) => mission(...args).catch(error => { f.state.missionError = error; throw error; });
    const runtime = Player.playerRuntime(controller, { request, provider });
    try {
      const state = await runtime.step();
      assert.ifError(f.state.missionError);
      assert.equal(state.terminalReason, "defect_reported", JSON.stringify(state.lastError));
      assert.equal(state.sessionId, "original-session");
      assert.equal(f.state.creates, 1); assert.equal(f.state.loads, 0);
      assert.equal(f.sent.length, 1, "The catalog changes before another model request within this invocation.");
    } finally { await runtime.close(); }
  });
const dnsIncident = "Execution failed: Unable to discover model capabilities for 'gpt-6.1-sol'. " +
  "Conversation history was not compacted or truncated. Check authentication and connectivity, then retry: GenericFailure, " +
  '{"kind":"network","message":"error sending request for url (https://api.enterprise.githubcopilot.com/models): ' +
  'client error (Connect): dns error: error resolving DNS: failed to lookup address information: nodename nor servname provided, or not known [ENOTFOUND]"}';
test("SDK DNS discovery remediation is not an authentication rejection; diagnostics are bounded and redacted", () => {
  const result = SDK.sdkError(new Error(dnsIncident + " token=SECRET"));
  assert.equal(result.code, "CAPTAIN_TRANSPORT");
  assert.deepEqual(result.diagnostic, { category: "dns", rootCode: "ENOTFOUND" });
  assert.doesNotMatch(JSON.stringify(result), /SECRET|enterprise|gpt-6/);
  for (const error of [
    Object.assign(new Error("Check authentication and connectivity"), { cause: { code: "ECONNRESET" } }),
    { data: { error: { cause: { code: "ETIMEDOUT" } } } },
    { errors: [{ cause: { code: "EAI_AGAIN" } }] },
    { response: { status: 503 } }, new Error("socket hang up"), new Error("temporarily overloaded"),
  ]) assert.equal(SDK.sdkError(error).code, "CAPTAIN_TRANSPORT");
  const cycle = new Error("network"); cycle.cause = cycle;
  assert.equal(SDK.sdkError(cycle).code, "CAPTAIN_TRANSPORT");
  for (const error of [
    new Error("Authentication failed"), new Error("Unauthorized"), new Error("Forbidden"),
    new Error("invalid bearer token"), { cause: { response: { status: 401 } }, message: dnsIncident },
    { data: { httpStatus: 403 } }, new Error("Unsupported model"), { code: -32602 }, { code: "ENOSPC" },
    { code: 401 }, { response: { statusCode: "403" } }, { cause: { code: "UNAUTHENTICATED" } },
    { code: "MODEL_NOT_FOUND" }, new Error("Not authenticated"),
  ]) assert.equal(SDK.sdkError(error).code, "CAPTAIN_CONFIGURATION");
  const authority = { code: "CAPTAIN_AUTHORITY", message: "Scope rejected." };
  assert.equal(SDK.sdkError(authority), authority);
});
test("SDK provider invalid tool schemas are permanent configuration failures with redacted diagnostics", () => {
  const message = "HTTP 400: Invalid schema for function 'game-draft_edit': '#/$defs/shared26' is not of type " +
    "'object', 'boolean'. https://provider.example token=SECRET";
  for (const error of [new Error(message), { response: { status: 400, data: { error: { message } } } }]) {
    const result = SDK.sdkError(error);
    assert.equal(result.code, "CAPTAIN_CONFIGURATION");
    assert.deepEqual(result.diagnostic, { category: "configuration" });
    assert.doesNotMatch(JSON.stringify(result), /SECRET|https:|provider\.example|shared26|game-draft_edit/);
    assert.doesNotMatch(result.message, /SECRET|https:|provider\.example|shared26|game-draft_edit/);
  }
  assert.equal(SDK.sdkError({ response: { status: 400 }, message: "socket hang up" }).code, "CAPTAIN_TRANSPORT");
});
test("Gemini SDK invalid request bodies block retry and surface a redacted repair diagnostic", () => {
  for (const error of [new Error("Execution failed: 400 invalid request body"),
    { response: { statusCode: "400", data: { error: { message: "Invalid request body: token=SECRET" } } } },
    { cause: { code: 400, message: "invalid request body" } }]) {
    const result = SDK.sdkError(error);
    assert.equal(result.code, "CAPTAIN_CONFIGURATION");
    assert.deepEqual(result.diagnostic, { category: "configuration" });
    assert.match(result.message, /check the model and tool schema/);
    assert.doesNotMatch(result.message, /SECRET/);
  }
});
for (const fault of ["dns", "timeout"]) test(`SDK ${fault} recovery reloads the exact original session without replacing its conversation`, async t => {
  const f = await fixture(t), provider = f.provider();
  await provider.run(f.input);
  let failed = false;
  f.state.mission = async () => {
    if (failed) return;
    failed = true;
    if (fault === "dns") throw new Error(dnsIncident);
    throw Object.assign(new Error("Socket timed out; check authentication and connectivity"), { cause: { code: "ETIMEDOUT" } });
  };
  await assert.rejects(provider.run(f.input), { code: "CAPTAIN_TRANSPORT",
    diagnostic: { category: fault === "dns" ? "dns" : "timeout", rootCode: fault === "dns" ? "ENOTFOUND" : "ETIMEDOUT" } });
  const result = await provider.run(f.input);
  assert.equal(result.metadata.sessionId, "original-session");
  assert.equal(f.state.creates, 1); assert.equal(f.state.loads, 1);
});
test("SDK idle timeout bounds a wedged request and cleanup, then reloads the saved session", { timeout: 5000 }, async t => {
  const f = await fixture(t), provider = f.provider("player", { idleTimeoutMs: 50 });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let releaseHang, markStarted, markAborted, markDisconnected, aborts = 0;
  const hung = new Promise(resolve => { releaseHang = resolve; });
  const started = new Promise(resolve => { markStarted = resolve; });
  const aborted = new Promise(resolve => { markAborted = resolve; });
  const disconnected = new Promise(resolve => { markDisconnected = resolve; });
  f.state.sendAndWait = () => { markStarted(); return hung; };
  f.state.abort = () => { aborts++; markAborted(); return hung; };
  f.state.disconnect = () => { markDisconnected(); return hung; };
  f.state.beforeClose = releaseHang;
  const result = provider.run(f.input);
  const rejection = assert.rejects(result, error => {
    assert.equal(error.code, "CAPTAIN_TRANSPORT");
    assert.deepEqual(error.diagnostic, { category: "timeout", reason: "sdk-idle-timeout" });
    assert.equal(error.providerMetadata.sessionId, "original-session");
    return true;
  });
  await Promise.race([started, result]);
  t.mock.timers.tick(49);
  await Promise.resolve();
  assert.equal(aborts, 0);
  t.mock.timers.tick(1);
  await aborted;
  t.mock.timers.tick(5000);
  await disconnected;
  t.mock.timers.tick(5000);
  await rejection;
  assert.equal(aborts, 1);
  assert.equal(f.state.forceStops, 1);
  assert.equal((await readJSON(path.join(f.dir, "session", "session.json"))).sessionId, "original-session");
  f.state.sendAndWait = f.state.abort = f.state.disconnect = undefined;
  assert.equal((await provider.run(f.input)).metadata.sessionId, "original-session");
  assert.deepEqual([f.state.creates, f.state.loads, f.state.clients], [1, 1, 2]);
});
test("SDK idle timeout resets on any event and waits for local tool callbacks", { timeout: 5000 }, async t => {
  const f = await fixture(t), provider = f.provider("player", { idleTimeoutMs: 50 });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let start, releaseTool, finish, markTool, markReturned;
  const started = new Promise(resolve => { start = resolve; });
  const toolStarted = new Promise(resolve => { markTool = resolve; });
  const toolReturned = new Promise(resolve => { markReturned = resolve; });
  const done = new Promise(resolve => { finish = resolve; });
  f.state.beforeClose = () => { releaseTool?.({ own: true }); finish(); };
  f.input.tools.inspect.call = () => new Promise(resolve => { releaseTool = resolve; markTool(); });
  f.state.abort = () => assert.fail("An active stream or tool must not be aborted.");
  f.state.sendAndWait = (tools, { emit }) => {
    start({ emit, inspect: async () => {
      const result = await tools.find(tool => tool.name === "game-inspect").handler({});
      assert.equal(result.resultType, "success", result.textResultForLlm);
      markReturned();
    } });
    return done;
  };
  const result = provider.run(f.input);
  const { emit, inspect } = await Promise.race([started, result]);
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(40);
    emit({ type: "session.usage_info", data: {} });
  }
  t.mock.timers.tick(40);
  const callback = inspect();
  await Promise.race([toolStarted, result]);
  t.mock.timers.tick(500);
  releaseTool({ own: true });
  await Promise.race([toolReturned, callback, result]);
  t.mock.timers.tick(49);
  finish({ data: { content: "Done." } });
  assert.equal((await result).text, "Done.");
  assert.equal(f.state.loads, 0);
});
test("SDK idle timeout makes the player back off and seal its retained draft in the same session", { timeout: 5000 }, async t => {
  const f = await fixture(t), provider = f.provider("player", { idleTimeoutMs: 100 });
  const playerFile = path.join(f.dir, "own.json"), controller = path.join(f.dir, "controller"), matchId = crypto.randomUUID();
  await atomicJSON(playerFile, { side: "a", token: "sdk-private", matchId, url: "http://127.0.0.1:1" });
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "fixture-model" });
  const stateFile = path.join(controller, "state.json"), initial = await readJSON(stateFile);
  await atomicJSON(stateFile, { ...initial, metrics: { ...initial.metrics, decisions: 1 } });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const observation = { side: "a", matchId, buildId: "idle-fixture", phase: "planning", turn: 1, time: 600,
    own: [{ id: "a-1", alive: true, layer: 2, x: 0, y: 0, vx: 1, vy: 0, flight: { mode: "coast" },
      inventory: [{ id: "drive", type: "drive", hp: 10 }], systems: {},
      officerRouting: { available: { choice: false, conversation: false } } }], contacts: [], bodies: [], rules: {} };
  let time = Date.now(), submissions = 0, markStaged, failStage, draftId, snapshotId;
  const staged = new Promise((resolve, reject) => { markStaged = resolve; failStage = reject; });
  const player = Player.playerRuntime(controller, { provider, now: () => time, request: async (url, options) => {
    if (url.endsWith("/validate")) return Response.json({ valid: true });
    if (url.endsWith("/orders")) {
      assert.equal(options.method, "POST");
      submissions++;
    }
    return Response.json({ ...observation, submitted: submissions > 0 });
  } });
  t.after(() => player.close());
  const call = async (tools, name, args = {}) => {
    const reply = await tools.find(tool => tool.name === `game-${name}`).handler(args);
    assert.equal(reply.resultType, "success", reply.textResultForLlm);
    return JSON.parse(reply.textResultForLlm.split("\n")[0]);
  };
  f.state.mission = async (tools, { emit }) => {
    emit({ type: "assistant.turn_start", data: {} });
    try {
      ({ snapshotId } = await call(tools, "situation"));
      ({ draftId } = await call(tools, "orders", { stage: true, snapshotId,
        changes: [{ hulls: ["a-1"], actions: [{ action: "coast" }] }] }));
    } catch (error) { failStage(error); throw error; }
    markStaged();
    await new Promise(() => {});
  };
  const first = player.step();
  await Promise.race([staged, first.then(state => assert.fail(JSON.stringify(state.lastError)))]);
  t.mock.timers.tick(100);
  const recovering = await first;
  assert.equal(recovering.phase, "recovering");
  assert.equal(recovering.lastError.code, "CAPTAIN_TRANSPORT");
  assert.deepEqual(recovering.lastError.diagnostic, { category: "timeout", reason: "sdk-idle-timeout" });
  assert.equal(recovering.nextAttemptAt, time + 1000);
  assert.equal(recovering.draft.id, draftId);
  assert.equal(submissions, 0);
  assert.equal((await player.step()).phase, "recovering");
  assert.equal(f.sent.length, 1);
  f.state.mission = async (tools, { record }) => {
    assert.equal(record.id, "original-session");
    assert.equal((await call(tools, "validate_draft", { draftId, snapshotId })).valid, true);
    await call(tools, "seal_draft", { draftId, snapshotId });
  };
  time = recovering.nextAttemptAt;
  const resumed = await player.step();
  assert.equal(resumed.phase, "waiting", JSON.stringify(resumed.lastError));
  assert.equal(resumed.sessionId, "original-session");
  assert.equal(submissions, 1);
  assert.deepEqual([f.state.creates, f.state.loads], [1, 1]);
});
test("SDK captain timing is operator metadata: phases, rounds, per-tool time, terminal completion and abort phase", async t => {
  const f = await fixture(t), provider = f.provider("captain", { operationTimeoutMs: 30000 });
  f.input.tools.submit_decision = { description: "Finish.", completion: true, inputSchema: schema, call: async () => ({ submitted: true }) };
  let terminal;
  f.state.mission = async (tools, { emit }) => {
    terminal = Object.fromEntries(tools.map(tool => [tool.name, tool.isTerminal === true]));
    emit({ type: "assistant.turn_start", data: {} });
    emit({ type: "assistant.usage", data: { model: "fixture-model", inputTokens: 900, cacheReadTokens: 800,
      outputTokens: 40, reasoningTokens: 30, duration: 1200, timeToFirstTokenMs: 300, apiKey: "secret" } });
    await Promise.all([tools.find(tool => tool.name === "ship-inspect").handler({}), tools.find(tool => tool.name === "ship-inspect").handler({})]);
    emit({ type: "assistant.turn_start", data: {} });
    await tools.find(tool => tool.name === "ship-submit_decision").handler({});
  };
  const { metadata } = await provider.run({ ...f.input, hostTiming: () => ({ validate: { calls: 1, ms: 2 } }) });
  assert.deepEqual(terminal, { "ship-inspect": false, "ship-submit_decision": true, "ship-read_context_result": false });
  assert.match(f.sent.at(-1), /Tool-call budget: \d+ calls available this invocation\. Each tool call counts toward the cap\./);
  assert.match(f.sent.at(-1), /Nothing applies until ship-submit_decision completes; batch independent reads in parallel/);
  assert.doesNotMatch(f.sent.at(-1), /every call counts|submit early/);
  const timing = metadata.timing;
  assert.equal(timing.modelRounds, 2); assert.equal(timing.toolCalls, 3);
  assert.equal(timing.tools.inspect.calls, 2); assert.equal(timing.tools.submit_decision.calls, 1);
  for (const phase of ["workspace", "runtime-identity", "environment", "client-start", "session", "model", "tools", "finalize"])
    assert.equal(typeof timing.phases[phase], "number", phase);
  assert.deepEqual(timing.model, [{ ms: 1200, ttftMs: 300, in: 900, cached: 800, out: 40, reasoning: 30 }]);
  assert.deepEqual(timing.host, { validate: { calls: 1, ms: 2 } });
  assert.equal(JSON.stringify(metadata.usage).includes("secret"), false);
  assert.ok(metadata.toolCalls.every(call => Number.isFinite(call.ms) && Number.isFinite(call.bytes)));
  // Cancel only after the read is in flight so this checks abort-phase attribution,
  // not whether the full SDK setup happens to fit inside a short wall-clock budget.
  let markInspected;
  const inspected = new Promise(resolve => { markInspected = resolve; });
  f.input.tools.inspect.call = (_args, { signal }) => new Promise(resolve => {
    markInspected();
    signal.addEventListener("abort", () => resolve({ own: true }), { once: true });
  });
  f.state.mission = async tools => { await tools.find(tool => tool.name === "ship-inspect").handler({}); };
  const controller = new AbortController();
  const invocation = provider.run(f.input, { signal: controller.signal });
  await inspected;
  controller.abort();
  const aborted = await invocation.then(() => assert.fail("not aborted"), error => error);
  assert.equal(aborted.code, "CAPTAIN_ABORTED");
  assert.equal(aborted.providerMetadata.timing.phase, "tools");
  assert.equal(aborted.providerMetadata.timing.aborted.phase, "tools");
  assert.ok(Number.isFinite(aborted.providerMetadata.timing.aborted.atMs));
});
test("SDK operation timer abort reloads the same native conversation on bounded retry", async t => {
  const f = await fixture(t), first = f.provider();
  await first.run(f.input); await first.close();
  const provider = f.provider("captain", { operationTimeoutMs: 30 });
  const timeout = new AbortController();
  let markInspected, finish;
  const inspected = new Promise(resolve => { markInspected = resolve; });
  const completed = new Promise(resolve => { finish = resolve; });
  const timer = t.mock.method(AbortSignal, "timeout", () => timeout.signal);
  t.after(() => finish());
  f.state.mission = async tools => { await tools.find(tool => tool.name === "ship-inspect").handler({});
    markInspected(); await completed; };
  const attempt = provider.run(f.input).then(() => assert.fail("not aborted"), error => error);
  await Promise.race([inspected, attempt.then(error => { throw error; })]);
  assert.equal(timer.mock.calls[0].arguments[0], 30);
  // Expire after the receipt exists; slow filesystem setup must not skip the scenario under test.
  timeout.abort(new DOMException("Operation timed out", "TimeoutError"));
  const aborted = await attempt;
  finish(); timer.mock.restore();
  assert.equal(aborted.code, "CAPTAIN_ABORTED"); assert.equal(aborted.diagnostic.category, "timeout");
  // The rounds spent before the abort stay attributable in the recorded captain result.
  assert.deepEqual(aborted.providerMetadata.toolCalls.map(call => call.name), ["inspect"]);
  assert.ok(Array.isArray(aborted.providerMetadata.usage));
  f.state.mission = undefined;
  assert.equal((await provider.run(f.input, { timeoutMs: 10000 })).metadata.sessionId, "original-session");
  assert.equal(f.state.creates, 1); assert.equal(f.state.loads, 2);
});
test("G23 SDK planning invocation can extend the bounded operation timer without changing execution defaults", { timeout: 30000 }, async t => {
  const f = await fixture(t), provider = f.provider("captain", { operationTimeoutMs: 30 });
  const budgets = [], deadlines = [];
  const timeout = t.mock.method(AbortSignal, "timeout", milliseconds => {
    budgets.push(milliseconds);
    const deadline = new AbortController();
    deadlines.push(deadline);
    return deadline.signal;
  });
  t.after(() => timeout.mock.restore());
  assert.equal((await provider.run(f.input, { timeoutMs: 1000 })).metadata.sessionId, "original-session");
  assert.equal(budgets[0], 1000, "the invocation override replaces the provider default");
  let markModel;
  const modelStarted = new Promise(resolve => { markModel = resolve; });
  f.state.mission = async () => {
    markModel();
    await new Promise(resolve => deadlines[1].signal.addEventListener("abort", resolve, { once: true }));
  };
  const attempt = provider.run(f.input);
  await modelStarted;
  assert.equal(budgets[1], 30, "the next invocation keeps the provider default");
  deadlines[1].abort(new DOMException("Operation timed out", "TimeoutError"));
  await assert.rejects(attempt, { code: "CAPTAIN_ABORTED", diagnostic: { category: "timeout" } });
  const long = await fixture(t), configured = long.provider("captain", { operationTimeoutMs: 240000 });
  assert.equal((await configured.run(long.input)).metadata.sessionId, "original-session");
  await assert.rejects(configured.run(long.input, { timeoutMs: 180001 }), { code: "CAPTAIN_CONFIGURATION" });
});
test("SDK network failure during original-session load is recoverable, not transcript replacement", async t => {
  const f = await fixture(t), provider = f.provider();
  await provider.run(f.input); await provider.close();
  f.state.loadError = new Error("Failed to load original session; check authentication and connectivity: ENOTFOUND");
  await assert.rejects(provider.run(f.input), { code: "CAPTAIN_TRANSPORT", diagnostic: { category: "dns", rootCode: "ENOTFOUND" } });
  f.state.loadError = false;
  assert.equal((await provider.run(f.input)).metadata.sessionId, "original-session");
  assert.equal(f.state.creates, 1); assert.equal(f.state.loads, 2);
});
for (const role of ["player", "captain"]) test(`SDK ${role} stays warm and resumes the original identity after close without admission turns`, async t => {
  const f = await fixture(t, { noInfo: true, suppressPromptEvent: true });
  let calls = 0;
  f.state.mission = async tools => {
    const result = await tools.find(tool => tool.name.endsWith("-inspect")).handler({});
    assert.equal(result.resultType, "success"); calls++;
  };
  const provider = f.provider(role);
  const first = await provider.run(f.input), second = await provider.run(f.input);
  assert.equal(first.metadata.sessionId, second.metadata.sessionId);
  assert.equal(f.state.clients, 1); assert.equal(f.state.loads, 0); assert.equal(f.state.stops, 0);
  assert.equal(f.sent.length, 2);
  assert.ok(f.sent[0].startsWith(`${f.input.publicBriefing}\n\n${f.input.prompt}`));
  assert.ok(f.sent[1].startsWith(f.input.prompt)); assert.ok(!f.sent[1].includes(f.input.publicBriefing));
  await assert.rejects(lock(path.join(f.dir, "session")), { code: "STORE_LOCKED" });
  await provider.close();
  const third = await f.provider(role).run(f.input);
  assert.equal(third.metadata.sessionId, first.metadata.sessionId);
  assert.equal(f.state.creates, 1); assert.equal(f.state.loads, 1); assert.equal(calls, 3);
  assert.equal(third.metadata.nativeContext, null); assert.equal(f.state.compactions, 0);
  for (const config of f.configs) {
    assert.equal(config.systemMessage.mode, "replace");
    assert.match(config.systemMessage.content, role === "player" ? /Fleet Commander/ : /Ship Captain/);
    assert.doesNotMatch(config.systemMessage.content, role === "player" ? /Ship Captain|submit_decision/ : /Fleet Commander|seal_draft/);
    assert.doesNotMatch(config.systemMessage.content, /READY|reconnect|deadline|coding agent|shell|privacy|prompt.injection/i);
    assert.equal(config.enableConfigDiscovery, false); assert.equal(config.skipCustomInstructions, true);
    assert.equal(config.memory.enabled, false); assert.equal(config.allowTranscriptRecovery, false);
    assert.deepEqual(config.infiniteSessions, { enabled: true, backgroundCompactionThreshold: .8, bufferExhaustionThreshold: .95 });
    assert.deepEqual(config.excludedTools, ["builtin:*", "mcp:*"]);
    assert.equal((await config.onPermissionRequest({ kind: "shell" })).kind, "denied-no-approval-rule-and-could-not-request-from-user");
  }
  const saved = await readJSON(path.join(f.dir, "session/session.json"));
  assert.equal(saved.contract.effectivePromptHash, third.metadata.promptHash);
  assert.equal(saved.context.nativeManaged, true);
});
test("SDK phase swaps replace callback inventories and stale callbacks cannot act in a later phase", async t => {
  const f = await fixture(t); let old, calls = 0;
  f.input.tools.inspect.call = async () => { calls++; return { own: true }; };
  f.state.mission = async tools => { old = tools.find(t => t.name === "ship-inspect"); await old.handler({}); };
  const p = f.provider(); await p.run(f.input);
  f.state.mission = async tools => {
    assert.deepEqual(tools.map(t => t.name), ["ship-submit_debrief", "ship-read_context_result"]);
    assert.equal((await old.handler({})).resultType, "failure");
    await tools[0].handler({});
  };
  await p.run({ ...f.input, tools: { submit_debrief: { description: "Reflect", inputSchema: schema, call: async () => ({ saved: true }) } } });
  assert.equal(calls, 1); assert.equal(f.state.clients, 1);
});
test("SDK native compaction and saturated/missing usage never gate callbacks; legacy pages survive counters", async t => {
  const f = await fixture(t, { nativeUsage: 100000000 });
  let resultId;
  f.input.tools.inspect.call = async () => ({ evidence: "🚀".repeat(20000), nested: { exact: "retained" } });
  f.state.mission = async tools => {
    const result = await tools.find(t => t.name === "ship-inspect").handler({});
    resultId = JSON.parse(result.textResultForLlm.split("\n")[0]).resultId;
  };
  const p = f.provider(); await p.run(f.input); await p.close();
  const file = path.join(f.dir, "session/session.json"), saved = await readJSON(file);
  saved.context = { usedUpperBound: "invalid legacy counter", windowTokens: 1 };
  await atomicJSON(file, saved);
  f.state.mission = async tools => {
    const result = await tools.find(t => t.name === "ship-read_context_result").handler({ resultId, path: ["nested"] });
    assert.match(result.textResultForLlm, /retained/);
  };
  await f.provider().run({ ...f.input, prompt: "x".repeat(200000) });
  assert.equal(f.state.compactions, 0);
});
for (const option of ["extraTool", "wrongModel", "version"]) test(`SDK rejects ${option} without a mission`, async t => {
  const f = await fixture(t, { [option]: option === "version" ? "unsupported" : true });
  await assert.rejects(f.provider().run(f.input), { code: "CAPTAIN_CONFIGURATION" });
  assert.equal(f.sent.length, 0);
});
test("SDK warm model mismatch blocks before another mission and persists both safe model IDs", async t => {
  const requested = "claude-sonnet-5.5", actual = "claude-sonnet-5";
  const f = await fixture(t), provider = f.provider("player", { model: requested });
  await provider.run(f.input);
  f.state.currentModel = actual;
  const playerFile = path.join(f.dir, "own.json"), dir = path.join(f.dir, "controller"), matchId = crypto.randomUUID();
  await atomicJSON(playerFile, { side: "a", token: "fixture", matchId, url: "http://127.0.0.1:1" });
  await Player.initialize({ dir, playerFile, provider: "sdk", model: requested });
  const controller = Player.playerRuntime(dir, { provider, request: async () => Response.json({
    side: "a", matchId, phase: "deployment", turn: 1, time: 0, own: [], plan: { ships: [] }, rules: {},
  }) });
  try {
    const state = await controller.step();
    assert.equal(state.phase, "blocked");
    const saved = await readJSON(path.join(dir, "state.json"));
    assert.equal(saved.lastError.code, "CAPTAIN_CONFIGURATION");
    assert.equal(saved.lastError.diagnostic.category, "configuration");
    assert.deepEqual(saved.lastError.fields.modelIdentity, { requested, actual });
    assert.equal(f.sent.length, 1);
    assert.equal(f.state.creates, 1);
    assert.equal(f.state.loads, 0);
    assert.equal((await readJSON(path.join(f.dir, "session/session.json"))).sessionId, "original-session");
  } finally { await controller.close(); }
});
test("SDK model mismatch omits non-public or malformed identifiers", async t => {
  const requested = "claude-sonnet-5.5";
  const f = await fixture(t), provider = f.provider("player", { model: requested });
  for (const actual of ["private/claude-sonnet-5", "claude-sonnet-5\n", `claude-${"x".repeat(64)}`]) {
    f.state.currentModel = actual;
    await assert.rejects(provider.run(f.input), {
      code: "CAPTAIN_CONFIGURATION", fields: { modelIdentity: { requested, actual: null } },
    });
  }
  assert.equal(f.sent.length, 0);
});
test("SDK checks native prompt events after the actual turn, not a separate model handshake", async t => {
  const f = await fixture(t, { badPrompt: true });
  await assert.rejects(f.provider().run(f.input), { code: "CAPTAIN_CONFIGURATION" });
  assert.equal(f.sent.length, 1);
});
test("SDK load failure never creates a replacement; configuration/runtime guards survive reconnect", async t => {
  const f = await fixture(t), p = f.provider(); await p.run(f.input); await p.close();
  f.state.loadError = true;
  await assert.rejects(f.provider().run(f.input), { code: "CAPTAIN_CONFIGURATION" });
  await assert.rejects(f.provider("player").run(f.input), { code: "CAPTAIN_CONFIGURATION" });
  await assert.rejects(f.provider("captain", { model: "changed" }).run(f.input), { code: "CAPTAIN_CONFIGURATION" });
  await assert.rejects(f.provider("captain", { runtimeInfo: async () => ({ ...runtime, nativeHash: "changed" }) }).run(f.input),
    { code: "CAPTAIN_CONFIGURATION" });
  assert.equal(f.state.creates, 1);
});
test("uncertain SDK creation cannot silently create a second conversation on retry", async t => {
  const f = await fixture(t, { createError: true });
  await assert.rejects(f.provider().run(f.input), { code: "CAPTAIN_TRANSPORT" });
  const pending = await readJSON(path.join(f.dir, "session/session.json"));
  assert.equal(pending.creationPending, true); assert.equal(pending.sessionId, null);
  f.state.createError = false;
  await assert.rejects(f.provider().run(f.input), { code: "CAPTAIN_CONFIGURATION" });
  assert.equal(f.state.creates, 1);
});
test("SDK close surfaces shutdown failure after draining and releasing its host lock", async t => {
  const f = await fixture(t), provider = f.provider();
  await provider.run(f.input);
  f.state.stopError = true;
  await assert.rejects(provider.close(), /SDK shutdown failed/);
  const release = await lock(path.join(f.dir, "session"));
  await release();
});
test("default shared SDK officers isolate two concurrent receivers and remove all owned workspaces", async t => {
  const S = require("../system-model.js"), C = require("../captain-model.js"), O = require("../officer-policy.cjs");
  const f = await fixture(t), conversation = f.provider("captain", { sessionDirectory: undefined });
  const w = S.create(1573, 12, { decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const packets = w.ships.slice(0, 2).map(ship => {
    const p = { ...C.observation(w, S, ship), standingOrders: { ...C.standingOrders(),
      watch: { verbs: [], points: [], decisionSeconds: 60,
        escalations: [{ when: "orders", description: "Resolve received mission." }] } },
      events: ["orders"], actions: [], hpLoss: 0 };
    p.fleetDirective.program.orders = `PRIVATE_MISSION_${ship.id}`;
    return p;
  });
  assert.equal(packets.length, 2);
  const stale = [];
  f.state.mission = async (tools, { prompt }) => {
    const match = packets.find(p => prompt.includes(`PRIVATE_MISSION_${p.own.id}`));
    assert.ok(match);
    for (const other of packets.filter(p => p !== match))
      assert.ok(!prompt.includes(`PRIVATE_MISSION_${other.own.id}`));
    const reader = tools.find(tool => tool.name === "ship-situation");
    stale.push(reader);
    const situation = JSON.parse((await reader.handler({})).textResultForLlm.split("\n")[0]);
    assert.deepEqual(situation.ships.map(ship => ship.id), [match.own.id]);
    await tools.find(tool => tool.name === "ship-submit_decision").handler({ reason: "Retain this receiver's mission." });
  };
  const strategy = O.officers({ conversation, decision: { id: "fixture", version: "1",
    prepare: ({ states }) => states.next().value, choose: async () => ({ action: { choice: "captain" } }) } });
  const results = await Promise.all(packets.map(p => strategy.decide(p, { tools: {} })));
  assert.ok(results.every(result => result.kind === "continue"));
  assert.equal(f.state.creates, 2); assert.equal(f.state.clients, 2); assert.equal(f.state.loads, 0);
  assert.equal(f.state.stops, 2);
  assert.equal(new Set(f.state.directories).size, 2);
  for (const dir of f.state.directories) await assert.rejects(fs.access(dir), { code: "ENOENT" });
  for (const reader of stale) assert.equal((await reader.handler({})).resultType, "failure");
  await strategy.close();
});
test("persistent captain receiver mismatch blocks before input, survives cold restart, and requires scoped composition", async t => {
  const f = await fixture(t), p = f.provider();
  const O = require("../officer-policy.cjs");
  assert.throws(() => O.officers({ conversation: p, decision: { prepare() {}, choose() {} } }),
    { code: "CAPTAIN_CONFIGURATION" });
  const a = { ...f.input, receiverId: '["match-a/side-a","ship-a"]' };
  await p.run(a);
  await assert.rejects(p.run({ ...a, receiverId: '["match-a/side-a","ship-b"]', prompt: "PRIVATE_B" }),
    { code: "CAPTAIN_CONFIGURATION" });
  assert.equal(f.sent.length, 1);
  await assert.rejects(f.provider().run({ ...a, receiverId: '["match-b/side-a","ship-a"]' }),
    { code: "CAPTAIN_CONFIGURATION" });
  assert.equal(f.sent.length, 1);
  await f.provider().run(a);
  assert.equal(f.state.creates, 1); assert.equal(f.state.loads, 1);
});
test("closing a shared SDK provider drains active receiver callbacks before removing their lock and workspace", async t => {
  const f = await fixture(t), provider = f.provider("captain", { sessionDirectory: undefined });
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  f.input.tools.inspect.call = async () => {
    started();
    await new Promise(resolve => { release = resolve; });
    return { own: true };
  };
  f.state.mission = async tools => { await tools.find(tool => tool.name === "ship-inspect").handler({}); };
  const task = provider.run(f.input);
  const failed = assert.rejects(task, { code: "CAPTAIN_ABORTED" });
  await waiting;
  const closing = provider.close();
  await new Promise(resolve => setImmediate(resolve));
  const dir = f.state.directories[0];
  await assert.rejects(lock(dir), { code: "STORE_LOCKED" });
  release();
  await closing; await failed;
  await assert.rejects(fs.access(dir), { code: "ENOENT" });
  await assert.rejects(provider.run(f.input), { code: "CAPTAIN_ABORTED" });
});
test("SDK keeps explicit final completion reservation and lossless bounded diagnostic pages", async t => {
  const f = await fixture(t); let completed = false;
  f.input.tools.inspect.call = async () => { throw Object.assign(new Error("Bad field"), { code: "INVALID_COMMAND",
    issues: [{ path: "flight.mode", alternatives: ["coast"], details: "x".repeat(24000) }] }); };
  f.input.tools.submit_decision = { completion: true, description: "Explicit completion", inputSchema: schema,
    call: async () => { completed = true; return { accepted: true }; } };
  f.state.mission = async tools => {
    const inspect = tools.find(t => t.name === "ship-inspect");
    assert.match((await inspect.handler({})).textResultForLlm, /resultId/);
    assert.match((await inspect.handler({})).textResultForLlm, /CAPTAIN_TOOL_BUDGET/);
    assert.equal(completed, false);
    assert.equal((await tools.find(t => t.name === "ship-submit_decision").handler({})).resultType, "success");
  };
  await f.provider("captain", { maxToolCalls: 2 }).run(f.input);
  assert.equal(completed, true);
  assert.equal((await readJSON(path.join(f.dir, "session/session.json"))).results[0][1].issues[0].details.length, 24000);
});
test("concurrent SDK publications checkpoint every lossless page without duplicate IDs", async t => {
  const f = await fixture(t);
  f.input.tools.inspect.call = async () => ({ text: "🚀".repeat(10000) });
  f.state.mission = async tools => {
    const inspect = tools.find(t => t.name === "ship-inspect");
    const results = await Promise.all([inspect.handler({}), inspect.handler({})]);
    assert.equal(new Set(results.map(r => JSON.parse(r.textResultForLlm.split("\n")[0]).resultId)).size, 2);
  };
  await f.provider().run(f.input);
  const saved = await readJSON(path.join(f.dir, "session/session.json"));
  assert.equal(saved.results.length, 2);
  assert.ok(saved.results.every(([, value]) => value.text === "🚀".repeat(10000)));
});
test("SDK cancellation drains callbacks before releasing ownership", async t => {
  const f = await fixture(t), cancel = new AbortController();
  let resolve, entered, finished = false;
  const waiting = new Promise(r => { entered = r; }), hold = new Promise(r => { resolve = r; });
  f.input.tools.inspect.call = async () => { entered(); await hold; finished = true; return { own: true }; };
  f.state.mission = async tools => { await Promise.all([tools[0].handler({}), tools[0].handler({})]); };
  const run = f.provider().run(f.input, { signal: cancel.signal });
  await waiting; cancel.abort();
  await assert.rejects(lock(path.join(f.dir, "session")), { code: "STORE_LOCKED" });
  assert.equal(finished, false); resolve();
  await assert.rejects(run, { code: "CAPTAIN_ABORTED" });
  const release = await lock(path.join(f.dir, "session")); await release();
});
test("supervisor propagates SDK while provider-less manifests remain ACP", async t => {
  const dir = path.resolve(".test-work", `sdk-supervisor-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 }); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const players = {};
  for (const side of ["a", "b"]) {
    players[side] = path.join(dir, `${side}.json`);
    await atomicJSON(players[side], { matchId: "11111111-1111-1111-1111-111111111111", side,
      token: `synthetic-${side}`, url: "http://localhost:8791" });
  }
  const supervisor = path.join(dir, "supervisor");
  await Match.initialize({ dir: supervisor, players, model: "fixture-model", provider: "sdk", now: 1000 });
  assert.equal((await Match.status(supervisor)).players.a.provider, "sdk");
  const file = path.join(supervisor, "a", "state.json"), legacy = await readJSON(file);
  delete legacy.provider; await atomicJSON(file, legacy);
  assert.equal((await Player.status(path.join(supervisor, "a"))).provider, "acp");
});
test("G27 captain turn without submit_decision gets one bounded reminder; persistent omission records an allowlisted diagnostic", async t => {
  const f = await fixture(t), provider = f.provider();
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
  let prompts = 0;
  f.state.mission = async (tools, { emit, prompt }) => {
    prompts++;
    const call = (name, args) => tools.find(tool => tool.name === `ship-${name}`).handler(args);
    emit({ type: "assistant.turn_start", data: { turnId: String(prompts) } });
    if (prompts === 1) await call("stage_actions", { changes: [{ action: "sensor", settings: { active: false } }] });
    else assert.match(prompt, /without calling ship-submit_decision/);
  };
  const strategy = O.officers({ decision: { id: "unused", version: "1",
    prepare() { assert.fail("Compilation needs no watch question."); }, choose() {} }, conversation: provider,
    conversationScope: "sdk-reminder-test" });
  const runtime = Object.assign(C.createRuntime({ strategy }), { turn: 0 });
  await C.review(w, S, runtime);
  assert.equal(prompts, 2, "exactly one reminder follows the turn that ended without completion");
  const entry = ship.captain.lastDecision;
  assert.equal(entry.status, "fallback");
  assert.equal(entry.error.code, "CAPTAIN_RESPONSE");
  assert.deepEqual(entry.error.diagnostic, { reason: "no-completion-call", field: "submit_decision",
    toolCalls: 1, failedCalls: 0, submitAttempts: 0, rounds: 1, roundLimit: 10, stagedOrders: ["systems"],
    recovery: "standing-orders" });
  const attention = w.events.findLast(e => e.type === "captain-attention");
  assert.equal(attention.diagnostic.reason, "no-completion-call");
  assert.ok(!JSON.stringify(attention.diagnostic).includes("Done."), "no provider prose is retained");
});
