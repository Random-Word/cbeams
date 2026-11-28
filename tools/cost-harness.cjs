#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { fork, execFileSync, execFile } = require("node:child_process");
const ROOT = path.resolve(__dirname, "..");
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function save(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".candidate", JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(file + ".candidate", file);
}
function identity() {
  const git = args => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
  const files = Object.fromEntries(fs.readdirSync(ROOT).filter(name => /\.(js|cjs)$/.test(name))
    .sort().map(name => [name, sha(fs.readFileSync(path.join(ROOT, name)))]));
  const harnessFiles = Object.fromEntries(fs.readdirSync(__dirname).filter(name => /^cost-.*\.cjs$/.test(name))
    .sort().map(name => [name, sha(fs.readFileSync(path.join(__dirname, name)))]));
  return { commit: git(["rev-parse", "HEAD"]), branch: git(["branch", "--show-current"]),
    dirty: !!git(["status", "--porcelain"]), engineSourceHash: sha(JSON.stringify(files)),
    harnessSourceHash: sha(JSON.stringify(harnessFiles)), files, harnessFiles };
}
function sum(rows, select) {
  const values = rows.map(select);
  return values.length && values.every(value => Number.isFinite(value)) ?
    values.reduce((a, b) => a + b, 0) : null;
}
function summarize(job) {
  const rows = job.windows ?? [], seconds = sum(rows, row => row.duration);
  const metrics = {}, keys = Object.keys(rows[0]?.metrics ?? {});
  for (const key of keys) {
    const values = rows.map(row => row.metrics[key]);
    const total = sum(rows, row => row.metrics[key]);
    metrics[key] = /Peak/.test(key) ? values.every(Number.isFinite) ? Math.max(...values) : null :
      total === null ? null : total / (seconds || NaN);
    if (!Number.isFinite(metrics[key])) metrics[key] = null;
  }
  const counterKeys = require("./cost-instrumentation.cjs").categories;
  return { id: job.id, fixture: job.fixture, status: job.status, seconds,
    from: rows[0]?.from ?? null, to: rows.at(-1)?.to ?? null,
    restartMode: /^relic-late@/.test(job.id) ? "accepted-save-late" :
      /^relic-combat@/.test(job.id) ? "accepted-save-combat" : "continuous",
    portableLogHash: job.portableLogHash ?? null, perSimSecondAndPeaks: metrics,
    profile: job.profile && typeof job.profile === "object" ? job.profile : null, parity: job.parity ?? null,
    configuration: { counters: job.counters ?? null, allocation: job.allocation ?? null,
      allocationInterval: job.allocationInterval ?? null },
    counterRates: Object.fromEntries(counterKeys.map(key => {
      const total = sum(rows, row => row.counters?.counts[key]);
      return [key, total === null ? null : total / seconds];
    })) };
}
function compare(a, b) {
  const rowsA = a.summaries ?? (a.jobs ?? []).map(summarize);
  const rowsB = b.summaries ?? (b.jobs ?? []).map(summarize);
  return rowsA.flatMap(first => {
    const second = rowsB.find(row => row.id === first.id);
    if (!second) return [];
    const ratio = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x !== 0 ? y / x : null;
    return [{ id: first.id, coverageMatches: first.from === second.from && first.to === second.to,
      fixtureMatches: JSON.stringify(first.fixture) === JSON.stringify(second.fixture),
      commandsMatch: !!first.portableLogHash && first.portableLogHash === second.portableLogHash,
      configurationMatches: JSON.stringify(first.configuration) === JSON.stringify(second.configuration),
      observationsMatch: a.jobs?.find(job => job.id === first.id)?.observationHashes &&
        b.jobs?.find(job => job.id === first.id)?.observationHashes ?
        JSON.stringify(a.jobs.find(job => job.id === first.id).observationHashes) ===
          JSON.stringify(b.jobs.find(job => job.id === first.id).observationHashes) : null,
      ratios: Object.fromEntries(Object.entries(first.perSimSecondAndPeaks).map(([key, value]) =>
        [key, ratio(value, second.perSimSecondAndPeaks[key])])),
      counterRatios: Object.fromEntries(Object.entries(first.counterRates).map(([key, value]) =>
        [key, ratio(value, second.counterRates[key])])) }];
  });
}
function fit(points, degree) {
  if (points.length < 3 || points.some(p => !Number.isFinite(p.y))) return null;
  let xx = 0, xz = 0, zz = 0, xy = 0, zy = 0;
  for (const { n, y } of points) {
    xx += n * n; xz += n ** 3; zz += n ** 4; xy += n * y; zy += n * n * y;
  }
  const det = xx * zz - xz * xz;
  if (!det) return null;
  const a = (xy * zz - zy * xz) / det, b = (zy * xx - xy * xz) / det;
  const sorted = [...points].sort((a, b) => a.n - b.n), first = sorted[0], last = sorted.at(-1);
  const exponent = first.y > 0 && last.y > 0 ? Math.log(last.y / first.y) / Math.log(last.n / first.n) : null;
  const residualRMS = Math.sqrt(points.reduce((sum, p) => sum + (p.y - a * p.n - b * p.n ** 2) ** 2, 0) / points.length);
  return { linearCoefficient: a, quadraticCoefficient: b, residualRMS, endpointExponent: exponent,
    lawfulDegree: degree, flag: exponent !== null && exponent > degree + 0.35 ?
      "above-law-diagnostic" : "no-superlaw-signal", points };
}
function scaling(summaries) {
  const output = [];
  for (const shape of ["clustered", "dispersed"]) {
    const rows = summaries.filter(row => row.fixture?.shape === shape && row.status === "complete");
    const metrics = Object.keys(rows[0]?.perSimSecondAndPeaks ?? {});
    for (const key of [...metrics, ...Object.keys(rows[0]?.counterRates ?? {})]) {
      const points = rows.map(row => ({ n: row.fixture.totalHulls,
        y: row.perSimSecondAndPeaks[key] ?? row.counterRates[key] }));
      const degree = /association|lightCone|history|report|wall|cpu|gc|allocated|Peak/.test(key) ? 2 : 1;
      output.push({ shape, metric: key, fit: fit(points, degree),
        warning: /json|clone|freeze|Hash|allocated/i.test(key) ?
          "Steady 20 Hz encodings/allocations should approach zero; this whole-window measurement also includes boundary work." : null });
    }
  }
  return output;
}
// Interrupts make tactical windows irregular, so soak rows are aggregated by start time.
function soakBins(windows = [], width = 150) {
  const bins = new Map();
  for (const row of windows) {
    const start = Math.floor(row.from / width) * width;
    if (!bins.has(start)) bins.set(start, []);
    bins.get(start).push(row);
  }
  return [...bins].map(([start, rows]) => {
    const seconds = sum(rows, row => row.duration);
    const rate = key => { const total = sum(rows, row => row.metrics[key]); return total === null ? null : total / seconds; };
    const peak = key => rows.every(row => Number.isFinite(row.metrics[key])) ?
      Math.max(...rows.map(row => row.metrics[key])) : null;
    return { binStart: start, from: rows[0].from, to: rows.at(-1).to, windows: rows.length, simSeconds: seconds,
      tacticalWindows: rows.filter(row => row.mode === "tactical").length,
      perSimSecond: { wallMs: rate("wallMs"), cpuMs: rate("cpuMs"), gcMs: rate("gcMs"),
        allocatedBytesEstimate: rate("allocatedBytesEstimate") },
      sampledPeakHeapBytes: peak("sampledPeakHeapBytes"), sampledPeakRSSBytes: peak("sampledPeakRSSBytes"),
      lastCapacity: rows.at(-1).capacity ?? null };
  });
}
function markdown(report) {
  const out = [`# Ordinary engine cost: ${report.suite}`, "",
    `Build: ${report.source.commit} (${report.source.branch}); Node ${report.hardware.node}.`,
    "", "| Job | Status | Window s | Wall ms/s | CPU ms/s | Alloc MiB/s (estimate) | GC ms/s | Peak RSS MiB* |",
    "|---|---|---:|---:|---:|---:|---:|---:|"];
  const number = value => Number.isFinite(value) ? value.toFixed(2) : "unknown";
  for (const row of report.summaries) {
    const m = row.perSimSecondAndPeaks;
    out.push(`| ${row.id} | ${row.status} | ${row.from ?? "?"}–${row.to ?? "?"} | ${number(m.wallMs)} | ${number(m.cpuMs)} | ${number(m.allocatedBytesEstimate == null ? null : m.allocatedBytesEstimate / 1048576)} | ${number(m.gcMs)} | ${number(m.sampledPeakRSSBytes == null ? null : m.sampledPeakRSSBytes / 1048576)} |`);
  }
  if (report.suite === "age") {
    out.push("", "## Actual continuous age windows", "",
      "| From s | To s | Wall ms/s | CPU ms/s | Alloc MiB/s (estimate) | Heap MiB* | RSS MiB* |",
      "|---:|---:|---:|---:|---:|---:|---:|");
    for (const row of report.jobs[0]?.windows ?? []) {
      const m = row.perSimSecond, p = row.metrics;
      out.push(`| ${row.from} | ${row.to} | ${number(m.wallMs)} | ${number(m.cpuMs)} | ${number(m.allocatedBytesEstimate == null ? null : m.allocatedBytesEstimate / 1048576)} | ${number(p.sampledPeakHeapBytes / 1048576)} | ${number(p.sampledPeakRSSBytes / 1048576)} |`);
    }
    out.push("", "Requested ages: " + (report.ageWindows ?? []).map(row => `${row.requestedStart}s: ${row.status}`).join("; ") + ".");
  }
  if (report.suite === "soak") {
    out.push("", `## Engaged soak (${report.jobs[0]?.fixture?.version ?? "unknown fixture"}), 150 s bins of actual windows`, "",
      "| From s | To s | Windows (tactical) | Wall ms/s | CPU ms/s | GC ms/s | Alloc MiB/s (estimate) | Heap MiB* | RSS MiB* | Hulls | Contacts |",
      "|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    for (const row of report.soakBins ?? []) {
      const m = row.perSimSecond;
      out.push(`| ${number(row.from)} | ${number(row.to)} | ${row.windows} (${row.tacticalWindows}) | ${number(m.wallMs)} | ${number(m.cpuMs)} | ${number(m.gcMs)} | ${number(m.allocatedBytesEstimate == null ? null : m.allocatedBytesEstimate / 1048576)} | ${number(row.sampledPeakHeapBytes / 1048576)} | ${number(row.sampledPeakRSSBytes / 1048576)} | ${row.lastCapacity?.hulls ?? "?"} | ${row.lastCapacity?.contacts ?? "?"} |`);
    }
    const job = report.jobs[0];
    out.push("", `Reached ${number(job?.windows?.at(-1)?.to)} s of requested ${job?.until} s; status ${job?.status}${job?.stop ? ` (${typeof job.stop === "string" ? job.stop : JSON.stringify(job.stop)})` : ""}.`);
  }
  out.push("", "*RSS/heap window peaks are sampled, lower bounds; process-lifetime RSS high-water is also retained in JSON.",
    "Allocation is a statistical V8 sampling estimate including collected objects, not a retained-heap delta.",
    "Windows include command validation, physics and both private observations; no HTTP, persistence, replay or providers.",
    "Incomplete windows are never normalized as completed simulation. Fits are diagnostics, not acceptance gates.", "",
    "## Instrumentation parity / overhead", "", "```json", JSON.stringify(report.parity ?? null, null, 2), "```", "");
  const flagged = report.scaling.filter(row => row.fit?.flag === "above-law-diagnostic");
  out.push("## Scaling flags", "", ...flagged.map(row =>
    `- ${row.shape}/${row.metric}: endpoint exponent ${row.fit.endpointExponent.toFixed(2)} (law ${row.fit.lawfulDegree}).`));
  return out.join("\n") + "\n";
}
function reconcileResult(config, result) {
  const saved = fs.existsSync(config.resultFile) ? JSON.parse(fs.readFileSync(config.resultFile)) : null;
  const progress = fs.existsSync(config.progressFile) ? JSON.parse(fs.readFileSync(config.progressFile)) : null;
  return { ...result, ...saved,
    status: result.stop ? "budget-stopped" : result.exitCode === 0 && !result.signal && saved ?
      saved.status : saved?.status === "failed" ? "failed" : "process-failed",
    stop: result.stop ?? saved?.stop ?? null,
    windows: saved?.windows ?? progress?.windows ?? result.windows };
}
async function execute(config, budgets) {
  const directory = config.directory;
  fs.mkdirSync(directory, { recursive: true });
  Object.assign(config, { resultFile: path.join(directory, "result.json"),
    commandsFile: path.join(directory, "commands.json"), progressFile: path.join(directory, "progress.json") });
  save(path.join(directory, "config.json"), config);
  const stderr = fs.openSync(path.join(directory, "stderr.log"), "w");
  const stdout = fs.openSync(path.join(directory, "stdout.log"), "w");
  const began = Date.now(), windows = [];
  const loadAverageAtStart = os.loadavg();
  let stop = null, peakExternalRSS = null, checking = false, termination;
  const child = fork(path.join(__dirname, config.worker ?? "cost-worker.cjs"), [path.join(directory, "config.json")], {
    execArgv: [`--max-old-space-size=${budgets.heapMiB}`,
      ...(config.worker === "cost-combat-worker.cjs" ? ["--expose-gc"] : [])],
    env: { ...process.env, CBEAMS_COST_COUNTERS: config.counters ? "1" : "0" },
    stdio: ["ignore", stdout, stderr, "ipc"],
  });
  const terminate = reason => {
    if (stop) return;
    stop = reason; child.kill("SIGTERM");
    termination = setTimeout(() => child.kill("SIGKILL"), 3000);
    termination.unref();
  };
  const poll = setInterval(() => {
    if (Date.now() - began > budgets.wallMs) terminate("wall-budget");
    if (checking) return;
    checking = true;
    execFile("ps", ["-o", "rss=", "-p", String(child.pid)], { timeout: 2000 }, (error, output) => {
      checking = false;
      if (error) return;
      const rss = Number(output.trim()) * 1024;
      if (Number.isFinite(rss)) peakExternalRSS = Math.max(peakExternalRSS, rss);
      if (rss > budgets.rssMiB * 1048576) terminate("rss-budget");
    });
  }, 1000);
  const result = await new Promise(resolve => {
    let completed;
    child.on("message", message => {
      if (message.type === "ready") {
        config.fixture = message.fixture; config.initialObservationHash = message.initialObservationHash;
        process.stdout.write(`${config.id}: ready\n`);
      }
      if (message.type === "window") {
        const row = message.row;
        windows.push(row);
        const detail = row.stationAudit ? `${row.stationAudit.expectedTicks} scheduled station ticks` :
          `wall=${(row.metrics.wallMs / 1000).toFixed(2)}s`;
        process.stdout.write(`${config.id}: accepted t=${row.to}, ${detail}\n`);
      }
      if (["done", "failed"].includes(message.type)) completed = message.result;
    });
    child.on("error", error => { stop = error.code; });
    child.on("exit", (code, signal) => resolve({ ...completed, status: stop ? "budget-stopped" :
      completed?.status ?? "process-failed", code: completed?.code ?? code, exitCode: code, signal, stop,
    windows, elapsedWallMs: Date.now() - began, externalSampledPeakRSSBytes: peakExternalRSS }));
  });
  clearInterval(poll); clearTimeout(termination);
  fs.closeSync(stderr); fs.closeSync(stdout);
  Object.assign(result, reconcileResult(config, result));
  result.load = { averageAtStart: loadAverageAtStart, averageAtEnd: os.loadavg() };
  if (result.status === "process-failed") {
    const text = fs.readFileSync(path.join(directory, "stderr.log"), "utf8");
    result.failureCategory = /FATAL ERROR:.*(?:heap|Allocation failed)/.test(text) ? "v8-heap-oom" :
      result.signal ? "process-signal" : "process-error";
  }
  if (result.status !== "complete" && fs.existsSync(path.join(directory, "attempt.json")))
    result.lastAttempt = JSON.parse(fs.readFileSync(path.join(directory, "attempt.json")));
  if (!result.portableLogHash && fs.existsSync(config.commandsFile))
    result.portableLogHash = sha(JSON.stringify(JSON.parse(fs.readFileSync(config.commandsFile))));
  save(path.join(directory, "job.json"), { ...config, ...result });
  return { ...config, ...result };
}
function parseArgs(args) {
  const options = { suite: "quick", out: ".test-work/cost-harness/quick",
    wallMs: 180000, heapMiB: 3072, rssMiB: 4096, allocationInterval: 65536, rulesVersion: 19 };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--help") return { help: true };
    if (flag === "--bare") { options.bare = true; continue; }
    if (flag === "--profile") { options.profile = true; continue; }
    if (flag === "--station-audit") { options.stationAudit = true; continue; }
    if (flag === "--extend-log") { options.extendLog = true; continue; }
    if (flag === "--allow-divergence") { options.allowDivergence = true; continue; }
    if (flag === "--compare") {
      options.compare = [args[++i], args[++i]];
      if (options.compare.some(x => !x || x.startsWith("--"))) throw new Error("--compare needs two JSON files");
      continue;
    }
    const key = ({ "--suite": "suite", "--out": "out", "--log": "log",
      "--wall-ms": "wallMs", "--heap-mib": "heapMiB", "--rss-mib": "rssMiB",
      "--allocation-interval": "allocationInterval", "--rules": "rulesVersion", "--until": "until",
      "--fixture": "fixtureDirectory", "--workload": "workload", "--hulls": "hulls", "--baseline-root": "baselineRoot" })[flag];
    if (!key || !args[i + 1]) throw new Error(`Unknown/missing argument: ${flag}`);
    options[key] = ["suite", "out", "log", "fixtureDirectory", "baselineRoot"].includes(key) ? args[++i] : Number(args[++i]);
  }
  if (options.suite === "soak" && !args.includes("--rules")) options.rulesVersion = 20;
  if (options.suite === "relic-late") {
    if (!args.includes("--rules")) options.rulesVersion = 20;
    if (!args.includes("--heap-mib")) options.heapMiB = 4096;
    if (!args.includes("--rss-mib")) options.rssMiB = 6144;
    if (!args.includes("--wall-ms")) options.wallMs = 240000;
    if (options.rulesVersion !== 20 || options.log || options.extendLog || options.until)
      throw new Error("relic-late@2 requires rules20 and its generated late fixture");
  }
  if (options.suite === "relic-combat") {
    if (!args.includes("--rules")) options.rulesVersion = 20;
    if (!args.includes("--heap-mib")) options.heapMiB = 6144;
    if (!args.includes("--rss-mib")) options.rssMiB = 12288;
    if (!args.includes("--wall-ms")) options.wallMs = 600000;
    if (options.rulesVersion !== 20 || options.log || options.extendLog || options.until ||
        options.workload !== undefined && !Number.isSafeInteger(options.workload))
      throw new Error("relic-combat@2 requires rules20 and a generated combat turn from its fixture.json");
  } else if (options.workload !== undefined) throw new Error("--workload requires relic-combat");
  if (options.allowDivergence && options.suite !== "relic-late") throw new Error("--allow-divergence requires relic-late");
  if (options.stationAudit && (options.suite !== "pattern-engagement" || options.bare))
    throw new Error("--station-audit requires pattern-engagement without --bare");
  const patternSuites = ["pattern-sortie", "pattern-engagement", "pattern-recall", "pattern-links"];
  if (options.hulls !== undefined &&
      (!patternSuites.includes(options.suite) || ![28, 64].includes(options.hulls) || options.stationAudit))
    throw new Error("--hulls requires a timed pattern suite and either 28 or 64 hulls");
  if ((options.suite === "pattern-recall") !== !!options.baselineRoot)
    throw new Error("pattern-recall requires --baseline-root pointing to the phase 2 checkout");
  if (!["quick", "sweep", "age", "soak", "relic-late", "relic-combat", ...patternSuites].includes(options.suite) ||
      ["wallMs", "heapMiB", "rssMiB", "allocationInterval", "rulesVersion"]
        .some(key => !Number.isSafeInteger(options[key]) || options[key] <= 0) ||
      options.until !== undefined && (!Number.isSafeInteger(options.until) || options.until <= 0))
    throw new Error("Invalid suite/budget");
  return options;
}
async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  if (["pattern-sortie", "pattern-engagement", "pattern-recall", "pattern-links"].includes(options.suite)) {
    const links = options.suite === "pattern-links", recall = options.suite === "pattern-recall";
    const engagement = options.suite !== "pattern-sortie";
    if (options.profile && !links || options.until || options.log || options.extendLog)
      throw new Error(`${options.suite} uses fixed 600 s windows; only pattern-links has a separate profile mode`);
    const directory = path.resolve(options.out);
    if (!directory.startsWith(ROOT + path.sep) || fs.existsSync(directory) && fs.readdirSync(directory).length)
      throw new Error("Choose an empty output directory inside the checkout");
    if (options.stationAudit) {
      const job = await execute({ id: "28-station-audit", directory, worker: "cost-pattern-worker.cjs",
        fixture: { totalHulls: 28, workload: "pattern", engagement }, stationAudit: true,
        allocationInterval: options.allocationInterval, counters: false }, options);
      const audit = job.windows[0]?.stationAudit;
      if (job.status !== "complete" || !(audit?.expectedTicks > 0) || !(audit?.totalSamples > 0))
        throw new Error(`Station audit did not finish; see ${directory}`);
      console.log(JSON.stringify(audit));
      return;
    }
    const report = { suite: options.suite, source: identity(), jobs: [], medians: [] };
    if (options.profile) {
      const totalHulls = options.hulls ?? 64;
      for (const workload of ["pattern", "linked-fixed", "linked"]) {
        const id = `${totalHulls}-${workload}`;
        report.jobs.push(await execute({ id, directory: path.join(directory, id), worker: "cost-pattern-worker.cjs",
          fixture: { totalHulls, workload, engagement, links }, counters: false, allocation: false, profile: true }, options));
      }
      save(path.join(directory, "report.json"), report);
      if (report.jobs.some(j => j.status !== "complete")) process.exitCode = 1;
      return;
    }
    const arms = recall ? ["baseline", "pattern"] : ["baseline", links ? "linked" : "manual", "pattern"];
    const sizes = options.hulls ? [options.hulls] : [28, 64];
    for (const totalHulls of sizes) for (let pair = 0; pair < 5; pair++) {
      for (let i = 0; i < arms.length; i++) {
        const workload = arms[(i + pair) % arms.length], id = `${totalHulls}-${pair + 1}-${workload}`;
        const job = await execute({ id, directory: path.join(directory, id), worker: "cost-pattern-worker.cjs",
          fixture: { totalHulls, workload, engagement, ...(links && { links }),
            ...(recall && { recall, baselineRoot: path.resolve(options.baselineRoot) }) },
          counters: false, allocation: false }, options);
        report.jobs.push(job);
        save(path.join(directory, "report.json"), report);
      }
    }
    for (const totalHulls of sizes) for (const workload of arms) {
      const rows = report.jobs.filter(j => j.fixture.totalHulls === totalHulls && j.fixture.workload === workload &&
        j.status === "complete").map(j => j.windows[0].metrics);
      const metrics = Object.fromEntries(Object.keys(rows[0] ?? {}).map(key => [key, rows.length === 5 &&
        rows.every(row => Number.isFinite(row[key])) ? rows.map(row => row[key]).sort((a, b) => a - b)[2] : null]));
      report.medians.push({ totalHulls, workload, samples: rows.length, ...metrics });
    }
    save(path.join(directory, "report.json"), report);
    console.log(JSON.stringify(report.medians));
    if (report.jobs.some(j => j.status !== "complete")) process.exitCode = 1;
    return;
  }
  if (options.help) {
    console.log("node tools/cost-harness.cjs --suite quick|sweep|age|soak|relic-late|relic-combat|pattern-sortie|pattern-engagement|pattern-links|pattern-recall --out DIR [--bare] [--profile] [--fixture DIR] [--workload TURN] [--log commands.json] [--extend-log] [--allow-divergence] [--until 240] [--rules 19]\n" +
      "  --wall-ms 180000 --heap-mib 3072 --rss-mib 4096 --allocation-interval 65536\n" +
      "  For a timed pattern suite, --hulls 28|64 selects one fixture.\n" +
      "  --suite pattern-engagement --station-audit --allocation-interval 16384 --out DIR\n" +
      "  --suite pattern-recall --baseline-root PHASE2_DIR --bare --out DIR\n" +
      "node tools/cost-harness.cjs --compare A.json B.json\n" +
      "Budgets apply per subprocess. Age defaults to a 10-minute wall budget, soak (engaged-soak@1 to 1350 s) to 4 hours and 8192 MiB RSS.\n" +
      "Soak defaults to --rules 20 (its documented calibration). No checkpoint reuse.\n" +
      "relic-combat/relic-late fixtures: node tools/cost-fixtures.cjs --out .test-work/cost-fixtures (see COST-HARNESS.md).");
    return;
  }
  if (options.compare) {
    console.log(JSON.stringify({ ratio: "B / A", rows: compare(...options.compare.map(file =>
      JSON.parse(fs.readFileSync(file)))) }, null, 2)); return;
  }
  if (options.log && options.suite === "sweep") throw new Error("--log requires quick or age");
  const directory = path.resolve(options.out);
  if (!directory.startsWith(ROOT + path.sep)) throw new Error("--out must be inside this checkout");
  if (fs.existsSync(directory) && fs.readdirSync(directory).length)
    throw new Error("Output directory is not empty; choose a fresh directory");
  fs.mkdirSync(directory, { recursive: true });
  const report = { version: "cbeams-cost-report@1", suite: options.suite, source: identity(),
    hardware: { node: process.version, v8: process.versions.v8, platform: os.platform(),
      architecture: os.arch(), cpu: os.cpus()[0].model, logicalCPUs: os.cpus().length, ramBytes: os.totalmem() },
    budgets: { wallMs: args.includes("--wall-ms") ? options.wallMs :
      options.suite === "age" ? 600000 : options.suite === "soak" ? 14400000 : options.wallMs,
      heapMiB: options.heapMiB,
      rssMiB: options.suite === "soak" && !args.includes("--rss-mib") ? 8192 : options.rssMiB },
    method: { restartMode: options.suite === "relic-late" ? "accepted-save-late" :
      options.suite === "relic-combat" ? "accepted-save-combat" : "continuous", allocation: {
      method: "HeapProfiler.startSampling", samplingInterval: options.allocationInterval,
      includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true,
      accuracy: "Statistical byte estimate; selfSize sums V8 weighted samples, including freed objects. Not exact cumulative bytes. Rough sampling error ~1/sqrt(sampleCount); profiler/native allocations excluded.",
    }, peaks: "100 ms in-process RSS/heap samples at available event-loop yields + endpoints; lower bounds. External RSS 1 Hz; lifetime OS high-water separate.",
    scope: options.suite === "relic-combat" ?
      "Default game-server host (live replay sampler on, truth ledger off, no providers/HTTP clients): cold-load a generated accepted close-combat save (tools/cost-fixtures.cjs, fixture.json pins) outside timing, clear its isolation pause; time sealed-command application + advance with builtin standing-orders captains (any recorded journal request hashes checked). Save publication, parity observations and forced post-GC heap reads outside timing." :
      options.suite === "relic-late" ?
      "Ordinary host scheduling bootstrap: restore the generated accepted late save outside timing, apply its sealed turn commands + provider-free builtin captains + advance + observe both sides. No capture/persistence/HTTP. 600 s request, actual interrupted duration. Hash parity/profiler analysis outside timing." :
      "Ordinary library engine: apply both commands + advance + observe both sides. No persistence/HTTP/providers/full-state hash. 60 s requests, actual accepted duration reported.",
    gc: "perf_hooks GC entry durations whose start is inside the timed window, delivered after two event-loop yields.",
    counters: "Opt-in source call-site loader, only top-level engine JS/CJS. Off: no loader/no hot-path branches. Missing categories null. Counts/attribution, not hot-loop timers.",
    agePolicy: options.suite === "relic-late" || options.suite === "relic-combat" ?
      "Restore the pinned accepted late boundary; this is not a continuous-aging workload." :
      "One continuous replay from deployment, no checkpoint restore. Requested ages are not proof of reaching them.",
    }, jobs: [], summaries: [], parity: null, scaling: [], ageWindows: [], soakBins: [] };
  const make = (id, fixture, extra = {}) => ({ id, fixture: { ...fixture, rulesVersion: options.rulesVersion },
    directory: path.join(directory, id.replace(/\//g, "-")), until: 60, counters: true, allocation: true,
    allocationInterval: options.allocationInterval, ...extra });
  const combatDirectory = path.resolve(options.fixtureDirectory ?? path.join(ROOT, ".test-work/cost-fixtures/relic-combat"));
  const combatTurns = options.suite === "relic-combat" ? (() => {
    const read = require("./cost-combat-worker.cjs").readFixture(combatDirectory);
    const turns = read ? read.fixture.workloads.map(w => w.turn) : [];
    if (options.workload !== undefined && read && !turns.includes(options.workload))
      throw new Error(`--workload must be one of ${turns.join(", ")} in ${combatDirectory}/fixture.json`);
    // A missing fixture still runs one job so the report records it as INCOMPLETE.
    return options.workload !== undefined ? [options.workload] : turns.length ? turns : [0];
  })() : [];
  const jobs = options.suite === "relic-combat" ? combatTurns.map(turn =>
    make(`relic-combat@2/turn-${turn}`, { version: "relic-combat@2", workload: `turn-${turn}`, turn, rulesVersion: 20 },
      { worker: "cost-combat-worker.cjs", counters: false, allocation: false, profile: !!options.profile,
        fixtureDirectory: combatDirectory })) :
    options.suite === "relic-late" ? [make("relic-late@2", { version: "relic-late@2", rulesVersion: 20 },
    { worker: "cost-relic-worker.cjs", counters: false, profile: !!options.profile,
      fixtureDirectory: path.resolve(options.fixtureDirectory ?? path.join(ROOT, ".test-work/cost-fixtures/relic-late")) })] :
    options.suite === "sweep" ? ["clustered", "dispersed"].flatMap(shape =>
    [7, 14, 28, 56].map(totalHulls => make(`${shape}-${totalHulls}`, { shape, totalHulls }))) :
    options.suite === "age" ? [make("default-age", { shape: "default", totalHulls: 28 },
      { until: 660, ...(options.log ? { log: path.resolve(options.log) } : {}) })] :
    options.suite === "soak" ? [make("engaged-soak", { shape: "engaged-soak", totalHulls: 28 },
      { until: 1350, receiverParity: true, ...(options.log ? { log: path.resolve(options.log) } : {}) })] :
    [make("default-bare", { shape: "default", totalHulls: 28 }, { counters: false, allocation: false }),
      make("default-counters", { shape: "default", totalHulls: 28 }, { allocation: false }),
      make("default-sampled", { shape: "default", totalHulls: 28 })];
  for (const job of jobs) {
    if (options.bare) { job.counters = false; job.allocation = false; }
    if (options.until !== undefined) job.until = options.until;
    job.extendLog = !!options.extendLog;
    if (options.allowDivergence) job.allowDivergence = true;
    if (options.suite === "quick") {
      job.log = options.log ? path.resolve(options.log) : report.jobs[0]?.commandsFile;
    }
    report.jobs.push(await execute(job, report.budgets));
    report.summaries = report.jobs.map(summarize); report.scaling = scaling(report.summaries);
    if (options.suite === "age") report.ageWindows = [60, 180, 300, 600].map(requestedStart => {
      const row = report.jobs[0].windows.find(row => Math.abs(row.from - requestedStart) < 1e-6);
      const attempted = report.jobs[0].lastAttempt?.time === requestedStart;
      return { requestedStart, status: row ? "measured" : attempted ? "started-incomplete" : "not-reached",
        window: row ? { from: row.from, to: row.to, metrics: row.metrics, perSimSecond: row.perSimSecond } : null };
    });
    if (options.suite === "soak") report.soakBins = soakBins(report.jobs[0].windows);
    if (options.suite === "quick" && report.jobs.length >= 2) {
      const [bare, counted, sampled] = report.jobs;
      const same = (a, b) => a?.status === "complete" && b?.status === "complete" &&
        JSON.stringify(a.observationHashes) === JSON.stringify(b.observationHashes);
      const overhead = (a, b) => {
        const x = summarize(a).perSimSecondAndPeaks.wallMs, y = summarize(b).perSimSecondAndPeaks.wallMs;
        return x > 0 && y > 0 ? y / x : null;
      };
      report.parity = { countersSameObservations: same(bare, counted),
        samplingSameObservations: sampled ? same(counted, sampled) : null,
        countersWallRatio: overhead(bare, counted), samplingWallRatio: sampled ? overhead(counted, sampled) : null,
        caveat: "Single sequential cold-process pair, not a controlled ABBA overhead estimate. Sampling and counters perturb cost." };
    }
    save(path.join(directory, "report.json"), report);
    fs.writeFileSync(path.join(directory, "summary.md"), markdown(report));
  }
  console.log(`Report: ${path.join(directory, "report.json")}`);
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { main, compare, summarize, fit, scaling, soakBins, parseArgs, markdown, reconcileResult };
