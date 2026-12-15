"use strict";
const { findMapObject, openShipTask } = require("../../helpers/browser.cjs");
const { planning, selectShip } = require("./common.cjs"), { gateway } = require("./gateway-transit-continue.cjs");
module.exports = {
  name: "orbit-altitude-drag", task: "Continue a deep-space route into a body orbit and adjust arrival altitude locally.",
  decision: "What altitude should the ship achieve before its next leg?",
  setup: planning,
  steps: [
    { caption: "Plot adjacent transits down to normal space", run: async c => {
      await selectShip(c);
      for (const layer of [1, 0]) { await gateway(c, layer); await c.click('[data-context-action="transit"]'); await c.ready(); }
    }, shot: true },
    { caption: "Right-click a public body → Orbit", run: async c => {
      const id = await c.page.evaluate(() => window.__systemUI.state.view.bodies.find(b => b.kind === "planet").id);
      await findMapObject(c.page, id); await c.rightClick(await c.mapPoint(id));
      await c.click('[data-context-action="orbit"]'); await c.ready();
    }, shot: true },
    { caption: "Drag altitude ring; read synced km beside the handle", run: async c => {
      c.before = await c.page.inputValue("#targetParameterValue");
      const h = await c.marker("target-handle"); await c.drag(h, { x: h.x + 30, y: h.y }); await c.ready();
      c.assert.notEqual(await c.page.inputValue("#targetParameterValue"), c.before);
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.view.submitted), false);
    }, shot: true },
    { caption: "Flight precision agrees with the ring altitude", run: async c => {
      if (!await c.page.isVisible("#flightReadout")) await openShipTask(c.page, "flight");
      await c.click("#flightReadout");
      c.assert.equal(await c.page.inputValue('[data-leg-field="altitude"]'), await c.page.inputValue("#targetParameterValue"));
      await c.press("Escape");
      await c.ready();
      await c.click("#continueRemaining");
      c.assert.equal(await c.page.isDisabled("#roll"), false, await c.page.textContent("#error"));
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.draftError), null, "final orbit draft must be valid");
    }, shot: true },
  ],
};
