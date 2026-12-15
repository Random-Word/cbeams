"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createGameServer } = require("../game-server.cjs");
const { fakeProvider } = require("../pattern-compile.cjs");
const { launch, findMapObject, shipOrder } = require("./helpers/browser.cjs");
const Sortie = require("./fixtures/pattern-sortie.cjs");

let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const root = path.resolve(".test-work", "patterns");
const screenDir = path.join(root, "screens", "round8");
const secret = "workshop-test-capability-00000000";
const formation = (key, label, frame, slots) => ({
  key, label, frame, slots, zone: { kind: "box", halfForwardKm: 1600, halfLateralKm: 1900 },
  approach: { timeoutSeconds: 700, positionToleranceKm: 10, velocityToleranceKmS: 1 },
});
const node = (key, leadRole, members, formations, choose = []) => ({
  key, leadRole, members, formations, defaultFormation: formations[0].key, choose,
  recall: { beforeLeadFlight: "recall", timeoutSeconds: 1200 },
});
function fourCorners() {
  const keys = ["ne", "nw", "se", "sw"];
  const slots = keys.map((member, i) => ({ member, forwardKm: i < 2 ? 1100 : -1100, lateralKm: i % 2 ? -1350 : 1350 }));
  const members = keys.map(key => ({ key, part: { kind: "node", node: "picket-node" }, required: true, link: { verbs: ["cue", "recall"] } }));
  return {
    format: "cbeams.pattern/1", title: "Four corners", root: "screen",
    roles: [
      { key: "carrier", label: "Carrier", kit: [{ kind: "drive", count: 8 }, { kind: "capture", count: 1 }], program: {} },
      { key: "picket", label: "Picket", kit: ["deceiver", "laser", "sensor", "drive"].map(kind => ({ kind, count: 1 })), program: {} },
    ],
    nodes: [
      node("screen", "carrier", members, [
        formation("box", "Box", { kind: "leadVelocity" }, slots),
        formation("orbit-three", "Orbit three", { kind: "bodyNormal", bodyInput: "primary" }, slots.slice(0, 3)),
      ], [{ when: { kind: "lowOrbit", bodyInput: "primary", enterAltitudeKm: 60, exitAltitudeKm: 90 }, formation: "orbit-three", dwellSeconds: 10 }]),
      node("picket-node", "picket", [], [formation("station", "Station", { kind: "leadVelocity" }, [])]),
    ],
  };
}
const proposal = () => ({ program: {
  systems: [{ system: "laser", enabled: false }],
  rows: [{ key: "payload", when: { kind: "assignedBandCue", enterMarginKm: 5, exitMarginKm: 10,
    maxAgeSeconds: 12, maxSigmaKm: 20, trigger: "within", band: "warhead", minConfidence: .5 },
  subject: { kind: "self" }, writes: [{ system: "laser", enabled: true }] }],
  doctrines: [{ key: "screen", rows: ["payload"], fuel: 1000 }], doctrine: "screen",
} });
async function fixture(t, provider, localWorkshop = false, options = {}) {
  const dir = path.join(root, `browser-${randomUUID()}`);
  const server = createGameServer({ logDir: path.join(dir, "logs"), ...options,
    patterns: { profiles: [{ directory: path.join(dir, "profile"), workshopCapability: secret }], provider, localWorkshop } });
  let browser;
  t.after(async () => {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  browser = await launch({ chromium });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, acceptDownloads: true });
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  const api = async (route, body) => {
    const response = await fetch(url + "/api/patterns" + route, {
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data)); return data;
  };
  await page.goto(url + "/pattern-workshop.html");
  assert.equal(await page.evaluate(() => window.CBEAMS_BUILD), undefined, "workshop does not receive match credentials");
  return { browser, page, pageErrors, api, url, dir };
}
const byButton = (page, name) => page.getByRole("button", { name, exact: true });

test("assembly distinguishes kits, compares form-up and deploys a selected formation at its ghost positions", { skip: !chromium }, async t => {
  const { page, pageErrors, api, url } = await fixture(t, undefined, true);
  const bundle = Sortie.bundle();
  bundle.roles[1].kit = [{ kind: "drive", count: 1 }];
  bundle.roles[1].program = {};
  const root = bundle.nodes[0];
  root.formations[0].frame = { kind: "leadVelocity" };
  for (const [i, slot] of root.formations[0].slots.entries())
    Object.assign(slot, { forwardKm: i < 2 ? 1100 : -1100, lateralKm: i % 2 ? -1350 : 1350 });
  root.formations[0].zone = { kind: "disc", radiusKm: 1800 };
  const launchable = await api("/import", bundle);
  const outside = structuredClone(bundle);
  outside.title = "Deep offset";
  outside.nodes[0].formations[0].zone.radiusKm = 8000;
  Object.assign(outside.nodes[0].formations[0].slots[0], { forwardKm: 6300, lateralKm: 0 });
  const outsideBand = await api("/import", outside);
  const short = structuredClone(bundle);
  short.title = "Heavy pickets";
  short.roles[1].kit[0].count = 2;
  const shortKit = await api("/import", short);
  bundle.title = "Solo drive kit";
  bundle.roles.pop();
  root.members = [];
  root.formations[0].slots = [];
  const kit = await api("/import", bundle);
  const html = await (await fetch(url + "/system.html")).text();
  const { token } = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const create = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token }, body: JSON.stringify({
      seed: 1573, patternSorties: true, controllers: { a: "external", b: "external" } }) });
  const match = await create.json();
  assert.equal(create.status, 201, JSON.stringify(match));
  const send = async (side, action = "", body) => {
    const response = await fetch(`${url}/api/system/matches/${match.matchId}${action ? "/" + action : ""}`, {
      method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${match.players[side].token}` },
      ...(body && { body: JSON.stringify(body) }),
    });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result)); return result;
  };
  await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
    { ...match.players.a, matchId: match.matchId, url });
  await page.goto(url + "/system.html");
  await page.locator("[data-vessel]").first().click();
  await page.locator("#patternKit > summary").press("Enter");
  await page.locator(`#kitPattern option[value="${kit.id}:${kit.revision}"]`).waitFor({ state: "attached" });
  await page.locator("#kitPattern").selectOption(`${kit.id}:${kit.revision}`);
  const formed = page.locator("#deployFormed");
  await page.waitForFunction(() => /Kit has no detachable slots/.test(document.querySelector("#deployFormed").getAttribute("aria-description")));
  await formed.focus();
  await page.waitForFunction(() => [...document.querySelectorAll('[role="tooltip"]')].some(el => /no detachable slots/.test(el.textContent)));
  await capture(page, "deploy-formed-kit", { keepPointer: true });
  const ghostLabels = () => page.evaluate(() => window.__systemUI.state.labelBounds.map(row => row.text)
    .filter(text => / · (SLOT|EMPTY)$/.test(text)).sort());
  const appearance = () => formed.evaluate(el => {
    const style = getComputedStyle(el);
    return { opacity: Number(style.opacity), border: style.borderColor };
  });
  const geometry = () => page.evaluate(() => {
    const { state, transform, draw } = window.__systemUI, t = transform(), UI = window.TacticalUI;
    const carrier = state.plan.ships.find(s => s.id === state.fleetSelection);
    const canvas = document.querySelector("#map"), ctx = canvas.getContext("2d"), map = canvas.getBoundingClientRect();
    const token = document.querySelector(`[data-vessel="${carrier.id}"]`).getBoundingClientRect();
    const rail = document.querySelector("#fleetBuilder .assembly-field").getBoundingClientRect();
    const start = { x: Math.max(token.right, rail.right) - map.left + 3, y: token.top + token.height / 2 - map.top };
    const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < .001;
    const glyphs = [], glyph = UI.shipGlyph;
    const paths = { beginPath: ctx.beginPath, moveTo: ctx.moveTo, lineTo: ctx.lineTo, stroke: ctx.stroke };
    let path, tether;
    UI.shipGlyph = (center, heading) => {
      const points = glyph(center, heading);
      glyphs.push({ center, nose: points[0] });
      return points;
    };
    ctx.beginPath = function () { path = []; paths.beginPath.call(this); };
    ctx.moveTo = function (x, y) { path?.push({ x, y }); paths.moveTo.call(this, x, y); };
    ctx.lineTo = function (x, y) { path?.push({ x, y }); paths.lineTo.call(this, x, y); };
    ctx.stroke = function (...args) {
      if (path?.length === 2 && near(start, path[0])) tether = path[1];
      paths.stroke.apply(this, args);
    };
    try { draw(); } finally { UI.shipGlyph = glyph; Object.assign(ctx, paths); }
    const entry = state.markers.find(m => m.kind === "arrival-entry" && m.groupId === carrier.arrivalGroup);
    const course = state.markers.find(m => m.kind === "course" && m.groupId === carrier.arrivalGroup);
    const readGhost = ({ anchorX: x, anchorY: y }) => {
      const screen = { x, y }, { nose, center } = glyphs.find(g => near(screen, g.center));
      const heading = Math.atan2(nose.y - center.y, nose.x - center.x);
      return { world: t.world(screen), screen, heading };
    };
    return {
      offset: carrier.offset, entry: { world: t.world(entry), screen: { x: entry.x, y: entry.y },
        heading: Math.atan2(course.y - entry.y, course.x - entry.x) }, tether,
      lead: readGhost(state.labelBounds.find(row => row.text === "LEAD")),
      slots: Object.fromEntries(state.labelBounds.filter(row => row.text.endsWith(" · SLOT"))
        .map(row => [row.text.split(" ")[0], readGhost(row)])),
      rotation: state.viewRotation,
    };
  });
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const headingError = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  const expectReady = async () => {
    await page.locator("#kitPattern").selectOption(`${launchable.id}:${launchable.revision}`);
    await page.waitForFunction(() => /Rated acceleration: stowed .* lead .*Form-up estimate: ≥/s.test(document.querySelector("#kitReadout").dataset.tip));
    assert.equal(await page.locator("#focusDeployFormed").isVisible(), false);
  };
  await expectReady();
  const offsetGeometry = await geometry();
  assert.ok(Math.abs(distance(offsetGeometry.entry.world, offsetGeometry.lead.world) - 2812.5) < 1e-6);
  assert.ok(distance(offsetGeometry.tether, offsetGeometry.lead.screen) < .001, "offset preview owns the roster tether");
  assert.ok(headingError(offsetGeometry.entry.heading, offsetGeometry.lead.heading) < 1e-9);
  await page.locator("#vectorReadout").press("Enter");
  await page.locator("#formationOffset").fill("0");
  await page.getByRole("button", { name: "Close vector editor" }).click();
  await page.locator('#deploy[aria-disabled="false"]').waitFor();
  await page.locator("#kitPattern").selectOption(`${outsideBand.id}:${outsideBand.revision}`);
  const radialReason = /ne: radius 218700 km.*218750.*231250.*Move the slot at least 50 km outward/;
  await page.waitForFunction(source => new RegExp(source).test(document.querySelector("#deployFormed").getAttribute("aria-description")), radialReason.source);
  assert.equal(await formed.getAttribute("aria-disabled"), "true");
  await formed.focus();
  const radialTooltip = page.locator('[role="tooltip"]').filter({ hasText: radialReason });
  await radialTooltip.waitFor();
  const box = await radialTooltip.boundingBox();
  assert.ok(box.width <= 270 && box.x >= 0 && box.x + box.width <= 1920 && box.y + box.height <= 1080);
  await capture(page, "deploy-formed-radial-band", { keepPointer: true });
  await formed.press("Enter");
  assert.doesNotMatch(await page.locator("#kitReadout").innerText(), /Staged/);
  await page.locator("#kitPattern").selectOption(`${shortKit.id}:${shortKit.revision}`);
  const vacancyReasons = ["sw slot empty: transfer missing kit.", "Purchase limit: 8 modules of each kind per ship.",
    "Refund 1 point before buying this kit."];
  await page.waitForFunction(text => document.querySelector("#deployFormed").getAttribute("aria-description")?.includes(text), vacancyReasons[0]);
  assert.deepEqual((await formed.getAttribute("aria-description")).split("; "), vacancyReasons);
  assert.equal(await page.locator("#focusDeployFormed").isVisible(), false);
  assert.deepEqual(await ghostLabels(), ["ne · SLOT", "nw · SLOT", "se · SLOT", "sw · EMPTY"]);
  assert.equal(await formed.getAttribute("aria-disabled"), "true");
  await formed.press("Enter");
  assert.doesNotMatch(await page.locator("#kitReadout").innerText(), /Staged/);
  await formed.hover();
  await page.waitForFunction(text => [...document.querySelectorAll('[role="tooltip"]')].some(el => !el.hidden && el.textContent === text),
    vacancyReasons.join("\n"));
  const disabledAppearance = await appearance();
  await capture(page, "deploy-formed-vacancy", { keepPointer: true });
  await expectReady();
  assert.equal(await formed.getAttribute("aria-disabled"), "false");
  const readyAppearance = await appearance();
  assert.ok(disabledAppearance.opacity <= .5 && readyAppearance.opacity === 1);
  assert.notEqual(disabledAppearance.border, readyAppearance.border);
  const projection = await geometry();
  assert.equal(projection.offset, 0);
  assert.ok(distance(projection.lead.screen, projection.entry.screen) < .001);
  assert.ok(distance(projection.tether, projection.lead.screen) < .001);
  const forwardOffsets = { ne: 1100, nw: 1100, se: -1100, sw: -1100 };
  await capture(page, "deploy-formed-slots");
  await formed.press("Enter");
  await page.waitForFunction(() => document.querySelector("#kitReadout").textContent.includes("Staged"));
  await page.waitForFunction(() => document.querySelector("#deploy").getAttribute("aria-disabled") === "false");
  await page.locator("#focusDeployFormed").press("Enter");
  assert.deepEqual(await ghostLabels(), ["ne · SLOT", "nw · SLOT", "se · SLOT", "sw · SLOT"]);
  await page.locator("#kitReadout").focus();
  const posture = page.locator('[role="tooltip"]').filter({ hasText: /ne: No laser/ });
  await posture.waitFor();
  assert.match(await posture.innerText(), /Lead: .*ne: No laser[\s\S]*sw: No laser/s);
  await capture(page, "deploy-formed-weapons", { keepPointer: true });
  const [panel, header, statusLine, action, focus] = await Promise.all([
    "#kitCallout", "#deployment", "#status", "#deployFormed", "#focusDeployFormed",
  ].map(s => page.locator(s).boundingBox()));
  const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  assert.ok(!overlap(panel, header) && !overlap(panel, statusLine));
  assert.ok(!overlap(panel, await posture.boundingBox()), "Weapons evidence must not obscure the deployment controls.");
  assert.ok(action.height >= 28 && action.height <= 32 && focus.height === 30 && focus.width === 30,
    JSON.stringify({ action, focus }));
  const b = await send("b");
  await send("b", "deploy", { plan: b.plan });
  await page.waitForFunction(() => document.querySelector("#deploy").getAttribute("aria-disabled") === "false");
  const reviewed = await page.evaluate(async () => {
    const ui = window.__systemUI, { state } = ui;
    const body = { phase: "deployment", plan: window.TacticalUI.deploymentPlan(state.plan, state.view.arrival).plan };
    const capability = (await (await fetch("/api/patterns/local", { mode: "same-origin" })).json()).capability;
    const response = await fetch(`/api/system/matches/${state.view.matchId}/validate`, { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.player.token}`,
        "X-Cbeams-Pattern-Capability": capability }, body: JSON.stringify(body) });
    return { ok: response.ok, result: await response.json() };
  });
  assert.ok(reviewed.ok, JSON.stringify(reviewed.result));
  await page.locator("#deploy").press("Enter");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
  const a = await send("a"), { leadId, slots } = a.patternInstances[0];
  const lead = a.own.find(h => h.id === leadId);
  const heading = -Math.atan2(lead.vy, lead.vx) - projection.rotation;
  assert.ok(distance(lead, projection.lead.world) < 1e-6);
  assert.ok(headingError(projection.lead.heading, heading) < 1e-9);
  assert.ok(headingError(projection.entry.heading, heading) < 1e-9);
  assert.equal(slots.length, 4);
  const positions = {};
  for (const slot of slots) {
    const ship = a.own.find(h => h.id === slot.shipId);
    const { x, y, vx, vy } = reviewed.result.formed[0].slots.find(s => s.shipId === slot.shipId);
    assert.equal(slot.status, "onStation");
    assert.deepEqual([ship.x, ship.y, ship.vx, ship.vy], [x, y, vx, vy]);
    const preview = projection.slots[slot.member];
    assert.ok(distance(ship, preview.world) < 1e-6, `${slot.member} preview`);
    assert.ok(headingError(preview.heading, heading) < 1e-9, `${slot.member} heading`);
    assert.deepEqual([ship.vx, ship.vy], [lead.vx, lead.vy]);
    const forward = ((ship.x - lead.x) * lead.vx + (ship.y - lead.y) * lead.vy) / Math.hypot(lead.vx, lead.vy);
    assert.ok(Math.abs(forward - forwardOffsets[slot.member]) < 1e-6, `${slot.member}: ${forward}`);
    positions[slot.member] = { x, y, forward, heading: preview.heading };
  }
  if (process.env.PATTERN_WORKSHOP_SCREENS) {
    const round = n => Number(n.toFixed(3)), xy = ({ x, y }) => [round(x), round(y)];
    const degrees = rad => round(Math.atan2(Math.sin(rad), Math.cos(rad)) * 180 / Math.PI);
    t.diagnostic(JSON.stringify({
      offsetDraft: { hullOffsetKm: offsetGeometry.offset, group: xy(offsetGeometry.entry.world),
        lead: xy(offsetGeometry.lead.world), separationPx: round(distance(offsetGeometry.entry.screen, offsetGeometry.lead.screen)),
        groupScreenHeadingDeg: degrees(offsetGeometry.entry.heading), ghostScreenHeadingDeg: degrees(offsetGeometry.lead.heading) },
      deployedLead: { world: xy(lead), velocity: xy({ x: lead.vx, y: lead.vy }), headingDeg: degrees(Math.atan2(lead.vy, lead.vx)) },
      previewLead: { world: xy(projection.lead.world), screen: xy(projection.lead.screen), screenHeadingDeg: degrees(projection.lead.heading) },
      slots: Object.fromEntries(Object.entries(positions).map(([member, pos]) => [member,
        { world: xy(pos), forwardKm: round(pos.forward), screenHeadingDeg: degrees(pos.heading) }])),
    }));
  }
  const marker = await page.evaluate(id => {
    const ui = window.__systemUI, lead = ui.state.view.own.find(s => s.id === id);
    ui.state.layer = lead.layer;
    ui.state.camera = { x: lead.x, y: lead.y, radius: 300 };
    ui.draw();
    const { x, y } = ui.state.markers.find(m => m.kind === "ship" && m.id === id);
    const map = document.querySelector("#map").getBoundingClientRect();
    return [map.left + x, map.top + y];
  }, a.own.find(h => h.id !== leadId && !slots.some(slot => h.id === slot.shipId)).id);
  await page.mouse.click(...marker);
  await shipOrder(page, "patterns");
  await page.locator("#sortiePattern").selectOption(`${kit.id}:${kit.revision}`);
  const preview = page.locator("#sortiePreview");
  await page.waitForFunction(() => /no detachable slots/.test(document.querySelector("#sortiePreview").getAttribute("aria-description")));
  await preview.focus();
  await page.waitForFunction(() => [...document.querySelectorAll('[role="tooltip"]')].some(el => /no detachable slots/.test(el.textContent)));
  assert.equal(await preview.getAttribute("aria-disabled"), "true");
  await capture(page, "deploy-formed-planning-kit", { keepPointer: true });
  assert.deepEqual(pageErrors, []);
});

test("ship-local sortie previews, forecasts and stages an unchanged draft before simultaneous seal", { skip: !chromium }, async t => {
  const { page, pageErrors, api, url } = await fixture(t, undefined, true);
  const saved = Sortie.bundle(), root = saved.nodes[0];
  root.formations.push({ ...structuredClone(root.formations[0]), key: "wide", label: "Wide" });
  const html = await (await fetch(url + "/system.html")).text();
  const { token } = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const post = { "Content-Type": "application/json" };
  const created = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { ...post, "X-Cbeams-Token": token }, body: JSON.stringify({ seed: 1573, budget: 125,
      patternSorties: true, controllers: { a: "external", b: "external" } }) });
  const made = await created.json();
  assert.equal(created.status, 201, JSON.stringify(made));
  const call = async (side, action = "", body) => {
    const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
      method: body ? "POST" : "GET", headers: { ...post, Authorization: `Bearer ${made.players[side].token}` },
      ...(body && { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  };
  for (const side of ["a", "b"]) {
    const { arrival } = await call(side);
    await call(side, "deploy", { plan: Sortie.deployment(side, arrival.bearing) });
  }
  for (const side of ["a", "b"]) {
    const opening = await call(side);
    await call(side, "orders", { turn: opening.turn, command: { duration: 60, groups: [], continue: opening.own.map(s => s.id) } });
  }
  await expectTurn("a", 1);
  async function expectTurn(side, turn) {
    for (let attempt = 0; attempt < 80; attempt++) {
      if ((await call(side)).turn === turn) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail(`Side ${side} never reached planning turn ${turn}`);
  }
  await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
    { ...made.players.a, matchId: made.matchId, url });
  await page.goto(url + "/system.html");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
  assert.equal(await page.locator("#patternSortie").isVisible(), false);
  const marker = await page.evaluate(() => {
    const ui = window.__systemUI, lead = ui.state.view.own.find(s => s.id === "a-0");
    ui.state.layer = lead.layer;
    ui.state.camera = { x: lead.x, y: lead.y, radius: 3000 };
    ui.draw();
    const { x, y } = ui.state.markers.find(m => m.kind === "ship" && m.id === lead.id);
    const map = document.querySelector("#map").getBoundingClientRect();
    return [map.left + x, map.top + y];
  });
  await page.mouse.click(...marker);
  await shipOrder(page, "patterns");
  await page.waitForFunction(() => document.querySelector("#sortieReadout").textContent === "No saved patterns");
  assert.match(await page.locator("#sortiePreview").getAttribute("aria-description"), /Select a saved formation/);
  const normal = await api("/import", saved);
  const poorFit = structuredClone(saved);
  poorFit.title = "Heavy pickets";
  poorFit.roles[1].kit.push({ kind: "shield", count: 2 });
  const heavy = await api("/import", poorFit);
  const noDrive = structuredClone(saved);
  noDrive.title = "Drive-less pickets";
  noDrive.roles[1].kit = noDrive.roles[1].kit.filter(m => m.kind !== "drive");
  const invalidRole = await api("/import", noDrive);
  await page.locator("#closeSortie").press("Escape");
  await shipOrder(page, "patterns");
  await page.waitForFunction(() => document.querySelector("#sortiePreview").getAttribute("aria-disabled") === "false");
  await page.locator("#continueRemaining").click();
  await page.locator("#sortiePattern").selectOption(`${heavy.id}:${heavy.revision}`);
  await page.waitForFunction(() => document.querySelector("#sortieReadout").textContent.includes("stock this carrier"));
  assert.equal(await page.locator("#sortieStage").isVisible(), false);
  await page.locator("#sortiePattern").selectOption(`${invalidRole.id}:${invalidRole.revision}`);
  await page.waitForFunction(() => document.querySelector("#sortieReadout").textContent.includes("Add a drive"));
  await page.locator("#sortiePattern").selectOption(`${normal.id}:${normal.revision}`);
  await page.waitForFunction(() => window.__systemUI.state.sortieReview?.formation === "box");
  let release, admitted;
  const delayed = new Promise(resolve => { release = resolve; }), first = new Promise(resolve => { admitted = resolve; });
  await page.route("**/api/system/matches/*/pattern", async route => {
    if (route.request().postDataJSON().formation !== "box") return route.continue();
    const response = await route.fetch();
    admitted();
    await delayed;
    await route.fulfill({ response });
  });
  await page.locator("#sortiePreview").click();
  await first;
  await page.locator("#sortieFormation").selectOption("wide", { force: true });
  release();
  await page.waitForFunction(() => window.__systemUI.state.sortieReview?.formation === "wide" && !window.__systemUI.state.sortiePending);
  await page.unroute("**/api/system/matches/*/pattern");
  await page.locator("#sortieFormation").selectOption("box", { force: true });
  const preview = async () => {
    await page.locator("#sortiePreview").click();
    await page.waitForFunction(() => document.querySelector("#sortieStage").getAttribute("aria-disabled") === "false");
    assert.match(await page.locator("#sortieReadout").innerText(), /ne, nw, se, sw.*slowest ideal/);
  };
  await preview();
  await page.locator("#sortiePartition > summary").click();
  await page.waitForFunction(() => document.querySelector("#sortieParts").textContent);
  assert.match(await page.locator("#sortieParts").innerText(), /Carrier.*ne/);
  await page.locator("#sortieForecast").click();
  await page.waitForFunction(() => window.__systemUI.state.sortieReview?.path);
  await page.locator("#sortieStage").click();
  assert.match(await page.locator("#sortieReadout").innerText(), /staged/);
  await capture(page, "sortie-staged");
  await page.selectOption("#duration", "60");
  assert.match(await page.locator("#sortieReadout").innerText(), /draft changed; preview again/);
  assert.equal(await page.locator("#sortieStage").getAttribute("aria-disabled"), "true");
  assert.equal(await page.locator("#roll").getAttribute("aria-disabled"), "true");
  assert.equal((await call("a")).submitted, false);
  await preview();
  await page.locator("#sortieStage").click();
  await page.locator("#roll").click();
  await page.waitForFunction(() => window.__systemUI.state.view.submitted);
  const sealed = await call("a"), other = await call("b");
  assert.equal(sealed.own.length, 10);
  assert.equal(sealed.patternInstances?.length ?? 0, 0);
  assert.equal(other.ownPending, null);
  await call("b", "orders", { turn: other.turn, command: { duration: 60, groups: [], continue: other.own.map(s => s.id) } });
  await page.waitForFunction(() => window.__systemUI.state.view.turn === 2);
  const accepted = await call("a");
  assert.equal(accepted.own.length + (await call("b")).own.length, 28);
  assert.equal(accepted.patternInstances[0].slots.length, 4);
  assert.deepEqual(accepted.turnReport.patternInstances, accepted.patternInstances);
  assert.equal((await call("b")).patternInstances?.length ?? 0, 0);
  await capture(page, "sortie-accepted");
  await call("b", "concede", { phase: "planning", turn: accepted.turn });
  await page.goto(`${url}/replays.html?id=${made.matchId}`);
  await page.waitForFunction(() => window.replayState?.().frame);
  await page.locator("#perspective").selectOption("a");
  await page.locator("#scrub").evaluate(el => {
    el.value = el.min; el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForFunction(() => window.replayState().frame?.time === Number(document.querySelector("#scrub").min));
  assert.equal(await page.evaluate(() => window.replayState().frame.patternInstances?.length || 0), 0);
  const seekEnd = () => page.locator("#scrub").evaluate(el => {
    el.value = el.max; el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await seekEnd();
  await page.waitForFunction(() => window.replayState().frame.patternInstances?.length === 1);
  const point = await page.evaluate(() => {
    const { frame, rotation, camera } = window.replayState(), ship = frame.ships.find(s => s.id === "a-0");
    const dx = ship.x - camera.x, dy = ship.y - camera.y, c = Math.cos(rotation), s = Math.sin(rotation);
    return [innerWidth / 2 + (dx * c - dy * s) * camera.scale, innerHeight / 2 - (dx * s + dy * c) * camera.scale];
  });
  await page.mouse.click(...point);
  await page.locator(".replay-patterns").waitFor();
  await capture(page, "p5-retained-replay");
  await page.locator("#perspective").selectOption("b");
  await page.waitForFunction(() => window.replayState().frame?.ships[0].side === "b");
  assert.equal(await page.evaluate(() => window.replayState().frame.patternInstances?.length || 0), 0);
  await page.locator("#perspective").selectOption("truth");
  await seekEnd();
  await page.waitForFunction(() => window.replayState().frame?.patternInstances?.length === 1);
  assert.match(await page.locator("#status").textContent(), /TRUTH · post-match/);
  assert.deepEqual(pageErrors, []);
});

test("saved revision opens an exact-budget SYSTEM test, with separate deployment, detach and recall seals",
  { skip: !chromium, timeout: 120000 }, async t => {
    let breakSave = false;
    const { page, pageErrors, api, url } = await fixture(t, undefined, true, {
      saveFault(point) {
        if (breakSave && point === "before-save") { breakSave = false; throw new Error("Injected pattern test save failure"); }
      },
    });
    const bundle = Sortie.bundle();
    bundle.roles[0].kit.push({ kind: "shield", count: 1 });
    bundle.nodes[0].recall.beforeLeadFlight = "recall";
    const saved = await api("/import", bundle);
    await page.goto(`${url}/pattern-workshop.html?pattern=${saved.id}&revision=${saved.revision}`);
    await page.waitForFunction(() => document.querySelector("#draft-state").textContent.includes("Saved"));
    await page.getByLabel("Pattern title").fill("Four pickets drill");
    await byButton(page, "Save revision").press("Enter");
    await status(page, "Revision 2 · Saved");
    await page.locator("#test-in-skirmish").press("Enter");
    await page.waitForURL(/system\.html\?pattern=/);
    await page.locator("#patternTestDialog[open]").waitFor();
    await page.locator("#patternTestSide").selectOption("b");
    await page.locator("#patternTestBudget").fill("25");
    await page.locator("#assemblePatternTest").click();
    await page.waitForFunction(() => document.querySelector("#patternTestError").textContent.includes("allowance is 25"));
    await page.locator("#patternTestBudget").fill("35");
    await page.locator("#assemblePatternTest").click();
    await page.locator("#deploy").getByText("Start test", { exact: true }).waitFor();
    await page.locator('[data-vessel="b-pattern"]').click();
    await page.locator('[data-source="b-pattern"][data-module="shield"]').first().click();
    await page.getByRole("button", { name: "Remove one shield" }).press("Enter");
    await page.locator("#patternKit > summary").press("Enter");
    await page.waitForFunction(() => /Rated acceleration: stowed .* lead /.test(document.querySelector("#kitReadout").dataset.tip));
    const [header, redo, options, purchase, statusRow, kitCallout] = await Promise.all([
      "#deployment .instrument-heading", "#redoFleet", ".assembly-option-row", ".module-palette button", "#status", "#kitCallout",
    ].map(selector => page.locator(selector).first().boundingBox()));
    assert.equal(await page.locator("#budget").evaluate(budget => {
      const range = document.createRange();
      range.selectNodeContents(budget);
      return range.getClientRects().length;
    }), 1, "budget stays on one line");
    assert.ok(redo.x + redo.width <= header.x + header.width, "assembly controls fit inside the header");
    assert.ok(options.y + options.height <= purchase.y, "doctrine and kit controls clear the purchase buttons");
    assert.ok(await page.locator("#timeLimitCountdown").isVisible(), "skirmish countdown is shown");
    assert.ok(kitCallout.y >= statusRow.y + statusRow.height, "Pattern kit opens below the status row");
    await assertCalloutPlacement(page, "#kitCallout", ".expanded .cluster-modules", "#closePatternKit");
    await capture(page, "p5-assembly-kit");
    assert.equal(await page.locator("#patternSortie").isVisible(), false);
    assert.match(await page.locator("#deploy").getAttribute("aria-description"), /Restore the pinned pattern kit/);
    await page.locator("#buyPatternKit").press("Enter");
    assert.match(await page.locator("#buyPatternKit").getAttribute("aria-description"), /No missing modules/);
    await page.locator("#closePatternKit").click();
    await page.waitForFunction(() => document.querySelector("#deploy").getAttribute("aria-disabled") === "false");
    await page.locator("#deploy").press("Enter");
    await page.waitForFunction(() => window.__systemUI.state.sortieStaged?.slots.length === 4);
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.submitted), false);
    await assertCalloutPlacement(page, "#sortieCallout", "#shipCommandStrip", "#closeSortie");
    await capture(page, "p5-detach-callout");
    await page.locator("#closeSortie").press("Escape");
    assert.equal(await page.locator("#sortieCallout").isVisible(), false);
    assert.equal(await page.evaluate(() => window.__systemUI.state.sortieStaged.slots.length), 4);
    await page.locator("#focusShip").click();
    await page.locator('#roll[aria-disabled="false"]').waitFor();
    await page.locator("#roll").click();
    await page.waitForFunction(() => window.__systemUI.state.view.turn === 1);
    await page.locator("#map").press("End");
    await findMapObject(page, "b-pattern");
    await shipOrder(page, "patterns");
    await page.waitForFunction(() => document.querySelector("#sortieReadout").textContent.includes("Effective"));
    await capture(page, "p5-in-flight");
    const accepted = await page.evaluate(() => {
      const { state, accept } = window.__systemUI, view = structuredClone(state.view);
      const [instance] = view.patternInstances, [lost] = instance.slots;
      lost.status = "detachedIndependent"; lost.reasons = ["hull-ended"];
      const lead = view.own.find(s => s.id === instance.leadId);
      lead.departureGate = instance.departureGate = {
        status: "failed", failure: { code: "RECALL_MEMBER_LOST" }, total: 4, remaining: instance.slots.slice(0, 3),
      };
      accept(view);
      return state.view.turn;
    });
    assert.match(await page.locator("#sortieRecall").getAttribute("aria-description"), /slot was lost/);
    assert.equal(await page.locator("#sortieRelease").getAttribute("aria-disabled"), "false");
    await page.locator("#closeSortie").click();
    assert.match(await page.locator("#errorMessage").textContent(), /Recall blocked · 3\/4 outstanding/);
    await page.evaluate(async turn => {
      const { state, accept } = window.__systemUI;
      const response = await fetch(`/api/system/matches/${state.view.matchId}`, {
        headers: { Authorization: `Bearer ${state.player.token}` },
      });
      if (!response.ok) throw new Error("Could not reload accepted skirmish observation");
      const view = await response.json();
      if (view.turn !== turn) throw new Error("Skirmish unexpectedly advanced");
      accept(view);
    }, accepted);
    await shipOrder(page, "patterns");
    if (await page.locator("#continueRemaining").isEnabled()) await page.locator("#continueRemaining").click();
    await page.waitForFunction(() => {
      const control = document.querySelector("#sortieRecall");
      return control.getAttribute("aria-disabled") === "false" && !control.disabled;
    });
    await page.locator("#sortieRecall").press("Enter");
    await page.waitForFunction(() => window.__systemUI.state.sortieRecallForecast?.rows.length === 1);
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.submitted), false);
    if (await page.locator("#continueRemaining").isEnabled()) await page.locator("#continueRemaining").click();
    if (await page.locator("#sortieRefreshRecall").isVisible()) {
      await page.locator("#sortieRefreshRecall").click();
      await page.waitForFunction(() => window.__systemUI.state.sortieRecallForecast && !window.__systemUI.state.sortieRecallPending);
    }
    await page.locator("#closeSortie").click();
    await page.locator("#roll").press("Enter");
    await page.waitForFunction(() => window.__systemUI.state.view.turn === 2);
    await page.waitForFunction(() => window.__systemUI.state.view.saved !== false);
    await page.locator("#map").press("End");
    if (await page.locator("#continueRemaining").isEnabled()) await page.locator("#continueRemaining").click();
    breakSave = true;
    await page.locator("#roll").click();
    await page.waitForFunction(() => /save|transition/i.test(document.querySelector("#errorMessage").textContent));
    assert.equal(await page.locator("#sortieCallout").isVisible(), false);
    const returnUrl = await page.locator("#openPatternWorkshop").getAttribute("href");
    assert.equal(new URL(returnUrl, url).searchParams.get("revision"), "2");
    await page.goto(new URL(returnUrl, url).href);
    await page.waitForFunction(() => document.querySelector("#draft-state").textContent.includes("Saved"));
    assert.deepEqual(pageErrors, []);
  });

async function connect(page) {
  await byButton(page, "Library").click();
  await page.getByLabel("Workshop capability", { exact: true }).fill(secret);
  await byButton(page, "Connect").click();
  await byButton(page, "Refresh library").waitFor();
}
async function open(page, title, revision) {
  if (!await page.locator("#library").isVisible()) await byButton(page, "Library").click();
  if (title) await page.getByRole("list", { name: "Saved patterns" }).getByRole("button", { name: new RegExp(title) }).first().click();
  if (revision !== undefined) await page.getByLabel("Revision history").fill(String(revision));
  await byButton(page, "Open revision").click();
  try { await page.locator("#library").waitFor({ state: "hidden" }); }
  catch (error) { throw new Error(await page.locator("#library-error").textContent() || error.message, { cause: error }); }
}
async function capture(page, name, { keepPointer = false } = {}) {
  const screens = process.env.PATTERN_WORKSHOP_SCREENS;
  if (screens !== "1" && screens !== name) return;
  await fs.mkdir(screenDir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  if (!keepPointer) await page.mouse.move(1880, 950);
  await page.screenshot({ path: path.join(screenDir, name + ".png") });
}
async function assertCalloutPlacement(page, panel, obstacle, close) {
  const [p, o, c, glyph] = await Promise.all([page.locator(panel).boundingBox(), page.locator(obstacle).boundingBox(),
    page.locator(close).boundingBox(), page.locator(`${close} .glyph`).boundingBox()]);
  assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.width <= 1920 && p.y + p.height <= 1080);
  assert.ok(p.x + p.width <= o.x || o.x + o.width <= p.x || p.y + p.height <= o.y || o.y + o.height <= p.y);
  assert.ok(c.height >= 28 && c.height <= 32 && glyph.height >= 16 && glyph.height <= 18);
}
async function status(page, text) {
  await page.waitForFunction(text => document.querySelector("#draft-state").textContent.includes(text), text);
}
async function assertOnMap(page) {
  const bounds = await page.evaluate(() => {
    const display = selector => [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length)
      .map(el => Object.assign(el.getBoundingClientRect(), { id: el.id }));
    const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const panels = display(".work-instrument, #formation-precision"), markers = display(".slot");
    return {
      viewport: [innerWidth, innerHeight],
      outside: [...panels, ...markers].filter(r => r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight).length,
      obscured: markers.filter(m => panels.some(p => overlap(m, p))).length,
      overlapping: panels.flatMap((p, i) => panels.slice(0, i).filter(other => overlap(p, other)).map(other => [other.id, p.id])),
      documentOverflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
    };
  });
  assert.deepEqual(bounds, { viewport: [1920, 1080], outside: 0, obscured: 0, overlapping: [], documentOverflow: false });
}

test("workshop pointer and keyboard gestures edit one variant, and Escape cancels exactly", { skip: !chromium }, async t => {
  const { page, api, pageErrors, url } = await fixture(t);
  for (const route of ["/system.html", "/game.html"])
    assert.match(await (await fetch(url + route)).text(), /href="\/pattern-workshop\.html" target="_blank" rel="noopener"/);
  assert.match(await byButton(page, "Save revision").getAttribute("aria-description"), /Connect.*Library/);
  await api("/import", fourCorners()); await connect(page); await open(page, "Four corners");
  const ne = byButton(page, "Slot ne: Picket"), before = await ne.getAttribute("aria-description");
  const box = await ne.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + 82, box.y - 44, { steps: 6 }); await page.mouse.up();
  const pointer = await ne.getAttribute("aria-description");
  assert.notEqual(pointer, before);
  const coord = page.locator("#selection-coordinate");
  assert.match(await coord.innerText(), /^F \+/);
  await ne.press("Space"); await ne.press("Shift+ArrowLeft"); await ne.press("ArrowDown"); await ne.press("Escape");
  assert.equal(await ne.getAttribute("aria-description"), pointer);
  await ne.press("Space"); await ne.press("ArrowRight"); await ne.press("Enter");
  assert.notEqual(await ne.getAttribute("aria-description"), pointer);
  assert.match(await page.locator("#gesture-status").innerText(), /Placed ne/);
  await byButton(page, "Slot precision").click();
  await page.getByLabel("Slot name").fill("Northeast"); await page.getByLabel("Slot name").press("Tab");
  await byButton(page, "Slot Northeast: Picket").waitFor();
  await page.getByLabel("Slot name").fill(""); await page.getByLabel("Slot name").press("Tab");
  const lateral = page.getByLabel("Lateral (km)");
  await lateral.fill("1100"); await lateral.press("Tab");
  assert.match(await coord.innerText(), /L \+1,100 km/);
  await byButton(page, "Kit").click();
  assert.match(await page.locator(".kit-metrics").innerText(), /0\.28 km\/s²[\s\S]*8 pts/);
  assert.match(await page.locator(".role-usage").innerText(), /used by 4 slots/);
  assert.match(await page.locator(".kit-band").innerText(), /Low thrust/);
  assert.match(await byButton(page, "Add Drive").getAttribute("data-tip"), /\+1 drive → 0\.44 km\/s²/);
  const addShield = byButton(page, "Add Shield");
  await addShield.dragTo(page.getByRole("group", { name: "Role kit" }));
  assert.equal(await byButton(page, "Shield: 1").count(), 1);
  await byButton(page, "Shield: 1").press("Space");
  await page.keyboard.press("Tab");
  assert.equal(await byButton(page, "Refund module").evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Escape");
  assert.equal(await byButton(page, "Shield: 1").count(), 1);
  assert.equal(await byButton(page, "Shield: 1").evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Space"); await page.keyboard.press("Tab"); await page.keyboard.press("Enter");
  assert.equal(await byButton(page, "Shield: 1").count(), 0);
  await addShield.press("Space"); await page.keyboard.press("ArrowRight"); await page.keyboard.press("Enter");
  const shield = byButton(page, "Shield: 1");
  const start = await shield.boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down(); await page.mouse.move(start.x + start.width / 2, start.y - 10, { steps: 4 });
  const refund = await byButton(page, "Refund module").boundingBox();
  await page.mouse.move(refund.x + refund.width / 2, refund.y + refund.height / 2, { steps: 4 });
  await page.mouse.up();
  assert.equal(await shield.count(), 0);
  await byButton(page, "Sensor: 1").click();
  await byButton(page, "Add one sensor").click();
  assert.equal(await page.locator('[data-module-source="kit"][data-kind="sensor"]').count(), 2);
  assert.match(await page.locator(".kit-metrics").innerText(), /0\.22 km\/s²[\s\S]*10 pts/);
  await byButton(page, "Remove one sensor").click();
  await assertOnMap(page); await capture(page, "formation-kit");
  const modules = page.getByRole("spinbutton", { name: "Sensor count", exact: true });
  await modules.fill("8"); await modules.press("Tab");
  assert.equal(await byButton(page, "Add one sensor").isEnabled(), true);
  await modules.fill("1"); await modules.press("Tab");
  assert.match(await page.locator("#kit-pickup-status").textContent(), /Sensor count set to 1/);
  await modules.fill("99");
  const save = byButton(page, "Save revision");
  assert.equal(await save.isDisabled(), true);
  await save.click({ force: true });
  assert.equal(await modules.inputValue(), "99");
  assert.equal(await page.locator(".kit-count-error").innerText(), "Enter 0–61 sensors (64 modules per ship; 3 used by other kinds).");
  await capture(page, "workshop-invalid-count");
  await modules.press("Escape");
  assert.equal(await modules.inputValue(), "1");
  await page.getByRole("tab", { name: "Orbit three" }).click();
  assert.equal(await ne.getAttribute("aria-description"), before);
  assert.equal(await page.getByRole("button", { name: "Slot sw: Picket" }).count(), 0);
  assert.match(await page.locator("#geometry").textContent(), /FORWARD · Body normal · primary/);
  await byButton(page, "Formation precision").hover();
  await page.locator("#instrument-tip").waitFor();
  await byButton(page, "Formation precision").click();
  assert.equal(await page.locator("#instrument-tip").isVisible(), false);
  assert.equal(await page.getByLabel("Exit altitude (km)").inputValue(), "90");
  const [slotBox, editorBox] = await Promise.all([ne.boundingBox(), page.locator("#selection").boundingBox()]);
  await capture(page, "variant-precision");
  assert.ok(Math.hypot(Math.max(0, slotBox.x - editorBox.x - editorBox.width, editorBox.x - slotBox.x - slotBox.width),
    Math.max(0, slotBox.y - editorBox.y - editorBox.height, editorBox.y - slotBox.y - slotBox.height)) <= 55,
    JSON.stringify({ slotBox, editorBox }));
  await assertOnMap(page);
  await byButton(page, "Save revision").click(); await status(page, "Revision 2 · Saved");
  const [head] = (await api("")).rows, stored = await api(`/get?id=${head.id}&revision=2`);
  assert.equal(stored.bundle.nodes[0].formations[0].slots[0].lateralKm, 1100);
  assert.deepEqual(stored.bundle.nodes[0].formations[1], fourCorners().nodes[0].formations[1]);
  assert.deepEqual(pageErrors, []);
});

test("workshop count edits stay on their slots, and refunding the last module cancels its pending edit", { skip: !chromium }, async t => {
  const { page, api } = await fixture(t);
  await api("/import", fourCorners()); await connect(page); await open(page, "Four corners");
  await byButton(page, "Slot ne: Picket").click(); await byButton(page, "Kit").click();
  const deceiver = byButton(page, "Deceiver: 1"), spin = page.getByRole("spinbutton", { name: "Deceiver count", exact: true }),
    save = byButton(page, "Save revision"), live = page.locator("#kit-pickup-status");
  await deceiver.click(); await spin.fill("70");
  await byButton(page, "Library").click();
  await page.getByRole("list", { name: "Saved patterns" }).getByRole("button", { name: /Four corners/ }).click();
  await byButton(page, "Open revision").click();
  await byButton(page, "Discard edits").click();
  await page.locator("#library").waitFor({ state: "hidden" });
  assert.match(await live.innerText(), /Module count edits cancelled: pattern replaced/);
  await byButton(page, "Slot ne: Picket").click(); await byButton(page, "Kit").click();
  await deceiver.click(); await spin.fill("70");
  await byButton(page, "Slot sw: Picket").click();
  assert.equal(await spin.inputValue(), "1", "slots sharing one role do not share uncommitted text");
  assert.match(await save.getAttribute("aria-description"), /Fix count to edit ne’s deceiver count/);
  await save.focus(); await page.keyboard.press("Enter");
  assert.match(await live.innerText(), /Fix count to edit ne’s deceiver count/);
  assert.equal(await spin.evaluate(el => el === document.activeElement), true);
  await byButton(page, "Slot ne: Picket").click();
  assert.equal(await spin.inputValue(), "70");
  await deceiver.press("Space"); await page.keyboard.press("Tab"); await page.keyboard.press("Enter");
  await byButton(page, "Drive: 1").click();
  assert.equal(await save.isEnabled(), true);
  assert.match(await live.innerText(), /Deceiver count edit cancelled: no deceivers left on ne\..*to undo/);
  await capture(page, "workshop-refund-cancels-count");
});

test("workshop count commits preserve focus and save kits beyond the purchase limit", { skip: !chromium }, async t => {
  const { page, api } = await fixture(t);
  const focusIs = target => target.evaluate(el => el === document.activeElement);
  await api("/import", fourCorners()); await connect(page); await open(page, "Four corners");
  const formation = byButton(page, "Formation precision"), pinned = await formation.boundingBox();
  await byButton(page, "Slot ne: Picket").click(); await byButton(page, "Kit").click();
  assert.deepEqual(await formation.boundingBox(), pinned);
  await byButton(page, "Laser: 1").click();
  const spin = page.getByRole("spinbutton", { name: "Laser count", exact: true }), minus = byButton(page, "Remove one laser"),
    plus = byButton(page, "Add one laser"), save = byButton(page, "Save revision");
  await spin.fill("5"); await spin.press("Tab");
  assert.equal(await focusIs(minus), true);
  await capture(page, "workshop-count-tab");
  await spin.fill("8"); await spin.press("Shift+Tab");
  assert.equal(await focusIs(byButton(page, "Laser: 1 of 8")), true);
  await capture(page, "workshop-count-shift-tab");
  assert.equal(await plus.isEnabled(), true);
  assert.equal(await byButton(page, "Add Laser").isEnabled(), true);
  await plus.click();
  assert.equal(await spin.inputValue(), "9");
  assert.match(await page.locator("#kit-purchase-note").innerText(), /8\/ship buy cap.*transfer\/merge/i);
  assert.equal(await save.isEnabled(), true);
  await save.click(); await status(page, "Revision 2 · Saved");
  const [record] = (await api("")).rows;
  assert.equal((await api(`/get?id=${record.id}&revision=2`)).bundle.roles[1].kit.find(k => k.kind === "laser").count, 9);
  await capture(page, "workshop-nine-lasers-saved");
  await minus.focus();
  await page.keyboard.press("Space"); await page.keyboard.press("Space");
  assert.equal(await focusIs(minus), true);
  assert.equal(await spin.inputValue(), "7");
  assert.equal(await page.locator("#kit-purchase-note").isVisible(), false);
  assert.notEqual(await spin.getAttribute("aria-describedby"), "kit-purchase-note");
  await spin.focus(); await page.keyboard.press("Control+z");
  assert.equal(await spin.inputValue(), "8");
  assert.equal(await focusIs(spin), true);
  await capture(page, "workshop-repeated-remove-undo");
  await spin.fill("0"); await spin.press("Enter");
  await plus.click(); await spin.fill("70");
  await page.locator("#undo-structure").click();
  assert.equal(await spin.inputValue(), "0", "the removed module’s invalid text is not restored into the kit");
  assert.equal(await save.isEnabled(), true);
});

test("workshop reopens the exact zero-count root lead editor without adding modules", { skip: !chromium }, async t => {
  const { page, api } = await fixture(t);
  await connect(page);
  const rootKit = byButton(page, "Kit"), save = byButton(page, "Save revision"), live = page.locator("#kit-pickup-status");
  await byButton(page, "Lead: Lead").click();
  await rootKit.click();
  const count = page.getByRole("spinbutton", { name: "Sensor count", exact: true });
  await byButton(page, "Add Sensor", true).click();
  await byButton(page, "Sensor: 1").click();
  await count.fill("0"); await count.press("Enter");
  assert.equal(await byButton(page, "Sensor: 1").count(), 0);
  await count.fill("70");
  await byButton(page, "Drive: 1").click();
  const reason = await save.getAttribute("aria-description");
  assert.match(reason, /Root formation lead’s sensor count/);
  assert.doesNotMatch(reason, /undefined|null/);
  assert.equal(await save.getAttribute("title"), null);
  await byButton(page, "Fix count: Sensor for Root formation lead").click();
  assert.equal(await count.evaluate(el => el === document.activeElement), true);
  await byButton(page, "Drive: 1").click();
  await save.hover();
  const tip = page.locator("#instrument-tip");
  await tip.waitFor();
  assert.match(await tip.innerText(), /Root formation lead’s sensor count/);
  await capture(page, "workshop-root-count-save-reason", { keepPointer: true });
  await save.focus(); await page.keyboard.press("Enter");
  assert.equal(await count.evaluate(el => el === document.activeElement), true);
  assert.equal(await count.inputValue(), "70");
  assert.match(await live.innerText(), /Root formation lead’s sensor count/);
  assert.doesNotMatch(await live.innerText(), /undefined|null/);
  assert.equal(await byButton(page, "Sensor: 1").count(), 0);
  await capture(page, "workshop-zero-count-reopened");
  await count.press("Escape");
  assert.equal(await count.inputValue(), "0");
  assert.equal(await save.isEnabled(), true);
  assert.deepEqual((await api("")).rows, []);
});

test("local workshop opens from the game menu without a prompt and blocks offline compilation and excess depth", { skip: !chromium }, async t => {
  const { page, api, url, pageErrors } = await fixture(t, undefined, true);
  assert.equal((await fetch(`${url}/api/patterns/local`)).status, 403);
  assert.equal((await fetch(`${url}/api/patterns/local`, { headers: {
    Origin: "https://not-local.example", "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "same-origin", "Sec-Fetch-Dest": "empty",
  } })).status, 403);
  await api("/import", fourCorners());
  await page.goto(`${url}/game.html`);
  await page.getByLabel("Menu", { exact: true }).click();
  const [workshop] = await Promise.all([page.waitForEvent("popup"), page.getByRole("link", { name: "Pattern workshop" }).click()]);
  await open(workshop, "Four corners");
  assert.equal(await workshop.getByLabel("Workshop capability", { exact: true }).isVisible(), false);
  await byButton(workshop, "Slot ne: Picket").click(); await byButton(workshop, "Doctrine").click();
  await workshop.getByLabel("Doctrine intent", { exact: true }).fill("Hold fire.");
  assert.match(await byButton(workshop, "Compile").getAttribute("aria-description"), /No compiler provider is configured/);
  await workshop.getByText("Structured program", { exact: true }).click();
  assert.equal(await byButton(workshop, "Review structured rows").isEnabled(), true);
  await byButton(workshop, "Edit child").click();
  await byButton(workshop, "Composition").click();
  await workshop.getByLabel("Slot source").selectOption("new-node");
  await byButton(workshop, "Add slot").click();
  await byButton(workshop, "Edit child").click();
  assert.match(await byButton(workshop, "Add slot").getAttribute("aria-description"), /exceed depth 3/);
  assert.match(await workshop.locator("#tree-counts").innerText(), /Depth 3\/3/);
  const breadcrumb = workshop.locator(".branch-current");
  assert.match(await breadcrumb.innerText(), /^… ›\s+\S/);
  assert.match(await breadcrumb.getAttribute("data-tip"), /^Root formation › Picket › /);
  await capture(workshop, "depth-3-breadcrumb");
  await breadcrumb.hover();
  assert.match(await workshop.locator("#instrument-tip").innerText(), /Root formation › Picket › /);
  await byButton(workshop, "Add slot").press("Enter");
  assert.equal(await byButton(workshop, "Save revision").isEnabled(), true);
  assert.deepEqual(pageErrors, []);
});

test("duplicate keeps the slot’s role and overlapping markers can be selected in turn", { skip: !chromium }, async t => {
  const { page, api } = await fixture(t);
  const stored = await api("/import", fourCorners()); await connect(page); await open(page, "Four corners");
  const original = byButton(page, "Slot ne: Picket"), copy = byButton(page, "Slot ne copy: Picket");
  await original.click(); await byButton(page, "Slot precision").click();
  await byButton(page, "Duplicate slot").click();
  await copy.waitFor();
  await byButton(page, "Save revision").click(); await status(page, "Revision 2 · Saved");
  const bundle = (await api(`/get?id=${stored.id}&revision=2`)).bundle;
  assert.equal(bundle.roles.length, 2, "duplicating a slot reuses its role");
  assert.deepEqual(bundle.nodes[0].members.at(-1).link, bundle.nodes[0].members[0].link);
  await byButton(page, "Slot precision").click();
  await page.getByLabel("Forward (km)").fill("1100"); await page.getByLabel("Forward (km)").press("Tab");
  await page.getByLabel("Lateral (km)").fill("1350"); await page.getByLabel("Lateral (km)").press("Tab");
  const { x, y, width, height } = await original.boundingBox(), point = [x + width / 2, y + height / 2];
  const selection = () => page.locator(".slot[aria-pressed=true]").getAttribute("data-slot");
  const before = await selection(); await page.mouse.click(...point);
  assert.notEqual(await selection(), before);
  await page.mouse.click(...point);
  assert.equal(await selection(), before);
});

test("workshop reports unsupported predicates, then compiles, exercises and explicitly accepts a doctrine", { skip: !chromium }, async t => {
  const seen = [];
  const expected = proposal();
  expected.program.rows[0].writes.push({ system: "sensor", aim: { kind: "fixed", angleRad: 0 }, width: .3 });
  const { page, api, pageErrors } = await fixture(t, fakeProvider(input => { seen.push(input.intent); return expected; }));
  const original = await api("/import", fourCorners()); await connect(page); await open(page, "Four corners");
  await byButton(page, "Slot ne: Picket").click(); await byButton(page, "Doctrine").click();
  const intent = page.getByLabel("Doctrine intent", { exact: true });
  await page.locator("#scope-label").click();
  await page.getByLabel("laser · enabled", { exact: true }).check();
  await page.getByLabel("sensor · aim", { exact: true }).check();
  await page.getByLabel("sensor · width", { exact: true }).check();
  assert.equal(await page.getByLabel("shield · enabled", { exact: true }).count(), 0);
  await page.locator("#scope-label").click();
  await intent.fill("Engage only a certain missile.");
  assert.match(await page.locator("#draft-state").innerText(), /Unsaved draft/);
  await byButton(page, "New pattern").click();
  await capture(page, "discard-content-size");
  await byButton(page, "Keep editing").click();
  assert.equal(await intent.inputValue(), "Engage only a certain missile.");
  const consoleErrors = [];
  page.on("console", event => { if (event.type() === "error") consoleErrors.push(event.text()); });
  const [rejection] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/api/patterns/compile") && response.request().method() === "POST"),
    byButton(page, "Compile").click(),
  ]);
  assert.equal(rejection.status(), 200);
  assert.equal((await rejection.json()).ok, false);
  await page.locator("#intent-error").waitFor();
  assert.match(await page.locator("#intent-error").innerText(), /fresh warhead-band evidence.*assignedBandCue/);
  assert.deepEqual(seen, []);
  assert.deepEqual(consoleErrors, []);
  assert.equal(await byButton(page, "Compile").isVisible(), true);
  await assertOnMap(page); await capture(page, "doctrine-warning");
  await intent.fill("Hold fire unless a qualified cue has suspected payload evidence.");
  await byButton(page, "Compile").click();
  await page.getByRole("heading", { name: "Proposed doctrine" }).waitFor();
  assert.match(await page.getByRole("table").innerText(), /warhead-band evidence.*Added/);
  assert.match(await byButton(page, "Accept doctrine").getAttribute("aria-description"), /Run the fixture suite/);
  assert.match(await byButton(page, "Save revision").getAttribute("aria-description"), /Accept or dismiss/);
  await byButton(page, "Run fixtures").click();
  const fixtures = page.locator(".fixture-table tbody tr");
  await fixtures.first().waitFor();
  assert.equal(await fixtures.count(), 6);
  assert.match(await fixtures.filter({ hasText: "Bearing only" }).innerText(), /range and zone crossing are unknown[\s\S]*Base settings retained/);
  assert.match(await fixtures.filter({ hasText: "Suspected payload" }).innerText(), /Laser.*Weapons free/);
  assert.equal(await byButton(page, "Accept doctrine").getAttribute("aria-disabled"), "true");
  for (const row of await fixtures.all()) {
    await row.locator("textarea").fill((await row.innerText()).includes("Suspected payload") ? "Enable laser and narrow sensors" : "Base settings");
    await row.locator("select").selectOption("pass");
  }
  await fixtures.last().locator("select").selectOption("fail");
  assert.equal(await byButton(page, "Accept doctrine").getAttribute("aria-disabled"), "true");
  await fixtures.last().locator("select").selectOption("pass");
  await byButton(page, "Slot nw: Picket").click();
  await byButton(page, "Slot ne: Picket").click();
  assert.match(await page.locator("#fixture-summary").innerText(), /6\/6 match intent/);
  await page.getByLabel("Pattern title").fill("Four corners renamed");
  assert.match(await page.locator("#fixture-summary").innerText(), /6\/6 match intent/);
  assert.match(await page.locator("#doctrine-role").innerText(), /Picket role · applies to 4 slots/);
  await capture(page, "doctrine-renamed");
  await byButton(page, "Library").click();
  await page.getByText("1 pattern", { exact: true }).waitFor();
  await byButton(page, "Import…").click();
  const panels = await page.evaluate(() => {
    const selection = document.querySelector("#selection").getBoundingClientRect();
    return ["library", "draft-tools", "save-tools"].map(id => {
      const r = document.getElementById(id).getBoundingClientRect();
      return selection.left < r.right && selection.right > r.left && selection.top < r.bottom && selection.bottom > r.top;
    });
  });
  assert.deepEqual(panels, [false, false, false]);
  assert.equal(await page.locator("#selection").getAttribute("data-panel"), "doctrine");
  await capture(page, "doctrine-with-library");
  await page.locator("#library-close").click();
  const editor = page.locator("#selection-editor");
  assert.ok(await editor.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop > 0; }));
  for (const control of [page.locator("#selection-close"), byButton(page, "Doctrine"), byButton(page, "Accept doctrine")]) {
    assert.ok(await control.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }));
  }
  await capture(page, "doctrine-fixtures-scrolled");
  await assertOnMap(page); await capture(page, "doctrine-review");
  assert.deepEqual((await api(`/get?id=${original.id}&revision=1`)).bundle.roles[1].program, {});
  await byButton(page, "Accept doctrine").click();
  await page.getByRole("heading", { name: "Current doctrine" }).waitFor();
  await byButton(page, "Save revision").click(); await status(page, "Revision 2 · Saved");
  const saved = (await api(`/get?id=${original.id}&revision=2`)).bundle, persisted = saved.roles[1];
  assert.equal(saved.title, "Four corners renamed");
  assert.deepEqual(persisted.program, expected.program);
  assert.deepEqual(persisted.authoring, { intent: "Hold fire unless a qualified cue has suspected payload evidence.", allowedWrites: ["laser.enabled", "sensor.aim", "sensor.width"] });
  await open(page, "Four corners renamed"); await byButton(page, "Slot ne: Picket").click(); await byButton(page, "Doctrine").click();
  assert.equal(await intent.inputValue(), persisted.authoring.intent);
  assert.match(await page.locator("#scope-label").innerText(), /Allowed writes · 3/);
  assert.deepEqual(seen, ["Hold fire unless a qualified cue has suspected payload evidence."]);
  assert.deepEqual(pageErrors, []);
});

test("workshop can cancel a slow compile and retry a sanitized failure without losing draft words", { skip: !chromium }, async t => {
  let calls = 0;
  const secondStarted = Promise.withResolvers();
  const stopped = Array.from({ length: 2 }, () => Promise.withResolvers());
  const { page, api, pageErrors } = await fixture(t, fakeProvider((_, { signal }) => {
    const call = ++calls;
    if (call <= 2) return new Promise((_, reject) => {
      signal.addEventListener("abort", () => { stopped[call - 1].resolve(); reject(signal.reason); }, { once: true });
      if (call === 2) secondStarted.resolve();
    });
    if (call === 3) throw Object.assign(new Error("Cannot find module; private stack"), { code: "MODULE_NOT_FOUND" });
    return proposal();
  }));
  await api("/import", fourCorners()); await connect(page); await open(page, "Four corners");
  await byButton(page, "Slot ne: Picket").click(); await byButton(page, "Doctrine").click();
  await page.locator("#scope-label").click();
  await page.getByLabel("laser · enabled", { exact: true }).check();
  const intent = page.getByLabel("Doctrine intent", { exact: true });
  await intent.fill("Hold fire unless a qualified cue has suspected payload evidence.");
  await byButton(page, "Compile").click();
  await page.getByText("Compiling · 1 s", { exact: true }).waitFor();
  await byButton(page, "Cancel compile").click();
  await stopped[0].promise;
  assert.match(await page.locator("#draft-state").innerText(), /Unsaved draft/);
  await byButton(page, "Compile").click();
  await secondStarted.promise;
  await intent.fill("Hold fire unless fresh suspected payload evidence is present.");
  assert.match(await page.locator("#intent-error").innerText(), /Compile cancelled: intent changed/);
  await stopped[1].promise;
  await byButton(page, "Compile").click();
  await page.getByText(/compiler dependency is missing/).waitFor();
  assert.match(await page.locator("#intent-error").innerText(), /compiler dependency is missing/);
  assert.doesNotMatch(await page.locator("#intent-error").innerText(), /private stack/);
  await byButton(page, "Compile").click();
  await page.getByRole("heading", { name: "Proposed doctrine" }).waitFor();
  assert.match(await intent.inputValue(), /suspected payload/);
  assert.deepEqual(pageErrors, []);
});

test("workshop Undo restores a removed subtree, kit and placement together", { skip: !chromium }, async t => {
  const { page, api, pageErrors } = await fixture(t);
  const before = fourCorners(), parent = before.nodes[0];
  parent.members = parent.members.filter(m => m.key === "sw");
  parent.formations = parent.formations.slice(0, 1);
  parent.formations[0].slots = parent.formations[0].slots.filter(s => s.member === "sw");
  parent.choose = [];
  const original = await api("/import", before);
  await connect(page); await open(page, before.title);
  const slot = byButton(page, "Slot sw: Picket"), position = await slot.getAttribute("aria-description");
  await slot.click(); await byButton(page, "Slot precision").click();
  await byButton(page, "Remove member").click();
  assert.equal(await slot.count(), 0);
  assert.match(await page.locator("#draft-notice").innerText(), /Removed sw.*Undo/);
  await capture(page, "subtree-removed");
  await page.keyboard.press("Control+z");
  assert.equal(await slot.getAttribute("aria-description"), position);
  assert.match(await page.locator("#draft-notice").innerText(), /Restored sw/);
  await page.keyboard.press("Control+Shift+z");
  assert.equal(await slot.count(), 0);
  const title = page.getByLabel("Pattern title");
  await title.fill("Renamed after removal");
  await title.press("Tab");
  await page.keyboard.press("Control+z");
  assert.equal(await title.inputValue(), "Renamed after removal");
  assert.equal(await slot.getAttribute("aria-description"), position);
  await capture(page, "subtree-restored-after-rename");
  await slot.click(); await byButton(page, "Kit").click();
  assert.equal(await page.locator(".kit-cluster .module-bubble").count(), 4);
  await capture(page, "subtree-restored");
  await byButton(page, "Save revision").click(); await status(page, "Revision 2 · Saved");
  assert.deepEqual((await api(`/get?id=${original.id}&revision=2`)).bundle, { ...before, title: "Renamed after removal" });
  assert.deepEqual(pageErrors, []);
});

test("workshop imports and forks exact revisions, and preserves both edits after a save conflict", { skip: !chromium }, async t => {
  const { page, api, pageErrors, dir } = await fixture(t);
  await connect(page);
  await byButton(page, "Import…").click();
  const imported = fourCorners();
  await page.locator("#import-file").setInputFiles({ name: "corners.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(imported)) });
  await byButton(page, "Import").click();
  await page.getByText("Imported Four corners · r1.", { exact: true }).waitFor();
  const [initial] = (await api("")).rows;
  const title = page.getByLabel("Pattern title");
  assert.equal(await title.inputValue(), "Four corners");
  await title.fill("");
  assert.match(await page.locator("#title-error").innerText(), /nonblank|at least/i);
  assert.equal(await byButton(page, "Save revision").getAttribute("aria-disabled"), "true");
  await title.fill("Local changes");
  await api("/save", { id: initial.id, expectedRevision: 1, bundle: { ...imported, title: "Other tab" } });
  await byButton(page, "Save revision").click();
  await page.getByText("Revision conflict · r1 → r2", { exact: true }).waitFor();
  assert.equal(await title.inputValue(), "Local changes");
  await assertOnMap(page); await capture(page, "save-conflict");
  await byButton(page, "Save draft as fork").click(); await status(page, "Revision 1 · Saved");
  assert.equal(await title.inputValue(), "Local changes (fork)");
  assert.match(await page.locator("#draft-notice").innerText(), /Forked from Four corners r1/);
  await capture(page, "forked-save");
  const local = (await api("")).rows.find(r => r.title === "Local changes (fork)");
  assert.notEqual(local.id, initial.id);
  assert.deepEqual(local.provenance, { kind: "fork", revision: 1, title: "Four corners" });
  assert.equal((await api(`/get?id=${initial.id}&revision=2`)).bundle.title, "Other tab");
  await byButton(page, "Library").click();
  await page.getByRole("list", { name: "Saved patterns" }).getByRole("button", { name: /Other tab/ }).click();
  await page.getByLabel("Revision history").fill("1");
  const [download] = await Promise.all([page.waitForEvent("download"), byButton(page, "Export").click()]);
  const exported = path.join(dir, "export.json"); await download.saveAs(exported);
  const bytes = await fs.readFile(exported);
  assert.deepEqual(bytes, await fs.readFile(path.join(dir, "profile", "patterns", `${initial.id}.1.json`)),
    "the browser does not re-encode portable export bytes");
  assert.deepEqual(JSON.parse(bytes), imported);
  await byButton(page, "Fork revision").click();
  await page.getByLabel("Fork name").fill("Corner reserve");
  await byButton(page, "Create fork").click();
  await page.getByText("Forked Corner reserve · r1", { exact: true }).waitFor();
  assert.match(await byButton(page, "Corner reserve").innerText(), /Forked from Four corners · r1/);
  await capture(page, "library-revisions");
  await open(page);
  assert.equal(await title.inputValue(), "Corner reserve");
  await byButton(page, "Composition").click();
  await page.getByLabel("Slot source").selectOption("node:picket-node");
  await byButton(page, "Add slot").click();
  assert.match(await page.locator("#tree-counts").innerText(), /Depth 2\/3 · 5\/16 expanded slots/);
  for (let i = 0; i < 2; i++) {
    await page.getByLabel("Slot source").selectOption("saved");
    await byButton(page, "Choose revision").click();
    await page.getByRole("list", { name: "Saved patterns" }).getByRole("button", { name: /Other tab/ }).click();
    await byButton(page, "Attach child").click();
    await page.locator("#library").waitFor({ state: "hidden" });
  }
  await page.getByLabel("Slot source").selectOption("");
  await byButton(page, "Add slot").click();
  assert.match(await page.locator("#tree-counts").innerText(), /Depth 3\/3 · 16\/16 expanded slots/);
  await byButton(page, "Add slot").click();
  await page.getByText("This attachment would expand to 17 slots; the limit is 16.").waitFor();
  await assertOnMap(page); await capture(page, "composition-limits");
  assert.deepEqual(pageErrors, []);
});

test("invalid imported definitions remain repairable drafts until explicitly saved", { skip: !chromium }, async t => {
  const { page, api, pageErrors } = await fixture(t);
  const bundle = fourCorners(), missingKit = structuredClone(bundle);
  delete missingKit.roles[1].kit;
  await connect(page);
  await byButton(page, "Import…").click();
  const choose = byButton(page, "Choose JSON…"), dialog = page.getByRole("dialog", { name: "Unsaved import draft" });
  const upload = async (name, raw) => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), choose.press("Enter")]);
    await chooser.setFiles({ name, mimeType: "application/json", buffer: Buffer.from(raw) });
    assert.equal(await page.locator("#import-filename").innerText(), name);
    await byButton(page, "Import").click();
  };
  await upload("broken.json", JSON.stringify(missingKit, null, 2));
  await dialog.waitFor();
  assert.match(await page.locator("#repair-error").innerText(), /Role 2 \(Picket\) has no kit\. Add its module kinds and counts/);
  const raw = dialog.getByLabel("Pattern JSON");
  assert.deepEqual(JSON.parse(await raw.inputValue()), missingKit);
  assert.deepEqual((await api("")).rows, []);
  await capture(page, "workshop-invalid-import-draft");
  await byButton(page, "Discard import").click();
  await upload("syntax.json", "{");
  await dialog.waitFor();
  assert.match(await page.locator("#repair-error").innerText(), /Correct the JSON syntax/);
  await raw.fill(JSON.stringify({ ...bundle, title: "" }));
  await byButton(page, "Apply draft").click();
  await dialog.waitFor({ state: "hidden" });
  await status(page, "Unsaved draft");
  const title = page.getByLabel("Pattern title"), save = byButton(page, "Save revision");
  assert.equal(await title.evaluate(el => el === document.activeElement), true);
  assert.equal(await title.inputValue(), "");
  assert.match(await page.locator("#title-error").innerText(), /nonblank|at least/i);
  assert.equal(await save.isDisabled(), true);
  assert.deepEqual((await api("")).rows, []);
  await capture(page, "workshop-invalid-import-inline");
  await title.fill("Repaired corners");
  await save.click(); await status(page, "Revision 1 · Saved");
  const [record] = (await api("")).rows;
  assert.equal(record.title, "Repaired corners");
  assert.deepEqual(pageErrors, []);
});

test("import repair selects the exact over-limit count and warns before an edited repair reloads", { skip: !chromium }, async t => {
  const { browser, page, api, url, pageErrors } = await fixture(t);
  const bundle = fourCorners();
  bundle.title = "Repair 65";
  bundle.roles[1].kit[1] = { count: 65, kind: "laser" };
  const raw = JSON.stringify(bundle, null, 2);
  async function importDraft(target, source = raw) {
    await connect(target); await byButton(target, "Import…").click();
    await target.locator("#import-file").setInputFiles({ name: "repair.json", mimeType: "application/json", buffer: Buffer.from(source) });
    await byButton(target, "Import").click();
    const editor = target.getByRole("dialog", { name: "Unsaved import draft" }).getByLabel("Pattern JSON");
    await editor.waitFor();
    return editor;
  }
  async function checkCount(editor, entered) {
    assert.equal(await editor.evaluate(el => el === document.activeElement), true);
    const expected = (await editor.inputValue()).indexOf(`"count": ${entered}`) + '"count": '.length;
    assert.deepEqual(await editor.evaluate(el => [el.selectionStart, el.value.slice(el.selectionStart, el.selectionEnd)]), [expected, String(entered)]);
    assert.match(await page.locator("#repair-error").innerText(),
      new RegExp(`Picket · Laser: ${entered} entered; 0–61 allowed \\(64 modules per ship; 3 used by other kinds\\)`));
  }
  const editor = await importDraft(page);
  await checkCount(editor, 65);
  await capture(page, "workshop-import-count-selected");
  await page.keyboard.insertText("64");
  await byButton(page, "Apply draft").click();
  await checkCount(editor, 64);
  await page.keyboard.insertText("61");
  const corrected = (await editor.inputValue()).replace('"Repair 65"', '"Corrected recipe"');
  await editor.fill(corrected);

  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const other = await context.newPage();
  await other.goto(`${url}/pattern-workshop.html`);
  const { roles, ...reordered } = bundle, compact = JSON.stringify({ ...reordered, roles });
  const otherEditor = await importDraft(other, compact);
  assert.deepEqual(await otherEditor.evaluate(el => [el.value.slice(el.selectionStart, el.selectionEnd), el.scrollTop > 0]), ["65", true]);
  await other.keyboard.insertText("60");
  await byButton(other, "Discard import").click();
  await other.reload({ timeout: 5000 });
  assert.equal(await otherEditor.isVisible(), false, "explicit discard clears the reload guard in that context");

  const dialog = page.waitForEvent("dialog");
  const navigation = page.reload({ timeout: 5000 }).catch(error => error);
  const prompt = await dialog;
  assert.equal(prompt.type(), "beforeunload");
  await prompt.dismiss(); await navigation;
  assert.equal(await editor.inputValue(), corrected, "staying preserves both corrections");
  await capture(page, "workshop-import-reload-stayed");
  assert.deepEqual((await api("")).rows, []);
  await byButton(page, "Apply draft").click();
  await editor.waitFor({ state: "hidden" });
  await status(page, "Unsaved draft");
  assert.equal(await page.getByLabel("Pattern title").inputValue(), "Corrected recipe");
  assert.deepEqual((await api("")).rows, []);
  await byButton(page, "Save revision").click(); await status(page, "Revision 1 · Saved");
  await page.reload({ timeout: 5000 });
  assert.deepEqual(pageErrors, []);
});

test("duplicate import shows a visible saved notice and list selection opens beside its map slot", { skip: !chromium }, async t => {
  const { page, api } = await fixture(t);
  const bundle = fourCorners();
  await api("/import", bundle); await connect(page);
  await byButton(page, "Import…").click();
  await page.locator("#import-file").setInputFiles({ name: "corners.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(bundle)) });
  await byButton(page, "Import").click();
  const notice = page.locator("#draft-notice").filter({ hasText: "Imported as a separate copy · Same title" });
  await notice.waitFor();
  await status(page, "Revision 1 · Saved");
  await capture(page, "duplicate-import");
  await byButton(page, "Composition").click();
  await byButton(page, "Select ne").click();
  assert.equal(await notice.isVisible(), false);
  const a = await byButton(page, "Slot ne: Picket").boundingBox(), b = await page.locator("#selection").boundingBox();
  assert.ok(Math.hypot(Math.max(0, b.x - a.x - a.width, a.x - b.x - b.width),
    Math.max(0, b.y - a.y - a.height, a.y - b.y - b.height)) <= 35);
  await capture(page, "composition-locality");
});
