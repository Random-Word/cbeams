"use strict";
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const cleanText = text => typeof text === "string" ?
  text.replace(/\s+/gu, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim() : "";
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

async function edgeCommand() {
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
      await exec(python, ["-m", "edge_tts", "--help"], { timeout: 2500, env: edgeEnvironment() });
      return [python, "-m", "edge_tts"];
    } catch {}
  }
  return null;
}

async function tools() {
  const ffmpeg = await findCommand("ffmpeg");
  if (!ffmpeg) return null;
  let say;
  if (process.platform === "darwin" && process.env.CBEAMS_ADJUTANT_ALLOW_MAC_SAY === "1") {
    try { await fs.access("/usr/bin/say", constants.X_OK); say = "/usr/bin/say"; } catch {}
  }
  const edge = await edgeCommand(), openAI = process.env.OPENAI_API_KEY?.trim();
  return say || edge || openAI ? { ffmpeg, say, edge, openAI } : null;
}

async function openAISpeech(text, { key, voice, filename, rate, radio }) {
  const result = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(14000),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", input: text, voice, response_format: "mp3", speed: rate / 188,
      instructions: radio ? "Read as a clear, calm fleet captain on a radio channel." :
        "Read with precise diction as a calm holographic fleet staff officer. Short, clear pauses." }),
  });
  if (!result.ok || !result.body) {
    await result.body?.cancel();
    throw new Error("OpenAI speech unavailable.");
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of result.body) {
    bytes += chunk.length;
    if (bytes > maxSource) throw new Error("Speech provider output exceeded its limit.");
    chunks.push(chunk);
  }
  await fs.writeFile(filename, Buffer.concat(chunks));
}

async function withTextFile(text, run, scratchDir) {
  const filename = path.join(scratchDir ?? os.tmpdir(), `cbeams-adjutant-${randomUUID()}.txt`);
  const file = await fs.open(filename, "wx", 0o600);
  try {
    try { await file.writeFile(text); } finally { await file.close(); }
    return await run(filename);
  } finally { await fs.rm(filename, { force: true }); }
}

async function renderSource(source, format, { ffmpeg, radio, chime, tempo, scratchDir, openHz = 1680, closeHz = 1180 }) {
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
    const { stdout } = await exec(ffmpeg, args, { ...execOptions, maxBuffer: 4 * maxSource, encoding: "buffer" });
    if (stdout.length < 1024) throw new Error("Speech encoding returned no audio.");
    return stdout;
  } finally { await fs.rm(filename, { force: true }); }
}

async function renderSpeech(text, { voice, rate = 188, tempo = 1, neuralTempo = tempo, radio = false, chime = false,
  voiceIndex = 0, onProvider, scratchDir, requireEdge = false } = {}) {
  const binaries = await tools();
  const unavailable = () => fail(501, "TTS_UNAVAILABLE", "No speech provider is available. Configure Edge TTS or OpenAI with ffmpeg.");
  if (!binaries) throw unavailable();
  const { ffmpeg, say, edge, openAI } = binaries;
  const captainProfile = EDGE_CAPTAINS[voiceIndex % EDGE_CAPTAINS.length];
  const options = { ffmpeg, radio, chime, scratchDir, openHz: captainProfile.openHz, closeHz: captainProfile.closeHz };
  const providers = [];
  const neural = voice && /^[\w-]+Neural$/.test(voice);
  if (edge && (!voice || neural)) {
    const edgeVoice = voice || (radio ? captainProfile.voice : "en-GB-SoniaNeural");
    const ratePct = (radio ? 2 : 5) + Math.round((rate - 188) * 100 / 188);
    const pitchArgs = radio && !voice ? [`--pitch=${captainProfile.pitch}`] : [];
    providers.push(["edge", "mp3", filename => withTextFile(text, input => exec(edge[0], [...edge.slice(1), "--voice", edgeVoice, "--file", input,
      `--rate=${ratePct < 0 ? "" : "+"}${ratePct}%`, ...pitchArgs, "--write-media", filename],
    { ...execOptions, timeout: 14000, env: edgeEnvironment() }), scratchDir)]);
  }
  if (openAI && (!voice || neural)) {
    const openAIVoice = radio ? OPENAI_VOICES[voiceIndex % OPENAI_VOICES.length] : "nova";
    providers.push(["openai", "mp3", filename => openAISpeech(text, { key: openAI, voice: openAIVoice, filename, rate, radio })]);
  }
  if (say) {
    const macVoice = voice && !neural ? voice : radio ? MAC_VOICES[voiceIndex % MAC_VOICES.length] : "Samantha";
    providers.push(["say", "aiff", filename => withTextFile(text, input =>
      exec(say, ["-v", macVoice, "-r", String(rate), "-o", filename, "-f", input], execOptions), scratchDir)]);
  }
  for (const [provider, format, source] of providers) {
    if (requireEdge && provider !== "edge") continue;
    try {
      const bytes = await renderSource(source, format, { ...options, tempo: provider === "say" ? tempo : neuralTempo });
      onProvider?.(provider);
      return bytes;
    } catch {}
  }
  throw unavailable();
}

function speechInput(input) {
  const { text, role = "adjutant", shipId = "" } = input || {};
  const clean = cleanText(text);
  if (!clean || clean.length > 800 || !["adjutant", "captain"].includes(role) ||
      typeof shipId !== "string" || shipId.length > 128)
    throw fail(400, "TTS_INPUT", "Use 1–800 characters of text and role adjutant or captain.");
  return { text: clean, role, shipId };
}

let active = 0;
async function synthesizeSpeech(input) {
  const { text, role, shipId } = speechInput(input);
  if (active >= 2) throw fail(429, "TTS_BUSY", "The speech channel is busy; try again or use browser speech.");
  active++;
  try {
    if (role === "adjutant") return await renderSpeech(text);
    const hash = createHash("sha256").update(shipId).digest();
    return await renderSpeech(text, { voiceIndex: hash.readUInt16BE(0),
      rate: 182 + hash[2] % 19, speed: .98 + hash[3] % 5 * .01, radio: true });
  } finally { active--; }
}

module.exports = { cleanText, renderSpeech, speechInput, synthesizeSpeech, ttsAvailable: async () => !!await tools() };
