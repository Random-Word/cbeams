"use strict";
const { launch, findMapObject, clearMapSelection, openShipTask, shipOrder } = require("./helpers/browser.cjs");
const { acceptedTurn } = require("./helpers/accepted-turn.cjs");
const { acceptedReplay } = require("./helpers/accepted-replay.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { createGameServer } = require("../game-server.cjs"), { decide } = require("../system-policy.js");
const S = require("../system-model.js");
const { withBudgetReserve } = require("./helpers/full-budget-reserve.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
test("v21 selected deceiver offers seven manual bands and stages a keyboard-selected automatic preset", { skip: !chromium }, async () => {
  const dir = path.resolve(".test-work", `cloak-browser-${process.pid}`);
  const server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, w = S.create(1573, 12, { rulesVersion: 21 });
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "deceiver"));
    Object.assign(ship, { layer: 0, x: -200, y: 100, vx: 0, vy: 0 });
    const o = { ...S.observe(w, "a"), matchId: crypto.randomUUID(), submitted: false };
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
      { matchId: o.matchId, side: "a", token: "fixture-private", url });
    await page.route(`**/api/system/matches/${o.matchId}**`, route => route.fulfill({ json:
      route.request().url().endsWith("/preview") ? { paths: [], warnings: [] } : o }));
    await page.goto(url + "/system.html");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    await page.locator("canvas").focus(); await page.keyboard.press("Shift+0");
    const canvas = await page.locator("canvas").boundingBox();
    const marker = await page.evaluate(id => window.__systemUI.state.markers.find(m => m.kind === "ship" && m.id === id), ship.id);
    await page.mouse.click(canvas.x + marker.x, canvas.y + marker.y);
    await page.locator("canvas").focus(); await page.keyboard.press("f");
    await openShipTask(page, "ew");
    await page.locator("#effect").selectOption("conceal");
    for (const kind of ["drive", "sensor", "laser", "shield", "capture", "warhead"])
      await page.locator(`[data-band-task="${kind}"][data-band-action="conceal"]`).click();
    assert.equal(await page.locator("#bandSplit").textContent(), "14% power");
    const allocation = page.getByRole("combobox", { name: "Allocation", exact: true });
    await allocation.focus(); await page.keyboard.press("End"); await page.keyboard.press("Enter");
    assert.equal(await page.locator("#deceiverAllocation").inputValue(), "hide-identity");
    await page.waitForFunction(() => window.__systemUI.state.groups.some(g => g.systems?.deceiver?.allocation === "hide-identity"));
    const task = await page.evaluate(() => window.__systemUI.state.groups.find(g => g.systems?.deceiver).systems.deceiver);
    assert.equal(task.concealBands, null); assert.equal(task.projectBands, null);
    assert.equal(await page.locator("#bandSplit").textContent(), "No manual bands");
    assert.equal(await page.locator('#signatureBands button[aria-pressed="true"]').count(), 0);
    const analysis = page.locator('[data-map-overlay="observer"]');
    await analysis.click();
    assert.equal(await analysis.getAttribute("aria-pressed"), "true");
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("own losses and draft shield obstruction stay visible with the intelligence dialog closed", { skip: !chromium }, async t => {
  const dir = path.resolve(".test-work", `incident-browser-${process.pid}`);
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = []; page.on("pageerror", e => errors.push(e.message));
    await page.goto(url + "/system.html");
    const world = S.create(1573);
    for (const side of ["a", "b"]) S.deploy(world, side, S.observe(world, side).plan);
    const o = { ...S.observe(world, "a"), matchId: crypto.randomUUID(), buildId: "incident-fixture" };
    const dead = o.own[0], shielded = o.own.find(s => s.id !== dead.id &&
      s.inventory.some(m => m.type === "laser") && s.inventory.some(m => m.type === "shield"));
    shielded.systems.shield.strategy = "steady";
    for (const m of shielded.inventory.filter(m => m.type === "shield")) m.mission = { ...shielded.systems.shield };
    o.time = 60; o.turn = 1;
    o.turnReport = { startTime: 30, endTime: 60, counts: { "combat-damage": 2 }, ships: {}, notices: [],
      hardwareLoss: dead.inventory.map(m => ({ shipIdAtStart: dead.id, moduleId: m.id, before: m.hp, after: 0, hpLost: m.hp })) };
    dead.alive = false; dead.inventory.forEach(m => { m.hp = 0; });
    o.events = [{ type: "combat-damage", shipId: dead.id, at: 45 }];
    o.contacts.push({ id: "received-local-light", kind: "bearing", receiverId: dead.id, ownerId: dead.id,
      layer: dead.layer, x: dead.x, y: dead.y, receiverX: dead.x, receiverY: dead.y,
      bearing: .25, bearingSigma: .01, receivedAt: 44.5, deliveredAt: 44.85, epoch: 44.5 });
    o.rollout = { requestedDuration: 60, agreedDuration: 30, actualDuration: 30, interrupted: false, shortenedByAgreement: true };
    await page.route("**/api/system/matches/**", route => route.fulfill({ json:
      route.request().url().endsWith("/preview") ? { paths: [], warnings: [] } : o }));
    await page.evaluate(o => {
      const ui = window.__systemUI;
      ui.state.player = { matchId: o.matchId, side: "a", token: "fixture-only" };
      ui.accept(o);
    }, o);
    assert.equal(await page.locator("#error").isVisible(), true);
    assert.match(await page.textContent("#errorMessage"), /a-1: destroyed/);
    assert.match(await page.textContent("#errorMessage"), /no delivered evidence identifies the source/);
    assert.match(await page.textContent("#errorMessage"), /Unassociated passive bearing.*received/);
    assert.match(await page.textContent("#errorMessage"), /persistently obstructs scheduled firing/);
    assert.equal(await page.locator("#evidenceDialog").isVisible(), false);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#error").isVisible(), true);
    const box = await page.locator("#error").boundingBox();
    assert.ok(box.height <= 270 && box.x >= 0 && box.x + box.width <= 1920);
    if (process.env.PLAY_UX_SHOTS) {
      await fs.mkdir(process.env.PLAY_UX_SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.PLAY_UX_SHOTS, "own-losses-planning.png") });
    }
    await page.evaluate(id => {
      const ui = window.__systemUI;
      ui.state.groups = [{ shipIds: [id], systems: { shield: { strategy: "cycle",
        schedule: { period: 2, duty: .5, phase: 0 } } } }];
      ui.render();
    }, shielded.id);
    assert.match(await page.textContent("#errorMessage"), /permits 50%.*partial obstruction/);
    await page.evaluate(id => {
      const ui = window.__systemUI;
      ui.state.groups = [{ shipIds: [id], systems: { shield: { strategy: "sync-open", syncSystem: "laser" } } }];
      ui.render();
    }, shielded.id);
    const text = await page.textContent("#errorMessage");
    assert.doesNotMatch(text, new RegExp(`${shielded.id}: Own shield timing`));
    assert.match(text, /a-1: destroyed/, "Closing the draft warning cannot hide the independent loss warning.");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.shutdown();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("v21 collision controls stage distinct leg and hull edits and retain the loss warning", { skip: !chromium }, async () => {
  const dir = path.resolve(".test-work", `impact-browser-${process.pid}`), server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = []; page.on("pageerror", e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    const world = S.create(1573, 73, { rulesVersion: 21, budget: 25 });
    for (const side of ["a", "b"]) S.deploy(world, side, S.observe(world, side).plan);
    const ship = world.ships[0], star = world.bodies.find(b => b.kind === "star");
    Object.assign(ship, { layer: 0, x: star.radius + 1910, y: 0, vx: -110, vy: 0 });
    const flight = { mode: "sequence", legs: [{ mode: "coast", duration: 5 }, { mode: "coast", duration: 40 },
      { mode: "burn", heading: 0, power: .5, duration: 60 }] };
    S.applyCommands(world, "a", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false });
    const o = { ...S.observe(world, "a"), matchId: crypto.randomUUID(), buildId: "impact-fixture" };
    await page.route("**/api/system/matches/**", async route => {
      if (!route.request().url().endsWith("/preview")) return route.fulfill({ json: o });
      const { command, horizon } = route.request().postDataJSON();
      return route.fulfill({ json: S.preview(world, "a", command, { horizon }) });
    });
    await page.evaluate(o => {
      const ui = window.__systemUI;
      ui.state.player = { matchId: o.matchId, side: "a", token: "fixture-only" };
      ui.accept(o);
      ui.state.layer = 0;
      ui.render();
    }, o);
    await findMapObject(page, ship.id);
    await page.click("#fitSelection");
    await openShipTask(page, "flight");
    await page.locator('#flightLegs [data-leg="2"]').click();
    await page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.standingPreviewing);
    assert.match(await page.locator("#plotNote").textContent(), /forecast stops.*surface impact/i);
    assert.equal(await page.evaluate(() => window.__systemUI.state.markers.some(m => m.kind === "leg-start" && m.index === 2)), false);
    await page.locator('#flightLegs [data-leg="1"]').click();
    await page.evaluate(({ x, y }) => {
      const ui = window.__systemUI;
      Object.assign(ui.state.camera, { x: x - 850, y, radius: 4000 });
      ui.draw();
    }, ship);
    const consent = page.getByRole("button", { name: `Allow impact · ${star.name}` });
    await consent.waitFor({ state: "visible" });
    await consent.focus(); await page.keyboard.press("Space");
    await page.locator('#commitPhase[data-signal="hazard"]').waitFor();
    await page.click("#commitPhase");
    await page.locator("#surfaceLossWarning").waitFor({ state: "visible" });
    assert.match(await page.locator("#surfaceLossWarning").innerText(), /HULL LOSS/);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs.map(l => l.impactBodyId ?? null)),
      [null, star.id, null]);
    assert.equal(await consent.getAttribute("aria-pressed"), "true");
    assert.ok((await consent.boundingBox()).height >= 28);
    if (process.env.PLAY_UX_SHOTS) {
      await fs.mkdir(process.env.PLAY_UX_SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.PLAY_UX_SHOTS, "v21-surface-consent.png") });
    }
    await page.keyboard.press("Escape");
    if (await page.locator("#closePlot").isVisible()) await page.click("#closePlot");
    assert.match(await page.locator("#commitPhase").getAttribute("data-tip"), /HULL LOSS/);
    await openShipTask(page, "flight");
    const hull = page.getByRole("button", { name: "Collision avoidance" });
    await hull.click();
    assert.equal(await hull.getAttribute("aria-pressed"), "false");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].systems.surfaceAvoidance), false);
    await clearMapSelection(page);
    assert.equal(await hull.isVisible(), false);
    assert.match(await page.locator("#commitPhase").getAttribute("data-tip"), /HULL LOSS/);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.shutdown();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("human planner uses private API through design, preview, reload and complete extraction", { skip: !chromium }, async t => {
  const randomBytes = crypto.randomBytes.bind(crypto), placementSeed = Buffer.alloc(4);
  placementSeed.writeUInt32LE(4118713784);
  // Pin the public starting site without altering credentials or runtime physics.
  t.mock.method(crypto, "randomBytes", (...args) => args[0] === 4 && args.length === 1 ?
    Buffer.from(placementSeed) : randomBytes(...args));
  const dir = path.resolve(".test-work", `cbeams-system-browser-${crypto.randomUUID()}`);
  const server = createGameServer({ logDir: dir, liveReplay: true });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(url + "/system.html");
    await page.route("**/api/system/matches", route => route.continue({
      postData: JSON.stringify({ ...route.request().postDataJSON(), seed: 295, relicCount: 1, victoryTarget: 1,
        arrivalScenario: "fold-arrival" }),
    }));
    await page.click("#setupOptions > summary");
    await page.click('[data-open-dialog="scenarioDialog"]');
    await page.selectOption("#opponent", "external"); await page.click("#newMatch");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment");
    assert.match(await page.textContent("#budget"), /125 \/ 125/);
    const deployment = await page.evaluate(() => window.__systemUI.state.view);
    await page.evaluate(plan => { window.__systemUI.state.plan = plan; },
      S.initialPlan("a", deployment.plan.bearing, deployment.arrival));
    await page.locator('[data-vessel="a-1"]').click();
    for (let i = 0; i < 5; i++) {
      await page.locator("[data-vessel]").last().focus();
      await page.locator(".remove").last().click();
    }
    assert.match(await page.textContent("#budget"), /12 \/ 125/);
    // Enter within the public arc along a clear approach to the public starting site.
    await page.click("#vectorReadout");
    await page.fill("#arrival", "305.34408"); await page.fill("#course", "125.34408");
    await page.getByRole("button", { name: "Close vector editor", exact: true }).click();
    const players = await page.evaluate(() => ({ a: window.__systemUI.state.player, b: window.__systemUI.state.opponent }));
    async function call(side, action, body) {
      if (body?.command && ["orders", "validate"].includes(action))
        body = { ...body, command: require("./helpers/ship-orders.cjs").continueUnchanged(await call(side), body.command) };
      const res = await fetch(`${url}/api/system/matches/${players[side].matchId}${action ? "/" + action : ""}`, {
        method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const value = await res.json(); assert.equal(res.status, 200, value.error); return value;
    }
    const own = await call("a"), ownPlan = await page.evaluate(() => window.__systemUI.state.plan);
    const assembled = withBudgetReserve(ownPlan, own);
    assert.equal((await call("a", "validate", { phase: "deployment", plan: assembled })).spent, 125);
    // Fixture-only reserve setup preserves the courier that the real assembly controls just edited.
    await page.evaluate(plan => { window.__systemUI.state.plan = plan; }, assembled);
    await page.locator('[data-vessel="a-1"]').click();
    assert.match(await page.textContent("#budget"), /125 \/ 125/);
    const other = await call("b"); other.plan.ships = other.plan.ships.slice(0, 1);
    await call("b", "deploy", { plan: withBudgetReserve(other.plan, other) });
    await page.locator('#deploy[aria-disabled="false"]').click();
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning");
    const planning = await call("a");
    assert.equal(planning.rules.version, 21);
    assert.equal(planning.publicRelicSites.length, 1);
    assert.equal(planning.publicRelicSites[0].knowledge, "public-starting-site");
    const bodyId = planning.publicRelicSites[0].bodyId;
    await page.reload(); await page.waitForFunction(id =>
      window.__systemUI.state.view?.publicRelicSites.some(site => site.bodyId === id), bodyId);
    await findMapObject(page, "a-1");
    const courier = planning.own.find(h => h.id === "a-1");
    if (courier.layer === 0) {
      await shipOrder(page, "capture-orders");
      await findMapObject(page, bodyId);
    } else {
      const routes = require("../play-state.js").publicRoutes(require("../play-state.js").commander(planning), courier, bodyId).routes;
      await shipOrder(page, "transit-orders");
      await findMapObject(page, routes[0].steps[0].nodeId);
    }
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.ok(await page.locator("#error").isHidden(), await page.textContent("#error"));
    // The uncommanded budget reserve can also have a path while it survives.
    assert.equal(await page.evaluate(id => window.__systemUI.state.paths.filter(p => p.id === id).length,
      planning.own[0].id), 1);
    if (await page.locator("#continueRemaining").getAttribute("aria-disabled") !== "true")
      await page.click("#continueRemaining");
    await page.click("#roll"); await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    await call("b", "orders", { turn: planning.turn, command: { duration: 900, groups: [
      { shipIds: ["b-1", "b-budget-reserve"], flight: { mode: "escape", heading: other.arrival.bearing } },
    ] } });
    let view = await acceptedTurn(() => call("a"), planning.turn + 1);
    let turns = 0, capturedSite = false;
    while (view.phase !== "complete" && turns++ < 150) {
      const own = await call("a"), action = decide(own);
      if (process.env.CIC_DENSITY_SHOTS && !capturedSite && own.own[0].extraction?.active) {
        capturedSite = true;
        await page.reload(); await page.waitForFunction(() => window.__systemUI.state.view?.own[0]?.extraction?.active);
        await findMapObject(page, "a-1"); await page.click("#fitSelection");
        assert.match(await page.textContent("#siteTelemetry"),
          new RegExp(`excavation.*${S.RULES.excavationDwell}.*coupling.*${S.RULES.captureDwell}`));
        assert.ok(await page.evaluate(() => {
          const ui = window.__systemUI, canvas = document.getElementById("map"), r = canvas.getBoundingClientRect();
          const marker = ui.state.markers.find(m => m.id === ui.state.view.own[0].extraction.bodyId);
          return marker && document.elementFromPoint(r.x + marker.x, r.y + marker.y) === canvas;
        }), "selected extraction body remains unobscured by its contextual controls");
        await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, "relic-excavation-desktop.png") });
    await page.click("#fitSelection");

      }
      await call("a", "orders", { turn: own.turn, command: action.command });
      await call("b", "orders", { turn: own.turn, command: { duration: own.mode === "tactical" ? 60 : 900, groups: [] } });
      view = await acceptedTurn(() => call("a"), own.turn + 1);
    }
    assert.equal(view.winner, "a", "capture and extraction should finish from the public starting site");
    const token = await page.evaluate(() => window.CBEAMS_BUILD.token);
    const retained = await acceptedReplay(server, url, players.a.matchId, token, view);
    assert.equal(retained.frame.outcome.winner, "a");
    await page.reload(); await page.waitForFunction(() => window.__systemUI.state.view?.phase === "complete");
    assert.match(await page.textContent("#status"), /YOUR FLEET WINS/);
    assert.equal(await page.locator("#roll").isDisabled(), true);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await server.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("concise warnings, coalesced deferred interrupts, jammer tracking and ranged contact hits", { skip: !chromium }, async () => {
  const dir = path.resolve(".test-work", `ux-fixes-${process.pid}`), server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, w = S.create(1573, 12, { rulesVersion: 21 });
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    const jammer = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "deceiver"));
    const missile = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "warhead")) || w.ships.find(s => s.side === "a" && s.id !== jammer.id);
    Object.assign(jammer, { layer: 0, x: -400, y: 0, vx: 0, vy: 0 });
    Object.assign(missile, { layer: 0, x: -600, y: 200, vx: 0, vy: 0 });
    const o = { ...S.observe(w, "a"), matchId: crypto.randomUUID(), submitted: false };
    const ownerId = o.own.find(s => s.id === jammer.id).contactPictureOwnerId ?? jammer.id;
    o.contacts = [
      { id: "bearing-overlap", ownerId, receiverId: jammer.id, kind: "bearing", layer: 0,
        receiverX: jammer.x, receiverY: jammer.y, bearing: 0, bearingSigma: 0.02, deliveredAt: o.time, epoch: o.time },
      { id: "ranged-target", ownerId, receiverId: jammer.id, kind: "track", layer: 0,
        x: 600, y: 0, vx: 0, vy: 0, positionSigma: 20, deliveredAt: o.time, epoch: o.time },
    ];
    const deferred = Array.from({ length: 6 }, (_, i) => ({ reason: "reachable-contact", shipId: jammer.id, at: 100 + i * 2 }));
    o.rollout = { requestedDuration: 600, agreedDuration: 600, actualDuration: 600, interrupted: true,
      causes: [...deferred, { reason: "new-contact", shipId: missile.id, at: 115 }], deferred };
    const previewWarnings = [
      { code: "CAPTAIN_SAFETY_FORECAST_DEFERRED", message: "Captain diversions not assessed fleet-wide." },
      { code: "PREDICTED_SURFACE_IMPACT", shipId: missile.id, bodyId: o.bodies[0].id,
        message: `The projected trajectory intersects ${o.bodies[0].name}'s surface before completing the plan.`,
        recovery: "A failed gate coasts unless you explicitly set onFailure to a later, previewed fallback leg." },
    ];
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
      { matchId: o.matchId, side: "a", token: "fixture-private", url });
    await page.route(`**/api/system/matches/${o.matchId}**`, route => route.fulfill({ json:
      route.request().url().endsWith("/preview") ? { paths: [], warnings: previewWarnings } : o }));
    await page.goto(url + "/system.html");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    // 1. Coalesced deferred interrupts live in the status disclosure and tooltip, not in the strip.
    const phaseText = await page.textContent("#commitState");
    assert.match(phaseText, /\(×6\)/, "repeated deferred notices coalesce");
    assert.doesNotMatch(phaseText, /deferred to boundary/, "deferred timestamps live in tooltip, not inline");
    assert.match(await page.getAttribute("#commitPhase", "data-tip"), /T\+100 s \(deferred\)/);
    assert.equal((await page.locator("#commitPhase").boundingBox()).height, 30);
    // 2. Concise human #missionNote without raw AI-agent onFailure prose or hull ID prefix.
    await page.locator("canvas").focus();
    await page.keyboard.press("Shift+0");
    await findMapObject(page, missile.id);
    await openShipTask(page, "flight");
    const noteText = await page.textContent("#plotNote");
    assert.doesNotMatch(noteText, /onFailure|Captain diversions not assessed/, "raw agent recovery and fleet caveat stay out of inline #missionNote");
    // 3. Jammer edits draft immediately and supports right-click Jam contact + arc cue menu.
    await findMapObject(page, jammer.id);
    await openShipTask(page, "ew");
    await page.selectOption("#effect", "jam");
    await page.waitForFunction(() => window.__systemUI.state.groups.some(g => g.systems?.deceiver?.effect === "jam"));
    await page.click("#closeSocket");
    // Place the ranged contact at the exact pixel of the bearing cue to verify hit priority + right-click Jam contact.
    const hitPoint = await page.evaluate(() => {
      const ui = window.__systemUI, c = document.getElementById("map"), r = c.getBoundingClientRect();
      ui.state.camera = { x: 100, y: 0, radius: 1400 };
      ui.draw();
      const track = ui.state.markers.find(m => m.id === "ranged-target");
      const bearing = ui.state.markers.find(m => m.id === "bearing-overlap");
      if (bearing && track) { bearing.x = track.x; bearing.y = track.y; }
      return { x: r.left + track.x, y: r.top + track.y };
    });
    await page.mouse.click(hitPoint.x, hitPoint.y, { button: "right" });
    await page.getByRole("menuitem", { name: /Jam contact/i }).click();
    await page.waitForFunction(() => window.__systemUI.state.groups.some(g =>
      g.systems?.deceiver?.effect === "jam" && g.systems?.deceiver?.mode === "track" && g.systems?.deceiver?.targetId === "ranged-target"));
    // The arc's keyboard context menu opens the delivered tracking cues.
    const deceiverHandle = page.locator('#moduleArcHandles [data-system="deceiver"][data-arc-control="heading"]');
    await deceiverHandle.waitFor({ state: "visible" });
    await deceiverHandle.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Track target…" }).press("Enter");
    await page.locator('[role="menu"] [data-context-action="ranged-target"]').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await server.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("inline ship hardware strip, destroyed hull map visuals, incident focus chips and post-reload turn playback", { skip: !chromium }, async () => {
  const dir = path.resolve(".test-work", `cbeams-combat-ux-${crypto.randomUUID()}`);
  const server = createGameServer({ logDir: dir, liveReplay: false });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const w = S.create(4109, 12);
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    const o = { ...S.observe(w, "a"), matchId: crypto.randomUUID(), submitted: false, time: 600, turn: 2,
      turnReport: { startTime: 0, endTime: 600, counts: { "combat-damage": 2, "combat-kill": 1, "combat-fire": 1 }, ships: {}, notices: [], hardwareLoss: [] } };
    const lost = o.own[0], damaged = o.own[1];
    lost.alive = false; lost.layer = 0; lost.x = -1200; lost.y = 400; lost.vx = 4; lost.vy = -1;
    lost.inventory.forEach(m => { m.hp = 0; });
    lost.trail = [{ time: 0, x: -3600, y: 1000, layer: 0 }, { time: 200, x: -2400, y: 700, layer: 0 }, { time: 380, x: -1200, y: 400, layer: 0 }];
    lost.incomingBeams = { groups: [{ bearing: 0.42, bearingSigma: 0.03, receipts: 2, firstAt: 360, lastAt: 380, totalDeliveredPower: 80 }] };
    damaged.layer = 0; damaged.x = 900; damaged.y = -300; damaged.vx = -2; damaged.vy = 2;
    damaged.trail = [{ time: 0, x: 2100, y: -1500, layer: 0 }, { time: 300, x: 1500, y: -900, layer: 0 }, { time: 600, x: 900, y: -300, layer: 0 }];
    damaged.inventory[0].hp = Math.max(1, damaged.inventory[0].maxHp - 4);
    damaged.inventory.push({ id: `${damaged.id}-warhead-0`, type: "warhead", hp: 0, maxHp: 10 });
    damaged.modules.warhead = 0;
    o.events = [
      { type: "combat-light-received", side: "a", shipId: lost.id, at: 360, incidenceBearing: 0.42, incidenceBearingSigma: 0.03 },
      { type: "combat-damage", side: "a", shipId: lost.id, at: 360, moduleId: lost.inventory[0].id, hpLost: 10 },
      { type: "combat-kill", side: "a", shipId: lost.id, at: 380 },
      { type: "combat-damage", side: "a", shipId: damaged.id, at: 420, moduleId: damaged.inventory[0].id, hpLost: 4 },
      { type: "combat-fire", side: "a", shipId: damaged.id, at: 425, contactId: "trk-hostile" },
    ];
    o.turnReport.hardwareLoss = [
      { shipIdAtStart: lost.id, moduleId: lost.inventory[0].id, before: 10, after: 0, hpLost: 10 },
      { shipIdAtStart: damaged.id, moduleId: damaged.inventory[0].id, before: 10, after: 6, hpLost: 4 },
    ];
    o.contacts = [{ id: "trk-hostile", kind: "track", layer: 0, x: 2200, y: 1200, vx: -1, vy: 0,
      epoch: 400, deliveredAt: 410, positionSigma: 12, velocitySigma: 0.2, observations: 12 }];
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
      { matchId: o.matchId, side: "a", token: "fixture-private", url });
    await page.route(`**/api/system/matches/${o.matchId}**`, route => route.fulfill({ json:
      route.request().url().endsWith("/preview") ? { paths: [], warnings: [] } : o }));
    const recorded = [0, 360, 380, 410, 600].map(time => ({ time,
      ships: o.own.map(ship => ship.id === lost.id && time < 380 ?
        { ...ship, alive: true, x: -2200, inventory: ship.inventory.map(m => ({ ...m, hp: m.maxHp })) } : ship),
      contacts: time >= 410 ? o.contacts : [], relic: {}, events: o.events.filter(e => e.at <= time),
    }));
    await page.route(`**/api/system/matches/${o.matchId}/playback`, route => route.fulfill({ json: { status: "ready", side: "a",
      index: { chunks: [{ start: 0, end: 600, count: recorded.length }], capture: { complete: true, gaps: [] } } } }));
    await page.route(`**/api/system/matches/${o.matchId}/playback/chunks/0`, route => route.fulfill({ json: recorded }));
    const captured = page.waitForResponse(r => r.url().endsWith("/playback/chunks/0") && r.ok());
    await page.goto(url + "/system.html");
    await captured;
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    await page.locator("canvas").focus();
    await page.keyboard.press("Shift+0");
    // 1. Native incident focus chips and replay trigger appear inside #error.
    await page.locator("#incidentChips").waitFor({ state: "visible" });
    const lostChip = page.locator(`#incidentChips [data-focus-ship="${lost.id}"]`);
    assert.match(await lostChip.textContent(), /DESTROYED/);
    assert.equal(await page.locator("#incidentChips [data-replay-turn]").isVisible(), true);
    // Destroyed hull is unmistakably labelled on the map.
    assert.equal(await page.evaluate(name => window.__systemUI.state.labelBounds.some(l => l.text.includes(name) && /DESTROYED/.test(l.text)), lost.name), true);
    // 2. Clicking the damaged hull chip selects and focuses it; inline hardware strip shows live/damaged/lost modules including lost warhead.
    await page.locator(`#incidentChips [data-focus-ship="${damaged.id}"]`).click();
    assert.equal(await page.locator("#shipCommandName").textContent(), damaged.name);
    assert.match(await page.locator(`#incidentChips [data-focus-ship="${damaged.id}"]`).textContent(), /−4 HP/);
    if (process.env.PLAY_UX_SHOTS) {
      await fs.mkdir(process.env.PLAY_UX_SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.PLAY_UX_SHOTS, "combat-losses-hardware-1920.png") });
    }
    // 3. Even on a fresh page load (empty in-memory timeHistory), scrubber can rewind into the turn and show combat ticks & playback.
    const minVal = Number(await page.locator("#mapTime").getAttribute("min"));
    assert.equal(minVal, 0, "scrubber supports rewinding to turn start immediately after reload");
    assert.equal(await page.locator("#timePlay").isVisible(), true);
    assert.ok(await page.locator("#timeScrubber .time-ticks .combat").count() >= 1, "combat event ticks render on scrubber");
    await page.locator("#mapTime").fill("361");
    await page.locator("#mapTime").dispatchEvent("input");
    assert.match(await page.textContent("#timeReadout"), /recorded/);
    const mid = await page.evaluate(id => {
      const s = window.__systemUI.state;
      return { aliveAt361: s.timeView.own.find(h => h.id === id)?.alive, contacts: s.timeView.contacts.length };
    }, lost.id);
    assert.equal(mid.aliveAt361, true, "hull is still shown alive before its kill epoch during rewind");
    assert.equal(mid.contacts, 0, "future-delivered contact is excluded before its delivery epoch");
    if (process.env.PLAY_UX_SHOTS) {
      await page.screenshot({ path: path.join(process.env.PLAY_UX_SHOTS, "combat-playback-361-1920.png") });
    }
    // Incident controls belong to live planning, not the historical frame.
    await page.locator("#timeNow").click();
    await page.locator("#incidentChips [data-replay-turn]").click();
    assert.equal(await page.locator("#timePlay").getAttribute("aria-pressed"), "true");
    await page.locator("#timeNow").click();
    assert.equal(await page.evaluate(() => window.__systemUI.state.mapEpoch), null);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await server.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
