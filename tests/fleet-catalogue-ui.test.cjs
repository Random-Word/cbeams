"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs"), Catalogue = require("../fleet-catalogue.js");
const shipCount = example => example.ships.reduce((n, ship) => n + ship.count, 0);
// Keyboard-load the largest example so it differs visibly from the rapid starter.
const keyboardExample = Catalogue.examples.filter(example => example.totalCost === 125)
  .reduce((best, example) => shipCount(example) > shipCount(best) ? example : best);
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("1920x1080 public examples require explicit pointer/keyboard load, undo and edit normally, then disappear at deployment",
  { skip: !chromium, timeout: 60000 }, async () => {
    const root = path.resolve(".test-work", "fleet-catalogue-125");
    await fs.mkdir(root, { recursive: true });
    const server = createGameServer({
      logDir: path.join(root, `browser-logs-${process.pid}-${Date.now()}`) });
    let browser;
    try {
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url + "/system.html")).text();
      const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
      const made = await (await fetch(url + "/api/system/matches", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
        body: JSON.stringify({ seed: 1573, controllers: { a: "external", b: "external" } }) })).json();
      const call = async (side, action = "", body) => {
        const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
          method: body ? "POST" : "GET", headers: { "Content-Type": "application/json",
            Authorization: `Bearer ${made.players[side].token}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
        assert.equal(response.status, 200); return response.json();
      };
      browser = await launch({ chromium });
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [], mutations = [], measurements = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        const action = new URL(request.url()).pathname.split("/").at(-1);
        if (request.method() === "POST" && action !== "validate") mutations.push(action);
      });

      await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
        { matchId: made.matchId, token: made.players.a.token, side: "a", url });
      await page.goto(url + "/system.html");
      await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
      const ships = () => page.evaluate(() => JSON.stringify(window.__systemUI.state.plan.ships));
      const starter = await ships();
      const capture = async name => {
        const geometry = await page.evaluate(() => {
          const rect = selector => {
            const element = document.querySelector(selector), r = element.getBoundingClientRect();
            return element.checkVisibility() ? { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom } : null;
          };
          return { planner: rect(".planner"), catalogue: rect("#fleetExamples"), budget: rect("#budget"), deploy: rect("#deploy"),
            load: rect("#loadFleetExample"), viewport: { width: innerWidth, height: innerHeight },
            overflow: document.documentElement.scrollWidth > innerWidth, toolbarRows: document.querySelectorAll('[role="toolbar"]').length };
        });
        assert.equal(geometry.overflow, false);
        if (geometry.planner) {
          assert.ok(geometry.planner.width * geometry.planner.height / (1920 * 1080) < .18);
          assert.ok(geometry.budget.right <= geometry.planner.right, "Allowance and remaining points stay inside the instrument.");
        }
        measurements.push({ name, ...geometry });
        await page.screenshot({ path: path.join(root, name + ".png") });
      };
      assert.match(await page.textContent("#budget"), /125 \/ 125 pts.*0 left/);
      await page.locator('#deploy[aria-disabled="false"]').waitFor();
      await capture("assembly-125-starter");
      await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]');
      await page.click("#fleetExamples > summary");
      await page.locator("#fleetExample").focus();
      assert.equal(await ships(), starter, "Opening/focusing never chooses hardware.");
      await page.selectOption("#fleetExample", Catalogue.examples[0].id);
      assert.equal(await ships(), starter, "Choosing a reference is not loading or ordering.");
      assert.deepEqual(mutations, []);
      await page.click("#loadFleetExample");
      assert.match(await page.textContent("#budget"), /125 \/ 125 pts.*0 left/);
      assert.equal((await JSON.parse(await ships())).length, shipCount(Catalogue.examples[0]));
      assert.deepEqual(mutations, [], "Loading is a local editable proposal, not deployment.");
      await page.click("#undoFleet"); assert.equal(await ships(), starter);
      await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]');
      await page.click("#fleetExamples > summary");
      const select = page.locator("#fleetExample-combobox");
      await select.focus(); await page.keyboard.type(keyboardExample.name.split(" ")[0]); await page.keyboard.press("Enter");
      await page.waitForFunction(id => document.getElementById("fleetExample").value === id, keyboardExample.id);
      const beforeKeyboardLoad = await ships();
      await page.locator("#loadFleetExample").focus();
      assert.equal(await ships(), beforeKeyboardLoad, "Focus never loads.");
      await page.keyboard.press("Enter");
      assert.equal(JSON.parse(await ships()).length, shipCount(keyboardExample));
      assert.deepEqual(JSON.parse(await ships()).map(ship => ship.modules), keyboardExample.ships.flatMap(ship =>
        Array.from({ length: ship.count }, () => ship.modules)));
      await capture("assembly-125-largest-reference");
      await page.locator('[data-vessel="a-1"]').click();
      await page.locator('[data-palette="warhead"]').click();
      assert.match(await page.textContent("#budget"), /126 \/ 125 pts.*1 over/);
      assert.equal(await page.locator("#deploy").isDisabled(), true, "Custom overspend cannot deploy.");
      await page.click("#undoFleet");
      const module = page.locator('[data-source="a-1"][data-module="drive"]').first();
      const beforeCancel = await ships();
      await module.press("Space"); await page.keyboard.press("Escape");
      assert.equal(await ships(), beforeCancel);
      await module.press("Space"); await page.locator("[data-refund]").focus(); await page.keyboard.press("Enter");
      assert.match(await page.textContent("#budget"), /124 \/ 125 pts.*1 left/);
      assert.equal(await page.locator("#deploy").isDisabled(), true);
      assert.equal(await page.locator("#deploymentIssues").isVisible(), true);
      assert.match(await page.locator("#deploy").getAttribute("aria-description"), /Spend 1 remaining point/);
      assert.equal(await page.locator("#fleetExamples").getAttribute("open"), null, "Warning is not inside the closed examples disclosure.");
      assert.equal(await page.locator('[data-cluster="a-1"]').evaluate(element => element.classList.contains("chosen")), true);
      assert.deepEqual(mutations, []);
      await capture("assembly-125-custom-edit");
      await page.locator("#undoFleet").focus(); await page.keyboard.press("Enter");
      assert.match(await page.textContent("#budget"), /125 \/ 125 pts.*0 left/);
      assert.equal(await page.locator("#deploymentBudgetWarning").isVisible(), false);
      await page.locator('#deploy[aria-disabled="false"]').waitFor();
      await capture("assembly-125-undo-restored");
      const opponent = await call("b"); await call("b", "deploy", { plan: opponent.plan });
      await page.click("#deploy");
      await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning" && !window.__systemUI.state.busy);
      assert.equal(await page.locator("#fleetExamples").isVisible(), false);
      assert.equal(await page.locator("#deployment").isVisible(), false);
      const own = await call("a");
      assert.equal(own.own.length, shipCount(keyboardExample));
      assert.equal(own.own[0].modules.drive, keyboardExample.ships[0].modules.drive);
      assert.ok(own.own.every(ship => ship.flight.mode === "coast"));
      if (await page.locator("#clearSelection").isVisible()) await page.click("#clearSelection");
      assert.equal(await page.locator(".planner").isVisible(), false);
      await capture("planning-no-catalogue");
      assert.deepEqual(mutations.filter(action => action !== "preview"), ["deploy"]);
      assert.deepEqual(errors, []);
      await fs.writeFile(path.join(root, "browser-acceptance.json"), JSON.stringify({
        viewport: { width: 1920, height: 1080 }, profileBudget: own.rules.budget,
        buildId: own.buildId, matchId: made.matchId, runtimeSourceId: made.runtimeSourceId,
        pointerLoad: Catalogue.examples[0].id, keyboardLoad: keyboardExample.id,
        rejectedCustomFleetCost: 124, deployedFleetCost: 125, postCalls: mutations, explicitMutations: mutations.filter(action => action !== "preview"), errors, measurements,
      }, null, 2));
    } finally {
      if (browser) await browser.close();
      await server.shutdown();
    }
  });

test("1920x1080 ordinary75 assembly rejects a pointer refund and keyboard undo restores explicit deployment",
  { skip: !chromium, timeout: 30000 }, async () => {
    const root = path.resolve(".test-work", "full-budget-ordinary-ui");
    const server = createGameServer({ logDir: path.join(root, `browser-logs-${process.pid}-${Date.now()}`) });
    let browser;
    try {
      await fs.mkdir(root, { recursive: true });
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url + "/system.html")).text();
      const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
      const response = await fetch(url + "/api/system/matches", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
        body: JSON.stringify({ seed: 1573, budget: 75, controllers: { a: "external", b: "external" } }) });
      assert.equal(response.status, 201); const made = await response.json();
      const call = async (side, action = "", input) => {
        const reply = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
          method: input ? "POST" : "GET",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
          ...(input ? { body: JSON.stringify(input) } : {}) });
        assert.equal(reply.status, 200); return reply.json();
      };
      browser = await launch({ chromium });
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
        { matchId: made.matchId, token: made.players.a.token, side: "a", url });
      await page.goto(url + "/system.html");
      await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
      assert.match(await page.textContent("#budget"), /75 \/ 75 pts.*0 left/);
      await page.locator('#deploy[aria-disabled="false"]').waitFor();
      await page.locator('[data-vessel="a-1"]').click();
      const before = await page.evaluate(() => JSON.stringify(window.__systemUI.state.plan));
      const module = await page.locator('[data-source="a-1"][data-module="drive"]').first().boundingBox();
      const refund = await page.locator("[data-refund]").boundingBox();
      await page.mouse.move(module.x + module.width / 2, module.y + module.height / 2);
      await page.mouse.down();
      await page.mouse.move(refund.x + refund.width / 2, refund.y + refund.height / 2, { steps: 12 });
      await page.mouse.up();
      assert.match(await page.textContent("#budget"), /74 \/ 75 pts.*1 left/);
      const reason = await page.locator("#deploy").getAttribute("aria-description");
      assert.match(reason, /Spend 1 remaining point/);
      assert.match(reason, /load.*doctrine/,
        "Ordinary75 recovery offers only the new exact75 doctrines.");
      assert.equal(await page.locator("#deploy").isDisabled(), true);
      await page.screenshot({ path: path.join(root, "ordinary75-pointer-refund.png") });
      await page.locator("#undoFleet").focus(); await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.plan)), before);
      await page.locator('#deploy[aria-disabled="false"]').waitFor();
      await page.screenshot({ path: path.join(root, "ordinary75-undo-restored.png") });
      const opponent = await call("b"); await call("b", "deploy", { plan: opponent.plan });
      await page.locator("#deploy").focus(); await page.keyboard.press("Enter");
      await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning" && !window.__systemUI.state.busy);
      assert.equal(await page.locator("#deploymentBudgetWarning").isVisible(), false);
      assert.equal((await call("a")).rules.deploymentBudgetPolicy, "exact-v1");
      assert.deepEqual(errors, []);
      await fs.writeFile(path.join(root, "browser-acceptance.json"), JSON.stringify({
        viewport: { width: 1920, height: 1080 }, profileBudget: 75, buildId: made.buildId,
        pointerRefundCost: 74, keyboardUndoAndDeploy: true, errors,
      }, null, 2));
    } finally {
      if (browser) await browser.close();
      await server.shutdown();
    }
  });

test("assembly-local doctrine picker filters budgets, explicitly loads by pointer/keyboard, and keeps help off the map",
  { skip: !chromium, timeout: 60000 }, async t => {
    const root = path.resolve(".test-work", "doctrines-screenshots"), logDir = path.resolve(".test-work", `doctrines-ui-${process.pid}-${Date.now()}`);
    await fs.mkdir(root, { recursive: true });
    const server = createGameServer({ logDir });
    let browser;
    try {
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url + "/system.html")).text();
      const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
      browser = await launch({ chromium });
      const measurements = [];
      for (const budget of [75, 125, 200, 300, 80]) await t.test(`${budget} points`, async () => {
        const reply = await fetch(url + "/api/system/matches", { method: "POST",
          headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
          body: JSON.stringify({ seed: 1573, budget, controllers: { a: "external", b: "external" } }) });
        assert.equal(reply.status, 201); const made = await reply.json();
        const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [], mutations = [];
        page.on("pageerror", error => errors.push(error.message));
        page.on("request", r => { if (r.method() === "POST" && !r.url().endsWith("/validate")) mutations.push(r.url()); });
        try {
          await page.addInitScript(player => {
            localStorage.setItem("cbeams-system-player", JSON.stringify(player));
            localStorage.setItem("cbeams-new-game", JSON.stringify({ pointsBudget: 200, fleetExample: "mirage-200" }));
          }, { ...made.players.a, matchId: made.matchId, url });
          await page.goto(url + "/system.html");
          await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
          const before = await page.evaluate(() => JSON.stringify(window.__systemUI.state.plan.ships));
          const entries = Catalogue.index(require("../system-model.js").COSTS, budget);
          assert.equal(await page.inputValue("#fleetExample"), "mirage-200",
            "Saved setup doctrine restores after its budget-specific options exist.");
          assert.deepEqual(await page.locator("#assemblyDoctrine option").evaluateAll(options => options.map(o => o.value).filter(Boolean)),
            entries.map(row => row.id));
          const chooser = page.locator("#assemblyDoctrine-combobox");
          if (!entries.length) {
            assert.match(await chooser.textContent(), /Fitted proposal/);
            assert.equal(await page.locator("#loadAssemblyDoctrine").getAttribute("aria-disabled"), "true");
            await page.locator("#loadAssemblyDoctrine").focus(); await page.keyboard.press("Enter");
            assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.plan.ships)), before);
          } else {
            const id = budget === 300 ? "mirage-300" : budget === 125 ? "whisper-125" : `mirage-${budget}`;
            const design = Catalogue.get(id);
            await chooser.click();
            await page.screenshot({ path: path.join(root, `assembly-${budget}-picker.png`) });
            if (budget === 200) {
              await page.keyboard.type(design.name.split(" ")[0]); await page.keyboard.press("Enter");
            } else await page.locator('[role="listbox"]:visible [role="option"]').filter({ hasText: design.name }).click();
            assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.plan.ships)), before, "Choosing never replaces the draft.");
            await page.locator("#doctrineHelp").focus();
            assert.match(await page.locator("#doctrineHelp").getAttribute("aria-description"), new RegExp(design.role.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
            assert.ok(!(await page.textContent("#deployment")).includes(design.purpose), "Tactical prose is help, never a subtitle.");
            await page.screenshot({ path: path.join(root, `assembly-${budget}-help.png`) });
            if (budget === 200) {
              await page.locator("#loadAssemblyDoctrine").focus(); await page.keyboard.press("Enter");
            } else await page.click("#loadAssemblyDoctrine");
            assert.deepEqual(await page.evaluate(() => window.__systemUI.state.plan.ships.map(s => s.modules)),
              design.ships.flatMap(s => Array.from({ length: s.count }, () => s.modules)));
            assert.match(await page.textContent("#budget"), new RegExp(`${budget} / ${budget} pts.*0 left`));
            await page.mouse.move(900, 600);
            await page.screenshot({ path: path.join(root, `assembly-${budget}-loaded.png`) });
            await page.locator("#undoFleet").focus(); await page.keyboard.press("Enter");
            assert.equal(await page.evaluate(() => JSON.stringify(window.__systemUI.state.plan.ships)), before);
          }
          const geometry = await page.evaluate(() => {
            const rect = id => { const r = document.querySelector(id).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
            return { panel: rect(".planner"), picker: rect(".fleet-doctrine-picker"),
              load: rect("#loadAssemblyDoctrine"), help: rect("#doctrineHelp"),
              overflow: document.documentElement.scrollWidth > innerWidth };
          });
          assert.equal(geometry.overflow, false);
          assert.ok(geometry.panel.height <= 160 && geometry.panel.width === 340);
          assert.ok(geometry.load.width >= 28 && geometry.load.height >= 28);
          assert.ok(geometry.help.width >= 28 && geometry.help.height >= 28);
          measurements.push({ budget, ...geometry });
          if (!entries.length) await page.screenshot({ path: path.join(root, `assembly-${budget}-fitted.png`) });
          assert.deepEqual(mutations, [], "Reference, load and undo do not mutate the match.");
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });
      await fs.writeFile(path.join(root, "measurements.json"), JSON.stringify(measurements, null, 2));
    } finally {
      await browser?.close(); await server.shutdown();
      await fs.rm(logDir, { recursive: true, force: true });
    }
  });
