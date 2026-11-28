"use strict";
const { setTimeout: sleep } = require("node:timers/promises");
// Forecast reads run full own-fleet simulations on the server and can legitimately take most of the bound.
const FORECAST_ACTIONS = new Set(["validate", "preview"]);
function readRecovery(action, category) {
  if (category === "timeout" && FORECAST_ACTIONS.has(action))
    return `The server did not finish this ${action} within the request bound; large worlds and goal/safety forecasts can be slow, ` +
      "or the server may still be persisting the previous turn. No order was issued. Retry the same call once; " +
      (action === "preview" ? "a shorter horizon is cheaper. " : "if it times out again, preview a shorter horizon or seal directly: sealing re-validates on the server. ") +
      "Use recovery_status only for a separately pending submission.";
  if (category === "timeout")
    return "The server did not answer this read within the request bound (it may be resolving or persisting a large turn). " +
      "No order was issued. Retry the same read; use recovery_status only for a separately pending submission.";
  return "The connection failed before a complete response. No order was issued by this read. Retry the same read within the " +
    "current deadline; use recovery_status only for a separately pending submission.";
}
async function requestJSON({ request, url, options, timeout, readOnly = false, action = "", check = async () => {} }) {
  const started = performance.now(), until = started + timeout;
  const deadline = AbortSignal.timeout(timeout);
  const signal = AbortSignal.any([options.signal, deadline]);
  const attempts = readOnly ? 3 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let response, data, error;
    try {
      await check();
      // One attempt may use the whole remaining bound: abandoning a slow server read early only queues a duplicate.
      response = await request(url, { ...options, signal });
      data = await response.json();
    } catch (cause) {
      if (String(cause?.code || "").startsWith("PLAYER_")) throw cause;
      const category = deadline.aborted ? "timeout" : options.signal?.aborted ? "aborted" :
        response ? "incomplete-body" : "connect";
      const transport = { category, action: action || null, attempts: attempt + 1,
        waitedMs: Math.round(performance.now() - started), limitMs: Math.round(timeout) };
      error = Object.assign(new Error(readOnly ?
        category === "timeout" ? `Game ${action || "read"} timed out after ${Math.round(transport.waitedMs / 1000)} s (request bound ${Math.round(timeout / 1000)} s).` :
          category === "aborted" ? `Game ${action || "read"} was cancelled by this player process.` :
            `Game ${action || "read"} failed: ${category === "connect" ? "connection error" : "incomplete response body"}.` :
        "Game transport response unavailable; mutation acceptance is unknown until receipt reconciliation. This is not a tactical interrupt."),
      { code: "PLAYER_TRANSPORT", transport, ...(readOnly ? { readOnly: true, retryable: category !== "aborted",
        recovery: readRecovery(action, category) } : {}) });
    }
    const transient = error ? error.transport.category === "connect" || error.transport.category === "incomplete-body" :
      response.status === 429 || response.status >= 500;
    if (!readOnly || !transient || attempt === attempts - 1 || signal.aborted || until - performance.now() < 200) {
      if (error) throw Object.assign(error, readOnly ? { readOnly: true } : {});
      return { response, data };
    }
    const retryAfter = Number(response?.headers?.get("retry-after"));
    const delay = Math.min(1000, Math.max(100, Number.isFinite(retryAfter) ? retryAfter * 1000 : 100));
    try { await sleep(delay, undefined, { signal }); }
    catch {
      if (error) throw Object.assign(error, { readOnly: true });
      return { response, data };
    }
  }
}
module.exports = { requestJSON, FORECAST_ACTIONS };
