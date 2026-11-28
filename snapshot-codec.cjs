"use strict";
const fs = require("node:fs"), fsp = require("node:fs/promises"), crypto = require("node:crypto");
const { isProxy } = require("node:util").types;
const { pipeline } = require("node:stream/promises");
const { Readable, Transform } = require("node:stream");
const zlib = require("node:zlib");
const { syncFile } = require("./durable-store.cjs");
const FORMAT = "cbeams-json-token-snapshot", VERSION = 1, LEAF_LIMIT = 65536, RECORD_LIMIT = 131072;
const TOO_LARGE = Symbol("bounded leaf");
const failure = message => Object.assign(new Error(message), { code: "SNAPSHOT_CORRUPT" });
function fields(value) {
  if (isProxy(value)) throw failure("Snapshot data cannot contain proxies.");
  const array = Array.isArray(value), proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== (array ? Array.prototype : Object.prototype))
    throw failure("Snapshot data requires plain objects and arrays.");
  for (let object = value; object !== null; object = Object.getPrototypeOf(object)) {
    const hook = Object.getOwnPropertyDescriptor(object, "toJSON");
    if (hook && (hook.get || hook.set || typeof hook.value === "function"))
      throw failure("Snapshot data cannot contain serialization hooks.");
  }
  return array ? null : Object.keys(value);
}
function field(value, key) {
  for (let object = value; object !== null; object = Object.getPrototypeOf(object)) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor) continue;
    if (!Object.hasOwn(descriptor, "value")) throw failure("Snapshot data cannot contain accessors.");
    return descriptor.value;
  }
}
function omitted(value) {
  if (typeof value === "function") {
    if (isProxy(value)) throw failure("Snapshot data cannot contain proxies.");
    for (let object = value; object !== null; object = Object.getPrototypeOf(object)) {
      const hook = Object.getOwnPropertyDescriptor(object, "toJSON");
      if (hook && (hook.get || hook.set || typeof hook.value === "function"))
        throw failure("Snapshot data cannot contain serialization hooks.");
    }
    return true;
  }
  return value === undefined || typeof value === "symbol";
}
function nativeLeaf(value, active) {
  let remaining = LEAF_LIMIT, visits = 4096;
  function reserve(n) { remaining -= n; if (remaining < 0 || --visits < 0) throw TOO_LARGE; }
  function inspect(item, depth) {
    if (depth > 64) throw TOO_LARGE;
    if (item === null || omitted(item)) { reserve(4); return; }
    switch (typeof item) {
      case "string": reserve(item.length * 6 + 2); return;
      case "number": reserve(32); return;
      case "boolean": reserve(5); return;
      case "bigint": throw failure("Snapshot data cannot contain BigInt.");
    }
    if (active.has(item)) throw failure("Snapshot data cannot contain cycles.");
    const keys = fields(item);
    active.add(item);
    try {
      reserve(2);
      if (keys === null) {
        for (let i = 0; i < item.length; i++) { reserve(1); inspect(field(item, String(i)), depth + 1); }
      } else for (const key of keys) {
        const child = field(item, key);
        if (omitted(child)) continue;
        reserve(key.length * 6 + 4); inspect(child, depth + 1);
      }
    } finally { active.delete(item); }
  }
  try { inspect(value, 0); return JSON.stringify(value); }
  catch (error) { if (error !== TOO_LARGE) throw error; return null; }
}
function *stringRecords(type, text) {
  // Fixed UTF-16 slices also preserve lone surrogates through JSON escaping.
  for (let offset = 0; offset < text.length || offset === 0; offset += 8192)
    yield JSON.stringify([type, text.slice(offset, offset + 8192), offset + 8192 >= text.length]) + "\n";
}
function *records(value) {
  if (omitted(value)) throw failure("Snapshot root requires a JSON representation.");
  yield JSON.stringify({ format: FORMAT, version: VERSION }) + "\n";
  const active = new Set(), stack = [{ kind: "value", value }];
  while (stack.length) {
    const task = stack[stack.length - 1];
    if (task.kind === "value") {
      stack.pop();
      const text = nativeLeaf(task.value, active);
      if (text !== null) { yield '["v",' + text + "]\n"; continue; }
      if (typeof task.value === "string") { yield *stringRecords("s", task.value); continue; }
      const keys = fields(task.value);
      if (active.has(task.value)) throw failure("Snapshot data cannot contain cycles.");
      active.add(task.value);
      yield keys === null ? '["a"]\n' : '["o"]\n';
      stack.push({ kind: "container", value: task.value, keys, length: keys === null ? task.value.length : keys.length, index: 0 });
    } else if (task.index === task.length) {
      active.delete(task.value); stack.pop(); yield '["e"]\n';
    } else {
      const key = task.keys === null ? String(task.index++) : task.keys[task.index++];
      const item = field(task.value, key);
      if (omitted(item)) {
        if (task.keys === null) yield '["v",null]\n';
        continue;
      }
      if (task.keys !== null) yield *stringRecords("k", key);
      stack.push({ kind: "value", value: item });
    }
  }
}
async function writeSnapshot(filename, value, options = {}) {
  if (options.gzip) return writeCompressedSnapshot(filename, value, options);
  const started = performance.now(), handle = await fsp.open(filename, "wx", 0o600), digest = crypto.createHash("sha256");
  let buffers = [], buffered = 0, bytes = 0, count = 0, maximumRecordBytes = 0;
  async function flush() {
    if (!buffered) return;
    const buffer = Buffer.concat(buffers, buffered);
    for (let offset = 0; offset < buffer.length;) {
      const written = (await handle.write(buffer, offset, buffer.length - offset)).bytesWritten;
      if (!written) throw failure("Snapshot write made no progress.");
      offset += written;
    }
    buffers = []; buffered = 0;
  }
  try {
    const iterator = records(value);
    for (;;) {
      options.signal?.throwIfAborted();
      const step = iterator.next();
      if (step.done) break;
      const record = step.value;
      const buffer = Buffer.from(record);
      if (buffer.length > RECORD_LIMIT) throw failure("Snapshot record exceeds its bounded format.");
      digest.update(buffer); bytes += buffer.length; count++;
      maximumRecordBytes = Math.max(maximumRecordBytes, buffer.length);
      buffers.push(buffer); buffered += buffer.length;
      if (buffered >= 1024 * 1024) await flush();
    }
    options.onReadComplete?.();
    await flush();
    await handle.sync();
  } finally { await handle.close(); }
  return { format: FORMAT, version: VERSION, bytes, sha256: digest.digest("hex"),
    records: count, maximumRecordBytes, elapsedMs: performance.now() - started };
}
async function writeCompressedSnapshot(filename, value, { signal, onReadComplete } = {}) {
  const started = performance.now(), digest = crypto.createHash("sha256"), compressedDigest = crypto.createHash("sha256");
  let bytes = 0, compressedBytes = 0, count = 0, maximumRecordBytes = 0, maxSliceMs = 0;
  async function *chunks() {
    let buffers = [], buffered = 0, sliceStarted = performance.now();
    try {
      for (const record of records(value)) {
        signal?.throwIfAborted();
        const buffer = Buffer.from(record);
        if (buffer.length > RECORD_LIMIT) throw failure("Snapshot record exceeds its bounded format.");
        digest.update(buffer); bytes += buffer.length; count++;
        maximumRecordBytes = Math.max(maximumRecordBytes, buffer.length);
        buffers.push(buffer); buffered += buffer.length;
        if (buffered >= 65536 || performance.now() - sliceStarted >= 4) {
          maxSliceMs = Math.max(maxSliceMs, performance.now() - sliceStarted);
          yield Buffer.concat(buffers, buffered);
          buffers = []; buffered = 0;
          await new Promise(resolve => setImmediate(resolve));
          sliceStarted = performance.now();
        }
      }
      maxSliceMs = Math.max(maxSliceMs, performance.now() - sliceStarted);
      if (buffered) yield Buffer.concat(buffers, buffered);
    } finally { onReadComplete?.(); }
  }
  const meter = new Transform({ transform(buffer, encoding, done) {
    compressedBytes += buffer.length; compressedDigest.update(buffer); done(null, buffer);
  } });
  await pipeline(Readable.from(chunks()), zlib.createGzip({ level: 1 }), meter,
    fs.createWriteStream(filename, { flags: "wx", mode: 0o600 }), { signal });
  await syncFile(filename);
  return { format: FORMAT, version: VERSION, compression: "gzip", bytes, sha256: digest.digest("hex"),
    compressedBytes, compressedSha256: compressedDigest.digest("hex"), records: count, maximumRecordBytes,
    maxSliceMs, elapsedMs: performance.now() - started };
}
async function readSnapshot(filename, expected) {
  if (!expected || !Number.isSafeInteger(expected.bytes) || expected.bytes < 1 || !/^[a-f0-9]{64}$/.test(expected.sha256 || ""))
    throw failure("Snapshot requires an explicit byte length and digest.");
  const info = await fsp.lstat(filename);
  const compressed = expected.compression === "gzip";
  if (expected.compression !== undefined && !compressed ||
      compressed && (!Number.isSafeInteger(expected.compressedBytes) || expected.compressedBytes < 1 ||
        !/^[a-f0-9]{64}$/.test(expected.compressedSha256 || "")))
    throw failure("Snapshot requires a supported compression identity.");
  if (!info.isFile() || info.isSymbolicLink() || info.size !== (compressed ? expected.compressedBytes : expected.bytes))
    throw failure("Snapshot file type or byte length differs.");
  const digest = crypto.createHash("sha256"), decoder = new TextDecoder("utf-8", { fatal: true });
  const stack = [];
  let text = "", bytes = 0, header = false, root, hasRoot = false, stringParts = null;
  function attach(value) {
    const parent = stack[stack.length - 1];
    if (!parent) {
      if (hasRoot) throw failure("Snapshot has multiple roots.");
      root = value; hasRoot = true; return;
    }
    if (parent.array) parent.value.push(value);
    else {
      if (parent.key === null || parent.parts || Object.hasOwn(parent.value, parent.key))
        throw failure("Snapshot object key is missing or duplicated.");
      Object.defineProperty(parent.value, parent.key, { value, enumerable: true, writable: true, configurable: true });
      parent.key = null;
    }
  }
  function consume(line) {
    let record;
    try { record = JSON.parse(line); } catch { throw failure("Snapshot contains an invalid token record."); }
    if (!header) {
      if (record?.format !== FORMAT || record.version !== VERSION || Object.keys(record).length !== 2)
        throw failure("Unsupported snapshot token format.");
      header = true; return;
    }
    if (!Array.isArray(record)) throw failure("Snapshot token must be an array.");
    const [type] = record, parent = stack[stack.length - 1];
    if (stringParts && type !== "s" || parent?.parts && type !== "k")
      throw failure("Snapshot string fragments are interrupted.");
    if (type === "v" && record.length === 2) attach(record[1]);
    else if ((type === "o" || type === "a") && record.length === 1) {
      const value = type === "a" ? [] : {};
      attach(value); stack.push({ value, array: type === "a", key: null, parts: null });
    } else if (type === "e" && record.length === 1) {
      if (!parent || parent.key !== null || parent.parts) throw failure("Snapshot container ends before its value.");
      stack.pop();
    } else if ((type === "k" || type === "s") && record.length === 3 &&
        typeof record[1] === "string" && typeof record[2] === "boolean") {
      if (type === "k") {
        if (!parent || parent.array || parent.key !== null) throw failure("Unexpected snapshot object key.");
        (parent.parts ||= []).push(record[1]);
        if (record[2]) { parent.key = parent.parts.join(""); parent.parts = null; }
      } else {
        (stringParts ||= []).push(record[1]);
        if (record[2]) { attach(stringParts.join("")); stringParts = null; }
      }
    } else throw failure("Unknown or malformed snapshot token.");
  }
  const input = fs.createReadStream(filename, { highWaterMark: 65536 });
  const compressedDigest = crypto.createHash("sha256");
  let compressedBytes = 0;
  const meter = new Transform({ transform(buffer, encoding, done) {
    compressedDigest.update(buffer); compressedBytes += buffer.length; done(null, buffer);
  } });
  const output = compressed ? zlib.createGunzip() : input;
  const pumping = compressed ? pipeline(input, meter, output) : null;
  pumping?.catch(() => {});
  try {
    for await (const buffer of output) {
      digest.update(buffer); bytes += buffer.length;
      if (bytes > expected.bytes) throw failure("Snapshot exceeds its recorded byte length.");
      text += decoder.decode(buffer, { stream: true });
      let end;
      while ((end = text.indexOf("\n")) !== -1) {
        if (Buffer.byteLength(text.slice(0, end)) > RECORD_LIMIT) throw failure("Snapshot token exceeds its bounded format.");
        consume(text.slice(0, end)); text = text.slice(end + 1);
      }
      if (Buffer.byteLength(text) > RECORD_LIMIT) throw failure("Snapshot token exceeds its bounded format.");
    }
    await pumping;
    text += decoder.decode();
  } catch (error) {
    input.destroy(); output.destroy();
    await pumping?.catch(() => {});
    if (error.code) throw error;
    throw failure("Snapshot contains invalid text or an invalid token value.");
  }
  if (text || !header || !hasRoot || stack.length || stringParts || bytes !== expected.bytes || digest.digest("hex") !== expected.sha256 ||
      compressed && (compressedBytes !== expected.compressedBytes || compressedDigest.digest("hex") !== expected.compressedSha256))
    throw failure("Snapshot is incomplete or its digest differs.");
  return root;
}
module.exports = { FORMAT, VERSION, RECORD_LIMIT, writeSnapshot, readSnapshot };
