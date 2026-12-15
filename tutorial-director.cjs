"use strict";
const { gatewayRoutes } = require("./play-commands.js");
const { compile } = require("./captain-orders.js");
const { PRESET_ID, FOLD_SPACE_ID, AI_CAPTAINS_ID, MISSILE_DEFENSE_ID, MISSILE_ATTACK_ID, VERSION, getSimulation, combatThreatDrill } = require("./tutorial-scenario.js");
const { operational } = require("./end-conditions.js");

const roster = [
  ["Lantern", { drive: 22, sensor: 4 }],
  ["Warden", { drive: 23, sensor: 2, laser: 2, shield: 8 }],
  ["Mirage", { drive: 26, sensor: 2, deceiver: 8 }],
];

function deployment(view) {
  const { layer, bearing, heading, speed, ships } = view.plan, defaults = ships[0].systems;
  return { phase: "deployment", plan: { layer, bearing, heading, speed,
    ships: roster.map(([name, modules], i) => ({
      id: `b-drill-${i + 1}`, name, modules: { ...modules }, offset: (i - 1) * 4000,
      systems: { ...defaults, sensor: { ...defaults.sensor, active: i === 0 },
        laser: { ...defaults.laser, enabled: false }, deceiver: { ...defaults.deceiver, effect: "none" } },
    })) } };
}

function orders(view) {
  const site = view.bodies.find(body => body.id === view.publicRelicSites[0]?.bodyId);
  const duration = view.commandLimits.defaultDuration;
  const phase = Math.floor(view.time / 600);
  const groups = [], continued = [];
  for (const ship of view.own.filter(s => s.alive && s.inventory.some(m => m.hp > 0))) {
    const index = roster.findIndex(([name]) => name === ship.name);
    if (!site || !ship.modules.drive || index < 0) { continued.push(ship.id); continue; }
    let flight;
    if (ship.layer > 0) {
      if (ship.flight?.mode !== "translate" || ship.flight.toLayer === ship.layer || ship.translationFailure) {
        const gateway = gatewayRoutes(view.gateways, ship, ship.layer, site)[0]?.steps[0];
        if (gateway) flight = { mode: "translate", nodeId: gateway.nodeId, toLayer: gateway.toLayer };
      }
    } else {
      const altitude = [420, 800, 1150][index];
      const arrivalAngle = [-1.6, -1.05, -2.05][index] + [0, .14, .28, .14][phase % 4];
      if (ship.flight?.mode !== "orbit" || ship.flight.arrivalAngle !== arrivalAngle)
        flight = { mode: "orbit", bodyId: site.id, hold: "station", altitude, arrivalAngle };
    }
    const lit = phase % 4 < 2;
    const target = view.contacts.find(contact => contact.ownerId === ship.id && contact.kind === "track" && !contact.stale &&
      contact.layer === ship.layer && Number.isFinite(contact.x) && Number.isFinite(contact.y) &&
      Math.hypot(contact.x - ship.x, contact.y - ship.y) < 600);
    const systems = {};
    if (ship.modules.sensor) systems.sensor = { ...ship.systems.sensor, active: index === 0 && lit };
    if (ship.modules.laser) systems.laser = { ...ship.systems.laser, enabled: lit && !!target,
      mode: target ? "track" : "auto", targetId: target?.id ?? null };
    if (ship.modules.deceiver) systems.deceiver = { ...ship.systems.deceiver,
      effect: lit ? "jam" : "none", mode: "fixed", heading: Math.atan2(site.y - ship.y, site.x - ship.x) };
    groups.push({ shipIds: [ship.id], ...(flight ? { flight } : {}), systems });
  }
  return { phase: "orders", turn: view.turn, command: { duration, groups, continue: continued } };
}

function engageDrillContact(view, ship) {
  if (!ship.inventory.some(m => m.type === "laser" && operational(m)) ||
      !ship.inventory.some(m => m.type === "drive" && operational(m))) return;
  const ownerId = ship.contactPictureOwnerId ?? ship.id;
  let track, bearing, range = Infinity;
  for (const contact of view.contacts) {
    if (contact.stale || contact.mergedInto || contact.supersededBy || contact.layer !== ship.layer ||
        contact.ownerId !== ownerId && contact.ownerId !== ship.id) continue;
    if (contact.kind === "track" && Number.isFinite(contact.x) && Number.isFinite(contact.y)) {
      const distance = Math.hypot(contact.x - ship.x, contact.y - ship.y);
      if (distance < range) { track = contact; range = distance; }
    } else if (contact.kind === "bearing" && Number.isFinite(contact.bearing) &&
        (!bearing || contact.evidenceAge < bearing.evidenceAge)) bearing = contact;
  }
  if (!track && !bearing) return;
  const systems = {}, dx = track && track.x - ship.x, dy = track && track.y - ship.y;
  const heading = track ? Math.atan2(dy, dx) : bearing.bearing;
  if (ship.modules.sensor) systems.sensor = { mode: "fixed", heading, active: true };
  if (ship.modules.shield) systems.shield = { mode: "fixed", heading, enabled: true };
  let flight;
  if (!track) flight = { mode: "burn", heading, power: .4, duration: 120 };
  else if (range > 120 || dx * (track.vx - ship.vx) + dy * (track.vy - ship.vy) > 0)
    flight = { mode: "intercept", contactId: track.id, range: 100 };
  return { flight, systems };
}

function drillOrders(view, presetId) {
  const groups = [], continued = [];
  const lead = presetId === MISSILE_DEFENSE_ID && view.turn === 1 && view.own.find(s => s.name === "Breaker 1");
  // The salvo shares a firing lane, but still needs a delivered range in its own bubble.
  const salvoTarget = lead && view.contacts.find(contact => contact.ownerId === lead.contactPictureOwnerId &&
    contact.kind === "track" && !contact.stale && !contact.mergedInto && contact.layer === lead.layer &&
    contact.x < lead.x && Math.abs(contact.y - lead.y) < (lead.x - contact.x) * .3);
  for (const ship of view.own.filter(s => s.alive && s.inventory.some(m => m.hp > 0))) {
    let flight, systems;
    switch (presetId) {
      case "drill-blockade-v1":
        systems = {
          ...(ship.modules.sensor && { sensor: { heading: ship.systems.sensor.heading +
            (ship.name === "Picket North" ? 1 : -1) * (view.turn % 2 ? .12 : -.12) } }),
          ...(ship.modules.laser && { laser: { enabled: true } }),
        };
        break;
      case "drill-shields-weapons-v1":
      case "drill-captains-v1":
      case AI_CAPTAINS_ID:
        if (ship.modules.laser && !ship.systems.laser.enabled) systems = { laser: { enabled: true } };
        if (view.turn >= 2) {
          const engagement = engageDrillContact(view, ship);
          if (engagement) {
            flight = engagement.flight;
            systems = { ...systems, ...engagement.systems };
          }
        }
        break;
      case MISSILE_DEFENSE_ID:
        if (ship.modules.warhead && ship.inventory.some(m => m.type === "drive" && m.hp > 0 && m.burnedOutAt === undefined) &&
            (ship.flight?.mode !== "strike" || ship.interceptPlan?.execution?.terminalReason ||
              ["failed", "complete"].includes(ship.flightProgress?.status)))
          flight = { mode: "strike", contactId: salvoTarget?.id ?? "nearest-contact", arm: "terminal", horizon: 240 };
        break;
      case MISSILE_ATTACK_ID:
        break;
      // Beacon Drone sustains its burn and search; Shade holds its original cloak.
      case "drill-sensors-v1":
      case "drill-flank-cloak-v1":
      case "drill-nav-regroup-v1":
      case FOLD_SPACE_ID:
        break;
    }
    const captain = presetId === AI_CAPTAINS_ID && view.turn === 1 ? compile({ mode: "hold" }, ship) : undefined;
    if (flight || systems || captain) groups.push({ shipIds: [ship.id], ...(flight && { flight }),
      ...(systems && { systems }), ...(captain && { captain }) });
    else continued.push(ship.id);
  }
  return { phase: "orders", turn: view.turn,
    command: { duration: view.commandLimits.defaultDuration, groups, continue: continued } };
}

async function submit(view, act, presetId = view.preset ?? PRESET_ID) {
  if (view.side !== "b") throw new Error("The Drill Director requires its own delivered view.");
  const drill = getSimulation(presetId)?.predeployed;
  if (!drill && view.phase === "deployment") return act(deployment(view));
  const action = drill ? drillOrders(view, presetId) : orders(view);
  if (drill && (view.turn < 2 || !combatThreatDrill(presetId))) return act(action);
  try { return await act(action); }
  catch (error) {
    if (error.code !== "INVALID_COMMAND" || !error.issues?.length ||
        error.issues.some(issue => !issue.shipId || !action.command.groups.some(g => g.shipIds.includes(issue.shipId)))) throw error;
    const revise = new Set(error.issues.map(issue => issue.shipId));
    const command = { ...action.command, groups: action.command.groups.filter(g => !revise.has(g.shipIds[0])),
      continue: [...action.command.continue, ...revise] };
    return act({ ...action, command });
  }
}

module.exports = { VERSION, submit };
