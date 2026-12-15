"use strict";
const { findMapObject, openShipTask } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), path = require("node:path");
const { launch } = require("./helpers/browser.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
const S = require("../system-model.js"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

async function fixture(t, id = "a-6") {
  const world = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.observe(world, side).plan;
    if (side === "a") {
      const { modules } = plan.ships.find(s => s.id === "a-6");
      modules.drive--;
      modules.warhead = 1;
    }
    S.deploy(world, side, plan);
  }
  const ship = world.ships.find(s => s.id === id);
  Object.assign(ship, { x: 19000, y: 2000, vx: 18, vy: 0 });
  for (const [i, trackId] of ["first-track", "second-track"].entries()) {
    deliverContact(world, { id: trackId, ownerId: id, estimateReceiverId: id, kind: "track", layer: 2,
      x: ship.x + 450, y: ship.y + 360 * (i ? -1 : 1), vx: 0, vy: 0, epoch: 0,
      positionSigma: 1, velocitySigma: .1, observations: 4 });
  }
  const server = createGameServer({ logDir: path.resolve(`.test-work/ux-direct-phase1-${process.pid}`) });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await launch({ chromium });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
  t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
  page.on("pageerror", error => errors.push(error.message));
  const url = `http://127.0.0.1:${server.address().port}`, matchId = "direct-phase1-fixture";
  await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
    { matchId, side: "a", token: "fixture-private", url });
  await page.route(`**/api/system/matches/${matchId}**`, async route => {
    const action = new URL(route.request().url()).pathname.split("/").pop();
    try {
      const body = route.request().postDataJSON();
      const value = action === "preview" ? S.preview(world, "a", body.command, { horizon: body.horizon ?? 30 }) :
        action === "validate" ? S.validateCommands(world, "a", body.command) :
          action === "planning-world" ? { ok: false, code: "unsupported" } :
            { ...S.observe(world, "a"), matchId, submitted: false };
      await route.fulfill({ json: value });
    } catch (error) { await route.fulfill({ status: 400, json: { error: error.message, issues: error.issues } }); }
  });
  await page.goto(`${url}/system.html`);
  await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
  await findMapObject(page, id);
  await page.evaluate(id => {
    const { state, draw } = window.__systemUI, ship = state.view.own.find(h => h.id === id);
    state.camera = { x: ship.x + 320, y: ship.y, radius: 1300 }; draw();
  }, id);
  const draft = () => page.evaluate(id => window.__systemUI.state.groups.find(g => g.shipIds.includes(id)) ?? null, id);
  const ready = () => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.standingPreviewing);
  const press = async chord => { await page.locator("#map").press(chord); await ready(); };
  const marker = (id, kind) => page.evaluate(({ id, kind }) => {
    const rect = document.getElementById("map").getBoundingClientRect();
    const m = window.__systemUI.state.markers.find(m => (id === null || m.id === id) && (!kind || m.kind === kind));
    return m && { x: rect.x + m.x, y: rect.y + m.y, ox: rect.x + m.origin?.x, oy: rect.y + m.origin?.y };
  }, { id, kind });
  const rightClick = async id => {
    const { x, y } = await marker(id);
    await page.mouse.click(x, y, { button: "right" });
    await page.getByRole("menu").waitFor();
  };
  return { page, ship, draft, ready, press, marker, rightClick };
}

test("instant Weapons and Systems drafts preserve whole-ship and exact-module Hold on every designation path", { skip: !chromium }, async t => {
  const { page, ship, draft, ready, marker, rightClick } = await fixture(t);
  const [laserId] = (await page.evaluate(id => window.__systemUI.state.view.own.find(s => s.id === id).inventory, ship.id))
    .filter(m => m.type === "laser").map(m => m.id);
  const selectTrack = async name => {
    const option = page.locator("#laserTarget option").filter({ hasText: new RegExp(`^${name} ·`) });
    const value = await option.getAttribute("value");
    await page.selectOption("#laserTarget", value);
    return value;
  };
  assert.equal(await page.locator("#stageLaser, #patchSystems, #stage").count(), 0);
  await openShipTask(page, "weapons");
  await page.uncheck("#laserEnabled");
  const first = await selectTrack("first-track");
  assert.deepEqual((await draft()).systems.laser, { enabled: false, mode: "track", targetId: first });
  await page.selectOption("#laserFirePolicy", "eliminate");
  await page.fill("#laserMaxEvidenceAge", "45");
  assert.deepEqual((await draft()).systems.laser, { enabled: false, mode: "track", targetId: first, firePolicy: "eliminate", maxEvidenceAge: 45 });
  const whole = await draft();
  await page.selectOption("#laserHardware", laserId);
  assert.deepEqual(await draft(), whole, "selecting hardware is not an edit");
  await page.check("#laserEnabled");
  await page.uncheck("#laserEnabled");
  const second = await selectTrack("second-track");
  assert.deepEqual((await draft()).moduleMissions[laserId], { enabled: false, mode: "track", targetId: second });
  await page.click("#closeSocket");
  await rightClick("first-track");
  assert.equal(await page.locator('[data-context-action="strike"]').count(), 1);
  assert.doesNotMatch(await page.getByRole("menu").innerText(), /PROTOTYPE/);
  await page.click('[data-context-action="intercept"]');
  assert.match(await page.getByRole("menu").innerText(), /Least time.*Match velocity.*Flyby/s);
  assert.doesNotMatch(await page.getByRole("menu").innerText(), /PROTOTYPE|Strike/);
  await page.keyboard.press("Escape");
  await rightClick("second-track");
  await page.click('[data-context-action="designate-laser"]');
  assert.equal((await draft()).systems.laser.targetId, second);
  assert.equal((await draft()).systems.laser.enabled, false);
  assert.equal((await draft()).moduleMissions[laserId].enabled, false);
  await page.locator("#map").press("d");
  const p = await marker("first-track");
  await page.mouse.click(p.x, p.y);
  assert.equal((await draft()).moduleMissions[laserId].targetId, first);
  assert.equal((await draft()).moduleMissions[laserId].enabled, false);
  await openShipTask(page, "sensor");
  await page.selectOption("#sensorMode", "off");
  assert.equal((await draft()).systems.sensor.mode, "off");
  await ready();
  assert.equal(await page.evaluate(() => window.__systemUI.state.draftError), null);
});

test("inline captain briefing drafts without replacing the standing program", { skip: !chromium }, async t => {
  const { page, draft, ready } = await fixture(t);
  const briefing = "Screen the approach and withdraw on material damage.";
  await openShipTask(page, "captain");
  await page.fill("#captainDirective", briefing);
  assert.equal((await draft()).briefing, briefing);
  assert.equal((await draft()).captain, undefined);
  await ready();
  assert.equal(await page.evaluate(() => window.__systemUI.state.draftError), null);
});

test("planning history coalesces arc and burn drags, supports redo and restores a reverted ship", { skip: !chromium }, async t => {
  const { page, draft, ready, press, marker } = await fixture(t, "a-6");
  const arc = page.locator('#moduleArcHandles [data-system="sensor"][data-arc-control="width"]').first();
  await arc.waitFor();
  const a = await arc.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
  await page.mouse.move(a.x - 75, a.y + 135, { steps: 6 }); await page.mouse.up();
  await ready();
  const arcDraft = await draft(); assert.ok(arcDraft?.systems?.sensor?.width);
  await press("Control+z"); assert.equal(await draft(), null);
  await press("Control+Shift+z"); assert.deepEqual(await draft(), arcDraft);

  await openShipTask(page, "weapons");
  await page.uncheck("#laserEnabled");
  await ready();
  const laserDraft = await draft(); assert.equal(laserDraft.systems.laser.enabled, false);
  await page.keyboard.press("Control+z");
  assert.deepEqual(await draft(), arcDraft, "the Weapons checkbox does not own text undo");
  await page.keyboard.press("Control+Shift+z");
  assert.deepEqual(await draft(), laserDraft);
  await page.locator("#laserMaxEvidenceAge").press("Control+z");
  assert.deepEqual(await draft(), laserDraft, "the input owns its undo shortcut");
  await page.fill("#laserMaxEvidenceAge", "86401");
  assert.equal(await page.locator("#laserMaxEvidenceAge").getAttribute("aria-invalid"), "true");
  await page.locator("#laserMaxEvidenceAge").press("Escape");
  assert.equal(await page.inputValue("#laserMaxEvidenceAge"), "");
  assert.notEqual(await page.locator("#laserMaxEvidenceAge").getAttribute("aria-invalid"), "true");
  await press("Control+z");
  assert.deepEqual(await draft(), arcDraft);
  await press("Control+y");
  assert.deepEqual(await draft(), laserDraft);
  assert.equal(await page.evaluate(() => window.__systemUI.state.invalidDrafts.size), 0);
  await press("Meta+z"); assert.deepEqual(await draft(), arcDraft);
  await press("Meta+Shift+z"); assert.deepEqual(await draft(), laserDraft);
  await openShipTask(page, "flight");
  await page.click("#addBurn");
  await ready(); await page.click("#fitFlight");
  const before = await draft(), arrow = await marker(null, "leg-vector");
  assert.equal(before.flight.legs[0].mode, "burn"); assert.ok(arrow);
  await page.mouse.move(arrow.x, arrow.y); await page.mouse.down();
  await page.mouse.move(arrow.ox, arrow.oy - 125, { steps: 8 }); await page.mouse.up();
  await ready();
  const after = await draft(); assert.notEqual(after.flight.legs[0].heading, before.flight.legs[0].heading);
  await press("Control+z"); assert.deepEqual(await draft(), before);
  await press("Control+Shift+z"); assert.deepEqual(await draft(), after);

  await page.click("#shipRevert");
  assert.equal(await draft(), null);
  assert.equal(await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.id === "a-6").flight.mode), "coast");
  await press("Control+z"); assert.deepEqual(await draft(), after);
});

test("right-clicking a forecast coast opens a menu and only its explicit action adds a burn", { skip: !chromium }, async t => {
  const { page, ship, draft, ready, press } = await fixture(t);
  await ready();
  const p = await page.evaluate(id => {
    const { state, transform } = window.__systemUI, t = transform(), map = document.getElementById("map");
    const r = map.getBoundingClientRect();
    return state.standingPaths.find(p => p.id === id).points
      .filter(p => p.time > 12 && p.time < 60 && p.layer === state.layer)
      .map(t.point)
      .filter(p => state.markers.every(m => Math.hypot(m.x - p.x, m.y - p.y) > m.radius + 3))
      .map(p => ({ x: r.x + p.x, y: r.y + p.y }))
      .find(p => document.elementFromPoint(p.x, p.y) === map);
  }, ship.id);
  assert.ok(p, "visible forecast coast away from other map targets");
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.getByRole("menuitem", { name: /Add burn here/ }).waitFor();
  assert.equal(await draft(), null);
  await page.keyboard.press("Escape");
  assert.equal(await draft(), null);
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.getByRole("menuitem", { name: /Add burn here/ }).click();
  assert.deepEqual((await draft()).flight.legs.map(l => l.mode), ["coast", "burn"]);
  await ready();
  await press("Control+z"); assert.equal(await draft(), null);
});

test("whole-ship and exact arc edits preserve unrelated sibling module overrides", { skip: !chromium }, async t => {
  const { page, ship, draft } = await fixture(t, "a-4");
  const sensors = (await page.evaluate(id => window.__systemUI.state.view.own.find(s => s.id === id).inventory, ship.id))
    .filter(m => m.type === "sensor").map(m => m.id);
  await page.locator('#moduleArcHandles [data-system="sensor"][data-arc-control="heading"]').first().press("Enter");
  await page.selectOption("#sensorHardware", sensors[0]);
  await page.fill("#sensorWidth", "90");
  await page.selectOption("#sensorHardware", sensors[1]);
  await page.fill("#sensorWidth", "120");
  await page.selectOption("#sensorHardware", "");
  const before = (await draft()).moduleMissions;
  assert.deepEqual(before, { [sensors[0]]: { width: Math.PI / 2 }, [sensors[1]]: { width: 2 * Math.PI / 3 } });
  await page.fill("#sensorHeading", "30");
  assert.deepEqual((await draft()).moduleMissions, before);
  assert.equal((await draft()).systems.sensor.heading, Math.PI / 6);
});

test("revert keeps other hulls' drafts, and undo does not cross an accepted boundary", { skip: !chromium }, async t => {
  const { page, draft, ready, press } = await fixture(t);
  await openShipTask(page, "weapons");
  await page.uncheck("#laserEnabled");
  await ready();
  const screen = await draft();
  await findMapObject(page, "a-2");
  await openShipTask(page, "sensor");
  await page.selectOption("#sensorMode", "off");
  await ready();
  const sensor = () => page.evaluate(() => window.__systemUI.state.groups.find(g => g.shipIds.includes("a-2")) ?? null);
  const before = await sensor();
  await page.locator("#shipRevert").click();
  await ready();
  assert.equal(await sensor(), null);
  assert.deepEqual(await draft(), screen);
  await press("Control+z");
  assert.deepEqual(await sensor(), before);
  assert.deepEqual(await draft(), screen);
  await page.evaluate(() => {
    const { state, accept } = window.__systemUI;
    accept({ ...state.view, turn: state.view.turn + 1, boundaryRevision: state.view.boundaryRevision + 1 });
  });
  await press("Control+z");
  assert.equal(await draft(), null);
  assert.equal(await sensor(), null);
});
