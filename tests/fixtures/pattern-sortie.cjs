"use strict";
const S = require("../../system-model.js");
const Schema = require("../../pattern-schema.js");
const Bind = require("../../pattern-bind.js");
const { lower } = require("../../pattern-compile.cjs");
const Game = require("../../game-model.js");
const kind = (kind, count = 1) => ({ kind, count });
function bundle({ cheap = false, engagement = false } = {}) {
  const keys = ["ne", "nw", "se", "sw"];
  return { format: Schema.FORMAT, title: "Four pickets", root: "screen",
    roles: [
      { key: "carrier", label: "Carrier", kit: [kind("drive")], program: {} },
      { key: "picket", label: "Picket", kit: cheap ? [kind("drive", 4)] : [kind("drive"), kind("laser"), kind("sensor"), kind("deceiver")],
        program: cheap ? engagement ? {
          rows: [{ key: "lost-drive", when: { kind: "lostHardware", moduleKind: "drive" }, subject: { kind: "self" },
            writes: [{ system: "flight", template: { kind: "coast" } }] }],
          doctrines: [{ key: "baseline", rows: ["lost-drive"] }], doctrine: "baseline",
        } : {} : {
          systems: [{ system: "sensor", active: false, width: 2 * Math.PI }, { system: "laser", enabled: false }],
          rows: [{ key: "outward", when: { kind: "default" }, subject: { kind: "self" },
            writes: [{ system: "deceiver", aim: { kind: "outward" }, effect: "conceal", concealBands: ["drive"], projectBands: [] }] },
          { key: "damage", when: { kind: "damage", minHpLoss: 1 }, subject: { kind: "hardware", system: "laser" },
            writes: [{ system: "laser", enabled: false }] }],
          doctrines: [{ key: "baseline", rows: ["outward"] }], doctrine: "baseline", responses: ["damage"],
        } },
    ],
    nodes: [{ key: "screen", leadRole: "carrier", choose: [], defaultFormation: "box",
      members: keys.map(key => ({ key, part: { kind: "role", role: "picket" }, required: true, link: { verbs: [] } })),
      recall: { beforeLeadFlight: "independent", timeoutSeconds: 1200 },
      formations: [{ key: "box", label: "Box", frame: { kind: "map", angleRad: 0 },
        slots: keys.map((member, i) => ({ member, forwardKm: i < 2 ? 80 : -80, lateralKm: i % 2 ? -80 : 80 })),
        zone: { kind: "box", halfForwardKm: 100, halfLateralKm: 100 },
        approach: { timeoutSeconds: 600, positionToleranceKm: 10, velocityToleranceKmS: 1 } }] }],
  };
}
function linkedBundle() {
  const b = bundle(), node = b.nodes[0], program = b.roles[1].program;
  const when = { enterMarginKm: 30, exitMarginKm: 60, maxAgeSeconds: 100, maxSigmaKm: 10000, trigger: "within" };
  program.rows[0].writes.unshift({ system: "sensor", aim: { kind: "outward" }, width: 2 * Math.PI });
  program.rows.push({ key: "boundary", when: { kind: "assignedBoundaryCue", ...when }, subject: { kind: "self" },
    overrides: ["outward"], writes: [{ system: "sensor", aim: { kind: "cue" }, width: .6 },
      { system: "deceiver", aim: { kind: "cue" } }, { system: "laser", aim: { kind: "cue" } }] },
  { key: "payload", when: { kind: "assignedBandCue", ...when, trigger: "crossing", band: "warhead", minConfidence: .5 },
    subject: { kind: "self" }, overrides: ["boundary"], writes: [{ system: "sensor", aim: { kind: "cue" }, width: .4 },
      { system: "deceiver", aim: { kind: "outward" } }] });
  program.doctrines[0].rows.push("boundary", "payload");
  program.reviewSeconds = 5;
  for (const member of node.members) {
    member.link.verbs = ["cue", "clear-cue", "set-posture", "recall", "resume-slot"];
    member.part = { kind: "node", node: "ambusher" };
  }
  node.formations[0].zone = { kind: "box", halfForwardKm: 250, halfLateralKm: 250 };
  node.coordinator = [{ key: "pair", when: { kind: "boundary", ...when }, contact: "commanderPriority",
    zone: "thisFormation", members: { kind: "nearest", keys: node.members.map(m => m.key), count: 2 },
    dispatch: { verb: "cue" }, dwellSeconds: 15, cueLifetimeSeconds: 60 }];
  b.nodes.push({ key: "ambusher", label: "Ambusher", leadRole: "picket", members: [], choose: [],
    defaultFormation: "leaf", recall: node.recall,
    formations: [{ ...node.formations[0], key: "leaf", slots: [] }] });
  return b;
}
function deployment(side, bearing, total = 28) {
  const cheap = total > 28, size = cheap ? 32 : 14;
  const count = side === "a" ? size - 4 : total === 63 ? size - 1 : size;
  const ships = Array.from({ length: count }, (_, i) => ({ id: `${side}-${i}`, name: `${side} ${i}`, offset: i * 1200,
    modules: { drive: cheap ? 4 : i % 2 ? 4 : 6 } }));
  ships[0].modules = cheap ? side === "a" ? { drive: 17 } : { drive: 2, capture: 1 } : side === "a" ?
    { drive: 5, laser: 4, sensor: 4, deceiver: 4, shield: 1, capture: 1 } : { drive: 1 };
  if (total === 64 && side === "b") {
    ships[0].modules = { capture: 1 };
    ships[1].modules = { drive: 2 };
  }
  if (!cheap) {
    const spent = ships.reduce((sum, ship) => sum + Object.entries(ship.modules)
      .reduce((points, [kind, count]) => points + S.COSTS[kind] * count, 0), 0);
    ships.at(-1).modules.drive += 125 - spent;
    if (side === "a") ships[0].systems = Game.defaultOrders();
  }
  return { bearing, heading: bearing, speed: 0, ships };
}
function world(total = 28, engagement = false, links = false) {
  const w = S.create(1573, 83, { executionWindow: 600, deploymentBudgetPolicy: "exact-v1" });
  for (const side of ["a", "b"]) {
    const plan = deployment(side, w.entryBearings[side], total);
    if (engagement && side === "b" && total === 28) {
      plan.ships[0].modules.drive += 3;
      plan.ships.at(-1).modules.drive -= 3;
    } else if (engagement && side === "a" && total === 64) {
      plan.ships[0].modules.sensor = 1;
      plan.ships[0].systems = Game.defaultOrders();
      Object.assign(plan.ships[0].systems.sensor, { mode: "fixed", heading: 0, width: .3 });
      plan.ships.at(-1).modules.drive -= S.COSTS.sensor;
      if (links) {
        Object.assign(plan.ships[0].modules, { drive: 5, sensor: 5, deceiver: 4, laser: 4 });
        for (const ship of plan.ships.slice(1, 7)) ship.modules.drive -= 2;
        plan.ships[7].modules.drive -= 4 - 1;
        plan.ships[8].modules.drive -= 1;
      }
    }
    S.deploy(w, side, plan);
  }
  return w;
}
const standing = (w, side, duration = 600) => ({
  duration, continue: w.ships.filter(s => s.side === side && s.alive).map(s => s.id), groups: [],
});
function sortie(w, total = 28, draft = standing(w, "a"), lowered = lower(bundle({ cheap: total > 28 }))) {
  return Bind.planDetach(S, w, "a", lowered, {
    shipId: "a-0", formation: "box", draft, source: { id: "fixture", revision: 1 }, boundaryRevision: w.turn, draftRevision: 1,
  });
}
module.exports = { bundle, linkedBundle, deployment, world, standing, sortie };
