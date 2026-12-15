"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("new-game setup supports keyboard cancellation, inline recovery, persisted rules and a private second tab", { skip: !chromium }, async () => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".new-game-ui-")), server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await launch({ chromium });
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage(), errors = [];
    let payload, creations = 0;
    await page.route("**/api/system/matches", async route => {
      creations++; payload = route.request().postDataJSON(); await route.continue();
    });
    page.on("pageerror", e => errors.push(e.message));
    const shot = async name => {
      if (!process.env.RULES_SETUP_SHOTS) return;
      await fs.mkdir(process.env.RULES_SETUP_SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.RULES_SETUP_SHOTS, `setup-${name}.png`) });
    };
    await page.goto(url + "/system.html");
    await page.evaluate(() => document.fonts.ready);
    await shot("title");
    await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
    await page.mouse.move(400, 500);
    await page.locator("#scenarioDialog").waitFor({ state: "visible" });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.inputValue("#pointsBudget"), "125");
    assert.equal(await page.inputValue("#executionWindow"), "15");
    assert.equal(await page.inputValue("#executionWindowRange"), "15");
    assert.equal(await page.inputValue("#objectiveVisibility"), "public-v1");
    const rangeGeometry = await page.locator(".setup-range").evaluateAll(rows => rows.map(row => {
      const rect = el => { const r = el.getBoundingClientRect(); return { width: r.width, right: r.right }; };
      return { slider: rect(row.querySelector('[type="range"]')), number: rect(row.querySelector('[type="number"]')),
        unit: rect(row.querySelector("span")) };
    }));
    assert.deepEqual(rangeGeometry[0], rangeGeometry[1], "both sliders, numeric fields and unit columns align");
    const difficulty = page.getByRole("combobox", { name: "AI difficulty", exact: true });
    const style = await difficulty.evaluate(el => ({
      rowOpacity: getComputedStyle(el.closest(".setup-row")).opacity,
      cursor: getComputedStyle(el).cursor
    }));
    assert.deepEqual(style, { rowOpacity: "0.5", cursor: "not-allowed" }, "the entire unavailable row is dimmed");
    assert.equal(await page.locator('#gameTimeLimitChoices input:checked').inputValue(), "");
    assert.equal(await page.evaluate(() => document.activeElement.id), "opponent-combobox");
    assert.equal(await page.isDisabled('#gameTimeLimitChoices input:checked'), false);
    assert.equal(await difficulty.getAttribute("aria-disabled"), "true");
    assert.equal(await page.isVisible("#gameTimeLimitChoices"), true);
    assert.equal(await difficulty.isVisible(), true);
    assert.equal(await page.locator("#scenarioDialog p:visible, #scenarioDialog small:visible").count(), 0);
    assert.deepEqual(await page.locator("#scenarioDialog h3").allTextContents(), ["Opponent", "Fleet and objectives", "Simulation"]);
    assert.match(await page.innerText("#planningClockLabel"), /real time/);
    assert.equal(await page.locator("#setupSummary").count(), 0);
    const visibleSentences = (await page.locator("#scenarioDialog").innerText()).match(/\S[^.!?\n]*[.!?](?=\s|$)/g) || [];
    assert.deepEqual(visibleSentences, [], "default setup has no explanatory sentences");
    const initial = await page.locator("#scenarioDialog").boundingBox();
    assert.ok(initial.height < 810 && initial.width <= 680);
    assert.equal(await page.locator("#scenarioDialog").evaluate(el => el.scrollWidth > el.clientWidth), false);
    const clockLabel = await page.locator("#planningClockLabel").boundingBox();
    const clockOptions = await page.locator("#planningClockChoices").boundingBox();
    assert.ok(clockLabel.height <= clockOptions.height && clockLabel.x + clockLabel.width < clockOptions.x,
      "the real-time label and clock choices share a row");
    if (process.env.RULES_SETUP_SHOTS) {
      await fs.mkdir(process.env.RULES_SETUP_SHOTS, { recursive: true });
      await fs.writeFile(path.join(process.env.RULES_SETUP_SHOTS, "setup-metrics.json"), JSON.stringify({
        viewport: { width: 1920, height: 1080 }, dialog: initial,
        occupiedPercent: initial.width * initial.height / (1920 * 1080) * 100,
        visibleSentences: visibleSentences.length, visibleFieldRows: await page.locator(".setup-row").count(),
        unavailableRows: 1, emptyStartTargetHeight: (await page.locator("#intro .primary").boundingBox()).height
      }, null, 2));
    }
    assert.equal(await page.locator("#pointsBudget").evaluate(el => getComputedStyle(el).appearance), "textfield");
    await shot("default");
    await page.locator("#budgetSplit").focus();
    assert.match(await page.textContent("#instrument-tip"), /editable starting template spends the full allowance/);
    assert.match(await page.getAttribute("#budgetSplit", "aria-describedby"), /instrument-tip/);
    await shot("budget-tooltip");
    await page.fill("#pointsBudget", "150");
    assert.equal(await page.inputValue("#pointsBudgetRange"), "150");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => window.__systemUI.state.view), null);
    for (const selector of [".mapTools", ".layer-stack", ".planner", "#status"])
      assert.equal(await page.isVisible(selector), false, `${selector} is absent before a game`);
    assert.equal(await page.locator("#map").evaluate(el => el.tabIndex), -1);
    const actions = page.locator("#intro :is(button,a)");
    assert.deepEqual(await actions.allTextContents(), ["New game", "Load game", "Tutorial", "Replays", "Settings"]);
    for (const action of await actions.all()) assert.ok((await action.boundingBox()).height >= 51);
    assert.equal(await page.locator("#titleContours").evaluate(el => el.getBBox().width > 600), true);
    const primaryStyles = await page.locator("#intro .primary, #newMatch").evaluateAll(buttons => buttons.map(el => {
      const style = getComputedStyle(el);
      return { background: style.backgroundColor, color: style.color, weight: style.fontWeight };
    }));
    assert.deepEqual(primaryStyles[0], primaryStyles[1], "New game uses the same filled primary treatment as Start game");
    await page.hover("#intro .primary");
    assert.equal(await page.locator("#intro .primary").evaluate(el => getComputedStyle(el).color), primaryStyles[0].color,
      "the primary action keeps its dark readable foreground on the pale hover fill");
    await page.mouse.move(400, 500); await shot("empty");
    await page.click("#setupOptions > summary");
    await page.locator("#instrument-tip").waitFor({ state: "hidden" });
    await shot("menu");
    assert.deepEqual(await page.locator("#setupOptions .menu-content > :is(button,a):visible").allTextContents(),
      ["New game…", "Load game…", "Tutorial", "Settings", "Replays"]);
    assert.equal(await page.locator("#menuTools > summary").textContent(), "Tools");
    await page.locator('#setupOptions [data-open-dialog="scenarioDialog"]').focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.inputValue("#pointsBudget"), "125", "cancelled edits are discarded");
    await page.fill("#pointsBudget", "126");
    assert.match(await page.textContent("#pointsBudgetError"), /steps of 5/);
    assert.equal(await page.getAttribute("#pointsBudget", "aria-invalid"), "true");
    assert.equal(await page.locator("#pointsBudget").evaluate(el => getComputedStyle(el).borderColor), "rgb(255, 83, 102)");
    assert.equal(await page.isDisabled("#newMatch"), true);
    assert.equal(await page.isDisabled("#newInviteMatch"), true);
    assert.match(await page.getAttribute("#newInviteMatch", "aria-describedby"), /pointsBudgetError/);
    await page.keyboard.press("Enter");
    await page.evaluate(() => document.querySelector("#newGameForm").requestSubmit());
    const start = await page.locator("#newMatch").boundingBox();
    await page.mouse.click(start.x + start.width / 2, start.y + start.height / 2);
    assert.equal(creations, 0, "invalid keyboard, submit and pointer actions cannot create a game");
    assert.equal(await page.locator("#pointsBudget").evaluate(el => el === document.activeElement), true);
    await shot("invalid");
    await page.keyboard.press("Tab");
    assert.equal(await page.inputValue("#pointsBudget"), "125", "blur snaps to the nearest five-point step");
    for (const [typed, expected] of [["24", "25"], ["303", "300"]]) {
      await page.fill("#pointsBudget", typed); await page.keyboard.press("Tab");
      assert.equal(await page.inputValue("#pointsBudget"), expected);
    }
    await page.fill("#pointsBudget", "150");
    await page.keyboard.press("ArrowUp");
    assert.equal(await page.inputValue("#pointsBudget"), "155");
    await page.fill("#pointsBudget", "150");
    await page.locator("#relicChoices label").first().click();
    assert.equal(await page.inputValue("#victoryTarget"), "1", "lowering relics clamps extractions");
    for (const value of ["2", "3"])
      assert.equal(await page.isDisabled(`[name="setupExtractions"][value="${value}"]`), true);
    await page.locator('[name="setupRelics"][value="1"]').focus(); await page.keyboard.press("ArrowRight");
    assert.equal(await page.inputValue("#relicCount"), "2");
    assert.equal(await page.isDisabled('[name="setupExtractions"][value="2"]'), false);
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.inputValue("#relicCount"), "1");
    await page.fill("#executionWindow", "0.75");
    assert.match(await page.textContent("#executionWindowError"), /steps of 0\.5/);
    await page.locator("#newMatch").focus();
    await page.locator("#setupAdvanced").dispatchEvent("pointerover");
    assert.match(await page.textContent("#instrument-tip"), /steps of 0\.5/);
    await page.keyboard.press("Enter"); assert.equal(creations, 0);
    for (const value of ["0", "0.5", "60.5"]) {
      await page.fill("#executionWindow", value);
      assert.equal(await page.isDisabled("#newMatch"), true);
    }
    await page.fill("#executionWindow", "60");
    assert.equal(await page.inputValue("#executionWindowRange"), "60");
    assert.equal(await page.isDisabled("#newMatch"), false);
    await page.locator("#executionWindowRange").focus(); await page.keyboard.press("Home");
    assert.equal(await page.inputValue("#executionWindow"), "1");
    await page.fill("#executionWindow", "5");
    await page.keyboard.press("ArrowUp");
    assert.equal(await page.inputValue("#executionWindow"), "5.5");
    assert.equal(await page.inputValue("#executionWindowRange"), "5.5");
    await page.fill("#executionWindow", "5");
    await page.locator("#setupAdvanced > summary").focus(); await page.keyboard.press("Enter");
    assert.equal(await page.isVisible("#seed"), true);
    await page.mouse.move(400, 500); await shot("advanced");
    await page.fill("#seed", "-1");
    assert.match(await page.textContent("#seedError"), /whole-number map seed/);
    assert.equal(await page.isDisabled("#newMatch"), true);
    await page.fill("#seed", "73129");
    await page.selectOption("#opponent", "external");
    assert.equal(await page.textContent("#opponent-combobox"), "Human (second tab)");
    await page.click("#newMatch");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
    assert.equal(await page.locator("#titleArt").count(), 0);
    assert.deepEqual(payload, { seed: 73129, budget: 150, relicCount: 1, victoryTarget: 1, arrivalScenario: "fold-arrival",
      decisionCadence: "standard", timeLimit: null, objectiveVisibility: "public-v1", executionWindow: 300, controllers: { a: "external", b: "external" } });
    const view = await page.evaluate(() => window.__systemUI.state.view);
    assert.equal(view.rules.budget, 150);
    assert.equal(await page.locator("[data-time-limit-only]").evaluate(el => el.hidden), true,
      "public starting knowledge does not invent an experimental simulated-time limit");
    assert.equal(view.commandLimits.defaultDuration, 300);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-new-game")).executionWindow), 300,
      "preferences retain seconds, not display minutes");
    assert.equal(view.arrival.layer, 2);
    assert.equal(view.plan.speed, 240);
    assert.deepEqual(view.objectives, { total: 1, target: 1, score: { a: 0, b: 0 } });
    await page.click("#setupOptions > summary");
    const popupPromise = context.waitForEvent("page");
    await page.click("#openOpponent");
    const popup = await popupPromise;
    await popup.waitForFunction(() => window.__systemUI?.state.view?.side === "b");
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.side), "a");
    assert.equal(await popup.evaluate(() => window.__systemUI.state.view.rules.budget), 150);
    await popup.close();
    await page.click("#setupOptions > summary");
    await page.locator('#setupOptions [data-open-dialog="scenarioDialog"]').click();
    assert.equal(await page.inputValue("#pointsBudget"), "150");
    assert.equal(await page.inputValue("#executionWindow"), "5", "saved seconds restore as display minutes");
    await page.fill("#pointsBudget", "200"); await page.getByRole("button", { name: "Cancel new game", exact: true }).click();
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.rules.budget), 150);
    await page.reload();
    await page.waitForFunction(() => window.__systemUI?.state.view?.rules.budget === 150);
    assert.equal(await page.isVisible("#scenarioDialog"), false);
    await page.click("#setupOptions > summary");
    assert.equal(await page.isVisible("#openOpponent"), true, "the private second-tab action survives reload");
    await page.locator('#setupOptions [data-open-dialog="scenarioDialog"]').click();
    assert.equal(await page.inputValue("#pointsBudget"), "150");
    await page.keyboard.press("Escape");
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("setup dropdowns synchronize programmatic native state and keep unavailable reasons keyboard-accessible", { skip: !chromium }, async () => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".new-game-select-"));
  const server = createGameServer({ logDir: dir, aiOpponent: { probe: async () => ({ available: true, reason: "" }) } });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.addInitScript(() => localStorage.setItem("cbeams-new-game",
      JSON.stringify({ opponent: "external", opponentModel: "claude-sonnet-5.5" })));
    let creations = 0;
    page.on("request", request => { if (request.method() === "POST") creations++; });
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
    await page.locator("#scenarioDialog").waitFor({ state: "visible" });
    const combo = page.locator("#opponent-combobox");
    await page.waitForFunction(() => !document.querySelector('#opponent option[value="ai"]').disabled);
    assert.equal(await combo.textContent(), "Human (second tab)");
    await page.evaluate(() => { document.querySelector("#opponent").value = "ai"; });
    assert.equal(await combo.textContent(), "AI commander");
    await combo.click();
    assert.equal(await combo.getAttribute("aria-expanded"), "true");
    const immediate = await page.evaluate(() => {
      document.querySelector("#opponent").disabled = true;
      const button = document.querySelector("#opponent-combobox");
      return { disabled: button.getAttribute("aria-disabled") === "true", expanded: button.getAttribute("aria-expanded"),
        hidden: document.getElementById(button.getAttribute("aria-controls")).hidden };
    });
    assert.deepEqual(immediate, { disabled: true, expanded: "false", hidden: true });
    await page.evaluate(() => { document.querySelector("#opponent").disabled = false; });
    assert.equal(await combo.isEnabled(), true);
    await page.locator("#setupAdvanced > summary").click();
    await page.evaluate(() => { document.querySelector("#decisionCadence").value = "fixed-planning"; });
    assert.match(await page.textContent("#decisionCadence-combobox"), /Fixed planning/);
    await page.keyboard.press("Escape");
    await page.locator("#intro button").first().click();
    assert.equal(await combo.textContent(), "Human (second tab)", "cancel restores the saved native value and visible label");
    await page.locator("#setupAdvanced > summary").click();
    assert.equal(await page.textContent("#decisionCadence-combobox"), "Standard");
    await page.locator("#setupAdvanced > summary").click();
    for (const [selector, reason, description] of [
      ["#opponentDifficulty-combobox", /Only for AI commander/, "opponentDifficultyReason"]
    ]) {
      const control = page.locator(selector);
      await page.mouse.move(400, 500);
      await control.focus();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await control.evaluate(el => el === document.activeElement), true, "aria-disabled control remains focusable");
      assert.equal(await page.locator("#instrument-tip").isVisible(), true);
      assert.match(await page.textContent("#instrument-tip"), reason);
      assert.equal(await page.locator("#instrument-tip").evaluate(el => {
        const r = el.getBoundingClientRect(), previous = el.style.pointerEvents;
        el.style.pointerEvents = "auto";
        const top = document.elementFromPoint(r.left + 2, r.top + 2);
        el.style.pointerEvents = previous;
        return top === el || el.contains(top);
      }), true, "the reason is rendered above the native modal, not hidden behind it");
      if (process.env.RULES_SETUP_SHOTS) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.screenshot({
          path: path.join(process.env.RULES_SETUP_SHOTS, "setup-difficulty-tooltip.png")
        });
      }
      assert.match(await control.getAttribute("aria-describedby"), new RegExp(description));
      await control.click({ force: true });
      assert.match(await page.textContent("#instrument-tip"), reason);
      await page.keyboard.press("Enter");
      assert.equal(await page.locator("#scenarioDialog").isVisible(), true);
      await combo.focus();
      assert.equal(await control.getAttribute("aria-describedby"), description, "hiding the tooltip preserves its accessible reason");
      await control.hover(); assert.match(await page.textContent("#instrument-tip"), reason);
    }
    const difficulty = page.getByRole("combobox", { name: "AI difficulty", exact: true });
    assert.equal(await difficulty.getAttribute("aria-expanded"), "false");
    assert.equal(await difficulty.getAttribute("aria-disabled"), "true");
    await combo.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    assert.equal(await page.inputValue("#opponent"), "ai");
    assert.equal(await difficulty.getAttribute("aria-disabled"), "false");
    assert.equal(await difficulty.textContent(), "Normal", "retired model preferences fall back to the default tier");
    await difficulty.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    assert.equal(await page.inputValue("#opponentDifficulty"), "easy");
    assert.equal(await difficulty.textContent(), "Easy");
    assert.match(await difficulty.getAttribute("data-tip"), /Terra 6\.1.*lower cost/);
    assert.equal(creations, 0, "synchronization and unavailable controls never create or mutate a match");
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("the AI capability check migrates legacy preferences without overriding an edited opponent", { skip: !chromium, timeout: 30000 }, async () => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".new-game-opponent-"));
  const server = createGameServer({ logDir: dir, aiOpponent: { probe: async () => ({ available: true, reason: "" }) } });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    for (const [saved, expected] of [["invite", "external"], ["heuristic", "ai"], [null, "external"]]) {
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      let releaseCapability;
      if (saved) await page.addInitScript(opponent => localStorage.setItem("cbeams-new-game", JSON.stringify({ opponent })), saved);
      else {
        const held = new Promise(resolve => { releaseCapability = resolve; });
        await page.route("**/api/system", async route => { await held; await route.continue(); });
      }
      await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
      await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
      if (releaseCapability) {
        await page.selectOption("#opponent", "external");
        releaseCapability();
      }
      await page.waitForFunction(() => !document.querySelector('#opponent option[value="ai"]').disabled);
      assert.equal(await page.inputValue("#opponent"), expected, saved ?? "Human selected while capability was pending");
      assert.equal(await page.getAttribute("#newMatch", "aria-disabled"), "false");
      await page.close();
    }
  } finally {
    if (browser) await browser.close();
    await server.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("new-game creation and restore failures stay visible inside setup", { skip: !chromium }, async () => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".new-game-error-")), server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.goto(`http://127.0.0.1:${server.address().port}/system.html`);
    await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
    await page.locator("#scenarioDialog").waitFor({ state: "visible" });
    await page.route("**/api/system/matches", route => route.fulfill({ status: 503,
      contentType: "application/json", body: JSON.stringify({ error: "Storage unavailable." }) }));
    await page.click("#newMatch");
    await page.waitForFunction(() => !window.__systemUI.state.busy);
    assert.match(await page.textContent("#setupError"), /Game could not start: Storage unavailable.*try again/);
    assert.equal(await page.isVisible("#scenarioDialog"), true);
    assert.equal(await page.evaluate(() => window.__systemUI.state.view), null);
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible("#setupError"), false);
    await page.evaluate(() => localStorage.setItem("cbeams-system-player", JSON.stringify({
      matchId: "a0000000-0000-0000-0000-000000000000", token: "0".repeat(64), side: "a", url: location.origin
    })));
    await page.reload();
    await page.locator("#loadGameDialog").waitFor({ state: "visible" });
    assert.match(await page.textContent("#loadGameError"), /previous game could not be loaded.*Resume a recent game/);
    assert.equal(await page.evaluate(() => window.__systemUI.state.player), null);
    await page.unroute("**/api/system/matches");
    await page.keyboard.press("Escape");
    await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
    await page.click("#newMatch");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment");
    assert.equal(await page.textContent("#commitState"), "DEPLOYMENT");
    assert.doesNotMatch(await page.textContent("#status"), /ASSEMBLY|DEPLOYMENT/);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
