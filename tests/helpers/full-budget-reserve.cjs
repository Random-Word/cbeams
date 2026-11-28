"use strict";
const assert = require("node:assert/strict");
const { defaultOrders } = require("../../game-model.js");

function withBudgetReserve(plan, observation) {
  const result = structuredClone(plan), subject = JSON.stringify(result.ships);
  const spent = result.ships.reduce((sum, ship) => sum + Object.entries(ship.modules)
    .reduce((cost, [type, count]) => cost + observation.costs[type] * count, 0), 0);
  const remaining = observation.rules.budget - spent;
  assert.ok(Number.isSafeInteger(remaining) && remaining >= 0);
  if (!remaining) return result;
  const count = remaining / observation.costs.drive;
  assert.ok(Number.isSafeInteger(count) && count > 0);
  const systems = defaultOrders({ heading: plan.heading });
  systems.sensor.mode = "off"; systems.laser.enabled = false; systems.shield.enabled = false;
  systems.deceiver.effect = "none";
  const offset = [100000, -100000].sort((a, b) =>
    Math.min(...result.ships.map(ship => Math.abs(b - ship.offset))) -
    Math.min(...result.ships.map(ship => Math.abs(a - ship.offset))))[0];
  assert.ok(result.ships.every(ship => Math.abs(ship.offset - offset) >= 10000));
  result.ships.push({ id: `${observation.side}-budget-reserve`, name: "Uncommanded budget reserve",
    offset, modules: { drive: count }, systems,
    ...(plan.arrivalGroups ? { arrivalGroup: plan.arrivalGroups[0].id } : {}) });
  assert.equal(JSON.stringify(result.ships.slice(0, -1)), subject, "Reserve allocation never changes the physical test subjects.");
  return result;
}
module.exports = { withBudgetReserve };
