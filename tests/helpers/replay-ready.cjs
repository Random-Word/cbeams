"use strict";
const { setTimeout: delay } = require("node:timers/promises");
module.exports = async function replayReady(url, { timeoutMs = 60000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let replay;
  while (Date.now() < deadline) {
    const response = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
    if (!response.ok) throw new Error(`Replay status HTTP ${response.status}.`);
    replay = await response.json();
    if (replay.status === "ready") return replay;
    if (replay.status === "error") throw new Error(`Replay generation failed: ${replay.error}.`);
    await delay(Math.min(50, Math.max(0, deadline - Date.now())));
  }
  throw new Error(`Replay readiness exceeded ${timeoutMs}ms; last status: ${replay?.status ?? "unavailable"}.`);
};
