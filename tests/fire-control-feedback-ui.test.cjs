"use strict";
const { launch } = require("./helpers/browser.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
test("G30 idle drift remains must-see without selection, keeps map space, and clears after an accepted hold", { skip: !chromium }, async () => {
  const root = path.resolve(".test-work/captain-g30"), logs = path.join(root, `browser-logs-${process.pid}`);
  await fs.mkdir(logs, { recursive: true });
  const server = createGameServer({ logDir: logs }); let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, w = S.create(1573, 12);
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    w.time = 120;
    const bodies = S.observe(w, "a").bodies, body = bodies.reduce((a, b) => a.x > b.x ? a : b);
    const ship = w.ships.find(s => s.side === "a");
    for (const s of w.ships.filter(s => s.side === "a" && s !== ship)) s.layer = 2;
    Object.assign(ship, { layer: 0, x: body.x + body.radius + 1000, y: body.y, vx: body.vx + 50, vy: body.vy,
      flight: { mode: "burn", heading: 0, power: 1, duration: 60, startedAt: 0 } });
    const delivered = () => ({ ...S.observe(w, "a"), matchId: "captain-g30-fixture", submitted: false });
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
      { matchId: "captain-g30-fixture", token: "fixture-private", url });
    await page.route("**/api/system/matches/captain-g30-fixture**", async route => {
      const action = new URL(route.request().url()).pathname.split("/").pop();
      if (["preview", "validate"].includes(action)) {
        const body = route.request().postDataJSON();
        await route.fulfill({ json: action === "preview" ? S.preview(w, "a", body.command, { horizon: body.horizon ?? 30 }) :
          S.validateCommands(w, "a", body.command) });
      } else await route.fulfill({ json: delivered() });
    });
    await page.goto(url + "/system.html");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    assert.match(await page.locator("#errorMessage").textContent(), new RegExp(`${ship.name}: drifting`));
    assert.equal(await page.locator("#error").isVisible(), true);
    assert.equal(await page.locator("#planning").isVisible(), false, "clearing selection does not hide the warning");
    await page.locator('#layerStrips [data-layer="0"]').click();
    await page.locator("canvas").focus(); await page.keyboard.press("0");
    assert.deepEqual(errors, []);
    await page.waitForFunction(id => window.__systemUI.state.markers.some(m => m.kind === "ship" && m.id === id), ship.id);
    const marker = await page.evaluate(id => window.__systemUI.state.markers.find(m => m.kind === "ship" && m.id === id), ship.id);
    const canvas = await page.locator("canvas").boundingBox();
    await page.mouse.click(canvas.x + marker.x, canvas.y + marker.y);
    assert.equal(await page.locator("#planning").isVisible(), true);
    assert.match(await page.locator("#errorMessage").textContent(), /plot Rendezvous \/ low orbit/);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), [], "selection never issues navigation");
    await page.locator("#fitSelection").click();
    await page.screenshot({ path: path.join(root, "drift-selected-1920.png") });
    await page.locator("#clearSelection").click();
    assert.equal(await page.locator("#planning").isVisible(), false);
    assert.equal(await page.locator("#error").isVisible(), true);
    const area = await page.locator("#error").boundingBox();
    assert.ok(area.height < 120 && area.width * area.height < 1920 * 1080 * .08, "bounded alert keeps map space");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(root, "drift-planning-1920.png") });
    S.applyCommands(w, "a", { hold: [ship.id] }, { assess: false });
    await page.evaluate(view => window.__systemUI.accept(view), delivered());
    assert.doesNotMatch(await page.locator("#errorMessage").textContent(), /drifting from/);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await server.shutdown();
  }
});
test("compact fire readout names the blocker, emitted count and evidence age without an unbounded target list", () => {
  const UI = require("../tactical-ui.js"), target = { contactId: "local-b2", pulsesEmitted: 0,
    firePolicy: "eliminate", allEvaluationsRejected: true, evidenceAge: .51, uncertaintyRadiusKm: 2.4,
    blocker: { name: "Rime 1" }, withheld: { "target-occluded": 6000 } };
  const status = { targets: [target, { ...target, contactId: "second" }, { ...target, contactId: "third" }] };
  const readout = UI.fireControlReadout(status);
  assert.match(readout.text, /local-b2 · 0 pulses · blocked: Rime 1 · age 1 s/);
  assert.match(readout.text, /\+1 targets · turn report/);
  assert.doesNotMatch(readout.text, /third/);
  assert.match(readout.tip, /target-occluded: 6000/);
  assert.match(UI.fireControlReadout(status, { limit: 64 }).text, /third/);
  assert.match(UI.fireControlReadout({ targets: [], warnings: [{ code: "OWN_SHIELD_FIRE_OBSTRUCTION",
    compatibility: "partial", compatibleFraction: .5 }] }).text, /50% firing time clear/);
});
test("selected ship keeps withheld warning visible outside Weapons and stages age stop explicitly", { skip: !chromium }, async () => {
  const root = path.resolve(".test-work/fire-control-feedback-ui"), logs = path.join(root, `logs-${process.pid}`);
  await fs.mkdir(logs, { recursive: true });
  const server = createGameServer({ logDir: logs }); let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, w = S.create(1573, 12);
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "laser"));
    Object.assign(ship, { layer: 0, x: -200, y: 100, vx: 0, vy: 0 });
    const id = "receiver-local-track";
    deliverContact(w, { id, ownerId: ship.id, kind: "track", layer: 0, x: 200, y: 100, vx: 0, vy: 0,
      epoch: 0, deliveredAt: 0, positionSigma: 2.4, velocitySigma: .1, observations: 32 });
    Object.assign(ship.systems.laser, { enabled: true, mode: "track", targetId: id, firePolicy: "eliminate" });
    ship.fireControl = { startTime: 0, endTime: 0, targets: [{ contactId: id, pulsesEmitted: 0, eligible: 0, evaluated: 6000,
      withheld: { "target-occluded": 6000 }, evidenceAge: .51, uncertaintyRadiusKm: 2.4, firePolicy: "eliminate", at: 0,
      occlusion: { blocker: { kind: "public-body", id: "planet-4-moon-1" },
        relation: { layer: 0, from: { x: -200, y: 100 }, limb: { x: -99, y: 100 }, estimate: { x: 200, y: 100 } } } }] };
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
      { matchId: "feedback-fixture", token: "fixture-private", url });
    await page.route("**/api/system/matches/feedback-fixture**", async route => {
      const action = new URL(route.request().url()).pathname.split("/").pop();
      if (["preview", "validate"].includes(action)) {
        const body = route.request().postDataJSON();
        await route.fulfill({ json: action === "preview" ? S.preview(w, "a", body.command, { horizon: body.horizon ?? 30 }) :
          S.validateCommands(w, "a", body.command) });
      } else await route.fulfill({ json: { ...S.observe(w, "a"), matchId: "feedback-fixture", submitted: false } });
    });
    await page.goto(url + "/system.html");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    await page.locator("canvas").focus(); await page.keyboard.press("0");
    const marker = await page.evaluate(id => window.__systemUI.state.markers.find(m => m.kind === "ship" && m.id === id), ship.id);
    const canvas = await page.locator("canvas").boundingBox();
    await page.mouse.click(canvas.x + marker.x, canvas.y + marker.y);
    await page.locator("canvas").focus(); await page.keyboard.press("f");
    assert.equal(await page.locator("#laserEngagement").getAttribute("open"), null);
    assert.equal(await page.locator("#fireControlStatus").isVisible(), true);
    assert.match(await page.locator("#fireControlStatus").textContent(), /Blocker · Cinder blocks line of sight to receiver-local-track/);
    await page.locator("#fireControlStatus").focus();
    assert.match(await page.locator("#fireControlStatus").getAttribute("data-tip"), /Cinder blocks line of sight/);
    const before = await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
    await page.locator("#laserEngagement > summary").click();
    await page.locator("#laserMaxEvidenceAge").fill("30");
    assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), before);
    await page.locator("#stageLaser").press("Enter");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].systems.laser.maxEvidenceAge), 30);
    await page.locator("#laserEngagement > summary").click();
    assert.equal(await page.locator("#fireControlStatus").isVisible(), true);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(root, "blocked-fire-control-1920.png") });
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(logs, { recursive: true, force: true });
  }
});
test("v18 contact band strip, spectra overlay and deceiver band tasking keep analysis out of orders", { skip: !chromium }, async () => {
  const root = path.resolve(".test-work/fire-control-feedback-ui"), logs = path.join(root, `sig-logs-${process.pid}`);
  await fs.mkdir(logs, { recursive: true });
  const server = createGameServer({ logDir: logs }); let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, w = S.create(1573, 12);
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "deceiver"));
    Object.assign(ship, { layer: 0, x: -200, y: 100, vx: 0, vy: 0 });
    const bands = Object.fromEntries(["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead", "quantum-endpoint"]
      .map(k => [k, { state: "not-detected", confidence: .01, snr: .2, epoch: 0, upperBound: .08 }]));
    bands.drive = { state: "present", confidence: .99, snr: 22, epoch: 0 };
    bands.warhead = { state: "present", confidence: .93, snr: 4.5, epoch: 0 };
    deliverContact(w, { id: "trk-7", ownerId: ship.id, kind: "track", layer: 0, x: 600, y: 300, vx: -2, vy: -1,
      epoch: 0, deliveredAt: 0, positionSigma: 4, velocitySigma: .1, observations: 32, bands });
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [], commands = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
      { matchId: "signature-fixture", token: "fixture-private", url });
    await page.route("**/api/system/matches/signature-fixture**", async route => {
      const action = new URL(route.request().url()).pathname.split("/").pop();
      if (["preview", "validate"].includes(action)) {
        const body = route.request().postDataJSON(); commands.push(JSON.stringify(body.command));
        await route.fulfill({ json: action === "preview" ? S.preview(w, "a", body.command, { horizon: body.horizon ?? 30 }) :
          S.validateCommands(w, "a", body.command) });
      } else await route.fulfill({ json: { ...S.observe(w, "a"), matchId: "signature-fixture", submitted: false } });
    });
    await page.goto(url + "/system.html");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    await page.locator("canvas").focus(); await page.keyboard.press("0");
    const canvas = await page.locator("canvas").boundingBox();
    const contact = await page.evaluate(() => window.__systemUI.state.markers.find(m => m.kind === "contact" && m.id === "trk-7"));
    await page.mouse.move(canvas.x + contact.x, canvas.y + contact.y);
    await page.locator("#contactBands").waitFor({ state: "visible" });
    assert.deepEqual(await page.locator("#contactBands .band-chip[data-band]").evaluateAll(els => els.map(e => e.dataset.band)), ["drive", "warhead"]);
    const quiet = await page.locator("#contactBands .band-chip.quiet").getAttribute("data-tip");
    assert.match(quiet, /Not detected:.*≤ 8% of the return/s);
    assert.doesNotMatch(await page.locator("#contactBands").innerHTML(), /absent|concealed/i);
    await page.mouse.move(canvas.x + 20, canvas.y + canvas.height - 200);
    await page.locator("#contactBands").waitFor({ state: "hidden" });

    await page.locator("canvas").focus(); await page.keyboard.press("p");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-system-display")).overlays.spectra), false);
    await page.reload(); await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-system-display")).overlays.spectra), false);

    await page.locator("canvas").focus(); await page.keyboard.press("0");
    const marker = await page.evaluate(id => window.__systemUI.state.markers.find(m => m.kind === "ship" && m.id === id), ship.id);
    await page.mouse.click(canvas.x + marker.x, canvas.y + marker.y);
    await page.locator("canvas").focus(); await page.keyboard.press("f");
    await page.locator("#systemSettings > summary").click();
    await page.locator("#effect").selectOption("conceal");
    assert.equal(await page.locator("#signatureBands").isVisible(), true);
    await page.locator('[data-band-task="drive"]').click();
    await page.locator('[data-band-task="warhead"]').click(); await page.locator('[data-band-task="warhead"]').click();
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    const deceiver = await page.evaluate(() => window.__systemUI.state.groups[0].systems.deceiver);
    assert.deepEqual([deceiver.concealBands, deceiver.projectBands], [["deceiver", "drive"], ["warhead"]]);
    assert.match(await page.locator("#bandSplit").textContent(), /33% each/);
    const shield = page.locator('[data-band-task="shield"]');
    assert.equal(await shield.getAttribute("aria-disabled"), "true");
    assert.match(await shield.getAttribute("aria-description"), /At most 3 bands/);

    await page.locator("#observerAnalysis > summary").click();
    await page.locator("#observerReadout").waitFor({ state: "visible" });
    const before = await page.evaluate(() => ({ groups: JSON.stringify(window.__systemUI.state.groups), version: window.__systemUI.state.previewVersion }));
    const sent = commands.length, wide = await page.locator("#observerReadout").innerText();
    await page.locator("#observerArc").fill("60"); await page.locator("#observerArc").dispatchEvent("input");
    await page.waitForTimeout(400);
    assert.notEqual(await page.locator("#observerReadout").innerText(), wide);
    assert.deepEqual(await page.evaluate(() => ({ groups: JSON.stringify(window.__systemUI.state.groups), version: window.__systemUI.state.previewVersion })), before);
    assert.equal(commands.length, sent);
    assert.ok(commands.every(c => !/observer|analysis/i.test(c)));
    assert.match(await page.locator("#observerReadout").innerText(), /reflection/);
    await page.locator("#effect").selectOption("jam");
    await page.waitForTimeout(300);
    assert.equal(await page.locator("#signatureBands").isVisible(), false);
    const jamReadout = await page.locator("#observerReadout").innerText();
    assert.match(jamReadout, /×1 km[\s\S]*no jam[\s\S]*jammer/);
    assert.ok(!jamReadout.includes("—"), "every jam range is a number");
    assert.equal(await page.locator("#observerAnalysis input[type=checkbox]").count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(logs, { recursive: true, force: true });
  }
});
