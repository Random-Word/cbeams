"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const S = require("../system-model.js"), Commands = require("../play-commands.js"), Play = require("../play-state.js");
const { launch, findMapObject, openMapContext, systemFixtureAssets } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

async function fixture(browser, { group = false, layer = 2, sensor = false } = {}) {
  const world = S.create(1573, 125, { objectiveVisibility: "public-v1", relicCount: 3, victoryTarget: 2 });
  for (const side of ["a", "b"]) S.deploy(world, side, S.initialPlan(side, world.entryBearings[side], world.arrival));
  world.ships[0].layer = layer;
  if (group) {
    world.ships[1].layer = 1;
    for (const module of world.ships[2].inventory) if (module.type === "drive") module.hp = 0;
  }
  const observation = { ...S.observe(world, "a"), matchId: "fixture", submitted: false };
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(10000);
  const assets = await systemFixtureAssets("fixture"), errors = [], submissions = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("http://course.test/**", async route => {
    if (await require("./ux/font-route.cjs")(route)) return;
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return assets(route);
    const body = route.request().postDataJSON();
    try {
      if (url.pathname.endsWith("/preview")) return route.fulfill({
        json: S.preview(world, "a", body.command, { horizon: body.horizon }) });
      if (url.pathname.endsWith("/orders")) {
        S.validateCommands(world, "a", body.command);
        submissions.push(body.command);
        observation.submitted = true;
      }
      await route.fulfill({ json: observation });
    } catch (error) {
      await route.fulfill({ status: 400, json: { error: error.message, issues: error.issues } });
    }
  });
  await page.addInitScript(() => localStorage.setItem("cbeams-system-player",
    JSON.stringify({ matchId: "fixture", side: "a", token: "fixture", url: location.origin })));
  await page.goto("http://course.test/system.html");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !window.__systemUI.state.busy);
  await findMapObject(page, "a-1");
  await page.click("#continueRemaining");
  if (sensor) { await page.click("#shipSensor"); await ready(page); }
  if (group) await page.evaluate(() => {
    const ui = window.__systemUI;
    ui.state.selected = new Set(["a-1", "a-2", "a-3"]); ui.render();
  });
  await page.click('[data-layer="0"]');
  const bodyId = observation.publicRelicSites[0].bodyId;
  await findMapObject(page, bodyId);
  return { page, observation, bodyId, errors, submissions };
}

const ready = page => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy);
const drafts = page => page.evaluate(() => window.__systemUI.state.groups);

test("Coordinate checks physical arrival windows without retiming or staging the selected fleet", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, errors, submissions, bodyId, observation } = await fixture(browser);
    const original = await drafts(page);
    await page.evaluate(() => {
      const ui = window.__systemUI;
      ui.state.selected = new Set(ui.state.view.own.map(s => s.id)); ui.render();
    });
    await openMapContext(page, bodyId, "body");
    await page.locator('[data-context-action="plot-route"]').click();
    await page.click("#courseCoordinate");
    const wait = () => page.waitForFunction(() => !document.querySelector("#courseScrub").disabled);
    await wait();
    assert.match(await page.textContent("#courseGap"), /over/);
    assert.match(await page.textContent("#coursePlace"), /goal reached: 6/);
    const hulls = page.locator("#courseShips > div");
    const arrivals = await hulls.locator(".course-result").allTextContents();
    assert.notDeepEqual(arrivals, await hulls.locator("output").allTextContents());
    for (const [i, ship] of observation.own.entries()) {
      assert.match(await hulls.nth(i).textContent(), new RegExp(ship.acceleration.toFixed(3)));
      await hulls.nth(i).locator("select").selectOption(String(Math.floor(i / 2)));
    }
    await page.click("#courseGroups");
    assert.equal(await page.locator("#courseLanes button").count(), 3);
    assert.match(await page.textContent("#courseGap"), /within limit/);
    await page.fill("#courseLimit", "0");
    assert.match(await page.textContent("#courseGap"), /over/);
    await page.fill("#courseLimit", "60");
    await page.click("#courseNow");
    assert.match(await page.textContent("#coursePlace"), /L2: 6/);
    await page.locator("#courseScrub").press("ArrowRight");
    assert.notEqual(await page.inputValue("#courseScrub"), "0");
    await page.click("#courseLast");
    await fs.mkdir("ux-runs", { recursive: true });
    await page.screenshot({ path: "ux-runs/coordinate.png" });
    await page.click("#courseLocal");
    await page.locator("#courseLanes button").last().press("Enter");
    assert.match(await page.textContent("#coursePlace"), /Group 3 · goal reached: 2/);
    await page.screenshot({ path: "ux-runs/coordinate-local.png" });
    assert.equal(await page.locator("#siteCourse").evaluate(el => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight), false);
    await page.getByRole("radio").nth(1).check();
    await wait();
    assert.notDeepEqual(await hulls.locator(".course-result").allTextContents(), arrivals);
    assert.equal(await page.locator("#courseOptions .course-result:not(:empty)").count(), 2);
    await page.getByRole("radio").first().check();
    await wait();
    assert.deepEqual(await hulls.locator(".course-result").allTextContents(), arrivals);
    await page.keyboard.press("Escape");
    assert.deepEqual(await drafts(page), original);
    assert.deepEqual(submissions, []);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("Coordinate keeps unforecast ships out of gap claims and retries without changing orders", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, errors, submissions, bodyId } = await fixture(browser, { group: true });
    const original = await drafts(page);
    await openMapContext(page, bodyId, "body");
    await page.locator('[data-context-action="plot-route"]').click();
    let requests = 0;
    await page.route("**/preview", async route => {
      if (++requests === 1) return route.fulfill({ status: 503, json: { error: "Preview offline" } });
      if (requests === 2) return route.fulfill({ json: { paths: [], end: 10800 } });
      return route.fallback();
    });
    await page.click("#courseCoordinate");
    await page.waitForSelector("#courseRetry");
    assert.match(await page.textContent("#courseClock"), /Preview offline/);
    await page.click("#courseRetry");
    await page.waitForFunction(() => !document.querySelector("#courseScrub").disabled);
    assert.match(await page.textContent("#courseGap"), /unknown/);
    assert.equal(await page.getAttribute("#courseLast", "aria-disabled"), "true");
    await page.getByRole("radio").nth(1).check();
    await page.waitForFunction(() => !document.querySelector("#courseScrub").disabled);
    assert.equal(await page.getAttribute("#courseLast", "aria-disabled"), "false");
    await page.click("#courseCancel");
    assert.deepEqual(await drafts(page), original);
    assert.deepEqual(submissions, []);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("Plot route here previews alternatives before staging editable public gateway legs", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, observation, bodyId, errors, submissions } = await fixture(browser, { sensor: true });
    await fs.mkdir("ux-runs", { recursive: true });
    const camera = () => page.evaluate(() => window.__systemUI.state.camera);
    const original = await drafts(page);
    assert.ok(original[0].systems.sensor);
    const before = await camera();
    await openMapContext(page, bodyId, "body");
    await page.screenshot({ path: "ux-runs/course-menu.png" });
    await page.getByRole("menuitem", { name: /Plot route here/ }).click();
    const choices = page.getByRole("radio");
    await choices.first().waitFor();
    assert.ok(await choices.count() >= 2);
    await choices.first().press("ArrowDown");
    assert.ok(await choices.nth(1).isChecked());
    const layout = await page.evaluate(id => {
      const dialog = document.querySelector("#siteCourse"), rect = dialog.getBoundingClientRect();
      const map = document.querySelector("#map").getBoundingClientRect();
      const state = window.__systemUI.state, marker = state.markers.find(m => m.id === id);
      const x = map.left + marker.x, y = map.top + marker.y;
      return { width: rect.width, height: rect.height, overflow: dialog.scrollWidth - dialog.clientWidth,
        targetClear: x < rect.left || x > rect.right || y < rect.top || y > rect.bottom,
        row: document.querySelector("#courseOptions label").getBoundingClientRect().height };
    }, bodyId);
    assert.ok(layout.width * layout.height < 1920 * 1080 * .1 && layout.targetClear && layout.row >= 28 && !layout.overflow);
    await page.screenshot({ path: "ux-runs/course-single.png" });
    assert.deepEqual(await drafts(page), original);
    await page.keyboard.press("Escape");
    await page.waitForSelector("#siteCourse", { state: "hidden" });
    assert.deepEqual(await camera(), before);
    await page.locator("#map").press("Shift+F10");
    await page.keyboard.press("p");
    await choices.nth(1).check();
    await page.locator("#courseShips button").click();
    await page.locator("#courseStage").press("Enter");
    await ready(page);
    const route = Play.publicRoutes(Play.commander(observation), observation.own[0], bodyId).routes[1];
    const ai = Commands.compose({ phase: "orders", turn: observation.turn, command: { groups: [] } },
      { shipId: "a-1", patch: { flightPreset: { kind: "capture-approach", bodyId, capture: true,
        gateways: route.steps.map(step => step.nodeId) } } }, observation);
    assert.deepEqual((await drafts(page))[0]?.flight, ai.command.groups[0].flight, await page.textContent("#error"));
    assert.deepEqual((await drafts(page))[0].systems, original[0].systems);
    assert.equal(await page.locator("#trajectoryEditor").isVisible(), true);
    assert.equal(await page.locator("#flightLegs button").count(), route.steps.length + 3);
    await page.screenshot({ path: "ux-runs/course-staged.png" });
    await page.click("#undoTarget"); await ready(page);
    assert.deepEqual(await drafts(page), original);
    assert.deepEqual(await camera(), before);
    assert.deepEqual(errors, []);
    assert.deepEqual(submissions, []);
  } finally { await browser.close(); }
});

test("group comparison shares an exit, shows arrival spread, excludes drive loss and stages orbit only by default", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, observation, bodyId, errors, submissions } = await fixture(browser, { group: true });
    await openMapContext(page, bodyId, "body");
    await page.locator('[data-context-action="plot-route"]').click();
    await page.waitForSelector("#courseShips button");
    assert.equal(await page.locator("#courseShips output").count(), 2);
    assert.match(await page.textContent("#courseExcluded"), /Survey wing: no drive/);
    assert.equal(await page.locator("#courseShips button").last().getAttribute("aria-disabled"), "true");
    const times = await page.locator("#courseShips output").allTextContents();
    assert.notEqual(times[0], times[1]);
    const view = Play.commander(observation), routes = observation.own.slice(0, 2).map(ship => Play.publicRoutes(view, ship, bodyId).routes);
    const first = routes[0][0], other = routes[1].find(route => route.exitNodeId === first.exitNodeId);
    const spread = Math.abs(first.transitSeconds - other.transitSeconds);
    assert.equal(await page.locator("#courseOptions label:first-child b").last().textContent(),
      `${Number((spread / 60).toFixed(1))} min`);
    await fs.mkdir("ux-runs", { recursive: true });
    await page.screenshot({ path: "ux-runs/course-group.png" });
    await page.click("#courseStage"); await ready(page);
    const groups = await drafts(page);
    assert.deepEqual(groups.map(g => g.shipIds), [["a-1"], ["a-2"]], await page.textContent("#error"));
    assert.equal(groups[0].flight.legs.at(-2).nodeId, groups[1].flight.legs.at(-2).nodeId);
    for (const [i, { flight }] of groups.entries()) {
      assert.equal(flight.legs.at(-1).mode, "orbit");
      assert.equal(flight.legs[0].toLayer, observation.own[i].layer - 1);
      assert.ok(flight.legs.slice(0, -1).every(l => l.mode === "translate"));
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(submissions, []);
  } finally { await browser.close(); }
});

test("L1 route review distinguishes direct and folded alternatives; a non-site can orbit but cannot capture", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, observation, errors, submissions } = await fixture(browser, { layer: 1 });
    const bodyId = observation.bodies.find(b => b.kind === "planet" &&
      !observation.publicRelicSites.some(site => site.bodyId === b.id)).id;
    await findMapObject(page, bodyId);
    await openMapContext(page, bodyId, "body");
    await page.locator('[data-context-action="plot-route"]').click();
    await page.waitForSelector("#courseShips button");
    assert.match(await page.textContent("#courseOptions"), /via L2/);
    const capture = page.locator("#courseShips button");
    assert.equal(await capture.getAttribute("aria-disabled"), "true");
    assert.match(await capture.getAttribute("aria-description"), /site evidence/);
    await page.locator("#courseOptions label").filter({ hasNotText: "via L2" }).first().click();
    await page.click("#courseStage"); await ready(page);
    assert.deepEqual((await drafts(page))[0].flight.legs.map(l => l.mode), ["translate", "orbit"]);
    await page.click('#flightLegs button[data-leg="0"]');
    assert.equal(await page.evaluate(() => window.__systemUI.state.layer), 1);
    assert.equal(submissions.length, 0);
    await page.click("#roll");
    await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].groups[0].flight.legs.at(-1).bodyId, bodyId);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
