"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const os = require("node:os"), path = require("node:path"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

test("CIC content-sized instruments, contextual controls and unobscured focus at 1920×1080", { skip: !chromium }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-density-"));
  const server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const url = `http://127.0.0.1:${server.address().port}`;
    const shot = async name => {
      if (process.env.CIC_DENSITY_SHOTS) await page.screenshot({ path: path.join(process.env.CIC_DENSITY_SHOTS, `density-${name}.png`) });
    };
    const focus = async system => {
      await page.click(system ? "#fitSelection" : "#focusBtn");
      await page.waitForFunction(system => {
        const canvas = document.getElementById("map"), rect = canvas.getBoundingClientRect();
        let x, y;
        if (system) {
          const s = window.__systemUI.state;
          const marker = s.markers.find(m => m.id === ([...s.selected][0] || s.fleetSelection));
          if (!marker) return false;
          ({ x, y } = marker);
        } else {
          const ui = window.__gameUI, ship = ui.ships().find(s => s.id === ui.state.selectedId);
          if (!ship) return false;
          [x, y] = ui.w2s(ship.x, ship.y);
        }
        return document.elementFromPoint(rect.left + x, rect.top + y) === canvas;
      }, system);
    };
    const noOverflow = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no horizontal document overflow");
    const palette = async () => assert.equal(await page.locator(".module-palette button").evaluateAll(buttons =>
      new Set(buttons.map(b => b.getBoundingClientRect().top)).size), 1, "palette occupies one row");

    await page.goto(url + "/system.html");
    await page.route("**/api/system/matches", route => route.continue({
      postData: JSON.stringify({ ...route.request().postDataJSON(), relicCount: 1, victoryTarget: 1, arrivalScenario: "legacy-normal" }),
    }));
    assert.equal(await page.locator("header:visible").count(), 0, "no persistent header");
    await page.locator("#scenarioDialog").waitFor({ state: "visible" }); await page.keyboard.press("Escape");
    await page.click("#setupOptions > summary"); await page.click('[data-open-dialog="scenarioDialog"]');
    assert.equal(await page.locator("#scenarioDialog").isVisible(), true);
    await page.fill("#pointsBudget", "75"); await page.click("#newMatch");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
    await palette();
    assert.equal(await page.locator(".transfer-controls, #deploymentDetails, #dockToggle, #intelToggle").count(), 0);
    assert.equal(await page.locator("#vectorDialog").isVisible(), false);
    assert.equal(await page.locator("#fleetDetails input").count(), 0, "no vessel details before selecting a vessel");
    assert.ok((await page.locator(".planner").boundingBox()).height < 460, "assembly stays bounded with nearby purchases and deployment");
    await shot("system-assembly-desktop");
    const initialHullCount = await page.locator("[data-cluster]").count();
    const largest = Math.max(...require("../fleet-catalogue.js").examples.map(d => d.ships.reduce((n, s) => n + (s.count || 1), 0)));
    for (let i = initialHullCount; i < largest; i++) { await page.click(".new-cluster"); await page.click('[data-palette="drive"]'); }
    assert.equal(await page.locator("[data-cluster]").count(), largest, "largest supported system fleet remains editable");
    await page.locator("[data-vessel]").last().click();
    assert.equal(await page.locator("#deploy").isVisible(), true);
    await shot("system-max-fleet");
    const entryClear = () => page.evaluate(() => {
      const s = window.__systemUI.state, canvas = document.getElementById("map"), map = canvas.getBoundingClientRect();
      const handles = s.markers.filter(m => ["arrival-entry", "course"].includes(m.kind) && !m.otherLayer);
      return handles.length >= 2 && handles.every(m => [[0, 0], [-12, 0], [12, 0], [0, -12], [0, 12]].every(([dx, dy]) =>
        document.elementFromPoint(map.left + m.x + dx, map.top + m.y + dy) === canvas));
    });
    assert.ok(await entryClear(), "growing to the largest fleet never covers the entry marker or its vector handle");
    const rail = await page.locator("#fleetBuilder .assembly-field").evaluate(f => ({
      right: f.getBoundingClientRect().right, columns: new Set([...f.querySelectorAll(".ship-cluster")].map(s => s.getBoundingClientRect().left)).size,
    }));
    assert.ok(rail.columns <= 2 && rail.right <= 460, `the roster stops widening at two columns (${JSON.stringify(rail)})`);
    const reachable = await page.locator("#fleetBuilder [data-vessel]").evaluateAll(tokens => tokens.every(t => {
      t.focus(); const f = t.closest(".assembly-field").getBoundingClientRect(), r = t.getBoundingClientRect();
      return r.top >= f.top - 1 && r.bottom <= f.bottom + 1;
    }));
    assert.ok(reachable, "every hull is reachable in the roster by keyboard focus");
    await page.click("#fitSelection");
    assert.ok(await entryClear(), "Fit keeps the entry and vector handle clear of the roster");
    for (let i = initialHullCount; i < largest; i++) {
      await page.locator("[data-vessel]").last().focus();
      await page.locator("[data-remove]").last().click();
    }
    await page.locator('[data-vessel="a-1"]').click();
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning" && !window.__systemUI.state.busy);
    await page.waitForFunction(() => (document.getElementById("missionNote").dataset.tip || "").includes("Captain diversions are assessed per hull"));
    assert.equal(await page.locator("#missionNote").isVisible(), false, "fleet-wide captain diversion caveat stays in tooltip, not inline prose");
    const planner = await page.locator(".planner").boundingBox();
    assert.ok(planner.height < 460, `one content-sized callout includes coasting controls and modules: ${JSON.stringify(planner)}`);
    assert.match(await page.getAttribute('#missionToolbar [data-mission="coast"]', "data-tip"), /Captain diversions are assessed per hull/);
    assert.equal(await page.locator("#mission").isVisible(), false, "mission choice is not duplicated");
    const verbs = await page.locator("#missionToolbar button:visible").evaluateAll(buttons => buttons.map(b => b.dataset.mission));
    assert.deepEqual(verbs, ["coast", "burn", "rendezvous", "intercept", "strike", "waypoint", "sequence", "formation",
      "capture", "escape", "translate", "crash-translate"]);
    for (const id of ["burnFields", "destinationField", "contactField", "draftDetails"])
      assert.equal(await page.locator("#" + id).isVisible(), false, `${id} appears only when needed`);
    assert.equal(await page.locator("#clearOrders").getAttribute("aria-disabled"), "true", "revert keeps its stable place when there are no drafts");
    await page.click("#systemSettings > summary");
    assert.equal(await page.locator("#sensorMode").isVisible(), true);
    assert.equal(await page.locator("#effect").isVisible(), false, "Systems omits hardware not installed on the selected hull");
    await page.click("#systemSettings > summary");
    await page.click("#clearSelection");
    assert.equal(await page.locator("#selectionOrders").isVisible(), false, "no task editor without an editable selection");
    await page.selectOption("#mapObject", "a-1");
    await focus(true);
    const bearingMarker = await page.evaluate(() => {
      const s = window.__systemUI.state;
      const prior = s.view.contacts;
      s.view.contacts = [{ id: "delivered-bearing", ownerId: "a-1", kind: "bearing", bearing: 0, deliveredAt: s.view.time - 12 }];
      window.__systemUI.draw();
      const marker = s.markers.find(m => m.id === "delivered-bearing");
      s.view.contacts = prior;
      return marker;
    });
    assert.ok(bearingMarker && Number.isFinite(bearingMarker.x), "delivered bearing contacts have selectable map geometry, not just log text");
    {
      const width = 1920;
      await focus(true); await noOverflow();
      await shot(`system-planning-${width}`);
    }
    await page.click("#clearSelection");
    assert.equal(await page.locator(".planner").isVisible(), false, "no fleet window remains after deselection");
    assert.equal(await page.locator("#relicSummary").isVisible(), true, "beacon evidence stays on the map");

    await page.goto(url + "/game.html");
    await page.waitForFunction(() => window.__gameUI?.state.view);
    assert.equal(await page.locator("header:visible, #fleetDock, #inspectorDock").count(), 0, "no persistent header or dock");
    await palette();
    const panels = await page.locator(".side").evaluateAll(panes => panes.map(p => ({ height: p.offsetHeight, area: p.offsetHeight * p.offsetWidth })));
    assert.ok(panels[0].height < 420 && panels[1].height < 240, "assembly instruments stay compact");
    assert.ok(panels.reduce((sum, p) => sum + p.area, 0) < 1500 * 950 * .14, "default panels occupy under 14% of desktop");
    await shot("tactical-assembly-desktop");
    await page.locator("[data-vessel]").first().click();
    assert.equal(await page.locator('details[data-section="Navigation"]').count(), 0, "assembly never exposes flight commands");
    assert.equal(await page.locator('details[data-section="Sensor"]').count(), 0, "assembly never exposes sensor missions");
    await page.locator("[data-vessel]").first().press("Shift+F10");
    await page.getByRole("menuitem", { name: "Hull setup…" }).click();
    await page.locator('[data-palette="laser"]').click();
    assert.equal(await page.locator("#assemblyHullSetup").isVisible(), true, "open subtask survives rerender");
    await page.locator('[data-palette="shield"]').click();
    await page.click("#closeAssemblyHull");
    await page.locator(".new-cluster").click();
    assert.equal(await page.locator("#skirmishDeployIssues").isVisible(), true, "invalid budget stays outside hideable panes");
    for (let i = 0; i < 5; i++) await page.click("#addShipBtn");
    const carrier = await page.evaluate(() => window.__gameUI.state.selectedId);
    for (let i = 0; i < 4; i++) {
      await page.locator(`[data-vessel="${carrier}"]`).click();
      await page.click("#addReserveBtn");
    }
    assert.equal(await page.locator("[data-cluster]").count(), 12, "eight hulls plus four reserves remain navigable");
    await page.locator("[data-vessel]").last().press("Shift+F10");
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.getByRole("textbox", { name: "Ship name" }).fill("Very long reserve vessel designation 1234");
    await page.getByRole("textbox", { name: "Ship name" }).press("Enter");
    await shot("tactical-max-fleet");
    await noOverflow();
    assert.ok(await page.locator(".side.left").evaluate(e => e.scrollWidth <= e.clientWidth), "long names do not widen the instrument");
    await page.click("#resetFleetBtn");
    await page.locator("[data-vessel]").first().click();
    await page.click("#goBtn");
    assert.equal(await page.locator(".side.left").isVisible(), false, "mandatory assembly closes only on deployment");
    assert.equal(await page.locator('details[data-section="Sensor"]').count(), 1, "module missions appear after assembly");
    assert.equal(await page.evaluate(() => window.__gameUI.state.view.time), 0, "deployment UI step advances no simulation time");
    await page.click("#goBtn");
    await page.waitForFunction(() => window.__gameUI.state.phase === "orders");
    assert.equal(await page.locator(".module-palette").isVisible(), false, "purchases disappear after deployment");
    assert.equal(await page.locator(".side.left").isVisible(), false);
    assert.ok((await page.locator(".side.right").boundingBox()).height < 380);
    {
      const width = 1920;
      await focus(false); await noOverflow();
      assert.equal(await page.locator(".side.right").isVisible(), true);
      assert.ok(await page.evaluate(() => {
        const banner = document.getElementById("phaseBanner").getBoundingClientRect();
        return [...document.querySelectorAll(".side")].filter(p => p.getClientRects().length).every(p => {
          const r = p.getBoundingClientRect();
          return r.top >= banner.bottom || r.bottom <= banner.top || r.right <= banner.left || r.left >= banner.right;
        });
      }), "phase/time readout never disappears behind a pane");
      await shot(`tactical-orders-${width}`);
    }
    await page.click("#goBtn");
    await page.waitForFunction(() => window.__gameUI.state.phase === "replay", null, { timeout: 120000 });
    await page.click("#playBtn");
    await focus(false); await noOverflow();
    await focus(false); await shot("tactical-replay-desktop");
    await page.click("#operationDetails > summary");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#operationDetails").evaluate(e => e.open), false);
    assert.deepEqual(errors, []);

  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
