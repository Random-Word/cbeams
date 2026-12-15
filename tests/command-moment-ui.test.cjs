"use strict";
const { launch, findMapObject, shipOrder } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), { randomUUID } = require("node:crypto");
const { createGameServer } = require("../game-server.cjs");
const { createContext } = require("./ux/helpers.cjs"), { openMatch, deploy, selectShip } = require("./ux/scenarios/common.cjs");
const fontRoute = require("./ux/font-route.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

test("command moment presents commitment, objectives and private map affordances", { skip: !chromium, timeout: 120000 }, async t => {
  const dir = path.resolve(".validation-tmp", `command-${randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    await page.route("**/fonts/*.woff2", fontRoute);
    page.on("pageerror", e => errors.push(e.message));
    const c = createContext(page, url, dir, "command", { slow: 10 }); c.url = url;
    const phaseFits = async () => {
      if (await page.evaluate(() => window.__systemUI.state.view.phase === "complete")) {
        assert.equal(await page.locator("#commitStrip").isVisible(), false);
        assert.equal(await page.locator("#status").isVisible(), true);
        return;
      }
      const geometry = await page.locator("#commitPhase").evaluate(el => {
        const action = document.querySelector(document.body.dataset.phase === "deployment" ? "#deploy" : "#roll");
        const phase = el.getBoundingClientRect(), button = action.getBoundingClientRect();
        return { phase: el.textContent, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
          right: phase.right, bottom: phase.bottom, actionLeft: button.left, actionTop: button.top };
      });
      assert.ok(geometry.clientWidth > 0 && geometry.scrollWidth <= geometry.clientWidth, JSON.stringify(geometry));
      assert.ok(geometry.right <= geometry.actionLeft || geometry.bottom <= geometry.actionTop,
        `phase cannot overlap the primary action: ${JSON.stringify(geometry)}`);
    };
    const measurements = [], shot = async name => {
      if (!process.env.COMMAND_SHOTS) return;
      await fs.mkdir(process.env.COMMAND_SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.COMMAND_SHOTS, `${name}.png`) });
      measurements.push(await page.evaluate(name => {
        const rect = e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
        return { name, viewport: { width: innerWidth, height: innerHeight },
          instruments: [...document.querySelectorAll(".planner,#commitStrip,#turnReview,#objectiveScore,#shipSites,#layerSites")].filter(e => e.getClientRects().length).map(e => ({ id: e.id || "planner", ...rect(e) })),
          slots: [...document.querySelectorAll("#shipCommandStrip > button")].map(e => ({ id: e.id, ...rect(e) })),
          toolbar: rect(document.querySelector("#shipCommandStrip")), overflow: document.documentElement.scrollWidth - innerWidth,
          phase: { label: document.querySelector("#commitState").textContent,
            scrollWidth: document.querySelector("#commitPhase").scrollWidth, clientWidth: document.querySelector("#commitPhase").clientWidth } };
      }, name));
      await fs.writeFile(path.join(process.env.COMMAND_SHOTS, "measurements.json"), JSON.stringify(measurements, null, 2));
    };
    await openMatch(c);
    assert.equal(await page.textContent("#commitState"), "DEPLOYMENT");
    assert.equal(await page.locator("#commitStrip").isVisible(), false);
    await deploy(c); await selectShip(c);
    await t.test("both public-site lists inspect L0 without changing orders, and cancelling a route restores the selected view", async () => {
      const snapshot = () => page.evaluate(() => {
        const { state } = window.__systemUI;
        return { camera: state.camera, layer: state.layer, picked: state.picked, selected: [...state.selected],
          groups: state.groups, continued: state.continued, held: state.held };
      });
      const initial = await snapshot();
      assert.equal(initial.layer, 2);
      assert.match(await page.innerText("#shipDisposition"), /Coast.*Awaiting orders/s);
      const button = page.locator("#shipSites");
      const ship = await c.mapPoint(initial.selected[0]);
      const sitesBox = await button.boundingBox(), strip = await page.locator("#shipCommandStrip").boundingBox();
      assert.ok(sitesBox.height >= 28 && Math.abs(sitesBox.y + sitesBox.height - strip.y) <= 10);
      assert.ok(ship.x < sitesBox.x || ship.x > sitesBox.x + sitesBox.width ||
        ship.y < sitesBox.y || ship.y > sitesBox.y + sitesBox.height);
      const sites = await page.evaluate(() => window.__systemUI.state.view.publicRelicSites.map(site => site.bodyId));
      await shot("public-sites");
      await button.click();
      assert.equal(await page.getByRole("menuitem").count(), sites.length);
      await shot("public-list");
      await page.keyboard.press("Enter");
      assert.equal((await snapshot()).layer, 0);
      await shot("public-body");
      await page.keyboard.press("p");
      await page.locator("#courseOptions label").first().waitFor({ timeout: 5000 });
      assert.deepEqual((await snapshot()).groups, initial.groups);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => window.__systemUI.state.layer === 2, null, { timeout: 3000 });
      assert.deepEqual(await snapshot(), initial);
      assert.ok(await button.evaluate(el => el === document.activeElement));
      await page.locator("#layerSites").press("Enter");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      assert.equal((await snapshot()).picked, sites[1]);
      await page.keyboard.press("Escape");
      assert.deepEqual(await snapshot(), initial);
      await page.click("#shipOrders");
      await page.click('[data-context-action="public-sites"]');
      await page.keyboard.press("Escape");
      assert.deepEqual(await snapshot(), initial);
      await page.evaluate(() => {
        const ui = window.__systemUI, ship = ui.state.view.own.find(s => ui.state.selected.has(s.id));
        window.__drives = ship.modules.drive; ship.modules.drive = 0; ui.render();
      });
      await button.press("Enter");
      await page.keyboard.press("Enter");
      const blocked = page.locator('[data-context-action="plot-route"]');
      assert.equal(await blocked.getAttribute("aria-disabled"), "true");
      assert.match(await blocked.getAttribute("aria-description"), /no drive/);
      await page.keyboard.press("Enter");
      assert.equal(await page.isVisible("#siteCourse"), false);
      await page.keyboard.press("Escape");
      assert.deepEqual(await snapshot(), initial);
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.view.own.find(s => ui.state.selected.has(s.id)).modules.drive = window.__drives;
        window.__visibility = ui.state.view.rules.objectiveVisibility;
        ui.state.view.rules.objectiveVisibility = "hidden";
        ui.render();
      });
      assert.equal(await page.locator(".public-sites:visible").count(), 0);
      await page.click("#shipOrders");
      assert.equal(await page.locator('[data-context-action="public-sites"]').count(), 0);
      await page.keyboard.press("Escape");
      await page.evaluate(() => {
        const ui = window.__systemUI; ui.state.view.rules.objectiveVisibility = window.__visibility; ui.render();
      });
    });
    await t.test("fixed command slots preserve positions and focusable unavailable reasons", async () => {
      const geometry = () => page.locator("#shipCommandStrip > button").evaluateAll(es => es.map(e => {
        const r = e.getBoundingClientRect(), parent = e.parentElement.getBoundingClientRect();
        return [e.id, r.x - parent.x, r.y - parent.y];
      }));
      const before = await geometry(), drafts = await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
      const action = async id => {
        await page.click("#shipOrders");
        const item = page.locator(`[data-context-action="${id}"]`);
        await item.focus();
        return item;
      };
      assert.match(await (await action("capture-orders")).getAttribute("aria-description"), /requires layer 0/);
      await shot("verbs-L2-tooltip");
      await page.keyboard.press("Escape");
      await page.evaluate(() => {
        const ui = window.__systemUI; window.__commandOwn = structuredClone(ui.state.view.own);
        ui.state.layer = 1; ui.state.view.own.find(s => ui.state.selected.has(s.id)).layer = 1; ui.render();
      });
      assert.deepEqual(await geometry(), before);
      const capture = await action("capture-orders");
      assert.match(await capture.getAttribute("aria-description"), /requires layer 0/);
      await shot("verbs-L1-unavailable");
      await capture.press("Enter");
      await page.keyboard.press("Escape");
      await page.evaluate(() => {
        const ui = window.__systemUI; ui.state.view.own = window.__commandOwn; ui.state.layer = 2; ui.render();
      });
      assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.groups)), drafts);
      await page.evaluate(() => {
        const ui = window.__systemUI; window.__commandOwn = structuredClone(ui.state.view.own);
        ui.state.layer = 0;
        const s = ui.state.view.own.find(s => ui.state.selected.has(s.id));
        s.layer = 0; s.modules.capture = 0; s.modules.drive = 0; s.carryingRelic = true;
        ui.render();
      });
      assert.deepEqual(await geometry(), before);
      const reasons = await (await action("crash-translate")).getAttribute("aria-description");
      assert.match(reasons, /operational drive/i); assert.match(reasons, /carriers cannot translate/i);
      await shot("verbs-L0-unavailable");
      await page.keyboard.press("Escape");
      const h = await page.locator("#shipCommandStrip").boundingBox();
      assert.ok(h.height <= 72, `command strip with hardware occupied ${h.height}px`);
      await page.evaluate(() => {
        const ui = window.__systemUI; ui.state.view.own = window.__commandOwn; ui.state.layer = 2; ui.render();
      });
      await page.focus("#map");
    });
    await t.test("End Turn keeps a stable label and describes standing or changed orders", async () => {
      assert.equal(await page.textContent("#roll"), "End Turn");
      assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "true");
      assert.match(await page.locator("#roll").getAttribute("data-tip"), /Ships awaiting orders/);
      const standing = await page.evaluate(() => window.__systemUI.state.view.own.map(s => s.flight));
      await page.click("#continueRemaining");
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.view.own.map(s => s.flight)), standing);
      await page.locator('#roll[aria-disabled="false"]').waitFor({ state: "visible", timeout: 5000 });
      assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "false");
      const continued = await page.locator("#roll").getAttribute("data-tip");
      assert.match(continued, /Revised: 0 · Continued: [1-9]/);
      assert.match(continued, /Planning status/);
      await page.locator("#commitPhase").press("Enter");
      const ids = await page.evaluate(() => window.__systemUI.changedOrders().map(c => c.id));
      const details = await page.locator("#commitOrders").innerText();
      for (const id of ids) assert.ok(!continued.includes(id) && details.includes(`(${id}) · Continue`));
      await page.keyboard.press("Escape");
      await page.click("#clearOrders");
      await shipOrder(page, "add-burn"); await c.ready();
      assert.equal(await page.textContent("#roll"), "End Turn");
      assert.equal(await page.locator("#roll").getAttribute("aria-label"), "End Turn · 1 order");
      const name = await page.evaluate(() => window.__systemUI.state.view.own[0].name);
      assert.match(await page.locator("#roll").getAttribute("data-tip"), new RegExp(name));
      assert.match(await page.locator("#roll").getAttribute("data-tip"), /Plot flight sequence/);
      await page.hover("#roll");
      await page.locator("#instrument-tip").getByText(/Plot flight sequence/).waitFor();
      assert.ok(await page.evaluate(() => {
        const tip = document.querySelector("#instrument-tip").getBoundingClientRect(), action = document.querySelector("#roll").getBoundingClientRect();
        const clear = [...document.querySelectorAll("#objectiveScore,#scale,#turnReview")].every(e => {
          const r = e.getBoundingClientRect();
          return tip.right <= r.left || tip.left >= r.right || tip.bottom + 8 <= r.top || tip.top >= r.bottom + 8;
        });
        return clear && tip.bottom < action.top && Math.abs(tip.right - action.right) <= 1;
      }), "changed-ship tooltip must anchor above Seal and clear both score and scale");
      await phaseFits();
      await shot("commit-changes-hover");
      const review = page.locator("#turnReview");
      assert.match(await review.innerText(), /Burn · 60 s/);
      assert.match(await review.innerText(), /13 need a decision/);
      assert.match(await review.innerText(), /15 min/);
      const staged = await page.evaluate(() => window.__systemUI.state.groups);
      await review.getByRole("button", { name: "Continue remaining" }).click();
      assert.match(await review.innerText(), /14 ready/);
      assert.match(await review.innerText(), /13 continue standing orders/);
      assert.equal(await page.evaluate(() => window.__systemUI.state.view.submitted), false);
      await shot("commit-continued");
      await review.getByRole("button", { name: "Undo continue" }).press("Enter");
      await c.ready();
      assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), staged);
      assert.match(await review.innerText(), /13 awaiting/);
      assert.ok(await page.evaluate(() => window.__systemUI.state.layerDrawing.paths.some(p => p.state === "draft" && p.dash.length)));
      const count = await page.evaluate(() => {
        const ui = window.__systemUI, groups = ui.state.groups;
        ui.state.groups = [...groups, ...groups, { shipIds: [ui.state.view.own[1].id], systems: { sensor: { active: true } } }];
        ui.render();
        const roll = document.querySelector("#roll"), value = [roll.textContent, roll.dataset.tip];
        ui.state.groups = groups; ui.render(); return value;
      });
      assert.equal(count[0], "End Turn"); assert.match(count[1], /2 orders/); assert.match(count[1], /Systems/);
      const glyphs = await page.locator("#undoTarget svg path,#clearOrders svg path").evaluateAll(es => es.map(e => e.getAttribute("d")));
      assert.equal(glyphs.length, 2); assert.notEqual(glyphs[0], glyphs[1]);
    });
    await t.test("pending and blocked seal stays focusable with every reason and never sends a mutation", async () => {
      await page.evaluate(() => {
        const ui = window.__systemUI; ui.state.previewing = true;
        ui.state.routeFailures = new Map([[ui.state.view.own[0].id, { code: "STRIKE_INTERCEPT_FAILED", message: "Intercept would miss." }]]);
        ui.render();
      });
      await page.focus("#roll");
      const tip = await page.textContent("#instrument-tip");
      assert.match(tip, /still computing/); assert.match(tip, /Intercept would miss/);
      assert.match(await page.innerText("#turnReview"), /Pathfinder Lead.*Intercept would miss/s);
      await shot("commit-blocked");
      let sent = 0;
      const count = request => { if (/\/orders$/.test(request.url())) sent++; };
      page.on("request", count);
      await page.locator("#roll").press("Enter");
      assert.equal(sent, 0); page.off("request", count);
      await page.evaluate(() => {
        const ui = window.__systemUI; ui.state.previewing = false;
        ui.state.routeFailures.clear(); ui.render();
      });
    });
    await t.test("successful seal confirms once then waits with solid paths and ship-local locks", async () => {
      const visibleMissions = page.locator("#shipCommandStrip > button:visible");
      const preSeal = await visibleMissions.count();
      const remaining = page.locator("#continueRemaining");
      if (await remaining.getAttribute("aria-disabled") !== "true") await remaining.click();
      await page.click("#roll");
      await page.waitForFunction(() => window.__systemUI.state.view.submitted);
      assert.equal(await page.locator("#commitStrip").evaluate(e => e.classList.contains("seal-confirmation")), true);
      await phaseFits();
      await page.mouse.move(1000, 500);
      await page.waitForTimeout(90); await shot("seal-confirmation");
      await page.waitForFunction(() => !window.__systemUI.state.sealPulse);
      assert.equal(await page.textContent("#commitState"), "WAITING FOR OPPONENT");
      assert.equal(await page.locator("#commitPhase").getAttribute("data-tip"), "WAITING FOR OPPONENT");
      await phaseFits();
      assert.ok(await page.evaluate(() => window.__systemUI.state.layerDrawing.paths.every(p => p.state === "sealed" && !p.dash.length)));
      assert.ok(await page.evaluate(() => window.__systemUI.state.markers.some(m => m.kind === "sealed-lock")));
      assert.equal(await visibleMissions.count(), preSeal);
      assert.equal(await page.locator("#shipOrders").getAttribute("aria-disabled"), "true");
      assert.match(await page.innerText("#turnReview"), /14 sealed/);
      await page.mouse.move(1000, 500); await shot("sealed-paths"); await shot("waiting");
      await page.reload();
      await page.waitForFunction(() => window.__systemUI.state.view?.submitted && window.__systemUI.state.standingPaths.length && !window.__systemUI.state.busy);
      assert.equal(await page.textContent("#commitState"), "WAITING FOR OPPONENT");
      await phaseFits();
      assert.match(await page.locator("#roll").getAttribute("data-tip"), /Plot flight sequence/);
      await findMapObject(page, "a-1");
      assert.equal(await page.locator("#shipCommandState").getAttribute("aria-label"), "Sealed orders");
      assert.ok(await page.evaluate(() => window.__systemUI.state.layerDrawing.paths.every(p => p.state === "sealed" && !p.dash.length)));
      assert.equal(await page.locator("#commitStrip").evaluate(e => e.classList.contains("seal-confirmation")), false, "reload does not replay confirmation");
    });
    await t.test("phase reasons remain visible and reduced motion never schedules a confirmation", async () => {
      await page.evaluate(() => {
        const ui = window.__systemUI; window.__commandBoundary = structuredClone(ui.state.view);
        ui.state.refreshing = true;
        ui.state.view.saved = false; ui.render();
      });
      assert.match(await page.innerText("#turnReview"), /Save pending/);
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.view.transitionFailure = { cause: "SAVE_FAILED", message: "Save failed", operatorPaused: true };
        ui.render();
      });
      assert.equal(await page.isVisible("#turnReview"), false);
      assert.match(await page.innerText("#saveRecovery"), /Last durable turn restored.*operator/);
      assert.equal(await page.getAttribute("#roll", "aria-disabled"), "true");
      await shot("commit-save-failed");
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.view.saved = true; delete ui.state.view.transitionFailure;
        ui.state.view.submitted = false; ui.state.view.resolving = false; ui.state.view.rollout = null; ui.state.view.turn = 3; ui.render();
      });
      assert.equal(await page.textContent("#commitState"), "PLANNING · T3");
      await phaseFits(); await page.focus("#commitPhase");
      assert.match(await page.textContent("#instrument-tip"), /PLANNING · T3/);
      await shot("planning-phase-tooltip");
      await page.evaluate(() => { const ui = window.__systemUI; ui.state.view.turn = 4; ui.render(); });
      assert.match(await page.textContent("#instrument-tip"), /PLANNING · T4/);
      assert.equal(await page.locator("#commitPhase").getAttribute("aria-describedby"), "instrument-tip");
      await page.focus("#map");
      assert.equal(await page.locator("#commitPhase").getAttribute("aria-describedby"), null);
      await page.evaluate(() => {
        const ui = window.__systemUI; ui.state.view.rollout = { causes: [{ reason: "flight-plan-failed", message: "Flight stopped." }] };
        ui.render();
      });
      assert.equal(await page.textContent("#commitState"), "INTERRUPTED · flight stopped");
      await phaseFits(); await shot("interrupted");
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.view.rollout.causes = Array.from({ length: 64 }, () => ({ reason: "flight-plan-failed" })); ui.render();
      });
      assert.equal(await page.textContent("#commitState"), "INTERRUPTED · flight stopped", "shared fleet-wide causes do not expand the commitment bar");
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.view.rollout.causes = [{ reason: "flight-plan-failed" }, { reason: "relic-fix" },
          { reason: "beacon-state-changed" }, { reason: "own_" + "condition_".repeat(60) }]; ui.render();
      });
      await phaseFits();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.evaluate(() => { const ui = window.__systemUI; ui.state.view.submitted = true; ui.confirmSeal(); });
      assert.equal(await page.evaluate(() => window.__systemUI.state.sealPulse), null);
      assert.equal(await page.locator("#commitStrip").evaluate(e => e.classList.contains("seal-confirmation")), false);
      await page.evaluate(() => { const ui = window.__systemUI; ui.state.view.resolving = true; ui.render(); });
      assert.equal(await page.textContent("#commitState"), "RESOLVING");
      await phaseFits(); await shot("resolving");
      await page.evaluate(() => {
        const ui = window.__systemUI; Object.assign(ui.state.view, { phase: "complete", submitted: false, resolving: false }); ui.render();
      });
      assert.equal(await page.textContent("#commitState"), "COMPLETE");
      await phaseFits(); await shot("complete");
      await page.evaluate(() => {
        const ui = window.__systemUI; ui.state.view = structuredClone(window.__commandBoundary);
        ui.state.view.submitted = false; ui.state.groups = []; ui.state.paths = []; ui.render();
      });
    });
    await t.test("human interruption and resolution summaries never forward machine field paths", async () => {
      await page.evaluate(() => {
        const ui = window.__systemUI, o = structuredClone(ui.state.view);
        window.__humanBoundary = structuredClone(o);
        o.time += 1;
        o.rollout = { requestedDuration: 120, agreedDuration: 120, executedDuration: 1, causes: [
          { reason: "own-translation", message: "Your vessel translated. Read own[].layer and events." },
          { reason: "translation-failed", message: "Read own[].translationFailure and replan." },
          { reason: "relic-scored", message: "Read objectives.score; the first extraction is not victory." },
          { reason: "unknown-cause", message: "Read own[].extraction.reason and action." },
        ] };
        ui.accept(o);
      });
      for (const selector of ["#commitState", "#resolutionNote"]) {
        const summary = await page.textContent(selector);
        assert.match(summary, /vessel translated.*translation failed.*relic extracted.*new decision point/);
        assert.doesNotMatch(summary, /own\[\]|objectives\.|\.reason|Read /);
      }
      await phaseFits();
      await page.evaluate(() => {
        const ui = window.__systemUI; ui.state.view = window.__humanBoundary; ui.state.lastResolution = ""; ui.render();
      });
    });
    await t.test("objective score is relative to own side and own known active work alone produces arcs", async () => {
      await page.evaluate(() => {
        const ui = window.__systemUI; ui.state.view.objectives = { total: 3, target: 2, score: { a: 1, b: 0 } }; ui.render();
      });
      assert.match(await page.textContent("#objectiveScore"), /Extracted 1 \/ 2 · Opp 0/);
      await phaseFits(); await shot("objective-readout");
      await page.evaluate(() => {
        const ui = window.__systemUI; ui.state.view.side = "b"; ui.render();
      });
      assert.match(await page.textContent("#objectiveScore"), /Extracted 0 \/ 2 · Opp 1/);
      await page.evaluate(() => {
        const ui = window.__systemUI, s = ui.state.view.own[0], b = ui.state.view.bodies.find(b => b.kind === "planet");
        ui.state.view.side = "a"; ui.state.layer = 0; ui.state.selected.clear();
        ui.state.camera = { x: b.x, y: b.y, radius: b.radius * 4 };
        s.layer = 0; s.x = b.x + b.radius + 80; s.y = b.y;
        s.extraction = { active: true, status: "working", bodyId: b.id, excavation: 3600, coupling: 0 };
        ui.render();
      });
      assert.equal(await page.locator(".capture-arc").count(), 1);
      await page.locator(".capture-arc").focus();
      assert.match(await page.textContent("#instrument-tip"), /remaining if uninterrupted/);
      await shot("capture-progress-observation-fixture");
      await page.evaluate(() => { const ui = window.__systemUI; ui.state.view.own[0].extraction.active = false; ui.draw(); });
      assert.equal(await page.locator(".capture-arc").count(), 0);
      await page.evaluate(() => {
        const ui = window.__systemUI, ship = ui.state.view.own[0], module = ship.inventory.find(m => m.type === "capture");
        module.captureState = { flight: { mode: "capture", bodyId: ship.extraction.bodyId }, extraction: { ...ship.extraction, active: true } };
        ui.draw();
      });
      assert.equal(await page.locator(".capture-arc").count(), 1, "retasked capture-module work also stays on the map");
    });
    await t.test("edge chevrons use only delivered enemy contacts and centre by click/key without zoom or selection", async () => {
      await page.evaluate(() => {
        const ui = window.__systemUI, o = ui.state.view; ui.state.layer = 2; ui.state.camera = { x: 0, y: 0, radius: 10000 };
        const c = (id, x, y, patch = {}) => ({ id, x, y, layer: 2, kind: "track", ownerId: o.own[0].id,
          measurementEpoch: o.time - 240, deliveredAt: o.time - 240, positionSigma: 42, ...patch });
        o.contacts = [c("threat-1", 100000, 30000), c("threat-2", 100000, 30010), c("visible", 0, 0),
          c("friendly", -100000, 0, { kind: "friendly" }), c("future", -100000, 0, { deliveredAt: o.time + 1 }),
          c("bearing", -100000, 0, { kind: "bearing" }), c("other-layer", 100, -100000, { layer: 1 })];
        Object.defineProperty(o, "truth", { configurable: true, get() { throw Error("Hidden truth accessed"); } });
        Object.defineProperty(o, "enemies", { configurable: true, get() { throw Error("Hidden enemies accessed"); } });
        // These traps are non-enumerable so the existing own observation JSON display remains unaffected.
        ui.draw();
      });
      const buttons = page.locator(".edge-threat");
      assert.equal(await buttons.count(), 2);
      assert.match(await buttons.first().textContent(), /4m.*\+1/);
      await buttons.first().hover();
      assert.equal(await buttons.first().evaluate(e => getComputedStyle(e).color), "rgb(255, 54, 125)", "enemy hover keeps its magenta identity");
      assert.match(await page.textContent("#instrument-tip"), /threat-1.*Uncertainty ±42 km/s);
      await shot("threat-chevrons-hover");
      const before = await page.evaluate(() => ({ radius: window.__systemUI.state.camera.radius, selected: [...window.__systemUI.state.selected] }));
      await buttons.first().click();
      const centered = await page.evaluate(() => {
        const ui = window.__systemUI; return { radius: ui.state.camera.radius, selected: [...ui.state.selected],
          cursor: ui.state.threatCursor, q: ui.transform().point(ui.state.view.contacts[0]) };
      });
      assert.equal(centered.radius, before.radius); assert.deepEqual(centered.selected, before.selected);
      assert.match(centered.cursor, /threat-1$/); assert.ok(centered.q.x > 0 && centered.q.x < 1920 && centered.q.y > 0 && centered.q.y < 1080);
      await page.locator("#map").press("j");
      assert.match(await page.evaluate(() => window.__systemUI.state.threatCursor), /threat-2$/);
      assert.equal(await page.evaluate(() => window.__systemUI.state.camera.radius), before.radius);
      await page.evaluate(() => { const ui = window.__systemUI; ui.state.camera = { x: 0, y: 0, radius: 10000 }; ui.draw(); });
      await page.mouse.move(1000, 500); await shot("threat-chevrons");
      await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="displayDialog"]');
      await page.fill('[data-key="threats"]', "n"); await page.locator('[data-key="threats"]').press("Tab");
      assert.equal(await page.locator('[data-key="threats"]').evaluate(e => e.checkValidity()), false);
      const spare = await page.locator("input[data-key]").evaluateAll(inputs =>
        [..."zsric"].find(key => !inputs.some(input => input.value.toLowerCase() === key)));
      assert.ok(spare);
      await page.fill('[data-key="threats"]', spare); await page.locator('[data-key="threats"]').press("Tab");
      assert.equal(await page.locator('[data-key="threats"]').evaluate(e => e.checkValidity()), true);
      await page.keyboard.press("Escape");
      const cursor = await page.evaluate(() => window.__systemUI.state.threatCursor);
      await page.focus("#duration"); await page.keyboard.press(spare);
      assert.equal(await page.evaluate(() => window.__systemUI.state.threatCursor), cursor);
      await page.locator("#map").press(spare);
      assert.notEqual(await page.evaluate(() => window.__systemUI.state.threatCursor), cursor);
      const normalZoom = await page.evaluate(() => {
        const ui = window.__systemUI; return ui.state.camera.radius / ui.state.view.rules.layerScales[ui.state.layer];
      });
      await page.locator("#map").press(spare);
      assert.equal(await page.evaluate(() => window.__systemUI.state.layer), 1);
      assert.equal(await page.evaluate(() => {
        const ui = window.__systemUI; return ui.state.camera.radius / ui.state.view.rules.layerScales[ui.state.layer];
      }), normalZoom, "cross-layer threat focus preserves normal-space zoom");
      await page.evaluate(() => {
        const ui = window.__systemUI, o = ui.state.view, camera = ui.state.camera;
        o.contacts = Array.from({ length: 32 }, (_, i) => ({ ...o.contacts[0], id: `crowded-${i}`,
          x: camera.x + camera.radius * 10, y: camera.y + camera.radius * 10, layer: ui.state.layer }));
        ui.draw();
      });
      await buttons.first().hover();
      assert.match(await page.textContent("#instrument-tip"), /29 more off-screen/);
      assert.ok((await page.locator("#instrument-tip").boundingBox()).height <= 240, "coalesced threat evidence stays compact");
    });
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
