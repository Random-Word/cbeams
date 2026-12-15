"use strict";
const { launch, findMapObject, clearMapSelection } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const { timeProjection: Time } = require("../tactical-ui.js");
const Model = require("../system-model.js");
const bodies = [
  { id: "sun", kind: "star" },
  { id: "planet", parentId: "sun", orbitRadius: 20000, period: 7200, phase: .2, direction: 1 },
  { id: "moon", parentId: "planet", orbitRadius: 500, period: 900, phase: .8, direction: -1 },
];
const view = (time, contacts = []) => ({ matchId: "own-match", side: "a", time,
  own: [{ id: "own", x: time, y: 0, trail: [{ time, x: time, y: 0 }] }],
  contacts, relic: { bearings: [{ receivedAt: time, epoch: time - 100 }], candidates: [] } });

test("sub-minute temporal offsets remain distinguishable from NOW", () => {
  assert.equal(Time.tag(-59.16), "T−59s");
  assert.equal(Time.tag(.2), "T+1s");
  assert.equal(Time.tag(60), "T+0h01m");
});
test("public time projection matches engine bodyPose for planets, moons and negative epochs", () => {
  for (const time of [-2400, 0, 7200, 18000]) for (const b of bodies) {
    const { layer, ...pose } = Time.bodyPose(bodies, b.id, time);
    assert.equal(layer, 0); assert.deepEqual(pose, Model.bodyPose(bodies, b.id, time));
  }
});
test("horizon arcs end at the exact public pose and adapt sampling to projected travel", () => {
  for (const id of ["planet", "moon"]) {
    const coarse = Time.bodyArc(bodies, id, 213, 1700, .001);
    const fine = Time.bodyArc(bodies, id, 213, 1700, .1);
    const { time, ...pose } = fine.at(-1);
    assert.equal(time, 1913);
    assert.deepEqual(pose, Time.bodyPose(bodies, id, time));
    assert.deepEqual(fine[0], { ...Time.bodyPose(bodies, id, 213), time: 213 });
    assert.ok(fine.length > coarse.length, "zoomed motion receives more samples");
  }
});
test("moon horizon samples include parent translation, not a frozen-parent orbit", () => {
  const arc = Time.bodyArc(bodies, "moon", 0, 900, .01);
  for (const { time, ...pose } of arc) assert.deepEqual(pose, Time.bodyPose(bodies, "moon", time));
  assert.ok(Math.hypot(arc.at(-1).x - arc[0].x, arc.at(-1).y - arc[0].y) > 10000,
    "a complete lunar revolution still travels with its moving planet");
});
test("backward cursor excludes later-received evidence even when its exposure is old", () => {
  const history = [], early = view(0), late = view(600, [{ id: "late", deliveredAt: 600, epoch: -100 }]);
  Time.record(history, early); Time.record(history, late);
  const past = Time.at(history, late, 300);
  assert.deepEqual(past.contacts, []);
  assert.deepEqual(past.relic.bearings, early.relic.bearings);
  assert.deepEqual(past.own, early.own);
  assert.equal(past.requestedTime, 300); assert.equal(past.time, 0);
  assert.deepEqual(Time.at(history, late, -1).contacts, []);
  assert.equal(Time.at(history, late, -1).relic, null);
});
test("recorded observations are immutable copies and another match cannot inherit them", () => {
  const history = [], a = view(0); Time.record(history, a);
  a.own[0].x = 999; assert.equal(history[0].own[0].x, 0);
  Time.record(history, { ...view(1), matchId: "new" });
  assert.equal(history.length, 1); assert.equal(history[0].matchId, "new");
});
test("switching authenticated sides clears recorded history and reads reject foreign perspectives", () => {
  const history = [], a = view(0, [{ id: "a-contact" }]), laterA = view(600);
  a.own[0].id = "a-1"; laterA.own[0].id = "a-1";
  Time.record(history, a); Time.record(history, laterA);
  const foreign = structuredClone(history);
  const b = { ...view(600, [{ id: "b-contact" }]), side: "b", own: [{ id: "b-1", x: 1, y: 2 }] };
  Time.record(history, b);
  assert.equal(history.length, 1); assert.equal(history[0].side, "b");
  for (const samples of [history, [...foreign, ...history]]) {
    const past = Time.at(samples, b, 300);
    assert.deepEqual(past.own, []); assert.deepEqual(past.contacts, []);
    assert.equal(past.relic, null);
    assert.deepEqual(Time.track(samples, "a-1", 600, b), []);
  }
  assert.deepEqual(Time.at(foreign, { ...laterA, matchId: "other" }, 300).own, []);
  assert.deepEqual(Time.track(foreign, "a-1", 600, { ...a, matchId: "other" }), []);
  assert.deepEqual(Time.track(foreign, "a-1", 600), []);
});
test("recorded tracks join earlier own snapshots without borrowing later navigation or later-retained trails", () => {
  const history = [], early = view(0), middle = view(300), late = view(600);
  late.own[0].trail = [{ time: 100, x: 999, y: 0 }, { time: 600, x: 600, y: 0 }];
  Time.record(history, early); Time.record(history, middle); Time.record(history, late);
  const track = Time.track(history, "own", 400, late);
  assert.deepEqual(track.map(p => [p.time, p.x]), [[0, 0], [300, 300]]);
  assert.deepEqual(Time.track(history, "own", -1, late), []);
  const crossed = view(900); Object.assign(crossed.own[0], { layer: 1, layerSegment: 2, trail: [] });
  Time.record(history, crossed);
  assert.equal(Time.track(history, "own", 900, crossed).at(-1).segment, 2);
});
test("forward contacts use delivered exposure epoch and increasing uncertainty, never a truth trajectory", () => {
  const now = view(100, [{ id: "c", kind: "track", x: 4, y: 8, vx: 2, vy: -1, epoch: 50, deliveredAt: 90, positionSigma: 3, velocitySigma: .5 }]);
  const before = structuredClone(now), future = Time.at([], now, 200).contacts[0];
  assert.equal(future.x, 304); assert.equal(future.y, -142); assert.equal(future.positionSigma, 78);
  assert.equal(future.projected, true); assert.deepEqual(now, before);
});
test("arrival ghost uses the matching leg's exact transition epoch, not timeout or forecast end", () => {
  const path = { points: [{ time: 0, x: 0, y: 0 }, { time: 600, x: 600, y: 0 }, { time: 3600, x: 10, y: 0 }],
    transitions: [{ index: 0, time: 120 }, { index: 1, time: 600 }] };
  const [ghost] = Time.arrivals(path, { mode: "sequence", legs: [{ mode: "coast", duration: 120 },
    { mode: "orbit", bodyId: "planet", timeout: 21600 }] }, bodies, 0);
  assert.equal(ghost.time, 600); assert.equal(ghost.confirmed, true);
  assert.deepEqual(ghost.pose, Time.bodyPose(bodies, "planet", 600));
  assert.equal(ghost.end.time, 600);
});
test("unfinished target paths label forecast end rather than inventing successful arrival", () => {
  const [ghost] = Time.arrivals({ points: [{ time: 900, x: 1, y: 2 }] },
    { mode: "orbit", bodyId: "moon" }, bodies, 0);
  assert.equal(ghost.confirmed, false); assert.equal(ghost.time, 900);
});
test("a previous site's capture geometry never supplies another body's arrival epoch", () => {
  const ghosts = Time.arrivals({ points: [{ time: 100, x: 1, y: 2, legIndex: 1 }],
    milestones: { captureGeometryAt: 10 } }, { mode: "sequence", legs: [
    { mode: "capture", bodyId: "planet" }, { mode: "capture", bodyId: "moon" },
  ] }, bodies, 0);
  assert.equal(ghosts.length, 1); assert.equal(ghosts[0].bodyId, "moon");
  assert.equal(ghosts[0].time, 100); assert.equal(ghosts[0].geometry, false);
});
test("path cursor respects discontinuous layer/segment transitions and finite horizon", () => {
  const path = { points: [{ time: 0, x: 0, y: 0, layer: 2, segment: 0 },
    { time: 10, x: 100, y: 0, layer: 1, segment: 1 }, { time: 20, x: 200, y: 0, layer: 1, segment: 1 }] };
  assert.equal(Time.pointAt(path, 5).layer, 2); assert.equal(Time.pointAt(path, 10).layer, 1);
  assert.equal(Time.pointAt(path, 15).x, 150); assert.equal(Time.pointAt(path, 21), null);
});

const { run, playwright } = require("./ux/run.cjs");
test("body horizons, target arrivals and turn ticks respect overlays, public layer projection and scrubbing",
  { skip: !playwright(), timeout: 120000 }, async () => {
    const fs = require("node:fs/promises"), path = require("node:path");
    const { createGameServer } = require("../game-server.cjs"), { createContext } = require("./ux/helpers.cjs");
    const orbit = require("./ux/scenarios/orbit-altitude-drag.cjs");
    const out = path.resolve(__dirname, `../ux-runs/body-horizon-${process.pid}-${Date.now()}`);
    await fs.mkdir(out, { recursive: true });
    const server = createGameServer({ logDir: path.join(out, "logs") });
    let browser;
    try {
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      browser = await launch(playwright());
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      const c = createContext(page, `http://127.0.0.1:${server.address().port}`, out, "horizon", { slow: 0 });
      c.url = `http://127.0.0.1:${server.address().port}`;
      const solver = require("./ux/scenarios/deployment-solver.cjs");
      await solver.steps[0].run(c);
      let data = await page.evaluate(() => {
        const s = window.__systemUI.state;
        return { horizons: s.bodyHorizons, now: s.view.time, duration: s.view.commandLimits.defaultDuration,
          orbiting: s.view.bodies.filter(b => b.parentId).length };
      });
      assert.equal(data.horizons.length, data.orbiting);
      assert.ok(data.horizons.every(h => h.time === data.now + data.duration), "assembly uses the actual first-turn default");
      const hover = await page.evaluate(() => {
        const s = window.__systemUI.state, h = s.bodyHorizons.find(h => h.bodyId === "planet-1");
        const r = document.querySelector("#map").getBoundingClientRect();
        return { x: r.left + h.x, y: r.top + h.y };
      });
      await page.mouse.move(hover.x, hover.y);
      assert.ok(await page.evaluate(() => window.__systemUI.state.labelBounds.some(l => /first turn/.test(l.text))),
        "hover reveals the assembly horizon basis without labelling every body");
      await page.mouse.move(1800, 800);
      await solver.steps[1].run(c); await solver.steps[2].run(c);
      assert.equal(await page.evaluate(() => window.__systemUI.state.bodyGhosts[0]?.seed), true,
        "assembly's unverified candidate is explicitly geometric");
      await page.click("#discardArrival"); await require("./ux/scenarios/common.cjs").deploy(c);
      await page.locator("#map").focus(); await page.keyboard.press("2");
      await orbit.steps[0].run(c); await orbit.steps[1].run(c);
      await page.click("#fit");
      const snapshot = () => page.evaluate(() => {
        const s = window.__systemUI.state, now = s.view.time;
        return { horizons: s.bodyHorizons, ghosts: s.bodyGhosts, ticks: s.bodyTurnTicks,
          labels: s.labelBounds.map(l => l.text), now, layer: s.layer, selected: [...s.selected] };
      });
      data = await snapshot();
      assert.ok(data.horizons.length > 1);
      assert.ok(data.ghosts.some(g => data.selected.includes(g.pathId)), "L0 selected body flight has an arrival ghost");
      assert.ok(data.ticks.length > 0, "requested turn is separate from the longer forecast");
      const tick = data.ticks[0], bounds = await page.locator("#map").boundingBox();
      await page.mouse.move(bounds.x + tick.x, bounds.y + tick.y);
      assert.ok((await snapshot()).labels.some(l => /requested turn/.test(l)), "turn tick has its own hover time label");
      await page.mouse.move(1800, 800);
      const ghost = data.ghosts[0];
      assert.ok(data.labels.some(l => /arrival|forecast end|capture geometry/.test(l)));
      await page.locator("#map").focus(); await page.keyboard.press("1");
      data = await snapshot();
      assert.equal(data.layer, 1); assert.ok(data.ghosts.length > 0, "selected target is contextual on L1");
      const projected = await page.evaluate(() => {
        const ui = window.__systemUI, g = ui.state.bodyGhosts[0], k = ui.state.view.rules.layerScales[ui.state.layer];
        const q = ui.transform().point({ ...g.pose, x: g.pose.x * k, y: g.pose.y * k, layer: ui.state.layer });
        return { x: g.x - q.x, y: g.y - q.y };
      });
      assert.ok(Math.hypot(projected.x, projected.y) < 1e-9);
      await page.keyboard.press("o");
      data = await snapshot();
      assert.equal(data.horizons.length, 0, "general horizon ghosts follow Orbits");
      assert.ok(data.ghosts.some(g => g.bodyId === ghost.bodyId), "target arrival survives Orbits off");
      await page.keyboard.press("2");
      data = await snapshot();
      assert.ok(data.ghosts.length > 0, "selected target remains contextual on L2");
      await page.keyboard.press("l");
      assert.ok((await snapshot()).ghosts.length > 0, "All layers permits cross-layer target geometry");
      await page.keyboard.press("l"); await page.keyboard.press("0"); await page.keyboard.press("o");
      const before = await snapshot();
      await page.locator("#mapTime").fill(String(before.now + 300));
      assert.deepEqual((await snapshot()).horizons, before.horizons, "scrubbing cannot shift the horizon arc");
      await page.locator("#map").press("End"); await clearMapSelection(page);
      if ((await snapshot()).selected.length) await clearMapSelection(page);
      await page.locator("#map").focus(); await page.keyboard.press("o");
      data = await snapshot();
      assert.deepEqual(data.selected, []);
      assert.equal(data.horizons.length, 0); assert.equal(data.ghosts.length, 0, "no target means no overlay exception");
      await page.keyboard.press("o"); await findMapObject(page, ghost.bodyId); await page.click("#fit");
      assert.ok((await snapshot()).labels.some(l => /forecast/.test(l)), "keyboard body selection reveals the same horizon label");
    } finally {
      await browser?.close();
      await new Promise(resolve => server.close(resolve));
    }
  });
test("view-only cursor and NOW reset preserve orders, selection, seals and receiver history in the real UI",
  { skip: !playwright(), timeout: 240000 }, async () => {
    const path = require("node:path");
    const result = await run({ names: ["time-scrubber"], slow: 0, manifestOnly: true,
      out: path.resolve(__dirname, `../ux-runs/unit-time-${process.pid}-${Date.now()}`) });
    assert.equal(result.status, "passed", JSON.stringify(result.scenarios.flatMap(s => s.steps.filter(t => t.error))));
  });
