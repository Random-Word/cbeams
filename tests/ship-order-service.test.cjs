"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { createGameServer } = require("../game-server.cjs");
const { initialize, playerRuntime: runtime } = require("../system-acp-player.cjs");
const playerRuntime = require("./helpers/order-tool-input.cjs").gameRuntime(runtime);

test("public validation and seal require all own hull IDs", async t => {
  const dir = path.resolve(".test-work", "ship-order-api-" + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.shutdown());
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const response = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
    body: JSON.stringify({ seed: 1573, controllers: { a: "external", b: "external" } }) });
  const made = await response.json(); assert.equal(response.status, 201);
  const call = async (side, action = "", body) => {
    const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, value: await response.json() };
  };
  for (const side of ["a", "b"]) {
    const { value: observation } = await call(side);
    assert.equal((await call(side, "deploy", { plan: observation.plan })).status, 200);
  }
  const { value: before } = await call("a"), ids = before.own.filter(ship => ship.alive).map(ship => ship.id);
  const command = { groups: [{ shipIds: [ids[0]], flight: { mode: "coast" } }] };
  for (const action of ["validate", "orders"]) {
    const result = await call("a", action, { phase: "orders", turn: before.turn, command });
    assert.equal(result.status, 400, JSON.stringify(result.value));
    assert.equal(result.value.code, "INVALID_COMMAND");
    assert.deepEqual(result.value.issues.map(issue => issue.shipId), ids.slice(1));
    assert.ok(result.value.issues.every(issue => issue.standing.layer === 2 && issue.correctiveCall.continue[0] === issue.shipId));
    assert.equal((await call("a")).value.submitted, false);
  }
  command.continue = ids.slice(1);
  assert.equal((await call("a", "validate", { phase: "orders", turn: before.turn, command })).value.valid, true);
  assert.equal((await call("a", "validate", { phase: "orders", turn: before.turn, command: { hold: ids } })).value.valid, true);
  const playerFile = path.join(dir, "own.json"), controller = path.join(dir, "controller");
  await fs.writeFile(playerFile, JSON.stringify({ ...made.players.a, matchId: made.matchId, url }), { mode: 0o600 });
  await initialize({ dir: controller, playerFile, model: "test-player" });
  const runtime = playerRuntime(controller, { provider: { async run({ tools }) {
    const situation = await tools.situation.call({});
    let draft = await tools.draft_edit.call({ snapshotId: situation.snapshotId, shipId: ids[0],
      patch: { flight: { mode: "coast" } } });
    await assert.rejects(tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId }), error => {
      assert.deepEqual(error.issues.map(issue => issue.shipId), ids.slice(1));
      for (const issue of error.issues) {
        assert.deepEqual(issue.correctiveCall, { tool: "draft_edit", snapshotId: draft.snapshotId,
          draftId: draft.draftId, continue: [issue.shipId] });
        assert.equal(issue.standing.progress, "idle-coasting");
      }
      return true;
    });
    const rejected = await tools.read_draft.call({ facet: "validation" });
    assert.equal(rejected.valid, false);
    await assert.rejects(tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId }),
      { code: "INVALID_COMMAND" });
    const departing = before.own.find(s => s.id === ids[0]);
    draft = await tools.draft_edit.call({ snapshotId: draft.snapshotId, draftId: draft.draftId, shipId: ids[0],
      patch: { flight: { mode: "burn", heading: Math.atan2(departing.vy, departing.vx), power: .1, duration: 60 } },
      hold: [{ shipIds: ids.slice(1), purpose: "Stand by for survey cue.", untilTurn: 1 }] });
    assert.equal((await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId })).valid, true);
    await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: draft.snapshotId,
      briefingDeferral: "No captain provider configured.", hypotheses: [{ claim: "The opposing fleet may scout a gateway." }] });
    return {};
  } } });
  t.after(() => runtime.close());
  assert.equal((await runtime.step()).phase, "waiting");
  const { value: accepted } = await call("a");
  assert.equal(accepted.submitted, true);
  assert.deepEqual(accepted.ownPending.hold, ids.slice(1));
  assert.equal((await call("a", "receipt", { action: "orders", turn: before.turn })).value.accepted, true);
});
