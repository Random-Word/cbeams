"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), P = require("../play-state.js");
const { launch } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

function fixture() {
  const w = S.create(1573, 12, { rulesVersion: 21, budget: 300, deploymentBudgetPolicy: "exact-v1",
    arrivalScenario: "fold-arrival", objectiveVisibility: "public-v1" });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ships = w.ships.filter(s => s.side === "a");
  S.applyCommands(w, "a", { squadrons: [{ kind: "upsert", name: "Survey", members: [ships[0].id, ships[2].id] }] }, { assess: false });
  const o = S.observe(w, "a"), [lead, reserve] = o.own;
  const bodyId = o.publicRelicSites[0].bodyId;
  lead.flight = { mode: "capture", bodyId, startedAt: 0 };
  lead.captain.program.briefing = "Recover at Vesper, then withdraw.";
  reserve.captain.commanderHold = { at: 0, since: 0, sinceTurn: 0, statedAt: 0, purpose: "Relief", reviewAt: 0 };
  o.own.at(-1).flightOwner = { kind: "captain", id: "lookout" };
  return { w, o };
}

test("all formations, squadrons and solos survive the shared overview; routes and reserves stay distinct from edits", () => {
  const { o } = fixture(), { bodyId } = o.publicRelicSites[0];
  const members = o.own.slice(4, 7).map(s => s.id);
  for (const ship of o.own.slice(4, 7)) ship.flight = { mode: "formation", id: "flank", _formationMembers: members,
    objective: { mode: "orbit", bodyId } };
  o.truth = { name: "hidden-opponent" };
  const command = { groups: [{ shipIds: [o.own[0].id], flight: { mode: "coast" } },
    { shipIds: [o.own[1].id], briefing: "Wait for relief." }] };
  const view = P.commander(o), full = P.strategicOverview(view, { command }), compact = P.compactOverview(full);
  const rows = full.groups.flatMap(g => g.members);
  assert.equal(full.hulls, 21);
  assert.equal(full.groups.find(g => g.kind === "formation").members.length, 3);
  assert.equal(full.groups.find(g => g.kind === "squadron").members.length, 2);
  assert.equal(rows[0].route, `capture ${bodyId}`);
  assert.equal(rows[0].draft, "coast");
  assert.match(rows[0].intent, /withdraw/);
  assert.ok(rows.some(r => r.draft === "briefing" && r.nextIntent === "Wait for relief."));
  assert.equal(full.reserves, 1);
  assert.ok(rows.some(r => r.reserve?.purpose === "Relief" && r.issues.includes("reserve due")));
  assert.ok(rows.at(-1).issues.includes("captain flight"));
  assert.equal(full.sites[0].timelines[0].shipId, rows[0].id);
  assert.ok(full.sites.every(s => s.occupancy === "unknown"));
  assert.doesNotMatch(JSON.stringify(full), /hidden-opponent/);
  assert.deepEqual(compact.standing.flatMap(r => r[0]).sort(), o.own.map(s => s.id).sort());
  assert.deepEqual(P.decisionTurnBrief(view, { command }).decisionBrief.overview, compact);
  assert.equal(P.decisionTurnBrief(view).decisionBrief.tasks.omitted, 9);
  assert.deepEqual(P.inspect(view, { kind: "board", facet: "full" }).data.overview, P.strategicOverview(view));
});

test("failed approaches carry no working ETA and a sealed command supersedes a local draft", () => {
  const { o } = fixture(), lead = o.own[0];
  lead.flightProgress = { status: "failed", failure: { code: "TIMEOUT" } };
  o.submitted = true;
  o.ownPending = { hold: [lead.id] };
  const overview = P.strategicOverview(P.commander(o), { command: { continue: [lead.id] } });
  const member = overview.groups[0].members[0];
  assert.equal(member.sealed, "hold");
  assert.equal(member.draft, undefined);
  assert.ok(member.issues.includes("TIMEOUT"));
  assert.deepEqual(overview.sites[0].timelines, []);
});

test("overview focuses a site, group and exceptional hull without staging an order", { skip: !chromium }, async () => {
  const shots = path.resolve(".test-work/overview-shots");
  await fs.mkdir(shots, { recursive: true });
  const dir = await fs.mkdtemp(path.join(shots, "ui-")), server = require("../game-server.cjs").createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", e => errors.push(e.stack));
    page.setDefaultTimeout(6000);
    const url = `http://127.0.0.1:${server.address().port}`, matchId = require("node:crypto").randomUUID();
    const { o, w } = fixture();
    Object.assign(o, { matchId, submitted: false, readiness: { a: false, b: false } });
    await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
      { matchId, url, side: "a", token: "fixture" });
    await page.route(`**/api/system/matches/${matchId}**`, route => {
      if (!route.request().url().endsWith("/preview")) return route.fulfill({ json: o });
      const { command, horizon } = route.request().postDataJSON();
      return route.fulfill({ json: S.preview(w, "a", command, { horizon }) });
    });
    await page.goto(url + "/system.html");
    await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !window.__systemUI.state.busy);
    const orders = () => page.evaluate(() => {
      const { groups, held, continued, squadrons } = window.__systemUI.state;
      return { groups, held, continued, squadrons };
    });
    const before = await orders();
    await page.keyboard.press("z");
    await page.locator("#strategicOverview").waitFor();
    assert.equal(await page.locator("[data-overview-ship]").count(), 21);
    const visible = () => page.locator("[data-overview-ship]:visible").evaluateAll(rows => rows.map(row => row.dataset.overviewShip));
    assert.deepEqual(await visible(), [o.own[1].id, o.own.at(-1).id, o.own[0].id, o.own[2].id]);
    assert.match(await page.locator(`[data-overview-ship="${o.own[0].id}"]`).innerText(), /Capture requires L0/);
    const idle = page.getByRole("button", { name: /17 idle hulls/ });
    assert.equal(await idle.getAttribute("aria-expanded"), "false");
    const sites = await page.locator("#overviewSites").boundingBox();
    await page.mouse.move(800, 460);
    assert.ok(await page.locator("#overviewFleet").evaluate(el => el.scrollHeight <= el.clientHeight));
    await page.screenshot({ path: path.join(shots, "strategic-overview.png") });
    await idle.press("Enter");
    assert.deepEqual((await visible()).sort(), o.own.map(s => s.id).sort());
    assert.deepEqual(await page.locator("#overviewSites").boundingBox(), sites);
    assert.ok(await idle.evaluate(el => el === document.activeElement));
    await idle.press("Space");
    await page.click(".overview-group [aria-expanded=true]");
    assert.deepEqual(await visible(), [o.own[1].id, o.own.at(-1).id]);
    await page.click("#overviewReview");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.overviewShip), o.own[1].id);
    await page.click("[data-overview-group]");
    assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]), o.squadrons[0].members.map(m => m.shipId));
    await page.click("#openOverview");
    await page.locator("[data-overview-site]").first().click();
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => window.__systemUI.state.picked), o.publicRelicSites[0].bodyId);
    await page.keyboard.press("z");
    await page.locator(`[data-overview-ship="${o.own.at(-1).id}"]`).click();
    assert.equal(await page.evaluate(() => window.__systemUI.state.picked), o.own.at(-1).id);
    await page.keyboard.press("z");
    await page.keyboard.press("Escape");
    assert.ok(await page.locator("#strategicOverview").isHidden());
    assert.deepEqual(await orders(), before);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
