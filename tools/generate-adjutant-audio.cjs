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
  const { values: { voice = "en-GB-SoniaNeural", clip } } = require("node:util").parseArgs({ args,
    options: { voice: { type: "string" }, clip: { type: "string" } } });
  if (clip && !Object.hasOwn(lines, clip)) throw new Error(`Unknown clip: ${clip}`);
  const directory = path.resolve(__dirname, "../audio/adjutant");
  await fs.mkdir(directory, { recursive: true });
  const manifestPath = path.join(directory, "manifest.json");
  const manifest = clip ? JSON.parse(await fs.readFile(manifestPath, "utf8")) : { version: 1, clips: {} };
  for (const [id, text] of Object.entries(lines)) {
    if (clip && id !== clip) continue;
    const file = `${id}.mp3`, filename = path.join(directory, file);
    let provider;
    const bytes = await renderSpeech(text, { voice, chime: true,
      scratchDir: directory, requireEdge: voice === "en-GB-SoniaNeural",
      ...(id === "intro-deployment" ? { tempo: 1.15, neuralTempo: 1.36 } :
        id === "tutorial-fit-deploy" ? { neuralTempo: 1.55 } : {}),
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
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
}

main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
