"use strict";
const { findMapObject, openShipTask } = require("../../helpers/browser.cjs");
const { openMatch, deploy } = require("./common.cjs");
async function setup(c) {
  await openMatch(c);
  for (let i = await c.page.locator("[data-vessel]").count(); i >= 3; i--) {
    await c.move(`[data-cluster="a-${i}"]`);
    await c.page.locator(`[data-remove="a-${i}"]`).click();
  }
  await c.page.evaluate(() => {
    const s = window.__systemUI.state;
    const spent = s.plan.ships.reduce((n, ship) => n + Object.entries(ship.modules).reduce((n, [type, count]) => n + s.view.costs[type] * count, 0), 0);
    s.plan.ships[0].modules.drive += s.view.rules.budget - spent;
  });
  await c.click('[data-vessel="a-1"]');
  for (const [id, offset] of [["a-1", "0"], ["a-2", "5"]]) {
    await c.click(`[data-vessel="${id}"]`); await c.click("#vectorReadout");
    await c.page.fill("#formationOffset", offset);
    await c.page.locator("#formationOffset").dispatchEvent("change");
    await c.click('[aria-label="Close vector editor"]');
  }
  await deploy(c);
  // The legal 5 km normal-space separation is 0.3125 local km in layer 2.
  await c.page.selectOption("#duration", "60");
  const own = await c.api("a");
  await c.api("b", "orders", { turn: own.turn, command: { duration: 60, groups: [] } });
  await c.click("#continueRemaining");
  await c.page.locator('#roll[aria-disabled="false"]').click();
  await c.page.waitForFunction(() => { const s = window.__systemUI.state;
    return s.view.time >= 10 && !s.view.submitted && !s.busy && s.view.saved !== false; });
  await c.page.locator("#map").press("End");
  await findMapObject(c.page, "a-1");
  const status = await c.page.evaluate(() => window.__systemUI.state.view.own.map(s => ({ id: s.id, x: s.x, y: s.y, vx: s.vx, vy: s.vy, fleet: s.localFleet })));
  c.assert.ok(status[0].fleet?.members.some(m => m.shipId === "a-2" && m.ready), JSON.stringify(status));
  await openShipTask(c.page, "regroup");
  await c.page.waitForSelector('#regroupClusters [data-cluster="a-2"]');
}
const source = '#regroupClusters [data-source="a-1"]';
const target = '#regroupClusters [data-vessel="a-2"]';
async function presentation(c) {
  const result = await c.page.evaluate(() => {
    const banner = document.querySelector("#shipCommandStrip"), clock = document.querySelector("#status").getBoundingClientRect();
    const r = banner.getBoundingClientRect(), readout = document.querySelector('[data-regroup-link="a-2"]');
    const split = document.querySelector("#regroupClusters .new-cluster").getBoundingClientRect(), map = document.querySelector("#map").getBoundingClientRect();
    return { clock: !banner.hidden && r.left < clock.right && r.right > clock.left && r.top < clock.bottom && r.bottom > clock.top,
      names: banner.hidden || !/a-(?:1|2|ui-detached)/.test(banner.textContent),
      localReadout: !!readout?.closest('[data-cluster="a-2"]'),
      hints: /Own modules|Coupled · drag|drag \/ Space/.test(document.querySelector("#regroupClusters").innerText),
      splitLabel: window.__systemUI.state.labelBounds.filter(l => / · L\d/.test(l.text)).some(l =>
        split.left < map.left + l.x + l.w + 6 && split.right > map.left + l.x - 6 && split.top < map.top + l.y + l.h + 6 && split.bottom > map.top + l.y - 6) };
  });
  c.assert.deepEqual(result, { clock: false, names: true, localReadout: true, hints: false, splitLabel: false });
}
const ready = async c => { await c.page.waitForFunction(() => !window.__systemUI.state.previewing); await presentation(c); };
const undo = async c => { await c.page.locator("#undoRegroup").click(); await ready(c); };
const kind = c => c.page.evaluate(() => window.__systemUI.state.reconfigure.at(-1)?.kind);
async function seal(c) {
  await ready(c); await c.click("#roll");
  await c.page.waitForFunction(() => window.__systemUI.state.view.submitted);
  c.assert.match(await c.page.textContent("#commitRegroupSummary"), /SEALED/);
}
module.exports = { setup, source, target, ready, undo, kind, seal, presentation };
