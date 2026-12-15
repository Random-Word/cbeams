"use strict";
const { devFlags, setDevFlags } = require("./dev-flags.cjs");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const Play = require("./play-state.js");
const Defect = require("./game-defect.cjs");
const { cli: systemAiCli, parseDeadline } = require("./system-ai-client.cjs");

const protocol = "cbeams-player-debrief/1";
const strikeHistoryLimit = 3;
const terminalReasons = ["complete", "time_limit", "experiment_budget", "decision_limit", "error", "opponent_stopped", "defect_reported"];
const planningWorkflow = "Use stage:true and preview_draft to check trajectories and clearances before sealing. Batch independent reads or edits in parallel; serialize same-draft writes.";
function commanderProcess(phase, { reminder = false } = {}) {
  const duel = "A skilled opponent will optimize fleet design, arrival trajectories, sensing geometry and tactical timing.";
  if (phase === "deployment") return `${duel} Use get_rules, map and inspect freely; they advance zero simulated time. ` +
    "Check arrival limits and gateway geometry; inspect map facets gateways and catalogue. The template is a neutral starting reference: customize it, pick an example or keep it.";
  if (phase === "planning") return reminder ?
    "Check threats, sensor blockers, idle reserves and forecasts. Reads and previews cost zero simulated time." :
    `${duel} Use get_rules, inspect, map and preview_draft freely; they advance zero simulated time. ` +
      "Check mechanics, gateway and arrival geometry, sensor and weapon status, and forecasts. Review delivered threats, sensor acquisition blockers and idle reserves before editing or retaining orders.";
}
function commanderReasoningEffort(value, provider = "sdk", code = "PLAYER_CONFIGURATION") {
  if (value === undefined) return;
  if (!["low", "medium", "high", "xhigh", "max"].includes(value) || provider !== "sdk")
    throw Object.assign(new Error("Commander reasoningEffort must be low, medium, high, xhigh or max, and requires provider sdk."), { code });
  return value;
}
const playerBrief = `cbeams: command your fleet in a fictional 2D relic-retrieval strategy game.
OBJECTIVE: check actual objective, budget, rulesVersion and arrival limits. Public sites hide occupancy. Extra capture modules add capacity, not speed. Extract cargo, keep the hull. Timeout: extractions, then destroyed hardware points (warheads zero).
UNITS AND EVIDENCE: local km, km/s, radians, simulated seconds. Public gateways link layers for cross-system travel and preserve local velocity; no cargo transit. A lone bearing has no range. Separated receivers can fix range passively. Wide passive coverage helps detect carried relic beacons across layer 0. Check measurement age, delivery and uncertainty. Silence proves no absence; flashes do not confirm hits. Weapons free: prioritize delivered non-allies, including decoys. Allies and bodies block fire. Hold fire and firing emissions with systems.laser.enabled:false or moduleMissions[id].enabled:false.
DEPLOYMENT: record extraction/denial strategy, engagement tactics, tactic-derived loadouts and each hull's purpose. In intelPlan identify each fleet's observers, coverage and timing. Validate, record fleet_fit, seal.
PLANNING: review losses, threats, drift, idle fleets, reserves, coverage and captain orders. Give holds a purpose and review point. ${planningWorkflow} Revise or retain and seal. First seal: hypotheses:[{claim,test?}] (1–3); after material change revise or affirm hypothesesStill:true. continueRest retains unaddressed hulls; duration caps execution.
CAPTAINS: before first seal brief intent, tactics, awareness, ROE, withdrawal and hypothesis evidence. briefAll fills gaps; briefingDeferral only if none required. Briefs grant no authority. Use orders action:'captain' for presets and watches. Luna can handle exceptions unless mode:'hold'.
SQUADRONS: list_squadron_playbooks, configure_squadron, inspect({kind:'squadron'}).
DETAILS: inspect evidence; get_rules for mechanics. Forecasts are conditional.
concede loses. Use report_game_defect to stop both sides unfinished only for a game-blocking defect.`;
const playerBriefSections = Object.fromEntries(playerBrief.split("\n").map((line, i) =>
  [i === 0 ? "intro" : line.match(/^([A-Z ]+):/)?.[1].toLowerCase() || "stop", line]));
function playerBriefForPhase(phase, { additions = false } = {}) {
  if (additions) return `${playerBriefSections.intro}\nPLANNING: review losses, threats, drift, idle fleets, reserves, sensor coverage and captain orders. ${planningWorkflow} First seal: 1–3 hypotheses, brief intent, tactics, awareness, ROE and withdrawal. briefAll fills gaps; briefingDeferral only if none required. After material change revise or affirm hypothesesStill:true.`;
  const keys = phase === "deployment" ? ["intro", "objective", "units and evidence", "deployment", "details", "stop"] :
    Object.keys(playerBriefSections).filter(key => key !== "deployment");
  return keys.map(key => playerBriefSections[key]).join("\n");
}
function startupStrategyGuide(phase) {
  if (phase !== "deployment" && phase !== "planning") return "";
  return `OPTIONAL STRATEGY FIELD NOTES | Prior v21 tournaments and trials through Dec 10, 2026
Adapt or ignore this advice. It sets no orders or required fleet; your current rules and delivered evidence take precedence. Read get_rules with topic "tactics" for evidence, limits and examples.

- Race for two extractions. At timeout compare relics first, then destroyed non-warhead hardware. Consider independent single-slot extractors across 2-3 sites, with escorts in supporting range from deployment. Extra slots add capacity and redundancy, not speed: 3,600 s excavation plus 300 s coupling. Both sides build on the same dig; eligible opposition freezes unfinished work. Bring armed support if you need the site, or pivot early if relief can't reach it. Leaving a nearly finished dig hands that progress to the rival. If denial protects your lead, keep it frozen. Preserve live coupling. On a public site, a completed empty search means the relic is gone; retask.
- Own the exit before coupling finishes. Stage a star-radial outward escape leg or arm a departure watch. Pickup does not turn a standing orbit into escape. Preview clearance for carrier and followers, confirm outward flight at pickup, then verify the score. Emergency thrust can burn out drives; keep spare propulsion or a donor you can couple at zero-offset station. Near the 600 km/s cap, a pursuer 500-600 s behind rarely catches up. Deny pickup, intercept ahead or race elsewhere.
- Get real range before committing weapons. Split cheap passive probes early for wide baselines on site activity and carried beacons. Cue active ranging on the observing hull; widen to an active search if the cue misses and keep a wide passive listener. Close echoes burn through jam capped at 120x thermal. Lone bearings and cross-fixes with tens to hundreds of km of position sigma do not supply fire-quality range for lasers or a 12 km warhead pass. Cargo-* fixes cue a search, not a weapon lock. Check sensorHealth before using systems.sensor.excludeFromFusion:true; geometry can resolve conflicting rays, and you can restore fusion after recovery.
- Mass fires where they serve the objective. Don't send a lone laser picket at an escorted freezer. Bring mutually supporting lasers with laser-synced shields or pair them with off-axis jam. Keep squadron focus-fire off until shooting hulls have fresh, tight local range. Keep fresh receiver-local range through terminal approach at each dart. Try slow or coupling windows and gateway emergences; recover a bad pass instead of launching on stale tracks.
- Set delegation before contact. Install JS reflexes on extractors and combat hulls; hold-site or whileExtracting:"hold" lets diggers face shields into fire without breaking coupling. Verify returning dodges restore capture flight and tasks. Put compatible MD-1 choices on separate axis keys; size triggers for the per-hull turn budget and reserve calls for critical events. Leave Luna for exceptions. Use captainFlightLock to protect plotted salvos when reflexes would disrupt them. Give Layer 2 reserves jobs and review triggers. Use the three mid-window commander wakes for plan-changing events and continue unchanged hulls to save planning time.`;
}
const debriefBrief = `Gameplay has stopped. Complete the reflection request using debrief_request and submit_debrief.
Explain what you intended and WHY decisions helped or failed, from your own retained experience.
Fill every required section; unknown/not experienced is valid. Distinguish beliefs and balance
hypotheses from facts, cite own actions/errors where available, and do not invent experience.`;

const hash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
function presentRequest(request, { instructions = true, nativeInputSchema } = {}) {
  const result = { ...request, evidence: { ...request.evidence } };
  if (!instructions) delete result.instructions;
  if (nativeInputSchema) {
    const expected = request.inputSchema || require("./agent-reflection-schema.cjs").inputSchema(request.schema);
    if (!require("node:util").isDeepStrictEqual(nativeInputSchema, expected))
      throw Object.assign(new Error("Native reflection schema differs from the saved request."), { code: "DEBRIEF_INVALID" });
    delete result.schema;
    delete result.inputSchema;
    result.schemaRef = { tool: "submit_debrief", path: "inputSchema" };
  }
  const same = (a, b) => a && b && JSON.stringify(a) === JSON.stringify(b);
  if (same(result.evidence.stopContext, result.context)) result.evidence.stopContext = { sameAs: "context" };
  if (result.evidence.lastKnown) {
    result.evidence.lastKnown = { ...result.evidence.lastKnown };
    const outcome = result.evidence.lastKnown.outcome;
    if (outcome && same(outcome.summary, result.context?.outcome))
      result.evidence.lastKnown.outcome = { ...outcome, summary: { sameAs: "context.outcome" } };
  }
  if (result.context?.outcome) {
    result.context = { ...result.context, outcome: { ...result.context.outcome } };
    delete result.context.outcome.message;
    delete result.context.outcome.materielMeaning;
  }
  return result;
}
const fail = message => Object.assign(new Error(message), { code: "DEBRIEF_INVALID" });
const object = value => value && typeof value === "object" && !Array.isArray(value);
function text(value, label) {
  if (typeof value !== "string" || !value.trim()) throw fail(`${label} requires nonempty text (use unknown/not experienced).`);
}
function identity(value, player) {
  if (!object(value) || value.matchId !== player.matchId || value.side !== player.side)
    throw fail("Wrong or missing matchId/side; only your own perspective is accepted.");
}
async function credential(filename) {
  const player = await readJSON(filename);
  if (!object(player) || typeof player.matchId !== "string" || !player.matchId ||
      !["a", "b"].includes(player.side) || typeof player.token !== "string" || !player.token)
    throw fail("Use your own player credential.");
  return player;
}
async function readJSON(filename) {
  try { return JSON.parse(await fs.readFile(filename, "utf8")); }
  catch (error) {
    if (error instanceof SyntaxError) throw fail("Invalid or partial JSON; no input contents were echoed.");
    throw error;
  }
}
function redact(value, token) {
  if (typeof value === "string") return value.split(token).join("[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
  if (Array.isArray(value)) return value.map(v => redact(v, token));
  if (object(value)) return Object.fromEntries(Object.entries(value)
    .filter(([key]) => ["bodyId", "bodyName"].includes(key) ||
      !/token|credential|authorization|password|secret|cookie|body|headers/i.test(key))
    .map(([key, v]) => [key, redact(v, token)]));
  return value;
}
function pick(value, keys) {
  return Object.fromEntries(keys.filter(key => value && Object.hasOwn(value, key) &&
    (value[key] === null || ["string", "number", "boolean"].includes(typeof value[key])))
    .map(key => [key, value[key]]));
}
function recentEvents(observation, legacy = false) {
  const events = Array.isArray(observation.events) ? observation.events.slice(-16) : [];
  return events.filter(event => legacy || !Play.isStrikeExecutionReceipt(event?.type))
    .map(event => pick(event, ["turn", "time", "type", "text"]));
}
function snapshot(observation, player) {
  if (observation == null) return null;
  identity(observation, player);
  // Do not persist arbitrary API bodies, rules, archives or nested credential fields.
  return redact({
    ...pick(observation, ["matchId", "side", "phase", "time", "turn", "winner", "submitted", "timeLimit", "timeRemaining"]),
    score: pick(observation.objectives?.score, ["a", "b"]),
    outcome: { ...pick(observation.outcome, ["winner", "reason", "message", "time", "concededBy", "ranking"]),
      ...(Play.outcomeSummary(observation) ? { summary: Play.outcomeSummary(observation) } : {}),
      ...(observation.phase === "complete" && observation.outcome?.materielDestroyed ? {
        score: pick(observation.outcome.score, ["a", "b"]),
        materielDestroyed: pick(observation.outcome.materielDestroyed, ["a", "b"]),
      } : {}),
      ...(observation.phase === "complete" && observation.outcome?.materialScore ?
        { materialScore: pick(observation.outcome.materialScore, ["a", "b"]) } : {}) },
    own: Array.isArray(observation.own) ? observation.own.map(ship => ({
      ...pick(ship, ["id", "name", "alive", "layer", "carryingRelic", "captureProgress"]),
      extraction: pick(ship.extraction, ["status", "reason", "action"]),
    })) : [],
    events: recentEvents(observation),
  }, player.token);
}
function reflectionRequest(closeout, instructions = debriefBrief) {
  const request = {
    protocol, matchId: closeout.matchId, side: closeout.side, closeoutHash: hash(closeout),
    instructions,
    ...(closeout.stopContext ? { context: closeout.stopContext } : {}),
    ...(closeout.debriefBriefing ? { debriefBriefing: closeout.debriefBriefing } : {}),
    evidence: closeout,
    schema: {
      protocol, matchId: closeout.matchId, side: closeout.side, closeoutHash: hash(closeout),
      author: "same-player-context",
      strategicIntent: "Nonempty text: what were you trying to achieve and why?",
      beliefs: [{ claim: "What did you believe then, and why?", confidence: "low|medium|high|unknown",
        evidence: "Own evidence or unknown; not hidden truth." }],
      wentRight: [{ claim: "Which decision helped and why (or not experienced)?",
        confidence: "low|medium|high|unknown", evidence: "Own turn/action/observation or unknown" }],
      wentWrong: [{ claim: "Which decision failed and why (or not experienced)?",
        confidence: "low|medium|high|unknown", evidence: "Own turn/action/observation or unknown" }],
      likedMechanics: [{ claim: "What felt good and why (or not experienced)?",
        confidence: "low|medium|high|unknown", evidence: "Own experience or unknown" }],
      painPoints: [{ claim: "What blocked/confused you and why (or not experienced)?",
        confidence: "low|medium|high|unknown", evidence: "Exact turn/action/error code when available" }],
      balanceHypotheses: [{ claim: "Balance hypothesis versus player error, and WHY",
        attribution: "balance|player_error|mixed|unknown", confidence: "low|medium|high|unknown",
        evidence: "Own evidence; never assert inferred enemy behavior as truth" }],
      improvements: [
        { priority: 1, change: "Highest priority improvement", why: "Causal explanation", evidence: "Own evidence or unknown" },
        { priority: 2, change: "Second priority improvement", why: "Causal explanation", evidence: "Own evidence or unknown" },
        { priority: 3, change: "Third priority improvement", why: "Causal explanation", evidence: "Own evidence or unknown" },
      ],
      doDifferently: "What would you do differently with ONLY information you had then, and why?",
      ...(closeout.campaign === true ? { notebook: "Required nonempty text, at most 8000 characters: write a complete revised notebook replacing the previous one. " +
        "Give concise, actionable lessons for your future self in later games on any side, role or scenario. " +
        "Attribute each lesson to its source game id. Distinguish replay-verifiable facts (things you directly observed or were told by the game) " +
        "from interpretations/hypotheses. Retain confidence, applicability and counterexamples; drop lessons proven wrong. " +
        "Do not record lessons caused by bugs as enduring mechanics. Never include credentials." } : {}),
    },
  };
  request.inputSchema = require("./agent-reflection-schema.cjs").inputSchema(request.schema);
  return request;
}
function validateReflection(value, pending, player) {
  const missing = Object.keys(pending.request.schema).filter(key => !object(value) || !Object.hasOwn(value, key));
  if (missing.length) throw Object.assign(fail(`Missing reflection fields: ${missing.join(", ")}.`),
    { fields: { missing }, issues: missing.map(key => ({ code: "MISSING_FIELD", path: `reflection.${key}` })),
      correctiveCall: { tool: "debrief_request", arguments: {} } });
  identity(value, player);
  if (value.protocol !== protocol || value.closeoutHash !== pending.request.closeoutHash ||
      value.author !== "same-player-context") throw fail("Reflection must match the saved protocol/closeoutHash and attest same-player-context.");
  for (const key of ["strategicIntent", "doDifferently"]) text(value[key], key);
  if (Object.hasOwn(pending.request.schema, "notebook")) {
    text(value.notebook, "notebook");
    if (value.notebook.length > 8000) throw notebookLengthError(value.notebook.length);
  }
  for (const key of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"]) {
    if (!Array.isArray(value[key]) || !value[key].length) throw fail(`${key} requires at least one entry; use unknown/not experienced.`);
    for (const entry of value[key]) {
      if (!object(entry)) throw fail(`${key} requires structured entries.`);
      text(entry.claim, `${key}.claim`); text(entry.evidence, `${key}.evidence`);
      if (!["low", "medium", "high", "unknown"].includes(entry.confidence)) throw fail(`${key}.confidence must be low|medium|high|unknown.`);
      if (key === "balanceHypotheses" && !["balance", "player_error", "mixed", "unknown"].includes(entry.attribution))
        throw fail("balanceHypotheses.attribution must be balance|player_error|mixed|unknown.");
    }
  }
  if (!Array.isArray(value.improvements) || value.improvements.length !== 3) throw fail("Exactly three prioritized improvements are required.");
  value.improvements.forEach((entry, index) => {
    if (!object(entry) || entry.priority !== index + 1) throw fail("Improvements must have priorities 1, 2, 3 in order.");
    for (const key of ["change", "why", "evidence"]) text(entry[key], `improvements.${key}`);
  });
  // Persist only schema fields; extra response-body/credential fields are discarded.
  const clean = redact(Object.fromEntries(Object.keys(pending.request.schema).map(key => [key, value[key]])), player.token);
  if (Object.hasOwn(pending.request.schema, "notebook") && clean.notebook.length > 8000)
    throw notebookLengthError(clean.notebook.length, " after credential redaction");
  return clean;
}
function notebookLengthError(actual, suffix = "") {
  const message = `notebook has ${actual} characters${suffix}; limit is 8000.`;
  const recovery = 'Trim reflection.notebook to at most 8000 characters, then submit_debrief({"reflection":{...all required fields...}}).';
  return Object.assign(fail(message), { recovery, issues: [{
    code: "DEBRIEF_TEXT_LIMIT", path: "reflection.notebook", actual, max: 8000, unit: "characters", message, recovery,
  }] });
}
async function publish(filename, value) {
  const staging = filename + "." + crypto.randomUUID() + ".writing";
  try {
    await fs.writeFile(staging, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    // Same-directory link atomically publishes a complete file without replacing any existing path.
    try { await fs.link(staging, filename); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      const info = await fs.lstat(filename);
      if (!info.isFile() || (info.mode & 0o777) !== 0o600 || hash(await readJSON(filename)) !== hash(value))
        throw fail("Refusing to overwrite an unrelated, changed or unsafe artifact.");
    }
  } finally { await fs.rm(staging, { force: true }); }
}
async function loadPending(out, player) {
  const info = await fs.lstat(out);
  if (!info.isFile() || (info.mode & 0o777) !== 0o600) throw fail("Debrief artifact must be a private regular file (mode 600).");
  const pending = await readJSON(out);
  identity(pending, player);
  // The previous canonical brief remains valid in immutable protocol-1 records.
  const instructions = pending.request?.instructions;
  const knownInstructions = instructions === debriefBrief || typeof instructions === "string" && [
    "ed94c759fb76f45c68d00dfca993404a5dc6e82d763e33295f5eee3631ee5276",
    "c5717512f1550a84682b0edd291b7809bc2eaf648b5bd477329489c39f586d04",
  ].includes(hash(instructions));
  const expectedRequest = reflectionRequest(pending.closeout, instructions);
  if (!Object.hasOwn(pending.request || {}, "inputSchema")) delete expectedRequest.inputSchema;
  if (pending.protocol !== protocol || pending.debriefStatus !== "pending" ||
      hash(pending.closeout) !== pending.request?.closeoutHash ||
      !knownInstructions || hash(expectedRequest) !== hash(pending.request))
    throw fail("Invalid or changed closeout proof/request.");
  return pending;
}
function submissionState(state = {}, observation = null) {
  const pending = state.pending, receipt = state.lastReceipt;
  const source = pending ? { action: pending.action, turn: pending.body?.turn, status: "unknown" } :
    state.lastSubmission?.status === "not-accepted" ? state.lastSubmission :
      receipt ? { ...receipt, status: "accepted" } : { status: "unknown" };
  const result = pick(source, ["action", "turn", "status"]);
  result.execution = source.status !== "accepted" ? "unknown" :
    observation?.phase === "complete" || source.turn != null && observation?.turn > source.turn ? "completed" :
      observation && (source.action === "deploy" ? observation.phase === "deployment" : observation.turn === source.turn) &&
        (observation.submitted || observation.resolving) ? "pending/draining" : "unknown";
  return result;
}
function stopContext(terminalReason, lastObservation, lastSubmission, operatorStop, strikeReceiptHistory) {
  const reason = operatorStop ?
    `Gameplay stopped by the experiment operator${operatorStop === "first-planning-seal" ? " after the first planning seal" : ""}.` :
    terminalReason === "experiment_budget" ?
    "Experiment/operator wall-clock budget expired; this is not a game simulated-time-limit result." :
    terminalReason === "time_limit" ? "Game simulated time limit reached." :
    terminalReason === "complete" ? `Game completed${typeof lastObservation?.outcome?.reason === "string" ? `: ${lastObservation.outcome.reason.slice(0, 80)}` : ""}.` :
    `Gameplay stopped: ${terminalReason}.`;
  const submission = lastSubmission && ["accepted", "not-accepted", "unknown"].includes(lastSubmission.status) ?
    { status: lastSubmission.status,
      ...(["deploy", "orders", "concede"].includes(lastSubmission.action) ? { action: lastSubmission.action } : {}),
      ...(Number.isSafeInteger(lastSubmission.turn) && lastSubmission.turn >= 0 ? { turn: lastSubmission.turn } : {}),
      execution: ["completed", "pending/draining"].includes(lastSubmission.execution) ? lastSubmission.execution : "unknown" } :
    { status: "unknown", execution: "unknown" };
  const outcome = Play.outcomeSummary(lastObservation);
  return { reason, ...(outcome ? { outcome } : {}), lastSubmission: submission,
    ...(lastObservation ? { strikeExecution: lastObservation.saved === false ?
      { status: "unavailable", rows: [], omittedHulls: 0, fuseEvidence: "unavailable",
        meaning: "Last own observation was not durably saved; its window's strike receipts are not included." } :
      Play.ownStrikeExecution(lastObservation) } : {}),
    ...(strikeReceiptHistory !== undefined ? { strikeReceiptHistory: {
      windowLimit: strikeReceiptHistory?.windowLimit ?? strikeHistoryLimit, windows: strikeReceiptHistory?.windows ?? [],
      omittedWindows: strikeReceiptHistory?.omittedWindows ?? 0,
      meaning: "Selected durably saved windows from this commander's own delivered observations, not a complete log. " +
        "Each shows at most one receipt per kind at its original epoch, without arming details. Omission counts cover only observed records. " +
        "Missing records do not establish absence. " +
        "A blast confirms own detonation only, not its trigger, target or damage. The final-window strikeExecution may overlap; do not add the counts.",
    } } : {}),
    message: `Last submission: ${submission.status}; execution: ${submission.execution}. Based only on retained own records; no post-stop observation or resend.` };
}
async function prepare({ playerFile, out = playerFile + ".debrief.json", terminalReason, lastObservation = null, errorCode = null, defectReport = null,
  lastSubmission = null, campaign = false, debriefBriefing = "", operatorStop = null, strikeReceiptHistory }) {
  if (!devFlags.experiment) return { debriefStatus: "disabled" };
  const player = await credential(playerFile);
  if (typeof campaign !== "boolean") throw fail("campaign must be boolean.");
  if (typeof debriefBriefing !== "string" || debriefBriefing.length > 4000)
    throw fail("debriefBriefing must be a string of at most 4000 characters.");
  debriefBriefing = redact(debriefBriefing, player.token);
  if (debriefBriefing.length > 4000) throw fail("debriefBriefing must remain at most 4000 characters after credential redaction.");
  if (operatorStop !== null && (terminalReason !== "decision_limit" || !["operator", "first-planning-seal"].includes(operatorStop)))
    throw fail("operatorStop must identify an operator or first-planning-seal stop using the decision_limit closeout enum.");
  if (!terminalReasons.includes(terminalReason)) throw fail(`terminalReason must be ${terminalReasons.join("|")}.`);
  if (terminalReason === "complete" && lastObservation?.phase !== "complete") throw fail("complete requires your own completed observation.");
  if (defectReport !== null && terminalReason !== "defect_reported") throw fail("Only defect_reported may include your own defect report.");
  if (strikeReceiptHistory != null) identity(strikeReceiptHistory, player);
  const closeout = { protocol, matchId: player.matchId, side: player.side, terminalReason,
    ...(campaign ? { campaign: true } : {}),
    ...(operatorStop ? { operatorStop } : {}),
    ...(debriefBriefing ? { debriefBriefing } : {}),
    errorCode: typeof errorCode === "string" && /^[A-Z_]{1,64}$/.test(errorCode) ? errorCode : null,
    lastKnown: snapshot(lastObservation, player),
    stopContext: redact(stopContext(terminalReason, lastObservation, lastSubmission, operatorStop, strikeReceiptHistory), player.token),
    ...(defectReport === null ? {} : { defectReport: Defect.clean(defectReport, player.token) }) };
  let existing;
  try { existing = await loadPending(out, player); }
  catch (error) { if (error.code !== "ENOENT") throw fail("Refusing to overwrite an unrelated, changed or unsafe artifact."); }
  if (existing) {
    const priorContext = existing.closeout.stopContext || {};
    if (!Object.hasOwn(priorContext, "strikeReceiptHistory")) {
      delete closeout.stopContext.strikeReceiptHistory;
      if (lastObservation?.saved === false && Object.hasOwn(priorContext, "strikeExecution") &&
          priorContext.strikeExecution?.meaning !== closeout.stopContext.strikeExecution.meaning)
        closeout.stopContext.strikeExecution = redact(Play.ownStrikeExecution(lastObservation), player.token);
    }
    // Older immutable requests used the generic event ring rather than accepted strike receipts.
    if (!Object.hasOwn(priorContext, "strikeExecution")) {
      delete closeout.stopContext.strikeExecution;
      if (closeout.lastKnown) closeout.lastKnown.events = redact(recentEvents(lastObservation, true), player.token);
    }
    if (existing.closeout.lastKnown?.outcome && !Object.hasOwn(existing.closeout.lastKnown.outcome, "summary"))
      delete closeout.lastKnown?.outcome.summary;
    if (!existing.closeout.stopContext) delete closeout.stopContext;
    else if (!existing.closeout.stopContext.outcome) delete closeout.stopContext.outcome;
    else if (closeout.stopContext.outcome && !Object.hasOwn(existing.closeout.stopContext.outcome, "ownLosses")) {
      const { ownLosses, opposingLosses, opposingMaterielDestroyedBy, ...legacy } = closeout.stopContext.outcome;
      legacy.message = redact(`${legacy.result === "won" ? "You won" : legacy.result === "lost" ? "You lost" :
        legacy.result === "draw" ? "Draw" : "Outcome unavailable"}.${lastObservation.outcome.message ? ` ${lastObservation.outcome.message}` : ""}`, player.token);
      closeout.stopContext.outcome = legacy;
    }
    if (hash(existing.closeout) !== hash(closeout)) throw fail("Refusing to overwrite an unrelated or changed closeout.");
    return status({ playerFile, out });
  }
  const pending = { protocol, matchId: player.matchId, side: player.side, gameplayStopped: true,
    debriefStatus: "pending", closeout, request: reflectionRequest(closeout) };
  await publish(out, pending);
  return status({ playerFile, out });
}
async function status({ playerFile, out = playerFile + ".debrief.json" }) {
  if (!devFlags.experiment) return { debriefStatus: "disabled" };
  const player = await credential(playerFile), pending = await loadPending(out, player);
  try {
    const filename = out + ".complete.json", info = await fs.lstat(filename);
    if (!info.isFile() || (info.mode & 0o777) !== 0o600) throw fail("Completion must be a private regular file.");
    const complete = await readJSON(filename);
    identity(complete, player);
    const reflection = validateReflection(complete.reflection, pending, player);
    if (complete.protocol !== protocol || complete.debriefStatus !== "complete" ||
        complete.pendingHash !== hash(pending) || complete.reflectionHash !== hash(reflection))
      throw fail("Invalid or changed completion proof.");
    return { ...pending, debriefStatus: "complete", reflection, pendingHash: complete.pendingHash,
      reflectionHash: complete.reflectionHash };
  } catch (error) {
    if (error.code === "ENOENT") return pending;
    throw error;
  }
}
async function submit({ playerFile, out = playerFile + ".debrief.json", reflection }) {
  if (!devFlags.experiment) return { debriefStatus: "disabled" };
  const player = await credential(playerFile), pending = await loadPending(out, player);
  let clean;
  try { clean = validateReflection(reflection, pending, player); }
  catch (error) { throw Object.assign(error, { correctable: true }); }
  const complete = { protocol, matchId: player.matchId, side: player.side, debriefStatus: "complete",
    pendingHash: hash(pending), reflectionHash: hash(clean), reflection: clean };
  await publish(out + ".complete.json", complete);
  return status({ playerFile, out });
}
async function debriefCLI(flags) {
  setDevFlags({ experiment: true });
  if (!flags.player) throw fail("debrief requires --player.");
  if (flags.deadline || flags.url || flags.wait || flags.brief || flags.timing)
    throw fail("Debrief is offline; gameplay/network flags do not apply.");
  const options = { playerFile: flags.player, ...(flags.out ? { out: flags.out } : {}) };
  const action = flags.action || "status";
  if (action === "status") {
    if (flags.input) throw fail("status does not consume --input.");
    return status(options);
  }
  if (!["prepare", "submit"].includes(action) || !flags.input) throw fail("Use --action prepare|submit with --input JSON.");
  let input;
  if (flags.input === "-") {
    let content = ""; for await (const chunk of process.stdin) content += chunk;
    try { input = JSON.parse(content); } catch { throw fail("Invalid or partial JSON input."); }
  } else input = await readJSON(flags.input);
  if (action === "submit") return submit({ ...options, reflection: input });
  if (!object(input)) throw fail("prepare requires a closeout object.");
  return prepare({ ...options, terminalReason: input.terminalReason,
    lastObservation: input.lastObservation, errorCode: input.errorCode, defectReport: input.defectReport ?? null,
    lastSubmission: input.lastSubmission, campaign: input.campaign ?? false });
}

async function runPlayer({ playerFile, out = playerFile + ".debrief.json", playDeadline,
  debriefDeadline, reasoningEffort, play, reflect, runtime = {} }) {
  commanderReasoningEffort(reasoningEffort);
  setDevFlags({ experiment: true });
  const cli = systemAiCli, now = runtime.now || Date.now;
  const playEnd = parseDeadline(playDeadline), debriefEnd = parseDeadline(debriefDeadline);
  if (playEnd === null || debriefEnd === null || debriefEnd <= playEnd)
    throw fail("Explicit gameplay and later finite debrief deadlines are required.");
  const player = await credential(playerFile);
  let pending;
  try { pending = await status({ playerFile, out }); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (pending) return finishReflection({ pending, playerFile, out, reflect, debriefDeadline, debriefEnd, now, reasoningEffort });
  let stopped = false, lastObservation = null, lastSubmission = null, terminalReason = "error", errorCode = null;
  const timing = runtime.timing || (record => console.error(JSON.stringify(record)));
  const io = async (command, args = []) => {
    if (stopped) throw fail("Gameplay stopped; no further game I/O is permitted.");
    if (!["observe", "deploy", "orders", "concede", "validate", "preview"].includes(command) ||
        args.some(arg => ["--player", "--deadline", "--url", "--out", "--action"].includes(arg)))
      throw fail("Use the runner's player credential and request settings.");
    let delivered;
    if (["deploy", "orders", "concede"].includes(command)) lastSubmission = { action: command, status: "unknown" };
    await cli([command, "--player", playerFile, "--deadline", playDeadline, ...args], {
      ...runtime, timing: ({ deadlineRemainingMs, ...record }) => timing(record),
      output: runtime.output || (() => {}), onResult: (result, meta) => {
        if (!meta.ok) throw Object.assign(new Error("Game API error; closeout required."), { code: "GAME_API_ERROR" });
        delivered = result;
        if (["observe", "deploy", "orders", "concede"].includes(command)) {
          identity(result, player);
          lastObservation = result;
          if (["deploy", "orders", "concede"].includes(command)) lastSubmission = { action: command, status: "accepted",
            execution: result.phase === "complete" ? "completed" : result.submitted || result.resolving ? "pending/draining" : "unknown" };
          if (result.phase === "complete") stopped = true;
        }
      },
    }).catch(error => {
      if (error.code !== "DEADLINE_EXCEEDED") throw error;
      throw Object.assign(new Error("Gameplay stopped; no further game I/O is permitted."), { code: error.code });
    });
    return delivered;
  };
  try {
    const reason = await play({ io, playerBrief, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) });
    terminalReason = lastObservation?.phase === "complete" ? "complete" :
      now() >= playEnd ? "experiment_budget" : reason;
    if (!terminalReasons.includes(terminalReason) || terminalReason === "complete") {
      if (lastObservation?.phase !== "complete") terminalReason = "error";
    }
  } catch (error) {
    terminalReason = lastObservation?.phase === "complete" ? "complete" :
      error?.code === "DEADLINE_EXCEEDED" || now() >= playEnd ? "experiment_budget" : "error";
    errorCode = error?.code || "PLAYER_ERROR";
  } finally { stopped = true; }
  pending = await prepare({ playerFile, out, terminalReason, lastObservation, errorCode, lastSubmission });
  return finishReflection({ pending, playerFile, out, reflect, debriefDeadline, debriefEnd, now, reasoningEffort });
}
async function finishReflection({ pending, playerFile, out, reflect, debriefDeadline, debriefEnd, now, reasoningEffort }) {
  if (pending.debriefStatus === "complete" || !reflect || now() >= debriefEnd) return pending;
  const controller = new AbortController();
  let timer;
  try {
    const reflection = await Promise.race([
      Promise.resolve().then(() => reflect(presentRequest(pending.request), { signal: controller.signal, debriefDeadline,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }) })),
      new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(fail("Debrief deadline exceeded; reflection remains pending.")); },
          Math.min(debriefEnd - now(), 2147483647));
      }),
    ]);
    if (now() >= debriefEnd) return pending;
    return await submit({ playerFile, out, reflection });
  } catch (error) {
    // Never manufacture feedback or copy exception bodies/credentials into durable evidence.
    return { ...pending, closeoutDiagnostic: error?.code === "DEBRIEF_INVALID" ? error.message :
      "Reflection missing, failed or timed out; retry offline in the SAME player context." };
  } finally { clearTimeout(timer); controller.abort(); }
}
module.exports = { protocol, strikeHistoryLimit, commanderProcess, commanderReasoningEffort, playerBrief, playerBriefSections,
  playerBriefForPhase, startupStrategyGuide, debriefBrief, presentRequest, prepare, submit, status, debriefCLI, runPlayer, submissionState };
