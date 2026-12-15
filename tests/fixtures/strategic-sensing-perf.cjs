"use strict";
const { loadIsolatedSystem } = require("../helpers/load-system.cjs");
const Combat = require("../../combat-model.js");

function sensingFleet(System) {
  const world = System.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = System.initialPlan(side, world.entryBearings[side], world.arrival);
    plan.speed = 0;
    plan.ships = Array.from({ length: side === "a" ? 4 : 3 }, (_, i) => ({
      ...plan.ships[0], id: `${side}-${i + 1}`, offset: i * 1000,
      modules: side === "a" ? { drive: 8, deceiver: 1, laser: 1, shield: 1, capture: 1, warhead: 1 } :
        { sensor: 2, drive: 1 },
    }));
    System.deploy(world, side, plan);
  }
  for (const ship of world.ships) {
    const i = Number(ship.id.slice(2));
    Object.assign(ship, { layer: 2, x: (ship.side === "a" ? 3000 : 0) + i * 30, y: i * 220, vx: 0, vy: 0 });
    if (ship.side === "a") ship.flight = { mode: "burn", heading: 0, power: 1, duration: 1000, startedAt: 0 };
    else {
      const sensors = ship.inventory.filter(m => m.type === "sensor");
      ship.systems.sensor.groups = sensors.map((m, j) => ({ id: `aperture-${j}`, moduleIds: [m.id],
        mode: "fixed", heading: j * .01, width: Math.PI * 2, active: false }));
    }
  }
  world.history = {}; world.moduleHistory = {};
  for (const time of [0, 5, 10, 15, 20]) { world.time = time; System.remember(world); }
  return world;
}

function sensingEngine({ uncached = false, calls = [] } = {}) {
  return loadIsolatedSystem({
    stubs: { "./combat-model.js": { ...Combat, retardedSample(history, receiver, time, speed, indexed) {
      calls.push({ history, receiver, time });
      return Combat.retardedSample(history, receiver, time, speed, indexed);
    } } },
    patch: uncached ? { "system-sensing.js": source => source
      .replace("if (hull) {\n    let pose", "if (false && hull) {\n    let pose") } : {},
  });
}

module.exports = { sensingFleet, sensingEngine };
