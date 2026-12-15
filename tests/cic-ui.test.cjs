"use strict";
const { launch, startGameAgainstAutopilot, findMapObject, openShipTask, shipOrder, clearMapSelection } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const os = require("node:os"), path = require("node:path"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("CIC assembly, camera, explicit targeting, draft safety and desktop instruments", { skip: !chromium }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-cic-ui-"));
  const server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    await page.addInitScript(() => { window.Worker = undefined; });
    page.on("pageerror", e => errors.push(e.message));
    const url = `http://127.0.0.1:${server.address().port}`;
    const drag = async (from, to) => {
      const source = await from.getAttribute("data-source");
      if (source) await page.locator(`[data-vessel="${source}"]`).hover();
      if (source) await page.waitForFunction(id => document.querySelector(`[data-cluster="${id}"]`).classList.contains("expanded"), source);
      await from.scrollIntoViewIfNeeded();
      const a = await from.boundingBox();
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
      await to.scrollIntoViewIfNeeded();
      const b = await to.boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 }); await page.mouse.up();
    };
    await page.goto(url + "/system.html");
    await page.click("#setupOptions > summary");
    await page.click('[data-open-dialog="scenarioDialog"]');
    await startGameAgainstAutopilot(page, { budget: 75, relicCount: 1, victoryTarget: 1, arrivalScenario: "fold-arrival" });
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
    const initial = await page.evaluate(() => JSON.stringify(window.__systemUI.state.plan.ships));
    await drag(page.locator('[data-source="a-1"][data-module="drive"]').first(), page.locator('[data-cluster="a-2"]'));
    assert.equal(await page.evaluate(() => window.__systemUI.state.plan.ships[1].modules.drive),
      JSON.parse(initial)[1].modules.drive + 1);
    assert.match(await page.textContent("#budget"), /75 \/ 75/);
    await page.click("#undoFleet");
    assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.plan.ships)), initial);
    await page.click("#fitSelection");
    const course = await page.evaluate(() => window.__systemUI.state.markers.find(m => m.kind === "course"));
    const courseMap = await page.locator("#map").boundingBox();
    const heading = await page.evaluate(() => window.__systemUI.state.plan.heading);
    await page.mouse.move(courseMap.x + course.x, courseMap.y + course.y); await page.mouse.down();
    await page.mouse.move(courseMap.x + course.x - 30, courseMap.y + course.y - 40, { steps: 5 });
    assert.notEqual(await page.evaluate(() => window.__systemUI.state.plan.heading), heading);
    await page.keyboard.press("Escape"); await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__systemUI.state.plan.heading), heading, "escape cancels a course drag");
    const pose = await page.evaluate(() => {
      const s = window.__systemUI.state, marker = s.markers.find(m => m.id === s.fleetSelection && m.kind === "arrival-entry");
      return { ...marker, offset: s.plan.ships.find(v => v.id === marker.id).offset };
    });
    const clusterHeading = page.locator(`[data-vessel="${pose.id}"]`), clusterBox = await clusterHeading.boundingBox();
    await page.mouse.move(clusterBox.x + 10, clusterBox.y + 10); await page.mouse.down();
    await page.mouse.move(clusterBox.x + 25, clusterBox.y + 25, { steps: 5 });
    assert.equal(await page.evaluate(id => window.__systemUI.state.plan.ships.find(s => s.id === id).offset, pose.id), pose.offset, "cluster layout is schematic, not false physical placement");
    await page.keyboard.press("Escape"); await page.mouse.up();
    assert.equal(await page.evaluate(id => window.__systemUI.state.plan.ships.find(s => s.id === id).offset, pose.id), pose.offset);
    await page.locator('[data-vessel="a-1"]').hover();
    await page.locator('[data-source="a-1"][data-module="drive"]').first().waitFor({ state: "visible" });
    await page.locator('[data-source="a-1"][data-module="drive"]').first().press("Space");
    await page.locator(".new-cluster").press("Enter");
    assert.equal(await page.locator("[data-cluster]").count(), JSON.parse(initial).length + 1);
    const newId = await page.evaluate(() => window.__systemUI.state.fleetSelection);
    await drag(page.locator(`[data-source="${newId}"][data-module="drive"]`), page.locator('[data-cluster="a-1"]'));
    assert.equal(await page.locator("[data-cluster]").count(), JSON.parse(initial).length);
    assert.match(await page.textContent("#budget"), /75 \/ 75/);
    await drag(page.locator('[data-palette="sensor"]'), page.locator('[data-cluster="a-1"]'));
    assert.match(await page.textContent("#budget"), /77 \/ 75/);
    assert.equal(await page.isDisabled("#deploy"), true);
    await page.click("#undoFleet");

    await page.click("#fitSelection");
    const radius = await page.evaluate(() => window.__systemUI.state.camera.radius);
    await page.click("#focusShip"); await page.locator("#map").press("+");
    assert.equal(await page.evaluate(() => window.__systemUI.state.follow), null);
    assert.ok(await page.evaluate(r => window.__systemUI.state.camera.radius < r, radius));
    await page.click("#fit");
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning" && !window.__systemUI.state.busy)
      .catch(async error => { error.message += "\n" + await page.evaluate(() => JSON.stringify({ error: document.querySelector("#error").textContent, status: document.querySelector("#status").textContent, plan: window.__systemUI.state.plan })); throw error; });
    await page.click("#continueRemaining");
    await findMapObject(page, "planet-1");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 0, "selection is not a command");
    await findMapObject(page, "a-1");
    await shipOrder(page, "transit-orders");
    const gateId = await page.evaluate(() => window.__systemUI.state.orderPick.gates[0].id);
    await findMapObject(page, gateId);
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs.at(-1).nodeId), gateId);
    await page.locator('#roll[aria-disabled="false"]').waitFor();
    await page.click("#clearOrders");
    await page.click("#continueRemaining");
    await findMapObject(page, "a-1");
    await openShipTask(page, "sensor");
    await page.selectOption("#sensorMode", "off");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => "flight" in window.__systemUI.state.groups[0]), false, "system changes must not restart continuing burns or capture dwell");
    await page.click("#clearOrders");
    await page.click("#continueRemaining");

    await findMapObject(page, "a-1");
    await page.locator("#map").press("n"); await openShipTask(page, "flight");
    const staged = await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
    await page.fill("#mapBurnDuration", "90000");
    assert.equal(await page.locator("#mapBurnDuration").getAttribute("aria-invalid"), "true");
    assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), staged,
      "the invalid value never enters the sealable draft");
    await page.fill("#mapBurnDuration", "300");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.isDisabled("#roll"), false);
    await page.click("#fitSelection");
    const burn = await page.evaluate(() => window.__systemUI.state.markers.find(m => m.kind === "leg-vector"));
    const burnMap = await page.locator("#map").boundingBox();
    await page.mouse.move(burnMap.x + burn.x, burnMap.y + burn.y); await page.mouse.down();
    await page.mouse.move(burnMap.x + burn.origin.x, burnMap.y + burn.origin.y - 90, { steps: 5 }); await page.mouse.up();
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    const flight = await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs.find(leg => leg.mode === "burn"));
    const rotation = await page.evaluate(() => window.__systemUI.state.viewRotation);
    assert.ok(Math.abs(Math.atan2(Math.sin(flight.heading + rotation - Math.PI / 2), Math.cos(flight.heading + rotation - Math.PI / 2))) < .01);
    assert.ok(flight.power > .5 && flight.power < .6);

    let releaseOld, intercepted;
    const captured = new Promise(resolve => { intercepted = resolve; });
    const hold = new Promise(resolve => { releaseOld = resolve; });
    await page.route("**/api/system/matches/*/preview", async route => {
      const command = route.request().postDataJSON().command;
      if (command.groups[0]?.flight?.legs?.some(leg => leg.mode === "burn" && leg.power === .2)) {
        const response = await route.fetch(); intercepted();
        await hold; await route.fulfill({ response });
      } else await route.continue();
    });
    const power = page.locator("#mapBurnPower");
    await power.fill("20"); await captured;
    assert.equal(await page.isDisabled("#roll"), true);
    await power.fill("80");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    const currentPaths = await page.evaluate(() => JSON.stringify(window.__systemUI.state.paths));
    releaseOld(); await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.paths)), currentPaths, "late preview cannot overwrite a newer draft");
    await page.unroute("**/api/system/matches/*/preview");
    await page.keyboard.press("Escape");
    await openShipTask(page, "captain");
    await page.click("#openCaptainProgram");
    await page.fill("#advanced", "{");
    assert.equal(await page.locator("#advanced").getAttribute("aria-invalid"), "true");
    await page.keyboard.press("Escape");
    await findMapObject(page, "a-2");
    await page.locator("#map").press("n"); await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.some(g => g.shipIds.includes("a-2") && g.flight)), true);
    await page.click("#clearOrders");
    assert.equal(await page.isDisabled("#roll"), true, "clearing drafts also clears explicit fleet acknowledgements");
    await page.click("#continueRemaining");
    assert.equal(await page.isDisabled("#roll"), false);
    assert.ok(await page.evaluate(() => {
      const canvas = document.getElementById("map").getBoundingClientRect(), footer = document.getElementById("commitStrip").getBoundingClientRect();
      return canvas.bottom >= footer.bottom && footer.width < canvas.width &&
        document.elementFromPoint(footer.right - 40, footer.top + 20).closest("footer");
    }), "floating commitment cluster preserves map area and remains above the canvas");

    await clearMapSelection(page);
    assert.equal(await page.locator(".planner").isVisible(), false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.click("[data-glossary]");
    assert.equal(await page.locator(".instrument-help").isVisible(), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".instrument-help").isVisible(), false);
    await page.goto(url + "/game.html");
    await page.waitForFunction(() => window.__gameUI?.state.view);
    const shipId = await page.evaluate(() => window.__gameUI.state.plan.ships.find(s => s.modules.drive >= 2).id);
    await page.locator(`[data-vessel="${shipId}"]`).click();
    const original = await page.evaluate(() => JSON.stringify(window.__gameUI.state.plan.ships));
    await page.locator(`[data-source="${shipId}"][data-module="drive"]`).first().press("Space");
    await page.locator(".new-cluster").press("Enter");
    assert.equal(await page.evaluate(() => window.__gameUI.state.plan.ships.length), JSON.parse(original).length + 1);
    assert.equal(await page.evaluate(() => TacticalGame.validatePlan(window.__gameUI.state.plan).valid), true);
    await page.click("#undoAssembly");
    assert.equal(await page.evaluate(() => JSON.stringify(window.__gameUI.state.plan.ships)), original);
    await page.click("#followBtn"); await page.click("#zoomInBtn");
    assert.equal(await page.evaluate(() => window.__gameUI.state.follow), false);

    assert.equal(await page.locator(".side.left").isVisible(), true);
    await page.locator("[data-vessel]").first().click();
    await page.click("#goBtn"); assert.equal(await page.locator(".side.left").isVisible(), false);
    assert.equal(await page.locator(".side.right").isVisible(), true);
    await page.click("#clearSelection");
    assert.equal(await page.locator(".side.right").isVisible(), false, "deselecting hides the inspector without a window toggle");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
