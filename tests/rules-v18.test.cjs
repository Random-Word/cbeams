"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), Physical = require("../module-physics.js");

function deployed(options) {
  const w = S.create(1573, 73, options);
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  return w;
}

test("new ordinary worlds default to v20; explicit v19/v18/v17 comparisons retain their rules", () => {
  assert.equal(S.RULES.version, 20);
  assert.equal(S.create(1, 2).rules.version, 20);
  assert.equal(S.create(1, 2, { rulesVersion: 19 }).rules.version, 19);
  assert.equal(S.create(1, 2, { rulesVersion: 18 }).rules.version, 18);
  assert.equal(S.spectral(S.create(1, 2)), true);
  const v17 = S.create(1, 2, { rulesVersion: 17 });
  assert.deepEqual([v17.rulesVersion, v17.rules.version, S.spectral(v17)], [17, 17, false]);
  assert.throws(() => S.create(1, 2, { rulesVersion: 16 }), /rulesVersion must be one of 17, 18, 19, 20, 21/);
  assert.equal(S.spectral({ ships: [] }), false, "a world without a stored rules version is legacy");
});

test("ordinary HTTP creation defaults to v20 and accepts explicit rules 17 through 21", async t => {
  const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
  const { createGameServer } = require("../game-server.cjs");
  const dir = path.resolve(".test-work", "rules-service-" + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const server = createGameServer({ logDir: dir });
  t.after(async () => { await server.shutdown(); await fs.rm(dir, { recursive: true, force: true }); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const create = async (rulesVersion, options = {}) => fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
    body: JSON.stringify({ controllers: { a: "external", b: "external" }, rulesVersion, ...options }) });
  for (const rulesVersion of [undefined, 17, 18, 19, 20, 21]) {
    const made = await (await create(rulesVersion)).json();
    const observation = await (await fetch(url + `/api/system/matches/${made.matchId}`,
      { headers: { Authorization: `Bearer ${made.players.a.token}` } })).json();
    assert.equal(observation.rules.version, rulesVersion ?? 20);
  }
  const refused = await create(22);
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /rulesVersion must be one of 17, 18, 19, 20, 21/);
  const sortie = { controllers: { a: "external", b: "heuristic" }, patternSorties: true };
  assert.equal((await create(20, sortie)).status, 400, "v20 keeps its original controller restriction");
  assert.equal((await create(21, sortie)).status, 201);
  assert.equal((await create(21, { ...sortie, controllers: { a: "heuristic", b: "heuristic" } })).status, 400);
});
test("v21 runs the same 28-hull tactical fixture as explicit v20 without changing its law", async () => {
  const B = require("../system-battle.js"), G = require("../game-model.js"), C = require("../combat-model.js");
  const Rules = require("../ordinary-rules.js");
  const run = async rulesVersion => {
    const w = S.create(1573, 73, { rulesVersion, budget: 175 });
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
      plan.speed = 0;
      plan.ships = Array.from({ length: 14 }, (_, i) => ({
        id: `${side}-${i + 1}`, name: `Hull ${i + 1}`, offset: i * 30, systems: G.defaultOrders(),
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
      await B.enter(w, S, [["a-1", "b-1"]]);
      assert.equal(w.engagement.config.rulesVersion, rulesVersion);
      assert.throws(() => C.createInteractiveRun({ ...w.engagement.config, rulesVersion: 22 }), /rulesVersion must be one of/);
      await B.advance(w, S, 2);
      const { rules, contacts, own, events } = S.observe(w, "a");
      assert.equal(rules.version, rulesVersion);
      assert.equal(own.length, 14);
      assert.ok(contacts.length, `expected delivered sensing at ${w.time} (${w.phase})`);
      return { contacts, own, events };
    } finally { B.discard(w); }
  };
  const candidate = await run(21);
  assert.deepEqual(candidate, await run(20));
  const control = S.create(1573, 73, { rulesVersion: 20 });
  const law = S.interceptAPI(control).law;
  assert.equal(law, Rules.forVersion(20));
  assert.notEqual(law, Rules.forVersion(21), "v21 has its own policy entry");
  assert.equal(law.spectralLaw, require("../spectral-law.js").LAW);
  assert.ok(Object.isFrozen(law) && Object.isFrozen(law.spectralLaw));
  assert.equal(S.create(1573, 73, { rulesVersion: 21, fusePolicy: "closest-approach-v1" }).rules.fusePolicy,
    "closest-approach-v1", "a stored override still wins");
  assert.equal(S.create(1573, 73, { rulesVersion: 21 }).skirmish, undefined,
    "selecting rules v21 alone does not select a skirmish");
});
test("v18 cold emission is per module: bigger hulls are louder; v17 splits .3 per hull", () => {
  const v18 = deployed({ rulesVersion: 18 }), v17 = deployed({ rulesVersion: 17 });
  for (const ship of v18.ships) {
    assert.ok(ship.inventory.every(m => m.coldSignature === .05));
    assert.ok(Math.abs(Physical.signature(ship.inventory) - .05 * ship.inventory.length) < 1e-12);
  }
  for (const ship of v17.ships) assert.ok(Math.abs(Physical.signature(ship.inventory) - .3) < 1e-12);
});

test("v19 SYSTEM and captain/commander projections share current allied kinematics only, across layers", () => {
  const Fleet = require("../fleet-intelligence.js"), Captains = require("../captain-model.js"), Play = require("../play-state.js");
  const w = deployed({ rulesVersion: 19 }), ship = w.ships[0], ally = w.ships.find(s => s.side === ship.side && s !== ship);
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
  const prior = deployed({ rulesVersion: 18 });
  Fleet.advance(prior, S);
  assert.ok(prior.fleetRadio.pending.some(p => p.kind === "friendly"));
  assert.ok(prior.ships.every(s => s.nextFleetReport === 60));
  delete prior.rules; delete prior.rulesVersion;
  assert.doesNotMatch(Captains.observation(prior, S, prior.ships[0]).knowledge, /exact at this epoch/);
});
