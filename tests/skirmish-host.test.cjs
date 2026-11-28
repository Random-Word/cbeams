"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), { setTimeout: sleep } = require("node:timers/promises");
const { start } = require("../skirmish-host-process.cjs");
const endpoint = "https://decision1.example.invalid/providers/microsoft/v1/systemone", tenant = "example-tenant";
test("host injects only opted-in officers and releases startup ownership and providers on failure", async t => {
  const { main } = require("../skirmish-host.cjs"), { lock } = require("../durable-store.cjs");
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "host-officer-start-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const enabled of [false, true]) {
    let closed = false;
    await assert.rejects(main({ dir, logDir: path.join(dir, "logs"), port: 0 }, {
      env: enabled ? { CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION_AUTH_ROOT: dir,
        CBEAMS_DECISION1_ENDPOINT: endpoint } : {},
      factories: {
        decision1: () => ({ id: "fake-choice" }), copilotSDK: () => ({ id: "fake-captain" }),
        officers({ decision, conversation }) {
          assert.equal(decision.id, "fake-choice"); assert.equal(conversation.id, "fake-captain");
          return { id: "composed", close: async () => { closed = true; } };
        },
      },
      createGameServer(options) {
        assert.equal(options.captainStrategy?.id, enabled ? "composed" : undefined);
        assert.equal(options.captainTimeoutMs, enabled ? 120000 : undefined);
        throw Object.assign(new Error("Fixture startup failure."), { code: "FIXTURE_START" });
      },
    }), { code: "FIXTURE_START" });
    assert.equal(closed, enabled);
    const release = await lock(path.join(dir, "host-lock")); await release();
  }
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, "logs", "officer-provider-metrics-status.json"))).publication, "complete");
});
test("opt-in skirmish officers reuse Decision1/Luna composition with private per-game metrics and no live providers", async t => {
  const { composeOfficers } = require("../skirmish-host.cjs");
  assert.deepEqual(composeOfficers({}, { decision1() { assert.fail("Disabled officers must not instantiate providers."); } }),
    { configuration: null });
  assert.throws(() => composeOfficers({ CBEAMS_OFFICERS: "decision1+luna" }), { code: "SKIRMISH_OFFICERS_CONFIGURATION" });
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const logDir = await fs.mkdtemp(path.join(root, "officer-host-"));
  t.after(() => fs.rm(logDir, { recursive: true, force: true }));
  let choiceOptions, captainOptions, closed = false;
  const config = { CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION_AUTH_ROOT: logDir };
  assert.throws(() => composeOfficers(config), { code: "SKIRMISH_OFFICERS_CONFIGURATION", message: /CBEAMS_DECISION1_ENDPOINT/ });
  const env = { ...config, CBEAMS_DECISION1_ENDPOINT: endpoint, CBEAMS_DECISION1_TENANT: tenant };
  const composed = composeOfficers(env, {
    decision1(options) {
      choiceOptions = options;
      return { id: "fake-decision", version: "1", prepare: ({ states }) => states.next().value,
        async choose(input) {
          assert.equal(input.state.decisionAid, undefined, "Production Decision-1 retains current inputs.");
          return { action: { choice: "quiet" } };
        } };
    },
    copilotSDK(options) {
      captainOptions = options;
      return { id: "fake-luna", version: "1", async run() { assert.fail("No wake was selected."); },
        async close() { closed = true; } };
    },
    exec: async (command, args, options) => {
      assert.ok(options.signal);
      if (command === "az") {
        assert.deepEqual(args.slice(4, 6), ["--tenant", tenant]);
        assert.equal(options.env.AZURE_CONFIG_DIR, path.join(logDir, "decision-captain-auth"));
      } else assert.equal(command, "gh");
      return { stdout: "secret-test-token\n" };
    },
  }, { logDir });
  assert.equal(choiceOptions.model, "Decision-1");
  assert.equal(choiceOptions.endpoint, endpoint);
  assert.equal(captainOptions.model, "gpt-6-luna");
  assert.equal(captainOptions.reasoningEffort, "low");
  assert.equal(composed.configuration.captainInputs, "receiver-decision-aid-v3");
  assert.equal(composed.configuration.decisionInputs, "current-v17");
  assert.match(composed.captainStrategy.version, /^19\//);
  assert.equal(captainOptions.sessionDirectory, undefined);
  assert.equal(captainOptions.maxToolCalls, 14);
  assert.equal(captainOptions.operationTimeoutMs, 120000);
  assert.equal(require("../captain-model.js").createRuntime({
    strategy: composed.captainStrategy, timeoutMs: composed.captainTimeoutMs,
  }).timeoutMs, 120000);
  const signal = AbortSignal.timeout(1000);
  assert.deepEqual(await choiceOptions.headers({ signal }), { Authorization: "Bearer secret-test-token" });
  assert.deepEqual(await captainOptions.environment({ signal }), { COPILOT_GITHUB_TOKEN: "secret-test-token" });
  const own = { id: "a-1", layer: 0, x: 0, y: 0, vx: 0, vy: 0, flight: { mode: "coast" },
    inventory: [{ id: "sensor", type: "sensor", hp: 10 }] };
  const program = require("../captain-orders.js").compile({ orders: "Keep quiet", options: [{
    id: "quiet", label: "Quiet", chooseWhen: "Quiet helps the mission", action: { verb: "sensor", mode: "off" } }] }, own);
  const result = await composed.captainStrategy.decide({ own, standingOrders: program, fleetDirective: { program }, actions: [],
    time: 0, events: [], hpLoss: 0, contacts: [], bodies: [], public: {},
    intelligence: { contacts: [], bearings: [], survey: {}, operations: [], messages: [], friendly: [] } }, {});
  assert.equal(result.orders.systems.sensor.mode, "off");
  await composed.captainStrategy.close(); assert.equal(closed, true);
  const metrics = await fs.readFile(path.join(logDir, "officer-provider-metrics.jsonl"), "utf8");
  if (process.platform !== "win32")
    assert.equal((await fs.stat(path.join(logDir, "officer-provider-metrics.jsonl"))).mode & 0o777, 0o600);
  assert.doesNotMatch(metrics, /secret-test-token|Keep quiet/);
  const row = JSON.parse(metrics.trim());
  assert.equal(row.provider, "fake-decision"); assert.equal(row.shipId, own.id);
  assert.equal(row.inputBytes, null); assert.equal(row.answers.action.choice, "quiet");
  assert.equal(JSON.parse(await fs.readFile(path.join(logDir, "officer-provider-metrics-status.json"))).publication, "complete");
});
test("Decision1 uses the Azure CLI's active tenant when no override is configured", async () => {
  const { compose } = require("../skirmish-officers.cjs");
  let headers, azArgs;
  compose({ CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION_AUTH_ROOT: "unused", CBEAMS_DECISION1_ENDPOINT: endpoint }, {
    decision1: options => { headers = options.headers; return {}; },
    requestLimiter: () => ({}), copilotSDK: () => ({}), officers: () => ({}),
    exec: async (command, args) => { assert.equal(command, "az"); azArgs = args; return { stdout: "stub-token" }; },
  });
  assert.deepEqual(await headers({}), { Authorization: "Bearer stub-token" });
  assert.ok(!azArgs.includes("--tenant"));
});
test("skirmish captain metric rows carry bounded operator timing and the phase of an abort", async () => {
  const rows = [], timing = { version: 1, phase: "model", aborted: { phase: "model", atMs: 60000 }, totalMs: 60001,
    phases: { session: 900, model: 59000 }, modelRounds: 4, toolCalls: 6, tools: {},
    model: Array.from({ length: 40 }, () => ({ ms: 9000, ttftMs: 3000, in: 40000, cached: 31000, out: 900, reasoning: 700, pad: "x".repeat(120) })) };
  let conversation;
  const { compose } = require("../skirmish-officers.cjs");
  compose({ CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION_AUTH_ROOT: "unused", CBEAMS_DECISION1_ENDPOINT: endpoint }, {
    decision1: () => ({ id: "fake-decision", version: "1" }), requestLimiter: () => ({}),
    copilotSDK: () => ({ id: "fake-luna", version: "1", async run() {
      throw Object.assign(new Error("timed out"), { code: "CAPTAIN_ABORTED", providerMetadata: { timing } });
    } }),
    officers: options => { conversation = options.conversation; return {}; },
    metrics: async row => { rows.push(row); },
  });
  await assert.rejects(conversation.run({ receiverId: "b-1" }, {}), { code: "CAPTAIN_ABORTED" });
  const [row] = rows;
  assert.equal(row.code, "CAPTAIN_ABORTED"); assert.equal(row.phase, "model");
  assert.deepEqual(row.reasoningEffort, { requested: "low", effective: null });
  assert.equal(row.timing.modelRounds, 4); assert.equal(row.timing.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(row)) < 8192);
});
test("active officer status publishes requested/effective effort and bounded capacity failures", async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "officer-effort-status-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const write = require("../skirmish-officers.cjs").metricWriter(dir);
  const effort = { requested: "low", effective: "low" };
  await write({ provider: "captain", reasoningEffort: effort });
  const read = async () => JSON.parse(await fs.readFile(path.join(dir, "officer-provider-metrics-status.json")));
  assert.equal((await read()).publication, "recording");
  assert.deepEqual((await read()).reasoningEffort, effort);
  await write({ oversized: "x".repeat(8192) });
  assert.equal((await read()).publication, "capacity-reached");
  await write.close();
  assert.equal((await read()).omitted, 1);
});
test("host process forwards only the explicit officer opt-in environment", async t => {
  const original = process.env.CBEAMS_DECISION1_ENDPOINT;
  process.env.CBEAMS_DECISION1_ENDPOINT = endpoint;
  t.after(() => {
    if (original === undefined) delete process.env.CBEAMS_DECISION1_ENDPOINT;
    else process.env.CBEAMS_DECISION1_ENDPOINT = original;
  });
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "host-officers-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const host = await start({ dir, officers: "decision1+luna", decisionAuthRoot: dir,
    launch(_module, _args, options) {
      assert.equal(options.env.CBEAMS_OFFICERS, "decision1+luna");
      assert.equal(options.env.CBEAMS_DECISION_AUTH_ROOT, dir);
      assert.equal(options.env.CBEAMS_DECISION1_ENDPOINT, endpoint);
      const child = new (require("node:events").EventEmitter)();
      child.connected = true; child.pid = 999999;
      child.send = message => queueMicrotask(() => message.action === "start" ?
        child.emit("message", { action: "ready", port: 12345 }) : child.emit("exit", 0, null));
      return child;
    } });
  assert.equal(host.officers.mode, "decision1+luna");
  await host.close();
});
for (const heapMB of [undefined, 8192]) test(`host child receives an explicit heap limit (${heapMB ?? "default"})`, async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "host-heap-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const host = await start({ dir, heapMB, launch(_module, _args, options) {
    assert.deepEqual(options.execArgv, [`--max-old-space-size=${heapMB ?? 12288}`]);
    const child = new (require("node:events").EventEmitter)();
    child.connected = true; child.pid = 999999;
    child.send = message => queueMicrotask(() => message.action === "start" ?
      child.emit("message", { action: "ready", port: 12345 }) : child.emit("exit", 0, null));
    return child;
  } });
  await host.close(); assert.equal(host.failure(), null);
});
for (const fatal of [true, false]) test(`skirmish physics has a supervised child heap (fatal: ${fatal})`, async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "skirmish-host-"));
  const host = await start({ dir, logDir: path.join(dir, "logs") });
  t.after(async () => { await host.close(); await fs.rm(dir, { recursive: true, force: true }); });
  assert.notEqual(host.pid, process.pid);
  assert.equal((await fetch(host.url + "/system.html")).status, 200);
  if (fatal) {
    process.kill(host.pid, "SIGKILL");
    const deadline = Date.now() + 10000;
    while (!host.failure() && Date.now() < deadline) await sleep(20);
    assert.equal(host.failure()?.code, "SKIRMISH_HOST_EXIT");
    assert.equal(host.failure().signal, "SIGKILL");
    await host.close();
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, "host-failure.json"))).signal, "SIGKILL");
  } else {
    await host.close();
    assert.equal(host.failure(), null);
  }
});
test("fatal exit during a requested host drain cannot masquerade as healthy closure", async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "skirmish-close-"));
  const host = await start({ dir, logDir: path.join(dir, "logs") });
  t.after(async () => { await host.close(); await fs.rm(dir, { recursive: true, force: true }); });
  process.kill(host.pid, "SIGSTOP");
  const closing = host.close();
  process.kill(host.pid, "SIGKILL"); await closing;
  assert.equal(host.failure()?.signal, "SIGKILL");
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, "host-failure.json"))).signal, "SIGKILL");
});
test("host retains IPC-disconnect shutdown and releases its independent ownership lock", async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "host-disconnect-"));
  let child;
  const host = await start({ dir, logDir: path.join(dir, "logs"), launch(...args) {
    child = require("node:child_process").fork(...args);
    return child;
  } });
  t.after(async () => { await host.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const lock = path.join(dir, "host-lock/process.lock");
  assert.equal(JSON.parse(await fs.readFile(lock)).pid, host.pid);
  child.disconnect(); await host.close();
  await assert.rejects(fs.stat(lock), { code: "ENOENT" });
});
