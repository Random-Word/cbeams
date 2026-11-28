"use strict";
const crypto = require("node:crypto");
const omitted = value => value === undefined || typeof value === "symbol" || typeof value === "function";
function properties(value) {
  return Array.isArray(value) ? null : Object.keys(value);
}
function field(value, key) {
  return value[key];
}
function* writeJSONWork(value, write, { chunkCharacters = 65536 } = {}) {
  if (typeof write !== "function" || !Number.isSafeInteger(chunkCharacters) ||
      chunkCharacters < 16 || chunkCharacters > 1024 * 1024)
    throw new TypeError("Supply a synchronous chunk writer and a chunk size of 16..1048576 characters.");
  const active = new Set(), statistics = { characters: 0, bytes: 0, chunks: 0, maxChunkCharacters: 0 };
  let parts = [], length = 0;
  function output(text) {
    write(text);
    statistics.characters += text.length; statistics.bytes += Buffer.byteLength(text); statistics.chunks++;
    statistics.maxChunkCharacters = Math.max(statistics.maxChunkCharacters, text.length);
  }
  function flush() {
    if (length) { output(parts.join("")); parts = []; length = 0; }
  }
  function append(text) {
    if (!text.length) return;
    if (length + text.length > chunkCharacters) flush();
    if (text.length >= chunkCharacters) output(text);
    else { parts.push(text); length += text.length; }
  }
  function* string(text) {
    append('"');
    const units = Math.max(2, Math.floor(chunkCharacters / 6) - 1);
    for (let start = 0; start < text.length;) {
      let end = Math.min(text.length, start + units);
      if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff &&
          text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end--;
      append(JSON.stringify(text.slice(start, end)).slice(1, -1)); start = end;
      yield;
    }
    append('"');
  }
  function circular() { throw new TypeError("Converting circular structure to JSON"); }
  function bigInt() { throw new TypeError("Do not know how to serialize a BigInt"); }
  function* emit(value) {
    yield;
    if (typeof value === "string") { yield* string(value); return; }
    if (typeof value === "bigint") bigInt();
    if (value === null || typeof value !== "object") { append(JSON.stringify(value)); return; }
    const keys = properties(value);
    if (active.has(value)) circular();
    active.add(value);
    try {
      if (keys === null) {
        append("[");
        const length = value.length;
        for (let i = 0; i < length; i++) {
          if (i) append(",");
          const item = field(value, String(i));
          if (omitted(item)) append("null"); else yield* emit(item);
        }
        append("]");
      } else {
        append("{");
        let count = 0;
        for (const key of keys) {
          const item = field(value, key);
          if (omitted(item)) continue;
          if (count++) append(",");
          yield* string(key); append(":"); yield* emit(item);
        }
        append("}");
      }
    } finally { active.delete(value); }
  }
  if (omitted(value)) return undefined;
  yield* emit(value); flush(); return statistics;
}
function writeJSON(value, write, options) {
  const work = writeJSONWork(value, write, options);
  let step;
  do { step = work.next(); } while (!step.done);
  return step.value;
}
async function writeJSONAsync(value, write, options) {
  const work = writeJSONWork(value, write, options);
  for (;;) {
    const start = Date.now();
    do {
      options?.signal?.throwIfAborted();
      const step = work.next();
      if (step.done) return step.value;
    } while (Date.now() - start < 8);
    await new Promise(resolve => setImmediate(resolve));
  }
}
function hashJSON(value, options) {
  const hash = crypto.createHash("sha256");
  if (!writeJSON(value, text => hash.update(text), options)) hash.update(undefined);
  return hash.digest("hex");
}
async function hashJSONAsync(value, options) {
  const hash = crypto.createHash("sha256");
  if (!await writeJSONAsync(value, text => hash.update(text), options)) hash.update(undefined);
  return hash.digest("hex");
}
module.exports = { hashJSON, writeJSON, hashJSONAsync, writeJSONAsync };
