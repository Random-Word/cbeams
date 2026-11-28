"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { playerBrief } = require("./system-player-run.cjs");
const Play = require("./play-state.js");
const { launchPersistentContext } = require("./tests/helpers/browser.cjs");

const fail = code => Object.assign(new Error(code), { code });
const hash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const read = async file => JSON.parse(await fs.readFile(file, "utf8"));
const RESOURCE_POLICY = Object.freeze({ artifactBytes: 96 * 1024 ** 2, screenshotCount: 160,
  action: "warn", warningIntervalMs: 60000, volumeFreeFloorBytes: 2 * 1024 ** 3 });
const PLAYER_INTERACTION_IDLE_MS = 300000;
const PLAYER_INPUT_ACTIONS = new Set(["click", "move", "drag", "scroll", "key", "type", "record"]);
function browserContract(config = {}, now = Date.now(), allowExpiredGameplay = false) {
  const { gameplayMinutes = 60, debriefMinutes = 10 } = config;
  if (!Number.isFinite(gameplayMinutes) || gameplayMinutes <= 0 || gameplayMinutes > 180 ||
      !Number.isSafeInteger(gameplayMinutes * 60000) || !Number.isFinite(debriefMinutes) ||
      debriefMinutes <= 0 || debriefMinutes > 30 || !Number.isSafeInteger(debriefMinutes * 60000))
    throw fail("FINITE_EXPERIMENT_BUDGET_REQUIRED");
  const playEnd = Date.parse(config.playDeadline), debriefEnd = Date.parse(config.debriefDeadline);
  if (!Number.isFinite(now) || !Number.isFinite(playEnd) || !Number.isFinite(debriefEnd) ||
      debriefEnd <= playEnd || !allowExpiredGameplay && playEnd <= now ||
      playEnd - now > gameplayMinutes * 60000 || debriefEnd - playEnd > debriefMinutes * 60000)
    throw fail("FINITE_EXPERIMENT_BUDGET_REQUIRED");
  return { version: 1, gameplayMinutes, debriefMinutes,
    playDeadline: config.playDeadline, debriefDeadline: config.debriefDeadline,
    resourcePolicy: { ...RESOURCE_POLICY } };
}
function waitingOnOwnSubmission(observation, side) {
  return !!observation && (observation.phase === "complete" || observation.phase === "resolving" ||
    observation.resolving === true || observation.submitted === true ||
    observation.readiness?.[side] === true);
}
function observationBoundary(observation) {
  if (!observation) return null;
  return JSON.stringify([observation.boundaryId ?? null, observation.turn ?? null,
    observation.time ?? null, observation.phase ?? null]);
}
function createPlayerInteractionGuard({ side, startedAt = Date.now(), idleMs = PLAYER_INTERACTION_IDLE_MS } = {}) {
  if (!["a", "b"].includes(side) || !Number.isFinite(startedAt) ||
      !Number.isFinite(idleMs) || idleMs <= 0) throw fail("INTERACTION_GUARD_CONFIGURATION");
  let lastInteractionAt = startedAt, boundary = null, waiting = false;
  return {
    observeOwn(observation, receivedAt = Date.now()) {
      if (!Number.isFinite(receivedAt)) throw fail("INTERACTION_GUARD_TIMESTAMP");
      const nextBoundary = observationBoundary(observation), nextWaiting = waitingOnOwnSubmission(observation, side);
      const changedBoundary = nextBoundary !== boundary, becameActionable = waiting && !nextWaiting;
      if (!nextWaiting && (changedBoundary || becameActionable)) lastInteractionAt = receivedAt;
      boundary = nextBoundary;
      waiting = nextWaiting;
      return { changedBoundary, waiting, rearmed: !waiting && (changedBoundary || becameActionable) };
    },
    recordAction(action, at = Date.now()) {
      if (!PLAYER_INPUT_ACTIONS.has(action)) return false;
      if (!Number.isFinite(at)) throw fail("INTERACTION_GUARD_TIMESTAMP");
      lastInteractionAt = at;
      return true;
    },
    status(now = Date.now(), playDeadline = Infinity) {
      if (!Number.isFinite(now) || Number.isNaN(playDeadline)) throw fail("INTERACTION_GUARD_TIMESTAMP");
      if (now >= playDeadline) return "time_limit";
      if (waiting) return null;
      return now - lastInteractionAt > idleMs ? "PLAYER_INTERACTION_STALL" : null;
    },
    snapshot() { return { waiting, boundary, lastInteractionAt }; },
  };
}
function artifactMonitor() {
  let prior = "", lastWarning = -Infinity;
  return {
    sample({ bytes, screenshots = 0, now = Date.now() }) {
      const codes = [bytes > RESOURCE_POLICY.artifactBytes ? "ARTIFACT_BYTES_TARGET" : "",
        screenshots >= RESOURCE_POLICY.screenshotCount ? "SCREENSHOT_COUNT_TARGET" : ""].filter(Boolean);
      const key = codes.join(",");
      if (key === prior && (!key || now - lastWarning < RESOURCE_POLICY.warningIntervalMs)) return null;
      const wasActive = !!prior; prior = key;
      if (!key && !wasActive) return null;
      lastWarning = now;
      return { level: key ? "warn" : "recovered", codes, retainedBytes: bytes, screenshotCount: screenshots,
        at: now, policy: { ...RESOURCE_POLICY }, evidencePreserved: true };
    },
  };
}
async function write(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const stage = file + "." + crypto.randomUUID() + ".writing";
  await fs.writeFile(stage, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  await fs.rename(stage, file);
}
function localPath(file) {
  const resolved = path.resolve(file);
  if (!resolved.startsWith(process.cwd() + path.sep)) throw fail("PATH_OUTSIDE_HARNESS");
  return resolved;
}
function originOf(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) ||
      parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/system.html")
    throw fail("OWN_LOCAL_SYSTEM_URL_REQUIRED");
  return parsed.origin;
}
function allowedRequest(request, origin, player, stopped, fleetFit) {
  const url = new URL(request.url()), method = request.method();
  if (url.origin !== origin || stopped) return false;
  if (method === "GET" && ["/system.html", "/favicon.ico"].includes(url.pathname)) return true;
  if (method === "GET" && request.resourceType() !== "document" &&
      (/^\/build\/[a-f0-9]{64}\/[^/]+\.(js|css)$/.test(url.pathname) ||
       /^\/[^/]+\.(js|css)$/.test(url.pathname))) return true;
  const match = url.pathname.match(/^\/api\/system\/matches\/([^/]+)(?:\/([a-z]+))?$/);
  if (!match || match[1] !== player.matchId) return false;
  if (request.headers().authorization !== `Bearer ${player.token}`) return false;
  const action = match[2] || "";
  if (method === "GET") return action === "" || action === "history";
  if (method !== "POST" || !["deploy", "orders", "preview", "validate", "concede", "receipt"].includes(action)) return false;
  return action !== "deploy" || !!fleetFit;
}
function makeBriefing(observation, { publicPlay = Play, sharedBrief = playerBrief, strategyContract = null,
  experimentBudget = null } = {}) {
  const view = publicPlay.commander(observation);
  return {
    protocol: "terra-human-ux-briefing/1", playerBrief: sharedBrief,
    ...(experimentBudget ? { experimentBudget } : {}),
    deploymentStrategyContract: strategyContract,
    rules: publicPlay.topics.map(topic => publicPlay.rules(view, topic)),
    publicBriefing: publicPlay.briefing(view, { publicOnly: true }),
    publicRules: observation.rules, publicCosts: observation.costs,
    publicPhysics: observation.physics, commandLimits: observation.commandLimits,
    publicArrival: observation.arrival, publicDeploymentZones: observation.deploymentZones,
    publicGeometry: publicPlay.inspect(view, { kind: "map", facet: "full" }).data,
    workflow: "Before ANY assembly edit or catalogue selection, write your own match strategy and why it fits the public rules, objective, resources and geometry. No prescribed fleet or tactic. Then consciously choose hardware fitting that strategy. Before deployment explain fleet fit, costs totalling exactly 125, capabilities, limitations and any deliberate tradeoffs. These records are host-only, not a human UI form. Play only through the browser tools; procedural tool names in the shared rules are references, not permission to call game APIs.",
    concession: "Voluntary concession is an optional judgment when your delivered evidence supports no reasonable interdiction or winning plan. A failed guidance forecast is not proof every trajectory is impossible.",
  };
}
async function treeBytes(dir) {
  let total = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    try {
      if (entry.isDirectory()) total += await treeBytes(file);
      else if (entry.isFile()) total += (await fs.stat(file)).size;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return total;
}
async function startBrowser(config) {
  const root = localPath(config.dir), origin = originOf(config.entryUrl);
  const releaseRoot = path.resolve(config.sourceRoot || __dirname);
  const bridge = require(path.join(releaseRoot, "system-player-run.cjs"));
  const publicPlay = require(path.join(releaseRoot, "play-state.js"));
  const strategyContract = require(path.join(releaseRoot, "system-acp-player.cjs")).deploymentStrategyContract;
  if (config.requireCurrentDeploymentContract && !strategyContract)
    throw fail("CURRENT_DEPLOYMENT_STRATEGY_CONTRACT_REQUIRED");
  const operatorSessionFile = localPath(config.operatorSessionFile ||
    path.join(path.dirname(root), "operator", path.basename(root) + "-session.json"));
  const playerFile = localPath(config.playerFile), player = await read(playerFile);
  if (!["a", "b"].includes(player.side) || !/^[a-f0-9-]{36}$/.test(player.matchId) ||
      !/^[a-f0-9]{64}$/.test(player.token) || player.url && player.url !== origin)
    throw fail("INVALID_OWN_CREDENTIAL");
  const contract = browserContract(config), end = Date.parse(contract.playDeadline), debriefEnd = Date.parse(contract.debriefDeadline);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  try {
    await fs.access(path.join(root, "ready.json"));
    throw fail("EXISTING_SESSION_REQUIRES_ORIGINAL_CONTEXT_RECOVERY_NOT_REPLACEMENT");
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const lock = await fs.open(path.join(root, "browser.lock"), "wx", 0o600);
  await lock.writeFile(String(process.pid)); await lock.close();
  let context, server, deadlineTimer, debriefTimer, resourceTimer, stopped = false, stopReason = null;
  let strategy = null, fleetFit = null, briefing = null, sequence = 0, busy = false, closed = false;
  let lastObservation = null, pendingCapture = Promise.resolve(), stopPromise = null, closingBrowser = Promise.resolve();
  const interactionGuard = createPlayerInteractionGuard({ side: player.side });
  const events = [], playerKey = crypto.randomBytes(24).toString("hex"), operatorKey = crypto.randomBytes(24).toString("hex");
  const resources = artifactMonitor();
  let resourceChecking = false;
  async function event(type, detail = {}) {
    events.push({ at: new Date().toISOString(), type, ...detail });
    if (events.length > 128) events.shift();
    await write(path.join(root, "events.json"), events);
  }
  function freeze(reason) {
    if (stopPromise) return stopPromise;
    stopped = true; stopReason = reason; clearTimeout(deadlineTimer); clearInterval(resourceTimer);
    stopPromise = finishStop(reason);
    return stopPromise;
  }
  async function finishStop(reason) {
    await write(path.join(root, "stop.json"), { at: new Date().toISOString(), reason, ioStopped: true });
    closingBrowser = context?.close().catch(() => {}) || Promise.resolve();
    await pendingCapture.catch(() => {});
    if (config.attach !== false) {
      try {
        await bridge.prepare({ playerFile, lastObservation,
          terminalReason: reason === "complete" ? "complete" : reason === "time_limit" ? "time_limit" :
            ["opponent_stopped", "operator-shutdown"].includes(reason) ? "opponent_stopped" : "error",
          errorCode: /^[A-Z_]{1,64}$/.test(reason) ? reason : null });
      } catch {
        await write(path.join(root, "closeout-recovery-needed.json"), {
          code: "OFFLINE_PREPARE_REQUIRED", useOnlyLastCapturedOwnObservation: true,
        });
      }
    }
    await event("io-stopped", { reason });
  }
  async function cleanup() {
    if (closed) return;
    closed = true; clearTimeout(debriefTimer);
    await freeze("operator-shutdown");
    await closingBrowser;
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await fs.rm(path.join(root, "browser.lock"), { force: true });
  }
  try {
    const runtimeDir = path.join(root, "browser-runtime"), previousTmp = process.env.TMPDIR;
    await fs.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
    process.env.TMPDIR = runtimeDir;
    try {
      const { chromium } = require(config.playwright || process.env.PLAYWRIGHT || "playwright");
      context = await launchPersistentContext({ chromium }, path.join(root, "profile"), {
        headless: true, viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1,
        acceptDownloads: false, serviceWorkers: "block", downloadsPath: path.join(root, "downloads"),
        env: { ...process.env, TMPDIR: runtimeDir },
      });
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp;
    }
    context.setDefaultTimeout(3000);
    const page = context.pages()[0] || await context.newPage();
    const visibleFleetHash = async () => hash((await page.locator("#deployment").ariaSnapshot())
      .replace(/ \[(?:disabled|focused)\]/g, ""));
    await context.route("**/*", async route => {
      if (!allowedRequest(route.request(), origin, player, stopped || Date.now() >= end, fleetFit))
        return route.abort("blockedbyclient");
      if (route.request().method() === "POST" && new URL(route.request().url()).pathname.endsWith("/deploy")) {
        try {
          if (fleetFit.visibleFleetHash !== await visibleFleetHash()) {
            await event("fleet-fit-stale"); return route.abort("blockedbyclient");
          }
        } catch { return route.abort("blockedbyclient"); }
      }
      return route.continue();
    });
    context.on("page", other => { if (other !== page) other.close().catch(() => {}); });
    page.on("dialog", dialog => dialog.dismiss().catch(() => {}));
    page.on("response", response => {
      const request = response.request(), url = new URL(response.url());
      if (!response.ok() || url.origin !== origin ||
          !new RegExp(`^/api/system/matches/${player.matchId}(?:/(?:deploy|orders|concede))?$`).test(url.pathname) ||
          request.headers().authorization !== `Bearer ${player.token}`) return;
      pendingCapture = pendingCapture.then(async () => {
        const value = await response.json();
        if (value.matchId !== player.matchId || value.side !== player.side || !Array.isArray(value.own))
          throw fail("DELIVERED_OWN_OBSERVATION_REQUIRED");
        lastObservation = value;
        interactionGuard.observeOwn(value);
        await write(path.join(root, "last-own-observation.json"), value);
        if (!briefing) {
          if (config.requireCurrentDeploymentContract && (value.rules?.deploymentBudgetPolicy !== "exact-v1" ||
              value.rules?.budget !== 125)) throw fail("EXACT_125_PUBLIC_POLICY_REQUIRED");
          briefing = makeBriefing(value, { publicPlay, sharedBrief: bridge.playerBrief, strategyContract,
            experimentBudget: { playDeadline: config.playDeadline, debriefDeadline: config.debriefDeadline } });
          await write(path.join(root, "briefing.json"), briefing);
        }
        await write(path.join(root, "accepted.json"), {
          boundaryId: value.boundaryId ?? null, turn: value.turn, time: value.time,
          phase: value.phase, submitted: value.submitted, receivedAt: Date.now(),
        });
        if (value.phase === "complete") setImmediate(() => freeze("complete").catch(() => {}));
      }).catch(() => { setImmediate(() => freeze("OWN_CAPTURE_FAILED").catch(() => {})); });
    });
    await page.goto(config.entryUrl, { waitUntil: "load", timeout: 10000 });
    if (config.attach !== false) {
      await page.getByLabel("Menu", { exact: true }).click();
      await page.getByRole("button", { name: "New expedition", exact: true }).first().click();
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Load player credential", exact: true }).click();
      await (await chooser).setFiles(playerFile);
      await page.getByRole("dialog", { name: "Expedition setup" }).waitFor({ state: "hidden" });
      await pendingCapture;
      if (!lastObservation || !briefing || stopped) throw fail("OWN_ATTACH_NOT_CONFIRMED");
    }
    async function action(input, operator = false) {
      if (!input || typeof input !== "object" || typeof input.action !== "string") throw fail("ACTION_REQUIRED");
      const a = input.action;
      if (operator) {
        if (a === "stop") { await freeze(input.reason || "opponent_stopped"); return { stopped: true }; }
        if (a === "shutdown") { setTimeout(() => cleanup().catch(() => {}), 50); return { shuttingDown: true }; }
        if (a === "prepare") {
          if (!stopped) throw fail("STOP_IO_BEFORE_CLOSEOUT");
          return bridge.status({ playerFile });
        }
        if (a === "submit") {
          if (!stopped || Date.now() >= debriefEnd) throw fail("DEBRIEF_NOT_OPEN");
          return bridge.submit({ playerFile, reflection: input.reflection });
        }
        if (a === "status") return bridge.status({ playerFile });
        if (a !== "record") throw fail("UNKNOWN_OPERATOR_ACTION");
        if (stopped || Date.now() >= end) throw fail("GAMEPLAY_STOPPED");
        if (!briefing || input.briefingHash !== hash(briefing) ||
            input.author !== "same-player-context" || typeof input.contextId !== "string" ||
            !input.contextId.trim() || typeof input.text !== "string" || !input.text.trim() ||
            input.text.length > 16000) throw fail("AUTHENTIC_OWN_STRATEGY_RECORD_REQUIRED");
        if (!["strategy", "fleetFit"].includes(input.kind) || input.kind === "fleetFit" && !strategy)
          throw fail("STRATEGY_BEFORE_FLEET_FIT");
        if (strategy && input.contextId !== strategy.contextId) throw fail("ORIGINAL_CONTEXT_REQUIRED");
        const record = { ...input, at: new Date().toISOString(), sequence,
          ...(input.kind === "fleetFit" ? { visibleFleetHash: await visibleFleetHash(), strategyHash: hash(strategy) } : {}) };
        await write(path.join(root, "records", input.kind + "-" + crypto.randomUUID() + ".json"), record);
        await write(path.join(root, input.kind + ".json"), record);
        interactionGuard.recordAction("record");
        if (input.kind === "strategy") { strategy = record; fleetFit = null; } else fleetFit = record;
        return { recorded: input.kind, hash: hash(record) };
      }
      if (a === "ready") return { ready: !stopped, side: player.side, viewport: { width: 1920, height: 1080 },
        strategyRecorded: !!strategy, fleetFitRecorded: !!fleetFit, stopped, stopReason,
        briefingHash: briefing ? hash(briefing) : null, briefingFile: briefing ? path.join(root, "briefing.json") : null };
      if (stopped || Date.now() >= end) { await freeze("time_limit"); throw fail("GAMEPLAY_STOPPED"); }
      if (a === "screenshot") {
        const file = path.join(root, `screen-${String(++sequence).padStart(4, "0")}.png`);
        await page.screenshot({ path: file, fullPage: false, timeout: 5000 });
        await event("screenshot", { id: sequence, file });
        return { screenshotId: sequence, file, width: 1920, height: 1080 };
      }
      if (a === "read") {
        const text = await page.locator("body").ariaSnapshot({ timeout: 3000 });
        return { visibleAccessibility: text.slice(0, 24000), omittedCharacters: Math.max(0, text.length - 24000) };
      }
      if (a === "pain") {
        if (!["assembly", "mission", "flight", "intel", "commit", "other"].includes(input.phase) ||
            !["task", "step", "expected", "actual"].every(key => typeof input[key] === "string" &&
              input[key].length > 0 && input[key].length <= 2000) ||
            !Number.isSafeInteger(input.screenshotId) || input.screenshotId < 1 || input.screenshotId > sequence)
          throw fail("PAIN_REQUIRES_VISIBLE_STEP_AND_SCREENSHOT");
        const detail = Object.fromEntries(["phase", "task", "step", "expected", "actual", "screenshotId"]
          .map(key => [key, input[key]]));
        await write(path.join(root, `pain-${crypto.randomUUID()}.json`), { at: new Date().toISOString(), ...detail });
        await event("ux-pain", detail);
        return { recorded: true };
      }
      if (!strategy) throw fail("WRITE_OWN_STRATEGY_BEFORE_ASSEMBLY");
      const point = (x, y) => {
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= 1920 || y >= 1080)
          throw fail("VIEWPORT_COORDINATE_REQUIRED");
      };
      const modifiers = input.modifiers || [];
      if (!Array.isArray(modifiers) || modifiers.length > 3 || new Set(modifiers).size !== modifiers.length ||
          modifiers.some(key => !["Shift", "Control", "Meta", "Alt"].includes(key)) ||
          modifiers.length && !["click", "move", "drag", "scroll"].includes(a)) throw fail("INVALID_INPUT_MODIFIERS");
      try {
        for (const modifier of modifiers) await page.keyboard.down(modifier);
        if (a === "click" || a === "move") {
          point(input.x, input.y);
          if (a === "click") await page.mouse.click(input.x, input.y,
            { button: input.button === "right" ? "right" : "left", clickCount: input.double ? 2 : 1 });
          else await page.mouse.move(input.x, input.y);
        } else if (a === "drag") {
          point(input.x, input.y); point(input.toX, input.toY);
          await page.mouse.move(input.x, input.y); await page.mouse.down();
          try { await page.mouse.move(input.toX, input.toY, { steps: 12 }); }
          finally { await page.mouse.up(); }
        } else if (a === "key") {
          if (typeof input.key !== "string" ||
              !/^(?:Shift\+)?(?:[a-zA-Z0-9]|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Tab|Enter|Escape|Space|Backspace|Delete|Home|End|PageUp|PageDown|Minus|Equal)$/.test(input.key) &&
              !/^(?:Control|Meta)\+[aA]$/.test(input.key))
            throw fail("BROWSER_CHROME_SHORTCUT_DENIED");
          await page.keyboard.press(input.key);
        } else if (a === "type") {
          if (typeof input.text !== "string" || input.text.length > 4000) throw fail("BOUNDED_TEXT_REQUIRED");
          await page.keyboard.insertText(input.text);
        } else if (a === "scroll") {
          point(input.x, input.y);
          if (!Number.isFinite(input.dy) || Math.abs(input.dy) > 1600 ||
              !Number.isFinite(input.dx || 0) || Math.abs(input.dx || 0) > 1600) throw fail("BOUNDED_SCROLL_REQUIRED");
          await page.mouse.move(input.x, input.y); await page.mouse.wheel(input.dx || 0, input.dy);
        } else throw fail("UNKNOWN_SAFE_BROWSER_ACTION");
      } finally {
        for (const modifier of [...modifiers].reverse()) await page.keyboard.up(modifier).catch(() => {});
      }
      interactionGuard.recordAction(a);
      await event("input", { action: a, sequence });
      return { applied: a };
    }
    server = http.createServer(async (req, res) => {
      const finish = (code, value) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
      if (req.method !== "POST" || req.url !== "/action") return finish(404, { code: "NOT_FOUND" });
      const key = req.headers.authorization, operator = key === `Bearer ${operatorKey}`;
      if (!operator && key !== `Bearer ${playerKey}`) return finish(403, { code: "OWN_CAPABILITY_REQUIRED" });
      if (busy && !operator) return finish(409, { code: "ACTION_IN_FLIGHT_DO_NOT_RETRY_MUTATIONS" });
      const preempting = busy;
      busy = true;
      let timeout;
      try {
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body) > 65536) throw fail("ACTION_TOO_LARGE");
        }
        const input = JSON.parse(body);
        if (preempting && !["stop", "shutdown"].includes(input.action))
          throw fail("ACTION_IN_FLIGHT_DO_NOT_RETRY_MUTATIONS");
        const result = await Promise.race([action(input, operator), new Promise((_, reject) => {
          timeout = setTimeout(() => { freeze("UX_ACTION_TIMEOUT").catch(() => {}); reject(fail("UX_ACTION_TIMEOUT")); }, 10000);
        })]);
        finish(200, result);
      } catch (error) { finish(400, { code: error.code || "BROWSER_ACTION_FAILED" }); }
      finally { clearTimeout(timeout); if (!preempting) busy = false; }
    });
    server.requestTimeout = 10000; server.headersTimeout = 10000;
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${server.address().port}/action`;
    await write(path.join(root, "player-session.json"), { endpoint, key: playerKey });
    await write(operatorSessionFile, { endpoint, key: operatorKey });
    await write(path.join(root, "ready.json"), { pid: process.pid, side: player.side, entryUrl: config.entryUrl,
      viewport: { width: 1920, height: 1080 }, playDeadline: config.playDeadline, debriefDeadline: config.debriefDeadline,
      briefingHash: briefing ? hash(briefing) : null, persistentProfile: true, browserContract: contract });
    deadlineTimer = setTimeout(() => freeze("time_limit").catch(() => {}), Math.max(1, end - Date.now()));
    debriefTimer = setTimeout(() => cleanup().catch(() => {}), Math.max(1, debriefEnd - Date.now()));
    resourceTimer = setInterval(async () => {
      if (resourceChecking || stopped) return;
      resourceChecking = true;
      try {
        const stat = await fs.statfs(root);
        const idleStop = interactionGuard.status(Date.now(), end);
        if (idleStop) await freeze(idleStop);
        else if (stat.bavail * stat.bsize < 2 * 1024 ** 3) await freeze("VOLUME_FREE_FLOOR");
        else {
          const warning = resources.sample({ bytes: await treeBytes(root), screenshots: sequence });
          if (warning) {
            await write(path.join(root, "resource-status.json"), warning);
            await event("resource-" + warning.level, warning);
          }
        }
      } catch (error) {
        await event("resource-check-failed", { code:
          ["EACCES", "EPERM", "ENOENT", "EIO", "ENOSPC", "ENOTDIR", "EMFILE", "ENFILE"].includes(error.code) ?
            error.code : "UNKNOWN" }).catch(() => {});
        await freeze("RESOURCE_CHECK_FAILED");
      } finally { resourceChecking = false; }
    }, 5000);
    return { root, action, freeze, close: cleanup, context, page };
  } catch (error) { await cleanup(); throw error; }
}
async function call(sessionFile, input) {
  const session = await read(localPath(sessionFile));
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(session.endpoint, { method: "POST", headers: {
      Authorization: `Bearer ${session.key}`, "Content-Type": "application/json",
    }, body: JSON.stringify(input), signal: controller.signal });
    const value = await response.json();
    if (!response.ok) throw fail(value.code || "ACTION_FAILED");
    return value;
  } finally { clearTimeout(timer); }
}
if (require.main === module) (async () => {
  const [command, file, json] = process.argv.slice(2);
  if (command === "start") {
    const browser = await startBrowser(await read(localPath(file)));
    const stop = () => browser.close().catch(() => { process.exitCode = 1; });
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
    console.log(JSON.stringify({ ready: true, root: browser.root }));
  } else if (command === "action") console.log(JSON.stringify(await call(file, JSON.parse(json || "{}"))));
  else throw fail("USE_START_CONFIG_OR_ACTION_OWN_SESSION_JSON");
})().catch(error => { console.error(JSON.stringify({ code: error.code || "HARNESS_FAILED" })); process.exitCode = 1; });
module.exports = { startBrowser, allowedRequest, makeBriefing, hash, call, treeBytes, browserContract, artifactMonitor,
  createPlayerInteractionGuard };
