"use strict";
const { findMapObject, openShipTask } = require("../../helpers/browser.cjs");
const { planning, selectShip } = require("./common.cjs");
const orbit = require("./orbit-altitude-drag.cjs");
module.exports = {
  name: "orbit-hazard-recovery", task: "Recover a deliberately hazardous gateway-to-orbit route without hiding its failed forecast.",
  decision: "Should the player accept a verified alternate gateway while preserving the intended orbit?",
  setup: async c => {
    // Keep an actual intervening surface in both the displayed and worker geometry.
    await c.page.route(/\/api\/system\/matches\/[^/?]+(?:\/planning-world)?$/, async route => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const json = await response.json();
      const star = (json.world ?? json).bodies?.find(body => body.id === "star");
      if (star) star.radius = 350000;
      return route.fulfill({ response, json });
    });
    await planning(c);
  },
  steps: [
    { caption: "Stage two public transits and inspect the predicted impact after the second exit",
      run: async c => {
        await selectShip(c);
        for (const id of ["gate-1-2-2-3", "gate-0-1-0-4"]) {
          await findMapObject(c.page, id);
          const endpoint = await c.page.evaluate(id => {
            const s = window.__systemUI.state; return s.view.gateways.find(g => g.id === id && g.layer === s.layer);
          }, id);
          await c.rightClick(await c.mapPoint(endpoint)); await c.click('[data-context-action="transit"]'); await c.ready();
        }
        await c.click("#continueRemaining");
        c.assert.equal(await c.page.isDisabled("#roll"), true);
        c.assert.match(await c.page.textContent("#shipBlockerText"), /Surface impact · Cinder/);
      }, shot: true },
    { caption: "Orbit Ember: acknowledge the intervening star and inspect the verified recovery",
      run: async c => {
        await orbit.steps[1].run(c);
        await c.click("#commitPhase");
        await c.page.waitForSelector("#orbitRecovery:not([hidden])");
        c.before = await c.page.evaluate(() => structuredClone(window.__systemUI.state.groups));
        c.assert.equal(c.before[0].flight.legs[1].nodeId, "gate-0-1-0-4", "searching alternatives never changes orders");
        c.assert.match(await c.page.textContent("#commitRouteFailures"), /Surface impact · Cinder/);
      }, shot: true },
    { caption: "One click chooses a clear alternate exit; the complete orbit forecast is valid but unsealed", run: async c => {
      await c.click("#orbitRecovery"); await c.ready();
      const after = await c.page.evaluate(() => ({ groups: window.__systemUI.state.groups,
        path: window.__systemUI.state.paths.find(p => p.id === "a-1"), submitted: window.__systemUI.state.view.submitted }));
      const expected = structuredClone(c.before); expected[0].flight.legs[1].nodeId = after.groups[0].flight.legs[1].nodeId;
      c.assert.notEqual(expected[0].flight.legs[1].nodeId, "gate-0-1-0-4");
      c.assert.deepEqual(after.groups, expected);
      c.assert.equal(after.path.failure, null);
      c.assert.ok(after.path.transitions.some(t => t.index === 2), "the orbit goal is actually forecast to complete");
      c.assert.equal(after.submitted, false);
      c.assert.equal(await c.page.isDisabled("#roll"), false);
    }, shot: true },
    { ...orbit.steps[2], caption: "Drag the recovered orbit altitude; its new forecast must remain valid" },
    { caption: "Precision agrees; the final recovered plan must be sealable", run: async c => {
      if (await c.page.isVisible("#commitStatus")) await c.click("#commitPhase");
      await openShipTask(c.page, "flight");
      await c.page.locator("#flightReadout").press("Enter");
      c.assert.equal(await c.page.inputValue('[data-leg-field="altitude"]'), await c.page.inputValue("#targetParameterValue"));
      await c.press("Escape");
      await c.ready();
      c.assert.equal(await c.page.isDisabled("#roll"), false);
    }, shot: true },
  ],
};
