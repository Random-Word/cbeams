"use strict";
const R = require("./regroup-common.cjs");
module.exports = {
  name: "regroup-keyboard", task: "Regroup the fleet without a pointer drag.",
  decision: "Choose a ready destination or split target, with explicit cancellation and Seal.",
  setup: R.setup,
  steps: [
    { caption: "G focuses regrouping; Space picks up and Escape cancels without orders", run: async c => {
      await c.page.locator("#map").focus(); await c.press("g"); await c.press("Space"); await c.press("Escape");
      c.assert.equal(await R.kind(c), undefined);
    }, shot: true },
    { caption: "Space → arrows → Enter transfers the selected module", run: async c => {
      await c.press("Space"); await c.press("ArrowRight"); await c.press("ArrowRight"); await c.press("Enter"); await R.ready(c);
      c.assert.equal(await R.kind(c), "transfer");
    }, shot: true },
    { caption: "Undo; Tab to Split creates a coasting detached-hull draft", run: async c => {
      await R.undo(c); await c.page.locator(R.source).first().focus(); await c.press("Space");
      await c.press("Tab"); await c.press("Tab"); await c.press("Tab"); await c.press("Enter"); await R.ready(c);
      c.assert.equal(await R.kind(c), "separate");
    }, shot: true },
    { caption: "Undo; pick up the whole cluster handle and choose its partner", run: async c => {
      await R.undo(c); await c.page.locator('#regroupClusters [data-vessel="a-1"]').focus(); await c.press("Space");
      await c.press("ArrowRight"); await c.press("Enter"); await R.ready(c); c.assert.equal(await R.kind(c), "dock");
    }, shot: true },
    { caption: "Seal docking through the normal commitment instrument", run: R.seal, shot: true }
  ]
};
