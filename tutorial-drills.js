"use strict";
const { timeLimit } = require("./relic-casualties.js");
const { FOLD_SPACE_ID, NAV_REGROUP_ID, NAV_REGROUP_STARTS } = require("./tutorial-scenario.js");
const west = Math.PI;
const passive = { active: false, mode: "fixed" };
const active = (heading, width) => ({ active: true, mode: "fixed", heading, width });
const held = { enabled: false };
const cone = Math.PI / 4;
const formations = {
  [NAV_REGROUP_ID]: {
    a: [
      { name: "Pathfinder", modules: { drive: 6, sensor: 2 }, ...NAV_REGROUP_STARTS.Pathfinder },
      { name: "Tender", modules: { drive: 4, sensor: 1 }, ...NAV_REGROUP_STARTS.Tender },
    ],
    b: [],
  },
  [FOLD_SPACE_ID]: {
    a: [
      { name: "Courier", layer: 2, position: { x: 69000, y: 0 }, vx: -300, modules: { drive: 6, sensor: 1 } },
      { name: "Outrider", layer: 2, position: { x: 58000, y: 6000 }, modules: { drive: 6, sensor: 1 } },
    ],
    b: [],
  },
  "drill-sensors-v1": {
    a: [
      { name: "Scout Alpha", modules: { drive: 4, sensor: 2 }, x: 0, y: 0 },
      { name: "Scout Beta", modules: { drive: 4, sensor: 2 }, x: -20, y: 0 },
    ],
    b: [{ name: "Beacon Drone", modules: { drive: 3, sensor: 1 }, x: 800, y: 0,
      systems: { sensor: active(0, .7) }, flight: { mode: "burn", heading: 0, power: .02, duration: 120 } }],
  },
  "drill-flank-cloak-v1": {
    a: [
      { name: "Vanguard", modules: { drive: 3, sensor: 1 }, x: 0, y: 0 },
      { name: "Outrider", modules: { drive: 6, sensor: 1 }, x: -400, y: 0 },
      { name: "Far Probe", modules: { drive: 3, sensor: 1 }, x: -800, y: -6800 },
    ],
    b: [{ name: "Shade", modules: { drive: 3, deceiver: 2, sensor: 1 }, x: 1800, y: 0,
      systems: { deceiver: { effect: "conceal", allocation: "cloak-vessel", heading: west, width: .4 } } }],
  },
  "drill-blockade-v1": {
    a: [
      { name: "Courier", modules: { drive: 5, deceiver: 2, sensor: 1 }, x: -2300, y: 0, vx: 12 },
      { name: "Watch North", modules: { drive: 3, sensor: 2 }, x: -1400, y: 1800,
        systems: { sensor: { heading: -.5, width: .7 } } },
      { name: "Watch South", modules: { drive: 3, sensor: 2 }, x: -1400, y: -1800,
        systems: { sensor: { heading: .5, width: .7 } } },
    ],
    b: [
      { name: "Picket North", modules: { drive: 2, sensor: 2, laser: 2 }, x: 1800, y: 600,
        systems: { sensor: active(-west + .16, 2.7), laser: held } },
      { name: "Picket South", modules: { drive: 2, sensor: 2, laser: 2 }, x: 1800, y: -600,
        systems: { sensor: active(west - .16, 2.7), laser: held } },
    ],
  },
  "drill-shields-weapons-v1": {
    a: [
      { name: "Aegis", modules: { drive: 5, shield: 3, laser: 2, sensor: 2 }, x: 0, y: 0,
        systems: { sensor: active(0, .7), shield: { heading: west } } },
      { name: "Dart", modules: { drive: 5, warhead: 3, sensor: 1 }, x: -35, y: -150 },
    ],
    b: [{ name: "Corsair", modules: { drive: 7, laser: 1, sensor: 1 }, x: 300, y: 0, vx: -2,
      systems: { sensor: active(west, .7), laser: { ...held, schedule: { period: 1.6, duty: .2, phase: .4 } } } }],
  },
  "drill-captains-v1": {
    a: [
      { name: "Sentinel", modules: { drive: 6, shield: 3, laser: 2, sensor: 2 }, x: 0, y: 0,
        systems: { shield: held, sensor: active(0, .7) } },
      { name: "Surveyor", modules: { drive: 5, capture: 1, shield: 1, sensor: 1 }, x: -140, y: 260 },
    ],
    b: [{ name: "Raider", modules: { drive: 6, laser: 1, sensor: 2 }, x: 6600, y: 25, vx: -90,
      systems: { sensor: active(west, .7), laser: { ...held, schedule: { period: 1.6, duty: .2, phase: .4 } } } }],
  },
  "drill-captains-ai-v1": {
    a: [
      { name: "Vanguard", modules: { drive: 6, shield: 3, laser: 2, sensor: 2 }, x: 0, y: 0,
        systems: { shield: held } },
      { name: "Skirmisher", modules: { drive: 7, shield: 2, laser: 1, sensor: 2, deceiver: 1 }, x: -90, y: 115,
        systems: { shield: held } },
    ],
    b: [
      { name: "Picket", modules: { drive: 5, shield: 1, laser: 1, sensor: 2 }, x: 300, y: 0, vx: -1.5,
        systems: { sensor: active(west, .7), laser: { ...held, schedule: { period: 24, duty: .025, phase: 8.1 } },
          shield: { heading: west, strategy: "sync-open" } } },
      { name: "Spotter", modules: { drive: 5, sensor: 2, deceiver: 1 }, x: 1900, y: 1150, vx: 12,
        systems: { sensor: active(west, .9) } },
    ],
  },
  "drill-missile-defense-v1": {
    a: [
      { name: "Bastion", modules: { drive: 6, shield: 3, laser: 4, sensor: 2 }, x: 0, y: 0,
        systems: { sensor: active(0, Math.PI), shield: { heading: 0, strategy: "sync-open" } } },
      { name: "Outpost", modules: { drive: 4, sensor: 2, laser: 1 }, x: 60, y: -950,
        systems: { sensor: { heading: .65, width: cone } } },
    ],
    b: [
      { name: "Jammer Escort", modules: { drive: 5, deceiver: 2, sensor: 2 }, x: 2100, y: 1320,
        systems: { deceiver: { effect: "jam", heading: Math.atan2(-1320, -2100), width: .3 } } },
      // Stagger the shielded lead so the coached point defence still has time to stop the salvo.
      { name: "Breaker 1", modules: { drive: 5, warhead: 2, shield: 2, sensor: 1 }, x: 1090, y: 0, vx: -1,
        systems: { sensor: active(west, cone), shield: { heading: west } } },
      { name: "Breaker 2", modules: { drive: 5, warhead: 2, sensor: 1 }, x: 1360, y: 130, vx: -1,
        systems: { sensor: active(west, cone) } },
      { name: "Mirage Dart", modules: { drive: 5, warhead: 1, deceiver: 1, sensor: 1 }, x: 1390, y: -130, vx: -1,
        systems: { sensor: active(west, cone), deceiver: { effect: "conceal", allocation: "cloak-vessel",
          heading: west, width: cone } } },
    ],
  },
  "drill-missile-attack-v1": {
    a: [
      { name: "Hammer 1", modules: { drive: 6, warhead: 2, shield: 2, sensor: 1 }, x: 0, y: 0,
        systems: { shield: { enabled: false, heading: 0, width: cone } } },
      { name: "Hammer 2", modules: { drive: 6, warhead: 2, sensor: 1 }, x: -110, y: 65 },
      { name: "Phantom", modules: { drive: 6, warhead: 2, deceiver: 2, sensor: 1 }, x: -60, y: -65,
        systems: { deceiver: { heading: 0, width: cone } } },
      { name: "Static", modules: { drive: 5, deceiver: 2, sensor: 2 }, x: -210, y: 30,
        systems: { sensor: active(0, cone), deceiver: { heading: 0, width: cone } } },
    ],
    b: [
      { name: "Bulwark", modules: { drive: 4, shield: 2, laser: 2, sensor: 2 }, x: 1400, y: 0,
        systems: { sensor: active(west, 1.6), shield: { heading: west } } },
    ],
  },
};

function configure(world, { id, arena }, makeHull, defaultOrders) {
  world.tutorialDrill = id;
  if (id === FOLD_SPACE_ID) world.foldTransitMilestones = [];
  const limit = timeLimit(world);
  if (limit !== null) world.rules.timeLimit = limit;
  for (const [side, fleet] of Object.entries(formations[id])) for (const [i, hull] of fleet.entries()) {
    const input = { id: `${side}-training-${i + 1}`, name: hull.name, modules: hull.modules };
    const systems = defaultOrders(input);
    Object.assign(systems.sensor, passive);
    for (const [key, task] of Object.entries(hull.systems || {})) Object.assign(systems[key], task);
    const position = hull.position ?? { x: arena.x + hull.x, y: arena.y + hull.y };
    const pose = { ...position, vx: hull.vx ?? 0, vy: hull.vy ?? 0 };
    const ship = makeHull(input, side, hull.layer ?? arena.layer ?? 0, pose, systems);
    if (hull.flight) ship.flight = { ...hull.flight, startedAt: 0 };
    world.ships.push(ship);
  }
  world.arrival.layer = arena.layer ?? 0;
}

module.exports = { configure };
