"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), UI = require("../tactical-ui.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

test("layer-local map, faded choices and selected route context", { skip: !chromium, timeout: 90000 }, async t => {
  const w = S.create(1573, 125);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const browser = await launch({ chromium }), page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    await page.route("http://layers.test/**", async route => {
      if (await require("./ux/font-route.cjs")(route)) return;
      const url = new URL(route.request().url());
      if (url.pathname.startsWith("/api/")) {
        const body = url.pathname.endsWith("/preview") ?
          S.preview(w, "a", route.request().postDataJSON().command, { horizon: 900 }) :
          { ...S.observe(w, "a"), matchId: "fixture", submitted: false };
        return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      }
      const name = path.basename(url.pathname);
      if (!["system.html", "system.js", "system.css", "fleet-catalogue.js", "ordinary-parameters.js", "tactical-ui.js", "tactical-ui.css", "module-physics.js", "play-commands.js", "play-state.js", "system-formation.js"].includes(name))
        return route.fulfill({ status: 404, body: "" });
      let body = await fs.readFile(path.join(__dirname, "..", name), "utf8");
      if (name === "system.html") body = body.replace('<script src="system.js">', '<script>window.CBEAMS_BUILD={id:"fixture"};</script><script src="system.js">');
      await route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body });
    });
    await page.addInitScript(() => localStorage.setItem("cbeams-system-player", JSON.stringify({ matchId: "fixture", side: "a", token: "fixture", url: location.origin })));
    await page.goto("http://layers.test/system.html");
    const ready = () => page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !window.__systemUI.state.busy);
    await ready(); await page.click("#fit");
    const drawing = () => page.evaluate(() => ({ ...window.__systemUI.state.layerDrawing,
      labels: window.__systemUI.state.labelBounds.map(l => l.text) }));
    const choices = () => page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-system-display")).fadedLayers);

    await t.test("L2 default hides nonlocal bodies, orbits, labels and selectable objects", async () => {
      const d = await drawing();
      assert.deepEqual(d.bodies, []); assert.deepEqual(d.orbits, []);
      assert.ok(d.gateways.every(g => g.layer === 2));
      assert.equal(d.labels.some(l => /Ember|L0|L1/.test(l)), false);
      assert.equal(await page.getAttribute('[data-faded-layer="2"]', "aria-disabled"), "true");
    });
    await t.test("L0 faded is unlabelled, unglowed and persistent", async () => {
      await page.click('[data-faded-layer="0"]');
      let d = await drawing();
      assert.ok(d.bodies.length > 1); assert.ok(d.orbits.length > 1);
      assert.ok(d.bodies.every(b => b.layer === 0 && b.alpha >= .35 && b.alpha <= .45 &&
        b.shape === UI.mapGlyphKind(w.bodies.find(body => body.id === b.id))));
      assert.ok(d.bodies.every(b => b.radius >= 8));
      assert.ok(d.orbits.every(b => b.alpha >= .35 && b.alpha <= .45));
      assert.equal(d.labels.some(l => /Ember|L0/.test(l)), false);
      const alpha = await page.evaluate(() => {
        const canvas = document.querySelector("#map"), ctx = canvas.getContext("2d"), strokes = [];
        const stroke = ctx.stroke;
        ctx.stroke = function () {
          strokes.push({ alpha: this.globalAlpha, glow: this.shadowBlur, color: this.strokeStyle, dash: this.getLineDash() });
          return stroke.call(this);
        };
        window.__systemUI.draw(); ctx.stroke = stroke;
        return strokes.filter(s => s.alpha < .75);
      });
      assert.ok(alpha.length); assert.ok(alpha.every(s => s.glow === 0));
      assert.ok(alpha.some(s => s.alpha >= .35 && s.alpha <= .45 && s.color === "#ffbd38" && s.dash.join() === "5,6"),
        "faded orbital references do not compound transparent stroke colours with the layer alpha");
      const glyphs = await page.evaluate(() => {
        const ui = window.TacticalUI, glyph = ui.mapGlyph, calls = [];
        ui.mapGlyph = (ctx, body, point, radius, options) => {
          calls.push({ kind: ui.mapGlyphKind(body), alpha: ctx.globalAlpha, glow: options?.glow });
          return glyph(ctx, body, point, radius, options);
        };
        try { window.__systemUI.draw(); } finally { ui.mapGlyph = glyph; }
        return calls.filter(c => c.alpha < 1);
      });
      assert.ok(glyphs.length); assert.ok(glyphs.every(g => g.glow === false && g.alpha >= .35 && g.alpha <= .45),
        "crossLayerStyle supplies the shared glyph helper's alpha and unglowed mode");
      const remembered = await choices(); await page.reload(); await ready(); await page.click("#fit");
      assert.deepEqual(await choices(), remembered);
      assert.ok((await drawing()).bodies.length > 1);
    });
    await t.test("L masks and restores per-layer choices; text/modal focus and conflicts are respected", async () => {
      const remembered = await choices();
      await page.locator("#map").focus(); await page.keyboard.press("l");
      assert.deepEqual((await drawing()).bodies, []);
      assert.deepEqual(await choices(), remembered);
      await page.keyboard.press("l"); assert.ok((await drawing()).bodies.length);
      assert.deepEqual(await choices(), remembered);
      await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="displayDialog"]');
      await page.uncheck('[data-display-layer="0"]');
      assert.equal(await page.locator('[data-overlay="allLayers"]').isChecked(), false);
      await page.check('[data-display-layer="0"]');
      assert.equal(await page.locator('[data-overlay="allLayers"]').isChecked(), true);
      assert.equal(await page.getAttribute('[data-faded-layer="0"]', "aria-pressed"), "true");
      await page.locator('[data-key="fit"]').focus(); await page.keyboard.press("l");
      assert.equal(await page.getAttribute("#allLayers", "aria-pressed"), "true");
      await page.fill('[data-key="fit"]', "l"); await page.locator('[data-key="fit"]').press("Tab");
      assert.equal(await page.locator('[data-key="fit"]').evaluate(e => e.checkValidity()), false);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-system-display")).keys.fit), "f");
      await page.keyboard.press("Escape"); await page.locator("#map").focus(); await page.keyboard.press("l");
    });
    await t.test("selected off-layer body and waypoint context do not change explicit choices", async () => {
      const remembered = await choices();
      await page.evaluate(() => {
        const s = window.__systemUI.state;
        s.selected.add(s.view.own[0].id);
        s.plot = { shipId: s.view.own[0].id, index: 0, legs: [
          { mode: "orbit", bodyId: "planet-1", altitude: 80, timeout: 21600 },
          { mode: "waypoint", point: { x: 100000, y: 100000, layer: 1 }, timeout: 21600 },
        ] };
        window.__systemUI.draw();
      });
      const d = await drawing();
      assert.deepEqual(d.bodies.map(b => b.id), ["planet-1"]);
      assert.deepEqual(d.orbits.map(b => b.id), ["planet-1"]);
      assert.ok(d.bodies[0].alpha > .45 && d.bodies[0].alpha < 1);
      assert.ok(d.orbits[0].alpha > .45 && d.orbits[0].alpha < 1);
      const orbit = await page.evaluate(() => {
        const ui = window.__systemUI, ctx = document.querySelector("#map").getContext("2d"), arcs = [];
        const parent = ui.state.view.bodies.find(b => b.id === "star"), center = ui.transform().point({ ...parent, layer: 0 });
        const arc = ctx.arc;
        ctx.arc = function (x, y, radius, start, end) {
          if (Math.hypot(x - center.x, y - center.y) < .1)
            arcs.push({ start, end, alpha: this.globalAlpha, glow: this.shadowBlur, dash: this.getLineDash() });
          return arc.apply(this, arguments);
        };
        try { ui.draw(); } finally { ctx.arc = arc; }
        return arcs.find(a => a.alpha > .45 && a.alpha < 1 && a.dash.length);
      });
      assert.ok(orbit, "selected target retains its full faded orbit");
      assert.equal(orbit.start, 0); assert.equal(orbit.end, Math.PI * 2); assert.equal(orbit.glow, 0);
      assert.equal(d.labels.filter(text => text === "Ember · L0").length, 1);
      const target = await page.evaluate(() => window.__systemUI.state.fadedMarkers.find(m => m.id === "planet-1" && m.kind === "body"));
      await page.mouse.move(target.x, target.y);
      assert.equal((await drawing()).labels.filter(text => text === "Ember · L0").length, 1, "hover does not repeat the active target label");
      await page.mouse.move(20, 80);
      assert.ok(await page.evaluate(() => {
        const labels = window.__systemUI.state.labelBounds, target = labels.find(l => l.text === "Ember · L0");
        return !labels.some(l => l !== target && l.x < target.x + target.w && l.x + l.w > target.x &&
          l.y < target.y + target.h && l.y + l.h > target.y);
      }), "active target label clears other labels");
      assert.ok(await page.evaluate(() => window.__systemUI.state.fadedMarkers.some(m => m.kind === "waypoint")));
      assert.deepEqual(await choices(), remembered);
      await page.evaluate(() => { window.__systemUI.state.selected.clear(); window.__systemUI.state.plot = null; window.__systemUI.draw(); });
      assert.deepEqual((await drawing()).bodies, []);
      assert.deepEqual(await choices(), remembered);
    });
    await t.test("faded objects pass clicks through and show their layer only on hover", async () => {
      await page.click('[data-faded-layer="0"]');
      const q = await page.evaluate(() => {
        const ui = window.__systemUI, s = ui.state, body = s.view.bodies.find(b => b.id === "planet-1");
        const k = s.view.rules.layerScales[s.layer];
        Object.assign(s.view.own[0], { x: body.x * k, y: body.y * k });
        ui.draw(); return ui.transform().point({ ...body, layer: 0 });
      });
      await page.mouse.click(q.x, q.y);
      assert.ok(await page.evaluate(() => window.__systemUI.state.selected.has(window.__systemUI.state.view.own[0].id)));
      assert.equal(await page.evaluate(() => window.__systemUI.state.picked), "a-1");
      await page.click("#clearSelection");
      const moon = await page.evaluate(() => window.__systemUI.state.fadedMarkers.find(m => m.kind === "body" && m.id === "planet-4"));
      await page.mouse.move(moon.x, moon.y);
      assert.ok((await drawing()).labels.some(l => / · L0$/.test(l)));
      await page.mouse.click(moon.x, moon.y);
      assert.equal(await page.inputValue("#layerSelect"), "2");
      assert.equal(await page.evaluate(() => window.__systemUI.state.selected.size), 0);
      await page.mouse.move(20, 20); assert.equal((await drawing()).labels.some(l => / · L0$/.test(l)), false);
    });
    await t.test("segmented routes label gateway departure and arrival without drawing other segments", async () => {
      await page.locator("#map").focus(); await page.keyboard.press("l");
      await page.evaluate(() => {
        const s = window.__systemUI.state, gateway = s.view.gateways.find(g => g.layer === 2);
        const end = s.view.gateways.find(g => g.id === gateway.id && g.layer === 1);
        s.standingPaths = [{ id: s.view.own[0].id, points: [
          { ...gateway, x: gateway.x - 1000, time: 0, segment: 0 },
          { ...gateway, time: 10, segment: 0 }, { ...end, time: 10, segment: 1 },
          { ...end, x: end.x + 1000, time: 20, segment: 1 },
        ] }];
        s.view.own[0].flight = { mode: "sequence", legs: [
          { mode: "translate", nodeId: gateway.id, toLayer: 1 },
          { mode: "orbit", bodyId: "planet-1", altitude: 80 },
        ] };
        window.__systemUI.draw();
      });
      assert.ok((await drawing()).stubs.some(s => s.text === "→ L1 · Ember"));
      assert.ok((await drawing()).paths.every(p => p.layer === 2));
      await page.keyboard.press("1");
      assert.ok((await drawing()).stubs.some(s => s.text === "L2 →"));
      assert.ok((await drawing()).paths.every(p => p.layer === 1));
      await page.evaluate(() => {
        const s = window.__systemUI.state;
        s.view.own[0].flight = { mode: "crash-translate", toLayer: 1 };
        window.__systemUI.draw();
      });
      assert.deepEqual((await drawing()).stubs, [], "emergency translation never invents a gateway");
    });
    await t.test("plotting hover names local gateway destinations; L0 remains layer-local", async () => {
      await page.locator("#map").focus(); await page.keyboard.press("2");
      const marker = await page.evaluate(() => {
        const s = window.__systemUI.state;
        s.plot = { shipId: s.view.own[0].id, index: 0, legs: [{ mode: "coast" }] };
        window.__systemUI.draw();
        return s.markers.find(m => m.kind === "gateway" && !s.markers.some(other =>
          other.kind !== "gateway" && Math.hypot(other.x - m.x, other.y - m.y) < 25));
      });
      await page.mouse.move(marker.x, marker.y);
      assert.ok((await drawing()).labels.includes("L2 → L1"));
      await page.mouse.move(20, 20);
      assert.equal((await drawing()).labels.includes("L2 → L1"), false);
      await page.keyboard.press("0");
      const d = await drawing();
      assert.ok(d.bodies.length); assert.ok(d.orbits.length);
      assert.ok(d.gateways.every(g => g.layer === 0));
      assert.ok(await page.evaluate(() => window.__systemUI.state.markers.every(m => !m.otherLayer)));
    });
    await t.test("Objects retains the considered public body while clearing ship selection hides route controls", async () => {
      await page.evaluate(() => {
        const s = window.__systemUI.state;
        s.plot = null; s.view.own[0].flight = { mode: "coast" };
      });
      await page.locator("#map").focus(); await page.keyboard.press("2");
      await page.selectOption("#mapObject", "a-1");
      await page.locator("#map").focus(); await page.keyboard.press("0");
      await page.selectOption("#mapObject", "planet-1");
      await page.locator("#map").focus(); await page.keyboard.press("2");
      assert.equal(await page.inputValue("#mapObject"), "planet-1");
      assert.equal(await page.textContent("#mapObject-combobox"), w.bodies.find(b => b.id === "planet-1").name + " · L0");
      assert.equal(await page.inputValue("#layerSelect"), "2");
      assert.equal(await page.isVisible("#publicRoutes"), true);
      await page.click("#clearSelection"); await page.locator("#map").focus(); await page.keyboard.press("0");
      assert.equal(await page.inputValue("#mapObject"), "planet-1");
      assert.equal(await page.textContent("#mapObject-combobox"), w.bodies.find(b => b.id === "planet-1").name + " · L0");
      assert.equal(await page.isVisible("#publicRoutes"), false);
    });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
