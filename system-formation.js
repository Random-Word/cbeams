(function (root, factory) {
  const api = typeof module === "object" && module.exports ?
    factory(require("./fleet-contact-bubbles.js"), require("./contact-targeting.js")) :
    factory(root.FleetContactBubbles, root.ContactTargeting);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsFormation = api;
})(typeof globalThis === "object" ? globalThis : this, function (Bubbles, Targeting) {
"use strict";

const patterns = ["line", "column", "wedge", "custom"];
const pick = (value, keys) => Object.fromEntries(keys.filter(k => value[k] !== undefined).map(k => [k, value[k]]));
function offsets(count, pattern, spacing, custom = []) {
  return Array.from({ length: count }, (_, i) => pattern === "custom" ? custom[i] :
    pattern === "line" ? { forward: 0, lateral: i ? (i % 2 ? 1 : -1) * Math.ceil(i / 2) * spacing : 0 } :
    pattern === "column" ? { forward: -i * spacing, lateral: 0 } :
    { forward: -Math.ceil(i / 2) * spacing, lateral: i ? (i % 2 ? 1 : -1) * Math.ceil(i / 2) * spacing : 0 });
}
function rotate(slot, bearing) {
  return { x: slot.forward * Math.cos(bearing) - slot.lateral * Math.sin(bearing),
    y: slot.forward * Math.sin(bearing) + slot.lateral * Math.cos(bearing) };
}
function allocateSlots(roots, take, release) {
  const optional = [], allocated = [], vacant = [];
  const byKey = (a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  function reserve(row, tentative) {
    const kit = take(row, tentative);
    if (!kit) return false;
    allocated.push({ row, kit });
    for (const child of row.children.slice().sort(byKey)) {
      if (!child.required) optional.push(child);
      else if (!reserve(child, tentative) && tentative) return false;
    }
    return true;
  }
  for (const row of roots.slice().sort(byKey)) {
    if (row.required) reserve(row, false);
    else optional.push(row);
  }
  while (optional.length) {
    optional.sort((a, b) => byKey(b, a));
    const row = optional.pop(), start = allocated.length, pending = optional.length;
    if (reserve(row, true)) continue;
    for (const { kit } of allocated.splice(start)) release(kit);
    optional.length = pending;
    vacant.push(row);
  }
  return { allocated: allocated.sort((a, b) => byKey(a.row, b.row)), vacant };
}
function extrapolate(p, at) {
  return { ...p, x: p.x + p.vx * (at - p.epoch), y: p.y + p.vy * (at - p.epoch) };
}
function target(plan, at, bodyPose) {
  const p = plan.bodyId ? bodyPose(plan.bodyId, at) : extrapolate(plan.reference, at);
  return { ...p, x: p.x + plan.offset.x, y: p.y + plan.offset.y };
}
function polynomial(ship, end, seconds) {
  const c = {}, d = {};
  for (const [x, v] of [["x", "vx"], ["y", "vy"]]) {
    c[x] = 3 * (end[x] - ship[x]) / seconds ** 2 - (2 * ship[v] + end[v]) / seconds;
    d[x] = -2 * (end[x] - ship[x]) / seconds ** 3 + (ship[v] + end[v]) / seconds ** 2;
  }
  return { c, d };
}
function envelope(ship, end, seconds, acceleration, maxSpeed) {
  const { c, d } = polynomial(ship, end, seconds);
  const peakAcceleration = Math.max(Math.hypot(2 * c.x, 2 * c.y),
    Math.hypot(2 * c.x + 6 * d.x * seconds, 2 * c.y + 6 * d.y * seconds));
  // The velocity curve lies in the convex hull of these quadratic Bezier controls.
  const speedBound = Math.max(Math.hypot(ship.vx, ship.vy), Math.hypot(end.vx, end.vy),
    Math.hypot(ship.vx + c.x * seconds, ship.vy + c.y * seconds));
  return { feasible: peakAcceleration <= acceleration * .9 && speedBound <= maxSpeed,
    peakAcceleration, speedBound, constraint: peakAcceleration / Math.max(1e-12, acceleration * .9) >=
      speedBound / maxSpeed ? "acceleration" : "speed" };
}
function search(test, timeout, feasible) {
  if (!feasible) return null;
  let seconds = 5, previous = seconds;
  while (seconds < timeout && !test(seconds).feasible) { previous = seconds; seconds = Math.min(timeout, seconds * 1.2); }
  if (!test(seconds).feasible) return null;
  for (let i = 0; i < 24; i++) {
    const mid = (previous + seconds) / 2;
    if (test(mid).feasible) seconds = mid; else previous = mid;
  }
  return seconds;
}
// Commanded cubic acceleration is linear in time; sample it for a heat forecast.
function cubicHeat(ship, end, seconds, api) {
  const { c, d } = polynomial(ship, end, seconds), n = 32, segments = [];
  for (let i = 0; i < n; i++) {
    const t = (i + .5) * seconds / n;
    segments.push({ acceleration: Math.hypot(2 * c.x + 6 * d.x * t, 2 * c.y + 6 * d.y * t), dt: seconds / n });
  }
  return api.heat(ship, segments);
}
function slotIssues(members, flight) {
  const issues = [], leadId = flight.leadId ?? members[0];
  const reject = (code, message, path = "flight", recovery = "Choose an addressed lead and use one slot per hull.") =>
    issues.push({ code, shipId: leadId, path, message, recovery });
  if (!members.includes(leadId)) reject("FORMATION_LEAD", "The lead must be one of the explicitly ordered own hulls.");
  if (flight.pattern === "custom" && flight.offsets?.length !== members.length)
    reject("FORMATION_SLOTS", "Custom offsets need exactly one slot per hull, lead first.");
  if (flight.offsets !== undefined && flight.pattern !== "custom")
    reject("FORMATION_SLOT_CONFLICT", "Offsets require pattern:'custom'; line, column and wedge use spacing.", "flight.offsets",
      "Choose pattern:'custom' with offsets, or omit offsets and use line, column or wedge with spacing.");
  if (flight.spacing !== undefined && flight.pattern === "custom")
    reject("FORMATION_SLOT_CONFLICT", "Spacing does not apply to explicit custom offsets.", "flight.spacing",
      "Omit spacing for custom offsets, or choose line, column or wedge with spacing.");
  if (flight.leadMaxAge !== undefined && !flight.maintainStation)
    reject("FORMATION_STATION_CONFLICT", "leadMaxAge applies only to maintained stations using delivered lead navigation.", "flight.leadMaxAge",
      "Set maintainStation:true to follow the lead after arrival, or omit leadMaxAge.");
  return issues;
}
function executionPlan({ ratedEarliestAfter, emergencyEarliestAfter, emergencyCost, ...hull }) {
  return hull;
}
function plan(members, flight, at, api) {
  const issues = [], reject = (code, shipId, message, details = {}) => issues.push({
    code, shipId, path: "flight", message,
    recovery: "Increase arrivalAfter/timeout, shorten the route or slot spacing, or exclude the constrained hull and explicitly replot.", ...details });
  const leadId = flight.leadId || members[0]?.id;
  const ordered = [...members.filter(s => s.id === leadId), ...members.filter(s => s.id !== leadId)];
  if (!members.length) return { issues, hulls: [] };
  issues.push(...slotIssues(members.map(s => s.id), flight));
  const objective = flight.objective, layer = members[0].layer ?? 0;
  let reference, bodyId;
  if (objective.point) reference = { ...objective.point, epoch: at };
  else if (objective.bodyId) {
    bodyId = objective.bodyId;
    if (!api.bodies.some(b => b.id === bodyId) || layer !== 0)
      reject("FORMATION_BODY", leadId, "A body-relative objective requires a public body and layer 0.");
  } else {
    const resolution = api.resolveContact(objective.contactId), contact = resolution.contact;
    if (!contact) reject("FORMATION_CONTACT", leadId, "The objective requires one delivered ranged track.",
      { ...Targeting.referenceDetails(resolution),
        recovery: "Choose an acceptedForms address for the delivered ranged formation objective." });
    else reference = { x: contact.x, y: contact.y, vx: contact.vx, vy: contact.vy,
      layer: contact.layer ?? 0, epoch: contact.epoch, contactId: contact.id,
      positionSigma: contact.positionSigma ?? null, velocitySigma: contact.velocitySigma ?? null };
  }
  if (reference && (reference.layer ?? 0) !== layer)
    reject("FORMATION_LAYER", leadId, "The objective and every formation hull must share a layer.");
  if (reference && Math.hypot(reference.vx, reference.vy) > api.maxSpeed + (flight.velocityTolerance ?? 1))
    reject("FORMATION_VELOCITY_LIMIT", leadId, "Matching this objective velocity exceeds the physical ship speed limit.",
      { actual: Math.hypot(reference.vx, reference.vy), max: api.maxSpeed });
  if (issues.length) return { issues, hulls: [] };
  const slots = offsets(ordered.length, flight.pattern || "line", flight.spacing ?? 500, flight.offsets);
  const common = { reference, bodyId, leadId, bearing: flight.approachBearing ?? 0,
    objectiveOffset: rotate(objective.offset || { forward: 0, lateral: 0 }, flight.approachBearing ?? 0) };
  const hulls = ordered.map((ship, index) => {
    const slot = rotate(slots[index], common.bearing);
    const p = { ...common, offset: { x: slot.x + common.objectiveOffset.x, y: slot.y + common.objectiveOffset.y },
      slot, leadOffset: { x: slot.x - rotate(slots[0], common.bearing).x, y: slot.y - rotate(slots[0], common.bearing).y },
      shipId: ship.id, members: ordered.map(s => s.id), formationId: flight.id, startedAt: at };
    const emergency = flight.emergencyPower === true, a = api.acceleration(ship, emergency);
    const tester = limit => seconds => envelope(ship, target(p, at + seconds, api.bodyPose), seconds, limit, api.maxSpeed);
    const test = tester(a), usable = !!a && (ship.layer ?? 0) === layer;
    const found = search(test, flight.timeout, usable);
    // Report both power settings so a rated-infeasible clock shows its emergency alternative.
    const rated = emergency ? search(tester(api.acceleration(ship, false)), flight.timeout, usable) : found;
    const overdriveTest = tester(api.acceleration(ship, true));
    const overdrive = emergency ? found : search(overdriveTest, flight.timeout, usable);
    if (found === null) {
      reject(!a ? "NO_PROPULSION" : (ship.layer ?? 0) !== layer ? "FORMATION_LAYER" : "FORMATION_SEARCH_FAILED",
        ship.id, "No feasible timed cubic approach was found inside the timeout; this is not proof every trajectory is impossible.",
        { acceleration: a, maxSpeed: api.maxSpeed, timeout: flight.timeout, ...test(flight.timeout),
          ...(overdrive !== null ? { emergencyEarliestAfter: overdrive,
            recovery: "Rated propulsion cannot meet this timeout; emergencyPower:true can (preview its heat cost), or increase timeout." } : {}) });
    }
    return { ...p, earliestAfter: found ?? flight.timeout, acceleration: a, test, overdriveTest,
      ratedEarliestAfter: rated, emergencyEarliestAfter: overdrive };
  });
  const slowest = hulls.reduce((a, b) => a.earliestAfter >= b.earliestAfter ? a : b);
  const arrivalAfter = flight.arrivalAfter ?? Math.ceil(slowest.earliestAfter * 1.1);
  for (const [i, hull] of hulls.entries()) {
    const index = api.slotIndex?.(hull.shipId) ?? i;
    const seconds = arrivalAfter + index * (flight.echelonSeconds ?? 0), limits = hull.test(seconds);
    hull.arrivalAt = at + seconds; hull.constraint = limits.constraint;
    hull.peakAcceleration = limits.peakAcceleration; hull.speedBound = limits.speedBound;
    hull.feasible = limits.feasible && seconds <= flight.timeout;
    const overdrive = hull.emergencyEarliestAfter;
    if (overdrive !== null) {
      const after = Math.max(seconds, overdrive);
      hull.emergencyCost = { arrivalAfter: after, feasibleAtRequested: hull.overdriveTest(seconds).feasible && seconds <= flight.timeout,
        ...pick(cubicHeat(ordered[i], target(hull, at + after, api.bodyPose), after, api),
          ["peakHeat", "burnoutProbability", "expectedBurnouts"]),
        basis: "Emergency-power cubic transfer heat without gravity compensation; assumes no earlier burnout." };
    }
    if (!hull.feasible) reject("FORMATION_TIMING", hull.shipId, "This hull cannot meet the requested formation clock within the bounded guidance envelope.",
      { arrivalAfter: seconds, earliestAfter: hull.earliestAfter, ratedEarliestAfter: hull.ratedEarliestAfter,
        emergencyEarliestAfter: overdrive, ...(hull.emergencyCost ? { emergencyCost: hull.emergencyCost } : {}),
        timeout: flight.timeout, acceleration: hull.acceleration, maxSpeed: api.maxSpeed, ...limits,
        recovery: `Set arrivalAfter >= ${Math.ceil(hull.earliestAfter)} s${flight.emergencyPower !== true && hull.emergencyCost?.feasibleAtRequested ?
          `, or add emergencyPower:true (meets this clock; forecast burnout probability ${(hull.emergencyCost.burnoutProbability * 100).toFixed(1)}%)` : ""}, or exclude the constrained hull.` });
    delete hull.test; delete hull.overdriveTest;
  }
  return { id: flight.id, arrivalAfter, slowestHull: slowest.shipId, constraint: slowest.constraint,
    hulls, issues, basis: "Timed cubic transfer envelope; public ephemerides and frozen delivered contact CV. Numerical preview checks actual guidance, gravity and impacts." };
}
function stationTarget(ship, flight, at, bodyPose, friendlyOf = Bubbles.friendlyOf) {
  const plan = flight._formation;
  if (!plan) return null;
  if (flight.maintainStation && ship.flightProgress?.arrivedAt !== undefined && at >= plan.arrivalAt && ship.id !== plan.leadId) {
    const fix = friendlyOf ? friendlyOf(ship, plan.leadId) : null;
    if (!fix || fix.alive === false || fix.layer !== undefined && fix.layer !== (ship.layer ?? 0) ||
      !Number.isFinite(fix.epoch) || fix.epoch > at || at - fix.epoch > (flight.leadMaxAge ?? 120)) return null;
    const p = extrapolate(fix, at);
    return { ...p, x: p.x + plan.leadOffset.x, y: p.y + plan.leadOffset.y };
  }
  return target(plan, at, bodyPose);
}
function goal(ship, flight, at, bodyPose, friendlyOf) {
  const p = stationTarget(ship, flight, at, bodyPose, friendlyOf), plan = flight._formation;
  if (!p) return { reached: false, failed: true, terminalReason: "lead-navigation-unavailable",
    condition: "fresh delivered lead navigation in this layer" };
  const positionError = Math.hypot(ship.x - p.x, ship.y - p.y), velocityError = Math.hypot(ship.vx - p.vx, ship.vy - p.vy);
  return { reached: at >= plan.arrivalAt && positionError <= (flight.positionTolerance ?? 10) &&
    velocityError <= (flight.velocityTolerance ?? 1), positionError, velocityError,
    scheduledAt: plan.arrivalAt, condition: "scheduled slot position and velocity" };
}
function force(ship, flight, at, api) {
  const p = stationTarget(ship, flight, at, api.bodyPose, api.friendlyOf);
  if (!p) return { x: 0, y: 0 };
  const t = flight._formation.arrivalAt - at, tau = Math.max(3, 2 * (api.guidanceCadence || .05));
  const end = t > tau ? target(flight._formation, flight._formation.arrivalAt, api.bodyPose) : p;
  const gravity = api.gravity(ship, at);
  let ax, ay;
  if (t > tau) {
    ax = 6 * (end.x - ship.x - ship.vx * t) / t ** 2 - 2 * (end.vx - ship.vx) / t;
    ay = 6 * (end.y - ship.y - ship.vy * t) / t ** 2 - 2 * (end.vy - ship.vy) / t;
  } else {
    ax = (p.x - ship.x) / tau ** 2 + 2 * (p.vx - ship.vx) / tau;
    ay = (p.y - ship.y) / tau ** 2 + 2 * (p.vy - ship.vy) / tau;
  }
  ax -= gravity.x; ay -= gravity.y;
  const a = api.acceleration(ship, flight.emergencyPower === true), n = Math.hypot(ax, ay), scale = n > a ? a / n : 1;
  return { x: ax * scale * api.mass(ship), y: ay * scale * api.mass(ship) };
}
function encounters(points, contacts, range) {
  return contacts.filter(c => c.kind === "track" && c.allegiance !== "friendly").map(c => {
    let closest = Infinity, at = null, entryAt = null;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if ((a.layer ?? 0) !== (c.layer ?? 0) || a.layer !== b.layer || a.segment !== b.segment || b.time <= a.time) continue;
      const q = extrapolate(c, a.time), dt = b.time - a.time;
      const x = a.x - q.x, y = a.y - q.y, vx = (b.x - a.x) / dt - c.vx, vy = (b.y - a.y) / dt - c.vy;
      const vv = vx * vx + vy * vy, t = vv ? Math.max(0, Math.min(dt, -(x * vx + y * vy) / vv)) : 0;
      const distance = Math.hypot(x + vx * t, y + vy * t);
      if (distance < closest) { closest = distance; at = a.time + t; }
      const cc = x * x + y * y - range * range, dot = x * vx + y * vy, discriminant = dot * dot - vv * cc;
      const enter = cc <= 0 ? 0 : vv && discriminant >= 0 ? (-dot - Math.sqrt(discriminant)) / vv : Infinity;
      if (enter >= 0 && enter <= dt) entryAt ??= a.time + enter;
    }
    return { contactId: c.id, closestApproachKm: Number.isFinite(closest) ? closest : null, closestAt: at,
      weaponRangeEntryAt: entryAt, weaponRangeKm: range,
      assumption: "Delivered contact constant velocity; piecewise-linear forecast samples. Range geometry only, not fire eligibility.",
      positionSigma: c.positionSigma ?? null, velocitySigma: c.velocitySigma ?? null, evidenceEpoch: c.epoch };
  });
}
function forecastFor(forecasts, id, shipIds, { leadId = shipIds[0], startedAt } = {}) {
  const ordered = shipIds.includes(leadId) ? [leadId, ...shipIds.filter(shipId => shipId !== leadId)] : shipIds;
  return forecasts?.find(row => row.id === id && (startedAt === undefined || row.startedAt === startedAt) &&
    row.memberOrder?.length === ordered.length && row.memberOrder.every((shipId, i) => shipId === ordered[i]));
}
function standingSlots(own, flight) {
  const instance = flight._formation;
  return instance.members.flatMap((id, index) => {
    const hull = own.find(s => s.id === id && s.alive !== false);
    const peer = hull?.flight, plan = peer?._formation;
    return peer?.startedAt === flight.startedAt && plan?.formationId === instance.formationId &&
      plan.members.length === instance.members.length && plan.members.every((member, i) => member === instance.members[i]) ?
      [{ id, index, offset: plan.slot }] : [];
  });
}
function rotatingTargetInto(out, lead, age, heading, rate, forward, lateral) {
  const c = Math.cos(heading), s = Math.sin(heading);
  const x = c * forward - s * lateral, y = s * forward + c * lateral;
  out.x = lead.x + lead.vx * age + x;
  out.y = lead.y + lead.vy * age + y;
  out.vx = lead.vx - rate * y;
  out.vy = lead.vy + rate * x;
  return out;
}
return { patterns, offsets, rotate, allocateSlots, envelope, search, slotIssues, executionPlan, plan, target, stationTarget, goal, force, encounters, forecastFor, standingSlots,
  rotatingTargetInto };
});
