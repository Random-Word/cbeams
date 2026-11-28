"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("task-group planner edits, assignments, synchronization, persistence and live execution", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    const unfold = async type => {
      const section = page.locator(`details[data-section="${type}"]`);
      if (!await section.getAttribute("open")) {
        if (!await section.evaluate(el => el.open)) await section.locator(":scope > summary").click();
      }
    };
    page.on("pageerror", e => errors.push(e.message));
    await page.goto("file://" + path.resolve(__dirname, "../game.html"));
    await page.waitForFunction(() => window.__gameUI?.state.view);
    if (!await page.locator("#operationDetails").evaluate(el => el.open)) await page.click("#operationDetails > summary");
    await page.click('[data-open-dialog="scenarioDialog"]');
    await page.selectOption("#scenarioSel", "shield-break");
    await page.click("#roleDefender");
    await page.click("#scenarioDialog [data-close-dialog]");
    const carrier = await page.evaluate(() => window.__gameUI.state.plan.ships.find(s => s.modules.shield && s.modules.laser).id);
    const others = await page.evaluate(id => window.__gameUI.state.plan.ships.filter(s => s.id !== id)
      .sort((a, b) => Number(!!b.carrierId) - Number(!!a.carrierId)).map(s => s.id), carrier);
    const token = id => page.locator(`[data-vessel="${id}"]`);
    const purchase = type => page.locator(`[data-palette="${type}"]`).click();
    const refund = async type => {
      await token(carrier).focus();
      await page.locator(`[data-source="${carrier}"][data-module="${type}"]`).last().press("Space");
      await page.getByRole("button", { name: "Refund module" }).press("Enter");
    };
    for (const id of others) {
      await token(id).press("Shift+F10");
      await page.getByRole("menuitem", { name: "Disband / refund all" }).click();
    }
    await token(carrier).click();
    for (const [type, wanted] of Object.entries({ drive: 1, sensor: 2, shield: 1, laser: 1, deceiver: 2 })) {
      const old = await page.evaluate(([id, type]) => window.__gameUI.state.plan.ships.find(s => s.id === id).modules[type] || 0, [carrier, type]);
      for (let i = 0; i < Math.abs(wanted - old); i++) await (wanted > old ? purchase(type) : refund(type));
    }
    await page.click("#goBtn");
    for (const type of ["sensor", "deceiver"]) {
      await unfold(type === "sensor" ? "Sensor" : "Deceiver");
      await page.click(`[data-task-enable="${type}"]`);
      await page.click(`[data-task-split="${type}"]`);
      assert.equal(await page.locator(`[data-task-select="${type}"] option`).count(), 2);
    }
    await page.selectOption('[data-task-select="sensor"]', "sensor-all");
    await page.selectOption('[data-path="o.sensor.groups.0.mode"]', "fixed");
    await page.locator('[data-path="o.sensor.groups.0.active"]').uncheck();
    await page.selectOption('[data-task-select="sensor"]', "sensor-1");
    await page.fill('[data-path="o.sensor.groups.1.name"]', "Focused painting");
    await page.fill('[data-path="o.sensor.groups.1.schedule.period"]', "4");
    await page.locator('[data-path="o.sensor.groups.1.schedule.duty"]').fill("50");
    await page.selectOption('[data-path="o.deceiver.groups.1.effect"]', "jam");
    await page.selectOption('[data-task-select="deceiver"]', "deceiver-all");
    await page.selectOption('[data-path="o.deceiver.groups.0.effect"]', "conceal");
    await unfold("Shield");
    await page.selectOption('[data-path="o.shield.strategy"]', "sync-open");
    await page.selectOption('[data-path="o.shield.syncSystem"]', "sensor");
    await page.selectOption('[data-path="o.shield.syncGroupId"]', "sensor-1");
    await unfold("Laser");
    await page.selectOption('[data-path="o.laser.shieldPriority"]', "avoid");
    await page.click("#operationDetails > summary"); await page.click("#editFleet");
    await purchase("sensor");
    await refund("sensor");
    await page.click("#goBtn");
    assert.equal(await page.evaluate(() => TacticalGame.validatePlan(window.__gameUI.state.plan).valid), true);
    const before = await page.evaluate(() => JSON.stringify(window.__gameUI.state.plan));
    await page.reload();
    await page.waitForFunction(() => window.__gameUI?.state.view);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => JSON.stringify(window.__gameUI.state.plan)), before);
    await page.evaluate(id => window.__gameUI.selectShip(id), carrier);
    await unfold("Sensor");
    await page.selectOption('[data-task-select="sensor"]', "sensor-1");
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__gameUI.handles().find(h => h.kind === "sensor")?.groupId), "sensor-1");
    await page.click("#goBtn");
    await page.waitForFunction(() => window.__gameUI.state.phase === "orders", null, { timeout: 120000 });
    const inventory = await page.evaluate(id => window.__gameUI.ships().find(s => s.id === id).inventory, carrier);
    assert.equal(inventory.filter(m => m.type === "sensor").length, 2);
    await unfold("Sensor");
    await page.selectOption('[data-task-select="sensor"]', "sensor-1");
    await page.click('[data-task-merge="sensor"]');
    assert.equal(await page.locator('[data-task-select="sensor"] option').count(), 1);
    assert.equal(await page.evaluate(id => window.__gameUI.state.ordersById[id].sensor.groups[0].moduleIds.length, carrier), 2);
    await page.click("#goBtn");
    await page.waitForFunction(() => window.__gameUI.state.phase === "replay", null, { timeout: 120000 });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
