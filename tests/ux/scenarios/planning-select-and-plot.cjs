"use strict";
const { planning, selectShip } = require("./common.cjs");
module.exports = {
  name: "planning-select-and-plot", task: "Select a hull, plot and refine a burn, then commit a turn.",
  decision: "Choose direction and thrust independently of burn duration, retaining the draft on editor close.",
  setup: planning,
  steps: [
    { caption: "Click own ship on the map", run: selectShip, shot: true },
    { caption: "Choose sequential flight from the mission toolbar", run: async c => {
      await c.click('[data-mission="sequence"]');
      c.assert.equal(await c.page.inputValue("#mission"), "sequence");
    }, shot: true },
    { caption: "Focus map → N: add a burn", run: async c => {
      await c.page.locator("#map").focus(); await c.press("n"); await c.ready();
      c.assert.ok(await c.page.evaluate(() => window.__systemUI.state.groups[0]?.flight?.legs.some(l => l.mode === "burn")));
      await c.click("#fitFlight");
    }, shot: true },
    { caption: "Drag the thrust vector handle", run: async c => {
      const h = await c.marker("leg-vector");
      c.before = await c.page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
      await c.drag(h, { x: h.origin.x, y: h.origin.y - 100 }); await c.ready();
      c.assert.notEqual(await c.page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), c.before);
    }, shot: true },
    { caption: "Open manoeuvre precision beside the selected vector", run: async c => {
      await c.click(await c.marker("leg-vector"), { clickCount: 2, delay: 100 });
      c.assert.equal(await c.page.locator("#flightPrecisionDialog").isVisible(), true);
    }, shot: true },
    { caption: "Escape closes precision and preserves the draft", run: async c => {
      const before = await c.page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
      await c.press("Escape");
      c.assert.equal(await c.page.locator("#flightPrecisionDialog").isVisible(), false);
      c.assert.equal(await c.page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), before);
    }, shot: true },
    { caption: "Seal turn; opponent holds orders → wait for next boundary", run: async c => {
      await c.ready();
      const own = await c.api("a"); await c.click("#roll");
      await c.page.waitForFunction(() => window.__systemUI.state.view.submitted);
      await c.api("b", "orders", { turn: own.turn, command: { duration: 30, groups: [] } });
      await c.page.waitForFunction(turn => window.__systemUI.state.view.turn > turn && !window.__systemUI.state.busy, own.turn);
    }, shot: true },
  ],
};
