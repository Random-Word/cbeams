"use strict";
const R = require("./regroup-common.cjs");
module.exports = {
  name: "regroup-split-merge",
  task: "Redistribute existing hardware between physically coupled own ships.",
  decision: "Transfer a module, detach a coasting hull or dock the complete grouping?",
  setup: R.setup,
  steps: [
    { caption: "Inspect delivered range, velocity and coupling readiness", run: async c => {
      const name = await c.page.evaluate(() => window.__systemUI.state.view.own.find(s => s.id === "a-2").name);
      c.assert.match(await c.page.textContent('[data-regroup-link="a-2"]'), new RegExp(`${name} · 0.3 km · 0.000 km/s · ready`));
      await R.presentation(c);
    }, shot: true },
    { caption: "Drag one physical module onto the eligible partner", run: async c => {
      await c.drag(c.page.locator(R.source).first(), R.target); await R.ready(c);
      c.assert.equal(await R.kind(c), "transfer");
    }, shot: true },
    { caption: "Undo transfer; split a module at unchanged pose and velocity", run: async c => {
      await R.undo(c); await c.drag(c.page.locator(R.source).first(), "#regroupClusters .new-cluster"); await R.ready(c);
      c.assert.equal(await R.kind(c), "separate");
    }, shot: true },
    { caption: "Undo split; drag the whole cluster handle to stage physical docking", run: async c => {
      await R.undo(c); await c.drag('#regroupClusters [data-vessel="a-1"]', R.target); await R.ready(c);
      c.assert.equal(await R.kind(c), "dock");
    }, shot: true },
    { caption: "Seal the ordinary reconfigure draft; no hardware moves before execution", run: R.seal, shot: true }
  ]
};
