"use strict";
const { md1Policy, MD1_RESERVE_SIGNALS } = require("./captain-schema.js");

function md1Signals(packet) {
  const event = id => packet.events?.includes(id);
  const alert = (...ids) => packet.alerts?.some(a => a.active && ids.includes(a.event));
  const met = (...types) => packet.wakeConditions?.some(w => types.includes(w.condition?.type));
  const task = packet.captainTask;
  const wake = id => [packet.wakeConditions, task?.defaultWake, task?.exceptionWake]
    .some(conditions => conditions?.some(w => w.id === id));
  const active = {
    "incoming-beams": event("incoming-beams") || wake("incoming-beams") ||
      packet.own?.incomingBeams?.groups?.some(group => {
        const age = group.age ?? packet.time - group.lastAt;
        return age >= 0 && age <= 30;
      }),
    damage: event("damage") || alert("damage") || met("hp-loss"),
    "capability-lost": event("capability-lost") || alert("capability-lost") || met("capability-lost"),
    "shield-low": alert("shield-low", "shield-draining", "coverage-loss") || met("shield-below"),
    "flight-failed": event("flight-failed") || alert("flight-failed") || met("flight-failed"),
    cargo: event("cargo") || event("capture") || alert("cargo") || wake("capture-geometry-changed"),
    "contact-within": alert("threat-proximity") || met("contact-within", "contact-at-site") ||
      task?.defaultWake?.some(w => w.id === "contact-within-reach"),
    "contact-band": met("contact-band") || wake("warhead-band-closing"),
    "navigation-danger": alert("navigation-danger"),
    "doctrine-fault": event("doctrine-fault") || task?.exceptionWake?.some(w => w.id === "doctrine-fault"),
    orders: event("orders"),
    "flight-complete": event("flight-complete"),
  };
  return MD1_RESERVE_SIGNALS.filter(signal => active[signal]);
}
function md1Ledger(turn) {
  return { turn, used: 0, routineUsed: 0, reserveUsed: 0, suppressed: { routine: 0, reserve: 0, total: 0 } };
}
function create(ctx, deps) {
function md1Budget(ship, sideTurn, program, limit, policy = md1Policy(program, limit)) {
  const prior = ship.captain?.md1Ledger, ledger = prior?.turn === sideTurn && prior || md1Ledger(sideTurn);
  const { used, routineUsed, reserveUsed, lastAt, suppressed } = ledger;
  const { limit: cap, reserve, reserveSignals } = policy;
  const remaining = Math.max(0, cap - used);
  const routineRemaining = Math.max(0, Math.min(cap - reserve - routineUsed, remaining));
  return { turn: sideTurn, limit: cap, reserve, reserveSignals: reserveSignals.slice(), used, routineUsed, reserveUsed,
    remaining, routineRemaining, exhausted: remaining === 0, routineExhausted: routineRemaining === 0,
    lastAt: lastAt ?? null, suppressed: deps.clone(suppressed) };
}
function retainedMd1Budget(ship) {
  return md1Budget(ship, ship.captain.md1Ledger.turn, ship.captain.program, undefined, ship.captain.md1Policy);
}
function wakeBudget(ship, at, windowSeconds = deps.thinkingRules.wakeWindowSeconds, limits = deps.wakeLimits) {
  const ledger = ship.captain?.wakeLedger || {};
  const lane = kind => {
    const times = (ledger[kind] || []).filter(t => t > at - windowSeconds + 1e-8);
    return { limit: limits[kind], remaining: Math.max(0, limits[kind] - times.length),
      availableAt: times.length >= limits[kind] ? times[times.length - limits[kind]] + windowSeconds : at };
  };
  return { windowSeconds, routine: lane("routine"), urgent: lane("urgent"),
    suppressed: deps.clone(ledger.suppressed || { routine: 0, urgent: 0 }) };
}
function wakeLane(packet, conditions = []) {
  const urgentTypes = new Set(["hp-loss", "shield-below", "capability-lost", "cargo-lost", "flight-failed",
    "incoming-beams", "contact-within", "contact-at-site", "contact-band"]);
  return packet.alerts?.some(a => a.active && ["damage", "capability-lost", "cargo", "flight-failed",
    "threat-proximity", "navigation-danger", "shield-low"].includes(a.event)) ||
    packet.events?.some(e => ["damage", "capability-lost", "cargo", "flight-failed", "capture"].includes(e)) ||
    conditions.some(c => urgentTypes.has(c.condition?.type) ||
      ["damage", "incoming-beams", "contact-within-reach", "warhead-band-closing", "capture-geometry-changed", "escape-blocked"].includes(c.id)) ?
    "urgent" : "routine";
}
function wakeAvailability(packet, conditions = []) {
  const kind = wakeLane(packet, conditions), task = packet.captainTask || {};
  const budget = task.wakeBudget;
  const availableAt = budget ? budget[kind].availableAt : task.availableAt ?? -Infinity;
  return { lane: kind, availableAt, ready: packet.time >= availableAt - 1e-8 && task.pendingApplyAt === undefined,
    ...(budget ? { budget } : {}) };
}
function standingOrders() {
  return deps.Orders.standingOrders();
}
function routingStatus(ship, available = null) {
  if (ship.patternSlot || ship.pattern) return { ...deps.Orders.programRouting(ship.captain?.program, { deterministicOnly: true }),
    available: { choice: false, conversation: false }, availabilityBasis: "pattern-slot",
    lastInvoked: { choice: false, conversation: false }, lastReason: "pattern-local" };
  const route = ship.captain?.lastDecision?.routing;
  const capabilities = available || route?.available;
  const routing = deps.Orders.programRouting(ship.captain?.program, capabilities);
  routing.available = capabilities ? { choice: !!capabilities.choice, conversation: !!capabilities.conversation } : null;
  routing.availabilityBasis = available ? "operator-configuration" : route?.available ? "last-recorded-policy" : "unknown";
  routing.lastInvoked = { choice: !!route?.choiceInvoked, conversation: !!route?.conversationInvoked };
  routing.lastReason = route?.reason || (routing.mode === "hold/no-captain" ? "commander-hold" :
    routing.mode === "captain-default" ? "material-event-watch" : routing.mode === "watch-enabled" ? "not-reviewed" : "watch-absent");
  return routing;
}
function responseState(program, review, ship, at = review?.time ?? 0, rules = {}, world) {
  const activeEvasion = deps.evasionLayer(ship), withdrawal = deps.withdrawalLayer(ship);
  const evasionHistory = review?.evasionHistory;
  return (program?.responses || []).slice(0, 16).map((r, i) => {
    const last = review?.responses?.[r.id];
    const expiry = deps.MissionLedger.responseExpiry(ship, r.id, world);
    const pending = expiry?.kind === "response-recovery", audit = expiry?.audit;
    const evasion = r.evasion && evasionHistory;
    const burning = !!activeEvasion && activeEvasion.ownerId === r.id;
    const cooling = !!evasion && at < evasion.startedAt + r.evasion.cooldown - 1e-8;
    const latched = !!last?.rearmPending || !!last && !!deps.Orders.rearmPolicy(r) && !(last.rearmedAt >= last.at) || (r.when === "shield-low" ? !!last?.shieldLow : r.when === "shield-draining" ? !!last?.shieldDrain :
      r.when === "contact-band" ? !!last?.bandMet : r.when === "coverage-loss" ? !!last?.coverageLow :
        r.when === "depletion-under-fire" ? !!last?.depletionMet : r.when === "drive-heat" ? !!last?.heatHot : false);
    const exhausted = !!evasion && evasion.count >= r.evasion.maxCount && !burning;
    const runtime = Object.fromEntries(["at", "triggeredAt", "hpLoss", "count", "outcome", "threat", "shieldLow", "shieldDrain", "coverageLow", "heatHot",
      "bandMet", "bandIds", "boundContactId", "strikeFailures", "strikeSuspension", "schemaSuspension", "schemaRecovery", "restorationFailure", "depletionMet", "rearmPending", "rearmSawUnmet", "rearmedAt", "predicateTrace", "conditionState", "lastSkip", "lastAttempt"].filter(k => last?.[k] !== undefined).map(k => [k, deps.clone(last[k])]));
    if (expiry?.kind === "cue") runtime.cueEndsAt = expiry.at;
    if (pending) runtime.revertPending = true;
    return { id: r.id, when: r.when, runtime,
      ...(last?.effectiveTransition ? { effectiveTransition: deps.clone(last.effectiveTransition) } : {}),
      ...(!i ? { monitor: { time: review?.time, lastDamageAt: review?.lastDamageAt,
        hpLoss: review?.reactions?.hpLoss || 0,
        damageBasis: "Observed own loss since damageSince; excludes carried module history, not the commander window.",
        damageSince: review?.reactions?.damageSince ?? null,
        signatures: review?.signatures, reactions: { evasion: activeEvasion || evasionHistory ? {
          active: !!activeEvasion, ...evasionHistory,
          ...(activeEvasion ? { startedAt: activeEvasion.startedAt, endsAt: activeEvasion.expiry.at,
            responseId: activeEvasion.ownerId, flightRevision: ship.flightRevision,
            restores: deps.clone(deps.belowResponse(ship, activeEvasion)) } : {}) } : null,
          shieldTrend: review?.reactions?.shieldTrend, shieldDrain: review?.reactions?.shieldDrain,
          ...(review?.reactions?.depletionObservedAt === undefined ? {} : {
            depletionEvidence: Object.fromEntries(program.responses.filter(r => r.depletion).map(r => [r.id,
              { ...deps.Orders.depletionGate(r, { time: at, own: ship, public: { rules } }, review), at,
                thresholds: deps.clone(r.depletion) }])) }),
          ...(withdrawal ? { escapeReturn: ctx.returnStatus(withdrawal, deps.belowResponse(ship, withdrawal)) } : {}),
          cover: Object.fromEntries((program.responses || []).filter(r => r.cover && review?.reactions?.cover?.[r.id]).map(r => {
            const state = review.reactions.cover[r.id];
            const withdrawing = deps.flightResponseActive(ship, r.id);
            const layer = deps.MissionLedger.flightResponse(ship, undefined, r.id);
            return [r.id, { ...Object.fromEntries(["heading", "lastBeamAt", "bearing",
              "escapeRetryAt", "gate"].filter(k => state[k] !== undefined).map(k => [k, deps.clone(state[k])])), phase: layer?.phase ??
                (state.gate?.reason === "no-fresh-received-fire" ? "idle" : "cover"),
              hasSavedFlight: withdrawing && layer?.purpose !== "cover-no-return" }];
          })) } } } : {}),
      ...(r.when === "coverage-loss" ? { latency: deps.coverageLatency } : {}), state: last?.schemaSuspension ? "schema-suspended" : last?.strikeSuspension ? "strike-suspended" : exhausted ? "count-exhausted" : burning ? "burning" : pending ? "fired-awaiting-revert" : latched || cooling ? "fired-awaiting-rearm" : "armed",
      readiness: last?.schemaSuspension ? "schema-suspended" : last?.strikeSuspension ? "strike-suspended" : exhausted ? "count-exhausted" : burning ? "burning" : latched || cooling ? "re-arm-pending" : "armed",
      ...(r.orders?.flight?.mode === "strike" || r.launch ? { strikePolicy: deps.Orders.strikePolicy(r) } : {}),
      rearm: deps.Orders.rearmLabel(r), ...(last?.rearmedAt !== undefined ? { lastRearmedAt: last.rearmedAt } : {}),
      ...(r.evasion ? { evasion: { count: evasion?.count || 0, maxCount: r.evasion.maxCount,
        state: burning ? "burning" : exhausted ? "count-exhausted" : cooling ? "cooldown" : "ready",
        cooldownEndsAt: evasion ? evasion.startedAt + r.evasion.cooldown : null,
        restoreAt: burning ? evasion.endsAt : null, evaluatedAt: review?.time ?? null,
        restore: "prior flight and clocks unless a newer flight/program or surface safety supersedes it" } } : {}),
      ...(last && deps.Orders.rearmPolicy(r) ? { rearmProgress: {
        ...(deps.Orders.rearmPolicy(r).shieldAtLeast !== undefined ? { shieldRecoveryStarted: !!last.rearmSawUnmet } : {}),
        ...(deps.Orders.rearmPolicy(r).cooldownSeconds ? { cooldownEndsAt: last.at + deps.Orders.rearmPolicy(r).cooldownSeconds } : {}) } } : {}),
      ...(pending && audit ? { restoration: {
        hull: Object.fromEntries(Object.entries(audit.hull || {}).map(([type, fields]) => [type, restorationFields(fields)])),
        modules: Object.fromEntries(Object.entries(audit.modules || {}).map(([id, row]) => [id, restorationFields(row.fields)])) } } : {}),
      ...(r.revert ? { revertAfterSeconds: r.revert.afterSeconds, recovery: `after ${r.revert.afterSeconds} s without ${r.revert.quiet === "damage" ? "own damage" : "received beams"}` +
        `${r.revert.shieldAtLeast !== undefined ? ` and ${r.revert.shieldBasis || "aggregate"} shield ≥ ${r.revert.shieldAtLeast}` : ""}: ` +
        (r.revert.restore === "pre-response" ? `restore pre-response settings${audit && pending ? ` (${Object.keys(audit.modules || {}).length} modules${
          Object.keys(audit.hull || {}).length ? `, hull ${Object.keys(audit.hull).join("+")}` : ""})` : ""}; flight/capture unchanged; fields edited after firing are kept` :
          `apply ${Object.keys(r.revert.orders || {}).join("+")}`) } : {}), ...(last?.revertedAt !== undefined ? { lastRevertedAt: last.revertedAt } : {}),
      ...(last ? { lastFiredAt: last.at } : {}),
      ...(r.when === "damage" && ship ? { damageProgress: {
        lossSinceLastFire: deps.round3(Math.max(0, (review?.reactions?.hpLoss || 0) - (last?.hpLoss || 0))),
        threshold: r.minHpLoss ?? "any new loss", evaluatedAt: review?.time ?? null } } : {}),
      ...(last?.coalesced ? { coalesced: last.coalesced } : {}) };
  });
}
function responseDeadline(ship, after, world) {
  return deps.MissionLedger.responseDeadline(ship, after, world);
}
function clockView(ship, at, rules = {}) {
  return deps.Orders.clocks(ship, at, ship.captain?.program, ship.captainReview, rules);
}
function traceValue(value, depth = 0) {
  if (value === undefined) return null;
  if (typeof value === "string") return value.length <= 180 ? value : { text: value.slice(0, 180), omittedCharacters: value.length - 180 };
  if (!value || typeof value !== "object") return value;
  if (depth >= 3) return { inspect: "officers history" };
  const fields = Object.entries(value).filter(([k]) => !["previewFlight", "continuation", "orders", "messages"].includes(k));
  const entries = Array.isArray(value) ? value.slice(0, 6).map(v => traceValue(v, depth + 1)) :
    Object.fromEntries(fields.slice(0, 10).map(([k, v]) => [k, traceValue(v, depth + 1)]));
  if (Array.isArray(value) && value.length > 6) return { items: entries, omitted: value.length - 6 };
  if (!Array.isArray(value) && fields.length > 10) entries.omittedFields = fields.length - 10;
  return entries;
}
function traceFields(ship, orders) {
  const flight = f => f ? Object.fromEntries(["mode", "startedAt", "heading", "power", "duration", "bodyId", "contactId", "shipId"]
    .filter(k => f[k] !== undefined).map(k => [k, f[k]])) : null;
  return [...(orders.flight ? [{ field: "flight", value: flight(ship.flight), owner: deps.clone(ship.flightOwner || { kind: "commander" }) }] : []),
    ...Object.entries(orders.systems || {}).flatMap(([type, patch]) => Object.keys(patch).map(field =>
      ({ field: `systems.${type}.${field}`, value: traceValue(ship.systems?.[type]?.[field]),
        owner: deps.clone(ship.systemOwners?.[type]?.[field] || { kind: "commander" }) }))),
    ...(ship.inventory || []).flatMap(m => {
      const fields = new Set([...Object.keys(orders.systems?.[m.type] || {}), ...Object.keys(orders.moduleMissions?.[m.id] || {}),
        ...Object.keys(orders.systems?.[m.type]?.groups?.find(g => g.moduleIds?.includes(m.id)) || {})
          .filter(k => !["id", "name", "moduleIds"].includes(k)),
        ...(orders.moduleMissions?.[m.id] === null || orders.resetModuleMissions?.includes(m.type) ?
          Object.keys(m.mission || ship.systems?.[m.type] || {}) : [])]);
      return [...fields].filter(field => field !== "groups").map(field => ({ field: `modules.${m.id}.${field}`,
        value: traceValue(deps.Commands.moduleSettings(ship, m)[field]),
        owner: deps.clone(deps.Commands.moduleOwner(ship, m, field, null)) }));
    })];
}
function triggerInputs(packet, trigger = {}, predicate) {
  const ids = new Set([trigger.contactId, trigger.threat?.id, trigger.value?.contact, ...(trigger.contactIds || [])].filter(Boolean));
  const considered = (packet?.contacts || []).filter(c => ids.has(c.id) || (trigger.evasion || trigger.escape) &&
    c.kind === "track" && c.layer === packet.own.layer &&
    packet.time >= c.epoch && packet.time - c.epoch <= 30);
  const contacts = considered.slice(0, 4).map(c =>
    Object.fromEntries(["id", "kind", "epoch", "measurementEpoch", "deliveredAt", "positionSigma", "velocitySigma"]
      .filter(k => c[k] !== undefined).map(k => [k, c[k]])));
  return { evaluatedAt: packet?.time ?? null, ...(packet?.events?.length ? { events: packet.events.slice(0, 8) } : {}),
    ...(packet?.hpLoss !== undefined ? { ownHpLoss: deps.round3(packet.hpLoss) } : {}),
    ...(packet?.damage ? { damage: packet.damage } : {}),
    ...(packet?.own?.incomingBeams ? { incoming: deps.Orders.bearingInput(packet) } : {}),
    ...(contacts.length ? { contacts, omittedContacts: Math.max(0, considered.length - contacts.length) } : {}), ...(predicate ? { predicate: traceValue(predicate) } : {}),
    ...(Object.keys(trigger).length ? { trigger: traceValue(trigger) } : {}) };
}
function rejectFlight(action, error) {
  const write = { field: "flight", status: "rejected", code: error.code,
    reason: error.bindingReason || error.code,
    ...(error.field ? { limitField: error.field, actual: error.actual ?? null, limit: error.limit ?? null } : {}) };
  action.trigger = { ...action.trigger, rejectedWrites: [...(action.trigger?.rejectedWrites || []), write] };
  return write;
}
function noteCaptainTrace(ship, at, id, trigger, status, reason, orders = {}, detail = {}) {
  const priorTrace = ship.captain.trace || { entries: [], omitted: 0 };
  const trace = ship.captain.trace = { ...priorTrace, entries: priorTrace.entries.slice() };
  const fields = traceFields(ship, orders);
  const owners = fields.slice(0, 8).map(({ field, owner }) => [field, owner.kind, owner.id || null, owner.at ?? null, owner.source ?? null]);
  const clocks = deps.Orders.clocks(ship, at, ship.captain.program, ship.captainReview,
    detail.rules || deps.Primitives.RULES, id);
  if (clocks.capture.length > 2) { clocks.omittedCaptureClocks = clocks.capture.length - 2; clocks.capture = clocks.capture.slice(0, 2); }
  if (clocks.looseCapture?.length > 2) { clocks.omittedLooseCaptureClocks = clocks.looseCapture.length - 2; clocks.looseCapture = clocks.looseCapture.slice(0, 2); }
  const changes = detail.before ? fields.slice(0, 8).map(after =>
    ({ field: after.field, before: detail.before.find(b => b.field === after.field) || null, after })) : [];
  const row = { at, id, trigger, status, programRevision: ship.captain.revision,
    reason: String(reason || status).slice(0, 180), owners,
    flightOwner: deps.clone(ship.flightOwner || { kind: "commander" }), clocks,
    ...(detail.wakeBudget || ship.captain.wakeLedger ? { wakeBudget: detail.wakeBudget || wakeBudget(ship, at,
      ship.captain.wakePolicy.windowSeconds, ship.captain.wakePolicy.limits) } : {}),
    ...(detail.md1Budget ? { md1Budget: detail.md1Budget } : {}),
    ...(detail.inputs ? { inputs: detail.inputs } : {}),
    ...(changes.length ? { changes } : {}),
    ...(detail.rejectedWrites?.length ? { rejectedWrites: deps.clone(detail.rejectedWrites) } : {}),
    ...(detail.retarget ? { retarget: deps.clone(detail.retarget) } : {}),
    ...(detail.restoration ? { restoration: traceValue(detail.restoration) } : {}),
    ...(detail.stage ? { stage: deps.clone(detail.stage) } : {}),
    ...(fields.length > 8 ? { omittedOwners: fields.length - 8, omittedChanges: Math.max(0, fields.length - 8) } : {}) };
  const response = ship.captain.program?.responses?.find(r => r.id === id);
  if (response) {
    const input = detail.inputs || {}, facts = input.trigger || input.predicate || {};
    const reserve = response.when === "shield-low" && facts.shield === undefined ?
      deps.Orders.shieldReserve(ship, { shieldCapacity: deps.Primitives.SENSOR.shieldCapacity, ...detail.rules },
        response.shieldBasis) : null;
    const contact = input.contacts?.find(c => c.id === facts.value?.contact || c.id === facts.threat?.id);
    const evidenceAt = trigger === "incoming-beams" ? input.incoming?.lastAt ?? null :
      trigger === "damage" ? input.damage?.observed?.lastAt ?? null :
      trigger.startsWith("shield-") ? input.evaluatedAt ?? at :
      facts.evidenceAt ?? facts.measurementEpoch ?? contact?.measurementEpoch ?? contact?.epoch ?? null;
    row.receipt = { id, evaluatedAt: at, evidenceAt,
      condition: { type: trigger, value: facts.shield ?? reserve?.fraction ?? facts.value ?? facts.lossSinceLastFire ?? facts.hpLoss ??
          (trigger === "incoming-beams" ? input.incoming ?? null : null),
        threshold: response.shieldBelow ?? facts.threshold ?? response.minHpLoss ?? null,
        ...((facts.moduleId || reserve?.moduleId) ? { moduleId: facts.moduleId || reserve.moduleId } : {}),
        ...(response.shieldBasis ? { basis: response.shieldBasis } : {}) },
      decision: { status, reason: row.reason },
      chosenFields: ["applied", "partial", "restored", "resumed", "trigger-fired", "pending"].includes(status) ?
        fields.slice(0, 8).map(f => f.field) : [],
      ...(fields.length > 8 ? { omittedFields: fields.length - 8 } : {}),
      ...(detail.before ? { appliedFields: changes.map(c => c.field) } : {}),
      ...(detail.rejectedWrites?.length ? { rejected: deps.clone(detail.rejectedWrites) } : {}),
      ...(row.restoration ? { restoration: row.restoration } : {}) };
  }
  const previous = trace.entries.findLast(e => e.id === id);
  if (["skipped", "blocked", "suppressed", "fallback", "partial", "unresolved"].includes(status) && previous?.id === id &&
      previous.programRevision === row.programRevision &&
      previous.trigger === trigger && previous.status === status && previous.reason === row.reason &&
      deps.isDeepStrictEqual(previous.owners, owners) && deps.isDeepStrictEqual(previous.flightOwner, row.flightOwner) &&
      deps.isDeepStrictEqual(previous.rejectedWrites, row.rejectedWrites)) {
    const next = deps.retainTrace(deps.clone(row));
    trace.entries[trace.entries.lastIndexOf(previous)] = deps.retainTrace({ ...previous,
      lastAt: at, reviews: (previous.reviews || 1) + 1, latestInputs: next.inputs, latestClocks: next.clocks,
      ...(next.receipt ? { latestReceipt: next.receipt } : {}),
      ...(next.wakeBudget ? { latestWakeBudget: next.wakeBudget } : {}),
      ...(next.md1Budget ? { latestMd1Budget: next.md1Budget } : {}) });
    return false;
  }
  appendCaptainTrace(trace, deps.clone(row));
  return true;
}
function appendCaptainTrace(trace, row) {
  trace.entries.push(deps.retainTrace(row));
  if (trace.entries.length > 16) { trace.omitted += trace.entries.length - 16; trace.entries.splice(0, trace.entries.length - 16); }
}
function restorationFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([field, row]) => [field, {
    value: deps.clone(row.before), owner: deps.clone(row.beforeOwner), expectedValue: deps.clone(row.after), expectedOwner: deps.clone(row.afterOwner),
    restorable: row.before !== null || deps.nullableSettings.has(field),
  }]));
}
function ensure(ship) {
  ship.captain ||= { program: standingOrders(), revision: 0 };
  return ship.captain;
}
function topologyAuthority(ship, at, rules, { splitFrom, world } = {}) {
  deps.Reactions.admitHardware(ship, at, { newReceiver: !!splitFrom });
  const captain = ensure(ship), projected = deps.Orders.projectAuthority(captain.program, ship);
  if (!projected.changed && !splitFrom) {
    if (captain.topologyAuthority) {
      noteCaptainTrace(ship, at, "topology-authority", "hardware-restored", "re-admitted",
        "Current hardware supports the retained program; ordinary trigger/admission checks still apply.", {}, { rules });
      delete captain.topologyAuthority;
    }
    return null;
  }
  if (ship.authorityRevision !== undefined && (!Number.isSafeInteger(ship.authorityRevision) ||
      ship.authorityRevision < 0 || ship.authorityRevision === Number.MAX_SAFE_INTEGER))
    throw deps.fail("CAPTAIN_AUTHORITY_REVISION", "The ship authority revision is invalid or exhausted.");
  const source = splitFrom ? "split-default" : "topology-inherited";
  if (splitFrom) projected.program.authoritySource = source;
  if (splitFrom) captain.program = projected.program;
  const removed = new Set(projected.removedEntries.filter(row => row.kind === "responses").map(row => row.id));
  if (ship.flightLayers) for (const layer of ship.flightLayers.order.layers) {
    if (layer.ownerKind !== "flight-response" || !removed.has(layer.ownerId)) continue;
    deps.SystemCore.activeSystem().retireDoctrineMissions(ship, world, deps.flightResponse(ship, layer.ownerId), undefined, { retiredFlightRecovery: ctx.retiredFlightRecovery, recordFlightRecovery: ctx.recordFlightRecovery });
    noteCaptainTrace(ship, at, layer.ownerId, "hardware-changed", "cancelled",
      "Hardware no longer supports this response; its temporary flight was retired. Authored orders retained.", {}, { rules });
  }
  if (ship.authorityRevision !== undefined) ship.authorityRevision++;
  captain.topologyAuthority = { at, source, ...(splitFrom ? { splitFrom, inheritedFlightPermission: false } : {}),
    removedModes: projected.removedModes, removedSystems: projected.removedSystems,
    removedEntries: projected.removedEntries };
  const reason = splitFrom ? "Detached hull uses default captain authority; no parent departure permissions or responses inherited." :
    `Hardware-ineligible flight modes ${projected.removedModes.join(",") || "none"}, ` +
    `systems ${projected.removedSystems.join(",") || "none"}, responses/options ${projected.removedEntries.map(r => r.id).join(",") || "none"}; authored orders retained.`;
  noteCaptainTrace(ship, at, "topology-authority", "hardware-changed", "applied", reason, {}, { rules });
  return { ...captain.topologyAuthority, shipId: ship.id, reason,
    recovery: "Inspect effective-captain coverage; explicitly prune or retask, or restore hardware. Authored permissions and responses remain unchanged; ordinary admission still checks live hardware." };
}
function updateBriefing(program, briefing) {
  if (program.compiled) ctx.validateProgram(program);
  return deps.Commands.withCaptainBriefing(program, briefing);
}
function assign(ship, program, time = ship.captainReview?.time, rules) {
  ctx.validateProgram(program);
  assignProgramEdit(ship, { captain: program }, time, rules);
}
function assignProgramEdit(ship, group, time, rules) {
  const effective = deps.Commands.effectiveCaptainDirective(ship, group, time);
  installCaptainProgram(ship, effective, time, rules);
  if (effective.policyChanged || effective.briefingChanged)
    ship.captain.fleetDirective = { ...ship.captain.fleetDirective, program: deps.clone(effective.directive.program) };
  return effective.briefingChanged;
}
function retireProgramLayers(S, w, ship, doctrines, changed) {
  const remove = doctrines ? { ownerShipId: ship.id } : deps.MissionLedger.responseOwners(ship);
  S.retireDoctrineMissions(ship, w, remove, changed, { retiredFlightRecovery: ctx.retiredFlightRecovery, recordFlightRecovery: ctx.recordFlightRecovery });
}
function installCaptainProgram(ship, effective, time, rules, world) {
  const { program, directive, briefingChanged, policyChanged } = effective;
  const previous = ensure(ship);
  if (!policyChanged) {
    if (briefingChanged) {
      previous.program = deps.clone(program);
      previous.commandRevision = (previous.commandRevision || 0) + 1;
    }
    previous.revision = directive.revision;
    return;
  }
  const pending = deps.MissionLedger.flightResponse(ship);
  if (pending)
    noteCaptainTrace(ship, time, pending.ownerId,
      "program-replaced", "cancelled", "New captain program retires the temporary flight; inspect the effective flight.",
      {}, { rules, restoration: { cancelledBy: "program-replaced", recovery: "Preview and seal an explicit objective flight if still intended." } });
  if (ship.authorityRevision !== undefined &&
      !deps.isDeepStrictEqual(previous.program.authority, program.authority)) {
    if (!Number.isSafeInteger(ship.authorityRevision) || ship.authorityRevision < 0 ||
        ship.authorityRevision === Number.MAX_SAFE_INTEGER)
      throw deps.fail("CAPTAIN_AUTHORITY_REVISION", "The ship authority revision is invalid or exhausted.");
    ship.authorityRevision++;
  }
  if (previous.doctrineState || ship.captainReview?.responses || ship.flightLayers || ship.responseLayers)
    retireProgramLayers(deps.SystemCore.activeSystem(), world, ship, true);
  ship.captain = { ...(previous.lastDecision ? { lastDecision: previous.lastDecision } : {}),
    ...replacementDoctrineState(program, previous.doctrineState, time ?? 0),
    ...(previous.trace ? { trace: previous.trace } : {}),
    ...(previous.decisions ? { decisions: previous.decisions } : {}),
    ...(previous.flightRecovery && previous.flightRecovery.flightRevision === ship.flightRevision ?
      { flightRecovery: previous.flightRecovery } : {}),
    ...(previous.lastWakeAt !== undefined ? { lastWakeAt: previous.lastWakeAt } : {}),
    ...(previous.wakeLedger ? { wakeLedger: previous.wakeLedger, wakePolicy: previous.wakePolicy } : {}),
    ...(previous.md1Ledger ? { md1Ledger: previous.md1Ledger, md1Policy: previous.md1Policy } : {}),
    ...(previous.programOwner ? { programOwner: previous.programOwner } : {}),
    ...(program.responses.some(r => r.coldHunter) ? { hunterFireBaseline: ship.fireLedger?.lastFireAt ?? null } : {}),
    commandRevision: (previous.commandRevision || 0) + 1,
    ...(program.compiled ? { compilation: { status: "compiled", phase: "planning", id: program.compiled.id,
      options: program.watch?.options?.length || 0, wakes: program.watch?.wakeWhen?.length || 0 } } :
      program.mode === "hold" ? { compilation: { status: "held" } } : ctx.deterministicProgram(program) ? { compilation: { status: "deterministic", ...(program.preset ? { preset: program.preset } : {}) } } :
      program.orders !== standingOrders().orders ? { compilation: { status: "pending" } } : {}),
    ...(previous.pending ? { pending: previous.pending } : {}),
    program: deps.clone(program), revision: directive.revision, fleetDirective: previous.fleetDirective };
  if (ship.captain.program.doctrines) deps.Doctrine.validate(ship.captain.program);
  delete ship.captainReview;
}
function fleetOrders(ship, group, time, before, rules, effective, world) {
  const captain = ensure(ship);
  if (ship.patternSlot) deps.PatternLinks.commanderOverride(ship, group, effective.policyChanged);
  if (effective.policyChanged) captain.programOwner = { kind: group.shipIds.length > 1 ? "group" : "hull",
    shipIds: [...group.shipIds].sort(), at: time };
  captain.commandRevision = (captain.commandRevision || 0) + 1;
  captain.fleetDirective = deps.clone(effective.directive);
  noteSettings(ship, group, { kind: "commander", at: time });
  const editedSystems = new Set([...Object.keys(group.systems || {}), ...(group.resetModuleMissions || []),
    ...Object.keys(group.moduleMissions || {}).map(id => ship.inventory.find(m => m.id === id)?.type).filter(Boolean)]);
  for (const [id, state] of Object.entries(ship.captainReview?.responses || {})) {
    const suspension = state.schemaSuspension;
    const corrected = (suspension?.systems || []).filter(type => editedSystems.has(type));
    if (!corrected.length) continue;
    delete state.schemaSuspension;
    delete state.lastSkip;
    state.schemaRecovery = { at: time, systems: corrected, code: suspension.code,
      fields: suspension.issues.map(i => i.field), status: "recheck-next-trigger" };
    state.lastAttempt = { at: time, status: "re-admitted", reason: "commander-settings-changed" };
    noteCaptainTrace(ship, time, id, "schema-recovery", "re-admitted",
      `Commander edited ${corrected.join("+")}; ordinary admission rechecks the next qualifying trigger, without replacing the program.`,
      {}, { rules, inputs: deps.clone(state.schemaRecovery) });
  }
  if (group.systems?.sensor?.mode === "track" && group.systems.sensor.targetId &&
      !Object.hasOwn(group.systems.sensor, "groups")) {
    const owner = ship.systemOwners?.sensor?.groups, response = captain.program.responses?.find(r => r.id === owner?.id && r.ranging);
    const saved = response && deps.MissionLedger.responseExpiry(ship, response.id, world)?.audit?.hull?.sensor?.groups;
    if (ship.systems.sensor.groups?.length)
      ship.systemOwners.sensor.groups = { kind: "commander", source: "explicit-cue", at: time };
    if (saved?.beforeImplicit && owner.kind !== "commander") {
      const changes = { systems: { sensor: { groups: null } } }, priorGroups = traceFields(ship, changes);
      deps.SystemCore.activeSystem().retireDoctrineMissions(ship, world, deps.responseSelector(ship, response.id), undefined, { retiredFlightRecovery: ctx.retiredFlightRecovery, recordFlightRecovery: ctx.recordFlightRecovery });
      noteCaptainTrace(ship, time, "commander", "cue-precedence", "applied",
        "Explicit commander cue replaced the temporary ranging groups; independent original commander groups are not cleared.",
        changes, { rules, before: priorGroups, inputs: { evaluatedAt: time, responseId: response.id } });
    }
  }
  if (effective.policyChanged) {
    captain.installedAt = time;
    if (captain.compilation) Object.assign(captain.compilation, { at: time, revision: captain.revision });
  }
  if (group.flight || group.systems || group.moduleMissions || group.resetModuleMissions || effective.policyChanged)
    noteCaptainTrace(ship, time, "commander", "sealed-orders", "applied", effective.policyChanged ? "Commander installed captain program; explicit fields remain commander-owned." :
      "Commander replaced the named fields; unpatched orders and clocks retained.", group,
      { rules, before, inputs: { evaluatedAt: time, commandRevision: captain.commandRevision } });
}
function noteSettings(ship, orders, owner) {
  // A cleared override follows the hull default again; its previous owners no longer apply.
  for (const m of ship.inventory) if (orders.resetModuleMissions?.includes(m.type) ||
    ["laser", "shield", "sensor", "deceiver"].includes(m.type) && orders.moduleMissions?.[m.id] === null) delete m.missionOwners;
  if (orders.flight) ship.flightOwner = deps.clone(owner);
  for (const [type, patch] of Object.entries(orders.systems || {})) {
    if (type === "surfaceAvoidance") continue;
    for (const field of Object.keys(patch)) ((ship.systemOwners ||= {})[type] ||= {})[field] = deps.clone(owner);
    for (const m of ship.inventory.filter(m => m.type === type))
      for (const field of Object.keys(patch)) {
        // Arc settings inherited from the hull are not a per-module pointing assignment.
        if (owner.kind === "commander" && ["shield", "sensor", "deceiver"].includes(type) &&
            ["mode", "heading", "targetId", "width"].includes(field) && !Object.hasOwn(m.missionOwners || {}, field)) continue;
        (m.missionOwners ||= {})[field] = deps.clone(owner);
      }
    for (const group of patch.groups || [])
      for (const m of ship.inventory.filter(m => group.moduleIds?.includes(m.id)))
        for (const field of Object.keys(group).filter(k => !["id", "name", "moduleIds"].includes(k)))
          if (owner.kind !== "commander" || !["mode", "heading", "targetId", "width"].includes(field))
            (m.missionOwners ||= {})[field] = deps.clone(owner);
  }
  for (const [id, patch] of Object.entries(orders.moduleMissions || {})) {
    const m = ship.inventory.find(m => m.id === id);
    if (m) for (const field of Object.keys(patch || {})) (m.missionOwners ||= {})[field] = deps.clone(owner);
  }
}
function laserIntents(ship) {
  return new Map(ship.inventory.filter(m => m.type === "laser" && m.hp > 0).map(m => {
    const s = deps.Commands.moduleSettings(ship, m);
    return [m.id, { mode: s.mode || "auto", targets: [...(s.targetIds || (s.targetId ? [s.targetId] : []))] }];
  }));
}
function laserRetargets(before, ship, packet, at) {
  if (!before) return null;
  const grouped = [];
  for (const [moduleId, intent] of laserIntents(ship)) {
    const prior = before.get(moduleId);
    if (deps.isDeepStrictEqual(prior, intent)) continue;
    let entry = grouped.find(g => deps.isDeepStrictEqual(g.prior, prior) && deps.isDeepStrictEqual(g.intent, intent));
    if (!entry) {
      entry = { prior, intent, row: { modules: [], from: prior ? { mode: prior.mode,
        targets: prior.targets.slice(0, 4), omittedTargets: Math.max(0, prior.targets.length - 4) } : null, mode: intent.mode,
        targets: intent.targets.slice(0, 4).map(id => {
          const c = packet.contacts.find(c => c.id === id || c.aliases?.includes(id));
          const observedAt = c?.measurementEpoch ?? c?.measurement?.epoch ?? c?.provenance?.observedAt ?? c?.epoch;
          return { id, observedAt: observedAt ?? null,
            evidenceAgeSeconds: Number.isFinite(observedAt) && at >= observedAt ? deps.round3(at - observedAt) : null };
        }), omittedTargets: Math.max(0, intent.targets.length - 4) } };
      grouped.push(entry);
    }
    entry.row.modules.push(moduleId);
  }
  if (!grouped.length) return null;
  return { at, groups: grouped.slice(0, 8).map(({ row }) => ({ ...row,
    modules: row.modules.slice(0, 8), omittedModules: Math.max(0, row.modules.length - 8) })),
    omittedGroups: Math.max(0, grouped.length - 8) };
}
function ownModuleRecord(module, at) {
  const { overdriveExposure, nextSample, shieldUpdatedAt, missionLayers, taskLayers, syncedLaserLayers, captureNotice, ...record } = module;
  if (Number.isFinite(module.nextFire)) record.nextFire = Math.max(at, module.nextFire);
  return { ...record, alive: module.hp > 0 };
}
function ownCargoSlots(w, S, ship) {
  return S.carriedRelics(w, ship).map(({ moduleId, captureOrigin }) =>
    ({ moduleId, ...(captureOrigin ? { captureOrigin: { ...captureOrigin } } : {}) }));
}
function ownTerminalFlight(own, ship) {
  const plan = ship.interceptPlan, execution = plan?.execution;
  if (execution?.terminalReason) {
    const { terminalReason, endedAt, status, complete } = execution;
    own.interceptPlan = { startedAt: plan.startedAt, signature: plan.signature,
      execution: { terminalReason, endedAt, status, ...(complete && { complete }) } };
  }
  if (ship.translationFailure) own.translationFailure = { ...ship.translationFailure };
}
function surfaceObservation(w, S, ship, frame, at, flight = ship.flight) {
  const usesEvidence = f => f.mode === "sequence" ? f.legs.some(usesEvidence) : f.mode === "capture" || S.navigationUsesContacts(f);
  if (usesEvidence(flight) || usesEvidence(ship.flight) || ship.inventory.some(m => m.captureState?.flight))
    return observation(w, S, ship, frame, { at, scoped: true });
  const own = {};
  for (const key of ["id", "name", "side", "alive", "radius", "layer", "x", "y", "vx", "vy", "inventory", "systems", "flight",
    "flightProgress", "flightRevision", "flightOwner", "groupTopologyRevision", "authorityRevision",
    "shieldBank", "captureReceipts", "captureLegCompletion", "captureBinding", "captureCancellations", "captureTarget",
    "captureSince", "captureProgress", "friendlyArrival", "extraction", "docking"])
    if (ship[key] !== undefined) own[key] = ship[key];
  own.cargoSlots = ownCargoSlots(w, S, ship);
  own.cargoModules = own.cargoSlots.map(r => r.moduleId);
  ownTerminalFlight(own, ship);
  return { time: at, own, contacts: [], intelligence: { friendly: [] }, bodies: w.bodies,
    public: S.publicPlanningState(w, ship.side) };
}
function scalarReviewObservation(w, S, ship, frame, at, ownerById, bubbleCache) {
  const own = { cargoModules: S.carriedRelics(w, ship).map(r => r.moduleId) };
  const beams = deps.Reactions.incomingBeams(w, ship, { from: at - 60, at });
  if (beams) own.incomingBeams = beams;
  const picture = deps.Fleet.ensure(ship);
  const sideContacts = w.intel[ship.side].contacts;
  if (bubbleCache && !sideContacts.length && bubbleCache.has(picture)) {
    return { own, contacts: bubbleCache.get(picture), intelligence: { messages: picture.messages || [] } };
  }
  const owner = ownerById ? ownerById.get(ship.id) : deps.Combat.frameSettlement(frame).owners.find(q => q.id === ship.id);
  const raw = owner?.contacts || [];
  let contacts;
  if (bubbleCache && !sideContacts.length) {
    contacts = [];
    for (let i = 0; i < raw.length; i++) {
      const q = raw[i];
      if (!q.mergedInto) contacts.push(deps.Fleet.deliveredContact(ship, q));
    }
    deps.Combat.markBubbleScopedContacts(contacts);
  } else {
    contacts = raw.filter(q => !q.mergedInto).map(q => ({ ...deps.Fleet.deliveredContact(ship, q), ownerId: ship.id }));
    if (sideContacts.length) {
      const ids = new Set(contacts.map(q => q.id));
      for (const q of sideContacts) if (q.ownerId === ship.id && !ids.has(q.id)) contacts.push(q);
    }
  }
  const resolved = S.receiverCombatContacts(ship, contacts, at, 0, true);
  if (bubbleCache && !sideContacts.length) bubbleCache.set(picture, resolved);
  return { own, contacts: resolved, intelligence: { messages: picture.messages || [] } };
}
function observation(w, S, ship, frame, { at = w.time, reviewOnly = false, scoped = false } = {}) {
  const origin = frame ? w.engagement?.originTime || 0 : 0;
  const tracks = (frame?.contacts || w.tacticalFrame?.contacts || []).filter(c => c.ownerId === ship.id)
    .map(c => S.contactClock(c, frame ? origin : w.engagement?.originTime || 0));
  const ids = new Set(tracks.map(c => c.id));
  for (const c of w.intel[ship.side].contacts) if (c.ownerId === ship.id && !ids.has(c.id))
    tracks.push(scoped ? c : deps.clone(c));
  const exactFriendly = !reviewOnly;
  const intelligence = deps.Fleet.snapshot(ship, { reviewOnly, includeFriendly: !exactFriendly });
  if (intelligence.captureStatus?.length) intelligence.captureMembers = deps.Fleet.receiverMembers(w, ship);
  if (exactFriendly) intelligence.friendly = deps.Fleet.friendlyFrame(w, ship, at);
  let contacts = tracks.map(deps.Fleet.contact);
  for (const c of intelligence.contacts) {
    const old = contacts.find(p => p.id === c.id);
    if (!old) contacts.push(Object.isFrozen(c) ? { ...c } : c);
    else if ((old.epoch ?? -Infinity) <= (c.epoch ?? -Infinity)) Object.assign(old, c);
  }
  contacts = S.receiverCombatContacts(ship, contacts, at, frame ? origin : 0, true);
  if (reviewOnly) return { contacts, intelligence, own: { cargoModules: S.carriedRelics(w, ship).map(r => r.moduleId) } };
  contacts = contacts.map(c => deps.Fleet.playerContact({ ...c, ownerId: ship.id }, at));
  const own = {};
  for (const key of ["id", "name", "side", "radius", "layer", "x", "y", "vx", "vy", "inventory", "systems", "flight",
    "flightProgress", "flightRevision", "flightOwner", "groupTopologyRevision", "authorityRevision",
    "shieldBank", "captureReceipts", "captureLegCompletion", "captureBinding", "captureCancellations", "captureTarget",
    "captureSince", "captureProgress", "friendlyArrival", "extraction", "docking", "fireControl", "fireLedger", "systemOwners"])
    if (ship[key] !== undefined) own[key] = scoped ? ship[key] : deps.clone(ship[key]);
  own.sensorHealth = deps.Fleet.sensorHealth(ship, at);
  own.fireControl = deps.FireControlFeedback.playerReport({ time: at, turnReport: w.turnReport }, ship);
  const standingCues = S.standingCueOrders?.(ship);
  if (standingCues) own.standingCues = standingCues;
  if (own.inventory) own.inventory = own.inventory.map(module => ownModuleRecord(module, at));
  own.cargoSlots = ownCargoSlots(w, S, ship);
  own.cargoModules = own.cargoSlots.map(r => r.moduleId);
  if (ship.flightLayers) own.flightTemporarilyAmended = true;
  ownTerminalFlight(own, ship);
  if (ship.docking) own.docking = Object.fromEntries(["kind", "targetId", "startedAt", "since", "dwell", "status", "reason"]
    .filter(k => ship.docking[k] !== undefined).map(k => [k, ship.docking[k]]));
  own.mass = S.mass(ship); own.acceleration = S.acceleration(ship);
  if (ship.captain?.doctrineState) own.doctrineState = deps.clone(Object.fromEntries(
    ["active", "switchedAt", "lastAt", "error"].filter(k => ship.captain.doctrineState[k] !== undefined)
      .map(k => [k, ship.captain.doctrineState[k]])));
  if (ship.captain?.program?.responses?.some(r => r.coldHunter)) {
    own.captainInstalledAt = ship.captain.installedAt ?? ship.captain.fleetDirective?.issuedAt ?? 0;
    own.hunterFireBaseline = ship.captain.hunterFireBaseline ?? null;
  }
  own.officerRouting = routingStatus(ship);
  if (ship.patternSlot) own.pattern = deps.PatternLinks.view(ship);
  if (w.strikes && !reviewOnly) {
    const strike = deps.StrikePlans.facet(w, ship);
    if (strike) own.pattern = { ...own.pattern, strike };
  }
  if (ship.captain?.wakeLedger) own.captainWakeBudget = wakeBudget(ship, at,
    ship.captain.wakePolicy.windowSeconds, ship.captain.wakePolicy.limits);
  if (ship.captain?.md1Ledger) own.captainMd1Budget = retainedMd1Budget(ship);
  const flightRecovery = deps.flightRecoveryStatus(ship);
  if (flightRecovery) own.flightRecovery = scoped ? flightRecovery : deps.clone(flightRecovery);
  if (ship.captain?.trace) own.captainTrace = deps.traceView(ship.captain.trace);
  own.captainClocks = deps.Orders.clocks(ship, at, ship.captain?.program, ship.captainReview, S.rulesFor(w));
  const beams = deps.Reactions.incomingBeams(w, ship, { from: at - 60, at });
  if (beams) own.incomingBeams = beams;
  const optionFireControl = {}, watch = ship.captain?.program?.watch;
  if ((watch || ship.captain?.program?.responses?.some(r => r.laneClearance || r.fireQuality || r.coldHunter)) && own.inventory.some(m => m.type === "laser" && m.hp > 0)) {
    const local = contacts.map(c => ({ ...c, ownerId: ship.id }));
    const standard = watch?.options?.some(o => o.action?.verb === "weapons-free");
    const memo = {}, forecast = (contact, patch, moduleId, orders) => S.observedFireControl({ ...w, time: at }, ship, contact, local, patch, moduleId, orders, memo);
    for (const contact of contacts) {
      contact.fireControl = forecast(contact);
      if (standard) {
        const fc = own.inventory.filter(m => m.type === "laser" && m.hp > 0)
          .every(m => (m.mission || own.systems.laser).firePolicy === "standard") ? contact.fireControl :
          forecast(contact, { firePolicy: "standard" });
        contact.fireControlByPolicy = { standard: { eligible: fc.eligible, reasons: fc.reasons } };
      }
    }
    for (const option of watch?.options || []) {
      const change = option.change;
      const patches = [...(change?.systems?.laser ? [["system", change.systems.laser]] : []),
        ...Object.entries(change?.moduleMissions || {}).filter(([id, patch]) => patch &&
          own.inventory.some(m => m.id === id && m.hp > 0 && m.type === "laser"))];
      for (const [id, patch] of patches) {
        const targets = patch.targetIds || (patch.targetId ? [patch.targetId] : null), reasons = new Set();
        let eligible = false;
        for (const contact of contacts.filter(c => !targets || targets.includes(c.id))) {
          const fc = forecast(contact, {}, id === "system" ? undefined : id, change);
          fc.reasons.forEach(reason => reasons.add(reason));
          if (fc.eligible) { eligible = true; break; }
        }
        (optionFireControl[option.id] ||= {})[id] = { eligible, reasons: [...reasons].sort() };
      }
    }
  }
  const directive = ship.captain?.fleetDirective ||
    { program: ship.captain?.program || standingOrders(), flight: ship.flight, systems: ship.systems };
  const planning = S.publicPlanningState(w, ship.side);
  const publicView = { ...planning,
    relicScore: planning.objectives.score,
    flightFields: S.flightFields,
    layerScales: S.Space.SCALES,
    gateways: deps.publicGateways(S, w) };
  const out = { time: at, ...(w.signalPropagation ? { signalPropagation: w.signalPropagation } : {}),
    ...(w.signalStrategy ? { signalStrategy: w.signalStrategy } : {}),
    own, contacts, intelligence,
    ...(Object.keys(optionFireControl).length ? { optionFireControl } : {}),
    fleetDirective: scoped ? { ...directive } : deps.clone(directive),
    bodies: w.bodies.map(body => ({ ...(scoped ? body : S.clone(body)), ...S.bodyPose(w.bodies, body.id, at) })),
    public: scoped ? publicView : deps.clone(publicView),
    knowledge: "Own hardware, original fleet directive, public ephemerides and ALL intelligence delivered to this receiver, including allied reports. " +
      "All same-side hull kinematics and ended state are exact at this epoch, across layers; allied module health is not shared. No undelivered enemy intelligence or hidden world." };
  // The surface forecast runs here on own
  // hardware and only its verdict enters the packet.
  const optionSafety = {};
  for (const option of watch?.options || []) {
    const legs = [option.change?.flight, ...(option.change?.separations || []).map(s => s.orders?.flight)]
      .filter(Boolean).flatMap(f => f.mode === "sequence" ? f.legs : [f]);
    if (!legs.some(l => l?.mode === "evasive")) continue;
    try { deps.Safety.flightExposure(out,
      { mode: "admission", orders: option.change, own: ship });
      optionSafety[option.id] = { clear: true }; }
    catch (error) {
      if (error.code !== "CAPTAIN_SURFACE_SAFETY") throw error;
      optionSafety[option.id] = { clear: false, reason: error.bindingReason };
    }
  }
  if (Object.keys(optionSafety).length) out.optionSafety = optionSafety;
  return out;
}
function settingTargets(ship, orders) {
  const live = (ship.inventory || []).filter(m => m.hp > 0);
  const types = [...new Set([...Object.keys(orders.systems || {}), ...(orders.resetModuleMissions || [])])].filter(t => ship.systems?.[t]);
  const ids = [...new Set([...live.filter(m => types.includes(m.type)).map(m => m.id), ...Object.keys(orders.moduleMissions || {})])]
    .filter(id => { const m = live.find(x => x.id === id); return m && ["laser", "shield"].includes(m.type) && ship.systems?.[m.type]; });
  return { types, ids };
}
function settingState(ship, { types, ids }) {
  const hull = {}, modules = {};
  for (const type of types) if (ship.systems?.[type])
    hull[type] = { values: deps.clone(ship.systems[type]), owners: deps.clone(ship.systemOwners?.[type] || {}),
      ...(["sensor", "deceiver"].includes(type) && ship.systems[type].groups === undefined ?
        { implicitGroups: deps.Combat.taskGroups({ modules: ship.inventory, orders: ship.systems }, type)
          .map(g => ({ ...deps.clone(g), ...(type === "sensor" ? { policy: g.policy || "coverage",
            focusWidth: g.focusWidth ?? Math.min(Math.PI, g.width, deps.Primitives.SENSOR.targeterWidth) } : {}) })) } : {}),
      ...(["sensor", "deceiver"].includes(type) ? { moduleOwners: Object.fromEntries(
        (ship.inventory || []).filter(m => m.type === type && m.hp > 0).map(m => [m.id, deps.clone(m.missionOwners || {})])) } : {}) };
  for (const id of ids) {
    const m = ship.inventory.find(x => x.id === id && x.hp > 0);
    if (m && ship.systems?.[m.type]) modules[id] = { type: m.type, values: deps.clone(m.mission ?? ship.systems[m.type]), owners: deps.clone(m.missionOwners || {}) };
  }
  return { hull, modules };
}
function fieldChanges(before, after, patched) {
  const out = {};
  for (const field of new Set([...Object.keys(before.values), ...Object.keys(after.values), ...patched])) {
    if (!patched.includes(field) && deps.sameValue(before.values[field], after.values[field])) continue;
    out[field] = { before: before.values[field] ?? null, beforeOwner: before.owners[field] ?? null,
      after: after.values[field] ?? null, afterOwner: after.owners[field] ?? null };
  }
  return out;
}
function preResponseRecord(before, after, orders) {
  const record = { stack: true, hull: {}, modules: {} };
  for (const [type, b] of Object.entries(before.hull)) if (after.hull[type]) {
    const fields = fieldChanges(b, after.hull[type], Object.keys(orders.systems?.[type] || {}));
    if (fields.groups) {
      if (b.implicitGroups) fields.groups.beforeImplicit = true;
      if (fields.groups.before === null) fields.groups.before = deps.clone(b.implicitGroups || []);
      if (b.moduleOwners) fields.groups.moduleOwners = b.moduleOwners;
    }
    if (Object.keys(fields).length) record.hull[type] = fields;
  }
  for (const [id, b] of Object.entries(before.modules)) if (after.modules[id]) {
    const fields = fieldChanges(b, after.modules[id], [...Object.keys(orders.systems?.[b.type] || {}), ...Object.keys(orders.moduleMissions?.[id] || {})]);
    if (Object.keys(fields).length) record.modules[id] = { type: b.type, fields };
  }
  return record;
}
function preResponseRestore(S, ship, id, record) {
  const remove = deps.responseSelector(ship, id);
  const plan = S.planDoctrineMissions(ship, {}, { remove });
  const orders = {}, owners = { hull: {}, modules: {} }, kept = [], skipped = [];
  const skip = path => {
    kept.push(path);
    skipped.push({ field: path, reason: "owner-changed" });
  };
  for (const [type, fields] of Object.entries(record?.hull || {}))
    for (const [field, change] of Object.entries(fields)) {
      if (ship.systemOwners?.[type]?.[field]?.id !== id || field === "groups" &&
          change.after?.some(task => task.moduleIds.some(moduleId => !ship.inventory.some(m => m.id === moduleId))))
        skip(`hull.${type}.${field}`);
    }
  const delta = (before, next, owners, afterOwners) => {
    const patch = {};
    for (const field of new Set([...Object.keys(before), ...Object.keys(next)])) {
      if (deps.sameValue(before[field], next[field])) continue;
      if (next[field] !== undefined || deps.nullableSettings.has(field)) patch[field] = deps.clone(next[field] ?? null);
      if (field === "groups" && next.groups === undefined) patch.groups = [];
      owners[field] = afterOwners[field] ?? null;
    }
    return patch;
  };
  for (const [type, row] of Object.entries(plan.hull)) {
    const fields = {}, patch = delta(ship.systems[type], row.next, fields, row.owners);
    for (const [field, owner] of Object.entries(row.owners))
      if (owner?.id && owner.id !== id && owner.kind !== "commander" && deps.sameValue(ship.systems[type][field], row.next[field]))
        skip(`hull.${type}.${field}`);
    if (patch.groups?.length === 0) patch.groups = deps.Combat.taskGroups(
      { modules: ship.inventory, orders: { [type]: row.next } }, type)
      .map(g => ({ ...g, schedule: g.schedule || { period: 2, duty: type === "sensor" ? .85 : 1, phase: 0 },
        ...(type === "sensor" ? { policy: g.policy || "coverage", focusWidth: g.focusWidth ?? Math.min(g.width, .7) } : {}) }));
    if (Object.keys(patch).length) (orders.systems ||= {})[type] = patch;
    if (Object.keys(fields).length) owners.hull[type] = fields;
  }
  for (const m of ship.inventory.filter(m => m.hp > 0 && ["laser", "shield"].includes(m.type))) {
    const current = m.mission ?? ship.systems[m.type], row = plan.modules.get(m), fields = {};
    const next = row?.next ?? current, patch = delta(current, next, fields, row?.owners || {});
    for (const field of Object.keys(record?.modules?.[m.id]?.fields || {}))
      if (m.missionOwners?.[field]?.id !== id) skip(`${m.id}.${field}`);
    for (const field of Object.keys(orders.systems?.[m.type] || {}))
      if (!Object.hasOwn(patch, field) && !deps.sameValue(next[field], orders.systems[m.type][field]))
        patch[field] = deps.clone(next[field] ?? null);
    if (Object.keys(patch).length) (orders.moduleMissions ||= {})[m.id] = patch;
    if (Object.keys(fields).length) owners.modules[m.id] = fields;
  }
  for (const moduleId of Object.keys(record?.modules || {})) if (!ship.inventory.some(m => m.id === moduleId && m.hp > 0))
    skipped.push({ field: moduleId, reason: "module-not-operational-or-owned" });
  return { orders, owners, kept: [...new Set(kept)], skipped, remove };
}
function effectiveTransition(ship, before, S, w, packet, action) {
  const afterState = settingState(ship, { types: Object.keys(before.hull), ids: Object.keys(before.modules) });
  const changes = [...Object.entries(before.hull).map(([id, row]) => [row, afterState.hull[id]]),
    ...Object.entries(before.modules).map(([id, row]) => [row, afterState.modules[id]])];
  const writeEffect = changes.some(([b, a]) => !a || !deps.isDeepStrictEqual(b.values, a.values)) ? "changed" : "no-op";
  const affected = settingState(ship, { types: [], ids: Object.keys(before.modules) }).modules;
  const posture = row => ({ enabled: row.values.enabled ?? true,
    ...(row.type === "shield" ? { strategy: row.values.strategy } : {}),
    owner: Object.fromEntries(["enabled", ...(row.type === "shield" ? ["strategy"] : [])]
      .map(field => [field, row.owners[field] || null])) });
  const modules = Object.entries(before.modules).map(([id, row]) => ({ moduleId: id,
    before: posture(row), after: affected[id] ? posture(affected[id]) : null }));
  const lasers = ship.inventory.filter(m => m.hp > 0 && m.type === "laser");
  const enabled = lasers.filter(m => (m.mission || ship.systems.laser).enabled !== false).length;
  const reasons = new Set(enabled < lasers.length ? ["disabled"] : []);
  const tracks = packet.contacts.filter(c => c.kind === "track");
  if (enabled && !tracks.length) reasons.add("awaiting-delivered-track");
  if (enabled && tracks.length) {
    const local = { ...w, time: packet.time };
    const forecasts = tracks.map(c => S.observedFireControl(local, ship, c, packet.contacts, {}, undefined, {}));
    if (!forecasts.some(f => f.eligible)) for (const f of forecasts) for (const reason of f.reasons) reasons.add(reason);
  }
  return { at: packet.time, writeEffect, modules, skipped: action?.restorationSkipped || [],
    firingGate: { enabled, operational: lasers.length, reasons: [...reasons].sort() } };
}
function stagedResult(entry, orders, revisions) {
  const fields = [...(orders.flight ? ["flight"] : []),
    ...Object.entries(orders.systems || {}).flatMap(([type, patch]) => Object.keys(patch).map(field => `systems.${type}.${field}`)),
    ...Object.entries(orders.moduleMissions || {}).flatMap(([id, patch]) => Object.keys(patch || {}).map(field => `modules.${id}.${field}`)),
    ...(orders.captain ? ["captain.program"] : [])];
  return { status: "recorded-not-applied", decisionAt: entry.time, applyAt: entry.thinking.applyAt,
    trigger: (entry.routing?.wakeConditions || []).slice(0, 4).map(c => c.id),
    fields: fields.slice(0, 12), omittedFields: Math.max(0, fields.length - 12),
    expectedRevisions: deps.clone(revisions),
    restoration: "No owner change before application. Any newer commander order supersedes the entire delayed result; ordinary field-level restore applies only after an accepted write." };
}
function attentionChanged(ship, entry, at, failedWake) {
  const id = entry.attemptedDecision?.actionId || entry.decision?.actionId || "captain";
  const attention = ["fallback", "partial", "unresolved"].includes(entry.status);
  const rows = ship.captain.attentionEpisodes;
  if (!attention) {
    if (rows) ship.captain.attentionEpisodes = rows.filter(row => row.id !== id);
    return true;
  }
  const key = deps.hash([ship.captain.revision, entry.status, entry.error?.code, entry.error?.cause, entry.error?.recovery, failedWake,
    (entry.error?.issues || []).map(i => [i.code, i.path || i.field, i.terminalReason])]);
  const old = rows?.find(row => row.id === id);
  if (old?.key === key) { old.lastAt = at; old.occurrences++; return false; }
  ship.captain.attentionEpisodes = [...(rows || []).filter(row => row.id !== id),
    { id, key, firstAt: at, lastAt: at, occurrences: 1 }].slice(-16);
  return true;
}
function pendingStatus(ship, pending, phase) {
  const r = pending?.revisions;
  if (!r) return { status: "unassessed", reason: "source-revision-pins-unavailable" };
  const reason = !ship.alive || !ship.inventory.some(m => m.hp > 0) ? "hull-unavailable" :
    phase === "complete" ? "match-complete" :
    r.command !== (ship.captain.commandRevision || 0) ? "newer-commander-order" :
    r.captain !== ship.captain.revision ? "program-changed" :
    r.amendments !== (ship.captain.amendments?.length || 0) ? "newer-standing-order" :
    r.flight !== (ship.flightRevision || 0) ? "flight-changed" :
    r.hardware !== deps.hash(ship.inventory.map(m => [m.id, m.hp])) ? "hardware-changed" :
    r.topology !== (ship.groupTopologyRevision || 0) || r.authority !== (ship.authorityRevision || 0) ?
      "hull-or-authority-changed" : null;
  return { status: reason ? "superseded-awaiting-rejection" : "recorded-not-applied", reason,
    decisionAt: pending.entry?.time ?? null, applyAt: pending.applyAt ?? null };
}
function restorationAlert(w, S, ship, at, id, record, audit) {
  const disabled = Object.entries(record?.modules || {}).some(([moduleId, row]) =>
    row.type === "laser" && row.fields.enabled?.before === true &&
    ship.inventory.some(m => m.id === moduleId && m.hp > 0 && (m.mission || ship.systems.laser).enabled === false));
  if (!disabled) return;
  const recovery = "Inspect officers defence; review module owners, then explicitly reset or retask the disabled laser missions.";
  audit.alert = "CAPTAIN_RESTORATION_DISABLED";
  S.record(w, "captain-attention", { side: ship.side, shipId: ship.id, at, time: at,
    status: "blocked", error: audit.alert, recovery,
    activity: { source: "restoration", id, officer: "core",
      reason: "Intended firing posture remains disabled after recovery.",
      trigger: { firingGate: audit.firingGate, recovery } } });
}
function commanderMissionTransition(w, S, ship, apply) {
  const owners = deps.MissionLedger.issued(w, ship);
  let candidates;
  if (owners) for (const owner of owners.values()) {
    if (owner.ownerKind !== "response") continue;
    const record = owner.expiry.audit;
    if (record && Object.values(record.modules).some(row =>
      row.type === "laser" && row.fields.enabled?.before === true))
      (candidates ||= []).push({ owner, before: settingState(ship, { types: [], ids: Object.keys(record.modules) }) });
  }
  apply();
  if (!candidates) return;
  for (const { owner, before } of candidates) {
    if (deps.MissionLedger.responseExpiry(ship, owner.ownerId, w)) continue;
    const record = owner.expiry.audit, at = w.time;
    const skipped = Object.entries(record.modules).flatMap(([id, row]) =>
      Object.keys(row.fields).map(field => ({ field: `${id}.${field}`, reason: "owner-changed" })));
    const view = observation(w, S, ship, null, { scoped: true });
    const audit = effectiveTransition(ship, before, S, w, view, { restorationSkipped: skipped });
    restorationAlert(w, S, ship, at, owner.ownerId, record, audit);
    const last = ship.captainReview?.responses?.[owner.ownerId];
    if (last) last.effectiveTransition = audit;
  }
}
function doctrineReceiver(w, S, ship, program, at) {
  const own = Object.create(ship);
  Object.defineProperties(own,{
    layer:{value:S.Space.layer(ship)},mass:{get:()=>S.mass(ship)},acceleration:{get:()=>S.acceleration(ship)},
    cargoModules:{get:()=>S.carriedRelics(w,ship).map(r=>r.moduleId)},
    incomingBeams:{get:()=>deps.Reactions.incomingBeams(w,ship,{from:at-60,at})},
  });
  let contacts, friendly, bodies;
  return { time:at, own, standingOrders:program, pattern:ship.patternSlot,
    patternContact(id) {
      const q = deps.Fleet.contactOf(ship, id);
      return q && deps.Fleet.deliveredContact(ship, q);
    },
    get contacts() { return contacts ||= deps.Fleet.receiverContacts(ship); },
    get bodies() { return bodies ||= w.bodies.map(b=>({...b,...S.bodyPose(w.bodies,b.id,at)})); },
    public:{rules:S.rulesFor(w),get publicRelicSites(){return S.publicRelicSites(w);}},
    intelligence:{get friendly(){return friendly ||= deps.Fleet.friendlyFrame(w,ship,at);}},
  };
}
function doctrineOrders(S, ship, state, patch, at) {
  const missionPlan = S.planDoctrineMissions(ship, patch, S.doctrineOperation(ship, at));
  const orders = { ...patch };
  if (patch.flight && deps.isDeepStrictEqual(patch.flight, state.lastPatch?.flight))
    delete orders.flight;
  const flightPlan = !patch.flight && deps.MissionLedger.has(ship.flightLayers, missionPlan.operation.remove) ?
    S.planMissionFlight(ship, { remove: missionPlan.operation.remove }) : undefined;
  const flightRestore = flightPlan?.next.order.flight !== ship.flight ? flightPlan?.next.order : undefined;
  if (flightRestore) orders.flight = deps.resumeOrder(flightRestore.flight);
  return { orders, missionPlan, flightRestore, flightPlan };
}
function resetDoctrineLogs(state) {
  // Keep the hull's turn quota across switches; the new doctrine has no prior messages.
  if (state.logState) state.logState = { ...state.logState, lastByKey: {}, lastEmitAt: null };
}
function replacementDoctrineState(program, previous, at) {
  if (!program.doctrines && !previous?.logState) return {};
  const doctrineState = { ...(program.doctrines ? { active: program.doctrine, switchedAt: at } : {}),
    ...(previous?.logState ? { logState: previous.logState } : {}) };
  resetDoctrineLogs(doctrineState);
  return { doctrineState };
}
function recordDoctrineLogs(w, S, ship, state, definition, at, logs, application) {
  if (!logs.length || deps.Doctrine.evaluationMode(w) !== "active") return;
  const ledger = state.logState ||= { turn: w.turn, windowCount: 0, windowSuppressed: 0, lastByKey: {}, lastEmitAt: null };
  const changedOrders = Boolean(application);
  for (const { key, message } of logs) {
    const previous = Object.hasOwn(ledger.lastByKey, key) ? ledger.lastByKey[key] : null;
    if (previous?.message === message && at - previous.at < 300) continue;
    if (previous && at - previous.at < 30 && !changedOrders) continue;
    if (ledger.lastEmitAt != null && at - ledger.lastEmitAt < 5 && !changedOrders) continue;
    if (ledger.windowCount >= 6) { ledger.windowSuppressed++; continue; }
    if (!previous) {
      const keys = Object.keys(ledger.lastByKey);
      if (keys.length >= 16) {
        let oldest = keys[0];
        for (const candidate of keys) if (ledger.lastByKey[candidate].at < ledger.lastByKey[oldest].at) oldest = candidate;
        delete ledger.lastByKey[oldest];
      }
    }
    // Log keys are free text, including names inherited from Object.prototype.
    Object.defineProperty(ledger.lastByKey, key, { value: { message, at }, enumerable: true, writable: true, configurable: true });
    ledger.windowCount++;
    ledger.lastEmitAt = at;
    const orders = application?.orders;
    const appliedSummary = orders && ([orders.flight && `flight:${orders.flight.mode}`,
      ...Object.keys(orders.systems || {}).map(type => `systems:${type}`),
      orders.moduleMissions && "moduleMissions", orders.resetModuleMissions && "resetModuleMissions"]
      .filter(Boolean).join(",") || "restored prior settings");
    const activity = { source: "doctrine:log", id: definition.id, officer: "core", reason: message,
      ...(key !== message ? { key } : {}), ...(appliedSummary ? { applied: appliedSummary } : {}) };
    S.record(w, "captain-doctrine-log", { side: ship.side, shipId: ship.id, at, time: at, doctrineId: definition.id,
      key, message, changedOrders, activity });
    const priorTrace = ship.captain.trace || { entries: [], omitted: 0 };
    const trace = ship.captain.trace = { ...priorTrace, entries: priorTrace.entries.slice() };
    appendCaptainTrace(trace, { at, source: activity.source, doctrineId: definition.id, key, reason: message,
      changedOrders, programRevision: ship.captain.revision, ...(appliedSummary ? { applied: appliedSummary } : {}) });
  }
}
function doctrineAction(w, S, ship, program, at, changed) {
  const state = ship.captain.doctrineState ||= { active: program.doctrine, switchedAt: at };
  if (state.active === undefined) Object.assign(state, { active: program.doctrine, switchedAt: at });
  if (state.logState && state.logState.turn !== w.turn && deps.Doctrine.evaluationMode(w) === "active")
    Object.assign(state.logState, { turn: w.turn, windowCount: 0, windowSuppressed: 0 });
  if (ship.patternSlot?.link) {
    const posture = deps.PatternLinks.posture(ship), next = deps.Orders.patternDoctrine(program, state, posture, at);
    if (next !== state.active) {
      resetDoctrineLogs(state);
      Object.assign(state, { active: next, switchedAt: at, needsReview: true, linkPosture: !!posture });
    }
  }
  const definition = program.doctrines.find(d => d.id === state.active) || program.doctrines[0];
  const evidenceRevision = deps.Fleet.ensure(ship).evidenceRevision || 0;
  const sameAuthority = deps.isDeepStrictEqual(state.validatedAuthority, program.authority);
  const hardware = state.failedHardware ?? state.memo?.hardware;
  const hardwareChanged = !hardware || hardware.length !== ship.inventory.length*2 ||
    ship.inventory.some((m,i)=>hardware[i*2]!==m.id || hardware[i*2+1]!==m.hp);
  const patternRevision = ship.patternSlot?.revision;
  const flightLocked = deps.Commands.captainFlightLocked(ship, at);
  const material = (state.memo?.reads.pattern && state.memo.patternRevision !== patternRevision) ||
    state.memo?.commandRevision !== ship.captain.commandRevision ||
    state.memo?.evidenceRevision !== evidenceRevision || state.memo?.flightLocked !== flightLocked || hardwareChanged || !sameAuthority;
  const checkedAt = state.checkedAt ?? state.lastAt ?? -Infinity;
  if (!state.needsReview && !hardwareChanged && (at < checkedAt + 1 - 1e-8 ||
      !material && at < checkedAt + program.reviewSeconds - 1e-8)) return;
  state.checkedAt = at;
  const receiver = doctrineReceiver(w,S,ship,program,at);
  const memo = state.memo;
  const selector = { ownerKind: "doctrine", ownerShipId: ship.id };
  if (hardwareChanged && memo && deps.MissionLedger.issued(w, ship)?.has(`doctrine:${state.active}`)) {
    try {
      deps.Doctrine.checkModules(state.lastPatch || {}, receiver);
      S.validateReflexSystems(w, ship, state.lastPatch || {});
      const installed = ship.flightLayers?.order.layers.find(layer => layer.ownerKind === "doctrine");
      if (installed) ctx.checkFlightExposure(w, S, ship, "continuation", installed.value);
    } catch (error) {
      if (error.code !== "INVALID_COMMAND" && !String(error.code || "").startsWith("CAPTAIN_")) throw error;
      S.retireDoctrineMissions(ship, w, selector, changed());
      delete state.lastPatch;
      state.needsReview = true;
    }
  }
  if (!state.needsReview && !state.error && sameAuthority && memo?.commandRevision === ship.captain.commandRevision &&
      memo?.flightLocked === flightLocked &&
      deps.isDeepStrictEqual(memo.inputs,deps.Doctrine.inputs(receiver,memo.reads))) {
    memo.evidenceRevision = evidenceRevision;
    memo.hardware = ship.inventory.flatMap(m=>[m.id,m.hp]);
    return;
  }
  state.lastAt = at; delete state.needsReview;
  let application, admitted;
  const result = deps.Doctrine.run(definition, receiver, state, output => {
    let patch = ship.patternSlot?.link ? deps.PatternLinks.restrict(ship, output) : output;
    if (patch.flight && flightLocked) {
      const { flight, ...systems } = patch;
      patch = systems;
      if (state.lockSuppressedRevision !== (ship.flightRevision ?? 0)) {
        state.lockSuppressedRevision = ship.flightRevision ?? 0;
        S.record(w, "captain-rule-suppressed", { side: ship.side, shipId: ship.id, at, time: at, status: "suppressed",
          activity: { source: "doctrine:flight", id: definition.id, officer: "core", reason: "captain-flight-locked" } });
      }
    }
    admitted = patch;
    const unchanged = deps.isDeepStrictEqual(patch,state.lastPatch);
    if (sameAuthority && unchanged) return;
    if (Object.keys(patch).length) {
      deps.Doctrine.checkModules(patch,receiver);
      ctx.validateOrders(patch);
      ctx.checkSurfaceAuthority(patch, receiver);
      const authority = program.authority;
      if (Object.keys(patch.systems || {}).some(type=>type !== "surfaceAvoidance" && !authority.systems.includes(type)) ||
          patch.flight && (authority.evasion || !authority.flightModes.includes(patch.flight.mode) ||
            patch.flight.mode==="sequence" && patch.flight.legs.some(leg=>!authority.flightModes.includes(leg.mode))))
        throw Object.assign(deps.fail("CAPTAIN_AUTHORITY","Request authority for the named patch fields or retain standing orders."),{field:"authority"});
      ctx.checkModuleAuthority(patch,receiver);
    }
    if (unchanged) return;
    application = doctrineOrders(S, ship, state, patch, at);
    S.validateReflexSystems(w,ship,application.orders,application.missionPlan);
    if (application.orders.flight) {
      if (application.flightRestore) {
        const recovery = ctx.retiredFlightRecovery(w, S, ship, application.flightRestore);
        if (recovery) {
          application.recovery = recovery;
          application.orders.flight = recovery.flight;
          return;
        }
      }
      const { flight, ...systems } = application.orders;
      const admit = orders => S.validateCommands(w,ship.side,ctx.commandFor(ship.id,orders),
        {assess:false,diagnostics:false,temporaryMissions:true});
      if (application.flightRestore) admit(systems);
      else deps.Safety.flightExposure(observation(w, S, ship, null, { scoped: true }),
        { mode: "admission", own: ship, flight, validate: () => admit(application.orders) });
    }
  });
  if (result.error) {
    if (hardwareChanged) state.failedHardware = ship.inventory.flatMap(m => [m.id, m.hp]);
    const repeated = deps.isDeepStrictEqual(state.error,result.error);
    state.error = result.error;
    if (!repeated) state.errorAt = at;
    if (!repeated) S.record(w, "captain-attention", { side: ship.side, shipId: ship.id, time: at, at, status: "fallback",
      error: result.error.code, diagnostic: result.error, recovery: result.error.recovery,
      activity: { source: "doctrine", id: definition.id, officer: "core", reason: result.error.message,
        trigger: result.error } });
    return null;
  }
  delete state.error;
  delete state.errorAt;
  delete state.failedHardware;
  if (!sameAuthority) state.validatedAuthority = deps.clone(program.authority);
  state.memo = { commandRevision:ship.captain.commandRevision, flightLocked,
    evidenceRevision,patternRevision,hardware:ship.inventory.flatMap(m=>[m.id,m.hp]),reads:result.reads,inputs:deps.Doctrine.inputs(receiver,result.reads) };
  if (application && !Object.keys(application.orders).length && !Object.keys(state.lastPatch || {}).length) {
    state.lastPatch = admitted;
    application = null;
  }
  if (!application) {
    recordDoctrineLogs(w, S, ship, state, definition, at, result.logs);
    return null;
  }
  return { ship, state, patch: admitted, ...application, definition, at, logs: result.logs };
}
function applyDoctrine(w, S, application, missionChanges) {
  const { ship, state, patch, orders, missionPlan, flightRestore, flightPlan, recovery, definition, at, logs } = application;
  if (recovery) {
    S.applySystemPatch(w,ship,orders,{ missionPlan, missionChanges });
    S.commitRetirementRecovery(w, ship, recovery, state.active, missionChanges);
  } else if (orders.flight) S.applyCommands(w,ship.side,ctx.commandFor(ship.id,orders),{assess:false,diagnostics:false,captain:true,
    missionOperation: missionPlan.operation, missionChanges,
    flightOperation: flightRestore ? { remove: missionPlan.operation.remove, removeOnly: true } : missionPlan.operation });
  else {
    S.applySystemPatch(w,ship,orders,{ missionPlan, missionChanges });
    if (flightPlan) S.commitMissionFlight(ship, flightPlan, w);
  }
  if (w.strikes && !orders.flight) deps.StrikePlans.refreshOverride(w, S, ship, orders);
  state.lastPatch = patch;
  state.appliedAt = w.time;
  recordDoctrineLogs(w, S, ship, state, definition, at, logs, application);
}
function activityOf(entry, packet, orders) {
  const decision = entry.decision || {};
  const action = decision.kind === "select" ? packet.actions.find(a => a.id === decision.actionId) : null;
  const response = action && (packet.standingOrders.responses || []).find(r => r.id === action.id);
  const option = !action && typeof decision.reason === "string" ? /^Option ([^:]{1,64}):/.exec(decision.reason)?.[1] ?? null : null;
  const applied = orders ? [orders.flight ? `flight:${orders.flight.mode}` : null,
    ...Object.entries(orders.systems || {}).map(([key, patch]) => key === "shield" && patch.strategy ?
      `systems:shield→${patch.strategy === "sync-open" ?
        `${patch.syncSystem || packet.own.systems?.shield?.syncSystem || "laser"}-synchronized` : patch.strategy}` : `systems:${key}`),
    orders.moduleMissions ? "moduleMissions" : null,
    orders.messages?.length ? "message" : null, orders.separations?.length ? "separation" : null,
    orders.captain ? "orders-amended" : null].filter(Boolean).join(",") : null;
  const wake = entry.routing?.wakeConditions?.[0]?.id;
  return { source: action?.surfaceSafety ? "surface-safety-reflex" :
    response ? `response:${response.when}` : option ? "option" : decision.kind || "unknown",
    id: action?.id ?? option, officer: decision.officer || (response || action?.surfaceSafety ? "core" : "watch"),
    ...(decision.reason || action?.evasionRestore || action?.escapeReturn || action?.trigger?.heatGuard ?
      { reason: (action?.flightRecovery?.reason || decision.reason || action.description).slice(0, 240) } : {}),
    ...(action?.flightRecovery ? { resumeBlocked: true } : {}),
    ...(action?.trigger ? { trigger: deps.clone(action.trigger) } : wake ? { event: wake } : {}),
    ...(entry.intervention || {}),
    ...(entry.retarget && orders ? { retarget: deps.clone(entry.retarget) } : {}), ...(applied ? { applied } : {}) };
}
  return {
    activityOf, applyDoctrine, assign, assignProgramEdit, attentionChanged, clockView,
    commanderMissionTransition, doctrineAction, doctrineOrders, doctrineReceiver,
    effectiveTransition, ensure, fieldChanges, fleetOrders, installCaptainProgram, laserIntents,
    laserRetargets, noteCaptainTrace, noteSettings, observation, ownCargoSlots, ownModuleRecord,
    ownTerminalFlight, pendingStatus, preResponseRecord, preResponseRestore, rejectFlight,
    resetDoctrineLogs, responseDeadline, responseState, restorationAlert, restorationFields, retireProgramLayers,
    routingStatus, scalarReviewObservation, settingState, settingTargets, stagedResult,
    standingOrders, surfaceObservation, topologyAuthority, traceFields, traceValue, triggerInputs,
    updateBriefing, wakeAvailability, wakeBudget, wakeLane, md1Budget, retainedMd1Budget,
  };
}
module.exports = { create, md1Signals, md1Ledger };
