"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { gunzipSync } = require("node:zlib");
const { FORMAT } = require("./replay-cache.cjs");
const sides = ["a", "b", "truth"];
const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

// The old writer labelled its entire resumed session as missing, even when it
// imported a complete prefix and sampled continuously from that exact boundary.
// Correct only that signature, using retained indexes and render bytes, never physics.
async function correctLegacyCoverage(index, root) {
  const gap = index.capture?.gaps?.[0];
  if (index.format !== FORMAT || index.capture?.mode !== "live" || index.capture.version !== undefined ||
      index.capture.complete !== false || !Array.isArray(index.capture.gaps) || index.capture.gaps.length !== 1 ||
      gap?.code !== "LIVE_CAPTURE_INCOMPLETE" || !Number.isFinite(gap.from) || gap.to !== index.duration ||
      !Number.isSafeInteger(index.boundaryRevision) || !Array.isArray(index.chunks) ||
      !Number.isSafeInteger(index.frames) || index.frames > 100000 ||
      !/^[a-f0-9]{64}$/.test(index.cacheKey || "")) return index;
  try {
    for (const key of await fs.readdir(root)) {
      if (!/^[a-f0-9]{64}$/.test(key) || key === index.cacheKey) continue;
      let prefix;
      try { prefix = JSON.parse(await fs.readFile(path.join(root, key, "index.json"), "utf8")); }
      catch { continue; }
      if (!prefix || prefix.format !== FORMAT || prefix.id !== index.id || prefix.cacheKey !== key ||
          prefix.sourceHash !== index.sourceHash || prefix.capture?.mode !== "live" ||
          prefix.capture.complete !== true || prefix.capture.gaps?.length ||
          prefix.duration !== gap.from || !Number.isSafeInteger(prefix.boundaryRevision) ||
          prefix.boundaryRevision >= index.boundaryRevision || !Array.isArray(prefix.chunks) ||
          !prefix.chunks.length || prefix.chunks.length >= index.chunks.length ||
          prefix.chunks.at(-1).end !== prefix.duration) continue;
      const sameChunk = (a, b) => a.start === b.start && a.end === b.end && a.count === b.count &&
        sides.every(side => a.sha256?.[side] === b.sha256?.[side]);
      if (!prefix.chunks.every((chunk, n) => sameChunk(chunk, index.chunks[n])) ||
          index.chunks[prefix.chunks.length].start !== gap.from) continue;
      let count = 0, bytes = 0, lastTime = -Infinity, prefixCount = 0;
      const directory = path.join(root, index.cacheKey);
      for (const [n, chunk] of index.chunks.entries()) {
        let epochs;
        for (const side of sides) {
          const compressed = await fs.readFile(path.join(directory, `${side}-${n}.json.gz`));
          bytes += compressed.length;
          if (bytes > 512 * 1024 * 1024 || digest(compressed) !== chunk.sha256?.[side]) return index;
          const frames = JSON.parse(gunzipSync(compressed, { maxOutputLength: 64 * 1024 * 1024 }));
          if (!Array.isArray(frames) || frames.length !== chunk.count || !frames.length ||
              frames[0].time !== chunk.start || frames.at(-1).time !== chunk.end) return index;
          if (n === prefix.chunks.length && (frames[0].time !== prefix.duration ||
              frames[0].turn !== prefix.turn || frames[0].boundary !== true)) return index;
          if (epochs && !frames.every((frame, i) => frame.time === epochs[i])) return index;
          if (!epochs) epochs = frames.map(frame => frame.time);
        }
        for (const time of epochs) {
          if (!Number.isFinite(time) || time < lastTime || time > index.duration) return index;
          lastTime = time;
        }
        count += chunk.count;
        if (n < prefix.chunks.length) prefixCount += chunk.count;
      }
      if (count !== index.frames || prefixCount !== prefix.frames ||
          lastTime !== index.duration || bytes !== index.compressedBytes) return index;
      const correction = { code: "LIVE_CAPTURE_COVERAGE_CORRECTED", prefixCacheKey: key,
        from: gap.from, to: gap.to, basis: "digest-checked-render-prefix-and-resumed-boundary" };
      return { ...index, capture: { ...index.capture, complete: true, gaps: [], coverageCorrection: correction },
        verification: { ...index.verification,
          warnings: [...(index.verification?.warnings || []), correction] } };
    }
  } catch {}
  return index;
}
module.exports = { correctLegacyCoverage };
