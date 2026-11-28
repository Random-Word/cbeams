"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

for (const budget of [125, 300]) test(`1920x1080 ${budget}-point commit: explicit orders, advisory idle warning and keyboard reserve hold`, { skip: !chromium }, async t => {
  const dir = path.resolve(".test-work", "ship-order-ui-" + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`, browser = await launch({ chromium });
  t.after(async () => { await browser.close(); await server.shutdown(); });
  const html = await (await fetch(url + "/system.html")).text();
  const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const made = await (await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
    body: JSON.stringify({ seed: 1573, budget, controllers: { a: "external", b: "external" } }) })).json();
  const call = async (side, action = "", body) => {
    const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result)); return result;
  };
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
    { ...made.players.a, matchId: made.matchId, url });
  await page.goto(url + "/system.html");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
  await page.screenshot({ path: path.join(dir, "assembly.png") });
  for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan });
  await page.reload();
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
  const own = (await call("a")).own, roll = page.locator("#roll");
  const idleIds = require("../play-commands.js").orderCoverage(own, { continue: own.map(ship => ship.id) }, 0)
    .idleContinued.map(ship => ship.shipId), activeIds = own.map(ship => ship.id).filter(id => !idleIds.includes(id));
  assert.ok(idleIds.length);
  assert.equal(await roll.getAttribute("aria-disabled"), "true");
  assert.match(await roll.getAttribute("aria-description"), /a-1/);
  assert.match(await page.textContent("#awaitingOrders"), new RegExp(`${own.length} ships awaiting orders`));
  const position = await roll.boundingBox();
  const stripBefore = await page.locator("#commitStrip").boundingBox();
  await page.locator("#awaitingOrders").focus(); await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]), ["a-1"]);
  await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]), ["a-2"]);
  await page.screenshot({ path: path.join(dir, "awaiting-orders.png") });
  const before = await page.evaluate(() => window.__systemUI.state.view.own.map(ship => ship.flight));
  await page.locator("#continueRemaining").focus(); await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.continued), own.map(ship => ship.id));
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.view.own.map(ship => ship.flight)), before);
  assert.equal(await roll.getAttribute("aria-disabled"), "false");
  assert.match(await page.textContent("#idleContinued"), new RegExp(`${idleIds.length} idle continuations`));
  assert.match(await page.getAttribute("#idleContinued", "data-tip"), /IDLE_CONTINUE.*non-blocking/);
  assert.match(await page.getAttribute("#idleContinued", "data-tip"), /idle 0 s.*drive/);
  assert.equal(await page.locator("#continueRemaining").getAttribute("aria-disabled"), "true");
  assert.match(await page.textContent("#orderHeading"), /^Continue/);
  for (const ship of own) assert.ok((await page.textContent("#queued")).includes(`${ship.id} · continue`));
  assert.equal(await page.locator("#clearOrders").getAttribute("aria-disabled"), "false");
  const after = await roll.boundingBox();
  assert.equal(after.x + after.width, position.x + position.width, "Seal's right edge stays fixed");
  assert.equal(after.y, position.y, "Seal stays on the same row");
  const stripAfter = await page.locator("#commitStrip").boundingBox();
  assert.equal(stripAfter.height, stripBefore.height, "The advisory adds no toolbar row.");
  assert.ok(stripAfter.x >= 0 && stripAfter.x + stripAfter.width <= 1920, "No commit-strip overflow.");
  await page.locator("#idleContinued").focus(); await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]),
    [idleIds[(idleIds.indexOf("a-2") + 1) % idleIds.length]], "The warning continues cycling from the last inspected hull.");
  assert.match(await page.textContent("#instrument-tip"), /IDLE_CONTINUE/);
  const reserveTarget = await page.locator("#holdIdle").boundingBox();
  assert.ok(reserveTarget.width >= 28 && reserveTarget.height >= 28, "Reserve acknowledgement keeps an accessible hit target.");
  await page.screenshot({ path: path.join(dir, "explicit-continue.png") });
  await page.locator("#holdIdle").focus(); await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.held), idleIds);
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.view.own.map(ship => ship.flight)), before);
  assert.equal(await roll.getAttribute("aria-disabled"), "false");
  assert.equal(await page.locator("#holdIdle").getAttribute("aria-disabled"), "true");
  assert.equal(await page.locator("#holdIdle").evaluate(el => el === document.activeElement), true, "Acknowledgement never removes its focused control.");
  assert.match(await page.textContent("#idleContinued"), /reserve acknowledged/);
  assert.match(await page.textContent("#orderHeading"), /^Hold reserve/);
  await page.screenshot({ path: path.join(dir, "explicit-hold.png") });
  await page.locator("#clearOrders").focus(); await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.continued), []);
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.held), []);
  assert.equal(await roll.getAttribute("aria-disabled"), "true");
  await page.locator("#continueRemaining").click();
  await page.locator("#holdIdle").click();
  await roll.focus(); await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__systemUI.state.view.submitted);
  assert.deepEqual((await call("a")).ownPending.hold, idleIds);
  assert.deepEqual((await call("a")).ownPending.continue, activeIds);
  assert.deepEqual(errors, []);
  t.diagnostic(JSON.stringify({ budget, hulls: own.length, idle: idleIds.length,
    stripBefore, stripAfter, seal: after, reserveTarget }));
  t.diagnostic(`Screenshots: ${dir}`);
});
