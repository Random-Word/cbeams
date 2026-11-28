"use strict";
const { openMatch, deploy, deploymentReady } = require("./common.cjs");
const { analyze } = require("../arrival-analysis.cjs");
async function arrivalAnalysis(c) {
  const input = await c.page.evaluate(() => {
    const s = window.__systemUI.state, path = s.paths.find(p => p.id === "a-1");
    return { seed: Number(document.querySelector("#seed").value), turn: s.view.turn, start: s.view.time,
      command: { duration: Number(document.querySelector("#duration").value), groups: s.groups },
      own: s.view.own, bodies: s.view.bodies, contacts: s.view.contacts, fix: s.view.relic.fix, mode: s.view.mode, path };
  });
  const analysis = { geometricSeed: c.seedProposal, ...analyze(input) };
  await c.saveJSON("arrival-analysis", analysis);
}
async function clearGeometry(c) {
  const overlaps = await c.page.evaluate(() => {
    const s = window.__systemUI.state, t = window.__systemUI.transform(), map = document.querySelector("#map").getBoundingClientRect();
    const panel = document.querySelector("#arrivalSolver").getBoundingClientRect();
    const point = p => { const q = t.point(p); return { x: map.left + q.x, y: map.top + q.y }; };
    const crossing = (a, b) => window.TacticalUI.segmentIntersectsRect(a, b, panel, 0);
    const body = s.view.bodies.find(b => b.id === s.arrivalReview.bodyId), parent = s.view.bodies.find(b => b.id === body.parentId);
    let orbit = false, route = false;
    if (parent && body.orbitRadius) for (let i = 0; i < 96; i++) {
      const p = j => point({ x: parent.x + body.orbitRadius * Math.cos(j * Math.PI / 48),
        y: parent.y + body.orbitRadius * Math.sin(j * Math.PI / 48) });
      orbit ||= crossing(p(i), p(i + 1));
    }
    const points = s.paths.find(p => p.id === s.arrivalReview.shipId)?.points || [];
    for (let i = 1; i < points.length; i++) if (points[i - 1].layer === 0 && points[i].layer === 0)
      route ||= crossing(point(points[i - 1]), point(points[i]));
    const pointer = s.markers.filter(m => m.kind === "ship" && m.otherLayer).some(m =>
      m.x + map.left > panel.left && m.x + map.left < panel.right && m.y + map.top > panel.top && m.y + map.top < panel.bottom);
    return { orbit, route, pointer };
  });
  c.assert.deepEqual(overlaps, { orbit: false, route: false, pointer: false }, "review leaves orbit, forecast route and cross-layer pointer visible");
}
module.exports = {
  name: "deployment-solver",
  task: "Plan an opening arrival and first-turn orbit of an L0 body while assembling in L2.",
  decision: "Review a quiet public route proposal, accept its entry, and inspect the real guided forecast after deployment.",
  setup: async () => {},
  steps: [
    { caption: "Open assembly, switch to L0 and select a ship from the rail", run: async c => {
      await openMatch(c); await c.page.locator("#map").focus(); await c.press("0"); await c.click("#fit");
      await c.click('[data-vessel="a-1"]');
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.layer), 0);
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.markers.some(m => m.kind === "ship" && m.otherLayer)), false,
        "off-layer assembly ships stay in the rail, not on the map");
    }, shot: true },
    { caption: "Right-click Ember in L0 → Plan arrival to orbit", run: async c => {
      await c.rightClick(await c.mapPoint("planet-1"));
      c.assert.equal(await c.page.locator('[data-context-action="arrival-orbit"]').isVisible(), true);
    }, shot: true },
    { caption: "Choose Quiet; review entry, velocity and goal-gated transit/orbit draft", expect: { warnings: [/PROTOTYPE/] }, run: async c => {
      await c.click('[data-context-action="arrival-orbit"]'); await c.page.selectOption("#arrivalObjective", "quiet");
      await c.page.waitForFunction(() => !document.querySelector("#acceptArrival").disabled);
      c.assert.equal(await c.page.locator("#arrivalDraftLegs li").count(), 3);
      c.assert.match(await c.page.getAttribute("#arrivalSolverWarning", "data-tip"), /not a guided forecast/);
      c.seedProposal = await c.page.textContent("#arrivalProposal");
      c.assert.match(c.seedProposal, /Seed.*Δv≈/s);
      const compact = await c.page.locator("#arrivalSolver").boundingBox(), notice = await c.page.locator("#arrivalSolverWarning").boundingBox();
      c.assert.ok(compact.height < 290, "arrival review stays compact");
      c.assert.ok(notice.height <= 18, "prototype reason fits a single line");
      const target = await c.mapPoint("planet-1"), panel = await c.page.locator("#arrivalSolver").boundingBox();
      c.assert.ok(target.x < panel.x || target.x > panel.x + panel.width || target.y < panel.y || target.y > panel.y + panel.height,
        "arrival review leaves its target body visible");
      await clearGeometry(c);
    }, shot: true },
    { caption: "Accept the entry explicitly; first-turn draft remains unsealed", expect: { warnings: [/PROTOTYPE/, /DRAFT · retained route/] }, run: async c => {
      await c.click("#acceptArrival");
      await deploymentReady(c);
      c.assert.ok(await c.page.evaluate(() => window.__systemUI.state.arrivalDraft));
    }, shot: true },
    { caption: "Deploy entry only; the engine forecasts and rejects colliding routes before draft review",
      expect: { warnings: [require("./common.cjs").unrangedFireControlWarning] }, run: async c => {
      await deploy(c); await c.ready(90_000);
      c.assert.equal(await c.page.locator(".module-palette").isVisible(), false);
      const result = await c.page.evaluate(() => {
        const s = window.__systemUI.state;
        return { flight: s.groups[0]?.flight, failure: s.paths.find(p => p.id === "a-1")?.failure, prototype: s.prototypes.length, submitted: s.view.submitted };
      });
      c.assert.equal(result.flight?.legs.at(-1).mode, "orbit");
      c.assert.equal(result.failure, null);
      c.assert.equal(result.prototype, 0); c.assert.equal(result.submitted, false);
      c.assert.match(await c.page.textContent("#arrivalProposal"), /Forecast ΣΔv.*km\/s \/ 18 h/s);
      await arrivalAnalysis(c);
      const panel = await c.page.locator("#arrivalSolver").boundingBox(), editor = await c.page.locator(".planner").boundingBox();
      c.assert.ok(panel.x + panel.width <= editor.x || panel.x >= editor.x + editor.width ||
        panel.y + panel.height <= editor.y || panel.y >= editor.y + editor.height, "forecast review cannot cover draft editing controls");
      await clearGeometry(c);
    }, shot: true },
  ],
};
