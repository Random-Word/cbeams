"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), { randomUUID } = require("node:crypto");
const { createGameServer } = require("../game-server.cjs");
const { createContext } = require("./ux/helpers.cjs");
const { openMatch, deploy, selectShip } = require("./ux/scenarios/common.cjs");
const fontRoute = require("./ux/font-route.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

async function hullClearance(page, name, measurements) {
  const result = await page.evaluate(name => {
    const ui = window.__systemUI, panel = document.querySelector(".planner").getBoundingClientRect(),
      map = document.querySelector("#map").getBoundingClientRect();
    const r = { left: panel.left - map.left, right: panel.right - map.left, top: panel.top - map.top, bottom: panel.bottom - map.top };
    const hulls = ui.state.markers.filter(m => m.kind === "ship" && ui.state.selected.has(m.id) &&
      m.x + 11 >= 0 && m.x - 11 <= map.width && m.y + 11 >= 0 && m.y - 11 <= map.height);
    return { name, panel: r, hulls: hulls.map(h => {
      const own = ui.state.view.own.find(s => s.id === h.id),
        label = ui.state.labelBounds.find(l => l.text.startsWith(`${own.name} · L`));
      return { id: h.id, overlap: Math.max(0, Math.min(r.right + 24, h.x + 11) - Math.max(r.left - 24, h.x - 11)) *
        Math.max(0, Math.min(r.bottom + 24, h.y + 11) - Math.max(r.top - 24, h.y - 11)),
        clearance: Math.hypot(Math.max(r.left - h.x - 11, h.x - 11 - r.right, 0),
          Math.max(r.top - h.y - 11, h.y - 11 - r.bottom, 0)),
        labelGap: label && !h.otherLayer ? Math.hypot(Math.max(label.x - h.x, h.x - label.x - label.w, 0),
          Math.max(label.y - h.y, h.y - label.y - label.h, 0)) : null };
    }) };
  }, name);
  for (const h of result.hulls) {
    assert.equal(h.overlap, 0, `${name}: callout covers ${h.id}'s bracket plus 24px margin`);
    if (h.labelGap !== null) assert.ok(h.labelGap < 80, `${name}: ${h.id}'s label is ${h.labelGap}px from its hull`);
  }
  measurements.push(result);
}
async function saveMeasurements(measurements, filename) {
  if (!process.env.SELECTION_SHOTS) return;
  await fs.mkdir(process.env.SELECTION_SHOTS, { recursive: true });
  await fs.writeFile(path.join(process.env.SELECTION_SHOTS, filename), JSON.stringify(measurements, null, 2));
}

test("selected callout docks, stays stable, remembers movement and exposes burn evidence without orders", { skip: !chromium, timeout: 120000 }, async t => {
  const dir = path.resolve(".validation-tmp", `selection-${randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/fonts/*.woff2", fontRoute);
    const c = createContext(page, url, dir, "selection", { slow: 10 }); c.url = url; c.setupBudget = 75;
    await openMatch(c);
    await t.test("arrival numbers annotate the vector; precision opens only on explicit action", async () => {
      assert.match(await page.locator("#vectorReadout .arrival-numbers").innerText(), /240 km\/s · 0° off inbound/);
      assert.equal(await page.locator("#vectorDialog").isVisible(), false);
      const handle = await c.marker("course");
      await page.mouse.move((handle.x + handle.origin.x) / 2, (handle.y + handle.origin.y) / 2);
      assert.equal(await page.locator("#vectorDialog").isVisible(), false);
      await page.mouse.move(1500, 500);
      assert.equal(await page.locator("#vectorReadout .arrival-numbers").isVisible(), true);
      await page.focus("#vectorReadout");
      assert.equal(await page.locator("#vectorDialog").isVisible(), false);
      await page.keyboard.press("Enter");
      assert.equal(await page.locator("#vectorDialog").isVisible(), true);
      await page.keyboard.press("Escape");
      await page.locator("#map").focus();
    });
    await deploy(c); await selectShip(c);
    const rect = () => page.locator(".planner").boundingBox();
    const selection = () => page.evaluate(() => JSON.stringify([...window.__systemUI.state.selected]));
    const draft = () => page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
    const measurements = [], shot = async name => {
      await hullClearance(page, name, measurements);
      if (process.env.SELECTION_SHOTS) {
        await fs.mkdir(process.env.SELECTION_SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(process.env.SELECTION_SHOTS, `${name}.png`) });
      }
    };
    await t.test("unavailable missions retain focusable controls, all tooltip reasons, and no mutation", async () => {
      const button = page.locator('[data-mission="capture"]'), before = await draft(), selected = await selection();
      assert.equal(await button.isVisible(), true);
      assert.equal(await button.getAttribute("aria-disabled"), "true");
      await button.focus();
      assert.match(await page.locator("#instrument-tip").textContent(), /require layer 0/);
      assert.match(await button.getAttribute("aria-description"), /require layer 0/);
      await button.press("Enter");
      assert.equal(await draft(), before); assert.equal(await selection(), selected);
      assert.equal(await page.locator("#planning p:not([id]),#moduleTopology>small:not([id])").count(), 0);
      await page.click("#systemSettings > summary");
      const effect = page.locator("#effect");
      assert.equal(await effect.isVisible(), false, "no deception settings without a deceiver");
      await page.click("#systemSettings > summary");
      await page.locator("#map").focus();
    });
    await t.test("one near-hull callout includes modules; brackets remain centroid-centered through zoom", async () => {
      await shot("callout-coast");
      assert.equal(await page.locator(".planner #regroupClusters [data-cluster]").count(), 1);
      const box = await rect(), hull = await c.mapPoint("a-1");
      assert.ok(Math.hypot(Math.max(box.x - hull.x, hull.x - box.x - box.width, 0),
        Math.max(box.y - hull.y, hull.y - box.y - box.height, 0)) <= 80);
      for (const factor of [1, 1.5, 2 / 3]) {
        if (factor !== 1) { await page.locator("#map").focus(); await c.press(factor > 1 ? "+" : "-"); }
        assert.ok(await page.evaluate(() => {
          const ui = window.__systemUI, ship = ui.state.view.own.find(s => ui.state.selected.has(s.id)),
            q = ui.transform().point(ship), marker = ui.state.markers.find(m => m.kind === "ship" && m.id === ship.id);
          const points = window.TacticalUI.shipGlyph(q, -Math.atan2(ship.vy, ship.vx) - ui.state.viewRotation);
          let a = 0, x = 0, y = 0;
          points.forEach((p, i) => { const n = points[(i + 1) % points.length], z = p.x * n.y - n.x * p.y;
            a += z; x += (p.x + n.x) * z; y += (p.y + n.y) * z; });
          return Math.hypot(x / (3 * a) - marker.x, y / (3 * a) - marker.y) < 1e-6;
        }));
      }
    });
    await page.click('[data-mission="sequence"]');
    await page.locator("#map").focus(); await c.press("n"); await c.ready();
    await page.click("#fitFlight"); await page.waitForTimeout(300);
    await shot("callout-burn");
    await t.test("automatic docking clears complete sparse draft segments and handles", async () => {
      const safe = await page.evaluate(() => {
        const ui = window.__systemUI, r = document.querySelector(".planner").getBoundingClientRect(),
          map = document.querySelector("#map").getBoundingClientRect();
        const box = { left: r.left - map.left, top: r.top - map.top, right: r.right - map.left, bottom: r.bottom - map.top };
        return ui.state.paths.filter(p => ui.state.selected.has(p.id)).every(path => path.points.every((b, i, points) =>
          !i || b.layer !== ui.state.layer || points[i - 1].layer !== b.layer || b.segment !== points[i - 1].segment ||
          !window.TacticalUI.segmentIntersectsRect(ui.transform().point(points[i - 1]), ui.transform().point(b), box, 12)));
      });
      assert.ok(safe, "callout must clear actual path segments, not only endpoints");
    });
    await t.test("editing focus and vector drags never relocate the callout", async () => {
      await page.focus("#legDuration"); const before = await rect();
      await page.keyboard.press("ArrowRight"); await c.ready();
      assert.deepEqual(await rect(), before);
      const h = await c.marker("leg-vector");
      await page.mouse.move(h.x, h.y); await page.mouse.down();
      await page.mouse.move(h.origin.x + 70, h.origin.y - 70, { steps: 6 });
      assert.deepEqual((await rect()).x, before.x); assert.deepEqual((await rect()).y, before.y);
      assert.ok(await page.evaluate(() => {
        const ui = window.__systemUI, h = ui.state.markers.find(m => m.kind === "leg-vector"),
          r = document.querySelector(".planner").getBoundingClientRect();
        return h.x + 12 < r.left || h.x - 12 > r.right || h.y + 12 < r.top || h.y - 12 > r.bottom;
      }), "the active thrust handle stays on the map throughout the vector gesture");
      assert.ok(await page.evaluate(() => window.__systemUI.state.labelBounds.some(l => /% · .*°/.test(l.text))));
      await page.mouse.up(); await c.ready();
      assert.equal(await page.evaluate(() => window.__systemUI.state.labelBounds.some(l => /^v .*km\/s|% · .*°/.test(l.text))), false);
    });
    await t.test("burn hover and keyboard focus expose one concise card without selection or order changes", async () => {
      const before = [await selection(), await draft()];
      const segment = await page.evaluate(() => {
        const ui = window.__systemUI, path = ui.state.paths.find(p => p.id === ui.state.plot.shipId);
        const a = path.points[0], b = path.points.find(p => p.time > a.time && p.time <= a.time + ui.state.plot.legs[0].duration);
        const p = ui.transform().point({ ...a, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        return p;
      });
      await page.mouse.move(segment.x, segment.y);
      await page.waitForSelector("#burnTooltip", { state: "visible" });
      assert.match(await page.textContent("#burnTooltip"), /Start.*Duration.*Thrust.*Acceleration.*Course.*Propulsive/s);
      assert.deepEqual([await selection(), await draft()], before);
      await shot("burn-hover");
      await page.mouse.move(1600, 400);
      await page.focus("#flightLegs [data-leg='0']");
      assert.equal(await page.locator("#burnTooltip").isVisible(), true);
      assert.deepEqual([await selection(), await draft()], before);
      await page.locator("#map").focus();
    });
    await t.test("pie paints the same fraction as the edited thrust", async () => {
      await page.click("#flightReadout"); await page.fill('[data-leg-field="power"]', "0.65");
      await c.ready(); await page.keyboard.press("Escape"); await c.ready();
      const pie = await page.evaluate(() => window.__systemUI.state.burnPies[0]);
      assert.equal(pie.power, .65);
      const pixels = await page.evaluate(p => {
        const canvas = document.querySelector("#map"), ctx = canvas.getContext("2d"), dpr = devicePixelRatio;
        const sample = angle => { const d = ctx.getImageData(Math.round((p.x + Math.cos(angle) * 3) * dpr),
          Math.round((p.y + Math.sin(angle) * 3) * dpr), 1, 1).data; return [...d]; };
        return { filled: sample(0), empty: sample(Math.PI) };
      }, pie);
      assert.ok(pixels.filled[0] > pixels.empty[0] + 50, "65% amber sector must visibly differ from its empty sector");
    });
    await t.test("drag offset survives reselection and camera movement; re-dock and D restore auto placement", async () => {
      const before = await rect(), grip = await page.locator("#selectionGrip").boundingBox();
      const dragX = before.x < 640 ? -100 : 100;
      await c.drag({ x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 },
        { x: grip.x + grip.width / 2 + dragX, y: grip.y + grip.height / 2 + 60 });
      const moved = await rect();
      assert.ok(Math.abs(moved.x - before.x - dragX) < 2);
      const offset = await page.evaluate(() => { const p = window.__systemUI.state.plannerPlacement; return { dx: p.dx, dy: p.dy }; });
      await shot("callout-dragged");
      const tether = await page.evaluate(() => window.__systemUI.state.calloutLeader);
      assert.ok(tether?.gap > 48, "a manually separated callout has a visible leader");
      const pixel = await page.evaluate(line => {
        const ctx = document.querySelector("#map").getContext("2d"), dpr = devicePixelRatio;
        return [...ctx.getImageData(Math.round((line.from.x + line.to.x) / 2 * dpr),
          Math.round((line.from.y + line.to.y) / 2 * dpr), 1, 1).data];
      }, tether);
      assert.ok(pixel[1] > 20, "the leader is painted on the real canvas, not only recorded as geometry");
      const handle = await c.marker("leg-vector");
      await page.mouse.move(handle.x, handle.y); await page.mouse.down();
      await page.mouse.move(handle.x + 5, handle.y - 5);
      assert.equal(await page.evaluate(() => window.__systemUI.state.calloutLeader), null, "vector editing suppresses the leader");
      await page.mouse.up(); await c.ready();
      await page.click("#clearSelection"); assert.equal(await page.locator(".planner").isVisible(), false);
      await page.selectOption("#mapObject", "a-1");
      assert.equal(await page.locator(".planner").getAttribute("data-docking"), "manual");
      assert.deepEqual(await page.evaluate(() => { const p = window.__systemUI.state.plannerPlacement; return { dx: p.dx, dy: p.dy }; }), offset);
      await page.locator("#map").focus(); await c.press("ArrowRight"); await page.waitForTimeout(300);
      assert.deepEqual(await page.evaluate(() => { const p = window.__systemUI.state.plannerPlacement; return { dx: p.dx, dy: p.dy }; }), offset);
      await page.click("#redockSelection");
      assert.equal(await page.locator(".planner").getAttribute("data-docking"), "auto");
      const a = await rect(); await page.locator("#map").focus(); await c.press("d");
      assert.notDeepEqual(await rect(), a);
    });
    await t.test("off-screen parking and group selection stay bounded", async () => {
      await page.locator("#map").focus();
      for (let i = 0; i < 18; i++) await c.press("ArrowRight");
      await page.waitForTimeout(300);
      let box = await rect();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1920 && box.y + box.height <= 1080);
      assert.ok((await c.mapPoint("a-1")).x < 0, "selection is genuinely outside the viewport");
      assert.ok(box.x <= 9, "off-screen selection parks at its nearest edge");
      assert.equal(await page.locator("#selectionLocator").isVisible(), true);
      await shot("callout-edge");
      await page.click("#fitSelection");
      await page.click("#setupOptions > summary");
      await page.locator("#setupOptions details > summary").click();
      const escortId = await page.evaluate(() => window.__systemUI.state.view.own.find(ship => !ship.modules.capture).id);
      await page.check(`[data-ship="${escortId}"]`);
      await page.click("#setupOptions > summary");
      assert.equal(await page.evaluate(() => window.__systemUI.state.selected.size), 2);
      await page.click("#fitSelection"); await page.waitForTimeout(300);
      await shot("callout-group");
      assert.equal(measurements.at(-1).hulls.length, 2, "the group capture frames both selected brackets");
      box = await rect(); assert.ok(box.x + box.width <= 1920 && box.y + box.height <= 1080);
      const capture = page.locator('[data-mission="capture"]');
      assert.match(await capture.getAttribute("aria-description"), /require layer 0/);
      assert.match(await capture.getAttribute("aria-description"), /operational capture hardware/);
    });
    await saveMeasurements(measurements, "overlap-selection.json");
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("coast, expanded regroup and orbit callouts retain hull clearance and recover off-screen ships without zooming",
  { skip: !chromium, timeout: 240000 }, async t => {
  const dir = path.resolve(".validation-tmp", `selection-states-${randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir }), measurements = [];
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await launch({ chromium });
    const fixture = async name => {
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      await page.route("**/fonts/*.woff2", fontRoute);
      const c = createContext(page, url, dir, name, { slow: 10 }); c.url = url; c.setupBudget = 75;
      return c;
    };
    const capture = async (c, name) => {
      await hullClearance(c.page, name, measurements);
      if (process.env.SELECTION_SHOTS) {
        await fs.mkdir(process.env.SELECTION_SHOTS, { recursive: true });
        await c.page.screenshot({ path: path.join(process.env.SELECTION_SHOTS, `${name}.png`) });
      }
    };
    const regroup = require("./ux/scenarios/regroup-split-merge.cjs"), r = await fixture("regroup-clearance");
    await regroup.setup(r);
    await t.test("regroup transfer, split and expanded inventory never cover either hull", async () => {
      for (let i = 0; i < 3; i++) {
        await regroup.steps[i].run(r);
        for (const id of ["a-1", "a-2"])
          assert.notEqual(await r.page.locator(`#regroupClusters [data-cluster="${id}"] [data-module]`).first().getAttribute("aria-disabled"), "true",
            "existing hulls retain editable hardware after a transfer or separation draft");
        await r.page.mouse.move(1700, 850);
        await capture(r, ["regroup-coast", "regroup-transfer", "regroup-expanded"][i]);
      }
      await r.page.click("#moduleTopology > summary"); await r.page.waitForTimeout(100);
      await capture(r, "regroup-inventory");
    });
    const orbit = require("./ux/scenarios/orbit-altitude-drag.cjs"), o = await fixture("orbit-clearance");
    await orbit.setup(o);
    await t.test("orbit and off-layer selection remain clear and show a directional recovery control", async () => {
      for (let i = 0; i < orbit.steps.length; i++) {
        await orbit.steps[i].run(o);
        await capture(o, ["orbit-transit", "orbit", "offscreen-ship", "orbit-precision"][i]);
      }
      assert.equal(await o.page.locator("#selectionLocator").isVisible(), true);
      assert.match(await o.page.textContent("#selectionLocator"), /L2/);
    });
    await t.test("chevron click and keyboard focus centre the original hull without changing zoom or drafts", async () => {
      const before = await o.page.evaluate(() => ({ radius: window.__systemUI.state.camera.radius,
        draft: JSON.stringify(window.__systemUI.state.groups), selected: [...window.__systemUI.state.selected] }));
      await o.page.click("#selectionLocator");
      assert.ok(await o.page.evaluate(() => {
        const ui = window.__systemUI, ship = ui.state.view.own.find(s => ui.state.selected.has(s.id)), q = ui.transform().point(ship);
        return ui.state.layer === ship.layer && q.x > 0 && q.x < innerWidth && q.y > 0 && q.y < innerHeight;
      }));
      assert.deepEqual(await o.page.evaluate(() => ({ radius: window.__systemUI.state.camera.radius,
        draft: JSON.stringify(window.__systemUI.state.groups), selected: [...window.__systemUI.state.selected] })), before);
      await capture(o, "recovered-ship");
      await o.page.locator("#map").focus(); await o.press("0");
      const radius = await o.page.evaluate(() => window.__systemUI.state.camera.radius);
      await o.page.focus("#redockSelection");
      assert.equal(await o.page.evaluate(() => window.__systemUI.state.layer), 2);
      assert.equal(await o.page.evaluate(() => window.__systemUI.state.camera.radius), radius);
      await hullClearance(o.page, "keyboard-recovered-ship", measurements);
    });
    await saveMeasurements(measurements, "overlap-regroup-orbit.json");
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
