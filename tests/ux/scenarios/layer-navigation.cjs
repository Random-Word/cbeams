"use strict";
const { planning, selectShip } = require("./common.cjs");
module.exports = {
  name: "layer-navigation", task: "Navigate compressed space without changing orders.",
  decision: "Which layer and map scale make the next route leg understandable?",
  setup: planning,
  steps: [
    { caption: "L → faded layers, with current-layer gateways still selectable", run: async c => {
      await c.click("#fit"); await c.page.locator("#map").focus(); await c.press("l");
      const gateways = await c.page.evaluate(() => window.__systemUI.state.markers.filter(m => m.kind === "gateway"));
      c.assert.equal(gateways.length, 24);
      c.assert.equal(new Set(gateways.map(g => g.id)).size, gateways.length);
      c.assert.ok(await c.page.evaluate(() => window.__systemUI.state.fadedMarkers.some(m => m.kind === "gateway" && m.layer !== window.__systemUI.state.layer)));
      const layout = await c.page.evaluate(() => {
        const s = window.__systemUI.state;
        return { prose: s.labelBounds.some(l => /shared normal-space boundary|↔/.test(l.text)),
          covered: s.labelBounds.some(l => / · L0$/.test(l.text)) };
      });
      c.assert.deepEqual(layout, { prose: false, covered: false }, "faded bodies are unlabelled");
    }, shot: true },
    { caption: "L restores the active layer without editing any orders", run: async c => {
      await c.page.locator("#map").focus(); await c.press("l");
      c.assert.equal(await c.page.getAttribute("#allLayers", "aria-pressed"), "false");
    }, shot: true },
    ...[0, 1, 2].map(layer => ({ caption: `Press ${layer} → layer ${layer}`, run: async c => {
      await c.page.locator("#map").focus(); await c.press(String(layer));
      c.assert.equal(await c.page.inputValue("#layerSelect"), String(layer));
    }, shot: true })),
    { caption: "Use the layer control → layer 1", run: async c => {
      if (await c.page.locator('#layerStrips [data-layer="1"]').count()) await c.click('#layerStrips [data-layer="1"]');
      else { await c.click("#layerSelect"); await c.press("Home"); await c.press("ArrowDown"); await c.press("Enter"); }
      c.assert.equal(await c.page.inputValue("#layerSelect"), "1");
    }, shot: true },
    { caption: "Pan empty map space", run: async c => {
      const r = await c.page.locator("#map").boundingBox();
      c.pan = await c.page.evaluate(() => ({ ...window.__systemUI.state.camera }));
      await c.drag({ x: r.x + r.width * .65, y: r.y + r.height * .45 }, { x: r.x + r.width * .72, y: r.y + r.height * .52 });
      c.assert.notDeepEqual(await c.page.evaluate(() => window.__systemUI.state.camera), c.pan);
    }, shot: true },
    { caption: "Wheel zoom anchored at the pointer", run: async c => {
      const r = await c.page.locator("#map").boundingBox(), p = { x: r.x + r.width * .6, y: r.y + r.height * .4 };
      const world = () => c.page.evaluate(p => {
        const s = window.__systemUI.state, r = document.querySelector("#map").getBoundingClientRect();
        return { ...window.__systemUI.transform().world({ x: p.x - r.x, y: p.y - r.y }), radius: s.camera.radius };
      }, p);
      await c.move(p); const before = await world(); await c.page.mouse.wheel(0, -350); await c.pause(400);
      const after = await world();
      c.assert.ok(after.radius < before.radius);
      c.assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < before.radius * 1e-6, "zoom preserves pointer world point");
    }, shot: true },
    { caption: "Fit the system; navigation has issued no orders", run: async c => {
      await c.click("#fit"); c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.groups.length), 0);
    }, shot: true },
    { caption: "Compare public routes near a selected L2 ship without changing layers or orders", run: async c => {
      await c.page.locator("#map").focus(); await c.press("2");
      await selectShip(c);
      const bodyId = await c.page.evaluate(() => window.__systemUI.state.view.publicRelicSites[0].bodyId);
      await c.page.selectOption("#mapObject", bodyId);
      c.assert.equal(await c.page.inputValue("#layerSelect"), "2");
      c.assert.equal(await c.page.locator("#publicRoutes").isVisible(), true);
      c.assert.equal(await c.page.locator("#routeEstimates li").count(), 24);
      c.assert.match(await c.page.textContent("#publicRoutesTitle"), /Est\. routes/);
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.groups.length), 0);
      const metrics = await c.page.evaluate(() => {
        const panel = document.querySelector(".planner").getBoundingClientRect(), routes = document.querySelector("#routeEstimates");
        return { width: panel.width, height: panel.height, routesHeight: routes.clientHeight, overflow: routes.scrollWidth > routes.clientWidth };
      });
      c.assert.ok(metrics.routesHeight <= 144 && !metrics.overflow);
      await c.saveJSON("route-metrics", metrics);
    }, shot: true },
    { caption: "Keyboard disclosure and clearing selection preserve the read-only route workflow", run: async c => {
      await c.page.locator("#publicRoutes summary").focus(); await c.press("Enter");
      c.assert.equal(await c.page.locator("#publicRoutes").evaluate(el => el.open), false);
      await c.press("Enter");
      await c.click("#clearSelection");
      c.assert.equal(await c.page.locator("#publicRoutes").isVisible(), false);
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.groups.length), 0);
    }, shot: true },
  ],
};
