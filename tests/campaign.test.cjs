"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true });
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const Campaign = require("../campaign.cjs"), Debrief = require("../system-player-run.cjs");
const { privateDirectory, atomicJSON, readJSON } = require("../durable-store.cjs");
const execFile = require("node:util").promisify(require("node:child_process").execFile);
async function campaignCli(dir, args, preload) {
  const command = [...(preload ? ["--require", preload] : []), path.resolve(__dirname, "../campaign.cjs"), ...args];
  return execFile(process.execPath, command, { cwd: path.resolve(__dirname, ".."), timeout: 10000 });
}
async function fixture(t) {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "campaign-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await Campaign.initialize({ dir, players: { sol: "sol-model", sonnet: "sonnet-model" } });
  return dir;
}
function reflection(request, notebook) {
  const value = structuredClone(request.schema);
  for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
    value[key] = [{ claim: "Own fixture observation; not a replay audit", confidence: "low", evidence: "Injected same-session reflection",
      ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
  value.notebook = notebook;
  return value;
}
async function completeRun(options, { pending = [], tampered = [], notebooks = {} } = {}) {
  const matchId = crypto.randomUUID();
  await privateDirectory(path.join(options.dir, "controllers"));
  for (const side of ["a", "b"]) {
    const dir = path.join(options.dir, "controllers", side);
    await privateDirectory(dir);
    const playerFile = path.join(dir, "player.json"), out = path.join(dir, "debrief.json");
    await atomicJSON(playerFile, { side, matchId, token: "secret-" + side });
    const request = await Debrief.prepare({ playerFile, out, campaign: options.campaign, terminalReason: "experiment_budget",
      lastObservation: { side, matchId, turn: 8, time: 4800, phase: "planning" } });
    if (!pending.includes(side)) {
      await Debrief.submit({ playerFile, out, reflection: reflection(request.request, notebooks[side] ?? `${side} own revised lesson from game ${matchId}`) });
      if (tampered.includes(side)) {
        const complete = await readJSON(out + ".complete.json");
        complete.reflectionHash = "changed";
        await atomicJSON(out + ".complete.json", complete);
      }
    }
  }
  const result = { matchId, phase: "complete", controllerDir: path.join(options.dir, "controllers") };
  await atomicJSON(path.join(options.dir, "status.json"), { matchId, phase: "complete", terminal: true,
    accepted: { a: { turn: 8, time: 4800 }, b: { turn: 8, time: 4800 } } });
  await atomicJSON(path.join(options.dir, "run.json"), result);
  return result;
}
test("campaign records the explicit officer configuration and forwards auth root only to its host runner", async t => {
  const endpoint = process.env.CBEAMS_DECISION1_ENDPOINT;
  process.env.CBEAMS_DECISION1_ENDPOINT = "https://decision1.example.invalid";
  t.after(() => {
    if (endpoint === undefined) delete process.env.CBEAMS_DECISION1_ENDPOINT;
    else process.env.CBEAMS_DECISION1_ENDPOINT = endpoint;
  });
  const dir = await fixture(t);
  const game = await Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sonnet",
    officers: "decision1+luna", decisionAuthRoot: dir }, { onStart() {}, async run(options) {
      assert.equal(options.officers, "decision1+luna"); assert.equal(options.decisionAuthRoot, dir);
      return completeRun(options, { pending: ["a", "b"] });
    } });
  assert.equal(game.officers.captainModel, "gpt-6-luna");
  assert.equal((await Campaign.status(dir)).officers.mode, "decision1+luna");
  assert.equal(JSON.stringify(game).includes("decision-captain-auth"), false);
});
test("campaign rejects an over-limit effective briefing before creating a game", async t => {
  const dir = await fixture(t), shared = path.join(dir, "shared.txt"), sideB = path.join(dir, "side-b.txt");
  await fs.writeFile(shared, "x".repeat(2000)); await fs.writeFile(sideB, "y".repeat(100));
  await assert.rejects(campaignCli(dir, ["next", "--dir", dir, "--scenario", "skirmish",
    "--a", "sol", "--b", "sonnet", "--briefing", shared, "--briefing-b", sideB,
    "--require-captain-orders"]), error => {
    const result = JSON.parse(error.stderr);
    assert.equal(result.code, "CAMPAIGN_CONFIGURATION");
    assert.match(result.message, /side a is \d+ characters \(limit 4000/);
    assert.match(result.message, /scenario \d+, experimental 2000 \(files 1=2000\), captain-orders \d+, separators \d+/);
    return true;
  });
  assert.deepEqual((await readJSON(path.join(dir, "campaign.json"))).games, []);
  await assert.rejects(fs.stat(path.join(dir, "games")), { code: "ENOENT" });
});
test("campaign records gated unfinished experiments, promotes their verified notebooks, and keeps live briefings unchanged", async t => {
  const dir = await fixture(t), gate = { phase: "failed", turn: 0, reason: "captain_orders_missing", failingSides: ["b"] };
  const game = await Campaign.next({ dir, scenario: "relic-run", a: "sol", b: "sonnet",
    requireCaptainOrders: true, briefings: { a: "Own A mission", b: "Own B mission" } }, {
    onStart() {}, async run(options) {
      assert.equal(options.requireCaptainOrders, true);
      assert.deepEqual(options.briefings, { a: "Own A mission", b: "Own B mission" });
      const result = await completeRun(options);
      Object.assign(result, { endedAt: Date.now(), phase: "captain-orders-gated", captainOrdersGate: gate,
        captainOrdersRequirementDisclosed: true,
        captainOrdersStop: { ...gate, debriefStatus: "complete", stage: "finished" } });
      await atomicJSON(path.join(options.dir, "run.json"), result);
      return result;
    },
  });
  assert.equal(game.phase, "captain-orders-gated"); assert.equal(game.status, "unfinished");
  assert.equal(game.terminalReason, gate.reason); assert.deepEqual(game.captainOrdersStop.failingSides, ["b"]);
  assert.equal(game.closeouts.a.debriefStatus, "complete"); assert.equal(game.notebookVersions.b.produced, 1);
  const status = await Campaign.status(dir);
  assert.equal(status.requireCaptainOrders, true); assert.equal(status.status, "unfinished");
  assert.equal(status.terminalReason, gate.reason); assert.equal(status.phase, "captain-orders-gated");
  assert.deepEqual(status.captainOrdersGate, gate);
  assert.equal(game.captainOrdersRequirementDisclosed, true); assert.equal(status.captainOrdersRequirementDisclosed, true);
  await Campaign.next({ dir, scenario: "relic-run", a: "sol", b: "sonnet" }, { onStart() {}, async run(options) {
    assert.equal(options.requireCaptainOrders, undefined);
    return completeRun(options);
  } });
  assert.equal((await Campaign.status(dir)).requireCaptainOrders, undefined);
});
test("campaign resume can opt in and retains the gate on later resumptions", async t => {
  const dir = await fixture(t), interrupted = await interruptGame(dir);
  const first = await Campaign.resume({ dir, requireCaptainOrders: true }, { async resume(options) {
    assert.equal(options.requireCaptainOrders, true);
    return { matchId: interrupted.matchId, phase: "interrupted" };
  } });
  assert.equal(first.requireCaptainOrders, true);
  await Campaign.resume({ dir }, { async resume(options) {
    assert.equal(options.requireCaptainOrders, true);
    return { matchId: interrupted.matchId, phase: "interrupted" };
  } });
  assert.equal((await Campaign.status(dir)).requireCaptainOrders, true);
});
test("campaign promotes verified private notebooks with provenance and carries them across sides, roles and scenarios", async t => {
  const dir = await fixture(t), events = [];
  assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
  const initial = await Campaign.status(dir);
  assert.equal(initial.phase, "ready"); assert.deepEqual(initial.notebookVersions, { sol: 0, sonnet: 0 });
  const start = async event => {
    events.push(event);
    const campaign = await readJSON(path.join(dir, "campaign.json")), game = campaign.games.at(-1);
    assert.equal(game.statusFile, event.statusFile);
    assert.equal(game.phase, "starting");
    assert.equal(await readJSON(event.statusFile, true), null, "Watcher path is published before running.");
  };
  const first = await Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sonnet", defenderSide: "b" }, {
    onStart: start, run: async options => {
      assert.deepEqual(options.notebooks, { a: "", b: "" });
      assert.equal(options.campaign, true); assert.equal(options.provider, "sdk");
      assert.deepEqual(options.models, { a: "sol-model", b: "sonnet-model" });
      return completeRun(options, { notebooks: { a: "SOL_PRIVATE_LESSON: observed in first game; low confidence, scout applicability; no counterexample.",
        b: "SONNET_PRIVATE_LESSON: first-game interpretation, low confidence; scope unknown, test counterexamples." } });
    },
  });
  assert.equal(first.sides.a.role, "attacker"); assert.equal(first.sides.b.role, "defender");
  assert.equal(first.notebookVersions.a.produced, 1);
  const solFile = path.join(dir, "notebooks/sol/v1.md"), solBytes = await fs.readFile(solFile, "utf8");
  assert.match(solBytes, /"game": 1/); assert.ok(solBytes.includes(first.matchId));
  assert.match(solBytes, /"scenario": "skirmish"/); assert.match(solBytes, /"side": "a"/);
  assert.match(solBytes, /"role": "attacker"/); assert.match(solBytes, /"model": "sol-model"/);
  assert.match(solBytes, /"terminalReason": "experiment_budget"/);
  assert.ok(solBytes.includes(first.closeouts.a.reflectionHash));
  assert.equal((await fs.stat(solFile)).mode & 0o777, 0o600);
  const second = await Campaign.next({ dir, scenario: "relic-run", a: "sonnet", b: "sol" }, {
    onStart: start, run: async options => {
      assert.ok(options.notebooks.a.startsWith("SONNET_PRIVATE_LESSON"));
      assert.ok(!options.notebooks.a.includes("SOL_PRIVATE_LESSON"));
      assert.ok(options.notebooks.b.startsWith("SOL_PRIVATE_LESSON"));
      assert.ok(!options.notebooks.b.includes("SONNET_PRIVATE_LESSON"));
      return completeRun(options, { pending: ["b"], notebooks: { a: "SONNET_REVISED_LESSON: complete replacement, game two observed own path; confidence low." } });
    },
  });
  assert.equal(second.phase, "closeout-pending");
  assert.equal(second.sides.a.role, "commander");
  assert.deepEqual(second.notebookVersions.b, { identity: "sol", previous: 1, current: 1, produced: null,
    retainedPrevious: true, reason: "pending" });
  assert.equal(await fs.readFile(solFile, "utf8"), solBytes);
  await assert.rejects(fs.stat(path.join(dir, "notebooks/sol/v2.md")), { code: "ENOENT" });
  assert.equal(second.notebookVersions.a.produced, 2);
  const status = await Campaign.status(dir);
  assert.deepEqual(status.notebookVersions, { sol: 1, sonnet: 2 });
  assert.equal(status.currentGame, 2); assert.equal(status.accepted.a.turn, 8);
  assert.equal(status.campaignPhase, "closeout-pending");
  assert.equal(events.length, 2);
  const digest = await Campaign.digest(dir), content = await fs.readFile(digest.file, "utf8");
  for (const value of ["SOL_PRIVATE_LESSON", "SONNET_REVISED_LESSON", "v1:", "v2:", "wentWrong", "painPoints",
    "balanceHypotheses", "improvements", "doDifferently", "sol, side a, attacker", "sonnet, side a, commander"])
    assert.ok(content.includes(value), value);
  assert.doesNotMatch(content, /secret-a|secret-b/);
  assert.equal((await fs.stat(digest.file)).mode & 0o777, 0o600);
});
test("unverified completions never replace notebooks; failed runs retain discoverable evidence", async t => {
  const dir = await fixture(t);
  const bad = await Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sonnet" }, { onStart() {},
    run: options => completeRun(options, { tampered: ["a"], pending: ["b"] }) });
  assert.equal(bad.closeouts.a.debriefStatus, "unavailable");
  assert.equal(bad.notebookVersions.a.current, 0); assert.equal(bad.notebookVersions.b.current, 0);
  assert.equal(bad.phase, "closeout-pending");
  const failed = await Campaign.next({ dir, scenario: "relic-run", a: "sol", b: "sonnet" }, {
    onStart() {}, async run() {
      throw Object.assign(new Error("not retained in campaign data (/private/controllers/a/player.json; token=secret-token)"),
        { code: "HOST_FAILED" });
    },
  });
  assert.equal(failed.phase, "failed"); assert.equal(failed.error, "HOST_FAILED");
  const failure = await readJSON(path.join(dir, failed.runDir, "failure.json"));
  assert.equal(failure.code, "HOST_FAILED");
  assert.match(failure.message, /not retained in campaign data/);
  assert.ok(failure.message.length <= 500);
  assert.doesNotMatch(failure.message, /secret-token|player\.json|\/private/);
  assert.equal(failed.closeouts.a.debriefStatus, "not_started");
  assert.equal(failed.notebookVersions.a.retainedPrevious, true);
});
test("campaign refuses unknown identities, live overlap, notebook tampering and directory escapes", async t => {
  const dir = await fixture(t);
  await assert.rejects(Campaign.initialize({ dir, players: { sol: "s", sonnet: "t" } }), /Campaign exists/);
  await assert.rejects(Campaign.next({ dir, scenario: "skirmish", a: "missing", b: "sonnet" }), /identities/);
  await assert.rejects(Campaign.initialize({ dir: ".", players: { sol: "s", sonnet: "t" } }), /under this worktree/);
  await assert.rejects(Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sol" }), /distinct/);
  const first = await Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sonnet" }, { onStart() {}, run: completeRun });
  const saved = await readJSON(path.join(dir, "campaign.json"));
  saved.games.push({ number: 2, phase: "running" }); await atomicJSON(path.join(dir, "campaign.json"), saved);
  await assert.rejects(Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sonnet" }), /unresolved/);
  saved.games.pop(); await atomicJSON(path.join(dir, "campaign.json"), saved);
  await fs.appendFile(path.join(dir, "notebooks/sol/v1.md"), "\nchanged");
  await assert.rejects(Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sonnet" }), /integrity/);
  assert.equal((await readJSON(path.join(dir, "campaign.json"))).games[0].matchId, first.matchId);
});
async function interruptGame(dir, { pending = ["a", "b"] } = {}) {
  const stop = new AbortController();
  return Campaign.next({ dir, scenario: "relic-run", a: "sol", b: "sonnet", signal: stop.signal }, {
    onStart() {}, async run(options) {
      const result = await completeRun(options, { pending });
      result.phase = "interrupted";
      await atomicJSON(path.join(options.dir, "run.json"), result);
      stop.abort("SIGTERM");
      return result;
    },
  });
}
test("campaign interruptions remain unresolved; resume records original durable closeouts and notebooks", async t => {
  const dir = await fixture(t);
  const interrupted = await interruptGame(dir, { pending: ["b"] });
  assert.equal(interrupted.phase, "interrupted"); assert.equal(interrupted.endedAt, undefined);
  assert.deepEqual((await Campaign.status(dir)).notebookVersions, { sol: 0, sonnet: 0 });
  await assert.rejects(Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sonnet" }), /unresolved/);
  const game = await Campaign.resume({ dir }, { async resume(options) {
    assert.equal(options.dir, path.join(dir, interrupted.runDir));
    const result = await readJSON(path.join(options.dir, "run.json"));
    result.phase = "complete"; result.endedAt = Date.now();
    await atomicJSON(path.join(options.dir, "run.json"), result);
    return result;
  } });
  assert.equal(game.matchId, interrupted.matchId); assert.equal(game.phase, "closeout-pending");
  assert.ok(game.endedAt); assert.equal(game.closeouts.a.debriefStatus, "complete");
  assert.equal(game.closeouts.b.debriefStatus, "pending");
  assert.equal(game.notebookVersions.a.produced, 1); assert.equal(game.notebookVersions.b.retainedPrevious, true);
  await assert.rejects(Campaign.resume({ dir }), /No unresolved latest game/);
});
test("campaign finalize reads external endedAt without fabricating pending reflections", async t => {
  const dir = await fixture(t), game = await interruptGame(dir, { pending: ["b"] });
  const runDir = path.join(dir, game.runDir), result = await readJSON(path.join(runDir, "run.json"));
  const pending = await fs.readFile(path.join(runDir, "controllers/b/debrief.json"));
  result.phase = "complete"; result.endedAt = Date.now();
  await atomicJSON(path.join(runDir, "run.json"), result);
  const finalized = await Campaign.finalize({ dir, reason: "External supervisor finished original sessions." });
  assert.equal(finalized.matchId, game.matchId); assert.equal(finalized.endedAt, result.endedAt);
  assert.equal(finalized.phase, "closeout-pending");
  assert.equal(finalized.notebookVersions.a.produced, 1); assert.equal(finalized.notebookVersions.b.produced, null);
  assert.deepEqual(await fs.readFile(path.join(runDir, "controllers/b/debrief.json")), pending);
  assert.equal(await readJSON(path.join(runDir, "controllers/b/debrief.json.complete.json"), true), null);
  assert.deepEqual(await readJSON(path.join(runDir, "run.json")), result);
  await assert.rejects(Campaign.finalize({ dir, reason: "Repeated" }), /No unresolved latest game/);
});
test("explicit abandonment retains previous notebooks and refuses live owners or missing reasons", async t => {
  const dir = await fixture(t);
  await Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sonnet" }, { onStart() {}, run: completeRun });
  const game = await interruptGame(dir), runDir = path.join(dir, game.runDir);
  await assert.rejects(Campaign.finalize({ dir }), /nonempty --reason/);
  const saved = await readJSON(path.join(dir, "campaign.json")), run = await readJSON(path.join(runDir, "run.json"));
  await atomicJSON(path.join(runDir, "run.json"), { ...run, hostPid: process.pid });
  await assert.rejects(Campaign.finalize({ dir, reason: "Abandon" }), new RegExp(`host PID ${process.pid}`));
  assert.deepEqual(await readJSON(path.join(dir, "campaign.json")), saved);
  await atomicJSON(path.join(runDir, "run.json"), run);
  const finalized = await Campaign.finalize({ dir, reason: "Original runner lost; no further useful experiment." });
  assert.equal(finalized.phase, "abandoned"); assert.ok(finalized.endedAt);
  assert.match(finalized.finalization.reason, /Original runner lost/);
  for (const side of ["a", "b"]) {
    assert.equal(finalized.closeouts[side].debriefStatus, "pending");
    assert.equal(finalized.notebookVersions[side].current, 1);
    assert.equal(finalized.notebookVersions[side].retainedPrevious, true);
    assert.equal(await readJSON(path.join(runDir, "controllers", side, "debrief.json.complete.json"), true), null);
  }
  assert.deepEqual((await Campaign.status(dir)).notebookVersions, { sol: 1, sonnet: 1 });
});
test("campaign preserves unresolved run identity when runner fails after acceptance", async t => {
  const dir = await fixture(t);
  const failed = await Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sonnet" }, {
    onStart() {}, async run(options) {
      await atomicJSON(path.join(options.dir, "run.json"), { matchId: "accepted-fixture", phase: "running" });
      throw Object.assign(new Error("lost runner"), { code: "HOST_FAILED" });
    },
  });
  assert.equal(failed.matchId, "accepted-fixture"); assert.equal(failed.phase, "failed");
  assert.equal(failed.endedAt, undefined);
  const result = await Campaign.finalize({ dir, reason: "Explicitly abandon accepted run with missing sessions." });
  assert.equal(result.phase, "abandoned");
  assert.equal(result.closeouts.a.debriefStatus, "not_started");
  assert.equal(result.notebookVersions.a.produced, null);
});
test("detached next severs shell input and forwards arguments without launching another game in this test", async t => {
  const dir = await fixture(t), preload = path.join(dir, "detach-preload.cjs");
  await fs.writeFile(preload, `
    const assert = require("node:assert/strict");
    require("node:child_process").spawn = (file, args, options) => {
      assert.equal(file, process.execPath); assert.equal(options.detached, true);
      assert.equal(options.stdio[0], "ignore");
      assert.equal(options.stdio[1], options.stdio[2]);
      assert.equal(typeof options.stdio[1], "number");
      assert.ok(args.includes("next") && args.includes("--scenario") && args.includes("skirmish"));
      assert.ok(!args.includes("--detach"));
      assert.ok(args.includes("--require-captain-orders"));
      const child = new (require("node:events").EventEmitter)();
      child.pid = 999999; child.unref = () => {};
      process.nextTick(() => child.emit("spawn"));
      return child;
    };
  `, { mode: 0o600 });
  const { stdout } = await require("node:util").promisify(require("node:child_process").execFile)(process.execPath,
    ["--require", preload, path.resolve(__dirname, "../campaign.cjs"), "next", "--dir", dir,
      "--scenario", "skirmish", "--a", "sol", "--b", "sonnet", "--require-captain-orders", "--detach"], { timeout: 10000 });
  const result = JSON.parse(stdout);
  assert.equal(result.type, "campaign-detached"); assert.equal(result.pid, 999999);
  assert.equal(result.logFile, path.join(dir, "runner.log"));
  assert.equal((await fs.stat(result.logFile)).mode & 0o777, 0o600);
  assert.equal((await readJSON(path.join(dir, "campaign.json"))).games.length, 0);
});
test("campaign CLI resume accepts the gate flag without starting a replacement game", async t => {
  const dir = await fixture(t);
  await interruptGame(dir);
  const preload = path.join(dir, "resume-preload.cjs");
  await fs.writeFile(preload, `
    require(${JSON.stringify(path.resolve(__dirname, "../skirmish-run.cjs"))}).resume = async options => {
      require("node:assert/strict").equal(options.requireCaptainOrders, true);
      return {phase:"interrupted"};
    };
  `, { mode: 0o600 });
  const { stdout } = await require("node:util").promisify(require("node:child_process").execFile)(process.execPath,
    ["--require", preload, path.resolve(__dirname, "../campaign.cjs"), "resume", "--dir", dir,
      "--require-captain-orders"], { timeout: 10000 });
  assert.equal(JSON.parse(stdout).requireCaptainOrders, true);
  assert.equal((await readJSON(path.join(dir, "campaign.json"))).games.length, 1);
});
test("campaign CLI appends shared and side coaching, persists provenance, and labels coached status/digests", async t => {
  const dir = await fixture(t), inputDir = path.join(dir, "briefing-files");
  await fs.mkdir(inputDir, { mode: 0o700 });
  const shared = path.join(inputDir, "shared.txt"), aFile = path.join(inputDir, "side-a.txt"), bFile = path.join(inputDir, "side-b.txt");
  await fs.writeFile(shared, "Shared coaching\n", { mode: 0o600 });
  await fs.writeFile(aFile, "Side A coaching", { mode: 0o600 });
  await fs.writeFile(bFile, "Side B coaching", { mode: 0o600 });
  const preload = path.join(dir, "campaign-cli-preload.cjs");
  await fs.writeFile(preload, `
    const path = require("node:path");
    const runner = require(${JSON.stringify(path.resolve(__dirname, "../skirmish-run.cjs"))});
    runner.run = async options => {
      require("node:fs").writeFileSync(path.join(options.dir, "forwarded.json"), JSON.stringify({
        scenario: options.scenario, briefings: options.briefings
      }), { mode: 0o600 });
      return { matchId: "coached-cli-fixture", phase: "complete", endedAt: Date.now() };
    };
  `, { mode: 0o600 });
  await campaignCli(dir, ["next", "--dir", dir, "--scenario", "relic-run", "--a", "sol", "--b", "sonnet",
    "--briefing", shared, "--briefing-a", aFile, "--briefing-b", bFile], preload);
  const runDir = path.join(dir, "games", "01-relic-run");
  const forwarded = await readJSON(path.join(runDir, "forwarded.json"));
  assert.equal(forwarded.scenario, "relic-run");
  assert.deepEqual(forwarded.briefings, { a: "Shared coaching\nSide A coaching", b: "Shared coaching\nSide B coaching" });
  const campaign = await readJSON(path.join(dir, "campaign.json")), game = campaign.games[0];
  for (const [side, text, source] of [
    ["a", forwarded.briefings.a, ["shared.txt", "side-a.txt"]],
    ["b", forwarded.briefings.b, ["shared.txt", "side-b.txt"]],
  ]) {
    assert.deepEqual(game.sides[side].experimentalBriefing, {
      sha256: crypto.createHash("sha256").update(text).digest("hex"),
      chars: text.length, sources: source, text,
    });
  }
  const status = await Campaign.status(dir);
  assert.deepEqual(status.coached, ["a", "b"]);
  assert.deepEqual(status.experimentalBriefings.a.sources, ["shared.txt", "side-a.txt"]);
  const digest = await Campaign.digest(dir), content = await fs.readFile(digest.file, "utf8");
  assert.match(content, /Coached sides: a, b \(experimental briefing; not spontaneous play\)/);
  assert.ok(content.includes("shared.txt, side-a.txt"));
});
test("campaign CLI reports missing, empty, oversized and repeated briefing options clearly", async t => {
  const dir = await fixture(t), missing = path.join(dir, "missing.txt"), empty = path.join(dir, "empty.txt");
  await fs.writeFile(empty, " \n\t", { mode: 0o600 });
  const { stdout: usage } = await campaignCli(dir, ["--help"]);
  for (const option of ["--briefing FILE", "--briefing-a FILE", "--briefing-b FILE"])
    assert.ok(usage.includes(option));
  const base = ["next", "--dir", dir, "--scenario", "skirmish", "--a", "sol", "--b", "sonnet"];
  for (const [args, pattern] of [
    [["--briefing", missing], /Briefing file not found/],
    [["--briefing", empty], /Briefing file is empty/],
    [["--briefing", empty, "--briefing", empty], /Repeated option: --briefing/],
    [["--briefing-a", empty, "--briefing-a", empty], /Repeated option: --briefing-a/],
  ]) {
    await assert.rejects(campaignCli(dir, [...base, ...args]), error => {
      assert.match(error.stderr, pattern);
      return true;
    });
  }
  await fs.writeFile(path.join(dir, "oversized.txt"), "x".repeat(4001), { mode: 0o600 });
  await assert.rejects(campaignCli(dir, [...base, "--briefing", path.join(dir, "oversized.txt")]), error => {
    assert.match(error.stderr, /side a is \d+ characters \(limit 4000; scenario \d+, experimental 4001 \(files 1=4001\), captain-orders 0, separators 1\)/);
    return true;
  });
  await assert.rejects(campaignCli(dir, ["resume", "--dir", dir, "--briefing", empty]), error => {
    assert.match(error.stderr, /node campaign\.cjs next/);
    return true;
  });
});
test("campaign resume retains the original durable experimental briefing and cannot replace it", async t => {
  const dir = await fixture(t), original = { a: "Original A coaching", b: "Original B coaching" };
  const interrupted = await Campaign.next({ dir, scenario: "skirmish", a: "sol", b: "sonnet", briefings: original }, {
    onStart() {}, async run(options) {
      await privateDirectory(path.join(options.dir, "controllers"));
      await atomicJSON(path.join(options.dir, "controllers", "manifest.json"), { briefings: options.briefings });
      const result = await completeRun(options, { pending: ["a", "b"] });
      result.phase = "interrupted";
      await atomicJSON(path.join(options.dir, "run.json"), result);
      return result;
    },
  });
  const resumed = await Campaign.resume({ dir }, { async resume(options) {
    assert.equal(options.dir, path.join(dir, interrupted.runDir));
    assert.equal(Object.hasOwn(options, "briefings"), false);
    assert.deepEqual((await readJSON(path.join(options.dir, "controllers", "manifest.json"))).briefings, original);
    return { matchId: interrupted.matchId, phase: "interrupted" };
  } });
  assert.deepEqual(resumed.sides.a.experimentalBriefing, {
    sha256: crypto.createHash("sha256").update(original.a).digest("hex"),
    chars: original.a.length, sources: [], text: original.a,
  });
  assert.equal((await readJSON(path.join(dir, "campaign.json"))).games[0].sides.b.experimentalBriefing.text, original.b);
});
