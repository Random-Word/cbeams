"use strict";

const fields = new Set(["correctiveCall", "correction", "recoveryCall", "recovery", "retry"]);

function forRegistry(registry) {
  const names = new Set(Array.isArray(registry) ? registry : Object.keys(registry));
  const has = tool => names.has(tool);
  const call = (tool, args) => has(tool) ? { tool, arguments: args } : undefined;
  const example = (tool, args) => {
    if (!has(tool)) return;
    registry[tool]?.validate?.(args);
    return `\`${tool}(${JSON.stringify(args)})\``;
  };
  const read = value => {
    if (!value?.tool) return;
    const { tool, arguments: args, effect, ...flat } = value;
    if (args !== undefined && !Object.keys(flat).length) return names.has(tool) ? value : undefined;
    const result = call(tool, args ?? flat);
    return result && effect !== undefined ? { ...result, effect } : result;
  };
  function project(value, keepPaths = false) {
    if (!value || typeof value !== "object") return value;
    let result = value;
    for (const [key, before] of Object.entries(value)) {
      const retired = key === "tool" && typeof before === "string" && !names.has(before);
      const recovery = fields.has(key) && typeof before?.tool === "string";
      const after = retired ? undefined : project(recovery ? read(before) : before, keepPaths);
      if (before === after) continue;
      if (result === value) result = Array.isArray(value) ? value.slice() : { ...value };
      if (after === undefined && (recovery || retired)) {
        if (keepPaths) result[key] = null;
        else delete result[key];
      }
      else result[key] = after;
    }
    return result;
  }
  return { has, call, example, read, project };
}

module.exports = { forRegistry };
