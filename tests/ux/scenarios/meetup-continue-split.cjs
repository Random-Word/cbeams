"use strict";
const { findMapObject } = require("../../helpers/browser.cjs");
const { openMatch, deploy } = require("./common.cjs");
const { diagnostics } = require("../../helpers/browser.cjs");
module.exports = {
  name: "meetup-continue-split", task: "Form two ships, then append a leg for one of them.",
  decision: "Which hulls should continue after their synchronized arrival?",
  setup: async c => {
    c.browserProblems = diagnostics(c.page);
    await openMatch(c);
    for (let i = await c.page.locator("[data-vessel]").count(); i >= 3; i--) {
      await c.move(`[data-cluster="a-${i}"]`); await c.page.locator(`[data-remove="a-${i}"]`).click();
    }
    await c.page.evaluate(() => {
      const s = window.__systemUI.state;
      const spent = s.plan.ships.reduce((n, ship) => n + Object.entries(ship.modules).reduce((n, [type, count]) => n + s.view.costs[type] * count, 0), 0);
      s.plan.ships[0].modules.drive += s.view.rules.budget - spent;
    });
    for (const [id, offset] of [["a-1", "-5000"], ["a-2", "5000"]]) {
      await c.click(`[data-vessel="${id}"]`); await c.click("#vectorReadout");
      await c.page.fill("#formationOffset", offset); await c.page.locator("#formationOffset").dispatchEvent("change");
      await c.page.fill("#speed", "0"); await c.page.locator("#speed").dispatchEvent("change");
      await c.click('[aria-label="Close vector editor"]');
    }
    await deploy(c);
    await findMapObject(c.page, "a-1"); await c.click("#fitSelection");
    await c.click("#setupOptions > summary"); await c.click("#setupOptions details > summary");
    await c.click('[data-ship="a-2"]'); await c.click("#setupOptions > summary"); await c.click("#fitSelection");
  },
  steps: [
    { caption: "Meet / Form here adds a normal Flight leg", run: async c => {
      const r = await c.page.locator("#map").boundingBox();
      await c.rightClick({ x: r.x + r.width * .58, y: r.y + r.height * .40 });
      await c.click('[data-context-action="meet"]'); await c.ready();
      c.assert.match(await c.page.textContent("#flightLegs"), /1.*Form up/);
      c.assert.equal(await c.page.getAttribute("#roll", "aria-disabled"), "false");
    }, shot: true },
    { caption: "Edit the slots without leaving Flight or moving either ship", run: async c => {
      await c.click("#editFormation");
      const token = c.page.locator('[data-formation-ship="a-2"]');
      await token.focus(); await c.press("ArrowDown"); await c.ready();
      c.assert.equal(await c.page.getAttribute('[data-formation-pattern="custom"]', "aria-pressed"), "true");
      c.assert.match(await c.page.textContent("#formationSummary"), /spread.*slowest/);
      await c.click("#closeFormation");
      c.assert.match(await c.page.textContent("#flightLegs"), /1.*Form up/);
    }, shot: true },
    { caption: "Select only the departing ship and append a timed coast", run: async c => {
      await findMapObject(c.page, "a-2");
      await c.click("#addCoast"); await c.ready();
      const flights = await c.page.evaluate(() => Object.fromEntries(window.__systemUI.state.groups.flatMap(g =>
        g.shipIds.map(id => [id, g.flight.legs.map(l => l.mode)]))));
      c.assert.deepEqual(flights, { "a-1": ["formation"], "a-2": ["formation", "coast"] });
      c.assert.equal(await c.page.getAttribute("#roll", "aria-disabled"), "false");
      c.assert.deepEqual(c.browserProblems, []);
    }, shot: true },
  ],
};
