"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("setup offers planning clock presets and the commit strip shows only the own bank, low bank and flag fall", { skip: !chromium }, async t => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".planning-clock-ui-")), server = createGameServer({ logDir: dir });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`, browser = await launch({ chromium });
  t.after(async () => {
    await browser.close(); await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage(), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let payload, override = null;
  await page.route("**/api/system/matches", async route => { payload = route.request().postDataJSON(); await route.continue(); });
  await page.route(/\/api\/system\/matches\/[0-9a-f-]+$/, async route => {
    if (route.request().method() !== "GET" || !override) return route.continue();
    const response = await route.fetch(), view = await response.json();
    return route.fulfill({ response, json: { ...view, planningClock: { ...view.planningClock, ...override(view) } } });
  });
  await page.goto(url + "/system.html");
  await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
  assert.equal(await page.isChecked('[name="setupPlanningClock"][value=""]'), true, "ordinary human games default to Untimed");
  assert.equal(await page.isVisible("#planningClockCustom"), false);
  await page.click('#planningClockChoices label:has-text("Custom")');
  assert.equal(await page.isVisible("#planningClockCustom"), true);
  await page.fill("#clockInitialMinutes", "0");
  assert.match(await page.textContent("#clockInitialMinutesError"), /1–1440 minutes/);
  assert.equal(await page.getAttribute("#newMatch", "aria-disabled"), "true");
  await page.fill("#clockInitialMinutes", "2"); await page.fill("#clockIncrementSeconds", "30");
  await page.click('#planningClockChoices label:has-text("Rapid")');
  assert.equal(await page.isVisible("#planningClockCustom"), false);
  await page.click('#planningClockChoices label:has-text("Custom")');
  await page.selectOption("#opponent", "external");
  await page.click("#newMatch");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
  assert.deepEqual(payload.planningClock, { initialSeconds: 120, incrementSeconds: 30 });
  assert.match(await page.getAttribute("#planningClockReadout", "aria-label"), /^Planning clock 2:00 remaining · deployment is untimed$/);

  const players = await page.evaluate(() => ({ a: window.__systemUI.state.player, b: window.__systemUI.state.opponent }));
  const call = async (side, action = "", data) => {
    const credential = players[side];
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
  await page.reload(); await page.waitForFunction(() => window.__systemUI?.state.view?.planningClock?.state === "running");
  const own = await page.evaluate(() => window.__systemUI.state.view.planningClock);
  assert.equal(own.incrementSeconds, 30);
  assert.ok(own.remainingSeconds <= 150 && own.remainingSeconds > 100, "initial bank plus the first boundary's increment");
  assert.deepEqual(Object.keys(own).filter(key => /opponent|sides|^[ab]$|history/.test(key)), [],
    "the own observation never carries the opponent's clock during play");
  assert.equal(await page.isVisible("#planningClockReadout"), true);
  assert.match(await page.textContent("#planningClockReadout"), /^2:[0-3]\d$/);
  assert.equal(await page.isVisible("#planningClockFlag"), false);
  const box = await page.locator("#planningClockReadout").boundingBox(), roll = await page.locator("#roll").boundingBox();
  const strip = await page.locator("#commitStrip").boundingBox();
  assert.ok(Math.abs(box.y + box.height / 2 - (roll.y + roll.height / 2)) < 12 && box.x < roll.x && roll.x - box.x < 400,
    "the clock sits in the stable commit strip beside the seal action");
  await page.locator("#planningClockReadout").focus();
  assert.match(await page.textContent("#instrument-tip"), /\+0:30 at each new planning boundary/);
  assert.match(await page.textContent("#instrument-tip"), /At 0, standing orders continue for every hull.*Not a loss/s);
  const first = await page.textContent("#planningClockValue");
  await page.waitForFunction(value => document.getElementById("planningClockValue").textContent !== value, first);

  override = () => ({ remainingSeconds: 45, lowBank: true, state: "running" });
  await page.reload(); await page.waitForFunction(() => window.__systemUI?.state.view?.planningClock?.remainingSeconds === 45);
  assert.equal(await page.textContent("#planningClockFlag"), "LOW", "a low bank is labelled in text, not colour alone");
  assert.deepEqual(await page.locator("#commitStrip").boundingBox(), strip);
  assert.deepEqual(await page.locator("#planningClockReadout").boundingBox(), box);
  assert.equal(await page.locator("#planningClockReadout").evaluate(el => getComputedStyle(el).color), "rgb(255, 189, 56)");
  assert.match(await page.getAttribute("#planningClockReadout", "aria-label"), /remaining, low$/);

  override = view => ({ remainingSeconds: 30, state: "running", lowBank: true, flagFalls: 1,
    flagFall: { turn: view.turn - 1, sealed: "continue-standing-orders", continued: ["a-1"], draftsDiscarded: true, message: "flag" } });
  await page.reload(); await page.waitForFunction(() => window.__systemUI?.state.view?.planningClock?.flagFall);
  assert.equal(await page.textContent("#planningClockFlag"), "FLAG FELL");
  assert.deepEqual(await page.locator("#commitStrip").boundingBox(), strip);
  assert.deepEqual(await page.locator("#planningClockReadout").boundingBox(), box);
  assert.equal(await page.locator("#planningClockReadout").evaluate(el => el.classList.contains("flag")), true);
  await page.locator("#planningClockReadout").focus();
  assert.match(await page.textContent("#instrument-tip"), /Flag fell at turn -?\d+: standing orders continued for every hull and unsealed drafts were discarded\. Not a loss\./);
  assert.deepEqual(errors, []);
});
