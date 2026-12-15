"use strict";
const Typed = require("./closed-tool-schema.cjs");

// Provider discovery only. The broker validates against the original definition.
// Some providers inline local $refs before tokenization. A repeated large object
// is documented once in place; subsequent occurrences point to its labelled shape.
const cache = new WeakMap();
const maps = new Set(["properties", "patternProperties", "dependentSchemas", "dependencies"]);
const children = new Set(["items", "prefixItems", "contains", "additionalProperties", "allOf", "if", "then", "else", "not",
  "propertyNames", "additionalItems", "unevaluatedItems", "unevaluatedProperties"]);
// The editor documents the full shape and the broker still validates it at ingress.
const discovery = "x-object-discovery";
const objectPreview = node => node?.[discovery] && { type: "object", description: node[discovery] };
function factorUnion(node) {
  const rows = node.anyOf || node.oneOf;
  if (!Array.isArray(rows) || rows.length < 2 || node.additionalProperties === false ||
      !rows.every(row => row?.additionalProperties === false && row.properties)) return node;
  const fields = new Map(), lifted = {};
  for (const row of rows) for (const [k, schema] of Object.entries(row.properties)) {
    const text = JSON.stringify(schema), first = fields.get(k);
    if (!first) fields.set(k, { schema, text, count: 1 });
    else { first.count++; if (first.text !== text) first.differs = true; }
  }
  for (const [k, { schema, text, count, differs }] of fields)
    if (!differs && !node.properties?.[k] && (count - 1) * (text.length - 2) > k.length + 20) lifted[k] = schema;
  if (!Object.keys(lifted).length) return node;
  return { ...node, properties: { ...node.properties, ...lifted },
    [node.anyOf ? "anyOf" : "oneOf"]: rows.map(row => ({ ...row, properties:
      Object.fromEntries(Object.entries(row.properties).map(([k, v]) => [k, Object.hasOwn(lifted, k) ? {} : v])) })) };
}
function providerSchema(root) {
  if (!root || typeof root !== "object") return root;
  if (cache.has(root)) return cache.get(root);
  const defs = root.$defs || {}, sizes = new Map(), examples = new Map(), retained = {};
  // Discovery presents long tagged unions as a typed field dictionary and
  // per-selector signatures. The broker checks the original closed variants.
  function signatures(node) {
    const [tag] = node.required || [];
    if (!["action", "mode", "verb"].includes(tag) || !node.anyOf || node.anyOf.length < 5) return node;
    const fields = new Map(), forms = [], tags = new Set(), separate = [];
    for (const row of node.anyOf) {
      const selector = row.properties?.[tag];
      const values = (selector?.$ref ? defs[selector.$ref.slice(8)] : selector)?.enum;
      if (!row.properties || row.additionalProperties !== false || values?.length !== 1) return node;
      // Each system has a distinct settings object. Keep that binding explicit.
      if (row.properties.settings) { separate.push(row); continue; }
      const args = [];
      for (const [field, schema] of Object.entries(row.properties)) {
        if (field === tag) continue;
        if (!fields.has(field)) fields.set(field, new Map());
        fields.get(field).set(JSON.stringify(schema), schema);
        args.push(field + (row.required?.includes(field) ? "" : "?"));
      }
      tags.add(values[0]);
      forms.push(`${values[0]}:${args.join(",")}`);
    }
    if (forms.length < 5) return node;
    const properties = { [tag]: { enum: [...tags], description:
      `Fields by ${tag} (? optional, choose one target): ${forms.join("; ")}` } };
    for (const [name, options] of fields) properties[name] = options.size === 1 ?
      options.values().next().value : { anyOf: [...options.values()] };
    const grouped = { properties, additionalProperties: false };
    abbreviated++;
    const { anyOf, ...common } = node;
    return { ...common, ...(separate.length ? { anyOf: [grouped, ...separate] } : grouped) };
  }
  let abbreviated = 0;
  function weight(node) {
    if (!node || typeof node !== "object") return 0;
    if (Array.isArray(node)) return node.reduce((n, child) => n + weight(child), 2);
    if (node.$ref) {
      const key = node.$ref.slice(8);
      if (!sizes.has(key)) sizes.set(key, weight(defs[key]));
      return sizes.get(key);
    }
    return Object.entries(node).reduce((n, [key, value]) => n + key.length + 4 +
      (maps.has(key) ? Object.entries(value).reduce((total, [name, child]) => total + name.length + 4 + weight(child), 2) :
        children.has(key) || key === "anyOf" || key === "oneOf" ? weight(value) : (JSON.stringify(value)?.length ?? 0)), 2);
  }
  function visit(node, field, required, exact = false) {
    if (!node || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(child => visit(child, field, required, exact));
    if (node.$ref) {
      const key = node.$ref.slice(8), shape = defs[key];
      if (!Object.hasOwn(defs, key)) throw Error(`Unresolved provider schema: ${node.$ref}`);
      if (exact) return visit(shape, field, required, true);
      const preview = objectPreview(shape);
      if (preview) { abbreviated++; return preview; }
      if (weight(node) >= 450 && (shape.type === "object" || shape.anyOf || shape.oneOf || shape.type === "array")) {
        const label = examples.get(key);
        if (label) {
          abbreviated++;
          return { ...(shape.type ? { type: shape.type } : {}), ...(shape.type === "array" ? { items: {} } : {}),
            description: `Use the ${label} format in this tool.` };
        }
        const title = `${field} (${key})`;
        examples.set(key, title);
        return { ...visit(shape, field), title };
      }
      if (!Object.hasOwn(retained, key)) retained[key] = visit(shape, field);
      return node;
    }
    const preview = !exact && objectPreview(node);
    if (preview) { abbreviated++; return preview; }
    node = factorUnion(exact ? node : signatures(node));
    const result = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === "$defs" || k === discovery) continue;
      if (k === "type" && node.enum?.length && node.enum.every(value => typeof value === v)) continue;
      if (k === "required" && Array.isArray(v)) {
        const keys = [...new Set(v)].filter(key => !required?.includes(key));
        if (keys.length) result.required = keys;
      } else if (maps.has(k)) result[k] = Object.fromEntries(Object.entries(v).map(([name, s]) =>
        [name, Array.isArray(s) ? s : visit(s, name, undefined, exact)]));
      else if (k === "anyOf" || k === "oneOf") {
        const before = abbreviated, variants = visit(v, field, node.required, exact);
        // A hint can make disjoint variants overlap; discovery must not exclude
        // a valid call. The original validator still checks exclusivity.
        result[k === "oneOf" && abbreviated !== before ? "anyOf" : k] = variants;
      } else if (children.has(k)) result[k] = visit(v, field, undefined, exact || k === "not" || k === "if");
      else result[k] = v;
    }
    return result;
  }
  const wire = visit(root, "input");
  if (Object.keys(retained).length) wire.$defs = retained;
  cache.set(root, wire);
  return wire;
}

const validationOnly = new Set(["not", "dependencies", "dependentRequired", "propertyNames", "if", "then", "else"]);
const annotations = new Set(["title", "description", "default", "examples"]);
const schemaMaps = new Set(["properties", "patternProperties", "dependentSchemas"]);
const schemaLists = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
const schemaChildren = new Set(["items", "contains", "additionalProperties", "additionalItems", "unevaluatedItems",
  "unevaluatedProperties", "contentSchema"]);
const lowerBounds = ["minimum", "exclusiveMinimum", "minLength", "minItems", "minProperties"];
const upperBounds = ["maximum", "exclusiveMaximum", "maxLength", "maxItems", "maxProperties"];
const anyValue = { anyOf: ["string", "number", "boolean", "object", "array", "null"].map(type => ({ type })) };
const objectSchema = node => node && typeof node === "object" && !Array.isArray(node);
const unionKey = node => node?.oneOf ? "oneOf" : node?.anyOf ? "anyOf" : undefined;
const refName = ref => ref?.match(/^#\/\$defs\/([^/]+)$/)?.[1]?.replace(/~1/g, "/").replace(/~0/g, "~");
const literalType = value => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

function mapSchemaChildren(node, map) {
  for (const [key, child] of Object.entries(node)) {
    if (schemaMaps.has(key)) node[key] = Object.fromEntries(Object.entries(child)
      .filter(([, sub]) => sub !== false).map(([field, sub]) => [field, map(sub)]));
    else if (schemaLists.has(key) || key === "items" && Array.isArray(child)) node[key] = child.map(map);
    else if (schemaChildren.has(key) && objectSchema(child)) node[key] = map(child);
  }
  return node;
}

// Normalize the original declaration, before the ACP discovery projection can
// abbreviate shapes or factor closed branches into shared placeholder fields.
function geminiWireSchema(root, { objectRoot = false } = {}) {
  if (root === undefined) return root;
  const defs = root?.$defs || {}, memo = new WeakMap();
  function definition(ref) {
    if (ref === "#") return root;
    const name = refName(ref);
    if (!name || !Object.hasOwn(defs, name)) throw Error(`Unresolved Gemini tool schema: ${ref}`);
    return defs[name];
  }
  function resolveHead(node) {
    const seen = new Set(), constraints = [];
    while (node?.$ref) {
      const { $ref, ...siblings } = node;
      if (seen.has($ref)) throw Error(`Cyclic Gemini tool schema alias: ${$ref}`);
      seen.add($ref);
      if (Object.keys(siblings).length) constraints.push(siblings);
      node = definition($ref);
    }
    return constraints.reduceRight(merge, node);
  }
  function merge(parent, branch) {
    if (parent === false || branch === false) return false;
    if (!objectSchema(parent) || !Object.keys(parent).length) return branch;
    if (!objectSchema(branch) || !Object.keys(branch).length || parent === branch) return parent;
    if (parent.$ref && parent.$ref === branch.$ref && Object.keys(branch).length === 1) return parent;
    parent = resolveHead(parent); branch = resolveHead(branch);
    if (!objectSchema(parent) || !objectSchema(branch)) return merge(parent, branch);
    const union = unionKey(parent);
    if (union && unionKey(branch))
      return { ...parent, [union]: parent[union].map(row => merge(row, branch)) };
    const result = { ...parent, ...branch };
    if (parent.properties || branch.properties) {
      const a = parent.properties || {}, b = branch.properties || {};
      result.properties = Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(key => {
        // A closed branch's omitted fields are not legal in that variant.
        const shared = Object.hasOwn(a, key), local = Object.hasOwn(b, key);
        if (parent.additionalProperties === false && !shared || branch.additionalProperties === false && !local) return [];
        return [[key, shared && local ? merge(a[key], b[key]) : local ? b[key] : a[key]]];
      }));
    }
    if (parent.required || branch.required)
      result.required = [...new Set([...(parent.required || []), ...(branch.required || [])])];
    if (parent.additionalProperties === false || branch.additionalProperties === false) result.additionalProperties = false;
    if (objectSchema(parent.items) && objectSchema(branch.items)) result.items = merge(parent.items, branch.items);
    if (parent.enum && branch.enum) result.enum = branch.enum.filter(value => parent.enum.includes(value));
    if (parent.description && branch.description && parent.description !== branch.description)
      result.description = `${parent.description} ${branch.description}`;
    for (const [bounds, tighter] of [[lowerBounds, Math.max], [upperBounds, Math.min]]) for (const key of bounds)
      if (typeof parent[key] === "number" && typeof branch[key] === "number") result[key] = tighter(parent[key], branch[key]);
    return result;
  }
  function visit(node) {
    if (!objectSchema(node)) return typeof node === "boolean" ? anyValue : node;
    if (memo.has(node)) return memo.get(node);
    const result = normalize(node);
    memo.set(node, result);
    return result;
  }
  function normalize(node) {
    const preview = objectPreview(node);
    if (preview) return preview;
    const shape = Object.fromEntries(Object.entries(node).filter(([key]) => key !== "$defs" && !validationOnly.has(key)));
    if (shape.$ref && Object.keys(shape).length > 1) return visit(resolveHead(shape));
    const union = unionKey(shape);
    if (union) {
      const rows = shape[union];
      delete shape[union];
      const notes = Object.fromEntries(Object.entries(shape).filter(([key]) => annotations.has(key)));
      const shared = Object.fromEntries(Object.entries(shape).filter(([key]) => !annotations.has(key)));
      return { ...notes, [union]: rows.map(row => merge(shared, row)).filter(row => row !== false).map(visit) };
    }
    if (shape.properties || shape.required || shape.additionalProperties !== undefined) shape.type ??= "object";
    if (shape.items !== undefined || shape.prefixItems) shape.type ??= "array";
    if (shape.enum || Object.hasOwn(shape, "const")) {
      const groups = new Map();
      for (const value of shape.enum || [shape.const]) {
        const type = literalType(value);
        if (!groups.has(type)) groups.set(type, []);
        groups.get(type).push(value);
      }
      if (groups.size > 1) {
        const { enum: _, ...rest } = shape;
        const notes = Object.fromEntries(Object.entries(rest).filter(([key]) => annotations.has(key)));
        const constraints = Object.fromEntries(Object.entries(rest).filter(([key]) => !annotations.has(key)));
        return { ...notes, anyOf: [...groups].map(([type, values]) => visit({ ...constraints, type,
          ...(type === "null" ? {} : { enum: values }) })) };
      }
      shape.type ??= groups.keys().next().value || "string";
      if (shape.type === "null") delete shape.enum;
      if (["integer", "number"].includes(shape.type) && shape.enum?.length && shape.enum.every(Number.isFinite)) {
        // Gemini enums are strings; singleton ranges keep numeric choices exact on the wire.
        const { enum: values, ...numeric } = shape;
        const choices = values.map(value => ({ minimum: value, maximum: value }));
        return visit(choices.length === 1 ? merge(numeric, choices[0]) : { ...numeric, anyOf: choices });
      }
    }
    if (shape.items === false && !shape.prefixItems) { delete shape.items; shape.maxItems = 0; }
    if (shape.items === true) shape.items = anyValue;
    if (Object.keys(shape).every(key => annotations.has(key))) return { ...shape, ...anyValue };
    return mapSchemaChildren(shape, visit);
  }
  function toolObject(shape) {
    // The pinned SDK drops declarations without type:object at the root.
    // Keep root variants' field formats and list their required combinations
    // in the description; the broker still checks the exact variant.
    const rows = [], pending = new Set();
    function collect(node) {
      if (node.$ref) {
        if (pending.has(node.$ref)) throw Error(`Cyclic Gemini tool root: ${node.$ref}`);
        pending.add(node.$ref); collect(visit(definition(node.$ref))); pending.delete(node.$ref);
      } else if (unionKey(node)) node[unionKey(node)].forEach(collect);
      else rows.push(node);
    }
    collect(shape);
    const byField = new Map(), common = (rows[0]?.required || []).filter(key => rows.every(row => row.required?.includes(key)));
    for (const row of rows) for (const [key, sub] of Object.entries(row.properties || {})) {
      if (!byField.has(key)) byField.set(key, new Map());
      byField.get(key).set(JSON.stringify(sub), sub);
    }
    const forms = [...new Set(rows.map(row => {
      const required = (row.required || []).map(key => {
        const sub = row.properties?.[key], values = sub?.enum ?? (sub && Object.hasOwn(sub, "const") ? [sub.const] : []);
        return values.length === 1 ? `${key}=${JSON.stringify(values[0])}` : key;
      }).join(", ") || "(none)";
      return row.description ? `${required} (${row.description})` : required;
    }))];
    return {
      ...Object.fromEntries(Object.entries(shape).filter(([key]) => annotations.has(key))),
      type: "object", properties: Object.fromEntries([...byField].map(([key, options]) =>
        [key, options.size === 1 ? options.values().next().value : { anyOf: [...options.values()] }])),
      required: common, additionalProperties: !rows.every(row => row.additionalProperties === false),
      description: [shape.description, `Required fields by argument form: ${forms.join("; ")}.`].filter(Boolean).join(" "),
    };
  }
  let shape = visit(root);
  if (objectRoot && objectSchema(shape) && (unionKey(shape) || shape.$ref)) shape = toolObject(shape);
  const seen = new Set(), live = new Map();
  function retain(node) {
    if (!objectSchema(node) || seen.has(node)) return;
    seen.add(node);
    if (node.$ref && node.$ref !== "#" && !live.has(refName(node.$ref))) {
      const name = refName(node.$ref), member = visit(definition(node.$ref));
      live.set(name, member);
      retain(member);
    }
    for (const [key, child] of Object.entries(node)) {
      if (schemaMaps.has(key)) Object.values(child).forEach(retain);
      else if (schemaLists.has(key) || key === "items" && Array.isArray(child)) child.forEach(retain);
      else if (schemaChildren.has(key)) retain(child);
    }
  }
  retain(shape);
  return Typed.wire(live.size ? { ...shape, $defs: Object.fromEntries(live) } : shape);
}
module.exports = { providerSchema, geminiWireSchema };
