"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { privateDirectory } = require("./durable-store.cjs");
const { cloneJSON } = require("./json-snapshot.js");
const COLLECTIONS = ["history", "captainDecisions", "executionTiming"];
const FORMAT = "cbeams-match-records", VERSION = 1, CHUNK_BYTES = 256 * 1024;
const ownedRecords = new WeakSet();
const fail = (code, message, cause) => Object.assign(new Error(message, cause ? { cause } : undefined), { code });
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const directory = filename => path.resolve(path.dirname(filename), "..", "match-records");
const validRef = ref => ref === null || !!(ref && typeof ref === "object" && !Array.isArray(ref) &&
  Object.keys(ref).length === 3 && /^[a-f0-9]{64}$/.test(ref.hash || "") &&
  Number.isSafeInteger(ref.bytes) && ref.bytes >= 2 && Number.isSafeInteger(ref.count) && ref.count > 0 && ref.count <= 0xffffffff);
function validateCollections(saved) {
  const collections = saved.storage.collections;
  if (!collections || typeof collections !== "object" || Array.isArray(collections) ||
      Object.keys(collections).some(key => !COLLECTIONS.includes(key) || saved[key] !== null || !validRef(collections[key])))
    throw fail("MATCH_STORAGE_FORMAT", "Malformed incremental collection references.");
}
async function load(filename, ref) {
  const target = path.join(directory(filename), ref.hash + ".json");
  let bytes;
  try {
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.size !== ref.bytes) throw fail("MATCH_RECORD_CORRUPT", "Record segment type or length differs.");
    bytes = await fs.readFile(target);
  } catch (cause) {
    if (cause.code === "ENOENT") throw fail("MATCH_RECORD_MISSING", "A referenced immutable record segment is missing.", cause);
    throw cause;
  }
  if (bytes.length !== ref.bytes || hash(bytes) !== ref.hash)
    throw fail("MATCH_RECORD_CORRUPT", "Record segment digest differs.");
  let segment;
  try { segment = JSON.parse(bytes); }
  catch (cause) { throw fail("MATCH_RECORD_CORRUPT", "Record segment is not JSON.", cause); }
  if (!segment || segment.format !== FORMAT || segment.version !== VERSION ||
      Object.keys(segment).some(key => !["format", "version", "previous", "records"].includes(key)) ||
      !Object.hasOwn(segment, "previous") || !validRef(segment.previous) ||
      !Array.isArray(segment.records) || !segment.records.length ||
      (segment.previous?.count ?? 0) >= ref.count ||
      ref.count > (segment.previous?.count ?? 0) + segment.records.length)
    throw fail("MATCH_RECORD_CORRUPT", "Record segment has an invalid chain or retained count.");
  return segment;
}
async function* walk(filename, ref) {
  let current = ref;
  while (current) {
    const segment = await load(filename, current);
    yield { ref: current, segment };
    current = segment.previous;
  }
}
async function hydrate(filename, ref) {
  if (!ref) return [];
  const result = new Array(ref.count);
  for await (const { ref: current, segment } of walk(filename, ref)) {
    const start = segment.previous?.count ?? 0;
    for (let i = start; i < current.count; i++) result[i] = segment.records[i - start];
  }
  return result;
}
async function prefix(filename, ref, count) {
  if (!Number.isSafeInteger(count) || count < 0 || count > (ref?.count ?? 0))
    throw fail("MATCH_RECORD_CHANGE", "Retained record count is outside the committed collection.");
  if (!count) return null;
  let current = ref;
  while (current) {
    const segment = await load(filename, current);
    if (count > (segment.previous?.count ?? 0)) return { ...current, count };
    current = segment.previous;
  }
  throw fail("MATCH_RECORD_CORRUPT", "Record chain does not contain the retained prefix.");
}
async function publish(filename, text) {
  const dir = directory(filename), ref = { hash: hash(text), bytes: Buffer.byteLength(text) };
  await privateDirectory(dir);
  const target = path.join(dir, ref.hash + ".json");
  try {
    const bytes = await fs.readFile(target);
    const stat = await fs.lstat(target);
    if (!stat.isFile() || bytes.length !== ref.bytes || hash(bytes) !== ref.hash)
      throw fail("MATCH_RECORD_CORRUPT", "Existing record segment differs from its digest.");
    return { ref, writtenBytes: 0, growthBytes: 0 };
  } catch (cause) { if (cause.code !== "ENOENT") throw cause; }
  const candidate = path.join(dir, ref.hash + "." + crypto.randomUUID() + ".candidate");
  let published = false;
  try {
    await fs.writeFile(candidate, text, { flag: "wx", mode: 0o400 });
    try { await fs.link(candidate, target); published = true; }
    catch (cause) { if (cause.code !== "EEXIST") throw cause; }
    const stat = await fs.lstat(target), bytes = await fs.readFile(target);
    if (!stat.isFile() || bytes.length !== ref.bytes || hash(bytes) !== ref.hash)
      throw fail("MATCH_RECORD_CORRUPT", "Published record segment differs from its digest.");
  } finally { await fs.rm(candidate, { force: true }); }
  return { ref, writtenBytes: ref.bytes, growthBytes: published ? ref.bytes : 0 };
}
async function append(filename, previous, records) {
  let head = previous, writtenBytes = 0, growthBytes = 0, recordBytes = 0, texts = [], size = 0;
  async function flush() {
    if (!texts.length) return;
    const text = '{"format":"' + FORMAT + '","version":1,"previous":' + JSON.stringify(head) +
      ',"records":[' + texts.join(",") + "]}";
    const saved = await publish(filename, text);
    head = { ...saved.ref, count: (head?.count ?? 0) + texts.length };
    writtenBytes += saved.writtenBytes; growthBytes += saved.growthBytes;
    texts = []; size = 0;
  }
  for (const record of records) {
    const text = JSON.stringify(record) ?? "null", bytes = Buffer.byteLength(text);
    recordBytes += bytes + 1;
    if (texts.length && size + bytes + 1 > CHUNK_BYTES) await flush();
    texts.push(text); size += bytes + 1;
  }
  await flush();
  return { ref: head, writtenBytes, growthBytes, recordBytes };
}
function freezeRecord(copy) {
  const pending = [copy];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    for (const child of Object.values(value)) if (child && typeof child === "object") pending.push(child);
    Object.freeze(value);
  }
  if (copy && typeof copy === "object") ownedRecords.add(copy);
  return copy;
}
function isOwned(record) {
  return record === null || typeof record === "string" || typeof record === "boolean" ||
    typeof record === "number" && Number.isFinite(record) || !!record && typeof record === "object" && ownedRecords.has(record);
}
function commitRecords(records) {
  return Array.from(records, record => isOwned(record) ? record : freezeRecord(record === undefined ? null : cloneJSON(record)));
}
function immutableRecords(records) {
  return Object.freeze(commitRecords(records));
}
module.exports = { COLLECTIONS, validateCollections, hydrate, prefix, append, immutableRecords, directory, validRef, walk, load,
  commitRecords, isOwned };
