"use strict";
const { findMapObject } = require("../../helpers/browser.cjs");
const { planning, selectShip } = require("./common.cjs");
const flight = c => c.page.evaluate(() => window.__systemUI.state.groups[0]?.flight);
module.exports = {
  name: "emergency-power", task: "Overdrive a burn, choose an emergency preset and read own drive heat after a burnout.",
  decision: "Is the extra thrust worth the forecast burnout risk?",
  setup: planning,
  steps: [
    { caption: "Select a hull: emergency power and presets sit in the command cluster", run: async c => {
      await selectShip(c);
      c.assert.equal(await c.page.locator('[data-power="emergency"]').isVisible(), true);
      c.assert.equal(await c.page.locator('[data-power="evasive"]').getAttribute("aria-disabled"), "false");
    }, shot: true },
    { caption: "Plot a burn, then E engages emergency power on that leg", run: async c => {
      await c.click('[data-mission="sequence"]');
      await c.page.locator("#map").focus(); await c.press("n"); await c.ready();
      await c.page.locator("#map").focus(); await c.press("e"); await c.ready();
      for (let n = 0; n < 10; n++) await c.press("Alt+ArrowUp");
      await c.ready();
      const legs = (await flight(c))?.legs || [];
      c.assert.ok(legs.some(l => l.mode === "burn" && l.emergencyPower === true), "burn leg carries emergencyPower");
      await c.page.waitForFunction(() => window.__systemUI.state.paths.some(p => p.heat?.peakHeat > 0));
      await c.click("#fitFlight");
      c.assert.equal(await c.page.locator('[data-power="emergency"]').getAttribute("aria-pressed"), "true");
    }, shot: true },
    { caption: "Terminal preset needs an explicit delivered contact", run: async c => {
      const terminal = c.page.locator('[data-power="terminal"]');
      if (await terminal.getAttribute("aria-disabled") === "true") {
        c.assert.match(await terminal.getAttribute("aria-description"), /delivered ranged contact/);
        await c.move('[data-power="terminal"]');
      } else {
        await c.click('[data-power="terminal"]');
        c.assert.equal(await c.page.inputValue("#mission"), "intercept");
      }
    }, shot: true },
    { caption: "X: evasive manoeuvre on emergency power", run: async c => {
      await c.press("Escape");
      await c.page.locator("#map").focus(); await c.press("x"); await c.ready();
      const f = await flight(c);
      c.assert.equal(f.mode, "evasive"); c.assert.equal(f.emergencyPower, true); c.assert.equal(f.duration, 120);
      c.assert.equal(await c.page.locator('[data-power="evasive"]').getAttribute("aria-pressed"), "true");
    }, shot: true },
    { caption: "Sustain full emergency thrust until a drive burns out", run: async c => {
      // Evasive jinks overdrive only part of the time; a sustained full burn reaches burnout within one long rollout.
      await c.click('[data-mission="burn"]'); await c.ready();
      await c.page.fill("#burnDuration", "3600"); await c.ready();
      if ((await flight(c))?.emergencyPower !== true) { await c.page.locator("#map").focus(); await c.press("e"); await c.ready(); }
      c.assert.equal((await flight(c))?.emergencyPower, true);
      for (let n = 0; n < 6; n++) {
        const own = await c.api("a");
        if (own.own.some(s => s.inventory.some(m => Number.isFinite(m.burnedOutAt)))) break;
        const duration = Math.min(900, own.commandLimits?.maxDuration ?? 900);
        if (await c.page.locator(`#duration option[value="${duration}"]`).count()) { await c.page.selectOption("#duration", String(duration)); await c.ready(); }
        await c.click("#roll");
        await c.page.waitForFunction(() => window.__systemUI.state.view.submitted || window.__systemUI.state.view.turn);
        await c.api("b", "orders", { turn: own.turn, command: { duration, groups: [] } });
        await c.page.waitForFunction(turn => window.__systemUI.state.view.turn > turn && !window.__systemUI.state.busy, own.turn, { timeout: 120000 });
      }
      const own = await c.api("a");
      c.assert.ok(own.own.some(s => s.inventory.some(m => Number.isFinite(m.burnedOutAt))), "a drive burned out");
      const id = own.own.find(s => s.inventory.some(m => Number.isFinite(m.burnedOutAt))).id;
      if (!await c.page.evaluate(id => window.__systemUI.state.selected.has(id), id)) {
        await findMapObject(c.page, id);
      }
      await c.click("#fitSelection");
      c.assert.match(await c.page.textContent("#selectedHeat"), /BURNT OUT/);
    }, shot: true },
  ],
};
