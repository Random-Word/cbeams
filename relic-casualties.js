"use strict";
const { MISSILE_DEFENSE_ID } = require("./tutorial-scenario.js");
const missileDefenceLimit = 600;
const casualtyPoints = (type, costs) => type === "warhead" ? 0 : costs[type] || 0;

function sites(world) {
  return world.publicStartingSites ? world.publicStartingSites.map(site => ({ ...site })) : [];
}
function updateCasualties(world, costs, ships = world.ships, at = world.time) {
  const ledger = world.casualtyLedger ||= { version: 1, modules: {} };
  for (const ship of ships) for (const module of ship.inventory) {
    if (!Object.hasOwn(ledger.modules, module.id))
      ledger.modules[module.id] = { side: ship.side, type: module.type, points: casualtyPoints(module.type, costs) };
    const entry = ledger.modules[module.id];
    if (entry.side !== ship.side || entry.type !== module.type)
      throw new Error("Casualty ledger module identity/ownership changed.");
    if (module.hp <= 0 && entry.destroyedAt === undefined) {
      entry.destroyedAt = at; entry.shipIdAtLoss = ship.id;
      entry.cause = ship.impactBodyId ? "surface-impact" : "other";
      if (ship.impactBodyId) entry.bodyId = ship.impactBodyId;
    }
  }
  for (const ship of ships) if (!ship.alive && ship.inventory.length && ship.inventory.every(m => m.hp <= 0)) {
    const hulls = ledger.hulls ||= {};
    hulls[ship.id] ||= { side: ship.side, destroyedAt: at,
      cause: ship.impactBodyId ? "surface-impact" : "other", ...(ship.impactBodyId ? { bodyId: ship.impactBodyId } : {}) };
  }
}
// Retain only the victim's observable cause, never the attacker identity.
function noteLoss(world, type, details) {
  const ledger = world.casualtyLedger;
  if (!ledger || !["combat-kill", "combat-module-destroyed", "surface-impact", "drive-burnout"].includes(type)) return;
  const cause = type === "surface-impact" || details.cause === "surface" ? "surface-impact" :
    type === "combat-module-destroyed" || details.cause === "laser" ? "laser" :
      details.cause === "blast" ? "warhead" : "other";
  const at = details.at ?? details.time ?? world.time;
  for (const [id, entry] of Object.entries(ledger.modules)) {
    if (entry.destroyedAt === undefined || entry.shipIdAtLoss !== details.shipId ||
        entry.causeRecordedAt !== undefined ||
        (details.moduleId ? id !== details.moduleId : entry.destroyedAt < at - 1e-8 || entry.destroyedAt > at + 1)) continue;
    entry.cause = cause; entry.causeRecordedAt = at;
    if (details.surfaceBodyId) entry.bodyId = details.surfaceBodyId;
    if (type === "surface-impact") entry.bodyId = details.bodyId;
  }
  const hull = ledger.hulls?.[details.shipId];
  if (hull && ["combat-kill", "surface-impact"].includes(type) && hull.destroyedAt >= at - 1e-8 && hull.destroyedAt <= at + 1) {
    hull.cause = cause;
    if (details.surfaceBodyId) hull.bodyId = details.surfaceBodyId;
    if (type === "surface-impact") hull.bodyId = details.bodyId;
  }
}
function losses(world, side) {
  const destroyed = Object.values(world.casualtyLedger?.modules || {}).filter(module =>
    module.side === side && module.destroyedAt !== undefined && (module.points > 0 || module.type === "warhead"));
  return { purchasePoints: destroyed.reduce((sum, module) => sum + module.points, 0), modules: destroyed.length };
}
function materialScore(world) {
  return { a: losses(world, "b").purchasePoints, b: losses(world, "a").purchasePoints };
}
function lossSummary(world, side) {
  const groups = new Map(), group = entry => {
    const cause = entry.cause || "other", key = `${cause}:${entry.bodyId || ""}`;
    if (!groups.has(key)) groups.set(key, { cause, hulls: 0, modules: 0, purchasePoints: 0,
      ...(entry.bodyId ? { bodyId: entry.bodyId, bodyName: world.bodies.find(b => b.id === entry.bodyId)?.name || entry.bodyId } : {}) });
    return groups.get(key);
  };
  for (const entry of Object.values(world.casualtyLedger?.modules || {}))
    if (entry.side === side && entry.destroyedAt !== undefined) {
      const row = group(entry); row.modules++; row.purchasePoints += entry.points;
    }
  for (const entry of Object.values(world.casualtyLedger?.hulls || {}))
    if (entry.side === side) group(entry).hulls++;
  return { ...losses(world, side), hulls: [...groups.values()].reduce((n, row) => n + row.hulls, 0), causes: [...groups.values()] };
}
function timeLimit(world) {
  return Number.isFinite(world.rules?.timeLimit) ? world.rules.timeLimit :
    world.tutorialDrill === MISSILE_DEFENSE_ID ? missileDefenceLimit : null;
}
module.exports = { sites, updateCasualties, losses, materialScore, lossSummary, noteLoss, timeLimit };
