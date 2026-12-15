"use strict";
const { findMapObject, openShipTask, openMapContext } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { createGameServer } = require("../game-server.cjs"), UI = require("../tactical-ui.js");
const { launch } = require("./helpers/browser.cjs"), { createContext } = require("./ux/helpers.cjs");
const { openMatch, deploy } = require("./ux/scenarios/common.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

test("range advice distinguishes a delivered bearing from zero bearings or aging tracks", () => {
  const read = blocker => UI.fireControlReadout({ blocker }).text;
  for (const [bearings, tracks] of [[0, 0], [0, 2], [1, 0]]) {
    const summary = `No fresh ranged track on this hull: ${bearings} bearing-only and ${tracks} stale/aging track hypotheses.`;
    assert.equal(read({ reason: "no-fresh-ranged-track", summary }), `Blocker · ${summary}`);
  }
  assert.match(read({ reason: "bearing-only-no-range", contactId: "contact-a-1-2",
    summary: "contact-a-1-2 is bearing-only (passive bearing 0.1 rad from a-1 at t=125)." }),
  /bearing-only signal \(6°\) · 0h 2m 5s — cue active sensor or triangulate/);
});

test("Relic Run bugbash: history, awaiting orders, routes, headings, tasking, and execution evidence", {
  skip: !chromium, timeout: 90000,
}, async t => {
  const dir = path.resolve(".test-work", `bugbash-ux-${randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); }
    finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const c = createContext(page, url, dir, "bugbash", { slow: 0 });
  c.url = url; c.setupBudget = 75;
  await openMatch(c);

  const style = id => page.locator(id).evaluate(el => {
    const { color, borderColor, backgroundColor, opacity } = getComputedStyle(el);
    return { color, borderColor, backgroundColor, opacity, glow: getComputedStyle(el.querySelector(".glyph")).filter };
  });
  const redo = page.locator("#redoFleet");
  assert.equal(await redo.getAttribute("aria-disabled"), "true");
  const disabled = await style("#undoFleet");
  assert.equal(disabled.opacity, "0.45");
  assert.equal(disabled.glow, "none");
  await redo.hover();
  assert.deepEqual(await style("#redoFleet"), disabled, "hover does not light a disabled redo");
  await redo.evaluate(el => { el.removeAttribute("aria-disabled"); el.disabled = true; });
  assert.deepEqual(await style("#redoFleet"), disabled, "native disabled and aria-disabled use the same style");
  await redo.evaluate(el => { el.disabled = false; el.setAttribute("aria-disabled", "true"); });
  await deploy(c);
  assert.equal(await page.locator("#undoTarget").getAttribute("aria-disabled"), "true");
  assert.deepEqual(await style("#undoTarget"), disabled, "planning history uses the same unavailable style");
  assert.equal((await page.locator("#undoTarget").boundingBox()).width, 30);

  const { activeId, idleId, bodyId } = await page.evaluate(() => {
    const { state: { view }, render } = window.__systemUI;
    const active = view.own.find(s => s.modules.sensor && s.modules.drive);
    const idle = view.own.find(s => s !== active);
    const gate = view.gateways.find(g => g.layer === active.layer && g.toLayer < g.layer);
    active.flight = { mode: "translate", nodeId: gate.id, toLayer: gate.toLayer };
    active.flightProgress = { status: "active" };
    idle.flight = { mode: "coast" }; idle.flightProgress = { status: "idle-coasting" };
    render();
    return { activeId: active.id, idleId: idle.id, bodyId: view.publicRelicSites[0].bodyId };
  });
  await page.locator("#awaitingRosterToggle").click();
  const status = id => page.locator(`[data-awaiting-ship="${id}"] .awaiting-reason`).textContent();
  assert.equal(await status(activeId), "standing orders");
  assert.equal(await status(idleId), "no orders");
  await page.evaluate(id => {
    const { state, render } = window.__systemUI;
    const ship = state.view.own.find(s => s.id === id);
    ship.flight = { mode: "burn", startedAt: state.view.time - 20, duration: 10, heading: 0 };
    ship.flightProgress = { status: "complete" }; render();
  }, activeId);
  assert.equal(await status(activeId), "no orders", "completed burns are idle even when the roster stays open");
  await page.keyboard.press("Escape");

  await findMapObject(page, activeId);
  await openShipTask(page, "flight");
  await findMapObject(page, bodyId);
  if (!await page.locator("#publicRoutes").evaluate(el => el.open)) await page.locator("#publicRoutes > summary").click();
  const routes = page.locator("#routeEstimates"), third = routes.locator("li").nth(2).getByRole("button");
  assert.match(await page.textContent("#publicRoutesTitle"), /Est\. routes \(24\)/);
  assert.ok(await routes.evaluate(el => el.scrollHeight > el.clientHeight));
  assert.equal(await routes.evaluate(el => getComputedStyle(el).scrollbarWidth), "thin");
  await page.getByText("Scroll to browse routes", { exact: true }).waitFor({ state: "visible" });
  await third.scrollIntoViewIfNeeded();
  assert.ok(await third.evaluate(el => {
    const r = el.getBoundingClientRect(), clip = el.closest("ol").getBoundingClientRect();
    return r.top >= clip.top && r.bottom <= clip.bottom && r.right <= clip.right;
  }), "the third route is fully readable after scrolling");
  const node = await third.getAttribute("data-route-node");
  const routeName = (await third.locator("span").textContent()).split(" → ")[0];
  assert.match(routeName, /Gateway L1↔L2 · sector \d+ · (inner|middle|outer)/);
  await third.click();
  assert.deepEqual(await page.evaluate(() => {
    const { state } = window.__systemUI;
    return { picked: state.picked, groups: state.groups.length };
  }), { picked: node, groups: 0 });
  await openMapContext(page, node, "gateway");
  await page.locator('[data-context-action="transit"]').waitFor({ state: "visible" });
  await page.keyboard.press("Escape");

  await findMapObject(page, idleId);
  await openShipTask(page, "captain");
  await page.locator("#openCaptainProgram").click();
  const tasking = page.getByRole("textbox", { name: "Tasking JSON" });
  assert.equal(await tasking.inputValue(), "");
  const { placeholder, fieldColor, hintColor } = await tasking.evaluate(el => ({
    placeholder: el.placeholder, fieldColor: getComputedStyle(el).color, hintColor: getComputedStyle(el, "::placeholder").color,
  }));
  assert.match(placeholder, /"moduleId"/);
  assert.doesNotMatch(placeholder, /a-\d+:/);
  assert.notEqual(hintColor, fieldColor);
  await page.getByRole("dialog", { name: /Captain program/ }).getByRole("button", { name: "Close", exact: true }).click();

  await findMapObject(page, activeId);
  await page.locator("#fitSelection").click();
  const aim = page.locator('#moduleArcHandles [data-system="sensor"][data-arc-control="heading"]').first();
  for (const [deg, expected] of [[363.8, "3.8°"], [-3.8, "356.2°"], [359.98, "0.0°"]]) {
    await page.evaluate(({ activeId, deg }) => {
      const { state, draw } = window.__systemUI;
      const ship = state.view.own.find(s => s.id === activeId);
      ship.systems.sensor = { ...ship.systems.sensor, groups: [], mode: "fixed", heading: deg * Math.PI / 180 };
      for (const module of ship.inventory) if (module.type === "sensor") module.mission = null;
      draw();
    }, { activeId, deg });
    assert.ok((await aim.getAttribute("aria-label")).endsWith(` · ${expected}`));
  }

  await page.evaluate(() => {
    const { state: { view }, render } = window.__systemUI;
    view.contacts = [];
    view.turnReport = { startTime: 0, endTime: 60, counts: { "combat-fire": 1 }, notices: [],
      ships: Object.fromEntries(view.own.map(s => [s.id, { fireControl: { targets: [] } }])) };
    const armed = view.own.find(s => s.modules.laser);
    view.turnReport.ships[armed.id].fireControl.targets.push({
      contactId: "trk-aged-out", evaluated: 1, eligible: 1, pulsesEmitted: 1, evidenceEpoch: 0, at: 1, withheld: {},
    });
    render();
  });
  assert.match(await page.textContent("#contactList"), /No delivered contacts/);
  const execution = await page.textContent("#turnReport");
  assert.match(execution, /Track Aged-out · 1 pulses/);
  assert.doesNotMatch(execution, /bearing-only signal|cue active sensor|No fresh ranged track/);
  assert.deepEqual(errors, []);
});
