"use strict";
const Orders = require("./captain-orders.js");
const Play = require("./play-state.js");
const finite = Number.isFinite;
const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
const choiceId = action => action.verb === "option" ? action.target : `@${action.verb}:${action.target}`;
function geometry(packet, contact) {
  const age = packet.time - contact.epoch, own = packet.own;
  const comparable = contact.kind !== "bearing" && contact.layer === own.layer && age >= 0 &&
    [age, contact.x, contact.y, contact.vx, contact.vy, own.x, own.y, own.vx, own.vy].every(finite);
  const fire = contact.fireControl, staleFire = finite(fire?.evaluatedAt) && fire.evaluatedAt !== packet.time;
  const base = { id: contact.id, ageSeconds: round(age), layer: contact.layer,
    bearingOnly: contact.kind === "bearing",
    fire: { status: staleFire ? "unknown" : fire?.eligible === true ? "met" : fire?.eligible === false ? "unmet" : "unknown",
      reasons: staleFire ? ["stale-fire-forecast"] : (fire?.reasons || []).slice(0, 4),
      omittedReasons: staleFire ? fire?.reasons?.length || 0 : Math.max(0, (fire?.reasons?.length || 0) - 4) } };
  if (!comparable) return { ...base, rangeKm: null, closingKmS: null, cpaSeconds: null, missKm: null,
    basis: "Unknown relative geometry: bearing-only, other layer, future epoch or missing kinematics." };
  const x = contact.x + contact.vx * age - own.x, y = contact.y + contact.vy * age - own.y;
  const vx = contact.vx - own.vx, vy = contact.vy - own.vy, range = Math.hypot(x, y), v2 = vx * vx + vy * vy;
  const t = v2 > 0 ? Math.max(0, -(x * vx + y * vy) / v2) : null;
  return { ...base, rangeKm: round(range), closingKmS: range > 0 ? round(-(x * vx + y * vy) / range) : 0,
    cpaSeconds: round(t), missKm: t === null ? null : round(Math.hypot(x + vx * t, y + vy * t)),
    positionSigmaKm: contact.positionSigma ?? null, velocitySigmaKmS: contact.velocitySigma ?? null,
    uncertaintyEnvelopeKm: finite(contact.positionSigma) && finite(contact.velocitySigma) ?
      round(3 * (contact.positionSigma + age * contact.velocitySigma)) : null,
    basis: age <= 30 ? "Fresh delivered estimate, linear constant velocity; not impact, firing or hit prediction." :
      "Stale delivered estimate extrapolation; not fresh targeting evidence." };
}
function consequence(orders, packet) {
  const parts = [];
  if (orders.flight) {
    parts.push(`Replaces flight with ${orders.flight.mode}; ${packet.own.flight?.mode === "capture" ? "interrupts capture" : "new flight clock"}.`);
    if (packet.own.flight?.mode === "strike") parts.push("Replacing strike ends its arming latch.");
  } else parts.push("Retains flight/capture clocks.");
  if (orders.systems?.laser) parts.push(orders.systems.laser.enabled === false ?
    "Withholds laser fire." : "Eligible lasers may emit and expose this hull; no guaranteed shot or kill.");
  if (orders.systems?.deceiver?.effect === "jam") parts.push("Emits jamming/noise and own signature; no inferred jammer range.");
  if (orders.systems?.shield || Object.values(orders.moduleMissions || {}).some(m => m?.strategy))
    parts.push("Changes shield coverage; shields do not stop warheads and can block own lasers.");
  return parts.join(" ");
}
function prediction(orders, packet) {
  const flight = orders.flight, own = packet.own;
  const first = flight?.mode === "sequence" ? flight.legs?.[0] : flight;
  if (first?.mode === "waypoint" && first.point?.layer === own.layer &&
      [first.point.x, first.point.y, own.x, own.y].every(finite))
    return { destinationRangeKm: round(Math.hypot(first.point.x - own.x, first.point.y - own.y)),
      basis: "Distance to the delivered navigation destination, not an arrival-time or guidance proof." };
  if (first?.mode !== "burn" || ![first.duration, first.heading, first.power, own.acceleration].every(finite) ||
      first.duration < 0 || first.duration > 600) return null;
  const t = first.duration, a = own.acceleration * first.power * (first.emergencyPower ? 1.5 : 1);
  const dx = .5 * a * t * t * Math.cos(first.heading), dy = .5 * a * t * t * Math.sin(first.heading);
  const target = (packet.contacts || []).filter(c => c.kind !== "bearing" && c.layer === own.layer &&
    packet.time >= c.epoch && packet.time - c.epoch <= 30 &&
    [c.x, c.y, c.vx, c.vy, c.epoch].every(finite))
    .sort((a, b) => Math.hypot(a.x - own.x, a.y - own.y) - Math.hypot(b.x - own.x, b.y - own.y))[0];
  let rangeGainKm = null, postBurnCpaSeconds = null, postBurnMissKm = null;
  if (target) {
    const age = packet.time - target.epoch + t;
    const x = target.x + target.vx * age - own.x - own.vx * t;
    const y = target.y + target.vy * age - own.y - own.vy * t;
    rangeGainKm = round(Math.hypot(x - dx, y - dy) - Math.hypot(x, y));
    const vx = target.vx - own.vx - a * t * Math.cos(first.heading);
    const vy = target.vy - own.vy - a * t * Math.sin(first.heading), v2 = vx * vx + vy * vy;
    if (v2 > 0) {
      const after = Math.max(0, -((x - dx) * vx + (y - dy) * vy) / v2);
      postBurnCpaSeconds = round(t + after);
      postBurnMissKm = round(Math.hypot(x - dx + vx * after, y - dy + vy * after));
    }
  }
  return { firstBurnSeconds: t, propulsiveDeltaVKmS: round(a * t), contactId: target?.id ?? null,
    rangeGainVersusCoastKm: rangeGainKm, postBurnCpaSeconds, postBurnMissKm,
    basis: "First scheduled burn only: constant rated acceleration, immediate start then constant velocity; actual tool-round delay still applies. Ignores gravity, guidance, future damage and later legs. Not a forecast validation." };
}
function build(packet, actions) {
  const options = packet.standingOrders?.watch?.options || [], bound = new Map(actions.map(a => [choiceId(a), a]));
  const omitted = new Map((actions.omitted || []).map(o => [o.id, o.reason]));
  const listed = actions.map(action => {
    const option = options.find(o => o.id === action.target), orders = action.decision.orders || {};
    const activates = (kind, patch, old) => patch?.enabled === true && old?.enabled === false ||
      patch?.active === true && old?.active === false ||
      kind === "deceiver" && old?.effect === "none" && typeof patch?.effect === "string" && patch.effect !== "none";
    const enablesNewSystem = Object.entries(orders.systems || {}).some(([kind, patch]) =>
      activates(kind, patch, packet.own.systems?.[kind])) ||
      Object.entries(orders.moduleMissions || {}).some(([id, patch]) => {
        const module = packet.own.inventory?.find(m => m.id === id);
        return activates(module?.type, patch, module?.mission);
      });
    return { id: choiceId(action), executable: "met",
      precondition: { status: option?.precondition ? "met" : "unknown",
        reason: option?.precondition ? "Authored structured condition and receiver-local binding gates met." :
          "Execution gates met; prose chooseWhen still needs mission judgment." },
      consequence: consequence(orders, packet), prediction: prediction(orders, packet), changesFlight: !!orders.flight,
      ...(/^(home-on-jam|jam-close):/.test(action.target) ? { purpose: action.description } : {}),
      enablesNewSystem };
  });
  for (const option of options) if (!bound.has(option.id)) listed.push({ id: option.id, executable: "unmet",
    precondition: { status: omitted.get(option.id) === "precondition-not-met" ? "unmet" : "unknown",
      reason: omitted.get(option.id) || "Not in this receiver's executable catalogue." },
    consequence: "Unavailable; retain orders or inspect the blocker.", changesFlight: !!option.change?.flight });
  // Prefer no flight replacement or new activation; mission judgment still belongs to the captain.
  const authored = new Map(options.map((o, i) => [o.id, i]));
  listed.sort((a, b) => Number(a.executable !== "met") - Number(b.executable !== "met") ||
    Number(a.changesFlight) - Number(b.changesFlight) || Number(!!a.enablesNewSystem) - Number(!!b.enablesNewSystem) ||
    (authored.get(a.id) ?? 1000) - (authored.get(b.id) ?? 1000));
  const inventory = packet.own.inventory || [], live = inventory.filter(m => m.hp > 0);
  const contacts = (packet.contacts || []).map(c => geometry(packet, c)).sort((a, b) =>
    Number(b.ageSeconds !== null && b.ageSeconds >= 0 && b.ageSeconds <= 30) -
      Number(a.ageSeconds !== null && a.ageSeconds >= 0 && a.ageSeconds <= 30) ||
    Number(b.closingKmS > 0) - Number(a.closingKmS > 0) ||
    (a.cpaSeconds ?? Infinity) - (b.cpaSeconds ?? Infinity) || String(a.id).localeCompare(String(b.id)));
  const shields = live.filter(m => m.type === "shield");
  const beam = packet.own.incomingBeams?.groups?.find(g => finite(g.bearing) && packet.time >= g.lastAt && packet.time - g.lastAt <= 30);
  const coverage = beam ? Orders.protectiveCoverage(packet.own, packet.public?.rules || {}, { at: packet.time, bearing: beam.bearing }) : null;
  const fusePolicy = packet.public?.rules?.fusePolicy;
  const control = Orders.autonomySummary(packet.own, packet.standingOrders);
  const cues = Play.sensorCueDiagnostics(Play.captain(packet), packet.own);
  const cueAges = cues.slice(0, 4).map(c => ({ moduleId: c.moduleId, cue: c.cue,
    originalAgeSeconds: c.cueOriginalAgeSeconds, independentAgeSeconds: c.independentAgeSeconds,
    deliveredAgeSeconds: c.evidenceAgeSeconds, staleIndependentAcquisition: c.staleIndependentAcquisition }));
  return { version: "receiver-decision-aid-v3", epoch: packet.time, receiverId: packet.own.id,
    control: { line: control.line, reflexes: control.reflexes, modelWatch: control.modelWatch,
      ...(packet.standingOrders?.authority?.evasion ? { evasionLimits: packet.standingOrders.authority.evasion } : {}),
      next: control.next }, cueAges, omittedCueAges: Math.max(0, cues.length - cueAges.length),
    scope: "Own hardware and this receiver's delivered evidence only. No hidden truth or other receivers' intelligence.",
    rankBasis: "Executable, preserves current flight/capture, avoids activating disabled systems, then authored order. Ranking is not a tactical mandate; read chooseWhen and the verbatim directive.",
    workflow: "Use the directive and delivered facts to judge whether a change is needed; executable means permitted, not required. submit_decision({optionId,reason}) validates an offered response in one call. continue retains orders; escalate retains orders and requests commander review through own captain-attention, with no radio recipient. A Decision-1 wake asks this captain, not the commander. Aim for 0–2 calls, including completion; inspect missing or novel evidence. Unknown is not unmet. Prose chooseWhen still needs judgment. Compile the watch in planning without taking a physical action. Stage any new protective action within delegated authority before submitting it.",
    own: { kinematics: Object.fromEntries(["layer", "x", "y", "vx", "vy"].map(k => [k, packet.own[k] ?? null])),
      accelerationKmS2: packet.own.acceleration ?? null, flight: packet.own.flight?.mode ?? null,
      shields: { modules: shields.length, bank: packet.own.shieldBank ?? null,
        enabled: shields.filter(m => m.mission?.enabled).length,
        incomingCoverage: coverage ? { fraction: coverage.fraction, bearing: coverage.bearing,
          bearingSigma: beam.bearingSigma ?? null,
          basis: "Own modules at the received point bearing; uncertainty may change coverage. Not a forecast of future incident power." } : null,
        charges: shields.slice(0, 8).map(m => ({ id: m.id, charge: m.shieldCharge ?? null,
          heading: m.mission?.heading ?? null, width: m.mission?.width ?? null, lastHit: m.lastHit ?? null })),
        omittedBanks: Math.max(0, shields.length - 8), capacityPerModule: packet.public?.rules?.shieldCapacity ?? null },
      warheads: { operational: live.filter(m => m.type === "warhead").length,
        fusePolicy: fusePolicy ?? null,
        armPolicy: fusePolicy === "strike-armed-v1" ?
          packet.own.flight?.mode === "strike" ? packet.own.flight.arm ?? "terminal" : "inert outside strike" :
          "Legacy or unspecified fuse policy; do not infer strike-only arming.",
        armRangeKm: fusePolicy === "strike-armed-v1" && packet.own.flight?.mode === "strike" ? packet.own.flight.armRange ?? 100 : null,
        armedState: packet.own.strikeState ?? "not delivered; do not infer an arming latch" },
      capture: { task: packet.own.flight?.mode === "capture", progress: packet.own.captureProgress ?? null,
        cargoCount: packet.own.cargoModules?.length ?? 0 } },
    contacts: contacts.slice(0, 8), omittedContacts: Math.max(0, contacts.length - 8),
    options: [{ id: "continue", executable: "met", precondition: { status: "unknown",
      reason: "Whether standing orders suffice is a mission judgment." }, consequence: "Retains all standing orders and clocks." },
    ...listed.slice(0, 12)], omittedOptions: Math.max(0, listed.length - 12),
    completeEvidence: { tool: "inspect", kind: "evidence", facet: "full",
      options: { kind: "officers", id: packet.own.id, facet: "standing" } } };
}
function compact(aid) {
  if (!aid) return undefined;
  const short = text => text.replace("Retains all standing orders and clocks.", "keep-orders/clocks")
    .replace("Retains flight/capture clocks.", "keep-flight/clocks")
    .replace("Eligible lasers may emit and expose this hull; no guaranteed shot or kill.", "eligible-laser emits/exposes hull; shot/hit unknown")
    .replace("Withholds laser fire.", "laser-off")
    .replace("Emits jamming/noise and own signature; no inferred jammer range.", "jam/noise + own signature; range unknown")
    .replace("Changes shield coverage; shields do not stop warheads and can block own lasers.", "shield; no warhead defence; can block own laser");
  return { version: aid.version, epoch: aid.epoch, receiverId: aid.receiverId,
    control: [aid.control.reflexes, aid.control.modelWatch,
      aid.control.next.slice(0, 2).map(r => [r.when, r.writes, r.blocked || r.blockedWrites || null]),
      ...(aid.control.evasionLimits ? [aid.control.evasionLimits] : [])],
    ...(aid.cueAges.length ? { cueAges: aid.cueAges, omittedCueAges: aid.omittedCueAges } : {}),
    own: { accelerationKmS2: aid.own.accelerationKmS2, shieldBank: aid.own.shields.bank,
      enabledShields: aid.own.shields.enabled, warheads: aid.own.warheads },
    contactColumns: ["id", "ageSeconds", "rangeKm", "closingKmS", "cpaSeconds", "missKm", "uncertaintyEnvelopeKm", "fire"],
    contacts: aid.contacts.slice(0, 2).map(c => [c.id, c.ageSeconds, c.rangeKm, c.closingKmS,
      c.cpaSeconds, c.missKm, c.uncertaintyEnvelopeKm ?? null, c.fire]),
    optionColumns: ["id", "executable", "preconditionStatus", "reason", "consequence", "prediction"],
    options: aid.options.slice(0, 8).map(o => [o.id, o.executable, o.precondition.status,
      o.precondition.reason.startsWith("Execution gates met;") ? "prose" :
        o.id === "continue" ? "mission" : o.precondition.reason.slice(0, 96), short(o.consequence),
      o.prediction ? Object.fromEntries(Object.entries(o.prediction).filter(([k]) => k !== "basis")) : null]),
    omittedContacts: aid.omittedContacts + Math.max(0, aid.contacts.length - 2),
    omittedOptions: aid.omittedOptions + Math.max(0, aid.options.length - 8),
    basis: "Rank: executable, keep-flight, no activation, authored order. Age>30s stale; prose/mission=judgment. Question retains legal choices.",
    predictionBasis: "First burn now, then constant velocity; tool delay applies. No gravity/later legs/future damage; not arrival/guidance/hit proof." };
}
function forChoice(aid) {
  return { version: aid.version, epoch: aid.epoch, receiverId: aid.receiverId,
    control: aid.control, cueAges: aid.cueAges, omittedCueAges: aid.omittedCueAges,
    own: { accelerationKmS2: aid.own.accelerationKmS2, shieldBank: aid.own.shields.bank,
      enabledShields: aid.own.shields.enabled, shieldCapacity: finite(aid.own.shields.capacityPerModule) ?
        aid.own.shields.capacityPerModule * aid.own.shields.modules : null,
      warheads: aid.own.warheads },
    contactColumns: ["id", "ageSeconds", "rangeKm", "closingKmS", "cpaSeconds", "missKm", "fireStatus", "fireReasons"],
    contacts: aid.contacts.map(c => [c.id, c.ageSeconds, c.rangeKm, c.closingKmS, c.cpaSeconds, c.missKm, c.fire.status, c.fire.reasons]),
    optionColumns: ["id", "executable", "preconditionStatus", "reason", "predictedConsequence", "prediction"],
    options: aid.options.map(o => [o.id, o.executable, o.precondition.status,
      o.precondition.reason.startsWith("Execution gates met;") ? "prose" : o.precondition.reason,
      o.consequence.replace("Retains flight/capture clocks.", "keep-flight/clocks"), o.prediction ?? null]),
    reasons: { prose: "Execution gates met; unstructured chooseWhen still needs mission judgment." },
    omittedContacts: aid.omittedContacts, omittedOptions: aid.omittedOptions,
    basis: "Rank: executable, preserves flight, no new activation, authored order. Linear delivered estimates, not hit/impact proof; unknown is not unmet. Directive and complete evidence remain authoritative." };
}
function briefing(original, aid) {
  const { ship, modules, bodies, ...rest } = original;
  const { own, ...decisionAid } = aid;
  return { decisionAid, ...rest, detailAccess: {
    ship: { kind: "ship", id: aid.receiverId, facet: "full" },
    modules: { kind: "modules", id: aid.receiverId }, bodies: { kind: "map", facet: "bodies" } } };
}
module.exports = { build, compact, forChoice, briefing, geometry, prediction, choiceId };
