"use strict";
const { launch, startGameAgainstAutopilot, findMapObject, activeLayer, openMapContext, openShipTask } = require("./helpers/browser.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
test("actual deep arrival vectors and compact target-specific intercept profiles work on desktop", { skip: !chromium }, async () => {
  const shots = path.resolve(".test-work/arrival-intercept-validation");
  await fs.mkdir(shots, { recursive: true });
  const dir = await fs.mkdtemp(path.join(shots, "ui-server-")), server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const url = `http://127.0.0.1:${server.address().port}/system.html`;
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url);
    await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]');
    await page.fill("#pointsBudget", "75"); await startGameAgainstAutopilot(page);
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
    assert.equal(await activeLayer(page), "2");
    assert.equal(await page.evaluate(() => window.__systemUI.state.plan.speed), 240);
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.gateways.filter(g => g.layer === 2).length), 24, "deployment focus preserves all public gateways, including off-screen nodes");
    await page.locator('[data-vessel="a-1"]').click();
    await page.click("#vectorReadout"); await page.fill("#speed", "600");
    assert.equal(await page.evaluate(() => window.__systemUI.state.plan.speed), 600);
    await page.fill("#speed", "240"); await page.locator('[aria-label="Close vector editor"]').click();
    await page.screenshot({ path: path.join(shots, "deep-arrival-desktop.png") });
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning" && !window.__systemUI.state.busy);
    let w = S.create(1573, 12);
    for (const side of ["a", "b"]) {
      const plan = S.observe(w, side).plan;
      plan.ships = [plan.ships[5]];
      if (side === "b") plan.ships[0].modules.capture = 1;
      S.deploy(w, side, plan);
    }
    const ship = w.ships.find(s => s.id === "a-6");
    Object.assign(ship, { x: 0, y: 0, vx: 240, vy: 0 });
    deliverContact(w, { id: "local-estimate", kind: "track", ownerId: ship.id, layer: 2,
      x: 100000, y: 1000, vx: 10, vy: 0, epoch: 0, deliveredAt: 0, observations: 3, positionSigma: 1000, velocitySigma: .1 });
    const player = await page.evaluate(() => window.__systemUI.state.player);
    async function routeFixture(p) {
      await p.route(`**/api/system/matches/${player.matchId}**`, async route => {
        const action = new URL(route.request().url()).pathname.split("/").pop();
        if (["preview", "validate"].includes(action)) {
          const body = route.request().postDataJSON();
          try { await route.fulfill({ json: action === "preview" ? S.preview(w, "a", body.command, { horizon: body.horizon ?? 900 }) :
            S.validateCommands(w, "a", body.command) }); }
          catch (error) { await route.fulfill({ status: 400, json: { error: error.message, issues: error.issues } }); }
        } else await route.fulfill({ json: { ...S.observe(w, "a"), matchId: player.matchId, submitted: false, readiness: { a: false, b: false } } });
      });
    }
    await routeFixture(page); await page.reload();
    await page.waitForFunction(() => window.__systemUI.state.view?.contacts.some(c => c.id === "local-estimate"));
    const targetMenu = async p => {
      await findMapObject(p, "local-estimate");
      await openMapContext(p, "local-estimate", "contact");
    };
    async function chooseProfile(p, profile) {
      await findMapObject(p, "a-6");
      if (await p.locator("#shipRevert").getAttribute("aria-disabled") === "false") await p.click("#shipRevert");
      await targetMenu(p);
      await p.click('[data-context-action="intercept"]');
      assert.equal(await p.getByRole("menuitem").count(), 3);
      await p.click(`[data-context-action="${profile === "combat-flyby" ? "flyby" : profile}"]`);
      await p.locator("#targetParameterValue").press("Enter");
      await openShipTask(p, "flight");
      await p.fill("#interceptRange", "2000");
      await p.waitForFunction(() => !window.__systemUI.state.previewing);
      const data = await p.evaluate(() => window.__systemUI.state.paths.find(p => p.id === "a-6").intercept);
      assert.equal(data?.profile, profile, JSON.stringify(data));
      assert.ok(data.relativeSpeed > 100); assert.ok(data.window.length > 2); assert.equal(data.layer, 2);
      assert.ok(data.projectedTargetSigma >= 1000); assert.match(data.basis, /NOT predicted legal shots/);
      const draft = await p.evaluate(() => window.__systemUI.state.groups.find(g => g.shipIds.includes("a-6")).flight.legs.at(-1));
      assert.equal(draft.relativeSpeed, undefined); assert.equal(draft.contactId, "local-estimate");
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await chooseProfile(page, "least-time");
    await page.screenshot({ path: path.join(shots, "least-time-desktop.png") });
    await chooseProfile(page, "combat-flyby");
    await page.screenshot({ path: path.join(shots, "combat-flyby-desktop.png") });
    await targetMenu(page);
    assert.equal(await page.locator('[data-context-action="strike"]').count(), 0, "a hull without a warhead cannot stage a strike");
    w = S.create(1573, 12);
    for (const side of ["a", "b"]) {
      const p = S.observe(w, side).plan; p.ships = [p.ships[5]];
      p.ships[0].modules = { drive: 2, warhead: 1, ...(side === "b" ? { capture: 1 } : {}) };
      S.deploy(w, side, p);
    }
    Object.assign(w.ships[0], { x: 0, y: 0, vx: 240, vy: 0, layer: 2 });
    deliverContact(w, { id: "local-estimate", kind: "track", ownerId: "a-6", layer: 2,
      x: 30000, y: 600, vx: 20, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: 60, velocitySigma: 1.6 });
    await page.reload();
    await page.waitForFunction(() => window.__systemUI.state.view?.own.some(s => s.modules.warhead));
    await findMapObject(page, "a-6");
    if (await page.locator("#shipRevert").getAttribute("aria-disabled") === "false") await page.click("#shipRevert");
    await targetMenu(page);
    await page.locator('[data-context-action="strike"]').press("Enter");
    await page.locator("#targetParameterValue").press("Enter");
    await page.waitForFunction(() => {
      const s = window.__systemUI.state;
      return !s.previewing && s.paths.some(p => p.intercept?.mode === "strike");
    }, null, { timeout: 120000 });
    assert.equal(await page.locator("#interceptProfileButtons").isVisible(), false);
    assert.equal(await page.locator("#interceptRange").isVisible(), false);
    const strike = await page.evaluate(() => window.__systemUI.state.groups.find(g => g.shipIds.includes("a-6")).flight);
    assert.equal(strike.mode, "strike"); assert.equal(strike.profile, undefined);
    assert.equal(strike.contactId, "local-estimate");
    await openShipTask(page, "flight");
    assert.equal(await page.inputValue("#strikeArm"), "terminal");
    assert.equal(await page.inputValue("#strikeArmRange"), "100");
    await page.selectOption("#strikeArm", "immediate");
    await page.waitForFunction(() => {
      const f = window.__systemUI.state.groups.find(g => g.shipIds.includes("a-6"))?.flight;
      return (f?.legs?.at(-1) ?? f)?.arm === "immediate";
    });
    assert.equal(await page.locator("#strikeArmRangeField").isVisible(), false);
    await page.selectOption("#strikeArm", "terminal");
    await page.fill("#strikeArmRange", "250");
    await page.fill("#fuseRadius", "4");
    await page.waitForFunction(() => {
      const f = window.__systemUI.state.groups.find(g => g.shipIds.includes("a-6"))?.flight;
      const leg = f?.legs?.at(-1) ?? f;
      return leg?.arm === "terminal" && leg.armRange === 250 && leg.fuseRadius === 4;
    });
    await page.waitForFunction(() => {
      const s = window.__systemUI.state;
      return !s.previewing && s.paths.some(p => p.intercept?.mode === "strike");
    }, null, { timeout: 120000 });
    await page.locator("#strikeArm").focus();
    assert.equal(await page.locator("#strikeArm").evaluate(e => e === document.activeElement), true);
    await page.screenshot({ path: path.join(shots, "strike-desktop.png") });
    const metrics = await page.locator("#planning").evaluate(el => {
      const r = el.getBoundingClientRect();
      return { width: r.width, height: r.height, overflow: document.documentElement.scrollWidth > innerWidth };
    });
    assert.ok(metrics.width <= 290 && metrics.height <= 360 && !metrics.overflow);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true });
  }
});
