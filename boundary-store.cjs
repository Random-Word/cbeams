"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { createReadStream, createWriteStream } = require("node:fs");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { createGzip, createGunzip } = require("node:zlib");
const { serialize, deserialize } = require("node:v8");
const { atomicJSON, privateDirectory, lock, readJSON, syncDirectory, syncFile } = require("./durable-store.cjs");
const FORMAT = "cbeams-boundary-save", VERSION = 4, SCHEMA = 9;
const MAX_BYTES = 1024 * 1024 * 1024;
const MAX_CAPTAIN_COHORT = 16 * 1024 * 1024, MAX_CAPTAIN_WINDOW = 64 * 1024 * 1024;
// Packed native graph nodes are independent arrays that reference each other by
// index, so slices serialize separately without losing aliasing.
const NODE_FRAME = 32768;
const failure = (code, message, cause) => Object.assign(new Error(message, cause ? { cause } : undefined), { code });
const isBoundarySchema = schema => [6, 7, 8, SCHEMA].includes(schema); // Archive layout, not restore support.
const versionError = (kind, foundVersion, supportedVersion) => Object.assign(
  failure("SAVE_SCHEMA", `Unsupported ${kind} version ${foundVersion ?? "missing"}; supported version is ${supportedVersion}. The save was not changed.`),
  { status: 409, foundVersion: foundVersion ?? null, supportedVersion });
const captainFile = revision => `captains-${revision}.jsonl`;
const captainDigest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const captainCapacity = () => failure("CAPTAIN_RESULT_CAPACITY",
  "Provider results exceed the durable cohort or interrupted-window limit; no new result was applied.");
const yieldTurn = () => new Promise(resolve => setImmediate(resolve));
function detachNodes(value) {
  const state = value.native?.runner?.state;
  if (!Array.isArray(state?.nodes)) return { head: value, nodes: [] };
  return { nodes: state.nodes, head: { ...value, native: { ...value.native,
    runner: { ...value.native.runner, state: { ...state, nodes: null } } } } };
}
// Version 3: gzip of length-prefixed v8 frames. The head frame holds everything
// except the packed native nodes, which follow in bounded slices. encodeSave
// serializes the head synchronously, so its bytes are an exact snapshot of the
// accepted state; the detached node arrays are already private copies. The
// remaining frames, gzip (libuv pool) and file I/O then run while play continues.
function encodeSave(value, revision) {
  const started = performance.now();
  const { head, nodes } = detachNodes({ ...value, version: VERSION, revision });
  const frames = 1 + Math.ceil(nodes.length / NODE_FRAME);
  const bytes = serialize({ frames, nodes: nodes.length, head });
  if (bytes.length + 4 > MAX_BYTES) throw failure("SAVE_CAPACITY", "Expanded boundary save exceeds its storage bound.");
  return { encodedSave: VERSION, revision, frames, head: bytes, nodes, headMs: performance.now() - started };
}
async function writeSave(directory, value, revision, { onPhase } = {}) {
  const encoded = value?.encodedSave === VERSION ? value : encodeSave(value, revision);
  if (encoded.revision !== revision) throw failure("SAVE_REVISION", "Encoded boundary save has a different revision.");
  await privateDirectory(directory);
  const name = `${revision}-${crypto.randomUUID()}.bin.gz`, target = path.join(directory, name);
  const staging = target + ".pending", hash = crypto.createHash("sha256");
  let bytes = 0, expandedBytes = 0, encodeMs = 0;
  const meter = new Transform({ transform(chunk, _, callback) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) return callback(failure("SAVE_CAPACITY", "Boundary save exceeds the 1 GiB storage bound."));
    hash.update(chunk); callback(null, chunk);
  } });
  const { nodes } = encoded;
  async function *frames() {
    for (let index = 0; index < encoded.frames; index++) {
      const started = performance.now();
      const body = index === 0 ? encoded.head : serialize(nodes.slice((index - 1) * NODE_FRAME, index * NODE_FRAME));
      const prefix = Buffer.allocUnsafe(4); prefix.writeUInt32LE(body.length);
      encodeMs += performance.now() - started;
      expandedBytes += 4 + body.length;
      if (expandedBytes > MAX_BYTES) throw failure("SAVE_CAPACITY", "Expanded boundary save exceeds its storage bound.");
      yield prefix; yield body;
      await yieldTurn();
    }
  }
  try {
    const started = performance.now();
    await pipeline(Readable.from(frames(), { objectMode: false }), createGzip({ level: 1 }), meter,
      createWriteStream(staging, { flags: "wx", mode: 0o600 }));
    onPhase?.("encodeGzipWrite", { wallMs: performance.now() - started, nodeEncodeMs: encodeMs, frames: encoded.frames });
    const synced = performance.now();
    await syncFile(staging);
    await fs.rename(staging, target); await syncDirectory(directory);
    onPhase?.("fsyncRename", { wallMs: performance.now() - synced });
    return { format: FORMAT, version: VERSION, revision, file: name, bytes, expandedBytes, sha256: hash.digest("hex") };
  } catch (cause) {
    throw failure(typeof cause.code === "string" ? cause.code : "SAVE_WRITE",
      "Boundary save failed; the previous accepted save remains available.", cause);
  } finally { await fs.rm(staging, { force: true }); }
}
function decodeFrames(buffer) {
  let offset = 0;
  const next = () => {
    if (offset + 4 > buffer.length) throw failure("SAVE_CORRUPT", "Boundary save frame is truncated.");
    const length = buffer.readUInt32LE(offset), start = offset + 4;
    if (start + length > buffer.length) throw failure("SAVE_CORRUPT", "Boundary save frame is truncated.");
    offset = start + length;
    return deserialize(buffer.subarray(start, offset));
  };
  const first = next();
  if (!Number.isSafeInteger(first?.frames) || first.frames < 1 || !Number.isSafeInteger(first.nodes) || !first.head)
    throw failure("SAVE_CORRUPT", "Boundary save head frame is invalid.");
  const nodes = [];
  for (let index = 1; index < first.frames; index++) {
    const slice = next();
    if (!Array.isArray(slice)) throw failure("SAVE_CORRUPT", "Boundary save node frame is invalid.");
    for (const node of slice) nodes.push(node);
  }
  if (offset !== buffer.length || nodes.length !== first.nodes) throw failure("SAVE_CORRUPT", "Boundary save frames are inconsistent.");
  const value = first.head, state = value.native?.runner?.state;
  if (state && state.nodes === null) state.nodes = nodes;
  else if (nodes.length) throw failure("SAVE_CORRUPT", "Boundary save native frames have no graph.");
  return value;
}
async function restoreSave(directory, ref) {
  if (ref?.version !== VERSION) throw versionError("boundary payload", ref?.version, VERSION);
  if (ref.format !== FORMAT || !Number.isSafeInteger(ref.revision) || ref.revision < 1 ||
      !/^\d+-[a-f0-9-]{36}\.bin\.gz$/.test(ref.file || "") ||
      !Number.isSafeInteger(ref.bytes) || ref.bytes <= 0 || ref.bytes > MAX_BYTES ||
      !Number.isSafeInteger(ref.expandedBytes) || ref.expandedBytes <= 0 || ref.expandedBytes > MAX_BYTES ||
      !/^[a-f0-9]{64}$/.test(ref.sha256 || ""))
    throw failure("SAVE_SCHEMA", "Unsupported boundary save version or reference.");
  const file = path.join(directory, ref.file);
  let info;
  try { info = await fs.lstat(file); }
  catch (cause) { throw failure("SAVE_CORRUPT", "The accepted boundary save is missing; restore its retained original file.", cause); }
  if (!info.isFile() || info.isSymbolicLink() || info.size !== ref.bytes)
    throw failure("SAVE_CORRUPT", "Boundary save byte length differs from its manifest.");
  const hash = crypto.createHash("sha256"), parts = [];
  let length = 0;
  try {
    await pipeline(createReadStream(file), new Transform({ transform(chunk, _, callback) {
      hash.update(chunk); callback(null, chunk);
    } }), createGunzip(), new Transform({ transform(chunk, _, callback) {
      length += chunk.length;
      if (length > MAX_BYTES) return callback(failure("SAVE_CAPACITY", "Expanded boundary save exceeds its storage bound."));
      parts.push(chunk); callback();
    } }));
    if (hash.digest("hex") !== ref.sha256) throw failure("SAVE_CORRUPT", "Boundary save checksum differs from its manifest.");
    if (ref.expandedBytes !== undefined && ref.expandedBytes !== length)
      throw failure("SAVE_CORRUPT", "Expanded boundary save length differs from its manifest.");
    const body = Buffer.concat(parts); parts.length = 0;
    const value = decodeFrames(body);
    if (value.version !== VERSION) throw versionError("boundary payload", value.version, VERSION);
    if (value.revision !== ref.revision)
      throw failure("SAVE_SCHEMA", "Boundary save revision does not match its manifest.");
    const missions = require("./mission-ledger.cjs");
    missions.assertSupported(value.world);
    if (value.world?.ships) {
      missions.restoreIndex(value.world);
      require("./system-model.js").validateRestoredMissionFlights(value.world);
    }
    return value;
  } catch (cause) {
    if (typeof cause.code === "string" && cause.code.startsWith("SAVE_")) throw cause;
    throw failure("SAVE_CORRUPT", "Boundary save is truncated or invalid.", cause);
  }
}
function createBoundaryStore(logDir, { fault, metrics = false } = {}) {
  const releases = new Map();
  let writing = Promise.resolve();
  const directory = id => path.join(logDir, "saves", id);
  const filename = id => path.join(logDir, "matches", id + ".json");
  async function own(id) {
    if (!releases.has(id)) releases.set(id, lock(directory(id)));
    await releases.get(id);
  }
  async function release(id) {
    const owned = releases.get(id);
    if (!owned) return;
    await (await owned)();
    releases.delete(id);
  }
  return {
    own,
    release,
    encode: encodeSave,
    async captainJournal(saved) {
      if (saved.schemaVersion !== SCHEMA)
        throw failure("SAVE_SCHEMA", "Publish the journal-aware manifest before opening a provider journal.");
      await own(saved.id);
      const dir = directory(saved.id), file = path.join(dir, captainFile(saved.boundary.latest.revision));
      const stat = await fs.stat(file).catch(error => { if (error.code !== "ENOENT") throw error; });
      if (stat?.size > MAX_CAPTAIN_WINDOW) throw captainCapacity();
      const records = [];
      let bytes = 0;
      if (stat) {
        const content = await fs.readFile(file);
        for (let end; (end = content.indexOf(10, bytes)) !== -1; bytes = end + 1) {
          const payload = content.subarray(bytes + 65, end);
          if (end < bytes + 66 || content[bytes + 64] !== 32 ||
              captainDigest(payload) !== content.toString("ascii", bytes, bytes + 64))
            throw failure("CAPTAIN_RESULT_CORRUPT", "A complete interrupted-window provider cohort failed its integrity check.");
          for (const record of JSON.parse(payload.toString("utf8"))) records.push(record);
        }
        // A crash before fsync can leave an unterminated cohort; it was never applied.
        const handle = await fs.open(file, "r+");
        try {
          if (bytes < content.length) await handle.truncate(bytes);
          await handle.sync();
        } finally { await handle.close(); }
        await syncDirectory(dir);
      }
      let directorySynced = !!stat;
      return { records, async append(cohort) {
        const payload = Buffer.from(JSON.stringify(cohort));
        const size = payload.length + 66;
        if (payload.length > MAX_CAPTAIN_COHORT || bytes + size > MAX_CAPTAIN_WINDOW) throw captainCapacity();
        const header = `${captainDigest(payload)} `;
        const handle = await fs.open(file, "a", 0o600);
        try {
          await handle.writeFile(Buffer.concat([Buffer.from(header), payload, Buffer.from("\n")], size));
          await handle.sync();
        } finally { await handle.close(); }
        if (!directorySynced) { await syncDirectory(dir); directorySynced = true; }
        bytes += size;
        return size;
      } };
    },
    async read(id) {
      const alreadyOwned = releases.has(id);
      await own(id);
      try {
        const saved = await readJSON(filename(id));
        if (saved.schemaVersion !== SCHEMA) throw versionError("boundary schema", saved.schemaVersion, SCHEMA);
        if (saved.id !== id) throw failure("SAVE_SCHEMA", "Boundary manifest identifies a different match.");
        return { saved, state: await restoreSave(directory(id), saved.boundary?.latest) };
      } catch (error) {
        if (!alreadyOwned) await release(id);
        throw error;
      }
    },
    async publish(saved, state) {
      await own(saved.id);
      const previousWrite = writing;
      let releaseWrite;
      writing = new Promise(resolve => { releaseWrite = resolve; });
      await previousWrite;
      try {
        const started = metrics ? performance.now() : null, old = saved.boundary;
        const revision = (old?.latest.revision || 0) + 1;
        if (state?.encodedSave === VERSION && state.revision !== revision)
          throw failure("SAVE_REVISION", "Encoded boundary save does not follow the accepted revision.");
        await fault?.("before-save", { id: saved.id, revision });
        const latest = await writeSave(directory(saved.id), state, revision);
        await fault?.("before-publication", { id: saved.id, revision });
        const next = { ...saved, schemaVersion: SCHEMA, stateHash: `${saved.id}:${revision}`,
          boundary: { latest, previous: old?.latest || null } };
        await fs.mkdir(path.dirname(filename(saved.id)), { recursive: true, mode: 0o700 });
        await atomicJSON(filename(saved.id), next, { compact: true });
        Object.assign(saved, next);
        await fault?.("after-publication", { id: saved.id, revision });
        let retentionWarning;
        // A provider journal is only needed while its sealed boundary can rerun.
        if (!saved.resolutionPending && saved.captainStrategy?.builtin === false) {
          for (const ref of [old?.latest, old?.previous]) if (Number.isSafeInteger(ref?.revision)) {
            try { await fs.rm(path.join(directory(saved.id), captainFile(ref.revision)), { force: true }); }
            catch { retentionWarning = "SAVE_RETENTION_FAILED"; }
          }
        }
        if (old?.previous) {
          if (old.previous.format !== FORMAT || old.previous.version !== VERSION ||
              !/^\d+-[a-f0-9-]{36}\.bin\.gz$/.test(old.previous.file || ""))
            retentionWarning = "SAVE_RETENTION_FAILED";
          else try { await fs.rm(path.join(directory(saved.id), old.previous.file), { force: true }); }
          catch { retentionWarning = "SAVE_RETENTION_FAILED"; }
        }
        return { revision, bytes: latest.bytes, expandedBytes: latest.expandedBytes, elapsedMs: started === null ? null : performance.now() - started,
          ...(retentionWarning ? { retentionWarning } : {}) };
      } finally { releaseWrite(); }
    },
    async update(saved) {
      await own(saved.id);
      await writing;
      await atomicJSON(filename(saved.id), saved, { compact: true });
    },
    async close() {
      await writing;
      for (const id of releases.keys()) await release(id);
    },
  };
}
module.exports = { createBoundaryStore, encodeSave, writeSave, restoreSave, FORMAT, VERSION, SCHEMA, isBoundarySchema };
