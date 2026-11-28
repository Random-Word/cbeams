"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true });
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const Player = require("../system-acp-player.cjs"), Debrief = require("../system-player-run.cjs");
const Defect = require("../game-defect.cjs");
const { atomicJSON, readJSON } = require("../durable-store.cjs");
const report = { summary: "Contradictory delivered velocity units", observed: "Own vector changes without elapsed time",
  expected: "Stable paused vector", evidenceRefs: ["turn:4", "ship:a-1"] };
test("defect schema accepts its exact bounds and rejects oversized, mistyped, blank and unknown fields", () => {
  const maximum = { summary: "s".repeat(240), observed: "o".repeat(2000), expected: "e".repeat(2000),
    evidenceRefs: Array(8).fill("r".repeat(200)) };
  assert.deepEqual(Defect.clean(maximum), maximum);
  assert.deepEqual(Defect.clean({ summary: " s ", observed: " o ", expected: " e " }),
    { summary: "s", observed: "o", expected: "e" });
  for (const invalid of [null, [], {}, { ...report, summary: "s".repeat(241) },
    { ...report, expected: "e".repeat(2001) }, { ...report, observed: 1 },
    { ...report, evidenceRefs: [""] }, { ...report, evidenceRefs: [" "] },
    { ...report, evidenceRefs: [1] }, { ...report, evidenceRefs: "turn:4" },
    { ...report, other: "unknown" }])
    assert.throws(() => Defect.clean(invalid), { code: "INVALID_COMMAND" });
});
async function fixture(t, phase = "planning") {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "defect-")), controller = path.join(dir, "controller");
  const closers = [];
  t.after(async () => {
    const errors = [];
    for (const close of closers.reverse()) {
      try { await close(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "Defect fixture teardown failed.");
    await fs.rm(dir, { recursive: true, force: true });
  });
  const player = { matchId: crypto.randomUUID(), side: "a", token: "own-test-token", url: "http://localhost:1" };
  const credential = path.join(dir, "a.json"); await atomicJSON(credential, player);
  await Player.initialize({ dir: controller, playerFile: credential, model: "fake", logDir: path.join(dir, "logs") });
  const S = require("../system-model.js");
  const observation = { ...(phase === "deployment" ? S.observe(S.create(1573, 12), "a") : {}),
    matchId: player.matchId, side: "a", buildId: "test", phase, turn: 4, time: 2400,
    submitted: false, resolving: false, own: [], contacts: [], bodies: [], rules: {} };
  let requests = 0, script, broken = false;
  const runtime = Player.playerRuntime(controller, { request: async () => {
    requests++;
    // Read-only transport failures are retryable since efdb614; a rejected
    // credential remains a fatal invocation error.
    if (broken) return Response.json({ error: "Wrong player credential." }, { status: 403 });
    return Response.json(observation);
  },
    provider: { run: input => script(input) } });
  closers.push(() => runtime.close());
  return { dir, controller, player, observation, runtime, closeAfter: close => closers.push(close), requests: () => requests,
    breakTransport: () => { broken = true; },
    step: async fn => { script = fn; return runtime.step(); } };
}
for (const phase of ["deployment", "planning"]) test(`commander break glass in ${phase} journals before effects, fences I/O and debriefs offline`, async t => {
  const f = await fixture(t, phase); let receipt;
  const first = await f.step(async ({ tools, publicBriefing }) => {
    assert.match(publicBriefing, /report_game_defect/);
    const tool = tools.report_game_defect;
    assert.equal(tool.completion, true);
    assert.equal(tool.inputSchema.additionalProperties, false);
    for (const invalid of [{ ...report, summary: "" }, { ...report, observed: "x".repeat(2001) },
      { ...report, expected: " " }, { ...report, evidenceRefs: Array(9).fill("turn:4") },
      { ...report, evidenceRefs: ["x".repeat(201)] }, { ...report, extra: true }])
      await assert.rejects(tool.call(invalid), { code: "INVALID_COMMAND" });
    const calls = f.requests();
    receipt = await tool.call(report);
    assert.equal((await readJSON(path.join(f.controller, "defect-report.json"))).receipt.reportId, receipt.reportId);
    assert.deepEqual(await tool.call({ ...report, summary: "Retry must retain first intent" }), receipt);
    await assert.rejects(tools.situation.call({}), { code: "PLAYER_PLAY_ENDED" });
    assert.equal(f.requests(), calls, "Report, retries and rejected reads must not use the game API.");
    return { metadata: { sessionId: "same-session" } };
  });
  assert.equal(first.terminalReason, "defect_reported", JSON.stringify(first)); assert.equal(first.matchStatus, "unfinished");
  assert.equal(first.pending, null); assert.equal(first.lastReceipt, undefined);
  const journal = await readJSON(path.join(f.controller, "defect-report.json"));
  assert.deepEqual(journal.report, report);
  assert.equal((await fs.stat(path.join(f.controller, "defect-report.json"))).mode & 0o777, 0o600);
  assert.deepEqual(await readJSON(path.join(f.controller, "defects", "a.json")), journal);
  assert.deepEqual(await readJSON(path.join(f.dir, "logs", "operator-defects", f.player.matchId, "a.json")), journal);
  const metadata = await readJSON(path.join(f.dir, "logs", "match-stops", f.player.matchId + ".json"));
  assert.equal(metadata.status, "unfinished"); assert.doesNotMatch(JSON.stringify(metadata), /Contradictory|velocity/);
  const calls = f.requests();
  const second = await f.step(async ({ tools }) => {
    assert.deepEqual(Object.keys(tools), ["debrief_request", "submit_debrief"]);
    const request = await tools.debrief_request.call({});
    assert.deepEqual(request.evidence.defectReport, report);
    const reflection = structuredClone((await readJSON(path.join(f.controller, "debrief.json"))).request.schema);
    for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
      reflection[key] = [{ claim: "Unknown beyond own fixture evidence", evidence: "Own turn 4",
        confidence: "unknown", ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
    await tools.submit_debrief.call({ reflection });
    return { metadata: { sessionId: "same-session" } };
  });
  assert.equal(second.phase, "complete"); assert.equal(second.terminalReason, "defect_reported");
  assert.equal(f.requests(), calls);
  assert.equal((await Debrief.status({ playerFile: path.join(f.controller, "player.json"),
    out: path.join(f.controller, "debrief.json") })).debriefStatus, "complete");
  await Player.control(f.controller, { paused: true });
  await assert.rejects(Player.continueExperiment({ dir: f.controller, id: "cannot-reopen-defect", reason: "Fixture attempt",
    playDeadline: new Date(Date.now() + 60000).toISOString(), debriefDeadline: null }), /fresh game after repair/);
});
test("a successful defect report after a broken tool takes priority over that tool's fatal invocation error", async t => {
  const f = await fixture(t);
  const first = await f.step(async ({ tools }) => {
    f.breakTransport();
    await assert.rejects(tools.situation.call({}), { code: "PLAYER_CONFIGURATION" });
    await tools.report_game_defect.call(report);
    return { metadata: { sessionId: "same-session" } };
  });
  assert.equal(first.phase, "ready", JSON.stringify(first));
  assert.equal(first.terminalReason, "defect_reported");
  assert.equal(first.toolFailure, undefined);
  assert.equal(first.defectPriorFailure.code, "PLAYER_CONFIGURATION");
  const calls = f.requests();
  await f.step(async ({ tools }) => {
    assert.deepEqual((await tools.debrief_request.call({})).evidence.defectReport, report); return {};
  });
  assert.equal(f.requests(), calls);
});
test("a journaled report resumes publication and closeout after interruption before any game I/O", async t => {
  const f = await fixture(t);
  await atomicJSON(path.join(f.controller, "observation.json"), f.observation);
  const entry = { version: 1, matchId: f.player.matchId, side: "a", recordedAt: 123, report,
    receipt: { reportId: "retained-receipt", terminalReason: "defect_reported", status: "unfinished" } };
  await atomicJSON(path.join(f.controller, "defect-report.json"), entry);
  await f.step(async ({ tools }) => {
    const request = await tools.debrief_request.call({});
    assert.deepEqual(request.evidence.defectReport, report);
    return {};
  });
  assert.equal(f.requests(), 0);
  assert.deepEqual(await readJSON(path.join(f.controller, "defects", "a.json")), entry);
  const retry = await Defect.record(f.controller, f.player, { ...report, summary: "Changed retry" },
    { stopDirectory: f.controller, logDir: path.join(f.dir, "logs") });
  assert.deepEqual(retry, entry);
});
test("operator publication failure preserves the intent, blocks visibly, and recovers without gameplay or a new receipt", async t => {
  const f = await fixture(t), mkdir = fs.mkdir;
  fs.mkdir = async function (directory, ...args) {
    if (String(directory).includes(path.join("logs", "operator-defects")))
      throw Object.assign(new Error("Fixture storage failure"), { code: "EACCES" });
    return mkdir.call(this, directory, ...args);
  };
  let first;
  try {
    first = await f.step(async ({ tools }) => {
      await assert.rejects(tools.report_game_defect.call(report), { code: "EACCES" });
      await assert.rejects(tools.situation.call({}), { code: "PLAYER_PLAY_ENDED" });
      return {};
    });
  } finally { fs.mkdir = mkdir; }
  assert.equal(first.phase, "blocked"); assert.equal(first.lastError.code, "EACCES");
  assert.equal(await readJSON(path.join(f.controller, "debrief.json"), true), null);
  const intent = await readJSON(path.join(f.controller, "defect-report.json")), requests = f.requests();
  await Player.control(f.controller, { paused: false });
  await f.step(async ({ tools }) => {
    assert.deepEqual((await tools.debrief_request.call({})).evidence.defectReport, report); return {};
  });
  assert.equal(f.requests(), requests);
  assert.deepEqual(await readJSON(path.join(f.dir, "logs", "operator-defects", f.player.matchId, "a.json")), intent);
});
test("independent controllers sharing only logDir stop and debrief the opponent without leaking the report", async t => {
  const f = await fixture(t), dir = path.join(f.dir, "independent-b"), credential = path.join(f.dir, "b.json");
  await atomicJSON(credential, { ...f.player, side: "b", token: "other-private-token" });
  await Player.initialize({ dir, playerFile: credential, model: "fake", logDir: path.join(f.dir, "logs") });
  await atomicJSON(path.join(dir, "observation.json"), { ...f.observation, side: "b" });
  await Defect.record(f.controller, f.player, report, { logDir: path.join(f.dir, "logs") });
  const runtime = Player.playerRuntime(dir, { request() { assert.fail("Shared stop must fence all game I/O."); },
    provider: { async run({ tools, prompt, publicBriefing }) {
      assert.deepEqual(Object.keys(tools), ["debrief_request", "submit_debrief"]);
      const request = await tools.debrief_request.call({});
      assert.equal(request.evidence.terminalReason, "opponent_stopped");
      assert.equal(request.evidence.defectReport, undefined);
      for (const value of Object.values(report).flat())
        assert.ok(!JSON.stringify({ request, prompt, publicBriefing }).includes(value));
      const reflection = structuredClone((await readJSON(path.join(dir, "debrief.json"))).request.schema);
      for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
        reflection[key] = [{ claim: "Unknown beyond own fixture context", evidence: "Own turn 4",
          confidence: "unknown", ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
      await tools.submit_debrief.call({ reflection });
      return { metadata: { sessionId: "original-b" } };
    } } });
  f.closeAfter(() => runtime.close());
  const result = await runtime.step();
  assert.equal(result.phase, "complete", JSON.stringify(result));
  assert.equal(result.terminalReason, "opponent_stopped");
  assert.equal(result.matchStatus, "unfinished");
  assert.equal(await readJSON(path.join(dir, "defect-report.json"), true), null);
  await Player.control(dir, { paused: true });
  await assert.rejects(Player.continueExperiment({ dir, id: "shared-stop", reason: "Fixture attempt",
    playDeadline: new Date(Date.now() + 60000).toISOString(), debriefDeadline: null }), /fresh game after repair/);
});
test("HTTP host fences both credentials after a durable defect stop without changing the archive or exposing private evidence", async t => {
  const f = await fixture(t), logDir = path.join(f.dir, "server-logs");
  const { createGameServer } = require("../game-server.cjs");
  let server;
  const start = async () => {
    server = createGameServer({ logDir });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${server.address().port}`;
  };
  const close = async () => { await server.shutdown(); server = null; };
  f.closeAfter(async () => { if (server) await close(); });
  let url = await start();
  const build = JSON.parse((await (await fetch(url + "/system.html")).text()).match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const created = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
    body: JSON.stringify({ seed: 1573, controllers: { a: "external", b: "external" } }) });
  assert.equal(created.status, 201);
  const made = await created.json();
  // Cold hosts load archives off-thread (503 MATCH_LOADING); only read-only GETs retry.
  const call = async (side, action = "", body, token = made.players[side].token) => {
    for (const deadline = Date.now() + 20000; ;) {
      const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (body !== undefined || response.status !== 503 || Date.now() >= deadline ||
        (await response.clone().json()).code !== "MATCH_LOADING") return response;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const before = await (await call("a")).json();
  const archive = path.join(logDir, "matches", made.matchId + ".json"), bytes = await fs.readFile(archive);
  await Defect.record(f.controller, { ...made.players.a, matchId: made.matchId }, report, { logDir });
  for (let restart = 0; restart < 2; restart++) {
    for (const side of ["a", "b"]) {
      for (const [action, body] of [["", undefined], ["deploy", { plan: before.plan }],
        ["orders", {}], ["concede", {}], ["validate", {}], ["preview", {}]]) {
        const response = await call(side, action, body), value = await response.json();
        assert.equal(response.status, 409);
        assert.equal(value.code, "MATCH_STOPPED");
        assert.match(value.error, /unfinished/);
        assert.ok(value.recovery);
        assert.doesNotMatch(JSON.stringify(value), /Contradictory|velocity|paused vector/);
      }
      const receipt = await call(side, "receipt", { action: "deploy" });
      assert.equal(receipt.status, 200);
      assert.equal((await receipt.json()).accepted, false);
    }
    assert.equal((await call("a", "", undefined, "wrong-token")).status, 403);
    assert.deepEqual(await fs.readFile(archive), bytes);
    if (!restart) { await close(); url = await start(); }
  }
});
