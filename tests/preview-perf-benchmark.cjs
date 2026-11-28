"use strict";
// node tests/preview-perf-benchmark.cjs [path/to/baseline-system-model.js]
// PREVIEW_PERF_HORIZON changes both the formation timeout and projection horizon.
const fs = require("node:fs"), Module = require("node:module"), crypto = require("node:crypto");
const filename = require.resolve("../system-model.js");
let S = require(filename);
if (process.argv[2]) {
  const m = new Module(filename, module); m.filename = filename; m.paths = module.paths;
  m._compile(fs.readFileSync(process.argv[2], "utf8"), filename); S = m.exports;
}
const { w, command, horizon } = require("./fixtures/preview-perf.cjs")(S,
  { horizon: Number(process.env.PREVIEW_PERF_HORIZON || 600) });
const digest = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const before = digest(w), measurements = {};
async function main() {
  for (const [name, run] of Object.entries({
    validate: () => S.validateSubmission(w, "a", command),
    preview: () => S.preview(w, "a", command, { horizon }),
    ...(S.previewAsync ? {
      validateAsync: () => S.validateSubmissionAsync(w, "a", command),
      previewAsync: () => S.previewAsync(w, "a", command, { horizon }),
    } : {}),
  })) {
    let tick = performance.now(), maxTimerGapMs = 0, timerTicks = 0;
    const timer = setInterval(() => {
      const now = performance.now(); maxTimerGapMs = Math.max(maxTimerGapMs, now - tick);
      timerTicks++; tick = now;
    }, 10);
    const cpu = process.cpuUsage(), start = performance.now();
    try {
      const result = await run(), elapsed = performance.now() - start;
      const used = process.cpuUsage(cpu);
      measurements[name] = { ms: elapsed, cpuMs: (used.user + used.system) / 1000, sha256: digest(result),
        timerTicks, maxTimerGapMs: timerTicks ? maxTimerGapMs : null };
    } finally { clearInterval(timer); }
  }
  require("node:assert/strict").equal(digest(w), before);
  console.log(JSON.stringify({ workload: "seven-hull-frozen-guidance@1", contactsPerReceiver: 32,
    aliasChainLength: 48, horizon, processPeakRSSKiB: process.resourceUsage().maxRSS, measurements }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
