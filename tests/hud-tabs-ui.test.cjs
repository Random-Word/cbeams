"use strict";
const { findMapObject, openShipTask, shipOrder } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), T = require("../tutorial-scenario.js");
const { launch, diagnostics } = require("./helpers/browser.cjs");
const fonts = require("./ux/font-route.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const ready = page => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy);
const work = path.resolve(".test-work/hud-tabs-verify");
const viewport = { width: 1920, height: 1080 }, base = "http://hud-tabs.test";

async function fixture(t, { tutorial = false } = {}) {
  const browser = await launch({ chromium }, { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
  const config = T.SCENARIO_CONFIG, w = S.create(config.seed, config.budget, config);
  for (const side of ["a", "b"]) {
    const plan = T.SUGGESTED_FLEET({ side, plan: S.initialPlan(side, w.entryBearings[side], w.arrival) });
    plan.ships[0].modules.capture = 1;
    S.deploy(w, side, plan);
  }
  const ember = w.bodies.find(b => b.name === "Ember"), pose = S.bodyPose(w.bodies, ember.id, 0);
  const ships = w.ships.filter(s => s.side === "a");
  ships.forEach((s, i) => Object.assign(s, { layer: tutorial ? 0 : 2,
    x: tutorial ? pose.x + ember.radius + 1200 + i * 500 : 1000 + i * 350,
    y: tutorial ? pose.y + i * 340 : 800 - i * 500, vx: tutorial ? pose.vx : 0, vy: tutorial ? pose.vy : 0 }));
  const errors = [], previews = [];
  let previewGate;
  page.on("pageerror", e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route(`${base}/**`, async route => {
    if (await fonts(route)) return;
    const pathname = new URL(route.request().url()).pathname;
    if (!pathname.startsWith("/api/")) {
      try {
        let body = await fs.readFile(path.join(__dirname, "..", path.basename(pathname)));
        if (pathname === "/system.html") body = body.toString().replace('<script src="system.js">',
          '<script>window.CBEAMS_BUILD={id:"fixture"};</script><script src="system.js">');
        return route.fulfill({ contentType: pathname.endsWith(".js") ? "text/javascript" :
          pathname.endsWith(".css") ? "text/css" : "text/html", body });
      } catch { return route.fulfill({ status: 404 }); }
    }
    if (pathname.endsWith("/preview")) {
      try {
        const { command, horizon } = route.request().postDataJSON();
        previews.push({ command, horizon });
        if (previewGate?.predicate(command)) await previewGate.released;
        return route.fulfill({ json: S.preview(w, "a", command, { horizon }) });
      } catch (e) { return route.fulfill({ status: 400, json: { error: e.message, issues: e.issues } }); }
    }
    if (pathname.includes("/adjutant/status")) return route.fulfill({ json: { available: true, ttsAvailable: false } });
    if (pathname.includes("/adjutant") || pathname.includes("/audio")) return route.fulfill({ status: 204 });
    return route.fulfill({ json: { ...S.observe(w, "a"), matchId: "hud-tabs-fixture", submitted: false, voiceAvailable: true,
      ...(tutorial ? { preset: T.PRESET_ID } : {}) } });
  });
  await page.addInitScript(player => {
    sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player));
    localStorage.setItem("cbeams-adjutant-prefs", JSON.stringify({ autoSpeak: false }));
    const proto = CanvasRenderingContext2D.prototype, clear = proto.clearRect, fill = proto.fillText;
    proto.clearRect = function (...args) {
      if (this.canvas.id === "map") window.hudLabels = [];
      return clear.apply(this, args);
    };
    proto.fillText = function (text, ...args) {
      if (this.canvas.id === "map") window.hudLabels?.push(text);
      return fill.call(this, text, ...args);
    };
  }, { matchId: "hud-tabs-fixture", side: "a", token: "fixture", url: base });
  await page.goto(`${base}/system.html`);
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
  await page.evaluate(({ ids, pose, tutorial }) => {
    const ui = window.__systemUI;
    ui.state.layer = tutorial ? 0 : 2; ui.state.selected = new Set(ids);
    ui.state.camera = tutorial ? { x: pose.x + 800, y: pose.y + 250, radius: 7800 } : { x: 6000, y: 1200, radius: 13500 };
    ui.loadSelection(); ui.render();
  }, { ids: ships.map(s => s.id), pose, tutorial });
  return { page, ships, pose, previews, holdPreview(predicate) {
    let release;
    previewGate = { predicate, released: new Promise(resolve => { release = resolve; }) };
    return () => { release(); previewGate = null; };
  } };
}
const mapPoint = (page, p) => page.evaluate(p => {
  const r = document.querySelector("#map").getBoundingClientRect(), q = window.__systemUI.transform().point(p);
  return { x: r.left + q.x, y: r.top + q.y };
}, p);
async function chooseAt(page, point, name) {
  await page.mouse.click(point.x, point.y, { button: "right" });
  await page.getByRole("menuitem", { name: new RegExp(`^${name}(?:\\s|$)`) }).first().click({ timeout: 5000 });
}

test("six Ember flights stay intact across command tabs, fit the dock, and share map labels", { skip: !chromium, timeout: 90000 }, async t => {
  const { page, ships, pose, previews, holdPreview } = await fixture(t, { tutorial: true });
  await fs.mkdir(work, { recursive: true });
  const emberId = await page.evaluate(() => window.__systemUI.state.view.bodies.find(body => body.name === "Ember").id);
  await shipOrder(page, "orbit-orders");
  await findMapObject(page, emberId);
  await ready(page);
  await openShipTask(page, "flight");
  const release = holdPreview(command => command.groups.some(group => group.flight?.legs?.length === 2));
  try {
    await page.click("#addCoast");
    await page.waitForFunction(() => document.getElementById("roll").textContent === "Plotting…");
    assert.match(await page.getAttribute("#roll", "data-tip"), /Computing trajectory forecast/);
  } finally { release(); }
  await ready(page);
  const flightState = () => page.evaluate(() => {
    const s = window.__systemUI.state;
    return { plot: { index: s.plot.index, legs: s.plot.legs, ids: s.plot.shipIds }, flights: s.groups.map(g => [g.shipIds[0], g.flight]).sort() };
  });
  const original = await flightState();
  assert.deepEqual(original.plot.legs.map(l => l.mode), ["orbit", "coast"]);
  assert.equal(original.flights.length, 6);
  const panelState = async task => {
    assert.equal(await page.locator("#planning").getAttribute("data-task"), task);
    assert.equal(await page.locator("#planning [data-socket-panel]:visible").count(), 1);
    assert.deepEqual(await flightState(), original);
    assert.ok(await page.evaluate(() => window.__systemUI.state.layerDrawing.paths.some(p => p.state === "draft")));
  };
  await openShipTask(page, "sensor"); await panelState("sensor");
  const active = /Use active sensors/.test(await page.locator("#shipSensor").getAttribute("aria-label"));
  const eligible = ships.filter(s => s.inventory.some(m => m.type === "sensor" && m.hp > 0)).map(s => s.id).sort();
  const sensorOrders = () => page.evaluate(active => window.__systemUI.state.groups
    .filter(g => g.systems?.sensor?.active === active).flatMap(g => g.shipIds).sort(), active);
  await page.click("#shipSensor"); await ready(page);
  await panelState("sensor");
  assert.deepEqual(await sensorOrders(), eligible);
  await page.evaluate(pose => {
    const ui = window.__systemUI;
    ui.state.camera = { x: pose.x + 800, y: pose.y + 250, radius: 7700 };
    ui.draw();
  }, pose);
  await page.mouse.move(1100, 100); await page.screenshot({ path: path.join(work, "systems-tab-during-plot.png") });
  await openShipTask(page, "captain"); await panelState("captain");
  await page.selectOption("#captainPosture", "hold"); await ready(page);
  assert.ok(await page.evaluate(() => window.__systemUI.state.groups.every(g => g.captain?.mode === "hold")));
  assert.deepEqual(await sensorOrders(), eligible);
  await page.click("#clearCaptainOrder"); await ready(page);
  await panelState("captain");
  assert.equal(await page.locator("#shipRegroup").getAttribute("aria-disabled"), "true");
  await openShipTask(page, "flight"); await panelState("flight");
  assert.equal(await page.locator("#flightLegs [data-leg]").count(), 2);

  if (!await page.isVisible("#adjutantPanel")) await page.click("#adjutantToggle");
  await page.locator("#tutorialCard").waitFor();
  const obscured = () => page.evaluate(() => {
    const r = document.querySelector(".planner").getBoundingClientRect();
    return ["adjutantDock", "adjutantPanel", "tutorialCard"].filter(id => {
      const b = document.getElementById(id).getBoundingClientRect();
      return r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top;
    });
  });
  await page.waitForFunction(() => parseFloat(document.body.style.getPropertyValue("--hud-left-bottom")) > 100);
  assert.deepEqual(await obscured(), [], "planner clears the open Adjutant and Tutorial");
  await page.mouse.move(1150, 115);
  const { labels, ghosts } = await page.evaluate(() => {
    window.__systemUI.draw();
    return { labels: window.hudLabels, ghosts: window.__systemUI.state.bodyGhosts };
  });
  const arrivalLabels = labels.filter(label => /^Ember · .* arrivals/.test(label));
  await page.screenshot({ path: path.join(work, "multi-ship-ember-clean.png") });
  assert.equal(arrivalLabels.length, 1, JSON.stringify({ labels, ghosts }));
  assert.match(arrivalLabels[0], /^Ember · 6 arrivals \(\+.*–\+.*\)$/);
  assert.ok(!labels.some(label => /Ember @/.test(label)));
  assert.match(await page.textContent("#captureApproachPreview"), /Orbit Ember · ≤160 km · 6 hulls/);
  assert.doesNotMatch(await page.textContent("#captureApproachPreview"), /residual|Δv|a-drill/);
  assert.equal(await page.isVisible("#captureApproachDetails"), false);
  assert.equal(await page.locator(".tutorial-ask > svg").count(), 1);
  assert.ok(await page.locator(".tutorial-title").evaluate(title => {
    const pips = title.nextElementSibling;
    return title.scrollWidth <= title.clientWidth &&
      pips.getBoundingClientRect().left - title.getBoundingClientRect().right >= 4;
  }), "the entire lesson title fits clear of the progress pips");
  const [help, menu] = await Promise.all([
    page.locator(".corner-controls > .icon-button").boundingBox(),
    page.locator(".corner-controls summary[data-menu-icon]").boundingBox()
  ]);
  assert.deepEqual([help.y, help.width, help.height], [menu.y, 30, 30]);
  assert.deepEqual([menu.width, menu.height], [30, 30]);
  assert.match(await page.textContent("#scale"), /^[\d,.]+ km$/);
  assert.equal(await page.getByRole("button", { name: "All ships addressed", exact: true }).count(), 1);
  assert.equal(await page.getAttribute("#awaitingOrders", "data-tip"), "All ships addressed");

  await page.evaluate(position => {
    const ui = window.__systemUI, s = ui.state;
    s.exitMarkers = [...s.selected].map((id, i) => ({ ...position, x: position.x + 4300 + i * 8, y: position.y + 2400,
      layer: 0, fromLayer: 1, shipIds: [id] }));
    ui.draw();
  }, pose);
  assert.deepEqual(await page.evaluate(() => window.hudLabels.filter(text => text.startsWith("L1 →"))), ["L1 → ×6"]);
  await findMapObject(page, ships[1].id);
  await page.click("#shipWeapons"); await ready(page);
  const laser = await page.evaluate(id => window.__systemUI.state.groups.find(g => g.shipIds.includes(id)), ships[1].id);
  assert.equal(laser.systems.laser.enabled, false);
  assert.deepEqual(laser.flight, original.flights[1][1]);
  const captainProgram = async () => {
    await openShipTask(page, "captain");
    await page.click("#openCaptainProgram");
  };
  await captainProgram();
  const tasking = JSON.parse(await page.inputValue("#advanced"));
  const previewCount = previews.length;
  await page.fill("#advanced", "{");
  assert.equal(await page.locator("#advanced").getAttribute("aria-invalid"), "true");
  assert.equal(previews.length, previewCount, "malformed tasking never reaches /preview");
  await page.keyboard.press("Escape");
  await page.click("#shipSensor"); await ready(page);
  await captainProgram();
  await page.fill("#advanced", JSON.stringify(tasking));
  await ready(page);
  assert.notEqual(await page.locator("#advanced").getAttribute("aria-invalid"), "true");
  assert.deepEqual(JSON.parse(await page.inputValue("#advanced")).laser, tasking.laser);
  assert.ok(previews.length > previewCount, "unrelated sensor edits still reach /preview");
  assert.equal(await page.getAttribute("#roll", "aria-disabled"), "false");
  assert.equal(await page.isVisible("#awaitingOrders"), true);
  assert.deepEqual(await page.evaluate(id => window.__systemUI.state.groups.find(g => g.shipIds.includes(id)).flight, ships[1].id), laser.flight);
});

test("Adjutant suppresses duplicate sends and reports proxy errors without moving the dock", { skip: !chromium }, async t => {
  const { page } = await fixture(t, { tutorial: true });
  await page.locator('#adjutantStatus[data-online=true]').waitFor();
  let release, requests = 0, status = 502;
  const pending = new Promise(resolve => { release = resolve; });
  t.after(release);
  await page.route("**/adjutant/chat", async route => {
    requests++;
    await pending;
    await route.fulfill({ status, contentType: "text/html", body: "<html>proxy failure</html>" });
  });
  const send = '#adjutantComposer [type="submit"]', reset = "#adjutantReset", ask = ".tutorial-ask";
  await page.fill("#adjutantInput", "Review the route");
  await page.click(send);
  await page.locator("#adjutantDock[data-busy=true]").waitFor();
  for (const selector of [send, reset, ask]) {
    assert.equal(await page.getAttribute(selector, "aria-disabled"), "true");
    assert.equal(await page.getAttribute(selector, "data-tip"), "Adjutant is replying…");
  }
  await page.evaluate(selectors => {
    document.getElementById("adjutantInput").value = "Do not send twice";
    for (const selector of selectors) document.querySelector(selector).click();
  }, [send, reset, reset, ask]);
  assert.equal(await page.isVisible("#adjutantNotice"), false);
  await page.click("#adjutantCollapse"); await page.click("#adjutantToggle");
  const geometry = () => page.locator("#adjutantDock").evaluate(el => {
    const { left, bottom, width } = el.getBoundingClientRect();
    return { left, bottom, width };
  });
  const before = await geometry();
  release();
  await page.locator("#adjutantLog .adjutant-error-card").getByRole("heading", { name: "Comms interrupted" }).waitFor();
  assert.equal(await page.isVisible("#adjutantNotice"), false);
  assert.deepEqual(await geometry(), before);
  assert.equal(requests, 1);
  for (const selector of [send, reset, ask]) assert.equal(await page.getAttribute(selector, "aria-disabled"), "false");
  status = 401;
  await page.click(send);
  await page.locator("#adjutantLog .adjutant-error-card").getByRole("heading", { name: "Session expired" }).waitFor();
  assert.equal(requests, 2);
});

test("friendly context stages actual station orders for escorts, leaving the lead's flight alone", { skip: !chromium }, async t => {
  const { page, ships, previews } = await fixture(t);
  const [lead, ...escorts] = ships;
  await chooseAt(page, await mapPoint(page, lead), "Escort / Hold formation");
  await ready(page);
  const draft = previews.at(-1).command;
  assert.deepEqual(draft.groups.map(g => g.shipIds[0]).sort(), escorts.map(s => s.id).sort());
  assert.ok(draft.groups.every(g => g.flight.mode === "station" && g.flight.shipId === lead.id));
  assert.equal(new Set(draft.groups.map(g => JSON.stringify(g.flight.offset))).size, 5);
  assert.equal(await page.evaluate(() => window.__systemUI.state.draftError), null);
  await page.click("#continueRemaining");
  assert.equal(await page.getAttribute("#roll", "aria-disabled"), "false");
});

test("Fractional approach and invalid precision stay local to the Form up editor", { skip: !chromium, timeout: 90000 }, async t => {
  const { page, previews } = await fixture(t);
  const problems = diagnostics(page);
  const point = await mapPoint(page, { x: 14000.25, y: 2400.125, layer: 2 });
  await chooseAt(page, point, "Meet / Form here"); await ready(page);
  await page.click("#formationPrecision > summary");
  assert.ok(await page.locator("#formationBearing").evaluate(el => el.validity.valid && !Number.isInteger(el.valueAsNumber)));
  assert.equal(await page.inputValue("#formationTimeout"), "21600");
  assert.match(await page.textContent("#formationSummary"), /slowest/);
  assert.equal(await page.locator("#formationMembers span").count(), 12);
  assert.ok(previews.some(row => row.command.groups.length === 6 &&
    row.command.groups.every(g => g.flight?.legs?.[0]?.mode === "formation")));
  const timeout = page.locator("#formationTimeout");
  await timeout.fill("3");
  assert.equal(await timeout.getAttribute("aria-invalid"), "true");
  assert.match(await page.textContent("#formationSummary"), /Timeout.*enter 5/);
  assert.equal(await page.getAttribute("#roll", "aria-disabled"), "false");
  await timeout.blur();
  assert.notEqual(await timeout.getAttribute("aria-invalid"), "true");
  assert.equal(await timeout.inputValue(), "21600");
  await page.mouse.click(100, 550);
  assert.equal(await page.evaluate(() => window.__systemUI.state.selected.size), 6);
  assert.equal(await page.isVisible("#formationEditor"), true);
  await page.click("#closeSocket");
  await openShipTask(page, "flight");
  assert.match(await page.textContent("#flightLegs"), /1.*Form up/);
  assert.equal(await page.getAttribute("#roll", "aria-disabled"), "false");
  await shipOrder(page, "formation");
  assert.equal(await timeout.inputValue(), "21600");
  assert.deepEqual(problems, []);
});

test("Form up previews abort on replacement, clear orders, and the next boundary", { skip: !chromium, timeout: 90000 }, async t => {
  const { page, holdPreview } = await fixture(t);
  const problems = diagnostics(page);
  const point = await mapPoint(page, { x: 14000.25, y: 2400.125, layer: 2 });
  const stage = () => chooseAt(page, point, "Meet / Form here");
  const spacing = value => command => command.groups.some(g =>
    g.flight?.legs?.some(leg => leg.mode === "formation" && leg.spacing === value));
  const edit = async value => {
    const field = page.locator("#formationSpacing");
    await field.fill(String(value)); await field.blur();
  };
  async function abortPending(value, start, invalidate) {
    const release = holdPreview(spacing(value));
    const matches = request => request.url().endsWith("/preview") && spacing(value)(request.postDataJSON().command);
    try {
      await Promise.all([page.waitForRequest(matches), start()]);
      const [aborted] = await Promise.all([page.waitForEvent("requestfailed", matches), invalidate()]);
      assert.match(aborted.failure().errorText, /abort/i);
    } finally { release(); }
    await ready(page);
    assert.equal(await page.evaluate(() => window.__systemUI.state.draftError), null);
  }
  await stage(); await ready(page);
  await abortPending(600, () => edit(600), () => edit(650));
  assert.equal(await page.inputValue("#formationSpacing"), "650");
  await abortPending(700, () => edit(700), () => page.click("#clearOrders"));
  assert.equal(await page.isVisible("#formationEditor"), false);
  const nextPoint = await mapPoint(page, { x: 14000.25, y: 2400.125, layer: 2 });
  await abortPending(700, () => chooseAt(page, nextPoint, "Meet / Form here"), () => page.evaluate(() => {
    const ui = window.__systemUI;
    ui.accept({ ...ui.state.view, turn: ui.state.view.turn + 1 });
  }));
  assert.equal(await page.isVisible("#formationEditor"), false);
  assert.deepEqual(problems, []);
});

test("a newly tagged HUD obstacle participates in the shared viewport and edge layout", { skip: !chromium }, async t => {
  const { page } = await fixture(t);
  const result = await page.evaluate(async () => {
    const el = document.createElement("div");
    el.dataset.hudObstacle = ""; el.dataset.hudEdge = "left-bottom";
    el.style.cssText = "position:fixed; bottom:0; left:0; width:140px; height:430px";
    document.body.append(el);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const r = TacticalUI.hudObstacles().find(r => r.element === el), safe = TacticalUI.safeViewportRect();
    const result = { registered: !!r, excluded: !TacticalUI.hudObstacles([el]).some(r => r.element === el),
      clear: safe.left >= r.right || safe.right <= r.left || safe.top >= r.bottom || safe.bottom <= r.top,
      budget: document.body.style.getPropertyValue("--hud-left-bottom"),
      gap: el.getBoundingClientRect().top - document.querySelector(".planner").getBoundingClientRect().bottom };
    el.remove();
    return result;
  });
  assert.deepEqual({ ...result, gap: result.gap >= 15 }, { registered: true, excluded: true, clear: true, budget: "430px", gap: true },
    JSON.stringify(await page.locator('[data-hud-edge]').evaluateAll(els => els.map(el => [el.id, el.getBoundingClientRect().toJSON()]))));

  await page.click("#openLayerDetails");
  const rightEdge = await page.locator("#fleetPopover").evaluate(async popover => {
    const heightBefore = popover.offsetHeight, obstacle = document.createElement("div");
    obstacle.dataset.hudObstacle = ""; obstacle.dataset.hudEdge = "right-bottom";
    obstacle.style.cssText = "position:fixed; right:0; bottom:0; width:140px";
    obstacle.style.height = `${innerHeight - popover.getBoundingClientRect().top - 100}px`;
    document.body.append(obstacle);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const heightAfter = popover.offsetHeight, gap = obstacle.getBoundingClientRect().top - popover.getBoundingClientRect().bottom;
    obstacle.remove();
    return { heightBefore, heightAfter, gap };
  });
  assert.ok(rightEdge.heightAfter < rightEdge.heightBefore && rightEdge.gap >= 15, JSON.stringify(rightEdge));
});
