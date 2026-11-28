"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true });
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { randomUUID } = require("node:crypto");
const { EventEmitter } = require("node:events");
const M = require("../system-acp-match.cjs"), P = require("../system-acp-player.cjs");
const { atomicJSON, readJSON, lock } = require("../durable-store.cjs");
async function fixture(t, modelOptions = { model: "test-model" }, initialize = true) {
  const dir = path.join(__dirname, ".acp-match-test-" + randomUUID());
  await fs.mkdir(dir, { mode: 0o700 });
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  const players = {};
  for (const side of ["a", "b"]) {
    players[side] = path.join(dir, side + ".json");
    await atomicJSON(players[side], { side, token: side + "-private", matchId: "11111111-1111-1111-1111-111111111111", url: "http://localhost:8791" });
  }
  const supervisor = path.join(dir, "supervisor");
  if (initialize) await M.initialize({ dir: supervisor, players, ...modelOptions, now: 1000 });
  const children = new Map();
  return { dir: supervisor, players, children, launch(_command, args, options) {
    const side = path.basename(args.at(-1)), child = new EventEmitter();
    child.pid = side === "a" ? 1000001 : 1000002;
    child.kill = signal => { queueMicrotask(() => child.emit("exit", 0, signal)); return true; };
    assert.deepEqual(options.stdio.slice(0, 1), ["ignore"]);
    children.set(side, child); return child;
  }, async patch(side, patch) {
    const file = path.join(supervisor, side, "state.json");
    await atomicJSON(file, { ...await readJSON(file), ...patch });
  } };
}
test("match initializes each private notebook only on its own controller", async t => {
  const f = await fixture(t, { model: "test", campaign: true, notebooks: { a: "only-a", b: "only-b" } });
  for (const side of ["a", "b"]) {
    const state = await readJSON(path.join(f.dir, side, "state.json"));
    assert.equal(state.campaign, true); assert.equal(state.notebook, `only-${side}`);
    assert.ok(!JSON.stringify(state).includes(side === "a" ? "only-b" : "only-a"));
  }
  const invalid = await fixture(t, {}, false);
  await assert.rejects(M.initialize({ dir: invalid.dir, players: invalid.players, model: "test",
    notebooks: { a: "x".repeat(8001) } }), { code: "MATCH_CONFIGURATION" });
});
for (const missing of [false, true]) test(`captain gate stops unfinished with private same-context blocker closeouts (missing context: ${missing})`, async t => {
  const D = require("../system-player-run.cjs"), Gate = require("../skirmish-captain-gate.cjs");
  const f = await fixture(t, { model: "test", campaign: true, requireCaptainOrders: true, debriefBriefing: "OWN-EXISTING-QUESTIONS" });
  const before = await M.status(f.dir), pending = { action: "orders", body: { turn: 0 }, hash: "uncertain-own-mutation" };
  for (const side of ["a", "b"]) {
    if (!(missing && side === "b")) {
      await fs.mkdir(path.join(f.dir, side, "acp"), { mode: 0o700 });
      await atomicJSON(path.join(f.dir, side, "acp/session.json"), { sessionId: `original-${side}` });
    }
    await atomicJSON(path.join(f.dir, side, "observation.json"), { matchId: before.matchId, side,
      phase: "planning", turn: 0, time: 0, own: [] });
    if (missing) await f.patch(side, { pending });
  }
  let stopped = 0, polls = 0, live = 0, reflections = 0;
  const disclosed = new Set();
  assert.equal(before.captainOrdersRequirementDisclosed, true);
  assert.equal(before.captainOrdersConstraint, Gate.playerConstraint);
  const gate = { matchId: before.matchId, phase: "failed", turn: 0, reason: Gate.reason, failingSides: ["b"] };
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, now: () => 1000,
    readCaptainGate: () => !missing && ++polls === 1 ? { matchId: before.matchId, phase: "waiting" } : gate,
    async stopCaptainExecution() { stopped++; },
    async onEvent(event) {
      if (event.type !== "controller-start") return;
      const side = event.side, dir = path.join(f.dir, side);
      assert.equal(missing && side === "b", false, "Do not replace a missing debrief context.");
      const runtime = P.playerRuntime(dir, { now: () => 1000,
        request(url, options) {
          assert.equal(stopped, 0, "Offline debrief never reconciles or retries an uncertain mutation.");
          const own = { matchId: before.matchId, side, buildId: "fixture", phase: "planning", turn: 0, time: 0,
            own: [{ id: `${side}-1`, alive: true, x: 0, y: 0, vx: 1, vy: 0, layer: 2,
              flight: { mode: "coast" }, systems: {}, inventory: [{ id: `${side}-drive`, type: "drive", hp: 10 }],
              officerRouting: { available: { choice: false, conversation: false } } }],
            contacts: [], bodies: [], rules: {}, submitted: options.method === "POST" };
          return Promise.resolve(Response.json(own));
        },
        provider: { async run({ tools, prompt, publicBriefing }) {
          if (!stopped) {
            assert.doesNotMatch(JSON.stringify({ prompt, publicBriefing }), /OWN-EXISTING-QUESTIONS|What did you intend your captains|captain_orders_missing/);
            // The experiment-specific constraint reaches each player's initial prompt, without opponent coverage.
            assert.ok(publicBriefing.includes(`Additional mission:\n${Gate.playerConstraint}`), publicBriefing);
            assert.doesNotMatch(publicBriefing, /failingSides|captainOrdersGate|captain_orders_missing/);
            disclosed.add(side);
            const { snapshotId } = await tools.situation.call({});
            await tools.orders.call({ snapshotId, briefingDeferral: "No captain provider configured.",
              hypotheses: [{ claim: "The opposing fleet may be holding beyond sensor coverage." }],
              duration: 600, hold: [{ shipIds: [`${side}-1`], purpose: "Stand by for survey cue.", untilTurn: 1 }] });
            live++;
          } else {
            assert.equal(tools.orders, undefined); assert.equal(tools.seal_draft, undefined);
            assert.ok(prompt.includes(Gate.debriefBriefing)); assert.match(prompt, /OWN-EXISTING-QUESTIONS/);
            assert.doesNotMatch(JSON.stringify({ prompt, publicBriefing }), /failingSides|captain_orders_missing/);
            const request = await tools.debrief_request.call({});
            assert.equal(request.evidence.terminalReason, "decision_limit");
            assert.ok(request.debriefBriefing.includes(Gate.debriefBriefing));
            assert.match(request.debriefBriefing, /OWN-EXISTING-QUESTIONS/);
            assert.equal(request.context.reason, "Gameplay stopped by the experiment operator after the first planning seal.");
            assert.doesNotMatch(prompt, /Gameplay stopped: decision_limit/);
            const reflection = structuredClone((await readJSON(path.join(dir, "debrief.json"))).request.schema);
            for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
              reflection[key] = [{ claim: `Own ${side} fixture experience`, confidence: "unknown", evidence: "Retained context",
                ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
            reflection.notebook = `Own ${side} lesson from stopped experiment`;
            await tools.submit_debrief.call({ reflection }); reflections++;
          }
          return { metadata: { sessionId: `original-${side}` } };
        } } });
      try {
        const step = await runtime.step();
        assert.equal(step.phase, stopped ? "complete" : "waiting", JSON.stringify(step));
      } finally { await runtime.close(); }
      f.children.get(side).emit("exit", 0, null);
    } });
  assert.equal(result.phase, "captain-orders-gated"); assert.equal(result.status, "unfinished");
  assert.equal(result.terminalReason, Gate.reason); assert.deepEqual(result.captainOrdersStop.failingSides, ["b"]);
  assert.equal(result.captainOrdersStop.debriefStatus, missing ? "pending" : "complete");
  assert.equal(stopped, 1); assert.equal(live, missing ? 0 : 2); assert.equal(reflections, missing ? 1 : 2);
  assert.deepEqual([...disclosed].sort(), missing ? [] : ["a", "b"]);
  for (const side of ["a", "b"]) {
    const dir = path.join(f.dir, side), proof = await D.status({
      playerFile: path.join(dir, "player.json"), out: path.join(dir, "debrief.json") });
    assert.equal(proof.debriefStatus, missing && side === "b" ? "pending" : "complete");
    assert.equal(proof.closeout.terminalReason, "decision_limit");
    assert.equal(proof.request.debriefBriefing, proof.closeout.debriefBriefing);
    assert.ok(proof.request.debriefBriefing.includes(Gate.debriefBriefing));
    if (missing) assert.deepEqual((await readJSON(path.join(dir, "state.json"))).pending, pending);
    assert.equal(result.players[side].control.playDeadline, before.players[side].control.playDeadline);
    assert.equal(result.players[side].control.debriefDeadline, before.players[side].control.debriefDeadline);
  }
  assert.equal((await readJSON(path.join(f.dir, "manifest.json"))).terminalReason, Gate.reason);
  await M.supervise(f.dir, { readCaptainGate() { assert.fail("Finished gate never restarts gameplay."); },
    stopCaptainExecution() { assert.fail("Do not stop the host twice."); },
    launch() { assert.fail("Finished gate never launches controllers."); }, onEvent() {} });
});
test("captain gate requires owned host hooks; disabled matches never read the gate", async t => {
  const enabled = await fixture(t, { model: "test", requireCaptainOrders: true });
  await assert.rejects(M.supervise(enabled.dir, { launch() { assert.fail("No controller launch."); } }), { code: "MATCH_CONFIGURATION" });
  const disabled = await fixture(t);
  const result = await M.supervise(disabled.dir, { launch: disabled.launch, tickMs: 1,
    readCaptainGate() { assert.fail("Disabled gate must not read coverage."); },
    stopCaptainExecution() { assert.fail("Disabled gate must not stop play."); },
    async onEvent(event) {
      if (event.type !== "controller-start") return;
      await disabled.patch(event.side, { phase: "complete" });
      disabled.children.get(event.side).emit("exit", 0, null);
    } });
  assert.equal(result.phase, "complete"); assert.equal(result.captainOrdersStop, undefined);
  assert.equal(result.requireCaptainOrders, undefined);
  assert.equal(result.captainOrdersRequirementDisclosed, undefined);
  for (const side of ["a", "b"])
    assert.doesNotMatch((await readJSON(path.join(disabled.dir, side, "state.json"))).briefing || "", /captain-orders test/);
});
test("shared model initialization retains the legacy model and persists both resolved models", async t => {
  const f = await fixture(t), result = await M.status(f.dir);
  assert.equal(result.model, "test-model");
  assert.deepEqual(result.models, { a: "test-model", b: "test-model" });
  assert.deepEqual((await readJSON(path.join(f.dir, "manifest.json"))).models, result.models);
  for (const side of ["a", "b"]) assert.equal(result.players[side].model, "test-model");
});
for (const missing of [false, true]) test(`host death closes retained contexts offline (missing opponent: ${missing})`, async t => {
  const D = require("../system-player-run.cjs"), f = await fixture(t), before = await M.status(f.dir);
  const pending = { action: "orders", body: { turn: 6 }, hash: "uncertain-own-mutation" };
  for (const side of ["a", "b"]) {
    if (!(missing && side === "b")) {
      await fs.mkdir(path.join(f.dir, side, "acp"), { mode: 0o700 });
      await atomicJSON(path.join(f.dir, side, "acp/session.json"), { sessionId: `original-${side}` });
    }
    await atomicJSON(path.join(f.dir, side, "observation.json"), {
      matchId: before.matchId, side, phase: "planning", turn: 6, time: 446, own: [] });
    await f.patch(side, { pending });
  }
  let debriefs = 0;
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, now: () => 1000,
    readHostFailure: () => ({ exitCode: null, signal: "SIGABRT" }),
    async onEvent(event) {
      if (event.type !== "controller-start") return;
      const side = event.side, dir = path.join(f.dir, side);
      assert.equal(missing && side === "b", false, "Never create a replacement context.");
      const runtime = P.playerRuntime(dir, { now: () => 1000,
        request() { assert.fail("Offline host failure closeout must never request the game server."); },
        provider: { async run({ tools }) {
          assert.equal(tools.orders, undefined);
          const request = await tools.debrief_request.call({});
          assert.equal(request.evidence.terminalReason, "error");
          const reflection = structuredClone((await readJSON(path.join(dir, "debrief.json"))).request.schema);
          for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
            reflection[key] = [{ claim: "Unknown beyond own fixture context", evidence: "Own fixture turn 6",
              confidence: "unknown", ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
          await tools.submit_debrief.call({ reflection }); debriefs++;
          return { metadata: { sessionId: `original-${side}` } };
        } } });
      try { assert.equal((await runtime.step()).phase, "complete"); } finally { await runtime.close(); }
      f.children.get(side).emit("exit", 0, null);
    } });
  assert.equal(result.phase, "host-failed");
  assert.equal(result.status, "unfinished");
  assert.equal(result.hostStop.debriefStatus, missing ? "pending" : "complete");
  assert.equal(debriefs, missing ? 1 : 2);
  for (const side of ["a", "b"]) {
    const dir = path.join(f.dir, side), proof = await D.status({
      playerFile: path.join(dir, "player.json"), out: path.join(dir, "debrief.json") });
    assert.equal(proof.debriefStatus, missing && side === "b" ? "pending" : "complete");
    assert.equal(proof.closeout.terminalReason, "error");
    assert.equal(proof.closeout.errorCode, "SKIRMISH_HOST_EXIT");
    assert.deepEqual((await readJSON(path.join(dir, "state.json"))).pending, pending);
    assert.equal(result.players[side].control.playDeadline, before.players[side].control.playDeadline);
  }
  await M.supervise(f.dir, { launch() { assert.fail("A failed host cannot reopen gameplay."); }, onEvent() {} });
});
test("one blocked original context cannot prevent the surviving opponent's offline host closeout", async t => {
  const D = require("../system-player-run.cjs"), f = await fixture(t);
  for (const side of ["a", "b"]) {
    await fs.mkdir(path.join(f.dir, side, "acp"), { mode: 0o700 });
    await atomicJSON(path.join(f.dir, side, "acp/session.json"), { sessionId: `original-${side}` });
  }
  let completion;
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, now: () => 1000,
    readHostFailure: () => ({ exitCode: 1 }),
    async onEvent(event) {
      if (event.type !== "controller-start") return;
      if (event.side === "a") {
        const player = await P.status(path.join(f.dir, "a"));
        await f.patch("a", { phase: "blocked", controlRevision: player.control.revision });
        f.children.get("a").emit("exit", 1, null);
      } else completion = new Promise((resolve, reject) => setTimeout(() => (async () => {
        const files = { playerFile: path.join(f.dir, "b/player.json"), out: path.join(f.dir, "b/debrief.json") };
        const own = await D.status(files), reflection = structuredClone(own.request.schema);
        for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
          reflection[key] = [{ claim: "Unknown beyond own fixture context", evidence: "Own retained fixture",
            confidence: "unknown", ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
        await D.submit({ ...files, reflection }); await f.patch("b", { phase: "complete" });
        f.children.get("b").emit("exit", 0, null);
      })().then(resolve, reject), 100));
    } });
  await completion;
  assert.equal(result.phase, "host-failed");
  assert.equal(result.hostStop.debriefStatus, "pending");
  assert.equal(result.players.b.phase, "complete");
  assert.equal((await D.status({ playerFile: path.join(f.dir, "a/player.json"),
    out: path.join(f.dir, "a/debrief.json") })).debriefStatus, "pending");
});
test("defect supervision stops the opponent privately, retains mutations, and closes original contexts as unfinished", async t => {
  const D = require("../system-player-run.cjs");
  const f = await fixture(t), before = await M.status(f.dir);
  const report = { summary: "Private tool contradiction", observed: "PRIVATE-OWN-DEFECT-EVIDENCE",
    expected: "A consistent delivered result", evidenceRefs: ["turn:6"] };
  const pending = { action: "orders", body: { turn: 6, command: { duration: 600, groups: [] } }, hash: "uncertain-original" };
  for (const side of ["a", "b"]) {
    await fs.mkdir(path.join(f.dir, side, "acp"), { mode: 0o700 });
    await atomicJSON(path.join(f.dir, side, "acp", "session.json"), { sessionId: `original-${side}` });
    await atomicJSON(path.join(f.dir, side, "observation.json"), {
      matchId: before.matchId, side, phase: "planning", turn: 6, time: 3600, own: [] });
  }
  await f.patch("b", { pending });
  let reported = false, debriefs = 0, opponentStopped = false;
  const launch = (...args) => {
    const child = f.launch(...args);
    if (path.basename(args[1].at(-1)) === "b") {
      const kill = child.kill;
      child.kill = signal => { opponentStopped = true; return kill(signal); };
    }
    return child;
  };
  const result = await M.supervise(f.dir, { launch, tickMs: 1, now: () => 1000, onEvent: async event => {
    if (event.type !== "controller-start") return;
    const side = event.side, dir = path.join(f.dir, side);
    if (side === "b" && !opponentStopped) return;
    const runtime = P.playerRuntime(dir, { now: () => 1000,
      request: async () => {
        assert.equal(reported, false, "No API requests after the defect intent.");
        return Response.json({ matchId: before.matchId, side, buildId: "fake", phase: "planning",
          turn: 6, time: 3600, own: [], rules: {}, contacts: [], bodies: [] });
      },
      provider: { async run({ tools, prompt, publicBriefing }) {
        if (!reported) {
          assert.equal(side, "a");
          const receipt = await tools.report_game_defect.call(report);
          assert.equal(receipt.terminalReason, "defect_reported"); reported = true;
        } else {
          assert.ok(opponentStopped, "Stop the opponent before closeout.");
          const request = await tools.debrief_request.call({});
          assert.equal(request.evidence.terminalReason, side === "a" ? "defect_reported" : "opponent_stopped");
          if (side === "a") assert.deepEqual(request.evidence.defectReport, report);
          else assert.doesNotMatch(JSON.stringify({ request, prompt, publicBriefing }), /PRIVATE-OWN-DEFECT-EVIDENCE|Private tool contradiction/);
          const reflection = structuredClone((await readJSON(path.join(dir, "debrief.json"))).request.schema);
          for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
            reflection[key] = [{ claim: "Unknown beyond own fixture context", evidence: "Own fixture turn 6",
              confidence: "unknown", ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
          await tools.submit_debrief.call({ reflection }); debriefs++;
        }
        return { metadata: { sessionId: `original-${side}` } };
      } } });
    try { await runtime.step(); } finally { await runtime.close(); }
    f.children.get(side).emit("exit", 0, null);
  } });
  assert.equal(result.phase, "defect_reported"); assert.equal(result.status, "unfinished");
  assert.equal(result.terminalReason, "defect_reported");
  assert.equal(result.defectStop.side, "a"); assert.equal(result.defectStop.summary, report.summary);
  assert.equal(result.defectStop.debriefStatus, "complete"); assert.equal(debriefs, 2);
  assert.deepEqual((await readJSON(path.join(f.dir, "b", "state.json"))).pending, pending);
  const manifest = await readJSON(path.join(f.dir, "manifest.json"));
  assert.equal(manifest.status, "unfinished"); assert.equal(manifest.defectReport.summary, report.summary);
  assert.equal(manifest.defectReport.side, "a");
  assert.equal(manifest.terminalReason, "defect_reported");
  for (const side of ["a", "b"]) {
    const dir = path.join(f.dir, side);
    assert.equal((await D.status({ playerFile: path.join(dir, "player.json"),
      out: path.join(dir, "debrief.json") })).debriefStatus, "complete");
    assert.equal(result.players[side].control.playDeadline, before.players[side].control.playDeadline);
    assert.equal(result.players[side].control.debriefDeadline, before.players[side].control.debriefDeadline);
  }
  const again = await M.supervise(f.dir, { launch() { assert.fail("Defect stop cannot silently reopen gameplay."); }, onEvent() {} });
  assert.equal(again.phase, "defect_reported");
});
test("pending defect closeouts require explicit recovery and status verifies offline completions", async t => {
  const D = require("../system-player-run.cjs"), Defect = require("../game-defect.cjs");
  const f = await fixture(t), before = await M.status(f.dir);
  const reflection = request => {
    const result = structuredClone(request.schema);
    for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
      result[key] = [{ claim: "Unknown beyond own recovery fixture", evidence: "Retained own fixture context",
        confidence: "unknown", ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
    return result;
  };
  for (const side of ["a", "b"]) {
    await fs.mkdir(path.join(f.dir, side, "acp"), { mode: 0o700 });
    await atomicJSON(path.join(f.dir, side, "acp", "session.json"), { sessionId: `original-${side}` });
  }
  await Defect.record(path.join(f.dir, "a"), { matchId: before.matchId, side: "a" },
    { summary: "Recovery fixture defect", observed: "Own broken tool", expected: "A usable tool" },
    { stopDirectory: f.dir });
  const pending = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, now: () => 1000,
    async onEvent(event) {
      if (event.type !== "controller-start") return;
      await P.control(path.join(f.dir, event.side), { paused: true });
      f.children.get(event.side).emit("exit", 0, null);
    } });
  assert.equal(pending.defectStop.stage, "finished");
  assert.equal(pending.defectStop.debriefStatus, "pending");
  await M.supervise(f.dir, { launch() { assert.fail("Pending closeouts need an explicit recovery."); }, onEvent() {} });
  const files = side => ({ playerFile: path.join(f.dir, side, "player.json"), out: path.join(f.dir, side, "debrief.json") });
  const own = await D.status(files("a"));
  await D.submit({ ...files("a"), reflection: reflection(own.request) });
  await P.control(path.join(f.dir, "b"), { paused: false });
  let resumed = 0;
  const complete = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, now: () => 1000,
    async onEvent(event) {
      if (event.type !== "controller-start") return;
      assert.equal(event.side, "b", "Completed offline closeouts never invoke the provider again.");
      const dir = path.join(f.dir, "b"), runtime = P.playerRuntime(dir, { now: () => 1000,
        request() { assert.fail("Defect recovery cannot reopen gameplay."); },
        provider: { async run({ tools }) {
          assert.deepEqual(Object.keys(tools), ["debrief_request", "submit_debrief"]);
          const request = await tools.debrief_request.call({});
          assert.equal(request.evidence.terminalReason, "opponent_stopped");
          await tools.submit_debrief.call({ reflection: reflection((await readJSON(path.join(dir, "debrief.json"))).request) }); resumed++;
          return { metadata: { sessionId: "original-b" } };
        } } });
      try { await runtime.step(); } finally { await runtime.close(); }
      f.children.get("b").emit("exit", 0, null);
    } });
  assert.equal(resumed, 1);
  assert.equal(complete.defectStop.debriefStatus, "complete");
  const filename = path.join(f.dir, "supervisor.json"), stale = await readJSON(filename);
  await atomicJSON(filename, { ...stale, defectStop: { ...stale.defectStop, debriefStatus: "pending" } });
  assert.equal((await M.status(f.dir)).defectStop.debriefStatus, "complete", "Durable reflection proofs override stale supervisor status.");
});
test("match initialization durably forwards optional debrief-only questions to both own controllers", async t => {
  const debriefBriefing = "Explain own evidence, decisions and confidence using existing reflection fields.";
  const f = await fixture(t, { model: "test-model", debriefBriefing });
  assert.equal((await readJSON(path.join(f.dir, "manifest.json"))).debriefBriefing, debriefBriefing);
  for (const side of ["a", "b"])
    assert.equal((await readJSON(path.join(f.dir, side, "state.json"))).debriefBriefing, debriefBriefing);
});
test("per-side mission briefings stay with their own persistent commander", async t => {
  const briefings = { a: "Defender: extract the single relic.", b: "Attacker: prevent defender extraction." };
  const f = await fixture(t, { model: "test-model", briefing: "fallback", briefings });
  for (const side of ["a", "b"])
    assert.equal((await readJSON(path.join(f.dir, side, "state.json"))).briefing, briefings[side]);
  assert.deepEqual((await M.status(f.dir)).briefings, briefings);
});
test("distinct side models survive status and supervisor restarts without caller mutation", async t => {
  const models = Object.freeze({ a: "gpt-6.2-sol", b: "claude-sonnet-5.5" });
  const f = await fixture(t, { models }), before = await M.status(f.dir);
  assert.deepEqual(before.models, models);
  assert.deepEqual((await readJSON(path.join(f.dir, "manifest.json"))).models, models);
  for (const side of ["a", "b"]) assert.equal(before.players[side].model, models[side]);
  let clock = 1000;
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, now: () => clock, onEvent: async e => {
    if (e.type === "controller-exit") clock += 2000;
    if (e.type !== "controller-start") return;
    assert.equal((await P.status(path.join(f.dir, e.side))).model, models[e.side]);
    if (e.side === "a" && e.attempt === 1) f.children.get("a").emit("exit", 1, null);
    else { await f.patch(e.side, { phase: "complete" }); f.children.get(e.side).emit("exit", 0, null); }
  } });
  assert.equal(result.phase, "complete");
  assert.deepEqual(result.models, models);
  assert.equal(result.events.filter(e => e.type === "controller-start" && e.side === "a").length, 2);
  for (const side of ["a", "b"]) assert.equal(result.players[side].model, models[side]);
});
test("legacy manifests without a models map still support status and supervision", async t => {
  const f = await fixture(t), filename = path.join(f.dir, "manifest.json");
  const manifest = await readJSON(filename);
  delete manifest.models;
  await atomicJSON(filename, manifest);
  assert.equal((await M.status(f.dir)).model, "test-model");
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, onEvent: async e => {
    if (e.type !== "controller-start") return;
    assert.equal((await P.status(path.join(f.dir, e.side))).model, "test-model");
    await f.patch(e.side, { phase: "complete" });
    f.children.get(e.side).emit("exit", 0, null);
  } });
  assert.equal(result.phase, "complete");
  assert.equal(result.model, "test-model");
});
test("invalid model configuration fails before any supervisor or player initialization", async t => {
  const f = await fixture(t, {}, false);
  const invalid = [
    {}, { model: null }, { model: "" }, { model: " \t" }, { model: 42 },
    { models: null }, { models: [] }, { models: "test-model" }, { models: {} },
    { models: { a: "a-model" } }, { models: { b: "b-model" } },
    { models: { a: "a-model", b: undefined } }, { models: { a: "a-model", b: 42 } },
    { models: { a: "", b: "b-model" } }, { models: { a: "a-model", b: " " } },
    { models: { a: "a-model", b: "b-model", c: "c-model" } },
    { model: "shared", models: { a: "a-model", b: "b-model" } },
  ];
  for (const options of invalid) {
    await assert.rejects(M.initialize({ dir: f.dir, players: f.players, ...options }), {
      code: "MATCH_CONFIGURATION", message: /Supply either a nonempty model string/,
    });
    await assert.rejects(fs.stat(f.dir), { code: "ENOENT" });
  }
});
test("supervisor restarts an unexpected exit without replacing credentials, pending commands or deadlines", async t => {
  const f = await fixture(t), before = await M.status(f.dir);
  const pending = { action: "orders", body: { turn: 3, command: { groups: [] } }, hash: "pending-hash" };
  await f.patch("a", { pending });
  let clock = 1000;
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, now: () => clock, onEvent: async e => {
    if (e.type === "controller-exit") clock += 2000;
    if (e.type !== "controller-start") return;
    if (e.side === "a" && e.attempt === 1) f.children.get("a").emit("exit", 1, null);
    else { await f.patch(e.side, { phase: "complete" }); f.children.get(e.side).emit("exit", 0, null); }
  } });
  assert.equal(result.phase, "complete");
  assert.equal(result.players.a.control.playDeadline, before.players.a.control.playDeadline);
  assert.equal(result.players.a.pending.hash, pending.hash);
  assert.equal((await readJSON(path.join(f.dir, "a", "state.json"))).pending.body.turn, 3);
  assert.equal(result.events.filter(e => e.type === "controller-start" && e.side === "a").length, 2);
  assert.equal((await readJSON(path.join(f.dir, "a", "player.json"))).token, "a-private");
  assert.equal(JSON.stringify(result.events).includes("a-private"), false);
});
test("transient network recovery remains live without pausing the match or changing budgets", async t => {
  const f = await fixture(t), before = await M.status(f.dir), stop = new AbortController();
  for (const side of ["a", "b"]) await f.patch(side, { phase: "recovering", failures: 7,
    nextAttemptAt: Date.now() + 60000, lastError: { code: "CAPTAIN_TRANSPORT", diagnostic: { category: "dns", rootCode: "ENOTFOUND" } } });
  let starts = 0;
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, signal: stop.signal, onEvent: async e => {
    if (e.type === "controller-start" && ++starts === 2) stop.abort();
  } });
  assert.equal(result.phase, "stopped");
  assert.equal(result.events.some(e => e.type === "controller-blocked"), false);
  for (const side of ["a", "b"]) assert.deepEqual(result.players[side].control, before.players[side].control);
});
test("explicit operator resume resets exhausted process restart allowance once per control revision", async t => {
  const f = await fixture(t), file = path.join(f.dir, "supervisor.json"), old = await readJSON(file);
  old.players = { a: { starts: 5, consecutiveExits: 5, nextStartAt: 9999999999999 } };
  await atomicJSON(file, old);
  await f.patch("a", { phase: "blocked" });
  await P.control(path.join(f.dir, "a"), { paused: false });
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, onEvent: async e => {
    if (e.type !== "controller-start") return;
    await f.patch(e.side, { phase: "complete" });
    f.children.get(e.side).emit("exit", 0, null);
  } });
  assert.equal(result.phase, "complete");
  assert.equal(result.events.filter(e => e.type === "controller-start" && e.side === "a").length, 1);
});
test("unrecoverable player failure pauses this match visibly without manufacturing debriefs", async t => {
  const f = await fixture(t);
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, onEvent: async e => {
    if (e.type === "controller-start") await f.patch(e.side, {
      phase: e.side === "a" ? "blocked" : "waiting", lastError: e.side === "a" ? { code: "CAPTAIN_CONFIGURATION" } : null });
  } });
  assert.equal(result.phase, "blocked");
  assert.ok(result.players.a.control.paused && result.players.b.control.paused);
  assert.equal(await readJSON(path.join(f.dir, "a", "debrief.json"), true), null);
  assert.equal(await readJSON(path.join(f.dir, "b", "debrief.json"), true), null);
});
for (const phase of ["blocked", "paused"]) {
  test(`explicit newer unpause launches a ${phase} player without acknowledging control or changing retained context`, async t => {
    const f = await fixture(t), sessions = {}, credentials = {};
    const pending = { action: "orders", body: { turn: 3, command: { groups: [] } }, hash: "retained-command" };
    for (const side of ["a", "b"]) {
      await f.patch(side, { phase, pending });
      await P.control(path.join(f.dir, side), { paused: true });
      const acp = path.join(f.dir, side, "acp");
      await fs.mkdir(acp, { mode: 0o700 });
      sessions[side] = { sessionId: `original-${side}`, model: "test-model",
        context: { usedUpperBound: 57192, deliveredUpperBound: 57192, windowTokens: 272000 } };
      await atomicJSON(path.join(acp, "session.json"), sessions[side]);
      credentials[side] = await fs.readFile(path.join(f.dir, side, "player.json"), "utf8");
    }
    const before = await M.status(f.dir);
    for (const side of ["a", "b"]) await P.control(path.join(f.dir, side), { paused: false });
    const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, onEvent: async e => {
      if (e.type !== "controller-start") return;
      const player = await P.status(path.join(f.dir, e.side));
      assert.equal(player.phase, phase, "The supervisor must leave acknowledgment to the runtime.");
      assert.equal(player.controlRevision, before.players[e.side].controlRevision);
      assert.ok(player.control.revision > player.controlRevision);
      await f.patch(e.side, { phase: "complete", controlRevision: player.control.revision });
      f.children.get(e.side).emit("exit", 0, null);
    } });
    assert.equal(result.phase, "complete");
    assert.equal(result.events.filter(e => e.type === "controller-start").length, 2);
    for (const side of ["a", "b"]) {
      assert.equal(result.players[side].control.paused, false);
      assert.equal(result.players[side].control.playDeadline, before.players[side].control.playDeadline);
      assert.equal(result.players[side].control.debriefDeadline, before.players[side].control.debriefDeadline);
      assert.deepEqual(await readJSON(path.join(f.dir, side, "acp", "session.json")), sessions[side]);
      assert.deepEqual((await readJSON(path.join(f.dir, side, "state.json"))).pending, pending);
      assert.equal(await fs.readFile(path.join(f.dir, side, "player.json"), "utf8"), credentials[side]);
    }
  });
  test(`unchanged ${phase} state remains blocked without a newer explicit unpause`, async t => {
    const f = await fixture(t);
    await P.control(path.join(f.dir, "a"), { paused: false });
    const acknowledged = (await P.status(path.join(f.dir, "a"))).control.revision;
    await f.patch("a", { phase, controlRevision: acknowledged, lastError: { code: "CAPTAIN_CONFIGURATION" } });
    await f.patch("b", { phase: "complete" });
    const result = await M.supervise(f.dir, {
      launch() { assert.fail("An unchanged blocked/paused player must not be launched."); }, onEvent() {},
    });
    assert.equal(result.phase, "blocked");
    assert.equal(result.players.a.phase, phase);
    assert.deepEqual(result.players.a.lastError, { code: "CAPTAIN_CONFIGURATION" });
    assert.equal(await readJSON(path.join(f.dir, "a", "debrief.json"), true), null);
  });
}
test("explicit pause prevents launch even when its newer control revision is not acknowledged", async t => {
  const f = await fixture(t), before = await P.status(path.join(f.dir, "a"));
  await P.control(path.join(f.dir, "a"), { paused: true });
  await f.patch("b", { phase: "complete" });
  const result = await M.supervise(f.dir, {
    launch() { assert.fail("A pending pause must never be treated as resume permission."); }, onEvent() {},
  });
  assert.equal(result.phase, "blocked");
  assert.equal(result.players.a.phase, "ready");
  assert.equal(result.players.a.controlRevision, before.controlRevision);
  assert.equal(result.players.a.control.playDeadline, before.control.playDeadline);
  assert.equal(result.players.a.control.debriefDeadline, before.control.debriefDeadline);
});
test("supervisor does not duplicate or signal an unowned live controller after restart", async t => {
  const f = await fixture(t);
  await f.patch("a", { phase: "blocked" });
  await P.control(path.join(f.dir, "a"), { paused: false });
  const release = await lock(path.join(f.dir, "a", "runner-lock"));
  try {
    await assert.rejects(M.supervise(f.dir, { launch() { assert.fail("No duplicate process."); }, onEvent() {} }), { code: "MATCH_RUNNING" });
    assert.equal((await readJSON(path.join(f.dir, "a", "runner-lock", "process.lock"))).pid, process.pid);
  } finally { await release(); }
});
test("overdue active operation receives a graceful restart and retains its player storage", async t => {
  const f = await fixture(t);
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, now: () => 10000, staleMs: 100,
    onEvent: async e => {
      if (e.type === "controller-start") {
        if (e.side === "a" && e.attempt === 1) {
          await f.patch("a", { phase: "playing", activity: { kind: "acp", startedAt: 1 } });
        } else {
          await f.patch(e.side, { phase: "complete", activity: null });
          f.children.get(e.side).emit("exit", 0, null);
        }
      }
      if (e.type === "controller-exit" && e.side === "a") {
        // Advance only the supervisor's retry gate, not a gameplay deadline.
        const file = path.join(f.dir, "a", "state.json");
        await atomicJSON(file, { ...await readJSON(file), phase: "complete", activity: null });
      }
    } });
  assert.equal(result.phase, "complete");
  assert.ok(result.events.some(e => e.type === "controller-restarting"));
  assert.equal((await P.status(path.join(f.dir, "a"))).model, "test-model");
});
// Drives one supervisor tick per readHostFailure call with a deterministic one-minute clock.
async function timedPlanning(t, { ticks, step, ...options }) {
  const f = await fixture(t), stop = new AbortController();
  const planning = (turn, submitted = false) => ({ turn, time: turn * 600, phase: "planning", resolving: false, submitted });
  await f.patch("a", { phase: "playing", boundary: planning(1) });
  await f.patch("b", { phase: "waiting", boundary: planning(1, true) });
  let clock = 1000, tick = 0;
  const result = await M.supervise(f.dir, { launch: f.launch, tickMs: 1, signal: stop.signal, now: () => clock, ...options,
    readHostFailure: async () => {
      if (tick === ticks) { stop.abort(); return null; }
      clock += 60000; tick++;
      await step({ f, tick, planning, clock });
      return null;
    }, onEvent() {} });
  return { f, result, clock };
}
const toolCall = async (f, side, calls, tool = "draft_edit") =>
  f.patch(side, { decisionActivity: { calls, at: 1, tool, ok: true, turn: 1, time: 600, phase: "planning" } });
for (const [ticks, restarted] of [[6, false], [8, true]]) test(`supervisor allows five-minute commander work but bounds a hung operation (${ticks} ticks)`, async t => {
  const { result } = await timedPlanning(t, { ticks, step: async ({ f, tick, clock }) => {
    if (tick === 1) await f.patch("a", { activity: { kind: "sdk", startedAt: clock } });
  } });
  assert.equal(result.events.some(e => e.type === "controller-restarting" &&
    e.side === "a" && e.reason === "operation-exceeded-liveness-budget"), restarted);
  if (!restarted) assert.equal(result.events.filter(e => e.type === "controller-start" && e.side === "a").length, 1);
});
test("active commander tool work defers the planning stall within the per-boundary ceiling, which resets at boundary changes", async t => {
  const { result } = await timedPlanning(t, { ticks: 60, step: async ({ f, tick, planning }) => {
    await toolCall(f, "a", tick, tick % 2 ? "preview_draft" : "validate_draft");
    if (tick === 30) {
      await f.patch("a", { boundary: planning(2) }); await f.patch("b", { boundary: planning(2, true) });
    }
  } });
  assert.equal(result.phase, "stopped");
  assert.equal(result.events.some(e => e.type === "match-stalled"), false);
  assert.equal(result.events.some(e => e.type === "planning-decision-budget-exceeded"), false);
  assert.equal(result.planningDecisionStop, undefined);
  assert.equal(result.players.a.control.playDeadline, new Date(1000 + 40 * 60000).toISOString());
});
test("planning without decision activity stalls at stallMs with the planning-inactivity timer", async t => {
  const { result } = await timedPlanning(t, { ticks: 12, step: async () => {} });
  const stalls = result.events.filter(e => e.type === "match-stalled");
  assert.equal(stalls.length, 1);
  assert.equal(stalls[0].timer, "planning-inactivity");
  assert.equal(stalls[0].phase, "planning");
  assert.equal(stalls[0].lastActivityAt, null);
  assert.equal(stalls[0].at - stalls[0].lastProgressAt, 600000);
  assert.deepEqual(result.stall.timer, "planning-inactivity");
});
test("observation polls and controller restarts without new tool activity still stall", async t => {
  const { result } = await timedPlanning(t, { ticks: 13, step: async ({ f, tick, clock }) => {
    if (tick === 1) await toolCall(f, "a", 4);
    const state = await P.status(path.join(f.dir, "a"));
    await f.patch("a", { updatedAt: clock, activity: { kind: "api", startedAt: clock },
      metrics: { ...state.metrics, apiCalls: (state.metrics?.apiCalls || 0) + 3 } });
    if (tick === 5 && f.children.get("a")) f.children.get("a").emit("exit", 1, null);
  } });
  assert.ok(result.events.some(e => e.type === "controller-exit" && e.side === "a"));
  const stall = result.events.find(e => e.type === "match-stalled");
  assert.equal(stall.timer, "planning-inactivity");
  assert.equal(stall.lastActivityAt, null, "The first durable counter observation is only a baseline.");
  assert.equal(stall.at - stall.lastProgressAt, 600000);
});
test("a commander looping on tools stops at the planning decision ceiling with a distinct reason", async t => {
  const { result } = await timedPlanning(t, { ticks: 30, planningDecisionMs: 20 * 60000,
    step: async ({ f, tick }) => toolCall(f, "a", tick) });
  assert.equal(result.events.some(e => e.type === "match-stalled"), false);
  const exceeded = result.events.filter(e => e.type === "planning-decision-budget-exceeded");
  assert.equal(exceeded.length, 1);
  assert.equal(exceeded[0].side, "a");
  assert.equal(exceeded[0].timer, "planning-decision-ceiling");
  assert.deepEqual(exceeded[0].boundary, { turn: 1, time: 600, phase: "planning" });
  assert.equal(exceeded[0].at - exceeded[0].planningSince, 20 * 60000);
  assert.equal(exceeded[0].lastActivityAt, exceeded[0].at);
  assert.equal(exceeded[0].lastActivity.tool, "draft_edit");
  assert.equal(result.planningDecisionStop.side, "a");
  for (const side of ["a", "b"])
    assert.equal(result.players[side].control.playDeadline, new Date(exceeded[0].at).toISOString());
});
test("with a running planning clock the decision ceiling is only a stall guard after the own bank plus margin", async t => {
  const { result } = await timedPlanning(t, { ticks: 50, planningDecisionMs: 20 * 60000, step: async ({ f, tick, planning }) => {
    if (tick === 1) await f.patch("a", { boundary: { ...planning(1), planningClock: { state: "running",
      remainingSeconds: 1800, incrementSeconds: 90, observedAt: 1000 } } });
    await toolCall(f, "a", tick);
  } });
  const exceeded = result.events.filter(e => e.type === "planning-decision-budget-exceeded");
  assert.equal(exceeded.length, 1);
  assert.ok(exceeded[0].at >= 1000 + 1800000 + 600000, "never before the bank could have run out plus ten minutes");
  assert.ok(exceeded[0].at - exceeded[0].planningSince > 20 * 60000);
});
test("execution stalls keep the accepted-boundary timer; tool counters and the planning ceiling do not apply", async t => {
  const { result } = await timedPlanning(t, { ticks: 12, planningDecisionMs: 60000, step: async ({ f, tick }) => {
    if (tick === 1) for (const side of ["a", "b"])
      await f.patch(side, { boundary: { turn: 1, time: 600, phase: "planning", resolving: true, submitted: true } });
    await toolCall(f, "a", tick);
  } });
  const stalls = result.events.filter(e => e.type === "match-stalled");
  assert.equal(stalls.length, 1);
  assert.equal(stalls[0].timer, "accepted-boundary");
  assert.equal(stalls[0].phase, "execution");
  assert.equal(stalls[0].lastActivityAt, null);
  assert.equal(stalls[0].at - stalls[0].lastProgressAt, 600000);
  assert.equal(result.events.some(e => e.type === "planning-decision-budget-exceeded"), false);
});
