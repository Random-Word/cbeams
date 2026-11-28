"use strict";
const { gatewayRoutes } = require("./play-commands.js");
const { VERSION } = require("./tutorial-scenario.js");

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
      if (ship.flight?.mode !== "translate" || ship.flight.toLayer >= ship.layer || ship.translationFailure) {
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

async function submit(view, act) {
  if (view.side !== "b") throw new Error("The Drill Director requires its own delivered view.");
  if (view.phase === "deployment") return act(deployment(view));
  const action = orders(view);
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
