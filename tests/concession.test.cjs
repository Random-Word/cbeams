"use strict";
const { readJSON } = require("../durable-store.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { statfsSync } = require("node:fs");
const S = require("../system-model.js"), Commands = require("../play-commands.js");
const { createGameServer } = require("../game-server.cjs");
const { initialize, playerRuntime, status } = require("../system-acp-player.cjs");
const { serveTools } = require("../officer-acp.cjs");
const { ResultStore } = require("../officer-context.cjs");
const root = path.resolve(".test-work", "concession", `run-${process.pid}-${Date.now()}`);
const hash = body => crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const result = await fn(); if (result) return result; await pause(20); }
  assert.fail("Bounded concession wait expired.");
}
async function fixture(t, options = {}, serverOptions = {}) {
  const disk = statfsSync(process.cwd()); assert.ok(disk.bavail * disk.bsize > 2 * 1024 ** 3, "2 GiB free floor");
  const dir = path.join(root, crypto.randomUUID()); await fs.mkdir(dir, { recursive: true });
  let server, url;
  const start = async () => {
    server = createGameServer({ logDir: dir, ...serverOptions });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}`;
  };
  await start();
  const stop = async () => { if (server) { const previous = server; server = null; previous.closeAllConnections(); await previous.shutdown({ timeoutMs: 5000 }); } };
  t.after(stop);
  const build = JSON.parse((await (await fetch(url + "/system.html")).text()).match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const response = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
    body: JSON.stringify({ seed: 1573, controllers: { a: "external", b: "external" }, ...options }) });
  assert.equal(response.status, 201);
  const made = await response.json();
  const call = async (side, action = "", body, token = made.players[side].token) => {
    if (body?.command && ["orders", "validate"].includes(action))
      body = { ...body, command: require("./helpers/ship-orders.cjs").continueUnchanged((await call(side)).value, body.command) };
    // Cold hosts load archives off-thread; read-only GETs retry MATCH_LOADING (never mutations).
    for (const deadline = Date.now() + 20000; ;) {
      const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30000) });
      const value = await response.json();
      if (body === undefined && response.status === 503 && value.code === "MATCH_LOADING" && Date.now() < deadline) {
        await pause(20); continue;
      }
      return { status: response.status, value };
    }
  };
  const ok = async (...args) => { const result = await call(...args); assert.equal(result.status, 200, JSON.stringify(result.value)); return result.value; };
  const replay = async () => {
    const requested = await fetch(`${url}/api/replays/${made.matchId}/generate`, { method: "POST" });
    assert.equal(requested.status, 202, await requested.text());
    const result = await until(async () => {
      const value = await (await fetch(`${url}/api/replays/${made.matchId}`)).json();
      return value.status === "generating" ? null : value;
    });
    assert.equal(result.status, "ready", JSON.stringify(result));
    // Display replay no longer runs determinism verification (a30e17e); the manual check stays exact.
    assert.equal(result.index.verified, false); assert.equal(result.index.verification.status, "not-run");
    assert.equal(result.index.completed, true);
    const frames = {};
    for (const side of ["a", "b", "truth"]) {
      frames[side] = [];
      for (let n = 0; n < result.index.chunks.length; n++)
        frames[side].push(...await (await fetch(`${url}/api/replays/${made.matchId}/chunks/${side}/${n}`)).json());
    }
    return { ...result, frames };
  };
  t.diagnostic(JSON.stringify({ retainedLogDir: dir, matchId: made.matchId }));
  return { dir, made, call, ok, replay, stop, start, get url() { return url; }, get server() { return server; } };
}
function outcome(value, loser = "a") {
  assert.equal(value.phase, "complete"); assert.equal(value.winner, loser === "a" ? "b" : "a");
  assert.equal(value.outcome.reason, "concession"); assert.equal(value.outcome.concededBy, loser);
  assert.equal(value.outcome.winner, value.winner);
}
function syntheticReflection(request) {
  const reflection = structuredClone(request.schema);
  reflection.strategicIntent = "Synthetic lifecycle fixture; no model game was played.";
  reflection.doDifferently = "Unknown; deterministic controller test only.";
  for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
    reflection[key] = [{ claim: "Not experienced: synthetic test.", confidence: "unknown", evidence: "Test fixture",
      ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
  reflection.improvements = [1, 2, 3].map(priority => ({ priority, change: "Unknown", why: "No actual model game.", evidence: "Test fixture" }));
  return reflection;
}
test("concession changes only terminal metadata and a public event, never adjudicates ability or manufactures score", () => {
  const world = S.create(1573, 10);
  for (const side of ["a", "b"]) S.deploy(world, side, S.initialPlan(side, world.entryBearings[side], world.arrival));
  world.objectives.score.a = 1;
  const carrier = world.ships.find(ship => ship.side === "a" && ship.inventory.some(module => module.type === "capture"));
  const slot = carrier.inventory.find(module => module.type === "capture");
  Object.assign(world.relics[0], { kind: "carried", moduleId: slot.id, carrierId: carrier.id });
  const before = S.clone(world);
  const body = { phase: world.phase, turn: world.turn };
  Commands.validate(body, Commands.concession);
  S.concede(world, "a", body);
  assert.deepEqual({ ...world, phase: before.phase, winner: before.winner, events: before.events }, before);
  for (const side of ["a", "b"]) {
    const seen = S.observe(world, side); outcome(seen);
    const Play = require("../play-state.js");
    assert.deepEqual(Play.situation(Play.commander(seen)).outcome, seen.outcome);
    assert.deepEqual(seen.objectives.score, { a: 1, b: 0 });
    assert.ok(seen.events.some(event => event.type === "concession" && event.concededBy === "a"));
  }
  const finished = S.clone(world);
  assert.throws(() => S.concede(world, "b", body), { code: "MATCH_COMPLETE" });
  assert.deepEqual(world, finished);
});
for (const stage of ["deployment", "planning"]) {
  test(`ordinary private ${stage} concession: sealed waiting, receipts, immutable result, cold restart and chronological replay`,
    { timeout: 60000 }, async t => {
      const f = await fixture(t, {});
      if (stage === "planning") for (const side of ["a", "b"]) {
        const view = await f.ok(side); await f.ok(side, "deploy", { plan: view.plan });
      } else {
        const view = await f.ok("a"); await f.ok("a", "deploy", { plan: view.plan });
      }
      if (stage === "planning") {
        const command = { turn: 0, command: { duration: 60, groups: [] } };
        await f.ok("a", "orders", command); await f.ok("b", "orders", command);
        const next = await until(async () => { const view = await f.ok("a"); return !view.resolving && view.turn === 1 ? view : null; });
        await f.ok("a", "orders", { turn: next.turn, command: { duration: 60, groups: [] } });
      }
      const before = await f.ok("a"), other = await f.ok("b"), body = { phase: before.phase, turn: before.turn };
      assert.equal(before.submitted, true);
      assert.equal((await f.call("a", "concede", body, "wrong")).status, 403);
      const stale = await f.call("a", "concede", { ...body, phase: stage === "planning" ? "deployment" : "planning" });
      assert.equal(stale.status, 409); assert.equal(stale.value.code, "STALE_CONCESSION");
      assert.equal((await f.call("a", "concede", { ...body, winner: "a" })).status, 409);
      const result = await f.ok("a", "concede", body); outcome(result);
      assert.equal(result.time, before.time); assert.equal(result.turn, before.turn);
      assert.deepEqual(result.objectives, before.objectives); assert.deepEqual(result.own, before.own);
      const observedOther = await f.ok("b"); outcome(observedOther);
      assert.deepEqual(observedOther.own, other.own);
      const receipt = await f.ok("a", "receipt", { action: "concede", turn: body.turn });
      assert.equal(receipt.accepted, true); assert.equal(receipt.hash, hash(body));
      assert.equal((await f.ok("b", "receipt", { action: "concede", turn: body.turn })).accepted, false);
      outcome(await f.ok("a", "concede", body));
      outcome(await f.ok("a", "concede", { turn: body.turn, phase: body.phase }));
      assert.equal((await f.call("a", "concede", { ...body, winner: "a" })).status, 409);
      assert.equal((await f.call("b", "concede", body)).status, 409);
      outcome(await f.ok("b"));
      const replay = await f.replay();
      assert.equal(replay.index.winner, "b"); assert.equal(replay.index.outcome.reason, "concession");
      for (const side of ["a", "b", "truth"]) {
        const frames = replay.frames[side];
        assert.ok(frames.length >= 2); assert.equal(frames[0].phase, "deployment");
        assert.equal(frames[0].outcome, null); assert.equal(frames[0].events.some(event => event.type === "concession"), false);
        assert.equal(frames.at(-1).phase, "complete"); assert.equal(frames.at(-1).outcome.reason, "concession");
        assert.deepEqual(frames.at(-1).score, before.objectives.score);
        assert.ok(frames.at(-1).events.some(event => event.type === "concession"));
      }
      assert.ok(!JSON.stringify(replay).includes(f.made.players.b.token));
      await f.stop(); await f.start();
      outcome(await f.ok("a")); outcome(await f.ok("b"));
      assert.equal((await f.ok("a", "receipt", { action: "concede", turn: body.turn })).hash, hash(body));
      outcome(await f.ok("a", "concede", body));
      assert.equal((await f.call("b", "concede", body)).status, 409);
      assert.equal((await f.call("a", "", undefined, "wrong")).status, 403);
    });
}
test("ordinary simultaneous private concessions serialize: the first accepted result cannot be rewritten", { timeout: 30000 }, async t => {
  const f = await fixture(t, {}), body = { phase: "deployment", turn: 0 };
  const responses = await Promise.all(["a", "b"].map(side => f.call(side, "concede", body)));
  assert.deepEqual(responses.map(result => result.status).sort(), [200, 409]);
  const loser = responses[0].status === 200 ? "a" : "b";
  outcome(await f.ok("a"), loser); outcome(await f.ok("b"), loser);
});
test("in-flight fixed resolution rejects concession without aborting partial physics", { timeout: 30000 }, async t => {
  const f = await fixture(t, { decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) { const view = await f.ok(side); await f.ok(side, "deploy", { plan: view.plan }); }
  const engine = require("../system-model.js"), original = engine.advance;
  let release; const gate = new Promise(resolve => { release = resolve; });
  engine.advance = async (...args) => { await gate; return original(...args); };
  t.after(() => { release(); engine.advance = original; });
  const orders = { turn: 0, command: { duration: 600, groups: [] } };
  await f.ok("a", "orders", orders); assert.equal((await f.ok("b", "orders", orders)).resolving, true);
  const rejected = await f.call("a", "concede", { phase: "planning", turn: 0 });
  assert.equal(rejected.status, 409); assert.equal(rejected.value.code, "TURN_RESOLVING");
  assert.match(rejected.value.recovery, /next accepted boundary/);
  assert.equal((await f.ok("a")).phase, "planning");
  release(); await until(async () => !(await f.ok("a")).resolving);
  assert.equal((await f.call("a", "concede", { phase: "planning", turn: 0 })).status, 409);
  outcome(await f.ok("a", "concede", { phase: "planning", turn: 1 }));
});
test("typed commander concession reconciles a lost reply and resumes the same context for both players' normal closeout",
  { timeout: 60000 }, async t => {
    // Same-context closeout is an experiment protocol; ordinary play reports it disabled.
    const f = await fixture(t, {}, { devFlags: { experiment: true } }), controller = {};
    for (const side of ["a", "b"]) {
      const playerFile = path.join(f.dir, `${side}.json`); controller[side] = path.join(f.dir, `controller-${side}`);
      await fs.writeFile(playerFile, JSON.stringify({ url: f.url, matchId: f.made.matchId, ...f.made.players[side] }), { mode: 0o600 });
      await initialize({ dir: controller[side], playerFile, model: "synthetic-concession-test" });
    }
    let posts = 0, clock = Date.now();
    const first = playerRuntime(controller.a, { now: () => clock, request: async (url, options) => {
      const response = await fetch(url, options);
      if (url.endsWith("/concede")) { posts++; assert.equal(response.status, 200); throw new Error("Synthetic lost accepted reply"); }
      return response;
    }, provider: { async run({ tools }) {
      const situation = await tools.situation.call({});
      assert.equal(tools.concede.completion, true);
      await assert.rejects(tools.concede.call({ snapshotId: "stale" }), { code: "INVALID_COMMAND" });
      const store = new ResultStore(), bridge = await serveTools(tools, AbortSignal.timeout(5000), 8, store);
      try {
        const result = await (await fetch(bridge.config.url, { method: "POST",
          headers: { "Content-Type": "application/json", Authorization: bridge.config.headers.Authorization },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) })).json();
        const tool = result.result.tools.find(value => value.name === "concede");
        assert.ok(tool); assert.deepEqual(tool.inputSchema.required, ["snapshotId"]);
      } finally { await bridge.close(); }
      await tools.concede.call({ snapshotId: situation.snapshotId });
      return { metadata: { sessionId: "same-conceding-context" } };
    } } });
    // Lost replies reconcile through the own receipt within the same invocation (a178001), never by resending.
    assert.equal((await first.step()).phase, "waiting"); await first.close();
    const reconciled = await status(controller.a);
    assert.equal(reconciled.pending, null); assert.equal(posts, 1);
    assert.deepEqual([reconciled.lastReceipt.action, reconciled.lastReceipt.reconciled], ["concede", true]);
    const reflect = { async run({ tools, prompt }) {
      assert.equal(tools.concede, undefined); assert.equal(tools.seal_draft, undefined);
      assert.match(prompt, /Gameplay has stopped/);
      const request = await tools.debrief_request.call({});
      assert.equal(request.evidence.terminalReason, "complete");
      await tools.submit_debrief.call({ reflection: syntheticReflection((await readJSON(path.join(controller[request.side], "debrief.json"))).request) });
      return { metadata: { sessionId: "same-retained-test-context" } };
    } };
    clock += 60000;
    for (const side of ["a", "b"]) {
      const runtime = playerRuntime(controller[side], { now: () => clock, provider: reflect,
        request: (url, options) => { if (url.endsWith("/concede")) posts++; return fetch(url, options); } });
      try { assert.equal((await runtime.step()).phase, "complete"); } finally { await runtime.close(); }
      assert.equal((await require("../system-player-run.cjs").status({
        playerFile: path.join(controller[side], "player.json"), out: path.join(controller[side], "debrief.json") })).debriefStatus, "complete");
    }
    assert.equal(posts, 1); assert.equal((await status(controller.a)).metrics.concessions, 1);
    assert.equal((await status(controller.a)).pending, null);
  });
test("legacy runPlayer accepts the same private CLI concession and stops game I/O before its retained-context reflection",
  { timeout: 30000 }, async t => {
    const f = await fixture(t), playerFile = path.join(f.dir, "legacy-a.json"), input = path.join(f.dir, "concession.json");
    await fs.writeFile(playerFile, JSON.stringify({ url: f.url, matchId: f.made.matchId, ...f.made.players.a }), { mode: 0o600 });
    await fs.writeFile(input, JSON.stringify({ phase: "deployment", turn: 0 }));
    let reflectionCalled = false;
    const now = Date.now(), result = await require("../system-player-run.cjs").runPlayer({
      playerFile, playDeadline: new Date(now + 60000).toISOString(), debriefDeadline: new Date(now + 120000).toISOString(),
      play: async ({ io, playerBrief }) => {
        assert.match(playerBrief, /voluntarily concede/);
        outcome(await io("concede", ["--input", input]));
        await assert.rejects(io("observe"), /Gameplay stopped/);
      },
      reflect: async request => {
        reflectionCalled = true;
        assert.equal(request.evidence.terminalReason, "complete");
        assert.equal(request.evidence.lastKnown.outcome.reason, "concession");
        return syntheticReflection(request);
      },
    });
    assert.equal(reflectionCalled, true); assert.equal(result.debriefStatus, "complete");
  });
