"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true });
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const S = require("../system-model.js"), Play = require("../play-state.js");
const Plans = require("../fair-plans.js");
const Commands = require("../play-commands.js"), Catalogue = require("../fleet-catalogue.js");
const { ResultStore } = require("../officer-context.cjs"), { serveTools } = require("../officer-acp.cjs");
const { initialize, playerRuntime: runtime, gameplayToolNamesFor } = require("../system-acp-player.cjs");
const playerRuntime = require("./helpers/order-tool-input.cjs").gameRuntime(runtime);
const deploymentToolNames = gameplayToolNamesFor("deployment", false);
const { createGameServer } = require("../game-server.cjs");
const { strategy, fleetFit } = require("./helpers/deployment-strategy.cjs");
const exact = { deploymentBudgetPolicy: "exact-v1" };
const restoreBoundary = require("./helpers/native-boundary.cjs");
const clone = value => JSON.parse(JSON.stringify(value));
const authored = ["trident-assault", "cutlass-pair", "site-squatters", "breach-convoy", "armed-pathfinders"].map(Catalogue.get);

test("doctrines and fitted proposals synchronize armed shields without changing lasers or unarmed protection", () => {
  const check = ship => {
    assert.deepEqual(ship.systems.laser.schedule, { period: 2, duty: 1, phase: 0 });
    assert.equal(ship.systems.shield.strategy, ship.modules.shield && ship.modules.laser ? "sync-open" : "steady");
    if (ship.modules.shield && ship.modules.laser) {
      assert.equal(ship.systems.shield.syncSystem, "laser");
      assert.deepEqual(ship.systems.shield.schedule, ship.systems.laser.schedule);
    }
  };
  for (const budget of [75, 125, 200, 300]) {
    const o = S.observe(S.create(1573, 1, { ...exact, budget }), "a");
    for (const example of Catalogue.examples.filter(e => e.totalCost === budget)) {
      const plan = Catalogue.instantiate(example.id, o.plan, { side: "a", costs: o.costs, budget, phase: "deployment" });
      plan.ships.forEach(check);
    }
  }
  for (const budget of [80, 145, 250]) {
    const o = S.observe(S.create(1573, 1, { ...exact, budget }), "a");
    o.plan.ships.forEach(check);
    assert.ok(o.plan.ships.some(s => s.modules.shield && s.modules.laser), "Exercise fitted armed shields.");
  }
});

test("new defaults spend the full allowance; marker-absent worlds retain at-most validation through restore", async () => {
  const world = S.create(1573, 1, exact), observation = S.observe(world, "a");
  assert.equal(observation.rules.budget, 125);
  assert.equal(observation.rules.deploymentBudgetPolicy, "exact-v1");
  assert.deepEqual(S.validateDeployment(world, "a", observation.plan), { valid: true, spent: 125, unspent: 0 });
  const custom = clone(observation.plan);
  assert.deepEqual(S.validateDeployment(world, "a", custom), { valid: true, spent: 125, unspent: 0 });
  custom.ships[0].modules.drive++;
  assert.throws(() => S.validateDeployment(world, "a", custom), /allowance is 125/);
  assert.equal(observation.plan.ships.length, 14);
  for (const budget of [125, undefined]) {
    const saved = S.create(1573, 1, exact); delete saved.deploymentBudgetPolicy;
    if (budget === undefined) { delete saved.fleetBudget; delete saved.rules; }
    const restored = await restoreBoundary(saved);
    assert.equal(S.observe(restored, "a").rules.budget, budget ?? 75);
    assert.deepEqual(S.validateDeployment(restored, "a", S.observe(restored, "a").plan),
      { valid: true, spent: 75, unspent: budget === 125 ? 50 : 0 });
    if (budget === undefined) assert.throws(() => S.validateDeployment(restored, "a", custom), /allowance is 75/);
  }
});

test("all jointly authored examples buy real hardware at real costs and remain ordinary editable, untasked deployment plans", () => {
  assert.equal(authored.length, 5);
  const ids = new Set(), counts = [];
  for (const example of authored) {
    assert.ok(!ids.has(example.id)); ids.add(example.id);
    assert.equal(Catalogue.cost(example, S.COSTS), example.totalCost);
    assert.equal(example.totalCost, 125);
    assert.ok(example.purpose && example.strengths.length && example.tradeoffs.length && example.counterplay.length);
    assert.match(example.confidence, /hypothetical/i); assert.equal(example.credits.length, 2);
    const world = S.create(1573, 1, exact);
    for (const side of ["a", "b"]) {
      const observation = S.observe(world, side);
      const before = JSON.stringify(observation);
      const plan = Catalogue.instantiate(example.id, observation.plan, { side, costs: observation.costs,
        budget: observation.rules.budget, phase: observation.phase });
      Commands.validate(plan, Commands.deployment);
      assert.deepEqual(S.validateDeployment(world, side, plan), { valid: true, spent: 125, unspent: 0 });
      assert.equal(plan.ships.length, example.ships.reduce((n, ship) => n + ship.count, 0));
      assert.ok(plan.ships.every(ship => Object.values(ship.modules).every(Number.isSafeInteger)));
      assert.equal(JSON.stringify(observation), before, "Inspection/instantiation never changes the template.");
      S.deploy(world, side, plan);
      if (side === "a") counts.push(plan.ships.length);
    }
    assert.ok(world.ships.every(ship => ship.flight.mode === "coast"));
    assert.ok(world.ships.every(ship => !ship.captain?.program?.watch), "Examples install no model officers.");
  }
  assert.deepEqual(counts, [9, 9, 13, 12, 14]);
});

test("public-objective catalogue buys exact sourced hardware, preserves custom and purchased fleets, and keeps stable legacy IDs", () => {
  assert.deepEqual(authored.map(example => example.id),
    ["trident-assault", "cutlass-pair", "site-squatters", "breach-convoy", "armed-pathfinders"]);
  assert.ok(Object.isFrozen(Catalogue.examples[0].ships[0].modules), "Published examples cannot be edited in place.");
  assert.deepEqual(Catalogue.get("armed-pathfinders").ships.map(ship => ship.modules.drive), [8, 7, 7, 7, 3, 2, 2],
    "The prior rapid default keeps its ID and hardware.");
  const expected = {
    "trident-assault": { lasers: 13, captures: 3, warheads: 2, shields: 3, accel: [.33, .33, .33, .33, ...Array(5).fill(.36667)] },
    "cutlass-pair": { lasers: 14, captures: 2, warheads: 2, shields: 3, accel: [.325, .33611, .33611, .33, .33, ...Array(4).fill(.36667)] },
    "site-squatters": { lasers: 10, captures: 4, warheads: 3, shields: 4, accel: [...Array(4).fill(.33846), .33, .33, ...Array(7).fill(.36667)] },
    "breach-convoy": { lasers: 10, captures: 2, warheads: 5, shields: 2, accel: [.33611, .33611, ...Array(7).fill(.33), ...Array(3).fill(.36667)] },
    "armed-pathfinders": { lasers: 6, captures: 4, warheads: 0, shields: 4, accel: [.33846, .32083, .32083, .32083, .33, .33, ...Array(8).fill(.36667)] },
  };
  for (const example of authored) {
    assert.ok(example.ships.every(ship => !Object.hasOwn(ship.modules, "hull")), "Grouping is free; hulls are never purchased.");
    const world = S.create(1573, 1, exact), template = S.observe(world, "a").plan;
    const custom = clone(template); custom.ships[0].modules.drive--; custom.ships[1].modules.drive++;
    S.deploy(world, "a", custom);
    const purchased = JSON.stringify(S.observe(world, "a").plan);
    const observation = S.observe(world, "b"), plan = Catalogue.instantiate(example.id, observation.plan,
      { side: "b", costs: observation.costs, budget: observation.rules.budget, phase: observation.phase });
    assert.equal(JSON.stringify(S.observe(world, "a").plan), purchased, "Loading an example never changes another fleet already purchased.");
    assert.ok(plan.ships.every(ship => ship.id.startsWith("b-") && !ship.flight && !ship.route));
    const edited = clone(plan); edited.ships[0].modules.drive--; edited.ships.at(-1).modules.drive++;
    assert.deepEqual(S.validateDeployment(world, "b", edited), { valid: true, spent: 125, unspent: 0 }, "Examples stay freely editable.");
    S.deploy(world, "b", plan);
    const own = world.ships.filter(ship => ship.side === "b"), count = type => own.reduce((n, ship) => n + S.moduleCount(ship, type), 0);
    const want = expected[example.id];
    assert.deepEqual({ lasers: count("laser"), captures: count("capture"), warheads: count("warhead"), shields: count("shield") },
      { lasers: want.lasers, captures: want.captures, warheads: want.warheads, shields: want.shields });
    assert.equal(own.length, want.accel.length);
    own.forEach((ship, i) => assert.ok(Math.abs(S.acceleration(ship) - 2 * want.accel[i]) < 1e-4, `${example.id} ${ship.id} doubled launch acceleration`));
    assert.deepEqual(world.ships.filter(ship => ship.side === "a").map(ship => S.modules(ship)),
      custom.ships.map(ship => ({ ...Object.fromEntries(Object.keys(S.COSTS).map(type => [type, 0])), ...ship.modules, hull: 1 })),
      "The custom fleet is purchased exactly as edited.");
  }
  const unknown = { ships: [{ count: 1, modules: { hull: 1, drive: 1 } }] };
  assert.throws(() => Catalogue.cost(unknown, S.COSTS), error => error.issues[0].code === "FLEET_EXAMPLE_HARDWARE");
});

test("production resource ledger and first physical execution honor each match allowance", { timeout: 120000 }, async t => {
  const Battle = require("../system-battle.js"), Combat = require("../combat-model.js");
  const cases = [
    ...authored.map(example => ({ name: example.id, exampleId: example.id, budget: 125 })),
    { name: "custom125", custom: true, budget: 125 },
    { name: "legacy below-budget starter", legacy: true, budget: 125 },
    { name: "cold-restored125", exampleId: Catalogue.examples[0].id, cold: true, budget: 125 },
    { name: "older world without marker", old: true, cold: true, budget: 75 },
    { name: "ordinary legacy75", options: { budget: 75 }, budget: 75 },
  ];
  for (const fixture of cases) await t.test(fixture.name, async () => {
    let world = S.create(1573, 1, fixture.options || exact);
    if (fixture.old) { delete world.fleetBudget; delete world.rules; }
    if (fixture.old || fixture.legacy) delete world.deploymentBudgetPolicy;
    const spent = {}, shipCounts = {};
    for (const side of ["a", "b"]) {
      const observation = S.observe(world, side);
      assert.equal(observation.rules.budget, fixture.budget);
      const plan = fixture.exampleId ? Catalogue.instantiate(fixture.exampleId, observation.plan,
        { side, costs: S.COSTS, budget: fixture.budget, phase: observation.phase }) : clone(observation.plan);
      if (fixture.custom) {
        plan.ships[0].modules.drive--;
        plan.ships[1].modules.drive++;
      }
      const validation = S.validateDeployment(world, side, plan);
      spent[side] = validation.spent; shipCounts[side] = plan.ships.length;
      const excessive = clone(plan);
      excessive.ships[0].modules.drive += fixture.budget - validation.spent + 1;
      assert.throws(() => S.validateDeployment(world, side, excessive), /allowance is/);
      S.deploy(world, side, plan);
    }
    if (fixture.cold) world = await restoreBoundary(world);
    const probe = S.clone(world);
    await Battle.enter(probe, S, [[probe.ships[0].id]]);
    const config = S.clone(probe.engagement.config);
    Battle.discard(probe);
    const configHash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const productionConfigHash = configHash(config);
    for (const [ledgerSide, side] of [["defender", "a"], ["attacker", "b"]]) assert.deepEqual(
      { budget: config.resourceLedger[ledgerSide].budgetPoints, spent: config.resourceLedger[ledgerSide].spentPoints,
        unspent: config.resourceLedger[ledgerSide].unspentPoints },
      { budget: fixture.budget, spent: spent[side], unspent: fixture.budget - spent[side] });
    Combat.validateConfig(config);
    const invalid = clone(config);
    invalid.resourceLedger.defender.budgetPoints = spent.a - 1;
    invalid.resourceLedger.defender.unspentPoints = -1;
    assert.throws(() => Combat.validateConfig(invalid), /Fair resource ledger/);
    // Each exact production configuration executes one legal commander window.
    world.decisionCadence = "standard";
    await S.advance(world, 60);
    assert.equal(world.time, 60); assert.equal(world.turn, 1);
    for (const side of ["a", "b"]) {
      assert.equal(S.observe(world, side).rules.budget, fixture.budget);
      assert.equal(world.ships.filter(ship => ship.side === side).length, shipCounts[side]);
    }
    t.diagnostic(JSON.stringify({ case: fixture.name, budget: fixture.budget, spent, shipCounts,
      cold: !!fixture.cold, firstPhysicalTime: world.time, productionConfigHash }));
  });
});

test("finite catalogue inspection is lossless, budget/phase gated, receiver-private and never selects or seals", () => {
  const world = S.create(1573, 1, exact), observation = S.observe(world, "a"), view = Play.commander(observation);
  const before = JSON.stringify(world), index = Play.inspect(view, { kind: "map", facet: "catalogue" });
  assert.equal(index.data.length, Catalogue.index(S.COSTS, 125).length);
  const unavailableCosts = clone(observation); delete unavailableCosts.costs;
  assert.equal(Play.situation(Play.commander(unavailableCosts)).assembly.templateUnspent, null);
  assert.deepEqual(Play.briefing(view, { publicOnly: true }).resources.optionalExamples.examples.map(row => row.id),
    index.data.map(row => row.id));
  const store = new ResultStore();
  for (const entry of index.data) {
    const full = Play.inspect(view, entry.next);
    assert.equal(full.data.cost, Catalogue.cost(Catalogue.get(entry.id), S.COSTS));
    assert.deepEqual(full.data.plan, Catalogue.instantiate(entry.id, observation.plan, { side: "a",
      costs: S.COSTS, budget: 125, phase: "deployment" }));
    assert.ok(Buffer.byteLength(JSON.stringify(store.publish(full, 16384))) <= 16384);
    const bounded = store.publish(full);
    assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 4096);
    if (bounded.compacted) {
      const exact = store.readResult({ resultId: bounded.resultId, path: ["data", "plan", "ships", "0", "modules"] });
      assert.ok(Buffer.byteLength(JSON.stringify(exact)) <= 4096);
      assert.deepEqual(Object.fromEntries(exact.items.map(item => [item.path.at(-1), item.value])), full.data.plan.ships[0].modules);
    }
  }
  assert.equal(JSON.stringify(world), before);
  assert.throws(() => Play.inspect(view, { kind: "map", facet: "catalogue", id: "not-an-example" }),
    error => error.issues[0].code === "FLEET_EXAMPLE_ID" && error.issues[0].alternatives.length === Catalogue.examples.length);
  assert.throws(() => Play.inspect(view, { kind: "map", facet: "catalogue", path: ["hidden"] }), /Unknown inspection field/);
  const id = index.data[0].id;
  assert.throws(() => Catalogue.instantiate(id, observation.plan, { side: "a", costs: S.COSTS, budget: 75, phase: "deployment" }),
    error => error.issues[0].code === "FLEET_EXAMPLE_BUDGET");
  for (const phase of ["planning", "complete"]) {
    const reference = Play.inspect(Play.commander({ ...observation, phase }), { kind: "map", facet: "catalogue", id });
    assert.equal(reference.data.plan, undefined);
    assert.throws(() => Catalogue.instantiate(id, observation.plan, { side: "a", costs: S.COSTS, budget: 125, phase }),
      error => error.issues[0].code === "FLEET_EXAMPLE_PHASE");
  }
  assert.equal(Play.inspect(Play.commander({ ...observation, submitted: true }), { kind: "map", facet: "catalogue", id }).data.plan, undefined);
  const captain = Play.captain({ own: { id: "a-1", inventory: [] }, time: 0, bodies: [], public: { rules: observation.rules } });
  assert.throws(() => Play.inspect(captain, { kind: "map", facet: "catalogue" }), /unavailable/);
  assert.ok(!Play.receiverFacets.includes("catalogue"));
});

test("ordinary creation and actual commander tools use ordinary draft, overspend rejection, validation and sealing", { timeout: 30000 }, async t => {
  const dir = path.resolve(".test-work", "fleet-catalogue-controller-" + crypto.randomUUID());
  const server = createGameServer({ logDir: path.join(dir, "logs") });
  t.after(async () => { await server.shutdown(); await fs.rm(dir, { recursive: true, force: true }); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url + "/system.html")).text();
  const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const response = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
    body: JSON.stringify({ seed: 1573, controllers: { a: "external", b: "external" } }) });
  assert.equal(response.status, 201);
  const made = await response.json(), playerFile = path.join(dir, "own.json"), controller = path.join(dir, "controller");
  await fs.writeFile(playerFile, JSON.stringify({ url, matchId: made.matchId, ...made.players.a }), { mode: 0o600 });
  await initialize({ dir: controller, playerFile, model: "test" });
  let selected;
  const runtime = playerRuntime(controller, { provider: { async run({ publicBriefing, prompt, tools }) {
    assert.deepEqual(Object.keys(tools), deploymentToolNames);
    assert.match(prompt, /125/); assert.match(prompt, /armed-pathfinders/);
    const situation = await tools.situation.call({}), snapshotId = situation.snapshotId;
    assert.equal(situation.assembly.budget, 125);
    assert.equal(situation.assembly.templateUnspent, 0);
    assert.equal(situation.assembly.fullSpendRequired, true);
    const bridge = await serveTools(tools, AbortSignal.timeout(10000), 10);
    try {
      const rpc = async (method, params) => (await (await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
      const inventory = await rpc("tools/list", {});
      assert.deepEqual(inventory.tools.map(tool => tool.name), [...deploymentToolNames, "read_context_result"]);
      const listed = JSON.parse((await rpc("tools/call", { name: "inspect",
        arguments: { kind: "map", facet: "catalogue" } })).content[0].text);
      const { idFrom, ...next } = listed.rowNext;
      assert.equal(idFrom, "row.id");
      const full = JSON.parse((await rpc("tools/call", { name: "inspect",
        arguments: { ...next, id: listed.data[0].id } })).content[0].text);
      selected = full.data.plan;
      assert.deepEqual(selected.ships.map(ship => ship.modules), Catalogue.instantiate(listed.data[0].id,
        selected, { side: "a", costs: S.COSTS, budget: 125, phase: "deployment" }).ships.map(ship => ship.modules));
    } finally { await bridge.close(); }
    await strategy(tools);
    const applied = await tools.draft_edit.call({ snapshotId, doctrineId: "mirage-125" });
    assert.equal(applied.deployment.templateCost, 125);
    assert.equal(applied.valid, false, "Applying a doctrine never validates or seals it.");
    await assert.rejects(tools.draft_edit.call({ snapshotId, doctrineId: "mirage-75" }),
      error => error.issues[0].code === "FLEET_EXAMPLE_BUDGET");
    const bad = clone(selected); bad.ships[0].modules.drive++;
    let draft = await tools.draft_edit.call({ snapshotId, plan: bad });
    await assert.rejects(tools.validate_draft.call({ snapshotId, draftId: draft.draftId }), { code: "INVALID_COMMAND" });
    await assert.rejects(tools.seal_draft.call({ snapshotId, draftId: draft.draftId }), { code: "INVALID_COMMAND" });
    const custom = clone(selected); custom.ships[0].modules.drive--;
    draft = await tools.draft_edit.call({ snapshotId, plan: custom });
    assert.equal(draft.deployment.templateCost, 124);
    assert.equal(draft.deployment.templateUnspent, 1);
    await assert.rejects(tools.validate_draft.call({ snapshotId, draftId: draft.draftId }),
      error => error.issues[0].code === "FLEET_BUDGET_UNSPENT" && error.issues[0].remaining === 1);
    await assert.rejects(tools.seal_draft.call({ snapshotId, draftId: draft.draftId }), { code: "INVALID_COMMAND" });
    custom.ships[1].modules.drive++;
    draft = await tools.draft_edit.call({ snapshotId, plan: custom });
    const checked = await tools.validate_draft.call({ snapshotId, draftId: draft.draftId });
    assert.equal(checked.valid, true); assert.equal(checked.spent, 125);
    await fleetFit(tools, draft);
    await tools.seal_draft.call({ snapshotId, draftId: draft.draftId });
    return {};
  } } });
  try {
    const result = await runtime.step(); assert.equal(result.phase, "waiting", JSON.stringify(result.lastError || result));
    const own = await (await fetch(`${url}/api/system/matches/${made.matchId}`, {
      headers: { Authorization: `Bearer ${made.players.a.token}` } })).json();
    assert.equal(own.rules.budget, 125); assert.equal(own.submitted, true);
    assert.equal(own.plan.ships[0].modules.drive, selected.ships[0].modules.drive - 1);
    assert.equal(own.phase, "deployment", "One side's choice cannot deploy its opponent.");
  } finally { await runtime.close(); }
});

test("fixed-size doctrines exactly spend their own budget and every loaded capture hull has physical escape thrust", () => {
  const ids = new Set();
  for (const example of Catalogue.examples) {
    assert.ok(!ids.has(example.id)); ids.add(example.id);
    assert.ok(example.role && example.purpose);
    assert.equal(Catalogue.cost(example, S.COSTS), example.totalCost, example.id);
    const world = S.create(1573, 1, { budget: example.totalCost, deploymentBudgetPolicy: "exact-v1" });
    for (const side of ["a", "b"]) {
      const observation = S.observe(world, side);
      const plan = Catalogue.instantiate(example.id, observation.plan, { side, costs: S.COSTS,
        budget: example.totalCost, phase: "deployment" });
      Commands.validate(plan, Commands.deployment);
      assert.deepEqual(S.validateDeployment(world, side, plan),
        { valid: true, spent: example.totalCost, unspent: 0 }, example.id);
      S.deploy(world, side, plan);
    }
    const carriers = world.ships.filter(ship => ship.side === "a" && S.moduleCount(ship, "capture"));
    assert.ok(carriers.length, `${example.id} has a scoring/recovery path`);
    for (const carrier of carriers) {
      const originalMass = S.mass(carrier), module = carrier.inventory.find(m => m.type === "capture");
      Object.assign(world.relics[0], { kind: "carried", bodyId: null, moduleId: module.id, carrierId: carrier.id });
      assert.equal(S.carriedRelics(world, carrier).length, 1);
      S.Topology.saveResources(carrier);
      assert.ok(Math.abs(S.Physical.mass(carrier.inventory) - originalMass) < 1e-8, "Canonical module ledger preserves mass.");
      const acceleration = S.acceleration(carrier);
      assert.ok(acceleration >= .63, `${example.id}/${carrier.name}: ${acceleration} km/s²; within the normal 0.64-0.68 band`);
      for (const body of world.bodies.filter(b => b.parentId)) {
        const pose = S.bodyPose(world.bodies, body.id, 0);
        Object.assign(carrier, { layer: 0, x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy,
          flight: { mode: "escape", heading: 0, startedAt: 0 } });
        const force = S.navigation(carrier, carrier.flight, world.bodies, 0), gravity = S.gravity(world.bodies, carrier, 0);
        assert.ok(force.x / S.mass(carrier) + gravity.x > 0,
          `${example.id}/${carrier.name} can accelerate outward from ${body.id} with cargo`);
      }
    }
  }
});

const unitMass = modules => Object.values(modules).reduce((n, count) => n + count, 0);
const ratedAcceleration = modules => modules.drive * Plans.driveRatedForce() / unitMass(modules);

test("version-17 doctrines double the ordinary acceleration band without changing drive purchase share", () => {
  assert.equal(S.RULES.version, 20);
  assert.equal(Catalogue.defaults[125], "armed-pathfinders");
  let drivePoints = 0, points = 0;
  for (const example of Catalogue.examples) {
    const profile = Catalogue.profile(example, S.COSTS, Plans.MODULE_PHYSICS);
    example.ships.forEach((ship, i) => {
      const a = ratedAcceleration(ship.modules);
      assert.ok(Math.abs(profile.hulls[i].acceleration - a) < 1e-3, `${example.id}/${ship.name} published profile`);
      // Single-payload light craft (probes, darts, decoys) may exceed the ordinary band.
      if (unitMass(ship.modules) - ship.modules.drive >= 2) assert.ok(a >= .63 && a <= .69, `${example.id}/${ship.name}: ${a}`);
      else assert.ok(a >= .63 && a <= .9, `${example.id}/${ship.name}: ${a}`);
      drivePoints += ship.count * ship.modules.drive * S.COSTS.drive;
    });
    points += example.totalCost;
    assert.ok(profile.driveShare >= .25 && profile.driveShare <= .55, `${example.id} drive share ${profile.driveShare}`);
    for (const entry of Catalogue.index(S.COSTS, example.totalCost, Plans.MODULE_PHYSICS).filter(e => e.id === example.id))
      assert.deepEqual({ driveShare: entry.driveShare, low: entry.acceleration[0] },
        { driveShare: profile.driveShare, low: Math.min(...profile.hulls.map(h => h.acceleration)) });
  }
  assert.ok(drivePoints / points >= .35 && drivePoints / points <= .45, `pooled drive share ${drivePoints / points}`);
});

test("exact-v1 fallback fleets buy capability, not drive stacks, and spend every budget from 25 to 300", () => {
  for (let budget = 25; budget <= 300; budget += 25) {
    const world = S.create(1573, 1, { budget, deploymentBudgetPolicy: "exact-v1" });
    const observed = S.observe(world, "a").plan;
    const plan = S.initialPlan("a", observed.bearing, { layer: observed.layer, speed: observed.speed }, budget);
    let drives = 0;
    for (const ship of plan.ships) {
      drives += ship.modules.drive;
      const a = ratedAcceleration(ship.modules);
      if (unitMass(ship.modules) - ship.modules.drive >= 2) assert.ok(a >= .63 && a <= .69, `${budget}/${ship.name}: ${a}`);
      else assert.ok(a > .6 && a <= 1, `${budget}/${ship.name}: ${a}`);
      assert.ok(Math.abs(ship.offset) <= 100000, `${budget}/${ship.name} offset`);
    }
    assert.deepEqual(S.validateDeployment(world, "a", plan), { valid: true, spent: budget, unspent: 0 }, `${budget}`);
    assert.ok(drives * S.COSTS.drive / budget <= .5, `${budget}: drive share ${drives * S.COSTS.drive / budget}`);
    assert.ok(budget < 100 || plan.ships.length >= budget / 15, `${budget}: surplus becomes more hulls (${plan.ships.length})`);
  }
});

test("budget-filtered listing and ID application never scale; unrepresented budgets retain a labelled fitted proposal", () => {
  for (const budget of [75, 125, 200, 300]) {
    const entries = Catalogue.index(S.COSTS, budget);
    assert.ok(entries.length >= 3);
    assert.ok(entries.every(entry => entry.cost === budget && entry.budget === budget && entry.role && entry.shipCount));
    const world = S.create(1573, 1, { budget, deploymentBudgetPolicy: "exact-v1" }), observation = S.observe(world, "a");
    const inspect = Play.inspect(Play.commander(observation), { kind: "map", facet: "catalogue" });
    assert.deepEqual(inspect.data.map(row => row.id), entries.map(row => row.id));
    assert.ok(Buffer.byteLength(JSON.stringify(new ResultStore().publish(inspect))) <= 4096);
    assert.equal(new ResultStore().publish(inspect).compacted, undefined, "Compact index fits without paging.");
    const context = { side: "a", costs: S.COSTS, budget, phase: "deployment" };
    const next = Commands.compose({ phase: "deployment", plan: observation.plan }, { doctrineId: entries[0].id }, context);
    assert.deepEqual(S.validateDeployment(world, "a", next.plan), { valid: true, spent: budget, unspent: 0 });
    assert.throws(() => Commands.compose(next, { doctrineId: entries[0].id, plan: next.plan }, context), /cannot be combined/);
    assert.throws(() => Commands.compose({ phase: "orders" }, { doctrineId: entries[0].id }, context), /requires deployment/);
    assert.throws(() => Catalogue.instantiate(entries[0].id, observation.plan, { ...context, budget: budget + 5 }),
      error => error.issues[0].code === "FLEET_EXAMPLE_BUDGET");
    assert.equal(observation.rules.defaultFleetPreset, Catalogue.defaults[budget]);
    const split = clone(observation.plan);
    split.arrivalGroups = [
      { id: "G1", entryBearing: split.bearing, heading: split.heading, speed: split.speed },
      { id: "G2", entryBearing: split.bearing, heading: split.heading, speed: split.speed },
    ];
    split.ships.forEach((s, i) => { s.arrivalGroup = i ? "G2" : "G1"; });
    const replaced = Catalogue.instantiate(entries[0].id, split, context);
    assert.deepEqual(replaced.arrivalGroups, [split.arrivalGroups[0]], "Replacement retains the entry vector, not empty stale arrival groups.");
    assert.deepEqual(S.validateDeployment(world, "a", replaced), { valid: true, spent: budget, unspent: 0 });
  }
  for (const budget of [25, 80, 175, 295]) {
    assert.deepEqual(Catalogue.index(S.COSTS, budget), []);
    const world = S.create(1573, 1, { budget, deploymentBudgetPolicy: "exact-v1" }), o = S.observe(world, "a");
    assert.deepEqual(S.validateDeployment(world, "a", o.plan), { valid: true, spent: budget, unspent: 0 });
    assert.equal(o.rules.defaultFleetPreset, "fitted-proposal");
    assert.match(Play.briefing(Play.commander(o)).template.meaning, /Fitted proposal/);
  }
});

test("deceiver diggers retain capture hardware for legal alternate capture routes", () => {
  for (const example of Catalogue.examples.filter(d => d.id.startsWith("mirage-"))) {
    const world = S.create(1573, 1, { budget: example.totalCost, deploymentBudgetPolicy: "exact-v1" });
    for (const side of ["a", "b"]) {
      const o = S.observe(world, side);
      S.deploy(world, side, Catalogue.instantiate(example.id, o.plan,
        { side, costs: S.COSTS, budget: example.totalCost, phase: "deployment" }));
    }
    const decoys = world.ships.filter(s => s.side === "a" && s.name.startsWith("Veiled Digger"));
    assert.ok(decoys.length >= 2);
    for (const decoy of decoys) {
      assert.ok(S.moduleCount(decoy, "capture") && S.moduleCount(decoy, "deceiver"));
      decoy.layer = 0;
      assert.equal(S.validateCommands(world, "a", { groups: [{ shipIds: [decoy.id],
        flight: { mode: "capture", bodyId: world.publicStartingSites[0].bodyId } }] }, { assess: false }).valid, true);
    }
  }
});
