"use strict";
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { atomicJSON } = require("./durable-store.cjs");
const { fontFile } = require("./font-assets.cjs");
const { devFlags, setDevFlags } = require("./dev-flags.cjs");
const AdjutantHTTP = require("./adjutant-http.cjs");
const AdjutantLive = require("./adjutant-live.cjs");
const adjutantFiles = new Map(Object.values(require("./audio/adjutant/manifest.json").clips)
  .map(({ file, sha256 }) => [file, sha256]));

const { digest: digestFiles } = require("./build-digest.cjs");
const ASSETS = ["game.html", "game.css", "game.js", "game-recording.js", "game-model.js",
  "adjutant-voice.js", "adjutant-live.js", "adjutant-ui.js", "tutorial-scenario.js", "tutorial-ui.js", "captain-comms.js",
  "orbital-kinematics.js", "combat-passive.js", "combat-fire-control.js", "combat-validation.js", "combat-helpers.js", "combat-model.js", "contact-targeting.js", "fleet-contact-bubbles.js", "fair-combat.js", "fair-plans.js", "fire-control-feedback.js",
  "module-physics.js", "ordinary-parameters.js", "spectral-law.js", "ordinary-rules.js", "surface-avoidance.js", "module-topology.js", "local-fleet.js", "fleet-catalogue.js", "receiver-diagnostics.js", "play-state-combat.js", "play-state-situation.js", "play-state-inspect.js", "play-state-routes.js", "play-state-core.js", "play-state.js", "captain-schema.js", "wake-rules.js", "play-commands-core.js", "play-commands.js", "json-snapshot.js", "spec.html", "strategy-guide.html",
  "signal-history.js", "ordinary-history.js", "signal-strategy.js", "relic-casualties.js", "public-relic-rules.js", "end-conditions.js", "capture-geometry.js", "skirmish-scenario.js", "celestial-ephemeris.js",
  "system-site-courses.js", "encounter-planner.js", "system-encounter.js",
  "system.html", "system.css", "system.js", "system-captain-draft.js", "system-preview-client.js", "system-preview-worker.js", "system-preview-shims.js", "system-primitives.js", "system-catalog.js", "system-sensing.js", "system-navigation.js", "system-validation.js", "system-forecast.js", "system-core.js", "system-model.js", "system-intercept.js", "system-formation.js", "system-battle.js", "system-policy.js", "captain-model.js", "captain-orders.js", "captain-reactions.js", "captain-safety.js", "captain-reflexes.js", "fleet-intelligence.js", "combat-checkpoint.js",
  "replays.html", "replays.css", "replays.js",
  "pattern-workshop.html", "pattern-workshop.css", "pattern-workshop.js", "pattern-schema.js", "pattern-bind.js", "pattern-instance.js", "squadron-schema.js", "squadron-engine.js",
  "pattern-flight.js", "pattern-links.js", "pattern-strike.js",
  "tactical-ui.js", "tactical-ui.css", "dev-flags.cjs", "captain-validation.js", "captain-observation.js", "captain-doctrine.cjs", "captain-mutual-aid-core.cjs", "captain-mutual-aid.cjs", "captain-transport.cjs", "mission-ledger.cjs", "officer-context.cjs", "officer-providers.cjs", "officer-watch-policy.cjs", "officer-watch-budget.cjs", "tool-recovery.cjs"];
const digest = (files, names = ASSETS) => digestFiles(files, names);
const validId = value => /^[a-f0-9]{64}$/.test(value);
const validMatch = value => /^[a-f0-9-]{36}$/.test(value);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const staleBrowserSession = () => Object.assign(
  fail("Your page session expired after a server update or restart. Reload the page and try again.", 403),
  { code: "STALE_SESSION_TOKEN" });

function hostingOptions(publicOrigin, basePath) {
  let publicHost;
  if (publicOrigin !== "") {
    let url;
    if (typeof publicOrigin === "string" && /^https?:\/\/[^/?#\\@\s]+\/?$/i.test(publicOrigin)) {
      try { url = new URL(publicOrigin); } catch { /* Report a configuration error without echoing the input. */ }
    }
    if (!url) throw new TypeError("publicOrigin must be an HTTP(S) origin without a path.");
    publicOrigin = url.origin;
    publicHost = url.host;
  }
  if (typeof basePath !== "string" || basePath !== "" && !/^[A-Za-z0-9/_-]+$/.test(basePath))
    throw new TypeError("basePath must use only letters, digits, slashes, underscores and hyphens.");
  const slug = basePath.replace(/^\/+|\/+$/g, "");
  return { publicOrigin, publicHost, basePath: slug ? `/${slug}` : "" };
}

async function readJSON(req) {
  const chunks = []; let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 32 * 1024 * 1024) throw fail("Match log exceeds the 32 MiB limit.", 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw fail("Expected a JSON request."); }
}
function createGameServer({ root = __dirname, logDir = path.join(root, "match-logs"), systemModel, captainStrategy, captainTimeoutMs, staffOfficer,
  ownsCaptainStrategy = true,
  publicOrigin: origin = "", basePath: mount = "", host = "127.0.0.1",
  resourceRecorder, resourceOutputDir, resourceProfile, devFlags: flags = {}, saveFault,
  runtimeCache, onRuntimeCache, planningCheckpoints, onPlanningCheckpoint, matchStorageVersion, officerWorkBudget, onOfficerWorkBudget, recoverOfficerWorkBudget,
  aiOpponent, replayOptions, liveReplay, onLiveReplay,
  backgroundResolution = false, onOperatorAlarm, truthLedger, onTruthLedgerError, planningClockSource, patterns, adjutant, captainAck } = {}) {
  const { publicOrigin, publicHost, basePath } = hostingOptions(origin, mount), publicHosted = !!publicOrigin;
  if (typeof host !== "string" || !host.trim()) throw new TypeError("host must be a non-empty hostname or IP address.");
  setDevFlags({ checks: false, proof: false, replay: false, metrics: false, experiment: false, ...flags });
  const resources = devFlags.metrics ? require("./resource-monitor.cjs") : null;
  if (resources) resourceRecorder ||= resources.createRecorder();
  else resourceRecorder = undefined;
  const operatorToken = crypto.randomBytes(32).toString("hex");
  const browserToken = publicHosted ? crypto.randomBytes(32).toString("hex") : operatorToken;
  let staffService = ["chat", "reset", "capability", "synthesizeSpeech"].every(key => typeof adjutant?.[key] === "function") ? adjutant : null;
  const adjutantService = () => staffService ||= {
    ...require("./adjutant-service.cjs").createAdjutantService({ ...adjutant, logDir }), ...adjutant,
  };
  let adjutantClosing, shuttingDownAdjutant = false;
  const closeAdjutant = () => {
    shuttingDownAdjutant = true;
    return adjutantClosing ||= Promise.resolve().then(() => (staffService || adjutant)?.close?.());
  };
  let captainAcks, closingCaptainAcks = false;
  const captainAckConfigured = saved => !closingCaptainAcks && !(process.env.NODE_TEST_CONTEXT && process.env.CBEAMS_CAPTAINS === "0") &&
    (!!captainAck?.sessionFactory || (captainStrategy?.capabilities?.conversation === true &&
      saved.captainStrategy?.builtin !== true &&
      (!saved.preset || saved.preset === require("./tutorial-scenario.js").AI_CAPTAINS_ID)));
  const closeCaptainAcks = () => {
    closingCaptainAcks = true;
    return captainAcks?.close();
  };
  const builds = new Map(), writes = new Map();
  const recordingToken = id => crypto.createHmac("sha256", operatorToken).update(`tactical-recording:${id}`).digest("hex");
  const recordingResult = result => publicHosted ? { id: result.id, phase: result.phase } : result;
  async function captureBuild() {
    const entries = await Promise.all(ASSETS.map(async name => {
      try { return [name, await fs.readFile(path.join(root, name), "utf8")]; }
      catch (error) {
        if (path.resolve(root) !== path.resolve(__dirname) && error.code === "ENOENT") return null;
        throw error;
      }
    }));
    const files = Object.fromEntries(entries.filter(Boolean)), names = ASSETS.filter(name => Object.hasOwn(files, name));
    const id = digest(files, names);
    builds.set(id, files);
    while (builds.size > 2) builds.delete(builds.keys().next().value);
    return { id, files };
  }
  async function updateMatch(id, update) {
    const previous = writes.get(id) || Promise.resolve();
    const next = previous.then(async () => {
      const filename = path.join(logDir, "matches", id + ".json");
      const saved = JSON.parse(await fs.readFile(filename, "utf8"));
      if (update.buildId !== saved.buildId) throw fail("Build ID does not match this encounter.");
      if (saved.phase === update.phase &&
        (update.phase === "executing" && JSON.stringify(saved.orders) === JSON.stringify(update.orders) ||
          update.phase === "complete" && JSON.stringify(saved.result) === JSON.stringify(update.result)))
        return { id, path: filename, phase: saved.phase };
      if (saved.phase === "complete") throw fail("Completed match logs are immutable.", 409);
      if (update.phase === "executing") {
        if (saved.phase !== "recon") throw fail("This match already has locked orders.", 409);
        if (!update.orders || typeof update.orders !== "object" || Array.isArray(update.orders)) throw fail("Missing main orders.");
        saved.orders = update.orders;
      } else if (update.phase === "complete") {
        if (saved.phase !== "executing" || !update.result?.summary || !update.result?.diagnostics)
          throw fail("Completion requires saved orders and simulation diagnostics.");
        saved.result = update.result;
      } else throw fail("Unsupported match update.");
      saved.phase = update.phase; saved.updatedAt = new Date().toISOString();
      await atomicJSON(filename, saved);
      return { id, path: filename, phase: saved.phase };
    });
    writes.set(id, next);
    try { return await next; } finally { if (writes.get(id) === next) writes.delete(id); }
  }
  const ai = require("./game-ai.cjs").createAIService({ logDir: path.resolve(logDir), captureBuild, atomicJSON });
  const system = require("./system-service.cjs").createSystemService({
    logDir: path.resolve(logDir), model: systemModel, captureBuild, atomicJSON, captainStrategy, captainTimeoutMs, staffOfficer, resourceRecorder,
    captainAckConfigured,
    isManagedOpponent: async id => !!await opponents.publicStatus(id),
    devFlags, saveFault,
    runtimeCache, onRuntimeCache, planningCheckpoints, onPlanningCheckpoint, matchStorageVersion, officerWorkBudget, onOfficerWorkBudget, recoverOfficerWorkBudget,
    liveReplay, onLiveReplay, backgroundResolution, onOperatorAlarm,
    truthLedger, onTruthLedgerError, planningClockSource });
  const replays = require("./replay-service.cjs").createReplayService({ ...replayOptions, logDir: path.resolve(logDir), devFlags,
    isLive: id => system.liveReplayActive(id), liveStatus: id => system.liveReplayStatus(id) });
  const AI = require("./system-ai-opponent.cjs");
  const opponents = AI.createOpponents({ logDir, sourceRoot: root, ...aiOpponent });
  const workshop = patterns && require("./pattern-workshop.cjs").createWorkshop({ ...patterns, logDir });
  const server = http.createServer(async (req, res) => {
    if (resources) resources.instrumentHTTP(req, res, resourceRecorder);
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    const send = (status, value, type = "application/json", encoded, cache = "no-store") => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": cache, "X-Content-Type-Options": "nosniff" });
      res.end(encoded ?? (type === "application/json" ? require("./system-observation.cjs").serialize(value) : value));
    };
    try {
      const port = server.address().port;
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!hosts.includes(req.headers.host) && !(publicHosted && req.headers.host === publicHost))
        throw fail(publicHosted ? "Use the configured game URL." : "Use the localhost game URL.", 403);
      const url = new URL(req.url, `http://${req.headers.host}`);
      const rawPath = req.url.split("?", 1)[0];
      const rawLocalPath = basePath && rawPath.startsWith(`${basePath}/`) ? rawPath.slice(basePath.length) : rawPath;
      if (basePath && (url.pathname === basePath || url.pathname.startsWith(`${basePath}/`)))
        url.pathname = url.pathname.slice(basePath.length) || "/";
      const requestOrigin = req.headers.origin;
      const sameOrigin = requestOrigin === undefined || publicHosted && requestOrigin === publicOrigin ||
        hosts.some(h => requestOrigin === `http://${h}`);
      if (publicHosted && !sameOrigin) throw fail("Use the configured game origin.", 403);
      const token = req.headers["x-cbeams-token"];
      const operator = token === operatorToken, canCreate = operator || token === browserToken;
      if (rawLocalPath.startsWith("/audio/adjutant/") || url.pathname.startsWith("/audio/adjutant/")) {
        const name = url.pathname.slice("/audio/adjutant/".length);
        const audio = adjutantFiles.has(name);
        if (req.method !== "GET" || (!audio && name !== "manifest.json") || url.pathname !== rawLocalPath)
          throw fail("Audio clip not found.", 404);
        const bytes = await fs.readFile(path.join(root, "audio/adjutant", name));
        res.writeHead(200, { "Content-Type": audio ? "audio/mpeg" : "application/json",
          "Cache-Control": audio && [adjutantFiles.get(name), adjutantFiles.get(name).slice(0, 16)].includes(url.searchParams.get("v")) ?
            "public, max-age=31536000, immutable" : "no-cache",
          "X-Content-Type-Options": "nosniff" });
        return res.end(bytes);
      }
      const adjutantMatch = /^\/api\/system\/matches\/([a-f0-9-]+)\/adjutant\/(chat|reset|steer|interrupt|live\/session)$/.exec(url.pathname);
      if (url.pathname === "/api/adjutant/status" || url.pathname === "/api/adjutant/tts" || adjutantMatch) {
        const statusRoute = req.method === "GET" && url.pathname === "/api/adjutant/status";
        const disabled = process.env.CBEAMS_ADJUTANT === "0";
        const serviceHosted = !disabled && (process.env.CBEAMS_ADJUTANT === "1" || adjutant?.enabled === true);
        const liveOptions = { live: adjutant?.live, disabled: disabled || publicHosted && !serviceHosted };
        if (statusRoute && publicHosted && !serviceHosted) return send(200, { available: false, mode: "remote-bridge", ttsAvailable: false,
          reason: "Connect a local Adjutant bridge to use AI staff on a hosted server.", ...AdjutantLive.liveCapability(liveOptions) });
        if (!sameOrigin || (publicHosted ? !serviceHosted || requestOrigin !== undefined && requestOrigin !== publicOrigin :
            !(operator || AdjutantHTTP.loopback(req.socket.remoteAddress))))
          throw fail("Adjutant authorization required for this origin.", 403);
        if (!statusRoute && (req.method !== "POST" || url.pathname === "/api/adjutant/status"))
          throw fail("Unknown Adjutant endpoint.", 404);
        if (shuttingDownAdjutant) throw AdjutantHTTP.fail(503, "ADJUTANT_CLOSING", "Adjutant is shutting down.");
        if (statusRoute) return send(200, { mode: "local", ...(disabled ? { available: false,
          model: process.env.CBEAMS_ADJUTANT_MODEL || "gpt-6.2-sol", ttsAvailable: false, reason: "Adjutant is disabled on this server." } :
          await adjutantService().capability()), ...AdjutantLive.liveCapability(liveOptions) });
        if (url.pathname === "/api/adjutant/tts") {
          if (disabled) throw AdjutantHTTP.fail(501, "TTS_UNAVAILABLE", "Adjutant speech is disabled on this server.");
          const credential = AdjutantHTTP.bearer(req.headers.authorization);
          if (publicHosted && !credential) throw fail("A player Bearer token is required.", 403);
          const signal = AdjutantHTTP.disconnectSignal(res);
          try {
            const speech = await AdjutantHTTP.readBody(req);
            signal.throwIfAborted();
            if (publicHosted || speech.matchId !== undefined || credential || requestOrigin || req.headers["sec-fetch-site"]) {
              if (typeof speech.matchId !== "string" || !AdjutantHTTP.MATCH_ID.test(speech.matchId))
                throw AdjutantHTTP.fail(400, "ADJUTANT_SCOPE", "Provide the live player match ID to use Adjutant speech.");
              if (!credential) throw fail("A player Bearer token is required.", 403);
              const observation = await system.request(speech.matchId, credential, "", {}, { nonblockingLoad: true, signal });
              if (!observation.voiceAvailable || await require("./game-defect.cjs").stop(null, speech.matchId, logDir))
                throw AdjutantHTTP.fail(403, "TTS_NOT_PLAYER", "Adjutant speech requires live human-controlled play.");
            }
            signal.throwIfAborted();
            const bytes = await adjutantService().synthesizeSpeech(speech, { signal });
            if (!signal.aborted) return send(200, bytes, "audio/mpeg");
          } catch (error) { if (!signal.aborted) throw error; }
          return;
        }
        const [, matchId, action] = adjutantMatch;
        const credential = AdjutantHTTP.bearer(req.headers.authorization);
        if (!credential) throw fail("A player Bearer token is required.", 403);
        const disconnected = new AbortController();
        res.once("close", () => { if (!res.writableFinished) disconnected.abort(); });
        const request = (name = "", body = {}, signal = disconnected.signal) => system.request(matchId, credential, name, body,
          { nonblockingLoad: true, signal: signal === disconnected.signal ? signal : AbortSignal.any([signal, disconnected.signal]) });
        const getObservation = async signal => {
          const observation = await request("", {}, signal);
          if (await require("./game-defect.cjs").stop(null, matchId, logDir))
            throw AdjutantHTTP.fail(409, "MATCH_STOPPED", "Gameplay stopped; this match is unfinished.");
          return observation;
        };
        const { side, voiceAvailable } = await getObservation();
        if (disabled) throw AdjutantHTTP.fail(503, "ADJUTANT_DISABLED", "Adjutant is disabled on this server.");
        if (shuttingDownAdjutant) throw AdjutantHTTP.fail(503, "ADJUTANT_CLOSING", "Adjutant is shutting down.");
        if (action === "live/session") {
          if (!voiceAvailable)
            throw AdjutantHTTP.fail(403, "ADJUTANT_LIVE_NOT_PLAYER", "Adjutant Live voice requires live human-controlled play.");
          const { sdp, voice, contextSummary, history } = await AdjutantHTTP.readBody(req, 96 * 1024);
          if (shuttingDownAdjutant) throw AdjutantHTTP.fail(503, "ADJUTANT_CLOSING", "Adjutant is shutting down.");
          const signal = disconnected.signal;
          try {
            const result = await AdjutantLive.createLiveSession({ sdp, voice, contextSummary, history, signal, options: liveOptions });
            if (!signal.aborted) return send(201, result);
          } catch (error) { if (!signal.aborted) throw error; }
          return;
        }
        const staff = adjutantService();
        if (action === "reset") { await staff.reset(matchId, side); return send(200, { status: "ok" }); }
        if (action === "interrupt") return send(200, await staff.interrupt?.({ matchId, side }) ?? { status: "idle" });
        const { message, uiContext, screenshot } = await AdjutantHTTP.readBody(req, action === "chat" ? AdjutantHTTP.CHAT_BODY_LIMIT : undefined);
        if (action === "steer") {
          if (!staff.steer) throw AdjutantHTTP.fail(501, "ADJUTANT_STEER_UNSUPPORTED", "This Adjutant session does not support live steering.");
          return send(200, await staff.steer({ matchId, side, message }));
        }
        const input = { matchId, side, message, uiContext, screenshot, adapter: {
          getObservation, validate: (body, signal) => request("validate", body, signal),
          preview: (body, signal) => request("preview", body, signal),
          ballistic: (body, signal) => request("ballistic", body, signal),
          getOrderHistory: signal => system.orderHistory(matchId, credential, signal),
        } };
        if (!AdjutantHTTP.wantsEventStream(req)) return send(200, await staff.chat(input));
        AdjutantHTTP.messageText(message);
        return await AdjutantHTTP.streamChat(res, staff, input, disconnected.signal);
      }
      if (url.pathname === "/api/patterns" || url.pathname.startsWith("/api/patterns/")) {
        try {
          // A reverse proxy can make remote requests appear to originate on loopback.
          if (!workshop || publicHosted && url.pathname === "/api/patterns/local" && !operator)
            throw require("./pattern-workshop.cjs").deny();
          const [status, value, encoded] = await workshop.request(req, url, hosts);
          return send(status, value, "application/json", encoded);
        } catch (error) {
          if (res.destroyed || res.headersSent) return;
          if (req.method === "POST" && req.headers.prefer === "cbeams-outcome" &&
              (url.pathname === "/api/patterns/save" && error.code === "PATTERN_CONFLICT" && error.status === 409 ||
               url.pathname === "/api/patterns/compile" && error.status === 400 &&
                 ["PATTERN_UNSUPPORTED", "PATTERN_INVALID"].includes(error.code)))
            return send(200, { ok: false, code: error.code, error: error.message, issues: error.issues });
          if (error.code?.startsWith("PATTERN_"))
            return send(error.status, { code: error.code, error: error.message, issues: error.issues });
          return send(503, { code: "PATTERN_UNAVAILABLE", error: "Workshop unavailable; preserve the last accepted revision." });
        }
      }
      const font = fontFile(url.pathname, root);
      if (req.method === "GET" && font) {
        const bytes = await fs.readFile(font);
        res.writeHead(200, { "Content-Type": "font/woff2", "Content-Length": bytes.length,
          "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" });
        return res.end(bytes);
      }
      if (url.pathname.startsWith("/api/replays")) {
        if (requestOrigin && !sameOrigin)
          throw fail("Use the localhost replay URL.", 403);
        const replayAccess = { operator };
        if (req.method === "GET" && url.pathname === "/api/replays")
          return send(200, await replays.list(url.searchParams.get("unfinished") === "1", replayAccess));
        const route = url.pathname.match(/^\/api\/replays\/([a-f0-9-]{36})(?:\/(generate|cancel|chunks))?(?:\/(a|b|truth)\/(\d+))?$/);
        if (!route) throw fail("Unknown replay endpoint.", 404);
        if (publicHosted && !operator && req.method === "POST") throw fail("Operator authorization required.", 403);
        if (req.method === "POST" && route[2] === "generate") return send(202, await replays.generate(route[1], replayAccess));
        if (req.method === "POST" && route[2] === "cancel") return send(200, await replays.cancel(route[1]));
        if (req.method === "GET" && !route[2]) return send(200, await replays.status(route[1], replayAccess));
        if (req.method === "GET" && route[2] === "chunks" && route[3]) {
          const data = await replays.chunk(route[1], route[3], Number(route[4]), replayAccess);
          res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip",
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          return res.end(data);
        }
        throw fail("Unknown replay endpoint.", 404);
      }
      if (url.pathname.startsWith("/api/system")) {
        if (requestOrigin && !sameOrigin)
          throw fail("Local system authorization failed.", 403);
        const statusRoute = /^\/api\/system\/matches\/([^/]+)\/captains\/status$/.exec(url.pathname);
        if (req.method === "POST" && statusRoute && AdjutantHTTP.MATCH_ID.test(statusRoute[1])) {
          if (!sameOrigin) throw fail("Local system authorization failed.", 403);
          const matchId = statusRoute[1], credential = AdjutantHTTP.bearer(req.headers.authorization);
          if (!credential) throw fail("A player Bearer token is required.", 403);
          const body = await AdjutantHTTP.readBody(req, AdjutantHTTP.CHAT_BODY_LIMIT);
          const disconnected = new AbortController();
          res.once("close", () => { if (!res.writableFinished) disconnected.abort(); });
          const { observation, turn, ships } = await system.request(matchId, credential, "captain-status", body,
            { nonblockingLoad: true, signal: disconnected.signal });
          if (!ships.length || closingCaptainAcks || await require("./game-defect.cjs").stop(null, matchId, logDir))
            return send(200, { available: false, lines: [] });
          captainAcks ||= require("./captain-ack.cjs").createCaptainAckService({ ...captainAck, logDir });
          const result = await captainAcks.reportStatus({ matchId, side: observation.side, ships },
            { turn, signal: disconnected.signal });
          if (!disconnected.signal.aborted) return send(200, result);
          return;
        }
        const ackRoute = /^\/api\/system\/matches\/([^/]+)\/captains\/acknowledge$/.exec(url.pathname);
        if (req.method === "POST" && ackRoute && AdjutantHTTP.MATCH_ID.test(ackRoute[1])) {
          if (!sameOrigin) throw fail("Local system authorization failed.", 403);
          const matchId = ackRoute[1], credential = AdjutantHTTP.bearer(req.headers.authorization);
          if (!credential) throw fail("A player Bearer token is required.", 403);
          const body = await AdjutantHTTP.readBody(req, AdjutantHTTP.CHAT_BODY_LIMIT);
          if (Object.keys(body).some(key => !["shipIds", "orders", "turn"].includes(key)) ||
              body.turn !== undefined && (!Number.isSafeInteger(body.turn) || body.turn < 0))
            throw fail("Expected shipIds and optionally the original seal turn and orders.");
          const disconnected = new AbortController();
          res.once("close", () => { if (!res.writableFinished) disconnected.abort(); });
          const { observation, turn, orders } = await system.request(matchId, credential, "captain-ack-orders", body,
            { nonblockingLoad: true, signal: disconnected.signal });
          const { createCaptainAckService, describeShips, ownShips } = require("./captain-ack.cjs");
          ownShips(observation, body.shipIds);
          if (!observation.captainCapabilities.acknowledgements || !orders ||
              await require("./game-defect.cjs").stop(null, matchId, logDir) || closingCaptainAcks)
            return send(200, { available: false, lines: [] });
          if (body.orders !== undefined && !require("node:util").isDeepStrictEqual(orders, body.orders))
            throw fail("Orders must match this player's accepted seal.", 409);
          const ships = describeShips(observation, body.shipIds, orders);
          if (!ships.length) return send(200, { available: false, lines: [] });
          captainAcks ||= createCaptainAckService({ ...captainAck, logDir });
          const result = await captainAcks.acknowledge({ matchId, side: observation.side, ships },
            { turn, signal: disconnected.signal });
          if (!disconnected.signal.aborted) return send(200, result);
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/system") {
          const help = await system.help();
          return send(200, { ...help, commands: { ...help.commands,
            create: help.commands.create.replace("No model-opponent creation API. ", "") +
              ` AI commander: controllers:{a:'external',b:'ai'}, aiDifficulty?:${AI.difficulties.map(({ id }) => `'${id}'`).join("|")} (default '${AI.defaultDifficulty}' when no aiModel), ` +
              `aiModel?:${AI.models.map(({ id }) => `'${id}'`).join("|")} (must match aiDifficulty if both are supplied); returns only A's credential.`,
            opponent: "GET .../opponent with A's credential returns only difficulty/model/health and public sealed readiness. POST {action:'retry'} additionally requires the current local X-Cbeams-Token and only recovers a blocked/paused original controller." },
            aiOpponent: await opponents.capability() });
        }
        if (req.method === "POST" && url.pathname === "/api/system/matches") {
          if (!canCreate) throw publicHosted || token ? staleBrowserSession() : fail("Local operator authorization required.", 403);
          const input = await readJSON(req);
          if (input?.inviteMode === true && input.controllers?.b === "ai") throw fail("Invite mode requires a human Player B.");
          const createMatch = options => system.create(options,
            options.patternTest && workshop ? () => workshop.matchLibrary(req, hosts) : undefined);
          let made;
          if (input?.preset !== undefined) made = await createMatch(input);
          else {
            await server.aiOpponentsReady;
            made = await opponents.create(input, createMatch, `http://127.0.0.1:${port}`);
          }
          if (publicHosted) delete made.logPath;
          return send(201, made);
        }
        const playback = req.method === "GET" && url.pathname.match(/^\/api\/system\/matches\/([a-f0-9-]{36})\/playback(?:\/chunks\/(\d+))?$/);
        if (playback) {
          const [, id, number] = playback;
          const side = await system.playbackSide(id, req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1]);
          const access = { operator: true };
          if (number !== undefined) {
            const data = await replays.chunk(id, side, Number(number), access);
            res.setHeader("Content-Encoding", "gzip");
            return send(200, null, "application/json", data);
          }
          const { status, index } = await replays.status(id, access);
          return send(200, { status, side, index: {
            chunks: (index?.chunks || []).map(({ start, end, count }) => ({ start, end, count })),
            effectsVersion: index?.effectsVersion ?? null, effects: { [side]: index?.effects?.[side] || [] },
          } });
        }
        const match = url.pathname.match(/^\/api\/system\/matches\/([a-f0-9-]{36})(?:\/([a-z]+|claim-invite|planning-world|order-history|watch-review(?:-cancel)?))?$/);
        if (!match || !(req.method === "GET" && (!match[2] || ["opponent", "history", "invite", "planning-world", "order-history"].includes(match[2])) ||
          req.method === "POST" && match[2] && !["history", "planning-world", "order-history"].includes(match[2]))) throw fail("Unknown system endpoint.", 404);
        if (match[2] === "claim-invite") {
          const body = await readJSON(req);
          return send(200, await system.claimInvite(match[1], body?.inviteToken));
        }
        if (match[2] === "invite") {
          const credential = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
          return send(200, await (req.method === "GET" ? system.inviteStatus(match[1], credential) :
            system.regenerateInvite(match[1], credential)));
        }
        const credential = req.headers.authorization?.replace(/^Bearer /, "");
        if (match[2] === "order-history") {
          const disconnected = new AbortController();
          res.once("close", () => { if (!res.writableFinished) disconnected.abort(); });
          return send(200, await system.orderHistory(match[1], AdjutantHTTP.bearer(req.headers.authorization), disconnected.signal));
        }
        if (!["opponent", "history", "receipt"].includes(match[2]) &&
            await require("./game-defect.cjs").stop(null, match[1], logDir)) {
          // Authenticate without delivering another observation or applying an action.
          await system.stopWatchReviews(match[1], credential);
          throw Object.assign(fail("Gameplay stopped; this match is unfinished.", 409), {
            code: "MATCH_STOPPED", recovery: "Preserve the match archive. Open its unfinished replay or start a new game after repair.",
          });
        }
        if (match[2] === "opponent") {
          const observation = await system.request(match[1], credential, "", {}, { nonblockingLoad: true });
          if (observation.side !== "a") throw fail("Opponent health is available to the human side A only.", 403);
          if (req.method === "POST") {
            if (!operator) throw !publicHosted && token ? staleBrowserSession() : fail("Local operator authorization required.", 403);
            const body = await readJSON(req);
            if (body.action !== "retry" || Object.keys(body).length !== 1) throw fail("Use action retry for opponent recovery.");
            await opponents.retry(match[1]);
          }
          const opponent = await opponents.publicStatus(match[1]);
          return send(200, opponent ? { ...opponent, sealed: !!observation.readiness.b } : null);
        }
        const query = {};
        if (match[2] === "history") for (const [key, value] of url.searchParams) {
          if (Object.hasOwn(query, key) || !["from", "to", "asOf", "after", "limit", "sequence", "cursor"].includes(key) ||
              key !== "cursor" && !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value))
            throw Object.assign(fail("Malformed history query."), { code: "HISTORY_QUERY" });
          query[key] = key === "cursor" ? value : Number(value);
        }
        const disconnected = new AbortController();
        res.once("close", () => { if (!res.writableFinished) disconnected.abort(); });
        const input = req.method === "POST" ? await readJSON(req) : query;
        let observation;
        try {
          observation = await system.request(match[1], credential, match[2] || "",
            input, { nonblockingLoad: true, signal: disconnected.signal,
              ...(workshop && ["pattern", "deploy", "validate"].includes(match[2]) ?
                { patternLibrary: () => workshop.matchLibrary(req, hosts) } : {}) });
        } catch (error) {
          if (match[2] === "planning-world" &&
              ["TURN_RESOLVING", "PLANNING_BOUNDARY_UNAVAILABLE", "PLANNING_WORKER_UNSUPPORTED"].includes(error.code)) {
            const outcome = req.headers.prefer === "cbeams-outcome";
            return send(outcome ? 200 : 409, { ...(outcome ? { ok: false } : {}), code: error.code, error: error.message,
              ...(error.recovery ? { recovery: error.recovery } : {}) });
          }
          if (req.method === "POST" && match[2] === "validate" && input?.phase === "deployment" &&
              req.headers.prefer === "cbeams-outcome" && error.code === "INVALID_COMMAND" && error.issues?.length)
            return send(200, { ok: false, code: error.code, error: error.message, issues: error.issues });
          throw error;
        }
        if (observation.side === "a" && ["deployment", "planning", "complete"].includes(observation.phase)) {
          const opponent = await opponents.publicStatus(match[1]);
          if (opponent) return send(200, observation, "application/json",
            require("./system-observation.cjs").serialize(observation).slice(0, -1) +
            ',"aiOpponent":' + JSON.stringify(opponent) + "}");
        }
        return send(200, observation);
      }
      if (url.pathname.startsWith("/api/ai")) {
        if (requestOrigin && !sameOrigin)
          throw fail("Local AI authorization failed.", 403);
        if (publicHosted && !operator) throw fail("Operator authorization required.", 403);
        if (req.method === "GET" && url.pathname === "/api/ai") return send(200, await ai.help());
        if (req.method === "POST" && url.pathname === "/api/ai/matches") {
          if (!operator) throw fail("Local operator authorization required.", 403);
          return send(201, await ai.create(await readJSON(req)));
        }
        const match = url.pathname.match(/^\/api\/ai\/matches\/([a-f0-9-]{36})(?:\/([a-z]+))?$/);
        if (!match || !(req.method === "GET" && !match[2] || req.method === "POST" && match[2])) throw fail("Unknown AI endpoint.", 404);
        return send(200, await ai.request(match[1], req.headers.authorization?.replace(/^Bearer /, ""),
          match[2] || "observe", req.method === "POST" ? await readJSON(req) : {}));
      }
      if (req.method === "GET" && ["/", "/game.html", "/system.html", "/replays.html", "/spec.html", "/strategy-guide.html", "/pattern-workshop.html"].includes(url.pathname)) {
        const { id, files } = await captureBuild();
        const page = url.pathname === "/" ? (publicHosted ? "system.html" : "game.html") : url.pathname.slice(1);
        let html = files[page].replace(/(src|href)="([^"]+\.(?:js|css))"/g,
          (_, attr, name) => `${attr}="${basePath}/build/${id}/${name}"`);
        if (basePath) html = html.replace(/href="\/((?:system|game|replays|spec|strategy-guide|pattern-workshop)\.html[^"]*)"/g,
          (_, href) => `href="${basePath}/${href}"`);
        let build = { id, shortId: id.slice(0, 12), token: browserToken,
          ...(basePath || publicHosted ? { basePath } : {}),
          ...(publicHosted ? { publicHosted: true } : { logDir: path.resolve(logDir) }) };
        if (page === "pattern-workshop.html" && !publicHosted) {
          if (!basePath) return send(200, html, "text/html; charset=utf-8");
          build = { basePath };
        }
        return send(200, html.replace("<head>", `<head>\n<script>window.CBEAMS_BUILD=${JSON.stringify(build).replace(/</g, "\\u003c")};</script>`), "text/html; charset=utf-8");
      }
      const asset = url.pathname.match(/^\/build\/([a-f0-9]{64})\/([^/]+)$/);
      if (req.method === "GET" && asset && ASSETS.includes(asset[2]) && !asset[2].endsWith(".html")) {
        if (!builds.has(asset[1])) await captureBuild();
        const bytes = builds.get(asset[1])?.[asset[2]];
        if (bytes === undefined) throw fail("This build is no longer loaded; reload the page.", 409);
        const css = asset[2].endsWith(".css");
        return send(200, css && basePath ? bytes.replaceAll('url("/fonts/', `url("${basePath}/fonts/`) : bytes,
          css ? "text/css" : "text/javascript", undefined, "public, max-age=31536000, immutable");
      }
      if (req.method === "POST" && url.pathname.startsWith("/api/matches")) {
        const create = url.pathname === "/api/matches", id = url.pathname.slice("/api/matches/".length);
        if (requestOrigin && !sameOrigin ||
            !create && !(operator || publicHosted && validMatch(id) && token === recordingToken(id)))
          throw fail("Local game authorization failed; reload the game tab.", 403);
        if (create && !canCreate) throw publicHosted || token ? staleBrowserSession() : fail("Local operator authorization required.", 403);
        const body = await readJSON(req);
        if (create) {
          if (!validId(body.buildId)) throw fail("Invalid build ID.");
          if (!builds.has(body.buildId)) throw fail("Reload the current game build.", 409);
          const game = require("./game-model.js");
          const validation = game.validatePlan(body.plan);
          if (!validation.valid) throw fail(validation.errors.join("; "));
          const id = crypto.randomUUID(), filename = path.join(logDir, "matches", id + ".json");
          await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
          await atomicJSON(filename, { schemaVersion: 1, id, buildId: body.buildId, phase: "recon",
            createdAt: new Date().toISOString(), runtime: { client: req.headers["user-agent"], serverNode: process.version },
            plan: body.plan });
          return send(201, { ...recordingResult({ id, path: filename, phase: "recon" }),
            ...(publicHosted ? { token: recordingToken(id) } : {}) });
        }
        if (!validMatch(id)) throw fail("Invalid match ID.");
        return send(200, recordingResult(await updateMatch(id, body)));
      }
      throw fail("Not found.", 404);
    } catch (error) {
      const status = error.status || (error.code === "ENOENT" ? 404 : 500);
      if (error.code === "MATCH_LOADING") res.setHeader("Retry-After", String(error.retryAfter));
      if (status >= 500 && error.code !== "MATCH_LOADING" && error.code !== "TTS_UNAVAILABLE") console.error("Game server:", error);
      if (!res.headersSent && !res.destroyed) send(status, { error: publicHosted && error.path ? "Game storage operation failed." : error.message,
        ...(error.code === "INVALID_COMMAND" ? { code: error.code, issues: error.issues } : {}),
        ...(/^(ADJUTANT_|TTS_)/.test(error.code || "") ? { code: error.code } : {}),
        ...(/^PATTERN_/.test(error.code || "") ? { code: error.code, issues: error.issues } : {}),
        ...(error.code === "PREVIEW_UNAVAILABLE" ? { code: error.code, issues: error.issues,
          omittedSubjects: error.omittedSubjects, recovery: error.recovery } : {}),
        ...(error.code === "VALIDATION_INTERNAL_ERROR" ? { code: error.code, issues: error.issues,
          omittedSubjects: error.omittedSubjects, recovery: error.recovery } : {}),
        ...(error.code === "TRANSITION_FAILED" ? { code: error.code, turn: error.turn, recovery: error.recovery } : {}),
        ...(error.code === "CONTACT_CAPACITY" && error.operatorPaused ? { code: error.code, turn: error.turn, operatorPaused: true, recovery: error.recovery } : {}),
        ...(error.code === "OPERATOR_PAUSED" ? { code: error.code, cause: error.cause, turn: error.turn, recovery: error.recovery } : {}),
        ...(["INVALID_CONCESSION", "STALE_CONCESSION", "MATCH_COMPLETE", "MATCH_STOPPED", "CONCESSION_AUTHORITY", "CONCESSION_UNAVAILABLE"].includes(error.code) ?
          { code: error.code, recovery: error.recovery } : {}),
        ...(error.code === "TURN_RESOLVING" && error.recovery ? { recovery: error.recovery } : {}),
        ...(error.code === "PLANNING_CLOCK_EXPIRED" ? { code: error.code, turn: error.turn, recovery: error.recovery } : {}),
        ...(error.code === "MATCH_LOADING" ? { code: error.code, loading: true, recovery: error.recovery } : {}),
        ...(/^SAVE_/.test(String(error.code || "")) ? { code: error.code,
          ...(error.supportedVersion !== undefined ? { foundVersion: error.foundVersion, supportedVersion: error.supportedVersion,
            recovery: "Use a build that supports the saved version. Retained replay is separate from resume." } :
            { recovery: "Preserve the accepted save and previous revision. Repair or restore storage before retrying." }) } : {}),
        ...(["TURN_RESOLVING", "STALE_SESSION_TOKEN"].includes(error.code) ||
          /^(?:CAPTAIN_|HISTORY_)/.test(String(error.code || "")) ? { code: error.code } : {}) });
    }
  });
  const listen = server.listen;
  server.listen = function (target, ...args) {
    if (typeof target === "number" && typeof args[0] !== "string")
      return listen.call(this, target, host, ...args);
    if (target && typeof target === "object" && target.port !== undefined && target.host === undefined)
      return listen.call(this, { ...target, host }, ...args);
    return listen.call(this, target, ...args);
  };
  Object.defineProperty(server, "operatorToken", { value: operatorToken });
  server.resourceMetrics = resourceRecorder;
  server.resourceMonitor = resources && resourceOutputDir ? resources.createOperatorMonitor({ recorder: resourceRecorder,
    logDir, outputDir: resourceOutputDir, profile: resourceProfile }) : null;
  server.resourceMonitorClosed = Promise.resolve();
  server.systemClosed = Promise.resolve();
  server.aiOpponentsReady = Promise.resolve();
  server.aiOpponentsClosed = Promise.resolve();
  server.checkpointStatus = id => system.checkpointStatus(id);
  server.clearOperatorPause = (id, pause) => system.clearOperatorPause(id, pause);
  server.setOperatorPause = (id, pause) => system.setOperatorPause(id, pause);
  server.operatorFailureStatus = id => system.operatorFailureStatus(id);
  server.saveStatus = id => system.saveStatus(id);
  server.waitForSave = id => system.waitForSave(id);
  server.truthLedgerStatus = id => system.truthLedgerStatus(id);
  server.waitForTruthLedger = () => system.waitForTruthLedger();
  server.runtimeCacheStatus = id => system.runtimeCacheStatus(id);
  server.waitForRuntimeCache = id => system.waitForRuntimeCache(id);
  server.liveReplayStatus = id => system.liveReplayStatus(id);
  server.waitForLiveReplay = () => system.waitForLiveReplay();
  if (workshop) server.patternAuthorTools = options => workshop.authorTools(options);
  let systemClosing, workshopClosing, captainClosing;
  const closeWorkshop = () => workshopClosing ||= workshop?.close();
  function closeSystem(options) {
    if (!systemClosing) systemClosing = system.close(options);
    server.systemClosed = systemClosing;
    return systemClosing;
  }
  const closeCaptains = () => captainClosing ||= closeSystem().finally(() => {
    if (ownsCaptainStrategy) return captainStrategy?.close?.();
  });
  server.shutdown = async ({ timeoutMs = 10000 } = {}) => {
    await server.aiOpponentsReady;
    await closeOpponents();
    const closed = new Promise(resolve => server.close(resolve));
    const timer = setTimeout(() => server.closeAllConnections?.(), timeoutMs);
    timer.unref();
    try {
      const [, systems] = await Promise.all([closed, closeSystem({ timeoutMs }), closeAdjutant(), closeCaptains()]);
      return { systems };
    } finally { clearTimeout(timer); }
  };
  let opponentClosing;
  function closeOpponents() {
    if (!opponentClosing) opponentClosing = opponents.close();
    return server.aiOpponentsClosed = opponentClosing;
  }
  server.once("listening", () => {
    server.resourceMonitor?.start();
    server.aiOpponentsReady = opponents.restore(`http://127.0.0.1:${server.address().port}`)
      .catch(error => console.error("AI opponent recovery:", error.code || "AI_SUPERVISOR"));
  });
  server.on("close", () => {
    server.resourceMonitorClosed = (server.resourceMonitor?.close() || Promise.resolve())
      .finally(() => resources?.recordSafely(resourceRecorder, "close"));
    replays.close();
    closeWorkshop();
    closeOpponents();
    closeSystem();
  });
  const closeHTTP = server.close;
  server.close = function (callback) {
    const adjutantDone = closeAdjutant(), captainAcksDone = closeCaptainAcks();
    closeHTTP.call(this, error => {
      Promise.all([closeCaptains(), closeOpponents(), closeWorkshop(), server.resourceMonitorClosed, adjutantDone, captainAcksDone]).then(
        () => callback?.call(this, error),
        failure => callback ? callback.call(this, failure) : console.error("Server close failed:", failure.code || "CLOSE_FAILED"));
    });
    return this;
  };
  return server;
}
if (require.main === module) {
  (async () => {
    if (process.argv.includes("--help")) {
      console.log("AI commander opponents use the pinned SDK by default; CBEAMS_AI_PROVIDER=acp selects installed Copilot ACP. Configure COPILOT_GITHUB_TOKEN (or gh auth login), and set CBEAMS_LOG_DIR outside the source checkout. CBEAMS_AI_OPPONENT=0 disables launch. Capability checks do not start model sessions. Private B-only controllers live in <logDir>/ai-opponents/<matchId>/; ordinary play has no deadline and same-session debrief is completion-based. Restart at the same port to resume; activate blocked/paused opponent status to retry after operator repair.");
      console.log("node game-server.cjs [--port 8787] [--dev-checks] [--dev-proof] [--dev-replay] [--dev-metrics] [--dev-experiment]\n--port overrides PORT (default8787). CBEAMS_LOG_DIR selects local match logs. All five developer flags default off; library hosts pass devFlags:{checks,proof,replay,metrics,experiment}.");
      console.log("Reverse proxy: --public-origin (CBEAMS_PUBLIC_ORIGIN) selects public Relic Run mode, --base-path (CBEAMS_BASE_PATH) sets the URL mount, and --host (CBEAMS_HOST) sets the bind address (default 127.0.0.1). Flags override environment variables.");
      console.log("Adjutant uses Copilot with CBEAMS_ADJUTANT_MODEL (default gpt-6.2-sol). CBEAMS_ADJUTANT=0 disables it; public hosts require CBEAMS_ADJUTANT=1. Hosted TTS requires the player's Authorization Bearer token and matchId in the JSON body. Speech uses Edge TTS when its CLI is installed, then OPENAI_API_KEY when configured, then macOS say; all require ffmpeg. Only speech text goes to an enabled cloud speech provider. Set CBEAMS_ADJUTANT_EDGE_TTS=0 to skip Edge.");
      console.log("Captains use JS reflexes, Decision-1 and gpt-6-luna. Set CBEAMS_DECISION1_ENDPOINT or ~/.cbeams/decision1.json. CBEAMS_DECISION1_AUTH (or auth in that file) defaults to az; use managed-identity on an Azure VM. Optional tenant and authRoot apply to Azure CLI auth. Luna uses COPILOT_GITHUB_TOKEN or falls back to gh auth token. If the model providers are unavailable, JS remains active. CBEAMS_CAPTAIN_ACK_MODEL overrides the Luna model for order acknowledgements only.");
      console.log("Ordinary hosts save the complete accepted SYSTEM/native boundary in <logDir>/saves/<matchId>/, retaining latest and previous. Commands/receipts and provider results persist before execution/application. Restart using the same log directory; only an interrupted window is re-executed. Old archive formats are explicitly unsupported and remain unchanged. No source copying, delta journal, periodic checkpoint set or duplicate runtime cache.");
      console.log("Live render replay stays enabled by default (CBEAMS_LIVE_REPLAY=0 disables capture). Only accepted revisions publish; missing captures retain available prefixes and label gaps. Display never requires physics reconstruction or state proofs. --dev-replay enables legacy developer reconstruction only; boundary-save archives (schema 6+) have no reconstruction path.");
      console.log("--dev-proof adds boundary state hashes. --dev-metrics enables operator resources and truth logging; CBEAMS_RESOURCE_OUTPUT_DIR, CBEAMS_RESOURCE_PROFILE, CBEAMS_TRUTH_LEDGER and CBEAMS_TRUTH_SAMPLE_SECONDS configure those optional outputs. Metrics failures never stop games. --dev-experiment enables configured experimental officer budgets.");
      console.log("Transition failures retain bounded code/name, source stack locations and first cause in operator-only <logDir>/operator-failures/<matchId>.json and server.operatorFailureStatus(id), even with metrics off. Player observations never contain those diagnostics.");
      console.log("The loopback-only pattern workshop opens a private local profile by default. CBEAMS_PATTERN_PROFILE_DIR changes its location; CBEAMS_PATTERN_LOCAL=0 disables browser enrollment. An explicit profile can use CBEAMS_PATTERN_WORKSHOP_CAPABILITY and optional CBEAMS_PATTERN_READ_CAPABILITY. Standalone hosts support structured editing; an embedded host may configure a workshop-only provider.");
      return;
    }
    function option(flag, env, fallback) {
      const index = process.argv.indexOf(`--${flag}`);
      if (index < 0) return process.env[env] ?? fallback;
      const value = process.argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw fail(`--${flag} requires a value.`);
      return value;
    }
    const { publicOrigin, basePath } = hostingOptions(option("public-origin", "CBEAMS_PUBLIC_ORIGIN", ""),
      option("base-path", "CBEAMS_BASE_PATH", ""));
    const host = option("host", "CBEAMS_HOST", "127.0.0.1");
    const logDir = path.resolve(process.env.CBEAMS_LOG_DIR || path.join(__dirname, "match-logs"));
    setDevFlags(Object.fromEntries(Object.keys(devFlags).map(key => [key, process.argv.includes(`--dev-${key}`)])));
    const resourceEnabled = devFlags.metrics;
    const resourceProfile = resourceEnabled && process.env.CBEAMS_RESOURCE_PROFILE ?
      await require("./resource-monitor.cjs").readBoundedJSON(process.env.CBEAMS_RESOURCE_PROFILE) : undefined;
    const localWorkshop = !publicOrigin && process.env.CBEAMS_PATTERN_LOCAL !== "0";
    const patternDirectory = process.env.CBEAMS_PATTERN_PROFILE_DIR ||
      (localWorkshop ? path.join(require("node:os").homedir(), ".cbeams", "workshop") : undefined);
    const { configuration, reason, captainStrategy, captainTimeoutMs } =
      await require("./skirmish-officers.cjs").composeDefaultCaptains({ env: process.env, logDir });
    const server = createGameServer({ logDir, resourceProfile, devFlags, publicOrigin, basePath, host,
      captainStrategy, captainTimeoutMs,
      patterns: patternDirectory ? { localWorkshop, profiles: [{ directory: patternDirectory,
        readCapability: process.env.CBEAMS_PATTERN_READ_CAPABILITY, workshopCapability: process.env.CBEAMS_PATTERN_WORKSHOP_CAPABILITY ||
          (localWorkshop ? crypto.randomUUID() : undefined) }] } : undefined,
      truthLedger: devFlags.metrics && process.env.CBEAMS_TRUTH_LEDGER !== "0" && {
        sampleSeconds: Number(process.env.CBEAMS_TRUTH_SAMPLE_SECONDS || 10) },
      liveReplay: process.env.CBEAMS_LIVE_REPLAY !== "0",
      replayOptions: {
        ...(process.env.CBEAMS_REPLAY_WORKERS ? { replayConcurrency: Number(process.env.CBEAMS_REPLAY_WORKERS) } : {}),
        ...(process.env.CBEAMS_REPLAY_MEMORY_MB ? { replayMemoryMb: Number(process.env.CBEAMS_REPLAY_MEMORY_MB) } : {}),
      },
      resourceOutputDir: !resourceEnabled ? undefined :
        process.env.CBEAMS_RESOURCE_OUTPUT_DIR || path.join(logDir, "operator-resources", String(process.pid)) });
    server.on("error", error => { console.error(error.message); process.exitCode = 1; });
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      server.shutdown().then(result => {
        if (result.systems.some(item => !item.recording.flushed || item.providers && !item.providers.drained)) {
          console.error("cbeams stopped with unsaved recording or undrained officer ownership; inspect local artifacts.");
          process.exitCode = 1;
        }
      }).catch(() => { console.error("cbeams shutdown failed; preserve local recording artifacts."); process.exitCode = 1; });
    };
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
    const portIndex = process.argv.indexOf("--port"), port = Number(portIndex < 0 ? process.env.PORT || 8787 : process.argv[portIndex + 1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw fail("--port requires a TCP port from 1 to 65535.");
    server.listen(port, () => {
      console.log(`cbeams: ${publicOrigin ? `${publicOrigin}${basePath}/` : `http://127.0.0.1:${server.address().port}${basePath}/game.html`}`);
      console.log(`Automatic logs: ${path.join(logDir, "matches")}`);
      console.log(`AI captains: ${configuration?.mode === "decision1+luna" ? configuration.mode :
        configuration?.mode || "builtin-fallback"}${reason ? ` (${reason})` : ""}`);
    });
  })().catch(error => {
    console.error(JSON.stringify({ type: "game-server-configuration", code: error.code || "INVALID_CONFIGURATION" }));
    process.exitCode = 1;
  });
}
module.exports = { createGameServer, ASSETS, digest };
