"use strict";
// Manual paired v17/v18 benchmark on the explicit world-growth fixture (not a CI test).
// Usage: node --expose-gc tests/spectral-paired-benchmark.cjs RULES [WINDOWS]
// Run one process per arm in ABBA order (17, 18, 18, 17); emits one JSON line per
// commander-floor window. Timings cover S.advance only; byte sizes are measured after.
// Pool/ray counts come from a harness wrapper around Physical.resolveReturns.
const path = require("node:path"), root = path.resolve(__dirname, "..");
const S = require(path.join(root, "system-model.js")), B = require(path.join(root, "system-battle.js"));
const Law = require(path.join(root, "spectral-law.js"));
const rulesVersion = Number(process.argv[2]), windows = Number(process.argv[3] || 6);
if (![17, 18, 19].includes(rulesVersion)) { console.error("usage: RULES must be 17, 18 or 19"); process.exit(2); }
(async () => {
  const w = await require(path.join(root, "tests/helpers/world-growth-fixture.cjs"))(S, B, { rulesVersion });
  const P = S.Physical, resolve = P.resolveReturns;
  let c = { evaluations: 0, pools: 0, spectralPools: 0, rays: 0 };
  P.resolveReturns = (...a) => { const r = resolve.apply(P, a); c.evaluations++; c.pools += r.length;
    for (const p of r) { c.rays += p.rays.length; if (p.bands) c.spectralPools++; } return r; };
  const reports = () => (w.pendingReports || []).length;
  for (let i = 0; i < windows && w.phase !== "complete"; i++) {
    const seconds = S.observe(w, "a").commandLimits.defaultDuration;
    c = { evaluations: 0, pools: 0, spectralPools: 0, rays: 0 };
    global.gc?.();
    const startTime = w.time, m0 = Law.readoutMeter(), cpu = process.cpuUsage(), t0 = performance.now();
    let peak = process.memoryUsage.rss(); const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 1000);
    await S.advance(w, seconds);
    clearInterval(timer);
    const wallMs = performance.now() - t0, used = process.cpuUsage(cpu), m1 = Law.readoutMeter();
    peak = Math.max(peak, process.memoryUsage.rss());
    const sides = Object.fromEntries(["a", "b"].map(side => {
      const o = S.observe(w, side);
      return [side, { alive: w.ships.filter(s => s.side === side && s.alive !== false).length,
        contacts: w.intel[side].contacts.length, banded: w.intel[side].contacts.filter(x => x.bands).length,
        observationBytes: Buffer.byteLength(JSON.stringify(o)) }];
    }));
    console.log(JSON.stringify({ rulesVersion: w.rulesVersion ?? 17, window: i + 1, startTime, endTime: w.time, mode: w.mode, phase: w.phase,
      wallMs: Math.round(wallMs), cpuMs: Math.round((used.user + used.system) / 1000), sampledPeakRSSMiB: Math.round(peak / 1048576),
      lifetimeMaxRSSMiB: Math.round(process.resourceUsage().maxRSS / 1024), heapMiB: Math.round(process.memoryUsage().heapUsed / 1048576),
      receiverWindowEvaluations: c.evaluations, pools: c.pools, rays: c.rays, spectralPools: c.spectralPools,
      bandReadouts: m1.bandReadouts - m0.bandReadouts, bandDraws: m1.bandDraws - m0.bandDraws,
      worldBytes: Buffer.byteLength(JSON.stringify(w)), sides }));
  }
})().catch(e => { console.error(e.stack); process.exit(1); });
