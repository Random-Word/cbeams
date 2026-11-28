"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict"), { spawnSync } = require("node:child_process");
const { writeJSON } = require("../json-hash.cjs");
const [mode, filename, output] = process.argv.slice(2);
if (["native", "stream"].includes(mode)) {
  const parsedAt = performance.now(), saved = JSON.parse(fs.readFileSync(filename, "utf8"));
  assert.equal(saved.schemaVersion, 5);
  assert.ok(saved.initialState && !saved.storage, "Use an unchanged legacy actual-sized diagnostic fixture.");
  const parseMs = performance.now() - parsedAt, hash = crypto.createHash("sha256");
  const started = performance.now(), cpu = process.cpuUsage();
  let characters, bytes, chunks, maxChunkCharacters;
  if (mode === "native") {
    const text = JSON.stringify(saved.initialState);
    hash.update(text); characters = text.length; bytes = Buffer.byteLength(text);
    chunks = 1; maxChunkCharacters = text.length;
  } else ({ characters, bytes, chunks, maxChunkCharacters } = writeJSON(saved.initialState, text => hash.update(text)));
  const elapsedMs = performance.now() - started, usage = process.cpuUsage(cpu);
  process.stdout.write(JSON.stringify({ mode, parseMs, elapsedMs, cpuMs: (usage.user + usage.system) / 1000,
    peakRSSBytes: process.resourceUsage().maxRSS * 1024, digest: hash.digest("hex"),
    characters, bytes, chunks, maxChunkCharacters }));
} else if (mode === "run") {
  if (!filename || !output) throw new Error("Usage: node tests/json-hash-diagnostic.cjs run <legacy-fixture> <new-proof.json>");
  const target = path.resolve(output), root = path.resolve(".test-work") + path.sep;
  if (!target.startsWith(root) || fs.existsSync(target)) throw new Error("Use a new proof path beneath project .test-work.");
  const original = fs.statSync(filename), startedAt = new Date().toISOString();
  const phases = {};
  for (const phase of ["native", "stream"]) {
    const child = spawnSync(process.execPath, ["--max-old-space-size=8192", __filename, phase, path.resolve(filename)],
      { encoding: "utf8", maxBuffer: 1024 * 1024, timeout: 300000 });
    if (child.error || child.status !== 0) throw new Error(`${phase} failed: ${child.error || child.stderr}`);
    phases[phase] = JSON.parse(child.stdout);
  }
  assert.equal(phases.stream.digest, phases.native.digest);
  assert.equal(phases.stream.characters, phases.native.characters);
  assert.equal(phases.stream.bytes, phases.native.bytes);
  const after = fs.statSync(filename);
  assert.equal(after.size, original.size); assert.equal(after.mtimeMs, original.mtimeMs);
  const proof = { startedAt, completedAt: new Date().toISOString(), fixture: path.resolve(filename),
    fixtureUnchanged: { bytes: original.size, mtimeMs: original.mtimeMs },
    exact: true, phases, streamedRelativeElapsed: phases.stream.elapsedMs / phases.native.elapsedMs,
    peakRSSReduction: 1 - phases.stream.peakRSSBytes / phases.native.peakRSSBytes };
  fs.writeFileSync(target, JSON.stringify(proof, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  process.stdout.write(JSON.stringify(proof, null, 2) + "\n");
} else throw new Error("Choose run, native or stream.");
