"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), os = require("node:os");
const { createGameServer } = require("../game-server.cjs");
const G = require("../game-model.js");
const { patchOrders } = require("../game-ai.cjs");

test("CLI usage works offline and unknown commands fail with actionable help", () => {
  const { spawnSync } = require("node:child_process");
  for (const args of [[], ["--help"], ["unrecognized"]]) {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, "../game-ai.cjs"), ...args],
      { encoding: "utf8", env: { ...process.env, CBEAMS_URL: "http://127.0.0.1:1" } });
    assert.equal(result.status, args[0] === "unrecognized" ? 1 : 0);
    assert.match(result.stdout + result.stderr, /--player <credential.json>/);
    assert.match(result.stdout + result.stderr, /CBEAMS_URL/);
  }
});

test("order patches reject unsupported system fields instead of silently ignoring them", () => {
  const view = { own: [{ id: "defender-1", orders: G.defaultOrders() }] };
  assert.throws(() => patchOrders(view, { "defender-1": { navigation: { groups: [] } } }), /Unknown navigation field/);
  assert.throws(() => patchOrders(view, { "defender-1": { laser: { policy: "coverage" } } }), /Unknown laser field/);
  assert.equal(patchOrders(view, { "defender-1": { laser: { schedule: { duty: 0.5 } } } })["defender-1"].laser.schedule.period, 2);
});

async function harness() {
  const logDir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-ai-test-"));
  let server, url, operator;
  async function start() {
    server = createGameServer({ logDir });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}`;
    operator = JSON.parse((await (await fetch(url + "/game.html")).text()).match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  }
  await start();
  return {
    async create(body = {}) {
      const r = await fetch(url + "/api/ai/matches", { method: "POST", headers: { "Content-Type": "application/json", "X-Cbeams-Token": operator }, body: JSON.stringify(body) });
      const data = await r.json(); assert.equal(r.status, 201, JSON.stringify(data)); return data;
    },
    async call(match, role, action = "", body = {}) {
      const r = await fetch(url + `/api/ai/matches/${match.matchId}` + (action ? "/" + action : ""),
        { method: action ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${match.players[role]?.token || "wrong"}` },
          ...(action ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, data: await r.json() };
    },
    async help() { return (await fetch(url + "/api/ai")).json(); },
    async createStatus() {
      const response = await fetch(url + "/api/ai/matches", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Cbeams-Token": operator }, body: "{}" });
      return { status: response.status, data: await response.json() };
    },
    async restart() { await new Promise(resolve => server.close(resolve)); await start(); },
    async close() { await new Promise(resolve => server.close(resolve)); await fs.rm(logDir, { recursive: true, force: true }); },
  };
}

test("two-player engine validates each player's own contacts and keeps paused orders private", async () => {
  const plans = Object.fromEntries(["attacker", "defender"].map(role => [role, G.createPlan("ghost-screen", role)]));
  const duel = await G.beginDuel(plans), a = duel.observe("attacker"), d = duel.observe("defender");
  assert.ok(a.own.every(s => s.team === "enemy") && d.own.every(s => s.team === "friendly"));
  assert.ok(a.contacts.every(q => a.own.some(s => s.id === q.ownerId)));
  assert.throws(() => duel.validateOrders("attacker", { [d.own[0].id]: d.own[0].orders }), /own|purchased/);
  const order = structuredClone(a.own[0].orders);
  order.sensor.mode = "track"; order.sensor.targetId = d.own[0].id;
  assert.throws(() => duel.validateOrders("attacker", { [a.own[0].id]: order }), /delivered contact/);
  assert.deepEqual(duel.observe("defender"), d);
  assert.throws(() => duel.observe("spectator"), /attacker or defender/);
});

test("AI protocol seals both phases, rejects unauthorized actions, saves compact inputs and replays", async () => {
  const h = await harness();
  try {
    const help = await h.help();
    assert.equal(help.protocolVersion, 1); assert.ok(help.groups.sensor.moduleIds);
    const match = await h.create({ scenarioId: "ghost-screen" });
    assert.equal((await h.call(match, "intruder")).status, 403);
    const a = (await h.call(match, "attacker")).data, d = (await h.call(match, "defender")).data;
    assert.equal(a.observation, null); assert.ok(a.plan.ships.every(s => s.id.startsWith("attacker-")));
    assert.ok(!JSON.stringify(a).includes("defender-1"));
    assert.equal((await h.call(match, "attacker", "orders")).status, 409);
    const missingPhase = await h.call(match, "attacker", "validate");
    assert.equal(missingPhase.status, 400); assert.match(missingPhase.data.error, /requires phase/);
    const missingHeading = structuredClone(a.plan); delete missingHeading.ships[0].orders.shield.heading;
    const badShape = await h.call(match, "attacker", "validate", { phase: "planning", plan: missingHeading });
    assert.equal(badShape.status, 400); assert.match(badShape.data.error, /shield.heading/);
    const bad = structuredClone(a.plan); bad.ships[0].modules.laser = 8;
    assert.equal((await h.call(match, "attacker", "validate", { phase: "planning", plan: bad })).status, 400);
    assert.equal((await h.call(match, "attacker", "plan", { plan: d.plan })).status, 400);
    assert.equal((await h.call(match, "attacker", "plan", { reason: "private attacker strategy" })).status, 200);
    const privateState = (await h.call(match, "defender")).data;
    assert.ok(!JSON.stringify(privateState).includes("private attacker strategy"));
    assert.equal(privateState.observation, null);
    assert.equal((await h.call(match, "attacker", "plan", { reason: "changed" })).status, 409);
    assert.equal((await h.call(match, "attacker", "plan", { reason: "private attacker strategy" })).status, 200);
    const recon = await h.call(match, "defender", "plan");
    assert.equal(recon.data.phase, "orders");
    assert.equal(recon.data.observation.time, 8);
    const id = a.plan.ships[0].id;
    assert.equal((await h.call(match, "attacker", "orders", { orders: { "defender-1": {} } })).status, 400);
    assert.equal((await h.call(match, "attacker", "orders", { orders: { [id]: { sensor: { mode: "track", targetId: "unseen" } } } })).status, 400);
    assert.equal((await h.call(match, "attacker", "orders", { orders: { [id]: { laser: { schedule: "bad" } } } })).status, 400);
    const preview = await h.call(match, "attacker", "preview", { orders: { [id]: { navigation: { mode: "coast" } } } });
    assert.equal(preview.status, 200); assert.ok(preview.data.own.every(s => s.id.startsWith("attacker-")));
    assert.ok(preview.data.paths.length);
    assert.equal(preview.data.previewEndTime, 120);
    for (const trajectory of preview.data.paths) {
      assert.ok(trajectory.collision || trajectory.points.at(-1).time === 120);
      assert.ok(trajectory.points.every(p => ["x", "y", "vx", "vy", "time"].every(k => Number.isFinite(p[k]))));
    }
    assert.match(preview.data.boundsMeaning, /Display framing/);
    assert.ok(preview.data.previewLimitations.some(text => /reserves/.test(text)));
    assert.equal((await h.call(match, "attacker", "orders")).data.phase, "orders");
    const defenderStillPrivate = (await h.call(match, "defender")).data;
    assert.equal(defenderStillPrivate.lockedOrders, null);
    const finished = await h.call(match, "defender", "orders");
    assert.equal(finished.status, 200, JSON.stringify(finished.data));
    assert.equal(finished.data.phase, "complete");
    const saved = JSON.parse(await fs.readFile(match.logPath, "utf8"));
    assert.equal(saved.schemaVersion, 2);
    assert.ok((await fs.stat(match.logPath)).size < 256000, "inputs and final views, not megabytes of diagnostics");
    assert.equal(saved.auth.attacker.includes(match.players.attacker.token), false);
    assert.equal((await h.call(match, "defender", "orders")).data.phase, "complete", "lost acknowledgements can be retried");
    await h.restart();
    const restored = (await h.call(match, "attacker")).data;
    assert.equal(restored.phase, "complete", "completed records survive restart");
    assert.deepEqual(restored.result.summary, finished.data.result.summary);
  } finally { await h.close(); }
});

test("parallel matches, builtin opponents and partially committed matches remain isolated across restart", async () => {
  const h = await harness();
  try {
    const [a, b] = await Promise.all([
      h.create({ scenarioId: "shield-break", players: { attacker: "external", defender: "builtin" } }),
      h.create({ scenarioId: "crossing-watch" }),
    ]);
    assert.equal((await h.call(b, "attacker")).data.phase, "planning");
    await h.call(b, "attacker", "plan"); await h.call(b, "defender", "plan"); await h.call(b, "attacker", "orders");
    await h.restart();
    const [restored, other] = await Promise.all([h.call(b, "defender"), h.call(a, "attacker", "plan")]);
    assert.equal(restored.data.phase, "orders");
    assert.equal(other.data.phase, "orders");
    assert.ok(restored.data.observation.own.every(s => s.id.startsWith("defender-")));
    assert.equal((await h.call(a, "defender", "orders")).status, 409);
    const complete = await Promise.all([h.call(a, "attacker", "orders"), h.call(b, "defender", "orders")]);
    assert.ok(complete.every(r => r.status === 200 && r.data.phase === "complete"));
    await h.restart();
    for (const m of [a, b]) assert.equal((await h.call(m, "attacker")).data.phase, "complete");
  } finally { await h.close(); }
});

test("the actual concurrent-match cap is enforced and cancellation releases capacity without awarding a win", async () => {
  const h = await harness();
  try {
    const created = await Promise.all(Array.from({ length: 17 }, () => h.createStatus()));
    assert.equal(created.filter(r => r.status === 201).length, 16);
    assert.equal(created.filter(r => r.status === 429).length, 1);
    const match = created.find(r => r.status === 201).data, body = { reason: "Opponent unavailable in this test." };
    assert.equal((await h.call(match, "attacker", "cancel", {})).status, 400);
    const cancelled = await h.call(match, "attacker", "cancel", body);
    assert.equal(cancelled.data.phase, "cancelled"); assert.equal(cancelled.data.result, null);
    assert.equal((await h.call(match, "attacker", "cancel", body)).status, 200);
    await h.restart();
    assert.equal((await h.call(match, "attacker")).data.phase, "cancelled");
    assert.equal((await h.createStatus()).status, 201);
  } finally { await h.close(); }
});
