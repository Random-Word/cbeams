"use strict";
const C = require("./captain-model.js");
const Play = require("./play-state.js");
const Commands = require("./play-commands.js");
const CaptainOrders = require("./captain-orders.js");
const { toolError } = require("./officer-context.cjs");
const { SnapshotHistory } = require("./agent-snapshots.cjs");
const Aid = require("./officer-decision-aid.cjs");
const Reflexes = require("./captain-reflexes.js");
const { cloneJSON: clone } = require("./json-snapshot.js");
const WatchBudget = require("./officer-watch-budget.cjs");
const {
  pick, capped, clip, sameJSON, routineEvidence, directiveReference, directiveReferences,
  boundedFlight, fireControlSummary, receiverSummary,
  MINIMAL, CORE, RECEIVER_RESERVE_BYTES,
  ACTION_INSTRUCTIONS, textWakeQuestions, generatedGuides, generatedVerb, actionInstructions,
  actionOptions, actionGroups, groupEntries, GENERATED_DESCRIPTION, CORE_ALERT_BYTES,
  coreAlertEscalations, programFit, commandProgramIssues,
} = WatchBudget;
const minimalState = (base, options, caps = MINIMAL) =>
  WatchBudget.minimalState(base, { ...options, compactAid: Aid.compact }, caps);
const object = x => x && typeof x === "object" && !Array.isArray(x);
const JAM_RECOVERY = {
  point: "Cue an unprotected sensor to the delivered jammer bearing; preserve activity/clocks. Bearing/type only: no range or firing solution.",
  intercept: "Close along the delivered jammer bearing: 10 s quarter-power burn, then coast. Interrupts the route; no automatic return, known range or promised detection.",
};
function modelState(value, key = "") {
  if (["fleetDirective", "standingOrders", "authority"].includes(key)) return value;
  if (typeof value === "number" && value === -1000000000 && /at|until|time|fire|epoch|cooldown/i.test(key)) return null;
  if (Array.isArray(value)) return value.map(v => modelState(v));
  if (!object(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) =>
    !["evaluationCoverage", "operatorContext", "operatorResources", "hostTiming", "providerMetadata", "detailAccess", "inspect"].includes(k))
    .map(([k, v]) => [k, modelState(v, k)]));
}
function watchState(packet) {
  const omittedSurveyEvidence = [];
  function survey(value, path = ["intelligence", "survey"]) {
    if (Array.isArray(value)) return value.map((child, index) => survey(child, [...path, String(index)]));
    if (!object(value)) return value;
    return Object.fromEntries(Object.entries(value).filter(([key, child]) => {
      if (!["bearings", "rays"].includes(key) || !Array.isArray(child)) return true;
      omittedSurveyEvidence.push({ path: [...path, key], count: child.length });
      return false;
    }).map(([key, child]) => [key, survey(child, [...path, key])]));
  }
  const { public: reference, intelligence, ...state } = packet;
  const { captainTrace, captainClocks, ...own } = state.own;
  const exceptions = (captainTrace?.entries || []).filter(e => ["blocked", "resume-blocked", "suppressed"].includes(e.status));
  if (captainClocks) own.captainClocks = {
    at: captainClocks.at,
    ...(captainClocks.flight.mode !== "coast" ? { flight: captainClocks.flight } : {}),
    ...(captainClocks.capture.length ? { capture: captainClocks.capture.slice(0, 2),
      omittedCaptureClocks: Math.max(0, captainClocks.capture.length - 2) } : {}),
    ...(captainClocks.looseCapture?.length ? { looseCapture: captainClocks.looseCapture.slice(0, 2),
      omittedLooseCaptureClocks: Math.max(0, captainClocks.looseCapture.length - 2) } : {}),
    ...(captainClocks.docking ? { docking: captainClocks.docking } : {}),
    ...(captainClocks.officer.pendingApplyAt !== null || captainClocks.officer.nextWakeAt !== null ?
      { officer: captainClocks.officer } : {}),
  };
  if (captainTrace || captainClocks?.responses.length) own.captainTimeline = {
    retainedTransitions: captainTrace?.entries.length ?? 0, omittedPriorTransitions: captainTrace?.omitted ?? 0,
    responseClocks: captainClocks?.responses.length ?? 0,
    recentExceptions: exceptions.slice(-3).map(e => pick(e, ["at", "id", "status", "reason"])),
    omittedExceptions: Math.max(0, exceptions.length - 3),
    inspect: { kind: "officers", id: own.id, facet: "trace" },
  };
  // Superseded hypotheses keep their complete fusion lineage for named inspection;
  // routine choices see only live merged contacts and explicit history counts.
  const { contacts, bearings, survey: derived, retiredContacts, contactAliases, ...received } = intelligence;
  const acquisition = Reflexes.acquisition(packet);
  return modelState({ ...pick(state, ["version", "time", "hpLoss", "urgent", "contacts", "bodies",
    "fleetDirective", "standingOrders", "events", "alerts", "actions", "wakeConditions", "actionCatalogue", "decisionAid"]),
    own, ...(acquisition ? { acquisition } : {}),
    intelligence: { ...received, survey: survey(derived || {}), omittedSurveyEvidence,
    rawBearingCount: bearings.length,
    ...(retiredContacts ? { retiredContactCount: Object.keys(retiredContacts).length } : {}),
    ...(contactAliases ? { contactAliasCount: Object.keys(contactAliases).length } : {}) } });
}
// Repeated evidence subtrees become explicit references to their first occurrence.
function shareRepeats(value, path, seen, counts) {
  if (!value || typeof value !== "object") return value;
  const text = JSON.stringify(value);
  if (text.length >= 96) {
    if (seen.has(text)) { counts.shared++; return { sameAs: seen.get(text) }; }
    seen.set(text, path.join("."));
  }
  if (Array.isArray(value)) return value.map((child, i) => shareRepeats(child, [...path, i], seen, counts));
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shareRepeats(child, [...path, key], seen, counts)]));
}
// Estimates keep one decimal digit below their own stated uncertainty.
function quantize(value, sigma) {
  if (!Number.isFinite(value) || !Number.isFinite(sigma) || sigma <= 0) return value;
  const quantum = 10 ** (Math.floor(Math.log10(sigma)) - 1);
  return Number((Math.round(value / quantum) * quantum).toFixed(Math.max(0, -Math.floor(Math.log10(quantum)))));
}
function routineContact(contact, counts) {
  const c = routineEvidence(pick(contact, ["id", "kind", "layer", "x", "y", "vx", "vy", "epoch", "deliveredAt",
    "positionSigma", "velocitySigma", "bearing", "bearingSigma", "receiverX", "receiverY",
    "measurementEpoch", "covariance", "provenance"]), counts);
  if (contact.covariance) c.covariance = contact.covariance;
  if (c.provenance && c.provenance.arrivedAt === c.deliveredAt) delete c.provenance.arrivedAt;
  return c;
}
// Current receiver-local fire blockers in the commander fire-status wording. Reasons are ranked as
// in fire status; a bearing-only hypothesis led by an evidence reason gets the no-range diagnosis
// and own-information recoveries, keeping the engine machine code alongside. Never hidden truth.
const blockerMemo = new WeakMap();
function fireBlockers(packet) {
  const key = packet.contacts;
  if (!packet.own || !Array.isArray(key)) return [];
  if (blockerMemo.has(key)) return blockerMemo.get(key);
  const own = packet.own;
  const view = { scope: "receiver", source: packet, rules: packet.public?.rules || {},
    time: packet.time, own: [{ ...own, alive: true }], bodies: packet.bodies || [],
    contacts: key.map(c => ({ ...c, ownerId: own.id })) };
  const out = [];
  for (const c of view.contacts) {
    if (c.kind !== "bearing" || c.fireControl?.eligible !== false) continue;
    const [code, ...also] = Play.rankFireReasons(c.fireControl.reasons);
    if (!Play.trackEvidenceReasons.has(code)) continue;
    const d = Play.bearingRangeDiagnosis(view, c, { alliedHardware: false });
    if (d) out.push({ contactId: c.id, code, reason: d.reason, summary: d.summary, recoveries: d.recoveries,
      ...(d.alongRangedTracks.length ? { alongRangedTracks: d.alongRangedTracks } : {}), ...(also.length ? { also } : {}),
      epoch: d.epoch });
  }
  out.sort((a, b) => (b.epoch ?? -Infinity) - (a.epoch ?? -Infinity) || String(a.contactId).localeCompare(String(b.contactId)));
  const result = out.map(({ epoch, ...rest }) => rest);
  blockerMemo.set(key, result);
  return result;
}
// Omitted fire choices keep their machine reason and name the bearing-only blocker they share.
function explainFireOmissions(packet, omitted) {
  const blockers = fireBlockers(packet);
  if (!blockers.length) return;
  const options = packet.standingOrders?.watch?.options || [];
  for (const entry of omitted) {
    if (typeof entry.reason !== "string" || !entry.reason.startsWith("fire-control:")) continue;
    const codes = entry.reason.slice(13).split(",");
    const lead = Play.rankFireReasons(codes)[0];
    if (lead !== "ineligible-or-unavailable" && !Play.trackEvidenceReasons.has(lead)) continue;
    const option = options.find(o => o.id === entry.id), change = option?.change || {};
    const missions = [change.systems?.laser, ...Object.values(change.moduleMissions || {})].filter(Boolean);
    const named = missions.flatMap(m => m.targetIds || (m.targetId ? [m.targetId] : []));
    const ref = option?.action?.targets;
    const auto = !named.length && typeof ref === "string" && ref.startsWith("contact:") ? [ref.slice(8)] : named;
    const matched = blockers.filter(b => lead === "ineligible-or-unavailable" ? String(entry.id).endsWith(`:${b.contactId}`) :
      !auto.length || auto.includes(b.contactId));
    if (!matched.length) continue;
    entry.blocker = { code: lead === "ineligible-or-unavailable" ? matched[0].code : lead, reason: matched[0].reason,
      contactIds: matched.slice(0, 4).map(b => b.contactId), ...(matched.length > 4 ? { omittedContacts: matched.length - 4 } : {}),
      detail: "fireBlockers" };
  }
}
function* watchStates(packet, candidates) {
  const blockers = fireBlockers(packet);
  const blockerList = n => blockers.length ? { fireBlockers: blockers.slice(0, n),
    ...(blockers.length > n ? { omittedFireBlockers: blockers.length - n } : {}) } : {};
  const base = { ...watchState(packet), ...blockerList(8) };
  const installed = new Set(base.own.inventory.map(m => m.type));
  base.own = { ...base.own, systems: Object.fromEntries(Object.entries(base.own.systems || {})
    .filter(([kind]) => installed.has({ navigation: "drive", launch: "warhead" }[kind] || kind))) };
  const targets = new Set(candidates?.map(c => c.target) || []);
  (function bodyTargets(value) {
    if (!value || typeof value !== "object") return;
    if (typeof value.bodyId === "string") targets.add(value.bodyId);
    for (const child of Object.values(value)) bodyTargets(child);
  })({ flight: base.own.flight, capture: base.own.captureTarget, extraction: base.own.extraction });
  const publicBodyCount = base.bodies.length;
  base.bodies = base.bodies.filter(b => targets.has(b.id) || [...targets].some(t => t.endsWith(`:${b.id}`)) ||
    base.own.layer === (b.layer ?? 0) && Math.hypot(base.own.x - b.x, base.own.y - b.y) <= b.radius + 50000);
  const counts = { digests: 0, fields: 0, shared: 0 }, seen = new Map();
  // Bound options already name exact modules; routine choices summarize hardware
  // by type and shared mission. Named own inspection lists every module.
  const hardware = new Map();
  for (const m of base.own.inventory) {
    const key = JSON.stringify([m.type, m.mission ?? null]);
    const group = hardware.get(key) || { type: m.type, count: 0, operational: 0, hp: 0, maxHp: 0,
      ...(m.mission !== undefined ? { mission: m.mission } : {}) };
    group.count++; group.operational += m.hp > 0 ? 1 : 0; group.hp += m.hp; group.maxHp += m.maxHp;
    hardware.set(key, group);
  }
  const { inventory, ...ownRest } = base.own;
  const own = { ...ownRest, hardware: [...hardware.values()].map(g => ({ ...g, hp: Math.round(g.hp * 10) / 10 })),
    moduleCount: inventory.length };
  // Per-contact fire-control records are filtered per level, so they never become
  // shared-subtree targets that a smaller level could leave dangling.
  const { flight, systems, fireControl, ...measured } = own;
  const compactOwn = { ...shareRepeats(routineEvidence(measured, counts), ["own"], seen, counts),
    ...(fireControl !== undefined ? { fireControl: routineEvidence(fireControl, counts) } : {}),
    ...directiveReferences(base, flight, systems) };
  const compact = { ...base, own: compactOwn,
    ...(base.decisionAid ? { decisionAid: Aid.forChoice(base.decisionAid) } : {}),
    // Public ephemerides: whole kilometres; exact values remain in public inspection.
    bodies: (base.bodies || []).map(b => Object.fromEntries(Object.entries(pick(b,
      ["id", "kind", "parentId", "radius", "layer", "x", "y", "vx", "vy"])).map(([k, v]) =>
      [k, typeof v !== "number" ? v : ["x", "y", "radius"].includes(k) ? Math.round(v) : Number(v.toPrecision(4))]))),
    intelligence: shareRepeats(routineEvidence(base.intelligence, counts), ["intelligence"], seen, counts),
    contacts: base.contacts.map(c => routineContact(c, counts)) };
  if (compact.actionCatalogue) {
    const generated = (compact.actionCatalogue.offered || []).filter(a => ["orbit", "point"].includes(a.verb));
    compact.actionCatalogue = { ...compact.actionCatalogue,
      offered: (compact.actionCatalogue.offered || []).filter(a => !["orbit", "point"].includes(a.verb)),
      ...(generated.length ? { templateChoices: generated.length } : {}) };
  }
  // An unamended directive is the installed program verbatim; send that text once.
  if (base.fleetDirective?.program && require("node:util").isDeepStrictEqual(base.fleetDirective.program, base.standingOrders))
    compact.fleetDirective = { ...base.fleetDirective, program: { sameAs: "standingOrders" } };
  compact.intelligence.friendly = (compact.intelligence.friendly || []).map(f => {
    const { name, provenance, ...rest } = f;
    return { ...rest, ...(provenance ? { arrivedAt: provenance.arrivedAt,
      ...(provenance.originId !== f.id ? { originId: provenance.originId } : {}) } : {}) };
  });
  const relevant = c => targets.has(c.id) || [...targets].some(t => t.endsWith(`:${c.id}`));
  const distance = c => Number.isFinite(c.x) ? Math.hypot(c.x - base.own.x, c.y - base.own.y) : Infinity;
  const at = Number.isFinite(base.time) ? base.time : 0;
  const fresh = c => at - (c.epoch ?? c.deliveredAt ?? -Infinity) <= 60;
  const ordered = [...compact.contacts].sort((a, b) => Number(relevant(b)) - Number(relevant(a)) ||
    Number(fresh(b)) - Number(fresh(a)) ||
    distance(a) - distance(b) || (b.epoch ?? 0) - (a.epoch ?? 0));
  const columns = ["id", "kind", "layer", "x", "y", "vx", "vy", "epoch", "deliveredAt", "positionSigma", "velocitySigma",
    "originId", "bearing", "bearingSigma", "receiverX", "receiverY", "measurementEpoch", "covariance"];
  const table = rows => ({ columns, rows: rows.map(c => columns.map(k => k === "originId" ?
    c.provenance?.originId ?? null : c[k] ?? null)) });
  const operations = [...(compact.intelligence.operations || [])].sort((a, b) =>
    (b.receivedAt ?? b.epoch ?? 0) - (a.receivedAt ?? a.epoch ?? 0));
  for (const [limit, messageLimit] of [[Infinity, base.intelligence.messages.length], [32, 4], [16, 4], [8, 4], [4, 4], [4, 0]]) {
    const level = limit === Infinity ? "typed-evidence" : `focused-${limit}${messageLimit ? "" : "-no-messages"}`;
    const kept = ordered.slice(0, Math.max(limit, ordered.filter(relevant).length)), contacts = table(kept);
    const messages = messageLimit ? base.intelligence.messages.slice(-messageLimit) : [];
    const recent = operations.slice(0, limit === Infinity ? Infinity : Math.max(4, Math.min(limit, 8)));
    const keptIds = new Set(kept.map(c => c.id));
    const fire = limit === Infinity ? {} : fireControl !== undefined ?
      { fireControl: fireControlSummary(fireControl, keptIds, limit) } : {};
    yield { level, state: { ...compact, ...blockerList(limit === Infinity ? 8 : 4), own: { ...compact.own, ...fire }, contacts,
      intelligence: { ...compact.intelligence, messages, operations: recent },
      contextCompaction: { level, contactCount: ordered.length, freshContactCount: ordered.filter(fresh).length,
        messageCount: base.intelligence.messages.length, irrelevantPublicBodies: publicBodyCount - base.bodies.length,
        omittedContacts: ordered.length - kept.length, omittedMessages: base.intelligence.messages.length - messages.length,
        omittedOperations: operations.length - recent.length, omittedEvidenceDigests: counts.digests,
        omittedEstimateDetails: counts.fields, sharedSubtrees: counts.shared,
        ...(fire.fireControl ? { omittedFireControlTargets: fire.fireControl.omittedTargets } : {}) } } };
  }
  for (const caps of [MINIMAL, CORE])
    yield { level: caps.level, state: { ...minimalState(base, { ordered, table, fresh, candidates, compactDirective: compact.fleetDirective }, caps),
      ...blockerList(caps.fireBlockers) } };
}
function catalogue(packet) {
  const actions = packet.actions.map(a => ({ verb: "prepared", target: a.id, description: a.description,
    decision: { kind: "select", actionId: a.id } }));
  const watch = packet.standingOrders.watch, authority = packet.standingOrders.authority, own = packet.own;
  if (!watch) return actions;
  const bound = CaptainOrders.bindActions(packet.standingOrders, packet,
    orders => C.authorize({ kind: "propose", orders }, packet));
  actions.push(...bound.actions);
  actions.omitted = bound.omitted;
  function add(verb, target, description, orders) {
    if (!watch.verbs?.includes(verb)) return;
    try { C.authorize({ kind: "propose", orders }, packet); }
    catch (error) { if (error.code === "CAPTAIN_AUTHORITY") return; throw error; }
    if (orders.systems?.laser && !contactsForFire(orders.systems.laser.targetId)) {
      actions.omitted.push({ id: `${verb}:${target}`, reason: "fire-control:ineligible-or-unavailable" }); return;
    }
    try { require("./captain-safety.js").flightExposure(packet, { mode: "admission", orders }); }
    catch (error) {
      if (error.code !== "CAPTAIN_SURFACE_SAFETY") throw error;
      actions.omitted.push({ id: `@${verb}:${target}`, reason: error.bindingReason }); return;
    }
    actions.push({ verb, target, description, decision: { kind: "propose", orders } });
  }
  const contactsForFire = id => packet.contacts.some(c => c.id === id && c.fireControl?.eligible === true);
  const bodies = own.layer === 0 ? packet.bodies.filter(b => b.kind !== "star") : [];
  for (const b of bodies) add("orbit", b.id, `Establish an 80 km orbit at public body ${b.name || b.id}.`,
    { flight: { mode: "orbit", bodyId: b.id, altitude: 80 } });
  for (const p of (watch.points || []).filter(p => p.layer === own.layer))
    add("rendezvous", p.id, `Rendezvous with fleet-ordered point ${p.name}.`, {
      flight: { mode: "waypoint", layer: p.layer, point: { x: p.x, y: p.y, vx: p.vx, vy: p.vy, layer: p.layer } } });
  const contacts = packet.contacts.filter(c => c.layer === own.layer);
  const acquisition = Reflexes.acquisition(packet);
  for (const c of contacts.filter(c => ["x", "y", "vx", "vy", "epoch"].every(k => Number.isFinite(c[k])))) {
    const age = packet.time - c.epoch, x = c.x + c.vx * age, y = c.y + c.vy * age;
    if (age < 0 || age > 30 || c.kind === "bearing") {
      actions.omitted.push({ id: c.id, reason: "fresh-ranged-contact-unavailable" }); continue;
    }
    const heading = Math.atan2(own.y - y, own.x - x);
    add("intercept", c.id, `Intercept delivered contact ${c.id}; match its estimated velocity.`,
      { flight: { mode: "intercept", contactId: c.id, range: 100, approachBearing: heading } });
    if (watch.verbs?.includes("evade")) {
      try {
        const plan = require("./captain-safety.js").evasionPlan(packet, { heading });
        add("evade", c.id, `Avoid ${c.id}: body-clear 60 s burn, then forecasted braking hold; rejoin requires review.`,
          { flight: plan.flight });
      } catch (error) {
        if (error.code !== "CAPTAIN_SURFACE_SAFETY") throw error;
        actions.omitted.push({ id: `@evade:${c.id}`, reason: error.bindingReason });
      }
    }
    const speed = Math.hypot(c.vx, c.vy), bearing = speed > 0 ? Math.atan2(c.vy, c.vx) : heading + Math.PI;
    add("tail", c.id, `Tail ${c.id}: rendezvous 5000 km behind its reported velocity, constant-velocity estimate, not guaranteed tracking.`,
      { flight: { mode: "waypoint", layer: own.layer, point: {
        x: x - 5000 * Math.cos(bearing), y: y - 5000 * Math.sin(bearing), vx: c.vx, vy: c.vy, layer: own.layer } } });
  }
  for (const target of [...bodies, ...contacts]) for (const system of authority.systems) {
    if (system === "deceiver" || !own.inventory.some(m => m.type === system && m.hp > 0)) continue;
    if (system === "laser" && !Number.isFinite(target.x)) continue;
    if (["shield", "laser"].includes(system) && bodies.includes(target)) continue;
    if (target.kind === "bearing" && target.sourceId && target.sourceId !== own.id) continue;
    if (system === "sensor" && acquisition?.homeOnJam.some(j => j.localId === target.id)) continue;
    add("point", `${system}:${target.id}`, `Point ${system} at ${target.name || target.id}; preserve its activity and timing.`,
      { systems: { [system]: { mode: "track", targetId: target.id } } });
  }
  for (const source of acquisition?.homeOnJam || []) {
    const protectedIds = new Set(Reflexes.commanderSensorCues(own).map(c => c.moduleId));
    const sensor = own.systems?.sensor || {}, groups = sensor.groups;
    const available = own.inventory.filter(m => m.type === "sensor" && m.hp > 0 && !protectedIds.has(m.id));
    const selected = groups?.find(g => g.moduleIds?.length && g.moduleIds.every(id =>
      available.some(m => m.id === id)));
    if (authority.systems.includes("sensor") && available.length && (!groups?.length || selected)) {
      const patch = { mode: "track", targetId: source.localId };
      add("point", `home-on-jam:${source.localId}`,
        `Home-on-jam ${source.localId}: ${JAM_RECOVERY.point}`,
        { systems: { sensor: groups?.length ? { groups: groups.map(g => g === selected ? { ...g, ...patch } : g) } : patch } });
    }
    if (own.inventory.some(m => m.type === "drive" && m.hp > 0) && own.acceleration > 0)
      add("intercept", `jam-close:${source.localId}`,
        `Closing toward ${source.localId}: ${JAM_RECOVERY.intercept}`,
        { flight: { mode: "burn", heading: source.bearingRad, power: .25, duration: 10 } });
  }
  explainFireOmissions(packet, actions.omitted);
  const recoveryPriority = a => /^(home-on-jam|jam-close):/.test(a.target) ? 0 : 1;
  actions.sort((a, b) => recoveryPriority(a) - recoveryPriority(b) || a.verb.localeCompare(b.verb) || a.target.localeCompare(b.target));
  if (actions.length > 64) {
    actions.omitted.push({ id: "catalogue", reason: "option-limit-64", count: actions.length - 64 });
    actions.splice(64);
  }
  return actions;
}
function schema(properties = {}, required = []) {
  return { type: "object", properties, required, additionalProperties: false };
}
function captainRecovery(error, tool) {
  if (tool !== "revise_watch") return;
  const hint = issue => {
    const path = String(issue?.path ?? error.field ?? "");
    if (/(responses|escalations)\[\d+\]\.when$/.test(path))
      return "A reflex/escalation when names one of the listed engine triggers. Received fire, hp-loss and shield-below thresholds are watch.wakeWhen condition types ({id,condition:{type}}) or option preconditions; use damage or shield-low here.";
    if (error.code === "CAPTAIN_PROGRAM") return `Correct ${path || "the reported field"} using revise_watch, then submit_decision. Inspect officers facet:standing for the current program.`;
  };
  for (const issue of error.issues || []) { const recovery = hint(issue); if (recovery) issue.recovery = recovery; }
  const recovery = hint(error.issues?.[0] || { path: error.field, recovery: error.recovery });
  if (recovery) error.recovery = recovery;
}
function toolsFor(packet, context, { history = new SnapshotHistory(), scopeId, boundActions } = {}) {
  let orders = {}, submitted;
  // Bounded, allowlisted outcome counters for a missing completion; never provider prose.
  const outcome = { toolCalls: 0, failedCalls: 0, submitAttempts: 0, lastSubmitError: null };
  // Operator-only host work inside tool calls; never returned to the model.
  const hostTiming = { validate: { calls: 0, ms: 0 }, preview: { calls: 0, ms: 0 }, program: { calls: 0, ms: 0 } };
  const timed = (name, fn) => (...input) => {
    const started = performance.now();
    const done = () => { hostTiming[name].calls++; hostTiming[name].ms = Math.round((hostTiming[name].ms + performance.now() - started) * 10) / 10; };
    try {
      const value = fn(...input);
      if (value && typeof value.then === "function") return value.finally(done);
      done(); return value;
    } catch (error) { done(); throw error; }
  };
  const thinking = context.thinking;
  const view = Play.captain(packet);
  let semantic;
  const snapshot = () => Object.isFrozen(packet) ?
    semantic ||= Play.semanticSnapshot(view, { scopeId }) : Play.semanticSnapshot(view, { scopeId });
  const publish = (project, args) => history.publish(snapshot(), ctx => {
    if (context.signal?.aborted) throw C.fail("CAPTAIN_ABORTED", "This receiver invocation ended before publishing its view.");
    return project(ctx);
  }, args);
  function args(value, allowed) {
    if (context.signal?.aborted) throw C.fail("CAPTAIN_ABORTED", "This receiver invocation ended; no staged action was issued.");
    if (!object(value) || Object.keys(value).some(k => !allowed.includes(k)))
      throw C.fail("CAPTAIN_TOOL", `Use only ${allowed.join(", ") || "an empty object"}.`);
    if (submitted) throw Object.assign(C.fail("CAPTAIN_TOOL", "The captain decision has already been submitted."),
      { recovery: "Return control; this ship decision is complete and no further actions belong to it." });
  }
  function stage(next) {
    C.authorize({ kind: "propose", orders: next }, packet);
    orders = clone(next);
    return { staged: true, executed: false };
  }
  const tools = {
    situation: { description: "Current mission, hardware, cargo, conditions and received evidence for this ship.",
      resultBytes: 16384, inputSchema: schema(), call: async a => { args(a, []); return publish(() => Play.situation(view)); } },
    inspect: { description: "Receiver-local evidence, including effective orders and authority.",
      resultBytes: 16384,
      inputSchema: schema({ kind: { type: "string", enum: Play.kinds.filter(k => k !== "board") }, id: { type: "string" },
        bodyId: Commands.routeTarget,
        facet: { type: "string", enum: Play.facets,
          description: "Default summary. orders:summary/full (includes systems); officers:directive/authority/standing; ship:conditions/resources; map:bodies/gateways/layers; events:groups/history; evidence:contacts/bearings/operations/messages/friendly/survey/public/actions/full. Not every facet applies to every kind." },
        cursor: { type: "integer", minimum: 0 },
        baselineId: { type: "string", maxLength: 2048 }, snapshotId: { type: "string", maxLength: 2048 },
        ...Play.eventFilterFields }, ["kind"]),
      call: async a => { args(a, ["kind", "id", "facet", "cursor", "baselineId", "snapshotId", "bodyId", ...Object.keys(Play.eventFilterFields)]);
        const selected = a.id === undefined && ["ship", "flight", "modules", "orders", "officers"].includes(a.kind) ?
          { ...a, id: packet.own.id } : a;
        return publish(ctx => Play.inspect(view, selected, ctx), selected); } },
    get_rules: { description: "Shared rules by topic.",
      resultBytes: 4096,
      inputSchema: schema({ topic: { type: "string", enum: Play.topics }, ...require("./agent-rules-pages.cjs").fields }),
      call: async a => { args(a, ["topic", "subtopic", "path", "cursor"]);
        return require("./agent-rules-pages.cjs").read(
          Play.rules(view, a.topic, require("./tool-recovery.cjs").forRegistry(readTools())), a); } },
    preview_orders: { description: "Forecast staged or standing orders for up to 600 seconds. A failed forecast does not prove impossibility.",
      // The compact forecast (~5 KiB for one ship) is delivered whole rather than as a page index the captain must browse.
      resultBytes: 16384, inputSchema: schema(),
      project: (value, rawAccess) => Play.receiverPreview(value, rawAccess),
      call: async a => { args(a, []); return timed("preview", context.tools.preview)(orders); } },
    stage_orders: { retainRaw: value => value.reset !== true,
      resultBytes: 16384, project: (value, rawAccess) => value.forecast?.unavailable || !value.forecast ? value :
        { ...value, forecast: Play.receiverPreview(value.forecast, rawAccess ? { ...rawAccess, path: ["forecast"] } : null) },
      call: async a => {
        args(a, ["reset", "flight", "systems", "moduleMissions", "resetModuleMissions", "messages", "separations", "doctrine"]);
        if (a.reset === true) {
          if (Object.keys(a).length !== 1) throw Object.assign(C.fail("CAPTAIN_TOOL", "Use reset:true without order patches."),
            { correctiveCall: { tool: "stage_actions", arguments: { changes: [{ action: "reset" }] } } });
          orders = {};
          return { staged: false, reset: true };
        }
        if (Object.keys(a).length) C.validateOrders(a);
        if (a.systems && Object.values(a.systems).some(v => !object(v)))
          throw C.fail("CAPTAIN_TOOL", "System patches must be objects.");
        const next = { ...orders, ...a };
        for (const key of ["messages", "separations"])
          if (a[key]) next[key] = [...(orders[key] || []), ...a[key]];
        if (a.systems) next.systems = Object.fromEntries([...new Set([
          ...Object.keys(orders.systems || {}), ...Object.keys(a.systems),
        ])].map(k => [k, { ...orders.systems?.[k], ...a.systems[k] }]));
        if (a.moduleMissions) {
          next.moduleMissions = { ...orders.moduleMissions };
          for (const [id, mission] of Object.entries(a.moduleMissions))
            next.moduleMissions[id] = mission === null ? null : { ...orders.moduleMissions?.[id], ...mission };
        }
        const staged = stage(next);
        if (!a.flight || !context.tools?.preview) return staged;
        try { return { ...staged, forecast: await timed("preview", context.tools.preview)(next) }; } catch (error) {
          if (context.signal?.aborted) throw error;
          // Staging stands; the forecast is guidance, not validation.
          return { ...staged, forecast: { unavailable: typeof error.code === "string" ? error.code : "FORECAST_FAILED",
            message: String(error.message).slice(0, 300), ...(Array.isArray(error.issues) ? { issues: error.issues.slice(0, 4) } : {}) } };
        }
      } },
    submit_decision: { completion: true,
      description: "Reserved final call. Validate and submit this ship's staged edits, or retain standing orders." +
        (packet.captainTask?.planning ? " This compiles the watch program." : " Use optionId only without staged edits."),
      inputSchema: schema({ reason: { type: "string", minLength: 1, maxLength: 2000 },
        ...(!packet.captainTask?.planning ? { optionId: { type: "string",
          description: "escalate requests review; continue retains orders. A listed decisionAid response ID selects that response." } } : {}) }, ["reason"]),
      call: async a => {
        args(a, ["reason", "optionId"]);
        if (typeof a.reason !== "string" || !a.reason.trim() || a.reason.length > 2000)
          throw C.fail("CAPTAIN_TOOL", "Supply a short operational reason.");
        if (a.optionId !== undefined) {
          if (Object.keys(orders).length) throw C.fail("CAPTAIN_TOOL", "Submit the existing staged edits without optionId; do not replace them implicitly.");
          if (packet.captainTask?.planning) throw C.fail("CAPTAIN_COMPILE_ACTUATION", "Planning compiles programs, not physical response choices.");
          if (!["continue", "escalate"].includes(a.optionId)) {
            const action = boundActions?.find(action => Aid.choiceId(action) === a.optionId);
            if (!action) throw C.fail("CAPTAIN_AUTHORITY", "That response is not executable within this receiver's current authority; choose an offered response or retain orders.");
            if (action.decision.kind === "select") throw C.fail("CAPTAIN_TOOL", "Prepared reflexes retain their automatic engine path; inspect and stage an explicit authorized change if needed.");
            stage(action.decision.orders);
          }
        }
        // Only a planning compilation will be checked later at commander seal.
        if (orders.captain && !(packet.captainTask?.compile && packet.captainTask.planning)) {
          const fit = timed("program", programFit)(orders.captain, { directive: packet.fleetDirective || {}, author: "captain" });
          if (!fit.fits) throw Object.assign(C.fail("CAPTAIN_INPUT_LIMIT", fit.issues[0].message),
            { recovery: fit.issues[0].recovery, inputBytes: fit.issues[0].actual, limitBytes: fit.issues[0].budget, issues: fit.issues });
        }
        if (Object.keys(orders).length) await timed("validate", context.tools.validate)(orders);
        if (packet.captainTask?.compile && !orders.captain)
          throw Object.assign(C.fail("CAPTAIN_PROGRAM", "Compile the text orders before submitting."),
            { field: "captain", recovery: "Open the advanced editor, call revise_watch with responses and watch, then submit_decision." });
        submitted = { ...(Object.keys(orders).length ? { kind: "propose", orders: clone(orders) } :
          { kind: a.optionId === "escalate" ? "escalate" : "continue" }),
          officer: "captain", reason: a.reason };
        return { submitted: true, executed: false };
      } },
  };
  const authority = packet.standingOrders.authority;
  const revise = async a => {
      args(a, ["watch", "responses", "reviewSeconds", "reactions", "doctrines", "doctrine", "doctrineDwellSeconds"]);
      const original = packet.fleetDirective?.program || packet.standingOrders;
      const merge = (compiled, authored) => [...(compiled || []).filter(e => !(authored || []).some(r => r.id === e.id)), ...(authored || [])];
      const captain = { ...orders.captain || packet.standingOrders, ...a,
        orders: packet.standingOrders.orders, ...(original.briefing ? { briefing: original.briefing } : {}), authority: original.authority };
      delete captain.compiled;
      captain.responses = merge(captain.responses, original.responses);
      if (captain.doctrines) captain.doctrines = merge(captain.doctrines, original.doctrines);
      captain.watch = { ...captain.watch };
      for (const key of ["options", "wakeWhen"])
        if (captain.watch[key] !== undefined || original.watch?.[key] !== undefined)
          captain.watch[key] = merge(captain.watch[key], original.watch?.[key]);
      timed("program", () => {
        C.validateProgram(captain);
        C.validateDoctrines(captain, packet);
      })();
      return stage({ ...orders, captain });
  };
  const OrderTools = require("./order-tool-registry.cjs"), Typed = require("./closed-tool-schema.cjs");
  const ToolContract = require("./commander-tool-contract.cjs");
  const options = { authority, packet, planning: !!packet.captainTask?.planning, compile: !!packet.captainTask?.compile };
  const core = OrderTools.captain(options), stageOrders = tools.stage_orders;
  const orderScope = { shipId: packet.own.id, modulesFor: () => new Map(packet.own.inventory?.map(m => [m.id, m.type])) };
  delete tools.stage_orders;
  if (core.stage_actions) tools.stage_actions = { ...stageOrders, ...core.stage_actions,
    call: async a => {
      const { orders, reset } = core.stage_actions.decodeValidated(a, orderScope);
      return stageOrders.call(reset ? { reset: true } : orders);
    } };
  if (!options.planning && !packet.own.pattern && packet.own.patternGrants?.length) {
    const linkOrder = OrderTools.captainPattern(), { templateStream } = require("./pattern-links.js");
    tools.stage_link_order = { ...linkOrder, resultBytes: 4096, call: a => {
      args(a, ["path", "templateKey", "cueRef"]);
      const { path, templateKey, cueRef } = linkOrder.decodeValidated(a);
      const key = path.join("/"), grant = packet.own.patternGrants.find(row =>
        row.path.join("/") === key && row.templates.includes(templateKey));
      if (!grant) {
        const code = "CAPTAIN_PATTERN_AUTHORITY", recovery = "Inspect ship facet:pattern and choose an offered path/template.";
        throw Object.assign(C.fail(code, "No link grant offers that template at this path."), { recovery,
          issues: [{ code, path: "input.path", message: recovery, recovery }] });
      }
      const prior = (orders.patternDirectives || []).filter(d => d.instanceId !== grant.instanceId ||
        d.recipientPath.join("/") !== key || templateStream(d.template) !== templateStream(templateKey));
      return stage({ ...orders, patternDirectives: [...prior, { instanceId: grant.instanceId, issuerHull: packet.own.id,
        recipientPath: path, template: templateKey, ttlSeconds: 30, ...(cueRef === undefined ? {} : { contactId: cueRef }) }] });
    } };
  }
  let editor, advancedOpen = false;
  if (core.open_program_editor) {
    tools.open_program_editor = { ...core.open_program_editor, call: () => {
      advancedOpen = true;
      return { opened: "revise_watch" };
    } };
    const getEditor = () => editor ||= OrderTools.captain({ ...options, advanced: true }).revise_watch;
    tools.revise_watch = {
      description: "Stage advanced watch amendments within existing authority. Commander entries persist. Submit separately.",
      get inputSchema() { return getEditor().inputSchema; },
      validate: a => {
        if (!advancedOpen) throw C.fail("CAPTAIN_TOOL", "Open the advanced editor for this decision first.");
        return getEditor().validate(a);
      },
      call: a => revise(getEditor().decodeValidated(a, orderScope)),
    };
  }
  tools.inspect.inputSchema.properties.id.description =
    "Own-hull kinds default to this receiver. Otherwise omit for an index.";
  if (options.planning || !authority.flightModes?.length && !authority.systems?.length && !authority.moduleMissions) delete tools.preview_orders;
  const readTools = () => Object.fromEntries(Object.entries(tools).filter(([name]) => name !== "revise_watch" || advancedOpen)
    .map(([name, tool]) => [name, ToolContract.present(name, tool)]));
  for (const [name, tool] of Object.entries(tools)) {
    if (!Object.getOwnPropertyDescriptor(tool, "inputSchema").get && !tool.validate)
      tool.inputSchema = Typed.wire(name === "inspect" ? ToolContract.inspection(tool.inputSchema, true) : tool.inputSchema);
    tool.validateInCall = true;
    const call = tool.call;
    if (thinking) tool.thinking = thinking;
    tool.call = async (a = {}, invocation = {}) => {
      outcome.toolCalls++;
      if (name === "submit_decision") outcome.submitAttempts++;
      try {
        if (thinking && !invocation.thinkingRound) thinking.enter();
        if (tool.validate) tool.validate(a);
        else Typed.validate(a, tool.inputSchema, { tool: name });
        const result = await call(a);
        return thinking ? { ...result, thinking: thinking.status() } : result;
      }
      catch (error) {
        outcome.failedCalls++;
        if (name === "submit_decision") outcome.lastSubmitError = {
          code: /^(CAPTAIN_[A-Z_]{1,40}|INVALID_COMMAND)$/.test(error.code || "") ? error.code : "CAPTAIN_TOOL",
          ...(typeof (error.issues?.[0]?.path ?? error.field) === "string" ?
            { field: String(error.issues?.[0]?.path ?? error.field).slice(0, 96) } : {}) };
        if (error.code === "CAPTAIN_PROGRAM" || error.code === "INVALID_COMMAND") captainRecovery(error, name);
        error.recovery = toolError(error, { tools: Object.keys(tools) }).recovery;
        if (error.code === "CAPTAIN_AUTHORITY") error.next = { tool: "inspect", kind: "officers", id: packet.own.id, facet: "authority" };
        else if (name === "inspect" && Play.kinds.includes(a?.kind)) {
          const field = error.issues?.[0]?.path?.replace(/^input\./, "");
          if (field === "facet") error.next = { tool: "inspect", kind: a.kind,
            ...(a.id !== undefined && a.kind !== "changes" ? { id: a.id } : {}), facet: "summary" };
          else if (field === "id" && a.kind !== "changes") error.next = { tool: "inspect", kind: a.kind };
          else if (field === "baselineId") error.next = { tool: "inspect", kind: "changes" };
          else if (field === "snapshotId") error.next = a.kind === "events" ?
            { tool: "inspect", kind: "events", facet: "groups" } : { tool: "inspect", kind: a.kind };
        }
        if (name === "inspect") {
          const { tool, ...arguments_ } = error.next?.tool === "inspect" ? error.next : { tool: "inspect", kind: "ship" };
          error.correctiveCall = { tool, arguments: arguments_ };
        }
        throw error;
      }
    };
  }
  return { tools: readTools(), readTools, publish, timing: () => clone(hostTiming), decision() {
    if (!submitted) throw Object.assign(C.fail("CAPTAIN_RESPONSE", outcome.submitAttempts ?
      "Captain's submit_decision was rejected and it finished without a successful resubmission." :
      "Captain finished without submitting through its command tool."), { diagnostic: {
      reason: outcome.submitAttempts ? "submit-rejected" : "no-completion-call",
      field: outcome.lastSubmitError?.field ?? "submit_decision",
      ...(outcome.lastSubmitError ? { submitError: outcome.lastSubmitError.code } : {}),
      toolCalls: outcome.toolCalls, failedCalls: outcome.failedCalls, submitAttempts: outcome.submitAttempts,
      stagedOrders: Object.keys(orders).filter(key => /^[a-zA-Z]{1,32}$/.test(key)).slice(0, 8) } });
    return submitted;
  } };
}
// Public rule topics captains consult on most wakes; delivered with the briefing instead of a read round.
const CAPTAIN_BASICS = "You command one hull using its delivered evidence only. Distances: km; velocity: local km/s; angles: radians; time: simulated seconds. Follow the verbatim directive within displayed authority. Unknown or stale evidence is not absence. Public sites do not reveal occupancy or mobile cargo. Consult get_rules for navigation, capture, combat or officers; inspect exposes exact receiver-local evidence, hardware and the standing program. Stage only permitted edits, then submit_decision explicitly; nothing stages or submits automatically.";
const { watchInstalled, watchAbsentCapabilities, registerFirstPartyDecider } = require("./officer-watch-policy.cjs");
function officers({ decision, conversation, conversationScope, scopedHost = false, precompute = false, decisionPrecompute = precompute }) {
  if (typeof decision?.choose !== "function" || typeof decision?.prepare !== "function" ||
      conversation !== undefined && typeof conversation?.run !== "function" ||
      typeof precompute !== "boolean" || typeof decisionPrecompute !== "boolean")
    throw C.fail("CAPTAIN_CONFIGURATION", "Officers require context-budgeted choice and tool-conversation providers.");
  if (conversation?.persistent && (typeof conversationScope !== "string" || !conversationScope ||
      Buffer.byteLength(conversationScope) > 160))
    throw C.fail("CAPTAIN_CONFIGURATION", "Persistent captains require a stable conversationScope naming this match and side; use a separate directory per receiver.");
  if (conversationScope !== undefined && (typeof conversationScope !== "string" || !conversationScope ||
      Buffer.byteLength(conversationScope) > 160))
    throw C.fail("CAPTAIN_CONFIGURATION", "Captain comparison scope must name one stable match and side.");
  const histories = new Map();
  const structuredWakes = packet => packet.wakeConditions ??
    CaptainOrders.evaluate(packet.standingOrders, packet);
  const allowanceFor = packet => C.wakeAvailability(packet, [
    ...structuredWakes(packet), ...(packet.captainTask?.coalescedWake?.conditions || []),
    ...(packet.captainTask?.defaultWake || [])]);
  const inputVersion = precompute === decisionPrecompute ? (precompute ? 18 : 17) : precompute ? 19 : 20;
  const strategy = Object.freeze({ id: `officers:${decision.id}:${conversation?.id || "none"}`, version: `${inputVersion}/${decision.version}/${conversation?.version || "none"}`,
    coreReflexes: true,
    capabilities: Object.freeze({ choice: true, conversation: !!conversation }),
    workDemand(packet) {
      if (packet.actions.length) return { choiceRequests: false, conversations: false, toolCalls: false };
      if (!watchInstalled(packet.standingOrders)) return { choiceRequests: false, conversations: false, toolCalls: false };
      const captainReady = !!conversation && allowanceFor(packet).ready;
      return { choiceRequests: !(conversation && (packet.captainTask?.compile || packet.captainTask?.defaultWake)),
        conversations: captainReady, toolCalls: captainReady };
    },
    async close() { try { await conversation?.close?.(); } finally { histories.clear(); } },
    async decide(packet, context) {
      if (context.work) context = { ...context, signal: AbortSignal.any([
        context.work.signal, ...(context.signal ? [context.signal] : []),
      ]) };
      const installed = watchInstalled(packet.standingOrders);
      const routing = { available: { choice: true, conversation: !!conversation },
        choiceInvoked: false, conversationInvoked: false, reason: installed ? "watch-review" : "watch-absent" };
      const report = reason => { routing.reason = reason; context.recordRouting?.(routing); };
      // A failed provider stage must not leave an earlier optimistic reason behind:
      // commanders read this reason to decide whether the watch is still installed.
      const failed = (reason, error) => {
        routing.failure = { code: typeof error?.code === "string" ? error.code : "CAPTAIN_PROVIDER",
          ...(Number.isSafeInteger(error?.inputBytes) && Number.isSafeInteger(error?.limitBytes) ?
            { inputBytes: error.inputBytes, limitBytes: error.limitBytes } : {}) };
        report(reason);
      };
      report(routing.reason);
      if (!installed) return C.algorithms.decide(packet);
      if (packet.actions.length) {
        report("reflex-first");
        return C.algorithms.decide(packet);
      }
      const actions = catalogue(packet);
      const captainReady = !!conversation && allowanceFor(packet).ready;
      const choiceId = a => a.verb === "option" ? a.target : `@${a.verb}:${a.target}`;
      routing.catalogue = { offered: actions.map(a => ({ id: a.target, verb: a.verb, choiceId: choiceId(a) })),
        omitted: actions.omitted || [], limit: 64 };
      const eligible = (packet.standingOrders.watch.escalations || []).filter(e => packet.events.includes(e.when) &&
        (e.minHpLoss === undefined || packet.hpLoss >= e.minHpLoss));
      eligible.push(...coreAlertEscalations(packet.alerts));
      const inputTooLarge = Symbol("input-too-large");
      const choose = async (questions, candidates, probe = false) => {
        let prepared;
        try {
          prepared = decision.prepare({ states: watchStates({ ...packet,
            ...(decisionPrecompute ? { decisionAid: Aid.build(packet, actions) } : {}), actionCatalogue: { ...routing.catalogue,
            total: actions.length, offered: (candidates || actions).map(a => ({
              id: a.target, verb: a.verb, choiceId: choiceId(a), change: a.decision.orders || null })) } }, candidates), questions });
        } catch (error) {
          if (probe && error.code === "CAPTAIN_INPUT_LIMIT") return inputTooLarge;
          failed("choice-input-unavailable", error); throw error;
        }
        if (context.work) await context.work.reserve("choiceRequests");
        routing.choiceInvoked = true; report("choice-requested");
        try { return await decision.choose({ state: prepared.state, questions }, context); }
        catch (error) {
          failed("choice-failed", error);
          throw String(error.code || "").startsWith("CAPTAIN_") ? error : C.fail("CAPTAIN_PROVIDER", "Watch provider failed; retain standing orders.");
        }
      };
      const runCaptain = async conditions => {
        if (!conversation) {
          report("captain-unavailable");
          return { kind: "continue", officer: "watch", reason: "No captain provider is available; standing orders remain." };
        }
        const allowance = C.wakeAvailability(packet, conditions);
        routing.wakeLane = allowance.lane;
        if (allowance.budget) routing.wakeBudget = allowance.budget;
        if (!allowance.ready) {
          routing.suppressedWake = { time: packet.time, shipId: packet.own.id,
            reason: packet.captainTask.pendingApplyAt !== undefined ? "captain-result-pending" : "wake-window",
            lane: allowance.lane, availableAt: packet.captainTask.pendingApplyAt ?? allowance.availableAt,
            ...(allowance.budget ? { budget: allowance.budget } : {}), conditions };
          report("captain-wake-suppressed");
          return { kind: "continue", officer: "watch", reason: "Captain wake coalesced; reflexes and watch retain control." };
        }
        let rounds = 0, currentKey, fallbackKey, turn = 0;
        const recordThinking = () => context.recordCaptainTiming?.({ rounds,
          applyAt: packet.time + (packet.captainTask?.planning ? 0 : rounds * C.thinkingRules.secondsPerRound),
          compile: !!packet.captainTask?.compile });
        const thinking = {
          modelTurn() { turn++; },
          enter() {
            if (this.requireNative && !turn)
              throw C.fail("CAPTAIN_RESPONSE", "Captain thinking requires native tool-round notifications; use a compatible ACP runtime or SDK captain.");
            const key = turn || (fallbackKey ||= {});
            if (key !== currentKey) {
              if (rounds >= C.thinkingRules.maxRounds) throw C.fail("CAPTAIN_TOOL_BUDGET", "Ten thinking rounds exhausted; retain standing orders.");
              currentKey = key; rounds++;
              recordThinking();
              queueMicrotask(() => { fallbackKey = null; });
            }
            return rounds;
          },
          status: () => ({ rounds, elapsedSeconds: packet.captainTask?.planning ? 0 : rounds * C.thinkingRules.secondsPerRound,
            remainingRounds: C.thinkingRules.maxRounds - rounds }),
        };
        let authority = packet.standingOrders.authority;
        for (const condition of conditions) if (condition.authority) authority = CaptainOrders.intersect(authority, condition.authority);
        const scoped = { ...packet, standingOrders: { ...packet.standingOrders, authority },
          wakeReason: conditions.map(w => ({ id: w.id ?? null, condition: w.condition ?? null,
            description: w.description ?? null })) };
        routing.wakeConditions = scoped.wakeReason;
        const receiverScope = scopedHost ? JSON.stringify([conversationScope, context.matchId, context.side]) : conversationScope;
        if (scopedHost && (!context.matchId || !["a", "b"].includes(context.side)))
          throw C.fail("CAPTAIN_CONFIGURATION", "The host did not scope this captain to a match and side.");
        const scopeId = receiverScope === undefined ? undefined : JSON.stringify([receiverScope, packet.own.id]);
        if (scopeId && !histories.has(scopeId)) {
          if (histories.size === 64) histories.delete(histories.keys().next().value);
          histories.set(scopeId, new SnapshotHistory({ scope: { match: receiverScope, receiverId: packet.own.id }, scopeId }));
        }
        const withdrawn = [];
        const scopedActions = precompute ? actions.filter(action => {
          try { C.authorize(action.decision, scoped); return true; }
          catch (error) {
            if (error.code !== "CAPTAIN_AUTHORITY") throw error;
            withdrawn.push({ id: Aid.choiceId(action), reason: "CAPTAIN_AUTHORITY" });
            return false;
          }
        }) : undefined;
        if (scopedActions) scopedActions.omitted = [...(actions.omitted || []), ...withdrawn];
        const capability = toolsFor(scoped, { ...context, thinking }, { history: histories.get(scopeId), scopeId,
          boundActions: scopedActions });
        const view = Play.captain(scoped);
        try {
          const recovery = require("./tool-recovery.cjs").forRegistry(capability.tools);
          const briefing = recovery.project(await capability.publish(() => {
            const original = { ...Play.briefing(view),
              ...(packet.captainTask?.compile ? { example: recovery.call("open_program_editor", {}) } : {}),
              ...(allowance.budget ? { wakeBudget: { lane: allowance.lane, beforeThisWake: allowance.budget } } : {}) };
            return precompute ? Aid.briefing(original, Aid.build(scoped, scopedActions)) : original;
          }));
          if (briefing.publication?.reason === "first-publication" || briefing.publication?.reason === "scope-unavailable")
            delete briefing.publication;
          if (context.work) await context.work.reserve("conversations");
          routing.conversationInvoked = true; report("captain-selected");
          recordThinking();
          const supplied = precompute ?
            "Optional decision aids use only this receiver's evidence; inspect supplies exact missing facts." :
            "Inspect exact hardware, program or evidence only when needed.";
          const result = await conversation.run({
            receiverId: scopeId ?? JSON.stringify([null, packet.own.id]),
            publicBriefing: CAPTAIN_BASICS,
            prompt: `${JSON.stringify(briefing)}\n${capability.tools.open_program_editor ? "Open the advanced editor if changing the watch; commander entries persist." : "Program editing is not delegated."}${packet.captainTask?.compile ? " Open the editor, compile compileInput.orders with revise_watch, then submit_decision." : ""} ${supplied} ${packet.captainTask?.planning ? "Planning compilation: no simulated time or physical actions. The commander validates and seals before installation." : `${capability.tools.stage_actions ? "stage_actions includes its flight forecast. " : ""}Each tool round costs 5 simulated seconds; parallel calls share one round. Existing orders continue until wake epoch + rounds × 5s.`} Maximum 10 rounds; reserve the final call for submit_decision.`,
            tools: capability.tools, readTools: capability.readTools, hostTiming: capability.timing,
            ...(precompute ? { decisionAidVersion: "receiver-decision-aid-v3" } : {}) }, { ...context, planningCompilation: !!packet.captainTask?.planning });
          context.recordProviderMetadata?.(result?.metadata);
        } catch (error) {
          context.recordProviderMetadata?.(error.providerMetadata);
          failed("captain-failed", error);
          throw String(error.code || "").startsWith("CAPTAIN_") ? error :
            C.fail("CAPTAIN_PROVIDER", "Captain provider failed; retain standing orders.");
        } finally {
          recordThinking();
        }
        try { return capability.decision(); }
        catch (error) { if (error.diagnostic) error.diagnostic.rounds = rounds; throw error; }
      };
      const wakes = [...structuredWakes(packet)];
      if (packet.captainTask?.defaultWake) return runCaptain(packet.captainTask.defaultWake.length ?
        packet.captainTask.defaultWake : packet.captainTask.coalescedWake?.conditions || []);
      if (packet.captainTask?.compile && conversation) return runCaptain([{ id: "compile-orders" }]);
      if (packet.captainTask?.coalescedWake && C.wakeAvailability(packet, packet.captainTask.coalescedWake.conditions).ready)
        return runCaptain(packet.captainTask.coalescedWake.conditions);
      const textWakes = (packet.standingOrders.watch.wakeWhen || []).filter(w => w.condition.type === "text");
      const optionsFor = entries => {
        const options = actionOptions(entries, eligible);
        if (!captainReady) { delete options["wake-captain"]; delete options.captain; }
        return options;
      };
      let actionOptionsNow = optionsFor(actions.map(a => [choiceId(a), a.description])), actionGroupsNow, initialAnswers;
      const firstChoice = async (questions = {}) => {
        let answers = await choose({ ...questions, action: {
          instructions: actionInstructions(actions.map(a => [choiceId(a), a.description])), options: actionOptionsNow } }, actions,
        actions.length > 16);
        if (answers === inputTooLarge) {
          actionGroupsNow = actionGroups(actions);
          actionOptionsNow = optionsFor(groupEntries(actionGroupsNow.map(group => group.map(a => [choiceId(a), a.description]))));
          answers = await choose({ ...questions, action: { instructions: ACTION_INSTRUCTIONS, options: actionOptionsNow } }, []);
        }
        return answers;
      };
      if (textWakes.length) {
        let answers;
        try {
          answers = wakes.length ? await choose(textWakeQuestions(textWakes)) : await firstChoice(textWakeQuestions(textWakes));
          initialAnswers = answers;
        }
        catch (error) {
          if (!wakes.length || !/^CAPTAIN_[A-Z0-9_]{1,48}$/.test(error.code || "") ||
              error.code.startsWith("CAPTAIN_WORK_") || context.signal?.aborted) throw error;
          routing.textWakeFailure = { code: error.code, evaluation: "unavailable" };
          return runCaptain(wakes);
        }
        textWakes.forEach((w, i) => {
          const answer = answers?.[`wake-${i}`]?.choice;
          if (!["yes", "no"].includes(answer)) throw C.fail("CAPTAIN_RESPONSE", "Wake questions require yes or no.");
          if (answer === "yes") wakes.push(w);
        });
      }
      if (wakes.length) return runCaptain(wakes);
      if (!actions.length && !captainReady) {
        if (eligible.length && conversation) return runCaptain(eligible);
        report("watch-no-executable-options");
        return { kind: "continue", officer: "watch", reason: "Watch has no executable option or eligible captain wake; retain current orders." };
      }
      {
        let answers = initialAnswers || await firstChoice(), options = actionOptionsNow;
        if (actionGroupsNow) {
          const selected = answers?.action?.choice;
          if (!Object.hasOwn(options, selected)) throw C.fail("CAPTAIN_RESPONSE", "Choose one offered action group ID.");
          if (selected.startsWith("group:")) {
            const group = actionGroupsNow[Number(selected.slice(6))];
            options = optionsFor(group.map(a => [choiceId(a), a.description]));
            answers = await choose({ action: { instructions: actionInstructions(group.map(a => [choiceId(a), a.description])), options } }, group);
          }
        }
        const selected = answers?.action?.choice;
        if (!Object.hasOwn(options, selected)) throw C.fail("CAPTAIN_RESPONSE", "Choose one offered action ID.");
        if (selected === "captain" || selected === "wake-captain") return runCaptain(eligible);
        if (selected === "continue") { report("choice-retained-orders"); return { kind: "continue", officer: "watch" }; }
        report("watch-action-selected");
        const action = actions.find(a => choiceId(a) === selected);
        return { ...clone(action.decision), officer: "watch", reason: `Option ${selected}: ${action.description}` };
      }
    },
  });
  registerFirstPartyDecider(strategy.decide, strategy.capabilities);
  return strategy;
}
module.exports = { catalogue, fireBlockers, toolsFor, officers, watchState, watchStates, minimalState, programFit,
  commandProgramIssues, RECEIVER_RESERVE_BYTES, watchAbsentCapabilities, watchInstalled };
