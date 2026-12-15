"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const { parse } = require("acorn");
const { createGameServer } = require("../game-server.cjs");
const { PRESET_ID } = require("../tutorial-scenario.js");
const { launch } = require("./helpers/browser.cjs");

let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const PHASE_MATRIX = {
  "pre-game": { visible: ["#intro"], hidden: ["#deploy", "#fleetBuilder", "#commitStrip", "#postMatchActions"],
    menu: { "#menuMain": false, "#menuVessels": false, "#openConcession": false } },
  deployment: { visible: ["#deploy", "#fleetBuilder"], hidden: ["#intro", "#commitStrip", "#postMatchActions"],
    menu: { "#menuMain": true, "#menuVessels": true, "#openConcession": true } },
  planning: { visible: ["#commitStrip", "#roll"], hidden: ["#intro", "#deploy", "#fleetBuilder", "#postMatchActions"],
    menu: { "#menuMain": true, "#menuVessels": true, "#openConcession": true } },
  complete: { visible: ["#postMatchActions", "#postMatchMainMenu", "#postMatchReplay"],
    hidden: ["#intro", "#deploy", "#fleetBuilder", "#commitStrip"],
    menu: { "#menuMain": true, "#openConcession": false } },
};

const MENU_CONTROLS = [
  "intro:dialog=scenarioDialog",
  "intro:dialog=loadGameDialog",
  "intro:#introTutorial",
  "intro:href=/replays.html",
  "intro:dialog=displayDialog",
  "setupOptions:#menuMain",
  "setupOptions:dialog=scenarioDialog",
  "setupOptions:dialog=loadGameDialog",
  "setupOptions:#menuTutorial",
  "setupOptions:dialog=displayDialog",
  "setupOptions:href=/replays.html",
  "setupOptions:#openInviteDialog",
  "setupOptions:#copyOpponentLink",
  "setupOptions:#openOpponent",
  "setupOptions:#downloadOpponent",
  "setupOptions:dialog=evidenceDialog",
  "setupOptions:summary=menuVessels",
  "setupOptions:#openConcession",
  "setupOptions:summary=menuTools",
  "setupOptions:#openPatternWorkshop",
  "setupOptions:href=/game.html",
  "corner:#helpToggle",
  "postMatchActions:#postMatchMainMenu",
  "postMatchActions:#postMatchNextTutorial",
  "postMatchActions:#postMatchRestartTutorial",
  "postMatchActions:#postMatchReplay",
];

const suite = "tests/navigation-state-matrix-ui.test.cjs";
const expired = "Your page session expired after a server update or restart. Reload the page and try again.";
const localAuth = /Local operator authorization required\./;

function literal(node) {
  if (node?.type === "Literal") return node.value;
  if (node?.type === "TemplateLiteral" && !node.expressions.length) return node.quasis[0].value.cooked;
}

function reference(node) {
  if (node?.type === "ChainExpression") return reference(node.expression);
  if (node?.type === "Identifier") return node.name;
  if (node?.type === "MemberExpression")
    return `${reference(node.object)}.${node.computed ? literal(node.property) : node.property.name}`;
}

async function discoverPhases() {
  const phases = new Set();
  function add(node) {
    if (node?.type === "ConditionalExpression") {
      add(node.consequent);
      add(node.alternate);
      return;
    }
    const name = literal(node);
    if (typeof name === "string") phases.add(name);
  }
  const world = new Set(["w", "world"]);
  const views = new Set(["o", "view", "before", "current", "state.view"].map(name => `${name}.phase`));
  const addObjectPhase = node => {
    if (node?.type !== "ObjectExpression") return;
    for (const prop of node.properties)
      if (prop.type === "Property" && (prop.computed ? literal(prop.key) : prop.key.name ?? literal(prop.key)) === "phase")
        add(prop.value);
  };
  for (const file of ["system-core.js", "system.js"]) {
    const ast = parse(await fs.readFile(path.join(__dirname, "..", file), "utf8"), { ecmaVersion: "latest" });
    const core = file === "system-core.js";
    const isPhase = node => {
      const ref = reference(node);
      return core ? ref === "w.phase" || ref === "world.phase" : views.has(ref);
    };
    function walk(node, fn) {
      if (!node?.type) return;
      if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) fn = node.id?.name;
      if (core) {
        // Scope object fields to worlds, copies of worlds, and the observation return, not cargo histories.
        if (node.type === "VariableDeclarator" && world.has(node.id.name)) addObjectPhase(node.init);
        if (node.type === "ObjectExpression" && node.properties.some(prop =>
          prop.type === "SpreadElement" && world.has(reference(prop.argument)))) addObjectPhase(node);
        if (node.type === "ReturnStatement" && fn === "observe") addObjectPhase(node.argument);
        if (node.type === "AssignmentExpression" && node.operator === "=" && isPhase(node.left)) add(node.right);
      } else if (node.value === "pre-game") add(node);
      if (node.type === "BinaryExpression" && ["===", "!==", "==", "!="].includes(node.operator)) {
        if (isPhase(node.left)) add(node.right);
        if (isPhase(node.right)) add(node.left);
      }
      if (node.type === "SwitchStatement" && isPhase(node.discriminant))
        for (const branch of node.cases) add(branch.test);
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) child.forEach(item => walk(item, fn));
        else walk(child, fn);
      }
    }
    walk(ast);
  }
  return phases;
}

async function discoverMenuControls(page) {
  return page.evaluate(() => {
    const controls = [];
    const help = document.querySelector(".corner-controls > [data-glossary]");
    if (help?.id) controls.push({ key: `corner:#${help.id}`, selector: `#${CSS.escape(help.id)}` });
    for (const container of ["#intro", "#setupOptions .menu-content", "#postMatchActions"]) {
      const scope = container.split(" ")[0].slice(1);
      for (const control of document.querySelectorAll(`${container} :is(button, a, details > summary)`)) {
        if (control.closest("#ships")) continue;
        const attr = (name, value) => `[${name}="${CSS.escape(value)}"]`;
        const href = control.getAttribute("href"), glossary = control.getAttribute("data-glossary");
        const summary = control.matches("details > summary") && control.parentElement.id;
        const dialog = control.getAttribute("data-open-dialog");
        let key, selector;
        if (control.id) [key, selector] = [`#${control.id}`, `#${CSS.escape(control.id)}`];
        else if (dialog !== null) [key, selector] = [`dialog=${dialog}`, attr("data-open-dialog", dialog)];
        else if (glossary !== null) [key, selector] = [glossary ? `glossary=${glossary}` : "glossary", attr("data-glossary", glossary)];
        else if (href !== null) [key, selector] = [`href=${href}`, `a${attr("href", href)}`];
        else if (summary) [key, selector] = [`summary=${summary}`, `#${CSS.escape(summary)} > summary`];
        else key = `${control.localName} "${control.getAttribute("aria-label") || control.textContent.trim()}" (no stable key)`;
        controls.push({ key: `${scope}:${key}`, selector: selector && `${container} ${selector}` });
      }
    }
    return controls;
  });
}

const missing = (expected, actual) => [...expected].filter(key => !actual.has(key)).sort();

test("Relic Run navigation matrix covers every source phase and live menu control", { timeout: 60000 }, async t => {
  const phases = await discoverPhases();
  const registeredPhases = new Set(Object.keys(PHASE_MATRIX));
  const missingPhases = missing(phases, registeredPhases);
  assert.deepEqual(missingPhases, [],
    `Unregistered game phases: ${missingPhases.join(", ")}. Add visibility expectations to PHASE_MATRIX and Playwright transitions in ${suite}.`);
  assert.deepEqual(missing(registeredPhases, phases), [], "PHASE_MATRIX contains phases no longer found in source");
  assert.ok(chromium, "Playwright is required for navigation coverage; install it and set PLAYWRIGHT to its module path.");

  const logDir = path.resolve(".test-work", `navigation-matrix-${randomUUID()}`);
  let server, port, browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { if (server?.listening) await server.shutdown(); }
      finally { await fs.rm(logDir, { recursive: true, force: true }); }
    }
  });
  async function startServer() {
    // Enable the workshop's real startup probe without provisioning a private pattern library.
    const next = createGameServer({ logDir, liveReplay: false, patterns: {} });
    const listening = once(next, "listening");
    next.listen(port ?? 0, "127.0.0.1");
    await listening;
    server = next;
    port ??= server.address().port;
    assert.equal(server.address().port, port);
  }
  await startServer();
  const origin = `http://127.0.0.1:${port}`, systemURL = `${origin}/system.html`, createURL = `${origin}/api/system/matches`;
  browser = await launch({ chromium }, { headless: true });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"] });
  context.setDefaultTimeout(6000);
  context.setDefaultNavigationTimeout(6000);
  const pageErrors = [], httpFailures = [], expectedFailures = new Set();
  context.on("weberror", event => pageErrors.push(`pageerror: ${event.error().message} (${event.page()?.url()})`));
  context.on("response", response => {
    if (response.status() >= 400) httpFailures.push(response);
  });
  const page = await context.newPage();
  const loc = selector => page.locator(selector);
  const visible = (selector, target = page) => target.locator(selector).waitFor({ state: "visible" });
  const hidden = selector => loc(selector).waitFor({ state: "hidden" });
  const text = (selector, hasText) => loc(selector).filter({ hasText }).waitFor({ state: "visible" });
  const postCreate = response => response.url() === createURL && response.request().method() === "POST";
  const creationStatuses = [];
  page.on("response", response => { if (postCreate(response)) creationStatuses.push(response.status()); });
  const visited = new Set(), exercised = new Set(), discovered = new Set(), registered = new Set(MENU_CONTROLS);
  assert.equal(registered.size, MENU_CONTROLS.length, "Duplicate MENU_CONTROLS keys");

  async function scanMenu(target = page) {
    const keys = new Map();
    for (const { key, selector } of await discoverMenuControls(target)) {
      assert.ok(selector && registered.has(key),
        `Unregistered menu control ${key}. Give it a stable key, add it to MENU_CONTROLS, and exercise it in ${suite}.`);
      assert.ok(!keys.has(key), `Ambiguous menu control ${key}. Give each control its own stable key.`);
      keys.set(key, selector);
      discovered.add(key);
    }
    return keys;
  }
  async function activate(key) {
    assert.ok(registered.has(key), `Register ${key} in MENU_CONTROLS before exercising it`);
    const controls = await scanMenu();
    assert.ok(controls.has(key), `Cannot activate ${key}: it is absent from the live menu`);
    await loc(controls.get(key)).click();
    exercised.add(key);
  }
  async function openMenu() {
    if (!(await loc("#setupOptions[open]").count())) await loc("#setupOptions > summary").click();
    await scanMenu();
  }
  async function menu(key) {
    await openMenu();
    await activate(`setupOptions:${key}`);
  }
  async function openTools() {
    await openMenu();
    if (!(await loc("#menuTools[open]").count())) await activate("setupOptions:summary=menuTools");
  }
  async function checkPhase(phase, { tutorial = false, preset = tutorial ? PRESET_ID : null, target = page, side = "a" } = {}) {
    const marker = phase === "pre-game" ? "body.pre-game" : `body:not(.pre-game)[data-phase="${phase}"]`;
    await visible(`${marker}:not(.busy)`, target);
    const observation = await target.evaluate(() => {
      const view = window.__systemUI?.state.view;
      return { phase: view?.phase ?? "pre-game", side: view?.side, preset: view?.preset };
    });
    assert.equal(observation.phase, phase);
    if (phase !== "pre-game") {
      assert.equal(observation.side, side);
      assert.equal(observation.preset, preset, `${phase}: exact preset`);
    }
    const matrix = PHASE_MATRIX[phase];
    for (const selector of matrix.visible)
      assert.equal(await target.locator(selector).isVisible(), true, `${phase} must show ${selector}`);
    for (const selector of matrix.hidden)
      assert.equal(await target.locator(selector).isVisible(), false, `${phase} must hide ${selector}`);
    if (phase === "complete") {
      assert.equal(await target.locator("#postMatchRestartTutorial").isVisible(), !!preset, "Restart belongs only to tutorials");
      assert.equal(await target.locator("#postMatchNextTutorial").isVisible(), !!preset && preset !== PRESET_ID);
    }
    if (tutorial && phase === "deployment") await visible("#tutorialCard", target);
    const topMenu = target.locator("#setupOptions > summary");
    if (!(await target.locator("#setupOptions[open]").count())) await topMenu.click();
    for (const [selector, shown] of Object.entries(matrix.menu))
      assert.equal(await target.locator(selector).isVisible(), shown, `${phase}: menu visibility of ${selector}`);
    await scanMenu(target);
    await topMenu.click();
    visited.add(observation.phase);
  }
  async function closeDialog(selector) {
    await loc(`${selector} [data-close-dialog]`).first().click();
    await hidden(selector);
  }
  async function checkDialog(key, dialog, close = () => closeDialog(dialog)) {
    await activate(key);
    await visible(dialog);
    await close();
  }
  async function loadLink(key, route, marker, { popup = false } = {}) {
    const url = `${origin}${route}`;
    const [response, target] = await Promise.all([
      context.waitForEvent("response", r => r.url() === url && r.request().resourceType() === "document"),
      popup ? page.waitForEvent("popup") : Promise.resolve(page),
      activate(key),
    ]);
    assert.equal(response.status(), 200, `Navigation to ${route}`);
    await target.waitForURL(url, { waitUntil: "load" });
    await visible(marker, target);
    return target;
  }
  async function concession(tutorial = false, preset) {
    await menu("#openConcession");
    await visible("#concessionDialog");
    await loc("#confirmConcession").click();
    await checkPhase("complete", { tutorial, preset });
    assert.match(await loc("#phaseReadout").innerText(), /YOU CONCEDED/);
  }
  async function mainMenu() {
    await menu("#menuMain");
    await checkPhase("pre-game");
    assert.equal(page.url(), systemURL);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("cbeams-system-tab-player")), null);
  }
  async function submitCreation(click, status, json) {
    if (json) await page.route(createURL, route => {
      assert.equal(route.request().method(), "POST");
      return route.fulfill({ status, json });
    }, { times: 1 });
    const [response] = await Promise.all([page.waitForResponse(postCreate), click()]);
    assert.equal(response.status(), status, "Match creation HTTP response");
    if (status >= 400) expectedFailures.add(response);
    return response;
  }
  const create = async click => (await submitCreation(click, 201)).json();
  const newMatch = () => loc("#newMatch").click();
  const matchId = () => page.evaluate(() => window.__systemUI.state.view.matchId);
  const buildToken = () => page.evaluate(() => window.CBEAMS_BUILD.token);
  async function restart() {
    const token = server.operatorToken;
    await server.shutdown();
    await startServer();
    assert.ok(server.operatorToken !== token, "Restart must mint a new operator/browser token");
    assert.ok(await buildToken() === token, "Restart must leave the open tab on the old token until the user acts");
  }

  // Standard match: exercise every pre-game destination before deploying both sides.
  assert.equal((await page.goto(systemURL)).status(), 200);
  await checkPhase("pre-game");
  await checkDialog("intro:dialog=displayDialog", "#displayDialog");
  await openMenu();
  await checkDialog("setupOptions:dialog=displayDialog", "#displayDialog");
  await checkDialog("intro:dialog=loadGameDialog", "#loadGameDialog");
  await loadLink("intro:href=/replays.html", "/replays.html", "#archiveDialog[open]");
  await page.goBack();
  await checkPhase("pre-game");
  await openMenu();
  await loadLink("setupOptions:href=/replays.html", "/replays.html", "#archiveDialog[open]");
  await text("#archiveStatus", "No completed replays available.");
  await page.goBack();
  await checkPhase("pre-game");
  await openTools();
  const [capability, workshop] = await Promise.all([
    context.waitForEvent("response", r => r.url() === `${origin}/api/patterns/local`),
    loadLink("setupOptions:#openPatternWorkshop", "/pattern-workshop.html", "#workshop", { popup: true }),
  ]);
  assert.equal(capability.status(), 200, "Workshop completes its startup check");
  await workshop.close();
  await openTools();
  await checkDialog("corner:#helpToggle", "dialog.instrument-help", async () => {
    await page.getByRole("button", { name: "Close command reference" }).click();
    await hidden("dialog.instrument-help");
  });
  await openTools();
  await loadLink("setupOptions:href=/game.html", "/game.html", "#goBtn");
  await page.goBack();
  await checkPhase("pre-game");

  await activate("intro:dialog=scenarioDialog");
  await visible("#scenarioDialog");
  await page.selectOption("#opponent", "external");
  const standard = await create(newMatch);
  await checkPhase("deployment");
  await hidden("#scenarioDialog");
  await menu("summary=menuVessels");
  await loc("#menuVessels[open]").waitFor({ state: "visible" });
  await menu("dialog=evidenceDialog");
  await visible("#evidenceDialog");
  await page.keyboard.press("Escape");
  await hidden("#evidenceDialog");
  await openMenu();
  const opponent = await loadLink("setupOptions:#openOpponent", "/system.html", 'body[data-phase="deployment"]', { popup: true });
  await checkPhase("deployment", { target: opponent, side: "b" });
  assert.equal(await opponent.evaluate(() => window.__systemUI.state.view.matchId), standard.matchId);
  await opponent.close();
  const [download] = await Promise.all([page.waitForEvent("download"), menu("#downloadOpponent")]);
  assert.equal(download.suggestedFilename(), "system-player-b.json");
  assert.equal(await download.failure(), null);
  await loc("#setupOptions > summary").press("Escape");

  const [deployed] = await Promise.all([
    page.waitForResponse(r => r.url() === `${createURL}/${standard.matchId}/deploy` && r.request().method() === "POST"),
    loc("#deploy").click(),
  ]);
  assert.equal(deployed.status(), 200, "Player A deploys with the UI");
  const bURL = `${createURL}/${standard.matchId}`, headers = { Authorization: `Bearer ${standard.players.b.token}` };
  const bView = await fetch(bURL, { headers });
  assert.equal(bView.status, 200);
  const { plan } = await bView.json();
  const bDeployed = await fetch(`${bURL}/deploy`, { method: "POST",
    headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ plan }) });
  assert.equal(bDeployed.status, 200, "Player B deploys with the API");
  assert.equal((await bDeployed.json()).phase, "planning");
  await checkPhase("planning");
  await concession();
  await loadLink("postMatchActions:#postMatchReplay", `/replays.html?id=${standard.matchId}`, 'body[data-instrument="replay"] #transport');
  // The host deliberately captures no frames. The replay page must render that gap, not get stuck loading.
  await text("#status:not(.error)", /Replay gap: No captured accepted frames/);
  await hidden("#transport button:has-text('Cancel generation')");
  await page.goBack();
  await checkPhase("complete");
  await activate("postMatchActions:#postMatchMainMenu");
  await checkPhase("pre-game");

  // Start Ember Watch three times, then resume the still-deploying third match from Recent games.
  const pickTutorial = async (open, preset = PRESET_ID) => {
    await open();
    await visible("#tutorialDialog[open]");
    await hidden("#scenarioDialog");
    await loc(`#tutorialChoices [data-preset="${preset}"]`).click();
    await hidden("#tutorialDialog");
  };
  const introTutorial = preset => pickTutorial(() => activate("intro:#introTutorial"), preset);
  const menuTutorial = preset => pickTutorial(() => menu("#menuTutorial"), preset);
  const firstTutorial = await create(introTutorial);
  await checkPhase("deployment", { tutorial: true });
  await concession(true);
  const restartedTutorial = await create(() => activate("postMatchActions:#postMatchRestartTutorial"));
  await checkPhase("deployment", { tutorial: true });
  await mainMenu();
  const thirdTutorial = await create(menuTutorial);
  await checkPhase("deployment", { tutorial: true });
  assert.equal(new Set([firstTutorial.matchId, restartedTutorial.matchId, thirdTutorial.matchId]).size, 3);
  await mainMenu();
  await openMenu();
  await checkDialog("setupOptions:dialog=loadGameDialog", "#loadGameDialog");
  await activate("intro:dialog=loadGameDialog");
  await loc(".recent-match").filter({ hasText: thirdTutorial.matchId.slice(0, 8) })
    .getByRole("button", { name: "Resume", exact: true }).click();
  await hidden("#loadGameDialog");
  await checkPhase("deployment", { tutorial: true });
  assert.equal(await matchId(), thirdTutorial.matchId);
  await mainMenu();

  const sensors = "drill-sensors-v1";
  await create(() => introTutorial(sensors));
  await checkPhase("planning", { preset: sensors });
  await concession(true, sensors);
  await create(() => activate("postMatchActions:#postMatchNextTutorial"));
  await checkPhase("planning", { preset: "drill-flank-cloak-v1" });
  await mainMenu();

  await menu("dialog=scenarioDialog");
  await create(() => loc("#newInviteMatch").click());
  await text("#inviteStatus", "Waiting for Player B");
  await closeDialog("#inviteDialog");
  await checkPhase("deployment");
  await menu("#openInviteDialog");
  await text("#inviteStatus", "Waiting for Player B");
  const invite = await loc("#inviteUrlField").inputValue();
  assert.ok(invite.startsWith(`${systemURL}#invite=`));
  await closeDialog("#inviteDialog");
  await menu("#copyOpponentLink");
  await text("#copyOpponentLink", "Invite link copied");
  assert.ok(await page.evaluate(() => navigator.clipboard.readText()) === invite, "Clipboard contains the current invite");
  await mainMenu();

  // Replace the real server twice without navigating or editing browser credentials first.
  await create(introTutorial);
  await checkPhase("deployment", { tutorial: true });
  await concession(true);
  await restart();
  await menu("dialog=scenarioDialog");
  const stale = await (await submitCreation(newMatch, 403)).json();
  assert.equal(stale.code, "STALE_SESSION_TOKEN");
  await text("#setupError", expired);
  assert.equal(await loc("#setupError").innerText(), expired);
  await visible("#scenarioDialog");
  await hidden("#error");
  await closeDialog("#scenarioDialog");
  const writesBeforeReload = creationStatuses.length, documentRequests = [];
  const recordDocument = req => { if (req.resourceType() === "document") documentRequests.push(req.url()); };
  page.on("request", recordDocument);
  await submitCreation(menuTutorial, 403);
  await checkPhase("deployment", { tutorial: true });
  page.off("request", recordDocument);
  assert.deepEqual(creationStatuses.slice(writesBeforeReload), [403, 201], "Tutorial retries exactly once on the fresh page");
  assert.deepEqual(documentRequests, [`${systemURL}?preset=${PRESET_ID}&tutorialReloaded=1`], "Exactly one tutorial recovery navigation");
  assert.equal(page.url(), systemURL);
  assert.ok(await buildToken() === server.operatorToken, "Tutorial recovery uses the restarted server's token");
  await hidden("#scenarioDialog");
  await hidden("#error");
  await restart();
  await mainMenu();
  assert.ok(await buildToken() === server.operatorToken, "Main menu fetched the second restarted server's token");
  await menu("dialog=scenarioDialog");
  await page.selectOption("#opponent", "external");
  await create(newMatch);
  await checkPhase("deployment");
  await mainMenu();

  // Both tutorial entry points use the global alert; setup submissions keep their own dialog open.
  for (const [status, error] of [[503, "Match creation is temporarily unavailable."], [403, "Match creation is forbidden."]]) {
    for (const tutorial of [introTutorial, menuTutorial]) {
      await submitCreation(tutorial, status, { error });
      await text("#error", `Ember Watch could not start: ${error}`);
      assert.doesNotMatch(await loc("#error").innerText(), localAuth);
      await hidden("#scenarioDialog");
      await hidden("#setupError");
    }
    await menu("dialog=scenarioDialog");
    await submitCreation(newMatch, status, { error });
    await text("#setupError", `Game could not start: ${error}`);
    assert.doesNotMatch(await loc("#setupError").innerText(), localAuth);
    await visible("#scenarioDialog");
    await hidden("#error");
    await create(newMatch);
    await hidden("#scenarioDialog");
    await hidden("#setupError");
    await hidden("#error");
    await checkPhase("deployment");
    await mainMenu();
  }

  assert.deepEqual(missing(registered, discovered), [], "Remove stale MENU_CONTROLS entries absent from the live DOM");
  assert.deepEqual(missing(registered, exercised), [], `Activate every registered menu control in ${suite}`);
  assert.deepEqual(missing(phases, visited), [], `Visit every source phase and check its matrix in ${suite}`);
  assert.deepEqual(pageErrors, [], "No uncaught browser errors, including popups");
  assert.deepEqual(httpFailures.filter(r => !expectedFailures.has(r)).map(r => `HTTP ${r.status()} ${r.request().method()} ${r.url()}`),
    [], "No unexpected HTTP failures, including popups");
});
