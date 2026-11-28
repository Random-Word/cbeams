"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const { writeJSON, hashJSON } = require("../json-hash.cjs");
const { decodeMatch } = require("../match-storage.cjs");
const FORMAT = "cbeams-benchmark-world-cache";
function writeComponent(filename, value, { maxBytes = Infinity, guard } = {}) {
  const candidate = filename + ".candidate", digest = crypto.createHash("sha256");
  const fd = fs.openSync(candidate, "wx", 0o600);
  let stats, written = 0, chunks = 0;
  try {
    stats = writeJSON(value, text => {
      const bytes = Buffer.from(text); digest.update(bytes);
      if (written + bytes.length > maxBytes) throw Object.assign(new Error("Benchmark cache exceeds its scratch budget."), { code: "CACHE_BUDGET" });
      if (chunks++ % 256 === 0) guard?.();
      for (let offset = 0; offset < bytes.length;) offset += fs.writeSync(fd, bytes, offset);
      written += bytes.length;
    });
  } finally { fs.closeSync(fd); }
  fs.renameSync(candidate, filename);
  return { file: path.basename(filename), sha256: digest.digest("hex"), ...stats };
}
function publishCache(root, name, world, metadata, expectedHash, options) {
  const worldHash = hashJSON(world);
  if (expectedHash && worldHash !== expectedHash) throw new Error("Refusing to publish a cache with a different full-world hash.");
  const mutable = writeComponent(path.join(root, name + "-mutable.json"),
    { ...world, engagement: { ...world.engagement, runnerCheckpoint: null } }, options);
  const cache = { format: FORMAT, version: 1, ...metadata, worldHash, mutable, warmRuntime: false };
  const filename = path.join(root, name + "-cache.json"), candidate = filename + ".candidate";
  fs.writeFileSync(candidate, JSON.stringify(cache, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(candidate, filename);
  return { filename, cache };
}
async function afterPublished(requiredFiles, diagnostic) {
  if (requiredFiles.some(file => !fs.statSync(file).isFile())) throw new Error("Verified work must be published before optional diagnostics.");
  return diagnostic();
}
function structuralSample(value, limit = 100000) {
  const result = { mode: "Bounded structural occurrences, NOT unique retained identities or an extrapolation.",
    limit, visitedValues: 0, objects: 0, arrays: 0, complete: true };
  function visit(item, depth = 0) {
    if (result.visitedValues >= limit || depth > 128) { result.complete = false; return false; }
    result.visitedValues++;
    if (item && typeof item === "object") {
      if (Array.isArray(item)) {
        result.arrays++;
        for (const child of item) if (!visit(child, depth + 1)) return false;
      } else {
        result.objects++;
        for (const key of Object.keys(item)) if (!visit(item[key], depth + 1)) return false;
      }
    }
    return true;
  }
  visit(value); return result;
}
async function readCache(filename) {
  const root = path.dirname(filename), cache = JSON.parse(fs.readFileSync(filename, "utf8"));
  if (cache.format !== FORMAT || cache.version !== 1 || !/^[a-f0-9]{64}$/.test(cache.worldHash || "") ||
      path.basename(cache.mutable?.file || "") !== cache.mutable?.file ||
      !/^matches\/[a-f0-9-]{36}\.json$/.test(cache.matchFilename || ""))
    throw new Error("Unsupported benchmark-world cache format.");
  const bytes = fs.readFileSync(path.join(root, cache.mutable.file));
  if (bytes.length !== cache.mutable.bytes || crypto.createHash("sha256").update(bytes).digest("hex") !== cache.mutable.sha256)
    throw new Error("Benchmark mutable-component digest differs.");
  const world = JSON.parse(bytes);
  const logical = await decodeMatch({ schemaVersion: 5, kind: "system-match", initialState: null,
    continuation: cache.continuation, storage: cache.storage }, path.resolve(root, cache.matchFilename));
  logical.initialPending = cache.initialPending;
  await require("../system-migration.cjs").verifyMigrationLineage(logical, root);
  if (cache.source?.buildId) {
    const dir = path.join(root, "builds", cache.source.buildId), manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json")));
    const sourceHash = crypto.createHash("sha256");
    for (const name of manifest.files) {
      if (!/^[a-z0-9-]+\.(js|css|html)$/.test(name)) throw new Error("Invalid cached source manifest.");
      sourceHash.update(name + "\0" + fs.readFileSync(path.join(dir, name), "utf8") + "\0");
    }
    if (sourceHash.digest("hex") !== cache.source.buildId) throw new Error("Benchmark pinned-source digest differs.");
  }
  world.engagement.runnerCheckpoint = logical.initialState.engagement.runnerCheckpoint;
  if (hashJSON(world) !== cache.worldHash) throw new Error("Benchmark full-world hash differs.");
  return { world, cache, logical };
}
module.exports = { FORMAT, writeComponent, readCache, structuralSample, publishCache, afterPublished };
