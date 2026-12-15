"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true });
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { execFile } = require("node:child_process"), { promisify } = require("node:util");
const { prepare, submit, status, runPlayer, playerBrief, playerBriefForPhase, debriefBrief } = require("../system-player-run.cjs");
const { cli } = require("../system-ai.cjs");
const exec = promisify(execFile), secret = "synthetic-own-secret";
test("terminal closeout leads with the delivered own result and public materiel totals", async t => {
  const f = await fixture(t);
  const own = { ...f.observation, phase: "complete", outcome: { winner: "a",
    reason: "skirmish-capture-hardware-destroyed", message: "All defender capture hardware is gone.",
    materielDestroyed: { a: 122, b: 13 } } };
  const proof = await prepare({ ...f, terminalReason: "complete", lastObservation: own });
  assert.equal(proof.request.context.outcome.result, "won");
  assert.match(proof.request.context.outcome.message, /^You won\. All defender capture hardware is gone/);
  assert.deepEqual(proof.request.context.outcome.materielDestroyed, { a: 122, b: 13 });
  assert.deepEqual(await prepare({ ...f, terminalReason: "complete", lastObservation: own }), proof);
  const P = require("../play-state.js");
  assert.equal(Object.keys(P.situation(P.commander(own)))[0], "result");
  assert.equal(P.outcomeSummary({ ...own, side: "b" }).result, "lost");
  assert.equal(P.outcomeSummary({ ...own, outcome: { winner: null } }).message, "Draw.");
  assert.equal(P.outcomeSummary({ ...own, phase: "planning" }), null);
});
test("offline closeout reports only exact accepted own strike receipts and retries legacy evidence unchanged", async t => {
  const f = await fixture(t), ship = { ...f.observation.own[0], alive: false };
  const o = { ...f.observation, own: [ship, { id: "a-2" }, { id: "a-3" }, { id: "a-4" }], phase: "complete", time: 359.625 };
  const armingEvidence = { localContactId: "resolved-local", observedAt: 317.125, rangeKm: 98.5625, rangeLimitKm: 100 };
  const armed = { type: "warhead-armed", at: 357.55000001, time: o.time, mode: "terminal", contactId: "arming-local",
    armingEvidence: { ...armingEvidence, target: "foreign-target" } };
  const blast = { type: "combat-blast", at: o.time, time: o.time, contactId: "foreign-trigger", target: "foreign-target",
    fuse: "foreign-fuse", damage: "foreign-damage" };
  o.turnReport = { startTime: 300, endTime: o.time, omittedNotices: 2, notices: [
    ...[armed, blast].map(event => ({ ...event, shipId: ship.id, side: "a" })),
    { type: "warhead-fuse-miss", at: 341.625, shipId: "a-2", side: "a", reason: "foreign-reason" },
    { type: armed.type, at: 359, shipId: "a-3", side: "a", mode: "immediate", armingEvidence },
    { type: armed.type, at: 350, shipId: "a-4", side: "a", mode: "immediate" },
    { ...armed, at: 350, truthOnly: true, shipId: ship.id, side: "a", contactId: "foreign-truth" },
    { ...armed, at: 359, shipId: ship.id, side: "b", contactId: "foreign-side" },
    { ...armed, at: 359, shipId: "b-1", side: "a", contactId: "foreign-hull" },
    { ...armed, at: 299.99, shipId: ship.id, side: "a", contactId: "foreign-stale" },
    { ...armed, at: o.time + .001, shipId: ship.id, side: "a", contactId: "foreign-future" },
  ] };
  o.events = [...o.events, armed, blast, { type: "warhead-fuse-miss", time: o.time }];
  const options = { ...f, terminalReason: "complete", lastObservation: o };
  const pending = await prepare(options), facts = pending.request.context.strikeExecution;
  assert.equal(facts.status, "recorded");
  assert.equal(facts.fuseEvidence, "unavailable");
  assert.deepEqual(facts.window, [300, o.time]);
  assert.equal(facts.reportNoticesOmitted, 2);
  assert.equal(facts.omittedHulls, 1);
  assert.deepEqual(facts.rows, [
    { shipId: ship.id, events: [
      { type: armed.type, at: armed.at, mode: armed.mode, contactId: armed.contactId, armingEvidence },
      { type: blast.type, at: blast.at },
    ] },
    { shipId: "a-2", events: [{ type: "warhead-fuse-miss", at: 341.625 }] },
    { shipId: "a-3", events: [{ type: armed.type, at: 359, mode: "immediate" }] },
  ]);
  assert.doesNotMatch(JSON.stringify(pending.request), /foreign-/);
  assert.deepEqual(pending.closeout.lastKnown.events.map(e => e.type), ["warning"]);
  assert.deepEqual(await prepare(options), pending);
  const changed = structuredClone(o);
  changed.turnReport.notices[0].at += .001;
  await assert.rejects(prepare({ ...options, lastObservation: changed }), /changed closeout/);

  const legacy = structuredClone(pending), out = path.join(f.dir, "legacy.json");
  delete legacy.closeout.stopContext.strikeExecution;
  legacy.closeout.lastKnown.events.push(...o.events.slice(1).map(({ type, time }) => ({ time, type })));
  legacy.request.context = legacy.closeout.stopContext;
  legacy.request.evidence = legacy.closeout;
  legacy.request.closeoutHash = legacy.request.schema.closeoutHash =
    crypto.createHash("sha256").update(JSON.stringify(legacy.closeout)).digest("hex");
  legacy.request.inputSchema.properties.reflection.properties.closeoutHash.const = legacy.request.closeoutHash;
  await fs.writeFile(out, JSON.stringify(legacy), { mode: 0o600 });
  const original = await fs.readFile(out);
  assert.deepEqual(await status({ ...f, out }), legacy);
  assert.deepEqual(await prepare({ ...options, out }), legacy);
  assert.deepEqual(await fs.readFile(out), original);
});
test("commander brief explains shared mechanics and planning workflow, leaving reflection for closeout", async t => {
  const deployment = playerBriefForPhase("deployment"), planning = playerBriefForPhase("planning"),
    additions = playerBriefForPhase("planning", { additions: true });
  for (const brief of [playerBrief, deployment, planning, additions]) {
    assert.match(brief, /^cbeams: command your fleet in a fictional 2D relic-retrieval strategy game\./);
    assert.doesNotMatch(brief, /debrief|reflect|gameplay deadline|debrief deadline|finally|\bhost\b|READY|reconnect|privacy|credentials/i);
  }
  for (const brief of [deployment, planning]) {
    assert.match(brief, /Public gateways link layers for cross-system travel/);
    assert.match(brief, /Separated receivers can fix range passively/);
    assert.match(brief, /Wide passive coverage helps detect carried relic beacons across layer 0/);
  }
  for (const brief of [planning, additions]) {
    assert.match(brief, /preview_draft to check trajectories and clearances before sealing/);
    assert.match(brief, /Batch independent reads or edits in parallel/);
  }
  assert.match(playerBrief, /report_game_defect/);
  assert.match(playerBrief, /actual objective, budget, rulesVersion/);
  assert.doesNotMatch(require("../play-state.js").basicRules, /doctrines|deployment/);
  assert.match(debriefBrief, /WHY/);
  const f = await fixture(t);
  const pending = await prepare({ ...f, terminalReason: "decision_limit", lastObservation: f.observation });
  assert.equal(pending.request.instructions, debriefBrief);
  assert.match(pending.request.schema.strategicIntent, /why/i);
  assert.doesNotMatch(pending.request.instructions, /host must|finally|parent|archive audit/i);
});
test("closeout binds private questions and a neutral operator reason in the immutable request", async t => {
  const f = await fixture(t), options = { ...f, terminalReason: "decision_limit",
    operatorStop: "first-planning-seal", debriefBriefing: `Describe your own captain intentions. ${secret}` };
  const pending = await prepare(options);
  assert.equal(pending.request.debriefBriefing, "Describe your own captain intentions. [REDACTED]");
  assert.equal(pending.request.debriefBriefing, pending.closeout.debriefBriefing);
  assert.equal(pending.request.context.reason, "Gameplay stopped by the experiment operator after the first planning seal.");
  assert.equal(pending.closeout.terminalReason, "decision_limit");
  assert.equal(pending.request.schema.debriefBriefing, undefined);
  const original = await fs.readFile(f.out);
  assert.deepEqual(await prepare(options), pending);
  await assert.rejects(prepare({ ...options, debriefBriefing: "Changed questions." }), /changed closeout/);
  await assert.rejects(prepare({ ...options, operatorStop: "operator" }), /changed closeout/);
  assert.deepEqual(await fs.readFile(f.out), original);
  pending.request.debriefBriefing = "Changed questions.";
  await fs.writeFile(f.out, JSON.stringify(pending));
  await assert.rejects(status(f), { code: "DEBRIEF_INVALID" });
});
test("pre-simplification closeout instructions remain hash-verified, immutable and idempotent", async t => {
  const legacy = `Mandatory match closeout (cbeams-player-debrief/1):
Keep your own context and private observation/decision history. Gameplay stops at its
explicit absolute deadline, decision limit, completion, opponent stop or unrecoverable
error. Recoverable controller interruptions pause and reconnect, not end a match. Never extend
gameplay for feedback, reopen orders, read archives/world truth/opponent credentials,
or make a final network observation after the deadline. Preserve last known evidence.
Before returning, consume the runner's durable reflection request and answer WHY in
your own retained context, within the separate finite debrief deadline. Submit every
required section, using unknown/not experienced when needed; do not invent experience.
Treat beliefs and balance hypotheses as uncertain, not truth. Use exact own turn,
action and error evidence when available. Do not use future intel.
The host must run finally-closeout even on exceptions, resume THIS SAME context to
reflect, and require debriefStatus:complete before marking this player finished.
Missing/invalid/timed-out reflection is pending, never successful completion.
Keep both reflections private until BOTH players have stopped; the parent then
combines them with a SEPARATE replay audit before declaring the experiment complete.`;
  assert.equal(crypto.createHash("sha256").update(JSON.stringify(legacy)).digest("hex"),
    "ed94c759fb76f45c68d00dfca993404a5dc6e82d763e33295f5eee3631ee5276");
  const f = await fixture(t), options = { ...f, terminalReason: "decision_limit", lastObservation: f.observation };
  const pending = await prepare(options);
  pending.request.instructions = legacy;
  await fs.writeFile(f.out, JSON.stringify(pending), { mode: 0o600 });
  const original = await fs.readFile(f.out, "utf8");
  assert.equal((await status(f)).debriefStatus, "pending");
  assert.equal((await prepare(options)).request.instructions, legacy);
  const completed = await submit({ ...f, reflection: reflection(pending.request) });
  assert.equal(completed.debriefStatus, "complete");
  const proof = await fs.readFile(f.out + ".complete.json", "utf8");
  assert.equal((await prepare(options)).debriefStatus, "complete");
  assert.equal(await fs.readFile(f.out, "utf8"), original);
  assert.equal(await fs.readFile(f.out + ".complete.json", "utf8"), proof);
  pending.request.instructions += " changed";
  await fs.writeFile(f.out, JSON.stringify(pending));
  await assert.rejects(status(f), { code: "DEBRIEF_INVALID" });
});
test("legacy closeouts without stop context remain readable and unchanged on prepare retry", async t => {
  const f = await fixture(t), options = { ...f, terminalReason: "time_limit", lastObservation: f.observation };
  const pending = await prepare(options);
  delete pending.closeout.stopContext;
  delete pending.request.context;
  delete pending.request.inputSchema;
  const digest = crypto.createHash("sha256").update(JSON.stringify(pending.closeout)).digest("hex");
  pending.request.evidence = pending.closeout;
  pending.request.closeoutHash = pending.request.schema.closeoutHash = digest;
  await fs.writeFile(f.out, JSON.stringify(pending), { mode: 0o600 });
  const bytes = await fs.readFile(f.out);
  assert.equal((await status(f)).request.context, undefined);
  assert.deepEqual(await prepare(options), pending);
  assert.deepEqual(await fs.readFile(f.out), bytes);
});
test("pre-cause terminal closeouts retry unchanged without accepting changed outcome evidence", async t => {
  const f = await fixture(t), own = { ...f.observation, phase: "complete",
    outcome: { winner: "a", reason: "time-limit", materialScore: { a: 77, b: 0 } } };
  const options = { ...f, terminalReason: "complete", lastObservation: own }, pending = await prepare(options);
  delete pending.closeout.lastKnown.outcome.summary;
  delete pending.request.inputSchema;
  const summary = pending.closeout.stopContext.outcome;
  for (const key of ["ownLosses", "opposingLosses", "opposingMaterielDestroyedBy"]) delete summary[key];
  summary.message = "You won.";
  const digest = crypto.createHash("sha256").update(JSON.stringify(pending.closeout)).digest("hex");
  pending.request.evidence = pending.closeout; pending.request.context = pending.closeout.stopContext;
  pending.request.closeoutHash = pending.request.schema.closeoutHash = digest;
  await fs.writeFile(f.out, JSON.stringify(pending), { mode: 0o600 });
  const bytes = await fs.readFile(f.out);
  assert.deepEqual(await prepare(options), pending);
  assert.deepEqual(await fs.readFile(f.out), bytes);
  await assert.rejects(prepare({ ...options, lastObservation: { ...own,
    outcome: { ...own.outcome, materialScore: { a: 78, b: 0 } } } }), /changed closeout/);
});

async function fixture(t) {
  const dir = path.join(__dirname, ".debrief-test-" + crypto.randomUUID());
  await fs.mkdir(dir, { mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const playerFile = path.join(dir, "a.json"), out = playerFile + ".debrief.json";
  await fs.writeFile(playerFile, JSON.stringify({ matchId: "match-1", side: "a", token: secret }), { mode: 0o600 });
  const observation = { matchId: "match-1", side: "a", phase: "planning", time: 900, turn: 2,
    objectives: { score: { a: 1, b: 0 }, token: secret }, token: secret, responseBody: { secret },
    own: [{ id: "a-1", name: secret, alive: true, extraction: { status: "working", token: secret } }],
    events: [{ turn: 2, time: 900, type: "warning", text: `own error ${secret}` }],
    outcome: { reason: `Bearer ${secret}`, world: { secret } }, world: { secret }, archive: { secret } };
  return { dir, playerFile, out, observation };
}
function reflection(request) {
  const value = structuredClone(request.schema);
  value.strategicIntent = "Survey then extract; preserve cargo redundancy.";
  value.doDifferently = "Validate my ascent before committing, using only my then-known evidence.";
  for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
    value[key] = [{ claim: "Unknown/not experienced beyond my own survey decision.",
      confidence: "unknown", evidence: "Own turn 2 survey; no opponent truth.",
      ...(key === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
  return value;
}
test("campaign closeouts require a complete revised notebook, preserve its proof and reject missing/oversized text", async t => {
  const f = await fixture(t), options = { ...f, campaign: true, terminalReason: "decision_limit" };
  const pending = await prepare(options);
  assert.match(pending.request.schema.notebook, /complete revised notebook replacing the previous one/);
  assert.match(pending.request.schema.notebook, /source game id.*replay-verifiable facts/);
  assert.match(pending.request.schema.notebook, /confidence, applicability and counterexamples/);
  const good = reflection(pending.request);
  for (const notebook of [undefined, "", "   ", "x".repeat(8001), {}])
    await assert.rejects(submit({ ...f, reflection: { ...good, notebook } }), { code: "DEBRIEF_INVALID" });
  await assert.rejects(submit({ ...f, reflection: { ...good, notebook: "x".repeat(8123) } }), error => {
    assert.match(error.message, /8123.*8000/);
    assert.deepEqual([error.issues[0].path, error.issues[0].actual, error.issues[0].max, error.issues[0].unit],
      ["reflection.notebook", 8123, 8000, "characters"]);
    assert.match(error.recovery, /submit_debrief.*"reflection"/);
    return true;
  });
  good.notebook = "Game match-1: own survey was delivered (observed). Hypothesis, low confidence: scout earlier; applies to surveyed routes; no counterexample yet.".padEnd(8000, ".");
  const complete = await submit({ ...f, reflection: good });
  assert.equal(complete.reflection.notebook, good.notebook);
  assert.equal((await status(f)).reflectionHash, complete.reflectionHash);
  assert.deepEqual(await prepare(options), complete);
  await assert.rejects(prepare({ ...options, campaign: false }), /changed closeout/);
});
test("ordinary reflection schema and stored response do not gain campaign fields", async t => {
  const f = await fixture(t), pending = await prepare({ ...f, terminalReason: "error" });
  assert.equal(Object.hasOwn(pending.request.schema, "notebook"), false);
  const completed = await submit({ ...f, reflection: { ...reflection(pending.request), notebook: "discarded extra field" } });
  assert.equal(Object.hasOwn(completed.reflection, "notebook"), false);
});

for (const terminalReason of ["complete", "time_limit", "experiment_budget", "decision_limit", "opponent_stopped", "error", "defect_reported"]) {
  test(`runner automatically closes ${terminalReason} and requires same-context reflection`, async t => {
    const f = await fixture(t);
    let time = Date.parse("2026-10-11T03:00:00Z"), requests = 0, savedIO;
    const playDeadline = new Date(time + 1000).toISOString(), debriefDeadline = new Date(time + 10000).toISOString();
    const runtime = { now: () => time, sleep: async ms => { time += ms; }, timing: () => {}, fetch: async () => {
      requests++;
      if (requests === 2 && terminalReason === "experiment_budget") {
        time += 1000; return new Response('{"phase":"planning","token":"' + secret + '"}');
      }
      if (requests >= 2 && terminalReason === "error") throw Object.assign(new Error(secret), { code: "ECONNRESET" });
      return new Response(JSON.stringify({ ...f.observation, ...(terminalReason === "complete" ? { phase: "complete" } : {}) }));
    } };
    const options = { ...f, playDeadline, debriefDeadline, runtime, play: async ({ io, playerBrief: brief }) => {
      assert.equal(brief, playerBrief); savedIO = io;
      await io("observe");
      if (["experiment_budget", "error"].includes(terminalReason)) await io("observe");
      return terminalReason;
    } };
    const pending = await runPlayer(options);
    assert.equal(pending.closeout.terminalReason, terminalReason);
    if (terminalReason === "time_limit") assert.match(pending.request.context.reason, /Game simulated time limit/);
    if (terminalReason === "experiment_budget") assert.match(pending.request.context.reason, /wall-clock/);
    assert.equal(pending.debriefStatus, "pending");
    assert.equal(pending.closeout.lastKnown.turn, 2);
    assert.equal(pending.closeout.lastKnown.time, 900);
    assert.deepEqual(pending.closeout.lastKnown.score, { a: 1, b: 0 });
    await assert.rejects(savedIO("orders"), /Gameplay stopped/);
    assert.equal(requests, terminalReason === "error" ? 4 : terminalReason === "experiment_budget" ? 2 : 1);
    const before = await fs.readFile(f.out, "utf8");
    const finished = await runPlayer({ ...options, play: () => assert.fail("retry must not replay gameplay"),
      reflect: async (request, { signal }) => {
        assert.equal(signal.aborted, false);
        assert.equal((await status(f)).debriefStatus, "pending", "request durable before callback");
        assert.equal(request.side, "a"); return reflection(request);
      } });
    assert.equal(finished.debriefStatus, "complete");
    assert.equal((await status(f)).debriefStatus, "complete");
    assert.equal(await fs.readFile(f.out, "utf8"), before, "pending declaration immutable");
    const again = await runPlayer({ ...options, play: () => assert.fail("no play retry"),
      reflect: () => assert.fail("no duplicate reflection") });
    assert.deepEqual(again, finished);
    for (const filename of [f.out, f.out + ".complete.json"]) {
      assert.equal((await fs.stat(filename)).mode & 0o777, 0o600);
      const data = await fs.readFile(filename, "utf8");
      assert.ok(!data.includes(secret));
      assert.ok(!data.includes('"responseBody"')); assert.ok(!data.includes('"world"'));
      assert.ok(!data.includes('"token"')); assert.ok(!data.includes('"archive"'));
    }
    assert.deepEqual((await fs.readdir(f.dir)).sort(), ["a.json", "a.json.debrief.json", "a.json.debrief.json.complete.json"]);
  });
}

test("offline closeout is idempotent and validates match, side, schema and causal evidence", async t => {
  const f = await fixture(t), options = { ...f, terminalReason: "opponent_stopped", lastObservation: f.observation };
  const pending = await prepare(options);
  assert.deepEqual(await prepare(options), pending);
  const good = reflection(pending.request);
  for (const mutate of [
    value => { value.side = "b"; }, value => { value.matchId = "another"; },
    value => { value.closeoutHash = "wrong"; }, value => { delete value.strategicIntent; },
    value => { value.wentWrong = []; }, value => { value.beliefs[0].confidence = "definitely"; },
    value => { value.balanceHypotheses[0].attribution = "truth"; },
    value => { value.improvements.pop(); }, value => { value.improvements[0].why = ""; },
    value => { value.author = "fresh-agent"; },
  ]) {
    const bad = structuredClone(good); mutate(bad);
    await assert.rejects(submit({ ...f, reflection: bad }), { code: "DEBRIEF_INVALID" });
    assert.equal((await status(f)).debriefStatus, "pending");
  }
  const clean = { ...good, strategicIntent: `intent ${secret}`, responseBody: { secret },
    token: secret, beliefs: [{ ...good.beliefs[0], token: secret, responseBody: secret }] };
  await submit({ ...f, reflection: clean });
  await submit({ ...f, reflection: clean });
  const changed = structuredClone(good); changed.strategicIntent = "different";
  await assert.rejects(submit({ ...f, reflection: changed }), /Refusing to overwrite/);
  assert.ok(!(await fs.readFile(f.out + ".complete.json", "utf8")).includes(secret));
  await assert.rejects(prepare({ ...options, lastObservation: { ...f.observation, side: "b" } }), /matchId\/side/);
  await assert.rejects(prepare({ ...options, terminalReason: "complete" }), /completed observation/);
});

test("never overwrite unrelated files or follow artifact symlinks; hash tampering is diagnosed", async t => {
  const f = await fixture(t);
  await fs.writeFile(f.out, '{"unrelated":true}', { mode: 0o600 });
  await assert.rejects(prepare({ ...f, terminalReason: "error" }), /Refusing to overwrite/);
  assert.equal(await fs.readFile(f.out, "utf8"), '{"unrelated":true}');
  await fs.rm(f.out);
  await fs.symlink(f.playerFile, f.out);
  await assert.rejects(prepare({ ...f, terminalReason: "error" }), /Refusing to overwrite/);
  await fs.rm(f.out);
  await prepare({ ...f, terminalReason: "error" });
  const changed = JSON.parse(await fs.readFile(f.out)); changed.closeout.terminalReason = "complete";
  await fs.writeFile(f.out, JSON.stringify(changed));
  await assert.rejects(status(f), /changed closeout/);
});

test("expired gameplay sends no requests but invokes offline reflection; agent exceptions need debrief", async t => {
  const f = await fixture(t), now = Date.parse("2026-10-11T03:00:00Z"),
    runtime = { now: () => now, fetch: () => assert.fail("No network after deadline") };
  const pending = await runPlayer({ ...f, runtime, playDeadline: new Date(now - 1).toISOString(),
    debriefDeadline: new Date(now + 1000).toISOString(), play: ({ io }) => io("observe"),
    reflect: () => { throw new Error(secret); } });
  assert.equal(pending.closeout.terminalReason, "experiment_budget");
  assert.equal(pending.closeout.lastKnown, null);
  assert.equal(pending.debriefStatus, "pending");
  assert.ok(!JSON.stringify(pending).includes(secret));
  const second = path.join(f.dir, "second.debrief.json");
  const error = await runPlayer({ ...f, out: second, runtime,
    playDeadline: new Date(now + 1000).toISOString(), debriefDeadline: new Date(now + 2000).toISOString(),
    play: () => { throw new Error(secret); }, reflect: request => reflection(request) });
  assert.equal(error.closeout.terminalReason, "error"); assert.equal(error.debriefStatus, "complete");
});

test("the legacy player receives no experiment deadline from callback arguments or I/O timing", async t => {
  const f = await fixture(t), start = Date.parse("2026-10-11T03:00:00Z");
  let time = start, requests = 0, rejectedAfterStop = false;
  const timing = [];
  const result = await runPlayer({ ...f, playDeadline: new Date(start + 1000).toISOString(),
    debriefDeadline: new Date(start + 2000).toISOString(),
    runtime: { now: () => time, timing: record => timing.push(record),
      fetch: async () => { requests++; return Response.json(f.observation); } },
    play: async ({ io, ...context }) => {
      assert.deepEqual(context, { playerBrief });
      await io("observe", ["--timing"]);
      assert.ok(timing.length > 0);
      assert.ok(timing.every(record => !Object.hasOwn(record, "deadlineRemainingMs")));
      time += 1000;
      await assert.rejects(io("observe"), /Gameplay stopped; no further game I\/O is permitted/);
      rejectedAfterStop = true;
    } });
  assert.equal(result.closeout.terminalReason, "experiment_budget");
  assert.equal(requests, 1);
  assert.ok(rejectedAfterStop);
});

test("finite closeout budget leaves missing and late reflection pending", async t => {
  const f = await fixture(t), start = Date.parse("2026-10-11T03:00:00Z");
  let signal;
  // Freeze the budget clock during file setup; the closeout timeout still uses a real timer.
  const pending = await runPlayer({ ...f, playDeadline: new Date(start + 20).toISOString(),
    debriefDeadline: new Date(start + 80).toISOString(), runtime: { now: () => start },
    play: () => "decision_limit",
    reflect: (_request, options) => { signal = options.signal; return new Promise(() => {}); } });
  assert.equal(pending.debriefStatus, "pending");
  assert.equal(signal.aborted, true);
  assert.equal((await status(f)).debriefStatus, "pending");
});

test("deployment/order observations are last-known evidence and terminal completion closes I/O", async t => {
  const f = await fixture(t), start = Date.parse("2026-10-11T03:00:00Z");
  let calls = 0;
  const result = await runPlayer({ ...f, reasoningEffort: "xhigh", playDeadline: new Date(start + 1000).toISOString(),
    debriefDeadline: new Date(start + 2000).toISOString(),
    runtime: { now: () => start, fetch: async () => {
      calls++;
      return new Response(JSON.stringify({ ...f.observation, phase: "complete", turn: 3 }));
    } },
    play: async ({ io, reasoningEffort }) => {
      assert.equal(reasoningEffort, "xhigh"); await io("orders"); await io("observe");
    },
    reflect: (request, { reasoningEffort }) => {
      assert.equal(reasoningEffort, "xhigh"); return reflection(request);
    } });
  assert.equal(result.closeout.terminalReason, "complete");
  assert.equal(result.closeout.lastKnown.turn, 3);
  assert.equal(result.debriefStatus, "complete");
  assert.equal(calls, 1);
});

test("HTTP failures and invalid model output leave durable pending requests with safe diagnostics", async t => {
  const f = await fixture(t), start = Date.parse("2026-10-11T03:00:00Z");
  const result = await runPlayer({ ...f, playDeadline: new Date(start + 1000).toISOString(),
    debriefDeadline: new Date(start + 2000).toISOString(),
    runtime: { now: () => start, fetch: async () => new Response(JSON.stringify({ error: secret, responseBody: { token: secret } }),
      { status: 500 }) },
    play: ({ io }) => io("observe"),
    reflect: request => ({ ...reflection(request), improvements: [] }) });
  assert.equal(result.debriefStatus, "pending");
  assert.equal(result.closeout.terminalReason, "error");
  assert.equal(result.closeout.errorCode, "GAME_API_ERROR");
  assert.equal(result.closeout.lastKnown, null);
  assert.match(result.closeoutDiagnostic, /three prioritized improvements/);
  assert.equal((await status(f)).debriefStatus, "pending");
  assert.ok(!JSON.stringify(result).includes(secret));
});

test("offline CLI prepares/submits/status; invalid partial JSON never leaks contents", async t => {
  const f = await fixture(t), input = path.join(f.dir, "input.json"), script = path.resolve(__dirname, "../system-ai.cjs");
  await fs.writeFile(input, JSON.stringify({ terminalReason: "error" }));
  const args = [script, "debrief", "--player", f.playerFile];
  const first = JSON.parse((await exec(process.execPath, [...args, "--action", "prepare", "--input", input])).stdout);
  assert.equal(first.debriefStatus, "pending");
  await fs.writeFile(input, JSON.stringify(reflection(first.request)));
  const complete = JSON.parse((await exec(process.execPath, [...args, "--action", "submit", "--input", input])).stdout);
  assert.equal(complete.debriefStatus, "complete");
  assert.deepEqual(JSON.parse((await exec(process.execPath, args)).stdout), complete);
  await fs.writeFile(input, `{"secret":"${secret}`);
  await assert.rejects(exec(process.execPath, [...args, "--action", "submit", "--input", input]), error => {
    assert.match(error.stderr, /Invalid or partial JSON/); assert.ok(!error.stderr.includes(secret)); return true;
  });
  await assert.rejects(cli(["debrief", "--player", f.playerFile, "--deadline", "expired"],
    { fetch: () => assert.fail("offline debrief must not fetch") }), /offline/);
});
test("offline defect closeout CLI accepts bounded own reports, redacts credentials and preserves immutable retries", async t => {
  const f = await fixture(t), input = path.join(f.dir, "defect.json");
  const report = { summary: "Tool returned incompatible navigation fields",
    observed: `Own turn 2 result contains ${secret}`, expected: "Consistent units", evidenceRefs: ["turn:2"] };
  await fs.writeFile(input, JSON.stringify({ terminalReason: "defect_reported", defectReport: report }));
  const args = [path.resolve(__dirname, "../system-ai.cjs"), "debrief", "--player", f.playerFile,
    "--action", "prepare", "--input", input];
  const first = JSON.parse((await exec(process.execPath, args)).stdout);
  assert.equal(first.closeout.terminalReason, "defect_reported");
  assert.equal(first.request.evidence.defectReport.summary, report.summary);
  assert.doesNotMatch(JSON.stringify(first), new RegExp(secret));
  assert.deepEqual(JSON.parse((await exec(process.execPath, args)).stdout), first);
  await assert.rejects(prepare({ ...f, terminalReason: "opponent_stopped", defectReport: report }), /Only defect_reported/);
  await assert.rejects(prepare({ ...f, terminalReason: "defect_reported",
    defectReport: { ...report, observed: "x".repeat(2001) } }), { code: "INVALID_COMMAND" });
});
