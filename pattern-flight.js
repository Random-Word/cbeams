"use strict";
const Formation = require("./system-formation.js");
const coast = Object.freeze({ mode: "coast" });
const graceSeconds = 2;
const frameCadence = .5;
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

function station(frame, slot, flight, time, heading) {
  return { frame, leadId: flight.shipId, flightRevision: slot.flightRevision,
    forward: slot.forwardKm, lateral: slot.lateralKm, deadline: time + frame.timeout,
    heading, rate: 0, rateHeading: heading, rateAt: time, sampledAt: time, validAt: time,
    leadSegment: null, childSegment: null,
    positionError: Math.hypot(slot.forwardKm, slot.lateralKm), velocityError: 0, status: "approaching" };
}
function installedStation(ship, flight) {
  const s = ship.patternSlot?.station;
  return s && s.flightRevision === ship.flightRevision && flight.mode === "station" && flight.shipId === s.leadId ? s : null;
}
function frameInto(out, frame, lead, bodies, time, age, poseAt, pose) {
  if (frame.kind === "map") { out.heading = frame.angleRad; out.rate = 0; return true; }
  if (frame.kind === "leadVelocity") {
    if (!lead.vx && !lead.vy) return false;
    out.heading = Math.atan2(lead.vy, lead.vx);
    return true;
  }
  if ((lead.layer ?? 0) !== 0) return false;
  const center = poseAt(bodies, frame.bodyId, time, pose);
  const x = lead.x + lead.vx * age - center.x, y = lead.y + lead.vy * age - center.y;
  const r2 = x * x + y * y;
  if (!r2) return false;
  out.heading = Math.atan2(y, x);
  out.rate = (x * (lead.vy - center.vy) - y * (lead.vx - center.vx)) / r2;
  return true;
}
function continuous(s, child, lead) {
  return lead && lead.alive !== false && !lead.ended && (child.layer ?? 0) === (lead.layer ?? 0) &&
    (s.leadSegment === null || lead.layerSegment === undefined || s.leadSegment === lead.layerSegment) &&
    (s.childSegment === null || s.childSegment === (child.layerSegment ?? 0));
}
function targetInto(s, child, lead, bodies, time, age, poseAt, out, pose) {
  if (s.failure || s.arrivedAt === undefined && time > s.deadline + 1e-8 || !continuous(s, child, lead)) return null;
  out.rate = s.rate;
  if (!frameInto(out, s.frame, lead, bodies, time, age, poseAt, pose)) {
    if (time > s.validAt + graceSeconds) return null;
    out.heading = s.heading; out.rate = 0;
  }
  return Formation.rotatingTargetInto(out, lead, age, out.heading, out.rate, s.forward, s.lateral);
}
function sample(s, child, lead, bodies, time, poseAt, out, pose, reviewing) {
  if (s.failure === "frame-unavailable" && reviewing) {
    delete s.failure;
    s.leadSegment = s.childSegment = null;
    s.sampledAt = time; s.rate = 0;
    s.validAt = time - graceSeconds - 1;
  }
  if (s.failure) return;
  const continuousFrame = continuous(s, child, lead);
  const valid = continuousFrame && frameInto(out, s.frame, lead, bodies, time, 0, poseAt, pose);
  if (valid) {
    if (s.frame.kind === "leadVelocity") {
      if (s.validAt !== s.sampledAt) {
        s.rate = 0; s.rateHeading = out.heading; s.rateAt = time;
      } else if (time - s.rateAt >= frameCadence - 1e-8) {
        s.rate = wrap(out.heading - s.rateHeading) / (time - s.rateAt);
        s.rateHeading = out.heading; s.rateAt = time;
      }
    } else s.rate = out.rate;
    s.heading = out.heading; s.validAt = time;
    s.leadSegment = lead.layerSegment ?? 0; s.childSegment = child.layerSegment ?? 0;
    const heading = Math.round(wrap(s.heading + Math.atan2(s.lateral, s.forward)) * 1e6) / 1e6;
    if (heading !== child.patternSlot.outwardHeading) {
      child.patternSlot.outwardHeading = heading;
      child.patternSlot.revision++;
    }
  } else if (!continuousFrame || time > s.validAt + graceSeconds) {
    s.failure = "frame-unavailable"; s.status = "waiting-for-navigation"; return;
  }
  s.sampledAt = time;
  Formation.rotatingTargetInto(out, lead, 0, s.heading, valid ? s.rate : 0, s.forward, s.lateral);
  s.positionError = Math.hypot(child.x - out.x, child.y - out.y);
  s.velocityError = Math.hypot(child.vx - out.vx, child.vy - out.vy);
  const reached = valid && s.positionError <= child.flight.positionTolerance && s.velocityError <= child.flight.velocityTolerance;
  if (reached && time <= s.deadline + 1e-8) s.arrivedAt ??= time;
  if (s.arrivedAt === undefined && time >= s.deadline - 1e-8) s.failure = "timed-out";
  s.status = s.failure ? "failed" : reached ? "station-keeping" : valid ? "approaching" : "waiting-for-navigation";
}

function holds(flight) {
  return flight && (flight.mode === "orbit" || flight.mode === "station" || flight.mode === "capture" ||
    flight.mode === "rendezvous" && flight.bodyId);
}
function waiting(ship) {
  const gate = ship.patternDeparture;
  return gate && gate.status !== "released" ? gate.hold : null;
}
function gateAtDetach(lead, instance, time) {
  if (instance.recall?.beforeLeadFlight !== "recall") return;
  const { flight, flightProgress: progress } = lead;
  const index = progress?.index ?? 0;
  const current = flight.mode === "sequence" ? flight.legs[index] : flight;
  const moving = current.mode !== "coast" || current.until;
  const held = holds(current);
  const begun = (progress?.startedAt ?? flight.startedAt ?? time) < time;
  const next = held || begun || !moving ? index + 1 : index;
  if (progress?.status === "complete" || progress?.status === "failed" ||
      (flight.mode === "sequence" ? next >= flight.legs.length : next !== 0)) return;
  arm(lead, instance, time, null, next);
}
function arm(lead, instance, time, route = null, index = 0) {
  const { flight, flightProgress: progress, patternDeparture: old } = lead;
  const current = flight.mode === "sequence" ? flight.legs[progress?.index ?? 0] : flight;
  const hold = (old?.instanceId === instance.id && waiting(lead)) || (holds(current) && progress?.status !== "failed" ?
    { ...current, startedAt: progress?.startedAt ?? flight.startedAt ?? time } : coast);
  const goalSet = instance.slots.map(({ member, shipId, parentId }) => ({
    member, shipId, parentId: parentId ?? lead.id, merged: false,
  }));
  const gate = { instanceId: instance.id, generation: (instance.recallGeneration ?? 0) + 1, goalSet,
    revision: lead.flightRevision ?? 0, index, hold, status: "awaiting-recall" };
  instance.recallGeneration = gate.generation;
  if (route) gate.route = route;
  else if (old?.instanceId === instance.id && old.route) gate.route = old.route;
  lead.patternDeparture = gate;
  return gate;
}
function merged(w, source, receiver) {
  const instance = source.patternSlot && w.patterns?.instances.find(row => row.id === source.patternSlot.instanceId);
  const lead = instance && (instance.leadId === receiver.id ? receiver : w.ships.find(s => s.id === instance.leadId));
  const gate = lead?.patternDeparture;
  if (!gate || gate.instanceId !== instance.id || gate.generation !== instance.recallGeneration ||
      !["awaiting-recall", "recalling"].includes(gate.status)) return;
  const member = gate.goalSet.find(row => row.shipId === source.id && row.parentId === receiver.id);
  if (member && w.time <= (gate.deadline ?? Infinity) + 1e-8) member.merged = true;
}
function remaining(gate) {
  return gate.goalSet.filter(row => !row.merged).map(({ member, shipId }) => ({ member, shipId }));
}
function goal(gate) {
  return { kind: "membersMerged", instance: gate.instanceId, generation: gate.generation,
    status: gate.status, deadline: gate.deadline ?? null, remaining: remaining(gate), total: gate.goalSet.length,
    hold: gate.hold.mode, nextLeg: gate.noRoute ? null : gate.index,
    ...(gate.independent ? { independent: true } : {}),
    ...(gate.releasedAt !== undefined ? { releasedAt: gate.releasedAt } : {}),
    ...(gate.failure ? { failure: gate.failure } : {}) };
}
module.exports = { coast, station, installedStation, targetInto, sample, waiting, gateAtDetach, arm, merged, remaining, goal };
