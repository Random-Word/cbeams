"use strict";
const { devFlags, setDevFlags } = require("./dev-flags.cjs");
const { SKIRMISH_V1, secureSkirmish } = require("./ordinary-rules.js");
const combatSkirmish = id => id === SKIRMISH_V1 || secureSkirmish(id);
const path = require("node:path"), crypto = require("node:crypto"), fs = require("node:fs/promises");
const { promisify } = require("node:util"), exec = promisify(require("node:child_process").execFile);
const { setTimeout: sleep } = require("node:timers/promises");
const Store = require("./durable-store.cjs");
const { privateDirectory, lock, syncDirectory } = Store;
const storage = fn => async (...args) => {
  try { return await fn(...args); }
  catch (error) { throw Object.assign(error, { hostFailure: true }); }
};
const atomicJSON = storage(Store.atomicJSON), readJSON = storage(Store.readJSON);
const { copilotACP } = require("./officer-acp.cjs");
const { forRegistry } = require("./tool-recovery.cjs");
const { copilotSDK } = require("./officer-sdk.cjs");
const { parseDeadline } = require("./system-ai.cjs");
const debrief = require("./system-player-run.cjs");
const Defect = require("./game-defect.cjs");
async function playerEnvironment({ signal, env = process.env } = {}) {
  const token = env.COPILOT_GITHUB_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN ||
    (await exec("gh", ["auth", "token", "--hostname", "github.com"], { env, signal, timeout: 10000 })).stdout.trim();
  if (!token) throw fail("PLAYER_CONFIGURATION", "Configure Copilot authentication on the server.");
  return { COPILOT_GITHUB_TOKEN: token };
}
const PlanningClock = require("./planning-clock.cjs");
const COMMANDER_TOOL_CALLS = null;
const incrementBoundary = cadence => cadence === "fixed-planning" ? "each 600 s sync boundary" : "each planning boundary";
function planningTiming({ clock, observedAt, now = Date.now, playDeadline = null, clockGraceMs = 0,
  phase, decisionCadence = "fixed-planning" }) {
  const valid = !!clock && typeof clock === "object" && Number.isFinite(clock.remainingSeconds);
  const running = valid && clock.state === "running";
  const bankAt = running ? observedAt + clock.remainingSeconds * 1000 : null;
  // Host timeouts can end an invocation but do not change the player's bank or its warnings.
  const limitAt = Math.min(running ? bankAt + clockGraceMs : Infinity, Number.isFinite(playDeadline) ? playDeadline : Infinity);
  const bank = () => running ? Math.max(0, Math.floor((bankAt - now()) / 1000)) : valid ? clock.remainingSeconds : null;
  const lowSeconds = valid && Number.isFinite(clock.lowBankSeconds) ? clock.lowBankSeconds : valid ? PlanningClock.lowBankSeconds(clock) : 600;
  const isLow = (left = bank()) => running && left <= lowSeconds;
  const f = PlanningClock.format, increment = valid ? `+${f(clock.incrementSeconds)} at ${incrementBoundary(decisionCadence)}` : "";
  const zero = "At 0 the server seals continue-standing-orders for every hull and discards unsealed drafts; it is not a loss, and the bank stays at 0 until the next increment.";
  const text = () => {
    if (!valid) return "Untimed match: no planning clock.";
    if (phase === "deployment" || clock.state === "deployment-untimed")
      return `Deployment is untimed. Planning clock: ${f(clock.remainingSeconds)} bank, ${increment}; it runs only while a planning decision is unsealed.`;
    const left = bank(), trend = PlanningClock.formatSigned(left - clock.initialSeconds);
    const lastTurn = clock.lastTurnSpentSeconds == null ? "" : `last turn used ${f(clock.lastTurnSpentSeconds)}; `;
    return `Planning clock: ${f(left)} in your bank (${trend} vs start; ${lastTurn}${increment}).${isLow(left) ? " " + zero : ""}`;
  };
  const fields = () => {
    if (!valid) return { planningClock: null };
    const left = bank();
    return { planningClock: { state: clock.state, bankSecondsRemaining: left, incrementSeconds: clock.incrementSeconds,
      netDeltaSeconds: left - clock.initialSeconds,
      ...(clock.lastTurnSpentSeconds == null ? {} : { lastTurnSpentSeconds: clock.lastTurnSpentSeconds }),
      ...(isLow(left) ? { atZero: zero } : {}) } };
  };
  return { running, limitAt: Number.isFinite(limitAt) ? limitAt : null, zero, bank, isLow, text, fields };
}
function clockBriefing(clock, decisionCadence = "fixed-planning") {
  if (!clock || !Number.isFinite(clock.initialSeconds)) return "";
  const f = PlanningClock.format;
  return `\nPrivate thinking bank of ${f(clock.initialSeconds)}, +${f(clock.incrementSeconds)} at ${incrementBoundary(decisionCadence)}. ` +
    (decisionCadence === "fixed-planning" ? "Mid-window wakes add no increment. " : "") +
    "Spend only during unsealed planning; keep unused time. At 0, drafts expire and orders stand; not a loss.";
}
const Play = require("./play-state.js");
const Commands = require("./play-commands.js");
const Encounter = require("./encounter-planner.js");
const { evidenceEpoch } = require("./contact-targeting.js");
const Game = require("./game-model.js");
const { toolError } = require("./officer-context.cjs");
const { SnapshotHistory } = require("./agent-snapshots.cjs");
const CommanderMap = require("./commander-map.cjs");
const Typed = require("./closed-tool-schema.cjs");
const OrderTools = require("./order-tool-registry.cjs");
const ToolContract = require("./commander-tool-contract.cjs");
const Squadrons = require("./squadron-engine.js").create(require("./captain-doctrine.cjs"));
const gameplayToolNames = Object.freeze(["situation", "inspect", "map", "get_rules", "open_program_editor", "validate_draft", "seal_draft",
  "continue_orders", "ballistic_aim", "coordinate_salvo", "preview_draft", "inspect_preview", "recovery_status", "read_draft", "orders",
  "preview_encounter", "stage_encounter", "configure_squadron", "list_squadron_playbooks", "concede", "report_game_defect"]);
const deploymentToolNames = Object.freeze([...gameplayToolNames.filter(name =>
  !["continue_orders", "ballistic_aim", "coordinate_salvo", "preview_draft", "inspect_preview", "orders", "open_program_editor",
    "preview_encounter", "stage_encounter", "configure_squadron", "list_squadron_playbooks"].includes(name)), "assemble", "deployment_strategy"]);
const gameplayToolNamesFor = phase => phase === "deployment" ? deploymentToolNames : gameplayToolNames;
// Decision work (draft edits, forecasts, validation, commits) is operator liveness evidence in
// planning; situation/inspect/map/rules/recovery reads are observation polls and never count.
const decisionWorkTools = new Set(["assemble", "edit_actions", "edit_program", "validate_draft", "seal_draft", "continue_orders",
  "ballistic_aim", "coordinate_salvo", "preview_draft", "inspect_preview", "preview_pattern", "stage_pattern",
  "preview_encounter", "stage_encounter", "orders", "configure_squadron", "concede", "deployment_strategy"]);
const decisionWork = (name, args) => decisionWorkTools.has(name) && !(name === "deployment_strategy" && args?.stage === "status");
const deploymentStrategyContract = Object.freeze({
  protocol: "deployment-strategy-v2",
  facets: Object.freeze(["objectivesAndDenial", "engagementTactics", "loadoutRationale", "situationalAwareness", "reservePurpose", "captainBriefings", "intelPlan"]),
  guidance: "Record extraction/denial, tactics, fit, awareness, reserves, captain intent and intelPlan (which hulls/sensors, where and when to observe the opponent). Edit or keep the proposal. In fleet_fit, name committed hulls and their roles; give unassigned hulls a purpose and review trigger. Deployment buys hardware, not orders.",
  verification: "Records establish delivered context, player-authored statements and their order, not the quality of thought or that a strategy will succeed.",
});
const hash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (code, message) => Object.assign(new Error(message), { code });
const correctable = (code, message) => Object.assign(fail(code, message), { correctable: true });
const preflight = fn => {
  try { return fn(); }
  catch (error) {
    if (["INVALID_COMMAND", "DEBRIEF_INVALID", "CAPTAIN_PROGRAM", "CAPTAIN_AUTHORITY", "CAPTAIN_DOCTRINE_COMPILE"].includes(error.code))
      error.correctable = true;
    throw error;
  }
};
const {
  commanderDesignations,
  checkStagedTaskGroups,
  object,
  utf8,
  missileStrikeTopic,
  strikeSupportTopic,
  missileDesignationFacet,
  checkedCall,
  draftRouteBlocker,
  defaultRolloutDuration,
  openStrikeDraft,
  unstageStrikeCall,
  strikeHulls,
  missileStrikeRules,
  quickStrikePropulsionRecovery,
  missileStrikeCue,
  missileDesignation,
  quickStrikeBlocker,
  quickOnboardRefresh,
  quickLaterGate,
  quickStrikeNext,
  quickTerminalSubset,
  quickTerrainRetry,
  quickExitRetry,
  quickExitEdit,
  quickStrikeRefresh,
  quickStrikeCoGateWarning,
  quickStrikeLaserReview,
  quickStrikeCheckpoint,
  quickStrikeReadiness,
  fitStrikeHandoff,
  strikePreviewSummary,
} = require("./system-acp-strike.cjs");
const patternActors = draft => draft?.input.command?.patternStrike ? draft.strikeShipIds :
  draft?.input.command?.patternDetach ? draft.sortieShipIds : undefined;
const encounterLocked = (ship, time, draft) => Commands.captainFlightLocked(ship, time) ||
  draft?.input.command?.groups?.some(g => g.shipIds.includes(ship.id) && g.flight?.captainFlightLock !== undefined);
const encounterConflict = (id, draft) => draft?.input.command?.reconfigure?.some(op =>
  [op.shipId, op.targetId, op.childId].includes(id)) || patternActors(draft)?.includes(id) || draft?.strikeSupportShipId === id;

function encounterCue(tools, observation, snapshotId, pendingDraft, initialDecision) {
  if (!tools.preview_encounter || !tools.preview_draft || !tools.stage_encounter ||
      !initialDecision && !observation.contacts?.length) return;
  const draft = pendingDraft?.snapshotId === snapshotId ? pendingDraft : null;
  const fits = id => typeof id === "string" && id.length > 0 && id.length <= 256;
  const owners = new Set(observation.own.map(ship => ship.contactPictureOwnerId ?? ship.id));
  const hulls = observation.own.filter(ship => ship.alive && fits(ship.id) && Encounter.editableHull(ship) &&
    !encounterLocked(ship, observation.time, draft) && !encounterConflict(ship.id, draft));
  if (!hulls.length) return;
  // Give one address in observation order, not a ranked target or a proposed flight.
  for (const track of observation.contacts || []) {
    const ownerId = track.ownerId ?? track.receiverId;
    if (!fits(track.id) || !fits(ownerId) || !owners.has(ownerId) || !Encounter.freshTrack(track, observation.time)) continue;
    const ship = hulls.find(s => (s.layer ?? 0) === (track.layer ?? 0));
    if (!ship || observation.contacts.some(c => c !== track && c.id === track.id && (c.ownerId ?? c.receiverId) === ownerId)) continue;
    const encounter = { exampleIds: { contactId: track.id, ownerId, shipIds: [ship.id] }, ...(draft && { draftId: draft.id }),
      use: "Optional: preview_encounter compares timed group arrivals, drive peaks and final coasts relative to a constant-velocity track. " +
        "preview_draft forecasts your draft. Neither stages orders. stage_encounter stages flights only; validate and seal separately." };
    if (utf8({ encounter }) <= 512) return encounter;
  }
  if (!initialDecision) return;
  const ship = hulls.find(s => s.inventory.some(m => m.type === "drive" && m.hp > 0) &&
    (!s.layer || observation.gateways?.length && !s.cargoCount));
  const after = Math.floor(Math.min(7200, observation.rules?.maxFlightHorizon ?? 7200,
    observation.commandLimits?.maxPreviewHorizon ?? 7200));
  if (!ship || !(after > 20)) return;
  const examples = observation.publicRelicSites?.length ? observation.publicRelicSites.map(site => site.bodyId) :
    (observation.bodies || []).map(body => body.id);
  for (const id of examples) {
    if (!fits(id)) continue;
    const reference = Encounter.bodyReference(observation, id);
    if (!reference) continue;
    const intent = { bodyId: id, after, minCoast: 20, groups: [{
      shipIds: [ship.id], x: Math.ceil(reference.body.radius) + 4000, y: 5000, vx: 0, vy: 0, offsetSeconds: 0, spacingKm: 0,
    }] };
    const encounter = {
      example: checkedCall(tools, "preview_encounter", { snapshotId, ...(draft && { draftId: draft.id }), intent }),
      use: "Optional example: time arrivals at a public body before contact, gateways included. preview_draft checks routes. stage_encounter edits flight only; validate and seal separately.",
    };
    if (utf8({ encounter }) <= 512) return encounter;
  }
}

const patternMetadata = (draft, input, patternInstances, acknowledged = []) => {
  const command = draft?.input.command, next = input.command;
  const { patternProposal, sortieShipIds, strikeCheckpoint, strikeSupportShipId, strikeShipIds, strikeSensorWarnings } = draft || {};
  const participants = [...(patternActors(draft) || []), ...(strikeSupportShipId ? [strikeSupportShipId] : [])];
  const changed = ids => Commands.patternParticipantConflict(command, next, ids, { patternInstances });
  if ((command?.patternStrike || command?.patternDetach) && (!next ||
      command.patternStrike !== next.patternStrike || command.patternDetach !== next.patternDetach ||
      acknowledged.some(id => participants.includes(id)) || changed(participants))) {
    const { patternStrike, patternDetach, ...physical } = next || {};
    return { input: next ? { ...input, command: physical } : input, unstagedPattern: {
      kind: command.patternStrike ? "strike" : "sortie", recovery: "Preview and stage the pattern again if still intended.",
    } };
  }
  return { input, metadata: {
    ...(command?.patternStrike ? { strikeCheckpoint, strikeSupportShipId, strikeShipIds, strikeSensorWarnings } : {}),
    ...(command?.patternDetach ? { sortieShipIds } : {}),
    ...(patternProposal && next && !changed(patternProposal.shipIds || []) ? { patternProposal } : {}),
  } };
};
// valid:false on an edited draft means "not yet validated", not a failed validation.
const validationState = draft => draft.valid ? "passed" : draft.rejected ? "failed: validate_draft lists the blockers" :
  `required: revision ${draft.revision ?? 1} is not validated since its edit (valid:false is not a failure); validate_draft or seal_draft validate:true checks it`;
// Must-see draft state for a compacted draft_edit/set_captain_orders/validate_draft result: verdict,
// blocking codes with hulls/paths/recovery, unaddressed hulls and captain effect lead the first page.
function draftSummary(result, budget = 2800) {
  if (!object(result) || !result.draftId) return {};
  const ids = list => ({ shipIds: [...new Set(list)].sort().slice(0, 12), ...(new Set(list).size > 12 ? { shipCount: new Set(list).size } : {}) });
  const grouped = rows => {
    const groups = new Map();
    for (const row of rows || []) {
      const code = row.code ?? "UNSPECIFIED", key = row.dropsCaptureEligibility ? `${code}:flight-loss` : code;
      const group = groups.get(key) || { code, count: 0, ships: [] };
      group.count += row.count && !row.shipId && !row.shipIds ? row.count : 1;
      group.ships.push(...[row.shipId, ...(row.shipIds || [])].filter(Boolean));
      group.path ??= row.path; group.recovery ??= row.recovery; group.correctiveCall ??= row.correctiveCall;
      if (row.dropsCaptureEligibility) group.message = "Flight replacement stops active capture and contest eligibility. Omit flight to continue.";
      if (["BODY_LAYER", "PREDICTED_GOAL_TIMEOUT"].includes(code))
        for (const field of ["shipId", "legIndex", "condition", "gap"]) group[field] ??= row[field];
      groups.set(key, group);
    }
    return [...groups.values()].map(({ ships, recovery, ...g }) => ({ ...g, ...ids(ships),
      ...(recovery ? { recovery: String(recovery).slice(0, 220) } : {}) }));
  };
  const byCode = severity => (result.byCode || []).filter(r => r.severity === severity);
  const blockers = result.byCode ? grouped(byCode("blocker")) : grouped(result.issues);
  const warnings = (result.byCode ? grouped(byCode("warning")) : grouped(result.warnings))
    .map(({ code, count, shipIds, shipCount, message }) => ({ code, count, shipIds: shipIds.slice(0, 6),
      ...(message ? { message } : {}), ...(shipCount ? { shipCount } : {}) }));
  const information = (result.byCode ? grouped(byCode("information")) : grouped(result.information))
    .map(({ code, count }) => ({ code, count }));
  const unaddressed = (result.coverage?.unaddressed || []).map(row => row.shipId);
  const staged = (result.edits || []).filter(e => e.fields?.length);
  const failedCompile = (result.captainCompilation || []).filter(c => c.status !== "compiled");
  const commitment = result.commitment ? Play.compactCommitment(result.commitment) : null;
  const pendingDesignations = result.designations?.pendingVerification ?
    { designations: { pendingVerification: result.designations.pendingVerification } } : {};
  const strike = result.strikeReview ? { strikeReview: result.strikeReview, next: result.next } : {};
  const unstaged = result.unstagedPattern ? { unstagedPattern: result.unstagedPattern } : {};
  const summary = { draftId: result.draftId, revision: result.revision, snapshotId: result.snapshotId, hash: result.hash,
    ...pendingDesignations, ...unstaged,
    ...(result.firstBlocker ? { firstBlocker: result.firstBlocker } : {}),
    ...(result.recovery ? { recovery: result.recovery } : {}),
    valid: result.valid, ...(typeof result.validation === "string" ? { validation: result.validation } :
      typeof result.valid === "boolean" ? { validation: result.valid ? "passed" : "failed" } : {}),
    ...strike,
    ...(blockers.length ? { blockers } : {}),
    ...(unaddressed.length ? { unaddressed: { count: unaddressed.length, ...ids(unaddressed),
      correctiveCall: { tool: "orders", arguments: { snapshotId: result.snapshotId, draftId: result.draftId, stage: true,
        changes: [{ hulls: unaddressed, actions: [{ action: "continue" }] }] } },
      note: "Every commandable hull needs a patch or continue/hold before seal; hulls with staged patches need no acknowledgement." } } : {}),
    ...(staged.length ? { staged: { hulls: new Set(staged.flatMap(e => e.shipIds)).size,
      fields: [...new Set(staged.flatMap(e => e.fields))].sort() } } : {}),
    ...(result.captainEffect ? { captain: { applied: result.applied?.length ?? result.captainEffect.length + (result.omittedEffects || 0),
      ...(result.ineligible?.length ? { notApplied: grouped(result.ineligible).map(({ code, count, shipIds, shipCount, recovery }) =>
        ({ code, count, shipIds, ...(shipCount ? { shipCount } : {}), recovery })) } : {}) } } : {}),
    ...(failedCompile.length ? { captainCompilation: grouped(failedCompile.map(c => ({ code: c.error?.code || c.status, shipId: c.shipId, recovery: c.recovery }))) } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(result.sealReview || result.review?.sealReview ? {
      sealReview: Play.compactSealReview(result.sealReview || result.review.sealReview) } : {}),
    ...(information.length ? { information } : {}),
    ...(commitment ? { commitment } : {}), next: result.next };
  // Shed the least decision-critical detail first; codes, counts and the verdict always stay.
  const shrink = [() => delete summary.information, () => summary.warnings?.forEach(w => delete w.shipIds),
    () => summary.blockers?.forEach(b => { b.recovery &&= b.recovery.slice(0, 100); }), () => delete summary.unaddressed?.note,
    () => summary.blockers?.forEach(b => delete b.correctiveCall), () => summary.blockers?.forEach(b => { b.shipIds = b.shipIds.slice(0, 4); }),
    () => { if (summary.blockers?.length > 6) summary.blockers = [...summary.blockers.slice(0, 6), { omittedCodes: summary.blockers.length - 6 }]; },
    () => delete summary.unaddressed?.correctiveCall, () => delete summary.captain?.notApplied,
    () => { if (summary.commitment) summary.commitment = {
      status: commitment.status, installed: false, validation: commitment.validation,
      preview: commitment.preview, next: commitment.next, details: commitment.details }; }];
  for (const step of shrink) if (utf8(summary) > budget) step();
  if (utf8(summary) <= budget) return summary;
  return fitStrikeHandoff({ ...Object.fromEntries(["draftId", "revision", "snapshotId", "hash", "valid", "validation"].map(k => [k, summary[k]])),
    ...pendingDesignations, ...strike, ...unstaged,
    ...(summary.firstBlocker ? { firstBlocker: summary.firstBlocker } : {}),
    ...(summary.sealReview ? { sealReview: summary.sealReview } : {}),
    ...(blockers.length ? { blockers: blockers.slice(0, 12).map(({ code, count, path }) => ({ code, count, path })) } : {}),
    ...(warnings.length ? { warnings: warnings.slice(0, 12).map(({ code, count }) => ({ code, count })),
      ...(warnings.length > 12 ? { omittedWarningCodes: warnings.length - 12 } : {}) } : {}),
    ...(unaddressed.length ? { unaddressed: { count: unaddressed.length } } : {}),
    ...(summary.commitment ? { commitment: summary.commitment } : {}), next: summary.next }, budget);
}
function deploymentStrategyReport(record, draft) {
  if (!record) return null;
  const strategy = record.strategy?.intelPlan ? record.strategy : null;
  const chosen = strategy && draft?.strategyId === strategy.id && draft.snapshotId === record.briefing.snapshotId;
  const fit = chosen && draft.valid && record.fleetFit?.draftId === draft.id &&
    record.fleetFit.draftHash === hash(draft.input) && record.fleetFit.strategyId === strategy.id;
  const stage = !strategy ? "strategy" : !chosen ? "fleet" : !draft.valid ? "validate" : !fit ? "fleet_fit" : "seal";
  const next = stage === "strategy" ? { tool: "deployment_strategy", stage, briefingId: record.briefing.id } :
    stage === "fleet" ? { tool: "assemble", snapshotId: record.briefing.snapshotId, action: "use-current" } :
      { tool: stage === "validate" ? "validate_draft" : stage === "fleet_fit" ? "deployment_strategy" : "seal_draft",
        ...(stage === "fleet_fit" ? { stage } : {}), draftId: draft.id, snapshotId: draft.snapshotId };
  return { protocol: record.protocol, briefingId: record.briefing.id, snapshotId: record.briefing.snapshotId,
    stage, requiredFacets: deploymentStrategyContract.facets, strategy: strategy || null, fleetFit: fit ? record.fleetFit : null, next,
    verification: deploymentStrategyContract.verification };
}
function fleetRoles(ids, committed = []) {
  const assigned = new Set(committed);
  return { committed: ids.filter(id => assigned.has(id)), unassigned: ids.filter(id => !assigned.has(id)) };
}
function planningIntent(state) {
  const strategy = state.deploymentStrategy?.strategy, last = state.planNotes?.at(-1);
  if (!strategy && !last) return;
  const excerpt = text => text && [...text].length > 144 ? [...text].slice(0, 141).join("") + "..." : text;
  return { strategyId: strategy?.id, openingObjective: excerpt(strategy?.objectivesAndDenial),
    openingReserve: excerpt(strategy?.reservePurpose),
    ...(last ? { lastNote: { turn: last.turn, text: excerpt(last.text) } } : {}),
    read: { tool: "recovery_status", field: "deploymentPlan" } };
}
const decisionReason = { type: "string", minLength: 1, maxLength: 240 };
const decisionNotesFrom = args => ({
  ...Object.fromEntries(["retainReason", "briefingDeferral"].filter(key => args[key]?.trim()).map(key => [key, args[key].trim()])),
  ...(args.hypothesesStill === true ? { hypothesesStill: true } : {}),
});
const withHypotheses = (command, args) => args.hypotheses === undefined ? command : { ...command, hypotheses: args.hypotheses };
const { description: _briefingDescription, ...briefAllField } = Commands.captainOrderFields.briefing;
const briefingDeferralRule = "Omit briefingDeferral if any surviving hull has a conversation-backed captain, even if already briefed. " +
  "At the first AI seal, use briefAll or individual briefs for any unbriefed conversation-backed captains. Otherwise no new brief is required.";
function modelRollout(observation) {
  const { duration, continueWindows } = Commands.forObservation(observation).command.properties;
  return { duration: { ...duration, description: "Requested simulation window, not a flight-leg duration." +
    (continueWindows ? " The short window requires delivered flyby eligibility." : ""),
  ...(continueWindows ? { enum: [...new Set([duration.minimum, duration.default])] } : {}) }, continueWindows };
}
const commitFields = { briefAll: { ...briefAllField, description: "Fill missing briefs." },
  briefingDeferral: { ...decisionReason, description: "Only if no surviving hull has a conversation-backed captain." },
  retainReason: { type: "string", maxLength: 1000, description: "Private plan note. Latest follows you across turns." },
  hypotheses: { ...Typed.syntaxOnly(Commands.hypotheses), description: "Opponent hypotheses. Omit to keep; [] clears." },
  hypothesesStill: { const: true } };
const reserve = { ...Typed.syntaxOnly(Commands.command.properties.hold),
  description: "Keep orders and clocks. Review after 3600s by default or at untilTurn." };
const ballisticFields = Typed.syntaxOnly(Commands.ballisticAim.properties);
const salvoFields = Typed.syntaxOnly(Commands.coordinateSalvo.properties);
function composeActions(input, batch, context, time, report) {
  for (const step of batch.steps) input = Commands.compose(input, step.reconfigure ?
    { ...step, reconfigure: [...(input.command.reconfigure || []), ...step.reconfigure] } : step, context);
  if (!batch.programs.length) return input;
  const CaptainOrders = require("./captain-orders.js");
  const hulls = Commands.projectTopology(context.own, input.command);
  for (const { ships: [shipId], ...request } of batch.programs) {
    let ship = hulls.find(s => s.id === shipId && s.alive);
    if (!ship) throw correctable("INVALID_COMMAND", "The captain preset needs a surviving own hull after reconfiguration.");
    const group = input.command.groups.find(g => g.shipIds.includes(shipId));
    if (group?.captain || group?.briefing) {
      const { program, directive } = Commands.effectiveCaptainDirective(ship, group, time);
      ship = { ...ship, captain: { ...ship.captain, program, fleetDirective: directive } };
    }
    try {
      const { briefing: _, ...captain } = CaptainOrders.compile(request, ship);
      require("./captain-model.js").validateProgram(captain);
      const extra = CaptainOrders.presetPatch(request.preset, request.params, ship);
      input = Commands.compose(input, { shipId, patch: { ...extra, captain } }, context);
      if (report) {
        const summary = Play.programSummary(captain, { conversation: ship.officerRouting?.available?.conversation === true });
        const split = input.command.reconfigure?.find(op => op.kind === "separate" && op.childId === shipId);
        report.applied.push(shipId);
        report.captainEffect.push({ shipId, tier: summary.tier, compile: summary.compile, effect: summary.policy,
          ...(split ? { installs: `with the staged split of ${split.shipId} at this boundary's sealed epoch` } : {}),
          warnings: require("./captain-model.js").programWarnings(ship, captain, {}, { fleet: hulls }),
          policy: { kind: "officers", id: shipId, facet: "policy" } });
      }
    } catch (error) {
      if (!["CAPTAIN_PROGRAM", "CAPTAIN_AUTHORITY", "CAPTAIN_DOCTRINE_COMPILE"].includes(error.code)) throw error;
      const issues = (error.issues || [{ path: error.field, message: error.message, recovery: error.recovery }])
        .map(issue => ({ code: error.code, shipId, ...issue, path: issue.path || "captain",
          ...(error.missingHardware ? { missingHardware: error.missingHardware } : {}),
          ...(error.compatiblePresets ? { compatiblePresets: error.compatiblePresets } : {}) }));
      if (!report || batch.programs.length === 1 || !error.missingHardware)
        throw Object.assign(correctable("INVALID_COMMAND", `${shipId}: ${error.message}`), { issues });
      report.ineligible.push(...issues);
    }
  }
  if (report?.ineligible.length && !report.applied.length)
    throw Object.assign(correctable("INVALID_COMMAND", "No addressed hull has the hardware required for these presets."), { issues: report.ineligible });
  return input;
}
function errorDetails(error) {
  return { code: error.code || "PLAYER_INTERNAL", message: error.message,
    ...Object.fromEntries(["refusalAttempts", "refusalLimit", "retryExhausted"].filter(k => error[k] !== undefined).map(k => [k, error[k]])),
    ...(error.mustSee ? { mustSee: error.mustSee } : {}),
    ...Object.fromEntries(["serverError", "issues", "fields", "firstBlocker"].filter(k => error[k] !== undefined).map(k => [k, error[k]])),
    ...(error.diagnostic && ["authentication", "configuration", "dns", "timeout", "connectivity", "provider", "unknown", "cancelled"]
      .includes(error.diagnostic.category) ? { diagnostic: { category: error.diagnostic.category,
        ...(error.diagnostic.reason === "sdk-idle-timeout" ? { reason: error.diagnostic.reason } : {}),
        ...(typeof error.diagnostic.rootCode === "string" && /^[A-Z_]{1,40}$/.test(error.diagnostic.rootCode) ?
          { rootCode: error.diagnostic.rootCode } : {}) } } : {}),
    ...(error.httpStatus ? { httpStatus: error.httpStatus } : {}),
    ...(error.readOnly ? { readOnly: true } : {}),
    ...(error.correctable ? { correctable: true } : {}),
    ...(error.hostFailure ? { hostFailure: true } : {}),
    ...(error.acceptance ? { acceptance: error.acceptance } : {}),
    ...(error.transport ? { transport: error.transport } : {}),
    recovery: error.readOnly ? error.recovery ||
      "Retry the same read within the current deadline. Use recovery_status for any separately pending submission." :
      error.code === "PLAYER_ENGINE_FAILED" ?
      "Host/operator recovery is required. Preserve the archive, pending command and accepted receipts; do not resubmit sealed orders." :
      error.code === "PROVIDER_REFUSAL" ? error.recovery : toolError(error, { tools: ["recovery_status"] }).recovery,
    ...(error.code === "PLAYER_ENGINE_FAILED" && error.transitionFailure ? { transitionFailure: error.transitionFailure } : {}),
    ...(Number.isInteger(error.rpcCode) ? { rpcCode: error.rpcCode, rpcMethod: error.rpcMethod } : {}),
    ...Object.fromEntries(["inputBytes", "limitBytes", "previousUsageTokens", "reportedUsageTokens", "usageUpdates"]
      .filter(key => Number.isSafeInteger(error[key])).map(key => [key, error[key]])),
    ...(!error.code ? { name: error.name || "Error", frames: String(error.stack || "").split("\n").slice(1, 7).flatMap(line => {
      const match = line.match(/[/\\]([^/\\()\s]+\.(?:cjs|js)):(\d+):(\d+)/);
      return match ? [{ file: match[1], line: Number(match[2]), column: Number(match[3]) }] : [];
    }) } : {}) };
}
const schema = (properties = {}, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const debriefRecovery = 'In this same original conversation, read debrief_request, then call submit_debrief with reflection as a structured object containing every required field, not a prose string. Correct the named fields; do not retry an unchanged invalid submission.';
function debriefValidationSummary(error) {
  const issues = Array.isArray(error?.issues) ? error.issues : [];
  const omittedIssues = Math.max(0, issues.length - 4) + (Number.isSafeInteger(error?.omittedIssues) ? error.omittedIssues : 0);
  return { code: "DEBRIEF_INVALID", issues: issues.slice(0, 4).map(issue => Object.fromEntries(
    ["path", "expectedType", "actualType"].filter(key => typeof issue[key] === "string")
      .map(key => [key, issue[key].slice(0, key === "path" ? 160 : 16)]))),
    ...(omittedIssues > 0 ? { omittedIssues } : {}) };
}
const inspectSchemas = Object.fromEntries(["deployment", "planning"].map(phase => [
  phase, Typed.wire(Play.commanderInspectSchema(phase)),
]));
function deadlines(playDeadline, debriefDeadline) {
  if (playDeadline === null && debriefDeadline === null) return;
  if (typeof playDeadline !== "string" || debriefDeadline !== null && typeof debriefDeadline !== "string")
    throw fail("PLAYER_CONFIGURATION", "An experiment needs a gameplay ISO deadline and a later debrief ISO deadline or explicit null.");
  const play = parseDeadline(playDeadline);
  if (debriefDeadline !== null && !(parseDeadline(debriefDeadline) > play))
    throw fail("PLAYER_CONFIGURATION", "An experiment debrief deadline must follow its gameplay deadline.");
}
function recovery(error) {
  if (error.code === "PROVIDER_REFUSAL") return error.retryExhausted ? "blocked" : "recovering";
  if (error.code === "PLAYER_PLAY_ENDED") return "ready";
  if (error.code === "PLAYER_PAUSED" || error.code === "PLAYER_BUDGET") return "paused";
  if (["authentication", "configuration"].includes(error.diagnostic?.category) ||
    ["PLAYER_CONFIGURATION", "PLAYER_CONFLICT", "CAPTAIN_CONFIGURATION", "CAPTAIN_INPUT_LIMIT",
    "STORE_PRIVATE", "STORE_LOCKED"].includes(error.code) ||
    [-32600, -32601, -32602].includes(error.rpcCode) ||
    [401, 403, 404].includes(error.httpStatus)) return "blocked";
  if (["PLAYER_TRANSPORT", "PLAYER_HTTP", "PLAYER_INCOMPLETE", "CAPTAIN_TRANSPORT", "CAPTAIN_RESPONSE",
    "CAPTAIN_ABORTED", "CAPTAIN_HTTP"].includes(error.code)) return "recovering";
  return "blocked";
}
function isProviderRefusal(text, toolCalls = 0) {
  if (toolCalls || typeof text !== "string" || text.trim().length > 600) return false;
  const reply = text.trim();
  if (/\b(draft|snapshot|server|validation|connection|seal_draft)\b/i.test(reply)) return false;
  return /^(?:i(?:['’]m| am) sorry[,.:;]?\s*(?:but\s+)?)?i\s+(?:cannot|can['’]t|am unable to|won['’]t)\s+(?:assist\s+(?:with|in)|help\s+(?:with|you|on)|comply\s+with|provide\s+(?:that|this|instructions|assistance)|fulfil(?:l)?\s+(?:that|this))\b/i.test(reply);
}
function parsePlayerURL(value, message) {
  // URL parsing can erase dot segments, whitespace and empty query/fragment delimiters.
  const parts = typeof value === "string" && !/[\s\x00-\x1f\x7f]/.test(value) &&
    /^https?:\/\/[^/@\\?#]+(\/[^\\?#]*)?$/i.exec(value);
  if (!parts) throw fail("PLAYER_CONFIGURATION", message);
  let url;
  try { url = new URL(value); }
  catch { throw fail("PLAYER_CONFIGURATION", message); }
  if ((parts[1] ?? "/") !== url.pathname) throw fail("PLAYER_CONFIGURATION", message);
  return url;
}
function validatePlayer(player, allowRemoteOrigin = null) {
  const message = allowRemoteOrigin ? "Use a private credential for the pinned HTTPS game server." :
    "Use a private credential for a local game server.";
  const origin = parsePlayerURL(player?.url, message);
  const allowedOrigin = allowRemoteOrigin ? origin.protocol === "https:" && origin.origin === allowRemoteOrigin :
    origin.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname);
  if (!/^[a-f0-9-]{36}$/.test(player.matchId) || !["a", "b"].includes(player.side) || typeof player.token !== "string" || !player.token ||
      !allowedOrigin || !/^\/(?:[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/?)?$/.test(origin.pathname) ||
      player.patternReadCapability !== undefined && (typeof player.patternReadCapability !== "string" ||
        !/^[A-Za-z0-9_-]{32,128}$/.test(player.patternReadCapability)))
    throw fail("PLAYER_CONFIGURATION", message);
}
// The commander's own confirmed acceptance, including one reconciled after an
// uncertain transport reply. It never suggests resending.
function acceptedReceipt(receipt) {
  if (!receipt || !["orders", "deploy", "concede"].includes(receipt.action)) return null;
  const what = receipt.action === "deploy" ? "Your deployment was" : receipt.action === "concede" ? "Your concession was" : `Your turn-${receipt.turn} orders were`;
  const at = Number.isFinite(receipt.boundaryTime) ? ` at boundary t=${Math.round(receipt.boundaryTime)} s` : "";
  return { accepted: true, action: receipt.action, turn: receipt.turn, hash: receipt.hash,
    ...(Number.isFinite(receipt.boundaryTime) ? { boundaryTime: receipt.boundaryTime } : {}),
    ...(receipt.confirmedAt ? { confirmedAt: receipt.confirmedAt } : {}), reconciled: receipt.reconciled === true,
    message: `${what} accepted${at}${receipt.reconciled ? " (own receipt confirmed after an uncertain transport reply)" : ""}. ` +
      (receipt.action === "orders" ? "They are sealed and executed or executing; there is nothing to resend." :
        receipt.action === "deploy" ? "Fleet deployed; there is nothing to resend." : "Gameplay ended; do not resend the concession.") };
}
function commandBrief(observation, receipt = null, context = {}) {
  const view = Play.commander(observation), accepted = acceptedReceipt(receipt);
  const playProcess = debrief.commanderProcess(observation.phase);
  if (observation.phase === "planning") return { ...Play.decisionTurnBrief(view, context),
    playProcess, ...(accepted ? { acceptedReceipt: accepted } : {}) };
  return { ...(playProcess ? { playProcess } : {}), ...(accepted ? { acceptedReceipt: accepted } : {}),
    ...Play.situation(view, context), orderStatus: Play.orderStatus(view, observation.ownPending || {}),
    evidence: { contacts: observation.contacts?.length || 0, qualifiedRelicBodies: observation.relic?.anchored?.fixes || [] } };
}
const strikeHistoryFile = "strike-receipt-history.json", { strikeHistoryLimit } = debrief;
const strikeWindowPriority = window => window.receipts.some(e => e.type === "combat-blast") ? 2 :
  window.receipts.some(e => e.type === "warhead-fuse-miss") ? 1 : 0;
function extendStrikeHistory(history, { matchId, side }, execution) {
  if (history && (history.matchId !== matchId || history.side !== side))
    throw Object.assign(fail("PLAYER_CONFIGURATION", "Strike receipt history belongs to another match or side."), { hostFailure: true });
  const [start, end] = execution.window, [lastStart, lastEnd] = history?.latestWindow || [];
  // Concession can republish the same report with a new boundary revision.
  if (end < lastEnd || end === lastEnd && start <= lastStart) return null;
  const byKind = new Map();
  let projected = 0;
  for (const { shipId, events } of execution.rows) for (const { type, at } of events) {
    projected++;
    if (shipId.length <= 128 && (!byKind.has(type) || at > byKind.get(type).at))
      byKind.set(type, { shipId, type, at });
  }
  const receipts = [...byKind.values()].sort((a, b) => a.at - b.at);
  const windows = [...(history?.windows || []), { window: execution.window, receipts,
    omittedProjectedReceipts: projected - receipts.length, omittedHulls: execution.omittedHulls,
    reportNoticesOmitted: execution.reportNoticesOmitted }];
  let omittedWindows = history?.omittedWindows || 0;
  if (windows.length > strikeHistoryLimit) {
    const leastUseful = windows.reduce((least, window, i) =>
      strikeWindowPriority(window) < strikeWindowPriority(windows[least]) ? i : least, 0);
    windows.splice(leastUseful, 1);
    omittedWindows++;
  }
  return { matchId, side, latestWindow: execution.window, windowLimit: strikeHistoryLimit, windows, omittedWindows };
}
async function prepareCloseout(options) {
  const strikeReceiptHistory = devFlags.experiment ?
    await readJSON(path.join(path.dirname(options.playerFile), strikeHistoryFile), true) : undefined;
  return debrief.prepare({ ...options, strikeReceiptHistory });
}
async function initialize({ dir, playerFile, model, provider = "acp", reasoningEffort, playDeadline = null, debriefDeadline = null,
  briefing = "", debriefBriefing = "", notebook = "", campaign = false, stopDirectory = dir, logDir = null,
  experiment = devFlags.experiment || playDeadline !== null || campaign, allowRemoteOrigin = null }) {
  if (experiment) setDevFlags({ experiment: true });
  if (typeof dir !== "string" || typeof playerFile !== "string" || typeof model !== "string" || !model.trim())
    throw fail("PLAYER_CONFIGURATION", "Choose a private directory, own credential and explicit player model.");
  if (!["acp", "sdk"].includes(provider)) throw fail("PLAYER_CONFIGURATION", "Choose provider sdk or acp explicitly; existing sessions cannot migrate.");
  debrief.commanderReasoningEffort(reasoningEffort, provider);
  if (typeof briefing !== "string" || briefing.length > 4000) throw fail("PLAYER_CONFIGURATION", "Player briefing must be at most 4000 characters.");
  if (typeof debriefBriefing !== "string" || debriefBriefing.length > 4000)
    throw fail("PLAYER_CONFIGURATION", "Debrief briefing must be at most 4000 characters.");
  if (typeof notebook !== "string" || notebook.length > 8000 || typeof campaign !== "boolean")
    throw fail("PLAYER_CONFIGURATION", "Notebook must be text of at most 8000 characters; campaign must be boolean.");
  deadlines(playDeadline, debriefDeadline);
  if (allowRemoteOrigin !== null) {
    const message = "Set allowRemoteOrigin to an HTTPS origin without a mount path, credentials, query or fragment.";
    const origin = parsePlayerURL(allowRemoteOrigin, message);
    if (origin.protocol !== "https:" || origin.pathname !== "/") throw fail("PLAYER_CONFIGURATION", message);
    allowRemoteOrigin = origin.origin;
  }
  const player = await readJSON(playerFile);
  validatePlayer(player, allowRemoteOrigin);
  await privateDirectory(dir);
  const release = await lock(dir);
  try {
    if (await readJSON(path.join(dir, "state.json"), true)) throw fail("PLAYER_CONFIGURATION", "Player already initialized; resume it instead.");
    await atomicJSON(path.join(dir, "player.json"), player);
    await atomicJSON(path.join(dir, "control.json"), { revision: 0, paused: false, playDeadline, debriefDeadline });
    const persona = await fs.readFile(path.join(__dirname, ".github/agents/cbeams-player.md"));
    await fs.writeFile(path.join(dir, "commander-persona.md"), persona, { mode: 0o600 });
    await atomicJSON(path.join(dir, "state.json"), { version: 1, matchId: player.matchId, side: player.side,
      model, provider, ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      briefing, experiment, ...(experiment ? { debriefBriefing, notebook, campaign } : {}),
      ...(allowRemoteOrigin ? { allowRemoteOrigin } : {}),
      stopDirectory: path.resolve(stopDirectory),
      personaFile: "commander-persona.md", personaSha256: crypto.createHash("sha256").update(persona).digest("hex"),
      logDir: logDir ? path.resolve(logDir) : null,
      phase: "ready", failures: 0, nextAttemptAt: 0, pending: null, lastError: null, controlRevision: 0 });
  } finally { await release(); }
}
async function control(dir, update) {
  const release = await lock(path.join(dir, "control-lock"));
  try {
    const state = await readJSON(path.join(dir, "state.json"));
    if (state.experiment === true &&
        (await readJSON(path.join(dir, "continuation.json"), true))?.status === "pending")
      throw fail("PLAYER_CONFIGURATION", "Finish the pending continuation before changing controller controls.");
    const file = path.join(dir, "control.json"), old = await readJSON(file);
    if (Object.keys(update).some(k => !["paused", "playDeadline", "debriefDeadline"].includes(k)) ||
        update.paused !== undefined && typeof update.paused !== "boolean")
      throw fail("PLAYER_CONFIGURATION", "Invalid controller control.");
    const next = { ...old, ...update, revision: old.revision + 1 };
    deadlines(next.playDeadline, next.debriefDeadline);
    if (next.playDeadline !== old.playDeadline || next.debriefDeadline !== old.debriefDeadline)
      next.deadlineHistory = [...(old.deadlineHistory || []), { revision: old.revision,
        playDeadline: old.playDeadline, debriefDeadline: old.debriefDeadline }];
    await atomicJSON(file, next);
  } finally { await release(); }
}
async function status(dir) {
  const state = await readJSON(path.join(dir, "state.json")), settings = await readJSON(path.join(dir, "control.json"));
  const provider = state.provider ?? "acp";
  if (!["acp", "sdk"].includes(provider)) throw fail("PLAYER_CONFIGURATION", "Unsupported persisted player provider.");
  const session = await readJSON(path.join(dir, provider, "session.json"), true);
  const experiment = state.experiment === true;
  const continuation = experiment ? await readJSON(path.join(dir, "continuation.json"), true) : null;
  const reminder = Play.unsealedDecision(Play.commander({ ...state.boundary, matchId: state.matchId, side: state.side }), {
    draft: state.draft, decisionEnded: ["PLAYER_INCOMPLETE", "PROVIDER_REFUSAL"].includes(state.lastError?.code), acceptedTurn: state.lastReceipt?.turn,
    pendingMutation: !!state.pending, savedPreview: state.savedPreview });
  return { ...state, pending: state.pending ? { action: state.pending.action, turn: state.pending.body.turn,
    hash: state.pending.hash } : null, control: settings, provider, sessionId: session?.sessionId ?? null,
    providerRuntime: session?.runtime ?? null, promptContract: session?.contract ?? null,
    providerContext: session?.context ?? null,
    ...(reminder ? { mustSee: reminder } : {}),
    deploymentPlanning: state.boundary?.phase === "deployment" ? deploymentStrategyReport(state.deploymentStrategy, state.draft) : null,
    continuation: continuation ? { id: continuation.request.id, status: continuation.status, at: continuation.at } : null };
}
async function continueExperiment({ dir, id, playDeadline, debriefDeadline, reason, debriefBriefing = "", now = Date.now() }) {
  setDevFlags({ experiment: true });
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
      typeof reason !== "string" || !reason.trim() || reason.length > 1000)
    throw fail("PLAYER_CONFIGURATION", "Continuation needs an explicit stable ID, reason and new absolute gameplay deadline with a debrief deadline or null.");
  deadlines(playDeadline, debriefDeadline);
  if (typeof playDeadline !== "string" || debriefDeadline === undefined)
    throw fail("PLAYER_CONFIGURATION", "Continuation requires a finite new gameplay deadline and an explicit debrief deadline or null.");
  if (typeof debriefBriefing !== "string" || debriefBriefing.length > 4000)
    throw fail("PLAYER_CONFIGURATION", "Debrief briefing must be at most 4000 characters.");
  dir = path.resolve(dir);
  const releases = [], file = name => path.join(dir, name), archive = file(path.join("continuations", id));
  const request = { id, playDeadline, debriefDeadline, reason, debriefBriefing };
  const requestHash = value => hash({ ...value, debriefBriefing: value.debriefBriefing ?? "" });
  const bytesHash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
  const bytes = async name => { await readJSON(name); return fs.readFile(name); };
  const preserve = async (name, content) => {
    try { await fs.writeFile(name, content, { flag: "wx", mode: 0o600 }); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (!(await bytes(name)).equals(content)) throw fail("PLAYER_CONFLICT", "Continuation archive differs; no historical artifact was overwritten.");
    }
  };
  try {
    releases.push(await lock(file("runner-lock")));
    releases.push(await lock(dir));
    releases.push(await lock(file("control-lock")));
    let journal = await readJSON(file("continuation.json"), true);
    if (journal?.status === "pending" && journal.request.id !== id)
      throw fail("PLAYER_CONFLICT", "Finish the existing administrative continuation before starting another.");
    const receipt = await readJSON(path.join(archive, "receipt.json"), true);
    if (receipt) {
      if (requestHash(receipt.request) !== requestHash(request)) throw fail("PLAYER_CONFLICT", "Continuation ID already has different authorization.");
      if (journal?.request.id === id && journal.status === "pending")
        await atomicJSON(file("continuation.json"), { ...journal, status: "complete" });
      return receipt;
    }
    const intent = await readJSON(path.join(archive, "intent.json"), true);
    if ((!journal || journal.status === "complete" && journal.request.id !== id) && intent) {
      if (requestHash(intent.request) !== requestHash(request)) throw fail("PLAYER_CONFLICT", "Replay continuation with the identical authorized request.");
      journal = intent;
      await atomicJSON(file("continuation.json"), journal);
    }
    if (journal?.request.id === id) {
      if (requestHash(journal.request) !== requestHash(request)) throw fail("PLAYER_CONFLICT", "Replay continuation with the identical authorized request.");
    } else {
      if (parseDeadline(playDeadline) <= now) throw fail("PLAYER_CONFIGURATION", "New gameplay deadline must be in the future.");
      const state = await readJSON(file("state.json")), control = await readJSON(file("control.json"));
      if (!control.paused) throw fail("PLAYER_CONFIGURATION", "Pause and stop the controller before explicit continuation.");
      const player = await readJSON(file("player.json"));
      validatePlayer(player, state.allowRemoteOrigin || null);
      if (state.matchId !== player.matchId || state.side !== player.side)
        throw fail("PLAYER_CONFIGURATION", "Player storage identity mismatch.");
      const proof = await debrief.status({ playerFile: file("player.json"), out: file("debrief.json") });
      if (proof.closeout.terminalReason === "defect_reported" || await Defect.stop(state.stopDirectory, player.matchId, state.logDir))
        throw fail("PLAYER_CONFIGURATION", "A defect-stopped match requires a fresh game after repair; preserve both original closeouts.");
      if (proof.debriefStatus !== "complete" || proof.closeout.terminalReason === "complete" || proof.closeout.lastKnown?.phase === "complete")
        throw fail("PLAYER_CONFIGURATION", "Continuation requires a verified completed nonterminal closeout from the original player context.");
      const provider = state.provider ?? "acp";
      if (!["acp", "sdk"].includes(provider)) throw fail("PLAYER_CONFIGURATION", "Unsupported persisted player provider.");
      const session = await readJSON(file(`${provider}/session.json`));
      if (typeof session.sessionId !== "string" || !session.sessionId)
        throw fail("PLAYER_CONFIGURATION", "Continuation requires the original persisted provider session.");
      if (state.sessionId && state.sessionId !== session.sessionId)
        throw fail("PLAYER_CONFIGURATION", "Controller and persisted session identities differ.");
      releases.push(await lock(file(provider)));
      await privateDirectory(file("continuations")); await privateDirectory(archive);
      const artifacts = {};
      for (const name of ["state.json", "control.json", "debrief.json", "debrief.json.complete.json", `${provider}/session.json`]) {
        const content = await bytes(file(name)), target = name.includes("/") ? "session.json" : name;
        await preserve(path.join(archive, target), content);
        artifacts[target] = bytesHash(content);
      }
      const nextControl = { ...control, paused: true, playDeadline, debriefDeadline, revision: control.revision + 1,
        deadlineHistory: [...(control.deadlineHistory || []), { revision: control.revision,
          playDeadline: control.playDeadline, debriefDeadline: control.debriefDeadline }] };
      const nextState = { ...state, debriefBriefing, phase: "ready", failures: 0, nextAttemptAt: 0, lastError: null,
        controlRevision: nextControl.revision, activity: null, updatedAt: now,
        continuations: [...(state.continuations || []), { id, archive: path.relative(dir, archive), priorCloseoutHash: proof.request.closeoutHash }] };
      delete nextState.toolFailure;
      journal = { version: 1, status: "pending", request, at: now, matchId: state.matchId, side: state.side,
        provider, sessionId: session.sessionId, credentialHash: bytesHash(await bytes(file("player.json"))),
        artifacts, nextState, nextControl };
      await preserve(path.join(archive, "intent.json"), Buffer.from(JSON.stringify(journal, null, 2) + "\n"));
      await atomicJSON(file("continuation.json"), journal);
    }
    if (releases.length === 3) releases.push(await lock(file(journal.provider)));
    if (bytesHash(await bytes(file("player.json"))) !== journal.credentialHash ||
        bytesHash(await bytes(file(`${journal.provider}/session.json`))) !== journal.artifacts["session.json"])
      throw fail("PLAYER_CONFLICT", "Original credential or session changed during administrative continuation.");
    for (const [name, digest] of Object.entries(journal.artifacts))
      if (bytesHash(await bytes(path.join(archive, name))) !== digest)
        throw fail("PLAYER_CONFLICT", "Historical continuation artifact changed.");
    const proof = await debrief.status({ playerFile: file("player.json"), out: path.join(archive, "debrief.json") });
    if (proof.debriefStatus !== "complete") throw fail("PLAYER_CONFLICT", "Historical closeout is not complete.");
    for (const [name, next] of [["state.json", journal.nextState], ["control.json", journal.nextControl]]) {
      const content = await bytes(file(name));
      if (bytesHash(content) !== journal.artifacts[name] && hash(JSON.parse(content)) !== hash(next))
        throw fail("PLAYER_CONFLICT", "Controller changed during administrative continuation.");
    }
    for (const name of ["debrief.json.complete.json", "debrief.json"]) {
      const existing = await readJSON(file(name), true);
      if (existing && bytesHash(await bytes(file(name))) !== journal.artifacts[name])
        throw fail("PLAYER_CONFLICT", "Closeout changed during administrative continuation.");
    }
    await atomicJSON(file("control.json"), journal.nextControl);
    await atomicJSON(file("state.json"), journal.nextState);
    for (const name of ["debrief.json.complete.json", "debrief.json"]) await fs.rm(file(name), { force: true });
    const result = { version: 1, request, at: journal.at, matchId: journal.matchId, side: journal.side,
      provider: journal.provider, sessionId: journal.sessionId, artifacts: journal.artifacts,
      priorCloseoutHash: proof.request.closeoutHash, status: "complete", paused: true };
    await preserve(path.join(archive, "receipt.json"), Buffer.from(JSON.stringify(result, null, 2) + "\n"));
    await atomicJSON(file("continuation.json"), { ...journal, status: "complete" });
    return result;
  } finally { for (const release of releases.reverse()) await release(); }
}
// promptTimeoutMs bounds closeout/debrief invocations. Gameplay invocations follow the own planning clock (plus a
// transport grace) or, when untimed, a liveness watchdog that only restarts the invocation; both obey playDeadline.
function playerRuntime(dir, { provider, maxToolCalls = COMMANDER_TOOL_CALLS, request = fetch, now = Date.now, promptTimeoutMs = 300000,
  untimedTimeoutMs = 1800000, clockGraceMs = 30000 } = {}) {
  dir = path.resolve(dir);
  const file = name => path.join(dir, name), stateFile = file("state.json");
  let selectedProvider = provider, providerConfiguration;
  // The unstaged primary, comparison and their support variants can outlive a provider invocation.
  const quickStrikeReviews = new Map();
  async function step({ signal } = {}) {
    const release = await lock(dir);
    let state, settings, player, current, snapshots, scopeId, committed = false, committedSnapshot, aborted, gameplayStopped = false;
    let experiment = false, closing = null;
    let defectReportAdmitted = false;
    let invocationStartedAt, invocationDeadlineAt, invocationTiming = null, invocationToolCalls = 0, currentAt = null,
      deliveredTurnPrompt = null, boundaryReview = null;
    const ordersRepairs = new Map();
    let pruneCaptainCorrection, shadowCaptainCorrection, flightRecipe, previewGeneration = 0, previewPublication = Promise.resolve();
    const previewsInFlight = new Set();
    const publishView = async (view, project, args) => {
      await check();
      const result = await snapshots.publish(Play.semanticSnapshot(view, { scopeId }), async context => {
        await check();
        const command = state.draft?.snapshotId === Play.snapshot(view) ? state.draft.input.command : current?.ownPending;
        return project({ ...context, ...(command ? { command } : {}), draft: state.draft, pruneCaptainCorrection, shadowCaptainCorrection, flightRecipe,
          guidedReadiness: state.guidedReadiness || [],
          guidedManeuvers: state.guidedManeuvers || [],
          decisionEnded: ["PLAYER_INCOMPLETE", "PROVIDER_REFUSAL"].includes(state.lastError?.code), acceptedTurn: state.lastReceipt?.turn,
          pendingMutation: !!state.pending, savedPreview: state.savedPreview });
      }, args);
      const publication = result?.publication;
      const warning = publication?.status === "unavailable" && !["first-publication", "scope-unavailable"].includes(publication.reason) ?
        { reason: publication.reason, snapshotId: publication.snapshotId,
          ...(publication.error ? { error: publication.error } : {}), recovery: publication.recovery } : null;
      if (JSON.stringify(state.snapshotWarning ?? null) !== JSON.stringify(warning)) {
        state.snapshotWarning = warning;
        await save();
      }
      return result;
    };
    const operation = new AbortController();
    const abort = () => { aborted = true; operation.abort(); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const save = () => atomicJSON(stateFile, state);
    const prepareOwnCloseout = (observation, options) => prepareCloseout({ playerFile: file("player.json"), out: file("debrief.json"),
      campaign: state.campaign === true, debriefBriefing: state.debriefBriefing,
      lastObservation: observation, lastSubmission: debrief.submissionState(state, observation), ...options });
    let strikeHistory, strikeHistoryWrites;
    const retainStrikeReceipts = observation => {
      const execution = Play.ownStrikeExecution(observation);
      if (execution.status !== "recorded") return;
      const publish = (strikeHistoryWrites ?? Promise.resolve()).then(async () => {
        if (gameplayStopped) return;
        strikeHistory ??= await readJSON(file(strikeHistoryFile), true);
        const next = extendStrikeHistory(strikeHistory, player, execution);
        if (next) {
          await atomicJSON(file(strikeHistoryFile), next, { compact: true });
          strikeHistory = next;
        }
      });
      strikeHistoryWrites = publish.catch(() => {});
      return publish;
    };
    const activities = new Map(), operations = new Set();
    const measure = (kind, fn, deadlineAt) => {
      const id = Symbol(kind), start = now();
      const refresh = () => { state.activity = [...activities.values()].sort((a, b) => a.startedAt - b.startedAt)[0] || null; };
      const task = (async () => {
        // A clock-derived deadline tells the supervisor this long invocation is expected, not stale.
        activities.set(id, { kind, startedAt: start, ...(Number.isFinite(deadlineAt) ? { deadlineAt } : {}) }); refresh(); await save();
        try { return await fn(); }
        finally {
          if (devFlags.metrics) {
            state.metrics[kind + "Ms"] = (state.metrics[kind + "Ms"] || 0) + Math.max(0, now() - start);
            state.metrics[kind + "Calls"] = (state.metrics[kind + "Calls"] || 0) + 1;
          }
          activities.delete(id); refresh(); state.updatedAt = now(); await save();
        }
      })();
      operations.add(task);
      task.then(() => operations.delete(task), () => operations.delete(task));
      return task;
    };
    const check = async (gameplay = true) => {
      const latest = await readJSON(file("control.json"));
      if (aborted || latest.paused) throw correctable("PLAYER_PAUSED", "Player connection paused; match and sealed orders are unchanged.");
      if (gameplay && (gameplayStopped || await readJSON(file("defect-report.json"), true) ||
          await storage(Defect.stop)(state.stopDirectory, player.matchId, state.logDir)))
        throw correctable("PLAYER_PLAY_ENDED", "Gameplay stopped unfinished; return control for same-session debrief.");
      if (gameplay && latest.playDeadline && now() >= parseDeadline(latest.playDeadline))
        throw correctable("CAPTAIN_ABORTED", "This tool invocation has ended.");
      if (!gameplay && latest.debriefDeadline && now() >= parseDeadline(latest.debriefDeadline))
        throw correctable("PLAYER_BUDGET", "Experiment debrief budget expired; reflection remains pending.");
    };
    const api = async (action = "", body, gameplay = true, signal = operation.signal) => measure("api", async () => {
      await check(gameplay);
      const latest = await readJSON(file("control.json")), deadline = gameplay ? latest.playDeadline : latest.debriefDeadline;
      const timeout = deadline ? Math.max(1, Math.min(30000, parseDeadline(deadline) - now())) : 30000;
      const uxSubmission = combatSkirmish(current?.scenario?.id) && ["orders", "deploy"].includes(action);
      const requestId = uxSubmission ? crypto.randomUUID() : null;
      if (uxSubmission) await require("./combat-ux.cjs").append(dir,
        { type: "submission-attempt", action, requestId, turn: current.turn, time: current.time });
      const readOnly = body === undefined || ["receipt", "inspect", "history", "validate", "preview", "compile", "ballistic", "salvo", "pattern"].includes(action);
      const { response, data: received } = await require("./player-transport.cjs").requestJSON({
        request, timeout, readOnly, action, check: () => check(gameplay),
        url: player.url.replace(/\/$/, "") + "/api/system" +
          (action === "protocol" ? "" : `/matches/${player.matchId}${action ? "/" + action : ""}`), options: {
          method: body === undefined ? "GET" : "POST", redirect: "error",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${player.token}`,
            ...(player.patternReadCapability && (action === "pattern" ||
                ["validate", "deploy"].includes(action) && body?.plan?.ships?.some(s => s?.deployFormed)) ?
              { "X-Cbeams-Pattern-Capability": player.patternReadCapability } : {}) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal,
        } });
      let data = received;
      if (!response.ok && readOnly && /^PATTERN_/.test(data.code || ""))
        throw ToolContract.patternFailure(Object.assign(fail(data.code, data.error), { issues: data.issues,
          httpStatus: response.status, readOnly: true }));
      if (uxSubmission)
        await require("./combat-ux.cjs").append(dir, { type: "submission", action, requestId, turn: current.turn, time: current.time,
          accepted: response.ok, codes: require("./combat-ux.cjs").codes(data),
          shipIds: (body?.command?.groups || []).filter(g => Object.keys(g).some(k => k !== "shipIds"))
            .flatMap(g => g.shipIds) });
      if (data.issues) data = Commands.forecastResult(data, current?.time);
      const concessionProblem = action === "concede" && response.status === 409 ? ({
        TURN_RESOLVING: { message: "Concession was not accepted: execution is resolving.", recovery:
          "Wait for the next accepted boundary, read situation, then reconsider concession with its snapshotId." },
        STALE_CONCESSION: { message: "Concession was not accepted: the addressed boundary is stale.", recovery:
          "Read situation and reconsider before issuing a new concession with its current snapshotId." },
        MATCH_COMPLETE: { message: "The match already ended; its result cannot be changed.", recovery:
          "Read situation, then return control for normal same-session debrief." },
        CONCESSION_UNAVAILABLE: { message: "This source-pinned match predates concession.", recovery:
          "Continue this match normally; do not edit archived sources. New matches support concession." },
      }[data.code] || { message: "Concession was not accepted at this boundary.", recovery:
        "Read situation. Wait if resolving or return for debrief if complete; otherwise reconsider before issuing a new concession." }) : null;
      if (!response.ok) throw Object.assign(fail(response.status >= 500 || response.status === 429 ? "PLAYER_HTTP" :
        response.status === 409 && !["deploy", "orders"].includes(action) ? "INVALID_COMMAND" :
        response.status === 409 ? "PLAYER_CONFLICT" : response.status === 400 || response.status === 422 ? "INVALID_COMMAND" :
          "PLAYER_CONFIGURATION", concessionProblem?.message || data.message || data.error || "Game API rejected the request."),
      { httpStatus: response.status,
        ...(![400, 409, 422, 429].includes(response.status) && response.status < 500 ? { hostFailure: true } : {}),
        ...(readOnly && ([400, 409, 422, 429].includes(response.status) || response.status >= 500) ? { correctable: true } : {}),
        ...(readOnly && (response.status >= 500 || response.status === 429) ? { readOnly: true, retryable: true } : {}),
        serverError: { code: data.code ?? null, message: data.message || data.error || "Game API rejected the request.",
          ...Object.fromEntries(["fields", "issues", "turn", "recovery"].filter(k => data[k] !== undefined).map(k => [k, data[k]])) },
        ...(typeof data.recovery === "string" ? { recovery: data.recovery } : {}),
        ...(response.status === 409 ? { recovery: ["deploy", "orders"].includes(action) ?
          "Do not resend. Reconcile this exact command's receipt before changing orders; return control if reconciliation is unavailable." :
          "Read situation for the current accepted snapshotId and commitment state. Wait while resolving; otherwise revise and validate the draft at that boundary." } : {}),
        ...(concessionProblem ? { recovery: concessionProblem.recovery, issues: [{
          code: ["TURN_RESOLVING", "STALE_CONCESSION", "MATCH_COMPLETE", "CONCESSION_UNAVAILABLE"].includes(data.code) ? data.code : "CONCESSION_REJECTED",
          path: "concede", ...concessionProblem }] } : {}),
        ...(["INVALID_COMMAND", "PREVIEW_UNAVAILABLE"].includes(data.code) && Array.isArray(data.issues) ? { issues: data.issues } : {}) });
      if (action === "" || ["deploy", "orders", "concede"].includes(action)) {
        if (data.matchId !== player.matchId || data.side !== player.side || !Array.isArray(data.own))
          throw Object.assign(fail("PLAYER_CONFIGURATION", "Game returned the wrong private observation."), { hostFailure: true });
        current = data; currentAt = now();
        if (state.buildId && state.buildId !== data.buildId)
          throw Object.assign(fail("PLAYER_CONFIGURATION", "The source-pinned match build changed."), { hostFailure: true });
        state.buildId = data.buildId;
        state.boundary = { turn: data.turn, time: data.time, phase: data.phase, resolving: !!data.resolving, submitted: !!data.submitted,
          ...(data.planningClock ? { planningClock: { state: data.planningClock.state, remainingSeconds: data.planningClock.remainingSeconds,
            incrementSeconds: data.planningClock.incrementSeconds, observedAt: currentAt } } : {}) };
        await atomicJSON(file("observation.json"), data);
        // A visible boundary may still roll back. Only a later ordinary delivery can confirm it.
        if (experiment && devFlags.experiment && !gameplayStopped && data.saved === true)
          await retainStrikeReceipts(data);
        if (combatSkirmish(data.scenario?.id) &&
            state.combatUXBoundary !== `${data.phase}:${data.turn}`) {
          await require("./combat-ux.cjs").append(dir, require("./combat-ux.cjs").boundary(data));
          state.combatUXBoundary = `${data.phase}:${data.turn}`;
        }
        if (data.transitionFailure) throw Object.assign(fail("PLAYER_ENGINE_FAILED",
          "The game reported a failed engine transition. Host/operator recovery is required; do not resubmit sealed orders."),
        { hostFailure: true, transitionFailure: {
          code: typeof data.transitionFailure.code === "string" && /^[A-Z0-9_]{1,80}$/.test(data.transitionFailure.code) ?
            data.transitionFailure.code : "UNCLASSIFIED_TRANSITION_FAILURE",
          ...(Number.isFinite(data.transitionFailure.cause) ? { cause: data.transitionFailure.cause } : {}),
        } });
      }
      return data;
    });
    const libraryRequest = (operationName, query) => measure("api", async () => {
      const { response, data } = await require("./player-transport.cjs").requestJSON({
        request, timeout: 30000, readOnly: true, action: "pattern library", check,
        url: `${player.url.replace(/\/$/, "")}/api/patterns${operationName}?${new URLSearchParams(query)}`,
        options: { redirect: "error", headers: { Authorization: `Bearer ${player.patternReadCapability}` }, signal: operation.signal },
      });
      if (!response.ok) throw Object.assign(fail(data.code || "PATTERN_STORAGE", data.error || "Own library unavailable."),
        { issues: data.issues, readOnly: true });
      return data;
    });
    const rejectTerminal = () => {
      if (current?.phase !== "complete") return;
      const outcome = current.outcome || {}, concession = outcome.reason === "concession";
      const message = concession ? outcome.concededBy === player.side ? "Match completed: you conceded." :
        outcome.concededBy === (player.side === "a" ? "b" : "a") ? "Match completed: opponent conceded." :
          "Match completed by concession." : `Match completed: ${outcome.reason || "terminal outcome"}.`;
      const recovery = "Do not retry orders. Return control for same-session debrief, then call debrief_request and submit_debrief.";
      throw Object.assign(correctable("INVALID_COMMAND", message), {
        terminal: { completed: true, phase: "complete", turn: current.turn, time: current.time,
          reason: outcome.reason ?? null, concededBy: outcome.concededBy ?? null, result: Play.outcomeSummary(current) },
        issues: [{ code: "MATCH_COMPLETE", path: "phase", message, recovery }],
        recovery, next: { tool: "debrief_request", when: "next-invocation" },
      });
    };
    const accepted = (pending, reconciled = false) => {
      if (state.lastReceipt?.hash !== pending.hash || state.lastReceipt?.turn !== (pending.body.turn ?? null) ||
          state.lastReceipt?.action !== pending.action) {
        const key = pending.action === "deploy" ? "deployments" : pending.action === "concede" ? "concessions" : "decisions";
        state.metrics[key] = (state.metrics[key] || 0) + 1; state.lastProgressAt = now();
        if (pending.action === "orders" && pending.decisionNotes?.retainReason)
          state.planNotes = [...(state.planNotes || []).slice(-2), { turn: pending.body.turn, text: pending.decisionNotes.retainReason }];
      }
      state.lastReceipt = { action: pending.action, turn: pending.body.turn ?? null, hash: pending.hash,
        ...(pending.decisionNotes ? { decisionNotes: pending.decisionNotes } : {}),
        ...(Number.isFinite(pending.boundaryTime) ? { boundaryTime: pending.boundaryTime } : {}),
        confirmedAt: new Date(now()).toISOString(), reconciled };
      state.lastSubmission = { action: pending.action, turn: pending.body.turn ?? null, status: "accepted" };
    };
    const publicDeploymentBriefing = () => {
      const view = Play.commander(current), briefing = Play.publicGeometry(Play.briefing(view, { publicOnly: true }));
      delete briefing.objectiveRules;
      if (briefing.resources) {
        delete briefing.resources.assembly;
        if (briefing.resources.operationLimits) {
          delete briefing.resources.operationLimits.excavationDwell;
          delete briefing.resources.operationLimits.captureDwell;
        }
      }
      if (briefing.resources) for (const key of ["allowance", "templateCost", "templateUnspent"])
        delete briefing.resources[key];
      return { ...briefing, rulesVersion: current.rules?.version,
        reference: { rules: { tool: "get_rules" }, exactGeometry: { tool: "inspect", arguments: { kind: "map", facet: "bodies" } } } };
    };
    const strategyReport = () => deploymentStrategyReport(state.deploymentStrategy, state.draft);
    const strategyError = (message, recovery) => Object.assign(correctable("INVALID_COMMAND", message), { recovery });
    const requireDeploymentStrategy = (fleetFit = false) => {
      if (current.phase !== "deployment") return;
      const record = state.deploymentStrategy, strategy = record?.strategy;
      if (!strategy?.intelPlan || strategy.briefingId !== record.briefing.id ||
          record.briefing.id !== hash({ snapshotId: Play.snapshot(Play.commander(current)), public: publicDeploymentBriefing() }))
        throw strategyError("Record your strategy from the current public briefing before choosing or editing a fleet.",
          "Read deployment_strategy stage:status, then submit stage:strategy with its briefingId and all requiredFacets; 'unknown' is valid.");
      if (fleetFit && strategyReport().stage !== "seal") {
        const ids = state.draft ? { draftId: state.draft.id, snapshotId: state.draft.snapshotId } : { snapshotId: Play.snapshot(Play.commander(current)) };
        const fitCall = `deployment_strategy(${JSON.stringify({ stage: "fleet_fit", ...ids, rationale: "<how this fleet serves your strategy>" })})`;
        throw strategyError("This exact validated fleet needs your current strategy-fit rationale before deployment.",
          strategyReport().stage === "fleet" ? "Restage after a strategy revision with assemble at the current snapshotId, then " + fitCall + " (it validates the unchanged draft first), then seal_draft." :
            `Call ${fitCall} (it validates the unchanged draft first), then seal_draft.`);
      }
    };
    // Flag fall: the server sealed continue-standing-orders for this side. Never seal the draft; record and discard it.
    const recordFlagFall = async fall => {
      if (!fall) return false;
      const draft = state.draft?.input?.phase === "orders" && (state.draft.input.turn ?? fall.turn) <= fall.turn ? state.draft : null;
      const recorded = state.flagFalls?.some(f => f.turn === fall.turn);
      if (recorded && !draft) return false;
      if (!recorded) state.flagFalls = [...(state.flagFalls || []), { turn: fall.turn, recordedAt: now(), continued: fall.continued ?? null,
        discardedDraft: draft ? { draftId: draft.id, snapshotId: draft.snapshotId, revision: draft.revision ?? 1, hash: draft.hash ?? null,
          validated: !!draft.valid } : null }].slice(-32);
      if (draft) state.draft = null;
      if (["PLAYER_INCOMPLETE", "PROVIDER_REFUSAL"].includes(state.lastError?.code)) state.lastError = null;
      await save();
      return true;
    };
    const reconcile = async () => {
      if (!state.pending) return;
      const pending = state.pending;
      let receipt;
      try {
        receipt = await api("receipt", { action: pending.action, hash: pending.hash,
          ...(pending.action !== "deploy" ? { turn: pending.body.turn } : {}) });
      } catch (error) {
        if (pending.rejection) {
          error.serverError = pending.rejection.serverError;
          error.recovery = pending.rejection.recovery;
        }
        throw error;
      }
      if (receipt.pending) throw Object.assign(fail("PLAYER_TRANSPORT", "The original submission is still being checked; acceptance is unknown."),
        { acceptance: "unknown", receiptPending: true,
          recovery: "Nothing to resend: the host is checking this submission's own receipt and will report acceptance or rejection." });
      if (receipt.rejected) {
        if (receipt.hash !== pending.hash) throw fail("PLAYER_CONFLICT", "The rejection receipt does not match the journaled submission.");
        pending.rejection = { ...receipt.error, serverError: receipt.error };
      }
      if (receipt.accepted && receipt.hash !== pending.hash && pending.action === "orders") {
        const flag = receipt.autoContinued ?? (await api()).planningClock?.flagFall;
        if (flag?.turn === pending.body.turn && flag.sealed === "continue-standing-orders") {
          await recordFlagFall(flag);
          state.lastSubmission = { action: pending.action, turn: pending.body.turn ?? null, status: "not-accepted" };
          state.pending = null; await save(); return;
        }
      }
      if (receipt.accepted) {
        if (receipt.hash !== pending.hash) throw Object.assign(
          fail("PLAYER_CONFLICT", "A different command is sealed; operator reconciliation required."), pending.rejection,
          { recovery: "A different command is already sealed. Return control for operator reconciliation; do not replace or resend it." });
      } else if (pending.rejection) {
        state.lastRejection = { action: pending.action, ...pending.rejection, code: "INVALID_COMMAND",
          recovery: "The receipt confirms this command was not accepted. Read situation, correct the draft at its current snapshotId, then validate_draft before explicitly sealing." };
        state.lastSubmission = { action: pending.action, turn: pending.body.turn ?? null, status: "not-accepted" };
        state.pending = null; await save(); return;
      } else {
        const observation = await api();
        if (pending.action === "concede" && (observation.phase === "complete" ||
            observation.phase !== pending.body.phase || observation.turn !== pending.body.turn)) {
          state.pending = null; await save(); return;
        }
        if (observation.phase === "complete" ||
            pending.action === "orders" && (observation.phase !== "planning" || observation.turn !== pending.body.turn) ||
            pending.action === "deploy" && observation.phase !== "deployment")
          throw fail("PLAYER_CONFLICT", "Cannot safely retry this command at the current boundary.");
        try { await api(pending.action, pending.body); }
        catch (error) {
          if (error.code !== "INVALID_COMMAND") throw error;
          state.lastRejection = { action: pending.action, ...errorDetails(error), issues: error.issues || [] };
          state.lastSubmission = { action: pending.action, turn: pending.body.turn ?? null, status: "not-accepted" };
          state.pending = null; await save(); return;
        }
      }
      accepted(pending, true);
      state.pending = null;
      await save();
    };
    const changedBoundary = () => Object.assign(correctable("INVALID_COMMAND", "The planning boundary changed during this invocation."),
      { issues: [{ code: "DECISION_BOUNDARY_CHANGED", path: "snapshotId" }],
        recovery: "Return control for a fresh invocation with the new boundary's material review; nothing was submitted." });
    const ordersDraftRevision = snapshotId => state.draft?.snapshotId === snapshotId ?
      `${state.draft.id}:${state.draft.revision ?? 1}:${state.draft.hash}` : null;
    const ordersRevision = (snapshotId = Play.snapshot(Play.commander(current))) =>
      ({ snapshotId, draftRevision: ordersDraftRevision(snapshotId) });
    const sameOrdersRevision = origin => !!origin && origin.snapshotId === Play.snapshot(Play.commander(current)) &&
      origin.draftRevision === ordersDraftRevision(origin.snapshotId) && !committed && !current.submitted && !current.resolving;
    const samePlanningRevision = origin => current.phase === "planning" &&
      current.boundaryRevision === origin.boundaryRevision && sameOrdersRevision(origin);
    const staleEncounter = () => Object.assign(correctable("INVALID_COMMAND", "The reviewed encounter is no longer current."),
      { issues: [{ code: "ENCOUNTER_STALE", path: "snapshotId" }],
        recovery: "Read situation and the current draft, then run preview_encounter again. Nothing changed." });
    let completionHandlers, reviewRejectedStrike;
    const rememberOrdersRepair = (body, decisionNotes, origin = ordersRevision(), resume, identity = [body, decisionNotes]) => {
      const { snapshotId, draftRevision } = origin;
      const key = origin.key ?? hash([snapshotId, draftRevision, identity]);
      let id;
      for (const [candidate, pending] of ordersRepairs) {
        if (pending.snapshotId !== snapshotId || pending.draftRevision !== draftRevision) ordersRepairs.delete(candidate);
        else if (pending.key === key) id = candidate;
      }
      id ||= crypto.randomUUID();
      ordersRepairs.set(id, { id, key, snapshotId, draftRevision, body, decisionNotes, resume });
      return { tool: "orders", arguments: { repairId: id } };
    };
    const firstOrdersDecision = () => !(state.metrics.decisions > 0);
    const inlineContext = () => ({ own: current.own, bodies: current.bodies, gateways: current.gateways || [],
      rules: current.rules, wakeRules: current.wakeRules });
    const continueRemaining = (input, patternShipIds) => {
      const { command } = input;
      const { unaddressed } = Commands.orderCoverage(current.own, command, current.time, patternShipIds);
      return unaddressed.length ? { ...input, command: { ...command,
        continue: [...(command.continue || []), ...unaddressed.map(s => s.shipId)] } } : input;
    };
    const draftCoverageRecovery = "If you intend to retain unaddressed hulls' standing orders, call seal_draft with continueRest:true; it validates before committing.";
    const reviewIssue = issue => issue.code === "SHIP_UNADDRESSED" ?
      { ...issue, recovery: draftCoverageRecovery } : Commands.forecastDiagnostics(issue, current.time);
    const onlyMissingCoverage = issues => issues?.length > 0 && issues.every(issue => issue.code === "SHIP_UNADDRESSED");
    const validateHoldHulls = (args, ids) => {
      const hold = Commands.holdIds(args), unknown = hold.filter(id => !ids.includes(id));
      if (unknown.length) throw Object.assign(correctable("INVALID_COMMAND", "hold names a hull that is not commandable at this boundary."),
        { issues: [{ code: "INVALID_OWN_SHIP", path: "hold", shipIds: unknown, alternatives: ids,
          message: "Only commandable own hulls can be held.", recovery: "Use listed commandable own hull IDs, or omit hold." }] });
      return hold;
    };
    const compileInlineOrders = args => {
      const view = Play.commander(current), at = Play.snapshot(view);
      if (current.phase !== "planning" || current.submitted || current.resolving || at !== args.snapshotId) throw changedBoundary();
      const live = state.draft?.snapshotId === at && state.draft.input.phase === "orders" && state.draft;
      if (live && !args.replaceDraft) throw Object.assign(correctable("INVALID_COMMAND", "A draft is already staged here."), {
        issues: [{ code: "DRAFT_HAS_EDITS", path: "replaceDraft" }],
        recovery: `Keep the staged edits with seal_draft (use continueRest:true for any untouched hulls), or use orders with replaceDraft:true to replace them on acceptance and continueRest:true to retain unaddressed hulls' orders.` });
      const limits = Commands.forObservation(current).command.properties;
      let input = { phase: "orders", turn: current.turn, command: {
        duration: args.duration ?? limits.duration.default, groups: [],
        ...(args.continueWindows !== undefined ? { continueWindows: args.continueWindows } : {}) } };
      const context = inlineContext();
      if (args.batch) input = preflight(() => composeActions(input, args.batch, context, current.time));
      if (args.hold?.length || args.continue?.length)
        input = preflight(() => Commands.compose(input, { hold: args.hold, continue: args.continue }, context));
      if (args.continueRest) input = continueRemaining(input);
      const designations = commanderDesignations(view, input.command);
      return { turn: input.turn, command: withHypotheses(designations.command, args) };
    };
    const briefFleet = (command, briefAll) => {
      if (!briefAll) return command;
      const CaptainOrders = require("./captain-orders.js");
      const index = new Map((command.groups || []).flatMap((group, i) => group.shipIds.map(id => [id, i])));
      const briefed = new Set();
      for (const ship of Commands.projectTopology(current.own, command)) {
        if (ship.alive === false || ship.inventory && !ship.inventory.some(m => m.hp > 0)) continue;
        const group = command.groups?.[index.get(ship.id)];
        const { program } = Commands.effectiveCaptainDirective(ship, group, current.time);
        if (CaptainOrders.tacticalBriefing(program)?.trim()) continue;
        briefed.add(ship.id);
      }
      if (!briefed.size) return command;
      const extras = [];
      const groups = (command.groups || []).map((group, i) => {
        const shipIds = group.shipIds.filter(id => briefed.has(id) && index.get(id) === i);
        if (!shipIds.length) return group;
        if (shipIds.length === group.shipIds.length) return { ...group, briefing: briefAll };
        extras.push({ ...group, shipIds, briefing: briefAll });
        return { ...group, shipIds: group.shipIds.filter(id => !shipIds.includes(id)) };
      });
      const unstaged = [...briefed].filter(id => !index.has(id));
      if (unstaged.length) extras.push({ shipIds: unstaged, briefing: briefAll });
      return { ...command, groups: [...groups, ...extras],
        ...(command.continue ? { continue: command.continue.filter(id => !briefed.has(id)) } : {}) };
    };
    const planningFleet = () => ({ scope: "commander", source: current, own: current.own || [], time: current.time });
    const openingPreflight = (tool, args, command, origin) => {
      if (current.phase !== "planning") return;
      const first = firstOrdersDecision();
      if (!first && !args.briefingDeferral) return;
      const staged = state.draft, physical = staged?.input.command;
      const active = command.patternStrike && command.patternStrike === physical?.patternStrike ||
        command.patternDetach && command.patternDetach === physical?.patternDetach;
      const { requiresBrief, unbriefed, untasked: idle } = Play.firstPlanningGaps(planningFleet(), command,
        active ? patternActors(staged) : undefined);
      const untasked = first ? idle : [];
      const invalidDeferral = requiresBrief.length > 0 && !!args.briefingDeferral?.trim();
      const missingBrief = first && unbriefed.length > 0;
      const missingHypotheses = first && !command.hypotheses?.length;
      if (!missingBrief && !untasked.length && !missingHypotheses && !invalidDeferral) return;
      const summarizeHulls = ids => {
        const shipIds = [];
        let remaining = 638;
        for (const id of ids) {
          const bytes = Buffer.byteLength(JSON.stringify(id)) + 1;
          if (bytes <= remaining) { shipIds.push(id); remaining -= bytes; }
        }
        return { shipIds, ...(shipIds.length < ids.length ? { omitted: ids.length - shipIds.length } : {}) };
      };
      const issue = (code, path, shipIds, change) => ({ code, path, shipIds, change });
      const replacing = new Set(untasked), pending = new Set(untasked), hold = [];
      const untilTurn = current.turn + 1;
      for (const entry of command.holdPurposes || []) {
        const shipIds = entry.shipIds.filter(id => pending.has(id));
        if (!shipIds.length || !entry.purpose?.trim()) continue;
        for (const id of shipIds) pending.delete(id);
        hold.push({ shipIds, purpose: entry.purpose, untilTurn });
      }
      const purpose = "Keep these hulls in reserve until the next planning review.";
      if (pending.size) hold.push({ shipIds: [...pending], purpose, untilTurn });
      const briefingDeferral = invalidDeferral ? undefined : args.briefingDeferral?.trim();
      let repair;
      if (tool === "orders") {
        const amended = hold.length ? Commands.compose({ phase: "orders", turn: args.turn, command }, { hold }).command : structuredClone(command);
        repair = rememberOrdersRepair({ turn: args.turn, command: amended },
          decisionNotesFrom({ ...args, briefingDeferral }), origin);
      } else {
        const { briefingDeferral: _, turn: _turn, ...rest } = args;
        const retry = { ...rest, ...(briefingDeferral ? { briefingDeferral } : {}),
          ...(hold.length ? { hold: [...Commands.withoutHeld(args.hold || [], replacing), ...hold] } : {}) };
        repair = rememberOrdersRepair(null, null, origin, ({ hold: extraHold, ...updates }, revision) => {
          if (!extraHold?.length) return completionHandlers[tool]({ ...retry, ...updates }, revision);
          const held = new Set(Commands.holdIds(retry));
          const added = extraHold.filter(entry => typeof entry !== "string" || !held.has(entry));
          const replaced = new Set(Commands.holdIds({ hold: added }));
          return completionHandlers[tool]({ ...retry, ...updates,
            hold: [...Commands.withoutHeld(retry.hold || [], replaced), ...added] }, revision);
        }, [tool, retry]);
      }
      throw Object.assign(correctable("INVALID_COMMAND", "Seal needs the listed hypothesis, captain briefing or reserve inputs."),
        { issues: [
          ...(missingHypotheses ? [{ code: "FIRST_SEAL_HYPOTHESES", path: "hypotheses",
            recovery: "Include hypotheses:[{claim,test?}] with one to three current claims." }] : []),
          ...(invalidDeferral ? [{ ...issue("BRIEFING_DEFERRAL_UNAVAILABLE", "briefingDeferral", requiresBrief, { omit: "briefingDeferral" }),
            recovery: briefingDeferralRule }] : []),
          ...(missingBrief ? [{ code: "FIRST_SEAL_BRIEFING", path: "briefAll", ...summarizeHulls(unbriefed),
            recovery: "Include briefAll with intent, awareness, rules of engagement and withdrawal guidance." }] : []),
          ...(untasked.length ? [issue("FIRST_SEAL_IDLE_TASK", tool === "orders" ? "command.hold" : "hold", untasked, {
            untilTurn, ...(pending.size ? { purpose, ...(pending.size < untasked.length ? { purposeFor: summarizeHulls([...pending]) } : {}) } : {}),
          })] : []),
        ], recovery: "Include the listed missing fields alongside repairId in one orders call. Nothing was installed.",
        correctiveCall: repair });
    };
    const strikeHandoff = (draft, sensorWarnings = draft.strikeSensorWarnings || []) => {
      const binding = { draftId: draft.id, snapshotId: draft.snapshotId };
      const first = firstOrdersDecision();
      const { requiresBrief, unbriefed, untasked } = Play.firstPlanningGaps(planningFleet(),
        draft.input.command, draft.strikeShipIds);
      const unstage = unstageStrikeCall(draft);
      const material = boundaryReview?.snapshotId === draft.snapshotId && boundaryReview.notice;
      const sealNotes = (first ? "Supply hypotheses:[{claim,test?}] with 1–3 current claims of your own. " :
        material ? `Send revised hypotheses or hypotheses:[] to retire them${current.hypotheses?.length ? ", or affirm with hypothesesStill:true" : ""}. ` : "") +
        (requiresBrief.length ? `Omit briefingDeferral.${first && unbriefed.length ? " Use briefAll for missing captain briefs." : ""}` :
          "No captain requires a brief; briefingDeferral is optional. Supply your own reason if deferring.");
      const seal = { tool: "seal_draft",
        arguments: { ...binding, hash: draft.hash, ...(!draft.valid ? { validate: true } : {}) } };
      return {
        strikeReview: {
          unstage,
          ...(draft.strikeCheckpoint ? { decisionCheckpoint: draft.strikeCheckpoint } : {}),
          edit: "Unrelated hull edits preserve the strike. Edits to strike or retasked support hulls remove it; preview again if intended." +
            (draft.strikeSupportShipId ?
              " Unstage removes the strike; the track retask stays in the draft." : ""),
          ...(sensorWarnings.length ? { sensorRefresh: {
            code: sensorWarnings[0].code, message: sensorWarnings[0].message, recovery: sensorWarnings[0].recovery,
            slots: sensorWarnings.slice(0, 2).map(({ shipId, contactId, legIndex, scheduledSensor }) =>
              ({ shipId, contactId, legIndex, ...scheduledSensor })),
            ...(sensorWarnings.length > 2 ? { omittedSlots: sensorWarnings.length - 2 } : {}),
          } } : {}),
          ...(first && unbriefed.length ? { requiredCaptainBriefs: strikeHulls(unbriefed) } : {}),
          ...(first && untasked.length ? { hullsNeedingPurpose: strikeHulls(untasked) } : {}),
          seal, sealNotes,
        },
        next: draft.valid ? seal : { tool: "validate_draft", arguments: binding },
      };
    };
    const materialPreflight = (args, command) => {
      if (boundaryReview?.snapshotId !== Play.snapshot(Play.commander(current))) throw changedBoundary();
      const review = boundaryReview.notice;
      if (!review) return;
      if (command.hypotheses === undefined && !(args.hypothesesStill === true && current.hypotheses?.length))
        throw Object.assign(correctable("INVALID_COMMAND", "Review the material change before sealing."),
          { issues: [{ code: "HYPOTHESES_REVIEW_REQUIRED", path: "hypothesesStill", changes: review.changes }],
            recovery: "In the same commit, revise hypotheses (or [] to retire them), or affirm existing ones with hypothesesStill:true. No retention reason is required." });
    };
    const prepareCommit = (tool, args, body, revision) => {
      const command = withHypotheses(body.command, args);
      if (command.hypotheses?.some(row => !row.claim.trim()) || args.briefAll !== undefined && !args.briefAll.trim())
        throw Object.assign(correctable("INVALID_COMMAND", "Hypothesis claims and submitted briefings must not be blank."),
          { recovery: "Retry the same commit with your own claim and/or briefAll text." });
      const briefed = briefFleet(command, args.briefAll?.trim());
      openingPreflight(tool, { ...args, turn: body.turn }, briefed, revision);
      materialPreflight(args, briefed);
      return { turn: body.turn, command: briefed };
    };
    const addRouteRepair = async (error, body, args, origin, earlierChanges = []) => {
      if (error.code !== "INVALID_COMMAND" || !error.issues?.length || !sameOrdersRevision(origin)) return;
      const context = inlineContext(), changes = [], holds = [], original = body.command;
      const byShip = new Map(), sitesByShip = new Map(), routesBySite = new Map(), failuresByShip = new Map();
      const limit = context.rules?.maxFlightHorizon ?? 86400;
      const routeDuration = legs => legs.reduce((sum, leg) => sum + (leg.timeout ?? leg.duration ?? 0), 0);
      const extension = issue => Math.ceil(issue.gap.remaining) + 600;
      const workTimeout = (issue, flight) => issue.code === "PREDICTED_GOAL_TIMEOUT" &&
        flight?.legs?.[issue.legIndex]?.mode === "capture" && issue.gap?.field === "work" && Number.isFinite(issue.gap.remaining);
      const blockedDuplicate = issue => issue.code === "CAPTURE_TARGET_INVALIDATED" && issue.targetReason === "secured";
      for (const group of original.groups || []) if (group.flight) {
        const sites = new Set((group.flight.legs || [group.flight]).filter(leg => leg.mode === "capture").map(leg => leg.bodyId));
        for (const id of group.shipIds) {
          byShip.set(id, group.flight);
          sitesByShip.set(id, sites);
          for (const site of sites) routesBySite.set(site, (routesBySite.get(site) || 0) + 1);
        }
      }
      for (const issue of error.issues) {
        const failures = failuresByShip.get(issue.shipId);
        if (failures) failures.push(issue); else failuresByShip.set(issue.shipId, [issue]);
      }
      const candidates = [...failuresByShip].flatMap(([shipId, failures]) => {
        const flight = byShip.get(shipId);
        if (!failures.every(issue => workTimeout(issue, flight) || blockedDuplicate(issue))) return [];
        return [{ shipId, exceedsLimit: failures.some(blockedDuplicate) ||
          routeDuration(flight.legs || [flight]) + failures.reduce((sum, issue) => sum + extension(issue), 0) > limit }];
      });
      candidates.sort((a, b) => Number(b.exceedsLimit) - Number(a.exceedsLimit));
      const drop = new Set();
      for (const { shipId } of candidates) {
        const sites = sitesByShip.get(shipId), prior = context.own.find(s => s.id === shipId);
        if (!sites.size || [...sites].some(site => routesBySite.get(site) < 2) ||
            !prior || Commands.taskSummary(prior, current.time).task !== "idle-coast") continue;
        drop.add(shipId);
        for (const site of sites) routesBySite.set(site, routesBySite.get(site) - 1);
        holds.push({ shipIds: [shipId], purpose: "Reserve: review the unachieved capture route next turn.", untilTurn: body.turn + 1 });
        changes.push({ shipId, route: "drop duplicate capture route; retain standing flight as reserve" });
      }
      let input = { phase: "orders", turn: body.turn, command: original };
      for (const issue of [...failuresByShip.values()].flatMap(failures =>
        failures.sort((a, b) => (b.legIndex ?? 0) - (a.legIndex ?? 0)))) {
        const { shipId, legIndex, code, suggestedPreset } = issue;
        if (drop.has(shipId)) continue;
        const planned = input.command.groups?.findLast(g => g.shipIds.includes(shipId))?.flight;
        if (!planned) return;
        let patch;
        if (code === "BODY_LAYER" && suggestedPreset &&
            (planned.mode !== "sequence" || planned.legs.length === 1)) {
          const goal = planned.legs?.[0] || planned;
          patch = { flightPreset: { ...suggestedPreset, ...(goal.mode === "capture" && goal.timeout !== undefined ?
            { captureTimeout: goal.timeout } : {}) } };
        } else if (code === "PREDICTED_GOAL_TIMEOUT" && planned.legs?.[legIndex]) {
          const legs = planned.legs.map(leg => ({ ...leg })), leg = legs[legIndex], next = legs[legIndex + 1];
          if (leg.mode === "orbit" && next?.mode === "capture" && leg.bodyId === next.bodyId &&
              !legs.some(l => l.onFailure !== undefined)) legs.splice(legIndex, 1);
          else if (workTimeout(issue, planned)) {
            if (routeDuration(legs) + extension(issue) > limit) return;
            leg.timeout += extension(issue);
          } else return;
          patch = { flight: { ...planned, legs } };
        } else return;
        try { input = Commands.compose(input, { shipId, patch }, context); }
        catch { return; }
        changes.push(patch.flightPreset ? { shipId, flightPreset: patch.flightPreset } :
          { shipId, legIndex, ...(patch.flight.legs.length < planned.legs.length ? { removeLeg: legIndex } :
            { timeout: patch.flight.legs[legIndex].timeout }) });
      }
      if (holds.length) {
        // Remove only the failed flight writer, not any separately authored systems or briefing.
        const ids = new Set(holds.flatMap(h => h.shipIds));
        input.command = { ...input.command, groups: input.command.groups.flatMap(g => {
          const kept = g.shipIds.filter(id => !ids.has(id)), held = g.shipIds.filter(id => ids.has(id));
          const { flight, ...rest } = g;
          return [...(kept.length ? [{ ...g, shipIds: kept }] : []),
            ...(held.length && Commands.hasOrder(rest) ? [{ ...rest, shipIds: held }] : [])];
        }) };
        input = Commands.compose(input, { hold: holds }, context);
      }
      if (Commands.orderCoverage(current.own, input.command, current.time).unaddressed.length) return;
      const geometryCheck = !earlierChanges.length && error.issues.every(issue => issue.code === "BODY_LAYER");
      if (geometryCheck || holds.length) {
        // Check the repaired route once. A duplicate may be dropped only if the resulting routes pass.
        let forecast;
        try { forecast = await api("validate", input); }
        catch (next) { if (next.code === "INVALID_COMMAND") forecast = next; }
        if (!sameOrdersRevision(origin)) return;
        if (holds.length && forecast?.valid !== true) return;
        if (geometryCheck && forecast?.issues?.some(issue => issue.code === "PREDICTED_GOAL_TIMEOUT" ||
            blockedDuplicate(issue))) {
          await addRouteRepair(forecast, { turn: body.turn, command: input.command }, args, origin, changes);
          if (!sameOrdersRevision(origin)) return;
          if (forecast.repairChanges) {
            for (const key of ["correctiveCall", "repairChanges", "recovery"]) error[key] = forecast[key];
            return;
          }
        }
      }
      if (!sameOrdersRevision(origin)) return;
      const notes = decisionNotesFrom(args);
      const command = withHypotheses(input.command, args);
      try {
        openingPreflight("orders", { ...args, turn: body.turn }, command, origin);
        error.correctiveCall = rememberOrdersRepair({ turn: body.turn, command }, notes, origin);
      } catch (preflightError) {
        if (!preflightError.correctiveCall) throw preflightError;
        error.correctiveCall = preflightError.correctiveCall;
        for (const issue of preflightError.issues) changes.push({ ...issue.change, code: issue.code, shipIds: issue.shipIds, omitted: issue.omitted });
      }
      error.repairChanges = [...earlierChanges.filter(prior => !changes.some(change => change.shipId === prior.shipId && change.route)), ...changes];
      error.recovery = "Review repairChanges, then confirm correctiveCall to validate and seal those changes in one call. Nothing changed; the revised route is not guaranteed.";
    };
    const mutate = async (action, body, decisionNotes, { expectedSnapshot, expectedRevision, directOrders, inlineOrders, repairInputs } = {}) => {
      await check();
      if (action === "deploy") requireDeploymentStrategy(true);
      if (committed) throw Object.assign(correctable("INVALID_COMMAND", "This invocation already submitted its decision. Acceptance sealed the whole decision, including explicitly continued hulls."),
        { recovery: "Return control. Add or replace orders only at the next unsealed boundary; do not retry this commit." });
      if (state.pending) throw fail("PLAYER_CONFLICT", "An uncertain command must be reconciled before issuing another.");
      await api();
      rejectTerminal();
      if (expectedSnapshot && Play.snapshot(Play.commander(current)) !== expectedSnapshot) throw changedBoundary();
      if (expectedRevision && !sameOrdersRevision(expectedRevision)) throw changedBoundary();
      if (inlineOrders) body = compileInlineOrders(inlineOrders);
      if (repairInputs) {
        const retained = ordersRepairs.get(repairInputs.repairId);
        if (!sameOrdersRevision(retained))
          throw Object.assign(correctable("INVALID_COMMAND", "That orders repair is no longer current."),
            { issues: [{ code: "STALE_ORDERS_REPAIR", path: "repairId" }],
              recovery: "Submit a complete decision for the current unsealed boundary; nothing was submitted." });
        const { repairId: _, ...updates } = repairInputs;
        if (retained.resume) {
          try { return await retained.resume(updates, retained); }
          finally { if (!sameOrdersRevision(retained)) ordersRepairs.delete(retained.id); }
        }
        const args = { ...retained.decisionNotes, ...updates };
        body = retained.body;
        if (updates.hold?.length) {
          body = preflight(() => Commands.compose({ phase: "orders", ...body }, { hold: updates.hold }, inlineContext()));
        }
        body = prepareCommit("orders", args, body, retained);
        decisionNotes = decisionNotesFrom(args);
      }
      const allowed = action === "deploy" ? ["plan"] : action === "concede" ? ["phase", "turn"] : ["turn", "command"];
      if (!object(body) || Object.keys(body).some(k => !allowed.includes(k)) || allowed.some(k => body[k] === undefined))
        throw correctable("INVALID_COMMAND", "Supply exactly the documented submission fields.");
      preflight(() => Commands.validate(body, action === "deploy" ? schema({
        plan: Commands.deploymentFor(current?.arrival?.placement?.phase === true) }, ["plan"]) : action === "concede" ? Commands.concession :
        schema({ turn: { type: "integer" }, command: Commands.forObservation(current).command }, ["turn", "command"])));
      if (action === "orders") body = { ...body, command: Commands.normalizeCaptainBriefings(body.command) };
      if (directOrders) {
        body = prepareCommit("orders", directOrders, body);
      } else if (action === "orders" && !repairInputs) materialPreflight(decisionNotes || {}, body.command);
      body = action === "deploy" ? { plan: body.plan } : action === "concede" ? { phase: body.phase, turn: body.turn } :
        { turn: body.turn, command: body.command };
      const repairOrigin = inlineOrders || repairInputs ? ordersRevision() : null;
      state.pending = { action, body, hash: hash(body), ...(decisionNotes && Object.keys(decisionNotes).length ? { decisionNotes } : {}),
        ...(Number.isFinite(current?.time) ? { boundaryTime: current.time } : {}) };
      state.lastSubmission = { action, turn: body.turn ?? null, status: "unknown" };
      await save();
      const mutationReceipt = (reconciled = false) => ({ accepted: true, acceptedReceipt: acceptedReceipt(state.lastReceipt),
        turn: state.lastReceipt.turn, phase: current.phase,
        submission: { acceptance: "accepted", reconciled }, ...(action === "orders" ? { sealed: true } : {}),
        ...(state.snapshotWarning ? { publication: state.snapshotWarning } : {}),
        decisionLifecycle: "Accepted whole decision; invocation complete. Do not resend. Read situation on the next invocation." });
      const finishReconciled = async () => {
        committed = true; accepted(state.pending, true); state.pending = null; await save();
        current = { ...current, submitted: true };
        return mutationReceipt(true);
      };
      try {
        committedSnapshot = Play.snapshot(Play.commander(current));
        await api(action, body);
        committed = true;
        accepted(state.pending);
        state.pending = null; await save();
        return mutationReceipt();
      } catch (error) {
        if (!committed && error.code === "PLAYER_TRANSPORT") {
          let receipt;
          try { receipt = await api("receipt", { action, hash: state.pending.hash, ...(action !== "deploy" ? { turn: body.turn } : {}) }); }
          catch (receiptError) {
            receiptError.readOnly = false;
            receiptError.acceptance = "unknown";
            receiptError.recovery = "Acceptance is unknown and nothing should be resent: the host will check this submission's own receipt. Return control; the next situation reports the outcome.";
            throw receiptError;
          }
          if (receipt.pending) {
            error.acceptance = "unknown";
            error.recovery = "Nothing to resend: the host is checking this submission's own receipt. Return control; the next situation reports acceptance or rejection.";
            throw error;
          }
          if (receipt.accepted) {
            if (receipt.hash !== state.pending.hash) {
              if (action === "orders" && receipt.autoContinued?.turn === body.turn) {
                state.pending = null;
                state.lastSubmission = { action, turn: body.turn, status: "not-accepted" };
                await recordFlagFall(receipt.autoContinued); await save();
                throw Object.assign(correctable("INVALID_COMMAND", "The clock auto-continued this turn; your submission was not accepted."),
                  { acceptance: "not-accepted", recovery: "Return control and plan at the next unsealed boundary." });
              }
              throw Object.assign(fail("PLAYER_CONFLICT", "A different command is sealed; operator reconciliation required."),
                { acceptance: "unknown", recovery: "Return control for operator reconciliation; do not replace or resend the journaled submission." });
            }
            return finishReconciled(receipt);
          }
          if (receipt.rejected) {
            if (receipt.hash !== state.pending.hash) throw fail("PLAYER_CONFLICT", "The rejection receipt does not match the journaled submission.");
            Object.assign(error, receipt.error, { serverError: receipt.error });
          }
          error.code = "INVALID_COMMAND";
          error.acceptance = "not-accepted";
          error.recovery = "The own receipt confirms this submission was not accepted. Read situation, then explicitly validate and seal a corrected draft.";
        }
        if (error.code === "PLAYER_CONFLICT" && error.httpStatus === 409 && error.serverError?.code === "PLANNING_CLOCK_EXPIRED") {
          state.pending = null; state.lastSubmission = { action, turn: body.turn ?? null, status: "not-accepted" };
          await save();
          try { await api(); } catch (readError) { if (!readError.readOnly) throw readError; }
          const observedFall = current?.planningClock?.flagFall;
          await recordFlagFall(observedFall?.turn === body.turn ? observedFall : { turn: body.turn });
          throw Object.assign(correctable("INVALID_COMMAND", error.message), { serverError: error.serverError, acceptance: "not-accepted",
            recovery: error.serverError.recovery || "Standing orders continue; this draft was discarded. Return control and plan at the next boundary." });
        }
        if (error.code === "PLAYER_CONFLICT" && error.httpStatus === 409) {
          state.pending.rejection = { ...errorDetails(error), issues: error.issues || [] };
          await save();
          let receipt;
          try {
            receipt = await api("receipt", { action, hash: state.pending.hash, ...(action !== "deploy" ? { turn: body.turn } : {}) });
          } catch (receiptError) {
            receiptError.readOnly = false;
            receiptError.acceptance = "unknown";
            receiptError.serverError = error.serverError;
            receiptError.recovery = error.recovery;
            throw receiptError;
          }
          if (receipt.pending) throw Object.assign(
            fail("PLAYER_TRANSPORT", "The original submission is still being checked; acceptance is unknown."),
            { acceptance: "unknown", serverError: error.serverError,
              recovery: "Nothing to resend: the host is checking this submission's own receipt. Return control; the next situation reports acceptance or rejection." });
          if (receipt.accepted) {
            if (receipt.hash !== state.pending.hash) {
              if (action === "orders" && receipt.autoContinued?.turn === body.turn) {
                state.pending = null;
                state.lastSubmission = { action, turn: body.turn, status: "not-accepted" };
                await recordFlagFall(receipt.autoContinued); await save();
                throw Object.assign(correctable("INVALID_COMMAND", error.message), { acceptance: "not-accepted",
                  recovery: "The own receipt confirms this turn auto-continued. Return control and plan at the next unsealed boundary." });
              }
              error.recovery = "A different command is already sealed. Return control for operator reconciliation; do not replace or resend it.";
              throw error;
            }
            return finishReconciled(receipt);
          }
          error.code = "INVALID_COMMAND";
          error.recovery = "The receipt confirms this command was not accepted. Read situation, correct the draft at its current snapshotId, then validate_draft before explicitly sealing.";
          state.lastRejection = { action, ...errorDetails(error), issues: error.issues || [] };
        }
        if (error.code === "INVALID_COMMAND" && !committed) {
          const impacts = [];
          if (action === "orders" && error.issues) error.issues = error.issues.map(issue => {
            if (issue.code !== "PREDICTED_SURFACE_IMPACT") return issue;
            const index = /^groups\[(\d+)\]\.flight$/.exec(issue.path)?.[1];
            const group = body.command.groups?.[index];
            if (group?.flight?.mode !== "strike" || !group.shipIds.includes(issue.shipId)) return issue;
            const impact = Commands.standaloneStrikeImpactDiagnostics(issue, state.pending.boundaryTime);
            impacts.push(impact);
            return impact;
          });
          const terrain = impacts[0] ?? (action === "orders" && error.issues?.length === 1 && Commands.standaloneStrikeTerrain(error.issues[0]) ?
            Commands.forecastDiagnostics(error.issues[0], state.pending.boundaryTime) : null);
          if (terrain) {
            if (!impacts.length) error.issues = [terrain];
            error.message = `${terrain.shipId ? `${terrain.shipId}: ` : ""}${terrain.message} Not accepted; standing orders unchanged.`;
            error.recovery = terrain.recovery;
            error.acceptance = "not-accepted";
          }
          const unaddressed = error.issues?.filter(issue => issue.code === "SHIP_UNADDRESSED").map(issue => issue.shipId);
          if (action === "orders" && unaddressed?.length) {
            error.fields = { ...error.fields, unaddressedHullIds: unaddressed };
            const onlyCoverage = unaddressed.length === error.issues.length;
            error.recovery = !inlineOrders ? draftCoverageRecovery : onlyCoverage ?
              "Resubmit the same orders with continueRest:true to keep all unaddressed hulls' standing orders." :
              "Correct the other listed issues and add continueRest:true to that same orders call to keep every unaddressed hull's standing orders.";
          }
          if (error.issues) error.issues = error.issues.map(issue => ({ ...issue,
            ...(issue.correctiveCall ? { correctiveCall: { ...issue.correctiveCall, snapshotId: committedSnapshot } } : {}) }));
          state.lastRejection = { action, ...errorDetails(error), issues: error.issues || [], proposal: body,
            commitOccurred: false, decisionStillOpen: true };
          state.lastSubmission = { action, turn: body.turn ?? null, status: "not-accepted" };
          state.pending = null; await save();
          error.correctable = true;
          // A receipt-confirmed rejection may race an opponent's terminal action.
          try { await api(); }
          catch (readError) { if (!readError.readOnly) throw readError; }
          rejectTerminal();
          if (terrain && reviewRejectedStrike && sameOrdersRevision(repairOrigin)) {
            reviewRejectedStrike(error, terrain, repairOrigin, body.command, directOrders,
              !impacts.length || impacts.length === error.issues.length);
          } else if (inlineOrders && unaddressed?.length && unaddressed.length === error.issues.length && sameOrdersRevision(repairOrigin)) {
            const revised = { ...directOrders, continueRest: true };
            error.correctiveCall = rememberOrdersRepair(body, decisionNotes, repairOrigin, (updates, revision) =>
              mutate("orders", undefined, decisionNotesFrom({ ...revised, ...updates }), {
                expectedRevision: revision, directOrders: { ...revised, ...updates },
                inlineOrders: { ...inlineOrders, ...revised, ...updates },
              }));
          } else if (repairOrigin) await addRouteRepair(error, body, directOrders || decisionNotes || {}, repairOrigin);
        }
        throw error;
      }
    };
    let monitor;
    try {
      const loadedState = await readJSON(stateFile);
      experiment = loadedState.experiment === true;
      if (experiment) setDevFlags({ experiment: true });
      if (experiment && (await readJSON(file("continuation.json"), true))?.status === "pending")
        throw fail("PLAYER_CONFIGURATION", "Administrative continuation is unfinished; replay the same continuation request offline.");
      state = loadedState; settings = await readJSON(file("control.json")); player = await readJSON(file("player.json"));
      validatePlayer(player, state.allowRemoteOrigin || null);
      scopeId = JSON.stringify(["commander", player.matchId, player.side]);
      snapshots = new SnapshotHistory({ scope: { matchId: player.matchId, side: player.side, receiver: "commander" },
        scopeId, filename: file("snapshots.json"),
        evolve: Play.updatePlanningMemory,
        publishedId: state.snapshotPublication?.scopeId === scopeId ? state.snapshotPublication.snapshotId : undefined,
        onPublish: async snapshotId => { await check(); state.snapshotPublication = { scopeId, snapshotId }; await save(); } });
      state.metrics ||= {};
      state.activity = null;
      if (devFlags.metrics && state.updatedAt && ["recovering", "waiting", "paused"].includes(state.phase)) {
        const key = state.phase + "Ms";
        state.metrics[key] = (state.metrics[key] || 0) + Math.max(0, now() - state.updatedAt);
      }
      state.updatedAt = now();
      if (state.matchId !== player.matchId || state.side !== player.side) throw fail("PLAYER_CONFIGURATION", "Player storage identity mismatch.");
      if (state.phase === "complete") return state;
      if (settings.revision > state.controlRevision) {
        state.controlRevision = settings.revision; state.phase = "ready"; state.nextAttemptAt = 0;
      }
      if (settings.paused || aborted) throw fail("PLAYER_PAUSED", "Operator paused this player.");
      if (state.phase === "blocked" || state.phase === "paused" || now() < state.nextAttemptAt) return state;
      delete state.toolFailure;
      closing = experiment ? await readJSON(file("debrief.json"), true) : null;
      const defect = await readJSON(file("defect-report.json"), true);
      if (defect) await Defect.publish(defect, state);
      if (defect || await Defect.stop(state.stopDirectory, player.matchId, state.logDir)) {
        gameplayStopped = true;
        state.terminalReason = defect ? "defect_reported" : "opponent_stopped";
        state.matchStatus = "unfinished";
        if (!experiment) { state.phase = "complete"; await save(); return state; }
        if (!closing) {
          const own = await readJSON(file("observation.json"), true);
          await prepareOwnCloseout(own, { terminalReason: state.terminalReason,
            ...(defect ? { defectReport: defect.report } : {}) });
          closing = true;
        }
      }
      if (!closing && settings.playDeadline && now() >= parseDeadline(settings.playDeadline)) {
        if (!experiment) { state.phase = "complete"; state.terminalReason = "time_limit"; await save(); return state; }
        const own = await readJSON(file("observation.json"), true);
        await prepareOwnCloseout(own, { terminalReason: "experiment_budget" });
        closing = true;
      }
      if (!closing) {
        await reconcile();
        current = await api();
        if (current.planningClock?.flagFall) await recordFlagFall(current.planningClock.flagFall);
        if (current.phase === "complete") {
          if (!experiment) { state.phase = "complete"; state.terminalReason = "complete"; await save(); return state; }
          await prepareOwnCloseout(current, { terminalReason: "complete" });
          closing = true;
        } else if (current.submitted || current.resolving) {
          state.phase = "waiting"; state.failures = 0; state.nextAttemptAt = 0; state.lastError = null;
          await save(); return state;
        }
      }
      if (closing && (await debrief.status({ playerFile: file("player.json"), out: file("debrief.json") })).debriefStatus === "complete") {
        state.phase = "complete"; state.lastError = null; await save(); return state;
      }
      const closeout = closing ? await debrief.status({ playerFile: file("player.json"), out: file("debrief.json") }) : null;
      if (closeout) state.terminalReason = closeout.closeout.terminalReason;
      await check(!closing);
      state.phase = closing ? "debriefing" : "playing"; await save();
      const view = async () => Play.commander(committed ? current : await api());
      const strikePlanning = !closing && current?.phase === "planning" && Array.isArray(current.strikePlans);
      const strikeDeployment = !closing && current?.phase === "deployment";
      const patternPlanning = !closing && current?.phase === "planning" && (current.patternSorties === true || strikePlanning);
      const patternLibrary = !closing && current?.patternSorties === true && player.patternReadCapability ? ToolContract.libraryPatterns({
        validateInCall: false,
        library: { list: args => libraryRequest("", args), get: (id, revision) => libraryRequest("/get", { id, revision }) },
      }) : {};
      const activeInspectSchemas = Object.fromEntries(Object.entries(inspectSchemas).map(([phase, definition]) =>
        [phase, Typed.wire(ToolContract.inspection(definition, false, phase === "planning" && patternPlanning,
          phase === "planning" && strikePlanning))]));
      const snapshotId = () => Play.snapshot(Play.commander(current));
      const forecastBranches = new Map();
      const ledger = draft => Play.commitmentLedger(Play.commander(current), draft,
        { pendingMutation: !!state.pending, savedPreview: state.savedPreview });
      const draftReport = (draft, coverageCommand = draft.input.command) => ({
        draftId: draft.id, revision: draft.revision ?? 1, snapshotId: draft.snapshotId, hash: draft.hash,
        ...(draft.input.command?.patternStrike && !state.pending && !committed && !current.submitted && !current.resolving && draft.snapshotId === snapshotId() ?
          strikeHandoff(draft) : { next: { tool: "read_draft", draftId: draft.id, facet: "input" } }),
        ...(draft.input.phase === "orders" ? { commitment: ledger(draft) } : {}),
        valid: draft.valid && draft.snapshotId === snapshotId(), stale: draft.snapshotId !== snapshotId(),
        ...(draft.input.phase === "orders" ? { validation: validationState(draft) } : {}),
        phase: draft.input.phase, turn: draft.input.turn ?? null,
        ...(draft.captainCompilation?.length ? { captainCompilation: draft.captainCompilation } : {}),
        ...(draft.input.command ? { rollout: { duration: draft.input.command.duration,
          ...(current.decisionCadence === "fixed-planning" ? { continueWindows: draft.input.command.continueWindows ?? 1 } : {}) },
          edits: (draft.input.command.groups || []).map(g => ({ shipIds: g.shipIds, fields: Object.keys(g).filter(k => k !== "shipIds") })),
          ...(draft.input.command.squadrons?.length ? { squadrons: draft.input.command.squadrons.map(row =>
            ({ id: row.createId ?? row.id, op: row.op, ...(row.name ? { name: row.name } : {}),
              ...(row.phase || row.activePhase ? { phase: row.phase ?? row.activePhase } : {}) })) } : {}),
          warnings: [...Commands.captureFlightWarnings(current.own, draft.input.command),
            ...Play.shieldFireWarnings(Play.commander(current), draft.input.command)],
          continue: coverageCommand.continue || [], hold: draft.input.command.hold || [],
          coverage: Commands.orderCoverage(current.own, coverageCommand, current.time,
            patternActors(draft), current),
          reconfigureCount: draft.input.command.reconfigure?.length || 0 } :
          { deployment: { ...Play.assemblyBudget(Play.commander(current), draft.input.plan),
            ships: draft.input.plan?.ships?.map(s => ({ id: s.id, modules: s.modules,
              ...(s.deployFormed ? { deployFormed: s.deployFormed } : {}) })) || [] } }) });
      const stageBallisticPlot = async (result, groups, origin) => {
        if (!sameOrdersRevision(origin)) throw changedBoundary();
        const live = state.draft?.snapshotId === origin.snapshotId ? state.draft : null, standing = live?.input.command ?? {};
        const addressed = new Set(groups.flatMap(g => g.shipIds));
        if (standing.reconfigure?.some(op => [op.shipId, op.targetId, op.childId].some(id => addressed.has(id))))
          throw Object.assign(correctable("INVALID_COMMAND", "The plot uses boundary hardware, but the draft reconfigures a plotted hull."),
              { recovery: "Review the staged topology and plot after the hull reconfiguration is installed." });
        const steps = groups.flatMap(({ shipIds, ...patch }) => shipIds.map(shipId => ({ shipId, patch })));
        const eligible = new Set(result.command?.continue ?? current.own.map(s => s.id));
        const unaddressed = Commands.orderCoverage(current.own, standing, current.time, live ? patternActors(live) : []).unaddressed;
        const retain = unaddressed.map(s => s.shipId).filter(id => !addressed.has(id) && eligible.has(id));
        if (retain.length) steps.push({ continue: retain });
        if (!steps.length) return { staged: false };
        const { draftId, revision, hash: draftHash, unstagedPattern } = await tools.draft_edit.call({ snapshotId: origin.snapshotId,
          ...(live && { draftId: live.id }) }, null, { steps, programs: [], draftHash: live?.hash ?? null });
        return { staged: true, draftId, revision, hash: draftHash, validationRequired: true, sealed: false,
          ...(unstagedPattern && { unstagedPattern }),
          next: checkedCall(tools, "validate_draft", { draftId, snapshotId: origin.snapshotId }) };
      };
      // A flight edit never sets captain orders; state each hull's actual captain tier beside it.
      const flightOnlyReport = (command, shipIds) => {
        const Orders = require("./captain-orders.js");
        const rows = shipIds.slice(0, 16).map(id => {
          const ship = current.own.find(s => s.id === id), drafted = command?.groups?.find(g => g.shipIds?.includes(id) && g.captain)?.captain;
          const available = ship?.officerRouting?.available || ship?.captain?.lastDecision?.routing?.available;
          const cls = Orders.programClass(drafted || ship?.captain?.program, { compilation: drafted ? undefined : ship?.captain?.compilation,
            installed: !drafted, conversation: drafted ? available?.conversation === true : ship?.officerRouting?.mode === "captain-default" });
          return [id, cls.tier, drafted ? "drafted" : "installed"];
        });
        return { note: "Set flight only. Captain orders are unchanged; use a preset action or open_program_editor to change them.",
          columns: ["shipId", "captainTier", "source"], rows, ...(shipIds.length > 16 ? { omitted: shipIds.length - 16 } : {}) };
      };
      const sameDraft = draft => state.draft?.id === draft.id && (state.draft.revision ?? 1) === (draft.revision ?? 1);
      const requireDraft = async (args, validated = false) => {
        await api();
        rejectTerminal();
        const draft = state.draft;
        const current_ = draft ? { draftId: draft.id, revision: draft.revision ?? 1, hash: draft.hash, snapshotId: draft.snapshotId } : null;
        const refuse = (message, recovery, code = "DRAFT_MISMATCH") => Object.assign(correctable("INVALID_COMMAND", message),
          { issues: [{ code, path: "draftId", current: current_, message, recovery }], recovery,
            correctiveCall: { tool: draft && draft.snapshotId === snapshotId() ? "read_draft" : "situation",
              arguments: draft && draft.snapshotId === snapshotId() ? { draftId: draft.id, facet: "input" } : {} } });
        if (current.submitted || current.resolving)
          throw refuse("This boundary is sealed or resolving; no draft can be used here.",
            "Return control; edits require the next unsealed planning state.", "BOUNDARY_SEALED");
        if (!draft || draft.snapshotId !== snapshotId())
          throw refuse("No draft exists at the current snapshot.", current.phase === "deployment" ?
            "Read situation and stage your fleet with assemble at its snapshotId." :
            "Read situation and call orders with stage:true at its snapshotId.", "NO_CURRENT_DRAFT");
        if (args?.draftId !== draft.id || args.snapshotId !== undefined && args.snapshotId !== draft.snapshotId)
          throw refuse("That draftId/snapshotId is not the current draft.",
            `Use the current draftId ${draft.id} at snapshotId ${draft.snapshotId}; it stays stable across edits at this snapshot.`);
        if (args.hash !== undefined && args.hash !== draft.hash)
          throw refuse(`Draft ${draft.id} has changed since the reviewed version (now revision ${draft.revision ?? 1}).`,
            "Read read_draft, then validate_draft the current revision before sealing.", "DRAFT_CHANGED");
        if (validated && (!draft.valid || draft.validation?.hash !== hash(draft.input) || draft.validation.snapshotId !== snapshotId())) {
          if (draft.captainCompilation?.some(c => c.status !== "compiled"))
            throw refuse("The prose program is not ready to seal; installed flight, systems and reflexes remain in force.",
              "Call validate_draft to read the bounded compile state, or replace the prose with a deterministic preset.",
              "CAPTAIN_COMPILATION_NOT_READY");
          const ids = { draftId: draft.id, snapshotId: draft.snapshotId }, edit = draft.lastEdit, revision = draft.revision ?? 1;
          const editText = !edit ? "" : ` ${edit.tool}${edit.fields.length ? ` (${edit.fields.join(",")})` : ""}` +
            `${edit.shipIds.length ? ` on ${edit.shipIds.join(",")}${edit.omittedShips ? ` +${edit.omittedShips}` : ""}` : ""} created revision ${revision}`;
          const message = draft.rejected ? `Draft ${draft.id} revision ${revision} failed its latest validation; nothing can seal until it passes.` :
            `Draft ${draft.id} revision ${revision} has not been validated since its last edit:${editText || " no edit record"}.`;
          const call = (tool, extra = {}) => `${tool}(${JSON.stringify({ ...ids, ...extra })})`;
          const editTool = draft.input.phase === "deployment" ? "assemble" : "orders with stage:true";
          const start = draft.rejected ? `Read the issues with read_draft({"facet":"validation"}) and correct them with ${editTool}; then call` : "Call";
          const missingCoverage = draft.latestValidation?.blockers?.some(i => i.code === "SHIP_UNADDRESSED");
          const recovery = draft.input.phase === "deployment" ?
            `${start} ${call("validate_draft")}, then deployment_strategy stage:fleet_fit, then ${call("seal_draft")}.` :
            missingCoverage ? draftCoverageRecovery :
            `${start} ${call("seal_draft", { validate: true })} to validate and seal only if valid, or ${call("validate_draft")} first to review.`;
          throw Object.assign(refuse(message, recovery, "DRAFT_NOT_VALIDATED"),
            edit ? { lastEdit: { revision, ...edit } } : {});
        }
        return draft;
      };
      const compileDraft = async draft => {
        if (draft.input.phase !== "orders") return [];
        const Orders = require("./captain-orders.js"), statuses = [];
        for (const group of [...draft.input.command.groups || []]) {
          const program = group.captain;
          if (!Orders.needsCompile(program)) continue;
          for (const shipId of group.shipIds) {
            const ship = current.own.find(s => s.id === shipId);
            if (!ship && (draft.input.command.reconfigure || []).some(op => op.kind === "separate" && op.childId === shipId)) {
              statuses.push({ shipId, status: "failed", error: { code: "CAPTAIN_CHILD_PROSE" },
                recovery: `${shipId} is a separation child staged in this draft; prose orders compile only for an existing hull. Use set_captain_orders with responses or a deterministic preset (no orders) for ${shipId} now, and prose at the next boundary.` });
              continue;
            }
            if (!ship?.officerRouting?.available) continue;
            const { flight, systems, moduleMissions, resetModuleMissions } = group;
            const result = await api("compile", { turn: current.turn, boundaryRevision: current.boundaryRevision,
              shipId, program, context: { flight, systems, moduleMissions, resetModuleMissions } });
            if (!sameDraft(draft) || draft.snapshotId !== snapshotId())
              throw Object.assign(correctable("INVALID_COMMAND", "The draft changed during compilation; no result was installed."),
                { recovery: "Validate the current draftId and snapshotId again." });
            const { program: compiled, ...status } = result;
            statuses.push(status);
            if (status.status === "compiled" && compiled) {
              draft.input = preflight(() => Commands.compose(draft.input, { shipId, patch: { captain: compiled } },
                { phase: current.phase, own: current.own, bodies: current.bodies, rules: current.rules, adoptCompilation: true }));
              draft.revision = (draft.revision ?? 1) + 1;
              draft.hash = hash(draft.input);
            }
          }
        }
        draft.captainCompilation = statuses;
        await save();
        return statuses;
      };
      const validateDraft = async (draft, { detail = false, onForecast } = {}) => {
        const stale = () => Object.assign(correctable("INVALID_COMMAND", "The draft was edited during validation; this result describes an older revision."),
          { issues: [{ code: "DRAFT_CHANGED", path: "draftId" }],
            recovery: `Call validate_draft again for draftId ${state.draft?.id ?? draft.id}; its current revision is ${state.draft?.revision ?? 1}.` });
        const start = ordersRevision(draft.snapshotId);
        let origin;
        draft.valid = false; delete draft.validation; await save();
        try {
          if (!sameOrdersRevision(start)) throw stale();
          preflight(() => Commands.validate(draft.input, Commands.forObservation(current).validation));
          const compilation = await compileDraft(draft);
          if (!sameDraft(draft) || draft.snapshotId !== snapshotId()) throw stale();
          origin = ordersRevision(draft.snapshotId);
          if (compilation.some(c => c.status !== "compiled")) {
            const full = { valid: false, commitOccurred: false, draftId: draft.id, revision: draft.revision,
              snapshotId: draft.snapshotId, hash: draft.hash, captainCompilation: compilation,
              warnings: Play.reflexWarnings(Play.commander(current), draft.input.command, undefined, { draftId: draft.id }),
              issues: compilation.filter(c => c.status !== "compiled").map(c => ({
                code: c.status === "compiling" ? "CAPTAIN_COMPILING" : c.error?.code || "CAPTAIN_COMPILE_FAILED",
                shipId: c.shipId, path: "captain", message: c.status === "compiling" ?
                  `Planning compilation is running until ${new Date(c.deadline).toISOString()}; installed flight, systems and reflexes still act.` :
                  "Planning compilation failed; installed flight, systems and reflexes remain the fallback.",
                recovery: c.recovery })),
              next: { tool: "validate_draft", draftId: draft.id, snapshotId: draft.snapshotId } };
            draft.compilationResult = full;
            draft.latestValidation = { hash: draft.hash, snapshotId: draft.snapshotId, revision: draft.revision ?? 1, valid: false,
              blockers: full.issues.map(i => ({ code: i.code, shipId: i.shipId, path: i.path, recovery: i.recovery })) };
            await save();
            return { ...(detail ? full : Play.validationSummary(full)),
              ...(draft.input.command?.patternStrike ? { strikeReview: strikeHandoff(draft).strikeReview } : {}),
              ...(draft.input.phase === "orders" ? { commitment: ledger(draft) } : {}) };
          }
          const input = draft.input;
          onForecast?.(input, origin);
          const result = await api("validate", input);
          if (!sameOrdersRevision(origin)) throw stale();
          if (draft.input.phase === "orders" && result.warnings) result.warnings = result.warnings.map(w => {
            const correctiveCall = w.code === "CAPTAIN_COVERAGE_DEGRADED" && pruneCaptainCorrection(draft.snapshotId, w.shipId);
            return correctiveCall ? { ...w, correctiveCall } : w;
          });
          if (draft.input.phase === "deployment")
            result.warnings = [...(result.warnings || []), ...Play.reflexWarnings(Play.commander(current), {}, draft.input.plan)];
          if (draft.input.phase === "deployment" && draft.defaults?.length)
            result.defaults = [...draft.defaults, ...(result.defaults || [])];
          if (compilation.length) result.captainCompilation = compilation;
          if (result.issues) result.issues = result.issues.map(reviewIssue);
          if (result.valid === true) {
            draft.valid = true; draft.hash = hash(draft.input);
            draft.validation = { hash: draft.hash, snapshotId: draft.snapshotId };
            if (draft.input.phase === "deployment" && state.deploymentStrategy) {
              draft.validation.sequence = ++state.deploymentStrategy.sequence;
              draft.validation.shipIds = [...input.plan.ships.map(s => s.id),
                ...(result.formed || []).flatMap(row => row.slots.map(slot => slot.shipId))];
            }
            state.lastRejection = null; delete draft.rejected;
          } else { draft.rejected = true; state.lastRejection = { action: "validate", draftId: draft.id, issues: result.issues || [],
            result }; }
          draft.latestValidation = { hash: draft.hash, snapshotId: draft.snapshotId, revision: draft.revision ?? 1, valid: result.valid === true,
            blockers: (result.issues || []).map(i => ({ code: i.code, ...Object.fromEntries(
              ["shipId", "shipIds", "path", "recovery"].filter(k => i[k] !== undefined).map(k => [k, i[k]])) })) };
          await save();
          if (!sameOrdersRevision(origin)) throw stale();
          const review = draft.input.phase === "orders" ? Play.decisionReview(Play.commander(current),
            draft.input.command, result.issues, result, patternActors(draft), draft.id) : null;
          const sensorWarnings = (result.warnings || []).filter(w => w.scheduledSensor);
          if (review && sensorWarnings.length) {
            review.warnings = review.warnings.filter(w => !sensorWarnings.some(s => s.code === w.code &&
              s.shipId === w.shipId && s.contactId === w.contactId && s.legIndex === w.legIndex && !w.responseId))
              .concat(sensorWarnings);
          }
          if (review) draft.review = review;
          if (draft.input.command?.patternStrike && result.valid === true) draft.strikeSensorWarnings = sensorWarnings;
          await save();
          if (!sameOrdersRevision(origin)) throw stale();
          const firstBlocker = review && draftRouteBlocker(result.issues?.[0], draft);
          const next = draft.input.phase === "deployment" ?
            result.valid === true ? { tool: "deployment_strategy", stage: "fleet_fit" } : { tool: "assemble" } :
            result.valid === true ? { tool: "seal_draft" } :
              onlyMissingCoverage(result.issues) ? { tool: "seal_draft", continueRest: true } : { tool: "orders", stage: true };
          const full = { ...result, ...(firstBlocker ? { firstBlocker } : {}), ...(review ? { review,
            warnings: [...(result.warnings || []).filter(w => !w.scheduledSensor), ...review.warnings] } : {}), commitOccurred: false,
            draftId: draft.id, revision: draft.revision ?? 1, snapshotId: draft.snapshotId, hash: draft.hash,
            ...(result.issues?.some(i => i.code === "SHIP_UNADDRESSED") ? { recovery: draftCoverageRecovery } : {}),
            next: { ...next, draftId: draft.id, snapshotId: draft.snapshotId } };
          const left = result.valid === true ? invocationTiming?.bank() : null;
          if (left != null && invocationTiming.isLow(left)) {
            full.mustSee = { code: "SEAL_DEADLINE", blocking: false, validated: true, limit: "planning-clock", secondsRemaining: left,
              message: `Validated, not sealed. Your planning clock has ${PlanningClock.format(left)} left. ${invocationTiming.zero} ` +
                "Seal when this is your intended decision; validation alone applies nothing.",
              correctiveCall: full.next };
          }
          if (draft.input.phase === "orders") {
            const hazards = Play.planHazards(Play.commander(current), draft.input.command, full);
            if (hazards) full.hazards = hazards;
          }
          const publication = detail ? full : Play.validationSummary(full);
          const handoff = draft.input.command?.patternStrike ? strikeHandoff(draft) : undefined;
          return { ...(handoff ? { strikeReview: handoff.strikeReview } : {}), ...publication,
            ...(draft.input.phase === "orders" ? { commitment: ledger(draft) } : {}),
            ...(handoff && result.valid === true ? { next: handoff.next } : {}) };
        } catch (error) {
          if (origin ? !sameOrdersRevision(origin) : !sameDraft(draft) || draft.snapshotId !== snapshotId()) throw stale();
          if (error.code === "INVALID_COMMAND") {
            if (onlyMissingCoverage(error.issues)) error.recovery = draftCoverageRecovery;
            if (error.issues) error.issues = error.issues.map(i => ({ ...reviewIssue(i),
              ...(i.correctiveCall ? { correctiveCall: { ...i.correctiveCall,
                snapshotId: draft.snapshotId, draftId: draft.id } } : {}) }));
            if (draft.input.phase === "orders") {
              error.firstBlocker = draftRouteBlocker(error.issues?.[0], draft);
              draft.review = Play.decisionReview(Play.commander(current), draft.input.command, error.issues, undefined, patternActors(draft), draft.id);
              error.warnings = draft.review.warnings;
              if (draft.input.command?.patternStrike) error.strikeReview = strikeHandoff(draft).strikeReview;
            }
            draft.rejected = true;
            draft.latestValidation = { hash: draft.hash, snapshotId: draft.snapshotId, revision: draft.revision ?? 1, valid: false,
              blockers: (error.issues || []).map(i => ({ code: i.code, shipId: i.shipId, shipIds: i.shipIds, path: i.path })) };
            if (draft.input.phase === "orders") error.commitment = ledger(draft);
            state.lastRejection = { action: "validate", draftId: draft.id, ...errorDetails(error), issues: error.issues || [] };
            await save();
          }
          throw error;
        }
      };
      const campaignNotebook = closing && Object.hasOwn(closeout.request.schema, "notebook");
      let debriefValidation = state.lastError?.code === "PLAYER_INCOMPLETE" ? state.lastError.fields?.debriefValidation : undefined;
      const notebookEditSchema = { type: "object", oneOf: [
        schema({ append: { type: "string", minLength: 1, maxLength: 8000 } }, ["append"]),
        schema({ replace: schema({ find: { type: "string", minLength: 1, maxLength: 8000 },
          text: { type: "string", maxLength: 8000 } }, ["find", "text"]) }, ["replace"]),
      ] };
      const editedReflection = args => {
        if (!Object.hasOwn(args, "notebookEdit")) return args.reflection;
        Commands.validate(args.notebookEdit, notebookEditSchema);
        if (Object.hasOwn(args.reflection, "notebook")) throw correctable("DEBRIEF_INVALID",
          "Choose reflection.notebook or notebookEdit, not both.");
        const prior = state.notebook || "", edit = args.notebookEdit;
        let notebook;
        if (edit.append !== undefined) notebook = prior + edit.append;
        else {
          const at = prior.indexOf(edit.replace.find);
          if (at < 0 || at !== prior.lastIndexOf(edit.replace.find)) throw Object.assign(correctable("DEBRIEF_INVALID",
            "notebookEdit.replace.find must match exactly one section of the prior notebook."), {
            recovery: "Use a unique exact prior-notebook section (including its source game ID), or submit a complete reflection.notebook." });
          notebook = prior.slice(0, at) + edit.replace.text + prior.slice(at + edit.replace.find.length);
        }
        return { ...args.reflection, notebook };
      };
      const checkNotebookLength = reflection => {
        if (!campaignNotebook || typeof reflection.notebook !== "string" || reflection.notebook.length <= 8000) return;
        const actual = reflection.notebook.length, current = state.notebook?.length ?? 0,
          recovery = "Shorten reflection.notebook, or use notebookEdit:{replace:{find:uniquePriorSection,text:shorterAuthoredSection}}. Append needs room within the same limit.";
        throw Object.assign(correctable("DEBRIEF_INVALID",
          `notebook has ${actual} characters; limit is 8000; prior notebook has ${current}, with ${8000 - current} remaining.`), {
          recovery, issues: [{ code: "DEBRIEF_TEXT_LIMIT", path: "reflection.notebook",
            actual, max: 8000, current, remaining: 8000 - current, unit: "characters", recovery }] });
      };
      const tools = closing ? {
        debrief_request: { mutating: false, resultBytes: 16384, description: 'Read your durable reflection request. Submit as {"reflection":{all schema fields}}.' +
          (campaignNotebook ? " Campaign notebook: nonempty text, at most 8000 characters, or notebookEdit." : ""), inputSchema: schema(),
          call: async () => {
            const request = (await storage(debrief.status)({ playerFile: file("player.json"), out: file("debrief.json") })).request;
            return { ...debrief.presentRequest(request, { instructions: false, nativeInputSchema: tools.submit_debrief.inputSchema }),
              submission: { tool: "submit_debrief",
              ...(Object.hasOwn(request.schema, "notebook") ? { notebook: { path: "reflection.notebook", minLength: 1, maxLength: 8000,
                current: state.notebook?.length ?? 0, remaining: 8000 - (state.notebook?.length ?? 0), unit: "characters",
                alternative: "Omit reflection.notebook and supply notebookEdit:{append:text} or {replace:{find:uniqueExactPriorSection,text:replacement}}. The helper applies your text to the prior notebook and validates the complete result; no lesson is generated." } } : {}) } };
          } },
        submit_debrief: { mutating: true, completion: true, description: 'Submit {"reflection":{all required fields in this native schema}} from this same conversation. debrief_request supplies your closeout evidence.' +
          (campaignNotebook ? " Notebook: 1–8000 characters. notebookEdit:{append:text} or {replace:{find:uniquePriorSection,text:replacement}} replaces reflection.notebook while preserving other text. Errors report sizes and limit." : ""),
          inputSchema: closeout.request.inputSchema || require("./agent-reflection-schema.cjs").inputSchema(closeout.request.schema),
          validate: args => {
            try {
              if (object(args) && object(args.reflection)) checkNotebookLength(editedReflection(args));
              Typed.validate(args, tools.submit_debrief.inputSchema, { types: true });
            } catch (error) {
              if (error.code === "INVALID_COMMAND") {
                error.code = "DEBRIEF_INVALID";
                error.message = `${error.issues[0].path}: ${error.message}`;
                error.recovery = debriefRecovery;
                error.issues = error.issues.map(issue => ({ ...issue, recovery: debriefRecovery }));
              }
              throw error;
            }
          },
          call: async args => { await check(false);
            const reflection = editedReflection(args);
            checkNotebookLength(reflection);
            const result = await debrief.submit({ playerFile: file("player.json"),
            out: file("debrief.json"), reflection }); return { debriefStatus: result.debriefStatus }; } },
      } : {
        situation: { mutating: false, description: current?.phase === "deployment" ?
          "Fleet assembly: public sites, budgets, hulls and purchase state. inspect pages complete inventory and evidence." :
          "Delta-first decision: own damage, legs, capture, fire control, fresh near-own/enemy reports and window causes. inspect kind:board/ship/contact/events pages full state and evidence; omissions are counted.",
          summary: Play.situationSummary,
          resultBytes: 16384, inputSchema: schema(), call: async args => {
            Commands.validate(args, schema());
            const currentView = await view();
            const makeResult = context => {
              const command = state.draft?.snapshotId === snapshotId() ? state.draft.input.command : current.ownPending;
              const { decisionBrief, ...body } = Play.decisionSituation(currentView, {
                ...context, coalesceWarnings: true, ...(command ? { command } : {}) });
              if (!decisionBrief) return body;
              const { activeStrikeReview, watchReviews, squadrons } = decisionBrief;
              const result = { mustSee: decisionBrief.mustSee ?? null, exceptions: decisionBrief.alsoMustSee || [],
                ...(squadrons ? { squadrons } : {}),
                ...(activeStrikeReview ? { activeStrikeReview } : {}),
                ...(watchReviews ? { watchReviews } : {}), ...body };
              if (deliveredTurnPrompt?.snapshotId === result.snapshotId) {
                result.sameAsTurnPrompt = result.snapshotId;
                for (const key of ["phase", "turn", "epoch"]) delete result[key];
                if (deliveredTurnPrompt.draftHash === state.draft?.hash) {
                  delete result.mustSee; delete result.exceptions;
                  delete result.activeStrikeReview;
                  if (JSON.stringify(result.ownHulls) === deliveredTurnPrompt.tasks) delete result.ownHulls;
                }
              }
              return result;
            };
            const result = makeResult({});
            const receipt = acceptedReceipt(state.lastReceipt);
            if (current.phase === "deployment") result.deploymentStrategy = strategyReport();
            if (state.draft) result.draft = { draftId: state.draft.id, valid: state.draft.valid && state.draft.snapshotId === result.snapshotId,
              stale: state.draft.snapshotId !== result.snapshotId, next: { tool: "read_draft", draftId: state.draft.id } };
            if (state.lastCaptainRejection?.snapshotId === snapshotId() && !state.lastCaptainRejection.followedByDraftEditAt)
              result.captainRejection = { code: state.lastCaptainRejection.code,
                field: state.lastCaptainRejection.issues?.[0]?.path, next: { tool: "recovery_status", field: "captainRejection" } };
            if (state.lastRejection) result.rejected = { action: state.lastRejection.action,
              ...Object.fromEntries(["code", "message", "serverError", "recovery"].filter(k => state.lastRejection[k] !== undefined)
                .map(k => [k, state.lastRejection[k]])),
              issues: state.lastRejection.issues.some(issue => issue.code === "SHIP_UNADDRESSED") ?
                state.lastRejection.issues : state.lastRejection.issues.slice(0, 3),
              omittedIssues: state.lastRejection.issues.some(issue => issue.code === "SHIP_UNADDRESSED") ? 0 :
                Math.max(0, state.lastRejection.issues.length - 3),
              next: state.lastRejection.action === "validate" ? { tool: "read_draft", facet: "validation" } : { tool: "recovery_status" } };
            return publishView(currentView, context => {
              const published = { ...(receipt ? { acceptedReceipt: receipt } : {}), ...result, ...makeResult(context),
                ...Object.fromEntries(["draft", "rejected", "deploymentStrategy"].filter(k => result[k] !== undefined).map(k => [k, result[k]])) };
              if (published.sameAsTurnPrompt) for (const key of ["acceptedReceipt", "sites", "captainCoverage", "score", "ownLosses"])
                delete published[key];
              return require("./agent-surface-format.cjs").situation(published);
            });
          } },
        inspect: { mutating: false, get description() {
          if (current?.phase === "deployment") return "Read public map/body geometry, assembly catalogue, budgets and editable fleet proposal. No deployed hulls yet. Omit id for indexes; follow next for pages. Map facet:deployment or catalogue provides assembly data.";
          return "Own state and delivered evidence. Use id for the subject; shipId selects an own contact receiver or filters events. Follow next for pages. Ship cues: pins, ages and fallback; crisis: capability and slack. Board threats: site evidence. Contact addresses: receiver IDs. Evidence operations: since/until receipt. Orders effective-orders: standing vs staged vs captain. Flight strikes: active timeline; full: receipts and risks. Pending flight is not installed." +
            (strikePlanning ? " Ship missile-designation needs id and snapshotId. Pattern state lists own IDs. Historical entry does not imply current activity." :
              patternPlanning ? " Pattern state lists active own instance IDs." : "");
        },
          resultBytes: 16384,
          get inputSchema() { return activeInspectSchemas[current?.phase === "deployment" ? "deployment" : "planning"]; },
          call: async args => {
            const currentView = await view();
            if (args.facet === missileDesignationFacet) {
              if (currentView.source.phase !== "planning" || args.snapshotId !== Play.snapshot(currentView)) throw changedBoundary();
              return missileDesignation(tools, currentView, args, state.draft);
            }
            if (args.kind === "pattern") {
              const at = Play.snapshot(currentView), { id, facet = "state" } = args;
              if (args.snapshotId !== undefined && args.snapshotId !== at) throw changedBoundary();
              const { next, ...data } = require("./pattern-inspect.js").inspect(currentView, args);
              return { kind: "pattern", ...(id !== undefined ? { id } : {}), facet, snapshotId: at, data,
                next: next == null ? null : { kind: "pattern", ...(id !== undefined ? { id } : {}), facet, cursor: next, snapshotId: at } };
            }
            if (currentView.source.observationFormat === "routine-v1" &&
                (args.kind === "contact" && ["full", "history"].includes(args.facet) ||
                 args.kind === "evidence" && ["full", "contacts"].includes(args.facet) ||
                 args.kind === "ship" && args.facet === "full")) {
              const result = await api("inspect", { ...args, snapshotId: args.snapshotId || Play.snapshot(currentView) });
              return publishView(currentView, () => result, args);
            }
            const result = await publishView(currentView, context => Play.inspect(currentView, args, context), args);
            const assessment = result.assessment;
            if (args.facet === "payload-risk" && assessment?.status === "no-qualifying-risk" && assessment.receiverId) {
              const ship = currentView.own.find(s => s.id === assessment.receiverId);
              const facet = ship?.inventory?.some(m => m.type === "sensor" && m.hp > 0) ? "acquisition" : "addresses";
              return { ...result, followup: checkedCall(tools, "inspect", { kind: "contact", facet,
                id: assessment.contactId, shipId: assessment.receiverId, snapshotId: result.snapshotId }) };
            }
            return result;
          } },
        map: { ...CommanderMap.createTool({ readView: view, readDraft: () => state.draft, phase: current.phase,
          readSealed: () => state.draft?.input.phase === "orders" && state.lastReceipt?.action === "orders" &&
            state.lastReceipt.hash === hash({ turn: state.draft.input.turn, command: state.draft.input.command }) ?
            { turn: state.draft.input.turn, command: state.draft.input.command } : null,
          readPreview: async id => {
            const saved = await readJSON(file("preview.json"), true);
            if (!saved || saved.id !== id) throw Object.assign(correctable("INVALID_COMMAND", "Unknown previewId."),
              { recovery: "Run preview_draft for the exact current draft and use its returned previewId." });
            return saved;
          } }), mutating: false },
        get_rules: { mutating: false, description: "Focused rules sections (≤3 KiB): choose topic, then a returned subtopic. Follow next for the rest. regroup: transfers/rescue clocks; tactics: tested recipes." +
            (strikePlanning ? " missile-strike: one whole-strike preview and staging recipe." :
              strikeDeployment ? " missile-strike: minimum fit, optional hardware and planning requirements." : ""),
          resultBytes: 4096,
          inputSchema: schema({ topic: { type: "string", enum: [...Play.topics, "brief",
            ...(strikePlanning || strikeDeployment ? [missileStrikeTopic] : [])] }, ...require("./agent-rules-pages.cjs").fields }),
          call: async args => { Commands.validate(args, tools.get_rules.inputSchema);
            const active = readTools(), registry = forRegistry(active);
            const rules = args.topic === "brief" ? { topic: "brief", text: debrief.playerBriefForPhase(current.phase) } :
              args.topic === missileStrikeTopic ? missileStrikeRules(active, snapshotId(), current, state.draft) :
              Play.rules(Play.commander(current), args.topic, registry);
            if (strikePlanning && ["combat", "navigation"].includes(args.topic))
              rules.text = `Whole-strike planning: ${registry.example("get_rules", { topic: missileStrikeTopic })}. ${rules.text}`;
            return require("./agent-rules-pages.cjs").read(rules, args); } },
        deployment_strategy: {
          mutating: false,
          description: "Record strategy (intelPlan: observing hulls/sensors, where and when), then fleet_fit for the exact validated fleet: committed hull IDs (including formed slots), roles and unassigned hulls' purpose/review. status recovers records.",
          resultBytes: 16384, inputSchema: { type: "object", oneOf: [
            schema({ stage: { const: "status" } }, ["stage"]),
            schema({ stage: { const: "strategy" }, briefingId: { type: "string" },
              ...Object.fromEntries(deploymentStrategyContract.facets.map(key =>
                [key, { type: "string", minLength: 1, maxLength: key === "intelPlan" ? 240 : 1000 }])) },
            ["stage", "briefingId", ...deploymentStrategyContract.facets]),
            schema({ stage: { const: "fleet_fit" }, draftId: { type: "string" }, snapshotId: { type: "string" },
              rationale: { type: "string", minLength: 1, maxLength: 1500 },
              committed: { type: "array", items: { type: "string" }, uniqueItems: true, maxItems: 300 } },
            ["stage", "draftId", "snapshotId", "rationale"]),
          ] }, validate: args => {
            if (args.stage === "strategy") {
              const missing = deploymentStrategyContract.facets.filter(key => typeof args[key] !== "string" || !args[key].trim());
              if (missing.length) throw strategyError(`Missing deployment strategy facets: ${missing.join(", ")}.`,
                `Call deployment_strategy stage:strategy with briefingId and all requiredFacets. Add ${missing.join(", ")}; short answers or 'unknown' are valid.`);
            }
            Commands.validate(args, tools.deployment_strategy.inputSchema);
          }, call: async args => {
            if (args.stage === "status") return strategyReport();
            await api();
            if (current.phase !== "deployment" || current.submitted || current.resolving || committed)
              throw strategyError("Strategy records can change only during unsealed deployment.",
                "Return control if deployed or sealed; use ordinary planning tools at the next planning boundary.");
            const record = state.deploymentStrategy;
            let implicitValidation = null;
            if (args.stage === "strategy") {
              const content = Object.fromEntries(deploymentStrategyContract.facets.map(key => [key, args[key].trim()]));
              if (!record || args.briefingId !== record.briefing.id ||
                  record.briefing.id !== hash({ snapshotId: snapshotId(), public: publicDeploymentBriefing() }))
                throw strategyError("Use the current delivered public briefingId.",
                  "Read deployment_strategy stage:status. If the public boundary changed, return control for its current briefing.");
              if (Object.values(content).some(text => !text) || Buffer.byteLength(JSON.stringify(content)) > 4096)
                throw strategyError("Supply concise nonblank strategy fields, at most 4096 JSON UTF-8 bytes together.",
                  "Cover the six requiredFacets in short text, including 'unknown' where needed; no particular tactic or fleet is required.");
              record.strategy = { id: crypto.randomUUID(), briefingId: args.briefingId, ...content,
                sequence: ++record.sequence, recordedAt: now(), author: "same-player-context" };
              record.fleetFit = null;
            } else {
              requireDeploymentStrategy();
              const unchecked = await requireDraft(args);
              if (unchecked.input.phase !== "deployment" || unchecked.strategyId !== record.strategy.id)
                throw strategyError("Restage the fleet under your current strategy before recording its fit.",
                  "Use assemble with action:'use-current' at the current snapshotId, then record fleet_fit.");
              const rationale = args.rationale.trim();
              if (!rationale || Buffer.byteLength(JSON.stringify(rationale)) > 4096)
                throw strategyError("Supply a nonblank fleet-fit rationale of at most 4096 JSON UTF-8 bytes.",
                  "Name committed hull roles and each unassigned hull's purpose and review trigger.");
              // A fleet fit describes the exact validated fleet; validate the unchanged draft here rather than refuse.
              if (!unchecked.valid || unchecked.validation?.hash !== hash(unchecked.input) ||
                  unchecked.validation.snapshotId !== snapshotId() || !unchecked.validation.shipIds) {
                implicitValidation = await validateDraft(unchecked);
                if (implicitValidation.valid !== true) return { fleetFitRecorded: false, validation: implicitValidation,
                  recovery: "The fleet did not validate, so no fit was recorded. Correct it with assemble, then call deployment_strategy stage:fleet_fit again." };
              }
              const draft = await requireDraft(args, true);
              const ids = draft.validation.shipIds;
              if (args.committed?.some(id => !ids.includes(id)))
                throw strategyError("Committed IDs must be in the exact validated fleet.",
                  "Use assembled hull IDs or formed slot IDs from validate_draft (detail:true for all slots).");
              record.fleetFit = { strategyId: record.strategy.id, draftId: draft.id, draftHash: hash(draft.input),
                submissionHash: hash({ plan: draft.input.plan }), validatedSequence: draft.validation.sequence,
                snapshotId: draft.snapshotId, rationale, roles: fleetRoles(ids, args.committed),
                sequence: ++record.sequence, recordedAt: now(), author: "same-player-context" };
            }
            await save();
            const report = strategyReport();
            return { strategyId: record.strategy.id, briefingId: record.briefing.id, nextStage: report.stage,
              ...(args.stage === "fleet_fit" ? { roles: record.fleetFit.roles } : {}) };
          } },
        draft_edit: { mutating: true, get description() { return current.phase === "deployment" ?
          "After deployment_strategy stage:strategy, stage assembly at situation.snapshotId. Omit plan to adopt the editable proposal; plan replaces the WHOLE fleet. Or use doctrineId (not with plan); inspect map catalogue lists designs. Spend rules.budget exactly for exact-v1. reset:true discards the draft. Validate and record fresh fleet_fit before seal_draft." :
          "Use shipIds instead of shipId to apply a shared patch to an explicit selection. Formation flight: shared id, objective point/bodyId/contactId, pattern line/column/wedge/custom, spacing, approachBearing and timeout; optional arrivalAfter, echelonSeconds, maintainStation. Preview group timing and individual costs before seal. " +
          "Compose per-ship patches, continue:[explicit hull IDs], hold:[deliberate reserve IDs], rollout or ordered topology at situation.snapshotId. Every commandable hull, including separation children, needs a patch or acknowledgement before sealing. continue preserves exact standing clocks; idle continuations warn without blocking. hold preserves the same clocks and deliberately acknowledges reserve for this decision. Hulls with a staged patch need no acknowledgement unless replaceStaged:true discards their staged patches. No wildcard. reset:true discards the prior draft. set_captain_orders authors captain policy. flight.emergencyPower:true gives 1.5× thrust with burnout risk. Omit escape heading for a body-clear departure. Optional strike coastSeconds and station brakeFirst add staging. Only capture-approach and ftl-transit are flight presets. Preview the expanded flight. draftId stays stable at this snapshot; edits apply in call order and invalidate validation."; },
          resultBytes: 16384, summary: result => draftSummary(result), get inputSchema() { return Commands.wireSchema(Commands.editForPhase(current)); },
          validate: args => {
            preflight(() => {
              Commands.validateEditPhase(args, current, snapshotId());
              Commands.validate(args, tools.draft_edit.inputSchema);
            });
          }, call: async (args, captainPrograms, batch) => {
            await api();
            rejectTerminal();
            if (batch?.encounterOrigin && !samePlanningRevision(batch.encounterOrigin)) throw staleEncounter();
            tools.draft_edit.validate(args);
            if (current.phase === "deployment") requireDeploymentStrategy();
            if (args.snapshotId !== snapshotId() || current.submitted || current.resolving)
              throw Object.assign(correctable("INVALID_COMMAND", "Stale or sealed snapshot."),
                { recovery: current.submitted || current.resolving ? "This boundary is sealed or resolving; return control. Edits require the next unsealed planning state." :
                  "Read situation and use its current snapshotId before editing." });
            const live = state.draft?.snapshotId === snapshotId() ? state.draft : null;
            const draftHash = batch?.draftHash;
            if (draftHash !== undefined && (live?.hash ?? null) !== draftHash)
              throw Object.assign(correctable("INVALID_COMMAND", "The draft changed since this staged edit was offered; nothing changed."),
                { issues: [{ code: "DRAFT_CHANGED", path: "draftHash" }],
                  correctiveCall: live ? { tool: "read_draft", arguments: { draftId: live.id, facet: "input" } } :
                    { tool: "situation", arguments: {} },
                  recovery: "Review the current draft and snapshot before staging a new edit." });
            if (args.draftId && args.draftId !== live?.id)
              throw Object.assign(correctable("INVALID_COMMAND", live ? "That draftId is not the current draft at this snapshot." :
                "That draftId belongs to an earlier boundary; this snapshot has no draft yet."),
                { issues: [{ code: "DRAFT_MISMATCH", path: "draftId", current: live ? { draftId: live.id, revision: live.revision ?? 1 } : null,
                  message: "Draft IDs are stable within one snapshot and change only for reset:true or a new boundary.",
                  recovery: live ? `Use draftId ${live.id}, or omit draftId to edit the current draft.` : "Omit draftId to start a draft at this snapshot." }],
                  correctiveCall: { tool: live ? "read_draft" : "situation",
                    arguments: live ? { draftId: live.id, facet: "input" } : {} } });
            const old = !args.reset ? live : null;
            const editedIds = batch ? batch.steps.flatMap(step => step.shipId ? [step.shipId] : []) :
              args.shipIds || (args.shipId ? [args.shipId] : []);
            if (editedIds.some(id => !current.own.some(s => s.id === id && s.alive) &&
                ![...(args.reconfigure || []), ...(old?.input.command?.reconfigure || []),
                  ...(batch?.steps.flatMap(step => step.reconfigure || []) || [])].some(op => op.kind === "separate" && op.childId === id)))
              throw Object.assign(correctable("INVALID_COMMAND", "Choose a surviving own ship or an explicitly staged separation child."),
                { issues: [{ path: "shipId", code: "INVALID_OWN_SHIP", alternatives: current.own.filter(s => s.alive).map(s => s.id),
                  message: "Ship is not editable at this boundary.", recovery: "Use inspect({kind:'ship'}) for stable IDs." }] });
            // plan replaces the whole fleet. A plan naming only already-staged ships, omitting others and falling below
            // both the staged spend and the allowance is a per-ship edit that would silently drop hardware.
            const keptIds = new Set((args.plan?.ships || []).map(ship => ship?.id));
            const stagedIds = new Set((old?.input.plan?.ships || []).map(ship => ship.id));
            const partial = old?.input.phase === "deployment" && Array.isArray(args.plan?.ships) &&
              [...keptIds].every(id => stagedIds.has(id));
            const commanderView = partial ? Play.commander(current) : null;
            const before = partial ? Play.assemblyBudget(commanderView, old.input.plan) : null;
            const after = partial ? Play.assemblyBudget(commanderView, args.plan) : null;
            const dropped = partial && Number.isFinite(after.spent) && Number.isFinite(before.spent) && after.spent < before.spent &&
              (!Number.isFinite(after.budget) || after.spent < after.budget) ?
              (old.input.plan?.ships || []).filter(ship => !keptIds.has(ship.id)) : [];
            if (dropped.length) {
              const recovery = `To edit one ship, read_draft({draftId:${JSON.stringify(old.id)},facet:"input"}), change that ship and resend every ship in plan.ships. ` +
                "To deliberately build a different fleet, send the complete plan with reset:true.";
              throw Object.assign(correctable("INVALID_COMMAND", `plan replaces the whole fleet: this plan omits staged ship${dropped.length > 1 ? "s" : ""} ` +
                `${dropped.slice(0, 8).map(ship => ship.id).join(", ")}${dropped.length > 8 ? ` +${dropped.length - 8}` : ""} (spend would fall from ${before.spent} to ${after.spent}). Nothing changed.`),
                { recovery, issues: [{ code: "PLAN_REPLACES_FLEET", path: "plan.ships", omitted: dropped.slice(0, 16).map(ship => ship.id),
                  ...(dropped.length > 16 ? { omittedCount: dropped.length } : {}), message: "plan.ships is the complete fleet, not a per-ship patch.", recovery }] });
            }
            const input = old?.input || (current.phase === "deployment" ? { phase: "deployment", plan: current.plan } :
              { phase: "orders", turn: current.turn, command: { duration: current.commandLimits?.defaultDuration || 600, groups: [] } });
            const compositionContext = { side: current.side, costs: current.costs,
              budget: current.rules.budget, phase: current.phase, submitted: current.submitted,
              time: current.time, bodies: current.bodies, rules: current.rules, own: current.own, gateways: current.gateways || [],
              wakeRules: current.wakeRules,
              systemDefaults: Game.defaultOrders(), filledDefaults: [] };
            let next;
            const programReport = batch?.programs.length ? { applied: [], ineligible: [], captainEffect: [] } : undefined;
            try { next = preflight(() => batch ? composeActions(input, batch, compositionContext, current.time, programReport) :
              Commands.compose(input, args, compositionContext)); }
            catch (error) {
              for (const issue of error.issues || []) {
                if (!batch?.changes || issue.code !== "ACKNOWLEDGEMENT_REPLACES_PATCH") continue;
                const blocked = new Set(issue.shipIds);
                const changes = batch.changes.flatMap(row => {
                  if (!row.hulls || !row.hulls.some(id => blocked.has(id))) return [row];
                  const accepted = row.hulls.filter(id => !blocked.has(id));
                  const affected = row.hulls.filter(id => blocked.has(id));
                  const actions = row.actions.filter(a => a.action !== "hold" && a.action !== "continue");
                  return [...(accepted.length ? [{ hulls: accepted, actions: row.actions }] : []),
                    ...(actions.length ? [{ hulls: affected, actions }] : [])];
                });
                delete issue.correctiveCall;
                delete issue.alternative;
                if (changes.length) issue.correctiveCall = { tool: "orders",
                  arguments: { snapshotId: snapshotId(), ...(old ? { draftId: old.id } : {}), stage: true, changes } };
                issue.recovery = error.recovery = "Nothing changed. Keep the staged orders and omit those hulls from hold or continue. " +
                  "To discard their patches, set replaceStaged:true on those hulls' hold or continue actions.";
              }
              throw error;
            }
            for (const [shipId, captain, extra] of captainPrograms || [])
              next = preflight(() => Commands.compose(next, { shipId,
                patch: { ...(extra || {}), ...(captain === undefined ? {} : { captain }) } }, compositionContext));
            if ((current.phase === "deployment") !== (next.phase === "deployment"))
              throw correctable("INVALID_COMMAND", "Deployment and planning edits cannot cross phases.");
            if (batch && next.command) checkStagedTaskGroups(current.own, next.command, batch.steps);
            // Fleet contact addresses on receiver designations become the receiver's own delivered ID when unambiguous;
            // the stored draft holds the resolved ID, so validation and sealing see exactly what applies.
            const designations = next.command ? commanderDesignations(Play.commander(current), next.command) : null;
            if (designations?.resolutions.length) next = { ...next, command: designations.command };
            const acknowledged = (batch?.steps || [args]).flatMap(step => [...step.continue || [], ...Commands.holdIds(step)]);
            const patternEdit = patternMetadata(old ?? live, next, current.patternInstances, acknowledged);
            if (batch?.encounterOrigin && patternEdit.unstagedPattern)
              throw Object.assign(correctable("INVALID_COMMAND", "The encounter edit would unstage the current pattern."),
                { issues: [{ code: "ENCOUNTER_DRAFT_CONFLICT", path: "optionId" }],
                  recovery: "Keep the pattern and choose different encounter hulls, or remove it explicitly before re-previewing." });
            next = patternEdit.input;
            const touched = [...new Set([...editedIds, ...(captainPrograms || []).map(([id]) => id),
              ...programReport?.applied || [], ...acknowledged])];
            const draft = { id: old?.id || crypto.randomUUID(), revision: (old?.revision ?? (old ? 1 : 0)) + 1,
              snapshotId: snapshotId(), input: next, valid: false, hash: hash(next),
              ...patternEdit.metadata,
              ...(old?.latestValidation ? { latestValidation: old.latestValidation } : {}),
              lastEdit: { tool: captainPrograms ? "edit_program" : batch?.encounterOrigin ? "stage_encounter" : batch ? "orders" : "assemble",
                fields: captainPrograms ? ["captain"] : [...new Set([...(programReport?.applied.length ? ["captain"] : []),
                  ...(batch?.steps || [args]).flatMap(step => [
                    ...Object.keys(step.patch || {}), ...Object.keys(step).filter(k => !["snapshotId", "draftId", "shipId", "shipIds", "patch"].includes(k)),
                  ])])].sort(),
                shipIds: touched.slice(0, 8), ...(touched.length > 8 ? { omittedShips: touched.length - 8 } : {}),
                ...(designations?.resolutions.length ? { resolvedDesignations: designations.resolutions.slice(0, 8)
                  .map(r => ({ shipId: r.shipId, path: r.path, from: r.from, to: r.to })) } : {}) } };
            if (next.phase === "deployment")
              draft.defaults = args.plan ? compositionContext.filledDefaults : old?.defaults || [];
            if (current.phase === "deployment") {
              draft.strategyId = state.deploymentStrategy.strategy.id;
              draft.assemblySequence = ++state.deploymentStrategy.sequence;
              state.deploymentStrategy.fleetFit = null;
            }
            state.draft = draft; state.lastRejection = null; await save();
            if (next.command && Number.isSafeInteger(current.boundaryRevision)) for (const ship of current.own) {
              const review = ship.captain?.watchReview;
              if (!["reviewing", "proposal"].includes(review?.status)) continue;
              const prior = old?.input?.command?.groups.find(g => g.shipIds.includes(ship.id));
              const edited = next.command.groups.find(g => g.shipIds.includes(ship.id));
              if (["captain", "briefing"].every(field => JSON.stringify(prior?.[field]) === JSON.stringify(edited?.[field]))) continue;
              const body = { shipId: ship.id, boundaryRevision: current.boundaryRevision };
              if (review.status === "proposal" && JSON.stringify(edited?.captain) === JSON.stringify(review.program))
                void api("watch-review", { ...body, decision: "applied" }).catch(() => {});
              else void api("watch-review-cancel", body).catch(() => {});
            }
            if (captainPrograms) await compileDraft(draft);
            const flightEdit = !captainPrograms && (batch?.steps || [args]).some(step => step.patch &&
              ["flightPreset", "flight"].some(k => step.patch[k] !== undefined));
            const ids = { draftId: draft.id, snapshotId: draft.snapshotId };
            const pendingShipIds = designations?.pendingShipIds || [];
            return { ...draftReport(draft), ...(flightEdit ? { flightOnly: flightOnlyReport(next.command, editedIds) } : {}),
              ...(patternEdit.unstagedPattern ? { unstagedPattern: patternEdit.unstagedPattern } : {}),
              ...(programReport ? { ...programReport, captainEffect: programReport.captainEffect.slice(0, 16),
                ...(programReport.applied.length > 16 ? { omittedEffects: programReport.applied.length - 16 } : {}),
                ...(programReport.ineligible.length ? { warning: "Some presets could not apply; inspect ineligible for each hull and its compatible presets." } : {}),
              } : {}),
              ...(designations?.resolutions.length || designations?.unresolved.length || pendingShipIds.length ? { designations: {
                ...(designations.resolutions.length ? { resolved: designations.resolutions.slice(0, 8) } : {}),
                ...(designations.unresolved.length ? { unresolved: designations.unresolved.slice(0, 8) } : {}),
                ...(pendingShipIds.length ? { pendingVerification: {
                  children: pendingShipIds.slice(0, 8).map(shipId => ({ shipId, code: "FLEET_DESIGNATION_PENDING_VERIFICATION" })),
                  ...(pendingShipIds.length > 8 ? { omittedChildren: pendingShipIds.length - 8 } : {}),
                  message: "Staged child addresses are unchanged. Delivery can only be checked on the post-split topology by validate_draft or preview_draft.",
                  next: checkedCall(tools, "validate_draft", ids),
                } } : {}) } } : {}),
              ...(live && live.id !== draft.id ? { newDraft: `reset:true replaced draft ${live.id} with new draft ${draft.id}; use the new draftId.` } :
                !live ? { newDraft: `Started draft ${draft.id}.` } : {}),
              ...(current.phase === "deployment" ? { validation: "required: this edit is not validated; the fleet-fit rationale must follow validation.",
                next: { tool: "validate_draft", ...ids, then: ["deployment_strategy stage:fleet_fit", "seal_draft"] } } : {}) };
          } },
        validate_draft: { mutating: false, get description() { return current?.phase === "deployment" ?
          "Read-only fleet draft validation. Correct blockers, record deployment_strategy stage:fleet_fit, then explicitly seal_draft. Installs nothing; detail:true expands diagnostics." :
          "Read-only whole-decision review of exact draft: blockers, coverage/unsealed state and conditional risks. detail:true expands the decision summary. Exact per-hull reviews and timelines: read_draft({draftId,facet:\"validation\"}). Zero blockers does not certify safety. Installs nothing: to retain untouched hulls, pass continueRest:true to seal_draft. Forecast exhaustion is not an ETA."; },
          resultBytes: 16384, summary: (result, budget = 16384) => draftSummary(result, result.strikeReview ? budget - 1024 : undefined),
          inputSchema: schema({ draftId: { type: "string" }, snapshotId: { type: "string" }, detail: { type: "boolean" } }, ["draftId", "snapshotId"]),
          call: async args => { Commands.validate(args, tools.validate_draft.inputSchema);
            const draft = await requireDraft(args);
            let proposal, origin;
            try { return await validateDraft(draft, { detail: args.detail === true,
              onForecast: (body, revision) => { if (body.phase === "orders") { proposal = body; origin = revision; } } }); }
            catch (error) {
              if (origin) await addRouteRepair(error, proposal, {}, origin);
              throw error;
            } } },
        concede: { mutating: true, completion: true,
          description: "Irreversibly concede at the current snapshotId. Use delivered evidence; a failed forecast does not rule out a viable route." +
            (experiment ? " Normal same-session debrief follows." : ""),
          inputSchema: schema({ snapshotId: { type: "string" } }, ["snapshotId"]),
          call: async args => {
            preflight(() => Commands.validate(args, tools.concede.inputSchema));
            if (args.snapshotId !== snapshotId() || current.resolving || current.phase === "complete")
              throw Object.assign(correctable("INVALID_COMMAND", "Concession requires the current non-resolving accepted boundary."),
                { recovery: "Read situation; wait if resolving, return for debrief if complete, otherwise reconsider concession at its current snapshotId." });
            return { ...await mutate("concede", { phase: current.phase, turn: current.turn }),
              decisionLifecycle: "Accepted concession; return control for offline debrief on the next invocation.",
              next: { action: "return-control", phase: "offline-debrief", tool: "debrief_request", when: "next-invocation" } };
          } },
        report_game_defect: { mutating: true, completion: true,
          description: "Report a game-breaking engine or tool defect, not a strategic setback. Save private evidence for the operator and stop both sides unfinished." +
            (experiment ? " Normal same-session debrief follows." : "") + " Repeats return the original receipt.",
          inputSchema: Defect.schema,
          call: async args => {
            const existing = await readJSON(file("defect-report.json"), true);
            if (!existing && committed && (committedSnapshot === snapshotId() || current.submitted || current.resolving || current.phase === "complete"))
              throw Object.assign(correctable("INVALID_COMMAND", "Defect reporting requires a newly delivered, unsealed boundary after this invocation's commit."),
                { issues: [{ code: "DEFECT_BOUNDARY", path: "boundary", phase: current.phase,
                  submitted: !!current.submitted, resolving: !!current.resolving,
                  sameCommittedSnapshot: committedSnapshot === snapshotId() }],
                  recovery: current.phase === "complete" ? experiment ? "Return control for same-session debrief; the match is complete." : "Return control; the match is complete." :
                    "Return control so the next invocation can deliver the next unsealed boundary, then call report_game_defect with summary, observed and expected. Do not retry the accepted commit." });
            defectReportAdmitted = true;
            const entry = await Defect.record(dir, player, args, { ...state, now: now() });
            gameplayStopped = true;
            state.terminalReason = "defect_reported"; state.matchStatus = "unfinished";
            await save();
            if (experiment && !await readJSON(file("debrief.json"), true)) {
              await strikeHistoryWrites;
              await prepareOwnCloseout(current, { terminalReason: "defect_reported", defectReport: entry.report });
            }
            if (state.toolFailure) {
              state.defectPriorFailure = state.toolFailure;
              delete state.toolFailure;
              await save();
            }
            return entry.receipt;
          } },
        seal_draft: { mutating: true, completion: true,
          summary: (result, budget) => result.draftId ? draftSummary(result, budget) : Play.situationSummary(result),
          get description() {
            if (current.phase === "deployment")
              return "Commit the exact validated fleet draftId/snapshotId after strategy/fleet_fit. validate:true validates first; optional hash pins the revision. Rejection installs nothing; acceptance ends deployment.";
            return "Seal draft; validate:true checks first. hold adds reserves; continueRest:true retains unaddressed hulls. First seal: briefAll or individual briefs and hypotheses. After material change revise or affirm hypothesesStill:true." +
              (patternPlanning ? " Briefs and unrelated holds preserve patterns. Participant holds can unstage without sealing." : "");
          },
          get inputSchema() { return Commands.wireSchema(schema({ draftId: { type: "string" }, snapshotId: { type: "string" }, hash: { type: "string" },
            validate: { type: "boolean" }, ...(current.phase === "planning" ? { ...commitFields,
              hold: reserve, continueRest: { const: true } } : {}) },
            ["draftId", "snapshotId"])); },
          call: async (args, revision) => {
            preflight(() => Commands.validate(args, tools.seal_draft.inputSchema));
            if (current.phase === "deployment") requireDeploymentStrategy();
            const amendHold = !!args.hold?.length,
              validate = args.validate === true || amendHold || args.continueRest === true || args.briefAll !== undefined;
            let draft = await requireDraft(args, !validate);
            if (revision && !sameOrdersRevision(revision)) throw changedBoundary();
            let commit, input = draft.input;
            let hold = [];
            if (amendHold) {
              const { unaddressed } = Commands.orderCoverage(current.own, { reconfigure: input.command.reconfigure }, current.time);
              hold = validateHoldHulls(args, unaddressed.map(s => s.shipId));
              input = preflight(() => Commands.compose(input, { hold: args.hold }));
            }
            const patternEdit = patternMetadata(draft, input, current.patternInstances, hold);
            input = patternEdit.input;
            const beforeContinue = input;
            if (args.continueRest) input = continueRemaining(input, patternEdit.unstagedPattern ? undefined : patternActors(draft));
            const addedContinue = input !== beforeContinue;
            const briefed = input.command && briefFleet(input.command, args.briefAll?.trim());
            const addedBrief = briefed !== input.command;
            if (addedBrief) input = { ...input, command: briefed };
            const amended = input !== draft.input;
            if (amended) {
              if (!patternEdit.unstagedPattern) commit = prepareCommit("seal_draft", { ...args, hash: draft.hash }, input, revision);
              const shipIds = [...hold,
                ...(addedContinue ? (input.command.continue || []).filter(id => !beforeContinue.command.continue?.includes(id)) : []),
                ...(addedBrief ? briefed.groups.filter(group => group.briefing === args.briefAll.trim()).flatMap(group => group.shipIds) : [])];
              draft = { id: draft.id, revision: (draft.revision ?? 1) + 1, snapshotId: draft.snapshotId, input, hash: hash(input), valid: false,
                ...patternEdit.metadata,
                lastEdit: { tool: "seal_draft", fields: [...(amendHold ? ["hold"] : []), ...(addedContinue ? ["continue"] : []),
                  ...(addedBrief ? ["briefing"] : [])],
                  shipIds: shipIds.slice(0, 8), omittedShips: Math.max(0, shipIds.length - 8) } };
              state.draft = draft; state.lastRejection = null;
              if (patternEdit.unstagedPattern) {
                await save();
                return { ...draftReport(draft), unstagedPattern: patternEdit.unstagedPattern, accepted: false, commitOccurred: false, sealed: false };
              }
            }
            if (draft.input.phase === "orders" && !commit)
              commit = prepareCommit("seal_draft", { ...args, hash: draft.hash }, draft.input, revision);
            if (validate) {
              if (!draft.valid || draft.validation?.hash !== hash(draft.input) || draft.validation.snapshotId !== snapshotId()) {
                let checked;
                let origin;
                try { checked = await validateDraft(draft, { onForecast: (_, revision) => { origin = revision; } }); }
                catch (error) {
                  if (commit && sameOrdersRevision(origin)) {
                    commit.command = briefFleet(withHypotheses(draft.input.command, args), args.briefAll?.trim());
                    await addRouteRepair(error, commit, args, origin);
                  }
                  throw error;
                }
                if (checked.valid !== true) return { ...checked, accepted: false, commitOccurred: false, sealed: false,
                  recovery: current.phase === "deployment" ? "Nothing was deployed. Correct the fleet with assemble at this snapshot, then seal_draft validate:true again." :
                    checked.byCode?.some(i => i.code === "SHIP_UNADDRESSED") ? `Nothing was sealed or installed. ${draftCoverageRecovery}` :
                      "Nothing was sealed or installed. Correct the reported hulls with orders stage:true at this draftId, then seal_draft validate:true again." };
              }
              const verified = ordersRevision(draft.snapshotId);
              draft = await requireDraft(amended ? { ...args, hash: draft.hash } : args, true);
              if (!sameOrdersRevision(verified)) throw changedBoundary();
            }
            if (draft.input.phase === "deployment") return mutate("deploy", { plan: draft.input.plan });
            // Text compilation can replace a staged program during validation.
            if (validate) commit = prepareCommit("seal_draft", { ...args, hash: draft.hash }, draft.input);
            return mutate("orders", commit, decisionNotesFrom(args), { expectedRevision: ordersRevision(draft.snapshotId) });
          } },
        ballistic_aim: { mutating: false, mutatingWhen: args => args?.stage === true,
          description: "Layer 0 boost/coast to a ranged contact, body offset or point. Choose arriveAt or coastSeconds. Terminal steering needs own range. stage:true drafts a solved flight without sealing.",
          summary: require("./agent-surface-format.cjs").ballisticPlotSummary,
          get inputSchema() { return Commands.wireSchema(schema({ snapshotId: { type: "string" },
            ...ballisticFields, stage: { type: "boolean" },
            lockCaptainFlight: { type: "boolean", description: "Lock through staged pass (default true)." } }, ["snapshotId", "shipId"])); },
          call: async args => {
            Commands.validate(args, tools.ballistic_aim.inputSchema);
            await api(); rejectTerminal();
            if (current.phase !== "planning" || current.submitted || current.resolving || args.snapshotId !== snapshotId())
              throw Object.assign(correctable("INVALID_COMMAND", "ballistic_aim needs the current unsealed planning snapshot."),
                { recovery: "Read situation; use its snapshotId and an own layer-0 shipId." });
            const { snapshotId: requestedSnapshot, stage, lockCaptainFlight = true, ...request } = args, origin = ordersRevision(requestedSnapshot);
            const result = await api("ballistic", { turn: current.turn, request });
            if (snapshotId() !== requestedSnapshot)
              throw correctable("STALE_PREVIEW", "The planning boundary changed; plot again from situation's current snapshotId.");
            if (stage && result.solved && lockCaptainFlight) result.flight.captainFlightLock = "until-pass";
            const staging = stage ? result.solved ?
              await stageBallisticPlot(result, [{ shipIds: [request.shipId], flight: result.flight }], origin) : { staged: false } : {};
            return { snapshotId: requestedSnapshot, ...result, ...staging, ordersIssued: false };
          } },
        coordinate_salvo: { mutating: false, mutatingWhen: args => args?.stage === true, resultBytes: 16384,
          description: "Coordinate arrival offsets and support. Omit arriveAt and coastSeconds to search within window. Breach: layer 1 to 0. Support keeps flight unless plotted. stage:true drafts a solved salvo without sealing.",
          summary: require("./agent-surface-format.cjs").ballisticPlotSummary,
          get inputSchema() { return Commands.wireSchema(schema({ snapshotId: { type: "string" },
            ...salvoFields, stage: { type: "boolean" },
            lockCaptainFlight: { type: "boolean", description: "Lock through staged passes (default true)." } }, ["snapshotId", ...Commands.coordinateSalvo.required])); },
          call: async args => {
            Commands.validate(args, tools.coordinate_salvo.inputSchema);
            await api(); rejectTerminal();
            if (current.phase !== "planning" || current.submitted || current.resolving || args.snapshotId !== snapshotId())
              throw Object.assign(correctable("INVALID_COMMAND", "coordinate_salvo needs the current unsealed planning snapshot."),
                { recovery: "Read situation and retry with its snapshotId, a delivered or public target, and own layer-0 or layer-1 breach hulls." });
            const { snapshotId: requestedSnapshot, stage, lockCaptainFlight = true, ...request } = args, origin = ordersRevision(requestedSnapshot);
            const result = await api("salvo", { turn: current.turn, request });
            if (snapshotId() !== requestedSnapshot)
              throw correctable("STALE_PREVIEW", "The planning boundary changed; coordinate again from the current situation.");
            if (stage && result.solved && lockCaptainFlight) for (const group of result.command.groups)
              if (group.flight) group.flight.captainFlightLock = "until-pass";
            const staging = stage ? result.solved ? await stageBallisticPlot(result, result.command.groups, origin) : { staged: false } : {};
            return { snapshotId: requestedSnapshot, ...result, ...staging, ordersIssued: false };
          } },
        continue_orders: { mutating: true, completion: true,
          summary: Play.situationSummary, resultBytes: 16384,
          description: "Retain standing orders fleetwide. First seal requires hypotheses and captain briefs even after clock expiry. After changes revise or affirm hypothesesStill:true. Use seal_draft for edits.",
          get inputSchema() {
            const rollout = modelRollout(current);
            return Commands.wireSchema(schema({ snapshotId: { type: "string" }, duration: rollout.duration,
              ...(rollout.continueWindows ? { continueWindows: rollout.continueWindows } : {}),
              ...commitFields, hold: reserve },
            ["snapshotId"])); },
          call: async (args, revision) => {
            preflight(() => Commands.validate(args, tools.continue_orders.inputSchema));
            await api();
            rejectTerminal();
            if (revision && !sameOrdersRevision(revision)) throw changedBoundary();
            if (current.phase !== "planning" || current.submitted || current.resolving || args.snapshotId !== snapshotId())
              throw Object.assign(correctable("INVALID_COMMAND", current.phase !== "planning" ? "continue_orders requires an unsealed planning boundary." :
                current.submitted || current.resolving ? "This boundary is already sealed or resolving." : "Stale snapshotId."),
                { recovery: current.submitted || current.resolving ? "Return control; continue at the next unsealed planning boundary." :
                  "Read situation and use its current snapshotId; continuations bind to the boundary you reviewed." });
            const live = state.draft?.snapshotId === snapshotId() ? state.draft : null;
            const staged = live?.input.command;
            if (staged && ((staged.groups || []).length || (staged.reconfigure || []).length ||
                staged.patternDetach || staged.patternStrike || staged.patternRecalls))
              throw Object.assign(correctable("INVALID_COMMAND", `Draft ${live.id} has staged edits at this snapshot; continue_orders would discard them.`),
                { issues: [{ code: "DRAFT_HAS_EDITS", path: "draftId", current: { draftId: live.id, revision: live.revision ?? 1 },
                  edits: (staged.groups || []).map(g => g.shipIds), reconfigureCount: staged.reconfigure?.length || 0,
                  message: "Explicit staged edits are never silently replaced.",
                  recovery: draftCoverageRecovery }],
                  recovery: `${draftCoverageRecovery} To discard the draft instead, use a staged fleet reset before continue_orders.` });
            const coverage = Commands.orderCoverage(current.own || [], {}, current.time);
            const ids = coverage.unaddressed.map(s => s.shipId), hold = validateHoldHulls(args, ids);
            if (!ids.length) throw Object.assign(correctable("INVALID_COMMAND", "No commandable own hull remains to continue."),
              { recovery: "Read situation; concede or return control if the match has ended for this fleet." });
            const input = { phase: "orders", turn: current.turn, command: { duration: args.duration ??
              Commands.forObservation(current).command.properties.duration.default,
              ...(args.continueWindows !== undefined ? { continueWindows: args.continueWindows } : {}),
              groups: [], continue: ids.filter(id => !hold.includes(id)), ...(hold.length ? Commands.normalizeHold({ hold: args.hold }) : {}) } };
            input.command = prepareCommit("continue_orders", args, input, revision).command;
            const draft = { id: crypto.randomUUID(), revision: 1, snapshotId: snapshotId(), input, valid: false, hash: hash(input),
              origin: "continue_orders" };
            state.draft = draft; state.lastRejection = null; await save();
            const checked = await validateDraft(draft);
            const losses = Play.lossesSinceBoundary(Play.commander(current));
            const warning = Play.underFireWithoutRange(Play.commander(current));
            if (checked.valid !== true) return { ...checked, commitOccurred: false,
              recovery: "Nothing was installed. Correct the reported hulls with orders stage:true at this draftId, then validate_draft and seal_draft." };
            const result = await mutate("orders", { turn: input.turn, command: input.command },
              decisionNotesFrom(args), { expectedRevision: ordersRevision(draft.snapshotId) });
            return { ...result, ...(warning ? { warning } : {}), ...(losses ? { lossesSinceBoundary: losses } : {}), reaffirmed: { continue: input.command.continue, hold, duration: input.command.duration,
              ...(input.command.continueWindows !== undefined ? { continueWindows: input.command.continueWindows } : {}),
              ...(checked.reflexGaps ? { reflexGaps: { blocking: false,
                warnings: Play.reflexWarnings(Play.commander(current)).map(({ code, shipIds }) => ({ code, shipIds })) } } : {}),
              ...(checked.warnings?.length ? { advisoryWarnings: checked.warnings.slice(0, 3).map(w => ({ code: w.code, shipIds: w.shipIds, message: w.message })) } : {}) } };
          } },
        preview_draft: { mutating: false, description: "Forecast draft or 1–4 branches. preview_encounter solves timed groups at public bodies or tracks. captureClockComparison: live vs draft pickup ETA. routeReview: blockers vs warnings, not seal validation. No proof of survival or impossibility. propulsionLoss assumes zero thrust, not damage. inspect_preview expands paths.",
          resultBytes: 16384,
          summary: Play.previewSummary,
          get inputSchema() { return Typed.wire(schema({ draftId: { type: "string" }, snapshotId: { type: "string" },
            shipId: { type: "string", description: "Lead with this own hull; history remains paged." },
            horizon: { type: "number", minimum: .05, maximum: 21600 },
            arriveBy: { type: "number", description: "Optional absolute match-second deadline; body approaches report rated/emergency feasibility against it." },
            approach: { ...schema({ shipIds: { type: "array", minItems: 1, maxItems: 8, uniqueItems: true,
              items: { type: "string", minLength: 1, maxLength: 256 } },
              bodyId: { type: "string", minLength: 1, maxLength: 256 }, contactId: { type: "string", minLength: 1, maxLength: 256 },
              rangeKm: { type: "number", minimum: 1, maximum: 2000 },
              toleranceSeconds: { type: "number", minimum: 0, maximum: 600 } }, ["shipIds"]),
              description: "Arrival check for one bodyId (surface standoff) or contactId (centre range). Defaults: 100 km, 5 s." },
            propulsionLoss: schema({ shipId: { type: "string" }, legIndex: { type: "integer", minimum: 0, maximum: 31,
              description: "Zero-based first forecast activation; already-active legs use the current pose. Omit for loss now." } },
              ["shipId"]),
            alternatives: { type: "array", minItems: 1, maxItems: 4, uniqueItems: true, items: { type: "string" },
              description: "Branch IDs from orders with stage:true and branch. All belong to this exact draft revision." } },
            ["draftId", "snapshotId", "horizon"])); },
          call: async args => {
            const draft = await requireDraft(args);
            if (draft.input.phase !== "orders") throw correctable("INVALID_COMMAND", "Forecasts require a planning draft.");
            const alternatives = args.alternatives?.map((id, i) => {
              const branch = [...forecastBranches.values()].find(row => row.branchId === id && row.base === draft);
              if (!branch) throw Object.assign(correctable("INVALID_COMMAND", "Unknown or stale forecast branch."),
                { issues: [{ code: "FORECAST_BRANCH", path: `input.alternatives[${i}]`,
                  alternatives: [...forecastBranches.values()].filter(row => row.base === draft).map(row => row.branchId) }],
                  recovery: "Stage the alternative at the exact current draftId with orders stage:true and branch, then use its branchId." });
              return { name: branch.name, command: branch.command };
            });
            if (args.approach && !!args.approach.bodyId === !!args.approach.contactId)
              throw correctable("INVALID_COMMAND", "approach requires exactly one public bodyId or receiver-delivered contactId.");
            const generation = ++previewGeneration;
            const ref = crypto.randomUUID(), attempt = { id: ref, status: "pending", completedForecast: false,
              snapshotId: draft.snapshotId, draftId: draft.id, revision: draft.revision ?? 1,
              horizon: args.horizon, startedAt: new Date(now()).toISOString() };
            previewsInFlight.add(ref);
            const stale = () => generation !== previewGeneration || !sameDraft(draft) || snapshotId() !== draft.snapshotId;
            const staleError = () => Object.assign(correctable("STALE_PREVIEW", "A newer forecast, draft or planning boundary superseded this forecast."),
              { recovery: "Read recovery_status and preview_draft for the current draftId and snapshotId." });
            const publishAttempt = update => {
              const publication = previewPublication.then(async () => {
                if (generation === previewGeneration) await atomicJSON(file("preview-request.json"), { ...attempt, ...update });
              });
              previewPublication = publication.catch(() => {}); return publication;
            };
            let result, stage = "request";
            try {
              await publishAttempt({});
              if (stale()) throw staleError();
              result = Commands.forecastResult(await api("preview", { turn: draft.input.turn, horizon: args.horizon,
                ...(args.arriveBy !== undefined ? { arriveBy: args.arriveBy } : {}),
                ...(args.propulsionLoss !== undefined ? { propulsionLoss: args.propulsionLoss } : {}),
                ...(alternatives ? { alternatives } : { command: draft.input.command }) }), current.time);
              stage = "publication";
              const publish = previewPublication.then(async () => {
                if (stale()) throw staleError();
                const candidate = file("preview-candidate.json");
                await atomicJSON(candidate, { id: ref, snapshotId: draft.snapshotId, draftId: draft.id,
                  revision: draft.revision ?? 1, approach: args.approach ?? null, result,
                  commands: alternatives ?? null });
                if (stale()) { await fs.unlink(candidate); throw staleError(); }
                try {
                  // Commit synchronously before another generation can interleave.
                  require("node:fs").renameSync(candidate, file("preview.json"));
                  await syncDirectory(path.dirname(candidate));
                } catch (error) { throw Object.assign(error, { hostFailure: true }); }
              });
              previewPublication = publish.catch(() => {});
              await publish;
              await publishAttempt({ status: "complete", completedForecast: true });
              if (stale()) throw staleError();
            } catch (error) {
              const status = stale() ? "superseded" : error.name === "AbortError" ? "interrupted" : "failed";
              const code = error.serverError?.code ?? error.code ?? error.name;
              const failure = { status, stage, errorCode: /^[A-Za-z0-9_-]{1,64}$/.test(code || "") ? code : "PREVIEW_UNAVAILABLE" };
              try { await publishAttempt(failure); }
              catch { error.previewStatusPublication = "failed"; }
              error.previewId = ref; error.previewAttempt = { ...attempt, ...failure };
              error.recovery = (error.recovery || "Retain the draft; this read-only forecast did not issue orders.") +
                " On the next permitted inspection, read recovery_status.previewAttempt or inspect_preview facet:status with this previewId.";
              throw error;
            } finally { previewsInFlight.delete(ref); }
            const previewView = Play.commander(current);
            const hasStrike = command => command?.groups?.some(g => (g.flight?.legs ?? [g.flight]).some(l => l?.mode === "strike"));
            const compact = (forecast, branch) => Play.compactAgentPreview(forecast,
              { command: branch && (hasStrike(branch) || hasStrike(draft.input.command)) ? branch : draft.input.command,
                view: previewView, approach: args.approach, shipId: args.shipId, terminalDecisions: true });
            if (!result.alternatives) {
              state.guidedReadiness = (result.paths || []).filter(p => p.captureApproach).slice(0, 16).map(p => ({
                shipId: p.id ?? p.shipId, bodyId: p.captureApproach.bodyId,
                eligibleAt: p.captureApproach.captureReady?.epoch ?? null,
                forecastAt: result.start ?? current.time, snapshotId: draft.snapshotId, draftHash: draft.hash }));
              await save();
            }
            const maneuverView = Play.commander(current);
            state.guidedManeuvers = (result.alternatives ? result.alternatives.flatMap(alternative => {
              const command = args.alternatives.find(a => a.name === alternative.name)?.command;
              return alternative.forecast && command ? Play.savedManeuvers(maneuverView, alternative.forecast, command,
                { draftHash: draft.hash, alternative: alternative.name }) : [];
            }) : Play.savedManeuvers(maneuverView, result, draft.input.command, { draftHash: draft.hash })).slice(0, 64);
            await save();
            const compared = result.alternatives ? Play.compactAgentPreview(result) : null;
            const comparison = compared && Play.previewComparison(compared, args.alternatives, Play.commander(current));
            if (!stale()) {
              state.savedPreview = { previewId: ref, snapshotId: draft.snapshotId, draftHash: draft.hash,
                scope: args.propulsionLoss ? "propulsion-loss-counterfactual" : "draft-command",
                horizonSeconds: args.horizon, from: result.start ?? current.time, through: result.end ?? current.time + args.horizon,
                assumptions: result.assumptions ?? null, shipIds: (result.paths || []).map(p => p.id ?? p.shipId),
                ...(alternatives ? { alternatives: alternatives.map(a => a.name) } : {}) };
              await save();
            }
            if (stale()) throw staleError();
            const coverage = Play.shieldCoverage(Play.commander(current), draft.input.command);
            const timelines = Play.shieldTimeline(Play.commander(current), draft.input.command);
            const defenceView = Play.commander(current), defenceWarnings = Play.defenceWarnings(defenceView, draft.input.command);
            const defenceShips = current.own.filter(s => s.alive !== false);
            const routeReview = !result.alternatives && !args.propulsionLoss && !draft.input.command.patternStrike &&
              result.validation?.routeReview;
            const publication = { previewId: ref, snapshotId: draft.snapshotId,
              ...(routeReview ? { routeReview: { ...routeReview,
                firstBlocker: draftRouteBlocker(routeReview.firstBlocker, draft) ?? routeReview.firstBlocker,
                scope: "Goal preview through the stated epoch; surface clearance uses its rollout window. Not a seal validation.",
              } } : {}),
              ...(coverage.length ? { shieldCoverage: { ships: [...coverage].sort((a, b) => b.uncoveredFireSeconds - a.uncoveredFireSeconds)
                .slice(0, 4), omittedShips: Math.max(0, coverage.length - 4),
                warnings: Play.shieldCoverageWarnings(coverage).map(w => ({ shipId: w.shipId, code: w.code, message: w.message })),
                tradeoff: "Open shields pass own pulses but leave hardware exposed; raised shields protect but can obstruct own fire. Validate also lists these per hull." } } : {}),
              ...(timelines.length ? { shieldTimeline: { rows: timelines.slice(0, 4).map(t => t.summary), omittedShips: Math.max(0, timelines.length - 4),
                warnings: Play.shieldTimelineWarnings(timelines).map(w => ({ shipId: w.shipId, code: w.code, message: w.message })),
                detail: "inspect kind:orders (or validate_draft detail:true) shieldTimeline: per-bank intervals, governing owner, overriding responses, charge", basis: timelines[0].basis } } : {}),
              ...(comparison ? { comparison } : {}),
              defence: { scope: "draft-command", rows: defenceShips.slice(0, 4)
                .map(s => Play.defenceSummary(defenceView, s, draft.input.command)),
              omittedShips: Math.max(0, defenceShips.length - 4),
              warnings: defenceWarnings.slice(0, 4), omittedWarnings: Math.max(0, defenceWarnings.length - 4),
              detail: "inspect officers defence; validate_draft lists all exposure warnings" },
              ...(result.alternatives ? { alternatives: result.alternatives.map(a => ({ name: a.name, ...(a.error ? {
                error: a.error, recovery: a.error.issues?.some(i => i.correctedFlight || i.alternativeFlight) ?
                  `Schema conflict, not a forecast: preview again with this alternative's flight replaced by issues[].${a.error.issues.some(i => i.correctedFlight) ? "correctedFlight" : "alternativeFlight"} (compatibleArgumentSets lists every profile).` :
                  "This bounded forecast failed, not every possible trajectory. Correct its reported fields or change the flight/horizon before another preview.",
              } : { forecast: compact(a.forecast, alternatives.find(x => x.name === a.name)?.command),
                ...(objective => objective ? { objective } : {})(Play.previewObjective(a.forecast, defenceView,
                  args.alternatives.find(x => x.name === a.name)?.command)) }) })) } :
                { forecast: compact(result), ...(objective => objective ? { objective } : {})(Play.previewObjective(result, defenceView, draft.input.command)) }),
              pathAccess: { tool: "inspect_preview", previewId: ref } };
            const summary = Play.previewSummary(publication);
            return { previewId: ref, snapshotId: draft.snapshotId, commitment: ledger(draft), ...(comparison ? { comparison } : {}), ...summary,
              ...(args.approach ? { approachPlot: publication.forecast?.approachPlot } : {}) };
          } },
        inspect_preview: { mutating: false, description: "Inspect a retained forecast by hull and facet. Use cursor for more; this does not recompute or alter orders.",
          resultBytes: 16384, inputSchema: schema({ previewId: { type: "string" }, shipId: { type: "string" },
            targetId: { type: "string", description: "Rescue facet only: inspect a named own rendezvous/transfer target." },
            facet: { type: "string", enum: ["route", "history", "propulsion-loss", "rescue", "coordination", "emissions", "status",
              "assumptions"] },
            name: { type: "string" }, cursor: { type: "integer", minimum: 0 } }, ["previewId"]),
          call: async args => {
            Commands.validate(args, tools.inspect_preview.inputSchema);
            if (args.facet === "status") {
              const attempt = await readJSON(file("preview-request.json"), true);
              if (attempt?.id === args.previewId) return { ...attempt,
                ...(attempt.status === "pending" && !previewsInFlight.has(attempt.id) ?
                  { status: "interrupted", completedForecast: false, storedStatus: "pending" } : {}) };
            }
            const saved = await readJSON(file("preview.json"), true);
            if (!saved || saved.id !== args.previewId) throw correctable("INVALID_COMMAND", "Unknown previewId; preview_draft creates the current forecast.");
            const attempt = await readJSON(file("preview-request.json"), true);
            if (attempt?.id === saved.id && attempt.status !== "complete")
              throw Object.assign(correctable("PREVIEW_UNAVAILABLE", "This forecast publication did not complete."),
                { previewId: saved.id, recovery: "Read recovery_status.previewAttempt; return control for any storage block. No geometry from an incomplete publication authorizes orders." });
            if (saved.draftId !== state.draft?.id || (saved.revision ?? 1) !== (state.draft.revision ?? 1) || saved.snapshotId !== snapshotId())
              throw Object.assign(correctable("STALE_PREVIEW", "This forecast belongs to an older draft or boundary."),
                { recovery: "Run preview_draft with the current draftId and snapshotId." });
            const alternative = saved.result.alternatives?.find(a => a.name === args.name);
            if (saved.result.alternatives && !alternative) throw Object.assign(correctable("INVALID_COMMAND", "Choose a named preview alternative."),
              { issues: [{ code: "PREVIEW_ALTERNATIVE", path: "name", alternatives: saved.result.alternatives.map(a => a.name),
                message: "Unknown or missing alternative name.", recovery: "Use one of the returned alternative names with this previewId." }] });
            if (alternative?.error) return { previewId: saved.id, snapshotId: saved.snapshotId, name: alternative.name,
              error: alternative.error, recovery: "This alternative's bounded forecast failed. Correct its reported fields or change the flight/horizon; failure does not prove physical impossibility." };
            const result = alternative ? alternative.forecast : saved.result;
            if (args.facet === "assumptions") {
              const command = saved.commands?.find(c => c.name === args.name)?.command ?? state.draft.input.command;
              const forecast = Play.compactAgentPreview(result, { command, view: Play.commander(current),
                approach: saved.approach });
              const rows = require("./agent-surface-format.cjs").assumptionCatalogue({ result, forecast });
              const cursor = args.cursor || 0;
              return { previewId: saved.id, facet: "assumptions", rows: rows.slice(cursor, cursor + 6), total: rows.length,
                next: cursor + 6 < rows.length ? { tool: "inspect_preview",
                  arguments: { previewId: saved.id, facet: "assumptions", cursor: cursor + 6,
                    ...(args.name ? { name: args.name } : {}) } } : null };
            }
            if (args.facet === "status") return { id: saved.id, status: "complete", completedForecast: true,
              draftId: saved.draftId, revision: saved.revision, snapshotId: saved.snapshotId };
            if (args.facet === "coordination") {
              const command = saved.commands?.find(c => c.name === args.name)?.command ?? state.draft.input.command;
              const view = Play.commander(current), projected = command.reconfigure?.length ?
                { ...view, own: Commands.projectTopology(view.own, command) } : view;
              const full = Play.coordinationSummary(view, result, command,
                { cursor: args.shipId ? 0 : args.cursor || 0, limit: 3, shipId: args.shipId, terminalDecisions: true });
              const bounded = Play.previewSummary({ previewId: saved.id, snapshotId: saved.snapshotId,
                name: args.name, forecast: { coordinationSummary: full } });
              const path = result.paths?.find(p => (p.id || p.shipId) === args.shipId);
              const ship = projected.own.find(s => s.id === args.shipId);
              if (args.shipId && (!path || !ship))
                throw correctable("INVALID_COMMAND", "Choose a projected own ship ID from this preview.");
              return { previewId: saved.id, snapshotId: saved.snapshotId,
                objective: bounded.objective, rows: bounded.decisionRoutes, total: full.total,
                nextCursor: (args.cursor || 0) + bounded.decisionRoutes.length < full.total ?
                  (args.cursor || 0) + bounded.decisionRoutes.length : null,
                scope: bounded.scope,
                detail: "Select shipId with facet:history for full retained route details.",
                ...(args.shipId ? { report: Play.hullDecisionReport(projected, ship, command,
                  { draft: state.draft, alternative: args.name }, path, full.rows[0]) } :
                  saved.approach ? { approachPlot: Play.payloadApproach(view, result, saved.approach, command) } : {}) };
            }
            if (!args.shipId && args.facet === "rescue") return { snapshotId: saved.snapshotId,
              ships: [...new Set((result.rescueReadiness || []).map(r => r.shipId))] };
            if (!args.shipId) return { snapshotId: saved.snapshotId, ships: (result.paths || [])
              .filter(p =>
                args.facet === "emissions" ? !!p.payloadEmissions :
                args.facet !== "propulsion-loss" || p.propulsionLoss).map(p => p.id || p.shipId) };
            const p = result.paths.find(p => (p.id || p.shipId) === args.shipId);
            if (args.facet === "rescue") {
              const rows = (result.rescueReadiness || []).filter(row => row.shipId === args.shipId &&
                (!args.targetId || row.targetId === args.targetId));
              if (!rows.length) throw Object.assign(correctable("INVALID_COMMAND", "This hull has no friendly rescue request in this preview."),
                { recovery: "Preview an authored friendly rendezvous or dock, then inspect facet:rescue." });
              const displayed = rows.slice(0, 4), offset = args.cursor || 0,
                history = (p?.dockingHistory || []).filter(row => !args.targetId || row.targetId === args.targetId), samples = [];
              for (const sample of history.slice(offset, offset + 12)) {
                samples.push(sample);
                if (Buffer.byteLength(JSON.stringify({ rows: displayed, samples })) > 12000 && samples.length > 1) { samples.pop(); break; }
              }
              return { snapshotId: saved.snapshotId, rows: displayed, totalRows: rows.length,
                omittedRows: Math.max(0, rows.length - displayed.length),
                detail: "Select targetId for an omitted rescue row; cursor pages its exact retained docking history.",
                samples, totalSamples: history.length,
                omittedSamples: p?.dockingHistoryOmitted || 0,
                next: offset + samples.length < history.length ? { ...args, cursor: offset + samples.length } : null };
            }
            if (!p) throw Object.assign(correctable("INVALID_COMMAND", "Choose a ship ID from this preview."),
              { issues: [{ code: "PREVIEW_SHIP", path: "shipId", alternatives: result.paths.map(p => p.id || p.shipId),
                message: "Ship is not in this forecast.", recovery: "Call inspect_preview with this previewId/name and no shipId for its index." }] });
            if (args.targetId) throw correctable("INVALID_COMMAND", "targetId applies only to facet:rescue.");
            if (args.facet === "emissions") {
              const emissions = p.payloadEmissions, offset = args.cursor || 0;
              if (!emissions) throw correctable("INVALID_COMMAND", "No own emission forecast for this hull; preview a surviving own hull.");
              return { shipId: args.shipId, snapshotId: saved.snapshotId,
                ...Object.fromEntries(Object.entries(emissions).filter(([key]) => key !== "rows")),
                rows: emissions.rows.slice(offset, offset + 1),
                next: offset + 1 < emissions.rows.length ? { ...args, cursor: offset + 1 } : null };
            }
            const path = args.facet === "propulsion-loss" ? p.propulsionLoss : p;
            if (!path) throw Object.assign(correctable("INVALID_COMMAND", "This preview has no propulsion-loss forecast for the selected hull."),
              { issues: [{ code: "PREVIEW_PROPULSION_LOSS_UNAVAILABLE", path: "facet",
                recovery: "Run preview_draft with propulsionLoss:{shipId,legIndex?}, then inspect this facet using its previewId." }] });
            const offset = args.cursor || 0, points = (path.points || []).slice(offset, offset + 24);
            const command = saved.commands?.find(c => c.name === args.name)?.command ?? state.draft.input.command;
            const view = Play.commander(current), projected = command.reconfigure?.length ?
              { ...view, own: Commands.projectTopology(view.own, command) } : view;
            const safety = Play.routeSafety(projected, path, command);
            if (!args.facet || args.facet === "route") {
              const coordination = Play.coordinationSummary(view, result, command, { shipId: args.shipId, terminalDecisions: true });
              const summary = Play.previewSummary({ previewId: saved.id, snapshotId: saved.snapshotId,
                name: args.name, forecast: { coordinationSummary: coordination } });
              return { previewId: saved.id, snapshotId: saved.snapshotId, objective: summary.objective,
                decisionRoutes: summary.decisionRoutes, scope: summary.scope,
                report: Play.hullDecisionReport(projected, projected.own.find(s => s.id === args.shipId), command,
                  { draft: state.draft, alternative: args.name }, path, coordination.rows[0]),
                history: { ...args, facet: "history", cursor: 0 },
                ...(path.payloadEmissions ? { emissions: { ...args, facet: "emissions", cursor: 0 } } : {}),
                ...(path.propulsionLoss ? { propulsionLoss: { ...args, facet: "propulsion-loss", cursor: 0 } } : {}),
                ...(result.rescueReadiness?.some(row => row.shipId === args.shipId) ?
                  { rescue: { ...args, facet: "rescue", cursor: 0 } } : {}) };
            }
            return { ...Object.fromEntries(Object.entries(path).filter(([key]) => !["points", "propulsionLoss", "dockingHistory", "payloadEmissions"].includes(key))),
              ...(path.terminalReadiness ? { previewId: saved.id, snapshotId: saved.snapshotId, ...(args.name ? { name: args.name } : {}) } : {}),
              collision: safety.clearance.status === "impact" ? true :
                ["unassessed", "unresolved"].includes(safety.clearance.status) ? null : false,
              routeSafety: safety,
              ...(path.payloadEmissions ? { emissions: { tool: "inspect_preview", previewId: saved.id,
                shipId: args.shipId, facet: "emissions", ...(args.name ? { name: args.name } : {}) } } : {}),
              ...(args.facet !== "propulsion-loss" && result.rescueReadiness?.some(row => row.shipId === args.shipId) ?
                { rescue: { tool: "inspect_preview", previewId: saved.id, shipId: args.shipId,
                  ...(args.name ? { name: args.name } : {}), facet: "rescue" } } : {}),
              ...(path.propulsionLoss ? { propulsionLoss: Object.fromEntries(Object.entries(path.propulsionLoss).filter(([key]) => key !== "points")) } : {}),
              points, next: offset + points.length < (path.points?.length || 0) ? { ...args, cursor: offset + points.length } : null };
          } },
        recovery_status: { mutating: false, resultBytes: 16384, description: "Read receipts, rejected commands, retained captainRejection and your deploymentPlan during play.",
          inputSchema: schema(), call: async () => ({ receipt: state.lastReceipt || null, rejected: state.lastRejection || null,
            captainRejection: state.lastCaptainRejection || null,
            previewAttempt: await (async () => {
              const attempt = await readJSON(file("preview-request.json"), true), retained = await readJSON(file("preview.json"), true);
              return { ...(attempt || { status: "none" }),
                ...(attempt?.status === "pending" && !previewsInFlight.has(attempt.id) ?
                  { status: "interrupted", storedStatus: "pending", completedForecast: false } : {}),
                retainedForecast: retained && (retained.id !== attempt?.id || attempt?.status === "complete") ? { previewId: retained.id, draftId: retained.draftId,
                  revision: retained.revision, snapshotId: retained.snapshotId } : null };
            })(),
            ...(Play.unsealedDecision(Play.commander(current), { draft: state.draft,
              decisionEnded: ["PLAYER_INCOMPLETE", "PROVIDER_REFUSAL"].includes(state.lastError?.code), acceptedTurn: state.lastReceipt?.turn, pendingMutation: !!state.pending }) ?
              { mustSee: Play.unsealedDecision(Play.commander(current), { draft: state.draft,
                decisionEnded: ["PLAYER_INCOMPLETE", "PROVIDER_REFUSAL"].includes(state.lastError?.code), acceptedTurn: state.lastReceipt?.turn, pendingMutation: !!state.pending }) } : {}),
            ...(current.phase === "deployment" ? { deploymentStrategy: strategyReport() } : {}),
            ...(current.phase !== "deployment" && (state.deploymentStrategy?.strategy || state.planNotes) ? { deploymentPlan: {
              strategy: state.deploymentStrategy?.strategy, fleetFit: state.deploymentStrategy?.fleetFit,
              ...(state.planNotes ? { recentNotes: state.planNotes } : {}) } } : {}),
            draft: state.draft ? { id: state.draft.id, revision: state.draft.revision ?? 1, snapshotId: state.draft.snapshotId, hash: state.draft.hash,
              valid: state.draft.valid, phase: state.draft.input.phase, turn: state.draft.input.turn } : null }) },
        read_draft: { mutating: false, description: current.phase === "deployment" ?
          "Read durable draft summary, exact input/plan or validation diagnostics by draftId and optional stable shipId. Corrected edits and errors survive compaction/reconnect." :
          "Read durable draft by draftId/shipId. effective-orders requires shipId: paged module owners/missions, retained overrides, exact reflex writes, resume behaviour and standing-to-draft changes. Follow next; revision fences edits. Errors survive reconnect.",
          summary: (result, budget = 16384) => result.strikeReview ? draftSummary(result, budget - 1024) : {},
          resultBytes: 16384, inputSchema: schema({ draftId: { type: "string" }, shipId: { type: "string" },
            facet: { type: "string", enum: current.phase === "deployment" ? ["summary", "input", "validation", "plan"] :
              ["summary", "input", "validation", "plan", "effective-orders"] },
            ...(current.phase === "deployment" ? {} : { cursor: { type: "integer", minimum: 0 }, revision: { type: "integer", minimum: 1 } }) }),
          call: async (args = {}) => {
            const draft = state.draft;
            if (!draft) return { draft: null };
            if (args.draftId && args.draftId !== draft.id) throw Object.assign(correctable("INVALID_COMMAND", "That draftId is not the stored draft."),
              { recovery: `Use draftId ${draft.id} (revision ${draft.revision ?? 1}); it stays stable across edits at snapshot ${draft.snapshotId}.` });
            if (args.facet === "effective-orders") {
              if (args.revision !== undefined && args.revision !== (draft.revision ?? 1))
                throw Object.assign(correctable("INVALID_COMMAND", "The draft changed during effective-order paging."),
                  { recovery: "Reopen read_draft({shipId,facet:'effective-orders',cursor:0}) for the current revision." });
              if (!args.shipId || draft.input.phase === "deployment")
                throw Object.assign(correctable("INVALID_COMMAND", "effective-orders needs a current own shipId in planning."),
                  { recovery: "Use read_draft({shipId,facet:'effective-orders'}) after deployment, or inspect the assembly input." });
              const result = Play.inspect(Play.commander(current), { kind: "orders", id: args.shipId,
                facet: "effective-orders", cursor: args.cursor || 0 }, { command: draft.input.command });
              return { ...result, draftId: draft.id, revision: draft.revision ?? 1,
                staleDraft: draft.snapshotId !== result.snapshotId,
                next: result.next ? { draftId: draft.id, revision: draft.revision ?? 1, shipId: args.shipId, facet: "effective-orders", cursor: result.next.cursor } : null };
            }
            if (args.facet === "validation") return { ...draftReport(draft), validation: draft.validation ?? null, review: draft.review ?? null,
              rejected: state.lastRejection ?? null };
            if (args.facet === "input" || args.facet === "plan") {
              if (args.revision !== undefined && args.revision !== (draft.revision ?? 1))
                throw Object.assign(correctable("INVALID_COMMAND", "The requested draft input revision is no longer current."),
                  { issues: [{ code: "DRAFT_CHANGED", path: "revision" }],
                    recovery: "Read the current draft input without a revision before staging any change." });
              if (!args.shipId) return { draftId: draft.id, snapshotId: draft.snapshotId, input: draft.input };
              const ids = [...new Set(draft.input.phase === "deployment" ? draft.input.plan.ships.map(s => s.id) :
                [...current.own.map(s => s.id), ...(draft.input.command.groups || []).flatMap(g => g.shipIds),
                  ...(draft.input.command.reconfigure || []).filter(op => op.kind === "separate").map(op => op.childId)])];
              if (!ids.includes(args.shipId)) throw Object.assign(correctable("INVALID_COMMAND", "Unknown shipId in this draft or current own fleet."),
                { issues: [{ code: "DRAFT_SHIP", path: "shipId", alternatives: ids,
                  message: "An unknown hull is not an unchanged own ship.", recovery: "Use a listed own/proposal ship ID, or omit shipId to inspect the exact draft." }] });
              const selected = draft.input.phase === "deployment" ? draft.input.plan?.ships?.find(s => s.id === args.shipId) :
                draft.input.command?.groups?.find(g => g.shipIds.includes(args.shipId));
              const continued = draft.input.command?.continue?.includes(args.shipId) || false;
              const held = draft.input.command?.hold?.includes(args.shipId) || false;
              return { draftId: draft.id, snapshotId: draft.snapshotId, shipId: args.shipId, patch: selected ?? null,
                continued, held, meaning: selected ? "Exact staged fields; omitted fields retain standing orders." :
                  held ? "Explicit deliberate reserve; standing orders and clocks retained." :
                  continued ? "Explicit continue acknowledgement; standing orders and clocks retained." :
                    "Unaddressed: stage a patch or explicit continue before sealing." };
            }
            return draftReport(draft);
          } },
      };
      if (!closing) {
        const editCaptainDraft = tools.draft_edit.call;
        tools.set_captain_orders = {
          mutating: true,
          description: "Brief hulls/groups: {ships,snapshotId,briefing,preset?,params?}. Give intent, tactics, SA/watch sectors, ROE/withdrawal; ask captains to report delivered evidence for or against your hypotheses. Briefing preserves programs and grants no authority. Captain programs; hold-station also drafts ordinary station flight/systems. Other flight presets use draft_edit patch.flightPreset. Instant no-model contingency: {ships,snapshotId,responses:[{id:'reserve',when:'shield-low',shieldBelow:.3,description,orders:{moduleMissions:{SHIELD_ID:{strategy:'steady'}}}}]} with orders/preset/options/wakeWhen omitted is a deterministic reflex-only program, ready immediately; it changes only the named fields when its trigger fires and leaves flight, capture and other schedules (get_rules topic:officers). mode:'hold' explicitly opts out of model captains. " +
            "Text orders: verbatim prose for explicit own ships. Minimal: {ships,orders,snapshotId}; start asynchronous planning compilation (150s wall budget, zero simulated time). validate_draft reports progress or adopts the recorded compiled program. Pending/failed prose cannot seal; installed flight/systems/reflexes remain the fallback. Default authority is full own-hull control within your intent; explicit authority narrows it. Options {id,label,chooseWhen,action:<template>} or {id,label,chooseWhen,change:<concrete orders>} are optional. " +
            "Compose 1–4 disjoint deterministic presets with preset:['hold-site','range-the-shooter'],params:{'range-the-shooter':{duration:10}}. One flight/shield/sensor writer per program; conflicts return correctiveCall. Effective/default parameters and installed/staged ownership are on inspect officers policy. " +
            "Opt-in depletion-under-fire(depletion:{windowSeconds,minReceipts,minFireSeconds,moduleLosses,shieldBelow,shieldBasis},power,duration,cooldown,maxCount,allowFlightChange,whileExtracting) uses observed own losses or shield reserve AND received-fire receipt span; no opt-in means no depletion escape. It retains finite flight authority, body/objective admission and saved-flight restore; capture departure requires explicit permission. CURRENT joins recorded delayed candidates, current owners, schema suspensions and their replacement recovery. " +
            "Instant deterministic presets (omit orders): clear-fire-lane(power,maxSeconds,cooldown,maxCount,allowFlightChange), launch-on-threat(protectedIds,point?,rangeKm,maxAgeSeconds,horizon,fuseRadius?,fuseMaxSigma?,fuseMaxAge?,allowFlightChange), range-the-shooter(duration,duty,width,active,groupIds,reacquire,maxWidth,cooldown,maxCount) temporarily replaces the selected group's cue and schedule, including manual settings, without changing independent groups (default cooldown 30s; maxCount:null is unlimited); payload-defense(band,minConfidence,rangeKm,maxAgeSeconds,minClosingKmS,ttcaSeconds,missKm,uncertaintySigma,laser,shield,evade,power,evadeSeconds,duration,urgentThreatFallback), steady-shield(maxAgeSeconds,rangeKm,duration) for laserless hulls. payload-defense prioritizes qualifying threats unless urgentThreatFallback:true appends them; laser:false leaves lasers alone. Shields stop pulses, not blast. Receiver-local only; active capture never sidesteps and bearing-only strikes wait for range. Authorized captain writes can replace prior commander settings. Preserve settings by limiting delegated authority or choosing responses that do not write those settings. Rehearsal shows the proposed writes and physical gates. Removing ranging does not disable native sensor auto. " +
            "Templates bind delivered hooks at review: evade(from:nearestContact|contact:<id>|bearing:incoming), break-off(to:point:<id>|body:<id>), resume-capture(site:current|body:<id>), abandon-capture, hold-fire, weapons-free(targets:auto|contact:<id>), shield-schedule(preset:alternate-pairs|all-on|facing:incoming), sensor(mode), rejoin(ship), screen(ship,rangeKm), orbit, intercept, tail, point. Missing hooks omit options with audit reasons. " +
            "hold-station params:{bodyId|friendlyId,offset:{x,y},priority?:time-to-impact|nearest|threat-utility}: ordinary station flight, auto lasers and shields sync-open with lasers even under fire (steady without lasers); no shield-on-fire closure. Omit orders for no model compile. " +
            "Presets: excavate-under-fire(bodyId?), escort(friendlyId), strike(contactId), picket(point?|bodyId?), hold-and-defend(point?|bodyId?), withdraw(point|bodyId), sustained-cover(point?|bodyId?,shieldFraction:.3,reserveSeconds:30,clearSeconds:30,resume:false), evade-and-shield(bodyId?,shieldFraction:.3), shield-on-fire(clearSeconds:30; shield+laser), hold-site(shieldFraction:.3,shieldBasis:lowest,clearSeconds:30; shield). Both face all known-width banks toward fresh own received fire (facing:'keep' opts out), sync-open on armed hulls; quiet restores exact prior settings; no flight/capture change or model. " +
            "evade-and-shield with orders omitted is a deterministic no-model program that is ready immediately (no compile wake): shields face received beams and the hull withdraws on the first body-clear escape. Lists over several ships apply to hulls with the needed hardware and report the others as ineligible (they keep their orders). " +
            "Shield recharge resumes 30 simulated seconds after each module's last absorbed hit, then 12/s up to 130. clearSeconds/cooldownSeconds are response timers, not proof of recovered charge; inspect resources for recharge resumesAt. " +
            "Commander entries override matching compiled IDs. wakeWhen {id,condition,authority?} wakes the captain; text conditions ask yes/no. Set watch.decisionSeconds to 15–600s for routine reviews; material triggers can review sooner. MD-1 defaults to 10 calls per hull per own turn, with 3 protected via watch.reserveDecisions and watch.reserveSignals. Ready structured Luna wakes do not require remaining MD-1 calls. " +
            "chooseWhen is model judgment, not a hard predicate; infeasible fire options are withheld. excavate-under-fire/hold-and-defend preserve flight/capture by default. sustained-cover faces received beams and withdraws before projected reserve exhaustion, optionally resuming after clearSeconds without received fire. " +
            "responses [{id,when,shieldBelow?|secondsToEmpty?|coverageBelow?|minHpLoss?,description,orders,rearm?,revert?}] run without models. shield-low uses own shieldBelow, re-arming five percentage points above it on the same basis. rearm:{shieldAtLeast:.6,shieldBasis:'aggregate',cooldownSeconds:30} replaces that gate: shield recovery must clear then cross; all gates hold, cooldown alone permits repeats while low. Re-arming does not restore schedules. shield-draining uses measured secondsToEmpty; coverage-loss uses coverageBelow while under recent own received pressure. incoming-beams uses newly delivered beams; damage uses new own HP loss. Inspect officers policy for exact effects and orders facet:schedules for effective per-module owners, phase, trigger overrides and recovery. " +
            "Latency: responses act at the next review (reflex); warm Decision-1 ~0.3–1 s wall, 0 s simulated; captain 25–60 s wall. Simulation pauses meanwhile. Captain tools cost5 simulated seconds per round (parallel calls count once), maximum10 rounds; default per-hull rolling60s wake lanes are routine1/urgent2; planning compilation is separate. Standing orders run meanwhile; failures/suppressed wakes appear in captain-timeline. " +
            "Any response may add revert:{afterSeconds,orders:{systems|moduleMissions}} applied after that many seconds without received beams; restoration and re-arming are independent. " +
            "With several ships, moduleMissions may name every listed hull's modules: each hull keeps only its own (moduleProjection reports drops). " +
            "ships may include a separation childId staged in this draft (reconfigure separate); responses/deterministic presets install at the split epoch; prose orders wait for the next boundary. " +
            "Briefing alone edits text; policy changes replace the program. validate_draft warns about removed options/wakes/responses. " +
            "Edits only the durable draft: validate_draft then seal_draft installs; unpatched orders/clocks stay unchanged. Inspect officers facet:policy for exact installed/draft triggers, effects, preserved fields and sources.",
          inputSchema: Commands.setCaptainOrders, resultBytes: 16384, summary: result => draftSummary(result),
          validate: args => { try { Commands.validate(args, Commands.setCaptainOrders); } catch (error) {
            // Typed params rejections name only the union of fields; add this preset's accepted params and inference.
            const usage = require("./captain-orders.js").presetUsage(args?.preset);
            for (const issue of usage && error.issues || []) if (/^input\.params\b/.test(issue.path || "")) {
              issue.message = `${issue.message.replace(/ Allowed: [^.]*\./, "")} ${usage}`;
              issue.recovery = "Use only this preset's params listed in the message; the previous draft is unchanged.";
            }
            throw error;
          } },
          call: async args => {
            tools.set_captain_orders.validate(args);
            if (current.phase !== "planning")
              throw Object.assign(correctable("INVALID_COMMAND", "Captain orders require an unsealed planning boundary."),
                { recovery: "Finish deployment first; use set_captain_orders at the next planning snapshot." });
            // A hull lacking hardware a preset needs is skipped and reported (it keeps its existing program);
            // eligible hulls receive the orders. Any other program error still rejects the whole call.
            const ineligible = [], Orders = require("./captain-orders.js");
            const briefingOnly = args.briefing !== undefined &&
              Object.keys(args).every(key => ["ships", "snapshotId", "draftId", "briefing"].includes(key));
            // Compile against this draft's ordered boundary inventory; installation waits for seal.
            const liveDraft = state.draft?.snapshotId === snapshotId() && (!args.draftId || args.draftId === state.draft.id) ? state.draft : null;
            const staged = (liveDraft?.input?.command?.reconfigure || []).filter(op => op.kind === "separate" && op.childId);
            const boundaryOwn = Commands.projectTopology(current.own, liveDraft?.input?.command);
            const hullFor = id => {
              let ship = boundaryOwn.find(s => s.id === id && s.alive && s.inventory?.some(m => m.hp > 0));
              if (!ship) return null;
              const group = liveDraft?.input.command?.groups?.findLast(g => g.shipIds?.includes(id) && (g.captain || g.briefing));
              if (group && !briefingOnly) {
                const { program, directive } = Commands.effectiveCaptainDirective(ship, group, current.time);
                ship = { ...ship, captain: { ...ship.captain, program, fleetDirective: directive } };
              }
              const op = staged.find(o => o.childId === id);
              return op ? { ...ship, stagedChild: { parentId: op.shipId, sealedSplit: true } } : ship;
            };
            const hulls = args.ships.map(id => {
              const ship = hullFor(id);
              if (!ship) throw Object.assign(correctable("INVALID_COMMAND", "Choose a surviving own ship ID or a separation child staged in this draft."),
                { issues: [{ path: "ships", shipId: id, code: "INVALID_OWN_SHIP",
                  alternatives: [...current.own.filter(s => s.alive).map(s => s.id), ...staged.map(o => o.childId)],
                  recovery: "Use a surviving own ID from inspect({kind:'ship'}). For a planned split child, first stage draft_edit reconfigure:[{kind:'separate',shipId,childId,moduleIds}] in this draft, then call set_captain_orders with that childId and the same draftId." }] });
              if (!briefingOnly && ship.stagedChild && Orders.needsCompile(preflight(() => Orders.compile(args, ship))))
                throw Object.assign(correctable("INVALID_COMMAND", `${id} is a separation child staged in this draft: prose orders compile only for an existing hull.`), {
                  issues: [{ path: "orders", shipId: id, code: "CAPTAIN_CHILD_PROSE",
                    recovery: `Omit orders and give ${id} responses or a deterministic preset (evade-and-shield, shield-on-fire, hold-site) now; they install at the split. Add prose orders at the next boundary.` }] });
              return ship;
            });
            if (briefingOnly) {
              const { ships, briefing, ...draft } = args;
              if (!briefing.trim()) throw correctable("INVALID_COMMAND", "Captain briefing must be nonblank.");
              return editCaptainDraft(draft, ships.map(id => [id, undefined, { briefing }]));
            }
            preflight(() => Orders.coordinatePreserveWorker(args, hulls));
            // moduleMissions may be keyed by any listed hull's modules; each hull takes only its own entries.
            const ownedBy = new Map(hulls.flatMap(ship => (ship.inventory || []).map(m => [m.id, ship.id])));
            const unknownModules = Orders.moduleMissionKeys(args).filter(id => !ownedBy.has(id));
            if (unknownModules.length) {
              const owner = id => boundaryOwn.find(s => (s.inventory || []).some(m => m.id === id))?.id;
              throw Object.assign(correctable("INVALID_COMMAND", `moduleMissions name modules no listed hull owns: ${unknownModules.slice(0, 8).join(", ")}.`), {
                issues: unknownModules.slice(0, 16).map(moduleId => ({ path: "moduleMissions", moduleId, code: "MODULE_NOT_LISTED",
                  ...(owner(moduleId) ? { ownerId: owner(moduleId) } : {}),
                  recovery: owner(moduleId) ? `Add ${owner(moduleId)} to ships, or remove ${moduleId}.` :
                    `Use inspect({kind:'modules',id:${JSON.stringify(args.ships[0])},facet:'full'}) for physical owned IDs, then replace or remove ${moduleId}; module names and foreign IDs are not transferable authority.` })) });
            }
            const projections = [];
            const programs = hulls.flatMap(ship => {
              const id = ship.id;
              const projected = Orders.projectModuleMissions(args, new Set((ship.inventory || []).map(m => m.id)));
              if (args.ships.length > 1 && (projected.removed.length || projected.dropped.length))
                projections.push({ shipId: id, keptOtherHullsModules: false, removedModuleKeys: projected.removed.length,
                  ...(projected.dropped.length ? { droppedEntries: projected.dropped } : {}) });
              try {
                const { briefing: inheritedBrief, ...policy } = Orders.compile(projected.request, ship);
                const program = projected.request.briefing === undefined ? policy : { ...policy, briefing: inheritedBrief };
                require("./captain-model.js").validateProgram(program);
                // set_captain_orders replaces the whole program; removal is explicit and validate_draft warns.
                // Presets expand into ordinary commander flight/system patches before validation and sealing.
                const extra = Orders.presetPatch(args.preset, args.params || {}, ship);
                return [[id, program.watch ? program : { ...program, watch: null }, ...(extra ? [extra] : [])]];
              } catch (error) {
                if (!["CAPTAIN_PROGRAM", "CAPTAIN_AUTHORITY", "CAPTAIN_DOCTRINE_COMPILE"].includes(error.code)) throw error;
                if (error.missingHardware && args.ships.length > 1) {
                  ineligible.push({ shipId: id, code: error.code, path: error.issues?.[0]?.path || error.field || "captain",
                    missingHardware: error.missingHardware, message: error.message,
                    ...(error.compatiblePresets ? { compatiblePresets: error.compatiblePresets } : {}),
                    recovery: error.recovery || `Give ${id} orders that use its live hardware.` });
                  return [];
                }
                throw Object.assign(correctable("INVALID_COMMAND", `${id}: ${error.message}`), { issues: (error.issues ||
                  [{ path: error.field, message: error.message,
                    recovery: "Edit set_captain_orders with supported action fields and live hardware, then validate_draft and seal_draft." }])
                  .map(issue => ({ code: error.code, shipId: id, ...issue, path: issue.path || "captain" })) });
              }
            });
            if (!programs.length) throw Object.assign(correctable("INVALID_COMMAND", `No listed hull has the hardware these orders need: ${
              ineligible.map(i => `${i.shipId} lacks ${i.missingHardware}`).join(", ")}.`), {
              issues: ineligible });
            const edited = await editCaptainDraft({ snapshotId: args.snapshotId, ...(args.draftId ? { draftId: args.draftId } : {}) }, programs);
            const effect = programs.slice(0, 16).map(([shipId, program, extra]) => { const ship = hulls.find(s => s.id === shipId);
              const summary = Play.programSummary(program, { conversation: ship?.officerRouting?.available?.conversation === true,
                compiler: ship?.officerRouting?.available ? !!ship.officerRouting.available.conversation : undefined });
              return { shipId, tier: summary.tier, compile: summary.compile, effect: summary.policy,
              card: Play.captainPolicyCard(Play.commander(current), ship, program,
                { captain: program, ...(extra || {}) }),
              ...(ship?.stagedChild ? { installs: `with the staged split of ${ship.stagedChild.parentId} at this boundary's sealed epoch` } : {}),
              ...(extra ? { systemsPatched: extra.systems } : {}),
              policy: { kind: "officers", id: shipId, facet: "policy" },
              hardwareBasis: liveDraft?.input?.command?.reconfigure?.length ? "post-reconfiguration; installs only on seal" : "current own hardware",
              timeline: { kind: "ship", id: shipId, facet: "captain-timeline" },
              warnings: require("./captain-model.js").programWarnings(ship, program, {}, { fleet: boundaryOwn }) }; });
            return { ...edited, captainEffect: effect,
              ...(programs.length > 16 ? { omittedEffects: programs.length - 16 } : {}),
              ...(projections.length ? { moduleProjection: projections.slice(0, 16) } : {}),
              ...(ineligible.length ? { applied: programs.map(([id]) => id), ineligible,
                warning: `NOT applied to ${ineligible.map(i => i.shipId).join(", ")} (missing hardware); they keep their existing captain orders. Use each row's compatiblePresets/recovery.` } : {}),
              next: "validate_draft checks escape/return branches before sealing, even without a current threat. inspect {kind:'ship',id,facet:'captain-timeline'} joins owners, predicates, applied/rejected fields and return." };
          },
        };
      }
      let advancedOpen = false;
      if (!closing) {
        completionHandlers = { seal_draft: tools.seal_draft.call, continue_orders: tools.continue_orders.call };
        const { duration, continueWindows } = modelRollout(current);
        const options = { fixed: !!continueWindows, duration, continueWindows, commitFields, rulesVersion: current.rules?.version };
        const core = OrderTools.planning(options), assembly = OrderTools.deployment({
          patterns: current.patternSorties === true && !!player.patternReadCapability,
          orbitalPlacement: current.arrival?.placement?.phase === true,
        }).assemble;
        {
          const { configure_squadron: configure, list_squadron_playbooks: catalog } = OrderTools.planningSquadrons();
          tools.list_squadron_playbooks = { ...catalog, mutating: false, resultBytes: 4096, call: catalog.decodeValidated };
          tools.configure_squadron = { ...configure, mutating: true, resultBytes: 4096,
            call: async ({ snapshotId: at, draftId, op, id, phase, shipIds, members, blocks, ...fields }) => {
              await api();
              rejectTerminal();
              const invalid = (path, message, issues) => {
                const recovery = "Read situation or inspect kind:squadron and correct the edit. Nothing was staged.";
                throw Object.assign(correctable("INVALID_COMMAND", message), { recovery,
                  issues: issues ?? [{ code: "SQUADRON_MUTATION", path, message, recovery }] });
              };
              if (current.phase !== "planning" || current.submitted || current.resolving || at !== snapshotId())
                invalid("snapshotId", "Squadron edits require the current unsealed planning snapshot.");
              const old = state.draft?.snapshotId === at ? state.draft : null;
              if (draftId !== undefined && draftId !== old?.id) invalid("draftId", "Choose the current draftId.");
              const prior = old?.input.command ?? { duration, groups: [] };
              const mutations = [...(prior.squadrons || [])], index = id === undefined ? -1 :
                mutations.findIndex(row => (row.createId ?? row.id) === id);
              const staged = mutations[index];
              const installed = current.squadrons?.find(row => row.id === id);
              if (id !== undefined && !staged && !installed) invalid("id", "Choose an installed or staged own squadron ID.");
              if (op === "upsert" ? phase !== undefined || shipIds && members :
                !id || (op === "set-phase") !== (phase !== undefined) || shipIds || members || blocks || Object.keys(fields).length)
                invalid("op", "Use shipIds or members for upsert, id for remove, and id plus phase for set-phase.");
              const own = prior.reconfigure?.length ? Commands.projectTopology(current.own, prior) : current.own;
              const projected = { ...current, own, side: player.side };
              const world = Squadrons.planningWorld(projected);
              const effectiveId = id ?? `${player.side}-squadron-${crypto.randomUUID()}`;
              let mutation;
              if (op === "remove") {
                if (!staged?.createId) mutation = { op, id };
              } else if (op === "set-phase") {
                if (staged?.op === "remove") invalid("id", "Restage the removed squadron before setting a phase.");
                mutation = staged?.op === "upsert" ? { ...staged, activePhase: phase } : { op, id, phase };
              } else {
                const base = staged?.op === "upsert" ? staged : staged?.op === "set-phase" ? { activePhase: staged.phase } : {};
                mutation = { ...base, ...fields, op, ...(staged?.createId || !id ? { createId: effectiveId } : { id }),
                  ...(shipIds || members ? { members: shipIds ?? members } : {}) };
                const previousBook = Object.hasOwn(base, "playbook") ? base.playbook : installed?.playbook;
                const changedBook = fields.playbook !== undefined && fields.playbook !== previousBook;
                if (changedBook) delete mutation.blocks;
                if (blocks) {
                  const book = Object.hasOwn(mutation, "playbook") ? mutation.playbook : installed?.playbook;
                  const previousBlocks = mutation.blocks ?? (changedBook || !installed ?
                    (book ? Squadrons.Schema.PLAYBOOKS[book].blocks : []) : installed.blocks);
                  try { mutation.blocks = Squadrons.Schema.patchBlocks(previousBlocks, blocks); }
                  catch (error) {
                    if (!error.path) throw error;
                    invalid(error.path, error.message);
                  }
                }
              }
              if (mutation) mutation = Squadrons.Schema.copy(mutation);
              if (index >= 0) mutations.splice(index, 1, ...(mutation ? [mutation] : []));
              else if (mutation) mutations.push(mutation);
              const { ok, errors, table } = Squadrons.validateMutations(world, player.side, mutations, { preview: true });
              if (!ok) invalid(errors[0].path, errors[0].message, errors);
              const { squadrons: _previous, ...rest } = prior;
              const input = { phase: "orders", turn: current.turn, command: { ...rest, ...(mutations.length ? { squadrons: mutations } : {}) } };
              const next = { ...old, id: old?.id ?? crypto.randomUUID(), snapshotId: at, input,
                revision: (old?.revision ?? 0) + 1, hash: hash(input), valid: false,
                lastEdit: { tool: "configure_squadron", fields: ["squadrons"], shipIds: [] } };
              delete next.validation; delete next.rejected; delete next.review;
              state.draft = next; state.lastRejection = null; await save();
              const row = table.items.find(row => row.id === effectiveId);
              return { id: effectiveId, op, draftId: next.id, snapshotId: at, revision: next.revision,
                ...(row ? { members: row.members, leaderId: row.leaderId, activePhase: row.activePhase,
                  blocks: row.blocks.map(({ id, type }) => ({ ...(id ? { id } : {}), type })) } : {}),
                validationRequired: true, next: { tool: "inspect", kind: "squadron", ...(row || mutation ? { id: effectiveId } : {}) } };
            } };
        }
        const captainCorrection = action => (at, hullId) => {
          if (typeof hullId === "string" && current.phase === "planning" && at === snapshotId() && !committed && !current.submitted && !current.resolving)
            return core.orders.captainControl(at, hullId, state.draft?.snapshotId === at ? state.draft.id : undefined, action);
        };
        pruneCaptainCorrection = captainCorrection("prune-captain");
        shadowCaptainCorrection = captainCorrection("resolve-shadows");
        flightRecipe = (at, hullId, preset) => {
          if (current.phase === "planning" && at === snapshotId() && !committed && !current.submitted && !current.resolving)
            return core.orders.flightRecipe(at, hullId, state.draft?.snapshotId === at ? state.draft.id : undefined, preset);
        };
        const draftEdit = tools.draft_edit.call, editProgram = tools.set_captain_orders.call;
        const orderScope = own => ({
          ownHullIds: new Set(own.filter(s => s.alive).map(s => s.id)),
          modulesFor: id => new Map(own.find(s => s.id === id && s.alive)?.inventory?.map(m => [m.id, m.type])),
          project: reconfigure => orderScope(Commands.projectTopology(own, { reconfigure })),
        });
        const scope = (useDraft = false) => {
          const command = useDraft && state.draft?.snapshotId === snapshotId() ? state.draft.input.command : undefined;
          // Only observed hulls and explicit draft IDs are known, not the projection's automatic IDs or retired history.
          const knownHullIds = new Set(current.own.map(s => s.id));
          for (const op of command?.reconfigure || [])
            if (op.kind === "separate" && op.childId !== undefined) knownHullIds.add(op.childId);
          return { ...orderScope(command ? Commands.projectTopology(current.own, command) : current.own),
            side: player.side, knownHullIds };
        };
        tools.assemble = { ...assembly, mutating: true, resultBytes: 16384, summary: draftSummary,
          call: args => draftEdit(assembly.decodeValidated(args)) };
        tools.orders = { ...core.orders, mutating: true, completion: true, completionWhen: args => args.stage !== true,
          resultBytes: 16384, summary: (result, budget) => result.draftId ? draftSummary(result, budget) : Play.situationSummary(result),
          description: "Use stage:true to review. Use continueRest:true only when sealing, either in inline orders or in seal_draft after staging. Fleet edits omit hulls. Timed legs use duration; goals use timeout. Choose one target. First seal needs hypotheses and briefs. captain.program accepts briefing and presets. Dock with moduleIds moves selected hardware; omit for a merge. Confirm repairs with repairId and any required inputs, including hold." +
            (options.fixed ? " Use inspect kind:wakes and wakeRules to edit own mid-window triggers; stage into an existing draft before sealing." : "") +
            (patternPlanning ? " Wake edits and unrelated hull edits preserve staged patterns; participant edits remove them." : ""),
          call: async args => {
            if (args.repairId !== undefined) return mutate("orders", undefined, undefined, { repairInputs: args });
            if (args.stage) {
              const batch = core.orders.decodeValidated(args, scope(true));
              const { draftId, snapshotId } = batch;
              if (args.branch !== undefined) {
                if (!draftId || !args.branch.trim() || batch.steps[0]?.reset) throw Object.assign(
                  correctable("INVALID_COMMAND", "Forecast branches need the current draftId, a nonblank branch name and actions other than reset."),
                  { issues: [{ code: "FORECAST_BRANCH", path: !draftId ? "input.draftId" : "input.branch" }] });
                const draft = await requireDraft({ draftId, snapshotId, hash: args.draftHash });
                if (draft.input.phase !== "orders") throw correctable("INVALID_COMMAND", "Forecast branches require an orders draft.");
                for (const [name, row] of forecastBranches) if (row.base !== draft) forecastBranches.delete(name);
                if (forecastBranches.size >= 4 && !forecastBranches.has(args.branch))
                  throw Object.assign(correctable("INVALID_COMMAND", "This draft has four forecast alternatives."),
                    { issues: [{ code: "FORECAST_BRANCH_LIMIT", path: "input.branch", allowedValues: [...forecastBranches.keys()] }] });
                const next = preflight(() => composeActions(draft.input, batch, inlineContext(), current.time));
                const branchId = crypto.randomUUID();
                forecastBranches.set(args.branch, { branchId, base: draft, name: args.branch, command: next.command });
                return { branchId, name: args.branch, draftId, snapshotId, revision: draft.revision, staged: false };
              }
              return draftEdit({ ...(draftId === undefined ? {} : { draftId }), snapshotId,
                ...(batch.steps[0]?.reset ? { reset: true } : {}) }, null, batch);
            }
            const batch = core.orders.decodeValidated(args, scope());
            if (batch.steps[0]?.reset) throw correctable("INVALID_COMMAND", "Reset an existing draft with orders stage:true, not an inline seal.");
            return mutate("orders", undefined, decisionNotesFrom(args),
              { expectedSnapshot: args.snapshotId, directOrders: args, inlineOrders: { ...args, batch } });
          } };
        reviewRejectedStrike = (error, issue, origin, command, args, onlyStrikeTerrain) => {
          const active = readTools(), { snapshotId } = origin, { shipId, bodyId, forecastElapsedSeconds } = issue;
          const live = state.draft?.snapshotId === snapshotId ? state.draft : null;
          const impact = issue.code === "PREDICTED_SURFACE_IMPACT";
          const offer = (tool, input) => {
            if (!active[tool]) return;
            try { return checkedCall(active, tool, input); }
            catch (err) { if (err.code !== "INVALID_COMMAND") throw err; }
          };
          if (impact) {
            const standing = current.own.some(s => s.id === shipId) ?
              offer("inspect", { kind: "flight", id: shipId, facet: "full", snapshotId }) : undefined;
            const publicBody = current.bodies?.some(b => b.id === bodyId) ?
              offer("inspect", { kind: "map", id: bodyId, facet: "bodies", snapshotId }) : undefined;
            if (standing || publicBody) {
              error.fields = { ...error.fields, ...(standing ? { standingFlightReview: standing } : {}),
                ...(publicBody ? { publicBodyReview: publicBody } : {}) };
              error.correctiveCall = standing ?? publicBody;
              error.recovery = [
                standing && "Use fields.standingFlightReview to decide whether to defer the strike.",
                publicBody && "Use fields.publicBodyReview for geometry when plotting an outward or tangential alternative. Preview and validate it for clearance.",
              ].filter(Boolean).join(" ");
            }
          }
          if (live) {
            error.correctiveCall = offer("read_draft", { draftId: live.id, revision: live.revision ?? 1, facet: "input" }) ?? error.correctiveCall;
            error.recovery += " An existing draft was left intact. Review it before deliberately staging any change; it is not the rejected order.";
            return;
          }
          const row = args?.changes?.length === 1 && args.changes[0];
          const flight = command.groups?.find(g => g.shipIds.includes(shipId))?.flight;
          const stagedHullIds = command.groups?.flatMap(g => g.shipIds) ?? [];
          // A staged review must reproduce the flight for every recipient without discarding other submitted edits.
          if (onlyStrikeTerrain && row && row.hulls?.includes(shipId) && (impact || row.hulls.length === 1) &&
              row.actions.length === 1 && row.actions[0].action === "strike" && flight?.mode === "strike" &&
              Object.keys(command).every(key => ["groups", "continue", "duration", "continueWindows"].includes(key)) &&
              command.groups.every(g => g.flight?.mode === "strike" && Object.keys(g).length === 2) &&
              stagedHullIds.length === row.hulls.length && stagedHullIds.every(id => row.hulls.includes(id)) &&
              !state.pending && active.orders && active.preview_draft) {
            const rollout = impact || args.duration !== undefined || args.continueWindows !== undefined ?
              [{ actions: [{ action: "rollout", duration: command.duration,
                ...(command.continueWindows !== undefined ? { continueWindows: command.continueWindows } : {}) }] }] : [];
            const continued = command.continue?.length ? [{ hulls: command.continue, actions: [{ action: "continue" }] }] : [];
            const stage = offer("orders", { snapshotId, draftHash: null, stage: true, changes: [row, ...rollout, ...continued] });
            const elapsedHorizon = Number.isFinite(forecastElapsedSeconds) ? Math.max(60, Math.ceil(forecastElapsedSeconds + 1)) : null;
            const horizon = Math.min(21600, impact ? Math.max(flight.horizon ?? 0, elapsedHorizon ?? 0) || 600 :
              flight.horizon ?? elapsedHorizon ?? 600);
            if (stage) {
              error.correctiveCall = stage;
              const preview = `Then call preview_draft with its returned draftId and snapshotId, ` +
                `shipId:${JSON.stringify(shipId)}, horizon:${horizon}; read routes[].failure and terminal before revising.`;
              error.recovery = impact ?
                `Use correctiveCall to stage the rejected strike for all addressed hulls, for review only. ${preview} ` +
                (row.hulls.length > 1 ? "Read the other hulls with inspect_preview using that previewId, their shipId and facet:route. " : "") +
                `Do not seal this rejected route. ${error.recovery}` :
                `A shorter horizon can stop the attempt before this check; it does not clear the geometry. ` +
                `Use correctiveCall to stage the exact strike for review only. ${preview} Do not seal this rejected route.`;
              return;
            }
          }
          if (impact) return;
          if (bodyId && current.bodies?.some(b => b.id === bodyId) && current.own.some(s => s.id === shipId)) {
            error.correctiveCall = offer("inspect", { kind: "flight", id: shipId, facet: "routes", bodyId, snapshotId });
            if (error.correctiveCall)
              error.recovery += " The review call shows public-body approach geometry, not a strike forecast. Stage changes deliberately before previewing them.";
          }
        };
        tools.open_program_editor = { ...core.open_program_editor, mutating: false, call: args => {
          if (current.phase !== "planning" || current.resolving || current.submitted || args.snapshotId !== snapshotId())
            throw changedBoundary();
          advancedOpen = true;
          return { opened: "edit_program" };
        } };
        // The editor is built and published on explicit request; typed physical actions remain registered.
        tools.edit_program = {
          get inputSchema() { return editor().inputSchema; },
          description: "Stage a complete advanced captain program for named own hulls. Validate and seal the draft separately.",
          mutating: true, resultBytes: 16384, summary: draftSummary,
          validate: args => {
            if (!advancedOpen) throw correctable("INVALID_COMMAND", "Open the advanced program editor for this decision first.");
            return editor().validate(args);
          },
          call: args => {
            const { replacement, ...request } = editor().decodeValidated(args, scope(true));
            if (!replacement) return editProgram(request);
            const { ships, ...binding } = request;
            return draftEdit(binding, ships.map(id => [id, replacement]));
          },
        };
        let openedEditor;
        function editor() { return openedEditor ||= OrderTools.planning({ ...options, commitFields: undefined, advanced: true }).edit_program; }
      }
      if (!closing) {
        const { preview_encounter: previewEncounter, stage_encounter: stageEncounter } = OrderTools.planningEncounters();
        let encounterReview, solvingEncounter = false;
        const encounterIssue = (code, path, message, recovery, shipIds) =>
          Object.assign(correctable("INVALID_COMMAND", message),
            { issues: [{ code, path, message, recovery, ...(shipIds?.length ? { shipIds } : {}) }], recovery });
        const encounterSteps = flights => [...flights].map(([shipId, flight]) => ({ shipId, patch: { flight } }));
        const note = value => typeof value === "string" ? value.slice(0, 192) : undefined;
        const summary = ({ columns, options, ...result }) => ({ ...result, options: options.map(({ rows, ...option }) => ({
          ...option, limitingHullIds: rows.filter(row => row.at(-1)).slice(0, 2).map(row => row[0]),
        })) });
        tools.preview_encounter = { ...previewEncounter, mutating: false, resultBytes: 16384, summary, call: async args => {
          if (solvingEncounter) throw encounterIssue("ENCOUNTER_BUSY", "intent",
            "An encounter preview is already running.", "Wait for that preview or retry with fewer hulls.");
          solvingEncounter = true;
          const signal = AbortSignal.any([operation.signal, AbortSignal.timeout(60000)]);
          try {
            const observation = await api("", undefined, true, signal);
            rejectTerminal();
            const origin = { ...ordersRevision(), boundaryRevision: observation.boundaryRevision };
            if (args.snapshotId !== origin.snapshotId || !samePlanningRevision(origin)) throw staleEncounter();
            const draft = origin.draftRevision ? state.draft : null;
            if (args.draftId !== draft?.id) throw encounterIssue("DRAFT_MISMATCH", "draftId",
              "Use the current planning draft, or omit draftId only if there is no draft.",
              draft ? `Re-preview with draftId ${draft.id}.` : "Re-preview without draftId.");
            const own = new Map(observation.own.filter(s => s.alive).map(s => [s.id, s]));
            const { intent } = previewEncounter.decodeValidated(args, { ownHullIds: new Set(own.keys()) });
            const selected = intent.groups.flatMap(group => group.shipIds);
            const base = draft?.input ?? { phase: "orders", turn: observation.turn,
              command: { duration: observation.commandLimits?.defaultDuration || 600, groups: [] } };
            const locks = selected.filter(id => encounterLocked(own.get(id), observation.time, draft));
            if (locks.length) throw encounterIssue("ENCOUNTER_CAPTAIN_LOCK", "intent.groups",
              "An encounter would replace a flight protected by a captain lock.",
              "Exclude the named hulls, wait for their locks to end, or explicitly replace their flights through ordinary orders.", locks);
            const otherPlan = selected.filter(id => encounterConflict(id, draft));
            if (otherPlan.length) throw encounterIssue("ENCOUNTER_DRAFT_CONFLICT", "intent.groups",
              "The current draft reconfigures or assigns a selected hull to a staged pattern.",
              "Exclude those hulls or amend the existing draft explicitly before previewing again.", otherPlan);
            const context = inlineContext();
            const forecast = async (flights, horizon, forecastSignal = signal) => {
              forecastSignal.throwIfAborted();
              if (!samePlanningRevision(origin)) throw staleEncounter();
              const { command } = composeActions(base, { steps: encounterSteps(flights), programs: [] }, context, observation.time);
              return api("preview", { turn: base.turn, horizon, command }, true, forecastSignal);
            };
            encounterReview = undefined;
            const { options } = await Encounter.solve({ observation, intent, forecast, signal });
            await api("", undefined, true, signal);
            if (!samePlanningRevision(origin)) throw staleEncounter();
            const choices = new Map();
            const body = intent.bodyId !== undefined;
            const comparison = options.map(option => {
              const rows = option.rows.map(row => [row.shipId, row.at, row.x, row.y, row.vx, row.vy,
                row.positionError, row.velocityError, row.peak, row.coast, row.powered, row.deltaV, ...(body ? [] : [row.trackSigma]),
                row.segments.filter(s => s.brightness > 0).map(s => [s.from, s.through, s.brightness]), note(row.issue)]);
              const optionId = option.ok ? crypto.randomUUID() : null;
              if (optionId) choices.set(optionId, encounterSteps(option.flights));
              return { name: option.name, after: option.after, feasible: option.ok, peak: option.peak, coast: option.coast,
                rows, ...(option.issue && { issue: note(option.issue) }),
                ...(optionId && { next: checkedCall(tools, "stage_encounter", { snapshotId: args.snapshotId, optionId }) }) };
            });
            encounterReview = { origin, draftId: draft?.id, choices };
            return { snapshotId: args.snapshotId, draftId: draft?.id ?? null, revision: draft?.revision ?? null,
              staged: false, ...(body && { bodyId: intent.bodyId }),
              basis: (body ? "Public planet/moon ephemeris only; no occupancy or capture prediction." :
                "Own-flight forecast against a constant-velocity delivered track, not a prediction of the contact or its detection.") +
                " at is absolute match time; map-axis positions (km from center) and velocities (km/s) are relative at that time.",
              columns: ["shipId", "at", "x", "y", "vx", "vy", "positionError", "velocityError",
                "peakAboveIdle", "finalCoastSeconds", "poweredSeconds", "deltaV", ...(body ? [] : ["trackSigmaKm"]),
                "driveBurns[from,through,brightnessAboveIdle]", "issue"],
              options: comparison, recovery: choices.size ?
                "Choose one option's next to stage its exact flights. Any draft edit requires a new preview; validate and seal separately." :
                "Check the limiting hull or input issue. Try a later time, closer relative slot, smaller velocity change, or relaxed coast or peak constraint as applicable; a search miss does not prove impossibility." };
          } catch (error) {
            if (signal.aborted && !operation.signal.aborted) throw encounterIssue("ENCOUNTER_TIMEOUT", "intent",
              "The encounter preview exceeded its work window.", "Retry with fewer hulls or a shorter horizon. Nothing changed.");
            throw error;
          } finally { solvingEncounter = false; }
        } };
        tools.stage_encounter = { ...stageEncounter, mutating: true,
          summary: result => ({ ...draftSummary(result), staged: true, sealed: false, validationRequired: true }),
          call: async ({ snapshotId: at, optionId }) => {
          const review = encounterReview, steps = review?.choices.get(optionId);
          if (!steps || at !== review.origin.snapshotId || !samePlanningRevision(review.origin)) throw staleEncounter();
          const { draftId, hash, revision, flightOnly, warnings } = await tools.draft_edit.call({
            snapshotId: at, ...(review.draftId && { draftId: review.draftId }),
          }, null, { steps, programs: [], encounterOrigin: review.origin });
          if (encounterReview === review) encounterReview = undefined;
          return { snapshotId: at, draftId, hash, revision, staged: true, sealed: false, validationRequired: true, flightOnly, warnings,
            next: checkedCall(tools, "validate_draft", { snapshotId: at, draftId }) };
        } };
      }
      const patternNames = [];
      if (!closing) {
        Object.assign(tools, patternLibrary);
        patternNames.push(...Object.keys(patternLibrary));
      }
      if (!closing && patternPlanning) {
        const { preview_pattern: previewPattern, stage_pattern: stagePattern } = OrderTools.planningPatterns({
          sorties: current.patternSorties === true, strikes: strikePlanning,
        });
        const reject = (path, actual, bound, repair, code, call) => {
          throw ToolContract.patternFailure(require("./pattern-schema.js").issue(path, actual, bound, repair, code), call);
        };
        const base = (draft, revision = draft.revision) => {
          const { patternDetach, patternStrike, ...command } = draft.input.command;
          return { turn: draft.input.turn, boundaryRevision: draft.boundaryRevision ?? current.boundaryRevision,
            draftRevision: revision, command };
        };
        const checkFirstStrikeBase = (origin, boundaryRevision) => {
          const live = state.draft, at = origin.snapshotId;
          if (live?.snapshotId === at && !committed && !current.submitted && !current.resolving && at === snapshotId()) {
            const recovery = `Read the current draft and preview with draftId ${live.id} at snapshotId ${at}. Nothing changed.`;
            throw Object.assign(correctable("INVALID_COMMAND", "Omitting draftId requires an empty planning draft slot."),
              { issues: [{ code: "DRAFT_HAS_EDITS", path: "draftId",
                current: { draftId: live.id, snapshotId: at, revision: live.revision ?? 1, hash: live.hash }, recovery }],
                recovery, correctiveCall: checkedCall(tools, "read_draft", { draftId: live.id, facet: "input" }) });
          }
          if (current.phase !== "planning" || boundaryRevision !== current.boundaryRevision || !sameOrdersRevision(origin))
            throw changedBoundary();
        };
        const firstStrikeBase = async at => {
          await api();
          const { turn, boundaryRevision } = current, origin = ordersRevision(at);
          checkFirstStrikeBase(origin, boundaryRevision);
          // Bind the ordinary server proposal to a stable, private base without storing a draft or proposal locally.
          return { id: `first-strike:${at}:${boundaryRevision}`, snapshotId: at, boundaryRevision, revision: 0, origin,
            input: { phase: "orders", turn, command: { duration: defaultRolloutDuration(current), groups: [] } } };
        };
        const requireProposal = (draft, proposalId) => {
          const proposal = draft.patternProposal;
          if (!proposal || proposal.token !== proposalId)
            reject("input.proposalId", "unavailable", "proposal for the current sortie participants",
              "Run preview_pattern for the current draft.", "PATTERN_STALE");
          return proposal;
        };
        const runPreview = async (draft, request) => {
          const origin = ordersRevision(draft.snapshotId);
          const result = await api("pattern", request);
          if (!sameOrdersRevision(origin)) throw changedBoundary();
          return result;
        };
        const strikeCall = async (draft, request) => {
          const envelope = { ...base(draft), snapshotId: draft.snapshotId, draftId: draft.id, request };
          if (!draft.origin) return runPreview(draft, envelope);
          checkFirstStrikeBase(draft.origin, draft.boundaryRevision);
          const result = await api("pattern", envelope);
          // The clock or another client can seal this side while the result is in transit.
          await api();
          checkFirstStrikeBase(draft.origin, draft.boundaryRevision);
          return result;
        };
        // The service owns the proposal, timing comparison and their optional support alternatives.
        if (player.patternReadCapability || strikePlanning) {
          patternNames.push("preview_pattern");
          tools.preview_pattern = { ...previewPattern, mutating: false, resultBytes: 16384,
            summary: strikePreviewSummary, async call(args) {
            const { draftId, draftHash, snapshotId: at, ...selection } = previewPattern.decodeValidated(args);
            let draft;
            try { draft = await (draftId === undefined && draftHash === undefined &&
              [missileStrikeTopic, strikeSupportTopic].includes(selection.kind) ?
              firstStrikeBase(at) : requireDraft({ draftId, snapshotId: at, hash: draftHash })); }
            catch (error) {
              if (selection.kind === missileStrikeTopic && error.issues?.[0]?.code === "NO_CURRENT_DRAFT") {
                error.correctiveCall = openStrikeDraft(tools, snapshotId(), current);
                error.recovery = error.issues[0].recovery =
                  "Open the draft with correctiveCall, then use the returned draftId and current snapshotId to preview.";
              }
              throw error;
            }
            if (selection.kind) {
              if (draft.input.command.patternDetach || draft.input.command.patternStrike)
                reject("input.kind", selection.kind, "unstaged draft", "Unstage the current pattern first.", "PATTERN_CONFLICT",
                  draft.input.command.patternStrike ? unstageStrikeCall(draft) : undefined);
              const quickOrigin = selection.kind === missileStrikeTopic ? draft.origin ?? ordersRevision(at) : null;
              let result;
              try { result = await strikeCall(draft, selection); }
              catch (error) {
                if (quickOrigin && error.code === "INVALID_COMMAND" && error.issues?.length === 1 && sameOrdersRevision(quickOrigin)) {
                  const { code, path, shipId } = error.issues[0];
                  if (code === "STRIKE_PROPULSION" && path === "shipId")
                    quickStrikePropulsionRecovery(tools, { snapshotId: at, ...(draft.origin ? {} : { draftId, draftHash: draft.hash }) },
                      selection, current.own, error);
                  else if (code === "STRIKE_FIELD_CONFLICT" && !draft.origin && sameDraft(draft) &&
                      selection.shipIds.includes(shipId) && current.own.some(ship => ship.id === shipId)) {
                    error.correctiveCall = checkedCall(tools, "read_draft", { draftId: draft.id, revision: draft.revision ?? 1,
                      shipId, facet: "effective-orders" });
                    error.recovery = `${shipId} ${path}: the ordinary draft edit conflicts with quick strike. ` +
                      "Quick strike sets baseline sensor, laser and deceiver orders where fitted. Review with correctiveCall. " +
                      `Keep the ordinary edit and exclude ${shipId} from the strike, or explicitly revise the edit, then re-preview. No orders changed.`;
                  }
                }
                throw error;
              }
              if (selection.kind !== missileStrikeTopic && selection.kind !== strikeSupportTopic) return result;
              const binding = { snapshotId: at, ...(draftId === undefined ? {} : { draftId }) };
              const { proposalId: _previousProposal, ...request } = selection;
              const previewBinding = (draft.origin || sameDraft(draft)) ?
                { ...binding, ...(draft.origin ? {} : { draftHash: draft.hash }) } : undefined;
              const repairBinding = !result.supportFor && previewBinding;
              const terrainRetry = repairBinding && quickTerrainRetry(tools, repairBinding, request, result, current);
              const exitRetry = repairBinding && quickExitRetry(tools, repairBinding, request, result, current);
              const blockers = result.slots.flatMap(slot => {
                const issue = slot.validationIssue ?? slot.issue;
                return issue ? [quickStrikeBlocker(tools, binding, slot, issue)] : [];
              });
              const exitEdit = repairBinding && !exitRetry && quickExitEdit(tools, repairBinding, request, result, blockers);
              const firstBlockers = blockers.map(blocker => {
                const { shipId } = blocker;
                const retry = shipId === exitRetry?.shipId ? "exitRetry.preview" :
                  shipId === terrainRetry?.shipId ? "terrainRetry.preview" : shipId === exitEdit?.shipId ? "exitEdit.preview" : undefined;
                return retry ? { ...blocker, retry } : blocker;
              });
              const laterGate = !result.stageable && previewBinding && quickLaterGate(tools, previewBinding, request, result);
              const terminalRefresh = quickStrikeRefresh(tools, binding, draft, result, current, previewBinding);
              const subsetBinding = !terrainRetry && !exitRetry ? previewBinding : undefined;
              const terminalSubset = quickTerminalSubset(tools, subsetBinding, request, result, firstBlockers);
              const onboardRefresh = result.stageable && !result.supportFor && !terminalRefresh?.stage && !terminalRefresh?.preview && previewBinding ?
                quickOnboardRefresh(tools, previewBinding, request, result.slots, current.own) : undefined;
              const { stageable, earlierGateAt: _earlierGateAt, scope: _scope, supportRetask: _supportRetask, slots, ...details } = result;
              const { preTerminalLaser, materialNominal } = stageable ? quickStrikeLaserReview(result.slots, current.time) ?? {} : {};
              const { next, recovery, earlierGate, stageAsIs } = quickStrikeNext(tools, binding, request, result, current, firstBlockers, subsetBinding,
                terminalRefresh, onboardRefresh, previewBinding, materialNominal, laterGate);
              const readiness = quickStrikeReadiness(slots, current.own, firstBlockers, next, current.time);
              const coGateWarning = quickStrikeCoGateWarning(result, current.rules.blastRadius);
              const decisionReview = quickStrikeCheckpoint(result, readiness, terminalRefresh, preTerminalLaser, coGateWarning);
              if (!result.comparisonOf && !result.supportFor) quickStrikeReviews.clear();
              if (stageable) quickStrikeReviews.set(result.proposalId, decisionReview);
              return { decisionReview, stageable,
                next, recovery, ...(stageAsIs ? { stageAsIs } : {}), ...(onboardRefresh ? { onboardRefresh } : {}),
                ...(terrainRetry ? { terrainRetry } : {}), ...(exitRetry ? { exitRetry } : {}),
                ...(exitEdit ? { exitEdit } : {}), ...(laterGate && laterGate.preview !== next ? { laterGate } : {}),
                ...(terminalSubset ? { terminalSubset } : {}),
                firstBlockers,
                ...(terminalRefresh ? { terminalRefresh } : {}),
                ...(earlierGate ? { earlierGate } : {}),
                ...details, slots: slots.map(({ strikeSurface, ...slot }) => slot) };
            }
            const { proposalId, forecastSlot, ...choice } = selection;
            if (forecastSlot !== undefined) {
              const proposal = requireProposal(draft, proposalId);
              return runPreview(draft, { ...base(draft), token: proposal.token, forecastSlot });
            }
            if (draft.input.command.patternDetach || draft.input.command.patternStrike)
              reject("input.patternId", choice.patternId, "no competing staged pattern", "Unstage it before previewing a different sortie.",
                "PATTERN_CONFLICT", unstageStrikeCall(draft));
            const request = base(draft);
            let result;
            try { result = await runPreview(draft, { ...request, ...choice }); }
            catch (error) {
              if (error.code !== "PATTERN_BIND" || !error.issues?.some(issue => /\.kit\./.test(issue.path))) throw error;
              return { proposalId: null, costs: null, missing: error.issues, issues: error.issues };
            }
            const { token, omissions, slots, vacancies, leadBefore, leadAfter, slowestSeconds, envelopeSeconds, forecastSeconds } = result;
            draft.patternProposal = { token, choice, omissions, shipIds: [choice.shipId, ...slots.map(slot => slot.childId)] };
            await save();
            return { proposalId: token, title: result.title, formation: result.formation,
              costs: { leadBefore, leadAfter, slowestSeconds, envelopeSeconds,
                slots: slots.map(s => ({ path: s.member, acceleration: s.acceleration, idealSeconds: s.idealSeconds, envelopeSeconds: s.envelopeSeconds })) },
              missing: vacancies.map(v => ({ path: v.member, role: v.role, reason: v.reason })), acceptOmitted: omissions,
              issues: slots.filter(s => s.envelopeSeconds === null).map(s => ({ path: s.member, code: "PATTERN_ENVELOPE",
                timeoutSeconds: forecastSeconds, recovery: "Inspect this slot's forecast or choose a closer formation." })),
            };
          } };
        }
        patternNames.push("stage_pattern");
        tools.stage_pattern = { ...stagePattern, mutating: true, resultBytes: strikePlanning ? 16384 : 4096,
          summary: ({ draftId, snapshotId, revision, hash, proposalId, validationRequired, next, strikeReview, forecast, unstagedPattern }, budget = 16384) => fitStrikeHandoff({
            draftId, snapshotId, revision, hash, ...(proposalId ? { proposalId } : {}), validationRequired,
            ...(strikeReview ? { next, strikeReview } : {}),
            ...(unstagedPattern ? { unstagedPattern } : {}),
            ...(forecast?.continuedShipIds ? { continuedShipIds: forecast.continuedShipIds } : {}),
          }, budget - 1024), async call(args) {
          const firstStrike = args.kind === "strike" && args.draftId === undefined;
          const draft = await (firstStrike ? firstStrikeBase(args.snapshotId) : requireDraft(args));
          let { command } = base(draft);
          let proposal, forecast, supportRetask, amendedPattern;
          if (args.kind) {
            const { draftId, snapshotId, ...request } = args;
            if (draft.input.command.patternDetach || draft.input.command.patternStrike)
              reject("input.kind", args.kind, "unstaged draft", "Unstage the current pattern first.", "PATTERN_CONFLICT",
                draft.input.command.patternStrike ? unstageStrikeCall(draft) : undefined);
            let result;
            try { result = await strikeCall(draft, request.kind === "strike" ? { ...request, kind: "stage-strike" } : request); }
            catch (error) {
              if (firstStrike) {
                const issue = error.issues?.[0];
                if (issue?.code === "STRIKE_STALE" && issue.path === "proposalId")
                  error.recovery = "This proposal is unavailable or superseded. Run preview_pattern kind:missile-strike at the current snapshot and use the new next. No draft was created.";
              }
              throw error;
            }
            if (result.command) command = result.command;
            if (result.token) command.patternStrike = result.token;
            supportRetask = result.supportRetask;
            forecast = { assignments: result.assignments, warnings: result.warnings,
              ...(result.continuedShipIds ? { continuedShipIds: result.continuedShipIds } : {}) };
          } else if (args.proposalId !== undefined) {
            if (draft.input.command.patternStrike)
              reject("input.proposalId", args.proposalId, "no competing staged strike", "Unstage the current strike first.",
                "PATTERN_CONFLICT", unstageStrikeCall(draft));
            proposal = requireProposal(draft, args.proposalId);
            const accepted = args.acceptOmitted || [];
            if (accepted.length !== proposal.omissions.length || !accepted.every(path => proposal.omissions.includes(path)))
              reject("input.acceptOmitted", accepted, proposal.omissions, "Accept the exact vacant slot paths or choose another formation.",
                "PATTERN_OMISSIONS", { tool: "stage_pattern", arguments: { ...args, acceptOmitted: proposal.omissions } });
            if (accepted.length && draft.input.command.patternDetach !== proposal.token) {
              const result = await runPreview(draft, { ...base(draft), ...proposal.choice, acceptedOmissions: accepted });
              if (!result.confirmed) reject("input.proposalId", "changed vacancies", "reviewed vacant slots",
                "Preview again and review the current vacant slots.", "PATTERN_STALE");
              proposal = { ...proposal, token: result.token, shipIds: [result.shipId, ...result.slots.map(slot => slot.childId)] };
            }
            command.patternDetach = proposal.token;
          } else if (args.action === "unstage") {
            if (!draft.input.command.patternDetach && !draft.input.command.patternStrike) reject("input.action", args.action, "staged pattern",
              "Use preview_pattern to choose a new sortie.", "PATTERN_STALE");
          } else {
            if (!current.patternInstances?.some(row => row.id === args.instanceId))
              reject("input.instanceId", args.instanceId, "active own instance",
                "Inspect pattern state without an id for active own instances.", "PATTERN_INSTANCE",
                { tool: "inspect", arguments: { kind: "pattern", facet: "state" } });
            command = { ...draft.input.command, patternRecalls: [
              ...(command.patternRecalls || []).filter(r => r.instanceId !== args.instanceId),
              { instanceId: args.instanceId, action: args.action }] };
            preflight(() => Commands.validate(command.patternRecalls, Commands.command.properties.patternRecalls));
            amendedPattern = patternMetadata(draft, { ...draft.input, command }, current.patternInstances);
            command = amendedPattern.input.command;
            if (args.action === "recall") {
              const origin = ordersRevision(draft.snapshotId), horizon = 600;
              const result = await api("preview", { turn: draft.input.turn, command, horizon });
              if (!sameOrdersRevision(origin)) throw changedBoundary();
              const row = result.patternRecalls?.find(row => row.instanceId === args.instanceId);
              forecast = row ? { ...row, horizonSeconds: horizon } : null;
            }
          }
          const input = { ...draft.input, command }, next = { ...(firstStrike ?
            { id: crypto.randomUUID(), snapshotId: draft.snapshotId } : draft), input, hash: hash(input), valid: false,
            revision: draft.revision + 1, lastEdit: { tool: "stage_pattern",
              fields: [args.instanceId !== undefined ? "patternRecalls" :
                args.kind || draft.input.command.patternStrike ? "patternStrike" : "patternDetach", ...(supportRetask ? ["sensor"] : [])],
              shipIds: supportRetask ? [supportRetask.shipId] : [] } };
          delete next.validation; delete next.rejected; delete next.patternProposal;
          if (next.review?.warnings?.some(w => w.scheduledSensor)) delete next.review;
          delete next.sortieShipIds; delete next.strikeShipIds;
          delete next.strikeCheckpoint; delete next.strikeSupportShipId; delete next.strikeSensorWarnings;
          if (amendedPattern) Object.assign(next, amendedPattern.metadata);
          else if (proposal) {
            next.patternProposal = proposal;
            next.sortieShipIds = proposal.shipIds;
          } else if (command.patternStrike) {
            next.strikeShipIds = forecast.assignments.map(row => row.shipId);
            if (supportRetask) next.strikeSupportShipId = supportRetask.shipId;
            next.strikeSensorWarnings = forecast.warnings?.filter(row => row.scheduledSensor);
            if (args.kind === "strike") {
              next.strikeCheckpoint = quickStrikeReviews.get(args.proposalId) ?? (supportRetask ?
                { basis: "preview-unavailable", support: { status: "selected", retask: supportRetask } } : undefined);
              quickStrikeReviews.clear();
            }
          }
          if (firstStrike) {
            checkFirstStrikeBase(draft.origin, draft.boundaryRevision);
            await atomicJSON(stateFile, { ...state, draft: next, lastRejection: null });
            try { checkFirstStrikeBase(draft.origin, draft.boundaryRevision); }
            catch (error) { await save(); throw error; }
          }
          state.draft = next; state.lastRejection = null;
          if (!firstStrike) await save();
          return { draftId: next.id, snapshotId: next.snapshotId, revision: next.revision, hash: next.hash,
            ...(proposal ? { proposalId: proposal.token } : {}), validationRequired: true,
            ...(amendedPattern?.unstagedPattern ? { unstagedPattern: amendedPattern.unstagedPattern } : {}),
            ...(command.patternStrike ? strikeHandoff(next) : {}), ...(forecast !== undefined ? { forecast } : {}) };
        } };
      }
      let deploymentQueue = Promise.resolve();
      for (const [name, tool] of Object.entries(tools)) {
        if (name === "draft_edit" || name === "set_captain_orders") continue;
        if (!Object.getOwnPropertyDescriptor(tool, "inputSchema").get && !tool.validate)
          tool.inputSchema = Typed.wire(tool.inputSchema);
        tool.validateInCall = true;
        const call = tool.call;
        const invoke = async (args = {}) => {
          invocationToolCalls++;
          const combatUX = combatSkirmish(current?.scenario?.id);
          const addressed = { turn: current?.turn, time: current?.time, phase: current?.phase };
          let result, problem, admitted = false;
          try {
            await check(!closing && name !== "report_game_defect");
            if (name === "report_game_defect" && !await readJSON(file("defect-report.json"), true)) await check();
            admitted = true;
            preflight(() => tool.validate ? tool.validate(args) : Typed.validate(args, tool.inputSchema, { tool: name }));
            result = await call(args);
            if (name === "edit_program" && result?.captainEffect?.length && state.lastCaptainRejection) {
              state.lastCaptainRejection.followedByDraftEditAt = now();
              await save();
            }
            return result;
          }
          catch (error) {
            problem = error;
            const suggestion = error.issues?.find(i => i.code === "CAPTAIN_PRESET_CONFLICT" && i.conflictingPreset);
            if (suggestion && current.phase === "planning" && !committed && !current.submitted && !current.resolving) {
              const recovery = forRegistry(readTools());
              const matchesPreset = p => (typeof p === "string" ? p : p.name) === suggestion.conflictingPreset;
              if (name === "edit_program" && args.snapshotId === snapshotId() && args.program?.presets?.some(matchesPreset))
                error.correctiveCall = recovery.call(name, { ...args, program: { ...args.program,
                  presets: args.program.presets.filter(p => !matchesPreset(p)) } });
              else if (name === "orders" && args.snapshotId === snapshotId())
                error.correctiveCall = recovery.call("open_program_editor", { snapshotId: args.snapshotId, ...(args.draftId ? { draftId: args.draftId } : {}) });
            }
            if (name === "inspect" && !error.correctiveCall && error.issues?.[0]?.code === "TYPED_FIELD") {
              const { path } = error.issues[0];
              const kinds = (tool.inputSchema.properties.kind.enum ?? Play.kinds);
              if (path === "input.kind" || path === "input.facet") error.correctiveCall = { tool: "inspect",
                arguments: { kind: kinds.includes(args.kind) ? args.kind : kinds.includes("ship") ? "ship" : "map",
                  ...(path === "input.facet" && args.kind !== "changes" && typeof args.id === "string" ? { id: args.id } : {}) } };
            }
            if (name === "inspect" && !error.correctiveCall && error.issues?.[0]?.code === "DECISION_FIELD" &&
                error.issues[0].path === "shipId" && args.facet === "full" && ["modules", "orders"].includes(args.kind) &&
                Object.keys(args).every(key => ["kind", "facet", "shipId", "snapshotId", "cursor"].includes(key)) &&
                current.own.some(ship => ship.id === args.shipId) &&
                (args.snapshotId === undefined || args.snapshotId === snapshotId())) {
              const { shipId, ...rest } = args, active = readTools();
              if (active.inspect) {
                try { error.correctiveCall = checkedCall(active, "inspect", { ...rest, id: shipId }); }
                catch (validation) { if (validation.code !== "INVALID_COMMAND") throw validation; }
              }
            }
            const retry = error.issues?.[0]?.retry;
            if (name === "inspect" && args.facet === "payload-risk" && retry && !error.correctiveCall)
              error.correctiveCall = checkedCall(tools, "inspect", retry);
            // Unclassified mutators fail closed. Read errors and preflight rejections cannot imply an uncertain send.
            if (error.hostFailure || error.acceptance === "unknown" ||
                (tool.mutatingWhen?.(args) ?? tool.mutating !== false) && !error.correctable && !error.readOnly) {
              delete error.correctable;
              state.toolFailure ||= errorDetails(error);
              await save(); operation.abort();
            } else error.correctable = true;
            const detail = toolError(error, { tools: Object.keys(tools) });
                  error.recovery = error.readOnly ?
              error.recovery || "Retry the same read within the current deadline. Use recovery_status for any separately pending submission." : detail.recovery;
            if (closing && name === "submit_debrief" && error.correctable && error.code === "DEBRIEF_INVALID")
              debriefValidation = debriefValidationSummary(error);
            if (name === "edit_program" && error.correctable) {
              state.lastCaptainRejection = { ...errorDetails(error), at: now(), snapshotId: snapshotId(),
                draftId: state.draft?.id ?? null };
              await save();
              error.recovery += " Exact captain rejection is retained at recovery_status.captainRejection.";
            }
            throw error;
          }
          finally {
            if (admitted && !closing && decisionWork(name, args)) {
              state.decisionActivity = { calls: (state.decisionActivity?.calls || 0) + 1, at: now(), tool: name,
                ok: !problem && !(name === "validate_draft" && result?.valid === false), ...addressed };
              await save();
            }
            if (combatUX && !closing) await require("./combat-ux.cjs").append(dir, { type: "tool", name, ...addressed,
              ok: !problem && !(name === "validate_draft" && result?.valid === false),
              codes: require("./combat-ux.cjs").codes(problem || (name === "validate_draft" ? result : null)),
              request: JSON.stringify(args).slice(0, 2000),
              ...(problem || name === "validate_draft" && result?.valid === false ? { message: problem?.message?.slice(0, 1000),
                recovery: (problem || result).recovery?.slice(0, 1000),
                issues: (problem || result).issues?.slice(0, 4).map(i =>
                ({ code: i.code, path: i.path, shipId: i.shipId, message: i.message?.slice(0, 300),
                  recovery: i.recovery?.slice(0, 500) })) } : {}) });
          }
        };
        tool.call = !closing && (current.phase === "deployment" &&
          ["deployment_strategy", "validate_draft"].includes(name) ||
          ["assemble", "edit_actions", "edit_program", "preview_pattern", "stage_pattern", "stage_encounter", "configure_squadron", "seal_draft", "continue_orders", "orders", "concede", "report_game_defect"].includes(name) ||
          tool.mutatingWhen) ? (args = {}) => {
            if (tool.mutatingWhen && !tool.mutatingWhen(args)) return invoke(args);
            const task = deploymentQueue.then(() => invoke(args));
            deploymentQueue = task.catch(() => {});
            operations.add(task);
            task.then(() => operations.delete(task), () => operations.delete(task));
            return task;
          } : invoke;
      }
      const providerKind = state.provider ?? "acp";
      if (!["acp", "sdk"].includes(providerKind)) throw fail("PLAYER_CONFIGURATION", "Unsupported persisted player provider.");
      const reasoningEffort = debrief.commanderReasoningEffort(state.reasoningEffort, providerKind);
      const configuration = `${providerKind}:${state.model}:${reasoningEffort ?? ""}`;
      if (providerConfiguration && providerConfiguration !== configuration)
        throw fail("PLAYER_CONFIGURATION", "A warm player requires its original provider, model and reasoning effort.");
      providerConfiguration = configuration;
      const agentFile = state.personaFile ? file(state.personaFile) : path.join(__dirname, ".github/agents/cbeams-player.md");
      if (state.personaFile && crypto.createHash("sha256").update(await fs.readFile(agentFile)).digest("hex") !== state.personaSha256)
        throw fail("PLAYER_CONFIGURATION", "The retained commander persona changed; restore its exact private file before resuming.");
      const selected = selectedProvider ||= (providerKind === "sdk" ? copilotSDK : copilotACP)({
        model: state.model, reasoningEffort, agentFile,
        // The planning clock and playDeadline bound each invocation; this provider ceiling is only a coarse backstop.
        sessionDirectory: file(providerKind), namespace: "game", maxToolCalls, operationTimeoutMs: 7 * 24 * 3600000,
        environment: playerEnvironment });
      monitor = setInterval(() => { check(!closing).catch(error => {
        // Drain the admitted offline stop receipt; other tool calls still use check().
        if (error.code === "PLAYER_PLAY_ENDED" && defectReportAdmitted) return;
        operation.abort();
      }); }, 500);
      // Map binaries are keyed to their allowlisted caption object, not a JSON clone.
      const readTools = () => Object.fromEntries((closing ? Object.keys(tools) :
        [...gameplayToolNamesFor(current.phase, experiment), ...patternNames, ...(current.phase === "planning" && advancedOpen ? ["edit_program"] : [])])
        .map(name => [name, name === "map" ? tools[name] : ToolContract.present(name,
          { ...tools[name], call: async (...args) => Play.agentEvidence(await tools[name].call(...args)) })]));
      const publishedTools = readTools();
      if (!closing && current.planningClock?.flagFall) await recordFlagFall(current.planningClock.flagFall);
      const continuity = { acceptedDeployments: state.metrics.deployments || 0, acceptedOrderDecisions: state.metrics.decisions || 0,
        lastAccepted: state.lastReceipt ? { ...acceptedReceipt(state.lastReceipt),
          ...(closing ? { message: undefined } : {}) } : undefined,
        storedDraft: state.draft ? { draftId: state.draft.id, snapshotId: state.draft.snapshotId,
          phase: state.draft.input.phase, lastValidated: !!current && !!state.draft.valid && state.draft.snapshotId === snapshotId(),
          stale: current ? state.draft.snapshotId !== Play.snapshot(Play.commander(current)) : null } : undefined,
        uncertainMutation: state.pending ? { action: state.pending.action, turn: state.pending.body.turn ?? null } : null };
      if (!closing && current.phase === "planning") continuity.plan = planningIntent(state);
      const promptView = closing ? null : Play.commander(current);
      const briefing = closing ? null : forRegistry(publishedTools).project(await publishView(promptView,
        context => current.phase === "deployment" ?
          { publicBriefing: publicDeploymentBriefing(), ...Play.briefing(promptView) } : Play.decisionTurnBrief(promptView,
            { ...context, initialDecision: firstOrdersDecision() })));
      if (briefing?.decisionBrief) {
        const { mustSee, exceptions } = briefing.decisionBrief;
        const encounter = encounterCue(publishedTools, promptView.source, briefing.snapshotId, state.draft, firstOrdersDecision());
        if (encounter) briefing.decisionBrief.encounter = encounter;
        if (strikePlanning) {
          const cue = missileStrikeCue(publishedTools, promptView, briefing.snapshotId, state.draft);
          if (cue) {
            if (cue.preview && firstOrdersDecision()) {
              const command = state.draft?.snapshotId === briefing.snapshotId ? state.draft.input.command : {};
              const { unbriefed } = Play.firstPlanningGaps(promptView, command);
              if (unbriefed.length) cue.requiredCaptainBriefs = { ...strikeHulls(unbriefed),
                action: "Brief these captains before sealing. Use action:brief or add briefAll at seal." };
            }
            briefing.decisionBrief.missileStrike = cue;
          }
        }
        boundaryReview = { snapshotId: briefing.snapshotId,
          notice: [mustSee, ...exceptions].find(w => w?.code === "MATERIAL_CHANGE_REVIEW") };
        if (firstOrdersDecision()) {
          const fit = state.deploymentStrategy?.fleetFit;
          const accepted = state.lastReceipt?.action === "deploy" && state.lastReceipt.hash === fit?.submissionHash;
          briefing.decisionBrief.fleetFit = fleetRoles((current.own || []).map(s => s.id), accepted ? fit?.roles?.committed : []);
        }
      }
      if (!closing && current.phase === "deployment") {
        delete briefing.publicRelicSites;
        delete briefing.objectiveRules;
        delete briefing.assembly;
        const publicBriefing = briefing.publicBriefing, id = hash({ snapshotId: snapshotId(), public: publicBriefing });
        if (Buffer.byteLength(JSON.stringify(publicBriefing)) > 65536)
          throw fail("PLAYER_CONFIGURATION", "Public deployment briefing exceeds 65536 JSON UTF-8 bytes; operator must provide a bounded complete briefing.");
        if (state.deploymentStrategy?.briefing.id !== id || state.deploymentStrategy.protocol !== deploymentStrategyContract.protocol) {
          const sequence = (state.deploymentStrategy?.sequence || 0) + 1;
          state.deploymentStrategy = { protocol: deploymentStrategyContract.protocol, sequence,
            briefing: { id, snapshotId: snapshotId(), buildId: state.buildId, public: publicBriefing, publishedAt: now(), sequence },
            strategy: null, fleetFit: null };
        }
        continuity.deploymentStrategy = strategyReport();
        await save();
      }
      const retryRefusal = !closing && state.lastError?.code === "PROVIDER_REFUSAL" &&
        state.providerRefusal?.snapshotId === snapshotId();
      if (retryRefusal) state.metrics.providerRefusalRetries = (state.metrics.providerRefusalRetries || 0) + 1;
      const turnBrief = retryRefusal ? { game: Play.gameFraming, role: "fleet commander", snapshotId: snapshotId(),
        phase: current.phase, turn: current.turn, epoch: current.time,
        continuation: `Continue this fictional game's paused turn with tools (retry ${state.providerRefusal.attempts} of 3). No game orders were submitted by the previous reply.`,
        mustSee: briefing.decisionBrief?.mustSee,
        ...(briefing.decisionBrief?.activeStrikeReview ? { activeStrikeReview: briefing.decisionBrief.activeStrikeReview } : {}),
        inspect: { tool: "inspect", kind: "board", facet: "briefing" },
        ...(state.draft?.valid && state.draft.snapshotId === snapshotId() ? {
          validatedDraft: { draftId: state.draft.id, snapshotId: snapshotId(),
            next: { tool: "seal_draft", draftId: state.draft.id, snapshotId: snapshotId() } } } : {}) } :
        briefing;
      const ownClock = closing ? null : current.planningClock ?? null;
      const invocationTurn = !closing && current.phase === "planning" ? current.turn : null;
      if (turnBrief?.decisionBrief?.commitment) delete turnBrief.decisionBrief.commitment.clock;
      if (turnBrief?.decisionBrief?.commitment) delete continuity.storedDraft;
      if (closing) delete continuity.storedDraft;
      if (!closing && ownClock) turnBrief.planningClock = { remainingSeconds: ownClock.remainingSeconds,
        incrementSeconds: ownClock.incrementSeconds, turnElapsedSeconds: ownClock.turnElapsedSeconds, state: ownClock.state,
        ...(ownClock.lowBank ? { lowBank: true } : {}),
      };
      if (!closing && ownClock?.flagFall && ownClock.flagFall.turn === current.turn - 1 &&
          state.notifiedFlagFallTurn !== ownClock.flagFall.turn) {
        const notice = { code: "PLANNING_CLOCK_FLAG_FALL", ...ownClock.flagFall };
        if (turnBrief.decisionBrief) {
          if (turnBrief.decisionBrief.mustSee) turnBrief.decisionBrief.exceptions.unshift(turnBrief.decisionBrief.mustSee);
          turnBrief.decisionBrief.mustSee = notice;
        } else turnBrief.flagFall = notice;
      }
      const planningIntroduction = !closing && current.phase === "planning" && state.phaseBriefs?.deployment &&
        !state.phaseBriefs.planning ? debrief.playerBriefForPhase("planning", { additions: true }) +
          clockBriefing(ownClock, current.decisionCadence) : "";
      if (turnBrief && !planningIntroduction) turnBrief.playProcess = debrief.commanderProcess(current.phase,
        { reminder: !!(state.phaseBriefs?.deployment || state.phaseBriefs?.planning) });
      deliveredTurnPrompt = turnBrief?.decisionBrief ? { snapshotId: turnBrief.snapshotId,
        tasks: JSON.stringify(turnBrief.decisionBrief.tasks), draftHash: state.draft?.hash } : null;
      invocationStartedAt = now();
      const absoluteDeadline = closing ? settings.debriefDeadline : settings.playDeadline;
      invocationTiming = closing ? null : planningTiming({ clock: ownClock, observedAt: currentAt ?? invocationStartedAt, now,
        playDeadline: absoluteDeadline ? parseDeadline(absoluteDeadline) : null, clockGraceMs,
        phase: current.phase, decisionCadence: current.decisionCadence });
      invocationDeadlineAt = closing ?
        Math.min(invocationStartedAt + promptTimeoutMs, absoluteDeadline ? parseDeadline(absoluteDeadline) : Infinity) :
        Math.min(invocationTiming.limitAt ?? Infinity, invocationTiming.running ? Infinity : invocationStartedAt + untimedTimeoutMs);
      const combatInvocation = !closing && combatSkirmish(current?.scenario?.id) ?
        { type: "decision", turn: current.turn, phase: current.phase, startedAt: invocationStartedAt } : null;
      const result = await measure(providerKind === "sdk" ? "sdk" : "acp", () => selected.run({
        publicBriefing: closing ? "" :
          `${debrief.playerBriefForPhase(current.phase)}${current.phase === "deployment" ? "" :
            `\n${JSON.stringify((() => {
              const briefing = Play.publicGeometry(Play.briefing(promptView, { publicOnly: true }));
              delete briefing.objectiveRules;
              return briefing;
            })())}`}` +
          (current.phase === "deployment" ? "" : clockBriefing(current.planningClock, current.decisionCadence)) +
          `\n${debrief.startupStrategyGuide(current.phase)}` +
          (state.briefing ? `\nAdditional mission:\n${state.briefing}` : "") +
          (experiment && state.notebook ? "\nYour own notebook from earlier games (written by you; advice to yourself, not orders; " +
            "prior games may have had different sides, roles, scenarios or rules — verify against current rules):\n" + state.notebook : ""),
        prompt: `${closing ? `${debrief.debriefBrief}\n${JSON.stringify({closeoutHash:closeout.request.closeoutHash, context:closeout.request.context || closeout.request.evidence})}` +
          (Object.hasOwn(closeout.request.schema, "notebook") ? `\nCurrent game id: ${state.matchId}\n` +
            `Notebook revision instructions: ${closeout.request.schema.notebook}\nUse reflection.notebook or notebookEdit:{append:text}|{replace:{find:uniquePriorSection,text:replacement}}.\nPrior notebook:\n${state.notebook || "(empty)"}` : "") : JSON.stringify(turnBrief)}
Own action state: ${JSON.stringify(continuity)}${closing && closeout.request.debriefBriefing ?
          `\nAdditional debrief questions (answer within the existing reflection fields; retain every required section, without adding schema fields):\n${closeout.request.debriefBriefing}` : ""}${closing && state.lastError?.code === "PLAYER_INCOMPLETE" ?
          `\nDebrief recovery: ${debriefRecovery}` + (state.lastError.fields?.debriefValidation ?
            `\nPrevious debrief validation: ${JSON.stringify(debriefValidationSummary(state.lastError.fields.debriefValidation))}` : "") : ""}${!closing ?
          `\n${planningIntroduction ? planningIntroduction + "\n" : ""}Action: ${current.phase === "deployment" ?
            "record strategy → edit fleet → validate → fleet_fit → seal_draft." : "revise or explicitly retain this whole-fleet decision."}` : ""}`,
      tools: publishedTools, readTools }, { signal: AbortSignal.any([operation.signal,
        AbortSignal.timeout(Math.max(1, invocationDeadlineAt - now()))]), deadlineAt: invocationDeadlineAt,
        ...(invocationTiming ? { timing: { text: invocationTiming.text, fields: invocationTiming.fields } } : {}) }),
        invocationDeadlineAt).finally(async () => {
        if (combatInvocation) await require("./combat-ux.cjs").append(dir, { ...combatInvocation,
          endedAt: now(), calls: invocationToolCalls, committed });
      });
      if (state.toolFailure) throw Object.assign(fail(state.toolFailure.code, "A game operation requires recovery."), state.toolFailure);
      if (turnBrief?.decisionBrief?.mustSee?.code === "PLANNING_CLOCK_FLAG_FALL")
        state.notifiedFlagFallTurn = turnBrief.decisionBrief.mustSee.turn;
      state.sessionId = result.metadata?.sessionId ?? state.sessionId ?? null;
      if (!closing) state.phaseBriefs = { ...state.phaseBriefs, [promptView.source.phase]: true };
      state.providerMetadata = result.metadata ?? null;
      const deliveredFall = !closing && current.planningClock?.flagFall;
      if (invocationTurn !== null && deliveredFall?.turn >= invocationTurn &&
          !(state.draft?.input.phase === "orders" && state.draft.input.turn > deliveredFall.turn)) {
        await recordFlagFall(deliveredFall);
        // The delivered server continuation ends this invocation without inventing a player receipt.
        committed = true;
      }
      if (!closing && current?.phase === "complete") {
        delete state.providerRefusal;
        state.failures = 0; state.nextAttemptAt = 0; state.lastError = null;
        if (!experiment) {
          state.phase = "complete"; state.terminalReason = "complete";
        } else {
          await prepareOwnCloseout(current, { terminalReason: "complete" });
          const closeout = await debrief.status({ playerFile: file("player.json"), out: file("debrief.json") });
          state.terminalReason = closeout.closeout.terminalReason;
          state.phase = "debriefing";
        }
        await save();
        return state;
      }
      if (closing) {
        const proof = await debrief.status({ playerFile: file("player.json"), out: file("debrief.json") });
        if (proof.debriefStatus !== "complete") throw Object.assign(fail("PLAYER_INCOMPLETE", "Player has not submitted its reflection."),
          { recovery: debriefRecovery, ...(debriefValidation ? { fields: { debriefValidation } } : {}) });
        state.phase = "complete";
      } else {
        if (isProviderRefusal(result.text, invocationToolCalls || result.metadata?.toolCalls?.length || 0) && !committed && !gameplayStopped) {
          const attempts = state.providerRefusal?.snapshotId === snapshotId() ? state.providerRefusal.attempts + 1 : 1;
          state.providerRefusal = { snapshotId: snapshotId(), attempts, limit: 4 };
          state.metrics.providerRefusals = (state.metrics.providerRefusals || 0) + 1;
          throw Object.assign(fail("PROVIDER_REFUSAL", "The provider declined this fictional game turn without using tools; no orders were submitted."),
            { refusalAttempts: attempts, refusalLimit: 4, retryExhausted: attempts >= 4,
              recovery: attempts >= 4 ? "Operator review required after three refused continuations. Preserve this conversation, draft and receipts; never auto-seal." :
                "The controller will retry with a short game-framed continuation in the same conversation after backoff; the full brief remains available via inspect." });
        }
        delete state.providerRefusal;
        if (!committed && !gameplayStopped) {
          const mustSee = Play.unsealedDecision(Play.commander(current), { draft: state.draft, decisionEnded: true });
          throw Object.assign(fail("PLAYER_INCOMPLETE", mustSee?.message || "Player has not submitted its deployment."),
            mustSee ? { mustSee } : {});
        }
        state.phase = gameplayStopped ? "ready" : "waiting";
      }
      state.failures = 0; state.nextAttemptAt = 0; state.lastError = null; await save();
      return state;
    } catch (error) {
      if (!state) throw error;
      if (state.toolFailure) error = Object.assign(fail(state.toolFailure.code, "Recover the pending game operation."), state.toolFailure);
      if ((await readJSON(file("control.json"))).paused) error = fail("PLAYER_PAUSED", "Operator paused this player.");
      else if (aborted) error = fail("PLAYER_TRANSPORT", "Player process stopped; reconnect on restart.");
      else if (!closing && !state.toolFailure && (error.code === "PLAYER_PLAY_ENDED" ||
          ["CAPTAIN_TRANSPORT", "CAPTAIN_ABORTED", "PLAYER_INCOMPLETE", "PROVIDER_REFUSAL"].includes(error.code) &&
          (gameplayStopped || await Defect.stop(state.stopDirectory, player.matchId, state.logDir))))
        error = fail("PLAYER_PLAY_ENDED", "Gameplay stopped unfinished; next step starts offline same-session debrief.");
      else if (settings.playDeadline && now() >= parseDeadline(settings.playDeadline) &&
          !await readJSON(file("debrief.json"), true))
        error = fail("PLAYER_PLAY_ENDED", "Gameplay expired during an operation; next step starts offline same-session debrief.");
      state.phase = recovery(error);
      state.lastError = state.toolFailure?.code && state.toolFailure.code === error.code ? state.toolFailure : errorDetails(error);
      if (!error.readOnly && !error.receiptPending) state.failures++;
      state.nextAttemptAt = state.phase === "recovering" ? now() +
        (error.readOnly ? 1000 : error.receiptPending ? 2000 : Math.min(60000, 1000 * 2 ** Math.min(state.failures - 1, 6))) : 0;
      await save(); return state;
    } finally {
      clearInterval(monitor);
      signal?.removeEventListener("abort", abort);
      operation.abort();
      await Promise.allSettled([...operations]);
      try { if (state) { state.activity = null; state.updatedAt = now(); await save(); } }
      finally {
        try { if (["complete", "blocked", "paused"].includes(state?.phase)) await selectedProvider?.close?.(); }
        finally { await release(); }
      }
    }
  }
  return { step, close: async () => { await selectedProvider?.close?.(); } };
}
async function main(argv) {
  const action = argv.shift(), options = {};
  if (!action || ["help", "--help"].includes(action)) {
    console.log("Persistent player: init|run|pause|resume|continue|status --dir PRIVATE_DIR\n" +
      "init requires --player OWN_CREDENTIAL --model MODEL; --provider sdk|acp (default acp). No gameplay deadline by default.\n" +
      "SDK init accepts --reasoning-effort low|medium|high|xhigh|max; resume retains the original effort.\n" +
      "init defaults to loopback HTTP; --allow-remote-origin HTTPS_ORIGIN pins one HTTPS server (mount path stays in the credential).\n" +
      "Optional experiment: --play-until ISO --debrief-until ISO; use --debrief-until none for completion-based debrief.\n" +
      "pause stops model/game I/O; resume clears the operator gate, then run reconnects the same session.\n" +
      "Delivered engine transition failures block play for host/operator recovery, preserving pending commands, receipts and session identity.\n" +
      "continue --id ID --reason TEXT --play-until ISO --debrief-until ISO|none archives a verified completed nonterminal closeout; remains paused.");
    return;
  }
  while (argv.length) {
    const key = argv.shift();
    if (!["--dir", "--player", "--model", "--provider", "--reasoning-effort", "--play-until", "--debrief-until", "--id", "--reason",
      "--log-dir", "--allow-remote-origin"].includes(key) || !argv.length)
      throw fail("PLAYER_CONFIGURATION", "Use init|run|resume|pause|status --dir DIR; init also needs --player FILE --model MODEL.");
    options[key.slice(2)] = argv.shift();
  }
  const allowed = action === "init" ? ["dir", "player", "model", "provider", "reasoning-effort", "play-until", "debrief-until", "log-dir", "allow-remote-origin"] :
    action === "resume" ? ["dir", "play-until", "debrief-until"] :
      action === "continue" ? ["dir", "id", "reason", "play-until", "debrief-until"] : ["dir"];
  if (Object.keys(options).some(key => !allowed.includes(key))) throw fail("PLAYER_CONFIGURATION", "Unsupported option for this operation.");
  if (!options.dir) throw fail("PLAYER_CONFIGURATION", "--dir is required.");
  const debriefUntil = options["debrief-until"] === "none" ? null : options["debrief-until"];
  if (action === "init") await initialize({ dir: options.dir, playerFile: options.player, model: options.model,
    provider: options.provider ?? "acp", reasoningEffort: options["reasoning-effort"],
    logDir: options["log-dir"] ?? null, allowRemoteOrigin: options["allow-remote-origin"] ?? null,
    playDeadline: options["play-until"] ?? null, debriefDeadline: debriefUntil ?? null });
  else if (action === "pause") await control(options.dir, { paused: true });
  else if (action === "resume") await control(options.dir, { paused: false,
    ...(options["play-until"] ? { playDeadline: options["play-until"] } : {}),
    ...(debriefUntil !== undefined ? { debriefDeadline: debriefUntil } : {}) });
  else if (action === "continue") await continueExperiment({ dir: options.dir, id: options.id, reason: options.reason,
    playDeadline: options["play-until"], debriefDeadline: debriefUntil });
  else if (action === "run") {
    const releaseRunner = await lock(path.join(path.resolve(options.dir), "runner-lock"));
    const stop = new AbortController(), abort = () => stop.abort();
    process.once("SIGINT", abort); process.once("SIGTERM", abort);
    const runtime = playerRuntime(options.dir);
    try {
      while (!stop.signal.aborted) {
        const state = await runtime.step({ signal: stop.signal });
        console.log(JSON.stringify({ phase: state.phase, lastError: state.lastError, nextAttemptAt: state.nextAttemptAt }));
        if (["complete", "blocked", "paused"].includes(state.phase)) {
          if (state.phase === "blocked") process.exitCode = 2;
          break;
        }
        try { await sleep(Math.max(1000, state.nextAttemptAt - Date.now()), undefined, { signal: stop.signal }); }
        catch (error) { if (!stop.signal.aborted) throw error; }
      }
    } finally {
      process.removeListener("SIGINT", abort); process.removeListener("SIGTERM", abort);
      try { await runtime.close(); } finally { await releaseRunner(); }
    }
  } else if (action !== "status") throw fail("PLAYER_CONFIGURATION", "Unknown player operation.");
  console.log(JSON.stringify(await status(options.dir), null, 2));
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ code: error.code || "PLAYER_INTERNAL", message: "Player controller operation failed." }));
  process.exitCode = 1;
});
module.exports = { initialize, control, status, continueExperiment, prepareCloseout, recovery, playerRuntime, commandBrief, playerEnvironment, gameplayToolNames, deploymentToolNames, gameplayToolNamesFor, deploymentStrategyContract, isProviderRefusal, planningTiming, COMMANDER_TOOL_CALLS };
