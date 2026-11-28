"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
test("three-relic score is a tiny map affordance; selection/cargo context survives desktop", { skip: !chromium }, async () => {
  const shots = path.resolve(".test-work/three-relic-validation");
  await fs.mkdir(shots, { recursive: true });
  const dir = await fs.mkdtemp(path.join(shots, "ui-server-")), server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.locator("#scenarioDialog").waitFor({ state: "visible" }); await page.keyboard.press("Escape");
    await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]'); await page.click("#newMatch");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
    assert.equal(await page.locator("#objectiveScore").isHidden(), true);
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning" && !window.__systemUI.state.busy);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.view.objectives), { total: 3, target: 2, score: { a: 0, b: 0 } });
    assert.match(await page.textContent("#objectiveScore"), /Extracted 0 \/ 2 · Opp 0/);
    assert.match(await page.getAttribute("#objectiveScore", "aria-label"), /First to 2 of 3/);
    assert.equal(await page.locator(".planner").isHidden(), true);
    await page.screenshot({ path: path.join(shots, "three-relic-unknown-desktop.png") });
    await page.click("#objectiveScore"); assert.equal(await page.locator("#evidenceDialog").isVisible(), true);
    assert.match(await page.textContent("#evidenceDialog"), /first does not end the match/);
    await page.locator("#evidenceDialog [data-close-dialog]").click();
    const w = S.create(1573, 12, { arrivalScenario: "legacy-normal", objectiveVisibility: "public-v1" });
    for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
    const courier = w.ships.find(s => s.id === "a-1"), worker = w.ships.find(s => s.id === "a-5");
    function orbit(ship, bodyId) {
      const body = w.bodies.find(b => b.id === bodyId), p = S.bodyPose(w.bodies, bodyId, w.time);
      Object.assign(ship, { x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy,
        flight: { mode: "capture", bodyId, startedAt: 0 } });
    }
    orbit(courier, w.relics[0].bodyId); orbit(worker, w.relics[1].bodyId); S.capture(w, 0);
    w.time = S.RULES.excavationDwell; orbit(courier, w.relics[0].bodyId); orbit(worker, w.relics[1].bodyId); S.capture(w, w.time);
    worker.flight = { mode: "coast" }; S.capture(w, 0);
    w.time += S.RULES.captureDwell; orbit(courier, w.relics[0].bodyId); S.capture(w, S.RULES.captureDwell);
    orbit(worker, w.relics[1].bodyId); S.capture(w, 0);
    const player = await page.evaluate(() => window.__systemUI.state.player);
    await page.route(`**/api/system/matches/${player.matchId}**`, async route => {
      const action = new URL(route.request().url()).pathname.split("/").pop();
      if (action === "preview") {
        const body = route.request().postDataJSON();
        try { await route.fulfill({ json: S.preview(w, "a", body.command, { horizon: body.horizon ?? 30 }) }); }
        catch (error) { await route.fulfill({ status: 400, json: { error: error.message, issues: error.issues } }); }
      } else await route.fulfill({ json: { ...S.observe(w, "a"), matchId: player.matchId, submitted: false,
        readiness: { a: false, b: false } } });
    });
    await page.reload(); await page.waitForFunction(time => window.__systemUI.state.view?.time === time, w.time);
    await page.selectOption("#mapObject", "a-5"); await page.click("#fitSelection");
    assert.match(await page.textContent("#siteTelemetry"), /COUPLING/);
    assert.ok((await page.textContent("#siteTelemetry")).includes(
      `${S.RULES.excavationDwell.toLocaleString("en-US")} / ${S.RULES.excavationDwell}`));
    assert.equal(await page.locator("#cargoField").isHidden(), true, "hidden opponent cargo has no targeting affordance");
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.relic.ownCargo.length), 1);
    await page.screenshot({ path: path.join(shots, "three-relic-coupling-desktop.png") });
    assert.equal(await page.locator(".capture-arc").count(), 1, "only the player's active known work is shown");
    assert.ok(await page.evaluate(() => {
      const a = document.querySelector(".capture-arc").getBoundingClientRect(), p = document.querySelector(".planner").getBoundingClientRect();
      return a.right <= p.left || a.left >= p.right || a.bottom <= p.top || a.top >= p.bottom;
    }), "capture arc docks to the hull when the body is covered by its instrument");
    await page.locator(".capture-arc").focus();
    assert.match(await page.textContent("#instrument-tip"), /Coupling.*remaining if uninterrupted/s);
    if (process.env.COMMAND_SHOTS) {
      await fs.mkdir(process.env.COMMAND_SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.COMMAND_SHOTS, "capture-progress-engine-fixture.png") });
    }
    await page.click("#fitSelection");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const size = await page.locator("#objectiveScore").boundingBox(); assert.ok(size.width < 300 && size.height < 48);
    const planner = await page.locator(".planner").boundingBox();
    assert.ok(size.y + size.height <= planner.y || size.y >= planner.y + planner.height ||
      size.x + size.width <= planner.x || size.x >= planner.x + planner.width,
    "selected panel cannot occlude mandatory extraction score");
    await page.click("#clearSelection"); assert.equal(await page.locator(".planner").isHidden(), true);

    await page.selectOption("#mapObject", "a-1"); await page.click("#fitSelection");
    await page.click("#clearSelection");
    const marker = await page.evaluate(() => window.__systemUI.state.markers.find(m => m.id === "a-1"));
    const canvas = await page.locator("#map").boundingBox();
    await page.mouse.click(canvas.x + marker.x, canvas.y + marker.y);
    assert.match(await page.textContent("#siteTelemetry"), /CARGO ACQUIRED/);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true });
  }
});
