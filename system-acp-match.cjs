"use strict";
const { setDevFlags } = require("./dev-flags.cjs");
const path = require("node:path"), fs = require("node:fs/promises");
const { spawn } = require("node:child_process"), { setTimeout: sleep } = require("node:timers/promises");
const { atomicJSON, readJSON, privateDirectory, lock } = require("./durable-store.cjs");
const Player = require("./system-acp-player.cjs");
const { experimentTiming } = require("./system-experiment-run.cjs");
const Debrief = require("./system-player-run.cjs");
const Defect = require("./game-defect.cjs");
const CaptainGate = require("./skirmish-captain-gate.cjs");
const fail = (code, message) => Object.assign(new Error(message), { code });
const sides = ["a", "b"];
// Supply either a shared model string or models: { a: string, b: string }, never both.
async function initialize({ dir, players, model, models, provider = "acp", reasoningEfforts = {}, playMinutes = 40, debriefMinutes = 5,
  ordinary = false, briefing = "", briefings = {}, debriefBriefing = "", notebooks = {}, campaign = false,
  requireCaptainOrders = false, logDir = null, now = Date.now() }) {
  if (!ordinary) setDevFlags({ experiment: true });
  const selectedSides = Object.keys(players || {});
  if (!selectedSides.length || selectedSides.some(side => !sides.includes(side)) ||
      !ordinary && selectedSides.length !== 2)
    throw fail("MATCH_CONFIGURATION", "Supply both experiment players, or explicitly ordinary private player sides.");
  if (typeof requireCaptainOrders !== "boolean" || requireCaptainOrders && (ordinary || selectedSides.length !== 2))
    throw fail("MATCH_CONFIGURATION", "Captain-order experiments require both experiment players and a boolean policy.");
  if (requireCaptainOrders) CaptainGate.questions(debriefBriefing);
  if (!["acp", "sdk"].includes(provider)) throw fail("MATCH_CONFIGURATION", "Choose provider sdk or acp.");
  const validModel = value => typeof value === "string" && value.trim().length > 0;
  if (models !== undefined
    ? model !== undefined || !models || typeof models !== "object" || Array.isArray(models) ||
      Object.keys(models).length !== selectedSides.length || selectedSides.some(side => !Object.hasOwn(models, side) || !validModel(models[side]))
    : !validModel(model))
    throw fail("MATCH_CONFIGURATION", "Supply either a nonempty model string or models: { a: nonempty string, b: nonempty string }, never both.");
  const resolvedModels = Object.fromEntries(selectedSides.map(side => [side, models === undefined ? model : models[side]]));
  if (!reasoningEfforts || typeof reasoningEfforts !== "object" || Array.isArray(reasoningEfforts) ||
      Object.keys(reasoningEfforts).some(side => !selectedSides.includes(side)))
    throw fail("MATCH_CONFIGURATION", "reasoningEfforts must identify selected commander sides.");
  for (const effort of Object.values(reasoningEfforts)) Debrief.commanderReasoningEffort(effort, provider, "MATCH_CONFIGURATION");
  if (!briefings || typeof briefings !== "object" || Array.isArray(briefings) ||
      Object.entries(briefings).some(([side, text]) => !selectedSides.includes(side) || typeof text !== "string" ||
        text.length > CaptainGate.BRIEFING_LIMIT))
    throw fail("MATCH_CONFIGURATION", "briefings must contain bounded per-side mission text.");
  if (requireCaptainOrders) for (const side of selectedSides) CaptainGate.briefing(briefings[side] ?? briefing);
  if (typeof campaign !== "boolean" || !notebooks || typeof notebooks !== "object" || Array.isArray(notebooks) ||
      Object.entries(notebooks).some(([side, text]) => !selectedSides.includes(side) || typeof text !== "string" || text.length > 8000))
    throw fail("MATCH_CONFIGURATION", "notebooks must contain per-side text of at most 8000 characters; campaign must be boolean.");
  dir = path.resolve(dir); await privateDirectory(dir);
  const release = await lock(path.join(dir, "supervisor-lock"));
  try {
    if (await readJSON(path.join(dir, "manifest.json"), true)) throw fail("MATCH_CONFIGURATION", "Match supervisor already initialized.");
    const credentials = await Promise.all(selectedSides.map(side => readJSON(players[side])));
    if (credentials.some((p, i) => p.matchId !== credentials[0].matchId || p.url !== credentials[0].url || p.side !== selectedSides[i]))
      throw fail("MATCH_CONFIGURATION", "Supply distinct private sides of the same match.");
    const timing = ordinary ? { playDeadline: null, debriefDeadline: null } : experimentTiming({ playMinutes, debriefMinutes }, now);
    for (const side of selectedSides) await Player.initialize({ dir: path.join(dir, side), playerFile: players[side],
      model: resolvedModels[side], provider, reasoningEffort: reasoningEfforts[side], debriefBriefing,
      // The gate is disclosed in each side's durable experiment briefing, never generic player policy.
      briefing: requireCaptainOrders ? CaptainGate.briefing(briefings[side] ?? briefing) : briefings[side] ?? briefing,
      notebook: notebooks[side] ?? "", campaign, experiment: !ordinary, stopDirectory: dir, logDir, ...timing });
    await atomicJSON(path.join(dir, "manifest.json"), { version: 1, matchId: credentials[0].matchId, sides: selectedSides,
      ordinary, model, models: resolvedModels, provider, briefing, briefings, debriefBriefing, notebooks, campaign,
      ...(Object.values(reasoningEfforts).some(effort => effort !== undefined) ? { reasoningEfforts } : {}),
      ...(requireCaptainOrders ? { requireCaptainOrders: true, captainOrdersRequirementDisclosed: true,
        captainOrdersConstraint: CaptainGate.playerConstraint } : {}),
      logDir: logDir ? path.resolve(logDir) : null, ...timing });
    await atomicJSON(path.join(dir, "supervisor.json"), { phase: "ready", lastProgressAt: now, players: {}, events: [] });
  } finally { await release(); }
}
async function status(dir) {
  const manifest = await readJSON(path.join(dir, "manifest.json"));
  if (!manifest.ordinary) setDevFlags({ experiment: true });
  const state = await readJSON(path.join(dir, "supervisor.json"));
  const players = Object.fromEntries(await Promise.all((manifest.sides || sides).map(async side => [side, await Player.status(path.join(dir, side))])));
  if (state.defectStop || state.hostStop || state.captainOrdersStop) {
    const proofs = await Promise.all(Object.keys(players).map(async side => {
      const playerDir = path.join(dir, side);
      if (!await readJSON(path.join(playerDir, "debrief.json"), true)) return null;
      return Debrief.status({ playerFile: path.join(playerDir, "player.json"), out: path.join(playerDir, "debrief.json") });
    }));
    (state.captainOrdersStop || state.hostStop || state.defectStop).debriefStatus = proofs.every(proof => proof?.debriefStatus === "complete") ? "complete" : "pending";
  }
  return { ...manifest, ...state, players };
}
// A side is deciding while its latest own boundary is an unsealed, nonresolving planning/deployment state.
const deciding = player => {
  const boundary = player.boundary;
  return !!boundary && !boundary.resolving && !boundary.submitted && ["planning", "deployment"].includes(boundary.phase) &&
    !["complete", "debriefing"].includes(player.phase);
};
async function supervise(dir, { signal, tickMs = 1000, staleMs = 360000, stallMs = 600000, planningDecisionMs, clockMarginMs = 600000,
  launch = spawn, now = Date.now,
  readCaptainGate, stopCaptainExecution,
  readHostFailure, hostDebriefMs = 300000,
  onEvent = event => console.log(JSON.stringify(event)) } = {}) {
  dir = path.resolve(dir);
  const release = await lock(path.join(dir, "supervisor-lock")), children = new Map(), outputs = new Set();
  const filename = path.join(dir, "supervisor.json");
  const state = await readJSON(filename), manifest = await readJSON(path.join(dir, "manifest.json"));
  if (!manifest.ordinary) setDevFlags({ experiment: true });
  const sides = manifest.sides || ["a", "b"];
  const record = async event => {
    const row = { at: now(), ...event }; state.events.push(row);
    if (state.events.length > 512) state.events.splice(0, state.events.length - 512);
    await atomicJSON(filename, state); await onEvent(row);
  };
  async function stopChildren(timeoutMs) {
    for (const child of children.values()) if (!child.exited) child.process.kill("SIGTERM");
    const done = Promise.all([...children.values()].map(child => child.done));
    let timer;
    if (timeoutMs !== undefined) timer = setTimeout(() => {
      for (const child of children.values()) if (!child.exited) child.process.kill("SIGKILL");
    }, timeoutMs);
    try { await done; } finally { clearTimeout(timer); }
  }
  async function captainCloseout(gate) {
    if (!state.captainOrdersStop) {
      state.captainOrdersStop = { reason: gate.reason, failingSides: gate.failingSides,
        turn: gate.turn, stage: "stopping", at: now(), debriefDeadline: now() + hostDebriefMs };
      state.status = "unfinished"; state.terminalReason = gate.reason;
      await atomicJSON(path.join(dir, "manifest.json"), { ...manifest, status: "unfinished",
        terminalReason: gate.reason, captainOrdersGate: gate });
      await record({ type: "captain-orders-gated", ...state.captainOrdersStop });
    }
    if (state.captainOrdersStop.stage !== "stopping") return;
    for (const side of sides) await Player.control(path.join(dir, side), { paused: true });
    const closing = Promise.resolve().then(() => stopCaptainExecution()).then(result => ({ result }), error => ({ error }));
    await stopChildren(30000); children.clear();
    for (const side of sides) {
      const playerDir = path.join(dir, side), stateFile = path.join(playerDir, "state.json");
      const ownState = await readJSON(stateFile), own = await readJSON(path.join(playerDir, "observation.json"), true);
      const debriefBriefing = CaptainGate.questions(ownState.debriefBriefing);
      await atomicJSON(stateFile, { ...ownState, debriefBriefing });
      if (!await readJSON(path.join(playerDir, "debrief.json"), true))
        await Player.prepareCloseout({ playerFile: path.join(playerDir, "player.json"), campaign: manifest.campaign === true,
          out: path.join(playerDir, "debrief.json"), terminalReason: "decision_limit", lastObservation: own,
          debriefBriefing, operatorStop: gate.reason === CaptainGate.reason ? "first-planning-seal" : "operator",
          lastSubmission: Debrief.submissionState(ownState, own) });
      if ((await Player.status(playerDir)).sessionId) await Player.control(playerDir, { paused: false });
      const tracked = state.players[side] ||= { starts: 0 };
      tracked.consecutiveExits = 0; tracked.nextStartAt = 0;
    }
    const closed = await closing;
    if (closed.error) {
      state.captainOrdersStop.hostCloseError = closed.error.code || "HOST_CLOSE_FAILED";
    }
    state.captainOrdersStop.stage = "debriefing";
    state.captainOrdersStop.debriefDeadline = now() + hostDebriefMs;
    await atomicJSON(filename, state);
  }
  async function hostCloseout(failure) {
    if (!state.hostStop) {
      state.hostStop = { code: "SKIRMISH_HOST_EXIT", stage: "stopping", at: now(),
        debriefDeadline: now() + hostDebriefMs };
      state.status = "unfinished"; state.terminalReason = "error";
      await record({ type: "host-failed", code: state.hostStop.code,
        exitCode: Number.isInteger(failure.exitCode) ? failure.exitCode : null });
    }
    if (state.hostStop.stage !== "stopping") return;
    for (const side of sides) await Player.control(path.join(dir, side), { paused: true });
    await stopChildren(30000); children.clear();
    for (const side of sides) {
      const playerDir = path.join(dir, side);
      if (!await readJSON(path.join(playerDir, "debrief.json"), true)) {
        const own = await readJSON(path.join(playerDir, "observation.json"), true);
        await Player.prepareCloseout({ playerFile: path.join(playerDir, "player.json"), campaign: manifest.campaign === true,
          out: path.join(playerDir, "debrief.json"), terminalReason: "error", errorCode: state.hostStop.code,
          debriefBriefing: (await readJSON(path.join(playerDir, "state.json"))).debriefBriefing,
          lastObservation: own,
          lastSubmission: Debrief.submissionState(await readJSON(path.join(playerDir, "state.json")), own) });
      }
      if ((await Player.status(playerDir)).sessionId) await Player.control(playerDir, { paused: false });
      const tracked = state.players[side] ||= { starts: 0 };
      tracked.consecutiveExits = 0; tracked.nextStartAt = 0;
    }
    state.hostStop.stage = "debriefing";
    await atomicJSON(filename, state);
  }
  async function defectCloseout(reports) {
    for (const report of reports)
      if (report.matchId !== manifest.matchId || !sides.includes(report.side))
        throw fail("MATCH_CONFIGURATION", "Defect report belongs to another match or side.");
    if (!state.defectStop) {
      const first = reports[0];
      state.defectStop = { side: first.side, summary: first.report.summary, reportId: first.receipt.reportId, stage: "stopping" };
      state.status = "unfinished"; state.terminalReason = "defect_reported";
      await atomicJSON(filename, state);
    }
    for (const report of reports) {
      await Defect.publish(report, { stopDirectory: dir, logDir: manifest.logDir });
    }
    if (state.defectStop.stage !== "stopping") return;
    const { side, summary, reportId } = state.defectStop;
    await atomicJSON(path.join(dir, "manifest.json"), { ...manifest, status: "unfinished",
      terminalReason: "defect_reported", defectReport: { side, summary, reportId } });
    await record({ type: "defect_reported", side, summary, reportId, status: "unfinished" });
    for (const side of sides) await Player.control(path.join(dir, side), { paused: true });
    await stopChildren(); children.clear();
    for (const side of sides) {
      const playerDir = path.join(dir, side), own = reports.find(report => report.side === side),
        lastObservation = await readJSON(path.join(playerDir, "observation.json"), true);
      if (!await readJSON(path.join(playerDir, "debrief.json"), true))
        await Player.prepareCloseout({ playerFile: path.join(playerDir, "player.json"), out: path.join(playerDir, "debrief.json"), campaign: manifest.campaign === true,
          terminalReason: own ? "defect_reported" : "opponent_stopped",
          debriefBriefing: (await readJSON(path.join(playerDir, "state.json"))).debriefBriefing,
          lastSubmission: Debrief.submissionState(await readJSON(path.join(playerDir, "state.json")), lastObservation),
          lastObservation,
          ...(own ? { defectReport: own.report } : {}) });
      // Only a retained original context can author an offline reflection.
      if ((await Player.status(playerDir)).sessionId) await Player.control(playerDir, { paused: false });
      const tracked = state.players[side] ||= { starts: 0, consecutiveExits: 0, nextStartAt: 0 };
      tracked.consecutiveExits = 0; tracked.nextStartAt = 0;
    }
    state.defectStop.stage = "debriefing";
    await atomicJSON(filename, state);
  }
  try {
    if (readHostFailure !== undefined && typeof readHostFailure !== "function" ||
        !Number.isFinite(hostDebriefMs) || hostDebriefMs <= 0)
      throw fail("MATCH_CONFIGURATION", "Host failure monitoring needs a reader and finite separate debrief allowance.");
    // Experiments default to a 45-minute per-boundary decision ceiling; ordinary matches have none unless configured.
    const decisionCeilingMs = planningDecisionMs === undefined ? manifest.ordinary ? null : 2700000 : planningDecisionMs;
    if (decisionCeilingMs !== null && !(Number.isFinite(decisionCeilingMs) && decisionCeilingMs > 0))
      throw fail("MATCH_CONFIGURATION", "planningDecisionMs must be a positive finite millisecond ceiling or null.");
    if (manifest.requireCaptainOrders && (typeof readCaptainGate !== "function" || typeof stopCaptainExecution !== "function"))
      throw fail("MATCH_CONFIGURATION", "Captain-order gates require the owned host's durable gate reader and bounded close callback.");
    for (const side of sides) {
      const owner = await readJSON(path.join(dir, side, "runner-lock", "process.lock"), true);
      if (owner) {
        let alive = true;
        try { process.kill(owner.pid, 0); } catch (error) { if (error.code !== "ESRCH") throw error; alive = false; }
        if (alive) throw fail("MATCH_RUNNING", "An existing controller is still running; do not duplicate or signal an unowned process.");
      }
    }
    if (state.hostStop?.stage === "finished") return await status(dir);
    if (state.captainOrdersStop?.stage === "finished") {
      const current = await status(dir);
      if (current.captainOrdersStop.debriefStatus === "complete" || !Object.values(current.players).some(player =>
        player.sessionId && !player.control.paused && player.control.revision > player.controlRevision)) return current;
      state.captainOrdersStop.stage = "debriefing";
      state.captainOrdersStop.debriefDeadline = now() + hostDebriefMs;
    }
    if (state.defectStop?.stage === "finished") {
      const current = await status(dir);
      state.defectStop.debriefStatus = current.defectStop.debriefStatus;
      const resume = current.defectStop.debriefStatus !== "complete" && Object.values(current.players).some(player =>
        player.sessionId && !player.control.paused && player.control.revision > player.controlRevision);
      if (!resume) return current;
      // An explicit recovery may resume only the already persisted offline closeouts.
      state.defectStop.stage = "debriefing";
    }
    state.phase = "running"; await record({ type: "supervisor-start", matchId: manifest.matchId });
    if (state.hostStop) await hostCloseout({});
    if (state.captainOrdersStop) await captainCloseout(state.captainOrdersStop);
    while (!signal?.aborted) {
      const hostFailure = !state.hostStop && !state.captainOrdersStop && await readHostFailure?.();
      if (hostFailure) await hostCloseout(hostFailure);
      if (manifest.requireCaptainOrders && !state.captainOrdersStop && !state.hostStop && !state.defectStop) {
        const gate = await readCaptainGate();
        if (gate && gate.matchId !== manifest.matchId)
          throw fail("MATCH_CONFIGURATION", "Captain gate belongs to another match.");
        if (gate?.phase === "error") await captainCloseout({ ...gate, reason: "captain_gate_unavailable", failingSides: [] });
        if (gate?.phase === "failed") {
          if (gate.reason !== CaptainGate.reason || !Array.isArray(gate.failingSides) || !gate.failingSides.length ||
              gate.failingSides.some(side => !sides.includes(side)))
            throw fail("MATCH_CONFIGURATION", "Captain gate has invalid operator evidence.");
          await captainCloseout(gate);
        }
      }
      const reports = (await Promise.all(sides.map(side =>
        readJSON(path.join(dir, side, "defect-report.json"), true)))).filter(Boolean)
        .sort((a, b) => a.recordedAt - b.recordedAt || a.side.localeCompare(b.side));
      if (reports.length && !state.hostStop && !state.captainOrdersStop) await defectCloseout(reports);
      if (state.hostStop && now() >= state.hostStop.debriefDeadline) {
        state.phase = "host-failed"; state.hostStop.stage = "finished"; state.hostStop.debriefStatus = "pending";
        for (const side of sides) await Player.control(path.join(dir, side), { paused: true });
        await record({ type: "supervisor-stopped", phase: state.phase, reason: "separate-debrief-budget-expired" });
        break;
      }
      if (state.captainOrdersStop && now() >= state.captainOrdersStop.debriefDeadline) {
        state.phase = "captain-orders-gated"; state.captainOrdersStop.stage = "finished";
        state.captainOrdersStop.debriefStatus = "pending";
        for (const side of sides) await Player.control(path.join(dir, side), { paused: true });
        await record({ type: "supervisor-stopped", phase: state.phase, reason: "separate-debrief-budget-expired" });
        break;
      }
      let complete = 0, blocked = false, unavailable = 0;
      const boundaries = [];
      for (const side of sides) {
        const playerDir = path.join(dir, side), player = await Player.status(playerDir);
        const tracked = state.players[side] ||= { starts: 0, consecutiveExits: 0, nextStartAt: 0 };
        const child = children.get(side);
        boundaries.push([side, player.boundary || null]);
        const planningKey = deciding(player) ?
          JSON.stringify([player.boundary.turn ?? null, player.boundary.time ?? null, player.boundary.phase]) : null;
        if (tracked.planningBoundary !== planningKey) {
          // Planning timers restart at every phase/boundary change and never extend execution.
          tracked.planningBoundary = planningKey; tracked.planningSince = planningKey ? now() : null;
          tracked.lastDecisionActivity = null; tracked.clockStopAt = null;
        }
        // With a planning clock, the per-boundary ceiling is only a stall guard after the bank (the player's real
        // limit) could have run out plus a margin; it never fires while the server-side clock can still run.
        const clock = planningKey && player.boundary.planningClock;
        if (clock?.state === "running" && Number.isFinite(clock.remainingSeconds) && Number.isFinite(clock.observedAt))
          tracked.clockStopAt = Math.max(tracked.clockStopAt ?? -Infinity, clock.observedAt + clock.remainingSeconds * 1000 + clockMarginMs);
        else if (clock?.state === "paused") tracked.clockStopAt = Math.max(tracked.clockStopAt ?? -Infinity, now() + clockMarginMs);
        const decisionCalls = player.decisionActivity?.calls ?? 0;
        // The first observation is a baseline; restarts and polls do not advance this durable counter.
        if (planningKey && tracked.decisionCalls !== undefined && decisionCalls > tracked.decisionCalls)
          tracked.lastDecisionActivity = { observedAt: now(), at: player.decisionActivity.at ?? null,
            tool: player.decisionActivity.tool ?? null, ok: player.decisionActivity.ok ?? null, calls: decisionCalls };
        tracked.decisionCalls = decisionCalls;
        if (state.defectStop || state.hostStop || state.captainOrdersStop) {
          const proof = await Debrief.status({ playerFile: path.join(playerDir, "player.json"),
            out: path.join(playerDir, "debrief.json") });
          if (proof.debriefStatus === "complete") { complete++; continue; }
          if (!player.sessionId || player.phase === "complete") { unavailable++; continue; }
        }
        if (tracked.phase !== player.phase) {
          tracked.phase = player.phase;
          await record({ type: "player-phase", side, phase: player.phase, error: player.lastError });
        }
        if (tracked.receipt !== player.lastReceipt?.hash && player.lastReceipt) {
          tracked.receipt = player.lastReceipt.hash; tracked.consecutiveExits = 0;
        }
        if (child?.exited) {
          await record({ type: "controller-exit", side, code: child.code, signal: child.signal, error: child.error });
          children.delete(side);
          await child.output.close(); outputs.delete(child.output);
          tracked.consecutiveExits++;
          tracked.nextStartAt = now() + Math.min(60000, 1000 * 2 ** Math.min(tracked.consecutiveExits - 1, 6));
        }
        if (player.phase === "complete") { complete++; continue; }
        const resumePending = !player.control.paused && player.control.revision > player.controlRevision;
        if (player.control.paused || ["blocked", "paused"].includes(player.phase) && !resumePending) {
          if (state.hostStop || state.captainOrdersStop) unavailable++; else blocked = true;
          continue;
        }
        if (resumePending && tracked.resumeRevision !== player.control.revision) {
          tracked.resumeRevision = player.control.revision; tracked.consecutiveExits = 0; tracked.nextStartAt = 0;
        }
        if (tracked.consecutiveExits >= 5) {
          if (state.hostStop || state.captainOrdersStop) unavailable++; else blocked = true;
          await record({ type: "controller-blocked", side, reason: "five-consecutive-process-exits" }); continue;
        }
        if (children.has(side)) {
          // A clock-bounded invocation declares its own deadline; liveness applies after it, never before.
          const staleAt = player.activity ? Math.max(player.activity.startedAt + staleMs,
            Number.isFinite(player.activity.deadlineAt) ? player.activity.deadlineAt + 60000 : -Infinity) : Infinity;
          if (player.activity && now() > staleAt && !child.stoppingAt) {
            child.stoppingAt = now();
            await record({ type: "controller-restarting", side, reason: "operation-exceeded-liveness-budget", activity: player.activity.kind });
            child.process.kill("SIGTERM");
          }
          continue;
        }
        if (now() < tracked.nextStartAt) continue;
        const output = await fs.open(path.join(playerDir, "controller.log"), "a", 0o600); outputs.add(output);
        const process = launch(global.process.execPath, [path.join(__dirname, "system-acp-player.cjs"), "run", "--dir", playerDir],
          { cwd: __dirname, stdio: ["ignore", output.fd, output.fd] });
        const running = { process, output, exited: false };
        running.done = new Promise(resolve => {
          process.once("error", error => { running.error = error.code || "SPAWN_FAILED"; running.exited = true; resolve(); });
          process.once("exit", (code, exitSignal) => {
            running.code = code; running.signal = exitSignal; running.exited = true; resolve();
          });
        });
        children.set(side, running); tracked.starts++; tracked.pid = process.pid ?? null;
        await record({ type: "controller-start", side, attempt: tracked.starts, pid: tracked.pid });
      }
      const progress = JSON.stringify(boundaries);
      if (progress !== state.progress) {
        state.progress = progress; state.lastProgressAt = now(); state.stalled = false; delete state.stall;
      }
      const stopped = state.defectStop || state.hostStop || state.captainOrdersStop;
      const decidingSides = sides.filter(side => state.players[side]?.planningBoundary);
      const stallPhase = boundaries.some(([, boundary]) => boundary?.resolving) ? "execution" :
        decidingSides.length ? "planning" : "waiting";
      // In planning, durable commander decision work defers the inactivity timer; execution and waiting
      // keep the original accepted-boundary/readiness timer.
      const lastActivity = stallPhase !== "planning" ? null : decidingSides
        .map(side => state.players[side].lastDecisionActivity && { side, ...state.players[side].lastDecisionActivity })
        .filter(Boolean).sort((a, b) => b.observedAt - a.observedAt)[0] ?? null;
      const stallAnchor = Math.max(state.lastProgressAt, lastActivity?.observedAt ?? -Infinity);
      if (!stopped && !state.stalled && now() - stallAnchor >= stallMs) {
        state.stalled = true;
        state.stall = { timer: stallPhase === "planning" ? "planning-inactivity" : "accepted-boundary", phase: stallPhase,
          stallMs, at: now(), lastProgressAt: state.lastProgressAt, lastActivityAt: lastActivity?.observedAt ?? null, lastActivity };
        await record({ type: "match-stalled", ...state.stall, reason: stallPhase === "planning" ?
          "No accepted-boundary/readiness progress or commander decision-tool activity; polls and controller restarts are not decisions." :
          "No accepted-boundary/readiness progress; inspect player errors and server execution. Polls are not decisions." });
      }
      if (!stopped && !state.planningDecisionStop && decisionCeilingMs !== null && stallPhase === "planning") {
        const side = decidingSides.find(side => now() - state.players[side].planningSince >= decisionCeilingMs &&
          !(now() < (state.players[side].clockStopAt ?? -Infinity)));
        if (side) {
          const tracked = state.players[side], [turn, time, phase] = JSON.parse(tracked.planningBoundary);
          state.planningDecisionStop = { side, boundary: { turn, time, phase }, timer: "planning-decision-ceiling",
            ceilingMs: decisionCeilingMs, planningSince: tracked.planningSince, at: now(),
            lastActivityAt: tracked.lastDecisionActivity?.observedAt ?? null, lastActivity: tracked.lastDecisionActivity ?? null };
          await record({ type: "planning-decision-budget-exceeded", ...state.planningDecisionStop,
            reason: "One planning decision exceeded its finite ceiling; gameplay ends for both sides and same-session debriefs follow." });
          // End gameplay through the ordinary experiment deadline; closeouts stay with each original context.
          const deadline = new Date(now()).toISOString();
          for (const each of sides) {
            const control = (await Player.status(path.join(dir, each))).control;
            if (control.playDeadline === null || Date.parse(control.playDeadline) > now())
              await Player.control(path.join(dir, each), { playDeadline: deadline });
          }
        }
      }
      if (complete === sides.length || blocked || state.defectStop && complete + unavailable === sides.length ||
          state.captainOrdersStop && complete + unavailable === sides.length ||
          state.hostStop && complete + unavailable === sides.length) {
        state.phase = state.captainOrdersStop ? "captain-orders-gated" : state.hostStop ? "host-failed" : state.defectStop ? "defect_reported" :
          complete === sides.length ? "complete" : "blocked";
        if (state.defectStop) {
          state.defectStop.stage = "finished";
          state.defectStop.debriefStatus = complete === sides.length ? "complete" : "pending";
        }
        if (state.hostStop) {
          state.hostStop.stage = "finished";
          state.hostStop.debriefStatus = complete === sides.length ? "complete" : "pending";
        }
        if (state.captainOrdersStop) {
          state.captainOrdersStop.stage = "finished";
          state.captainOrdersStop.debriefStatus = complete === sides.length ? "complete" : "pending";
        }
        if (blocked || state.hostStop || state.captainOrdersStop) for (const side of sides) await Player.control(path.join(dir, side), { paused: true });
        await record({ type: "supervisor-stopped", phase: state.phase });
        break;
      }
      await atomicJSON(filename, state);
      try { await sleep(tickMs, undefined, { signal }); }
      catch (error) { if (!signal?.aborted) throw error; }
    }
    if (signal?.aborted) {
      state.phase = state.captainOrdersStop ? "captain-orders-gated" : state.hostStop ? "host-failed" : state.defectStop ? "defect_reported" : "stopped";
      await record({ type: "supervisor-stopped", phase: state.phase });
    }
  } finally {
    try {
      await stopChildren(); await Promise.all([...outputs].map(output => output.close()));
      if (state.defectStop || state.hostStop || state.captainOrdersStop) {
        const proofs = await Promise.all(sides.map(async side => {
          const playerDir = path.join(dir, side);
          if (!await readJSON(path.join(playerDir, "debrief.json"), true)) return null;
          return Debrief.status({ playerFile: path.join(playerDir, "player.json"), out: path.join(playerDir, "debrief.json") });
        }));
        (state.captainOrdersStop || state.hostStop || state.defectStop).debriefStatus = proofs.every(proof => proof?.debriefStatus === "complete") ? "complete" : "pending";
        await atomicJSON(filename, state);
      }
    }
    finally { await release(); }
  }
  return status(dir);
}
async function main(argv) {
  const action = argv.shift(), options = {};
  while (argv.length) {
    const key = argv.shift();
    if (!["--dir", "--a", "--b", "--model", "--provider", "--play-minutes", "--debrief-minutes", "--log-dir"].includes(key) || !argv.length)
      throw fail("MATCH_CONFIGURATION", "Use init|run|status|resume --dir DIR; init needs --a FILE --b FILE --model MODEL.");
    options[key.slice(2)] = argv.shift();
  }
  if (!options.dir) throw fail("MATCH_CONFIGURATION", "--dir is required.");
  if (action === "init") await initialize({ dir: options.dir, players: { a: options.a, b: options.b }, model: options.model,
    provider: options.provider ?? "acp",
    logDir: options["log-dir"] ?? null,
    playMinutes: Number(options["play-minutes"] ?? 40), debriefMinutes: Number(options["debrief-minutes"] ?? 5) });
  else if (action === "resume") for (const side of (await readJSON(path.join(options.dir, "manifest.json"))).sides || sides)
    await Player.control(path.join(options.dir, side), { paused: false });
  else if (action === "run") {
    const stop = new AbortController(), abort = () => stop.abort();
    process.once("SIGINT", abort); process.once("SIGTERM", abort);
    try { await supervise(options.dir, { signal: stop.signal }); }
    finally { process.removeListener("SIGINT", abort); process.removeListener("SIGTERM", abort); }
  } else if (action !== "status") throw fail("MATCH_CONFIGURATION", "Unknown supervisor operation.");
  console.log(JSON.stringify(await status(options.dir), null, 2));
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ code: error.code || "MATCH_INTERNAL", message: error.message })); process.exitCode = 1;
});
module.exports = { initialize, supervise, status };
