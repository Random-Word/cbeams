"use strict";
const { findMapObject } = require("./helpers/browser.cjs");
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), S = require("../system-model.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

const root = path.join(__dirname, "..", ".test-work", "split-ux");
const parent = "a-1", split = "#regroupClusters .new-cluster";
const cluster = id => `#regroupClusters [data-cluster="${id}"]`;
const heading = id => `${cluster(id)} [data-vessel]`;
const moduleAt = (id, kind) => `${cluster(id)} [data-module="${kind}"]`;
const state = page => page.evaluate(() => {
  const { groups, reconfigure, continued, held, selected, markers, layerDrawing, draftError, paths } = window.__systemUI.state;
  return { groups, reconfigure, continued, held, selected: [...selected], markers, drawn: layerDrawing.paths, draftError, paths };
});
const ready = page => page.waitForFunction(() => !window.__systemUI.state.previewing);
async function drag(page, from, to) {
  const a = page.locator(from).first(), b = page.locator(to).first();
  await a.waitFor(); await b.waitFor();
  const p = await a.boundingBox(), q = await b.boundingBox();
  await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2);
  await page.mouse.down();
  await page.mouse.move(q.x + q.width / 2, q.y + q.height / 2, { steps: 12 });
  await page.mouse.up();
  await ready(page);
}
async function fixture(t, options) {
  const browser = await launch({ chromium });
  t.after(() => browser.close());
  const world = S.create(1573, 12, options);
  for (const side of ["a", "b"]) S.deploy(world, side, S.initialPlan(side, world.entryBearings[side], world.arrival));
  const names = { "a-1": "Tender", "a-2": "Corvette", "a-3": "Pathfinder", "a-5": "Cargo" };
  for (const ship of world.ships) if (names[ship.id]) ship.name = names[ship.id];
  world.turn = 1;
  for (const [i, ship] of world.ships.entries()) Object.assign(ship, { layer: ship.side === "a" ? 2 : 1,
    x: 120000 + i * 12000, y: 12000 + i * 15000, vx: 10, vy: 0 });
  S.remember(world);
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [], submissions = [];
  page.on("pageerror", e => errors.push(e.stack));
  page.on("console", message => { if (message.type() === "error" && !message.text().startsWith("Failed to load resource:")) errors.push(message.text()); });
  const observe = () => ({ ...S.observe(world, "a"), matchId: "split-fixture", submitted: false });
  await page.route("http://split.test/**", async route => {
    if (await require("./ux/font-route.cjs")(route)) return;
    const url = new URL(route.request().url()), name = path.basename(url.pathname);
    if (url.pathname.startsWith("/api/")) {
      try {
        const body = route.request().postDataJSON();
        let value = observe();
        if (name === "preview") value = S.preview(world, "a", body.command, { horizon: body.horizon });
        if (name === "orders") {
          S.validateCommands(world, "a", body.command, { requireAll: true });
          S.validateSubmission(world, "a", body.command);
          submissions.push(body.command);
          S.applyCommands(world, "a", body.command);
          await S.advance(world, body.command.duration);
          value = observe();
        }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(value) });
      } catch (e) {
        await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: e.message, issues: e.issues }) });
      }
    } else if (/^[a-z0-9-]+\.(js|css|html)$/.test(name)) {
      let content = await fs.readFile(path.join(__dirname, "..", name), "utf8");
      if (name === "system.html") content = content.replace('<script src="system.js">',
        '<script>window.CBEAMS_BUILD={id:"fixture"};</script><script src="system.js">');
      await route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body: content });
    } else await route.fulfill({ status: 404, body: "" });
  });
  await page.addInitScript(() => localStorage.setItem("cbeams-system-player", JSON.stringify({
    matchId: "split-fixture", side: "a", token: "fixture", url: location.origin
  })));
  await page.goto("http://split.test/system.html");
  await page.waitForFunction(() => window.__systemUI?.state.view?.turn === 1 && !window.__systemUI.state.busy);
  await findMapObject(page, parent);
  await page.locator("#map").press("g");
  await page.locator(split).waitFor();
  await fs.mkdir(root, { recursive: true });
  return { page, errors, submissions, world };
}
async function makeSplit(page) {
  const drive = await page.locator(moduleAt(parent, "drive")).first().getAttribute("data-physical-id");
  const sensor = await page.locator(moduleAt(parent, "sensor")).getAttribute("data-physical-id");
  await page.locator(moduleAt(parent, "drive")).first().click({ modifiers: ["Shift"] });
  await page.locator(moduleAt(parent, "sensor")).press("Shift+Space");
  await drag(page, moduleAt(parent, "drive"), split);
  const [op] = (await state(page)).reconfigure;
  assert.deepEqual(op.moduleIds, [drive, sensor]);
  return { child: op.childId, drive, sensor };
}

test("regroup edits one detachment, reassigns exact modules and dissolves siblings with undo",
  { skip: !chromium, timeout: 90000 }, async t => {
    const { page, errors } = await fixture(t);
    const { child, drive, sensor } = await makeSplit(page);
    assert.equal(await page.locator(`${cluster(child)} [data-module]`).count(), 2);
    assert.equal(await page.locator("#physicalModules").count(), 0);
    await page.mouse.move(8, 8);
    await page.screenshot({ path: path.join(root, "split-multi-module-cluster.png") });
    assert.equal(await page.locator(`${cluster(child)} [data-physical-id="${sensor}"]`).count(), 1);
    assert.equal(await page.locator(`${cluster(parent)} [data-physical-id="${sensor}"]`).count(), 0);
    await drag(page, moduleAt(parent, "drive"), split);
    const second = (await state(page)).reconfigure[1];
    assert.notEqual(second.childId, child);
    assert.match(await page.locator(heading(child)).textContent(), /detached 1/i);
    assert.match(await page.locator(heading(second.childId)).textContent(), /detached 2/i);
    await drag(page, moduleAt(child, "sensor"), heading(second.childId));
    assert.deepEqual((await state(page)).reconfigure.map(op => op.moduleIds), [[drive], [...second.moduleIds, sensor]]);
    await page.click("#continueRemaining");
    assert.ok((await state(page)).continued.includes(second.childId));
    await drag(page, moduleAt(second.childId, "sensor"), heading(parent));
    await drag(page, moduleAt(second.childId, "drive"), heading(parent));
    assert.deepEqual((await state(page)).reconfigure.map(op => op.childId), [child]);
    assert.ok(!(await state(page)).continued.includes(second.childId));
    await page.locator("#map").press("Control+z");
    await ready(page);
    assert.equal((await state(page)).reconfigure.length, 2);
    await page.locator("#map").press("Control+Shift+z");
    await ready(page);
    assert.equal((await state(page)).reconfigure.length, 1);
    await drag(page, moduleAt(parent, "sensor"), split);
    const third = (await state(page)).reconfigure[1].childId;
    await drag(page, heading(third), heading(child));
    assert.deepEqual((await state(page)).reconfigure.map(op => op.moduleIds), [[drive, sensor]]);
    await drag(page, heading(child), heading(parent));
    assert.deepEqual((await state(page)).reconfigure, []);

    await page.mouse.click(1200, 350, { button: "right" });
    await page.getByRole("menuitem", { name: /Waypoint here/ }).click();
    await ready(page);
    assert.ok((await state(page)).groups.some(g => g.flight && g.shipIds.includes(parent)));
    if (!await page.locator(split).isVisible()) await page.locator("#map").press("g");
    const newer = await makeSplit(page);
    await page.click("#undoTarget");
    await ready(page);
    assert.deepEqual((await state(page)).reconfigure.map(op => op.childId), [newer.child]);
    assert.equal((await state(page)).groups.length, 0);
    assert.deepEqual(errors, []);
  });

async function burn(page, degrees) {
  await page.locator("#shipOrders").press("Enter");
  await page.getByRole("menuitem", { name: /Add burn/ }).press("Enter");
  await page.locator("#burnAnnotation").click();
  await page.locator("#mapBurnHeading").fill(String(degrees));
  await page.keyboard.press("Escape");
  await ready(page);
  assert.equal((await state(page)).draftError, null);
}
test("cluster and sibling selection stage distinct burns, preview at projected strength, and execute both at seal",
  { skip: !chromium, timeout: 90000 }, async t => {
    const { page, errors, submissions, world } = await fixture(t);
    const { child } = await makeSplit(page);
    const unaddressed = { duration: 60, continue: S.observe(world, "a").own.map(s => s.id), groups: [], reconfigure: (await state(page)).reconfigure };
    assert.throws(() => S.validateSubmission(world, "a", unaddressed),
      e => e.issues?.some(i => i.code === "SHIP_UNADDRESSED" && i.shipId === child));
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "true");
    await page.click("#awaitingRosterToggle");
    await page.click(`[data-awaiting-ship="${child}"]`);
    assert.deepEqual((await state(page)).selected, [child]);
    await findMapObject(page, parent);
    await page.locator("#map").press("g");
    await page.click(heading(child), { modifiers: ["Shift"] });
    assert.deepEqual(new Set((await state(page)).selected), new Set([parent, child]));
    await findMapObject(page, child);
    assert.deepEqual((await state(page)).selected, [child]);
    assert.equal(await page.locator("#shipSiblings").inputValue(), child);
    await burn(page, -90);
    await page.selectOption("#shipSiblings", parent);
    await burn(page, 90);
    const orders = (await state(page)).groups;
    await findMapObject(page, "a-3");
    await page.locator("#shipOrders").press("Enter");
    await page.getByRole("menuitem", { name: /Edit flight/ }).press("Enter");
    await page.locator("#planning").waitFor();
    assert.equal(await page.locator("#planning").getAttribute("data-subject"), "a-3");
    assert.match(await page.locator("#socketTitle").textContent(), /Pathfinder/);
    assert.equal(await page.getByText(/Tender/, { exact: false }).and(page.locator("#planning :visible")).count(), 0);
    const box = await page.locator("#planning").boundingBox();
    assert.ok(box.width <= 290 && box.height <= 360, JSON.stringify(box));
    t.diagnostic(`Pathfinder Flight socket ${box.width}×${box.height}px`);
    assert.equal(await page.locator("#orderConfirmPill").isVisible(), false, "Tender feedback does not follow Pathfinder");
    await page.screenshot({ path: path.join(root, "pathfinder-flight-after-tender-split.png") });
    await findMapObject(page, parent);
    assert.equal(await page.locator("#planning").isVisible(), false);
    assert.deepEqual((await state(page)).groups, orders);
    await page.selectOption("#shipSiblings", child);
    const draft = await state(page);
    assert.equal(draft.groups.length, 2);
    for (const id of [child, parent]) assert.ok(draft.drawn.some(p => p.id === id && p.state === "draft"));
    const labels = await page.evaluate(id => window.__systemUI.state.labelBounds.filter(l =>
      l.hullId === id || /(?:PLANNED|SEPARATION).*detached/i.test(l.text)).map(l => l.text), child);
    assert.equal(labels.length, 1, JSON.stringify(labels));
    for (const id of [parent, child]) {
      const xy = await page.evaluate(id => {
        const label = window.__systemUI.state.labelBounds.find(l => l.hullId === id);
        const rect = document.getElementById("map").getBoundingClientRect();
        return { x: rect.left + label.x + label.w / 2, y: rect.top + label.y + label.h / 2 };
      }, id);
      await page.mouse.click(xy.x, xy.y);
      assert.deepEqual((await state(page)).selected, [id]);
    }
    assert.ok(draft.markers.some(m => m.id === child && ["burn", "leg-vector"].includes(m.kind)));
    await page.mouse.move(8, 8);
    await page.screenshot({ path: path.join(root, "split-both-ordered.png") });
    await page.locator("#map").press("g");
    await drag(page, moduleAt(child, "drive"), heading(parent));
    assert.match(await page.locator("#orderConfirmPill[data-rejected]").textContent(), /detached.*drive|drive.*detached/i);
    const kept = await state(page);
    assert.deepEqual(kept.reconfigure, draft.reconfigure, "Rejected regroup leaves the split intact.");
    assert.deepEqual(kept.groups, draft.groups, "Rejection leaves both burns intact.");
    assert.deepEqual(kept.paths, draft.paths, "Rejection leaves both forecasts intact.");
    assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "true");
    assert.equal((await state(page)).draftError, null);
    await page.click("#undoRegroup");
    await ready(page);
    assert.ok(!(await state(page)).groups.some(g => g.shipIds.includes(child)));
    assert.ok(!(await state(page)).selected.includes(child));
    await page.locator("#map").press("Control+z");
    await ready(page);
    assert.deepEqual((await state(page)).groups, draft.groups);
    await page.selectOption("#duration", "60");
    await ready(page);
    await page.click("#continueRemaining");
    await page.click("#roll");
    await page.waitForFunction(() => window.__systemUI.state.view?.turn === 2);
    assert.equal(submissions.length, 1);
    assert.deepEqual(submissions[0].groups, draft.groups);
    const accepted = S.observe(world, "a");
    assert.ok(accepted.own.find(s => s.id === parent).vy > 15, "parent followed the +90° burn");
    assert.ok(accepted.own.find(s => s.id === child).vy < -15, "child followed the −90° burn");
    assert.deepEqual(errors, []);
  });

test("fixed command slots and cancellable strip Orders do not stage a screen-coordinate destination",
  { skip: !chromium, timeout: 35000 }, async t => {
    const { page, errors } = await fixture(t);
    await page.keyboard.press("Escape");
    const geometry = () => page.locator("#shipCommandStrip").evaluate(el => {
      const { x, height, width } = el.getBoundingClientRect();
      return { height, width, slots: [...el.querySelectorAll(":scope > button")].map(b => {
        const r = b.getBoundingClientRect();
        return [b.id, r.x - x, r.width, r.height];
      }) };
    });
    const initial = await geometry();
    t.diagnostic(`Command strip ${initial.width}×${initial.height}px; slot offsets ${initial.slots.map(slot => slot[1]).join(", ")}px`);
    assert.ok(initial.height > 38 && initial.height <= 72, "hardware fits in one compact row");
    assert.deepEqual(initial.slots.map(row => row.slice(1)),
      Array.from({ length: 13 }, (_, i) => [155 + 30 * i, 30, 30]));
    assert.equal(await page.locator("#shipWeapons").getAttribute("aria-disabled"), "true");
    for (const id of ["a-3", "a-2", "a-5", "a-6"]) {
      await findMapObject(page, id);
      assert.deepEqual(await geometry(), initial);
    }
    await page.click("#shipWeapons");
    assert.equal(await page.locator("#shipWeapons").getAttribute("aria-pressed"), "false");
    assert.deepEqual(await geometry(), initial);
    await page.evaluate(() => {
      const { state, loadSelection, render } = window.__systemUI;
      state.selected.add("a-2"); state.selected.add("a-1"); loadSelection(); render();
    });
    assert.deepEqual(await geometry(), initial);
    assert.equal(await page.locator("#shipWeapons").getAttribute("aria-pressed"), "mixed");
    assert.equal(await page.locator("#shipWeapons .slot-eligibility").textContent(), "2/3");
    assert.match(await page.locator("#shipWeapons").getAttribute("data-tip"), /Tender: No operational lasers/);
    const before = (await state(page)).groups;
    for (const [label, mode] of [["Meet / Form here", "formation"], ["Transit…", "transit"]]) {
      await page.locator("#shipOrders").press("Enter");
      await page.getByRole("menuitem", { name: label }).press("Enter");
      assert.equal(await page.evaluate(() => window.__systemUI.state.orderPick?.verb), mode);
      assert.deepEqual((await state(page)).groups, before);
      await page.keyboard.press("Escape");
      assert.equal(await page.evaluate(() => window.__systemUI.state.orderPick), null);
      assert.deepEqual((await state(page)).groups, before);
    }
    assert.deepEqual(errors, []);
  });

test("direct map gesture stages a vector in one drag and EW projects directly",
  { skip: !chromium, timeout: 35000 }, async t => {
    const { page, errors } = await fixture(t, { rulesVersion: 21 });
    await findMapObject(page, "a-3");
    const before = (await state(page)).groups;
    const { x, y } = await page.evaluate(() => {
      const { state, transform } = window.__systemUI;
      const point = transform().point(state.view.own.find(hull => hull.id === "a-3"));
      const { left, top } = document.querySelector("#map").getBoundingClientRect();
      return { x: left + point.x, y: top + point.y };
    });
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.down(modifier);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 95, y - 95, { steps: 6 });
    assert.deepEqual((await state(page)).groups, before);
    await page.mouse.up();
    await page.keyboard.up(modifier);
    await ready(page);
    const [leg] = (await state(page)).groups.find(g => g.shipIds.includes("a-3")).flight.legs;
    assert.equal(leg.mode, "burn");
    const rotation = await page.evaluate(() => window.__systemUI.state.viewRotation);
    assert.ok(Math.abs(leg.heading + rotation - Math.PI / 4) < 1e-8);
    await page.click("#shipEw");
    await page.locator("#effect").selectOption("conceal");
    const ew = await page.locator("#planning").evaluate(el => {
      const rect = el.getBoundingClientRect(), strip = document.querySelector("#shipCommandStrip").getBoundingClientRect();
      const body = el.querySelector(".planner-body");
      return { width: rect.width, height: rect.height, overflow: body.scrollHeight - body.clientHeight,
        position: { x: rect.x, y: rect.y }, strip: { x: strip.x, y: strip.y, width: strip.width, height: strip.height },
        bands: el.querySelectorAll('[data-band-action="project"]').length,
        overlapsStrip: rect.right > strip.left && rect.left < strip.right && rect.bottom > strip.top && rect.top < strip.bottom };
    });
    t.diagnostic(`EW socket ${ew.width}×${ew.height}px; overflow ${ew.overflow}px`);
    assert.ok(ew.width <= 290 && ew.height <= 360, JSON.stringify(ew));
    assert.equal(ew.overflow, 0);
    assert.equal(ew.bands, 7);
    assert.equal(ew.overlapsStrip, false, JSON.stringify(ew));
    await page.screenshot({ path: path.join(root, "ew-seven-band-socket.png") });
    const project = page.getByRole("button", { name: /Project Drive band/ });
    await project.click();
    const patch = (await state(page)).groups.find(g => g.shipIds.includes("a-3")).systems.deceiver;
    assert.ok(patch.projectBands.includes("drive"));
    assert.ok(!patch.concealBands.includes("drive"));
    await page.click("#shipCaptain");
    const briefing = page.locator("#captainDirective");
    await briefing.fill("Protect the extraction route.");
    await briefing.evaluate(el => { el.setSelectionRange(8, 22); window.__systemUI.render(); });
    assert.deepEqual(await briefing.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, 8, 22]);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#planning").isVisible(), false);
    assert.equal(await page.locator("#shipCaptain").evaluate(el => el === document.activeElement), true);
    assert.deepEqual(errors, []);
  });
