"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { createContext } = require("./ux/helpers.cjs"), { openMatch, assemblyGeometry } = require("./ux/scenarios/common.cjs");
const UI = require("../tactical-ui.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

test("arrival-group adapter retains independent full-arc vectors and blocks invalid entries", () => {
  const plan = { layer: 2, bearing: 3, heading: 0, speed: 240, ships: [{ id: "a-1", offset: -1, arrivalGroup: "G1" }, { id: "a-2", offset: 1, arrivalGroup: "G1" }] };
  const arrival = { bearing: 3, maxSpeed: 600 };
  const group = { id: "G1", entryBearing: 3.2, heading: .1, speed: 300 };
  const withGroups = groups => ({ ...plan, arrivalGroups: groups });
  const compatible = UI.deploymentPlan(withGroups([group]), arrival);
  assert.deepEqual(compatible.plan, { layer: 2, ships: plan.ships, arrivalGroups: [group] });
  assert.equal(compatible.prototype, false);
  assert.equal(plan.speed, 240);
  const split = [{ ...group }, { ...group, id: "G2" }], splitPlan = { ...plan, ships: plan.ships.map((s, i) => ({ ...s, arrivalGroup: `G${i + 1}` })), arrivalGroups: split };
  assert.deepEqual(UI.deploymentPlan(splitPlan, arrival).plan.arrivalGroups, split, "detached groups are retained");
  const independent = { ...splitPlan, arrivalGroups: [split[0], { ...split[1], entryBearing: 3.7, heading: 1, speed: 600 }] };
  assert.deepEqual(UI.deploymentPlan(independent, arrival).plan.arrivalGroups, independent.arrivalGroups);
  for (const groups of [
    [{ ...group, entryBearing: 3.9 }],
    [split[0], { ...split[1], speed: 601 }],
    [split[0], { ...split[1], speed: -1 }],
    [{ ...group, id: "unknown" }],
    [{ ...group, heading: group.entryBearing }],
  ]) {
    const result = UI.deploymentPlan({ ...(groups.length === 2 ? splitPlan : plan), arrivalGroups: groups }, arrival);
    assert.equal(result.plan, null); assert.equal(result.invalid, true);
    assert.match(result.message, /Cannot deploy/); assert.doesNotMatch(result.message, /PROTOTYPE/);
  }
  assert.equal(UI.deploymentPlan(withGroups([{ ...group, heading: group.entryBearing, speed: 0 }]), arrival).prototype, false, "zero speed is not outbound");
  assert.equal(UI.deploymentPlan(withGroups([{ ...group, heading: group.entryBearing + Math.PI / 2 }]), arrival).prototype, false, "tangential entry is valid");
  const bearing = 3 + Math.PI / 4, edge = UI.deploymentPlan(withGroups([{ ...group, entryBearing: bearing, heading: bearing + Math.PI }]), arrival);
  assert.equal(edge.invalid, false); assert.equal(edge.plan.arrivalGroups[0].entryBearing, bearing, "edge entry is not rounded");
});

test(`spatial deployment desktop: buy, split, transfer, refund, keyboard and exact deployment`, { skip: !chromium }, async () => {
  const dir = path.resolve("ux-runs", `deployment-tests-${process.pid}-desktop`);
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir }); let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const c = createContext(page, `http://127.0.0.1:${server.address().port}`, dir, "deployment", { slow: 0 });
    c.url = `http://127.0.0.1:${server.address().port}`;
    await page.route("**/api/system/matches", route => route.continue({
      postData: JSON.stringify({ ...route.request().postDataJSON(), budget: 75 }),
    }));
    await openMatch(c);
    // Keep a deliberate four-to-thirteen-module glyph fixture, independent of catalogue defaults.
    const vector = await page.evaluate(() => {
      const { bearing, layer, speed } = window.__systemUI.state.plan;
      return { bearing, layer, speed };
    });
    const fixture = require("../system-model.js").initialPlan("a", vector.bearing, vector, 75);
    fixture.ships[1].modules = { drive: 2, sensor: 1, laser: 1 }; fixture.ships[5].modules.drive++;
    await page.evaluate(ships => {
      const ui = window.__systemUI;
      ui.state.plan.ships = ships.map(ship => ({ ...ship, arrivalGroup: ui.state.arrivalGroups[0].id }));
      ui.render();
    }, fixture.ships);
    const boxes = () => page.locator("[data-vessel]").evaluateAll(es => es.map(el => {
      const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height };
    }));
    const stable = await boxes();
    await page.locator('[data-vessel="a-1"]').hover(); await page.waitForTimeout(180);
    assert.deepEqual(await boxes(), stable, "hover expansion never reflows rail tokens");
    assert.equal(await page.locator('[data-vessel="a-1"]').getAttribute("data-tip"), fixture.ships[0].name, "hover names the hull without duplicating its kit");
    assert.equal(await page.locator('[data-vessel="a-1"] [data-composition-module]').count(), 8);
    assert.equal(await page.locator('[data-vessel="a-1"] [data-composition-module="drive"]').count(), 5);
    const light = await page.locator('[data-vessel="a-2"] > .glyph').boundingBox(), heavy = await page.locator('[data-vessel="a-6"] > .glyph').boundingBox();
    assert.ok(heavy.width / light.width >= 1.3 && light.width >= 23.5 && heavy.width <= 32.5, "four and thirteen modules have visibly different weights within the fixed 32 px token slot");
    assert.deepEqual([await page.locator('[data-vessel="a-2"] .ship-module-count').textContent(), await page.locator('[data-vessel="a-6"] .ship-module-count').textContent()], ["4", "13"]);
    await page.locator('[data-vessel="a-2"]').focus(); await page.waitForTimeout(180);
    assert.deepEqual(await boxes(), stable, "keyboard expansion never reflows rail tokens");
    await page.locator("#map").focus(); await page.mouse.move(600, 600); await page.waitForTimeout(430);
    assert.deepEqual(await boxes(), stable, "close intent leaves rail geometry unchanged");
    await c.move('[data-palette="sensor"]'); await page.mouse.down();
    await c.move('[data-vessel="a-2"]');
    assert.equal(await page.locator('[data-cluster="a-2"]').evaluate(el => el.classList.contains("expanded")), false, "dragging past a hull does not open its kit");
    assert.deepEqual(await boxes(), stable, "drag-enter expansion never moves tokens");
    await page.mouse.move(600, 600); await page.keyboard.press("Escape"); await page.mouse.up();
    assert.deepEqual(await boxes(), stable, "drag-leave and cancellation never move tokens");
    const measurements = [await assemblyGeometry(c)];
    await page.screenshot({ path: path.join(dir, `assembly-desktop.png`) });
    await page.click("#fit");
    measurements.push(await assemblyGeometry(c));
    await fs.writeFile(path.join(dir, "assembly-measurements.json"), JSON.stringify(measurements, null, 2));
    await page.click("#fitSelection");
    const plan = () => page.evaluate(() => structuredClone(window.__systemUI.state.plan));
    const before = await plan();
    const drag = async (source, target) => {
      const loc = typeof source === "string" ? page.locator(source).first() : source?.getAttribute ? source : null;
      const ship = loc && await loc.getAttribute("data-source");
      if (ship) await c.click(`[data-vessel="${ship}"]`);
      return c.drag(source, target);
    };
    await drag(page.locator('[data-source="a-1"][data-module="sensor"]').first(), "[data-refund]");
    const refunded = UI.fleetEdit(before.ships, { kind: "refund", source: "a-1", type: "sensor", index: 1 }, () => {}).ships;
    assert.deepEqual((await plan()).ships, refunded);
    await drag('[data-palette="sensor"]', '[data-cluster="a-2"]');
    const purchased = UI.fleetEdit(refunded, { kind: "add", target: "a-2", type: "sensor", index: 1 }, () => {}).ships;
    assert.deepEqual((await plan()).ships, purchased, "map purchase uses exactly the old list editor mutation");
    await drag(page.locator('[data-source="a-2"][data-module="sensor"]').last(), '[data-cluster="a-1"]');
    assert.deepEqual((await plan()).ships, before.ships);
    await c.move('[data-palette="sensor"]'); await page.mouse.down();
    await c.move('[data-cluster="a-1"]');
    assert.match(await page.textContent("[data-drop-preview]"), /\+.*OVER/);
    await page.mouse.up();
    assert.equal(await page.locator("#deploy").isDisabled(), true);
    assert.match(await page.locator("#deploy").getAttribute("data-tip"), /Refund 2 excess points/);
    assert.match(await page.locator("#budgetBalance").innerText(), /2 over/);
    if (process.env.PATTERN_WORKSHOP_SCREENS) {
      await page.locator("#deploy").hover();
      await page.locator("#instrument-tip").filter({ hasText: /Refund 2 excess points/ }).waitFor();
      await page.screenshot({ path: ".test-work/patterns/screens/relic-deploy-blocked.png", animations: "disabled" });
    }
    await page.getByRole("button", { name: "Choose modules to refund…" }).click();
    assert.equal(await page.locator(".expanded .module-bubble:focus").count(), 1, "refund action takes focus to the selected kit");
    await page.click("#undoFleet");
    const field = await page.locator(".assembly-field").boundingBox();
    await drag('[data-palette="sensor"]', { x: field.x + 8, y: field.y + field.height - 8 });
    assert.equal((await plan()).ships.length, before.ships.length + 1);
    await page.click("#undoFleet");

    const bubble = page.locator('[data-source="a-1"][data-module="drive"]').first();
    await page.locator('[data-vessel="a-1"]').focus();
    await bubble.waitFor({ state: "visible" });
    await bubble.focus(); await page.keyboard.press("Space"); await page.keyboard.press("Escape");
    assert.deepEqual((await plan()).ships, before.ships, "cancel is mutation-free");
    await bubble.focus(); await page.keyboard.press("Space");
    await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight"); await page.keyboard.press("Enter");
    assert.equal((await plan()).ships.find(s => s.id === "a-2").modules.drive, before.ships[1].modules.drive + 1);
    await page.click("#undoFleet");
    await page.locator('[data-palette="sensor"]').focus(); await page.keyboard.press("Space");
    await page.locator('[data-vessel="a-2"]').focus(); await page.keyboard.press("Enter");
    assert.equal((await plan()).ships[1].modules.sensor, before.ships[1].modules.sensor + 1);
    await page.click("#undoFleet");
    const heading = page.locator('[data-vessel="a-1"]'), a = await c.point(heading);
    await drag(heading, { x: a.x + 8, y: a.y + 8 });
    assert.deepEqual(await plan(), before, "schematic arrangement never changes physical arrival JSON");
    await heading.click({ button: "right" });
    assert.equal(await page.locator('[data-context-action="rename"]').isVisible(), true);
    await page.click('[data-context-action="rename"]');
    await page.fill(".cluster-rename", "Courier alpha"); await page.locator(".cluster-rename").press("Enter");
    assert.equal((await plan()).ships[0].name, "Courier alpha");
    await page.click("#undoFleet");
    const first = await page.locator('[data-cluster="a-1"]').boundingBox(), second = await page.locator('[data-cluster="a-2"]').boundingBox();
    const zone = await page.locator(".assembly-field").boundingBox();
    await drag({ x: zone.x + 3, y: Math.min(first.y, second.y) - 6 },
      { x: second.x + second.width + 3, y: Math.max(first.y + first.height, second.y + second.height) + 3 });
    assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.assemblySelection].sort()), ["a-1", "a-2"], "band-box selects spatial clusters without issuing orders");
    await page.click("[data-group-arrivals]");
    assert.equal(await page.evaluate(() => window.__systemUI.state.arrivalGroups.length), 2);
    await page.locator('[data-vessel="a-1"]').click();
    const detach = page.locator("[data-detach-arrival]");
    assert.equal(await detach.isEnabled(), true);
    await detach.focus(); await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => window.__systemUI.state.arrivalGroups.length), 3);
    await page.click("[data-reset-arrivals]");
    assert.equal(await page.evaluate(() => window.__systemUI.state.arrivalGroups.length), 1);
    await page.click("#vectorReadout"); await page.fill("#speed", "300");
    await page.locator('#deploy[aria-disabled="false"]').waitFor();
    assert.equal(await page.locator("#deploymentPrototype").isVisible(), false, "valid independent vectors need no warning");
    await page.fill("#arrival", String((before.bearing + .5) * 180 / Math.PI));
    await page.locator('#deploy[aria-disabled="false"]').waitFor();
    await page.locator('[aria-label="Close vector editor"]').click();
    await page.click("[data-reset-arrivals]");
    await page.locator('#deploy[aria-disabled="false"]').waitFor();
    assert.equal(await page.evaluate(() => window.__systemUI.state.arrivalGroups.length), 1);
    await page.click("#undoFleet"); await page.click("#vectorReadout");
    const accepted = await plan();
    await page.fill("#speed", "900");
    assert.match(await page.textContent("#speedError"), /0–600 km\/s/);
    assert.equal(await page.locator("#deploy").isDisabled(), true);
    assert.deepEqual(await plan(), accepted, "a rejected maximum-speed edit cannot mutate deployment geometry");
    await page.fill("#speed", "240");
    await page.fill("#course", String(before.bearing * 180 / Math.PI));
    assert.match(await page.textContent("#courseError"), /Turn inward or tangential/);
    await page.locator("#course").press("Tab");
    assert.match(await page.inputValue("#course"), /^-?\d+(?:\.\d{1,2})?$/);
    assert.match(await page.textContent("#offsetReadout"), /,/);
    assert.match(await page.textContent("#vectorReadout"), /Fix vector/);
    if (process.env.PATTERN_WORKSHOP_SCREENS) await page.screenshot({ path: ".test-work/patterns/screens/fleet-builder-vector-invalid.png" });
    await page.fill("#speed", "0");
    assert.equal(await page.textContent("#courseError"), "");
    await page.fill("#arrival", String(before.bearing * 180 / Math.PI));
    await page.fill("#course", String(before.heading * 180 / Math.PI)); await page.fill("#speed", "240");
    await page.locator('[aria-label="Close vector editor"]').click();
    for (let i = 1; i <= 6; i++) await page.locator(`[data-vessel="a-${i}"]`).click({ modifiers: i === 1 ? [] : ["Shift"] });
    await page.click("[data-group-arrivals]");
    assert.equal(await page.evaluate(() => window.__systemUI.state.arrivalGroups.length), 1);
    await page.locator('#deploy[aria-disabled="false"]').waitFor();
    const request = page.waitForRequest(r => r.url().endsWith("/deploy") && r.method() === "POST");
    const expected = await plan();
    delete expected.bearing; delete expected.heading; delete expected.speed;
    await page.click("#deploy");
    assert.deepEqual((await request).postDataJSON().plan, expected, "deployment sends exact group vectors and memberships, no schematic coordinates");
    assert.deepEqual(errors, []);
    await page.screenshot({ path: path.join(dir, "verified.png") });
  } finally {
    await browser?.close(); await new Promise(resolve => server.close(resolve));
  }
});

for (const side of ["a", "b"]) test(`rotated ${side.toUpperCase()} view drags serialize world-space arrival bearing`, { skip: !chromium }, async () => {
  const dir = path.resolve("ux-runs", `rotation-${process.pid}-${side}`), server = createGameServer({ logDir: dir });
  let browser;
  try {
    await fs.mkdir(dir, { recursive: true }); await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const url = `http://127.0.0.1:${server.address().port}`, c = createContext(page, url, dir, "rotation", { slow: 0 });
    c.url = url; await openMatch(c);
    if (side === "b") {
      await page.evaluate(() => localStorage.setItem("cbeams-system-player", JSON.stringify(window.__systemUI.state.opponent)));
      await page.reload(); await c.waitPhase("deployment");
    }
    const start = await c.marker("arrival-entry"), data = await page.evaluate(() => {
      const s = window.__systemUI.state, m = document.querySelector("#map").getBoundingClientRect();
      return { bearing: s.view.arrival.bearing, radius: s.view.arrival.radius * Math.min(m.width, m.height) / (2 * s.camera.radius), rotation: s.viewRotation };
    });
    assert.ok(Math.abs(Math.cos(data.bearing + data.rotation) + 1) < 1e-9, "own arc is displayed on the left for both sides");
    await c.drag(start, { x: start.x + data.radius * (1 - Math.cos(.12)), y: start.y + data.radius * Math.sin(.12) });
    const outgoing = page.waitForRequest(r => r.url().endsWith("/deploy") && r.method() === "POST");
    await page.click("#deploy");
    const payload = (await outgoing).postDataJSON().plan;
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    assert.ok(Math.abs(wrap(payload.arrivalGroups[0].entryBearing - data.bearing) - .12) < 2 / data.radius + .0001, "identical displayed drag preserves each side's true world bearing within pointer-pixel precision");
    assert.equal(payload.ships.every(s => !("x" in s) && !("y" in s)), true);
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});
