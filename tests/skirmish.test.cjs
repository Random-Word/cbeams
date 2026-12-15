"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), Scenario = require("../skirmish-scenario.js");
const { atomicJSON } = require("../durable-store.cjs");
function deployed(options = {}) {
  const world = S.create(1573, 73, { rulesVersion: 21, scenario: "skirmish-v1", budget: 25, ...options });
  for (const side of ["a", "b"]) S.deploy(world, side, S.observe(world, side).plan);
  return world;
}
function assertSpawn(view, side, defenderSide) {
  const body = view.bodies.find(b => b.id === view.scenario.bodyId), pose = S.bodyPose(view.bodies, body.id, 0);
  for (const ship of view.own) {
    const radius = Math.hypot(ship.x - pose.x, ship.y - pose.y);
    if (side === defenderSide) {
      assert.ok(radius - body.radius >= 60 && radius - body.radius <= 100, `${ship.id} altitude ${radius - body.radius}`);
      const dx = (ship.x - pose.x) / radius, dy = (ship.y - pose.y) / radius;
      const circular = Math.sqrt(body.mu / radius);
      assert.ok(Math.hypot(ship.vx - pose.vx + dy * circular, ship.vy - pose.vy - dx * circular) < 1,
        `${ship.id} circular velocity`);
    } else {
      assert.ok(Math.abs(radius - view.scenario.attackerRadius) < 1e-6);
      assert.ok(Math.abs(Math.hypot(ship.vx - pose.vx, ship.vy - pose.vy) - view.scenario.attackerSpeed) < 1e-8);
    }
    for (const other of view.own.filter(s => s.id !== ship.id))
      assert.ok(Math.hypot(ship.x - other.x, ship.y - other.y) >= 5 - 1e-8);
  }
}
test("skirmish public site, catalogue and editable geometry depend on map seed, not hidden seed", () => {
  const options = { scenario: "skirmish-v1", deploymentBudgetPolicy: "exact-v1" };
  const a = S.create(1573, 1, options), b = S.create(1573, 999, options);
  assert.deepEqual(a.bodies, b.bodies); assert.deepEqual(a.publicStartingSites, b.publicStartingSites);
  assert.deepEqual(a.relic, b.relic); assert.equal(a.relic.bodyId, "planet-4-moon-1");
  assert.equal(a.objectives.total, 1); assert.equal(a.objectives.target, 1);
  assert.equal(a.decisionCadence, "standard"); assert.equal(a.phase, "deployment");
  for (const budget of [25, 75, 125, 300]) {
    const world = S.create(1573, 99, { ...options, budget });
    for (const side of ["a", "b"]) {
      const view = S.observe(world, side);
      assert.deepEqual(view.plan, S.observe(S.create(1573, 98, { ...options, budget }), side).plan);
      assert.equal(S.validateDeployment(world, side, view.plan).spent, budget);
      assert.equal(view.own.length, 0);
    }
    for (const side of ["a", "b"]) S.deploy(world, side, S.observe(world, side).plan);
    for (const side of ["a", "b"]) assertSpawn(S.observe(world, side), side, "a");
  }
});
test("G35 fixed skirmish deployment exposes requested/applied offsets and actual poses without changing spawns", t => {
  const C = require("../play-commands.js"), P = require("../play-state.js");
  const w = S.create(1573, 73, { scenario: "skirmish-v2", defenderSide: "b" });
  const attacker = S.observe(w, "a").plan;
  attacker.ships = [
    { id: "a-1", name: "Bastion Contest Anchor", offset: 0,
      modules: { drive: 23, sensor: 1, laser: 18, shield: 19, capture: 2 } },
    { id: "a-2", name: "Remote Mobility Reserve", offset: 1000, modules: { drive: 2 } },
  ];
  attacker.ships[0].systems = require("../game-model.js").defaultOrders();
  const checked = S.validateDeployment(w, "a", attacker), fixed = checked.warnings.find(row => row.code === "SKIRMISH_PLACEMENT_FIXED");
  assert.equal(checked.valid, true);
  assert.deepEqual(fixed.positions.rows.map(row => row.slice(0, 3)), [["a-1", 0, -100], ["a-2", 1000, 100]]);
  assert.notDeepEqual(fixed.positions.rows[1].slice(3, 5), fixed.positions.rows[1].slice(5));
  const expected = C.deploymentPositions(attacker, S.observe(w, "a").arrival);
  S.deploy(w, "a", attacker); S.deploy(w, "b", S.observe(w, "b").plan);
  const own = S.observe(w, "a").own;
  for (const [i, ship] of own.entries())
    for (const field of ["x", "y", "vx", "vy"]) assert.ok(Math.abs(ship[field] - expected[i][field]) < 1e-10, field);
  const distance = Math.hypot(own[0].x - own[1].x, own[0].y - own[1].y);
  assert.ok(distance > 199.9 && distance < 200, `200 km arc spacing, not requested 1000 km: ${distance}`);
  const validationBytes = Buffer.byteLength(JSON.stringify(checked));
  assert.ok(validationBytes <= 16384);
  for (const side of ["a", "b"]) {
    const observation = S.observe(S.create(1573, 999, { scenario: "skirmish-v2", defenderSide: "b" }), side);
    const validated = S.validateDeployment(S.create(1573, 1, { scenario: "skirmish-v2", defenderSide: "b" }), side, observation.plan);
    const bytes = Buffer.byteLength(JSON.stringify(P.situation(P.commander(observation))));
    assert.ok(bytes <= 8704, `${side}: ${bytes}`);
    assert.ok(Buffer.byteLength(JSON.stringify(validated)) <= 16384);
    if (side === "b") {
      assert.ok(validated.warnings.some(w => w.code === "FRIENDLY_THREAT_SECTOR_OBSTRUCTION"));
      assert.ok(P.situation(P.commander(observation)).assembly.beamLanes.count > 0);
    }
    t.diagnostic(`${side} situation=${bytes} B; deployment validation=${Buffer.byteLength(JSON.stringify(validated))} B.`);
  }
  t.diagnostic(`G35 attacker requested offset1000 applied200km arc; validation=${validationBytes} B.`);
});
test("G35 threat-sector obstruction needs no contacts, unions overlapping blockers and uses only public geometry", () => {
  const C = require("../play-commands.js"), P = require("../play-state.js");
  const ships = [
    { id: "a-1", x: 0, y: 0, layer: 0, modules: { laser: 1 }, acceleration: 0 },
    { id: "a-2", x: 2, y: 0, layer: 0, modules: { drive: 1 }, acceleration: 0 },
    { id: "a-3", x: 3, y: 0, layer: 0, modules: { drive: 1 }, acceleration: 0 },
  ], sector = { centre: 0, halfWidth: Math.PI / 4 };
  const [warning] = C.friendlySectorWarnings(ships, sector);
  assert.ok(warning.blockedFraction > .8 && warning.blockedFraction <= 1);
  assert.equal(warning.blocking, false);
  assert.ok(warning.suggestedLateralSpacingKm > 1);
  assert.equal(C.friendlySectorWarnings(ships.slice(0, 2), sector)[0].blockedFraction, warning.blockedFraction,
    "overlapping occluders do not double count angular coverage");
  assert.deepEqual(C.friendlySectorWarnings(ships, { ...sector, centre: Math.PI }), []);
  assert.deepEqual(C.friendlySectorWarnings(ships.map((s, i) => ({ ...s, layer: i ? 1 : 0 })), sector), []);
  assert.ok(C.friendlySectorWarnings([...ships, { ...ships[1], id: "a-4", x: -2 }]).length > 0,
    "without a public approach arc, use all directions");
  const views = [1, 999].map(seed => {
    const w = S.create(1573, seed, { scenario: "skirmish-v2", defenderSide: "b" });
    return P.sectorObstruction(P.commander(S.observe(w, "b")));
  });
  assert.deepEqual(views[0], views[1], "hidden placement seed cannot affect the advisory");
});
for (const [scenario, defenderSide] of [["skirmish-v1", "b"], ["skirmish-v2", "a"], ["skirmish-v3", "b"]])
  test(`${scenario}: real commander doctrine → edited groups → seal and HTTP deployment preserve scenario spawns`, async t => {
    const orbital = scenario === "skirmish-v3";
    let expectedDefender;
    const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
    const dir = await fs.mkdtemp(path.join(root, "skirmish-spawn-"));
    const server = require("../game-server.cjs").createGameServer({ logDir: path.join(dir, "logs") });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => { await server.shutdown(); await fs.rm(dir, { recursive: true, force: true }); });
    const url = `http://127.0.0.1:${server.address().port}`;
    const html = await (await fetch(url + "/system.html")).text();
    const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
    const response = await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
      body: JSON.stringify({ scenario, defenderSide, budget: 125, seed: 1573, controllers: { a: "external", b: "external" },
        ...(orbital ? { rulesVersion: 21 } : {}) }) });
    const game = await response.json(); assert.equal(response.status, 201);
    const endpoint = url + `/api/system/matches/${game.matchId}`;
    const attacker = defenderSide === "a" ? "b" : "a";
    const credential = path.join(dir, "own.json"), controller = path.join(dir, "controller");
    await atomicJSON(credential, { url, matchId: game.matchId, ...game.players[defenderSide] });
    const Player = require("../system-acp-player.cjs");
    await Player.initialize({ dir: controller, playerFile: credential, model: "test" });
    const runtime = require("./helpers/order-tool-input.cjs").gameRuntime(Player.playerRuntime)(controller, { provider: { async run({ tools }) {
      const { strategy, fleetFit } = require("./helpers/deployment-strategy.cjs");
      await strategy(tools);
      const { snapshotId } = await tools.situation.call({});
      let draft = await tools.draft_edit.call({ snapshotId, doctrineId: "armed-pathfinders" });
      const { input } = await tools.read_draft.call({ draftId: draft.draftId, facet: "plan" });
      const plan = input.plan;
      assert.equal(plan.ships.length, 14);
      plan.arrivalGroups = ["G1", "G2"].map((id, i) => ({ id, entryBearing: plan.bearing + (orbital ? 2 + i : .1 * i),
        heading: plan.bearing + Math.PI, speed: 500 }));
      plan.ships.forEach((s, i) => { s.arrivalGroup = i % 2 ? "G1" : "G2"; s.offset = (i - 7) * 7000; });
      if (orbital) {
        plan.ships[0].placement = { bearing: 1.17, radiusKm: 12000, mode: "retrograde" };
        const headers = { Authorization: `Bearer ${game.players[defenderSide].token}` };
        const own = await (await fetch(endpoint, { headers })).json();
        expectedDefender = require("../play-commands.js").deploymentPositions(plan, own.arrival);
      }
      draft = await tools.draft_edit.call({ snapshotId, plan });
      const checked = await tools.validate_draft.call({ draftId: draft.draftId, snapshotId, detail: true });
      assert.equal(checked.valid, true);
      const fixed = checked.warnings.find(w => w.code === "SKIRMISH_PLACEMENT_FIXED");
      assert.deepEqual(fixed.fields, orbital ? ["offset", "heading/speed"] : ["offset", "heading/speed", "entryBearing"],
        "inert edits are reported, never silently dropped");
      assert.equal(fixed.shipIds.length, 14); assert.equal(fixed.spacingKm, 10);
      await fleetFit(tools, draft);
      await tools.seal_draft.call({ draftId: draft.draftId, snapshotId });
      return { metadata: { sessionId: "spawn-regression" } };
    } } });
    try { const state = await runtime.step(); assert.equal(state.metrics.deployments, 1, JSON.stringify(state.lastError)); }
    finally { await runtime.close(); }
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${game.players[attacker].token}` };
    const template = await (await fetch(endpoint, { headers })).json();
    const plan = require("../play-commands.js").compose({ phase: "deployment", plan: template.plan },
      { doctrineId: "armed-pathfinders" }, { side: attacker, costs: template.costs, budget: 125, phase: "deployment" }).plan;
    plan.arrivalGroups = [{ id: "edited", entryBearing: plan.bearing + .15, heading: plan.bearing + Math.PI, speed: 17 }];
    plan.ships.forEach(s => { s.arrivalGroup = "edited"; });
    const deployed = await fetch(endpoint + "/deploy", { method: "POST", headers, body: JSON.stringify({ plan }) });
    assert.equal(deployed.status, 200, JSON.stringify(await deployed.json()));
    for (const side of ["a", "b"]) {
      const view = await (await fetch(endpoint, { headers: { Authorization: `Bearer ${game.players[side].token}` } })).json();
      assert.equal(view.time, 0); assert.equal(view.own.length, 14);
      assert.equal(view.arrival.placement.fixed, true);
      if (orbital && side === defenderSide) {
        const fields = ({ id, x, y, vx, vy }) => [id, x, y, vx, vy];
        assert.deepEqual(view.own.map(fields), expectedDefender.map(fields));
      } else assertSpawn(view, side, defenderSide);
    }
  });
test("real defender starts in capture geometry and attacker safely outside 2,000km weapon range", async () => {
  const world = deployed(), site = world.bodies.find(b => b.id === world.relic.bodyId);
  const pose = S.bodyPose(world.bodies, site.id, 0), defender = world.ships.filter(s => s.side === "a");
  for (const ship of defender) {
    assert.ok(Math.hypot(ship.x - pose.x, ship.y - pose.y) - site.radius <= S.RULES.captureAltitude);
    assert.ok(Math.hypot(ship.vx - pose.vx, ship.vy - pose.vy) <= S.RULES.captureSpeed);
    for (const attacker of world.ships.filter(s => s.side === "b"))
      assert.ok(Math.hypot(attacker.x - ship.x, attacker.y - ship.y) > 100000);
  }
  const carrier = defender.find(s => s.inventory.some(m => m.type === "capture"));
  const command = require("./helpers/ship-orders.cjs").continueUnchanged(S.observe(world, "a"),
    { groups: [{ shipIds: [carrier.id], flight: { mode: "capture", bodyId: site.id } }] });
  S.validateSubmission(world, "a", command);
  S.applyCommands(world, "a", command);
  await S.advance(world, 60);
  if (!carrier.inventory.find(m => m.type === "capture").captureState?.extraction?.excavation)
    await S.advance(world, 60);
  assert.ok(carrier.inventory.find(m => m.type === "capture").captureState?.extraction?.excavation > 0 ||
    carrier.extraction?.excavation > 0, "ordinary capture starts in the first execution");
  assert.equal(S.rulesFor(world).excavationDwell, 3600); assert.equal(S.rulesFor(world).captureDwell, 300);
});
test("swapped roles and independent public approach arcs preserve exact normal deployment validation", () => {
  const w = deployed({ defenderSide: "b" }), p = S.bodyPose(w.bodies, w.relic.bodyId, 0);
  assert.ok(Math.hypot(w.ships.find(s => s.side === "b").x - p.x, w.ships.find(s => s.side === "b").y - p.y) < 400);
  const a = S.create(77, 99, { scenario: "skirmish-v1", defenderSide: "b" }), plan = S.observe(a, "a").plan;
  plan.bearing += .2; plan.heading += .2;
  assert.equal(S.validateDeployment(a, "a", plan).valid, true);
  assert.throws(() => S.create(1, 2, { scenario: "skirmish-v1", timeLimit: null }), /finite/);
  assert.throws(() => S.create(1, 2, { scenario: "skirmish-v1", relicCount: 3 }), /one public relic/);
});
test("public decision projections give each role its real victory and start rules rather than ordinary match scoring", () => {
  const Play = require("../play-state.js");
  for (const defenderSide of ["a", "b"]) {
    const w = deployed({ defenderSide });
    for (const side of ["a", "b"]) {
      const view = Play.commander(S.observe(w, side)), briefing = Play.briefing(view, { publicOnly: true });
      assert.match(briefing.objective, side === defenderSide ? /Extract the single relic/ : /Prevent defender extraction/);
      assert.match(briefing.timeLimit.scoring, /Attacker wins/);
      const objectives = Play.rules(view, "objectives").text;
      assert.match(objectives, /all defender capture hardware/);
      assert.doesNotMatch(objectives, /Rank extracted relics/);
      assert.match(Play.rules(view, "navigation").text, /start in realspace/);
    }
  }
});
test("attacker wins on loss of defender capture hardware, even while attacker capture hardware survives", () => {
  const w = deployed();
  for (const ship of w.ships.filter(s => s.side === "a"))
    for (const m of ship.inventory.filter(m => m.type === "capture")) m.hp = 0;
  assert.equal(Scenario.adjudicate(w), true); assert.equal(w.winner, "b");
  assert.equal(w.events.at(-1).type, "skirmish-capture-hardware-destroyed");
  assert.ok(w.ships.some(s => s.side === "b" && s.inventory.some(m => m.type === "capture" && m.hp > 0)));
});
test("limit gives attacker victory regardless of ordinary materiel tie-break; extracted defender still wins", () => {
  const w = deployed(); w.time = 21600;
  assert.equal(require("../public-relic-rules.js").adjudicate(w, S.COSTS), true);
  assert.equal(w.winner, "b"); assert.equal(S.observe(w, "a").outcome.reason, "skirmish-time-limit");
  const done = deployed(); done.phase = "complete"; done.winner = "a"; done.objectives.score.a = 1;
  assert.equal(Scenario.adjudicate(done), false); assert.equal(done.winner, "a");
});
test("cargo acquisition is not a win; ordinary realspace system edge scores one extraction", () => {
  const w = deployed(), ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "capture"));
  const module = ship.inventory.find(m => m.type === "capture");
  Object.assign(w.relic, { kind: "carried", moduleId: module.id, carrierId: ship.id });
  ship.carryingRelic = true;
  S.capture(w, 0);
  assert.equal(w.phase, "planning"); assert.equal(w.objectives.score.a, 0);
  ship.x = S.RULES.outerRadius; ship.y = 0; S.capture(w, 0);
  assert.equal(w.phase, "complete"); assert.equal(w.winner, "a"); assert.equal(w.objectives.score.a, 1);
});
test("attacker extraction removes the relic normally but does not bypass the defender-role victory conditions", () => {
  const w = deployed(), ship = w.ships.find(s => s.side === "b" && s.inventory.some(m => m.type === "capture"));
  const module = ship.inventory.find(m => m.type === "capture");
  Object.assign(w.relic, { kind: "carried", moduleId: module.id, carrierId: ship.id });
  ship.x = S.RULES.outerRadius; ship.y = 0; S.capture(w, 0);
  assert.equal(w.relic.kind, "extracted"); assert.equal(w.objectives.score.b, 1);
  assert.equal(w.phase, "planning"); assert.equal(Scenario.adjudicate(w), false);
  w.time = w.rules.timeLimit;
  assert.equal(Scenario.adjudicate(w), true); assert.equal(w.winner, "b");
});
test("skirmish native fire requires pulse reach even with a fresh delivered enemy ranged track", async () => {
  const Combat = require("../combat-model.js"), Battle = require("../system-battle.js"), G = require("../game-model.js");
  for (const range of [3000, 500]) {
    const w = deployed({ scenario: "skirmish-v2" });
    await Battle.enter(w, S, [w.ships.map(ship => ship.id)]);
    const config = S.clone(w.engagement.config); Battle.discard(w);
    Object.assign(config, { mu: 0, centralRadius: 0, assumedAcceleration: 0 });
    const source = config.bodies.find(b => b.team === "friendly" && b.modules.some(m => m.type === "laser"));
    const target = config.bodies.find(b => b.team === "enemy");
    for (const [i, body] of config.bodies.entries()) {
      Object.assign(body, { x: body === source ? 10000 : body === target ? 10000 + range : 100000 * (i + 1),
        y: 10000, vx: 0, vy: 0, burns: [], controller: { type: "coast", cadence: .1, parameters: {} },
        orders: G.defaultOrders() });
      Object.assign(body.orders.sensor, { mode: "off", active: false });
      body.orders.shield.enabled = false; body.orders.laser.enabled = body === source;
      for (const module of body.modules)
        if (body.orders[module.type]) module.mission = S.clone(body.orders[module.type]);
    }
    config.friendlyKnowledgeByTeam = { friendly: [], enemy: [] };
    const contact = { id: "delivered-track", ownerId: source.id, kind: "track", layer: source.layer,
      x: target.x, y: target.y, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0, receivedAt: 0,
      positionSigma: .01, velocitySigma: 0, observations: 4 };
    const run = Combat.createInteractiveRun(config, { beamRange: S.RULES.engagementRange, retainContacts: true,
      deliveredContacts: body => body.id === source.id ? [contact] : [] });
    try {
      await run.start();
      const result = await run.advance({}, 1), shots = result.events.filter(e => e.type === "fire");
      const row = result.frame.bodies.find(b => b.id === source.id).fireControlCounters.targets
        .find(r => r.contactId === contact.id);
      assert.ok(row.evaluated > 0, "The enabled native laser actually evaluates the delivered track.");
      if (range > S.RULES.engagementRange) {
        assert.equal(shots.length, 0, "A distant delivered contact is not a firing opportunity.");
        assert.equal(row.pulsesEmitted, 0); assert.equal(row.eligible, 0);
        assert.equal(row.withheld["pulse-reach"], row.evaluated);
        assert.ok(row.reach.rangeKm > row.reach.limitKm && row.reach.shortfallKm > 0);
      } else {
        assert.ok(shots.length > 0, "The same enabled laser fires when only target range changes.");
        assert.equal(row.pulsesEmitted, shots.length);
      }
    } finally { await run.close(); }
  }
});
for (const scenario of ["skirmish-v1", "skirmish-v2"]) test(`normal HTTP ${scenario} enforces explicit continues and executes a real native tactical boundary`, async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "skirmish-test-"));
  const server = require("../game-server.cjs").createGameServer({ logDir: path.join(dir, "logs") });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await server.shutdown(); await fs.rm(dir, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url + "/system.html")).text();
  assert.match(html, /value="skirmish-v2"/); assert.match(html, /id="skirmishRole"/);
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const response = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
    body: JSON.stringify({ scenario, rulesVersion: 21, budget: 25,
      ...(scenario === "skirmish-v2" ? { excavationDone: 2600, attackerDistance: 30000, engagementMargin: 750, attackerSpeed: 60 } : {}),
      controllers: { a: "external", b: "external" } }) });
  const game = await response.json(); assert.equal(response.status, 201, JSON.stringify(game));
  const observation = await (await fetch(url + `/api/system/matches/${game.matchId}`,
    { headers: { Authorization: `Bearer ${game.players.a.token}` } })).json();
  assert.equal(observation.scenario.id, scenario);
  assert.equal(observation.timeLimit, scenario === "skirmish-v2" ? 1350 : 21600);
  const saved = await require("../match-storage.cjs").readMatch(game.logPath);
  assert.equal(saved.objectiveOptions.scenario, scenario);
  if (scenario === "skirmish-v2") {
    assert.equal(saved.objectiveOptions.excavationDone, 2600);
    assert.equal(saved.objectiveOptions.attackerDistance, 30000);
    assert.equal(saved.objectiveOptions.attackerSpeed, 60);
    assert.equal(saved.objectiveOptions.engagementMargin, 750);
    assert.equal(observation.scenario.remainingSecureTime, 1300);
  }
  for (const side of ["a", "b"]) {
    const endpoint = url + `/api/system/matches/${game.matchId}`, headers =
      { "Content-Type": "application/json", Authorization: `Bearer ${game.players[side].token}` };
    const own = await (await fetch(endpoint, { headers })).json();
    const deployment = await fetch(endpoint + "/deploy", { method: "POST", headers, body: JSON.stringify({ plan: own.plan }) });
    assert.equal(deployment.status, 200);
  }
  const own = await (await fetch(url + `/api/system/matches/${game.matchId}`,
    { headers: { Authorization: `Bearer ${game.players.a.token}` } })).json();
  const credential = path.join(dir, "a.json"), controller = path.join(dir, "controller");
  await atomicJSON(credential, { url, matchId: game.matchId, ...game.players.a });
  const Player = require("../system-acp-player.cjs");
  await Player.initialize({ dir: controller, playerFile: credential, model: "test" });
  const runtime = require("./helpers/order-tool-input.cjs").gameRuntime(Player.playerRuntime)(controller, { provider: { async run({ tools }) {
    const view = await tools.situation.call({});
    let draft = await tools.draft_edit.call({ snapshotId: view.snapshotId });
    await assert.rejects(tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId }),
      error => error.issues?.some(i => i.code === "SHIP_UNADDRESSED"));
    draft = await tools.draft_edit.call({ snapshotId: view.snapshotId,
      shipIds: own.own.filter(s => s.alive).map(s => s.id),
      patch: { flight: { mode: "orbit", bodyId: own.scenario.bodyId } } });
    assert.equal((await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId })).valid, true);
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId,
      briefingDeferral: "No captain provider configured.", hypotheses: [{ claim: "The opposing force may be moving to contest this body." }] });
    return { metadata: { sessionId: "test-private-commander" } };
  } } });
  try { assert.equal((await runtime.step()).metrics.decisions, 1); }
  finally { await runtime.close(); }
  let nativeBoundaries = 0;
  for (let boundary = 0; boundary < 20 && nativeBoundaries < 3; boundary++) {
    for (const side of ["a", "b"]) {
      const endpoint = url + `/api/system/matches/${game.matchId}`, headers =
        { "Content-Type": "application/json", Authorization: `Bearer ${game.players[side].token}` };
      let view = await (await fetch(endpoint, { headers })).json();
      // Resolution runs in the background after both seals; wait for the accepted boundary.
      for (const until = Date.now() + 60000; view.resolving && Date.now() < until;) {
        await new Promise(resolve => setTimeout(resolve, 20));
        view = await (await fetch(endpoint, { headers })).json();
      }
      if (view.submitted || view.phase === "complete") continue;
      assert.equal(Object.hasOwn(view, "mode"), false);
      const tracked = view.contacts.some(c => c.kind === "track");
      const orders = await fetch(endpoint + "/orders", { method: "POST", headers, body: JSON.stringify({
        turn: view.turn, command: { duration: tracked ? 60 : view.commandLimits.defaultDuration,
          ...(view.turn === 0 && side === view.scenario.attackerSide ?
            { groups: [{ shipIds: view.own.filter(s => s.alive).map(s => s.id), flight: { mode: "orbit", bodyId: view.scenario.bodyId } }] } :
            { continue: view.own.filter(s => s.alive).map(s => s.id) }) },
      }) });
      assert.equal(orders.status, 200, JSON.stringify(await orders.json()));
      if (side === "b" && (await require("../match-storage.cjs").readMatch(game.logPath)).mode === "tactical")
        nativeBoundaries++;
    }
  }
  assert.ok(nativeBoundaries > 0, "ordinary delivered contacts enter and execute the full tactical engine");
  const privatePulses = {};
  let damageReceipts = 0;
  for (const side of ["a", "b"]) {
    let live = await (await fetch(url + `/api/system/matches/${game.matchId}`,
      { headers: { Authorization: `Bearer ${game.players[side].token}` } })).json();
    for (const until = Date.now() + 60000; live.resolving && Date.now() < until;) {
      await new Promise(resolve => setTimeout(resolve, 20));
      live = await (await fetch(url + `/api/system/matches/${game.matchId}`,
        { headers: { Authorization: `Bearer ${game.players[side].token}` } })).json();
    }
    const Play = require("../play-state.js"), view = Play.commander(live);
    privatePulses[side] = 0;
    for (const ship of view.own) {
      const feedback = Play.fireControl(view, ship, true);
      privatePulses[side] += feedback.pulsesEmitted || 0;
      assert.doesNotMatch(JSON.stringify([ship.fireControl, live.turnReport.ships[ship.id]?.fireControl, feedback]),
        /"(?:hits|confirmedHits|hitCount|kills|enemyLosses|targetHP|targetHealth)"\s*:/,
        "Emitted shots alone do not establish an enemy hit.");
      if (feedback.pulsesEmitted)
        assert.match(require("../tactical-ui.js").fireControlReadout(feedback).text, /Hits \/ enemy losses unconfirmed/);
    }
    const damage = live.events.filter(e => e.type === "combat-damage");
    damageReceipts += damage.length;
    for (const event of damage) {
      assert.equal(event.side, side);
      assert.ok(live.own.some(s => s.id === event.shipId));
      assert.equal(event.ownBodyId, event.shipId);
      assert.equal(event.actorId, undefined, "Own damage is not an authenticated enemy shooter receipt.");
      assert.equal(event.pulseId, undefined);
    }
    assert.ok(damageReceipts > 0, "The privacy check includes real received damage, not an empty event stream.");
  }
  // The pinned-build cold audit (skirmish-audit.cjs) is retired for new games; check own emitted pulses instead.
  assert.ok(privatePulses.a > 0, "The close encounter executes real shots, not only a boundary marker.");
  t.diagnostic(`Own emitted pulses: a=${privatePulses.a}, b=${privatePulses.b}.`);
});
