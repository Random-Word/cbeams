"use strict";
const Flight = require("./pattern-flight.js");
const FORMAT = "cbeams.pattern.instances/2", LEGACY = "cbeams.pattern.instances/1";
const LOWERING = "cbeams.pattern.lowered/1";
const Links = require("./pattern-links.js");

function restore(w) {
  if (w.patterns && (![FORMAT, LEGACY].includes(w.patterns.format) ||
      w.patterns.definitions.some(row => row.definition.format !== LOWERING) ||
      w.patterns.instances.some(row => row.links && row.links.format !== Links.FORMAT)))
    throw Object.assign(new Error("Unsupported active tactical pattern save format."), { code: "SAVE_PATTERN_SCHEMA", status: 409 });
}
function install(w, side, { defId, definition, leadId, formation, omissions, slots, frame, recall, grants, coordinators }, { formed = false } = {}) {
  const table = w.patterns ||= { format: FORMAT, nextDefinition: 1, nextInstance: 1, definitions: [], instances: [] };
  table.format = FORMAT;
  if (definition) {
    defId = table.nextDefinition++;
    table.definitions.push({ id: defId, side, definition });
  }
  const id = table.nextInstance++;
  const instance = { id, defId, side, leadId, formation, omissions, slots, recall };
  table.instances.push(instance);
  for (const { shipId, member, path, forwardKm, lateralKm, outwardHeading, frame: slotFrame } of slots) {
    const ship = w.ships.find(s => s.id === shipId);
    ship.patternSlot = { instanceId: id, revision: 1, slot: { member, path, forwardKm, lateralKm },
      outwardHeading: Math.round(outwardHeading * 1e6) / 1e6 };
    const boundFrame = slotFrame?.timeout ? slotFrame : frame;
    if (boundFrame) {
      const station = ship.patternSlot.station = Flight.station(boundFrame, { forwardKm, lateralKm, flightRevision: ship.flightRevision },
        ship.flight, w.time, outwardHeading - Math.atan2(lateralKm, forwardKm));
      if (formed) Object.assign(station, { positionError: 0, arrivedAt: w.time, status: "station-keeping" });
    }
  }
  Links.install(instance, grants, coordinators, slots,
    (definition ?? table.definitions.find(def => def.id === defId).definition).roles, w.ships);
  Flight.gateAtDetach(w.ships.find(s => s.id === leadId), instance, w.time);
}
function removeSlot(w, source) {
  const mark = source.patternSlot;
  if (!mark || !w.patterns) return;
  delete source.patternSlot;
  const table = w.patterns, row = table.instances.find(row => row.id === mark.instanceId);
  if (!row) return;
  for (const grant of row.links?.grants || [])
    if (grant.issuerHull === source.id || grant.recipient === source.id) grant.ended = true;
  row.slots = row.slots.filter(slot => slot.shipId !== source.id);
  if (!row.slots.length) table.instances.splice(table.instances.indexOf(row), 1);
}
function ownView(w, side) {
  return w.patterns?.instances.filter(row => row.side === side).map(row => {
    const { title } = w.patterns.definitions.find(def => def.id === row.defId).definition;
    const gate = w.ships.find(s => s.id === row.leadId)?.patternDeparture;
    return { id: row.id, leadId: row.leadId, title, formation: row.formation, omissions: row.omissions.slice(),
      ...(row.recall?.timeoutSeconds ? { recallTimeoutSeconds: row.recall.timeoutSeconds } : {}),
      ...(gate?.instanceId === row.id ? { departureGate: Flight.goal(gate) } : {}),
      ...(row.links ? { grants: row.links.grants.map(g => ({ issuerHull: g.issuerHull, recipientPath: g.recipientPath.slice(),
        allowedTemplateIds: g.allowedTemplateIds.slice(), fieldMask: g.fieldMask.slice(), grantGeneration: g.grantGeneration,
        status: g.ended ? "ended" : "active", ...(g.recall ? { recall: { ...g.recall } } : {}) })) } : {}),
      slots: row.slots.map(slot => {
        const ship = w.ships.find(s => s.id === slot.shipId), flight = ship.flight;
        const parentId = slot.parentId ?? row.leadId, parent = w.ships.find(s => s.id === parentId);
        let status = "transit";
        const reasons = [];
        if (!ship.alive) { status = "detachedIndependent"; reasons.push("hull-ended"); }
        else if (ship.docking) status = "recalling";
        else if (flight.mode !== "station" || flight.shipId !== parentId) {
          status = "detachedIndependent"; reasons.push("order-overridden");
        } else if (ship.patternSlot?.station) {
          const station = Flight.installedStation(ship, flight);
          if (!station) { status = "detachedIndependent"; reasons.push("order-overridden"); }
          else if (station.failure === "released") { status = "detachedIndependent"; reasons.push("released"); }
          else if (station.failure) reasons.push(station.failure);
          else if (station.status === "station-keeping") status = "onStation";
        } else if (!parent?.alive || (parent.layer ?? 0) !== (ship.layer ?? 0)) reasons.push("frame-unavailable");
        else if (Math.hypot(ship.x - parent.x - flight.offset.x, ship.y - parent.y - flight.offset.y) <= flight.positionTolerance &&
            Math.hypot(ship.vx - parent.vx, ship.vy - parent.vy) <= flight.velocityTolerance) status = "onStation";
        if (slot.moduleIds.some(id => !ship.inventory.some(m => m.id === id && m.hp > 0))) reasons.push("hardware-lost");
        const link = ship.patternSlot?.link?.status;
        if (link === "link-stale" || link === "cue-unavailable") reasons.push(link);
        const station = ship.patternSlot?.station, directive = ship.patternSlot?.directive;
        return { member: slot.member, shipId: slot.shipId, status, reasons,
          ...(slot.path ? { path: slot.path.slice(), parentId } : {}), ...(link ? { link } : {}),
          ...(directive ? { cue: { observedAt: directive.observedAt, deliveredAt: directive.deliveredAt, expiresAt: directive.expiresAt,
            activeRows: Object.keys(directive.conditions).filter(key => directive.conditions[key]) } } : {}),
          ...(station ? { station: { frame: station.frame.kind, deadline: station.deadline, arrivedAt: station.arrivedAt ?? null,
            positionErrorKm: station.positionError, velocityErrorKmS: station.velocityError } } : {}) };
      }) };
  });
}
module.exports = { FORMAT, install, removeSlot, ownView, restore };
