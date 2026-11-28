#!/usr/bin/env node
/* Browser smoke test for game.html (file:// load, real game-model.js).
 * Usage: PLAYWRIGHT=/path/to/node_modules/playwright node tests/game-ui.test.cjs
 * Optional: GAME_UI_SHOTS=<dir> writes screenshots; GAME_UI_FULL=1 also runs a full engagement + replay. */
"use strict";
const { launch } = require("./helpers/browser.cjs");
const path = require("path");
const fs = require("node:fs/promises");
const os = require("node:os");
const assert = require("assert");
const pwPath = process.env.PLAYWRIGHT || "playwright";
let chromium;
try { ({ chromium } = require(pwPath)); } catch (e) { console.log("SKIP game-ui: Playwright not available (" + e.message + ")"); process.exit(0); }
let url = "file://" + path.resolve(__dirname, "..", "game.html");
const shots = process.env.GAME_UI_SHOTS;

(async () => {
  let server, logDir;
  if (process.env.GAME_UI_FULL) {
    logDir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-browser-logs-"));
    server = require("../game-server.cjs").createGameServer({ logDir });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}/game.html`;
  }
  const browser = await launch({ chromium });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  // The offline smoke host has no HTTP font route.
  await page.route("**/fonts/*.woff2", route => require("./ux/font-route.cjs")(route));
  const errors = [];
  let expectSaveFailure = false;
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  page.on("console", m => {
    if (m.type() === "error" && !(expectSaveFailure && /503/.test(m.text()))) errors.push("console: " + m.text());
  });
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + ".png") }); };
  const unfold = async type => {
    const section = page.locator(`details[data-section="${type}"]`);
    if (!await section.evaluate(el => el.open)) await section.locator(":scope > summary").click();
  };
  try {
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForFunction(() => window.__gameUI && window.__gameUI.state.plan && window.__gameUI.state.view);
    assert.strictEqual(await page.locator("#fatal").isHidden(), true, "no fatal banner");
    if (server) {
      assert.match(await page.textContent("#buildLabel"), /^Build [a-f0-9]{12}$/);
      assert.match(await page.textContent("#matchLogStatus"), /disk logs enabled/);
    }
    assert.strictEqual(await page.evaluate(() => TacticalGame.validatePlan(window.__gameUI.state.plan).spent), 14, "authored starter spends all 14 points");
    assert.strictEqual(await page.locator('#tacticalFleetBuilder [data-palette="hull"]').count(), 0, "free containers are not shop modules");
    assert.strictEqual(await page.locator("#insp").isVisible(), false, "assembly has no competing inspector");
    const scenarioCount = await page.locator("#scenarioSel option").count();
    assert.ok(scenarioCount >= 3, "scenarios listed");
    assert.match(await page.textContent("#goBtn"), /Deploy fleet/);
    await shot("01-approach-attacker");

    // Drag the selected deployed ship on the canvas.
    const info = await page.evaluate(() => {
      const ui = window.__gameUI, s = ui.state.plan.ships.find(x => !x.carrierId);
      ui.selectShip(s.id);
      const [sx, sy] = ui.w2s(s.x, s.y), r = document.getElementById("map").getBoundingClientRect();
      return { id: s.id, x: s.x, y: s.y, sx: sx + r.left, sy: sy + r.top };
    });
    await page.waitForTimeout(50);
    await page.mouse.move(info.sx, info.sy); await page.mouse.down();
    await page.mouse.move(info.sx + 15, info.sy + 10, { steps: 5 }); await page.mouse.up();
    const moved = await page.evaluate(id => window.__gameUI.state.plan.ships.find(s => s.id === id), info.id);
    assert.ok(Math.abs(moved.x - info.x) > 1 || Math.abs(moved.y - info.y) > 1, "ship moved by drag");
    // Restore legal pose numerically via inspector inputs (accessible alternative).
    await page.focus("#map"); await page.keyboard.press("v");
    await page.fill('#vectorFields input[data-path="ship.x"]', String(info.x));
    await page.fill('#vectorFields input[data-path="ship.y"]', String(info.y));
    await page.click("#closeVectorEditor");
    assert.strictEqual(await page.evaluate(id => window.__gameUI.state.plan.ships.find(s => s.id === id).x, info.id), info.x);

    // Drag velocity handle; speed must stay within the cap.
    await page.waitForTimeout(150);
    const vel = await page.evaluate(() => { const h = window.__gameUI.handles().find(h => h.type === "vel"); const r = document.getElementById("map").getBoundingClientRect(); return h && { x: h.x + r.left, y: h.y + r.top }; });
    assert.ok(vel, "velocity handle present");
    await page.mouse.move(vel.x, vel.y); await page.mouse.down();
    await page.mouse.move(vel.x + 400, vel.y - 300, { steps: 6 }); await page.mouse.up();
    const sp = await page.evaluate(id => { const s = window.__gameUI.state.plan.ships.find(s => s.id === id); return Math.hypot(s.vx, s.vy); }, info.id);
    assert.ok(sp <= 7, "velocity drag never exceeds the exact validation cap, got " + sp);

    // Overbudget blocks recon with inline errors; removing restores.
    const builder = page.locator("#tacticalFleetBuilder");
    const token = builder.locator(`[data-vessel="${info.id}"]`);
    const refund = async type => {
      await token.focus();
      await builder.locator(`[data-source="${info.id}"][data-module="${type}"]`).last().press("Space");
      await builder.getByRole("button", { name: "Refund module" }).press("Enter");
    };
    for (let i = 0; i < 6; i++) await builder.locator('[data-palette="laser"]').click();
    assert.strictEqual(await page.locator("#goBtn").isDisabled(), true, "overbudget blocks run");
    assert.match(await page.locator("#goBtn").getAttribute("aria-description"), /allowance/);
    assert.match(await page.textContent("#skirmishDeployIssues"), /1 issue/);
    assert.match(await page.textContent("#budgetText"), /18 over/);
    if (shots) {
      await page.locator("#goBtn").hover();
      await page.locator("#instrument-tip").filter({ hasText: /allowance/ }).waitFor();
      await shot("01b-deploy-blocked");
    }
    for (let i = 0; i < 6; i++) await refund("laser");
    await page.waitForTimeout(200);
    await shot("02-edited");

    // A deliberately underspent draft persists across reload, without replacement purchases.
    await refund("drive");
    assert.strictEqual(await page.evaluate(() => TacticalGame.validatePlan(window.__gameUI.state.plan).spent), 13);
    assert.strictEqual(await page.locator("#goBtn").isDisabled(), false, "underspending is valid: " + await page.textContent("#planErrors"));
    await page.focus("#map"); await page.keyboard.press("v");
    await page.fill('#vectorFields input[data-path="ship.x"]', String(info.x + 0.5));
    const before = await page.evaluate(() => JSON.stringify(window.__gameUI.state.plan));
    await page.reload(); // immediately, inside the save debounce: pagehide/beforeunload must flush
    await page.waitForFunction(() => window.__gameUI && window.__gameUI.state.plan);
    assert.strictEqual(await page.evaluate(() => JSON.stringify(window.__gameUI.state.plan)), before, "draft persisted");
    await page.evaluate(id => window.__gameUI.selectShip(id), info.id);
    await page.focus("#map"); await page.keyboard.press("v");
    await page.fill('#vectorFields input[data-path="ship.x"]', String(info.x));
    await page.click("#closeVectorEditor");

    // Recon -> orders phase.
    assert.strictEqual(await page.locator("#goBtn").isDisabled(), false, "valid draft can launch: " + await page.textContent("#planErrors"));
    await page.click("#goBtn");
    assert.equal(await page.locator("#fleetComposer").isVisible(), false, "assembly ends before recon commands appear");
    await page.waitForTimeout(100);
    const arc = await page.evaluate(() => { const h = window.__gameUI.handles().find(h => h.type === "arc" && h.kind === "sensor"); const r = document.getElementById("map").getBoundingClientRect(); return h && { x: h.x + r.left, y: h.y + r.top }; });
    assert.ok(arc, "sensor tasking appears after deployment");
    await page.mouse.move(arc.x, arc.y); await page.mouse.down();
    await page.mouse.move(arc.x - 40, arc.y - 40, { steps: 4 }); await page.mouse.up();
    assert.strictEqual(await page.evaluate(id => window.__gameUI.state.plan.ships.find(s => s.id === id).orders.sensor.mode, info.id), "fixed");
    await unfold("Sensor");
    await page.locator('#insp input[data-path="o.sensor.width"]').fill("90");
    const w = await page.evaluate(id => window.__gameUI.state.plan.ships.find(s => s.id === id).orders.sensor.width, info.id);
    assert.ok(Math.abs(w - Math.PI / 2) < 0.02, "sensor width from slider");
    await page.click("#goBtn");
    await page.waitForFunction(() => window.__gameUI.state.phase === "orders", null, { timeout: 120000 });
    assert.match(await page.textContent("#goBtn"), /Lock orders/);
    await page.waitForTimeout(300);
    await shot("03-orders");
    // Edit a main order without touching the plan.
    const planBefore = await page.evaluate(() => JSON.stringify(window.__gameUI.state.plan));
    const burnOption = await page.evaluate(() => {
      const ui = window.__gameUI;
      for (const q of ui.contacts().filter(q => q.kind === "track")) {
        try {
          TacticalGame.interceptBurn({ time: ui.state.view.time, own: ui.ships(), contacts: ui.contacts() }, q.ownerId, q.id);
          return { ship: q.ownerId, contact: q.id };
        } catch (error) { if (!/no reachable intercept/.test(error.message)) throw error; }
      }
      return null;
    });
    assert.ok(burnOption, "at least one deployed missile has a feasible plotted intercept");
    await page.evaluate(id => window.__gameUI.selectShip(id), burnOption.ship);
    await page.selectOption('#insp select[data-path="o.navigation.mode"]', "guided");
    await page.selectOption('#insp select[data-path="o.navigation.targetId"]', burnOption.contact);
    await page.locator('#insp button[data-intercept-burn]').click();
    assert.strictEqual(await page.evaluate(id => window.__gameUI.state.ordersById[id].navigation.mode, burnOption.ship), "burn");
    assert.match(await page.textContent("#insp"), /Fixed burn, then coast/);
    const navSel = page.locator('#insp select[data-path="o.navigation.mode"]');
    if (await navSel.count()) await navSel.selectOption("evasive");
    assert.strictEqual(await page.evaluate(() => JSON.stringify(window.__gameUI.state.plan)), planBefore, "main orders do not mutate plan");

    if (process.env.GAME_UI_FULL) {
      await page.click("#goBtn");
      await page.waitForFunction(() => window.__gameUI.state.phase === "replay", null, { timeout: 600000 });
      await page.click("#playBtn");
      assert.equal(await page.evaluate(() => window.__gameUI.state.playing), false, "inspect the paused playback");
      assert.strictEqual(await page.locator("#perspectiveSel").isDisabled(), true, "opponent view waits for debrief");
      assert.equal(await page.evaluate(() => window.__gameUI.state.replayEnded), false);
      assert.strictEqual(await page.locator("#resultCard").isVisible(), true);
      assert.match(await page.textContent("#matchLogStatus"), /Saved match .* to disk/);
      const savedPath = await page.getAttribute("#matchLogStatus", "title");
      const savedMatch = JSON.parse(await fs.readFile(savedPath, "utf8"));
      assert.equal(savedMatch.phase, "complete");
      assert.ok(savedMatch.orders && savedMatch.result.diagnostics.events.length);
      assert.strictEqual(await page.locator("#perspectiveSel").isDisabled(), true, "opponent view waits for debrief");
      assert.equal(await page.textContent("#resultTitle"), "Playback");
      assert.ok(await page.evaluate(() => {
        const s = window.__gameUI.state;
        return [...document.querySelectorAll("#eventsList li[data-i]")].every(el => s.events[+el.dataset.i].time <= s.frames[s.frameIndex].time);
      }), "future events are absent, not merely dimmed");
      await page.waitForTimeout(800);
      await shot("04-replay");
      await page.click("#skipResult");
      assert.strictEqual(await page.locator("#truthBtn").isEnabled(), true, "debrief truth unlocked at end");
      await page.click("#truthBtn");
      await page.waitForTimeout(200);
      assert.match(await page.textContent("#eventsDetails summary"), /Destruction/);
      assert.match(await page.textContent("#fireSummary"), /shots/);
      assert.match(await page.textContent("#laserTargets"), /module damage/);
      await shot("05-debrief");
      const destruction = await page.evaluate(() => {
        const S = window.__gameUI.state, index = S.debriefEvents.findIndex(e => e.type === "kill");
        return index < 0 ? null : { index, time: S.debriefEvents[index].time, text: S.debriefEvents[index].text };
      });
      assert.ok(destruction, "truth debrief includes attributed destruction");
      await page.click(`#eventsList li[data-i="${destruction.index}"]`);
      assert.ok(await page.evaluate(time => {
        const S = window.__gameUI.state;
        return S.frames[S.frameIndex].time >= time && !S.playing;
      }, destruction.time), "event seeks to a paused post-event snapshot");
      await page.click("#truthBtn");
      await page.selectOption("#perspectiveSel", "opponent");
      const other = await page.evaluate(() => {
        const ui = window.__gameUI, ids = new Set(ui.ships().map(s => s.id));
        return { team: ui.ships().every(s => s.team === "friendly"), private: ui.contacts().every(q => ids.has(q.ownerId)),
          truth: ui.state.layers.truth, banner: document.getElementById("phaseBanner").textContent };
      });
      assert.ok(other.team && other.private && !other.truth, "opponent perspective is its own fleet and sensor estimates");
      assert.match(other.banner, /OPPONENT SENSORS/);
      await shot("05b-opponent-sensors");
    }
    // Defender in Shield Break: objective control, shield/laser warning, recon.
    await page.reload();
    await page.waitForFunction(() => window.__gameUI && window.__gameUI.state.plan);
    if (!await page.locator("#operationDetails").evaluate(el => el.open)) await page.click("#operationDetails > summary");
    await page.click('[data-open-dialog="scenarioDialog"]');
    await page.selectOption("#scenarioSel", "shield-break");
    await page.click("#roleDefender");
    await page.click("#scenarioDialog [data-close-dialog]");
    await page.waitForFunction(() => window.__gameUI.state.role === "defender" && window.__gameUI.state.view);
    assert.strictEqual(await page.evaluate(() => TacticalGame.validatePlan(window.__gameUI.state.plan).spent), 14, "defender reserve is funded exactly once");
    const carrier = await page.evaluate(() => window.__gameUI.state.plan.ships.find(s => s.modules.shield && s.modules.laser));
    assert.ok(carrier, "defender starter has a shielded laser carrier");
    await page.locator(`[data-vessel="${carrier.id}"]`).press("Shift+F10");
    await page.getByRole("menuitem", { name: "Hull setup…" }).click();
    assert.strictEqual(await page.locator('#assemblyHullSetup input[data-path="ship.objective"]').isVisible(), true, "objective checkbox for defender");
    await page.click("#closeAssemblyHull");
    await page.click("#goBtn");
    await unfold("Laser");
    await page.selectOption('#insp select[data-path="o.laser.mode"]', "fixed");
    await page.fill('#insp input[data-path="o.laser.heading"]', String(Math.round(carrier.orders.shield.heading * 180 / Math.PI)));
    assert.match(await page.textContent("#shieldLaserWarn"), /blocked/);
    await page.waitForTimeout(200);
    await shot("06-defender-shield");
    await page.reload();
    await page.waitForFunction(() => window.__gameUI && window.__gameUI.state.plan);
    const restored = await page.evaluate(() => ({ sc: window.__gameUI.state.scenarioId, role: window.__gameUI.state.role,
      sel: document.getElementById("scenarioSel").value, heading: window.__gameUI.state.plan.ships.find(s => s.modules.laser && s.modules.shield).orders.laser.mode }));
    assert.deepStrictEqual(restored, { sc: "shield-break", role: "defender", sel: "shield-break", heading: "fixed" }, "last scenario, role and draft restored on reload");
    await page.evaluate(id => window.__gameUI.selectShip(id), carrier.id);
    await page.click("#goBtn");
    await page.waitForFunction(() => window.__gameUI.state.phase === "orders", null, { timeout: 120000 });
    await page.waitForTimeout(300);
    await shot("07-defender-orders");

    // Automatic orders fit keeps own hulls and nearby delivered ranged contacts on screen.
    const fit = await page.evaluate(() => {
      const ui = window.__gameUI, c = document.getElementById("map"), W = c.clientWidth, H = c.clientHeight;
      const own = ui.ships().filter(s => !s.carrierId && s.alive !== false);
      const inside = (x, y) => { const [sx, sy] = ui.w2s(x, y); return sx >= 0 && sx <= W && sy >= 0 && sy <= H; };
      const ranged = ui.contacts().filter(q => Number.isFinite(q.x) && Number.isFinite(q.y));
      const near = ranged.filter(q => own.some(o => Math.hypot(q.x - o.x, q.y - o.y) <= 320));
      return { total: ui.contacts().length, ranged: ranged.length, near: near.length,
        ownInside: own.every(s => inside(s.x, s.y)), nearInside: near.every(q => inside(q.x, q.y)) };
    });
    console.log("orders fit:", JSON.stringify(fit));
    assert.ok(fit.ownInside, "own hulls on screen after recon fit");
    assert.ok(fit.nearInside, "nearby ranged contacts on screen after recon fit");

    // Click a visible ranged contact reported by the selected observer, then track it with the sensor.
    const target = await page.evaluate(() => {
      const ui = window.__gameUI, c = document.getElementById("map"), r = c.getBoundingClientRect();
      for (const q of ui.contacts().filter(q => Number.isFinite(q.x) && Number.isFinite(q.y))) {
        const observer = ui.ships().find(s => s.id === q.ownerId);
        if (!observer || !observer.modules.sensor) continue;
        ui.selectShip(q.ownerId);
        return { id: q.id, owner: q.ownerId, wx: q.x, wy: q.y, left: r.left, top: r.top };
      }
      return null;
    });
    assert.ok(target, "a ranged contact with a sensor-equipped observer exists");
    await page.evaluate(() => window.__gameUI.fitView());
    await page.waitForTimeout(150);
    const pt = await page.evaluate(t => {
      const ui = window.__gameUI, [sx, sy] = ui.w2s(t.wx, t.wy);
      const h = ui.hitTest(sx, sy);
      return { sx, sy, hit: h && h.type };
    }, target);
    assert.strictEqual(pt.hit, "contact", "contact is hittable at its drawn position");
    await page.mouse.click(target.left + pt.sx, target.top + pt.sy);
    await page.locator('#insp button[data-focus="sensor"]').click();
    const sensorOrder = await page.evaluate(id => window.__gameUI.state.ordersById[id].sensor, target.owner);
    assert.strictEqual(sensorOrder.mode, "track");
    assert.strictEqual(sensorOrder.targetId, target.id);
    await page.locator('#insp button[data-focus="guide"]').click();
    assert.strictEqual(await page.evaluate(id => window.__gameUI.state.ordersById[id].navigation.targetId, target.owner), target.id);
    assert.match(await page.textContent("#insp"), /last reported trajectory/);
    await page.waitForFunction(() => !window.__gameUI.state.pathsStale);
    const interceptFixture = await page.evaluate(({ owner, id }) => {
      const { view, ordersById } = window.__gameUI.state, track = view.contacts.find(c => c.id === id);
      const original = structuredClone(track), navigation = structuredClone(ordersById[owner].navigation);
      const own = view.own.find(s => s.id === owner);
      Object.assign(track, { x: own.x + 1e9, y: own.y, vx: 0, vy: 0 });
      return { original, navigation };
    }, target);
    await page.locator('#insp button[data-intercept-burn]').click();
    assert.deepStrictEqual(await page.evaluate(id => window.__gameUI.state.ordersById[id].navigation, target.owner), interceptFixture.navigation);
    assert.match(await page.textContent("#toast"), /no reachable intercept/,
      "an explicitly unreachable delivered target preserves the existing order and explains the limitation");
    await page.evaluate(track => {
      const view = window.__gameUI.state.view;
      view.contacts = view.contacts.map(c => c.id === track.id ? track : c);
    }, interceptFixture.original);
    await page.selectOption('#insp select[data-path="o.navigation.mode"]', "coast");
    await page.evaluate(id => { window.__gameUI.state.ordersById[id].navigation.targetId = null; }, target.owner);

    // Deliberate camera change survives later order previews.
    await page.evaluate(() => { document.querySelector("#keysHelp").hidden = true; });
    const cam0 = await page.evaluate(() => ({ ...window.__gameUI.state.cam }));
    const box = await page.locator("#map").boundingBox();
    await page.mouse.move(box.x + 120, box.y + box.height - 160); await page.mouse.down();
    await page.mouse.move(box.x + 180, box.y + box.height - 140, { steps: 4 }); await page.mouse.up();
    const camPanned = await page.evaluate(() => ({ ...window.__gameUI.state.cam }));
    assert.ok(Math.abs(camPanned.x - cam0.x) > 1e-6, "pan moved camera");

    // Carrier: explicit shield-off and auto laser. Reserve: explicit launch priority.
    const carrierId = await page.evaluate(() => window.__gameUI.ships().find(s => s.modules.shield && s.modules.laser).id);
    await page.evaluate(id => window.__gameUI.selectShip(id), carrierId);
    await unfold("Shield"); await unfold("Laser");
    await page.locator('#insp input[data-path="o.shield.enabled"]').uncheck();
    await page.selectOption('#insp select[data-path="o.laser.mode"]', "auto");
    const reserveId = await page.evaluate(() => (window.__gameUI.ships().find(s => s.carrierId) || {}).id);
    assert.ok(reserveId, "mounted reserve present in orders");
    await page.evaluate(id => window.__gameUI.selectShip(id), reserveId);
    await unfold("Launch");
    await page.selectOption('#insp select[data-path="o.launch.priority"]', "first");
    await page.waitForTimeout(300);
    const camAfter = await page.evaluate(() => ({ ...window.__gameUI.state.cam }));
    assert.deepStrictEqual(camAfter, camPanned, "previews do not refit a user-moved camera");
    const sent = await page.evaluate(([c, r]) => ({ shield: window.__gameUI.state.ordersById[c].shield.enabled, priority: window.__gameUI.state.ordersById[r].launch.priority }), [carrierId, reserveId]);
    assert.strictEqual(sent.shield, false); assert.strictEqual(sent.priority, "first");

    if (process.env.GAME_UI_FULL) {
      await page.click("#goBtn");
      await page.waitForFunction(() => window.__gameUI.state.phase === "replay", null, { timeout: 600000 });
      const out = await page.evaluate(([c, r]) => {
        const S = window.__gameUI.state;
        const released = S.frames.findIndex(f => f.own.some(s => s.id === r && !s.carrierId));
        const shieldOff = S.frames.every(f => { const s = f.own.find(x => x.id === c); return !s || !s.orders || s.orders.shield.enabled === false || f.time < 8; });
        return { summary: S.summary, released, releaseTime: released >= 0 ? S.frames[released].time : null,
          launchEvents: S.events.filter(e => e.type === "payload-launched").map(e => e.time + " " + e.text),
          fires: S.events.filter(e => e.type === "fire").length, inhibited: S.events.filter(e => e.type === "fire-inhibited").length, shieldOff };
      }, [carrierId, reserveId]);
      console.log("defender engagement:", JSON.stringify(out));
      assert.ok(out.summary && out.summary.title, "summary shown");
      assert.ok(out.released >= 0 || out.launchEvents.length, "reserve released during engagement");
      assert.ok(out.shieldOff, "carrier shield stays explicitly off after the pause");
      const graphics = await page.evaluate(() => {
        const ui = window.__gameUI, S = ui.state;
        S.playing = false;
        const index = S.frames.findIndex(f => f.beams.some(b => b.aimTrace));
        if (index < 0) throw new Error("Expected a recorded laser aim trace");
        const context = document.getElementById("map").getContext("2d");
        const originalLine = context.lineTo.bind(context), originalText = context.fillText.bind(context);
        window.replayDraws = { lines: [], labels: [] };
        context.lineTo = (x, y) => { window.replayDraws.lines.push([x, y]); originalLine(x, y); };
        context.fillText = (...args) => { window.replayDraws.labels.push(args[0]); originalText(...args); };
        const scrub = document.getElementById("scrub"); scrub.value = String(index); scrub.dispatchEvent(new Event("input"));
        ui.fitView();
        const beam = S.frames[index].beams.find(b => b.aimTrace);
        return { end: ui.w2s(beam.headPos.x, beam.headPos.y), truth: S.layers.truth };
      });
      await page.waitForTimeout(150);
      assert.strictEqual(graphics.truth, false, "laser trace is drawn without truth mode");
      assert.ok(await page.evaluate(end => window.replayDraws.lines.some(p => Math.hypot(p[0] - end[0], p[1] - end[1]) < .01),
        graphics.end), "canvas draws the finite laser endpoint, not an array/object mismatch");
      await shot("08a-visible-laser");
      await page.evaluate(() => { const s = document.getElementById("scrub"); s.value = String(Math.round(s.max * 0.5)); s.dispatchEvent(new Event("input")); });
      await page.evaluate(id => window.__gameUI.selectShip(id), reserveId);
      await page.waitForTimeout(200);
      const ux = await page.evaluate(id => {
        const S = window.__gameUI.state, f = S.frames[S.frameIndex], r = f.own.find(s => s.id === id);
        const c = f.own.find(s => !s.enemy && s.headings && s.modules && s.modules.sensor);
        return { toastHidden: document.getElementById("toast").hidden, live: r ? { carrierId: r.carrierId, alive: r.alive } : null,
          mounted: /Mounted on/.test(document.getElementById("insp").textContent), windows: (f.sensorWindows || []).length, headings: !!c };
      }, reserveId);
      console.log("replay ux:", JSON.stringify(ux));
      assert.ok(ux.toastHidden, "recon toast cleared once execution starts");
      assert.ok(!(ux.mounted && (!ux.live || !ux.live.carrierId || ux.live.alive === false)), "released/destroyed reserve is never labelled mounted");
      await shot("08-defender-replay");
      // An unarmed laser bank lets the authored shielded salvo reach the defender's reserve.
      await page.click("#replayActions > summary");
      await page.click("#backBtn");
      await page.evaluate(id => window.__gameUI.selectShip(id), carrierId);
      await unfold("Laser");
      await page.locator('#insp input[data-path="o.laser.enabled"]').uncheck();
      await page.click("#goBtn");
      await page.waitForFunction(() => window.__gameUI.state.phase === "orders", null, { timeout: 120000 });
      expectSaveFailure = true;
      let rejectedSave = false;
      await page.route("**/api/matches/*", route => {
        if (!rejectedSave && route.request().postDataJSON().phase === "complete") {
          rejectedSave = true;
          return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Test disk writer unavailable" }) });
        }
        return route.continue();
      });
      await page.click("#goBtn");
      await page.waitForFunction(() => window.__gameUI.state.phase === "replay", null, { timeout: 600000 });
      assert.match(await page.textContent("#matchLogStatus"), /LOG NOT SAVED/);
      assert.strictEqual(await page.locator("#retryLogBtn").isVisible(), true);
      const pendingFile = await page.getAttribute("#matchLogStatus", "title");
      assert.equal(JSON.parse(await fs.readFile(pendingFile, "utf8")).phase, "executing", "locked inputs survive a completion-save failure");
      await page.click("#retryLogBtn");
      await page.waitForFunction(() => document.getElementById("matchLogStatus").textContent.startsWith("Saved match"));
      assert.equal(JSON.parse(await fs.readFile(pendingFile, "utf8")).phase, "complete");
      expectSaveFailure = false;
      const blastVisible = await page.evaluate(() => {
        const ui = window.__gameUI, S = ui.state;
        S.playing = false;
        const index = S.frames.findIndex(f => f.blasts.length);
        if (index < 0) throw new Error("Expected a friendly warhead detonation");
        window.replayDraws.labels = [];
        const scrub = document.getElementById("scrub"); scrub.value = String(index); scrub.dispatchEvent(new Event("input"));
        const blast = S.frames[index].blasts[0];
        S.cam.x = blast.x; S.cam.y = blast.y;
        return !S.layers.truth;
      });
      await page.waitForTimeout(150);
      assert.ok(blastVisible);
      assert.ok(await page.evaluate(() => window.replayDraws.labels.some(s => /BLAST/.test(s))),
        "normal replay draws a labeled explosion without revealing enemy truth");
      await shot("09-visible-blast");
    }
    assert.deepStrictEqual(errors, [], "no page errors");
    console.log("game-ui: ok");
  } catch (e) {
    await shot("zz-failure").catch(() => {});
    console.error(e); console.error(errors.join("\n"));
    process.exitCode = 1;
  } finally {
    await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    if (logDir) await fs.rm(logDir, { recursive: true, force: true });
  }
})();
