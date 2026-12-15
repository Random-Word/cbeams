"use strict";
const { findMapObject, activeLayer } = require("../../helpers/browser.cjs");
const { planning, selectShip } = require("./common.cjs");
async function gateway(c, destination) {
  const g = await c.page.evaluate(destination => {
    const s = window.__systemUI.state, ship = s.view.own.find(s => window.__systemUI.state.selected.has(s.id));
    const origin = s.exitMarkers.findLast(m => m.layer === s.layer && m.shipIds.includes(ship.id)) || ship;
    return s.view.gateways.filter(g => g.layer === s.layer && (destination === undefined || g.toLayer === destination))
      .sort((a, b) => Math.hypot(a.x - origin.x, a.y - origin.y) - Math.hypot(b.x - origin.x, b.y - origin.y))[0];
  }, destination);
  c.assert.ok(g, "adjacent public gateway exists");
  await findMapObject(c.page, g.id);
  // Duplicate IDs describe both public endpoints. Use the current endpoint explicitly.
  await c.rightClick(await c.mapPoint(g));
  return g;
}
module.exports = {
  name: "gateway-transit-continue", task: "Plot a gateway crossing and continue manoeuvring from its exit.",
  decision: "Does the next manoeuvre begin on the destination layer without issuing an order yet?",
  setup: planning,
  steps: [
    { caption: "Select a ship; inspect target verbs at a gateway", run: async c => { await selectShip(c); c.node = await gateway(c, 1); }, shot: true },
    { caption: "Transit → destination layer and exit marker; still an unsealed draft", run: async c => {
      await c.click('[data-context-action="transit"]'); await c.ready();
      c.assert.equal(await activeLayer(c.page), String(c.node.toLayer));
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.view.submitted), false);
      c.panelBeforeBurn = await c.page.locator(".planner").boundingBox();
    }, shot: true },
    { caption: "Add a burn after the gateway goal", run: async c => {
      await c.click("#addBurn"); await c.ready();
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.plot.legs.at(-1).mode), "burn");
      c.assert.equal(await c.page.isVisible("#plotNote"), false, "routine plotting instructions stay in help, not the panel");
      c.assert.ok(Math.abs((await c.page.locator(".planner").boundingBox()).x - c.panelBeforeBurn.x) < 2,
        "continuing the route keeps the editor stable while its control has focus");
      await c.click("#fitFlight");
      const r = await c.page.locator(".planner").boundingBox();
      c.assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= 1920 && r.y + r.height <= 1080,
        "explicit Fit may re-anchor the callout but keeps it fully on-screen");
    }, shot: true },
    { caption: "Seal the continued route", run: async c => {
      await c.ready();
      c.assert.equal(await c.page.isDisabled("#roll"), false, await c.page.textContent("#error"));
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.draftError), null, "continued route must be valid before sealing");
      await c.click("#roll"); await c.page.waitForFunction(() => window.__systemUI.state.view.submitted);
    }, shot: true },
  ],
  gateway,
};
