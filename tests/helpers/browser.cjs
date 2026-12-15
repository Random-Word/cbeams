"use strict";

function launchOptions(extra = {}) {
  return {
    ...extra,
    args: ["--mute-audio", ...(extra.args ?? [])],
    ...(process.env.CBEAMS_TEST_BROWSER_CHANNEL ? { channel: process.env.CBEAMS_TEST_BROWSER_CHANNEL } : {}),
  };
}

function muteSpeech() {
  const speech = window.speechSynthesis;
  if (!speech) return;
  speech.speak = utterance => { setTimeout(() => utterance.onend?.(new Event("end")), 0); };
  speech.cancel = speech.pause = speech.resume = () => {};
}

async function configureSpeech(context) {
  await context.addInitScript(muteSpeech);
  await Promise.all(context.pages().map(page => page.evaluate(muteSpeech)));
  return context;
}

async function launch(playwright, extra = {}) {
  const browser = await playwright.chromium.launch(launchOptions(extra));
  if (process.env.CBEAMS_TEST_SPEECH !== "1") {
    // Browser.newPage also uses newContext.
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async options => configureSpeech(await newContext(options));
  }
  return browser;
}

async function launchPersistentContext(playwright, userDataDir, extra = {}) {
  const context = await playwright.chromium.launchPersistentContext(userDataDir, launchOptions(extra));
  return process.env.CBEAMS_TEST_SPEECH === "1" ? context : configureSpeech(context);
}

function diagnostics(page) {
  const problems = [];
  page.on("console", msg => { if (msg.type() === "error") problems.push(`console: ${msg.text()}`); });
  page.on("pageerror", error => problems.push(`page: ${error.message}`));
  page.on("response", response => { if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`); });
  return problems;
}

async function startGameAgainstAutopilot(page, overrides = {}) {
  await page.selectOption("#opponent", "external");
  await page.route("**/api/system/matches", async route => {
    const response = await route.fetch({
      postData: { ...route.request().postDataJSON(), ...overrides, controllers: { a: "external", b: "heuristic" } },
    });
    if (!response.ok()) return route.fulfill({ response });
    const { players, ...made } = await response.json();
    return route.fulfill({ status: response.status(), json: { ...made, players: { a: players.a } } });
  }, { times: 1 });
  await page.locator("#newMatch").click();
}

async function findMapObject(page, value) {
  const search = page.locator("#quickFind");
  if (!await search.isVisible()) await page.locator("#openQuickFind").click();
  await search.fill(value);
  const results = page.locator('#quickFindResults [role="option"]');
  const exact = results.and(page.locator(`[data-id=${JSON.stringify(value)}]`));
  await results.first().waitFor();
  await (await exact.count() ? exact.first() : results.first()).click();
}

async function activeLayer(page) {
  return page.locator('#layerStrips [aria-pressed="true"]').getAttribute("data-layer");
}

async function systemFixtureAssets(buildId) {
  const fs = require("node:fs/promises"), path = require("node:path"), root = path.join(__dirname, "../..");
  const source = await fs.readFile(path.join(root, "system.html"), "utf8");
  const assets = new Set([...source.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([\w.-]+\.(?:js|css))"/g)].map(m => m[1]));
  const html = source.replace('<script src="system.js">', `<script>window.CBEAMS_BUILD={id:${JSON.stringify(buildId)}};</script><script src="system.js">`);
  return route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === "system.html") return route.fulfill({ contentType: "text/html", body: html });
    if (!assets.has(name)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ path: path.join(root, name), contentType: name.endsWith(".js") ? "text/javascript" : "text/css" });
  };
}

async function clearMapSelection(page) {
  const point = await page.evaluate(() => {
    const map = document.querySelector("#map"), r = map.getBoundingClientRect();
    const { markers, fadedMarkers } = window.__systemUI.state;
    for (let y = .2; y <= .8; y += .1) for (let x = .75; x >= .2; x -= .1) {
      const px = x * r.width, py = y * r.height;
      if (document.elementFromPoint(r.left + px, r.top + py) === map &&
          ![...markers, ...fadedMarkers].some(m => Math.hypot(m.x - px, m.y - py) < (m.radius || 0) + 10))
        return { x: r.left + px, y: r.top + py };
    }
    throw new Error("No empty map point to clear selection");
  });
  await page.mouse.click(point.x, point.y);
}

async function shipOrder(page, action) {
  await page.locator("#shipOrders").click();
  await page.locator(`[data-context-action="${action}"]`).click();
}

async function openMapContext(page, id, kind) {
  const p = await page.evaluate(({ id, kind }) => {
    const r = document.querySelector("#map").getBoundingClientRect();
    const marker = window.__systemUI.state.markers.find(m => m.id === id && (!kind || m.kind === kind));
    if (marker) return { x: marker.x + r.left, y: marker.y + r.top };
  }, { id, kind });
  if (!p) throw new Error(`No visible ${kind || "map"} marker for ${id}`);
  await page.mouse.click(p.x, p.y, { button: "right" });
}

async function openShipTask(page, task) {
  const panel = task === "sensor" || task === "shield" || task === "ew"
    ? `[data-socket-panel="systems"][data-system="${task}"]` : `[data-socket-panel="${task}"]`;
  if (await page.locator(`#planning ${panel}`).isVisible()) return;
  const precision = { weapons: "#shipLaserPolicy", sensor: "#shipSensor", shield: "#shipShieldSync" }[task];
  if (precision) await page.locator(precision).click({ button: "right" });
  else await page.locator({ flight: "#shipFlight", ew: "#shipEw", captain: "#shipCaptain", regroup: "#shipRegroup" }[task]).click();
  await page.locator(`#planning ${panel}`).waitFor();
}

module.exports = { launchOptions, launch, launchPersistentContext, diagnostics, startGameAgainstAutopilot,
  findMapObject, activeLayer, systemFixtureAssets, clearMapSelection, shipOrder, openMapContext, openShipTask };
