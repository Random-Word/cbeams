"use strict";

const Commands = require("./play-commands.js");
const unsafe = new Set(["__proto__", "constructor", "prototype"]);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const record = (properties, required = Object.keys(properties)) => ({
  type: "object", properties, required: [...new Set(required)], additionalProperties: false,
});
const list = (items, minItems, maxItems) => ({ type: "array", items,
  ...(minItems !== undefined ? { minItems } : {}), ...(maxItems !== undefined ? { maxItems } : {}),
});
function enumeration(...values) {
  const type = !values.length ? null : values.every(Number.isInteger) ? "integer" :
    values.every(Number.isFinite) ? "number" : values.every(v => typeof v === "string") ? "string" :
      values.every(v => typeof v === "boolean") ? "boolean" : null;
  return type ? { type, enum: values } : { enum: values };
}
const choice = options => ({ anyOf: options });

// Keep the field constraints but not the reference manual repeated inside
// multiple planning tools. A property named "description" is still a field.
function syntaxOnly(node) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(syntaxOnly);
  return Object.fromEntries(Object.entries(node)
    .filter(([key, value]) => key !== "description" || typeof value !== "string")
    .map(([key, value]) => [key, syntaxOnly(value)]));
}

function wire(schema) {
  const intern = new Map(), memo = new WeakMap();
  function visit(node) {
    if (!node || typeof node !== "object") return node;
    if (memo.has(node)) return memo.get(node);
    const schemaNode = !Array.isArray(node) && (node.type !== undefined || node.anyOf || node.oneOf ||
      Array.isArray(node.enum) || Object.hasOwn(node, "const") || Array.isArray(node.required) || node.$ref);
    const mapped = Array.isArray(node) ? node.map(visit) :
      Object.fromEntries(Object.entries(node).filter(([name, child]) =>
        !schemaNode || name !== "required" || !Array.isArray(child) || child.length).map(([name, child]) => [name, visit(child)]));
    if (schemaNode) {
      const key = JSON.stringify(mapped);
      if (!intern.has(key)) intern.set(key, mapped);
      memo.set(node, intern.get(key));
    } else memo.set(node, mapped);
    return memo.get(node);
  }
  return Commands.wireSchema(visit(schema), { compactRefs: true });
}

function error(path, message, fields = {}) {
  return { code: "TYPED_FIELD", path, message, ...fields };
}
const pathFor = parts => parts.reduce((s, part) => typeof part === "number" ?
  `${s}[${part}]` : /^[a-zA-Z_$][\w$-]*$/.test(part) ? `${s}.${part}` : `${s}[${JSON.stringify(part)}]`, "input");
const literals = node => node?.enum || (node && Object.hasOwn(node, "const") ? [node.const] : []);
const recovery = "Correct the named field using the registered tool schema. No action was applied.";
const captainPresetsExample = 'Use "presets": ["escape-on-pickup"] or "presets": [{ "name": "escape-on-pickup" }].';
const discriminants = ["action", "stage", "verb", "mode", "kind", "type", "decision", "name", "system"];

function issuesFor(value, definition, { types = false } = {}) {
  const typeOf = v => v === undefined ? "missing" : v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
  const typeDetails = (v, schema) => {
    if (!types) return {};
    const expectedType = schema?.type ?? (schema && Object.hasOwn(schema, "const") ? typeOf(schema.const) : undefined);
    return { ...(expectedType ? { expectedType } : {}), actualType: typeOf(v) };
  };
  const resolve = schema => {
    while (schema?.$ref) {
      const name = schema.$ref.match(/^#\/\$defs\/([^/]+)$/)?.[1];
      schema = name && definition.$defs?.[name];
      if (!schema) throw new Error("Unresolved closed tool schema reference.");
    }
    return schema;
  };
  const branches = schema => {
    schema = resolve(schema);
    return Object.keys(schema).length === 1 && schema.anyOf ? schema.anyOf.flatMap(branches) : [schema];
  };
  function walk(v, schema, parts) {
    schema = resolve(schema);
    const path = pathFor(parts), issue = (message, extra) =>
      ({ ...error(path, message, { ...typeDetails(v, schema), ...extra }), parts });
    if (schema === false) return [{ ...issue("This field is not allowed in the selected variant."), forbidden: true }];
    if (schema === true) return [];
    const options = schema.anyOf || schema.oneOf;
    if (options) {
      let candidates = options.flatMap(branches);
      const matchingType = candidates.filter(s => !s.type ||
        (s.type === "integer" ? Number.isInteger(v) : s.type === typeOf(v)));
      if (matchingType.length) candidates = matchingType;
      if (object(v)) for (const key of discriminants) {
        const tagged = candidates.map(s => literals(resolve(s.properties?.[key])));
        if (!tagged.every(tags => tags.length)) continue;
        const allowed = [...new Set(tagged.flat())];
        const matches = candidates.filter((_, i) => tagged[i].includes(v[key]));
        if (!matches.length) return [{ ...error(pathFor([...parts, key]),
          Object.hasOwn(v, key) ? `Choose ${allowed.join(", ")}.` : "Required selector missing.",
          { allowedValues: allowed, ...(schema.description && key === "kind" ? { recovery: schema.description } : {}) }),
          parts: [...parts, key], value: v[key] }];
        candidates = matches;
      }
      if (object(v) && candidates.length > 1) {
        const selected = candidates.filter(candidate => candidate.required?.some(key =>
          Object.hasOwn(v, key) && candidates.every(other => other === candidate ||
            other.properties?.[key] === false ||
            other.additionalProperties === false && !Object.hasOwn(other.properties || {}, key))));
        if (selected.length === 1) candidates = selected;
      }
      const attempts = candidates.map(s => walk(v, s, parts));
      const valid = attempts.filter(a => a.length === 0);
      if (!valid.length) {
        const score = issues => issues.reduce((total, i) => total + (i.missing ? 2 : 1), 0);
        const index = attempts.reduce((best, attempt, i) => score(attempt) < score(attempts[best]) ? i : best, 0);
        const closest = attempts[index];
        if (!schema.properties) return closest;
        if (schema.description && schema.not && attempts.length > 1 &&
            attempts.every(rows => rows.length === 1 && rows[0].missing))
          return [issue(schema.description, { allowedFields: Object.keys(schema.properties) })];
        const fields = Object.keys(schema.properties).filter(key => candidates[index].properties?.[key] !== false);
        return closest.map(i => i.forbidden || i.missing && !i.allowedFields?.length ?
          { ...i, allowedFields: fields } : i);
      }
      if (schema.oneOf && valid.length > 1) return [issue("Choose exactly one input variant.")];
    }
    if (schema.allOf) {
      const failures = schema.allOf.flatMap(s => walk(v, s, parts));
      if (failures.length) return failures;
    }
    if (schema.if) {
      const branch = walk(v, schema.if, parts).length ? schema.else : schema.then;
      const failures = branch && walk(v, branch, parts);
      if (failures?.length) return failures;
    }
    if (schema.not && walk(v, schema.not, parts).length === 0)
      return [issue(schema.description || "This combination of fields is not allowed.")];
    const allowed = literals(schema);
    if (allowed.length && !allowed.includes(v))
      return [{ ...issue(`Choose ${allowed.join(", ")}.`, { allowedValues: allowed }), value: v }];
    if (schema.type === "object" || schema.properties || schema.required && object(v)) {
      if (!object(v)) return [issue("Expected an object.")];
      const properties = schema.properties || {}, fields = Object.keys(properties), problems = [];
      for (const key of schema.required || [])
        if (!Object.hasOwn(v, key)) {
          const allowedValues = literals(resolve(properties[key]));
          problems.push({ ...error(pathFor([...parts, key]), "Required field missing.", {
            ...typeDetails(undefined, resolve(properties[key])),
            allowedFields: fields, ...(allowedValues.length ? { allowedValues } : {}),
          }), parts: [...parts, key], missing: true });
        }
      if (schema.dependencies) for (const [field, keys] of Object.entries(schema.dependencies)) {
        if (!Array.isArray(keys) || !Object.hasOwn(v, field)) continue;
        for (const key of keys) if (!Object.hasOwn(v, key))
          problems.push({ ...error(pathFor([...parts, key]), `${key} is required with ${field}.`, {
            allowedFields: fields, recovery: resolve(properties[key])?.description || `Supply ${key} or omit ${field}.`,
          }), parts: [...parts, key], missing: true });
      }
      for (const key of Object.keys(v)) {
        if (unsafe.has(key) || !Object.hasOwn(properties, key)) {
          if (schema.additionalProperties !== false && !unsafe.has(key)) {
            if (object(schema.additionalProperties))
              problems.push(...walk(v[key], schema.additionalProperties, [...parts, key]));
            continue;
          }
          problems.push({ ...error(pathFor([...parts, key]), `Unknown field. Allowed: ${fields.join(", ") || "(none)"}.`,
            { ...typeDetails(v[key], { type: "absent" }), allowedFields: fields }), parts: [...parts, key], unknown: true });
        } else problems.push(...walk(v[key], properties[key], [...parts, key]));
      }
      return problems;
    }
    if (schema.type === "array") {
      if (!Array.isArray(v)) return [issue("Expected an array.")];
      const { minItems, maxItems, uniqueItems } = schema;
      if (minItems !== undefined && v.length < minItems || maxItems !== undefined && v.length > maxItems)
        return [issue("Array length outside the documented limits.", { minItems, maxItems })];
      if (uniqueItems && new Set(v.map(item => typeof item === "object" ? JSON.stringify(item) : item)).size !== v.length)
        return [issue("Array entries must be unique.")];
      return schema.items === undefined ? [] : v.flatMap((item, index) => walk(item, schema.items, [...parts, index]));
    }
    if (schema.type === "number" || schema.type === "integer") {
      if (!Number.isFinite(v) || schema.type === "integer" && !Number.isInteger(v))
        return [issue(`Expected a finite ${schema.type}.`)];
      const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = schema;
      if (minimum !== undefined && v < minimum || maximum !== undefined && v > maximum ||
          exclusiveMinimum !== undefined && v <= exclusiveMinimum || exclusiveMaximum !== undefined && v >= exclusiveMaximum)
        return [issue("Value outside the documented limits.", { minimum, maximum, exclusiveMinimum, exclusiveMaximum })];
    } else if (schema.type === "null") {
      if (v !== null) return [issue("Expected null.")];
    } else if (schema.type && typeof v !== schema.type) return [issue(`Expected ${schema.type}.`)];
    if (typeof v === "string") {
      const { minLength, maxLength, pattern } = schema;
      const length = minLength === undefined && maxLength === undefined ? 0 : [...v].length;
      if (minLength !== undefined && length < minLength || maxLength !== undefined && length > maxLength)
        return [issue("Text length outside the documented limits.", { minLength, maxLength })];
      if (pattern !== undefined && !(new RegExp(pattern)).test(v))
        return [issue("Text does not match the documented pattern.", { pattern })];
    }
    return [];
  }
  return walk(value, definition, []);
}

function typo(actual, allowed) {
  if (typeof actual !== "string" || actual.length < 3 || actual.length > 64) return;
  const a = actual.toLowerCase();
  const matches = allowed.filter(candidate => {
    if (typeof candidate !== "string") return false;
    const b = candidate.toLowerCase();
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
    return a.length === b.length ?
      i === a.length || a.slice(i + 1) === b.slice(i + 1) ||
        a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2) :
      a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  });
  if (matches.length === 1) return matches[0];
}

function validate(value, definition, { tool, example, types = false } = {}) {
  const problems = issuesFor(value, definition, { types });
  if (!problems.length) return value;
  for (const problem of problems) {
    if (problem.parts.some((key, i, parts) => key === "program" && ["preset", "presets"].includes(parts[i + 1])))
      problem.recovery = `${captainPresetsExample} Use params inside an object entry to tune its preset. No action was applied.`;
  }
  const guess = (example && example(value, problems)) || (() => {
    const actionable = problems.filter(p => !p.missing);
    if (actionable.length !== 1 || !tool) return;
    const p = actionable[0], input = structuredClone(value);
    const parent = p.parts.slice(0, -1).reduce((v, key) => v?.[key], input);
    const key = p.parts.at(-1);
    if (!object(parent) || !Object.hasOwn(parent, key) || unsafe.has(key)) return;
    if (p.unknown) {
      const next = typo(key, p.allowedFields);
      if (!next || Object.hasOwn(parent, next)) return;
      parent[next] = parent[key];
      delete parent[key];
    } else {
      const next = typo(p.value, p.allowedValues || []);
      if (next === undefined) return;
      parent[key] = next;
    }
    return input;
  })();
  throw Object.assign(new Error(problems[0].message), {
    code: "INVALID_COMMAND", correctable: true, recovery: problems[0].recovery || recovery,
    issues: problems.map(({ parts, unknown, missing, forbidden, value, ...issue }) => ({ recovery, ...issue })),
    ...(tool && guess && Buffer.byteLength(JSON.stringify(guess)) <= 2048 && !issuesFor(guess, definition).length ?
      { correctiveCall: { tool, arguments: guess } } : {}),
  });
}

module.exports = { record, list, enumeration, choice, wire, validate, captainPresetsExample, syntaxOnly };
