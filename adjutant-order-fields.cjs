"use strict";
const C = require("./play-commands.js");
const S = require("./closed-tool-schema.cjs");

// These public authoring sections are independent of any ship, draft or match.
// Keep common scalars inline; expand uncommon nested records on request rather
// than sending the whole flight/program grammar at every tool call.
const sections = { flight: C.flight, systems: C.systems, moduleMissions: C.moduleMissions,
  captain: C.captain, deployment: C.deployment, wakeRules: C.command.properties.wakeRules,
  squadrons: C.command.properties.squadrons };
const hidden = new Set(["entrySources", "compiled", "authoritySource"]);
const parameters = { section: S.enumeration(...Object.keys(sections)), path: S.list(
  S.choice([{ type: "string", maxLength: 80 }, { type: "integer", minimum: 0 }]), 0, 32) };
const branches = node => node.oneOf ?? node.anyOf;
const type = node => node.type || (branches(node)?.every(row => type(row) === "object") ? "object" : undefined);
const children = node => node.properties || node.items || node.additionalProperties && typeof node.additionalProperties === "object" || branches(node);

function outline(node, section, path, depth) {
  if (!node || typeof node !== "object") return node;
  if (depth < 0 && children(node)) {
    const kind = type(node);
    return { ...(kind ? { type: kind } : {}), ...(kind === "array" ? { items: {} } : {}),
      description: `Fields: inspect_order_fields ${JSON.stringify({ section, path })}` };
  }
  const child = (s, key, d = depth - 1) => outline(s, section, [...path, key], d);
  const result = { ...node };
  if (node === C.captain) result.description = "Complete program; inspect the own hull's current program before editing.";
  if (node.properties) {
    result.properties = Object.fromEntries(Object.entries(node.properties)
      .filter(([k]) => node !== C.captain || !hidden.has(k)).map(([k, v]) => [k, child(v, k)]));
    // An unchanged compiled program from the browser may carry provenance.
    if (node === C.captain) delete result.additionalProperties;
  }
  if (branches(node)) {
    const key = node.oneOf ? "oneOf" : "anyOf";
    result[key] = branches(node).map((v, i) => child(v, i, depth));
  }
  if (node.items) result.items = child(node.items, "[]");
  if (typeof node.additionalProperties === "object") result.additionalProperties = child(node.additionalProperties, "*");
  return result;
}

function inspect({ section, path = [] }) {
  let node = sections[section];
  for (const key of path) {
    node = typeof key === "number" ? branches(node)?.[key] :
      key === "[]" ? node.items : key === "*" ? node.additionalProperties :
      node.properties && Object.hasOwn(node.properties, key) && !(node === C.captain && hidden.has(key)) ? node.properties[key] : undefined;
    if (!node || typeof node !== "object") throw Object.assign(new Error("Choose a field path from the previous outline."),
      { code: "ADJUTANT_SCHEMA_PATH", status: 400 });
  }
  return { section, path, schema: S.wire(outline(node, section, path, 0)) };
}
const discovery = new Map(Object.entries(sections).map(([section, node]) =>
  [node, outline(node, section, [], section === "deployment" ? 2 : -1)]));

const group = C.command.properties.groups.items;
const previewGroup = S.record(Object.fromEntries(Object.entries(group.properties).map(([field, schema]) =>
  [field, field === "shipIds" ? schema : { ...(type(schema) ? { type: type(schema) } : {}),
    ...(type(schema) === "array" ? { items: {} } : {}), description: `Use stage_orders.groups[].${field}.` }])), group.required);

function wire(name, definition) {
  const replace = node => {
    if (!node || typeof node !== "object") return node;
    if (name === "preview_orders" && node === group) return previewGroup;
    if (name === "validate_deployment" && node === C.deployment) return {
      type: "object", description: "Use stage_deployment.plan (ships plus arrivalGroups or bearing, heading and speed)." };
    if (discovery.has(node)) return discovery.get(node);
    if (Array.isArray(node)) return node.map(replace);
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, replace(v)]));
  };
  return S.wire(replace(definition));
}
module.exports = { parameters, inspect, wire };
