"use strict";
const C = require("../../combat-model.js"), G = require("../../game-model.js");
const P = require("../../module-physics.js"), costs = require("../../system-model.js").COSTS;

function config({ receivers = 4, targets = 4, radialSeparation = 0 } = {}) {
  const modules = { drive: 3, sensor: 1, laser: 1 };
  const price = Object.entries(modules).reduce((n, [type, count]) => n + costs[type] * count, 0);
  const fleet = (id, count) => ({ id, name: id, budgetPoints: count * price, reportLink: "em",
    units: Array.from({ length: count }, (_, i) => ({ id: `${id}-${i + 1}`, modules,
      doctrine: "coast", objective: i === 0, offset: { x: 0, y: i * 10 }, approachAngle: 0 })) });
  const c = C.createFairScenario(fleet("a", receivers), fleet("b", targets),
    { seed: 73129, duration: 60, attackBudgetPoints: targets * price });
  Object.assign(c, { duration: 240, mu: 0, centralRadius: 0, dt: .05, sampleInterval: 5,
    c: 299792.458, maxSpeed: 600, bearingAssociation: "scan-rate-v1", signalScale: 1e9,
    delayNoise: C.DEFAULTS.delayNoise * C.DEFAULTS.c / 299792.458, moduleGroups: true });
  const indexes = { friendly: 0, enemy: 0 };
  for (const b of c.bodies) {
    const attacker = b.team === "enemy", index = indexes[b.team]++;
    Object.assign(b, { x: 4000000 + (attacker ? 36000 + index * radialSeparation : 0),
      y: radialSeparation ? 0 : index * 50, vx: attacker ? -60 : 0, vy: 0,
      controller: { type: "coast", cadence: .05, parameters: {} }, orders: G.defaultOrders() });
    b.orders.laser.enabled = false;
    b.orders.sensor.mode = "fixed"; b.orders.sensor.heading = attacker ? Math.PI : 0;
    b.orders.sensor.width = Math.PI * 2;
    for (const m of b.modules) m.id = `${b.id}:${m.id}`;
    P.allocate(b.modules);
    Object.assign(b, { hullMass: P.structureMass(b.modules), radius: P.radius(b.modules), signature: P.signature(b.modules) });
  }
  for (const team of ["friendly", "enemy"]) c.friendlyKnowledgeByTeam[team] = c.bodies.filter(b => b.team === team)
    .map(b => ({ id: b.id, x: b.x, y: b.y, vx: b.vx, vy: b.vy, radius: b.radius, epoch: 0 }));
  return c;
}
module.exports = { config };
