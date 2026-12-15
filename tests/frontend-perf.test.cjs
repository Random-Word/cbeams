"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { launch, findMapObject } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const captains = "drill-captains-v1";
const options = { skip: !chromium, timeout: 60000 };

async function fixture(t) {
  const logDir = path.resolve(".test-work", `frontend-perf-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    const perf = window.perfProbe = { draws: 0, placements: 0, hits: 0, workerPreviews: 0, saves: 0 };
    const patch = (proto, method, count) => {
      const original = proto[method];
      proto[method] = function (...args) { count(this, ...args); return original.apply(this, args); };
    };
    patch(CanvasRenderingContext2D.prototype, "clearRect", ctx => { if (ctx.canvas.id === "map") perf.draws++; });
    patch(Element.prototype, "getBoundingClientRect", element => {
      if (element.matches(".adjutant-control-ping")) perf.placements++;
    });
    patch(Document.prototype, "elementFromPoint", () => { perf.hits++; });
    patch(Storage.prototype, "setItem", (store, key) => {
      if (store === localStorage && key.startsWith("cbeams-system-draft:")) perf.saves++;
    });
    if (window.Worker) patch(Worker.prototype, "postMessage", (_worker, message) => {
      if (message.type === "preview") perf.workerPreviews++;
    });
    document.addEventListener("pointerdown", e => { window.dragPointer = e.pointerId; }, true);
  });
  const url = `http://127.0.0.1:${server.address().port}/system.html`;
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  async function open(preset, phase = "planning") {
    await page.goto(`${url}?preset=${preset}`);
    await page.waitForFunction(({ preset, phase }) => {
      const s = window.__systemUI?.state;
      return s?.view?.preset === preset && s.view.phase === phase && !s.previewing && !s.standingPreviewing && !s.busy;
    }, { preset, phase });
    await frames();
  }
  return { page, open, frames, errors };
}
const probe = page => page.evaluate(() => window.perfProbe);

for (const watch of [false, true]) test(`typing a ${watch ? "watch" : "standing"} briefing does not paint or forecast, and flushes before reload and seal`, options, async t => {
  const { page, open, frames, errors } = await fixture(t);
  let httpPreviews = 0;
  page.on("request", req => { if (new URL(req.url()).pathname.endsWith("/preview")) httpPreviews++; });
  await open(captains);
  await findMapObject(page, "Sentinel");
  await page.locator("#shipCaptain").click();
  if (watch) {
    await page.locator("#captainPosture").selectOption("ai-watch");
    await page.waitForFunction(() => {
      const state = window.__systemUI.state;
      return !state.previewing && !state.standingPreviewing &&
        state.groups.some(group => window.CbeamsCaptainOrders.isContactWatch(group.captain));
    });
  }
  const field = page.locator("#captainDirective");
  await field.focus();
  await frames();
  const shipStatus = () => page.evaluate(() => ["shipRevert", "undoTarget", "shipHoldContinue", "shipCommandState"]
    .map((id, i) => document.getElementById(id).getAttribute(i < 3 ? "aria-disabled" : "aria-label")));
  const initialStatus = await shipStatus();
  if (!watch) assert.deepEqual(initialStatus, ["true", "true", "false", "Standing orders"]);
  const before = await probe(page), beforeHTTP = httpPreviews;
  const text = "Guard Surveyor; hold fire until ordered.";
  await field.pressSequentially(text[0]);
  assert.deepEqual(await shipStatus(), ["false", "false", "true", "Uncommitted draft"]);
  await field.fill("");
  assert.deepEqual((await shipStatus()).filter((_, i) => i !== 1), initialStatus.filter((_, i) => i !== 1));
  await field.pressSequentially(text, { delay: 10 });
  assert.equal(await field.inputValue(), text);
  // Give any mistakenly scheduled foreground preview or deferred paint time to run.
  await page.waitForTimeout(260);
  const after = await probe(page);
  assert.equal(after.draws - before.draws, 0);
  assert.equal(after.workerPreviews - before.workerPreviews, 0);
  assert.equal(httpPreviews - beforeHTTP, 0);
  assert.ok(after.saves - before.saves <= 2, JSON.stringify({ before, after }));

  await page.reload();
  await page.waitForFunction(text => {
    const s = window.__systemUI?.state;
    return s?.groups.some(g => g.briefing === text) && !s.previewing && !s.standingPreviewing;
  }, text);
  if (!await field.isVisible()) await page.locator("#shipCaptain").click();
  assert.equal(await field.inputValue(), text);
  const continueRemaining = page.locator('#continueRemaining:not([aria-disabled="true"])');
  if (await continueRemaining.count()) await continueRemaining.click();
  const roll = page.locator('#roll:not([aria-disabled="true"])');
  await roll.waitFor();
  // Seal in the same task as the edit: the debounce cannot have fired yet.
  const flushed = await page.evaluate(() => {
    const field = document.querySelector("#captainDirective");
    field.value += "!";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const before = window.perfProbe.saves;
    document.querySelector("#roll").click();
    return window.perfProbe.saves - before;
  });
  assert.equal(flushed, 1, "The latest briefing must be cached before sending the seal");
  await page.waitForFunction(text => {
    const view = window.__systemUI.state.view;
    return view.ownPending?.groups?.some(g => g.briefing === text) ||
      view.own.find(s => s.name === "Sentinel")?.captain?.fleetDirective?.program?.briefing === text;
  }, `${text}!`);
  assert.deepEqual(errors, []);
});

test("a briefing survives a rejected flight preview and hazard Undo records the latest edit", options, async t => {
  const { page, open, errors } = await fixture(t);
  await page.addInitScript(() => { window.Worker = undefined; });
  await open(captains);
  await findMapObject(page, "Sentinel");
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/preview", async route => {
    if (!route.request().postDataJSON().command.groups.some(g => g.flight)) return route.continue();
    await gate;
    await route.fulfill({ status: 422, json: { error: "Flight rejected by fixture" } });
  });
  const pending = page.waitForRequest(req => req.url().endsWith("/preview") &&
    req.postDataJSON().command.groups.some(g => g.flight));
  await page.locator("#shipOrders").press("Enter");
  await page.getByRole("menuitem", { name: /Add burn/ }).press("Enter");
  await pending;
  const text = "Keep Surveyor clear of the bearing.";
  try {
    await page.locator("#shipCaptain").click();
    await page.locator("#captainDirective").fill(text);
  } finally { release(); }
  const draft = () => page.evaluate(() => window.__systemUI.state.groups);
  await page.waitForFunction(() => !window.__systemUI.state.previewing);
  assert.ok((await draft()).some(g => g.briefing === text && !g.flight));
  assert.ok(!(await draft()).some(g => g.flight));
  const hazard = page.locator("#routeHazards [data-hull]").filter({ visible: true });
  await hazard.click();
  const undo = page.locator(".socket-hazard").getByRole("button", { name: "Undo", exact: true });
  await undo.waitFor();
  const amended = `${text} Acknowledge.`;
  // Dispatch both in one browser task so the save debounce cannot mask a missing flush.
  await undo.evaluate((button, briefing) => {
    const field = document.querySelector("#captainDirective");
    field.value = briefing;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    button.click();
  }, amended);
  assert.equal((await draft())[0]?.briefing, text);
  const map = page.locator("#map");
  await map.press("Control+Shift+z");
  assert.equal((await draft())[0]?.briefing, amended);
  assert.deepEqual(errors, []);
});

test("toolbar Undo records pending briefing edits before reverting an older target", options, async t => {
  const { page, open, errors } = await fixture(t);
  await open(captains);
  await findMapObject(page, "Sentinel");
  await page.mouse.click(1200, 350, { button: "right" });
  await page.getByRole("menuitem", { name: /Waypoint here/ }).click();
  await page.waitForFunction(() => !window.__systemUI.state.previewing);
  const draft = () => page.evaluate(() => window.__systemUI.state.groups);
  const prior = await draft();
  assert.ok(prior.some(g => g.flight));
  assert.ok(await page.evaluate(() => window.__systemUI.state.targetUndo.length));
  await page.locator("#shipCaptain").click();
  const undo = page.locator("#undoTarget"), text = "Protect the survey route.";
  await undo.evaluate((button, briefing) => {
    const field = document.querySelector("#captainDirective");
    field.value = briefing;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    button.click();
  }, text);
  assert.deepEqual(await draft(), prior);
  await page.locator("#map").press("Control+Shift+z");
  assert.ok((await draft()).some(g => g.flight && g.briefing === text));
  await page.waitForFunction(() => !window.__systemUI.state.previewing);
  await undo.click();
  assert.deepEqual(await draft(), prior, "Flushed metadata still takes priority over an older target");
  await page.waitForFunction(() => !window.__systemUI.state.previewing);
  await undo.click();
  assert.deepEqual(await draft(), [], "The older target remains undoable");
  assert.deepEqual(errors, []);
});

test("an idle visible tutorial control ping does not poll layout", options, async t => {
  const { page, open, frames, errors } = await fixture(t);
  await open(captains);
  await page.locator("#tutorialCard .tutorial-show").click();
  const tag = page.locator(".adjutant-control-ping.is-tutorial > span").filter({ hasText: "Captain Program" });
  await tag.waitFor();
  await frames();
  const before = (await probe(page)).placements;
  await page.waitForTimeout(350);
  const placements = (await probe(page)).placements - before;
  assert.ok(placements <= 2, `Idle ping measured ${placements} placement reads`);
  assert.ok(await tag.isVisible());
  assert.deepEqual(errors, []);
});

const center = async locator => {
  const { x, y, width, height } = await locator.boundingBox();
  return { x: x + width / 2, y: y + height / 2 };
};
async function burstDrag(page, selector, from, to) {
  // Real pointerdown establishes capture. Deliver 60 moves in six browser frames
  // without waiting for a compositor acknowledgment between each sample.
  await page.evaluate(async ({ selector, from, to }) => {
    const target = document.querySelector(selector);
    for (let frame = 0; frame < 6; frame++) {
      for (let step = frame * 10 + 1; step <= (frame + 1) * 10; step++) {
        const u = step / 60;
        target.dispatchEvent(new PointerEvent("pointermove", {
          bubbles: true, cancelable: true, pointerId: window.dragPointer, pointerType: "mouse",
          isPrimary: true, buttons: 1, clientX: from.x + (to.x - from.x) * u, clientY: from.y + (to.y - from.y) * u,
        }));
      }
      await new Promise(requestAnimationFrame);
    }
  }, { selector, from, to });
}

test("arc and assembly drops paint at frame cadence and cancel without committing", options, async t => {
  const { page, open, frames, errors } = await fixture(t);
  await open("drill-shields-weapons-v1");
  await findMapObject(page, "Aegis");
  const handle = page.locator('#moduleArcHandles [data-system="shield"][data-arc-control="heading"]');
  await handle.waitFor();
  const from = await center(handle);
  const contact = await page.evaluate(() => {
    const { state, transform } = window.__systemUI;
    const contact = state.view.contacts.find(c => c.kind === "track");
    const r = document.querySelector("#map").getBoundingClientRect(), q = transform().point(contact);
    return { id: contact.id, x: q.x + r.left, y: q.y + r.top };
  });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const beforeArc = await probe(page);
  await burstDrag(page, "#moduleArcHandles", from, contact);
  const arcPaints = (await probe(page)).draws - beforeArc.draws;
  assert.ok(arcPaints > 0 && arcPaints <= 25, `Arc paints: ${arcPaints}`);
  await page.mouse.move(contact.x, contact.y);
  await page.mouse.up();
  await page.waitForFunction(id => window.__systemUI.state.groups.some(g =>
    Object.values(g.moduleMissions || {}).some(m => m?.mode === "track" && m.targetId === id)), contact.id);
  await page.waitForFunction(() => !window.__systemUI.state.previewing);
  const staged = await page.evaluate(() => window.__systemUI.state.groups);
  const changedHandle = await center(handle.first());
  await page.mouse.move(changedHandle.x, changedHandle.y);
  await page.mouse.down();
  await burstDrag(page, "#moduleArcHandles", changedHandle, { x: contact.x - 100, y: contact.y - 100 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups), staged);

  await open("relic-tutorial-v1", "deployment");
  const palette = page.locator('#fleetBuilder [data-palette="capture"]');
  const extractor = page.locator('#fleetBuilder [data-vessel="a-drill-1"]');
  const source = await center(palette), target = await center(extractor);
  const captureCount = () => page.evaluate(() => window.__systemUI.state.plan.ships.find(s => s.id === "a-drill-1").modules.capture || 0);
  const installed = await captureCount();
  await page.mouse.move(source.x, source.y);
  await page.mouse.down();
  const beforeAssembly = await probe(page);
  await burstDrag(page, "#fleetBuilder", source, target);
  await frames();
  const afterAssembly = await probe(page);
  assert.ok(afterAssembly.draws - beforeAssembly.draws <= 25, JSON.stringify({ beforeAssembly, afterAssembly }));
  assert.ok(afterAssembly.hits > beforeAssembly.hits && afterAssembly.hits - beforeAssembly.hits <= 25,
    JSON.stringify({ beforeAssembly, afterAssembly }));
  assert.ok(await page.locator(".module-ghost").isVisible());
  assert.match(await page.locator("#fleetBuilder [data-drop-preview]").textContent(), /\+3 → 125\/125 pts/);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await captureCount(), installed);
  assert.equal(await page.locator(".module-ghost, #fleetBuilder .drop-target").count(), 0);
  assert.equal(await page.locator("#fleetBuilder [data-drop-preview]").textContent(), "");

  await page.mouse.move(source.x, source.y);
  await page.mouse.down();
  await burstDrag(page, "#fleetBuilder", source, target);
  await page.mouse.move(target.x, target.y);
  await page.mouse.up();
  assert.equal(await captureCount(), installed + 1);
  assert.equal(await page.locator(".module-ghost, #fleetBuilder .drop-target").count(), 0);
  assert.deepEqual(errors, []);
});
