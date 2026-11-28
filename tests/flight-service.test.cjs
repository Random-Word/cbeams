"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const path = require("node:path"), os = require("node:os"), { promisify } = require("node:util");
const execFile = promisify(require("node:child_process").execFile);
const { createGameServer } = require("../game-server.cjs");
const { continueUnchanged } = require("./helpers/ship-orders.cjs");
test("HTTP and CLI retain actionable leg diagnostics; multi-burn rollouts complete", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-flight-service-"));
  const server = createGameServer({ logDir: dir });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const html = await (await fetch(url + "/system.html")).text(), build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ controllers: { a: "external", b: "external" } }) })).json();
    async function call(side, action = "", body) {
      if (body?.command && ["orders", "validate"].includes(action))
        body = { ...body, command: continueUnchanged((await call(side)).body, body.command) };
      const res = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: await res.json() };
    }
    // Sealing the second side starts background resolution; read the accepted boundary.
    async function settled(side) {
      let view = (await call(side)).body;
      const deadline = Date.now() + 30000;
      while (view.resolving && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10)); view = (await call(side)).body;
      }
      assert.ok(!view.resolving); return view;
    }
    for (const side of ["a", "b"]) assert.equal((await call(side, "deploy", { plan: (await call(side)).body.plan })).status, 200);
    const invalid = { turn: 0, command: { duration: 60, groups: [{ shipIds: ["a-1"], flight: { mode: "sequence", legs: [
      { mode: "burn", heading: 0, power: 2, duration: 5 },
      { mode: "intercept", contactId: "missing", timeout: 10 },
    ] } }] } };
    const before = (await call("a")).body, rejected = await call("a", "orders", invalid);
    assert.equal(rejected.status, 400); assert.equal(rejected.body.code, "INVALID_COMMAND");
    assert.equal(rejected.body.issues.length, 2); assert.equal(rejected.body.issues[1].legIndex, 1);
    assert.match(rejected.body.issues[0].recovery, /limits/);
    assert.deepEqual((await call("a")).body, before);
    const phaseError = await call("a", "validate", { turn: 0, command: { groups: [] } });
    assert.equal(phaseError.status, 400); assert.equal(phaseError.body.issues[0].path, "phase");
    assert.match(phaseError.body.issues[0].recovery, /"phase":"orders"/);
    const credential = path.join(dir, "player.json"), input = path.join(dir, "invalid.json");
    await fs.writeFile(credential, JSON.stringify({ url, matchId: made.matchId, ...made.players.a }), { mode: 0o600 });
    await fs.writeFile(input, JSON.stringify({ ...invalid, phase: "orders" }));
    await assert.rejects(execFile(process.execPath, ["system-ai.cjs", "validate", "--player", credential, "--input", input]), error => {
      const result = JSON.parse(error.stdout); assert.equal(result.issues[0].max, 1); assert.equal(result.issues[1].shipId, "a-1"); return true;
    });
    const command = { duration: 120, groups: [{ shipIds: ["a-1"], flight: { mode: "sequence", legs: [
      { mode: "coast", duration: 2 }, { mode: "burn", heading: 1, power: 0.5, duration: 4 },
      { mode: "burn", heading: 2, power: 0.3, duration: 5 },
    ] } }] };
    const prediction = await call("a", "preview", { turn: 0, command, horizon: 12 });
    assert.equal(prediction.body.end, 12); assert.equal((await call("a")).body.time, 0);
    const comparison = await call("a", "preview", { turn: 0, horizon: 12, alternatives: [
      { name: "multi-burn", command }, { name: "ballistic", command: { duration: 60, groups: [] } },
      { name: "invalid", command: invalid.command },
    ] });
    assert.equal(comparison.status, 200);
    assert.deepEqual(comparison.body.alternatives[0].forecast, prediction.body);
    assert.equal(comparison.body.alternatives[1].forecast.paths[0].propulsion.finalCoast, 12);
    assert.equal(comparison.body.alternatives[2].error.code, "INVALID_COMMAND");
    assert.equal((await call("a")).body.time, 0);
    assert.equal((await call("a", "preview", { turn: 0, horizon: 12, command, alternatives: [] })).status, 400);
    await call("a", "orders", { turn: 0, command });
    assert.equal((await call("b")).body.ownPending, null);
    assert.equal((await call("b", "orders", { turn: 0, command: { duration: 60, groups: [] } })).status, 200);
    const shorter = { body: await settled("b") };
    assert.equal(shorter.body.rollout.requestedDuration, 60);
    assert.equal(shorter.body.rollout.agreedDuration, 60);
    assert.equal(shorter.body.rollout.shortenedByAgreement, false);
    const longer = await settled("a");
    assert.equal(longer.rollout.requestedDuration, 120);
    assert.equal(longer.rollout.agreedDuration, 60);
    assert.equal(longer.rollout.shortenedByAgreement, true);
    await call("a", "orders", { turn: 1, command: { duration: 60, groups: [] } });
    await call("b", "orders", { turn: 1, command: { duration: 60, groups: [] } });
    const final = await settled("a");
    assert.equal(final.own[0].flightProgress.status, "complete");
    const observed = JSON.parse((await execFile(process.execPath, ["system-ai.cjs", "observe", "--player", credential, "--brief"])).stdout);
    assert.equal(observed.turn, 2); assert.equal(observed.own[0].inventory, undefined);
    assert.equal(observed.own[0].flightProgress.status, "complete");
  } finally {
    await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true });
  }
});
