"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const { atomicJSON, lock, privateDirectory, readJSON } = require("./durable-store.cjs");
const { installedRuntime, sessionOptions } = require("./officer-sdk.cjs");
const { cleanText, normalizeForSpeech, speechInput, synthesizeSpeech, ttsAvailable } = require("./adjutant-audio.cjs");
const { MATCH_ID, fail, messageText } = require("./adjutant-http.cjs");
const Play = require("./play-state.js");
const Commands = require("./play-commands.js");
const Catalogue = require("./fleet-catalogue.js");
const WakeRules = require("./wake-rules.js");
const Schema = require("./closed-tool-schema.cjs");
const OrderFields = require("./adjutant-order-fields.cjs");
const { pick, shipRow, shipDetail, briefing, catalog, wakeView, draftView, situationPage } = require("./adjutant-views.cjs");
const { providerSchema } = require("./provider-schema.cjs");
const Tutorial = require("./tutorial-scenario.js");

const MODEL = "gpt-6.2-sol";
const TIMEOUT = 150000;
const VOICE_GUIDANCE = "Use plain speech: 1–3 crisp sentences under 350 characters unless asked for detail. " +
  "Say callsigns and units as spoken, such as one six, ninety degrees, sixty seconds. Avoid Markdown, slashes, raw IDs and abbreviations.";
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const str = maxLength => ({ type: "string", minLength: 1, maxLength });
const id = str(320), note = str(400), num = { type: "number" };
const layer = Schema.enumeration(0, 1, 2);
const ids = { ...Schema.list(id, 1, 300), uniqueItems: true };
const facets = ["briefing", "summary", "overview", "fleet", "contacts", "relics", "turnReport", "alerts", "catalog", "draft", "wakes", "tutorial", "orderHistory"];
const pagedFacets = ["draft", "overview"];
const cameraActions = ["focus", "layer", "panZoom", "fitSystem", "fitSelection", "fitDeployment", "follow"];
const uiTargets = ["deploy", "seal", "awaitingOrders", "continueRemaining", "fleetBuilder", "budget", "flightToolbar",
  "captureModule", "extractorHull", "sensorAim", "captainProgram", "layers", "contacts", "timeScrubber", "objectives", "menu", "help", "adjutant",
  "adjutantLive", "tutorialCard", "weapons", "strike", "gateway", "wakeRules"];
const tools = [
  ["inspect_situation", "Start with briefing. Fleet uses page.offset; draft and planning overview use paths/nextOffset.", { facet: Schema.enumeration(...facets),
    page: Schema.record({ path: Schema.list(str(320), 0, 40), offset: { type: "integer", minimum: 0 },
      keyPath: Schema.list({ type: "integer", minimum: 0 }, 0, 40), key: { type: "boolean" } }, []) }, ["facet"]],
  ["inspect_ship", "Inspect an own hull, its installed hardware, orders and captain program.", { shipId: id }],
  ["inspect_contact", "Inspect a delivered contact or bearing with its uncertainty and spectral evidence.", { contactId: id }],
  ["inspect_screen", "Read current browser context and view the supplied tactical image, when available.", {}],
  ["inspect_order_fields", "Read public order syntax. Omit path for the section outline; follow its field paths for details.", OrderFields.parameters, ["section"]],
  ["validate_deployment", "Check an editable deployment plan as the player without deploying.", { plan: Commands.deployment }],
  ["preview_orders", "Forecast only; for alternatives omit command and set horizon. command uses stage_orders groups, duration, continue and hold. See inspect_order_fields for squadrons and wakeRules. Horizon is not rollout or burn duration.", {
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
  ["stage_orders", "Stage a reviewed draft, not a seal. Group patches use shipIds, flight, systems and owned moduleMissions. See inspect_order_fields for syntax. continueIds/holdIds retain standing orders; replace clears the draft.", {
    groups: { ...Commands.command.properties.groups, minItems: 1, maxItems: 300 }, continueIds: ids, holdIds: ids,
    duration: { type: "integer", minimum: 1 }, replace: { type: "boolean" }, note }, []],
  ["stage_wake_rules", "Stage private wakes, not a seal. See inspect_situation facet:wakes.", {
    patch: WakeRules.patchSchema, note }, ["patch"]],
  ["stage_captain_orders", "At the Admiral’s request, queue prose for one own captain. The browser compiles under current authority and stages for review.", {
    shipId: id, orders: str(1000) }],
  ["deploy_fleet", "Ask the browser to deploy the reviewed draft through its ordinary deployment flow. Requires the Admiral's explicit request in this message.", {}],
  ["seal_orders", "Ask the browser to seal the reviewed draft through its ordinary seal flow. Requires the Admiral's explicit request in this message.", {}],
  ["captain_voice", "Log up to three own captains' spoken lines, most important first. Only the first may autoplay.", { shipId: id, line: str(240) }],
].map(([name, description, properties, required]) => {
  const definition = Schema.record(properties, required);
  return { name, description, parameters: providerSchema(OrderFields.wire(name, definition)), definition };
});

const tutorialContexts = new Map(Tutorial.CURRICULUM.map(({ id, milestones }) => {
  const steps = milestones.map(step => step.id);
  const ids = { ...Schema.list(Schema.enumeration(...steps), 0, steps.length), uniqueItems: true };
  return [id, Schema.record({
    version: { const: Tutorial.VERSION }, presetId: { const: id },
    activeStepId: Schema.enumeration(null, ...steps), observedIds: ids, skippedIds: ids,
    blockerCode: Schema.enumeration(null, ...Tutorial.BLOCKER_CODES), evidenceRef: Schema.enumeration(null, ...Tutorial.EVIDENCE_REFS),
    coaching: Schema.enumeration("guided", "quiet"),
  })];
}));
function inputContext(value) {
  if (value === undefined) return {};
  if (!record(value) || Buffer.byteLength(JSON.stringify(value)) > 32 * 1024)
    throw fail(400, "ADJUTANT_CONTEXT", "Provide a browser context object of up to 32 KiB.");
  const context = pick(value, ["phase", "turn", "time", "layer", "view", "camera", "selection", "selectedShipId", "selectedShipIds",
    "selectedContactId", "selectedBodyId", "overlays", "openPanels", "viewport", "draft", "draftRevision", "draftError", "tutorial"]);
  if (Object.hasOwn(context, "tutorial")) {
    const schema = tutorialContexts.get(context.tutorial?.presetId);
    try {
      if (!schema) throw new Error();
      Schema.validate(context.tutorial, schema);
    } catch { throw fail(400, "ADJUTANT_CONTEXT", "Provide a valid tactical simulation tutorial context."); }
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

function response(data, resultType = "success", image, onOversize) {
  let textResultForLlm = JSON.stringify(data ?? null);
  const oversized = Buffer.byteLength(textResultForLlm) > 16384;
  if (oversized && onOversize) {
    textResultForLlm = JSON.stringify(onOversize(data, {}));
  } else if (oversized) {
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

function deliveredContact(view, contactId) {
  return Play.resolveReceiverContact(view, contactId).contact;
}

function shortContact(view, contact, drafts) {
  return { ...pick(contact, ["id", "kind", "layer", "x", "y", "bearing", "positionSigma", "bearingSigma", "stale", "sweptClear"]),
    age: Play.contactAge(view, contact),
    ...(contact.stale || contact.sweptClear ? { pinnedBy: Play.contactPins(view, contact, drafts) } : {}) };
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
  const endpoint = p => p && Object.fromEntries(Object.entries(p).filter(([, v]) => v != null));
  return { ...pick(result, ["ok", "turn", "start", "end", "horizon", "basis", "assumes", "assumptions", "validation"]),
    ...(result.stopReason ? { stopReason: result.stopReason } : {}),
    ...(result.warnings?.length ? { warnings: result.warnings } : {}), ...(result.notices?.length ? { notices: result.notices } : {}),
    ...(result.paths ? { paths: result.paths.map(row => ({ ...pick(row, ["id", "arrival", "terminal", "clearance", "failure"]),
      ...(row.issues?.length ? { issues: row.issues } : {}), start: endpoint(row.points?.[0]), end: endpoint(row.points?.at(-1)) })) } : {}) };
}

function validationDetails(result) {
  const issues = rows => list((rows || []).map(row => pick(row, ["code", "path", "shipId", "shipIds", "legIndex",
    "message", "recovery", "actual", "limit"])), 6);
  return { ...pick(result, ["valid", "ok", "spent", "unspent", "budget", "duration", "forecastCoverage"]),
    ...(result.warnings?.length ? { warnings: issues(result.warnings) } : {}), ...(result.issues?.length ? { issues: issues(result.issues) } : {}),
    ...(result.defaults?.length ? { defaults: list(result.defaults, 4) } : {}) };
}

function toolPresentation(name, args, view) {
  const short = (value, limit = 80) => cleanText(value).slice(0, limit);
  const count = name === "stage_orders" ?
    new Set([...(args.groups || []).flatMap(group => group.shipIds), ...(args.continueIds || []), ...(args.holdIds || [])]).size : 0;
  const ships = `${count} ${count === 1 ? "ship" : "ships"}`;
  const ship = name === "inspect_ship" && view.own.find(row => row.id === args.shipId);
  const contact = name === "inspect_contact" && args.contactId && deliveredContact(view, args.contactId);
  const labels = {
    inspect_situation: `Inspect ${args.facet || "situation"}`,
    inspect_order_fields: "Inspect order syntax",
    inspect_ship: `Inspect ${short(ship?.name || ship?.id) || "ship"}`,
    inspect_contact: `Inspect contact${contact ? ` ${short(contact.id, 18)}` : ""}`,
    inspect_screen: "Inspect tactical view", validate_deployment: "Check deployment",
    preview_orders: "Preview orders", preview_ballistic: "Compute ballistic aim",
    camera_action: args.action === "focus" ? "Focus camera" : args.action === "layer" ? "Switch layer" : "Adjust camera",
    ping_ui: `Highlight ${short(args.label || args.uiTarget) || "target"}`,
    stage_deployment: `Stage deployment${args.preset ? ` (${short(args.preset)})` : ""}`,
    stage_orders: `Stage orders${count ? ` (${ships})` : ""}`,
    stage_wake_rules: "Stage wake rules",
    stage_captain_orders: "Queue captain compilation",
    deploy_fleet: "Deploy fleet", seal_orders: "Seal orders", captain_voice: "Draft captain radio",
  };
  const summaries = {
    validate_deployment: "Valid", stage_deployment: "Deployment staged",
    stage_orders: count ? `${ships} staged` : "Orders staged", preview_orders: "Preview ready",
    stage_wake_rules: "Wake rules staged",
    stage_captain_orders: "Compilation requested",
    preview_ballistic: "Aim calculated", captain_voice: "Radio drafted",
  };
  return { label: labels[name], summary: summaries[name] || "Complete" };
}

const mutatesUI = action => /^(?:stage|commit)_/.test(action.type);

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
    const current = await adapter.getObservation(signal);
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
    if (uiActions.some(mutatesUI))
      throw fail(409, "ADJUTANT_COMMIT_REVIEW", "Review the current draft. Do not edit and commit in the same reply.");
    await recheckBoundary();
    const revision = uiContext.draftRevision ?? draft.revision;
    queue({ type, turn, boundaryRevision: observation.boundaryRevision,
      ...(Number.isSafeInteger(revision) && revision >= 0 ? { draftRevision: revision } : {}) });
    return { queued: true, requiresOrdinaryBrowserSeal: true };
  };
  const situation = {
    briefing: () => briefing(view, { draft, draftCurrent, plan: draftPlan, command: draftCommand,
      revision: uiContext.draftRevision ?? draft.revision, error: uiContext.draftError, tutorial: situation.tutorial() }),
    overview: () => phase === "planning" ? {
      draftStatus: !draftCurrent ? "stale" : draftCommand ? "included" : draft.truncated ? "truncated" : "none",
      ...Play.strategicOverview(view, { command: draftCommand }),
    } : { available: false, phase },
      summary: () => ({ ...pick(observation, ["phase", "turn", "time", "side", "submitted", "resolving", "readiness",
        "planningClock", "rollout", "outcome"]), ownHulls: view.own.length, survivingHulls: surviving.length,
        deliveredContacts: view.contacts.length, budget: view.rules.budget, objectives: view.publicRelicSites }),
      fleet: (offset = 0) => {
        const total = view.own.length, rows = view.own.slice(offset, offset + 24).map(shipRow);
        const nextOffset = offset + rows.length, omitted = Math.max(0, total - nextOffset);
        return { rows, total, omitted, ...(omitted ? { nextOffset } : {}) };
      },
      contacts: () => list(view.contacts.map(contact => shortContact(view, contact, draftCommand?.groups))),
      relics: () => ({ publicSites: view.publicRelicSites, delivered: view.relic }),
      turnReport: () => observation.turnReport ?? null,
      orderHistory: () => adapter.getOrderHistory?.(signal) ?? { available: false, rows: [] },
      alerts: () => ({ alerts: observation.alerts ?? [], byShip: view.own.filter(s => s.alerts?.length)
        .map(s => ({ shipId: s.id, alerts: s.alerts })), events: list(view.events.slice(-24)), failure: observation.transitionFailure }),
      catalog: () => catalog(observation, view.rules.budget),
      wakes: () => wakeView(observation, draftCommand),
      draft: () => draftView({ phase, turn, draftCurrent, revision: uiContext.draftRevision ?? draft.revision,
        draft, plan: draftPlan, command: draftCommand, observation }),
      tutorial: () => {
        if (!Tutorial.isTutorialPreset(observation.preset) || side !== "a") return null;
        const simulation = Tutorial.getSimulation(observation.preset);
        const progress = Tutorial.evaluateMilestones({ view: observation,
          uiContext: { plan: draftPlan }, priorState: uiContext.tutorial });
        const step = simulation.milestones.find(row => row.id === progress.activeStepId);
        const acceptedHint = uiContext.tutorial?.activeStepId === step?.id ? uiContext.tutorial.evidenceRef : null;
        return { simulation: simulation.title, activeStepId: step?.id ?? null, goal: step?.title ?? null,
          conditions: step ? progress.conditions[step.id].map(chip =>
            acceptedHint === "gateway-forecast" && chip.label === "Crossing forecast" ? { ...chip, met: true } : chip) : [],
          conceptNotes: step?.conceptNotes ?? [], blockerCode: progress.blockerCode,
          evidenceRef: acceptedHint ?? progress.evidenceRef };
      },
  };
  return { uiActions, captainLines, recheckBoundary, view, handlers: {
    inspect_order_fields: OrderFields.inspect,
    inspect_situation: ({ facet, page }) => {
      if (page && facet === "fleet" && Object.keys(page).every(key => key === "offset")) return situation.fleet(page.offset);
      if (page && !pagedFacets.includes(facet)) throw fail(400, "ADJUTANT_PAGE", "Page draft or overview, or use page.offset for fleet.");
      const value = situation[facet]();
      return page ? situationPage(facet, value, page) : value;
    },
    inspect_ship: ({ shipId }) => shipDetail(ownShip(shipId), draftCommand),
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
    validate_deployment: async ({ plan }) => validationDetails(await review(adapter.validate({ phase: "deployment", plan }, signal))),
    preview_orders: async ({ command, horizon, alternatives }) => {
      if (alternatives ? command !== undefined || horizon === undefined : command === undefined)
        throw fail(400, "ADJUTANT_PREVIEW", "Supply command, or alternatives with a common horizon, not both.");
      return forecastSummary(await review(adapter.preview({ turn, command, ...(horizon !== undefined ? { horizon } : {}),
        ...(alternatives !== undefined ? { alternatives } : {}) }, signal)));
    },
    preview_ballistic: async ({ body }) => review(adapter.ballistic({ turn, ...body }, signal)),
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
      const validation = await review(adapter.validate({ phase: "deployment", plan: proposed }, signal));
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
      const result = full ? await review(adapter.validate({ phase: "orders", turn, command }, signal)) :
        await review(adapter.preview({ turn, command }, signal));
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
    stage_wake_rules: async ({ patch, note }) => {
      checkEditable("planning");
      ensureNoCommit();
      if (!observation.wakeRules) throw fail(400, "ADJUTANT_WAKE_CADENCE", "Wake rules apply only in fixed planning.");
      const { command } = Commands.compose({ phase: "orders", turn, command: draftCommand ?? {} }, { wakeRules: patch }, observation);
      const rules = WakeRules.applyPatch(observation.wakeRules, command.wakeRules);
      const summary = WakeRules.counts(rules);
      await recheckBoundary();
      const staged = queue({ type: "stage_wake_rules", patch, rules, summary, note });
      draftCommand = command;
      return { ...staged, wakes: summary };
    },
    stage_captain_orders: async ({ shipId, orders }) => {
      checkEditable("planning");
      ensureNoCommit();
      ownShip(shipId, true);
      const ship = observation.own.find(row => row.id === shipId);
      const draftProgram = draftCommand?.groups?.find(group => group.shipIds.includes(shipId))?.captain;
      const reason = require("./system-captain-draft.js").blocker(ship, draftProgram || ship.captain?.program);
      if (reason) throw fail(409, "ADJUTANT_CAPTAIN_COMPILE_UNAVAILABLE", reason);
      if (!orders.trim()) throw fail(400, "ADJUTANT_CAPTAIN_ORDERS", "Enter nonempty captain orders.");
      await recheckBoundary();
      return { ...queue({ type: "stage_captain_orders", shipId, orders: orders.trim() }), startsInBrowser: true };
    },
    deploy_fleet: () => commit("deployment", "commit_deploy"),
    seal_orders: () => commit("planning", "commit_orders"),
    captain_voice: ({ shipId, line }) => {
      const ship = ownShip(shipId, true), spokenText = normalizeForSpeech(line);
      if (!spokenText || captainLines.length >= 3)
        throw fail(400, "ADJUTANT_CAPTAIN_VOICE", "Provide a nonempty line; up to three own captain lines per reply.");
      captainLines.push({ shipId, shipName: ship.name ?? ship.id, line: cleanText(line), spokenText, speak: captainLines.length === 0 });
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
    const session = saved ? await client.resumeSession(saved.sessionId, { ...options, streaming: true }) :
      await client.createSession({ ...options, streaming: true, name: "cbeams-adjutant" });
    if (!session.sessionId || saved && saved.sessionId !== session.sessionId)
      throw fail(503, "ADJUTANT_SESSION", "Unable to open the original private Adjutant session.");
    if (!saved) await atomicJSON(stateFile, { model: options.model, sessionId: session.sessionId });
    return { sessionId: session.sessionId, sendAndWait: (...args) => session.sendAndWait(...args),
      send: (...args) => session.send(...args), abort: () => session.abort(), on: (...args) => session.on(...args),
      close: async () => { try { await session.disconnect(); } finally { await client.stop(); } } };
  } catch (error) {
    await client.stop().catch(() => {});
    throw error;
  }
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
  async function chat({ matchId, side, message, uiContext, screenshot, adapter, scope, onEvent, signal } = {}) {
    const cwd = cwdFor(matchId, side, scope);
    if (closing || resetting.has(cwd)) throw fail(503, "ADJUTANT_CLOSING", "Adjutant is shutting down or resetting.");
    message = messageText(message);
    uiContext = inputContext(uiContext);
    const image = inputImage(screenshot);
    const existing = entries.get(cwd);
    if (existing?.pending || existing?.draining) throw fail(409, "ADJUTANT_BUSY", "Wait for the current Adjutant reply.");
    if ([...entries.values()].filter(e => e.pending || e.draining).length >= 4)
      throw fail(429, "ADJUTANT_BUSY", "All Adjutant channels are currently in use.");
    if (!existing && entries.size >= 12) {
      const idle = [...entries.values()].find(e => !e.pending && !e.draining);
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
    const stop = new AbortController(), toolCalls = [], runningTools = new Set();
    let unsubscribe, reply = "", streamedText = "", messageId = null, streamedAt = 0, calls = 0, newSegment = false;
    let providerRunning = false, accepting = true, aborting;
    const active = entry.active = { onEvent, signal, stop, interrupted: false,
      interrupt() {
        if (active.interrupted) return aborting;
        active.interrupted = true;
        accepting = false;
        onEvent?.({ type: "interrupting" });
        stop.abort();
        if (providerRunning && typeof entry.session?.abort === "function")
          aborting = Promise.resolve().then(() => entry.session.abort()).catch(() => {});
        return aborting;
      },
      async steer(text) {
        if (!providerRunning) throw fail(409, "ADJUTANT_IDLE", "Adjutant is not currently replying.");
        if (typeof entry.session?.send !== "function")
          throw fail(501, "ADJUTANT_STEER_UNSUPPORTED", "This Adjutant session does not support live steering.");
        onEvent?.({ type: "steer", text });
        await entry.session.send({ prompt: `Admiral steering update (mid-turn): ${text}`, mode: "immediate" });
      },
    };
    const disconnect = () => { void active.interrupt(); };
    if (signal?.aborted) disconnect();
    else signal?.addEventListener("abort", disconnect, { once: true });
    const finish = interrupted => {
      if (interrupted) {
        for (const end of runningTools) end(false, "Interrupted");
        onEvent?.({ type: "interrupted" });
        reply = streamedText.trim() || reply;
      }
      const actions = active.current?.uiActions ?? [];
      return { reply, spokenText: interrupted ? "" : normalizeForSpeech(reply),
        uiActions: interrupted ? actions.filter(action => !mutatesUI(action)) : actions,
        captainLines: active.current?.captainLines ?? [], toolCalls, status: interrupted ? "interrupted" : "ok" };
    };
    entry.pending = (async () => {
      stop.signal.throwIfAborted();
      const observation = await adapter.getObservation(stop.signal);
      if (observation?.side !== side || observation.matchId !== matchId)
        throw fail(403, "ADJUTANT_SCOPE", "Observation does not belong to this player.");
      if (uiContext.tutorial && (!Tutorial.isTutorialPreset(observation.preset) ||
          uiContext.tutorial.presetId !== observation.preset || side !== "a"))
        throw fail(400, "ADJUTANT_CONTEXT", "Tutorial context must belong to this tactical simulation.");
      stop.signal.throwIfAborted();
      const current = active.current = turnTools({ observation, uiContext, image, adapter, signal: stop.signal, message });
      let tail = Promise.resolve();
      const invoke = (name, args, invocation, definition) => {
        if (!accepting || stop.signal.aborted || invocation && (invocation.agentId ||
            entry.session?.sessionId && invocation.sessionId !== entry.session.sessionId))
          return toolFailure(fail(403, "ADJUTANT_SCOPE", "Only the active root session may call private tools."));
        if (calls >= 24) return toolFailure(fail(429, "ADJUTANT_TOOL_LIMIT", "Tool limit reached for this reply."));
        const id = `tool-${++calls}`;
        const job = tail.then(async () => {
          let invalid;
          try {
            stop.signal.throwIfAborted();
            if (Buffer.byteLength(JSON.stringify(args ?? {})) > 64 * 1024)
              throw fail(413, "ADJUTANT_TOOL_INPUT", "Tool input is too large.");
            Schema.validate(args ?? {}, definition);
          } catch (error) { invalid = toolFailure(error); }
          if (stop.signal.aborted) return invalid;
          const { label, summary } = toolPresentation(name, invalid ? {} : args ?? {}, current.view);
          const startedAt = Date.now(), base = { id, name, label };
          const end = (ok, summary) => {
            if (!runningTools.delete(end)) return;
            const record = { ...base, ok, durationMs: Math.max(0, Date.now() - startedAt), summary };
            toolCalls.push(record);
            onEvent?.({ type: "tool_end", ...record });
          };
          runningTools.add(end);
          onEvent?.({ type: "tool_start", ...base });
          let result = invalid;
          try {
            stop.signal.throwIfAborted();
            if (invalid) return invalid;
            const value = await current.handlers[name](args ?? {});
            result = name === "inspect_screen" ? value : response(value, "success", undefined,
              name === "inspect_situation" && pagedFacets.includes(args.facet) ?
                (data, address) => situationPage(args.facet, data, address) : undefined);
            return result;
          } catch (error) { result = toolFailure(error); return result; }
          finally {
            if (stop.signal.aborted) end(false, "Interrupted");
            else {
              const ok = result?.resultType !== "failure";
              end(ok, ok ? summary : cleanText(JSON.parse(result.textResultForLlm).message).slice(0, 160) || "Tool failed");
            }
          }
        });
        tail = job.catch(() => {});
        return job;
      };
      entry.invoke = invoke;
      if (!entry.session) {
        entry.unlock = await lock(cwd);
        persona ||= fs.readFile(path.join(__dirname, ".github/agents/cbeams-adjutant.md"), "utf8")
          .then(text => `${text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim()}\n\nFor voice transmissions: ${VOICE_GUIDANCE}`);
        const callbacks = tools.map(({ definition, ...tool }) => ({ ...tool, skipPermission: true,
          handler: (args, invocation) => entry.invoke?.(tool.name, args, invocation, definition) ??
            toolFailure(fail(409, "ADJUTANT_IDLE", "No browser request is active.")) }));
        stop.signal.throwIfAborted();
        entry.session = await (sessionFactory || nativeSession)(sessionOptions({ model, persona: await persona, cwd, tools: callbacks }));
      }
      stop.signal.throwIfAborted();
      unsubscribe = entry.session.on?.(event => {
        const data = event.data;
        if (active.interrupted || event.agentId || data?.agentId) return;
        if (event.type === "assistant.turn_start" && calls > streamedAt) newSegment = true;
        if (event.type !== "assistant.message_delta" || typeof data?.deltaContent !== "string" || !data.deltaContent) return;
        const nextId = data.messageId || null;
        if (streamedText && (newSegment || nextId !== messageId)) {
          streamedText = "";
          onEvent?.({ type: "delta_reset", messageId: nextId });
        }
        newSegment = false;
        streamedAt = calls;
        messageId = nextId;
        streamedText = (streamedText + data.deltaContent).slice(0, 6000);
        onEvent?.({ type: "delta", text: data.deltaContent, messageId });
      });
      const screen = uiContext.tutorial?.presetId === Tutorial.AI_CAPTAINS_ID && uiContext.tutorial.activeStepId === "adjutant-drafted" &&
        message.trim() === Tutorial.STAFF_ORDER_REQUEST && observation.phase === "planning" &&
        !observation.submitted && !observation.resolving ?
        Tutorial.staffScreenOrders(observation, require("./captain-orders.js").compile) : null;
      const prompt = `Private CIC observation: ${JSON.stringify(pick(observation, ["side", "phase", "turn", "time", "submitted", "resolving"]))}\n` +
        (uiContext.tutorial ? `Browser tutorial context: ${JSON.stringify(uiContext.tutorial)}\n` +
          (screen ? `The Admiral chose the drill's example. Use stage_orders with these own-hull groups: ${JSON.stringify(screen.groups)}. ` +
            "Stage both in one call without sealing. Use captain_voice for a short draft acknowledgement.\n" :
            uiContext.tutorial.presetId === Tutorial.PRESET_ID ?
              "To fit a module, drag it from the palette onto a ship cluster or click the ship and then the palette module (keyboard: Space to pick up, Enter to drop); ping captureModule and extractorHull when guiding the Capture fit.\n" : "") : "") +
        `Admiral:\n${message.trim()}`;
      providerRunning = true;
      let result;
      try {
        const sent = entry.session.sendAndWait({ prompt }, TIMEOUT);
        if (typeof entry.session.abort === "function") result = await sent;
        else {
          // Legacy sessions cannot be told to stop. Drain before reusing their callbacks.
          const stopped = () => {
            entry.draining = Promise.resolve(sent).catch(() => {}).finally(() => { entry.draining = undefined; });
          };
          let cancel;
          try {
            result = await Promise.race([sent, new Promise((_, reject) => {
              cancel = () => { stopped(); reject(stop.signal.reason); };
              if (stop.signal.aborted) cancel();
              else stop.signal.addEventListener("abort", cancel, { once: true });
            })]);
          } finally { stop.signal.removeEventListener("abort", cancel); }
        }
      } finally { providerRunning = false; }
      accepting = false;
      reply = ((typeof result === "string" ? result : result?.data?.content || result?.text)?.trim() || streamedText.trim()).slice(0, 6000);
      stop.signal.throwIfAborted();
      await tail;
      stop.signal.throwIfAborted();
      if (current.uiActions.some(mutatesUI)) {
        await current.recheckBoundary();
        stop.signal.throwIfAborted();
      }
      return finish(false);
    })();
    try { return await entry.pending; }
    catch (error) {
      if (active.interrupted) {
        await aborting;
        if (!entry.session) {
          entries.delete(cwd);
          await release(entry).catch(() => {});
        }
        return finish(true);
      }
      if (error?.name === "TimeoutError" || /timeout/i.test(error?.message || "")) {
        stop.abort();
        const aborted = typeof entry.session?.abort === "function" &&
          await Promise.resolve().then(() => entry.session.abort()).then(() => true, () => false);
        if (!aborted) {
          entries.delete(cwd);
          await release(entry).catch(() => {});
        }
        throw fail(504, "ADJUTANT_TIMEOUT", "Adjutant timed out before finishing that reply.");
      }
      if (!entry.session || !error.status || stop.signal.aborted) {
        entries.delete(cwd);
        await release(entry).catch(() => {});
      }
      if (error.status) throw error;
      console.error("Adjutant session error:", error?.message || error);
      throw fail(502, "ADJUTANT_SESSION", "The private Copilot session could not answer. Check local Copilot configuration and retry.");
    } finally {
      accepting = false;
      signal?.removeEventListener("abort", disconnect);
      try { unsubscribe?.(); }
      finally { stop.abort(); entry.pending = entry.invoke = entry.active = undefined; }
    }
  }
  async function steer({ matchId, side, message, scope } = {}) {
    const cwd = cwdFor(matchId, side, scope), text = messageText(message);
    const entry = entries.get(cwd);
    if (!entry?.pending || !entry.active || entry.active.interrupted)
      throw fail(409, "ADJUTANT_IDLE", "Adjutant is not currently replying.");
    await entry.active.steer(text);
    return { status: "steered" };
  }
  async function interrupt({ matchId, side, scope, signal } = {}) {
    const entry = entries.get(cwdFor(matchId, side, scope));
    if (!entry?.pending || !entry.active || signal && entry.active.signal !== signal) return { status: "idle" };
    await entry.active.interrupt();
    return { status: "interrupted" };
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
  return { chat, steer, interrupt, reset, close, capability,
    synthesizeSpeech: ttsSynthesizer ? async (input, options) => ttsSynthesizer(speechInput(input), options) : synthesizeSpeech };
}

module.exports = { createAdjutantService, synthesizeSpeech, copilotCredential, VOICE_GUIDANCE };
