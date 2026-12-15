#!/usr/bin/env node
"use strict";
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { promisify, parseArgs } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const { wordErrorRate } = require("../speech-wer.cjs");

const directory = path.resolve(__dirname, "../audio/adjutant");
const modelName = "ggml-base.en.bin";
const cachePath = path.join(directory, "stt-verified.json");
const maxWER = 0.12;

async function findFile(candidates, mode) {
  for (const candidate of candidates.filter(Boolean)) {
    try { await fs.access(candidate, mode); return candidate; } catch {}
  }
}

async function findWhisper() {
  const bin = await findFile([process.env.CBEAMS_WHISPER_BIN, "/opt/homebrew/bin/whisper-cli", "/usr/local/bin/whisper-cli",
    ...(process.env.PATH || "").split(path.delimiter).filter(Boolean).map(dir => path.join(dir, "whisper-cli"))], constants.X_OK);
  const model = await findFile([process.env.CBEAMS_WHISPER_MODEL,
    path.join(os.homedir(), ".local/share/cbeams/whisper", modelName)], constants.R_OK);
  if (!bin || !model)
    throw new Error("Audio or caption changed, or a full STT check was requested. Install whisper.cpp (`brew install whisper-cpp`) and ffmpeg, download ggml-base.en.bin to ~/.local/share/cbeams/whisper/ (or set CBEAMS_WHISPER_BIN and CBEAMS_WHISPER_MODEL), then re-run `node tools/verify-adjutant-audio-stt.cjs --write-cache`.");
  return { bin, model };
}

async function transcribe(filename, { bin, model }) {
  const wav = path.join(directory, `.stt-${randomUUID()}.wav`);
  try {
    await exec("ffmpeg", ["-v", "error", "-nostdin", "-i", filename, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav],
      { timeout: 15000 });
    // Let Whisper use timestamps to carry sentences across its audio windows.
    const { stdout } = await exec(bin, ["-m", model, "-f", wav], { timeout: 60000 });
    return stdout.replace(/^\[\d{2}:\d{2}:\d{2}\.\d{3} --> \d{2}:\d{2}:\d{2}\.\d{3}\]/gmu, "")
      .trim().replace(/\s+/gu, " ");
  } finally { await fs.rm(wav, { force: true }); }
}

async function verify({ all = process.env.CBEAMS_STT_ALL === "1", writeCache = false } = {}) {
  const { clips } = JSON.parse(await fs.readFile(path.join(directory, "manifest.json"), "utf8"));
  const prior = await fs.readFile(cachePath, "utf8").then(JSON.parse, error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const cache = { version: 1, model: modelName, clips: {} };
  let whisper;
  const results = [];
  for (const [id, { file, text }] of Object.entries(clips)) {
    const filename = path.join(directory, file);
    const sha256 = createHash("sha256").update(await fs.readFile(filename)).digest("hex");
    const entry = prior?.version === cache.version && prior.model === cache.model ? prior.clips?.[id] : null;
    const cached = !all && entry?.sha256 === sha256 && entry.text === text && typeof entry.transcript === "string";
    if (!cached) whisper ??= await findWhisper();
    const transcript = cached ? entry.transcript : await transcribe(filename, whisper);
    const wer = wordErrorRate(text, transcript);
    const pass = wer <= maxWER && (!cached || entry.wer === wer);
    const result = { sha256, text, transcript, wer };
    if (pass) cache.clips[id] = result;
    results.push({ id, cached, pass, ...result });
  }
  if (writeCache) await fs.writeFile(cachePath, JSON.stringify(cache, null, 2) + "\n");
  return results;
}

async function main(args) {
  const { values } = parseArgs({ args, options: { all: { type: "boolean" }, "write-cache": { type: "boolean" } } });
  const results = await verify({ all: values.all || process.env.CBEAMS_STT_ALL === "1", writeCache: values["write-cache"] });
  for (const { id, wer, transcript, pass, cached, text } of results) {
    console.log(`${id}: ${pass ? "PASS" : "FAIL"} ${(100 * wer).toFixed(2)}% WER${cached ? " (cached)" : ""} · ${transcript}`);
    if (!pass) console.error(`  Expected: ${text}`);
  }
  if (results.some(({ pass }) => !pass)) process.exitCode = 1;
}

if (require.main === module)
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { wordErrorRate, verify, maxWER };
