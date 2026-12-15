"use strict";
const WakeRules = require("./wake-rules.js");
const Catalogue = require("./fleet-catalogue.js");
const { page } = require("./officer-context.cjs");
const { standingOrderSummary } = require("./play-commands.js");
const { contactAge, contactPins } = require("./play-state.js");
const { driveRatedForce } = require("./module-physics.js");
const { SENSOR, RULES } = require("./system-primitives.js");
const { LAW } = require("./spectral-law.js");
const pick = (value, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(value || {}, key)).map(key => [key, value[key]]));

function shipRow(ship) {
  const row = pick(ship, ["id", "name", "alive", "layer", "x", "y", "vx", "vy", "hp", "maxHp",
    "cargoCount", "cargoCapacity", "localFleetId"]);
  if (row.cargoCount === undefined && ship.carryingRelic !== undefined) row.carryingRelic = ship.carryingRelic;
  if (ship.modules) row.modules = Object.fromEntries(Object.entries(ship.modules).filter(([, n]) => n !== 0));
  return row;
}

function shipDetail(ship, command) {
  const draft = command?.groups?.filter?.(g => g?.shipIds?.includes?.(ship.id));
  const standing = pick(ship, ["flight", "flightProgress", "systems", "moduleMissions"]);
  if (standing.systems && ship.modules) standing.systems = Object.fromEntries(Object.entries(standing.systems)
    .filter(([kind]) => !Object.hasOwn(ship.modules, kind) || ship.modules[kind] > 0));
  const inventory = ship.inventory?.map(({ serial, ...hardware }) => hardware), defaults = {};
  if (inventory?.length > 1) for (const key of ["coldSignature", "crossSection", "mass", "structureMass"]) {
    if (inventory[0][key] === undefined || !inventory.every(m => m[key] === inventory[0][key])) continue;
    defaults[key] = inventory[0][key];
    for (const module of inventory) delete module[key];
  }
  return { ...shipRow(ship), inventory, ...(Object.keys(defaults).length ? { inventoryDefaults: defaults } : {}),
    ...(ship.cargoModules?.length ? { cargoModules: ship.cargoModules } : {}), standing,
    ...(draft?.length ? { draft } : {}), captain: pick(ship.captain, ["program", "fleetDirective", "revision"]) };
}

const combatTypes = ["combat-light-received", "combat-shield", "combat-damage", "combat-module-destroyed", "combat-kill"];
const combatNotices = new Set([...combatTypes, "combat-flash", "received-fire", "own-shield-depleting"]);
function recentCombat({ source, time, own, events }) {
  const report = source.turnReport, rollout = report?.rollout ?? source.rollout;
  const ownIds = new Set(own.map(ship => ship.id)), counts = pick(report?.counts, [...combatTypes, "combat-fire"]);
  const received = [], byHull = new Map(), hpLost = new Map();
  for (const event of events) {
    const shipId = event.shipId ?? event.ownBodyId, at = event.at ?? event.time;
    if (!combatNotices.has(event.type) || !ownIds.has(shipId) || !(at >= (report?.startTime ?? time - 120) && at <= time)) continue;
    received.push({ at, shipId, ...pick(event, ["type", "cause", "phenomenon", "incidenceBearing", "incidenceBearingSigma", "energy"]) });
    if (!combatTypes.includes(event.type)) continue;
    if (!Object.hasOwn(report?.counts ?? {}, event.type)) counts[event.type] = (counts[event.type] ?? 0) + 1;
    if (!Object.hasOwn(report?.ships?.[shipId]?.counts ?? {}, event.type)) {
      if (!byHull.has(shipId)) byHull.set(shipId, {});
      const local = byHull.get(shipId);
      local[event.type] = (local[event.type] ?? 0) + 1;
    }
  }
  for (const loss of report?.hardwareLoss ?? []) {
    if (!ownIds.has(loss.shipIdAtStart)) continue;
    hpLost.set(loss.shipIdAtStart, (hpLost.get(loss.shipIdAtStart) ?? 0) + (loss.hpLost ?? 0));
  }
  const affected = own.flatMap(ship => {
    const counts = { ...pick(report?.ships?.[ship.id]?.counts, combatTypes), ...byHull.get(ship.id) };
    const shieldAtStart = report?.shieldAtStart?.[ship.id];
    const shieldCharge = ship.inventory?.reduce((sum, m) => sum + (m.type === "shield" && m.hp > 0 ? m.shieldCharge ?? 0 : 0), 0);
    const shieldNetLoss = Number.isFinite(shieldAtStart) && Number.isFinite(shieldCharge) ? shieldAtStart - shieldCharge : 0;
    if (!Object.keys(counts).length && !hpLost.has(ship.id) && shieldNetLoss <= 0) return [];
    return [{ shipId: ship.id, name: ship.name, ...pick(ship, ["hp", "maxHp", "alive"]), counts,
      hpLost: hpLost.get(ship.id) ?? null,
      ...(Number.isFinite(shieldAtStart) && Number.isFinite(shieldCharge) ?
        { shieldCharge, shieldNetLoss: Math.round(shieldNetLoss * 10) / 10 } : {}) }];
  });
  return { ...pick(report, ["startTime", "endTime"]), ...pick(rollout, ["actualDuration", "interrupted"]),
    stopReasons: [...new Set((rollout?.causes ?? []).map(cause => cause.reason).filter(Boolean))].slice(0, 4),
    counts,
    hulls: { rows: affected.slice(0, 8), omitted: Math.max(0, affected.length - 8) },
    ...(affected.length ? { basis: "Net own HP and shield changes can include non-combat costs; incoming-light receipts supply direction, not identity or range." } : {}),
    events: received.slice(-6),
    omittedEvents: Math.max(0, received.length - 6) };
}

function briefing(view, { draft, draftCurrent, plan, command, revision, error, tutorial }) {
  const { own, contacts, source, time } = view;
  const hulls = own.filter(ship => ship.alive !== false && (!ship.inventory || ship.inventory.some(m => m.hp > 0)));
  const fleet = hulls.slice(0, 12).map(ship => {
    const installed = ship.inventory?.filter(m => m.hp > 0) ?? [];
    return { ...pick(shipRow(ship), ["id", "name", "layer", "modules", "cargoCount", "localFleetId"]),
      liveModuleIds: installed.slice(0, 8).map(m => m.id),
      ...(installed.length > 8 ? { omittedModuleIds: installed.length - 8 } : {}),
      standing: standingOrderSummary(ship, time) };
  });
  const top = contacts.map(contact => ({ contact, age: contactAge(view, contact),
    pinnedBy: contact.stale || contact.sweptClear ? contactPins(view, contact, command?.groups) : undefined }))
    .sort((a, b) => Number(!!b.pinnedBy?.length) - Number(!!a.pinnedBy?.length) || Number(!!a.contact.stale) - Number(!!b.contact.stale) ||
      (a.age ?? Infinity) - (b.age ?? Infinity)).slice(0, 6);
  const contactRows = top.map(({ contact, age, pinnedBy }) => {
    const row = { ...pick(contact, ["id", "kind", "layer", "ownerId", "stale", "sweptClear"]), pinnedBy, ageSeconds: age, rangeKm: null };
    if (contact.kind === "bearing") return { ...row, bearingRad: contact.bearing ?? contact.angle,
      bearingSigmaRad: contact.bearingSigma ?? contact.sigma };
    if (![contact.x, contact.y].every(Number.isFinite)) return row;
    const dt = time - (contact.stateEpoch ?? contact.epoch ?? time);
    const x = contact.x + (contact.vx ?? 0) * dt, y = contact.y + (contact.vy ?? 0) * dt;
    let reference, range = Infinity;
    for (const ship of hulls) if (ship.layer === contact.layer) {
      const distance = Math.hypot(x - ship.x, y - ship.y);
      if (distance < range) { reference = ship; range = distance; }
    }
    return { ...row, positionSigmaKm: contact.positionSigma, ...(reference ? {
      referenceShipId: reference.id, rangeKm: Math.round(range), bearingRad: Math.atan2(y - reference.y, x - reference.x),
    } : { x: contact.x, y: contact.y }) };
  });
  const draftSummary = { current: draftCurrent,
    ...(Number.isSafeInteger(revision) ? { revision } : {}) };
  if (draftCurrent) {
    if (typeof error === "string" && error) draftSummary.error = error.slice(0, 240);
    if (draft.truncated === true && !plan && !command) {
      draftSummary.truncated = true;
      for (const key of ["hulls", "groups", "continued", "held", "duration"])
        if (Number.isSafeInteger(draft[key])) draftSummary[key] = draft[key];
    } else if (source.phase === "deployment") {
      draftSummary.hulls = (plan ?? source.plan)?.ships?.length ?? 0;
    } else {
      for (const [key, field] of [["groups", "groups"], ["continued", "continue"], ["held", "hold"]])
        draftSummary[key] = Array.isArray(command?.[field]) ? command[field].length : 0;
      if (Number.isSafeInteger(command?.duration)) draftSummary.duration = command.duration;
    }
  }
  return { ...pick(source, ["phase", "turn", "time", "submitted", "resolving", "operatorPaused"]), recentCombat: recentCombat(view),
    ...(source.wakeRules ? { wakes: WakeRules.counts(source.wakeRules) } : {}),
    rollout: pick(source.commandLimits, ["minDuration", "maxDuration", "defaultDuration", "durations", "maxPreviewHorizon"]),
    fleet: { rows: fleet, total: hulls.length, omitted: hulls.length - fleet.length },
    contacts: { rows: contactRows, total: contacts.length, omitted: contacts.length - contactRows.length },
    draft: draftSummary, alerts: { side: source.alerts?.length ?? 0,
      affectedHulls: own.filter(ship => ship.alerts?.length).length, transitionFailure: !!source.transitionFailure },
    tutorial: tutorial && pick(tutorial, ["simulation", "activeStepId", "goal", "blockerCode"]) };
}

function wakeView(source, command) {
  if (!source.wakeRules) return { available: false, reason: "Wake rules apply only in fixed planning." };
  return { wakeRules: source.wakeRules,
    ...(command?.wakeRules ? { draftRules: WakeRules.validatePatch(command.wakeRules, { currentRules: source.wakeRules }) } : {}),
    ...pick(source.commandLimits, ["midWindowWakesRemaining", "maxMidWindowWakes", "nextSyncAt"]),
    maxRules: WakeRules.MAX_RULES, minSeverity: WakeRules.SEVERITIES,
    catalog: WakeRules.catalog };
}

function catalog(observation, budget) {
  const { costs, physics, rules } = observation;
  const pulseDuration = rules?.pulseDuration ?? SENSOR.pulseDuration;
  return { budget, costs, physics: physics && Object.fromEntries(Object.entries(physics).map(([k, { points, ...p }]) =>
    [k, costs?.[k] === points ? p : { points, ...p }])),
    publicPhysics: {
      laser: { beamWaistKm: SENSOR.beamWaist, divergenceRad: SENSOR.beamDivergence, powerPerModule: SENSOR.laserPower,
        pulseDurationSeconds: pulseDuration, pulseEnergyPerModule: SENSOR.laserPower * pulseDuration,
        cadenceSeconds: rules?.laserCadence ?? SENSOR.laserCadence, maxReachKm: rules?.engagementRange ?? RULES.engagementRange,
        notes: "Not guaranteed range: needs ranged evidence and clear sight. Beam spreading reduces energy captured by small hulls; raised shields deflect pulses." },
      activeSensor: { referenceRangeKm: rules?.sensing?.activeReferenceKm ?? LAW.activeReference,
        notes: "Calibration, not a cutoff. Cued beams reach farther than wide scans; echo falls as range to the fourth power for colocated transmitter and receiver. Jamming reduces reach." },
      drive: { ratedForcePerModule: driveRatedForce() },
      shield: { capacityPerModule: rules?.shieldCapacity ?? SENSOR.shieldCapacity },
    },
    presetDefaults: { budget, cost: budget, affordable: true },
    presets: Catalogue.index(costs ?? {}, budget, physics).map(({ budget: price, cost, affordable, ...p }) =>
      cost === budget && price === budget && affordable ? p : { ...p, budget: price, cost, affordable }) };
}

function draftView({ phase, turn, draftCurrent, revision, draft, plan, command, observation }) {
  const view = { phase, turn, draftCurrent, draftRevision: revision, submitted: observation.submitted,
    ...(draftCurrent && draft.truncated && !command && !plan ? { browserDraft: pick(draft, ["truncated", "hulls", "groups", "continued", "held", "duration"]) } : {}),
    ...(phase === "deployment" ? { plan: plan ?? (draft.truncated ? undefined : observation.plan) } :
      { command, pending: observation.ownPending ?? undefined }) };
  return Object.fromEntries(Object.entries(view).filter(([, value]) => value !== undefined));
}

function situationPage(facet, view, address) {
  try { return { facet, page: page(view, address) }; }
  catch { throw Object.assign(new Error(`Start with facet:${facet} and page:{}; follow returned paths and nextOffset.`),
    { status: 400, code: "ADJUTANT_PAGE" }); }
}

module.exports = { pick, shipRow, shipDetail, briefing, catalog, wakeView, draftView, situationPage };
