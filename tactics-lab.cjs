"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), os = require("node:os");
const { fork } = require("node:child_process"), { createHash } = require("node:crypto");
const { normalizeCase, createWorld, keys, number, fail, SIDES } = require("./tactics-lab-scenario.cjs");
const LIMITS = Object.freeze({ specBytes: 65536, responseBytes: 16384, reportBytes: 2097152,
  variants: 16, seeds: 32, engagements: 256, page: 4, workers: 8 });
const sha = value => createHash("sha256").update(value).digest("hex");
function merge(base, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (["__proto__", "constructor", "prototype"].includes(key)) throw fail("patch", "unsafe field");
    out[key] = value && typeof value === "object" && !Array.isArray(value) ? merge(out[key], value) : value;
  }
  return out;
}
function setParameter(base, name, value) {
  if (typeof name !== "string" || name.length > 200 ||
      !/^(geometry|sides|rulesVersion|duration)(\.[a-zA-Z0-9_-]+)*$/.test(name))
    throw fail("sweep.path", "use a dotted case field, including numeric fleet indices");
  const parts = name.split("."), out = structuredClone(base);
  let at = out;
  for (const part of parts.slice(0, -1)) {
    if (["__proto__", "constructor", "prototype"].includes(part) || !at || typeof at !== "object")
      throw fail("sweep.path", "invalid object path");
    if (Array.isArray(at) && (!/^\d+$/.test(part) || Number(part) >= at.length))
      throw fail("sweep.path", "fleet index is outside the case");
    at = at[part] ??= {};
  }
  const last = parts.at(-1);
  if (["__proto__", "constructor", "prototype"].includes(last)) throw fail("sweep.path", "unsafe field");
  at[last] = value;
  return out;
}
function validateSpec(input) {
  if (Buffer.byteLength(JSON.stringify(input)) > LIMITS.specBytes) throw fail("spec", "input exceeds 64 KiB");
  keys(input, ["version", "id", "hypothesis", "case", "seeds", "variants", "sweep"], "spec");
  if (input.version !== 1) throw fail("version", "expected 1");
  if (typeof input.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(input.id))
    throw fail("id", "use 1–48 lowercase letters, digits, underscore or hyphen");
  if (input.hypothesis !== undefined && (typeof input.hypothesis !== "string" || input.hypothesis.length > 1000))
    throw fail("hypothesis", "use at most 1000 characters");
  const seeds = input.seeds ?? [1573];
  if (!Array.isArray(seeds) || !seeds.length || seeds.length > LIMITS.seeds || new Set(seeds).size !== seeds.length)
    throw fail("seeds", "use 1–32 distinct unsigned 32-bit seeds");
  for (const seed of seeds) number(seed, 0, 0xffffffff, "seeds", true);
  let variants = input.variants ?? [{ id: "baseline", patch: {} }];
  if (!Array.isArray(variants) || !variants.length || variants.length > LIMITS.variants)
    throw fail("variants", "use 1–16 variants");
  const ids = new Set();
  variants = variants.map(v => {
    keys(v, ["id", "patch"], "variant");
    if (typeof v.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(v.id) || ids.has(v.id))
      throw fail("variant.id", "use unique 1–48 character lowercase slug IDs");
    ids.add(v.id); keys(v.patch ?? {}, ["rulesVersion", "duration", "geometry", "sides"], "variant.patch");
    return { id: v.id, config: merge(input.case, v.patch ?? {}), parameters: {} };
  });
  const sweep = input.sweep ?? [];
  if (!Array.isArray(sweep) || sweep.length > 4) throw fail("sweep", "use at most four parameter axes");
  const paths = new Set();
  for (const axis of sweep) {
    keys(axis, ["path", "values"], "sweep");
    if (paths.has(axis.path)) throw fail("sweep.path", "duplicate parameter axis");
    paths.add(axis.path);
    if (!Array.isArray(axis.values) || !axis.values.length || axis.values.length > 16)
      throw fail("sweep.values", "use 1–16 explicit values");
    if (variants.length * axis.values.length > LIMITS.variants) throw fail("sweep", "product exceeds 16 variants");
    variants = variants.flatMap(v => axis.values.map((value, i) => ({
      id: `${v.id}-${i + 1}`, config: setParameter(v.config, axis.path, value),
      parameters: { ...v.parameters, [axis.path]: value } })));
  }
  if (variants.length * seeds.length > LIMITS.engagements) throw fail("seeds", "batch exceeds 256 engagements");
  variants = variants.map(v => {
    const config = normalizeCase(v.config);
    // Validate real deployment settings, hull hardware and captain programs at
    // ingress, not after launching a potentially expensive batch.
    createWorld(config, seeds[0]);
    return { ...v, config };
  });
  return { version: 1, id: input.id, hypothesis: input.hypothesis ?? "", seeds, variants };
}
function meanCI(values, bounds = [-Infinity, Infinity]) {
  values = values.filter(Number.isFinite);
  const n = values.length;
  if (!n) return { n: 0, mean: null, ci95: null };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  if (n === 1) return { n, mean, ci95: null };
  const critical = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262,
    2.228, 2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093,
    2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042, 2.040][n - 1];
  const se = Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n - 1) / n);
  return { n, mean, ci95: [Math.max(bounds[0], mean - critical * se), Math.min(bounds[1], mean + critical * se)] };
}
function wilson(wins, n) {
  if (!n) return { n: 0, wins, rate: null, ci95: null };
  const z = 1.959963984540054, p = wins / n, d = 1 + z * z / n;
  const middle = (p + z * z / (2 * n)) / d;
  const margin = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return { n, wins, rate: p, ci95: [Math.max(0, middle - margin), Math.min(1, middle + margin)] };
}
function aggregate(spec, rows) {
  return spec.variants.map(variant => {
    const selected = rows.filter(r => r.variant === variant.id), complete = selected.filter(r => r.result);
    const sides = Object.fromEntries(SIDES.map(side => [side, {
      win: wilson(complete.filter(r => r.result.winner === side).length, complete.length),
      pointsDestroyed: meanCI(complete.map(r => r.result.sides[side].pointsDestroyed), [0, Infinity]),
      pointsLost: meanCI(complete.map(r => r.result.sides[side].pointsLost), [0, Infinity]),
      firstShotSeconds: meanCI(complete.map(r => r.result.sides[side].firstFireSeconds), [0, Infinity]),
      firstRangedTrackSeconds: meanCI(complete.map(r => r.result.sides[side].firstRangedTrackSeconds), [0, Infinity]),
      allArmedRangedTrackSeconds: meanCI(complete.map(r => r.result.sides[side].allArmedRangedTrackSeconds), [0, Infinity]),
      hitRate: meanCI(complete.map(r => r.result.sides[side].hitRate), [0, 1]),
      survival: meanCI(complete.map(r => r.result.sides[side].survivingHulls / r.result.sides[side].hulls), [0, 1]),
      shots: complete.reduce((sum, r) => sum + r.result.sides[side].shots, 0),
      damagingPulses: complete.reduce((sum, r) => sum + r.result.sides[side].hits, 0),
    }]));
    return { id: variant.id, parameters: variant.parameters, rulesVersion: variant.config.rulesVersion,
      spent: Object.fromEntries(SIDES.map(s => [s, variant.config.sides[s].spent])),
      attempted: selected.length, complete: complete.length, failed: selected.length - complete.length,
      draws: complete.filter(r => r.result.winner === "draw").length,
      captainDiagnosticRuns: complete.filter(r => Object.keys(r.result.captainDiagnostics).length).length,
      simulatedSeconds: meanCI(complete.map(r => r.result.time), [0, Infinity]),
      wallMs: meanCI(complete.map(r => r.result.wallMs), [0, Infinity]), sides };
  });
}
function compact(value, limit = LIMITS.responseBytes) {
  const text = JSON.stringify(value, (_, v) => typeof v === "number" && Number.isFinite(v) ? +v.toFixed(5) : v);
  if (Buffer.byteLength(text) > limit) throw Object.assign(new Error("Result exceeds output budget; request fewer variants."),
    { code: "TACTICS_OUTPUT_LIMIT" });
  return text;
}
function page(report, offset = 0, limit = LIMITS.page) {
  number(offset, 0, report.variants.length, "offset", true);
  number(limit, 1, LIMITS.page, "limit", true);
  return { version: report.version, id: report.id, buildId: report.buildId, status: report.status,
    engagements: report.engagements, wallSeconds: report.wallSeconds, workers: report.workers,
    units: "km, seconds, purchase points; wallMs is per engagement elapsed residence",
    intervals: "95% Wilson win intervals; Student-t seed-level mean intervals. Time/hit means condition on observed events; n exposes censoring. Seeds are paired across variants, not independent tactical geometries.",
    totalVariants: report.variants.length, offset, next: offset + limit < report.variants.length ? offset + limit : null,
    variants: report.variants.slice(offset, offset + limit) };
}
function markdown(report) {
  const fmt = n => n == null ? "—" : n.toFixed(2), pct = n => n == null ? "—" : `${(n * 100).toFixed(0)}%`;
  const rows = report.variants.map(v => {
    const a = v.sides.a, b = v.sides.b, ci = a.win.ci95?.map(pct).join("–") ?? "—";
    return `| ${v.id} | ${v.complete}/${v.attempted} | ${pct(a.win.rate)} [${ci}] | ${v.draws} | ${fmt(a.pointsDestroyed.mean)} / ${fmt(b.pointsDestroyed.mean)} | ${fmt(a.firstShotSeconds.mean)} / ${fmt(b.firstShotSeconds.mean)} | ${fmt(a.firstRangedTrackSeconds.mean)} / ${fmt(b.firstRangedTrackSeconds.mean)} | ${pct(a.hitRate.mean)} / ${pct(b.hitRate.mean)} | ${pct(a.survival.mean)} / ${pct(b.survival.mean)} | ${fmt(v.wallMs.mean)} |`;
  });
  return ["| Variant | Runs | A win [95% CI] | Draws | Destroyed A/B | First shot A/B s | First track A/B s | Damage hit rate A/B | Hull survival A/B | Wall ms/run |",
    "|---|---:|---|---:|---|---|---|---|---|---:|", ...rows,
    "", "Destroyed A/B = opposing non-warhead purchase points destroyed by each side. Shield-only interception is not a damaging hit.",
    "Time and hit-rate means exclude never-observed events (see JSON n); no event is null, not zero. Draws are not wins. These are combat-horizon outcomes, not Relic Run victories.",
    "Win intervals: Wilson. Other intervals: seed-level Student-t (descriptive; small samples/degenerate fixtures are not general tactical proof).",
    "Wall time includes fixture creation and simulation, not worker startup or source capture; concurrent runs share CPU."].join("\n");
}
async function snapshotSource(dir) {
  const source = path.join(dir, "source");
  await fs.mkdir(source, { mode: 0o700 });
  const files = [];
  for (const name of (await fs.readdir(__dirname)).filter(n =>
    /^[a-z0-9-]+\.(c?js)$/.test(n) || n === "package-lock.json").sort()) {
    const bytes = await fs.readFile(path.join(__dirname, name));
    await fs.writeFile(path.join(source, name), bytes, { flag: "wx", mode: 0o600 });
    files.push({ name, sha256: sha(bytes) });
  }
  const runtime = { node: process.version,
    acorn: sha(await fs.readFile(require.resolve("acorn"))) };
  const buildId = sha(JSON.stringify({ files, runtime }));
  await fs.writeFile(path.join(source, "manifest.json"), JSON.stringify({ buildId, files, runtime }), { flag: "wx", mode: 0o600 });
  return buildId;
}
async function checkSource(dir, buildId) {
  const source = path.join(dir, "source"), manifest = JSON.parse(await fs.readFile(path.join(source, "manifest.json"), "utf8"));
  if (manifest.buildId !== buildId || sha(JSON.stringify({ files: manifest.files, runtime: manifest.runtime })) !== buildId)
    throw fail("source", "manifest digest differs");
  if (manifest.runtime.node !== process.version || manifest.runtime.acorn !== sha(await fs.readFile(require.resolve("acorn"))))
    throw fail("source", "Node or doctrine parser runtime differs; use the recorded runtime for verification");
  for (const file of manifest.files) {
    if ((!/^[a-z0-9-]+\.(c?js)$/.test(file.name) && file.name !== "package-lock.json") ||
      sha(await fs.readFile(path.join(source, file.name))) !== file.sha256)
      throw fail("source", "source digest differs; retained sources must not be changed");
  }
}
async function executeJobs(jobs, { worker, workers, timeoutMs, onResult }) {
  let next = 0;
  async function lane() {
    let child;
    function stop() { if (child) { child.kill("SIGTERM"); child = null; } }
    try {
      for (;;) {
        const job = jobs[next++];
        if (!job) return;
        if (!child) child = fork(worker, [], { stdio: ["ignore", "ignore", "ignore", "ipc"],
          execArgv: ["--max-old-space-size=1024"] });
        const current = child;
        const message = await new Promise(resolve => {
          let settled = false;
          function finish(value) {
            if (settled) return;
            settled = true; clearTimeout(timer);
            current.removeListener("message", receive); current.removeListener("error", error); current.removeListener("exit", exit);
            resolve(value);
          }
          const receive = message => {
            if (message.index !== job.index) return finish({ error: { code: "TACTICS_WORKER_PROTOCOL", message: "Worker returned a foreign job." } });
            finish(message);
          };
          const error = () => { stop(); finish({ error: { code: "TACTICS_WORKER_ERROR", message: "Worker failed." } }); };
          const exit = () => { child = null; finish({ error: { code: "TACTICS_WORKER_EXIT", message: "Worker exited without a result." } }); };
          const timer = setTimeout(() => { stop(); finish({ error: { code: "TACTICS_TIMEOUT", message: "Engagement exceeded its explicit wall-time budget." } }); }, timeoutMs);
          current.once("message", receive); current.once("error", error); current.once("exit", exit);
          current.send(job, error => { if (error) { stop(); finish({ error: { code: "TACTICS_WORKER_SEND", message: "Worker input delivery failed." } }); } });
        });
        await onResult(job, message);
      }
    } finally { stop(); }
  }
  await Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, lane));
}
async function writeJSON(filename, value) {
  await fs.writeFile(filename, JSON.stringify(value), { flag: "wx", mode: 0o600 });
}
async function run(input, { out, workers = 2, timeoutMs = 60000 } = {}) {
  const spec = validateSpec(input);
  number(workers, 1, LIMITS.workers, "workers", true);
  number(timeoutMs, 100, 300000, "timeoutMs", true);
  if (typeof out !== "string" || !out.length) throw fail("out", "choose a new run directory; existing evidence is never overwritten");
  const dir = path.resolve(out);
  await fs.mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
  await fs.mkdir(dir, { mode: 0o700 });
  const buildId = await snapshotSource(dir);
  await writeJSON(path.join(dir, "spec.json"), input);
  await writeJSON(path.join(dir, "normalized.json"), spec);
  await fs.mkdir(path.join(dir, "engagements"), { mode: 0o700 });
  workers = Math.min(workers, os.availableParallelism?.() ?? os.cpus().length);
  const jobs = spec.variants.flatMap(v => spec.seeds.map(seed => ({ index: 0, variant: v.id, seed, config: v.config })))
    .map((job, index) => ({ ...job, index }));
  const rows = [], started = performance.now();
  await executeJobs(jobs, { worker: path.join(dir, "source", "tactics-lab-worker.cjs"), workers, timeoutMs,
    async onResult(job, { result, error }) {
      const { commands, ...summary } = result ?? {};
      const row = { index: job.index, variant: job.variant, seed: job.seed, ...(result ? { result: summary } : { error }) };
      await writeJSON(path.join(dir, "engagements", `${job.index}.json`), { ...row, config: job.config, commands: commands ?? [] });
      rows.push(row);
    } });
  rows.sort((a, b) => a.index - b.index);
  const report = { version: 1, id: spec.id, hypothesis: spec.hypothesis, buildId,
    status: rows.some(r => r.error) ? "incomplete" : "complete", workers, timeoutMs,
    wallSeconds: (performance.now() - started) / 1000, engagements: rows.length,
    variants: aggregate(spec, rows), runs: rows };
  compact(report, LIMITS.reportBytes);
  await writeJSON(path.join(dir, "results.json"), report);
  await fs.writeFile(path.join(dir, "results.md"), markdown(report) + "\n", { flag: "wx", mode: 0o600 });
  return report;
}
async function verify(dir, index) {
  number(index, 0, LIMITS.engagements - 1, "index", true);
  dir = path.resolve(dir);
  const report = JSON.parse(await fs.readFile(path.join(dir, "results.json"), "utf8"));
  await checkSource(dir, report.buildId);
  const retained = JSON.parse(await fs.readFile(path.join(dir, "engagements", `${index}.json`), "utf8"));
  if (!retained.result) throw fail("index", "the retained engagement failed and has no simulation result to verify");
  let replay;
  await executeJobs([{ index, seed: retained.seed, config: retained.config }], {
    worker: path.join(dir, "source", "tactics-lab-worker.cjs"), workers: 1, timeoutMs: report.timeoutMs,
    onResult: async (_, result) => { replay = result; } });
  if (replay.error) return { index, verified: false, error: replay.error };
  const expected = report.runs.find(r => r.index === index);
  const digest = result => {
    const { resultHash, wallMs, ...facts } = result;
    return sha(JSON.stringify({ facts, commands: retained.commands }));
  };
  const verified = expected?.result?.resultHash === retained.result.resultHash &&
    digest(expected.result) === expected.result.resultHash &&
    digest(retained.result) === retained.result.resultHash &&
    replay.result.resultHash === retained.result.resultHash &&
    sha(JSON.stringify(replay.result.commands)) === sha(JSON.stringify(retained.commands));
  return { index, verified, buildId: report.buildId, resultHash: replay.result.resultHash,
    scope: "Exact regenerated commands and combat outcome metrics, not a whole-world state proof or gameplay recovery." };
}
const example = { version: 1, id: "shield-test", hypothesis: "Narrow shields survive focused fire better.",
  seeds: [1573, 73129, 27319], case: { rulesVersion: 19, duration: 60, geometry: { range: 1200 },
    sides: { a: { fleet: [{ modules: { drive: 4, sensor: 2, laser: 2, shield: 2 },
      systems: { sensor: { mode: "fixed", heading: 0, width: .7 }, shield: { strategy: "sync-open", width: 1.2 } } }] },
    b: { fleet: [{ modules: { drive: 4, sensor: 2, laser: 2, shield: 2 },
      systems: { sensor: { mode: "fixed", heading: Math.PI, width: .7 }, shield: { strategy: "sync-open", heading: Math.PI } } }] } } },
  sweep: [{ path: "sides.a.fleet.0.systems.shield.width", values: [.4, 6.283185307179586] }] };
const help = `Provider-free ordinary-engine combat laboratory (post-run operator results).
node tactics-lab.cjs run --spec FILE --out NEW_DIR [--workers 1..8] [--timeout-ms 60000] [--format json|markdown|both]
node tactics-lab.cjs read --dir DIR [--offset 0] [--limit 1..4] [--format json|markdown|both]
node tactics-lab.cjs verify --dir DIR --index 0
node tactics-lab.cjs validate --spec FILE
node tactics-lab.cjs example
JSON stdout is capped at 16 KiB, paged four variants at a time; full JSON/table and per-seed commands stay in NEW_DIR.
Omitted rulesVersion uses the current engine default; set it explicitly for comparisons.
See tactics-lab/README.md for intent semantics, sweep paths, metrics and limitations.`;
async function main(args) {
  const action = args.shift();
  if (!action || ["--help", "help"].includes(action)) return console.log(help);
  if (action === "example" && !args.length) return console.log(compact(example));
  const allowed = { run: ["spec", "out", "workers", "timeout-ms", "format"], read: ["dir", "offset", "limit", "format"],
    verify: ["dir", "index"], validate: ["spec"] }[action];
  if (!allowed) throw fail("action", "use run|read|verify|validate|example");
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].slice(2), value = args[i + 1];
    if (!args[i].startsWith("--") || !allowed.includes(key) || !value || options[key] !== undefined)
      throw fail("arguments", "unknown, missing or repeated option; use --help");
    options[key] = value;
  }
  const format = options.format ?? "json";
  if (!["json", "markdown", "both"].includes(format)) throw fail("format", "use json|markdown|both");
  if (action === "verify") {
    const proof = await verify(options.dir, Number(options.index));
    console.log(compact(proof)); if (!proof.verified) process.exitCode = 1; return;
  }
  let report;
  if (action === "read") report = JSON.parse(await fs.readFile(path.join(options.dir, "results.json"), "utf8"));
  else {
    const stat = await fs.stat(options.spec);
    if (stat.size > LIMITS.specBytes) throw fail("spec", "input exceeds 64 KiB");
    const spec = JSON.parse(await fs.readFile(options.spec, "utf8"));
    if (action === "validate") {
      const checked = validateSpec(spec);
      return console.log(compact({ valid: true, variants: checked.variants.length, seeds: checked.seeds.length,
        rulesVersions: [...new Set(checked.variants.map(v => v.config.rulesVersion))] }));
    }
    report = await run(spec, { out: options.out, workers: Number(options.workers ?? 2), timeoutMs: Number(options["timeout-ms"] ?? 60000) });
  }
  const response = page(report, Number(options.offset ?? 0), Number(options.limit ?? LIMITS.page));
  const text = [format !== "markdown" ? compact(response) : "", format !== "json" ? markdown(response) : ""].filter(Boolean).join("\n");
  if (Buffer.byteLength(text) > LIMITS.responseBytes) throw fail("format", "response exceeds 16 KiB; read a smaller page");
  console.log(text);
  if (report.status !== "complete") process.exitCode = 1;
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(compact({ code: error.code ?? "TACTICS_FAILED", message: String(error.message).slice(0, 500),
    ...(error.field ? { field: error.field } : {}) })); process.exitCode = 1;
});
module.exports = { LIMITS, validateSpec, meanCI, wilson, aggregate, compact, page, markdown, snapshotSource, checkSource, run, verify, example };
