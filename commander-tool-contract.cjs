"use strict";

const Format = require("./agent-surface-format.cjs");
const Play = require("./play-state.js");
const Commands = require("./play-commands.js");
const Typed = require("./closed-tool-schema.cjs");
const PatternInspect = require("./pattern-inspect.js");
const PatternSchema = require("./pattern-schema.js");

function inspection(definition, receiver = false, patterns = false, strikes = false) {
  const { properties } = definition, { kind } = properties;
  const safeFacets = receiver ? Play.receiverFacets : Play.facets;
  const variants = kind.enum.map(value => ({
    properties: { kind: { const: value }, facet: { enum: Play.kindFacets[value].filter(f => safeFacets.includes(f)) } },
    required: ["kind"],
  }));
  if (patterns && !receiver) {
    const notPattern = Object.keys(properties).filter(key => !["kind", "id", "facet", "cursor", "snapshotId"].includes(key));
    const fields = { kind: { const: "pattern" }, ...Object.fromEntries(notPattern.map(key => [key, false])) };
    variants.push({ properties: { ...fields, facet: { const: "state" } }, required: ["kind"] },
      { properties: { ...fields, facet: { enum: ["slots", "recall", "intent", "assignments", "deviations"] } }, required: ["kind", "facet", "id"] });
  }
  if (strikes && !receiver) {
    const fields = ["kind", "facet", "id", "snapshotId"];
    variants.push({ properties: { ...Object.fromEntries(Object.keys(properties).filter(key => !fields.includes(key)).map(key => [key, false])),
      kind: { const: "ship" }, facet: { const: "missile-designation" },
      id: Commands.missileStrikeRequest.properties.shipIds.items }, required: fields });
  }
  return { ...definition, properties: { ...properties, kind: patterns && !receiver ?
    { ...kind, enum: [...kind.enum, "pattern"] } : kind, facet: { type: "string" } }, ...Typed.choice(variants) };
}

const patternAvailability = launchable => ({ launchable,
  ...(launchable === false ? { kind: "kit", why: "no detachable slots" } : {}) });
const patternSummary = ({ id, revision, title, roles, variantCount, launchable }) =>
  ({ id, rev: revision, title, roles, variantCount, ...patternAvailability(launchable) });
function patternFailure(error, correctiveCall) {
  if (!error.code?.startsWith("PATTERN_")) throw error;
  const issues = (error.issues || []).map(issue => ({ code: error.code, ...issue,
    message: issue.message || issue.repair || error.message, recovery: issue.recovery || issue.repair }));
  return Object.assign(error, { correctable: true, issues,
    recovery: issues[0]?.recovery || error.recovery || error.message, ...(correctiveCall ? { correctiveCall } : {}) });
}

function libraryPatterns({ library, writable = false, editId, validateInCall = true }) {
  const scope = require("./order-tool-registry.cjs").libraryPatterns({ writable });
  const issue = require("./pattern-schema.js").issue;
  const calls = {
    async list_patterns(args) {
      const { rows, count, next } = await library.list(args);
      return { rows: rows.map(patternSummary), count, next };
    },
    async inspect_pattern({ id, rev, facet, subject, cursor = 0 }) {
      const { bundle } = await library.get(id, rev);
      const rows = PatternInspect.libraryRows(bundle, facet, subject);
      if (!rows) throw issue("input.subject", subject, `declared ${facet} subject`,
        "Omit subject to browse this facet.", "PATTERN_SUBJECT");
      if (cursor > rows.length) throw issue("input.cursor", cursor, rows.length,
        "Omit cursor to restart this facet.", "PATTERN_CURSOR");
      const result = { id, rev, facet, root: bundle.root, ...patternAvailability(PatternSchema.launchable(bundle)),
        count: rows.length, rows: [], next: null };
      for (let i = cursor; i < rows.length && i < cursor + 8; i++) {
        result.rows.push(rows[i]);
        result.next = i + 1 < rows.length ? i + 1 : null;
        if (result.rows.length > 1 && Buffer.byteLength(JSON.stringify(result)) > 4096) {
          result.rows.pop();
          result.next = i;
          break;
        }
      }
      return result;
    },
    async save_pattern(args) {
      return patternSummary(await library.save({ ...args, ...(editId ? { id: editId } : {}) }));
    },
  };
  return Object.fromEntries(Object.entries(scope).map(([name, tool]) => [name, {
    ...tool, validateInCall, resultBytes: 4096, call: async args => {
      if (validateInCall) tool.validate(args);
      try { return await calls[name](args); }
      catch (error) {
        const { id, rev, facet } = args;
        throw patternFailure(error, ["PATTERN_SUBJECT", "PATTERN_CURSOR"].includes(error.code) ?
          { tool: "inspect_pattern", arguments: { id, rev, facet } } : ["PATTERN_NOT_FOUND", "PATTERN_CONFLICT"].includes(error.code) ?
            { tool: "list_patterns", arguments: {} } : undefined);
      }
    },
  }]));
}

function present(name, tool) {
  const label = { assemble: "draft_edit", edit_actions: "draft_edit", edit_program: "set_captain_orders" }[name] || name;
  const formatResult = Format.names.has(label);
  const originals = new WeakMap(), format = value => {
    const result = Format.project(label, value);
    if (result && typeof result === "object" && result !== value) originals.set(result, value);
    return result;
  };
  return { ...tool,
    ...(formatResult && tool.project ? { project: (value, rawAccess) => format(tool.project(value, rawAccess)) } : {}),
    ...(formatResult && tool.summary ? { summary: (value, ...args) =>
      Format.project(label, tool.summary(originals.get(value) || value, ...args)) } : {}),
    call: async (...args) => {
      let value = await tool.call(...args);
      if (value?.publication && !["storage-error", "publication-not-retained"].includes(value.publication.reason) &&
          !(name === "inspect" && args[0]?.kind === "changes")) {
        const { publication, ...result } = value;
        value = result;
      }
      return formatResult && !tool.project ? format(value) : value;
    },
  };
}

module.exports = { inspection, present, libraryPatterns, patternFailure };
