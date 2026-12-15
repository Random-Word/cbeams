"use strict";
const { launch, startGameAgainstAutopilot, findMapObject, clearMapSelection, openShipTask } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const os = require("node:os"), path = require("node:path"), { createGameServer } = require("../game-server.cjs");
const S = require("../system-model.js");
const Fleet = require("../fleet-intelligence.js");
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
    await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]');
    await startGameAgainstAutopilot(page, { relicCount: 1, victoryTarget: 1, arrivalScenario: "fold-arrival" });
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
    const deployment = await page.evaluate(() => window.__systemUI.state.view);
    const featured = S.initialPlan("a", deployment.plan.bearing, deployment.arrival);
    await page.evaluate(plan => { window.__systemUI.state.plan = plan; },
      require("./helpers/full-budget-reserve.cjs").withBudgetReserve(featured, deployment));
    await page.locator('[data-vessel="a-1"]').click();
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning" && !window.__systemUI.state.busy);
    await findMapObject(page, "a-3"); await page.click("#fitSelection");
    await openShipTask(page, "ew");
    await page.selectOption("#effect", "conceal");
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    const group = await page.evaluate(() => window.__systemUI.state.groups.find(g => g.shipIds.includes("a-3")));
    assert.equal(group.systems.deceiver.effect, "conceal");
    assert.equal("bodyId" in group.systems.deceiver, false);
    assert.equal("flight" in group, false);
    assert.equal(await page.locator("#error").isHidden(), true);
    await page.click("#closeSocket");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.click("#continueRemaining");
    await page.locator('#roll[aria-disabled="false"]').waitFor({ timeout: 5000 });
    await clearMapSelection(page);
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
    await clearMapSelection(page);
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
    await clearMapSelection(page);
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
    });
    await clearMapSelection(page);
    await page.evaluate(() => window.__systemUI.render());
    assert.match(await page.textContent("#relicSummary"), /STALE.*MOBILE.*0 bearings.*2,400 s/);
    assert.equal(await page.locator("#focusRelic").isVisible(), true);
    assert.equal(await page.locator("#focusRelic").getAttribute("aria-label"), "Focus public starting sites");
    function captureCase(status) {
      const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1, rulesVersion: 21, objectiveVisibility: "hidden-v1" });
      for (const side of ["a", "b"]) {
        const plan = S.initialPlan(side, w.entryBearings[side], w.arrival); plan.ships = plan.ships.slice(0, 1);
        S.deploy(w, side, plan);
      }
      const [own, rival] = w.ships;
      const site = status === "no-relic-found" ? w.bodies.find(b => b.kind === "moon" && b.id !== w.relic.bodyId).id : w.relic.bodyId;
      const place = (ship, altitude = 80) => {
        const body = w.bodies.find(b => b.id === site), p = S.bodyPose(w.bodies, site, w.time);
        Object.assign(ship, { layer: 0, x: p.x + body.radius + altitude, y: p.y, vx: p.vx, vy: p.vy });
      };
      const active = status === "contested" ? [own, rival] : [own];
      for (const ship of active) place(ship, status === "paused" ? 10000 : 80);
      Fleet.settleBubbles(w);
      const qualify = (ship, status) => {
        const survey = Fleet.ensureSurvey(ship);
        (survey.bodyEvidence ||= {})[site] = { bodyId: site, status, epoch: w.time };
      };
      for (const ship of active) {
        if (status !== "awaiting-evidence") qualify(ship, "surveyed");
        const capture = { mode: "capture", bodyId: site };
        S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id],
          flight: status === "paused" ? { mode: "sequence", legs: [{ ...capture, timeout: 9000 }] } : capture }] }, { assess: false });
      }
      if (status === "contested") w.sites[site] = { excavation: S.RULES.excavationDwell, lastWorkedAt: 0 };
      S.capture(w, 0);
      if (["contested", "no-relic-found"].includes(status)) {
        w.time = S.RULES.excavationDwell + S.RULES.captureDwell;
        for (const ship of active) place(ship);
        S.capture(w, w.time);
      } else if (status === "invalidated") {
        w.time = 1; qualify(own, "inconsistent"); S.capture(w, 1);
      }
      assert.equal(own.extraction?.status, status, JSON.stringify(own.extraction));
      const delivered = S.observe(w, "a");
      return { own: delivered.own[0], bodies: delivered.bodies, publicSites: delivered.publicRelicSites || [],
        evidence: Fleet.ensureSurvey(own).bodyEvidence || {} };
    }
    for (const status of ["contested", "no-relic-found", "invalidated", "awaiting-evidence", "paused"]) {
      const data = captureCase(status), result = data.own.extraction;
      await page.evaluate(({ own, bodies, publicSites, evidence }) => {
        const ui = window.__systemUI, o = ui.state.view;
        ui.state.groups = []; ui.state.draftError = null;
        Object.assign(o.own[0], own);
        o.bodies = bodies; o.publicRelicSites = publicSites;
        o.relic.anchored = { ...o.relic.anchored, bodyEvidence: evidence };
        o.rollout = { causes: [{ reason: "extraction-state-changed",
          shipId: own.id,
          message: "Your local extractor reports a changed result or operating condition. Read own[].extraction.reason and action." }] };
      }, data);
      await clearMapSelection(page);
      await page.evaluate(() => window.__systemUI.render());
      {
        const size = "desktop";
        assert.equal(await page.locator(".planner").isVisible(), false);
        assert.equal(await page.locator("#extractionAlert").isVisible(), true, JSON.stringify(result));
        const reason = { "awaiting-evidence": "awaiting qualification", paused: "out of position" }[status] ||
          status.replaceAll("-", " ");
        const warning = await page.textContent("#extractionAlert");
        const primary = result.status === "contested" ? "COUPLING TIED" : `Capture ${reason}`;
        assert.ok(warning.includes(primary), `${result.status}: ${warning}`);
        assert.equal(await page.locator('#extractionAlert [data-capture-ship="a-1"]').count(), 1);
        await page.locator("#commitPhase").click();
        const interrupted = await page.locator("#commitInterrupt").innerText();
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
        if (status === "paused") await page.locator('#commitInterrupt [data-interrupt-ship="a-1"]').press("Enter");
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

      await findMapObject(page, "a-1");
      assert.match(await page.textContent("#siteTelemetry"), /Capture /);
    }
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true });
  }
});
