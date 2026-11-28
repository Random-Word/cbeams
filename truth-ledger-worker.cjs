"use strict";
const { parentPort, workerData: settings } = require("node:worker_threads");
const fs = require("node:fs"), fsp = require("node:fs/promises"), path = require("node:path");
const { pipeline } = require("node:stream/promises"), { Readable } = require("node:stream"), { createGzip } = require("node:zlib");
const { atomicJSON, syncFile } = require("./durable-store.cjs");
const slots = new Map();
async function slotFor(header) {
  if (slots.has(header.matchId)) return slots.get(header.matchId);
  const dir = path.join(settings.dir, header.matchId);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const names = (await fsp.readdir(dir)).filter(n => /^ledger-\d+\.jsonl\.gz$/.test(n));
  let prior;
  try { prior = JSON.parse(await fsp.readFile(path.join(dir, "status.json"), "utf8")); } catch {}
  const slot = { dir, header, number: names.reduce((n, name) => Math.max(n, Number(name.slice(7, -9)) + 1), 0),
    written: prior?.written ?? 0, compressedBytes: prior?.compressedBytes ?? 0,
    previousFailure: prior?.error || prior?.previousFailure || null, lines: [], bytes: 0, error: null,
    profile: settings.profile ? { batches: 0, records: 0, encodingMs: 0, preparationMs: 0, gzipWriteMs: 0, syncStatusMs: 0 } : null };
  slots.set(header.matchId, slot);
  return slot;
}
function status(slot) {
  return { state: slot.error ? "failed" : "active", written: slot.written, compressedBytes: slot.compressedBytes,
    segments: slot.number, bufferedRecords: slot.lines.length, abandonedRecords: slot.abandonedRecords || 0,
    error: slot.error, previousFailure: slot.previousFailure, ...(slot.profile ? { profile: { ...slot.profile } } : {}) };
}
async function flush(slot) {
  if (!slot.lines.length) return;
  const filename = path.join(slot.dir, `ledger-${String(slot.number++).padStart(6, "0")}.jsonl.gz`);
  const preparationStart = slot.profile ? performance.now() : 0;
  const payload = Buffer.from(JSON.stringify({ ...slot.header, kind: "header", segment: slot.number - 1 }) + "\n" + slot.lines.join(""));
  const gzipStart = slot.profile ? performance.now() : 0;
  if (slot.profile) slot.profile.preparationMs += gzipStart - preparationStart;
  // Incomplete segments remain evidence and are never overwritten.
  await pipeline(Readable.from([payload]),
    createGzip({ level: 1 }), fs.createWriteStream(filename, { flags: "wx", mode: 0o600 }));
  const syncStart = slot.profile ? performance.now() : 0;
  if (slot.profile) slot.profile.gzipWriteMs += syncStart - gzipStart;
  await syncFile(filename);
  slot.compressedBytes += (await fsp.stat(filename)).size;
  slot.written += slot.lines.length; slot.lines = []; slot.bytes = 0;
  await atomicJSON(path.join(slot.dir, "status.json"), status(slot));
  if (slot.profile) slot.profile.syncStatusMs += performance.now() - syncStart;
}
async function fail(slot, error) {
  slot.error ||= { code: error.code || "TRUTH_WRITE_FAILED", name: error.name || "Error" };
  slot.abandonedRecords = (slot.abandonedRecords || 0) + slot.lines.length;
  slot.lines = []; slot.bytes = 0;
  try { await atomicJSON(path.join(slot.dir, "status.json"), status(slot)); } catch {}
}
async function write({ header, records, failure, flush: flushId }) {
  if (flushId) {
    for (const slot of slots.values()) {
      try { await flush(slot); }
      catch (error) {
        await fail(slot, error);
        parentPort.postMessage({ matchId: slot.header.matchId, count: 0, error: slot.error });
      }
    }
    parentPort.postMessage({ flushed: flushId, statuses: Object.fromEntries([...slots].map(([id, s]) => [id, status(s)])) }); return;
  }
  let slot;
  try {
    slot = await slotFor(header);
    if (failure) { await fail(slot, failure.error); return; }
    if (slot.error) throw slot.error;
    const encodeStart = slot.profile ? performance.now() : 0;
    const encoded = records.map(record => {
      const line = JSON.stringify(record) + "\n";
      return { line, bytes: Buffer.byteLength(line), boundary: record.kind === "state" && record.reason === "accepted-boundary" };
    });
    if (slot.profile) {
      slot.profile.batches++; slot.profile.records += records.length;
      slot.profile.encodingMs += performance.now() - encodeStart;
    }
    let acceptedBoundary = false;
    for (const { line, bytes, boundary } of encoded) {
      if (slot.bytes && slot.bytes + bytes > settings.segmentBytes) await flush(slot);
      slot.lines.push(line); slot.bytes += bytes;
      acceptedBoundary ||= boundary;
    }
    if (acceptedBoundary) await flush(slot);
    parentPort.postMessage({ matchId: header.matchId, count: records.length, status: status(slot) });
  } catch (error) {
    if (slot) await fail(slot, error);
    if (!failure) parentPort.postMessage({ matchId: header.matchId, count: records.length,
      error: slot?.error || { code: error.code || "TRUTH_WRITE_FAILED", name: error.name || "Error" } });
  }
}
let chain = Promise.resolve();
parentPort.on("message", message => { chain = chain.then(() => write(message)); });
