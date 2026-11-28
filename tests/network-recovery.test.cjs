"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const P = require("../system-acp-player.cjs"), D = require("../system-player-run.cjs");
const { sdkError } = require("../officer-sdk.cjs");
const { atomicJSON, readJSON, lock } = require("../durable-store.cjs");
async function fixture(t, options = {}) {
  const dir = path.resolve(".test-work", "network-" + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const credential = path.join(dir, "own.json"), controller = path.join(dir, "controller");
  const player = { matchId: crypto.randomUUID(), side: "a", token: "synthetic-private", url: "http://127.0.0.1:1" };
  await atomicJSON(credential, player);
  const time = 2000000000000;
  await P.initialize({ dir: controller, playerFile: credential, model: "test", provider: "sdk",
    playDeadline: new Date(time + 600000).toISOString(), debriefDeadline: new Date(time + 900000).toISOString(), ...options });
  await fs.mkdir(path.join(controller, "sdk"), { mode: 0o700 });
  await atomicJSON(path.join(controller, "sdk/session.json"), { provider: "sdk", sessionId: "same-conversation",
    receiverId: "own", context: { results: "preserved" } });
  const observation = { ...player, token: undefined, own: [], phase: "planning", turn: 3,
    time: 1800, buildId: "unchanged-engine", contacts: [], bodies: [], relic: {}, rules: {} };
  return { dir: controller, time, player, observation, file: name => path.join(controller, name) };
}
test("transient outages use capped durable backoff, never pause or reset absolute budgets", async t => {
  const f = await fixture(t), before = (await P.status(f.dir)).control;
  let time = f.time, calls = 0;
  const runtime = P.playerRuntime(f.dir, { now: () => time, request: async () => Response.json(f.observation),
    provider: { run: async () => { calls++; throw sdkError(new Error("Check authentication and connectivity: ENOTFOUND")); } } });
  for (let failure = 1; failure <= 9; failure++) {
    const result = await runtime.step();
    assert.equal(result.phase, "recovering");
    assert.equal(result.nextAttemptAt - time, Math.min(60000, 1000 * 2 ** (failure - 1)));
    assert.deepEqual(result.lastError.diagnostic, { category: "dns", rootCode: "ENOTFOUND" });
    const seen = calls;
    await runtime.step();
    assert.equal(calls, seen, "No busy loop before persisted retry time.");
    time = result.nextAttemptAt;
  }
  assert.deepEqual((await P.status(f.dir)).control, before);
  assert.equal(await readJSON(f.file("debrief.json"), true), null);
  time = Date.parse(before.playDeadline);
  const closing = P.playerRuntime(f.dir, { now: () => time, request: () => assert.fail("No game I/O after original deadline."),
    provider: { run: async ({ tools }) => {
      assert.ok(tools.debrief_request); assert.equal(tools.orders, undefined);
      throw sdkError(new Error("ETIMEDOUT"));
    } } });
  assert.equal((await closing.step()).phase, "recovering");
  assert.equal((await D.status({ playerFile: f.file("player.json"), out: f.file("debrief.json") })).closeout.terminalReason, "experiment_budget");
});
// a178001 reconciles a lost mutation reply through the own receipt inside the
// same commander invocation; an unaccepted payload is reported, never resent.
for (const accepted of [false, true]) test(`timeout receipt reconciliation ${accepted ? "does not duplicate accepted" : "reports unaccepted without resending"} payload`, async t => {
  const f = await fixture(t), before = (await P.status(f.dir)).control;
  let time = f.time, submitted = false, original, providerCalls = 0, posts = 0, outcome;
  const calls = [];
  const request = async (url, options) => {
    const action = url.split("/").at(-1); calls.push(action);
    if (action === "receipt") return Response.json({ accepted: submitted,
      hash: (await readJSON(f.file("state.json"))).pending.hash });
    if (action === "orders") {
      posts++;
      original = options.body; submitted = accepted;
      throw Object.assign(new Error("timed out"), { cause: { code: "ETIMEDOUT" } });
    }
    return Response.json({ ...f.observation, submitted });
  };
  const runtime = P.playerRuntime(f.dir, { now: () => time, request, provider: { run: async ({ tools }) => {
    providerCalls++;
    const { snapshotId } = await tools.situation.call({});
    try { outcome = await tools.orders.call({ snapshotId, duration: 600, continueRest: true,
      hypotheses: [{ claim: "The opponent may still be surveying an approach." }] }); }
    catch (error) { outcome = error; }
    return {};
  } } });
  await runtime.step();
  assert.deepEqual(calls.filter(action => ["orders", "receipt"].includes(action)), ["orders", "receipt"]);
  assert.equal(posts, 1, "A lost reply is reconciled through the receipt, never resent.");
  assert.equal(JSON.parse(original).turn, 3);
  if (accepted) {
    assert.equal(outcome.submission.acceptance, "accepted"); assert.equal(outcome.submission.reconciled, true);
  } else {
    assert.equal(outcome.code, "INVALID_COMMAND"); assert.equal(outcome.acceptance, "not-accepted");
    assert.match(outcome.recovery, /own receipt.*not accepted/);
  }
  const state = await readJSON(f.file("state.json"));
  assert.equal(state.pending, null);
  time += 1000; calls.length = 0;
  await runtime.step();
  // Only an explicit provider tool call may send orders again; the host never replays the journal.
  assert.equal(posts, accepted ? 1 : providerCalls);
  assert.equal(providerCalls, accepted ? 1 : 2);
  assert.equal((await P.status(f.dir)).metrics.decisions ?? 0, accepted ? 1 : 0);
  assert.deepEqual((await P.status(f.dir)).control, before);
  assert.equal((await P.status(f.dir)).sessionId, "same-conversation");
});
function reflectionFor(f, request) {
  return { protocol: request.protocol, matchId: f.player.matchId, side: "a",
    closeoutHash: request.closeoutHash, author: "same-player-context",
    strategicIntent: "Synthetic fixture only.",
    ...Object.fromEntries(["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints"].map(key =>
      [key, [{ claim: "Not experienced", evidence: "Synthetic fixture", confidence: "unknown" }]])),
    balanceHypotheses: [{ claim: "Unknown", evidence: "Synthetic fixture", confidence: "unknown", attribution: "unknown" }],
    improvements: [1, 2, 3].map(priority => ({ priority, change: "Unknown", why: "Not experienced", evidence: "Fixture" })),
    doDifferently: "Not experienced." };
}
async function closeout(f, terminalReason = "error") {
  const options = { playerFile: f.file("player.json"), out: f.file("debrief.json") };
  const pending = await D.prepare({ ...options, terminalReason, lastObservation: terminalReason === "complete" ?
    { ...f.observation, phase: "complete" } : f.observation });
  await D.submit({ ...options, reflection: reflectionFor(f, pending.request) });
  await P.control(f.dir, { paused: true });
  const state = await readJSON(f.file("state.json"));
  await atomicJSON(f.file("state.json"), { ...state, phase: "complete",
    pending: { action: "orders", body: { turn: 3, command: { duration: 600, groups: [] } }, hash: "existing-pending" },
    draft: { id: "retained-draft", valid: true }, lastReceipt: { hash: "prior-receipt" }, guidance: { preserved: true } });
}
const continuation = f => ({ dir: f.dir, id: "authorized-recovery", reason: "Explicit operator transport recovery",
  playDeadline: new Date(f.time + 2400000).toISOString(), debriefDeadline: new Date(f.time + 2700000).toISOString(), now: f.time });
test("explicit continuation preserves immutable closeouts, identity, original budgets and exact pending commands; idempotent retries", async t => {
  const f = await fixture(t); await closeout(f);
  const before = await readJSON(f.file("state.json")), control = await readJSON(f.file("control.json"));
  const names = ["player.json", "sdk/session.json", "debrief.json", "debrief.json.complete.json"];
  const originals = Object.fromEntries(await Promise.all(names.map(async name => [name, await fs.readFile(f.file(name))])));
  const request = continuation(f), result = await P.continueExperiment(request);
  assert.equal(result.sessionId, "same-conversation"); assert.equal(result.paused, true);
  const after = await readJSON(f.file("state.json")), settings = await readJSON(f.file("control.json"));
  for (const key of ["pending", "draft", "lastReceipt", "guidance", "model", "provider", "matchId", "side"])
    assert.deepEqual(after[key], before[key]);
  assert.equal(after.phase, "ready"); assert.equal(settings.paused, true);
  assert.deepEqual(settings.deadlineHistory.at(-1), { revision: control.revision,
    playDeadline: control.playDeadline, debriefDeadline: control.debriefDeadline });
  for (const name of ["player.json", "sdk/session.json"])
    assert.deepEqual(await fs.readFile(f.file(name)), originals[name]);
  for (const name of ["debrief.json", "debrief.json.complete.json"]) {
    assert.equal(await readJSON(f.file(name), true), null);
    assert.deepEqual(await fs.readFile(f.file(`continuations/${request.id}/${name}`)), originals[name]);
  }
  assert.equal((await D.status({ playerFile: f.file("player.json"),
    out: f.file(`continuations/${request.id}/debrief.json`) })).debriefStatus, "complete");
  assert.deepEqual(await P.continueExperiment({ ...request, now: f.time + 999999999 }), result);
  assert.deepEqual(await readJSON(f.file("state.json")), after);
  await assert.rejects(P.continueExperiment({ ...request, playDeadline: new Date(f.time + 2500000).toISOString() }), { code: "PLAYER_CONFLICT" });
});
test("finite gameplay with null debrief initializes and controls explicitly without changing finite existing budgets", async t => {
  const f = await fixture(t, { debriefDeadline: null });
  const initial = (await P.status(f.dir)).control;
  assert.equal(initial.debriefDeadline, null);
  const finite = new Date(f.time + 900000).toISOString();
  await P.control(f.dir, { debriefDeadline: finite });
  await P.control(f.dir, { paused: true });
  assert.equal((await P.status(f.dir)).control.debriefDeadline, finite, "Ordinary controls never silently remove a finite deadline.");
  await assert.rejects(P.control(f.dir, { debriefDeadline: undefined }), { code: "PLAYER_CONFIGURATION" });
  assert.equal((await P.status(f.dir)).control.debriefDeadline, finite);
  await P.control(f.dir, { debriefDeadline: null });
  const updated = (await P.status(f.dir)).control;
  assert.equal(updated.playDeadline, initial.playDeadline);
  assert.equal(updated.debriefDeadline, null);
  assert.equal(updated.deadlineHistory.at(-1).debriefDeadline, finite);
  await assert.rejects(P.control(f.dir, { debriefDeadline: initial.playDeadline }));
  await assert.rejects(P.control(f.dir, { playDeadline: "invalid", debriefDeadline: null }));
  await assert.rejects(P.control(f.dir, { playDeadline: null, debriefDeadline: finite }));
});
test("completion-based closing survives reload beyond old finite debrief budget, carries only durable AAR questions and requires every section", async t => {
  const questions = "TACTICAL_AAR: distinguish observed outcomes from fire counts; assess choices with own evidence.";
  const f = await fixture(t, { briefing: "LIVE_RESUMED_MISSION_ONLY" });
  await closeout(f);
  const before = await readJSON(f.file("state.json")), oldControl = (await P.status(f.dir)).control;
  const request = { ...continuation(f), debriefDeadline: null, debriefBriefing: questions };
  const receipt = await P.continueExperiment(request);
  assert.equal(receipt.request.debriefDeadline, null);
  assert.equal(receipt.request.debriefBriefing, questions);
  assert.equal(receipt.sessionId, "same-conversation");
  assert.deepEqual((await readJSON(f.file("state.json"))).pending, before.pending);
  assert.equal((await readJSON(f.file(`continuations/${request.id}/control.json`))).debriefDeadline, oldControl.debriefDeadline);
  await assert.rejects(P.continueExperiment({ ...request, debriefBriefing: "Different questions" }), { code: "PLAYER_CONFLICT" });
  assert.deepEqual(await P.continueExperiment(request), receipt);
  const state = await readJSON(f.file("state.json"));
  await atomicJSON(f.file("state.json"), { ...state, pending: null, draft: null });
  await P.control(f.dir, { paused: false });
  let time = f.time;
  const runtime = P.playerRuntime(f.dir, { now: () => time, request: async () => Response.json(f.observation),
    provider: { run: async ({ publicBriefing, prompt, tools }) => {
      assert.match(publicBriefing, /LIVE_RESUMED_MISSION_ONLY/);
      assert.ok(!prompt.includes("LIVE_RESUMED_MISSION_ONLY")); assert.ok(!prompt.includes(questions));
      assert.ok(tools.orders); assert.equal(tools.submit_debrief, undefined);
      return { metadata: { sessionId: "same-conversation" } };
    } } });
  const planning = await runtime.step();
  assert.equal(planning.phase, "recovering", JSON.stringify(planning.lastError));
  await runtime.close();
  time = Date.parse(request.playDeadline) + 30 * 86400000;
  let partial = true;
  const offline = () => P.playerRuntime(f.dir, { now: () => time, request: () => assert.fail("Expired gameplay must stay offline."),
    provider: { run: async ({ prompt, tools }) => {
      assert.ok(prompt.includes(questions)); assert.match(prompt, /existing reflection fields.*every required section/);
      assert.ok(!prompt.includes("LIVE_RESUMED_MISSION_ONLY"));
      assert.ok(tools.submit_debrief); assert.equal(tools.orders, undefined); assert.equal(tools.situation, undefined);
      const request = await tools.debrief_request.call({});
      const reflection = reflectionFor(f, request);
      if (partial) {
        delete reflection.beliefs;
        await assert.rejects(tools.submit_debrief.call({ reflection }));
      } else assert.equal((await tools.submit_debrief.call({ reflection })).debriefStatus, "complete");
      return { metadata: { sessionId: "same-conversation" } };
    } } });
  const first = offline();
  assert.equal((await first.step()).phase, "recovering");
  await first.close();
  assert.equal((await D.status({ playerFile: f.file("player.json"), out: f.file("debrief.json") })).debriefStatus, "pending");
  time += 60000; partial = false;
  const reloaded = offline();
  assert.equal((await reloaded.step()).phase, "complete");
  await reloaded.close();
  assert.equal((await P.status(f.dir)).control.playDeadline, request.playDeadline);
  assert.equal((await P.status(f.dir)).control.debriefDeadline, null);
  assert.equal((await P.status(f.dir)).sessionId, "same-conversation");
  assert.equal((await D.status({ playerFile: f.file("player.json"), out: f.file("debrief.json") })).debriefStatus, "complete");
});
test("initialize bounds durable debrief questions and legacy continuation receipts remain idempotent", async t => {
  const questions = "OWN_AAR_QUESTIONS";
  const f = await fixture(t, { debriefDeadline: null, debriefBriefing: questions });
  assert.equal((await readJSON(f.file("state.json"))).debriefBriefing, questions);
  for (const debriefBriefing of [null, 42, "x".repeat(4001)]) {
    await assert.rejects(P.initialize({ dir: f.file("invalid-controller"), playerFile: f.file("player.json"),
      model: "test", debriefBriefing }), { code: "PLAYER_CONFIGURATION" });
    await assert.rejects(P.continueExperiment({ ...continuation(f), debriefBriefing }), { code: "PLAYER_CONFIGURATION" });
  }
  await closeout(f);
  const request = continuation(f);
  await assert.rejects(P.continueExperiment({ ...request, debriefDeadline: undefined }), { code: "PLAYER_CONFIGURATION" });
  const receipt = await P.continueExperiment(request);
  const legacy = { ...receipt, request: { ...receipt.request } };
  delete legacy.request.debriefBriefing;
  await atomicJSON(f.file(`continuations/${request.id}/receipt.json`), legacy);
  assert.deepEqual(await P.continueExperiment(request), legacy);
  await assert.rejects(P.continueExperiment({ ...request, debriefBriefing: questions }), { code: "PLAYER_CONFLICT" });
});
test("completion-based debrief still honors cancellation, retry backoff and permanent authentication blocks", async t => {
  const f = await fixture(t, { debriefDeadline: null }), cancel = new AbortController();
  await D.prepare({ playerFile: f.file("player.json"), out: f.file("debrief.json"), terminalReason: "error" });
  let time = f.time + 86400000, calls = 0;
  const runtime = P.playerRuntime(f.dir, { now: () => time, request: () => assert.fail("Closing must stay offline."),
    provider: { run: async (_input, { signal }) => {
      calls++;
      if (calls === 1) { cancel.abort(); signal.throwIfAborted(); }
      throw sdkError(new Error("Authentication failed: 401"));
    } } });
  const interrupted = await runtime.step({ signal: cancel.signal });
  assert.equal(interrupted.phase, "recovering");
  assert.equal(interrupted.nextAttemptAt, time + 1000);
  await runtime.step(); assert.equal(calls, 1);
  time += 1000;
  assert.equal((await runtime.step()).phase, "blocked");
  assert.equal((await P.status(f.dir)).lastError.code, "CAPTAIN_CONFIGURATION");
  assert.equal((await P.status(f.dir)).control.debriefDeadline, null);
  assert.equal((await P.status(f.dir)).sessionId, "same-conversation");
  assert.equal((await D.status({ playerFile: f.file("player.json"), out: f.file("debrief.json") })).debriefStatus, "pending");
  await runtime.close();
});
test("player CLI explicitly maps debrief-until none to null on init, resume and continuation", async t => {
  const f = await fixture(t);
  const execFile = require("node:util").promisify(require("node:child_process").execFile);
  const cli = (...args) => execFile(process.execPath, [path.resolve("system-acp-player.cjs"), ...args]);
  const dir = f.file("cli-controller"), play = new Date(f.time + 7200000).toISOString();
  await cli("init", "--dir", dir, "--player", f.file("player.json"), "--model", "test",
    "--play-until", play, "--debrief-until", "none");
  assert.equal((await P.status(dir)).control.debriefDeadline, null);
  await cli("resume", "--dir", f.dir, "--debrief-until", "none");
  assert.equal((await P.status(f.dir)).control.debriefDeadline, null);
  await closeout(f);
  await cli("continue", "--dir", f.dir, "--id", "cli-explicit-null", "--reason", "Explicit completion-based debrief",
    "--play-until", play, "--debrief-until", "none");
  assert.equal((await P.status(f.dir)).control.debriefDeadline, null);
  assert.equal((await P.status(f.dir)).control.playDeadline, play);
  assert.equal((await P.status(f.dir)).control.paused, true);
});
test("continuation rejects active owners, unfinished reflections and genuinely terminal matches", async t => {
  const f = await fixture(t);
  const request = continuation(f);
  await P.control(f.dir, { paused: true });
  await D.prepare({ playerFile: f.file("player.json"), out: f.file("debrief.json"), terminalReason: "error" });
  await assert.rejects(P.continueExperiment(request), { code: "PLAYER_CONFIGURATION" });
  const g = await fixture(t); await closeout(g, "complete");
  await assert.rejects(P.continueExperiment(continuation(g)), { code: "PLAYER_CONFIGURATION" });
  const h = await fixture(t); await closeout(h);
  for (const name of ["runner-lock", "", "control-lock", "sdk"]) {
    const release = await lock(h.file(name));
    await assert.rejects(P.continueExperiment(continuation(h)), { code: "STORE_LOCKED" });
    await release();
  }
  assert.ok(await readJSON(h.file("debrief.json.complete.json")));
});
test("continuation replays interrupted multi-file publication without deleting a pending seal or refreshing its budget", async t => {
  for (const stage of ["intent", "control", "state", "removed-completion", "removed-pending", "receipt"]) {
    const f = await fixture(t); await closeout(f);
    const request = continuation(f);
    await P.continueExperiment(request);
    const journal = await readJSON(f.file("continuation.json")), archive = f.file("continuations/" + request.id);
    const oldState = await fs.readFile(path.join(archive, "state.json")), oldControl = await fs.readFile(path.join(archive, "control.json"));
    await fs.writeFile(f.file("state.json"), oldState); await fs.writeFile(f.file("control.json"), oldControl);
    for (const name of ["debrief.json", "debrief.json.complete.json"])
      await fs.writeFile(f.file(name), await fs.readFile(path.join(archive, name)), { mode: 0o600 });
    if (stage !== "receipt") await fs.rm(path.join(archive, "receipt.json"));
    if (stage === "intent") await fs.rm(f.file("continuation.json"));
    else {
      await atomicJSON(f.file("continuation.json"), { ...journal, status: "pending" });
      await atomicJSON(f.file("control.json"), journal.nextControl);
      if (stage !== "control") await atomicJSON(f.file("state.json"), journal.nextState);
      if (["removed-completion", "removed-pending", "receipt"].includes(stage)) await fs.rm(f.file("debrief.json.complete.json"));
      if (["removed-pending", "receipt"].includes(stage)) await fs.rm(f.file("debrief.json"));
      await assert.rejects(P.playerRuntime(f.dir).step(), { code: "PLAYER_CONFIGURATION" });
      await assert.rejects(P.control(f.dir, { paused: false }), { code: "PLAYER_CONFIGURATION" });
    }
    await P.continueExperiment({ ...request, now: f.time + 999999999 });
    assert.deepEqual(await readJSON(f.file("state.json")), journal.nextState, stage);
    assert.deepEqual(await readJSON(f.file("control.json")), journal.nextControl, stage);
    assert.equal(await readJSON(f.file("debrief.json"), true), null, stage);
    assert.equal((await readJSON(f.file("continuation.json"))).status, "complete", stage);
  }
});
