"use strict";
const { findMapObject, activeLayer, clearMapSelection, openMapContext, openShipTask, shipOrder } = require("./helpers/browser.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { createAdjutantService } = require("../adjutant-service.cjs");
const { clips } = require("../audio/adjutant/manifest.json");
const Tutorial = require("../tutorial-scenario.js");
const { launch } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

async function checkDock(page) {
  const layout = await page.evaluate(() => {
    const card = document.getElementById("tutorialCard").getBoundingClientRect();
    const dock = document.getElementById("adjutantDock").getBoundingClientRect();
    const occupied = document.querySelectorAll(["#fleetBuilder :is(.assembly-field,.module-palette,.cluster-modules)",
      "#scale", "#commitStrip", "#layerStack", ".time-scrubber", "#adjutantPanel"].join(","));
    const overlap = [...occupied].filter(el => el.checkVisibility({ checkVisibilityCSS: true })).filter(el => {
      const r = el.getBoundingClientRect();
      return Math.min(r.right, card.right) > Math.max(r.left, card.left) &&
        Math.min(r.bottom, card.bottom) > Math.max(r.top, card.top);
    }).map(el => el.id || el.className);
    return { left: card.left, width: card.width, gap: dock.top - card.bottom, overlap,
      header: document.querySelector(".tutorial-header").getBoundingClientRect().height };
  });
  assert.equal(layout.left, 12);
  assert.ok(layout.width <= 364 && layout.gap >= 6 && layout.header === 32, JSON.stringify(layout));
  assert.deepEqual(layout.overlap, []);
}

const capture = '#fleetBuilder [data-palette="capture"]', extractor = '#fleetBuilder [data-vessel="a-drill-1"]';
const help = ".corner-controls > [data-glossary]";
const captureLabel = "Drag Capture onto Extractor";
const plotBurnPing = name => ["#shipFlight", `Plot a burn (N) · Ctrl/Cmd+drag ${name}`];
const highlightShots = path.resolve(".test-work", "tutorial-highlight-verify");
const tags = page => page.locator(".adjutant-control-ping > span");
const tag = (page, label) => tags(page).and(page.getByText(label, { exact: true }));
const pick = (page, preset = Tutorial.PRESET_ID) => page.locator(`#tutorialDialog[open] [data-preset="${preset}"]`).click();

function assertNoOverlap(a, b, label, gap = 0) {
  assert.ok(a && b && (a.x + a.width + gap <= b.x || b.x + b.width + gap <= a.x ||
    a.y + a.height + gap <= b.y || b.y + b.height + gap <= a.y), `${label}: ${JSON.stringify([a, b])}`);
}

async function checkPings(page, controls, mapTargets = []) {
  await page.waitForFunction(({ controls, mapTargets }) => {
    const marks = [...document.querySelectorAll(".adjutant-control-ping")];
    const pings = window.__systemUI.adjutantPings;
    return marks.length === controls.length && pings.length === mapTargets.length && controls.every(([selector, label]) =>
      marks.some(mark => mark.classList.contains("is-tutorial") && mark.pingTarget.matches(selector) &&
        mark.pingTarget.classList.contains("adjutant-ping-target-tutorial") &&
        mark.firstElementChild.textContent === label && mark.firstElementChild.checkVisibility({ checkVisibilityCSS: true }))) &&
      mapTargets.every(([targetId, label]) => pings.some(p => p.persist && p.targetId === targetId && (!label || p.label === label) &&
        (p.tagRect || p.hideNameTag && p.labelTag.hidden)));
  }, { controls, mapTargets }, { timeout: 5000 }).catch(async error => {
    const actual = await page.evaluate(() => ({
      controls: [...document.querySelectorAll(".adjutant-control-ping")].map(mark => mark.textContent),
      map: window.__systemUI.adjutantPings.map(p => [p.targetId, p.label, !!p.tagRect, !!p.hideNameTag]),
      selected: [...window.__systemUI.state.selected], layer: window.__systemUI.state.layer,
      priority: document.body.hasAttribute("data-tutorial-priority"),
    }));
    throw new Error(`Expected ${JSON.stringify({ controls, mapTargets })}; got ${JSON.stringify(actual)}`, { cause: error });
  });
  const { boxes, hud } = await page.evaluate(() => {
    const rect = ({ left, top, right, bottom }) => ({ left, top, right, bottom });
    return {
      boxes: [...document.querySelectorAll(".adjutant-control-ping > span")].map(el => rect(el.getBoundingClientRect()))
        .concat(window.__systemUI.adjutantPings.map(p => p.tagRect).filter(Boolean)),
      hud: window.TacticalUI.hudObstacles().map(rect),
    };
  });
  for (const [i, a] of boxes.entries()) {
    assert.ok(a && a.left >= 0 && a.top >= 0 && a.right <= 1920 && a.bottom <= 1080);
    for (const b of [...boxes.slice(i + 1), ...hud])
      assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
        `Overlapping ping tag and tag or HUD: ${JSON.stringify([a, b])}`);
  }
}

async function checkFitPings(page, label = captureLabel) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
  await checkPings(page, [[capture, label]]);
  const button = await page.locator(help).boundingBox();
  assert.ok(button.x >= 1800 && button.y < 40, "Help is in the top-right corner");
}

async function checkPlanningPings(page, shots) {
  const title = text => page.locator(".tutorial-title").filter({ hasText: text }).waitFor();
  const click = selector => page.locator(selector).click();
  const select = id => findMapObject(page, id);
  const clear = async () => {
    if (!await page.locator("#shipCommandStrip").isVisible()) return;
    if (await page.locator("#closeSocket").isVisible()) await click("#closeSocket");
    await clearMapSelection(page);
    await page.waitForFunction(() => window.__systemUI.state.selected.size === 0, undefined, { timeout: 5000 });
  };
  const show = () => page.getByRole("button", { name: "Show me" }).click();
  const endTurn = [["#roll", "End Turn"]];
  const [extractorId, escortId, sensorId] = ["a-drill-1", "a-drill-2", "a-drill-3"];
  const { gateId, bodyId, bodyName } = await page.evaluate(id => {
    const { state: { view } } = window.__systemUI;
    const ship = view.own.find(s => s.id === id);
    const body = view.bodies.find(b => b.id === view.publicRelicSites[0].bodyId);
    const gateId = window.CbeamsPlayCommands.gatewayRoutes(view.gateways, ship, ship.layer, body)[0].steps[0].nodeId;
    return { gateId, bodyId: body.id, bodyName: body.name };
  }, extractorId);

  const shipPing = [extractorId, "Select a ship to plot transit"];
  await clear();
  await checkPings(page, [], [[gateId], shipPing]);
  assert.equal(await page.locator("#layerStack .adjutant-ping-target, #layerStack.adjutant-ping-target").count(), 0);
  const gatePoint = await page.evaluate(id => {
    const ui = window.__systemUI;
    ui.draw();
    return ui.transform().point(ui.adjutantPings.find(p => p.targetId === id));
  }, gateId);
  await checkPings(page, [], [[gateId], shipPing]);
  await page.screenshot({ path: path.join(highlightShots, "tutorial-planning.png") });
  await page.mouse.click(900, 80);
  await page.keyboard.press("z");
  await checkPings(page, [], [[gateId], shipPing]);
  await page.mouse.click(gatePoint.x, gatePoint.y);
  await checkPings(page, [], [shipPing]);
  assert.equal(await page.evaluate(() => window.__systemUI.state.picked), gateId);
  await show();
  await checkPings(page, [], [[gateId], shipPing]);
  const point = await page.evaluate(id => {
    const { state, transform } = window.__systemUI;
    return transform().point(state.view.own.find(s => s.id === id));
  }, extractorId);
  await page.mouse.click(point.x, point.y);
  await checkPings(page, [["#shipOrders", "Plot transit"]], [[gateId]]);
  await select(extractorId);
  await checkPings(page, [["#shipOrders", "Plot transit"]], [[gateId]]);
  await findMapObject(page, gateId);
  await openMapContext(page, gateId, "gateway");
  await page.getByRole("menuitem", { name: /^Transit/ }).first().click();
  await page.waitForFunction(() => {
    const { state } = window.__systemUI;
    return !!state.previewResult && !state.previewing;
  });
  // The crossing can be beyond the normal window. Supply its delivered preview without advancing the match.
  await page.evaluate(({ id, gateId }) => {
    const { state, render } = window.__systemUI;
    const path = state.previewResult.paths.find(path => path.id === id);
    const gate = state.view.gateways.find(g => g.layer === 2 && g.id === gateId);
    const exit = state.view.gateways.find(g => g.layer === gate.toLayer && g.id === gateId);
    state.previewResult = { ...state.previewResult, paths: [{ ...path, points: [gate, exit] }] };
    render();
  }, { id: extractorId, gateId });
  await checkPings(page, endTurn);
  assert.equal(await page.locator("#roll").textContent(), "End Turn");
  await show();
  await checkPings(page, endTurn, [[gateId]]);

  // Later milestones read the same private accepted-view shape; use bounded evidence fixtures rather than play a full match.
  await clear();
  await page.evaluate(id => {
    const { state, render } = window.__systemUI;
    state.view = { ...state.view, events: [{ type: "gateway-transit", shipId: id, fromLayer: 2, toLayer: 1 }] };
    render();
  }, extractorId);
  await title("3/6 · Brief Captains & End Turn");
  await checkPings(page, [], [[extractorId, "Select a ship to brief its captain"]]);
  await select(extractorId);
  await checkPings(page, [["#shipCaptain", "Captain briefing"]]);
  await click("#shipCaptain");
  await checkPings(page, [["#captainDirective", "Captain briefing"]]);
  await click("#closeSocket");
  await checkPings(page, [["#shipCaptain", "Captain briefing"]]);
  await select(extractorId);
  await click("#shipCaptain");
  await page.locator("#captainDirective").fill("Screen the approach and withdraw on material damage.");
  const remainingCaptains = await page.evaluate(id => window.__systemUI.state.view.own
    .filter(ship => ship.alive && ship.id !== id).map(ship => ship.id), extractorId);
  for (const id of remainingCaptains) {
    await select(id);
    await openShipTask(page, "captain");
    await page.locator("#captainDirective").fill("Report delivered contacts and retain standing orders.");
  }
  await page.waitForFunction(() => !window.__systemUI.state.previewing);
  await checkPings(page, endTurn);

  await clear();
  await page.evaluate(() => {
    const { state, render } = window.__systemUI;
    const own = state.view.own.map(s => {
      const { captain, briefing } = state.groups.find(g => g.shipIds.includes(s.id));
      const program = { ...(captain ?? s.captain?.program), briefing };
      return { ...s, captain: { ...s.captain, fleetDirective: { program } } };
    });
    state.groups = [];
    state.previewResult = null;
    state.view = { ...state.view, own, turnReport: { startTime: 0, endTime: 0, counts: {}, notices: [], ships: {} } };
    render();
  });
  await title("4/6 · Fix a Contact");
  const firstSensor = await page.evaluate(() => {
    const sensors = window.__systemUI.state.view.own.filter(s => s.alive && s.editable && s.modules.sensor);
    return (sensors.find(s => s.systems?.sensor?.active) || sensors[0]).id;
  });
  await checkPings(page, [], [[firstSensor, "Select ship to aim sensor"]]);
  await select(sensorId);
  const directSensor = '#moduleArcHandles [data-system="sensor"][data-arc-control="heading"], #shipSensor';
  await checkPings(page, [[directSensor, "Sensor aim"]]);
  await openShipTask(page, "sensor");
  await checkPings(page, [[directSensor, "Sensor aim"]]);
  await page.waitForFunction(() => window.tutorialClips.includes("tutorial-fix-contact.mp3"));
  await click("#closeSocket");
  await checkPings(page, [[directSensor, "Sensor aim"]]);
  await page.locator("#adjutantLog").getByText(/A bearing line gives direction/).waitFor();
  assert.equal(await page.locator("#adjutantLog").getByText(/A bearing line gives direction/).count(), 1);
  assert.equal(await page.evaluate(() => window.tutorialClips.filter(clip => clip === "tutorial-fix-contact.mp3").length), 1);

  await page.evaluate(({ sensorId, escortId }) => {
    const { state, render } = window.__systemUI, { view } = state;
    const own = view.own.map(s => s.id === sensorId ? { ...s, layer: 1, contactPictureOwnerId: sensorId, x: s.x * 4, y: s.y * 4 } : s);
    const escort = own.find(s => s.id === escortId), escortPicture = escort.contactPictureOwnerId ?? escortId;
    const bearing = (id, ownerId, layer, at, stale = false) => ({
      id, ownerId, layer, kind: "bearing", bearing: 0, deliveredAt: at, epoch: at, stale,
    });
    state.view = { ...view, own, time: 10, contacts: [
      bearing("old", escortPicture, 2, 5), bearing("current", sensorId, 1, 8),
      bearing("stale", escortPicture, 2, 9, true), bearing("future", escortPicture, 2, 11),
    ] };
    render();
  }, { sensorId, escortId });
  await select(escortId);
  const l1 = '#layerStack [data-layer="1"]';
  await show();
  await checkPings(page, [[l1, "L1 · Bearing on Probe 1"]]);
  assert.equal(await page.evaluate(() => window.__systemUI.state.layer), 2, "Show me does not skip the layer cue");
  await click(l1);
  await checkPings(page, [], [[sensorId, "Select ship to aim sensor"]]);
  await show();
  await checkPings(page, [[directSensor, "Sensor aim"]]);
  assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]), [sensorId]);
  await click('#layerStack [data-layer="2"]');

  await clear();
  await page.evaluate(() => {
    const { state, render } = window.__systemUI;
    const ship = state.view.own[0];
    state.view = { ...state.view, contacts: [...state.view.contacts, { id: "drill-contact", kind: "track", channel: "targeter",
      x: ship.x + 100, y: ship.y, vx: 0, vy: 0, layer: ship.layer, epoch: 0, deliveredAt: 0, positionSigma: 1 }] };
    render();
  });
  await title("5/6 · Delegate & Engage");
  const scrubber = [".time-scrubber", "Time scrubber"];
  await checkPings(page, [scrubber], [[escortId, "Select escort for weapons"]]);
  await select(escortId);
  await checkPings(page, [["#shipLaserTarget", "Weapons"], scrubber]);
  await page.screenshot({ path: path.join(shots, "tutorial-weapons-pings.png"), animations: "disabled" });
  await click("#shipLaserTarget");
  await tag(page, "Weapons").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.__systemUI.render());
  assert.equal(await tag(page, "Weapons").count(), 0, "acting on a cue does not respawn the same ping");

  await clear();
  await page.evaluate(({ id, bodyId }) => {
    const { state, render } = window.__systemUI;
    const body = state.view.bodies.find(b => b.id === bodyId);
    const own = state.view.own.map(s => s.id === id ? { ...s, layer: 0, x: body.x + body.radius + 100, y: body.y } : s);
    state.view = { ...state.view, own, events: [...state.view.events, { type: "combat-fire", shipId: id }] };
    state.groups = [];
    state.layer = 0;
    render();
  }, { id: extractorId, bodyId });
  await title("6/6 · Survey & Extract");
  const objectives = ["#objectiveScore", "Objectives"];
  await checkPings(page, [objectives], [[bodyId, bodyName], [extractorId, "Select Extractor"]]);
  const normalLayer = '#layerStack [data-layer="0"]';
  await click('#layerStack [data-layer="1"]');
  await page.locator(`${normalLayer}.adjutant-ping-target-tutorial`).waitFor();
  await click(normalLayer);
  await checkPings(page, [objectives], [[bodyId, bodyName], [extractorId, "Select Extractor"]]);
  await select(extractorId);
  await checkPings(page, [objectives, ["#shipOrders", "Capture relic"]], [[bodyId, bodyName]]);
  await page.screenshot({ path: path.join(shots, "tutorial-capture-pings.png"), animations: "disabled" });
  await page.evaluate(id => {
    const { state, render } = window.__systemUI;
    state.view = { ...state.view, own: state.view.own.map(s => s.id === id ? { ...s, carryingRelic: true } : s) };
    render();
  }, extractorId);
  await checkPings(page, [objectives], [[extractorId, "Clear outer boundary"]]);
}

async function checkHelp(page, shots) {
  const dialog = page.getByRole("dialog", { name: "Command reference" });
  const tab = name => dialog.getByRole("tab", { name, exact: true });
  const shot = name => page.screenshot({ path: path.join(shots, `help-${name}.png`), animations: "disabled" });
  await page.locator(help).click();
  await dialog.getByRole("tabpanel", { name: "Quick Start" }).waitFor();
  for (const [label, href] of [["Full spec", "spec.html"], ["Strategy guide", "strategy-guide.html"]])
    assert.equal(await dialog.getByRole("navigation", { name: "Reference links" }).getByRole("link", { name: label }).getAttribute("href"), href);
  assert.equal(await tab("Quick Start").getAttribute("aria-selected"), "true");
  await shot("quickstart");
  await tab("Quick Start").focus();
  await page.keyboard.press("ArrowRight");
  await dialog.getByRole("tabpanel", { name: "Shortcuts" }).waitFor();
  await shot("shortcuts");
  await tab("Modules & Icons").click();
  await dialog.getByRole("tabpanel", { name: "Modules & Icons" }).waitFor();
  assert.equal(await dialog.locator('[data-rule="excavationDwell"]').textContent(), "3600");
  await shot("modules");
  await page.keyboard.press("End");
  const manual = dialog.getByRole("tabpanel", { name: "Field Manual" });
  await manual.waitFor();
  const tabs = dialog.getByRole("tablist"), before = await tabs.boundingBox();
  await manual.evaluate(el => el.querySelectorAll("details").forEach(detail => { detail.open = true; }));
  const scrolled = await dialog.locator(".help-body").evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
  assert.ok(scrolled > 0, "manual scrolls inside the dialog");
  assert.deepEqual(await tabs.boundingBox(), before, "the tab bar stays anchored while help scrolls");
  await page.keyboard.press("Home");
  await dialog.getByRole("tabpanel", { name: "Quick Start" }).waitFor();
  await page.keyboard.press("ArrowLeft");
  await manual.waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await dialog.isVisible(), false);
  await page.locator("#setupOptions > summary").click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const setting = page.locator('#displayDialog input[data-key="fit"]');
  await setting.fill("r");
  await setting.press("Tab");
  await page.keyboard.press("Escape");
  await page.locator(help).click();
  await tab("Shortcuts").click();
  assert.equal(await dialog.locator('[data-help-key="fit"]').textContent(), "R", "Help reflects the saved shortcut");
  await page.mouse.click(100, 440);
  assert.equal(await dialog.isVisible(), false, "clicking the backdrop closes Help");
}

test("the sensor switch and map handle distinguish listening from transmitting without moving the switch", { skip: !chromium, timeout: 30000 }, async t => {
  const logDir = path.resolve(".test-work", `sensor-clarity-${randomUUID()}`);
  const shots = path.resolve(".test-work", "sensor-clarity");
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  await page.goto(`http://127.0.0.1:${server.address().port}/system.html?preset=drill-sensors-v1`);
  await page.waitForFunction(() => window.__systemUI?.state.view?.preset === "drill-sensors-v1" &&
    !document.body.classList.contains("busy"));
  await page.getByRole("button", { name: "Tutorial options" }).click();
  await page.getByRole("button", { name: "Quiet coaching" }).click();
  await findMapObject(page, "Scout Alpha");
  const sensor = page.getByRole("button", { name: "Active sensor ranging" });
  const arc = page.locator('#moduleArcHandles [data-system="sensor"][data-arc-control="heading"]');
  const tip = page.getByRole("tooltip");
  const passiveTip = "Sensors: Passive (listening) — click to switch to Active ranging. Right-click for sensor precision.";
  const activeTip = "Sensors: Active (transmitting) — click to switch to Passive. Right-click for sensor precision.";
  const captureState = async (active, explanation) => {
    await page.mouse.move(640, 345);
    await sensor.hover();
    await tip.filter({ hasText: explanation }).waitFor();
    assert.equal(await sensor.getAttribute("aria-pressed"), String(active));
    assert.equal(await sensor.getAttribute("data-tip"), explanation);
    assert.match(await arc.getAttribute("data-tip"), active ? /^Sensor · Active \(transmitting\) · / : /^Sensor · Passive \(listening\) · /);
    assert.equal(await arc.evaluate(button => getComputedStyle(button).borderTopStyle), active ? "solid" : "dashed");
    const ink = await sensor.evaluate(button => ({
      glyph: button.querySelector("path").getAttribute("d"),
      led: getComputedStyle(button.querySelector(".slot-led")).backgroundColor,
      ring: getComputedStyle(button).borderTopColor,
    }));
    await page.screenshot({ path: path.join(shots, active ? "active.png" : "passive.png"), animations: "disabled" });
    return ink;
  };
  assert.match(await page.locator("#shipFlight").getAttribute("data-tip"), /Ctrl\/Cmd-drag on map to plot a burn, or press N to add one/);
  await page.evaluate(() => document.fonts.ready);
  const passive = await captureState(false, passiveTip);
  const bounds = await sensor.boundingBox();
  assert.deepEqual([bounds.width, bounds.height], [30, 30]);
  await sensor.click();
  const active = await captureState(true, activeTip);
  assert.deepEqual(await sensor.boundingBox(), bounds);
  assert.notEqual(active.glyph, passive.glyph);
  assert.equal(passive.led, "rgba(0, 0, 0, 0)");
  assert.notEqual(active.led, passive.led);
  assert.notEqual(active.ring, passive.ring);
  await sensor.press("Enter");
  await tip.filter({ hasText: passiveTip }).waitFor();
  assert.equal(await sensor.getAttribute("aria-pressed"), "false");
  assert.deepEqual(await sensor.boundingBox(), bounds);
});

test("Arc hardware fits both popover modes and command states stay clear of the grip", { skip: !chromium, timeout: 60000 }, async t => {
  const logDir = path.resolve(".test-work", `arc-hardware-${randomUUID()}`);
  const shots = process.env.TUTORIAL_FIX_SHOTS;
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
  const enter = async preset => {
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html?preset=${preset}`);
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !document.body.classList.contains("busy"));
    await page.evaluate(() => document.fonts.ready);
    await findMapObject(page, "a-training-1");
  };
  if (shots) await fs.mkdir(shots, { recursive: true });
  const art = async (name, locator) => {
    if (!shots) return;
    await (locator ?? page).screenshot({ path: path.join(shots, `${name}.png`), scale: locator ? "device" : "css", animations: "disabled" });
  };
  const checkStrip = async (state, label) => {
    await page.mouse.move(1100, 100);
    await page.locator("#map").focus();
    const indicator = page.getByRole("img", { name: label, exact: true });
    assert.equal(await indicator.getAttribute("title"), label);
    const layout = await indicator.evaluate(el => {
      const grip = document.querySelector("#shipCommandGrip"), strip = document.querySelector("#shipCommandStrip");
      const indicator = el.getBoundingClientRect(), handle = grip.getBoundingClientRect();
      const grid = getComputedStyle(el.parentElement), style = getComputedStyle(grip);
      return { column: parseFloat(grid.gridTemplateColumns), stateWidth: indicator.width,
        centerY: indicator.y + indicator.height / 2, centerX: indicator.x + indicator.width / 2,
        cellCenterX: el.parentElement.getBoundingClientRect().x + parseFloat(grid.paddingLeft) + parseFloat(grid.gridTemplateColumns) / 2,
        handleCenterY: handle.y + handle.height / 2, gap: handle.x - indicator.right,
        border: style.borderLeftColor, background: style.backgroundColor, width: handle.width, height: handle.height,
        glyphWidth: el.querySelector("svg")?.getBoundingClientRect().width, stripWidth: strip.getBoundingClientRect().width,
        glyph: ["draft", "lock"].find(key => window.TacticalUI.glyphs[key][2] === el.querySelector("svg path")?.getAttribute("d")) };
    });
    assert.deepEqual([layout.border, layout.background, layout.width, layout.height], ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)", 24, 24]);
    assert.ok(layout.gap > 0 && layout.stateWidth <= layout.column, JSON.stringify(layout));
    assert.equal(layout.centerX, layout.cellCenterX);
    assert.equal(layout.centerY, layout.handleCenterY);
    assert.equal(layout.glyphWidth, state === "standing" ? undefined : 14);
    assert.equal(layout.glyph, { drafted: "draft", sealed: "lock" }[state]);
    assert.equal(layout.stripWidth, 550);
    await art(`strip-${state}`, page.locator("#shipCommandStrip"));
  };
  const checkHardware = async (type, count, precision) => {
    const combo = page.locator(`#${type}Hardware-combobox`);
    await combo.waitFor();
    assert.equal(await combo.textContent(), `Whole ship (${count})`);
    const heading = page.locator(`#${type}Heading`);
    assert.equal(await heading.isVisible(), precision);
    if (precision) assert.ok(await heading.evaluate(el => {
      const label = document.createRange();
      label.selectNodeContents(el.parentElement.firstChild);
      return label.getClientRects().length === 1 && label.getBoundingClientRect().right < el.getBoundingClientRect().left;
    }), `${type} heading label should fit on one line beside its input`);
    const fit = await combo.evaluate(el => {
      const row = el.closest(".arc-hardware"), label = document.createRange();
      label.selectNodeContents(el);
      return { width: el.clientWidth, labelWidth: label.getBoundingClientRect().width,
        lines: label.getClientRects().length, row: row.clientWidth, available: row.closest(".system-pane").clientWidth,
        group: row.lastElementChild.getBoundingClientRect().right, edge: row.getBoundingClientRect().right };
    });
    assert.equal(fit.row, fit.available);
    assert.ok(fit.width > fit.labelWidth + 32 && fit.lines === 1 && fit.group <= fit.edge, JSON.stringify(fit));
  };
  const precision = type => page.locator(
    `#moduleArcHandles [data-system="${type}"]:is([data-arc-control="heading"],[data-arc-control="stub"])`).first().press("Enter");
  const closeSocket = () => page.locator("#closeSocket").click();

  await enter(Tutorial.NAV_REGROUP_ID);
  await checkStrip("standing", "Standing orders");
  const ship = await page.evaluate(() => {
    const marker = window.__systemUI.state.markers.find(m => m.kind === "ship" && m.id === "a-training-1");
    const { left, top } = document.querySelector("#map").getBoundingClientRect();
    return { x: left + marker.x, y: top + marker.y };
  });
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.down(modifier);
  await page.mouse.move(ship.x, ship.y);
  await page.mouse.down();
  await page.mouse.move(ship.x + 13, ship.y, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up(modifier);
  await page.waitForFunction(() => window.__systemUI.state.groups.some(g => g.flight?.legs?.some(leg => leg.mode === "burn")));
  await checkStrip("drafted", "Uncommitted draft");
  await openShipTask(page, "sensor");
  await checkHardware("sensor", 2, false);
  await page.mouse.move(1100, 100);
  await art("sensor-popover-fixed");
  await art("sensor-popover-close-up", page.locator("#planning"));
  await closeSocket();
  await precision("sensor");
  await checkHardware("sensor", 2, true);
  await art("sensor-popover-precision", page.locator("#planning"));
  await closeSocket();
  await page.evaluate(() => {
    const ui = window.__systemUI;
    ui.state.busy = true;
    ui.state.view.submitted = true;
    ui.render();
  });
  await checkStrip("sealed", "Sealed orders");

  await enter("drill-shields-weapons-v1");
  await openShipTask(page, "shield");
  await checkHardware("shield", 3, false);
  await page.mouse.move(1100, 100);
  await art("shield-popover-fixed");
  await art("shield-popover-close-up", page.locator("#planning"));
  await closeSocket();
  await precision("shield");
  await checkHardware("shield", 3, true);
  await art("shield-popover-precision", page.locator("#planning"));

  await enter("drill-blockade-v1");
  await openShipTask(page, "ew");
  await checkHardware("deceiver", 2, false);
  await closeSocket();
  await precision("deceiver");
  await page.locator("#deceiverHardware-combobox").click();
  await page.getByRole("option", { name: "Whole ship (2)", exact: true }).click();
  await checkHardware("deceiver", 2, true);
});

test("Navigation Show me follows the survivor and offers an inline restart after hull loss", { skip: !chromium, timeout: 30000 }, async t => {
  const logDir = path.resolve(".test-work", `nav-recovery-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  await page.goto(`http://127.0.0.1:${server.address().port}/system.html?preset=${Tutorial.NAV_REGROUP_ID}`);
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !document.body.classList.contains("busy"));
  const matchId = await page.evaluate(() => {
    const ui = window.__systemUI, { view } = ui.state;
    view.own.find(s => s.name === "Pathfinder").alive = false;
    ui.render();
    return view.matchId;
  });
  const card = page.locator("#tutorialCard"), show = card.getByRole("button", { name: "Show me" });
  await show.click();
  assert.equal(await page.textContent("#shipCommandName"), "Tender");
  assert.equal(await card.locator(".tutorial-recover").isVisible(), false);
  await page.evaluate(() => {
    const ui = window.__systemUI;
    ui.state.view.own.find(s => s.name === "Tender").alive = false;
    ui.render();
  });
  const restart = card.locator(".tutorial-recover");
  await restart.waitFor();
  assert.match(await restart.getAttribute("title"), /No hulls survived/);
  assert.match(await card.locator(".tutorial-note").textContent(), /No hulls survived/);
  assert.equal(await show.isEnabled(), false);
  await restart.click();
  await page.waitForFunction(id => {
    const view = window.__systemUI.state.view;
    return view.matchId !== id && view.own.length === 2 && view.own.every(s => s.alive);
  }, matchId);
  assert.equal(await restart.isVisible(), false);
});

test("map selection shows ship hardware and opens the Regroup inventory", { skip: !chromium, timeout: 30000 }, async t => {
  const logDir = path.resolve(".test-work", `selection-hardware-${randomUUID()}`);
  const shots = process.env.SHIP_HARDWARE_ARTIFACTS;
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  await page.goto(`http://127.0.0.1:${server.address().port}/system.html?preset=${Tutorial.AI_CAPTAINS_ID}`);
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !document.body.classList.contains("busy"));
  await page.evaluate(() => document.fonts.ready);
  const hardware = page.locator("#shipCommandHardware"), planner = page.locator("#planning");
  const select = async (name, additive = false) => {
    const ship = await page.evaluate(name => {
      const { state, transform } = window.__systemUI;
      const hull = state.view.own.find(row => row.name === name);
      return { id: hull.id, ...transform().point(hull) };
    }, name);
    if (additive) await page.keyboard.down("Shift");
    try { await page.mouse.click(ship.x, ship.y); } finally { if (additive) await page.keyboard.up("Shift"); }
    await page.waitForFunction(id => window.__systemUI.state.selected.has(id), ship.id);
  };
  const readPills = locator => locator.locator(".hw-pill").evaluateAll(pills =>
    pills.map(pill => [pill.getAttribute("aria-label"), pill.lastElementChild.textContent]));
  const geometry = () => page.evaluate(() => {
    const box = el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    };
    const strip = document.getElementById("shipCommandStrip"), hardware = document.getElementById("shipCommandHardware");
    const bounds = box(strip), status = document.getElementById("laserPickStatus");
    const obstacle = window.TacticalUI.hudObstacles().find(row => row.element.id === "shipCommandCallout");
    return { strip: bounds, hardware: box(hardware), status: status.hidden ? null : box(status),
      obstacle: { x: obstacle.left, y: obstacle.top, width: obstacle.width, height: obstacle.height },
      buttons: [...strip.querySelectorAll(":scope > button")].map(el => {
        const { x, y, width, height } = box(el);
        return [x - bounds.x, y - bounds.y, width, height];
      }) };
  });
  const shot = async (name, layout) => {
    if (!shots) return;
    await page.screenshot({ path: path.join(shots, name), animations: "disabled" });
    t.diagnostic(`${name}: ${JSON.stringify(layout)}`);
  };

  assert.equal(await hardware.isVisible(), false);
  await select("Vanguard");
  await hardware.waitFor();
  assert.equal(await planner.isVisible(), false);
  assert.deepEqual(await readPills(hardware), [
    ["Drive: 6/6 operational", "6"], ["Sensor: 2/2 operational", "2"],
    ["Laser: 2/2 operational", "2"], ["Shield: 3/3 operational", "3"],
  ]);
  for (const pill of await hardware.getByRole("button").all())
    assert.ok((await pill.boundingBox()).height >= 28, `${await pill.getAttribute("aria-label")} hit target`);
  const lasers = hardware.getByRole("button", { name: "Laser: 2/2 operational", exact: true });
  await lasers.hover();
  const tip = page.getByRole("tooltip").filter({ hasText: "a-training-1:laser-2: 50.0/50 HP" });
  await tip.waitFor();
  const stable = await lasers.elementHandle();
  assert.ok(await stable.evaluate(pill => {
    window.__systemUI.render();
    return pill.isConnected;
  }), "redrawing the same hardware does not replace the badge");
  await page.mouse.move(1600, 900);
  const single = await geometry();
  assert.equal(single.strip.width, 550);
  assert.deepEqual(single.buttons, Array.from({ length: 13 }, (_, i) => [155 + 30 * i, 4, 30, 30]));
  await shot("single-ship-selected.png", single);

  await select("Skirmisher", true);
  assert.equal(await planner.isVisible(), false);
  const combined = [
    ["Drive: 13/13 operational", "13"], ["Sensor: 4/4 operational", "4"],
    ["Laser: 3/3 operational", "3"], ["Shield: 5/5 operational", "5"], ["Deceiver: 1/1 operational", "1"],
  ];
  assert.deepEqual(await readPills(hardware), combined);
  const combinedLasers = hardware.getByRole("button", { name: "Laser: 3/3 operational", exact: true });
  const multiTip = await combinedLasers.getAttribute("data-tip");
  assert.match(multiTip, /Vanguard · a-training-1:laser-1: 50\.0\/50 HP/);
  assert.match(multiTip, /Skirmisher · a-training-2:laser-1: 50\.0\/50 HP/);
  const multi = await geometry();
  assert.deepEqual(multi.buttons, single.buttons);
  await shot("multi-ship-selected.png", multi);

  await page.locator("#shipLaserTarget").click();
  await page.locator("#laserPickStatus").waitFor();
  await page.mouse.move(1600, 900);
  const picking = await geometry();
  assert.deepEqual(picking.buttons, single.buttons);
  assert.ok(picking.hardware.y + picking.hardware.height < picking.status.y);
  const { strip, status, obstacle } = picking;
  assert.ok(strip.y >= 0 && strip.y + strip.height < status.y && status.y + status.height <= 1080);
  assert.ok(obstacle.y + obstacle.height > status.y + status.height);
  await shot("laser-pick-no-overlap.png", picking);
  const blockerLayout = await page.evaluate(() => {
    const ui = window.__systemUI;
    const callout = document.getElementById("shipCommandCallout"), blocker = document.getElementById("shipCommandBlocker");
    const status = document.getElementById("laserPickStatus");
    const focus = document.getElementById("shipFlight");
    const shipId = [...ui.state.selected][0];
    const message = "Predicted approach clearance is below the available recovery margin, ".repeat(6) + "so revise the next flight leg.";
    const setFailure = visible => {
      if (visible) ui.state.routeFailures.set(shipId, { code: "APPROACH_BLOCKED", message });
      else ui.state.routeFailures.delete(shipId);
      ui.render();
    };
    focus.focus();
    setFailure(true);
    const tall = callout.getBoundingClientRect(), warn = blocker.getBoundingClientRect(), target = status.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(document.getElementById("shipBlockerText"));
    const wrapping = { width: warn.width, wraps: text.getClientRects().length > 1, hasOverflow: blocker.scrollWidth > blocker.clientWidth,
      centered: Math.abs(target.left + target.width / 2 - (tall.left + tall.width / 2)) < 1 };
    setFailure(false);
    const short = callout.getBoundingClientRect();
    const hud = document.createElement("div");
    hud.dataset.hudObstacle = "";
    hud.style.cssText = `position:fixed;left:${short.left}px;top:${short.bottom + 10}px;width:80px;height:20px`;
    document.body.append(hud);
    setFailure(true);
    const next = callout.getBoundingClientRect(), occupied = hud.getBoundingClientRect();
    const overlaps = next.left < occupied.right && next.right > occupied.left && next.top < occupied.bottom && next.bottom > occupied.top;
    hud.remove();
    setFailure(false);
    return { wrapping, shrankInPlace: short.height < tall.height && short.y === tall.y,
      overlaps, keptFocus: focus === document.activeElement };
  });
  assert.deepEqual(blockerLayout, { wrapping: { width: 550, wraps: true, hasOverflow: false, centered: true },
    shrankInPlace: true, overlaps: false, keptFocus: true });
  await page.keyboard.press("Escape");

  await combinedLasers.press("Enter");
  const inventory = page.locator("#moduleTopology[open] #regroupInventory");
  await inventory.waitFor();
  assert.equal(await planner.getAttribute("data-task"), "regroup");
  assert.equal(await page.locator("#physicalModules").count(), 0, "the retired inventory stays detached");
  assert.deepEqual(await inventory.locator("[data-inventory-ship] > strong").allTextContents(), ["Vanguard", "Skirmisher"]);
  const module = inventory.locator('[data-tip*="a-training-1:laser-1"]');
  assert.match(await module.getAttribute("data-tip"), /Laser · 50\/50 HP/);
  await module.press("Space");
  assert.equal(await inventory.getByRole("button").count(), 0);
  assert.equal(await page.locator("#regroupClusters").isVisible(), false);
  assert.ok(await page.evaluate(() => {
    const { state } = window.__systemUI;
    return state.selected.size === 2 && state.reconfigure.length === 0 && !state.modulePickup;
  }));
  await page.locator("#closeSocket").click();
  assert.ok(await combinedLasers.evaluate(el => el === document.activeElement));

  await page.evaluate(() => {
    const ui = window.__systemUI, ship = ui.state.view.own.find(s => s.name === "Vanguard");
    ship.inventory.find(m => m.type === "laser").hp = 0;
    for (const module of ship.inventory.filter(m => m.type === "shield")) module.hp = 0;
    ui.state.selected = new Set([ship.id]);
    ui.render();
  });
  assert.equal(await hardware.locator(".damaged").textContent(), "1/2");
  assert.equal(await hardware.locator(".lost").textContent(), "0/3");
  await page.evaluate(() => {
    const ui = window.__systemUI, ship = ui.state.view.own.find(s => s.name === "Vanguard");
    ship.alive = ship.editable = false;
    for (const module of ship.inventory) module.hp = 0;
    ui.render();
  });
  assert.equal(await hardware.locator(".hw-status").textContent(), "DESTROYED");
});

test("the curriculum picker frames Layer 0 drills and advances on delivered milestones", { skip: !chromium, timeout: 60000 }, async t => {
  const logDir = path.resolve(".test-work", `drill-ui-${randomUUID()}`);
  const shots = path.resolve(".test-work", "tactical-drills-verify");
  const verificationShots = path.resolve(".test-work", "pass-b-verify");
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  const url = `http://127.0.0.1:${server.address().port}/system.html`;
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const raised = page.locator("#tutorialDialog[open]"), card = page.locator("#tutorialCard");
  const current = preset => page.waitForFunction(preset => {
    const view = window.__systemUI?.state.view;
    return view?.preset === preset && view.phase === "planning" && !document.body.classList.contains("busy");
  }, preset);
  const shot = (name, dir = shots) => page.screenshot({ path: path.join(dir, name), animations: "disabled" });
  const checkFrame = async () => {
    const frame = await page.evaluate(() => {
      const { state, transform } = window.__systemUI, t = transform(), { simulation, own } = state.view;
      return { layer: state.layer, radius: state.camera.radius, width: t.width, height: t.height, preset: simulation.id,
        hulls: own.map(t.point), rally: simulation.rallyLine && t.point({ x: simulation.rallyLine.x, y: simulation.arena.y }),
        search: t.point({ x: simulation.arena.x + 1000, y: simulation.arena.y }) };
    });
    const { width, height, preset, hulls, rally, search } = frame;
    const inFrame = ({ x, y }) => x > 36 && x < width - 36 && y > 84 && y < height - 96;
    assert.ok(frame.layer === 0 && frame.radius < (preset === "drill-flank-cloak-v1" ? 8000 : 4000) &&
      hulls.every(inFrame) && (!rally || inFrame(rally)) &&
      (!/drill-(sensors|flank-cloak)-v1/.test(preset) || search.x < width - 180), JSON.stringify(frame));
  };
  const checkSelectionFooter = () => page.evaluate(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect();
    const { top, bottom, height } = rect("shipCommandStrip");
    return height > 0 && top >= 0 && bottom < rect("timeScrubber").top;
  });
  const select = async name => {
    const ship = await page.evaluate(name => {
      const { state, transform } = window.__systemUI;
      const hull = state.view.own.find(row => row.name === name);
      return { id: hull.id, ...transform().point(hull) };
    }, name);
    await page.mouse.click(ship.x, ship.y);
    await page.waitForFunction(id => window.__systemUI.state.selected.has(id), ship.id);
    return ship.id;
  };
  await fs.mkdir(shots, { recursive: true });
  await fs.mkdir(verificationShots, { recursive: true });
  await page.goto(url);
  await page.locator("#introTutorial").click();
  await raised.waitFor();
  assert.deepEqual(await raised.locator("[data-preset]").evaluateAll(rows => rows.map(row =>
    [row.dataset.preset, row.firstElementChild.textContent, row.lastElementChild.textContent])), [
    ["drill-nav-regroup-v1", "Navigation & Fleet Regrouping", "2–3 turns"],
    [Tutorial.FOLD_SPACE_ID, "Fold Space & Layer Transit", "3 turns"],
    ["drill-sensors-v1", "Sensor Localization", "1–2 turns"],
    ["drill-flank-cloak-v1", "Flanking a Cloak", "1–2 turns"],
    ["drill-blockade-v1", "Running the Blockade", "2–4 turns"],
    ["drill-shields-weapons-v1", "Shields & Fire Control", "1–2 turns"],
    ["drill-captains-v1", "Captain Reflexes & Orders", "2–3 turns"],
    [Tutorial.AI_CAPTAINS_ID, "AI Captains & Adjutant Orders", "2–3 turns"],
    [Tutorial.MISSILE_DEFENSE_ID, "Missile Defence", "2–3 turns"],
    [Tutorial.MISSILE_ATTACK_ID, "Missile Attack", "2–3 turns"],
    [Tutorial.PRESET_ID, "Ember Watch", "Full Relic Run"],
  ]);
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(640, 345);
  await page.locator("#instrument-tip").waitFor({ state: "hidden" });
  await shot("tutorial-dialog.png");
  await raised.locator('[data-preset="drill-blockade-v1"]').focus();
  const tip = page.locator("#instrument-tip").filter({ hasText: /off-axis probes/i });
  await tip.waitFor();
  assert.ok((await tip.boundingBox()).x >= (await raised.boundingBox()).x + (await raised.boundingBox()).width);
  await page.keyboard.press("Escape");
  await raised.waitFor({ state: "hidden" });
  await page.locator("#introTutorial").click();
  await pick(page, "drill-nav-regroup-v1");
  await current("drill-nav-regroup-v1");
  await checkFrame();
  assert.equal(await page.locator("#turnLogToggle").getAttribute("aria-disabled"), "true");
  await select("Pathfinder");
  await card.getByRole("button", { name: "Show me" }).click();
  await checkPings(page, [plotBurnPing("Pathfinder")]);
  assert.equal(await page.locator("#burnStartGrip").isVisible(), false);
  await shot("nav-regroup-drill.png", verificationShots);
  await page.locator("#setupOptions > summary").click();
  await page.locator("#menuTutorial").click();

  const sensors = "drill-sensors-v1";
  await raised.locator(`[data-preset="${sensors}"]`).press("Enter");
  await current(sensors);
  await checkFrame();
  assert.match(await card.locator(".tutorial-title").textContent(), /Sensor Localization · 2\/2/);
  assert.deepEqual(await card.locator(".tutorial-pips li").evaluateAll(rows => rows.map(row => row.dataset.status)), ["complete", "active"]);
  await card.locator(".tutorial-title").click();
  await card.getByText("Range fixed").waitFor();
  assert.match(await card.locator(".tutorial-title").getAttribute("data-tip"), /widen the baseline/);
  await card.getByRole("button", { name: "Show me" }).click();
  const alpha = await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.name === "Scout Alpha").id);
  const sensorArc = '#moduleArcHandles [data-system="sensor"][data-arc-control="heading"]';
  await checkPings(page, [[sensorArc, "Aim sensor along bearing"], ["#shipSensor", "Active ranging"]], [[alpha, "Scout Alpha"]]);
  const aimTag = await tag(page, "Aim sensor along bearing").boundingBox();
  const sensorBadge = await page.locator('#moduleArcHandles [data-system="sensor"][data-arc-control="split"]').boundingBox();
  assertNoOverlap(aimTag, sensorBadge, "The aim cue must clear the ×2 sensor badge", 32);
  assert.equal(await tag(page, "Active ranging").isVisible(), true);
  await page.locator("#adjutantLog").getByText(Tutorial.getSimulation(sensors).milestones[1].caption).waitFor();
  assert.ok(await checkSelectionFooter());
  await shot("drill-sensors.png");

  const heading = await page.evaluate(id => {
    const contact = window.__systemUI.state.view.contacts.find(c => c.provenance?.originId === id);
    return Math.round(contact.bearing * 180 / Math.PI);
  }, alpha);
  await openShipTask(page, "sensor");
  await page.locator("#sensorMode").selectOption("fixed");
  await page.locator(sensorArc).press("Enter");
  await page.locator("#sensorHeading").fill(String(heading));
  await page.locator("#sensorWidth").fill("20");
  await page.locator("#activeSensor").check();
  await page.locator("#continueRemaining").click();
  await page.locator('#roll:not([aria-disabled="true"])').click();
  const completed = page.locator("#tutorialCompleteDialog");
  await completed.waitFor({ timeout: 20000 });
  const commandCallout = page.locator("#shipCommandCallout");
  assert.equal(await commandCallout.getAttribute("hidden"), null, "Scout Alpha is still selected underneath the dialog");
  assert.equal(await commandCallout.isVisible(), false);
  await page.evaluate(() => document.fonts.ready);
  const [next, footer, replay, keep, menu] = await Promise.all([
    "#tutorialCompleteNext", ".tutorial-complete-actions", "#tutorialCompleteReplay",
    "#tutorialCompleteKeep", "#tutorialCompleteMenu"
  ].map(selector => completed.locator(selector).boundingBox()));
  assert.equal(next.x, footer.x, "the forward action starts at the left content edge");
  assert.equal(next.width, footer.width, "the forward action spans the full content width");
  assert.ok(next.y + next.height < footer.y, "the forward action sits above the utility row");
  assert.equal(replay.y, keep.y);
  assert.equal(keep.y, menu.y, "all utility actions stay on one row");
  assert.ok(replay.x + replay.width <= keep.x && keep.x + keep.width < menu.x);
  assert.equal(menu.x + menu.width, footer.x + footer.width, "Main menu anchors the utility row's right edge");
  await completed.getByRole("button", { name: "Keep playing" }).click();
  await commandCallout.waitFor();
  await card.getByText("Active echo", { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => {
    const { state, transform } = window.__systemUI, t = transform();
    const echo = state.view.contacts.find(c => c.kind === "track" && c.channel === "targeter");
    const { x, y } = t.point(echo);
    return x > 180 && x < t.width - 180 && y > 84 && y < t.height - 96;
  }), "the delivered echo stays in the initial tactical frame");
  await page.locator("#adjutantLog").getByText(Tutorial.getSimulation(sensors).complete.caption).waitFor();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-tutorial-completed"))), [sensors]);
  await card.getByRole("button", { name: "All simulations" }).click();
  await raised.locator(`[data-preset="${sensors}"]`).getByText("Completed").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await completed.isVisible(), false, "Keep playing dismisses completion for this match");
  const beta = await page.evaluate(alpha => {
    const ui = window.__systemUI, { view } = ui.state;
    const reference = view.own.find(ship => ship.id === alpha);
    const drifter = view.own.find(ship => ship.id !== alpha);
    ui.accept({ ...view, simulation: { ...view.simulation, predeployed: false },
      own: [reference, { ...drifter, x: reference.x + 100, y: reference.y,
        vx: reference.vx + 1, vy: reference.vy, flight: { mode: "coast" } }] });
    return drifter.id;
  }, alpha);
  const drift = page.locator(`[data-drift-rendezvous="${beta}"]`);
  assert.match(await drift.textContent(), /Drifting · Rendezvous Scout Beta → Scout Alpha/);
  await drift.click();
  assert.deepEqual(await page.evaluate(id => window.__systemUI.state.groups.find(g => g.shipIds.includes(id))?.flight, beta),
    { mode: "rendezvous", shipId: alpha });
  assert.equal(await page.locator("#destinationField").isVisible(), false);
  await card.getByRole("button", { name: "Next simulation" }).click();
  await current("drill-flank-cloak-v1");
  await checkFrame();
  await page.waitForFunction(() => window.__systemUI.state.labelBounds.some(label => label.text === "SEARCH AXIS"));
  await card.getByRole("button", { name: "Show me" }).click();
  const outrider = await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.name === "Outrider").id);
  await checkPings(page, [plotBurnPing("Outrider")], [[outrider, "Outrider"]]);
  assert.equal(await page.locator("#burnStartGrip").isVisible(), false);

  await page.locator("#setupOptions > summary").click();
  await page.locator("#menuTutorial").click();
  await pick(page, "drill-blockade-v1");
  await current("drill-blockade-v1");
  await checkFrame();
  await card.locator(".tutorial-title").click();
  await card.getByText("Cloak aimed").waitFor();
  assert.match(await card.locator(".tutorial-title").textContent(), /Running the Blockade · 1\/2/);
  await page.waitForFunction(() => {
    const { state, transform } = window.__systemUI, { arena, rallyLine } = state.view.simulation;
    const ridge = state.labelBounds.find(label => label.text === "RALLY LINE");
    const expected = transform().point({ x: rallyLine.x, y: arena.y + 300 });
    return ridge && ridge.anchorX === expected.x && ridge.anchorY === expected.y;
  });
  await card.getByRole("button", { name: "Show me" }).click();
  const courier = await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.name === "Courier").id);
  const ew = '#moduleArcHandles [data-system="deceiver"]';
  await checkPings(page, [[`${ew}[data-arc-control="stub"]`, "Drag EW onto a picket"]], [[courier, "Courier"]]);
  await openShipTask(page, "ew");
  assert.match(await card.locator(".tutorial-title").getAttribute("data-tip"), /90° or less/);
  await page.locator("#effect").selectOption("conceal");
  assert.ok(Number(await page.locator("#ewArc").inputValue()) > 90);
  await page.locator("#closeSocket").click();
  await card.getByRole("button", { name: "Show me" }).click();
  await checkPings(page, [[`${ew}[data-arc-control="split"]`, "Split EW · click ×2 or Alt-drag"],
    [`${ew}[data-arc-control="heading"]`, "Aim EW at separate pickets"]], [[courier, "Courier"]]);
  assert.equal(await page.locator("#objectiveScore").isVisible(), false);
  assert.equal(await page.locator("#relicSummary").isVisible(), false);
  assert.ok(await checkSelectionFooter());
  assert.ok(await page.evaluate(() => new Set(window.__systemUI.state.view.contacts
    .filter(c => c.kind === "track" && c.channel === "passive-cross-fix").map(c => c.id)).size >= 2));
  await shot("blockade-dual-probes.png", verificationShots);

  await page.goto(`${url}?preset=drill-shields-weapons-v1`);
  await current("drill-shields-weapons-v1");
  const aegis = await select("Aegis");
  assert.equal(await page.locator("#shipWeapons").getAttribute("aria-pressed"), "true");
  const shieldSync = page.locator("#shipShieldSync");
  await shieldSync.click(); // Explicit Steady must still surface Sync recovery.
  await page.waitForFunction(() => !window.__systemUI.state.previewing);
  await page.evaluate(() => {
    const { state, render } = window.__systemUI;
    const { view } = state;
    state.view = { ...view, turn: 2, time: 68, turnReport: { startTime: 8, endTime: 68, counts: {}, notices: [],
      ships: { [view.own[0].id]: { counts: { "combat-shield": 1 } } } } };
    render();
  });
  await card.getByRole("button", { name: "Show me" }).click();
  const sync = '#moduleArcHandles [data-arc-control="sync"], #shipShieldSync';
  await checkPings(page, [[sync, "Sync shield to laser"]], [[aegis, "Aegis"]]);
  await shieldSync.click();
  assert.equal(await page.evaluate(id => window.__systemUI.state.groups.find(g => g.shipIds.includes(id)).systems.shield.strategy, aegis), "sync-open");
  await tag(page, "Sync shield to laser").waitFor({ state: "hidden" });
  for (const [reason, label] of [["drill-fleet-destroyed", "SIMULATION FAILED · YOUR FLEET WAS DESTROYED"], ["drill-time-limit", "Time limit reached"]]) {
    await page.evaluate(reason => {
      const { state, render } = window.__systemUI;
      state.view = { ...state.view, phase: "complete", winner: "b", outcome: {
        reason, winner: "b", score: { a: 0, b: 0 }, materielDestroyed: { a: 0, b: 10 },
      } };
      render();
    }, reason);
    const result = await page.locator("#phaseReadout").textContent();
    assert.ok(result.includes(label), result);
    assert.doesNotMatch(result, /outcome reason unavailable/i);
  }
  await completed.getByRole("heading", { name: "Simulation failed" }).waitFor();
  const failedMatch = await page.evaluate(() => window.__systemUI.state.view.matchId);
  await completed.getByRole("button", { name: "Retry simulation" }).click();
  await page.waitForFunction(id => window.__systemUI.state.view.matchId !== id &&
    window.__systemUI.state.view.preset === "drill-shields-weapons-v1" &&
    window.__systemUI.state.view.phase === "planning", failedMatch);

  assert.deepEqual(errors, []);
});

test("Fold Space frames Layer 2 and directs both gateway transits and the crash jump", { skip: !chromium, timeout: 60000 }, async t => {
  const logDir = path.resolve(".test-work", `fold-space-ui-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("cbeams-system-display", JSON.stringify({ autoPlayTurns: false })));
  await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
  await page.locator("#introTutorial").click();
  await pick(page, Tutorial.FOLD_SPACE_ID);
  const boundary = (turn, phase = "planning") => page.waitForFunction(({ turn, phase }) => {
    const state = window.__systemUI?.state;
    return state?.view?.turn === turn && state.view.phase === phase && state.view.saved &&
      !state.view.resolving && state.mapEpoch === null && !state.busy;
  }, { turn, phase });
  await boundary(1);
  assert.ok(await page.evaluate(() => {
    const { state, transform } = window.__systemUI, t = transform();
    const gate = state.view.gateways.find(g => g.layer === state.layer && g.id === state.view.simulation.focusGateways[0]);
    return state.layer === 2 && state.view.own.length === 2 && [gate, ...state.view.own].every(p => {
      const { x, y } = t.point(p);
      return x > 36 && x < t.width - 36 && y > 84 && y < t.height - 96;
    });
  }));
  const show = () => page.locator("#tutorialCard").getByRole("button", { name: "Show me" }).click();
  const courier = ["a-training-1", "Courier"], outrider = ["a-training-2", "Outrider"];
  const orders = ["#shipOrders", "Orders… → Transit…"], gateCue = "Right-click → Transit";
  const seal = async () => {
    await checkPings(page, [["#roll", "End Turn"]]);
    await page.locator("#continueRemaining").click();
    await page.locator('#roll:not([aria-disabled="true"])').click();
  };
  await show();
  await checkPings(page, [orders], [courier, ["gate-1-2-0-0", gateCue]]);
  await openMapContext(page, "gate-1-2-0-0", "gateway");
  await page.locator('[role="menu"] [data-context-action="transit"]').click();
  await seal();
  await boundary(2);
  if (await activeLayer(page) !== 2) await page.locator('#layerStack [data-layer="2"]').click();
  await show();
  await checkPings(page, [['#layerStack [data-layer="1"]', "Layer 1"]]);
  await page.locator('#layerStack [data-layer="1"]').click();
  await show();
  await checkPings(page, [orders], [courier, ["gate-0-1-0-0", gateCue]]);
  await openMapContext(page, "gate-0-1-0-0", "gateway");
  await page.locator('[role="menu"] [data-context-action="transit"]').click();
  await seal();
  await boundary(3);
  await show();
  await checkPings(page, [['#layerStack [data-layer="2"]', "Layer 2"]]);
  await page.locator('#layerStack [data-layer="2"]').click();
  await show();
  await checkPings(page, [["#shipOrders", "Orders… → Emergency translation…"]], [outrider]);
  await shipOrder(page, "crash-translate");
  await page.locator("#confirmCrash").click();
  await seal();
  await boundary(4, "complete");
  await page.locator("#tutorialCompleteTitle").getByText("Fold space drill complete").waitFor();
  assert.deepEqual(errors, []);
});

test("captain curriculum seals reflexes, shows a playback badge and stages the AI drill offline", { skip: !chromium, timeout: 90000 }, async t => {
  const logDir = path.resolve(".test-work", `captains-ui-${randomUUID()}`);
  const shots = path.resolve(".test-work", "captains-curriculum");
  const server = createGameServer({ logDir, adjutant: { capability: () => ({ available: false, ttsAvailable: false }) } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const url = `http://127.0.0.1:${server.address().port}/system.html`;
  const card = page.locator("#tutorialCard"), completed = page.locator("#tutorialCompleteDialog[open]");
  const log = page.locator("#adjutantLog"), standing = page.locator("#captainStanding");
  const posture = page.locator("#captainPosture"), briefing = page.locator("#captainDirective");
  const shot = name => page.screenshot({ path: path.join(shots, name), animations: "disabled" });
  const turn = page.locator('#roll:not([aria-disabled="true"])');
  const pause = page.getByRole("button", { name: "Pause turn playback" });
  const scrub = time => page.locator("#mapTime").evaluate((rail, value) => {
    rail.step = "any"; // Sample fractional playback epochs through the ordinary scrub handler.
    rail.value = value;
    rail.dispatchEvent(new Event("input", { bubbles: true }));
  }, time);
  const selectCaptain = async name => { await findMapObject(page, name); await openShipTask(page, "captain"); };
  await fs.mkdir(shots, { recursive: true });
  await page.goto(`${url}?preset=drill-captains-v1`);
  await card.getByRole("button", { name: "Show me" }).click();
  const sentinel = await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.name === "Sentinel").id);
  await checkPings(page, [["#shipCaptain", "Captain Program"]], [[sentinel, "Sentinel"]]);
  await selectCaptain("Sentinel");
  await posture.selectOption("shield-on-fire");
  await briefing.fill("Cover Surveyor. Range east. Keep weapons free.");
  assert.match(await standing.textContent(), /Draft: Shield on fire/);
  assert.equal(await briefing.getAttribute("placeholder"), "Commander intent…");
  await selectCaptain("Surveyor");
  await posture.selectOption("evade-and-shield");
  await selectCaptain("Sentinel");
  await turn.click();
  await pause.waitFor({ timeout: 20000 });
  await pause.click();
  const notice = await page.evaluate(() => window.__systemUI.state.view.turnReport.notices
    .find(n => n.type === "captain-decision" && n.activity?.id === "shield-on-fire" && n.activity?.applied));
  assert.ok(notice);
  const reaction = Tutorial.captainReactionLabel(notice);
  const loggedReaction = log.getByText(reaction, { exact: false });
  if (await page.evaluate(at => window.__systemUI.state.mapEpoch < at, notice.at ?? notice.time))
    assert.equal(await loggedReaction.count(), 0, "A paused playback does not reveal the later captain reaction");
  await scrub(Math.ceil(notice.time) - 1);
  assert.ok(!await page.evaluate(() => window.__systemUI.state.labelBounds.some(row => row.text.startsWith("CAPTAIN · "))));
  for (let at = Math.ceil(notice.time); at <= notice.time + 15; at++) {
    await scrub(at);
    if (await page.evaluate(() => window.__systemUI.state.labelBounds.some(row => row.text === "SHIELD"))) break;
  }
  await page.waitForFunction(() => {
    const labels = window.__systemUI.state.labelBounds;
    return labels.some(row => row.text.startsWith("CAPTAIN · Shield on fire")) && labels.some(row => row.text === "SHIELD");
  });
  await shot("captains-reflex-playback.png");
  await page.keyboard.press("Escape");
  await log.getByText("Acknowledged. Shield on fire armed. Weapons free.").waitFor();
  await log.getByText("Acknowledged. Evade & shield armed.").waitFor();
  assert.ok(await loggedReaction.count() <= 1, "Returning to NOW does not repeat the reaction");
  await selectCaptain("Sentinel");
  await page.waitForFunction(() => /^Standing: Shield on fire/.test(document.querySelector("#captainStanding").textContent));
  await log.getByText("Acknowledged. Shield on fire armed. Weapons free.").scrollIntoViewIfNeeded();
  await shot("captains-drawer-ack.png");
  await log.getByText(clips["drill-captains-review"].text).waitFor();
  await page.locator("#continueRemaining").click();
  await turn.click();
  await completed.getByRole("heading", { name: "Simulation victory" }).waitFor();
  await completed.getByRole("button", { name: "Review turn playback" }).click();
  await scrub(68);
  await page.waitForFunction(() => {
    const state = window.__systemUI.state;
    return state.mapEpoch === 68 && state.timeView?.fromReplay && !state.timeView.gap;
  });
  const trace = [], sides = new Map(), screenshotTimes = new Set([74.2, 75, 75.8, 76.5]);
  const artifacts = process.env.REPLAY_LABEL_ARTIFACTS;
  if (artifacts) await fs.mkdir(artifacts, { recursive: true });
  const endTime = await page.evaluate(() => window.__systemUI.state.view.time);
  for (let tick = 680; tick <= Math.min(785, Math.floor(endTime * 10)); tick++) {
    const time = tick / 10;
    await scrub(time);
    const frame = await page.evaluate(() => {
      const { state } = window.__systemUI;
      return { time: state.mapEpoch, fromReplay: state.timeView.fromReplay, gap: state.timeView.gap,
        labels: state.labelBounds.filter(row => row.contactId || /cross-fix/i.test(row.text))
          .map(({ labelKey, text, x, anchorX, side, dy, w }) => ({ labelKey, text, x, anchorX, side, dy, w })) };
    });
    assert.equal(frame.time, time);
    assert.ok(frame.fromReplay && !frame.gap, `Missing recorded frame at ${time}s`);
    const keys = new Set();
    for (const { labelKey, text, x, anchorX, side, w } of frame.labels) {
      assert.doesNotMatch(text, /CROSS-FIX \/| · recorded|Contact a-training-/i);
      assert.equal(keys.has(labelKey), false, `Duplicate ${labelKey} at ${time}s`);
      keys.add(labelKey);
      assert.ok(side === 1 ? x > anchorX : side === -1 ? x + w < anchorX : x <= anchorX && x + w >= anchorX);
      const history = sides.get(labelKey) ?? [];
      if (side && history.at(-1)?.side !== side) history.push({ time, side });
      sides.set(labelKey, history);
    }
    trace.push(frame);
    if (artifacts && screenshotTimes.has(time)) {
      await page.screenshot({ path: path.join(artifacts, `t-${time.toFixed(1)}s.png`), animations: "disabled" });
    }
  }
  if (artifacts) await fs.writeFile(path.join(artifacts, "label-side-trace.json"), JSON.stringify(trace, null, 2) + "\n");
  assert.ok(trace.length >= 20 && sides.size >= 2, "sweep includes competing contact labels before the terminal boundary");
  for (const [labelKey, history] of sides)
    assert.ok(history.length <= 1, `${labelKey} flipped: ${JSON.stringify(history)}`);
  t.diagnostic(`Replay label sides (1 right, -1 left): ${JSON.stringify(Object.fromEntries(sides))}`);
  await page.keyboard.press("Escape");
  assert.equal(await card.locator('[data-status="complete"]').count(), 3);
  await page.goto(`${url}?preset=${Tutorial.AI_CAPTAINS_ID}`);
  const dock = page.getByRole("region", { name: "Adjutant", exact: true });
  const example = dock.getByRole("button", { name: "Draft screen orders" });
  const composer = dock.getByRole("textbox", { name: "Ask Adjutant" });
  const staffMilestones = Tutorial.getSimulation(Tutorial.AI_CAPTAINS_ID).milestones;
  await Promise.all([example.waitFor(), composer.waitFor(),
    log.getByText(staffMilestones[0].caption, { exact: true }).waitFor()]);
  const staffPings = [["#adjutantStaffExample", "Draft screen orders"]];
  await checkPings(page, staffPings);
  await card.getByRole("button", { name: "Show me" }).click();
  await checkPings(page, staffPings);
  assert.equal(await composer.getAttribute("placeholder"), "Ask Adjutant…");
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), []);
  await example.click();
  await log.getByText(/I staged the simulator’s screen plan/).waitFor();
  await page.waitForFunction(() => {
    const { state } = window.__systemUI;
    return !state.previewing && !state.previewError && state.groups.length === 2 && state.groups.every(g => g.flight?.mode === "burn");
  });
  assert.equal(await card.locator('[data-status="complete"]').count(), 1);
  await selectCaptain("Vanguard");
  await posture.selectOption("ai-watch");
  await briefing.fill("Screen Skirmisher. Range east. Keep weapons free. Break west after 20% hull damage.");
  assert.match(await standing.textContent(), /Draft: Contact watch \(MD-1 \+ Luna\)/);
  assert.equal(await briefing.getAttribute("placeholder"), "Commander intent…");
  await turn.waitFor();
  assert.equal(await card.locator('[data-status="complete"]').count(), 2);
  await shot("captains-ai-adjutant.png");
  await turn.click();
  await completed.waitFor();
  assert.equal(await page.evaluate(() => window.__systemUI.state.view.outcome?.reason), "drill-threat-neutralized");
  assert.equal(await card.locator('[data-status="complete"]').count(), 3);
  await log.getByText(/Acknowledged. AI watch posted/).waitFor();
  for (const { caption } of staffMilestones) await log.getByText(caption, { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test("the offline Adjutant stages a typed screen plan without sealing", { skip: !chromium, timeout: 30000 }, async t => {
  const logDir = path.resolve(".test-work", `captain-staff-ui-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false, adjutant: { capability: () => ({ available: false }) } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const url = `http://127.0.0.1:${server.address().port}/system.html?preset=${Tutorial.AI_CAPTAINS_ID}`;
  for (const plan of [
    "Vanguard cover the eastern approach, Skirmisher guard the north flank, both range east with weapons free, pull back at 20% hull damage",
    "Give them orders",
  ]) {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(8000);
    await page.goto(url);
    const dock = page.getByRole("region", { name: "Adjutant", exact: true });
    await dock.getByRole("button", { name: "Draft screen orders" }).waitFor();
    const composer = dock.getByRole("textbox", { name: "Ask Adjutant" });
    await composer.fill(plan);
    await composer.press("Enter");
    await dock.getByText("Staged orders · 2 hulls", { exact: true }).waitFor();
    await page.locator('#tutorialCard [data-status="complete"]').waitFor();
    const staged = await page.evaluate(() => {
      const { state } = window.__systemUI;
      return { names: state.groups.map(group => state.view.own.find(hull => hull.id === group.shipIds[0]).name).sort(),
        submitted: state.view.submitted, turn: state.view.turn };
    });
    assert.deepEqual(staged, { names: ["Skirmisher", "Vanguard"], submitted: false, turn: 1 });
    await page.close();
  }
});

test("Missile Defence and Missile Attack complete through the map and replay at 1920×1080", { skip: !chromium, timeout: 120000 }, async t => {
  const logDir = path.resolve(".test-work", `missile-drill-ui-${randomUUID()}`);
  const shots = path.resolve(".test-work", "missiles-tutorial");
  const server = createGameServer({ logDir, adjutant: { capability: () => ({ available: false }) } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = function () {
      queueMicrotask(() => this.dispatchEvent(new Event("ended")));
      return Promise.resolve();
    };
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const url = `http://127.0.0.1:${server.address().port}/system.html`;
  const card = page.locator("#tutorialCard"), dialog = page.locator("#tutorialCompleteDialog");
  page.setDefaultTimeout(10000);
  const show = () => card.getByRole("button", { name: "Show me" }).click();
  const selected = id => page.waitForFunction(shipId => window.__systemUI.state.selected.has(shipId), id);
  const log = page.locator("#adjutantLog");
  const pause = page.getByRole("button", { name: "Pause turn playback" });
  const shot = name => page.screenshot({ path: path.join(shots, name), animations: "disabled" });
  const pips = () => card.locator(".tutorial-pips li").evaluateAll(rows => rows.map(row => row.dataset.status));
  const seal = async (pausePlayback = true) => {
    const remaining = page.locator("#continueRemaining");
    if (await remaining.isVisible() && await remaining.getAttribute("aria-disabled") !== "true") await remaining.click();
    await page.locator('#roll:not([aria-disabled="true"])').click();
    if (pausePlayback) {
      await pause.waitFor({ timeout: 25000 });
      await pause.click();
    }
  };
  const seek = async time => {
    await page.locator("#mapTime").evaluate((rail, value) => {
      rail.value = String(value); rail.dispatchEvent(new Event("input", { bubbles: true }));
    }, time);
    await page.waitForFunction(value => Math.abs(window.__systemUI.state.mapEpoch - value) < .1, time);
  };
  const verifyCoaching = async preset => {
    for (const step of Tutorial.getSimulation(preset).milestones) await log.getByText(step.caption, { exact: true }).waitFor();
  };
  await fs.mkdir(shots, { recursive: true });
  await page.goto(`${url}?preset=${Tutorial.MISSILE_DEFENSE_ID}`);
  await card.getByText(/Missile Defence/).waitFor();
  await show();
  await selected("a-training-1");
  await tag(page, "Narrow active beam to 45°").waitFor();
  await page.locator('#moduleArcHandles [data-system="sensor"][data-arc-control="width"]').press("Enter");
  await page.locator("#sensorWidth").fill("45");
  await page.locator("#sensorWidth").press("Tab");
  await show();
  await selected("a-training-2");
  await tag(page, "Turn on active ranging").waitFor();
  await page.locator("#shipSensor").click();
  await tag(page, "End Turn").waitFor();
  assert.deepEqual(await pips(), ["complete", "active", "pending"]);
  await checkDock(page);
  await seal();
  await seek(56);
  await page.waitForFunction(() => window.__systemUI.state.timeView?.contacts.some(c => c.kind === "track"));
  await shot("missile-defense-salvo.png");
  await page.keyboard.press("Escape");
  if (await page.evaluate(() => window.__systemUI.state.view.phase === "planning")) {
    assert.deepEqual(await pips(), ["complete", "complete", "active"]);
    await tag(page, "Review turn playback").waitFor();
    await seal(false);
  }
  await dialog.getByRole("button", { name: "Next: Missile Attack" }).waitFor();
  assert.deepEqual(await pips(), ["complete", "complete", "complete"]);
  await verifyCoaching(Tutorial.MISSILE_DEFENSE_ID);
  await dialog.getByRole("button", { name: "Next: Missile Attack" }).click();

  await card.getByText(/Missile Attack/).waitFor();
  await show();
  await selected("a-training-4");
  await tag(page, "Set Jam toward Bulwark").waitFor();
  await openShipTask(page, "ew");
  await page.locator("#effect").selectOption("jam");
  await show();
  await selected("a-training-1");
  await tag(page, "Drag shield handle onto contact").waitFor();
  await page.locator('#moduleArcHandles [data-system="shield"][data-arc-control="stub"]').first().press("Enter");
  await page.locator("#shieldHardware").selectOption("");
  await page.locator("#shieldEnabled").check();
  await show();
  await selected("a-training-3");
  await tag(page, "Set Conceal or Project toward Bulwark").waitFor();
  await openShipTask(page, "ew");
  await page.locator("#effect").selectOption("conceal");
  await page.locator("#deceiverAllocation").selectOption("cloak-vessel");
  assert.deepEqual(await pips(), ["complete", "active", "pending"]);
  await show();
  await selected("a-training-3");
  const hull = (id, shift) => page.locator("#map").evaluate((map, shipId) => {
    const { state, transform } = window.__systemUI, bounds = map.getBoundingClientRect();
    const p = transform().point(state.view.own.find(s => s.id === shipId));
    return { x: bounds.left + p.x, y: bounds.top + p.y };
  }, id).then(async p => {
    if (shift) await page.keyboard.down("Shift");
    try { await page.mouse.click(p.x, p.y); }
    finally { if (shift) await page.keyboard.up("Shift"); }
    await selected(id);
  });
  await hull("a-training-1", true);
  await hull("a-training-2", true);
  const target = await page.evaluate(() => window.__systemUI.state.view.contacts.find(c =>
    c.kind === "track" && c.channel === "targeter" && c.provenance?.originId === "a-training-4").id);
  await openMapContext(page, target, "contact");
  await page.getByRole("menuitem", { name: /Strike · warhead/ }).click();
  await page.waitForFunction(() => {
    const { state } = window.__systemUI;
    return !state.previewing && !state.previewError && state.paths.length >= 3 &&
      state.groups.filter(g => g.flight?.mode === "strike").flatMap(g => g.shipIds).length === 3;
  }, null, { timeout: 25000 });
  await tag(page, "End Turn").waitFor();
  await shot("missile-attack-setup.png");
  await seal();
  await page.keyboard.press("Escape");
  assert.deepEqual(await pips(), ["complete", "complete", "active"]);
  const alert = page.locator("#error");
  await alert.waitFor();
  await alert.evaluate(el => { el.style.width = "100%"; });
  const wideAlert = await alert.boundingBox();
  assert.equal(wideAlert.width, 600, "Exercise the widest supported alert");
  for (const selector of ["#timeScrubber", "#commitStrip"])
    assertNoOverlap(wideAlert, await page.locator(selector).boundingBox(), `Missile Attack alert and ${selector}`);
  await alert.evaluate(el => el.style.removeProperty("width"));
  await seal(false);
  await dialog.getByRole("button", { name: "Next: Ember Watch" }).waitFor();
  assert.deepEqual(await pips(), ["complete", "complete", "complete"]);
  await verifyCoaching(Tutorial.MISSILE_ATTACK_ID);
  await dialog.getByRole("button", { name: "Review turn playback" }).click();
  const review = async name => {
    await page.locator("#turnLogToggle").click();
    await page.locator("#turnLogRows").getByRole("button", { name }).click();
  };
  await review(/Warhead armed/);
  assert.ok(await page.evaluate(() => !window.__systemUI.state.timeView.events.some(e => e.type === "combat-blast")));
  await page.locator("#playbackReturnNow").click();
  await review(/Warhead detonated/);
  await page.waitForFunction(() => window.__systemUI.state.timeView?.events.some(e => e.type === "combat-blast"));
  await shot("missile-attack-impact.png");
  assert.deepEqual(errors, []);
});

test("captain seal acknowledgements name untouched presets and withdrawal-only changes", { skip: !chromium, timeout: 60000 }, async t => {
  const logDir = path.resolve(".test-work", `captain-seal-ui-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false, adjutant: { capability: () => ({ available: false }) } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  const url = `http://127.0.0.1:${server.address().port}/system.html`;
  const log = page.locator('#adjutantLog [data-role="captain"]'), roll = page.locator('#roll:not([aria-disabled="true"])');
  const posture = page.locator("#captainPosture"), standing = page.locator("#captainStanding");
  const selectCaptain = async name => { await findMapObject(page, name); await openShipTask(page, "captain"); };
  page.setDefaultTimeout(12000);
  await page.addInitScript(() => localStorage.setItem("cbeams-adjutant-prefs", JSON.stringify({ autoIntro: false })));
  const advanceOnSeal = async noticeType => {
    const view = await page.evaluate(() => window.__systemUI.state.view);
    const next = { ...view, submitted: false, resolving: false, saved: true, turn: view.turn + 1, time: view.time + 60,
      events: [], turnReport: { startTime: view.time, endTime: view.time + 60, counts: {}, notices: noticeType ?
        [{ type: noticeType, shipId: view.own[0].id, time: view.time + 30 }] : [] } };
    await page.route(url => url.pathname.endsWith(`/matches/${view.matchId}/orders`) ||
      url.pathname.endsWith(`/matches/${view.matchId}`), route => route.fulfill({ json: next }));
    await page.evaluate(() => {
      window.testSpeech = [];
      window.testSpeechCancelled = 0;
      speechSynthesis.speak = utterance => { testSpeech.push(utterance.text); window.testUtterance = utterance; };
      speechSynthesis.cancel = () => { testSpeechCancelled++; };
    });
  };

  await page.goto(`${url}?preset=${Tutorial.AI_CAPTAINS_ID}`);
  await page.getByRole("button", { name: "Draft screen orders" }).click();
  await page.getByText("Staged orders · 2 hulls", { exact: true }).waitFor();
  const untouched = await page.evaluate(() => ({
    selected: window.__systemUI.state.selected.size,
    loaded: document.querySelector('#captainPosture option[value="shield-on-fire"]').hasAttribute("data-base-label"),
  }));
  assert.deepEqual(untouched, { selected: 0, loaded: false });
  await advanceOnSeal();
  await roll.click();
  for (const name of ["Vanguard", "Skirmisher"]) {
    const acknowledgement = log.and(page.getByRole("article", { name, exact: true }))
      .filter({ hasText: "Acknowledged. Shield on fire + Withdraw on fire armed. Weapons free." });
    await acknowledgement.getByRole("button", { name: `Replay ${name} transmission` }).waitFor();
  }
  assert.deepEqual(await page.evaluate(() => ({ played: testSpeech, cancelled: testSpeechCancelled })),
    { played: ["Program ready: Shield on fire and Withdraw on fire. Weapons free."], cancelled: 0 },
    "An already-advanced response without reports plays the acknowledgement without aborting it");
  await page.evaluate(() => testUtterance.onend());

  await page.goto(`${url}?preset=drill-nav-regroup-v1`);
  await page.locator("#adjutantToggle").click();
  await selectCaptain("Pathfinder");
  await posture.selectOption("hold");
  await selectCaptain("Tender");
  await posture.selectOption("ai-watch");
  await roll.click();
  await page.waitForFunction(() => {
    const { state } = window.__systemUI;
    return state.view.turn === 2 && state.view.saved && !state.view.resolving && state.mapEpoch === null;
  }, undefined, { timeout: 18000 });

  for (const [name, mode] of [["Pathfinder", /Standing: Hold/], ["Tender", /Standing: Contact watch \(MD-1 \+ Luna\)/]]) {
    await selectCaptain(name);
    assert.match(await standing.textContent(), mode);
    await page.locator("#captainDirective").fill("Maintain coverage and report damage.");
  }
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups.map(group => Object.keys(group).sort())),
    [["briefing", "shipIds"], ["briefing", "shipIds"]]);
  await page.locator("#autoPlayTurns").evaluate(input => {
    input.checked = false;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const acknowledgements = name => log.and(page.getByRole("article", { name, exact: true }))
    .filter({ hasText: "Acknowledged." }).getByRole("button", { name: `Replay ${name} transmission` });
  const next = [];
  for (const name of ["Pathfinder", "Tender"]) {
    const replays = acknowledgements(name);
    next.push(replays.nth(await replays.count()));
  }
  await advanceOnSeal("relic-extracted");
  await roll.click();
  for (const replay of next) await replay.waitFor();
  await log.getByText("Relic extracted.").waitFor();
  assert.deepEqual(await page.evaluate(() => ({ played: testSpeech, cancelled: testSpeechCancelled })),
    { played: ["Relic extracted."], cancelled: 0 }, "A turn report takes precedence without even starting the seal acknowledgement");
});

async function openBlockadeDrill(t, prepare) {
  const logDir = path.resolve(".test-work", `blockade-ui-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  await prepare?.(page);
  await page.goto(`http://127.0.0.1:${server.address().port}/system.html?preset=drill-blockade-v1`);
  await page.waitForFunction(() => window.__systemUI?.state.view?.preset === "drill-blockade-v1" &&
    document.body.dataset.phase === "planning" && !document.body.classList.contains("busy"));
  return page;
}

test("a victory with missed objectives offers a retry without recording completion", { skip: !chromium, timeout: 30000 }, async t => {
  const page = await openBlockadeDrill(t);
  const id = await page.evaluate(() => {
    const { state, render } = window.__systemUI;
    state.view = { ...state.view, phase: "complete", outcome: { reason: "drill-fleet-destroyed", winner: "a" } };
    render();
    return state.view.matchId;
  });
  const result = page.locator("#tutorialCompleteDialog[open]");
  await result.getByRole("heading", { name: "Victory · Objectives missed" }).waitFor();
  assert.match(await result.innerText(), /Missed: .*cloak/i);
  assert.equal(await result.locator("#tutorialCompleteNext").isVisible(), false);
  assert.deepEqual(await page.evaluate(() => [...window.CbeamsTutorialUI.completedSimulations()]), []);
  await result.getByRole("button", { name: "Retry simulation" }).click();
  await page.waitForFunction(id => {
    const view = window.__systemUI.state.view;
    return view.matchId !== id && view.preset === "drill-blockade-v1" && view.phase === "planning";
  }, id);
});

test("autoplay restores a visible selected ship at NOW without revealing a later pose or overriding a manual pan", { skip: !chromium, timeout: 30000 }, async t => {
  const page = await openBlockadeDrill(t);
  await findMapObject(page, "Courier");
  assert.match(await page.locator("#shipFlight").getAttribute("data-tip"), /Standing orders · Coast/);
  await page.evaluate(() => {
    const { state, render } = window.__systemUI;
    const ship = state.view.own.find(s => s.name === "Courier");
    const fix = { kind: "track", ownerId: ship.id, layer: 0, x: ship.x + 600, y: ship.y, vx: 0, vy: 0, epoch: state.view.time };
    state.view.contacts = [{ ...fix, id: "near" }, { ...fix, id: "old", stale: true, x: ship.x + 10000 },
      { ...fix, id: "elsewhere", layer: 1, x: ship.x - 12000 }];
    render();
  });
  await page.locator("#map").press("Shift+f");
  const camera = () => page.evaluate(() => ({ ...window.__systemUI.state.camera }));
  const before = await camera();
  assert.ok(before.radius < 1500, "stale and off-layer contacts do not enlarge the frame");
  assert.ok(await page.evaluate(() => {
    const { state, transform } = window.__systemUI, t = transform();
    return [state.view.own.find(s => s.name === "Courier"), state.view.contacts[0]].every(p => {
      const { x, y } = t.point(p);
      return x > 48 && x < t.width - 100 && y > 104 && y < t.height - 110;
    });
  }));
  const advance = () => page.evaluate(() => {
    const { state, accept } = window.__systemUI, { view } = state;
    accept({ ...view, time: view.time + 60, turn: view.turn + 1,
      own: view.own.map(s => s.name === "Courier" ? { ...s, x: s.x + 9000 } : s),
      turnReport: { startTime: view.time, endTime: view.time + 60, counts: {}, notices: [], ships: {} } });
  });
  await advance();
  assert.deepEqual(await camera(), before, "the recorded start cannot frame the future position");
  await page.locator("#playbackReturnNow").click();
  const after = await camera();
  assert.equal(after.radius, before.radius);
  assert.ok(Math.abs(after.x - before.x - 9000) < before.radius);
  await advance();
  await page.locator("#map").press("ArrowLeft");
  await page.locator("#playbackReturnNow").click();
  assert.deepEqual(await camera(), after);
});

test("End Turn playback preserves a tight view of Courier without framing distant probes", { skip: !chromium, timeout: 35000 }, async t => {
  const page = await openBlockadeDrill(t);
  const courier = await page.evaluate(() => {
    const { state, transform } = window.__systemUI, { left, top } = document.querySelector("#map").getBoundingClientRect();
    const { x, y } = transform().point(state.view.own.find(s => s.name === "Courier"));
    return { x: x + left, y: y + top };
  });
  await page.mouse.click(courier.x, courier.y);
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -350);
  await page.waitForFunction(() => {
    const { state, transform } = window.__systemUI, t = transform();
    if (state.camera.radius >= 500) return false;
    const visible = state.view.own.filter(s => {
      const { x, y } = t.point(s);
      return x > 48 && x < t.width - 100 && y > 104 && y < t.height - 110;
    });
    return visible.length === 1 && visible[0].name === "Courier";
  });
  const camera = () => page.evaluate(() => ({ ...window.__systemUI.state.camera }));
  const before = await camera();
  await page.locator("#continueRemaining").click();
  await page.locator('#roll:not([aria-disabled="true"])').click();
  await page.getByRole("button", { name: "Pause turn playback" }).waitFor({ timeout: 20000 });
  await page.waitForFunction(() => window.__systemUI.state.mapEpoch !== null);
  assert.deepEqual(await camera(), before);
  await page.locator("#timeFrame").click();
  assert.ok((await camera()).radius > before.radius * 2, "explicit Fit still frames the recorded fleet");
  await page.locator("#playbackReturnNow").click();
  assert.deepEqual(await camera(), before);
});

test("a disabled deceiver previews and stages a lock; Blockade then cues End Turn", { skip: !chromium, timeout: 45000 }, async t => {
  const page = await openBlockadeDrill(t, page => page.addInitScript(() => {
    window.coachingClips = [];
    HTMLMediaElement.prototype.play = function () {
      if (this.src.includes("/audio/adjutant/")) window.coachingClips.push(new URL(this.src).pathname.split("/").pop());
      queueMicrotask(() => this.dispatchEvent(new Event("ended")));
      return Promise.resolve();
    };
  }));
  const terrain = ".test-work/blockade-ux";
  await fs.mkdir(terrain, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  const card = page.locator("#tutorialCard");
  const log = page.locator("#adjutantLog");
  const [cloak, clear] = Tutorial.getSimulation("drill-blockade-v1").milestones;
  await log.getByText(cloak.caption).waitFor();
  await card.getByRole("button", { name: "Show me" }).click();
  const stub = page.locator('#moduleArcHandles [data-system="deceiver"][data-arc-control="stub"]').first();
  await stub.waitFor();
  const { pickets, courier } = await page.evaluate(() => {
    const { state } = window.__systemUI, map = document.querySelector("#map");
    const { left, top } = map.getBoundingClientRect(), ship = state.view.own.find(s => s.name === "Courier");
    const owner = ship.contactPictureOwnerId ?? ship.id;
    const marks = state.markers.filter(m => m.kind === "contact" && m.contact.kind === "track" && !m.otherLayer &&
      (m.contact.ownerId ?? m.contact.receiverId) === owner);
    const points = marks.map(m => ({ id: m.contact.id, x: left + m.x, y: top + m.y,
      name: state.labelBounds.find(row => row.contactId === m.contact.id)?.text.split(" · ")[0] }))
      .filter(({ x, y, name }) => name && document.elementFromPoint(x, y) === map);
    return { courier: ship.id, pickets: [...new Map(points.map(p => [p.id, p])).values()] };
  });
  assert.ok(pickets.length >= 2, JSON.stringify(pickets));
  for (const [i, cue] of pickets.slice(0, 2).entries()) {
    const moduleId = await stub.getAttribute("data-module-id");
    const handle = page.locator(`#moduleArcHandles [data-module-id="${moduleId}"]`);
    const start = await stub.boundingBox();
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    if (i === 0) {
      await page.mouse.move(start.x + start.width / 2 + 6, start.y + start.height / 2);
      await page.waitForFunction(() => window.__systemUI.state.labelBounds.some(row => /^Fixed .* · .*°$/.test(row.text)));
    }
    await page.mouse.move(cue.x, cue.y, { steps: 5 });
    await page.waitForFunction(name => window.__systemUI.state.labelBounds.some(row => row.text === `Conceal · Track ${name}`), cue.name);
    assert.equal(await handle.and(page.locator("[data-dragging]")).count(), 1);
    const mission = () => page.evaluate(id => window.__systemUI.state.groups.find(g => g.moduleMissions?.[id])?.moduleMissions[id], moduleId);
    assert.equal(await mission(), undefined, "preview does not stage before drop");
    if (i === 0) await page.screenshot({ path: path.join(terrain, "off-deceiver-drag.png"), animations: "disabled" });
    await page.mouse.up();
    const { effect, mode, targetId } = await mission();
    assert.deepEqual({ effect, mode, targetId }, { effect: "conceal", mode: "track", targetId: cue.id });
    await handle.and(page.locator('[data-arc-control="heading"]')).press("Enter");
    await page.locator("#ewArc").fill("90");
    await page.locator("#ewArc").press("Tab");
    assert.ok(Math.abs((await mission()).width - Math.PI / 2) < 1e-8);
    await page.locator("#closeSocket").click();
  }
  await page.locator("#continueRemaining").click();
  await page.locator('#roll:not([aria-disabled="true"])').click();
  await page.getByRole("button", { name: "Pause turn playback" }).waitFor({ timeout: 20000 });
  await page.locator("#playbackReturnNow").click();
  await log.getByText(clear.caption).waitFor();
  await checkPings(page, [["#roll", "End Turn"]], [[courier, "Courier"]]);
  assert.equal(await page.locator("#timeScrubber.adjutant-ping-target").count(), 0);
  await page.waitForFunction(() => window.__systemUI.state.labelBounds.some(row => row.text === "RALLY LINE"));
  await page.waitForFunction(file => window.coachingClips.includes(file), `${clear.clipId}.mp3`);
  assert.deepEqual(await page.evaluate(() => window.coachingClips.filter(file => file.startsWith("drill-blockade-"))),
    [`${cloak.clipId}.mp3`, `${clear.clipId}.mp3`]);
  await page.screenshot({ path: path.join(terrain, "blockade-turn2.png"), animations: "disabled" });
});

test("Navigation drill spotlights direct burn controls and can dock a pending split", { skip: !chromium, timeout: 85000 }, async t => {
  const logDir = path.resolve(".test-work", `nav-drill-${randomUUID()}`);
  const shots = path.resolve(".test-work", "tutorial1-fix");
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const locator = selector => page.locator(selector);
  const click = selector => locator(selector).click();
  const shot = name => page.screenshot({ path: path.join(shots, name), animations: "disabled" });
  await fs.mkdir(shots, { recursive: true });
  await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
  await click("#introTutorial");
  await pick(page, "drill-nav-regroup-v1");
  await page.waitForFunction(() => window.__systemUI?.state.view?.preset === "drill-nav-regroup-v1");
  await page.evaluate(() => document.fonts.ready);
  const { Pathfinder: pathfinder, Tender: tender } = await page.evaluate(() =>
    Object.fromEntries(window.__systemUI.state.view.own.map(s => [s.name, s.id])));
  await checkPings(page, [], [[pathfinder, "Plot a burn · Ctrl/Cmd+drag Pathfinder"]]);
  assert.ok(await locator("#adjutantPanel").isHidden());
  await shot("t1-entry.png");
  await locator("#adjutantToggle").press("Enter");
  await locator("#adjutantLog").getByText(/move Pathfinder without leaving Tender behind/).waitFor();
  assert.doesNotMatch(await locator("#adjutantLog").innerText(), /headset|press V/i);
  await click("#adjutantCollapse");
  assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]), []);
  const { x, y } = await page.evaluate(id => {
    const marker = window.__systemUI.state.markers.find(m => m.kind === "ship" && m.id === id);
    const { left, top } = document.querySelector("#map").getBoundingClientRect();
    return { x: left + marker.x, y: top + marker.y };
  }, pathfinder);
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.down(modifier);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 13, y);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.keyboard.up(modifier);
  assert.deepEqual(await page.evaluate(() => {
    const { state } = window.__systemUI;
    return [[...state.selected], state.groups];
  }), [[], []]);
  const showMe = locator("#tutorialCard").getByRole("button", { name: "Show me" });
  await showMe.click();
  await checkPings(page, [plotBurnPing("Pathfinder")]);
  await click("#adjutantLive");
  await checkPings(page, [plotBurnPing("Pathfinder")]);
  await showMe.click();
  await checkPings(page, [plotBurnPing("Pathfinder")]);
  assert.equal(await locator("#burnStartGrip").isVisible(), false);
  await page.mouse.move(640, 345);
  await shot("t1-start.png");
  await clearMapSelection(page);
  assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]), []);
  await page.keyboard.down(modifier);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 13, y, { steps: 4 });
  await page.waitForFunction(() => window.__systemUI.state.labelBounds.some(l => l.text === "10% · 0°"));
  await page.mouse.up();
  await page.keyboard.up(modifier);
  assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]), [pathfinder]);
  const menu = locator('.holo-context-menu[role="menu"]');
  assert.equal(await menu.count(), 0, "the direct plot never needs Orders");
  await checkPings(page, [["#burnAnnotation", "Drag amber end-handle or click to set duration"]]);
  assert.match(await locator("#burnAnnotation").textContent(), /^10% thrust · 60 s · Δv /);
  await click("#burnAnnotation");
  await checkPings(page, [["#mapBurnDuration", "Edit burn duration"]]);
  await locator("#mapBurnDuration").fill("20");
  await page.waitForFunction(() => {
    const { state } = window.__systemUI;
    return !state.previewing && state.markers.some(m => m.kind === "leg-end");
  });
  assert.equal(await locator("#mapBurnPower").inputValue(), "10");
  assert.equal(await locator("#flightLegs [data-leg]").count(), 1);
  assert.match(await locator('#flightLegs [data-leg][aria-pressed="true"]').textContent(), /1Burn · 20s/);
  const flightLegs = await locator("#flightLegs").boundingBox();
  const flightActions = await locator(".flight-actions").boundingBox();
  const socket = await locator("#planning").boundingBox();
  assert.ok(flightActions.y >= flightLegs.y + flightLegs.height);
  assert.equal(flightActions.width, flightLegs.width);
  assert.equal(await locator("#addBurn").evaluate(el => getComputedStyle(el).borderTopStyle), "dashed");
  assert.equal(await locator("#flightLegs [data-leg]").evaluate(el => getComputedStyle(el).borderTopStyle), "solid");
  const scroll = await locator("#planning").evaluate(el => [el, el.querySelector(".planner-body")]
    .map(node => [node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight]));
  assert.deepEqual(scroll, [[0, 0], [0, 0]]);
  assert.ok(socket.height <= 300 && socket.width * socket.height < 1920 * 1080 * .1);
  t.diagnostic(JSON.stringify({ flightLegs, flightActions, socket, scroll }));

  const endpoint = await page.evaluate(() => {
    const { x, y } = window.__systemUI.state.markers.find(m => m.kind === "leg-end");
    const { left, top } = document.querySelector("#map").getBoundingClientRect();
    return { x: x + left, y: y + top };
  });
  await page.mouse.move(endpoint.x, endpoint.y);
  await page.waitForFunction(() => window.__systemUI.state.labelBounds.some(l => l.text === "20 s · drag duration"));
  assert.equal(await locator("#map").evaluate(el => el.style.cursor), "grab");
  await locator("#instrument-tip").waitFor({ state: "hidden" });
  await shot("t1-flight-socket.png");
  await page.mouse.down();
  assert.equal(await locator("#map").evaluate(el => el.style.cursor), "grabbing");
  await page.mouse.up();
  assert.equal(await locator("#map").evaluate(el => el.style.cursor), "grab");

  await click("#closeSocket");
  await checkPings(page, [], [[tender, "Select Tender · Regroup (G or R)"]]);
  await findMapObject(page, tender);
  await locator("#map").press("r");
  const split = async () => {
    const cluster = `#regroupClusters [data-cluster="${tender}"]`;
    const drives = locator(`${cluster} [data-module="drive"]`);
    for (const chip of [drives.nth(0), drives.nth(1), locator(`${cluster} [data-module="sensor"]`)])
      await chip.click({ modifiers: ["Shift"] });
    await drives.first().press("Space");
    await click("#regroupClusters .new-cluster");
    const { childId, moduleIds } = await page.evaluate(() =>
      window.__systemUI.state.reconfigure.find(op => op.kind === "separate"));
    assert.equal(moduleIds.length, 3);
    return childId;
  };
  const closeSocket = async () => { if (await locator("#planning").isVisible()) await click("#closeSocket"); };
  const seal = async () => {
    await closeSocket();
    if (await locator("#continueRemaining").getAttribute("aria-disabled") !== "true") await click("#continueRemaining");
    await click('#roll:not([aria-disabled="true"])');
  };
  let detached = await split();
  await closeSocket();
  await findMapObject(page, detached);
  await openMapContext(page, tender, "ship");
  assert.equal(await menu.locator('[data-context-action="dock-merge"]').getAttribute("aria-disabled"), null);
  await menu.locator('[data-context-action="transfer-modules"]').click();
  await locator("#regroupClusters").waitFor();
  await closeSocket();
  await openMapContext(page, pathfinder, "ship");
  const dock = menu.locator('[data-context-action="dock-merge"]');
  const transfer = menu.locator('[data-context-action="transfer-modules"]');
  assert.equal(await menu.locator('[data-context-action="rendezvous"]').getAttribute("aria-disabled"), null);
  assert.equal(await dock.getAttribute("aria-disabled"), null);
  assert.match(await dock.textContent(), /Dock & merge into Pathfinder/);
  assert.equal(await transfer.getAttribute("aria-disabled"), "true");
  await transfer.hover();
  const detail = menu.locator(".menu-detail");
  assert.match(await detail.textContent(), /Not coupled · instant transfer needs ≤1 km & ≤0\.1 km\/s for 10 s; order Rendezvous or Dock & merge first/);
  assert.doesNotMatch(await detail.textContent(), /edit draft hulls in Regroup|Coupling unknown/);
  assert.deepEqual(await detail.evaluate(el => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]), [0, 0]);
  await shot("t1-draft-context-menu.png");
  await dock.click();
  await page.waitForFunction(({ detached, pathfinder }) => {
    const { state } = window.__systemUI;
    return !state.previewing && !state.previewError && state.paths.some(p => p.id === detached && p.docking?.targetId === pathfinder);
  }, { detached, pathfinder });
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.reconfigure.map(({ kind, shipId, childId, targetId }) =>
    [kind, shipId, childId || targetId])), [["separate", tender, detached], ["dock", detached, pathfinder]]);
  await openMapContext(page, tender, "ship");
  await dock.click();
  assert.deepEqual(await page.evaluate(() => {
    const { state } = window.__systemUI;
    return { selected: [...state.selected], ops: state.reconfigure };
  }), { selected: [tender], ops: [] }, "docking back into the parent cancels the split and its pending dock");
  await openShipTask(page, "regroup");
  detached = await split();
  await closeSocket();
  await findMapObject(page, detached);
  await shipOrder(page, "dock-merge-orders");
  await menu.getByRole("menuitem", { name: /Dock & merge into Pathfinder/ }).click();
  await seal();
  await page.waitForFunction(({ detached, pathfinder }) => {
    const { state } = window.__systemUI, { view } = state;
    const notices = [...(view.turnReport?.notices || []), ...view.events];
    return view.turn > 1 && notices.some(n => n.type === "modules-separated" && n.childId === detached) &&
      (view.own.find(h => h.id === detached)?.docking?.targetId === pathfinder ||
        notices.some(n => n.type === "groups-merged" && n.shipId === detached && n.targetId === pathfinder));
  }, { detached, pathfinder });
  const detachment = () => page.evaluate(id => window.__systemUI.state.view.own.find(s => s.id === id), detached);
  for (let i = 0; i < 5 && (await detachment())?.alive; i++) {
    const turn = await page.evaluate(() => window.__systemUI.state.view.turn);
    await seal();
    await page.waitForFunction(turn => window.__systemUI.state.view.turn > turn, turn);
  }
  const merged = await detachment();
  assert.equal(merged.mergedInto, pathfinder);
  assert.deepEqual(merged.inventory, []);
  assert.equal(await page.evaluate(({ id, name }) => {
    const { state } = window.__systemUI;
    return [...state.markers, ...state.fadedMarkers].some(m => m.id === id) ||
      state.labelBounds.some(l => l.text.includes(name) && l.text.includes("DESTROYED"));
  }, merged), false, "an empty merged shell has no map marker or casualty label");
  assert.equal(await locator(`#ships [data-ship="${detached}"]`).count(), 0);

  await page.goto(`${page.url().split("?")[0]}?preset=drill-nav-regroup-v1`);
  await page.waitForFunction(() => window.__systemUI?.state.view?.preset === "drill-nav-regroup-v1" &&
    window.__systemUI.state.view.turn === 1);
  await findMapObject(page, pathfinder);
  await shipOrder(page, "add-burn");
  await openShipTask(page, "flight");
  for (const [field, value] of [["Heading", "0"], ["Power", "10"], ["Duration", "20"]])
    await locator(`#mapBurn${field}`).fill(value);
  await closeSocket();
  await findMapObject(page, tender);
  await click("#shipRegroup");
  const nextDetached = await split();
  await closeSocket();
  await tag(page, "Continue remaining").waitFor({ timeout: 5000 });
  await click("#continueRemaining");
  await tag(page, "End Turn").waitFor({ timeout: 5000 });
  await seal();
  await locator("#tutorialCard .tutorial-title").filter({ hasText: "3/4" }).waitFor();
  await findMapObject(page, nextDetached);
  const detachedPing = [[nextDetached]];
  const rendezvous = "Orders… → Rendezvous";
  await checkPings(page, [["#shipOrders", rendezvous]], detachedPing);
  await click("#shipOrders");
  await checkPings(page, [['[role="menu"] [data-context-action="rendezvous-orders"]', rendezvous]], detachedPing);
  await page.keyboard.press("Escape");
  await checkPings(page, [["#shipOrders", rendezvous]], detachedPing);
  assert.deepEqual(errors, []);
});

test("Aegis tracks from its shield handle, map-picks a laser fix, and plays recorded deflections", { skip: !chromium, timeout: 65000 }, async t => {
  const logDir = path.resolve(".test-work", `drill-combat-${randomUUID()}`);
  const shots = path.resolve(".test-work", "pass-b-verify");
  await fs.mkdir(shots, { recursive: true });
  const server = createGameServer({ logDir, publicOrigin: "https://play.example.test", basePath: "/play", liveReplay: true });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/play/system.html?preset=drill-shields-weapons-v1`);
  await page.waitForFunction(() => window.__systemUI?.state.view?.preset === "drill-shields-weapons-v1");
  const aegis = await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.name === "Aegis").id);
  await findMapObject(page, aegis);
  await page.locator("#tutorialCard .tutorial-show").click();
  const handle = page.locator('#moduleArcHandles [data-system="shield"][data-arc-control="heading"]');
  await handle.waitFor();
  const box = await handle.boundingBox();
  const contactPoint = () => page.evaluate(() => {
    const { state, transform } = window.__systemUI;
    return transform().point(state.view.contacts.find(c => c.kind === "track"));
  });
  let contact = await contactPoint();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(contact.x, contact.y, { steps: 12 });
  await page.mouse.up();
  await page.waitForFunction(id => window.__systemUI.state.groups.some(g =>
    g.shipIds.includes(id) && g.systems?.shield?.mode === "track" && g.systems.shield.targetId), aegis);
  await openShipTask(page, "shield");
  assert.match(await page.locator("#shieldPointTarget optgroup").first().getAttribute("label"), /enemy contacts/i);
  await page.locator("#closeSocket").click();
  const sync = page.locator("#shipShieldSync");
  const weapons = page.locator("#shipWeapons");
  const before = await sync.boundingBox();
  const wasFree = await weapons.getAttribute("aria-pressed") === "true";
  await weapons.click();
  const after = await sync.boundingBox();
  assert.ok(before && after && Math.abs(before.x - after.x) <= 1 && Math.abs(before.y - after.y) <= 1,
    JSON.stringify({ before, after }));
  if (wasFree) await weapons.click();
  const trackedShield = await page.evaluate(id => window.__systemUI.state.groups.find(g =>
    g.shipIds.includes(id))?.systems.shield, aegis);
  assert.equal(trackedShield.mode, "track");
  assert.equal(await sync.getAttribute("aria-pressed"), "true");
  const syncState = await sync.evaluate((el, id) => {
    const { state } = window.__systemUI;
    return { synced: el.getAttribute("aria-pressed"), draft: state.groups.find(g => g.shipIds.includes(id)) };
  }, aegis);
  assert.equal(syncState.synced, "true", JSON.stringify(syncState));
  assert.deepEqual(syncState.draft.systems.shield, trackedShield);
  assert.equal(syncState.draft.moduleMissions, undefined);
  await page.locator("#shipLaserTarget").click();
  assert.ok(await page.evaluate(() => window.__systemUI.state.laserPicking));
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => window.__systemUI.state.laserPicking), null);
  await page.keyboard.press("d");
  contact = await contactPoint();
  const hit = await page.evaluate(({ x, y }) => {
    const { state } = window.__systemUI;
    return { element: document.elementFromPoint(x, y)?.outerHTML.slice(0, 180),
      markers: state.markers.filter(m => m.kind === "contact" && Math.hypot(m.x - x, m.y - y) < 15)
        .map(m => ({ id: m.id, kind: m.contact.kind, owner: m.contact.ownerId, side: m.contact.side })) };
  }, contact);
  await page.mouse.click(contact.x, contact.y);
  const laser = await page.evaluate(id => window.__systemUI.state.groups.find(g => g.shipIds.includes(id))?.systems?.laser, aegis);
  assert.equal(laser?.mode, "track", JSON.stringify({ hit, laser }));
  await page.locator("#contactBands .band-chip").first().waitFor();
  assert.match(await page.locator("#contactBands").textContent(), /Cross-fix|Active fix|Track/);
  await page.screenshot({ path: path.join(shots, "shields-weapons-map-pick.png") });
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#contactBands").isVisible(), false);
  const ray = await page.evaluate(() => {
    const { state, transform } = window.__systemUI;
    for (const m of state.markers.filter(m => m.kind === "contact" && m.contact.kind === "bearing")) {
      const { contact: c } = m;
      const src = Number.isFinite(c.receiverX) ? { x: c.receiverX, y: c.receiverY, layer: c.layer } :
        state.view.own.find(s => s.id === (c.receiverId ?? c.ownerId));
      if (!src) continue;
      const origin = transform().point(src), heading = c.bearing + state.viewRotation;
      for (const d of [400, 525, 650, 800]) {
        const x = origin.x + d * Math.cos(heading), y = origin.y - d * Math.sin(heading);
        if (document.elementFromPoint(x, y)?.id === "map" &&
            state.markers.every(p => Math.hypot(p.x - x, p.y - y) > p.radius + 10) &&
            state.labelBounds.every(l => x < l.x - 6 || y < l.y - 6 || x > l.x + l.w + 6 || y > l.y + l.h + 6))
          return { x, y };
      }
    }
    return null;
  });
  assert.ok(ray, "a visible bare segment of a bearing ray is available");
  await page.mouse.move(ray.x, ray.y);
  assert.equal(await page.locator("#contactBands").isVisible(), false);
  assert.equal(await page.evaluate(() => window.__systemUI.state.hoverContact), null);
  await page.mouse.move(contact.x + 3, contact.y);
  await page.locator("#contactBands").waitFor();
  await page.mouse.click(100, 710);
  assert.equal(await page.locator("#contactBands").isVisible(), false);
  await page.keyboard.press("+");
  await page.keyboard.press("+");
  const radius = await page.evaluate(() => window.__systemUI.state.camera.radius);
  await page.locator("#continueRemaining").click();
  await page.locator('#roll:not([aria-disabled="true"])').click();
  const pause = page.getByRole("button", { name: "Pause turn playback" });
  await pause.waitFor({ timeout: 20000 });
  await pause.click();
  const { startTime, endTime } = await page.evaluate(() => window.__systemUI.state.view.turnReport);
  for (let time = Math.ceil(startTime); time < endTime; time++) {
    await page.locator("#mapTime").evaluate((rail, value) => {
      rail.value = value;
      rail.dispatchEvent(new Event("input", { bubbles: true }));
    }, time);
    await page.waitForFunction(() => window.__systemUI.state.timeView?.fromReplay);
    if (await page.evaluate(() => window.__systemUI.state.labelBounds.some(row => row.text === "SHIELD"))) break;
  }
  const recorded = await page.evaluate(() => {
    const { state } = window.__systemUI;
    return { radius: state.camera.radius, fromReplay: state.timeView?.fromReplay,
      shield: state.labelBounds.some(row => row.text === "SHIELD"),
      hulls: state.timeView?.own.map(s => s.name) };
  });
  assert.ok(recorded.fromReplay && recorded.shield && recorded.radius < 1000 && recorded.radius <= radius,
    JSON.stringify({ recorded, radius }));
  assert.ok(recorded.hulls.includes("Aegis") && recorded.hulls.includes("Dart"));
  await page.locator("#timeFrame").click();
  const fitted = await page.evaluate(() => window.__systemUI.state.camera.radius);
  assert.ok(fitted >= 250 && fitted <= Math.max(250, recorded.radius), JSON.stringify({ fitted, recorded }));
  await page.mouse.move(100, 710);
  await page.screenshot({ path: path.join(shots, "shields-weapons-combat-playback.png") });
  const evidence = await page.evaluate(() => {
    const { markers, labelBounds } = window.__systemUI.state;
    return labelBounds.filter(l => l.contactId).map(l => {
      const m = markers.find(m => m.kind === "contact" && m.id === l.contactId);
      const dx = Math.max(l.x - l.anchorX, l.anchorX - l.x - l.w, 0);
      const dy = Math.max(l.y - l.anchorY, l.anchorY - l.y - l.h, 0);
      return { text: l.text, distance: Math.hypot(dx, dy), anchor: [l.anchorX, l.anchorY], mark: [m.x, m.y],
        overlaps: labelBounds.some(other => l !== other && l.x < other.x + other.w + 4 && l.x + l.w + 4 > other.x &&
          l.y < other.y + other.h + 2 && l.y + l.h + 2 > other.y) };
    });
  });
  assert.ok(evidence.some(l => /NO RANGE/.test(l.text)), JSON.stringify(evidence));
  assert.ok(evidence.some(l => /cross-fix.*±/i.test(l.text)), JSON.stringify(evidence));
  for (const l of evidence) {
    assert.ok(l.distance >= 40 && !l.overlaps, JSON.stringify(l));
    if (/±/.test(l.text)) assert.deepEqual(l.anchor, l.mark);
  }
  // Model a retained live selection without changing the playback camera exercise above.
  await page.evaluate(id => window.__systemUI.state.selected.add(id).size, aegis);
  await page.locator("#map").focus();
  await page.keyboard.press("End");
  const dialog = page.locator("#tutorialCompleteDialog[open]");
  await dialog.getByRole("heading", { name: "Simulation victory" }).waitFor();
  const inspection = page.locator("#shipInspectionStrip"), status = page.locator("#status");
  assert.equal(await inspection.getAttribute("hidden"), null, "Aegis is still selected underneath the dialog");
  assert.equal(await inspection.isVisible(), false);
  assert.equal(await status.isVisible(), false);
  await dialog.getByRole("button", { name: "Review plot" }).click();
  await dialog.waitFor({ state: "hidden" });
  await inspection.waitFor();
  for (const pill of await inspection.locator(".hw-pill").all())
    assert.ok((await pill.boundingBox()).height >= 28, `${await pill.getAttribute("aria-label")} hit target`);
  assert.match(await page.locator("#phaseReadout").textContent(), /SIMULATION VICTORY · OPPOSING THREAT NEUTRALIZED/);
  for (const action of ["Main menu", "Next simulation", "Restart simulation"])
    assert.equal(await status.getByRole("button", { name: action }).isVisible(), true, action);
  assert.equal(await status.getByRole("link", { name: "Watch replay" }).isVisible(), true);
  assert.deepEqual(errors, []);
});

test("hosted Sensor Localization replays delivered cross-fixes before showing completion", { skip: !chromium, timeout: 65000 }, async t => {
  const logDir = path.resolve(".test-work", `drill-playback-${randomUUID()}`);
  const shots = path.resolve(".test-work", "playback-verify");
  const server = createGameServer({ logDir, publicOrigin: "https://play.example.test", basePath: "/play", liveReplay: true });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  const url = `http://127.0.0.1:${server.address().port}/play/system.html`;
  const dialog = page.locator("#tutorialCompleteDialog");
  const preset = "drill-sensors-v1";
  const settled = async (id, afterMatch = null) => page.waitForFunction(({ id, afterMatch }) => {
    const { state } = window.__systemUI;
    return state.view?.preset === id && state.view.matchId !== afterMatch && !state.busy;
  }, { id, afterMatch });
  const choose = async name => {
    const value = await page.evaluate(name => window.__systemUI.state.view.own.find(ship => ship.name === name).id, name);
    await findMapObject(page, value);
    return value;
  };
  const seal = async () => {
    await page.locator("#continueRemaining").click();
    await page.locator('#roll:not([aria-disabled="true"])').click();
  };
  const passiveBurn = async () => {
    await choose("Scout Beta");
    await shipOrder(page, "add-burn");
    await openShipTask(page, "flight");
    for (const [field, value] of [["mapBurnHeading", "90"], ["mapBurnPower", "80"], ["mapBurnDuration", "35"]]) {
      await page.locator(`#${field}`).fill(value);
      await page.locator(`#${field}`).press("Tab");
    }
    await seal();
  };
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let rolling = false, indexReads = 0, privateChunks = 0;
  page.on("request", req => {
    if (/\/playback\/chunks\/\d+$/.test(req.url()) && /^Bearer /.test(req.headers().authorization || "")) privateChunks++;
  });
  await page.route("**/playback", async route => {
    if (rolling && ++indexReads === 1) {
      const response = await route.fetch();
      const data = await response.json();
      if (data.index) data.index.chunks = data.index.chunks.slice(0, 1);
      return route.fulfill({ response, json: data });
    }
    return route.continue();
  });
  await page.goto(`${url}?preset=${preset}`);
  await settled(preset);
  assert.equal(await page.locator("#timePlay").getAttribute("aria-pressed"), "false", "initial load is not playback");
  const firstMatch = await page.evaluate(() => window.__systemUI.state.view.matchId);
  rolling = true;
  await passiveBurn();
  await page.getByRole("button", { name: "Pause turn playback" }).waitFor({ timeout: 15000 });
  assert.equal(await dialog.isVisible(), false);
  await page.waitForFunction(() => window.__systemUI.state.timeView?.contacts.some(c =>
    c.crossFix?.status === "localized" && c.acquired), null, { timeout: 10000 });
  const acquired = await page.evaluate(() => window.__systemUI.state.timeView.contacts.find(c => c.acquired && c.crossFix?.status === "localized"));
  assert.ok(acquired.firstFixAt >= acquired.deliveredAt && Number.isFinite(acquired.crossFix.baselineKm));
  await page.getByRole("button", { name: "Pause turn playback" }).click();
  const scrub = time => page.locator("#mapTime").evaluate((rail, value) => {
    rail.value = value;
    rail.dispatchEvent(new Event("input", { bubbles: true }));
  }, time);
  await scrub(Math.ceil(acquired.firstFixAt) - 1);
  assert.equal(await page.locator(".time-ticks .fix").count(), 0, "the timeline must not spoil a future range fix");
  assert.ok(await page.evaluate(id => !window.__systemUI.state.timeView.contacts.some(c => c.id === id && c.kind === "track"), acquired.id));
  await scrub(Math.ceil(acquired.firstFixAt + 5));
  const replay = await page.evaluate(id => {
    const { state } = window.__systemUI;
    return { epoch: state.mapEpoch, time: state.view.time, replay: state.timeView.fromReplay,
      contact: state.timeView.contacts.find(c => c.id === id),
      labels: state.labelBounds.filter(row => row.contactId === id),
      duplicate: state.labelBounds.some(row => row.text.startsWith("CROSS-FIX /")) };
  }, acquired.id);
  assert.ok(replay.replay && replay.epoch < replay.time);
  assert.equal(replay.duplicate, false);
  assert.equal(replay.labels.length, 1);
  const [fixLabel] = replay.labels;
  assert.match(fixLabel.text, /^C\S+ · CROSS-FIX ACQUIRED · ±.+ km$/);
  const map = page.locator("#map");
  await page.mouse.move(fixLabel.x + fixLabel.w / 2, fixLabel.y + fixLabel.h / 2);
  await page.waitForFunction(() => /rays.*km baseline/.test(document.querySelector("#map").title));
  assert.ok((await map.getAttribute("title")).includes(acquired.id), "hover resolves the recorded contact by its private ID");
  assert.ok(replay.contact.trail.length >= 2 && replay.contact.trail.every(point => point.time <= replay.epoch));
  assert.ok(replay.contact.trail.some(point => Math.hypot(point.x - replay.contact.x, point.y - replay.contact.y) > 0.1));
  assert.ok(indexReads >= 2 && privateChunks > 0, "retry the saved prefix and load only authenticated own chunks");
  assert.ok(await page.locator(".time-ticks .fix[title^='Cross-fix acquired']").count());
  const { anchorX, anchorY } = fixLabel;
  const radius = await page.evaluate(() => window.__systemUI.state.camera.radius);
  await page.mouse.move(anchorX, anchorY + 18);
  await page.mouse.wheel(0, -350);
  await page.waitForFunction(radius => window.__systemUI.state.camera.radius < radius / 3, radius);
  await page.screenshot({ path: path.join(shots, "mid-turn-crossfix.png"), animations: "disabled" });
  await map.focus();
  await page.keyboard.press("/");
  await page.locator("#quickFind").fill(fixLabel.text.split(" · ")[0]);
  await page.keyboard.press("Enter");
  assert.match(await page.locator("#contactBands").innerText(), /rays.*km baseline/);

  await page.getByRole("button", { name: "Replay turn", exact: true }).click();
  await dialog.waitFor({ timeout: 15000 });
  assert.equal(await page.evaluate(() => window.__systemUI.state.mapEpoch), null);
  assert.equal(await page.locator("[data-drift-rendezvous]").count(), 0, "widening the baseline is intentional");
  assert.doesNotMatch(await page.locator("#error").textContent(), /drifting from/i);
  assert.equal(await dialog.getByRole("heading").textContent(), "Sensor Localization");
  assert.deepEqual(await dialog.getByRole("button").allTextContents(),
    ["Next: Flanking a Cloak", "Replay simulation", "Keep playing", "Main menu"]);
  await page.screenshot({ path: path.join(shots, "tutorial-complete-dialog.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "Replay simulation" }).click();
  await settled(preset, firstMatch);
  await passiveBurn();
  await page.getByRole("button", { name: "Pause turn playback" }).waitFor({ timeout: 15000 });
  await page.locator("#mapTime").press("End");
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Next: Flanking a Cloak" }).press("Enter");
  await settled("drill-flank-cloak-v1");

  const settings = page.locator("#displayDialog");
  const openSettings = async () => {
    await page.locator("#setupOptions > summary").click();
    await page.locator('#setupOptions [data-open-dialog="displayDialog"]').click();
  };
  await openSettings();
  const autoplay = settings.getByRole("checkbox", { name: "Auto-play resolved turns" });
  assert.ok(await autoplay.isChecked());
  await autoplay.uncheck();
  await page.keyboard.press("Escape");
  await page.goto(`${url}?preset=${preset}`);
  await settled(preset);
  await openSettings();
  assert.equal(await autoplay.isChecked(), false);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-system-display")).autoPlayTurns), false);
  await page.keyboard.press("Escape");
  await passiveBurn();
  await dialog.waitFor({ timeout: 15000 });
  assert.equal(await page.locator("#timePlay").getAttribute("aria-pressed"), "false");
  assert.equal(await page.evaluate(() => window.__systemUI.state.mapEpoch), null);
  await dialog.getByRole("button", { name: "Main menu" }).click();
  await page.locator("#intro").waitFor();
  await page.locator('#intro [data-open-dialog="displayDialog"]').click();
  await settings.getByRole("button", { name: "Reset display and shortcuts" }).click();
  assert.ok(await autoplay.isChecked());
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-system-display")).autoPlayTurns), true);
  assert.deepEqual(errors, []);
});

test("Ember Watch launch recovery and post-concession menu stay separate from New game", { skip: !chromium, timeout: 60000 }, async t => {
  const logDir = path.resolve(".test-work", `tutorial-menu-ui-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0);
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const base = `http://127.0.0.1:${server.address().port}`, url = `${base}/system.html`;
  const createRoute = "**/api/system/matches", reloadKey = "cbeams-tutorial-reloaded";
  const menu = page.locator("#setupOptions > summary");
  const setup = page.locator("#scenarioDialog"), error = page.locator("#error");
  const expired = "Your page session expired after a server update or restart. Reload the page and try again.";
  await page.goto(url);
  await page.locator("body.pre-game #intro").waitFor();

  await page.route(createRoute, route => route.fulfill({ status: 503, json: { error: "Try again later." } }), { times: 1 });
  await page.locator("#introTutorial").click();
  await pick(page);
  await error.filter({ hasText: "Ember Watch could not start: Try again later." }).waitFor();
  assert.equal(await setup.isVisible(), false);

  await page.evaluate(() => { window.CBEAMS_BUILD.token = "expired-test-token"; });
  await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
  await page.locator("#newMatch").click();
  await page.locator("#setupError").filter({ hasText: expired }).waitFor();
  assert.equal(await setup.isVisible(), true);
  await page.keyboard.press("Escape");

  const statuses = [];
  page.on("response", response => {
    if (response.url() === `${base}/api/system/matches` && response.request().method() === "POST") statuses.push(response.status());
  });
  await menu.click();
  assert.equal(await page.locator("#menuMain").isVisible(), false);
  await page.locator("#menuTutorial").click();
  await pick(page);
  await page.locator('body[data-phase="deployment"] #tutorialCard').waitFor();
  assert.deepEqual(statuses, [403, 201], "The stale submission is rejected and the fresh page launches exactly once.");
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), reloadKey), null);
  assert.equal(await setup.isVisible(), false);
  assert.equal(await error.isVisible(), false);
  assert.equal(await page.locator("#postMatchActions").isVisible(), false);

  await menu.click();
  await page.getByRole("button", { name: "Main menu", exact: true }).waitFor();
  await page.locator("#openConcession").click();
  await page.locator("#confirmConcession").click();
  const actions = page.locator('body[data-phase="complete"] #postMatchActions');
  await actions.getByRole("button", { name: "Restart simulation" }).waitFor();
  assert.equal(await actions.getByRole("button", { name: "Next simulation" }).isVisible(), false);
  assert.match(await page.locator("#phaseReadout").innerText(), /YOU CONCEDED/);
  const matchId = await page.evaluate(() => JSON.parse(sessionStorage.getItem("cbeams-system-tab-player")).matchId);
  assert.equal(await actions.getByRole("link", { name: "Watch replay" }).getAttribute("href"), `/replays.html?id=${matchId}`);
  const recent = () => page.evaluate(() => localStorage.getItem("cbeams-recent-matches"));
  const recentBefore = await recent();
  assert.ok(recentBefore.includes(matchId));
  await actions.getByRole("button", { name: "Main menu" }).click();
  await page.locator("body.pre-game #intro").waitFor();
  assert.equal(page.url(), url);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("cbeams-system-tab-player")), null);
  assert.equal(await recent(), recentBefore);

  await page.route(createRoute, route => route.fulfill({ status: 403, json: { code: "STALE_SESSION_TOKEN", error: expired } }));
  await page.locator("#introTutorial").click();
  await pick(page);
  await error.filter({ hasText: `Ember Watch could not start: ${expired}` }).waitFor();
  assert.deepEqual(statuses, [403, 201, 403, 403], "A second stale response stops recovery rather than reloading again.");
  assert.equal(page.url(), url);
  assert.equal(await setup.isVisible(), false);
});

test("Ember Watch guides all six milestones at 1920×1080", { skip: !chromium, timeout: 90000 }, async t => {
  const logDir = path.resolve(".test-work", `tutorial-ui-${randomUUID()}`);
  const shots = path.resolve(".test-work", "tutorial-ui-verify");
  let prompt, facet;
  const adjutant = createAdjutantService({ logDir, model: "test-model",
    ttsSynthesizer: () => fs.readFile(path.join(__dirname, "../audio/adjutant/standby.mp3")),
    sessionFactory: async options => {
      const sessionId = randomUUID();
      return { sessionId, async sendAndWait(input) {
        prompt = input.prompt;
        const get = options.tools.find(tool => tool.name === "inspect_situation");
        const result = await get.handler({ facet: "tutorial" }, { sessionId });
        facet = JSON.parse(result.textResultForLlm);
        return { data: { content: "Fit the capture rig to Extractor." } };
      }, async close() {} };
    } });
  const server = createGameServer({ logDir, liveReplay: false, adjutant });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0);
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "no-preference" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", event => { if (event.type() === "error") errors.push(`${event.text()} ${event.location().url}`); });
  await page.addInitScript(() => {
    window.tutorialClips = [];
    window.tutorialPingTimers = [];
    const setTimeout = window.setTimeout;
    window.setTimeout = function (callback, delay, ...args) {
      if (callback?.name === "end" && new Error().stack.includes("at pingControl"))
        window.tutorialPingTimers.push(delay);
      return setTimeout.call(this, callback, delay, ...args);
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.includes("/audio/adjutant/tutorial-")) {
        window.tutorialClips.push(new URL(this.src).pathname.split("/").pop());
        this.playbackRate = 4;
      }
      return play.call(this);
    };
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  await page.goto(`${base}/system.html`);
  assert.equal(await page.locator("#tutorialCard").isVisible(), false);
  const audioRequest = file => page.waitForRequest(req => new URL(req.url()).pathname === `/audio/adjutant/${file}`);
  const manifestRequest = audioRequest("manifest.json");
  const fitRequest = audioRequest(clips["tutorial-fit-deploy"].file);
  await page.locator("#introTutorial").click();
  await pick(page);
  await page.locator('body[data-phase="deployment"] #tutorialCard').waitFor();
  await checkFitPings(page);
  const version = async request => new URL((await request).url()).searchParams.get("v");
  assert.ok(await page.evaluate(() => !!window.CBEAMS_BUILD.id));
  assert.equal(await version(manifestRequest), await page.evaluate(() => window.CBEAMS_BUILD.id));
  assert.equal(await version(fitRequest), clips["tutorial-fit-deploy"].sha256.slice(0, 16));
  assert.match(await page.locator("#budget").textContent(), /122\s*\/\s*125/);
  assert.equal(await page.locator("#fleetBuilder [data-vessel]").count(), 6);
  const dropTag = await tag(page, captureLabel).boundingBox();
  for (const card of await page.locator("#fleetBuilder .ship-cluster").all()) {
    assertNoOverlap(dropTag, await card.boundingBox(), "The Capture cue must leave every ship card visible");
  }
  await page.locator(".tutorial-title").hover();
  await page.locator("#tutorialConditions").waitFor();
  assert.match(await page.locator("#tutorialConditions").innerText(), /Capture rig.*Deployed/s);
  await page.locator("#adjutantLog").getByText(/Drag the highlighted Capture module/).waitFor();
  assert.equal(await page.locator("#adjutantPanel").isVisible(), true);
  await checkDock(page);
  await fs.mkdir(shots, { recursive: true });
  await fs.mkdir(highlightShots, { recursive: true });
  const captureMark = page.locator(".adjutant-control-ping.is-tutorial").filter({ hasText: captureLabel });
  const beaconStyle = () => captureMark.evaluate(mark => {
    const style = getComputedStyle(mark);
    return { animation: style.animationName, ripple: getComputedStyle(mark, "::before").animationName,
      border: style.borderTopColor, glow: style.boxShadow };
  });
  assert.equal((await beaconStyle()).animation, "tutorial-beacon");
  assert.equal((await beaconStyle()).ripple, "tutorial-ripple");
  await page.waitForTimeout(2100);
  await checkFitPings(page);
  assert.deepEqual(await page.evaluate(() => window.tutorialPingTimers), [], "persistent control cues must not schedule an expiry");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const still = await beaconStyle();
  assert.equal(still.animation, "none");
  assert.equal(still.border, "rgb(255, 209, 102)");
  assert.notEqual(still.glow, "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.screenshot({ path: path.join(highlightShots, "tutorial-deploy-pings.png") });
  await page.screenshot({ path: path.resolve(".test-work", "tutorial-live-ping.png"), animations: "disabled" });
  await page.mouse.click(900, 80);
  await page.keyboard.press("z");
  await checkFitPings(page);
  await checkHelp(page, shots);

  await page.locator(capture).click();
  assert.equal(await page.locator("#fleetBuilder [data-vessel]").count(), 6);
  assert.match(await page.locator("#budget").textContent(), /122\s*\/\s*125/);
  await page.locator(extractor).click();
  assert.equal(await page.locator("#fleetBuilder [data-vessel]").count(), 6);
  assert.match(await page.locator("#budget").textContent(), /125\s*\/\s*125/);
  await page.keyboard.press("ControlOrMeta+z");
  await page.locator(extractor).click();
  assert.equal(await tag(page, captureLabel).count(), 0);
  assert.equal(await page.locator(`${extractor}.adjutant-ping-target-tutorial`).count(), 0);
  await page.getByRole("button", { name: "Show me" }).click();
  await checkFitPings(page, "Fit Capture on Extractor");
  const [chat] = await Promise.all([
    page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/adjutant/chat")),
    page.getByRole("button", { name: "Ask Adjutant about this lesson" }).click(),
  ]);
  const context = chat.postDataJSON().uiContext.tutorial;
  assert.deepEqual(context, { version: 1, presetId: Tutorial.PRESET_ID, activeStepId: "fit-deploy",
    observedIds: [], skippedIds: [], blockerCode: "MISSING_CAPTURE_MODULE", evidenceRef: null, coaching: "guided" });
  await page.locator("#adjutantLog").getByText("Fit the capture rig to Extractor.").waitFor();
  assert.match(prompt, /"activeStepId":"fit-deploy"/);
  assert.match(prompt, /drag it from the palette onto a ship cluster.*Space to pick up, Enter to drop/);
  assert.equal(facet.goal, "Fit & Deploy");
  assert.deepEqual(facet.conditions.map(chip => chip.met), [false, false]);
  const transcript = page.locator("#adjutantLog");
  assert.equal(await transcript.locator('article:is([data-role="admiral"], [data-role="adjutant"]) > strong').count(), 0);
  assert.equal(await transcript.locator('article[data-role="admiral"]').getAttribute("aria-label"), "Admiral");
  assert.equal(await transcript.locator('article[data-role="admiral"] p > [role="img"]').getAttribute("aria-label"), "Admiral");
  const message = transcript.locator('article[data-role="adjutant"]').last();
  assert.equal(await message.locator('p > [role="img"]').getAttribute("aria-label"), "Adjutant");
  const textBox = await message.locator("p").boundingBox();
  const replayBox = await message.getByRole("button", { name: "Replay Adjutant transmission" }).boundingBox();
  assert.ok(replayBox.x >= textBox.x + textBox.width && Math.abs(replayBox.y - textBox.y) < 1);

  const rows = transcript.locator(":scope > article");
  const beforeReload = await rows.allTextContents();
  await page.reload();
  await transcript.getByText("Fit the capture rig to Extractor.").waitFor();
  await checkFitPings(page);
  assert.deepEqual(await rows.allTextContents(), beforeReload, "reload restores chat without adding the current coaching clip again");
  assert.deepEqual(await page.evaluate(() => window.tutorialClips), [], "restored coaching is silent");

  await page.locator(capture).focus();
  await page.keyboard.press("Space");
  assert.equal(await captureMark.count(), 0);
  await page.locator(extractor).focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.getElementById("deploy").getAttribute("aria-disabled") !== "true");
  await checkPings(page, [["#deploy", "Deploy fleet"]]);
  for (const selector of [capture, extractor, help]) assert.equal(await page.locator(`${selector}.adjutant-ping-target-tutorial`).count(), 0);
  await page.mouse.move(1300, 520);
  await page.screenshot({ path: path.join(shots, "tutorial-ready-deploy-ping.png"), animations: "disabled" });
  const transitRequest = audioRequest(clips["tutorial-chart-transit"].file);
  await page.locator("#deploy").click();
  await page.locator('body[data-phase="planning"] .tutorial-title').filter({ hasText: "2/6 · Chart a Transit" }).waitFor();
  assert.equal(await page.locator(".tutorial-pips li").first().getAttribute("data-status"), "complete");
  await page.locator("#adjutantLog").getByText(/Fleet deployed\. The target site/).waitFor();
  await page.waitForFunction(() => window.tutorialClips.includes("tutorial-chart-transit.mp3"), null, { timeout: 20000 });
  assert.equal(await version(transitRequest), clips["tutorial-chart-transit"].sha256.slice(0, 16));
  assert.equal(await page.locator("#adjutantPanel").isVisible(), true);
  await page.mouse.move(1300, 520);
  await checkDock(page);
  const badge = page.locator("#openLayerDetails"), popover = page.locator("#fleetPopover");
  assert.equal(await popover.isVisible(), false);
  await badge.click();
  await popover.waitFor();
  const network = popover.locator("[data-fleet-network]").first();
  const memberIds = await page.evaluate(() => {
    const ships = window.__systemUI.state.view.own.filter(s => s.alive && s.layer === 2);
    return ships.filter(s => s.contactPictureOwnerId === ships[0].contactPictureOwnerId).map(s => s.id);
  });
  assert.ok(memberIds.length > 1, "the deployed tutorial fleet has a shared delivered contact picture");
  const members = popover.locator(".fleet-network-members").first();
  assert.deepEqual(await members.locator("[data-fleet-ship]").evaluateAll(els => els.map(el => el.dataset.fleetShip)), memberIds);
  assert.match(await popover.locator("h3").first().textContent(), /^L2$/);
  await page.mouse.move(1300, 520);
  await page.screenshot({ path: path.join(shots, "fleet-popover.png"), animations: "disabled" });
  const toggle = popover.locator("[data-fleet-collapse]").first();
  await toggle.click(); assert.equal(await members.isVisible(), false);
  await toggle.click(); assert.equal(await members.isVisible(), true);
  const activeSelection = () => page.evaluate(() => [...window.__systemUI.state.selected]);
  await network.click({ modifiers: ["Shift"] });
  assert.equal(await popover.isVisible(), true);
  assert.deepEqual(await activeSelection(), memberIds);
  await page.keyboard.press("Escape");
  assert.equal(await popover.isVisible(), false);
  assert.deepEqual(await activeSelection(), memberIds);
  await badge.click(); await network.click();
  assert.equal(await popover.isVisible(), false);
  assert.deepEqual(await activeSelection(), memberIds);
  assert.equal(await activeLayer(page), "2");
  assert.ok(await page.evaluate(ids => {
    const ui = window.__systemUI, t = ui.transform();
    return ids.every(id => {
      const { x, y } = t.point(ui.state.view.own.find(ship => ship.id === id));
      return x > 40 && x < t.width - 40 && y > 40 && y < t.height - 90;
    });
  }, memberIds), "the fleet fits on the map");
  const ship = members.locator("[data-fleet-ship]").nth(1);
  await badge.click();
  const shipId = await ship.getAttribute("data-fleet-ship");
  await ship.click();
  assert.deepEqual(await activeSelection(), [shipId]);
  assert.equal(await popover.isVisible(), false);
  const focusedHull = await page.evaluate(id => {
    const ui = window.__systemUI, s = ui.state, row = s.view.own.find(ship => ship.id === id);
    const t = ui.transform(), { x, y } = t.point(row);
    return { picked: s.picked, radius: s.camera.radius, layer: s.layer, expectedLayer: row.layer,
      x: x / t.width, y: y / t.height };
  }, shipId);
  assert.ok(focusedHull.picked === shipId && focusedHull.radius < 5000 && focusedHull.layer === focusedHull.expectedLayer &&
    Math.abs(focusedHull.x - .5) < .2 && Math.abs(focusedHull.y - .5) < .2, JSON.stringify(focusedHull));
  await badge.click(); await page.mouse.click(1300, 520);
  assert.equal(await popover.isVisible(), false);
  assert.deepEqual(await activeSelection(), [shipId], "clicking outside My Ships does not deselect the hull");
  await clearMapSelection(page);
  await checkPlanningPings(page, shots);
  assert.deepEqual(errors, []);

  const boot = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await boot.goto(`${base}/system.html?preset=${Tutorial.PRESET_ID}`);
  await boot.locator('body[data-phase="deployment"] #tutorialCard').waitFor();
  await boot.reload();
  await boot.locator('body[data-phase="deployment"] #tutorialCard').waitFor();
  assert.equal(new URL(boot.url()).searchParams.has("preset"), false);
  await tag(boot, captureLabel).waitFor();
  await boot.getByRole("button", { name: "Tutorial options" }).click();
  await boot.getByRole("button", { name: "Quiet coaching" }).click();
  await tags(boot).first().waitFor({ state: "detached" });
  await boot.getByRole("button", { name: "Show me" }).click();
  await checkFitPings(boot);
  await boot.locator(extractor).click();
  await boot.locator(capture).click();
  await boot.waitForFunction(() => document.getElementById("deploy").getAttribute("aria-disabled") !== "true");
  await boot.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await tags(boot).count(), 0, "quiet coaching must not auto-ping the deploy substep");
  await boot.getByRole("button", { name: "Show me" }).click();
  await boot.locator("#deploy.adjutant-ping-target").waitFor();
  assert.deepEqual(await tags(boot).allTextContents(), ["Deploy fleet"]);
});
