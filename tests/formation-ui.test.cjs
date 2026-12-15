"use strict";
const { findMapObject } = require("./helpers/browser.cjs");
const { launch, diagnostics } = require("./helpers/browser.cjs");
const { acceptedReplay } = require("./helpers/accepted-replay.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), S = require("../system-model.js");
const { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
const ready = page => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy);
test("selected-ship capture approach is keyboard reachable, previews each member and rejects partial groups", { skip: !chromium }, async () => {
  const browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const w = S.create(1573, 12, { objectiveVisibility: "public-v1", relicCount: 3, victoryTarget: 2 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
    plan.ships.forEach(s => { s.modules = { drive: 2, capture: 1 }; });
    S.deploy(w, side, plan);
  }
  const body = w.bodies.find(b => b.id === w.relics[0].bodyId), pose = S.bodyPose(w.bodies, body.id, 0);
  w.ships.filter(s => s.side === "a").forEach((s, i) => Object.assign(s,
    { layer: 0, x: pose.x + body.radius + 1200 + i * 500, y: pose.y + i * 300, vx: pose.vx, vy: pose.vy }));
  const errors = [], previews = [], out = path.resolve(".test-work/capture-approach/ui");
  await fs.mkdir(out, { recursive: true }); page.on("pageerror", e => errors.push(e.message));
  await page.route("http://capture.test/**", async route => {
    if (await require("./ux/font-route.cjs")(route)) return;
    const name = path.basename(new URL(route.request().url()).pathname);
    if (route.request().url().includes("/api/")) {
      try {
        const input = route.request().postDataJSON();
        let value = { ...S.observe(w, "a"), matchId: "capture-fixture", submitted: false };
        if (name === "preview") {
          previews.push(input);
          value = S.preview(w, "a", input.command, { horizon: input.horizon });
        }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(value) });
      } catch (e) {
        await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: e.message, issues: e.issues }) });
      }
    } else {
      try {
        let text = await fs.readFile(path.join(__dirname, "..", name), "utf8");
        if (name === "system.html") text = text.replace('<script src="system.js">',
          '<script>window.CBEAMS_BUILD={id:"fixture"};</script><script src="system.js">');
        await route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body: text });
      } catch { await route.fulfill({ status: 404, body: "" }); }
    }
  });
  try {
    await page.addInitScript(() => localStorage.setItem("cbeams-system-player",
      JSON.stringify({ matchId: "capture-fixture", side: "a", token: "fixture", url: location.origin })));
    await page.goto("http://capture.test/system.html");
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
    await page.evaluate(({ body, pose }) => {
      const ui = window.__systemUI;
      ui.state.layer = 0; ui.state.selected = new Set(["a-1"]);
      ui.state.camera = { x: pose.x, y: pose.y, radius: body.radius + 6000 };
      ui.render();
    }, { body, pose });
    const bodyMenu = async id => {
      await findMapObject(page, body.id);
      await page.locator("#map").press("ContextMenu");
      const action = page.locator(`[data-context-action="${id}"]`);
      await action.focus();
      return action;
    };
    const approach = await bodyMenu("capture-approach");
    assert.notEqual(await approach.getAttribute("aria-disabled"), "true");
    await approach.press("Enter"); await ready(page);
    const flight = await page.evaluate(() => window.__systemUI.state.groups.find(g => g.shipIds.includes("a-1")).flight);
    assert.deepEqual(flight.legs.map(l => l.mode), ["orbit", "capture", "orbit"]);
    assert.ok(await page.evaluate(() => window.__systemUI.state.previewResult.paths.find(p => p.id === "a-1").captureApproach.orbitArrival.geometryMet));
    await page.click("#shipOrders"); await page.click('[data-context-action="flight-edit"]');
    assert.equal(await page.isVisible("#captureApproachPreview"), true);
    assert.match(await page.textContent("#captureApproachPreview"), /Orbit .*≤160 km · 1 hull/);
    await page.screenshot({ path: path.join(out, "single-approach.png") });
    await page.evaluate(() => {
      const ui = window.__systemUI;
      ui.state.plot = null; ui.state.selected = new Set(["a-1", "a-2"]); ui.render();
    });
    const before = await page.evaluate(() => {
      const ui = window.__systemUI; ui.state.view.own[1].modules.drive = 0; ui.render(); return JSON.stringify(ui.state.groups);
    });
    const readyOrbits = await bodyMenu("capture-ready");
    assert.equal(await readyOrbits.getAttribute("aria-disabled"), "true");
    await readyOrbits.press("Enter");
    assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), before);
    assert.match(await page.getByRole("menu", { name: "Target commands" }).locator(".menu-detail").textContent(), /no drive/);
    await page.keyboard.press("Escape");
    await page.evaluate(() => { const ui = window.__systemUI; ui.state.view.own[1].modules.drive = 2; ui.render(); });
    await (await bodyMenu("capture-ready")).press("Enter"); await ready(page);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.filter(g => g.flight?.legs?.length === 1).length), 2);
    await page.screenshot({ path: path.join(out, "group-orbits.png") });
    const metrics = await page.evaluate(() => {
      const panel = document.querySelector(".planner").getBoundingClientRect();
      return { panel: { width: panel.width, height: panel.height },
        overflow: document.documentElement.scrollWidth - innerWidth,
        arrivals: window.__systemUI.state.previewResult.paths.map(p => ({ id: p.id, arrival: p.captureApproach?.orbitArrival })) };
    });
    await fs.writeFile(path.join(out, "metrics.json"), JSON.stringify(metrics, null, 2));
    assert.equal(metrics.overflow, 0); assert.equal(previews.length > 1, true); assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
test("source-pinned HTTP formation seals, preserves standing clocks and displays accepted replay frames", { skip: !chromium }, async t => {
    const out = path.resolve(".test-work/formation-ui");
    const logDir = path.resolve(".test-work", "formation-live-" + require("node:crypto").randomUUID());
    await fs.mkdir(out, { recursive: true });
    const server = createGameServer({ logDir, liveReplay: true, aiOpponent: { enabled: false }, replayOptions: { replayConcurrency: 1 } });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, browser = await launch({ chromium });
    t.after(async () => { await browser.close(); await server.shutdown(); });
    const html = await (await fetch(url + "/system.html")).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const response = await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ seed: 1573, budget: 25,
        controllers: { a: "external", b: "external" } }) });
    const made = await response.json();
    assert.equal(response.status, 201, JSON.stringify(made));
    const call = async (side, action = "", body) => {
      const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body ? "POST" : "GET", headers: { "Content-Type": "application/json",
          Authorization: `Bearer ${made.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      return result;
    };
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = diagnostics(page);
    await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
      { ...made.players.a, matchId: made.matchId, url });
    await page.goto(url + "/system.html");
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
    await page.screenshot({ path: path.join(out, "09-live-assembly.png") });
    for (const side of ["a", "b"]) {
      const plan = (await call(side)).plan;
      plan.speed = 0;
      for (const group of plan.arrivalGroups || []) group.speed = 0;
      for (const ship of plan.ships) { ship.systems.sensor.mode = "off"; ship.systems.laser.enabled = false; }
      await call(side, "deploy", { plan });
    }
    await page.reload();
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
    await page.evaluate(() => {
      const ui = window.__systemUI, own = ui.state.view.own;
      ui.state.layer = 2; ui.state.camera = { x: own.reduce((n, s) => n + s.x, 0) / own.length,
        y: own.reduce((n, s) => n + s.y, 0) / own.length, radius: 50000 };
      ui.draw();
    });
    await page.click("#boxSelect");
    const box = await page.evaluate(() => {
      const r = document.querySelector("#map").getBoundingClientRect();
      const own = window.__systemUI.state.markers.filter(m => m.kind === "ship" && m.id.startsWith("a-"));
      return { x: r.left + Math.min(...own.map(m => m.x)) - 25, y: r.top + Math.min(...own.map(m => m.y)) - 25,
        right: r.left + Math.max(...own.map(m => m.x)) + 25, bottom: r.top + Math.max(...own.map(m => m.y)) + 25 };
    });
    await page.mouse.move(box.x, box.y); await page.mouse.down();
    await page.mouse.move(box.right, box.bottom, { steps: 5 }); await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__systemUI.state.selected.size), 3);
    await page.locator("#map").focus(); await page.keyboard.press("q"); await ready(page);
    const savedLayouts = () => page.locator("#formationEditor summary").filter({ hasText: /^Saved layouts$/ }).click();
    assert.equal(await page.isVisible("#formationEditor"), true);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), []);
    assert.equal(await page.evaluate(() => window.__systemUI.state.plot), null);
    await page.click('[data-formation-pattern="wedge"]');
    await page.getByText("Magnified slots", { exact: true }).click();
    await page.locator('[data-formation-ship="a-2"]').press("ArrowDown");
    await savedLayouts();
    await page.fill("#formationName", "Quiet wedge"); await page.click("#saveFormation");
    await page.reload(); await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
    const select = count => page.evaluate(count => {
      const { state, render } = window.__systemUI;
      state.selected = new Set(state.view.own.slice(0, count).map(h => h.id));
      render();
    }, count);
    await select(2);
    await page.locator("#map").press("q");
    await savedLayouts();
    await page.selectOption("#formationSaved", "Quiet wedge");
    assert.equal(await page.getAttribute('[data-formation-pattern="custom"]', "aria-pressed"), "true");
    assert.equal(await page.locator("[data-formation-ship]").count(), 2);
    await page.fill("#formationName", "Quiet pair"); await page.click("#saveFormation");
    await page.click("#closeSocket");
    await select(3);
    await page.locator("#map").press("q");
    if (!await page.isVisible("#formationSaved")) await savedLayouts();
    await page.selectOption("#formationSaved", "Quiet pair");
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), []);
    await page.click("#formUpAhead"); await ready(page);
    const layouts = await page.evaluate(() => ({ leg: window.__systemUI.state.plot.legs[0],
      saved: JSON.parse(localStorage.getItem("cbeams-saved-formations")) }));
    const pair = layouts.saved.find(row => row.name === "Quiet pair").offsets;
    assert.deepEqual(pair, layouts.saved.find(row => row.name === "Quiet wedge").offsets.slice(0, 2));
    assert.equal(layouts.leg.pattern, "custom");
    assert.equal(new Set(layouts.leg.offsets.map(slot => JSON.stringify(slot))).size, 3);
    assert.deepEqual(layouts.leg.offsets.slice(0, 2), pair);
    const mapSlot = page.getByRole("button", { name: /^Formation slot:/ }).first();
    await mapSlot.press("ArrowRight"); await ready(page);
    assert.equal(await page.evaluate(() => window.__systemUI.state.plot.legs[0].offsets[0].forward), pair[0].forward + 10);
    await mapSlot.press("ArrowLeft"); await ready(page);
    assert.equal(await page.evaluate(() => window.__systemUI.state.previewResult?.formations[0]?.allArrived),
      true, await page.textContent("#error"));
    const spacing = page.locator("#formationSpacing"), spacingValue = await spacing.inputValue();
    await page.evaluate(() => { window.formationForecast = window.__systemUI.state.paths; });
    await spacing.fill("");
    assert.equal(await spacing.getAttribute("aria-invalid"), "true");
    assert.equal(await page.evaluate(() => window.formationForecast === window.__systemUI.state.paths), true);
    await spacing.blur();
    assert.equal(await spacing.inputValue(), spacingValue);
    assert.notEqual(await spacing.getAttribute("aria-invalid"), "true");
    await page.selectOption("#duration", "60");
    await ready(page);
    assert.equal(await page.inputValue("#duration"), "60");
    await page.screenshot({ path: path.join(out, "10-live-planning.png") });
    await page.click("#roll");
    if (await page.isVisible("#confirmSeal")) await page.click("#confirmSeal");
    await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    const sealed = await call("a"), member = sealed.ownPending.groups.find(g => g.flight?.legs?.[0]?.mode === "formation");
    assert.ok(member);
    await call("b", "orders", { turn: 0, command: { duration: 60, groups: [],
      continue: (await call("b")).own.filter(s => s.editable).map(s => s.id) } });
    await page.waitForFunction(() => window.__systemUI.state.view?.turn === 1);
    assert.equal((await server.waitForSave(made.matchId)).state, "durable");
    const current = await call("a");
    assert.equal(current.turn, 1);
    assert.ok(current.own.every(s => s.flight.legs?.[0]?.mode === "formation" && s.flight.startedAt === 0));
    await page.reload();
    await page.waitForFunction(() => window.__systemUI?.state.view?.turn === 1);
    await page.locator("#awaitingOrders").focus(); await page.keyboard.press("Enter");
    await ready(page);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), []);
    if (!await page.locator("#planning").isVisible()) {
      await page.click("#shipOrders"); await page.click('[data-context-action="flight-edit"]');
    }
    assert.equal(await page.isVisible(".planner"), true, "standing formation stays in Flight");
    assert.equal(await page.locator("#flightLegs [data-leg]").count(), 1);
    await page.evaluate(() => {
      const { state, loadSelection, render } = window.__systemUI;
      state.selected = new Set(state.view.own.map(h => h.id));
      loadSelection(); render();
    });
    await page.locator("#map").press("q");
    await page.locator("#map").focus(); await page.keyboard.press("f");
    const clearance = await page.evaluate(() => {
      const r = document.querySelector("#map").getBoundingClientRect();
      const panel = document.querySelector("#planning").getBoundingClientRect();
      const { state, transform } = window.__systemUI;
      const objective = transform().point(state.plot.legs[0].objective.point);
      return [...state.markers.filter(m => m.kind === "ship" && state.selected.has(m.id)), { ...objective, id: "objective" }]
        .filter(m => !(m.x >= 20 && m.x <= r.width - 20 && m.y >= 20 && m.y <= r.height - 20 &&
          !(r.left + m.x > panel.left && r.left + m.x < panel.right &&
            r.top + m.y > panel.top && r.top + m.y < panel.bottom)))
        .map(({ id, x, y }) => ({ id, x, y }));
    });
    assert.deepEqual(clearance, [], "Fit includes the formation objective and hulls, clear of the task instrument");
    await page.screenshot({ path: path.join(out, "11-live-standing.png") });
    const replayURL = `${url}/api/replays/${made.matchId}`;
    assert.equal((await fetch(replayURL)).status, 403, "active replay is operator-only");
    await call("b", "concede", { phase: "planning", turn: 1 });
    const terminal = await call("a");
    const retained = await acceptedReplay(server, url, made.matchId, build.token, terminal);
    assert.equal(retained.index.sourceHash, made.buildId);
    assert.ok(retained.frame.ships.every(s => s.flight.legs?.[0]?.mode === "formation" && s.flight.startedAt === 0));
    const replayPage = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const replayErrors = diagnostics(replayPage);
    await replayPage.goto(`${url}/replays.html?id=${made.matchId}`);
    await replayPage.waitForFunction(() => window.replayState?.().frame, null, { timeout: 60000 });
    const replay = await replayPage.evaluate(() => {
      const { index, perspective, time } = window.replayState();
      return { buildId: index.sourceHash, end: index.duration, perspective, time };
    });
    assert.deepEqual(replay, { buildId: made.buildId, end: current.time, perspective: "a", time: 0 });
    await replayPage.screenshot({ path: path.join(out, "12-live-replay.png") });
    assert.deepEqual(errors, []);
    assert.deepEqual(replayErrors, []);
    await fs.writeFile(path.join(out, "live-proof.json"), JSON.stringify({
      matchId: made.matchId, logDir, buildId: made.buildId, turn: current.turn, time: current.time,
      replay, errors, fixture: "25-point exact-budget fleet; zero entry speed, sensors/lasers off",
    }, null, 2));
  });
