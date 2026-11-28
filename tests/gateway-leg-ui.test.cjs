"use strict";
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
      const name = path.basename(url.pathname), allowed = ["system.html", "system.js", "system.css", "fleet-catalogue.js", "ordinary-parameters.js", "tactical-ui.js", "tactical-ui.css", "module-physics.js", "play-commands.js", "play-state.js", "system-formation.js"];
      if (!allowed.includes(name)) return route.fulfill({ status: 404, body: "" });
      let text = await fs.readFile(path.join(__dirname, "..", name), "utf8");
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

test("selected translate leg is filled/retargeted in place; append is explicit; invalid empty leg cannot seal", { skip: !chromium }, async () => {
  const w = world();
  Object.assign(w.ships[0], { layer: 0, x: 900000, y: 0, vx: 0, vy: 0 });
  Object.assign(w.ships[1], { x: -7000000, y: 0, vx: 0, vy: 0 });
  const browser = await launch({ chromium });
  try {
    const { page, errors } = await open(browser, w); await fs.mkdir(artifacts, { recursive: true });
    const plot = () => page.evaluate(() => window.__systemUI.state.plot.legs.map(l => ({ mode: l.mode, nodeId: l.nodeId, toLayer: l.toLayer })));
    const settled = () => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy);
    await page.selectOption("#mapObject", "a-1");
    await page.click('[data-mission="sequence"]');
    await page.click('[data-mission="translate"]');
    assert.match(await page.textContent("#plotNote"), /Choose an L0 gateway for leg 1 on the map/);
    assert.equal(await page.isDisabled("#roll"), true, "an empty translate leg cannot seal");
    const legs0 = (await plot()).length;
    await page.selectOption("#mapObject", "gate-0-1-0-0");
    assert.match(await page.textContent("#translateNode"), /^Set leg 1: L0 → L1$/);
    assert.match(await page.textContent("#appendTranslateNode"), /^Append leg 2: L0 → L1$/, "explicit append remains a separate labelled action");
    await page.screenshot({ path: path.join(artifacts, "1-fill-selected-empty-leg.png") });
    await page.focus("#translateNode"); await page.keyboard.press("Enter");
    await settled();
    assert.deepEqual(await plot(), [{ mode: "translate", nodeId: "gate-0-1-0-0", toLayer: 1 }]);
    assert.equal((await plot()).length, legs0, "fill does not append");
    assert.equal(await page.evaluate(() => window.__systemUI.state.draftError), null);
    assert.equal(await page.isDisabled("#roll"), false);

    await page.click('[data-layer="1"]');
    await page.selectOption("#mapObject", "gate-1-2-0-0");
    assert.match(await page.textContent("#translateNode"), /^Retarget leg 1: L0 → L2$/);
    assert.equal(await page.isDisabled("#translateNode"), true, "an L1 gateway cannot retarget an L0 leg");
    assert.match(await page.textContent("#gatewayNote"), /Leg 1 starts in L0/);
    assert.equal(await page.isDisabled("#appendTranslateNode"), false);
    await page.screenshot({ path: path.join(artifacts, "2-explicit-append.png") });
    await page.click("#appendTranslateNode"); await settled();
    assert.deepEqual((await plot()).map(l => l.nodeId), ["gate-0-1-0-0", "gate-1-2-0-0"]);

    await page.click('#flightLegs [data-leg="0"]');
    assert.equal(await page.inputValue("#layerSelect"), "0");
    await page.selectOption("#mapObject", "gate-0-1-0-1");
    assert.match(await page.textContent("#translateNode"), /^Retarget leg 1: L0 → L1$/);
    await page.screenshot({ path: path.join(artifacts, "3-retarget-existing-leg.png") });
    await page.click("#translateNode"); await settled();
    assert.deepEqual((await plot()).map(l => l.nodeId), ["gate-0-1-0-1", "gate-1-2-0-0"], "retarget keeps later legs and count");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 1);

    await page.selectOption("#mapObject", "gate-0-1-0-0");
    const contextTarget = await page.evaluate(() => {
      const s = window.__systemUI.state, m = s.markers.find(m => m.id === s.picked), r = document.querySelector("#map").getBoundingClientRect();
      return { x: r.left + m.x, y: r.top + m.y };
    });
    await page.mouse.click(contextTarget.x, contextTarget.y, { button: "right" });
    assert.equal(await page.locator('[data-context-action="transit"]').isVisible(), true);
    assert.equal(await page.locator('[data-context-action="append-transit"]').isVisible(), true);
    assert.equal(await page.isDisabled('[data-context-action="append-transit"]'), true);
    await page.keyboard.press("Escape");
    // Pan the picked gateway into the bottom-right corner; both actions must remain usable above the strip.
    await page.evaluate(() => {
      const ui = window.__systemUI, marker = ui.state.markers.find(m => m.id === ui.state.picked), t = ui.transform();
      const current = t.world(marker), destination = t.world({ x: t.width - 24, y: t.height - 24 });
      ui.state.follow = null; ui.state.camera.x += current.x - destination.x;
      ui.state.camera.y += current.y - destination.y; ui.draw();
    });
    const box = await page.$eval("#gatewayAction", e => e.getBoundingClientRect().toJSON());
    const strip = await page.$eval("#commitStrip", e => e.hidden ? null : e.getBoundingClientRect().toJSON());
    assert.equal(await page.locator("#gatewayAction button:visible").count(), 2, "popup carries both actions");
    assert.ok(box.height >= 28, "compact actions retain desktop hit targets");
    const gate = await page.evaluate(() => { const ui = window.__systemUI, m = ui.state.markers.find(g => g.id === ui.state.picked),
      c = document.querySelector("canvas").getBoundingClientRect(); return { x: c.left + m.x, y: c.top + m.y }; });
    assert.ok(gate.x < box.left || gate.x > box.right || gate.y < box.top || gate.y > box.bottom, `popup must not cover its gateway ${JSON.stringify({ gate, box })}`);
    const panel = await page.$eval(".planner", e => e.getBoundingClientRect().toJSON());
    assert.ok(box.right <= panel.left || box.left >= panel.right || box.bottom <= panel.top || box.top >= panel.bottom,
      `popup must not cover selected-ship controls ${JSON.stringify({ box, panel })}`);
    assert.ok(box.right <= 1920 && box.bottom <= (strip ? strip.top : 1080), JSON.stringify({ box, strip }));
    await page.screenshot({ path: path.join(artifacts, "4-edge-popup-above-strip.png") });
    assert.equal(await page.isDisabled("#appendTranslateNode"), true);
    assert.match(await page.textContent("#gatewayNote"), /A new leg 3 would start in L2/, "edge popup keeps its explanatory note visible");
    const retarget = await page.$eval("#translateNode", e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2,
      top: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === e }; });
    assert.ok(retarget.top, "retarget action is not covered at the map edge");
    await page.mouse.click(retarget.x, retarget.y); await settled();
    assert.deepEqual((await plot()).map(l => l.nodeId), ["gate-0-1-0-0", "gate-1-2-0-0"], "pointer retarget at the edge keeps later legs");
    await page.selectOption("#mapObject", "gate-0-1-0-1");
    await page.focus("#translateNode"); await page.keyboard.press("Enter"); await settled();
    assert.deepEqual((await plot()).map(l => l.nodeId), ["gate-0-1-0-1", "gate-1-2-0-0"], "keyboard retarget at the edge keeps later legs");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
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
      await page.click("[data-glossary]");
      await page.screenshot({ path: path.join(artifacts, `glossary-${name}.png`) });
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
});

test("explicit body targeting sets the intended moon for standalone and selected sequence legs without appending or committing", { skip: !chromium }, async () => {
  const w = world(), moon = S.observe(w, "a").bodies.find(b => b.id === "planet-4-moon-2");
  // Lead in low orbit beside Rime 2: its ship glyph overlaps the moon at system zoom, as in the observed trial.
  Object.assign(w.ships[0], { layer: 0, x: moon.x + 200, y: moon.y, vx: 0, vy: 0 });
  const browser = await launch({ chromium });
  try {
    const { page, errors } = await open(browser, w); await fs.mkdir(artifacts, { recursive: true });
    const ui = expr => page.evaluate(expr);
    const settled = () => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy);
    await page.selectOption("#mapObject", "a-1");
    await page.click('[data-mission="rendezvous"]'); await settled();
    await page.selectOption("#destination", "planet-4");
    await settled();
    // Generic selection focuses only; it never retargets an order.
    await page.selectOption("#mapObject", "planet-4-moon-1");
    assert.equal(await page.inputValue("#destination"), "planet-4", "selection is not targeting");

    await page.click("#pickTarget");
    assert.equal(await ui(() => window.__systemUI.state.targeting), true);
    await page.selectOption("#mapObject", "planet-4-moon-2");
    await settled();
    assert.equal(await page.inputValue("#destination"), "planet-4-moon-2", "object list is the keyboard equivalent of an explicit body pick");
    assert.deepEqual(await ui(() => ({ targeting: window.__systemUI.state.targeting, plot: window.__systemUI.state.plot,
      mission: document.querySelector("#mission").value, submitted: window.__systemUI.state.view.submitted,
      body: window.__systemUI.state.groups[0]?.flight.bodyId })),
      { targeting: false, plot: null, mission: "rendezvous", submitted: false, body: "planet-4-moon-2" });
    await page.screenshot({ path: path.join(artifacts, "5-standalone-moon-target.png") });

    // Pointer pick near an overlapping own ship glyph chooses the moon, not the ship.
    await page.selectOption("#destination", "planet-4"); await settled();
    for (let i = 0; i < 12; i++) {
      const gap = await ui(() => { const m = window.__systemUI.state.markers, a = m.find(x => x.id === "planet-4-moon-2"), b = m.find(x => x.id === "a-1" && x.kind === "ship");
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity; });
      if (gap < 12) break;
      await page.click("#zoomOut");
    }
    const point = await ui(() => { const m = window.__systemUI.state.markers, a = m.find(x => x.id === "planet-4-moon-2"), b = m.find(x => x.id === "a-1" && x.kind === "ship"),
      c = document.querySelector("canvas").getBoundingClientRect();
      return { x: c.left + a.x + (b.x - a.x) * .6, y: c.top + a.y + (b.y - a.y) * .6, gap: Math.hypot(a.x - b.x, a.y - b.y) }; });
    assert.ok(point.gap < 12, `ship glyph overlaps the moon target ${point.gap}`);
    await page.click("#pickTarget");
    await page.mouse.click(point.x, point.y); await settled();
    assert.equal(await page.inputValue("#destination"), "planet-4-moon-2", "pointer body pick ignores the overlapping ship glyph");
    assert.equal(await ui(() => [...window.__systemUI.state.selected].join()), "a-1");

    // Selected sequence leg: append explicitly, then retarget that same leg in place.
    await page.click('[data-mission="sequence"]'); await settled();
    const legs0 = await ui(() => window.__systemUI.state.plot.legs.length);
    await page.click('[data-mission="rendezvous"]');
    await page.selectOption("#mapObject", "planet-4-moon-1"); await settled();
    const legs = () => ui(() => window.__systemUI.state.plot.legs.map(l => ({ mode: l.mode, bodyId: l.bodyId })));
    assert.equal((await legs()).length, legs0 + 1);
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: "planet-4-moon-1" });
    await page.click(`#flightLegs [data-leg="${legs0}"]`);
    assert.equal(await page.isVisible("#pickTarget"), true, "selected body leg keeps a reachable target picker");
    assert.match(await page.getAttribute("#pickTarget", "aria-label"), new RegExp(`Choose leg ${legs0 + 1} target on map`));
    await page.focus("#pickTarget"); await page.keyboard.press("Enter");
    await page.focus("#mapObject-combobox"); await page.selectOption("#mapObject", "planet-4-moon-2"); await settled();
    assert.equal((await legs()).length, legs0 + 1, "retarget does not append");
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: "planet-4-moon-2" });
    assert.match(await page.textContent("#flightReadout"), /Rime 2/, "chosen body is confirmed beside the leg");
    assert.equal(await ui(() => window.__systemUI.state.plot.index), legs0, "list completion keeps the edited leg selected");
    assert.equal(await page.evaluate(() => document.activeElement.id), "mapObject-combobox", "list completion keeps keyboard focus");
    await page.screenshot({ path: path.join(artifacts, "6-sequence-leg-moon-retarget.png") });
    await page.click("#pickTarget"); await page.click("#pickTarget");
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: "planet-4-moon-2" }, "Cancel targeting leaves the leg unchanged");
    await page.click("#pickTarget"); await page.focus("canvas"); await page.keyboard.press("Escape");
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: "planet-4-moon-2" }, "Escape cancels without changing the leg");
    assert.equal(await ui(() => window.__systemUI.state.targeting || window.__systemUI.state.view.submitted), false);

    // Keyboard only: browsing does not target, Enter sets, Escape from either picker control cancels exactly.
    const picker = () => ui(() => ({ targeting: window.__systemUI.state.targeting, label: document.querySelector("#mapObject").getAttribute("aria-label"),
      roll: document.querySelector("#roll").getAttribute("aria-disabled") === "true", submitted: window.__systemUI.state.view.submitted }));
    await page.click(`#flightLegs [data-leg="${legs0}"]`);
    await page.focus("#pickTarget"); await page.keyboard.press("Enter");
    assert.equal(await page.inputValue("#mapObject"), "", "picker starts at its placeholder");
    assert.match((await picker()).label, new RegExp(`^Choose public body for leg ${legs0 + 1}`));
    assert.equal((await picker()).roll, true, "a pending target pick cannot seal the provisional body");
    await page.focus("#mapObject-combobox"); await page.keyboard.type("Rime");
    const activeOption = await page.getAttribute("#mapObject-combobox", "aria-activedescendant");
    assert.match(await page.textContent("#" + activeOption), /^Rime(?: [12])? · L0$/);
    const activeBody = await page.locator("#" + activeOption).evaluate(option =>
      document.querySelector("#mapObject").options[Number(option.dataset.index)].value);
    assert.equal(await page.inputValue("#mapObject"), "", "browsing does not commit the list value");
    assert.equal((await picker()).targeting, true, "keyboard browsing does not choose");
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: "planet-4-moon-2" });
    await page.keyboard.press("Enter"); await settled();
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: activeBody }, "Enter sets the browsed body on the selected leg");
    assert.equal(await ui(() => window.__systemUI.state.plot.index), legs0, "keyboard completion keeps the edited leg selected");
    assert.equal((await legs()).length, legs0 + 1);
    assert.deepEqual(await picker(), { targeting: false, label: "Select map object", roll: false, submitted: false });
    await page.focus("#pickTarget"); await page.keyboard.press("Enter");
    await page.focus("#mapObject-combobox"); await page.keyboard.type("Ember"); await page.keyboard.press("Escape");
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: activeBody }, "Escape from the object list cancels");
    assert.equal((await picker()).targeting, false);
    await page.focus("#pickTarget"); await page.keyboard.press("Enter"); await page.keyboard.press("Escape");
    assert.equal((await picker()).targeting, false, "Escape from the target button cancels");
    await page.click('[data-mission="rendezvous"]');
    assert.equal((await legs()).length, legs0 + 2);
    assert.equal((await picker()).roll, true, "a new body leg awaiting its target cannot seal");
    await page.focus("#mapObject-combobox"); await page.keyboard.press("Escape"); await settled();
    assert.equal((await legs()).length, legs0 + 1, "Escape removes the unpicked new leg without other changes");
    assert.deepEqual((await legs()).at(-1), { mode: "orbit", bodyId: activeBody });
    assert.deepEqual(await picker(), { targeting: false, label: "Select map object", roll: false, submitted: false });
    await page.screenshot({ path: path.join(artifacts, "7-keyboard-pick-and-escape.png") });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
