"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createGameServer } = require("../game-server.cjs");
const { defaultOrders } = require("../game-model.js");
const { clearMapSelection, launch } = require("./helpers/browser.cjs");
const { BLOCK_CATALOG } = require("../squadron-schema.js");

let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const root = path.resolve(".test-work", "squadron-ui");
const screenDir = path.join(root, "squadron-ui-screenshots");
const viewport = { width: 1920, height: 1080 };
const overlap = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
const button = (page, name) => page.getByRole("button", { name, exact: true });

async function fixture(t) {
  const dir = path.join(root, randomUUID()), server = createGameServer({ logDir: dir });
  let browser;
  t.after(async () => {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`, headers = { "Content-Type": "application/json" };
  const html = await (await fetch(url + "/system.html")).text();
  const { token } = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const created = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { ...headers, "X-Cbeams-Token": token }, body: JSON.stringify({ seed: 1573, budget: 35,
      controllers: { a: "external", b: "external" } }) });
  const match = await created.json();
  assert.equal(created.status, 201, JSON.stringify(match));
  async function call(side, action = "", body) {
    const response = await fetch(`${url}/api/system/matches/${match.matchId}${action ? "/" + action : ""}`, {
      headers: { ...headers, Authorization: `Bearer ${match.players[side].token}` },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  }
  const fits = [
    ["Probe", { drive: 3, sensor: 1 }],
    ["Jammer", { drive: 3, deceiver: 1 }],
    ["Missile", { drive: 3, warhead: 1 }],
    ["Gunship", { drive: 5, laser: 2, shield: 1 }],
    ["Extractor", { drive: 5, capture: 1 }],
  ];
  for (const side of ["a", "b"]) {
    const { arrival } = await call(side);
    await call(side, "deploy", { plan: { bearing: arrival.bearing, heading: arrival.bearing + Math.PI, speed: 0,
      ships: fits.map(([name, modules], i) => ({ id: `${side}-${i}`, name, modules, offset: (i - 2) * 950, systems: defaultOrders() })) } });
  }
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.addInitScript(player => {
    localStorage.setItem("cbeams-system-player", JSON.stringify(player));
    if (!localStorage.getItem("cbeams-system-display"))
      localStorage.setItem("cbeams-system-display", JSON.stringify({ autoPlayTurns: false }));
  }, { ...match.players.a, matchId: match.matchId, url });
  const assets = page.waitForResponse(response => /\/squadron-schema\.js$/.test(response.url()));
  await page.goto(url + "/system.html");
  assert.equal((await assets).ok(), true);
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
  return { page, pageErrors, call };
}

async function frameFleet(page) {
  await page.evaluate(() => {
    const { state, draw } = window.__systemUI, ship = state.view.own.find(s => s.id === "a-2");
    state.layer = ship.layer;
    state.camera = { x: ship.x, y: ship.y, radius: 1000 };
    draw();
  });
}
async function marker(page, id) {
  return page.evaluate(id => {
    const { x, y } = window.__systemUI.state.markers.find(m => m.kind === "ship" && m.id === id);
    const map = document.querySelector("#map").getBoundingClientRect();
    return { x: x + map.left, y: y + map.top };
  }, id);
}
async function selectShip(page, id) {
  const { x, y } = await marker(page, id);
  await page.mouse.click(x, y);
}
async function commitGeometry(page) {
  return page.locator("#commitStrip").evaluate(el => [el, ...el.children].filter(child => child.getBoundingClientRect().width)
    .map(child => [child.id, ...["x", "y", "width", "height"].map(key => child.getBoundingClientRect()[key])]));
}
async function capture(page, name) {
  await fs.mkdir(screenDir, { recursive: true });
  await page.screenshot({ path: path.join(screenDir, `${name}.png`) });
}
async function canvasSquadronMarks(page) {
  return page.evaluate(() => {
    const proto = CanvasRenderingContext2D.prototype, stroke = proto.stroke, fillText = proto.fillText;
    const links = [], tags = new Set();
    proto.stroke = function (...args) {
      const dash = this.getLineDash().join(",");
      if (["6,4", "2,4"].includes(dash) && /^rgba\((100, 232, 255|52, 138, 255|255, 189, 56), /.test(this.strokeStyle))
        links.push(dash);
      return stroke.apply(this, args);
    };
    proto.fillText = function (text, ...args) {
      if (["LEAD · SPOT", "JAM", "STRK"].includes(text)) tags.add(text);
      return fillText.call(this, text, ...args);
    };
    try { window.__systemUI.draw(); }
    finally { proto.stroke = stroke; proto.fillText = fillText; }
    return { links, tags: [...tags].sort() };
  });
}

test("forms, stages, seals and undoes a squadron from the planning map", { skip: !chromium, timeout: 90000 }, async t => {
  const { page, pageErrors, call } = await fixture(t);
  await page.evaluate(() => document.fonts.ready.then(() => null));
  await frameFleet(page);
  const baseline = await commitGeometry(page), requests = [];
  page.on("request", request => {
    const action = new URL(request.url()).pathname.split("/").at(-1);
    if (["validate", "orders"].includes(action) && request.method() === "POST")
      requests.push({ action, ...request.postDataJSON() });
  });
  const commands = page.getByRole("group", { name: "Squadron commands" }),
    dialog = page.getByRole("dialog", { name: "Squadron editor" });
  assert.equal(await commands.isVisible(), false);
  assert.equal(await dialog.isVisible(), false);
  await selectShip(page, "a-0");
  assert.equal(await commands.isVisible(), false);
  await page.keyboard.down("Shift");
  await selectShip(page, "a-1");
  await selectShip(page, "a-2");
  await page.keyboard.up("Shift");
  const form = button(page, "Form squadron");
  await form.waitFor();
  assert.equal(await form.getAttribute("aria-keyshortcuts"), "S");
  await page.keyboard.press("s");
  await dialog.waitFor();
  assert.equal(await page.getByLabel("Squadron name").evaluate(e => e === document.activeElement), true);
  await page.getByLabel("Squadron name").fill("Unsaved");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await form.evaluate(e => e === document.activeElement), true);
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.squadrons), []);

  await form.click();
  await button(dialog, "Standoff Salvo").click();
  for (const [ship, role] of [["Probe", "spotter"], ["Jammer", "jammer"], ["Missile", "striker"]])
    await button(dialog, `Cycle role for ${ship}: ${role}`).waitFor();
  assert.equal(await button(dialog, "Set Probe as leader").getAttribute("aria-pressed"), "true");
  await page.getByLabel("Squadron name").fill("Nightglass");
  await page.getByLabel("Objective type").selectOption("contact");
  assert.equal(await page.getByLabel("Squadron objective").locator("option").allTextContents().then(options => options[0]), "No delivered contacts");
  await page.getByLabel("Objective type").selectOption("body");
  await button(dialog, "Stage Squadron").click();
  assert.match(await page.locator("#squadronEditorError").textContent(), /Choose an objective/);
  const bodyId = (await call("a")).bodies.find(body => body.id !== "star").id;
  await page.getByLabel("Squadron objective").selectOption(bodyId);
  const array = dialog.getByRole("button", { name: /^Geometry Triangulate Array/ });
  await array.click();
  await dialog.getByLabel("Standoff (km)", { exact: true }).fill("6230");
  assert.match(await array.textContent(), /6,230 km/);
  const blocks = page.getByLabel("Add block");
  assert.deepEqual(await blocks.locator("optgroup").evaluateAll(groups => groups.map(group => group.label)),
    ["Geometry", "Sensing", "EW", "Combat", "Strike", "Mission", "Custom"]);
  assert.equal(await blocks.locator("optgroup option").count(), Object.keys(BLOCK_CATALOG).length);
  await blocks.selectOption("focus-fire-cue");
  const toggle = button(dialog, "Disable Focus Fire Cue");
  await toggle.click();
  assert.equal(await button(dialog, "Enable Focus Fire Cue").getAttribute("aria-pressed"), "false");
  await dialog.locator(".squadron-editor-body").evaluate(el => el.scrollTo(0, 0));

  const editor = await dialog.boundingBox();
  assert.ok(editor.width <= 420 && editor.height <= viewport.height * .72 &&
    editor.x >= 0 && editor.y >= 0 && editor.x + editor.width <= viewport.width && editor.y + editor.height <= viewport.height);
  assert.ok(!overlap(editor, await page.locator("#commitStrip").boundingBox()));
  for (const id of ["a-0", "a-1", "a-2"]) {
    const { x, y } = await marker(page, id);
    assert.ok(!overlap(editor, { x: x - 12, y: y - 12, width: 24, height: 24 }), `${id} must remain visible`);
  }
  const icon = await button(dialog, "Set Probe as leader").boundingBox();
  assert.deepEqual([icon.width, icon.height], [30, 30]);
  assert.deepEqual(await commitGeometry(page), baseline);
  t.diagnostic(`1920×1080; editor ${editor.width}×${Math.round(editor.height)} px; icons ${icon.width}×${icon.height} px; commit geometry unchanged`);
  await capture(page, "01-editor-open");

  await blocks.selectOption("custom");
  const script = dialog.getByLabel("JavaScript source");
  assert.equal(await script.evaluate(e => e === document.activeElement), true);
  await dialog.getByLabel("Name", { exact: true }).fill("Review");
  await dialog.getByLabel("Priority", { exact: true }).fill("53");
  await script.fill("sq => ({state:{watch:sq.params.watch}})");
  const config = dialog.getByLabel("JSON config (optional)");
  await config.fill("{");
  await button(dialog, "Stage Squadron").click();
  assert.match(await page.locator("#squadronEditorError").textContent(), /JSON config is invalid/);
  assert.equal(await config.inputValue(), "{");
  await config.fill('{"watch":true}');
  await button(dialog, "Stage Squadron").click();
  await dialog.waitFor({ state: "hidden" });
  await button(commands, "Edit squadron").waitFor();
  assert.equal(await commands.getAttribute("data-draft"), "");
  const [op] = await page.evaluate(() => window.__systemUI.state.squadrons);
  assert.equal(op.name, "Nightglass");
  assert.equal(op.blocks.find(b => b.type === "triangulate-array").params.standoffKm, 6230);
  assert.equal(op.blocks.find(b => b.type === "focus-fire-cue").enabled, false);
  const custom = op.blocks.find(b => b.type === "custom");
  assert.equal(custom.priority, 53);
  assert.deepEqual(custom.params, { name: "Review", source: "sq => ({state:{watch:sq.params.watch}})", config: { watch: true } });
  assert.deepEqual(await canvasSquadronMarks(page), { links: ["6,4", "6,4"], tags: ["JAM", "LEAD · SPOT", "STRK"] });
  await capture(page, "02-staged-selected");
  const radii = await page.evaluate(id => {
    const { state, draw } = window.__systemUI;
    const { x, y } = window.TacticalUI.timeProjection.bodyPose(state.view.bodies, id, state.view.time);
    state.layer = 0;
    state.camera = { x, y, radius: 12000 };
    const map = document.querySelector("#map"), proto = CanvasRenderingContext2D.prototype, arc = proto.arc;
    const seen = new Set();
    proto.arc = function (x, y, radius, ...rest) {
      if (this.canvas === map && this.getLineDash().join(",") === "6,4" &&
        Math.abs(x - map.clientWidth / 2) < 1 && Math.abs(y - map.clientHeight / 2) < 1)
        seen.add(Math.round(radius * 24000 / map.clientHeight));
      return arc.call(this, x, y, radius, ...rest);
    };
    try { draw(); } finally { proto.arc = arc; }
    return [...seen].sort((a, b) => a - b);
  }, bodyId);
  assert.deepEqual(radii, [5500, 6230], "only configured standoff rings, centred on the public body");
  await frameFleet(page);
  const overlay = page.getByRole("button", { name: "Squadrons (C)", exact: true });
  await overlay.click();
  assert.deepEqual(await canvasSquadronMarks(page), { links: [], tags: [] });
  await overlay.click();
  assert.deepEqual(await commitGeometry(page), baseline);

  await page.reload();
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
  await frameFleet(page);
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.squadrons), [op]);
  assert.equal(await commands.getAttribute("data-draft"), "");

  await page.locator("#continueRemaining").click();
  await page.locator('#roll[aria-disabled="false"]').waitFor();
  await page.locator("#roll").click();
  await page.waitForFunction(() => window.__systemUI.state.view.submitted);
  assert.deepEqual(requests.map(({ action }) => action), ["validate", "orders"]);
  assert.deepEqual(requests[0].command.squadrons, [op]);
  assert.deepEqual(requests[1].command.squadrons, [op]);
  const b = await call("b");
  await call("b", "orders", { turn: b.turn, command: { duration: 60, groups: [], continue: b.own.map(s => s.id) } });
  await page.waitForFunction(() => window.__systemUI.state.view.turn === 1 && window.__systemUI.state.mapEpoch === null);
  assert.equal((await call("a")).squadrons[0].id, op.createId);
  await clearMapSelection(page);
  assert.equal(await commands.isVisible(), false);
  await frameFleet(page);
  await selectShip(page, "a-0");
  const chip = page.locator("#squadronChip");
  assert.equal(await chip.textContent(), "Nightglass · spotter · stage");
  assert.deepEqual(await canvasSquadronMarks(page), { links: ["2,4", "2,4"], tags: ["JAM", "LEAD · SPOT", "STRK"] });
  await capture(page, "03-standing-after-turn");

  await button(commands, "Edit squadron").press("Enter");
  await page.getByLabel("Squadron phase").selectOption("engage");
  await button(dialog, "Stage Squadron").click();
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.squadrons), [{ kind: "set-phase", id: op.createId, phase: "engage" }]);
  await button(commands, "Select all squadron members").press("Enter");
  assert.equal(await page.evaluate(() => window.__systemUI.state.selected.size), 3);
  await selectShip(page, "a-0");
  await button(commands, "Dissolve squadron").click();
  assert.equal(await commands.isVisible(), false);
  assert.deepEqual(await page.evaluate(() => window.__systemUI.state.squadrons), [{ kind: "remove", id: op.createId }]);
  await page.locator("#undoTarget").press("Enter");
  assert.match(await chip.textContent(), /Nightglass · spotter · engage/);
  await page.locator("#clearOrders").press("Enter");
  assert.equal(await chip.textContent(), "Nightglass · spotter · stage");
  assert.deepEqual(pageErrors, []);
});
