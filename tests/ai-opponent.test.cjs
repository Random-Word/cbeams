"use strict";
const { launch: launchBrowser } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process"), { EventEmitter } = require("node:events");
const { createGameServer } = require("../game-server.cjs");
const AI = require("../system-ai-opponent.cjs"), M = require("../system-acp-match.cjs"), P = require("../system-acp-player.cjs");
const { atomicJSON, readJSON } = require("../durable-store.cjs");
const available = async () => ({ available: true, provider: "sdk", models: AI.models, reason: "" });
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
async function wait(check) {
  for (let i = 0; i < 600; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 25)); }
  assert.fail("Condition did not become true");
}
async function fixture(t, aiOpponent = { probe: async () => ({ available: false, reason: "Runtime unavailable." }) }) {
  const dir = path.resolve(".test-work", "ai-opponent-" + randomUUID());
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir, aiOpponent });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text(), build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  t.after(async () => { await server.shutdown(); await fs.rm(dir, { recursive: true, force: true }); });
  const create = data => fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token }, body: JSON.stringify(data) });
  return { dir, url, server, create, build, html,
    observe: (game, action = "") => fetch(`${url}/api/system/matches/${game.matchId}${action ? "/" + action : ""}`,
      { headers: { Authorization: `Bearer ${game.players.a.token}` } }) };
}
test("AI setup restricts model IDs and AI authority to B before creating a match", async t => {
  const f = await fixture(t);
  for (const data of [
    { controllers: { a: "ai", b: "external" } },
    { controllers: { a: "heuristic", b: "ai" } },
    { controllers: { a: "external", b: "ai", c: "external" } },
    { controllers: { a: "external", b: "ai" }, aiModel: "unapproved-model" },
    { controllers: { a: "external", b: "ai" }, aiModel: "gpt-6.1-sol" },
    { controllers: { a: "external", b: "ai" }, aiModel: null },
    { controllers: { a: "external", b: "heuristic" }, aiModel: "gpt-6-luna" },
  ]) assert.equal((await f.create(data)).status, 400);
  assert.equal((await f.create({ controllers: { a: "external", b: "ai" } })).status, 503);
  assert.equal(await readJSON(path.join(f.dir, "ai-opponents", "manifest.json"), true), null);
});
test("capability checks runtime and configured authentication without creating a provider session", async t => {
  let runtimeCalls = 0, authCalls = 0;
  const result = await AI.capability({ runtime: async () => { runtimeCalls++; throw new Error("private runtime path"); },
    environment: async () => { authCalls++; throw new Error("private credential"); } });
  assert.equal(result.available, false);
  assert.match(result.reason, /SDK\/runtime.*credentials/);
  assert.equal(JSON.stringify(result).includes("private"), false);
  assert.equal(runtimeCalls, 1); assert.equal(authCalls, 1);
  const f = await fixture(t, { probe: async () => result });
  const publicConfig = await (await fetch(f.url + "/api/system")).json();
  assert.deepEqual(publicConfig.aiOpponent, result);
  const setup = f.html.match(/<select id="opponentModel"[^>]*>([\s\S]*?)<\/select>/)[1];
  const offered = ["gpt-6-luna", "gpt-6.2-sol", "claude-sonnet-5.5"];
  assert.deepEqual(publicConfig.aiOpponent.models.map(model => model.id), offered);
  assert.deepEqual([...setup.matchAll(/<option value="([^"]+)"/g)].map(match => match[1]), offered);
  assert.match(publicConfig.commands.create, /timeLimit.*AI commander/);
  assert.match(publicConfig.commands.create, /gpt-6\.2-sol/);
  assert.doesNotMatch(publicConfig.commands.create, /No model-opponent creation API/);
  const onCheckout = AI.createOpponents({ logDir: path.resolve("match-logs") });
  assert.match((await onCheckout.capability()).reason, /outside the source checkout/);
  await onCheckout.close();
});
test("restoring a saved Sol 6.1 opponent launches its recorded model without revalidating it as a new choice", async t => {
  const logDir = path.resolve(".test-work", "ai-restore-" + randomUUID()), id = randomUUID();
  const dir = path.join(logDir, "ai-opponents", id), credential = path.join(dir, "b-credential.json");
  const url = "http://localhost:1234", model = "gpt-6.1-sol";
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  t.after(() => fs.rm(logDir, { recursive: true, force: true }));
  await atomicJSON(credential, { url, matchId: id, side: "b", token: "B-private" });
  await atomicJSON(path.join(dir, "launch.json"), { matchId: id, url, model, provider: "sdk" });
  await M.initialize({ dir, players: { b: credential }, model, provider: "sdk", ordinary: true });

  let launched;
  const opponents = AI.createOpponents({ logDir, probe: available, supervisorOptions: { tickMs: 1,
    launch(_command, args) {
      launched = args.at(-1);
      const child = new EventEmitter();
      child.kill = () => queueMicrotask(() => child.emit("exit", 0, null));
      return child;
    } } });
  try {
    await opponents.restore(url);
    await wait(() => launched);
    assert.equal(launched, path.join(dir, "b"));
    assert.equal((await P.status(launched)).model, model);
    const health = await opponents.publicStatus(id);
    assert.equal(health.model, model);
    assert.equal(health.name, "Sol 6.1");
    assert.equal((await opponents.capability()).models.some(choice => choice.id === model), false);
  } finally { await opponents.close(); }
});
test("ordinary B-only supervisor restarts unexpected exits and stops owned children without changing authority or deadlines", async t => {
  const dir = path.resolve(".test-work", "ai-supervisor-" + randomUUID()), credential = path.join(dir, "own.json");
  await fs.mkdir(dir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await atomicJSON(credential, { url: "http://localhost:1234", matchId: randomUUID(), side: "b", token: "B-private" });
  const supervisor = path.join(dir, "controller");
  await M.initialize({ dir: supervisor, players: { b: credential }, model: "gpt-6-luna", provider: "sdk", ordinary: true });
  let clock = 1000, child, starts = 0, kills = 0;
  const stop = new AbortController();
  const status = await M.supervise(supervisor, { signal: stop.signal, tickMs: 1, now: () => clock += 500,
    launch(command, args) {
      assert.equal(path.basename(args.at(-1)), "b");
      child = new EventEmitter(); child.pid = 9999999;
      child.kill = signal => { kills++; queueMicrotask(() => child.emit("exit", 0, signal)); };
      return child;
    }, async onEvent(event) {
      if (event.type === "controller-exit") clock += 2000;
      if (event.type === "controller-start") {
        if (++starts === 1) child.emit("exit", 1, null);
        else stop.abort();
      }
    } });
  assert.equal(starts, 2); assert.equal(kills, 1);
  assert.equal(status.phase, "stopped");
  assert.deepEqual(Object.keys(status.players), ["b"]);
  assert.equal(status.players.b.control.playDeadline, null);
  assert.equal(status.players.b.control.debriefDeadline, null);
  assert.equal((await readJSON(path.join(supervisor, "b", "player.json"))).token, "B-private");
  assert.equal(JSON.stringify(status.events).includes("B-private"), false);
});
test("ordinary completed opponents need no experiment debrief, while experiments still require their proof", async t => {
  const dir = path.resolve(".test-work", "ai-completion-" + randomUUID()), id = randomUUID();
  await fs.mkdir(path.join(dir, "ai-opponents", id), { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await atomicJSON(path.join(dir, "ai-opponents", id, "launch.json"), { model: "gpt-6-luna" });
  let experiment = false;
  t.mock.method(M, "status", async () => ({ experiment,
    players: { b: { experiment, phase: "complete", control: { paused: false } } } }));
  const opponents = AI.createOpponents({ logDir: dir, probe: available });
  t.after(() => opponents.close());
  const ordinary = await opponents.publicStatus(id);
  assert.equal(ordinary.state, "done"); assert.equal(ordinary.retryable, false);
  assert.equal(ordinary.debriefStatus, "not_required");
  experiment = true;
  assert.notEqual((await opponents.publicStatus(id)).state, "done");
});
test("server owns only B's credential, fake persistent runtime gets shared briefing and seals; restart and shutdown drain its process", async t => {
  const children = [];
  const launch = (_command, args, options) => {
    const child = spawn(process.execPath, [path.join(__dirname, "fixtures", "ai-opponent-controller.cjs"), args.at(-1)], options);
    children.push(child); return child;
  };
  const options = { probe: available, supervisorOptions: { launch, tickMs: 25 } };
  const f = await fixture(t, options);
  const created = await f.create({ controllers: { a: "external", b: "ai" }, aiModel: "gpt-6.2-sol", timeLimit: 43200 });
  assert.equal(created.status, 201);
  const game = await created.json(), dir = path.join(f.dir, "ai-opponents", game.matchId);
  assert.deepEqual(Object.keys(game.players), ["a"]);
  const b = await readJSON(path.join(dir, "b", "player.json"));
  assert.equal(b.side, "b"); assert.notEqual(b.token, game.players.a.token);
  assert.equal(JSON.stringify(game).includes(b.token), false);
  const saved = await readJSON(path.join(f.dir, "matches", game.matchId + ".json"));
  assert.deepEqual(saved.controllers, { a: "external", b: "external" });
  assert.equal(saved.objectiveOptions.timeLimit, 43200);
  try { await wait(async () => (await P.status(path.join(dir, "b"))).metrics?.deployments === 1); }
  catch (error) {
    console.error(await fs.readFile(path.join(dir, "b", "controller.log"), "utf8"));
    console.error((await P.status(path.join(dir, "b"))).lastError);
    throw error;
  }
  const observation = await (await f.observe(game)).json();
  assert.equal(observation.readiness.b, true);
  assert.equal(observation.timeLimit, 43200);
  const deployed = await fetch(`${f.url}/api/system/matches/${game.matchId}/deploy`, { method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${game.players.a.token}` },
    body: JSON.stringify({ plan: observation.plan }) });
  assert.equal(deployed.status, 200);
  await wait(async () => (await P.status(path.join(dir, "b"))).metrics?.decisions >= 1);
  assert.match(await fs.readFile(path.join(dir, "b", "controller.log"), "utf8"), /shared briefing verified/);
  assert.match(await fs.readFile(path.join(dir, "b", "controller.log"), "utf8"), /time-limit briefing verified: 43200/);
  const playerState = await readJSON(path.join(dir, "b", "state.json"));
  await atomicJSON(path.join(dir, "b", "state.json"), { ...playerState,
    lastError: { code: "CAPTAIN_CONFIGURATION", message: "PRIVATE B STRATEGY", diagnostic: { category: "authentication" } },
    draft: { private: "PRIVATE B DRAFT" } });
  const health = await (await f.observe(game, "opponent")).json();
  assert.equal(health.model, "gpt-6.2-sol"); assert.equal(health.sealed, true);
  for (const response of [health, await (await f.observe(game)).json()]) {
    const json = JSON.stringify(response);
    for (const secret of [b.token, "PRIVATE B STRATEGY", "PRIVATE B DRAFT", game.players.a.token])
      assert.equal(json.includes(secret), false);
  }
  assert.equal((await fetch(`${f.url}/api/system/matches/${game.matchId}/opponent`,
    { headers: { Authorization: `Bearer ${b.token}` } })).status, 403);
  assert.equal((await fetch(`${f.url}/api/system/matches/${game.matchId}/opponent`, { method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${game.players.a.token}` },
    body: JSON.stringify({ action: "retry" }) })).status, 403);
  await f.server.shutdown();
  assert.equal(children.length, 1); assert.notEqual(children[0].exitCode ?? children[0].signalCode, null);
  assert.throws(() => process.kill(children[0].pid, 0), { code: "ESRCH" });
  await atomicJSON(path.join(dir, "b", "state.json"), playerState);
  const restarted = createGameServer({ logDir: f.dir, aiOpponent: options });
  t.after(() => restarted.shutdown());
  await new Promise(resolve => restarted.listen(Number(new URL(f.url).port), "127.0.0.1", resolve));
  await restarted.aiOpponentsReady;
  await wait(() => children.length === 2);
  assert.deepEqual(await readJSON(path.join(dir, "b", "player.json")), b);
  await restarted.shutdown();
  assert.throws(() => process.kill(children[1].pid, 0), { code: "ESRCH" });
  const moved = createGameServer({ logDir: f.dir, aiOpponent: options });
  t.after(() => moved.shutdown());
  await new Promise(resolve => moved.listen(0, "127.0.0.1", resolve));
  await moved.aiOpponentsReady;
  let movedHealth;
  await wait(async () => {
    const response = await fetch(`http://127.0.0.1:${moved.address().port}/api/system/matches/${game.matchId}/opponent`,
      { headers: { Authorization: `Bearer ${game.players.a.token}` } });
    const value = await response.json();
    if (response.status === 503 && value.code === "MATCH_LOADING") return false;
    assert.equal(response.status, 200, JSON.stringify(value)); movedHealth = value; return true;
  });
  assert.equal(movedHealth.state, "blocked");
  assert.equal(movedHealth.retryable, false);
  assert.equal(children.length, 2, "a changed port cannot silently rewrite or launch the original credential");
  assert.deepEqual(await readJSON(path.join(dir, "b", "player.json")), b);
  await moved.shutdown();
});
test("setup enables allowed AI models, shows private-safe health and keeps unavailable reasons keyboard-accessible", { skip: !chromium }, async t => {
  const children = [];
  const f = await fixture(t, { probe: available, supervisorOptions: { tickMs: 25,
    launch() {
      const child = new EventEmitter();
      child.kill = signal => { queueMicrotask(() => child.emit("exit", 0, signal)); return true; };
      children.push(child); return child;
    } } });
  const browser = await launchBrowser({ chromium });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let payload;
  await page.route("**/api/system/matches", async route => { payload = route.request().postDataJSON(); await route.continue(); });
  const shot = async name => {
    if (!process.env.AI_OPPONENT_SHOTS) return;
    await fs.mkdir(process.env.AI_OPPONENT_SHOTS, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(process.env.AI_OPPONENT_SHOTS, name + ".png") });
  };
  await page.goto(f.url + "/system.html");
  await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
  await page.waitForFunction(() => !document.querySelector('#opponent option[value="ai"]').disabled);
  assert.equal(await page.getAttribute("#opponentModel-combobox", "aria-disabled"), "true");
  await page.locator("#opponentModel-combobox").focus();
  assert.match(await page.textContent("#instrument-tip"), /Only for AI commander/);
  await page.locator("#opponent-combobox").click();
  await page.keyboard.press("End"); await page.keyboard.press("Enter");
  assert.equal(await page.inputValue("#opponent"), "ai");
  assert.equal(await page.inputValue("#opponentModel"), "gpt-6-luna");
  await page.locator('#gameTimeLimitChoices label').filter({ hasText: "12 h" }).click();
  assert.equal(await page.getAttribute("#opponentModel-combobox", "aria-disabled"), "false");
  assert.equal(await page.locator("#opponentModelRow").evaluate(el => getComputedStyle(el).opacity), "1");
  await page.mouse.move(1900, 1000);
  await page.locator("#opponentModel-combobox").focus();
  assert.match(await page.textContent("#instrument-tip"), /lower cost/);
  assert.ok((await page.locator("#scenarioDialog").boundingBox()).height < 650);
  await shot("setup-ai-selected");
  await page.locator("#opponentModel-combobox").click();
  await page.keyboard.press("End");
  assert.match(await page.textContent("#instrument-tip"), /higher cost/);
  await page.keyboard.press("Enter");
  assert.equal(await page.inputValue("#opponentModel"), "claude-sonnet-5.5");
  await page.selectOption("#opponentModel", "gpt-6-luna");
  await page.click("#newMatch");
  await page.waitForFunction(() => window.__systemUI.state.view?.aiOpponent && !window.__systemUI.state.busy);
  assert.equal(payload.aiModel, "gpt-6-luna");
  assert.equal(payload.timeLimit, 43200);
  assert.deepEqual(payload.controllers, { a: "external", b: "ai" });
  assert.equal(await page.evaluate(() => window.__systemUI.state.opponent), null);
  assert.equal(await page.isVisible("#openOpponent"), false);
  assert.match(await page.textContent("#aiOpponentStatus"), /AI · Luna · starting/);
  const game = await page.evaluate(() => window.__systemUI.state.player);
  assert.equal(await page.isVisible("#openInviteDialog"), false);
  assert.equal((await fetch(`${f.url}/api/system/matches/${game.matchId}/invite`, { method: "POST",
    headers: { Authorization: `Bearer ${game.token}` } })).status, 400, "Player A cannot rotate an AI-owned credential");
  const controller = path.join(f.dir, "ai-opponents", game.matchId, "b");
  const b = await readJSON(path.join(controller, "player.json"));
  for (const credential of [game, b]) {
    const base = `${f.url}/api/system/matches/${game.matchId}`;
    const headers = { Authorization: `Bearer ${credential.token}`, "Content-Type": "application/json" };
    const observation = await (await fetch(base, { headers })).json(), plan = observation.plan;
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: observation.rules.budget - observation.costs.capture, capture: 1 };
    assert.equal((await fetch(base + "/deploy", { method: "POST", headers, body: JSON.stringify({ plan }) })).status, 200);
  }
  assert.equal((await fetch(`${f.url}/api/system/matches/${game.matchId}/orders`, { method: "POST",
    headers: { Authorization: `Bearer ${b.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ turn: 0, command: { duration: 900, groups: [], continue: ["b-1"] } }) })).status, 200);
  await atomicJSON(path.join(controller, "state.json"), { ...await readJSON(path.join(controller, "state.json")), phase: "waiting" });
  await page.reload();
  await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning" && !window.__systemUI.state.busy);
  await page.selectOption("#mapObject", "a-1"); await page.click("#fitSelection");
  await page.locator("#map").focus(); await page.mouse.move(1900, 1000);
  assert.equal(await page.textContent("#commitPhase"), "PLANNING");
  assert.doesNotMatch(await page.textContent("#phaseReadout"), /PLANNING|ASSEMBLY|DEPLOYMENT|SEALED/);
  assert.match(await page.textContent("#timeLimitCountdown"), /12h 0m.*left/);
  assert.match(await page.textContent("#objectiveScore"), /Extracted 0 \/ 2 · Opp 0/);
  assert.match(await page.textContent("#aiOpponentStatus"), /AI · Luna · sealed/);
  const layout = await page.evaluate(() => {
    const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
    const ids = ["phaseReadout", "timeLimitCountdown", "aiOpponentStatus", "commitPhase", "objectiveScore", "roll"];
    return { instruments: Object.fromEntries(ids.map(id => [id, rect(document.getElementById(id))])),
      verbs: [...document.querySelectorAll(".mission-verb-group")].map(el => ({
        name: el.getAttribute("aria-label"), ...rect(el), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth })),
      overflow: document.documentElement.scrollWidth > innerWidth };
  });
  assert.equal(layout.overflow, false);
  const instruments = Object.entries(layout.instruments);
  for (const [i, [id, r]] of instruments.entries()) {
    assert.ok(r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0 && r.x + r.width <= 1920 && r.y + r.height <= 1080, id);
    for (const [other, q] of instruments.slice(i + 1)) assert.ok(r.x + r.width <= q.x || q.x + q.width <= r.x ||
      r.y + r.height <= q.y || q.y + q.height <= r.y, `${id} overlaps ${other}`);
  }
  assert.ok(layout.verbs.every(r => r.scrollWidth <= r.clientWidth));
  await shot("planning-command-countdown-ai");
  if (process.env.AI_OPPONENT_SHOTS) await fs.writeFile(path.join(process.env.AI_OPPONENT_SHOTS, "command-integration-layout.json"), JSON.stringify(layout, null, 2));
  await atomicJSON(path.join(controller, "state.json"), { ...await readJSON(path.join(controller, "state.json")),
    phase: "blocked", lastError: { code: "CAPTAIN_CONFIGURATION", diagnostic: { category: "authentication" }, message: "PRIVATE ERROR" } });
  await page.waitForFunction(() => document.querySelector("#aiOpponentStatus").textContent.includes("blocked"));
  await page.locator("#aiOpponentStatus").focus();
  assert.match(await page.textContent("#instrument-tip"), /Check server log.*retry/);
  assert.equal((await page.textContent("#instrument-tip")).includes("PRIVATE ERROR"), false);
  await shot("in-game-ai-status");
  const retried = page.waitForResponse(response => response.url().endsWith("/opponent") && response.request().method() === "POST");
  await page.click("#aiOpponentStatus");
  const retryResponse = await retried;
  assert.equal(retryResponse.status(), 200, JSON.stringify(await retryResponse.json()));
  await wait(() => children.length === 2);
  assert.equal((await P.status(controller)).control.paused, false);
  await page.reload();
  await page.waitForFunction(() => window.__systemUI.state.view?.aiOpponent);
  assert.equal(await page.isVisible("#aiOpponentStatus"), true);
  assert.deepEqual(errors, []);

  const unavailable = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await unavailable.route("**/api/system", route => route.fulfill({ contentType: "application/json",
    body: JSON.stringify({ aiOpponent: { available: false, reason: "Copilot credentials are not configured; use gh auth login on the server." } }) }));
  await unavailable.goto(f.url + "/system.html");
  await unavailable.locator('#intro [data-open-dialog="scenarioDialog"]').click();
  await unavailable.waitForFunction(() => document.querySelector('#opponent option[value="ai"]').dataset.tip.includes("credentials"));
  await unavailable.locator("#opponent-combobox").focus(); await unavailable.keyboard.press("Enter");
  await unavailable.keyboard.press("End");
  assert.match(await unavailable.textContent("#instrument-tip"), /credentials.*gh auth login/);
  assert.equal(await unavailable.locator('[role="option"]').filter({ hasText: "AI commander" }).getAttribute("aria-disabled"), "true");
  if (process.env.AI_OPPONENT_SHOTS) {
    await unavailable.evaluate(() => document.fonts.ready);
    await unavailable.screenshot({ path: path.join(process.env.AI_OPPONENT_SHOTS, "setup-ai-unavailable.png") });
  }
  await unavailable.keyboard.press("ArrowUp");
  assert.equal(await unavailable.isVisible("#instrument-tip"), false, "an available choice must not retain the AI's unavailable reason");
  await unavailable.keyboard.press("End");
  await unavailable.keyboard.press("Enter");
  assert.equal(await unavailable.inputValue("#opponent"), "heuristic", "disabled choice cannot issue a launch");
  assert.equal(await unavailable.getAttribute("#opponentModel-combobox", "aria-disabled"), "true");
  await unavailable.locator("#opponentModel-combobox").focus();
  assert.match(await unavailable.textContent("#instrument-tip"), /Only for AI commander.*credentials.*gh auth login/);
});
