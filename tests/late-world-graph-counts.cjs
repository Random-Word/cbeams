"use strict";
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
async function countGraphNodes(filename, expected, deadline = Infinity, highWaterMark = 65536) {
  const counts = { object: 0, array: 0, map: 0, set: 0, rng: 0 };
  const marker = '"version":1,"root":["ref",0],"nodes":[';
  let found = false, tail = "", depth = 1, quoted = false, escaped = false, capture = false, tag = "", type;
  for await (let text of fs.createReadStream(filename, { encoding: "utf8", highWaterMark })) {
    assert.ok(Date.now() < deadline, "Do not extend the original45-minute budget.");
    if (!found) {
      text = tail + text;
      const at = text.indexOf(marker);
      if (at < 0) { tail = text.slice(-marker.length); continue; }
      found = true; text = text.slice(at + marker.length);
    }
    for (const char of text) {
      if (quoted) {
        if (escaped) { escaped = false; continue; }
        if (char === "\\") { escaped = true; continue; }
        if (char === '"') {
          quoted = false;
          if (capture) {
            assert.ok(Object.hasOwn(counts, tag), "Unexpected graph node tag.");
            type = tag; capture = false;
          }
        } else if (capture) tag += char;
        continue;
      }
      if (char === '"') {
        quoted = true;
        if (depth === 2 && type === undefined) { capture = true; tag = ""; }
      } else if (char === "[") depth++;
      else if (char === "]") {
        if (depth === 2) { assert.ok(type); counts[type]++; type = undefined; }
        if (--depth === 0) {
          const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
          assert.equal(total, expected);
          return { counts, total, method: "Encoded physical-state graph nodes, counted with64KiB streaming input; exact for this checkpoint, not whole-process heap identities." };
        }
      }
    }
  }
  throw new Error("Complete checkpoint node array not found.");
}
module.exports = { countGraphNodes };
if (require.main === module) (async () => {
  const root = path.resolve(process.argv[2]), proof = JSON.parse(fs.readFileSync(path.join(root, "closeout-proof.json")));
  const cache = JSON.parse(fs.readFileSync(path.join(root, "accepted-cache.json")));
  const deadline = Date.parse(proof.startedAt) + 45 * 60 * 1000;
  const early = await countGraphNodes(path.join(root, "match-bases", cache.storage.base.hash + ".json"),
    proof.earlyStructure.checkpointGraphNodes, deadline);
  const accepted = await countGraphNodes(path.join(root, cache.runtime.file), cache.runtime.graphNodes, deadline);
  fs.writeFileSync(path.join(root, "retained-graph-counts.json"), JSON.stringify({ early, accepted }, null, 2) + "\n",
    { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ early, accepted }));
})().catch(error => { console.error(error); process.exitCode = 1; });
