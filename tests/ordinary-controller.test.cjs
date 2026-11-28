"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { setDevFlags } = require("../dev-flags.cjs");
const Player = require("../system-acp-player.cjs");
const { atomicJSON, readJSON } = require("../durable-store.cjs");
const { strategy, fleetFit } = require("./helpers/deployment-strategy.cjs");
async function fixture(t, phase) {
  setDevFlags({ experiment: false, checks: false, proof: false, metrics: false });
  const dir = path.resolve(".test-work", "ordinary-controller-" + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const playerFile = path.join(dir, "own.json"), matchId = crypto.randomUUID();
  await atomicJSON(playerFile, { url: "http://127.0.0.1:12345", matchId, side: "a", token: "private-test-token" });
  await Player.initialize({ dir: path.join(dir, "controller"), playerFile, model: "test", experiment: false });
  const view = { matchId, side: "a", buildId: "test", phase, turn: 0, time: 0, submitted: false, resolving: false,
    own: [], contacts: [], relic: {}, events: [],
    plan: { layer: 2, arrivalGroups: [{ id: "start", entryBearing: 0, heading: Math.PI, speed: 240 }],
      ships: [{ id: "a-test", name: "Test", arrivalGroup: "start", offset: 0, modules: { drive: 1 }, systems: {} }] },
    bodies: [], rules: {} };
  return { dir, controller: path.join(dir, "controller"), view };
}
test("ordinary completed controller stops without AAR, export or another provider request", async t => {
  const f = await fixture(t, "complete");
  const runtime = Player.playerRuntime(f.controller, {
    request: async () => Response.json(f.view),
    provider: { run() { throw new Error("ordinary completion requested a reflection"); } },
  });
  const result = await runtime.step();
  assert.equal(result.phase, "complete");
  assert.equal(result.terminalReason, "complete");
  await assert.rejects(fs.stat(path.join(f.controller, "debrief.json")), { code: "ENOENT" });
  await Player.control(f.controller, { paused: false });
  assert.equal((await readJSON(path.join(f.controller, "state.json"))).experiment, false);
  await runtime.close();
});
test("ordinary commanders record strategy and exact default fleet fit without enabling experiment closeout", async t => {
  const f = await fixture(t, "deployment");
  setDevFlags({ experiment: true });
  t.after(() => setDevFlags({ experiment: false }));
  let observed = false;
  const mutations = [];
  const runtime = Player.playerRuntime(f.controller, {
    request: async (url, options) => {
      if (options.method === "GET") return Response.json(f.view);
      const action = url.split("/").at(-1);
      mutations.push(action);
      if (action === "validate") return Response.json({ valid: true });
      assert.equal(action, "deploy");
      f.view.submitted = true;
      return Response.json(f.view);
    },
    provider: { async run({ tools, prompt }) {
      observed = true;
      assert.ok(tools.deployment_strategy);
      assert.ok(tools.assemble);
      assert.equal(tools.orders, undefined);
      assert.equal(tools.describe, undefined);
      assert.equal(prompt.includes("strategy"), true);
      assert.equal(prompt.includes("fleet_fit"), true);
      await strategy(tools);
      const situation = await tools.situation.call({});
      const draft = await tools.assemble.call({ snapshotId: situation.snapshotId, action: "use-current" });
      assert.deepEqual(draft.next.then, ["deployment_strategy stage:fleet_fit", "seal_draft"]);
      assert.match(draft.validation, /fleet.fit/);
      const args = { draftId: draft.draftId, snapshotId: draft.snapshotId };
      const validation = await tools.validate_draft.call(args);
      assert.equal(validation.valid, true);
      assert.equal(validation.next.tool, "deployment_strategy");
      assert.equal(validation.next.stage, "fleet_fit");
      await assert.rejects(tools.seal_draft.call(args), e => e.code === "INVALID_COMMAND" && /fleet_fit/.test(e.recovery));
      await fleetFit(tools, draft);
      await tools.seal_draft.call(args);
      return { metadata: { sessionId: "same-player" } };
    } },
  });
  const result = await runtime.step();
  assert.equal(result.phase, "waiting", JSON.stringify(result.lastError));
  assert.ok(observed);
  assert.deepEqual(mutations, ["validate", "deploy"]);
  const state = await readJSON(path.join(f.controller, "state.json"));
  assert.equal(state.deploymentStrategy.protocol, "deployment-strategy-v2");
  assert.equal(state.experiment, false);
  assert.equal((await Player.status(f.controller)).deploymentPlanning.stage, "seal");
  await runtime.close();
});
