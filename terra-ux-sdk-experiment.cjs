"use strict";
const path = require("node:path");
const { runIndependentMatches } = require("./system-experiment-run.cjs");
const { createUIPlayer } = require("./terra-ux-sdk-player.cjs");
const { atomicJSON, readJSON } = require("./durable-store.cjs");

async function runUIExperiment({ matchId, players, outputFile }, injected = {}) {
  if (!matchId || !players?.a || !players?.b) throw new Error("One match with both own SDK player configurations is required.");
  const runtimes = {}, credentials = {};
  for (const side of ["a", "b"]) {
    credentials[side] = await readJSON(players[side].playerFile);
    if (credentials[side].matchId !== matchId || credentials[side].side !== side ||
        side === "b" && credentials.a.token === credentials.b.token)
      throw new Error("Each original runtime requires its own distinct credential for this match.");
  }
  const reports = [];
  let stopping;
  const stop = () => stopping ||= Promise.allSettled(Object.values(runtimes).map(runtime => runtime.close()));
  injected.signal?.addEventListener("abort", stop, { once: true });
  const report = async value => {
    reports.push(value); if (reports.length > 128) reports.shift();
    if (outputFile) await atomicJSON(outputFile, { reports });
    await injected.report?.(value);
  };
  const readStatus = async (game, side) => {
    const bridge = require(path.join(path.resolve(players[side].sourceRoot), "system-player-run.cjs"));
    let proof;
    try { proof = await bridge.status({ playerFile: players[side].playerFile }); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    return { state: proof?.gameplayStopped ? "stopped" : runtimes[side]?.state.phase === "playing" ? "playing" : "stopped",
      debriefStatus: proof?.debriefStatus || "pending", terminalReason: proof?.closeout.terminalReason || null,
      reflectionHash: proof?.reflectionHash || null };
  };
  try {
    for (const side of ["a", "b"]) {
      if (injected.signal?.aborted) throw Object.assign(new Error("Experiment host cancelled."), { code: "CAPTAIN_ABORTED" });
      runtimes[side] = await createUIPlayer(players[side], injected.players?.[side]);
    }
    return await runIndependentMatches([{ matchId }], {
      runPlayer: async (game, side) => {
        try { return await runtimes[side].run(); }
        catch (error) {
          if (!/^(CAPTAIN_|PLAYER_|STORE_)/.test(error.code || "")) throw error;
          await report({ type: "player-runtime-stopped", matchId, side, code: error.code });
          return null;
        }
      },
      readStatus,
      stopPlayer: (game, side) => runtimes[side].stop("opponent_stopped"),
      finishAbandoned: async (game, side) => {
        // Prepare the original own proof only. Missing native context or budget is never replaced with a reflection.
        await runtimes[side].prepare();
      },
      report,
    });
  } finally {
    injected.signal?.removeEventListener("abort", stop);
    await stopping;
    const closed = await Promise.allSettled(Object.values(runtimes).map(runtime => runtime.close()));
    const failure = closed.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}
if (require.main === module) (async () => {
  const config = await readJSON(path.resolve(process.argv[2]));
  const controller = new AbortController(), stop = () => controller.abort();
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  let result;
  try { result = await runUIExperiment(config, { signal: controller.signal }); }
  finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
  console.log(JSON.stringify(result.map(game => ({
    matchId: game.matchId, lifecycleComplete: game.lifecycleComplete, stopFailures: game.stopFailures,
  }))));
})().catch(error => {
  console.error(JSON.stringify({ code: error.code || "UI_EXPERIMENT_FAILED" })); process.exitCode = 1;
});
module.exports = { runUIExperiment };
