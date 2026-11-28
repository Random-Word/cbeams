"use strict";
// Child-process probe: loads the live-replay hooks and the game host in a given
// order, counts engine module compilations and digests what captains receive.
const Module = require("node:module"), path = require("node:path"), crypto = require("node:crypto");
const ROOT = path.resolve(__dirname, "../..");
const compiles = {}, compile = Module.prototype._compile;
Module.prototype._compile = function (source, filename) {
  if (filename.startsWith(ROOT + path.sep) && !filename.includes("node_modules")) {
    const name = path.relative(ROOT, filename);
    compiles[name] = (compiles[name] || 0) + 1;
  }
  return compile.call(this, source, filename);
};

async function main(order, logDir) {
  const host = () => require("../../game-server.cjs").createGameServer({ logDir, liveReplay: true, truthLedger: false });
  let S, server;
  if (order === "hooks-first") { S = require("../../replay-live-hooks.cjs").load(ROOT); server = host(); }
  else if (order === "host-first") { server = host(); S = require("../../replay-live-hooks.cjs").load(ROOT); }
  else S = require("../../system-model.js");
  const B = require("../../system-battle.js"), Fleet = require("../../fleet-intelligence.js");
  const w = S.create(1573, 24, { rulesVersion: 20 }), C = S.Captains;
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan, template = plan.ships[0];
    plan.speed = 0;
    plan.ships = Array.from({ length: 3 }, (_, i) => ({ ...S.clone(template),
      id: `${side}-${i + 1}`, offset: (template.offset || 0) + i * 20, modules: { drive: 3, sensor: 1, capture: 1 } }));
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 2, x: ship.side === "a" ? 100 + (i === 1 ? 100 : 0) : 2100,
      y: 100 + (i === 2 ? 100 : 0), vx: 0, vy: 0, flight: { mode: "coast" } });
    Object.assign(ship.systems.sensor, { mode: "fixed", width: Math.PI * 2, heading: 0,
      active: true, schedule: { period: 2, duty: 1, phase: 0 } });
    for (const module of ship.inventory) if (module.type === "sensor") module.mission = S.clone(ship.systems.sensor);
    C.assign(ship, { ...C.standingOrders(), reviewSeconds: 2 });
  }
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  const digest = crypto.createHash("sha256"), stale = [];
  let contacts = 0;
  const adapter = { ...S, afterStep(world, dt, frame) {
    S.afterStep(world, dt, frame);
    for (const ship of world.ships) {
      const view = Fleet.snapshot(ship);
      for (const contact of view.contacts) {
        contacts++;
        for (const key of ["time", "receivedAt", "deliveredAt", "observedAt"])
          if (Number.isFinite(contact[key]) && contact[key] > world.time + 1e-9) stale.push({ ship: ship.id, key, at: contact[key], now: world.time });
      }
      digest.update(JSON.stringify([world.time, ship.id, view]));
    }
  } };
  const runtime = C.createRuntime();
  await B.enter(w, adapter, [["a-1", "b-1"]]);
  await B.advance(w, adapter, 12, runtime);
  digest.update(JSON.stringify(runtime.entries));
  for (const ship of w.ships) digest.update(JSON.stringify(ship.captainReview));
  for (const side of ["a", "b"]) digest.update(JSON.stringify(S.observe(w, side)));
  B.discard(w);
  await server?.shutdown?.();
  const duplicated = Object.entries(compiles).filter(([, n]) => n > 1).map(([name]) => name);
  return { order, duplicated, combatCompiles: compiles["combat-model.js"] || 0, contacts, stale, digest: digest.digest("hex") };
}

main(process.argv[2], process.argv[3]).then(result => {
  process.stdout.write(JSON.stringify(result));
  process.exit(0);
}, error => { process.stderr.write(String(error?.stack || error)); process.exit(1); });
