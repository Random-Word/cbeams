"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), B = require("../system-battle.js"), Combat = require("../combat-model.js");
const Play = require("../play-state.js"), Closeout = require("../system-player-run.cjs");
const { createGameServer } = require("../game-server.cjs");
const LIMIT = 21600;
function world(options = { timeLimit: LIMIT }) {
  const w = S.create(1573, 12, options);
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, sensor: 1, capture: 1, warhead: 2 };
    plan.ships[0].systems.sensor.mode = "off"; plan.ships[0].systems.laser.enabled = false;
    S.deploy(w, side, plan);
  }
  w.time = LIMIT - .73; w.nextSense = LIMIT + 100;
  for (const [i, ship] of w.ships.entries()) Object.assign(ship, {
    layer: 2, x: i ? 100000 : -100000, y: 5000, vx: 0, vy: 0, flight: { mode: "coast" } });
  return w;
}
function dead(w, side, type) {
  const module = w.ships.find(s => s.side === side).inventory.find(m => m.type === type && m.hp > 0);
  module.hp = 0; module.alive = false; return module;
}

test("simulated limit stops strategic rollout exactly and retains requested/agreed duration", async () => {
  const w = world(); await S.advance(w, 60);
  assert.equal(w.time, LIMIT); assert.equal(w.phase, "complete");
  assert.equal(w.lastAdvance.agreedDuration, 60);
  assert.ok(Math.abs(w.lastAdvance.actualDuration - .73) < 1e-9);
  assert.equal(w.lastAdvance.interrupted, true);
  assert.equal(S.observe(w, "a").outcome.reason, "time-limit");
  await assert.rejects(S.advance(w, 60), /Cannot roll out/);
});
test("more extractions wins before comparing materiel", async () => {
  const w = world(); w.objectives.score.a = 1; dead(w, "a", "sensor");
  await S.advance(w, 60);
  assert.equal(w.winner, "a");
  assert.deepEqual(S.observe(w, "b").outcome, { winner: "a", reason: "time-limit", time: LIMIT,
    message: "The simulated time limit was reached.",
    score: { a: 1, b: 0 }, materielDestroyed: { a: 0, b: S.COSTS.sensor },
    materialScore: { a: 0, b: S.COSTS.sensor }, ranking: "extracted-relics",
    opposingMaterielDestroyedBy: { a: 0, b: S.COSTS.sensor }, lossCauseDisclosure: "post-match",
    lossesBySide: {
      a: { causes: [{ cause: "other", hulls: 0, modules: 1, purchasePoints: S.COSTS.sensor }],
        hulls: 0, modules: 1, purchasePoints: S.COSTS.sensor },
      b: { causes: [], hulls: 0, modules: 0, purchasePoints: 0 },
    } });
});
test("tied extractions use enemy materiel; duplicate IDs and repeated damage count once", async () => {
  const w = world(); const module = dead(w, "b", "sensor"); module.hp -= 999;
  const historicalHull = structuredClone(w.ships[1]);
  historicalHull.id = "b-history"; historicalHull.inventory = [structuredClone(module)];
  historicalHull.alive = false; w.ships.push(historicalHull);
  await S.advance(w, 60);
  assert.equal(w.winner, "a");
  assert.deepEqual(S.observe(w, "a").outcome.materielDestroyed, { a: S.COSTS.sensor, b: 0 });
});
test("full tie draws and all destroyed warheads contribute zero, regardless of cause", async () => {
  const w = world(); dead(w, "a", "warhead"); dead(w, "b", "warhead");
  await S.advance(w, 60);
  assert.equal(w.winner, "draw");
  assert.deepEqual(S.observe(w, "a").outcome.materielDestroyed, { a: 0, b: 0 });
});
test("earlier extraction victory retains its normal terminal reason", async () => {
  const w = world(), ship = w.ships[0], slot = ship.inventory.find(m => m.type === "capture");
  w.objectives.score.a = 1;
  Object.assign(w.relics[0], { kind: "carried", moduleId: slot.id, carrierId: ship.id, bodyId: null });
  Object.assign(ship, { layer: 0, x: S.RULES.outerRadius - .1, y: 0, vx: 10, vy: 0 });
  ship.carryingRelic = true;
  await S.advance(w, 60);
  assert.equal(w.winner, "a"); assert.ok(w.time < LIMIT);
  assert.equal(S.observe(w, "a").outcome.reason, "relic-extracted");
});
test("no limit and v12/missing-version worlds retain the previous rollout", async () => {
  for (const version of [12, undefined]) {
    // Older rule versions predate v20 fleet radio state, so mutate a v19 world.
    const w = world({ timeLimit: LIMIT, rulesVersion: 19 }); w.rules.version = version;
    if (version === undefined) delete w.rules.version;
    const start = w.time; await S.advance(w, 60);
    assert.equal(w.time, start + 60); assert.equal(w.phase, "planning");
    assert.equal(S.observe(w, "a").timeLimit, undefined);
    assert.equal(Play.situation(Play.commander(S.observe(w, "a"))).timeLimit, undefined);
  }
  const omitted = world({}), explicit = world({ timeLimit: null });
  await S.advance(omitted, 60); await S.advance(explicit, 60);
  assert.deepEqual(explicit, omitted); assert.equal(omitted.phase, "planning");
});
test("fixed-planning continuation clamps the last partial window without extra decisions", async () => {
  const w = world({ timeLimit: LIMIT, decisionCadence: "fixed-planning" });
  w.time = LIMIT - 700; w.executionWindows = { a: 2, b: 2 };
  await S.advance(w, 600);
  assert.equal(w.time, LIMIT); assert.equal(w.phase, "complete"); assert.equal(w.turn, 1);
  assert.equal(w.lastAdvance.agreedDuration, 1200); assert.equal(w.lastAdvance.actualDuration, 700);
  assert.equal(w.lastAdvance.windowsCompleted, 1); assert.equal(w.lastAdvance.windowsExecuted, 2);
  assert.equal(w.lastAdvance.interrupted, true);
});
test("tactical fractional-origin integration ends at the exact public limit and checkpoints there", async () => {
  const w = world();
  await B.enter(w, S, [[w.ships[0].id, w.ships[1].id]]);
  await S.advance(w, 60);
  assert.equal(w.time, LIMIT); assert.equal(w.phase, "complete");
  assert.equal(S.observe(w, "b").outcome.reason, "time-limit");
  const replay = await require("./helpers/native-boundary.cjs")(w);
  replay.phase = "planning";
  const checkpoint = await B.checkpoint(replay, S);
  assert.equal(checkpoint.time, LIMIT);
});
test("fractional engagement windows keep native integration steps before the terminal limit", async () => {
  const w = world(), origin = w.time;
  await B.enter(w, S, [[w.ships[0].id, w.ships[1].id]]);
  await B.advance(w, S, .23);
  assert.equal(w.time, origin + .25);
  assert.equal(w.phase, "planning");
  await B.advance(w, S, 1);
  assert.equal(w.time, LIMIT);
  assert.equal(w.phase, "complete");
});
test("live private projections omit destroyed materiel; both final views and debrief reveal it", async t => {
  const w = world(); dead(w, "b", "sensor");
  for (const side of ["a", "b"]) {
    const o = S.observe(w, side), view = Play.commander(o);
    assert.equal(o.timeLimit, LIMIT); assert.ok(Math.abs(o.timeRemaining - .73) < 1e-9);
    assert.equal(o.outcome, null);
    assert.equal(JSON.stringify(Play.situation(view)).includes("materielDestroyed"), false);
    assert.equal(Play.briefing(view, { publicOnly: true }).timeLimit.seconds, LIMIT);
  }
  await S.advance(w, 60);
  // Same-context closeout is experiment tooling; ordinary hosts report it disabled.
  const { setDevFlags } = require("../dev-flags.cjs");
  setDevFlags({ experiment: true }); t.after(() => setDevFlags({ experiment: false }));
  const dir = await fs.mkdtemp(path.join(__dirname, ".time-limit-debrief-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const side of ["a", "b"]) {
    const o = { matchId: "time-limit-test", ...S.observe(w, side) };
    assert.deepEqual(o.outcome.materielDestroyed, { a: S.COSTS.sensor, b: 0 });
    assert.deepEqual(Play.situation(Play.commander(o)).outcome, o.outcome);
    const playerFile = path.join(dir, side + ".json");
    await fs.writeFile(playerFile, JSON.stringify({ matchId: o.matchId, side, token: `own-${side}` }));
    const prepared = await Closeout.prepare({ playerFile, terminalReason: "complete", lastObservation: o });
    assert.deepEqual(prepared.request.evidence.lastKnown.outcome.materielDestroyed, o.outcome.materielDestroyed);
    assert.deepEqual(prepared.request.evidence.lastKnown.outcome.score, o.outcome.score);
  }
});

function combatTally(result) {
  const w = world(), final = result.frames.at(-1);
  delete w.casualtyLedger;
  w.ships = final.bodies.map(body => ({ ...body, side: body.team === "friendly" ? "a" : "b",
    inventory: body.modules.map(module => ({ ...module, id: `${body.id}:${module.id}` })),
    flight: { mode: "coast" }, systems: S.clone(w.ships[0].systems) }));
  w.time = LIMIT - .25;
  S.afterStep(w, .25);
  return S.observe(w, "a").outcome.materielDestroyed;
}
function body(id, side, x, vx, types) {
  return { id, kind: types.includes("warhead") ? "missile" : "ship", team: side, x, y: 100, vx, vy: 0,
    radius: 1, hullMass: 10, signature: 0, alive: true, burns: [],
    modules: types.map(type => ({ id: `${id}-${type}`, type, hp: type === "warhead" ? 8 : 20,
      maxHp: type === "warhead" ? 8 : 20, mass: 2, alive: true })) };
}
test("actual warhead detonation credits killed enemy modules but not the detonating warhead", () => {
  const result = Combat.runScenario(Combat.createScenario("missile-defense", {
    duration: .5, dt: .25, sampleInterval: .25, c: 200, maxSpeed: 150, mu: 0, centralRadius: 0, blastRadius: 5,
    bodies: [body("target", "friendly", 100, 0, ["sensor"]), body("armed", "enemy", 90, 80, ["warhead"])] }));
  assert.equal(result.summary.detonations, 1);
  assert.deepEqual(combatTally(result), { a: 0, b: S.COSTS.sensor });
});
test("laser-intercepted physical warheads contribute zero", () => {
  const result = Combat.runScenario(Combat.createScenario("missile-defense"));
  assert.ok(result.events.some(e => e.type === "module-destroyed" && e.module === "warhead"));
  assert.equal(result.summary.detonations, 0);
  const tally = combatTally(result);
  const expected = result.frames.at(-1).bodies.filter(b => b.team === "enemy")
    .flatMap(b => b.modules).filter(m => m.hp <= 0 && m.type !== "warhead")
    .reduce((n, m) => n + (S.COSTS[m.type] || 0), 0);
  assert.equal(tally.a, expected);
});
test("missile-intercepted physical warheads contribute zero on both sides", () => {
  const result = Combat.runScenario(Combat.createScenario("missile-defense", {
    duration: .5, dt: .25, sampleInterval: .25, c: 200, maxSpeed: 150, mu: 0, centralRadius: 0, blastRadius: 5,
    bodies: [body("interceptor", "friendly", 100, 0, ["warhead"]), body("incoming", "enemy", 90, 80, ["warhead"])] }));
  assert.equal(result.summary.detonations, 1);
  assert.ok(result.frames.at(-1).bodies.every(b => b.modules[0].hp <= 0));
  assert.deepEqual(combatTally(result), { a: 0, b: 0 });
});
test("setup API accepts only finite choices or null and archives them on current rules", async t => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".time-limit-api-"));
  const server = createGameServer({ logDir: dir });
  t.after(async () => { await server.shutdown(); await fs.rm(dir, { recursive: true, force: true }); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const make = timeLimit => fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
    body: JSON.stringify({ timeLimit, controllers: { a: "external", b: "external" } }) });
  for (const value of [0, 1, 3600, -1, 21600.5, "21600", {}, true]) assert.equal((await make(value)).status, 400);
  for (const value of [null, ...S.RULES.timeLimits]) {
    const response = await make(value); assert.equal(response.status, 201);
    const made = await response.json();
    const filename = path.join(dir, "matches", made.matchId + ".json");
    const saved = JSON.parse(await fs.readFile(filename));
    assert.equal(saved.objectiveOptions.timeLimit, value);
    for (const side of ["a", "b"]) {
      const o = await (await fetch(`${url}/api/system/matches/${made.matchId}`, {
        headers: { Authorization: `Bearer ${made.players[side].token}` } })).json();
      assert.equal(o.timeLimit ?? null, value);
      assert.equal(o.timeRemaining ?? null, value);
      assert.equal(o.rules.version, 20);
    }
  }
});
