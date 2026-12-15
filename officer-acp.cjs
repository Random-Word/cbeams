"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const http = require("node:http"), crypto = require("node:crypto"), readline = require("node:readline");
const { spawn } = require("node:child_process");
const { fail } = require("./captain-transport.cjs");
const { ResultStore, toolError, mutationPublication } = require("./officer-context.cjs");
const { transientConversations, validateReceiver, sameReceiver } = require("./officer-session.cjs");
const Play = require("./play-state.js");
const Commands = require("./play-commands.js");
const { atomicJSON, readJSON, lock } = require("./durable-store.cjs");
const { forRegistry } = require("./tool-recovery.cjs");
const { providerSchema } = require("./provider-schema.cjs");
const { wireResult } = require("./agent-surface-format.cjs");

async function serveTools(tools, signal, maxCalls = 16, context, work, readTools, onToolsChanged, describeSchema = providerSchema) {
  if (maxCalls !== null && (!Number.isSafeInteger(maxCalls) || maxCalls < 1))
    throw fail("CAPTAIN_CONFIGURATION", "Tool call budgets must be null or a positive integer.");
  context ||= new ResultStore();
  function scoped(input) {
    if (!context) return input;
    const tools = input;
    if (tools.read_context_result) throw fail("CAPTAIN_CONFIGURATION", "read_context_result is reserved for bounded context delivery.");
    return { ...tools, read_context_result: {
      mutating: false,
      description: "Lossless resultId pages: path/keyPath,nextOffset; key:true reads key text. String offsets count Unicode code points.",
      inputSchema: { type: "object", properties: { resultId: { type: "string" },
        path: { type: "array", items: { type: "string" } }, offset: { type: "integer", minimum: 0 },
        keyPath: { type: "array", items: { type: "integer", minimum: 0 } }, key: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 12 } }, required: ["resultId"], additionalProperties: false },
      call: async args => {
        try { return context.readResult(args, value => recoveries.project(value, true)); }
        catch (error) { throw Object.assign(error, { correctable: true }); }
      },
    } };
  }
  tools = scoped(tools);
  let thinking = Object.values(tools).find(tool => tool.thinking)?.thinking;
  context.thinking = thinking;
  const token = crypto.randomBytes(32).toString("hex"), calls = [];
  let schemas, completionTools, recoveries;
  const describe = () => {
    schemas = Object.entries(tools).map(([name, tool]) => ({ name, description: tool.description,
      inputSchema: describeSchema(tool.inputSchema) }));
    completionTools = Object.keys(tools).filter(name => tools[name].completion === true);
    recoveries = forRegistry(tools);
  };
  describe();
  // Optional wall-clock deadline (epoch ms) of the enclosing decision; advisory only, never auto-submits.
  let deadlineAt = null, deadlineStartedAt = null, timing = null;
  // An optional host timing projection (e.g. a commander's planning clock) replaces the invocation wall fields.
  const wallSeconds = () => deadlineAt === null || timing ? null : Math.max(0, Math.floor((deadlineAt - Date.now()) / 1000));
  const budget = () => {
    const workBudget = work?.diagnostics();
    const remainingToolCalls = Math.min(maxCalls === null ? Infinity : maxCalls - calls.length,
      Number.isFinite(workBudget?.limits.toolCalls) ? Math.max(0, workBudget.limits.toolCalls - workBudget.used.toolCalls) : Infinity);
    const capped = Number.isFinite(remainingToolCalls);
    const wall = wallSeconds();
    const nearDeadline = wall !== null && wall < 20 && completionTools.length > 0;
    return { ...(capped ? { remainingToolCalls } : {}),
      ...(thinking ? { thinking: thinking.status() } : {}), ...(workBudget ? { workBudget } : {}),
      ...(completionTools.length && (capped || nearDeadline) ? { completionTools } : {}),
      ...(completionTools.length && capped ? { remainingNonCompletionCalls: Math.max(0, remainingToolCalls - 1) } : {}),
      ...(timing ? timing.fields() : {}),
      ...(wall !== null ? { wallSecondsElapsed: Math.max(0, Math.floor((Date.now() - deadlineStartedAt) / 1000)),
        wallSecondsRemaining: wall, wallTimeScope: "whole decision invocation, including model deliberation; not this tool's latency",
        ...(nearDeadline ? {
        deadline: `Under 20 wall seconds remain: call ${completionTools.join(" or ")} in your next round or nothing applies.` } : {}) } : {}) };
  };
  let fatal, closing = false, active = true, generation = 0, listedGeneration = -1, lastBudget = {};
  const budgetDelta = current => {
    const changed = Object.fromEntries(Object.entries(current).filter(([key, value]) =>
      !require("node:util").isDeepStrictEqual(value, lastBudget[key])));
    lastBudget = current;
    return changed;
  };
  const streams = new Map(), methods = [];
  const inflight = new Set();
  const handler = async (req, res) => {
    const acceptedGeneration = generation;
    const reply = (status, body) => {
      if (res.destroyed) return;
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const protocolError = (status, code, message, recovery) => reply(status, { error: { code, message, recovery } });
    if (closing || signal?.aborted) return protocolError(410, "CAPTAIN_ABORTED", "This tool invocation has ended.", "Return control; no further calls belong to this invocation.");
    if (req.headers.authorization !== `Bearer ${token}` ||
        req.headers.host !== `127.0.0.1:${server.address().port}` || req.headers.origin)
      return protocolError(403, "CAPTAIN_CONFIGURATION", "Wrong broker capability or origin.", "Operator must restore this controller's existing local MCP configuration.");
    if (req.method === "GET" && req.url === "/mcp") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(": cbeams scoped tools\n\n"); streams.set(res, undefined);
      res.on("close", () => streams.delete(res)); return;
    }
    if (req.method !== "POST" || req.url !== "/mcp")
      return protocolError(405, "CAPTAIN_TOOL", "Unsupported HTTP method or path.", "POST JSON-RPC to the configured MCP URL.");
    let message;
    try {
      const chunks = []; let length = 0;
      for await (const chunk of req) {
        chunks.push(chunk); length += chunk.length;
        if (length > 1024 * 1024)
          return protocolError(413, "CAPTAIN_TOOL", "Request exceeds 1048576 bytes.", "Send only the documented arguments; split optional read histories into pages.");
      }
      message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch { return protocolError(400, "CAPTAIN_TOOL", "Expected JSON.", "Send one valid JSON-RPC 2.0 request object."); }
    if (!message || Array.isArray(message) || message.jsonrpc !== "2.0")
      return protocolError(400, "CAPTAIN_TOOL", "Expected one JSON-RPC 2.0 object, not a batch.", "Use individual requests; independent reads may run concurrently.");
    methods.push(typeof message.method === "string" ? message.method.slice(0, 96) : "<invalid>");
    if (methods.length > 16) methods.shift();
    if (message.id === undefined) return reply(202);
    if (message.id !== null && !(typeof message.id === "string" && Buffer.byteLength(message.id) <= 128) &&
        !Number.isSafeInteger(message.id))
      return protocolError(400, "CAPTAIN_TOOL", "JSON-RPC ID must be null, a safe integer or a string of at most 128 UTF-8 bytes.",
        "Use a short unique request ID; put tool arguments only in params.");
    const result = value => reply(200, { jsonrpc: "2.0", id: message.id, result: value });
    if (message.method === "server/discover") return result({ resultType: "complete",
      supportedVersions: ["2026-07-28", "2025-11-25", "2024-11-05"],
      capabilities: { tools: { listChanged: true } }, ttlMs: 0, cacheScope: "private" });
    if (message.method === "subscriptions/listen") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/subscriptions/acknowledged",
        _meta: { "io.modelcontextprotocol/subscriptionId": message.id },
        params: { notifications: message.params?.notifications || { toolsListChanged: true },
          _meta: { "io.modelcontextprotocol/subscriptionId": message.id } } })}\n\n`);
      streams.set(res, message.id); res.on("close", () => streams.delete(res)); return;
    }
    if (message.method === "initialize") return result({ protocolVersion: message.params?.protocolVersion || "2024-11-05",
      capabilities: { tools: { listChanged: true } }, serverInfo: { name: "cbeams", version: "1" } });
    if (message.method === "ping") return result({});
    if (message.method === "tools/list") { listedGeneration = generation; return result({ tools: schemas }); }
    if (message.method !== "tools/call") return reply(200, { jsonrpc: "2.0", id: message.id,
      error: { code: -32601, message: "Method not supported.",
        data: { recovery: "Use initialize, ping, tools/list or tools/call." } } });
    const { name, arguments: args = {} } = message.params || {};
    const tool = Object.hasOwn(tools, name) && tools[name];
    let call;
    try {
      if (!tool) throw Object.assign(fail("CAPTAIN_TOOL", "Tool is not available in this phase or scope."),
        { recovery: `Choose an available tool: ${Object.keys(tools).join(", ")}.` });
      if (!active || signal?.aborted || acceptedGeneration !== generation)
        throw fail("CAPTAIN_ABORTED", "This tool invocation has ended; no action was issued.");
      if (maxCalls !== null && calls.length >= maxCalls) throw fail("CAPTAIN_TOOL_BUDGET", "Officer tool budget exhausted.");
      const allowance = budget();
      if (allowance.remainingToolCalls <= 0)
        throw fail("CAPTAIN_WORK_EXHAUSTED", "This receiver's explicitly configured tool reservation is exhausted; retain standing orders.");
      const completion = tool.completion === true && (!tool.completionWhen || tool.completionWhen(args ?? {}));
      if (completionTools.length && allowance.remainingToolCalls === 1 && !completion)
        throw fail("CAPTAIN_TOOL_BUDGET", `The final tool call is reserved for ${completionTools.join(" or ")}. No further browsing or staging is allowed.`);
      call = { name, ...(Array.isArray(args?.path) ? { path: args.path } : {}),
        ...Object.fromEntries(["kind", "facet", "topic"].filter(key => typeof args?.[key] === "string" &&
          /^[a-z][a-z0-9_-]{0,31}$/.test(args[key])).map(key => [key, args[key]])) };
      const started = performance.now();
      Object.defineProperty(call, "started", { value: started });
      calls.push(call);
      if (thinking) call.round = thinking.enter();
      if (work) await work.reserve("toolCalls");
      if (signal?.aborted) throw fail("CAPTAIN_ABORTED", "Officer review ended before the admitted tool could execute.");
      if (!tool.validateInCall) {
        if (tool.validate) tool.validate(args);
        else if (tool.inputSchema) Commands.validate(args, tool.inputSchema);
      }
      let value;
      try { value = await tool.call(args, { signal, thinkingRound: call.round }); }
      finally {
        call.ms = Math.round((performance.now() - started) * 10) / 10;
        try {
          if (readTools && refresh(readTools())) await onToolsChanged?.();
        } catch (error) {
          fatal = error; active = false;
          throw error;
        }
      }
      if (signal?.aborted && !tool.mutating) throw fail("CAPTAIN_ABORTED", "Officer review has ended.");
      const remaining = budget();
      let delivered, publicationStage = "projection";
      try {
        const rawAccess = tool.project && context && tool.retainRaw?.(value) !== false ?
          { tool: "read_context_result", resultId: context.retain(recoveries.project(value)) } : null;
        let projected = tool.project ? { ...tool.project(value, rawAccess),
          ...(rawAccess ? { rawAccess } : {}) } : value;
        if (remaining.thinking && projected?.thinking &&
            JSON.stringify(remaining.thinking) === JSON.stringify(projected.thinking)) {
          const { thinking: duplicateThinking, ...body } = projected;
          projected = body;
        }
        publicationStage = "paging";
        const summary = tool.summary ? recoveries.project(tool.summary(projected, tool.resultBytes)) : {};
        projected = wireResult(name, recoveries.project(projected));
        delivered = context ? context.publish(projected, tool.resultBytes, summary) : projected;
        publicationStage = "checkpoint";
        await context?.checkpoint?.();
      } catch (error) {
        if (!tool.mutating) throw error;
        delivered = recoveries.project(mutationPublication(value, name, context, publicationStage, error.code));
      }
      const binary = tool.binary ? await tool.binary(value, { signal }) : [];
      if (!Array.isArray(binary) || binary.length > 1 || binary.some(block =>
        block?.type !== "image" || !["image/png", "image/jpeg"].includes(block.mimeType) ||
        typeof block.data !== "string" || !block.data || block.data.length > 12 * 1024 * 1024 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(block.data) ||
        Buffer.from(block.data, "base64").length > 8 * 1024 * 1024 ||
        Buffer.from(block.data, "base64").toString("base64") !== block.data))
        throw fail("CAPTAIN_INPUT_LIMIT", "Tool image must be one bounded PNG/JPEG binary result, at most 8 MiB.");
      if (signal?.aborted && !tool.mutating) throw fail("CAPTAIN_ABORTED", "Officer review has ended.");
      call.status = "ok";
      const text = JSON.stringify(delivered);
      call.bytes = Buffer.byteLength(text);
      const completed = completion && (value?.accepted === true || value?.submitted === true ||
        value?.debriefStatus === "complete" || value?.stopped === true);
      if (tool.completionWhen) call.completed = completed;
      const footer = completed ? { invocationComplete: true } : budgetDelta(remaining);
      return result({ content: [{ type: "text", text },
        ...(Object.keys(footer).length ? [{ type: "text", text: JSON.stringify(footer) }] : []), ...binary] });
    } catch (error) {
      if (call) {
        call.status = "error";
        call.ms ??= Math.round((performance.now() - call.started) * 10) / 10;
        if (typeof error.issues?.[0]?.path === "string") call.issue = error.issues[0].path.slice(0, 96);
        call.code = error.correctable === true || /^(CAPTAIN_|PLAYER_)/.test(error.code || "") || ["INVALID_COMMAND", "DEBRIEF_INVALID"].includes(error.code) ?
          error.code : "CAPTAIN_TOOL";
      }
      if (error.correctable !== true && !/^(CAPTAIN_|PLAYER_)/.test(error.code || "") && !["INVALID_COMMAND", "DEBRIEF_INVALID"].includes(error.code)) {
        fatal = fail("CAPTAIN_TOOL", "Officer tool implementation failed.");
        return result({ isError: true, content: [{ type: "text", text: JSON.stringify(toolError(fatal, { tools: Object.keys(tools), ...budget() })) }] });
      }
      const detail = recoveries.project(toolError(error, { tools: Object.keys(tools), recoveries, ...budget() }));
      let bounded = detail;
      if (context) {
        try { bounded = context.publishError(detail, recoveries); } catch (budgetError) {
          fatal = budgetError; bounded = toolError(budgetError, { tools: Object.keys(tools), ...budget() });
        }
        try { await context?.checkpoint?.(); }
        catch {
          fatal = fail("CAPTAIN_TOOL", "Could not persist the session checkpoint.");
          bounded = toolError(fatal, { tools: Object.keys(tools), ...budget() });
        }
      }
      const currentBudget = budget(), publication = { ...bounded };
      for (const key of Object.keys(currentBudget)) delete publication[key];
      return result({ isError: true, content: [{ type: "text", text: JSON.stringify({ ...publication, ...budgetDelta(currentBudget) }) }] });
    }
  };
  const server = http.createServer((req, res) => {
    const task = handler(req, res);
    inflight.add(task);
    task.then(() => inflight.delete(task), () => {
      inflight.delete(task);
      fatal = fail("CAPTAIN_TOOL", "MCP request handler failed.");
      res.destroy();
    });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const announce = () => { for (const [stream, subscriptionId] of streams)
    stream.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed",
      ...(subscriptionId !== undefined ? { _meta: { "io.modelcontextprotocol/subscriptionId": subscriptionId },
        params: { _meta: { "io.modelcontextprotocol/subscriptionId": subscriptionId } } } : {}) })}\n\n`); };
  const refresh = nextTools => {
    const previous = JSON.stringify(schemas);
    tools = scoped(nextTools); describe();
    thinking = Object.values(tools).find(tool => tool.thinking)?.thinking;
    context.thinking = thinking;
    if (previous === JSON.stringify(schemas)) return false;
    generation++; announce();
    return true;
  };
  return { config: { type: "http", url: `http://127.0.0.1:${server.address().port}/mcp`,
    headers: { Authorization: `Bearer ${token}` }, tools: ["*"] }, calls,
    get names() { return Object.keys(tools); }, get schemas() { return schemas; },
    get completionTools() { return completionTools; },
    get terminalTools() { return completionTools.filter(name => !tools[name].completionWhen); },
    budgetText(prefix = "") {
      const { remainingToolCalls } = budget(), wall = wallSeconds();
      const names = completionTools.map(name => prefix + name).join(" or ");
      const clock = wall === null ? "" :
        `Wall-clock budget: ${Math.max(0, Math.floor((Date.now() - deadlineStartedAt) / 1000))}s elapsed, ${wall}s remaining.`;
      if (remainingToolCalls === undefined) return [
        clock, clock && names ? `Nothing applies until ${names} completes.` : "",
        "Batch independent reads in parallel.", timing ? timing.text() : "",
      ].filter(Boolean).join(" ");
      const parallel = clock && names ? `Nothing applies until ${names} completes; batch independent reads in parallel.` :
        "Batch independent reads in parallel to save rounds and wall time.";
      return `Tool-call budget: ${remainingToolCalls} calls available this invocation. Each tool call counts toward the cap.${
        names ? ` The last is reserved for ${names}.` : ""}${clock ? ` ${clock}` : ""} ${parallel}${timing ? ` ${timing.text()}` : ""}`;
    },
    setDeadline(at, startedAt = Date.now(), hostTiming = null) {
      deadlineAt = Number.isFinite(at) ? at : null;
      deadlineStartedAt = deadlineAt === null ? null : startedAt;
      timing = typeof hostTiming?.text === "function" && typeof hostTiming.fields === "function" ? hostTiming : null;
    },
    async update(nextTools, nextSignal, nextWork, nextReadTools) {
      active = false; await Promise.allSettled([...inflight]);
      const previous = JSON.stringify(schemas), previouslyListed = listedGeneration === generation;
      tools = scoped(nextTools); signal = nextSignal; work = nextWork; readTools = nextReadTools;
      thinking = Object.values(tools).find(tool => tool.thinking)?.thinking;
      context.thinking = thinking;
      generation++; calls.length = 0; fatal = undefined; lastBudget = {};
      describe(); active = true;
      if (previouslyListed && previous === JSON.stringify(schemas)) listedGeneration = generation;
      else announce();
    },
    async deactivate() {
      active = false; await Promise.allSettled([...inflight]);
      signal = undefined;
    },
    get refreshed() { return listedGeneration === generation; },
    diagnostics() { return { subscribers: streams.size, generation, listedGeneration, methods: [...methods] }; },
    // A turn that ended without a successful completion call may receive one bounded reminder while
    // the explicit call/round budget still allows that completion; nothing is ever submitted for it.
    completionReminder(prefix = "") {
      if (fatal || !active || signal?.aborted || !completionTools.length ||
          calls.some(call => completionTools.includes(call.name) && call.status === "ok" && call.completed !== false)) return null;
      const allowance = budget();
      if (allowance.remainingToolCalls <= 0 || allowance.thinking && allowance.thinking.remainingRounds <= 0) return null;
      const names = completionTools.map(name => prefix + name).join(" or ");
      return `Your turn ended without calling ${names}, so nothing has been submitted and standing orders still run. ` +
        `Call ${names} now with a short reason: it submits your staged actions, or retains standing orders if none are staged. ` +
        this.budgetText(prefix);
    },
    check() {
      if (fatal) throw fatal;
      if (maxCalls !== null && completionTools.length && calls.length >= maxCalls &&
          !calls.some(call => completionTools.includes(call.name) && call.status === "ok"))
        throw fail("CAPTAIN_TOOL_BUDGET", "Officer tool budget exhausted without a successful completion call.");
    },
    async close() {
      closing = true;
      for (const stream of streams.keys()) stream.end();
      server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
      await Promise.allSettled([...inflight]);
    } };
}
function connection(child, context) {
  let counter = 0, sessionId, text = "", dead = false;
  let commands = [];
  const activeTools = new Set();
  const pending = new Map(), updates = [];
  function rejectAll(error) {
    dead = true;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }
  function write(value) {
    if (dead || !child.stdin.writable) throw fail("CAPTAIN_TRANSPORT", "ACP process is not available.");
    child.stdin.write(JSON.stringify(value) + "\n");
  }
  child.once("error", () => rejectAll(fail("CAPTAIN_TRANSPORT", "Cannot start Copilot ACP.")));
  child.once("exit", () => rejectAll(fail("CAPTAIN_TRANSPORT", "Copilot ACP exited before the operation completed.")));
  child.stdin.on("error", () => rejectAll(fail("CAPTAIN_TRANSPORT", "Copilot ACP input closed.")));
  const lines = readline.createInterface({ input: child.stdout });
  lines.on("line", line => {
    let msg;
    try { msg = JSON.parse(line); } catch { rejectAll(fail("CAPTAIN_RESPONSE", "ACP emitted non-JSON protocol output.")); return; }
    if (msg.method === "session/update") {
      if (sessionId && msg.params.sessionId !== sessionId) return;
      const update = msg.params.update;
      try {
        if (!context?.replaying && update?.sessionUpdate === "usage_update") context.nativeUsage = update;
        if (!context?.replaying && context?.thinking && typeof update?.toolCallId === "string") {
          // Use native tool cohorts, not HTTP arrival timing or token metadata.
          if (["completed", "failed", "cancelled"].includes(update.status)) activeTools.delete(update.toolCallId);
          else if (["tool_call", "tool_call_update"].includes(update.sessionUpdate)) {
            if (!activeTools.size) context.thinking.modelTurn();
            activeTools.add(update.toolCallId);
            if (activeTools.size > 64) throw fail("CAPTAIN_RESPONSE", "ACP native tool cohort exceeded its bounded capacity.");
          }
        }
      } catch (error) { rejectAll(error); return; }
      if (!context?.replaying && update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
        text += update.content.text;
        if (text.length > 1024 * 1024) rejectAll(fail("CAPTAIN_RESPONSE", "ACP response exceeded its size budget."));
      }
      if (update?.sessionUpdate === "config_option_update") updates.push(update.configOptions);
      if (update?.sessionUpdate === "available_commands_update") commands = update.availableCommands || [];
    } else if (msg.method && msg.id !== undefined) {
      // The process allowlist contains only this capability-scoped MCP server.
      // Native filesystem/terminal and unknown ACP client requests remain denied.
      if (msg.method === "session/request_permission") write({ jsonrpc: "2.0", id: msg.id,
        result: { outcome: { outcome: "cancelled" } } });
      else write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Client capability not available." } });
    } else if (pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) {
        const invalidSchema = /invalid schema for function/i.test(String(msg.error.message || "").slice(0, 2048));
        p.reject(Object.assign(fail(invalidSchema ? "CAPTAIN_CONFIGURATION" : "CAPTAIN_RESPONSE",
          invalidSchema ? "ACP tool schema was rejected; operator repair required without replacing the session." :
            `ACP rejected ${p.method} (code ${msg.error.code}).`),
        { rpcCode: msg.error.code, rpcMethod: p.method,
          ...(invalidSchema ? { diagnostic: { category: "configuration" } } : {}) }));
      }
      else p.resolve(msg.result);
    }
  });
  return {
    rpc(method, params) {
      if (dead) return Promise.reject(fail("CAPTAIN_TRANSPORT", "ACP process is unavailable."));
      return new Promise((resolve, reject) => {
        const id = ++counter; pending.set(id, { resolve, reject, method });
        try { write({ jsonrpc: "2.0", id, method, params }); }
        catch (error) { pending.delete(id); reject(error); }
      });
    },
    setSession(id) { sessionId = id; },
    resetText() { text = ""; activeTools.clear(); },
    get alive() { return !dead && child.exitCode === null; },
    text() { return text; },
    commands() { return commands; },
    cancel() {
      if (!dead && sessionId) write({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
      rejectAll(fail("CAPTAIN_ABORTED", "ACP officer review cancelled."));
    },
    close() { lines.close(); },
  };
}
async function confirm(rpc, sessionId, configId, value) {
  const response = await rpc("session/set_config_option", { sessionId, configId, value });
  const option = response?.configOptions?.find(o => o.id === configId);
  if (option?.currentValue !== value)
    throw fail("CAPTAIN_CONFIGURATION", `ACP did not confirm the requested ${configId}; refusing a silent default.`);
}
async function copilotModelLimits(model, env, signal, request = fetch) {
  const token = env.COPILOT_GITHUB_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN;
  if (!token) throw fail("CAPTAIN_CONFIGURATION", "Model context discovery requires server-side Copilot authentication.");
  let response;
  try {
    response = await request("https://api.githubcopilot.com/models", { redirect: "error", signal, headers: {
      Authorization: `Bearer ${token}`, "User-Agent": "cbeams-officer-host", "Copilot-Integration-Id": "copilot-developer-cli" } });
  } catch { throw fail("CAPTAIN_TRANSPORT", "Could not discover the captain model's context limits."); }
  if (!response.ok) throw Object.assign(fail("CAPTAIN_HTTP", "Copilot model context discovery failed."), { httpStatus: response.status });
  let catalog;
  try { catalog = await response.json(); } catch { throw fail("CAPTAIN_RESPONSE", "Invalid Copilot model catalogue."); }
  const item = catalog.data?.find(m => m.id === model && m.capabilities?.type === "chat");
  const limits = item?.capabilities?.limits;
  if (!limits || !["o200k_base", "cl100k_base"].includes(item.capabilities.tokenizer))
    throw fail("CAPTAIN_CONFIGURATION", "No supported authoritative context profile for this exact captain model.");
  return { windowTokens: limits.max_context_window_tokens, inputTokens: limits.max_prompt_tokens,
    outputTokens: limits.max_output_tokens, framingTokens: 32768,
    source: `Copilot model catalogue: ${model}, tokenizer ${item.capabilities.tokenizer}` };
}

// Conversation-provider contract: run({prompt, tools}, {signal}) -> {text, metadata}.
// Tools are injected capabilities; this adapter knows nothing about game orders.
function copilotACP({ model, agentFile, environment = async () => ({}), command = "copilot",
  maxToolCalls = 16, launch = spawn, sessionDirectory, namespace = "ship", operationTimeoutMs = 120000 } = {}) {
  if (typeof model !== "string" || !model || typeof agentFile !== "string" || !/^[a-z][a-z0-9_-]{0,31}$/.test(namespace) ||
      maxToolCalls !== null && (!Number.isSafeInteger(maxToolCalls) || maxToolCalls < 1) ||
      !Number.isSafeInteger(operationTimeoutMs) || operationTimeoutMs < 1)
    throw fail("CAPTAIN_CONFIGURATION", "ACP requires an explicit model and custom-agent file.");
  const persona = require("node:fs").readFileSync(agentFile, "utf8");
  const promptHash = crypto.createHash("sha256").update(persona).digest("hex");
  if (!sessionDirectory) return transientConversations({
    id: `copilot-acp:${model}:${promptHash}`, version: "6",
    create: directory => copilotACP({ model, agentFile, environment, command, maxToolCalls,
      launch, sessionDirectory: directory, namespace, operationTimeoutMs }),
  });
  const cwd = path.resolve(sessionDirectory);
  let warm, running, cancel;
  async function dispose() {
    const old = warm; warm = undefined;
    if (!old) return;
    old.client?.close();
    if (old.child) {
      old.child.stdin.end(); old.child.kill("SIGTERM");
      if (old.child.exitCode === null) await new Promise(resolve => {
        const timer = setTimeout(() => { old.child.kill("SIGKILL"); resolve(); }, 2000);
        old.child.once("exit", () => { clearTimeout(timer); resolve(); });
      });
    }
    try { await old.bridge?.close(); await old.context?.checkpoint?.(); }
    finally { await old.unlock?.(); }
  }
  return Object.freeze({ id: `copilot-acp:${model}:${promptHash}`, version: "6", persistent: true,
    async close() { cancel?.abort(); await running; await dispose(); },
    async run({ prompt, tools, readTools, receiverId, publicBriefing = Play.basicRules }, { signal: outerSignal, work, deadlineAt, timing } = {}) {
      validateReceiver(receiverId);
      const startedAt = Date.now();
      if (running) throw fail("STORE_LOCKED", "This ACP conversation already has an active invocation.");
      let finished; running = new Promise(resolve => { finished = resolve; });
      cancel = new AbortController();
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(operationTimeoutMs),
        ...(outerSignal ? [outerSignal] : []), ...(work ? [work.signal] : [])]);
      let child, client, bridge, context, saved = warm?.saved, toolNamespace, name;
      const sessionFile = path.join(cwd, "session.json");
      const abort = () => { client?.cancel(); child?.kill("SIGTERM"); };
      try {
        sameReceiver(warm?.saved, receiverId);
        if (!warm) {
          await fs.mkdir(cwd, { recursive: true, mode: 0o700 });
          const unlock = await lock(cwd);
          warm = { unlock, queue: Promise.resolve() };
          saved = await readJSON(sessionFile, true);
          sameReceiver(saved, receiverId);
          if (saved && !saved.sessionId)
            throw fail("CAPTAIN_CONFIGURATION", "ACP creation identity is uncertain; operator reconciliation required. No replacement was created.");
          if (saved && (saved.model !== model || saved.promptHash !== promptHash))
            throw fail("CAPTAIN_CONFIGURATION", "A persisted session requires its original model and command persona.");
        const existingSession = !!saved?.sessionId;
        toolNamespace = existingSession ? saved.namespace ?? "ship" : namespace;
        if (existingSession && (saved.provider && saved.provider !== "acp" || toolNamespace !== namespace && saved.namespace))
          throw fail("CAPTAIN_CONFIGURATION", "Persisted ACP provider/namespace differs from this controller.");
        if (!/^[a-z][a-z0-9_-]{0,31}$/.test(toolNamespace))
          throw fail("CAPTAIN_CONFIGURATION", "Invalid persisted MCP namespace; operator repair is required.");
        if (process.platform !== "win32") await fs.chmod(cwd, 0o700);
        const agents = path.join(cwd, ".github", "agents"), home = path.join(cwd, "copilot-home");
        await fs.mkdir(agents, { recursive: true }); await fs.mkdir(home, { recursive: true, mode: 0o700 });
        name = persona.match(/^name:\s*([a-zA-Z0-9_-]+)\s*$/m)?.[1];
        if (!name) throw fail("CAPTAIN_CONFIGURATION", "Custom agent needs a plain name in its frontmatter.");
        await fs.writeFile(path.join(agents, `${name}.md`), persona, { mode: 0o600 });
        const auth = await environment({ signal });
        context = new ResultStore(saved || {});
        const owner = warm;
        context.checkpoint = () => {
          if (saved?.sessionId) {
            const record = { ...saved, context: context.stats(), results: [...context.results] };
            owner.queue = owner.queue.then(() => atomicJSON(sessionFile, record));
          }
          return owner.queue;
        };
        bridge = await serveTools(tools, signal, maxToolCalls, context, work, readTools);
        bridge.setDeadline(Math.min(Number.isFinite(deadlineAt) ? deadlineAt : Infinity, startedAt + operationTimeoutMs), startedAt, timing);
        if (context.thinking) context.thinking.requireNative = true;
        Object.assign(warm, { bridge, context });
        const configPath = path.join(cwd, "mcp.json");
        await fs.writeFile(configPath, JSON.stringify({ mcpServers: { [toolNamespace]: bridge.config } }), { mode: 0o600 });
        const env = { ...process.env, ...auth, COPILOT_HOME: home,
          HOME: home, COPILOT_ALLOW_ALL: "false", COPILOT_CUSTOM_INSTRUCTIONS_DIRS: "",
          COPILOT_BACKGROUND_COMPACTION_THRESHOLD: "0.8", COPILOT_BUFFER_EXHAUSTION_THRESHOLD: "0.95" };
        if (signal?.aborted) throw fail("CAPTAIN_ABORTED", "ACP review already cancelled.");
        child = launch(command, ["--acp", "--stdio", "--no-auto-update", "--disable-builtin-mcps",
          "--no-custom-instructions", "--no-ask-user", `--available-tools=${toolNamespace}/*`,
          "--allow-all-tools", "--additional-mcp-config", `@${configPath}`],
        { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
        child.stderr.resume();
        client = connection(child, context);
        Object.assign(warm, { child, client });
        signal?.addEventListener("abort", abort, { once: true });
        const init = await client.rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
        if (init?.protocolVersion !== 1) throw fail("CAPTAIN_CONFIGURATION", "ACP version negotiation failed.");
        if (saved?.runtime && JSON.stringify(saved.runtime) !== JSON.stringify(init.agentInfo))
          throw fail("CAPTAIN_CONFIGURATION", "Persisted ACP runtime identity changed; operator repair required.");
        let session;
        if (saved?.sessionId) {
          if (!init.agentCapabilities?.loadSession) throw fail("CAPTAIN_CONFIGURATION", "This ACP agent cannot reload its persisted session.");
          context.replaying = true;
          client.setSession(saved.sessionId);
          const restored = await client.rpc("session/load", { cwd, sessionId: saved.sessionId, mcpServers: [
            { type: "http", name: toolNamespace, url: bridge.config.url,
              headers: Object.entries(bridge.config.headers).map(([name, value]) => ({ name, value })) },
          ] });
          if (restored.sessionId && restored.sessionId !== saved.sessionId)
            throw fail("CAPTAIN_CONFIGURATION", "ACP restored a different conversation identity.");
          context.replaying = false;
          session = saved;
        } else {
          await atomicJSON(sessionFile, { provider: "acp", sessionId: null, creationPending: true,
            model, promptHash, namespace: toolNamespace, receiverId });
          session = await client.rpc("session/new", { cwd, mcpServers: [] });
          if (typeof session.sessionId !== "string" || !session.sessionId)
            throw fail("CAPTAIN_RESPONSE", "ACP did not return a session identity.");
          saved = { provider: "acp", sessionId: session.sessionId, model, promptHash, namespace: toolNamespace, receiverId };
          await context.checkpoint();
        }
        if (init.agentInfo) saved.runtime = init.agentInfo;
        client.setSession(session.sessionId);
        await confirm(client.rpc, session.sessionId, "agent", name);
        await confirm(client.rpc, session.sessionId, "model", model);
        Object.assign(warm, { saved, toolNamespace, name });
        } else {
          ({ child, client, bridge, context, saved, toolNamespace, name } = warm);
          if (!client.alive) throw fail("CAPTAIN_TRANSPORT", "ACP connection ended while idle; reconnect the same persisted session.");
          await bridge.update(tools, signal, work, readTools);
          bridge.setDeadline(Math.min(Number.isFinite(deadlineAt) ? deadlineAt : Infinity, startedAt + operationTimeoutMs), startedAt, timing);
          if (context.thinking) context.thinking.requireNative = true;
          signal.addEventListener("abort", abort, { once: true });
          // The native MCP catalog consumes list-change notifications when
          // preparing the next actual request, not as an eager host preflight.
        }
        if (signal.aborted) throw fail("CAPTAIN_ABORTED", "ACP operation cancelled.");
        client.resetText();
        const missionPrompt = `${saved.briefed ? prompt : `${publicBriefing}\n\n${prompt}`}\n${bridge.budgetText(`${toolNamespace}-`)}`;
        const result = await client.rpc("session/prompt", { sessionId: saved.sessionId,
          prompt: [{ type: "text", text: missionPrompt }] });
        if (result?.stopReason !== "end_turn") throw fail("CAPTAIN_RESPONSE", "ACP captain did not finish its turn.");
        const reminder = toolNamespace === "ship" ? bridge.completionReminder(`${toolNamespace}-`) : null;
        if (reminder) {
          const retry = await client.rpc("session/prompt", { sessionId: saved.sessionId, prompt: [{ type: "text", text: reminder }] });
          if (retry?.stopReason !== "end_turn") throw fail("CAPTAIN_RESPONSE", "ACP captain did not finish its reminder turn.");
        }
        bridge.check();
        saved.briefed = true;
        saved.nativeCompaction = { enabled: true, source: "Copilot native top-level default; explicit runtime threshold environment",
          backgroundCompactionThreshold: .8, bufferExhaustionThreshold: .95,
          workspaceInitialized: await fs.stat(path.join(cwd, "copilot-home", "session-state", saved.sessionId, "workspace.yaml"))
            .then(stat => stat.isFile(), () => false) };
        await context.checkpoint();
        return { text: client.text(), metadata: { protocol: "acp", agent: name, model, promptHash,
          confirmed: true, sessionId: saved.sessionId, receiverId: saved.receiverId, namespace: toolNamespace, publicBriefingSent: false,
          nativeCompaction: saved.nativeCompaction, nativeUsage: context.nativeUsage ?? null,
          runtime: saved.runtime ?? null,
          toolInventory: bridge.names, transport: bridge.diagnostics(),
          compactionAvailable: client.commands().some(c => c.name === "compact"),
          toolCalls: [...bridge.calls], context: context.stats() } };
      } catch (error) {
        if (signal.aborted) error = fail("CAPTAIN_ABORTED", "ACP operation cancelled or timed out.");
        error.provider = "copilot-acp";
        error.providerMetadata = { protocol: "acp", provider: "copilot-acp", model, promptHash,
          sessionId: saved?.sessionId ?? null, runtime: saved?.runtime ?? null,
          ...(bridge ? { transport: bridge.diagnostics() } : {}) };
        abort(); await dispose();
        throw error;
      } finally {
        signal?.removeEventListener("abort", abort);
        try { await warm?.bridge?.deactivate(); }
        finally { finished(); running = undefined; cancel = undefined; }
      }
    },
  });
}
module.exports = { copilotACP, serveTools, confirm, copilotModelLimits };
