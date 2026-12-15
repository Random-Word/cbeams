"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { fail } = require("./captain-transport.cjs");
const { ResultStore } = require("./officer-context.cjs");
const { transientConversations, validateReceiver, sameReceiver } = require("./officer-session.cjs");
const { serveTools } = require("./officer-acp.cjs");
const { geminiWireSchema } = require("./provider-schema.cjs");
const { atomicJSON, readJSON, privateDirectory, lock } = require("./durable-store.cjs");
const Play = require("./play-state.js");
const SDK_VERSION = "1.0.22", RUNTIME_VERSION = "1.0.98";
const SDK_CLEANUP_TIMEOUT_MS = 5000;
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const modelDiagnosticId = id => typeof id === "string" && id.length <= 64 &&
  /^(?:auto$|(?:claude|gpt|gemini|grok|deepseek|mai)-[a-z0-9]|o[1-9](?:-|$))/.test(id) &&
  !/[^a-z0-9.-]/.test(id) ? id : null;
function sdkError(error) {
  if (/^(CAPTAIN_|STORE_)/.test(error?.code || "")) return error;
  const queue = [error], seen = new Set(), messages = [], codes = [], statuses = [];
  for (let i = 0; i < queue.length && i < 32; i++) {
    const item = queue[i];
    if (typeof item === "string") { messages.push(item.slice(0, 2048)); continue; }
    if (!item || typeof item !== "object" || seen.has(item)) continue;
    seen.add(item);
    for (const key of ["message", "kind", "type", "name"])
      if (typeof item[key] === "string") messages.push(item[key].slice(0, 2048));
    if (typeof item.code === "string" || typeof item.code === "number")
      codes.push(typeof item.code === "string" ? item.code.slice(0, 128) : item.code);
    for (const key of ["status", "statusCode", "httpStatus", "code"])
      if (Number.isInteger(item[key]) || typeof item[key] === "string" && /^\d{3}$/.test(item[key]))
        statuses.push(Number(item[key]));
    for (const key of ["cause", "error", "data", "response", "innerError", "originalError", "details"])
      if (item[key] && ["object", "string"].includes(typeof item[key]) && queue.length < 32) queue.push(item[key]);
    if (Array.isArray(item.errors)) queue.push(...item.errors.slice(0, Math.max(0, 32 - queue.length)));
  }
  const text = messages.join("\n"), codeText = codes.join(" ");
  const authText = text.replace(/\binvalid request body\b/ig, "");
  const invalidBody = authText !== text;
  const authentication = statuses.some(s => s === 401 || s === 403) ||
    codes.some(c => /^(?:401|403|HTTP[_-]40[13]|UNAUTHENTICATED|UNAUTHORIZED|FORBIDDEN|PERMISSION_DENIED|AUTH(?:ENTICATION)?_(?:ERROR|FAILED|REJECTED)|TOKEN_(?:INVALID|EXPIRED))$/i.test(String(c))) ||
    /\b(?:401|403|unauthorized|forbidden)\b|not authenticated|(?:authentication|authorization|credentials?) (?:failed|rejected|denied|expired|required)|invalid.{0,20}(?:token|credentials?)|(?:token|credentials?) (?:invalid|expired|revoked)/i.test(authText);
  const configuration = authentication || invalidBody || /\b(?:EACCES|EPERM|ENOSPC|EROFS|EIO)\b/.test(codeText + "\n" + text) ||
    /invalid schema for function|method not found|unsupported|invalid param|permission denied|access denied|model (?:not found|does not exist|is not available)/i.test(text) ||
    codes.some(c => [-32600, -32601, -32602, "EACCES", "EPERM", "ENOSPC", "EROFS", "EIO",
      "MODEL_NOT_FOUND", "INVALID_MODEL", "UNSUPPORTED_MODEL", "INVALID_ARGUMENT"].includes(c));
  const rootCode = ["ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "ESOCKETTIMEDOUT", "ECONNRESET", "ECONNREFUSED",
    "ECONNABORTED", "ENETUNREACH", "EHOSTUNREACH", "EPIPE", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET", "EACCES", "EPERM", "ENOSPC", "EROFS", "EIO"]
    .find(code => new RegExp(`\\b${code}\\b`, "i").test(codeText + "\n" + text));
  const category = configuration ? authentication ? "authentication" : "configuration" :
    rootCode === "ENOTFOUND" || rootCode === "EAI_AGAIN" || /\bdns\b|resolving DNS|failed to lookup/i.test(text) ? "dns" :
      /timeout|timed out|TimeoutError/i.test(text) || rootCode?.includes("TIME") ? "timeout" :
        rootCode || /network|socket|connection|connectivity|fetch failed|error sending request/i.test(text) ? "connectivity" :
          statuses.some(s => s === 429 || s >= 500 && s <= 599) ||
            /temporar(?:y|ily)|overloaded|service unavailable|rate limit/i.test(text) ? "provider" : "unknown";
  return Object.assign(fail(configuration ? "CAPTAIN_CONFIGURATION" : "CAPTAIN_TRANSPORT", configuration ?
    invalidBody && !authentication ? "SDK provider rejected the request body; check the model and tool schema before resuming the same session." :
    "SDK authentication or configuration was rejected; operator repair required without replacing the session." :
    "SDK runtime operation failed; retain the existing session and reconcile uncertain actions."),
  { diagnostic: { category, ...(rootCode ? { rootCode } : {}) } });
}
function personaText(text) {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
}
function nativeToolResult(result, error) {
  if (!result) return { textResultForLlm: JSON.stringify(error), resultType: "failure" };
  const images = result.content.filter(block => block.type === "image")
    .map(({ data, mimeType }) => ({ type: "image", data, mimeType }));
  return { textResultForLlm: result.content.filter(block => block.type === "text").map(block => block.text).join("\n"),
    resultType: result.isError ? "failure" : "success",
    ...(images.length ? { binaryResultsForLlm: images } : {}) };
}
const USAGE_FIELDS = ["model", "inputTokens", "outputTokens", "reasoningTokens", "cacheReadTokens", "cost", "duration",
  "timeToFirstTokenMs", "reasoningEffort", "requestBodyBytes"];
const ms = value => Math.round(value * 10) / 10;
// Operator-only wall-clock breakdown of one invocation. It never enters tool
// results, prompts or observations; phases name where time (or an abort) went.
function invocationTiming(warm) {
  const started = performance.now();
  let phase = "admission", since = started, activeTools = 0, aborted;
  const phases = Object.create(null);
  const flush = () => { const now = performance.now(); phases[phase] = (phases[phase] || 0) + now - since; since = now; };
  return {
    enter(name) { if (name !== phase) { flush(); phase = name; } },
    get phase() { return phase; },
    toolStart() { if (!activeTools++) this.enter("tools"); },
    toolEnd() { if (!--activeTools && phase === "tools") this.enter("model"); },
    abort() { if (!aborted) { flush(); aborted = { phase, atMs: ms(performance.now() - started) }; } },
    snapshot({ usage = [], calls = [], host, rounds = 0 } = {}) {
      flush();
      const tools = {};
      for (const call of calls.slice(0, 64)) {
        const entry = tools[call.name] ||= { calls: 0, ms: 0, bytes: 0, errors: 0 };
        entry.calls++; entry.ms = ms(entry.ms + (call.ms || 0)); entry.bytes += call.bytes || 0;
        if (call.status === "error") entry.errors++;
      }
      return { version: 1, warm, phase: aborted?.phase ?? phase, ...(aborted ? { aborted } : {}),
        totalMs: ms(performance.now() - started),
        phases: Object.fromEntries(Object.entries(phases).map(([k, v]) => [k, ms(v)])),
        modelRounds: rounds, toolCalls: calls.length, tools,
        model: usage.slice(0, 16).map(u => ({ ms: u.duration ?? null, ttftMs: u.timeToFirstTokenMs ?? null,
          in: u.inputTokens ?? null, cached: u.cacheReadTokens ?? null, out: u.outputTokens ?? null,
          reasoning: u.reasoningTokens ?? null })),
        ...(host ? { host } : {}) };
    },
  };
}
function sessionOptions({ model, reasoningEffort, persona, cwd, tools }) {
  return { model, ...(reasoningEffort ? { reasoningEffort } : {}), allowedModels: [model], workingDirectory: cwd, systemMessage: { mode: "replace", content: persona },
    tools, availableTools: ["custom:*"], excludedTools: ["builtin:*", "mcp:*"],
    enableConfigDiscovery: false, skipCustomInstructions: true, customAgents: [],
    skillDirectories: [], includedBuiltinSkills: [], disabledSkills: ["*"], pluginDirectories: [],
    instructionDirectories: [], agentDirectories: [], hookDirectories: [],
    memory: { enabled: false },
    infiniteSessions: { enabled: true, backgroundCompactionThreshold: .8, bufferExhaustionThreshold: .95 },
    toolSearch: { enabled: false }, largeOutput: { enabled: false },
    requestExtensions: false, requestCanvasRenderer: false, enableFileChangeTracking: false,
    enableSessionTelemetry: false, allowTranscriptRecovery: false,
    onPermissionRequest: async () => ({ kind: "denied-no-approval-rule-and-could-not-request-from-user" }) };
}
// The pinned runtime identity is hashed once per process, not on every wake.
let runtimeIdentity;
function installedRuntime() {
  runtimeIdentity ||= hashRuntime().catch(error => { runtimeIdentity = undefined; throw error; });
  return runtimeIdentity.then(identity => ({ ...identity }));
}
async function hashRuntime() {
  const sdkRoot = path.resolve(path.dirname(require.resolve("@github/copilot-sdk")), "../..");
  const pkg = JSON.parse(await fs.readFile(path.join(sdkRoot, "package.json"), "utf8"));
  if (pkg.version !== SDK_VERSION || pkg.copilotCliVersion !== RUNTIME_VERSION)
    throw fail("CAPTAIN_CONFIGURATION", "Unsupported Copilot SDK/runtime version; restore the pinned package lock.");
  const platform = `${process.platform}-${process.arch}`;
  const root = path.join(path.dirname(sdkRoot), `copilot-sdk-${platform}`);
  const binary = path.join(root, "prebuilds", platform, process.platform === "win32" ? "copilot-runtime.exe" : "copilot-runtime");
  const native = path.join(root, "prebuilds", platform, "runtime.node");
  return { sdkVersion: pkg.version, runtimeVersion: pkg.copilotCliVersion,
    sdkHash: digest(await fs.readFile(require.resolve("@github/copilot-sdk"))),
    runtimeHash: digest(await fs.readFile(binary)), nativeHash: digest(await fs.readFile(native)) };
}
async function trySDKCleanup(fn) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(fn).then(() => true, () => false),
      new Promise(resolve => { timer = setTimeout(resolve, SDK_CLEANUP_TIMEOUT_MS, false); }),
    ]);
  } finally { clearTimeout(timer); }
}
function copilotSDK({ model, reasoningEffort, agentFile, environment = async () => ({}), sessionDirectory,
  namespace = "ship", maxToolCalls = 16, operationTimeoutMs = 120000, idleTimeoutMs = 360000,
  createClient, runtimeInfo = installedRuntime } = {}) {
  if (typeof model !== "string" || !model || typeof agentFile !== "string" ||
      !/^[a-z][a-z0-9_-]{0,31}$/.test(namespace) ||
      maxToolCalls !== null && (!Number.isSafeInteger(maxToolCalls) || maxToolCalls < 1) ||
      !Number.isSafeInteger(operationTimeoutMs) || operationTimeoutMs < 1 ||
      reasoningEffort !== undefined && !["low", "medium", "high", "xhigh", "max"].includes(reasoningEffort))
    throw fail("CAPTAIN_CONFIGURATION", "SDK requires an explicit model and persona, a finite operation budget, and a null or positive integer tool budget.");
  if (idleTimeoutMs !== null && idleTimeoutMs !== Infinity &&
      (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < 0 || idleTimeoutMs > 2147483647))
    throw fail("CAPTAIN_CONFIGURATION", "SDK idle timeout must be a nonnegative timer interval in milliseconds, null or Infinity.");
  const persona = personaText(require("node:fs").readFileSync(agentFile, "utf8"));
  const promptHash = digest(persona), personaHash = digest(require("node:fs").readFileSync(agentFile));
  const providerId = `copilot-sdk:${model}:${promptHash}${reasoningEffort ? `:${reasoningEffort}` : ""}`;
  if (!sessionDirectory) return transientConversations({
    id: providerId, version: "3",
    create: directory => copilotSDK({ model, reasoningEffort, agentFile, environment, sessionDirectory: directory,
      namespace, maxToolCalls, operationTimeoutMs, idleTimeoutMs, createClient, runtimeInfo }),
  });
  const cwd = path.resolve(sessionDirectory);
  const wireSchemas = /^gemini-/i.test(model) ? new WeakMap() : null;
  const describeSchema = wireSchemas ? schema => {
    if (!schema || typeof schema !== "object") return schema;
    if (!wireSchemas.has(schema)) wireSchemas.set(schema, geminiWireSchema(schema, { objectRoot: true }));
    return wireSchemas.get(schema);
  } : undefined;
  let warm, running, cancel;
  async function dispose(boundedCleanup = false) {
    const old = warm; warm = undefined;
    if (!old) return;
    try {
      const disconnect = async () => {
        await old.session?.disconnect().catch(() => {});
        await old.client?.stop();
      };
      if (!boundedCleanup) await disconnect();
      // An unresponsive runtime can also wedge its graceful shutdown RPCs.
      else if (!await trySDKCleanup(disconnect) && old.client?.forceStop)
        await trySDKCleanup(() => old.client.forceStop());
      await old.checkpoint?.();
    } finally {
      await old.unlock();
    }
  }
  return Object.freeze({ id: providerId, version: "3", persistent: true,
    async close() { cancel?.abort(); await running; await dispose(); },
    async run({ prompt, tools, readTools, receiverId, publicBriefing = Play.basicRules, hostTiming }, { signal, work, timeoutMs, deadlineAt, timing: hostClock } = {}) {
      validateReceiver(receiverId);
      if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180000))
        throw fail("CAPTAIN_CONFIGURATION", "SDK invocation budget must be within 1–180000 ms.");
      const budgetMs = timeoutMs ?? operationTimeoutMs, startedAt = Date.now();
      const idleMs = idleTimeoutMs === null || idleTimeoutMs === Infinity ? 0 : Math.min(idleTimeoutMs, budgetMs);
      const timing = invocationTiming(!!warm);
      let modelRounds = 0;
      if (running) throw fail("STORE_LOCKED", "This SDK conversation already has an active invocation.");
      let finished; running = new Promise(resolve => { finished = resolve; });
      const stop = cancel = new AbortController();
      const activeSignal = AbortSignal.any([stop.signal, AbortSignal.timeout(budgetMs),
        ...(signal ? [signal] : []), ...(work ? [work.signal] : [])]);
      let bridge, unsubscribe, nativeInfo = null;
      const effort = { requested: reasoningEffort ?? null, effective: null };
      const confirmEffort = current => {
        effort.effective = typeof current.reasoningEffort === "string" ? current.reasoningEffort : null;
        if (reasoningEffort && effort.effective !== reasoningEffort)
          throw Object.assign(fail("CAPTAIN_CONFIGURATION", "Native SDK reasoning effort differs from the explicit request; no fallback is permitted."),
            { diagnostic: { category: "configuration", reasoningEffort: { ...effort } } });
      };
      const inflight = new Set(), usage = [];
      let resetIdle, aborting;
      const bounded = async (fn, watchIdle = false) => {
        activeSignal.throwIfAborted();
        let abort, idleTimer;
        try {
          sameReceiver(warm?.saved, receiverId);
          return await Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => {
            abort = () => reject(fail("CAPTAIN_ABORTED", "SDK operation cancelled or timed out."));
            activeSignal.addEventListener("abort", abort, { once: true });
            if (activeSignal.aborted) return abort();
            if (watchIdle && idleMs) {
              resetIdle = () => {
                clearTimeout(idleTimer);
                // A local callback owns the wait until the last callback completes.
                if (!inflight.size) idleTimer = setTimeout(() => reject(Object.assign(
                  fail("CAPTAIN_TRANSPORT", "SDK stream stalled: no events before the idle timeout."),
                  { diagnostic: { category: "timeout", reason: "sdk-idle-timeout" } })), idleMs);
              };
              resetIdle();
            }
          })]);
        } finally {
          activeSignal.removeEventListener("abort", abort);
          if (watchIdle) { resetIdle = undefined; clearTimeout(idleTimer); }
        }
      };
      const abortSession = () => {
        const session = warm?.session;
        if (session) return aborting ??= trySDKCleanup(() => session.abort());
      };
      const abort = () => { timing.abort(); void abortSession(); };
      const timingSnapshot = () => timing.snapshot({ usage, calls: bridge?.calls, rounds: modelRounds,
        host: typeof hostTiming === "function" ? hostTiming() : undefined });
      activeSignal.addEventListener("abort", abort, { once: true });
      try {
        if (!warm) {
          timing.enter("workspace");
          await privateDirectory(cwd);
          const unlock = await lock(cwd);
          warm = { unlock, queue: Promise.resolve() };
          warm.saved = await readJSON(path.join(cwd, "session.json"), true);
          const w = warm, saved = w.saved;
          sameReceiver(saved, receiverId);
          if (saved && !saved.sessionId)
            throw fail("CAPTAIN_CONFIGURATION", "SDK creation identity is uncertain; operator reconciliation required. No replacement was created.");
          if (saved && (saved.provider !== "sdk" || saved.model !== model || saved.promptHash !== promptHash ||
              saved.personaHash !== personaHash || saved.namespace !== namespace ||
              (saved.reasoningEffort?.requested ?? null) !== (reasoningEffort ?? null)))
            throw fail("CAPTAIN_CONFIGURATION", "Persisted SDK provider/model/persona/namespace differs; resume its original configuration.");
          timing.enter("runtime-identity");
          w.runtime = await bounded(runtimeInfo);
          if (w.runtime.sdkVersion !== SDK_VERSION || w.runtime.runtimeVersion !== RUNTIME_VERSION ||
              saved && JSON.stringify(saved.runtime) !== JSON.stringify(w.runtime))
            throw fail("CAPTAIN_CONFIGURATION", "Persisted SDK runtime identity differs or is unsupported.");
          w.store = new ResultStore(saved);
          w.checkpoint = w.store.checkpoint = () => {
            if (!w.saved?.sessionId) return Promise.resolve();
            const record = { ...w.saved, context: w.store.stats(), results: [...w.store.results] };
            w.queue = w.queue.then(() => atomicJSON(path.join(cwd, "session.json"), record));
            return w.queue;
          };
          timing.enter("environment");
          const auth = await bounded(() => environment({ signal: activeSignal }));
          const home = path.join(cwd, "copilot-home"); await privateDirectory(home);
          const options = { mode: "empty", workingDirectory: cwd, baseDirectory: home,
            builtinPluginDirectories: [], logLevel: "error", useLoggedInUser: false,
            env: { PATH: process.env.PATH, HOME: home, ...auth, COPILOT_HOME: home,
              COPILOT_ALLOW_ALL: "false", COPILOT_CUSTOM_INSTRUCTIONS_DIRS: "" },
            ...(auth.COPILOT_GITHUB_TOKEN ? { gitHubToken: auth.COPILOT_GITHUB_TOKEN } : {}) };
          timing.enter("client-start");
          w.client = createClient ? await createClient(options) : new (require("@github/copilot-sdk").CopilotClient)(options);
          await bounded(() => w.client.start());
          const status = await bounded(() => w.client.getStatus());
          if (status.version !== RUNTIME_VERSION || !Number.isSafeInteger(status.protocolVersion) || status.protocolVersion < 1)
            throw fail("CAPTAIN_CONFIGURATION", "Native runtime version negotiation failed.");
        }
        const w = warm;
        timing.enter("tool-bridge");
        const scopeTools = tools => Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, {
          ...tool, call: (args, context) => tool.call(args, { ...context,
            sessionId: w.saved?.sessionId, receiverId: w.saved?.receiverId }),
        }]));
        // A request already in flight may still name an old callback. Retain its
        // guarded handler until idle; removed native callbacks can otherwise hang.
        let liveTools = tools, liveRefresh = false;
        const liveScope = readTools && (() => scopeTools(liveTools = { ...liveTools, ...readTools() }));
        bridge = await serveTools(scopeTools(tools), activeSignal, maxToolCalls, w.store, work, liveScope, async () => {
          callbackTools = callbacks();
          await bounded(() => w.session.setTools(callbackTools));
          liveRefresh = true;
        }, describeSchema);
        bridge.setDeadline(Math.min(Number.isFinite(deadlineAt) ? deadlineAt : Infinity, startedAt + budgetMs), startedAt, hostClock);
        const callbacks = () => bridge.schemas.map(schema => ({
          name: `${namespace}-${schema.name}`, description: schema.description, parameters: schema.inputSchema,
          skipPermission: true,
          // A successful completion ends the native turn; no closing model round follows.
          ...(bridge.terminalTools.includes(schema.name) ? { isTerminal: true } : {}),
          handler: (args, invocation) => {
            timing.toolStart();
            const task = (async () => {
              if (activeSignal.aborted) return { resultType: "failure", textResultForLlm: JSON.stringify({
                code: "CAPTAIN_ABORTED", message: "This invocation has ended; no action was issued." }) };
              if (invocation && (invocation.sessionId !== w.saved.sessionId || invocation.agentId))
                return { resultType: "failure", textResultForLlm: '{"code":"CAPTAIN_AUTHORITY","message":"Callback belongs to the original root session only."}' };
              try {
                const response = await fetch(bridge.config.url, { method: "POST",
                  headers: { ...bridge.config.headers, "Content-Type": "application/json" },
                  body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call",
                    params: { name: schema.name, arguments: args } }) });
                const body = await response.json(), result = body.result;
                return nativeToolResult(result, body.error);
              } catch { return { resultType: "failure", textResultForLlm: '{"code":"CAPTAIN_ABORTED","message":"Invocation ended; return control."}' }; }
            })();
            inflight.add(task);
            resetIdle?.();
            const finishTool = () => { inflight.delete(task); timing.toolEnd(); resetIdle?.(); };
            task.then(finishTool, finishTool);
            return task;
          },
        }));
        let callbackTools = callbacks();
        timing.enter("session");
        if (!w.session) {
          const config = sessionOptions({ model, reasoningEffort, persona, cwd, tools: callbackTools });
          if (w.saved) {
            try { w.session = await bounded(() => w.client.resumeSession(w.saved.sessionId, config)); }
            catch (error) {
              if (sdkError(error).diagnostic?.category === "unknown" && /not found|failed to load|transcript|recover/i.test(error.message))
                throw fail("CAPTAIN_CONFIGURATION", "Persisted SDK session cannot load without transcript recovery; no replacement was created.");
              throw error;
            }
          } else {
            const pending = { provider: "sdk", sessionId: null, creationPending: true,
              model, promptHash, personaHash, namespace, reasoningEffort: { ...effort }, runtime: w.runtime, receiverId };
            await atomicJSON(path.join(cwd, "session.json"), pending);
            w.session = await bounded(() => w.client.createSession({ ...config, name: `cbeams-${namespace}` }));
          }
          if (!w.session.sessionId || w.saved && w.session.sessionId !== w.saved.sessionId)
            throw fail("CAPTAIN_CONFIGURATION", "SDK did not restore the exact original session identity.");
          w.saved ||= { provider: "sdk", sessionId: w.session.sessionId, model, promptHash, personaHash, namespace,
            reasoningEffort: { ...effort }, runtime: w.runtime, receiverId };
          await w.checkpoint();
        } else await bounded(() => w.session.setTools(callbackTools));
        unsubscribe = w.session.on(event => {
          resetIdle?.();
          if (event.type === "assistant.turn_start") {
            modelRounds++;
            Object.values(tools).find(tool => tool.thinking)?.thinking.modelTurn();
          }
          if (event.type === "system.message" && event.data.role === "system") w.effectivePrompt = event.data.content;
          if (event.type === "assistant.usage" && usage.length < 64) usage.push(Object.fromEntries(USAGE_FIELDS
            .filter(k => Number.isFinite(event.data[k]) || typeof event.data[k] === "string" && event.data[k].length <= 64)
            .map(k => [k, event.data[k]])));
        });
        timing.enter("tool-check");
        await bounded(() => w.session.rpc.tools.initializeAndValidate());
        let metadataToolNames = (await bounded(() => w.session.rpc.tools.getCurrentMetadata())).tools?.map(t => t.name).sort();
        let exposedTools = callbackTools.map(t => t.name).sort();
        // This RPC unions current metadata with the last request's tools. The
        // acknowledged atomic setter, not that historical union, owns exposure.
        const knownTools = new Set([...exposedTools, ...(w.saved.contract?.exposedTools || [])]);
        if (!metadataToolNames || exposedTools.some(name => !metadataToolNames.includes(name)) ||
            metadataToolNames.some(name => !knownTools.has(name)))
          throw Object.assign(fail("CAPTAIN_CONFIGURATION", "Native SDK tool exposure differs from this phase's exact capability scope."),
            { actualTools: metadataToolNames, expectedTools: exposedTools });
        const current = await bounded(() => w.session.rpc.model.getCurrent());
        if (current.modelId !== model)
          throw Object.assign(fail("CAPTAIN_CONFIGURATION", "Native SDK model differs from the requested model."),
            { diagnostic: { category: "configuration" }, fields: {
              modelIdentity: { requested: modelDiagnosticId(model), actual: modelDiagnosticId(current.modelId) },
            } });
        confirmEffort(current);
        timing.enter("model");
        const sendAndWait = prompt => bounded(() => w.session.sendAndWait({ prompt }, budgetMs), true);
        const result = await sendAndWait(`${w.saved.briefed ? prompt : `${publicBriefing}\n\n${prompt}`}\n${
          bridge.budgetText(`${namespace}-`)}`);
        await Promise.allSettled([...inflight]);
        // Captain decisions only; commander turns have their own incomplete-turn handling.
        const reminder = namespace === "ship" ? bridge.completionReminder(`${namespace}-`) : null;
        const final = reminder ? await sendAndWait(reminder) : result;
        if (reminder) await Promise.allSettled([...inflight]);
        bridge.check();
        if (reasoningEffort) {
          confirmEffort(await bounded(() => w.session.rpc.model.getCurrent()));
          if (usage.some(u => u.reasoningEffort !== undefined && u.reasoningEffort !== reasoningEffort))
            throw fail("CAPTAIN_CONFIGURATION", "Native SDK usage reports a different reasoning effort; no fallback is permitted.");
        }
        timing.enter("finalize");
        exposedTools = callbackTools.map(t => t.name).sort();
        if (liveRefresh) {
          metadataToolNames = (await bounded(() => w.session.rpc.tools.getCurrentMetadata())).tools?.map(t => t.name).sort();
          const known = new Set([...knownTools, ...exposedTools]);
          if (!metadataToolNames || exposedTools.some(name => !metadataToolNames.includes(name)) ||
              metadataToolNames.some(name => !known.has(name)))
            throw Object.assign(fail("CAPTAIN_CONFIGURATION", "Native SDK tool exposure differs after the phase refresh."),
              { actualTools: metadataToolNames, expectedTools: exposedTools });
        }
        // Native metadata is optional telemetry, never admission or tool authority.
        try { nativeInfo = (await bounded(() => w.session.rpc.metadata.contextInfo({
          promptTokenLimit: 0, outputTokenLimit: 0 }))).contextInfo; } catch (error) { if (activeSignal.aborted) throw error; }
        if (w.effectivePrompt === undefined) {
          const page = await bounded(() => w.session.rpc.eventLog.read({
            direction: "backward", max: 1, types: ["system.message"], includeEphemeral: false }));
          w.effectivePrompt = page.events.filter(e => e.type === "system.message" && e.data.role === "system").at(-1)?.data.content;
        }
        if (w.effectivePrompt !== undefined && w.effectivePrompt !== persona)
          throw fail("CAPTAIN_CONFIGURATION", "Effective native system prompt differs from the configured replacement persona.");
        w.saved.briefed = true;
        w.saved.contract = { systemMessageMode: "replace", configuredPromptHash: promptHash,
          effectivePromptHash: w.effectivePrompt === undefined ? null : digest(w.effectivePrompt),
          exposedTools, nativeModel: model, reasoningEffort: { ...effort }, toolInventorySource: "Acknowledged complete callback configuration/replacement",
          infiniteSessions: { enabled: true, backgroundCompactionThreshold: .8, bufferExhaustionThreshold: .95 } };
        const metadata = { protocol: "sdk", provider: "copilot-sdk", model, promptHash, personaHash,
          sessionId: w.saved.sessionId, receiverId: w.saved.receiverId, namespace, confirmed: true, runtime: w.runtime,
          contract: w.saved.contract, publicBriefingSent: false, compactionAvailable: true,
          reasoningEffort: { ...effort }, toolCalls: [...bridge.calls], metadataToolNames, context: w.store.stats(), nativeContext: nativeInfo, usage };
        w.saved.reasoningEffort = { ...effort };
        w.saved.lastInvocation = metadata; await w.checkpoint();
        metadata.timing = timingSnapshot();
        if (reminder) metadata.completionReminder = true;
        return { text: final?.data?.content || "", metadata };
      } catch (error) {
        error = activeSignal.aborted ? Object.assign(fail("CAPTAIN_ABORTED", "SDK operation cancelled or timed out."),
          { diagnostic: { category: activeSignal.reason?.name === "TimeoutError" ? "timeout" : "cancelled" } }) : sdkError(error);
        stop.abort();
        error.provider = "copilot-sdk";
        error.providerMetadata = { protocol: "sdk", provider: "copilot-sdk", model, namespace, promptHash, personaHash,
          sessionId: warm?.saved?.sessionId ?? null, runtime: warm?.runtime ?? null, context: warm?.store?.stats(),
          reasoningEffort: { ...effort },
          ...(bridge ? { toolCalls: [...bridge.calls] } : {}), usage: [...usage], timing: timingSnapshot(),
          ...(error.actualTools ? { actualTools: error.actualTools, expectedTools: error.expectedTools } : {}) };
        const abortAcknowledged = await abortSession();
        await Promise.allSettled([...inflight]);
        await dispose(error.diagnostic?.reason === "sdk-idle-timeout" || abortAcknowledged === false);
        throw error;
      } finally {
        activeSignal.removeEventListener("abort", abort);
        stop.abort(); unsubscribe?.();
        try {
          await Promise.allSettled([...inflight]); await bridge?.close();
        } finally { finished(); running = undefined; cancel = undefined; }
      }
    },
  });
}
module.exports = { copilotSDK, sessionOptions, installedRuntime, sdkError, SDK_VERSION, RUNTIME_VERSION, nativeToolResult };
