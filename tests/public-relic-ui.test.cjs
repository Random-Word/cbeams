"use strict";
const { findMapObject } = require("./helpers/browser.cjs");
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
const root = path.resolve(process.env.PUBLIC_UI_EVIDENCE_ROOT || ".test-work/public-relic-ui");
const screenshots = path.join(root, "screenshots"), measurements = [];
const idle = (page, phase) => page.waitForFunction(phase => window.__systemUI?.state.view?.phase === phase &&
  !window.__systemUI.state.busy && !window.__systemUI.state.previewing, phase);
async function capture(page, name, task) {
  const geometry = await page.evaluate(() => {
    const rect = selector => {
      const e = document.querySelector(selector);
      if (!e?.checkVisibility()) return null;
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    };
    const planner = document.querySelector(".planner");
    const tools = [...document.querySelectorAll(".mapTools > button")].filter(e => e.checkVisibility());
    const ui = window.__systemUI, canvas = document.querySelector("canvas")?.getBoundingClientRect(), panel = rect(".planner");
    const protectedIds = new Set([...(ui?.state.selected || []), ...(ui?.state.view.publicRelicSites || []).map(s => s.bodyId)]);
    const protectedTargets = (ui?.state.markers || []).filter(m => ["body", "ship"].includes(m.kind) && protectedIds.has(m.id) &&
      m.x >= 0 && m.x <= canvas.width && m.y >= 0 && m.y <= canvas.height).map(m => ({ id: m.id,
      x: canvas.x + m.x, y: canvas.y + m.y }));
    const coveredTargets = protectedTargets.filter(p => panel && p.x >= panel.x && p.x <= panel.right &&
      p.y >= panel.y && p.y <= panel.bottom);
    return { planner: rect(".planner"), status: rect("#status"), evidence: rect("#relicSummary"),
      commit: rect("#commitStrip"), warning: rect("#error"), deploy: rect("#deploy"), seal: rect("#roll"),
      plannerScroll: planner ? { client: planner.clientHeight, content: planner.scrollHeight } : null,
      scrollAreas: ["#fleetBuilder", "#fleetExampleDetail", "#orderEditor"].flatMap(selector => {
        const e = document.querySelector(selector);
        return e?.checkVisibility() ? [{ selector, clientHeight: e.clientHeight, scrollHeight: e.scrollHeight }] : [];
      }),
      toolbarRows: new Set(tools.map(e => Math.round(e.getBoundingClientRect().top))).size,
      toolTargets: tools.map(e => ({ name: e.getAttribute("aria-label"), width: e.offsetWidth, height: e.offsetHeight })),
      protectedTargets, coveredTargets,
      overflow: document.documentElement.scrollWidth > innerWidth };
  });
  assert.equal(geometry.overflow, false, `${name}: no document overflow`);
  if (geometry.toolTargets.length) assert.equal(geometry.toolbarRows, 1, `${name}: map commands remain one row`);
  for (const target of geometry.toolTargets) assert.ok(target.width >= 28 && target.height >= 28);
  assert.deepEqual(geometry.coveredTargets, [], `${name}: selected hulls and visible public sites cannot be behind the inspector`);
  if (geometry.planner) assert.ok(geometry.planner.width * geometry.planner.height / (1920 * 1080) < .20);
  if (geometry.status && geometry.evidence) {
    const a = geometry.status, b = geometry.evidence;
    assert.ok(a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y,
      `${name}: status and objective evidence cannot overlap`);
  }
  measurements.push({ name, task, ...geometry });
  await fs.mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: path.join(screenshots, name + ".png") });
}
async function saveEvidence(name, value) {
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, name + ".json"), JSON.stringify(value, null, 2) + "\n");
}



test("1920x1080 delivered cargo selection previews and validates on a hull with friendly navigation evidence",
  { skip: !chromium, timeout: 120000 }, () => deliveredCargoScenario());
async function deliveredCargoScenario() {
    const world = S.create(1573, 12);
    world.bodies = [{ id: "root", kind: "planet", radius: 1, mu: 0 }];
    world.relics.forEach(relic => Object.assign(relic, { bodyId: "root", history: [] }));
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, world.entryBearings[side], world.arrival);
      plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1); plan.speed = 0;
      for (const ship of plan.ships) ship.modules = { drive: 1, sensor: 1, capture: 1, laser: 1 };
      S.deploy(world, side, plan);
    }
    for (const [i, ship] of world.ships.entries()) {
      Object.assign(ship, { layer: 0, x: i === 2 ? 120000 : 100000, y: i === 2 ? 0 : (i ? 10000 : -10000), vx: i === 2 ? 15 : 0, vy: 0 });
      S.applyCommands(world, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "coast" },
        systems: { sensor: { mode: ship.side === "a" ? "fixed" : "off", width: Math.PI * 2, active: false }, laser: { enabled: false } } }] }, { assess: false });
    }
    const carrier = world.ships[2];
    Object.assign(world.relics[0], { kind: "carried", bodyId: null, carrierId: carrier.id,
      moduleId: carrier.inventory.find(m => m.type === "capture").id });
    S.remember(world);
    for (let i = 0; i < 3 && !S.observe(world, "a").relic.mobile.tracks.length; i++) await S.advance(world, 60);
    const cargoId = S.observe(world, "a").relic.mobile.tracks[0]?.id, shipId = "a-1";
    assert.ok(cargoId, "naturally delivered mobile cargo track");
    assert.ok(Object.keys(world.ships.find(s => s.id === shipId).receivedIntel.friendly).length, "receiver holds friendly navigation");
    const authoritative = JSON.stringify([world.ships.map(s => s.receivedIntel), world.intel.a]), boundaryId = "boundary-cargo";
    const matchId = crypto.randomUUID();
    const view = () => ({ ...S.observe(world, "a"), matchId, submitted: false, boundaryId });
    const browser = await launch({ chromium }), page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [], posted = [], responses = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    try {
      await page.route("http://cargo.test/**", async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.pathname.startsWith("/api/")) {
          if (request.method() === "GET") return route.fulfill({ json: view() });
          const input = request.postDataJSON(), action = url.pathname.split("/").at(-1); posted.push({ action, input });
          try {
            const json = action === "preview" ? S.preview(world, "a", input.command, { horizon: Math.min(input.horizon || 600, 600) }) :
              action === "orders" ? { ...view(), submitted: true, validation: S.validateCommands(world, "a", input.command) } : view();
            responses.push({ action, json: JSON.stringify(json) });
            return route.fulfill({ json });
          } catch (e) {
            responses.push({ action, error: e.message });
            return route.fulfill({ status: 400, json: { error: e.message, code: e.code, issues: e.issues } });
          }
        }
        if (url.pathname.startsWith("/fonts/")) return route.fulfill({
          contentType: "font/woff2", body: await fs.readFile(path.join(__dirname, "..", url.pathname)) });
        const name = path.basename(url.pathname);
        if (!/^[\w-]+\.(?:js|css)$/.test(name) && name !== "system.html")
          return route.fulfill({ status: 404, body: "" });
        let text = await fs.readFile(path.join(__dirname, "..", name), "utf8");
        if (name === "system.html") text = text.replace('<script src="system.js">', '<script>window.CBEAMS_BUILD={id:"cargo-world-fixture"};</script><script src="system.js">');
        return route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body: text });
      });
      await page.addInitScript(matchId => {
        localStorage.setItem("cbeams-system-player", JSON.stringify({ matchId, token: "own-fixture", side: "a", url: location.origin }));
        const interval = window.setInterval;
        window.setInterval = (fn, delay, ...args) => delay === 2500 ? (window.__boundaryRefresh = fn, 0) : interval(fn, delay, ...args);
      }, matchId);
      await page.goto("http://cargo.test/system.html"); await idle(page, "planning");
      await page.click('[data-layer="0"]');
      await findMapObject(page, shipId);
      await page.click("#fitSelection");
      await page.locator("#map").click({ position: { x: 700, y: 200 } });
      const point = await page.evaluate(id => {
        const m = window.__systemUI.state.markers.find(m => m.id === id && m.kind === "ship");
        const r = document.querySelector("canvas").getBoundingClientRect(); return { x: r.x + m.x, y: r.y + m.y };
      }, shipId);
      await page.mouse.click(point.x, point.y);
      assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]), [shipId]);
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), [], "Selecting a hull does not target cargo.");
      await page.evaluate(({ shipId, cargoId }) => {
        const ui = window.__systemUI, { state } = ui;
        const own = state.view.own.find(hull => hull.id === shipId);
        const fix = state.view.relic.mobile.tracks.find(track => track.id === cargoId).fix;
        state.camera = { x: (own.x + fix.x) / 2, y: (own.y + fix.y) / 2,
          radius: Math.hypot(own.x - fix.x, own.y - fix.y) + 2000 };
        ui.draw();
      }, { shipId, cargoId });
      const cargo = await page.evaluate(id => {
        const m = window.__systemUI.state.markers.find(m => m.id === id && m.kind === "cargo");
        const r = document.querySelector("#map").getBoundingClientRect();
        return m && { x: r.left + m.x, y: r.top + m.y };
      }, cargoId);
      assert.ok(cargo, "delivered cargo has a selectable marker");
      await page.mouse.click(cargo.x, cargo.y, { button: "right" });
      const recovery = page.locator('[data-context-action="capture"]');
      assert.ok(await recovery.isVisible(), JSON.stringify(await page.evaluate(({ x, y }) => ({
        menu: document.querySelector('[role="menu"]')?.innerText,
        hit: document.elementFromPoint(x, y)?.id,
      }), cargo)));
      await recovery.click(); await idle(page, "planning");
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups.map(g => [g.shipIds, g.flight])),
        [[[shipId], { mode: "capture", cargoId }]]);
      assert.equal(await page.evaluate(() => window.__systemUI.state.draftError), null);
      assert.equal(await page.locator("#commitPhase").getAttribute("data-signal"), "attention", "the delivered cargo interrupt remains visible");
      assert.equal(await page.locator("#error").isVisible(), false, await page.textContent("#error"));
      assert.deepEqual(posted.filter(p => p.action !== "preview"), [], "Selecting a cargo target never seals.");
      await page.click("#continueRemaining");
      assert.equal(await page.isDisabled("#roll"), false);
      await capture(page, "delivered-cargo-capture-selected", "Retask a hull with friendly navigation evidence onto a delivered cargo track.");
      await page.click("#roll");
      await page.waitForFunction(() => window.__systemUI.state.view.submitted);
      const orders = posted.filter(p => p.action === "orders");
      assert.equal(orders.length, 1);
      assert.deepEqual(orders[0].input.command.groups.map(g => [g.shipIds, g.flight]), [[[shipId], { mode: "capture", cargoId }]],
        "The seal contains only the explicitly staged capture.");
      assert.equal(JSON.parse(responses.find(r => r.action === "orders").json).validation.valid, true);
      assert.ok(responses.every(r => !r.error && !r.json.includes(`"${carrier.id}"`)), "Previews and validation reveal no hidden carrier identity.");
      assert.equal(JSON.stringify([world.ships.map(s => s.receivedIntel), world.intel.a]), authoritative,
        "Preview and validation never write authoritative receiver evidence.");
      assert.deepEqual(errors, []);
      await saveEvidence("delivered-cargo-browser-evidence", { cargoId, shipId, point, errors,
        posted: posted.map(p => ({ action: p.action, groups: p.input.command?.groups })), responses: responses.map(r => ({ action: r.action, error: r.error || null })) });
    } finally { await browser.close(); }
}
