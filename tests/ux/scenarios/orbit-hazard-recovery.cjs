"use strict";
const { planning, selectShip } = require("./common.cjs");
const orbit = require("./orbit-altitude-drag.cjs");
module.exports = {
  name: "orbit-hazard-recovery", task: "Recover a deliberately hazardous gateway-to-orbit route without hiding its failed forecast.",
  decision: "Should the player accept a verified alternate gateway while preserving the intended orbit?",
  setup: planning,
  steps: [
    { caption: "Stage two public transits; the forecast is clear before the orbit leg is added",
      run: async c => {
        await selectShip(c);
        for (const id of ["gate-1-2-2-3", "gate-0-1-0-4"]) {
          await c.page.selectOption("#mapObject", id);
          const endpoint = await c.page.evaluate(id => {
            const s = window.__systemUI.state; return s.view.gateways.find(g => g.id === id && g.layer === s.layer);
          }, id);
          await c.rightClick(await c.mapPoint(endpoint)); await c.click('[data-context-action="transit"]'); await c.ready();
        }
        await c.click("#continueRemaining");
        c.assert.equal(await c.page.isDisabled("#roll"), false);
      }, shot: true },
    { caption: "Orbit Ember: acknowledge the intervening star and inspect the verified recovery",
      expect: { warnings: [/intersects Cinder/, /needs correction/] }, run: async c => {
        await orbit.steps[1].run(c);
        await c.page.waitForSelector("#orbitRecovery:not([hidden])");
        c.before = await c.page.evaluate(() => structuredClone(window.__systemUI.state.groups));
        c.assert.equal(c.before[0].flight.legs[1].nodeId, "gate-0-1-0-4", "searching alternatives never changes orders");
        c.assert.match(await c.page.textContent("#error"), /Orbit guidance does not plan around intervening bodies/);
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
    { ...orbit.steps[3], caption: "Precision agrees; the final recovered plan must be sealable" },
  ],
};
