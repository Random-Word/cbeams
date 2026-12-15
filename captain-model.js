"use strict";
const crypto = require("node:crypto");
const Fleet = require("./fleet-intelligence.js");
const Reactions = require("./captain-reactions.js");
const Orders = require("./captain-orders.js");
const Doctrine = require("./captain-doctrine.cjs");
const Commands = require("./play-commands.js");
const Safety = require("./captain-safety.js");
const Reflexes = require("./captain-reflexes.js");
const PatternLinks = require("./pattern-links.js");
const StrikePlans = require("./pattern-strike.js");
const Physical = require("./module-physics.js");
const FireControlFeedback = require("./fire-control-feedback.js");
const MissionLedger = require("./mission-ledger.cjs");
const MutualAid = require("./captain-mutual-aid-core.cjs");
const OfficerWatchPolicy = require("./officer-watch-policy.cjs");
const Primitives = require("./system-primitives.js");
const SystemCore = require("./system-core.js");
const CaptainSchema = require("./captain-schema.js");
const { isDeepStrictEqual } = require("node:util");
const { hashValue, jsonByteLength, formatScalar } = require("./json-snapshot.js");
const Combat = require("./combat-model.js");
const immutableTraceRecords = new WeakSet();
const reviewHashes = new WeakMap();
const publicGatewayViews = new WeakMap();
const clone = value => Combat.copyPublication(value, item =>
  Fleet.isSnapshotRecord(item) || immutableTraceRecords.has(item));
const hash = value => hashValue(value);
function reviewHash(ship, field, value) {
  let fields = reviewHashes.get(ship);
  if (!fields) reviewHashes.set(ship, fields = {});
  const keys = Object.keys(value);
  let cached = fields[field];
  if (!cached || !isDeepStrictEqual(cached.keys, keys) || !isDeepStrictEqual(cached.value, value))
    fields[field] = cached = { keys, value: clone(value), hash: hash(value) };
  return cached.hash;
}
const { policyHash } = CaptainSchema;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
function immutable(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(immutable); Object.freeze(value);
  }
  return value;
}
function retainTrace(value) {
  if (value && typeof value === "object" && !immutableTraceRecords.has(value)) {
    for (const child of Object.values(value)) retainTrace(child);
    Object.freeze(value); immutableTraceRecords.add(value);
  }
  return value;
}
function traceView(trace) {
  return retainTrace(trace);
}
function publicGateways(S, w) {
  let view = publicGatewayViews.get(S.Space);
  if (!view) {
    view = Fleet.storeRecord(clone(S.Space.SCALES.flatMap((_, layer) => S.Space.gateways(layer, w))));
    publicGatewayViews.set(S.Space, view);
  }
  return view;
}
function round3(value, digits = 3) { return Number.isFinite(value) ? Number(value.toFixed(digits)) : null; }
function fail(code, message) { return Object.assign(new Error(message), { code }); }
const { responseEvents: events, escalationEvents } = Commands;
const systems = ["sensor", "laser", "shield", "deceiver"];
const watchVerbs = ["orbit", "intercept", "rendezvous", "evade", "tail", "point"];
// The watch can wake on a closing warhead-band contact without authorizing evasion.
const defaultWarheadWake = Object.freeze({ type: "contact-band", band: "warhead", minConfidence: .5,
  maxAgeSeconds: 60, rangeKm: 4000, closing: true });
function activeStrike(ship) {
  const { flight, flightProgress } = ship;
  if (["failed", "complete"].includes(flightProgress?.status)) return false;
  return (flight?.mode === "sequence" ? flight.legs?.[flightProgress?.index ?? 0] : flight)?.mode === "strike";
}
const thinkingRules = Object.freeze({ secondsPerRound: 5, maxRounds: 10, wakeWindowSeconds: 60 });
const wakeLimits = Object.freeze({ routine: 1, urgent: 2 });
// Escape clearance also forecasts this coast after the burn; blocked escapes retry after this interval.
const escapeCoastSeconds = 120, escapeRetrySeconds = 15, escapeSustainSeconds = 180, escapeUnderFireSeconds = 30;
// coverage-loss counts own received beams or own HP loss within this many seconds as recent incoming pressure.
const coveragePressureSeconds = 30;
const coverageLatency = "Evaluated at every own review (each tactical frame or strategic physical step) from own hardware settings and own delivered receipts; fires at the first review after pressure is delivered with coverage below coverageBelow, applying its orders at that epoch with no model call. Light received before the review can already have damaged the hull.";
const flightResponse = (ship, ownerId) => ({ ownerKind: "flight-response", ownerId, ownerShipId: ship.id });
const evasionLayer = (ship, id) => MissionLedger.flightResponse(ship, "evasion", id);
const withdrawalLayer = (ship, id) => MissionLedger.flightResponse(ship, "withdrawal", id);
const escapeLayer = (ship, id) => withdrawalLayer(ship, id) || MissionLedger.flightResponse(ship, "escape-no-return", id);
const belowResponse = MissionLedger.flightUnder;
const returnContext = (ship, layer) => ({ ...layer, responseId: layer.ownerId, forceReturnAt: layer.expiry.at, ...belowResponse(ship, layer) });
const topFlightIs = (ship, id) => ship.flightLayers?.order.layers.at(-1)?.ownerId === id &&
  ship.flightLayers.order.layers.at(-1).ownerKind === "flight-response";
const flightRecoveryStatus = ship => ship.flightLayers?.order.layers.at(-1)?.recoveryWarning || ship.captain?.flightRecovery;
const flightResponseActive = (ship, id) => MissionLedger.has(ship.flightLayers, flightResponse(ship, id));
const resumeOrder = flight => Primitives.authoredFlight(flight);
const flightModeNames = Object.freeze(["coast", "burn", "escape", "evasive", "orbit", "waypoint", "station", "intercept", "strike", "rendezvous", "translate", "crash-translate", "breach-intercept", "capture", "sequence"]);
// Field-level diagnostics: every failing field is named with its value, allowed range and a concrete recovery.
// Allowlisted structured reason for a captain conversation that produced no accepted decision.
const responseReasons = ["no-completion-call", "submit-rejected"];
// A deterministic preset with its canonical text needs no model compilation: its reflexes and any explicit structured entries are already installed.
const defaultProgram = Orders.defaultProgram;
const executableProgram = Commands.executableCaptainProgram;
const compileRecovery = shipId => "Standing orders and installed reflexes stay active. For instant deterministic cover without a model compile use " +
  `set_captain_orders({ships:["${shipId}"],preset:"evade-and-shield",snapshotId}) (omit orders), or retry with shorter orders.`;
const assignBriefing = (ship, briefing) => assignProgramEdit(ship, { briefing });
// Own hardware includes its evasion schedule identity; hazard integrals
// and tactical-engine clocks are removed and liveness derives from hp, so the
// packet shape is identical whichever engine integrated the interval.
// Historical transition facts for the officer display, never input to recovery.
const sameValue = (a, b) => isDeepStrictEqual(a ?? null, b ?? null);
const nullableSettings = new Set(["targetId", "targetIds", "schedule", "syncGroupId", "maxEvidenceAge"]);
const responseSelector = (ship, id) => ({ ownerKind: "response", ownerShipId: ship.id, ownerId: id });
// These are a display/validation patch. Application removes the owner, not these values.
// Ordered escape alternatives of a response: explicit escape, else a cover withdrawal with ±90° fallbacks.
const latency = Object.freeze({
  reflex: { wall: "none (no model)", simulated: "next own review: shield-low and coverage-loss crossings are checked at every own review (tactical frame or strategic physical step); new own damage likewise; received beams, shield-draining and other events within reviewSeconds without a watch" },
  md1: { wall: "about 0.3–1 s per warm consult", simulated: "0 s: the decision applies at the review epoch",
    budget: "10 calls per hull per own turn by default; protect 3 for watch.reserveSignals. Set watch.decisionSeconds to 15–600 s." },
  captain: { wall: "about 25–60 s per wake", simulated: "applies at wake epoch + rounds×5 s (5–50 s); default rolling60s per hull: routine1, urgent2, separate; execution compilation spends routine" },
  meaning: "Simulation pauses for the whole match while any officer decides, so wall time costs session time, not tactical time; simulated latency is what the enemy can exploit. Standing orders and reflexes run during a captain's simulated latency.",
});
// Pre-seal resolution of one hull's program from its own state and delivered evidence: what can run now,
// what rebinds later, what can never run, which conditions are predicates and which are prose, and latency.
// Exactly what one prepared response takes over when its trigger fires, and what it leaves to the commander.
const algorithms = immutable({
  id: "standing-orders", version: "1",
  capabilities: { choice: false, conversation: false },
  workDemand() { return { choiceRequests: false, conversations: false, toolCalls: false }; },
  async decide(packet) {
    return packet.actions.length ? { kind: "select", actionId: packet.actions[0].id } : { kind: "continue" };
  },
});
// Optional host hook workBudgetFor({turn,time}) returns null or {budget,perDecision}.
// The host owns durable window identity and ledger restoration, never a fresh
// budget per review. Replay uses recorded work metadata and never calls the hook.
function createRuntime({ strategy = algorithms, decide, coreReflexes, watchAbsentLocal, entries, record, recordProvider, timeoutMs = 10000, replay = false,
  onTiming = () => {}, workBudgetFor, signal, boundaryId, recordedStrategy, matchId,
  wakeWindowSeconds = thinkingRules.wakeWindowSeconds, wakeBudget: limits = wakeLimits,
  md1TurnLimit = CaptainSchema.DEFAULT_MD1_TURN_LIMIT } = {}) {
  if (!strategy || typeof strategy.decide !== "function" || typeof strategy.id !== "string" || typeof strategy.version !== "string" ||
      decide !== undefined && typeof decide !== "function" ||
      !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120000 || typeof onTiming !== "function" ||
      workBudgetFor !== undefined && typeof workBudgetFor !== "function" ||
      signal !== undefined && (typeof signal?.aborted !== "boolean" || typeof signal?.addEventListener !== "function"))
    throw fail("CAPTAIN_CONFIGURATION", "A versioned captain strategy and a finite 0-120000ms decision budget are required.");
  if (!Number.isFinite(wakeWindowSeconds) || wakeWindowSeconds < 60 || wakeWindowSeconds > 3600 ||
      !object(limits) || Object.keys(limits).sort().join(",") !== "routine,urgent" ||
      ["routine", "urgent"].some(k => !Number.isSafeInteger(limits[k]) || limits[k] < 1 || limits[k] > 16))
    throw fail("CAPTAIN_CONFIGURATION", "Captain wakeWindowSeconds is 60–3600; wakeBudget needs routine and urgent limits of 1–16 each.");
  if (!Number.isSafeInteger(md1TurnLimit) || md1TurnLimit < 1 || md1TurnLimit > 100)
    throw fail("CAPTAIN_CONFIGURATION", "Captain md1TurnLimit must be an integer from 1 to 100.");
  const slots = strategy.maxConcurrentDecisions;
  if (slots !== undefined && (!Number.isSafeInteger(slots) || slots < 1))
    throw fail("CAPTAIN_CONFIGURATION", "Captain maxConcurrentDecisions must be a positive integer when set.");
  const officerPolicy = recordProvider && !replay && watchAbsentLocal !== false && strategy !== algorithms ? OfficerWatchPolicy : null;
  const offlineCapabilities = officerPolicy?.watchAbsentCapabilities(strategy.decide);
  const builtinReplay = replay && strategy === algorithms && (recordedStrategy ?
    recordedStrategy.builtin !== false && recordedStrategy.id === algorithms.id && recordedStrategy.version === algorithms.version :
    !entries?.length || entries.every(e => e.strategy?.id === algorithms.id && e.strategy?.version === algorithms.version));
  return { strategy, coreReflexes, offlineCapabilities, watchInstalled: officerPolicy?.watchInstalled,
    entries: entries || [], record, recordProvider, timeoutMs, replay, onTiming, workBudgetFor, signal, boundaryId, wakeWindowSeconds, matchId,
    wakeLimits: { ...limits }, md1TurnLimit,
    maxConcurrent: replay ? undefined : slots,
    squadronDecider: decide ?? (strategy !== algorithms && strategy.capabilities?.squadron !== false ?
      (strategy.decideSquadron ?? strategy.decide).bind(strategy) : undefined),
    recordedStrategy, builtinReplay, defaultCaptains: replay ? recordedStrategy?.defaultCaptains ??
      !!entries?.some(e => e.routing?.available?.conversation) : !!strategy.capabilities?.conversation, consumed: new Set() };
}
function inertStandingOrders(runtime, program) {
  const identity = runtime.recordedStrategy;
  return runtime.strategy === algorithms && (!identity ||
    (identity.builtin === undefined || identity.builtin === true) &&
    identity.id === algorithms.id && identity.version === algorithms.version) &&
    !program.watch && program.responses.length === 0 &&
    program.authority.flightModes.length === 0 && program.authority.systems.length === 0 &&
    !["moduleMissions", "amendOrders", "communicate", "separate"].some(key => program.authority[key]);
}
// Per-review decision triggers. Decision1 is asked when this state changes against the state it
// last acknowledged, not when estimates, IDs, confidence or evidence epochs merely refresh.
// Members keep 20% range / .1 confidence hysteresis; a re-identified track inherits a vanished
// member's slot. Band events compare member counts, so ID churn alone is not a new threat.
// Pulse wakes (incoming-beams, cargo) are carried by received-fire onset and cargo events.
// Own shield reserve for a trigger basis, from own module charge and own received-beam bearings in the
// last 60 s (the captain observation window). Never uses opposing truth.
function shieldReserve(w, S, ship, basis, at) {
  const rules = { shieldCapacity: S.SENSOR?.shieldCapacity };
  if (!["weakest", "facing", "any-facing"].includes(basis)) return Orders.shieldReserve(ship, rules, basis);
  const incomingBeams = Reactions.incomingBeams(w, ship, { from: at - 60, at });
  return Orders.shieldReserve({ ...ship, ...(incomingBeams ? { incomingBeams } : {}) }, rules, basis);
}
function wakeSuppressionDiagnostic(reason) {
  if (reason === "captain-result-pending") return {
    explanation: "The previous captain response is still pending; another wake would overlap it.",
    recovery: "Wait for the pending response at availableAt, then inspect the applied orders."
  };
  if (reason === "wake-window") return {
    explanation: "This hull has used the wake allowance for this lane in the current window.",
    recovery: "Wait until availableAt for the coalesced request to become eligible; use standing orders or a prepared reflex for time-critical action."
  };
  return { explanation: "This wake did not pass the recorded routing gate.",
    recovery: "Inspect this hull's officer policy and the recorded reason before changing its watch." };
}
// Usable protective coverage under recent delivered pressure: own received beams or own HP loss within
// pressureSeconds. No pressure leaves the trigger idle. Own hardware, settings and own receipts only.
function coverageState(w, S, ship, r, at) {
  const seconds = r.pressureSeconds ?? coveragePressureSeconds;
  const beam = Reactions.incomingBeams(w, ship, { from: at - seconds, at })?.groups?.find(g => Number.isFinite(g.bearing));
  const damageAt = ship.captainReview?.reactions?.lastDamage;
  const damaged = Number.isFinite(damageAt) && at - damageAt <= seconds + 1e-8;
  if (!beam && !damaged) return { pressure: null, coverage: null };
  const coverage = Orders.protectiveCoverage(ship, { shieldCapacity: S.SENSOR?.shieldCapacity }, { at, bearing: beam ? beam.bearing : null });
  return { pressure: { ...(beam ? { beamAt: beam.lastAt, beamAge: at - beam.lastAt } : {}), ...(damaged ? { damageAt, damageAge: at - damageAt } : {}) }, coverage };
}
function coverageTrigger(r, { pressure, coverage }) {
  return { coverage: round3(coverage.fraction), below: r.coverageBelow, meanCoverage: round3(coverage.mean),
    openFraction: round3(coverage.openFraction), worstAt: round3(coverage.worstAt, 2), lookaheadSeconds: round3(coverage.lookahead, 2),
    bearing: round3(coverage.bearing), bearingBasis: coverage.bearingBasis, coveringBanks: coverage.covering, banks: coverage.banks,
    ...(coverage.pulseGated ? { pulseGatedBanks: coverage.pulseGated } : {}), ...(coverage.trackBanks ? { trackBanks: coverage.trackBanks } : {}),
    pressure: { ...(Number.isFinite(pressure.beamAge) ? { beamAge: round3(pressure.beamAge, 2) } : {}),
      ...(Number.isFinite(pressure.damageAge) ? { damageAge: round3(pressure.damageAge, 2) } : {}), seconds: r.pressureSeconds ?? coveragePressureSeconds },
    basis: "Own shield settings, own module charge and own delivered receipts only; exposure is not survivability." };
}
function watchTriggers(w, S, ship, program, contacts, { at, hpLoss, beamAt }, prior = {}) {
  const layer = S.Space.layer(ship), inside = {}, since = {}, met = [], counts = {};
  let live = Number.isFinite(beamAt) && at >= beamAt && at - beamAt <= 30;
  const present = new Set(contacts.map(c => c.id));
  const within = (key, { rangeKm, maxAgeSeconds = 30 }, point, pointLayer) => {
    const was = new Set(prior.inside?.[key] || []), ids = [];
    let spare = [...was].filter(id => !present.has(id)).length;
    for (const c of contacts) {
      const age = at - c.epoch;
      if (["friendly", "bearing"].includes(c.kind) || c.layer !== pointLayer ||
          ![c.x, c.y, c.vx, c.vy, age].every(Number.isFinite) || age < 0 || age > maxAgeSeconds) continue;
      const distance = Orders.watchRangeDistance(c, age, point, rangeKm);
      const strict = distance <= rangeKm;
      const relaxed = distance <= rangeKm * 1.2;
      if (strict || relaxed && (was.has(c.id) || spare-- > 0)) ids.push(c.id);
    }
    if (ids.length) inside[key] = ids.sort();
    return ids.length > 0;
  };
  const bandOwn = { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, layer };
  // Rules v18 band evidence: ids already inside keep matching within the 20% hysteresis.
  const banded = (key, c) => {
    const ids = Orders.contactBandMatches(c, contacts, bandOwn, at, new Set(prior.inside?.[key] || []));
    if (ids.length) inside[key] = ids;
    return ids.length > 0;
  };
  const watch = program.watch, options = watch?.options || [], wakes = watch?.wakeWhen || [];
  const tactical = options.some(o => !o.precondition) || !!watch?.verbs?.length ||
    !!watch?.escalations?.some(e => e.when === "contacts");
  const contactEvents = !watch || tactical || program.responses.some(r => r.when === "contacts");
  const ranges = new Map(contactEvents ? [[2000, 30]] : []);
  for (const condition of [...options.map(o => o.precondition), ...wakes.map(o => o.condition)]) {
    if (condition?.type === "contact-within") ranges.set(condition.rangeKm,
      Math.max(ranges.get(condition.rangeKm) ?? 0, condition.maxAgeSeconds ?? 30));
  }
  for (const [range, maxAgeSeconds] of ranges) {
    within(`band:${range}`, { rangeKm: range, maxAgeSeconds }, ship, layer);
    counts[range] = inside[`band:${range}`]?.length || 0;
    live ||= tactical && range === 2000 && counts[range] > 0;
  }
  const lost = ship.captainReview?.reactions?.lost || {};
  const totalHp = ship.inventory.reduce((n, m) => n + (m.maxHp ?? m.hp), 0);
  for (const { id, condition: c } of wakes) {
    const key = `wake:${id}`;
    if (c.type === "hp-loss") {
      const band = Math.floor(hpLoss / (c.amount ?? c.fraction * totalHp));
      if (band >= 1) met.push(`${key}:${band}`);
      continue;
    }
    if (c.type === "capability-lost") {
      if (lost[c.capability === "weapon" ? "laser" : c.capability] !== undefined) met.push(key);
      continue;
    }
    const before = met.length;
    if (c.type === "shield-below") {
      const fraction = shieldReserve(w, S, ship, c.basis, at)?.fraction ?? null;
      if (fraction !== null && fraction < c.fraction + (prior.met?.includes(key) ? .05 : 0)) met.push(key);
    } else if (c.type === "flight-failed") {
      if (ship.flightProgress?.status === "failed") met.push(key);
    } else if (c.type === "contact-within") {
      if (within(key, c, ship, layer)) met.push(key);
    } else if (c.type === "contact-at-site") {
      const body = w.bodies.find(b => b.id === c.bodyId);
      if (body && within(key, c, S.bodyPose(w.bodies, body.id, at), 0)) {
        since[key] = prior.since?.[key] ?? at;
        if (at - since[key] >= c.seconds - 1e-8) met.push(key);
      }
    } else if (c.type === "contact-band") {
      if (banded(key, c)) met.push(key);
    } else if (c.type === "text") live ||= contacts.some(contact => {
      const age = at - (contact.epoch ?? contact.deliveredAt);
      return contact.kind !== "friendly" && contact.layer === layer && age >= 0 && age <= 30;
    });
    live ||= met.length > before;
  }
  for (const { id, precondition: p } of options) {
    const key = `option:${id}`;
    if (p?.type === "incoming-beams" ? Number.isFinite(beamAt) && at >= beamAt && at - beamAt <= 30 :
      p?.type === "contact-band" ? banded(key, p) :
      p?.type === "contact-within" && within(key, p, ship, layer)) {
      met.push(key);
      live = true;
    }
  }
  return { inside, since, met: met.sort(), counts, live,
    ...(Number.isFinite(beamAt) ? { lastBeamAt: beamAt } : Number.isFinite(prior.lastBeamAt) ? { lastBeamAt: prior.lastBeamAt } : {}),
    ...(prior.ack ? { ack: clone(prior.ack) } : {}) };
}
function triggerChanges(tick, prior) {
  const counts = prior?.counts || {}, out = [];
  if (!isDeepStrictEqual(tick.met, prior?.met || [])) out.push("trigger");
  if (Object.entries(tick.counts).some(([range, n]) => n > (counts[range] || 0) || !n && counts[range] > 0))
    out.push("contacts");
  return out;
}
async function bounded(fn, milliseconds, outerSignal, track) {
  const controller = new AbortController();
  const deadline = performance.now() + milliseconds;
  let timer, onAbort;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(); reject(fail("CAPTAIN_TIMEOUT", "Captain decision budget expired; retain standing orders."));
    }, milliseconds);
  });
  const aborted = new Promise((_, reject) => {
    onAbort = () => {
      controller.abort();
      reject(fail("CAPTAIN_ABORTED", "Captain invocation cancelled; retain standing orders."));
    };
    outerSignal?.addEventListener("abort", onAbort, { once: true });
    if (outerSignal?.aborted) onAbort();
  });
  // Wall-clock deadline for providers to report remaining time; the timer above stays authoritative.
  const deadlineAt = Date.now() + milliseconds;
  try {
    const invocation = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw fail("CAPTAIN_ABORTED", "Captain invocation ended before dispatch.");
      return fn(controller.signal, deadlineAt);
    });
    track?.(invocation);
    const result = await Promise.race([invocation, expired, aborted]);
    if (outerSignal?.aborted) throw fail("CAPTAIN_ABORTED", "Captain invocation cancelled; retain standing orders.");
    if (performance.now() >= deadline) throw fail("CAPTAIN_TIMEOUT", "Captain decision budget expired; retain standing orders.");
    return result;
  }
  finally { clearTimeout(timer); outerSignal?.removeEventListener("abort", onAbort); controller.abort(); }
}
async function decideSquadron(runtime, job) {
  const { key, receiverId, side, at, packet } = job, { turn } = runtime;
  const requestHash = hash(packet);
  const saved = runtime.entries.find(entry => entry.turn === turn && entry.key === key);
  if (saved) {
    if (saved.requestHash !== requestHash)
      throw fail("CAPTAIN_REPLAY", "Recorded squadron decision does not match the delivered leader picture.");
    runtime.consumed.add(saved);
    return { ...(saved.decision ? job.prepare(saved.decision) : {}), status: saved.status };
  }
  if (runtime.replay) return { status: "unavailable" };
  let prepared, providerMetadata, routing, status = "applied", error;
  try {
    const raw = await bounded((signal, deadlineAt) => runtime.squadronDecider(packet, {
      receiverId, side, signal, deadlineAt, matchId: runtime.matchId,
      recordProviderMetadata: data => { if (data) providerMetadata = clone(data); },
      recordRouting: data => { routing = clone(data); },
    }), runtime.timeoutMs, runtime.signal);
    prepared = job.prepare(raw);
    if (!prepared.config) status = "retained";
  } catch (failure) {
    if (runtime.signal?.aborted) throw fail("CAPTAIN_ABORTED", "Parent cancelled squadron execution.");
    status = "rejected";
    error = { code: failure?.path ? "CAPTAIN_SQUADRON_DECISION" :
      ["CAPTAIN_TIMEOUT", "CAPTAIN_ABORTED"].includes(failure?.code) ? failure.code : "CAPTAIN_PROVIDER",
    ...(failure?.path ? { path: failure.path } : {}) };
  }
  const entry = { turn, key, time: at, shipId: receiverId, requestHash, status,
    strategy: { id: runtime.strategy.id, version: runtime.strategy.version },
    ...(prepared?.decision ? { decision: prepared.decision } : {}), ...(error ? { error } : {}),
    ...(routing ? { routing } : {}),
    ...(providerMetadata ? { providerMetadata } : {}) };
  if (runtime.recordProvider) await runtime.recordProvider([entry]);
  if (runtime.record) await runtime.record(clone([entry]));
  runtime.entries.push(entry);
  if (runtime.signal?.aborted) throw fail("CAPTAIN_ABORTED", "Parent cancelled after recording the squadron result.");
  return { ...prepared, status };
}
function evaluateShipReview(w, S, runtime, frame, context, state, ship) {
  const {
    at, due, patternDispatch, jobs, elided, work,
    reviewSettlement, settlementOwnerById, scalarBubbleCache, squadronOfficers,
  } = state;

    const delayed = due.some(result => result.ship === ship);
    const captain = ensure(ship), squadronDelegated = squadronOfficers?.has(ship.id), deterministicOnly = !!ship.patternSlot,
      isDefault = defaultProgram(captain.program),
      exceptionFallback = !deterministicOnly && !squadronDelegated && !(isDefault && activeStrike(ship)) &&
        runtime.defaultCaptains && captain.program.mode !== "hold",
      defaultCaptain = exceptionFallback && isDefault;
    const canReactToWarhead = exceptionFallback && (ship.inventory.some(m => m.hp > 0 &&
      ["shield", "laser", "deceiver"].includes(m.type)) || captain.program.authority.flightModes.includes("burn") &&
      ship.inventory.some(m => m.hp > 0 && m.type === "drive"));
    let exceptionEvents = exceptionFallback && ship.captainReview?.exceptionEvents ?
      new Set(ship.captainReview.exceptionEvents) : undefined;
    const trace = (id, trigger, status, reason, orders = {}, detail = {}) => {
      if (exceptionFallback && status === "blocked" && reason.startsWith("escape-blocked:"))
        (exceptionEvents ||= new Set()).add("escape-blocked");
      if (["blocked", "suppressed", "trigger-fired"].includes(status) ||
          status === "skipped" && !["trigger-not-fired", "trigger-not-met", "no-new-damage"].includes(reason))
        (((ship.captainReview ||= {}).responses ||= {})[id] ||= {}).lastAttempt = { at, status, reason };
      return noteCaptainTrace(ship, at, id, trigger, status, reason, orders, { rules: S.rulesFor(w), ...detail });
    };
    let program = defaultCaptain ? { ...Orders.compile({ orders: Orders.defaultCaptainOrders }, ship),
      watch: { options: [], wakeWhen: [{ id: "default-contact", condition: { type: "contact-within", rangeKm: 2000 } },
        ...(canReactToWarhead ? [{ id: "default-warhead", condition: defaultWarheadWake }] : [])] } } :
      executableProgram(captain.program);
    const capability = capabilityRecovery(ship, program, at);
    const hasDrive = ship.inventory.some(m => m.type === "drive" && m.hp > 0);
    if (capability?.missing.length) {
      const owners = MissionLedger.issued(w, ship);
      let retire;
      if (owners) for (const owner of owners.values()) if (owner.ownerKind === "response" &&
        (capability.affected.includes(owner.ownerId) ||
          owner.expiry.requires?.some(type => capability.missing.includes(type)))) (retire ||= []).push(owner);
      if (retire) for (const owner of retire) {
        S.retireDoctrineMissions(ship, w, MissionLedger.responseOwners(ship, owner.ownerId), state.doctrineChanges ||= []);
        trace(owner.ownerId, "hardware-changed", "cancelled", "Required hardware unavailable; response retired.");
      }
    }
    if (capability?.missing.length || ship.captain.capabilityRecovery?.missing.length) program = capabilityProgram(program, ship,
      capability?.missing.includes("drive") && !ship.captain.capabilityRecovery?.missing.includes("drive"));
    const dynamicReflexDue = program.responses.some(r => !r.pickupEscape && Reflexes.kind(r));
    const priorHp = ship.captainReview?.reactions?.hp;
    const reaction = Reactions.monitor(w, S, ship, { at, defaultCaptain, exceptionFallback });
    if ((!priorHp || reaction.hardwareEdited) && ship.inventory.some(m =>
      (m.type === "sensor" || m.type === "deceiver") && m.hp <= 0 && (!priorHp || priorHp[m.id] > 0)) &&
      S.repairMissionReferences(w, ship)) (state.doctrineChanges ||= []).push(ship.id);
    let coverDue = false;
    if (ship.flightLayers) for (const layer of ship.flightLayers.order.layers) {
      if (layer.ownerKind !== "flight-response") continue;
      const top = topFlightIs(ship, layer.ownerId);
      if (layer.expiry.kind === "received-fire-quiet") {
        const { seconds } = layer.expiry;
        layer.expiry.at = Reactions.latestBeamAt(w, ship, (layer.expiry.at ?? layer.startedAt + seconds) - seconds, at) + seconds;
      }
      const expired = layer.expiry.at <= at + 1e-8;
      if (expired && (!top || layer.purpose === "cover-no-return") ||
          capability?.missing.some(type => type !== "drive" && layer.expiry.requires?.includes(type)) ||
          !hasDrive && (layer.purpose !== "evasion" || !top)) {
        S.retireDoctrineMissions(ship, w, flightResponse(ship, layer.ownerId), state.doctrineChanges ||= []);
        if (!hasDrive) trace(layer.ownerId, "hardware-changed", "cancelled", "No live drive; temporary flight retired.");
      } else if (expired && layer.purpose === "cover") coverDue = true;
    }
    const activeResponseFlight = ship.flightLayers?.order.layers.at(-1);
    if (reaction.hardwareEdited && activeResponseFlight?.ownerKind === "flight-response" && hasDrive &&
        activeResponseFlight.expiry.at > at + 1e-8) {
      try { checkFlightExposure(w, S, ship, "continuation", activeResponseFlight.value); }
      catch (error) {
        if (!error.bindingReason) throw error;
        S.retireDoctrineMissions(ship, w, MissionLedger.responseOwners(ship, activeResponseFlight.ownerId), state.doctrineChanges ||= []);
        trace(activeResponseFlight.ownerId, "hardware-changed", "cancelled", `Response flight no longer valid: ${error.bindingReason}.`);
      }
    }
    if (!ship.flightLayers && ship.flight.mode !== "coast" && captain.flightRecovery &&
        captain.flightRecovery.flightRevision === ship.flightRevision && capability?.missing.includes("drive")) {
      const recovery = retiredFlightRecovery(w, S, ship, { flight: ship.flight, progress: ship.flightProgress });
      if (recovery) {
        S.commitRetirementRecovery(w, ship, recovery, "hardware-loss");
        (state.doctrineChanges ||= []).push(ship.id);
      }
    }
    if (S.releaseWaivedSurfaceProtection?.(w, ship)) (state.doctrineChanges ||= []).push(ship.id);
    const protection = topFlightIs(ship, "surface-safety") ? MissionLedger.flightResponse(ship, "surface", "surface-safety") : null;
    const danger = !ship.docking?.rescue &&
      reaction.navigation.sort((a, b) => a.clearance / a.closingSpeed - b.clearance / b.closingSpeed)[0];
    let safetyAction = null, early = null;
    if (protection && hasDrive) {
      const body = w.bodies.find(b => b.id === protection.bodyId), pose = S.bodyPose(w.bodies, body.id, at);
      const radial = ((ship.x - pose.x) * (ship.vx - pose.vx) + (ship.y - pose.y) * (ship.vy - pose.vy)) /
        Math.max(1, Math.hypot(ship.x - pose.x, ship.y - pose.y));
      const sameThreat = (!danger || danger.bodyId === protection.bodyId) && protection.acceleration === S.acceleration(ship);
      const running = ship.flightProgress?.status !== "failed" && at < ship.flight.startedAt + ship.flight.duration - .5;
      if (sameThreat && (at < (protection.nextReviewAt ?? -Infinity) || radial < .05 && running)) return;
      const lower = MissionLedger.flightBelow(ship, flightResponse(ship, "surface-safety")) ||
        S.continuingGuidance(ship);
      const resume = resumeOrder(lower.flight);
      const surface = surfaceObservation(w, S, ship, frame, at, lower.flight);
      if (surface.intelligence.messages) early = surface;
      const savedForecast = Safety.surfaceForecast(surface, { own: ship, guidance: lower, horizon: 600, requiredKm: 2, bodyId: body.id });
      const validate = flightValidator(w, S, ship, surface);
      let infeasible = null;
      try { checkFlightExposure(w, S, ship, "continuation", lower, surface); }
      catch (error) { if (!error.bindingReason) throw error; infeasible = error; }
      if (radial >= .05 && savedForecast.status === "clear" && !infeasible) safetyAction = {
        id: "surface-safety-release", description: "Surface clearance recovered; resume the forecast-clear saved flight.",
        orders: { flight: clone(resume) } };
      else {
        if (running &&
            Safety.surfaceForecast(surface, { own: ship, horizon: 600, requiredKm: 0 }).status === "clear") return;
        const hold = radial >= .05 ? Safety.recovery(surface, { own: ship, validate,
          ...(infeasible ? { preferred: unheld(resume), reason: `Saved flight no longer valid: ${infeasible.bindingReason}.` } : {}) }) : null;
        if (hold && infeasible?.issues) hold.state.issues = clone(infeasible.issues);
        if (hold?.state.forecast === "public-body-clear") safetyAction = {
          id: "surface-safety-release", description: infeasible ? "Saved flight no longer valid for this hull; hold on a forecast-clear replacement." :
            "Prior flight remains unsafe; hold on a forecast-clear replacement.",
          orders: { flight: hold.flight }, surfaceReplacement: true, ...(infeasible ? { flightRecovery: hold.state } : {}) };
        else safetyAction = surfaceEscapeAction(w, S, ship, danger || {
          bodyId: body.id, heading: Math.atan2(ship.y - pose.y, ship.x - pose.x),
          closingSpeed: Math.max(.01, -radial), braking: Math.max(1e-9, S.acceleration(ship)), requiredClearanceKm: 2,
        }, surface, { forecast: savedForecast, reason: "Saved flight remains unsafe; retain or improve the escape." }, at);
      }
    } else if (danger && S.acceleration(ship) > 0) {
      // The straight-line warning only nominates a check: a standing flight whose own receiver-local forecast
      // clears the surface by the required margin keeps control; impact, margin or no forecast intervenes.
      const surface = surfaceObservation(w, S, ship, frame, at);
      if (surface.intelligence.messages) early = surface;
      const gate = surfaceGate(w, S, ship, danger, surface, at);
      if (gate.defer) {
        const pending = ship.captainReview.reactions.pending?.[`navigation:${danger.bodyId}`];
        if (pending?.detail) pending.detail.standingForecast = clone(gate.forecast);
      } else safetyAction = surfaceEscapeAction(w, S, ship, danger, surface, gate, at);
    }
    if (safetyAction) reaction.urgent = true;
    const previous = ship.captainReview?.signatures ? ship.captainReview : null;
    // Shield-reserve and coverage responses latch once per crossing below shieldBelow/coverageBelow and re-arm
    // at or above it (coverage also when pressure ages out). They are checked at every review, so a crossing
    // between reviewSeconds still fires at the first review after it, with or without a watch.
    const reserves = {}, reserveOf = r => (reserves[r.shieldBasis || "aggregate"] ??=
      shieldReserve(w, S, ship, r.shieldBasis, at) || { fraction: null });
    const shieldOf = r => reserveOf(r).fraction;
    const coverages = {}, coverageOf = r => (coverages[r.id] ??= coverageState(w, S, ship, r, at));
    const coverageLow = r => !!coverageOf(r).coverage && coverageOf(r).coverage.fraction < r.coverageBelow - 1e-12;
    const priorLatch = ship.captainReview.responses || {};
    let pickupReady = false, pickupOwn;
    for (const r of program.responses) if (r.pickupEscape?.allowFlightChange) {
      pickupOwn ||= { layer: S.Space.layer(ship), flight: ship.flight, flightProgress: ship.flightProgress,
        cargoModules: S.carriedRelics(w, ship).map(r => r.moduleId) };
      const { cargoModules: slots } = pickupOwn, last = priorLatch[r.id];
      if (last?.pickupSlots?.some(id => !slots.includes(id)))
        last.pickupSlots = last.pickupSlots.filter(id => slots.includes(id));
      if (Reflexes.escaping(pickupOwn) && slots.some(id => !last?.pickupSlots?.includes(id)))
        ((ship.captainReview.responses ||= {})[r.id] ||= {}).pickupSlots = slots;
      if (Reflexes.pickupPending(pickupOwn, last) &&
          (last?.pickupBlockedAt === undefined || at - last.pickupBlockedAt >= program.reviewSeconds))
        pickupReady = true;
    }
    const shieldCrossing = program.responses.some(r => r.when === "shield-low" &&
      shieldOf(r) !== null && shieldOf(r) < r.shieldBelow && !priorLatch[r.id]?.shieldLow);
    const coverageCrossing = program.responses.some(r => r.when === "coverage-loss" && coverageLow(r) && !priorLatch[r.id]?.coverageLow);
    // drive-heat: own drive telemetry and own flight only; the burnout threshold itself stays hidden.
    const heat = driveHeatOf(ship), hotOf = r => r.when === "drive-heat" && heat.emergency && heat.peak >= r.heatAbove - 1e-9;
    const heatCrossing = program.responses.some(r => hotOf(r) && !priorLatch[r.id]?.heatHot);
    const evadeState = evasionLayer(ship);
    const evasionDue = evadeState && topFlightIs(ship, evadeState.ownerId) &&
      (at >= evadeState.expiry.at - 1e-8 || !hasDrive);
    // Withdraw-and-return: a departed escape/withdrawal keeps the flight it replaced until its return
    // condition holds; any other flight order (or removal of the response) cancels the return, visibly.
    const pendingReturn = withdrawalLayer(ship);
    const returnCheck = pendingReturn && topFlightIs(ship, pendingReturn.ownerId) &&
      at >= Math.min(pendingReturn.checkAt ?? -Infinity, pendingReturn.expiry.at) - 1e-8;
    const responseExpiry = id => MissionLedger.responseExpiry(ship, id, w);
    const missionDue = program.responses.some(r => {
      const expiry = responseExpiry(r.id);
      if (expiry?.kind === "cue") return expiry.at <= at + 1e-8;
      return expiry?.kind === "response-recovery" && expiry.notBefore <= at + 1e-8 &&
        expiry.notBefore > (previous?.time ?? -Infinity) + 1e-8;
    });
    const lastBeam = previous?.signatures.beams ?? -Infinity;
    const incoming = w.incomingLight?.[ship.id];
    const exceptionBeam = exceptionFallback && !defaultCaptain && incoming?.length &&
      at - lastBeam > 30 && Reactions.latestBeamAt(w, ship, lastBeam, at) > lastBeam;
    const beamCrossing = exceptionBeam || program.responses.some(r => r.when === "incoming-beams" || r.cover || r.protectedTerminal || r.ranging) &&
      incoming?.some(receipt => receipt.at <= at && receipt.at > lastBeam);
    const bandReview = program.responses.some(r => r.when === "contact-band" && !priorLatch[r.id]?.strikeSuspension);
    const fireReview = program.responses.some(r => (r.fireQuality || r.coldHunter) && !priorLatch[r.id]?.schemaSuspension);
    const closingPolicies = program.responses.filter(r => r.payloadDefense?.uncertaintySigma > 0 &&
      !priorLatch[r.id]?.schemaSuspension && (priorLatch[r.id]?.count || 0) < r.payloadDefense.maxCount &&
      at >= (priorLatch[r.id]?.at ?? -Infinity) + r.payloadDefense.cooldown - 1e-8 &&
      !pendingReturn && !evadeState);
    const closingReview = closingPolicies.length && (() => {
      const local = early || observation(w, S, ship, frame, { at, reviewOnly: true });
      const { id, x, y, vx, vy, radius } = ship;
      const packet = { time: at, own: { id, x, y, vx, vy, radius, layer: S.Space.layer(ship) }, contacts: local.contacts };
      return closingPolicies.some(r => Reflexes.payloadThreats(packet, r.payloadDefense)
        .some(t => t.id !== priorLatch[r.id]?.threat?.id &&
          t.id !== priorLatch[r.id]?.predicateTrace?.latest?.actual?.contact));
    })();
    const doctrineFault = exceptionFallback && ship.captain.doctrineState?.errorAt === at;
    const retryException = exceptionFallback && captain.coalescedWake?.availableAt <= at + 1e-8;
    const exceptionClosing = canReactToWarhead && !defaultCaptain && (Orders.contactBandMatches(defaultWarheadWake,
      settlementOwnerById?.get(ship.id)?.contacts ?? Fleet.contactsOf(ship), ship, at, null, true) ||
      Orders.contactBandMatches(defaultWarheadWake, w.intel[ship.side].contacts, ship, at, null, true, ship.id));
    const closingChanged = exceptionFallback && !!previous?.triggers?.exceptionClosing !== !!exceptionClosing;
    if (!capability && !program.watch && !fireReview && !closingReview && !reaction.urgent && !beamCrossing && !shieldCrossing && !coverageCrossing && !heatCrossing && !pickupReady && !bandReview && !evasionDue && !returnCheck && !coverDue && !missionDue && !exceptionEvents && !retryException && !doctrineFault && !closingChanged && previous && at - previous.time < program.reviewSeconds - 1e-8) return;
    const deferred = previous?.workDeferred;
    const alertHash = reviewHash(ship, "alerts", reaction.alerts.map(a => [a.id, a.severity, a.active]));
    const previousResult = runtime.entries.find(entry =>
      entry.turn === runtime.turn && entry.key === `${at}:${ship.id}`);
    if (!capability && !safetyAction && !fireReview && !beamCrossing && !shieldCrossing && !coverageCrossing && !pickupReady &&
        !program.responses.some(r => r.when === "damage" && reaction.alerts.some(a => a.event === "damage")) && deferred && (work || runtime.replay) &&
        !(runtime.replay && previousResult) &&
        (!work || deferred.windowId === work.budget.window.id) &&
        at < Math.min(deferred.retryAt, deferred.windowEndTime) - 1e-8 &&
        deferred.alertHash === alertHash) return;
    const inert = inertStandingOrders(runtime, program) && !previousResult;
    const scalarReview = !early && !safetyAction && !ship.captain.program.responses.length && !evadeState &&
      !pendingReturn && !!reviewSettlement;
    let view = early || (scalarReview ? scalarReviewObservation(w, S, ship, frame, at, settlementOwnerById, scalarBubbleCache) :
      observation(w, S, ship, frame, { at, scoped: true }));
    const hp = Object.fromEntries(ship.inventory.map(m => [m.id, m.hp]));
    const baseline = previous?.baseline || hp;
    const hpLoss = ship.captainReview.reactions.hpLoss || 0;
    const newDamage = hpLoss > (previous?.reactions?.reviewedHpLoss || 0);
    const signatures = { orders: `${captain.revision}:${ship.flightRevision || 0}`,
      hp: reviewHash(ship, "hp", hp), cargoRevision: reaction.cargoRevision, flight: ship.flightProgress?.status || "",
      capture: reviewHash(ship, "capture", [ship.captureTarget?.bodyId ?? null, ship.captureTarget?.status ?? null, ship.extraction?.bodyId ?? null,
        !!ship.extraction?.complete, !!ship.extraction?.blockedByOpposing]),
      beams: Math.max(-Infinity, ...(view.own.incomingBeams?.groups || []).map(g => g.lastAt)),
      messages: view.intelligence.messages.length };
    ship.captainReview.reactions.reviewedHpLoss = hpLoss;
    ship.captainReview = { reactions: ship.captainReview.reactions, time: at, baseline, signatures,
      // These private mutable ledgers move to the new review root; packets detach at dispatch.
      ...(previous?.wakeState ? { wakeState: previous.wakeState } : {}),
      ...(previous?.responses ? { responses: previous.responses } : {}),
      ...(previous?.evasionHistory ? { evasionHistory: previous.evasionHistory } : {}),
      ...(Number.isFinite(previous?.lastDamageAt) ? { lastDamageAt: previous.lastDamageAt } : {}) };
    const latched = ship.captainReview.responses || {};
    const changed = [...new Set(reaction.alerts.map(a => a.event))];
    if (capability) changed.push(capability.status === "terminated" ? "capability-lost" : "capability-restored");
    if (!previous || previous.signatures.orders !== signatures.orders) changed.push("orders");
    if (newDamage) {
      changed.push("damage"); ship.captainReview.lastDamageAt = ship.captainReview.reactions.lastDamageEvidenceAt ?? at;
    }
    if (previous && (previous.signatures.cargoRevision ?? 0) !== signatures.cargoRevision) changed.push("cargo");
    if (previous?.signatures.flight !== signatures.flight && signatures.flight === "failed") changed.push("flight-failed");
    if (previous?.signatures.flight !== signatures.flight && signatures.flight === "complete") changed.push("flight-complete");
    if (previous?.signatures.capture !== undefined && previous.signatures.capture !== signatures.capture) changed.push("capture");
    const burnEnd = ship.flight.startedAt + ship.flight.duration;
    const actionEnded = at >= burnEnd - 1e-8 && previous?.time < burnEnd - 1e-8;
    if (actionEnded) changed.push("flight-complete");
    const newBeam = signatures.beams > (previous?.signatures.beams ?? -Infinity);
    if (newBeam) changed.push("incoming-beams");
    if (pickupReady) changed.push("cargo-acquired");
    if (previous ? previous.signatures.messages !== signatures.messages : signatures.messages) changed.push("messages");
    const triggers = ship.captainReview.triggers = watchTriggers(w, S, ship, program, view.contacts,
      { at, hpLoss, beamAt: signatures.beams }, previous?.triggers);
    const crossings = triggerChanges(triggers, previous?.triggers);
    changed.push(...crossings);
    // Received fire is material at onset (no receipt in the preceding 30 s), not for every later pulse.
    const fireOnset = Number.isFinite(signatures.beams) && !(previous?.triggers?.lastBeamAt >= signatures.beams - 30);
    // Depletion-rate responses compare own shield fraction between evaluated reviews at least one
    // second apart; they latch once per projected time-to-empty below secondsToEmpty and re-arm when it
    // recovers. The sample lives with the reaction monitor's hull state so officer-gated reviews keep it.
    let drain = null;
    if (program.responses.some(r => ["shield-draining", "sustained-cover"].includes(r.when))) {
      const rules = { shieldCapacity: S.SENSOR?.shieldCapacity };
      const fraction = Orders.shieldFraction(ship, rules);
      const monitor = ship.captainReview.reactions, trend = monitor.shieldTrend, dt = trend ? at - trend.time : 0;
      if (fraction !== null && !(trend && dt < 1 - 1e-8)) monitor.shieldTrend = { time: at, fraction };
      if (fraction !== null && trend && dt >= 1 - 1e-8) {
        const rate = (trend.fraction - fraction) / dt;
        drain = { shield: fraction, drainPerSecond: rate, secondsToEmpty: rate > 0 ? fraction / rate : null };
      }
      if (program.responses.some(r => ["weakest", "lowest", "facing"].includes(r.cover?.shieldBasis)))
        monitor.shieldBankTrend = Orders.sampleShieldBanks(ship, rules, at, monitor.shieldBankTrend);
    }
    if (drain) ship.captainReview.reactions.shieldDrain = { ...drain, at };
    const draining = r => drain && drain.secondsToEmpty !== null && drain.secondsToEmpty < r.secondsToEmpty;
    // Rules v18 band responses latch once per episode and re-arm only when no delivered contact still
    // qualifies (latched contacts keep the 20% hysteresis), so refreshed evidence does not refire them.
    const bandIds = {}, bandOf = r => (bandIds[r.id] ??= Orders.contactBandMatches(r.contactBand, view.contacts,
      { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, layer: S.Space.layer(ship) }, at,
      latched[r.id]?.bandMet ? new Set(latched[r.id].bandIds || []) : null));
    const strikeTargets = new Map(), strikeOf = r => {
      if (!strikeTargets.has(r.id)) strikeTargets.set(r.id, Orders.strikeTarget(r, { ...view, time: at }));
      return strikeTargets.get(r.id);
    };
    const rebindingStrike = r => Orders.strikePolicy(r).rebind === "new-contact" && strikeOf(r) &&
      latched[r.id]?.boundContactId && strikeOf(r).id !== latched[r.id].boundContactId;
    const bandCrossing = program.responses.some(r => r.when === "contact-band" &&
      !latched[r.id]?.strikeSuspension && bandOf(r).length && (!latched[r.id]?.bandMet || rebindingStrike(r)));
    const depletionOf = r => Orders.depletionGate(r, { ...view, time: at }, ship.captainReview);
    for (const r of program.responses.filter(r => r.depletion))
      if (!depletionOf(r).met && latched[r.id]?.depletionMet) latched[r.id].depletionMet = false;
    // A fired escape renews (re-resolved from current evidence) when its own burn has ended while own
    // hardware still received beams in the last 30 s, until sustainSeconds of total escape time. Another
    // flight order (commander, captain or other reflex) ends the sustained escape.
    const underFire = Number.isFinite(signatures.beams) && at - signatures.beams <= escapeUnderFireSeconds + 1e-8;
    const sustainable = program.responses.filter(r => {
      if (!r.escape || r.cover || !underFire) return false;
      const active = escapeLayer(ship, r.id);
      if (!active || !topFlightIs(ship, r.id) || at >= active.expiry.at - 1e-8) return false;
      const end = active.burnEndsAt, start = active.startedAt;
      return (at >= end - 1e-8 || ["complete", "failed"].includes(ship.flightProgress?.status)) &&
        at - start < (r.escape.sustainSeconds ?? escapeSustainSeconds) - 1e-8;
    });
    // A fired response with revert restores its named settings once own hardware has received no beam for
    // revert.afterSeconds since both the response and the latest received beam (first review after that).
    // quiet:'damage' counts from the latest own HP loss instead; shieldAtLeast also waits for own reserve.
    const lastBeamAt = Number.isFinite(signatures.beams) ? signatures.beams : -Infinity;
    const lastDamageAt = ship.captainReview.lastDamageAt ?? -Infinity;
    const quietSince = r => Math.max(responseExpiry(r.id).startedAt, r.revert.quiet === "damage" ? lastDamageAt : lastBeamAt);
    const revertShield = r => r.revert.shieldAtLeast === undefined ? null :
      shieldReserve(w, S, ship, r.revert.shieldBasis, at)?.fraction ?? null;
    // Explicit revert orders lapse after any later commander order; pre-response restores stay field-level,
    // skipping exactly the fields edited since the firing.
    const reverting = program.responses.filter(r => r.revert && responseExpiry(r.id)?.kind === "response-recovery" &&
      (r.revert.restore === "pre-response" || captain.revision === responseExpiry(r.id).captainRevision) &&
      at - quietSince(r) >= r.revert.afterSeconds - 1e-8 &&
      (r.revert.shieldAtLeast === undefined || revertShield(r) !== null && revertShield(r) >= r.revert.shieldAtLeast - 1e-9));
    const reflexDue = capability || fireReview || closingReview || evasionDue || returnCheck || coverDue || heatCrossing || pickupReady || missionDue || sustainable.length > 0 || reverting.length > 0 || shieldCrossing || coverageCrossing || newBeam && program.responses.some(r => r.cover || r.when === "incoming-beams") ||
      program.responses.some(r => r.when === "shield-draining" && draining(r) && !latched[r.id]?.shieldDrain) || bandCrossing ||
      crossings.some(event => program.responses.some(r => r.when === event));
    const defaultEvents = defaultCaptain ? [...new Set([
      ...reaction.alerts.filter(a => a.active).map(a => a.event),
      ...(fireOnset ? ["incoming-beams"] : []),
      ...(triggers.met.includes("wake:default-contact") && !previous?.triggers?.ack?.met?.includes("wake:default-contact") ?
        ["contact-within-reach"] : []),
      ...(triggers.met.includes("wake:default-warhead") && !previous?.triggers?.ack?.met?.includes("wake:default-warhead") ?
        ["warhead-band-closing"] : []),
      ...(previous && changed.includes("capture") ? ["capture-geometry-changed"] : [])])] : [];
    const defaultWake = defaultCaptain && (defaultEvents.length > 0 ||
      captain.coalescedWake && at >= captain.coalescedWake.availableAt - 1e-8);
    if (exceptionFallback && !defaultCaptain) {
      for (const a of reaction.alerts) if (a.active) (exceptionEvents ||= new Set()).add(a.event);
      if (fireOnset) (exceptionEvents ||= new Set()).add("incoming-beams");
      if (doctrineFault) (exceptionEvents ||= new Set()).add("doctrine-fault");
      if (exceptionClosing && closingChanged) (exceptionEvents ||= new Set()).add("warhead-band-closing");
      if (exceptionClosing) triggers.exceptionClosing = true;
    }
    const doctrineSwitchAt = (captain.doctrineState?.switchedAt ?? at) + (program.doctrineDwellSeconds ?? 30);
    const doctrineSwitchReady = program.doctrines && program.watch?.options?.some(o => o.doctrine !== undefined &&
      o.doctrine !== captain.doctrineState?.active) && at >= doctrineSwitchAt - 1e-8 &&
      (previous?.time ?? -Infinity) < doctrineSwitchAt - 1e-8;
    // A crossing preempted by a reflex still calls for an officer review as soon as the reflex settles.
    const crossingPending = program.mode !== "hold" &&
      previous?.pendingEvents?.some(event => event === "contacts" || event === "trigger");
    // Baseline a newly installed hybrid for JS without waking its officer on a quiet hull.
    const quietReflexInstall = program.watch && !previous && (program.responses.length || program.doctrines?.length) &&
      deterministicProgram(program) && !program.watch.escalations?.some(e => e.when === "orders");
    const reviewEvents = quietReflexInstall ? changed.filter(event => event !== "orders") : changed;
    const material = !!exceptionEvents || retryException || !!program.watch && (doctrineSwitchReady && triggers.live || defaultWake || crossingPending || captain.coalescedWake && at >= captain.coalescedWake.availableAt - 1e-8 ||
      fireOnset || reviewEvents.some(event => ["orders", "contacts", "trigger", "cargo", "capture", "flight-failed",
        "flight-complete", "capability-lost"].includes(event)));
    if (!reaction.urgent && !material && !reflexDue && previous && at - previous.time < program.reviewSeconds - 1e-8) {
      ship.captainReview = { ...previous, reactions: ship.captainReview.reactions, triggers };
      return;
    }
    for (const r of program.responses.filter(r => r.when === "shield-low")) {
      const shield = shieldOf(r);
      if (shield !== null && shield >= r.shieldBelow && latched[r.id]?.shieldLow) latched[r.id].shieldLow = false;
      if (shield !== null && shield < r.shieldBelow && !latched[r.id]?.shieldLow) changed.push("shield-low");
    }
    for (const r of program.responses.filter(r => r.when === "coverage-loss")) {
      if (!coverageLow(r) && latched[r.id]?.coverageLow) latched[r.id].coverageLow = false;
      if (coverageLow(r) && !latched[r.id]?.coverageLow) changed.push("coverage-loss");
    }
    for (const r of program.responses.filter(r => r.when === "shield-draining")) {
      if (drain && !draining(r) && latched[r.id]?.shieldDrain) latched[r.id].shieldDrain = false;
      if (draining(r) && !latched[r.id]?.shieldDrain) changed.push("shield-draining");
    }
    for (const r of program.responses.filter(r => r.when === "drive-heat")) {
      if (!hotOf(r) && latched[r.id]?.heatHot) latched[r.id].heatHot = false;
      if (hotOf(r) && !latched[r.id]?.heatHot) changed.push("drive-heat");
    }
    for (const r of program.responses.filter(r => r.when === "contact-band")) {
      if (!bandOf(r).length && latched[r.id]?.bandMet) { latched[r.id].bandMet = false; delete latched[r.id].bandIds; }
      if (!latched[r.id]?.strikeSuspension && bandOf(r).length && (!latched[r.id]?.bandMet || rebindingStrike(r)))
        changed.push("contact-band");
    }
    Orders.refreshResponseReadiness(program, latched, at, basis => shieldReserve(w, S, ship, basis, at), changed,
      r => r.when === "shield-low" ? shieldOf(r) !== null && shieldOf(r) < r.shieldBelow :
        r.when === "shield-draining" ? draining(r) : r.when === "coverage-loss" ? coverageLow(r) : r.when === "drive-heat" ? hotOf(r) :
          r.when === "contact-band" && bandOf(r).length);
    for (const r of program.responses.filter(r => r.depletion))
      if (depletionOf(r).met && !latched[r.id]?.depletionMet && !latched[r.id]?.rearmPending)
        changed.push("depletion-under-fire");
    // Decision1 is asked on material change, or at the review cadence only while a trigger is live.
    // Prepared reflexes still run between officer reviews without consulting Decision1.
    let officerDue = !squadronDelegated && !(fireReview && !program.watch && deterministicProgram(program));
    const officerEvents = program.watch ? [...new Set([...reviewEvents, ...(previous?.pendingEvents || [])])] : reviewEvents;
    if (program.watch) {
      ship.captainReview.pendingEvents = officerEvents;
      ship.captainReview.nextOfficerAt = previous?.nextOfficerAt ?? 0;
      const live = triggers.live || captain.compilation?.status === "pending" ||
        ship.captainReview.pendingEvents.some(event => event !== "messages") ||
        Object.keys(ship.captainReview.reactions.active || {}).some(id => /^(navigation:|proximity:)/.test(id));
      officerDue = !squadronDelegated && program.mode !== "hold" && (defaultCaptain ? !!defaultWake :
        reaction.urgent || material || live && at >= ship.captainReview.nextOfficerAt - 1e-8);
      if (!capability && !fireReview && !officerDue && !dynamicReflexDue && !evasionDue && !returnCheck && !sustainable.length && !reverting.length && !program.responses.some(r => r.cover || changed.includes(r.when))) return;
    }
    if (!fireReview && !changed.length && !dynamicReflexDue && !evasionDue && !returnCheck && !missionDue && !sustainable.length && !reverting.length && !program.watch && !material && !program.responses.some(r => r.cover)) return;
    if (scalarReview && !inert) view = observation(w, S, ship, frame, { at, scoped: true });
    // A prepared response re-arms only on new loss since it last fired (any new loss
    // without minHpLoss). While its own applied flight still runs, repeats coalesce
    // into that activation instead of restarting the burn and its clocks.
    const fired = ship.captainReview.responses || {};
    let activeSiteWork;
    const running = (last, flight) => last?.flightApplied && (ship.flightRevision || 0) === last.flightRevision &&
      captain.revision === last.captainRevision && !["complete", "failed"].includes(ship.flightProgress?.status) &&
      !(Number.isFinite(flight.duration) && at >= last.at + flight.duration - 1e-8);
    const coverActions = program.responses.filter(r => r.cover).flatMap(r => {
      const states = ship.captainReview.reactions.cover ||= {}, state = clone(states[r.id] || {});
      const layer = MissionLedger.flightResponse(ship, undefined, r.id);
      state.phase = layer?.phase || (layer ? "withdraw" : undefined);
      if (state.heading !== undefined) state.appliedPhase = state.phase || "cover";
      let orders = Orders.coverOrders(r, view, state, drain, ship.captainReview.reactions.shieldBankTrend);
      const coverResume = state.resumeDue && topFlightIs(ship, r.id);
      if (coverResume) {
        const lower = MissionLedger.flightBelow(ship, flightResponse(ship, r.id));
        orders = { flight: resumeOrder(lower.flight) };
      }
      if (state.phase === "idle" && layer && (layer.purpose === "cover-no-return" ||
          layer.purpose === "cover" && !coverResume))
        S.retireDoctrineMissions(ship, w, flightResponse(ship, r.id), state.doctrineChanges ||= []);
      delete state.resumeDue;
      if (!orders) {
        delete state.phase;
        delete state.appliedPhase;
      }
      if (state.gate) {
        trace(r.id, r.when, orders ? "trigger-fired" : "skipped", state.gate.reason, orders || {},
          { inputs: triggerInputs(view, state.gate) });
        if (!orders) ((ship.captainReview.responses ||= {})[r.id] ||= {}).lastSkip =
          { at, responseId: r.id, reason: state.gate.reason, ...state.gate };
      }
      if (!orders) states[r.id] = state;
      return orders ? [{ id: r.id, description: `${r.description} (${state.phase})`, orders, coverState: state,
        ...(coverResume ? { coverResume: true, revert: true } : {}) }] : [];
    });
    const actions = [...coverActions, ...program.responses.filter(r => {
      if (r.mutualAid) return false;
      if (Reflexes.kind(r)) return false;
      if (r.cover) return false;
      const last = fired[r.id], since = hpLoss - (last?.hpLoss ?? 0);
      const skip = reason => {
        const changedReason = fired[r.id]?.lastSkip?.reason !== reason;
        (fired[r.id] ||= {}).lastSkip = { at, responseId: r.id, reason };
        trace(r.id, r.when, "skipped", reason,
          { ...r.orders, ...(r.evasion || r.escape ? { flight: true } : {}) },
          { rules: S.rulesFor(w), inputs: triggerInputs({ ...view, time: at, hpLoss, events: changed }, {}, {
            condition: r.when, minHpLoss: r.minHpLoss, lossSinceLastFire: round3(since),
            shield: shieldOf(r), threshold: r.shieldBelow }) });
        if (changedReason && !["trigger-not-fired", "no-new-damage"].includes(reason))
          S.record(w, "captain-rule-suppressed", { side: ship.side, shipId: ship.id, at, time: at, status: "suppressed",
            activity: { source: `response:${r.when}`, id: r.id, officer: "core", reason,
              trigger: { recovery: "Inspect officers trace for the gate and its clocks; change the named program only if that gate is not intended." } } });
        return false;
      };
      if (last?.schemaSuspension) return skip("schema-suspended");
      if (last?.strikeSuspension) return skip("strike-suspended");
      if (r.when === "contact-band" && r.orders.flight?.mode === "strike" && !strikeOf(r))
        return skip(Orders.strikePolicy(r).binding === "designated" ?
          "designated-contact-does-not-qualify" : "strike-trigger-needs-range");
      if (r.evasion) {
        const state = ship.captainReview.evasionHistory;
        const active = r.evasion.return === false && state && state.flightRevision === ship.flightRevision && at < state.startedAt + state.duration;
        const reason = evadeState || active ? "response-active" : state?.count >= r.evasion.maxCount ? "count-exhausted" :
          state && at < state.startedAt + r.evasion.cooldown - 1e-8 ? "cooldown" : null;
        if (reason) {
          return skip(reason);
        }
        if (last?.blockedAt !== undefined && at - last.blockedAt < escapeRetrySeconds - 1e-8) return skip("escape-retry");
      }
      if (!changed.includes(r.when)) return skip("trigger-not-fired");
      if (r.whileExtracting === "only" && !(activeSiteWork ??= !!extractionCost(ship))) return false;
      if (r.whileExtracting === "never" && (activeSiteWork ??= !!extractionCost(ship))) return false;
      if (program.entrySources?.responses?.[r.id] === "preset:withdraw-on-fire") {
        const active = escapeLayer(ship);
        if (active && program.entrySources.responses[active.ownerId] === "preset:withdraw-on-fire" &&
            active.burnEndsAt > at) return skip("response-active");
      }
      if (last?.rearmPending) return skip("rearm-pending");
      if (r.when === "shield-low" && !(shieldOf(r) !== null && shieldOf(r) < r.shieldBelow && !last?.shieldLow)) return false;
      if (r.when === "shield-draining" && !(draining(r) && !last?.shieldDrain)) return false;
      if (r.when === "depletion-under-fire" && (!depletionOf(r).met || last?.depletionMet)) return skip("depletion-threshold-not-crossed");
      if (r.when === "contact-band" && !(bandOf(r).length && (!last?.bandMet || rebindingStrike(r)))) return false;
      if (r.when === "coverage-loss" && !(coverageLow(r) && !last?.coverageLow)) return false;
      if (r.when === "drive-heat" && !(hotOf(r) && !last?.heatHot)) return false;
      if (r.escape && last?.blockedAt !== undefined && at - last.blockedAt < escapeRetrySeconds - 1e-8) return skip("escape-retry");
      const ownFlight = r.orders.flight || (r.escape && topFlightIs(ship, r.id) ? ship.flight : null);
      if (ownFlight && running(last, ownFlight) && !rebindingStrike(r)) {
        last.hpLoss = hpLoss; last.coalesced = (last.coalesced || 0) + 1;
        if (Orders.rearmPolicy(r)) { delete last.rearmedAt; last.rearmPending = true; }
        if (r.when === "shield-low") last.shieldLow = true;
        if (r.when === "shield-draining") last.shieldDrain = true;
        if (r.when === "contact-band") Object.assign(last, { bandMet: true, bandIds: [...bandOf(r)] });
        if (r.when === "coverage-loss") last.coverageLow = true;
        return skip("response-active");
      }
      if (r.minHpLoss !== undefined && since < r.minHpLoss) return skip("damage-below-threshold");
      return last && r.when === "damage" && since <= 0 ? skip("no-new-damage") : true;
    }).map(r => ({ id: r.id, description: r.description, orders: Orders.responseOrders(r, view),
      ...(r.when === "shield-low" ? { trigger: { shield: shieldOf(r), below: r.shieldBelow,
        ...(["weakest", "lowest", "facing", "any-facing"].includes(r.shieldBasis) ? { basis: reserveOf(r).basis,
          ...(reserveOf(r).moduleId ? { moduleId: reserveOf(r).moduleId } : {}),
          ...(Number.isFinite(reserveOf(r).modules) ? { modules: reserveOf(r).modules } : {}),
          ...(Number.isFinite(reserveOf(r).bearing) ? { bearing: round3(reserveOf(r).bearing) } : {}) } : {}) } } :
        r.when === "shield-draining" ? { trigger: { shield: round3(drain.shield), drainPerSecond: round3(drain.drainPerSecond, 5),
          secondsToEmpty: round3(drain.secondsToEmpty, 1), below: r.secondsToEmpty } } :
          r.when === "contact-band" ? { trigger: { band: r.contactBand.band, contactIds: [...bandOf(r)],
            ...(strikeOf(r) ? { boundContactId: strikeOf(r).id, strikePolicy: Orders.strikePolicy(r) } : {}) } } :
          r.when === "coverage-loss" ? { trigger: coverageTrigger(r, coverageOf(r)) } :
          r.when === "drive-heat" ? { trigger: { driveHeat: { peakHeat: round3(heat.peak), heatAbove: r.heatAbove, hotDrives: heat.hot,
            nextMinuteRisk: round3(heat.nextMinuteRisk, 4), emergencyLegs: heat.legs } } } :
          r.when === "damage" ? { trigger: { hpLoss: round3(hpLoss - (fired[r.id]?.hpLoss ?? 0)) } } : {}) }))];
    const flightLocked = Commands.captainFlightLocked(ship, at);
    for (const r of program.responses.filter(r => Reflexes.kind(r))) {
      const last = fired[r.id] || {};
      if (r.pickupEscape && (!pickupReady || !Reflexes.pickupPending(view.own, last))) continue;
      if (last.strikeSuspension) {
        trace(r.id, r.when, "skipped", "strike-suspended", {}, { inputs: { suspension: clone(last.strikeSuspension) } });
        continue;
      }
      // A finishing payload-defense burn restores flight under the same id this review; its cue waits.
      if (evasionDue && evadeState.ownerId === r.id) continue;
      const expiry = responseExpiry(r.id);
      const replan = () => Reflexes.plan(r, { ...view, time: at, standingOrders: program,
        hpLoss, lastDamageAt: ship.captainReview.lastDamageAt }, ship.captainReview, ship, expiry);
      const expired = expiry?.kind === "cue" && at >= expiry.at - 1e-8;
      const extended = expired && !r.ranging && !r.fireQuality ? replan() : null;
      if (expired && !extended?.orders) {
        const plan = preResponseRestore(S, ship, r.id, expiry.audit);
        if (Object.keys(plan.orders).length) actions.unshift({ id: r.id, description: r.ranging ?
          "Sensor cue complete; restore prior settings, keeping newer edits." : "Threat cue complete; restore prior settings, keeping newer edits.",
          orders: plan.orders, revert: true, cueRestore: true, restorationSkipped: plan.skipped });
        else {
          state.missionRetirements = MissionLedger.queueRetirement(state.missionRetirements, ship, plan.remove);
          last.outcome = "restored-or-superseded";
          trace(r.id, "restoration", "restored", "Cue layer retired without changing effective orders.", {},
            { restoration: { status: "restored", keptNewerFields: plan.skipped } });
        }
        continue;
      }
      const plan = extended || replan();
      const traceLatch = (ship.captainReview.responses ||= {})[r.id] ||= {};
      if (r.pickupEscape && plan.met && !plan.orders) traceLatch.pickupBlockedAt = at;
      if (plan.conditionState) traceLatch.conditionState = clone(plan.conditionState);
      traceLatch.predicateTrace = Reflexes.trace(traceLatch.predicateTrace, plan, at);
      if (!flightLocked || !plan.orders?.flight) trace(r.id, r.when, plan.orders ? "trigger-fired" : "skipped",
        plan.reason || plan.predicate?.condition || (plan.met ? "ready" : "trigger-not-met"), plan.orders, {
          inputs: triggerInputs({ ...view, time: at, hpLoss }, { value: plan.value, threshold: plan.threshold,
            ...(plan.threat ? { threat: plan.threat } : {}) }, plan.predicate) });
      if (plan.orders) actions.push({ id: r.id, description: r.description, orders: plan.orders,
        ...(plan.guardHold ? { guardHold: true } : {}), ...(plan.fireEngage ? { fireEngage: true } : {}),
        ...(plan.temporaryFlight ? { evasion: true, temporaryDuration: plan.flightDuration ?? plan.duration } : {}),
        ...(plan.cue ? { cueDuration: plan.duration } : {}), ...(plan.threat ? { threat: plan.threat } : {}),
        ...(plan.extension ? { extension: true } : {}), ...(plan.partial ? { partial: true } : {}),
        ...(plan.payloadReturn ? { payloadReturn: true } : {}),
        trigger: { value: plan.value, threshold: plan.threshold, ...(plan.skipped ? { skipped: plan.skipped } : {}) } });
      else if (plan.met && plan.reason) {
        const latch = (ship.captainReview.responses ||= {})[r.id] ||= {};
        if (latch.outcome !== plan.reason) {
          latch.triggeredAt = at;
          S.record(w, "captain-reflex-waiting", {
          side: ship.side, shipId: ship.id, responseId: r.id, at, time: at, status: "waiting",
          activity: { source: `response:${r.when}`, id: r.id, officer: "core",
            reason: plan.reason,
            trigger: { value: plan.value, threshold: plan.threshold, ...(plan.recovery ? { recovery: plan.recovery } : {}),
              ...(plan.requiredSeconds ? { requiredSeconds: plan.requiredSeconds, limitSeconds: plan.limitSeconds } : {}) } } });
        }
        latch.outcome = plan.reason;
        latch.lastSkip = { at, responseId: r.id, reason: plan.reason };
      }
    }
    for (const r of reverting) {
      if (actions.some(a => a.id === r.id)) continue;
      const last = latched[r.id], expiry = responseExpiry(r.id);
      const quiet = r.revert.quiet || "beams", restore = r.revert.restore === "pre-response";
      const plan = restore ? preResponseRestore(S, ship, r.id, expiry.audit) : null;
      const orders = restore ? plan.orders : clone(r.revert.orders);
      if (restore && !Object.keys(orders).length) {
        state.missionRetirements = MissionLedger.queueRetirement(state.missionRetirements, ship, plan.remove);
        const before = settingState(ship, { types: [], ids: Object.keys(expiry.audit?.modules || {}) });
        const audit = effectiveTransition(ship, before, S, w, { ...view, time: at }, { restorationSkipped: plan.skipped });
        restorationAlert(w, S, ship, at, r.id, expiry.audit, audit);
        Object.assign(last, { revertedAt: at, superseded: plan.kept.length,
          effectiveTransition: audit });
        S.record(w, "captain-restoration-skipped", { side: ship.side, shipId: ship.id, at, time: at,
          responseId: r.id, effectiveTransition: audit });
        trace(r.id, "restoration", "restored", "Response layer retired without changing effective orders.", {},
          { restoration: { status: "restored", keptNewerFields: plan.skipped } });
        continue;
      }
      actions.push({ id: r.id, description: `${r.description} (recovery after ${r.revert.afterSeconds} s without ${quiet === "damage" ? "own damage" : "received fire"}` +
        `${r.revert.shieldAtLeast !== undefined ? ` and shield ≥ ${r.revert.shieldAtLeast}` : ""}${restore ? ": restore pre-response settings" : ""})`,
        orders, revert: true, ...(restore ? { restorationSkipped: plan.skipped } : {}), trigger: { revert: { afterSeconds: r.revert.afterSeconds, firedAt: last.at, quiet,
          quietSeconds: round3(at - quietSince(r), 1),
          ...(Number.isFinite(lastBeamAt) ? { lastBeamAt: round3(lastBeamAt, 2) } : {}),
          ...(quiet === "damage" && Number.isFinite(lastDamageAt) ? { lastDamageAt: round3(lastDamageAt, 2) } : {}),
          ...(r.revert.shieldAtLeast !== undefined ? { shield: round3(revertShield(r)), shieldAtLeast: r.revert.shieldAtLeast,
            shieldBasis: r.revert.shieldBasis || "aggregate" } : {}),
          ...(restore ? { restore: "pre-response", restored: [...Object.entries(plan.owners.hull).map(([type, f]) => `hull ${type}.${Object.keys(f).join("+")}`),
            ...(Object.keys(plan.owners.modules).length ? [`${Object.keys(plan.owners.modules).length} modules`] : [])].join(", "),
            ...(plan.kept.length ? { kept: `${plan.kept.length} later-edited field(s) kept: ${plan.kept.slice(0, 6).join(", ")}${plan.kept.length > 6 ? ", …" : ""}` } : {}) } : {}) } } });
    }
    for (const r of sustainable) {
      if (actions.some(a => a.id === r.id)) continue;
      const startedAt = escapeLayer(ship, r.id).startedAt;
      actions.push({ id: r.id, description: `${r.description} (sustained escape)`, orders: clone(r.orders),
        sustain: { startedAt, elapsedSeconds: round3(at - startedAt, 1), limitSeconds: r.escape.sustainSeconds ?? escapeSustainSeconds,
          lastBeamAgeSeconds: round3(at - signatures.beams, 1) } });
    }
    // whileExtracting:'hold' — an own hull with unfinished work at its standing capture site defends in place
    // (shields raised and faced at the latest own received bearing) instead of departing and resetting coupling.
    const siteWork = extractionCost(ship);
    if (siteWork) for (const action of [...actions]) {
      const r = program.responses.find(x => x.id === action.id);
      if (action.revert || action.escapeReturn || r?.whileExtracting !== "hold" ||
          !(r.escape || r.evasion || action.coverState?.phase === "withdraw")) continue;
      const shield = !r.evasion && ship.inventory.some(m => m.hp > 0 && m.type === "shield");
      const orders = { ...clone(action.orders), ...(shield ? { systems: { ...clone(action.orders.systems || {}),
        shield: { ...Orders.defensiveShield({}, ship), ...(action.orders.systems?.shield || {}) } } } : {}) };
      delete orders.flight;
      action.orders = shield && program.authority.moduleMissions ? Orders.responseOrders({ orders, shieldFacing: "incoming" }, view) : orders;
      delete action.evasion; delete action.temporaryDuration; delete action.payloadReturn;
      action.heldSite = siteWork;
      action.description = `Held site at ${siteWork.bodyId} (whileExtracting:hold): ${shield ? "shields raised toward received fire" : "no shield write"}; ` +
        `departure would reset ${round3(siteWork.coupling, 1)}/${siteWork.requiredCoupling} s coupling.`;
      action.trigger = { ...(action.trigger || {}), heldSite: siteWork };
      const state = action.coverState;
      if (state) { Object.assign(state, { phase: "cover", appliedPhase: "cover", escapeRetryAt: at + escapeRetrySeconds });
        delete state.flight; delete state.withdrawBearing; }
      const firstHeld = trace(action.id, r.when, "suppressed", `held-site:${siteWork.bodyId} coupling ${round3(siteWork.coupling, 1)}s kept`);
      if (!Object.keys(action.orders).length) {
        actions.splice(actions.indexOf(action), 1);
        if (firstHeld) S.record(w, "captain-rule-suppressed", { side: ship.side, shipId: ship.id, at, time: at, status: "suppressed",
          activity: { source: `response:${r.when}`, id: r.id, officer: "core", reason: action.description,
            trigger: { heldSite: siteWork, recovery: "Keep whileExtracting:'hold' to preserve coupling; explicitly choose 'depart' only after reviewing its pre-seal objective cost." } } });
      }
    }
    if (flightLocked) for (let i = actions.length - 1; i >= 0; i--) {
      const action = actions[i], response = program.responses.find(r => r.id === action.id);
      if (!action.orders.flight && (action.revert || action.heldSite || !response?.escape && !response?.evasion)) continue;
      const condition = response?.when ?? "flight";
      const latch = (fired[action.id] ||= {});
      if (latch.lockSuppressedRevision !== (ship.flightRevision ?? 0)) {
        latch.lockSuppressedRevision = ship.flightRevision ?? 0;
        trace(action.id, condition, "suppressed", "captain-flight-locked", { flight: true });
        S.record(w, "captain-rule-suppressed", { side: ship.side, shipId: ship.id, at, time: at, status: "suppressed",
          activity: { source: `response:${condition}`, id: action.id, officer: "core", reason: "captain-flight-locked" } });
      }
      const { flight, ...systems } = action.orders;
      if (Object.keys(systems).length) {
        action.orders = systems;
        action.trigger = { ...action.trigger, flightSuppression: "captain-flight-locked" };
        delete action.evasion; delete action.temporaryDuration; delete action.payloadReturn;
        if (action.coverState?.phase === "withdraw") {
          action.coverState.phase = action.coverState.appliedPhase = "cover";
          delete action.coverState.flight; delete action.coverState.withdrawBearing;
        }
      } else actions.splice(i, 1);
    }
    resolveEscapeAndReturnActions({
      w, S, ship, at, captain, program, view, actions, fired,
      evasionDue, pendingReturn, returnCheck, trace,
      hpLoss, evadeState, heat, lastBeamAt,
    });
    composePreparedActions(ship, program, actions, safetyAction);
    let handledExceptions;
    if (exceptionEvents) {
      const handle = event => {
        if (exceptionEvents.delete(event)) (handledExceptions ||= []).push(event);
      };
      const selected = actions[0];
      // Prepared actions own their trigger, not unrelated exceptions in the same cohort.
      if (selected) for (const action of selected.components ? actions.filter(a => selected.components.includes(a.id)) : [selected]) {
        const response = program.responses.find(r => r.id === action.id);
        if (response && !action.revert) {
          handle(response.when);
          if (response.cover || response.coverageBelow !== undefined || response.steadyShield && action.threat?.id === "received-fire") handle("incoming-beams");
          if (response.payloadDefense || response.contactBand?.band === "warhead") handle("warhead-band-closing");
        }
        if (action.surfaceSafety) handle("navigation-danger");
      }
      const doctrine = captain.doctrineState;
      if (doctrine?.appliedAt === at) {
        if (doctrine.lastPatch?.flight) {
          exceptionEvents.delete("flight-failed");
          exceptionEvents.delete("navigation-danger");
        }
        if (doctrine.lastPatch?.systems?.shield || ship.inventory.some(m => m.type === "shield" && doctrine.lastPatch?.moduleMissions?.[m.id])) {
          exceptionEvents.delete("incoming-beams");
          exceptionEvents.delete("damage");
        }
      }
      if (!exceptionEvents.size) {
        exceptionEvents = undefined;
        delete ship.captainReview.exceptionEvents;
      }
    }
    if (exceptionEvents) ship.captainReview.exceptionEvents = [...exceptionEvents];
    enqueueShipReviewJob({
      w, runtime, context, ship, at, jobs, elided, captain, deterministicOnly, defaultCaptain,
      program, previous, previousResult, alertHash, reaction, inert, view, capability,
      safetyAction, delayed, hpLoss, triggers, officerDue: officerDue || !!exceptionEvents || retryException, officerEvents, actions, defaultEvents,
      exceptionEvents, retryException, handledExceptions,
    });
}
function resolveEscapeAndReturnActions({
  w, S, ship, at, captain, program, view, actions, fired,
  evasionDue, pendingReturn, returnCheck, trace,
  hpLoss, evadeState, heat, lastBeamAt,
}) {
  // Escape flights: the first alternative whose own-state public-body forecast stays clear; none means
  // systems only (or nothing), reported with each alternative's blocked reason.
  const clearFor = flight => {
    const span = (Number.isFinite(flight.duration) ? flight.duration : 0) + escapeCoastSeconds;
    return Safety.flightExposure(view,
      { mode: "admission", flight, own: ship, minHorizon: span }).path ?? Safety.standingPath(view, { own: ship, flight, horizon: span });
  };
  const standingPaths = new Map();
  clearFor.standing = span => {
    if (!standingPaths.has(span)) standingPaths.set(span, Safety.standingPath(view, { own: ship, horizon: span, forecastSurfaceSafety }));
    return standingPaths.get(span);
  };
  // Preview and execution share the candidate search and objective-budget admission.
  for (const action of actions.filter(a => !a.revert && a.orders.flight &&
    program.responses.find(r => r.id === a.id)?.payloadDefense)) {
    try {
      const r = program.responses.find(r => r.id === action.id);
      const active = withdrawalLayer(ship, action.id);
      const plan = Safety.payloadEvasionPlan({ ...view, standingOrders: program }, r, { heading: action.orders.flight.heading, own: ship,
        validate: flightValidator(w, S, ship, view),
        ...(active && Object.keys(Orders.returnLimits(r.payloadDefense.return)).length ?
          { pending: returnContext(ship, active) } : {}) });
      action.orders.flight = plan.burn;
      delete ship.captainReview.responses[action.id]?.budgetBlocked;
      action.trigger.evasion = { continuation: plan.continuation, forecast: plan.forecast, return: plan.return,
        objectiveCost: plan.objectiveCost, returnTiming: plan.returnTiming, ...(plan.admission ? { admission: plan.admission } : {}) };
    }
    catch (error) {
      if (!error.bindingReason && !String(error.code || "").startsWith("CAPTAIN_")) throw error;
      const rejected = rejectFlight(action, error);
      const attempted = { flight: action.orders.flight };
      delete action.orders.flight; delete action.evasion; delete action.temporaryDuration; delete action.payloadReturn;
      const reason = error.bindingReason || "burn-public-clearance-blocked";
      trace(action.id, "payload-threat", "blocked", reason, attempted,
        { rejectedWrites: [rejected], inputs: triggerInputs(view, action.trigger) });
      action.trigger = { ...action.trigger, skipped: [...(action.trigger?.skipped || []), reason],
        ...(error.code === "CAPTAIN_EVASION_BUDGET" ? { budget: { field: error.field, actual: error.actual, limit: error.limit } } : {}) };
      if (error.code === "CAPTAIN_EVASION_BUDGET") {
        const state = (ship.captainReview.responses ||= {})[action.id] ||= {};
        const marker = { field: error.field, limit: error.limit, contactId: action.threat?.id };
        if (!state.budgetBlocked || Object.keys(marker).some(k => marker[k] !== state.budgetBlocked[k]))
          S.record(w, "captain-attention", { side: ship.side, shipId: ship.id, at, time: at, status: "blocked",
            error: "CAPTAIN_EVASION_BUDGET", recovery: "Review the named evasion limit and objective clock; explicitly revise the delegation or retain current orders.",
            activity: { source: "response:payload-threat", id: action.id, officer: "core", reason,
              trigger: { field: error.field, actual: error.actual, limit: error.limit } } });
        state.budgetBlocked = marker;
        state.lastSkip = { at, responseId: action.id, reason, field: error.field, actual: error.actual, limit: error.limit };
      }
      if (!Object.keys(action.orders).length) actions.splice(actions.indexOf(action), 1);
    }
  }
  for (const action of actions.filter(a => !a.revert && a.orders.flight &&
      program.responses.find(r => r.id === a.id)?.protectedTerminal)) {
      const c = program.responses.find(r => r.id === action.id).protectedTerminal;
      try {
        const plan = Safety.evasionPlan(view, { own: ship, heading: action.orders.flight.heading,
          duration: c.evadeSeconds, power: c.power, beamOnly: true, validate: flightValidator(w, S, ship, view) });
        action.orders.flight = plan.burn;
        action.trigger = { ...action.trigger, evasion: { continuation: plan.continuation, forecast: plan.forecast } };
      } catch (error) {
        if (!error.bindingReason && !String(error.code || "").startsWith("CAPTAIN_")) throw error;
        delete action.orders.flight; delete action.evasion; delete action.temporaryDuration;
        const reason = error.bindingReason || "burn-public-clearance-blocked";
        action.trigger.skipped = [...(action.trigger.skipped || []), reason];
        trace(action.id, "terminal-protection", "skipped", reason, action.orders);
    }
  }
  for (const action of actions.filter(a => {
    const r = program.responses.find(r => r.id === a.id);
    return r?.laneClearance || r?.fireQuality?.lateral && a.orders.flight;
  })) {
    try { clearFor(action.orders.flight); }
    catch (error) {
      if (!error.bindingReason && !String(error.code || "").startsWith("CAPTAIN_")) throw error;
      actions.splice(actions.indexOf(action), 1);
      const last = (ship.captainReview.responses ||= {})[action.id] ||= {};
      if (last.outcome !== "lane-public-clearance-blocked") {
        last.triggeredAt = at;
        S.record(w, "captain-reflex-waiting", {
        side: ship.side, shipId: ship.id, responseId: action.id, at, time: at, status: "waiting",
        activity: { source: `response:${program.responses.find(r => r.id === action.id).when}`, id: action.id, officer: "core",
          reason: "lane-public-clearance-blocked", trigger: { recovery: "Retain flight; move the other hull or preview a body-clear firing lane." } } });
      }
      last.outcome = "lane-public-clearance-blocked";
      trace(action.id, program.responses.find(r => r.id === action.id).when, "blocked", "lane-public-clearance-blocked");
    }
  }
  const evasionActions = actions.filter(a => !a.heldSite && !a.trigger?.flightSuppression &&
    program.responses.find(r => r.id === a.id)?.evasion);
  for (const action of evasionActions) {
    const r = program.responses.find(r => r.id === action.id);
    const from = Orders.bearingInput(view).present ? "bearing:incoming" : "nearestContact";
    const forbidden = !program.authority.flightModes.includes("burn") || ship.inventory.some(m => m.hp > 0 && m.type === "capture") && !r.evasion.allowFlightChange;
    if (forbidden) {
      actions.splice(actions.indexOf(action), 1);
      const reason = `evasion-not-permitted:${flightPermissions(ship, { ...program, responses: [r] })[0]?.missing?.join("+") || "permission"}`;
      ((ship.captainReview.responses ||= {})[r.id] ||= {}).lastSkip = { at, responseId: r.id, reason };
      trace(r.id, r.when, "blocked", reason);
      S.record(w, "captain-escape-blocked", { side: ship.side, shipId: ship.id, responseId: r.id, at, time: at, status: "blocked",
        activity: { source: `response:${r.when}`, id: r.id, officer: "core",
          reason: "Lateral evasion lacks flight/site-departure permission; standing flight retained.",
          trigger: { recovery: "set_captain_orders with burn authority and params.allowFlightChange:true only if site departure is intended; otherwise use hold-site." } } });
      continue;
    }
    const oneWay = r.evasion.return === false, lateralOnly = r.evasion.direction !== "away";
    const resolved = Orders.resolveEscape({ alternatives: lateralOnly ? [Math.PI / 2, -Math.PI / 2].map(offset =>
      ({ from, offset, seconds: r.evasion.duration })) : Orders.openingAlternatives(r.evasion.duration) }, view,
      oneWay || !lateralOnly ? clearFor : () => {}, { lateralOnly, power: r.evasion.power, rankOnly: !oneWay,
        rankedHeadings: !oneWay && !lateralOnly });
    let plan;
    if (resolved.flight && oneWay) plan = { burn: resolved.flight, forecast: resolved.ranking, return: false };
    else if (resolved.flight) {
      try { plan = Safety.evasionPlan(view, { heading: resolved.flight.heading, duration: r.evasion.duration,
        power: r.evasion.power, own: ship, saved: S.continuingGuidance(ship, { includeWork: false }),
        headings: resolved.headings,
        authority: program.authority, budget: r.evasion.budget, validate: flight => {
          try { S.validateCommands(localWorld(w, S, ship, view), ship.side, commandFor(ship.id, { flight })); }
          catch (error) {
            if (error.code !== "INVALID_COMMAND") throw error;
            throw Object.assign(error, { code: "CAPTAIN_SURFACE_SAFETY", bindingReason: error.issues?.[0]?.code || "candidate-invalid" });
          }
        } }); }
      catch (error) {
        if (!["CAPTAIN_SURFACE_SAFETY", "CAPTAIN_EVASION_BUDGET"].includes(error.code)) throw error;
        resolved.flight = null;
        resolved.blocked.push(...(error.blocked || [error.bindingReason]).map(reason => ({ reason })));
        if (error.code === "CAPTAIN_EVASION_BUDGET") resolved.blocked.push({
          reason: error.bindingReason, field: error.field, actual: error.actual, limit: error.limit });
      }
    }
    if (resolved.flight && !actions.some(a => a !== action && (a.evasion || a.oneWayEvasion))) {
      action.orders.flight = plan.burn;
      if (oneWay) action.oneWayEvasion = true;
      else action.evasion = true;
      action.trigger = { ...action.trigger, evasion: { power: r.evasion.power, duration: r.evasion.duration,
        cooldown: r.evasion.cooldown, maxCount: r.evasion.maxCount, direction: from,
        ...(r.evasion.direction ? { maneuverDirection: r.evasion.direction } : {}), inputs: resolved.inputs,
        continuation: plan.continuation, previewFlight: plan.maneuver, forecast: plan.forecast,
        return: plan.return, returnAttempts: plan.returnAttempts,
        ...(plan.admission ? { admission: plan.admission, objectiveCost: plan.objectiveCost } : {}) } };
    } else {
      actions.splice(actions.indexOf(action), 1);
      if (resolved.flight) {
        trace(r.id, r.when, "suppressed", "another-evasion-has-flight-priority");
        continue;
      }
      const last = (ship.captainReview.responses ||= {})[r.id] ||= { hpLoss };
      const signature = hash(resolved.blocked);
      const changed = last.blockedSignature !== signature;
      Object.assign(last, { blockedAt: at, blockedSignature: signature,
        lastSkip: { at, responseId: r.id, reason: resolved.inputs?.incomingBearing?.present === false ?
          "no-fresh-direction-or-clear-flight" : "no-body-clear-burn" } });
      trace(r.id, r.when, "blocked", `evasion-blocked:${branchText(resolved.blocked)}`);
      if (changed) S.record(w, "captain-escape-blocked", { side: ship.side, shipId: ship.id, responseId: r.id, at, time: at, status: "blocked",
        activity: { source: `response:${r.when}`, id: r.id, officer: "core",
          reason: "Lateral evasion unavailable: no fresh direction, no clear route, or a named return/budget limit; standing flight retained. Inspect the structured reason.",
          trigger: { blocked: resolved.blocked, recovery: "Inspect own received beams/contacts and officers defence; provide a safe flight order or wait for fresh delivered geometry." } } });
    }
  }
  if (evasionDue) {
    const state = evadeState, lower = belowResponse(ship, state);
    const flight = resumeOrder(lower.flight);
    // The saved flight may no longer suit the hull's hardware (e.g. its drives burned out during the burn).
    const validate = flightValidator(w, S, ship, view);
    const rejoin = returnPlan(w, S, ship, view, { ...state, ...lower });
    if (rejoin.chosen) {
      const variant = rejoin.chosen.variant;
      const terminal = program.responses.find(r => r.id === state.ownerId && r.protectedTerminal);
      const protection = terminal && Reflexes.plan(terminal, { ...view, standingOrders: program }, ship.captainReview, ship, null);
      const renewCue = protection?.orders && protection.cue ? { duration: protection.duration, threat: protection.threat } : undefined;
      actions.unshift({ id: state.ownerId, description: variant === "restore" ? "Lateral burn complete; resume prior flight and clocks." :
        variant === "restart-guidance" ? "Lateral burn complete; return to the saved objective with fresh remaining guidance clocks." :
          "Lateral burn complete; orbit the objective, then return to the saved task with fresh guidance clocks.",
        orders: { ...protection?.orders, flight: rejoin.chosen.flight }, evasionRestore: true, revert: true,
        ...(renewCue ? { renewCue } : {}),
        ...(variant !== "restore" ? { returnFresh: true, returnBasis: lower.owner ?? null } : {}),
        trigger: { return: rejoin.forecast, attempts: rejoin.attempts } });
    } else {
      const error = rejoin.attempts[0];
      const hold = Safety.recovery(view, { own: ship, preferred: [unheld(flight), state.continuation], validate,
        reason: `Resume blocked: ${error.reason}.` });
      if (error.issue) hold.state.issues = [clone(error.issue)];
      hold.state.returnAttempts = rejoin.attempts;
      hold.state.return = rejoin.forecast;
      actions.unshift({ id: state.ownerId, description: "Evasion complete; resume blocked, enter explicit recovery hold.",
        orders: { flight: hold.flight }, evasionRestore: true, revert: true, flightRecovery: hold.state,
        trigger: { return: rejoin.forecast, attempts: rejoin.attempts,
          recovery: rejoin.forecast.recovery, reason: hold.state.reason, forecast: hold.state.forecast } });
    }
  }
  // heat-guard: the same flight at rated power, keeping its clocks; validated exactly as applied.
  for (const action of [...actions]) {
    const r = program.responses.find(x => x.id === action.id);
    if (!r?.heatGuard || action.coverState) continue;
    const rated = ship.flight && withoutEmergency(ship.flight), { startedAt, ...flight } = rated || {};
    const restore = rated && { flight: rated, ...(ship.flightProgress ? { progress: clone(ship.flightProgress) } : {}) };
    const modes = rated ? [flight.mode, ...(flight.mode === "sequence" ? flight.legs.map(leg => leg.mode) : [])] : [];
    const attempt = (orders, restoreFlight) => {
      const missing = modes.filter(m => !program.authority.flightModes.includes(m));
      if (restoreFlight && missing.length) throw Object.assign(new Error("authority"), { code: "CAPTAIN_AUTHORITY", bindingReason: `flight-authority:${missing[0]}` });
      if (!restoreFlight && !program.authority.flightModes.includes("coast"))
        throw Object.assign(new Error("authority"), { code: "CAPTAIN_AUTHORITY", bindingReason: "flight-authority:coast" });
      checkFlightExposure(w, S, ship, restoreFlight ? "continuation" : "admission", restoreFlight || orders, view);
    };
    const tried = [];
    let chosen = null;
    for (const [orders, restoreFlight, label] of [...(rated ? [[{ flight }, restore, "rated"]] : []),
      ...(r.heatGuard.fallback === "coast" ? [[{ flight: { mode: "coast" } }, null, "coast"]] : [])]) {
      try { attempt(orders, restoreFlight); chosen = { orders, restoreFlight, label }; break; }
      catch (error) {
        if (!error.bindingReason && !String(error.code || "").startsWith("CAPTAIN_")) throw error;
        tried.push(`${label}:${error.bindingReason || error.code}`);
      }
    }
    action.trigger = { ...action.trigger, heatGuard: { action: chosen?.label ?? null, ...(tried.length ? { tried } : {}) } };
    if (chosen) {
      action.orders = chosen.orders;
      if (chosen.restoreFlight) action.ratedReissue = true;
      action.description = chosen.label === "rated" ? `Drive heat ${round3(heat.peak, 2)} ≥ ${r.heatAbove}: same flight at rated power (emergencyPower off), clocks kept.` :
        `Drive heat ${round3(heat.peak, 2)} ≥ ${r.heatAbove}: rated re-issue invalid (${tried.join(", ")}); coast per fallback.`;
      continue;
    }
    actions.splice(actions.indexOf(action), 1);
    const last = (ship.captainReview.responses ||= {})[r.id] ||= {};
    last.heatHot = true;
    last.lastSkip = { at, responseId: r.id, reason: tried.join(", ") || "no-flight" };
    S.record(w, "captain-heat-guard-blocked", { side: ship.side, shipId: ship.id, responseId: r.id, at, time: at, status: "blocked",
      activity: { source: "response:drive-heat", id: r.id, officer: "core",
        reason: `Drive heat ${round3(heat.peak, 2)} ≥ ${r.heatAbove} on an emergency flight, but the guard could not act (${tried.join(", ") || "no current flight"}); emergency flight retained.`,
        trigger: { ...action.trigger, couldNot: tried.join(", ") || "no-flight",
          recovery: "Re-issue the flight without emergencyPower (or coast) through validate_draft and seal_draft, or set heat-guard fallback:'coast'." } } });
  }
  const saved = pendingReturn;
  if (returnCheck && saved) {
    const response = program.responses.find(r => r.id === saved.ownerId), spec = saved.spec;
    if (response?.payloadDefense && Reflexes.payloadThreats(view, response.payloadDefense).length) saved.lastThreatAt = at;
    const away = at - saved.startedAt, quiet = at - Math.max(saved.startedAt, lastBeamAt,
      response?.payloadDefense ? saved.lastThreatAt ?? -Infinity : -Infinity);
    const shield = spec.shieldAtLeast === undefined ? null : shieldReserve(w, S, ship, spec.shieldBasis, at)?.fraction ?? null;
    const burnComplete = !response?.payloadDefense || at >= (saved.burnEndsAt ?? saved.startedAt + response.payloadDefense.evadeSeconds) - 1e-8;
    const forcedAt = saved.expiry.at;
    const reason = at >= forcedAt - 1e-8 ?
      (forcedAt < saved.startedAt + spec.maxAwaySeconds - 1e-8 ? "objective-budget" : "timeout") : burnComplete && quiet >= spec.quietSeconds - 1e-8 &&
      (spec.shieldAtLeast === undefined || shield !== null && shield >= spec.shieldAtLeast - 1e-9) ? "quiet" : null;
    if (!reason) {
      saved.checkAt = at + 1;
      trace(saved.ownerId, "return", "skipped", !burnComplete ? "departure-burn-active" :
        quiet < spec.quietSeconds ? "return-waiting-quiet" : "return-waiting-shield");
    }
    else {
      const lower = belowResponse(ship, saved), flight = resumeOrder(lower.flight);
      const trigger = { return: { reason, awaySeconds: round3(away, 1), quietSeconds: round3(Math.max(0, quiet), 1),
        timing: { burnEndsAt: saved.burnEndsAt ?? null, forceReturnAt: forcedAt, objectiveReturnBy: spec.returnBy ?? null },
        ...(shield !== null ? { shield: round3(shield), shieldAtLeast: spec.shieldAtLeast, shieldBasis: spec.shieldBasis || "aggregate" } : {}) } };
      const plan = returnPlan(w, S, ship, view, { ...saved, ...lower });
      if (plan.chosen) {
        for (const a of actions.filter(a => a.id === saved.ownerId)) actions.splice(actions.indexOf(a), 1);
        const variant = plan.chosen.variant;
        trigger.return.variant = variant;
        trigger.return.forecast = plan.forecast;
        const currentRegain = plan.forecast.objectiveBodyId ? plan.forecast.regainedAt : at;
        if (spec.returnBy !== undefined && (!Number.isFinite(currentRegain) || currentRegain > spec.returnBy))
          trigger.return.deadlineRisk = { deadlineAt: spec.returnBy, forecastRegainAt: currentRegain,
            recovery: "The current safe return cannot establish the delegated deadline; inspect flight and objective clocks. Return is still attempted, never withheld to hide the overrun." };
        if (trigger.return.deadlineRisk)
          S.record(w, "captain-attention", { side: ship.side, shipId: ship.id, at, time: at, status: "at-risk",
            error: "CAPTAIN_RETURN_DEADLINE", activity: { source: "response:return", id: saved.ownerId, officer: "core",
              reason: "The current return forecast cannot establish the delegated objective deadline.",
              trigger: clone(trigger.return.deadlineRisk) } });
        if (plan.attempts.length > 1) trigger.return.failedBranches = plan.attempts.filter(a => a.status === "blocked");
        actions.unshift({ id: saved.ownerId, description: `Withdrawal return (${reason === "timeout" ?
          `${spec.maxAwaySeconds}s away` : reason === "objective-budget" ? "objective budget/deadline" : "quiet"}): ${variant === "restore" ? "resume the saved flight/task with its clocks" :
          variant === "restart-guidance" ? "re-fly the saved objective flight with fresh guidance (site excavation kept)" :
          "orbit the objective body, then resume the saved objective flight"}.`,
        orders: { flight: plan.chosen.flight }, escapeReturn: true, revert: true, trigger,
        ...(variant !== "restore" ? { returnFresh: true, returnBasis: lower.owner ?? null } : {}) });
        delete saved.report;
      } else {
        const why = plan.attempts[0]?.reason || "return-forecast-unavailable";
        trace(saved.ownerId, "return", "skipped",
          `return-blocked:${plan.attempts.map(a => `${a.variant}=${a.cause || a.reason}`).join(",")}`);
        saved.checkAt = at + escapeRetrySeconds;
        const suggestion = { tool: "draft_edit", shipId: ship.id, patch: { flight: clone(flight) },
          then: ["preview_draft", "validate_draft", "seal_draft"], status: "suggested-not-submitted" };
        saved.report = { at, attempts: clone(plan.attempts), ...(plan.geometry ? { geometry: plan.geometry } : {}), suggestion };
        const key = plan.attempts.map(a => `${a.variant}:${a.cause || a.reason}`).join("|");
        if (saved.blocked !== key) {
          saved.blocked = key;
          S.record(w, "captain-return-blocked", { side: ship.side, shipId: ship.id, responseId: saved.ownerId, at, time: at, status: "blocked",
            activity: { source: "response:return", id: saved.ownerId, officer: "core",
              reason: `Return to the saved flight is blocked (${why}); ${plan.attempts.length} return forecast(s) failed (${
                plan.attempts.map(a => `${a.variant}: ${a.cause || a.reason}`).join("; ")})${plan.geometry ? `; capture geometry altitude ${
                plan.geometry.altitudeKm} km (≤${plan.geometry.limits.altitudeKm}), speed residual ${plan.geometry.speedResidualKmS} km/s (≤${
                plan.geometry.limits.speedResidualKmS})` : ""}. ${at >= forcedAt - 1e-8 ?
                  "Withdrawal limit reached; temporary flight retires." : `Withdrawal flight retained until its limit; retry every ${escapeRetrySeconds}s.`}`,
              trigger: { ...trigger, couldNot: why, attempts: clone(plan.attempts), ...(plan.geometry ? { geometry: plan.geometry } : {}),
                suggestion, recovery: "The captain will not submit this. Add snapshotId to the suggested draft_edit, preview_draft it, then validate_draft and seal_draft. Any sealed flight cancels the automatic return." } } });
        }
      }
    }
  }
  for (const action of [...actions]) {
    const r = program.responses.find(x => x.id === action.id), state = action.coverState;
    // A return restores the saved objective flight; it must never be re-resolved into another departure.
    if (action.escapeReturn || action.heldSite) continue;
    if (state ? state.phase !== "withdraw" || !action.orders.flight : !r?.escape) continue;
    const resolved = Orders.resolveEscape({ alternatives: escapeAlternatives(r) }, view, clearFor,
      state ? { bearing: state.withdrawBearing } : {});
    const escape = { chosen: resolved.index, ...(resolved.flight ? { mode: resolved.flight.mode,
      ...(Number.isFinite(resolved.flight.heading) ? { heading: round3(resolved.flight.heading) } : {}),
      ...(resolved.flight.bodyId ? { bodyId: resolved.flight.bodyId } : {}) } : {}),
      ...(resolved.blocked.length ? { blocked: resolved.blocked } : {}),
      ...(resolved.ranking ? { ranking: resolved.ranking } : {}),
      inputs: resolved.inputs, considered: resolved.considered.slice(0, 8),
      timing: resolved.timing,
      ...(resolved.derived ? { derived: true } : {}), ...(resolved.allPoor ? { allPoor: true } : {}),
      ...(action.sustain ? { sustain: action.sustain } : {}) };
    action.trigger = { ...(action.trigger || {}), escape };
    if (resolved.flight) { action.orders.flight = resolved.flight; continue; }
    delete action.orders.flight;
    if (state) Object.assign(state, { phase: "cover", appliedPhase: "cover", escapeRetryAt: at + escapeRetrySeconds });
    if (state) { delete state.flight; delete state.withdrawBearing; }
    trace(r.id, r.when, "blocked", `escape-blocked:${branchText(resolved.blocked)}`);
    if (Object.keys(action.orders).length) {
      action.description = `${action.description}; escape blocked (${branchText(resolved.blocked)}), systems only`;
      continue;
    }
    actions.splice(actions.indexOf(action), 1);
    (ship.captainReview.responses ||= {})[r.id] = { ...(fired[r.id] || { hpLoss }), blockedAt: at };
    S.record(w, "captain-escape-blocked", { side: ship.side, shipId: ship.id, responseId: r.id, at, time: at, status: "blocked",
      blocked: clone(resolved.blocked), activity: { source: `response:${r.when}`, id: r.id, officer: "core",
        trigger: { escape }, reason: "No escape alternative is executable and body-clear now." } });
  }
  for (const action of [...actions]) {
    const response = program.responses.find(r => r.id === action.id);
    if (!response || action.revert || action.escapeReturn || !action.orders.flight ||
        Orders.departurePermission(program, response, ship).allowed) continue;
    rejectFlight(action, { code: "CAPTAIN_AUTHORITY", bindingReason: "site-departure-not-authorised" });
    delete action.orders.flight; delete action.evasion; delete action.temporaryDuration; delete action.payloadReturn;
    if (action.coverState) {
      Object.assign(action.coverState, { phase: "cover", appliedPhase: "cover", escapeRetryAt: at + escapeRetrySeconds });
      delete action.coverState.flight; delete action.coverState.withdrawBearing;
    }
    action.description += "; site departure not authorised, standing flight retained";
    trace(action.id, response.when, "blocked", "site-departure-not-authorised", action.orders);
    if (!Object.keys(action.orders).length) actions.splice(actions.indexOf(action), 1);
  }
  for (const action of [...actions]) {
    const response = program.responses.find(r => r.id === action.id), spec = returnSpecOf(response);
    if (action.revert || action.escapeReturn || !action.orders.flight || response?.payloadDefense ||
        !spec || !Object.keys(Orders.returnLimits(spec)).length) continue;
    try {
      if (action.orders.flight.mode !== "burn")
        throw Object.assign(new Error("The withdrawal has no bounded burn endpoint."), { code: "CAPTAIN_EVASION_BUDGET",
          bindingReason: "return-budget:withdrawal-endpoint-unavailable", field: "return", actual: null, limit: Orders.returnLimits(spec) });
      const pending = withdrawalLayer(ship, action.id);
      const plan = Safety.withdrawalPlan({ ...view, standingOrders: program }, action.orders.flight, spec,
        { own: ship, validate: flightValidator(w, S, ship, view),
          ...(pending ? { pending: returnContext(ship, pending) } : {}) });
      action.orders.flight = plan.burn;
      action.trigger = { ...action.trigger, returnBudget: { timing: plan.returnTiming,
        objectiveCost: plan.objectiveCost, admission: plan.admission } };
      delete ship.captainReview.responses?.[action.id]?.returnBudgetBlocked;
    } catch (error) {
      if (!String(error.code || "").startsWith("CAPTAIN_")) throw error;
      const rejected = rejectFlight(action, error);
      const attempted = { flight: action.orders.flight };
      delete action.orders.flight;
      if (action.coverState) {
        Object.assign(action.coverState, { phase: "cover", appliedPhase: "cover", escapeRetryAt: at + escapeRetrySeconds });
        delete action.coverState.flight; delete action.coverState.withdrawBearing;
      }
      const last = ((ship.captainReview.responses ||= {})[action.id] ||= {});
      const blocked = { field: error.field ?? "return", actual: error.actual ?? null, limit: error.limit ?? null };
      const reason = error.bindingReason || error.code;
      last.lastSkip = { at, responseId: action.id, reason, ...blocked };
      trace(action.id, response.when, "blocked", reason, attempted,
        { rejectedWrites: [rejected], inputs: triggerInputs(view, action.trigger) });
      if (!isDeepStrictEqual(last.returnBudgetBlocked, blocked))
        S.record(w, "captain-attention", { side: ship.side, shipId: ship.id, at, time: at, status: "blocked",
          error: "CAPTAIN_EVASION_BUDGET",
          activity: { source: `response:${response.when}`, id: action.id, officer: "core", reason,
            trigger: { ...blocked, recovery: "Retain objective orders; review the named return limit, preview a shorter withdrawal or different course, then validate and seal. No selected forecast is not proof of physical impossibility." } } });
      last.returnBudgetBlocked = blocked;
      if (!Object.keys(action.orders).length) actions.splice(actions.indexOf(action), 1);
    }
  }
}
function composePreparedActions(ship, program, actions, safetyAction) {
  if (safetyAction) {
    actions.unshift({ ...safetyAction, surfaceSafety: true });
  }
  // Composed deterministic programs act on disjoint fields in the same review, so ongoing fire
  // cannot starve a ranging cue behind the protective response. Same-resource triggers retain priority.
  if ((Array.isArray(program.preset) || ["armed-escort", "extractor-evac", "withdraw-on-fire"].includes(program.preset)) && !safetyAction) {
    const selected = [], written = new Set(), orders = {};
    const fieldsOf = action => [...(action.orders.flight ? ["flight"] : []),
      ...Object.keys(action.orders.systems || {}).map(type => `systems.${type}`),
      ...Object.keys(action.orders.moduleMissions || {}).map(id => `systems.${ship.inventory.find(m => m.id === id)?.type || id}`),
      ...Object.keys(action.orders).filter(key => !["flight", "systems", "moduleMissions"].includes(key)).map(key => `commands.${key}`)];
    for (const action of actions) {
      // Partial responses (payload-defense) yield already-written fields and keep the rest.
      if (action.partial && fieldsOf(action).some(field => written.has(field))) {
        const orders = clone(action.orders);
        if (written.has("flight")) { delete orders.flight; delete action.evasion; delete action.temporaryDuration; }
        for (const type of Object.keys(orders.systems || {})) if (written.has(`systems.${type}`)) delete orders.systems[type];
        for (const id of Object.keys(orders.moduleMissions || {}))
          if (written.has(`systems.${ship.inventory.find(m => m.id === id)?.type || id}`)) delete orders.moduleMissions[id];
        for (const key of ["systems", "moduleMissions"]) if (orders[key] && !Object.keys(orders[key]).length) delete orders[key];
        if (!Object.keys(orders).length) continue;
        action.orders = orders;
        action.trigger = { ...action.trigger, yielded: true };
      }
      const fields = fieldsOf(action);
      if (fields.some(field => written.has(field))) continue;
      fields.forEach(field => written.add(field));
      selected.push(action);
      Object.assign(orders, action.orders, { systems: { ...orders.systems, ...action.orders.systems },
        moduleMissions: { ...orders.moduleMissions, ...action.orders.moduleMissions } });
    }
    if (selected.length > 1) {
      if (!Object.keys(orders.systems).length) delete orders.systems;
      if (!Object.keys(orders.moduleMissions).length) delete orders.moduleMissions;
      actions.unshift({ id: "composed-presets", description: "Simultaneous disjoint deterministic responses.",
        orders, components: selected.map(a => a.id) });
    }
  }
}
function sameWatchAbsentRoute(entry, strategy, available) {
  const prior = entry?.routing;
  return entry?.status === "decided" && prior?.reason === "watch-absent" &&
    entry.strategy?.id === strategy?.id && entry.strategy?.version === strategy?.version &&
    prior.available?.choice === available?.choice && prior.available?.conversation === available?.conversation;
}
function enqueueShipReviewJob({
  w, runtime, context, ship, at, jobs, elided, captain, deterministicOnly, defaultCaptain,
  program, previous, previousResult, alertHash, reaction, inert, view, capability,
  safetyAction, delayed, hpLoss, triggers, officerDue, officerEvents, actions, defaultEvents, exceptionEvents, retryException, handledExceptions,
}) {
  if ((delayed || !officerDue) && !actions.length) return;
  // Builtin reflexes leave the inbox for the next officer pass. A callback offered
  // prepared actions still receives that inbox, without moving the routine cadence.
  const officerPass = officerDue && !actions.length, previousTriggerAck = triggers.ack;
  const exceptionWake = !defaultCaptain && officerPass && (exceptionEvents || retryException);
  const acknowledge = () => {
    if (exceptionWake) delete ship.captainReview.exceptionEvents;
    if (program.watch) {
      ship.captainReview.pendingEvents = [];
      if (officerPass) ship.captainReview.nextOfficerAt = at + Orders.watchDecisionSeconds(program);
    }
    triggers.ack = { met: [...triggers.met], counts: { ...triggers.counts } };
  };
  if (officerPass && inert) {
    acknowledge();
    ship.captainReview.wakeState = clone(previous?.wakeState || {});
    elided.push({ ship, reaction, entry: { turn: runtime.turn, key: `${at}:${ship.id}`, time: at, shipId: ship.id,
      ...(capability ? { capabilityRecovery: clone(capability) } : {}),
      urgent: reaction.urgent,
      triggers: reaction.alerts.map(a => ({ id: a.id, event: a.event, active: a.active })),
      strategy: { id: runtime.strategy.id, version: runtime.strategy.version },
      decision: { kind: "continue" }, status: "decided" } });
    return;
  }
  const wakeStateBefore = clone(previous?.wakeState || {});
  const wakeState = ship.captainReview.wakeState = clone(wakeStateBefore);
  const reflexFirst = deterministicOnly || !!safetyAction || delayed || !!handledExceptions ||
    (runtime.strategy === algorithms || (runtime.coreReflexes ?? runtime.strategy.coreReflexes === true)) && (actions.length > 0 || !officerDue);
  const watchAbsent = !reflexFirst && runtime.offlineCapabilities && !exceptionWake && !runtime.watchInstalled(program);
  const quiet = !actions.length && !reaction.urgent && !reaction.alerts.length && !capability && !handledExceptions;
  const localOnly = runtime.recordProvider && (reflexFirst || watchAbsent || runtime.strategy === algorithms);
  const quietBuiltin = (runtime.replay ? runtime.builtinReplay : runtime.record) && runtime.strategy === algorithms && !program.watch;
  // Builtins run against this paused cohort, with no pending result or tool callback to retain a packet.
  const local = !runtime.replay && !previousResult && !context.deferApply && localOnly;
  if (!previousResult && !context.deferApply && quiet && (quietBuiltin ||
      local && watchAbsent && sameWatchAbsentRoute(captain.lastDecision, runtime.strategy, runtime.offlineCapabilities) &&
      captain.lastDecision.commandRevision === (captain.commandRevision || 0))) {
    if (reflexFirst ? officerPass : true) acknowledge();
    elided.push({ ship, reaction, clearAttention: true, entry: { turn: runtime.turn, key: `${at}:${ship.id}`, time: at, shipId: ship.id,
      urgent: false, triggers: [], strategy: { id: runtime.strategy.id, version: runtime.strategy.version },
      decision: { kind: "continue" }, status: "decided",
      ...(watchAbsent ? { routing: captain.lastDecision.routing } : {}) } });
    return;
  }
  const own = local && actions.length ? { ...view.own, systems: { ...view.own.systems },
    ...(view.own.inventory === ship.inventory ? { inventory: ship.inventory.map(m => ({ ...m })) } : {}) } : view.own;
  const patternGrants = !reflexFirst && !watchAbsent && w.patterns && PatternLinks.offered(w, ship);
  const packetData = { version: 1, ...view, own: patternGrants ? { ...own, patternGrants } : own,
    standingOrders: local ? program : clone(program),
    events: program.watch ? officerEvents : [...new Set(officerEvents)], hpLoss, actions,
    damage: Orders.damageReport(ship),
    alerts: clone(reaction.alerts), urgent: reaction.urgent };
  if (handledExceptions) packetData.handledExceptions = handledExceptions;
  if (defaultCaptain) packetData.fleetDirective.program = local ? program : clone(program);
  const recordedRules = runtime.replay ? previousResult?.rules : null;
  const wakeWindowSeconds = recordedRules?.wakeWindowSeconds ?? runtime.wakeWindowSeconds;
  const limits = recordedRules?.wakeBudget ?? runtime.wakeLimits;
  const sideTurn = w.planningSchedule?.[ship.side]?.sideTurn ?? runtime.turn;
  // Older provider receipts hashed the packet without the turn budget.
  const md1Limit = previousResult ? previousResult.rules?.md1Budget?.limit : runtime.md1TurnLimit;
  if (program.watch || exceptionWake) packetData.captainTask = {
    compile: !defaultCaptain && captain.compilation?.status === "pending",
    ...(defaultCaptain ? { defaultWake: defaultEvents.map(event => ({ id: event, description: `Material own-receiver event: ${event}` })) } : {}),
    ...(exceptionWake ? { exceptionWake: exceptionEvents ? Array.from(exceptionEvents, id => ({ id })) : [] } : {}),
    availableAt: (captain.lastWakeAt ?? -wakeWindowSeconds) + wakeWindowSeconds,
    wakeWindowSeconds,
    wakeBudget: wakeBudget(ship, at, wakeWindowSeconds, limits),
    ...(md1Limit !== undefined ? { md1Budget: md1Budget(ship, sideTurn, program, md1Limit) } : {}),
    ...(captain.coalescedWake ? { coalescedWake: clone(captain.coalescedWake) } : {}),
    ...(captain.pending ? { pendingApplyAt: captain.pending.applyAt } : {}) };
  if (program.watch?.wakeWhen && officerPass) packetData.wakeConditions = Orders.evaluate(program, packetData, wakeState);
  const packet = local ? packetData : immutable(clone(packetData));
  const job = { ship, packet, reaction, local, previousResult, previousReviewTime: previous?.time,
    capability,
    reflexFirst, watchAbsent, officerPass, acknowledge, wakeStateBefore, previousOfficerAt: previous?.nextOfficerAt, previousTriggerAck, alertHash,
    ...(!local ? { requestHash: hash(packet),
      revisions: { command: captain.commandRevision || 0, hardware: hash(ship.inventory.map(m => [m.id, m.hp])),
        flight: ship.flightRevision || 0, authority: ship.authorityRevision || 0,
        topology: ship.groupTopologyRevision || 0, captain: captain.revision,
        amendments: captain.amendments?.length || 0 } } : {}) };
  jobs.push(job);
}
async function dispatchOfficerBatch(w, S, runtime, frame, context, state) {
  const { at, work, workResources, jobs, elided, due, mutualAid, patternDispatch, doctrineChanges, missionRetirements } = state;
  const savedFor = job => job.previousResult;
  const needsDispatch = job => !savedFor(job) && !job.reflexFirst && !job.watchAbsent && !job.local;
  const priority = job => (job.packet.urgent ? 2e9 : 0) + (job.packet.alerts?.length ? 1e9 : 0) + (job.packet.hpLoss || 0);
  const demands = new Map(), drains = new Set(), produced = new Map();
  let batch;
  if (work) {
    const pending = jobs.filter(needsDispatch);
    let remoteDemands;
    if (typeof runtime.strategy.workDemands === "function" && pending.length) {
      const requests = pending.map(job => ({ receiverId: job.ship.id, side: job.ship.side,
        requestHash: job.requestHash, packet: job.packet }));
      remoteDemands = await runtime.strategy.workDemands(immutable({
        boundaryId: runtime.boundaryId ?? null, turn: runtime.turn, time: at, jobs: requests,
      }));
      if (!Array.isArray(remoteDemands) || remoteDemands.length !== requests.length ||
          remoteDemands.some((value, i) => !object(value) ||
            Object.keys(value).sort().join(",") !== "demand,receiverId,requestHash,side" ||
            value.receiverId !== requests[i].receiverId || value.side !== requests[i].side ||
            value.requestHash !== requests[i].requestHash))
        throw fail("CAPTAIN_CONFIGURATION", "Officer demand replies must preserve the exact frozen receiver batch.");
    }
    const receivers = [];
    for (const [index, job] of pending.entries()) {
      const demand = remoteDemands ? remoteDemands[index].demand : runtime.strategy.workDemand(job.packet);
      if (!object(demand) || Object.keys(demand).length !== workResources.length ||
          workResources.some(key => typeof demand[key] !== "boolean"))
        throw fail("CAPTAIN_CONFIGURATION", "A budget-aware strategy must declare its receiver-local model work without invoking a provider.");
      if (!workResources.some(key => demand[key])) continue;
      const limits = Object.fromEntries(workResources.map(key => [key, demand[key] ? work.perDecision[key] : 0]));
      demands.set(job.ship.id, limits);
      receivers.push({ receiverId: job.ship.id, side: job.ship.side, urgent: !!job.packet.urgent,
        pendingSince: Math.min(at, ...(job.packet.alerts || []).map(a => a.detectedAt ?? at)), limits });
    }
    if (receivers.length) batch = await work.budget.admitBatch(receivers, { time: at });
  }
  function entryFor(job, decision, extra = {}) {
    const { status, error, ...metadata } = extra;
    const budget = job.packet.captainTask?.md1Budget;
    return { turn: runtime.turn, key: `${at}:${job.ship.id}`, time: at, shipId: job.ship.id,
      ...(job.capability ? { capabilityRecovery: clone(job.capability) } : {}),
      ...(!job.local ? { requestHash: job.requestHash } : {}), urgent: !!job.packet.urgent,
      ...(job.packet.captainTask ? { rules: { ...thinkingRules, wakeWindowSeconds: job.packet.captainTask.wakeWindowSeconds,
        wakeBudget: Object.fromEntries(["routine", "urgent"].map(k => [k, job.packet.captainTask.wakeBudget[k].limit])),
        ...(budget ? { md1Budget: { limit: budget.limit, reserve: budget.reserve } } : {}) } } : {}),
      triggers: (job.packet.alerts || []).map(a => ({ id: a.id, event: a.event, active: a.active })),
      strategy: { id: runtime.strategy.id, version: runtime.strategy.version }, decision, ...metadata,
      status: status || (decision.kind === "escalate" ? "unresolved" : "decided"), ...(error ? { error } : {}) };
  }
  function receiverWorkDiagnostic(job, source = {}) {
    if (!object(source)) source = {};
    const diagnostic = { receiverId: job.ship.id, windowId: work.budget.window.id,
      recovery: "Retain standing orders; pending events remain queued for an eligible review or funded execution window." };
    if ([...workResources, "officerResidenceMs"].includes(source.dimension)) diagnostic.dimension = source.dimension;
    if (Number.isSafeInteger(source.requested) && source.requested >= 0 &&
        source.requested === demands.get(job.ship.id)?.[diagnostic.dimension]) diagnostic.requested = source.requested;
    if (typeof source.draining === "boolean") diagnostic.draining = source.draining;
    if (Number.isFinite(source.overrunMs) && source.overrunMs >= 0) diagnostic.overrunMs = source.overrunMs;
    return diagnostic;
  }
  function workFailure(job, error, detail) {
    return { ...job, entry: entryFor(job, { kind: "continue" }, {
      status: "fallback", work: { window: clone(work.budget.window), limits: clone(demands.get(job.ship.id)), admitted: !!batch?.leases.has(job.ship.id) },
      error: { code: error.code, work: receiverWorkDiagnostic(job, detail || error.diagnostic) },
    }) };
  }
  const dispatchStarted = performance.now();
  for (const result of elided) result.reaction.consume();
  const decide = async (job, lease) => {
    const saved = savedFor(job);
    if (saved) {
      if (saved.requestHash !== job.requestHash) throw fail("CAPTAIN_REPLAY", "Recorded captain input does not match the reconstructed private observation.");
      runtime.consumed.add(saved);
      authorize(saved.decision, job.packet);
      job.reaction.consume();
      const { inboxAcknowledged, ...entry } = saved;
      // Builtins and older developer recordings lack an external delivery receipt.
      if (inboxAcknowledged ?? (!(saved.status === "fallback" && saved.work) &&
          (job.officerPass || (runtime.replay ? saved.routing?.reason !== "reflex-first" : !job.reflexFirst)))) job.acknowledge();
      return { ...job, saved: true, entry: clone(entry) };
    }
    if (runtime.replay) throw fail("CAPTAIN_REPLAY", "A recorded captain decision is missing; replay will not query an intelligence provider.");
    let decision, error, providerMetadata, routing, thinking, inboxAcknowledged = false;
    job.reaction.consume();
    try {
      if (job.ship.patternSlot) routing = { available: { choice: false, conversation: false },
        choiceInvoked: false, conversationInvoked: false, reason: "pattern-local" };
      else if (job.reflexFirst) routing = { available: runtime.strategy.capabilities ||
        job.ship.captain.lastDecision?.routing?.available || { choice: false, conversation: false },
        choiceInvoked: false, conversationInvoked: false, reason: "reflex-first" };
      if (job.watchAbsent)
        routing = { available: runtime.offlineCapabilities, choiceInvoked: false, conversationInvoked: false, reason: "watch-absent" };
      if (job.reflexFirst || job.watchAbsent || job.local) {
        if (job.officerPass) { job.acknowledge(); inboxAcknowledged = true; }
        decision = await algorithms.decide(job.packet);
      } else decision = await bounded((signal, deadlineAt) => {
        job.acknowledge();
        inboxAcknowledged = true;
        return runtime.strategy.decide(job.packet, {
          signal, deadlineAt, matchId: runtime.matchId, side: job.ship.side,
          ...(lease ? { work: lease } : {}),
          recordRouting: value => { routing = clone(value); },
          recordCaptainTiming: value => { thinking = clone(value); },
          recordProviderMetadata: metadata => { if (metadata) providerMetadata = clone(metadata); },
          tools: decisionTools(w, S, job.ship, job.packet, { signal }),
        });
      }, runtime.timeoutMs,
      lease ? AbortSignal.any([lease.signal, ...(runtime.signal ? [runtime.signal] : [])]) : runtime.signal,
      lease ? invocation => {
        drains.add(invocation);
        invocation.then(() => drains.delete(invocation), () => drains.delete(invocation));
      } : undefined);
      authorize(decision, job.packet);
    } catch (e) {
      if (!String(e.code || "").startsWith("CAPTAIN_")) throw e;
      error = { code: e.code,
        ...(lease && String(e.code).startsWith("CAPTAIN_WORK_") ? {
          work: receiverWorkDiagnostic(job, e.diagnostic) } : {}),
        ...(["decision1", "copilot-acp", "copilot-sdk"].includes(e.provider) ? { provider: e.provider } : {}),
        ...(Number.isInteger(e.httpStatus) && e.httpStatus >= 400 && e.httpStatus <= 599 ? { httpStatus: e.httpStatus } : {}),
        ...(e.code === "CAPTAIN_INPUT_LIMIT" && Number.isSafeInteger(e.inputBytes) && Number.isSafeInteger(e.limitBytes) ?
          { inputBytes: e.inputBytes, limitBytes: e.limitBytes } : {}),
        ...(e.code === "CAPTAIN_INVALID_ORDERS" && Array.isArray(e.issues) ? { issues: clone(e.issues) } : {}),
        ...(responseDiagnostic(e.diagnostic) ? { diagnostic: responseDiagnostic(e.diagnostic) } : {}) };
      // An unavailable officer must not disable the commander's prepared event responses.
      decision = String(e.code).startsWith("CAPTAIN_WORK_") || e.code === "CAPTAIN_ABORTED" || runtime.signal?.aborted ?
        { kind: "continue" } : await algorithms.decide(job.packet);
      if (error.diagnostic) error.diagnostic.recovery = decision.kind === "select" ? `prepared-response:${decision.actionId}` :
        decision.kind === "continue" ? "standing-orders" : "deterministic-fallback";
    }
    const result = { ...job, inboxAcknowledged, entry: entryFor(job, decision, {
      ...(providerMetadata ? { providerMetadata } : {}),
      ...(routing ? { routing } : runtime.strategy.capabilities?.choice === false &&
        runtime.strategy.capabilities?.conversation === false && job.packet.standingOrders.watch ?
        { routing: { available: { choice: false, conversation: false }, choiceInvoked: false,
          conversationInvoked: false, reason: "captain-unavailable" } } : {}),
      ...(thinking ? { thinking } : {}),
      ...(lease ? { work: { window: clone(work.budget.window), limits: clone(demands.get(job.ship.id)), admitted: true } } : {}),
      ...(error ? { status: "fallback", error } : {}),
    }) };
    produced.set(job.ship.id, result);
    return result;
  };
  const independent = jobs.filter(job => !demands.has(job.ship.id));
  // Model reviews share a bounded number of provider slots (strategy.maxConcurrentDecisions); the most
  // urgent own-damage reviews are admitted first, and each decision budget starts only at admission.
  const slots = runtime.maxConcurrent;
  const plainResults = Number.isFinite(slots) && independent.filter(needsDispatch).length > slots ?
    (async () => {
      const queued = independent.filter(needsDispatch).sort((a, b) => priority(b) - priority(a) ||
        a.ship.id.localeCompare(b.ship.id));
      const immediate = independent.filter(job => !queued.includes(job));
      const out = new Map(await Promise.all(immediate.map(async job => [job, await decide(job)])));
      let next = 0;
      await Promise.all(Array.from({ length: slots }, async () => {
        while (next < queued.length) { const job = queued[next++]; out.set(job, await decide(job)); }
      }));
      return independent.map(job => out.get(job));
    })() : Promise.all(independent.map(job => decide(job)));
  plainResults.catch(() => {});
  let budgetResults = [];
  if (batch) {
    const budgetJobs = jobs.filter(job => demands.has(job.ship.id));
    const rejected = new Map(batch.rejections.map(value => [value.receiverId, value]));
    budgetResults.push(...budgetJobs.filter(job => rejected.has(job.ship.id)).map(job =>
      workFailure(job, fail(rejected.get(job.ship.id).code, "Explicit officer work admission rejected."), rejected.get(job.ship.id))));
    const admitted = budgetJobs.filter(job => batch.leases.has(job.ship.id));
    try {
      const values = await batch.run(async leases => {
        const settled = await Promise.allSettled(admitted.map(job => decide(job, leases.get(job.ship.id))));
        await Promise.allSettled([...drains]);
        const failure = settled.find(value => value.status === "rejected");
        if (failure) throw failure.reason;
        return settled.map(value => value.value);
      }, { signal: runtime.signal });
      budgetResults.push(...(values || []));
    } catch (error) {
      if (!String(error.code || "").startsWith("CAPTAIN_WORK_")) throw error;
      budgetResults.push(...admitted.map(job => {
        const failed = workFailure(job, error);
        const earlier = produced.get(job.ship.id)?.entry;
        for (const key of ["routing", "providerMetadata"]) if (earlier?.[key]) failed.entry[key] = clone(earlier[key]);
        if (earlier?.status === "decided") failed.entry.attemptedDecision = clone(earlier.decision);
        return failed;
      }));
    }
  }
  const results = [...await plainResults, ...budgetResults];
  if ((jobs.length || elided.length) && !runtime.replay) runtime.onTiming({ elapsedMs: performance.now() - dispatchStarted,
    reviews: jobs.length, urgentReviews: jobs.filter(job => job.packet.urgent).length, elidedReviews: elided.length,
    ...(results.some(result => result.entry.routing?.suppressedWake) ? {
      suppressedWakes: results.filter(result => result.entry.routing?.suppressedWake).map(result => ({
        time: at, shipId: result.ship.id, reason: result.entry.routing.suppressedWake.reason })) } : {}) });
  results.sort((a, b) => a.ship.id.localeCompare(b.ship.id));
  const childIds = new Set();
  const validateFor = result => {
    const action = result.packet.actions.find(a => a.id === result.entry.decision.actionId);
    const saved = projectedResume(result.ship, action, result.orders.flight);
    const validationWorld = localWorld(w, S, result.ship, result.packet, saved);
    const validationOrders = { ...result.orders };
    if (saved) {
      // Resuming is not a new route from leg zero. Validate the preserved flight/progress below,
      // not a freshly restarted copy of its sequence (which can predict a spurious surface impact).
      delete validationOrders.flight;
    }
    const escape = action?.surfaceSafety && action?.trigger?.escape;
    const bestEffort = action?.id === "surface-safety" && escape?.bestEffort &&
      escape.baseline.status === "impact" && escape.forecast.status === "impact" &&
      Safety.compareSurfaceForecasts(escape.forecast, escape.baseline) > 0 &&
      isDeepStrictEqual(result.orders, action.orders);
    const surfaceOnly = error => bestEffort && error.issues?.length &&
      error.issues.every(i => i.code === "PREDICTED_SURFACE_IMPACT" && i.shipId === result.ship.id &&
        /^groups\[0\]\.flight(?:\.|$)/.test(i.path || ""));
    try { S.validateCommands(validationWorld, result.ship.side, commandFor(result.ship.id, validationOrders), { clearance: false }); }
    catch (error) { if (!surfaceOnly(error)) throw error; }
    if (validationOrders.patternDirectives)
      PatternLinks.directives(w, S, result.ship.side, validationOrders.patternDirectives, { captain: true, at });
    // Then validate exactly what applyReview will hand to S.applyCommands, so a recorded decision can never fail
    // there (a resumed flight above skipped its hardware checks, e.g. station-keeping thrust after drive loss).
    for (const part of componentOrders(result.packet, result.entry.decision, result.orders)) {
      let applied = applicationOrders(result.ship, part.orders, at).orders;
      if (saved && applied.flight) {
        const { flight: _, ...systems } = applied;
        applied = systems;
      }
      if (!Object.keys(applied).length || isDeepStrictEqual(applied, validationOrders)) continue;
      S.validateCommands(localWorld(w, S, result.ship, result.packet), result.ship.side,
        commandFor(result.ship.id, applied), { assess: false });
    }
    try {
      if (saved) checkFlightExposure(w, S, result.ship, "continuation", saved, result.packet, result.orders, validationWorld);
      else Safety.flightExposure(result.packet, { mode: "admission", orders: result.orders, own: result.ship,
        geometry: false, projectedWorld: validationWorld });
    }
    catch (error) { if (!surfaceOnly(error)) throw error; }
    if (bestEffort) result.entry.surfaceEscape = clone(escape);
    if (result.local && !action?.components && unchangedShieldOrders(result.ship, result.orders))
      result.validationWorld = validationWorld;
  };
  const captainError = error => error.code === "INVALID_COMMAND" || String(error.code || "").startsWith("CAPTAIN_");
  for (const result of results) {
    result.orders = authorize(result.entry.decision, result.packet);
    if (result.orders?.flight && Commands.captainFlightLocked(result.ship, at) &&
        !result.packet.actions.some(a => a.id === result.entry.decision.actionId && a.surfaceSafety)) {
      delete result.orders.flight;
      result.entry.flightSuppression = "captain-flight-locked";
      if (!Object.keys(result.orders).length) result.orders = null;
    }
    if (result.orders && Safety.sameTimedFlight(result.ship, result.orders.flight, at)) {
      delete result.orders.flight;
      result.entry.coalesced = "running-identical-timed-flight";
      if (!Object.keys(result.orders).length) result.orders = null;
    }
    // A physically impossible flight part must not discard still-feasible systems/module work.
    for (const key of result.entry.partial?.omitted || []) if (result.orders) delete result.orders[key];
    if (result.orders && !result.entry.partial && !result.saved && !runtime.replay && result.orders.flight &&
        Object.keys(result.orders).some(key => !["flight", "separations"].includes(key)) && !result.orders.separations) {
      try { validateFor(result); }
      catch (error) {
        if (!captainError(error)) throw error;
        const flightIssues = (error.issues || []).filter(issue => /^groups\[0\]\.flight(?:\.|$)/.test(issue.path || ""));
        if (flightIssues.length && flightIssues.length === error.issues.length) {
          const { flight, ...rest } = result.orders, reduced = { ...result, orders: rest };
          try {
            validateFor(reduced);
            result.orders = rest;
            result.entry = { ...result.entry, status: "partial", partial: { omitted: ["flight"] },
              error: { code: "CAPTAIN_PARTIAL_ORDERS", issues: clone(error.issues),
                ...(result.entry.error ? { cause: result.entry.error.code } : {}),
                recovery: "Feasible systems/module orders were applied; the flight part was not. Give this hull a feasible flight or change the response." } };
          } catch (retry) { if (!captainError(retry)) throw retry; }
        }
      }
    }
    if (result.orders) {
      try {
        validateFor(result);
        for (const child of result.orders.separations || []) if (childIds.has(child.childId))
          throw Object.assign(new Error("Another same-epoch decision already allocated this child ID."),
            { code: "INVALID_COMMAND", issues: [{ code: "CHILD_ID", shipId: result.ship.id, path: "separations",
              message: "Another same-epoch decision already allocated this child ID.", recovery: "Choose a ship-specific child ID." }] });
        for (const child of result.orders.separations || []) childIds.add(child.childId);
      }
      catch (error) {
        if (!captainError(error)) throw error;
        if (runtime.replay || result.saved) throw fail("CAPTAIN_REPLAY", "Recorded captain orders no longer validate.");
        const action = result.packet.actions.find(a => a.id === result.entry.decision.actionId);
        const safety = action?.surfaceSafety;
        result.entry = { ...result.entry, attemptedDecision: clone(result.entry.decision),
          decision: { kind: "continue" }, status: "fallback", error: { code: "CAPTAIN_INVALID_ORDERS",
            ...(Array.isArray(error.issues) ? { issues: clone(error.issues) } : {}),
            ...(safety ? { source: "core-surface-safety", responseId: action.id,
              message: "Core surface reflex candidate failed its public-body forecast; no model captain was consulted. Standing flight retained, not certified safe.",
              recovery: "Inspect this hull's flight and the named body/clearance; preview an outward or tangential replacement, validate_draft, then seal_draft. A failed candidate does not prove every route impossible.",
              correctiveCall: { tool: "inspect", arguments: { kind: "flight", id: result.ship.id, facet: "full" } } } : {}),
            ...(result.entry.error ? { cause: result.entry.error.code } : {}) } };
        result.orders = null;
      }
    }
    if (["fallback", "partial"].includes(result.entry.status)) {
      const selectedId = result.entry.attemptedDecision?.actionId || result.entry.decision.actionId;
      const selected = result.packet.actions.find(a => a.id === selectedId);
      if (selected?.cueRestore && result.entry.error?.issues?.length)
        result.entry.restorationFailure = { id: selectedId, at, issues: result.entry.error.issues.slice(0, 8)
          .map(i => ({ code: i.code, field: i.path || i.field })),
          recovery: "Prior cue/settings cannot be restored under current receiver evidence or hardware. Valid standing search is retained; inspect CURRENT and retask explicitly. Fresh permitted triggers may start another bounded cue, not retry this invalid restoration." };
      const action = (selected?.components || [selectedId]).map(id => result.packet.actions.find(a => a.id === id))
        .find(a => a?.orders.flight?.mode === "strike");
      const id = action?.id, response = result.packet.standingOrders.responses.find(r => r.id === id);
      const issue = result.entry.error?.issues?.find(i => /^groups\[0\]\.flight(?:\.|$)/.test(i.path || ""));
      if (response && action?.orders.flight?.mode === "strike" && issue)
        result.entry.responseFailure = { id, at, contactId: action.orders.flight.contactId, field: issue.path,
          maxFailures: Orders.strikePolicy(response).maxFailures, code: issue.code,
          ...(issue.terminalReason ? { terminalReason: issue.terminalReason } : {}),
          ...(Number.isFinite(issue.time) ? { forecastAt: issue.time } : {}),
          fallback: "retain-standing-flight", recovery: "Inspect officers CURRENT/trace and preview a corrected strike. Replace this response explicitly to reset its finite failure allowance; a rejected forecast does not prove every trajectory impossible." };
      const schemaIssues = (result.entry.error?.issues || []).filter(i =>
        ["SYSTEMS_SCHEMA", "SYSTEMS_SETTINGS", "MODULE_MISSION_SCHEMA", "MODULE_MISSION_SETTINGS"].includes(i.code));
      if (schemaIssues.length) {
        const types = new Set(schemaIssues.map(i => /systems\.([a-z-]+)/.exec(i.path || "")?.[1]).filter(Boolean));
        for (const issue of schemaIssues) for (const m of result.packet.own.inventory)
          if ((issue.path || "").startsWith(`groups[0].moduleMissions.${m.id}.`)) types.add(m.type);
        const ids = (selected?.components || [selectedId]).filter(id => {
          const candidate = result.packet.actions.find(a => a.id === id);
          return result.packet.standingOrders.responses.some(r => r.id === id) &&
            (!types.size || [...types].some(type => candidate?.orders.systems?.[type] ||
              Object.keys(candidate?.orders.moduleMissions || {}).some(moduleId =>
                result.packet.own.inventory.some(m => m.id === moduleId && m.type === type))));
        });
        if (ids.length) result.entry.schemaFailure = { ids, at, code: schemaIssues[0].code, systems: [...types].sort(),
          issues: schemaIssues.slice(0, 8).map(i => ({ ...clone(i), field: i.path || i.field })),
          omittedIssues: Math.max(0, schemaIssues.length - 8), fallback: "retain-standing-orders",
          recovery: `Correct the named ${[...types].join("/") || "response"} fields. ` +
            (types.size ? `A sealed ${[...types].map(type => `systems.${type}/owned ${type} module settings`).join(" or ")} edit re-admits the next qualifying trigger; ` : "") +
            "replacing this response also clears suspension. Admission still validates the new candidate; new photons/windows alone do not retry." };
      }
    }
    if (result.orders && result.entry.thinking?.applyAt > at && !result.delayed)
      result.entry.stage = stagedResult(result.entry, result.orders, result.revisions);
  }
  for (const result of results) if (result.entry.status === "fallback")
    result.ship.captainReview.wakeState = clone(result.wakeStateBefore);
  for (const result of results) if (result.entry.work && result.entry.status === "fallback") {
    // Work rejection and cancellation roll back the entire officer pass.
    result.inboxAcknowledged = false;
    result.reaction.restore();
    const review = result.ship.captainReview, program = result.packet.standingOrders;
    review.pendingEvents = [...new Set([...(review.pendingEvents || []), ...result.packet.events])];
    if (result.packet.captainTask?.exceptionWake?.length)
      review.exceptionEvents = result.packet.captainTask.exceptionWake.map(condition => condition.id);
    review.time = result.previousReviewTime ?? at - program.reviewSeconds;
    review.nextOfficerAt = result.previousOfficerAt ?? 0;
    if (review.triggers) {
      if (result.previousTriggerAck) review.triggers.ack = clone(result.previousTriggerAck);
      else delete review.triggers.ack;
    }
    review.workDeferred = { windowId: result.entry.work.window.id, windowEndTime: result.entry.work.window.endTime,
      retryAt: at + program.reviewSeconds, alertHash: result.alertHash };
  }
  // Inbox delivery is part of the receipt, not the applied decision or its trace.
  const receiptFor = result => runtime.strategy !== algorithms && !result.local ?
    { ...result.entry, inboxAcknowledged: result.inboxAcknowledged ?? false } : result.entry;
  if (runtime.recordProvider) {
    const provider = results.filter(r => !r.saved && (!r.reflexFirst || r.entry.work) && !r.watchAbsent &&
      runtime.strategy !== algorithms).map(receiptFor);
    if (provider.length) await runtime.recordProvider(provider);
  }
  if (!runtime.recordProvider || runtime.record) {
    const fresh = results.filter(result => !result.saved && !(runtime.recordProvider && result.local)).map(receiptFor);
    if (fresh.length) {
      if (runtime.record) await runtime.record(clone(fresh));
      runtime.entries.push(...clone(fresh));
    }
  }
  if (runtime.signal?.aborted)
    throw fail("CAPTAIN_ABORTED", "Parent cancelled captain execution; result receipts were recorded and no new orders were applied.");
  const prepared = { at, results: [...results, ...due], elided, mutualAid, doctrineChanges, missionRetirements, patternDispatch, frame,
    ...(w.squadrons?.items.length && (runtime.squadronDecider ||
      runtime.replay && runtime.entries.some(e => e.turn === runtime.turn && e.key?.startsWith("squadron:"))) ?
      { squadronDecider: job => decideSquadron(runtime, job) } : {}) };
  return context.deferApply ? prepared : applyReview(w, S, prepared);
}
const compactedCaptainLogs = new WeakSet();
const quietCaptainFields = new Set(["turn", "key", "time", "shipId", "requestHash", "urgent", "triggers",
  "strategy", "decision", "status", "routing"]);
function compactCaptainLog(w) {
  if (!w.captainLog || compactedCaptainLogs.has(w)) return;
  compactedCaptainLogs.add(w);
  const recorded = new Map();
  w.captainLog = w.captainLog.filter(row => {
    const previous = recorded.get(row.shipId);
    recorded.set(row.shipId, row);
    if (row.urgent || row.triggers?.length || row.decision?.kind !== "continue" || row.status !== "decided" ||
        row.routing?.reason !== "watch-absent" || row.routing.choiceInvoked || row.routing.conversationInvoked ||
        row.routing.suppressedWake || Object.keys(row.decision).length !== 1 ||
        !Object.keys(row).every(key => quietCaptainFields.has(key))) return true;
    return !sameWatchAbsentRoute(previous, row.strategy, row.routing.available);
  });
}
async function review(w, S, runtime, frame, context = {}) {
  if (!["planning", "complete"].includes(w.phase)) return [];
  const at = context.at ?? w.time;
  if (!Number.isFinite(at)) throw fail("CAPTAIN_LOCAL_CLOCK", "Captain reviews require a finite epoch.");
  if (!runtime.replay && (runtime.recordProvider || runtime.record)) compactCaptainLog(w);
  if (frame && !context.fleetSettled) Fleet.advance(w, S, frame);
  const mutualAid = await MutualAid.review(w, S, runtime,
    ship => ({ ...observation(w, S, ship, frame), standingOrders: ship.captain.program }), at);
  const work = w.phase === "planning" && !runtime.replay && runtime.workBudgetFor ?
    await runtime.workBudgetFor({ turn: runtime.turn, time: at }) : null;
  const workResources = ["choiceRequests", "conversations", "toolCalls"];
  if (work && (typeof work.budget?.admitBatch !== "function" ||
      typeof work.budget.window?.id !== "string" || !work.budget.window.id ||
      !Number.isFinite(work.budget.window.startTime) || !Number.isFinite(work.budget.window.endTime) ||
      work.budget.window.endTime <= work.budget.window.startTime ||
      work.budget.window.endTime - work.budget.window.startTime > 600 + 1e-8 ||
      at < work.budget.window.startTime - 1e-8 || at > work.budget.window.endTime + 1e-8 ||
      typeof runtime.strategy.workDemand !== "function" && typeof runtime.strategy.workDemands !== "function" || !object(work.perDecision) ||
      Object.keys(work.perDecision).length !== workResources.length ||
      workResources.some(key => !Number.isSafeInteger(work.perDecision[key]) || work.perDecision[key] < 0)))
    throw fail("CAPTAIN_CONFIGURATION", "An explicit officer work profile needs an injected window budget, finite per-decision reservations and a budget-aware strategy.");
  const jobs = [], elided = [];
  let doctrineChanges, missionRetirements;
  const subjects = w.ships;
  const patternDispatch = w.phase !== "complete" && Reflexes.patternDispatch(w, S, at, !!frame || context.fleetSettled);
  for (const ship of subjects) if (!ship.alive && MissionLedger.hasIssuer(w, ship.id))
    S.retireDoctrineMissions(ship, w, undefined, doctrineChanges ||= []);
  // Publish own threat telemetry before freezing any same-epoch decision packet. Other hulls see
  // only reports delivered by the ordinary friendly radio transport, never fleet-wide incident events.
  if (w.phase !== "complete") {
    const subscriptions = new Map();
    for (const receiver of subjects.filter(s => s.alive))
      for (const response of receiver.captain?.program?.responses || [])
        for (const id of response.launch?.protectedIds || []) if (id !== receiver.id) {
          const key = `${receiver.side}:${id}`;
          if (!subscriptions.has(key)) subscriptions.set(key, new Set());
          subscriptions.get(key).add(receiver.id);
        }
    for (const ship of subjects.filter(s => s.alive && s.inventory.length)) {
      const recipients = subscriptions.get(`${ship.side}:${ship.id}`);
      if (recipients) Reactions.reportThreat(w, S, ship, at, [...recipients]);
    }
  }
  const due = subjects.filter(s => s.captain?.pending && (s.captain.pending.applyAt <= at + 1e-8 ||
    !s.alive || !s.inventory.some(m => m.hp > 0) || w.phase === "complete")).map(ship => {
    const pending = ship.captain.pending;
    delete ship.captain.pending;
    return { ship, ...pending, delayed: true };
  });
  if (w.phase !== "complete" && Doctrine.evaluationMode(w) !== "none") {
    const started = Doctrine.beginTiming();
    try {
      let actions;
      for (const ship of subjects) if (ship.alive && ship.captain?.program.doctrines?.length) {
        const action = doctrineAction(w,S,ship,ship.captain.program,at, () => doctrineChanges ||= []);
        if (action) (actions ||= []).push(action);
      }
      if (actions) for (const action of actions)
        if (Doctrine.evaluationMode(w) === "evaluate-only") action.state.lastPatch = action.patch;
        else {
          if (doctrineChanges?.includes(action.ship.id))
            action.missionPlan = S.planDoctrineMissions(action.ship, action.patch, action.missionPlan.operation);
          applyDoctrine(w,S,action,doctrineChanges ||= []);
          doctrineChanges.push(action.ship.id);
        }
    } finally { Doctrine.endTiming(started); }
  }
  const reviewSettlement = frame ? Combat.frameSettlement(frame) : null;
  const settlementOwnerById = reviewSettlement ? new Map(reviewSettlement.owners.map(q => [q.id, q])) : null;
  const scalarBubbleCache = reviewSettlement ? new Map() : null;
  const state = { at, work, workResources, due, patternDispatch, jobs, elided, mutualAid,
    reviewSettlement, settlementOwnerById, scalarBubbleCache, doctrineChanges, missionRetirements,
    squadronOfficers: runtime.defaultCaptains ? S.Squadrons?.delegatedHulls?.(w) : undefined };
  for (const ship of subjects.filter(s => w.phase !== "complete" && s.alive && s.inventory.length)) {
    evaluateShipReview(w, S, runtime, frame, context, state, ship);
  }
  return dispatchOfficerBatch(w, S, runtime, frame, context, state);
}
function applyMd1Budget(w, S, ship, entry, packet, at) {
  const routing = entry.routing, budget = packet?.captainTask?.md1Budget;
  if (!budget || !routing || !(routing.choiceInvoked && routing.choiceLane || routing.suppressedChoice)) return;
  let ledger = ship.captain.md1Ledger;
  if (!ledger || ledger.turn !== budget.turn) ledger = ship.captain.md1Ledger = CaptainObservation.md1Ledger(budget.turn);
  const { limit, reserve, reserveSignals } = budget;
  ship.captain.md1Policy = { limit, reserve, reserveSignals: reserveSignals.slice() };
  ledger.lastAt = at;
  if (routing.choiceInvoked) {
    const calls = routing.choiceCalls || 1;
    ledger.used += calls;
    if (routing.choiceLane === "reserve") ledger.reserveUsed += calls;
    else ledger.routineUsed += calls;
  }
  if (!routing.suppressedChoice) return;
  const { lane, reason, signals } = routing.suppressedChoice;
  const suppressed = ledger.suppressed;
  suppressed[lane]++;
  suppressed.total++;
  Object.assign(suppressed, { lastAt: at, lastLane: lane, lastReason: reason, lastSignals: signals.slice() });
  const after = retainedMd1Budget(ship);
  noteCaptainTrace(ship, at, "md1-budget", "officer-choice", "suppressed", reason, {}, { md1Budget: after });
  const total = reason === "md1-turn-budget-exhausted";
  if (suppressed[lane] === 1 || total && !ledger.turnExhaustionRecorded)
    S.record(w, "captain-md1-suppressed", { side: ship.side, shipId: ship.id, at, time: at, reason, status: "suppressed",
      activity: { source: "md1-budget", officer: "watch", reason, trigger: { md1Budget: after } } });
  if (total) ledger.turnExhaustionRecorded = true;
}
function applyReview(w, S, prepared) {
  const { at } = prepared;
  const results = prepared.results.flatMap(result => {
    const action = result.packet?.actions.find(a => a.id === result.entry.decision.actionId);
    if (!result.orders || !action?.components) return [result];
    return componentOrders(result.packet, result.entry.decision, result.orders).map((part, index) => {
      const entry = { ...result.entry, decision: { ...result.entry.decision, actionId: part.actionId } };
      if (index) delete entry.responseFailure;
      return { ...result, orders: part.orders, entry, additionalComponent: index > 0 };
    });
  });
  if (prepared.applied) throw fail("CAPTAIN_LOCAL_CLOCK", "A recorded cohort can be applied only once.");
  prepared.applied = true;
  const aidChanges = MutualAid.apply(w, S, prepared.mutualAid, noteCaptainTrace);
  const officerOf = (entry, packet) => entry.decision.officer ||
    (packet?.actions.some(a => a.id === entry.decision.actionId && a.surfaceSafety) ? "core" : "watch");
  const remember = (ship, entry, packet) => {
    const last = ship.captain.lastDecision = clone(entry);
    last.commandRevision = ship.captain.commandRevision || 0;
    const attempted = packet?.actions.find(a => a.id === entry.attemptedDecision?.actionId && a.flightRecovery);
    if (attempted && entry.status === "fallback") ship.captain.flightRecovery = { ...clone(attempted.flightRecovery),
      status: "needs-orders", forecast: "unavailable", at, responseId: attempted.id,
      flightRevision: ship.flightRevision || 0 };
    if (entry.capabilityRecovery && ship.captain.flightRecovery) {
      const recovery = entry.capabilityRecovery;
      if (recovery.missing.includes("drive")) {
        Object.assign(ship.captain.flightRecovery, { status: "terminated",
          code: recovery.code, recovery: recovery.recovery });
      }
    }
    const history = ship.captain.decisions ||= [];
    history.push({ time: at, kind: entry.decision.kind, officer: officerOf(entry, packet),
      reason: entry.decision.reason || entry.routing?.reason || null, status: entry.status,
      ...(entry.status === "dropped" ? { dropReason: entry.dropReason, decisionAt: entry.time,
        scheduledAt: entry.thinking?.applyAt, discarded: [activityOf(entry, packet, entry.decision.orders).applied,
          entry.decision.orders?.messages?.length ? `report to ${entry.decision.orders.messages.map(m => m.to).slice(0, 4).join(",")}` : null]
          .filter(Boolean).join("; ") || entry.decision.kind } : {}),
      ...(entry.routing ? { routing: Object.fromEntries(Object.entries(clone(entry.routing)).filter(([key]) => key !== "catalogue")) } : {}) });
    if (history.length > 12) history.splice(0, history.length - 12);
    if (entry.status !== "decided" || entry.routing?.suppressedWake)
      noteCaptainTrace(ship, at, entry.decision.actionId || "captain", "officer-result",
        entry.routing?.suppressedWake ? "suppressed" : entry.status,
        entry.dropReason || entry.error?.code || entry.routing?.suppressedWake?.reason || entry.decision.reason,
        {}, { ...(entry.stage ? { stage: { ...entry.stage, status: entry.status, outcomeAt: at, reason: entry.dropReason || entry.error?.code } } : {}),
          inputs: triggerInputs(packet, { events: entry.triggers,
          ...(entry.routing?.suppressedWake ? { wake: entry.routing.suppressedWake } : {}) }) });
  };
  for (const { ship, entry, clearAttention } of prepared.elided || []) {
    remember(ship, entry);
    if (clearAttention) attentionChanged(ship, entry, at);
  }
  // Defence in depth: validateFor checks these exact orders before recording, but a recorded decision that
  // still fails command validation here is dropped deterministically rather than failing the whole transition.
  const dropInvalid = (ship, entry, error) => {
    if (!["INVALID_COMMAND", "CAPTAIN_FLIGHT_SUPERSEDED"].includes(error.code)) return false;
    entry.status = "dropped";
    entry.dropReason = "apply-invalid";
    S.record(w, "captain-result-dropped", { side: ship.side, shipId: ship.id, at, time: at, reason: "apply-invalid", status: "dropped",
      ...(error.issues ? { issues: clone(error.issues) } : {}),
      activity: { source: "apply-invalid", officer: "core", reason: error.issues?.[0]?.code || error.code } });
    return true;
  };
  const changed = [...(prepared.doctrineChanges || []), ...aidChanges];
  if (prepared.missionRetirements) for (const { ship, remove } of prepared.missionRetirements)
    S.retireDoctrineMissions(ship, w, remove, changed);
  for (const result of results) {
    const { ship, entry, packet } = result;
    let { orders } = result;
    if (!result.delayed && !result.additionalComponent) applyMd1Budget(w, S, ship, entry, packet, at);
    if (entry.flightSuppression && !result.delayed) {
      const id = entry.decision.actionId || "captain";
      const officer = entry.decision.officer || "captain";
      noteCaptainTrace(ship, at, id, "flight", "suppressed", entry.flightSuppression, { flight: true });
      S.record(w, "captain-rule-suppressed", { side: ship.side, shipId: ship.id, at, time: at, status: "suppressed",
        activity: { source: `${officer}:flight`, id, officer, reason: entry.flightSuppression } });
    }
    if (entry.capabilityRecovery && !result.delayed) {
      const recovery = entry.capabilityRecovery;
      ship.captain.capabilityRecovery = clone(recovery);
      noteCaptainTrace(ship, at, "capability-recovery", "capability-lost", recovery.status,
        `${recovery.missing.join("/") || "restored"}: ${recovery.recovery}`, {}, { capabilityRecovery: recovery });
      S.record(w, "captain-capability-recovery", { side: ship.side, shipId: ship.id, at, time: at,
        status: recovery.status, activity: { source: "capability-recovery", id: "capability-recovery", officer: "core",
          reason: recovery.recovery, trigger: { capabilityRecovery: clone(recovery) } } });
    }
    let failedWake = null;
    if (!result.delayed && entry.routing?.conversationInvoked) {
      const priorFailures = ship.captain.coalescedWake?.failures || 0;
      ship.captain.lastWakeAt = at;
      const kind = entry.routing.wakeLane || wakeLane(packet, entry.routing.wakeConditions);
      const limits = entry.rules.wakeBudget, windowSeconds = entry.rules.wakeWindowSeconds;
      const ledger = ship.captain.wakeLedger ||= { routine: [], urgent: [], suppressed: { routine: 0, urgent: 0 } };
      for (const lane of ["routine", "urgent"]) ledger[lane] = ledger[lane].filter(t => t > at - windowSeconds + 1e-8);
      ledger[kind].push(at);
      ship.captain.wakePolicy = { windowSeconds, limits: clone(limits) };
      noteCaptainTrace(ship, at, "captain-wake", "officer-wake", "invoked", `${kind} wake admitted; reserved urgent capacity is independent.`,
        {}, { wakeBudget: wakeBudget(ship, at, windowSeconds, limits) });
      delete ship.captain.coalescedWake;
      // A failed/timed-out captain applied nothing and left standing orders in force. The hull stays
      // eligible: a fresh decision (never a replay of the failed one) re-wakes after the wake window,
      // for at most three consecutive failures, after which the commander must act.
      const code = entry.error?.code;
      if (entry.status === "fallback" && code && code !== "CAPTAIN_ABORTED" && !code.startsWith("CAPTAIN_WORK_") &&
          packet?.captainTask && priorFailures < 2) {
        failedWake = { failures: priorFailures + 1, availableAt: at + packet.captainTask.wakeWindowSeconds };
        ship.captain.coalescedWake = { time: at, availableAt: failedWake.availableAt, failures: failedWake.failures,
          failure: { code, at },
          conditions: [...(entry.routing.wakeConditions || []).filter(c => c.id !== "captain-failed").map(c => clone(c)),
            { id: "captain-failed", condition: null,
              description: `Captain wake at t=${at} ended ${code}; no captain orders were applied and standing orders stayed in force.` }] };
      } else if (entry.status === "fallback" && code && priorFailures >= 2) failedWake = { failures: priorFailures + 1, availableAt: null };
      if (entry.thinking?.compile)
        ship.captain.compilation = entry.status === "decided" && orders?.captain ?
          { status: "compiling", at, revision: ship.captain.revision } :
          { status: "failed", ...(entry.error ? { reason: entry.error.code } : {}), at, revision: ship.captain.revision,
            recovery: compileRecovery(ship.id) };
    }
    if (entry.routing?.suppressedWake) {
      const suppressed = entry.routing.suppressedWake, kind = suppressed.lane || wakeLane(packet, suppressed.conditions);
      const diagnostic = wakeSuppressionDiagnostic(suppressed.reason);
      const ledger = ship.captain.wakeLedger ||= { routine: [], urgent: [], suppressed: { routine: 0, urgent: 0 } };
      ledger.suppressed[kind] = Math.min(Number.MAX_SAFE_INTEGER, ledger.suppressed[kind] + 1);
      ledger.suppressed.last = { at, lane: kind, reason: suppressed.reason, availableAt: suppressed.availableAt, ...diagnostic };
      ship.captain.wakePolicy = { windowSeconds: entry.rules.wakeWindowSeconds, limits: clone(entry.rules.wakeBudget) };
      ship.captain.coalescedWake = { time: at, availableAt: entry.routing.suppressedWake.availableAt,
        ...(ship.captain.coalescedWake?.failures ? { failures: ship.captain.coalescedWake.failures,
          failure: clone(ship.captain.coalescedWake.failure) } : {}),
        conditions: [...new Map([...(ship.captain.coalescedWake?.conditions || []),
          ...clone(entry.routing.suppressedWake.conditions)].map(condition =>
          [condition.id ?? hash(condition), condition])).values()] };
      S.record(w, "captain-wake-suppressed", { side: ship.side, ...clone(entry.routing.suppressedWake),
        ...diagnostic, at, time: at, status: "suppressed",
        activity: { source: "wake-suppressed", officer: "watch", reason: suppressed.reason, ...diagnostic,
          trigger: { wake: { lane: kind, reason: suppressed.reason, availableAt: suppressed.availableAt, ...diagnostic,
            budget: wakeBudget(ship, at, entry.rules.wakeWindowSeconds, entry.rules.wakeBudget) } } } });
    }
    if (ship.captain.compilation?.status === "pending" && entry.routing?.available?.conversation === false)
      ship.captain.compilation = { status: "unavailable", at, revision: ship.captain.revision, recovery: compileRecovery(ship.id) };
    if (!result.delayed && orders && entry.thinking && entry.status !== "fallback") {
      ship.captain.pending = { orders: clone(orders), entry: clone(entry), packet: clone(packet),
        revisions: clone(result.revisions), applyAt: entry.thinking.applyAt };
      S.record(w, "captain-thinking", { side: ship.side, shipId: ship.id, at, time: at,
        status: "pending", rounds: entry.thinking.rounds, applyAt: entry.thinking.applyAt,
        ...(entry.stage ? { stage: clone(entry.stage) } : {}),
        activity: { source: entry.thinking.compile ? "compiling" : "thinking", officer: "captain",
          reason: `${entry.thinking.rounds} rounds; applies at t=${entry.thinking.applyAt}` } });
      noteCaptainTrace(ship, at, entry.decision.actionId || "captain", "officer-thinking", "pending",
        "Recorded captain decision is waiting for its simulated tool-round delay; current owners retain control.", {},
        { inputs: { evaluatedAt: at, rounds: entry.thinking.rounds, applyAt: entry.thinking.applyAt },
          stage: entry.stage, rules: S.rulesFor(w) });
      orders = null;
    }
    if (result.delayed) {
      let reason = pendingStatus(ship, { revisions: result.revisions }, w.phase).reason;
      if (!reason) {
        try {
          authorize(entry.decision, { ...packet, standingOrders: defaultProgram(ship.captain.program) && packet.captainTask?.defaultWake ?
            packet.standingOrders : ship.captain.program });
          Safety.flightExposure(observation(w, S, ship, null, { at }), { mode: "admission", orders, own: ship, geometry: false });
          S.validateCommands(localWorld(w, S, ship, packet), ship.side, commandFor(ship.id, orders), { clearance: false });
        } catch (error) {
          if (error.code !== "INVALID_COMMAND" && !String(error.code || "").startsWith("CAPTAIN_")) throw error;
          reason = error.code;
        }
      }
      if (reason) {
        orders = null;
        entry.status = "dropped";
        entry.dropReason = reason;
        if (entry.thinking.compile && ship.captain.compilation?.status === "compiling")
          ship.captain.compilation = { status: "failed", reason, at, revision: ship.captain.revision, recovery: compileRecovery(ship.id) };
        S.record(w, "captain-result-dropped", { side: ship.side, shipId: ship.id, at, time: at, reason, status: "dropped",
          ...(entry.stage ? { stage: { ...clone(entry.stage), status: "dropped", outcomeAt: at, reason,
            currentRevisions: { command: ship.captain.commandRevision || 0, captain: ship.captain.revision,
              flight: ship.flightRevision || 0, topology: ship.groupTopologyRevision || 0, authority: ship.authorityRevision || 0 } } } : {}),
          activity: { source: "delayed-result-dropped", officer: "captain", reason } });
      }
    }
    apply: if (orders) {
      const selected = packet.actions.find(a => a.id === entry.decision.actionId && a.surfaceSafety);
      const safety = selected?.id === "surface-safety";
      const evasionAction = packet.actions.find(a => a.id === entry.decision.actionId && (a.evasion || a.evasionRestore));
      // Stagger expands here so recovery records and ownership see the per-module schedules it actually sets.
      let application;
      try { application = applicationOrders(ship, orders, at); }
      catch (error) { if (!dropInvalid(ship, entry, error)) throw error; orders = null; break apply; }
      orders = application.orders;
      if (application.coalesced) entry.coalesced = "running-identical-timed-flight";
      const firing = entry.decision.kind === "select" && packet.actions.find(a => a.id === entry.decision.actionId && !a.revert);
      const firingResponse = firing && packet.standingOrders.responses.find(r => r.id === firing.id);
      const priorLatch = ship.captainReview.responses?.[firing?.id];
      const restoring = entry.decision.kind === "select" && packet.actions.find(a => a.id === entry.decision.actionId && a.revert);
      const responseSpec = restoring && packet.standingOrders.responses.find(r => r.id === restoring.id);
      const restoreAudit = restoring && MissionLedger.responseExpiry(ship, restoring.id, w)?.audit;
      let missionOperation;
      const renewal = restoring?.renewCue, actuator = renewal ? restoring : firing;
      if (renewal || firingResponse?.revert || firingResponse?.ranging || firing?.cueDuration) {
        const selector = responseSelector(ship, actuator.id);
        const source = packet.standingOrders.entrySources?.responses?.[actuator.id];
        const requires = [...new Set([...Object.keys(orders.systems || {}),
          ...ship.inventory.filter(m => Object.hasOwn(orders.moduleMissions || {}, m.id)).map(m => m.type)])];
        const duration = renewal?.duration ?? firing?.cueDuration;
        missionOperation = { remove: selector, recoveryOnly: !!firingResponse?.revert && requires.length === 0,
          preserveUnchangedTasks: !!(firingResponse?.ranging || firingResponse?.fireQuality), add: { ...selector,
          expiry: { startedAt: at, requires,
            ...(duration ? { kind: "cue", at: at + duration, threat: clone(renewal?.threat ?? actuator.threat) } :
              { kind: "response-recovery", captainRevision: ship.captain.revision, notBefore: at + firingResponse.revert.afterSeconds }) },
          owner: { kind: source?.startsWith("preset:") ? "preset" : "reflex", id: actuator.id, at, ...(source ? { source } : {}) } } };
      } else if (restoring?.cueRestore || responseSpec?.revert)
        missionOperation = { remove: responseSelector(ship, restoring.id),
          removeOnly: restoring.cueRestore || responseSpec?.revert?.restore === "pre-response",
          baseOwner: { kind: "reflex", id: restoring.id, at } };
      const preTargets = missionOperation?.add ? settingTargets(ship, orders) : null;
      const preBefore = preTargets && settingState(ship, preTargets);
      const transitionBefore = settingState(ship, settingTargets(ship, orders));
      const traceBefore = traceFields(ship, orders);
      const priorOrder = orders.flight ? `flight:${ship.flight.mode}` : orders.systems?.shield ?
        `shield:${ship.systems.shield?.strategy ?? ship.systems.shield?.mode ?? "auto"}` :
        orders.systems?.sensor ? `sensor:${ship.systems.sensor?.mode ?? "auto"}` :
        orders.systems?.laser ? `laser:${ship.systems.laser?.mode ?? "auto"}` :
        orders.moduleMissions ? "module settings" : orders.captain ? "captain program" : null;
      const returnAction = packet.actions.find(a => a.id === entry.decision.actionId && a.escapeReturn);
      const flightAction = selected || restoring || firing;
      const resumed = projectedResume(ship, flightAction, orders.flight);
      const removeFlight = flightRelease(ship, flightAction);
      const rated = !!flightAction?.ratedReissue && !!resumed;
      const evasionBefore = evasionAction?.evasion && orders.flight;
      const oneWayEvasion = firing?.oneWayEvasion && orders.flight;
      const departReturn = (firing?.payloadReturn || firing?.trigger?.escape && firing.trigger.escape.chosen !== null) && orders.flight &&
        returnSpecOf(firingResponse);
      const pendingWithdrawal = departReturn && withdrawalLayer(ship, firing.id);
      const returnBefore = departReturn && !pendingWithdrawal && ship.flight.mode;
      const coverDeparture = firing?.coverState?.phase === "withdraw" && firingResponse?.cover;
      const noReturnCover = coverDeparture && !departReturn && !firingResponse.cover.resume;
      const noReturnEscape = firingResponse?.escape && !departReturn && firing.trigger?.escape?.chosen != null && orders.flight;
      const tempId = orders.flight && (safety ? "surface-safety" : evasionBefore || departReturn || coverDeparture || noReturnEscape ? firing?.id : null);
      const flightOwner = tempId && flightResponse(ship, tempId);
      const flightSource = firing && packet.standingOrders.entrySources?.responses?.[firing.id];
      const timing = firing?.trigger?.returnBudget?.timing || firing?.trigger?.evasion?.returnTiming;
      const lifecycle = !flightOwner ? null : departReturn ? {
        purpose: "withdrawal", startedAt: pendingWithdrawal?.startedAt ?? at, spec: clone(departReturn),
        ...(coverDeparture ? { phase: "withdraw" } : {}),
        expiry: { kind: "withdrawal-limit", ...(coverDeparture ? { requires: ["shield"] } : {}),
          at: Math.min(pendingWithdrawal?.expiry.at ?? Infinity,
          timing?.forceReturnAt ?? pendingWithdrawal?.expiry.at ?? at + departReturn.maxAwaySeconds) },
        burnEndsAt: timing?.burnEndsAt ?? at + (orders.flight.duration ?? firingResponse.payloadDefense?.evadeSeconds ?? 0),
        ...(timing ? { forecastRegainAt: timing.forecastRegainAt, forecastRegainKind: timing.forecastRegainKind,
          objectiveCost: clone(firing.trigger?.returnBudget?.objectiveCost || firing.trigger?.evasion?.objectiveCost) } : {})
      } : evasionBefore ? {
        purpose: "evasion", startedAt: at,
        expiry: { kind: "timed-flight", at: at + (evasionAction.temporaryDuration || firingResponse?.evasion?.duration),
          ...(firingResponse?.protectedTerminal ? { requires: ["warhead", "deceiver"] } : {}) },
        ...(evasionAction.trigger?.evasion?.continuation ? { continuation: clone(evasionAction.trigger.evasion.continuation) } : {})
      } : safety ? {
        purpose: "surface", startedAt: at, expiry: { kind: "surface-clearance" }, bodyId: selected.trigger.bodyId,
        acceleration: S.acceleration(ship), nextReviewAt: at + 5
      } : noReturnEscape ? {
        purpose: "escape-no-return", startedAt: firing.sustain?.startedAt ?? at,
        burnEndsAt: at + (orders.flight.duration ?? Infinity),
        expiry: { kind: "sustain-limit", at: (firing.sustain?.startedAt ?? at) + (firingResponse.escape.sustainSeconds ?? escapeSustainSeconds) }
      } : {
        purpose: noReturnCover ? "cover-no-return" : "cover", phase: "withdraw", startedAt: at,
        expiry: { kind: "received-fire-quiet", seconds: firingResponse.cover.clearSeconds, requires: ["shield"],
          at: firing.coverState.lastBeamAt + firingResponse.cover.clearSeconds }
      };
      const flightOperation = rated ? { rated: true } :
        removeFlight && flightAction.flightRecovery ? { remove: removeFlight, fresh: true, recovery: true } :
        removeFlight && (resumed || flightAction.returnFresh) ?
          { remove: removeFlight, removeOnly: !!resumed, fresh: !!flightAction.returnFresh } :
          flightOwner ? { remove: flightOwner, standing: !!(noReturnCover || noReturnEscape), add: { ...flightOwner, ...lifecycle,
            owner: { kind: flightSource?.startsWith("preset:") ? "preset" : "reflex", id: tempId, at,
              ...(flightSource ? { source: flightSource } : {}) } } } : undefined;
      const fireBefore = orders.systems?.laser || orders.resetModuleMissions?.includes("laser") ||
        Object.keys(orders.moduleMissions || {}).some(id => ship.inventory.some(m => m.id === id && m.type === "laser")) ?
        laserIntents(ship) : null;
      try {
        if (orders.flight && removeFlight && !flightOperation &&
            !flightAction.flightRecovery && !flightAction.surfaceReplacement)
          throw fail("CAPTAIN_FLIGHT_SUPERSEDED", "The underlying flight changed; recheck the currently owned return route.");
        if (flightOperation?.fresh && (!topFlightIs(ship, removeFlight.ownerId) ||
            !flightOperation.recovery && !isDeepStrictEqual(flightAction.returnBasis, MissionLedger.flightBelow(ship, removeFlight)?.owner ?? null)))
          throw fail("CAPTAIN_FLIGHT_SUPERSEDED", "The underlying flight changed; recheck the currently owned return route.");
        // A no-op shield patch has no moving target or flight to reproject. Keep validation,
        // provenance and restoration; abandon this cohort's view if the live banks changed.
        const validationWorld = result.validationWorld && !aidChanges.includes(ship.id) && unchangedShieldOrders(ship, orders) ?
          result.validationWorld : localWorld(w, S, ship, packet);
        if (orders.patternDirectives)
          PatternLinks.directives(w, S, ship.side, orders.patternDirectives, { captain: true, at });
        S.applyCommands(w, ship.side, commandFor(ship.id, orders),
          { assess: false, captain: true, validationWorld, missionOperation, missionChanges: changed, flightOperation });
        if (orders.patternDirectives)
          PatternLinks.directives(w, S, ship.side, orders.patternDirectives, { captain: true, at, apply: true });
      } catch (error) { if (!dropInvalid(ship, entry, error)) throw error; orders = null; break apply; }
      if (priorOrder) entry.intervention = { replacedOrder: priorOrder, ...(orders.flight ? { flightChanged: true,
        resumeStatus: flightAction?.flightRecovery || noReturnEscape || noReturnCover || oneWayEvasion || firingResponse?.pickupEscape ? "manual-review-required" :
          resumed && !rated ? "resumed" : "held-by-captain" } : {}) };
      const response = packet.standingOrders.responses.find(r => r.id === entry.decision.actionId);
      if (evasionBefore || oneWayEvasion) ship.captainReview.evasionHistory = { count: (ship.captainReview.evasionHistory?.count || 0) + 1,
        startedAt: at, ...(oneWayEvasion ? { duration: orders.flight.duration, flightRevision: ship.flightRevision } : {}) };
      if (returnBefore) {
        entry.escapeReturn = { armed: Orders.returnLabel(departReturn) };
        S.record(w, "captain-return-armed", { side: ship.side, shipId: ship.id, responseId: firingResponse.id, at, time: at, status: "armed",
          activity: { source: `response:${firingResponse.when}`, id: firingResponse.id, officer: "core",
            reason: Orders.returnLabel(departReturn), trigger: { savedFlight: returnBefore,
              timing: returnStatus(withdrawalLayer(ship, tempId)).timing,
              ...(lifecycle.objectiveCost ? { objectiveCost: clone(lifecycle.objectiveCost) } : {}) } } });
      }
      if (returnAction) entry.escapeReturn = { returned: clone(returnAction.trigger.return) };
      if (orders.flight) {
        delete ship.captain.flightRecovery;
        if (selected?.trigger?.escape?.bestEffort) {
          MissionLedger.flightResponse(ship, "surface", "surface-safety").recoveryWarning = {
            status: "best-effort", forecast: "impact-predicted", reason: selected.trigger.reason,
            escape: clone(selected.trigger.escape), recovery: selected.trigger.recovery,
            at, responseId: selected.id, flightRevision: ship.flightRevision || 0 };
        } else if (evasionAction?.flightRecovery || selected?.flightRecovery) ship.captain.flightRecovery = {
          ...clone((evasionAction || selected).flightRecovery), at, responseId: (evasionAction || selected).id,
          flightRevision: ship.flightRevision || 0 };
      }
      const option = !response && entry.decision.officer === "watch" ?
        /^Option ([^:]{1,64}):/.exec(entry.decision.reason || "")?.[1] : undefined;
      const source = response ? packet.standingOrders.entrySources?.responses?.[response.id] :
        option ? packet.standingOrders.entrySources?.options?.[option] : undefined;
      const provenanceOrders = missionOperation ? {} : { ...orders };
      if (flightOperation) delete provenanceOrders.flight;
      else if (orders.flight) provenanceOrders.flight = orders.flight;
      noteSettings(ship, provenanceOrders, { kind: source?.startsWith("preset:") ? "preset" : response || selected ? "reflex" : "captain-response",
        ...(response || selected || option ? { id: response?.id || selected?.id || option } : {}), ...(source ? { source } : {}), at });
      const retarget = laserRetargets(fireBefore, ship, packet, at);
      if (retarget) entry.retarget = retarget;
      if (preTargets) missionOperation.add.expiry.audit = preResponseRecord(preBefore, settingState(ship, preTargets), orders);
      if (orders.doctrine !== undefined) {
        const state = ship.captain.doctrineState ||= {};
        if (state.active !== orders.doctrine) resetDoctrineLogs(state);
        Object.assign(state, { active: orders.doctrine, switchedAt: at, needsReview: true });
        delete state.lastPatch; delete state.error;
      }
      if (orders.captain) {
        const previous = ship.captain.program;
        const doctrinesChanged = previous.doctrine !== orders.captain.doctrine ||
          !isDeepStrictEqual(previous.doctrines, orders.captain.doctrines);
        if (!isDeepStrictEqual(previous, orders.captain))
          retireProgramLayers(S, w, ship, doctrinesChanged, changed);
        if (doctrinesChanged) {
          const logState = ship.captain.doctrineState?.logState;
          delete ship.captain.doctrineState;
          if (logState) resetDoctrineLogs(ship.captain.doctrineState = { logState });
        }
        ship.captain.program = clone(orders.captain);
        ship.captain.revision++;
        ship.captain.installedAt = at;
        if (entry.thinking) ship.captain.compilation = { status: "compiled",
          options: orders.captain.watch?.options?.length || 0, wakes: orders.captain.watch?.wakeWhen?.length || 0,
          at, revision: ship.captain.revision };
      }
      for (const m of orders.messages || []) {
        Fleet.transmit(w, S, ship, "message", { from: ship.id, to: m.to, text: m.text, epoch: at }, [m.to], { at });
        S.record(w, "captain-message-sent", { side: ship.side, shipId: ship.id, to: m.to, text: m.text });
      }
      const selectedAction = entry.decision.kind === "select" && packet.actions.find(a => a.id === entry.decision.actionId);
      if (selectedAction?.revert) {
        const latch = (ship.captainReview.responses ||= {})[entry.decision.actionId] ||= { at, hpLoss: packet.hpLoss };
        latch.revertedAt = at;
        if (selectedAction.escapeReturn) Object.assign(latch, { outcome: "returned", returnedAt: at });
        if (selectedAction.cueRestore) latch.outcome = "restored";
      } else if (selectedAction)
        (ship.captainReview.responses ||= {})[entry.decision.actionId] = { at, hpLoss: packet.hpLoss,
          ...(priorLatch?.strikeFailures ? { strikeFailures: priorLatch.strikeFailures } : {}),
          ...(orders.flight?.mode === "strike" ? { boundContactId: orders.flight.contactId } : {}),
          ...(priorLatch?.lastSkip ? { lastSkip: priorLatch.lastSkip } : {}),
          ...(priorLatch?.lastAttempt ? { lastAttempt: priorLatch.lastAttempt } : {}),
          outcome: entry.partial ? "partial" : "applied",
          flightApplied: !!orders.flight,
          ...(response?.pickupEscape && orders.flight ? { pickupSlots: Reflexes.cargoSlots(packet.own) } : {}),
          ...(Reflexes.kind(response) ? { count: (priorLatch?.count || 0) + (selectedAction.extension || selectedAction.guardHold ? 0 : 1),
            ...(priorLatch?.conditionState || selectedAction.fireEngage ? { conditionState: {
              ...priorLatch?.conditionState, ...(selectedAction.fireEngage ? { engagedAt: at } : {}) } } : {}),
            ...(priorLatch?.predicateTrace ? { predicateTrace: priorLatch.predicateTrace } : {}),
            ...(selectedAction.threat ? { threat: clone(selectedAction.threat) } : {}) } : {}),
          flightRevision: ship.flightRevision || 0, captainRevision: ship.captain.revision,
          ...(packet.standingOrders.responses.find(r => r.id === entry.decision.actionId)?.when === "shield-low" ? { shieldLow: true } : {}),
          ...(packet.standingOrders.responses.find(r => r.id === entry.decision.actionId)?.when === "shield-draining" ? { shieldDrain: true } : {}),
          ...(response?.when === "depletion-under-fire" ? { depletionMet: true } : {}),
          ...(packet.standingOrders.responses.find(r => r.id === entry.decision.actionId)?.when === "contact-band" ?
            { bandMet: !(response?.orders.flight?.mode === "strike" && !orders.flight),
              bandIds: [...(packet.actions.find(a => a.id === entry.decision.actionId)?.trigger?.contactIds || [])] } : {}),
          ...(packet.standingOrders.responses.find(r => r.id === entry.decision.actionId)?.when === "coverage-loss" ? { coverageLow: true } : {}),
          ...(packet.standingOrders.responses.find(r => r.id === entry.decision.actionId)?.when === "drive-heat" ? { heatHot: true } : {}),
          ...(selectedAction.trigger?.escape?.chosen === null ? { blockedAt: at } : {}) };
      const cover = entry.decision.kind === "select" && packet.actions.find(a => a.id === entry.decision.actionId)?.coverState;
      if (selectedAction && !selectedAction.revert)
        Orders.noteResponseFiring(response, ship.captainReview.responses?.[entry.decision.actionId], packet.own, S.SENSOR);
      noteCaptainTrace(ship, at, selectedAction?.id || option || "captain", selectedAction?.revert ? "restoration" : response?.when || entry.decision.kind,
        selectedAction?.flightRecovery ? "resume-blocked" : selectedAction?.evasionRestore || selectedAction?.escapeReturn ? "resumed" :
          selectedAction?.revert ? "restored" : "applied",
        selectedAction?.flightRecovery?.reason || selectedAction?.trigger?.skipped?.join(",") ||
          selectedAction?.description || entry.decision.reason, orders, { before: traceBefore,
            ...(entry.stage ? { stage: { ...entry.stage, status: "applied", outcomeAt: at } } : {}),
          inputs: triggerInputs(packet, selectedAction?.trigger || {}), rules: S.rulesFor(w),
          ...(entry.retarget ? { retarget: entry.retarget } : {}),
          ...(selectedAction?.trigger?.rejectedWrites ? { rejectedWrites: selectedAction.trigger.rejectedWrites } : {}),
          ...(selectedAction?.revert ? { restoration: { status: selectedAction.flightRecovery ? "blocked" : orders.flight ? "returned" : "restored",
            variant: selectedAction.trigger?.return?.variant ?? (resumed ? "restore" : null),
            ...(selectedAction.restorationSkipped?.length ? { keptNewerFields: selectedAction.restorationSkipped } : {}),
            ...(selectedAction.trigger?.return ? { forecast: selectedAction.trigger.return } : {}),
            ...(selectedAction.flightRecovery ? { reason: selectedAction.flightRecovery.reason,
              recovery: selectedAction.trigger?.recovery } : {}) } } : {}) });
      if (selectedAction?.revert && (selectedAction.trigger?.attempts || selectedAction.trigger?.return?.failedBranches)) {
        const trace = ship.captain.trace, row = trace.entries.at(-1);
        ship.captain.trace = { ...trace, entries: [...trace.entries.slice(0, -1), { ...row,
          restoration: { ...row.restoration,
            attempts: clone(selectedAction.trigger.attempts || selectedAction.trigger.return.failedBranches) } }] };
      }
      if (selectedAction && (Object.keys(transitionBefore.hull).length || Object.keys(transitionBefore.modules).length || selectedAction.restorationSkipped?.length)) {
        entry.effectiveTransition = effectiveTransition(ship, transitionBefore, S, w, packet, selectedAction);
        const latch = (ship.captainReview.responses ||= {})[entry.decision.actionId] ||= {};
        if (selectedAction.revert) restorationAlert(w, S, ship, at, selectedAction.id, restoreAudit, entry.effectiveTransition);
        latch.effectiveTransition = clone(entry.effectiveTransition);
      }
      if (cover) {
        const { withdrawBearing, phase, appliedPhase, ...monitor } = clone(cover);
        (ship.captainReview.reactions.cover ||= {})[entry.decision.actionId] = monitor;
      }
      (ship.captain.amendments ||= []).push({ time: at, directiveRevision: ship.captain.fleetDirective?.revision,
        officer: officerOf(entry, packet), reason: entry.decision.reason || null, orders: clone(orders) });
      if (ship.captainReview?.signatures)
        ship.captainReview.signatures.orders = `${ship.captain.revision}:${ship.flightRevision || 0}`;
      changed.push(ship.id, ...(orders.separations || []).map(s => s.childId));
    }
    if (entry.responseFailure) {
      const failure = entry.responseFailure, last = (ship.captainReview.responses ||= {})[failure.id] ||= {};
      last.strikeFailures = Math.min(failure.maxFailures, (last.strikeFailures || 0) + 1);
      last.lastAttempt = { ...clone(failure), reason: failure.code, failures: last.strikeFailures };
      if (last.strikeFailures >= failure.maxFailures) last.strikeSuspension = clone(last.lastAttempt);
      noteCaptainTrace(ship, at, failure.id, "strike-admission", last.strikeSuspension ? "suspended" : "rejected",
        `${failure.code}: ${last.strikeFailures}/${failure.maxFailures} failed admissions; standing flight retained.`,
        {}, { inputs: clone(last.lastAttempt), rules: S.rulesFor(w) });
    }
    if (entry.schemaFailure) for (const id of entry.schemaFailure.ids) {
      const last = (ship.captainReview.responses ||= {})[id] ||= {};
      last.schemaSuspension = { ...clone(entry.schemaFailure), id };
      delete last.schemaRecovery;
      last.lastAttempt = { at, reason: "schema-suspended", code: entry.schemaFailure.code,
        field: entry.schemaFailure.issues[0]?.field };
      noteCaptainTrace(ship, at, id, "schema-admission", "suspended",
        `${entry.schemaFailure.code}; standing orders retained. ${entry.schemaFailure.recovery}`, {},
        { inputs: clone(last.schemaSuspension), rules: S.rulesFor(w) });
    }
    if (entry.restorationFailure) {
      const failure = entry.restorationFailure, last = (ship.captainReview.responses ||= {})[failure.id] ||= {};
      last.restorationFailure = clone(failure); last.outcome = "restore-blocked";
      last.lastAttempt = { at, reason: "restore-blocked", code: failure.issues[0]?.code, field: failure.issues[0]?.field };
      retireExpiredCue(w, S, ship, responseSelector(ship, failure.id), changed);
      noteCaptainTrace(ship, at, failure.id, "restoration-admission", "blocked",
        `${failure.issues[0]?.code}; invalid restoration stopped; retain valid standing search and retask explicitly.`, {},
        { restoration: { status: "blocked", ...clone(failure) }, rules: S.rulesFor(w) });
    }
    (w.captainLog ||= []).push(clone(entry));
    if ((!orders || entry.status === "fallback") && packet.handledExceptions?.length) {
      const review = ship.captainReview;
      review.exceptionEvents = [...new Set([...(review.exceptionEvents || []), ...packet.handledExceptions])];
    }
    remember(ship, entry, packet);
    const attentionDue = attentionChanged(ship, entry, at, failedWake);
    if (entry.status !== "dropped" && (orders || entry.status !== "decided" ||
        entry.routing?.conversationInvoked && !ship.captain.pending) && attentionDue)
      S.record(w, ["fallback", "unresolved", "partial"].includes(entry.status) ? "captain-attention" : "captain-decision",
      { side: ship.side, shipId: ship.id, decision: clone(entry.decision), status: entry.status,
        commandRevision: ship.captain.commandRevision || 0,
        activity: activityOf(entry, packet, orders),
        ...(entry.effectiveTransition ? { effectiveTransition: clone(entry.effectiveTransition) } : {}),
        ...(entry.responseFailure ? { responseFailure: clone(entry.responseFailure) } : {}),
        strategy: entry.strategy.id, ...(entry.error ? { error: entry.error.code,
          ...(entry.error.provider ? { provider: entry.error.provider } : {}),
          ...(entry.error.httpStatus ? { httpStatus: entry.error.httpStatus } : {}),
          ...(entry.error.inputBytes ? { inputBytes: entry.error.inputBytes, limitBytes: entry.error.limitBytes } : {}),
          ...(entry.error.work ? { work: clone(entry.error.work) } : {}),
          ...(entry.error.issues ? { issues: clone(entry.error.issues) } : {}),
          ...(entry.error.source ? { source: entry.error.source, responseId: entry.error.responseId,
            message: entry.error.message, recovery: entry.error.recovery, correctiveCall: clone(entry.error.correctiveCall) } : {}),
          ...(entry.error.diagnostic ? { diagnostic: clone(entry.error.diagnostic) } : {}),
          ...(entry.attemptedDecision ? { attemptedDecision: clone(entry.attemptedDecision) } : {}),
          ...(entry.partial ? { omitted: clone(entry.partial.omitted), recovery: entry.error.recovery } : {}) } : {}),
        ...(failedWake ? { recovery: failedWake.availableAt === null ?
          `Captain failed ${failedWake.failures} consecutive wakes; automatic re-wake stopped. Standing orders remain; give ${ship.id} orders or set_captain_orders.` :
          `No captain orders applied; standing orders remain. Captain re-wakes as a fresh decision at t>=${failedWake.availableAt} (failure ${failedWake.failures}/3); a commander order supersedes it.`,
          rewakeAt: failedWake.availableAt } : {}) });
  }
  for (const ship of w.ships) {
    if (ship.flightLayers) for (const layer of ship.flightLayers.order.layers)
      if (layer.ownerKind === "flight-response" && (layer.expiry.at <= at + 1e-8 ||
          !ship.inventory.some(m => m.type === "drive" && m.hp > 0)))
        S.retireDoctrineMissions(ship, w, flightResponse(ship, layer.ownerId), changed);
    const owners = MissionLedger.issued(w, ship);
    let expired;
    if (owners) for (const owner of owners.values())
      if (owner.ownerKind === "response" && owner.expiry.kind === "cue" && owner.expiry.at <= at + 1e-8)
        (expired ||= []).push(owner);
    if (expired) for (const owner of expired) retireExpiredCue(w, S, ship, owner, changed);
  }
  PatternLinks.apply(w, S, at, prepared.patternDispatch, changed);
  const squadronReview = S.Squadrons?.review(w, S, at, prepared.frame, changed, prepared.squadronDecider);
  return squadronReview ? squadronReview.then(() => changed) : changed;
}
function retireExpiredCue(w, S, ship, owner, changed) {
  if (!MissionLedger.responseExpiry(ship, owner.ownerId, w)) return;
  S.retireDoctrineMissions(ship, w, owner, changed);
}
const SURFACE_FORECAST_REUSE_SECONDS = 2, SURFACE_FORECAST_MAX_SECONDS = 300;
const scalarShieldFields = new Set(["enabled", "mode", "heading", "width", "strategy"]);

const CaptainValidation = require("./captain-validation.js");
const CaptainObservation = require("./captain-observation.js");
const captainCtx = {};
const captainDeps = {
  Combat, Commands, Doctrine, FireControlFeedback, Fleet, MissionLedger, Orders, PatternLinks,
  Physical, Primitives, Reactions, Reflexes, SURFACE_FORECAST_MAX_SECONDS,
  SURFACE_FORECAST_REUSE_SECONDS, Safety, StrikePlans, SystemCore, belowResponse,
  clone, coverageLatency, coveragePressureSeconds, escalationEvents, escapeCoastSeconds, evasionLayer,
  events, executableProgram, fail, flightModeNames, flightRecoveryStatus, flightResponse,
  flightResponseActive, formatScalar, hash, hashValue, immutable, isDeepStrictEqual, jsonByteLength,
  latency, nullableSettings, object, policyHash, publicGateways, responseReasons, responseSelector,
  resumeOrder, retainTrace, returnContext, round3, sameValue, scalarShieldFields, systems,
  thinkingRules, traceView, wakeLimits, watchVerbs, withdrawalLayer,
};
const validationApi = CaptainValidation.create(captainCtx, captainDeps);
const {
  applicationOrders, authorize, branchText, capabilityProgram, capabilityRecovery, captainControl,
  changesFlight, checkFlightExposure, checkModuleAuthority, checkSurfaceAuthority, commandFor,
  componentOrders, costText, decisionTools, deterministicProgram, draftStandingOrders, driveHeatOf,
  escapeAlternatives, extractionCost, flightPermissions, flightRelease, flightValidator,
  forecastSurfaceSafety, hasImpactConsent, hazardPreview, localWorld, objectiveCost,
  payloadEscapePreview, policyView, previewReturnContext, programGuide, programIssues,
  programWarnings, projectedResume, recordFlightRecovery, reflexFootprint, regroupWarnings,
  responseDiagnostic, retiredFlightRecovery, returnPlan, returnSpecOf, returnStatus, returnWarnings,
  settingWarnings, surfaceEscapeAction, surfaceGate, terrainWarnings, unchangedShieldOrders, unheld,
  validateDoctrines, validateOrders, validateProgram, withoutEmergency,
} = validationApi;
const observationApi = CaptainObservation.create(captainCtx, captainDeps);
const {
  activityOf, applyDoctrine, assign, assignProgramEdit, attentionChanged, clockView,
  commanderMissionTransition, doctrineAction, doctrineOrders, doctrineReceiver, effectiveTransition,
  ensure, fieldChanges, fleetOrders, installCaptainProgram, laserIntents, laserRetargets,
  noteCaptainTrace, noteSettings, observation, ownCargoSlots, ownModuleRecord, ownTerminalFlight,
  pendingStatus, preResponseRecord, preResponseRestore, rejectFlight, resetDoctrineLogs, responseDeadline, responseState,
  restorationAlert, restorationFields, retireProgramLayers, routingStatus, scalarReviewObservation,
  settingState, settingTargets, stagedResult, standingOrders, surfaceObservation, topologyAuthority,
  traceFields, traceValue, triggerInputs, updateBriefing, wakeAvailability, wakeBudget, wakeLane, md1Budget, retainedMd1Budget,
} = observationApi;
Object.assign(captainCtx, validationApi, observationApi, { bounded });

module.exports = {
  policyView, validateDoctrines, capabilityProgram, returnWarnings, payloadEscapePreview,
  forecastSurfaceSafety, terrainWarnings, latency, thinkingRules, wakeBudget, wakeLane,
  md1Budget, retainedMd1Budget,
  wakeAvailability, standingOrders, programGuide, flightModeNames, routingStatus, responseState,
  pendingStatus, responseDeadline, flightRecoveryStatus, retiredFlightRecovery, recordFlightRecovery,
  commanderMissionTransition, clockView, traceFields, programWarnings, settingWarnings,
  regroupWarnings, validateProgram, validateOrders, authorize, ensure, topologyAuthority, assign,
  observation, noteCaptainTrace, algorithms, createRuntime, review, applyReview, decisionTools,
  draftStandingOrders, hazardPreview, ownCargoSlots, immutable, hash, policyHash, updateBriefing,
  assignBriefing, fail, commandFor, fleetOrders, installCaptainProgram, executableProgram,
  workBudgetVersion: 1,
};
