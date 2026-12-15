"use strict";
const { launch, findMapObject, activeLayer, clearMapSelection, openMapContext, openShipTask, shipOrder } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
test("layer selector, adjacent glyph selection, segmented plots and destructive confirmation on desktop", { skip: !chromium }, async () => {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) { const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = p.ships.slice(0, 1); S.deploy(w, side, p); }
  const gate = S.observe(w, "a").gateways.find(g => g.id === "gate-0-1-0-0" && g.layer === 0);
  Object.assign(w.ships[0], { layer: gate.layer, x: gate.x - 100000, y: gate.y, vx: 600, vy: 0 });
  Object.assign(w.ships[1], { layer: 0, x: -3000000, y: 0, vx: 0, vy: 0 });
  const observation = () => ({ ...S.observe(w, "a"), matchId: "fixture", submitted: false });
  const browser = await launch({ chromium }), page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    // All traffic is fulfilled in-process: no live server, new expedition, credentials or match archive.
    await page.route("http://compressed.test/**", async route => {
      if (await require("./ux/font-route.cjs")(route)) return;
      const url = new URL(route.request().url());
      if (url.pathname.startsWith("/api/")) {
        const action = url.pathname.split("/").at(-1), body = route.request().postDataJSON();
        let response;
        try {
          if (action === "preview") response = S.preview(w, "a", body.command, { horizon: body.horizon });
          else if (action === "orders") { S.applyCommands(w, "a", body.command); await S.advance(w, body.command.duration); response = observation(); }
          else response = observation();
          await route.fulfill({ contentType: "application/json", body: JSON.stringify(response) });
        } catch (e) {
          if (!e.issues) throw e;
          await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: e.message, code: e.code, issues: e.issues }) });
        }
      } else {
        const name = path.basename(url.pathname);
        if (!/^[a-z0-9-]+\.(js|css|html)$/.test(name)) return route.fulfill({ status: 404, body: "" });
        let text = await fs.readFile(path.join(__dirname, "..", name), "utf8").catch(e => {
          if (e.code !== "ENOENT") throw e;
        });
        if (text == null) return route.fulfill({ status: 404, body: "" });
        if (name === "system.html") text = text.replace('<script src="system.js">', '<script>window.CBEAMS_BUILD={id:"fixture"};</script><script src="system.js">');
        await route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body: text });
      }
    });
    await page.addInitScript(() => {
      localStorage.setItem("cbeams-system-player", JSON.stringify({ matchId: "fixture", side: "a", token: "fixture", url: location.origin }));
      if (!localStorage.getItem("cbeams-system-display"))
        localStorage.setItem("cbeams-system-display", JSON.stringify({ autoPlayTurns: false }));
    });
    await page.goto("http://compressed.test/system.html");
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !window.__systemUI.state.busy);
    await findMapObject(page, "a-1"); await page.click("#fitSelection");
    const drafts = () => page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
    assert.equal(await drafts(), "[]");
    await findMapObject(page, "gate-0-1-0-0");
    assert.equal(await drafts(), "[]", "selecting the node never arms or seals");
    const openGateway = () => openMapContext(page, "gate-0-1-0-0", "gateway");
    await openGateway();
    await page.locator('[data-context-action="transit"]').click();
    await page.waitForFunction(() => !window.__systemUI.state.previewing && window.__systemUI.state.paths.length);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].mode), "translate");
    assert.ok(await page.evaluate(() => window.__systemUI.state.paths[0].points.some(p => p.layer === 1)));
    const artifacts = path.join(".test-work", "compressed-validation"); await fs.mkdir(artifacts, { recursive: true });
    await page.screenshot({ path: path.join(artifacts, "compressed-gateway-desktop.png") });
    await openShipTask(page, "flight");
    const beforePlotPanel = await page.locator(".planner").boundingBox();
    await page.click("#addBurn");
    await page.waitForFunction(() => !window.__systemUI.state.previewing && window.__systemUI.state.paths.length);
    assert.equal(await activeLayer(page), "1", "new burn editor follows its planned layer");
    assert.equal(await page.locator("#socketTitle").isVisible(), true);
    const placement = await page.evaluate(before => {
      const s = window.__systemUI.state, node = s.markers.find(m => m.kind === "leg-start" && m.index === s.plot.index);
      const panel = document.querySelector(".planner").getBoundingClientRect();
      const stableSide = Math.abs(panel.left - before.x) < 2;
      const covered = s.markers.filter(m => m.kind.startsWith("leg-") && m.index === s.plot.index).some(m =>
        m.x > before.x - 20 && m.x < before.x + before.width + 20 && m.y > before.y - 20 && m.y < before.y + panel.height + 20);
      return { valid: !!node && (stableSide || covered) && panel.right <= innerWidth && panel.bottom <= innerHeight,
        before, panel: { x: panel.left, y: panel.top, w: panel.width, h: panel.height }, node, stableSide, covered };
    }, beforePlotPanel);
    assert.ok(placement.valid, `forecast controls retain their edit anchor unless the new geometry needs that space: ${JSON.stringify(placement)}`);
    await page.screenshot({ path: path.join(artifacts, "compressed-plot-desktop.png") });
    await page.click("#closeSocket");
    await page.locator('#layerStrips button[data-layer="0"]').click();
    await page.click("#shipRevert");
    await findMapObject(page, "gate-0-1-0-0");
    const empty = await drafts();
    await shipOrder(page, "crash-translate");
    assert.match(await page.textContent("#crashWarning"), /predicted loss 3 of 5/);
    await page.click("#cancelCrash"); assert.equal(await drafts(), empty, "cancel is non-destructive and creates no draft");
    await shipOrder(page, "crash-translate");
    await page.click("#confirmCrash");
    await page.waitForFunction(() => !window.__systemUI.state.previewing && window.__systemUI.state.groups.length);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.mode), "crash-translate");
    await page.click("#roll");
    await page.waitForFunction(() => window.__systemUI.state.view.own[0].layer === 1 && !window.__systemUI.state.busy);
    assert.equal(await activeLayer(page), "1", "selected own translation changes layer predictably");
    assert.equal(S.moduleCount(w.ships[0], "drive"), 2);
    assert.equal(await page.evaluate(() => window.__systemUI.state.markers.some(m => m.kind === "body")), false);
    await page.locator("#map").focus(); await page.keyboard.press("2");
    assert.equal(await activeLayer(page), "2");
    assert.ok(await page.evaluate(() => window.__systemUI.state.markers.filter(m => m.kind === "gateway").every(m =>
      window.__systemUI.state.view.gateways.some(g => g.id === m.id && g.layer === 2 && g.toLayer === 1))));
    await page.click('[data-layer="1"]'); await page.click("#fitSelection");
    await page.screenshot({ path: path.join(artifacts, "compressed-desktop.png") });
    await page.click("#fitSelection");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.locator('[data-layer="1"]').isVisible());
    await page.click('[data-layer="0"]');
    assert.equal(await page.evaluate(() => window.__systemUI.state.markers.some(m => m.kind === "ship" && m.id === "a-1" && m.otherLayer)), false, "off-layer hulls are absent from the default map");

    await clearMapSelection(page); await page.click("#fit");
    const baseline = await drafts();
    await page.evaluate(() => {
      const s = window.__systemUI.state, original = s.view.own[0];
      s.view.own.push({ ...structuredClone(original), id: "overview-ally", name: "Delivered ally", layer: 2, x: 120000, y: 80000 });
      s.view.contacts.push({ id: "overview-track", kind: "track", layer: 1, x: -400000, y: 300000, positionSigma: 5000, deliveredAt: s.view.time - 15 });
      window.__systemUI.draw();
    });
    await page.click("#openLayerDetails");
    await page.click("#allLayers"); await page.mouse.move(600, 30);
    assert.equal(await page.getAttribute("#allLayers", "aria-pressed"), "true");
    const geometry = await page.evaluate(() => {
      const s = window.__systemUI.state, rect = document.getElementById("map").getBoundingClientRect();
      const scale = Math.min(rect.width, rect.height) / (2 * s.camera.radius);
      const marker = s.fadedMarkers.find(m => m.id === "overview-ally");
      const gateways = s.markers.filter(m => m.kind === "gateway");
      const pair = gateways[0];
      const endpoints = pair && s.view.gateways.filter(g => g.id === pair.id).map(g => window.__systemUI.transform().point(g));
      return { marker, expectedX: window.__systemUI.transform().point({ x: 120000, y: 80000, layer: 2 }).x,
        track: s.fadedMarkers.find(m => m.id === "overview-track"), pair, endpoints,
        glyphCount: pair && gateways.filter(g => g.id === pair.id).length };
    });
    assert.ok(Math.abs(geometry.marker.x - geometry.expectedX) < .001, "fold coordinates are divided by delivered layer scales");
    assert.equal(geometry.track?.layer, 1, "delivered off-layer contact evidence is faded");
    assert.equal(geometry.glyphCount, 1, "only the local endpoint is selectable");
    assert.equal(geometry.endpoints.length, 2);
    assert.ok(geometry.endpoints.every(p => Math.hypot(p.x - geometry.pair.x, p.y - geometry.pair.y) < .001),
      "faded endpoints retain the coincident true scaled anchor");
    assert.match(await page.getAttribute('#layerStrips [data-layer="1"]', "aria-label"), /1 ranged/);
    await page.screenshot({ path: path.join(artifacts, "all-layers-desktop.png") });
    await page.mouse.move(geometry.marker.x, geometry.marker.y); await page.mouse.down();
    await page.mouse.move(geometry.marker.x + 30, geometry.marker.y, { steps:5 }); await page.mouse.up();
    assert.equal(await activeLayer(page), "0", "dragging across an off-layer object pans instead of navigating");
    const movedMarker = await page.evaluate(() => window.__systemUI.state.fadedMarkers.find(m => m.id === "overview-ally"));
    await page.mouse.click(movedMarker.x, movedMarker.y);
    assert.equal(await activeLayer(page), "0");
    assert.equal(await page.evaluate(() => window.__systemUI.state.selected.has("overview-ally")), false);
    assert.equal(await drafts(), baseline, "faded objects never select or change drafts");
    await page.locator("#map").focus(); await page.keyboard.press("l");
    assert.equal(await page.getAttribute("#allLayers", "aria-pressed"), "false");
    await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="displayDialog"]');
    const spare = await page.locator("input[data-key]").evaluateAll(inputs =>
      [..."zsric"].find(key => !inputs.some(input => input.value.toLowerCase() === key)));
    assert.ok(spare, "an unused custom layer binding");
    await page.fill('[data-key="allLayers"]', spare); await page.locator('[data-key="allLayers"]').press("Tab");
    await page.keyboard.press("Escape"); await page.locator("#map").focus(); await page.keyboard.press(spare);
    assert.equal(await page.getAttribute("#allLayers", "aria-pressed"), "true", "custom binding toggles all layers");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-system-display")).keys.allLayers), spare);
    await page.evaluate(() => localStorage.setItem("cbeams-system-display", JSON.stringify({
      overlays: { paths:false, orbits:true, evidence:true },
      keys: { fit:"f", burn:"l", box:"b", paths:"t", orbits:"o", evidence:"i" },
    })));
    await page.reload();
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
    assert.equal(await page.inputValue('[data-key="burn"]'), "L", "upgrading display settings preserves existing bindings");
    assert.notEqual(await page.inputValue('[data-key="allLayers"]'), "L", "new overlay binding avoids an existing custom key");
    assert.equal(await page.locator('[data-overlay="paths"]').isChecked(), false, "upgrading preserves explicit overlay choices");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
