"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
const S = require("../system-model.js"), C = require("../captain-model.js");
const { createGameServer } = require("../game-server.cjs");
const { withBudgetReserve } = require("./helpers/full-budget-reserve.cjs");

test("staff API stays draft-only; captain records persist before execution and resume without repeated calls", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-captain-service-"));
  let server, url, made, release, reached;
  const gate = new Promise(resolve => { release = resolve; });
  const inSecondDecision = new Promise(resolve => { reached = resolve; });
  const calls = [];
  const strategy = { id: "synthetic-captain", version: "1", async decide(p) {
    calls.push({ time: p.time, shipId: p.own.id });
    if (p.time > 0) { reached(); await gate; }
    return { kind: "continue", confidence: .7 };
  } };
  async function start(options = {}) {
    server = createGameServer({ logDir: dir, ...options });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}`;
  }
  async function call(side, action = "", body, base = url) {
    if (body?.command && ["orders", "validate"].includes(action))
      body = { ...body, command: require("./helpers/ship-orders.cjs").continueUnchanged((await call(side)).value, body.command) };
    const deadline = Date.now() + 5000;
    for (;;) {
      const result = await fetch(`${base}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const value = await result.json();
      if (!body && result.status === 503 && value.code === "MATCH_LOADING" && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50)); continue;
      }
      return { status: result.status, value };
    }
  }
  try {
    await start({ captainStrategy: strategy, staffOfficer: { draft: async request => {
      assert.equal(request.observation.own.id, "a-1");
      assert.equal(request.observation.contacts.length, 0);
      return { ...C.standingOrders(), reviewSeconds: .5, orders: request.text };
    } } });
    const html = await (await fetch(url + "/system.html")).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ seed: 1573, decisionCadence: "fixed-planning", controllers: { a: "external", b: "external" } }),
    })).json();
    for (const side of ["a", "b"]) {
      const observation = (await call(side)).value, plan = observation.plan;
      plan.speed = 0; plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 2, capture: 1 };
      assert.equal((await call(side, "deploy", { plan: withBudgetReserve(plan, observation) })).status, 200);
    }
    const before = await fs.readFile(made.logPath, "utf8"), view = (await call("a")).value;
    const draft = await call("a", "staff", { turn: 0, shipId: "a-1", text: "Complete the assigned course." });
    assert.equal(draft.status, 200); assert.equal(draft.value.requiresPlayerApproval, true);
    assert.equal(await fs.readFile(made.logPath, "utf8"), before);
    assert.deepEqual((await call("a")).value, view);
    assert.equal((await call("a", "staff", { turn: 0, shipId: "b-1", text: "Change sides." })).status, 400);
    assert.equal((await call("a", "staff", { turn: 1, shipId: "a-1", text: "Stale draft." })).status, 400);
    const flight = { mode: "sequence", legs: [
      { mode: "burn", heading: 0, power: .1, duration: 1 }, { mode: "coast", duration: 1 },
    ] };
    assert.equal((await call("a", "orders", { turn: 0, command: { duration: 600,
      groups: [{ shipIds: ["a-1"], captain: draft.value.program, flight }] } })).status, 200);
    assert.equal((await call("b", "orders", { turn: 0, command: { duration: 600 } })).value.resolving, true);
    let timer;
    try { await Promise.race([inSecondDecision, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("No second captain decision")), 5000);
    })]); } finally { clearTimeout(timer); }
    const pending = JSON.parse(await fs.readFile(made.logPath, "utf8"));
    assert.equal(pending.resolutionPending, true);
    assert.deepEqual(pending.captainDecisions, []);
    const journal = await fs.readFile(path.join(dir, "saves", made.matchId,
      `captains-${pending.boundary.latest.revision}.jsonl`), "utf8");
    const receipts = journal.trimEnd().split("\n").flatMap(row => JSON.parse(row.slice(65)));
    assert.equal(receipts.length, 4, "Every invoked provider result is durable, even for an otherwise inert reserve.");
    assert.deepEqual(receipts.map(entry => entry.shipId).sort(),
      ["a-1", "a-budget-reserve", "b-1", "b-budget-reserve"]);
    assert.ok(receipts.every(e => e.time === 0));
    assert.equal((await call("a")).value.time, 0, "partial execution is not observable");
    // A byte copy stands in for a crashed host's disk; its owner lock names this live process.
    const restartDir = dir + "-restart";
    // In-flight atomic-write temporaries can be renamed away mid-copy; a crashed disk never commits them.
    await fs.cp(dir, restartDir, { recursive: true, filter: src => !src.endsWith(".tmp") });
    await fs.rm(path.join(restartDir, "saves", made.matchId, "process.lock"));
    const resumedCalls = [];
    const restarted = createGameServer({ logDir: restartDir, captainStrategy: {
      id: strategy.id, version: strategy.version, decide: async p => {
        resumedCalls.push(p.time); return { kind: "continue", confidence: .7 };
      } } });
    try {
      await new Promise(resolve => restarted.listen(0, "127.0.0.1", resolve));
      const restartUrl = `http://127.0.0.1:${restarted.address().port}`;
      let resumed = (await call("a", "", undefined, restartUrl)).value;
      const resumeDeadline = Date.now() + 10000;
      while (resumed.resolving && Date.now() < resumeDeadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
        resumed = (await call("a", "", undefined, restartUrl)).value;
      }
      assert.equal(resumed.turn, 1, "the restarted host completes the pending window");
      assert.ok(resumedCalls.length > 0 && resumedCalls.every(t => t > 0), "durable prefix is reused");
    } finally { await restarted.shutdown(); await fs.rm(restartDir, { recursive: true, force: true }); }
    release();
    const deadline = Date.now() + 5000;
    for (let view; (view = (await call("a")).value).resolving || view.saved === false;) {
      if (Date.now() > deadline) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const accepted = (await call("a")).value;
    assert.equal(accepted.resolving, false); assert.equal(accepted.turn, 1);
    const count = calls.length;
    await server.shutdown(); await start();
    assert.deepEqual((await call("a")).value, accepted);
    assert.equal(calls.length, count, "loading accepted state makes no provider calls");
  } finally {
    release();
    if (server) await server.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
