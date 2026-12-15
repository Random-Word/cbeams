"use strict";
const { findMapObject } = require("../../helpers/browser.cjs");
const { planning } = require("./common.cjs");
module.exports = {
  name: "intercept-verbs", task: "Choose a velocity-matching approach from delivered target evidence.",
  decision: "Which approach is supported without inventing a enemy track?",
  setup: planning,
  steps: [
    { caption: "Seek a delivered ranged enemy for at most three ordinary quiet windows", run: async c => {
      for (let n = 0; n < 3; n++) {
        const own = await c.api("a");
        if (own.contacts.some(t => ["track", "cargo"].includes(t.kind))) break;
        const duration = Number(await c.page.inputValue("#duration"));
        await c.api("b", "orders", { turn: own.turn, command: { duration, groups: [] } });
        await c.click("#roll");
        await c.page.waitForFunction(turn => window.__systemUI.state.view.turn > turn && !window.__systemUI.state.busy, own.turn);
      }
    }, shot: true },
    { caption: "Inspect delivered targets; use friendly fallback if no ranged enemy is available", run: async c => {
      const id = await c.page.evaluate(() => window.__systemUI.state.view.own[0].id);
      await findMapObject(c.page, id); await c.click("#fitSelection");
      for (let n = 0; n < 3; n++) await c.page.locator("#map").press("-");
      c.target = await c.page.evaluate(() => {
        const s = window.__systemUI.state;
        return s.view.contacts.find(t => ["track", "cargo"].includes(t.kind) && t.layer === s.layer) ||
          s.view.own.find(t => !s.selected.has(t.id) && t.layer === s.layer);
      });
      c.assert.ok(c.target, "delivered enemy or reachable friendly target");
      if (["track", "cargo"].includes(c.target.kind)) await findMapObject(c.page, c.target.id);
      // Opening a friendly via the object selector would select it; right-click its delivered map position instead.
      await c.rightClick(await c.mapPoint(c.target));
    }, shot: true },
    { caption: "Choose Match velocity; without a ranged enemy, use friendly Rendezvous / Join instead", run: async c => {
      if (await c.page.locator('[data-context-action="intercept"]').count()) {
        await c.click('[data-context-action="intercept"]');
        c.assert.match(await c.page.textContent('[role="menu"]'), /Least time.*Match velocity.*Flyby/s);
        c.assert.doesNotMatch(await c.page.textContent('[role="menu"]'), /Stealth|PROTOTYPE|Strike/);
        c.assert.ok((await c.page.locator("#commitStrip").boundingBox()).height < 80, "interrupt status remains content-sized");
        await c.shot("intercept-profiles");
        await c.click('[data-context-action="match"]');
      } else {
        c.assert.match(await c.page.textContent('[role="menu"]'), /Rendezvous.*Dock & merge into/s);
        await c.click('[data-context-action="rendezvous"]');
      }
      await c.ready(); c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.view.submitted), false);
    }, shot: true },
  ],
};
