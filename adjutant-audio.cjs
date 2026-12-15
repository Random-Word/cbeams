"use strict";
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const { resolveOpenAIKey } = require("./adjutant-live.cjs");
const { wordErrorRate } = require("./speech-wer.cjs");

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const cleanText = text => typeof text === "string" ?
  text.replace(/\s+/gu, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim() : "";
const speechDigits = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
function normalizeForSpeech(text) {
  return cleanText(typeof text === "string" ? text
    .replace(/^[ \t]*```[^\r\n]*\r?\n[\s\S]*?^[ \t]*```[^\r\n]*/gm, "")
    .replace(/!?\[([^\]\r\n]+)\]\([^)]+\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|[-*+>][ \t]+|\d+[.)][ \t]+)/gm, "")
    .replace(/(\*\*|\*|~~)(\S(?:[^\r\n]*?\S)?)\1/g, "$2")
    .replace(/(?<![\p{L}\d_])(__|_)(\S(?:[^\r\n]*?\S)?)\1(?![\p{L}\d_])/gu, "$2")
    .replace(/`+/g, "") : text)
    .replace(/\bT\s*([+−-])\s*(\d+(?:\.\d+)?)(?:\s*s(?:ec(?:onds?)?)?\b|(?!\w|\.\d))/gi,
      (_, sign, time) => {
        const duration = `${time} ${Number(time) === 1 ? "second" : "seconds"}`;
        return sign === "+" ? `at ${duration}` : `${duration} ago`;
      })
    .replace(/(?<!\p{L})(km|m)\s*\/\s*s(²|\^2)?(?![\p{L}\d²])/giu,
      (_, unit, squared) => ` ${unit.length === 2 ? "kilometres" : "metres"} per second${squared ? " squared" : ""}`)
    .replace(/\b(and)\s*\/\s*or\b/gi, "$1 or")
    .replace(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/g, "$1 of $2")
    .replace(/(?<=\p{L})\s*\/\s*(?=\p{L})/gu, " or ")
    .replace(/\s*&\s*/g, " and ")
    .replace(/\s*±\s*(?=\d)/g, " plus or minus ")
    .replace(/\s*(?<![a-z])km\b/gi, " kilometres")
    .replace(/\s*°/g, " degrees")
    .replace(/Δv/gi, "delta-v")
    .replace(/\b(?:HP|EW|ROE|SA)\b/g, term => ({
      HP: "hull points", EW: "electronic warfare", ROE: "rules of engagement", SA: "situational awareness",
    })[term])
    .replace(/\b(contact|track|group|unit|hull|target|signal|alpha|bravo|charlie|delta|echo|foxtrot)\s+(\d+(?:-\d+)+)(?![\w-]|\.\d)(?!\s+(?:seconds?|minutes?|hours?|turns?|degrees?|kilometres?|metres?|km|s)\b)/gi,
      (_, label, designator) => `${label} ${designator.match(/\d/g).map(digit => speechDigits[digit]).join(" ")}`)
    .replace(/(?<![\w.-])(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)(?![\w–-]|\.\d)/g, "$1 to $2")
    .replace(/->|→/g, " to ")
    .replace(/(?:\bat\s+)?([<>]=|[≤≥])/gi, (_, op) => /^[<≤]/.test(op) ? " at most " : " at least ")
    .replace(/(?<![\p{L}\d])<([\p{L}][^<>]*?)(?<!\s)>|[<>]/gu, (token, content) =>
      content !== undefined ? ` ${content} ` : token === "<" ? " less than " : " greater than ")
    .replace(/[[\]]/g, " ")
    .replace(/\s*[·|—()]\s*/g, ", ")
    .replace(/([.!?;:,])(?:\s*,)+/g, "$1")
    .replace(/^,\s*|,\s*(?=[.!?;:]|$)/g, "")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/\s+/g, " ").trim();
}

function auditSpeechText(text) {
  const { presets } = require("./captain-orders.js");
  const tokens = text.match(/\b[a-z\d]+(?:[-_][a-z\d]+)+\b/gi) || [];
  const rules = [
    [/\//, "Slash: spell out the choice or unit."],
    [/[·|—]/, "Middot, pipe, or dash: use a comma or end the sentence."],
    [/->|[→←↔⇒]/, "Arrow: say what changes or where to go."],
    [/\bT\s*[+−-]\s*\d/i, "Timestamp: say the time in seconds."],
    [/[±°Δ]/, "Measurement symbol: say plus or minus, degrees, or delta-v."],
    [/&/, "Ampersand: say and."],
    [/[()]/, "Parenthetical: fold the detail into the sentence or omit it."],
    [/\b(?:HP|EW|ROE|SA)\b|(?<![a-zA-Z])[kK][mM]\b/, "Abbreviation: spell out the term or unit."],
    [/[`[\]<>*]|~~|(?:^|\s)_{1,2}\S|(?:^|\n)\s*(?:#{1,6}\s|[-+]\s|\d+[.)]\s)/,
      "Markdown or brackets: use plain speech."],
  ];
  const warnings = rules.filter(([pattern]) => pattern.test(text)).map(([, warning]) => warning);
  if (tokens.some(id => id.includes("_") || /^(?:drill|[abmc])-[a-z\d]+-/i.test(id) || /-[a-z]*\d/i.test(id) ||
      presets.includes(id.toLowerCase())))
    warnings.push("Raw ID: use the spoken ship, contact, or program name.");
  return warnings;
}
const AI = "highpass=f=180,lowpass=f=7200,equalizer=f=3100:t=q:w=1.1:g=2,acompressor=threshold=0.16:ratio=1.7:attack=10:release=100,aecho=0.85:0.9:9|17:0.09|0.05";
const RADIO = "highpass=f=270:p=2,lowpass=f=4500:p=2,equalizer=f=900:t=q:w=1.2:g=-2.5,equalizer=f=2450:t=q:w=1.3:g=3.5,acompressor=threshold=0.10:ratio=4.5:attack=4:release=55:makeup=1.5,alimiter=limit=0.92";
const CHIME = "aevalsrc=0.008*(sin(2*PI*660*t)+0.4*sin(2*PI*990*t))*sin(PI*t/0.24)^2:s=44100:d=0.24";
const MAC_VOICES = ["Daniel", "Karen", "Moira", "Tessa", "Samantha"];
const EDGE_CAPTAINS = [
  { voice: "en-US-SteffanNeural", pitch: "-3Hz", openHz: 1620, closeHz: 1120 },
  { voice: "en-GB-ThomasNeural", pitch: "-2Hz", openHz: 1780, closeHz: 1260 },
  { voice: "en-US-ChristopherNeural", pitch: "-4Hz", openHz: 1540, closeHz: 1080 },
  { voice: "en-AU-NatashaNeural", pitch: "-6Hz", openHz: 1860, closeHz: 1320 },
  { voice: "en-GB-RyanNeural", pitch: "-3Hz", openHz: 1680, closeHz: 1180 },
  { voice: "en-CA-LiamNeural", pitch: "-3Hz", openHz: 1580, closeHz: 1140 },
];
const OPENAI_VOICES = ["ash", "onyx", "coral", "echo", "sage", "verse"];
const execOptions = { timeout: 20000, maxBuffer: 1024 * 1024 };
const maxSource = 1024 * 1024;
const edgeEnvironment = () => Object.fromEntries(
  ["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "LOCALAPPDATA", "SSL_CERT_FILE", "SSL_CERT_DIR", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"]
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));

async function findCommand(name) {
  const command = process.platform === "win32" ? `${name}.exe` : name;
  for (const dir of (process.env.PATH || "").split(path.delimiter).map(value => value.replace(/^"|"$/g, "")).filter(path.isAbsolute)) {
    const file = path.join(dir, command);
    try { await fs.access(file, constants.X_OK); return file; } catch {}
  }
  return null;
}

async function edgeCommand(signal) {
  if (process.env.CBEAMS_ADJUTANT_EDGE_TTS === "0") return null;
  const candidates = [
    process.env.CBEAMS_EDGE_TTS?.trim(),
    path.join(os.homedir(), ".local", "share", "cbeams", "tts-venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "edge-tts.exe" : "edge-tts"),
    "/opt/cbeams/tts-venv/bin/edge-tts",
  ].filter(Boolean);
  for (const file of candidates) {
    try { await fs.access(file, constants.X_OK); return [file]; } catch {}
  }
  const cli = await findCommand("edge-tts");
  if (cli) return [cli];
  const python = await findCommand("python3") || await findCommand("python");
  if (python) {
    try {
      await exec(python, ["-m", "edge_tts", "--help"], { timeout: 2500, env: edgeEnvironment(), signal });
      return [python, "-m", "edge_tts"];
    } catch {}
  }
  return null;
}

const validSpeechRegion = region => /^[a-z0-9-]+$/i.test(region);

async function tools(signal, { requireEdge = false, requireOpenAI = false } = {}) {
  const ffmpeg = await findCommand("ffmpeg");
  if (!ffmpeg) return null;
  const openAI = requireEdge ? "" : Object.hasOwn(process.env, "OPENAI_API_KEY") ?
    process.env.OPENAI_API_KEY.trim() : resolveOpenAIKey();
  if (requireOpenAI) return openAI ? { ffmpeg, openAI } : null;
  let say;
  if (process.platform === "darwin" && process.env.CBEAMS_ADJUTANT_ALLOW_MAC_SAY === "1") {
    try { await fs.access("/usr/bin/say", constants.X_OK); say = "/usr/bin/say"; } catch {}
  }
  const key = process.env.AZURE_SPEECH_KEY?.trim(), region = process.env.AZURE_SPEECH_REGION?.trim();
  const azure = !requireEdge && key && region && validSpeechRegion(region) ? { key, region } : null;
  const edge = azure ? null : await edgeCommand(signal);
  return azure || say || edge || openAI ? { ffmpeg, azure, say, edge, openAI } : null;
}

const speechSignal = (signal, timeoutMs) => {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
};
const xmlEscape = text => text.replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
const signedRate = ratePct => `${ratePct < 0 ? "" : "+"}${ratePct}%`;

async function azureSpeech(text, { key, region, voice, ratePct, pitch, filename, signal, timeoutMs }) {
  if (!validSpeechRegion(region)) throw new Error("Invalid Azure Speech region.");
  const result = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST", redirect: "error", signal: speechSignal(signal, timeoutMs),
    headers: { "Ocp-Apim-Subscription-Key": key, "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3", "User-Agent": "cbeams-adjutant" },
    body: `<speak version="1.0" xml:lang="en-US" xmlns="http://www.w3.org/2001/10/synthesis"><voice name="${xmlEscape(voice)}">` +
      `<prosody rate="${signedRate(ratePct)}"${pitch ? ` pitch="${xmlEscape(pitch)}"` : ""}>${xmlEscape(text)}</prosody></voice></speak>`,
  });
  await writeSpeechResponse(result, filename, signal);
}

async function openAIRequest(endpoint, payload, { key, signal, timeoutMs, limit }) {
  const deadline = speechSignal(signal, timeoutMs);
  let result;
  try {
    result = await fetch(`https://api.openai.com/v1/${endpoint}`, {
      method: "POST", redirect: "error", signal: deadline,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (result.ok && result.body) return await readSpeechResponse(result.body, limit);
    await result.body?.cancel();
  } catch {
    signal?.throwIfAborted();
    throw new Error(deadline.aborted ? "OpenAI speech timed out." : "Could not read the OpenAI speech response.");
  }
  throw new Error(`OpenAI speech unavailable (HTTP ${result.status}).`);
}

async function openAISpeech(text, { key, voice, filename, rate, radio, signal }) {
  const bytes = await openAIRequest("audio/speech",
    { model: "gpt-4o-mini-tts", input: text, voice, response_format: "mp3", speed: rate / 188,
      instructions: radio ? "Read as a clear, calm fleet captain on a radio channel." :
        "Read with precise diction as a calm holographic fleet staff officer. Short, clear pauses." },
    { key, signal, timeoutMs: 14000 });
  await fs.writeFile(filename, bytes, { signal });
}

async function openAIChatSpeech(text, { key, voice, filename, radio, signal, pronunciation }) {
  const role = radio ? "a clear, calm fleet captain on a radio channel" :
    "a calm, poised, intelligent holographic naval CIC staff officer addressing an Admiral";
  const bytes = await openAIRequest("chat/completions", {
    model: "gpt-audio-1.5", modalities: ["text", "audio"], audio: { voice, format: "mp3" },
    messages: [
      { role: "system", content: `Perform as ${role}. Use crisp, clear diction and a natural, authoritative, slightly brisk cadence. For longer passages, aim for about 180 words per minute without rushing. Speak ONLY the exact script in the user message, verbatim. No added words, commentary, preamble, or omissions.` +
        (pronunciation ? ` Delivery notes, not part of the script: ${pronunciation}` : "") },
      { role: "user", content: text },
    ],
  }, { key, signal, timeoutMs: 45000, limit: 2 * maxSource });
  let audio;
  try { audio = JSON.parse(bytes).choices?.[0]?.message?.audio; } catch {}
  if (typeof audio?.data !== "string") throw new Error("OpenAI returned no speech audio.");
  if (typeof audio.transcript === "string") {
    const wer = wordErrorRate(text, audio.transcript);
    if (wer > 0.05)
      throw Object.assign(new Error(`OpenAI did not read the script verbatim (${(100 * wer).toFixed(2)}% WER).`),
        { code: "TTS_TRANSCRIPT_DRIFT", retryable: true });
  }
  await fs.writeFile(filename, Buffer.from(audio.data, "base64"), { signal });
}

async function writeSpeechResponse(result, filename, signal) {
  if (!result.ok || !result.body) {
    await result.body?.cancel();
    throw new Error("Speech provider unavailable.");
  }
  await fs.writeFile(filename, await readSpeechResponse(result.body), { signal });
}

async function readSpeechResponse(body, limit = maxSource) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error("Speech provider output exceeded its limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function withTextFile(text, run, scratchDir) {
  const filename = path.join(scratchDir ?? os.tmpdir(), `cbeams-adjutant-${randomUUID()}.txt`);
  const file = await fs.open(filename, "wx", 0o600);
  try {
    try { await file.writeFile(text); } finally { await file.close(); }
    return await run(filename);
  } finally { await fs.rm(filename, { force: true }); }
}

async function renderSource(source, format, { ffmpeg, radio, chime, tempo, scratchDir, signal, openHz = 1680, closeHz = 1180 }) {
  const filename = path.join(scratchDir ?? os.tmpdir(), `cbeams-adjutant-${randomUUID()}.${format}`);
  const file = await fs.open(filename, "wx", 0o600);
  try {
    await file.close();
    await source(filename);
    const { size } = await fs.stat(filename);
    if (!size || size > (format === "aiff" ? 16 * maxSource : maxSource)) throw new Error("Speech provider returned an invalid source.");
    let args;
    if (radio) {
      const voiceFilter = `${RADIO},atempo=${tempo},aresample=44100,aformat=channel_layouts=mono`;
      const keyUp = `aevalsrc=(0.018*sin(2*PI*${openHz}*t)+0.009*sin(2*PI*${Math.round(openHz * 1.25)}*t))*exp(-t*52)*sin(PI*t/0.045):s=44100:d=0.045`;
      const keyDown = `aevalsrc=(0.014*sin(2*PI*${closeHz}*t))*exp(-t*45)*sin(PI*t/0.05):s=44100:d=0.05`;
      const noise = "anoisesrc=c=pink:r=44100:a=0.0042,highpass=f=600,lowpass=f=3400,aformat=channel_layouts=mono";
      const fc = [
        `[0:a]${voiceFilter}[v]`,
        "[v][1:a]amix=inputs=2:duration=first:dropout_transition=0.02:normalize=0[vn]",
        "[2:a]aformat=channel_layouts=mono[ku]",
        "[3:a]aformat=channel_layouts=mono[g1]",
        "[4:a]aformat=channel_layouts=mono[g2]",
        "[5:a]aformat=channel_layouts=mono[kd]",
        "[ku][g1][vn][g2][kd]concat=n=5:v=0:a=1[all]",
        "[all]loudnorm=I=-16:TP=-1.5:LRA=6,aresample=44100,aformat=channel_layouts=mono[a]",
      ].join(";");
      args = ["-hide_banner", "-loglevel", "error", "-nostdin",
        "-protocol_whitelist", "file,pipe", "-f", format, "-i", filename,
        "-f", "lavfi", "-i", noise,
        "-f", "lavfi", "-i", keyUp,
        "-f", "lavfi", "-t", "0.045", "-i", "anullsrc=r=44100:cl=mono",
        "-f", "lavfi", "-t", "0.045", "-i", "anullsrc=r=44100:cl=mono",
        "-f", "lavfi", "-i", keyDown,
        "-filter_complex", fc, "-map", "[a]",
        "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "96k", "-f", "mp3", "pipe:1"];
    } else {
      const filters = `${AI},aresample=44100,atempo=${tempo},loudnorm=I=-16:TP=-1.5:LRA=7,aresample=44100,aformat=channel_layouts=mono`;
      args = ["-hide_banner", "-loglevel", "error", "-nostdin",
        "-protocol_whitelist", "file,pipe", "-f", format, "-i", filename,
        ...(chime ? ["-f", "lavfi", "-i", CHIME, "-filter_complex", `[0:a]${filters}[voice];[1:a][voice]concat=n=2:v=0:a=1[a]`, "-map", "[a]"] :
          ["-af", filters]),
        "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "96k", "-f", "mp3", "pipe:1"];
    }
    const { stdout } = await exec(ffmpeg, args, { ...execOptions, maxBuffer: 4 * maxSource, encoding: "buffer", signal });
    if (stdout.length < 1024) throw new Error("Speech encoding returned no audio.");
    return stdout;
  } finally { await fs.rm(filename, { force: true }); }
}

async function renderSpeech(text, { voice, rate = 188, tempo = 1, neuralTempo = tempo, radio = false, chime = false,
  voiceIndex = 0, onProvider, scratchDir, requireEdge = false, edgeTimeoutMs = 14000,
  requireOpenAI = false, openAIModel, pronunciation, signal } = {}) {
  signal?.throwIfAborted();
  const binaries = await tools(signal, { requireEdge, requireOpenAI });
  signal?.throwIfAborted();
  const unavailable = () => fail(501, "TTS_UNAVAILABLE", requireOpenAI ?
    "OpenAI speech is unavailable. Configure an OpenAI API key and ffmpeg." :
    "No speech provider is available. Configure Azure Speech, Edge TTS or OpenAI with ffmpeg.");
  if (!binaries) throw unavailable();
  const { ffmpeg, azure, say, edge, openAI } = binaries;
  const captainProfile = EDGE_CAPTAINS[voiceIndex % EDGE_CAPTAINS.length];
  const options = { ffmpeg, radio, chime, scratchDir, signal, openHz: captainProfile.openHz, closeHz: captainProfile.closeHz };
  const providers = [];
  const neural = voice && /^[\w-]+Neural$/.test(voice);
  const neuralVoice = voice || (radio ? captainProfile.voice : "en-GB-SoniaNeural");
  const ratePct = (radio ? 2 : 5) + Math.round((rate - 188) * 100 / 188);
  const pitch = radio && !voice ? captainProfile.pitch : null;
  if (azure && (!voice || neural))
    providers.push(["azure", "mp3", filename => azureSpeech(text, { ...azure, voice: neuralVoice, ratePct, pitch, filename, signal, timeoutMs: 4000 })]);
  if ((edge || azure) && (!voice || neural)) {
    providers.push(["edge", "mp3", async filename => {
      const command = edge ?? await edgeCommand(signal);
      signal?.throwIfAborted();
      if (!command) throw unavailable();
      return withTextFile(text, input => exec(command[0], [...command.slice(1), "--voice", neuralVoice, "--file", input,
        `--rate=${signedRate(ratePct)}`, ...(pitch ? [`--pitch=${pitch}`] : []), "--write-media", filename],
      { ...execOptions, timeout: edgeTimeoutMs, env: edgeEnvironment(), signal }), scratchDir);
    }]);
  }
  if (openAI && (!voice || neural || requireOpenAI || openAIModel)) {
    const openAIVoice = voice && !neural ? voice : radio ? OPENAI_VOICES[voiceIndex % OPENAI_VOICES.length] : "marin";
    const speak = openAIModel === "gpt-audio-1.5" ? openAIChatSpeech : openAISpeech;
    providers.push(["openai", "mp3", filename => speak(text, { key: openAI, voice: openAIVoice, filename, rate, radio, signal, pronunciation })]);
  }
  if (say) {
    const macVoice = voice && !neural ? voice : radio ? MAC_VOICES[voiceIndex % MAC_VOICES.length] : "Samantha";
    providers.push(["say", "aiff", filename => withTextFile(text, input =>
      exec(say, ["-v", macVoice, "-r", String(rate), "-o", filename, "-f", input], { ...execOptions, signal }), scratchDir)]);
  }
  for (const [provider, format, source] of providers) {
    if (requireEdge && provider !== "edge") continue;
    try {
      const bytes = await renderSource(source, format, { ...options, tempo: provider === "say" ? tempo : neuralTempo });
      onProvider?.(provider);
      return bytes;
    } catch (error) {
      signal?.throwIfAborted();
      if (requireOpenAI) throw error;
    }
  }
  throw unavailable();
}

function speechInput(input) {
  const { text, role = "adjutant", shipId = "", chime = false } = input || {};
  const spoken = cleanText(text).length <= 1600 && normalizeForSpeech(text);
  if (!spoken || spoken.length > 1600 || !["adjutant", "captain"].includes(role) ||
      typeof shipId !== "string" || shipId.length > 128 || typeof chime !== "boolean")
    throw fail(400, "TTS_INPUT", "Use 1–1600 characters before and after speech expansion, role adjutant or captain, and an optional boolean chime.");
  return { text: spoken, role, shipId, chime: role === "adjutant" && chime };
}

function createSpeechSynthesizer(render = renderSpeech) {
  const waiting = [], cache = new Map(), maxCacheBytes = 12 * 1024 * 1024;
  let active = 0, cacheBytes = 0;
  function acquire(signal) {
    if (active < 4) { active++; return; }
    if (waiting.length >= 16) throw fail(429, "TTS_BUSY", "The speech queue is full; try again.");
    return new Promise((resolve, reject) => {
      const waiter = () => { signal?.removeEventListener("abort", cancel); resolve(); };
      function cancel() {
        waiting.splice(waiting.indexOf(waiter), 1);
        reject(signal.reason);
      }
      waiting.push(waiter);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }
  function cached(key) {
    const bytes = cache.get(key);
    if (bytes) { cache.delete(key); cache.set(key, bytes); }
    return bytes;
  }
  return async function synthesizeSpeech(input, { signal } = {}) {
    signal?.throwIfAborted();
    const { text, role, shipId, chime } = speechInput(input);
    const key = JSON.stringify([role, shipId, chime, text]);
    const hit = cached(key);
    if (hit) return hit;
    await acquire(signal);
    try {
      signal?.throwIfAborted();
      const queuedHit = cached(key);
      if (queuedHit) return queuedHit;
      const options = { chime, signal };
      if (role === "captain") {
        const hash = createHash("sha256").update(shipId).digest();
        Object.assign(options, { voiceIndex: hash.readUInt16BE(0), rate: 182 + hash[2] % 19, radio: true });
      }
      const bytes = await render(text, options);
      signal?.throwIfAborted();
      if (bytes.length <= maxCacheBytes) {
        cacheBytes -= cache.get(key)?.length ?? 0;
        cache.delete(key);
        cache.set(key, bytes);
        cacheBytes += bytes.length;
        while (cache.size > 64 || cacheBytes > maxCacheBytes) {
          const oldest = cache.keys().next().value;
          cacheBytes -= cache.get(oldest).length;
          cache.delete(oldest);
        }
      }
      return bytes;
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

module.exports = { cleanText, normalizeForSpeech, auditSpeechText, renderSpeech, speechInput, createSpeechSynthesizer,
  synthesizeSpeech: createSpeechSynthesizer(),
  ttsAvailable: async () => !!await tools() };
