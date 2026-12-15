"use strict";
// Physics owns a separate heap: a fatal V8 exit must not take its supervisor
// and the original players' offline closeout path with it.
async function main({ dir, logDir, port, requireCaptainOrders = false, patternWorkshop = false, options }, runtime = {}) {
  const path = require("node:path"), { lock } = require("./durable-store.cjs");
  const release = await lock(path.join(dir, "host-lock"));
  let composition, server, gate;
  try {
    const officers = require("./skirmish-officers.cjs");
    const env = runtime.env || process.env;
    composition = officers.testCaptainsDisabled(env, options?.disableDefaultCaptains) ? { configuration: null } :
      runtime.factories && env.CBEAMS_OFFICERS ? officers.compose(env, runtime.factories, { logDir }) :
        await officers.composeDefaultCaptains({ env, logDir, ...(runtime.factories ? { factories: runtime.factories } : {}) });
    if (composition.reason) console.warn(`Captain providers unavailable: ${composition.reason}`);
    const patterns = runtime.patterns || (patternWorkshop ? await require("./skirmish-patterns.cjs").hostProfiles(dir) : undefined);
    server = (runtime.createGameServer || require("./game-server.cjs").createGameServer)({
      ...(composition.captainStrategy ? { captainStrategy: composition.captainStrategy,
        captainTimeoutMs: composition.captainTimeoutMs, ownsCaptainStrategy: false } : {}),
      logDir, ...(patterns ? { patterns } : {}),
      aiOpponent: { enabled: false }, backgroundResolution: true, liveReplay: { combatSummary: true },
      truthLedger: process.env.CBEAMS_TRUTH_LEDGER !== "0" && {
        sampleSeconds: Number(process.env.CBEAMS_TRUTH_SAMPLE_SECONDS || 10) },
      runtimeCache: { acceptedBoundaryInterval: 5 }, planningCheckpoints: { interval: 5, keep: "all" } });
    if (requireCaptainOrders) gate = await require("./skirmish-captain-gate.cjs").install(server, { dir, logDir });
  } catch (error) {
    try { await server?.shutdown({ timeoutMs: 300000 }); }
    finally { try { await composition?.captainStrategy?.close?.(); } finally { await release(); } }
    throw error;
  }
  let closing;
  const close = () => closing ||= (async () => {
    try { try { await gate?.close(); } finally { await server.shutdown({ timeoutMs: 300000 }); } }
    finally { try { await composition.captainStrategy?.close?.(); }
      finally { try { await release(); } finally { process.disconnect?.(); } } }
  })();
  process.once("disconnect", () => close().catch(() => { process.exitCode = 1; }));
  process.once("SIGTERM", () => close().catch(() => { process.exitCode = 1; }));
  process.once("SIGINT", () => close().catch(() => { process.exitCode = 1; }));
  process.on("message", message => {
    if (message?.action === "close") close().catch(() => { process.exitCode = 1; });
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
    process.send({ action: "ready", port: server.address().port, officers: composition.configuration });
  } catch (error) {
    process.send?.({ action: "failed", code: error.code || "SKIRMISH_HOST_START" });
    await close();
  }
}
if (require.main === module && process.send) process.once("message", message => {
  if (message?.action !== "start") return;
  main(message).catch(error => {
    process.send?.({ action: "failed", code: error.code || "SKIRMISH_HOST_START" });
    process.exitCode = 1; process.disconnect?.();
  });
});
module.exports = { main, composeOfficers: require("./skirmish-officers.cjs").compose };
