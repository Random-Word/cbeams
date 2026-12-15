"use strict";
const { setDevFlags } = require("./dev-flags.cjs");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { atomicJSON, readJSON, privateDirectory, lock } = require("./durable-store.cjs");
const Match = require("./system-acp-match.cjs"), Player = require("./system-acp-player.cjs");
const { commanderReasoningEffort } = require("./system-player-run.cjs");
const Scenario = require("./skirmish-scenario.js");
const OrdinaryRules = require("./ordinary-rules.js");
const scenarioId = kind => kind === "skirmish" ? Scenario.ID : kind;
const isCombat = kind => Scenario.secureSkirmish(scenarioId(kind));
const CaptainGate = require("./skirmish-captain-gate.cjs");
const fail = message => Object.assign(new Error(message), { code: "SKIRMISH_CONFIGURATION" });
function defaultDebriefBriefing(scenarioKind, officers) {
  return [isCombat(scenarioKind) ?
    "Describe any difficulty with approach plotting, formation coordination, target designation, " +
      "combat order changes, tactical turn cadence, validation diagnostics and finding evidence. Use concrete own-context examples." : "",
  officers ?
    "Captains: rate standing orders/captains 1-5 for utility (did delegated decisions help you win sub-60s fights?) and 1-5 for " +
      "usability (how easy were set_captain_orders, presets, options, wake conditions and captain status to write, check and trust?). " +
      "Cite concrete own examples: an order that worked, one that misfired or never triggered, any confusing diagnostic, and the " +
      "single change that would most raise each score." : ""].filter(Boolean).join("\n");
}
function scenarioConfiguration({ scenarioKind = "skirmish", seed = 1573, budget = 125,
  decisionCadence = scenarioKind === "relic-run" ? "fixed-planning" : "standard",
  rulesVersion = OrdinaryRules.DEFAULT_VERSION,
  timeLimit, excavationDone, engagementMargin, attackerDistance, attackerSpeed } = {}) {
  if (!OrdinaryRules.forVersion(rulesVersion)) throw fail(OrdinaryRules.versionError);
  if (scenarioKind === "relic-run") return { id: "relic-run", timeLimit: timeLimit ?? 86400 };
  const id = scenarioId(scenarioKind);
  if (!Scenario.secureSkirmish(id)) throw fail("Choose scenario skirmish|skirmish-v3|relic-run.");
  return { id, ...Scenario.parameters({ scenario: id, seed, budget, decisionCadence,
    excavationDone, engagementMargin, attackerDistance, attackerSpeed, timeLimit }) };
}
function composeBriefings({ scenarioKind = "skirmish", defenderSide = "a", scenario, seed, budget,
  rulesVersion, decisionCadence, timeLimit, excavationDone, engagementMargin, attackerDistance, attackerSpeed,
  briefings = {}, briefingContributions = {}, requireCaptainOrders = false } = {}) {
  scenario ||= scenarioConfiguration({ scenarioKind, seed, budget, rulesVersion, decisionCadence, timeLimit, excavationDone,
    engagementMargin, attackerDistance, attackerSpeed });
  const missionBriefings = {}, effectiveBriefings = {}, parts = {};
  for (const side of ["a", "b"]) {
    const scenarioText = Scenario.secureSkirmish(scenario.id) ? Scenario.briefing(side, defenderSide, scenario) : "";
    const experimentalText = briefings[side] || "";
    const contributingParts = [scenarioText, experimentalText].filter(Boolean);
    const mission = contributingParts.join("\n");
    const gate = requireCaptainOrders ? CaptainGate.briefingComposition(mission) :
      { text: mission, constraintChars: 0, separatorChars: 0 };
    const contributionRows = briefingContributions[side] ?? [];
    const contributionLength = contributionRows.reduce((total, entry) =>
      total + entry.chars + entry.separatorChars, 0);
    const experimentalSources = contributionRows.length && contributionLength === experimentalText.length ?
      contributionRows.map(entry => entry.chars) : [];
    const experimentalSeparators = experimentalSources.length ?
      contributionRows.reduce((total, entry) => total + entry.separatorChars, 0) : 0;
    missionBriefings[side] = mission;
    effectiveBriefings[side] = gate.text;
    parts[side] = { scenario: scenarioText.length, experimental: experimentalText.length,
      experimentalSources, captainOrders: gate.constraintChars,
      separators: experimentalSeparators + Math.max(0, contributingParts.length - 1) + gate.separatorChars };
  }
  return { scenario, briefings: missionBriefings, effectiveBriefings, parts };
}
async function sanitizedFailureMessage(error, dir) {
  let message = typeof error?.message === "string" ? error.message : "Game launch failed.";
  for (const filename of ["a-credential.json", "b-credential.json", "controllers/a/player.json",
    "controllers/b/player.json"]) {
    const credential = await readJSON(path.join(dir, filename), true).catch(() => null);
    for (const secret of [credential?.token, credential?.accessToken])
      if (typeof secret === "string" && secret.length > 0) message = message.split(secret).join("[redacted]");
  }
  return message
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b((?:x-cbeams-)?token|authorization|credentials?)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      "$1=[redacted]")
    .replace(/(?:[A-Za-z]:)?(?:[^\s"'`<>]*[\\/])*[ab]-credential\.json\b/gi, "[credential file]")
    .replace(/(?:[A-Za-z]:)?(?:[^\s"'`<>]*[\\/])*player\.json\b/gi, "[credential file]")
    .replace(/https?:\/\/[^\s"'`<>]+/gi, "[URL]")
    .replace(/\s+/g, " ").trim().slice(0, 500) || "Game launch failed.";
}
function localDirectory(dir) {
  dir = path.resolve(dir);
  if (!dir.startsWith(path.join(__dirname, ".test-work") + path.sep))
    throw fail("Use a private directory under this worktree's .test-work/.");
  return dir;
}
async function assertIdle(dir, ownRunner = false) {
  const manifest = await readJSON(path.join(dir, "run.json"), true);
  const controllers = path.join(dir, "controllers"), owners = [];
  const probe = (pid, label) => {
    if (pid === undefined || pid === null) return;
    if (!Number.isSafeInteger(pid) || pid <= 0) throw fail(`Invalid ${label} owner PID; inspect the retained evidence.`);
    try { process.kill(pid, 0); }
    catch (error) { if (error.code === "ESRCH") return; if (error.code !== "EPERM") throw error; }
    owners.push(`${label} PID ${pid}`);
  };
  probe(manifest?.runnerPid, "runner"); probe(manifest?.hostPid, "host");
  const locks = [
    ...(!ownRunner ? [[path.join(dir, "runner-lock"), "runner"]] : []),
    [path.join(dir, "host-lock"), "host"], [path.join(controllers, "supervisor-lock"), "supervisor"],
    ...["a", "b"].flatMap(side => ["", "runner-lock", "control-lock", "sdk", "acp"].map(name =>
      [path.join(controllers, side, name), `controller ${side}${name ? "/" + name : ""}`])),
  ];
  for (const [location, label] of locks) probe((await readJSON(path.join(location, "process.lock"), true))?.pid, label);
  const supervisor = await readJSON(path.join(controllers, "supervisor.json"), true);
  for (const [side, player] of Object.entries(supervisor?.players || {})) probe(player.pid, `controller ${side}`);
  if (owners.length) throw fail(`Run is owned by live processes: ${[...new Set(owners)].join(", ")}. Stop them explicitly before recovery/finalization; no unowned process was signalled.`);
}
async function claimIdle(dir) {
  dir = localDirectory(dir);
  await assertIdle(dir);
  const release = await lock(path.join(dir, "runner-lock"));
  try { await assertIdle(dir, true); return release; }
  catch (error) { await release(); throw error; }
}
async function recordInterrupted(dir, manifest, signal) {
  const at = Date.now(), reason = ["SIGINT", "SIGTERM"].includes(signal?.reason) ? signal.reason : "ABORTED";
  manifest.phase = "interrupted"; manifest.interruptedAt = at; manifest.interruption = { at, reason };
  delete manifest.endedAt;
  await atomicJSON(path.join(dir, "run.json"), manifest);
  const previous = await readJSON(path.join(dir, "status.json"), true);
  await atomicJSON(path.join(dir, "status.json"), { ...previous, matchId: manifest.matchId,
    at, phase: "interrupted", terminal: true, stalled: false, interruption: manifest.interruption });
}
function startupPublication(dir, manifest, signal) {
  let pending = Promise.resolve(), interruption;
  const enqueue = operation => {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  };
  const abort = () => {
    interruption = enqueue(() => recordInterrupted(dir, manifest, signal));
    interruption.catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  return {
    save: () => enqueue(() => atomicJSON(path.join(dir, "run.json"), manifest)),
    async close() {
      await pending;
      signal?.removeEventListener("abort", abort);
      await interruption;
    },
  };
}
async function superviseAndFinish({ dir, manifest, host, signal, debriefMinutes }, runtime) {
  const match = runtime.match || Match, controllerDir = manifest.controllerDir;
  let timer, publication = Promise.resolve(), interrupted;
  const enqueue = operation => {
    const result = publication.then(operation);
    publication = result.catch(() => {});
    return result;
  };
  async function closeoutStatuses() {
    return Object.fromEntries(await Promise.all(["a", "b"].map(async side => {
      const playerDir = path.join(controllerDir, side), out = path.join(playerDir, "debrief.json");
      const proof = await readJSON(out, true) && await require("./system-player-run.cjs").status({
        playerFile: path.join(playerDir, "player.json"), out });
      return [side, proof?.debriefStatus ?? "not_started"];
    })));
  }
  function interrupt() {
    return interrupted ||= enqueue(() => recordInterrupted(dir, manifest, signal));
  }
  function publish(final = false) {
    return enqueue(async () => {
      if (signal?.aborted || interrupted) return;
      const status = await match.status(controllerDir), closeouts = await closeoutStatuses();
      const previous = await readJSON(path.join(dir, "status.json"), true);
      const boundaries = Object.fromEntries(Object.entries(status.players).map(([side, p]) => [side, p.boundary]));
      const phase = final ? manifest.phase : status.captainOrdersStop ? "captain-orders-gated" : status.phase;
      const captainOrdersGate = manifest.requireCaptainOrders ?
        await readJSON(path.join(dir, "captain-gate.json"), true) : null;
      await atomicJSON(path.join(dir, "status.json"), { matchId: manifest.matchId, at: Date.now(), phase,
        officers: manifest.officers ?? null,
        ...(manifest.officers && manifest.logDir ? { officerRuntime:
          await readJSON(path.join(manifest.logDir, "officer-provider-metrics-status.json"), true) } : {}),
        attemptStartedAt: manifest.recoveries?.at(-1)?.at ?? manifest.startedAt,
        stalled: !!status.stalled, ...(status.stall ? { stall: status.stall } : {}),
        ...(status.planningDecisionStop ? { planningDecisionStop: status.planningDecisionStop } : {}), accepted: boundaries,
        acceptedChangedAt: JSON.stringify(boundaries) !== JSON.stringify(previous?.accepted) ? Date.now() : previous?.acceptedChangedAt ?? Date.now(),
        players: Object.fromEntries(Object.entries(status.players).map(([side, p]) => [side, {
          phase: p.phase, activity: p.activity, metrics: p.metrics, error: p.lastError,
          debriefStatus: closeouts[side] }])),
        ...(status.hostStop ? { hostFailure: status.hostStop } : {}),
        ...(manifest.requireCaptainOrders ? { requireCaptainOrders: true, captainOrdersGate,
          captainOrdersRequirementDisclosed: manifest.captainOrdersRequirementDisclosed === true,
          captainOrdersStop: status.captainOrdersStop ?? null } : {}),
        ...(status.captainOrdersStop ? { status: "unfinished", terminalReason: status.captainOrdersStop.reason } : {}),
        terminal: ["complete", "closeout-pending", "blocked", "host-failed", "defect_reported", "captain-orders-gated", "stopped"].includes(phase) });
    });
  }
  const abort = () => { interrupt().catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) { await interrupt(); return manifest; }
    await publish();
    let monitoring;
    timer = setInterval(() => {
      if (monitoring) return;
      monitoring = publish().catch(async error => {
        await atomicJSON(path.join(dir, "monitor-error.json"), { at: Date.now(), code: error.code || "MONITOR_FAILED" });
      }).finally(() => { monitoring = null; });
      monitoring.catch(() => {});
    }, 2000);
    const supervision = { signal, readHostFailure: host.failure, hostDebriefMs: debriefMinutes * 60000,
      ...(manifest.requireCaptainOrders ? {
        readCaptainGate: () => readJSON(path.join(dir, "captain-gate.json"), true),
        stopCaptainExecution: () => host.close(),
      } : {}),
      onEvent: async event => {
        console.log(JSON.stringify({ matchId: manifest.matchId, ...event }));
        if (event.type === "match-stalled" && !signal?.aborted) {
          const players = (await match.status(controllerDir)).players;
          if (Object.values(players).every(p => !p.boundary?.resolving && p.activity?.kind !== "api"))
            for (const side of ["a", "b"]) await Player.control(path.join(controllerDir, side),
              { playDeadline: new Date().toISOString() });
        }
      } };
    let status = await match.supervise(controllerDir, supervision);
    if (status.phase === "blocked" && !signal?.aborted) {
      for (const side of ["a", "b"]) {
        const playerDir = path.join(controllerDir, side);
        if (!await readJSON(path.join(playerDir, "debrief.json"), true))
          await Player.prepareCloseout({ playerFile: path.join(playerDir, "player.json"), campaign: manifest.campaign,
            out: path.join(playerDir, "debrief.json"),
            terminalReason: status.players[side].lastError ? "error" : "opponent_stopped",
            debriefBriefing: (await readJSON(path.join(playerDir, "state.json"))).debriefBriefing,
            lastObservation: await readJSON(path.join(playerDir, "observation.json"), true),
            ...(status.players[side].lastError?.code ? { errorCode: status.players[side].lastError.code } : {}) });
        if (status.players[side].sessionId) await Player.control(playerDir, { paused: false });
      }
      if (Object.values(status.players).some(p => p.sessionId))
        status = await match.supervise(controllerDir, supervision);
    }
    if (signal?.aborted) { await interrupt(); return manifest; }
    manifest.closeouts = await closeoutStatuses();
    if (signal?.aborted) { await interrupt(); return manifest; }
    await enqueue(async () => {
      if (signal?.aborted) return;
      manifest.phase = status.phase === "complete" && Object.values(manifest.closeouts).some(s => s !== "complete") ?
        "closeout-pending" : status.phase;
      if (manifest.requireCaptainOrders) manifest.captainOrdersGate = await readJSON(path.join(dir, "captain-gate.json"), true);
      if (status.captainOrdersStop) {
        manifest.status = "unfinished"; manifest.terminalReason = status.captainOrdersStop.reason;
        manifest.captainOrdersStop = status.captainOrdersStop;
      }
      if (status.planningDecisionStop) manifest.planningDecisionStop = status.planningDecisionStop;
      manifest.endedAt = Date.now();
      await atomicJSON(path.join(dir, "run.json"), manifest);
    });
    if (signal?.aborted) await interrupt();
    else await publish(true);
    return manifest;
  } catch (error) {
    if (!signal?.aborted) {
      manifest.phase = "failed";
      await enqueue(async () => {
        await atomicJSON(path.join(dir, "run.json"), manifest);
        await atomicJSON(path.join(dir, "failure.json"), { at: Date.now(), code: error.code || "SKIRMISH_FAILED",
          message: await sanitizedFailureMessage(error, dir) });
      });
      throw error;
    }
    await interrupt(); return manifest;
  } finally {
    clearInterval(timer); await publication;
    signal?.removeEventListener("abort", abort);
  }
}
async function closeHost(dir, manifest, host, runtime) {
  await host.close();
  if (!manifest) return;
  manifest.runnerPid = null; manifest.hostPid = null;
  await atomicJSON(path.join(dir, "run.json"), manifest);
  await atomicJSON(path.join(dir, "host-closed.json"), { at: Date.now(), matchId: manifest.matchId, hostPid: host.pid, healthy: !host.failure() });
  await atomicJSON(path.join(dir, "audit-status.json"), { phase: "not-run", at: Date.now(),
    mode: "manual", command: `node skirmish-audit.cjs --dir ${dir}` });
  try { await (runtime.summarize || require("./skirmish-summary.cjs").summarize)(dir); }
  catch (error) {
    await atomicJSON(path.join(dir, "summary-status.json"), { phase: "blocked", at: Date.now(),
      code: ["ENOENT", "EACCES", "STORE_PRIVATE"].includes(error.code) ? error.code : "RECORDED_SUMMARY_FAILED" });
  }
}
async function run({ dir = ".test-work/skirmish-baseline", logDir = path.join(dir, "logs"),
  models = { a: "gpt-6-luna", b: "gpt-6-luna" }, provider = "sdk", reasoningEfforts = {}, seed = 1573, budget = 125,
  scenario: scenarioKind = "skirmish", defenderSide = "a", relicSeed,
  rulesVersion = OrdinaryRules.DEFAULT_VERSION,
  decisionCadence = scenarioKind === "relic-run" ? "fixed-planning" : "standard",
  planningClock,
  timeLimit = scenarioKind === "relic-run" ? 86400 : undefined,
  excavationDone, engagementMargin, attackerDistance, attackerSpeed,
  briefings = {}, notebooks = {}, campaign = false, playMinutes = 40, debriefMinutes = 5, port = 0, heapMB = 12288,
  patternWorkshop = false,
  officers = process.env.CBEAMS_OFFICERS, decisionAuthRoot = process.env.CBEAMS_DECISION_AUTH_ROOT,
  debriefBriefing = defaultDebriefBriefing(scenarioKind, officers), requireCaptainOrders = false, signal } = {}, runtime = {}) {
  const match = runtime.match || Match, request = runtime.request || fetch;
  dir = path.resolve(dir); logDir = path.resolve(logDir);
  const root = path.join(__dirname, ".test-work") + path.sep;
  if (!dir.startsWith(root) || !logDir.startsWith(root))
    throw fail("Use a new private run directory and log directory under this worktree's .test-work/.");
  if (await readJSON(path.join(dir, "run.json"), true)) throw fail("Run already exists; preserve its original sessions and archive.");
  const { experimentTiming } = require("./system-experiment-run.cjs");
  experimentTiming({ playMinutes, debriefMinutes });
  const officerConfiguration = require("./skirmish-officers.cjs").configuration({ officers, decisionAuthRoot });
  if (typeof patternWorkshop !== "boolean" || patternWorkshop && (provider !== "sdk" || scenarioKind !== "skirmish"))
    throw fail("The pattern workshop experiment requires an SDK skirmish.");
  if (typeof requireCaptainOrders !== "boolean") throw fail("requireCaptainOrders must be boolean.");
  if (requireCaptainOrders) CaptainGate.questions(debriefBriefing);
  if (relicSeed !== undefined && (scenarioKind !== "relic-run" ||
      !Number.isInteger(relicSeed) || relicSeed < 0 || relicSeed > 0xffffffff))
    throw fail("Use an unsigned 32-bit relic seed with --scenario relic-run only.");
  const placement = relicSeed === undefined ? {} : { relicSeed };
  if (scenarioKind === "relic-run" && (decisionCadence !== "fixed-planning" ||
      !Number.isInteger(timeLimit) || timeLimit < 1 || timeLimit > 172800 ||
      !Number.isSafeInteger(seed) || !Number.isInteger(budget) || budget < 25 || budget > 300 || budget % 5))
    throw fail("Relic Run requires fixed-planning, a finite 1–172800 second time limit, an integer seed and a 25–300 point budget in steps of 5.");
  const scenario = scenarioConfiguration({ scenarioKind, seed, budget, rulesVersion, decisionCadence, timeLimit,
    excavationDone, engagementMargin, attackerDistance, attackerSpeed });
  if (!["sdk", "acp"].includes(provider) || !models || ["a", "b"].some(side =>
      typeof models[side] !== "string" || !models[side].trim()) || !Number.isInteger(port) || port < 0 || port > 65535 || port === 8793)
    throw fail("Choose sdk|acp, nonempty side models, and an owned port (0 selects ephemeral; 8793 is reserved).");
  if (!reasoningEfforts || typeof reasoningEfforts !== "object" || Array.isArray(reasoningEfforts) ||
      Object.keys(reasoningEfforts).some(side => !["a", "b"].includes(side)))
    throw fail("reasoningEfforts must identify commander sides a and/or b.");
  for (const effort of Object.values(reasoningEfforts)) commanderReasoningEffort(effort, provider, "SKIRMISH_CONFIGURATION");
  if (!["a", "b"].includes(defenderSide) || !["standard", "fixed-planning"].includes(decisionCadence))
    throw fail("Choose defender a|b and cadence standard|fixed-planning.");
  await privateDirectory(dir);
  const release = await claimIdle(dir);
  let host, manifest, startup;
  try {
    if (await readJSON(path.join(dir, "run.json"), true)) throw fail("Run already exists; preserve its original sessions and archive.");
    const controllerDir = path.join(dir, "controllers");
    manifest = { version: 1, matchId: null, logDir, controllerDir, runnerPid: process.pid, hostPid: null,
      seed, ...placement, budget, defenderSide: isCombat(scenarioKind) ? defenderSide : null,
      scenario, decisionCadence, models, provider, campaign, heapMB, debriefMinutes, startedAt: Date.now(), phase: "starting",
      ...(planningClock !== undefined ? { planningClock } : {}),
      ...(Object.values(reasoningEfforts).some(effort => effort !== undefined) ? { reasoningEfforts } : {}),
      ...(requireCaptainOrders ? { requireCaptainOrders: true } : {}),
      ...(patternWorkshop ? { patternWorkshop: true } : {}),
      officers: officerConfiguration, decisionAuthRoot: decisionAuthRoot ? path.resolve(decisionAuthRoot) : null,
      notification: { statusFile: path.join(dir, "status.json"), watch: `node skirmish-run.cjs watch --dir ${dir}`,
        planningStallMs: 600000, executionStall: "unavailable on ordinary engine; no liveness-only execution cancellation" } };
    startup = startupPublication(dir, manifest, signal);
    await startup.save();
    if (signal?.aborted) return manifest;
    let authored;
    const briefingPlan = composeBriefings({ scenarioKind, defenderSide, scenario, briefings, requireCaptainOrders });
    if (patternWorkshop) {
      const { author, playBriefing } = require("./skirmish-patterns.cjs");
      for (const text of Object.values(briefingPlan.briefings)) playBriefing(text, null, requireCaptainOrders);
      manifest.phase = "authoring";
      await startup.save();
      authored = await (runtime.authorPatterns || author)({ dir, logDir, models, signal, briefings: briefingPlan.briefings });
      briefingPlan.briefings = Object.fromEntries(["a", "b"].map(side =>
        [side, playBriefing(briefingPlan.briefings[side], authored.results[side].note, requireCaptainOrders)]));
    }
    if (signal?.aborted) return manifest;
    host = await (runtime.startHost || require("./skirmish-host-process.cjs").start)({ dir, logDir, port, heapMB, officers, decisionAuthRoot,
      ...(patternWorkshop ? { patternWorkshop: true } : {}),
      ...(requireCaptainOrders ? { requireCaptainOrders: true } : {}) });
    const url = host.url;
    manifest.url = url; manifest.hostPid = host.pid;
    manifest.officers = host.officers ?? null;
    await startup.save();
    if (signal?.aborted) return manifest;
    const html = await (await request(url + "/system.html", { signal: AbortSignal.timeout(30000) })).text();
    if (signal?.aborted) return manifest;
    const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
    const response = await request(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({ seed, ...placement, budget, decisionCadence, timeLimit: scenario.timeLimit,
        ...(planningClock !== undefined ? { planningClock } : {}),
        ...(patternWorkshop ? { patternSorties: true } : {}),
        ...(isCombat(scenarioKind) ? { scenario: scenario.id, defenderSide,
          ...Object.fromEntries(Scenario.PARAMETERS.map(key => [key, scenario[key]])) } : {}),
        controllers: { a: "external", b: "external" }, automatedSides: ["a", "b"] }) });
    const made = await response.json();
    if (!response.ok) throw fail(made.error || "Match creation failed.");
    manifest.matchId = made.matchId; manifest.buildId = made.buildId; manifest.archive = made.logPath;
    await startup.save();
    const players = {};
    for (const side of ["a", "b"]) {
      players[side] = path.join(dir, `${side}-credential.json`);
      await atomicJSON(players[side], { ...made.players[side], url, matchId: made.matchId,
        ...(authored ? { patternReadCapability: authored.capabilities[side] } : {}) });
    }
    await match.initialize({ dir: controllerDir, players, models, provider, reasoningEfforts, playMinutes, debriefMinutes, logDir,
      notebooks, campaign, briefings: briefingPlan.briefings, debriefBriefing,
      ...(requireCaptainOrders ? { requireCaptainOrders: true } : {}) });
    const configuration = await readJSON(path.join(controllerDir, "manifest.json"));
    manifest.playDeadline = configuration.playDeadline; manifest.debriefDeadline = configuration.debriefDeadline;
    if (requireCaptainOrders) manifest.captainOrdersRequirementDisclosed = configuration.captainOrdersRequirementDisclosed === true;
    manifest.phase = signal?.aborted ? "interrupted" : "running";
    await startup.save(); await startup.close();
    return await superviseAndFinish({ dir, manifest, host, signal, debriefMinutes }, runtime);
  } catch (error) {
    if (!signal?.aborted || !manifest) throw error;
    await recordInterrupted(dir, manifest, signal);
    return manifest;
  } finally {
    try {
      try { await startup?.close(); }
      finally {
        if (host) await closeHost(dir, manifest, host, runtime);
        else if (manifest) { manifest.runnerPid = null; await atomicJSON(path.join(dir, "run.json"), manifest); }
      }
    }
    finally { await release(); }
  }
}
async function resume({ dir, requireCaptainOrders = false, signal }, runtime = {}) {
  setDevFlags({ experiment: true });
  if (typeof requireCaptainOrders !== "boolean") throw fail("requireCaptainOrders must be boolean.");
  dir = localDirectory(dir);
  let manifest = await readJSON(path.join(dir, "run.json"));
  if (Object.hasOwn(manifest, "endedAt")) throw fail("Run already has endedAt; recovery cannot reopen an ended run or its closeouts.");
  const release = await claimIdle(dir);
  let host, startup;
  try {
    manifest = await readJSON(path.join(dir, "run.json"));
    if (Object.hasOwn(manifest, "endedAt")) throw fail("Run already has endedAt; recovery cannot reopen an ended run or its closeouts.");
    const address = new URL(manifest.url), port = Number(address.port);
    if (address.protocol !== "http:" || address.hostname !== "127.0.0.1" || !port || port === 8793)
      throw fail("Recovery requires the original localhost URL and port in run.json.");
    const logDir = localDirectory(manifest.logDir), controllerDir = path.join(dir, "controllers");
    if (path.resolve(manifest.controllerDir) !== controllerDir) throw fail("Recovery requires this run's original controllers.");
    if (!manifest.matchId || !await readJSON(path.join(controllerDir, "manifest.json"), true))
      throw fail("Run initialization did not finish. Preserve its evidence and explicitly finalize/abandon it; do not create replacement sessions.");
    if (requireCaptainOrders || manifest.requireCaptainOrders) {
      const configurationFile = path.join(controllerDir, "manifest.json"), configuration = await readJSON(configurationFile);
      CaptainGate.questions(configuration.debriefBriefing);
      manifest.requireCaptainOrders = true;
      // A gate enabled on resume was never in the players' briefings: label it undisclosed.
      manifest.captainOrdersRequirementDisclosed = configuration.captainOrdersRequirementDisclosed === true;
      await atomicJSON(configurationFile, { ...configuration, requireCaptainOrders: true,
        captainOrdersRequirementDisclosed: manifest.captainOrdersRequirementDisclosed });
      await atomicJSON(path.join(dir, "run.json"), manifest);
    }
    startup = startupPublication(dir, manifest, signal);
    if (signal?.aborted) { await startup.close(); return manifest; }
    try {
      host = await (runtime.startHost || require("./skirmish-host-process.cjs").start)({
        dir, logDir, port, heapMB: manifest.heapMB ?? 12288,
        officers: manifest.officers?.mode === "pattern-sdk" ? null : manifest.officers?.mode ?? null,
        decisionAuthRoot: manifest.decisionAuthRoot ?? null,
        ...(manifest.patternWorkshop ? { patternWorkshop: true } : {}),
        ...(manifest.requireCaptainOrders ? { requireCaptainOrders: true } : {}) });
    } catch (error) {
      if (error.code === "EADDRINUSE") throw Object.assign(fail(`Original port ${port} is occupied. Stop its owner explicitly or wait for the old host to close; credentials cannot be moved to another port.`), { code: "EADDRINUSE" });
      throw error;
    }
    manifest.recoveries ||= [];
    manifest.recoveries.push({ at: Date.now(), reason: manifest.interruption?.reason ?? "Previous runner stopped before endedAt.",
      action: "Rehost original logDir/port and supervise original controller sessions; deadlines unchanged." });
    manifest.runnerPid = process.pid; manifest.hostPid = host.pid; manifest.phase = signal?.aborted ? "interrupted" : "running";
    await startup.save(); await startup.close();
    return await superviseAndFinish({ dir, manifest, host, signal,
      debriefMinutes: manifest.debriefMinutes ?? 5 }, runtime);
  } finally {
    try {
      try { await startup?.close(); }
      finally { if (host) await closeHost(dir, manifest, host, runtime); }
    }
    finally { await release(); }
  }
}
async function watch(dir, { intervalMs = 5000, signal } = {}) {
  dir = path.resolve(dir);
  const start = Date.now();
  while (!signal?.aborted) {
    const status = await readJSON(path.join(dir, "status.json"), true);
    const failures = await Promise.all(["failure.json", "host-failure.json"].map(file => readJSON(path.join(dir, file), true)));
    const failed = failures.find(failure => failure && failure.at >= (status?.attemptStartedAt ?? 0)) ?? null;
    if (failed || status?.phase === "interrupted" || status?.terminal || status?.stalled || status?.planningDecisionStop ||
        status && Date.now() - status.at > 60000) {
      const event = { type: status?.phase === "interrupted" ? "interrupted" : failed ? "failed" :
        status?.planningDecisionStop ? "planning-decision-budget-exceeded" : status?.stalled ? "stalled" : status?.terminal ? "ended" : "monitor-stale",
        matchId: status?.matchId ?? null, accepted: status?.accepted ?? null, players: status?.players ?? null, failed,
        ...(status?.stall ? { stall: status.stall } : {}),
        ...(status?.planningDecisionStop ? { planningDecisionStop: status.planningDecisionStop } : {}),
        ...(status?.captainOrdersStop ? { captainOrdersStop: status.captainOrdersStop } : {}),
        ...(status?.phase === "interrupted" ? { interruption: status.interruption ?? null } : {}) };
      console.log(JSON.stringify(event)); return event;
    }
    if (!status && Date.now() - start > 120000) throw fail("Run did not publish operator status within two minutes.");
    await sleep(intervalMs, undefined, { signal });
  }
}
async function replay(dir, { port = 0 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw fail("Choose a localhost port from 0 to 65535.");
  const run = await readJSON(path.join(path.resolve(dir), "run.json"));
  const server = require("./game-server.cjs").createGameServer({
    logDir: run.logDir, aiOpponent: { enabled: false }, liveReplay: false });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject); server.listen(port, "127.0.0.1", resolve);
    });
  } catch (error) { await server.shutdown(); throw error; }
  return { server, url: `http://127.0.0.1:${server.address().port}/replays.html?id=${encodeURIComponent(run.matchId)}` };
}
async function main(argv) {
  const usage = `node skirmish-run.cjs run --dir .test-work/RUN [--scenario skirmish|relic-run --model-a gpt-6-luna --model-b gpt-6-luna --provider sdk|acp --seed 1573 --budget 125 --defender a|b --cadence standard|fixed-planning --excavation-done ${Scenario.DEFAULTS.excavationDone} --attacker-distance ${Scenario.DEFAULTS.attackerDistance} --attacker-speed ${Scenario.DEFAULTS.attackerSpeed} --engagement-margin ${Scenario.DEFAULTS.engagementMargin} --time-limit N --play-minutes 40 --debrief-minutes 5 --heap-mb 12288 --log-dir .test-work/RUN/logs --port 0]\nRelic Run defaults: fixed-planning, time-limit 86400. Skirmish defaults: standard, time-limit ${Scenario.DEFAULTS.timeLimit}.\nResume interrupted run: resume --dir .test-work/RUN (original port, sessions and deadlines; stop surviving controllers explicitly first).\nOther actions: watch|status|summary --dir .test-work/RUN\nView captured replay: replay --dir .test-work/RUN [--port 0]\nRun records live frames and a native combat summary; it never runs a cold audit.\nManual full cold audit: node skirmish-audit.cjs --dir .test-work/RUN [--timeout-ms N] (no timeout by default).`;
  if (argv.includes("--help")) return console.log(usage +
    "\nFor reproducible Relic Run maps, pair --seed with --relic-seed (otherwise random). See node tools/match-variations.cjs --help." +
    "\nSDK commander effort: --reasoning-effort low|medium|high|xhigh|max; --reasoning-effort-a and --reasoning-effort-b override each side." +
    "\nSelect --scenario skirmish-v3 for the extended approach and private defender deployment (opts in to --rules-version 21)." +
    "\nOptional run --pattern-workshop lets each SDK commander author its own tactical patterns before play." +
    "\nOptional run/resume --require-captain-orders persists the first-planning-seal captain experiment gate; missing orders close unfinished with same-session blocker debriefs.");
  const action = argv.shift(), options = {};
  const effortFlags = ["--reasoning-effort", "--reasoning-effort-a", "--reasoning-effort-b"];
  while (argv.length) {
    const key = argv.shift();
    if (key === "--pattern-workshop" && action === "run") {
      if (options["pattern-workshop"]) throw fail("Repeated option: " + key);
      options["pattern-workshop"] = true; continue;
    }
    if (key === "--require-captain-orders" && ["run", "resume"].includes(action)) {
      if (options["require-captain-orders"]) throw fail("Repeated option: " + key);
      options["require-captain-orders"] = true; continue;
    }
    if (!["--dir", "--scenario", "--model-a", "--model-b", "--provider", "--seed", "--budget", "--defender", "--cadence", "--heap-mb",
      "--time-limit", "--excavation-done", "--attacker-distance", "--attacker-speed", "--engagement-margin", "--rules-version",
      "--play-minutes", "--debrief-minutes", "--log-dir", "--port",
      ...(action === "run" ? [...effortFlags, "--relic-seed"] : [])].includes(key) || !argv.length)
      throw fail(usage);
    if (key === "--relic-seed" && !/^\d+$/.test(argv[0])) throw fail("Use an unsigned 32-bit relic seed.");
    options[key.slice(2)] = argv.shift();
  }
  const dir = options.dir || ".test-work/skirmish-baseline";
  if (action === "watch") return watch(dir);
  if (action === "status") return console.log(JSON.stringify(await readJSON(path.join(dir, "status.json")), null, 2));
  if (action === "replay") {
    const viewer = await replay(dir, { port: Number(options.port ?? 0) });
    const close = () => viewer.server.shutdown().catch(() => { process.exitCode = 1; });
    process.once("SIGINT", close); process.once("SIGTERM", close);
    return console.log(viewer.url);
  }
  if (action === "summary") {
    const result = await require("./skirmish-summary.cjs").summarize(dir);
    return console.log(JSON.stringify(result, null, 2));
  }
  if (!["run", "resume"].includes(action)) throw fail(usage);
  const provider = options.provider ?? "sdk";
  for (const flag of effortFlags) commanderReasoningEffort(options[flag.slice(2)], provider, "SKIRMISH_CONFIGURATION");
  const stop = new AbortController();
  const sigint = () => stop.abort("SIGINT"), sigterm = () => stop.abort("SIGTERM");
  process.once("SIGINT", sigint); process.once("SIGTERM", sigterm);
  try {
    if (action === "resume") return console.log(JSON.stringify(await resume({ dir,
      requireCaptainOrders: options["require-captain-orders"], signal: stop.signal })));
    console.log(JSON.stringify(await run({ dir, logDir: options["log-dir"] ?? path.join(dir, "logs"),
      models: { a: options["model-a"] ?? "gpt-6-luna", b: options["model-b"] ?? "gpt-6-luna" },
      reasoningEfforts: Object.fromEntries(["a", "b"].map(side =>
        [side, options[`reasoning-effort-${side}`] ?? options["reasoning-effort"]])),
      provider, seed: Number(options.seed ?? 1573), budget: Number(options.budget ?? 125),
      relicSeed: options["relic-seed"] === undefined ? undefined : Number(options["relic-seed"]),
      scenario: options.scenario ?? "skirmish",
      defenderSide: options.defender ?? "a", decisionCadence: options.cadence,
      timeLimit: options["time-limit"] === undefined ? undefined : Number(options["time-limit"]),
      ...Object.fromEntries([["excavation-done", "excavationDone"], ["attacker-distance", "attackerDistance"],
        ["attacker-speed", "attackerSpeed"], ["engagement-margin", "engagementMargin"], ["rules-version", "rulesVersion"]]
        .filter(([flag]) => options[flag] !== undefined).map(([flag, key]) => [key, Number(options[flag])])),
      playMinutes: Number(options["play-minutes"] ?? 40),
      debriefMinutes: Number(options["debrief-minutes"] ?? 5), port: Number(options.port ?? 0),
      heapMB: Number(options["heap-mb"] ?? 12288),
      patternWorkshop: options["pattern-workshop"],
      requireCaptainOrders: options["require-captain-orders"], signal: stop.signal })));
  } catch (error) {
    if (action === "run" && !stop.signal.aborted) {
      await privateDirectory(localDirectory(dir));
      await atomicJSON(path.join(dir, "failure.json"), { at: Date.now(), code: error.code || "SKIRMISH_FAILED",
        message: await sanitizedFailureMessage(error, dir) });
    }
    throw error;
  } finally { process.removeListener("SIGINT", sigint); process.removeListener("SIGTERM", sigterm); }
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ code: error.code || "SKIRMISH_FAILED", message: error.message })); process.exitCode = 1;
});
module.exports = { run, resume, claimIdle, watch, replay, defaultDebriefBriefing,
  scenarioConfiguration, composeBriefings, sanitizedFailureMessage };
