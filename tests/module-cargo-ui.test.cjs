"use strict";
const { launch, findMapObject, openShipTask, shipOrder } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("module-bound cargo occupancy is legible on selected desktop hulls without creating a match", { skip: !chromium }, async () => {
  const shots = path.resolve(".test-work/module-reconfiguration-validation");
  await fs.mkdir(shots, { recursive: true });
  const dir = await fs.mkdtemp(path.join(shots, "cargo-ui-")), server = createGameServer({ logDir: dir });
  const w = S.create(1573, 12, { arrivalScenario: "fold-arrival" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = [plan.ships[0]]; plan.ships[0].modules.capture = 3;
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], slots = ship.inventory.filter(m => m.type === "capture");
  ship.layer = 0;
  for (let i = 0; i < 2; i++) Object.assign(w.relics[i], {
    kind: "carried", bodyId: null, carrierId: ship.id, moduleId: slots[i].id,
  });
  ship.carryingRelic = true;
  S.Topology.split(w, ship, [ship.inventory.find(m => m.type === "drive").id], "a-receiver", "Dock receiver");
  w.ships.find(s => s.id === "a-receiver").x += 1000;
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem("cbeams-system-player",
      JSON.stringify({ matchId: "cargo-ui-fixture", side: "a", token: "fixture", url: location.origin })));
    const serveFixture = async route => {
      if (new URL(route.request().url()).pathname.endsWith("/preview")) {
        const body = route.request().postDataJSON();
        try { await route.fulfill({ json: S.preview(w, "a", body.command, { horizon: body.horizon ?? 30 }) }); }
        catch (error) { await route.fulfill({ status: 400, json: { error: error.message, issues: error.issues } }); }
      } else await route.fulfill({ json: { ...S.observe(w, "a"),
        matchId: "cargo-ui-fixture", submitted: false, readiness: { a: false, b: false } } });
    };
    await page.route("**/api/system/matches/cargo-ui-fixture**", serveFixture);
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    await findMapObject(page, ship.id); await page.click("#fitSelection");
    await openShipTask(page, "regroup");
    const inventory = page.locator(`#regroupClusters [data-cluster="${ship.id}"] [data-module="capture"]`);
    assert.equal(await inventory.count(), 3);
    assert.equal(await inventory.evaluateAll(parts => parts.filter(part => part.title.includes("CARGO")).length), 2);
    await page.click("#closeSocket");
    await shipOrder(page, "capture-orders");
    assert.equal(await page.locator("#orderPickStatus").isVisible(), true, "another body remains targetable with an empty module");
    await page.screenshot({ path: path.join(shots, "multi-cargo-desktop.png") });
    await page.keyboard.press("Escape");
    await openShipTask(page, "regroup");
    const driveId = ship.inventory.find(m => m.type === "drive").id;
    const module = page.locator(`[data-physical-id="${driveId}"]`);
    const splitTarget = page.getByRole("button", { name: "Split to new hull", exact: true });
    const cancel = page.getByRole("button", { name: "Cancel module move", exact: true });
    assert.equal(await cancel.isVisible(), false, "idle cancellation is absent");
    await module.press("Space");
    assert.equal(await cancel.isVisible(), true);
    await module.press("Escape");
    assert.equal(await cancel.isVisible(), false);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.length), 0);
    await module.press("Space");
    await splitTarget.press("Enter");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.reconfigure[0].moduleIds), [driveId]);
    await page.click("#undoRegroup");
    await module.scrollIntoViewIfNeeded();
    const bubble = await module.boundingBox(), split = await splitTarget.boundingBox();
    await page.mouse.move(bubble.x + bubble.width / 2, bubble.y + bubble.height / 2); await page.mouse.down();
    await page.mouse.move(split.x + split.width / 2, split.y + split.height / 2, { steps: 10 }); await page.mouse.up();
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure[0].kind), "separate");
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure[0].moduleIds.length), 1);
    assert.equal(w.ships.filter(s => s.side === "a" && s.inventory.length).length, 2, "drag only drafts; fixture topology unchanged");
    await page.screenshot({ path: path.join(shots, "module-separation-desktop.png") });
    await findMapObject(page, ship.id);
    await shipOrder(page, "dock-merge-orders");
    const receiver = page.getByRole("menuitem", { name: "Dock & merge into Dock receiver" });
    await receiver.press("Escape");
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.length), 1, "cancelling the picker leaves the split");
    await shipOrder(page, "dock-merge-orders");
    await receiver.press("Enter");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.at(-1).kind), "dock");
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.at(-1).targetId), "a-receiver");
    await page.screenshot({ path: path.join(shots, "module-docking-desktop.png") });
    await page.click("#commitPhase");
    await page.click("#commitUndoRegroup");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.some(op => op.kind === "dock")), false);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.some(op => op.kind === "separate")), true, "undo docking preserves drafted separation");
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
