"use strict";
const { openMatch, deploy } = require("./common.cjs");
module.exports = {
  name: "deployment-keyboard", task: "Assemble using only keyboard pickup and spatial targets.",
  decision: "Transfer a module, cancel a purchase, then refund and replace hardware before deploying.",
  setup: async () => {},
  steps: [
    { caption: "Open the deployment schematic", run: openMatch, shot: true },
    { caption: "Space picks up a drive; arrows choose the second ship; Enter transfers", run: async c => {
      c.before = await c.page.evaluate(() => structuredClone(window.__systemUI.state.plan));
      await c.page.locator('[data-vessel="a-1"]').focus();
      await c.page.locator('[data-source="a-1"][data-module="drive"]').first().waitFor({ state: "visible" });
      await c.page.locator('[data-source="a-1"][data-module="drive"]').first().focus();
      await c.press("Space"); await c.press("ArrowRight"); await c.press("ArrowRight"); await c.press("Enter");
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.plan.ships[1].modules.drive), c.before.ships[1].modules.drive + 1);
    }, shot: true },
    { caption: "Undo, then cancel a keyboard palette purchase with Escape", run: async c => {
      await c.click("#undoFleet"); await c.page.locator('[data-palette="sensor"]').focus();
      await c.press("Space"); await c.press("Tab"); await c.press("Escape");
      c.assert.deepEqual(await c.page.evaluate(() => window.__systemUI.state.plan), c.before);
    }, shot: true },
    { caption: "Refund via the keyboard target, then replace the sensor", run: async c => {
      await c.page.locator('[data-vessel="a-1"]').focus();
      await c.page.locator('[data-source="a-1"][data-module="sensor"]').first().focus(); await c.press("Space");
      await c.page.locator("[data-refund]").focus(); await c.press("Enter");
      await c.page.locator('[data-palette="sensor"]').focus(); await c.press("Space");
      await c.page.locator('[data-vessel="a-1"]').focus(); await c.press("Enter");
      c.assert.deepEqual(await c.page.evaluate(() => window.__systemUI.state.plan), c.before);
    }, shot: true },
    { caption: "Deploy the keyboard-assembled fleet", run: deploy, shot: true },
  ],
};
