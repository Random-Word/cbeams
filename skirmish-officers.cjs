"use strict";
const path = require("node:path");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const fail = message => Object.assign(new Error(message), { code: "SKIRMISH_OFFICERS_CONFIGURATION" });
function decisionAuth(value) {
  if (value == null || value === "") return "az";
  if (value === "az" || value === "managed-identity") return value;
  throw fail("Set CBEAMS_DECISION1_AUTH to az or managed-identity.");
}
function configuration({ officers, decisionAuthRoot } = {}) {
  if (!officers) return null;
  if (officers !== "decision1+luna" || decisionAuthRoot != null &&
      (typeof decisionAuthRoot !== "string" || !decisionAuthRoot.trim()))
    throw fail("Use officers decision1+luna with a nonblank Decision1 auth root if overriding the active Azure profile.");
  return { mode: officers, decisionModel: "Decision-1", captainModel: "gpt-6-luna",
    persistent: false, captainReasoningEffort: "low", captainInputs: "receiver-decision-aid-v3", decisionInputs: "current-v17",
    captainTimeoutMs: 120000, maxToolCalls: 14, maxConcurrentDecisions: 4 };
}
const testCaptainsDisabled = (env, explicit) => !!process.env.NODE_TEST_CONTEXT &&
  (env.CBEAMS_CAPTAINS === "0" || explicit === true);
async function decisionSettings(env) {
  decisionAuth(env.CBEAMS_DECISION1_AUTH);
  if (env.CBEAMS_DECISION1_ENDPOINT?.trim()) return env;
  const configPath = path.join(env.HOME || require("node:os").homedir(), ".cbeams", "decision1.json");
  let config;
  try { config = JSON.parse(await fs.readFile(configPath, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw fail("Cannot read private Decision-1 config (~/.cbeams/decision1.json).");
  }
  if (!config || Array.isArray(config) || typeof config !== "object" ||
      Object.keys(config).some(key => !["endpoint", "tenant", "authRoot", "auth"].includes(key)) ||
      typeof config.endpoint !== "string" || !config.endpoint.trim() ||
      (config.auth !== undefined && typeof config.auth !== "string") ||
      ["tenant", "authRoot"].some(key => config[key] !== undefined &&
        (typeof config[key] !== "string" || !config[key].trim())))
    throw fail("Private Decision-1 config needs endpoint and optional tenant/authRoot/auth strings.");
  decisionAuth(config.auth);
  return { ...env, CBEAMS_DECISION1_ENDPOINT: config.endpoint,
    CBEAMS_DECISION1_TENANT: env.CBEAMS_DECISION1_TENANT ?? config.tenant,
    CBEAMS_DECISION1_AUTH: env.CBEAMS_DECISION1_AUTH ?? config.auth,
    CBEAMS_DECISION_AUTH_ROOT: env.CBEAMS_DECISION_AUTH_ROOT ?? config.authRoot };
}
function cachedTokens(refresh, now) {
  let cached;
  const pending = new Map();
  return async signal => {
    signal?.throwIfAborted();
    if (cached && now() < cached.refreshAt) return cached.token;
    // Share refreshes only when callers share a cancellation lifetime.
    if (!pending.has(signal)) pending.set(signal, refresh(signal).then(result => {
      cached = result;
      return result.token;
    }).finally(() => pending.delete(signal)));
    return pending.get(signal);
  };
}
function managedIdentityTokens(fetch, now) {
  return cachedTokens(async signal => {
    const timeout = AbortSignal.timeout(10000), combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await fetch("http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https://cognitiveservices.azure.com/",
      { headers: { Metadata: "true" }, signal: combinedSignal });
    if (!response.ok) throw new Error("IMDS token request failed.");
    const { access_token, expires_on } = await response.json();
    const nextToken = typeof access_token === "string" ? access_token.trim() : "";
    if (!nextToken) throw new Error("Empty IMDS token.");
    const hasExpiry = typeof expires_on === "number" || (typeof expires_on === "string" && expires_on.trim());
    const expiresAt = hasExpiry ? Number(expires_on) * 1000 : NaN;
    return { token: nextToken, refreshAt: Number.isFinite(expiresAt) ? expiresAt - 60000 : now() + 300000 };
  }, now);
}
function azCliTokens(exec, tenantArgs, authRoot, now) {
  return cachedTokens(async signal => {
    const { stdout } = await exec("az", ["account", "get-access-token", "--resource", "https://cognitiveservices.azure.com",
      ...tenantArgs, "-o", "json"], { signal, timeout: 30000, ...(authRoot ? { env: { ...process.env,
        AZURE_CONFIG_DIR: path.join(path.resolve(authRoot), "decision-captain-auth") } } : {}) });
    let result;
    try { result = JSON.parse(stdout); }
    catch { result = { accessToken: stdout }; }
    const token = typeof result?.accessToken === "string" ? result.accessToken.trim() : "";
    if (!token) throw fail("Empty token.");
    const { expires_on, expiresOn } = result;
    const hasExpiry = typeof expires_on === "number" || (typeof expires_on === "string" && expires_on.trim());
    let expiresAt = hasExpiry ? Number(expires_on) * 1000 : NaN;
    if (!Number.isFinite(expiresAt)) expiresAt = Date.parse(expiresOn);
    return { token, refreshAt: Number.isFinite(expiresAt) ? expiresAt - 60000 : now() + 300000 };
  }, now);
}
function metricWriter(logDir) {
  let queue = Promise.resolve(), bytes, omitted = 0, failed = false, reasoningEffort = null;
  const file = path.join(logDir, "officer-provider-metrics.jsonl"), limit = 16 * 1024 * 1024;
  const publish = phase => require("./durable-store.cjs").atomicJSON(path.join(logDir, "officer-provider-metrics-status.json"),
    { publication: failed ? "failed" : omitted ? "capacity-reached" : phase,
      bytes: bytes ?? null, limitBytes: limit, omitted, reasoningEffort });
  const write = row => {
    const task = queue.then(async () => {
      await fs.mkdir(logDir, { recursive: true, mode: 0o700 });
      bytes ??= await fs.stat(file).then(s => s.size, e => { if (e.code !== "ENOENT") throw e; return 0; });
      const line = JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n", size = Buffer.byteLength(line);
      if (size > 8192 || bytes + size > limit) { omitted++; await publish("recording"); return; }
      await fs.appendFile(file, line, { mode: 0o600 }); bytes += size;
      if (row.reasoningEffort) reasoningEffort = row.reasoningEffort;
      await publish("recording");
    }).catch(() => { failed = true; });
    queue = task;
    return task;
  };
  write.close = async () => {
    await queue;
    await fs.mkdir(logDir, { recursive: true, mode: 0o700 });
    await publish("complete");
  };
  return write;
}
// Operator-only captain breakdown for the bounded metrics row (8 KiB per line).
function captainTiming(timing) {
  if (!timing || typeof timing !== "object") return {};
  const row = { timing };
  return Buffer.byteLength(JSON.stringify(row)) <= 6144 ? row :
    { timing: { ...timing, model: timing.model?.slice(0, 4), truncated: true } };
}
function compose(env = process.env, factories = {}, { logDir, defaultHost = false } = {}) {
  const config = configuration({ officers: env.CBEAMS_OFFICERS, decisionAuthRoot: env.CBEAMS_DECISION_AUTH_ROOT });
  if (!config) return { configuration: null };
  const auth = decisionAuth(env.CBEAMS_DECISION1_AUTH);
  if (typeof env.CBEAMS_DECISION1_ENDPOINT !== "string" || !env.CBEAMS_DECISION1_ENDPOINT.trim())
    throw fail("Set CBEAMS_DECISION1_ENDPOINT to the Decision1 endpoint URL when using officers decision1+luna.");
  const now = factories.now || Date.now;
  const exec = factories.exec || promisify(require("node:child_process").execFile);
  const tenantArgs = env.CBEAMS_DECISION1_TENANT ? ["--tenant", env.CBEAMS_DECISION1_TENANT] : [];
  const token = auth === "managed-identity" ? managedIdentityTokens(factories.fetch || globalThis.fetch, now) :
    azCliTokens(exec, tenantArgs, env.CBEAMS_DECISION_AUTH_ROOT, now);
  const decision = (factories.decision1 || require("./officer-providers.cjs").decision1)({
    endpoint: env.CBEAMS_DECISION1_ENDPOINT,
    model: config.decisionModel,
    limiter: (factories.requestLimiter || require("./captain-transport.cjs").requestLimiter)({ requestsPerMinute: 600 }),
    async headers({ signal }) {
      try {
        return { Authorization: "Bearer " + await token(signal) };
      } catch {
        throw Object.assign(new Error("Decision1 authentication is unavailable."), { code: "CAPTAIN_AUTHENTICATION", provider: "decision1" });
      }
    },
  });
  const createConversation = factories.copilotSDK || require("./officer-sdk.cjs").copilotSDK;
  const conversationOptions = {
    model: config.captainModel, reasoningEffort: config.captainReasoningEffort, agentFile: path.join(__dirname, ".github/agents/cbeams-captain.md"),
    namespace: "ship", operationTimeoutMs: config.captainTimeoutMs, maxToolCalls: config.maxToolCalls,
    async environment({ signal }) {
      const envToken = typeof env.COPILOT_GITHUB_TOKEN === "string" ? env.COPILOT_GITHUB_TOKEN.trim() : "";
      if (envToken) return { COPILOT_GITHUB_TOKEN: envToken };
      try {
        const token = (await exec("gh", ["auth", "token", "--hostname", "github.com"], { signal, timeout: 30000 })).stdout.trim();
        if (!token) throw fail("Empty token.");
        return { COPILOT_GITHUB_TOKEN: token };
      } catch {
        throw Object.assign(new Error("Captain authentication is unavailable."), { code: "CAPTAIN_AUTHENTICATION", provider: "copilot-sdk" });
      }
    },
  };
  const scope = defaultHost ? path.resolve(logDir) : undefined;
  const hash = id => require("node:crypto").createHash("sha256").update(id).digest("hex");
  const providers = new Map();
  let reviewProvider;
  const conversation = scope ? {
    id: `sdk-scoped:${config.captainModel}`, version: "1", persistent: true,
    async run(input, context) {
      if (context?.watchReview || context?.planningCompilation)
        return (reviewProvider ||= createConversation(conversationOptions)).run(input, context);
      if (!providers.has(input.receiverId)) providers.set(input.receiverId, createConversation({ ...conversationOptions,
        sessionDirectory: path.join(scope, "captains", hash(input.receiverId)) }));
      return providers.get(input.receiverId).run(input, context);
    },
    async close() {
      const closed = await Promise.allSettled([...providers.values(), ...(reviewProvider ? [reviewProvider] : [])]
        .map(provider => provider.close?.()));
      providers.clear();
      const failure = closed.find(result => result.status === "rejected");
      if (failure) throw failure.reason;
    },
  } : createConversation(conversationOptions);
  if (scope) config.persistent = true;
  const metrics = factories.metrics || (logDir && (!defaultHost || require("./dev-flags.cjs").devFlags.metrics) ?
    metricWriter(logDir) : null);
  const diagnostic = error => ({ code: typeof error.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "UNEXPECTED_FAILURE",
    ...(Number.isInteger(error.httpStatus) ? { httpStatus: error.httpStatus } : {}),
    inputBytes: Number.isSafeInteger(error.inputBytes) ? error.inputBytes : null,
    limitBytes: Number.isSafeInteger(error.limitBytes) ? error.limitBytes : null });
  const strategy = (factories.officers || require("./officer-policy.cjs").officers)({
    precompute: config.captainInputs === "receiver-decision-aid-v3",
    decisionPrecompute: config.decisionInputs === "receiver-decision-aid-v3",
    ...(scope ? { conversationScope: `host:${hash(scope)}`, scopedHost: true } : {}),
    decision: { ...decision, localStub: false, ...(metrics ? { async choose(input, context) {
      const start = performance.now(), identity = { provider: decision.id, shipId: input.state.own?.id, time: input.state.time };
      try {
        const result = await decision.choose(input, context);
        await metrics({ ...identity, questions: Object.keys(input.questions).slice(0, 16),
          answers: Object.fromEntries(Object.entries(result).slice(0, 16).map(([k, v]) => [k, { choice: v.choice }])),
          inputBytes: null, compaction: input.state.contextCompaction?.level || null, elapsedMs: performance.now() - start });
        return result;
      } catch (error) {
        await metrics({ ...identity, ...diagnostic(error), elapsedMs: performance.now() - start });
        throw error;
      }
    } } : {}) },
    conversation: { ...conversation, ...(metrics ? { async run(input, context) {
      const start = performance.now(), identity = { provider: conversation.id, receiverId: input.receiverId,
        purpose: context?.watchReview ? "post-watch-review" : context?.planningCompilation ? "planning-compile" : "captain-wake" };
      try {
        const result = await conversation.run(input, context);
        await metrics({ ...identity, model: config.captainModel,
          reasoningEffort: result?.metadata?.reasoningEffort ?? { requested: config.captainReasoningEffort, effective: null },
          sessionId: typeof result?.metadata?.sessionId === "string" ? result.metadata.sessionId.slice(0, 160) : null,
          elapsedMs: performance.now() - start, ...captainTiming(result?.metadata?.timing) });
        return result;
      } catch (error) {
        const timing = captainTiming(error.providerMetadata?.timing);
        await metrics({ ...identity, ...diagnostic(error),
          reasoningEffort: error.providerMetadata?.reasoningEffort ?? { requested: config.captainReasoningEffort, effective: null },
          ...(timing.timing ? { phase: timing.timing.phase } : {}), elapsedMs: performance.now() - start, ...timing });
        throw error;
      }
    } } : {}) },
  });
  // Bounded concurrent captain wakes per review: urgent/damaged hulls first; each budget starts at admission.
  const composed = { ...strategy, maxConcurrentDecisions: config.maxConcurrentDecisions, async close() { try { await strategy.close?.(); } finally { await metrics?.close?.(); } } };
  return { configuration: config, captainStrategy: composed, captainTimeoutMs: config.captainTimeoutMs };
}
function composePatternCaptains(dir, logDir, { createProvider,
  environment = require("./system-acp-player.cjs").playerEnvironment, defaultHost = false } = {}) {
  if (!process.env.NODE_TEST_CONTEXT || typeof createProvider !== "function")
    throw fail("Local structured watches require an explicit mocked captain provider in a test.");
  const { createHash } = require("node:crypto");
  const hash = value => createHash("sha256").update(value).digest("hex");
  const model = "gpt-6-luna", captainTimeoutMs = 120000, providers = new Map();
  const options = { model, reasoningEffort: "low", agentFile: path.join(__dirname, ".github/agents/cbeams-captain.md"),
    namespace: "ship", operationTimeoutMs: captainTimeoutMs, maxToolCalls: 14, environment };
  let reviewProvider;
  const metrics = defaultHost && !require("./dev-flags.cjs").devFlags.metrics ? null : metricWriter(logDir);
  const sessions = defaultHost ? dir : path.join(dir, "captains");
  const scope = `skirmish:${hash(path.resolve(dir))}`;
  const conversation = { id: `pattern-captains:sdk:${model}`, version: "1", persistent: true,
    async run(input, context) {
      const { receiverId } = input;
      // Aborting a review starts provider cleanup; it must never hold the live receiver session's lock.
      if (context?.watchReview) return (reviewProvider ||= createProvider(options)).run(input, context);
      if (!providers.has(receiverId)) providers.set(receiverId, createProvider({ ...options,
        sessionDirectory: path.join(sessions, hash(receiverId)) }));
      if (!metrics) return providers.get(receiverId).run(input, context);
      const start = performance.now();
      try {
        const result = await providers.get(receiverId).run(input, context);
        await metrics({ receiverId, model, tools: result.metadata?.toolCalls, elapsedMs: performance.now() - start });
        return result;
      } catch (error) {
        await metrics({ receiverId, model, code: error.code, tools: error.providerMetadata?.toolCalls,
          elapsedMs: performance.now() - start });
        throw error;
      }
    },
    async close() {
      const closed = await Promise.allSettled([...providers.values(), ...(reviewProvider ? [reviewProvider] : [])]
        .map(provider => provider.close()));
      providers.clear();
      await metrics?.close();
      const failure = closed.find(result => result.status === "rejected");
      if (failure) throw failure.reason;
    } };
  // Structured watches use the existing captain lane. No extra inference service evaluates text predicates.
  const decision = { id: "local-structured-watches", localStub: true, version: "1", prepare: () => ({}),
    async choose({ questions }) {
      if (Object.keys(questions).some(key => /^wake-\d+$/.test(key)))
        throw Object.assign(new Error("This experiment has no text-watch evaluator. Use a structured wake condition."),
          { code: "CAPTAIN_CONFIGURATION" });
      return Object.fromEntries(Object.entries(questions).map(([axis, question]) =>
        [axis, { choice: Object.hasOwn(question.options, "captain") ? "captain" : "continue" }]));
    } };
  const strategy = require("./officer-policy.cjs").officers({ decision, conversation, conversationScope: scope,
    scopedHost: defaultHost });
  return { configuration: { mode: defaultHost ? "default-sdk" : "pattern-sdk", captainModel: model, persistent: true },
    captainStrategy: { ...strategy, maxConcurrentDecisions: defaultHost ? 4 : 2 }, captainTimeoutMs };
}
async function composeDefaultCaptains({ env = process.env, logDir = path.join(__dirname, "match-logs"), factories = {} }) {
  if (testCaptainsDisabled(env)) return { configuration: null };
  let settings;
  try { settings = await decisionSettings(env); }
  catch (error) { return { configuration: null, reason: error.message }; }
  if (!settings) return { configuration: null, reason: "Decision-1 not configured; set CBEAMS_DECISION1_ENDPOINT or ~/.cbeams/decision1.json. JS captains remain active." };
  try { await (factories.installedRuntime || require("./officer-sdk.cjs").installedRuntime)(); }
  catch { return { configuration: null, reason: "Copilot SDK runtime unavailable" }; }
  try { return compose({ ...settings, CBEAMS_OFFICERS: "decision1+luna" }, factories, { logDir, defaultHost: true }); }
  catch { return { configuration: null, reason: "Invalid Decision-1 or Luna provider configuration. JS captains remain active." }; }
}
module.exports = { configuration, compose, composePatternCaptains, composeDefaultCaptains, testCaptainsDisabled, metricWriter };
