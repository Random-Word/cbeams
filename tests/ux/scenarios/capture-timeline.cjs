"use strict";
const { planning } = require("./common.cjs");
const { clearMapSelection, openShipTask } = require("../../helpers/browser.cjs");
const Play = require("../../../play-state.js");
module.exports = {
  name: "capture-timeline", task: "Compare an own extraction task with the remaining match time.",
  decision: "Does this capture route leave sufficient time to excavate, couple and escape?",
  setup: async c => {
    c.setupTimeLimit = 21600;
    await planning(c);
    const o = await c.api("a"), ship = o.own[0], bodyId = o.publicRelicSites[0].bodyId;
    const route = Play.publicRoutes(Play.commander(o), ship, bodyId).routes[0];
    const legs = [...route.steps.map(s => ({ mode: "translate", nodeId: s.nodeId, toLayer: s.toLayer, timeout: 21600 })),
      { mode: "capture", bodyId, timeout: 21600 }];
    await c.api("a", "orders", { turn: o.turn, command: { duration: 60, groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs } }] } });
    await c.api("b", "orders", { turn: o.turn, command: { duration: 60, groups: [] } });
    await c.page.reload(); await c.waitPhase("planning");
  },
  steps: [
    { caption: "An unselected at-risk extraction has one compact attention entry", run: async c => {
      c.assert.equal(await c.page.locator("#extractionAlert").isVisible(), true);
      c.assert.match(await c.page.textContent("#extractionAlert"), /Est\. extraction.*left/);
      c.assert.doesNotMatch(await c.page.textContent("#extractionAlert"), /travel|dig|couple|escape/);
      c.assert.equal(await c.page.locator("#extractionAlert button").count(), 1);
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.selected.size), 0);
      c.assert.equal(await c.page.locator(".planner").isVisible(), false);
      const rect = await c.page.locator("#extractionAlert").boundingBox();
      c.assert.ok(rect.width <= 580 && rect.height < 80);
      await c.saveJSON("attention-metrics", rect);
    }, shot: true },
    { caption: "Reviewing the warning selects its ship without changing standing orders", run: async c => {
      const before = await c.page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
      await c.page.locator("#extractionAlert button").first().focus(); await c.press("Enter");
      await openShipTask(c.page, "flight");
      c.assert.match(await c.page.textContent("#siteTelemetry"), /Est\. extraction/);
      c.assert.doesNotMatch(await c.page.textContent("#extractionAlert"), /Est\.|travel|dig|couple|escape/);
      c.assert.doesNotMatch(await c.page.textContent("#objectiveInstrument"), /Est\.|travel|dig|couple|escape/);
      c.assert.equal(await c.page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), before);
    }, shot: true },
    { caption: "Clearing selection cannot hide the consequential time-risk warning", run: async c => {
      await clearMapSelection(c.page);
      c.assert.equal(await c.page.locator("#extractionAlert").isVisible(), true);
      c.assert.match(await c.page.textContent("#extractionAlert"), /Est\. extraction.*left/);
    }, shot: true },
    { caption: "A module-local extractor out of position reports a nearby reason and recovery without changing its flight", run: async c => {
      let o = await c.api("a"), ship = o.own[0];
      // This transit crosses the default 14-hull fleets' close engagement. Its
      // synchronous 60 s tactical resolutions currently take about 60-80 s of
      // wall time, so the long resolution is bounded separately here.
      for (let i = 0; i < 240 && ship.layer !== 0 && o.time < 14400; i++) {
        const duration = Math.min(900, o.commandLimits.maxDuration);
        await c.api("a", "orders", { turn: o.turn, command: { duration, groups: [] } });
        await c.api("b", "orders", { turn: o.turn, command: { duration, groups: [] } }, { timeoutMs: 300000 });
        o = await c.api("a"); ship = o.own[0];
      }
      c.assert.equal(ship.layer, 0, "The original public route must actually reach realspace before tasking capture hardware.");
      const module = ship.inventory.find(m => m.type === "capture" && m.hp > 0), bodyId = o.publicRelicSites[1].bodyId;
      await c.api("a", "orders", { turn: o.turn, command: { duration: 60, groups: [{
        shipIds: [ship.id], flight: { mode: "coast" }, moduleMissions: { [module.id]: { mode: "capture", bodyId } },
      }] } });
      await c.api("b", "orders", { turn: o.turn, command: { duration: 60, groups: [] } });
      await c.page.reload(); await c.waitPhase("planning");
      c.assert.match(await c.page.textContent("#extractionAlert"), /Capture out of position/);
      c.assert.equal(await c.page.locator("#extractionAlert button").count(), 1);
      await c.click("#commitPhase");
      const interrupted = await c.page.textContent("#commitStatus");
      c.assert.match(interrupted, /INTERRUPTED.*Pathfinder Lead.*Capture out of position/);
      c.assert.ok(interrupted.includes(o.bodies.find(b => b.id === bodyId).name));
      c.assert.doesNotMatch(interrupted, /own\[\]|\.(?:reason|action)|Read /);
      const clearance = await c.page.evaluate(() => ({
        alert: document.querySelector("#extractionAlert").getBoundingClientRect().bottom,
        scrubber: document.querySelector("#timeScrubber").getBoundingClientRect().top,
      }));
      c.assert.ok(clearance.alert < clearance.scrubber, "The stall warning must not be hidden beneath the time scrubber.");
      await c.page.locator("#extractionAlert button").first().focus(); await c.press("Enter");
      await openShipTask(c.page, "flight");
      c.assert.match(await c.page.textContent("#siteTelemetry"), /Capture out of position.*[Pp]review/);
      c.assert.ok((await c.page.textContent("#siteTelemetry")).includes(o.bodies.find(b => b.id === bodyId).name),
        "The recovery names the actual module-local target, not the hull's unrelated standing flight.");
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.view.own[0].flight.mode), "coast");
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.groups.length), 0);
      c.assert.doesNotMatch(await c.page.textContent("#extractionAlert"), /Est\.|travel|dig|couple|escape/);
      c.assert.doesNotMatch(await c.page.textContent("#objectiveInstrument"), /Est\.|travel|dig|couple|escape/);
    }, expect: { warnings: [/Capture out of position/] }, shot: true },
    { caption: "Clearing the stalled ship restores one compact risk warning, not duplicate breakdowns", run: async c => {
      await clearMapSelection(c.page);
      c.assert.equal(await c.page.locator("#extractionAlert button").count(), 1);
      c.assert.match(await c.page.textContent("#extractionAlert"), /Capture out of position.*Est\. extraction.*left/);
      c.assert.doesNotMatch(await c.page.textContent("#extractionAlert"), /travel|dig|couple|escape/);
      c.assert.equal(await c.page.locator(".planner").isVisible(), false);
    }, shot: true },
  ],
};
