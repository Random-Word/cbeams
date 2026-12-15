"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { providerSchema } = require("../provider-schema.cjs");
const { schemaBytes } = require("../tools/schema-bytes.cjs");
const { assertToolBudget } = require("./helpers/token-budget.cjs");
const S = require("../closed-tool-schema.cjs"), R = require("../order-tool-registry.cjs");

test("optional program editors and pattern authoring scopes fit their provider budgets", () => {
  const check = (scope, tools, budget) => assertToolBudget(Object.values(tools).map(({ name, description, inputSchema }) =>
    ({ name, description, parameters: providerSchema(inputSchema) })), budget, scope);
  check("commander editor", R.planning({ advanced: true }), [96500, 115500]);
  check("captain editor", R.captain({ advanced: true, authority: {
    flightModes: require("../play-commands.js").captain.properties.authority.properties.flightModes.items.enum,
    systems: ["laser", "shield", "sensor", "deceiver"], moduleMissions: true, separate: true,
    amendOrders: true, communicate: true } }), [67500, 79000]);
  check("pattern library", R.libraryPatterns(), [1100, 1100]);
  check("pattern deployment", R.deployment({ patterns: true, orbitalPlacement: true }), [4700, 5550]);
  check("granted pattern link", [R.captainPattern()], [870, 950]);
});

test("field hints preserve valid exclusive variants and do not weaken broker inputs or negative tests", () => {
  const detail = S.record({ note: { type: "string", description: "Public syntax field. ".repeat(30) } });
  const ref = { $ref: "#/$defs/detail" };
  const original = { ...S.record({ exemplar: ref, selected: { oneOf: [ref, S.record({ alternate: { const: true } })] },
    exclude: { not: ref } }), $defs: { detail } };
  const wire = providerSchema(original);
  for (const selected of [{ note: "fleet" }, { alternate: true }]) {
    const args = { exemplar: { note: "fleet" }, selected, exclude: {} };
    S.validate(args, original);
    S.validate(args, wire);
  }
  const invalid = { exemplar: { note: "fleet" }, selected: { invented: true }, exclude: {} };
  S.validate(invalid, wire);
  assert.throws(() => S.validate(invalid, original), { code: "INVALID_COMMAND" });
  assert.throws(() => S.validate({ ...invalid, exclude: { note: "fleet" } }, wire), { code: "INVALID_COMMAND" });
});

test("action signatures expose typed staged edits while ingress still enforces each variant", () => {
  const { orders } = R.planning({ commitFields: {}, duration: require("../play-commands.js").command.properties.duration });
  const wire = providerSchema(orders.inputSchema);
  const input = action => ({ stage: true, snapshotId: "boundary", changes: [{ hulls: ["a-1"], actions: [action] }] });
  for (const action of [{ action: "captain", program: { presets: ["hold-site"] } },
    { action: "sequence", legs: [{ mode: "capture", cargoId: "delivered", timeout: 100 }] },
    { action: "sensor", settings: { active: true } }]) {
    S.validate(input(action), wire);
    orders.validate(input(action));
  }
  for (const action of [{ action: "burn", power: "full", duration: 60, heading: 0 },
    { action: "sensor", settings: { active: "yes" } }])
    assert.throws(() => S.validate(input(action), wire), { code: "INVALID_COMMAND" });
  for (const action of [{ action: "capture", bodyId: "b", cargoId: "c" },
    { action: "coast", cargoId: "c" }])
    assert.throws(() => orders.validate(input(action)), { code: "INVALID_COMMAND" });
});

test("expanded byte count measures repeated nested UTF-8 schemas, ignoring references in literal data", () => {
  const literal = { const: { $ref: "literal", $defs: ["λ"] } };
  const leaf = { properties: { $ref: literal } }, nested = { type: "array", items: { $ref: "#/$defs/leaf" } };
  const ref = { $ref: "#/$defs/nested" }, tool = { name: "inspect", parameters: {
    anyOf: [ref, ref], $defs: { leaf, nested } } };
  const inline = { ...nested, items: leaf };
  const expected = [{ ...tool, parameters: { anyOf: [inline, inline] } }];
  assert.equal(schemaBytes([tool]).expanded, Buffer.byteLength(JSON.stringify(expected)));
});
