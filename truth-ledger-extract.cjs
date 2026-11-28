"use strict";
const fs = require("node:fs"), fsp = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { Transform } = require("node:stream"), { pipeline } = require("node:stream/promises"), { createGunzip } = require("node:zlib");
const { createTruthLedger, validId } = require("./truth-ledger-store.cjs");
const fail = message => Object.assign(new Error(message), { code: "TRUTH_EXTRACT_INVALID" });
function wanted(p) {
  if (!p.length) return true;
  if (!["time", "turn", "phase", "objectives", "sites", "relic", "relics", "ships"].includes(p[0])) return false;
  if (p[0] !== "ships" || p.length < 3) return true;
  if (!["id", "side", "x", "y", "vx", "vy", "layer", "alive", "inventory", "extraction", "systems"].includes(p[2])) return false;
  if (p[2] === "systems") return p.length < 4 || p[3] === "shield" && (p.length < 5 || p[4] === "heading");
  if (p[2] === "inventory" && p.length >= 5)
    return ["id", "type", "hp", "maxHp", "mission", "shieldCharge", "lastHit", "heat", "burnout"].includes(p[4]);
  return true;
}
function project(value, p, budget) {
  if (--budget.left < 0) throw fail("Projected checkpoint exceeds the 1M-value extraction bound.");
  if (!wanted(p)) return undefined;
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v, i) => project(v, [...p, String(i)], budget));
  const result = {};
  for (const [k, v] of Object.entries(value)) if (wanted([...p, k]))
    Object.defineProperty(result, k, { value: project(v, [...p, k], budget), writable: true, enumerable: true });
  return result;
}
// Read the existing token grammar, retaining only selected physical fields.
// The full checkpoint, histories and tactical journal are never materialized.
async function projectCheckpoint(filename, expected) {
  if (expected?.compression !== "gzip" || !/^[a-f0-9]{64}$/.test(expected.sha256 || "") ||
      !/^[a-f0-9]{64}$/.test(expected.compressedSha256 || "") ||
      !Number.isSafeInteger(expected.bytes) || expected.bytes <= 0 ||
      !Number.isSafeInteger(expected.compressedBytes) || expected.compressedBytes <= 0) throw fail("Checkpoint requires complete gzip/token integrity pins.");
  const stat = await fsp.lstat(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== expected.compressedBytes) throw fail("Checkpoint size/type differs.");
  const rawHash = crypto.createHash("sha256"), compressedHash = crypto.createHash("sha256");
  let bytes = 0, compressedBytes = 0;
  const meter = new Transform({ transform(chunk, _encoding, done) { compressedHash.update(chunk); compressedBytes += chunk.length; done(null, chunk); } });
  const input = fs.createReadStream(filename), output = createGunzip(), pumping = pipeline(input, meter, output);
  pumping.catch(() => {});
  const stack = [], budget = { left: 1000000 };
  let root, text = "", header = false, string = null, hasRoot = false;
  function location() {
    const parent = stack.at(-1);
    if (!parent) return [];
    if (!parent.array && parent.key === null) throw fail("Missing checkpoint object key.");
    return [...parent.p, parent.array ? String(parent.index++) : parent.key];
  }
  function attach(value, p) {
    const parent = stack.at(-1);
    if (!parent) { if (hasRoot) throw fail("Multiple checkpoint roots."); root = value; hasRoot = true; return; }
    if (parent.value && wanted(p)) {
      if (parent.array) parent.value.push(value);
      else {
        if (Object.hasOwn(parent.value, parent.key)) throw fail("Duplicate projected key.");
        Object.defineProperty(parent.value, parent.key, { value, writable: true, enumerable: true });
      }
    }
    if (!parent.array) parent.key = null;
  }
  function consume(line) {
    const r = JSON.parse(line);
    if (!header) {
      if (r?.format !== "cbeams-json-token-snapshot" || r.version !== 1) throw fail("Unsupported checkpoint token schema.");
      header = true; return;
    }
    if (!Array.isArray(r)) throw fail("Malformed checkpoint token.");
    const [type] = r, parent = stack.at(-1);
    if (string && type !== "s" || parent?.parts && type !== "k") throw fail("Interrupted checkpoint string.");
    if (type === "k") {
      if (!parent || parent.array || parent.key !== null || typeof r[1] !== "string" || typeof r[2] !== "boolean") throw fail("Unexpected checkpoint key.");
      parent.parts = (parent.parts || "") + r[1];
      if (parent.parts.length > 65536) throw fail("Oversized checkpoint key.");
      if (r[2]) { parent.key = parent.parts; parent.parts = null; }
    } else if (type === "s") {
      if (!string) { const p = location(); string = { p, value: "" }; }
      if (typeof r[1] !== "string" || typeof r[2] !== "boolean") throw fail("Malformed checkpoint string.");
      if (wanted(string.p)) string.value += r[1];
      if (string.value.length > 1048576) throw fail("Oversized projected string.");
      if (r[2]) { attach(string.value, string.p); string = null; }
    } else if (type === "v") {
      const p = location(); attach(wanted(p) ? project(r[1], p, budget) : null, p);
    } else if (type === "o" || type === "a") {
      const p = location(), value = wanted(p) ? type === "a" ? [] : {} : null;
      attach(value, p); stack.push({ p, value, array: type === "a", index: 0, key: null, parts: null });
      if (stack.length > 1024) throw fail("Checkpoint nesting exceeds extraction limit.");
    } else if (type === "e") {
      if (!parent || parent.key !== null || parent.parts) throw fail("Unfinished checkpoint container.");
      stack.pop();
    } else throw fail("Unknown checkpoint token.");
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const chunk of output) {
      bytes += chunk.length; rawHash.update(chunk);
      if (bytes > expected.bytes) throw fail("Checkpoint exceeds pinned length.");
      text += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = text.indexOf("\n")) >= 0) {
        if (end > 131072) throw fail("Oversized checkpoint token.");
        consume(text.slice(0, end)); text = text.slice(end + 1);
      }
      if (text.length > 131072) throw fail("Oversized checkpoint token.");
    }
    await pumping; text += decoder.decode();
    if (text || !header || !hasRoot || stack.length || string || bytes !== expected.bytes || compressedBytes !== expected.compressedBytes ||
        rawHash.digest("hex") !== expected.sha256 || compressedHash.digest("hex") !== expected.compressedSha256)
      throw fail("Checkpoint is incomplete or its pinned digest differs.");
    return root;
  } finally { input.destroy(); output.destroy(); await pumping.catch(() => {}); }
}
async function extract({ archive, matchId, out }) {
  if (!archive || !validId(matchId) || !/^[a-f0-9-]{36}$/.test(matchId)) throw fail("extract requires --archive LOG_DIR --match UUID.");
  archive = path.resolve(archive);
  out = path.resolve(out || path.join(".test-work", "truth-extracted", matchId));
  const realArchive = await fsp.realpath(archive);
  let ancestor = path.dirname(out);
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  const realOut = path.resolve(await fsp.realpath(ancestor), path.relative(ancestor, out));
  if (realOut === realArchive || realOut.startsWith(realArchive + path.sep)) throw fail("Extraction output must be outside the read-only archive.");
  await fsp.mkdir(path.dirname(out), { recursive: true, mode: 0o700 });
  await fsp.mkdir(out, { mode: 0o700 }); // Refuse existing outputs, including partial earlier extractions.
  const filename = path.join(archive, "matches", matchId + ".json"), info = await fsp.stat(filename);
  if (info.size > 33554432) throw fail("Match head exceeds the bounded 32 MiB extractor.");
  const head = JSON.parse(await fsp.readFile(filename, "utf8"));
  if (head.id !== matchId || head.kind !== "system-match") throw fail("Not an ordinary SYSTEM archive.");
  require("./match-storage.cjs").storageReference(head);
  const checkpoints = await require("./planning-checkpoints.cjs").listCheckpoints({ logDir: archive, matchId });
  const checkpointCoverage = checkpoints.map(c => ({ turn: c.turn, time: c.time, status: c.status }));
  const gaps = ["No engine restoration or resimulation. No intervening trajectories, laser aims, hits, shield absorption, fuses or exact loss causes.",
    "Checkpoint samples only; changes between samples have interval/unknown epochs, not fabricated exact times.",
    "No replay-player contacts used as physical truth. Missing checkpoints remain gaps. Orders have turn IDs; epochs may be unknown."];
  // The chosen output's basename can differ from the actual match ID.
  // Use a private staging root inside the new output, then move only our own files.
  const staged = createTruthLedger({ logDir: ".", config: { dir: out } });
  const sink = staged.open({ matchId, buildId: head.buildId, seed: head.seed, scenario: head.objectiveOptions?.scenario || "relic-run",
    source: "extracted", coverage: { state: "verified published checkpoint epochs only; no interpolation",
      combat: "unavailable; interval losses only, with unknown causes", orders: "recorded accepted orders; missing epochs remain null" },
    checkpointCoverage, archiveBoundary: { turn: head.turn ?? null, phase: head.phase ?? null },
    coverageGaps: gaps, archiveHeadSha256: crypto.createHash("sha256").update(await fsp.readFile(filename)).digest("hex") });
  let samples = 0, previous = new Map(), previousTime = null, orders = 0;
  try {
    const times = new Map(checkpoints.filter(c => c.status === "published").map(c => [c.turn, c.time]));
    let history = head.history;
    if (head.storage?.version === 2) {
      const ref = head.storage.collections.history;
      if (ref?.count > 10000) throw fail("Order history exceeds the bounded 10000-order extractor.");
      // Check every segment size before hydration; do not load continuation bases.
      let current = ref, logicalBytes = 0;
      const refs = new Set();
      while (current) {
        if (!/^[a-f0-9]{64}$/.test(current.hash) || refs.has(current.hash) || current.bytes > 33554432 ||
            (logicalBytes += current.bytes) > 33554432) throw fail("Order history exceeds extraction bounds.");
        refs.add(current.hash);
        const bytes = await fsp.readFile(path.join(archive, "match-records", current.hash + ".json"));
        if (bytes.length !== current.bytes || crypto.createHash("sha256").update(bytes).digest("hex") !== current.hash) throw fail("Order segment digest differs.");
        current = JSON.parse(bytes).previous;
      }
      history = await require("./match-records.cjs").hydrate(filename, ref);
    }
    for (const order of history || []) {
      if (++orders > 10000) throw fail("Order history exceeds extraction bounds.");
      sink.event(times.get(order.turn) ?? null, "extracted-order", { turn: order.turn ?? null, side: order.side,
        phase: order.phase, command: order.command || null, epochPrecision: times.has(order.turn) ? "checkpoint-turn" : "unknown" });
      if (orders % 128 === 0) await staged.flush();
    }
    for (const checkpoint of checkpoints.filter(c => c.status === "published")) {
      const w = await projectCheckpoint(path.join(archive, "checkpoints", matchId, checkpoint.world.filename), checkpoint.world);
      if (w.time !== checkpoint.time || w.turn !== checkpoint.turn) throw fail("Checkpoint epoch differs from manifest.");
      sink.sample(w, "extracted-checkpoint"); samples++;
      const current = new Map((w.ships || []).flatMap(ship => (ship.inventory || []).map(m => [m.id, { ...m, hullId: ship.id, side: ship.side }])));
      for (const [id, module] of current) if (previous.get(id)?.hp > 0 && module.hp <= 0)
        sink.event(w.time, "module-destroyed", { moduleId: id, bodyId: module.hullId, targetSide: module.side,
          cause: "unknown-between-checkpoints", epochPrecision: "interval", interval: [previousTime, w.time] });
      for (const ship of w.ships || []) if (ship.extraction)
        sink.event(w.time, "capture-progress", { hullId: ship.id, side: ship.side, ...ship.extraction, epochPrecision: "checkpoint-only" });
      previous = current; previousTime = w.time;
      await staged.flush();
    }
  } finally { await staged.close(); }
  const status = staged.status(matchId);
  if (status.state === "failed") throw fail(`Extraction writer failed: ${status.error.code}. Partial output retained.`);
  for (const name of await fsp.readdir(path.join(out, matchId))) await fsp.rename(path.join(out, matchId, name), path.join(out, name));
  await fsp.rmdir(path.join(out, matchId));
  return { matchId, output: out, source: "extracted", samples, orders, checkpointCoverage, coverageGaps: gaps, status };
}
module.exports = { extract, projectCheckpoint };
