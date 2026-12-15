"use strict";
const recoverableFlightIssues = new Set([
  "GUIDANCE_NOT_CONVERGED", "GUIDANCE_INPUT_UNAVAILABLE", "PREDICTED_GOAL_TIMEOUT", "PREDICTED_SURFACE_IMPACT",
]);
function decide(observation, validate) {
  if (observation.phase === "deployment") return { phase: "deployment", plan: observation.plan };
  const o = observation, groups = [], carrier = o.own.find(s => s.carryingRelic && s.alive), fix = o.relic.fix;
  const sites = (o.publicRelicSites?.length ? o.publicRelicSites : o.relic.anchored?.fixes || []).filter(f =>
    (!o.relic.securedSites?.[f.bodyId] || o.relic.securedSites[f.bodyId].supersededAt) &&
    (!o.relic.localSites?.[f.bodyId] || o.relic.localSites[f.bodyId].supersededAt) &&
    (o.publicRelicSites?.some(site => site.bodyId === f.bodyId) ||
      o.relic.anchored?.bodyEvidence?.[f.bodyId]?.status !== "inconsistent"));
  const assigned = new Map(), surveyAssignments = new Set();
  for (const ship of o.own.filter(s => s.alive && s.editable)) {
    let flight;
    if ((ship.layer ?? 0) !== 0) {
      const gate = o.gateways.filter(g => g.layer === ship.layer && g.toLayer < ship.layer).sort((a, b) =>
        Math.hypot(a.x - ship.x, a.y - ship.y) - Math.hypot(b.x - ship.x, b.y - ship.y))[0];
      groups.push({ shipIds: [ship.id], flight: ship.modules.drive && gate ?
        { mode: "translate", nodeId: gate.id, toLayer: gate.toLayer } : { mode: "coast" } });
      continue;
    }
    if (ship.carryingRelic) flight = { mode: "escape", heading: Math.atan2(ship.y, ship.x) };
    else if (!["sensor", "capture", "laser", "deceiver", "warhead"].some(type => ship.modules[type]))
      flight = { mode: "coast" };
    else if (ship.modules.capture && sites.length) {
      const body = sites.map(f => o.bodies.find(b => b.id === f.bodyId)).sort((a, b) =>
        (assigned.get(a.id) || 0) - (assigned.get(b.id) || 0) ||
        Math.hypot(a.x - ship.x, a.y - ship.y) - Math.hypot(b.x - ship.x, b.y - ship.y))[0];
      assigned.set(body.id, (assigned.get(body.id) || 0) + 1);
      flight = { mode: "capture", bodyId: body.id };
    } else if (ship.modules.capture && o.relic.mobile?.tracks?.some(t => t.fix && !t.fix.stale)) {
      const t = o.relic.mobile.tracks.filter(t => t.fix && !t.fix.stale).sort((a, b) =>
        Math.hypot(a.fix.x - ship.x, a.fix.y - ship.y) - Math.hypot(b.fix.x - ship.x, b.fix.y - ship.y))[0];
      flight = { mode: "capture", cargoId: t.id };
    } else if (carrier && !ship.modules.capture) flight = { mode: "waypoint", point: { x: carrier.x, y: carrier.y, vx: carrier.vx, vy: carrier.vy } };
    else if (fix?.kind === "body") flight = { mode: ship.modules.capture ? "capture" : "rendezvous", bodyId: fix.bodyId };
    else if (fix?.kind === "mobile") flight = ship.modules.capture ? { mode: "capture" } :
      { mode: "waypoint", point: { x: fix.x, y: fix.y, vx: fix.vx, vy: fix.vy } };
    else {
      const candidate = o.relic.candidates?.find(c => !["inconsistent", "no-relic-found"].includes(c.status) &&
        !o.relic.securedSites?.[c.bodyId] && !surveyAssignments.has(c.bodyId));
      const destinations = o.bodies.filter(b => b.kind === "moon" && !o.relic.securedSites?.[b.id] &&
        !o.relic.localSites?.[b.id] && !surveyAssignments.has(b.id));
      const destination = candidate?.bodyId || destinations.sort((a, b) =>
        Math.hypot(a.x - ship.x, a.y - ship.y) - Math.hypot(b.x - ship.x, b.y - ship.y))[0]?.id;
      flight = destination ? { mode: "rendezvous", bodyId: destination } : { mode: "coast" };
      if (destination) surveyAssignments.add(destination);
    }
    const target = o.contacts.find(c => (c.layer ?? 0) === (ship.layer ?? 0) && c.ownerId === ship.id && c.kind === "track" && !c.stale);
    if (target && ship.modules.warhead) flight = { mode: "intercept", contactId: target.id };
    if (!ship.acceleration && flight.mode !== "capture") flight = { mode: "coast" };
    if (ship.flight?.mode === flight.mode && ship.flight?.bodyId === flight.bodyId && ship.flight?.cargoId === flight.cargoId &&
      ["capture", "rendezvous", "coast"].includes(flight.mode) &&
      !(flight.mode === "capture" && ship.captureTarget?.status === "invalidated")) continue;
    groups.push({ shipIds: [ship.id], flight });
  }
  const command = { duration: o.commandLimits?.defaultDuration ?? 900, groups,
    continue: o.own.filter(s => s.alive && s.inventory.some(m => m.hp > 0) && !groups.some(g => g.shipIds.includes(s.id))).map(s => s.id) };
  if (validate) for (;;) {
    try { validate(command); break; }
    catch (error) {
      if (error.code !== "INVALID_COMMAND" || !error.issues?.length ||
        error.issues.some(issue => !recoverableFlightIssues.has(issue.code) ||
          !command.groups.some(group => group.flight.mode !== "coast" && group.shipIds.includes(issue.shipId)))) throw error;
      const unsafe = new Set(error.issues.map(issue => issue.shipId));
      command.groups = command.groups.map(group => group.shipIds.some(id => unsafe.has(id)) ?
        { ...group, flight: { mode: "coast" } } : group);
    }
  }
  return { phase: "orders", turn: o.turn, command };
}
module.exports = { decide };
