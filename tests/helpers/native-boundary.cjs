"use strict";
const S = require("../../system-model.js"), { serialize, deserialize } = require("node:v8");
module.exports = async function restoreBoundary(world) {
  const native = world.engagement ? await S.exportRuntime(world) : null;
  const restored = deserialize(serialize(world));
  require("../../fleet-intelligence.js").settleBubbles?.(restored);
  if (native) await S.restoreRuntime(restored, deserialize(serialize(native)));
  return restored;
};
