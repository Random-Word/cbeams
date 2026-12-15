"use strict";
const { findMapObject } = require("./helpers/browser.cjs");
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { createContext } = require("./ux/helpers.cjs"), { openMatch, deploy } = require("./ux/scenarios/common.cjs");
const UI = require("../tactical-ui.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

async function round4(page, name) {
  if (!process.env.PATTERN_WORKSHOP_SCREENS) return;
  const dir = ".test-work/patterns/screens/round9";
  await fs.mkdir(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png`, animations: "disabled" });
}
async function railTooltip(page, row, name) {
  await row.hover();
  const tip = page.locator("#instrument-tip");
  await tip.waitFor();
  assert.match(await tip.innerText(), new RegExp(name));
  const placement = await tip.evaluate((el, hullName) => {
    const r = el.getBoundingClientRect();
    const clear = p => r.left >= p.right || r.right <= p.left || r.top >= p.bottom || r.bottom <= p.top;
    const row = [...document.querySelectorAll(".cluster-heading")].find(p => p.textContent.includes(hullName));
    const anchor = row.getBoundingClientRect();
    const distance = Math.hypot(Math.max(0, anchor.left - r.right, r.left - anchor.right), Math.max(0, anchor.top - r.bottom, r.top - anchor.bottom));
    return { distance, anchor: anchor.toJSON(), tip: r.toJSON(), overlaps: [row, ...document.querySelectorAll(".assembly-field,.expanded .cluster-modules,.module-palette,.planner,#fleetCard .instrument-heading,#deployment .instrument-heading")]
      .filter(p => p.checkVisibility() && !clear(p.getBoundingClientRect())).map(p => p.className) };
  }, name);
  assert.ok(placement.distance <= 275 && !placement.overlaps.length, JSON.stringify(placement));
}
async function withPage(name, run) {
  const dir = path.resolve("ux-runs", `assembly-instruments-${process.pid}-${name}`);
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir }); let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const url = `http://127.0.0.1:${server.address().port}`, c = createContext(page, url, dir, name, { slow: 0 });
    c.url = url; c.setupBudget = 75;
    const errors = []; page.on("pageerror", e => errors.push(e.message));
    await run(page, c); assert.deepEqual(errors, []);
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
}
const assembly = page => page.evaluate(() => {
  const s = window.__systemUI.state;
  return { camera: { ...s.camera }, groups: structuredClone(s.arrivalGroups), ships: structuredClone(s.plan.ships),
    prototype: window.TacticalUI.deploymentPlan(s.plan, s.view.arrival).prototype };
});
async function entry(c, groupId) {
  return c.page.evaluate(id => {
    const m = window.__systemUI.state.markers.find(m => m.kind === "arrival-entry" && m.groupId === id),
      r = document.querySelector("#map").getBoundingClientRect();
    return { x: r.left + m.x, y: r.top + m.y };
  }, groupId);
}

test("assembly split → shared entry drag keeps distinct hulls deployable and preserves the camera", { skip: !chromium }, async () => withPage("split", async (page, c) => {
  await openMatch(c);
  await page.mouse.move(900, 600); await page.mouse.wheel(0, 180); await page.waitForTimeout(100);
  const initial = await assembly(page);
  await c.click('[data-vessel="a-1"]');
  const readout = await page.evaluate(() => {
    const token = document.querySelector('[data-vessel="a-1"]');
    return { shown: token.querySelector(".ship-acceleration")?.textContent, label: token.getAttribute("aria-label"),
      tip: document.querySelector('[data-palette="drive"]').dataset.tip,
      kit: [...token.closest("[data-cluster]").querySelectorAll(".kit-metrics output")].map(el => el.textContent),
      modules: window.__systemUI.state.plan.ships.find(s => s.id === "a-1").modules };
  });
  const rated = (drives, digits = 2) => (1.1 * drives / (Object.values(readout.modules).reduce((n, k) => n + k, 0) + drives - readout.modules.drive)).toFixed(digits);
  assert.equal(readout.shown, `${rated(readout.modules.drive)} km/s²`, "version-15 unit-mass acceleration beside the ship name");
  assert.equal(readout.kit[0], String(Object.values(readout.modules).reduce((a, n) => a + n, 0)));
  assert.equal(Number(readout.kit[1].split(" ")[0]), Number(rated(readout.modules.drive)));
  if (process.env.PATTERN_WORKSHOP_SCREENS) {
    const screens = path.resolve(".test-work", "patterns", "screens");
    await fs.mkdir(screens, { recursive: true });
    await page.screenshot({ path: path.join(screens, "fleet-builder-kit.png"), animations: "disabled" });
  }
  assert.ok(readout.label.endsWith(`; ${rated(readout.modules.drive)} km/s²`));
  assert.ok(readout.tip.includes(`mass 1 · +1 drive → ${rated(readout.modules.drive + 1)} km/s²`), readout.tip);
  assert.ok(readout.tip.includes(`(emergency ${(1.5 * Number(rated(readout.modules.drive + 1, 4))).toFixed(2)})`), "rated first; emergency power only in the tip");
  await c.drag(page.locator('[data-source="a-1"][data-module="drive"]').first(), { x: 900, y: 800 });
  const split = await assembly(page), child = split.ships.find(s => !initial.ships.some(old => old.id === s.id));
  assert.ok(child); assert.equal(child.arrivalGroup, split.ships[0].arrivalGroup);
  assert.ok(split.ships.filter(s => s.id !== child.id).every(s => s.offset !== child.offset));
  assert.deepEqual(split.groups, initial.groups, "hardware division never changes the entry vector");
  assert.equal(split.prototype, false); await page.locator('#deploy[aria-disabled="false"]').waitFor();
  assert.deepEqual(split.camera, initial.camera, "split does not fit/recentre");
  const token = await c.point(`[data-vessel="${child.id}"]`);
  await c.drag(token, { x: token.x + 8, y: token.y + 8 });
  assert.deepEqual(await assembly(page), split, "a subsequent token drag neither repacks nor silently merges the split hull");
  const group = split.groups.find(g => g.id === child.arrivalGroup), start = await entry(c, group.id);
  await c.move(start);
  assert.deepEqual(await page.locator(".arrival-affected").evaluateAll(es => es.map(e => e.dataset.cluster)), split.ships.map(s => s.id));
  const hint = await page.locator("#map").getAttribute("title");
  split.ships.forEach(s => assert.ok(hint.includes(s.name), `entry drag names ${s.name}`));
  assert.ok(await page.evaluate(count => window.__systemUI.state.labelBounds.some(l => l.text === `Fleet entry · ${count} ships`),
    split.ships.length));
  await c.drag(start, { x: start.x + 10, y: start.y + 32 });
  const moved = await assembly(page);
  assert.deepEqual(moved.camera, initial.camera, "drag does not restore the initial fit");
  assert.notEqual(moved.groups.find(g => g.id === group.id).entryBearing, group.entryBearing);
  assert.deepEqual(moved.ships, split.ships, "moving the shared vector cannot recombine hulls or change formation offsets");
  assert.equal(moved.prototype, false); await page.locator('#deploy[aria-disabled="false"]').waitFor();
  await c.click('[data-vessel="a-1"]');
  await c.drag(page.locator('[data-source="a-1"][data-module="sensor"]').first(), `[data-cluster="${child.id}"]`);
  const transferred = await assembly(page);
  assert.deepEqual(transferred.groups, moved.groups, "module transfer leaves every entry unchanged");
  assert.equal(transferred.prototype, false);
  await c.drag(`[data-vessel="${child.id}"]`, '[data-vessel="a-1"]');
  const merged = await assembly(page);
  assert.equal(merged.ships.length, initial.ships.length);
  assert.deepEqual(merged.groups, moved.groups, "merging hardware neither moves nor resets the entry");
  assert.deepEqual(merged.camera, initial.camera, "merge does not fit/recentre");
  for (const previous of [transferred, moved, split, initial]) {
    await page.locator("#undoFleet").click();
    assert.deepEqual(await assembly(page), previous, "undo restores both hardware and entry geometry");
  }
  for (const next of [split, moved, transferred, merged]) {
    await page.locator("#redoFleet").click();
    assert.deepEqual(await assembly(page), next, "redo restores the original edit");
  }
  await page.locator("#map").press("+");
  const zoomedCamera = (await assembly(page)).camera;
  await page.click("#fitSelection");
  assert.notDeepEqual((await assembly(page)).camera, zoomedCamera, "explicit Fit still works");
  await c.click('[data-vessel="a-1"]');
  await c.drag(page.locator('[data-source="a-1"][data-module="drive"]').first(), { x: 900, y: 800 });
  const ready = await assembly(page); assert.equal(ready.prototype, false);
  await deploy(c);
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.view.own.map(s => s.id).sort()), ready.ships.map(s => s.id).sort(),
    "the supported engine actually deploys every distinct split hull");
}));

test("keyboard Split shares the source entry; explicit Detach is separate and cancellation is safe", { skip: !chromium }, async () => withPage("keyboard", async (page, c) => {
  await openMatch(c); const initial = await assembly(page);
  const splitTarget = page.locator(".new-cluster");
  assert.equal(await splitTarget.getAttribute("aria-label"), "Split to new ship");
  await splitTarget.press("Tab");
  const focusId = () => page.evaluate(() => document.activeElement?.id);
  assert.equal(await focusId(), "wakeRulesToggle");
  assert.equal(await page.getAttribute("#wakeRulesToggle", "aria-disabled"), "true");
  await page.keyboard.press("Tab");
  assert.equal(await focusId(), "deploy");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await focusId(), "wakeRulesToggle");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await splitTarget.evaluate(el => el === document.activeElement), true);
  await page.locator('[data-vessel="a-1"]').focus();
  const bubble = page.locator('[data-source="a-1"][data-module="drive"]').first();
  await bubble.waitFor({ state: "visible" });
  await bubble.focus(); await page.keyboard.press("Space");
  await page.locator(".new-cluster").focus(); await page.keyboard.press("Enter");
  const split = await assembly(page), child = split.ships.at(-1);
  assert.equal(split.ships.length, initial.ships.length + 1);
  assert.equal(child.arrivalGroup, split.ships[0].arrivalGroup);
  assert.notEqual(child.offset, split.ships[0].offset); assert.equal(split.prototype, false);
  assert.deepEqual(split.camera, initial.camera);
  await page.locator(`[data-vessel="${child.id}"]`).focus();
  const childBubble = page.locator(`[data-source="${child.id}"][data-module="drive"]`);
  await childBubble.waitFor({ state: "visible" }); await childBubble.focus();
  await page.keyboard.press("Space"); await page.keyboard.press("Escape");
  assert.deepEqual(await assembly(page), split);
  for (const selector of ["[data-group-arrivals]", "[data-detach-arrival]", "[data-reset-arrivals]"]) {
    assert.equal(await page.isVisible(selector), true);
  }
  assert.equal(await page.isEnabled("[data-group-arrivals]"), false, "grouping needs multiple selected ships");
  assert.equal(await page.isEnabled("[data-detach-arrival]"), true);
  await page.locator("[data-detach-arrival]").focus(); await page.keyboard.press("Enter");
  const detached = await assembly(page);
  assert.equal(detached.groups.length, 2); assert.notEqual(detached.ships.at(-1).arrivalGroup, split.ships[0].arrivalGroup);
  assert.deepEqual(detached.groups[0], split.groups[0]); assert.deepEqual(detached.camera, split.camera);
  await page.locator("#map").focus(); await page.keyboard.press("0"); await page.click("#fit");
  const offLayer = await assembly(page);
  await page.locator('[data-vessel="a-1"]').focus(); await bubble.waitFor({ state: "visible" });
  await bubble.focus(); await page.keyboard.press("Space");
  await page.locator(".new-cluster").focus(); await page.keyboard.press("Enter");
  const secondSplit = await assembly(page);
  assert.deepEqual(secondSplit.camera, offLayer.camera, "off-layer splitting also preserves the camera");
  assert.equal(secondSplit.groups.length, 2);
  assert.equal(secondSplit.ships.at(-1).arrivalGroup, secondSplit.ships[0].arrivalGroup,
    "a keyboard split inherits its source group even when a different group is selected");
  assert.deepEqual(secondSplit.groups, detached.groups);
  assert.equal(new Set(secondSplit.ships.map(s => s.offset)).size, secondSplit.ships.length);
}));

test("keyboard hull merge cycles eligible destinations, cancels and restores focus after committing", { skip: !chromium }, async () => withPage("keyboard-merge", async (page, c) => {
  await openMatch(c);
  const source = page.locator('[data-vessel="a-1"]'), dest = page.locator('[data-vessel="a-2"]');
  const before = await assembly(page);
  await source.press("Space");
  assert.equal(await source.getAttribute("aria-pressed"), "true");
  await page.locator(".new-cluster").press("Enter");
  assert.deepEqual(await assembly(page), before);
  await page.keyboard.press("Escape");
  assert.equal(await source.evaluate(el => document.activeElement === el), true);
  await source.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Merge into…" }).click();
  await page.mouse.move(1000, 970);
  await page.keyboard.press("Tab");
  assert.equal(await dest.evaluate(el => document.activeElement === el), true);
  const preview = page.locator("[data-drop-preview]");
  assert.match(await preview.textContent(), /Merge into/);
  const overlaps = await preview.evaluate(el => {
    const r = el.getBoundingClientRect();
    return [...document.querySelectorAll("#deployment .instrument-heading,#deployment .expanded .cluster-modules")].flatMap(panel => {
      const p = panel.getBoundingClientRect();
      return r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top
        ? [{ panel: panel.className, bounds: p.toJSON(), preview: r.toJSON() }] : [];
    });
  });
  if (process.env.PATTERN_WORKSHOP_SCREENS) await page.screenshot({ path: ".test-work/patterns/screens/fleet-builder-keyboard-merge.png" });
  assert.deepEqual(overlaps, [], "the destination preview keeps the budget and open kit visible");
  await page.keyboard.press("Enter");
  assert.equal(await source.count(), 0);
  assert.equal(await dest.evaluate(el => document.activeElement === el), true);
  assert.match(await page.locator("[data-pickup-status]").textContent(), /merged into/);
  assert.deepEqual((await assembly(page)).groups, before.groups);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  assert.deepEqual(await assembly(page), before);
}));

test("300-point assembly keeps an expanded kit and its controls in the viewport", { skip: !chromium }, async () => withPage("max-kit", async (page, c) => {
  c.setupBudget = 300;
  await openMatch(c);
  const { ships } = await assembly(page);
  const count = ship => Object.values(ship.modules).reduce((a, n) => a + n, 0);
  const largest = ships.reduce((a, b) => count(a) > count(b) ? a : b);
  const token = page.locator(`[data-vessel="${largest.id}"]`);
  await token.click();
  const kit = page.locator(`[data-cluster="${largest.id}"] .cluster-modules`);
  await kit.waitFor({ state: "visible" });
  const box = await kit.boundingBox();
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1920 && box.y + box.height <= 1080);
  const entryUsable = await page.evaluate(() => {
    const r = document.querySelector("#map").getBoundingClientRect();
    return window.__systemUI.state.markers.filter(m => m.kind === "arrival-entry" || m.kind === "course").every(m =>
      document.elementFromPoint(r.left + m.x, r.top + m.y)?.id === "map");
  });
  assert.ok(entryUsable, "the expanded kit must not take pointer access away from the arrival or velocity handle");
  assert.equal(await page.locator("#vectorReadout").evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }), true, "the expanded kit must leave the vector precision control click-accessible");
  assert.equal(await kit.locator(".module-bubble").count(), count(largest));
  assert.equal(await kit.locator(".kit-metrics").evaluate(el => el.scrollWidth <= el.clientWidth), true);
  const laser = kit.locator('[data-module="laser"]').first(), sensor = kit.locator('[data-module="sensor"]').first();
  await laser.click();
  const plus = kit.getByRole("button", { name: "Add one laser" });
  assert.equal(await plus.isDisabled(), true);
  await plus.hover();
  assert.match(await page.locator("#instrument-tip").innerText(), /Purchase limit: 8 laser modules/);
  await round4(page, "relic-stepper-laser-cap");
  await sensor.click();
  const sensorCount = largest.modules.sensor;
  const balance = kit.locator(".kit-balance"), metrics = kit.locator(".kit-metrics output");
  assert.equal(await balance.innerText(), "Budget balanced");
  const sensorField = kit.getByRole("spinbutton", { name: "Sensor count" });
  const originalMetrics = await metrics.allTextContents();
  await sensorField.fill(String(sensorCount + 1));
  assert.equal(await balance.innerText(), "Preview · Refund 2 pts to deploy");
  assert.deepEqual(await metrics.allTextContents(), [String(count(largest) + 1),
    `${(1.1 * largest.modules.drive / (count(largest) + 1)).toFixed(2)} km/s²`, `${parseInt(originalMetrics[2]) + 2} pts`]);
  assert.equal((await assembly(page)).ships.find(s => s.id === largest.id).modules.sensor, sensorCount);
  await sensorField.press("Escape");
  assert.deepEqual(await metrics.allTextContents(), originalMetrics);
  const add = kit.getByRole("button", { name: "Add one sensor" });
  const deployBox = await page.locator("#deploy").boundingBox(), tokenBox = await token.boundingBox();
  await add.click();
  assert.equal(await balance.innerText(), "Refund 2 pts to deploy");
  assert.equal(await page.locator("#deploymentIssues").innerText(), "2 pts over");
  assert.deepEqual(await page.locator("#deploy").boundingBox(), deployBox);
  assert.deepEqual(await token.boundingBox(), tokenBox);
  assert.ok(await add.evaluate(el => document.activeElement === el));
  await page.mouse.move(880, 320);
  await round4(page, "relic-kit-over");
  await page.keyboard.press("ControlOrMeta+z");
  assert.deepEqual(await metrics.allTextContents(), originalMetrics);
  assert.equal(await balance.innerText(), "Budget balanced");
  const minus = kit.getByRole("button", { name: "Remove one sensor" });
  await minus.click();
  assert.equal(await balance.innerText(), "Spend 2 pts to deploy");
  assert.equal(await kit.getByRole("spinbutton", { name: "Sensor count" }).inputValue(), String(sensorCount - 1));
  assert.equal(await minus.evaluate(el => el === document.activeElement), true);
  const buy = page.locator('[data-palette="sensor"]');
  await buy.hover();
  const tip = page.locator("#instrument-tip");
  assert.match(await tip.innerText(), new RegExp(`Add Sensor to ${largest.name}`));
  assert.equal(await tip.evaluate(el => {
    const r = el.getBoundingClientRect();
    return [...document.querySelectorAll(".mapTools,#status,.module-palette,#deployment .instrument-heading")].every(target => {
      const a = target.getBoundingClientRect();
      return r.left >= a.right || r.right <= a.left || r.top >= a.bottom || r.bottom <= a.top;
    });
  }), true, "the purchase tip does not cover the budget, palette, time, or map toolbar");
  await round4(page, "relic-refund-then-buy");
  await buy.click();
  assert.equal((await assembly(page)).ships.find(s => s.id === largest.id).modules.sensor, sensorCount);
  await round4(page, "relic-purchase-restored");
  if (process.env.PATTERN_WORKSHOP_SCREENS) {
    const screens = path.resolve(".test-work", "patterns", "screens");
    await fs.mkdir(screens, { recursive: true });
    await page.screenshot({ path: path.join(screens, "fleet-builder-300.png"), animations: "disabled" });
  }
}));

test("large assembly rail scrolls to the selected kit and names a coasting hull", { skip: !chromium }, async () => withPage("long-rail", async (page, c) => {
  c.setupBudget = 300; await openMatch(c);
  const last = "a-60", name = "Unpowered long-range survey instrument";
  await page.evaluate(({ last, name }) => {
    const ui = window.__systemUI, { state } = ui;
    state.plan.ships = Array.from({ length: 60 }, (_, i) => ({
      ...state.plan.ships[0], id: `a-${i + 1}`, name: i === 59 ? name : `Picket ${i + 1}`,
      modules: i === 59 ? { shield: 2, sensor: 1 } : { drive: 5 }, offset: 10 * i,
    }));
    state.fleetSelection = last; ui.render();
  }, { last, name });
  const rail = page.locator(".assembly-field"), token = page.locator(`[data-vessel="${last}"]`);
  assert.equal(await rail.locator(".rail-scroll-label").isVisible(), true);
  await token.click();
  const kit = page.locator(`[data-cluster="${last}"] .cluster-modules`), [row, panel] = await Promise.all([token.boundingBox(), kit.boundingBox()]);
  assert.ok(panel.y < row.y + row.height && panel.y + panel.height > row.y,
    `expanded kit stays beside the scrolled token: ${JSON.stringify({ row, panel })}`);
  assert.match(await token.innerText(), /NO THRUST/);
  assert.match(await token.getAttribute("data-tip"), new RegExp(name));
  assert.equal(await token.locator(".ship-name").innerText(), name);
  assert.equal(await kit.locator(".kit-ship-name").innerText(), name);
  await page.mouse.move(900, 600);
  await token.hover();
  await round4(page, "rail-tooltip-60");
  await railTooltip(page, token, name);
  if (process.env.PATTERN_WORKSHOP_SCREENS) await page.screenshot({ path: ".test-work/patterns/screens/fleet-builder-long-rail.png" });
}));

test("skirmish kit uses the same keyboard pickup, explicit drop, and refund", { skip: !chromium }, async () => withPage("skirmish-kit", async (page, c) => {
  await page.goto(`${c.url}/game.html`);
  const builder = page.locator("#tacticalFleetBuilder"), ship = builder.locator("[data-vessel]").first();
  await ship.click();
  await page.locator("#goBtn").hover();
  assert.doesNotMatch((await page.locator("#instrument-tip").isVisible()) ? await page.locator("#instrument-tip").textContent() : "", /Seeker 1/);
  const undo = page.locator("#undoAssembly");
  await undo.focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.locator("#redoAssembly").evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Tab");
  assert.equal(await builder.locator("[data-palette]").first().evaluate(el => el === document.activeElement), true);
  const id = await ship.getAttribute("data-vessel");
  const drives = builder.locator(`[data-source="${id}"][data-module="drive"]`), driveCount = await drives.count();
  const palette = builder.getByRole("button", { name: "Add Drive", exact: true });
  const kit = builder.locator(`[data-cluster="${id}"] .kit-metrics`);
  assert.match(await kit.innerText(), /Mass[\s\S]*Rated acceleration[\s\S]*u\/s²[\s\S]*Cost[\s\S]*pts/);
  await palette.press("Space"); await page.keyboard.press("Enter");
  assert.equal(await drives.count(), driveCount, "pickup never drops until the player chooses a destination");
  await ship.press("Enter");
  assert.equal(await drives.count(), driveCount + 1);
  await drives.last().press("Space");
  await builder.getByRole("button", { name: "Refund module" }).press("Enter");
  assert.equal(await drives.count(), driveCount);
  await undo.click(); assert.equal(await drives.count(), driveCount + 1);
  await undo.click(); assert.equal(await drives.count(), driveCount);
  await page.locator("#redoAssembly").click(); assert.equal(await drives.count(), driveCount + 1);
  await page.locator("#redoAssembly").click(); assert.equal(await drives.count(), driveCount);
  const spin = builder.getByRole("spinbutton", { name: "Drive count" });
  await spin.fill(String(driveCount + 2));
  await spin.press("Enter");
  assert.equal(await drives.count(), driveCount + 2);
  const sensor = builder.locator(`[data-source="${id}"][data-module="sensor"]`).first();
  await sensor.click();
  const sensorCount = builder.getByRole("spinbutton", { name: "Sensor count" });
  assert.equal(await sensorCount.inputValue(), "1");
  await drives.first().press("Enter");
  assert.equal(await spin.inputValue(), String(driveCount + 2));
  await sensor.press("Enter");
  assert.equal(await sensorCount.inputValue(), "1");
  await builder.getByRole("button", { name: "Add one sensor" }).click();
  assert.equal(await sensorCount.inputValue(), "2");
  assert.equal(await drives.count(), driveCount + 2, "the plus button does not buy a drive");
  await round4(page, "skirmish-sensor-stepper");
  await sensorCount.fill("9");
  assert.equal(await page.locator("#goBtn").isDisabled(), true);
  await page.locator("#goBtn").press("Enter");
  assert.equal(await sensorCount.inputValue(), "9");
  assert.match(await builder.locator(".kit-count-error").innerText(), /Enter 0–8 sensors/);
  await sensorCount.press("Escape");
  assert.equal(await sensorCount.inputValue(), "2");
  await sensorCount.fill("3"); await sensorCount.press("Enter");
  const minus = builder.getByRole("button", { name: "Remove one sensor" });
  await minus.focus(); await page.keyboard.press("Space"); await page.keyboard.press("Space");
  assert.equal(await sensorCount.inputValue(), "1");
  assert.equal(await minus.evaluate(el => el === document.activeElement), true);
  await sensorCount.focus(); await page.keyboard.press("Control+z");
  assert.equal(await sensorCount.inputValue(), "2");
  await round4(page, "skirmish-repeated-remove-undo");
  await round4(page, "skirmish-stepper");
  if (process.env.PATTERN_WORKSHOP_SCREENS) {
    const screens = path.resolve(".test-work", "patterns", "screens");
    await fs.mkdir(screens, { recursive: true });
    await page.screenshot({ path: path.join(screens, "fleet-builder-skirmish.png"), animations: "disabled" });
  }
}));

test("300 keyboard purchases validate and deploy, retaining the hull number", { skip: !chromium, timeout: 180_000 }, async () => withPage("300-purchases", async (page, c) => {
  c.setupBudget = 300; await openMatch(c);
  const purchase = page.locator('[data-palette="drive"]'), deployButton = page.locator("#deploy");
  await page.evaluate(() => {
    const ui = window.__systemUI;
    ui.state.plan.ships = [];
    ui.render();
  });
  for (let i = 0; i < 300; i++) {
    await purchase.focus();
    await page.keyboard.press("Space");
    await page.locator(".new-cluster").focus();
    await page.keyboard.press("Enter");
  }
  await page.locator('#deploy[aria-disabled="false"]').waitFor();
  const draft = await assembly(page);
  assert.equal(draft.ships.length, 300);
  assert.equal(new Set(draft.ships.map(s => s.offset)).size, 300);
  assert.match(await page.locator('[data-vessel="a-300"] .ship-name').innerText(), /300/);
  assert.equal(await page.locator('[data-vessel="a-299"]').evaluate(el => {
    const next = document.querySelector('[data-vessel="a-300"]').getBoundingClientRect(), r = el.getBoundingClientRect();
    return next.top === r.top && next.left > r.left;
  }), true, "the last sequential pair is read left to right");
  const setOffset = value => page.evaluate(value => {
    const ui = window.__systemUI;
    ui.state.plan.ships.at(-1).offset = value;
    ui.render();
  }, value);
  await setOffset(100001);
  assert.equal(await deployButton.isDisabled(), true);
  await page.waitForFunction(() => document.activeElement?.dataset.vessel === "a-300" &&
    document.getElementById("deploy").getAttribute("aria-description").includes("100000"));
  await setOffset(draft.ships.at(-1).offset);
  await page.locator('#deploy[aria-disabled="false"]').waitFor();
  if (process.env.PATTERN_WORKSHOP_SCREENS) await page.screenshot({ path: ".test-work/patterns/screens/fleet-builder-300-purchased.png", animations: "disabled" });
  await deployButton.click();
  await page.waitForFunction(() => window.__systemUI.state.view.submitted && !window.__systemUI.state.busy);
  assert.match(await deployButton.innerText(), /Fleet sealed/);
  if (process.env.PATTERN_WORKSHOP_SCREENS) await page.screenshot({ path: ".test-work/patterns/screens/fleet-builder-300-accepted.png", animations: "disabled" });
}));

test("invalid Relic Run count cannot seal, even on an exact-budget fleet", { skip: !chromium }, async () => withPage("count-deploy", async (page, c) => {
  c.setupBudget = 125; await openMatch(c);
  const requests = [];
  page.on("request", req => { if (req.url().endsWith("/deploy")) requests.push(req.postDataJSON()); });
  const deploy = page.locator("#deploy");
  await page.locator('#deploy[aria-disabled="false"]').waitFor();
  await page.locator('[data-vessel="a-1"]').click();
  await page.locator('[data-source="a-1"][data-module="sensor"]').first().click();
  const count = page.getByRole("spinbutton", { name: "Sensor count" });
  assert.equal(await count.inputValue(), "2");
  await count.fill("9");
  assert.equal(await deploy.isDisabled(), true);
  assert.equal(await deploy.getAttribute("title"), null);
  assert.equal(await page.getByRole("button", { name: "Remove one sensor" }).isDisabled(), true);
  await deploy.focus(); await page.keyboard.press("Enter");
  assert.match(await page.locator("[data-pickup-status]").innerText(), /Enter 0–8 sensors/);
  await round4(page, "relic-disabled-deploy-enter");
  await deploy.click({ force: true });
  assert.equal(requests.length, 0);
  assert.equal(await count.inputValue(), "9");
  assert.match(await page.locator(".kit-count-error").innerText(), /Enter 0–8 sensors/);
  await round4(page, "relic-invalid-count-blocked");
  await count.press("Escape");
  assert.equal(await count.inputValue(), "2");
  await count.fill("-1");
  await count.fill("1"); await count.press("Enter");
  assert.equal((await assembly(page)).ships[0].modules.sensor, 1);
  await page.locator('[data-vessel="a-2"]').click();
  await page.getByRole("button", { name: "Add Sensor", exact: true }).click();
  await page.locator('[data-vessel="a-1"]').click();
  await page.locator('#deploy[aria-disabled="false"]').waitFor();
  await round4(page, "relic-count-corrected");
  await deploy.click();
  await page.waitForFunction(() => window.__systemUI.state.view.submitted && !window.__systemUI.state.busy);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].plan.ships.find(s => s.id === "a-1").modules.sensor, 1);
  await round4(page, "relic-count-sealed");
}));

test("Relic Run keeps count drafts per hull and clears them on last-module transfer and doctrine replacement", { skip: !chromium }, async () => withPage("count-scope", async (page, c) => {
  c.setupBudget = 125; await openMatch(c);
  const deploy = page.locator("#deploy"), ready = page.locator('#deploy[aria-disabled="false"]'),
    live = page.locator("[data-pickup-status]");
  const lead = page.locator('[data-vessel="a-1"]'), east = page.locator('[data-vessel="a-2"]');
  const laser = page.locator('[data-source="a-1"][data-module="laser"]');
  await ready.waitFor(); await lead.click(); await laser.click();
  const count = page.getByRole("spinbutton", { name: "Laser count" });
  await count.fill("9"); await east.click();
  assert.match(await deploy.getAttribute("aria-description"), /Fix count to edit Pathfinder Lead’s laser count/);
  await lead.click(); await laser.click();
  assert.equal(await count.inputValue(), "9");
  const start = await laser.boundingBox(), end = await east.boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2); await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 }); await page.mouse.up();
  await ready.waitFor();
  assert.match(await live.innerText(), /Laser count edit cancelled: no lasers left on Pathfinder Lead\..*to undo/);
  await round4(page, "relic-transfer-cancels-count");
  await lead.click(); await page.locator('[data-source="a-1"][data-module="sensor"]').first().click();
  await page.getByRole("spinbutton", { name: "Sensor count" }).fill("9");
  await page.locator("#assemblyDoctrine-combobox").click();
  await page.locator('[role="listbox"]:visible [role="option"]').filter({ hasText: "Silent Knives" }).click();
  await ready.waitFor();
  assert.match(await live.innerText(), /Module count edits cancelled: fleet replaced/);
  assert.match(await lead.innerText(), /Knife Carrier/);
  await round4(page, "relic-preset-cancels-count");
  await lead.click();
  await page.getByRole("spinbutton", { name: "Drive count" }).fill("14");
  assert.equal(await deploy.isDisabled(), true);
  await page.locator("#undoFleet").click();
  await ready.waitFor();
  assert.match(await live.innerText(), /Module count edits cancelled: fleet replaced/);
  assert.match(await lead.innerText(), /Pathfinder Lead/);
}));

for (const relic of [true, false]) {
  const mode = relic ? "relic" : "skirmish";
  test(`${mode} announces assembly history and validates keyboard renames`, { skip: !chromium }, async () => withPage(`${mode}-history-announced`, async (page, c) => {
    if (relic) { c.setupBudget = 125; await openMatch(c); }
    else await page.goto(`${c.url}/game.html`);
    const builder = page.locator(relic ? "#fleetBuilder" : "#tacticalFleetBuilder");
    const ship = builder.locator("[data-vessel]");
    const source = builder.locator(`[data-vessel="${await ship.first().getAttribute("data-vessel")}"]`);
    const dest = builder.locator(`[data-vessel="${await ship.nth(1).getAttribute("data-vessel")}"]`);
    const name = await source.locator(".ship-name").textContent(), target = await dest.locator(".ship-name").textContent();
    const utterance = `${name} merged into ${target}.`, live = page.locator("[data-pickup-status]");
    const redo = page.locator(relic ? "#redoFleet" : "#redoAssembly"), undo = page.locator(relic ? "#undoFleet" : "#undoAssembly");
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    assert.equal(await live.getAttribute("role"), "status");
    assert.equal(await redo.getAttribute("title"), null);
    assert.match(await redo.getAttribute("data-tip"), /No assembly edit to redo/);
    assert.match(await redo.getAttribute("aria-description"), /No assembly edit to redo/);
    await source.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Merge into…" }).press("Enter");
    await dest.press("Enter");
    assert.equal(await source.count(), 0);
    const merged = await live.textContent();
    assert.ok(merged.includes(utterance), `Expected ${utterance}; announced ${merged}`);
    await page.keyboard.press(`${modifier}+z`);
    assert.equal(await source.count(), 1);
    const undone = await live.textContent();
    assert.ok(undone.startsWith(`Undid: ${utterance}`));
    assert.match(undone, /(?:⌘⇧Z|Ctrl\+Shift\+Z) to redo/);
    assert.doesNotMatch(undone, /to undo/);
    assert.equal(await undo.isDisabled(), true);
    assert.equal(await undo.getAttribute("title"), null);
    await page.keyboard.press(`${modifier}+Shift+z`);
    assert.equal(await source.count(), 0);
    const redone = await live.textContent();
    assert.ok(redone.startsWith(`Redid: ${utterance}`));
    assert.match(redone, /(?:⌘Z|Ctrl\+Z) to undo/);
    await page.keyboard.press(`${modifier}+Shift+z`);
    assert.equal(await live.textContent(), "Nothing to redo.");
    await page.keyboard.press(`${modifier}+z`);
    assert.equal(await source.count(), 1);
    await page.keyboard.press(`${modifier}+z`);
    assert.equal(await live.textContent(), "Nothing to undo.");

    const focused = () => source.evaluate(el => el === document.activeElement);
    const edit = page.getByRole("textbox", { name: "Ship name" });
    const beginRename = async () => {
      await source.press("Shift+F10");
      await page.getByRole("menuitem", { name: "Rename", exact: true }).press("Enter");
      assert.equal(await edit.evaluate(el => el === document.activeElement), true);
    };
    const ariaLabel = await source.getAttribute("aria-label");
    await beginRename();
    await page.keyboard.press(`${modifier}+a`); await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    assert.equal(await edit.evaluate(el => el === document.activeElement), true);
    assert.equal(await edit.getAttribute("aria-invalid"), "true");
    const error = page.locator(`#${await edit.getAttribute("aria-describedby")}`);
    assert.equal(await error.innerText(), "Enter a ship name.");
    assert.equal(await error.isVisible(), true);
    assert.equal(await source.getAttribute("aria-label"), ariaLabel);
    assert.equal(await undo.isDisabled(), true);
    await round4(page, `${mode}-blank-rename`);
    await page.keyboard.press("Escape");
    assert.equal(await focused(), true);
    assert.equal(await source.locator(".ship-name").textContent(), name);
    await beginRename(); await edit.fill("   ");
    await page.keyboard.press("Enter");
    assert.equal(await edit.getAttribute("aria-invalid"), "true");
    await edit.fill("  Forward Watch  ");
    assert.equal(await edit.getAttribute("aria-invalid"), null);
    await page.keyboard.press("Enter");
    assert.equal(await focused(), true);
    assert.equal(await source.locator(".ship-name").innerText(), "Forward Watch");
    assert.match(await source.getAttribute("aria-label"), /^Forward Watch;/);
    const renamed = `Renamed ${name} to Forward Watch.`;
    assert.ok((await live.textContent()).startsWith(renamed));
    assert.match(await live.textContent(), /(?:⌘Z|Ctrl\+Z) to undo\.$/);
    await round4(page, `${mode}-rename-token-focus`);
    await page.keyboard.press(`${modifier}+z`);
    assert.equal(await source.getAttribute("aria-label"), ariaLabel);
    assert.ok((await live.textContent()).startsWith(`Undid: ${renamed}`));
  }));

  test(`${mode} commits counts with Tab and reopens the exact zero-count editor`, { skip: !chromium }, async () => withPage(`${mode}-count-recovery`, async (page, c) => {
    if (relic) { c.setupBudget = 125; await openMatch(c); }
    else await page.goto(`${c.url}/game.html`);
    const builder = page.locator(relic ? "#fleetBuilder" : "#tacticalFleetBuilder");
    const lead = builder.locator("[data-vessel]").first(), other = builder.locator("[data-vessel]").nth(1);
    const kind = relic ? "laser" : "sensor", label = relic ? "Laser" : "Sensor", name = relic ? "Pathfinder Lead" : "Seeker 1";
    await lead.click();
    const token = builder.locator(`[data-source="${await lead.getAttribute("data-vessel")}"][data-module="${kind}"]`).first();
    const count = builder.getByRole("spinbutton", { name: `${label} count` });
    const remove = builder.getByRole("button", { name: `Remove one ${kind}` });
    const focused = target => target.evaluate(el => el === document.activeElement);
    await token.click(); assert.equal(await count.inputValue(), "1");
    await page.mouse.move(900, 600);
    await count.fill("2"); await count.press("Tab"); assert.equal(await focused(remove), true);
    await round4(page, `${mode}-count-tab`);
    await count.fill("1"); await count.press("Shift+Tab"); assert.equal(await focused(token), true);
    await token.hover();
    const tip = page.locator("#instrument-tip").filter({ hasText: label });
    await tip.waitFor();
    const [tipBox, kitBox] = await Promise.all([tip.boundingBox(), builder.locator(".expanded .cluster-modules").boundingBox()]);
    assert.ok(tipBox.x >= kitBox.x + kitBox.width || tipBox.x + tipBox.width <= kitBox.x ||
      tipBox.y >= kitBox.y + kitBox.height || tipBox.y + tipBox.height <= kitBox.y,
    "the focused module’s tooltip leaves its kit controls clear");
    await round4(page, `${mode}-count-shift-tab`);
    await count.fill("0"); await count.press("Enter");
    assert.equal(await token.count(), 0);
    await count.fill("9"); await other.click();
    await builder.getByRole("button", { name: `Add ${label}`, exact: true }).click();
    const deploy = page.locator(relic ? "#deploy" : "#goBtn");
    assert.equal(await deploy.isDisabled(), true);
    assert.match(await deploy.getAttribute("aria-description"), new RegExp(name));
    const issue = page.getByRole("button", { name: `Fix count: ${label} for ${name}` });
    await issue.click();
    assert.equal(await focused(count), true);
    assert.equal(await count.inputValue(), "9");
    assert.equal(await token.count(), 0, "recovery does not install hardware");
    await other.click(); await deploy.focus(); await page.keyboard.press("Enter");
    assert.equal(await focused(count), true);
    assert.equal(await count.inputValue(), "9");
    await round4(page, `${mode}-zero-count-reopened`);
    await count.press("Escape"); assert.equal(await count.inputValue(), "0");
    await page.locator(`${relic ? "#deploy" : "#goBtn"}[aria-disabled=false]`).waitFor();
  }));
}

test("Relic Run assembly undoes and redoes successive refunds on a 13-drive hull", { skip: !chromium }, async () => withPage("drive-history", async (page, c) => {
  c.setupBudget = 125; await openMatch(c);
  await page.locator("#assemblyDoctrine-combobox").click();
  await page.locator('[role="listbox"]:visible [role="option"]').filter({ hasText: "Silent Knives" }).click();
  await page.locator('[data-vessel="a-1"]').click();
  await page.locator('[data-source="a-1"][data-module="drive"]').first().click();
  await page.mouse.move(1000, 970);
  const count = page.getByRole("spinbutton", { name: "Drive count" }), minus = page.getByRole("button", { name: "Remove one drive" });
  assert.equal(await count.inputValue(), "13");
  const note = page.locator(".kit-purchase-note:visible");
  assert.match(await note.innerText(), /8\/ship buy cap.*transfer\/merge/i);
  assert.equal(await count.getAttribute("aria-describedby"), await note.getAttribute("id"));
  await round4(page, "relic-13-drive-purchase-note");
  await minus.focus(); await page.keyboard.press("Space"); await page.keyboard.press("Space");
  assert.equal(await count.inputValue(), "11");
  await count.press("Control+z"); assert.equal(await count.inputValue(), "12");
  await count.press("Control+z"); assert.equal(await count.inputValue(), "13");
  await page.locator('#deploy[aria-disabled=false]').waitFor();
  await round4(page, "relic-multi-undo-13");
  await count.press("Control+Shift+z"); assert.equal(await count.inputValue(), "12");
  await count.press("Control+Shift+z"); assert.equal(await count.inputValue(), "11");
  await round4(page, "relic-multi-redo-11");
  await count.press("Control+z");
  assert.equal(await count.inputValue(), "12");
  await count.fill("13"); await count.press("Enter");
  const countError = page.locator(".kit-count-error:visible");
  assert.equal(await countError.innerText(), "Enter 0–12 drives. Purchases stop at 8; add more by transfer or merge.");
  assert.equal(await note.count(), 0, "the error replaces the purchase-limit note");
  await round4(page, "relic-12-drive-count-error");
  await count.press("Escape");
  assert.equal(await count.inputValue(), "12");
  assert.equal(await note.isVisible(), true);
  await minus.press("Space");
  assert.equal(await page.locator("#redoFleet").isDisabled(), true, "an alternate edit discards redo");
}));

test("capped palette offers legal destinations and focus tips leave the roster clear", { skip: !chromium }, async () => withPage("cap-focus", async (page, c) => {
  c.setupBudget = 125; await openMatch(c);
  const lead = page.locator('[data-vessel="a-1"]'), short = page.locator('[data-vessel="a-2"]');
  await lead.click();
  const palette = page.getByRole("button", { name: "Add Drive", exact: true });
  await palette.hover();
  const tip = page.locator("#instrument-tip");
  assert.match(await tip.innerText(), /^Purchase limit: 8 drive modules[\s\S]*Drag or press Space to add Drive/);
  await round4(page, "palette-at-cap");
  await palette.click();
  assert.match(await page.locator("[data-pickup-status]").innerText(), /^Purchase limit/);
  assert.equal((await assembly(page)).ships[0].modules.drive, 8);
  await round4(page, "palette-at-cap-click");
  await palette.press("Space");
  const split = page.getByRole("button", { name: "Split to new ship" });
  await page.keyboard.press("Shift+Tab");
  assert.equal(await split.evaluate(el => el === document.activeElement), true);
  assert.match(await page.locator("[data-drop-preview]").innerText(), /New ship · \+1 → 126\/125 pts · OVER/);
  await round4(page, "palette-at-cap-keyboard");
  await split.press("Enter");
  assert.equal((await assembly(page)).ships.at(-1).modules.drive, 1);
  await page.mouse.move(1100, 980);
  await short.focus();
  assert.equal(await tip.isVisible(), false, "an untruncated name needs no tooltip");
  const name = "Long Range Pathfinder West with very lengthy fleet designation Z";
  await page.evaluate(name => {
    const ui = window.__systemUI;
    ui.state.plan.ships[2].name = name;
    ui.state.fleetSelection = "a-3";
    ui.render();
  }, name);
  const long = page.locator('[data-vessel="a-3"]');
  await page.keyboard.press("Tab");
  await page.locator("#map").hover({ position: { x: 1100, y: 980 } });
  await long.focus();
  await tip.waitFor();
  assert.equal(await tip.innerText(), name);
  assert.ok((await tip.boundingBox()).x >= (await page.locator(".assembly-field").boundingBox()).x +
    (await page.locator(".assembly-field").boundingBox()).width, "focus tooltip stays outside the rail");
  await round4(page, "rail-keyboard-tooltip");
}));

test("deployment validation outage can retry the identical draft without editing or sealing", { skip: !chromium }, async () => withPage("validation-retry", async (page, c) => {
  c.setupBudget = 125; await openMatch(c);
  await page.locator('[data-vessel="a-1"]').click();
  const plus = page.getByRole("button", { name: "Add one drive" });
  assert.equal(await page.getByRole("spinbutton", { name: "Drive count" }).inputValue(), "8");
  assert.equal(await plus.isDisabled(), true);
  assert.match(await plus.getAttribute("aria-description"), /Purchase limit: 8 drive modules/);
  await plus.hover();
  await round4(page, "relic-stepper-drive-cap");
  const bodies = [];
  await page.route("**/api/system/matches/*/validate", async route => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) return route.fulfill({ status: 503, body: "Offline for maintenance." });
    await route.continue();
  });
  await page.evaluate(() => {
    const ui = window.__systemUI;
    ui.state.plan.ships[0].name += " revised";
    ui.render();
  });
  const retry = page.getByRole("button", { name: "Retry validation" }), deploy = page.locator("#deploy");
  await retry.waitFor();
  assert.equal(await deploy.isDisabled(), true);
  await round4(page, "relic-503-retry");
  await retry.press("Enter");
  await page.locator('#deploy[aria-disabled="false"]').waitFor();
  assert.equal(await retry.isVisible(), false);
  assert.deepEqual(bodies, [bodies[0], bodies[0]]);
  assert.equal(await page.evaluate(() => window.__systemUI.state.view.submitted), false);
  await round4(page, "relic-validation-recovered");
}));

test("skirmish precision displays all coordinates and rejects incomplete or excessive edits", { skip: !chromium }, async () => withPage("skirmish-precision", async (page, c) => {
  await page.goto(`${c.url}/game.html`);
  const ship = page.locator("#tacticalFleetBuilder [data-vessel]").first();
  await ship.click();
  const id = await ship.getAttribute("data-vessel");
  const read = () => page.evaluate(id => {
    const { x, y, vx, vy } = window.__gameUI.state.plan.ships.find(s => s.id === id);
    return [x, y, vx, vy];
  }, id);
  const before = await read();
  await page.locator("#vectorReadout").click();
  const fields = page.locator("#vectorFields input");
  assert.deepEqual(await fields.evaluateAll(es => es.map(e => e.valueAsNumber)), before.map(v => Math.round(v * 100) / 100));
  if (process.env.PATTERN_WORKSHOP_SCREENS) await page.screenshot({ path: ".test-work/patterns/screens/skirmish-precision.png", animations: "disabled" });
  const vx = fields.nth(2);
  await vx.fill("99");
  assert.deepEqual(await read(), before);
  assert.match(await page.locator("#goBtn").getAttribute("aria-description"), /vector editor/);
  await page.locator('#tacticalFleetBuilder [data-palette="drive"]').click();
  assert.equal(await vx.inputValue(), "99", "an unrelated hardware edit does not replace the precision draft");
  await vx.fill("");
  assert.deepEqual(await read(), before);
  assert.match(await page.locator("#skirmishSpeedError").innerText(), /Enter a number/);
  await vx.fill("0");
  assert.deepEqual(await read(), [before[0], before[1], 0, before[3]]);
}));

test("sealed assembly controls stay focusable with reasons and cannot mutate hardware or entries", { skip: !chromium }, async () => withPage("sealed", async (page, c) => {
  await openMatch(c); await c.click("#deploy");
  const purchase = page.locator('[data-palette="drive"]');
  await page.waitForFunction(() => window.__systemUI.state.view.submitted && !window.__systemUI.state.busy);
  const sealedButton = page.locator("#deploy");
  assert.match(await sealedButton.innerText(), /Fleet sealed/);
  assert.match(await sealedButton.getAttribute("aria-description"), /wait for the opponent/i);
  assert.equal(await sealedButton.getAttribute("aria-disabled"), "true");
  await page.locator("#map").focus();
  await page.mouse.move(900, 600);
  if (process.env.PATTERN_WORKSHOP_SCREENS) await page.screenshot({ path: ".test-work/patterns/screens/fleet-builder-sealed.png" });
  const sealed = await assembly(page);
  let releasePoll;
  const pattern = "**/api/system/matches/*";
  await page.route(pattern, async route => {
    if (route.request().method() === "GET") await new Promise(resolve => { releasePoll = resolve; });
    await route.continue();
  });
  try {
    await page.waitForFunction(() => window.__systemUI.state.busy);
    assert.equal(await purchase.evaluate(el => el.disabled), false, "background polling must not native-disable an aria-disabled control");
    for (const control of [purchase, page.locator("[data-detach-arrival]"), page.locator(".new-cluster")]) {
      await control.focus();
      assert.equal(await control.evaluate(el => el === document.activeElement), true);
      assert.match(await page.locator("#instrument-tip").textContent(), /fleet is deployed; awaiting the other player/);
      assert.equal(await page.locator("#instrument-tip").isVisible(), true);
      const b = await control.boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await control.press("Enter"); await control.press("Space");
      assert.deepEqual(await assembly(page), sealed);
    }
  } finally {
    releasePoll?.();
    await page.waitForFunction(() => !window.__systemUI.state.busy);
    await page.unroute(pattern);
  }
}));

test("detached and coincident entries drag only the selected group, without camera or hull reassignment", { skip: !chromium }, async () => withPage("independent", async (page, c) => {
  await openMatch(c); await page.mouse.move(900, 600); await page.mouse.wheel(0, 180); await page.waitForTimeout(100);
  const initial = await assembly(page);
  await c.click('[data-vessel="a-1"]'); await page.click("[data-detach-arrival]");
  const detached = await assembly(page), parent = detached.groups.find(g => g.id === "G1"), child = detached.groups.find(g => g.id !== "G1");
  assert.equal(detached.groups.length, 2); assert.deepEqual(parent, initial.groups[0]);
  assert.notEqual(child.entryBearing, parent.entryBearing); assert.deepEqual(detached.camera, initial.camera);
  const target = async delta => {
    const publicPoint = await page.evaluate(delta => {
      const a = window.__systemUI.state.view.arrival, bearing = a.bearing + delta;
      return { x: a.radius * Math.cos(bearing), y: a.radius * Math.sin(bearing), layer: a.layer };
    }, delta);
    return c.mapPoint(publicPoint);
  };
  await c.move(await entry(c, child.id));
  assert.deepEqual(await page.locator(".arrival-affected").evaluateAll(es => es.map(e => e.dataset.cluster)), ["a-1"]);
  await c.drag(await entry(c, child.id), await target(.27));
  const moved = await assembly(page);
  assert.deepEqual(moved.groups.find(g => g.id === parent.id), parent, "G2 entry dragging never moves G1");
  assert.deepEqual(moved.ships, detached.ships); assert.deepEqual(moved.camera, initial.camera);
  const velocity = await page.evaluate(id => {
    const m = window.__systemUI.state.markers.find(m => m.kind === "course" && m.groupId === id),
      r = document.querySelector("#map").getBoundingClientRect();
    return { x: r.left + m.x, y: r.top + m.y };
  }, child.id);
  await c.drag(velocity, { x: velocity.x + 18, y: velocity.y - 22 });
  const retasked = await assembly(page);
  assert.deepEqual(retasked.groups.find(g => g.id === parent.id), parent, "velocity edits also remain group-local");
  assert.notDeepEqual(retasked.groups.find(g => g.id === child.id), moved.groups.find(g => g.id === child.id));
  await c.drag(await entry(c, child.id), await entry(c, parent.id));
  const coincident = await assembly(page), childAtParent = coincident.groups.find(g => g.id === child.id);
  assert.deepEqual(coincident.groups.find(g => g.id === parent.id), parent);
  const points = [await entry(c, child.id), await entry(c, parent.id)];
  assert.ok(Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) < 1);
  await c.move(points[0]);
  assert.deepEqual(await page.locator(".arrival-affected").evaluateAll(es => es.map(e => e.dataset.cluster)), ["a-1"],
    "the selected G2 entry stays hit-testable at coincidence");
  await page.locator('[data-vessel="a-2"]').focus(); await page.keyboard.press("Enter");
  await c.move(await entry(c, parent.id));
  assert.deepEqual(await page.locator(".arrival-affected").evaluateAll(es => es.map(e => e.dataset.cluster)),
    detached.ships.filter(s => s.arrivalGroup === parent.id).map(s => s.id), "keyboard rail selection makes coincident G1 the topmost entry");
  await c.drag(await entry(c, parent.id), await target(-.15));
  const final = await assembly(page);
  assert.deepEqual(final.groups.find(g => g.id === child.id), childAtParent, "dragging the selected coincident G1 never moves G2");
  assert.notEqual(final.groups.find(g => g.id === parent.id).entryBearing, parent.entryBearing);
  assert.deepEqual(final.ships, detached.ships); assert.deepEqual(final.camera, initial.camera);
}));

test("instrument combobox keyboard, mouse, live native options and edge placement", { skip: !chromium }, async () => withPage("select", async (page, c) => {
  await page.goto(c.url + "/system.html");
  await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]');
  const button = page.locator("#opponent-combobox");
  assert.equal(await button.getAttribute("role"), "combobox");
  assert.equal(await button.getAttribute("aria-label"), "Play against");
  await button.focus(); await page.keyboard.press("Alt+ArrowDown");
  assert.equal(await button.getAttribute("aria-expanded"), "true");
  const anchor = await button.boundingBox(), menu = await page.locator(".instrument-listbox:not([hidden])").boundingBox();
  assert.ok(Math.abs(menu.x - anchor.x) < 2, "the popup stays adjacent to its button inside filtered modal glass");
  assert.ok(Math.abs(menu.y - anchor.y - anchor.height - 4) < 2);
  await page.keyboard.press("Home"); await page.keyboard.press("Enter");
  assert.equal(await page.inputValue("#opponent"), "external");
  await page.evaluate(() => {
    const select = document.querySelector("#opponent");
    select.value = "heuristic";
    select.innerHTML = '<option value="one">One</option><option disabled value="two">Two</option><option value="three">Three</option>';
    select.value = "three"; window.selectChanges = 0;
    select.addEventListener("change", () => window.selectChanges++);
  });
  await page.waitForFunction(() => document.querySelector("#opponent-combobox").textContent === "Three");
  await button.press("Space"); await page.keyboard.press("Home"); await page.keyboard.press("ArrowDown");
  const active = await button.getAttribute("aria-activedescendant");
  assert.equal(await page.locator("#" + active).textContent(), "Three", "disabled rows are skipped");
  await page.keyboard.press("o"); await page.keyboard.press("Enter");
  assert.equal(await page.inputValue("#opponent"), "one"); assert.equal(await page.evaluate(() => window.selectChanges), 1);
  await button.click(); await page.locator('.instrument-listbox [role="option"]').filter({ hasText: "Three" }).click();
  assert.equal(await page.inputValue("#opponent"), "three"); assert.equal(await page.evaluate(() => window.selectChanges), 2);
  await page.evaluate(() => { document.querySelector("#opponent").options[2].label = "Third"; });
  await button.click();
  assert.equal(await page.locator('.instrument-listbox:not([hidden]) [aria-selected="true"]').textContent(), "Third");
  await page.keyboard.press("Escape");
  await button.press("Enter"); await page.keyboard.press("Home"); await page.keyboard.press("Escape");
  assert.equal(await page.inputValue("#opponent"), "three");
  assert.equal(await button.evaluate(el => el === document.activeElement), true);
  await button.click(); await page.locator("#pointsBudget").click();
  assert.equal(await button.getAttribute("aria-expanded"), "false");
  const reason = "Unavailable: no editable ship. Unavailable: planning is sealed.";
  await page.evaluate(reason => {
    const select = document.querySelector("#opponent");
    select.setAttribute("aria-description", reason); select.disabled = true;
  }, reason);
  await page.waitForFunction(() => document.querySelector("#opponent-combobox").getAttribute("aria-disabled") === "true");
  await button.focus();
  assert.equal(await button.evaluate(el => el === document.activeElement), true, "unavailable controls remain keyboard-discoverable");
  assert.equal(await button.getAttribute("aria-description"), reason);
  const disabledBox = await button.boundingBox();
  await page.mouse.click(disabledBox.x + disabledBox.width / 2, disabledBox.y + disabledBox.height / 2);
  await button.press("Enter"); await button.press("ArrowDown"); await button.press("o");
  assert.equal(await button.getAttribute("aria-expanded"), "false"); assert.equal(await page.inputValue("#opponent"), "three");
  assert.equal(await page.evaluate(() => window.selectChanges), 2, "disabled pointer and keyboard interaction cannot commit");
  assert.equal(await page.locator("#instrument-tip").textContent(), reason);
  assert.equal(await page.locator("#instrument-tip").isVisible(), true);
  const descriptionBox = await page.locator("#instrument-tip").boundingBox();
  assert.ok(Math.abs(descriptionBox.x - disabledBox.x) < 2);
  assert.ok(descriptionBox.y >= disabledBox.y + disabledBox.height, "disabled reasons stay beside their modal control");
  await page.evaluate(() => {
    const select = document.querySelector("#opponent"); select.disabled = false; select.removeAttribute("aria-description");
  });
  await page.waitForFunction(() => document.querySelector("#opponent-combobox").getAttribute("aria-disabled") === "false");
  assert.equal(await page.locator("#instrument-tip").isVisible(), false, "recovery removes obsolete unavailable reasons");
  await button.press("Space"); assert.equal(await button.getAttribute("aria-expanded"), "true"); await button.press("Escape");
  await button.press("Escape");
  assert.equal(await page.locator("#scenarioDialog").isVisible(), false, "Escape from a closed combobox leaves the surrounding dialog");
  await page.goto(c.url + "/replays.html");
  await page.locator("#archiveDialog").waitFor({ state: "visible" }); await page.keyboard.press("Escape");
  assert.equal(await page.locator("select.instrument-native-select").count(), 4);
  await page.locator("#speed-combobox").click();
  const rows = await page.locator('.instrument-listbox:not([hidden]) [role="option"]').evaluateAll(es => es.map(e => e.getBoundingClientRect().height));
  assert.ok(rows.every(h => h >= 30));
  const popup = await page.locator(".instrument-listbox:not([hidden])").boundingBox();
  assert.ok(popup.x >= 0 && popup.y >= 0 && popup.x + popup.width <= 1920 && popup.y + popup.height <= 1080);
  await page.keyboard.press("Home"); await page.keyboard.press("Enter");
  assert.equal(await page.inputValue("#speed"), "1");
  await openMatch(c); await page.locator("#openQuickFind").click();
  await page.locator("#quickFind").fill("gateway");
  const gateways = await page.locator('#quickFindResults [role="option"]').evaluateAll(es =>
    es.map(e => ({ name: e.textContent, id: e.dataset.id })));
  assert.ok(gateways.length);
  assert.ok(gateways.every(({ name, id }) =>
    /^Gateway L1↔L2 · sector [1-8] · (inner|middle|outer)$/.test(name) && id.startsWith("gate-")));
  await page.keyboard.press("Escape");
  const { id } = gateways[0];
  await findMapObject(page, id);
  assert.equal(await page.evaluate(() => window.__systemUI.state.picked), id);
}));

test("assembly leaders disappear when their public map endpoint is off-canvas", { skip: !chromium }, async () => withPage("leaders", async (page, c) => {
  await openMatch(c);
  const leaders = () => page.evaluate(() => {
    const canvas = document.querySelector("#map"), ctx = canvas.getContext("2d"), map = canvas.getBoundingClientRect(),
      rail = document.querySelector("#fleetBuilder .assembly-field").getBoundingClientRect(),
      starts = [...document.querySelectorAll("#fleetBuilder [data-vessel]")].map(el => {
        const r = el.getBoundingClientRect(); return { x: Math.max(r.right, rail.right) - map.left + 3, y: r.top + r.height / 2 - map.top };
      }), original = { beginPath: ctx.beginPath, moveTo: ctx.moveTo, lineTo: ctx.lineTo, stroke: ctx.stroke };
    let path = [], count = 0;
    ctx.beginPath = function (...args) { path = []; return original.beginPath.apply(this, args); };
    ctx.moveTo = function (x, y) { path.push({ x, y, move: true }); return original.moveTo.call(this, x, y); };
    ctx.lineTo = function (x, y) { path.push({ x, y }); return original.lineTo.call(this, x, y); };
    ctx.stroke = function (...args) {
      if (path.length === 2 && path[0].move && starts.some(p => Math.hypot(p.x - path[0].x, p.y - path[0].y) < .01)) count++;
      return original.stroke.apply(this, args);
    };
    try { window.__systemUI.draw(); return count; } finally { Object.assign(ctx, original); }
  });
  const visible = await page.evaluate(() => {
    const field = document.querySelector("#fleetBuilder .assembly-field").getBoundingClientRect();
    return [...document.querySelectorAll("#fleetBuilder [data-vessel]")].filter(el => {
      const r = el.getBoundingClientRect(); return r.top >= field.top && r.bottom <= field.bottom;
    }).length;
  });
  assert.equal(visible, (await assembly(page)).ships.length, "the default fleet packs into rail columns without scrolling hulls away");
  const chosen = await page.evaluate(() => { const s = window.__systemUI.state; return new Set([s.fleetSelection, ...s.assemblySelection].filter(Boolean)).size; });
  assert.equal(await leaders(), chosen, "unselected roster ships draw no leader clutter");
  const other = page.locator("#fleetBuilder .ship-cluster:not(.chosen) [data-vessel]").nth(3);
  await other.hover();
  assert.equal(await leaders(), chosen + 1, "hovering a roster ship reveals its real entry leader");
  await page.mouse.move(1000, 60);
  assert.equal(await leaders(), chosen, "the hover leader disappears with the hover");
  await page.locator("#map").focus(); await page.keyboard.press("0"); await page.click("#fit");
  const body = await page.evaluate(() => window.__systemUI.state.view.bodies.find(b => b.name === "Ember"));
  const point = await c.mapPoint(body); await page.mouse.dblclick(point.x, point.y);
  assert.equal(await leaders(), 0, "zooming into a distant moon system never clamps leaders along the roster edge");
}));

test("double-click and H look through public gateways without selection or command changes", { skip: !chromium }, async () => withPage("gateway", async (page, c) => {
  await openMatch(c); await page.click("#fit");
  const before = await assembly(page);
  const gateway = await page.evaluate(() => {
    const s = window.__systemUI.state, r = document.querySelector("#map").getBoundingClientRect(),
      m = s.markers.find(m => m.kind === "gateway" && m.x > 400 && m.x < 1600 && m.y > 230 && m.y < 850);
    const g = s.view.gateways.find(g => g.id === m.id && g.layer === s.layer);
    return { id: g.id, x: r.left + m.x, y: r.top + m.y, from: s.layer, to: g.toLayer,
      ratio: s.view.rules.layerScales[g.toLayer] / s.view.rules.layerScales[s.layer], picked: s.picked, selection: [...s.selected] };
  });
  const mutations = []; page.on("request", r => { if (r.method() === "POST") mutations.push(r.url()); });
  await c.move(gateway); assert.match(await page.locator("#map").getAttribute("title"), /Double-click: view other side/);
  await page.mouse.dblclick(gateway.x, gateway.y); await page.waitForTimeout(330);
  const after = await page.evaluate(() => {
    const s = window.__systemUI.state; return { camera: s.camera, layer: s.layer, picked: s.picked, selection: [...s.selected] };
  });
  assert.equal(after.layer, gateway.to); assert.equal(after.picked, gateway.picked); assert.deepEqual(after.selection, gateway.selection);
  assert.equal(after.camera.radius, before.camera.radius * gateway.ratio);
  assert.deepEqual((await assembly(page)).ships, before.ships); assert.deepEqual(mutations, []);
  const otherSide = await page.evaluate(id => {
    const m = window.__systemUI.state.markers.find(m => m.kind === "gateway" && m.id === id),
      r = document.querySelector("#map").getBoundingClientRect();
    return { x: r.left + m.x, y: r.top + m.y };
  }, gateway.id);
  await c.move(otherSide); await page.locator("#map").focus(); await page.keyboard.press("h");
  assert.equal(await page.evaluate(() => window.__systemUI.state.layer), gateway.from);
  assert.equal((await assembly(page)).camera.radius, before.camera.radius);
  const bindings = await page.locator("#shortcutOptions [data-key]").evaluateAll(es => Object.fromEntries(es.map(e => [e.dataset.key, e.value.toLowerCase()])));
  assert.equal(new Set([...Object.values(bindings), "v"]).size, Object.keys(bindings).length + 1);
  assert.equal(bindings.viewGateway, "h"); assert.equal(bindings.regroup, "g");
  assert.equal(bindings.dock, "k"); assert.equal(bindings.laserPick, "d");
  await page.keyboard.press("Shift+V");
  assert.equal(await page.locator("#vectorDialog").isVisible(), true, "Shift+V opens vector precision even over a gateway");
  assert.equal(await page.evaluate(() => window.__systemUI.state.layer), gateway.from);
  await page.keyboard.press("Escape");
  await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="displayDialog"]');
  const binding = page.locator('[data-key="viewGateway"]');
  await binding.fill("v"); await binding.press("Tab");
  assert.match(await binding.evaluate(el => el.validationMessage), /V is reserved/);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-system-display") || "null")?.keys.viewGateway ?? "h"), "h");
  await page.keyboard.press("Escape");
  await page.evaluate(keys => localStorage.setItem("cbeams-system-display", JSON.stringify({
    overlays: { paths: true, orbits: true, evidence: false, allLayers: false },
    keys: { ...keys, fit: "h", viewGateway: "v", dock: undefined },
  })), bindings);
  await page.reload();
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
  const migrated = await page.locator("#shortcutOptions [data-key]").evaluateAll(es => Object.fromEntries(es.map(e => [e.dataset.key, e.value.toLowerCase()])));
  assert.equal(migrated.fit, "h", "adding gateway and docking shortcuts preserves existing customized keys");
  assert.notEqual(migrated.viewGateway, "v");
  assert.equal(migrated.laserPick, "d");
  assert.equal(migrated.threats, bindings.threats, "gateway migration preserves the threat shortcut");
  assert.equal(new Set([...Object.values(migrated), "v"]).size, Object.keys(migrated).length + 1);
  assert.equal(await page.locator('[data-overlay="evidence"]').isChecked(), false, "migration preserves explicit overlay choices");
  assert.deepEqual(mutations, []);
}));

test("all orbit arrows require a 120px radius, readable fixed size and at least 90px spacing", () => {
  assert.equal(UI.orbitArrowSize(60), 0); assert.equal(UI.orbitArrowCount(60), 0);
  assert.equal(UI.orbitArrowSize(119.9), 0); assert.equal(UI.orbitArrowCount(119.9), 0);
  for (const radius of [120, 200, 1000]) {
    const count = UI.orbitArrowCount(radius);
    assert.equal(UI.orbitArrowSize(radius), 4);
    assert.ok(count <= 8 && count > 0);
    assert.ok(2 * Math.PI * radius / count >= 90);
  }
});
