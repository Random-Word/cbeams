"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), { setTimeout: sleep } = require("node:timers/promises");
const { start } = require("../skirmish-host-process.cjs");
const endpoint = "https://decision1.example.invalid/providers/microsoft/v1/systemone", tenant = "example-tenant";
test("host honors explicit officers opt-in and opt-out and releases startup ownership on failure", async t => {
  const { main } = require("../skirmish-host.cjs"), { lock } = require("../durable-store.cjs");
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "host-officer-start-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const enabled of [false, true]) {
    let closed = false;
    await assert.rejects(main({ dir, logDir: path.join(dir, "logs"), port: 0 }, {
      env: enabled ? { CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION_AUTH_ROOT: dir,
        CBEAMS_DECISION1_ENDPOINT: endpoint } : { CBEAMS_CAPTAINS: "0" },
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
test("ordinary skirmish composes default captains unless disabled", async t => {
  const { main } = require("../skirmish-host.cjs"), officers = require("../skirmish-officers.cjs");
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "host-default-officers-")), logDir = path.join(dir, "logs"), env = {};
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let closed = 0;
  const strategy = { id: "local-luna", async close() { closed++; } };
  const build = t.mock.method(officers, "composeDefaultCaptains", async options => {
    assert.deepEqual(options, { env, logDir });
    return { configuration: { mode: "local" }, captainStrategy: strategy, captainTimeoutMs: 120000 };
  });
  for (const disableDefaultCaptains of [false, true]) {
    await assert.rejects(main({ dir, logDir, port: 0, options: { disableDefaultCaptains } }, {
      env, createGameServer(options) {
        assert.equal(options.captainStrategy, disableDefaultCaptains ? undefined : strategy);
        throw Object.assign(new Error("Fixture startup failure."), { code: "FIXTURE_START" });
      },
    }), { code: "FIXTURE_START" });
  }
  assert.equal(build.mock.callCount(), 1);
  assert.equal(closed, 1);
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
test("Decision1 caches Azure CLI tokens and shares a refresh only within the same signal lifetime", async t => {
  const { compose } = require("../skirmish-officers.cjs");
  let headers, now = 1_800_000_000_000;
  const signal = new AbortController().signal;
  const exec = t.mock.fn(async (command, args, options) => {
    assert.equal(command, "az");
    assert.deepEqual(args, ["account", "get-access-token", "--resource", "https://cognitiveservices.azure.com",
      "--tenant", tenant, "-o", "json"]);
    assert.equal(options.timeout, 30000);
    assert.equal(options.env.AZURE_CONFIG_DIR, path.resolve(".test-work/decision-captain-auth"));
    const expiry = new Date(now + 600000).toISOString();
    switch (exec.mock.callCount()) {
      case 0: return { stdout: JSON.stringify({ accessToken: "first", expires_on: String(now / 1000 + 300), expiresOn: expiry }) };
      case 1: return { stdout: JSON.stringify({ accessToken: "second", expires_on: "invalid", expiresOn: expiry }) };
      default: return { stdout: " stub-token\n" };
    }
  });
  compose({ CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION1_ENDPOINT: endpoint, CBEAMS_DECISION1_AUTH: "az",
    CBEAMS_DECISION1_TENANT: tenant, CBEAMS_DECISION_AUTH_ROOT: ".test-work" }, {
    decision1: options => { headers = options.headers; return {}; },
    requestLimiter: options => { assert.deepEqual(options, { requestsPerMinute: 600 }); return {}; },
    copilotSDK: () => ({}), officers: () => ({}), exec, now: () => now,
  });
  const bearer = token => ({ Authorization: `Bearer ${token}` });
  assert.deepEqual(await headers({ signal }), bearer("first"));
  now += 239999;
  assert.deepEqual(await headers({}), bearer("first"));
  assert.equal(exec.mock.callCount(), 1);
  now++;
  assert.deepEqual(await Promise.all([headers({ signal }), headers({ signal })]), [bearer("second"), bearer("second")]);
  assert.equal(exec.mock.callCount(), 2);
  assert.equal(exec.mock.calls[1].arguments[2].signal, signal);
  now += 539999;
  assert.deepEqual(await headers({ signal }), bearer("second"));
  assert.equal(exec.mock.callCount(), 2);
  now++;
  assert.deepEqual(await Promise.all([headers({ signal }), headers({})]), [bearer("stub-token"), bearer("stub-token")]);
  assert.equal(exec.mock.callCount(), 4);
  now += 299999;
  assert.deepEqual(await headers({ signal }), bearer("stub-token"));
  assert.equal(exec.mock.callCount(), 4);
  now++;
  assert.deepEqual(await headers({ signal }), bearer("stub-token"));
  assert.equal(exec.mock.callCount(), 5);
});
test("Decision1 caches IMDS tokens and refreshes one minute before expiry", async t => {
  const { compose } = require("../skirmish-officers.cjs");
  let headers, now = 1_800_000_000_000;
  const signal = new AbortController().signal;
  const fetch = t.mock.fn(async (url, options) => {
    assert.equal(url, "http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https://cognitiveservices.azure.com/");
    assert.deepEqual(options.headers, { Metadata: "true" });
    assert.ok(options.signal instanceof AbortSignal);
    assert.notEqual(options.signal, signal);
    switch (fetch.mock.callCount()) {
      case 0: return { ok: true, json: async () => ({ access_token: "first", expires_on: String(now / 1000 + 300) }) };
      case 1: return { ok: true, json: async () => ({ access_token: "second" }) };
      default: return { ok: false, status: 503 };
    }
  });
  compose({ CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION1_ENDPOINT: endpoint, CBEAMS_DECISION1_AUTH: "managed-identity" }, {
    decision1: options => { headers = options.headers; return {}; },
    requestLimiter: () => ({}), copilotSDK: () => ({}), officers: () => ({}),
    fetch, now: () => now, exec: () => assert.fail("Managed identity must not invoke az."),
  });
  assert.deepEqual(await headers({ signal }), { Authorization: "Bearer first" });
  now += 239999;
  assert.deepEqual(await headers({ signal }), { Authorization: "Bearer first" });
  assert.equal(fetch.mock.callCount(), 1);
  now++;
  assert.deepEqual(await Promise.all([headers({ signal }), headers({ signal })]),
    [{ Authorization: "Bearer second" }, { Authorization: "Bearer second" }]);
  assert.equal(fetch.mock.callCount(), 2);
  now += 299999;
  assert.deepEqual(await headers({}), { Authorization: "Bearer second" });
  assert.equal(fetch.mock.callCount(), 2);
  now++;
  await assert.rejects(headers({}), { code: "CAPTAIN_AUTHENTICATION", provider: "decision1" });
  assert.equal(fetch.mock.callCount(), 3);
});
test("invalid Decision1 auth rejects opt-in and leaves default captains on JS", async t => {
  const { compose, composeDefaultCaptains } = require("../skirmish-officers.cjs");
  const env = { CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION1_ENDPOINT: endpoint, CBEAMS_DECISION1_AUTH: "other" };
  assert.throws(() => compose(env), { code: "SKIRMISH_OFFICERS_CONFIGURATION", message: /CBEAMS_DECISION1_AUTH/ });
  const installedRuntime = t.mock.fn();
  const result = await composeDefaultCaptains({ env, factories: { installedRuntime } });
  assert.equal(result.configuration, null);
  assert.match(result.reason, /CBEAMS_DECISION1_AUTH/);
  assert.equal(installedRuntime.mock.callCount(), 0);
});
test("Luna uses a nonblank COPILOT_GITHUB_TOKEN before falling back to gh", async t => {
  const { compose } = require("../skirmish-officers.cjs");
  const signal = new AbortController().signal;
  const exec = t.mock.fn(async () => ({ stdout: "gh-token\n" }));
  for (const [token, expected] of [["  env-token\n", "env-token"], [undefined, "gh-token"], [" \t ", "gh-token"]]) {
    let environment;
    compose({ CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION1_ENDPOINT: endpoint, COPILOT_GITHUB_TOKEN: token }, {
      decision1: () => ({}), requestLimiter: () => ({}), officers: () => ({}), exec,
      copilotSDK: options => { environment = options.environment; return {}; },
    });
    const calls = exec.mock.callCount();
    assert.deepEqual(await environment({ signal }), { COPILOT_GITHUB_TOKEN: expected });
    if (expected === "env-token") assert.equal(exec.mock.callCount(), calls);
    else {
      assert.equal(exec.mock.callCount(), calls + 1);
      assert.deepEqual(exec.mock.calls[calls].arguments,
        ["gh", ["auth", "token", "--hostname", "github.com"], { signal, timeout: 30000 }]);
    }
  }
});
test("default officers discover private Decision-1 configuration and keep the standard Azure profile", async t => {
  const { composeDefaultCaptains } = require("../skirmish-officers.cjs");
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const home = await fs.mkdtemp(path.join(root, "decision-home-")), env = { HOME: home };
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const logDir = path.join(home, "logs");
  assert.match((await composeDefaultCaptains({ env, logDir })).reason, /Decision-1 not configured/);
  await fs.mkdir(path.join(home, ".cbeams"), { mode: 0o700 });
  const configPath = path.join(home, ".cbeams", "decision1.json");
  await fs.writeFile(configPath, JSON.stringify({ endpoint, tenant }), { mode: 0o600 });
  let decision, captain;
  const factories = {
    installedRuntime: async () => {},
    decision1: options => { decision = options; return { id: "decision1:fixture", prepare() {}, choose() {} }; },
    copilotSDK: options => { captain = options; return { run: async () => ({}) }; },
    exec: async (command, args, options) => {
      assert.equal(command, "az");
      assert.ok(args.includes(tenant));
      assert.equal(options.env, undefined, "use the user's Azure CLI environment without overriding it");
      return { stdout: "fixture-token" };
    },
    fetch: async () => ({ ok: true, json: async () => ({ access_token: "imds-token" }) }),
    officers: ({ conversation }) => ({ convo: conversation }),
  };
  const composition = await composeDefaultCaptains({ env, logDir, factories });
  assert.equal(composition.configuration.mode, "decision1+luna");
  assert.equal(composition.configuration.persistent, true);
  assert.equal(decision.endpoint, endpoint);
  assert.deepEqual(await decision.headers({}), { Authorization: "Bearer fixture-token" });
  await composition.captainStrategy.convo.run({ receiverId: '["match","a","hull"]' }, {});
  assert.equal(captain.model, "gpt-6-luna");
  assert.match(captain.sessionDirectory, /captains[/\\][a-f0-9]{64}$/);
  await composition.captainStrategy.close();
  await fs.writeFile(configPath, JSON.stringify({ endpoint, tenant, auth: "managed-identity" }));
  assert.ok((await composeDefaultCaptains({ env, logDir, factories })).configuration);
  assert.deepEqual(await decision.headers({}), { Authorization: "Bearer imds-token" });
  assert.ok((await composeDefaultCaptains({ env: { ...env, CBEAMS_DECISION1_AUTH: "az" }, logDir, factories })).configuration);
  assert.deepEqual(await decision.headers({}), { Authorization: "Bearer fixture-token" });
  await fs.writeFile(configPath, JSON.stringify({ endpoint, auth: "other" }));
  const invalid = await composeDefaultCaptains({ env, logDir, factories });
  assert.equal(invalid.configuration, null);
  assert.match(invalid.reason, /CBEAMS_DECISION1_AUTH/);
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
test("host process forwards explicit officer settings and reports the child's actual configuration", async t => {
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
        child.emit("message", { action: "ready", port: 12345, officers: { mode: "decision1+luna" } }) : child.emit("exit", 0, null));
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
  const host = await start({ dir, logDir: path.join(dir, "logs"), disableDefaultCaptains: true });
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
  const host = await start({ dir, logDir: path.join(dir, "logs"), disableDefaultCaptains: true });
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
  const host = await start({ dir, logDir: path.join(dir, "logs"), disableDefaultCaptains: true, launch(...args) {
    child = require("node:child_process").fork(...args);
    return child;
  } });
  t.after(async () => { await host.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const lock = path.join(dir, "host-lock/process.lock");
  assert.equal(JSON.parse(await fs.readFile(lock)).pid, host.pid);
  child.disconnect(); await host.close();
  await assert.rejects(fs.stat(lock), { code: "ENOENT" });
});
