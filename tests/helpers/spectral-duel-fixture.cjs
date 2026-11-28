"use strict";
// ordinary-spectral-readout@1 workload: an explicit two-hull duel forced into
// the tactical lane. rulesVersion is explicit so a default change cannot drift it.
const path = require("node:path"), crypto = require("node:crypto"), fs = require("node:fs");
const { spectralReadoutContract, bandReadoutMeasurement } = require("../../performance-contracts.cjs");

async function spectralDuel({ root = path.resolve(__dirname, "../.."), rulesVersion = 18 } = {}) {
  const S = require(path.join(root, "system-model.js")), B = require(path.join(root, "system-battle.js"));
  const Law = require(path.join(root, "spectral-law.js")), contract = spectralReadoutContract(), wl = contract.workload;
  const w = S.create(wl.seed, wl.relicSeed, { rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { ...wl.modulesPerHull };
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { x: 4e6 + i * 300, y: 0, vx: 0, vy: 0 });
    Object.assign(ship.systems.sensor, { mode: wl.sensorSources.mode, width: wl.sensorSources.widthRadians, active: true });
  }
  await B.enter(w, S, [w.ships.map(ship => ship.id)]);
  // Harness-only pool count: the property is read at each call site.
  const Physical = S.Physical, resolve = Physical.resolveReturns;
  let spectralPools = 0, spectralRays = 0;
  Physical.resolveReturns = (...args) => {
    const pools = resolve.apply(Physical, args);
    for (const pool of pools) if (pool.bands) { spectralPools++; spectralRays += pool.rays.length; }
    return pools;
  };
  const numericResolve = Physical.resolveRayScratch;
  if (numericResolve) Physical.resolveRayScratch = (...args) => {
    const pools = numericResolve.apply(Physical, args);
    for (const pool of pools) if (pool.bands) { spectralPools++; spectralRays += pool.rayCount; }
    return pools;
  };
  const meter = () => typeof Law.readoutMeter === "function" ? Law.readoutMeter() : null;
  const startTime = w.time, before = meter(), cpu = process.cpuUsage(), started = performance.now();
  try { await S.advance(w, wl.durationSeconds); } finally {
    Physical.resolveReturns = resolve;
    if (numericResolve) Physical.resolveRayScratch = numericResolve;
  }
  const wallMs = performance.now() - started, used = process.cpuUsage(cpu), counts = bandReadoutMeasurement(before, meter());
  const known = counts.coverage === "complete";
  const metrics = {
    bandDrawsPerReadout: known && counts.bandReadouts > 0 ? counts.bandDraws / counts.bandReadouts : undefined,
    readoutsPerSpectralPool: known && spectralPools > 0 ? counts.bandReadouts / spectralPools : undefined,
  };
  const build = crypto.createHash("sha256");
  for (const file of ["spectral-law.js", "module-physics.js", "system-model.js", "combat-model.js", "system-battle.js"])
    build.update(file).update(fs.readFileSync(path.join(root, file)));
  return {
    workload: wl,
    identity: { build: build.digest("hex"), policy: `spectral-law:${Law.LAW?.id ?? "none"}@${Law.LAW?.version ?? 0}`,
      worker: "ordinary-main-isolate" },
    coverage: { status: w.time - startTime === wl.durationSeconds ? "complete" : "incomplete",
      counters: known ? "complete" : "unknown", quality: "complete", rulesVersion: w.rulesVersion ?? 17,
      actualSimulatedSeconds: w.time - startTime },
    metrics, metricCoverage: Object.fromEntries(Object.keys(metrics).map(name =>
      [name, Number.isFinite(metrics[name]) ? "complete" : "unknown"])),
    quality: {
      acceptedHorizon: w.time - startTime === wl.durationSeconds && w.phase === "planning",
      tacticalLane: w.mode === "tactical",
      bandReadoutsObserved: known && counts.bandReadouts > 0,
      spectralEvidenceDelivered: ["a", "b"].every(side => w.intel[side].contacts.some(c => c.bands)),
    },
    counters: { bandReadouts: counts.bandReadouts, bandDraws: counts.bandDraws, spectralPools, spectralRays,
      scope: "measured-advance-only; isolate meter plus harness pool wrapper" },
    timing: { wallMs, cpuMs: (used.user + used.system) / 1000, scope: "advance only; informative, not a contract limit" },
  };
}
module.exports = { spectralDuel };
