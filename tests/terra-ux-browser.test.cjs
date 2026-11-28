"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const browserModule = process.env.TERRA_UX_BROWSER_MODULE || "../terra-ux-browser.cjs";
const { startBrowser, allowedRequest, hash, call, treeBytes, browserContract, artifactMonitor,
  createPlayerInteractionGuard } = require(browserModule);

const root = path.resolve(process.env.TERRA_UX_BROWSER_TEST_DIR || ".test-work/terra-ux-prep/validation");
const playwright = process.env.PLAYWRIGHT;
const id = "11111111-1111-4111-8111-111111111111";
const players = { a: { matchId: id, side: "a", token: "a".repeat(64) },
  b: { matchId: id, side: "b", token: "b".repeat(64) } };
const observation = side => ({ matchId: id, side, phase: "deployment", turn: 0, time: 0,
  rules: { budget: 125, deploymentBudgetPolicy: "exact-v1", fixedPlanningWindow: 600, signalPropagation: "instant-v1",
    signalStrategy: "instant-history-v1", layerScales: [1, .25, .0625] },
  own: [], bodies: [], gateways: [], layers: [], costs: {
    drive: 5, sensor: 10, capture: 10, shield: 10, laser: 10, deceiver: 5, warhead: 5,
  },
  arrival: { layer: 2, speed: 240 }, objectives: { target: 2, total: 3 },
  plan: { ships: [] }, contacts: [] });
const deadlines = () => ({ playDeadline: new Date(Date.now() + 120000).toISOString(),
  debriefDeadline: new Date(Date.now() + 240000).toISOString() });
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const close = server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
function inertFixture({ onDeploy = () => {}, onForbidden = () => {} } = {}) {
  return http.createServer(async (req, res) => {
    if (req.url === "/system.html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(`<!doctype html><title>INERT browser fixture — NOT a game</title>
<button aria-label="Menu" onclick="document.querySelector('#start').hidden=false">Menu</button>
<button id="start" hidden onclick="document.querySelector('dialog').showModal()">New expedition</button>
<dialog aria-label="Expedition setup"><button onclick="document.querySelector('input[type=file]').click()">Load player credential</button>
<input type="file" hidden></dialog><h1>INERT fixture — no simulation</h1>
<section id="deployment"><label>Own note <input aria-label="Own note" id="note"></label>
<button id="deploy" onclick="fetch('/api/system/matches/${id}/deploy',{method:'POST',headers:{Authorization:'Bearer '+own.token}})">Seal fleet deployment</button>
</section><p id="identity"></p><div hidden>HIDDEN-FIXTURE-TRUTH-MUST-NOT-BE-READ</div><script>
let own;const note=document.querySelector('#note');note.value=localStorage.getItem('note')||'';
note.oninput=()=>localStorage.setItem('note',note.value);
document.querySelector('input[type=file]').onchange=async e=>{own=JSON.parse(await e.target.files[0].text());
await fetch('/api/system/matches/'+own.matchId,{headers:{Authorization:'Bearer '+own.token}});
document.querySelector('#identity').textContent='Own side '+own.side;document.querySelector('dialog').close();};
</script>`);
    }
    if (req.url === `/api/system/matches/${id}` || req.url === `/api/system/matches/${id}/deploy`) {
      const side = req.headers.authorization === `Bearer ${players.a.token}` ? "a" :
        req.headers.authorization === `Bearer ${players.b.token}` ? "b" : null;
      if (!side) { res.writeHead(403); return res.end("{}"); }
      if (req.method === "POST") onDeploy();
      res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(observation(side)));
    }
    if (req.url.startsWith("/api/")) onForbidden();
    res.writeHead(404); res.end();
  });
}
test("native interaction guard does not stall a sealed commander waiting for the opponent", () => {
  const guard = createPlayerInteractionGuard({ side: "b", startedAt: 0 });
  guard.observeOwn({ boundaryId: "turn-18", turn: 18, time: 10800, phase: "planning",
    submitted: true, ownPending: { duration: 600, groups: [], continueWindows: 6 },
    readiness: { a: false, b: true }, resolving: false }, 1000);
  assert.equal(guard.status(900000), null);
  assert.equal(guard.snapshot().waiting, true);
});
test("new actionable boundary re-arms idle time without counting passive reads or screenshots", () => {
  const guard = createPlayerInteractionGuard({ side: "b", startedAt: 0 });
  guard.observeOwn({ boundaryId: "turn-18", turn: 18, time: 10800, phase: "planning",
    submitted: true, readiness: { a: false, b: true }, resolving: false }, 1000);
  assert.equal(guard.status(900000), null);
  guard.observeOwn({ boundaryId: "turn-19", turn: 19, time: 11400, phase: "planning",
    submitted: false, readiness: { a: false, b: false }, resolving: false }, 800000);
  assert.equal(guard.snapshot().waiting, false);
  assert.equal(guard.snapshot().lastInteractionAt, 800000);
  assert.equal(guard.recordAction("read", 900000), false);
  assert.equal(guard.recordAction("screenshot", 1000000), false);
  assert.equal(guard.snapshot().lastInteractionAt, 800000);
  assert.equal(guard.status(1100000), null);
  assert.equal(guard.status(1100001), "PLAYER_INTERACTION_STALL");
});
test("unsealed inactivity still stalls after its allowance; actual UI inputs reset it", () => {
  const guard = createPlayerInteractionGuard({ side: "a", startedAt: 0 });
  guard.observeOwn({ boundaryId: "turn-18", turn: 18, time: 10800, phase: "planning",
    submitted: false, ownPending: null, readiness: { a: false, b: true }, resolving: false }, 1000);
  assert.equal(guard.status(301000), null);
  assert.equal(guard.status(301001), "PLAYER_INTERACTION_STALL");
  assert.equal(guard.recordAction("click", 400000), true);
  assert.equal(guard.status(700000), null);
});
test("resolving waits are exempt but an absolute gameplay deadline still stops them", () => {
  const guard = createPlayerInteractionGuard({ side: "a", startedAt: 0 });
  guard.observeOwn({ boundaryId: "turn-18", turn: 18, time: 10800, phase: "planning",
    submitted: false, resolving: true, readiness: { a: false, b: false } }, 1000);
  assert.equal(guard.status(900000), null);
  assert.equal(guard.status(900001, 900000), "time_limit");
  const completed = createPlayerInteractionGuard({ side: "a", startedAt: 0 });
  completed.observeOwn({ boundaryId: "terminal", turn: 18, time: 10800, phase: "complete",
    submitted: false, resolving: false, readiness: { a: false } }, 1000);
  assert.equal(completed.status(900000), null);
});
test("native browser admits explicit finite180+30 budgets, retains60+10 defaults and coalesces warning-only artifact targets", () => {
  const now = 0, config = { gameplayMinutes: 180, debriefMinutes: 30,
    playDeadline: new Date(180 * 60000).toISOString(), debriefDeadline: new Date(210 * 60000).toISOString() };
  const contract = browserContract(config, now);
  assert.equal(contract.gameplayMinutes, 180); assert.equal(contract.debriefMinutes, 30);
  assert.equal(contract.resourcePolicy.action, "warn"); assert.equal(contract.resourcePolicy.volumeFreeFloorBytes, 2 * 1024 ** 3);
  assert.throws(() => browserContract({ ...config, gameplayMinutes: undefined, debriefMinutes: undefined }, now));
  assert.equal(browserContract({ playDeadline: new Date(60000).toISOString(), debriefDeadline: new Date(120000).toISOString() }, now).gameplayMinutes, 60);
  for (const change of [{ gameplayMinutes: Infinity }, { debriefMinutes: 31 }, { gameplayMinutes: 181 },
    { gameplayMinutes: "180" }, { debriefMinutes: 0 }, { debriefMinutes: null }]) assert.throws(() => browserContract({ ...config, ...change }, now));
  const monitor = artifactMonitor(), bytes = 100 * 1024 ** 2;
  assert.equal(monitor.sample({ bytes: 0, now: 0 }), null);
  assert.equal(monitor.sample({ bytes, screenshots: 160, now: 1 }).level, "warn");
  assert.equal(monitor.sample({ bytes, screenshots: 161, now: 2 }), null);
  assert.equal(monitor.sample({ bytes, screenshots: 161, now: 60001 }).level, "warn");
  assert.equal(monitor.sample({ bytes: 0, screenshots: 0, now: 60002 }).level, "recovered");
  assert.equal(monitor.sample({ bytes, now: 60003 }).level, "warn");
});
test("resource inventory tolerates a disappearing runtime file but preserves real access failures", async () => {
  const dir = path.join(root, "inventory-race");
  await fs.mkdir(dir, { recursive: true });
  const gone = path.join(dir, "transient"), retained = path.join(dir, "retained"), stat = fs.stat;
  await fs.writeFile(gone, "temporary"); await fs.writeFile(retained, "kept");
  try {
    fs.stat = async file => {
      if (file === gone) await fs.rm(gone, { force: true });
      return stat(file);
    };
    assert.equal(await treeBytes(dir), 4);
    fs.stat = async file => {
      if (file === retained) throw Object.assign(new Error("Injected access failure"), { code: "EACCES" });
      return stat(file);
    };
    await assert.rejects(treeBytes(dir), { code: "EACCES" });
  } finally { fs.stat = stat; }
});
test("network guard permits only own browser-driven traffic and gates deployment", () => {
  const origin = "http://127.0.0.1:1234";
  const req = (url, method = "GET", resource = "fetch", token = players.a.token) => ({
    url: () => origin + url, method: () => method, resourceType: () => resource,
    headers: () => ({ authorization: `Bearer ${token}` }),
  });
  assert.equal(allowedRequest(req(`/api/system/matches/${id}`), origin, players.a, false, false), true);
  assert.equal(allowedRequest(req(`/api/system/matches/${id}`, "GET", "fetch", players.b.token), origin, players.a, false, false), false);
  for (const url of ["/api/system/matches", "/api/replays", "/game.html", "/spec.html",
    "/api/system/matches/22222222-2222-4222-8222-222222222222"])
    assert.equal(allowedRequest(req(url), origin, players.a, false, true), false);
  assert.equal(allowedRequest(req(`/api/system/matches/${id}/deploy`, "POST"), origin, players.a, false, false), false);
  assert.equal(allowedRequest(req(`/api/system/matches/${id}/deploy`, "POST"), origin, players.a, false, true), true);
  assert.equal(allowedRequest(req("/system.html"), origin, players.a, true, true), false);
  assert.equal(allowedRequest(req("/build/" + "f".repeat(64) + "/system.js", "GET", "document"), origin, players.a, false, true), false);
});

test("two persistent 1920x1080 own-only browser sessions, strategy gates and offline pending closeout",
  { skip: !playwright, timeout: 60000 }, async t => {
    const flags = require(path.join(process.env.TERRA_UX_SOURCE_ROOT || path.resolve("."), "dev-flags.cjs"));
    const previousExperiment = flags.devFlags.experiment;
    flags.setDevFlags({ experiment: true });
    t.after(() => flags.setDevFlags({ experiment: previousExperiment }));
    let deploys = 0, forbidden = 0;
    const fixture = inertFixture({ onDeploy: () => deploys++, onForbidden: () => forbidden++ });
    await listen(fixture); t.after(() => close(fixture));
    const origin = `http://127.0.0.1:${fixture.address().port}`, browsers = {};
    for (const side of ["a", "b"]) {
      const dir = path.join(root, side);
      await fs.rm(dir, { recursive: true, force: true });
      await fs.mkdir(dir, { recursive: true });
      const playerFile = path.join(dir, "own.json");
      await fs.writeFile(playerFile, JSON.stringify({ ...players[side], url: origin }), { mode: 0o600 });
      const budgetStart = Date.now(), finiteBudget = side === "a" ? { gameplayMinutes: 180, debriefMinutes: 30,
        playDeadline: new Date(budgetStart + 180 * 60000).toISOString(),
        debriefDeadline: new Date(budgetStart + 210 * 60000).toISOString() } : deadlines();
      browsers[side] = await startBrowser({ dir, playerFile, entryUrl: origin + "/system.html", playwright,
        sourceRoot: process.env.TERRA_UX_SOURCE_ROOT,
        requireCurrentDeploymentContract: !!process.env.TERRA_UX_SOURCE_ROOT, ...finiteBudget });
      t.after(() => browsers[side].close());
      const ready = await browsers[side].action({ action: "ready" });
      assert.equal(ready.side, side);
      assert.deepEqual(browsers[side].page.viewportSize(), { width: 1920, height: 1080 });
      assert.match((await browsers[side].action({ action: "read" })).visibleAccessibility, new RegExp("Own side " + side));
      assert.doesNotMatch((await browsers[side].action({ action: "read" })).visibleAccessibility, /HIDDEN-FIXTURE-TRUTH/);
      await assert.rejects(browsers[side].action({ action: "click", x: 10, y: 10 }),
        { code: "WRITE_OWN_STRATEGY_BEFORE_ASSEMBLY" });
      const briefing = JSON.parse(await fs.readFile(ready.briefingFile, "utf8"));
      assert.equal(briefing.playerBrief, require(path.join(process.env.TERRA_UX_SOURCE_ROOT ||
        path.resolve("."), "system-player-run.cjs")).playerBrief);
      if (process.env.TERRA_UX_SOURCE_ROOT) assert.deepEqual(briefing.deploymentStrategyContract,
        require(path.join(process.env.TERRA_UX_SOURCE_ROOT, "system-acp-player.cjs")).deploymentStrategyContract);
      await browsers[side].action({ action: "record", kind: "strategy", author: "same-player-context",
        contextId: "inert-test-" + side, briefingHash: hash(briefing),
        text: "SYNTHETIC TEST ONLY: no player strategy or model was produced." }, true);
      await assert.rejects(browsers[side].action({ action: "key", key: "Control+Shift+I" }),
        { code: "BROWSER_CHROME_SHORTCUT_DENIED" });
      await assert.rejects(browsers[side].action({ action: "evaluate", expression: "window" }),
        { code: "UNKNOWN_SAFE_BROWSER_ACTION" });
      const noteBox = await browsers[side].page.getByLabel("Own note").boundingBox();
      await browsers[side].action({ action: "click", x: noteBox.x + 5, y: noteBox.y + 5 });
      await browsers[side].action({ action: "type", text: "PRIVATE-NOTE-" + side });
      const screenshot = await call(path.join(dir, "player-session.json"), { action: "screenshot" });
      assert.equal(screenshot.width, 1920);
      assert.ok((await fs.stat(screenshot.file)).size > 0);
    }
    assert.doesNotMatch((await browsers.a.action({ action: "read" })).visibleAccessibility, /PRIVATE-NOTE-b/);
    assert.doesNotMatch((await browsers.b.action({ action: "read" })).visibleAccessibility, /PRIVATE-NOTE-a/);
    const button = await browsers.a.page.getByRole("button", { name: "Seal fleet deployment" }).boundingBox();
    await browsers.a.action({ action: "click", x: button.x + 5, y: button.y + 5 });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(deploys, 0);
    const ready = await browsers.a.action({ action: "ready" });
    await browsers.a.action({ action: "record", kind: "fleetFit", author: "same-player-context",
      contextId: "inert-test-a", briefingHash: ready.briefingHash,
      text: "SYNTHETIC TEST ONLY: fleet-fit gate exercise, not a game or authentic reflection." }, true);
    await browsers.a.page.getByLabel("Own note").fill("PRIVATE-NOTE-a revised");
    await browsers.a.action({ action: "click", x: button.x + 5, y: button.y + 5 });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(deploys, 0);
    await browsers.a.action({ action: "record", kind: "fleetFit", author: "same-player-context",
      contextId: "inert-test-a", briefingHash: ready.briefingHash,
      text: "SYNTHETIC TEST ONLY: revised fit for the current visible fixture assembly." }, true);
    await browsers.a.action({ action: "click", x: button.x + 5, y: button.y + 5 });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(deploys, 1); assert.equal(forbidden, 0);
    await browsers.a.page.reload();
    assert.match((await browsers.a.action({ action: "read" })).visibleAccessibility, /PRIVATE-NOTE-a/);
    const effective = JSON.parse(await fs.readFile(path.join(root, "a", "ready.json")));
    assert.equal(effective.browserContract.gameplayMinutes, 180); assert.equal(effective.browserContract.debriefMinutes, 30);
    const ownSession = JSON.parse(await fs.readFile(path.join(root, "a/player-session.json"), "utf8"));
    const held = http.request(ownSession.endpoint, { method: "POST",
      headers: { Authorization: `Bearer ${ownSession.key}`, "Content-Type": "application/json" } });
    held.on("error", () => {}); held.write('{"action":');
    t.after(() => held.destroy());
    await new Promise(resolve => setTimeout(resolve, 50));
    await assert.rejects(call(path.join(root, "a/player-session.json"), { action: "ready" }),
      { code: "ACTION_IN_FLIGHT_DO_NOT_RETRY_MUTATIONS" });
    const context = browsers.a.page.context(), closeContext = context.close.bind(context);
    let releaseBrowser;
    const browserBarrier = new Promise(resolve => { releaseBrowser = resolve; });
    context.close = async () => { await browserBarrier; await closeContext(); };
    let stopped;
    try {
      const stopping = call(path.join(root, "operator/a-session.json"),
        { action: "stop", reason: "opponent_stopped" });
      stopping.catch(() => {});
      const stopUntil = Date.now() + 5000;
      let stopGate;
      while (Date.now() < stopUntil) {
        try { stopGate = JSON.parse(await fs.readFile(path.join(root, "a/stop.json"))); break; } catch {}
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(stopGate?.ioStopped, true, "Operator stop fences I/O before the incomplete player body is released.");
      assert.equal(stopGate.reason, "opponent_stopped");
      held.destroy();
      stopped = await stopping;
    } finally { releaseBrowser(); context.close = closeContext; }
    assert.equal(stopped.stopped, true);
    await assert.rejects(browsers.a.action({ action: "key", key: "Enter" }), { code: "GAMEPLAY_STOPPED" });
    const pending = await browsers.a.action({ action: "prepare", terminalReason: "opponent_stopped" }, true);
    assert.equal(pending.debriefStatus, "pending");
    assert.equal(pending.closeout.lastKnown.side, "a");
    assert.equal(pending.request.schema.author, "same-player-context");
    assert.equal((await browsers.a.action({ action: "status" }, true)).debriefStatus, "pending");
    assert.equal(await fs.stat(path.join(root, "a/own.json.debrief.json")).then(s => s.mode & 0o777), 0o600);
    await browsers.a.close();
    await assert.rejects(startBrowser({ dir: path.join(root, "a"), playerFile: path.join(root, "a/own.json"),
      entryUrl: origin + "/system.html", playwright, ...deadlines() }),
    { code: "EXISTING_SESSION_REQUIRES_ORIGINAL_CONTEXT_RECOVERY_NOT_REPLACEMENT" });
  });

test("real persistent browser retains every screenshot and oversized evidence after warning-only targets",
  { skip: !playwright, timeout: 60000 }, async t => {
    const fixture = inertFixture();
    await listen(fixture); t.after(() => close(fixture));
    const origin = `http://127.0.0.1:${fixture.address().port}`, dir = path.join(root, "resource-targets");
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    const playerFile = path.join(dir, "own.json");
    await fs.writeFile(playerFile, JSON.stringify({ ...players.a, url: origin }), { mode: 0o600 });
    const browser = await startBrowser({ dir, playerFile, entryUrl: origin + "/system.html", playwright,
      sourceRoot: process.env.TERRA_UX_SOURCE_ROOT,
      requireCurrentDeploymentContract: !!process.env.TERRA_UX_SOURCE_ROOT, ...deadlines() });
    t.after(() => browser.close());
    const first = await call(path.join(dir, "player-session.json"), { action: "screenshot" });
    let last = first;
    for (let n = 0; n < 160; n++) last = await browser.action({ action: "screenshot" });
    assert.equal(first.width, 1920); assert.equal(first.height, 1080);
    assert.equal(last.screenshotId, 161, "The screenshot target is not a match-killing count limit.");
    assert.ok((await fs.stat(first.file)).size > 0);
    assert.ok((await fs.stat(last.file)).size > 0, "Both earliest and newest screenshots remain retained.");
    assert.equal((await fs.readdir(dir)).filter(file => /^screen-\d{4}\.png$/.test(file)).length, 161);
    const retained = path.join(dir, "oversized-evidence.fixture"), handle = await fs.open(retained, "wx");
    try { await handle.write(Buffer.from([1]), 0, 1, 100 * 1024 ** 2); } finally { await handle.close(); }
    const warningPath = path.join(dir, "resource-status.json"), until = Date.now() + 8000;
    let warning;
    while (Date.now() < until) {
      try {
        warning = JSON.parse(await fs.readFile(warningPath));
        if (warning.codes.includes("ARTIFACT_BYTES_TARGET")) break;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(warning?.level, "warn"); assert.equal(warning.policy.action, "warn");
    assert.ok(warning.codes.includes("ARTIFACT_BYTES_TARGET"));
    assert.ok(warning.codes.includes("SCREENSHOT_COUNT_TARGET"));
    assert.equal((await browser.action({ action: "ready" })).stopped, false);
    assert.equal((await fs.stat(retained)).size, 100 * 1024 ** 2 + 1, "Resource warning preserves the complete evidence file.");
  });

test("real browser idle watchdog follows captured own waits and re-arms only on an actionable boundary",
    { skip: !playwright, timeout: 45000 }, async t => {
      const realDateNow = Date.now;
      let wallNow = realDateNow(), browser, fixture;
      Date.now = () => wallNow;
      const dir = path.join(root, process.env.TERRA_UX_BROWSER_MODULE ? "idle-guard-original" : "idle-guard-patched");
      const state = { boundaryId: "turn-18", turn: 18, time: 10800, phase: "planning", submitted: true,
        ownPending: { duration: 600, groups: [], continueWindows: 6 },
        readiness: { a: false, b: true }, resolving: false };
      const fixtureHtml = `<!doctype html><title>INERT own-observation fixture</title>
<button aria-label="Menu" onclick="document.querySelector('#start').hidden=false">Menu</button>
<button id="start" hidden onclick="document.querySelector('dialog').showModal()">New expedition</button>
<dialog aria-label="Expedition setup"><button onclick="document.querySelector('input[type=file]').click()">Load player credential</button>
<input type="file" hidden></dialog><h1>INERT fixture — no simulation</h1><script>
let own;document.querySelector('input[type=file]').onchange=async e=>{own=JSON.parse(await e.target.files[0].text());
window.refreshOwn=()=>fetch('/api/system/matches/'+own.matchId,{headers:{Authorization:'Bearer '+own.token}});
await window.refreshOwn();document.querySelector('dialog').close();};
</script>`;
      fixture = http.createServer(async (req, res) => {
        if (req.url === "/system.html") {
          res.writeHead(200, { "Content-Type": "text/html" }); return res.end(fixtureHtml);
        }
        if (req.url === `/api/system/matches/${id}` && req.method === "GET" &&
            req.headers.authorization === `Bearer ${players.b.token}`) {
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ ...observation("b"), ...state }));
        }
        res.writeHead(404); res.end();
      });
      try {
        await fs.rm(dir, { recursive: true, force: true });
        await fs.mkdir(dir, { recursive: true });
        await listen(fixture);
        const origin = `http://127.0.0.1:${fixture.address().port}`;
        const playerFile = path.join(dir, "own.json");
        await fs.writeFile(playerFile, JSON.stringify({ ...players.b, url: origin }), { mode: 0o600 });
        const playDeadline = new Date(wallNow + 180 * 60000).toISOString();
        const debriefDeadline = new Date(wallNow + 210 * 60000).toISOString();
        browser = await startBrowser({ dir, playerFile, entryUrl: origin + "/system.html", playwright,
          sourceRoot: process.env.TERRA_UX_SOURCE_ROOT,
          gameplayMinutes: 180, debriefMinutes: 30, playDeadline, debriefDeadline });
        const acceptedFile = path.join(dir, "accepted.json");
        const awaitObservation = async (boundaryId, submitted) => {
          for (let attempt = 0; attempt < 100; attempt++) {
            try {
              const current = JSON.parse(await fs.readFile(acceptedFile, "utf8"));
              if (current.boundaryId === boundaryId && current.submitted === submitted) return current;
            } catch {}
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          throw new Error(`own fixture observation was not captured: ${boundaryId}`);
        };
        assert.equal((await awaitObservation("turn-18", true)).phase, "planning");
        wallNow += 300001;
        await new Promise(resolve => setTimeout(resolve, 5400));
        assert.equal((await browser.action({ action: "ready" })).stopped, false,
          "the real resource timer must not stall the submitted commander waiting for its opponent");

        state.boundaryId = "turn-19"; state.turn = 19; state.time = 11400; state.submitted = false;
        state.ownPending = null; state.readiness = { a: false, b: false };
        await browser.page.evaluate(() => window.refreshOwn());
        await awaitObservation("turn-19", false);
        wallNow += 199999;
        await browser.page.evaluate(() => window.refreshOwn());
        await awaitObservation("turn-19", false);
        assert.equal((await browser.action({ action: "ready" })).stopped, false);
        wallNow += 100002;
        await new Promise(resolve => setTimeout(resolve, 5400));
        const final = await browser.action({ action: "ready" });
        assert.equal(final.stopped, true);
        assert.equal(final.stopReason, "PLAYER_INTERACTION_STALL",
          "unchanged accepted-boundary polling must not keep an unsealed commander alive");
      } finally {
        Date.now = realDateNow;
        await browser?.close().catch(() => {});
        if (fixture?.listening) await close(fixture);
        t.diagnostic("Provider-free local observation fixture; no game server, player, or provider.");
      }
    });

test("real nonlive landing UI screenshot, no game server, archive or game creation",
    { skip: !playwright, timeout: 30000 }, async t => {
    let apiRequests = 0, unexpectedAPIRequests = 0;
    const sourceRoot = path.resolve(".");
    const fixture = http.createServer(async (req, res) => {
      try {
        if (req.url.startsWith("/api/")) {
          apiRequests++;
          if (req.method !== "GET" || req.url !== "/api/system") unexpectedAPIRequests++;
          res.writeHead(403); return res.end("{}");
        }
        const name = req.url.slice(1);
        if (!/^[a-z0-9-]+\.(?:js|css)$/.test(name) && name !== "system.html") {
          res.writeHead(404); return res.end();
        }
        let body = await fs.readFile(path.join(sourceRoot, name), "utf8");
        if (name === "system.html") body = body.replace("<head>",
          '<head><script>window.CBEAMS_BUILD={id:"inert-landing",shortId:"INERT",token:"fixture-only"};</script>');
        res.writeHead(200, { "Content-Type": name.endsWith(".js") ? "application/javascript" :
          name.endsWith(".css") ? "text/css" : "text/html" }); res.end(body);
      } catch { res.writeHead(404); res.end(); }
    });
    await listen(fixture); t.after(() => close(fixture));
    const origin = `http://127.0.0.1:${fixture.address().port}`, dir = path.join(root, "landing");
    await fs.rm(dir, { recursive: true, force: true }); await fs.mkdir(dir, { recursive: true });
    const playerFile = path.join(dir, "own.json");
    await fs.writeFile(playerFile, JSON.stringify({ ...players.a, url: origin }), { mode: 0o600 });
    const browser = await startBrowser({ dir, playerFile, entryUrl: origin + "/system.html",
      attach: false, playwright, ...deadlines() });
    t.after(() => browser.close());
    const visible = await browser.action({ action: "read" });
    assert.match(visible.visibleAccessibility, /dialog "New game"/);
    const screenshot = await browser.action({ action: "screenshot" });
    assert.equal(screenshot.height, 1080); assert.ok(apiRequests <= 1, "No mutations; at most one unavailable read-only capability request.");
    await browser.page.keyboard.press("Escape");
    await browser.page.getByLabel("Menu", { exact: true }).click();
    await browser.page.getByRole("button", { name: "New game…", exact: true }).first().click();
    await browser.page.locator("#setupAdvanced > summary").click();
    assert.equal(await browser.page.getByRole("button", { name: "Load player credential…" }).isVisible(), true);
    const setupScreenshot = await browser.action({ action: "screenshot" });
    assert.ok(apiRequests <= 1, "Inert landing permits at most one unavailable capability read.");
    assert.equal(unexpectedAPIRequests, 0, "Inert landing cannot observe a player or issue a mutation.");
    await fs.writeFile(path.join(root, "landing-result.json"), JSON.stringify({ screenshot, setupScreenshot, visible }, null, 2));
  });
