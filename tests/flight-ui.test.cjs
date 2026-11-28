"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const os = require("node:os"), path = require("node:path"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("spatial multi-burn editing separates start, thrust and duration and preserves cancellation", { skip: !chromium }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-flight-ui-")), server = createGameServer({ logDir: dir });
  let browser;
  const errors = [];
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    page.on("pageerror", e => errors.push(e.stack));
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.route("**/api/system/matches", route => route.continue({
      postData: JSON.stringify({ ...route.request().postDataJSON(), relicCount: 1, victoryTarget: 1, arrivalScenario: "legacy-normal" }),
    }));
    await page.locator("#scenarioDialog").waitFor({ state: "visible" }); await page.keyboard.press("Escape");
    await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]'); await page.click("#newMatch");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
    await page.locator('[data-vessel="a-1"]').click(); await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning" && !window.__systemUI.state.busy);
    await page.click("#systemSettings > summary"); await page.check("#patchSystems");
    assert.deepEqual(errors, []);
    await page.selectOption("#sensorPointTarget", "planet-1", { timeout: 5000 });
    await page.waitForFunction(() => !window.__systemUI.state.previewing &&
      window.__systemUI.state.groups[0]?.systems?.sensor?.targetId === "planet-1");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].systems.sensor.mode), "track");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight), undefined);
    if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, "body-pointing-desktop.png") });
    const stagedGroup = () => page.evaluate(() => window.__systemUI.state.groups.find(g => g.shipIds.includes("a-1")));
    const systemDraft = await stagedGroup();
    const ready = () => page.waitForFunction(() => !window.__systemUI.state.previewing && window.__systemUI.state.paths.length);
    await page.click("#systemSettings > summary");
    await page.click('[data-mission="burn"]'); await ready();
    assert.equal((await stagedGroup()).flight.mode, "burn");
    await page.keyboard.press("Backspace"); await ready();
    assert.deepEqual(await stagedGroup(), { ...systemDraft, flight: { mode: "coast" } },
      "the Mac Delete key drafts Coast without touching system orders");
    assert.equal(await page.locator('[data-mission="coast"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.submitted), false);
    if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, "burn-cleared-desktop.png") });

    await page.click('[data-mission="burn"]'); await ready();
    await page.click('[data-mission="sequence"]');
    await page.click("#addCoast"); await ready();
    const coastOnly = (await stagedGroup()).flight.legs[1];
    await page.click("#closePlot");
    await page.locator("#map").press("Delete"); await ready();
    assert.deepEqual(await stagedGroup(), { ...systemDraft, flight: { mode: "sequence", legs: [coastOnly] } },
      "a closed sequence with one burn keeps its other legs");
    assert.equal(await page.locator("#trajectoryEditor").isVisible(), false);

    await page.click("#clearOrders");
    await page.click("#fitSelection"); await page.click('[data-mission="sequence"]');
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 0, "opening the editor issues no orders");
    await page.click("#addBurn");
    await ready(); await page.click("#fitFlight");
    await page.click("#draftDetails > summary"); await page.click("#pinComparison");
    assert.match(await page.textContent("#routeComparison"), /Kept.*Draft/s);
    await page.click("#draftDetails > summary");
    assert.equal(await page.evaluate(() => window.__systemUI.state.markers.filter(m => m.kind === "leg-vector").length), 1,
      "the reference ship gets one vector handle, not one per fleet member");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].duration), 60);
    assert.match(await page.textContent("#flightReadout"), /km\/s²/);
    const marker = kind => page.evaluate(kind => {
      const s = window.__systemUI.state, m = s.markers.find(m => m.kind === kind && m.index === s.plot.index);
      const r = document.querySelector("#map").getBoundingClientRect(); return m && { ...m, x: r.x + m.x, y: r.y + m.y, ox: r.x + (m.origin?.x || 0), oy: r.y + (m.origin?.y || 0) };
    }, kind);
    const arrow = await marker("leg-vector"); assert.ok(arrow);
    await page.mouse.move(arrow.x, arrow.y); await page.mouse.down();
    await page.mouse.move(arrow.ox, arrow.oy - 125, { steps: 8 }); await page.mouse.up(); await ready();
    const afterArrow = await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0]);
    const rotation = await page.evaluate(() => window.__systemUI.state.viewRotation);
    assert.ok(Math.abs(afterArrow.heading + rotation - Math.PI / 2) < 0.01, "display-up drag becomes the corresponding world heading");
    assert.equal(afterArrow.duration, 60, "arrow size must not change duration");
    const span = page.locator("#legDuration");
    await span.press("End"); await span.press("Backspace");
    assert.equal(await span.inputValue(), "6", "Backspace still edits text inside flight fields");
    assert.equal((await stagedGroup()).flight.legs[0].duration, 60);
    await span.press("Escape");
    await span.fill("-2"); await span.press("Enter");
    assert.match(await page.locator("#legDurationError").innerText(), /Draft unchanged/);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].duration), 60);
    await span.press("Escape"); assert.equal(await span.inputValue(), "60");
    await span.fill("2.25");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].duration), 60);
    await span.press("Enter");
    await ready();
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].duration), 2.25);
    await page.click("#flightReadout");
    await page.locator('[data-leg-field="duration"]').fill("90");
    await page.click('[aria-label="Close manoeuvre precision"]'); await ready();
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].duration), 90);
    const before = await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
    const handle = await marker("leg-vector");
    await page.mouse.move(handle.x, handle.y); await page.mouse.down();
    await page.mouse.move(handle.x + 40, handle.y + 50, { steps: 5 });
    await page.keyboard.press("Escape"); await page.mouse.up();
    assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), before, "Escape restores the exact draft");
    await page.click("#fitFlight");
    const point = time => page.evaluate(time => {
      const s = window.__systemUI.state, p = s.paths.find(p => p.id === "a-1").points.find(p => p.time === time);
      const r = document.querySelector("#map").getBoundingClientRect(), scale = Math.min(r.width, r.height) / (2 * s.camera.radius);
      const q = window.__systemUI.transform().point(p);
      return { x: r.x + q.x, y: r.y + q.y };
    }, time);
    const end = await marker("leg-end"), sixty = await point(60);
    await page.mouse.move(end.x, end.y); await page.mouse.down();
    await page.mouse.move(sixty.x, sixty.y, { steps: 8 }); await page.mouse.up(); await ready();
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].duration), 60,
      "round endpoint changes duration independently");
    const start = await marker("leg-start"), thirty = await point(30);
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(thirty.x, thirty.y, { steps: 8 }); await page.mouse.up(); await ready();
    const moved = await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs);
    assert.equal(moved[0].mode, "coast"); assert.equal(moved[0].duration, 30);
    assert.equal(moved[1].duration, 60, "moving start does not change burn span");
    await page.click('[data-leg="0"]'); await page.click("#deleteLeg"); await ready();
    await page.click("#addCoast"); await ready();
    const firstBurn = await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0]);
    const time = await page.evaluate(() => window.__systemUI.state.view.time);
    const turnDuration = await page.locator("#duration").inputValue();
    await span.fill("3600"); await span.press("Enter"); await ready();
    const legs = () => page.evaluate(() => window.__systemUI.state.groups[0].flight.legs);
    assert.equal(await page.locator("#addBurn").getAttribute("aria-label"), "Add burn before leg 2");
    await page.click("#addBurn"); await ready();
    assert.match(await page.locator("#flightReadout").innerText(), /\+60 s/);
    assert.equal(await page.locator("#forecastHorizon").inputValue(), "900");
    const [original, added, coast] = await legs();
    assert.deepEqual(original, firstBurn);
    assert.equal(added.mode, "burn"); assert.equal(added.duration, 60);
    assert.equal(coast.mode, "coast"); assert.equal(coast.duration, 3600);
    const startHandle = await marker("leg-start"); assert.ok(startHandle);
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, startHandle), "map");
    if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, "flight-burn-default-desktop.png") });
    await page.locator("#map").press("Delete"); await ready();
    assert.deepEqual(await legs(), [original, coast], "Delete removes the selected burn leg, not the whole sequence");

    const coastPointWithin = (from, through) => page.evaluate(({ from, through }) => {
      const { state, transform } = window.__systemUI, map = document.querySelector("#map"), r = map.getBoundingClientRect();
      const t = transform();
      return state.paths.find(p => p.id === "a-1").points.filter(p => p.time > from && p.time < through && p.layer === state.layer)
        .map(p => ({ time: p.time, ...t.point(p) }))
        .filter(p => state.markers.every(m => Math.hypot(m.x - p.x, m.y - p.y) > m.radius + 3))
        .map(p => ({ ...p, x: r.left + p.x, y: r.top + p.y }))
        .find(p => document.elementFromPoint(p.x, p.y) === map);
    }, { from, through });
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    const addOnMap = async p => {
      await page.keyboard.down(modifier);
      await page.mouse.click(p.x, p.y);
      await page.keyboard.up(modifier); await ready();
    };
    await page.selectOption("#forecastHorizon", "14400"); await ready();
    await page.click("#fitFlight", { modifiers: ["Shift"] });
    const late = await coastPointWithin(3560, 3660); assert.ok(late, "late coast is usable after explicitly extending the preview");
    await addOnMap(late);
    const lateSequence = await legs(), lateStart = lateSequence[0].duration + lateSequence[1].duration;
    assert.deepEqual(lateSequence.map(l => l.mode), ["burn", "coast", "burn", "coast"]);
    assert.ok(Math.abs(lateStart - late.time) <= 5);
    await page.selectOption("#forecastHorizon", "900"); await ready();
    await page.click("#addBurn");
    assert.match(await page.locator("#error").innerText(), /Burn start is beyond the preview/);
    assert.deepEqual(await legs(), lateSequence, "the button cannot add a hidden timed burn after the selected leg");
    assert.equal(await page.locator("#forecastHorizon").inputValue(), "900");
    let extended;
    await page.route("**/preview", async route => {
      const body = route.request().postDataJSON();
      if (body?.horizon > 3600 && body.command.groups.some(g => g.flight)) extended = route;
      else await route.continue();
    });
    await page.click('[data-leg="2"]');
    assert.ok((await page.locator("#flightReadout").innerText()).includes(`+${new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(lateStart)} s`));
    assert.match(await page.locator("#plotNote").innerText(), /preview updating/);
    assert.equal(await marker("leg-start"), undefined);
    const visibleCourses = () => page.evaluate(() => {
      const { layerDrawing } = window.__systemUI.state;
      return Object.fromEntries(layerDrawing.paths.filter(p => p.state).map(p => p.id)
        .map(id => [id, Array.from(new Set(layerDrawing.paths.filter(p => p.id === id && p.state).map(p => p.state)))]));
    });
    assert.equal((await visibleCourses())["a-1"], undefined, "pending draft must not show its previous or standing course");
    assert.ok(Object.keys(await visibleCourses()).length > 0, "unchanged hulls retain their standing forecasts");
    await page.waitForFunction(() => window.__systemUI.state.previewing);
    const until = Date.now() + 5000;
    while (!extended && Date.now() < until) await page.waitForTimeout(20);
    assert.ok(extended, "selecting the late burn requests enough forecast to cover its duration");
    await extended.continue(); await ready(); await page.unroute("**/preview");
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.time), time, "plotting does not advance time");
    assert.equal(await page.locator("#duration").inputValue(), turnDuration);
    assert.deepEqual((await visibleCourses())["a-1"], ["draft"]);
    for (const kind of ["leg-start", "leg-end"]) {
      const handle = await marker(kind); assert.ok(handle);
      assert.ok(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id === "map", handle),
        `${kind} is on screen and clear of the planner`);
    }
    await page.click("#fitFlight");
    if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, "flight-planning-desktop.png") });
    await page.click("#fitFlight", { modifiers: ["Shift"] });
    const coastPoint = await coastPointWithin(800, 2900);
    assert.ok(coastPoint, "a coast segment is accessible on the map");
    await page.keyboard.down(modifier);
    await page.mouse.move(coastPoint.x, coastPoint.y); await page.mouse.down();
    await page.mouse.move(coastPoint.x + 25, coastPoint.y + 10); await page.mouse.up();
    await page.keyboard.up(modifier);
    assert.equal(await page.locator("#flightLegs [data-leg]").count(), 4, "dragging with the modifier does not place a burn");
    await addOnMap(coastPoint);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs.map(l => l.mode)),
      ["burn", "coast", "burn", "coast", "burn", "coast"]);
    const insertedAt = await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs.slice(0, 2).reduce((n, l) => n + l.duration, 0));
    assert.ok(Math.abs(insertedAt - coastPoint.time) <= 5, `mapped to ${insertedAt}, clicked ${coastPoint.time}`);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 1, "placement only affects the selected hull");
    await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="displayDialog"]');
    await page.locator('[data-key="burn"]').fill("u"); await page.locator('[data-key="fit"]').focus();
    await page.locator('[data-key="clearBurn"]').fill("r"); await page.locator('[data-key="fit"]').focus();
    await page.click('[aria-label="Close display settings"]');
    await page.locator("#map").focus(); await page.keyboard.press("u"); await ready();
    assert.deepEqual((await legs()).map(l => l.mode), ["burn", "coast", "burn", "burn", "coast", "burn", "coast"],
      "rebound shortcut adds a burn after the selection, not at the end");
    const beforeClear = await legs();
    await page.locator("#map").press("Backspace");
    assert.deepEqual(await legs(), beforeClear, "rebinding releases the default key");
    await page.locator("#map").press("r"); await ready();
    assert.deepEqual(await legs(), beforeClear.filter((_, i) => i !== 3), "rebound shortcut removes just the selected leg");
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "true", "other hulls still need explicit orders");
    await page.click("#continueRemaining");
    await page.click("#roll");
    await page.waitForFunction(() => window.__systemUI.state.view.turn > 0 && !window.__systemUI.state.busy);
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.own[0].flight.mode), "sequence");
    await page.reload(); await page.waitForFunction(() => !!window.__systemUI.state.view);
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.own[0].flight.mode), "sequence");
    assert.deepEqual(errors, []);
  } catch (error) {
    assert.deepEqual(errors, []);
    throw error;
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true });
  }
});
