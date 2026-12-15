"use strict";
const { launch, findMapObject, openShipTask } = require("./helpers/browser.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
test("desktop contextual laser edits draft immediately and match exact-module/private commands", { skip: !chromium }, async () => {
  const root = path.resolve(".test-work/laser-engagement-validation"), logs = path.join(root, `logs-${process.pid}`);
  await fs.mkdir(logs, { recursive: true });
  const server = createGameServer({ logDir: logs }); let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, w = S.create(1573, 12);
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    const ship = w.ships.find(s => s.id === "a-6");
    for (const hull of w.ships.filter(s => s.side === "a"))
      Object.assign(hull, { x: 100, y: 100, vx: 0, vy: 0 });
    const scout = w.ships.find(s => s.id === "a-2");
    Object.assign(scout, { x: 1000000, y: 100, layerSegment: 1 });
    const enemy = { id: "delivered-enemy", ownerId: ship.id, kind: "track", layer: 2, x: 300, y: 100,
      vx: -2, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: 100, velocitySigma: 1, observations: 4,
      estimateReceiverId: ship.id };
    deliverContact(w, enemy);
    deliverContact(w, { ...enemy, id: "navigation-only", observations: undefined });
    deliverContact(w, { ...enemy, id: "fleet-only", ownerId: scout.id, estimateReceiverId: scout.id });
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id],
      systems: { laser: { mode: "track", targetId: "delivered-enemy" } } }] }, { assess: false });
    browser = await launch({ chromium });
    {
      const name = "desktop", viewport = { width: 1920, height: 1080 };
      const page = await browser.newPage({ viewport }), errors = [], requests = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
        { matchId: "engagement-fixture", side: "a", token: "fixture-private", url });
      await page.route("**/api/system/matches/engagement-fixture**", async route => {
        const action = new URL(route.request().url()).pathname.split("/").pop();
        try {
          if (["preview", "validate"].includes(action)) {
            const body = route.request().postDataJSON(); requests.push(body.command);
            const value = action === "preview" ? S.preview(w, "a", body.command, { horizon: body.horizon ?? 30 }) :
              S.validateCommands(w, "a", body.command);
            await route.fulfill({ json: value });
          } else await route.fulfill({ json: { ...S.observe(w, "a"), matchId: "engagement-fixture", submitted: false } });
        } catch (error) { await route.fulfill({ status: 400, json: { error: error.message, code: error.code, issues: error.issues } }); }
      });
      await page.goto(url + "/system.html");
      await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
      assert.equal(await page.locator("#laserEngagement").isVisible(), false);
      await page.locator("canvas").focus(); await page.keyboard.press("2");
      await findMapObject(page, ship.id);
      await page.locator("canvas").focus(); await page.keyboard.press("f");
      await openShipTask(page, "weapons");
      const pictureOwner = await page.evaluate(id =>
        window.__systemUI.state.view.own.find(s => s.id === id).contactPictureOwnerId, ship.id);
      assert.notEqual(pictureOwner, ship.id, "exercise a standing target from a non-representative bubble member");
      const target = page.locator("#shipLaserTarget");
      const choose = async name => {
        await target.click({ button: "right" });
        await page.getByRole("menuitem", { name }).click();
      };
      assert.equal(await target.getAttribute("aria-pressed"), "false");
      assert.match(await target.getAttribute("data-tip"), /^C·1 · Target/, "the grip identifies the standing local target by its map alias");
      await choose(/^C·2\b/);
      assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].systems.laser.targetId),
        `fleet:${JSON.stringify([scout.id, "fleet-only"])}`, "a known fleet contact can be drafted before receiver delivery");
      await choose(/^C·3\b/);
      await page.click("#shipLaserPolicy");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await choose(/^C·1\b/);
      const wholeShip = await page.evaluate(() => window.__systemUI.state.groups);
      await page.selectOption("#laserHardware", ship.inventory.find(m => m.type === "laser").id);
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), wholeShip, "selecting hardware alone does not draft an order");
      await page.fill("#laserMaxEvidenceAge", "20");
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
      const groups = await page.evaluate(() => window.__systemUI.state.groups);
      assert.equal(groups[0].systems.laser.targetId, "delivered-enemy");
      assert.equal(groups[0].moduleMissions[ship.inventory.find(m => m.type === "laser").id].maxEvidenceAge, 20);
      assert.ok(requests.some(c => JSON.stringify(c.groups) === JSON.stringify(groups)));
      assert.equal(ship.systems.laser.firePolicy, "standard", "local previews do not commit");
      assert.equal(await page.locator("#shipLaserPolicy").getAttribute("aria-pressed"), "true", "preview rerender preserves edit state");
      assert.equal(await page.locator("#error").isVisible(), false, await page.textContent("#error"));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: path.join(root, `laser-engagement-${name}.png`) });
      assert.deepEqual(errors, []); await page.close();
    }
    const workbench = await browser.newPage();
    await workbench.goto(require("node:url").pathToFileURL(path.resolve("combat-training.html")).href);
    await workbench.selectOption("#modeSel", "preset");
    await workbench.waitForSelector("#in-laserPower", { state: "attached" });
    for (const key of ["laserCapacity", "laserRecharge"]) assert.equal(await workbench.locator(`#in-${key}`).count(), 0);
    for (const key of ["laserPower", "pulseDuration", "laserCadence"])
      assert.equal(await workbench.locator(`#in-${key}`).count(), 1);
    await workbench.selectOption("#preset", "shield-saturation");
    for (const key of ["shieldCapacity", "shieldRecharge", "shieldCooldown"])
      assert.equal(await workbench.locator(`#in-${key}`).count(), 1);
    await workbench.close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(logs, { recursive: true, force: true });
  }
});
test("1920x1080 contextual laser panel stays above the commit strip and does not move while its target is edited", { skip: !chromium }, async () => {
  const root = path.resolve(".test-work/laser-engagement-validation"), logs = path.join(root, `logs-stable-${process.pid}`);
  await fs.mkdir(logs, { recursive: true });
  const server = createGameServer({ logDir: logs }); let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, w = S.create(1573, 12);
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    const ship = w.ships.find(s => s.id === "a-6");
    Object.assign(ship, { x: 100, y: 100, vx: 0, vy: 0 });
    ["track-older", "track-enemy"].forEach((id, i) => deliverContact(w, { id, ownerId: ship.id, kind: "track", layer: 2,
      x: 300 + i * 50, y: 100, vx: -2, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: 100, velocitySigma: 1,
      observations: 4, estimateReceiverId: ship.id }));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [], requests = [];
    let reads = 0; const sealed = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
      { matchId: "stable-fixture", side: "a", token: "fixture-private", url });
    await page.route("**/api/system/matches/stable-fixture**", async route => {
      const action = new URL(route.request().url()).pathname.split("/").pop();
      try {
        if (["preview", "validate"].includes(action)) {
          const body = route.request().postDataJSON(); requests.push(body.command);
          await route.fulfill({ json: action === "preview" ? S.preview(w, "a", body.command, { horizon: body.horizon ?? 30 }) :
            S.validateCommands(w, "a", body.command) });
        } else if (action === "orders") {
          const body = route.request().postDataJSON(); S.validateCommands(w, "a", body.command); sealed.push(body.command);
          await route.fulfill({ json: { ...S.observe(w, "a"), matchId: "stable-fixture", submitted: true } });
        } else { reads++; await route.fulfill({ json: { ...S.observe(w, "a"), matchId: "stable-fixture", submitted: sealed.length > 0 } }); }
      } catch (error) { await route.fulfill({ status: 400, json: { error: error.message, code: error.code, issues: error.issues } }); }
    });
    await page.goto(url + "/system.html");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning");
    await page.locator("canvas").focus(); await page.keyboard.press("2");
    const marker = await page.evaluate(id => window.__systemUI.state.markers.find(m => m.kind === "ship" && m.id === id), ship.id);
    const canvas = await page.locator("canvas").boundingBox();
    await page.mouse.click(canvas.x + marker.x, canvas.y + marker.y);
    await openShipTask(page, "weapons");
    const rect = sel => page.locator(sel).evaluate(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, bottom: r.bottom }; });
    const select = await rect("#laserMaxEvidenceAge"), panel = await rect("#planning");
    const commit = await rect("#commitStrip");
    assert.ok(panel.bottom <= commit.y, `expanded panel stays above commit: ${JSON.stringify({ panel, commit })}`);
    await page.locator("#laserMaxEvidenceAge").focus();
    // Ordinary map hover and redraws during the edit must not move the focused control.
    await page.mouse.move(canvas.x + 40, canvas.y + 300); await page.mouse.move(canvas.x + 60, canvas.y + 320);
    await page.evaluate(() => window.__systemUI.draw());
    assert.deepEqual(await rect("#planning"), panel);
    assert.deepEqual(await rect("#laserMaxEvidenceAge"), select);
    await page.evaluate(() => { window.__systemUI.state.camera.x += window.__systemUI.state.camera.radius * .2; window.__systemUI.draw(); });
    assert.deepEqual(await rect("#laserMaxEvidenceAge"), select, "focused precision remains stable across camera changes");
    await page.locator("#shipLaserTarget").press("Shift+F10");
    await page.getByRole("menuitem", { name: /^C·1\b/ }).press("Enter");
    const tip = () => page.locator("#shipLaserTarget").getAttribute("data-tip");
    assert.match(await tip(), /^C·1 · Target/);
    assert.doesNotMatch(await tip(), /age|% hit|track-enemy/i);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 1, "choosing a track updates the draft");
    await openShipTask(page, "sensor");
    await openShipTask(page, "weapons");
    assert.equal(await page.locator("#planning [data-socket-panel]:visible").count(), 1);
    assert.ok(await page.evaluate(() => window.__systemUI.state.groups.length),
      JSON.stringify(await page.evaluate(() => ({ error: document.querySelector("#error").textContent,
        draftError: window.__systemUI.state.draftError, selected: [...window.__systemUI.state.selected],
        active: document.activeElement?.id }))));
    await page.waitForFunction(() => !window.__systemUI.state.previewing && window.__systemUI.state.groups.length);
    const target = "track-enemy";
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups),
      [{ shipIds: [ship.id], systems: { laser: { mode: "track", targetId: target, targetIds: null } } }]);
    assert.ok(requests.some(c => c.groups?.[0]?.systems?.laser?.targetId === target));
    assert.equal(ship.systems.laser.targetId ?? null, null, "staging previews only; sealing still commits");
    assert.equal(await page.locator("#error").isVisible(), false, await page.textContent("#error"));
    assert.match(await tip(), /^C·1 · Target/,
      "staging keeps the chosen contact through fleet-target reconciliation");
    await page.screenshot({ path: path.join(root, "laser-engagement-stable-1920.png") });
    await page.locator("#continueRemaining").click();
    await page.waitForFunction(() => !window.__systemUI.state.previewing &&
      document.querySelector("#roll").getAttribute("aria-disabled") !== "true");
    const seal = await page.locator("#roll").boundingBox();
    await page.mouse.click(seal.x + seal.width / 2, seal.y + seal.height / 2);
    await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    assert.equal(sealed.length, 1, "only the explicit Seal action submits");
    const group = sealed[0].groups.find(g => g.shipIds.includes(ship.id));
    assert.equal(group.systems.laser.targetId, target);
    assert.equal(group.flight, undefined, "a systems-only laser edit leaves the standing flight and its clocks untouched");
    assert.ok(reads >= 1); assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(logs, { recursive: true, force: true });
  }
});
