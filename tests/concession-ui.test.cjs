"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { statfsSync } = require("node:fs");
const { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
test("1920x1080 concession confirmation: pointer/cancel/Escape/keyboard, sealed wait, lost reply, both outcomes and chronological replay",
  { skip: !chromium, timeout: 90000 }, async t => {
    const disk = statfsSync(process.cwd()); assert.ok(disk.bavail * disk.bsize > 2 * 1024 ** 3);
    const root = path.resolve(".test-work", "concession", `browser-${process.pid}-${Date.now()}`);
    await fs.mkdir(root, { recursive: true });
    const server = createGameServer({ logDir: path.join(root, "logs") });
    let browser;
    try {
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url + "/system.html")).text();
      const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
      const create = async () => {
        const response = await fetch(url + "/api/system/matches", { method: "POST",
          headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
          body: JSON.stringify({ seed: 1573, controllers: { a: "external", b: "external" } }) });
        assert.equal(response.status, 201); return response.json();
      };
      let made = await create();
      const call = async (side, action = "", body) => {
        const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
          method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
          ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30000) });
        assert.equal(response.status, 200, await response.clone().text()); return response.json();
      };
      browser = await launch({ chromium });
      const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
      const page = await context.newPage(), errors = [], posts = [], measures = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        const route = new URL(request.url()).pathname.split("/").at(-1);
        if (request.method() === "POST" && route !== "validate") posts.push({ route, body: request.postDataJSON() });
      });
      await page.addInitScript(player => { if (!localStorage.getItem("cbeams-system-player")) localStorage.setItem("cbeams-system-player", JSON.stringify(player)); },
        { matchId: made.matchId, ...made.players.a, url });
      const capture = async (name, task) => {
        const geometry = await page.evaluate(() => {
          const rect = id => { const element = document.getElementById(id); if (!element) return null; const r = element.getBoundingClientRect();
            return element.checkVisibility() ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; };
          return { dialog: rect("concessionDialog"), cancel: rect("cancelConcession"), confirm: rect("confirmConcession"),
            status: rect("status"), overflow: document.documentElement.scrollWidth > innerWidth };
        });
        assert.equal(geometry.overflow, false);
        if (geometry.dialog) {
          assert.ok(geometry.dialog.x > 1400 && geometry.dialog.y < 100, "Confirmation remains beside the corner menu.");
          assert.ok(geometry.dialog.width * geometry.dialog.height / (1920 * 1080) < .08);
          for (const target of [geometry.cancel, geometry.confirm]) assert.ok(target.height >= 28);
        }
        measures.push({ name, task, ...geometry });
        await page.screenshot({ path: path.join(root, name + ".png") });
      };
      const idle = async phase => page.waitForFunction(phase => window.__systemUI?.state.view?.phase === phase && !window.__systemUI.state.busy, phase);
      const open = async () => { await page.locator("#setupOptions > summary").click(); await page.locator("#openConcession").click(); };
      await page.goto(url + "/system.html"); await idle("deployment");
      await capture("assembly", "Compose a fleet before deployment.");
      await open(); await page.waitForSelector("#concessionDialog[open]");
      assert.match(await page.textContent("#concessionWarning"), /irreversible.*opponent wins/i);
      await capture("confirmation-assembly", "Choose whether to forfeit; cancellation is the safe default.");
      assert.equal(await page.locator("#cancelConcession").evaluate(element => element === document.activeElement), true);
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#concessionDialog").evaluate(element => element.open), false);
      await page.locator("#setupOptions > summary").focus(); await page.keyboard.press("Enter");
      await page.locator("#openConcession").focus(); await page.keyboard.press("Enter");
      await page.locator("#cancelConcession").focus(); await page.keyboard.press("Enter");
      assert.deepEqual(posts, [], "Focus/open/Escape/Keep playing issue no mutation.");
      await page.locator("#deploy").click();
      const other = await call("b"); await call("b", "deploy", { plan: other.plan });
      await idle("planning"); await capture("planning", "Assess delivered information and decide fleet orders.");
      await page.locator("#continueRemaining").click();
      await page.locator("#roll").click();
      await page.waitForFunction(() => window.__systemUI.state.view.submitted && !window.__systemUI.state.busy);
      await page.evaluate(() => {
        window.__concessionStorage = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith("cbeams-system-concession:")) throw new Error("Synthetic concession storage failure; nothing sent.");
          return window.__concessionStorage.call(this, key, value);
        };
      });
      await open(); await page.locator("#confirmConcession").click();
      await page.waitForFunction(() => !window.__systemUI.state.busy && document.getElementById("error").textContent.includes("Synthetic concession storage failure"));
      assert.equal(await page.locator("#concessionDialog").evaluate(element => element.open), false);
      assert.equal(posts.filter(post => post.route === "concede").length, 0, "A failed local journal save must not send a concession.");
      await capture("storage-failure", "Recover a visible failed local journal save; no mutation was sent.");
      await page.evaluate(() => { Storage.prototype.setItem = window.__concessionStorage; delete window.__concessionStorage; });
      await open(); assert.equal(await page.locator("#confirmConcession").isEnabled(), true);
      await capture("confirmation-sealed", "Concession remains a player choice while sealed orders await the opponent.");
      let lost = false;
      await page.route("**/api/system/matches/*/concede", async route => {
        if (lost) return route.continue();
        lost = true; const response = await route.fetch(); assert.equal(response.status(), 200); await route.abort("failed");
      });
      await page.locator("#confirmConcession").focus(); await page.keyboard.press("Enter");
      await page.waitForFunction(() => !window.__systemUI.state.busy && window.__systemUI.state.concessionPending);
      await page.reload(); await idle("complete");
      assert.match(await page.textContent("#status"), /Opponent wins \/ YOU CONCEDED/);
      assert.equal(await page.locator("#commitStrip").isVisible(), false, "Completed matches must not still ask the player to wait or seal orders.");
      assert.match(await page.textContent("#error"), /delivery is unconfirmed/);
      await capture("terminal-unconfirmed", "Recognize the terminal result and reconcile the uncertain submission, not resend new orders.");
      await open(); await page.locator("#confirmConcession").focus(); await page.keyboard.press("Enter");
      await page.waitForFunction(() => !window.__systemUI.state.busy && !window.__systemUI.state.concessionPending);
      assert.equal(posts.filter(post => post.route === "concede").length, 1, "Receipt recovery never duplicates an accepted concession.");
      assert.deepEqual(posts.find(post => post.route === "concede").body, { phase: "planning", turn: 0 });
      assert.equal(await page.locator("#openConcession").isVisible(), false);
      await capture("terminal-own", "Read the opponent-win reason with the unchanged 0:0 extraction score.");
      await page.evaluate(player => sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player)),
        { matchId: made.matchId, ...made.players.b, url });
      await page.reload(); await idle("complete");
      assert.match(await page.textContent("#status"), /YOUR FLEET WINS \/ OPPONENT CONCEDED/);
      await capture("terminal-opponent", "See the public opponent-concession win without manufactured extractions.");
      assert.equal(await page.locator("#postMatchRestartTutorial").isVisible(), false);
      await page.evaluate(() => {
        const { state, render } = window.__systemUI;
        state.view = { ...state.view, outcome: null };
        render();
      });
      assert.match(await page.textContent("#phaseReadout"), /Your fleet wins: outcome reason unavailable/);
      await capture("terminal-no-reason", "Retain the winner without inventing a missing reason.");
      await page.getByRole("link", { name: "Watch replay" }).press("Enter");
      await page.waitForFunction(() => window.replayState?.().index && window.replayState().frame);
      assert.equal(page.url(), url + "/replays.html?id=" + made.matchId);
      await capture("replay", "Review the saved chronological concession in the delivered-evidence perspective.");
      await page.locator("#map").focus(); await page.keyboard.press("End");
      await page.waitForFunction(() => window.replayState().frame?.phase === "complete");
      assert.match(await page.textContent("#outcomeRows"), /concession/i);
      assert.equal((await call("b")).outcome.reason, "concession");
      made = await create();
      await page.evaluate(player => sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player)),
        { matchId: made.matchId, ...made.players.b, url });
      await page.goto(url + "/system.html"); await idle("deployment");
      await page.locator("#deploy").click();
      const newA = await call("a"); await call("a", "deploy", { plan: newA.plan });
      await idle("planning"); await page.locator("#continueRemaining").click(); await page.locator("#roll").click();
      await page.waitForFunction(() => window.__systemUI.state.view.submitted && !window.__systemUI.state.busy);
      await call("a", "concede", { phase: "planning", turn: 0 });
      await idle("complete");
      assert.match(await page.textContent("#status"), /YOUR FLEET WINS \/ OPPONENT CONCEDED/);
      await capture("waiting-opponent-notified", "A sealed waiting player learns the public terminal result without another simulation turn.");
      assert.deepEqual(errors, []);
      await fs.writeFile(path.join(root, "measurements.json"), JSON.stringify({ viewport: { width: 1920, height: 1080 }, measures, posts, pageErrors: errors }, null, 2));
      t.diagnostic(JSON.stringify({ retainedArtifacts: root, matchId: made.matchId }));
    } finally { await browser?.close(); server.closeAllConnections(); await server.shutdown({ timeoutMs: 5000 }); }
  });
