"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const WakeRules = require("../wake-rules.js");
const Tutorial = require("../tutorial-scenario.js");
const { createGameServer } = require("../game-server.cjs");
const { launch, findMapObject, shipOrder } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const viewport = { width: 1920, height: 1080 }, defaults = WakeRules.defaultRules();
const defaultCount = WakeRules.counts(defaults).enabled;
const condition = (page, selector) => page.locator(selector).waitFor();
const scope = (page, id) => page.locator(`#wakeRuleRows [data-wake-id="${id}"]`);
const badge = async page => Number(await page.locator("#wakeRulesBadge").textContent());
const slots = ["wakeRulesToggle", "turnLogToggle", "commitPhase", "duration", "roll"];
const geometry = page => page.evaluate(ids => Object.fromEntries(ids.map(id => {
  const { x, y, width, height } = document.getElementById(id).getBoundingClientRect();
  return [id, { x, y, width, height }];
})), slots);
const ready = page => page.waitForFunction(() => {
  const { state } = window.__systemUI;
  return state.view?.phase === "planning" && !state.busy && !state.previewing;
});
const draft = page => page.evaluate(() => JSON.parse(JSON.stringify(window.__systemUI.state.wakeRules ?? null)));
const otherOrders = page => page.evaluate(() => {
  const { groups, plot, continued, held, reconfigure } = window.__systemUI.state;
  return { groups, plot, continued, held, reconfigure };
});

test("Commander wake rules use one private editable draft across the bell, map and Adjutant", {
  skip: !chromium, timeout: 90000,
}, async t => {
  const logDir = path.resolve(".test-work", `wake-rules-match-${randomUUID()}`);
  const replyToChat = Promise.withResolvers(), chatStarted = Promise.withResolvers();
  const adjutant = {
    capability: async () => ({ available: true, ttsAvailable: false }),
    async chat() {
      chatStarted.resolve();
      await replyToChat.promise;
      return { status: "ok", reply: "Watch for a mobile cargo fix.", uiActions: [
        { type: "stage_wake_rules", patch: { toggle: [{ id: "cargo-fix", enabled: true }] } },
        { type: "ping_ui", kind: "control", uiTarget: "wakeRules" },
      ] };
    },
  };
  const server = createGameServer({ logDir, liveReplay: false, adjutant });
  let browser;
  t.after(async () => {
    replyToChat.resolve();
    try { await browser?.close(); await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  browser = await launch({ chromium }, { headless: true });
  const newPage = async player => {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    page.setDefaultTimeout(7500);
    await page.addInitScript(player => {
      if (player) sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player));
      localStorage.setItem("cbeams-system-display", JSON.stringify({ autoPlayTurns: false }));
      localStorage.setItem("cbeams-adjutant-prefs", JSON.stringify({ autoSpeak: false }));
      const Worker = window.Worker;
      window.Worker = class extends Worker {
        postMessage(message, ...args) {
          if (window.holdSplitForecast && message.type === "preview" &&
              message.body.command.reconfigure?.some(op => op.kind === "separate")) {
            window.holdSplitForecast = false;
            window.releaseSplitForecast = () => super.postMessage(message, ...args);
          } else super.postMessage(message, ...args);
        }
      };
    }, player);
    await page.goto(`${url}/system.html`);
    return page;
  };
  const page = await newPage();
  const click = id => page.locator(`#${id}`).click();
  const panel = page.locator("#wakeRulesPanel"), toggle = page.locator("#wakeRulesToggle"), builder = page.locator("#wakeRuleBuilder");
  const shot = async name => {
    if (!process.env.WAKE_RULES_SHOTS) return;
    await fs.mkdir(process.env.WAKE_RULES_SHOTS, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(900, 425);
    await page.screenshot({ path: path.join(process.env.WAKE_RULES_SHOTS, `${name}.png`), animations: "disabled" });
  };
  await click("introTutorial");
  await page.locator(`#tutorialDialog[open] [data-preset="${Tutorial.PRESET_ID}"]`).click();
  await condition(page, 'body[data-phase="deployment"]');
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-disabled"), "true");
  assert.match(await toggle.getAttribute("data-tip"), /after deployment/);
  const checkDeploymentSlot = async warningId => {
    const warning = page.locator(`#${warningId}`);
    await warning.waitFor();
    const [bellBox, deployBox, warningBox] = await Promise.all([
      toggle.boundingBox(), page.locator("#deploymentCommit").boundingBox(), warning.boundingBox(),
    ]);
    assert.ok(bellBox.x >= deployBox.x && bellBox.y >= deployBox.y &&
      bellBox.x + bellBox.width <= deployBox.x + deployBox.width &&
      bellBox.y + bellBox.height <= deployBox.y + deployBox.height, "deployment obstacle contains the disabled bell");
    assert.ok(warningBox.x + warningBox.width <= bellBox.x, `${warningId} ends before the bell`);
  };
  await checkDeploymentSlot("deploymentIssues");
  await page.locator('#fleetBuilder [data-vessel="a-drill-1"]').click();
  await page.locator('#fleetBuilder [data-source="a-drill-1"][data-module="drive"]').first().click();
  const driveCount = page.getByRole("spinbutton", { name: "Drive count" });
  await driveCount.fill("-1");
  await checkDeploymentSlot("fleetCountIssue");
  await shot("06-deployment-warning");
  await driveCount.press("Escape");
  await page.locator('#fleetBuilder [data-palette="capture"]').click();
  await condition(page, '#deploy[aria-disabled="false"]');
  await click("deploy");
  await ready(page);
  const baseline = await geometry(page);
  assert.deepEqual([baseline.wakeRulesToggle.width, baseline.wakeRulesToggle.height], [30, 30]);
  assert.equal(await toggle.getAttribute("aria-disabled"), "false");
  assert.equal(await badge(page), defaultCount);
  await shot("01-commit-bar-closed");

  await page.locator("#tutorialCard .tutorial-overflow").click();
  await page.locator("#tutorialCard .tutorial-skip").click();
  const lesson = page.locator("#tutorialCard .tutorial-title");
  assert.match(await lesson.textContent(), /Brief Captains & End Turn/);
  await lesson.click();
  assert.match(await page.locator("#tutorialCard .tutorial-note:visible").textContent(), /600 s sync points/);
  await shot("05-tutorial-brief-seal");
  await lesson.click();

  await toggle.press("Enter");
  await panel.waitFor();
  assert.ok(await builder.isHidden());
  assert.match(await page.locator("#wakeRulesBudget").textContent(), /\d+\/\d+ wakes/);
  const damage = scope(page, "own-material-damage").getByRole("checkbox");
  await damage.uncheck();
  assert.equal(await badge(page), defaultCount - 1);
  assert.equal(await page.locator("#wakeRulesDraft").isVisible(), true);
  assert.deepEqual(await geometry(page), baseline);
  const panelRect = await panel.boundingBox();
  assert.ok(panelRect.x > viewport.width / 2 && panelRect.x + panelRect.width < viewport.width &&
    panelRect.y >= 0 && panelRect.y + panelRect.height < baseline.wakeRulesToggle.y, JSON.stringify(panelRect));
  await shot("02-popover-open");
  await page.keyboard.press("Escape");
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await toggle.evaluate(el => document.activeElement === el), true);

  const rosterToggle = page.locator("#awaitingRosterToggle"), roster = page.locator("#awaitingRoster");
  await rosterToggle.press("Enter");
  await roster.waitFor();
  await toggle.press("Enter");
  assert.ok(await panel.isVisible());
  assert.ok(await roster.isHidden());
  assert.equal(await rosterToggle.getAttribute("aria-expanded"), "false");
  await rosterToggle.press("Enter");
  assert.ok(await roster.isVisible());
  assert.ok(await panel.isHidden());
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await page.keyboard.press("Escape");
  assert.ok(await roster.isHidden());
  assert.equal(await rosterToggle.evaluate(el => document.activeElement === el), true);

  await toggle.click();
  await damage.check();
  assert.equal(await draft(page), null);
  assert.equal(await page.locator("#undoWakeRules").getAttribute("aria-disabled"), "true");
  await damage.uncheck();
  await click("undoWakeRules");
  assert.equal(await damage.isChecked(), true);

  await click("wakeBuilderToggle");
  assert.equal(await page.locator("#wakeRuleSeverity").isVisible(), true);
  assert.equal(await page.locator("#wakeRuleCapture").isVisible(), true);
  await page.locator("#wakeRuleEvent").selectOption("reachable-contact");
  assert.equal(await page.locator("#wakeRuleSeverity").isHidden(), true);
  assert.equal(await page.locator("#wakeRuleBody").isHidden(), true);
  await page.locator("#wakeRuleShip").selectOption({ label: "Extractor" });
  await page.locator("#wakeRuleRanged").check();
  await page.locator("#wakeRuleOnce").check();
  await page.locator("#wakeRuleRange").fill("-1");
  await builder.getByRole("button", { name: "Add rule" }).click();
  assert.match(await page.locator("#wakeRuleError:visible").textContent(), /positive finite number/);
  await page.locator("#wakeRuleRange").fill("125");
  await page.locator("#wakeRuleEvent").selectOption("relic-fix");
  assert.equal(await page.locator("#wakeRuleBody").isVisible(), true);
  assert.equal(await page.locator("#wakeRuleShip").isHidden(), true);
  await page.locator("#wakeRuleEvent").selectOption("reachable-contact");
  await shot("03-add-wake-builder");
  await builder.getByRole("button", { name: "Add rule" }).click();
  await builder.waitFor({ state: "hidden" });
  const custom = page.locator("#wakeRuleRows li").filter({ hasText: /Extractor.*within 125 km/ });
  assert.match(await custom.textContent(), /1×/);
  assert.equal(await badge(page), defaultCount + 1);
  await custom.getByRole("button", { name: /^Delete/ }).click();
  assert.equal(await draft(page), null);
  await page.mouse.click(900, 425);
  assert.equal(await panel.isHidden(), true);

  await findMapObject(page, "a-drill-1");
  await page.locator("#map").press("g");
  await page.evaluate(() => { window.holdSplitForecast = true; });
  await page.locator('#regroupClusters [data-cluster="a-drill-1"] [data-module="drive"]').first()
    .dragTo(page.locator("#regroupClusters .new-cluster"));
  await page.waitForFunction(() => !!window.releaseSplitForecast);
  const [{ childId }] = (await otherOrders(page)).reconfigure;
  const lastValid = () => page.evaluate(() => {
    const { reconfigure, wakeRules } = window.__systemUI.state.lastValidDraftSnapshot.orders;
    return { reconfigure, wakeRules };
  });
  try {
    await toggle.click();
    await click("wakeBuilderToggle");
    await page.locator("#wakeRuleEvent").selectOption("flight-plan-complete");
    await page.locator("#wakeRuleShip").selectOption(childId);
    await builder.getByRole("button", { name: "Add rule" }).click();
    const patch = await draft(page);
    assert.deepEqual(patch.add[0].shipIds, [childId]);
    assert.deepEqual(await lastValid(), { reconfigure: [], wakeRules: undefined },
      "a pending split's wake rule must not enter the last valid recovery snapshot");
    await click("closeWakeRules");
  } finally { await page.evaluate(() => window.releaseSplitForecast()); }
  await ready(page);
  assert.deepEqual((await lastValid()).wakeRules.add[0].shipIds, [childId]);
  await click("commitPhase");
  await click("commitUndoRegroup");
  await ready(page);
  assert.deepEqual((await otherOrders(page)).reconfigure, []);
  assert.equal(await draft(page), null);
  assert.equal((await lastValid()).wakeRules, undefined);
  assert.equal(await badge(page), defaultCount);
  if (await page.locator("#commitStatus").isVisible()) await page.keyboard.press("Escape");

  await findMapObject(page, "a-drill-1");
  await click("shipSensor");
  await ready(page);
  await shipOrder(page, "add-burn");
  await ready(page);
  const before = await otherOrders(page);
  assert.ok(before.groups.some(group => group.systems?.sensor && group.flight), "wake edits must preserve real flight and system drafts");
  await click("shipOrders");
  await page.getByText("Wake me when…", { exact: true }).waitFor();
  assert.ok(await page.getByRole("menuitem", { name: "Capture changes" }).isVisible());
  await shot("04-ship-context-wake");
  await page.getByRole("menuitem", { name: "Arrives / flight done" }).click();
  await page.getByText("Wake rule staged · Arrives / flight done", { exact: false }).waitFor();
  await click("shipOrders");
  await page.getByRole("menuitem", { name: "Arrives / flight done" }).click();
  assert.equal(await badge(page), defaultCount + 1, "an identical enabled rule is not added twice");
  assert.deepEqual((await draft(page)).add.map(rule => [rule.event, rule.shipIds, rule.once]),
    [["flight-plan-complete", ["a-drill-1"], true]]);
  assert.deepEqual(await otherOrders(page), before);

  await page.locator('#layerStrips [data-layer="0"]').click();
  await findMapObject(page, "Ember");
  const body = await page.evaluate(() => {
    const { state } = window.__systemUI, id = state.view.bodies.find(row => row.name === "Ember").id;
    const point = state.markers.find(marker => marker.id === id && !marker.otherLayer);
    const map = document.getElementById("map").getBoundingClientRect();
    return { id, x: map.left + point.x, y: map.top + point.y };
  });
  const beforeBody = await otherOrders(page);
  await page.mouse.click(body.x, body.y, { button: "right" });
  await page.getByRole("menuitem", { name: "Wake on survey evidence" }).click();
  assert.deepEqual((await draft(page)).add.map(rule => rule.bodyIds ?? null), [null, [body.id]]);
  assert.deepEqual(await otherOrders(page), beforeBody);
  assert.equal(await badge(page), defaultCount + 2);

  await toggle.click();
  await click("resetWakeRules");
  assert.equal(await draft(page), null, "reset to unchanged standing defaults is clean");
  const cargo = scope(page, "cargo-fix").getByRole("checkbox");
  await cargo.uncheck();
  await click("closeWakeRules");
  const input = page.locator("#adjutantInput");
  if (!await input.isVisible()) await click("adjutantToggle");
  await input.fill("Watch for a mobile cargo fix");
  await input.press("Enter");
  await chatStarted.promise;
  await toggle.click();
  replyToChat.resolve();
  await page.waitForFunction(() => document.querySelector('#wakeRuleRows [data-wake-id="cargo-fix"] input').checked);
  await condition(page, "#wakeRulesToggle.adjutant-ping-target");
  assert.equal(await panel.isVisible(), true);
  assert.equal(await badge(page), defaultCount);
  assert.equal(await draft(page), null);

  await damage.uncheck();
  await click("closeWakeRules");
  await click("continueRemaining");
  const turn = await page.evaluate(() => window.__systemUI.state.view.turn);
  await condition(page, '#roll[aria-disabled="false"]');
  await click("roll");
  await page.waitForFunction(turn => window.__systemUI.state.view.turn > turn, turn, { timeout: 30000 });
  await ready(page);
  assert.equal(await badge(page), defaultCount - 1);
  assert.equal(await draft(page), null);
  assert.deepEqual(await geometry(page), baseline);
  await toggle.click();
  assert.equal(await damage.isChecked(), false, "the change became standing at the next boundary");
  await click("resetWakeRules");
  assert.deepEqual(await draft(page), { resetDefault: true });
  assert.equal(await damage.isChecked(), true);
  await page.locator("#mapTime").press("Home");
  await condition(page, "#playbackBanner");
  assert.equal(await toggle.getAttribute("aria-disabled"), "true");
  assert.match(await toggle.getAttribute("aria-description"), /playback/);
  assert.equal(await panel.isHidden(), true);
  assert.deepEqual(await geometry(page), baseline);
  await click("playbackReturnNow");
  assert.equal(await toggle.getAttribute("aria-disabled"), "false");
  assert.deepEqual(await geometry(page), baseline);

  const http = async (endpoint, headers, body) => {
    const response = await fetch(url + endpoint, { method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  };
  const { matchId, players } = await http("/api/system/matches", { "X-Cbeams-Token": server.operatorToken },
    { seed: 4790, budget: 75, decisionCadence: "standard", controllers: { a: "external", b: "external" } });
  const standard = await newPage({ matchId, side: "a", token: players.a.token, url });
  const endpoint = `/api/system/matches/${matchId}`, auth = { Authorization: `Bearer ${players.b.token}` };
  const { plan } = await http(endpoint, auth);
  await http(`${endpoint}/deploy`, auth, { plan });
  await condition(standard, '#deploy[aria-disabled="false"]');
  await standard.locator("#deploy").click();
  await ready(standard);
  const standardToggle = standard.locator("#wakeRulesToggle"), standardSlots = await geometry(standard);
  assert.deepEqual([standardSlots.wakeRulesToggle.width, standardSlots.wakeRulesToggle.height], [30, 30]);
  assert.equal(await standardToggle.getAttribute("aria-disabled"), "true");
  assert.match(await standardToggle.getAttribute("data-tip"), /only in fixed-planning/);
  assert.ok(Number(await standardToggle.evaluate(el => getComputedStyle(el).opacity)) < 1);
  await standardToggle.press("Enter");
  assert.equal(await standard.locator("#wakeRulesPanel").isHidden(), true);
  assert.deepEqual(await geometry(standard), standardSlots);
});
