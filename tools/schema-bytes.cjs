"use strict";
const bytes = value => Buffer.byteLength(JSON.stringify(value));

// Audit only. Count each referenced instance, without building a potentially
// exponential intermediate object. Definitions themselves are not instances.
function expanded(schema) {
  const defs = schema.$defs || {}, memo = new Map(), resolving = new Set();
  const maps = new Set(["properties", "patternProperties", "dependentSchemas", "dependencies"]);
  const children = new Set(["anyOf", "allOf", "oneOf", "items", "prefixItems", "contains", "additionalProperties",
    "if", "then", "else", "not", "propertyNames", "additionalItems", "unevaluatedItems", "unevaluatedProperties"]);
  const objectSize = (entries, sizeEntry) => 2 + Math.max(0, entries.length - 1) +
    entries.reduce((n, [k, v]) => n + bytes(k) + 1 + sizeEntry(k, v), 0);
  function size(value) {
    if (!value || typeof value !== "object") return bytes(value);
    if (value.$ref) {
      const key = value.$ref.slice(8);
      if (value.$ref !== `#/$defs/${key}` || !Object.hasOwn(defs, key) || resolving.has(key))
        throw Error(`Unresolved or recursive local reference: ${value.$ref}`);
      if (!memo.has(key)) {
        resolving.add(key); memo.set(key, size(defs[key])); resolving.delete(key);
      }
      if (Object.keys(value).length !== 1) throw Error(`Unexpected $ref siblings: ${value.$ref}`);
      return memo.get(key);
    }
    if (Array.isArray(value)) return 2 + Math.max(0, value.length - 1) + value.reduce((n, v) => n + size(v), 0);
    return objectSize(Object.entries(value).filter(([k]) => k !== "$defs"), (k, v) =>
      maps.has(k) ? objectSize(Object.entries(v), (_, child) => size(child)) : children.has(k) ? size(v) : bytes(v));
  }
  return size(schema);
}
function schemaBytes(tools) {
  const toolSizes = tools.map(tool => {
    const schema = tool.parameters ?? tool.inputSchema, raw = bytes(tool);
    return { name: tool.name, raw, expanded: raw - bytes(schema) + expanded(schema) };
  });
  return { raw: bytes(tools), expanded: 2 + Math.max(0, tools.length - 1) + toolSizes.reduce((n,t) => n + t.expanded, 0), toolSizes };
}
module.exports = { schemaBytes };
