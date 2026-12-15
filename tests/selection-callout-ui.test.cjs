"use strict";
const { launch, findMapObject, clearMapSelection, openShipTask } = require("./helpers/browser.cjs");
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

test("the command strip clears map objects after pans and can be parked or re-docked",
  { skip: !chromium, timeout: 60000 }, async t => {
  const dir = path.resolve(".validation-tmp", `strip-pan-${randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir }), errors = [];
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/fonts/*.woff2", fontRoute);
    const c = createContext(page, url, dir, "strip-pan", { slow: 0 }); c.url = url;
    await openMatch(c); await deploy(c); await selectShip(c);
    const strip = page.locator("#shipCommandCallout"), grip = page.locator("#shipCommandName");
    const box = () => strip.boundingBox();
    const geometry = () => page.evaluate(() => {
      const { state } = window.__systemUI;
      const { x, y } = document.querySelector("#map").getBoundingClientRect();
      return state.markers.filter(m => !m.otherLayer &&
        ["ship", "contact", "cargo", "body", "gateway", "relic", "edge-relic"].includes(m.kind)).map(m =>
        ({ id: m.id, kind: m.kind, x: x + m.x, y: y + m.y, radius: m.clearance ?? m.radius, selected: state.selected.has(m.id) }));
    });
    const covers = (r, m, radius = m.radius) => m.x + radius > r.x && m.x - radius < r.x + r.width &&
      m.y + radius > r.y && m.y - radius < r.y + r.height;
    const clear = async r => assert.deepEqual((await geometry()).filter(m => covers(r, m)), [], "strip covers no map objects");
    const objectAt = (kind, id, x, y) => page.evaluate(({ kind, id, x, y }) => {
      const { state, transform, draw } = window.__systemUI, map = document.querySelector("#map").getBoundingClientRect();
      const location = transform().world({ x: x - map.x, y: y - map.y });
      if (kind === "gateway") {
        const sample = state.view.gateways.find(g => g.layer === state.layer);
        state.view.gateways.push({ ...sample, id, ...location });
      } else {
        state.view.contacts.push({ id, kind: "track", layer: state.layer, ...location, vx: 0, vy: 0,
          epoch: state.view.time, deliveredAt: state.view.time, ownerId: [...state.selected][0], stale: true, positionSigma: 100 });
      }
      draw();
    }, { kind, id, x, y });
    const pan = async (x, y, dy) => {
      await page.mouse.move(x, y);
      assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, { x, y }), "map");
      await page.mouse.down();
      await page.mouse.move(x, y + dy, { steps: 5 });
    };
    await t.test("the strip is stationary during real mouse pans and clears objects on release or cancellation", async () => {
      await page.locator("#map").focus();
      for (const cancel of [false, true]) {
        const old = await box(), hull = (await geometry()).find(m => m.kind === "ship" && m.selected);
        const dy = hull.y < 540 ? 220 : -220, kind = cancel ? "gateway" : "contact", id = `panned-${kind}`;
        await objectAt(kind, id, old.x + old.width / 2, old.y + old.height / 2 - dy);
        assert.deepEqual(await box(), old);
        await pan(1550, 620, dy);
        await page.waitForFunction(({ id, y }) => window.__systemUI.state.markers.some(m =>
          m.id === id && Math.abs(m.y - y) < 1), { id, y: old.y + old.height / 2 });
        assert.deepEqual(await box(), old, "the strip must not follow the pointer during panning");
        assert.ok(covers(old, (await geometry()).find(m => m.id === id)));
        if (cancel) await page.locator("#map").dispatchEvent("pointercancel");
        else await page.mouse.up();
        const next = await box();
        assert.notDeepEqual(next, old, "pan completion must redraw without another input");
        await clear(next);
        if (cancel) await page.mouse.up();
      }
      const old = await box();
      await objectAt("gateway", "obstructed-strip", old.x + old.width / 2, old.y + old.height / 2);
      assert.notDeepEqual(await box(), old, "new map objects invalidate a cached automatic position without moving the camera");
      await clear(await box());
    });
    await t.test("dragging the ship name parks the strip through pan and zoom, and K resumes and cycles docking without a socket", async () => {
      const old = await box(), title = await grip.boundingBox();
      const dx = old.x > 650 ? -250 : 250, dy = old.y > 440 ? 260 - old.y : 675 - old.y;
      await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
      await page.mouse.down();
      await page.mouse.move(title.x + title.width / 2 + dx, title.y + title.height / 2 + dy, { steps: 5 });
      await page.mouse.up();
      const parked = await box();
      assert.ok(Math.abs(parked.x - old.x - dx) <= 1 && Math.abs(parked.y - old.y - dy) <= 1);
      await pan(1550, 620, -40); await page.mouse.up();
      assert.deepEqual(await box(), parked);
      await page.keyboard.press("+");
      assert.deepEqual(await box(), parked);
      await page.locator("#shipCommandGrip").focus();
      await page.keyboard.press("ArrowRight");
      assert.equal((await box()).x, parked.x + 16);
      assert.equal(await page.locator("#planning").isVisible(), false);
      await page.keyboard.press("k");
      const docked = await box();
      assert.notDeepEqual(docked, parked);
      await clear(docked);
      await page.keyboard.press("k");
      assert.notDeepEqual(await box(), docked, "a second press cycles to another clear spot");
      await clear(await box());
      assert.equal(await page.locator("#planning").isVisible(), false);
      if (process.env.SELECTION_SHOTS) {
        await fs.mkdir(process.env.SELECTION_SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(process.env.SELECTION_SHOTS, "strip-redocked.png") });
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("selected socket docks, stays stable during editing and exposes burn evidence without issuing orders", { skip: !chromium, timeout: 120000 }, async t => {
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
    const rect = () => page.locator("#planning").boundingBox();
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
      const before = await draft(), selected = await selection();
      await page.click("#shipOrders");
      const button = page.locator('[data-context-action="capture-orders"]');
      assert.equal(await button.isVisible(), true);
      assert.equal(await button.getAttribute("aria-disabled"), "true");
      await button.focus();
      assert.match(await page.locator('[role="menu"] .menu-detail').textContent(), /requires layer 0/);
      assert.match(await button.getAttribute("aria-description"), /requires layer 0/);
      await button.press("Enter");
      assert.equal(await draft(), before); assert.equal(await selection(), selected);
      await page.keyboard.press("Escape");
      await openShipTask(page, "sensor");
      const effect = page.locator("#effect");
      assert.equal(await effect.isVisible(), false, "no deception settings without a deceiver");
      await page.click("#closeSocket");
      await page.locator("#map").focus();
    });
    await t.test("the near-hull command strip anchors the module socket; brackets stay centered through zoom", async () => {
      await openShipTask(page, "regroup");
      await shot("callout-coast");
      assert.equal(await page.locator(".planner #regroupClusters [data-cluster]").count(), 1);
      const box = await rect(), hull = await c.mapPoint("a-1"), strip = await page.locator("#shipCommandStrip").boundingBox();
      assert.ok(Math.hypot(Math.max(strip.x - hull.x, hull.x - strip.x - strip.width, 0),
        Math.max(strip.y - hull.y, hull.y - strip.y - strip.height, 0)) <= 80, JSON.stringify({ strip, hull }));
      assert.equal(box.x, Math.min(strip.x, page.viewportSize().width - 12 - box.width));
      assert.equal(box.y < strip.y ? strip.y - (box.y + box.height) : box.y - (strip.y + strip.height), 8);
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
    await page.locator("#map").focus(); await c.press("n"); await c.ready();
    await openShipTask(page, "flight");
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
      await page.focus("#mapBurnDuration"); const before = await rect();
      await page.keyboard.press("ArrowRight"); await c.ready();
      assert.deepEqual(await rect(), before);
      const h = await c.marker("leg-vector");
      assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, h), "map",
        "the vector handle is reachable before dragging");
      const tip = await page.evaluate(({ origin, x, y }) => {
        const map = document.querySelector("#map"), planner = document.querySelector("#planning").getBoundingClientRect();
        return Array.from({ length: 16 }, (_, i) => i * Math.PI / 8).map(angle => ({
          x: origin.x + 124 * Math.cos(angle), y: origin.y + 124 * Math.sin(angle),
        })).find(p => document.elementFromPoint(p.x, p.y) === map && Math.hypot(p.x - x, p.y - y) > 25 &&
          (p.x + 16 < planner.left || p.x - 16 > planner.right || p.y + 16 < planner.top || p.y - 100 > planner.bottom));
      }, h);
      assert.ok(tip, "the vector can be dragged clear of the socket");
      await page.mouse.move(h.x, h.y); await page.mouse.down();
      try {
        await page.mouse.move(tip.x, tip.y, { steps: 6 });
        await page.waitForFunction(({ x, y }) => {
          const handle = window.__systemUI.state.markers.find(m => m.kind === "leg-vector");
          return handle && Math.hypot(handle.x - x, handle.y - y) < 2;
        }, tip, { timeout: 5000 });
        assert.deepEqual((await rect()).x, before.x); assert.deepEqual((await rect()).y, before.y);
        assert.ok(await page.evaluate(() => {
          const ui = window.__systemUI, h = ui.state.markers.find(m => m.kind === "leg-vector"),
            r = document.querySelector(".planner").getBoundingClientRect();
          return h.x + 12 < r.left || h.x - 12 > r.right || h.y + 12 < r.top || h.y - 12 > r.bottom;
        }), "the active thrust handle stays on the map throughout the vector gesture");
        assert.ok(await page.evaluate(() => window.__systemUI.state.labelBounds.some(l => /% · .*°/.test(l.text))));
      } finally { await page.mouse.up(); }
      await c.ready();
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
      assert.equal(await page.locator("#burnTooltip").isVisible(), false, "Flight already shows the active burn");
      await page.focus("#flightLegs [data-leg='0']");
      assert.equal(await page.locator("#burnTooltip").isVisible(), false);
      await page.click("#closeSocket");
      const annotation = page.locator("#burnAnnotation");
      await annotation.hover();
      await page.waitForSelector("#burnTooltip", { state: "visible" });
      assert.match(await page.textContent("#burnTooltip"), /Start.*Duration.*Thrust.*Acceleration.*Course.*Propulsive/s);
      assert.deepEqual([await selection(), await draft()], before);
      await shot("burn-hover");
      await page.mouse.move(1600, 400);
      await page.keyboard.press("Tab");
      await annotation.focus();
      assert.equal(await page.locator("#burnTooltip").isVisible(), true);
      assert.deepEqual([await selection(), await draft()], before);
      await page.locator("#map").focus();
    });
    await t.test("pie paints the same fraction as the edited thrust", async () => {
      await openShipTask(page, "flight"); await page.fill("#mapBurnPower", "65");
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
    await t.test("closing the socket and reselecting does not move drafts between hulls", async () => {
      const before = await draft();
      await clearMapSelection(page); assert.equal(await page.locator("#planning").isVisible(), false);
      await findMapObject(page, "a-1");
      await openShipTask(page, "flight");
      assert.equal(await draft(), before);
      await shot("callout-reselected");
    });
    await t.test("off-screen parking and group selection stay bounded", async () => {
      await page.locator("#map").focus();
      for (let i = 0; i < 18; i++) await c.press("ArrowRight");
      await page.waitForTimeout(300);
      let box = await rect();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1920 && box.y + box.height <= 1080);
      assert.ok((await c.mapPoint("a-1")).x < 0, "selection is genuinely outside the viewport");
      assert.ok(box.x <= 9, `off-screen selection parks at its nearest edge: ${JSON.stringify({ socket: box,
        strip: await page.locator("#shipCommandStrip").boundingBox() })}`);
      await shot("callout-edge");
      await page.click("#fitSelection");
      const escortId = await page.evaluate(() => window.__systemUI.state.view.own.find(ship => !ship.modules.capture).id);
      await page.keyboard.down("Shift");
      try {
        const escort = await c.mapPoint(escortId), isMap = await page.evaluate(p =>
          document.elementFromPoint(p.x, p.y) === document.getElementById("map"), escort);
        if (isMap) await page.mouse.click(escort.x, escort.y);
        else {
          await page.locator("#openLayerDetails").click();
          await page.locator(`#fleetPopover [data-fleet-ship="${escortId}"]`).click({ modifiers: ["Shift"] });
          await page.locator("#closeFleetPopover").click();
        }
      } finally { await page.keyboard.up("Shift"); }
      assert.equal(await page.evaluate(() => window.__systemUI.state.selected.size), 2);
      await page.click("#fitSelection"); await page.waitForTimeout(300);
      await openShipTask(page, "flight");
      await shot("callout-group");
      assert.equal(measurements.at(-1).hulls.length, 2, "the group capture frames both selected brackets");
      box = await rect(); assert.ok(box.x + box.width <= 1920 && box.y + box.height <= 1080);
      await page.click("#shipOrders");
      const capture = page.locator('[data-context-action="capture-orders"]');
      assert.match(await capture.getAttribute("aria-description"), /requires layer 0/);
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
      await openShipTask(r.page, "regroup");
      await capture(r, "regroup-inventory");
    });
    const orbit = require("./ux/scenarios/orbit-altitude-drag.cjs"), o = await fixture("orbit-clearance");
    await orbit.setup(o);
    await t.test("orbit and off-layer selection remain clear and show a directional recovery control", async () => {
      for (let i = 0; i < orbit.steps.length; i++) {
        await orbit.steps[i].run(o);
        await capture(o, ["orbit-transit", "orbit", "offscreen-ship", "orbit-precision"][i]);
      }
      assert.equal(await o.page.locator("#fitSelection").isVisible(), true);
    });
    await t.test("mouse and keyboard recover the original hull without changing drafts", async () => {
      const { id, layer } = await o.page.evaluate(() => {
        const { state } = window.__systemUI;
        const ship = state.view.own.find(s => state.selected.has(s.id));
        return { id: ship.id, layer: ship.layer };
      });
      await findMapObject(o.page, id);
      await openShipTask(o.page, "flight");
      const otherLayer = o.page.locator(`#layerStrips [data-layer="${layer === 0 ? 1 : 0}"]`);
      await otherLayer.click();
      await o.page.locator("#selectionLocator").waitFor({ timeout: 5000 });
      const before = await o.page.evaluate(() => ({
        draft: JSON.stringify(window.__systemUI.state.groups), selected: [...window.__systemUI.state.selected] }));
      await o.page.click("#selectionLocator");
      assert.ok(await o.page.evaluate(() => {
        const ui = window.__systemUI, ship = ui.state.view.own.find(s => ui.state.selected.has(s.id)), q = ui.transform().point(ship);
        return ui.state.layer === ship.layer && q.x > 0 && q.x < innerWidth && q.y > 0 && q.y < innerHeight;
      }));
      assert.deepEqual(await o.page.evaluate(() => ({
        draft: JSON.stringify(window.__systemUI.state.groups), selected: [...window.__systemUI.state.selected] })), before);
      await capture(o, "recovered-ship");
      await otherLayer.press("Enter");
      await o.page.locator("#selectionLocator").press("Enter");
      assert.equal(await o.page.evaluate(() => window.__systemUI.state.layer), layer);
      await hullClearance(o.page, "keyboard-recovered-ship", measurements);
    });
    await saveMeasurements(measurements, "overlap-regroup-orbit.json");
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
