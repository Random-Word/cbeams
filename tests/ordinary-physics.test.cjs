"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), Physical = require("../module-physics.js");
const Battle = require("../system-battle.js"), Combat = require("../combat-model.js");
const { defaultOrders } = require("../game-model.js");

function deployed(options) {
  const w = S.create(1573, 73, options);
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  return w;
}

test("28-hull SYSTEM handoff delivers private native contacts under the current rules", async () => {
  const w = S.create(1573, 73, { budget: 175 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.speed = 0;
    plan.ships = Array.from({ length: 14 }, (_, i) => ({
      id: `${side}-${i + 1}`, name: `Hull ${i + 1}`, offset: i * 30, systems: defaultOrders(),
      modules: { drive: 1, sensor: 1, laser: 1, deceiver: 1, capture: 1 },
    }));
    S.deploy(w, side, plan);
  }
  for (const side of ["a", "b"]) {
    for (const [i, hull] of w.ships.filter(q => q.side === side).entries())
      Object.assign(hull, { x: 100000 + (side === "a" ? 0 : 330), y: 100000 + 35 * i, vx: 0, vy: 0 });
  }
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  try {
    await Battle.enter(w, S, [["a-1", "b-1"]]);
    assert.equal(w.engagement.config.rulesVersion, w.rulesVersion);
    assert.throws(() => Combat.createInteractiveRun({ ...w.engagement.config, rulesVersion: 22 }), /rulesVersion must be 21/);
    await Battle.advance(w, S, 2);
    const { rules, contacts, own } = S.observe(w, "a");
    assert.equal(rules.version, w.rulesVersion);
    assert.equal(own.length, 14);
    assert.ok(contacts.length, `expected delivered sensing at ${w.time} (${w.phase})`);
  } finally { Battle.discard(w); }
});

test("cold emission follows live module count", () => {
  const w = deployed();
  for (const ship of w.ships) {
    assert.ok(ship.inventory.every(m => m.coldSignature === .05));
    assert.ok(Math.abs(Physical.signature(ship.inventory) - .05 * ship.inventory.length) < 1e-12);
  }
});

test("SYSTEM and captain/commander projections share current allied kinematics only, across layers", () => {
  const Fleet = require("../fleet-intelligence.js"), Captains = require("../captain-model.js"), Play = require("../play-state.js");
  const w = deployed({ rulesVersion: 21 }), ship = w.ships[0], ally = w.ships.find(s => s.side === ship.side && s !== ship);
  const enemy = w.ships.find(s => s.side !== ship.side);
  Object.assign(ally, { layer: 0, x: 1234, y: -5678, vx: 3, vy: -4 });
  w.time = 7.5;
  const check = () => {
    const fix = ship.receivedIntel.friendly[ally.id];
    assert.deepEqual(fix, { id: ally.id, layer: ally.layer, x: ally.x, y: ally.y, vx: ally.vx, vy: ally.vy,
      radius: ally.radius, epoch: w.time, accelerationBound: 0, ended: !ally.alive });
    assert.equal(ship.receivedIntel.friendly[enemy.id], undefined);
    return fix;
  };
  Fleet.advance(w, S); const original = check();
  Object.assign(ally, { x: 8765, vx: -12, layer: 1 });
  w.time = 8;
  Fleet.settleBubbles(w);
  const packet = Captains.observation(w, S, ship);
  const before = JSON.stringify(w);
  const projected = S.observe(w, ship.side).own.find(s => s.id === ship.id).receivedIntel.friendly[ally.id];
  assert.equal(JSON.stringify(w), before, "reading exact kinematics does not mutate the authoritative world");
  assert.deepEqual(packet.intelligence.friendly.find(f => f.id === ally.id), projected);
  assert.equal(projected.x, ally.x); assert.equal(projected.epoch, w.time);
  Fleet.advance(w, S);
  assert.equal(check(), original, "refresh reuses the fix object");
  assert.doesNotMatch(JSON.stringify(packet.intelligence.friendly), /inventory|shieldCharge|maxHp|\"hp\"/);
  assert.match(packet.knowledge, /exact at this epoch/);
  assert.match(Play.rules(Play.captain(packet), "navigation").text, /exact current allied kinematics/);
  Fleet.advance(w, S);
  assert.equal(w.fleetRadio.pending.some(p => p.kind === "friendly"), false);
  assert.ok(w.ships.every(s => s.nextFleetReport === undefined));
  for (const module of ally.inventory) module.hp = 0;
  ally.alive = false; ally.radius = 0;
  Fleet.advance(w, S); check();
});
