"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { playwright } = require("./ux/run.cjs");
const { createContext } = require("./ux/helpers.cjs");
const orbit = require("./ux/scenarios/orbit-altitude-drag.cjs");

test("parameter cancellation revalidates pending drafts and shortcut remapping rejects scrubber keys",
  { skip: !playwright(), timeout: 120000 }, async () => {
    const out = path.resolve(__dirname, `../ux-runs/review-regression-${process.pid}-${Date.now()}`);
    await fs.mkdir(out, { recursive: true });
    const server = createGameServer({ logDir: path.join(out, "logs") });
    let browser;
    try {
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      browser = await launch(playwright());
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      await page.addInitScript(() => { window.Worker = undefined; });
      const url = `http://127.0.0.1:${server.address().port}`;
      const c = createContext(page, url, out, "review", { slow: 0 }); c.url = url;
      await orbit.setup(c);
      await orbit.steps[0].run(c); await orbit.steps[1].run(c);
      await page.click("#continueRemaining");
      const held = [];
      await page.route("**/preview", route => held.push(route));
      const waitRequests = count => page.waitForFunction(() => window.__systemUI.state.previewing)
        .then(async () => {
          const until = Date.now() + 10000;
          while (held.length < count && Date.now() < until) await page.waitForTimeout(20);
          assert.equal(held.length, count);
        });
      for (const fails of [false, true]) {
        held.length = 0;
        await page.locator("#targetParameterValue").fill("1500");
        await page.locator("#targetParameterValue").dispatchEvent("change");
        await waitRequests(1);
        const original = await page.evaluate(() => structuredClone(window.__systemUI.state.groups));
        const handle = await c.marker("target-handle");
        await page.mouse.move(handle.x, handle.y); await page.mouse.down();
        await page.keyboard.press("Escape"); await page.mouse.up();
        assert.equal(await page.isDisabled("#roll"), true, "cancelling cannot authorize an unverified draft");
        await waitRequests(2);
        await held[0].fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ paths: [] }) });
        assert.equal(await page.isDisabled("#roll"), true, "stale completion cannot release Seal");
        await held[1].fulfill({ status: fails ? 503 : 200, contentType: "application/json",
          body: JSON.stringify(fails ? { error: "Restored forecast unavailable" } : { paths: [] }) });
        await c.ready();
        assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), original);
        assert.equal(await page.isDisabled("#roll"), fails);
        if (fails) {
          assert.match(await page.textContent("#commitRouteFailures"), /Restored forecast unavailable/);
          await page.locator("#commitPhase[aria-expanded=false]").click();
          await page.locator("#retryDraftForecast").waitFor();
          await page.locator("#commitPhase[aria-expanded=true]").click();
        }
      }
      await page.unroute("**/preview");
      const conflicts = await page.evaluate(() => {
        const input = document.querySelector('#shortcutOptions [data-key="burn"]');
        return ["[", "]", ",", ".", "{", "}", "<", ">", "Home", "End"].map(key => {
          input.value = key; input.dispatchEvent(new Event("change", { bubbles: true }));
          return { key, message: input.validationMessage };
        });
      });
      for (const { key, message } of conflicts) assert.match(message, /Conflict.*reserved/, key);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("cbeams-system-display") || "{}").keys?.burn), undefined);
    } finally {
      await browser?.close();
      await new Promise(resolve => server.close(resolve));
    }
  });
