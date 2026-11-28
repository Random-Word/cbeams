"use strict";
const { openMatch, deploy } = require("./common.cjs");
async function node(c, kind) {
  return c.page.evaluate(kind => {
    const s = window.__systemUI.state, m = s.markers.find(m => m.kind === kind), r = document.querySelector("#map").getBoundingClientRect();
    if (!m) throw Error("Missing " + kind);
    return { x: r.left + m.x, y: r.top + m.y };
  }, kind);
}
async function geometry(c) {
  const result = await c.page.evaluate(() => {
    const e = document.querySelector("#meetupEditor").getBoundingClientRect(), r = document.querySelector("#map").getBoundingClientRect(), s = window.__systemUI.state;
    const overlaps = p => p.x + r.left >= e.left - 12 && p.x + r.left <= e.right + 12 && p.y + r.top >= e.top - 12 && p.y + r.top <= e.bottom + 12;
    const labels = s.labelBounds, meet = labels.filter(l => l.meetup);
    const canvas = document.querySelector("#map"), k = canvas.width / r.width;
    const unpainted = meet.filter(l => {
      const rgb = [1, 3, 5].map(i => parseInt(l.color.slice(i, i + 2), 16));
      const pixels = canvas.getContext("2d").getImageData(Math.floor((l.x + l.w * .6) * k), Math.floor(l.y * k), Math.max(1, Math.floor(l.w * .4 * k)), Math.floor(l.h * k)).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) if (rgb.every((v, j) => Math.abs(pixels[i + j] - v) < 5) && pixels[i + 3] > 100) count++;
      return count < 5;
    }).map(l => l.text);
    return { inside: e.left >= 0 && e.top >= 0 && e.right <= innerWidth && e.bottom <= innerHeight,
      coveredNodes: s.markers.filter(m => m.kind.startsWith("meet-") && overlaps(m)).map(m => m.kind),
      coveredPaths: s.meetupSegments.some(({ a, b }) => window.TacticalUI.segmentIntersectsRect(
        { x: a.x + r.left, y: a.y + r.top }, { x: b.x + r.left, y: b.y + r.top }, e, 12)),
      unpainted, labelOverlaps: meet.flatMap(a => labels.filter(b => a !== b && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y).map(b => [a.text, b.text])),
      names: !/\ba-\d\b/.test(document.querySelector("#meetupEditor").textContent),
      selected: s.meetup.shipIds.length, blocked: document.querySelector("#roll").disabled,
      labels: meet.map(l => l.text), roles: meet.map(l => l.role) };
  });
  c.assert.equal(result.inside, true); c.assert.deepEqual(result.coveredNodes, []);
  c.assert.equal(result.coveredPaths, false, "editor clears paths by at least 12 px");
  c.assert.deepEqual(result.labelOverlaps, [], "meet label bounds do not intersect");
  c.assert.deepEqual(result.unpainted, [], "label text is actually painted, not just allocated a bounding box");
  c.assert.equal(result.roles.filter(r => r === "node").length, 1);
  c.assert.equal(result.roles.filter(r => r === "approach").length, 2);
  c.assert.equal(result.names, true); c.assert.equal(result.selected, 2);
  c.assert.ok(result.labels.some(l => /MEET/.test(l)), "meet condition stays on map");
}
module.exports = {
  name: "meetup-continue-split", task: "Meet two ships, sketch a joint manoeuvre and choose a later departure.",
  decision: "Which approaches can execute, and which shared departure/split still needs engine support?",
  setup: async c => {
    await openMatch(c);
    for (let i = await c.page.locator("[data-vessel]").count(); i >= 3; i--) {
      await c.move(`[data-cluster="a-${i}"]`); await c.page.locator(`[data-remove="a-${i}"]`).click();
    }
    await c.page.evaluate(() => {
      const s = window.__systemUI.state;
      const spent = s.plan.ships.reduce((n, ship) => n + Object.entries(ship.modules).reduce((n, [type, count]) => n + s.view.costs[type] * count, 0), 0);
      s.plan.ships[0].modules.drive += s.view.rules.budget - spent;
    });
    for (const [id, offset] of [["a-1", "-5000"], ["a-2", "5000"]]) {
      await c.click(`[data-vessel="${id}"]`); await c.click("#vectorReadout");
      await c.page.fill("#formationOffset", offset); await c.page.locator("#formationOffset").dispatchEvent("change");
      await c.page.fill("#speed", "0"); await c.page.locator("#speed").dispatchEvent("change");
      await c.click('[aria-label="Close vector editor"]');
    }
    await deploy(c);
    await c.page.selectOption("#mapObject", "a-1"); await c.click("#fitSelection");
    await c.click("#setupOptions > summary"); await c.click("#setupOptions details > summary");
    await c.click('[data-ship="a-2"]'); await c.click("#setupOptions > summary"); await c.click("#fitSelection");
  },
  steps: [
    { caption: "Two selected ships → context menu → Meet here", run: async c => {
      const r = await c.page.locator("#map").boundingBox();
      await c.rightClick({ x: r.x + r.width * .58, y: r.y + r.height * .40 });
      await c.click('[data-context-action="meet"]'); await c.ready(); await geometry(c);
      await c.click("#meetupPrecision > summary");
      await c.page.fill("#meetupRange", "500"); await c.page.fill("#meetupSpeed", "20"); await c.ready();
      await c.click("#meetupPrecision > summary");
      c.assert.equal(await c.page.isDisabled("#roll"), false, await c.page.textContent("#error"));
      c.commitHeight = (await c.page.locator("#commitStrip").boundingBox()).height;
      await geometry(c);
    }, shot: true },
    { caption: "Drag the shared meet node → both independent approaches replan", run: async c => {
      const before = await c.page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
      const p = await node(c, "meet-node"); await c.drag(p, { x: p.x - 45, y: p.y + 35 }); await c.ready();
      c.assert.notEqual(await c.page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), before);
      await geometry(c);
    }, shot: true },
    { caption: "Continue together → one joint schematic, visibly PROTOTYPE and blocked", expect: { warnings: [/PROTOTYPE/] }, run: async c => {
      await c.click("#continueTogether"); await c.ready();
      c.assert.equal(await c.page.isDisabled("#roll"), true);
      const p = await node(c, "meet-vector"); await c.drag(p, { x: p.x - 20, y: p.y - 20 }); await geometry(c);
      c.assert.ok((await c.page.locator("#commitStrip").boundingBox()).height <= c.commitHeight + 2, "prototype cannot grow the commit cluster");
    }, shot: true },
    { caption: "Split here → slide the split gate and choose departing whole hulls", expect: { warnings: [/PROTOTYPE/] }, run: async c => {
      await c.click("#splitMeetup"); const p = await node(c, "meet-split");
      await c.drag(p, { x: p.x - 20, y: p.y + 5 });
      await c.click("#meetupDepartures label:first-child");
      await geometry(c); c.assert.equal(await c.page.isDisabled("#roll"), true);
      c.assert.ok((await c.page.locator("#commitStrip").boundingBox()).height <= c.commitHeight + 2);
    }, shot: true },
    { caption: "Close preserves the joint/split sketch; select the node to reopen", expect: { warnings: [/PROTOTYPE/] }, run: async c => {
      const before = await c.page.evaluate(() => JSON.stringify(window.__systemUI.state.meetup.joint));
      await c.click("#closeMeetup"); await c.click(await node(c, "meet-node"));
      c.assert.equal(await c.page.evaluate(() => JSON.stringify(window.__systemUI.state.meetup.joint)), before);
      await geometry(c);
    }, shot: true },
    { caption: "Explicitly remove the prototype → seal only supported approach-and-hold orders", run: async c => {
      await c.click("#meetupApproachOnly"); await c.ready();
      c.assert.equal(await c.page.isDisabled("#roll"), false); await c.click("#roll");
      await c.page.waitForFunction(() => window.__systemUI.state.view.submitted);
      c.assert.match(await c.page.textContent("#meetupTitle"), /Sealed/);
    }, shot: true },
  ],
};
