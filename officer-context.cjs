"use strict";
const { fail } = require("./captain-transport.cjs");
const { forRegistry } = require("./tool-recovery.cjs");
const { cloneJSON, jsonByteLength: bytes } = require("./json-snapshot.js");
const object = value => value !== null && typeof value === "object";
function toolError(error, { tools = [], completionTools = [], recoveries, ...budget } = {}) {
  const code = error.code || "CAPTAIN_TOOL";
  let recovery = error.recovery || error.issues?.[0]?.recovery;
  if (!recovery) {
    if (code.startsWith("CAPTAIN_WORK_")) recovery =
      "This explicitly configured execution-window work allowance is exhausted, stopped or unavailable. Retain standing orders and return control; do not bypass validation or automatically submit staged changes.";
    else if (code === "CAPTAIN_TOOL_BUDGET") recovery = budget.remainingNonCompletionCalls === 0 && budget.remainingToolCalls > 0 ?
      `Use the reserved ${completionTools.join(" or ")} call with its required arguments.` :
      "Return control: no calls remain. No decision was automatically submitted.";
    else if (code === "CAPTAIN_INPUT_LIMIT") recovery = "Use a smaller named inspection/page or correct the fixed-limit request. Do not resend an uncertain mutation.";
    else if (code === "DEBRIEF_INVALID") recovery = "Read debrief_request and correct the required reflection fields before submit_debrief.";
    else if (code === "CAPTAIN_AUTHORITY") recovery = "Inspect officers facet:authority and stage only permitted own-ship changes.";
    else if (/TRANSPORT|HTTP|CONFLICT/.test(code)) recovery = tools.includes("recovery_status") ?
      "Do not resend or replace a possibly accepted mutation. Read recovery_status; the host must reconcile its receipt before further changes." :
      "Do not resend an uncertain action. Return control for the host to reconcile or report the transport failure.";
    else if (/CONFIGURATION|AUTHENTICATION|STORE_|INTERNAL/.test(code)) recovery = "Return control for operator repair of the reported configuration, authentication or storage block; do not replace this session.";
    else if (/ABORTED|PLAYER_PAUSED|PLAYER_PLAY_ENDED|PLAYER_BUDGET/.test(code)) recovery = "This invocation has stopped; return control without further game calls. The host must select the next permitted phase or report an operator pause.";
    else recovery = tools.includes("recovery_status") ?
      "Read recovery_status for the current draft and diagnostics, correct the reported fields, then validate_draft before seal_draft." :
      tools.includes("inspect") ? "Use inspect for the applicable IDs, standing orders or authority; correct the reported arguments before resubmitting." :
        "Use tools/list for the available names and argument schemas; correct the rejected call.";
  }
  recoveries ||= forRegistry(tools);
  const correctiveCall = recoveries.read(error.correctiveCall || error.issues?.find(i => i.correctiveCall)?.correctiveCall || error.next) ||
    recoveries.call("recovery_status", {}) || recoveries.call("inspect", { kind: "ship" });
  const missing = (error.issues || []).filter(i => i.message === "Required field missing.").map(i => i.path);
  const allowed = {};
  for (const issue of error.issues || []) if (issue.message?.startsWith("Unknown field. Allowed: "))
    allowed[issue.path?.replace(/\.[^.]+$/, "").replace(/^input\.?/, "") || "input"] =
      issue.message.slice("Unknown field. Allowed: ".length).replace(/\.$/, "").split(", ").filter(Boolean);
  return { code, message: error.message, recovery,
    ...(typeof error.previewId === "string" && error.previewId.length <= 128 ? { previewId: error.previewId } : {}),
    ...(object(error.previewAttempt) ? { previewAttempt: Object.fromEntries(
      ["id", "status", "completedForecast", "horizon", "stage", "errorCode"].filter(k =>
        typeof error.previewAttempt[k] === "boolean" || Number.isFinite(error.previewAttempt[k]) ||
        typeof error.previewAttempt[k] === "string" && error.previewAttempt[k].length <= 128)
        .map(k => [k, error.previewAttempt[k]])) } : {}),
    ...Object.fromEntries(["fields", "commitment", "schema", "repairChanges", "firstBlocker", "strikeReview"]
      .filter(k => error[k] !== undefined).map(k => [k, error[k]])),
    ...(missing.length ? { fields: { ...error.fields, missing } } : {}),
    ...(Object.keys(allowed).length ? { fields: { ...error.fields, ...(missing.length ? { missing } : {}), allowed } } : {}),
    ...(error.serverError ? { serverError: Object.fromEntries(Object.entries(error.serverError)
      .filter(([k]) => !["message", "recovery"].includes(k))) } : {}),
    ...(correctiveCall ? { correctiveCall } : {}),
    ...Object.fromEntries(["path", "httpStatus", "rpcCode", "rpcMethod", "inputBytes", "limitBytes", "readOnly", "correctable", "retryable", "transport", "acceptance",
      "previousUsageTokens", "reportedUsageTokens", "usageUpdates", "terminal"].filter(k => error[k] !== undefined).map(k => [k, error[k]])),
    ...(error.issues ? { issues: error.issues.map(issue => Object.fromEntries(Object.entries(issue).filter(([k, v]) =>
      !["retry", "validFacets", "correctiveCall"].includes(k) && !(k === "message" && v === error.message) &&
      !(k === "recovery" && (v === recovery || issue.alternatives || issue.message?.startsWith("Unknown field."))))
      .map(([k, v]) => [k, k === "message" && v.startsWith("Unknown field.") ? "Unknown field." : v]))) } : {}),
    ...(code === "INVALID_COMMAND" && error.warnings ? { warnings: error.warnings } : {}), ...budget,
    ...(completionTools.length ? { completionTools } : {}) };
}
function profile(model, limits) {
  if (typeof model !== "string" || !model || !limits || typeof limits.source !== "string" || !limits.source ||
      limits.model !== undefined && limits.model !== model ||
      ["windowTokens", "inputTokens", "outputTokens", "framingTokens"].some(k =>
        !Number.isSafeInteger(limits[k]) || limits[k] <= 0) ||
      limits.inputTokens > limits.windowTokens || limits.outputTokens >= limits.windowTokens ||
      limits.framingTokens >= Math.min(limits.inputTokens, limits.windowTokens - limits.outputTokens) ||
      limits.totalInputTokens !== undefined && (!Number.isSafeInteger(limits.totalInputTokens) || limits.totalInputTokens <= 0))
    throw fail("CAPTAIN_CONFIGURATION", "A model needs sourced, finite context/input/output/framing token limits.");
  return Object.freeze({ model, ...limits });
}
function page(value, { path = [], keyPath, key: readKey = false, offset = 0, limit = 6 } = {}, budget = 4096) {
  if (!Array.isArray(path) || path.some(k => typeof k !== "string") ||
      keyPath !== undefined && (!Array.isArray(keyPath) || keyPath.some(k => !Number.isInteger(k) || k < 0) || path.length) ||
      typeof readKey !== "boolean" || readKey && !keyPath?.length ||
      !Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 12)
    throw fail("CAPTAIN_TOOL", "Use a string path or numeric keyPath, nonnegative offset and limit 1-12; key:true reads the final key itself.");
  const indices = [];
  let finalKey;
  for (const segment of keyPath ?? path) {
    const keys = object(value) ? Object.keys(value) : [];
    const key = keyPath ? keys[segment] : segment;
    if (!object(value) || typeof key !== "string" || !Object.hasOwn(value, key))
      throw Object.assign(fail("CAPTAIN_TOOL", "That path does not exist in this received snapshot."),
        { recovery: "Read the same resultId at path:[]; follow paths or keyPath and nextOffset." });
    indices.push(keys.indexOf(key)); finalKey = key;
    value = value[key];
  }
  if (readKey) value = finalKey;
  const address = keyPath !== undefined ? { keyPath, ...(readKey ? { key: true } : {}) } : { path };
  let result;
  if (typeof value === "string") {
    const characters = Array.from(value);
    let end = Math.min(characters.length, offset + budget);
    const make = () => ({ ...address, kind: "string", offset, total: characters.length,
      value: characters.slice(offset, end).join(""), nextOffset: end < characters.length ? end : null });
    result = make();
    while (bytes(result) > budget && end > offset) {
      end = offset + Math.floor((end - offset) / 2); result = make();
    }
    if (end === offset && end < characters.length) throw fail("CAPTAIN_INPUT_LIMIT", "Context page cannot make progress within its budget.");
  } else if (!object(value)) result = { ...address, value };
  else {
    const keys = Object.keys(value), items = [];
    let index = offset;
    result = { ...address, kind: Array.isArray(value) ? "array" : "object", offset, total: keys.length, items, nextOffset: null };
    for (; index < keys.length && items.length < limit; index++) {
      const key = keys[index], child = value[key], childAddress = keyPath !== undefined ?
        { keyPath: [...indices, index] } : { path: [...path, key] };
      items.push({ key, ...childAddress, value: child });
      result.nextOffset = index + 1 < keys.length ? index + 1 : null;
      if (bytes(result) > budget && (object(child) || typeof child === "string")) {
        items[items.length - 1] = { key, ...childAddress, expand: true,
          kind: Array.isArray(child) ? "array" : typeof child,
          total: typeof child === "string" ? Array.from(child).length : Object.keys(child).length };
      }
      if (bytes(result) > budget) { items.pop(); break; }
    }
    result.nextOffset = index < keys.length ? index : null;
    if (!items.length && index < keys.length) {
      result = { keyPath: indices, kind: "keys", offset, total: keys.length, items, nextOffset: null };
      for (index = offset; index < keys.length && items.length < limit; index++) {
        const keyPath = [...indices, index], characters = Array.from(keys[index]);
        items.push({ keyIndex: index, keyPath, keyLength: characters.length,
          keyExcerpt: characters.slice(0, 8).join(""), readKey: { keyPath, key: true }, expand: true });
        result.nextOffset = index + 1 < keys.length ? index + 1 : null;
        if (bytes(result) > budget) { items.pop(); break; }
      }
      result.nextOffset = index < keys.length ? index : null;
      if (!items.length && index < keys.length) throw fail("CAPTAIN_INPUT_LIMIT", "Context page address exceeds its budget; read a shallower numeric keyPath.");
    }
  }
  if (bytes(result) > budget) throw fail("CAPTAIN_INPUT_LIMIT", "Context page metadata exceeds the delivery budget.");
  return result;
}

// Fixed-limit, stateless providers reserve output/framing per HTTP request.
class ModelContext {
  constructor(model, limits) {
    this.limits = profile(model, limits);
    this.effectiveWindow = limits.windowTokens;
  }
  get capacity() {
    return Math.min(this.limits.inputTokens, this.effectiveWindow - this.limits.outputTokens) - this.limits.framingTokens;
  }
  assertRequests(requests) {
    const sizes = requests.map(bytes), largest = Math.max(0, ...sizes);
    const total = sizes.reduce((n, size) => n + size + this.limits.framingTokens + this.limits.outputTokens, 0);
    const limit = Math.min(this.capacity, this.limits.totalInputTokens === undefined ? Infinity :
      largest + this.limits.totalInputTokens - total);
    if (largest > this.capacity || this.limits.totalInputTokens !== undefined && total > this.limits.totalInputTokens)
      throw Object.assign(fail("CAPTAIN_INPUT_LIMIT", "Model context budget exceeded; compact before requesting inference."),
        { inputBytes: largest, limitBytes: Math.max(0, limit), model: this.limits.model });
    return { largestUpperBound: largest, totalUpperBound: total, limitBytes: limit };
  }
  // A preferred fraction keeps routine requests well inside the hard limit; a
  // larger representation is used only when no preferred candidate exists.
  fit(candidates, requests, { preferredFraction = 1 } = {}) {
    let last, fallback;
    for (const candidate of candidates) {
      try {
        const usage = this.assertRequests(requests(candidate.state));
        if (usage.largestUpperBound <= this.capacity * preferredFraction) return { ...candidate, usage };
        fallback ||= { ...candidate, usage };
      } catch (error) {
        if (error.code !== "CAPTAIN_INPUT_LIMIT") throw error;
        last = error;
      }
    }
    if (fallback) return fallback;
    throw last || fail("CAPTAIN_INPUT_LIMIT", "No context representation is available.");
  }
}
// Native-managed conversations need bounded delivery, not a second context window.
class ResultStore {
  constructor(saved = {}) {
    this.results = new Map(saved?.results || []);
    this.publishedBytes = 0;
  }
  retain(value) {
    let index = this.results.size + 1;
    while (this.results.has(`result-${index}`)) index++;
    const resultId = `result-${index}`;
    this.results.set(resultId, cloneJSON(value));
    return resultId;
  }
  publish(value, maxBytes = 4096, summary = {},
    access = "Read this exact result with read_context_result; follow expand paths and nextOffset. No evidence was discarded.") {
    if (!Number.isInteger(maxBytes) || maxBytes < 512 || maxBytes > 16384)
      throw fail("CAPTAIN_CONFIGURATION", "Tool publication must use a finite 512-16384 byte budget.");
    const originalBytes = bytes(value);
    let result = value;
    if (originalBytes > maxBytes) {
      const resultId = this.retain(value);
      const summaryBudget = Math.max(0, maxBytes - 1024), bounded = {};
      const priority = ["acceptedReceipt", "result", "commitOccurred", "sealed", "code", "message", "warning", "mustSee", "firstBlocker", "routeReview", "turn", "snapshotId"];
      let omitted = 0;
      for (const key of [...new Set([...priority, ...Object.keys(summary)])]) {
        if (!Object.hasOwn(summary, key)) continue;
        bounded[key] = summary[key];
        if (bytes(bounded) > summaryBudget) { delete bounded[key]; omitted++; }
      }
      result = { ...bounded, ...(omitted ? { omittedSummaryFields: omitted } : {}), compacted: true, resultId, originalBytes,
        access,
        page: page(value, {}, Math.min(2048, maxBytes - 256 - bytes(bounded) - (omitted ? 32 : 0))) };
    }
    if (bytes(result) > maxBytes) throw fail("CAPTAIN_TOOL", "Result envelope exceeds its per-request delivery limit.");
    this.publishedBytes += bytes(result);
    return result;
  }
  publishError(detail, recoveries = forRegistry(["read_context_result"])) {
    const { tool, arguments: args } = detail.correctiveCall || {};
    if (tool === "orders" && typeof args?.repairId === "string" && !detail.fields?.unaddressedHullIds) {
      const { correctiveCall, repairChanges } = detail;
      const rows = repairChanges || detail.issues || [], excerpt = [];
      for (const row of rows) {
        const { shipIds, ...rest } = row;
        const summary = shipIds?.length > 4 ? { ...rest, shipIds: shipIds.slice(0, 4), omitted: shipIds.length - 4 + (row.omitted || 0) } : row;
        if (excerpt.length === 8 || bytes([...excerpt, summary]) > 1600) break;
        excerpt.push(summary);
      }
      const counts = {};
      for (const row of repairChanges || []) {
        const kind = row.route ? "reserve" : row.flightPreset ? "routePreset" : row.removeLeg !== undefined ? "removeLeg" :
          row.timeout !== undefined ? "extendTimeout" : "other";
        counts[kind] = (counts[kind] || 0) + 1;
      }
      return this.publish(detail, 4096, {
        code: detail.code, message: String(detail.message).slice(0, 160), correctiveCall,
        ...(repairChanges ? { repairChanges: excerpt, repairChangeCounts: counts, omittedRepairChanges: rows.length - excerpt.length } :
          { issues: excerpt, omittedIssues: rows.length - excerpt.length }),
        ...Object.fromEntries(["remainingToolCalls", "remainingNonCompletionCalls", "completionTools"]
          .filter(key => detail[key] !== undefined).map(key => [key, detail[key]])),
        recovery: (detail.issues?.some(i => ["FIRST_SEAL_HYPOTHESES", "FIRST_SEAL_BRIEFING"].includes(i.code)) ?
          "Include the listed missing hypothesis or briefing fields alongside repairId. " : "") +
          "If the proposed changes fit your intent, confirm correctiveCall to validate and seal in one call. No read is required.",
      }, "Full diagnostics are available through read_context_result if you have calls to spare.");
    }
    if (detail.issues?.length > 6 && !detail.issues.some(issue => issue.code === "SHIP_UNADDRESSED")) {
      const resultId = this.retain(detail), { schema, ...header } = detail;
      const summary = { ...header, issueCount: detail.issues.length, issues: detail.issues.slice(0, 3),
        omittedIssues: detail.issues.length - 3,
        ...(detail.remainingNonCompletionCalls === 0 ? { recovery: detail.remainingToolCalls > 0 ?
          `Only the reserved ${detail.completionTools?.join(" or ")} call remains; use it only for a valid decision, otherwise return control.` :
          "Return control: no calls remain. No decision was automatically submitted." } : {}),
        diagnostics: recoveries.call("read_context_result", { resultId, path: ["issues"], offset: 0, limit: 6 }) };
      return this.publish(summary, 4096, { code: detail.code, message: detail.message, issueCount: detail.issues.length,
        firstBlocker: detail.firstBlocker, correctiveCall: detail.correctiveCall, diagnostics: summary.diagnostics });
    }
    const coverage = detail.issues?.filter(issue => issue.code === "SHIP_UNADDRESSED") || [];
    const strikePropulsion = detail.issues?.length === 1 && detail.issues[0].code === "STRIKE_PROPULSION" &&
      (tool === "preview_pattern" || tool === "inspect" && args?.facet === "resources");
    const maxBytes = coverage.length || (strikePropulsion && tool === "preview_pattern") ? 16384 : 4096;
    return this.publish(detail, maxBytes, { code: detail.code, message: String(detail.message).slice(0, 160),
      ...(detail.firstBlocker ? { firstBlocker: detail.firstBlocker } : {}),
      ...(strikePropulsion ? { correctiveCall: detail.correctiveCall, issues: detail.issues } : {}),
      ...(coverage.length ? { unaddressedCount: coverage.length,
        ...(detail.fields?.unaddressedHullIds ? { unaddressedHullIds: detail.fields.unaddressedHullIds } : {}),
        ...(detail.correctiveCall?.tool === "orders" ? { correctiveCall: detail.correctiveCall } : {}) } : {}),
      excerpt: true, recovery: detail.remainingNonCompletionCalls === 0 ?
        detail.remainingToolCalls > 0 ? `Only the reserved ${detail.completionTools?.join(" or ")} call remains; use it only for a valid decision, otherwise return control. No decision is automatically submitted.` :
          "Return control: no calls remain and no decision was automatically submitted." :
        strikePropulsion || coverage.length && detail.fields?.unaddressedHullIds ? detail.recovery :
          "Read the exact error with read_context_result, then correct its reported fields.",
      ...Object.fromEntries(["remainingToolCalls", "remainingNonCompletionCalls", "completionTools", "wallSecondsElapsed", "wallSecondsRemaining", "wallTimeScope", "deadline"]
        .filter(key => detail[key] !== undefined).map(key => [key, detail[key]])) });
  }
  readResult(args, project) {
    if (!object(args) || Array.isArray(args)) throw fail("CAPTAIN_TOOL", "Supply a resultId and optional page arguments.");
    if (!this.results.has(args.resultId)) throw Object.assign(fail("CAPTAIN_STORED_RESULT_UNKNOWN", "Unknown stored resultId."),
      { correctable: true, fields: { resultId: args.resultId, path: args.path || [] },
        correctiveCall: { tool: "inspect", arguments: { kind: "ship" } },
        recovery: "Read current own state again; the unknown result cannot be recovered from this store." });
    try {
      const value = this.results.get(args.resultId);
      return page(project ? project(value) : value, args, 4096);
    }
    catch (error) {
      throw Object.assign(error, { correctable: true, fields: { resultId: args.resultId, path: args.path || [] },
        correctiveCall: { tool: "read_context_result", arguments: { resultId: args.resultId, path: [] } } });
    }
  }
  stats() {
    return { accounting: "bounded-result-publication", nativeManaged: true,
      publishedBytes: this.publishedBytes, pagedResults: this.results.size,
      payloadLimitBytes: 4096, selectedPayloadLimitBytes: 16384, pageLimitBytes: 4096,
      framing: "Call-budget footer and MCP/SDK protocol envelope are additional; no conversation admission." };
  }
}
function mutationPublication(value, name, context, stage, code) {
  const result = { toolCompleted: name, resultPublication: { status: "unavailable", stage,
    code: /^[A-Z0-9_]{1,64}$/.test(code || "") ? code : "RESULT_PUBLICATION" },
    recovery: stage === "checkpoint" ? "Tool completed; result persistence failed and needs operator repair. Do not retry the mutation." :
      "Tool completed; optional result publication failed. Do not retry the mutation." };
  for (const key of ["draftId", "snapshotId", "hash", "revision", "turn", "phase", "valid", "commitOccurred", "sealed", "accepted"])
    if (typeof value?.[key] === "boolean" || Number.isFinite(value?.[key]) ||
        typeof value?.[key] === "string" && value[key].length <= 256) result[key] = value[key];
  if (value?.acceptedReceipt) result.acceptedReceipt = Object.fromEntries(
    ["accepted", "action", "turn", "hash", "boundaryTime", "reconciled"].filter(k =>
      typeof value.acceptedReceipt[k] === "boolean" || Number.isFinite(value.acceptedReceipt[k]) ||
      typeof value.acceptedReceipt[k] === "string" && value.acceptedReceipt[k].length <= 128)
      .map(k => [k, value.acceptedReceipt[k]]));
  try { result.resultId = context.retain(value); result.details = "read_context_result; retained only in this active result store"; } catch {}
  result.omittedResultFields = object(value) ? Object.keys(value).filter(k => !Object.hasOwn(result, k)).length : null;
  return result;
}
module.exports = { ModelContext, ResultStore, page, bytes, toolError, mutationPublication };
