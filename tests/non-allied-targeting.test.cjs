"use strict";
require("../dev-flags.cjs").setDevFlags({ metrics: true });
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js"), G = require("../game-model.js"), S = require("../system-model.js");
const P = require("../module-physics.js"), Play = require("../play-state.js");
const Commands = require("../play-commands.js"), Orders = require("../captain-orders.js");

function encounter(target = "hull", weaponsFree = true) {
  const fleet = (id, modules) => ({ id, name: id, budgetPoints: 6, reportLink: "em",
    units: [{ id, modules, doctrine: "coast", offset: { x: 0, y: 0 }, approachAngle: 0, objective: true }] });
  const c = C.createFairScenario(fleet("a", { sensor: 1, laser: 1 }),
    fleet("b", target === "projection" ? { deceiver: 1 } : { drive: 1 }),
    { duration: 8, attackBudgetPoints: target === "projection" ? 3 : 1, rulesVersion: S.RULES.version });
  Object.assign(c, { moduleGroups: true, mu: 0, centralRadius: 0, c: 100, signalScale: 2e6,
    bearingNoise: 0, delayNoise: 0, assumedAcceleration: 0, laserPower: 1 });
  c.bodies.forEach((b, i) => {
    P.allocate(b.modules);
    for (const m of b.modules) m.id = `${b.id}:${m.id}`;
    Object.assign(b, { x: 100 + i * 100, y: 100, vx: .5, vy: 0, orders: G.defaultOrders(),
      controller: { type: "coast", cadence: .05, parameters: {} } });
    Object.assign(b.orders.sensor, { mode: "fixed", active: i === 0, width: 2 * Math.PI });
    b.orders.shield.enabled = false;
    b.orders.laser.enabled = i === 0 && weaponsFree;
    if (i && target === "decoy") b.kind = "decoy";
    if (i && target === "projection")
      Object.assign(b.orders.deceiver, { effect: "displace", mode: "fixed", width: 2 * Math.PI });
  });
  return c;
}

test("current-rules automatic fire engages a fresh non-closing ranged contact", () => {
  const c = encounter(), out = C.runScenario(c), gun = c.bodies[0];
  assert.ok(out.events.some(e => e.type === "fire" && e.actorId === gun.id));
  const tracks = out.frames.at(-1).contacts.filter(q => q.ownerId === gun.id && q.kind === "track");
  assert.ok(tracks.length);
  assert.ok(tracks.every(q => !Object.hasOwn(q, "hostileConfidence")));
  assert.ok(tracks.some(q => q.observations >= 3 && Math.abs(q.vx - gun.vx) < .1));
});

test("decoys and deceiver projections may draw real, wasted pulses", () => {
  for (const target of ["decoy", "projection"]) {
    const c = encounter(target), out = C.runScenario(c);
    const shots = out.events.filter(e => e.type === "fire");
    assert.ok(shots.length, target);
    if (target === "projection") {
      assert.ok(shots.every(e => e.predictedY > 104), "fire follows delivered displacement, not hidden pose");
      assert.deepEqual(out.frames.at(-1).bodies[1].modules.map(m => m.hp), c.bodies[1].modules.map(m => m.hp),
        "the projection legitimately wastes fire");
    }
  }
});

test("hold fire suppresses pulses and firing emissions without silencing sensors", () => {
  const c = encounter("hull", false), out = C.runScenario(c);
  assert.equal(out.events.filter(e => e.type === "fire").length, 0);
  assert.equal(out.frames.at(-1).emissionEvents.filter(e => e.kind === "laser").length, 0);
  assert.ok(out.frames.at(-1).contacts.some(q => q.ownerId === c.bodies[0].id && q.kind === "track"));
});

test("ship and individual laser posture edits preserve target priorities, flight and clocks", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "laser"));
  const lasers = ship.inventory.filter(m => m.type === "laser");
  const flight = ship.flight;
  for (const m of lasers) {
    m.mission = { ...ship.systems.laser, mode: "fixed", heading: .4, priority: "nearest" };
    m.nextFire = 17;
  }
  const apply = patch => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], ...patch }] }, { assess: false });
  apply({ systems: { laser: { enabled: false } } });
  assert.equal(Play.fireControl(Play.commander(S.observe(w, "a")), ship).posture, "hold-fire");
  assert.ok(lasers.every(m => !m.mission.enabled && m.mission.priority === "nearest" && m.nextFire === 17));
  apply({ systems: { laser: { priority: "time-to-impact" } } });
  assert.ok(lasers.every(m => !m.mission.enabled && m.mission.priority === "time-to-impact" && m.nextFire === 17),
    "Changing target priority never releases hold fire.");
  apply({ moduleMissions: { [lasers[0].id]: { enabled: true } } });
  assert.equal(lasers[0].mission.enabled, true);
  apply({ systems: { laser: { enabled: true } } });
  assert.ok(lasers.every(m => m.mission.enabled && m.mission.mode === "fixed" && m.mission.heading === .4));
  assert.equal(ship.flight, flight);
  assert.throws(() => apply({ systems: { laser: { enabled: "hold" } } }), /boolean/);
  assert.equal(Commands.systems.properties.laser.properties.enabled.type, "boolean");
});

test("captain posture actions are available without a current firing solution and retain priorities", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "laser"));
  const program = Orders.compile({ orders: "Preserve the assigned priorities.", options: [
    { id: "free", label: "Weapons free", chooseWhen: "Reveal the ship.", action: { verb: "weapons-free" } },
    { id: "hold", label: "Hold fire", chooseWhen: "Remain quiet.", action: { verb: "hold-fire" } },
  ] }, ship);
  const result = Orders.bindActions(program, { time: 0, own: ship, contacts: [], bodies: [] }, () => {});
  assert.deepEqual(result.omitted, []);
  assert.deepEqual(result.actions.map(a => [a.target, a.decision.orders]), [
    ["free", { systems: { laser: { enabled: true } } }],
    ["hold", { systems: { laser: { enabled: false } } }],
  ]);
});

test("ordinary rules and commander/captain briefings describe targets without an intent classifier", () => {
  const brief = require("../system-player-run.cjs").playerBrief;
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "a");
  const captain = Play.briefing(Play.captain(require("../captain-model.js").observation(w, S, ship)));
  for (const text of [JSON.stringify(S.SENSOR), brief, JSON.stringify(captain), JSON.stringify(Orders.contract || {})])
    assert.doesNotMatch(text, /hostil|confidently enemy|intent classification required/i);
  assert.match(brief, /weapons free|weapons-free/i);
  assert.match(brief, /hold.fire/i);
});
