"use strict";
const { launch, diagnostics, findMapObject, openShipTask, shipOrder } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), S = require("../system-model.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

async function fixture(browser, unified = false) {
  const w = S.create(1573, 12, unified ? { rulesVersion: 21 } : {});
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const own = w.ships.filter(s => s.side === "a");
  const gate = S.observe(w, "a").gateways.find(g => g.id === "gate-0-1-0-2" && g.layer === 1);
  const heading = Math.atan2(gate.y, gate.x);
  if (unified) own.forEach((s, i) => Object.assign(s,
    { layer: 1, x: gate.x - 9400 * Math.cos(heading) + i * 160, y: gate.y - 9400 * Math.sin(heading) + i * 300, vx: 0, vy: 0 }));
  else {
    own.forEach((s, i) => Object.assign(s, { x: 1000 + i * 300, y: i % 2 ? 150 : -150, vx: 0, vy: 0, layer: 2 }));
    Object.assign(own[2], { layer: 1 });
    own[3].inventory.filter(m => m.type === "drive").forEach(m => m.hp = 0);
  }
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [], submissions = [], previews = [];
  let delayed = false, serial = 0, sealedCommand = null;
  const problems = diagnostics(page);
  page.on("pageerror", e => errors.push(e.message));
  await page.route("http://meet.test/**", async route => {
    const name = path.basename(new URL(route.request().url()).pathname);
    if (await require("./ux/font-route.cjs")(route)) return;
    if (route.request().url().includes("/api/")) {
      const body = route.request().postDataJSON();
      try {
        let value = { ...S.observe(w, "a"), matchId: "fixture", submitted: !!sealedCommand,
          ...(sealedCommand ? { ownPending: sealedCommand } : {}) };
        if (name === "preview") {
          const n = ++serial; previews.push(body.command);
          value = S.preview(w, "a", body.command, { horizon: body.horizon });
          value.testSerial = n;
          if (delayed) await new Promise(r => setTimeout(r, n % 2 ? 500 : 30));
        }
        if (name === "orders") {
          S.validateCommands(w, "a", body.command); submissions.push(body.command);
          sealedCommand = structuredClone(body.command);
          value.submitted = true; value.ownPending = sealedCommand;
        }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(value) });
      } catch (e) { await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: e.message, issues: e.issues }) }); }
    } else if (/^[a-z0-9-]+\.(js|css|html)$/.test(name)) {
      let text = await fs.readFile(path.join(__dirname, "..", name), "utf8").catch(e => {
        if (e.code !== "ENOENT") throw e;
      });
      if (text == null) return route.fulfill({ status: 404, body: "" });
      if (name === "system.html") text = text.replace('<script src="system.js">', '<script>window.CBEAMS_BUILD={id:"fixture"};</script><script src="system.js">');
      await route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body: text });
    } else await route.fulfill({ status: 404, body: "" });
  });
  await page.addInitScript(() => localStorage.setItem("cbeams-system-player", JSON.stringify({ matchId: "fixture", side: "a", token: "fixture", url: location.origin })));
  await page.goto("http://meet.test/system.html");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !window.__systemUI.state.busy);
  if (unified) {
    await page.evaluate(gate => {
      const { state, render } = window.__systemUI;
      state.selected = new Set(state.view.own.map(s => s.id));
      state.layer = 1; state.camera = { x: gate.x, y: gate.y, radius: 40000 }; render();
    }, gate);
    return { page, problems, submissions, previews, gate };
  }
  await findMapObject(page, own[0].id);
  await page.click("#continueRemaining");
  // Roster checkboxes use the same additive selection handler as the map.
  await page.click("#setupOptions > summary");
  await page.click("#setupOptions details > summary");
  for (const s of own.slice(1, 4)) await page.locator(`[data-ship="${s.id}"]`).check({ force: true });
  await page.click("#setupOptions > summary");
  await page.click("#fitSelection");
  const marker = kind => page.evaluate(kind => {
    const m = window.__systemUI.state.markers.find(m => m.kind === kind), r = document.querySelector("#map").getBoundingClientRect();
    return m && { x: r.left + m.x, y: r.top + m.y };
  }, kind);
  const meet = async () => {
    const r = await page.locator("#map").boundingBox();
    await page.mouse.click(r.x + r.width * .57, r.y + r.height * .45, { button: "right" });
    await page.waitForSelector('[data-context-action="meet"]');
  };
  return { page, errors, submissions, previews, marker, meet, delay: () => { delayed = true; } };
}
const ready = page => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy);
test("forecast propulsive delta-v has km/s units, not a speed or minimum-cost estimate", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const ship = S.observe(w, "a").own[0], power = .2, horizon = 60;
  const result = S.preview(w, "a", { duration: horizon, groups: [{ shipIds: [ship.id], flight: { mode: "burn", heading: 0, power, duration: horizon } }] }, { horizon });
  assert.ok(Math.abs(result.paths.find(p => p.id === ship.id).propulsion.deltaV - ship.acceleration * power * horizon) < 1e-10);
});

test("six ships stage Form up → Transit → Orbit; the Formation socket edits and saves the same route", { skip: !chromium, timeout: 90000 }, async () => {
  const browser = await launch({ chromium }, { headless: true });
  try {
    const { page, problems, submissions, previews, gate } = await fixture(browser, true);
    const out = path.resolve(".test-work/unified-formation-verify");
    const route = () => page.evaluate(() => window.__systemUI.state.plot?.legs ?? []);
    const context = async id => {
      const p = await page.evaluate(id => {
        const { state } = window.__systemUI, map = document.querySelector("#map").getBoundingClientRect();
        const m = state.markers.find(m => m.id === id && !m.otherLayer);
        return m && { x: map.left + m.x, y: map.top + m.y };
      }, id);
      assert.ok(p, `Missing visible target ${id}`);
      await page.mouse.click(p.x, p.y, { button: "right" });
    };
    const activate = async key => {
      await page.locator(`[data-context-action="${key}"]`).click();
      await ready(page);
    };
    await shipOrder(page, "meet");
    await page.mouse.click(1200, 390);
    await ready(page);
    assert.equal((await route())[0].mode, "formation");
    assert.match(await page.textContent("#orderConfirmPill"), /Form up/);
    await page.click("#undoTarget"); await ready(page);
    await context(gate.id);
    assert.equal(await page.locator('[data-context-action="transit"]').count(), 1);
    await activate("meet");
    await page.click("#closeSocket");
    await context(gate.id); await activate("transit");
    await findMapObject(page, "planet-1");
    await context("planet-1"); await activate("orbit");
    assert.deepEqual((await route()).map(l => l.mode), ["formation", "translate", "orbit"]);
    await openShipTask(page, "flight");
    assert.deepEqual(await page.locator("#flightLegs [data-leg]").evaluateAll(legs => legs.map(el => el.getAttribute("aria-label"))),
      ["Leg 1: Form up", "Leg 2: translate", "Leg 3: orbit"]);
    await page.click('#flightLegs [data-leg="0"]');
    assert.match(await page.textContent("#formationLegSummary"), /spread 0 s · slowest/);
    await ready(page);
    await page.click("#editFormation");
    assert.equal(await page.isVisible("#formationEditor"), true);
    assert.equal(await page.locator("#planning").getAttribute("data-task"), "formation");
    assert.equal(await page.isVisible("#flightLegs"), false);
    assert.equal(await page.evaluate(() => window.__systemUI.state.selected.size), 6);
    assert.equal(await page.getAttribute("#roll", "aria-disabled"), "false", await page.textContent("#error"));
    assert.equal(await page.locator("#formationTokens [data-formation-ship]").count(), 6);
    const overlaps = () => page.evaluate(() => {
      const panel = document.querySelector(".planner"), r = panel.getBoundingClientRect();
      return window.TacticalUI.hudObstacles([panel]).filter(({ element }) => {
        if (element.contains(panel)) return false;
        const b = element.getBoundingClientRect();
        return r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top;
      }).map(({ element }) => element.id || element.className);
    });
    assert.deepEqual(await overlaps(), []);
    await fs.mkdir(out, { recursive: true });
    await page.mouse.move(1600, 110);
    await page.screenshot({ path: path.join(out, "formation-designer-alongside-route.png") });
    await page.getByText("Magnified slots", { exact: true }).click();
    const token = page.locator('[data-formation-ship="a-2"]');
    const box = await token.locator("circle").boundingBox(), before = previews.length;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 19, box.y + box.height / 2 + 28, { steps: 4 }); await page.mouse.up();
    await ready(page);
    assert.ok(previews.length > before);
    const custom = (await route())[0];
    assert.equal(custom.pattern, "custom");
    assert.ok(custom.offsets[1].forward < 0);
    await token.focus(); await page.keyboard.press("Shift+ArrowUp"); await ready(page);
    assert.equal((await route())[0].offsets[1].forward, custom.offsets[1].forward + 10);
    await page.locator("#formationEditor summary").filter({ hasText: "Saved layouts" }).click();
    await page.fill("#formationName", "Ember screen");
    await page.click("#saveFormation");
    assert.equal(await page.inputValue("#formationSaved"), "Ember screen");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-saved-formations"))[0].pattern), "custom");
    assert.deepEqual(await overlaps(), []);
    await page.mouse.move(1600, 110);
    await page.screenshot({ path: path.join(out, "formation-drag-and-saved.png") });
    const staged = await route();
    await page.click("#closeSocket");
    assert.deepEqual(await route(), staged);
    await page.click("#roll");
    if (await page.isVisible("#confirmSeal")) await page.click("#confirmSeal");
    await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].groups.filter(g => g.flight?.legs?.length === 3).length, 6);
    assert.deepEqual(problems, []);
  } finally { await browser.close(); }
});

test("faded gateways preserve local endpoint selection at the desktop viewport", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    {
      const { page, errors } = await fixture(browser);
      await page.click("#fit"); await page.locator("#map").focus(); await page.keyboard.press("l");
      const gateways = await page.evaluate(() => window.__systemUI.state.markers.filter(m => m.kind === "gateway"));
      assert.equal(gateways.length, 24);
      assert.equal(new Set(gateways.map(g => g.id)).size, gateways.length, "no duplicate endpoint glyphs");
      assert.ok(await page.evaluate(() => window.__systemUI.state.fadedMarkers.some(m => m.kind === "gateway")));
      assert.equal(await page.evaluate(() => window.__systemUI.state.labelBounds.some(l => /↔|shared normal-space boundary/.test(l.text))), false,
        "default projection has no gateway text badges or repeated boundary prose");
      await page.mouse.move(gateways[0].x, gateways[0].y);
      assert.equal(await page.getAttribute("#map", "title"), "Double-click: view other side (H on map).");
      await page.mouse.move(20, 20);
      assert.equal(await page.evaluate(() => window.__systemUI.state.labelBounds.some(l => /↔/.test(l.text))), false);
      await page.locator("#map").focus(); await page.keyboard.press("1");
      for (const destination of [0, 2]) {
        const middle = await page.evaluate(destination => {
          const s = window.__systemUI.state;
          return s.markers.find(m => m.kind === "gateway" && s.view.gateways.some(g => g.id === m.id && g.layer === 1 && g.toLayer === destination));
        }, destination);
        await page.mouse.click(middle.x, middle.y, { button: "right" });
        assert.equal(await page.locator('[data-context-action="transit"]').count(), 1);
        await page.keyboard.press("Escape");
      }
      assert.deepEqual(errors, []); await page.close();
    }
  } finally { await browser.close(); }
});
