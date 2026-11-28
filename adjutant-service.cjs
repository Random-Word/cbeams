"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const { atomicJSON, lock, privateDirectory, readJSON } = require("./durable-store.cjs");
const { installedRuntime, sessionOptions } = require("./officer-sdk.cjs");
const { cleanText, speechInput, synthesizeSpeech, ttsAvailable } = require("./adjutant-audio.cjs");
const { MATCH_ID, fail } = require("./adjutant-http.cjs");
const Play = require("./play-state.js");
const Commands = require("./play-commands.js");
const Catalogue = require("./fleet-catalogue.js");
const Schema = require("./closed-tool-schema.cjs");
const Tutorial = require("./tutorial-scenario.js");

const MODEL = "gpt-6.2-sol";
const TIMEOUT = 120000;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const pick = (value, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(value || {}, key)).map(key => [key, value[key]]));
const str = maxLength => ({ type: "string", minLength: 1, maxLength });
const id = str(320), note = str(400), num = { type: "number" };
const layer = Schema.enumeration(0, 1, 2);
const ids = { ...Schema.list(id, 1, 300), uniqueItems: true };
const facets = ["summary", "fleet", "contacts", "relics", "turnReport", "alerts", "catalog", "draft", "tutorial"];
const cameraActions = ["focus", "layer", "panZoom", "fitSystem", "fitSelection", "fitDeployment", "follow"];
const uiTargets = ["deploy", "seal", "awaitingOrders", "continueRemaining", "fleetBuilder", "budget", "flightToolbar",
  "sensorAim", "captainProgram", "layers", "contacts", "timeScrubber", "objectives", "menu", "help", "adjutant",
  "tutorialCard", "weapons", "strike", "gateway"];
const tools = [
  ["inspect_situation", "Read a facet of the Admiral's delivered situation, catalogue, or browser draft.", { facet: Schema.enumeration(...facets) }],
  ["inspect_ship", "Inspect an own hull, its installed hardware, orders and captain program.", { shipId: id }],
  ["inspect_contact", "Inspect a delivered contact or bearing with its uncertainty and spectral evidence.", { contactId: id }],
  ["inspect_screen", "Read current browser context and view the supplied tactical image, when available.", {}],
  ["validate_deployment", "Check an editable deployment plan as the player without deploying.", { plan: Commands.deployment }],
  ["preview_orders", "Preview orders without sealing. For a comparison omit command and supply a common horizon.", {
    command: Commands.command, horizon: { ...num, minimum: .05, maximum: 21600 },
    alternatives: Schema.list(Schema.record({ name: str(80), command: Commands.command }), 1, 4) }, []],
  ["preview_ballistic", "Calculate a ballistic aim from own navigation and public geometry. Body uses the game's {request} envelope.",
    { body: Schema.record({ request: Commands.ballisticAim }) }],
  ["camera_action", "Move the player's map view, without selecting or issuing orders.", {
    action: Schema.enumeration(...cameraActions), targetId: id, layer, x: num, y: num, radius: { ...num, exclusiveMinimum: 0 } }, ["action"]],
  ["ping_ui", "Highlight a map point or a named browser control without activating it.", {
    kind: Schema.enumeration("map", "control"), targetId: id, uiTarget: Schema.enumeration(...uiTargets),
    layer, x: num, y: num, label: str(120), tone: str(40) }, ["kind"]],
  ["stage_deployment", "Validate and stage an editable fleet plan or catalogue preset for the Admiral's review. Does not deploy.", {
    preset: id, plan: Commands.deployment, note }, []],
  ["stage_orders", "Validate or preview edits to the browser draft. Set replace only to replace the entire draft. Does not seal.", {
    groups: { ...Commands.command.properties.groups, minItems: 1, maxItems: 300 }, continueIds: ids, holdIds: ids,
    duration: { type: "integer", minimum: 1 }, replace: { type: "boolean" }, note }, []],
  ["deploy_fleet", "Ask the browser to deploy the reviewed draft through its ordinary deployment flow. Requires the Admiral's explicit request in this message.", {}],
  ["seal_orders", "Ask the browser to seal the reviewed draft through its ordinary seal flow. Requires the Admiral's explicit request in this message.", {}],
  ["captain_voice", "Request a short spoken line from a surviving own ship, up to three lines per reply.", { shipId: id, line: str(240) }],
].map(([name, description, properties, required]) => {
  const definition = Schema.record(properties, required);
  return { name, description, parameters: Schema.wire(definition), definition };
});

const tutorialIds = { ...Schema.list(Schema.enumeration(...Tutorial.STEP_IDS), 0, Tutorial.STEP_IDS.length), uniqueItems: true };
const tutorialContext = Schema.record({
  version: { const: Tutorial.VERSION }, presetId: { const: Tutorial.PRESET_ID },
  activeStepId: Schema.enumeration(null, ...Tutorial.STEP_IDS), observedIds: tutorialIds, skippedIds: tutorialIds,
  blockerCode: Schema.enumeration(null, ...Tutorial.BLOCKER_CODES), evidenceRef: Schema.enumeration(null, ...Tutorial.EVIDENCE_REFS),
  coaching: Schema.enumeration("guided", "quiet"),
});
function inputContext(value) {
  if (value === undefined) return {};
  if (!record(value) || Buffer.byteLength(JSON.stringify(value)) > 32 * 1024)
    throw fail(400, "ADJUTANT_CONTEXT", "Provide a browser context object of up to 32 KiB.");
  const context = pick(value, ["phase", "turn", "time", "layer", "view", "camera", "selection", "selectedShipId", "selectedShipIds",
    "selectedContactId", "selectedBodyId", "overlays", "openPanels", "viewport", "draft", "draftRevision", "draftError", "tutorial"]);
  if (Object.hasOwn(context, "tutorial")) {
    try { Schema.validate(context.tutorial, tutorialContext); }
    catch { throw fail(400, "ADJUTANT_CONTEXT", "Provide a valid Ember Watch tutorial context."); }
    if (context.tutorial.observedIds.some(id => context.tutorial.skippedIds.includes(id)) ||
        [...context.tutorial.observedIds, ...context.tutorial.skippedIds].includes(context.tutorial.activeStepId))
      throw fail(400, "ADJUTANT_CONTEXT", "Tutorial milestone states must not overlap.");
  }
  return context;
}

function inputImage(screenshot) {
  if (screenshot === undefined) return null;
  const { data, mimeType } = screenshot || {};
  if (typeof data !== "string" || !data.length || data.length > 512 * 1024 || data.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || !["image/jpeg", "image/png"].includes(mimeType))
    throw fail(400, "ADJUTANT_SCREENSHOT", "Provide a base64 JPEG or PNG of at most 512 KiB.");
  return { type: "image", data, mimeType };
}

function response(data, resultType = "success", image) {
  let textResultForLlm = JSON.stringify(data ?? null);
  if (Buffer.byteLength(textResultForLlm) > 16384) {
    const reduced = { omitted: [], truncated: true };
    for (const [key, value] of Object.entries(data)) {
      if (Array.isArray(value)) {
        reduced[key] = [];
        for (const row of value) {
          reduced[key].push(row);
          if (Buffer.byteLength(JSON.stringify(reduced)) > 14000) { reduced[key].pop(); break; }
        }
        if (reduced[key].length !== value.length) reduced.omitted.push({ field: key, count: value.length - reduced[key].length });
      } else {
        reduced[key] = value;
        if (Buffer.byteLength(JSON.stringify(reduced)) > 14000) { delete reduced[key]; reduced.omitted.push({ field: key }); }
      }
    }
    textResultForLlm = JSON.stringify(reduced);
  }
  return { textResultForLlm, resultType, ...(image ? { binaryResultsForLlm: [image] } : {}) };
}

function toolFailure(error) {
  return response({ ok: false, code: error.code || "ADJUTANT_TOOL_FAILED",
    message: error.status && error.status < 500 || error.issues ? error.message : "The private tool could not complete its request.",
    ...pick(error, ["issues", "recovery"]) }, "failure");
}

async function review(run) {
  const result = await run;
  if (result?.ok === false || result?.valid === false) throw Object.assign(
    fail(400, result.code || "INVALID_COMMAND", result.error || result.message || "The game declined this draft."),
    { issues: result.issues });
  return result;
}

function list(rows, max = 24) {
  return { rows: rows.slice(0, max), total: rows.length, omitted: Math.max(0, rows.length - max) };
}

const shipRow = ship => pick(ship, ["id", "name", "alive", "layer", "x", "y", "vx", "vy", "hp", "maxHp",
  "modules", "cargoCount", "cargoCapacity", "carryingRelic", "localFleetId"]);

function deliveredContact(view, contactId) {
  return Play.resolveReceiverContact(view, contactId).contact;
}

function shortContact(view, contact) {
  return { ...pick(contact, ["id", "kind", "layer", "x", "y", "bearing", "positionSigma", "bearingSigma", "stale"]),
    age: Play.contactAge(view, contact) };
}

function contactEvidence(view, contact) {
  const result = { ...shortContact(view, contact), ...pick(contact, ["vx", "vy", "velocitySigma", "covariance", "positionCovariance",
    "measurementEpoch", "stateEpoch", "epoch", "receivedAt", "deliveredAt", "measuredPower", "measuredSNR", "measuredNoise",
    "bands", "crossFix", "provenance", "observationId", "measurement", "sourceId", "ownerId"]) };
  if (contact.kind === "bearing") result.wedge = {
    origin: { x: contact.receiverX, y: contact.receiverY }, direction: contact.bearing,
    uncertainty: contact.bearingSigma ?? contact.sigma, range: null,
  };
  return result;
}

function commitIntent(message, phase) {
  if (/[?？]/u.test(message)) return false;
  const text = cleanText(message).toLowerCase().replace(/[.!]+$/u, "").trim();
  const order = phase === "deployment" ? /^(?:deploy(?: (?:it|the fleet|this fleet))?|seal deployment)$/ :
    /^(?:seal(?: (?:it|(?:the |these |my )?orders))?|end (?:the |this |my )?turn)$/;
  return order.test(text.replace(/^(?:(?:adjutant|looks good|approved)[,.!:]?\s+)*/u, "")
    .replace(/^please\s+|\s+please$/gu, ""));
}

function forecastSummary(result) {
  if (result.alternatives) return { ...pick(result, ["turn", "start", "horizon", "basis"]),
    alternatives: result.alternatives.map(({ name, error, forecast }) => ({ name, ...(error ? { error } : { forecast: forecastSummary(forecast) }) })) };
  return { ...pick(result, ["ok", "turn", "start", "end", "horizon", "basis", "assumes", "assumptions", "stopReason", "warnings", "notices", "validation"]),
    ...(result.paths ? { paths: result.paths.map(row => ({ ...pick(row, ["id", "issues", "arrival", "terminal", "clearance"]),
      start: row.points?.[0], end: row.points?.at(-1) })) } : {}) };
}

function validationDetails(result) {
  const issues = rows => list((rows || []).map(row => pick(row, ["code", "path", "shipId", "shipIds", "legIndex",
    "message", "recovery", "actual", "limit"])), 6);
  return { ...pick(result, ["valid", "ok", "spent", "unspent", "budget", "duration", "forecastCoverage"]),
    warnings: issues(result.warnings), issues: issues(result.issues), defaults: list(result.defaults || [], 4) };
}

function turnTools({ observation, uiContext, image, adapter, signal, message }) {
  const view = Play.commander(observation), { side, turn, phase } = observation;
  const uiActions = [], captainLines = [];
  let sentImage = false, actionBytes = 0;
  const draft = record(uiContext.draft) ? uiContext.draft : {};
  // The browser may have retained a draft from a different turn.
  const draftCurrent = (uiContext.turn === undefined || uiContext.turn === turn) &&
    (uiContext.phase === undefined || uiContext.phase === phase);
  let draftPlan = draftCurrent ? draft.plan : undefined, draftCommand = draftCurrent ? draft.command : undefined;
  const surviving = view.own.filter(s => s.alive !== false && (!s.inventory || s.inventory.some(m => m.hp > 0)));
  const ownShip = (shipId, live = false) => {
    const ship = (live ? surviving : view.own).find(s => s.id === shipId);
    if (!ship) throw fail(400, "ADJUTANT_OWN_SHIP", live ? "Choose a surviving own hull." : "Choose an own hull from this observation.");
    return ship;
  };
  const mapTarget = targetId => {
    if (targetId !== undefined && !view.own.some(s => s.id === targetId) && !view.bodies.some(b => b.id === targetId) &&
        !observation.gateways?.some(g => g.id === targetId) && !deliveredContact(view, targetId))
      throw fail(400, "ADJUTANT_MAP_TARGET", "Choose an own hull, public body or gateway, or delivered contact.");
  };
  const checkEditable = expected => {
    if (phase !== expected || observation.submitted || observation.resolving || observation.operatorPaused)
      throw fail(409, "ADJUTANT_DRAFT_PHASE", `No editable ${expected} draft at this boundary.`);
    if (!draftCurrent) throw fail(409, "ADJUTANT_DRAFT_STALE", "Refresh the browser draft before making changes.");
  };
  const recheckBoundary = async () => {
    signal.throwIfAborted();
    const current = await adapter.getObservation();
    signal.throwIfAborted();
    if (current.side !== side || current.turn !== turn || current.phase !== phase || current.submitted || current.resolving ||
        current.operatorPaused || current.boundaryRevision !== observation.boundaryRevision)
      throw fail(409, "ADJUTANT_DRAFT_STALE", "The match moved to another boundary; review the new position before staging.");
  };
  const queue = action => {
    signal.throwIfAborted();
    const bytes = Buffer.byteLength(JSON.stringify(action));
    if (uiActions.length >= 12 || actionBytes + bytes > 96 * 1024)
      throw fail(429, "ADJUTANT_ACTION_LIMIT", "Too many browser actions for this reply. Review the current draft first.");
    actionBytes += bytes;
    uiActions.push(action);
    return { queued: true, stagedOnly: true };
  };
  const ensureNoCommit = () => {
    if (uiActions.some(action => action.type.startsWith("commit_")))
      throw fail(409, "ADJUTANT_COMMIT_PENDING", "No edits after requesting commitment of the reviewed draft.");
  };
  const commit = async (expected, type) => {
    checkEditable(expected);
    if (!commitIntent(message, expected))
      throw fail(403, "ADJUTANT_COMMIT_INTENT", expected === "deployment" ?
        "Only an explicit request in this message can authorize deployment. Ask the Admiral to say “deploy the fleet”." :
        "Only an explicit request in this message can authorize sealing. Ask the Admiral to say “seal orders” or “end turn”.");
    if (uiActions.some(action => /^(?:stage|commit)_/.test(action.type)))
      throw fail(409, "ADJUTANT_COMMIT_REVIEW", "Review the current draft. Do not edit and commit in the same reply.");
    await recheckBoundary();
    const revision = uiContext.draftRevision ?? draft.revision;
    queue({ type, turn, boundaryRevision: observation.boundaryRevision,
      ...(Number.isSafeInteger(revision) && revision >= 0 ? { draftRevision: revision } : {}) });
    return { queued: true, requiresOrdinaryBrowserSeal: true };
  };
  return { uiActions, captainLines, recheckBoundary, handlers: {
    inspect_situation: ({ facet }) => ({
      summary: () => ({ ...pick(observation, ["phase", "turn", "time", "side", "submitted", "resolving", "readiness",
        "planningClock", "rollout", "outcome"]), ownHulls: view.own.length, survivingHulls: surviving.length,
        deliveredContacts: view.contacts.length, budget: view.rules.budget, objectives: view.publicRelicSites }),
      fleet: () => list(view.own.map(shipRow)),
      contacts: () => list(view.contacts.map(contact => shortContact(view, contact))),
      relics: () => ({ publicSites: view.publicRelicSites, delivered: view.relic }),
      turnReport: () => observation.turnReport ?? null,
      alerts: () => ({ alerts: observation.alerts ?? [], byShip: view.own.filter(s => s.alerts?.length)
        .map(s => ({ shipId: s.id, alerts: s.alerts })), events: list(view.events.slice(-24)), failure: observation.transitionFailure }),
      catalog: () => ({ costs: observation.costs, physics: observation.physics, budget: view.rules.budget,
        presets: Catalogue.index(observation.costs ?? {}, view.rules.budget, observation.physics) }),
      draft: () => ({ draftCurrent, phase, turn, draftRevision: uiContext.draftRevision ?? draft.revision,
        plan: draftPlan ?? observation.plan, command: draftCommand, pending: observation.ownPending, submitted: observation.submitted }),
      tutorial: () => {
        if (observation.preset !== Tutorial.PRESET_ID || side !== "a") return null;
        const progress = Tutorial.evaluateMilestones({ view: observation,
          uiContext: { plan: draftPlan }, priorState: uiContext.tutorial });
        const step = Tutorial.MILESTONES.find(row => row.id === progress.activeStepId);
        const acceptedHint = uiContext.tutorial?.activeStepId === step?.id ? uiContext.tutorial.evidenceRef : null;
        return { activeStepId: step?.id ?? null, goal: step?.title ?? null,
          conditions: step ? progress.conditions[step.id].map(chip =>
            acceptedHint === "gateway-forecast" && chip.label === "Crossing forecast" ? { ...chip, met: true } : chip) : [],
          conceptNotes: step?.conceptNotes ?? [], blockerCode: progress.blockerCode,
          evidenceRef: acceptedHint ?? progress.evidenceRef };
      },
    })[facet](),
    inspect_ship: ({ shipId }) => {
      const ship = ownShip(shipId);
      return { ...shipRow(ship), inventory: ship.inventory, cargoModules: ship.cargoModules,
        standing: pick(ship, ["flight", "flightProgress", "systems", "moduleMissions"]),
        draft: draftCommand?.groups?.filter?.(g => g?.shipIds?.includes?.(shipId)),
        captain: pick(ship.captain, ["program", "fleetDirective", "revision"]) };
    },
    inspect_contact: ({ contactId }) => {
      const contact = deliveredContact(view, contactId);
      if (!contact) throw fail(400, "ADJUTANT_CONTACT", "Choose a current delivered contact or an exact receiver address.");
      return contactEvidence(view, contact);
    },
    inspect_screen: () => {
      const result = response(uiContext, "success", sentImage ? null : image);
      sentImage ||= !!image;
      return result;
    },
    validate_deployment: async ({ plan }) => validationDetails(await review(adapter.validate({ phase: "deployment", plan }))),
    preview_orders: async ({ command, horizon, alternatives }) => {
      if (alternatives ? command !== undefined || horizon === undefined : command === undefined)
        throw fail(400, "ADJUTANT_PREVIEW", "Supply command, or alternatives with a common horizon, not both.");
      return forecastSummary(await review(adapter.preview({ turn, command, ...(horizon !== undefined ? { horizon } : {}),
        ...(alternatives !== undefined ? { alternatives } : {}) })));
    },
    preview_ballistic: async ({ body }) => review(adapter.ballistic({ turn, ...body })),
    camera_action: args => {
      const { action, targetId, layer, x, y, radius } = args;
      if (action === "focus" && !targetId || action === "layer" && layer === undefined ||
          action === "panZoom" && [x, y, radius].some(v => v === undefined))
        throw fail(400, "ADJUTANT_CAMERA", "Focus needs targetId, layer needs layer, and panZoom needs x, y and radius.");
      mapTarget(targetId);
      return queue({ type: "camera_action", ...args });
    },
    ping_ui: args => {
      const { kind, targetId, uiTarget, x, y } = args;
      if (kind === "control" ? !uiTarget || targetId !== undefined || x !== undefined || y !== undefined :
        uiTarget !== undefined || !targetId && (x === undefined || y === undefined))
        throw fail(400, "ADJUTANT_PING", "Choose a named control or a map target or point.");
      mapTarget(targetId);
      return queue({ type: "ping_ui", ...args });
    },
    stage_deployment: async ({ preset, plan, note }) => {
      checkEditable("deployment");
      ensureNoCommit();
      if (!preset && !plan) throw fail(400, "ADJUTANT_DEPLOYMENT", "Supply a plan or catalogue preset.");
      if (preset) Catalogue.get(preset);
      const proposed = plan ?? Catalogue.instantiate(preset, observation.plan, {
        side, costs: observation.costs, budget: view.rules.budget, phase, submitted: observation.submitted });
      const validation = await review(adapter.validate({ phase: "deployment", plan: proposed }));
      await recheckBoundary();
      const staged = queue({ type: "stage_deployment", preset, plan: proposed, note });
      draftPlan = proposed;
      return { ...staged, validation: validationDetails(validation) };
    },
    stage_orders: async ({ groups, continueIds, holdIds, duration, replace, note }) => {
      checkEditable("planning");
      ensureNoCommit();
      if (!groups && !continueIds && !holdIds && duration === undefined)
        throw fail(400, "ADJUTANT_ORDERS", "Supply order groups, continue or hold IDs, or a duration.");
      const touched = [...(groups || []).flatMap(group => group.shipIds), ...(continueIds || []), ...(holdIds || [])];
      if (new Set(touched).size !== touched.length) throw fail(400, "ADJUTANT_ORDERS", "Address each hull once per staged change.");
      touched.forEach(shipId => ownShip(shipId, true));
      if (!replace && draftCommand) Schema.validate(draftCommand, Commands.command);
      let next = { phase: "orders", turn, command: replace ? {} : draftCommand ?? {} };
      for (const { shipIds, ...patch } of groups || []) next = Commands.compose(next, { shipIds, patch }, observation);
      next = Commands.compose(next, { ...(continueIds ? { continue: continueIds } : {}),
        ...(holdIds ? { hold: holdIds } : {}), ...(duration !== undefined ? { rollout: { duration } } : {}) }, observation);
      const command = next.command;
      const coverage = Commands.orderCoverage(view.own, command, observation.time);
      const full = !coverage.unaddressed.length;
      const result = full ? await review(adapter.validate({ phase: "orders", turn, command })) :
        await review(adapter.preview({ turn, command }));
      if (!full) {
        const issues = result.paths?.filter(row => row.failure?.code === "PREDICTED_SURFACE_IMPACT")
          .map(row => ({ ...row.failure, shipId: row.id }));
        if (issues?.length) throw Object.assign(fail(400, "INVALID_COMMAND", "The trajectory intersects a public surface."), { issues });
      }
      await recheckBoundary();
      const staged = queue({ type: "stage_orders", groups, continueIds, holdIds, duration, replace, note });
      draftCommand = command;
      return { ...staged, [full ? "validation" : "preview"]: full ? validationDetails(result) : forecastSummary(result),
        awaitingOrders: coverage.unaddressed.map(s => s.shipId) };
    },
    deploy_fleet: () => commit("deployment", "commit_deploy"),
    seal_orders: () => commit("planning", "commit_orders"),
    captain_voice: ({ shipId, line }) => {
      const ship = ownShip(shipId, true), spoken = cleanText(line);
      if (!spoken || captainLines.length >= 3)
        throw fail(400, "ADJUTANT_CAPTAIN_VOICE", "Provide a nonempty line; up to three own captain lines per reply.");
      captainLines.push({ shipId, shipName: ship.name ?? ship.id, line: spoken });
      return { queued: true };
    },
  } };
}

async function copilotCredential() {
  const token = (process.env.COPILOT_GITHUB_TOKEN || (await exec("gh", ["auth", "token", "--hostname", "github.com"],
    { timeout: 5000, maxBuffer: 32768 })).stdout).trim();
  if (!token) throw new Error("Missing Copilot credentials.");
  return token;
}

async function nativeSession(options) {
  const cwd = options.workingDirectory, home = path.join(cwd, "copilot-home");
  const stateFile = path.join(cwd, "session.json");
  const token = await copilotCredential().catch(() => {
    throw fail(503, "ADJUTANT_AUTH", "Configure Copilot credentials with gh auth login or COPILOT_GITHUB_TOKEN.");
  });
  await privateDirectory(home);
  const { CopilotClient } = require("@github/copilot-sdk");
  const client = new CopilotClient({ mode: "empty", workingDirectory: cwd, baseDirectory: home, gitHubToken: token,
    builtinPluginDirectories: [], logLevel: "error", useLoggedInUser: false,
    env: { PATH: process.env.PATH, HOME: home, COPILOT_HOME: home, COPILOT_ALLOW_ALL: "false",
      COPILOT_CUSTOM_INSTRUCTIONS_DIRS: "", COPILOT_GITHUB_TOKEN: token } });
  try {
    await client.start();
    const saved = await readJSON(stateFile, true);
    if (saved && saved.model !== options.model)
      throw fail(409, "ADJUTANT_MODEL_CHANGED", "Reset this Adjutant session before changing its model.");
    const session = saved ? await client.resumeSession(saved.sessionId, options) :
      await client.createSession({ ...options, name: "cbeams-adjutant" });
    if (!session.sessionId || saved && saved.sessionId !== session.sessionId)
      throw fail(503, "ADJUTANT_SESSION", "Unable to open the original private Adjutant session.");
    if (!saved) await atomicJSON(stateFile, { model: options.model, sessionId: session.sessionId });
    return { sessionId: session.sessionId, sendAndWait: (...args) => session.sendAndWait(...args),
      close: async () => { try { await session.disconnect(); } finally { await client.stop(); } } };
  } catch (error) {
    await client.stop().catch(() => {});
    throw error;
  }
}

function plainSpeech(reply) {
  return cleanText(reply.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*/gm, "")
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/^\s*(?:#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__|\*|_)(\S(?:.*?\S)?)\1/g, "$2").replace(/[`~]/g, "")).slice(0, 800);
}

function createAdjutantService({ logDir = path.join(__dirname, "match-logs"), model = process.env.CBEAMS_ADJUTANT_MODEL || MODEL,
  sessionFactory, ttsSynthesizer } = {}) {
  const root = path.resolve(logDir, "adjutant"), entries = new Map(), resetting = new Map();
  let closing, persona;
  const cwdFor = (matchId, side, scope) => {
    if (typeof matchId !== "string" || !MATCH_ID.test(matchId) || !["a", "b"].includes(side) ||
        scope !== undefined && (typeof scope !== "string" || !/^[a-f0-9]{64}$/.test(scope)))
      throw fail(400, "ADJUTANT_SCOPE", "Use a match ID and a player side.");
    return scope ? path.join(root, "bridge", scope, matchId, side) : path.join(root, matchId, side);
  };
  const release = async (entry, reset = false) => {
    try { await (entry.session?.close ?? entry.session?.disconnect)?.call(entry.session); }
    finally {
      try {
        if (reset) {
          await fs.rm(path.join(entry.cwd, "session.json"), { force: true });
          await fs.rm(path.join(entry.cwd, "copilot-home"), { recursive: true, force: true });
        }
      } finally { await entry.unlock?.(); }
    }
  };
  async function chat({ matchId, side, message, uiContext, screenshot, adapter, scope } = {}) {
    const cwd = cwdFor(matchId, side, scope);
    if (closing || resetting.has(cwd)) throw fail(503, "ADJUTANT_CLOSING", "Adjutant is shutting down or resetting.");
    if (typeof message !== "string" || !message.trim() || message.length > 4000)
      throw fail(400, "ADJUTANT_MESSAGE", "Provide a message of 1–4000 characters.");
    uiContext = inputContext(uiContext);
    const image = inputImage(screenshot);
    const existing = entries.get(cwd);
    if (existing?.pending) throw fail(409, "ADJUTANT_BUSY", "Wait for the current Adjutant reply.");
    if ([...entries.values()].filter(e => e.pending).length >= 4)
      throw fail(429, "ADJUTANT_BUSY", "All Adjutant channels are currently in use.");
    if (!existing && entries.size >= 12) {
      const idle = [...entries.values()].find(e => !e.pending);
      entries.delete(idle.cwd);
      const settling = release(idle);
      resetting.set(idle.cwd, settling);
      try { await settling; } finally { resetting.delete(idle.cwd); }
      if (closing || entries.has(cwd) || resetting.has(cwd) || entries.size >= 12)
        throw fail(429, "ADJUTANT_BUSY", "Retry after the current Adjutant channels settle.");
    }
    const entry = existing || { cwd };
    entries.delete(cwd);
    entries.set(cwd, entry);
    const stop = new AbortController();
    entry.stop = stop;
    entry.pending = (async () => {
      const observation = await adapter.getObservation();
      if (observation?.side !== side || observation.matchId !== matchId)
        throw fail(403, "ADJUTANT_SCOPE", "Observation does not belong to this player.");
      if (uiContext.tutorial && (observation.preset !== Tutorial.PRESET_ID || side !== "a"))
        throw fail(400, "ADJUTANT_CONTEXT", "Tutorial context is only available in Ember Watch.");
      stop.signal.throwIfAborted();
      const current = turnTools({ observation, uiContext, image, adapter, signal: stop.signal, message });
      let calls = 0, tail = Promise.resolve(), accepting = true;
      const invoke = (name, args, invocation, definition) => {
        if (!accepting || stop.signal.aborted || invocation && (invocation.agentId ||
            entry.session?.sessionId && invocation.sessionId !== entry.session.sessionId))
          return toolFailure(fail(403, "ADJUTANT_SCOPE", "Only the active root session may call private tools."));
        if (++calls > 24) return toolFailure(fail(429, "ADJUTANT_TOOL_LIMIT", "Tool limit reached for this reply."));
        const job = tail.then(async () => {
          try {
            stop.signal.throwIfAborted();
            if (Buffer.byteLength(JSON.stringify(args ?? {})) > 64 * 1024)
              throw fail(413, "ADJUTANT_TOOL_INPUT", "Tool input is too large.");
            Schema.validate(args ?? {}, definition);
            const result = await current.handlers[name](args ?? {});
            return name === "inspect_screen" ? result : response(result);
          } catch (error) { return toolFailure(error); }
        });
        tail = job.catch(() => {});
        return job;
      };
      entry.invoke = invoke;
      if (!entry.session) {
        entry.unlock = await lock(cwd);
        persona ||= fs.readFile(path.join(__dirname, ".github/agents/cbeams-adjutant.md"), "utf8")
          .then(text => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim());
        const callbacks = tools.map(({ definition, ...tool }) => ({ ...tool, skipPermission: true,
          handler: (args, invocation) => entry.invoke?.(tool.name, args, invocation, definition) ??
            toolFailure(fail(409, "ADJUTANT_IDLE", "No browser request is active.")) }));
        stop.signal.throwIfAborted();
        entry.session = await (sessionFactory || nativeSession)(sessionOptions({ model, persona: await persona, cwd, tools: callbacks }));
      }
      stop.signal.throwIfAborted();
      const prompt = `Private CIC observation: ${JSON.stringify(pick(observation, ["side", "phase", "turn", "time", "submitted", "resolving"]))}\n` +
        (uiContext.tutorial ? `Browser tutorial context: ${JSON.stringify(uiContext.tutorial)}\n` : "") +
        `Use the private tools as needed. The Admiral says:\n${message.trim()}`;
      const result = await entry.session.sendAndWait({ prompt }, TIMEOUT);
      accepting = false;
      await tail;
      entry.invoke = undefined;
      stop.signal.throwIfAborted();
      if (current.uiActions.some(action => /^(?:stage|commit)_/.test(action.type))) await current.recheckBoundary();
      const reply = (typeof result === "string" ? result : result?.data?.content || result?.text || "").trim().slice(0, 6000);
      return { reply, spokenText: plainSpeech(reply), uiActions: current.uiActions, captainLines: current.captainLines, status: "ok" };
    })();
    try { return await entry.pending; }
    catch (error) {
      if (!entry.session || !error.status || stop.signal.aborted) {
        entries.delete(cwd);
        await release(entry).catch(() => {});
      }
      if (error.status) throw error;
      throw fail(502, "ADJUTANT_SESSION", "The private Copilot session could not answer. Check local Copilot configuration and retry.");
    } finally { stop.abort(); entry.pending = entry.invoke = entry.stop = undefined; }
  }
  function reset(matchId, side, scope) {
    const cwd = cwdFor(matchId, side, scope);
    if (closing) throw fail(503, "ADJUTANT_CLOSING", "Adjutant is shutting down.");
    if (resetting.has(cwd)) return resetting.get(cwd);
    const entry = entries.get(cwd) || { cwd };
    const job = (async () => {
      await entry.pending?.catch(() => {});
      if (!entries.delete(cwd)) {
        if (!await fs.stat(cwd).catch(error => { if (error.code !== "ENOENT") throw error; })) return;
        entry.session = undefined;
        entry.unlock = await lock(cwd);
      }
      await release(entry, true);
    })().finally(() => resetting.delete(cwd));
    resetting.set(cwd, job);
    return job;
  }
  function close() {
    closing ||= (async () => {
      const open = [...entries.values()];
      await Promise.allSettled([...resetting.values(), ...open.map(entry => entry.pending)]);
      await Promise.allSettled([...entries.values()].map(entry => release(entry)));
      entries.clear();
    })();
    return closing;
  }
  async function capability() {
    const reasons = [];
    if (!sessionFactory) {
      try { await installedRuntime(); } catch { reasons.push("Install the pinned Copilot SDK and runtime with npm ci."); }
      try { await copilotCredential(); } catch { reasons.push("Configure Copilot credentials with gh auth login or COPILOT_GITHUB_TOKEN."); }
    }
    return { available: !reasons.length, model, ttsAvailable: !!ttsSynthesizer || await ttsAvailable(), reason: reasons.join(" ") };
  }
  return { chat, reset, close, capability,
    synthesizeSpeech: ttsSynthesizer ? async input => ttsSynthesizer(speechInput(input)) : synthesizeSpeech };
}

module.exports = { createAdjutantService, synthesizeSpeech };
