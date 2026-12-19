"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js");
const { launch, findMapObject, openMapContext, openShipTask, clearMapSelection, systemFixtureAssets } = require("./helpers/browser.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

async function planningPage(t, w) {
  const browser = await launch({ chromium });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => errors.push(e.message));
  const assets = await systemFixtureAssets("fixture");
  const observation = { ...S.observe(w, "a"), matchId: "fixture", boundaryRevision: 2, submitted: false };
  await page.route("http://meet.test/**", async route => {
    if (await require("./ux/font-route.cjs")(route)) return;
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return assets(route);
    const body = route.request().postDataJSON();
    try {
      const json = url.pathname.endsWith("/preview") ? S.preview(w, "a", body.command, { horizon: body.horizon }) : observation;
      return route.fulfill({ json });
    } catch (error) {
      return route.fulfill({ status: 400, json: { error: error.message, issues: error.issues } });
    }
  });
  await page.addInitScript(() => localStorage.setItem("cbeams-system-player",
    JSON.stringify({ matchId: "fixture", side: "a", token: "fixture", url: location.origin })));
  await page.goto("http://meet.test/system.html");
  const ready = () => page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" &&
    !window.__systemUI.state.busy && !window.__systemUI.state.previewing);
  const drafts = () => page.evaluate(() => window.__systemUI.state.groups);
  await ready();
  return { page, ready, drafts, observation, errors };
}

test("bearing inspection shows a public site crossing without claiming range or issuing orders", { skip: !chromium }, async t => {
  const w = S.create(9513, 2391370877, { deploymentBudgetPolicy: "exact-v1" });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const site = S.observe(w, "a").publicRelicSites[0], body = S.bodyPose(w.bodies, site.bodyId, 0);
  const x = body.x - 20000, y = body.y - 13;
  Object.assign(w.ships.find(s => s.id === "a-1"), { x, y, layer: 0, vx: 0, vy: 0 });
  deliverContact(w, { id: "site-ray", ownerId: "a-1", layer: 0, kind: "bearing", epoch: 0,
    receiverX: x, receiverY: y, bearing: 0, bearingSigma: .005, channel: "scout" });
  const { page, drafts, errors } = await planningPage(t, w);
  const before = await drafts();
  const point = await page.evaluate(({ x, y }) => {
    const ui = window.__systemUI, s = ui.state;
    s.selected.clear(); s.layer = 0; s.follow = null;
    s.camera = { ...s.camera, x: x + 10000, y, radius: 14800 };
    ui.render(); ui.draw();
    const marker = s.markers.find(m => m.id === "site-ray");
    return { x: marker.x, y: marker.y };
  }, { x, y });
  await page.mouse.move(point.x, point.y);
  const inspection = page.locator("#contactBands");
  await inspection.waitFor();
  assert.match(await inspection.innerText(), /13 km from .* center at measurement\s*Range unknown/);
  await page.screenshot({ path: ".test-work/bearing-site.png" });
  await page.mouse.click(point.x, point.y);
  await page.mouse.move(36, 400);
  await page.keyboard.press("Escape");
  await inspection.waitFor({ state: "hidden" });
  assert.deepEqual(await drafts(), before);
  assert.deepEqual(errors, []);
});

test("the draft capture warning survives deselection and clears on undo", { skip: !chromium }, async t => {
  const w = S.create(9636, 2654428189, { deploymentBudgetPolicy: "exact-v1" });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships[0], body = w.bodies.find(b => b.id === w.relics[0].bodyId);
  const p = S.bodyPose(w.bodies, body.id, 0), radius = body.radius + 80;
  Object.assign(ship, { layer: 0, x: p.x + radius, y: p.y, vx: p.vx, vy: p.vy + Math.sqrt(body.mu / radius) });
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId: body.id } }],
    continue: S.observe(w, "a").own.slice(1).map(s => s.id) }, { assess: false });
  S.capture(w, 0);
  assert.equal(ship.extraction.active, true);
  const { page, ready, errors } = await planningPage(t, w);
  await findMapObject(page, ship.id);
  await openShipTask(page, "sensor");
  await page.waitForSelector("#sensorControl");
  await page.screenshot({ path: ".test-work/standing-sensor.png" });
  await page.click("#closeSocket");
  await openMapContext(page, body.id, "body");
  await page.click('[data-context-action="orbit"]');
  await ready();
  const alert = page.locator("#extractionAlert button").filter({ hasText: "Draft stops capture" });
  await alert.waitFor();
  assert.ok((await alert.innerText()).includes(body.name));
  await clearMapSelection(page);
  assert.ok(await alert.isVisible());
  await page.screenshot({ path: ".test-work/capture-warning.png" });
  await page.click("#undoTarget");
  await ready();
  assert.ok(!await alert.count());
  assert.deepEqual(errors, []);
});

test("cargo inspection keeps a fresh channel bearing separate from the older motion fit", { skip: !chromium }, async t => {
  const w = S.create(9636, 2654428189, { deploymentBudgetPolicy: "exact-v1" });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const { page, drafts, errors } = await planningPage(t, w);
  const point = await page.evaluate(() => {
    const ui = window.__systemUI, s = ui.state, o = s.view, id = "cargo-a-1";
    const fix = { kind: "mobile", layer: 0, epoch: o.time - 210, x: 120000, y: 25000, vx: 2, vy: 0,
      positionSigma: 12, velocitySigma: .2, projectedPositionSigma: 54, stale: true };
    o.relic.mobile = { lastReceivedAt: o.time - 3, tracks: [{ id, fix }], bearings: [{ receivedAt: o.time - 3 }] };
    o.contacts.push({ ...fix, kind: "cargo", id });
    s.selected.clear(); s.layer = 0; s.follow = null;
    s.camera = { ...s.camera, x: fix.x, y: fix.y, radius: 9000 };
    ui.render(); ui.draw();
    const { x, y } = s.markers.find(m => m.id === id && m.kind === "cargo");
    return { x, y };
  });
  await page.mouse.move(point.x, point.y);
  const panel = page.locator("#contactBands");
  await panel.waitFor();
  const text = await panel.innerText();
  assert.match(text, /210 s old/);
  assert.match(text, /bearing 3 s old/);
  assert.match(text, /54 km/);
  await page.screenshot({ path: ".test-work/cargo-evidence.png" });
  assert.deepEqual(await drafts(), []);
  assert.deepEqual(errors, []);
});

test("Coordinate a public moon before first contact, transit from L2 and undo without ordering capture", { skip: !chromium }, async t => {
  const w = S.create(9636, 2654428189, { deploymentBudgetPolicy: "exact-v1" });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const { page, ready, drafts, observation, errors } = await planningPage(t, w);
  const bodyId = observation.publicRelicSites.find(site => site.bodyId.includes("moon")).bodyId;
  const moon = observation.bodies.find(b => b.id === bodyId);
  assert.equal(observation.contacts.length, 0);
  await findMapObject(page, "a-1");
  await page.click("#continueRemaining");
  await ready();
  await page.click('[data-layer="0"]');
  await findMapObject(page, bodyId);
  const before = await drafts();
  const open = async () => {
    await openMapContext(page, bodyId, "body");
    await page.locator('[data-context-action="coordinate-encounter"]').click();
    await page.waitForSelector("#encounter[open]");
  };
  await open();
  assert.ok((await page.textContent("#encSource")).includes(moon.name));
  await page.keyboard.press("Escape");
  assert.deepEqual(await drafts(), before);
  await open();
  await page.fill('[data-slot="x"]', "0");
  await page.fill('[data-slot="y"]', "0");
  await page.click("#encSolve");
  await page.waitForSelector("#encOptions button");
  assert.equal(await page.getAttribute("#encStage", "aria-disabled"), "true");
  await page.fill('[data-slot="x"]', String(Math.ceil(moon.radius) + 2000));
  await page.fill("#encAfter", "10800");
  await page.fill("#encCoast", "20");
  await page.click("#encFit");
  await page.click("#encSolve");
  await page.waitForSelector("#encOptions button", { timeout: 60000 });
  await page.mouse.move(15, 15);
  await page.screenshot({ path: ".test-work/encounter-moon.png" });
  assert.equal(await page.getAttribute("#encStage", "aria-disabled"), "false", await page.textContent("#encStatus"));
  assert.deepEqual(await drafts(), before);
  await page.click("#encOverview");
  await page.click("#encNow");
  await page.screenshot({ path: ".test-work/encounter-transit.png" });
  await page.click("#encStage");
  await ready();
  const staged = await drafts();
  assert.equal(staged.length, 1);
  assert.deepEqual(staged[0].shipIds, ["a-1"]);
  const legs = staged[0].flight.legs;
  assert.deepEqual(legs.filter(l => l.mode === "translate").map(l => l.toLayer), [1, 0]);
  assert.ok(legs.slice(2).every(l => ["burn", "coast"].includes(l.mode)));
  S.validateCommands(w, "a", { groups: staged, duration: 600, continue: observation.own.slice(1).map(s => s.id) });
  await page.click("#undoTarget");
  await ready();
  assert.deepEqual(await drafts(), before);
  assert.deepEqual(errors, []);
});

test("Coordinate previews a moving track, compares mixed hulls and stages one reversible flight edit", { skip: !chromium }, async t => {
  const w = S.create(1573, 125);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  for (const [i, s] of w.ships.entries()) if (s.side === "a")
    Object.assign(s, { x: 135000 + i * 100, y: 3200 + i * 35, vx: 3, vy: -2, layer: 2 });
  deliverContact(w, { id: "local-estimate", ownerId: "a-1", layer: 2, kind: "track", epoch: 0,
    x: 137000, y: 3700, vx: 3, vy: -2, positionSigma: 60, velocitySigma: .03, observations: 3 });
  const { page, ready, drafts, observation, errors } = await planningPage(t, w);
  const open = async () => {
    await findMapObject(page, "local-estimate");
    await openMapContext(page, "local-estimate", "contact");
    await page.click('[data-context-action="coordinate-encounter"]');
    await page.waitForSelector("#encounter[open]");
  };
  await findMapObject(page, "a-1");
  await page.click("#continueRemaining");
  await ready();
  await page.evaluate(() => {
    const ui = window.__systemUI;
    ui.state.selected = new Set(["a-1", "a-2", "a-3"]); ui.render();
  });
  const before = await drafts();
  await open();
  assert.equal(await page.locator("#encShips select").count(), 3);
  await page.fill("#encAfter", "300");
  await page.fill("#encCoast", "25");
  await page.selectOption("#encShips select[data-member='2']", "1");
  await page.fill("#encOffset", "5");
  await page.locator("#encMap").press("Shift+ArrowUp");
  assert.equal(await page.inputValue('[data-slot="vy"]'), "1");
  await page.click("#encMatch");
  await page.click("#encShips button[data-hull='0']");
  await page.fill('[data-slot="x"]', "400");
  await page.click("#encFit");
  const rect = await page.locator("#encMap").boundingBox();
  const x = rect.x + rect.width * (580 + 384) / 1160, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 45, y - 55); await page.mouse.up();
  assert.ok(+await page.inputValue('[data-slot="x"]') > 425);
  await page.mouse.move(x + 81, y - 55); await page.mouse.down();
  await page.mouse.move(x + 105, y - 72); await page.mouse.up();
  assert.ok(+await page.inputValue('[data-slot="vx"]') > 0);
  await page.click("#encFit");
  const solve = async () => {
    await page.click("#encSolve");
    await page.waitForSelector("#encOptions button");
  };
  await solve();
  assert.equal(await page.getAttribute("#encStage", "aria-disabled"), "false", await page.textContent("#encStatus"));
  assert.equal(await page.locator("#encLanes button").count(), 3);
  await page.click("#encOverview");
  await page.fill("#encTime", "70");
  await page.mouse.move(12, 12);
  await page.screenshot({ path: ".test-work/encounter-paths.png" });
  await page.click("#encFit");
  await page.click("#encArrival");
  await page.mouse.move(12, 12);
  await page.screenshot({ path: ".test-work/encounter-slots.png" });
  assert.ok(await page.locator("#encounter").evaluate(el =>
    el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
  const originalX = await page.inputValue('[data-slot="x"]');
  await page.focus("#encMap");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.locator("#encOptions button").count(), 0);
  await page.fill('[data-slot="x"]', originalX);
  assert.deepEqual(await drafts(), before);
  await page.fill("#encPeak", "0");
  await page.check("#encLock");
  assert.equal(await page.locator("#encOptions button").count(), 0);
  await solve();
  assert.equal(await page.getAttribute("#encStage", "aria-disabled"), "true");
  assert.doesNotMatch(await page.textContent("#encOptions"), /Later/);
  await page.screenshot({ path: ".test-work/encounter-miss.png" });
  await page.fill("#encPeak", "");
  await page.uncheck("#encLock");
  await solve();
  await page.locator("#encOptions button").filter({ hasText: "Later" }).click();
  await page.click("#encBrief");
  await ready();
  assert.equal(await page.evaluate(() => window.__systemUI.state.openSocket?.task), "captain");
  const staged = await drafts();
  assert.equal(staged.length, 3);
  assert.ok(staged.every(g => g.flight.mode === "sequence" && !g.flight.captainFlightLock));
  assert.deepEqual(staged.map(g => Math.round(g.flight.legs.reduce((n, l) => n + (l.duration ?? 0), 0))), [450, 455, 455]);
  S.validateCommands(w, "a", { groups: staged, duration: 600, continue: observation.own.slice(3).map(s => s.id) });
  await page.click("#undoTarget");
  await ready();
  assert.deepEqual(await drafts(), before);
  await open();
  assert.equal(await page.inputValue("#encAfter"), "450");
  assert.equal(await page.inputValue("#encOffset"), "0");
  assert.equal(await page.inputValue("select[data-member='2']"), "1");
  await solve();
  await page.evaluate(() => { const ui = window.__systemUI; ui.state.view.boundaryRevision++; ui.draw(); });
  assert.equal(await page.getAttribute("#encStage", "aria-disabled"), "true");
  await page.keyboard.press("Escape");
  assert.deepEqual(await drafts(), before);
  assert.deepEqual(errors, []);
});
