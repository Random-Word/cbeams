"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { createAdjutantService } = require("../adjutant-service.cjs");
const Tutorial = require("../tutorial-scenario.js");
const { launch } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "/Users/rstory/Repositories/primer/node_modules/playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

async function checkDock(page) {
  const layout = await page.evaluate(() => {
    const card = document.getElementById("tutorialCard").getBoundingClientRect();
    const dock = document.getElementById("adjutantDock").getBoundingClientRect();
    const occupied = document.querySelectorAll(["#fleetBuilder :is(.assembly-field,.module-palette,.cluster-modules)",
      "#scale", "#commitStrip", "#layerStack", ".time-scrubber", "#adjutantPanel"].join(","));
    const overlap = [...occupied].filter(el => el.checkVisibility({ checkVisibilityCSS: true })).filter(el => {
      const r = el.getBoundingClientRect();
      return Math.min(r.right, card.right) > Math.max(r.left, card.left) &&
        Math.min(r.bottom, card.bottom) > Math.max(r.top, card.top);
    }).map(el => el.id || el.className);
    return { left: card.left, width: card.width, gap: dock.top - card.bottom, overlap,
      header: document.querySelector(".tutorial-header").getBoundingClientRect().height };
  });
  assert.equal(layout.left, 12);
  assert.ok(layout.width <= 364 && layout.gap >= 6 && layout.header === 32, JSON.stringify(layout));
  assert.deepEqual(layout.overlap, []);
}

test("Ember Watch guides editable assembly and the first accepted planning boundary at 1920×1080", { skip: !chromium, timeout: 90000 }, async t => {
  const logDir = path.resolve(".test-work", `tutorial-ui-${randomUUID()}`);
  const shots = path.resolve(".test-work", "tutorial-ui-verify");
  let prompt, facet;
  const adjutant = createAdjutantService({ logDir, model: "test-model",
    ttsSynthesizer: () => fs.readFile(path.join(__dirname, "../audio/adjutant/standby.mp3")),
    sessionFactory: async options => {
      const sessionId = randomUUID();
      return { sessionId, async sendAndWait(input) {
        prompt = input.prompt;
        const get = options.tools.find(tool => tool.name === "inspect_situation");
        const result = await get.handler({ facet: "tutorial" }, { sessionId });
        facet = JSON.parse(result.textResultForLlm);
        return { data: { content: "Fit the capture rig to Extractor." } };
      }, async close() {} };
    } });
  const server = createGameServer({ logDir, liveReplay: false, adjutant });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0);
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", event => { if (event.type() === "error") errors.push(`${event.text()} ${event.location().url}`); });
  await page.addInitScript(() => {
    window.tutorialClips = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.includes("/audio/adjutant/tutorial-")) window.tutorialClips.push(this.src.split("/").pop());
      return play.call(this);
    };
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  await page.goto(`${base}/system.html`);
  assert.equal(await page.locator("#tutorialCard").isVisible(), false);
  await page.locator("#introTutorial").click();
  await page.locator('body[data-phase="deployment"] #tutorialCard').waitFor();
  assert.match(await page.locator("#budget").textContent(), /122\s*\/\s*125/);
  assert.equal(await page.locator("#fleetBuilder [data-vessel]").count(), 6);
  await page.locator(".tutorial-title").hover();
  await page.locator("#tutorialConditions").waitFor();
  assert.match(await page.locator("#tutorialConditions").innerText(), /Capture rig.*Deployed/s);
  await page.locator("#adjutantLog").getByText(/Type in my panel or hold V to speak/).waitFor();
  assert.equal(await page.locator("#adjutantPanel").isVisible(), true);
  await checkDock(page);
  await fs.mkdir(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, "tutorial-deploy.png"), animations: "disabled" });

  await page.getByRole("button", { name: "Show me" }).click();
  await page.locator(".adjutant-control-ping").filter({ hasText: "Fleet builder" }).waitFor();
  const [chat] = await Promise.all([
    page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/adjutant/chat")),
    page.getByRole("button", { name: "Ask Adjutant about this lesson" }).click(),
  ]);
  const context = chat.postDataJSON().uiContext.tutorial;
  assert.deepEqual(context, { version: 1, presetId: Tutorial.PRESET_ID, activeStepId: "fit-deploy",
    observedIds: [], skippedIds: [], blockerCode: "MISSING_CAPTURE_MODULE", evidenceRef: null, coaching: "guided" });
  await page.locator("#adjutantLog").getByText("Fit the capture rig to Extractor.").waitFor();
  assert.match(prompt, /"activeStepId":"fit-deploy"/);
  assert.equal(facet.goal, "Fit & Deploy");
  assert.deepEqual(facet.conditions.map(chip => chip.met), [false, false]);

  const palette = page.locator('[data-palette="capture"]');
  await palette.focus();
  await page.keyboard.press("Space");
  await page.locator('[data-vessel="a-drill-1"]').focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.getElementById("deploy").getAttribute("aria-disabled") !== "true");
  await page.locator("#deploy").click();
  await page.locator('body[data-phase="planning"] .tutorial-title').filter({ hasText: "2/6 · Chart a Transit" }).waitFor();
  assert.equal(await page.locator(".tutorial-pips li").first().getAttribute("data-status"), "complete");
  await page.locator("#adjutantLog").getByText(/^Fleet deployed\. The target site/).waitFor();
  await page.waitForFunction(() => window.tutorialClips.includes("tutorial-chart-transit.mp3"), null, { timeout: 20000 });
  assert.equal(await page.locator("#adjutantPanel").isVisible(), true);
  await page.mouse.move(1300, 520);
  await checkDock(page);
  await page.screenshot({ path: path.join(shots, "tutorial-planning.png"), animations: "disabled" });
  assert.deepEqual(errors, []);

  const boot = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await boot.goto(`${base}/system.html?preset=${Tutorial.PRESET_ID}`);
  await boot.locator('body[data-phase="deployment"] #tutorialCard').waitFor();
  await boot.reload();
  await boot.locator('body[data-phase="deployment"] #tutorialCard').waitFor();
  assert.equal(new URL(boot.url()).searchParams.has("preset"), false);
});
