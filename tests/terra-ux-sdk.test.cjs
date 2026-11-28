"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const SDK = require("../officer-sdk.cjs");
const { createUIPlayer, recoverDebrief, MODEL, GAMEPLAY_TOOLS, DEBRIEF_TOOLS, PROMPTS, playerContract } = require("../terra-ux-sdk-player.cjs");
const { runUIExperiment } = require("../terra-ux-sdk-experiment.cjs");
const { makeBriefing, hash } = require("../terra-ux-browser.cjs");
const { atomicJSON, readJSON, lock } = require("../durable-store.cjs");
const sourceRoot = process.env.TERRA_UX_SOURCE_ROOT || path.resolve(__dirname, "..");
const runtime = { sdkVersion: SDK.SDK_VERSION, runtimeVersion: SDK.RUNTIME_VERSION,
  sdkHash: "injected-sdk", runtimeHash: "injected-runtime", nativeHash: "injected-native" };
const id = "77777777-7777-4777-8777-777777777777";
const firstJSON = result => JSON.parse(result.textResultForLlm.split("\n")[0]);
const callBudget = result => JSON.parse(result.textResultForLlm.split("\n").at(-1));
function injectedPNG() {
  const { crc32, deflateSync } = require("node:zlib"), header = Buffer.alloc(13);
  header.writeUInt32BE(1920, 0); header.writeUInt32BE(1080, 4); header[8] = 1;
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]), size = Buffer.alloc(4), crc = Buffer.alloc(4);
    size.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, crc]);
  };
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc(1080 * 241))), chunk("IEND", Buffer.alloc(0))]);
}
function reflection(request) {
  const row = { claim: "SYNTHETIC INJECTED TEST ONLY, no game was played.", confidence: "unknown", evidence: "Injected fixture." };
  return { protocol: request.protocol, matchId: request.matchId, side: request.side, closeoutHash: request.closeoutHash,
    author: "same-player-context", strategicIntent: row.claim, beliefs: [row], wentRight: [row], wentWrong: [row],
    likedMechanics: [row], painPoints: [row], balanceHypotheses: [{ ...row, attribution: "unknown" }],
    improvements: [1, 2, 3].map(priority => ({ priority, change: row.claim, why: row.claim, evidence: row.evidence })),
    doDifferently: row.claim };
}
async function fixture(t) {
  assert.ok(sourceRoot, "Set TERRA_UX_SOURCE_ROOT to the current integration for nonlive contract tests.");
  const root = path.resolve(".test-work/terra-ux-sdk-prep", "fixture-" + crypto.randomUUID());
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const bridge = require(path.join(sourceRoot, "system-player-run.cjs"));
  const publicPlay = require(path.join(sourceRoot, "play-state.js"));
  const strategyContract = require(path.join(sourceRoot, "system-acp-player.cjs")).deploymentStrategyContract;
  const records = new Map(), clients = [], configs = [], sent = [], providers = [], drivers = {}, configsBySide = {};
  const state = { creates: 0, resumes: 0, aborts: 0, stops: 0, disconnects: 0, mission: null, failLoad: false };
  const createClient = async options => {
    const side = options.workingDirectory.split(path.sep).includes("a") ? "a" : "b";
    clients.push(options);
    return { start: async () => {}, stop: async () => { state.stops++; },
      getStatus: async () => ({ version: SDK.RUNTIME_VERSION, protocolVersion: 3 }),
      createSession: async config => {
        const record = { id: `injected-original-${side}-${++state.creates}`, events: [] };
        records.set(record.id, record); return session(record, config);
      },
      resumeSession: async (id, config) => {
        state.resumes++; if (state.failLoad) throw new Error("Session not found");
        assert.ok(records.has(id)); return session(records.get(id), config);
      } };
  };
  function session(record, config) {
    configs.push(config);
    let tools = config.tools, previousTools = [];
    const listeners = new Set();
    return { sessionId: record.id,
      on: fn => { listeners.add(fn); return () => listeners.delete(fn); },
      abort: async () => { state.aborts++; }, disconnect: async () => { state.disconnects++; },
      setTools: async value => { previousTools = tools; tools = value; },
      rpc: { tools: { initializeAndValidate: async () => {},
        getCurrentMetadata: async () => ({ tools: [...new Set(
          [...tools, ...(state.metadataHistory ? previousTools : [])].map(t => t.name))].map(name => ({ name })) }) },
      model: { getCurrent: async () => ({ modelId: MODEL }) },
      metadata: { contextInfo: async () => ({ contextInfo: null }) },
      eventLog: { read: async () => ({ events: record.events }) } },
      sendAndWait: async request => {
        sent.push({ sessionId: record.id, request, tools: tools.map(t => t.name) });
        const event = { type: "system.message", data: { role: "system", content: config.systemMessage.content } };
        record.events.push(event); for (const fn of listeners) fn(event);
        const invoke = async (name, args = {}, invocation = {}) => {
          const tool = tools.find(t => t.name === "ui-" + name);
          assert.ok(tool, name);
          return tool.handler(args, { sessionId: record.id, toolCallId: "injected", toolName: tool.name, ...invocation });
        };
        await state.mission?.({ tools, invoke, sessionId: record.id, request });
        return { data: { content: "Injected completion, not a model response." } };
      } };
  }
  for (const side of ["a", "b"]) {
    const browserDir = path.join(root, side), dir = path.join(browserDir, "sdk");
    await fs.mkdir(browserDir, { recursive: true, mode: 0o700 });
    const playerFile = path.join(browserDir, "own.json"), player = {
      matchId: id, side, token: side.repeat(64), url: "http://127.0.0.1:19001" };
    await atomicJSON(playerFile, player);
    const observation = { matchId: id, side, phase: "deployment", turn: 0, time: 0, own: [], bodies: [], gateways: [],
      rules: { budget: 125, deploymentBudgetPolicy: "exact-v1", fixedPlanningWindow: 300, layerScales: [1, .25, .0625] },
      costs: { drive: 5, sensor: 10, capture: 10, laser: 10, shield: 10, deceiver: 5, warhead: 5 },
      plan: { ships: [] }, arrival: { layer: 2 }, objectives: { target: 2, total: 3 } };
    const experimentBudget = { playDeadline: new Date(Date.now() + 120000).toISOString(),
      debriefDeadline: new Date(Date.now() + 240000).toISOString() };
    const briefing = makeBriefing(observation, { publicPlay, sharedBrief: bridge.playerBrief, strategyContract, experimentBudget });
    const driver = { side, records: [], actions: [], stopped: null, observation, hold: null,
      briefing: async () => briefing, stop: async () => driver.stopped,
      accepted: async () => ({ submitted: false }),
      action: async input => {
        driver.actions.push(input);
        if (input.action === "ready") return { side, briefingHash: hash(briefing), stopped: !!driver.stopped };
        if (driver.stopped) throw Object.assign(new Error("Stopped"), { code: "GAMEPLAY_STOPPED" });
        if (input.action === "screenshot") {
          const file = path.join(browserDir, "screen-0001.png");
          await fs.writeFile(file, injectedPNG());
          return { screenshotId: 1, file, width: 1920, height: 1080 };
        }
        if (input.action === "read") return { visibleAccessibility: "INERT VISIBLE OWN " + side };
        if (!driver.records.some(r => r.kind === "strategy"))
          throw Object.assign(new Error("Strategy required"), { code: "WRITE_OWN_STRATEGY_BEFORE_ASSEMBLY" });
        if (driver.hold) await driver.hold();
        return { applied: input.action };
      },
      operate: async input => {
        if (input.action === "stop") { driver.stopped ||= { reason: input.reason }; return { stopped: true }; }
        if (input.action === "record") {
          if (input.kind === "fleetFit" && !driver.records.some(r => r.kind === "strategy"))
            throw Object.assign(new Error("Strategy required"), { code: "STRATEGY_BEFORE_FLEET_FIT" });
          driver.records.push(input); return { recorded: input.kind };
        }
        throw new Error("Unexpected operator operation");
      } };
    driver.observation = async () => observation;
    driver.complete = () => { observation.phase = "complete"; observation.outcome = {
      winner: side, reason: "concession", concededBy: side === "a" ? "b" : "a" }; driver.stopped = { reason: "complete" }; };
    drivers[side] = driver;
    configsBySide[side] = { dir, browserDir, playerFile, sourceRoot, model: MODEL,
      ...experimentBudget, operationTimeoutMs: 10000 };
  }
  t.after(async () => { for (const p of providers) await p.close(); });
  const injected = side => ({ createClient, runtimeInfo: async () => runtime,
    environment: async () => ({}), browser: drivers[side] });
  const player = async side => { const p = await createUIPlayer(configsBySide[side], injected(side)); providers.push(p); return p; };
  return { root, state, configs, clients, sent, drivers, configsBySide, injected, player, bridge };
}
test("native UI requires explicit authorization and Terra, without creating any client", async () => {
  await assert.rejects(createUIPlayer({ model: "gpt-6.2-sol" }),
    { code: "PLAYER_CONFIGURATION", message: /explicitly requires gpt-6\.1-terra/ });
  await assert.rejects(createUIPlayer({}), { code: "PLAYER_CONFIGURATION" });
});
test("native player admits explicit180+30 with bounded120s operations and warns without stopping or discarding evidence",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), now = Date.now();
    Object.assign(f.configsBySide.a, { gameplayMinutes: 180, debriefMinutes: 30,
      playDeadline: new Date(now + 180 * 60000).toISOString(), debriefDeadline: new Date(now + 210 * 60000).toISOString() });
    delete f.configsBySide.a.operationTimeoutMs;
    assert.equal(playerContract(f.configsBySide.a, now).limits.operationTimeoutMs, 120000);
    for (const operationTimeoutMs of [Infinity, 120001, 0])
      assert.throws(() => playerContract({ ...f.configsBySide.a, operationTimeoutMs }, now), { code: "PLAYER_CONFIGURATION" });
    const retained = path.join(f.root, "a", "oversized-evidence.fixture"), handle = await fs.open(retained, "wx");
    try { await handle.write(Buffer.from([1]), 0, 1, 100 * 1024 ** 2); } finally { await handle.close(); }
    let release, entered;
    const gate = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { entered = resolve; });
    f.state.mission = async ({ invoke }) => { entered(); await gate; await invoke("end_batch"); };
    const p = await f.player("a"), step = p.step(); await started;
    try {
      const until = Date.now() + 8000;
      while (!p.state.resourceWarning && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(p.state.resourceWarning?.level, "warn");
      assert.equal(p.state.playerContract.gameplayMinutes, 180);
      assert.equal(p.state.playerContract.debriefMinutes, 30);
      assert.equal(p.state.phase, "playing"); assert.equal(f.drivers.a.stopped, null);
      assert.equal((await fs.stat(retained)).size, 100 * 1024 ** 2 + 1);
    } finally { release(); await step; }
  });
test("shared tool bridge preserves bounded image blocks separately from text pages and rejects invalid or oversized binary",
  { timeout: 20000 }, async t => {
    const { serveTools } = require("../officer-acp.cjs"), { ResultStore } = require("../officer-context.cjs");
    const context = new ResultStore(); let blocks = [{ type: "image", mimeType: "image/png", data: "aW1hZ2U=" }];
    const bridge = await serveTools({ screenshot: { description: "Injected image", inputSchema: { type: "object" },
      call: async () => ({ screenshotId: 1 }), binary: async () => blocks } }, new AbortController().signal, 3, context);
    t.after(() => bridge.close());
    const invoke = async () => {
      const body = await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "screenshot", arguments: {} } }),
      }).then(r => r.json());
      return SDK.nativeToolResult(body.result);
    };
    const valid = await invoke(); assert.equal(valid.binaryResultsForLlm[0].data, "aW1hZ2U=");
    assert.equal(context.results.size, 0, "Binary is not retained as paged text or copied into session result snapshots");
    blocks = [{ type: "resource", mimeType: "application/octet-stream", data: "aW1hZ2U=" }];
    assert.match((await invoke()).textResultForLlm, /CAPTAIN_INPUT_LIMIT/);
    blocks = [{ type: "image", mimeType: "image/png", data: Buffer.alloc(8 * 1024 ** 2 + 1).toString("base64") }];
    const large = await invoke(); assert.equal(large.resultType, "failure"); assert.match(large.textResultForLlm, /CAPTAIN_INPUT_LIMIT/);
  });
test("two isolated native Terra sessions deliver actual PNG vision, direct authored records, exact inventory and permission denial",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), a = await f.player("a"), b = await f.player("b");
    f.state.mission = async ({ tools, invoke, sessionId, request }) => {
      assert.match(request.prompt, /deployment-strategy-v2/);
      assert.doesNotMatch(request.prompt, /omitted from your context|not evidence that a screenshot failed/, "Retrospective image guidance is debrief-only.");
      assert.match(tools.find(tool => tool.name === "ui-screenshot").description, /latest screenshot of the current state.*capture a fresh one/);
      const side = sessionId.includes("-a-") ? "a" : "b";
      assert.ok(request.prompt.includes(f.configsBySide[side].playDeadline));
      assert.ok(request.prompt.includes(f.configsBySide[side].debriefDeadline));
      const early = await invoke("click", { x: 10, y: 10 });
      assert.equal(early.resultType, "failure"); assert.match(early.textResultForLlm, /WRITE_OWN_STRATEGY/);
      const shot = await invoke("screenshot");
      assert.equal(shot.resultType, "success"); assert.equal(shot.binaryResultsForLlm.length, 1);
      const binary = shot.binaryResultsForLlm[0];
      assert.deepEqual(Object.keys(binary).sort(), ["data", "mimeType", "type"]);
      assert.equal(binary.type, "image"); assert.equal(binary.mimeType, "image/png");
      const image = Buffer.from(binary.data, "base64");
      assert.equal(image.readUInt32BE(16), 1920); assert.equal(image.readUInt32BE(20), 1080);
      assert.doesNotMatch(shot.textResultForLlm, /screen-.*png|Repositories|file:/);
      const reference = require("@github/copilot-sdk").convertMcpCallToolResult({
        content: [{ type: "text", text: "same" }, { type: "image", data: binary.data, mimeType: binary.mimeType }],
      });
      assert.deepEqual(SDK.nativeToolResult({ content: [
        { type: "text", text: "same" }, { type: "image", data: binary.data, mimeType: binary.mimeType },
      ] }), reference);
      assert.equal((await invoke("strategy", { text: "SYNTHETIC ORIGINAL " + side + " strategy" })).resultType, "success");
      assert.equal((await invoke("fleet_fit", { text: "SYNTHETIC ORIGINAL " + side + " current fleet fit" })).resultType, "success");
      assert.match((await invoke("read")).textResultForLlm, new RegExp("VISIBLE OWN " + side));
      assert.equal((await invoke("pain", { phase: "assembly", task: "SYNTHETIC task",
        step: "SYNTHETIC step", expected: "SYNTHETIC expectation", actual: "SYNTHETIC result",
        screenshotId: 1 })).resultType, "success");
      const spoof = await invoke("click", { x: 10, y: 10 }, { sessionId: "other-private-session" });
      assert.equal(spoof.resultType, "failure"); assert.match(spoof.textResultForLlm, /CAPTAIN_AUTHORITY/);
      assert.equal(f.drivers[side].records[0].contextId, sessionId);
      assert.equal(f.drivers[side].records[0].text, "SYNTHETIC ORIGINAL " + side + " strategy");
      assert.equal((await invoke("end_batch")).resultType, "success");
    };
    await a.step(); await b.step();
    assert.equal(f.state.creates, 2);
    assert.notEqual(a.state.nativeSessionId, b.state.nativeSessionId);
    assert.equal(new Set(f.clients.map(c => c.baseDirectory)).size, 2);
    for (const c of f.clients) {
      assert.equal(c.mode, "empty"); assert.equal(c.useLoggedInUser, false);
      assert.equal(c.env.HOME, c.baseDirectory); assert.deepEqual(c.builtinPluginDirectories, []);
      assert.equal(c.env.COPILOT_ALLOW_ALL, "false");
    }
    for (const c of f.configs) {
      assert.equal(c.model, MODEL); assert.deepEqual(c.allowedModels, [MODEL]);
      assert.equal(c.systemMessage.mode, "replace"); assert.match(c.systemMessage.content, /Fleet Commander/);
      assert.deepEqual(c.availableTools, ["custom:*"]); assert.deepEqual(c.excludedTools, ["builtin:*", "mcp:*"]);
      assert.equal(c.enableConfigDiscovery, false); assert.equal(c.skipCustomInstructions, true);
      assert.equal(c.memory.enabled, false); assert.equal(c.allowTranscriptRecovery, false);
      assert.deepEqual(c.customAgents, []); assert.deepEqual(c.pluginDirectories, []); assert.deepEqual(c.skillDirectories, []);
      for (const kind of ["shell", "read", "write", "url", "mcp", "memory"])
        assert.equal((await c.onPermissionRequest({ kind })).kind, "denied-no-approval-rule-and-could-not-request-from-user");
      assert.deepEqual(c.tools.map(t => t.name).sort(),
        [...GAMEPLAY_TOOLS, "read_context_result"].map(n => "ui-" + n).sort());
    }
    assert.equal(f.sent.length, 2, "No READY/preflight/paid probe turn");
    for (const side of ["a", "b"]) {
      const record = await readJSON(path.join(f.configsBySide[side].dir, "native/session.json"));
      assert.equal(record.results.some(([, value]) => JSON.stringify(value).includes("base64")), false);
    }
  });
test("each native turn is a bounded work batch: public briefing and strategy-before-fit first, then bounded follow-ups without tool expansion",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), p = await f.player("a"), prompts = [];
    f.state.mission = async ({ invoke, request }) => {
      prompts.push(request.prompt);
      if (prompts.length === 1) {
        assert.ok(request.prompt.indexOf("deployment-strategy-v2") < request.prompt.indexOf(PROMPTS.first));
        assert.match((await invoke("click", { x: 10, y: 10 })).textResultForLlm, /WRITE_OWN_STRATEGY/);
        await invoke("strategy", { text: "SYNTHETIC strategy" });
      } else await invoke("screenshot");
      await invoke("end_batch");
    };
    await p.step(); await p.step();
    assert.match(PROMPTS.first, /strategy before choosing\/editing hardware.*fit that exact fleet before Deploy/);
    for (const prompt of [PROMPTS.first, PROMPTS.next, PROMPTS.recovery])
      assert.match(prompt, /one finite UI batch.*final call is reserved for ui-end_batch.*After Deploy or Seal, call ui-end_batch.*reply immediately.*Never wait or poll for the opponent/);
    assert.ok(prompts[1].includes(PROMPTS.next)); assert.ok(!prompts[1].includes(PROMPTS.first));
    assert.equal(f.state.creates, 1); assert.equal(f.sent.length, 2, "No READY/preflight turn");
    for (const c of f.configs) assert.deepEqual(c.tools.map(t => t.name).sort(), [...GAMEPLAY_TOOLS, "read_context_result"].map(n => "ui-" + n).sort());
    assert.equal(p.state.recovery, null);
  });
test("UI default reserves the sixteenth admitted call for explicit harmless completion, including rejected reads and pages",
  { timeout: 20000 }, async t => {
    const f = await fixture(t);
    delete f.configsBySide.a.operationTimeoutMs;
    const p = await f.player("a");
    assert.equal(p.state.identity.limits.maxToolCalls, 16);
    assert.equal(p.state.identity.limits.operationTimeoutMs, 120000);
    f.state.mission = async ({ invoke: rawInvoke, request }) => {
      let budget = {};
      const invoke = async (...args) => {
        const reply = await rawInvoke(...args);
        budget = { ...budget, ...callBudget(reply) };
        return reply;
      };
      assert.match(request.prompt, /16 total admitted calls.*reserved ui-end_batch/);
      const shot = await invoke("screenshot");
      assert.equal(shot.binaryResultsForLlm.length, 1);
      const { remainingToolCalls, remainingNonCompletionCalls, completionTools, wallSecondsElapsed, wallSecondsRemaining } = callBudget(shot);
      assert.deepEqual({ remainingToolCalls, remainingNonCompletionCalls, completionTools }, {
        remainingToolCalls: 15, remainingNonCompletionCalls: 14, completionTools: ["end_batch"],
      });
      assert.ok(Number.isInteger(wallSecondsElapsed) && wallSecondsElapsed >= 0);
      assert.ok(Number.isInteger(wallSecondsRemaining) && wallSecondsRemaining >= 0);
      assert.ok(wallSecondsElapsed + wallSecondsRemaining >= 119 && wallSecondsElapsed + wallSecondsRemaining <= 120,
        "The advisory wall-time footer describes the same finite 120-second operation budget.");
      const rejectedRead = await invoke("read", { hidden: true });
      assert.equal(rejectedRead.resultType, "failure");
      assert.equal(firstJSON(rejectedRead).remainingToolCalls, 14);
      const rejectedPage = await invoke("read_context_result", { resultId: "not-an-owned-result" });
      assert.equal(rejectedPage.resultType, "failure");
      assert.equal(firstJSON(rejectedPage).remainingToolCalls, 13);
      for (let i = 0; i < 12; i++) assert.equal((await invoke("read")).resultType, "success");
      const before = f.drivers.a.actions.length, reserved = { ...budget, ...firstJSON(await invoke("read")) };
      assert.equal(reserved.code, "CAPTAIN_TOOL_BUDGET");
      assert.equal(reserved.remainingToolCalls, 1);
      assert.equal(reserved.remainingNonCompletionCalls, 0);
      assert.deepEqual(reserved.completionTools, ["end_batch"]);
      assert.match(reserved.recovery, /reserved end_batch call/);
      assert.equal(f.drivers.a.actions.length, before, "Reserved-call refusal never executes the read");
      const yielded = await invoke("end_batch");
      assert.deepEqual(firstJSON(yielded), {
        batchStatus: "yielded", gameCommandIssued: false,
        next: "Reply with a one-line status now. The host may resume this same conversation and browser with unfinished drafts unchanged.",
      });
      assert.equal(callBudget(yielded).remainingToolCalls, 0);
      assert.equal(f.drivers.a.actions.length, before, "Yield does not operate or inspect the browser");
      assert.equal(firstJSON(await invoke("click", { x: 10, y: 10 })).code, "CAPTAIN_TOOL_BUDGET");
      assert.equal(f.drivers.a.actions.length, before);
    };
    const result = await p.step();
    assert.equal(result.metadata.toolCalls.length, 16);
    assert.equal(result.metadata.toolCalls[1].status, "error");
    assert.equal(result.metadata.toolCalls[2].status, "error");
    assert.deepEqual((({ name, status }) => ({ name, status }))(result.metadata.toolCalls.at(-1)), { name: "end_batch", status: "ok" });
    assert.equal(p.state.phase, "playing");
    assert.equal(f.drivers.a.records.length, 0, "Yield does not choose strategy, hardware, a mission or a command");
  });
test("explicit early yield fences further UI actions and preserves an unsealed draft for the next same-session batch",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), p = await f.player("a"), driver = f.drivers.a;
    const originalAction = driver.action;
    let draft = "", batches = 0, originalSession;
    driver.action = async input => {
      const result = await originalAction(input);
      if (input.action === "type") draft = input.text;
      return result;
    };
    f.state.mission = async ({ invoke, sessionId }) => {
      batches++;
      originalSession ||= sessionId;
      assert.equal(sessionId, originalSession);
      if (batches === 1) {
        await invoke("strategy", { text: "SYNTHETIC strategy" });
        await invoke("click", { x: 10, y: 10 });
        await invoke("type", { text: "unfinished unsealed vector" });
      } else {
        assert.equal(draft, "unfinished unsealed vector");
        await invoke("screenshot");
        await invoke("type", { text: "player-authored continuation" });
      }
      const before = driver.actions.length;
      assert.equal((await invoke("end_batch")).resultType, "success");
      const afterYield = firstJSON(await invoke("click", { x: 999, y: 999 }));
      assert.equal(afterYield.code, "PLAYER_BATCH_ENDED");
      assert.match(afterYield.recovery, /Reply with a one-line status now/);
      assert.equal(driver.actions.length, before);
    };
    await p.step();
    assert.equal(draft, "unfinished unsealed vector");
    assert.equal(p.state.phase, "playing");
    await assert.rejects(f.bridge.status({ playerFile: f.configsBySide.a.playerFile }), { code: "ENOENT" });
    await p.step();
    assert.equal(draft, "player-authored continuation");
    assert.equal(f.state.creates, 1);
    assert.equal(f.state.resumes, 0);
    assert.equal(f.clients.length, 1);
    assert.equal(driver.actions.filter(a => a.action === "click").length, 1, "No automatic Deploy/Seal or repeated click");
    assert.equal(p.state.recovery, null);
  });
test("a prose finish without required yield fails closed rather than fabricating completion, then reflects offline in the original context",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), p = await f.player("a");
    f.state.mission = async ({ invoke }) => { await invoke("screenshot"); };
    await assert.rejects(p.step(), { code: "PLAYER_BATCH_INCOMPLETE" });
    assert.equal(p.state.invocations, 0, "A prose response alone is not a successful UI work batch");
    assert.equal(p.state.phase, "closing");
    const original = p.state.nativeSessionId;
    const pending = await f.bridge.status({ playerFile: f.configsBySide.a.playerFile });
    assert.equal(pending.debriefStatus, "pending");
    assert.equal(pending.request.evidence.terminalReason, "error");
    assert.equal(pending.request.evidence.errorCode, "PLAYER_BATCH_INCOMPLETE");
    f.state.mission = async ({ tools, invoke, sessionId }) => {
      assert.equal(sessionId, original);
      assert.deepEqual(tools.map(t => t.name).sort(),
        [...DEBRIEF_TOOLS, "read_context_result"].map(n => "ui-" + n).sort());
      const request = firstJSON(await invoke("debrief_request"));
      await invoke("submit_debrief", { reflection: reflection(request) });
    };
    await p.step();
    assert.equal((await f.bridge.status({ playerFile: f.configsBySide.a.playerFile })).debriefStatus, "complete");
    assert.equal(f.state.creates, 1);
    assert.equal(f.state.resumes, 0);
  });
test("explicit Deploy and Seal return through the existing host wait lifecycle without extra native polls or auto-submission",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), p = await f.player("a"), driver = f.drivers.a;
    const originalAction = driver.action;
    let accepted = { boundaryId: "deployment-0", submitted: false }, gameplayBatches = 0;
    let deployed, sealed;
    const waitingDeploy = new Promise(resolve => { deployed = resolve; });
    const waitingSeal = new Promise(resolve => { sealed = resolve; });
    driver.action = async input => {
      const value = await originalAction(input);
      if (input.action === "click") accepted = { ...accepted, submitted: true };
      return value;
    };
    driver.accepted = async () => {
      if (accepted.submitted) (accepted.boundaryId === "deployment-0" ? deployed : sealed)();
      return { ...accepted };
    };
    f.state.mission = async ({ tools, invoke }) => {
      if (tools.some(t => t.name === "ui-end_batch")) {
        gameplayBatches++;
        if (gameplayBatches === 1) {
          await invoke("strategy", { text: "SYNTHETIC strategy" });
          await invoke("fleet_fit", { text: "SYNTHETIC fleet fit" });
        }
        await invoke("click", { x: gameplayBatches * 10, y: 10 });
        await invoke("end_batch");
      } else {
        const request = firstJSON(await invoke("debrief_request"));
        await invoke("submit_debrief", { reflection: reflection(request) });
      }
    };
    const running = p.run();
    await waitingDeploy;
    assert.equal(f.sent.length, 1);
    assert.equal(gameplayBatches, 1);
    accepted = { boundaryId: "planning-1", submitted: false };
    await waitingSeal;
    assert.equal(f.sent.length, 2);
    assert.equal(gameplayBatches, 2);
    driver.complete();
    const proof = await running;
    assert.equal(proof.debriefStatus, "complete");
    assert.equal(f.state.creates, 1);
    assert.equal(f.sent.length, 3, "Only two explicit gameplay batches and the offline reflection");
    assert.deepEqual(driver.actions.filter(a => a.action === "click").map(a => a.x), [10, 20]);
  });
test("real operation timeouts still accumulate three failures even after explicit yield and retain the original pending closeout",
  { timeout: 20000 }, async t => {
    const f = await fixture(t);
    f.configsBySide.a.operationTimeoutMs = 250;
    const p = await f.player("a");
    f.state.mission = async ({ invoke }) => {
      await invoke("end_batch");
      await new Promise(() => {});
    };
    for (let i = 1; i <= 3; i++) {
      await assert.rejects(p.step(), error => {
        assert.equal(error.code, "CAPTAIN_ABORTED");
        assert.equal(error.diagnostic.category, "timeout");
        return true;
      });
      assert.equal(p.state.invocations, 0, "Yield is not a synthetic native response");
      if (i < 3) assert.equal(p.state.recovery.consecutiveFailures, i);
    }
    assert.equal(p.state.phase, "closing");
    assert.equal(f.state.creates, 1);
    assert.equal(f.state.resumes, 2);
    const pending = await f.bridge.status({ playerFile: f.configsBySide.a.playerFile });
    assert.equal(pending.debriefStatus, "pending");
    assert.equal(pending.request.evidence.errorCode, "UI_PROVIDER_FAILED");
  });
test("warm original session swaps to offline-only tools and durable closeout verifies the same-context injected reflection",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), p = await f.player("a"); let stale, staleYield;
    f.state.metadataHistory = true;
    f.state.mission = async ({ tools, invoke }) => {
      stale = tools.find(t => t.name === "ui-click");
      staleYield = tools.find(t => t.name === "ui-end_batch");
      await invoke("strategy", { text: "SYNTHETIC strategy" }); await invoke("screenshot");
      await invoke("end_batch");
    };
    await p.step();
    f.state.mission = async ({ invoke }) => { await invoke("read"); await invoke("end_batch"); };
    await p.step();
    f.drivers.a.complete();
    f.drivers.a.action = async () => { throw new Error("Offline closing must not read or operate the browser"); };
    f.state.mission = async ({ tools, invoke, request: sent }) => {
      assert.deepEqual(tools.map(t => t.name).sort(),
        [...DEBRIEF_TOOLS, "read_context_result"].map(n => "ui-" + n).sort());
      assert.ok(sent.prompt.includes(PROMPTS.closing), sent.prompt);
      assert.match(PROMPTS.closing, /not evidence that a screenshot failed during play.*tool errors and image\/display failures you noticed at the time.*missing or blank image even if the call succeeded.*uncertain retrospective recollection as uncertain/);
      assert.equal((await stale.handler({ x: 10, y: 10 })).resultType, "failure");
      assert.equal((await staleYield.handler({})).resultType, "failure");
      const request = firstJSON(await invoke("debrief_request"));
      assert.equal(request.side, "a"); assert.equal(request.evidence.terminalReason, "complete");
      assert.equal(request.evidence.lastKnown.outcome.reason, "concession");
      assert.equal((await invoke("submit_debrief", { reflection: reflection(request) })).resultType, "success");
    };
    const closing = await p.step();
    assert.ok(closing.metadata.metadataToolNames.includes("ui-click"), "Historical metadata is not the active capability inventory");
    assert.ok(closing.metadata.metadataToolNames.includes("ui-end_batch"));
    assert.deepEqual(closing.metadata.contract.exposedTools,
      [...DEBRIEF_TOOLS, "read_context_result"].map(n => "ui-" + n).sort());
    assert.equal(p.state.phase, "complete"); assert.equal(f.clients.length, 1);
    assert.equal(f.state.creates, 1); assert.equal(f.state.resumes, 0); assert.equal(f.sent.length, 3);
    const proof = await f.bridge.status({ playerFile: f.configsBySide.a.playerFile });
    assert.equal(proof.debriefStatus, "complete"); assert.ok(proof.reflectionHash);
    assert.equal(proof.reflection.author, "same-player-context");
  });
test("cold recovery loads the identical native session; failed load never replaces it",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), first = await f.player("a");
    f.state.mission = async ({ invoke }) => { await invoke("strategy", { text: "SYNTHETIC strategy" }); await invoke("end_batch"); };
    await first.step(); const original = first.state.nativeSessionId; await first.close();
    f.state.mission = async ({ invoke, sessionId }) => {
      assert.equal(sessionId, original); await invoke("debrief_request");
    };
    const second = await f.player("a"); await second.step();
    assert.equal(f.state.creates, 1); assert.equal(f.state.resumes, 1); await second.close();
    f.state.failLoad = true;
    const third = await f.player("a");
    await assert.rejects(third.step(), { code: "CAPTAIN_CONFIGURATION" });
    assert.equal(f.state.creates, 1); assert.equal((await f.bridge.status({ playerFile: f.configsBySide.a.playerFile })).debriefStatus, "pending");
    await third.close(); f.state.failLoad = false;
    await recoverDebrief(f.configsBySide.a);
    const recovered = await f.player("a"); await recovered.step();
    assert.equal(recovered.state.nativeSessionId, original); assert.equal(f.state.creates, 1);
  });
test("transient native failure retains the original gameplay context without replaying an uncertain click",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), p = await f.player("a");
    f.state.mission = async ({ invoke }) => {
      await invoke("strategy", { text: "SYNTHETIC strategy" });
      await invoke("click", { x: 10, y: 10 });
      throw Object.assign(new Error("Injected timeout"), { code: "ETIMEDOUT" });
    };
    await assert.rejects(p.step(), { code: "CAPTAIN_TRANSPORT" });
    const original = p.state.nativeSessionId;
    assert.equal(p.state.phase, "playing"); assert.equal(p.state.recovery.consecutiveFailures, 1);
    await assert.rejects(f.bridge.status({ playerFile: f.configsBySide.a.playerFile }), { code: "ENOENT" });
    f.state.mission = async ({ invoke, request, sessionId }) => {
      assert.equal(sessionId, original);
      assert.match(request.prompt, /Do not repeat an uncertain click/);
      await invoke("screenshot");
      await invoke("end_batch");
    };
    await p.step();
    assert.equal(f.state.creates, 1); assert.equal(f.state.resumes, 1);
    assert.equal(f.drivers.a.actions.filter(a => a.action === "click").length, 1);
    assert.equal(p.state.recovery, null);
  });
test("persistent provider failure stops only gameplay, then retains a visibly pending original-context debrief",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), p = await f.player("a");
    f.state.mission = async () => { throw Object.assign(new Error("Injected network failure"), { code: "ECONNRESET" }); };
    for (let i = 0; i < 3; i++) await assert.rejects(p.step(), { code: "CAPTAIN_TRANSPORT" });
    assert.equal(p.state.phase, "closing"); assert.equal(f.state.creates, 1); assert.equal(f.state.resumes, 2);
    const proof = await f.bridge.status({ playerFile: f.configsBySide.a.playerFile });
    assert.equal(proof.debriefStatus, "pending"); assert.equal(proof.gameplayStopped, true);
    for (let i = 0; i < 3; i++) await assert.rejects(p.step(), { code: "CAPTAIN_TRANSPORT" });
    assert.equal(p.state.phase, "blocked"); assert.equal(f.state.creates, 1);
    assert.equal((await f.bridge.status({ playerFile: f.configsBySide.a.playerFile })).debriefStatus, "pending");
  });
test("cancel aborts native work, drains an in-flight UI callback and releases both ownership locks only afterwards",
  { timeout: 20000 }, async t => {
    const f = await fixture(t), p = await f.player("a"); let entered, release;
    const waiting = new Promise(resolve => { entered = resolve; });
    const hold = new Promise(resolve => { release = resolve; });
    f.drivers.a.hold = async () => { entered(); await hold; };
    f.state.mission = async ({ invoke }) => {
      await invoke("strategy", { text: "SYNTHETIC strategy" });
      await invoke("click", { x: 10, y: 10 });
    };
    const step = p.step(); const failed = assert.rejects(step, { code: "CAPTAIN_ABORTED" });
    await waiting;
    const closing = p.close();
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(lock(f.configsBySide.a.dir), { code: "STORE_LOCKED" });
    await assert.rejects(lock(path.join(f.configsBySide.a.dir, "native")), { code: "STORE_LOCKED" });
    assert.equal(f.state.stops, 0); release(); await failed; await closing;
    assert.ok(f.state.aborts > 0); assert.equal(f.state.stops, 1); assert.equal(f.state.disconnects, 1);
    const unlock = await lock(f.configsBySide.a.dir); await unlock();
    const nativeUnlock = await lock(path.join(f.configsBySide.a.dir, "native")); await nativeUnlock();
    assert.equal((await f.bridge.status({ playerFile: f.configsBySide.a.playerFile })).debriefStatus, "pending");
  });
test("one-match orchestration uses independent lifecycle and durable bridge status for both native players",
  { timeout: 20000 }, async t => {
    const f = await fixture(t);
    f.state.mission = async ({ invoke, sessionId, tools }) => {
      const side = sessionId.includes("-a-") ? "a" : "b";
      if (tools.some(t => t.name === "ui-strategy")) {
        await invoke("strategy", { text: "SYNTHETIC strategy " + side }); f.drivers[side].complete();
      } else {
        const request = firstJSON(await invoke("debrief_request"));
        await invoke("submit_debrief", { reflection: reflection(request) });
      }
    };
    const result = await runUIExperiment({ matchId: id, players: f.configsBySide },
      { players: { a: f.injected("a"), b: f.injected("b") } });
    assert.equal(result.length, 1); assert.equal(result[0].lifecycleComplete, true);
    assert.ok(result[0].players.every(p => p.state.debriefStatus === "complete" && p.state.reflectionHash));
    assert.equal(f.state.creates, 2);
  });
