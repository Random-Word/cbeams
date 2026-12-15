"use strict";
const { launch, startGameAgainstAutopilot } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { publish } = require("../game-defect.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

function labelLayoutMatches() {
  const { labelBounds: labels } = window.__systemUI.state, ctx = document.querySelector("canvas").getContext("2d");
  ctx.save();
  const measured = labels.length > 0 && labels.every(l => {
    ctx.font = l.font;
    return Math.abs(l.w - ctx.measureText(l.text).width - 8) < .001;
  });
  ctx.restore();
  return measured && labels.every((a, i) => labels.slice(i + 1).every(b =>
    a.x >= b.x + b.w || a.x + a.w <= b.x || a.y >= b.y + b.h || a.y + a.h <= b.y));
}

test("late self-hosted fonts repaint measured map labels; shared surfaces retain usable focus and targets", { skip: !chromium }, async () => {
  const dir = path.resolve(".test-work", `visual-foundation-${process.pid}`);
  const server = createGameServer({ logDir: dir });
  let browser, release;
  const heldFonts = new Promise(resolve => { release = resolve; });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.addInitScript(() => {
      window.__foundationLabels = new Map();
      const fillText = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
        window.__foundationLabels.set(String(text), { font: this.font, shadowBlur: this.shadowBlur });
        if (window.__foundationLabels.size > 256) window.__foundationLabels.delete(window.__foundationLabels.keys().next().value);
        return fillText.call(this, text, ...args);
      };
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.route("**/fonts/*.woff2", async route => { await heldFonts; await route.continue(); });
    await page.goto(origin + "/system.html", { waitUntil: "domcontentloaded" });
    await page.click("#setupOptions > summary");
    await page.click('[data-open-dialog="scenarioDialog"]');
    await startGameAgainstAutopilot(page);
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "deployment");
    assert.equal(await page.evaluate(() => document.fonts.check('11px "IBM Plex Mono"')), false);
    release();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(labelLayoutMatches);
    const fonts = await page.evaluate(() => ({
      loaded: [...document.fonts].every(font => font.status === "loaded"),
      ui: getComputedStyle(document.body).fontFamily,
      canvas: document.querySelector("canvas").getContext("2d").font,
    }));
    assert.equal(fonts.loaded, true);
    assert.match(fonts.ui, /^"IBM Plex Sans Condensed"/);
    assert.match(fonts.canvas, /^500 12px "IBM Plex Sans Condensed"/);
    assert.ok(await page.evaluate(() => ["ALLIED ENTRY", "OPPOSING ENTRY"].every(text => {
      const label = window.__foundationLabels.get(text);
      return label?.font.startsWith('500 12px "IBM Plex Sans Condensed"') && label.shadowBlur > 0;
    })));
    await page.keyboard.press("Tab");
    await page.locator("[data-vessel]").first().focus();
    assert.equal(await page.locator("[data-vessel]").first().evaluate(el => getComputedStyle(el).outlineStyle), "solid");
    await page.click("#setupOptions > summary");
    const rows = page.locator("#setupOptions .menu-content > :is(button,a):visible, #setupOptions .menu-content > details > summary");
    const menuStyles = await rows.evaluateAll(elements => elements.map(el => {
      const r = el.getBoundingClientRect(), s = getComputedStyle(el);
      return { x: r.x, width: r.width, height: r.height, padding: s.paddingLeft, color: s.color,
        font: s.font, border: s.borderWidth, background: s.backgroundColor };
    }));
    assert.equal(menuStyles.length, 10);
    assert.ok(menuStyles.every(s => s.height >= 30 && s.border === "0px" && s.background === "rgba(0, 0, 0, 0)"));
    assert.match(menuStyles[0].font, /13px.*"IBM Plex Sans Condensed"/);
    assert.equal(menuStyles[0].color, "rgb(212, 249, 255)");
    assert.ok(menuStyles.every(s => JSON.stringify(s) === JSON.stringify(menuStyles[0])), "menu actions, links and disclosure have the same row geometry and type");
    await page.keyboard.press("Tab");
    const activeStyles = [];
    for (let i = 0; i < await rows.count(); i++) {
      await rows.nth(i).hover(); await rows.nth(i).focus();
      activeStyles.push(await rows.nth(i).evaluate(el => {
        const s = getComputedStyle(el);
        return { color: s.color, background: s.backgroundColor, outline: s.outlineStyle };
      }));
    }
    assert.ok(activeStyles.every(s => s.color === menuStyles[0].color && s.background !== menuStyles[0].background && s.outline === "solid"));
    assert.ok(activeStyles.every(s => JSON.stringify(s) === JSON.stringify(activeStyles[0])), "every row has the same hover and keyboard-focus treatment");
    await page.click("#setupOptions > summary");
    await page.locator('#deploy[aria-disabled="false"]').waitFor();
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning" && !window.__systemUI.state.busy);
    const c = require("./ux/helpers.cjs").createContext(page, origin, dir, "foundation", { slow: 0 });
    for (const step of require("./ux/scenarios/planning-select-and-plot.cjs").steps.slice(0, 4)) await step.run(c);
    await page.locator("#flightReadout").click();
    assert.ok(await page.evaluate(labelLayoutMatches), "sans names and mono measurements use their own collision widths");
    const { name, velocity } = await page.evaluate(() => {
      const { state } = window.__systemUI, painted = window.__foundationLabels;
      const hull = state.labelBounds.find(l => l.hullId === state.plot.shipId);
      return { name: painted.get(hull?.text), velocity: [...painted].find(([text]) => /^v .* km\/s · .*°$/.test(text))?.[1] };
    });
    assert.ok(name && velocity, "the current hull name and velocity were painted");
    assert.match(name.font, /^500 12px "IBM Plex Sans Condensed"/);
    assert.match(velocity.font, /^12px "IBM Plex Mono"/);
    assert.ok(name.shadowBlur > 0 && velocity.shadowBlur > 0, "both label roles retain the halo");
    await page.keyboard.press("Escape");
    assert.ok(await page.evaluate(() => {
      const panel = document.querySelector(".planner").getBoundingClientRect(), time = document.querySelector("#timeScrubber").getBoundingClientRect();
      return panel.right <= time.left || panel.left >= time.right || panel.bottom <= time.top || panel.top >= time.bottom;
    }), "larger burn measurements cannot obscure the time instrument");
    assert.ok(await page.locator(".measurement-value").evaluateAll(values => values.every(el => el.scrollWidth <= el.clientWidth)));
    const matchId = await page.evaluate(() => window.__systemUI.state.view.matchId);
    assert.equal((await server.waitForSave(matchId)).state, "durable");
    await server.waitForLiveReplay();
    await publish({ matchId, side: "a", report: { summary: "Stopped replay fixture" } }, { logDir: dir });
    await page.goto(origin + "/replays.html");
    await page.waitForSelector("#archiveDialog[open]");
    await page.evaluate(() => document.fonts.ready);
    for (const selector of ["#unfinished", '#archiveDialog a', "#closeArchive"])
      assert.ok((await page.locator(selector).boundingBox()).height >= 24, selector);
    await page.check("#unfinished");
    await page.locator("#matches button").first().click();
    await page.waitForFunction(id => window.replayState()?.matchId === id && window.replayState().frame &&
      window.__foundationLabels.has("a-1"), matchId);
    const replayName = await page.evaluate(() => window.__foundationLabels.get("a-1"));
    assert.match(replayName.font, /^500 12px "IBM Plex Sans Condensed"/);
    assert.ok(replayName.shadowBlur > 0);
    assert.ok(await page.evaluate(() => [...window.__foundationLabels].some(([text, label]) =>
      text.includes("local km") && label.font.startsWith('12px "IBM Plex Mono"'))));
    await page.click("#help");
    assert.ok((await page.locator("#helpDialog a").boundingBox()).height >= 24);
    assert.ok(await page.locator("#helpDialog").evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.click("#closeHelp");
    assert.equal(await page.locator("#forensicPanel").isVisible(), false);
    await page.click("#forensic");
    assert.ok((await page.locator("#forensicPanel summary").first().boundingBox()).height >= 24);
    await page.click("#forensic");
    assert.equal(await page.locator("#play svg").count(), 1);
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await page.locator("#play").evaluate(el => getComputedStyle(el).animationName), "none");
  } finally {
    release();
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
