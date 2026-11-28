"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const { atomicJSON } = require("./durable-store.cjs");
const names = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError",
  "URIError", "EvalError", "AggregateError", "AbortError"]);
const fields = new Set(["epoch", "time", "x", "y", "vx", "vy", "hp", "inventory",
  "contacts", "rays", "covariance", "group", "moduleId"]);
const code = error => typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ?
  error.code : "TRANSITION_FAILED";
function projectError(error, depth = 0) {
  const result = { code: code(error), name: names.has(error?.name) ? error.name : "Error", stack: [] };
  if (typeof error?.stack === "string") {
    for (const line of error.stack.slice(0, 16384).split("\n").slice(1, 33)) {
      const match = line.match(/\(?((?:\/|[A-Za-z]:[\\/])[^()\n]*):(\d+):(\d+)\)?$/);
      if (!match) continue;
      const file = path.relative(__dirname, match[1]);
      if (file.startsWith("..") || path.isAbsolute(file) || file.includes("node_modules") ||
          !/^[A-Za-z0-9_./-]{1,160}\.(?:js|cjs)$/.test(file)) continue;
      result.stack.push({ file, line: Number(match[2]), column: Number(match[3]) });
      if (result.stack.length === 8) break;
    }
  }
  const reading = typeof error?.message === "string" &&
    error.message.match(/^Cannot read properties of (?:undefined|null) \(reading '([A-Za-z]+)'\)$/);
  const field = error?.field ?? reading?.[1];
  if (fields.has(field)) result.field = field;
  if (depth < 1 && error?.cause && error.cause !== error) result.cause = projectError(error.cause, depth + 1);
  return result;
}
function createOperatorFailures(logDir) {
  const latest = new Map(), directory = path.join(logDir, "operator-failures");
  const filename = id => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new TypeError("An operator failure requires a match ID.");
    return path.join(directory, id + ".json");
  };
  return {
    async record(id, { turn, time }, error) {
      let diagnostic;
      try { diagnostic = projectError(error); }
      catch { diagnostic = { code: "TRANSITION_FAILED", name: "Error", stack: [] }; }
      const failure = { version: 1, matchId: id, turn, time, at: new Date().toISOString(),
        error: diagnostic };
      latest.set(id, failure);
      if (latest.size > 16) latest.delete(latest.keys().next().value);
      try { console.error(JSON.stringify({ type: "system-transition-failure", ...failure })); } catch {}
      try {
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        await atomicJSON(filename(id), failure, { compact: true });
      } catch (writeError) {
        failure.publicationError = code(writeError);
        try { console.error(JSON.stringify({ type: "operator-failure-publication", code: failure.publicationError })); } catch {}
      }
      return failure;
    },
    async status(id) {
      if (latest.has(id)) return latest.get(id);
      const file = filename(id);
      try {
        const info = await fs.lstat(file);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 8192)
          return { status: "unavailable", code: "OPERATOR_FAILURE_FORMAT" };
        const value = JSON.parse(await fs.readFile(file, "utf8"));
        return value.version === 1 && value.matchId === id ? value :
          { status: "unavailable", code: "OPERATOR_FAILURE_FORMAT" };
      } catch (error) {
        return error.code === "ENOENT" ? null : { status: "unavailable", code: code(error) };
      }
    },
  };
}
module.exports = { projectError, createOperatorFailures };
