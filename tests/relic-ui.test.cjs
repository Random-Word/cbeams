"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const os = require("node:os"), path = require("node:path"), { createGameServer } = require("../game-server.cjs");
const S = require("../system-model.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
test("contextual hull deception preserves flight and capture warnings remain visible", { skip: !chromium }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-relic-ui-")), server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.route("**/api/system/matches", route => route.continue({
      postData: JSON.stringify({ ...route.request().postDataJSON(), relicCount: 1, victoryTarget: 1, arrivalScenario: "legacy-normal" }),
    }));
    await page.locator("#scenarioDialog").waitFor({ state: "visible" }); await page.keyboard.press("Escape");
    await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]'); await page.click("#newMatch");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
    const deployment = await page.evaluate(() => window.__systemUI.state.view);
    const featured = S.initialPlan("a", deployment.plan.bearing, deployment.arrival);
    await page.evaluate(plan => { window.__systemUI.state.plan = plan; },
      require("./helpers/full-budget-reserve.cjs").withBudgetReserve(featured, deployment));
    await page.locator('[data-vessel="a-1"]').click();
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning" && !window.__systemUI.state.busy);
    await page.selectOption("#mapObject", "a-3"); await page.click("#fitSelection");
    await page.click("#systemSettings > summary"); await page.check("#patchSystems");
    await page.selectOption("#effect", "conceal");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    const group = await page.evaluate(() => window.__systemUI.state.groups.find(g => g.shipIds.includes("a-3")));
    assert.equal(group.systems.deceiver.effect, "conceal");
    assert.equal("bodyId" in group.systems.deceiver, false);
    assert.equal("flight" in group, false);
    assert.equal(await page.locator("#error").isHidden(), true);
    if (await page.locator("#systemSettings").evaluate(e => e.open)) await page.click("#systemSettings > summary");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.click("#continueRemaining");
    assert.equal(await page.locator("#roll").isDisabled(), false);
    await page.click("#clearSelection");
    assert.equal(await page.locator(".planner").isVisible(), false);
    await page.evaluate(() => {
      const o = window.__systemUI.state.view;
      o.time = 2400;
      const fix = { kind: "mobile", x: 4000000, y: 1000000, vx: 20, vy: -5, epoch: 0,
        positionSigma: 1000, velocitySigma: 5, projectedPositionSigma: 13000, age: 2400, stale: true };
      o.relic = { ...o.relic, fix, location: { ...fix, source: "delivered-sensor-estimate" }, signalState: "mobile", carriedByOwn: null,
        mobile: { bearings: [], fix, lastReceivedAt: 0, age: 2400, stale: true },
        anchored: { bearings: [], fix: { kind: "body", bodyId: "planet-4-moon-1" }, candidates: [] }, settlement: null };
    });
    await page.evaluate(() => document.querySelector("#clearSelection").click());
    await page.click("#focusRelic");
    assert.match(await page.textContent("#relicSummary"), /STALE.*mobile.*2,400.*13,000/);
    assert.match(await page.textContent("#relicStatus"), /Constant velocity; manoeuvres unknown.*Anchored candidates are separate/);
    assert.ok(await page.evaluate(() => {
      const s = window.__systemUI.state, fix = s.view.relic.location, r = document.querySelector("#map").getBoundingClientRect();
      const scale = Math.min(r.width, r.height) / (2 * s.camera.radius);
      const { x, y } = window.__systemUI.transform().point({ x: fix.x + fix.vx * 2400, y: fix.y + fix.vy * 2400 });
      return x > 30 && x < r.width - 30 && y > 80 && y < r.height - 30;
    }), "focus uses the current constant-velocity estimate, not the stale epoch position or anchored candidate");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.click("#focusRelic");
    if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, "relic-stale-mobile-desktop.png") });
    await page.evaluate(() => {
      const o = window.__systemUI.state.view, s = o.own[0];
      o.relic.carriedByOwn = s.id; o.relic.signalState = "aboard";
      o.relic.location = { kind: "own-carrier", shipId: s.id, x: s.x, y: s.y, vx: s.vx, vy: s.vy, epoch: o.time, positionSigma: 0 };
    });
    await page.evaluate(() => document.querySelector("#clearSelection").click());
    await page.click("#focusRelic");
    assert.match(await page.textContent("#relicStatus"), /Relic aboard a-1/);
    assert.ok(await page.evaluate(() => {
      const s = window.__systemUI.state, ship = s.view.own[0];
      return Math.hypot(s.camera.x - ship.x, s.camera.y - ship.y) < 100000;
    }), "own exact navigation wins over the stale mobile estimate");
    await page.evaluate(() => {
      const r = window.__systemUI.state.view.relic;
      Object.assign(r, { carriedByOwn: null, signalState: "mobile", fix: null, location: null,
        identification: { status: "need-bearings", observations: 0 }, bearings: Array(64).fill({ anchored: true }) });
      r.mobile.fix = null;
      document.querySelector("#clearSelection").click();
    });
    assert.match(await page.textContent("#relicSummary"), /STALE.*MOBILE.*0 bearings.*2,400 s/);
    assert.equal(await page.locator("#focusRelic").isVisible(), true);
    assert.equal(await page.locator("#focusRelic").getAttribute("aria-label"), "Focus public starting sites");
    // The hidden-site comparison uses side-level qualification, including invalidated and absent evidence.
    const fixture = S.create(1573, 12, { relicCount: 1, victoryTarget: 1, rulesVersion: 19, arrivalScenario: "legacy-normal" });
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, fixture.entryBearings[side], fixture.arrival); plan.ships = plan.ships.slice(0, 1);
      S.deploy(fixture, side, plan); fixture.intel[side].fix = { kind: "body", bodyId: fixture.relic.bodyId };
    }
    const place = (w, id) => {
      const body = w.bodies.find(b => b.id === id), p = S.bodyPose(w.bodies, id, w.time);
      for (const s of w.ships) Object.assign(s, { x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy });
    };
    for (const s of fixture.ships) s.flight = { mode: "capture", bodyId: fixture.relic.bodyId };
    fixture.sites[fixture.relic.bodyId] = { excavation: S.RULES.excavationDwell, lastWorkedAt: 0 };
    place(fixture, fixture.relic.bodyId); S.capture(fixture, 0);
    fixture.time = S.RULES.excavationDwell + S.RULES.captureDwell;
    place(fixture, fixture.relic.bodyId); S.capture(fixture, fixture.time);
    const contested = S.clone(fixture.ships[0].extraction);
    fixture.intel.a.candidates = [{ bodyId: fixture.relic.bodyId, status: "inconsistent", updatedAt: fixture.time }];
    S.capture(fixture, 0);
    const invalidated = S.clone(fixture.ships[0].extraction);
    const empty = S.clone(fixture); empty.ships = empty.ships.slice(0, 1);
    empty.relic = { kind: "body", bodyId: empty.bodies.find(b => b.kind === "moon" && b.id !== contested.bodyId).id };
    empty.intel.a = { bearings: [], contacts: [], candidates: [], fix: { kind: "body", bodyId: contested.bodyId } };
    delete empty.ships[0].captureTarget; delete empty.ships[0].extraction;
    empty.time = 0; place(empty, contested.bodyId); S.capture(empty, 0);
    empty.time = S.RULES.excavationDwell + S.RULES.captureDwell;
    place(empty, contested.bodyId); S.capture(empty, empty.time);
    const waiting = S.clone(fixture); waiting.intel.a = { bearings: [], contacts: [], candidates: [], fix: null };
    delete waiting.ships[0].captureTarget; delete waiting.ships[0].extraction; S.capture(waiting, 0);
    const paused = S.clone(waiting);
    paused.intel.a.fix = { kind: "body", bodyId: contested.bodyId };
    delete paused.ships[0].captureTarget;
    paused.ships[0].flight = { mode: "sequence", legs: [{ mode: "capture", bodyId: contested.bodyId, timeout: 9000 }] };
    paused.ships[0].x += 10000; S.capture(paused, 0);
    for (const result of [contested, empty.ships[0].extraction, invalidated, waiting.ships[0].extraction, paused.ships[0].extraction]) {
      await page.evaluate(extraction => {
        const ui = window.__systemUI, o = ui.state.view;
        ui.state.groups = []; ui.state.draftError = null;
        const leg = { mode: "capture", bodyId: extraction.bodyId, timeout: 9000 };
        Object.assign(o.own[0], { extraction, flight: extraction.status === "paused" ? { mode: "sequence", legs: [leg] } : leg,
          captureTarget: { bodyId: extraction.bodyId, status: ["contested", "paused"].includes(extraction.status) ? "committed" : "invalidated" },
          carryingRelic: false });
        o.rollout = { causes: [{ reason: "extraction-state-changed",
          ...(extraction.status === "paused" ? { shipId: o.own[0].id } : {}),
          message: "Your local extractor reports a changed result or operating condition. Read own[].extraction.reason and action." }] };
        if (extraction.status === "paused")
          o.relic.anchored = { ...o.relic.anchored, fix: { kind: "body", bodyId: extraction.bodyId } };
        document.querySelector("#clearSelection").click();
      }, result);
      {
        const size = "desktop";
        assert.equal(await page.locator(".planner").isVisible(), false);
        assert.equal(await page.locator("#extractionAlert").isVisible(), true, JSON.stringify(result));
        const reason = { "awaiting-evidence": "awaiting qualification", paused: "out of position" }[result.status] ||
          result.status.replaceAll("-", " ");
        const warning = await page.textContent("#extractionAlert");
        const primary = result.status === "contested" ? "COUPLING TIED" : `Capture ${reason}`;
        assert.ok(warning.includes(primary), `${result.status}: ${warning}`);
        assert.equal(await page.locator('#extractionAlert [data-capture-ship="a-1"]').count(), 1);
        const interrupted = await page.textContent("#commitPhase");
        assert.ok(interrupted.includes(primary), interrupted);
        assert.ok(interrupted.includes(await page.evaluate(() => window.__systemUI.state.view.own[0].name)));
        assert.ok(interrupted.includes(await page.evaluate(bodyId =>
          window.__systemUI.state.view.bodies.find(b => b.id === bodyId).name, result.bodyId)));
        assert.doesNotMatch(interrupted, /own\[\]|\.(?:reason|action)|Read /);
        assert.ok(await page.evaluate(() => {
          const r = document.querySelector("#extractionAlert").getBoundingClientRect();
          return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
            document.documentElement.scrollWidth <= innerWidth;
        }), "the compact capture warning remains visible without selection or an open editor");
        if (result.status === "paused") await page.locator("#commitPhase button").press("Enter");
        else await page.locator('#extractionAlert [data-capture-ship="a-1"]').click();
        const detail = await page.textContent("#siteTelemetry");
        assert.ok(detail.includes(`Capture ${reason}`));
        if (result.status === "contested") assert.match(detail, /Tied opposing eligible pickups.*waiting alone/);
        else if (result.status === "paused") {
          assert.match(detail, /Altitude .* km \/ ≤160; velocity residual .* km\/s \/ ≤8/);
          assert.match(detail, /Preserve useful approach guidance/);
        }
        else if (result.status === "awaiting-evidence") assert.match(detail, /Inspect survey/);
        else assert.ok(detail.includes(result.action));
        assert.doesNotMatch(await page.textContent("#extractionAlert"), /Est\. extraction|travel .*dig /);
        assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 0);
        if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, `relic-${result.status}-${size}.png`) });
      }

      await page.selectOption("#mapObject", "a-1");
      assert.match(await page.textContent("#siteTelemetry"), /Capture /);
      if (result.status === "contested") assert.match(await page.textContent("#missionNote"), /Low orbit/);
    }
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true });
  }
});
