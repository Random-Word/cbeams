"use strict";
// Offline storage-only replay of a recorded successful-write trace. No engine,
// controller, provider, cache restoration or historical advancement is run.
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict");
const Storage = require("../match-storage.cjs"), Records = require("../match-records.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function recordingPlan(final, proof, acceptedHash) {
  const turn = proof.timing.turn, rows = proof.storage;
  assert.equal(rows[0].kind, "state"); assert.equal(rows.at(-1).kind, "state");
  const batches = [];
  for (const record of final.captainDecisions.filter(record => record.turn === turn)) {
    if (!batches.length || batches.at(-1).time !== record.time) batches.push({ time: record.time, records: [] });
    batches.at(-1).records.push(record);
  }
  assert.equal(batches.length, rows.length - 2);
  for (let i = 0; i < batches.length; i++) {
    assert.equal(rows[i + 1].kind, "captain-record");
    assert.equal(Buffer.byteLength(JSON.stringify(batches[i].records)), rows[i + 1].incrementalRecordingBytes);
  }
  const initial = { ...final, captainDecisions: final.captainDecisions.filter(record => record.turn < turn),
    history: final.history.filter(action => !(action.phase === "orders" && action.turn === turn && action.side === "a")),
    executionTiming: final.executionTiming.filter(record => record.turn < turn), turn, stateHash: acceptedHash };
  delete initial.resolutionPending;
  const first = { ...initial, history: final.history, resolutionPending: true };
  return { initial, first, batches, rows };
}
async function retained(dir) {
  let bytes = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    if (entry.isFile()) bytes += (await fs.stat(target)).size;
    else if (entry.isDirectory()) bytes += await retained(target);
  }
  return bytes;
}
async function benchmark(manifestFile, proofFile, cacheFile, output) {
  const dir = path.resolve(output), testRoot = path.resolve(".test-work") + path.sep;
  assert.ok(dir.startsWith(testRoot), "Output must be a new .test-work directory.");
  const started = Date.now(), deadline = started + 120000;
  let maximumSampledRSSBytes = 0;
  await fs.mkdir(dir, { mode: 0o700 });
  const guard = async () => {
    const stat = await fs.statfs(dir);
    maximumSampledRSSBytes = Math.max(maximumSampledRSSBytes, process.memoryUsage().rss);
    assert.ok(stat.bavail * stat.bsize >= 10 * 1024 ** 3, "Keep 10 GiB free.");
    assert.ok(await retained(dir) <= 300 * 1024 ** 2, "New regular output exceeds 300 MiB.");
    assert.ok(process.resourceUsage().maxRSS * 1024 <= 10 * 1024 ** 3, "Own RSS exceeded 10 GiB.");
    assert.ok(Date.now() < deadline, "Storage-only benchmark exceeded 120 seconds.");
  };
  await guard();
  const input = await fs.readFile(manifestFile), proofBytes = await fs.readFile(proofFile), cacheBytes = await fs.readFile(cacheFile);
  const raw = JSON.parse(input), proof = JSON.parse(proofBytes), cache = JSON.parse(cacheBytes);
  assert.equal(raw.storage.version, 1, "Use the retained v1 benchmark fixture, not a converted or live archive.");
  assert.equal(proof.storage.length, 66);
  assert.equal(proof.worldHash, raw.stateHash);
  assert.equal(cache.source.matchId, raw.id);
  assert.equal(cache.source.buildId, raw.buildId);
  assert.match(cache.worldHash, /^[a-f0-9]{64}$/);
  const sourceBaseDir = path.resolve(path.dirname(manifestFile), "..", "match-bases");
  // Already-existing benchmark dependencies stay outside the output budget.
  // ensureBase's verified-object path only stats/reads these files; any attempted
  // base publication is rejected by the symlink directory's privacy check.
  await fs.symlink(await fs.realpath(sourceBaseDir), path.join(dir, "match-bases"), "dir");
  await fs.mkdir(path.join(dir, "matches"), { mode: 0o700 });
  const logical = await Storage.decodeMatch(raw, path.join(dir, "matches", "decode-only.json"));
  const plan = recordingPlan(logical, proof, cache.worldHash), results = [];
  for (const version of [1, 2]) {
    const filename = path.join(dir, "matches", "v" + version + ".json");
    let saved = { ...plan.initial, ...Object.fromEntries(Records.COLLECTIONS.map(key =>
      [key, [...Storage.immutableRecords(plan.initial[key])]])) };
    const setup = await Storage.writeMatch(filename, saved, { version });
    assert.equal(setup.baseWriteBytes, 0);
    const rows = [], begin = performance.now(), cpu = process.cpuUsage();
    const operations = [{ kind: "state", value: plan.first }, ...plan.batches.map(batch => ({ kind: "captain-record", records: batch.records })),
      { kind: "state", value: logical }];
    for (let i = 0; i < operations.length; i++) {
      await guard();
      const operation = operations[i], previous = saved;
      if (operation.records)
        saved = { ...saved, captainDecisions: [...saved.captainDecisions, ...Storage.immutableRecords(operation.records)] };
      else
        saved = { ...operation.value, ...Object.fromEntries(Records.COLLECTIONS.map(key => [key,
          [...previous[key], ...Storage.immutableRecords(operation.value[key].slice(previous[key].length))]])) };
      const changes = Object.fromEntries(Records.COLLECTIONS.map(key =>
        [key, { retain: previous[key].length, append: saved[key].slice(previous[key].length) }]));
      // Delta construction above is measured separately from storage calls.
      const callStart = performance.now();
      const measured = await Storage.writeMatch(filename, saved, { version, expectedHead: Storage.matchHead(previous),
        ...(version === 2 ? { changes } : {}) });
      assert.equal(measured.baseWriteBytes, 0);
      if (version === 1) assert.equal(measured.manifestWriteBytes, proof.storage[i].manifestWriteBytes,
        "Reconstructed v1 write must match the actual archived successful-write trace.");
      rows.push({ ...measured, elapsedMs: performance.now() - callStart });
    }
    const used = process.cpuUsage(cpu), disk = JSON.parse(await fs.readFile(filename)), { storage, ...hydrated } = disk;
    if (version === 2)
      for (const key of Object.keys(storage.collections)) hydrated[key] = await Records.hydrate(filename, storage.collections[key]);
    const { storage: ignored, ...expected } = raw;
    assert.deepEqual(hydrated, expected);
    assert.deepEqual(Storage.storageReference(disk), Storage.storageReference(raw));
    results.push({ version, setup, successfulWrites: rows.length, elapsedMs: performance.now() - begin,
      writeElapsedMs: rows.reduce((n, row) => n + row.elapsedMs, 0), cpuMs: (used.user + used.system) / 1000,
      logicalWriteBytes: rows.reduce((n, row) => n + row.logicalWriteBytes, 0),
      coordinationWriteBytes: rows.reduce((n, row) => n + row.coordinationWriteBytes, 0),
      archiveGrowthBytes: rows.reduce((n, row) => n + row.archiveGrowthBytes, 0),
      prefixValidation: rows.reduce((total, row) => {
        for (const [key, value] of Object.entries(row.prefixValidation || {})) total[key] = (total[key] || 0) + value;
        return total;
      }, {}),
      finalArchiveExact: true, recordedV1WriteSizesExact: version === 1 ? rows.length : null,
      resources: process.resourceUsage(), rows });
  }
  assert.equal(sha(await fs.readFile(manifestFile)), sha(input), "Original manifest changed.");
  assert.equal(sha(await fs.readFile(proofFile)), sha(proofBytes), "Original proof changed.");
  assert.equal(sha(await fs.readFile(cacheFile)), sha(cacheBytes), "Original cache metadata changed.");
  const incrementalRecordingBytes = plan.rows.reduce((n, row) => n + row.incrementalRecordingBytes, 0);
  const result = { scope: "Storage-only reconstruction of actual 66 successful writes; exact batch byte lengths and final logical archive; NOT engine replay or runtime-cache restore.",
    source: { manifest: path.resolve(manifestFile), sha256: sha(input), proofSHA256: sha(proofBytes), cacheSHA256: sha(cacheBytes) },
    incrementalRecordingBytes, results, newRegularOutputBytes: await retained(dir), physicalWriteBytes: null,
    maximumSampledRSSBytes, maximumRSSBytes: process.resourceUsage().maxRSS * 1024, totalElapsedMs: Date.now() - started,
    amplification: results.map(row => ({ version: row.version, recording: row.logicalWriteBytes / incrementalRecordingBytes,
      includingCoordination: (row.logicalWriteBytes + row.coordinationWriteBytes) / incrementalRecordingBytes })) };
  await atomicJSON(path.join(dir, "proof.json"), result); await guard();
  return result;
}
module.exports = { recordingPlan, benchmark };
if (require.main === module) {
  const args = process.argv.slice(2);
  assert.equal(args.length, 4, "Pass read-only final manifest, recorded proof, accepted-cache metadata, and NEW output directory.");
  benchmark(...args).then(result => console.log(JSON.stringify(result.amplification)),
    error => { console.error(error); process.exitCode = 1; });
}
