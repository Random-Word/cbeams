"use strict";
const { launch, findMapObject, openShipTask } = require("./helpers/browser.cjs");
const { acceptedReplay } = require("./helpers/accepted-replay.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { withBudgetReserve } = require("./helpers/full-budget-reserve.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
test("actual browser topology seal waits for opposing seal, commits through HTTP and replays exact physical child inventory", { skip: !chromium }, async () => {
  const root = path.resolve(".test-work/module-reconfiguration-validation");
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "sealed-ui-")), server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url + "/system.html")).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ seed: 1573, controllers: { a: "external", b: "external" } }) })).json();
    const call = async (side, action = "", body) => {
      if (body?.command && ["orders", "validate"].includes(action))
        body = { ...body, command: require("./helpers/ship-orders.cjs").continueUnchanged(await call(side), body.command) };
      const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      assert.equal(response.status, 200); return response.json();
    };
    for (const side of ["a", "b"]) {
      const o = await call(side); o.plan.speed = 0; o.plan.ships = [o.plan.ships[0]];
      o.plan.ships[0].modules = { drive: 2, capture: 1 };
      await call(side, "deploy", { plan: withBudgetReserve(o.plan, o) });
    }
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
      { matchId: made.matchId, side: "a", token: made.players.a.token, url });
    await page.goto(url + "/system.html");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    await findMapObject(page, "a-1"); await page.click("#fitSelection");
    await openShipTask(page, "regroup");
    await page.locator('[data-physical-id="a-1:drive-1"]').press("Space");
    await page.locator("#regroupClusters .new-cluster").press("Enter");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    const command = await page.evaluate(() => window.__systemUI.state.reconfigure);
    assert.equal(command[0].kind, "separate");
    await page.click("#continueRemaining");
    await page.click("#roll");
    await page.waitForFunction(() => window.__systemUI.state.view?.submitted);
    const sealed = await call("a");
    assert.equal(sealed.own.length, 2); assert.equal(sealed.time, 0, "opponent cannot see topology committed before its seal");
    assert.deepEqual(sealed.own.find(ship => ship.id === "a-1").inventory.map(module => module.id),
      ["a-1:drive-1", "a-1:drive-2", "a-1:capture-1"]);
    await call("b", "orders", { turn: 0, command: { duration: 60, groups: [] } });
    await page.waitForFunction(() => window.__systemUI.state.view?.turn === 1);
    const after = await call("a"), child = after.own.find(s => s.id === command[0].childId);
    assert.equal(child.inventory.length, 1); assert.equal(child.inventory[0].id, "a-1:drive-1");
    assert.equal(child.vx, after.own[0].vx); assert.equal(child.flight.mode, "coast");
    await page.screenshot({ path: path.join(root, "module-sealed-desktop.png") });
    await page.click("#fitSelection");
    const { frame } = await acceptedReplay(server, url, made.matchId, build.token, after);
    const played = frame.ships.find(s => s.id === child.id);
    assert.deepEqual(played.inventory.map(m => m.id), child.inventory.map(m => m.id));
    assert.equal(played.vx, child.vx);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await server.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
