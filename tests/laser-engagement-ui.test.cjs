"use strict";
const { launch } = require("./helpers/browser.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
test("desktop contextual laser edits require explicit staging and match exact-module/private commands", { skip: !chromium }, async () => {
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
    Object.assign(ship.systems.laser, { mode: "track", targetId: "delivered-enemy" });
    browser = await launch({ chromium });
    {
      const name = "desktop", viewport = { width: 1920, height: 1080 };
      const page = await browser.newPage({ viewport }), errors = [], requests = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
        { matchId: "engagement-fixture", token: "fixture-private", url });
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
      await page.selectOption("#mapObject", ship.id);
      await page.locator("canvas").focus(); await page.keyboard.press("f");
      await page.click("#laserEngagement > summary");
      const pictureOwner = await page.evaluate(id =>
        window.__systemUI.state.view.own.find(s => s.id === id).contactPictureOwnerId, ship.id);
      assert.notEqual(pictureOwner, ship.id, "exercise a standing target from a non-representative bubble member");
      const targetId = id => `fleet:${JSON.stringify([pictureOwner, id])}`;
      assert.equal(await page.inputValue("#laserTarget"), targetId("delivered-enemy"), "load the actual standing local target through its fleet option");
      await page.selectOption("#laserTarget", `fleet:${JSON.stringify([scout.id, "fleet-only"])}`);
      assert.match(await page.textContent("#laserTargetEvidence"), /None yet · standing intent/);
      assert.equal(await page.isDisabled("#stageLaser"), false, "a known fleet contact can be staged before receiver delivery");
      await page.selectOption("#laserTarget", targetId("navigation-only")); await page.selectOption("#laserFirePolicy", "eliminate");
      assert.equal(await page.isDisabled("#stageLaser"), false);
      assert.match(await page.textContent("#laserTargetEvidence"), /waiting:.*weapon-ranging-observations-required/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.selectOption("#laserTarget", targetId("delivered-enemy"));
      await page.selectOption("#laserFirePolicy", "eliminate");
      await page.selectOption("#laserHardware", ship.inventory.find(m => m.type === "laser").id);
      await page.selectOption("#laserTarget", targetId("delivered-enemy")); await page.selectOption("#laserFirePolicy", "eliminate");
      assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 0, "toggling policy/hardware/target issues no draft or standing order");
      assert.match(await page.locator("#stageLaser").getAttribute("title"), /expose.*speculative/);
      assert.doesNotMatch(await page.locator("#stageLaser").getAttribute("title"), /bank|recharge/i);
      await page.locator("#stageLaser").press("Enter");
      await page.waitForFunction(() => !window.__systemUI.state.previewing);
      const groups = await page.evaluate(() => window.__systemUI.state.groups);
      assert.deepEqual(groups, [{ shipIds: [ship.id], moduleMissions: {
        [ship.inventory.find(m => m.type === "laser").id]: { mode: "track", targetId: targetId("delivered-enemy"), firePolicy: "eliminate" } } }]);
      assert.ok(requests.some(c => JSON.stringify(c.groups) === JSON.stringify(groups)));
      assert.equal(ship.systems.laser.firePolicy, "standard", "local previews do not commit");
      assert.equal(await page.inputValue("#laserFirePolicy"), "eliminate", "preview rerender preserves edit state");
      assert.equal(await page.locator("#error").isVisible(), false, await page.textContent("#error"));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: path.join(root, `laser-engagement-${name}.png`) });
      deliverContact(w, { ...enemy, x: 100000 });
      await page.click('#missionToolbar [data-mission="intercept"]');
      await page.click('#interceptProfileButtons [data-profile="least-time"]');
      await page.click("#interceptProfiles > details > summary");
      await page.fill("#interceptHorizon", "1");
      await page.waitForFunction(() => !window.__systemUI.state.previewing &&
        window.__systemUI.state.paths.some(p => p.intercept?.status === "not-found"));
      const note = await page.locator("#missionNote").textContent();
      assert.match(note, /No intercept found within 1 s/);
      assert.match(note, /Current range .* relative speed .* available acceleration/);
      assert.match(note, /No optimal best miss computed/);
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
      { matchId: "stable-fixture", token: "fixture-private", url });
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
    const summary = await page.locator("#laserEngagement > summary").boundingBox();
    await page.mouse.click(summary.x + 20, summary.y + summary.height / 2);
    const rect = sel => page.locator(sel).evaluate(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, bottom: r.bottom }; });
    const select = await rect("#laserTarget-combobox"), panel = await rect(".planner");
    const commit = await rect("#commitStrip");
    assert.ok(panel.bottom <= commit.y, `expanded panel stays above commit: ${JSON.stringify({ panel, commit })}`);
    await page.locator("#laserTarget-combobox").focus();
    // Ordinary map hover and redraws during the edit must not move the focused control.
    await page.mouse.move(canvas.x + 40, canvas.y + 300); await page.mouse.move(canvas.x + 60, canvas.y + 320);
    await page.evaluate(() => window.__systemUI.draw());
    assert.deepEqual(await rect(".planner"), panel);
    assert.equal((await rect("#laserTarget-combobox")).x, select.x);
    // Type-ahead browses the instrument list; Enter makes the explicit choice without staging orders.
    await page.keyboard.type("track-h");
    await page.keyboard.press("Enter");
    const pictureOwner = await page.evaluate(id =>
      window.__systemUI.state.view.own.find(s => s.id === id).contactPictureOwnerId, ship.id);
    assert.equal(await page.inputValue("#laserTarget"), `fleet:${JSON.stringify([pictureOwner, "track-enemy"])}`);
    assert.match(await page.locator("#laserTarget option:checked").textContent(), /^track-enemy · own · age \d[\d,.]* s$/,
      "receiver source and original evidence age remain beside the chosen fleet target");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 0, "choosing a track stages nothing");
    assert.equal(await page.isDisabled("#stageLaser"), false);
    const policy = await page.locator("#laserFirePolicy").boundingBox();
    await page.mouse.move(policy.x + 20, policy.y + 5); await page.mouse.wheel(0, 600);
    await page.waitForFunction(() => { const p = document.querySelector(".planner"); return p.scrollTop + p.clientHeight >= p.scrollHeight - 1; });
    const stage = await page.locator("#stageLaser").boundingBox();
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [stage.x + stage.width / 2, stage.y + stage.height / 2]), "stageLaser",
      "Stage laser mission is reachable by pointer inside the bounded panel");
    // Keyboard focus on Stage, or a pointer-focused disclosure, must also survive same-subject redraws.
    await page.locator("#laserFirePolicy-combobox").focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.id), "laserMaxEvidenceAge");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.id), "stageLaser");
    const focusedStage = await rect("#stageLaser"), scrolledPanel = await rect(".planner");
    await page.evaluate(() => window.__systemUI.draw());
    assert.deepEqual(await rect(".planner"), scrolledPanel); assert.deepEqual(await rect("#stageLaser"), focusedStage);
    // A changed camera point moves the ship on screen; the focused Stage button still does not chase it.
    await page.evaluate(() => { window.__systemUI.state.camera.x += window.__systemUI.state.camera.radius * .2; window.__systemUI.draw(); });
    assert.deepEqual(await rect("#stageLaser"), focusedStage);
    const sensors = page.locator("#laserEngagement ~ details > summary").first();
    await sensors.click();
    await page.waitForFunction(() => document.querySelector("#systemSettings").open &&
      !document.querySelector("#laserEngagement").open);
    await sensors.click();
    await page.waitForFunction(() => !document.querySelector("#systemSettings").open);
    const focusedSummary = await sensors.evaluate(e => e.getBoundingClientRect().y);
    await page.evaluate(() => window.__systemUI.draw());
    assert.equal(await sensors.evaluate(e => e.getBoundingClientRect().y), focusedSummary);
    await page.locator("#laserEngagement > summary").click();
    await page.waitForFunction(() => document.querySelector("#laserEngagement").open);
    assert.equal(await page.getAttribute("#stageLaser", "aria-disabled"), "false",
      await page.getAttribute("#stageLaser", "aria-description"));
    await page.locator("#stageLaser").focus(); await page.keyboard.press("Enter");
    assert.ok(await page.evaluate(() => window.__systemUI.state.groups.length),
      JSON.stringify(await page.evaluate(() => ({ error: document.querySelector("#error").textContent,
        draftError: window.__systemUI.state.draftError, selected: [...window.__systemUI.state.selected],
        active: document.activeElement?.id }))));
    await page.waitForFunction(() => !window.__systemUI.state.previewing && window.__systemUI.state.groups.length);
    const target = `fleet:${JSON.stringify([pictureOwner, "track-enemy"])}`;
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups),
      [{ shipIds: [ship.id], systems: { laser: { mode: "track", targetId: target, firePolicy: "standard" } } }]);
    assert.ok(requests.some(c => c.groups?.[0]?.systems?.laser?.targetId === target));
    assert.equal(ship.systems.laser.targetId ?? null, null, "staging previews only; sealing still commits");
    assert.equal(await page.locator("#error").isVisible(), false, await page.textContent("#error"));
    assert.equal(await page.inputValue("#laserTarget"), target,
      "staging keeps the chosen later contact through fleet-target reconciliation");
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
