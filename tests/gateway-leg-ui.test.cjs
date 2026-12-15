"use strict";
const { findMapObject, activeLayer, openShipTask } = require("./helpers/browser.cjs");
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
const artifacts = path.join(".test-work", "gateway-leg-ui");

async function open(browser, w) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const observation = () => ({ ...S.observe(w, "a"), matchId: "fixture", submitted: false });
  // In-process fixture only: no live server, credentials, match or archive.
  await page.route("http://gateway.test/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/api/")) {
      const action = url.pathname.split("/").at(-1), body = route.request().postDataJSON();
      try {
        const response = action === "preview" ? S.preview(w, "a", body.command, { horizon: body.horizon }) : observation();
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
  await page.addInitScript(() => localStorage.setItem("cbeams-system-player", JSON.stringify({ matchId: "fixture", side: "a", token: "fixture", url: location.origin })));
  await page.goto("http://gateway.test/system.html");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !window.__systemUI.state.busy, null, { timeout: 8000 })
    .catch(async e => { throw new Error(`${e.message} ${JSON.stringify(errors)} ${await page.evaluate(() => JSON.stringify({ phase: window.__systemUI?.state.view?.phase, busy: window.__systemUI?.state.busy }))}`); });
  return { page, errors };
}
function world(options = {}) {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1, ...options });
  for (const side of ["a", "b"]) { const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = p.ships.slice(0, 1); S.deploy(w, side, p); }
  return w;
}

test("Transit picks an explicit gateway; selected legs retarget in place and append stays explicit", { skip: !chromium }, async () => {
  const w = world();
  Object.assign(w.ships[0], { layer: 0, x: 900000, y: 0, vx: 0, vy: 0 });
  Object.assign(w.ships[1], { x: -7000000, y: 0, vx: 0, vy: 0 });
  const browser = await launch({ chromium });
  try {
    const { page, errors } = await open(browser, w); await fs.mkdir(artifacts, { recursive: true });
    const plot = () => page.evaluate(() => window.__systemUI.state.plot.legs.map(l => ({ mode: l.mode, nodeId: l.nodeId, toLayer: l.toLayer })));
    const settled = () => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy);
    const gatewayMenu = async id => {
      await findMapObject(page, id);
      const point = await page.evaluate(id => {
        const m = window.__systemUI.state.markers.find(m => m.id === id || m.sites?.some(s => s.id === id));
        const r = document.querySelector("#map").getBoundingClientRect();
        return m && { x: r.left + m.x, y: r.top + m.y };
      }, id);
      assert.ok(point, id);
      await page.mouse.click(point.x, point.y, { button: "right" });
      return page.getByRole("menu");
    };
    await page.click('[data-layer="0"]'); await findMapObject(page, "a-1");
    await page.click("#shipOrders"); await page.click('[data-context-action="transit-orders"]');
    assert.match(await page.textContent("#orderPickStatus"), /gateway/i);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), []);
    await findMapObject(page, "gate-0-1-0-0");
    await settled();
    await page.click("#shipOrders"); await page.click('[data-context-action="flight-edit"]');
    assert.deepEqual(await plot(), [{ mode: "translate", nodeId: "gate-0-1-0-0", toLayer: 1 }]);
    assert.equal(await page.evaluate(() => window.__systemUI.state.draftError), null);
    assert.equal(await page.isDisabled("#roll"), false);

    await page.click('[data-layer="1"]');
    let menu = await gatewayMenu("gate-1-2-0-0");
    const retargetL2 = menu.getByRole("menuitem", { name: /Retarget leg 1 · L0 → L2/ });
    const append = menu.getByRole("menuitem", { name: /Append leg 2 · L1 → L2/ });
    assert.equal(await retargetL2.getAttribute("aria-disabled"), "true", "an L1 gateway cannot retarget an L0 leg");
    assert.equal(await append.isEnabled(), true);
    await page.screenshot({ path: path.join(artifacts, "2-explicit-append.png") });
    await append.click(); await settled();
    assert.deepEqual((await plot()).map(l => l.nodeId), ["gate-0-1-0-0", "gate-1-2-0-0"]);

    await page.click('#flightLegs [data-leg="0"]');
    assert.equal(await activeLayer(page), "0");
    menu = await gatewayMenu("gate-0-1-0-1");
    await page.screenshot({ path: path.join(artifacts, "3-retarget-existing-leg.png") });
    await menu.getByRole("menuitem", { name: /Retarget leg 1 · L0 → L1/ }).press("Enter"); await settled();
    assert.deepEqual((await plot()).map(l => l.nodeId), ["gate-0-1-0-1", "gate-1-2-0-0"], "retarget keeps later legs and count");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 1);

    menu = await gatewayMenu("gate-0-1-0-0");
    assert.equal(await menu.getByRole("menuitem", { name: /Append leg 3/ }).getAttribute("aria-disabled"), "true");
    const retarget = menu.getByRole("menuitem", { name: /Retarget leg 1 · L0 → L1/ });
    const box = await retarget.boundingBox(), viewport = page.viewportSize();
    assert.ok(box.height >= 28 && box.x >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height);
    assert.equal(await page.locator("#gatewayAction").count(), 0, "the menu is the only gateway action surface");
    await retarget.click(); await settled();
    assert.deepEqual((await plot()).map(l => l.nodeId), ["gate-0-1-0-0", "gate-1-2-0-0"], "pointer retarget at the edge keeps later legs");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("Fit extends the forecast for a standing burn with only regrouping drafted", { skip: !chromium }, async () => {
  const w = world();
  Object.assign(w.ships[0], { layer: 0, x: 3000000, y: 0, vx: 0, vy: 10, flight: {
    mode: "sequence", legs: [{ mode: "coast", duration: 1200 }, { mode: "burn", heading: 0, power: .5, duration: 60 }],
  } });
  const browser = await launch({ chromium });
  const forecast = Promise.withResolvers();
  try {
    const { page, errors } = await open(browser, w);
    await findMapObject(page, "a-1");
    await openShipTask(page, "flight");
    await page.selectOption("#forecastHorizon", "900");
    await openShipTask(page, "regroup");
    await page.locator('#regroupClusters [data-physical-id="a-1:sensor-1"]').press("Space");
    await page.locator("#regroupClusters .new-cluster").press("Enter");
    await page.waitForFunction(() => {
      const { state } = window.__systemUI;
      return !state.previewing && state.paths.find(p => p.id === "a-1")?.points.at(-1)?.time === 900;
    });
    await openShipTask(page, "flight");
    const camera = () => page.evaluate(() => ({ ...window.__systemUI.state.camera }));
    const before = await camera();
    const isExtended = request => {
      if (!request.url().endsWith("/preview")) return false;
      const { command, horizon } = request.postDataJSON();
      return horizon >= 1260 && command.reconfigure?.some(op => op.kind === "separate");
    };
    await page.route("**/preview", async route => {
      if (isExtended(route.request())) await forecast.promise;
      await route.fallback();
    });
    const [request] = await Promise.all([
      page.waitForRequest(isExtended, { timeout: 5000 }),
      page.click('#flightLegs [data-leg="1"]'),
    ]);
    assert.deepEqual(request.postDataJSON().command.groups, [], "the extended forecast needs no flight draft");
    await page.click("#fitFlight");
    assert.deepEqual(await camera(), before, "Fit waits for the extended forecast");
    forecast.resolve();
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.notEqual((await camera()).radius, before.radius, "Fit frames the burn when its forecast arrives");
    assert.deepEqual(errors, []);
  } finally { forecast.resolve(); await browser.close(); }
});

test("rules help and cadence caption use the delivered match profile", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    for (const [name, options, expected] of [
      ["ordinary", { decisionCadence: "fixed-planning" }, { excavation: "3600", coupling: "300", survey: "120", caption: /^10-minute planning; interrupts wait at least 60 s\. Captains react in-turn\./ }],
    ]) {
      const { page, errors } = await open(browser, world(options));
      assert.match(await page.textContent("#cadenceNotice"), expected.caption);
      const survey = await page.$$eval('[data-rule="surveyDwell"]', els => els.map(e => e.textContent));
      assert.deepEqual(survey, [expected.survey, expected.survey], "survey evidence seconds and span share delivered surveyDwell");
      for (const rule of ["excavationDwell", "captureDwell"]) {
        const values = await page.$$eval(`[data-rule="${rule}"]`, els => els.map(e => e.textContent));
        assert.ok(values.length >= 2, "glossary and mission briefing both carry the rule");
        assert.deepEqual(new Set(values), new Set([rule === "excavationDwell" ? expected.excavation : expected.coupling]));
      }
      assert.match(await page.$eval('[data-cadence="window"]', e => e.textContent), /^10-minute$/);
      await page.click(".corner-controls > [data-glossary]");
      await page.waitForSelector(".instrument-help[open]");
      await page.screenshot({ path: path.join(artifacts, `glossary-${name}.png`) });
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
});

test("explicit body targeting stages and retargets the intended moon without an extra leg or seal", { skip: !chromium }, async () => {
  const w = world(), moon = S.observe(w, "a").bodies.find(b => b.id === "planet-4-moon-2");
  // Lead in low orbit beside Rime 2: its ship glyph overlaps the moon at system zoom, as in the observed trial.
  Object.assign(w.ships[0], { layer: 0, x: moon.x + 200, y: moon.y, vx: 0, vy: 0 });
  const browser = await launch({ chromium });
  try {
    const { page, errors } = await open(browser, w); await fs.mkdir(artifacts, { recursive: true });
    const ui = expr => page.evaluate(expr);
    const settled = () => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy);
    await page.click('[data-layer="0"]'); await findMapObject(page, "a-1");
    const orders = async id => { await page.click("#shipOrders"); await page.click(`[data-context-action="${id}"]`); };
    const legs = () => ui(() => window.__systemUI.state.plot.legs.map(l => ({ mode: l.mode, bodyId: l.bodyId })));
    await findMapObject(page, "planet-4-moon-1");
    assert.deepEqual(await ui(() => window.__systemUI.state.groups), [], "selection is not targeting");
    await orders("orbit-orders");
    assert.ok(await page.isVisible("#orderPickStatus"));
    await findMapObject(page, "planet-4-moon-2");
    await settled();
    await orders("flight-edit");
    assert.deepEqual(await legs(), [{ mode: "orbit", bodyId: "planet-4-moon-2" }]);
    await page.screenshot({ path: path.join(artifacts, "5-standalone-moon-target.png") });

    // Pointer pick near an overlapping own ship glyph chooses the moon, not the ship.
    const retarget = page.locator("#retargetLeg");
    await retarget.click(); await findMapObject(page, "planet-4"); await settled();
    for (let i = 0; i < 12; i++) {
      const gap = await ui(() => { const m = window.__systemUI.state.markers, a = m.find(x => x.id === "planet-4-moon-2"), b = m.find(x => x.id === "a-1" && x.kind === "ship");
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity; });
      if (gap < 12) break;
      await page.locator("#map").press("-");
    }
    const point = await ui(() => { const m = window.__systemUI.state.markers, a = m.find(x => x.id === "planet-4-moon-2"), b = m.find(x => x.id === "a-1" && x.kind === "ship"),
      c = document.querySelector("canvas").getBoundingClientRect();
      return { x: c.left + a.x + (b.x - a.x) * .6, y: c.top + a.y + (b.y - a.y) * .6, gap: Math.hypot(a.x - b.x, a.y - b.y) }; });
    assert.ok(point.gap < 12, `ship glyph overlaps the moon target ${point.gap}`);
    await retarget.click();
    await page.mouse.click(point.x, point.y); await settled();
    assert.deepEqual(await legs(), [{ mode: "orbit", bodyId: "planet-4-moon-2" }], "pointer body pick ignores the overlapping ship glyph");
    assert.equal(await ui(() => [...window.__systemUI.state.selected].join()), "a-1");

    assert.equal(await retarget.getAttribute("aria-label"), "Choose leg 1 target on map");
    await retarget.press("Enter");
    await findMapObject(page, "planet-4-moon-2"); await settled();
    assert.equal((await legs()).length, 1, "retarget does not append");
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: "planet-4-moon-2" });
    assert.match(await page.textContent("#flightReadout"), /Rime 2/, "chosen body is confirmed beside the leg");
    assert.equal(await ui(() => window.__systemUI.state.plot.index), 0, "list completion keeps the edited leg selected");
    assert.equal(await page.evaluate(() => document.activeElement.id), "map", "list completion returns keyboard focus to the plot");
    await page.screenshot({ path: path.join(artifacts, "6-sequence-leg-moon-retarget.png") });
    await retarget.click(); await retarget.click();
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: "planet-4-moon-2" }, "Cancel targeting leaves the leg unchanged");
    await retarget.click(); await page.focus("canvas"); await page.keyboard.press("Escape");
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: "planet-4-moon-2" }, "Escape cancels without changing the leg");
    assert.equal(await ui(() => window.__systemUI.state.targeting || window.__systemUI.state.view.submitted), false);

    // Keyboard only: browsing does not target, Enter sets, Escape from either picker control cancels exactly.
    const picker = () => ui(() => ({ targeting: window.__systemUI.state.targeting, open: !document.querySelector("#quickFindPanel").hidden,
      roll: document.querySelector("#roll").getAttribute("aria-disabled") === "true", submitted: window.__systemUI.state.view.submitted }));
    await retarget.press("Enter");
    await page.keyboard.press("/");
    assert.equal(await page.inputValue("#quickFind"), "", "picker starts at its placeholder");
    assert.equal(await page.getAttribute("#quickFind", "aria-label"), "Choose a public body");
    assert.equal((await picker()).roll, true, "a pending target pick cannot seal the provisional body");
    await page.keyboard.type("Rime");
    const activeOption = await page.getAttribute("#quickFind", "aria-activedescendant");
    assert.match(await page.textContent("#" + activeOption), /^Rime(?: [12])? · L0$/);
    const activeBody = await page.getAttribute("#" + activeOption, "data-id");
    assert.equal((await picker()).targeting, true, "keyboard browsing does not choose");
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: "planet-4-moon-2" });
    await page.keyboard.press("Enter"); await settled();
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: activeBody }, "Enter sets the browsed body on the selected leg");
    assert.equal(await ui(() => window.__systemUI.state.plot.index), 0, "keyboard completion keeps the edited leg selected");
    assert.equal((await legs()).length, 1);
    assert.deepEqual(await picker(), { targeting: false, open: false, roll: false, submitted: false });
    await retarget.press("Enter");
    await page.keyboard.press("/"); await page.keyboard.type("Ember"); await page.keyboard.press("Escape");
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: activeBody }, "Escape from the object list cancels");
    assert.equal((await picker()).targeting, false);
    await retarget.press("Enter"); await page.keyboard.press("Escape");
    assert.equal((await picker()).targeting, false, "Escape from the target button cancels");
    await page.screenshot({ path: path.join(artifacts, "7-keyboard-pick-and-escape.png") });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
