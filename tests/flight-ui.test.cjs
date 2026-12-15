"use strict";
const { launch, startGameAgainstAutopilot, openShipTask, shipOrder } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const path = require("node:path"), { randomUUID } = require("node:crypto"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("spatial multi-burn editing separates start, thrust and duration and preserves cancellation", { skip: !chromium }, async () => {
  const dir = path.resolve(".test-work", `cbeams-flight-ui-${randomUUID()}`), server = createGameServer({ logDir: dir });
  let browser;
  const errors = [];
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.addInitScript(() => { window.Worker = undefined; });
    page.on("pageerror", e => errors.push(e.stack));
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]');
    await startGameAgainstAutopilot(page, { relicCount: 1, victoryTarget: 1, arrivalScenario: "fold-arrival" });
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
    await page.locator('[data-vessel="a-1"]').click(); await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning" && !window.__systemUI.state.busy);
    await openShipTask(page, "sensor");
    assert.deepEqual(errors, []);
    const cue = await page.locator('#sensorPointTarget optgroup[label="Friendly hulls"] option').first().getAttribute("value");
    await page.selectOption("#sensorPointTarget", cue, { timeout: 5000 });
    await page.waitForFunction(cue => !window.__systemUI.state.previewing &&
      window.__systemUI.state.groups[0]?.systems?.sensor?.targetId === cue, cue);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].systems.sensor.mode), "track");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight), undefined);
    if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, "body-pointing-desktop.png") });
    const stagedGroup = () => page.evaluate(() => window.__systemUI.state.groups.find(g => g.shipIds.includes("a-1")));
    const systemDraft = await stagedGroup();
    const ready = () => page.waitForFunction(() => !window.__systemUI.state.previewing && window.__systemUI.state.paths.length);
    await page.click("#closeSocket");
    await shipOrder(page, "add-burn"); await ready();
    assert.equal((await stagedGroup()).flight.legs[0].mode, "burn");
    await openShipTask(page, "flight");
    await page.click("#closePlot");
    await page.locator("#map").press("Backspace"); await ready();
    assert.deepEqual(await stagedGroup(), { ...systemDraft, flight: { mode: "coast" } },
      "the Mac Delete key drafts Coast without touching system orders");
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.submitted), false);
    if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, "burn-cleared-desktop.png") });

    await shipOrder(page, "add-burn"); await ready();
    await openShipTask(page, "flight");
    await page.click("#addCoast"); await ready();
    const coastOnly = (await stagedGroup()).flight.legs[1];
    await page.click("#closePlot");
    await page.locator("#map").press("Delete"); await ready();
    assert.deepEqual(await stagedGroup(), { ...systemDraft, flight: { mode: "sequence", legs: [coastOnly] } },
      "a closed sequence with one burn keeps its other legs");
    assert.equal(await page.locator("#trajectoryEditor").isVisible(), false);

    await page.click("#shipRevert");
    await page.click("#fitSelection"); await openShipTask(page, "flight");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 0, "opening the editor issues no orders");
    const camera = () => page.evaluate(() => ({ ...window.__systemUI.state.camera }));
    const beforeBurn = await camera();
    if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, "before-burn.png") });
    await page.click("#addBurn");
    assert.deepEqual(await camera(), beforeBurn, "adding a toolbar burn keeps the map framing");
    await ready();
    assert.deepEqual(await camera(), beforeBurn, "the toolbar burn forecast keeps the map framing");
    if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, "after-burn.png") });
    await page.click("#fitFlight");
    assert.notEqual((await camera()).radius, beforeBurn.radius, "Fit changes zoom to frame the selected manoeuvre");
    const layer = () => page.evaluate(() => window.__systemUI.state.layer);
    const burnLayer = await layer();
    await page.locator("#map").press("1");
    assert.equal(await layer(), 1);
    await page.click("#fitFlight");
    assert.equal(await layer(), burnLayer, "explicit Fit can switch to the manoeuvre's layer");
    const beforeSameLayerLeg = await camera();
    await page.click('#flightLegs [data-leg="0"]');
    assert.deepEqual(await camera(), beforeSameLayerLeg, "selecting a same-layer leg preserves the map framing");
    await page.click("#pinComparison");
    assert.equal(await page.locator("#pinComparison").getAttribute("aria-pressed"), "true");
    assert.ok(await page.evaluate(() => window.__systemUI.state.comparison.forecast.paths.length));
    assert.equal(await page.evaluate(() => window.__systemUI.state.markers.filter(m => m.kind === "leg-vector").length), 1,
      "the reference ship gets one vector handle, not one per fleet member");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].duration), 60);
    assert.match(await page.textContent("#flightReadout"), /km\/s²/);
    const directMap = async () => {
      if (await page.locator("#closeSocket").isVisible()) await page.click("#closeSocket");
      await page.locator("#map").focus();
    };
    const marker = kind => page.evaluate(kind => {
      const s = window.__systemUI.state, m = s.markers.find(m => m.kind === kind && m.index === s.plot.index);
      const r = document.querySelector("#map").getBoundingClientRect(); return m && { ...m, x: r.x + m.x, y: r.y + m.y, ox: r.x + (m.origin?.x || 0), oy: r.y + (m.origin?.y || 0) };
    }, kind);
    await directMap();
    const beforeEdit = await camera();
    const arrow = await marker("leg-vector"); assert.ok(arrow);
    await page.mouse.move(arrow.x, arrow.y); await page.mouse.down();
    await page.mouse.move(arrow.ox, arrow.oy - 125, { steps: 8 }); await page.mouse.up(); await ready();
    assert.deepEqual(await camera(), beforeEdit, "vector dragging and its forecast keep the map framing");
    const afterArrow = await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0]);
    const rotation = await page.evaluate(() => window.__systemUI.state.viewRotation);
    assert.ok(Math.abs(afterArrow.heading + rotation - Math.PI / 2) < 0.01, "display-up drag becomes the corresponding world heading");
    assert.equal(afterArrow.duration, 60, "arrow size must not change duration");
    await openShipTask(page, "flight");
    const span = page.locator("#mapBurnDuration");
    await span.press("End"); await span.press("Backspace"); await ready();
    assert.equal(await span.inputValue(), "6", "Backspace still edits text instead of deleting the leg");
    assert.equal((await stagedGroup()).flight.legs[0].duration, 6);
    await span.fill("-2");
    assert.match(await page.locator("#mapBurnError").innerText(), /-2 s rejected · enter/);
    assert.equal(await page.locator("#orderConfirmPill[data-rejected]").isVisible(), false);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].duration), 6);
    await span.press("Escape"); assert.equal(await span.inputValue(), "6");
    await span.fill("2.25"); await ready();
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].duration), 2.25);
    await span.fill("90"); await ready();
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].duration), 90);
    assert.deepEqual(await camera(), beforeEdit, "duration precision edits keep the map framing");
    await page.click("#fitFlight");
    await directMap();
    const beforeTimingDrag = await camera();
    const before = await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
    const handle = await marker("leg-vector");
    await page.mouse.move(handle.x, handle.y); await page.mouse.down();
    await page.mouse.move(handle.x + 40, handle.y + 50, { steps: 5 });
    await page.keyboard.press("Escape"); await page.mouse.up();
    assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), before, "Escape restores the exact draft");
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
    assert.deepEqual(await camera(), beforeTimingDrag, "start and duration handle drags keep the map framing");
    await openShipTask(page, "flight");
    await page.click('[data-leg="0"]'); await page.click("#deleteLeg"); await ready();
    const beforeCoast = await camera();
    await page.click("#addCoast"); await ready();
    assert.deepEqual(await camera(), beforeCoast, "appending a coast and forecasting it keep the map framing");
    const firstBurn = await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0]);
    const time = await page.evaluate(() => window.__systemUI.state.view.time);
    const turnDuration = await page.locator("#duration").inputValue();
    const coastSpan = page.locator("#legDuration");
    await coastSpan.fill("3600"); await coastSpan.press("Enter"); await ready();
    const legs = () => page.evaluate(() => window.__systemUI.state.groups[0].flight.legs);
    assert.equal(await page.locator("#addBurn").getAttribute("aria-label"), "Add burn before leg 2");
    await page.click("#addBurn"); await ready();
    assert.match(await page.locator("#flightReadout").innerText(), /\+60 s/);
    assert.equal(await page.locator("#forecastHorizon").inputValue(), "900");
    const [original, added, coast] = await legs();
    assert.deepEqual(original, firstBurn);
    assert.equal(added.mode, "burn"); assert.equal(added.duration, 60);
    assert.equal(coast.mode, "coast"); assert.equal(coast.duration, 3600);
    await page.click("#fitFlight");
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
    const zoomToCoast = async (from, through) => {
      let point = await coastPointWithin(from, through);
      // At full-route scale, fixed-size arc handles can cover the sampled coast.
      for (let i = 0; !point && i < 2; i++) {
        await page.locator("#map").press("+");
        point = await coastPointWithin(from, through);
      }
      return point;
    };
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    const addOnMap = async p => {
      await page.keyboard.down(modifier);
      await page.mouse.click(p.x, p.y);
      await page.keyboard.up(modifier); await ready();
    };
    await page.selectOption("#forecastHorizon", "14400"); await ready();
    await page.click("#fitFlight", { modifiers: ["Shift"] });
    await directMap();
    const late = await zoomToCoast(3560, 3660);
    assert.ok(late, late || await page.evaluate(() => {
      const { state, transform } = window.__systemUI, path = state.paths.find(p => p.id === "a-1");
      const r = document.querySelector("#map").getBoundingClientRect();
      const candidates = path?.points.filter(p => p.time > 3560 && p.time < 3660).slice(0, 5).map(p => {
        const q = transform().point(p);
        const hit = document.elementFromPoint(r.left + q.x, r.top + q.y);
        const coveredBy = hit?.closest("[id]")?.id;
        const marker = state.markers.find(m => Math.hypot(m.x - q.x, m.y - q.y) <= m.radius + 3);
        return { time: p.time, layer: p.layer, ...q, coveredBy, marker: marker?.kind };
      });
      return `The extended forecast gives no clickable late coast: ${JSON.stringify({ candidates, end: path?.points.at(-1)?.time, layer: state.layer })}`;
    }));
    const beforeRouteClick = await camera();
    await addOnMap(late);
    assert.deepEqual(await camera(), beforeRouteClick, "placing a burn on a forecast coast keeps the map framing");
    const lateSequence = await legs(), lateStart = lateSequence[0].duration + lateSequence[1].duration;
    assert.deepEqual(lateSequence.map(l => l.mode), ["burn", "coast", "burn", "coast"]);
    assert.ok(Math.abs(lateStart - late.time) <= 5);
    await openShipTask(page, "flight");
    await page.selectOption("#forecastHorizon", "900"); await ready();
    await page.click("#addBurn");
    assert.match(await page.locator("#orderConfirmPill[data-rejected]").innerText(), /Burn start is beyond the preview/);
    assert.deepEqual(await legs(), lateSequence, "the button cannot add a hidden timed burn after the selected leg");
    assert.equal(await page.locator("#forecastHorizon").inputValue(), "900");
    let extended;
    await page.route("**/preview", async route => {
      const body = route.request().postDataJSON();
      if (body?.horizon > 3600 && body.command.groups.some(g => g.flight)) extended = route;
      else await route.continue();
    });
    const beforeLegSelection = await camera();
    await page.click('[data-leg="2"]');
    assert.deepEqual(await camera(), beforeLegSelection, "selecting a leg to extend its forecast keeps the map framing");
    assert.ok((await page.locator("#flightReadout").innerText()).includes(`+${new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(lateStart)} s`));
    assert.match(await page.locator("#plotNote").innerText(), /computing/);
    assert.equal(await marker("leg-start"), undefined);
    const visibleCourses = () => page.evaluate(() => {
      const { layerDrawing } = window.__systemUI.state;
      return Object.fromEntries(layerDrawing.paths.filter(p => p.state).map(p => p.id)
        .map(id => [id, Array.from(new Set(layerDrawing.paths.filter(p => p.id === id && p.state).map(p => p.state)))]));
    });
    assert.deepEqual((await visibleCourses())["a-1"], ["draft"], "a longer forecast keeps the already checked part of the same draft");
    assert.ok(Object.keys(await visibleCourses()).length > 0, "unchanged hulls retain their standing forecasts");
    await page.waitForFunction(() => window.__systemUI.state.previewing);
    const until = Date.now() + 5000;
    while (!extended && Date.now() < until) await page.waitForTimeout(20);
    assert.ok(extended, "selecting the late burn requests enough forecast to cover its duration");
    await page.click("#fitFlight");
    assert.deepEqual(await camera(), beforeLegSelection, "Fit waits for the selected leg forecast");
    await extended.continue(); await ready(); await page.unroute("**/preview");
    assert.notDeepEqual(await camera(), beforeLegSelection, "the pending Fit applies when the forecast arrives");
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
    const coastPoint = await zoomToCoast(800, 2900);
    assert.ok(coastPoint, "a coast segment is accessible on the map");
    const beforeRouteDrag = await camera();
    await page.keyboard.down(modifier);
    await page.mouse.move(coastPoint.x, coastPoint.y); await page.mouse.down();
    await page.mouse.move(coastPoint.x + 25, coastPoint.y + 10); await page.mouse.up();
    await page.keyboard.up(modifier);
    await ready();
    assert.deepEqual(await camera(), beforeRouteDrag, "dragging to plot a burn and receiving its forecast keep the map framing");
    const inserted = await legs();
    assert.deepEqual(inserted.map(l => l.mode), ["burn", "coast", "burn", "coast", "burn", "coast"]);
    assert.ok(Math.abs(inserted[2].power - Math.hypot(25, 10) / 130) < .02,
      "the coast drag sets thrust rather than using the click default");
    const insertedAt = await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs.slice(0, 2).reduce((n, l) => n + l.duration, 0));
    assert.ok(Math.abs(insertedAt - coastPoint.time) <= 5, `mapped to ${insertedAt}, clicked ${coastPoint.time}`);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 1, "placement only affects the selected hull");
    await page.click("#fitSelection");
    const beforeResize = await camera();
    await page.setViewportSize({ width: 2048, height: 1152 });
    await page.waitForFunction(() => document.getElementById("map").height === 1152 * devicePixelRatio);
    assert.deepEqual(await camera(), beforeResize, "resizing does not fit the off-screen burn");
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="displayDialog"]');
    const [burnKey, clearKey] = await page.locator("input[data-key]").evaluateAll(inputs =>
      [..."zsric"].filter(key => !inputs.some(input => input.value.toLowerCase() === key)));
    assert.ok(burnKey && clearKey);
    await page.locator('[data-key="burn"]').fill(burnKey); await page.locator('[data-key="fit"]').focus();
    await page.locator('[data-key="clearBurn"]').fill(clearKey); await page.locator('[data-key="fit"]').focus();
    await page.locator("#autoPlayTurns").uncheck();
    await page.click('#displayDialog [data-close-dialog]');
    await page.mouse.move(20, 100);
    await page.locator("#map").press(burnKey); await ready();
    assert.deepEqual((await legs()).map(l => l.mode), ["burn", "coast", "burn", "burn", "coast", "burn", "coast"],
      "rebound shortcut adds a burn after the selection, not at the end");
    const beforeClear = await legs();
    await page.locator("#map").press("Backspace");
    assert.deepEqual(await legs(), beforeClear, "rebinding releases the default key");
    await page.locator("#map").press(clearKey); await ready();
    assert.deepEqual(await legs(), beforeClear.filter((_, i) => i !== 3), "rebound shortcut removes just the selected leg");
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "true", "other hulls still need explicit orders");
    await page.click("#continueRemaining");
    const beforeTurn = await camera();
    await page.click("#roll");
    await page.waitForFunction(() => window.__systemUI.state.view.turn > 0 && !window.__systemUI.state.busy);
    assert.deepEqual(await camera(), beforeTurn, "accepting a turn with a burn plotted keeps the map framing");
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
