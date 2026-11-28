"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
test("background standard orders acknowledge durable seals, serve accepted views and drain before host close", async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "background-resolution-"));
  const restartDir = await fs.mkdtemp(path.join(root, "background-restart-"));
  const server = createGameServer({ logDir: dir, backgroundResolution: true, liveReplay: false });
  let release, originalAdvance, game, restarted;
  const gate = new Promise(resolve => { release = resolve; });
  t.after(async () => {
    release(); if (game) game.advance = originalAdvance;
    await server.shutdown(); await restarted?.shutdown();
    await fs.rm(dir, { recursive: true, force: true }); await fs.rm(restartDir, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const made = await (await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
    body: JSON.stringify({ scenario: "skirmish-v2", seed: 1573, budget: 25,
      controllers: { a: "external", b: "external" } }) })).json();
  const call = async (side, action = "", body, base = url) => {
    const response = await fetch(base + `/api/system/matches/${made.matchId}` + (action ? "/" + action : ""), {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000) });
    return { status: response.status, value: await response.json() };
  };
  for (const side of ["a", "b"]) {
    const own = (await call(side)).value;
    assert.equal((await call(side, "deploy", { plan: own.plan })).status, 200);
  }
  game = require("../system-model.js");
  originalAdvance = game.advance;
  let entered;
  const running = new Promise(resolve => { entered = resolve; });
  game.advance = async (...args) => { entered(); await gate; return originalAdvance(...args); };
  let boundary;
  for (const side of ["a", "b"]) {
    const own = (await call(side)).value;
    boundary = own;
    const sealed = await call(side, "orders", { turn: own.turn, command: { duration: 60,
      continue: own.own.filter(s => s.alive).map(s => s.id) } });
    assert.equal(sealed.status, 200);
    if (side === "b") assert.equal(sealed.value.resolving, true);
  }
  await running;
  const saved = await require("../match-storage.cjs").readMatch(made.logPath);
  assert.equal(saved.resolutionPolicy, "background-v1"); assert.equal(saved.resolutionPending, true);
  assert.equal(saved.history.filter(h => h.phase === "orders").length, 2);
  const accepted = (await call("a")).value;
  assert.equal(accepted.time, boundary.time); assert.equal(accepted.turn, boundary.turn);
  assert.equal(accepted.resolving, true);
  assert.equal((await call("a", "concede", { phase: "planning", turn: boundary.turn })).status, 409);
  // In-flight atomic-write temporaries can be renamed away mid-copy; a crashed disk never commits them.
  await fs.cp(dir, restartDir, { recursive: true, filter: src => !src.endsWith(".tmp") });
  // The copy stands in for a crashed host's disk; its owner lock names this live process.
  await fs.rm(path.join(restartDir, "saves", made.matchId, "process.lock"));
  game.advance = originalAdvance;
  restarted = createGameServer({ logDir: restartDir });
  await new Promise(resolve => restarted.listen(0, "127.0.0.1", resolve));
  const restartUrl = `http://127.0.0.1:${restarted.address().port}`;
  let restored;
  const loadDeadline = Date.now() + 10000;
  do {
    const response = await call("a", "", undefined, restartUrl);
    restored = response.value;
    if (response.status !== 503) break;
    assert.equal(restored.code, "MATCH_LOADING");
    await new Promise(resolve => setTimeout(resolve, 25));
  } while (Date.now() < loadDeadline);
  assert.equal(restored.resolving, true, "The durable policy resumes without a new host opt-in.");
  assert.equal(restored.time, boundary.time);
  const deadline = Date.now() + 10000;
  while (restored.resolving && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
    restored = (await call("a", "", undefined, restartUrl)).value;
  }
  assert.ok(!restored.resolving);
  assert.equal(restored.turn, boundary.turn + 1);
  let closed = false;
  const closing = server.shutdown().then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false, "A pending resolution cannot race recording shutdown.");
  release(); await closing;
  const done = await require("../match-storage.cjs").readMatch(made.logPath);
  assert.equal(done.resolutionPending, undefined);
  assert.ok(done.boundary.latest.revision > 1, "the completed window published a new boundary save");
  const reopened = (await call("a", "", undefined, restartUrl)).value;
  assert.ok(reopened.time > boundary.time);
});
