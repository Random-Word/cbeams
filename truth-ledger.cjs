"use strict";
const fs = require("node:fs"), fsp = require("node:fs/promises"), path = require("node:path");
const { createGunzip } = require("node:zlib"), { pipeline } = require("node:stream/promises");
const { FORMAT, VERSION, validId } = require("./truth-ledger-store.cjs");
const fail = (code, message) => Object.assign(new Error(message), { code });
async function *jsonLines(filename) {
  const input = fs.createReadStream(filename), output = createGunzip();
  const pumping = pipeline(input, output); pumping.catch(() => {});
  let text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const chunk of output) {
      text += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = text.indexOf("\n")) >= 0) {
        if (end > 2097152) throw fail("TRUTH_RECORD_CAPACITY", "Ledger record exceeds 2 MiB.");
        const line = text.slice(0, end); text = text.slice(end + 1);
        if (line) yield JSON.parse(line);
      }
      if (text.length > 2097152) throw fail("TRUTH_RECORD_CAPACITY", "Ledger record exceeds 2 MiB.");
    }
    text += decoder.decode();
    if (text) throw fail("TRUTH_INCOMPLETE_SEGMENT", "Ledger segment has an unfinished JSONL record.");
    await pumping;
  } finally { input.destroy(); output.destroy(); await pumping.catch(() => {}); }
}
async function resolveMatch(match, logDir = "match-logs") {
  if (!match) throw fail("TRUTH_ARGUMENT", "--match DIR_OR_ID is required.");
  const dir = path.resolve(match);
  try { if ((await fsp.stat(dir)).isDirectory()) return dir; }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (validId(match)) return path.resolve(logDir, "truth", match);
  throw fail("TRUTH_ARGUMENT", "Match must name an existing ledger directory or ID.");
}
async function *readLedger(dir) {
  const names = (await fsp.readdir(dir)).filter(n => /^ledger-\d+\.jsonl\.gz$/.test(n)).sort((a, b) =>
    Number(a.slice(7, -9)) - Number(b.slice(7, -9)));
  if (!names.length) throw fail("TRUTH_NOT_FOUND", "No truth ledger segments; use extract for an older archive.");
  let identity;
  for (const name of names) {
    let header = false;
    for await (const record of jsonLines(path.join(dir, name))) {
      if (!header) {
        if (record.kind !== "header" || record.format !== FORMAT || record.schemaVersion !== VERSION)
          throw fail("TRUTH_SCHEMA", "Unsupported truth ledger header.");
        const key = JSON.stringify([record.matchId, record.buildId, record.source]);
        if (identity && identity !== key) throw fail("TRUTH_IDENTITY", "Ledger segments have conflicting source identities.");
        identity = key; header = true;
      } else if (!["state", "event"].includes(record.kind)) throw fail("TRUTH_SCHEMA", "Unknown truth record kind.");
      yield record;
    }
    if (!header) throw fail("TRUTH_SCHEMA", "Empty truth segment.");
  }
}
const pulseKey = r => `${r.timeOrigin ?? 0}:${r.pulseId}`;
const orderTime = r => Number.isFinite(r.time) ? r.time : Infinity;
function matches(r, options) {
  return (options.side == null || r.side === options.side || r.targetSide === options.side) &&
    (options.shooter == null || r.actorId === options.shooter || r.shooterModuleIds?.includes(options.shooter)) &&
    (options.target == null || r.bodyId === options.target || r.contactId === options.target ||
      r.targetId === options.target || r.truthTarget?.id === options.target) &&
    (options.from == null || Number.isFinite(r.time) && r.time >= options.from) &&
    (options.to == null || Number.isFinite(r.time) && r.time <= options.to) &&
    (options.kind == null || options.kind.split(",").includes(r.type));
}
function stats() {
  return { count: 0, min: null, max: null, mean: null, sum: 0 };
}
function addStat(s, value) {
  if (!Number.isFinite(value)) return;
  s.count++; s.min = s.min == null ? value : Math.min(s.min, value);
  s.max = s.max == null ? value : Math.max(s.max, value);
  s.sum += value; s.mean = s.sum / s.count;
}
function statResult(s) { const { sum, ...result } = s; return result; }
async function query(dir, command, options = {}) {
  const limit = options.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000) throw fail("TRUTH_ARGUMENT", "--limit must be 1..10000.");
  if (!["summary", "shots", "losses", "timeline", "state", "captures"].includes(command)) throw fail("TRUTH_ARGUMENT", "Unknown truth command.");
  if (command === "state" && !Number.isFinite(options.at)) throw fail("TRUTH_ARGUMENT", "state requires --at SECONDS.");
  const executions = new Map(), metadata = {};
  for await (const r of readLedger(dir)) {
    if (r.kind === "header") { metadata.header ||= r; continue; }
    if (r.type?.startsWith("execution-") && r.execution) {
      if (executions.size >= 100000 && !executions.has(r.execution)) throw fail("TRUTH_QUERY_CAPACITY", "Too many execution contexts for one query.");
      executions.set(r.execution, r.type);
    }
  }
  try {
    const filename = path.join(dir, "status.json");
    if ((await fsp.stat(filename)).size > 65536) throw fail("TRUTH_QUERY_CAPACITY", "Writer status exceeds 64 KiB.");
    metadata.writerStatus = JSON.parse(await fsp.readFile(filename, "utf8"));
  }
  catch (error) { if (error.code !== "ENOENT") throw error; metadata.writerStatus = { state: "unknown" }; }
  const rows = [], hulls = new Map(), shooters = new Map(), sides = new Map(), sites = new Map();
  let total = 0, nearest = null, score = null, start = Infinity, end = -Infinity, ignoredUnaccepted = 0;
  const distances = stats(), selectedShots = new Map(), pendingShots = new Set(), losses = [], lostModules = new Set();
  function collect(row) {
    total++;
    let low = 0, high = rows.length;
    while (low < high) { const mid = (low + high) >>> 1; if (orderTime(rows[mid]) <= orderTime(row)) low = mid + 1; else high = mid; }
    if (low < limit) { rows.splice(low, 0, row); if (rows.length > limit) rows.pop(); }
  }
  function metric(map, key) {
    if (!map.has(key)) {
      if (map.size >= 10000) throw fail("TRUTH_QUERY_CAPACITY", "More than 10000 aggregate identities; narrow the archive.");
      map.set(key, { id: key, fired: 0, resolved: 0, hit: 0, missDistance: stats() });
    }
    return map.get(key);
  }
  for await (const r of readLedger(dir)) {
    if (r.kind === "header") continue;
    const accepted = !r.execution || executions.get(r.execution) === "execution-accepted";
    if (!accepted && command !== "timeline") { ignoredUnaccepted++; continue; }
    if (Number.isFinite(r.time)) { start = Math.min(start, r.time); end = Math.max(end, r.time); }
    if (r.kind === "state") {
      if (r.score) score = r.score;
      for (const m of r.modules || []) {
        metric(sides, m.side || "unknown");
        if (hulls.size >= 10000 && !hulls.has(m.hullId)) throw fail("TRUTH_QUERY_CAPACITY", "Too many hull identities.");
        if (!hulls.has(m.hullId)) hulls.set(m.hullId, { id: m.hullId, side: m.side, modules: new Set() });
        hulls.get(m.hullId).modules.add(m.moduleId);
      }
      if (r.sites) for (const [id, value] of Object.entries(r.sites)) sites.set(id, { bodyId: id, ...value, time: r.time });
      if (command === "state" && r.reason !== "destruction" &&
          (!nearest || Math.abs(r.time - options.at) < Math.abs(nearest.time - options.at))) nearest = r;
      continue;
    }
    if (command === "timeline" && matches(r, options)) collect({ ...r,
      acceptance: r.execution ? executions.get(r.execution) || "unknown" : "outside-execution" });
    if (/capture|extract|relic/.test(r.type)) {
      if (r.bodyId) sites.set(r.bodyId, { ...sites.get(r.bodyId), ...r });
      if (command === "captures" && matches(r, options)) collect(r);
    }
    if (r.type === "kill" || r.type === "module-destroyed") {
      const key = r.type === "kill" ? `hull:${r.bodyId}` : `module:${r.moduleId}`;
      if (!lostModules.has(key)) {
        if (lostModules.size >= 10000) throw fail("TRUTH_QUERY_CAPACITY", "More than 10000 loss identities.");
        lostModules.add(key);
        const loss = { ...r, cause: r.cause || r.reason || (r.type === "module-destroyed" && r.actorId ? "directed-energy" : "unknown") };
        if (command === "losses" && matches(r, options)) collect(loss);
        if (losses.length < limit) losses.push(loss);
      }
    }
    if (r.type === "fire") {
      for (const m of [metric(sides, r.side || "unknown"), metric(shooters, r.actorId || "unknown")]) m.fired++;
    }
    if (r.type === "pulse-resolved") {
      for (const m of [metric(sides, r.side || "unknown"), metric(shooters, r.actorId || "unknown")]) {
        m.resolved++; if (r.hit) m.hit++; addStat(m.missDistance, r.missDistance);
      }
    }
    if (command === "shots") {
      if (r.type === "laser-aim" && matches(r, options)) {
        total++;
        if (pendingShots.size >= 100000) throw fail("TRUTH_QUERY_CAPACITY", "More than 100000 unresolved shots; narrow the time range.");
        pendingShots.add(pulseKey(r));
        if (selectedShots.size < limit) selectedShots.set(pulseKey(r), { ...r, hits: [], resolution: null });
      }
      if (r.type === "hit") {
        const row = selectedShots.get(pulseKey(r));
        if (row) row.hits.push({ time: r.time, targetId: r.bodyId, targetSide: r.targetSide,
          energy: r.energy, offset: r.offset, width: r.width });
      }
      if (r.type === "pulse-resolved") {
        const row = selectedShots.get(pulseKey(r));
        if (row) row.resolution = r;
        if (pendingShots.delete(pulseKey(r))) addStat(distances, r.missDistance);
      }
    }
  }
  const bounded = values => ({ rows: values.slice(0, limit), total: values.length, truncated: Math.max(0, values.length - limit) });
  const base = { ...metadata, command, ignoredUnaccepted };
  if (command === "state") {
    const modules = (nearest?.modules || []).filter(m => !options.hull || m.hullId === options.hull);
    return { ...base, requestedTime: options.at, sampleTime: nearest?.time ?? null, deltaSeconds: nearest ? nearest.time - options.at : null,
      interpolated: false, score: nearest?.score ?? null, ...bounded(modules) };
  }
  if (command === "summary") {
    const metrics = map => [...map.values()].map(m => metadata.header?.source === "extracted" ?
      { ...m, fired: null, resolved: null, hit: null, missDistance: null } : { ...m, missDistance: statResult(m.missDistance) });
    return { ...base, simulatedRange: Number.isFinite(start) ? [start, end] : null, score,
      sides: metrics(sides), shooters: bounded(metrics(shooters)),
      hulls: bounded([...hulls.values()].map(h => ({ id: h.id, side: h.side, modules: h.modules.size }))),
      losses: { rows: losses, total: lostModules.size, truncated: Math.max(0, lostModules.size - losses.length) },
      sites: bounded([...sites.values()]) };
  }
  if (command === "shots") return { ...base, rows: [...selectedShots.values()], total, truncated: Math.max(0, total - selectedShots.size),
    unresolved: pendingShots.size, missDistance: statResult(distances) };
  // Engine events may be published after their physical epoch; sort by time,
  // not append order. Retain the earliest bounded selection during the scan.
  rows.sort((a, b) => orderTime(a) - orderTime(b));
  return { ...base, rows, total, truncated: Math.max(0, total - rows.length) };
}
const HELP = `Operator-only truth ledger. No HTTP/player/tool endpoint.
node truth-ledger.cjs COMMAND --match DIR_OR_ID [--log-dir DIR] [--format json|table]
Commands: summary, shots, losses, timeline, state --at SECONDS, captures
Filters: --side a|b --shooter HULL_OR_MODULE --target HULL_OR_CONTACT
         --from SECONDS --to SECONDS --kind TYPE[,TYPE] --hull ID --limit N (1..10000; default100)
state reports the nearest complete sample and its actual epoch; never interpolates.
shots associates contacts to the nearest ballistic aim candidate, NOT authenticated truth IDs.
Shot time filters select firing epochs; --target selects the aimed contact/candidate. Use timeline --kind hit for actual interceptions.
Miss distances are centerline minima along existing physical spans within beam range.
Unresolved/missing values are null, not zero. Summary/shots exclude rolled-back/pending executions.
timeline retains execution provenance including rollbacks. Counts include explicit truncation.
node truth-ledger.cjs extract --archive LOG_DIR --match ID [--out NEW_DIR]
Extraction reads checkpoint tokens without restoring an engine; also extracts recorded orders.
It cannot recover intervening shot/hit/cause details. Output is marked source:extracted.
Existing archives are read-only; extraction refuses an existing output directory.
Default runtime cadence10s at existing simulation seams (late/skipped ticks explicit).
Library: createGameServer({truthLedger:{dir?,sampleSeconds:10}}); false/omitted disables.
CLI hosts/campaign skirmish host enable by default; CBEAMS_TRUTH_LEDGER=0 disables.
Writer queue: <=8192 records and <=16MiB estimated payload; fail visibly rather than drop silently.
Each host retains at most128 match attachments; later attachments report TRUTH_MATCH_CAPACITY. Segments default4MiB, maximum16MiB.
Operator status: server.truthLedgerStatus(id), waitForTruthLedger(), truth/ID/status.json.
No physics/RNG/state hashes, saved formats or pinned sources are changed.`;
async function cli(args = process.argv.slice(2)) {
  require("./dev-flags.cjs").setDevFlags({ metrics: true });
  if (!args.length || args.includes("--help") || args.includes("-h")) { console.log(HELP); return; }
  const command = args.shift(), options = {};
  const allowed = new Set(["match", "log-dir", "format", "side", "shooter", "target", "from", "to", "kind", "at", "hull", "limit", "archive", "out"]);
  while (args.length) {
    const flag = args.shift();
    if (!flag.startsWith("--") || !allowed.has(flag.slice(2)) || !args.length) throw fail("TRUTH_ARGUMENT", `Unknown or missing argument ${flag}.`);
    const key = flag.slice(2), value = args.shift();
    if (Object.hasOwn(options, key)) throw fail("TRUTH_ARGUMENT", `Repeated ${flag}.`);
    options[key] = ["from", "to", "at", "limit"].includes(key) ? Number(value) : value;
    if (typeof options[key] === "number" && !Number.isFinite(options[key])) throw fail("TRUTH_ARGUMENT", `${flag} requires a finite number.`);
  }
  if (options.side !== undefined && !["a", "b"].includes(options.side) ||
      options.from != null && options.to != null && options.from > options.to)
    throw fail("TRUTH_ARGUMENT", "Invalid side or time interval.");
  if (!["json", "table"].includes(options.format || "json")) throw fail("TRUTH_ARGUMENT", "--format is json or table.");
  const result = command === "extract" ? await require("./truth-ledger-extract.cjs").extract({
    archive: options.archive, matchId: options.match, out: options.out }) :
    await query(await resolveMatch(options.match, options["log-dir"]), command, options);
  if (options.format === "table") {
    const rows = result.rows || result.shooters?.rows || [];
    console.table(rows.map(r => Object.fromEntries(Object.entries(r).filter(([, v]) => v === null || typeof v !== "object"))));
    console.log(JSON.stringify({ total: result.total ?? rows.length, truncated: result.truncated ?? 0,
      sampleTime: result.sampleTime, score: result.score }));
  } else console.log(JSON.stringify(result));
  return result;
}
if (require.main === module) cli().catch(error => { console.error(JSON.stringify({ error: error.code || "TRUTH_READ_FAILED", message: error.message })); process.exitCode = 1; });
module.exports = { cli, query, jsonLines, readLedger, resolveMatch, HELP };
