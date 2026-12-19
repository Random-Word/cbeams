"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fail } = require("./adjutant-http.cjs");

const LIVE_VOICES = Object.freeze(["marin", "cedar", "sage", "coral", "alloy", "shimmer", "verse", "ash", "ballad", "echo",
  "halo", "vesper", "gleam", "meridian", "pearl", "willow", "stone"]);
const LIVE_MODEL = "gpt-live-1.2";
const LIVE_URL = "https://api.openai.com/v1/live/sessions";
const SDP_LIMIT = 64 * 1024;
const clean = value => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]+/g, " ").trim() : "";
const clip = (value, limit) => value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
const validKey = key => typeof key === "string" && /^[!-~]+$/.test(key.trim()) ? key.trim() : "";

function readLiveConfig(configPath = path.join(os.homedir(), ".cbeams", "openai.json")) {
  try { return JSON.parse(fs.readFileSync(configPath, "utf8")); } catch {}
}

function resolveOpenAIKey() {
  return validKey(readLiveConfig()?.apiKey);
}

function resolveLiveConfig({ live, disabled } = {}) {
  const fileConfig = !disabled && live !== false ? readLiveConfig(live?.configPath || undefined) : undefined;
  const voice = live?.voice ?? fileConfig?.voice;
  return {
    apiKey: disabled || live === false ? "" : validKey(live?.apiKey) || validKey(process.env.OPENAI_API_KEY) || validKey(fileConfig?.apiKey),
    model: clean(process.env.CBEAMS_ADJUTANT_LIVE_MODEL) || clean(fileConfig?.model) || LIVE_MODEL,
    voice: LIVE_VOICES.includes(voice) ? voice : LIVE_VOICES[0],
  };
}

function liveCapability(options) {
  const { apiKey, model, voice } = resolveLiveConfig(options);
  return { liveAvailable: !!apiKey, liveModel: model, liveVoice: voice, liveVoices: LIVE_VOICES };
}

function buildLiveInstructions() {
  return `Role:
You are the CIC Adjutant for cbeams Relic Run. Speak natural English in one or two crisp sentences. Spell out units and call signs. Do not speak raw IDs, slashes, or Markdown.

Backchannel policy:
When handing work to the staff backend, use a brief acknowledgment such as “Copy”, “Checking”, or “Standing by”. Do not talk over the Admiral.

Interruption policy:
Stop speaking immediately when the Admiral interrupts. Listen to the correction.

Delegation policy:
The staff backend can inspect the fleet, ships, contacts, relics, turn report, alerts, draft, wake rules, and the current tactical screen; move the camera or ping the map or controls; forecast trajectories and ballistics; draft fleet deployment, ship orders, wake rules, or captain orders; and deploy or seal on explicit request.
Delegate requests about game state, contacts, ships, scores, threats, visible screen contents, camera or control actions, forecasts, orders, and corrections to work in progress. Do not delegate greetings, brief clarifications, or requests to repeat a result already delivered in this conversation.
Do not invent ship positions, contacts, fuel, scores, or outcomes. Wait for the backend and report what it actually completed. Context updates and prior messages are not new orders.`;
}

function buildInitialInput({ contextSummary, history } = {}) {
  const input = [];
  let remaining = 6000;
  if (Array.isArray(history)) {
    for (const entry of history.slice(-12).reverse()) {
      if (!remaining) break;
      if (entry?.role !== "admiral" && entry?.role !== "adjutant") continue;
      const text = clip(clean(entry.text), remaining);
      if (!text) continue;
      remaining -= text.length;
      const user = entry.role === "admiral";
      input.push({ type: "message", role: user ? "user" : "assistant",
        content: [{ type: user ? "input_text" : "output_text", text }] });
    }
    input.reverse();
  }
  const context = clip(clean(contextSummary), 600);
  if (context) input.push({ type: "message", role: "developer", content: [{ type: "input_text", text: context }] });
  return input;
}

const validSDP = sdp => typeof sdp === "string" && !!sdp.trim() && Buffer.byteLength(sdp) <= SDP_LIMIT;
const upstream = (status, message) => fail(status, "ADJUTANT_LIVE_UPSTREAM", message);

async function createLiveSession({ sdp, voice, contextSummary, history, signal, options } = {}) {
  if (!validSDP(sdp)) throw fail(400, "ADJUTANT_LIVE_SDP", "Provide a non-empty WebRTC offer of at most 64 KiB.");
  if (voice !== undefined && !LIVE_VOICES.includes(voice))
    throw fail(400, "ADJUTANT_LIVE_VOICE", "Select a supported Adjutant Live voice.");
  const config = resolveLiveConfig(options);
  if (!config.apiKey) throw fail(503, "ADJUTANT_LIVE_UNAVAILABLE", "Adjutant Live voice is not configured on this server.");

  const { apiKey, model } = config;
  voice ??= config.voice;
  const input = buildInitialInput({ contextSummary, history });
  const timeout = AbortSignal.timeout(20000), combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const fetchImpl = options?.fetchImpl ?? options?.live?.fetchImpl ?? fetch;
  let response, data;
  try {
    combined.throwIfAborted();
    response = await fetchImpl(LIVE_URL, {
      method: "POST", redirect: "error", signal: combined,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        session: { model, instructions: buildLiveInstructions(), ...(input.length && { input }),
          audio: { output: { voice } }, delegation: { type: "client" } },
        transport: { type: "webrtc", sdp },
      }),
    });
    if (response.ok) data = await response.json();
    else await response.body?.cancel();
  } catch {
    signal?.throwIfAborted();
    throw timeout.aborted ? upstream(504, "The Live voice provider timed out.") :
      upstream(502, "Could not connect to the Live voice provider.");
  }
  if (!response.ok) {
    // Provider error bodies can contain credentials or SDP. Report only known status classes.
    const status = response.status;
    if (status === 401 || status === 403) throw upstream(502, "The Live voice provider rejected the server credential.");
    if (status === 429) throw upstream(429, "The Live voice provider is rate limited. Try again later.");
    if (status === 400 || status === 422) throw upstream(status, "The Live voice provider rejected the session offer.");
    throw upstream(502, "The Live voice provider could not start a session.");
  }
  if (typeof data?.session?.id !== "string" || !data.session.id || data.transport?.type !== "webrtc" ||
      !validSDP(data.transport.sdp))
    throw upstream(502, "The Live voice provider returned an invalid session answer.");
  return { session: { id: data.session.id }, transport: { type: "webrtc", sdp: data.transport.sdp }, model, voice };
}

module.exports = { LIVE_VOICES, resolveLiveConfig, resolveOpenAIKey, liveCapability, buildLiveInstructions, buildInitialInput, createLiveSession };
