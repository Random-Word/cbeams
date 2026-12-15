"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const Runner = require("../skirmish-run.cjs"), Match = require("../system-acp-match.cjs");
const { atomicJSON, readJSON } = require("../durable-store.cjs");
async function interruptedRun(t) {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "resume-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const matchId = crypto.randomUUID(), controllerDir = path.join(dir, "controllers"), url = "http://127.0.0.1:12345";
  const players = {};
  for (const side of ["a", "b"]) {
    players[side] = path.join(dir, `${side}-credential.json`);
    await atomicJSON(players[side], { matchId, side, url, token: `secret-${side}` });
  }
  await Match.initialize({ dir: controllerDir, players, models: { a: "fixture-a", b: "fixture-b" },
    provider: "sdk", campaign: true, notebooks: { a: "prior A", b: "prior B" } });
  const configuration = await readJSON(path.join(controllerDir, "manifest.json"));
  const manifest = { version: 1, matchId, controllerDir, url, logDir: path.join(dir, "logs"),
    phase: "running", startedAt: Date.now() - 10000, hostPid: 999999, runnerPid: 999999,
    heapMB: 8192, campaign: true, debriefMinutes: 7,
    playDeadline: configuration.playDeadline, debriefDeadline: configuration.debriefDeadline };
  await atomicJSON(path.join(dir, "run.json"), manifest);
  return { dir, manifest };
}
function fakeRuntime(overrides = {}) {
  return { startHost: async () => ({ url: "http://127.0.0.1:12345", pid: 999999, failure: () => null, close: async () => {} }),
    match: { status: Match.status, async supervise(controllerDir) {
      await atomicJSON(path.join(controllerDir, "supervisor.json"), { phase: "complete", players: {} });
      return Match.status(controllerDir);
    } }, summarize: async () => {}, ...overrides };
}
test("pattern skirmish authors before match creation and provisions only own read credentials", async t => {
  await fs.mkdir(path.resolve(".test-work"), { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.resolve(".test-work", "pattern-runner-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const models = { a: "fixture-a", b: "fixture-b" }, matchId = crypto.randomUUID(), sent = [];
  const { author, hostProfiles } = require("../skirmish-patterns.cjs");
  const F = require("./fixtures/pattern-sortie.cjs");
  const reasoningEfforts = { a: "high", b: "xhigh" };
  const result = await Runner.run({ dir, models, reasoningEfforts, patternWorkshop: true,
    briefings: { a: "A mission ".repeat(49).trim(), b: "B mission ".repeat(49).trim() } }, fakeRuntime({
    authorPatterns: options => author({ ...options, createProvider({ model, sessionDirectory }) {
      sent.push(model);
      return { async run({ publicBriefing, tools }) {
        assert.match(publicBriefing, model === models.a ? /defender/ : /attacker/);
        assert.equal(path.basename(sessionDirectory), model === models.a ? "author-a" : "author-b");
        assert.deepEqual(Object.keys(tools), ["list_patterns", "inspect_pattern", "save_pattern"]);
        assert.equal((await tools.list_patterns.call({})).count, 0);
        await tools.save_pattern.call({ expectedRevision: 0, bundle: { ...F.linkedBundle(), title: model } });
        return { text: `${model} plan ${"notes ".repeat(170)}` };
      }, async close() {} };
    } }),
    async startHost(options) {
      assert.equal(options.patternWorkshop, true);
      assert.deepEqual(sent, [models.a, models.b]);
      return { url: "http://127.0.0.1:12345", pid: 999999, failure: () => null, close: async () => {} };
    },
    async request(url, options) {
      if (!options?.body) return new Response('window.CBEAMS_BUILD={"token":"local"};');
      assert.equal(JSON.parse(options.body).patternSorties, true);
      return Response.json({ matchId, players: { a: { side: "a", token: "secret-a" }, b: { side: "b", token: "secret-b" } } });
    },
    match: { initialize: Match.initialize, status: Match.status, async supervise(controllerDir) {
      const { profiles } = await hostProfiles(dir);
      for (const [i, side] of ["a", "b"].entries()) {
        const credential = await readJSON(path.join(controllerDir, side, "player.json"));
        assert.equal(credential.patternReadCapability, profiles[i].readCapability);
        assert.notEqual(credential.patternReadCapability, profiles[1 - i].readCapability);
        assert.equal(credential.workshopCapability, undefined);
        const state = await readJSON(path.join(controllerDir, side, "state.json"));
        assert.equal(state.reasoningEffort, reasoningEfforts[side]);
        assert.match(state.briefing, new RegExp(`${models[side]} plan`));
        assert.doesNotMatch(state.briefing, new RegExp(`${models[i ? "a" : "b"]} plan`));
        assert.ok(state.briefing.includes(`${side.toUpperCase()} mission`));
        assert.ok(state.briefing.length <= 4000);
      }
      return { phase: "complete", players: {} };
    } },
  }));
  assert.equal(result.patternWorkshop, true);
  assert.deepEqual(result.reasoningEfforts, reasoningEfforts);
});
for (const scenario of ["skirmish", "relic-run"]) for (const requireCaptainOrders of [false, true])
  test(`runner creates ${scenario} with private per-side campaign context (captain gate: ${requireCaptainOrders})`, async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "runner-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const matchId = crypto.randomUUID(); let closed = false, post;
  const relicSeed = scenario === "relic-run" && requireCaptainOrders ? 0 : undefined;
  const result = await Runner.run({ dir, scenario, relicSeed, notebooks: { a: "A lessons", b: "B lessons" },
    campaign: true, briefings: { a: "A mission", b: "B mission" }, heapMB: 9000, requireCaptainOrders }, {
    async startHost(options) {
      assert.equal(options.heapMB, 9000);
      assert.equal(options.requireCaptainOrders, requireCaptainOrders ? true : undefined);
      return { url: "http://127.0.0.1:12345", pid: 999999, failure: () => null, close: async () => { closed = true; } };
    },
    async request(url, options) {
      if (!options?.body) return new Response('window.CBEAMS_BUILD={"token":"local"};');
      post = JSON.parse(options.body);
      assert.ok(url.endsWith("/api/system/matches"));
      return Response.json({ matchId, buildId: "fixture", logPath: path.join(dir, "logs", "archive.json"),
        players: { a: { side: "a", token: "secret-a" }, b: { side: "b", token: "secret-b" } } });
    },
    match: { initialize: Match.initialize, status: Match.status, async supervise(controllerDir, options) {
      assert.equal((await readJSON(path.join(controllerDir, "manifest.json"))).requireCaptainOrders, requireCaptainOrders ? true : undefined);
      assert.equal(typeof options.readCaptainGate, requireCaptainOrders ? "function" : "undefined");
      await atomicJSON(path.join(controllerDir, "supervisor.json"), { phase: "complete", players: {} });
      return Match.status(controllerDir);
    } },
    async summarize() {},
  });
  assert.ok(closed); assert.equal(result.phase, "closeout-pending");
  assert.deepEqual(post.controllers, { a: "external", b: "external" });
  assert.equal(post.budget, 125); assert.equal(post.seed, 1573);
  assert.equal(post.relicSeed, relicSeed);
  assert.equal((await readJSON(path.join(dir, "run.json"))).relicSeed, relicSeed);
  for (const side of ["a", "b"]) {
    const state = await readJSON(path.join(dir, "controllers", side, "state.json"));
    assert.equal(state.campaign, true); assert.equal(state.notebook, `${side.toUpperCase()} lessons`);
    assert.ok(state.briefing.includes(`${side.toUpperCase()} mission`));
    assert.doesNotMatch(state.briefing, /captain_orders_missing|captain-orders review|must issue/);
    const constraint = require("../skirmish-captain-gate.cjs").playerConstraint;
    assert.equal(state.briefing.includes(constraint), requireCaptainOrders);
    if (scenario === "relic-run") assert.equal(state.briefing,
      [`${side.toUpperCase()} mission`, ...(requireCaptainOrders ? [constraint] : [])].join("\n"));
  }
  if (scenario === "relic-run") {
    assert.equal(Object.hasOwn(post, "scenario"), false);
    assert.equal(Object.hasOwn(post, "defenderSide"), false);
    assert.equal(Object.hasOwn(post, "excavationDone"), false);
    assert.equal(post.decisionCadence, "fixed-planning"); assert.equal(post.timeLimit, 86400);
  } else {
    assert.equal(post.scenario, require("../skirmish-scenario.js").ID);
    assert.equal(post.decisionCadence, "standard"); assert.equal(post.timeLimit, 1350);
  }
  assert.equal((await readJSON(path.join(dir, "status.json"))).matchId, matchId);
  assert.equal((await readJSON(path.join(dir, "run.json"))).heapMB, 9000);
  assert.equal(result.requireCaptainOrders, requireCaptainOrders ? true : undefined);
  assert.equal(result.captainOrdersRequirementDisclosed, requireCaptainOrders ? true : undefined);
  assert.equal((await readJSON(path.join(dir, "run.json"))).captainOrdersRequirementDisclosed, requireCaptainOrders ? true : undefined);
});
test("reject invalid or inapplicable placement seeds before opening the host", async () => {
  const dir = path.resolve(".test-work", crypto.randomUUID());
  for (const [scenario, relicSeed] of [["skirmish", 0], ["relic-run", -1], ["relic-run", 2 ** 32], ["relic-run", 1.5]])
    await assert.rejects(Runner.run({ dir, scenario, relicSeed }, fakeRuntime()), /unsigned 32-bit relic seed/);
  await assert.rejects(fs.stat(dir), { code: "ENOENT" });
});
test("variation sampler separates close opposing arrivals from compact and dispersed maps", () => {
  const { select, sample } = require("../tools/match-variations.cjs");
  const map = (seed, nearestKm, farthestKm, angle, gap, secondSiteGapSeconds = 0) => ({
    run: { seed }, nearestKm, farthestKm, sites: [{ angle, seconds: [1200, 1200 + gap] }], secondSiteGapSeconds });
  const pool = [map(1, 20, 90, 120, 30), map(2, 30, 70, 0, 0), map(3, 80, 160, 180, 700),
    map(4, 10, 50, 180, 0, 601), map(5, 15, 75, 175, 350)];
  assert.deepEqual(select(pool).map(m => m.run.seed), [1, 2, 3]);
  assert.throws(() => select(pool.slice(1, 4)), /No distinct crossing/);
  assert.throws(() => sample(0xffffffff, 3), /firstSeed/);
});
test("variation run pairs regenerate their public sites and reference comparisons", () => {
  const { measure } = require("../tools/match-variations.cjs");
  const S = require("../system-model.js");
  const { run, sites, nearestKm, farthestKm } = measure(1573, 0);
  const { seed, relicSeed } = run;
  const deployment = S.observe(S.create(seed, relicSeed, { deploymentBudgetPolicy: "exact-v1" }), "b");
  assert.deepEqual(sites.map(s => s.bodyId), deployment.publicRelicSites.map(s => s.bodyId));
  assert.ok(nearestKm > 0 && nearestKm < farthestKm);
  assert.ok(sites.every(s => s.seconds.every(t => t > 0) && s.exits.every(id =>
    deployment.gateways.some(g => g.layer === 0 && g.id === id))));
});
test("resume rehosts original settings, retains sessions/deadlines/evidence and reclaims dead locks", async t => {
  const { dir, manifest } = await interruptedRun(t);
  const before = await fs.readFile(path.join(manifest.controllerDir, "a", "state.json"));
  const failure = { at: manifest.startedAt, code: "OLD_ATTEMPT" };
  await atomicJSON(path.join(dir, "failure.json"), failure);
  await fs.mkdir(path.join(dir, "runner-lock"), { mode: 0o700 });
  await atomicJSON(path.join(dir, "runner-lock", "process.lock"), { pid: 999999, id: "dead" });
  await fs.mkdir(path.join(manifest.controllerDir, "a", "runner-lock"), { mode: 0o700 });
  await atomicJSON(path.join(manifest.controllerDir, "a", "runner-lock", "process.lock"), { pid: 999999, id: "dead-controller" });
  const result = await Runner.resume({ dir }, fakeRuntime({ startHost: async options => {
    assert.deepEqual(options, { dir, logDir: manifest.logDir, port: 12345, heapMB: 8192,
      officers: null, decisionAuthRoot: null });
    return fakeRuntime().startHost();
  } }));
  assert.equal(result.phase, "closeout-pending"); assert.ok(result.endedAt);
  assert.equal(result.matchId, manifest.matchId);
  assert.equal(result.playDeadline, manifest.playDeadline); assert.equal(result.debriefDeadline, manifest.debriefDeadline);
  assert.equal(result.recoveries.length, 1); assert.ok(result.recoveries[0].reason);
  assert.equal(result.runnerPid, null); assert.equal(result.hostPid, null);
  assert.deepEqual(await fs.readFile(path.join(manifest.controllerDir, "a", "state.json")), before);
  assert.deepEqual(await readJSON(path.join(dir, "failure.json")), failure);
  assert.equal((await Runner.watch(dir)).type, "ended", "Failures from older attempts do not terminate a recovered watch.");
});
test("runner resume durably enables the captain gate on the original host and supervisor without changing live prompts", async t => {
  const { dir, manifest } = await interruptedRun(t);
  const original = await fs.readFile(path.join(manifest.controllerDir, "a/state.json"));
  await atomicJSON(path.join(manifest.controllerDir, "supervisor.json"), { phase: "running", players: {},
    captainOrdersStop: { reason: "captain_orders_missing", failingSides: ["a", "b"], stage: "debriefing" } });
  const result = await Runner.resume({ dir, requireCaptainOrders: true }, fakeRuntime({
    async startHost(options) {
      assert.equal(options.requireCaptainOrders, true);
      return fakeRuntime().startHost();
    },
    match: { status: Match.status, async supervise(controllerDir, options) {
      assert.equal((await readJSON(path.join(controllerDir, "manifest.json"))).requireCaptainOrders, true);
      assert.equal(await options.readCaptainGate(), null);
      const early = await readJSON(path.join(dir, "status.json"));
      assert.equal(early.phase, "captain-orders-gated"); assert.equal(early.status, "unfinished");
      assert.equal(early.terminalReason, "captain_orders_missing"); assert.equal(early.terminal, true);
      await atomicJSON(path.join(dir, "captain-gate.json"), { matchId: manifest.matchId,
        phase: "failed", reason: "captain_orders_missing", failingSides: ["a", "b"] });
      await atomicJSON(path.join(controllerDir, "supervisor.json"), { phase: "captain-orders-gated", players: {},
        captainOrdersStop: { reason: "captain_orders_missing", failingSides: ["a", "b"], stage: "finished" } });
      return Match.status(controllerDir);
    } },
  }));
  assert.equal(result.requireCaptainOrders, true); assert.equal(result.phase, "captain-orders-gated");
  assert.equal(result.status, "unfinished"); assert.equal(result.terminalReason, "captain_orders_missing");
  assert.deepEqual(result.closeouts, { a: "not_started", b: "not_started" });
  assert.deepEqual(await fs.readFile(path.join(manifest.controllerDir, "a/state.json")), original);
  const status = await readJSON(path.join(dir, "status.json"));
  assert.equal(status.terminal, true); assert.equal(status.captainOrdersGate.phase, "failed");
  assert.deepEqual(status.captainOrdersStop.failingSides, ["a", "b"]);
  // Enabling the gate on resume never rewrites live briefings, so it is labelled undisclosed.
  assert.equal(result.captainOrdersRequirementDisclosed, false); assert.equal(status.captainOrdersRequirementDisclosed, false);
});
test("resume refuses ended runs and every live owner without starting or signalling anything", async t => {
  const { dir, manifest } = await interruptedRun(t);
  const runtime = fakeRuntime({ startHost: async () => assert.fail("Cannot start an owned/ended run.") });
  for (const endedAt of [Date.now(), 0, null]) {
    await atomicJSON(path.join(dir, "run.json"), { ...manifest, endedAt });
    await assert.rejects(Runner.resume({ dir }, runtime), /endedAt/);
  }
  for (const field of ["runnerPid", "hostPid"]) {
    await atomicJSON(path.join(dir, "run.json"), { ...manifest, [field]: process.pid });
    await assert.rejects(Runner.resume({ dir }, runtime), new RegExp(`${field === "hostPid" ? "host" : "runner"} PID ${process.pid}`));
  }
  await atomicJSON(path.join(dir, "run.json"), manifest);
  for (const location of ["runner-lock", "host-lock", "controllers/supervisor-lock",
    "controllers/a/runner-lock", "controllers/b/sdk"]) {
    const lockDir = path.join(dir, location);
    await fs.mkdir(lockDir, { recursive: true, mode: 0o700 });
    await atomicJSON(path.join(lockDir, "process.lock"), { pid: process.pid, id: "live" });
    await assert.rejects(Runner.resume({ dir }, runtime), new RegExp(`PID ${process.pid}`));
    await fs.unlink(path.join(lockDir, "process.lock"));
  }
  await atomicJSON(path.join(manifest.controllerDir, "supervisor.json"), { players: { a: { pid: process.pid } } });
  await assert.rejects(Runner.resume({ dir }, runtime), new RegExp(`controller a PID ${process.pid}`));
  assert.deepEqual(await readJSON(path.join(dir, "run.json")), manifest);
});
test("resume reports an occupied original port without stopping its owner or appending a recovery", async t => {
  const { dir, manifest } = await interruptedRun(t);
  const server = require("node:net").createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  manifest.url = `http://127.0.0.1:${server.address().port}`;
  await atomicJSON(path.join(dir, "run.json"), manifest);
  await assert.rejects(Runner.resume({ dir }), error => error.code === "EADDRINUSE" && /Original port .* occupied/.test(error.message));
  assert.ok(server.listening);
  assert.deepEqual(await readJSON(path.join(dir, "run.json")), manifest);
  assert.equal(await readJSON(path.join(dir, "host-lock", "process.lock"), true), null);
});
test("real rehost lazily reloads the same persisted match using unchanged private credentials", async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "resume-http-")), stop = new AbortController();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  async function observe() {
    const credential = await readJSON(path.join(dir, "a-credential.json"));
    // A rehosted server loads the archive off-thread; this read-only GET retries MATCH_LOADING.
    for (const deadline = Date.now() + 20000; ;) {
      const response = await fetch(`${credential.url}/api/system/matches/${credential.matchId}`,
        { headers: { Authorization: `Bearer ${credential.token}` }, signal: AbortSignal.timeout(10000) });
      const own = await response.json();
      if (response.status === 503 && own.code === "MATCH_LOADING" && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20)); continue;
      }
      assert.ok(response.ok, JSON.stringify(own));
      return own;
    }
  }
  let original;
  const runtime = { summarize: async () => {}, match: { initialize: Match.initialize, status: Match.status,
    async supervise(controllerDir) {
      original = await observe();
      stop.abort("SIGTERM");
      return Match.status(controllerDir);
    } } };
  const interrupted = await Runner.run({ dir, budget: 25, signal: stop.signal }, runtime);
  assert.equal(interrupted.phase, "interrupted"); assert.equal(interrupted.endedAt, undefined);
  const credentialBytes = await fs.readFile(path.join(dir, "a-credential.json"));
  const stateBytes = await fs.readFile(path.join(interrupted.controllerDir, "a/state.json"));
  const resumed = await Runner.resume({ dir }, { summarize: async () => {}, match: { status: Match.status,
    async supervise(controllerDir) {
      const restored = await observe();
      assert.equal(restored.matchId, original.matchId);
      assert.equal(restored.phase, original.phase); assert.equal(restored.turn, original.turn); assert.equal(restored.time, original.time);
      assert.deepEqual(restored.plan, original.plan);
      await atomicJSON(path.join(controllerDir, "supervisor.json"), { phase: "complete", players: {} });
      return Match.status(controllerDir);
    } } });
  assert.equal(resumed.url, interrupted.url); assert.equal(resumed.matchId, interrupted.matchId);
  assert.equal(resumed.phase, "closeout-pending");
  assert.deepEqual(await fs.readFile(path.join(dir, "a-credential.json")), credentialBytes);
  assert.deepEqual(await fs.readFile(path.join(resumed.controllerDir, "a/state.json")), stateBytes);
});
test("recovered blocked players only prepare authentic pending closeouts", async t => {
  const { dir, manifest } = await interruptedRun(t);
  const result = await Runner.resume({ dir }, fakeRuntime({ match: { status: Match.status, async supervise(controllerDir) {
    await atomicJSON(path.join(controllerDir, "supervisor.json"), { phase: "blocked", players: {} });
    return Match.status(controllerDir);
  } } }));
  assert.equal(result.phase, "blocked"); assert.deepEqual(result.closeouts, { a: "pending", b: "pending" });
  for (const side of ["a", "b"]) {
    const out = path.join(manifest.controllerDir, side, "debrief.json");
    assert.equal((await readJSON(out)).debriefStatus, "pending");
    assert.equal(await readJSON(out + ".complete.json", true), null);
  }
});
test("blocked runner closeout carries each current private briefing without replacing published requests", async t => {
  const Player = require("../system-acp-player.cjs"), Debrief = require("../system-player-run.cjs");
  for (const published of [false, true]) {
    const { dir, manifest } = await interruptedRun(t);
    const questions = { a: "Rate own missile tactics A.", b: "Rate own missile tactics B." };
    const controller = side => path.join(manifest.controllerDir, side);
    for (const side of ["a", "b"]) {
      const stateFile = path.join(controller(side), "state.json"), state = await readJSON(stateFile);
      await atomicJSON(stateFile, { ...state, debriefBriefing: questions[side],
        ...(side === "a" ? { lastError: { code: "PLAYER_FAILURE" } } : {}) });
      await fs.mkdir(path.join(controller(side), "sdk"), { mode: 0o700 });
      await atomicJSON(path.join(controller(side), "sdk/session.json"), { sessionId: `original-${side}` });
      let liveInput;
      const liveMethods = [];
      const live = Player.playerRuntime(controller(side), {
        request: async (_url, options) => {
          liveMethods.push(options.method);
          return Response.json({ matchId: manifest.matchId, side, buildId: "fixture", phase: "planning", turn: 0, time: 0,
            own: [{ id: `${side}-1`, alive: true, x: 0, y: 0, vx: 1, vy: 0, layer: 2,
              flight: { mode: "coast" }, systems: {}, inventory: [{ id: `${side}-drive`, type: "drive", hp: 10 }] }],
            contacts: [], bodies: [], relic: {}, rules: {}, submitted: false });
        },
        provider: { async run({ prompt, publicBriefing, tools }) {
          liveInput = { prompt, publicBriefing, debriefTool: !!tools.debrief_request };
          return {};
        } },
      });
      try { await live.step(); } finally { await live.close(); }
      assert.ok(liveInput);
      assert.doesNotMatch(JSON.stringify(liveInput), /Rate own missile tactics/);
      assert.equal(liveInput.debriefTool, false);
      assert.ok(liveMethods.length > 0 && liveMethods.every(method => method === "GET"));
      const afterLive = await readJSON(stateFile);
      await atomicJSON(stateFile, { ...afterLive, lastError: side === "a" ? { code: "PLAYER_FAILURE" } : null });
    }
    let existing;
    if (published) {
      await Debrief.prepare({ playerFile: path.join(controller("b"), "player.json"),
        out: path.join(controller("b"), "debrief.json"), campaign: true,
        terminalReason: "opponent_stopped", debriefBriefing: "Prior published question." });
      existing = await fs.readFile(path.join(controller("b"), "debrief.json"));
    }
    let calls = 0;
    const result = await Runner.resume({ dir }, fakeRuntime({ match: { status: Match.status, async supervise(controllerDir) {
      calls++;
      if (calls === 1) {
        for (const side of ["a", "b"]) {
          const state = await readJSON(path.join(controller(side), "state.json"));
          assert.doesNotMatch(state.briefing, /Rate own missile tactics/);
        }
      }
      await atomicJSON(path.join(controllerDir, "supervisor.json"), { phase: "blocked", players: {} });
      return Match.status(controllerDir);
    } } }));
    assert.equal(calls, 2);
    assert.equal(result.phase, "blocked");
    for (const side of ["a", "b"]) {
      const out = path.join(controller(side), "debrief.json"), document = await readJSON(out);
      const expected = published && side === "b" ? "Prior published question." : questions[side];
      assert.equal(document.debriefStatus, "pending");
      assert.equal(document.closeout.debriefBriefing, expected);
      assert.equal(document.request.debriefBriefing, expected);
      assert.equal(document.closeout.terminalReason, side === "a" ? "error" : "opponent_stopped");
      if (side === "a") assert.equal(document.closeout.errorCode, "PLAYER_FAILURE");
      assert.ok(!JSON.stringify(document).includes(questions[side === "a" ? "b" : "a"]));
      assert.equal(await readJSON(out + ".complete.json", true), null);
      if (published && side === "b") assert.deepEqual(await fs.readFile(out), existing);
      let closingInput, debriefRequest, networkCalls = 0;
      const runtime = Player.playerRuntime(controller(side), { request: () => { networkCalls++; throw Error("Unexpected network call"); },
        provider: { async run({ prompt, publicBriefing, tools }) {
          closingInput = { prompt, publicBriefing, ordersTool: !!tools.orders };
          debriefRequest = await tools.debrief_request.call({});
          return {};
        } } });
      try { await runtime.step(); } finally { await runtime.close(); }
      assert.ok(closingInput);
      assert.equal(closingInput.publicBriefing, "");
      assert.ok(closingInput.prompt.includes(expected));
      assert.ok(!closingInput.prompt.includes(questions[side === "a" ? "b" : "a"]));
      assert.equal(closingInput.ordersTool, false);
      assert.equal(debriefRequest?.debriefBriefing, expected);
      assert.equal(networkCalls, 0);
      if (published && side === "b") assert.deepEqual(await fs.readFile(out), existing);
    }
  }
});
test("startup interruption publishes while the host is still starting and issues no new match mutation", async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "interrupt-startup-")), stop = new AbortController();
  let releaseHost, starting, closed = false;
  const started = new Promise(resolve => { starting = resolve; });
  const pendingHost = new Promise(resolve => { releaseHost = resolve; });
  const running = Runner.run({ dir, signal: stop.signal }, {
    startHost: async () => { starting(); return pendingHost; },
    request: async () => assert.fail("Interrupted startup must not create a match."),
    summarize: async () => {},
  });
  t.after(async () => { releaseHost({ close: async () => {}, failure: () => null }); await running; await fs.rm(dir, { recursive: true, force: true }); });
  await started; stop.abort("SIGTERM");
  let status;
  const deadline = Date.now() + 5000;
  do {
    status = await readJSON(path.join(dir, "status.json"), true);
    if (status?.phase !== "interrupted") await new Promise(resolve => setTimeout(resolve, 10));
  } while (status?.phase !== "interrupted" && Date.now() < deadline);
  assert.equal(status?.phase, "interrupted"); assert.equal(status.interruption.reason, "SIGTERM");
  assert.equal((await readJSON(path.join(dir, "run.json"))).endedAt, undefined);
  releaseHost({ url: "http://127.0.0.1:12345", pid: 999999, failure: () => null, close: async () => { closed = true; } });
  assert.equal((await running).phase, "interrupted"); assert.ok(closed);
  await assert.rejects(Runner.resume({ dir }), /initialization did not finish/);
});
for (const signalName of ["SIGTERM", "SIGINT"]) test(`${signalName} publishes interrupted before supervisor drain, with no endedAt or invented debrief`, async t => {
  const { dir } = await interruptedRun(t);
  const preload = path.join(dir, "preload.cjs"), base = path.resolve(__dirname, "..");
  await fs.writeFile(preload, `
    const Match = require(${JSON.stringify(path.join(base, "system-acp-match.cjs"))});
    require(${JSON.stringify(path.join(base, "skirmish-host-process.cjs"))}).start = async () => ({
      url: "http://127.0.0.1:12345", pid: 999999, failure: () => null, close: async () => {}
    });
    require(${JSON.stringify(path.join(base, "skirmish-summary.cjs"))}).summarize = async () => {};
    Match.supervise = (_dir, {signal}) => new Promise(resolve => {
      signal.addEventListener("abort", () => {
        process.send("draining");
        process.once("message", () => resolve({phase: "stopped", players: {}}));
      }, {once: true});
      process.send("supervising");
    });
  `, { mode: 0o600 });
  const { fork } = require("node:child_process"), { once } = require("node:events");
  const child = fork(path.join(base, "skirmish-run.cjs"), ["resume", "--dir", dir],
    { execArgv: ["--require", preload], stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let stderr = ""; child.stderr.on("data", chunk => { stderr += chunk; });
  const exited = once(child, "exit", { signal: AbortSignal.timeout(10000) });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
  assert.deepEqual(await once(child, "message", { signal: AbortSignal.timeout(5000) }), ["supervising", undefined]);
  const draining = once(child, "message", { signal: AbortSignal.timeout(5000) });
  child.kill(signalName); await draining;
  const deadline = Date.now() + 5000;
  let status;
  do {
    status = await readJSON(path.join(dir, "status.json"));
    if (status.phase !== "interrupted") await new Promise(resolve => setTimeout(resolve, 10));
  } while (status.phase !== "interrupted" && Date.now() < deadline);
  assert.equal(status.phase, "interrupted"); assert.equal(status.interruption.reason, signalName);
  assert.equal((await readJSON(path.join(dir, "run.json"))).endedAt, undefined);
  assert.equal((await Runner.watch(dir)).type, "interrupted");
  child.send("finish");
  assert.deepEqual(await exited, [0, null], stderr);
  const final = await readJSON(path.join(dir, "run.json"));
  assert.equal(final.phase, "interrupted"); assert.equal(final.endedAt, undefined);
  assert.equal(await readJSON(path.join(dir, "controllers/a/debrief.json"), true), null);
  assert.equal(await readJSON(path.join(dir, "failure.json"), true), null);
});

test("captain ratings are requested only when model officers are enabled, in either scenario", () => {
  for (const scenario of ["skirmish", "relic-run"]) {
    assert.doesNotMatch(Runner.defaultDebriefBriefing(scenario, undefined), /Captains: rate/);
    assert.match(Runner.defaultDebriefBriefing(scenario, "decision1+luna"), /Captains: rate .*utility.*usability/s);
  }
  assert.match(Runner.defaultDebriefBriefing("skirmish", "decision1+luna"), /approach plotting[\s\S]*\nCaptains:/);
  assert.ok(Runner.defaultDebriefBriefing("relic-run", "decision1+luna").length <= 4000);
});
