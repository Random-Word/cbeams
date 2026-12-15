"use strict";
const Fleet = require("../../fleet-intelligence.js");
// Synthetic turn-12-sized fleet: seven own hulls, standing strikes and a new formation.
module.exports = function fixture(S, { contacts = 32, aliases = 48, horizon = 600 } = {}) {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    const template = plan.ships[0];
    plan.speed = 0;
    plan.ships = Array.from({ length: 7 }, (_, i) => ({
      ...S.clone(template), id: `${side}-${i + 1}`, offset: i * 1000, modules: { drive: 2, warhead: 1, capture: 1 },
    }));
    S.deploy(w, side, plan);
  }
  w.time = 424.15423505264494; w.turn = 12; w.mode = "tactical";
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 2, x: -i * 1700, y: i * 300, vx: 0, vy: 0 });
    if (ship.side === "a" && i >= 3)
      ship.flight = { mode: "strike", contactId: `contact-${ship.id}-0`, horizon: 1800, startedAt: w.time };
  }
  Fleet.settleBubbles(w);
  for (const ship of w.ships) {
    const picture = Fleet.ensure(ship);
    for (let k = 0; k < contacts; k++) {
      const id = `contact-${ship.id}-${k}`;
      Fleet.setContact(picture, id, { id, ownerId: ship.id, kind: "track", layer: 2, x: 100000 + k * 100,
        y: 2000, vx: 10, vy: 1, epoch: w.time, measurementEpoch: w.time, deliveredAt: w.time,
        observations: 4, positionSigma: .1, velocitySigma: .02 });
    }
    for (let k = 0; k < aliases; k++) Fleet.setAlias(picture, `retired-${ship.id}-${k}`,
      k + 1 < aliases ? `retired-${ship.id}-${k + 1}` : `contact-${ship.id}-0`);
  }
  const command = { duration: 60, continue: ["a-4", "a-5", "a-6", "a-7"], groups: [{
    shipIds: ["a-1", "a-2", "a-3"], flight: { mode: "formation", id: "approach", pattern: "wedge",
      spacing: 300, approachBearing: .4, objective: { point: { x: 12000, y: 2000, vx: 4, vy: 1, layer: 2 } },
      arrivalAfter: horizon - 50, timeout: horizon },
  }] };
  return { w, command, horizon };
};
