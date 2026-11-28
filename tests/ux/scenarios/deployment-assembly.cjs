"use strict";
const { openMatch, deploy, deploymentReady, assemblyGeometry } = require("./common.cjs");
module.exports = {
  name: "deployment-assembly", task: "Assemble and deploy a fleet within the hardware budget.",
  decision: "Which hardware to refund or purchase before committing the fleet?",
  setup: async () => {},
  steps: [
    { caption: "Open menu → Scenario → new match against external opponent", run: openMatch,
      expect: async c => { c.assert.equal(await c.page.locator(".module-palette").isVisible(), true); await assemblyGeometry(c); }, shot: true },
    { caption: "Inspect module palette and available budget", run: async c => {
      c.initialBudget = await c.page.textContent("#budget"); await c.move('[data-palette="sensor"]');
      c.assert.match(c.initialBudget, /125 \/ 125/);
    }, shot: true },
    { caption: "Select a ship; hover a drive purchase to compare its acceleration", run: async c => {
      const id = await c.page.evaluate(() => window.__systemUI.state.plan.ships.find(s => s.modules.drive < 8).id);
      const hull = `[data-vessel="${id}"]`;
      await c.click(hull); await c.move('[data-palette="drive"]');
      c.assert.match(await c.page.locator(`${hull} .ship-acceleration`).textContent(), /^\d\.\d\d km\/s²$/);
      c.assert.match(await c.page.getAttribute('[data-palette="drive"]', "data-tip"), /\+1 drive → \d\.\d\d km\/s²/);
    }, shot: true },
    { caption: "Refund one sensor module", run: async c => {
      c.initialSensors = await c.page.locator('[data-source][data-module="sensor"]').count();
      await c.click('[data-vessel="a-1"]');
      await c.drag(c.page.locator('[data-source][data-module="sensor"]').first(), "[data-refund]");
      c.refundedBudget = await c.page.textContent("#budget");
      c.assert.notEqual(c.refundedBudget, c.initialBudget);
      c.assert.equal(await c.page.locator('[data-source][data-module="sensor"]').count(), c.initialSensors - 1);
    }, shot: true },
    { caption: "Drag a sensor from the palette onto a ship; inspect the budget", run: async c => {
      const target = c.page.locator('[data-cluster="a-1"]');
      if (await target.count()) await c.drag('[data-palette="sensor"]', target);
      else await c.click('[data-palette="sensor"]');
      c.assert.notEqual(await c.page.textContent("#budget"), c.refundedBudget);
      c.assert.equal(await c.page.locator('[data-source][data-module="sensor"]').count(), c.initialSensors);
      await deploymentReady(c);
    }, shot: true },
    { caption: "Drag to empty schematic space to create a new ship; Undo preserves the budget", run: async c => {
      await c.click('[data-vessel="a-1"]');
      await c.drag(c.page.locator('[data-source="a-1"][data-module="sensor"]').first(), "[data-refund]");
      const count = await c.page.locator("[data-cluster]").count();
      const field = await c.page.locator(".assembly-field").boundingBox();
      await c.drag('[data-palette="sensor"]', { x: field.x + 8, y: field.y + field.height - 8 });
      c.assert.equal(await c.page.locator("[data-cluster]").count(), count + 1);
      await deploymentReady(c);
      await c.click("#undoFleet");
      await c.drag('[data-palette="sensor"]', '[data-cluster="a-1"]');
    }, shot: true },
    { caption: "Transfer a drive between map clusters and undo the regrouping", run: async c => {
      await c.click('[data-vessel="a-1"]');
      await c.drag(c.page.locator('[data-source="a-1"][data-module="drive"]').first(), '[data-cluster="a-2"]');
      c.assert.match(await c.page.textContent("#budget"), /125 \/ 125/);
      await c.click("#undoFleet");
    }, shot: true },
    { caption: "Split a module into a distinct hull sharing the supported fleet entry", run: async c => {
      c.entryBeforeSplit = await c.marker("arrival-entry");
      c.countBeforeSplit = await c.page.locator("[data-cluster]").count();
      c.cameraBeforeSplit = await c.page.evaluate(() => structuredClone(window.__systemUI.state.camera));
      await c.click('[data-vessel="a-1"]');
      await c.drag(c.page.locator('[data-source="a-1"][data-module="drive"]').first(), { x: 900, y: 800 });
      c.splitId = await c.page.evaluate(() => window.__systemUI.state.plan.ships.at(-1).id);
      c.assert.equal(await c.page.locator("[data-cluster]").count(), c.countBeforeSplit + 1);
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.arrivalGroups.length), 1);
      c.assert.deepEqual(await c.page.evaluate(() => window.__systemUI.state.camera), c.cameraBeforeSplit);
      await deploymentReady(c);
    }, shot: true },
    { caption: "Drag the shared entry without recombining hulls; explicitly merge the split hull back", run: async c => {
      const hulls = await c.page.evaluate(() => window.__systemUI.state.plan.ships.map(s => ({ id: s.id, offset: s.offset })));
      const target = await c.page.evaluate(() => {
        const s = window.__systemUI.state, a = s.view.arrival.bearing + .12, r = s.view.arrival.radius;
        return { x: Math.cos(a) * r, y: Math.sin(a) * r, layer: s.view.arrival.layer };
      });
      await c.move(await c.marker("arrival-entry"));
      c.assert.equal(await c.page.locator(".arrival-affected").count(), hulls.length);
      await c.drag(await c.marker("arrival-entry"), await c.mapPoint(target));
      c.assert.deepEqual(await c.page.evaluate(() => window.__systemUI.state.plan.ships.map(s => ({ id: s.id, offset: s.offset }))), hulls);
      c.assert.deepEqual(await c.page.evaluate(() => window.__systemUI.state.camera), c.cameraBeforeSplit);
      await deploymentReady(c);
      const groups = await c.page.evaluate(() => structuredClone(window.__systemUI.state.arrivalGroups));
      await c.drag(`[data-vessel="${c.splitId}"]`, '[data-vessel="a-1"]');
      c.assert.equal(await c.page.locator("[data-cluster]").count(), hulls.length - 1);
      c.assert.deepEqual(await c.page.evaluate(() => window.__systemUI.state.arrivalGroups), groups);
      await c.drag(await c.marker("arrival-entry"), c.entryBeforeSplit);
      await deploymentReady(c);
    }, shot: true },
    { caption: "Drag the group entry along the legal public quadrant, beyond the old window", run: async c => {
      const target = await c.page.evaluate(() => {
        const s = window.__systemUI.state, a = s.view.arrival.bearing + .5, r = s.view.arrival.radius;
        return { x: Math.cos(a) * r, y: Math.sin(a) * r, layer: s.view.arrival.layer };
      });
      await c.drag(await c.marker("arrival-entry"), await c.mapPoint(target));
      c.assert.equal(await c.page.locator("#deploymentPrototype").isVisible(), false);
      await deploymentReady(c);
    }, shot: true },
    { caption: "Undo the entry edit; inspect both public opposing quadrants", run: async c => {
      await c.click("#undoFleet"); await c.click("#fit");
      await deploymentReady(c);
      await assemblyGeometry(c);
    }, shot: true },
    { caption: "Deploy both fleets → planning boundary", run: deploy,
      expect: { warnings: [require("./common.cjs").unrangedFireControlWarning],
        check: async c => c.assert.equal(await c.page.locator(".module-palette").isVisible(), false) }, shot: true },
  ],
};
