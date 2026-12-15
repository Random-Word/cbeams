"use strict";
// Recorded incident poses and transfer programs belong to the old prescribed frame.
module.exports = function historicalGravity(w) {
  delete w.rules.gravityPolicy;
  delete w.rules.bodyOrbitPolicy;
  w.bodies.find(b => b.id === "star").mu = 20000000000;
  for (const body of w.bodies.filter(b => b.parentId)) {
    const parent = w.bodies.find(b => b.id === body.parentId);
    body.period = 2 * Math.PI * Math.sqrt((2 * body.orbitRadius) ** 3 / parent.mu);
  }
  return w;
};
