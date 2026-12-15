"use strict";
const { findMapObject } = require("./helpers/browser.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { diagnostics, launch } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const slots = ["commitStrip", "awaitingOrders", "awaitingRosterToggle", "continueRemaining", "holdIdle", "undoTarget",
  "clearOrders", "turnLogToggle", "commitPhase", "wakeRulesToggle", "duration", "roll"];
const shots = path.resolve(".test-work/hud-stability");
const ready = page => page.waitForFunction(() => {
  const { state } = window.__systemUI;
  return !state.previewing && !state.busy;
});
const draft = page => page.evaluate(() => {
  const { groups, reconfigure, plot, paths, previewResult, previewWarnings, coordination, invalidDrafts, draftError } = window.__systemUI.state;
  return { groups, reconfigure, plot, paths, forecast: previewResult?.end, previewWarnings, coordination,
    invalid: invalidDrafts.size, draftError };
});

test("the tutorial HUD holds every slot still; rejected edits preserve forecasts through split and dock", {
  skip: !chromium, timeout: 90000,
}, async t => {
  const logDir = path.resolve(".test-work", `hud-match-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(7500);
  const errors = diagnostics(page);
  await page.addInitScript(() => {
    localStorage.setItem("cbeams-system-display", JSON.stringify({ autoPlayTurns: false }));
    // Replace one worker reply, leaving all other forecasts and both seals on the real engine.
    const Worker = window.Worker;
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).endsWith("/system-preview-worker.js")) return;
        this.addEventListener("message", e => {
          const fault = this.hudFaults?.get(e.data.id);
          if (!fault) return;
          this.hudFaults.delete(e.data.id);
          if (fault.message) Object.assign(e.data, { ok: false, error: { status: 400, message: fault.message } });
          else {
            const row = e.data.result.paths.find(p => p.id === fault.id);
            row.failure = { code: "PREDICTED_SURFACE_IMPACT", bodyId: fault.bodyId, legIndex: 0 };
            row.surfaceAssessment = { status: "impact" };
          }
        });
      }
      postMessage(data, ...args) {
        const fault = window.hudForecastFault;
        if (fault && data.type === "preview" && data.body.command.groups.some(g => g.flight && g.shipIds.includes(fault.id))) {
          (this.hudFaults ||= new Map()).set(data.id, fault);
          window.hudForecastFault = null;
        }
        return super.postMessage(data, ...args);
      }
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
  await page.locator("#introTutorial").click();
  await page.locator('#tutorialDialog[open] [data-preset="drill-nav-regroup-v1"]').click();
  await page.waitForFunction(() => window.__systemUI?.state.view?.preset === "drill-nav-regroup-v1");
  await ready(page);
  await page.evaluate(() => document.fonts.ready);
  const { hulls: { Pathfinder: pathfinder, Tender: tender }, turn } = await page.evaluate(() => ({
    hulls: Object.fromEntries(window.__systemUI.state.view.own.map(s => [s.name, s.id])),
    turn: window.__systemUI.state.view.turn,
  }));
  const click = id => page.locator(`#${id}`).click();
  const select = id => findMapObject(page, id);
  const menu = id => page.locator(`[data-context-action="${id}"]`);
  const screenshot = name => page.screenshot({ path: path.join(shots, name), animations: "disabled" });
  const measure = () => page.evaluate(ids => Object.fromEntries(ids.map(id => {
    const { left, top, width, height } = document.getElementById(id).getBoundingClientRect();
    return [id, { left, top, width, height }];
  })), slots);
  const baseline = await measure(), maximum = { left: 0, top: 0, width: 0, height: 0 };
  const stable = async transition => {
    const actual = await measure();
    for (const id of slots) for (const axis of Object.keys(maximum)) {
      const delta = Math.abs(actual[id][axis] - baseline[id][axis]);
      maximum[axis] = Math.max(maximum[axis], delta);
      assert.equal(delta, 0, `${transition}: #${id} ${axis}`);
    }
  };
  const burn = async () => {
    await click("shipOrders");
    await menu("add-burn").click();
    await ready(page);
  };
  const available = async (id, yes) => assert.equal(await page.locator(`#${id}`).getAttribute("aria-disabled"), String(!yes));
  assert.equal(baseline.roll.width, 112);
  assert.equal(baseline.duration.width, 60);
  assert.equal(baseline.awaitingOrders.width, 88);
  assert.equal(baseline.awaitingRosterToggle.width, 24);
  for (const id of ["continueRemaining", "holdIdle", "undoTarget", "clearOrders", "turnLogToggle", "commitPhase", "wakeRulesToggle"])
    assert.deepEqual([baseline[id].width, baseline[id].height], [30, 30], id);
  assert.equal(await page.locator("#commitStrip").evaluate(el => getComputedStyle(el).flexWrap), "nowrap");
  await available("turnLogToggle", false);
  await available("continueRemaining", true);
  await screenshot("hud-planning-awaiting.png");
  await select(pathfinder);
  await stable("select Pathfinder");
  await burn();
  await stable("stage burn");
  assert.ok((await draft(page)).paths.find(p => p.id === pathfinder).points.length > 1);
  await click("clearOrders");
  await ready(page);
  await stable("revert all drafts");
  await burn();

  await select(tender);
  await page.locator("#map").press("g");
  const drive = page.locator(`#regroupClusters [data-cluster="${tender}"] [data-module="drive"]`).first();
  const split = page.locator("#regroupClusters .new-cluster");
  await drive.dragTo(split);
  await ready(page);
  const [separation] = (await draft(page)).reconfigure;
  assert.equal(separation.kind, "separate");
  if (await page.locator("#planning").isVisible()) await click("closeSocket");
  await page.locator("#planning").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#planning #regroupDraft").count(), 0);
  await stable("staged regroup, closed planner");
  await screenshot("hud-planning-regroup-closed.png");
  await click("commitPhase");
  await page.locator("#commitRegroup").waitFor();
  assert.match(await page.locator("#commitRegroupSummary").textContent(), /Separate modules: Tender/);
  assert.ok((await page.locator("#commitStatus").boundingBox()).y < baseline.commitStrip.top);
  await screenshot("hud-status-popover.png");
  await page.keyboard.press("Escape");
  await click("continueRemaining");
  await available("continueRemaining", false);
  await available("awaitingRosterToggle", false);
  await available("holdIdle", true);
  await available("roll", true);
  await stable("continue remaining");

  await select(pathfinder);
  await click("burnAnnotation");
  const mapField = page.locator("#mapBurnDuration");
  const mapDuration = await mapField.inputValue();
  const before = await draft(page);
  await mapField.fill("");
  assert.equal(await mapField.getAttribute("aria-invalid"), "true");
  assert.deepEqual(await draft(page), before);
  await available("roll", true);
  await mapField.press("Escape");
  assert.equal(await mapField.inputValue(), mapDuration);
  assert.notEqual(await mapField.getAttribute("aria-invalid"), "true");
  await click("closeSocket");
  await available("roll", true);
  await stable("invalid numeric edits");

  const message = "Burn rejected: exact worker validation detail";
  await page.evaluate(fault => { window.hudForecastFault = fault; }, { id: pathfinder, message });
  await click("burnAnnotation");
  await mapField.fill("47");
  await ready(page);
  await page.locator("#orderConfirmPill[data-rejected]").waitFor();
  assert.equal(await page.locator("#orderConfirmPill").textContent(), `✕ ${message}`);
  assert.deepEqual(await draft(page), before);
  assert.equal(await mapField.inputValue(), mapDuration, "The focused editor shows the restored burn.");
  await available("roll", true);
  await stable("rollback of a rejected preview");
  await screenshot("hud-planning-ready-and-toast.png");
  if (await page.locator("#planning").isVisible()) await click("closeSocket");

  const body = await page.evaluate(() => window.__systemUI.state.view.bodies.find(b => b.radius > 0));
  await page.evaluate(fault => { window.hudForecastFault = fault; }, { id: pathfinder, bodyId: body.id });
  await click("burnAnnotation");
  await mapField.fill("51");
  await ready(page);
  assert.equal(await page.locator(".socket-hazard output").textContent(), `Impact · ${body.name}`);
  assert.ok(await page.getByRole("button", { name: "Undo route" }).isVisible());
  await available("roll", false);
  await select(tender);
  assert.equal(await page.locator("#shipCommandBlocker").isVisible(), false);
  await select(pathfinder);
  await click("burnAnnotation");
  await mapField.fill(mapDuration);
  await ready(page);
  await available("roll", true);
  await stable("ship-local hazard and correction");
  if (await page.locator("#planning").isVisible()) await click("closeSocket");
  await click("shipOrders");
  await menu("flight-edit").click();
  await ready(page);
  const beforeLeg = await draft(page), legDuration = page.locator("#mapBurnDuration");
  const previous = await legDuration.inputValue();
  await legDuration.fill("999999");
  assert.equal(await legDuration.getAttribute("aria-invalid"), "true");
  assert.deepEqual(await draft(page), beforeLeg);
  await legDuration.blur();
  assert.notEqual(await legDuration.getAttribute("aria-invalid"), "true");
  assert.equal(await legDuration.inputValue(), previous);
  await available("roll", true);
  await stable("invalid selected leg duration");
  await click("roll");
  await page.waitForFunction(turn => window.__systemUI.state.view.turn > turn, turn);
  await ready(page);
  await stable("resolved turn");

  await click("turnLogToggle");
  await page.locator("#turnEventLog").waitFor();
  assert.equal((await page.locator("#turnEventLog").boundingBox()).height, 290);
  assert.ok((await page.locator("#resolutionNote").textContent()).startsWith("+"));
  await stable("turn log open");
  await page.keyboard.press("Escape");
  await page.locator("#turnEventLog").waitFor({ state: "hidden" });
  await page.locator("#mapTime").press("Home");
  await page.locator("#playbackBanner").waitFor();
  await stable("playback scrub");
  await available("roll", false);
  await click("playbackReturnNow");
  await stable("exit playback");

  await select(separation.childId);
  await click("shipOrders");
  await menu("dock-merge-orders").click();
  await page.getByRole("menuitem", { name: /Dock & merge into Pathfinder/ }).click();
  await ready(page);
  assert.deepEqual((await draft(page)).reconfigure, [{ kind: "dock", shipId: separation.childId, targetId: pathfinder }]);
  await select(pathfinder);
  await burn();
  assert.ok((await draft(page)).paths.find(p => p.id === pathfinder).points.length > 1);
  assert.doesNotMatch(await page.locator("#plotNote").textContent(), /preview unavailable|invalid draft/i);
  assert.equal(await page.locator("#shipCommandBlocker").isVisible(), false);
  await click("continueRemaining");
  await available("roll", true);
  await stable("Turn 2 dock plus Pathfinder burn");
  await page.evaluate(id => {
    const { view } = window.__systemUI.state;
    const key = `cbeams-system-draft:${view.matchId}:${view.side}`;
    const cache = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...cache, invalid: [id] }));
  }, pathfinder);
  await page.reload();
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
  await ready(page);
  await page.evaluate(() => document.fonts.ready);
  assert.equal((await draft(page)).invalid, 0);
  assert.ok((await draft(page)).paths.find(p => p.id === pathfinder).points.length > 1);
  await available("roll", true);
  await stable("restore without legacy invalid marker");
  await click("roll");
  await page.waitForFunction(turn => window.__systemUI.state.view.turn > turn + 1, turn);
  assert.deepEqual(errors, []);
  t.diagnostic(`Maximum rectangle deltas across all slots: ${JSON.stringify(maximum)} px; strip ${JSON.stringify(baseline.commitStrip)}`);
});
