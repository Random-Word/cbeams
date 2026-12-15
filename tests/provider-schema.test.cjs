"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Commands = require("../play-commands.js");
const Typed = require("../closed-tool-schema.cjs");
const Registry = require("../order-tool-registry.cjs");
const MapTool = require("../commander-map.cjs");
const { providerSchema, geminiWireSchema } = require("../provider-schema.cjs");

function assertGeminiShape(schema) {
  const defs = schema.$defs || {}, live = new Set();
  function walk(node, path) {
    if (typeof node === "boolean") return;
    assert.ok(Object.keys(node).length, `${path}: empty schema`);
    for (const key of ["not", "dependencies", "dependentRequired", "propertyNames", "if", "then", "else"])
      assert.ok(!Object.hasOwn(node, key), `${path}: ${key}`);
    if (node.anyOf || node.oneOf)
      assert.ok(!node.properties && !node.required && node.type !== "object", `${path}: mixed union`);
    if (node.enum || Object.hasOwn(node, "const")) assert.equal(typeof node.type, "string", `${path}: untyped literal`);
    if (node.properties) assert.equal(node.type, "object", `${path}: untyped object`);
    if (node.items !== undefined) assert.equal(node.type, "array", `${path}: untyped array`);
    if (node.$ref && node.$ref !== "#") {
      const name = node.$ref.slice("#/$defs/".length);
      assert.ok(Object.hasOwn(defs, name), `${path}: unresolved ${node.$ref}`);
      if (!live.has(name)) { live.add(name); walk(defs[name], `$defs.${name}`); }
    }
    for (const [field, sub] of Object.entries(node.properties || {})) walk(sub, `${path}.${field}`);
    if (node.items) walk(node.items, `${path}[]`);
    for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"])
      node[key]?.forEach((sub, i) => walk(sub, `${path}.${key}[${i}]`));
  }
  walk(schema, "parameters");
  assert.deepEqual([...live].sort(), Object.keys(defs).sort(), "only reachable definitions are published");
}

const resolve = (root, schema) => schema.$ref ? resolve(root, root.$defs[schema.$ref.slice(8)]) : schema;
function records(root, schema) {
  const node = resolve(root, schema);
  return node.anyOf ? node.anyOf.flatMap(row => records(root, row)) : [node];
}

test("Gemini declarations type literals and nested shapes without touching the ingress schema", () => {
  const source = { properties: {
    values: { items: { properties: {
      kind: { enum: ["collision-avoidance"] }, enabled: { const: true }, held: { enum: [false] },
      setting: { enum: ["auto", false, 2, 2.5, null], description: "Use auto, disable, or choose a value." },
    } } },
    tree: { $ref: "#/$defs/branch" },
  }, $defs: {
    branch: { properties: { next: { $ref: "#/$defs/branch" } }, additionalProperties: false },
    condition: { required: ["tree"] },
    unused: { $ref: "#/$defs/unusedChild" },
    unusedChild: { enum: ["not published"] },
  }, not: { $ref: "#/$defs/condition" }, dependencies: { tree: ["values"] }, dependentRequired: { tree: ["values"] },
  propertyNames: { pattern: "^tree$" }, if: { required: ["tree"] }, then: { required: ["values"] },
  else: { required: ["tree"] }, additionalProperties: false };
  const original = structuredClone(source), schema = geminiWireSchema(source);
  assertGeminiShape(schema);
  assert.deepEqual(Object.keys(schema.$defs), ["branch"]);
  const values = schema.properties.values.items.properties;
  assert.deepEqual(values.kind, { type: "string", enum: ["collision-avoidance"] });
  assert.deepEqual(values.enabled, { type: "boolean", const: true });
  assert.deepEqual(values.held, { type: "boolean", enum: [false] });
  assert.deepEqual(values.setting, { description: original.properties.values.items.properties.setting.description, anyOf: [
    { type: "string", enum: ["auto"] }, { type: "boolean", enum: [false] },
    { anyOf: [{ type: "number", minimum: 2, maximum: 2 }, { type: "number", minimum: 2.5, maximum: 2.5 }] }, { type: "null" },
  ] });
  assert.deepEqual(source, original);
});

test("Gemini fixed-planning durations remain exact numeric choices in both schemas", () => {
  const duration = { type: "integer", minimum: 60, maximum: 600, default: 600, enum: [60, 600] };
  const original = Typed.record({ duration });
  const wire = geminiWireSchema(original, { objectRoot: true });
  assertGeminiShape(wire);
  assert.deepEqual(wire.properties.duration, { default: 600,
    anyOf: [60, 600].map(seconds => ({ type: "integer", minimum: seconds, maximum: seconds })) });
  for (const schema of [wire, original]) {
    for (const value of [60, 600]) Commands.validate({ duration: value }, schema);
    for (const value of ["600", 120]) assert.throws(() => Commands.validate({ duration: value }, schema), { code: "INVALID_COMMAND" });
  }
});

test("Gemini union branches keep shared required fields and intersect field constraints", () => {
  const input = {
    type: "object", description: "Choose an argument form.",
    properties: {
      snapshotId: { type: "string", minLength: 4, pattern: "^[a-z]+" },
      values: { items: { type: "integer", minimum: 3, maximum: 7 }, minItems: 1, description: "Sample values." },
    }, required: ["snapshotId"],
    anyOf: [
      { properties: { values: { minItems: 0, maxItems: 2, items: { maximum: 6 } } }, required: ["values"] },
      { properties: { snapshotId: {}, empty: { const: true } }, required: ["empty"] },
    ],
  };
  const schema = geminiWireSchema(input);
  assertGeminiShape(schema);
  assert.equal(schema.description, input.description);
  const [values, empty] = schema.anyOf;
  assert.deepEqual(values.required, ["snapshotId", "values"]);
  assert.deepEqual(empty.required, ["snapshotId", "empty"]);
  assert.deepEqual(resolve(schema, empty.properties.snapshotId), input.properties.snapshotId);
  assert.deepEqual(resolve(schema, values.properties.values), {
    type: "array", items: { type: "integer", minimum: 3, maximum: 6 },
    minItems: 1, maxItems: 2, description: "Sample values.",
  });
  const wireRoot = geminiWireSchema(input, { objectRoot: true });
  assertGeminiShape(wireRoot);
  assert.equal(wireRoot.type, "object");
  assert.deepEqual(wireRoot.required, ["snapshotId"]);
  assert.match(wireRoot.description, /snapshotId, values; snapshotId, empty=true/);
  assert.equal(wireRoot.additionalProperties, true);
});

test("commander and captain v21 action declarations are compact and leave the actual target gates intact", () => {
  const commander = Registry.planning({ rulesVersion: 21 }).edit_actions;
  const captain = Registry.captain({ rulesVersion: 21, authority: {
    flightModes: ["intercept", "capture"], systems: ["laser", "sensor"], moduleMissions: true,
  } }).stage_actions;
  for (const [tool, makeInput] of [
    [commander, action => ({ snapshotId: "boundary", changes: [{ hulls: ["a-1"], actions: [action] }] })],
    [captain, action => ({ changes: [action] })],
  ]) {
    const source = tool.inputSchema, schema = geminiWireSchema(source);
    assertGeminiShape(schema);
    assert.ok(Object.keys(schema.$defs).length, "repeated action shapes are compacted");
    const change = resolve(schema, schema.properties.changes.items);
    const actions = tool === commander ? resolve(schema, change.anyOf[0].properties.actions.items) : change;
    const intercept = records(schema, actions)
      .find(row => resolve(schema, row.properties.action).enum.includes("intercept"));
    assert.equal(intercept.type, "object");
    assert.ok(intercept.required.includes("action"));
    assert.equal(resolve(schema, intercept.properties.contactId).type, "string");
    assert.equal(resolve(schema, intercept.properties.cargoId).type, "string");
    const valid = makeInput({ action: "intercept", contactId: "track" });
    tool.validate(valid);
    assert.throws(() => tool.validate(makeInput({ action: "intercept", contactId: "track", cargoId: "cargo" })),
      { code: "INVALID_COMMAND" });
    assert.throws(() => tool.validate(makeInput({ action: "intercept", contactId: "track", typo: true })),
      { code: "INVALID_COMMAND" });
    assert.notEqual(source, schema);
  }
  const dependency = { type: "object", properties: { a: { type: "string" }, b: { type: "string" } },
    dependencies: { a: ["b"] }, additionalProperties: false };
  assertGeminiShape(geminiWireSchema(dependency));
  for (const validate of [Typed.validate, Commands.validate])
    assert.throws(() => validate({ a: "value" }, dependency), { code: "INVALID_COMMAND" });
});

test("the map's factored focus restores the radius schema only to variants that accept it", () => {
  const factored = providerSchema(MapTool.inputSchema);
  assert.deepEqual(factored.properties.focus.oneOf[0].properties.radiusKm, {});
  const schema = geminiWireSchema(factored);
  assertGeminiShape(schema);
  assert.deepEqual(schema, geminiWireSchema(MapTool.inputSchema));
  const [id, center, bbox] = schema.properties.focus.oneOf;
  assert.deepEqual(id.required, ["id"]);
  assert.deepEqual(center.required, ["center", "radiusKm"]);
  assert.deepEqual(bbox.required, ["bbox"]);
  for (const variant of [id, center]) assert.deepEqual(resolve(schema, variant.properties.radiusKm), {
    type: "number", minimum: .001, maximum: 1e9,
  });
  assert.ok(!Object.hasOwn(bbox.properties, "radiusKm"));
});
