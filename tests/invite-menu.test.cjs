"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { FONTS } = require("../font-assets.cjs");
const { launch } = require("./helpers/browser.cjs");

let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const publicOrigin = "https://play.example.test";
const inviteMode = { inviteMode: true, controllers: { a: "external", b: "external" } };
const bearer = token => ({ Authorization: `Bearer ${token}` });
const hash = value => createHash("sha256").update(value).digest("hex");

async function serve(t, options = {}) {
  const logDir = path.resolve(".test-work", `invite-menu-${randomUUID()}`);
  const port = () => server.address().port;
  let server;
  async function start() {
    server = createGameServer({ logDir, liveReplay: false, ...options });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  t.after(async () => {
    try { if (server?.listening) await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  await start();
  return {
    address: () => `http://127.0.0.1:${port()}`,
    token: () => server.operatorToken,
    manifest: id => path.join(logDir, "matches", `${id}.json`),
    restart: async () => { await server.shutdown(); await start(); },
  };
}

test("invite authorization, restart persistence, atomic claim rotation, and browser isolation headers", async t => {
  const host = await serve(t, { publicOrigin, basePath: "/cbeams" });
  const request = (url, body, headers) => fetch(`${host.address()}/cbeams${url}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Origin: publicOrigin, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  async function create(options, status = 201) {
    const response = await request("/api/system/matches", options, { "X-Cbeams-Token": host.token() });
    assert.equal(response.status, status);
    return response.json();
  }
  const api = id => `/api/system/matches/${id}`;
  const claim = (id, inviteToken, headers) => request(`${api(id)}/claim-invite`, { inviteToken }, headers);
  const invite = (id, token, body) => request(`${api(id)}/invite`, body, token ? bearer(token) : undefined);
  await create({ inviteMode: true }, 400);
  await create({ ...inviteMode, preset: "ember-watch" }, 400);
  await create({ ...inviteMode, patternTest: {} }, 400);
  await create({ ...inviteMode, controllers: { a: "external", b: "ai" } }, 400);
  const legacy = await create({ ...inviteMode, inviteMode: false });
  assert.ok(legacy.players.b.token);
  assert.equal((await claim(legacy.matchId, "0".repeat(64))).status, 400);
  const legacyStatus = await invite(legacy.matchId, legacy.players.a.token);
  assert.deepEqual(await legacyStatus.json(), { inviteMode: false, claimed: false, claimedAt: null, expiresAt: null });
  const builtin = await create({});
  assert.equal((await invite(builtin.matchId, builtin.players.a.token, {})).status, 400);

  const made = await create(inviteMode), { matchId, players: { a }, invite: initial } = made;
  assert.deepEqual(Object.keys(made.players), ["a"]);
  const savedText = await fs.readFile(host.manifest(matchId), "utf8"), saved = JSON.parse(savedText);
  assert.ok(!savedText.includes(initial.token));
  assert.equal(saved.invite.hash, hash(initial.token));
  assert.equal((await invite(matchId)).status, 403);
  assert.equal((await invite(matchId, initial.token)).status, 403);
  assert.equal((await claim(matchId, initial.token, { Origin: "https://other.example.test" })).status, 403);
  assert.equal((await claim(matchId, "malformed")).status, 400);
  assert.equal((await claim(randomUUID(), initial.token)).status, 404);
  assert.equal((await claim(matchId, "0".repeat(64))).status, 403);

  const regen = await invite(matchId, a.token, {});
  assert.equal(regen.status, 200);
  const link = await regen.json();
  assert.notEqual(link.token, initial.token);
  assert.equal((await claim(matchId, initial.token)).status, 403);
  const expired = await create(inviteMode);
  const expiredSaved = JSON.parse(await fs.readFile(host.manifest(expired.matchId), "utf8"));
  expiredSaved.invite.expiresAt = Date.now() - 1;
  await host.restart();
  await fs.writeFile(host.manifest(expired.matchId), JSON.stringify(expiredSaved));
  const timedOut = await claim(expired.matchId, expired.invite.token);
  assert.equal(timedOut.status, 410);
  assert.match((await timedOut.json()).error, /expired/);
  const attempts = await Promise.all([claim(matchId, link.token), claim(matchId, link.token)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 410]);
  const winner = await attempts.find(r => r.ok).json();
  assert.equal(winner.matchId, matchId);
  assert.equal(winner.side, "b");
  assert.match(winner.token, /^[a-f0-9]{64}$/);
  assert.notEqual(winner.token, link.token);
  assert.match((await attempts.find(r => !r.ok).json()).error, /already been used/);
  const claimed = JSON.parse(await fs.readFile(host.manifest(matchId), "utf8"));
  assert.notEqual(claimed.auth.b, saved.auth.b);
  assert.equal(claimed.auth.b, hash(winner.token));
  assert.equal(claimed.invite.used, true);
  const status = await (await invite(matchId, a.token)).json();
  assert.deepEqual(status, { inviteMode: true, claimed: true, claimedAt: claimed.invite.claimedAt, expiresAt: link.expiresAt });
  assert.ok(Number.isFinite(Date.parse(status.claimedAt)));
  assert.equal((await invite(matchId, winner.token)).status, 403);
  assert.equal((await invite(matchId, a.token, {})).status, 409);

  await host.restart();
  const observation = await request(api(matchId), undefined, bearer(winner.token));
  assert.equal(observation.status, 200);
  assert.equal((await observation.json()).side, "b");
  assert.equal((await request(api(matchId), undefined, bearer(link.token))).status, 403);
  assert.equal((await claim(matchId, link.token)).status, 410);
  for (const response of [observation, await request("/system.html"), await request("/audio/adjutant/standby.mp3"),
    await request(`/fonts/${FONTS[0]}`)]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
  }
});

test("Human plus Start game on a hosted server opens a one-time invitation", { skip: !chromium, timeout: 30000 }, async t => {
  const browser = await launch({ chromium }, { headless: true });
  t.after(() => browser.close());
  const host = await serve(t, { publicOrigin, basePath: "/cbeams",
    aiOpponent: { probe: async () => ({ available: true, reason: "" }) } });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const url = host.address() + "/cbeams/system.html";
  await page.goto(url);
  assert.equal(await page.locator("#intro a").getAttribute("href"), "/cbeams/replays.html");
  await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
  await page.waitForFunction(() => document.querySelector("#opponent").value === "ai");
  await page.selectOption("#opponent", "external");
  assert.equal(await page.textContent("#opponent-combobox"), "Human");
  const creation = page.waitForResponse(response => response.url().endsWith("/api/system/matches") &&
    response.request().method() === "POST");
  await page.locator("#newMatch").click();
  const response = await creation;
  assert.equal(response.status(), 201, await response.text());
  const { controllers, inviteMode } = response.request().postDataJSON();
  assert.deepEqual({ controllers, inviteMode }, { controllers: { a: "external", b: "external" }, inviteMode: true });
  const { matchId, players } = await response.json();
  assert.deepEqual(Object.keys(players), ["a"]);
  await page.getByText("Waiting for Player B", { exact: true }).waitFor();
  const link = await page.inputValue("#inviteUrlField");
  assert.ok(link.startsWith(`${url}#invite=${matchId}.`), link);
  const friend = await browser.newPage();
  await friend.goto(link);
  await friend.waitForFunction(id => window.__systemUI?.state.view?.side === "b" &&
    window.__systemUI.state.view.matchId === id && !window.__systemUI.state.busy, matchId);
});

test("1920×1080 menu, invites, recent games, audio settings, and tutorial dock", { skip: !chromium, timeout: 90000 }, async t => {
  const host = await serve(t);
  const url = host.address() + "/system.html", shots = path.resolve(".test-work", "cbeams-menu-shots");
  const browser = await launch({ chromium }, { headless: true });
  t.after(() => browser.close());
  const errors = [];
  async function open() {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce",
      permissions: ["clipboard-read", "clipboard-write"] });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => document.addEventListener("focusin", event => {
      if (event.target.id === "adjutantInput") window.adjutantFocused = true;
    }));
    return page;
  }
  const ready = (page, side) => page.waitForFunction(side => window.__systemUI?.state.view?.side === side &&
    !window.__systemUI.state.busy, side);
  const menu = page => page.locator("#setupOptions > summary").click();
  async function shot(page, name) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(shots, `${name}.png`), animations: "disabled" });
  }
  await fs.mkdir(shots, { recursive: true });
  const a = await open();
  await a.goto(url);
  assert.deepEqual(await a.locator("#intro button:visible").allTextContents(), ["New game", "Load game", "Tutorial", "Settings"]);
  assert.equal(await a.locator("dialog[open]").count(), 0);
  await menu(a);
  assert.deepEqual(await a.locator("#setupOptions .menu-content > :is(button,a,details):visible").evaluateAll(nodes =>
    nodes.map(el => (el.querySelector("summary") || el).textContent.trim())),
  ["New game…", "Load game…", "Tutorial", "Settings", "Replays", "Tools"]);
  await shot(a, "pregame-menu");
  await a.locator("#menuTools > summary").click();
  assert.deepEqual(await a.locator("#menuTools :is(a,button):visible").allTextContents(), ["Pattern workshop", "Tactical laboratory"]);
  assert.equal(await a.locator(".corner-controls button[data-glossary]").count(), 1);
  await a.locator('#setupOptions [data-open-dialog="scenarioDialog"]').click();
  await a.mouse.move(400, 500);
  await shot(a, "new-game-dialog");
  assert.deepEqual(await a.locator("#opponent option").evaluateAll(options => options.map(o => o.value)),
    ["external", "ai"]);
  await a.locator("#newInviteMatch").click();
  await a.getByText("Waiting for Player B", { exact: true }).waitFor();
  await ready(a, "a");
  assert.match(await a.innerText("#inviteExpiry"), /^Expires /);
  assert.equal(await a.locator("#adjutantPanel").isVisible(), true);
  assert.equal(await a.evaluate(() => !!window.adjutantFocused), false);
  await shot(a, "invite-dialog");
  const link = await a.inputValue("#inviteUrlField");
  assert.match(link, /\/system\.html#invite=[a-f0-9-]{36}\.[a-f0-9]{64}$/);
  await a.locator("#copyInviteDialogBtn").click();
  await a.getByText("Invite link copied", { exact: true }).waitFor();
  assert.equal(await a.evaluate(() => navigator.clipboard.readText()), link);

  const b = await open();
  let scrubbed;
  await b.route("**/claim-invite", async route => {
    scrubbed = await b.evaluate(() => location.pathname + location.hash);
    assert.equal(route.request().headers().authorization, undefined);
    await route.continue();
  });
  await b.goto(link);
  await ready(b, "b");
  assert.equal(scrubbed, "/system.html");
  assert.equal(b.url(), url);
  const credentials = await b.evaluate(() => ({
    session: JSON.parse(sessionStorage.getItem("cbeams-system-tab-player")),
    local: JSON.parse(localStorage.getItem("cbeams-system-player")),
    recent: JSON.parse(localStorage.getItem("cbeams-recent-matches"))[0],
  }));
  assert.equal(credentials.session.side, "b");
  assert.deepEqual(credentials.session, credentials.local);
  assert.equal(credentials.session.token, credentials.recent.token);
  assert.notEqual(credentials.session.token, link.split(".").at(-1));

  const third = await open();
  await third.goto(link);
  await third.getByText("This invite link has already been used.", { exact: true }).waitFor();
  assert.equal(await third.isVisible("#loadGameDialog"), true);
  assert.equal(await third.evaluate(() => document.activeElement.id), "joinInviteInput");
  assert.equal(third.url(), url);
  assert.equal(await third.locator("#adjutantPanel").isVisible(), false);
  await third.keyboard.press("Escape");
  await third.locator('#intro [data-open-dialog="loadGameDialog"]').click();
  assert.equal(await third.locator("#recentMatchesList").textContent(), "No recent games.");

  await a.getByRole("button", { name: "Done", exact: true }).click();
  await menu(a);
  await a.locator("#openInviteDialog").click();
  await a.getByText("Player B joined", { exact: true }).waitFor();
  assert.equal(await a.isVisible("#inviteExpiry"), false);
  assert.equal(await a.locator("#inviteUrlField").isVisible(), false);
  assert.equal(await a.locator("#regenerateInviteBtn").isDisabled(), true);
  await a.keyboard.press("Escape");
  await menu(a);
  await a.locator('#setupOptions [data-open-dialog="loadGameDialog"]').click();
  assert.match(await a.locator("#recentMatchesList").innerText(), /Relic Run · Side A.*Deployment · Turn 0/s);
  assert.equal(await a.locator("#saveOwnCredential").isVisible(), true);
  await shot(a, "load-game-dialog");
  const first = await a.evaluate(() => window.__systemUI.state.player.matchId);
  await a.getByRole("button", { name: "Resume", exact: true }).click();
  await ready(a, "a");
  assert.equal(await a.locator("#loadGameDialog").isVisible(), false);
  assert.equal(await a.evaluate(() => window.__systemUI.state.player.matchId), first);

  await menu(a);
  await a.locator('#setupOptions [data-open-dialog="scenarioDialog"]').click();
  await a.locator("#newInviteMatch").click();
  await a.getByText("Waiting for Player B", { exact: true }).waitFor();
  const firstLink = await a.inputValue("#inviteUrlField");
  await a.reload();
  await ready(a, "a");
  await menu(a);
  await a.locator("#openInviteDialog").click();
  await a.getByText("Waiting for Player B", { exact: true }).waitFor();
  assert.equal(await a.locator("#inviteUrlField").isVisible(), false, "invite plaintext does not survive reloading");
  await a.locator("#regenerateInviteBtn").click();
  await a.locator("#inviteUrlField").waitFor();
  assert.notEqual(await a.inputValue("#inviteUrlField"), firstLink);
  const raw = (await a.inputValue("#inviteUrlField")).split("#invite=")[1];
  await third.fill("#joinInviteInput", raw);
  await third.locator("#joinInviteBtn").click();
  await ready(third, "b");
  assert.equal(await third.locator("#loadGameDialog").isVisible(), false);
  assert.equal(await third.evaluate(() => window.__systemUI.state.player.matchId), raw.split(".")[0]);

  await third.locator("#adjutantCollapse").click();
  assert.equal(await third.evaluate(() => sessionStorage.getItem("cbeams-adjutant-collapsed")), "1");
  await third.reload();
  await ready(third, "b");
  assert.equal(await third.locator("#adjutantPanel").isVisible(), false);
  await third.locator("#adjutantToggle").click();
  assert.equal(await third.evaluate(() => document.activeElement.id), "adjutantInput");
  assert.equal(await third.evaluate(() => sessionStorage.getItem("cbeams-adjutant-collapsed")), null);
  await menu(third);
  await third.locator('#setupOptions [data-open-dialog="displayDialog"]').click();
  await third.getByRole("checkbox", { name: "Mute audio", exact: true }).check();
  await third.keyboard.press("Escape");
  assert.equal(await third.getAttribute("#adjutantMute", "aria-pressed"), "true");
  await third.locator("#adjutantMute").click();
  await menu(third);
  await third.locator('#setupOptions [data-open-dialog="displayDialog"]').click();
  assert.equal(await third.getByRole("checkbox", { name: "Mute audio", exact: true }).isChecked(), false);
  await third.keyboard.press("Escape");

  const legacy = await fetch(host.address() + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": host.token() },
    body: JSON.stringify({ controllers: inviteMode.controllers }) });
  assert.equal(legacy.status, 201);
  const made = await legacy.json();
  const oldLink = `${url}#join=${Buffer.from(JSON.stringify({ matchId: made.matchId, ...made.players.b })).toString("base64url")}`;
  await menu(third);
  await third.locator('#setupOptions [data-open-dialog="loadGameDialog"]').click();
  await third.fill("#joinInviteInput", oldLink);
  await third.locator("#joinInviteBtn").click();
  await ready(third, "b");
  assert.equal(await third.evaluate(() => window.__systemUI.state.player.matchId), made.matchId);
  await menu(third);
  await third.locator('#setupOptions [data-open-dialog="loadGameDialog"]').click();
  assert.equal(await third.locator(".recent-match").count(), 2);
  await third.getByRole("button", { name: /Remove .*Side B/ }).last().click();
  assert.equal(await third.locator(".recent-match").count(), 1);
  assert.match(await third.locator(".recent-match").innerText(), new RegExp(made.matchId.slice(0, 8)));

  const tutorial = await open();
  await tutorial.goto(url);
  await tutorial.locator("#introTutorial").click();
  await tutorial.locator('#tutorialDialog [data-preset="relic-tutorial-v1"]').click();
  await ready(tutorial, "a");
  await tutorial.locator(".tutorial-title").hover();
  await tutorial.locator("#adjutantLog").getByText(/Drag the highlighted Capture module/).waitFor();
  const dockLayout = () => tutorial.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    return { card: box("#tutorialCard").bottom, dock: box("#adjutantDock").top, panel: box("#adjutantPanel").height };
  });
  const expanded = await dockLayout();
  assert.ok(expanded.card + 6 <= expanded.dock && expanded.panel > 0 && expanded.panel <= 330, JSON.stringify(expanded));
  await shot(tutorial, "tutorial-open-adjutant");
  await tutorial.locator("#adjutantCollapse").click();
  await tutorial.waitForFunction(openBottom => document.querySelector("#tutorialCard").getBoundingClientRect().bottom > openBottom,
    expanded.card);
  const closed = await dockLayout();
  assert.ok(closed.card + 6 <= closed.dock && closed.panel === 0, JSON.stringify(closed));
  assert.deepEqual(errors, []);
});
