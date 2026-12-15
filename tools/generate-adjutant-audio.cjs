#!/usr/bin/env node
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const exec = promisify(require("node:child_process").execFile);
const { auditSpeechText, renderSpeech } = require("../adjutant-audio.cjs");
const { AUDIO_CLIPS } = require("../tutorial-scenario.js");

const lines = {
  "intro-deployment": "Ansible confirms receipt of mind state. Welcome to the fleet, Admiral. I am Adjutant. I stand relieved of command at the system boundary of Tau Ceti. Please confirm successful mind state transfer by reconstructing your planned and sealed fleet disposition.",
  "intro-planning": "Fleet disposition confirmed, Admiral. All hulls are live on the tactical plot. Awaiting your orders.",
  standby: "Adjutant online. Standing by.",
  ...Object.fromEntries(AUDIO_CLIPS.map(({ clipId, caption }) => [clipId, caption])),
};

function clipLimits(id) {
  if (id.startsWith("drill-") && id !== "drill-complete") return { maxSeconds: 40, maxBytes: 480000 };
  if (id === "tutorial-fit-deploy") return { maxSeconds: 24, maxBytes: 288000 };
  if (id === "intro-deployment") return { maxSeconds: 20, maxBytes: 240000 };
  return { maxSeconds: 14, maxBytes: 160000 };
}

async function fitOpenAISize(bytes, maxBytes, directory) {
  if (bytes.length < maxBytes) return bytes;
  const tempo = Math.ceil(1020 * bytes.length / maxBytes) / 1000;
  if (tempo > 1.24) throw new Error(`OpenAI returned ${bytes.length} bytes for a ${maxBytes}-byte clip; too long to fit without rushing.`);
  const source = path.join(directory, `.${randomUUID()}.mp3`);
  try {
    await fs.writeFile(source, bytes, { flag: "wx" });
    const { stdout } = await exec("ffmpeg", ["-v", "error", "-nostdin", "-i", source, "-af", `atempo=${tempo}`,
      "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "96k", "-f", "mp3", "pipe:1"],
    { timeout: 10000, encoding: "buffer", maxBuffer: 1024 * 1024 });
    console.log(`  Fitted ${bytes.length} bytes to ${stdout.length} at ${tempo}× tempo.`);
    return stdout;
  } finally { await fs.rm(source, { force: true }); }
}

async function main(args) {
  const { values: { voice = "marin", model: requestedModel,
    clip, check, force, "sync-hashes": syncHashes } } = require("node:util").parseArgs({ args,
    options: { voice: { type: "string" }, model: { type: "string" }, clip: { type: "string" },
      check: { type: "boolean" }, force: { type: "boolean" }, "sync-hashes": { type: "boolean" } } });
  if (clip && !Object.hasOwn(lines, clip)) throw new Error(`Unknown clip: ${clip}`);
  if (clip && syncHashes) throw new Error("Use either --clip or --sync-hashes.");
  const warnings = Object.entries(lines).flatMap(([id, text]) => auditSpeechText(text).map(warning => `${id}: ${warning}`));
  if (warnings.length) throw new Error(warnings.join("\n"));
  if (check) {
    console.log(`Checked ${Object.keys(lines).length} voice scripts.`);
    return;
  }
  const neural = voice.endsWith("Neural");
  const model = requestedModel ?? (neural ? "edge" : "gpt-audio-1.5");
  const openAI = model === "gpt-audio-1.5" || model === "gpt-4o-mini-tts";
  if (!syncHashes && !(neural ? model === "edge" : openAI))
    throw new Error("Choose --model gpt-audio-1.5 or gpt-4o-mini-tts with an OpenAI voice, or --model edge with a Neural voice.");
  const directory = path.resolve(__dirname, "../audio/adjutant");
  await fs.mkdir(directory, { recursive: true });
  const manifestPath = path.join(directory, "manifest.json");
  const manifest = await fs.readFile(manifestPath, "utf8").then(JSON.parse, error => {
    if (error.code !== "ENOENT" || syncHashes) throw error;
    return { version: 1, clips: {} };
  });
  async function writeManifest() {
    const staged = `${manifestPath}.${randomUUID()}`;
    try {
      await fs.writeFile(staged, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
      await fs.rename(staged, manifestPath);
    } finally { await fs.rm(staged, { force: true }); }
  }
  for (const [id, text] of Object.entries(lines)) {
    if (clip && id !== clip) continue;
    if (syncHashes) {
      const entry = manifest.clips[id];
      if (!entry) throw new Error(`Missing manifest entry: ${id}`);
      entry.sha256 = createHash("sha256").update(await fs.readFile(path.join(directory, entry.file))).digest("hex");
      continue;
    }
    const existing = manifest.clips[id];
    if (!clip && !force && existing?.text === text && existing.sha256 &&
        await fs.access(path.join(directory, existing.file)).then(() => true, () => false)) continue;
    const file = `${id}.mp3`, filename = path.join(directory, file);
    const { maxBytes } = clipLimits(id);
    let provider;
    const options = { voice, chime: true, scratchDir: directory,
      ...(openAI ? { requireOpenAI: true, openAIModel: model, tempo: 1, neuralTempo: 1,
        ...(id === "intro-deployment" && {
          pronunciation: "In both instances of 'mind state', leave a brief beat after 'mind' and stress 'state' so they are audibly two words. Sound 'Tau Ceti' as 'tow SEE-tie', with 'tow' rhyming with 'cow', and articulate the words separately.",
        }),
      } : {
        requireEdge: true, edgeTimeoutMs: 45000,
        ...(id === "intro-deployment" ? { tempo: 1.15, neuralTempo: 1.36 } :
        id === "tutorial-fit-deploy" ? { neuralTempo: 1.22 } :
        id === "drill-captains-ai-draft" ? { neuralTempo: 1.15 } : {}),
      }),
      onProvider: name => { provider = name; } };
    let bytes;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        bytes = await renderSpeech(text, options);
        if (openAI) bytes = await fitOpenAISize(bytes, maxBytes, directory);
        if (!bytes.length || bytes.length >= maxBytes) throw new Error(`unexpected size ${bytes.length}`);
        break;
      }
      catch (error) {
        if (attempt === 3 || error.code === "TTS_UNAVAILABLE") throw new Error(`${file}: ${error.message}`, { cause: error });
        console.warn(`${file}: retrying after attempt ${attempt}: ${error.message}`);
        await delay(attempt * 1000);
      }
    }
    const staged = path.join(directory, `.${randomUUID()}.mp3`);
    let durationSec;
    try {
      await fs.writeFile(staged, bytes, { flag: "wx" });
      const { stdout } = await exec("ffprobe", ["-v", "error", "-show_entries",
        "stream=codec_name,sample_rate,channels,bit_rate:format=duration", "-of", "json", staged], { timeout: 10000 });
      const probe = JSON.parse(stdout), [stream] = probe.streams;
      durationSec = Number(probe.format.duration);
      if (stream?.codec_name !== "mp3" || stream.sample_rate !== "44100" || stream.channels !== 1 ||
          stream.bit_rate !== "96000" || !Number.isFinite(durationSec) || durationSec < 1)
        throw new Error(`${file}: unexpected ffprobe result`);
      await fs.rename(staged, filename);
    } finally { await fs.rm(staged, { force: true }); }
    manifest.clips[id] = { file, text, durationSec, sha256: createHash("sha256").update(bytes).digest("hex") };
    await writeManifest();
    console.log(`${file}: ${bytes.length} bytes, ${durationSec.toFixed(6)} s (${provider})`);
    if (clip) return;
  }
  manifest.clips = Object.fromEntries(Object.keys(lines).map(id => [id, manifest.clips[id]]));
  await writeManifest();
}

if (require.main === module)
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { lines, clipLimits };
