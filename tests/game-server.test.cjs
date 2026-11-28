"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createGameServer, ASSETS } = require("../game-server.cjs");

test("the server forwards explicit officer budget configuration for validation", () => {
  assert.throws(() => createGameServer({ officerWorkBudget: null, devFlags: { experiment: true } }),
    "an explicit null budget must not silently become an omitted configuration");
});

test("versioned localhost matches persist inputs and serve the current build", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-server-test-"));
  let server;
  try {
    for (const name of ASSETS) await fs.copyFile(path.resolve(__dirname, "..", name), path.join(root, name));
    server = createGameServer({ root });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const html = await (await fetch(origin)).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    assert.match(build.id, /^[a-f0-9]{64}$/);
    assert.ok(html.includes(`/build/${build.id}/game-recording.js`));
    const guide = await fetch(`${origin}/spec.html`);
    assert.equal(guide.status, 200);
    assert.match(await guide.text(), /player-guide/);
    for (const name of ["play-state.js", "play-commands.js", "json-snapshot.js"]) {
      const shared = await fetch(`${origin}/build/${build.id}/${name}`);
      assert.equal(shared.status, 200);
      assert.equal(await shared.text(), await fs.readFile(path.join(root, name), "utf8"));
    }
    const oldScript = await (await fetch(`${origin}/build/${build.id}/game.js`)).text();
    await fs.appendFile(path.join(root, "game.js"), "\n// another build\n");
    const next = JSON.parse((await (await fetch(origin)).text()).match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    assert.notEqual(next.id, build.id);
    assert.equal(await (await fetch(`${origin}/build/${build.id}/game.js`)).text(), oldScript);
    const headers = { "Content-Type": "application/json", "X-Cbeams-Token": build.token };
    const post = (route, data, extra = {}) => fetch(origin + route, { method: "POST", headers: { ...headers, ...extra },
      body: JSON.stringify({ ...data, buildId: build.id }) });
    assert.equal((await post("/api/matches", {}, { "X-Cbeams-Token": "" })).status, 403);
    assert.equal((await post("/api/matches", {}, { Origin: "https://example.com" })).status, 403);
    assert.equal((await fetch(origin + "/match-logs/builds/" + build.id + "/manifest.json")).status, 404);
    const game = require(path.join(root, "game-model.js"));
    const plan = game.createPlan("crossing-watch", "attacker");
    const created = await post("/api/matches", { plan });
    assert.equal(created.status, 201);
    const saved = await created.json();
    assert.deepEqual(JSON.parse(await fs.readFile(saved.path, "utf8")).plan, plan);
    const { encounter } = await game.begin(plan);
    const orders = Object.fromEntries(plan.ships.map(s => [s.id, s.orders]));
    const route = `/api/matches/${saved.id}`;
    assert.equal((await post(route, { phase: "executing", orders })).status, 200);
    assert.equal((await post(route, { phase: "executing", orders })).status, 200, "lost acknowledgements can be retried");
    const result = await game.resolve(encounter, orders, { includeDiagnostics: true });
    const record = { summary: result.summary, diagnostics: result.diagnostics, debriefFire: result.debriefFire,
      laserTargets: result.laserTargets, debriefEvents: result.debriefEvents };
    assert.equal((await post(route, { phase: "complete", result: record })).status, 200);
    assert.equal((await post(route, { phase: "complete", result: record })).status, 200);
    assert.equal((await post(route, { phase: "executing", orders: {} })).status, 409, "completed history cannot be overwritten");
    assert.deepEqual(JSON.parse(await fs.readFile(saved.path, "utf8")).result.summary, result.summary);
    assert.ok(result.debriefFire.some(f => f.team === "friendly" && f.shots > 1));
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
});
