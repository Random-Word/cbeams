"use strict";
const { planning, selectShip } = require("./common.cjs"), { gateway } = require("./gateway-transit-continue.cjs");
module.exports = {
  name: "relay-guard-prototype", task: "Explore unsupported shuttle and quiet guard plans without issuing misleading orders.",
  decision: "Can the player identify an unsealable prototype, tune its geometry and undo it?",
  setup: planning,
  steps: [
    { caption: "Selected ship → gateway → Relay prototype", expect: { warnings: [/PROTOTYPE/] }, run: async c => {
      await selectShip(c); await gateway(c); await c.click('[data-context-action="relay"]');
      c.assert.equal(await c.page.isDisabled("#roll"), true);
    }, shot: true },
    { caption: "Tune shuttle period and dwell beside its schematic", expect: { warnings: [/PROTOTYPE/] }, run: async c => {
      await c.click("#targetParameterValue"); await c.press("ControlOrMeta+A"); await c.page.keyboard.type("900");
      await c.click("#relayDwell"); await c.press("ControlOrMeta+A"); await c.page.keyboard.type("60");
      c.assert.match(await c.page.textContent("#prototypeWarning"), /PROTOTYPE – cannot seal/);
    }, shot: true },
    { caption: "Undo Relay; Guard drafts a station ring, not a transit", expect: { warnings: [/PROTOTYPE/] }, run: async c => {
      await c.click("#undoTarget"); await gateway(c); await c.click('[data-context-action="guard"]');
      c.assert.equal(await c.page.isDisabled("#roll"), true);
    }, shot: true },
    { caption: "Drag the guard standoff handle; tune optional relocation", expect: { warnings: [/PROTOTYPE/] }, run: async c => {
      const h = await c.marker("target-handle"); await c.drag(h, { x: h.x + 45, y: h.y });
      await c.click("#relocationPeriod"); await c.press("ControlOrMeta+A"); await c.page.keyboard.type("1800");
    }, shot: true },
    { caption: "Undo removes the prototype and its commit warning", run: async c => {
      await c.click("#undoTarget");
      c.assert.equal(await c.page.locator("#prototypeWarning").isVisible(), false);
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.prototypes.length), 0);
    }, shot: true },
  ],
};
