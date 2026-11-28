"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { atomicJSON, privateDirectory, readJSON } = require("./durable-store.cjs");
const Records = require("./match-records.cjs");
const FORMAT = "cbeams-system-match", VERSION = 1, INCREMENTAL_VERSION = 2;
const verifiedBases = new WeakMap();
const heads = new WeakMap();
// Only current recording prefixes are cached, never worlds or historical heads.
// Eviction changes performance only: disk hydration/value checks remain authoritative.
const prefixes = new Map(), PREFIX_BYTES = 8 * 1024 * 1024, PREFIX_RECORDS = 32768, PREFIX_MATCHES = 4;
const error = (code, message, cause) => Object.assign(new Error(message, cause ? { cause } : undefined), { code });
const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const recordText = value => JSON.stringify(value) ?? "null";
function storageReference(saved) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved))
    throw error("MATCH_STORAGE_FORMAT", "Unsupported or malformed match storage envelope; no archive was changed.");
  if (!Object.hasOwn(saved, "storage")) return null;
  const s = saved.storage, base = s?.base;
  const incremental = s?.version === INCREMENTAL_VERSION;
  if (s?.format !== FORMAT || ![VERSION, INCREMENTAL_VERSION].includes(s.version) || saved.kind !== "system-match" ||
      !(incremental ? [3, 4, 5].includes(saved.schemaVersion) : saved.schemaVersion === 5) ||
      Object.keys(s).some(k => !(incremental ? ["format", "version", "base", "collections"] : ["format", "version", "base"]).includes(k)) ||
      !(incremental && saved.schemaVersion !== 5 && base === null ||
        base && saved.initialState === null && Object.keys(base).length === 2 &&
        Object.keys(base).every(k => ["hash", "bytes"].includes(k)) &&
        /^[a-f0-9]{64}$/.test(base.hash || "") && Number.isSafeInteger(base.bytes) && base.bytes >= 2))
    throw error("MATCH_STORAGE_FORMAT", "Unsupported or malformed match storage envelope; no archive was changed.");
  if (incremental) Records.validateCollections(saved);
  return base;
}
const baseDirectory = filename => path.resolve(path.dirname(filename), "..", "match-bases");
const baseFilename = (dir, ref) => path.join(dir, ref.hash + ".json");
const identity = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
async function baseStat(filename, ref) {
  let stat;
  try { stat = await fs.lstat(filename); }
  catch (cause) {
    if (cause.code !== "ENOENT") throw cause;
    throw error("MATCH_BASE_MISSING", "The immutable match base is missing; restore the original digest-addressed base.", cause);
  }
  if (!stat.isFile() || stat.size !== ref.bytes)
    throw error("MATCH_BASE_CORRUPT", "Immutable match base type or byte length differs from its manifest.");
  return stat;
}
async function baseBytes(filename, ref) {
  const stat = await baseStat(filename, ref), bytes = await fs.readFile(filename);
  if (bytes.length !== ref.bytes || digest(bytes) !== ref.hash)
    throw error("MATCH_BASE_CORRUPT", "Immutable match base digest differs from its manifest.");
  return { bytes, identity: identity(stat) };
}
function remember(base, dir, ref, statIdentity) {
  if (!verifiedBases.has(base)) verifiedBases.set(base, new Map());
  verifiedBases.get(base).set(dir, { ref, identity: statIdentity });
}
async function decodeMatch(saved, filename) {
  const ref = storageReference(saved);
  if (!Object.hasOwn(saved, "storage")) return saved;
  const { storage, ...logical } = saved;
  if (ref) {
    const dir = baseDirectory(filename), loaded = await baseBytes(baseFilename(dir, ref), ref);
    let base;
    try { base = JSON.parse(loaded.bytes); }
    catch (cause) { throw error("MATCH_BASE_CORRUPT", "Immutable match base is not valid JSON.", cause); }
    if (!base || typeof base !== "object" || Array.isArray(base) || saved.continuation?.stateHash !== ref.hash)
      throw error("MATCH_BASE_CORRUPT", "Immutable match base does not match its continuation state hash.");
    logical.initialState = base;
    remember(base, dir, ref, loaded.identity);
  }
  if (storage.version === INCREMENTAL_VERSION)
    for (const key of Object.keys(storage.collections)) logical[key] = await Records.hydrate(filename, storage.collections[key]);
  return logical;
}
async function readMatch(filename) {
  const text = await fs.readFile(filename, "utf8"), raw = parseHead(text), logical = await decodeMatch(raw, filename);
  const head = digest(text);
  if (raw.storage?.version === INCREMENTAL_VERSION) {
    const collections = {};
    let bytes = 0;
    for (const key of Records.COLLECTIONS) if (Array.isArray(logical[key])) {
      logical[key] = Records.commitRecords(logical[key]);
      collections[key] = logical[key];
      for (const record of logical[key]) bytes += Buffer.byteLength(JSON.stringify(record) ?? "null") + 1;
    }
    rememberPrefixes(filename, head, collections, bytes);
  }
  heads.set(logical, head);
  return logical;
}
async function ensureBase(filename, saved) {
  const base = saved.initialState, dir = baseDirectory(filename);
  // Service snapshots deliberately share only this verified immutable object.
  const cached = verifiedBases.get(base)?.get(dir);
  if (cached) {
    const target = baseFilename(dir, cached.ref), stat = await baseStat(target, cached.ref);
    if (identity(stat) !== cached.identity) {
      const checked = await baseBytes(target, cached.ref);
      cached.identity = checked.identity;
    }
    if (saved.continuation?.stateHash !== cached.ref.hash)
      throw error("MATCH_BASE_CONFLICT", "The continuation hash conflicts with its immutable match base.");
    return { ref: cached.ref, writtenBytes: 0, growthBytes: 0 };
  }
  const text = JSON.stringify(base), ref = { hash: digest(text), bytes: Buffer.byteLength(text) };
  if (saved.continuation?.stateHash !== ref.hash)
    throw error("MATCH_BASE_CONFLICT", "The initial state differs from its continuation hash; nothing was published.");
  await privateDirectory(dir);
  const target = baseFilename(dir, ref);
  try {
    const loaded = await baseBytes(target, ref);
    remember(base, dir, ref, loaded.identity);
    return { ref, writtenBytes: 0, growthBytes: 0 };
  } catch (cause) { if (cause.code !== "MATCH_BASE_MISSING") throw cause; }
  const candidate = path.join(dir, ref.hash + "." + crypto.randomUUID() + ".candidate");
  let published = false;
  try {
    await fs.writeFile(candidate, text, { flag: "wx", mode: 0o400 });
    try { await fs.link(candidate, target); published = true; }
    catch (cause) { if (cause.code !== "EEXIST") throw cause; }
    const checked = await baseStat(target, ref);
    if (!published) await baseBytes(target, ref);
    remember(base, dir, ref, identity(checked));
  } finally { await fs.rm(candidate, { force: true }); }
  return { ref, writtenBytes: ref.bytes, growthBytes: published ? ref.bytes : 0 };
}
function matchHead(saved) { return heads.get(saved); }
function rememberPrefixes(filename, head, collections, bytes) {
  const key = path.resolve(filename);
  prefixes.delete(key);
  const count = Object.values(collections).reduce((n, records) => n + records.length, 0);
  if (bytes > PREFIX_BYTES || count > PREFIX_RECORDS) return;
  const owned = Object.fromEntries(Object.entries(collections).map(([name, records]) =>
    [name, Object.freeze(records.slice())]));
  prefixes.set(key, { head, collections: owned, bytes });
  while (prefixes.size > PREFIX_MATCHES || [...prefixes.values()].reduce((n, entry) => n + entry.bytes, 0) > PREFIX_BYTES)
    prefixes.delete(prefixes.keys().next().value);
}
function parseHead(bytes) {
  try { return JSON.parse(bytes); }
  catch (cause) { throw error("MATCH_STORAGE_FORMAT", "The match manifest is not valid JSON.", cause); }
}
async function readHead(filename) {
  try {
    const bytes = await fs.readFile(filename), saved = parseHead(bytes);
    storageReference(saved);
    return { saved, head: digest(bytes), bytes: bytes.length };
  } catch (cause) {
    if (cause.code === "ENOENT") return { saved: null, head: null, bytes: 0 };
    throw cause;
  }
}
async function incrementalCollections(filename, saved, previous, changes, previousHead) {
  if (changes !== undefined && (!changes || typeof changes !== "object" || Array.isArray(changes) ||
      Object.keys(changes).some(key => !Records.COLLECTIONS.includes(key))))
    throw error("MATCH_RECORD_CHANGE", "Only the three recording collections accept retain/append operations.");
  const collections = {}, committed = {}, envelope = { ...saved };
  const cached = prefixes.get(path.resolve(filename)), provenance = cached?.head === previousHead ? cached : null;
  const validation = { retainedReferenceChecks: 0, retainedValueChecks: 0, hydratedRecords: 0 };
  let writtenBytes = 0, growthBytes = 0, recordBytes = provenance?.bytes ?? 0;
  for (const key of Records.COLLECTIONS) {
    if (!Object.hasOwn(saved, key) || !Array.isArray(saved[key])) {
      if (changes && Object.hasOwn(changes, key)) throw error("MATCH_RECORD_CHANGE", "A changed collection must be an array.");
      continue;
    }
    let ref = previous?.storage?.version === INCREMENTAL_VERSION ? previous.storage.collections[key] ?? null : null;
    let old = provenance?.collections[key];
    if (!old) {
      old = previous?.storage?.version === INCREMENTAL_VERSION && Object.hasOwn(previous.storage.collections, key) ?
        await Records.hydrate(filename, ref) : [];
      validation.hydratedRecords += old.length;
      old = Records.commitRecords(old);
      for (const record of old) recordBytes += Buffer.byteLength(JSON.stringify(record) ?? "null") + 1;
    }
    let change = changes?.[key];
    if (changes && Object.hasOwn(changes, key)) {
      if (!change || typeof change !== "object" || Array.isArray(change) ||
          Object.keys(change).some(k => !["retain", "append"].includes(k)) ||
          !Number.isSafeInteger(change.retain) || change.retain < 0 || change.retain > (ref?.count ?? 0) ||
          !Array.isArray(change.append) || saved[key].length !== change.retain + change.append.length)
        throw error("MATCH_RECORD_CHANGE", "Invalid explicit collection change.");
      for (let i = 0; i < change.append.length; i++)
        if (recordText(saved[key][change.retain + i]) !== recordText(change.append[i]))
          throw error("MATCH_RECORD_CHANGE", "Appended records differ from the supplied logical match.");
      for (let i = 0; i < change.retain; i++) {
        validation.retainedReferenceChecks++;
        if (saved[key][i] === old[i] && Records.isOwned(old[i])) continue;
        validation.retainedValueChecks++;
        if (recordText(saved[key][i]) !== recordText(old[i]))
          throw Object.assign(error("MATCH_RECORD_PREFIX", "The retained prefix differs from the committed match; revise retain/append or omit the hint."),
            { collection: key, index: i });
      }
      if (ref && change.retain) await Records.load(filename, ref);
    } else {
      let retain = 0;
      while (retain < old.length && retain < saved[key].length) {
        validation.retainedReferenceChecks++;
        if (saved[key][retain] !== old[retain] || !Records.isOwned(old[retain])) {
          validation.retainedValueChecks++;
          if (recordText(old[retain]) !== recordText(saved[key][retain])) break;
        }
        retain++;
      }
      change = { retain, append: saved[key].slice(retain) };
    }
    const detached = Records.commitRecords(change.append);
    const retained = old.slice(0, change.retain);
    for (let i = 0; i < retained.length; i++)
      if (Records.isOwned(saved[key][i])) retained[i] = saved[key][i];
    committed[key] = [...retained, ...detached];
    if (change.retain !== (ref?.count ?? 0)) ref = await Records.prefix(filename, ref, change.retain);
    const appended = await Records.append(filename, ref, detached);
    collections[key] = appended.ref;
    writtenBytes += appended.writtenBytes; growthBytes += appended.growthBytes;
    recordBytes += appended.recordBytes;
    envelope[key] = null;
  }
  return { collections, committed, envelope, writtenBytes, growthBytes, recordBytes, validation };
}
async function writeLocked(filename, saved, options) {
  const { writeJSON = atomicJSON, changes, upgrade = false } = options;
  if (!saved || typeof saved !== "object" || Array.isArray(saved))
    throw error("MATCH_STORAGE_FORMAT", "Expected a logical match object before writing.");
  if (Object.hasOwn(saved, "storage")) throw error("MATCH_STORAGE_FORMAT", "Hydrate the stored match before updating it.");
  const previous = await readHead(filename);
  const version = options.version ?? (previous.saved?.storage?.version === INCREMENTAL_VERSION ? INCREMENTAL_VERSION : VERSION);
  if (![VERSION, INCREMENTAL_VERSION].includes(version) ||
      previous.saved?.storage?.version === INCREMENTAL_VERSION && version !== INCREMENTAL_VERSION)
    throw error("MATCH_STORAGE_FORMAT", "Unsupported storage version or attempted incremental downgrade.");
  if (version === INCREMENTAL_VERSION && (saved.kind !== "system-match" || ![3, 4, 5].includes(saved.schemaVersion)))
    throw error("MATCH_STORAGE_FORMAT", "Incremental storage requires a supported logical system match.");
  if (version === INCREMENTAL_VERSION && previous.saved && previous.saved.storage?.version !== INCREMENTAL_VERSION && !upgrade)
    throw error("MATCH_UPGRADE_REQUIRED", "Existing archives require an explicit incremental conversion.");
  const expected = Object.hasOwn(options, "expectedHead") ? options.expectedHead : matchHead(saved);
  if (version === INCREMENTAL_VERSION && previous.saved && expected === undefined)
    throw error("MATCH_HEAD_REQUIRED", "An existing incremental match requires its expected committed head.");
  if (expected !== undefined && expected !== previous.head)
    throw error("MATCH_HEAD_CONFLICT", "The match head changed; reload before writing.");
  let envelope = saved, baseBytesWritten = 0, baseGrowthBytes = 0;
  if (saved.kind === "system-match" && saved.schemaVersion === 5) {
    if (!saved.initialState || typeof saved.initialState !== "object" || Array.isArray(saved.initialState))
      throw error("MATCH_BASE_CONFLICT", "Continuation storage requires its complete initial state.");
    const ensured = await ensureBase(filename, saved);
    baseBytesWritten = ensured.writtenBytes;
    baseGrowthBytes = ensured.growthBytes;
    envelope = { ...saved, initialState: null, storage: { format: FORMAT, version: VERSION, base: ensured.ref } };
  }
  let segmentWriteBytes = 0, segmentGrowthBytes = 0, records;
  if (version === INCREMENTAL_VERSION) {
    records = await incrementalCollections(filename, saved, previous.saved, changes, previous.head);
    envelope = { ...records.envelope, ...(saved.schemaVersion === 5 ? { initialState: null } : {}),
      storage: { format: FORMAT, version, base: envelope.storage?.base ?? null, collections: records.collections } };
    segmentWriteBytes = records.writtenBytes; segmentGrowthBytes = records.growthBytes;
  } else if (changes !== undefined) throw error("MATCH_RECORD_CHANGE", "Incremental changes require version 2.");
  const compact = version === INCREMENTAL_VERSION || saved.schemaVersion === 5;
  const text = JSON.stringify(envelope, null, compact ? undefined : 2) + "\n", manifestBytes = Buffer.byteLength(text), head = digest(text);
  let publicationWarning;
  try { await writeJSON(filename, envelope, { compact }); }
  catch (cause) {
    // A custom publisher can fail after rename. Never tell the caller to roll back
    // when the exact intended head is already visible.
    let observed;
    try { observed = await readHead(filename); }
    catch { throw error("MATCH_COMMIT_UNCERTAIN", "Manifest publication failed and its outcome cannot be reconciled.", cause); }
    if (observed.head !== head) throw cause;
    publicationWarning = cause.code || "MATCH_POST_COMMIT";
  }
  let provenanceWarning;
  try { if (records) rememberPrefixes(filename, head, records.committed, records.recordBytes); }
  catch { prefixes.delete(path.resolve(filename)); provenanceWarning = "MATCH_PROVENANCE_CACHE"; }
  heads.set(saved, head);
  return { logicalWriteBytes: baseBytesWritten + segmentWriteBytes + manifestBytes, baseWriteBytes: baseBytesWritten,
    segmentWriteBytes, manifestWriteBytes: manifestBytes,
    archiveGrowthBytes: manifestBytes - previous.bytes + baseGrowthBytes + segmentGrowthBytes, head,
    ...(records ? { prefixValidation: records.validation } : {}),
    ...(provenanceWarning ? { provenanceWarning } : {}),
    ...(publicationWarning ? { publicationWarning } : {}) };
}
async function claimWriter(lockFile) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return await fs.open(lockFile, "wx", 0o600); }
    catch (cause) {
      if (cause.code !== "EEXIST") throw cause;
      let marker;
      try { marker = await fs.open(lockFile + ".reclaim", "wx", 0o600); }
      catch (claim) {
        if (claim.code !== "EEXIST") throw claim;
        throw error("MATCH_STORAGE_LOCKED", "Match writer recovery is in progress; inspect an abandoned recovery marker.", claim);
      }
      try {
        let owner;
        try { owner = await readJSON(lockFile, true); }
        catch (readError) { throw error("MATCH_STORAGE_LOCKED", "Match writer ownership cannot be verified; inspect its storage lock.", readError); }
        if (!owner) continue;
        if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0)
          throw error("MATCH_STORAGE_LOCKED", "Malformed match writer ownership; inspect its storage lock.");
        try { process.kill(owner.pid, 0); }
        catch (probe) {
          if (probe.code !== "ESRCH") throw error("MATCH_STORAGE_LOCKED", "Match writer ownership cannot be verified.", probe);
          await fs.unlink(lockFile);
          continue;
        }
        throw error("MATCH_STORAGE_LOCKED", "Another process owns this match.");
      } finally { await marker.close(); await fs.unlink(lockFile + ".reclaim"); }
    }
  }
  throw error("MATCH_STORAGE_LOCKED", "Could not acquire match writer ownership.");
}
// Explicit changes verify retained records against storage-owned frozen copies.
// Owned immutable identity permits cheap reference checks; cloned/mutable records
// receive value checks. Detach new records with immutableRecords for the fast path,
// never freeze a live executionTiming accumulator.
// Atomic publication is process-crash safe, not a power-loss/fsync guarantee.
async function writeMatch(filename, saved, options = {}) {
  const lockFile = path.join(await fs.realpath(path.dirname(filename)), path.basename(filename) + ".storage-lock");
  const handle = await claimWriter(lockFile);
  let committed = false, result;
  try {
    const ownership = JSON.stringify({ pid: process.pid, id: crypto.randomUUID() });
    await handle.writeFile(ownership);
    result = await writeLocked(filename, saved, options); committed = true;
    result.coordinationWriteBytes = Buffer.byteLength(ownership);
  } finally {
    try { await handle.close(); await fs.unlink(lockFile); }
    catch (cause) {
      if (!committed) throw cause;
      result.ownershipWarning = cause.code || "MATCH_POST_COMMIT";
    }
  }
  return result;
}
async function storageReferences(saved, filename) {
  const base = storageReference(saved), references = [];
  if (base) references.push({ kind: "base", ...base, filename: baseFilename(baseDirectory(filename), base) });
  if (saved.storage?.version === INCREMENTAL_VERSION) {
    for (const ref of Object.values(saved.storage.collections))
      for await (const { ref: current } of Records.walk(filename, ref))
        references.push({ kind: "records", ...current, filename: path.join(Records.directory(filename), current.hash + ".json") });
  }
  return references;
}
module.exports = { FORMAT, VERSION, INCREMENTAL_VERSION, storageReference, storageReferences, readMatch, decodeMatch, writeMatch,
  matchHead, immutableRecords: Records.immutableRecords };
