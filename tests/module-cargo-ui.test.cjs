"use strict";
const { launch } = require("./helpers/browser.cjs");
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
  const w = S.create(1573, 12, { arrivalScenario: "legacy-normal" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = [plan.ships[0]]; plan.ships[0].modules.capture = 3;
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], slots = ship.inventory.filter(m => m.type === "capture");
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
      JSON.stringify({ matchId: "cargo-ui-fixture", token: "fixture", url: location.origin })));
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
    await page.selectOption("#mapObject", ship.id); await page.click("#fitSelection");
    assert.equal(await page.locator(".module-cargo-slots span").count(), 3);
    assert.match(await page.textContent(".module-cargo-slots"), /LOADED.*LOADED.*EMPTY/);
    assert.match(await page.textContent("#ships .ship.selected b"), /2/);
    await page.click('[data-mission="capture"]');
    assert.equal(await page.locator("#destinationField").evaluate(el => el.hidden), false, "another body remains targetable with an empty module");
    await page.screenshot({ path: path.join(shots, "multi-cargo-desktop.png") });
    await page.click("#clearOrders");
    await page.click("#moduleTopology > summary");
    assert.equal(await page.locator("#topologyHint").isVisible(), false, "no permanent instructions");
    assert.equal(await page.locator("#cancelDock").isVisible(), false, "idle cancellation is absent");
    for (const [id, name] of [["separateModules", "Separate selected modules"], ["dockModules", "Choose friendly docking target"]]) {
      assert.equal(await page.locator(`#${id}`).getAttribute("aria-label"), name);
      assert.equal((await page.locator(`#${id}`).textContent()).trim(), "", "glyph-only actions");
      assert.equal(await page.locator(`#${id} svg`).count(), 1);
      assert.ok(await page.locator(`#${id}`).getAttribute("data-tip"));
    }
    assert.notEqual(await page.locator("#separateModules path").getAttribute("d"),
      await page.locator("#dockModules path").getAttribute("d"), "outward separation and inward docking have distinct glyphs");
    const driveId = ship.inventory.find(m => m.type === "drive").id;
    const module = page.locator(`[data-module-id="${driveId}"]`);
    await module.click();
    await page.getByRole("button", { name: "Separate selected modules", exact: true }).click();
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure[0].kind), "separate", "separation glyph queues exact selected physical inventory");
    await page.click("#clearOrders");
    await module.scrollIntoViewIfNeeded();
    const bubble = await module.boundingBox(), map = await page.locator("#map").boundingBox();
    await page.mouse.move(bubble.x + bubble.width / 2, bubble.y + bubble.height / 2); await page.mouse.down();
    await page.mouse.move(map.x + 80, map.y + 80, { steps: 10 }); await page.mouse.up();
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure[0].kind), "separate");
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure[0].moduleIds.length), 1);
    assert.equal(w.ships.filter(s => s.side === "a" && s.inventory.length).length, 2, "drag only drafts; fixture topology unchanged");
    await page.screenshot({ path: path.join(shots, "module-separation-desktop.png") });
    await page.click("#clearOrders");
    await page.locator(`[data-module-id="${driveId}"]`).press("Space");
    assert.equal(await page.locator("#topologyHint").isVisible(), true, "pickup instructions contextual");
    assert.equal(await page.locator("#cancelDock").isVisible(), true);
    await page.locator("#map").focus(); await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.length), 0);
    assert.equal(await page.locator("#cancelDock").isVisible(), false);
    if (await page.locator(`[data-module-id="${driveId}"]`).getAttribute("aria-pressed") !== "true")
      await page.locator(`[data-module-id="${driveId}"]`).click();
    await page.click("#dockModules");
    assert.equal(await page.locator("#topologyHint").isVisible(), true);
    await page.click("#cancelDock");
    assert.equal(await page.evaluate(() => window.__systemUI.state.dockPicking), false);
    assert.equal(await page.locator("#cancelDock").isVisible(), false);
    await page.click("#dockModules");
    await page.evaluate(() => { const s = window.__systemUI.state, p = s.view.own[0]; s.camera.x = p.x + 500; s.camera.y = p.y; s.camera.radius = 2000; window.__systemUI.draw(); });
    const receiver = await page.evaluate(() => window.__systemUI.state.markers.find(m => m.kind === "ship" && m.id === "a-receiver"));
    const dockMap = await page.locator("#map").boundingBox();
    await page.mouse.click(dockMap.x + receiver.x, dockMap.y + receiver.y);
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.at(-1).kind), "dock");
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.at(-1).targetId), "a-receiver");
    assert.equal(await page.locator("#topologyHint").isVisible(), false);
    assert.equal(await page.locator("#cancelDock").getAttribute("aria-label"), "Undo draft docking");
    const actions = await page.locator(".topology-controls button:visible").evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect().y));
    assert.ok(actions.every(y => y === actions[0]), "one compact action row");
    await page.screenshot({ path: path.join(shots, "module-docking-desktop.png") });
    await page.click("#cancelDock");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.some(op => op.kind === "dock")), false);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.some(op => op.kind === "separate")), true, "undo docking preserves drafted separation");
    assert.equal(await page.locator("#cancelDock").isVisible(), false);
    await page.click("#clearOrders");
    await page.locator(`[data-module-id="${driveId}"]`).press("Space");
    await page.click("#dockModules");
    await page.keyboard.press("ArrowRight"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.length), 2, "keyboard queues selected-module separation then physical docking");
    assert.equal(await page.evaluate(() => window.__systemUI.state.reconfigure.at(-1).targetId), "a-receiver");
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
