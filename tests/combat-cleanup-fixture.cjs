"use strict";
const C = require("../combat-model.js"), G = require("../game-model.js");
function fixture() {
  const fleet = id => ({ id, name: id, budgetPoints: 11, reportLink: "em",
    units: [{ id: `${id}-0`, modules: { drive: 1, sensor: 1, laser: 1 }, doctrine: "coast",
      offset: { x: 0, y: 0 }, approachAngle: 0, objective: true }] });
  const c = C.createFairScenario(fleet("a"), fleet("b"), { duration: 60, attackBudgetPoints: 11 });
  Object.assign(c, { mu: 0, centralRadius: 0, dt: .05, sampleInterval: .5, c: 1000,
    maxSpeed: 600, signalScale: 2000000, hitThreshold: 0, laserPower: .01, delayNoise: 0,
    weaponsFreeAt: 0 });
  c.bodies.forEach((b, i) => {
    Object.assign(b, { x: 4000000 + i * 300, y: 0, vx: 0, vy: 0,
      controller: { type: "coast", cadence: .05, parameters: {} }, orders: G.defaultOrders() });
    Object.assign(b.orders.sensor, { mode: "fixed", width: Math.PI * 2 });
    b.orders.shield.enabled = false;
    b.orders.laser.enabled = true;
  });
  for (const team of ["friendly", "enemy"]) c.friendlyKnowledgeByTeam[team] = c.bodies.filter(b => b.team === team)
    .map(b => ({ id: b.id, x: b.x, y: b.y, vx: b.vx, vy: b.vy, radius: b.radius, epoch: 0 }));
  return c;
}
module.exports = { fixture };
