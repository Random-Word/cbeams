#!/usr/bin/env node
"use strict";
const http = require("node:http");
const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const { createAdjutantService } = require("./adjutant-service.cjs");
const { CHAT_BODY_LIMIT, MATCH_ID, bearer, fail, loopback, readBody, messageText, wantsEventStream, streamChat, disconnectSignal } = require("./adjutant-http.cjs");

const DEFAULT_CORS = ["http://127.0.0.1:*", "http://localhost:*"];
const STATUS = "/api/adjutant/status", CHAT = "/api/adjutant/chat",
  RESET = "/api/adjutant/reset", STEER = "/api/adjutant/steer", INTERRUPT = "/api/adjutant/interrupt", TTS = "/api/adjutant/tts";
const patterns = new Set(DEFAULT_CORS);
const digest = value => createHash("sha256").update(value).digest();

function configuredOrigins(values) {
  const entries = Array.isArray(values) ? values : values === undefined ? DEFAULT_CORS : [values];
  return new Set(entries.flatMap(entry => entry.split(",")).map(entry => {
    const origin = entry.trim();
    if (patterns.has(origin)) return origin;
    if (!/^https?:\/\/[^/?#\\@\s]+\/?$/.test(origin)) throw new TypeError("Use exact HTTP(S) origins for --allow-origin.");
    return new URL(origin).origin;
  }));
}

function isAllowedOrigin(origin, allowed) {
  const local = /^(http:\/\/(?:127\.0\.0\.1|localhost))(?::[1-9]\d{0,4})?$/.exec(origin);
  return allowed.has(origin) || !!local && allowed.has(`${local[1]}:*`);
}

function allowedServer(serverUrl, allowed) {
  // A fixed server prefix only: no URL credentials, unusual IP spellings, query or fragment.
  const parts = typeof serverUrl === "string" && serverUrl.length <= 2048 &&
    /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\]|[a-zA-Z0-9.-]+)(?::([1-9]\d{0,4}))?(?:\/[a-zA-Z0-9_-]+)*\/?$/.exec(serverUrl);
  const rejected = () => fail(400, "ADJUTANT_SERVER_URL", "Use a loopback game URL or an explicitly allowed HTTPS game origin.");
  if (!parts) throw rejected();
  let url;
  try { url = new URL(serverUrl); } catch { throw rejected(); }
  const local = parts[1] === "http" && ["127.0.0.1", "localhost", "[::1]"].includes(parts[2]);
  if (!local && (url.protocol !== "https:" || !allowed.has(url.origin))) throw rejected();
  if (local && url.hostname === "localhost") url.hostname = "127.0.0.1";
  return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
}

async function upstreamJSON(response) {
  const limit = 16 * 1024 * 1024;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body || []) {
    bytes += chunk.length;
    if (bytes > limit) throw fail(502, "ADJUTANT_UPSTREAM", "The private game response exceeds the bridge limit.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw fail(502, "ADJUTANT_UPSTREAM", "The game server did not return JSON."); }
}

function createAdjutantBridge({ port = 8788, allowOrigin, token = randomBytes(32).toString("hex"), model,
  logDir, adjutant = createAdjutantService({ logDir, model }) } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError("Use a valid --port.");
  if (typeof token !== "string" || !/^[!-~]{1,512}$/.test(token)) throw new TypeError("Use a nonempty --token without spaces.");
  const allowed = configuredOrigins(allowOrigin), tokenDigest = digest(token);
  let closing;
  const authorized = credential => !!credential && timingSafeEqual(digest(credential), tokenDigest);
  const server = http.createServer(async (req, res) => {
    const send = (status, data, type = "application/json") => {
      if (res.destroyed) return;
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(type === "application/json" ? JSON.stringify(data) : data);
    };
    try {
      const actualPort = server.address().port;
      if (!loopback(req.socket.remoteAddress) || ![`127.0.0.1:${actualPort}`, `localhost:${actualPort}`].includes(req.headers.host))
        throw fail(403, "ADJUTANT_BRIDGE_HOST", "Use the loopback Adjutant bridge.");
      const origin = req.headers.origin;
      res.setHeader("Vary", "Origin");
      if (origin !== undefined) {
        if (!isAllowedOrigin(origin, allowed)) throw fail(403, "ADJUTANT_BRIDGE_ORIGIN", "This browser origin is not allowed.");
        res.setHeader("Access-Control-Allow-Origin", origin);
      }
      const route = req.url, expected = route === STATUS ? "GET" : [CHAT, RESET, STEER, INTERRUPT, TTS].includes(route) ? "POST" : null;
      if (!expected) throw fail(404, "ADJUTANT_BRIDGE_ROUTE", "Unknown Adjutant bridge endpoint.");
      if (req.method === "OPTIONS") {
        if (!origin || req.headers["access-control-request-method"] !== expected)
          throw fail(403, "ADJUTANT_BRIDGE_ORIGIN", "Invalid Adjutant preflight.");
        res.writeHead(204, { "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Allow-Methods": `${expected}, OPTIONS`, "Access-Control-Max-Age": "600",
          ...(req.headers["access-control-request-private-network"] === "true" ?
            { "Access-Control-Allow-Private-Network": "true" } : {}) });
        return res.end();
      }
      if (req.method !== expected) throw fail(405, "ADJUTANT_BRIDGE_METHOD", "Wrong method for this endpoint.");
      if (!authorized(bearer(req.headers.authorization))) throw fail(401, "ADJUTANT_BRIDGE_TOKEN", "A valid bridge Bearer token is required.");
      if (closing) throw fail(503, "ADJUTANT_CLOSING", "Adjutant bridge is shutting down.");
      if (route === STATUS) return send(200, { mode: "remote-bridge", ...await adjutant.capability() });
      const body = await readBody(req, route === CHAT ? CHAT_BODY_LIMIT : undefined);
      if (route === TTS && !origin && !req.headers["sec-fetch-site"] && body.matchId === undefined) {
        const signal = disconnectSignal(res);
        signal.throwIfAborted();
        return send(200, await adjutant.synthesizeSpeech(body, { signal }), "audio/mpeg");
      }
      const { serverUrl, playerToken, matchId, message, uiContext, screenshot } = body;
      const base = allowedServer(serverUrl, allowed);
      if (typeof matchId !== "string" || !MATCH_ID.test(matchId) ||
          typeof playerToken !== "string" || !/^[!-~]{1,512}$/.test(playerToken) || authorized(playerToken))
        throw fail(400, "ADJUTANT_PLAYER", "A match ID and a separate player credential are required.");
      const disconnected = new AbortController();
      res.once("close", () => { if (!res.writableFinished) disconnected.abort(); });
      const endpoint = `${base}/api/system/matches/${matchId}`, scope = digest(base).toString("hex");
      const request = async (action = "", input, signal = disconnected.signal) => {
        let response;
        const post = input !== undefined;
        try {
          response = await fetch(action ? `${endpoint}/${action}` : endpoint, {
            method: post ? "POST" : "GET", redirect: "error", cache: "no-store",
            signal: AbortSignal.any([signal, disconnected.signal, AbortSignal.timeout(60000)]),
            headers: { Authorization: `Bearer ${playerToken}`, ...(post ? { "Content-Type": "application/json" } : {}) },
            ...(post ? { body: JSON.stringify(input) } : {}),
          });
        } catch { throw fail(502, "ADJUTANT_UPSTREAM", "Could not reach the approved game URL."); }
        const result = await upstreamJSON(response);
        if (!response.ok) {
          if (response.status >= 500) throw fail(502, "ADJUTANT_UPSTREAM", "The game server could not complete its private request.");
          throw Object.assign(fail(response.status, result?.code || "ADJUTANT_PLAYER", result?.error || "The game declined its private request."),
            { issues: result?.issues, recovery: result?.recovery });
        }
        return result;
      };
      const observation = await request();
      if (observation?.matchId !== matchId || !["a", "b"].includes(observation?.side))
        throw fail(403, "ADJUTANT_PLAYER", "The game did not return this player's private observation.");
      if (route === TTS) {
        if (!observation.voiceAvailable) throw fail(403, "TTS_NOT_PLAYER", "Adjutant speech requires live human-controlled play.");
        disconnected.signal.throwIfAborted();
        return send(200, await adjutant.synthesizeSpeech(body, { signal: disconnected.signal }), "audio/mpeg");
      }
      const { side } = observation;
      if (route === RESET) { await adjutant.reset(matchId, side, scope); return send(200, { status: "ok" }); }
      if (route === INTERRUPT) return send(200, await adjutant.interrupt?.({ matchId, side, scope }) ?? { status: "idle" });
      if (route === STEER) {
        if (!adjutant.steer) throw fail(501, "ADJUTANT_STEER_UNSUPPORTED", "This Adjutant session does not support live steering.");
        return send(200, await adjutant.steer({ matchId, side, scope, message }));
      }
      let first = observation;
      const input = { matchId, side, scope, message, uiContext, screenshot, adapter: {
        getObservation: signal => { if (!first) return request("", undefined, signal); const value = first; first = undefined; return value; },
        validate: (body, signal) => request("validate", body, signal), preview: (body, signal) => request("preview", body, signal),
        ballistic: (body, signal) => request("ballistic", body, signal),
        getOrderHistory: signal => request("order-history", undefined, signal).catch(error => {
          if (error.status === 404) return { available: false, rows: [] };
          throw error;
        }),
      } };
      if (!wantsEventStream(req)) return send(200, await adjutant.chat(input));
      messageText(message);
      return await streamChat(res, adjutant, input, disconnected.signal);
    } catch (error) {
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
      send(status, { error: status === 500 ? "Adjutant bridge request failed." : error.message,
        ...(status !== 500 && error.code ? { code: error.code } : {}) });
    }
  });
  const listen = server.listen, close = server.close;
  server.listen = (target = port, host, callback) => {
    if (typeof host === "function") callback = host;
    else if (host !== undefined && host !== "127.0.0.1") throw new TypeError("Adjutant bridge binds to 127.0.0.1.");
    if (!Number.isInteger(target) || target < 0 || target > 65535) throw new TypeError("Use a valid bridge port.");
    return listen.call(server, target, "127.0.0.1", callback);
  };
  server.close = callback => {
    closing ||= Promise.resolve().then(() => adjutant.close());
    return close.call(server, error => { closing.then(() => callback?.(error), failure => callback?.(failure)); });
  };
  server.bridgeToken = token;
  return server;
}

function main(args) {
  const options = {}, origin = [];
  if (args.includes("--help")) {
    console.log("node adjutant-bridge.cjs [--port 8788] [--allow-origin <origin>] [--token <token>] [--model <model>] [--log-dir <dir>]");
    console.log("Binds to 127.0.0.1. Repeat --allow-origin or pass comma-separated origins. Without it, only localhost browser origins are allowed; configure an exact HTTPS origin to use a hosted game.");
    console.log("Keep the bridge token private and separate from your player token. For neural speech, install edge-tts and ffmpeg or configure OPENAI_API_KEY. Set CBEAMS_ADJUTANT_EDGE_TTS=0 to skip Edge.");
    return;
  }
  while (args.length) {
    const flag = args.shift(), value = args.shift();
    if (!value || value.startsWith("--")) throw new TypeError(`Expected a value for ${flag}.`);
    if (flag === "--allow-origin") origin.push(value);
    else if (flag === "--port") options.port = Number(value);
    else if (flag === "--token") options.token = value;
    else if (flag === "--model") options.model = value;
    else if (flag === "--log-dir") options.logDir = value;
    else throw new TypeError(`Unknown flag: ${flag}.`);
  }
  options.allowOrigin = origin.length ? origin : process.env.CBEAMS_ADJUTANT_ALLOW_ORIGIN;
  const server = createAdjutantBridge(options);
  server.on("error", error => { console.error(`Adjutant bridge could not listen (${error.code || "error"}).`); process.exitCode = 1; });
  server.listen(undefined, () => {
    console.log(`Adjutant bridge: http://127.0.0.1:${server.address().port}`);
    if (!options.token) console.log(`Bridge token: ${server.bridgeToken}`);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
    server.close(error => { if (error) process.exitCode = 1; });
  });
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { createAdjutantBridge };
