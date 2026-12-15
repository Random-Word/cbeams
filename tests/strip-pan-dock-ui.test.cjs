"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), { randomUUID } = require("node:crypto");
const { createGameServer } = require("../game-server.cjs");
const { launch, openShipTask } = require("./helpers/browser.cjs");
const { createContext } = require("./ux/helpers.cjs");
const { openMatch, deploy, selectShip } = require("./ux/scenarios/common.cjs");
const fontRoute = require("./ux/font-route.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

test("the command strip stays attached to its task and re-docks after target-mode pans",
  { skip: !chromium, timeout: 60000 }, async t => {
    const dir = path.resolve(".test-work", `strip-pan-dock-${randomUUID()}`);
    const server = createGameServer({ logDir: dir }), errors = [];
    t.after(async () => { try { await server.shutdown(); } finally { await fs.rm(dir, { recursive: true, force: true }); } });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const browser = await launch({ chromium });
    t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/fonts/*.woff2", fontRoute);
    const c = createContext(page, url, dir, "strip-review", { slow: 0 }); c.url = url;
    await openMatch(c); await deploy(c); await selectShip(c);
    const strip = page.locator("#shipCommandCallout"), grip = page.getByRole("button", { name: "Move command strip" });
    const planner = page.locator("#planning"), map = page.locator("#map");
    const pair = async () => ({ strip: await strip.boundingBox(), planner: await planner.boundingBox() });
    function assertPaired({ strip, planner }) {
      assert.equal(planner.x, Math.min(strip.x, 1920 - 12 - planner.width));
      const gap = planner.y < strip.y ? strip.y - (planner.y + planner.height) : planner.y - (strip.y + strip.height);
      assert.ok(Math.abs(gap - 8) < .1, `planner should stay 8px from strip, got ${gap}`);
    }
    async function moveStrip(x, y, { release = true } = {}) {
      const from = await c.point(grip), before = await strip.boundingBox();
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(Math.min(1919, from.x + x - before.x), from.y + y - before.y, { steps: 6 });
      if (release) await page.mouse.up();
    }

    await t.test("D starts laser picking, then pans ending on a gateway or empty map preserve picking and re-dock", async () => {
      await page.evaluate(() => {
        const { state, transform, render } = window.__systemUI, t = transform();
        const own = [...state.selected][0], id = "strip-pan-track";
        const contact = { ...t.world({ x: 1200, y: 460 }), id, kind: "track", layer: state.layer, ownerId: own,
          epoch: state.view.time, deliveredAt: state.view.time, vx: 0, vy: 0, positionSigma: 10 };
        const gateway = state.view.gateways.find(g => g.layer === state.layer);
        state.view.contacts.push(contact);
        state.view.gateways.push({ ...gateway, ...t.world({ x: 1600, y: 565 }), id: "strip-pan-gate" });
        state.picked = id; render();
      });
      await map.press("d");
      await page.locator("#laserPickStatus").waitFor();
      const mode = () => page.evaluate(() => {
        const { state } = window.__systemUI;
        return { picked: state.picked, selected: [...state.selected], picking: state.laserPicking, groups: state.groups };
      });
      const before = await mode();
      let gatewayY = 565;
      for (const [x, y, dy] of [[1600, gatewayY, 140], [1650, 510, -105]]) {
        const start = await strip.boundingBox();
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + dy, { steps: 5 });
        gatewayY += dy;
        await page.waitForFunction(y => {
          const m = window.__systemUI.state.markers.find(m => m.id === "strip-pan-gate");
          return m && Math.abs(m.y - y) < 1;
        }, gatewayY);
        assert.deepEqual(await strip.boundingBox(), start);
        await page.mouse.up();
        assert.notDeepEqual(await strip.boundingBox(), start);
        assert.deepEqual(await mode(), before);
      }
      await page.keyboard.press("Escape");
      await page.locator("#laserPickStatus").waitFor({ state: "hidden" });
    });

    await t.test("focused planner follows a vertical drag at the right clamp; Escape restores both without closing", async () => {
      await openShipTask(page, "regroup");
      const control = page.locator("#closeSocket");
      await control.focus();
      await moveStrip(1920 - 550 - 8, 320);
      const before = await pair();
      assert.ok(before.strip.x + before.strip.width >= 1910 && before.strip.x + before.strip.width <= 1912);
      assertPaired(before);
      await moveStrip(before.strip.x, before.strip.y + 160, { release: false });
      try {
        const parked = await pair();
        assert.ok(parked.strip.y > before.strip.y + 150);
        assertPaired(parked);
        assert.equal(await control.evaluate(el => el === document.activeElement), true);
        await page.keyboard.press("Escape");
        assert.deepEqual(await pair(), before);
        assert.equal(await grip.getAttribute("data-dragging"), null);
        assert.equal(await control.evaluate(el => el === document.activeElement), true);
      } finally { await page.mouse.up(); }
      assert.deepEqual(await pair(), before);
    });

    await t.test("pending split leaves a visible move grip beside the family selector", async () => {
      const modules = page.locator("#regroupClusters [data-module]");
      await modules.first().press("Space");
      await page.locator("#regroupClusters .new-cluster").press("Enter");
      const siblings = page.getByRole("combobox", { name: "Split hull family" });
      await siblings.waitFor({ timeout: 5000 });
      assert.equal(await siblings.locator("option").count(), 2);
      assert.equal(await grip.isVisible(), true);
      await moveStrip(1260, 410);
      const before = await pair();
      assert.ok(Math.abs(before.strip.x - 1260) <= 1);
      assertPaired(before);
      await grip.press("ArrowDown");
      const next = await pair();
      assert.equal(next.strip.y, before.strip.y + 16);
      assertPaired(next);
      if (process.env.STRIP_PAN_DOCK_SHOTS) {
        const shots = path.resolve(process.env.STRIP_PAN_DOCK_SHOTS);
        await fs.mkdir(shots, { recursive: true });
        await page.mouse.move(1600, 200);
        await page.screenshot({ path: path.join(shots, "parked-strip-open-planner.png"), scale: "css" });
      }
    });
  });
