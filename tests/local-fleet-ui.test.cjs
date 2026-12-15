"use strict";
const { launch, findMapObject, openShipTask, clearMapSelection, shipOrder } = require("./helpers/browser.cjs");
const { acceptedReplay } = require("./helpers/accepted-replay.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { withBudgetReserve } = require("./helpers/full-budget-reserve.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
test("real desktop drag and keyboard stage identical private transfers, toggle never seals, replay retains the accepted transfer",
  { skip: !chromium }, async () => {
    const root = path.resolve(__dirname, "..", ".test-work", "local-fleet-validation");
    await fs.mkdir(root, { recursive: true });
    const logDir = path.join(root, `sealed-${process.pid}-${Date.now()}`), server = createGameServer({ logDir });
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
        o.plan.ships[0].modules = { drive: 2, laser: 1, capture: 1 };
        await call(side, "deploy", { plan: withBudgetReserve(o.plan, o) });
      }
      await call("a", "orders", { turn: 0, command: { duration: 60, reconfigure: [{
        kind: "separate", shipId: "a-1", childId: "a-local", moduleIds: ["a-1:drive-1", "a-1:capture-1"]
      }], groups: [] } });
      await call("b", "orders", { turn: 0, command: { duration: 60, groups: [] } });
      browser = await launch({ chromium });
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.addInitScript(player => {
        localStorage.setItem("cbeams-system-player", JSON.stringify(player));
        localStorage.setItem("cbeams-system-display", JSON.stringify({ autoPlayTurns: false }));
      },
        { matchId: made.matchId, side: "a", token: made.players.a.token, url });
      await page.goto(url + "/system.html");
      await page.waitForFunction(() => window.__systemUI.state.view?.turn === 1);
      await findMapObject(page, "a-1"); await page.click("#fitSelection");
      await page.locator("#map").press("g");
      assert.equal(await page.locator("#regroupClusters").isVisible(), true);
      assert.equal(await page.locator("#physicalModules").isVisible(), false);
      await page.click("#closeSocket");
      await page.locator("#regroupClusters").waitFor({ state: "hidden" });
      assert.equal(await page.locator("[data-transfer-target]").count(), 0);
      await openShipTask(page, "regroup");
      const module = page.locator('[data-physical-id="a-1:laser-1"]'), destination = page.locator('#regroupClusters [data-cluster="a-local"]');
      const from = await module.boundingBox(), to = await destination.boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2); await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
      assert.equal(await destination.evaluate(el => el.classList.contains("drop-target")), true);
      await page.mouse.up();
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
      const expected = [{ kind: "dock", shipId: "a-1", targetId: "a-local", moduleIds: ["a-1:laser-1"] }];
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.reconfigure), expected);
      await page.screenshot({ path: path.join(root, "fleet-transfer-desktop.png") });
      await page.click("#closeSocket"); await openShipTask(page, "regroup");
      assert.equal((await call("a")).time, 60); assert.equal((await call("a")).submitted, false);
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.reconfigure), expected);
      await page.click("#undoRegroup");
      await module.press("Space");
      await destination.locator("[data-vessel]").press("Enter");
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.reconfigure), expected);
      await page.click("#undoRegroup");
      await page.locator('[data-physical-id="a-1:drive-1"]').press("Space");
      await page.locator('#regroupClusters [data-vessel="a-1"]').press("Enter");
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.reconfigure), [
        { kind: "dock", shipId: "a-local", targetId: "a-1", moduleIds: ["a-1:drive-1"] }
      ]);
      await page.click("#undoRegroup");
      const peerModule = page.locator('[data-physical-id="a-1:drive-1"]'), peerBubble = await peerModule.boundingBox();
      const splitTarget = await page.locator("#regroupClusters .new-cluster").boundingBox();
      await page.mouse.move(peerBubble.x + peerBubble.width / 2, peerBubble.y + peerBubble.height / 2); await page.mouse.down();
      await page.mouse.move(splitTarget.x + splitTarget.width / 2, splitTarget.y + splitTarget.height / 2, { steps: 10 }); await page.mouse.up();
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
      const splitPeer = await page.evaluate(() => window.__systemUI.state.reconfigure[0]);
      assert.equal(splitPeer.kind, "separate"); assert.equal(splitPeer.shipId, "a-local");
      assert.deepEqual(splitPeer.moduleIds, ["a-1:drive-1"]);
      assert.equal(await page.evaluate(() => window.__systemUI.state.draftError), null);
      assert.equal(await page.locator("#undoRegroup").getAttribute("aria-disabled"), "true", "local Undo cannot edit the other hull");
      await page.click("#commitPhase"); await page.click("#commitUndoRegroup");
      await page.keyboard.press("Escape");
      await openShipTask(page, "regroup");
      await page.click("#closeSocket");
      await shipOrder(page, "rendezvous-orders");
      const receiver = (await call("a")).own.find(s => s.id === "a-local");
      await page.getByRole("menuitem", { name: `Rendezvous with ${receiver.name}`, exact: true }).press("Enter");
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs.at(-1)),
        { mode: "rendezvous", shipId: "a-local", timeout: 21600 });
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups[0].shipIds), ["a-1"]);
      assert.equal((await call("a")).submitted, false);
      const draft = () => page.evaluate(() => window.__systemUI.state.groups);
      const rendezvous = await draft();
      await page.click("#openLayerDetails");
      await page.locator('[data-fleet-ship="a-local"]').click({ modifiers: ["Shift"] });
      await page.keyboard.press("Escape");
      await openShipTask(page, "flight");
      await page.locator("#map").press("n");
      assert.deepEqual(await draft(), rendezvous, "a group burn cannot retask either ship before rendezvous");
      const add = page.locator("#addBurn");
      assert.equal(await add.getAttribute("aria-disabled"), "true");
      assert.match(await add.getAttribute("aria-description"), /cannot wait for a friendly rendezvous.*Seal the rendezvous first/);
      await page.screenshot({ path: path.join(root, "paired-rendezvous-burn-desktop.png") });
      await clearMapSelection(page);
      await findMapObject(page, "a-1");
      await page.click("#clearOrders");
      await page.locator("#map").press("g");
      await module.press("Space");
      await destination.locator("[data-vessel]").press("Enter");
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.reconfigure), expected);
      await page.click("#continueRemaining");
      await page.click("#roll"); await page.waitForFunction(() => window.__systemUI.state.view?.submitted);
      assert.ok((await call("a")).own.find(s => s.id === "a-1").inventory.some(m => m.id === "a-1:laser-1"));
      await call("b", "orders", { turn: 1, command: { duration: 60, groups: [] } });
      await page.waitForFunction(() => window.__systemUI.state.view?.turn === 2);
      const final = await call("a");
      assert.ok(final.own.find(s => s.id === "a-local").inventory.some(m => m.id === "a-1:laser-1"));
      const { frame } = await acceptedReplay(server, url, made.matchId, build.token, final);
      const modules = ships => ships.map(s => [s.id, s.inventory.map(m => m.id)]);
      assert.deepEqual(modules(frame.ships), modules(final.own));
      assert.deepEqual(errors, []);
      await fs.writeFile(path.join(root, "acceptance.json"), JSON.stringify({
        desktop: "pointer drag and keyboard Enter",
        sealedCommand: expected, replayTurn: frame.turn,
        physicalShips: final.own.map(s => ({ id: s.id, mass: s.mass, x: s.x, y: s.y, vx: s.vx, vy: s.vy,
          localFleet: s.localFleet, moduleIds: s.inventory.map(m => m.id) }))
      }, null, 2));
      await findMapObject(page, "a-1");
      await shipOrder(page, "rendezvous-orders");
      await page.getByRole("menuitem", { name: `Rendezvous with ${receiver.name}`, exact: true }).press("Enter");
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
      assert.deepEqual(await draft(), rendezvous);
      await page.click("#continueRemaining");
      await page.click("#roll"); await page.waitForFunction(() => window.__systemUI.state.view?.submitted);
      await call("b", "orders", { turn: final.turn, command: { duration: 60, groups: [] } });
      await page.waitForFunction(turn => window.__systemUI.state.view?.turn > turn && !window.__systemUI.state.busy, final.turn);
      assert.equal((await call("a")).own.find(s => s.id === "a-1").friendlyArrival?.shipId, "a-local");
      if (await page.locator("#closePlot").isVisible()) await page.click("#closePlot");
      await findMapObject(page, "a-local");
      await page.click("#openLayerDetails");
      await page.locator('#fleetPopover [data-fleet-ship="a-1"]').click({ modifiers: ["Shift"] });
      await page.keyboard.press("Escape");
      assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected].sort()), ["a-1", "a-local"]);
      await shipOrder(page, "add-burn");
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
      const departures = await draft();
      assert.deepEqual(departures.flatMap(g => g.shipIds).sort(), ["a-1", "a-local"], await page.evaluate(() => {
        const { state } = window.__systemUI;
        const own = state.view.own.map(({ id, flight, flightProgress, friendlyArrival }) => ({
          id, flight, progress: flightProgress?.status, friendlyArrival
        }));
        return JSON.stringify({ own, plot: state.plot?.shipIds, error: state.error?.message });
      }));
      assert.equal(departures[0].flight.legs.at(-1).mode, "burn");
      assert.deepEqual(departures[0].flight, departures[1].flight);
      assert.equal((await call("a")).submitted, false);
      assert.deepEqual(errors, []);
    } finally {
      if (browser) await browser.close();
      await server.shutdown();
    }
  });
