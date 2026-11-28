"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const S = require("../system-model.js"), Play = require("../play-state.js");
const { replayRecord, hash } = require("../system-service.cjs");
const { createGameServer } = require("../game-server.cjs");
const exact = { deploymentBudgetPolicy: "exact-v1" };

test("exact spend is creation-scoped, immutable on failed validation and independent of later hardware loss", () => {
  for (let allowance = 25; allowance <= 300; allowance += 5) {
    const world = S.create(1573, 1, { ...exact, budget: allowance }), observation = S.observe(world, "a");
    assert.equal(observation.rules.budget, allowance);
    assert.equal(observation.publicRelicSites.length, 3);
    assert.deepEqual(observation.publicRelicSites, S.observe(world, "b").publicRelicSites);
    const before = hash(world), view = Play.commander(observation), budget = observation.rules.budget;
    for (const delta of [-1, 1]) {
      const plan = S.clone(observation.plan); plan.ships[0].modules.drive += delta;
      assert.throws(() => S.deploy(world, "a", plan), error => {
        assert.equal(error.code, "INVALID_COMMAND");
        const issue = error.issues[0];
        assert.deepEqual({ code: issue.code, spent: issue.spent, remaining: issue.remaining, allowance: issue.allowance },
          { code: delta < 0 ? "FLEET_BUDGET_UNSPENT" : "FLEET_BUDGET_EXCEEDED",
            spent: budget + delta, remaining: -delta, allowance: budget });
        assert.equal(issue.category, "deployment-budget"); assert.match(issue.recovery, /draft_edit.*validate_draft.*seal_draft/);
        assert.doesNotMatch(issue.message, /infeasible|forecast|trajectory/);
        return true;
      });

      assert.equal(hash(world), before, "Failure cannot purchase hardware or change accepted plans.");
      const report = Play.assemblyBudget(view, plan);
      assert.equal(report.spent, budget + delta); assert.equal(report.remaining, -delta);
      assert.equal(report.allowance, budget); assert.equal(report.fullSpendRequired, true);
    }
    const excessCount = S.clone(observation.plan); excessCount.ships[0].modules.drive = budget + 1;
    assert.throws(() => S.validateDeployment(world, "a", excessCount),
      error => error.issues[0].code === "FLEET_BUDGET_EXCEEDED" && error.issues[0].spent > budget);
    for (const projection of [Play.situation(view).assembly, Play.briefing(view).assembly,
      Play.briefing(view, { publicOnly: true }).resources, Play.inspect(view, { kind: "map", facet: "deployment" }).data]) {
      assert.equal(projection.spent, budget); assert.equal(projection.remaining, 0);
      assert.equal(projection.allowance, budget); assert.equal(projection.fullSpendRequired, true);
    }
    assert.equal(Play.rules(view).constants.deploymentBudgetPolicy, "exact-v1");
    for (const side of ["a", "b"]) S.deploy(world, side, S.observe(world, side).plan);
    world.ships[0].inventory[0].hp = 0;
    assert.equal(S.validateCommands(world, "a", { groups: [] }, { assess: false }).valid, true,
      "Initial purchase validation cannot become a refit requirement.");
  }
});

test("explicit hidden sites retain exact-budget deployment without publishing initial placement", () => {
  const world = S.create(1573, 1, { ...exact, budget: 25, objectiveVisibility: "hidden-v1" });
  for (const side of ["a", "b"]) {
    const view = S.observe(world, side);
    assert.equal(view.publicRelicSites, undefined);
    assert.deepEqual(S.validateDeployment(world, side, view.plan), { valid: true, spent: 25, unspent: 0 });
  }
});

test("CLI default and explicit-hidden creation retain exact policy when persistent match controllers attach", async t => {
  const { cli } = require("../system-ai.cjs"), Match = require("../system-acp-match.cjs");
  const root = path.resolve(".test-work", "creation-defaults-" + crypto.randomUUID());
  await fs.mkdir(root, { recursive: true });
  const server = createGameServer({ logDir: path.join(root, "logs") });
  t.after(async () => { await server.shutdown(); await fs.rm(root, { recursive: true, force: true }); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  for (const hidden of [false, true]) {
    const dir = path.join(root, hidden ? "hidden" : "default"), input = path.join(root, "options.json");
    if (hidden) await fs.writeFile(input, JSON.stringify({ objectiveVisibility: "hidden-v1" }));
    const made = await cli(["create", "--url", url, "--out", dir, ...(hidden ? ["--input", input] : [])], { output() {} });
    const read = async side => {
      const credential = JSON.parse(await fs.readFile(made.players[side], "utf8"));
      return (await fetch(`${url}/api/system/matches/${made.matchId}`, {
        headers: { Authorization: `Bearer ${credential.token}` } })).json();
    };
    const before = await read("a");
    assert.equal(before.rules.budget, 125);
    assert.equal(before.rules.deploymentBudgetPolicy, "exact-v1");
    if (hidden) assert.equal(before.publicRelicSites, undefined);
    else {
      assert.equal(before.publicRelicSites.length, 3);
      assert.deepEqual(before.publicRelicSites, (await read("b")).publicRelicSites);
    }
    const controllerDir = path.join(root, (hidden ? "hidden" : "default") + "-controllers");
    await Match.initialize({ dir: controllerDir, players: made.players, model: "test-model", now: 1000 });
    const attached = await Match.status(controllerDir);
    assert.equal(attached.matchId, made.matchId);
    for (const side of ["a", "b"]) assert.deepEqual(
      JSON.parse(await fs.readFile(path.join(controllerDir, side, "player.json"), "utf8")),
      JSON.parse(await fs.readFile(made.players[side], "utf8")));
    const after = await read("a");
    assert.deepEqual(after.rules, before.rules);
    assert.deepEqual(after.publicRelicSites, before.publicRelicSites);
  }
});
test("marker-absent underbudget boundary journals replay exactly without rewriting retained submissions", async () => {
  const world = S.create(1573, 1), history = [];
  assert.equal(world.deploymentBudgetPolicy, undefined, "Low-level physics construction is not player-match creation.");
  for (const side of ["a", "b"]) {
    const plan = S.observe(world, side).plan;
    assert.deepEqual(S.validateDeployment(world, side, plan), { valid: true, spent: 75, unspent: 50 });
    history.push({ phase: "deployment", side, plan: S.clone(plan) });
    S.deploy(world, side, plan);
  }
  const saved = { schemaVersion: 4, seed: 1573, relicSeed: 1, history };
  const retained = JSON.stringify(saved), replayed = await replayRecord(saved, S);
  assert.equal(hash(replayed.world), hash(world));
  assert.equal(JSON.stringify(saved), retained);
  const cold = await require("./helpers/native-boundary.cjs")(world);
  assert.deepEqual(S.observe(cold, "a"), S.observe(world, "a"));
  assert.deepEqual(S.observe(cold, "b"), S.observe(world, "b"));
  assert.equal(S.observe(cold, "a").rules.deploymentBudgetPolicy, undefined);
});

test("own-auth API cannot under/overspend, override the public policy or bypass validation on ordinary new matches",
  { timeout: 30000 }, async t => {
    const root = path.resolve(".test-work", "full-budget-api-" + crypto.randomUUID());
    const server = createGameServer({ logDir: path.join(root, "logs") });
    t.after(async () => { await server.shutdown(); await fs.rm(root, { recursive: true, force: true }); });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url + "/system.html")).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    for (const options of [{}]) {
      const madeResponse = await fetch(url + "/api/system/matches", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
        body: JSON.stringify({ ...options, seed: 1573, controllers: { a: "external", b: "external" } }) });
      assert.equal(madeResponse.status, 201); const made = await madeResponse.json();
      const call = async (side, action = "", input) => {
        const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
          method: input ? "POST" : "GET",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
          ...(input ? { body: JSON.stringify(input) } : {}) });
        return { status: response.status, data: await response.json() };
      };
      const observation = (await call("a")).data, allowance = observation.rules.budget;
      assert.equal(observation.rules.deploymentBudgetPolicy, "exact-v1");
      assert.equal(allowance, 125);
      assert.equal(observation.publicRelicSites.length, 3);
      assert.deepEqual(observation.publicRelicSites, (await call("b")).data.publicRelicSites);
      for (const delta of [-1, 1]) {
        const plan = S.clone(observation.plan); plan.ships[0].modules.drive += delta;
        for (const action of ["validate", "deploy"]) {
          const rejected = await call("a", action, { phase: "deployment", plan,
            deploymentBudgetPolicy: "at-most", rules: { budget: allowance + delta } });
          assert.equal(rejected.status, 400);
          assert.equal(rejected.data.code, "INVALID_COMMAND");
          assert.equal(rejected.data.issues[0].code, delta < 0 ? "FLEET_BUDGET_UNSPENT" : "FLEET_BUDGET_EXCEEDED");
          assert.equal(rejected.data.issues[0].spent, allowance + delta);
          assert.equal(rejected.data.issues[0].remaining, -delta);
          assert.equal(rejected.data.issues[0].allowance, allowance);
        }
        const unchanged = (await call("a")).data;
        assert.deepEqual(unchanged.plan, observation.plan); assert.equal(unchanged.submitted, false);
      }
      const valid = await call("a", "validate", { phase: "deployment", plan: observation.plan });
      assert.equal(valid.status, 200); assert.equal(valid.data.spent, allowance); assert.equal(valid.data.unspent, 0);
      for (const side of ["a", "b"]) {
        const own = (await call(side)).data, sealed = await call(side, "deploy", { plan: own.plan });
        assert.equal(sealed.status, 200);
      }
      const deployed = (await call("a")).data;
      assert.equal(deployed.phase, "planning");
      assert.ok(deployed.own.every(ship => ship.flight.mode === "coast"));
    }
  });
