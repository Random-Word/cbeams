"use strict";
const crypto = require("node:crypto");
const omitted = value => value === undefined || typeof value === "symbol" || typeof value === "function";
const applyToJSON = (item, key) => {
  if (!item || typeof item !== "object") return item;
  const toJSON = item.toJSON;
  return typeof toJSON === "function" ? toJSON.call(item, key) : item;
};
// JSON aliases are copied per occurrence. Only ancestors are retained for cycle
// detection; no identity table grows with the complete world.
function* cloneJSONWork(value) {
  const root = applyToJSON(value, "");
  if (omitted(root)) throw new SyntaxError("Snapshot root has no JSON representation.");
  const active = new Set(), stack = [];
  function copy(item) {
    if (item === null) return null;
    if (typeof item === "number") return Number.isFinite(item) ? item === 0 ? 0 : item : null;
    if (typeof item === "bigint") throw new TypeError("Do not know how to serialize a BigInt");
    if (typeof item !== "object") return item;
    if (active.has(item)) throw new TypeError("Converting circular structure to JSON");
    const array = Array.isArray(item), result = array ? [] : {};
    active.add(item);
    stack.push({ source: item, result, keys: array ? null : Object.keys(item), length: array ? item.length : 0, index: 0 });
    return result;
  }
  const result = copy(root);
  let visited = 0;
  while (stack.length) {
    if (++visited % 512 === 0) yield;
    const frame = stack[stack.length - 1];
    if (frame.keys) {
      if (frame.index >= frame.keys.length) {
        active.delete(frame.source); stack.pop(); continue;
      }
      const key = frame.keys[frame.index++];
      const item = applyToJSON(frame.source[key], key);
      if (omitted(item)) continue;
      const cloned = copy(item);
      if (key === "__proto__") Object.defineProperty(frame.result, key, { value: cloned, enumerable: true, writable: true, configurable: true });
      else frame.result[key] = cloned;
    } else {
      if (frame.index >= frame.length) {
        active.delete(frame.source); stack.pop(); continue;
      }
      const idx = frame.index++;
      const item = applyToJSON(frame.source[idx], String(idx));
      frame.result.push(omitted(item) ? null : copy(item));
    }
  }
  return result;
}
function cloneJSON(value) {
  const work = cloneJSONWork(value);
  let step;
  do { step = work.next(); } while (!step.done);
  return step.value;
}
async function cloneJSONAsync(value) {
  const work = cloneJSONWork(value);
  for (;;) {
    const start = Date.now();
    do {
      const step = work.next();
      if (step.done) return step.value;
    } while (Date.now() - start < 8);
    await new Promise(resolve => setImmediate(resolve));
  }
}
function deepEqual(a, b, { ignoreUndefined = false } = {}) {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b);
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const arrA = Array.isArray(a);
  if (arrA !== Array.isArray(b)) return false;
  if (arrA) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i], { ignoreUndefined })) return false;
    return true;
  }
  const keysA = Object.keys(a), keysB = Object.keys(b);
  let countA = 0, countB = 0;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (ignoreUndefined && a[k] === undefined) continue;
    countA++;
    if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k], { ignoreUndefined })) return false;
  }
  for (let i = 0; i < keysB.length; i++) {
    if (ignoreUndefined && b[keysB[i]] === undefined) continue;
    countB++;
  }
  return countA === countB;
}
function quoteText(value) {
  const text = String(value);
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x22) out += '\\"';
    else if (code === 0x5c) out += '\\\\';
    else if (code === 0x08) out += '\\b';
    else if (code === 0x0c) out += '\\f';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0d) out += '\\r';
    else if (code === 0x09) out += '\\t';
    else if (code < 0x20) out += '\\u' + code.toString(16).padStart(4, '0');
    else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { out += text[i] + text[i + 1]; i++; continue; }
      }
      out += '\\u' + code.toString(16).padStart(4, '0');
    } else if (code >= 0xdc00 && code <= 0xdfff) out += '\\u' + code.toString(16).padStart(4, '0');
    else out += text[i];
  }
  return out + '"';
}
function formatScalarResolved(value) {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  const type = typeof value;
  if (type === "string") return quoteText(value);
  if (type === "number") return Number.isFinite(value) ? String(value === 0 ? 0 : value) : "null";
  if (type === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) {
    let out = "[";
    for (let i = 0; i < value.length; i++) {
      if (i) out += ",";
      const item = applyToJSON(value[i], String(i));
      out += omitted(item) ? "null" : formatScalarResolved(item);
    }
    return out + "]";
  }
  if (type === "object") {
    let out = "{", first = true;
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const item = applyToJSON(value[k], k);
      if (omitted(item)) continue;
      if (!first) out += ",";
      first = false;
      out += quoteText(k) + ":" + formatScalarResolved(item);
    }
    return out + "}";
  }
  return String(value);
}
function formatScalar(value) {
  return formatScalarResolved(applyToJSON(value, ""));
}
function utf8StringBytes(text) {
  let bytes = 2; // quotes
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x22 || c === 0x5c || c === 0x08 || c === 0x0c || c === 0x0a || c === 0x0d || c === 0x09) bytes += 2;
    else if (c < 0x20) bytes += 6;
    else if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; i++; } else bytes += 6;
    } else if (c >= 0xd800 && c <= 0xdfff) bytes += 6;
    else bytes += 3;
  }
  return bytes;
}
function jsonByteLengthResolved(value) {
  if (value === null) return 4;
  const type = typeof value;
  if (type === "boolean") return value ? 4 : 5;
  if (type === "number") return Number.isFinite(value) ? String(value === 0 ? 0 : value).length : 4;
  if (type === "string") return utf8StringBytes(value);
  if (type !== "object") return 4;
  if (Array.isArray(value)) {
    let total = 2;
    for (let i = 0; i < value.length; i++) {
      if (i) total += 1;
      const item = applyToJSON(value[i], String(i));
      total += omitted(item) ? 4 : jsonByteLengthResolved(item);
    }
    return total;
  }
  let total = 2, first = true;
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const item = applyToJSON(value[k], k);
    if (omitted(item)) continue;
    if (!first) total += 1;
    first = false;
    total += utf8StringBytes(k) + 1 + jsonByteLengthResolved(item);
  }
  return total;
}
function jsonByteLength(value) {
  return jsonByteLengthResolved(applyToJSON(value, ""));
}
function feedHashResolved(sink, value, sortKeys) {
  if (value === null) { sink.write("null"); return; }
  const type = typeof value;
  if (type === "boolean") { sink.write(value ? "true" : "false"); return; }
  if (type === "number") { sink.write(Number.isFinite(value) ? String(value === 0 ? 0 : value) : "null"); return; }
  if (type === "string") { sink.write(quoteText(value)); return; }
  if (type !== "object") { sink.write("null"); return; }
  if (Array.isArray(value)) {
    sink.write("[");
    for (let i = 0; i < value.length; i++) {
      if (i) sink.write(",");
      const item = applyToJSON(value[i], String(i));
      feedHashResolved(sink, omitted(item) ? null : item, sortKeys);
    }
    sink.write("]");
    return;
  }
  sink.write("{");
  const keys = sortKeys ? Object.keys(value).sort() : Object.keys(value);
  let first = true;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const item = applyToJSON(value[k], k);
    if (omitted(item)) continue;
    if (!first) sink.write(",");
    first = false;
    sink.write(quoteText(k) + ":");
    feedHashResolved(sink, item, sortKeys);
  }
  sink.write("}");
}
function hashValue(value, { sortKeys = false } = {}) {
  const hasher = crypto.createHash("sha256");
  let buf = "";
  const sink = {
    write(chunk) {
      buf += chunk;
      if (buf.length >= 4096) { hasher.update(buf); buf = ""; }
    },
  };
  feedHashResolved(sink, applyToJSON(value, ""), sortKeys);
  if (buf.length) hasher.update(buf);
  return hasher.digest("hex");
}
module.exports = { cloneJSON, cloneJSONAsync, cloneJSONWork, deepEqual, quoteText, formatScalar, jsonByteLength, hashValue };
