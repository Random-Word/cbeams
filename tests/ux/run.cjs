#!/usr/bin/env node
"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), { performance } = require("node:perf_hooks");
const { createGameServer } = require("../../game-server.cjs");
const { launch } = require("../helpers/browser.cjs");
const { createContext } = require("./helpers.cjs"), { report } = require("./report.cjs");
const { collectNotices, checkWarnings, planDiagnostics } = require("./warnings.cjs");
const names = ["deployment-assembly", "deployment-keyboard", "deployment-arc-positions", "deployment-solver", "planning-select-and-plot", "layer-navigation", "capture-timeline",
  "gateway-transit-continue", "relay-guard-prototype", "intercept-verbs", "orbit-altitude-drag", "orbit-hazard-recovery", "regroup-split-merge", "regroup-keyboard", "meetup-continue-split", "time-scrubber", "emergency-power"];
const root = path.resolve(__dirname, "../..");
function playwright() {
  try { return require(process.env.PLAYWRIGHT || "playwright"); }
  catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; return null; }
}
function viewport(value) {
  if (!/^\d+x\d+$/.test(value)) throw Error("Viewport must be WIDTHxHEIGHT (minimum 1920x1080)");
  const [width, height] = value.split("x").map(Number);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1920 || height < 1080)
    throw Error("Minimum supported viewport is 1920x1080");
  return { width, height };
}
function parse(args) {
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--headed") opts.headed = true;
    else if (["--scenario", "--out", "--viewport", "--slow"].includes(arg)) {
      if (!args[i + 1] || args[i + 1].startsWith("--")) throw Error(`Missing value for ${arg}`);
      const v = args[++i];
      if (arg === "--scenario") opts.names = v.split(",");
      if (arg === "--out") opts.out = v;
      if (arg === "--viewport") opts.viewport = viewport(v);
      if (arg === "--slow") { opts.slow = Number(v); if (!Number.isFinite(opts.slow) || opts.slow < 0) throw Error("--slow must be nonnegative milliseconds"); }
    } else throw Error(`Unknown option: ${arg}`);
  }
  return opts;
}
async function run(options = {}) {
  const pw = playwright();
  if (!pw) return { status: "skipped", reason: "Playwright unavailable; set PLAYWRIGHT to an existing package." };
  const selected = options.names || names;
  for (const name of selected) if (!names.includes(name)) throw Error(`Unknown scenario ${name}; choose ${names.join(", ")}`);
  const out = path.resolve(options.out || path.join(root, "ux-runs", new Date().toISOString().replace(/:/g, "-")));
  await fs.mkdir(out, { recursive: true });
  // Never overwrite an earlier review.
  const reservation = await fs.open(path.join(out, "manifest.json"), "wx"); await reservation.close();
  const manifest = { version: 1, createdAt: new Date().toISOString(), status: "running", scenarios: [] };
  const server = createGameServer({ logDir: path.join(out, "logs") });
  let browser;
  try {
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await launch(pw, { headless: !options.headed });
    for (const name of selected) {
      const scenario = require(`./scenarios/${name}.cjs`);
      const size = options.viewport || scenario.viewport || { width: 1920, height: 1080 };
      const v = viewport(`${size.width}x${size.height}`);
      const context = await browser.newContext({ viewport: { width: v.width, height: v.height },
        recordVideo: { dir: path.join(out, "video"), size: { width: v.width, height: v.height } } });
      await context.route("**/favicon.ico", route => route.fulfill({ status: 204 }));
      let caption = "Preparing scenario";
      await context.exposeFunction("__uxGetCaption", () => caption);
      await context.addInitScript(require("./overlay.cjs"));
      const origin = performance.now(), page = await context.newPage(), video = page.video();
      page.setDefaultTimeout(15000);
      const s = { name, task: scenario.task, decision: scenario.decision, viewport: { ...v }, status: "passed", steps: [], errors: [] };
      manifest.scenarios.push(s);
      const now = () => Math.round(performance.now() - origin);
      page.on("pageerror", e => s.errors.push({ type: "pageerror", message: e.message, offsetMs: now() }));
      page.on("console", m => { if (m.type() === "error") s.errors.push({ type: "console", message: m.text(), offsetMs: now() }); });
      const ctx = createContext(page, url, out, name, { slow: options.slow ?? 180 }); ctx.url = url;
      let failed = false;
      try {
        try { await scenario.setup(ctx); }
        catch (e) {
          s.setupError = e.message; s.status = "failed"; failed = true;
          s.setupScreenshot = await ctx.shot("setup-failure").catch(() => null);
        }
        for (let i = 0; i < scenario.steps.length; i++) {
          const step = scenario.steps[i], check = typeof step.expect === "function" ? step.expect : step.expect?.check;
          const expectedWarnings = typeof step.expect === "object" ? step.expect.warnings || [] : [];
          const record = { caption: step.caption, startMs: now(), endMs: now(), status: failed ? "skipped" : "passed", screenshots: [], screenshot: null,
            expectation: { warnings: expectedWarnings.map(String), check: check?.toString() || null }, notices: [], warnings: [] };
          s.steps.push(record);
          if (failed) continue;
          const before = ctx.screenshots.length;
          let stepError;
          try {
            caption = `Step ${i + 1}/${scenario.steps.length}: ${step.caption}`;
            await page.evaluate(text => window.__uxCaption?.(text), caption);
            await ctx.pause(200); await step.run(ctx);
            if (check) await check(ctx);
            await ctx.pause(300);
          } catch (e) { stepError = e; }
          try {
            record.notices = await collectNotices(page);
            const checked = checkWarnings(record.notices, expectedWarnings);
            record.warnings = checked.warnings; record.missingWarnings = checked.missingWarnings;
            if (checked.error) { record.warningError = checked.error; stepError ||= new Error(checked.error); }
            if (stepError || record.warnings.length) record.planDiagnostics = await planDiagnostics(page);
          } catch (e) { stepError ||= e; }
          if (stepError) {
            record.status = s.status = "failed"; record.error = stepError.message; failed = true;
            await ctx.shot(`step-${i + 1}-failure`).catch(() => {});
            await ctx.pause(2200).catch(() => {});
          } else if (step.shot) await ctx.shot(`step-${i + 1}`);
          record.endMs = now(); record.screenshots = ctx.screenshots.slice(before);
          record.screenshot = record.screenshots[0] || null;
        }
        if (s.setupError) await ctx.pause(2200).catch(() => {});
        if (s.errors.length) s.status = "failed";
      } finally {
        s.screenshots = ctx.screenshots; s.durationMs = now();
        await context.close();
        const file = `${name}.webm`; await video.saveAs(path.join(out, file)); await video.delete(); s.video = file;
        await report(out, manifest);
      }
    }
    manifest.status = manifest.scenarios.every(s => s.status === "passed") ? "passed" : "failed";
  } catch (e) { manifest.status = "failed"; manifest.error = e.message; throw e; }
  finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await report(out, manifest);
  }
  return { ...manifest, out };
}
if (require.main === module) {
  Promise.resolve().then(() => run(parse(process.argv.slice(2)))).then(result => {
    console.log(result.out || result.reason);
    for (const s of result.scenarios || []) console.log(`${s.status.toUpperCase()} ${s.name}${s.setupError ? ": " + s.setupError : ""}`);
    if (result.status === "failed") process.exitCode = 1;
  }).catch(e => { console.error(e.stack); process.exitCode = 1; });
}
module.exports = { run, parse, playwright };
