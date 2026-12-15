"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { once } = require("node:events"), { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises"), path = require("node:path");
const { launch } = require("./helpers/browser.cjs"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
const shots = path.resolve(".test-work/ux-phase2");
const pass5Shots = path.resolve(".test-work/eliminate-grouping");

async function openDrill(t, preset, shipName) {
  const logDir = path.join(shots, `match-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: true });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("cbeams-system-display", JSON.stringify({ autoPlayTurns: false })));
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(`http://127.0.0.1:${server.address().port}/system.html?preset=${preset}`);
  await page.waitForFunction(preset => window.__systemUI?.state.view?.preset === preset, preset);
  const id = await page.evaluate(shipName => window.__systemUI.state.view.own.find(s => s.name === shipName).id, shipName);
  const find = (kind, id) => page.evaluate(({ kind, id }) => {
    const r = document.getElementById("map").getBoundingClientRect();
    const m = window.__systemUI.state.markers.find(m => m.kind === kind && (id == null || m.id === id));
    return m && { id: m.id, x: r.left + m.x, y: r.top + m.y };
  }, { kind, id });
  const ship = await find("ship", id);
  await page.mouse.click(ship.x, ship.y);
  await page.locator("#shipCommandStrip").waitFor();
  const draft = () => page.evaluate(id => window.__systemUI.state.groups.find(g => g.shipIds.includes(id)), id);
  const ready = () => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.standingPreviewing);
  const drag = async (control, p, modifier, during) => {
    const box = await control.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    if (modifier) await page.keyboard.down(modifier);
    await page.mouse.down();
    await page.mouse.move(p.x, p.y, { steps: 10 });
    await during?.();
    await page.mouse.up();
    if (modifier) await page.keyboard.up(modifier);
  };
  const shot = async (name, directory = shots) => {
    await ready();
    await page.locator("#orderConfirmPill").waitFor({ state: "hidden" });
    await page.mouse.move(930, 110);
    await page.screenshot({ path: path.join(directory, name), animations: "disabled" });
  };
  return { page, id, ship, find, draft, ready, drag, shot };
}

test("Aegis hardware and facings stay inspectable after victory and in recorded playback", { skip: !chromium }, async t => {
  const { page, id, find, drag, shot } = await openDrill(t, "drill-shields-weapons-v1", "Aegis");
  const corsair = await page.evaluate(() => {
    const { state, transform } = window.__systemUI;
    return transform().point(state.view.contacts.find(c => c.kind === "track" && c.channel === "targeter"));
  });
  await drag(page.locator('#moduleArcHandles [data-system="shield"][data-arc-control="heading"]').first(), corsair);
  await page.locator("#continueRemaining").click();
  await page.locator('#roll:not([aria-disabled="true"])').click();
  await page.getByRole("button", { name: "Review plot" }).click({ timeout: 20000 });
  assert.equal(await page.evaluate(() => window.__systemUI.state.view.phase), "complete");
  const inspection = page.locator("#shipInspectionStrip");
  const assertInspection = async () => {
    await inspection.waitFor();
    assert.match(await inspection.innerText(), /Aegis\s+Read-only/);
    assert.ok(await inspection.locator('.hw-pill[data-tip*="HP"]').count() >= 4);
    assert.equal(await inspection.getByRole("button").count(), 0);
    assert.equal(await page.locator("#shipCommandStrip").isVisible(), false);
    assert.equal(await page.locator("#moduleArcHandles button").count(), 0);
    assert.ok(await page.evaluate(() => window.__systemUI.state.labelBounds.some(row => row.text.startsWith("Shield"))));
  };
  const complete = await find("ship", id);
  await page.mouse.click(complete.x, complete.y);
  await assertInspection();

  await page.locator("#mapTime").evaluate(rail => {
    rail.value = "20";
    rail.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForFunction(() => window.__systemUI.state.timeView?.fromReplay);
  const past = await find("ship", id);
  await page.mouse.click(past.x, past.y);
  await assertInspection();
  assert.ok(await page.evaluate(id => window.__systemUI.state.timeView.own.find(s => s.id === id).facings.length, id));
  await shot("replay-ship-modules.png", ".test-work/inspect-shields");
});

test("Aegis exposes direct weapons, local shield recovery, and one optional specialist socket", { skip: !chromium }, async t => {
  const { page, id, ship, find, draft, drag, shot } = await openDrill(t, "drill-shields-weapons-v1", "Aegis");
  const strip = page.locator("#shipCommandStrip"), planner = page.locator("#planning");
  const weapons = page.locator("#shipWeapons"), grip = page.locator("#shipLaserTarget"), sync = page.locator("#shipShieldSync");
  const arc = page.locator("#moduleArcHandles"), pill = arc.locator('[data-arc-control="sync"]').first();
  const corsairId = await page.evaluate(() => window.__systemUI.state.view.contacts.find(c => c.kind === "track" && c.channel !== "passive-cross-fix").id);
  const corsair = await find("contact", corsairId);
  const box = await strip.boundingBox();
  assert.ok(box.height <= 72 && box.width * box.height < 40_000);
  assert.equal(await planner.isVisible(), false);
  assert.equal(await page.evaluate(({ ship, corsair, box }) => TacticalUI.segmentIntersectsRect(ship, corsair, {
    left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height,
  }), { ship, corsair, box }), false);
  assert.equal(await weapons.getAttribute("aria-pressed"), "true");
  const pick = page.locator("#laserPickStatus"), auto = page.locator("#laserPickAuto");
  await grip.click();
  await pick.waitFor();
  assert.match(await pick.innerText(), /Click a contact to target · Esc cancel/);
  await shot("click-target-pick.png", ".test-work/inspect-shields");
  await grip.click();
  assert.equal(await pick.isVisible(), false);
  await grip.click();
  await page.keyboard.press("Escape");
  assert.equal(await pick.isVisible(), false);
  await grip.click();
  await page.mouse.click(corsair.x, corsair.y);
  assert.ok((await draft()).systems.laser.targetId.includes(corsairId));
  assert.equal(await pick.isVisible(), false);
  await grip.click();
  await auto.click();
  assert.equal((await draft()).systems.laser.targetId, null);
  await drag(grip, corsair, null, async () => assert.match(await page.locator("#laserTetherReadout").textContent(), /Active fix.*±.*km.*hit/i));
  const designated = await draft();
  assert.equal(designated.systems.laser.enabled, undefined, "designation never edits weapons posture");
  assert.ok(designated.systems.laser.targetId.includes(corsairId));
  assert.equal(await weapons.getAttribute("aria-pressed"), "true");
  assert.match(await grip.getAttribute("aria-label"), /\d+%/);
  const secondaryId = await page.evaluate(id => window.__systemUI.state.view.contacts.find(c => c.kind === "track" && c.id !== id).id, corsairId);
  await drag(grip, await find("contact", secondaryId), "Shift");
  const prioritized = (await draft()).systems.laser;
  assert.ok(prioritized.targetIds[0].includes(corsairId));
  assert.ok(prioritized.targetIds[1].includes(secondaryId));
  assert.equal(await weapons.getAttribute("aria-pressed"), "true");

  await drag(arc.locator('[data-system="shield"][data-arc-control="heading"]').first(), corsair);
  assert.equal(await sync.getAttribute("aria-pressed"), "true");
  assert.equal(await pill.innerText(), "Steady");
  assert.equal(await find("shield-conflict", id), undefined);
  await shot("shields-default-sync.png", ".test-work/inspect-shields");
  await sync.click();
  assert.equal(await weapons.getAttribute("aria-pressed"), "true");
  await pill.waitFor();
  assert.ok(await find("shield-conflict", id));
  assert.equal(await page.locator("#shipBlockerText").textContent(), "Own shield blocks laser");
  await shot("p2-shields-strip-and-notch.png");
  await pill.click();
  assert.equal((await draft()).systems.shield.strategy, "sync-open");
  assert.equal(await find("shield-conflict", id), undefined);
  assert.equal(await page.locator("#shipCommandBlocker").isVisible(), false);
  await sync.click();
  assert.equal((await draft()).systems.shield.strategy, "steady");
  assert.ok(await find("shield-conflict", id));
  await sync.click();
  await pill.click();
  assert.equal((await draft()).systems.shield.strategy, "steady");
  assert.equal(await planner.isVisible(), false);

  await page.locator("#shipLaserPolicy").press("Shift+F10");
  await planner.waitFor();
  assert.match(await page.locator("#socketTitle").textContent(), /Weapons.*Aegis/);
  await page.locator("#closeSocket").click();
  await planner.waitFor({ state: "hidden" });
  await page.locator("#shipCaptain").click();
  await page.locator("#captainDirective").waitFor();
  await page.keyboard.press("Escape");
  await planner.waitFor({ state: "hidden" });
});

test("Target disables without delivered contacts but can reset an unavailable standing target", { skip: !chromium }, async t => {
  const { page, id, draft, drag } = await openDrill(t, "drill-shields-weapons-v1", "Aegis");
  const grip = page.locator("#shipLaserTarget"), pick = page.locator("#laserPickStatus");
  const removeContacts = targetId => page.evaluate(({ id, targetId }) => {
    const { state, render } = window.__systemUI;
    const target = { mode: "track", targetId };
    state.view = { ...state.view, contacts: [], own: state.view.own.map(s => s.id !== id || !targetId ? s : {
      ...s, systems: { ...s.systems, laser: { ...s.systems.laser, ...target } },
      inventory: s.inventory.map(m => m.type === "laser" ? { ...m, mission: { ...m.mission, ...target } } : m),
    }) };
    render();
  }, { id, targetId });
  const oldTarget = await page.evaluate(() => window.__systemUI.state.view.contacts.find(c => c.kind === "track").id);
  const noDrag = () => drag(grip, { x: 900, y: 460 }, null, async () => {
    assert.equal(await grip.getAttribute("data-dragging"), null);
    assert.equal(await page.locator("#laserTetherReadout").isVisible(), false);
  });
  await removeContacts();
  assert.equal(await grip.getAttribute("aria-disabled"), "true");
  assert.match(await grip.getAttribute("aria-description"), /No delivered enemy contacts in this layer/);
  const policy = page.locator("#shipLaserPolicy");
  assert.equal(await policy.getAttribute("aria-disabled"), "true");
  assert.match(await policy.getAttribute("data-tip"), /Eliminate mode requires a designated enemy target — no delivered enemy contacts in this layer/);
  await policy.press("Enter");
  assert.equal(await pick.isVisible(), false);
  await policy.press("Shift+F10");
  await page.locator("#laserFirePolicy-combobox").waitFor();
  await page.locator("#closeSocket").click();
  await noDrag();
  await grip.press("Shift+F10");
  assert.equal(await page.getByRole("menuitem", { name: "Auto", exact: true }).isVisible(), false);
  assert.equal(await pick.isVisible(), false);

  await removeContacts(oldTarget);
  assert.match(await grip.getAttribute("aria-label"), /Target unavailable/);
  assert.equal(await grip.getAttribute("aria-disabled"), "false");
  await noDrag();
  await grip.click();
  await page.getByRole("menuitem", { name: "Auto", exact: true }).click();
  assert.equal((await draft()).systems.laser.targetId, null);
  assert.equal(await pick.isVisible(), false);
  assert.equal(await grip.getAttribute("aria-disabled"), "true");
});

test("Eliminate with Auto prompts for a contact and each route back to Auto restores Standard", { skip: !chromium }, async t => {
  const { page, find, draft, ready, shot } = await openDrill(t, "drill-shields-weapons-v1", "Aegis");
  const policy = page.locator("#shipLaserPolicy"), pick = page.locator("#laserPickStatus");
  const precision = page.locator("#laserFirePolicy"), eliminate = precision.locator('option[value="eliminate"]');
  const target = page.locator("#laserTarget"), grip = page.locator("#shipLaserTarget");
  const contact = await find("contact");
  assert.equal(await policy.getAttribute("aria-disabled"), "false");
  assert.match(await policy.getAttribute("data-tip"), /Click to pick an enemy contact on the map/);
  await policy.click();
  assert.equal(await policy.getAttribute("aria-pressed"), "true");
  assert.equal(await pick.locator('[role="status"]').textContent(), "Click an enemy contact to designate & use Eliminate · Esc cancels");
  await shot("eliminate-pick-mode.png", pass5Shots);
  await page.keyboard.press("Escape");
  assert.equal(await pick.isVisible(), false);
  assert.equal(await policy.getAttribute("aria-pressed"), "false");
  await policy.click();
  await policy.click();
  assert.equal(await pick.isVisible(), false);
  assert.equal((await draft())?.systems?.laser, undefined);
  await policy.click();
  await page.mouse.click(contact.x, contact.y);
  assert.equal(await pick.isVisible(), false);
  const order = async () => (await draft()).systems.laser;
  assert.equal((await order()).firePolicy, "eliminate");
  assert.equal((await order()).mode, "track");
  assert.ok((await order()).targetId.includes(contact.id));
  await ready();
  assert.equal(await page.locator("#error").isVisible(), false);
  await policy.click();
  assert.equal((await order()).firePolicy, "standard");
  await policy.click();
  assert.equal(await pick.isVisible(), false, "an existing designation toggles policy directly");
  assert.equal((await order()).firePolicy, "eliminate");

  const assertAuto = async () => {
    const laser = await order();
    assert.equal(laser.mode, "auto");
    assert.equal(laser.targetId, null);
    assert.equal(laser.firePolicy, "standard");
  };
  await policy.click({ button: "right" });
  await page.locator("#laserFirePolicy-combobox").waitFor();
  assert.equal(await eliminate.evaluate(option => option.disabled), false);
  await target.selectOption("");
  await assertAuto();
  assert.equal(await eliminate.evaluate(option => option.disabled), true);
  assert.equal(await eliminate.textContent(), "Eliminate · pick a target first");
  assert.match(await precision.getAttribute("data-tip"), /Designate a delivered enemy contact/);
  const designation = target.locator('option:not([value=""])').first();
  await target.selectOption(await designation.getAttribute("value"));
  assert.equal(await eliminate.evaluate(option => option.disabled), false);
  assert.equal(await eliminate.textContent(), "Eliminate · speculative region");
  await precision.selectOption("eliminate");
  await page.locator("#closeSocket").click();

  await grip.click();
  await page.locator("#laserPickAuto").click();
  await assertAuto();
  await policy.click();
  await page.mouse.click(contact.x, contact.y);
  await grip.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Auto", exact: true }).click();
  await assertAuto();
  await ready();
  assert.equal(await page.locator("#error").isVisible(), false);
  await policy.press("Shift+F10");
  const hardware = page.locator("#laserHardware"), ids = await hardware.locator('option:not([value=""])')
    .evaluateAll(rows => rows.map(o => o.value));
  assert.equal(ids.length, 2);
  for (const id of ids) {
    await hardware.selectOption(id);
    await target.selectOption(await designation.getAttribute("value"));
  }
  await page.locator("#closeSocket").click();
  await policy.click();
  assert.equal(await pick.isVisible(), false);
  await assertAuto();
  for (const id of ids) assert.equal((await draft()).moduleMissions[id].firePolicy, "eliminate");
  await ready();
  assert.equal(await page.locator("#error").isVisible(), false);
});

test("Clicking Target after a tether drag preserves the laser fire policy", { skip: !chromium }, async t => {
  const { page, find, draft, drag, ready } = await openDrill(t, "drill-shields-weapons-v1", "Aegis");
  const target = page.locator("#shipLaserTarget"), pick = page.locator("#laserPickStatus");
  const contact = await find("contact");
  await drag(target, contact);
  const laser = (await draft()).systems.laser;
  assert.equal(laser.mode, "track");
  await ready();
  await target.click();
  await pick.waitFor();
  await page.mouse.click(contact.x, contact.y);
  await pick.waitFor({ state: "hidden" });
  assert.equal((await draft()).systems.laser.firePolicy, laser.firePolicy);
  await ready();
  assert.equal(await page.locator("#error").isVisible(), false);
});

test("Shield arcs retain grouping during drag and resize, and regroup after a sealed split", { skip: !chromium }, async t => {
  const { page, id, ship, find, draft, ready, drag, shot } = await openDrill(t, "drill-shields-weapons-v1", "Aegis");
  const heading = page.locator('#moduleArcHandles [data-system="shield"][data-arc-control="heading"]');
  const width = page.locator('#moduleArcHandles [data-system="shield"][data-arc-control="width"]');
  const split = page.locator('#moduleArcHandles [data-system="shield"][data-arc-control="split"]');
  const group = page.locator('#moduleArcHandles [data-system="shield"][data-arc-control="group"]');
  const shield = async () => (await draft()).systems.shield;
  const point = (angle, distance = 135) => ({ x: ship.x + Math.cos(angle) * distance, y: ship.y + Math.sin(angle) * distance });
  const assertGrouped = async () => {
    assert.equal(await heading.count(), 1);
    assert.equal(await split.innerText(), "×3");
  };
  await assertGrouped();
  await drag(heading, point(-1.3));
  await assertGrouped();
  const priorWidth = (await shield()).width ?? await page.evaluate(id =>
    window.__systemUI.state.view.own.find(s => s.id === id).systems.shield.width, id);
  await drag(width, point(-2));
  assert.notEqual((await shield()).width, priorWidth);
  assert.equal((await draft()).moduleMissions, undefined);
  await assertGrouped();
  await shot("shields-grouped-drag.png", pass5Shots);

  await split.press("Enter");
  assert.equal(await heading.count(), 2);
  assert.equal(await split.innerText(), "×2");
  await group.first().press("Space");
  await assertGrouped();
  await heading.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ungroup all 3 shields" }).click();
  assert.equal(await heading.count(), 3);
  assert.equal(await split.count(), 0);
  const first = await heading.first().getAttribute("data-module-id");
  await drag(heading.first(), point(-.55));
  const missions = (await draft()).moduleMissions;
  assert.notEqual(missions[first].heading, Object.entries(missions).find(([module]) => module !== first)[1].heading);
  await shot("shields-ungrouped-relink.png", pass5Shots);
  await page.locator("#shipWeapons").click();

  const standing = () => page.evaluate(id => window.__systemUI.state.view.own.find(s => s.id === id), id);
  const seal = async () => {
    const turn = await page.evaluate(() => window.__systemUI.state.view.turn);
    await ready();
    assert.equal(await page.locator("#error").isVisible(), false, await page.locator("#error").textContent());
    await page.locator("#continueRemaining").click();
    await page.locator('#roll:not([aria-disabled="true"])').click();
    await page.waitForFunction(turn => window.__systemUI.state.view.turn > turn && !window.__systemUI.state.view.resolving, turn);
    const now = page.locator("#playbackReturnNow");
    if (await now.isVisible()) await now.click();
    const selected = await page.evaluate(id => window.__systemUI.state.selected.has(id), id);
    if (!selected) {
      const position = await find("ship", id);
      await page.mouse.click(position.x, position.y);
    }
  };
  await seal();
  const individual = (await standing()).inventory.find(m => m.id === first);
  assert.equal(individual.mission.heading, missions[first].heading);
  assert.equal(await heading.count(), 3);
  await heading.and(page.locator(`[data-module-id="${first}"]`)).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Heading / width…" }).click();
  const drawer = page.locator("#shieldGroup");
  await drawer.waitFor();
  assert.equal(await drawer.innerText(), "Group all (3)");
  assert.equal(await page.locator("#shieldHardware").inputValue(), first);
  await page.locator("#shieldHeading").fill("38");
  const desiredHeading = (await draft()).moduleMissions[first].heading;
  assert.notEqual(desiredHeading, missions[first].heading);
  await drawer.click();
  assert.equal(await drawer.innerText(), "Ungroup (3)");
  assert.deepEqual((await draft()).moduleMissions, Object.fromEntries(Object.keys(missions).map(id => [id, null])));
  assert.equal((await shield()).heading, desiredHeading);
  await page.locator("#closeSocket").click();
  await assertGrouped();
  await seal();
  const saved = await standing();
  assert.equal(saved.systems.shield.heading, desiredHeading);
  for (const m of saved.inventory.filter(m => m.type === "shield" && m.hp > 0)) {
    assert.equal(m.mission?.heading ?? saved.systems.shield.heading, saved.systems.shield.heading);
    assert.equal(m.missionOwners?.heading, undefined);
  }
  await assertGrouped();
});

test("Starting a different map gesture clears laser picking and prevents a tether", { skip: !chromium }, async t => {
  const { page, draft, find, drag } = await openDrill(t, "drill-shields-weapons-v1", "Aegis");
  const grip = page.locator("#shipLaserTarget"), pick = page.locator("#laserPickStatus");
  const contact = await find("contact");
  const startLaserPick = async () => { await grip.click(); await pick.waitFor(); };
  const assertBlocked = async () => {
    assert.equal(await pick.isVisible(), false);
    assert.equal(await grip.getAttribute("aria-disabled"), "true");
    assert.match(await grip.getAttribute("aria-description"), /Finish the current map gesture first/);
  };
  await startLaserPick();
  await page.locator("#shipOrders").click();
  await page.getByRole("menuitem", { name: "Orbit…" }).click();
  const orderPick = page.locator("#orderPickStatus");
  await orderPick.waitFor();
  await assertBlocked();
  await drag(grip, contact, null, async () => assert.equal(await grip.getAttribute("data-dragging"), null));
  await page.keyboard.press("d");
  await page.mouse.click(contact.x, contact.y);
  assert.equal(await orderPick.isVisible(), true);
  assert.equal((await draft())?.systems?.laser, undefined);
  await assertBlocked();
  await page.keyboard.press("Escape");
  await orderPick.waitFor({ state: "hidden" });

  const boxSelect = page.locator("#boxSelect");
  await startLaserPick();
  await boxSelect.click();
  await assertBlocked();
  await boxSelect.click();
  assert.equal(await grip.getAttribute("aria-disabled"), "false");
});

test("burn annotation opens a local percent-based editor with planning undo", { skip: !chromium }, async t => {
  const { page, draft, ready, shot } = await openDrill(t, "drill-nav-regroup-v1", "Pathfinder");
  const chip = page.locator("#burnAnnotation"), drawer = page.locator("#burnPrecision");
  await page.locator("#shipOrders").press("Enter");
  await page.getByRole("menuitem", { name: /Add burn/ }).press("Enter");
  await chip.waitFor();
  await ready();
  assert.equal(await page.locator("#burnFields").isVisible(), false);
  await chip.click();
  await drawer.waitFor();
  const duration = page.getByRole("spinbutton", { name: "Duration (s)", exact: true }).filter({ visible: true });
  const initial = Number(await duration.inputValue());
  await duration.fill("70");
  await ready();
  await page.locator("#mapBurnPower").fill("42");
  await ready();
  const flight = (await draft()).flight, leg = flight.legs?.find(l => l.mode === "burn") || flight;
  assert.equal(leg.duration, 70);
  assert.equal(leg.power, .42);
  await page.keyboard.press("Control+z");
  await ready();
  assert.notEqual(await page.locator("#mapBurnPower").inputValue(), "42");
  assert.equal(await duration.inputValue(), "70");
  await page.keyboard.press("Control+z");
  await ready();
  if (!(await drawer.isVisible())) await chip.click();
  assert.equal(Number(await duration.inputValue()), initial);
  await duration.fill("70");
  await shot("p2-burn-precision-popover.png");
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  assert.match(await chip.textContent(), /70 s/);
  await page.locator("#map").press("Enter");
  await drawer.waitFor();
});

test("Off deceivers can be ungrouped in the precision drawer without enabling them", { skip: !chromium }, async t => {
  const { page, draft, ready } = await openDrill(t, "drill-blockade-v1", "Courier");
  const stubs = page.locator('#moduleArcHandles [data-system="deceiver"][data-arc-control="stub"]');
  const ids = await stubs.evaluateAll(rows => rows.map(row => row.dataset.moduleId).sort());
  assert.equal(ids.length, 2);
  await page.locator("#shipEw").click();
  const group = page.locator("#deceiverGroup");
  await group.waitFor();
  assert.equal(await group.innerText(), "Ungroup (2)");
  await group.click();
  const missions = (await draft()).moduleMissions;
  assert.deepEqual(Object.keys(missions).sort(), ids);
  assert.deepEqual(ids.map(id => missions[id].effect), ["none", "none"]);
  assert.equal(await group.innerText(), "Group all (2)");
  await ready();
  assert.equal(await page.locator("#error").isVisible(), false);
  await group.click();
  assert.equal((await draft()).moduleMissions, undefined);
  assert.equal((await draft()).systems.deceiver.effect, "none");
  assert.equal(await group.innerText(), "Ungroup (2)");
  await page.locator("#closeSocket").click();
  assert.equal(await stubs.count(), 2);
});

test("Blockade deceiver stubs and stack badge authorize independent map cues", { skip: !chromium }, async t => {
  const { page, draft, find, drag, shot } = await openDrill(t, "drill-blockade-v1", "Courier");
  const arc = page.locator('#moduleArcHandles [data-system="deceiver"]');
  const stubs = arc.and(page.locator('[data-arc-control="stub"]'));
  const badge = arc.and(page.locator('[data-arc-control="split"]'));
  const headers = arc.and(page.locator('[data-arc-control="heading"]'));
  assert.equal(await stubs.count(), 2);
  const firstModule = await stubs.first().getAttribute("data-module-id");
  await stubs.first().press("Space");
  assert.equal((await draft()).moduleMissions[firstModule].effect, "conceal");
  assert.equal(await stubs.count(), 1);
  await page.locator("#shipRevert").click();

  await page.locator("#shipEw").click();
  await page.locator("#effect-combobox").click();
  await page.getByRole("option", { name: "Conceal self", exact: true }).click();
  await page.locator("#closeSocket").click();
  await badge.waitFor();
  assert.equal(await badge.textContent(), "×2");
  await badge.press("Enter");
  assert.ok((await draft()).moduleMissions[firstModule]);
  assert.equal(await headers.count(), 2);
  const contacts = await page.evaluate(() => window.__systemUI.state.view.contacts.filter(c =>
    c.kind === "track" && c.channel === "passive-cross-fix").map(c => c.id).slice(0, 2));
  assert.equal(contacts.length, 2);
  for (const [i, id] of contacts.entries()) {
    const target = await find("contact", id);
    assert.ok(target);
    await drag(i === 0 ? headers.and(page.locator(`[data-module-id="${firstModule}"]`)) :
      headers.and(page.locator(`:not([data-module-id="${firstModule}"])`)), target);
  }
  const targets = await page.evaluate(() => {
    const { state } = window.__systemUI, ship = state.view.own.find(s => state.selected.has(s.id));
    const draft = state.groups.find(g => g.shipIds.includes(ship.id));
    return ship.inventory.filter(m => m.type === "deceiver").map(m => CbeamsPlayCommands.moduleSettings(ship, m, draft).targetId);
  });
  assert.deepEqual(new Set(targets), new Set(contacts));
  await shot("p2-multi-module-split.png");
});
