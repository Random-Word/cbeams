"use strict";
// Controlled, non-CI ABBA measurement. Each arm has a fresh process and build.
const fs = require("node:fs/promises"), path = require("node:path"), { fork } = require("node:child_process");
const { fixture } = require("./live-replay-fixture.cjs");
async function arm(options) {
  const f = await fixture({ directory: options.directory, capture: options.capture, tactical: true,
    fleet: "six-hull", cadence: "extended-tactical" });
  const turns = [], startedAt = new Date().toISOString();
  let peakRssBytes = process.memoryUsage().rss;
  const sample = setInterval(() => { peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss); }, 1000);
  try {
    for (let n = 0; n < options.turns; n++) turns.push(await f.turn(n, 120));
    const finished = await f.finish();
    let replay = null;
    if (options.capture) {
      replay = JSON.parse(await fs.readFile(path.join(options.directory, "replays", f.saved.id, finished.key, "index.json")));
      if (replay.capture?.mode !== "live" || !replay.capture.complete || replay.duration !== f.world.time)
        throw new Error("Benchmark lacks a complete accepted live replay.");
    }
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);
    const result = { capture: options.capture, startedAt, turns,
      resolutionMs: turns.reduce((sum, turn) => sum + turn.elapsedMs, 0), peakRssBytes,
      rssScope: "whole process including capture worker; 1 Hz plus endpoint",
      availableMs: options.capture ? finished.availableMs : null, matchId: f.saved.id, cacheKey: finished.key,
      buildId: f.saved.buildId, node: process.version,
      capturedFrames: replay?.frames ?? null, compressedBytes: replay?.compressedBytes ?? null };
    await f.live.close();
    return result;
  } finally { clearInterval(sample); }
}
async function run({ directory = path.resolve(".test-work/live-capture/benchmark"), turns = 8 } = {}) {
  await fs.mkdir(directory, { recursive: true });
  const arms = [];
  for (const [index, capture] of [true, false, false, true].entries()) {
    const result = await new Promise((resolve, reject) => {
      const child = fork(__filename, [], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
      let output;
      child.on("message", value => { output = value; });
      child.once("error", reject);
      child.once("close", code => code || !output ? reject(new Error("Benchmark arm failed")) : resolve(output));
      child.send({ directory: path.join(directory, String(index)), turns, capture });
    });
    arms.push(result);
    await fs.writeFile(path.join(directory, "arms.json"), JSON.stringify(arms, null, 2));
  }
  const mean = (capture, field) => arms.filter(arm => arm.capture === capture).reduce((sum, arm) => sum + arm[field], 0) / 2;
  const result = { fixture: "explicit-six-hull-active-sensors-no-fire@1", order: "on/off/off/on", turnsPerArm: turns,
    simulatedSecondsPerArm: arms.map(arm => arm.turns.at(-1).time - 1),
    meanResolutionMs: { on: mean(true, "resolutionMs"), off: mean(false, "resolutionMs") },
    addedResolutionPercent: 100 * (mean(true, "resolutionMs") / mean(false, "resolutionMs") - 1),
    meanPeakRssBytes: { on: mean(true, "peakRssBytes"), off: mean(false, "peakRssBytes") },
    stateHashesIdentical: arms.every(arm => arm.turns.every((turn, n) => turn.stateHash === arms[0].turns[n].stateHash)),
    livePublicationMs: arms.filter(arm => arm.capture).map(arm => arm.availableMs), arms };
  await fs.writeFile(path.join(directory, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, arms: undefined }, null, 2));
}
if (require.main === module) {
  if (process.send) process.once("message", options => arm(options).then(result => process.send(result, () => process.disconnect()),
    error => { console.error(error); process.exitCode = 1; process.disconnect(); }));
  else run({ turns: Number(process.argv[2] || 8), directory: path.resolve(process.argv[3] || ".test-work/live-capture/benchmark") })
    .catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = { run, arm };
