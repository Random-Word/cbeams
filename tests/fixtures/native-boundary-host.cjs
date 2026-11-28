"use strict";
const { writeSave, restoreSave, encodeSave } = require("../../boundary-store.cjs");
const S = require("../../system-model.js"), Battle = require("../../system-battle.js");
async function main() {
  const directory = process.argv[2], ref = JSON.parse(process.argv[3]);
  const saved = await restoreSave(directory, ref), world = saved.world;
  require("../../fleet-intelligence.js").settleBubbles?.(world);
  try {
    await S.restoreRuntime(world, saved.native);
    await Battle.advance(world, S, 1);
    const native = await S.exportRuntime(world);
    const next = await writeSave(directory, encodeSave({ world: Battle.saveView(world, native), native }, 2), 2);
    console.log(JSON.stringify(next));
  } finally { Battle.discard(world); }
}
main().catch(error => { console.error(error.code || error.name); process.exitCode = 1; });
