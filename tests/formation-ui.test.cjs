"use strict";
const { launch } = require("./helpers/browser.cjs");
const { acceptedReplay } = require("./helpers/accepted-replay.cjs");
const { deliverContact, removeContact } = require("./helpers/delivered-contact.cjs");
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
    await page.locator('[data-mission="capture"]').focus(); await page.keyboard.press("Enter");
    await ready(page);
    await page.selectOption("#destination", body.id);
    await ready(page);
    await page.locator("#captureApproach").focus();
    assert.equal(await page.locator("#captureApproach").getAttribute("aria-disabled"), "false");
    await page.keyboard.press("Enter"); await ready(page);
    const flight = await page.evaluate(() => window.__systemUI.state.groups.find(g => g.shipIds.includes("a-1")).flight);
    assert.deepEqual(flight.legs.map(l => l.mode), ["orbit", "capture", "orbit"]);
    assert.ok(await page.evaluate(() => window.__systemUI.state.previewResult.paths.find(p => p.id === "a-1").captureApproach.orbitArrival.geometryMet));
    assert.match(await page.textContent("#routeComparison"), /capture-ready.*altitude.*velocity residual/);
    assert.equal(await page.isVisible("#captureApproachPreview"), true);
    assert.match(await page.textContent("#captureApproachPreview"), /Orbit \+.*h .*160.*residual .*8.*Δv/);
    assert.equal(await page.evaluate(() => document.activeElement.id), "trajectoryEditor");
    await page.screenshot({ path: path.join(out, "single-approach.png") });
    await page.evaluate(() => {
      const ui = window.__systemUI;
      ui.state.plot = null; ui.state.selected = new Set(["a-1", "a-2"]); ui.render();
    });
    await page.locator('[data-mission="capture"]').click(); await ready(page);
    await page.selectOption("#destination", body.id); await ready(page);
    assert.equal(await page.textContent("#captureApproach"), "Capture-ready orbits");
    const before = await page.evaluate(() => {
      const ui = window.__systemUI; ui.state.view.own[1].modules.drive = 0; ui.render(); return JSON.stringify(ui.state.groups);
    });
    assert.equal(await page.getAttribute("#captureApproach", "aria-disabled"), "true");
    await page.locator("#captureApproach").focus(); await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), before);
    assert.match(await page.getAttribute("#captureApproach", "aria-description"), /no drive/);
    await page.evaluate(() => { const ui = window.__systemUI; ui.state.view.own[1].modules.drive = 2; ui.render(); });
    await page.locator("#captureApproach").focus(); await page.keyboard.press("Enter"); await ready(page);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.filter(g => g.flight?.legs?.length === 1).length), 2);
    await page.screenshot({ path: path.join(out, "group-orbits.png") });
    const metrics = await page.evaluate(() => {
      const panel = document.querySelector(".planner").getBoundingClientRect();
      const button = document.querySelector("#captureApproach");
      return { panel: { width: panel.width, height: panel.height }, buttonVisible: !!button.getClientRects().length,
        overflow: document.documentElement.scrollWidth - innerWidth,
        arrivals: window.__systemUI.state.previewResult.paths.map(p => ({ id: p.id, arrival: p.captureApproach?.orbitArrival })) };
    });
    await fs.writeFile(path.join(out, "metrics.json"), JSON.stringify(metrics, null, 2));
    assert.equal(metrics.overflow, 0); assert.equal(previews.length > 1, true); assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
test("band selection → local formation glyph → drag, keyboard precision, stale preview and seal", { skip: !chromium }, async () => {
  const browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const w = S.create(1573, 12), errors = [], submissions = [], previews = [];
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival);
    p.ships = p.ships.slice(0, side === "a" ? 3 : 1);
    p.ships.forEach(s => { s.modules = { drive: 2, capture: 1 }; s.systems.sensor.mode = "off"; });
    S.deploy(w, side, p);
  }
  w.ships.filter(s => s.side === "a").forEach((s, i) => Object.assign(s,
    { x: 1000 + i * 1500, y: (i % 2 ? 1 : -1) * 600, vx: 0, vy: 0, layer: 2 }));
  page.on("pageerror", e => errors.push(e.message));
  let delayed = false, serial = 0;
  await page.route("http://formation.test/**", async route => {
    if (await require("./ux/font-route.cjs")(route)) return;
    const name = path.basename(new URL(route.request().url()).pathname);
    if (route.request().url().includes("/api/")) {
      try {
        const body = route.request().postDataJSON();
        let value = { ...S.observe(w, "a"), matchId: "fixture", submitted: false };
        if (name === "preview") {
          previews.push(body.command); const n = ++serial;
          value = S.preview(w, "a", body.command, { horizon: body.horizon });
          value.testSerial = n;
          if (delayed) await new Promise(r => setTimeout(r, n % 2 ? 800 : 25));
        }
        if (name === "orders") {
          S.validateCommands(w, "a", body.command); submissions.push(body.command);
          value.submitted = true; value.ownPending = body.command;
        }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(value) });
      } catch (e) {
        await route.fulfill({ status: 400, contentType: "application/json",
          body: JSON.stringify({ error: e.message, issues: e.issues }) });
      }
    } else if (/\.(js|css|html)$/.test(name)) {
      try {
        let text = await fs.readFile(path.join(__dirname, "..", name), "utf8");
        if (name === "system.html") text = text.replace('<script src="system.js">', '<script>window.CBEAMS_BUILD={id:"fixture"};</script><script src="system.js">');
        await route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body: text });
      } catch { await route.fulfill({ status: 404, body: "" }); }
    } else await route.fulfill({ status: 404, body: "" });
  });
  const out = path.resolve(__dirname, "../.test-work/formation-ui");
  await fs.mkdir(out, { recursive: true });
  try {
    await page.addInitScript(() => localStorage.setItem("cbeams-system-player",
      JSON.stringify({ matchId: "fixture", side: "a", token: "fixture", url: location.origin })));
    await page.goto("http://formation.test/system.html");
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
    await page.evaluate(() => {
      const ui = window.__systemUI;
      ui.state.layer = 2; ui.state.camera = { x: 7500, y: 0, radius: 18000 }; ui.draw();
    });
    await page.screenshot({ path: path.join(out, "01-no-selection.png") });
    await page.click("#boxSelect");
    const box = await page.evaluate(() => {
      const s = window.__systemUI.state, r = document.querySelector("#map").getBoundingClientRect();
      const m = s.markers.filter(m => m.kind === "ship" && m.id.startsWith("a-"));
      return { x: r.left + Math.min(...m.map(m => m.x)) - 30, y: r.top + Math.min(...m.map(m => m.y)) - 30,
        endX: r.left + Math.max(...m.map(m => m.x)) + 30, endY: r.top + Math.max(...m.map(m => m.y)) + 30 };
    });
    await page.mouse.move(box.x, box.y); await page.mouse.down();
    await page.mouse.move(box.endX, box.endY, { steps: 8 }); await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__systemUI.state.selected.size), 3);
    await page.screenshot({ path: path.join(out, "02-band-selection.png") });
    await page.evaluate(() => {
      const ui = window.__systemUI; ui.state.view.own[1].modules.drive = 0; ui.render();
    });
    assert.equal(await page.getAttribute("#formationApproach", "aria-disabled"), "true");
    const disabledGlyph = await page.locator("#formationApproach").boundingBox();
    await page.mouse.click(disabledGlyph.x + disabledGlyph.width / 2, disabledGlyph.y + disabledGlyph.height / 2);
    assert.equal(await page.isVisible("#formationEditor"), false, "missing propulsion cannot silently exclude a member");
    await page.evaluate(() => {
      const ui = window.__systemUI; ui.state.view.own[1].modules.drive = 2; ui.render();
    });
    await page.click("#formationApproach"); await ready(page);
    assert.equal(await page.isVisible("#formationEditor"), true);
    assert.equal(await page.locator('#formationHullTimes > span').count(), 6);
    assert.match(await page.textContent("#formationSummary"), /slowest/);
    const point = await page.evaluate(() => {
      const ui = window.__systemUI, f = ui.state.formation.flight;
      f.objective.offset = { forward: 900, lateral: 300 };
      ui.draw();
      const m = ui.state.markers.find(m => m.kind === "formation-objective");
      return { marker: { x: m.x, y: m.y }, point: f.objective.point,
        offset: window.CbeamsFormation.rotate(f.objective.offset, f.approachBearing),
        camera: ui.state.camera, rotation: ui.state.viewRotation };
    });
    const mapSize = await page.locator("#map").boundingBox();
    const scale = Math.min(mapSize.width, mapSize.height) / (2 * point.camera.radius);
    const dx = point.point.x + point.offset.x - point.camera.x;
    const dy = point.point.y + point.offset.y - point.camera.y;
    assert.ok(Math.abs(point.marker.x - (mapSize.width / 2 +
      (dx * Math.cos(point.rotation) - dy * Math.sin(point.rotation)) * scale)) < 1);
    assert.ok(Math.abs(point.marker.y - (mapSize.height / 2 -
      (dx * Math.sin(point.rotation) + dy * Math.cos(point.rotation)) * scale)) < 1);
    await page.click('[data-formation-pattern="wedge"]'); await ready(page);
    const marker = kind => page.evaluate(kind => {
      const m = window.__systemUI.state.markers.find(m => m.kind === kind), r = document.querySelector("#map").getBoundingClientRect();
      return { x: r.left + m.x, y: r.top + m.y };
    }, kind);
    const node = await marker("formation-objective");
    await page.mouse.move(node.x, node.y); await page.mouse.down();
    await page.mouse.move(node.x + 45, node.y - 20, { steps: 4 }); await page.mouse.up(); await ready(page);
    const before = await page.evaluate(() => structuredClone(window.__systemUI.state.formation.flight));
    const bearing = await marker("formation-bearing");
    await page.mouse.move(bearing.x, bearing.y); await page.mouse.down();
    await page.mouse.move(bearing.x, bearing.y + 35);
    await page.keyboard.press("Escape"); await page.mouse.up(); await ready(page);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.formation.flight), before);
    await page.click("#formationPrecision > summary");
    await page.selectOption("#formationLead", "a-2");
    await ready(page);
    await page.click('[data-formation-pattern="custom"]'); await ready(page);
    assert.equal(await page.getAttribute("#formationSpacing", "aria-disabled"), "true");
    assert.equal(await page.evaluate(() => "spacing" in window.__systemUI.state.formation.flight), false);
    const custom = '#formationOffsets [data-slot="1"][data-axis="lateral"]';
    await page.fill(custom, "725"); await ready(page);
    assert.equal(await page.evaluate(() => window.__systemUI.state.draftError), null);
    assert.equal(await page.evaluate(() => window.__systemUI.state.previewResult.paths.find(p => p.id === "a-1").formation.leadId), "a-2");
    assert.equal(await page.evaluate(() => window.__systemUI.state.formation.flight.offsets[1].lateral), 725);
    await page.screenshot({ path: path.join(out, "06-custom-slots.png") });
    await page.fill(custom, "");
    assert.equal(await page.getAttribute(custom, "aria-invalid"), "true");
    assert.equal(await page.isDisabled("#roll"), true);
    await page.click('[data-formation-pattern="wedge"]'); await ready(page);
    assert.equal(await page.getAttribute("#formationSpacing", "aria-disabled"), "false");
    assert.equal(await page.inputValue("#formationSpacing"), "500");
    assert.equal(await page.isDisabled("#roll"), false, "inactive custom fields cannot invalidate a named pattern");
    await page.fill("#formationSpacing", "");
    assert.equal(await page.isDisabled("#roll"), true);
    await page.fill("#formationSpacing", "500"); await ready(page);
    await page.selectOption("#formationLead", "a-1"); await ready(page);
    await page.fill("#formationEchelon", "20"); await ready(page);
    assert.equal(await page.evaluate(() => window.__systemUI.state.previewResult.formations[0].plannedArrivalSpreadSeconds), 40);
    delayed = true;
    await page.fill("#formationSpacing", "800");
    await page.waitForTimeout(250);
    await page.fill("#formationSpacing", "400"); await ready(page);
    await page.waitForTimeout(1000);
    assert.equal(await page.evaluate(() => window.__systemUI.state.previewResult.paths.find(p => p.formation?.shipId === "a-2").formation.slot.y),
      await page.evaluate(() => window.CbeamsFormation.rotate(window.CbeamsFormation.offsets(3, "wedge", 400)[1],
        window.__systemUI.state.formation.flight.approachBearing).y));
    await page.fill("#formationArrival", "5"); await ready(page);
    assert.equal(await page.isDisabled("#roll"), true);
    assert.equal(await page.evaluate(() => window.__systemUI.state.previewResult), null);
    assert.match(await page.textContent("#formationHullTimes"), /FORMATION_TIMING/);
    await page.screenshot({ path: path.join(out, "03-timing-failure.png") });
    await page.fill("#formationArrival", ""); await ready(page);
    await page.click("#formationPrecision > summary");
    await page.click("#formationEvidence > summary");
    await page.screenshot({ path: path.join(out, "07-preview-costs.png") });
    await page.click("#formationEvidence > summary");
    await page.screenshot({ path: path.join(out, "04-coordinated-approach.png") });
    const coverage = await page.evaluate(() => {
      const s = window.__systemUI.state, r = document.querySelector("#formationEditor").getBoundingClientRect(), map = document.querySelector("#map").getBoundingClientRect();
      return { area: r.width * r.height / (1920 * 1080), height: r.height, covered: s.markers.filter(m =>
        (m.kind === "ship" || m.kind.startsWith("formation-")) &&
        map.left + m.x > r.left && map.left + m.x < r.right && map.top + m.y > r.top && map.top + m.y < r.bottom).length };
    });
    assert.equal(coverage.covered, 0, JSON.stringify(coverage));
    assert.ok(coverage.area < .08, JSON.stringify(coverage));
    await fs.writeFile(path.join(out, "geometry.json"), JSON.stringify(coverage, null, 2));
    await page.click("#closeFormation");
    assert.equal(await page.isVisible(".planner"), true, "closing the local flight task restores ordinary ship/system tasking");
    await page.click("#advancedTasking > summary");
    await page.fill("#advanced", '{"sensor":{"active":false}}'); await ready(page);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.every(g => g.flight?.mode === "formation" && g.systems.sensor.active === false)), true);
    await page.click("#advancedTasking > summary");
    await page.locator("#map").focus(); await page.keyboard.press("Enter");
    assert.equal(await page.isVisible("#formationEditor"), true, "keyboard reopens the durable task");
    assert.equal(await page.isVisible(".planner"), false);
    assert.equal(await page.isDisabled("#roll"), false, await page.textContent("#error"));
    await page.click("#roll"); await page.waitForTimeout(300);
    if (await page.isVisible("#confirmSeal")) await page.click("#confirmSeal");
    await page.waitForTimeout(300);
    assert.equal(submissions.length, 1);
    await page.screenshot({ path: path.join(out, "05-sealed.png") });
    const standing = structuredClone(submissions[0]);
    deliverContact(w, { id: "frozen-objective", kind: "track", ownerId: "a-1", layer: 2,
      x: 18000, y: 3000, vx: 4, vy: -1, epoch: 0, deliveredAt: 0 });
    standing.groups.forEach(g => { g.flight.objective = { contactId: "frozen-objective" }; });
    S.applyCommands(w, "a", standing, { assess: false });
    removeContact(w, "a-1", "frozen-objective"); w.time = 60; w.turn++;
    await page.reload();
    await page.waitForFunction(() => window.__systemUI?.state.view?.turn === 1);
    await page.locator("#awaitingOrders").focus(); await page.keyboard.press("Enter");
    await ready(page);
    assert.equal(await page.isVisible("#formationEditor"), true,
      "standing geometry remains inspectable after its accepted contact leaves delivered tracks");
    assert.equal(Number(await page.inputValue("#formationX")), 18240);
    assert.equal(Number(await page.inputValue("#formationY")), 2940);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), [],
      "inspecting the frozen accepted objective never silently replots it");
    assert.deepEqual(errors, []);
    assert.ok(previews.length > 5);
  } finally {
    await page.screenshot({ path: path.join(out, "latest.png") });
    await fs.writeFile(path.join(out, "browser-errors.json"), JSON.stringify({ errors,
      state: await page.evaluate(() => ({ phase: window.__systemUI?.state.view?.phase,
        error: document.querySelector("#error")?.textContent, setup: document.querySelector("#setupError")?.textContent })) }, null, 2));
    await browser.close();
  }
});
test("source-pinned HTTP formation seals, preserves standing clocks and displays accepted replay frames", { skip: !chromium }, async t => {
    const out = path.resolve(".test-work/formation-ui");
    const logDir = path.resolve(".test-work", "formation-live-" + require("node:crypto").randomUUID());
    await fs.mkdir(out, { recursive: true });
    const server = createGameServer({ logDir, aiOpponent: { enabled: false }, replayOptions: { replayConcurrency: 1 } });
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
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.message));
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
    assert.equal(await page.isVisible("#formationEditor"), true);
    assert.equal(await page.evaluate(() => window.__systemUI.state.previewResult?.formations[0]?.allArrived),
      true, await page.textContent("#error"));
    await page.click("#duration-combobox");
    await page.getByRole("option", { name: "1 minutes", exact: true }).click();
    await ready(page);
    assert.equal(await page.inputValue("#duration"), "60");
    await page.screenshot({ path: path.join(out, "10-live-planning.png") });
    await page.click("#roll");
    if (await page.isVisible("#confirmSeal")) await page.click("#confirmSeal");
    await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    const sealed = await call("a"), member = sealed.ownPending.groups.find(g => g.flight?.mode === "formation");
    assert.ok(member);
    await call("b", "orders", { turn: 0, command: { duration: 60, groups: [],
      continue: (await call("b")).own.filter(s => s.editable).map(s => s.id) } });
    await page.waitForFunction(() => window.__systemUI.state.view?.turn === 1);
    assert.equal((await server.waitForSave(made.matchId)).state, "durable");
    const current = await call("a");
    assert.equal(current.turn, 1);
    assert.ok(current.own.every(s => s.flight.mode === "formation" && s.flight.startedAt === 0));
    await page.reload();
    await page.waitForFunction(() => window.__systemUI?.state.view?.turn === 1);
    await page.locator("#awaitingOrders").focus(); await page.keyboard.press("Enter");
    await ready(page);
    assert.equal(await page.evaluate(() => window.__systemUI.state.formation.standing), true);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), []);
    assert.equal(await page.isVisible(".planner"), false, "standing formation owns the active local flight task");
    await page.locator("#map").focus(); await page.keyboard.press("f");
    const clearance = await page.evaluate(() => {
      const r = document.querySelector("#map").getBoundingClientRect();
      const panel = document.querySelector("#formationEditor").getBoundingClientRect();
      return window.__systemUI.state.markers.filter(m => m.kind === "ship" || m.kind.startsWith("formation-"))
        .every(m => m.x >= 20 && m.x <= r.width - 20 && m.y >= 20 && m.y <= r.height - 20 &&
          !(r.left + m.x > panel.left && r.left + m.x < panel.right &&
            r.top + m.y > panel.top && r.top + m.y < panel.bottom));
    });
    assert.equal(clearance, true, "Fit includes the formation objective and hulls, clear of the task instrument");
    await page.screenshot({ path: path.join(out, "11-live-standing.png") });
    const replayURL = `${url}/api/replays/${made.matchId}`;
    assert.equal((await fetch(replayURL)).status, 403, "active replay is operator-only");
    await call("b", "concede", { phase: "planning", turn: 1 });
    const terminal = await call("a");
    const retained = await acceptedReplay(server, url, made.matchId, build.token, terminal);
    assert.equal(retained.index.sourceHash, made.buildId);
    assert.ok(retained.frame.ships.every(s => s.flight.mode === "formation" && s.flight.startedAt === 0));
    const replayPage = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    replayPage.on("pageerror", e => errors.push(e.message));
    await replayPage.goto(`${url}/replays.html?id=${made.matchId}`);
    await replayPage.waitForFunction(() => window.replayState?.().frame, null, { timeout: 60000 });
    const replay = await replayPage.evaluate(() => {
      const { index, perspective, time } = window.replayState();
      return { buildId: index.sourceHash, end: index.duration, perspective, time };
    });
    assert.deepEqual(replay, { buildId: made.buildId, end: current.time, perspective: "a", time: 0 });
    await replayPage.screenshot({ path: path.join(out, "12-live-replay.png") });
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(out, "live-proof.json"), JSON.stringify({
      matchId: made.matchId, logDir, buildId: made.buildId, turn: current.turn, time: current.time,
      replay, errors, fixture: "25-point exact-budget fleet; zero entry speed, sensors/lasers off",
    }, null, 2));
  });
