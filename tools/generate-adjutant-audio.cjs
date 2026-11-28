#!/usr/bin/env node
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const { renderSpeech } = require("../adjutant-audio.cjs");
const { MILESTONES, COMPLETE } = require("../tutorial-scenario.js");

const lines = {
  "intro-deployment": "Ansible confirms receipt of mind state. Welcome to the fleet, Admiral. I am Adjutant. I stand relieved of command at the system boundary of Tau Ceti. Please confirm successful mind state transfer by reconstructing your planned and sealed fleet disposition.",
  "intro-planning": "Fleet disposition confirmed, Admiral. All hulls are live on the tactical plot. Awaiting your orders.",
  standby: "Adjutant online. Standing by.",
  ...Object.fromEntries([...MILESTONES, COMPLETE].map(({ clipId, caption }) => [clipId, caption])),
};

async function main(args) {
  if (args.length && (args.length !== 2 || args[0] !== "--voice" || !args[1]))
    throw new Error("Usage: node tools/generate-adjutant-audio.cjs [--voice en-GB-SoniaNeural|Samantha]");
  const directory = path.resolve(__dirname, "../audio/adjutant");
  await fs.mkdir(directory, { recursive: true });
  const manifest = { version: 1, clips: {} };
  for (const [id, text] of Object.entries(lines)) {
    const file = `${id}.mp3`, filename = path.join(directory, file);
    let provider;
    const bytes = await renderSpeech(text, { voice: args[1] || "en-GB-SoniaNeural", chime: true,
      scratchDir: directory, requireEdge: !args[1] || args[1] === "en-GB-SoniaNeural",
      ...(id === "intro-deployment" ? { tempo: 1.15, neuralTempo: 1.36 } : {}),
      onProvider: name => { provider = name; } });
    if (!bytes.length || bytes.length >= 160000) throw new Error(`${file}: unexpected size ${bytes.length}`);
    await fs.writeFile(filename, bytes);
    const { stdout } = await exec("ffprobe", ["-v", "error", "-show_entries",
      "stream=codec_name,sample_rate,channels,bit_rate:format=duration", "-of", "json", filename], { timeout: 10000 });
    const probe = JSON.parse(stdout), [stream] = probe.streams;
    const durationSec = Number(probe.format.duration);
    if (stream?.codec_name !== "mp3" || stream.sample_rate !== "44100" || stream.channels !== 1 ||
        stream.bit_rate !== "96000" || !Number.isFinite(durationSec) || durationSec < 1)
      throw new Error(`${file}: unexpected ffprobe result`);
    manifest.clips[id] = { file, text, durationSec };
    console.log(`${file}: ${bytes.length} bytes, ${durationSec.toFixed(6)} s (${provider})`);
  }
  await fs.writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}

main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
