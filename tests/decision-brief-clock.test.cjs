"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const path = require("node:path"), crypto = require("node:crypto");
const { createGameServer } = require("../game-server.cjs");
const { initialize, playerRuntime: runtime, status } = require("../system-acp-player.cjs");
const playerRuntime = require("./helpers/order-tool-input.cjs").gameRuntime(runtime);
const { atomicJSON, readJSON } = require("../durable-store.cjs");
async function fixture(t) {
  const dir = path.join(__dirname, "..", ".test-work", `decision-clock-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  let now = 1000000;
  const clock = { now: () => now, setTimeout: () => ({ unref() {} }), clearTimeout() {} };
  const server = createGameServer({ logDir: path.join(dir, "logs"), planningClockSource: clock, liveReplay: false });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const response = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
    body: JSON.stringify({ budget: 25, seed: 1573, decisionCadence: "fixed-planning",
      planningClock: { initialSeconds: 60, incrementSeconds: 1 }, controllers: { a: "external", b: "external" } }) });
  assert.equal(response.status, 201);
  const made = await response.json();
  async function call(side, action = "", body) {
    const r = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${made.players[side].token}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const value = await r.json(); assert.equal(r.ok, true, JSON.stringify(value)); return value;
  }
  for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan });
  await call("b");
  const playerFile = path.join(dir, "player.json"), controller = path.join(dir, "controller");
  await atomicJSON(playerFile, { url, matchId: made.matchId, ...made.players.a });
  await initialize({ dir: controller, playerFile, model: "test" });
  async function settled(turn) {
    const until = Date.now() + 60000;
    while (Date.now() < until) {
      const observation = await call("a");
      if (observation.turn >= turn && !observation.resolving && !observation.submitted) {
        await call("b"); return observation;
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail("Accepted planning boundary did not settle");
  }
  return { dir, controller, call, settled, advance: ms => { now += ms; } };
}
test("HTTP flag fall during an in-flight controller submission preserves structured recovery and never blocks", { timeout: 120000 }, async t => {
  const f = await fixture(t);
  let actualError, caught;
  const runtime = playerRuntime(f.controller, {
    request: async (url, options) => {
      if (url.endsWith("/orders")) f.advance(62000);
      const response = await fetch(url, options);
      if (url.endsWith("/orders") && !response.ok) actualError = await response.clone().json();
      return response;
    },
    provider: { async run({ tools }) {
      const o = await tools.situation.call({}), ids = (await f.call("a")).own.map(s => s.id);
      const draft = await tools.set_captain_orders.call({ snapshotId: o.snapshotId, ships: ids,
        mode: "hold", briefing: "Retain the current route; review at the next boundary." });
      await tools.draft_edit.call({ draftId: draft.draftId, snapshotId: o.snapshotId,
        hold: [{ shipIds: ids, purpose: "Stand by for survey cue.", untilTurn: 1 }] });
      await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: o.snapshotId });
      try { await tools.seal_draft.call({ draftId: draft.draftId, snapshotId: o.snapshotId,
        hypotheses: [{ claim: "The opposing fleet may scout a gateway." }] }); }
      catch (error) { caught = error; }
      return {};
    } }
  });
  t.after(() => runtime.close());
  const result = await runtime.step();
  assert.equal(actualError?.code, "PLANNING_CLOCK_EXPIRED");
  assert.equal(actualError.turn, 0); assert.match(actualError.recovery, /standing orders continue/i);
  assert.equal(caught?.serverError.code, "PLANNING_CLOCK_EXPIRED");
  assert.equal((await status(f.controller)).pending, null);
  assert.equal((await status(f.controller)).draft, null);
  assert.notEqual(result.phase, "blocked", JSON.stringify(result.lastError));
});
test("controller reconciles an older auto-continued receipt after a later flag fall, without resubmitting", { timeout: 120000 }, async t => {
  const f = await fixture(t), initial = await f.call("a");
  const body = { turn: 0, command: { duration: 60, groups: [{ shipIds: [initial.own[0].id], flight: { mode: "coast" } }],
    continue: initial.own.slice(1).map(s => s.id) } };
  const hash = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const stateFile = path.join(f.controller, "state.json"), state = await readJSON(stateFile);
  state.pending = { action: "orders", body, hash }; await atomicJSON(stateFile, state);
  f.advance(62000); await f.call("a"); await f.settled(1);
  f.advance(2000); await f.call("a"); const later = await f.settled(2);
  assert.equal(later.planningClock.flagFall.turn, 1);
  const receipt = await f.call("a", "receipt", { action: "orders", turn: 0, hash });
  assert.equal(receipt.accepted, true); assert.notEqual(receipt.hash, hash);
  assert.equal(receipt.autoContinued.turn, 0);
  let sends = 0;
  const runtime = playerRuntime(f.controller, { request: async (url, options) => {
    if (url.endsWith("/orders")) sends++; return fetch(url, options);
  }, provider: { async run() { return {}; } } });
  t.after(() => runtime.close());
  const result = await runtime.step(), after = await status(f.controller);
  assert.equal(sends, 0);
  assert.equal(after.pending, null);
  assert.equal(after.lastSubmission.status, "not-accepted");
  assert.ok(after.flagFalls.some(f => f.turn === 0)); assert.ok(after.flagFalls.some(f => f.turn === 1));
  assert.notEqual(result.phase, "blocked", JSON.stringify(result.lastError));
});
