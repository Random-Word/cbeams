"use strict";
const assert = require("node:assert/strict");
const { schemaBytes } = require("../../tools/schema-bytes.cjs");

function assertToolBudget(tools, [rawLimit, expandedLimit], label) {
  const { raw, expanded } = schemaBytes(tools);
  assert.ok(raw <= rawLimit, `${label}: ${raw} raw bytes > ${rawLimit}`);
  assert.ok(expanded <= expandedLimit, `${label}: ${expanded} dereferenced bytes > ${expandedLimit}`);
  function walk(node, path) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node.required))
      assert.equal(new Set(node.required).size, node.required.length, `Duplicate required keys: ${path}`);
    for (const [k,v] of Object.entries(node)) walk(v, `${path}.${k}`);
  }
  for (const tool of tools) walk(tool.parameters, tool.name);
  return { raw, expanded };
}
module.exports = { assertToolBudget };
