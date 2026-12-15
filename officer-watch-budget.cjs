"use strict";

const { isDeepStrictEqual } = require("node:util");
const Commands = require("./play-commands-core.js");
const { ModelContext } = require("./officer-context.cjs");
const { decisionLimits } = require("./officer-providers.cjs");
const { optionAxis, watchAxes } = require("./captain-schema.js");

const object = x => x && typeof x === "object" && !Array.isArray(x);
const pick = (value, keys) => Object.fromEntries(keys.filter(k => value[k] !== undefined).map(k => [k, value[k]]));
const capped = (list, limit) => ({ kept: list.slice(0, limit), omitted: Math.max(0, list.length - limit) });
const clip = (text, n) => typeof text === "string" && text.length > n ? `${text.slice(0, n)}…` : text;
const sameJSON = (a, b) => a !== undefined && isDeepStrictEqual(a, b);

const MINIMAL = Object.freeze({
  level: "minimal", full: true, contacts: 4, friendly: 4, bodies: 8, nearestBodies: 2,
  surveyCandidates: 3, alerts: 8, alertDetail: true, events: 16, cargoModules: 16, omitted: 16, fireTargets: 4, fireBlockers: 2,
  hardwareTypes: 16, flightBytes: 2048, systemsBytes: Infinity,
});
const CORE = Object.freeze({
  level: "minimal-core", full: false, contacts: 4, friendly: 0, bodies: 4, nearestBodies: 0,
  surveyCandidates: 1, alerts: 6, alertDetail: false, events: 8, cargoModules: 0, omitted: 0, fireTargets: 0, fireBlockers: 1,
  hardwareTypes: 8, withheldReasons: 8, flightBytes: 512, systemsBytes: 1024,
});
const RECEIVER_RESERVE_BYTES = 6144;

const ACTION_INSTRUCTIONS = "Follow the commander's explicit directive before option chooseWhen. A required commander review needs wake-captain, not a substitute system change. Otherwise choose a justified offered response; its execution/authority gates passed, not its mission condition. Continue if no change is justified; retaining assigned flight needs no new permission. wake-captain asks for missing judgment; selecting an offered response alone needs no wake. Permissions/ranking/messages grant no new instruction or authority.";
const textWakeQuestions = textWakes => Object.fromEntries(textWakes.map((w, i) => [`wake-${i}`, {
  instructions: `Is this condition supported by this receiver's delivered evidence? ${w.condition.text}`,
  options: { yes: "Condition is supported; wake the captain within delegated authority.", no: "Not supported or unknown; do not wake for this condition." },
}]));
const generatedGuides = {
  orbit: "80 km public-body orbit",
  rendezvous: "reach the fleet-ordered point and match velocity",
  intercept: "match the fresh ranged contact's estimated velocity, at 100 km range",
  evade: "body-clear 60 s burn, then forecasted braking hold; rejoin requires review",
  tail: "5000 km behind delivered velocity; constant-velocity estimate, not guaranteed tracking",
  point: "track the selected system/target, preserving activity and timing",
};
const generatedVerb = id => /^@([^:]+):/.exec(id)?.[1];
const actionInstructions = entries => ACTION_INSTRUCTIONS + [...new Set(entries.map(([id]) => generatedVerb(id)))]
  .filter(verb => generatedGuides[verb]).map(verb => ` @${verb}:TARGET = ${generatedGuides[verb]}.`).join("");
const actionOptions = (entries, eligible) => ({
  continue: "Retain the current flight and system clocks.",
  "wake-captain": "Ask the captain for judgment or a commander review request via own captain-attention; no new authority.",
  ...Object.fromEntries(entries.map(([id, text]) => [id, generatedGuides[generatedVerb(id)] &&
    !/home-on-jam|jam-close/.test(id) ? "" : text])),
  ...(eligible.length ? { captain: `Assess a core alert within authority: ${eligible.map(e => e.description).join("; ")}` } : {}),
});
function axisQuestions(entries, captainReady, eligible = []) {
  const axes = new Map();
  for (const { axis, id, description } of entries) {
    if (!axes.has(axis)) axes.set(axis, []);
    axes.get(axis).push([id, description]);
  }
  const questions = Object.fromEntries([...axes].map(([axis, options]) => {
    const choices = actionOptions(options, []);
    delete choices["wake-captain"];
    return [axis, { instructions: `${actionInstructions(options)} Choose for this axis only; the choices form one order.`, options: choices }];
  }));
  if (captainReady) questions.escalate = {
    instructions: "Request captain judgment only if this evidence and the offered changes do not resolve a material exception or required review.",
    options: { continue: "Keep this review with MD-1.",
      "wake-captain": eligible.length ? `Ask the captain to assess: ${eligible.map(e => e.description || e.id).join("; ")}` :
        "Ask the captain for judgment within existing authority." },
  };
  return questions;
}
const actionGroups = entries => {
  const verbs = new Map();
  for (const entry of entries) {
    const verb = Array.isArray(entry) ? generatedVerb(entry[0]) || "option" : entry.verb;
    if (!verbs.has(verb)) verbs.set(verb, []);
    verbs.get(verb).push(entry);
  }
  return [...verbs.values()].flatMap(group => Array.from({ length: Math.ceil(group.length / 16) }, (_, i) =>
    group.slice(i * 16, (i + 1) * 16)));
};
const groupEntries = groups => groups.map((group, i) => [`group:${i}`,
  `Browse ${generatedVerb(group[0][0]) || "prepared"} targets: ${group.map(([id]) => id).join(", ")}. Choose an exact action next; browsing executes nothing.`]);
const GENERATED_DESCRIPTION = "-".repeat(192), CORE_ALERT_BYTES = 2048;

function routineEvidence(value, counts) {
  if (typeof value === "number") return value;
  if (Array.isArray(value)) return value.map(child => routineEvidence(child, counts));
  if (!object(value)) return value;
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "provenance" && object(child)) {
      if (typeof child.evidenceId === "string") counts.digests++;
      result[key] = routineEvidence(pick(child, ["originId", "observedAt", "arrivedAt"]), counts);
    } else if (key === "lineage" || key === "covariance" || key === "evidenceIds" || key === "measurement") counts.fields++;
    else result[key] = routineEvidence(child, counts);
  }
  return result;
}

function directiveReference(value, ordered, path) {
  if (sameJSON(value, ordered)) return { sameAs: path };
  if (!object(value) || !object(ordered)) return value;
  const overrides = Object.fromEntries(Object.entries(value).filter(([k, v]) => !sameJSON(v, ordered[k])));
  const removed = Object.keys(ordered).filter(k => !Object.hasOwn(value, k));
  if (Object.keys(overrides).length + removed.length >= Object.keys(value).length) return value;
  return { sameAs: path, ...(Object.keys(overrides).length ? { overrides } : {}), ...(removed.length ? { removed } : {}) };
}

function directiveReferences(base, flight, systems) {
  const directive = base.fleetDirective || {};
  return {
    ...(flight !== undefined ? { flight: directiveReference(flight, directive.flight, "fleetDirective.flight") } : {}),
    ...(systems !== undefined ? { systems: directiveReference(systems, directive.systems, "fleetDirective.systems") } : {}),
  };
}

function boundedFlight(value, limit) {
  if (!object(value) || Buffer.byteLength(JSON.stringify(value)) <= limit) return value;
  return {
    ...(value.sameAs ? { sameAs: value.sameAs } : {}),
    ...Object.fromEntries(Object.entries(pick(value, ["mode", "bodyId", "contactId", "layer", "startedAt", "revision"]))
      .map(([k, v]) => [k, typeof v === "string" ? clip(v, 64) : typeof v === "number" ? v : null])),
    ...(Array.isArray(value.legs) ? { legCount: value.legs.length } : {}),
    omitted: "Detail exceeds the minimal budget; own inspection has the exact value.",
  };
}

function fireControlSummary(fireControl, keptIds, limit, floor = MINIMAL.fireTargets, reasons = Infinity) {
  if (!object(fireControl)) return fireControl;
  const { targets = [], ...rest } = fireControl, withheld = {};
  const summary = { targets: targets.length, pulsesEmitted: 0, evaluated: 0, eligible: 0 };
  for (const t of targets) {
    for (const k of ["pulsesEmitted", "evaluated", "eligible"]) summary[k] += Number.isFinite(t[k]) ? t[k] : 0;
    for (const [reason, n] of Object.entries(t.withheld || {})) withheld[reason] = (withheld[reason] || 0) + (Number.isFinite(n) ? n : 0);
  }
  const engaged = t => (t.pulsesEmitted > 0) + (t.eligible > 0);
  const kept = targets.filter(t => keptIds.has(t.contactId) || engaged(t))
    .sort((a, b) => engaged(b) - engaged(a) || (b.pulsesEmitted || 0) - (a.pulsesEmitted || 0) ||
      (b.at ?? -Infinity) - (a.at ?? -Infinity) || String(a.contactId).localeCompare(String(b.contactId)))
    .slice(0, Math.max(limit, floor));
  const counts = { digests: 0, fields: 0 };
  const withheldReasons = Object.entries(withheld).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  return routineEvidence({
    ...(floor ? rest : {}), summary: {
      ...summary, withheld: Object.fromEntries(withheldReasons.slice(0, reasons)
        .map(([k, n]) => [clip(k, 48), n]).sort(([a], [b]) => a.localeCompare(b))),
      ...(withheldReasons.length > reasons ? { omittedWithheldReasons: withheldReasons.length - reasons } : {}),
    },
    targets: kept, omittedTargets: targets.length - kept.length,
  }, counts);
}

function receiverSummary(base, { ordered, table, fresh, candidates }, caps) {
  const counts = { digests: 0, fields: 0 }, ev = value => routineEvidence(value, counts);
  const own = base.own, inventory = own.inventory || [], omitted = {};
  const types = new Map();
  for (const m of inventory) {
    const g = types.get(m.type) || { type: m.type, count: 0, operational: 0, hp: 0, maxHp: 0 };
    g.count++; g.operational += m.hp > 0 ? 1 : 0; g.hp += m.hp || 0; g.maxHp += m.maxHp || 0;
    types.set(m.type, g);
  }
  const hardware = capped([...types.values()].sort((a, b) => String(a.type).localeCompare(String(b.type)))
    .map(g => ({ ...g, type: clip(g.type, 24), hp: Math.round(g.hp * 10) / 10, maxHp: Math.round(g.maxHp * 10) / 10 })), caps.hardwareTypes);
  const cargo = capped(own.cargoModules || [], caps.cargoModules);
  const receipts = own.captureReceipts || [];
  const { flight, systems } = directiveReferences(base, own.flight, own.systems);
  const summarized = caps.full ? ev(pick(own, ["captureTarget", "extraction", "incomingBeams", "flightProgress"])) : {
    ...(object(own.captureTarget) ? { captureTarget: ev(pick(own.captureTarget, ["bodyId", "cargoId", "status", "evidenceEpoch"])) } : {}),
    ...(object(own.extraction) ? {
      extraction: ev(pick(own.extraction, ["bodyId", "active", "excavation", "requiredExcavation",
        "coupling", "requiredCoupling", "complete", "blockedByOpposing", "status", "reason", "lastAt"])),
    } : {}),
    ...(object(own.flightProgress) ? { flightProgress: ev(pick(own.flightProgress, ["status", "leg", "legs", "reason", "updatedAt"])) } : {}),
    ...(object(own.incomingBeams) ? {
      incomingBeams: ev({
        ...pick(own.incomingBeams, ["receipts", "omittedGroups"]),
        groups: (own.incomingBeams.groups || []).slice(0, 3).map(g => pick(g, ["bearing", "bearingSigma", "receipts", "lastAt", "receivedEnergy"])),
      }),
    } : {}),
  };
  for (const v of Object.values(summarized)) for (const k of ["status", "reason", "bodyId", "cargoId"]) if (object(v) && v[k] !== undefined) v[k] = clip(v[k], 64);
  const coreOwn = {
    ...ev(pick(own, ["id", "layer", "x", "y", "vx", "vy", "flightRevision", "groupTopologyRevision", "flightRecovery",
      "authorityRevision", "shieldBank", "mass", "acceleration"])), ...(own.name !== undefined ? { name: clip(own.name, 48) } : {}),
    ...summarized,
    ...(flight !== undefined ? { flight: boundedFlight(flight, caps.flightBytes) } : {}),
    ...(systems !== undefined ? { systems: boundedFlight(systems, caps.systemsBytes) } : {}),
    hardware: hardware.kept, moduleCount: inventory.length, cargoModuleCount: (own.cargoModules || []).length,
    ...(cargo.kept.length ? { cargoModules: cargo.kept.map(c => ev(pick(c, ["moduleId", "cargoId", "bodyId"]))) } : {}),
    ...(receipts.length ? { captureReceiptCount: receipts.length, ...(caps.full ? { lastCaptureReceipt: ev(receipts.at(-1)) } : {}) } : {}),
    ...(own.fireControl !== undefined ? { fireControl: fireControlSummary(own.fireControl, new Set(), 0, caps.fireTargets, caps.withheldReasons) } : {}),
  };
  if (hardware.omitted) omitted.hardwareTypes = hardware.omitted;
  if (cargo.omitted) omitted.cargoModules = cargo.omitted;
  const targets = new Set((candidates || []).map(c => c.target));
  const offeredTarget = id => targets.has(id) || [...targets].some(t => t.endsWith(`:${id}`));
  const kept = capped(ordered, Math.max(caps.contacts, ordered.filter(c => offeredTarget(c.id)).length));
  const friendlyAll = [...(base.intelligence.friendly || [])].filter(f => f.id !== own.id)
    .sort((a, b) => Math.hypot(a.x - own.x, a.y - own.y) - Math.hypot(b.x - own.x, b.y - own.y) || String(a.id).localeCompare(String(b.id)));
  const friendly = capped(friendlyAll, caps.friendly);
  const survey = base.intelligence.survey || {};
  const surveyCandidates = capped([...(survey.candidates || [])].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0) ||
    String(a.bodyId).localeCompare(String(b.bodyId))), caps.surveyCandidates);
  const referencedText = JSON.stringify([own.flight, own.captureTarget, own.extraction, base.fleetDirective?.flight,
    base.fleetDirective?.moduleMissions, base.standingOrders]);
  const bodyList = base.bodies || [];
  const named = bodyList.filter(b => offeredTarget(b.id) || referencedText.includes(`"${b.id}"`) || referencedText.includes(`"body:${b.id}"`));
  const near = bodyList.filter(b => !named.includes(b) && b.kind !== "star" && b.layer === own.layer && Number.isFinite(b.x))
    .sort((a, b) => Math.hypot(a.x - own.x, a.y - own.y) - Math.hypot(b.x - own.x, b.y - own.y) || String(a.id).localeCompare(String(b.id)))
    .slice(0, caps.nearestBodies);
  const bodies = capped([...named, ...near], Math.max(caps.bodies, named.length));
  const compactBody = b => Object.fromEntries(Object.entries(pick(b, ["id", "kind", "parentId", "radius", "layer", "x", "y", "vx", "vy"]))
    .map(([k, v]) => [k, typeof v !== "number" ? clip(v, 64) : ["x", "y", "radius"].includes(k) ? Math.round(v) : Number(v.toPrecision(4))]));
  const alerts = capped([...(base.alerts || [])].sort((a, b) => Number(!!b.active) - Number(!!a.active) ||
    Number(!!b.core) - Number(!!a.core) || (b.severity ?? 0) - (a.severity ?? 0)), caps.alerts);
  const events = capped(base.events || [], caps.events);
  const catalogue = base.actionCatalogue;
  const generated = {};
  for (const a of catalogue?.offered || []) if (!["option", "prepared"].includes(a.verb)) generated[a.verb] = (generated[a.verb] || 0) + 1;
  const catalogueOmitted = capped(catalogue?.omitted || [], caps.omitted);
  const intelligence = base.intelligence;
  const surveyFix = object(survey.fix) && !caps.full ? pick(survey.fix, ["bodyId", "confidence", "status", "updatedAt"]) : survey.fix ?? null;
  return {
    own: coreOwn,
    contacts: table(kept.kept),
    intelligence: {
      contactCount: ordered.length, freshContactCount: ordered.filter(fresh).length,
      friendly: friendly.kept.map(f => ev(pick(f, ["id", "layer", "x", "y", "vx", "vy", "epoch"]))), friendlyCount: friendlyAll.length,
      survey: {
        fix: ev(surveyFix), candidates: surveyCandidates.kept.map(c => ev(pick(c,
          ["bodyId", "observations", "confidence", "status", "updatedAt"]))), candidateCount: (survey.candidates || []).length,
      },
      messageCount: (intelligence.messages || []).length, operationCount: (intelligence.operations || []).length,
      rawBearingCount: intelligence.rawBearingCount ?? 0,
      ...pick(intelligence, ["retiredContactCount", "contactAliasCount"]),
    },
    bodies: bodies.kept.map(compactBody),
    events: events.kept.map(e => clip(e, 32)),
    alerts: alerts.kept.map(a => caps.alertDetail ? ev(a) : ev({
      ...pick(a, ["severity", "core", "active", "detectedAt"]),
      id: clip(a.id, 64), event: clip(a.event, 32),
    })),
    generated, catalogueOmitted,
    compaction: {
      omittedContacts: kept.omitted, omittedMessages: (intelligence.messages || []).length,
      omittedOperations: (intelligence.operations || []).length, omittedFriendly: friendly.omitted,
      omittedSurveyCandidates: surveyCandidates.omitted, omittedBodies: bodyList.length - bodies.kept.length,
      omittedAlerts: alerts.omitted, ...(caps.alertDetail ? {} : { omittedAlertDetails: alerts.kept.length }),
      omittedEvents: events.omitted, omittedFireControlTargets: Math.max(0, (own.fireControl?.targets?.length ?? 0) - caps.fireTargets), ...omitted,
      ...(candidates?.length ? { offeredTargets: candidates.length } : {}),
    },
  };
}

function minimalState(base, options, caps = MINIMAL) {
  const r = receiverSummary(base, options, caps);
  const catalogue = base.actionCatalogue;
  const catalogueOmitted = r.catalogueOmitted;
  return {
    ...pick(base, ["version", "time", "hpLoss", "urgent", "acquisition"]),
    ...(base.decisionAid && options.compactAid ? { decisionAid: options.compactAid(base.decisionAid) } : {}),
    own: r.own, contacts: r.contacts, intelligence: r.intelligence, bodies: r.bodies,
    fleetDirective: options.compactDirective,
    standingOrders: base.standingOrders,
    events: r.events, alerts: r.alerts,
    actions: (base.actions || []).map(a => ({ id: a.id })),
    ...(base.wakeConditions ? { wakeConditions: base.wakeConditions.map(w => ({ id: w.id ?? null })) } : {}),
    ...(catalogue ? {
      actionCatalogue: {
        offered: (catalogue.offered || []).filter(a => ["option", "prepared"].includes(a.verb))
          .map(a => pick(a, ["id", "verb", "choiceId", "axis"])), generated: r.generated,
        ...(caps.omitted ? { omitted: catalogueOmitted.kept } : {}), ...(catalogueOmitted.omitted || !caps.omitted ? { omittedCount: (catalogue.omitted || []).length } : {}),
        ...pick(catalogue, ["limit"]),
      },
    } : {}),
    contextCompaction: { level: caps.level, ...r.compaction },
  };
}

function coreAlertEscalations(alerts) {
  const out = [], active = (alerts || []).filter(a => a.active && a.core);
  let used = 0;
  for (const [i, alert] of active.entries()) {
    const description = `Core ${alert.event}: assess ${JSON.stringify(alert.detail)} within the fleet mission and existing authority; detection alone does not require evasion.`;
    const size = Buffer.byteLength(JSON.stringify(description));
    if (used + size > CORE_ALERT_BYTES - 320) {
      out.push({ description: `${active.length - i} more active core alert(s) (${active.slice(i).map(a => clip(String(a.event), 32)).slice(0, 4).join(", ")}${active.length - i > 4 ? ", …" : ""}); details omitted here, not absent; see state alerts and own inspection.` });
      break;
    }
    out.push({ description }); used += size;
  }
  return out;
}

function programFit(program, { directive = {}, limits, model = "Decision-1", reserveBytes = RECEIVER_RESERVE_BYTES, author = "commander" } = {}) {
  const watch = program?.watch;
  if (!watch) return { fits: true, reviews: [], issues: [] };
  const context = new ModelContext(model, limits || decisionLimits);
  const options = watch.options || [], responses = program.responses || [], verbs = watch.verbs || [];
  const original = directive.program ?? program;
  const fleetDirective = { ...directive, program: original };
  const compactDirective = sameJSON(original, program) ? { ...fleetDirective, program: { sameAs: "standingOrders" } } : fleetDirective;
  const offered = [...options.map(o => ({ id: o.id, verb: "option", choiceId: o.id, axis: optionAxis(o) })),
    ...responses.map(r => ({ id: r.id, verb: "prepared", choiceId: `@prepared:${r.id}` }))];
  const generatedSlots = verbs.length ? Math.max(0, 64 - offered.length) : 0;
  const base = {
    version: 1, time: 0, hpLoss: 0, urgent: false,
    own: { id: "", layer: 0, inventory: [], flight: fleetDirective.flight, systems: fleetDirective.systems },
    intelligence: { friendly: [], survey: {}, messages: [], operations: [], rawBearingCount: 0 },
    bodies: [], fleetDirective, standingOrders: program, events: [], alerts: [],
    actions: responses.map(r => ({ id: r.id })), wakeConditions: (watch.wakeWhen || []).map(w => ({ id: w.id })),
    actionCatalogue: {
      offered: [...offered, ...Array.from({ length: generatedSlots }, (_, i) =>
        ({ id: `generated-${i}`, verb: verbs[i % verbs.length], choiceId: `@generated-${i}` }))], omitted: [], limit: 64,
    },
  };
  const programState = minimalState(base, { ordered: [], table: rows => ({ columns: [], rows }), fresh: () => false, compactDirective }, CORE);
  const eligible = [...(watch.escalations || []), { description: "-".repeat(CORE_ALERT_BYTES) }];
  const reviews = [];
  const textWakes = (watch.wakeWhen || []).filter(w => w.condition?.type === "text");
  if (textWakes.length) reviews.push(["text-wakes", textWakeQuestions(textWakes)]);
  const entries = [
    ...options.map(o => [o.id, `${o.label}: choose when ${o.chooseWhen}`]),
    ...responses.map(r => [`@prepared:${r.id}`, r.description]),
    ...Array.from({ length: generatedSlots }, (_, i) => [`@generated-${i}`, GENERATED_DESCRIPTION])];
  const axes = watchAxes(watch);
  if (axes.length > 1) {
    reviews.push(["axes", axisQuestions(entries.map(([id, description], i) => ({
      id, description, axis: i < options.length ? optionAxis(options[i]) :
        i < options.length + responses.length ? "action" : axes[(i - options.length - responses.length) % axes.length],
    })), true, eligible)]);
  } else if (entries.length > 16) {
    const groups = actionGroups(entries);
    reviews.push(["action-groups", { action: { instructions: ACTION_INSTRUCTIONS,
      options: actionOptions(groupEntries(groups), eligible) } }, []]);
    reviews.push(["actions", { action: { instructions: ACTION_INSTRUCTIONS,
      options: actionOptions(groups[0], eligible) } }, base.actionCatalogue.offered.slice(0, 16)]);
  } else reviews.push(["options", { action: { instructions: ACTION_INSTRUCTIONS, options: actionOptions(entries, eligible) } }]);
  if (textWakes.length) {
    const [wakeReview] = reviews.splice(0, 1);
    reviews[0][1] = { ...wakeReview[1], ...reviews[0][1] };
  }
  const bytes = value => Buffer.byteLength(JSON.stringify(value ?? null));
  const generatedBytes = generatedSlots ? bytes(base.actionCatalogue.offered.slice(offered.length)) +
    bytes(Object.fromEntries(Array.from({ length: generatedSlots }, (_, i) => [`@generated-${i}`, GENERATED_DESCRIPTION]))) : 0;
  const fields = [["orders", program.orders], ["briefing", program.briefing], ...Object.entries(watch).map(([k, v]) =>
    [k === "verbs" && generatedBytes ? `watch.verbs (${generatedSlots} generated action slots)` : `watch.${k}`, v, k === "verbs" ? generatedBytes : 0]),
    ["responses", program.responses], ["authority", program.authority],
    ["fleetDirective.flight", fleetDirective.flight], ["fleetDirective.systems", fleetDirective.systems],
    ["fleetDirective.moduleMissions", fleetDirective.moduleMissions],
    ...(compactDirective.program?.sameAs ? [] : [["fleetDirective.program (original before amendment)", original]])]
    .filter(([, v]) => v !== undefined).map(([path, v, extra = 0]) => ({ path, bytes: bytes(v) + extra })).filter(f => f.bytes > 2)
    .sort((a, b) => b.bytes - a.bytes);
  const issues = [];
  for (const [review, questions, candidates] of reviews) {
    const state = {
      ...programState, ...(candidates ? {
        actionCatalogue: {
          ...programState.actionCatalogue, offered: candidates, total: base.actionCatalogue.offered.length,
        },
      } : {}),
      receiverStateReserve: "-".repeat(reserveBytes),
    };
    const wire = Object.entries(questions).filter(([, q]) => Object.keys(q.options).length > 1);
    if (!wire.length) continue;
    const requests = [{
      state, questions: Object.fromEntries(wire.map(([id, q]) =>
        [id, { type: "choice", instructions: q.instructions, criteria: q.options }])), model,
    }];
    const sizes = requests.map(bytes), largest = Math.max(...sizes);
    const total = sizes.reduce((n, size) => n + size + context.limits.framingTokens + context.limits.outputTokens, 0);
    const totalLimit = context.limits.totalInputTokens ?? Infinity;
    const overBy = Math.max(largest - context.capacity, Math.ceil((total - totalLimit) / requests.length), 0);
    reviews[reviews.findIndex(r => r[0] === review)] = { review, requests: requests.length, largestBytes: largest, totalBytes: total, overBy };
    if (!overBy) continue;
    const shorten = fields.slice(0, 6).map(f => `${f.path} ${f.bytes}`).join(", ");
    issues.push({
      code: "CAPTAIN_INPUT_LIMIT", path: textWakes.length && review === "text-wakes" ? "watch.wakeWhen" : "captain",
      review, actual: largest, budget: context.capacity, requests: requests.length, totalBytes: total,
      ...(Number.isFinite(totalLimit) ? { totalBudget: totalLimit } : {}), reserveBytes, overBy, fields: fields.slice(0, 8),
      message: `Decision1 ${review} review would need ${largest} bytes per request (${requests.length} request${requests.length > 1 ? "s" : ""}, ${total} total including ${context.limits.framingTokens} framing each), including ${reserveBytes} reserved for minimal receiver state; limit ${context.capacity} per request${Number.isFinite(totalLimit) ? ` and ${totalLimit} total` : ""}. Over by ${overBy} bytes per request.`,
      recovery: `${author === "captain" ? "Shorten your own watch additions" : "Shorten the commander-authored fields"} by at least ${overBy} bytes (largest: ${shorten}).${generatedBytes ? " Removing watch.verbs removes its generated slots." : ""}${author === "captain" ? " Fleet-directive entries and text are retained automatically; do not resend them." : ""} Orders are never truncated by the engine; the watch is rejected instead.`,
    });
  }
  return {
    fits: !issues.length, reserveBytes, programStateBytes: Buffer.byteLength(JSON.stringify(programState)),
    capacity: context.capacity, reviews, issues,
  };
}

function commandProgramIssues(command, shipFor, { time, ...options } = {}) {
  const issues = [];
  for (const [i, group] of (Array.isArray(command?.groups) ? command.groups : []).entries()) {
    const briefing = group?.briefing;
    const hasBrief = typeof briefing === "string" && briefing.trim() && briefing.length <= 1000;
    if (!group || !Commands.hasOrder(group)) continue;
    for (const id of Array.isArray(group.shipIds) ? group.shipIds : []) {
      const ship = shipFor(id);
      if (!ship || !group.captain && !ship.captain?.program?.watch) continue;
      let fit;
      try {
        const { program, directive } = Commands.effectiveCaptainDirective(ship, group, time);
        if (!program.watch || program.mode === "hold") continue;
        fit = programFit(program, { ...options, directive });
      } catch { break; }
      const base = `groups[${i}]`;
      issues.push(...fit.issues.map(issue => ({
        ...issue, shipId: id,
        path: hasBrief ? `${base}.briefing` : `${base}.captain${issue.path === "watch.wakeWhen" ? ".watch.wakeWhen" : ""}`,
        fields: issue.fields.map(f => ({
          ...f, path: f.path.startsWith("fleetDirective.") ? f.path :
            hasBrief && f.path === "briefing" ? `${base}.briefing` : group.captain ? `${base}.captain.${f.path}` : `standingOrders.${f.path}`,
        })),
      })));
      if (fit.issues.length) break;
    }
  }
  return issues;
}

module.exports = {
  pick, capped, clip, sameJSON, routineEvidence, directiveReference, directiveReferences,
  boundedFlight, fireControlSummary, receiverSummary, minimalState,
  MINIMAL, CORE, RECEIVER_RESERVE_BYTES,
  ACTION_INSTRUCTIONS, textWakeQuestions, generatedGuides, generatedVerb, actionInstructions,
  actionOptions, axisQuestions, actionGroups, groupEntries, GENERATED_DESCRIPTION, CORE_ALERT_BYTES,
  coreAlertEscalations, programFit, commandProgramIssues,
};
