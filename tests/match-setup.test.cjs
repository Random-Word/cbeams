"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), Play = require("../play-state.js");
const { createGameServer } = require("../game-server.cjs");

test("new matches expose equal 125-point allowances and leave the 75-point template editable", () => {
  const w = S.create();
  for (const side of ["a", "b"]) {
    const o = S.observe(w, side);
    assert.equal(o.rules.budget, 125);
    assert.deepEqual(S.validateDeployment(w, side, o.plan), { valid: true, spent: 75, unspent: 50 });
    assert.equal(Play.briefing(Play.commander(o), { publicOnly: true }).resources.budget, 125);
  }
});

test("configured budgets bound individual hardware and aggregate costs, including smaller templates", () => {
  for (const budget of [25, 75, 125, 300]) {
    const w = S.create(1573, 12, { budget });
    for (const side of ["a", "b"]) {
      const o = S.observe(w, side);
      assert.equal(o.rules.budget, budget);
      assert.ok(S.validateDeployment(w, side, o.plan).unspent >= 0);
      const plan = structuredClone(o.plan);
      plan.ships = plan.ships.slice(0, 1);
      plan.ships[0].modules = { drive: budget };
      assert.equal(S.validateDeployment(w, side, plan).unspent, 0);
      plan.ships[0].modules.sensor = 1;
      assert.throws(() => S.validateDeployment(w, side, plan), new RegExp(`allowance is ${budget}`));
      plan.ships[0].modules = { drive: budget + 1 };
      assert.throws(() => S.validateDeployment(w, side, plan), error =>
        error.issues?.[0]?.code === "FLEET_BUDGET_EXCEEDED" && error.issues[0].allowance === budget);
    }
  }
  for (const budget of [0, 24, 126, 305, 125.5, "125"]) {
    assert.throws(() => S.create(1573, 12, { budget }), /25–300 points/);
  }
});

test("historical worlds without explicit rules still validate and publish their 75-point budget", () => {
  const w = S.create();
  delete w.rules;
  assert.equal(S.observe(w, "a").rules.budget, 75);
  const plan = S.observe(w, "a").plan;
  plan.ships[0].modules.drive++;
  assert.throws(() => S.validateDeployment(w, "a", plan), /allowance is 75/);
});

test("new gateway IDs stay stable while layer-1 rings alternate by 22.5 degrees", () => {
  const gates = S.Space.gateways(1);
  for (let ring = 0; ring < 3; ring++) {
    const nodes = gates.filter(g => g.id.split("-")[3] === String(ring))
      .sort((a, b) => ((Math.atan2(a.y, a.x) + 2 * Math.PI) % (2 * Math.PI)) -
        ((Math.atan2(b.y, b.x) + 2 * Math.PI) % (2 * Math.PI)));
    assert.equal(nodes.length, 16);
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i], b = nodes[(i + 1) % nodes.length];
      assert.notEqual(a.lower, b.lower);
      const gap = (Math.atan2(b.y, b.x) - Math.atan2(a.y, a.x) + 2 * Math.PI) % (2 * Math.PI);
      assert.ok(Math.abs(gap - Math.PI / 8) < 1e-12);
      assert.match(a.id, /^gate-[01]-[12]-[012]-[0-7]$/);
    }
  }
  for (const layer of [0, 1, 2]) {
    const nodes = S.Space.gateways(layer);
    for (let i = 0; i < nodes.length; i++) for (const b of nodes.slice(i + 1))
      assert.ok(Math.hypot(nodes[i].x - b.x, nodes[i].y - b.y) > (layer === 1 ? 25000 : 20000));
  }
  const a = S.observe(S.create(1573, 1), "a"), b = S.observe(S.create(1573, 2), "a");
  assert.deepEqual(a.gateways, b.gateways);
  assert.deepEqual(a.bodies, b.bodies);
  assert.deepEqual(a.arrival, b.arrival);
});

test("configured execution windows stay independent of integration mode", () => {
  const w = S.create(1573, 12, { executionWindow: 300 });
  assert.equal(S.commandLimits(w).defaultDuration, 300);
  assert.equal(S.commandLimits(w).maxDuration, 300);
  w.mode = "tactical";
  assert.equal(S.commandLimits(w).defaultDuration, 300);
  assert.equal(S.commandLimits(w).maxDuration, 300);
  for (const executionWindow of [0, 29, 30, 31, 3601, "300"])
    assert.throws(() => S.create(1573, 12, { executionWindow }), /60–3600 seconds/);
  assert.throws(() => S.create(1573, 12, { decisionCadence: "fixed-planning", executionWindow: 300 }), /standard/);
  assert.equal(S.commandLimits(S.create(1573, 12, { decisionCadence: "fixed-planning" })).defaultDuration, 600);
});

async function serverAt(options) {
  const server = createGameServer(options);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  return { server, url, make: async body => {
    const response = await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token }, body: JSON.stringify(body) });
    return { status: response.status, value: await response.json() };
  } };
}
const stop = server => server.shutdown();
// Cold hosts load archives off-thread and answer reads with 503 MATCH_LOADING
// until the verified boundary is ready; read-only GETs retry.
async function read(url, token) {
  for (const deadline = Date.now() + 20000; ;) {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }), value = await response.json();
    if (response.status !== 503 || value.code !== "MATCH_LOADING" || Date.now() >= deadline) return value;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test("creation API records configured rules, rejects invalid choices and resumes them after restart", async () => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".match-setup-"));
  let host;
  try {
    host = await serverAt({ logDir: dir });
    for (const options of [{ budget: 126 }, { budget: 20 }, { executionWindow: 31 }, { relicCount: 2, victoryTarget: 3 }])
      assert.equal((await host.make(options)).status, 400);
    const short = await host.make({ executionWindow: 30 });
    assert.equal(short.status, 400);
    assert.match(JSON.stringify(short.value), new RegExp(`${S.RULES.minimumCommanderWindow}–3600 seconds`));
    const made = await host.make({ budget: 150, executionWindow: 300, relicCount: 2, victoryTarget: 1,
      arrivalScenario: "fold-arrival", controllers: { a: "external", b: "external" } });
    assert.equal(made.status, 201);
    const get = side => read(`${host.url}/api/system/matches/${made.value.matchId}`, made.value.players[side].token);
    const a = await get("a"), b = await get("b");
    assert.equal(a.rules.budget, 150); assert.equal(b.rules.budget, 150);
    assert.equal(a.commandLimits.maxDuration, 300);
    assert.deepEqual(a.objectives, { total: 2, target: 1, score: { a: 0, b: 0 } });
    await stop(host.server); host = await serverAt({ logDir: dir });
    const resumed = await get("a");
    assert.equal(resumed.rules.budget, 150); assert.equal(resumed.commandLimits.maxDuration, 300);
    assert.deepEqual(resumed.objectives, a.objectives);
  } finally { if (host) await stop(host.server); await fs.rm(dir, { recursive: true, force: true }); }
});

