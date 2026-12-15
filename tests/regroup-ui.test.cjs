"use strict";
const { launch, findMapObject, clearMapSelection } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), S = require("../system-model.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

async function fixture(browser, coupledFleet = false) {
  const world = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(world, side, S.initialPlan(side, world.entryBearings[side], world.arrival));
  world.time = 10;
  for (const ship of world.ships) Object.assign(ship, { layer: 0, x: ship.id === "a-1" ? 900000 : ship.id === "a-2" ? 900000.5 : 900005,
    y: ship.side === "a" ? 0 : -7000000, vx: ship.id === "a-3" ? 601 : 600, vy: 0,
    localFleetId: ship.side === "a" ? "a-regroup" : "b-regroup" });
  world.localCouplings = { "a-1|a-2": { since: 0 }, "a-1|a-3": { since: 0 } };
  Object.assign(world.ships.find(s => s.id === "a-4"), { x: 900000.4, y: .4, vx: 601 });
  Object.assign(world.ships.find(s => s.id === "a-5"), { x: 900000.5, y: -.3 });
  Object.assign(world.ships.find(s => s.id === "a-6"), { x: 900000.7, y: .3, localFleetId: null });
  if (coupledFleet) for (const [i, ship] of world.ships.filter(s => s.side === "a").entries()) {
    Object.assign(ship, { x: 900000 + i / 10, y: 0, vx: 600, localFleetId: "a-regroup" });
    if (i) world.localCouplings[`a-1|${ship.id}`] = { since: 0 };
  }
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), submissions = [], errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const observation = () => ({ ...S.observe(world, "a"), matchId: "fixture", submitted: false });
  await page.route("http://regroup.test/**", async route => {
    if (await require("./ux/font-route.cjs")(route)) return;
    const name = path.basename(new URL(route.request().url()).pathname);
    if (route.request().url().includes("/api/")) {
      try {
        const body = route.request().postDataJSON();
        let value = observation();
        if (name === "preview") value = S.preview(world, "a", body.command, { horizon: body.horizon });
        if (name === "orders") { S.validateCommands(world, "a", body.command); submissions.push(body.command); value.submitted = true; }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(value) });
      } catch (e) { await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: e.message, issues: e.issues }) }); }
    } else if (/^[a-z0-9-]+\.(js|css|html)$/.test(name)) {
      let content = await fs.readFile(path.join(__dirname, "..", name), "utf8");
      if (name === "system.html") content = content.replace('<script src="system.js">', '<script>window.CBEAMS_BUILD={id:"fixture"};</script><script src="system.js">');
      await route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body: content });
    } else await route.fulfill({ status: 404, body: "" });
  });
  await page.addInitScript(() => localStorage.setItem("cbeams-system-player", JSON.stringify({ matchId: "fixture", side: "a", token: "fixture", url: location.origin })));
  await page.goto("http://regroup.test/system.html");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !window.__systemUI.state.busy);
  assert.equal(await page.textContent("#error"), "", "initial rendering succeeds");
  await page.locator("#map").focus(); await page.keyboard.press("0");
  await findMapObject(page, "a-1");
  await page.locator("#map").press("g");
  return { page, submissions, errors, world };
}
const draft = page => page.evaluate(() => window.__systemUI.state.reconfigure);
const ready = page => page.waitForFunction(() => !window.__systemUI.state.previewing);
async function drag(page, source, target) {
  const a = await page.locator(source).first().boundingBox(), b = await page.locator(target).first().boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 }); await page.mouse.up(); await ready(page);
}
async function presentation(page) {
  const result = await page.evaluate(() => {
    const s = window.__systemUI.state, map = document.querySelector("#map").getBoundingClientRect(), scale = Math.min(map.width, map.height) / (2 * s.camera.radius);
    const overlap = (a, b, pad = 0) => a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
    const clusters = [...document.querySelectorAll("#regroupClusters [data-cluster]")].map(el => el.getBoundingClientRect());
    const point = p => { const q = window.__systemUI.transform().point(p); return { x: map.left + q.x, y: map.top + q.y }; };
    const crosses = (a, b, r) => {
      let lo = 0, hi = 1;
      for (const [axis, min, max] of [["x", r.left - 6, r.right + 6], ["y", r.top - 6, r.bottom + 6]]) {
        const d = b[axis] - a[axis];
        if (Math.abs(d) < 1e-9) { if (a[axis] < min || a[axis] > max) return false; }
        else { const x = (min - a[axis]) / d, y = (max - a[axis]) / d; lo = Math.max(lo, Math.min(x, y)); hi = Math.min(hi, Math.max(x, y)); }
      }
      return lo <= hi;
    };
    const polylines = [...s.paths, ...s.standingPaths].map(path => path.points).concat(s.view.own.map(ship => ship.trail || []));
    const segments = polylines.flatMap(points => points.slice(1).flatMap((p, i) => {
      const prior = points[i];
      return (p.layer ?? 0) === s.layer && (prior.layer ?? 0) === s.layer && (p.segment ?? 0) === (prior.segment ?? 0) ? [[point(prior), point(p)]] : [];
    }));
    const banner = document.querySelector("#shipCommandStrip"), clock = document.querySelector("#status").getBoundingClientRect();
    const readout = document.querySelector('#regroupClusters [data-regroup-link="a-2"]');
    const split = document.querySelector("#regroupClusters .new-cluster").getBoundingClientRect();
    const hull = point(s.view.own.find(ship => ship.id === "a-1"));
    return {
      clock: !banner.hidden && overlap(banner.getBoundingClientRect(), clock, 4),
      ids: !banner.hidden && /a-(?:1|2|ui-detached)/.test(banner.textContent),
      hints: /Own modules|Coupled · drag|drag \/ Space/.test(document.querySelector("#regroupClusters").innerText),
      detachedReadout: !!readout && !readout.closest('[data-cluster="a-2"]'),
      trajectory: clusters.some(r => segments.some(([a, b]) => crosses(a, b, r))),
      forward: clusters.slice(0, 2).some(r => r.right > hull.x),
      remoteStatus: !banner.hidden && !banner.contains(document.querySelector("#shipCommandState")),
      splitLabel: s.labelBounds.filter(l => / · L\d/.test(l.text)).some(l => overlap(split, { left: map.left + l.x, right: map.left + l.x + l.w, top: map.top + l.y, bottom: map.top + l.y + l.h }, 6))
    };
  });
  assert.deepEqual(result, { clock: false, ids: false, hints: false, detachedReadout: false, trajectory: false, forward: false, remoteStatus: false, splitLabel: false });
}

test("regroup links, exact-ID drag transfer, split, merge, undo and normal seal", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, errors, submissions, world } = await fixture(browser);
    assert.match(await page.textContent('[data-regroup-link="a-2"]'), /Escort · 0.5 km · 0.000 km\/s · ready/);
    assert.match(await page.getAttribute('[data-regroup-link="a-3"]', "aria-description"), /Range > 1 km/);
    const unavailable = page.locator('[data-regroup-link="a-3"]');
    await unavailable.focus();
    assert.match(await page.textContent("#instrument-tip"), /Range > 1 km/);
    assert.match(await page.textContent("#instrument-tip"), /Relative speed > 0.1 km\/s/);
    await unavailable.press("Enter");
    assert.deepEqual(await draft(page), [], "an unavailable control cannot issue a topology change");
    assert.match(await page.getAttribute('[data-regroup-link="a-4"]', "aria-description"), /Relative speed > 0.1 km\/s/);
    assert.match(await page.getAttribute('[data-regroup-link="a-5"]', "aria-description"), /0\/10 s coupling/);
    assert.match(await page.getAttribute('[data-regroup-link="a-6"]', "aria-description"), /Coupling unknown/);
    assert.equal(await page.locator('#regroupClusters [data-cluster]').count(), 2);
    const source = '#regroupClusters [data-source="a-1"]', target = '#regroupClusters [data-cluster="a-2"]';
    const id = await page.locator(source).first().getAttribute("data-physical-id");
    await drag(page, source, target);
    assert.deepEqual(await draft(page), [{ kind: "dock", shipId: "a-1", targetId: "a-2", moduleIds: [id] }]);
    assert.match(await page.textContent("#commitRegroupSummary"), /Transfer modules: Relic courier → Escort/);
    await presentation(page);
    assert.equal(await page.locator(`#regroupClusters [data-source="a-2"][data-physical-id="${id}"]`).count(), 1);
    assert.equal(await page.locator(".regroup-draft").count(), 2);
    await page.click("#undoRegroup"); await ready(page); assert.deepEqual(await draft(page), []);
    await drag(page, source, "#regroupClusters .new-cluster");
    const split = (await draft(page))[0];
    assert.equal(split.kind, "separate"); assert.deepEqual(split.moduleIds, [id]); assert.match(split.childId, /^a-ui-detached-/);
    assert.match(await page.textContent("#regroupClusters"), /New hull · drop modules or click to order/);
    assert.equal(world.ships.find(s => s.id === "a-1").inventory.some(m => m.id === id), true, "draft never changes physical world");
    await page.click("#undoRegroup"); await ready(page);
    await drag(page, '#regroupClusters [data-vessel="a-1"]', target);
    assert.deepEqual(await draft(page), [{ kind: "dock", shipId: "a-1", targetId: "a-2" }]);
    await page.click("#undoRegroup"); await ready(page);
    await drag(page, source, target);
    await page.click("#continueRemaining");
    await page.click("#roll"); await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    assert.deepEqual(submissions[0].reconfigure, [{ kind: "dock", shipId: "a-1", targetId: "a-2", moduleIds: [id] }]);
    assert.equal(await page.isDisabled("#undoRegroup"), true);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("regroup keyboard pickup, target cycling, cancellation, split and docking seal", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, errors, submissions } = await fixture(browser);
    await page.click("#closeSocket");
    await page.locator("#map").focus(); await page.keyboard.press("g");
    assert.equal(await page.locator("#planning").getAttribute("data-task"), "regroup");
    for (let i = 0; i < 10 && !await page.locator('#regroupClusters [data-source="a-1"]:focus').count(); i++)
      await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.source), "a-1");
    await page.keyboard.press("Space"); await page.keyboard.press("Escape");
    assert.deepEqual(await draft(page), []);
    await page.keyboard.press("Space"); await page.keyboard.press("ArrowRight");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.vessel), "a-1");
    await page.keyboard.press("ArrowRight"); await page.keyboard.press("Enter"); await ready(page);
    assert.equal((await draft(page))[0].kind, "dock");
    await presentation(page);
    await page.click("#undoRegroup"); await ready(page);
    await page.locator('#regroupClusters [data-source="a-1"]').first().focus();
    await page.keyboard.press("Space"); await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.hasAttribute("data-new-ship")), true);
    await page.keyboard.press("Enter"); await ready(page);
    assert.equal((await draft(page))[0].kind, "separate");
    await page.click("#undoRegroup"); await ready(page);
    await page.locator('#regroupClusters [data-vessel="a-1"]').focus(); await page.keyboard.press("Space"); await page.keyboard.press("ArrowRight"); await page.keyboard.press("Enter"); await ready(page);
    assert.equal((await draft(page))[0].kind, "dock");
    await page.click("#continueRemaining");
    await page.click("#roll"); await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    assert.deepEqual(submissions[0].reconfigure, [{ kind: "dock", shipId: "a-1", targetId: "a-2" }]);
    assert.match(await page.textContent("#commitRegroupSummary"), /SEALED · Dock & merge Relic courier into Escort/);
    await presentation(page);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("own-ship context merge/transfer report ineligible geometry and unknown coupling; clusters avoid hulls", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, errors } = await fixture(browser);
    const open = async id => {
      const p = await page.evaluate(id => { const s = window.__systemUI.state, m = s.markers.find(m => m.id === id), r = document.querySelector("#map").getBoundingClientRect(); return { x: m.x + r.left, y: m.y + r.top }; }, id);
      await page.mouse.click(p.x, p.y, { button: "right" });
    };
    // At system scale coincident hulls share a hit area; focus a close, honest 2D view.
    await page.evaluate(() => { Object.assign(window.__systemUI.state.camera, { x: 900002, y: 0, radius: 12 }); window.__systemUI.draw(); });
    await open("a-3");
    assert.equal(await page.locator('[role="menu"]').isVisible(), true, await page.evaluate(() => ({ picked: window.__systemUI.state.picked, markers: window.__systemUI.state.markers.filter(m => m.kind === "ship"), error: document.querySelector("#error").textContent })));
    assert.match(await page.locator('[data-context-action="dock-merge"]').innerText(), /Dock & merge into/);
    assert.equal(await page.getAttribute('[data-context-action="transfer-modules"]', "aria-disabled"), "true");
    await page.locator('[data-context-action="transfer-modules"]').focus();
    assert.match(await page.textContent('[role="menu"] small'), /Range > 1 km/);
    await page.keyboard.press("Escape");
    await open("a-2");
    assert.equal(await page.getAttribute('[data-context-action="dock-merge"]', "aria-disabled"), null);
    await page.click('[data-context-action="transfer-modules"]');
    assert.equal(await page.locator("#planning").getAttribute("data-task"), "regroup");
    assert.equal(await page.locator("#regroupClusters").isVisible(), true);
    const geometry = await page.evaluate(() => {
      const s = window.__systemUI.state, r = document.querySelector("#map").getBoundingClientRect();
      return [...document.querySelectorAll("#regroupClusters [data-cluster]")].map(el => { const b = el.getBoundingClientRect(); return { inside: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight,
        overlaps: s.markers.filter(m => m.kind === "ship").some(m => r.left + m.x > b.left - 12 && r.left + m.x < b.right + 12 && r.top + m.y > b.top - 12 && r.top + m.y < b.bottom + 12) }; });
    });

    assert.ok(geometry.every(g => g.inside && !g.overlaps));
    await fs.mkdir(path.join(__dirname, "../ux-runs/regroup-tests"), { recursive: true });
    await page.screenshot({ path: path.join(__dirname, "../ux-runs/regroup-tests/desktop.png") });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("split seals exact physical IDs; selection clearing leaves its warning and undo visible", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, submissions, errors } = await fixture(browser);
    await drag(page, '#regroupClusters [data-source="a-1"]', "#regroupClusters .new-cluster");
    const expected = await draft(page);
    await clearMapSelection(page);
    assert.equal(await page.isVisible("#regroupClusters"), false);
    assert.equal(await page.isVisible("#shipCommandStrip"), false);
    await page.click("#commitPhase");
    await page.locator("#commitRegroup").waitFor();
    await page.click("#commitUndoRegroup"); await ready(page);
    assert.deepEqual(await draft(page), []);
    await findMapObject(page, "a-1");
    await page.locator("#map").press("g");
    await drag(page, '#regroupClusters [data-source="a-1"]', "#regroupClusters .new-cluster");
    assert.deepEqual(await draft(page), expected);
    await page.click("#continueRemaining");
    await page.click("#roll"); await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    assert.deepEqual(submissions[0].reconfigure, expected);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("full-budget coupled fleet leaves hulls, trajectories and controls clear on desktop", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    {
      const { page, errors } = await fixture(browser, true);
      assert.equal(await page.locator("#regroupClusters [data-cluster]").count(), 6);
      const geometry = await page.evaluate(() => {
        const rects = [...document.querySelectorAll("#regroupClusters [data-cluster],#regroupClusters .new-cluster,#regroupLinks button")].map(el => el.getBoundingClientRect());
        const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        const map = document.querySelector("#map").getBoundingClientRect();
        const hulls = window.__systemUI.state.markers.filter(m => m.kind === "ship").map(m => ({ left: map.left + m.x - 13, right: map.left + m.x + 13, top: map.top + m.y - 13, bottom: map.top + m.y + 13 }));
        return { clipped: rects.some(r => r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight),
          overlap: rects.some((r, i) => rects.slice(i + 1).some(s => overlap(r, s))), hull: rects.some(r => hulls.some(h => overlap(r, h))) };
      });
      await fs.mkdir(path.join(__dirname, "../ux-runs/regroup-tests"), { recursive: true });
      await page.screenshot({ path: path.join(__dirname, `../ux-runs/regroup-tests/full-desktop.png`) });
      assert.deepEqual(geometry, { clipped: false, overlap: false, hull: false });
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
});
