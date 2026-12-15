"use strict";
const { findMapObject } = require("./helpers/browser.cjs");
const { launch } = require("./helpers/browser.cjs");
const { acceptedTurn } = require("./helpers/accepted-turn.cjs");
const { acceptedReplay } = require("./helpers/accepted-replay.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("setup, public countdown, amber warning and terminal outcome work in real source-pinned play", { skip: !chromium }, async t => {
  const out = process.env.TIME_LIMIT_SHOTS;
  const dir = out ? path.join(out, "logs") : await fs.mkdtemp(path.join(__dirname, ".time-limit-ui-"));
  const server = createGameServer({ logDir: dir });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const browser = await launch({ chromium });
  t.after(async () => {
    await browser.close(); await new Promise(resolve => server.close(resolve));
    if (!out) await fs.rm(dir, { recursive: true, force: true });
  });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url + "/system.html");
  await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
  assert.equal(await page.inputValue("#objectiveVisibility"), "public-v1");
  await page.evaluate(() => document.fonts.ready);
  const shot = async name => {
    if (!out) return;
    await fs.mkdir(out, { recursive: true });
    await page.mouse.move(1900, 1000);
    await page.screenshot({ path: path.join(out, name + ".png") });
    const metrics = await page.evaluate(() => Object.fromEntries(["scenarioDialog", "status", "timeLimitCountdown", "timeLimitOutcome"]
      .filter(id => document.getElementById(id).checkVisibility()).map(id => {
        const r = document.getElementById(id).getBoundingClientRect();
        return [id, { x: r.x, y: r.y, width: r.width, height: r.height, occupiedPercent: r.width * r.height / (1920 * 1080) * 100 }];
      })));
    await fs.writeFile(path.join(out, name + "-metrics.json"), JSON.stringify(metrics, null, 2));
  };
  await page.locator('#gameTimeLimitChoices [value=""]').focus();
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
  assert.equal(await page.inputValue("#gameTimeLimit"), "43200");
  assert.match(await page.textContent("#instrument-tip"), /Simulated time/);
  await page.fill("#executionWindow", "60");
  await page.selectOption("#opponent", "external");
  const segments = await page.locator("#gameTimeLimitChoices label:visible").evaluateAll(labels => labels.map(el => {
    const r = el.getBoundingClientRect(); return { top: r.top, height: r.height, width: r.width };
  }));
  assert.equal(new Set(segments.map(r => r.top)).size, 1);
  assert.ok(segments.every(r => r.height >= 32 && r.width >= 32));
  await shot("setup-12h");
  await page.click("#newMatch");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
  const defaultRules = await page.evaluate(() => ({
    rules: window.__systemUI.state.view.rules, sites: window.__systemUI.state.view.publicRelicSites,
  }));
  assert.equal(defaultRules.rules.budget, 125);
  assert.equal(defaultRules.rules.deploymentBudgetPolicy, "exact-v1");
  assert.equal(defaultRules.sites.length, 3);
  const state = await page.evaluate(() => ({ player: window.__systemUI.state.player, opponent: window.__systemUI.state.opponent }));
  const call = async (side, action = "", data) => {
    if (data?.command && ["orders", "validate"].includes(action))
      data = { ...data, command: require("./helpers/ship-orders.cjs").continueUnchanged(await call(side), data.command) };
    const credential = side === "a" ? state.player : state.opponent;
    const response = await fetch(`${url}/api/system/matches/${credential.matchId}${action ? "/" + action : ""}`, {
      headers: { Authorization: `Bearer ${credential.token}`, "Content-Type": "application/json" },
      ...(data ? { method: "POST", body: JSON.stringify(data) } : {}) });
    const value = await response.json(); assert.equal(response.ok, true, JSON.stringify(value)); return value;
  };
  for (const side of ["a", "b"]) {
    const o = await call(side), plan = o.plan;
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: o.rules.budget - o.costs.capture, capture: 1 };
    await call(side, "deploy", { plan });
  }
  await page.reload(); await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
  assert.equal(await page.isVisible("#timeLimitCountdown"), true);
  assert.match(await page.textContent("#timeLimitCountdown"), /12h 0m.*left/);
  assert.equal(await page.locator("#timeLimitCountdown").evaluate(el => el.classList.contains("urgent")), false);
  await page.locator("#timeLimitCountdown").focus();
  assert.match(await page.textContent("#instrument-tip"), /Game ends at 12h simulated/);
  assert.match(await page.textContent("#commitState"), /^PLANNING · T0$/);
  assert.match(await page.textContent("#phaseReadout"), /Planning · paused/);
  assert.match(await page.textContent("#objectiveScore"), /Extracted 0 \/ 2 · Opp 0/);
  await findMapObject(page, "a-1"); await page.click("#fitSelection");
  await page.locator("#map").focus();
  await shot("planning-countdown");
  for (let turn = 0; turn < 11; turn++) {
    for (const side of ["a", "b"]) await call(side, "orders", { turn, command: { duration: 3600, groups: [] } });
    await acceptedTurn(() => call("a"), turn + 1);
  }
  await page.reload(); await page.waitForFunction(() => window.__systemUI?.state.view?.time === 39600);
  assert.match(await page.textContent("#timeLimitCountdown"), /1h 0m.*left/);
  assert.equal(await page.locator("#timeLimitCountdown").evaluate(el => getComputedStyle(el).color), "rgb(255, 189, 56)");
  await shot("countdown-amber");
  for (const side of ["a", "b"]) await call(side, "orders", { turn: 11, command: { duration: 3600, groups: [] } });
  await acceptedTurn(() => call("a"), 12);
  await page.reload(); await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "complete");
  assert.match(await page.textContent("#phaseReadout"), /DRAW.*TIME LIMIT/i);
  assert.equal(await page.textContent("#commitState"), "COMPLETE");
  assert.match(await page.textContent("#objectiveScore"), /Extracted 0 \/ 2 · Opp 0/);
  assert.equal(await page.isVisible("#timeLimitCountdown"), false);
  assert.match(await page.textContent("#timeLimitOutcome"), /Extractions.*0.*0.*Materiel destroyed.*pts.*0.*0/s);
  await shot("time-limit-outcome");
  const terminal = await call("a"), token = await page.evaluate(() => window.CBEAMS_BUILD.token);
  const retained = await acceptedReplay(server, url, state.player.matchId, token, terminal);
  assert.equal(retained.index.completed, true);
  assert.equal(retained.frame.outcome.reason, "time-limit");
  const replay = await context.newPage();
  replay.on("pageerror", error => errors.push(error.message));
  await replay.goto(`${url}/replays.html?id=${state.player.matchId}`);
  await replay.waitForFunction(() => window.replayState?.().index && window.replayState().frame);
  const replayIndex = await replay.evaluate(() => window.replayState().index);
  assert.deepEqual(replayIndex.outcome, { reason: "time-limit", winner: "draw", time: 43200,
    score: { a: 0, b: 0 }, materielDestroyed: { a: 0, b: 0 }, materialScore: { a: 0, b: 0 }, ranking: "draw" });
  assert.equal(replayIndex.verified, false);
  assert.deepEqual(replayIndex.verification, { status: "not-run", warnings: [] });
  assert.equal(await replay.evaluate(() => window.replayState().time), 0);
  assert.equal(await replay.textContent("#outcomeResult"), "");
  assert.equal(await replay.textContent("#outcomeRows"), "");
  assert.equal(await replay.isVisible("#outcomeDetails"), false);
  assert.doesNotMatch(await replay.textContent("#status"), /time limit|draw|winner|won/i);
  assert.equal(await replay.locator('#eventTicks [data-time="43200"]').count(), 0);
  const replayShot = async name => {
    if (!out) return;
    await replay.evaluate(() => document.fonts.ready);
    await replay.mouse.move(1900, 1000);
    await replay.screenshot({ path: path.join(out, name + ".png") });
  };
  await replayShot("replay-time-limit-start");
  await replay.locator("#map").focus(); await replay.keyboard.press("End");
  await replay.waitForFunction(() => window.replayState().frame?.time === 43200);
  assert.equal(await replay.textContent("#outcomeResult"), "Draw");
  assert.match(await replay.textContent("#outcomeRows"), /Time limit reached.*Extractions.*A 0 · B 0.*Materiel destroyed.*A 0 · B 0/s);
  assert.equal(await replay.isVisible("#outcomeDetails"), true);
  await replayShot("replay-time-limit-end");
  await replay.keyboard.press("Home");
  await replay.waitForFunction(() => window.replayState().frame?.time === 0);
  assert.equal(await replay.textContent("#outcomeRows"), "", "Seeking backwards hides the terminal tallies again");
  await replay.close();
  await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]');
  assert.equal(await page.inputValue("#gameTimeLimit"), "43200", "accepted preferences persist");
  await page.locator("#gameTimeLimitChoices label").first().click();
  await page.click("#newMatch");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
  assert.equal(await page.isVisible("#timeLimitCountdown"), false);
  assert.equal(await page.isVisible("#timeLimitOutcome"), false);
  assert.deepEqual(errors, []);
});

test("changing continuation consent warns before the last 10 percent and clears on a shorter request", { skip: !chromium }, async t => {
  const S = require("../system-model.js"), w = S.create(1573, 12, { timeLimit: 21600, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 1, capture: 1 }; S.deploy(w, side, plan);
  }
  w.time = 18000;
  const o = { ...S.observe(w, "a"), matchId: "time-limit-consent-fixture", submitted: false, readiness: { a: false, b: false } };
  const dir = await fs.mkdtemp(path.join(__dirname, ".time-limit-consent-")), server = createGameServer({ logDir: dir });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`, browser = await launch({ chromium });
  t.after(async () => {
    await browser.close(); await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true });
  });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.addInitScript(player => sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player)),
    { url, matchId: o.matchId, side: "a", token: "own-fixture" });
  await page.route(`**/api/system/matches/${o.matchId}**`, route => route.fulfill({
    contentType: "application/json", body: JSON.stringify(route.request().url().endsWith("/preview") ?
      { turn: 0, start: w.time, end: w.time + 600, paths: [] } : o) }));
  await page.goto(url + "/system.html"); await page.waitForFunction(() => window.__systemUI?.state.view?.time === 18000);
  assert.equal(o.timeRemaining, 3600); assert.ok(o.timeRemaining > o.timeLimit * .1);
  assert.equal(await page.locator("#timeLimitCountdown").evaluate(el => el.classList.contains("urgent")), false);
  await page.selectOption("#continueWindows", "6");
  assert.equal(await page.locator("#timeLimitCountdown").evaluate(el => el.classList.contains("urgent")), true);
  await page.selectOption("#continueWindows", "3");
  assert.equal(await page.locator("#timeLimitCountdown").evaluate(el => el.classList.contains("urgent")), false);
});
