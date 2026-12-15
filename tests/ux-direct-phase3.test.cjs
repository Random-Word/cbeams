"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { once } = require("node:events"), { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises"), path = require("node:path");
const { launch } = require("./helpers/browser.cjs"), { createGameServer } = require("../game-server.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
const output = path.resolve(".test-work/ux-phase3");

async function drill(t, preset) {
  const logDir = path.join(output, `match-${randomUUID()}`);
  const server = createGameServer({ logDir });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(`http://127.0.0.1:${server.address().port}/system.html?preset=${preset}`);
  await page.waitForFunction(preset => window.__systemUI?.state.view?.preset === preset, preset);
  const show = () => page.getByRole("button", { name: "Show me" }).click();
  const marker = (kind, id) => page.evaluate(({ kind, id }) => {
    const r = document.getElementById("map").getBoundingClientRect();
    const m = window.__systemUI.state.markers.find(m => m.kind === kind && (id == null || m.id === id));
    return m && { x: r.left + m.x, y: r.top + m.y };
  }, { kind, id });
  const drag = async (control, p, shift = false) => {
    const box = await control.boundingBox();
    assert.ok(box && p);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    if (shift) await page.keyboard.down("Shift");
    await page.mouse.down();
    await page.mouse.move(p.x, p.y, { steps: 10 });
    await page.mouse.up();
    if (shift) await page.keyboard.up("Shift");
  };
  const shot = async name => {
    await page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.standingPreviewing);
    await page.locator("#orderConfirmPill").waitFor({ state: "hidden" });
    await page.mouse.move(1350, 90);
    await page.screenshot({ path: path.join(output, name), animations: "disabled" });
  };
  return { page, show, marker, drag, shot };
}
const marked = (page, selector) => page.locator(selector).and(page.locator(".adjutant-ping-target-tutorial"));

test("Shields: compact laser designation and map evidence stay inspectable beside live tutorial controls", { skip: !chromium }, async t => {
  const { page, show, marker, drag, shot } = await drill(t, "drill-shields-weapons-v1");
  const shield = '#moduleArcHandles [data-system="shield"][data-arc-control="heading"]';
  await show();
  await marked(page, shield).first().waitFor();
  assert.equal(await page.locator("#planning").isVisible(), false);
  const [active, cross] = await page.evaluate(() => {
    const tracks = window.__systemUI.state.view.contacts.filter(c => c.kind === "track");
    return [tracks.find(c => c.channel !== "passive-cross-fix"), tracks.find(c => c.channel === "passive-cross-fix")].map(c => c.id);
  });
  const grip = page.locator("#shipLaserTarget"), target = await marker("contact", active);
  await drag(grip, target);
  await drag(grip, await marker("contact", cross), true);
  const designation = await grip.getAttribute("aria-label");
  assert.match(designation, /C\d+(?:[-.]\d+)?\s*·\s*~\d+% \+1/);
  assert.doesNotMatch(designation, /…|\.\.\./);
  assert.ok(await grip.evaluate(e => e.scrollWidth <= e.clientWidth));
  assert.ok((await grip.getAttribute("data-tip")).includes(active));
  await grip.hover();
  await page.getByRole("tooltip").filter({ hasText: active }).waitFor();
  const contact = await marker("contact", cross);
  await page.mouse.move(contact.x, contact.y);
  const evidence = page.locator("#contactBands");
  await evidence.waitFor();
  assert.ok((await evidence.getAttribute("aria-label")).includes(cross));
  assert.match(await evidence.innerText(), /Cross-fix[\s\S]*\d+ rays · [\d,.]+ km baseline/);
  const labels = await page.evaluate(() => window.__systemUI.state.labelBounds.map(b => b.text));
  assert.ok(labels.some(label => /^C\d+(?:[-.]\d+)? · [\d.]+s$/.test(label)));
  assert.ok(labels.some(label => /^±[\d.]+ km$/.test(label)));
  assert.doesNotMatch(labels.join("\n"), /Contact a-training|rays|km baseline/);
  await drag(page.locator(shield).first(), target);
  await page.locator("#map").press("w");
  const sync = '#moduleArcHandles [data-arc-control="sync"]';
  await page.locator(sync).waitFor();
  await show();
  await marked(page, sync).waitFor();
  assert.equal(await page.locator("#planning").isVisible(), false);
  await shot("p3-shields-clean.png");
  await page.evaluate(id => {
    const { state, render } = window.__systemUI, { view } = state;
    const original = view.contacts.find(c => c.id === id);
    state.view = { ...view, contacts: [...view.contacts, { ...original, id: id.replace(/-\d+-(\d+)$/, "-9-$1"), y: original.y + 120 }] };
    render();
  }, active);
  assert.match(await grip.innerText(), /C1-\d+/);
  assert.ok(await page.evaluate(() => window.__systemUI.state.labelBounds.some(b => /^C9-\d+ ·/.test(b.text))));
});

test("Blockade: EW cues stay on the map and layer disclosure keeps cross-layer evidence visible", { skip: !chromium }, async t => {
  const { page, show, marker, drag, shot } = await drill(t, "drill-blockade-v1");
  const rows = page.locator("#layerStrips .layer-strip:visible"), expand = page.locator("#openLayerDetails");
  assert.equal(await rows.count(), 3);
  assert.equal(await expand.getAttribute("aria-expanded"), "false");
  await expand.click();
  assert.equal(await rows.count(), 3);
  assert.equal(await page.locator("#layerVisibility [data-faded-layer]:visible").count(), 3);
  await expand.press("Enter");
  assert.equal(await page.locator("#fleetPopover").isVisible(), false);
  await page.evaluate(() => {
    const { state, draw } = window.__systemUI, { view } = state;
    state.view = { ...view, rollout: { causes: [{ layer: 1, reason: "reachable-contact" }] },
      own: view.own.map(s => s.name === "Watch North" ? { ...s, layer: 2 } : s) };
    draw();
  });
  assert.equal(await rows.count(), 3);
  assert.match(await page.locator('#layerStrips [data-layer="1"]').getAttribute("aria-label"), /alert/);
  assert.match(await page.locator('#layerStrips [data-layer="2"]').getAttribute("aria-label"), /1 own ship/);
  await page.evaluate(() => {
    const { state, draw } = window.__systemUI;
    state.view = { ...state.view, rollout: null, own: state.view.own.map(s => ({ ...s, layer: 0 })) };
    draw();
  });
  assert.equal(await rows.count(), 3);

  const ew = '#moduleArcHandles [data-system="deceiver"]';
  await show();
  await marked(page, `${ew}[data-arc-control="stub"]`).waitFor();
  assert.equal(await page.locator("#planning").isVisible(), false);
  const labels = await page.evaluate(() => window.__systemUI.state.labelBounds.map(b => b.text));
  assert.doesNotMatch(labels.join("\n"), /NO RANGE|rays|km baseline/, "localized rays still exist but are not labelled as bearing-only");
  const fixes = await page.evaluate(() => window.__systemUI.state.view.contacts.filter(c =>
    c.kind === "track" && c.channel === "passive-cross-fix").map(c => c.id));
  await drag(page.locator(`${ew}[data-arc-control="stub"]`).first(), await marker("contact", fixes[0]));
  await drag(page.locator(`${ew}[data-arc-control="stub"]`).first(), await marker("contact", fixes[1]));
  assert.equal(await page.locator(`${ew}[data-arc-control="heading"]`).count(), 2);
  await show();
  await marked(page, `${ew}[data-arc-control="heading"]`).first().waitFor();
  await shot("p3-blockade-clean.png");
  const unresolved = await page.evaluate(() => {
    const { state, draw } = window.__systemUI, { view } = state;
    const ray = view.contacts.find(c => c.kind === "bearing" && state.markers.some(m => m.id === c.id));
    const nearby = [0, .04].map((offset, i) => ({ ...ray, id: `bearing-unresolved-${i}`,
      crossFix: undefined, bearing: ray.bearing + offset }));
    state.view = { ...view, contacts: [...view.contacts, ...nearby] };
    draw();
    const geom = state.markers.filter(m => nearby.some(c => c.id === m.id)).length;
    const labels = state.labelBounds.map(b => b.text).filter(s => s.includes("NO RANGE"));
    state.view = view; draw();
    return { geom, labels };
  });
  assert.equal(unresolved.geom, 2, "each delivered bearing keeps its map geometry");
  assert.equal(unresolved.labels.length, 1, "nearby unresolved azimuths share one no-range label");
  assert.match(unresolved.labels[0], /^BRG \d+° · NO RANGE$/);
  await page.locator("#shipRevert").click();
  await page.locator("#shipEw").click();
  await page.locator("#effect").selectOption("conceal");
  await page.locator("#closeSocket").click();
  await show();
  await marked(page, `${ew}[data-arc-control="split"]`).waitFor();
  assert.equal(await page.locator("#planning").isVisible(), false);
});

test("Navigation: local burn precision and regroup commands distinguish matching, transfer and merge", { skip: !chromium }, async t => {
  const { page, show, marker, shot } = await drill(t, "drill-nav-regroup-v1");
  const tender = await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.name === "Tender").id);
  const orders = page.locator("#shipOrders"), menu = page.getByRole("menu");
  await show();
  await marked(page, "#shipOrders").waitFor();
  await orders.press("Enter");
  assert.match(await menu.innerText(), /Rendezvous…[\s\S]*Dock & merge…/);
  assert.equal(await page.locator("#shipRegroup").isVisible(), true);
  assert.doesNotMatch(await menu.innerText(), /Join fleet/i);
  await menu.getByRole("menuitem", { name: /Add burn/ }).press("Enter");
  const chip = page.locator("#burnAnnotation"), heading = page.locator("#mapBurnHeading");
  await chip.waitFor();
  const vector = await marker("burn") || await marker("leg-vector");
  await page.mouse.move(vector.x, vector.y);
  await page.mouse.down();
  await page.mouse.move(vector.x - 56, vector.y + 48, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.standingPreviewing);
  await show();
  await marked(page, "#burnAnnotation").waitFor();
  await chip.press("Enter");
  assert.match(await heading.inputValue(), /^-?\d+\.\d$/);
  const popover = await page.locator("#burnPrecision").boundingBox(), hull = await marker("ship", tender);
  assert.ok(hull.x < popover.x || hull.x > popover.x + popover.width || hull.y < popover.y || hull.y > popover.y + popover.height);
  await shot("p3-regroup-clean.png");
  await heading.fill("-134.87315");
  await page.keyboard.press("Escape");
  await chip.press("Enter");
  assert.equal(await heading.inputValue(), "-134.87315");
  await page.keyboard.press("Escape");
  await page.mouse.click(hull.x, hull.y, { button: "right" });
  await menu.getByRole("menuitem", { name: /^Rendezvous\b/ }).waitFor();
  await menu.getByRole("menuitem", { name: /Dock & merge into Tender/ }).waitFor();
  assert.doesNotMatch(await menu.innerText(), /Join fleet/i);
});
