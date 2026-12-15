"use strict";
const Commands = require("./play-commands-core.js");
const Combat = require("./combat-model.js");
const Fleet = require("./fleet-intelligence.js");
const { ownsSavedFlight } = require("./mission-ledger.cjs");
const PlayStateCore = require("./play-state-core.js");

const FORMAT = "cbeams.pattern.strike/1", EPS = 1e-7;
const planTrackMaxAge = 180, missileGateMaxKm = 180, missileGateMinDistanceKm = .02;
const missileGateRadius = (distance, prior) => Math.min(prior, distance / 2);
const gateAimRadius = (radius, gap) => radius + gap - Math.min(.025, gap / 4);
const layer = s => s.layer ?? 0;
const ownShip = (w, side, id) => w.ships.find(s => s.id === id && s.side === side && s.alive);
const grid = t => Math.abs(t * 20 - Math.round(t * 20)) < 1e-5;
const slotClock = horizon => horizon >= .1 - EPS && horizon <= 3600 + EPS && grid(horizon);
const exchange = (t, origin = 0) => origin + Math.ceil((t - origin - EPS) * 2) / 2;
const diff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const has = (ship, kind) => ship.inventory.some(m => m.type === kind && m.hp > 0);
const hasTerminalSensor = ship => ship.inventory.some(m => m.type === "sensor" && m.hp > 0 && !m.payloadId);
const activeAuto = () => ({ mode: "auto", policy: "precision", targetId: null, active: true, schedule: null });
const live = row => row.status !== "aborted" && row.status !== "ended";
const instances = (w, side) => (w.strikes?.instances ?? []).filter(i => i.side === side);
const contexts = new WeakMap();
const empty = Object.freeze({});

const { formatScalar } = require("./json-snapshot.js");
const ContactTargeting = require("./contact-targeting.js");

function reject(code, field, actual, bound, recovery, slot) {
  const issue = { code, path: field, actual, bound, recovery, message: `${field}: expected ${typeof bound === "string" ? bound : formatScalar(bound)}.`,
    ...(slot ? { slotKey: slot.slotKey, shipId: slot.shipId } : {}) };
  throw Object.assign(new Error(issue.message), { code: "INVALID_COMMAND", status: 409, issues: [issue], recovery });
}

function requireOwn(w, side, shipId, slot) {
  const ship = ownShip(w, side, shipId);
  if (!ship || layer(ship) !== 0) reject("STRIKE_HULL", "shipId", shipId, "live own L0 hull", "Use current separate own hulls in layer 0.", slot);
  return ship;
}

function planTarget(w, S, side, target) {
  if (target.kind !== "delivered-track") {
    const body = w.bodies.find(b => b.id === target.bodyId);
    if (!body) reject("STRIKE_BODY", "target.bodyId", target.bodyId, "public body ID", "Choose a public body from the map.");
    return { ...target, radius: body.radius };
  }
  const source = requireOwn(w, side, target.sourceHullId);
  const id = Fleet.resolveContactId(source, target.contactId);
  const raw = id && Fleet.receiverPicture(source)?.contacts?.[id];
  const track = raw && Fleet.deliveredContact(source, raw);
  const measuredAt = track && Combat.contactEvidenceEpoch(track);
  const stateAt = track?.stateEpoch ?? track?.epoch;
  if (!qualifiedPlanTrack(track, w.time))
    reject("STRIKE_TRACK", "target.contactId", target.contactId, `unambiguous receiver-delivered ranged L0 track, age ≤${planTrackMaxAge} s`,
      "Choose one live ranged hypothesis from the named source hull, or designate a public body.");
  const origin = track.origin;
  return { ...target, contactId: id, reference: `fleet:${ContactTargeting.encodePair(source.id, id)}`,
    originRef: origin ? `fleet:${ContactTargeting.encodePair(origin.observerId, origin.trackId)}` : null,
    originKey: origin ? `${origin.observerId}\n${origin.trackId}` : null,
    measuredAt, stateAt, age: w.time - measuredAt, x: track.x, y: track.y, vx: track.vx, vy: track.vy,
    positionSigma: track.positionSigma ?? null, covariance: Array.isArray(track.covariance) ?
      track.covariance.map(row => row.slice()) : track.covariance ? { ...track.covariance } : null };
}

function qualified(track, at, age) {
  const epoch = Combat.contactEvidenceEpoch(track);
  return track.kind === "track" && !track.suspect && !track.crossFix?.suspect && !track.supersededBy && !track.mergedInto &&
    layer(track) === 0 && Number.isFinite(epoch) && epoch <= at + EPS && at - epoch <= age + EPS &&
    (track.deliveredAt ?? -Infinity) <= at + EPS &&
    (track.stateEpoch ?? track.epoch ?? Infinity) <= at + EPS;
}

function qualifiedPlanTrack(track, at) {
  return !!track && qualified(track, at, planTrackMaxAge) &&
    [track.x, track.y, track.vx, track.vy, track.stateEpoch ?? track.epoch].every(Number.isFinite);
}

function localTrack(ship, target, at, maxAge) {
  if (target.kind !== "delivered-track" || layer(ship) !== 0) return null;
  const contacts = Fleet.contactsOf(ship), aliases = Fleet.contactAliasesOf(ship);
  if (!contacts) return null;
  if (aliases?.[target.reference] === null ||
      ship.id === target.sourceHullId && aliases?.[target.contactId] === null) return null;
  let bound = Fleet.originContactOf(ship, target.originKey);
  if (ship.id === target.sourceHullId)
    bound ??= aliases?.[target.contactId] ?? target.contactId;
  const exactId = bound && Fleet.resolveContactId(ship, bound), exact = exactId && contacts[exactId];
  if (bound && exactId === null) return null;
  if (exact) {
    const row = Fleet.deliveredContact(ship, exact);
    return qualified(row, at, maxAge) ? row : null;
  }
  let result = null;
  for (const id in contacts) {
    const raw = contacts[id];
    if (!Combat.contactMatchesId(raw, target.reference) &&
        !(target.originRef && Combat.contactMatchesId(raw, target.originRef))) continue;
    const row = Fleet.deliveredContact(ship, raw);
    if (!qualified(row, at, maxAge)) continue;
    if (result !== null) return null;
    result = row;
  }
  return result;
}

function position(w, S, target, at, out, point = false) {
  if (target.kind === "delivered-track") {
    out.x = target.x + target.vx * (at - target.stateAt);
    out.y = target.y + target.vy * (at - target.stateAt);
  } else {
    S.bodyPose(w.bodies, target.bodyId, at, out);
    const distance = point && target.kind === "public-body-point" ? target.radius + target.altitudeKm : 0;
    if (distance) {
      out.x += Math.cos(target.bearingRad) * distance;
      out.y += Math.sin(target.bearingRad) * distance;
    }
  }
  return out;
}

function preset(ship, key, axis, target, slot, { temporary = false, at = Infinity, strikeBaseline = false } = {}) {
  if (!key) return {};
  const row = Commands.strikePresets[key];
  if (temporary && (row.writes.includes("flight") || row.writes.includes("surfaceAvoidance")))
    reject("STRIKE_POSTURE_SCOPE", "transition.posturePresetKey", key, "system-only posture",
      "Use a cold, cued-active, jam or laser posture for the one-shot transition.", slot);
  const absent = row.requires.filter(k => !has(ship, k));
  if (absent.length) reject("STRIKE_PRESET_HARDWARE", "presetKey", absent, row.requires,
    "Choose a posture supported by this hull, or use ordinary custom system edits.", slot);
  const passive = { mode: "fixed", heading: axis, width: 2 * Math.PI, active: false, schedule: null };
  // The strike sector axis points outward from the target; the cloak faces inward.
  const inward = axis + (axis <= 0 ? Math.PI : -Math.PI);
  const cloak = { mode: "fixed", heading: strikeBaseline ? inward : axis, effect: "conceal", allocation: "cloak-vessel",
    signalTargetId: "self", concealBands: null, projectBands: null, schedule: null };
  const cue = target?.bodyId ?? localTrack(ship, target ?? empty, at, 180)?.id;
  const active = cue ? { mode: "track", targetId: cue, active: true, schedule: null } : activeAuto();
  const laser = enabled => ({ enabled });
  switch (key) {
    case "missile": return { surfaceAvoidance: false, ...(has(ship, "sensor") ? { sensor: passive } : {}),
      ...(has(ship, "deceiver") ? { deceiver: cloak } : {}), ...(has(ship, "laser") ? { laser: laser(true) } : {}) };
    case "probe": return { surfaceAvoidance: true, sensor: passive, ...(has(ship, "deceiver") ? { deceiver: cloak } : {}) };
    case "line": return { surfaceAvoidance: true, ...(has(ship, "sensor") ? { sensor: active } : {}), laser: laser(true) };
    case "picket": return { surfaceAvoidance: true, sensor: passive };
    case "cold": return { sensor: passive };
    case "active-cued": return { sensor: active };
    case "jam-on": return { deceiver: { mode: "fixed", heading: inward,
      effect: "jam", allocation: "manual", concealBands: null, projectBands: null, schedule: null } };
    case "jam-off": return { deceiver: { effect: "none", allocation: "manual", concealBands: null, projectBands: null } };
    case "hold-fire": return { laser: laser(false) };
    case "weapons-free": return { laser: laser(true) };
  }
}

function unappliedPreset(key, systems, flight, terminal) {
  return Commands.strikePresets[key]?.writes.filter(field => field === "flight" ? !flight :
    field === "terminalFlight.arm" ? !terminal : !Object.hasOwn(systems, field));
}

function releaseNeeded(w, side, command, ship) {
  for (const formation of w.patterns?.instances ?? []) {
    if (formation.side !== side) continue;
    const member = formation.slots.find(s => s.shipId === ship.id);
    const participates = member || formation.leadId === ship.id;
    if (!participates) continue;
    const explicit = command.patternRecalls?.find(r => r.instanceId === formation.id);
    if (explicit?.action === "recall") return formation.id;
    const stationed = member && ship.flight.mode === "station" && ship.patternSlot?.station?.failure !== "released";
    if ((stationed || formation.recall?.beforeLeadFlight === "recall") && explicit?.action !== "release") return formation.id;
  }
  return null;
}

function conflicts(w, side, command, ship, slot, systems, flight) {
  const formationId = flight && releaseNeeded(w, side, command, ship);
  if (formationId) reject("STRIKE_RECALL_CONFLICT", "flight", { instanceId: formationId, shipId: ship.id },
    "explicit release of station/recall contract in this seal", "Stage pattern release, then review the strike again.", slot);
  if (command.reconfigure?.some(op => [op.shipId, op.targetId].includes(ship.id)))
    reject("STRIKE_TOPOLOGY_CONFLICT", "reconfigure", ship.id, "unchanged physical slot hull",
      "Stage topology separately or remove this hull from the plan.", slot);
  for (const g of command.groups ?? []) if (g.shipIds.includes(ship.id)) {
    const duplicate = Object.keys(systems).find(type => g.systems && Object.hasOwn(g.systems, type));
    const moduleEdit = Object.keys(g.moduleMissions ?? {}).find(id => ship.inventory.some(m =>
      m.id === id && Object.hasOwn(systems, m.type)));
    const reset = g.resetModuleMissions?.find(kind => Object.hasOwn(systems, kind));
    if (duplicate || moduleEdit || reset || flight && g.flight)
      reject("STRIKE_FIELD_CONFLICT", duplicate ? `systems.${duplicate}` : moduleEdit ? `moduleMissions.${moduleEdit}` :
        reset ? "resetModuleMissions" : "flight", ship.id, "one draft writer per field",
        "Remove the competing ordinary edit or remove the slot and review again.", slot);
  }
}

function missileSlots(w, side, request, target) {
  const x = target.x + target.vx * (w.time - target.stateAt);
  const y = target.y + target.vy * (w.time - target.stateAt);
  const overrides = new Map();
  for (const [i, override] of (request.overrides ?? []).entries()) {
    const { shipId, fallbackLegs } = override, path = `overrides[${i}]`;
    if (!request.shipIds.includes(shipId) || overrides.has(shipId))
      reject("STRIKE_OVERRIDE_HULL", `${path}.shipId`, shipId, "one override per selected hull",
        "Use distinct IDs from shipIds.", { shipId });
    const seconds = fallbackLegs?.reduce((sum, leg) => sum + leg.duration, 0);
    if (seconds > Commands.quickFallbackMaxSeconds)
      reject("STRIKE_FALLBACK_DURATION", `${path}.fallbackLegs`, seconds, { maximumSeconds: Commands.quickFallbackMaxSeconds },
        "Shorten the timed fallback legs or use the ordinary orders editor for a longer route.", { shipId });
    overrides.set(shipId, override);
  }
  let gateRadiusKm = missileGateMaxKm;
  const slots = request.shipIds.map((shipId, i) => {
    const slot = { slotKey: `slot-${i + 1}`, shipId };
    const ship = requireOwn(w, side, shipId, slot);
    if (!has(ship, "warhead"))
      reject("STRIKE_TERMINAL", "shipIds", shipId, "live own warhead", "Select only powered missile hulls, or use advanced slots.", slot);
    const distance = Math.hypot(ship.x - x, ship.y - y);
    if (distance <= missileGateMinDistanceKm)
      reject("STRIKE_GATE_INSIDE", "shipIds", shipId, "outside the proposed approach gate",
        "Use a local strike order for this hull, or stage it farther away first.", slot);
    gateRadiusKm = missileGateRadius(distance, gateRadiusKm);
    const override = overrides.get(shipId);
    const { axisRad = Math.atan2(ship.y - y, ship.x - x), arrivalOffsetSeconds = 0, fallbackLegs,
      terminalSensor } = override ?? empty;
    if (terminalSensor && !hasTerminalSensor(ship))
      reject("STRIKE_TERMINAL_SENSOR", `overrides[${request.overrides.indexOf(override)}].terminalSensor`, terminalSensor,
        "live onboard sensor not attached as payload",
        "Omit terminalSensor for this hull or select a missile with a live onboard sensor.", slot);
    return { ...slot, role: "cold-striker", baselinePresetKey: "missile", reviewDefensiveExposure: true,
      axisRad, axisToleranceRad: Math.PI / 4, arrivalOffsetSeconds, timedMark: { kind: "sector-gate" },
      ...(terminalSensor ? { terminalSensor, transition: { when: { kind: "at-offset", secondsFromSlotArrival: 0 } } } : {}),
      fallbackLegs: fallbackLegs ?? [{ mode: "coast", duration: 60 }], authoredFallback: !!fallbackLegs,
      terminalFlight: { mode: "strike", contactId: target.contactId, timeout: 180, terminalThrust: "if-needed" } };
  });
  return { slots, gateRadiusKm };
}

function prepare(w, S, side, command, request) {
  if (w.phase !== "planning")
    reject("STRIKE_UNAVAILABLE", "kind", request.kind, "planning", "Wait for a planning stop.");
  if (!grid(request.arriveAt - w.time) || request.arriveAt <= w.time || request.arriveAt > w.time + 3600 + EPS)
    reject("STRIKE_CLOCK", "arriveAt", request.arriveAt, { after: w.time, by: w.time + 3600, gridSeconds: .05 },
      "Set a future shared time on the ballistic clock.");
  const target = planTarget(w, S, side, request.target);
  const auto = request.kind === "missile-strike";
  if (auto && request.arriveBy !== undefined) {
    const latest = Math.min(w.time + 3600, S.timeLimitFor(w) ?? Infinity);
    if (!grid(request.arriveBy - w.time) || !(request.arriveBy > request.arriveAt && request.arriveBy <= latest))
      reject("STRIKE_CLOCK", "arriveBy", request.arriveBy, { after: request.arriveAt, by: latest, gridSeconds: .05 },
        "Set a later gate deadline on the ballistic clock, or omit it to review only arriveAt.");
  }
  const { gateRadiusKm, slots: authored } = auto ? missileSlots(w, side, request, target) : request;
  const keys = new Set(), hulls = new Set();
  const slots = authored.map(slot => {
    const ship = requireOwn(w, side, slot.shipId, slot);
    if (keys.has(slot.slotKey) || hulls.has(slot.shipId))
      reject("STRIKE_DUPLICATE_SLOT", "slots", slot.slotKey, "distinct keys and hulls", "Remove the repeated slot.", slot);
    keys.add(slot.slotKey); hulls.add(slot.shipId);
    if (instances(w, side).some(i => i.slots.some(r => r.shipId === ship.id && live(r))))
      reject("STRIKE_ACTIVE_SLOT", "shipId", ship.id, "hull with no standing strike slot", "Abort that slot before staging another plan.", slot);
    const arriveAt = request.arriveAt + slot.arrivalOffsetSeconds, horizon = arriveAt - w.time;
    if (!slotClock(horizon))
      reject("STRIKE_CLOCK", "arrivalOffsetSeconds", slot.arrivalOffsetSeconds, { earliest: w.time + .1, latest: w.time + 3600, resolution: .05 },
        "Move the shared clock or offset to leave room for boost and coast.", slot);
    if (slot.timedMark.kind === "objective-pass" && target.kind === "public-body")
      reject("STRIKE_POINT_REQUIRED", "timedMark", slot.timedMark.kind, "surface-relative point for body pass",
        "Choose a public-body-point with altitude and bearing, or time the sector gate.", slot);
    if (!has(ship, "drive")) reject("STRIKE_PROPULSION", "shipId", ship.id, "rated live drive", "Choose a powered hull.", slot);
    if (slot.baselinePresetKey === "picket")
      reject("STRIKE_POSTURE_SCOPE", "baselinePresetKey", "picket", "posture without independent station flight",
        "Use cold sensors for the strike, or stage Picket as a separate formation role.", slot);
    if (slot.baselinePresetKey === "missile" && slot.role !== "cold-striker")
      reject("STRIKE_POSTURE_SCOPE", "baselinePresetKey", "missile", "explicit cold-striker role",
        "Choose cold-striker before enabling unrestricted surface loss, or select a different preset.", slot);
    const baseline = preset(ship, slot.baselinePresetKey, slot.axisRad, target, slot, { at: w.time, strikeBaseline: true });
    if (auto) baseline.surfaceAvoidance = true;
    // A planning-time contact address need not still designate the same local track at the gate.
    const next = slot.terminalSensor ? { sensor: activeAuto() } :
      preset(ship, slot.transition?.posturePresetKey, slot.axisRad, target, slot, { at: w.time, temporary: true });
    const when = slot.transition?.when;
    if (when?.kind === "on-local-range" && target.kind !== "delivered-track")
      reject("STRIKE_TRACK_REQUIRED", "transition.when", when.kind, "named delivered track target",
        "Use a timed offset for public geometry.", slot);
    if (when?.kind === "at-offset" && (arriveAt + when.secondsFromSlotArrival < w.time - EPS ||
        arriveAt + when.secondsFromSlotArrival > w.time + 3600 + EPS))
      reject("STRIKE_TRANSITION_CLOCK", "transition.when.secondsFromSlotArrival", when.secondsFromSlotArrival,
        { earliest: w.time, latest: w.time + 3600 }, "Move the transition into the reviewed horizon.", slot);
    conflicts(w, side, command, ship, slot, { ...baseline, ...next }, true);
    if (slot.surfaceConsent && (!w.bodies.some(b => b.id === slot.surfaceConsent.bodyId) ||
        slot.surfaceConsent.legIndex > (slot.terminalFlight ? 2 : 1)))
      reject("STRIKE_SURFACE_CONSENT", "surfaceConsent", slot.surfaceConsent, "existing leg and public body",
        "Name the specific public body and a leg in the submitted route.", slot);
    let terminal = slot.terminalFlight;
    const terminalTrack = terminal && localTrack(ship, target, w.time, 180);
    if (terminal) {
      if (slot.role !== "cold-striker" || target.kind !== "delivered-track" || !has(ship, "warhead") ||
          terminal.cargoId || terminal.impactBodyId || terminal.onFailure !== undefined ||
          !(terminal.timeout >= .05 && terminal.timeout <= 3600) ||
          ![target.contactId, target.reference, terminalTrack?.id].includes(terminal.contactId) ||
          !terminal.contactId || ["gate", "nearest-contact", "any-contact"].includes(terminal.contactId))
        reject("STRIKE_TERMINAL", "terminalFlight", terminal.contactId ?? null,
          "cold-striker with live warhead, matching named local designation and finite timeout",
          "Use the plan track as named intent, omit terminal flight, or choose another slot.", slot);
      terminal = { ...terminal, contactId: terminalTrack?.id ?? target.reference,
        ...(slot.baselinePresetKey === "missile" ? { arm: "terminal" } : {}),
        ...(auto ? { onFailure: 3 } : {}) };
    }
    const measuredAt = terminalTrack && Combat.contactEvidenceEpoch(terminalTrack);
    const originHullId = terminalTrack?.origin?.observerId ?? terminalTrack?.measurement?.originReceiverId ??
      terminalTrack?.sensorSourceId ?? terminalTrack?.sourceId;
    const localEvidence = !terminal ? undefined : terminalTrack ? {
      status: "qualified", contactId: terminalTrack.id, measuredAt, ageSeconds: w.time - measuredAt,
      ...(originHullId ? { originHullId } : {}),
      ...(Number.isFinite(terminalTrack.receivedAt) ? { receivedAt: terminalTrack.receivedAt } : {}),
      ...(Number.isFinite(terminalTrack.deliveredAt) ? { deliveredAt: terminalTrack.deliveredAt } : {}),
      ...(Number.isFinite(terminalTrack.positionSigma) ? { positionSigmaKm: terminalTrack.positionSigma } : {}),
    } : { status: "no-qualified-local-fix" };
    const notApplicable = unappliedPreset(slot.baselinePresetKey, baseline, false, terminal);
    return { ...slot, arriveAt, baseline, next, terminal,
      notApplicable, waitingForLocalFix: !!terminal && !terminalTrack, localEvidence,
      acceleration: S.acceleration(ship), surfaceBefore: ship.systems.surfaceAvoidance !== false };
  });
  return { format: FORMAT, target, arriveAt: request.arriveAt, gateRadiusKm,
    toleranceSeconds: request.toleranceSeconds, slots };
}

// Evaluate the segment, not the sampled endpoint: the first inward root can be
// missed even when the boost lands on the requested mark.
function markReader(w, S, target, gateRadius, result = { gate: null, pass: null }, readPass = true) {
  const a = {}, b = {}, pa = {}, pb = {};
  const radius = (target.radius ?? 0) + gateRadius;
  const look = (p, q, from, until) => {
    position(w, S, target, from, a); position(w, S, target, until, b);
    const x = p.x - a.x, y = p.y - a.y, dx = q.x - b.x - x, dy = q.y - b.y - y;
    const vv = dx * dx + dy * dy, rv = x * dx + y * dy, cc = x * x + y * y - radius * radius;
    const disc = rv * rv - vv * cc;
    if (!result.gate && cc >= -EPS && rv < 0 && disc > EPS && vv > 0) {
      const f = cc / (-rv + Math.sqrt(disc));
      if (f >= -EPS && f <= 1 + EPS)
        result.gate = { at: from + (until - from) * Math.max(0, Math.min(1, f)),
          axisRad: Math.atan2(y + f * dy, x + f * dx) };
    }
    if (!readPass) return;
    const start = result.gate?.at ?? Infinity;
    if (until < start) return;
    position(w, S, target, from, pa, true); position(w, S, target, until, pb, true);
    const px = p.x - pa.x, py = p.y - pa.y, ux = q.x - pb.x - px, uy = q.y - pb.y - py;
    const d2 = ux * ux + uy * uy;
    const low = until > from ? Math.max(0, (start - from) / (until - from)) : 0;
    const f = Math.max(low, Math.min(1, d2 ? -(px * ux + py * uy) / d2 : 0));
    const missKm = Math.hypot(px + ux * f, py + uy * f);
    if (!result.pass || missKm < result.pass.missKm) {
      const pass = result.pass ||= { at: 0, missKm: 0 };
      pass.at = from + (until - from) * f;
      pass.missKm = missKm;
    }
  };
  return { result, look };
}

const boostSeconds = duration => Math.min(120, Math.max(.05, Math.floor(duration * 4 + EPS) / 20));

function missileWingExampleLead(hulls, track, at, defaultLead, tolerance, timeLimit) {
  const dt = at - (track.stateEpoch ?? track.epoch);
  const x = track.x + track.vx * dt, y = track.y + track.vy * dt;
  const rows = [];
  let gateRadius = missileGateMaxKm;
  for (const ship of hulls) {
    const a = ship.acceleration;
    if (!(a > 0) || ![ship.x, ship.y, ship.vx, ship.vy, a].every(Number.isFinite)) return;
    const dx = ship.x - x, dy = ship.y - y;
    const range = Math.hypot(dx, dy);
    if (!(range > missileGateMinDistanceKm)) return;
    gateRadius = missileGateRadius(range, gateRadius);
    rows.push({ dx, dy, range, vx: ship.vx - track.vx, vy: ship.vy - track.vy, a });
  }
  const gate = gateAimRadius(0, gateRadius);
  const lever = lead => {
    const boost = boostSeconds(lead);
    return boost * (lead - boost / 2);
  };
  const baseLever = lever(defaultLead);
  let staticRatio = 0, needsMoreLead = false;
  for (const r of rows) {
    const ratio = 1 - gate / r.range;
    r.dx *= ratio; r.dy *= ratio;
    const capacity = r.a * baseLever;
    needsMoreLead ||= Math.hypot(r.dx + r.vx * defaultLead, r.dy + r.vy * defaultLead) > capacity;
    staticRatio = Math.max(staticRatio, (r.range - gate) / capacity);
  }
  if (!needsMoreLead) return;
  // Use one rounded, no-drift time estimate (boost/coast reach scales roughly as time squared).
  // Only prefer it if the actual boost duration and held relative drift still fit in rated thrust.
  const lead = Math.ceil(defaultLead * Math.sqrt(staticRatio) / tolerance) * tolerance;
  if (!(lead > defaultLead && at + lead <= (timeLimit ?? Infinity) &&
      at + lead - Combat.contactEvidenceEpoch(track) <= planTrackMaxAge)) return;
  const reach = lever(lead);
  if (rows.every(r => Math.hypot(r.dx + r.vx * lead, r.dy + r.vy * lead) <= r.a * reach)) return lead;
}

function earlierQuickGate(w, S, plan, requestedAt) {
  // Compare distinct windows, not two centers inside the same tolerance band.
  const shift = Math.max(30, (Math.floor(plan.toleranceSeconds * 40) + 1) / 20);
  const arriveAt = plan.arriveAt - shift;
  if (!(arriveAt > w.time) || !grid(arriveAt - w.time) ||
      (plan.arriveAt > requestedAt && arriveAt <= requestedAt + EPS)) return;
  const limit = S.timeLimitFor(w) ?? Infinity;
  if (plan.slots.every(slot => {
    const at = arriveAt + slot.arrivalOffsetSeconds, horizon = at - w.time;
    return slotClock(horizon) && horizon > boostSeconds(horizon) && at <= limit;
  })) return arriveAt;
}

function retryClock(w, S, side, plan, slot, result) {
  const boost = result.candidate?.boost;
  if (!slot.fallbackLegs || result.impact || result.surfaceClearance?.km < .1 ||
      !(result.arrivalMissKm > .01) || !(boost?.power >= 1 - EPS)) return;
  const ship = ownShip(w, side, slot.shipId);
  const duration = slot.arriveAt - w.time, lever = boost.duration * (duration - boost.duration / 2);
  const { vx, vy } = plan.target, a = slot.acceleration;
  // Remove this trial's thrust contribution, retaining its integrated drift.
  // Locally extrapolate the remaining miss to nominate a clock, never to admit a route.
  const x = result.residual.x - a * boost.power * lever * Math.cos(boost.heading);
  const y = result.residual.y - a * boost.power * lever * Math.sin(boost.heading);
  const latest = Math.min(w.time + 3600, S.timeLimitFor(w) ?? Infinity);
  for (let extra = 5; slot.arriveAt + extra <= latest; extra += 5) {
    const t = duration + extra, burn = boostSeconds(t);
    if (Math.hypot(x + (ship.vx - vx) * extra, y + (ship.vy - vy) * extra) <= .98 * a * burn * (t - burn / 2))
      return { ratedBoostMiss: true, suggestedAt: slot.arriveAt + extra };
  }
  return { ratedBoostMiss: true };
}

function* solve(w, S, side, plan, slot) {
  const { target, gateRadiusKm, toleranceSeconds } = plan;
  const { x, y } = position(w, S, target, slot.arriveAt, {}, slot.timedMark.kind === "objective-pass");
  const point = { x, y };
  if (slot.timedMark.kind === "sector-gate") {
    const radius = gateAimRadius(target.radius ?? 0, gateRadiusKm);
    point.x += radius * Math.cos(slot.axisRad);
    point.y += radius * Math.sin(slot.axisRad);
  }
  const duration = slot.arriveAt - w.time;
  const burnSeconds = boostSeconds(duration);
  const isPass = slot.timedMark.kind === "objective-pass";
  const marks = markReader(w, S, target, gateRadiusKm, undefined, isPass);
  const result = yield* S.ballisticAimWork(w, side, { shipId: slot.shipId, point, arriveAt: slot.arriveAt,
    burnSeconds, toleranceKm: slot.timedMark.maxMissKm ?? .01 },
  { sample: marks.look, clearanceOverride: slot.baseline.surfaceAvoidance, surfaceConsent: slot.surfaceConsent });
  let warning = result.warning, terminalForecast, exitForecast, defensiveExposure, strikeSurface;
  const exposureReview = () => defensiveExposure ? { defensiveExposure } : slot.reviewDefensiveExposure ? {
    defensiveExposure: PlayStateCore.strikeDefensiveExposure({ time: w.time, rules: S.rulesFor(w) }),
  } : {};
  const through = result.impact?.at ?? slot.arriveAt;
  let surfaceClearance = result.surfaceClearance?.at <= through ?
    { ...result.surfaceClearance, through, basis: "boost-coast-search" } : undefined;
  const error = (code, actual, limit, recovery) => ({ slotKey: slot.slotKey, shipId: slot.shipId,
    requestedAt: slot.arriveAt, point, ...marks.result, notApplicable: slot.notApplicable,
    ...(surfaceClearance ? { surfaceClearance } : {}), ...(terminalForecast ? { terminalForecast } : {}),
    ...(exitForecast ? { exitForecast } : {}),
    ...(strikeSurface ? { strikeSurface } : {}),
    ...exposureReview(),
    status: "unresolved", issue: { code, actual, limit, recovery } });
  const flight = result.proposal && { mode: "sequence", legs: [result.proposal.boost, result.proposal.coast,
    ...(slot.terminal ? [slot.terminal] : []), ...(slot.fallbackLegs ?? [])] };
  if (flight && slot.surfaceConsent) flight.legs[slot.surfaceConsent.legIndex].impactBodyId = slot.surfaceConsent.bodyId;
  if (flight && slot.terminal) {
    const actual = markReader(w, S, target, gateRadiusKm, undefined, isPass);
    const horizon = duration + slot.terminal.timeout;
    const fallbackSeconds = slot.fallbackLegs?.reduce((sum, leg) => sum + leg.duration, 0);
    const forecast = yield* S.strikeRouteWork(w, side, slot.shipId, flight, slot.baseline,
      fallbackSeconds ? horizon + fallbackSeconds : Math.min(3600, horizon), actual,
      fallbackSeconds ? { seconds: fallbackSeconds, authored: slot.authoredFallback } : undefined, slot.reviewDefensiveExposure);
    Object.assign(marks.result, actual.result);
    warning ??= forecast.warning;
    terminalForecast = forecast.terminal;
    exitForecast = forecast.exit;
    defensiveExposure = forecast.defensiveExposure;
    strikeSurface = forecast.strikeSurface;
    surfaceClearance = forecast.surfaceClearance ?? surfaceClearance;
    if (forecast.impact && !marks.result.gate)
      return error("SURFACE_BEFORE_GATE", forecast.impact, "inward gate before first impact", "Move the gate or stage on a clear approach.");
  }
  const { gate, pass } = marks.result;
  if (!gate && result.impact)
    return error("SURFACE_BEFORE_GATE", result.impact, "inward gate before first impact", "Move the gate or stage on a clear approach.");
  if (!flight) {
    const clock = retryClock(w, S, side, plan, slot, result);
    return error("NO_SOLUTION_IN_SEARCH", { arrivalMissKm: result.arrivalMissKm, impact: result.impact, ...clock },
      "single-boost solution within tolerance and ordinary surface rules", clock ?
        "Try a later arriveAt, optionally with an arriveBy deadline, or stage closer. A suggested clock still needs a full preview." :
        result.recovery);
  }
  if (!gate) return error("ARRIVAL_WINDOW_MISSED", null, slot.arriveAt, "Start outside the gate and adjust the axis, radius or clock.");
  const angleError = diff(gate.axisRad, slot.axisRad);
  if (Math.abs(angleError) > slot.axisToleranceRad + EPS)
    return error("AXIS_NOT_MET", angleError, slot.axisToleranceRad, "Rotate or widen the sector, or stage the hull first.");
  const mark = slot.timedMark.kind === "sector-gate" ? gate : pass;
  if (!mark || Math.abs(mark.at - slot.arriveAt) > toleranceSeconds + EPS ||
      slot.timedMark.kind === "objective-pass" && mark.missKm > slot.timedMark.maxMissKm + EPS)
    return error("ARRIVAL_WINDOW_MISSED", mark, { arriveAt: slot.arriveAt, toleranceSeconds, maxMissKm: slot.timedMark.maxMissKm },
      "Adjust the approach, arrival window, or allowed objective miss.");
  return { slotKey: slot.slotKey, shipId: slot.shipId, requestedAt: slot.arriveAt, point, gate, pass, flight,
    notApplicable: slot.notApplicable, ...(terminalForecast ? { terminalForecast } : {}),
    ...(exitForecast ? { exitForecast } : {}),
    ...(strikeSurface ? { strikeSurface } : {}),
    ...exposureReview(),
    ...(surfaceClearance ? { surfaceClearance } : {}),
    status: !slot.terminal ? "gate-only" : slot.waitingForLocalFix ? "waiting-for-local-fix" : "terminal-conditional",
    ...(warning ? { warning } : {}) };
}

function addOrders(command, additions) {
  command = Commands.normalizeHold(command);
  const targeted = new Set(additions.map(g => g.shipIds[0]));
  const merged = new Map();
  const groups = (command.groups ?? []).flatMap(group => {
    const shipIds = group.shipIds.filter(id => {
      // Preserve duplicate input groups for ordinary validation to reject.
      if (!targeted.has(id) || merged.has(id)) return true;
      merged.set(id, group);
      return false;
    });
    return shipIds.length === group.shipIds.length ? [group] : shipIds.length ? [{ ...group, shipIds }] : [];
  });
  for (const addition of additions) {
    const prior = merged.get(addition.shipIds[0]);
    groups.push(prior ? { ...prior, ...addition, ...(prior.systems && addition.systems ?
      { systems: { ...prior.systems, ...addition.systems } } : {}) } : addition);
  }
  const orders = { ...command, groups };
  for (const key of ["continue", "hold"]) if (orders[key]) orders[key] = orders[key].filter(id => !targeted.has(id));
  if (orders.holdPurposes) orders.holdPurposes = orders.holdPurposes.flatMap(row => {
    const shipIds = row.shipIds.filter(id => !targeted.has(id));
    return shipIds.length ? [{ ...row, shipIds }] : [];
  });
  return orders;
}

function stage(w, side, command, plan, results) {
  const rows = plan.slots.map(slot => {
    const solved = results.get(slot.slotKey);
    if (!solved?.flight) reject("STRIKE_UNRESOLVED", "slots", slot.slotKey, "solved current slot",
      "Solve the slot or edit the plan and explicitly remove it.", slot);
    const { surfaceAvoidance, ...baseline } = slot.baseline, trigger = slot.transition?.when;
    return { slotKey: slot.slotKey, shipId: slot.shipId, role: slot.role, axisRad: slot.axisRad, axisToleranceRad: slot.axisToleranceRad,
      arriveAt: slot.arriveAt, timedMark: slot.timedMark, gate: solved.gate, pass: solved.pass,
      ...(slot.terminalSensor ? { terminalSensor: slot.terminalSensor } : {}),
      baseline, ...(surfaceAvoidance === undefined ? {} : { surfaceAvoidance, surfaceBefore: slot.surfaceBefore }),
      ...(trigger ? { trigger: { ...trigger, ...(trigger.kind === "at-offset" ?
        { dueAt: slot.arriveAt + trigger.secondsFromSlotArrival } : {}) },
        next: Object.fromEntries([...new Set([...Object.keys(baseline), ...Object.keys(slot.next)])]
          .map(k => [k, { ...baseline[k], ...slot.next[k] }])) } : {}),
      ...(slot.terminal ? { terminal: true } : {}), ...(solved.warning ? { warning: solved.warning } : {}),
      status: slot.waitingForLocalFix ? "waiting-for-local-fix" : "on-plan" };
  });
  const groups = rows.map(row => ({ shipIds: [row.shipId], flight: results.get(row.slotKey).flight,
    ...(row.surfaceAvoidance === undefined ? {} : { systems: { surfaceAvoidance: row.surfaceAvoidance } }) }));
  return { orders: addOrders(command, groups), additions: groups, install: { format: FORMAT, kind: "install",
    plan: { ...plan, slots: rows } },
    review: rows.map((r, i) => ({ slotKey: r.slotKey, shipId: r.shipId, posture: r.baseline,
      ...(r.terminalSensor ? { terminalSensor: r.terminalSensor, sensorDueAt: r.trigger.dueAt } : {}),
      notApplicable: plan.slots[i].notApplicable, fallback: "end-role-coast", warning: r.warning,
      ...(plan.slots[i].authoredFallback ? { exitForecast: results.get(r.slotKey).exitForecast } : {}) })) };
}

function formationRole(w, S, side, command, request) {
  const ship = requireOwn(w, side, request.shipId);
  const body = request.bodyId && w.bodies.find(b => b.id === request.bodyId);
  const holdPosition = request.presetKey === "picket" && has(ship, "drive");
  if ((request.bodyId && !body) || holdPosition && !body)
    reject("FORMATION_PRESET_BODY", "bodyId", request.bodyId ?? null, "public body ID",
      "Choose a public reference for body-relative position hold.");
  const p = body && S.bodyPose(w.bodies, body.id, w.time), axis = p ? Math.atan2(ship.y - p.y, ship.x - p.x) : ship.heading ?? 0;
  const systems = preset(ship, request.presetKey, axis, body ? { bodyId: body.id } : null);
  const armed = ship.flight.mode === "strike" || ship.flight.mode === "sequence" && ship.flight.legs.some(l => l.mode === "strike");
  let flight;
  if (holdPosition) flight = { mode: "station", bodyId: body.id, offset: { x: ship.x - p.x, y: ship.y - p.y } };
  if (request.presetKey === "missile" && armed)
    flight = ship.flight.mode === "strike" ? terminalArming(ship.flight) :
      { mode: "sequence", legs: ship.flight.legs.map(leg => leg.mode === "strike" ? terminalArming(leg) : leg) };
  conflicts(w, side, command, ship, undefined, systems, !!flight);
  const terminal = request.presetKey === "missile" && armed;
  return { orders: addOrders(command, [{ shipIds: [ship.id], systems, ...(flight ? { flight } : {}) }]),
    review: [{ shipId: ship.id, presetKey: request.presetKey, systems, flight,
      notApplicable: unappliedPreset(request.presetKey, systems, flight, terminal), ...(terminal ? { arm: "terminal" } : {}) }] };
}
function terminalArming(flight) {
  const { startedAt, ...fields } = flight;
  return { ...fields, arm: "terminal" };
}

function abort(w, side, command, request, draftRevision) {
  const instance = instances(w, side).find(i => i.id === request.instanceId);
  const exits = new Set(), groups = [];
  const rows = request.slots.map(({ slotKey, exit }) => {
    const row = instance?.slots.find(r => r.slotKey === slotKey && live(r));
    if (!row || exits.has(slotKey)) reject("STRIKE_ABORT_SLOT", "slots", slotKey, "distinct active own strike slot",
      "Inspect the current own instance and choose only active slots.");
    exits.add(slotKey);
    const ship = ownShip(w, side, row.shipId);
    if (!ship) reject("STRIKE_ABORT_SLOT", "slots", slotKey, "surviving hull", "Do not replace an expended hull.", row);
    conflicts(w, side, command, ship, row, empty, false);
    const replacement = command.groups?.find(g => g.shipIds.includes(ship.id) && g.flight);
    const replaced = command.groups?.some(g => g.shipIds.includes(ship.id) && Object.hasOwn(g.systems ?? {}, "surfaceAvoidance"));
    if (exit.kind === "replacement-draft" ? exit.replacementDraftRevision !== draftRevision || !replacement : !!replacement)
      reject("STRIKE_ABORT_REPLACEMENT", "exit", exit, "explicit unchanged flight in this draft revision",
        "Review the replacement draft at its current revision, or remove it and choose end-role-coast.", row);
    const systems = !replaced && row.surfaceAvoidance !== undefined && !row.surfaceOverridden ?
      { surfaceAvoidance: row.surfaceBefore } : null;
    if (systems || !replacement) groups.push({ shipIds: [ship.id], ...(systems ? { systems } : {}),
      ...(!replacement ? { flight: { mode: "coast" } } : {}) });
    const remaining = {};
    for (const key of new Set([...Object.keys(row.baseline), ...Object.keys(row.next ?? {})])) {
      const values = { ...ship.systems[key] };
      for (const [field, stack] of Object.entries(ship.missionLayers?.[key] ?? {})) {
        const current = stack.layers.findLast(l => l.ownerKind !== "strike" || l.ownerId !== instance.id) ?? stack.base;
        if (Object.hasOwn(current, "value")) values[field] = current.value; else delete values[field];
      }
      if (Object.hasOwn(values, "groups")) delete values.groups;
      for (const g of command.groups ?? []) if (g.shipIds.includes(ship.id)) Object.assign(values, g.systems?.[key]);
      remaining[key] = values;
    }
    return { slotKey, shipId: ship.id, exit: replacement?.flight ?? { mode: "coast" }, remaining,
      ...(systems ? { surfaceAvoidance: systems.surfaceAvoidance } : {}) };
  });
  return { orders: addOrders(command, groups), additions: groups, install: { format: FORMAT, kind: "abort", instanceId: instance.id,
    slots: rows.map(r => r.slotKey) }, review: rows };
}

function restore(w) {
  if (w.strikes && (w.strikes.format !== FORMAT ||
      !Array.isArray(w.strikes.instances) || w.strikes.instances.some(i => i.format !== FORMAT)))
    throw Object.assign(new Error(`Unsupported strike save format ${w.strikes.format}; supported ${FORMAT} in v21.`),
      { code: "SAVE_PATTERN_SCHEMA", status: 409 });
  rebuild(w);
}

function validateInstall(w, op) {
  if (op.format !== FORMAT || !["install", "abort"].includes(op.kind) ||
      op.kind === "install" && op.plan?.format !== FORMAT)
    throw Object.assign(new Error(`Unsupported strike command format ${op.format}; supported ${FORMAT} in v21.`),
      { code: "SAVE_PATTERN_SCHEMA", status: 409 });
}

function rebuild(w) {
  if (!w.strikes) return;
  const roster = new Map(w.ships.map(s => [s.id, s]));
  const bound = new Map(), due = [], ranges = [], active = [];
  for (const i of w.strikes.instances) for (const row of i.slots) {
    const handle = { i, row, ship: roster.get(row.shipId) };
    if (handle.ship && live(row)) {
      bound.set(row.shipId, handle);
      if (!row.cancelled && row.consumedAt === undefined) {
        if (row.trigger?.kind === "at-offset") due.push(handle);
        else if (row.trigger?.kind === "on-local-range") ranges.push(handle);
      }
      if (!row.postureCleared) active.push(handle);
    }
  }
  due.sort((a, b) => a.row.trigger.dueAt - b.row.trigger.dueAt);
  contexts.set(w, { bound, due, dueIndex: 0, ranges, active, last: w.strikes.lastExchange ?? -Infinity,
    lastLifecycle: -Infinity });
}

function owner(i, row) {
  return { ownerKind: "strike", ownerId: i.id, ownerShipId: row.shipId };
}

function overlay(w, S, i, row, ship, patch) {
  const remove = owner(i, row);
  const eligible = Object.fromEntries(Object.entries(patch).filter(([kind]) => has(ship, kind)));
  const add = { ...remove, purpose: "strike", startedAt: w.time,
    owner: { kind: "commander", id: `strike:${i.id}`, at: w.time } };
  S.applySystemPatch(w, ship, { systems: eligible }, { missionOperation: Object.keys(eligible).length ?
    { remove, add } : { remove, removeOnly: true } });
}

function status(w, S, i, row, next, reason) {
  if (row.status === next && row.reason === reason) return;
  row.status = next; row.reason = reason; row.statusAt = w.time;
  S.record(w, "strike-plan-status", { side: i.side, shipId: row.shipId, instanceId: i.id, slotKey: row.slotKey,
    status: next, reason, time: w.time });
}

function apply(w, S, side, op) {
  if (!op) return;
  if (op.kind === "abort") {
    const i = instances(w, side).find(i => i.id === op.instanceId);
    for (const key of op.slots) {
      const row = i.slots.find(r => r.slotKey === key);
      const ship = ownShip(w, side, row.shipId);
      if (ship) overlay(w, S, i, row, ship, empty);
      status(w, S, i, row, "aborted", "commander-abort");
    }
  } else {
    const table = w.strikes ||= { format: FORMAT, nextId: 1, instances: [] };
    table.instances = table.instances.filter(i => i.side !== side || i.slots.some(live));
    const i = { ...op.plan, side, id: table.nextId++, installedAt: w.time,
      slots: op.plan.slots.map(row => ({ ...row })) };
    table.instances.push(i);
    for (const row of i.slots) {
      const ship = ownShip(w, side, row.shipId);
      row.flightRevision = ship.flightRevision;
      row.execution = { last: { x: ship.x, y: ship.y, at: w.time } };
      row.statusAt = w.time;
      row.reason = row.status === "waiting-for-local-fix" ? "no-receiver-range" : "sealed";
      overlay(w, S, i, row, ship, row.baseline);
    }
  }
  rebuild(w);
}

function refreshOverride(w, S, ship, group) {
  const h = contexts.get(w)?.bound.get(ship.id);
  if (!h || !live(h.row)) return;
  const { i, row } = h;
  const flightChanged = row.flightRevision !== ship.flightRevision;
  const surfaceEdited = Object.hasOwn(group.systems ?? {}, "surfaceAvoidance");
  if (surfaceEdited) row.surfaceOverridden = true;
  const fields = Object.keys(group.systems ?? {});
  const conflict = fields.some(k => Object.hasOwn(row.baseline, k) || Object.hasOwn(row.next ?? {}, k)) ||
    Object.keys(group.moduleMissions ?? {}).some(id => ship.inventory.some(m => m.id === id &&
      (Object.hasOwn(row.baseline, m.type) || Object.hasOwn(row.next ?? {}, m.type)))) ||
    group.resetModuleMissions?.some(k => Object.hasOwn(row.baseline, k) || Object.hasOwn(row.next ?? {}, k));
  if (!flightChanged && !conflict && !surfaceEdited) return;
  row.cancelled = true;
  status(w, S, i, row, "deviated", flightChanged ? flightReason(row.execution?.route?.status) : "posture-amended");
}

function abortsHull(w, op, shipId) {
  if (op?.kind !== "abort") return false;
  const h = contexts.get(w)?.bound.get(shipId);
  return h?.i.id === op.instanceId && op.slots.includes(h.row.slotKey);
}

function deadline(w, accelerationBound) {
  const ctx = contexts.get(w);
  if (!ctx) return Infinity;
  while (ctx.due[ctx.dueIndex]?.row.cancelled) ctx.dueIndex++;
  const next = exchange(w.time + EPS * 4);
  let at = Math.max(next, exchange(ctx.due[ctx.dueIndex]?.row.trigger.dueAt ?? Infinity));
  for (const { i, row, ship } of ctx.ranges) {
    if (row.cancelled || !live(row) || !ship.alive || ship.flightRevision !== row.flightRevision) continue;
    const t = localTrack(ship, i.target, w.time, row.trigger.maxEvidenceAgeSeconds);
    if (!t) continue;
    const expires = Combat.contactEvidenceEpoch(t) + row.trigger.maxEvidenceAgeSeconds;
    if (next > expires + EPS) continue;
    const age = w.time - (t.stateEpoch ?? t.epoch);
    const gap = Math.hypot(ship.x - t.x - t.vx * age, ship.y - t.y - t.vy * age) - row.trigger.maxRangeKm;
    // A delivered CV track can enter range without a new report. Wake no earlier than
    // the first exchange where physical motion could close the gap.
    const speed = Math.hypot(ship.vx - t.vx, ship.vy - t.vy);
    const earliest = gap <= 0 ? 0 : 2 * gap / (speed + Math.sqrt(speed ** 2 + 2 * accelerationBound(w, ship) * gap));
    const wake = Math.max(next, exchange(w.time + earliest));
    if (wake <= expires + EPS) at = Math.min(at, wake);
  }
  return at;
}

function measureExecution(w, S, h) {
  const { i, row, ship } = h, execution = row.execution;
  if (!execution || execution.reviewed || w.time <= execution.last.at) return;
  const pass = row.timedMark.kind === "objective-pass";
  h.measure ??= markReader(w, S, i.target, i.gateRadiusKm, execution, pass);
  const last = execution.last;
  h.measure.look(last, ship, last.at, w.time);
  last.x = ship.x; last.y = ship.y; last.at = w.time;
  const deadlineAt = row.arriveAt + i.toleranceSeconds;
  if (w.time + EPS < deadlineAt && (pass || !execution.gate)) return;
  execution.reviewed = true;
  const reason = missedMark(i, row);
  if (reason) status(w, S, i, row, "deviated", reason);
}

function missedMark(i, row) {
  const { gate, pass } = row.execution;
  const objectivePass = row.timedMark.kind === "objective-pass", mark = objectivePass ? pass : gate;
  return !gate ? "no-inward-crossing" :
    Math.abs(diff(gate.axisRad, row.axisRad)) > row.axisToleranceRad + EPS ? "missed-axis" :
    !mark || Math.abs(mark.at - row.arriveAt) > i.toleranceSeconds + EPS ||
      objectivePass && mark.missKm > row.timedMark.maxMissKm + EPS ? "missed-arrival" : null;
}

function settle(w, S, origin) {
  const c = contexts.get(w), at = w.time;
  if (!c?.active.length) return;
  const sinceOrigin = at - (origin ?? 0);
  const decision = at > c.last + EPS && Math.abs(sinceOrigin * 2 - Math.round(sinceOrigin * 2)) <= 1e-5;
  if (!decision && (origin !== undefined || at + EPS < c.lastLifecycle + .5)) return;
  c.lastLifecycle = at;
  if (decision) c.last = w.strikes.lastExchange = at;
  let changed;
  const note = ship => (changed ||= []).push(ship.id);
  const fire = (h) => {
    const { i, row, ship } = h;
    if (row.cancelled || !live(row) || !ship.alive || layer(ship) !== 0 ||
        row.consumedAt !== undefined || ship.flightRevision !== row.flightRevision) return;
    if (row.terminalSensor ? !hasTerminalSensor(ship) : Object.keys(row.next).some(type => !has(ship, type))) {
      // Advanced rows report a consumed latch; the quick sensor's transitionAt reports application.
      if (!row.terminalSensor) row.consumedAt = at;
      row.cancelled = true; status(w, S, i, row, "deviated", "posture-hardware-lost"); return;
    }
    row.consumedAt = at;
    overlay(w, S, i, row, ship, row.next);
    note(ship);
    S.record(w, "strike-posture-transition", { side: i.side, shipId: row.shipId, slotKey: row.slotKey,
      instanceId: i.id, trigger: row.trigger.kind, time: at });
  };
  if (decision) {
    while (c.due[c.dueIndex]?.row.trigger.dueAt <= at + EPS) fire(c.due[c.dueIndex++]);
    for (let j = c.ranges.length - 1; j >= 0; j--) {
      const h = c.ranges[j], { i, row, ship } = h;
      if (!row.cancelled && live(row) && ship.alive && row.consumedAt === undefined) {
        const t = localTrack(ship, i.target, at, row.trigger.maxEvidenceAgeSeconds);
        if (t) {
          const dt = at - (t.stateEpoch ?? t.epoch);
          if (Math.hypot(ship.x - t.x - t.vx * dt, ship.y - t.y - t.vy * dt) <= row.trigger.maxRangeKm) fire(h);
        }
      }
      if (row.cancelled || !live(row) || !ship.alive || row.consumedAt !== undefined) c.ranges.splice(j, 1);
    }
  }
  for (let j = c.active.length - 1; j >= 0; j--) {
    const h = c.active[j], { i, row, ship } = h;
    if (!live(row)) { c.active.splice(j, 1); continue; }
    if (!ship.alive || layer(ship) !== 0) {
      if (ship.alive) { clearPosture(w, S, i, row, ship); note(ship); }
      status(w, S, i, row, "ended", ship.alive ? "left-layer" : "hull-ended");
      c.active.splice(j, 1); continue;
    }
    if (ship.flightRevision !== row.flightRevision && !row.cancelled) refreshOverride(w, S, ship, empty);
    if (row.cancelled) continue;
    measureExecution(w, S, h);
    const timingDue = at + EPS >= row.arriveAt + i.toleranceSeconds;
    if (decision && row.terminal && row.status !== "deviated") {
      const active = ship.flight.legs?.[ship.flightProgress?.index ?? 0];
      if (active?.mode === "strike") {
        const local = localTrack(ship, i.target, at, 180);
        status(w, S, i, row, local ? "on-plan" : "waiting-for-local-fix", local ? "receiver-range" : "no-receiver-range");
      }
    }
    if (!row.postureCleared && timingDue && ["complete", "failed"].includes(ship.flightProgress?.status) &&
        (!row.trigger || row.consumedAt !== undefined || at >= i.installedAt + 3600 ||
          row.trigger.kind === "on-local-range")) {
      if (row.status !== "deviated")
        status(w, S, i, row, ship.flightProgress.status === "failed" ? "deviated" : "ended",
          ship.flightProgress.status === "failed" ? (ship.flightProgress.failure?.code ?? "flight-failed") : "route-completed");
      clearPosture(w, S, i, row, ship); note(ship);
      c.active.splice(j, 1);
    }
  }
  return changed;
}

function clearPosture(w, S, i, row, ship) {
  row.postureCleared = true;
  overlay(w, S, i, row, ship, empty);
  if (row.surfaceAvoidance !== undefined && !row.surfaceOverridden)
    S.applySystemPatch(w, ship, { systems: { surfaceAvoidance: row.surfaceBefore } });
}

function facet(w, ship) {
  const h = contexts.get(w)?.bound.get(ship.id) ?? (() => {
    for (const i of w.strikes?.instances ?? []) {
      const row = i.slots.find(r => r.shipId === ship.id);
      if (row) return { i, row };
    }
  })();
  if (!h) return undefined;
  const { target, ...view } = assignment(h.i, h.row, w.time);
  return { ...view, target: target.kind === "delivered-track" ?
    { kind: target.kind, measuredAt: target.measuredAt, age: target.age } : target,
    support: h.i.slots.filter(r => r !== h.row).map(r => ({ slotKey: r.slotKey, role: r.role })) };
}

function basis(target, at) {
  return target.kind === "delivered-track" ? { kind: target.kind, sourceHullId: target.sourceHullId, contactId: target.contactId,
    x: target.x, y: target.y, vx: target.vx, vy: target.vy, stateAt: target.stateAt, measuredAt: target.measuredAt,
    positionSigma: target.positionSigma, age: at - target.measuredAt } : { ...target };
}

function assignment(i, row, at) {
  return { instanceId: i.id, slotKey: row.slotKey, role: row.role, axisRad: row.axisRad,
    axisToleranceRad: row.axisToleranceRad, commonTime: i.arriveAt, arriveAt: row.arriveAt,
    toleranceSeconds: i.toleranceSeconds, gateRadiusKm: i.gateRadiusKm, timedMark: { ...row.timedMark },
    target: basis(i.target, at), fallback: "end-role-coast", status: row.status, reason: row.reason, statusAt: row.statusAt,
    ...(row.terminalSensor ? { terminalSensor: row.terminalSensor, sensorDueAt: row.trigger.dueAt } : {}),
    ...(row.consumedAt === undefined ? {} : { transitionAt: row.consumedAt }),
    ...(row.warning ? { warning: { ...row.warning } } : {}),
    ...(row.execution?.gate ? { observedGate: { ...row.execution.gate } } : {}),
    ...(row.execution?.pass ? { observedPass: { ...row.execution.pass } } : {}),
    ...(row.gate ? { forecastGate: { ...row.gate } } : {}), ...(row.pass ? { forecastPass: { ...row.pass } } : {}) };
}

const sameSlotFlight = (row, ship) => ship && Number.isFinite(row.flightRevision) && ship.flightRevision === row.flightRevision;
const activeSlotFlight = (row, ship) => ship && (sameSlotFlight(row, ship) ||
  row.execution?.route?.status === "resumed" && ship.flightRevision === row.execution.route.revision);
const routeReasons = Object.freeze({ "temporarily-overridden": "flight-temporarily-overridden", resumed: "flight-resumed",
  superseded: "flight-superseded", unproven: "flight-lineage-unavailable" });
const flightReasons = Object.values(routeReasons);
const flightReason = status => routeReasons[status] ?? routeReasons.unproven;

function flightRoute(row, ship) {
  const route = row.execution?.route;
  if (!route) return ship && !sameSlotFlight(row, ship) ? { status: "unproven" } : undefined;
  const { revision, ...view } = route;
  if (route.status === "temporarily-overridden" && !ownsSavedFlight(ship?.flightLayers, revision) ||
      route.status === "resumed" && !activeSlotFlight(row, ship)) return { ...view, status: "unproven" };
  return view;
}

// Called only at order/layer commits, while the outgoing progress is still owned by its effective revision.
function flightChanged(w, ship, changed, selectedRevision, stacks) {
  const bound = contexts.get(w)?.bound.get(ship.id);
  if (!bound || bound.ship !== ship || bound.i.side !== ship.side || !live(bound.row)) return;
  const { i, row } = bound, execution = row.execution;
  if (!execution) return;
  const route = execution.route, revision = route?.revision ?? row.flightRevision;
  if (!Number.isFinite(revision) || route?.status === "superseded") return;
  if (route?.status === "temporarily-overridden") {
    if (changed && selectedRevision === revision)
      Object.assign(route, { status: "resumed", resumedAt: w.time, revision: (ship.flightRevision ?? 0) + 1 });
    else if (!ownsSavedFlight(stacks, revision))
      Object.assign(route, { status: "superseded", supersededAt: w.time });
    return;
  }
  if (!changed || ship.flightRevision !== revision) return;
  if (ship.alive && row.terminal) {
    const { terminal, fallback } = slotExecution(i, row, ship, undefined, w.time, false);
    if (Number.isFinite(terminal.startedAt) && terminal.startedAt >= i.installedAt && terminal.startedAt <= w.time)
      execution.terminalStartedAt ??= terminal.startedAt;
    if (Number.isFinite(fallback.at) && fallback.at >= i.installedAt && fallback.at <= w.time)
      execution.fallback = fallback;
  }
  if (ownsSavedFlight(stacks, revision)) {
    const top = stacks.order.layers.at(-1);
    execution.route = { status: "temporarily-overridden", revision, overriddenAt: w.time,
      ...(top?.ownerId ? { overriddenBy: top.ownerId } : {}) };
  } else execution.route = { ...route, status: "superseded", revision, supersededAt: w.time };
}

const flightLegs = ship => ship.flight.mode === "sequence" ? ship.flight.legs : [ship.flight];
function terminalEntryAt(progress, index) {
  if (!progress || index < 0 || progress.index < index) return undefined;
  return progress.index === index ? progress.startedAt : progress.transitions?.find(t => t.index === index - 1)?.time;
}

// The accepted slot owns just the entry epoch once flight progress can no longer supply it.
function retainTerminalEntries(w) {
  for (const i of w.strikes.instances) for (const row of i.slots) {
    if (!row.terminal || !row.execution || row.execution.terminalStartedAt !== undefined) continue;
    const ship = w.ships.find(s => s.id === row.shipId && s.side === i.side);
    if (!activeSlotFlight(row, ship)) continue;
    const index = flightLegs(ship).findIndex(leg => leg.mode === "strike");
    const startedAt = terminalEntryAt(ship.flightProgress, index);
    if (!Number.isFinite(startedAt) || startedAt < i.installedAt || startedAt > w.time) continue;
    // On a loss boundary, progress alone can include a leg settled after destruction.
    if (!ship.alive) {
      const end = row.reason === "hull-ended" ? row.statusAt : w.time;
      const loss = e => e.side === i.side && !e.truthOnly && e.shipId === row.shipId &&
        ["combat-kill", "surface-impact"].includes(e.type) && (e.at ?? e.time) >= i.installedAt && (e.at ?? e.time) <= end;
      const kill = w.events.find(loss) ?? (w.planningSchedule?.[i.side]?.execution?.report ??
        w.turnReport?.sides?.[i.side])?.notices?.find(loss);
      if (!kill || startedAt >= (kill.at ?? kill.time)) continue;
    }
    row.execution.terminalStartedAt = startedAt;
  }
}

function slotExecution(i, row, ship, receipts, at) {
  const sameFlight = activeSlotFlight(row, ship);
  const legs = sameFlight && flightLegs(ship);
  const progress = legs && ship.flightProgress;
  const terminalIndex = row.terminal && legs ? legs.findIndex(leg => leg.mode === "strike") : -1;
  const startedAt = terminalEntryAt(progress, terminalIndex);
  const retainedEntry = row.execution?.terminalStartedAt;
  const receipt = (types, start, end) => receipts?.find(e => types.includes(e.type) &&
    (e.at ?? e.time) >= start && (e.at ?? e.time) <= end);
  const recordedLoss = sameFlight && row.reason === "hull-ended";
  const lost = sameFlight && (recordedLoss || ship.alive === false);
  const kill = lost && receipt(["combat-kill", "surface-impact"], i.installedAt, recordedLoss ? row.statusAt : at);
  const loss = lost ? { status: "hull-ended", ...(kill ? { at: kill.at ?? kill.time,
    ...(kill.cause || kill.type === "surface-impact" ? { cause: kill.cause ?? "surface" } : {}) } : {}) } : null;
  const terminal = { status: row.terminal ? "unavailable" : "not-planned" };
  const arming = { status: row.terminal ? "unavailable" : "not-applicable" };
  const expenditure = { status: row.terminal ? "unavailable" : "not-applicable" };
  const fallback = !sameFlight && row.execution?.fallback ? { ...row.execution.fallback } : { status: "unavailable" };
  if (Number.isFinite(retainedEntry) && retainedEntry !== startedAt)
    return { terminal: { status: "historical", startedAt: retainedEntry }, arming, expenditure, fallback, ...(loss ? { loss } : {}) };
  const exit = terminalIndex >= 0 && legs[terminalIndex + 1];
  if (terminalIndex >= 0) terminal.armPolicy = legs[terminalIndex].arm ?? "terminal";
  if (exit) fallback.plannedMode = exit.mode;
  if (progress) {
    const failed = progress.status === "failed" && progress.failure;
    if (failed && !lost) Object.assign(fallback, { status: "coasting-after-failure",
      at: failed.time, reason: failed.terminalReason ?? failed.code });
    if (terminalIndex >= 0 && progress.index < terminalIndex)
      terminal.status = "not-reached";
    if (terminalIndex >= 0 && progress.index >= terminalIndex) {
      const completed = progress.transitions?.find(t => t.index === terminalIndex && t.mode === "strike");
      const enteredFallback = progress.fallbacks?.find(f => f.fromLeg === terminalIndex &&
        f.toLeg === legs[terminalIndex].onFailure && f.failure?.legIndex === terminalIndex);
      const terminalFailure = enteredFallback?.failure ?? (failed?.legIndex === terminalIndex ? failed : null);
      const reason = terminalFailure?.terminalReason ?? terminalFailure?.code;
      // SYSTEM can settle ordinary progress after physical hull loss. Such a
      // transition does not prove the destroyed hull executed the new leg.
      if (loss?.at !== undefined && startedAt >= loss.at) terminal.status = "not-reached";
      else {
        const endedAt = Math.min(terminalFailure?.time ?? completed?.time ?? Infinity, loss?.at ?? Infinity);
        const endedByLoss = lost && !(terminalFailure?.time < loss?.at || completed?.time < loss?.at);
        Object.assign(terminal, { status: endedByLoss ? "hull-ended" : terminalFailure ? "failed" : completed ? "completed" : "active",
          ...(Number.isFinite(startedAt) ? { startedAt } : {}),
          ...(Number.isFinite(endedAt) ? { endedAt } : {}),
          ...(!endedByLoss && terminalFailure ? { reason } : {}) });
        // Route clocks resume; unversioned physical receipts cannot distinguish flights across an override.
        const sameReceiptFlight = sameSlotFlight(row, ship);
        const armed = sameReceiptFlight && receipt(["warhead-armed"], startedAt, Math.min(endedAt, at));
        // The physical receipt can follow the guidance command that ended the leg.
        const blast = sameReceiptFlight && receipt(["combat-blast"], startedAt, loss?.at ?? terminalFailure?.time ?? at);
        if (armed) Object.assign(arming, { status: "armed", at: armed.at ?? armed.time, mode: armed.mode });
        if (blast) Object.assign(expenditure, { status: "detonated", at: blast.at ?? blast.time });
        if (enteredFallback && (!lost || enteredFallback.at < loss?.at)) Object.assign(fallback, {
          status: "fallback-entered", at: enteredFallback.at, mode: legs[enteredFallback.toLeg].mode, reason });
        else if (completed && exit && (!lost || completed.time < loss?.at)) Object.assign(fallback, {
          status: "exit-entered", at: completed.time, mode: exit.mode });
      }
    }
  }
  return { terminal, arming, expenditure, fallback, ...(loss ? { loss } : {}) };
}

function ownView(w, side, execution = false) {
  const plans = instances(w, side);
  const planView = (i, detail) => ({ id: i.id, kind: "strike", installedAt: i.installedAt,
    arriveAt: i.arriveAt, toleranceSeconds: i.toleranceSeconds, gateRadiusKm: i.gateRadiusKm, target: basis(i.target, w.time),
    slots: i.slots.map(row => ({ shipId: row.shipId, ...assignment(i, row, w.time), ...detail?.(i, row) })) });
  if (!execution) return plans.map(i => planView(i));
  if (!plans.length) return [];
  const relevant = new Set(plans.flatMap(i => i.slots.map(r => r.shipId)));
  const ships = new Map(w.ships.filter(s => s.side === side && relevant.has(s.id)).map(s => [s.id, s]));
  const receipts = new Map();
  const schedule = w.planningSchedule?.[side];
  const report = schedule?.execution?.report ?? schedule?.turnReport ?? w.turnReport?.sides?.[side];
  for (const source of [w.events, report?.notices]) for (const e of source ?? []) {
    if (e.side !== side || e.truthOnly || !relevant.has(e.shipId) ||
        !["warhead-armed", "combat-blast", "combat-kill", "surface-impact"].includes(e.type)) continue;
    if (!receipts.has(e.shipId)) receipts.set(e.shipId, []);
    receipts.get(e.shipId).push(e);
  }
  return plans.map(i => planView(i, (instance, row) => {
    const ship = ships.get(row.shipId), route = flightRoute(row, ship);
    const laterHullLoss = row.reason === "hull-ended" && route?.status === "superseded";
    const flightDeviation = laterHullLoss || row.status === "deviated" && flightReasons.includes(row.reason);
    return {
      ...(flightDeviation ? { status: "deviated", reason: flightReason(route?.status),
        statusAt: route?.supersededAt ?? route?.resumedAt ?? route?.overriddenAt ?? row.statusAt } : {}),
      gateReview: row.execution?.reviewed ? missedMark(instance, row) ?? "within-tolerance" : "not-recorded",
      slotExecution: { ...slotExecution(instance, row, ship, receipts.get(row.shipId), w.time), ...(route ? { route } : {}) },
    };
  }));
}

module.exports = { FORMAT, prepare, solve, stage, addOrders, abort, formationRole, apply, restore,
  validateInstall, refreshOverride, flightChanged, abortsHull, deadline, settle, retainTerminalEntries, facet, ownView, reject, markReader,
  qualifiedPlanTrack, earlierQuickGate, missileGateMinDistanceKm, missileWingExampleLead };
