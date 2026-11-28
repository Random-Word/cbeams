"use strict";
const { openMatch, deploy } = require("./common.cjs");
async function group(c, first, last) {
  await c.page.locator(`[data-vessel="a-${first}"]`).click();
  await c.page.locator(`[data-vessel="a-${last}"]`).click({ modifiers: ["Shift"] });
  await c.click("[data-group-arrivals]");
}
async function place(c, delta) {
  const target = await c.page.evaluate(delta => {
    const s = window.__systemUI.state, a = s.view.arrival.bearing + delta, radius = s.view.arrival.radius;
    return { x: radius * Math.cos(a), y: radius * Math.sin(a), layer: s.view.arrival.layer };
  }, delta);
  await c.drag(await c.marker("arrival-entry"), await c.mapPoint(target));
  await c.move({ x: 550, y: 95 }); await c.pause(800);
}
async function speed(c, value) {
  await c.click("#vectorReadout"); await c.page.fill("#speed", String(value));
  await c.click('[aria-label="Close vector editor"]');
}
async function markerCrops(c) {
  const geometry = await c.page.evaluate(() => {
    const s = window.__systemUI.state, r = document.querySelector("#map").getBoundingClientRect();
    return s.markers.filter(m => m.kind === "arrival-entry").map(m => {
      const tip = s.markers.find(t => t.kind === "course" && t.groupId === m.groupId);
      return { groupId: m.groupId, anchor: { x: m.x, y: m.y }, glyph: m.glyph, radius: m.radius, origin: tip.origin,
        clip: { x: Math.max(0, Math.floor(r.x + Math.min(m.x, tip.x) - 28)), y: Math.max(0, Math.floor(r.y + Math.min(m.y, tip.y) - 28)),
          width: Math.ceil(Math.abs(m.x - tip.x) + 56), height: Math.ceil(Math.abs(m.y - tip.y) + 56) } };
    });
  });
  for (const m of geometry) {
    c.assert.deepEqual(m.origin, m.anchor, "velocity origin equals the entry hit point");
    c.assert.ok(m.radius >= 16, "invisible entry target stays accessible");
    let area = 0, x = 0, y = 0;
    m.glyph.forEach((p, i) => { const q = m.glyph[(i + 1) % m.glyph.length], cross = p.x * q.y - q.x * p.y;
      area += cross; x += (p.x + q.x) * cross; y += (p.y + q.y) * cross; });
    c.assert.ok(Math.hypot(x / (3 * area) - m.anchor.x, y / (3 * area) - m.anchor.y) < 1e-6, "painted glyph centroid equals entry");
    await c.crop2x(`arrival-${m.groupId}`, m.clip);
  }
  c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.markers.filter(m => m.kind === "ship" && !m.otherLayer).length), 0,
    "deployment has one entry glyph per group, not extra offset hull glyphs");
}
module.exports = {
  name: "deployment-arc-positions",
  task: "Separate opening groups around the public arrival arc.",
  decision: "Choose entry points at both ends and the middle, tracing each ship's leader.",
  setup: async c => { c.setupBudget = 75; },
  steps: [
    { caption: "Own arrival arc on the left; stable ship rail", run: openMatch, shot: true },
    { caption: "Courier and escort arrive at the upper end at 120 km/s", run: async c => {
      await group(c, 1, 2); await place(c, -Math.PI / 4); await speed(c, 120);
      c.rail = await c.page.locator("[data-vessel]").evaluateAll(es => es.map(e => ({ x: e.getBoundingClientRect().x, y: e.getBoundingClientRect().y })));
    }, shot: true },
    { caption: "Survey ships enter at the lower end at 360 km/s; tokens stay put", run: async c => {
      await group(c, 3, 4); await place(c, Math.PI / 4); await speed(c, 360);
      c.assert.deepEqual(await c.page.locator("[data-vessel]").evaluateAll(es => es.map(e => ({ x: e.getBoundingClientRect().x, y: e.getBoundingClientRect().y }))), c.rail);
      await markerCrops(c);
    }, shot: true },
    { caption: "Reserve and screen at the middle at 240 km/s; all three groups are deployable", run: async c => {
      await c.click('[data-vessel="a-5"]');
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.arrivalGroups.length), 3);
      const points = await c.page.evaluate(() => window.__systemUI.state.markers.filter(m => m.kind === "arrival-entry").map(m => ({ x: m.x, y: m.y })));
      c.assert.equal(points.length, 3);
      c.assert.ok(Math.max(...points.map(p => p.y)) - Math.min(...points.map(p => p.y)) > 200);
      c.assert.ok(points.every((p, i) => points.every((q, j) => i === j || Math.hypot(p.x - q.x, p.y - q.y) > 30)));
      c.assert.equal(await c.page.locator("[data-cluster]").count(), c.rail.length, "entry grouping never adds or removes hulls");
      c.assert.equal(await c.page.locator("[data-detach-arrival]").isEnabled(), true);
      c.assert.equal(await c.page.isDisabled("#deploy"), false);
      c.assert.equal(await c.page.locator("#deploymentPrototype").isVisible(), false);
      c.entryPlan = await c.page.evaluate(() => structuredClone(window.__systemUI.state.plan));
      await c.move({ x: 500, y: 170 });
      await c.page.locator("#map").focus();
      await c.pause(450);
    }, shot: true },
    { caption: "Deploy three entry groups and verify own physical positions and velocities", run: async c => {
      await deploy(c);
      const own = await c.api("a"), scale = own.rules.layerScales[own.arrival.layer], anchors = [];
      c.assert.equal(own.time, 0);
      for (const group of c.entryPlan.arrivalGroups) {
        const inputs = c.entryPlan.ships.filter(s => s.arrivalGroup === group.id);
        for (const input of inputs) {
          const ship = own.own.find(s => s.id === input.id), offset = input.offset * scale;
          const x = own.arrival.radius * Math.cos(group.entryBearing), y = own.arrival.radius * Math.sin(group.entryBearing);
          c.assert.ok(Math.abs(ship.x - x + offset * Math.sin(group.entryBearing)) < 1e-7);
          c.assert.ok(Math.abs(ship.y - y - offset * Math.cos(group.entryBearing)) < 1e-7);
          c.assert.ok(Math.abs(ship.vx - group.speed * Math.cos(group.heading)) < 1e-7);
          c.assert.ok(Math.abs(ship.vy - group.speed * Math.sin(group.heading)) < 1e-7);
          if (input === inputs[0]) anchors.push({ x, y });
        }
      }
      c.assert.deepEqual(c.entryPlan.arrivalGroups.map(g => g.speed).sort((a, b) => a - b), [120, 240, 360]);
      c.assert.ok(anchors.every((a, i) => anchors.every((b, j) => i === j || Math.hypot(a.x - b.x, a.y - b.y) > 100000)));
      await c.saveJSON("own-entry-groups", own);
    }, shot: true },
  ],
};
