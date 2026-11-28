"use strict";
// node tests/world-growth-benchmark.cjs .test-work/growth-run 600
// SOURCE_ROOT=<archived source directory> selects an unchanged comparison engine.
// RULES_VERSION=17 (default) or 18 selects the explicitly named rules variant.
// node tests/world-growth-benchmark.cjs --compare BEFORE_DIR AFTER_DIR
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { hashJSON } = require("../json-hash.cjs");
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
function compare(beforeDir, afterDir) {
  const rows = dir => fs.readFileSync(path.join(dir, "boundaries.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const before = rows(beforeDir), after = rows(afterDir);
  const rules = dir => read(dir, "fixture.json").rulesVersion ?? 17;
  assert.equal(rules(afterDir), rules(beforeDir), "parity comparison requires the same rules version");
  assert.equal(after.length, before.length);
  before.forEach((row, i) => {
    for (const field of ["time", "observationHashes", "physicalHash", "frameHash"])
      assert.deepEqual(after[i][field], row[field], `boundary ${i + 1}: ${field}`);
  });
  for (const [dir, run] of [[beforeDir, before], [afterDir, after]]) {
    const proof = read(dir, "cache-proof.json");
    assert.equal(proof.exactWorld, true);
    assert.deepEqual(proof.observations, run.at(-1).observationHashes);
    assert.equal(proof.runner, run.at(-1).physicalHash);
  }
  const summary = run => ({
    final: run.at(-1),
    sampledMaxRSS: Math.max(...run.map(row => row.rss)),
    sampledMaxHeap: Math.max(...run.map(row => row.heapUsed)),
    totalAdvanceMs: run.reduce((sum, row) => sum + row.elapsedMs, 0)
  });
  console.log(JSON.stringify({ boundaries: before.length, exactObservationAndNativeParity: true,
    before: summary(before), after: summary(after),
    caches: [beforeDir, afterDir].map(dir => read(dir, "cache-proof.json")) }, null, 2));
}
async function run(out, horizon) {
  if (!out || !Number.isSafeInteger(horizon) || horizon < 1)
    throw new Error("Provide an unused output directory and a positive whole-second horizon.");
  const source = path.resolve(process.env.SOURCE_ROOT || ".");
  const rulesVersion = Number(process.env.RULES_VERSION || 17);
  if (![17, 18, 19].includes(rulesVersion)) throw new Error("RULES_VERSION must be 17, 18 or 19.");
  if (process.env.AUDIT_RECEIVERS && horizon > 60) throw new Error("The readout audit is bounded to 60 simulated seconds.");
  const audit = process.env.AUDIT_RECEIVERS ? require("./helpers/world-growth-audit.cjs")(source) : null;
  const S = require(path.join(source, "system-model.js")), B = require(path.join(source, "system-battle.js"));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "fixture.json"), JSON.stringify({
    version: 2, workload: "orbit-guided-skirmish-growth-v1", rulesVersion, seed: 73129, hiddenSeed: 73, budget: 125,
    hulls: { a: 4, b: 10 }, horizon, forcedInitialTactical: true,
    memory: "Unforced-GC whole-process boundary samples after diagnostic export/hashing; not retained heap or peak RSS.",
    sizes: "UTF-8 JSON bytes per boundary; final cache proof separately measures token snapshot bytes.",
    source: Object.fromEntries(["system-model.js", "system-battle.js", "combat-model.js", "fleet-intelligence.js"].map(file =>
      [file, crypto.createHash("sha256").update(fs.readFileSync(path.join(source, file))).digest("hex")]))
  }, null, 2), { flag: "wx" });
  const w = await require("./helpers/world-growth-fixture.cjs")(S, B, { rulesVersion });
  let boundary = 0, previousJournal = [], previousJournalOrigin;
  while (w.time < horizon && w.phase !== "complete") {
    // Rollouts use the current tactical window (60 s since the commander floor was raised).
    const seconds = S.observe(w, "a").commandLimits.defaultDuration, start = performance.now();
    await S.advance(w, seconds);
    const elapsedMs = performance.now() - start;
    const physical = w.mode === "tactical" ? await S.exportRuntime(w) : null;
    const paths = {
      seen: w.ships.reduce((n, ship) => n + bytes(ship.receivedIntel?.seen || {}), 0),
      flightDeltas: w.engagement?.journal.reduce((n, entry) => n + bytes(entry.flightDeltas), 0) || 0,
      flightStartDelta: w.engagement?.journal.reduce((n, entry) => n + bytes(entry.flightStartDelta), 0) || 0,
      sideContacts: bytes(w.intel.a.contacts) + bytes(w.intel.b.contacts),
      frameLineage: w.tacticalFrame?.contacts.reduce((n, contact) => n + bytes(contact.lineage || []), 0) || 0,
    };
    const row = { boundary: ++boundary, time: w.time, elapsedMs, worldBytes: bytes(w),
      physicalBytes: bytes(physical), paths,
      observationHashes: ["a", "b"].map(side => hashJSON(S.observe(w, side))),
      physicalHash: hashJSON(physical?.runner || null), frameHash: physical?.frameHash,
      ...process.memoryUsage(), seenEntries: w.ships.map(ship => Object.keys(ship.receivedIntel?.seen || {}).length),
      contacts: w.intel.a.contacts.length + w.intel.b.contacts.length };
    const journal = w.engagement?.journal || [];
    if (w.engagement?.originTime !== previousJournalOrigin) previousJournal = [];
    for (let i = 0; i < Math.min(previousJournal.length, journal.length); i++)
      assert.equal(hashJSON(journal[i]), previousJournal[i], "accepted journal entries must not be rewritten or nested into later turns");
    const appended = journal.slice(previousJournal.length);
    row.journal = { originTime: w.engagement?.originTime, entries: journal.length, appendedEntries: appended.length,
      appendedDeltaBytes: appended.reduce((n, entry) => n + bytes(entry.flightDeltas), 0),
      appendedDecisions: appended.reduce((n, entry) => n + entry.decisionSteps.length, 0) };
    previousJournal = journal.map(entry => hashJSON(entry));
    previousJournalOrigin = w.engagement?.originTime;
    if (audit) row.receiverAudit = audit(w);
    fs.appendFileSync(path.join(out, "boundaries.jsonl"), JSON.stringify(row) + "\n");
    console.log(JSON.stringify(row));
    if (w.time < horizon) continue;
    fs.writeFileSync(path.join(out, "final-journal.json"), JSON.stringify(w.engagement));
    fs.writeFileSync(path.join(out, "final-observations.json"), JSON.stringify(["a", "b"].map(side => S.observe(w, side))));
    const saved = { id: crypto.randomUUID(), buildId: "0".repeat(64), schemaVersion: 4, turn: w.turn,
      phase: w.phase, mode: w.mode, stateHash: hashJSON(w), initialState: { turn: 0 }, history: [] };
    const events = [], cache = require("../runtime-cache.cjs").createRuntimeCache({
      logDir: path.resolve(out, "cache"), config: { acceptedBoundaryInterval: 1 }, onEvent: event => events.push(event) });
    const stage = await cache.stage({ saved, world: w, game: S });
    if (!stage) throw new Error("Cache stage deferred.");
    await stage.publish();
    const restored = await cache.load({ saved, game: S });
    assert.ok(restored); assert.equal(hashJSON(restored.world), saved.stateHash);
    fs.writeFileSync(path.join(out, "cache-proof.json"), JSON.stringify({ events, stateHash: saved.stateHash,
      exactWorld: hashJSON(restored.world) === saved.stateHash,
      observations: ["a", "b"].map(side => hashJSON(S.observe(restored.world, side))),
      runner: hashJSON((await S.exportRuntime(restored.world)).runner) }, null, 2));
  }
  assert.ok(w.time >= horizon, "A terminal run cannot establish coverage of the requested horizon.");
}
if (process.argv[2] === "--compare") compare(process.argv[3], process.argv[4]);
else run(process.argv[2], +(process.argv[3] || 420)).catch(error => { console.error(error); process.exitCode = 1; });
