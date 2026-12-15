"use strict";
const { findMapObject, openShipTask } = require("./helpers/browser.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { launch } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

async function openDrill(t, preset, reducedMotion = "no-preference") {
  const logDir = path.resolve(".test-work", `visual-effects-ui-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await server.shutdown(); }
      finally { await fs.rm(logDir, { recursive: true, force: true }); }
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium, headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion });
  await page.addInitScript(() => {
    localStorage.setItem("cbeams-adjutant-prefs", JSON.stringify({ autoSpeak: false }));
    localStorage.setItem("cbeams-system-display", JSON.stringify({ autoPlayTurns: false }));
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/system.html?preset=${preset}`);
  await page.waitForFunction(preset => {
    const state = window.__systemUI?.state;
    return state?.view?.preset === preset && state.view.phase === "planning" && !state.busy;
  }, preset);
  return page;
}

test("A persistent tutorial map ping animates without redrawing the map while idle", {
  skip: !chromium, timeout: 30000,
}, async t => {
  const page = await openDrill(t, "drill-blockade-v1");
  await page.getByRole("button", { name: "Show me" }).click();
  await page.waitForFunction(() => {
    const ui = window.__systemUI;
    return !ui.state.standingPreviewing && ui.adjutantPings.some(p => p.persist && p.label === "Courier" && !p.marker.hidden);
  });

  const draws = await page.evaluate(async () => {
    await document.fonts.ready;
    const ctx = document.querySelector("#map").getContext("2d");
    const clear = ctx.clearRect;
    const draws = [];
    ctx.clearRect = function (...args) { draws.push(new Error().stack); return clear.apply(this, args); };
    try {
      await new Promise(resolve => setTimeout(resolve, 500));
      return draws;
    } finally { delete ctx.clearRect; }
  });
  assert.equal(draws.length, 0, `idle CSS animation must not re-run drawMap(): ${draws[0] ?? ""}`);
  const ping = page.locator("#mapPingLayer .map-ping");
  assert.equal(await ping.locator(".map-ping-beacon").isVisible(), true);
  assert.ok(await ping.evaluate(el => el.getAnimations({ subtree: true }).some(a => a.playState === "running")));
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await ping.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
});

test("Dragging a full-circle sensor arc shrinks it in either direction", {
  skip: !chromium, timeout: 30000,
}, async t => {
  const page = await openDrill(t, "drill-blockade-v1", "reduce");
  page.setDefaultTimeout(5000);
  const shipId = await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.name === "Courier").id);
  await findMapObject(page, shipId);
  const handle = page.locator('[data-system="sensor"][data-arc-control="width"]');
  const widths = [];
  for (const delta of [-.55, .55]) {
    await handle.press("Enter");
    await page.fill("#sensorHeading", "90");
    await page.fill("#sensorWidth", "360");
    await page.click("#closeSocket");
    const { anchor, from, width } = await handle.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const map = document.querySelector("#map").getBoundingClientRect();
      return { anchor: { x: map.left + el.arc.anchor.x, y: map.top + el.arc.anchor.y },
        from: { x: x + width / 2, y: y + height / 2 }, width: el.arc.row.part.width };
    });
    assert.ok(Math.abs(width - 2 * Math.PI) < 1e-6);
    const dx = from.x - anchor.x, dy = from.y - anchor.y;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(anchor.x + dx * Math.cos(delta) - dy * Math.sin(delta),
      anchor.y + dx * Math.sin(delta) + dy * Math.cos(delta), { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    widths.push(await page.evaluate(() => window.__systemUI.state.groups[0].systems.sensor.width));
  }
  for (const width of widths) assert.ok(Math.abs(width - (2 * Math.PI - 1.1)) < .03, String(width));
});

test("Courier can aim and seal each deceiver independently while plotting a burn", {
  skip: !chromium, timeout: 45000,
}, async t => {
  const page = await openDrill(t, "drill-blockade-v1", "reduce");
  const { id, deceivers } = await page.evaluate(() => {
    const ship = window.__systemUI.state.view.own.find(s => s.name === "Courier");
    return { id: ship.id, deceivers: ship.inventory.filter(m => m.type === "deceiver").map(m => m.id) };
  });
  await findMapObject(page, id);
  await openShipTask(page, "sensor");
  await page.locator('[data-system="sensor"][data-arc-control="heading"]').first().press("Enter");
  await page.fill("#sensorHeading", "115");
  await openShipTask(page, "ew");
  assert.deepEqual(await page.locator("#deceiverHardware option").allTextContents(), ["Whole ship (2)", "Deceiver 1", "Deceiver 2"]);
  const read = () => page.evaluate(() => window.__systemUI.state.groups[0]);
  const ready = () => page.waitForFunction(() => {
    const { state } = window.__systemUI;
    return !state.previewing && !state.draftError;
  });
  for (const [i, heading] of [40, 320].entries()) {
    await page.selectOption("#deceiverHardware", deceivers[i]);
    await page.selectOption("#effect", "conceal");
    await page.locator('[data-system="deceiver"][data-arc-control="heading"]').nth(i).press("Enter");
    await page.fill("#deceiverHeading", String(heading));
    await page.fill("#ewArc", "55");
    await ready();
  }
  await page.selectOption("#deceiverHardware", deceivers[0]);
  assert.equal(Number(await page.inputValue("#deceiverHeading")), 40);
  await page.selectOption("#deceiverHardware", deceivers[1]);
  assert.equal(Number(await page.inputValue("#deceiverHeading")), 320);
  assert.equal((await read()).systems?.deceiver, undefined, "individual edits leave hull settings alone");
  assert.ok(Math.abs((await read()).systems.sensor.heading - 115 * Math.PI / 180) < 1e-8);
  const arcs = page.locator('[data-system="deceiver"][data-arc-control="heading"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-system="deceiver"][data-arc-control="heading"]').length === 2);
  assert.deepEqual(await arcs.evaluateAll(els => els.map(el => el.arc.row.ids)), deceivers.map(id => [id]));
  const firstDraft = await read();
  const widthHandle = page.locator('[data-system="deceiver"][data-arc-control="width"]').first();
  await widthHandle.focus();
  await page.keyboard.press("Shift+ArrowLeft");
  await ready();
  const adjusted = await read();
  assert.ok(adjusted.moduleMissions[deceivers[0]].width < firstDraft.moduleMissions[deceivers[0]].width);
  assert.deepEqual(adjusted.moduleMissions[deceivers[1]], firstDraft.moduleMissions[deceivers[1]]);

  await page.selectOption("#deceiverHardware", "");
  await page.fill("#deceiverHeading", "0");
  await ready();
  const grouped = await read();
  for (const id of deceivers) {
    assert.equal(grouped.moduleMissions[id].heading, undefined, "the whole-ship heading replaces per-module headings");
    assert.equal(grouped.moduleMissions[id].width, adjusted.moduleMissions[id].width, "unrelated per-module widths remain staged");
  }
  for (const [i, heading] of [40, 320].entries()) {
    await page.selectOption("#deceiverHardware", deceivers[i]);
    await page.selectOption("#effect", "conceal");
    await page.fill("#deceiverHeading", String(heading));
    await page.fill("#ewArc", "55");
    await ready();
  }

  await page.locator("#map").press("n");
  await page.locator("#burnAnnotation").press("Enter");
  await page.fill("#mapBurnDuration", "30");
  await page.keyboard.press("Escape");
  await openShipTask(page, "flight");
  await ready();
  assert.equal(await page.inputValue("#mapBurnDuration"), "30");
  await page.waitForFunction(() => !document.querySelector("#trajectoryEditor").hidden);
  assert.equal(await page.locator("#plotNote").isVisible(), false);
  assert.equal(await page.textContent("#addBurn"), "+ Burn");
  assert.equal(await page.textContent("#addCoast"), "+ Coast");
  assert.equal(await page.locator("#deceiverHeading").isVisible(), false);
  const { scroll, client } = await page.locator(".flight-actions").evaluate(row =>
    ({ scroll: row.scrollWidth, client: row.clientWidth }));
  assert.ok(scroll <= client + 1, `flight actions fit on one row (${scroll} vs ${client} px)`);
  assert.equal(await arcs.count(), 2);
  if (process.env.CBEAMS_UX_VERIFY === "1")
    await page.screenshot({ path: ".test-work/ux-verify/dual-deceiver-and-flight.png", animations: "disabled" });

  const turn = await page.evaluate(() => window.__systemUI.state.view.turn);
  await page.locator("#continueRemaining").click();
  await page.locator('#roll:not([aria-disabled="true"])').click();
  await page.waitForFunction(turn => window.__systemUI.state.view.turn > turn && !window.__systemUI.state.busy, turn);
  const standing = await page.evaluate(id => {
    const { state } = window.__systemUI, ship = state.view.own.find(s => s.id === id);
    return ship.systems.deceiver.groups.map(g => ({ ids: g.moduleIds, heading: g.heading }));
  }, id);
  assert.equal(standing.length, 2);
  for (const [i, heading] of [40, 320].entries()) {
    const group = standing.find(g => g.ids.length === 1 && g.ids[0] === deceivers[i]);
    assert.ok(group && Math.abs(Math.sin((group.heading - heading * Math.PI / 180) / 2)) < 1e-8);
  }
});

test("Adjutant ping geometry stays symmetric throughout the ripple on wide and square controls", {
  skip: !chromium, timeout: 90000,
}, async t => {
  const controls = [["deploy", "#deploy"], ["help", "#helpToggle"]];
  const logDir = path.resolve(".test-work", `visual-effects-ui-${randomUUID()}`);
  const server = createGameServer({
    logDir, liveReplay: false,
    adjutant: {
      capability: async () => ({ available: true, ttsAvailable: false }),
      chat: async () => ({ status: "ok", reply: "Controls marked.", uiActions: controls.map(([uiTarget]) =>
        ({ type: "ping_ui", kind: "control", uiTarget })) }),
    },
  });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await server.shutdown(); }
      finally { await fs.rm(logDir, { recursive: true, force: true }); }
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${base}/api/system/matches`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": server.operatorToken },
    body: JSON.stringify({ seed: 78213, budget: 75, controllers: { a: "external", b: "external" } }),
  });
  assert.ok(response.ok, `Create match: ${response.status}`);
  const { matchId, players } = await response.json();
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "no-preference" });
  await page.addInitScript(player => {
    sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player));
    localStorage.setItem("cbeams-adjutant-prefs", JSON.stringify({ autoSpeak: false }));
    window.pingAnimations = (mark, pseudo) => document.getAnimations().filter(({ effect }) =>
      effect?.target === mark && (effect.pseudoElement || null) === pseudo);
  }, { matchId, side: "a", token: players.a.token, url: base });
  await page.goto(`${base}/system.html`);
  await page.locator('body[data-phase="deployment"] #deploy').waitFor();
  await page.locator('#adjutantStatus[data-online="true"]').waitFor();
  await page.locator("#adjutantInput").fill("Mark Deploy and Help");
  await page.locator("#adjutantInput").press("Enter");
  const selectors = controls.map(([, selector]) => selector);
  await page.waitForFunction(selectors => selectors.every(selector =>
    [...document.querySelectorAll(".adjutant-control-ping")].some(mark => mark.pingTarget?.matches(selector))), selectors);

  const readings = await page.evaluate(selectors => selectors.map(selector => {
    const target = document.querySelector(selector);
    const mark = [...document.querySelectorAll(".adjutant-control-ping")].find(mark => mark.pingTarget === target);
    const [ripple] = window.pingAnimations(mark, "::before").filter(a => a.playState === "running");
    const [beacon] = window.pingAnimations(mark, null).filter(a => a.playState === "running");
    const duration = ripple?.effect.getComputedTiming().duration;
    if (!ripple || !beacon) return { selector, ripple: ripple?.animationName, beacon: beacon?.animationName };
    ripple.pause();
    beacon.pause();
    const samples = [0, .5, .9].map(frac => {
      ripple.currentTime = duration * frac;
      beacon.currentTime = beacon.effect.getComputedTiming().duration * frac;
      const m = mark.getBoundingClientRect(), t = target.getBoundingClientRect();
      const style = getComputedStyle(mark, "::before");
      return {
        frac, aspect: t.width / t.height,
        gaps: [t.left - m.left, m.right - t.right, t.top - m.top, m.bottom - t.bottom],
        insets: [style.top, style.right, style.bottom, style.left].map(parseFloat),
        borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(parseFloat),
        transform: style.transform,
      };
    });
    return { selector, ripple: ripple.animationName, beacon: beacon.animationName, duration, samples };
  }), selectors);

  for (const { selector, ripple, beacon, duration, samples } of readings) {
    assert.equal(ripple, "tutorial-ripple", `${selector} has a running pseudo-element ripple`);
    assert.equal(beacon, "tutorial-beacon", `${selector} has a running frame beacon`);
    assert.ok(Number.isFinite(duration) && duration > 0, `${selector} has a scrubbable duration`);
    let previous = -Infinity;
    for (const { frac, gaps: [left, right, top, bottom], insets, borders, transform, aspect } of samples) {
      const at = `${selector} at ${frac * 100}%`;
      assert.ok(selector === "#deploy" ? aspect >= 2.5 : Math.abs(aspect - 1) <= .05, `${at}: aspect ${aspect}`);
      assert.ok(Math.abs(left - right) <= 1 && Math.abs(top - bottom) <= 1 && Math.abs(left - top) <= 1,
        `${at}: frame gaps [${left}, ${right}, ${top}, ${bottom}]`);
      assert.ok(insets.every(v => Math.abs(v - insets[0]) <= .5), `${at}: even insets ${insets}`);
      assert.ok(-insets[0] > previous, `${at}: ripple did not grow`);
      previous = -insets[0];
      assert.equal(transform, "none", `${at}: undistorted ripple`);
      assert.ok(borders[0] > 0 && borders.every(v => v === borders[0]), `${at}: visible, even stroke ${borders}`);
    }
  }

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await page.locator(".adjutant-control-ping").evaluateAll(marks => marks.map(mark => ({
    target: `#${mark.pingTarget.id}`,
    display: getComputedStyle(mark, "::before").display,
    animations: window.pingAnimations(mark, null).length + window.pingAnimations(mark, "::before").length,
  })));
  assert.deepEqual(reduced.sort((a, b) => a.target.localeCompare(b.target)),
    selectors.map(target => ({ target, display: "none", animations: 0 })).sort((a, b) => a.target.localeCompare(b.target)));
});
