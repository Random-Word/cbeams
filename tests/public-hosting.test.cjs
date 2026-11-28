"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { FONTS } = require("../font-assets.cjs");
const game = require("../game-model.js");

const publicOrigin = "https://play.example.test", publicHost = "play.example.test", mount = "/cbeams";
const humans = { controllers: { a: "external", b: "external" } };
const admin = token => ({ "X-Cbeams-Token": token });
const player = token => ({ Authorization: `Bearer ${token}` });

async function serve(t, options = {}) {
  const dir = path.join(".test-work", `public-hosting-${randomUUID()}`);
  const logDir = path.resolve(dir, "logs");
  await fs.mkdir(dir, { recursive: true });
  let server;
  t.after(async () => {
    try { if (server?.listening) await server.shutdown(); }
    finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  server = createGameServer({ logDir, liveReplay: false, ...options });
  server.listen(0);
  await once(server, "listening");
  const { port, address } = server.address();
  function request(url, { headers, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: address, port, path: url, method: body === undefined ? "GET" : "POST",
        headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers } }, res => {
        const chunks = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const bytes = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, bytes, text: bytes.toString("utf8"),
            json: () => JSON.parse(bytes.toString("utf8")) });
        });
      });
      req.on("error", reject);
      req.setTimeout(5000, () => req.destroy(new Error(`Timed out requesting ${url}`)));
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  return { server, request, port, logDir, address };
}

function buildOf(response) {
  assert.equal(response.status, 200);
  return JSON.parse(response.text.match(/window\.CBEAMS_BUILD=(\{[^<]+\});<\/script>/)[1]);
}

test("hosting options reject anything other than an HTTP origin and a safe URL mount", () => {
  for (const publicOrigin of ["ftp://play.example.test", "//play.example.test", "https://play.example.test/path",
    "https://play.example.test/path/..", "https://play.example.test?", "https://play.example.test#",
    "https://user@play.example.test", "https://play.example.test:65536"])
    assert.throws(() => createGameServer({ publicOrigin }), /publicOrigin/);
  for (const basePath of ["/cbeams/..", "/a%2fb", "/cbeams?x", "/bad path", "/\\other"])
    assert.throws(() => createGameServer({ basePath }), /basePath/);
  assert.throws(() => createGameServer({ host: "" }), /host/);
});

test("public Relic Run works with both pass-through and stripped reverse-proxy paths", async t => {
  const { server, request } = await serve(t, { publicOrigin: "HTTPS://PLAY.EXAMPLE.TEST:443/", basePath: "cbeams/" });
  const headers = { Host: publicHost, Origin: publicOrigin };
  const landing = await request(`${mount}/`, { headers });
  const build = buildOf(landing);
  assert.deepEqual(build, { id: build.id, shortId: build.id.slice(0, 12), token: build.token, basePath: mount, publicHosted: true });
  assert.match(build.token, /^[a-f0-9]{64}$/);
  assert.notEqual(build.token, server.operatorToken);
  assert.ok(!landing.text.includes(server.operatorToken));
  assert.doesNotMatch(landing.text, /"logDir":|"operatorToken":/);
  assert.match(landing.text, /data-instrument="system"/);
  assert.ok(landing.text.includes(`src="${mount}/build/${build.id}/system.js"`));
  assert.ok(landing.text.includes(`href="${mount}/replays.html"`));
  assert.ok(landing.text.includes(`href="${mount}/spec.html#fleet-setup"`));
  assert.match(landing.text, /id="copyOpponentLink"[^>]+hidden/);
  assert.equal((await request("/", { headers })).text, landing.text);
  assert.equal((await request(`${mount}ish/`, { headers })).status, 404);
  const css = await request(`${mount}/build/${build.id}/tactical-ui.css`, { headers });
  assert.equal(css.status, 200);
  assert.ok(css.text.includes(`url("${mount}/fonts/${FONTS[0]}")`));
  const font = await request(`${mount}/fonts/${FONTS[0]}`, { headers });
  assert.equal(font.status, 200);
  assert.equal(font.headers["content-type"], "font/woff2");
  assert.equal(font.bytes.toString("ascii", 0, 4), "wOF2");
});

test("public mode rejects wrong Hosts and cross-site Origins while accepting loopback proxy Hosts", async t => {
  const { request, port } = await serve(t, { publicOrigin, basePath: mount });
  const url = `${mount}/system.html`;
  assert.equal((await request(url, { headers: { Host: "wrong.example.test", Origin: publicOrigin } })).status, 403);
  for (const Origin of ["https://wrong.example.test", `http://${publicHost}`, "null"])
    assert.equal((await request(url, { headers: { Host: publicHost, Origin } })).status, 403);
  assert.equal((await request(url, { headers: { Host: `localhost:${port}`, Origin: publicOrigin } })).status, 200);
  assert.equal((await request(url, { headers: { Host: publicHost, Origin: `http://127.0.0.1:${port}` } })).status, 200);
});

test("the public setup can launch Ember Watch without exposing a director credential", async t => {
  const { request } = await serve(t, { publicOrigin, basePath: mount });
  const origin = { Host: publicHost, Origin: publicOrigin };
  const { token } = buildOf(await request(`${mount}/`, { headers: origin }));
  const headers = { ...origin, ...admin(token) }, preset = "relic-tutorial-v1";
  const route = `${mount}/api/system/matches`;
  const rejected = await request(route, { headers, body: { preset, victoryTarget: 2 } });
  assert.equal(rejected.status, 400);
  const created = await request(route, { headers, body: { preset } });
  assert.equal(created.status, 201, created.text);
  const { matchId, players, logPath } = created.json();
  assert.deepEqual(Object.keys(players), ["a"]);
  assert.equal(logPath, undefined);
  const observed = await request(`${route}/${matchId}`, { headers: { ...origin, ...player(players.a.token) } });
  assert.equal(observed.status, 200);
  assert.equal(observed.json().preset, preset);
  assert.equal(observed.json().readiness.b, true);
});

test("hosted browser creation and player credentials do not grant operator access", async t => {
  const dir = path.join(".test-work", `public-workshop-${randomUUID()}`);
  const { server, request, port } = await serve(t, { publicOrigin, basePath: mount, liveReplay: true,
    patterns: { localWorkshop: true, profiles: [{ directory: dir, workshopCapability: randomUUID() }] } });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const origin = { Host: publicHost, Origin: publicOrigin };
  const { token } = buildOf(await request(`${mount}/`, { headers: origin }));
  const browser = { ...origin, ...admin(token) };
  const operator = { ...origin, ...admin(server.operatorToken) };
  const created = await request(`${mount}/api/system/matches`, { headers: browser, body: humans });
  assert.equal(created.status, 201, created.text);
  const { matchId, players } = created.json();
  assert.ok(!("logPath" in created.json()));
  const route = `${mount}/api/system/matches/${matchId}`;
  for (const side of ["a", "b"]) {
    const observed = await request(route, { headers: { ...origin, ...player(players[side].token) } });
    assert.equal(observed.status, 200, observed.text);
    assert.equal(observed.json().side, side);
  }
  assert.equal((await request(route, { headers: { ...origin, ...player(token) } })).status, 403);
  assert.equal((await request(`${route}/opponent`, { headers: { ...browser, ...player(players.a.token) },
    body: { action: "retry" } })).status, 403);
  assert.equal((await request(`${mount}/api/system/matches`, { headers: browser,
    body: { controllers: { a: "external", b: "ai" } } })).status, 403);
  assert.equal((await request(`${mount}/api/ai/matches`, { headers: browser, body: {} })).status, 403);
  const workshop = await request(`${mount}/api/patterns/local`, { headers: { Host: `127.0.0.1:${port}`,
    "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "same-origin", "Sec-Fetch-Dest": "empty", ...admin(token) } });
  assert.equal(workshop.status, 403);
  await server.waitForLiveReplay();
  const replay = `${mount}/api/replays/${matchId}`;
  const active = await request(replay, { headers: operator });
  assert.equal(active.status, 200);
  assert.equal(active.json().index.completed, false);
  assert.equal((await request(replay, { headers: browser })).status, 403);
  assert.equal((await request(`${replay}/chunks/truth/0`, { headers: browser })).status, 403);
  assert.equal((await request(`${replay}/generate`, { headers: browser, body: {} })).status, 403);
  assert.equal((await request(`${replay}/cancel`, { headers: browser, body: {} })).status, 403);
  const conceded = await request(`${route}/concede`, { headers: { ...origin, ...player(players.a.token) },
    body: { phase: "deployment", turn: 0 } });
  assert.equal(conceded.status, 200, conceded.text);
  await server.waitForLiveReplay();
  const stopped = await request(replay, { headers: origin });
  assert.equal(stopped.status, 200);
  assert.equal(stopped.json().index.completed, true);
});

test("hosted tactical recording writes are scoped to the new recording", async t => {
  const { request } = await serve(t, { publicOrigin, basePath: mount });
  const origin = { Host: publicHost, Origin: publicOrigin };
  const build = buildOf(await request(`${mount}/game.html`, { headers: origin }));
  const browser = { ...origin, ...admin(build.token) };
  const input = { buildId: build.id, plan: game.createPlan(game.scenarios[0].id, "attacker") };
  const created = await request(`${mount}/api/matches`, { headers: browser, body: input });
  const other = await request(`${mount}/api/matches`, { headers: browser, body: input });
  assert.equal(other.status, 201, other.text);
  assert.equal(created.status, 201, created.text);
  const { id, token, ...extra } = created.json();
  assert.deepEqual(extra, { phase: "recon" });
  const route = `${mount}/api/matches/${id}`, body = { buildId: build.id, phase: "executing", orders: {} };
  assert.equal((await request(route, { headers: browser, body })).status, 403);
  assert.equal((await request(route, { headers: { ...origin, ...admin(other.json().token) }, body })).status, 403);
  const saved = await request(route, { headers: { ...origin, ...admin(token) }, body });
  assert.deepEqual(saved.json(), { id, phase: "executing" });
  assert.equal(saved.status, 200);
});

test("default localhost binds loopback and keeps the original build and authorization", async t => {
  const { server, request, logDir, address, port } = await serve(t);
  assert.equal(address, "127.0.0.1");
  const landing = await request("/");
  const build = buildOf(landing);
  assert.deepEqual(build, { id: build.id, shortId: build.id.slice(0, 12), token: server.operatorToken, logDir });
  assert.ok(landing.text.includes(`src="/build/${build.id}/game.js"`));
  assert.doesNotMatch(landing.text, /\/cbeams\/build\//);
  const headers = { Host: `localhost:${port}`, Origin: `http://localhost:${port}`, ...admin(build.token) };
  assert.equal((await request("/api/system/matches", { headers, body: humans })).status, 201);
  assert.equal((await request("/api/system/matches", { headers: { ...headers, Origin: publicOrigin }, body: humans })).status, 403);
  assert.equal((await request("/", { headers: { Host: publicHost } })).status, 403);
});
