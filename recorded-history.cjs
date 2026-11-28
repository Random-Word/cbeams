"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { privateDirectory, atomicJSON } = require("./durable-store.cjs");
const VERSION = 1, PAGE_BYTES = 24 * 1024, RESPONSE_BYTES = 64 * 1024;
const DEFAULTS = { maxBoundaries: 512, maxSnapshotBytes: 8 * 1024 * 1024,
  maxPendingBytes: 16 * 1024 * 1024, maxStorageBytes: 128 * 1024 * 1024, maxNodes: 200000 };
const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function *ownKeys(value) { for (const key in value) if (Object.hasOwn(value, key)) yield key; }
function *stringTokens(value, budget) {
  if (value.length > budget.maxBytes)
    throw fail("HISTORY_CAPACITY", "Observation string exceeds the finite snapshot credit.");
  if (value.length <= 4096) { yield JSON.stringify(value); return; }
  yield '"';
  for (let at = 0; at < value.length;) {
    let end = Math.min(at + 4096, value.length);
    if (end < value.length && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff &&
        value.charCodeAt(end) >= 0xdc00 && value.charCodeAt(end) <= 0xdfff) end--;
    yield JSON.stringify(value.slice(at, end)).slice(1, -1); at = end;
  }
  yield '"';
}
function *jsonTokens(value, budget, active = new Set(), depth = 0) {
  if (++budget.nodes > budget.maxNodes || depth > 96)
    throw fail("HISTORY_CAPACITY", "Observation exceeds the finite node/depth credit; nothing was truncated.");
  if (!value || typeof value !== "object") {
    if (typeof value === "string") { yield *stringTokens(value, budget); return; }
    yield JSON.stringify(value) ?? "null"; return;
  }
  if (active.has(value)) throw fail("HISTORY_FORMAT", "Canonical observation must be acyclic JSON.");
  active.add(value);
  const array = Array.isArray(value);
  yield array ? "[" : "{";
  let count = 0;
  for (const key of array ? value.keys() : ownKeys(value)) {
    const item = value[key];
    if (!array && (item === undefined || typeof item === "function" || typeof item === "symbol")) continue;
    if (count++) yield ",";
    if (!array) { yield *stringTokens(key, budget); yield ":"; }
    yield *jsonTokens(item, budget, active, depth + 1);
  }
  yield array ? "]" : "}";
  active.delete(value);
}
function encodeObservation(observation, limits) {
  if (!observation || typeof observation !== "object" || Array.isArray(observation))
    throw fail("HISTORY_FORMAT", "Canonical observation must be a JSON object.");
  const blobs = new Map(), fields = [], pages = [];
  const budget = { nodes: 0, maxNodes: limits.maxNodes, maxBytes: limits.maxSnapshotBytes };
  let sourceBytes = 2;
  function blob(bytes) { const hash = digest(bytes); blobs.set(hash, bytes); return hash; }
  for (const field of ownKeys(observation)) {
    if (observation[field] === undefined) continue;
    if (fields.length >= 256 || Buffer.byteLength(field) > 256)
      throw fail("HISTORY_CAPACITY", "Observation exceeds the finite top-level field credit.");
    sourceBytes += Buffer.byteLength(JSON.stringify(field)) + 1 + (fields.length ? 1 : 0);
    const firstPage = pages.length;
    let pending = Buffer.alloc(PAGE_BYTES), used = 0, offset = 0;
    const emit = () => {
      const bytes = Buffer.alloc(used);
      pending.copy(bytes, 0, 0, used);
      pages.push({ field, offset, bytes: used, hash: blob(bytes) });
      offset += used; pending = Buffer.alloc(PAGE_BYTES); used = 0;
    };
    for (const token of jsonTokens(observation[field], budget)) {
      const bytes = Buffer.from(token);
      sourceBytes += bytes.length;
      if (sourceBytes > limits.maxSnapshotBytes)
        throw fail("HISTORY_CAPACITY", "Observation exceeds the finite snapshot byte credit; nothing was truncated.");
      for (let at = 0; at < bytes.length;) {
        const n = Math.min(PAGE_BYTES - used, bytes.length - at);
        bytes.copy(pending, used, at, at + n); used += n; at += n;
        if (used === PAGE_BYTES) emit();
      }
    }
    if (used) emit();
    fields.push({ field, firstPage, pages: pages.length - firstPage, bytes: offset });
  }
  if (!fields.length) throw fail("HISTORY_FORMAT", "Canonical observations require at least one field.");
  const groups = [];
  for (let at = 0; at < pages.length; at += 64) {
    const bytes = Buffer.from(JSON.stringify(pages.slice(at, at + 64)));
    if (bytes.length > PAGE_BYTES) throw fail("HISTORY_CAPACITY", "Observation page manifest exceeds its byte credit.");
    groups.push(blob(bytes));
  }
  const root = { version: VERSION, fields, groups, pages: pages.length, sourceBytes };
  const rootBytes = Buffer.from(JSON.stringify(root));
  if (rootBytes.length > PAGE_BYTES) throw fail("HISTORY_CAPACITY", "Observation manifest exceeds its byte credit.");
  const rootHash = blob(rootBytes);
  return { blobs, rootHash, pages: pages.length, sourceBytes };
}
function createRecordedHistory({ directory, limits = {}, writeBlob } = {}) {
  limits = { ...DEFAULTS, ...limits };
  for (const key of Object.keys(limits))
    if (!Object.hasOwn(DEFAULTS, key) || !Number.isSafeInteger(limits[key]) || limits[key] < 1 ||
        limits[key] > DEFAULTS[key]) throw new TypeError(`Invalid history limit ${key}.`);
  let sessionId = crypto.randomUUID();
  const known = new Set();
  const dir = path.join(directory, "accepted"), indexFile = path.join(dir, "index.json");
  let rows = [], loadError = null, retainedBytes = 0;
  try {
    const saved = JSON.parse(require("node:fs").readFileSync(indexFile, "utf8"));
    if (saved.version !== VERSION || !/^[a-f0-9-]{36}$/.test(saved.sessionId || "") || !Array.isArray(saved.rows) ||
        saved.rows.length > limits.maxBoundaries || saved.rows.some((row, i) => !row || row.sequence !== i ||
          !Number.isFinite(row.availableAt) || !["pending", "recorded", "gap"].includes(row.status)))
      throw fail("HISTORY_CORRUPT", "Unsupported accepted history index.");
    sessionId = saved.sessionId;
    rows = saved.rows.map(row => row.status === "pending" ? { ...row, status: "gap",
      error: { code: "HISTORY_INTERRUPTED", message: "This history page write was interrupted before publication." } } : row);
    for (const name of require("node:fs").readdirSync(dir)) if (/^[a-f0-9]{64}\.json$/.test(name)) {
      const info = require("node:fs").lstatSync(path.join(dir, name));
      if (info.isFile() && !info.isSymbolicLink()) { known.add(name.slice(0, -5)); retainedBytes += info.size; }
    }
  } catch (error) {
    if (error.code !== "ENOENT") loadError = { code: "HISTORY_WRITE_FAILED", message: diagnostic(error) };
  }
  let tail = Promise.resolve(), pendingBytes = 0, storageBytes = retainedBytes, storageReservedBytes = retainedBytes,
    logicalBytes = rows.reduce((total, row) => total + (row.sourceBytes || 0), 0), lastIdentity, overflow = null;
  let writeError = loadError, closed = false;
  async function put(hash, bytes) {
    if (writeBlob) return writeBlob(path.join(dir, hash + ".json"), bytes);
    try { await fs.writeFile(path.join(dir, hash + ".json"), bytes, { flag: "wx", mode: 0o600 }); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      await readBlob(hash);
    }
  }
  function record({ identity, time, turn, phase, observation }) {
    if (identity === lastIdentity || rows.some(row => row.boundaryId === identity)) return;
    lastIdentity = identity;
    if (!Number.isFinite(time) || time < 0 || !Number.isSafeInteger(turn) || turn < 0 ||
        typeof identity !== "string" || !identity || identity.length > 128 ||
        typeof phase !== "string" || phase.length > 32)
      throw new TypeError("History requires canonical accepted boundary labels.");
    if (closed || rows.length === limits.maxBoundaries) {
      overflow ||= { reason: closed ? "HISTORY_CLOSED" : "HISTORY_CAPACITY", count: 0, first: { time, turn, boundaryId: identity } };
      overflow.count++; overflow.last = { time, turn, boundaryId: identity }; return;
    }
    const row = { sequence: rows.length, boundaryId: identity, availableAt: time, turn, phase, status: "pending" };
    rows.push(row);
    let encoded;
    try {
      if (loadError) throw fail(loadError.code, loadError.message);
      encoded = encodeObservation(typeof observation === "function" ? observation() : observation, limits);
      for (const hash of encoded.blobs.keys()) if (known.has(hash)) encoded.blobs.delete(hash);
      const added = [...encoded.blobs.values()].reduce((n, bytes) => n + bytes.length, 0);
      if (pendingBytes + added > limits.maxPendingBytes || storageReservedBytes + pendingBytes + added > limits.maxStorageBytes)
        throw fail("HISTORY_CAPACITY", "History storage/queue credits exhausted; accepted gameplay was not rolled back.");
      pendingBytes += added; row.pages = encoded.pages; row.sourceBytes = encoded.sourceBytes;
      logicalBytes += encoded.sourceBytes;
      const job = async () => {
        try {
          await privateDirectory(directory); await privateDirectory(dir);
          for (const [hash, bytes] of encoded.blobs) {
            if (known.has(hash)) continue;
            // A failed write can leave bytes on disk; never reclaim its credit optimistically.
            storageReservedBytes += bytes.length;
            await put(hash, bytes); known.add(hash); storageBytes += bytes.length;
          }
          row.root = encoded.rootHash; row.status = "recorded";
          await atomicJSON(indexFile, { version: VERSION, sessionId, rows }, { compact: true });
        } catch (error) {
          writeError = { code: "HISTORY_WRITE_FAILED", message: diagnostic(error) };
          row.status = "gap"; row.error = { ...writeError };
        } finally { pendingBytes -= added; }
      };
      tail = tail.then(job);
    } catch (error) {
      row.status = "gap"; row.error = { code: String(error.code || "HISTORY_CAPTURE_FAILED").slice(0, 64), message: diagnostic(error) };
    }
  }
  function coverage() {
    return { scope: "side-scoped accepted boundary observations", sessionId,
      priorHostHistory: "retained in the accepted history index; unavailable pages report a gap",
      supplementalEvidence: "not recorded: evidencePages handles remain live-generation-only; this API records the canonical observation, not raw evidence pages",
      interpolation: false, recordingClosed: closed,
      epochBasis: "availableAt is the actual accepted boundary simulation epoch, never an evidence origin epoch",
      horizon: rows.length ? { first: rows[0].availableAt, last: overflow?.last.time ?? rows.at(-1).availableAt } : null,
      samples: rows.length, recorded: rows.filter(r => r.status === "recorded").length,
      pending: rows.filter(r => r.status === "pending").length,
      gaps: rows.filter(r => r.status === "gap").length, overflow,
      lastWriteError: writeError, pendingBytes, storageBytes, storageReservedBytes, logicalBytes,
      limits: { ...limits, pageBytes: PAGE_BYTES, responseBytes: RESPONSE_BYTES } };
  }
  function cursor(row, page) {
    return Buffer.from(JSON.stringify({ sessionId, sequence: row.sequence, page })).toString("base64url");
  }
  function parseCursor(text) {
    if (typeof text !== "string" || text.length > 256 || !/^[A-Za-z0-9_-]+$/.test(text))
      throw fail("HISTORY_CURSOR", "Malformed history cursor.");
    let value;
    try { value = JSON.parse(Buffer.from(text, "base64url").toString()); } catch {}
    if (!value || value.sessionId !== sessionId || !Number.isSafeInteger(value.sequence) ||
        !Number.isSafeInteger(value.page) || value.page < 0 ||
        Object.keys(value).sort().join() !== "page,sequence,sessionId")
      throw fail("HISTORY_CURSOR", "Cursor is not part of this own live history.");
    return value;
  }
  async function readBlob(hash) {
    if (!/^[a-f0-9]{64}$/.test(hash || "")) throw fail("HISTORY_CORRUPT", "Invalid history content reference.", 503);
    const filename = path.join(dir, hash + ".json");
    try {
      const info = await fs.lstat(filename);
      if (!info.isFile() || info.isSymbolicLink() || info.size > PAGE_BYTES ||
          process.platform !== "win32" && (info.uid !== process.getuid() || info.mode & 0o077))
        throw new Error("History page type/size differs.");
      const bytes = await fs.readFile(filename);
      if (digest(bytes) !== hash) throw new Error("History page digest differs.");
      return bytes;
    } catch (error) { throw fail("HISTORY_CORRUPT", error.message, 503); }
  }
  async function read(query = {}) {
    if (!query || typeof query !== "object" || Array.isArray(query) ||
        Object.keys(query).some(k => !["from", "to", "asOf", "after", "limit", "sequence", "cursor"].includes(k)))
      throw fail("HISTORY_QUERY", "Unknown history query field; perspective is fixed by player authorization.");
    for (const key of ["from", "to", "asOf"])
      if (query[key] !== undefined && (!Number.isFinite(query[key]) || query[key] < 0))
        throw fail("HISTORY_QUERY", "History epochs must be finite nonnegative numbers.");
    if (query.from !== undefined && query.to !== undefined && query.from > query.to ||
        query.asOf !== undefined && (query.from !== undefined || query.to !== undefined))
      throw fail("HISTORY_QUERY", "Choose an ordered epoch range or asOf, not both.");
    const limit = query.limit ?? 32, after = query.after ?? -1;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32 ||
        !Number.isSafeInteger(after) || after < -1 || after >= limits.maxBoundaries)
      throw fail("HISTORY_QUERY", "Use limit 1..32 and a valid after sequence.");
    if (query.cursor !== undefined || query.sequence !== undefined) {
      if (Object.keys(query).some(k => !["cursor", "sequence"].includes(k)) ||
          query.cursor !== undefined && query.sequence !== undefined)
        throw fail("HISTORY_QUERY", "A snapshot page takes only its sequence or continuation cursor.");
      const position = query.cursor !== undefined ? parseCursor(query.cursor) : { sequence: query.sequence, page: 0 };
      if (!Number.isSafeInteger(position.sequence) || position.sequence < 0)
        throw fail("HISTORY_QUERY", "Snapshot sequence must be a nonnegative integer.");
      const row = rows[position.sequence];
      if (!row) throw fail("HISTORY_UNAVAILABLE", "This exact sampled boundary is not captured in this own live history.", 404);
      if (row.status !== "recorded") throw fail(row.status === "pending" ? "HISTORY_PENDING" : "HISTORY_GAP",
        row.error?.message || "This boundary is queued, not durably recorded.", 503);
      if (position.page >= row.pages) throw fail("HISTORY_CURSOR", "Snapshot page is outside its exact boundary.");
      let root, descriptor, bytes;
      try {
        root = JSON.parse((await readBlob(row.root)).toString());
        const group = JSON.parse((await readBlob(root.groups[Math.floor(position.page / 64)])).toString());
        descriptor = group[position.page % 64]; bytes = await readBlob(descriptor.hash);
      } catch (error) {
        row.status = "gap"; row.error = { code: "HISTORY_CORRUPT", message: diagnostic(error) };
        throw fail(row.error.code, row.error.message, 503);
      }
      return bounded({ version: VERSION, sample: publicRow(row), coverage: coverage(), encoding: "base64-json-field-bytes",
        reconstruction: "Concatenate decoded bytes per field in offset order, JSON.parse each complete field, assign to a new observation object.",
        fields: root.fields, page: position.page, ...descriptor, data: bytes.toString("base64"),
        nextCursor: position.page + 1 < row.pages ? cursor(row, position.page + 1) : null });
    }
    let selected = rows.filter(r => r.sequence > after && r.availableAt >= (query.from ?? 0) && r.availableAt <= (query.to ?? Infinity));
    if (query.asOf !== undefined) selected = selected.filter(r => r.availableAt <= query.asOf).slice(-1);
    const samples = selected.slice(0, limit).map(publicRow);
    return bounded({ version: VERSION, coverage: coverage(), samples,
      selection: query.asOf === undefined ? "exact sampled boundaries in range" : "latest captured sample at or before asOf; not an interpolated state",
      nextAfter: selected.length > limit ? samples.at(-1).sequence : null });
  }
  return { record, read, coverage, flush: () => tail, async close() { closed = true; await tail; } };
}
function publicRow({ root, ...row }) { return row; }
function diagnostic(error) {
  const message = String(error?.message || error);
  return message.length > 512 ? message.slice(0, 480) + " [diagnostic message shortened]" : message;
}
function bounded(value) {
  if (Buffer.byteLength(JSON.stringify(value)) > RESPONSE_BYTES)
    throw fail("HISTORY_RESPONSE_LIMIT", "History response exceeds its byte cap; no data was truncated.", 413);
  return value;
}
module.exports = { createRecordedHistory, encodeObservation, DEFAULTS, PAGE_BYTES, RESPONSE_BYTES };
