"use strict";
const { launch, startGameAgainstAutopilot, findMapObject, clearMapSelection, openShipTask } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("post-turn map zoom batches wheel input without losing its cursor anchors",
  { skip: !chromium, timeout: 60000 }, async t => {
    const { continueUnchanged } = require("./helpers/ship-orders.cjs");
    const os = require("node:os");
    const logs = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-wheel-"));
    const server = createGameServer({ logDir: logs });
    let browser;
    t.after(async () => {
      await browser?.close();
      await server.shutdown();
      await fs.rm(logs, { recursive: true, force: true });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const html = await (await fetch(`${url}/system.html`)).text();
    const { token } = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const created = await fetch(`${url}/api/system/matches`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
      body: JSON.stringify({ seed: 1573, rulesVersion: 21, scenario: "skirmish-v3", defenderSide: "b",
        controllers: { a: "external", b: "external" } })
    });
    assert.equal(created.status, 201);
    const made = await created.json();
    const api = `${url}/api/system/matches/${made.matchId}`;
    async function call(side, endpoint = "", body) {
      const response = await fetch(api + endpoint, {
        headers: { Authorization: `Bearer ${made.players[side].token}`, "Content-Type": "application/json" },
        ...(body && { method: "POST", body: JSON.stringify(body) }),
      });
      assert.equal(response.status, 200, `${side} ${endpoint}`);
      return response.json();
    }
    for (const side of ["a", "b"]) await call(side, "/deploy", { plan: (await call(side)).plan });
    for (const side of ["a", "b"]) await call(side, "/orders", { turn: 0,
      command: continueUnchanged(await call(side), { duration: 60, groups: [] }) });
    await server.waitForSave(made.matchId);
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(player => sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player)),
      { matchId: made.matchId, side: "a", token: made.players.a.token, url });
    await page.goto(`${url}/system.html`);
    await page.waitForFunction(() => {
      const s = window.__systemUI.state;
      return s.view?.turn === 1 && s.standingPaths.length && !s.standingPreviewing;
    });
    await page.evaluate(() => {
      const { state, draw } = window.__systemUI;
      const xs = state.view.own.map(s => s.x), ys = state.view.own.map(s => s.y);
      state.camera = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2,
        radius: Math.max(1000, .75 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))) };
      state.viewRotation = .35;
      draw();
    });
    const burst = await page.evaluate(async () => {
      const { state, transform } = window.__systemUI;
      const map = document.querySelector("#map"), r = map.getBoundingClientRect();
      const ctx = map.getContext("2d"), clearRect = ctx.clearRect;
      const tick = document.querySelector(".time-ticks > i"), layer = document.querySelector(".layer-strip > b");
      const { width, height } = transform();
      let paints = 0;
      ctx.clearRect = function (...args) { paints++; return clearRect.apply(this, args); };
      try {
        const expected = { ...state.camera };
        const a = state.viewRotation, c = Math.cos(a), s = Math.sin(a);
        const count = 16, start = performance.now();
        let consumed = true;
        for (let i = 0; i < count; i++) {
          const x = width * (i < 8 ? .6 : .4), y = height * (i < 8 ? .4 : .6);
          const deltaY = i < 8 ? -24 : 18, event = new WheelEvent("wheel", {
            deltaY, clientX: r.left + x, clientY: r.top + y, bubbles: true, cancelable: true,
          });
          const next = Math.max(100, Math.min(30000000, expected.radius / window.TacticalUI.wheelFactor(event)));
          const dx = x - width / 2, dy = height / 2 - y, dr = 2 * (expected.radius - next) / Math.min(width, height);
          expected.x += (dx * c + dy * s) * dr;
          expected.y += (-dx * s + dy * c) * dr;
          expected.radius = next;
          map.dispatchEvent(event);
          consumed &&= event.defaultPrevented;
        }
        const dispatchMs = performance.now() - start, synchronousPaints = paints;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { consumed, paints, synchronousPaints, dispatchMs, expected, actual: { ...state.camera },
          instrumentsPreserved: tick.isConnected && layer.isConnected };
      } finally {
        ctx.clearRect = clearRect;
      }
    });
    t.diagnostic(`16 wheel events: ${burst.dispatchMs.toFixed(1)} ms dispatch, ${burst.paints} canvas paints`);
    assert.ok(burst.consumed);
    for (const key of ["x", "y", "radius"])
      assert.ok(Math.abs(burst.actual[key] - burst.expected[key]) < 1e-7, key);
    assert.equal(burst.synchronousPaints, 0, "wheel dispatch must not paint");
    assert.equal(burst.paints, 1, "the next frame presents the whole wheel burst");
    assert.ok(burst.instrumentsPreserved, "zoom must not rebuild the zoom-independent instruments");

    const point = await page.evaluate(() => {
      const r = document.querySelector("#map").getBoundingClientRect();
      const x = Math.round(r.left + r.width * .58), y = Math.round(r.top + r.height * .43);
      const { state, transform } = window.__systemUI;
      const anchor = transform().world({ x: x - r.left, y: y - r.top });
      return { x, y, anchor, radius: state.camera.radius, onMap: document.elementFromPoint(x, y)?.id === "map" };
    });
    assert.ok(point.onMap);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(radius => window.__systemUI.state.camera.radius < radius, point.radius);
    const anchored = await page.evaluate(({ x, y, anchor }) => {
      const r = document.querySelector("#map").getBoundingClientRect();
      const q = window.__systemUI.transform().point(anchor);
      return Math.hypot(q.x + r.left - x, q.y + r.top - y);
    }, point);
    assert.ok(anchored < .01, "a real wheel event keeps the world point under the mouse");
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(radius => Math.abs(window.__systemUI.state.camera.radius - radius) < 1e-7, point.radius);
    await page.locator("#map").press("+");
    assert.ok(await page.evaluate(radius => window.__systemUI.state.camera.radius < radius, point.radius), "keyboard zoom still works");
    assert.deepEqual(errors, []);
  });

test("sensor heading locks onto public bodies and delivered signals without changing its task group",
  { skip: !chromium, timeout: 45000 }, async t => {
    const S = require("../system-model.js"), root = path.resolve(".test-work/sensor-cue-browser");
    await fs.mkdir(root, { recursive: true });
    const logs = await fs.mkdtemp(path.join(root, "logs-")), server = createGameServer({ logDir: logs });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const browser = await launch({ chromium });
    t.after(async () => { await browser.close(); await server.shutdown(); });
    const url = `http://127.0.0.1:${server.address().port}`, w = S.create(1573, 12,
      { relicCount: 1, victoryTarget: 1, arrivalScenario: "fold-arrival", executionWindow: 60 });
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    const ship = w.ships.find(s => s.id === "a-5"), scout = w.ships.find(s => s.id === "a-2");
    const bodyId = "planet-1", body = S.observe(w, "a").bodies.find(b => b.id === bodyId);
    for (const [i, hull] of w.ships.filter(s => s.side === "a").entries())
      Object.assign(hull, { x: body.x - 13000, y: body.y + 8000 + i * 600, vx: 0, vy: 0 });
    Object.assign(scout, { x: body.x + 500000, y: body.y });
    w.time += .5; // Settle the fixture positions on a new bubble exchange.
    const groups = ship.inventory.filter(m => m.type === "sensor").map((m, i) => ({
      id: `sensor-${i}`, name: i ? "Aft watch" : "Fore watch", moduleIds: [m.id],
      mode: "fixed", heading: i ? 2 : 0, width: .9, active: i === 0,
      policy: "coverage", focusWidth: .7, schedule: { period: 2, duty: 1, phase: 0 }
    }));
    ship.systems.sensor.groups = groups;
    const track = { kind: "track", layer: 0, epoch: w.time, deliveredAt: w.time,
      x: ship.x - 24000, y: ship.y - 14000, vx: 0, vy: 0, positionSigma: 50, velocitySigma: 1, observations: 4 };
    deliverContact(w, { ...track, id: "Local track", ownerId: ship.id });
    deliverContact(w, { ...track, id: "Fleet-only track", ownerId: scout.id, x: ship.x - 11000, y: ship.y + 7000 });
    deliverContact(w, { id: "Local bearing", kind: "bearing", ownerId: ship.id, sourceId: ship.id, layer: 0,
      bearing: -1.6, bearingSigma: .002, receiverX: ship.x, receiverY: ship.y, epoch: w.time, deliveredAt: w.time,
      bands: { capture: { state: "present", epoch: w.time }, warhead: { state: "weak", epoch: w.time } } });
    const observation = { ...S.observe(w, "a"), matchId: "sensor-cues-fixture", boundaryRevision: 1, submitted: false };
    const beacon = { anchored: true, x: ship.x, y: ship.y, bearing: 0, layer: 0, receivedAt: w.time };
    observation.relic.bearings = [beacon];
    if (observation.relic.anchored) observation.relic.anchored.bearings = [beacon];
    observation.relic.operations = [{ activity: "extraction-like", bodyId, observerId: ship.id, receivedAt: w.time }];
    const picture = observation.own.find(s => s.id === ship.id).contactPictureOwnerId;
    assert.ok(picture && picture !== ship.id, "exercise a non-representative bubble member");
    assert.deepEqual(observation.contacts.map(c => [c.id, c.ownerId]).sort(), [
      ["Fleet-only track", scout.id], ["Local bearing", picture], ["Local track", picture]
    ]);
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [], previews = [], mutations = [];
    await page.addInitScript(() => { window.Worker = undefined; });
    page.setDefaultTimeout(6000);
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(player => sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player)),
      { matchId: observation.matchId, side: "a", token: "fixture", url });
    await page.route(`**/api/system/matches/${observation.matchId}**`, async route => {
      const { pathname } = new URL(route.request().url()), action = pathname.split("/").pop();
      try {
        if (action === "preview") {
          const { command, horizon } = route.request().postDataJSON();
          const result = S.preview(w, "a", command, { horizon });
          previews.push(command);
          await route.fulfill({ json: result });
        } else {
          if (route.request().method() !== "GET" || action !== observation.matchId) mutations.push(action);
          await route.fulfill({ json: observation });
        }
      } catch (error) { await route.fulfill({ status: 400, json: { error: error.message, issues: error.issues } }); }
    });
    await page.goto(`${url}/system.html`);
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
    await findMapObject(page, ship.id);
    await page.evaluate(({ x, y }) => {
      const { state, draw } = window.__systemUI;
      state.camera = { x, y, radius: 35000 }; draw();
    }, ship);
    const rays = () => page.evaluate(() => {
      const { state, draw, transform } = window.__systemUI;
      const canvas = document.querySelector("#map"), ctx = canvas.getContext("2d");
      const { beginPath, moveTo, lineTo, stroke } = ctx;
      const lines = [];
      let points = [];
      ctx.beginPath = function () { points = []; return beginPath.call(this); };
      ctx.moveTo = function (x, y) { points.push([x, y]); return moveTo.call(this, x, y); };
      ctx.lineTo = function (x, y) { points.push([x, y]); return lineTo.call(this, x, y); };
      ctx.stroke = function () {
        if (points.length === 2) lines.push({ color: this.strokeStyle, dash: this.getLineDash(), points });
        return stroke.call(this);
      };
      try { draw(); } finally { Object.assign(ctx, { beginPath, moveTo, lineTo, stroke }); }
      const t = transform(), c = state.view.contacts.find(c => c.id === "Local bearing");
      const origin = t.point({ x: c.receiverX, y: c.receiverY });
      return { origin, height: t.height, lines,
        label: state.labelBounds.find(l => l.contactId === c.id),
        marker: state.markers.find(m => m.id === c.id && m.kind === "contact") };
    });
    const isBearing = l => /^#ff639b(?:70|9e)$|^rgba\(255, 99, 155, /.test(l.color);
    const isBeacon = l => ["#a88fff44", "#bba3ff66"].includes(l.color) ||
      /^rgba\((168, 143, 255|187, 163, 255), /.test(l.color);
    const rendered = await rays(), beam = rendered.lines.find(isBearing);
    assert.ok(beam, `the dashed magenta ray represents the delivered ship bearing: ${JSON.stringify(rendered.lines.slice(-10))}`);
    assert.deepEqual(beam.dash, [9, 4, 2, 4]);
    assert.ok(Math.hypot(beam.points[0][0] - rendered.origin.x, beam.points[0][1] - rendered.origin.y) < .001);
    assert.ok(Math.abs(beam.points[1][1] - rendered.height) < .001, "the ray extends past its cue to the viewport edge");
    assert.ok(Math.abs(rendered.marker.y - rendered.origin.y) < 141, "the near arrow is a cue, not a range");
    assert.match(rendered.label.text, /CAPTURE BAND · NO RANGE/);
    assert.ok(!rendered.lines.some(isBeacon), "raw relic bearings do not paint");
    assert.match(await page.locator("#contactList").textContent(), /2 ship tracks · 1 bearing without range.*Bands: capture, weak warhead/s);
    assert.match(await page.locator("#operationList").textContent(), /Extraction-like · Ember/);
    await page.locator("#map").click({ position: { x: rendered.label.x + 5, y: rendered.label.y + 5 } });
    assert.match(await page.locator("#mapSelection").textContent(), /RANGE UNKNOWN/);
    await findMapObject(page, "Local bearing");
    assert.match(await page.locator("#mapSelection").textContent(), /RANGE UNKNOWN/);
    assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]), [ship.id], "inspecting a bearing keeps the commanding hull selected");
    await page.evaluate(({ x, y }) => {
      const { state, draw } = window.__systemUI;
      state.picked = null;
      state.hoverContact = null;
      state.camera = { x, y: y - 100000, radius: 35000 };
      draw();
    }, ship);
    const offscreen = await rays(), offscreenBeam = offscreen.lines.find(isBearing);
    assert.ok(offscreen.origin.y < 0);
    assert.ok(offscreenBeam && Math.abs(offscreenBeam.points[0][1]) < .001, "the ray remains visible with its receiver off screen");
    await page.locator("#map").press("]");
    const forecast = await rays();
    assert.ok(forecast.lines.some(isBearing), "the time view preserves the last delivered ship bearing");
    assert.ok(!forecast.lines.some(isBeacon), "the time view also omits relic rays");
    await page.locator("#map").press("End");
    await page.evaluate(({ x, y }) => {
      const { state, draw } = window.__systemUI;
      state.camera = { x, y, radius: 35000 }; draw();
    }, ship);
    await page.screenshot({ path: path.join(root, "bearing-rays-1920x1080.png") });
    const handle = page.getByRole("button", { name: /Aim Sensor · Fore watch/ });
    const ready = () => page.waitForFunction(() => !window.__systemUI.state.previewing);
    const read = () => page.evaluate(() => {
      const { state: s } = window.__systemUI;
      return { groups: s.groups, error: s.draftError, submitted: s.view.submitted };
    });
    async function dragTo(id, { cancel = false, screenshot = false } = {}) {
      const from = await handle.boundingBox();
      const target = await page.evaluate(id => {
        const map = document.querySelector("#map"), r = map.getBoundingClientRect();
        const p = window.__systemUI.state.markers.find(m => m.id === id && ["contact", "body"].includes(m.kind));
        const x = p.x + r.x, y = p.y + r.y;
        const over = document.elementFromPoint(x, y);
        return { x, y, onMap: over === map || !!over?.closest("#moduleArcHandles") };
      }, id);
      assert.ok(target.onMap, `${id} must be unobscured`);
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x, target.y, { steps: 8 });
      if (screenshot) {
        assert.match(await handle.getAttribute("aria-label"), new RegExp(`tracking ${id}`));
        assert.equal(await page.evaluate(text => window.__systemUI.state.labelBounds.some(label => label.text === text), `Track ${id}`), true);
        assert.deepEqual((await read()).groups, [], "snap feedback does not stage before release");
        await page.screenshot({ path: path.join(root, "snap-1920x1080.png") });
      }
      if (cancel) await page.keyboard.press("Escape");
      await page.mouse.up();
      await ready();
    }
    await dragTo("Local bearing", { cancel: true, screenshot: true });
    assert.deepEqual((await read()).groups, []);
    await dragTo(bodyId);
    let edited = await read();
    const [sensorId] = groups[0].moduleIds;
    const check = (id, draft) => {
      assert.equal(draft.error, null);
      const first = draft.groups[0];
      const { heading, ...settings } = first.moduleMissions[sensorId];
      assert.ok(Number.isFinite(heading));
      assert.deepEqual(settings, { mode: "track", targetId: id });
      assert.deepEqual(Object.keys(first.moduleMissions), [sensorId]);
      assert.equal(first.systems, undefined);
      assert.deepEqual(first.shipIds, [ship.id]);
      assert.equal(first.flight, undefined);
      assert.equal(draft.submitted, false);
    };
    check(bodyId, edited);
    await dragTo("Fleet-only track");
    assert.deepEqual(await read(), edited, "a signal from another bubble never retasks this hull");
    await dragTo("Local track");
    check("Local track", await read());
    await dragTo("Local bearing");
    edited = await read();
    check("Local bearing", edited);
    assert.ok(Math.abs(edited.groups[0].moduleMissions[sensorId].heading + 1.6) < 1e-10);
    assert.ok(previews.some(c => c.groups[0]?.moduleMissions?.[sensorId]?.targetId === "Local bearing"));
    await page.screenshot({ path: path.join(root, "tracking-1920x1080.png") });
    await handle.press("Enter");
    const menu = page.getByRole("menu", { name: "Sensor tracking targets" });
    assert.equal(await menu.getByRole("menuitem", { name: "Fleet-only track" }).count(), 0);
    assert.ok((await menu.boundingBox()).height <= 360, "the local menu scrolls instead of covering the map");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Home");
    assert.equal(await menu.getByRole("menuitem", { name: "Local track" }).evaluate(el => el === document.activeElement), true);
    await page.screenshot({ path: path.join(root, "keyboard-1920x1080.png") });
    await page.keyboard.press("Enter"); await ready();
    check("Local track", await read());
    assert.equal(await handle.evaluate(el => el === document.activeElement), true);
    await handle.press("Enter");
    await page.locator('#layerStrips [data-layer="1"]').evaluate(el => el.click());
    assert.equal(await menu.isVisible(), false, "leaving the sensor's layer closes its menu");
    check("Local track", await read());
    assert.deepEqual(mutations, [], "drafting must not send a mutation");
    assert.deepEqual(errors, []);
  });

test("v3 forecast coast accepts a burn without selection; the unsealed draft survives a host and browser restart",
  { skip: !chromium, timeout: 90000 }, async t => {
    const root = path.resolve(".test-work/skirmish-browser-burn");
    await fs.mkdir(root, { recursive: true });
    const dir = await fs.mkdtemp(path.join(root, "match-"));
    let server = createGameServer({ logDir: dir }), browser;
    const listen = port => new Promise((resolve, reject) => {
      server.once("error", reject); server.listen(port, "127.0.0.1", resolve);
    });
    t.after(async () => { await browser?.close(); await server.shutdown(); });
    await listen(0);
    const port = server.address().port, origin = `http://127.0.0.1:${port}`;
    const errors = [], orders = [];
    async function open(storageState) {
      browser = await launch({ chromium });
      const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, storageState });
      const page = await context.newPage();
      await page.addInitScript(() => { window.Worker = undefined; });
      page.setDefaultTimeout(7500);
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", r => { if (r.url().endsWith("/orders")) orders.push(r.postDataJSON()); });
      return page;
    }
    const ready = page => page.waitForFunction(() => {
      const s = window.__systemUI?.state;
      return s?.view?.phase === "planning" && !s.busy && !s.previewing;
    });
    let page = await open();
    await page.goto(`${origin}/system.html`);
    await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
    await page.locator("#setupAdvanced > summary").click();
    await page.selectOption("#expeditionProfile", "skirmish-v3");
    await page.selectOption("#skirmishRole", "attacker");
    await page.selectOption("#opponent", "external");
    await page.click("#newMatch");
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
    const { player, opponent } = await page.evaluate(() => window.__systemUI.state);
    const api = `${origin}/api/system/matches/${player.matchId}`, draftKey = `cbeams-system-draft:${player.matchId}:${player.side}`;
    async function observe(credential, action = "", body) {
      const response = await fetch(`${api}${action}`, { headers: { Authorization: `Bearer ${credential.token}`,
        "Content-Type": "application/json" }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
      assert.ok(response.ok, `${response.status} ${action}`);
      return response.json();
    }
    await observe(opponent, "/deploy", { plan: (await observe(opponent)).plan });
    await page.click("#deploy");
    await ready(page);
    const view = await observe(player);
    await server.waitForSave(player.matchId);
    const ship = view.own.find(s => s.name.startsWith("Probe") && s.modules.drive);
    assert.ok(ship);
    await findMapObject(page, ship.id);

    let burnPreview, markBurnPreview;
    const pendingBurn = new Promise(resolve => { markBurnPreview = resolve; });
    await page.route("**/preview", route => {
      const body = route.request().postDataJSON();
      if (!burnPreview && body.command.groups.some(g => g.flight?.mode === "burn")) {
        burnPreview = route;
        markBurnPreview(body);
      }
      else return route.continue();
    });
    await page.locator("#map").press("n");
    await page.waitForFunction(() => window.__systemUI.state.previewing);
    await openShipTask(page, "flight");
    assert.equal(await page.inputValue("#mapBurnDuration"), "60");
    const request = await pendingBurn;
    assert.equal(request.horizon, 360);
    assert.equal(request.command.duration, 60);
    assert.match(await page.locator("#missionNote").innerText(), /Updating course preview/);
    await burnPreview.continue(); await ready(page); await page.unroute("**/preview");
    const coast = await page.evaluate(id => {
      const { state: s, transform } = window.__systemUI, forecast = s.paths.find(p => p.id === id);
      const map = document.querySelector("#map"), r = map.getBoundingClientRect(), t = transform();
      const points = forecast.points.filter(p => p.time >= s.view.time + 120 && p.mode === "coast");
      const clear = points.map(p => {
        const q = t.point(p);
        return { x: q.x + r.x, y: q.y + r.y, time: p.time };
      }).find(p => document.elementFromPoint(p.x, p.y) === map);
      return { clear, end: forecast.points.at(-1).time, impact: forecast.impact?.time, error: s.draftError };
    }, ship.id);
    assert.ok(coast.clear, JSON.stringify(coast));
    assert.equal(coast.end, coast.impact ?? view.time + 360, "the route stops at a real predicted impact or the display horizon");
    assert.equal(coast.error, null, "an impact after the checked rollout does not block the order");
    await page.screenshot({ path: path.join(root, "first-burn-1920x1080.png") });
    await clearMapSelection(page);
    const map = page.locator("#map");
    const selected = () => page.evaluate(() => [...window.__systemUI.state.selected]);
    const clickCourse = async () => {
      await page.keyboard.down("Meta");
      await page.mouse.click(coast.clear.x, coast.clear.y);
      await page.keyboard.up("Meta");
    };
    assert.deepEqual(await selected(), []);
    await map.press("t");
    const groupsBefore = await page.evaluate(() => window.__systemUI.state.groups);
    await clickCourse();
    assert.deepEqual(await selected(), [], "a hidden course cannot pick a ship");
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), groupsBefore);
    await map.press("t");
    await page.mouse.move(coast.clear.x, coast.clear.y);
    const courseTip = await map.getAttribute("title");
    await page.screenshot({ path: path.join(root, "unselected-course-1920x1080.png") });
    await clickCourse();
    await ready(page);
    assert.deepEqual(await selected(), [ship.id],
      "Cmd-click selects the owner of the forecast and opens its flight plot");
    assert.ok(courseTip?.startsWith(ship.name) && courseTip.includes("Ctrl/Cmd-click"), courseTip);
    await page.screenshot({ path: path.join(root, "course-burn-1920x1080.png") });
    const read = () => page.evaluate(() => {
      const { state: s } = window.__systemUI;
      return { groups: s.groups, continued: s.continued, held: s.held, time: s.view.time,
        revision: s.view.boundaryRevision, submitted: s.view.submitted };
    });
    const edited = await read(), legs = edited.groups[0].flight.legs;
    assert.deepEqual(legs.map(l => l.mode), ["burn", "coast", "burn"]);
    assert.ok(Math.abs(legs[0].duration + legs[1].duration - coast.clear.time) < 1);
    assert.equal(edited.time, view.time);
    await page.click("#continueRemaining");
    const draft = await read(), stored = await page.evaluate(key => localStorage.getItem(key), draftKey);
    assert.equal(orders.length, 0);

    const storageState = await page.context().storageState();
    await browser.close(); await server.shutdown();
    server = createGameServer({ logDir: dir }); await listen(port);
    page = await open(storageState);
    let releasePreview;
    const pausePreview = new Promise(resolve => { releasePreview = resolve; });
    const requested = page.waitForRequest(r => r.url().endsWith("/preview") && r.postDataJSON()?.command.groups.length);
    await page.route("**/preview", async route => {
      if (route.request().postDataJSON().command.groups.length) await pausePreview;
      await route.continue();
    });
    await page.goto(`${origin}/system.html`);
    await requested;
    assert.match(await page.locator("#draftRecoveryStatus").innerText(), /checking orders/);
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "true");
    assert.deepEqual(await read(), draft);
    assert.equal(orders.length, 0, "restoring opens a forecast, not an orders request");
    releasePreview(); await ready(page); await page.unroute("**/preview");
    assert.match(await page.locator("#draftRecoveryStatus").innerText(), /Restored · unsealed/);
    await page.screenshot({ path: path.join(root, "restored-1920x1080.png") });
    if (!await page.locator("#mapBurnDuration").isVisible()) await openShipTask(page, "flight");
    await page.fill("#mapBurnDuration", "-2");
    await page.reload(); await ready(page);
    assert.match(await page.locator("#draftRecoveryStatus").innerText(), /repair incomplete edits/);
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "true");
    assert.deepEqual((await read()).groups, draft.groups, "incomplete text isn't mistaken for a valid new order");

    const opposite = await page.context().newPage();
    await opposite.addInitScript(player => sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player)), opponent);
    await opposite.goto(`${origin}/system.html`); await ready(opposite);
    assert.equal(await opposite.locator("#draftRecoveryStatus").isVisible(), false);
    assert.deepEqual(await opposite.evaluate(() => window.__systemUI.state.groups), []);
    await opposite.close();
    await page.click("#clearOrders");
    assert.equal(await page.evaluate(key => localStorage.getItem(key), draftKey), null);
    await page.evaluate(({ key, stored }) => {
      const stale = JSON.parse(stored); stale.boundary[4]--;
      localStorage.setItem(key, JSON.stringify(stale));
    }, { key: draftKey, stored });
    await page.reload(); await ready(page);
    assert.equal(await page.locator("#draftRecoveryStatus").innerText(), "Older browser draft discarded");
    assert.deepEqual((await read()).groups, []);

    const restoreReview = async (empty = false) => {
      await page.evaluate(({ key, stored, empty }) => {
        const recovered = { ...JSON.parse(stored), review: true };
        if (empty) Object.assign(recovered.orders, { groups: [], continue: [], hold: [], reconfigure: [] });
        localStorage.setItem(key, JSON.stringify(recovered));
      }, { key: draftKey, stored, empty });
      await page.reload(); await ready(page);
    };
    await restoreReview(true);
    assert.equal(await page.locator("#draftRecoveryStatus").innerText(), "No ordinary orders to recover");
    assert.equal(await page.locator("#keepRecoveredOrders").isVisible(), false);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), draftKey), null);
    await page.click("#continueRemaining");
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "false");

    await restoreReview();
    assert.deepEqual(await read(), draft);
    assert.match(await page.locator("#draftRecoveryStatus").innerText(), /review special orders again/);
    assert.equal(await page.locator("#keepRecoveredOrders").isVisible(), true);
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "true");
    await page.click("#keepRecoveredOrders");
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "false");

    await restoreReview();
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "true");
    await findMapObject(page, ship.id);
    await page.locator("#map").press("n"); await ready(page);
    assert.notDeepEqual((await read()).groups, draft.groups);
    assert.equal(await page.locator("#keepRecoveredOrders").isVisible(), false);
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "false");
    assert.equal(await page.locator("#roll").innerText(), "End Turn");
    await page.click("#roll");
    await page.waitForFunction(() => window.__systemUI.state.view.submitted && !window.__systemUI.state.busy);
    assert.equal(orders.length, 1);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), draftKey), null);
    await page.reload(); await ready(page);
    assert.equal((await read()).submitted, true);
    assert.equal(await page.locator("#draftRecoveryStatus").isVisible(), false);
    assert.deepEqual(errors, []);
  });
test("G35 assembly shows applied fixed spawns and own-sector warnings beside armed hulls",
  { skip: !chromium, timeout: 30000 }, async t => {
    const root = path.resolve(".test-work/skirmish-browser-g35");
    await fs.mkdir(root, { recursive: true });
    const server = require("../game-server.cjs").createGameServer({ logDir: path.join(root, "logs") });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const browser = await launch({ chromium });
    t.after(async () => { await browser.close(); await server.shutdown(); });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
    await page.locator("#setupAdvanced > summary").click();
    await page.selectOption("#expeditionProfile", "skirmish-v2");
    await page.selectOption("#skirmishRole", "defender");
    await page.click("#newMatch");
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
    await page.waitForSelector("[data-lane-warning]");
    assert.equal(await page.locator("#vectorReadout").isVisible(), true);
    assert.match(await page.textContent("#vectorReadout"), /FIXED SPAWN.*10 km arc spacing/);
    assert.equal(await page.locator("#vectorReadout .arrival-numbers").isVisible(), true);
    await page.click("#vectorReadout");
    for (const id of ["arrival", "course", "speed", "formationOffset"]) {
      assert.equal(await page.locator(`#${id}`).getAttribute("aria-disabled"), "true");
      assert.match(await page.locator(`#${id}`).getAttribute("aria-description"), /placement is fixed by the scenario/);
    }
    await page.keyboard.press("Escape");
    const result = await page.evaluate(() => {
      const { state, render } = window.__systemUI, { plan, view } = state;
      const expected = window.CbeamsPlayCommands.deploymentPositions(plan, view.arrival);
      plan.ships.forEach((s, i) => { s.offset = i * 1000; });
      render();
      const actual = window.CbeamsPlayCommands.deploymentPositions(plan, view.arrival);
      return { expected: expected.map(s => [s.x, s.y]), actual: actual.map(s => [s.x, s.y]),
        markers: state.markers.filter(m => m.kind === "ship").map(m => m.id),
        warning: document.querySelector("[data-lane-warning]").textContent,
        geometry: [...document.querySelectorAll(".ship-rail .ship-cluster")].map(el => {
          const r = el.getBoundingClientRect(); return { width: r.width, height: r.height };
        }) };
    });
    assert.deepEqual(result.actual, result.expected, "editing ignored offsets does not move the applied assembly preview");
    assert.equal(result.markers.length, 14, "each applied spawn, not one misleading group anchor");
    assert.match(result.warning, /BLOCKED [0-9]+%/);
    assert.ok(result.geometry.every(r => r.height === 44), "warnings do not inflate the assembly rail");
    const subject = page.locator("[data-lane-warning]").first().locator("..").locator("..");
    await subject.focus();
    assert.match(await subject.getAttribute("aria-description"), /public approach sector/);
    await page.screenshot({ path: path.join(root, "assembly-1920x1080.png") });
    assert.deepEqual(errors, []);
  });
test("human Advanced skirmish selects public geometry, role and cadence and deploys against ordinary autopilot",
  { skip: !chromium, timeout: 120000 }, async t => {
    const root = path.resolve(".test-work/skirmish-browser");
    await fs.mkdir(root, { recursive: true });
    const dir = await fs.mkdtemp(path.join(root, "logs-"));
    const server = require("../game-server.cjs").createGameServer({ logDir: dir });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const browser = await launch({ chromium });
    t.after(async () => { await browser.close(); await server.shutdown(); });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
    await page.locator("#setupAdvanced > summary").click();
    await page.selectOption("#expeditionProfile", "skirmish-v2");
    assert.equal(await page.inputValue("#relicCount"), "1");
    assert.equal(await page.inputValue("#victoryTarget"), "1");
    assert.equal(await page.inputValue("#gameTimeLimit"), "1350");
    assert.equal(await page.inputValue("#decisionCadence"), "standard");
    assert.equal(await page.inputValue("#executionWindow"), "1");
    await page.fill("#executionWindow", "2");
    assert.match(await page.locator("#windowDetails").getAttribute("data-tip"), /120 seconds.*60 seconds/);
    await page.fill("#executionWindow", "1");
    assert.equal(await page.locator('#expeditionProfile option[value="skirmish-v2"]').isDisabled(), false);
    await page.selectOption("#expeditionProfile", "legacy");
    assert.equal(await page.inputValue("#gameTimeLimit"), "");
    await page.selectOption("#expeditionProfile", "skirmish-v2");
    await page.selectOption("#skirmishRole", "attacker");
    await page.selectOption("#decisionCadence", "fixed-planning");
    await page.selectOption("#decisionCadence", "standard");
    await page.selectOption("#skirmishRole", "defender");
    await page.fill("#pointsBudget", "25");
    await page.locator("#pointsBudget").blur();
    await page.screenshot({ path: path.join(root, "setup.png") });
    await startGameAgainstAutopilot(page);
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
    const geometry = await page.evaluate(() => {
      const { view, plan } = window.__systemUI.state;
      return { scenario: view.scenario, arrival: view.arrival, planSpeed: plan.speed, phase: view.phase };
    });
    assert.equal(geometry.scenario.id, "skirmish-v2"); assert.equal(geometry.scenario.remainingSecureTime, 950);
    assert.equal(geometry.scenario.defenderSide, "a"); assert.ok(geometry.arrival.radius < 400);
    assert.ok(geometry.planSpeed < 8);
    await page.waitForFunction(() => !document.querySelector("#deploy").hidden);
    await page.screenshot({ path: path.join(root, "assembly.png") });
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    assert.match(await page.textContent("#phaseReadout"), /DEFENDER.*SECURE ON SITE.*INITIAL WORK 950 s/);
    assert.equal(await page.locator("#objectiveScore").isVisible(), false);
    assert.match(await page.locator("#phaseReadout").getAttribute("data-tip"), /Nominal brake-to-orbit arrival 177 s; weapon-range entry 95 s/);
    assert.match(await page.locator("#phaseReadout").getAttribute("data-tip"), /engagement margin 750 s/);
    assert.equal(await page.inputValue("#duration"), "60");
    assert.deepEqual(await page.locator("#duration option").evaluateAll(options => options.map(o => Number(o.value))), [60]);
    await page.click("#continueRemaining");
    assert.equal(await page.locator("#error").isVisible(), false);
    await page.screenshot({ path: path.join(root, "planning.png") });
    assert.deepEqual(errors, []);
  });

test("v3 attacker drags a shared entry and detaches a hull for its own approach",
  { skip: !chromium, timeout: 45000 }, async t => {
    const root = path.resolve(".test-work/skirmish-browser-attack-entry");
    await fs.mkdir(root, { recursive: true });
    const server = require("../game-server.cjs").createGameServer({ logDir: await fs.mkdtemp(path.join(root, "match-")) });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const browser = await launch({ chromium });
    t.after(async () => { await browser.close(); await server.shutdown(); });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.setDefaultTimeout(6000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
    await page.locator("#setupAdvanced > summary").click();
    await page.selectOption("#expeditionProfile", "skirmish-v3");
    await page.selectOption("#skirmishRole", "attacker");
    await startGameAgainstAutopilot(page);
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
    await page.screenshot({ path: path.join(root, `initial-${process.pid}.png`) });
    const plan = () => page.evaluate(() => window.__systemUI.state.plan);
    const start = await plan(), member = start.ships.at(-1).id;
    const angleError = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
    const drag = async (kind, id, delta, cancel = false) => {
      const { from, to } = await page.evaluate(({ kind, id, delta }) => {
        const { state, transform } = window.__systemUI, t = transform(), map = document.querySelector("#map");
        const mark = state.markers.find(m => m.kind === kind && (kind === "ship" ? m.id : m.groupId) === id);
        if (!mark) throw new Error(`Missing ${kind} for ${id}`);
        const { left, top } = map.getBoundingClientRect(), centre = state.view.arrival.origin, point = t.world(mark);
        const x = point.x - centre.x, y = point.y - centre.y, c = Math.cos(delta), s = Math.sin(delta);
        const aim = t.point({ x: centre.x + x * c - y * s, y: centre.y + x * s + y * c });
        return { from: { x: mark.x + left, y: mark.y + top }, to: { x: aim.x + left, y: aim.y + top } };
      }, { kind, id, delta });
      await page.mouse.move(from.x, from.y); await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      if (cancel) await page.keyboard.press("Escape");
      await page.mouse.up();
    };
    await drag("ship", member, .35);
    const shared = await plan();
    assert.ok(angleError(shared.arrivalGroups[0].entryBearing, start.bearing + .35) < .015, "dragging a hull moves its shared entry");
    assert.deepEqual(shared.ships, start.ships, "drag does not edit ignored formation offsets or detach implicitly");
    assert.ok(angleError(shared.arrivalGroups[0].heading, shared.arrivalGroups[0].entryBearing + Math.PI) < 1e-9);
    await page.click("#undoFleet");
    assert.deepEqual(await plan(), start);

    await page.locator(`[data-vessel="${member}"]`).click();
    await page.getByRole("button", { name: "Detach vector" }).click();
    const detached = await plan(), id = detached.ships.find(s => s.id === member).arrivalGroup;
    const entry = detached.arrivalGroups.find(g => g.id === id);
    await drag("arrival-entry", id, .23, true);
    assert.deepEqual(await plan(), detached, "Escape restores the original entries and hulls");
    await drag("arrival-entry", id, .23);
    const shifted = await plan();
    assert.deepEqual(shifted.arrivalGroups.filter(g => g.id !== id), detached.arrivalGroups.filter(g => g.id !== id));
    assert.ok(angleError(shifted.arrivalGroups.find(g => g.id === id).entryBearing, entry.entryBearing + .23) < .015);
    await page.screenshot({ path: path.join(root, `split-${process.pid}.png`) });
    await drag("arrival-entry", id, .6);
    assert.ok(angleError((await plan()).arrivalGroups.find(g => g.id === id).entryBearing, start.bearing + Math.PI / 4) < 1e-9,
      "drag stops at the public arc boundary");

    const readout = page.getByRole("button", { name: "Edit approach bearing" });
    await readout.focus(); await page.keyboard.press("Enter");
    assert.equal(await page.locator("#arrival").evaluate(el => el === document.activeElement), true);
    assert.equal(await page.locator("#speed").getAttribute("aria-disabled"), "true");
    const angle = start.bearing + .41;
    await page.locator("#arrival").fill(String(angle * 180 / Math.PI));
    const own = (await plan()).arrivalGroups.find(g => g.id === id);
    assert.ok(angleError(own.entryBearing, angle) < 1e-9);
    assert.ok(angleError(own.heading, angle + Math.PI) < 1e-9);
    await page.keyboard.press("Escape");
    await page.locator('#deploy[aria-disabled="false"]').waitFor();
    const expected = await page.evaluate(() => {
      const { plan, view } = window.__systemUI.state;
      return window.CbeamsPlayCommands.deploymentPositions(plan, view.arrival).map(({ id, x, y, vx, vy }) => ({ id, x, y, vx, vy }));
    });
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning");
    const actual = await page.evaluate(() => window.__systemUI.state.view.own.map(({ id, x, y, vx, vy }) => ({ id, x, y, vx, vy })));
    assert.deepEqual(actual.map(s => s.id), expected.map(s => s.id));
    for (const [i, ship] of actual.entries()) {
      for (const field of ["x", "y", "vx", "vy"])
        assert.ok(Math.abs(ship[field] - expected[i][field]) < 1e-8, `${ship.id} deploys with the previewed ${field}`);
    }
    assert.deepEqual(errors, []);
  });

test("v3 planning shows only installed systems and edits the selected sensor arc on the map",
  { skip: !chromium, timeout: 60000 }, async t => {
    const root = path.resolve(".test-work/skirmish-browser-arcs");
    await fs.mkdir(root, { recursive: true });
    const server = require("../game-server.cjs").createGameServer({ logDir: await fs.mkdtemp(path.join(root, "match-")) });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const browser = await launch({ chromium });
    t.after(async () => { await browser.close(); await server.shutdown(); });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
    await page.locator("#setupAdvanced > summary").click();
    await page.selectOption("#expeditionProfile", "skirmish-v3");
    await page.selectOption("#skirmishRole", "attacker");
    await startGameAgainstAutopilot(page);
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
    assert.equal(await page.locator("#systemSettings").isVisible(), false);
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning");
    const hulls = await page.evaluate(() => window.__systemUI.state.view.own.map(({ id, name, modules }) => ({ id, name, modules })));
    const scout = hulls.find(s => s.name.startsWith("Probe") && s.modules.sensor && !s.modules.shield && !s.modules.deceiver);
    assert.ok(scout, JSON.stringify(hulls));
    const other = hulls.find(s => !s.modules.sensor);
    assert.ok(other, JSON.stringify(hulls));
    await findMapObject(page, other.id);
    const sensorMode = page.locator("#sensorMode");
    const arc = field => page.locator(`#moduleArcHandles [data-system="sensor"][data-arc-control="${field}"]`);
    assert.equal(await sensorMode.isVisible(), false);
    assert.equal(await page.locator("#shipSensor").getAttribute("aria-disabled"), "true");
    assert.equal(await arc("heading").count(), 0);
    await findMapObject(page, scout.id);
    assert.equal(await page.locator("#planning").isVisible(), false);
    await arc("heading").waitFor({ state: "visible" });
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), [], "selection does not issue an order");
    await page.locator("#fitSelection").click();
    await page.screenshot({ path: path.join(root, "selected-scout.png") });
    await page.locator("#shipSensor").click({ button: "right" });
    assert.equal(await sensorMode.getAttribute("aria-disabled"), "false");
    assert.equal(await page.locator("#shieldWidth").isVisible(), false);
    assert.equal(await page.locator("#effect").isVisible(), false);
    await page.selectOption("#sensorPointTarget", "planet-1");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    const read = () => page.evaluate(() => {
      const { state } = window.__systemUI;
      return { groups: state.groups, error: state.draftError, time: state.view.time, submitted: state.view.submitted };
    });
    const baseline = await read();
    assert.equal(baseline.error, null);
    assert.deepEqual(Object.keys(baseline.groups[0].systems), ["sensor"], "hidden fields cannot queue work");
    assert.equal(baseline.groups[0].systems.sensor.targetId, "planet-1");
    await page.click("#closeSocket");
    const drag = async (field, delta, cancel = false) => {
      const locator = arc(field), b = await locator.boundingBox();
      const from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      assert.equal(await locator.evaluate((el, { x, y }) => {
        const p = document.querySelector(".planner").getBoundingClientRect();
        return el.contains(document.elementFromPoint(x, y)) && (x < p.left || x > p.right || y < p.top || y > p.bottom);
      }, from), true, `${field} handle must remain clear of the callout`);
      const anchor = await page.evaluate(id => {
        const { state } = window.__systemUI, m = state.markers.find(m => m.id === id && m.kind === "ship");
        const b = document.querySelector("#map").getBoundingClientRect();
        return { x: m.x + b.left, y: m.y + b.top };
      }, scout.id);
      const x = from.x - anchor.x, y = from.y - anchor.y;
      await page.mouse.move(from.x, from.y); await page.mouse.down();
      await page.mouse.move(anchor.x + x * Math.cos(delta) + y * Math.sin(delta),
        anchor.y - x * Math.sin(delta) + y * Math.cos(delta), { steps: 6 });
      if (cancel) await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
    };
    await drag("width", -.55);
    const narrowed = await read();
    assert.equal(narrowed.error, null);
    assert.equal(narrowed.groups[0].systems.sensor.mode, "track");
    assert.equal(narrowed.groups[0].systems.sensor.targetId, "planet-1");
    assert.ok(Math.abs(narrowed.groups[0].systems.sensor.width - (2 * Math.PI - 1.1)) < .03);
    await drag("heading", .44, true);
    assert.deepEqual(await read(), narrowed, "Escape leaves the entire draft untouched");
    await drag("heading", .44);
    const aimed = await read();
    assert.equal(aimed.error, null);
    assert.equal(aimed.groups[0].systems.sensor.mode, "fixed");
    assert.equal(aimed.groups[0].systems.sensor.targetId, null);
    assert.equal(aimed.groups[0].systems.sensor.width, narrowed.groups[0].systems.sensor.width);
    assert.equal(aimed.groups[0].flight, undefined);
    assert.deepEqual(aimed.groups[0].shipIds, [scout.id]);
    assert.equal(aimed.time, baseline.time);
    assert.equal(aimed.submitted, false);
    await arc("width").focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.ok(Math.abs((await read()).groups[0].systems.sensor.width -
      (aimed.groups[0].systems.sensor.width - Math.PI / 12)) < 1e-8);
    assert.equal(await arc("width").evaluate(el => document.activeElement === el), true);
    await page.screenshot({ path: path.join(root, "draft-sensor-arc.png") });
    await page.keyboard.press("m");
    assert.equal(await arc("width").count(), 0);
    await page.keyboard.press("m");
    await arc("width").waitFor({ state: "visible" });
    await page.click("#setupOptions > summary");
    await page.click('[data-open-dialog="displayDialog"]');
    const binding = page.locator('[data-key="moduleArcs"]');
    await binding.fill("y"); await binding.blur();
    assert.equal(await binding.inputValue(), "Y");
    await page.keyboard.press("Escape");
    await page.locator("#map").focus();
    await page.keyboard.press("y");
    assert.equal(await arc("heading").count(), 0);
    await page.keyboard.press("y");
    await arc("heading").waitFor({ state: "visible" });
    const grouped = hulls.find(s => s.modules.sensor === 2);
    await findMapObject(page, grouped.id);
    await page.locator("#fitSelection").click();
    const ids = await page.evaluate(id => window.__systemUI.state.view.own.find(s => s.id === id).inventory
      .filter(m => m.type === "sensor").map(m => m.id), grouped.id);
    const groups = ids.map((id, i) => ({ id: `sensor-${i}`, name: i ? "Aft watch" : "Fore watch", moduleIds: [id],
      mode: "fixed", heading: i ? -1 : 1, width: 1, focusWidth: .7, active: false, policy: "coverage",
      schedule: { period: 2, duty: 1, phase: 0 } }));
    await page.click("#shipCaptain");
    await page.click("#openCaptainProgram");
    await page.locator("#advanced").fill(JSON.stringify({ sensor: { groups } }));
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.deepEqual((await read()).groups.find(g => g.shipIds.includes(grouped.id))?.systems?.sensor?.groups, groups,
      await page.locator("#advanced").getAttribute("aria-description"));
    await page.keyboard.press("Escape");
    await page.click("#closeSocket");
    await page.locator("#map").press("n");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    const staged = await read();
    assert.equal(staged.error, null);
    const beforeGroup = staged.groups.find(g => g.shipIds.includes(grouped.id));
    assert.equal(beforeGroup.flight.legs[0].mode, "burn");
    assert.deepEqual(beforeGroup.systems.sensor.groups, groups);
    await page.click("#fitSelection");
    const foreArc = page.locator(`#moduleArcHandles [data-arc-control="width"][data-module-id="${ids[0]}"]`);
    const labels = await page.locator("#moduleArcHandles button").evaluateAll(buttons => buttons.map(b => b.getAttribute("aria-label")));
    assert.match(await foreArc.getAttribute("aria-label", { timeout: 2000 }) ?? "", /Resize Sensor.*Fore watch/, labels.join(", "));
    await foreArc.focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    const edited = await read();
    assert.equal(edited.error, null);
    const afterGroup = edited.groups.find(g => g.shipIds.includes(grouped.id));
    assert.deepEqual(afterGroup, { ...beforeGroup, moduleMissions: { [ids[0]]: { width: 1 - Math.PI / 12 } } },
      "editing a sensor group preserves its cohort, duty, the other group and the flight draft");
    assert.deepEqual(edited.groups.find(g => g.shipIds.includes(scout.id)), staged.groups.find(g => g.shipIds.includes(scout.id)));
    await page.evaluate(() => {
      const { state, draw } = window.__systemUI;
      state.view = { ...state.view, submitted: true, ownPending: { groups: state.groups } }; draw();
    });
    assert.equal(await arc("heading").count(), 0, "sealed arcs do not expose edit handles");
    await page.locator("#map").press("Escape");
    assert.equal(await arc("heading").count(), 0);
    assert.deepEqual(errors, []);
  });

test("v3 defender deploys at its private placement and stages a strike from the map",
    { skip: !chromium, timeout: 120000 }, async t => {
      const root = path.resolve(".test-work/skirmish-browser-v3");
      await fs.mkdir(root, { recursive: true });
      const server = require("../game-server.cjs").createGameServer({ logDir: await fs.mkdtemp(path.join(root, "match-")) });
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      const browser = await launch({ chromium });
      t.after(async () => { await browser.close(); await server.shutdown(); });
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
      await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
      await page.locator("#setupAdvanced > summary").click();
      await page.selectOption("#expeditionProfile", "skirmish-v3");
      assert.equal(await page.inputValue("#gameTimeLimit"), "4500");
      await page.fill("#pointsBudget", "25");
      await startGameAgainstAutopilot(page);
      await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
      assert.equal(await page.locator("#planning").isVisible(), false);
      const drag = async (kind, radius, angle) => {
        const { from, to } = await page.evaluate(({ kind, radius, angle }) => {
          const { state, transform } = window.__systemUI, { origin, radius: ring } = state.view.arrival;
          const from = state.markers.find(m => m.kind === kind), r = document.querySelector("#map").getBoundingClientRect();
          const aim = transform().point({ x: origin.x + (radius ?? ring) * Math.cos(angle), y: origin.y + (radius ?? ring) * Math.sin(angle) });
          return { from: { x: from.x + r.left, y: from.y + r.top },
            to: { x: aim.x + r.left + (from.x - (from.anchor?.x ?? from.x)),
              y: aim.y + r.top + (from.y - (from.anchor?.y ?? from.y)) } };
        }, { kind, radius, angle });
        await page.mouse.move(from.x, from.y); await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up();
      };
      await drag("arrival-entry", null, 2.2);
      assert.ok(Math.abs(await page.evaluate(() => window.__systemUI.state.arrivalGroups[0].entryBearing) - 2.2) < .02);
      const ui = page.getByRole("button", { name: "Edit group orbital phase and selected hull placement" });
      await ui.focus();
      await page.keyboard.press("Enter");
      assert.equal(await page.locator("#orbitalPhase").evaluate(x => x === document.activeElement), true);
      await page.locator("#orbitalPhase").fill("-90");
      await page.selectOption("#hullPlacementMode", "stationary");
      await page.fill("#placementRadius", "15001");
      await page.waitForFunction(() => document.querySelector("#hullPlacementError").textContent.includes("15000"));
      assert.equal(await page.locator("#deploy").getAttribute("aria-disabled"), "true");
      await page.fill("#placementRadius", "2000");
      await page.fill("#placementAngle", "40");
      await page.getByRole("button", { name: "Fit placement disc" }).click();
      await page.screenshot({ path: path.join(root, "placement-1920x1080.png") });
      await page.keyboard.press("Escape");
      await drag("hull-placement", 8500, -0.5);
      const expected = await page.evaluate(() => {
        const { state } = window.__systemUI;
        const ship = window.CbeamsPlayCommands.deploymentPositions(state.plan, state.view.arrival).find(s => s.id === state.fleetSelection);
        return { id: ship.id, fields: [ship.x, ship.y, ship.vx, ship.vy], radius: ship.placement.radiusKm, mode: ship.placement.mode };
      });
      assert.ok(Math.abs(expected.radius - 8500) < 70);
      assert.equal(expected.mode, "stationary");
      await page.waitForFunction(() => document.querySelector("#deploy").getAttribute("aria-disabled") === "false");
      await page.click("#deploy");
      await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning");
      assert.match(await page.textContent("#phaseReadout"), /SECURE ON SITE.*INITIAL WORK 3900 s/);
      assert.deepEqual(await page.evaluate(id => {
        const s = window.__systemUI.state.view.own.find(s => s.id === id);
        return [s.x, s.y, s.vx, s.vy];
      }, expected.id), expected.fields);
      await page.screenshot({ path: path.join(root, "planning-1920x1080.png") });
      assert.equal(await page.locator("#strikeEditor").count(), 0, "unused plan allocates no callout");
      await findMapObject(page, expected.id);
      await page.click("#continueRemaining");
      const openStrike = async () => {
        await page.locator("#shipOrders").press("Enter");
        await page.getByRole("menuitem", { name: "Coordinated strike…" }).press("Enter");
      };
      await openStrike();
      const choose = name => page.locator(`#strikeEditor [data-strike="${name}"]`);
      assert.equal(await choose("target").evaluate(el => el === document.activeElement), true);
      await choose("formationRole").selectOption("probe");
      await choose("applyRole").click();
      await page.waitForFunction(() => /Probe · DRAFT\s+Not applicable · cloak/.test(
        document.querySelector('[data-strike="status"]').textContent));
      await page.screenshot({ path: path.join(root, "strike-role-1920x1080.png") });
      await page.click("#clearOrders");
      await page.click("#continueRemaining");
      await openStrike();
      const setup = await page.evaluate(id => {
        const { state } = window.__systemUI, { origin } = state.view.arrival;
        const s = state.view.own.find(h => h.id === id);
        const b = state.view.bodies.reduce((near, b) => Math.hypot(b.x - origin.x, b.y - origin.y) <
          Math.hypot(near.x - origin.x, near.y - origin.y) ? b : near);
        return { body: b.id, axis: Math.atan2(s.y - b.y, s.x - b.x) * 180 / Math.PI,
          gate: Math.round(Math.hypot(s.y - b.y, s.x - b.x) - b.radius - 500) };
      }, expected.id);
      await choose("target").selectOption(`body:${setup.body}`);
      await choose("radius").fill(String(setup.gate));
      await choose("arrival").fill("100");
      await choose("axis").fill(String(setup.axis));
      assert.equal(await choose("stage").getAttribute("aria-disabled"), "true");
      await choose("solve").click();
      await page.waitForFunction(() => /Gate only.*Gate/s.test(document.querySelector('[data-strike="review"]').textContent));
      const location = await page.evaluate(id => {
        const hull = window.__systemUI.state.markers.find(m => m.kind === "ship" && m.id === id);
        const map = document.querySelector("#map").getBoundingClientRect();
        const pane = document.querySelector("#strikeEditor").getBoundingClientRect();
        const x = map.left + hull.x, y = map.top + hull.y;
        return { gap: Math.hypot(Math.max(pane.left - x, x - pane.right, 0), Math.max(pane.top - y, y - pane.bottom, 0)),
          width: pane.width, height: pane.height };
      }, expected.id);
      assert.ok(location.gap >= 12 && location.gap < 160, JSON.stringify(location));
      assert.ok(location.width <= 380 && location.height <= 600, JSON.stringify(location));
      await page.screenshot({ path: path.join(root, "strike-1920x1080.png") });
      await choose("stage").click();
      await page.waitForFunction(() => !!window.__systemUI.state.strikeStaged);
      assert.equal(await page.evaluate(() => window.__systemUI.state.view.strikePlans.length), 0);
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#strikeEditor").isVisible(), false);
      await page.click("#roll");
      await page.waitForFunction(() => (window.__systemUI.state.view.strikePlans || []).length === 1, undefined, { timeout: 60000 });
      await findMapObject(page, expected.id);
      await page.click("#continueRemaining");
      await openStrike();
      await choose("abort").click();
      await page.waitForFunction(() => window.__systemUI.state.strikeStaged?.kind === "abort-strike");
      assert.equal(await page.evaluate(() => window.__systemUI.state.view.strikePlans[0].slots[0].status), "on-plan");
      assert.deepEqual(errors, []);
    });
