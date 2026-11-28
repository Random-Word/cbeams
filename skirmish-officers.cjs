"use strict";
const path = require("node:path");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const fail = message => Object.assign(new Error(message), { code: "SKIRMISH_OFFICERS_CONFIGURATION" });
function configuration({ officers, decisionAuthRoot } = {}, { CBEAMS_DECISION1_ENDPOINT: endpoint } = process.env) {
  if (!officers) return null;
  if (officers !== "decision1+luna" || typeof decisionAuthRoot !== "string" || !decisionAuthRoot.trim())
    throw fail("Use officers decision1+luna with a Decision1 auth root.");
  if (typeof endpoint !== "string" || !endpoint.trim())
    throw fail("Set CBEAMS_DECISION1_ENDPOINT to the Decision1 endpoint URL when using officers decision1+luna.");
  return { mode: officers, decisionModel: "Decision-1", captainModel: "gpt-6-luna",
    persistent: false, captainReasoningEffort: "low", captainInputs: "receiver-decision-aid-v3", decisionInputs: "current-v17",
    captainTimeoutMs: 120000, maxToolCalls: 14, maxConcurrentDecisions: 4 };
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
function compose(env = process.env, factories = {}, { logDir } = {}) {
  const config = configuration({ officers: env.CBEAMS_OFFICERS, decisionAuthRoot: env.CBEAMS_DECISION_AUTH_ROOT }, env);
  if (!config) return { configuration: null };
  const exec = factories.exec || promisify(require("node:child_process").execFile);
  const tenantArgs = env.CBEAMS_DECISION1_TENANT ? ["--tenant", env.CBEAMS_DECISION1_TENANT] : [];
  const decision = (factories.decision1 || require("./officer-providers.cjs").decision1)({
    endpoint: env.CBEAMS_DECISION1_ENDPOINT,
    model: config.decisionModel,
    limiter: (factories.requestLimiter || require("./captain-transport.cjs").requestLimiter)({ requestsPerMinute: 60 }),
    async headers({ signal }) {
      try {
        const result = await exec("az", ["account", "get-access-token", "--resource", "https://cognitiveservices.azure.com",
          ...tenantArgs, "--query", "accessToken", "-o", "tsv"],
        { signal, timeout: 30000, env: { ...process.env,
          AZURE_CONFIG_DIR: path.join(path.resolve(env.CBEAMS_DECISION_AUTH_ROOT), "decision-captain-auth") } });
        if (!result.stdout.trim()) throw fail("Empty token.");
        return { Authorization: "Bearer " + result.stdout.trim() };
      } catch {
        throw Object.assign(new Error("Decision1 authentication is unavailable."), { code: "CAPTAIN_AUTHENTICATION", provider: "decision1" });
      }
    },
  });
  const conversation = (factories.copilotSDK || require("./officer-sdk.cjs").copilotSDK)({
    model: config.captainModel, reasoningEffort: config.captainReasoningEffort, agentFile: path.join(__dirname, ".github/agents/cbeams-captain.md"),
    namespace: "ship", operationTimeoutMs: config.captainTimeoutMs, maxToolCalls: config.maxToolCalls,
    async environment({ signal }) {
      try {
        const token = (await exec("gh", ["auth", "token", "--hostname", "github.com"], { signal, timeout: 30000 })).stdout.trim();
        if (!token) throw fail("Empty token.");
        return { COPILOT_GITHUB_TOKEN: token };
      } catch {
        throw Object.assign(new Error("Captain authentication is unavailable."), { code: "CAPTAIN_AUTHENTICATION", provider: "copilot-sdk" });
      }
    },
  });
  const metrics = factories.metrics || (logDir ? metricWriter(logDir) : async () => {});
  const diagnostic = error => ({ code: typeof error.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "UNEXPECTED_FAILURE",
    ...(Number.isInteger(error.httpStatus) ? { httpStatus: error.httpStatus } : {}),
    inputBytes: Number.isSafeInteger(error.inputBytes) ? error.inputBytes : null,
    limitBytes: Number.isSafeInteger(error.limitBytes) ? error.limitBytes : null });
  const strategy = (factories.officers || require("./officer-policy.cjs").officers)({
    precompute: config.captainInputs === "receiver-decision-aid-v3",
    decisionPrecompute: config.decisionInputs === "receiver-decision-aid-v3",
    decision: { ...decision, async choose(input, context) {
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
    } },
    conversation: { ...conversation, async run(input, context) {
      const start = performance.now(), identity = { provider: conversation.id, receiverId: input.receiverId,
        purpose: context?.planningCompilation ? "planning-compile" : "captain-wake" };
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
    } },
  });
  // Bounded concurrent captain wakes per review: urgent/damaged hulls first; each budget starts at admission.
  const composed = { ...strategy, maxConcurrentDecisions: config.maxConcurrentDecisions, async close() { try { await strategy.close?.(); } finally { await metrics.close?.(); } } };
  return { configuration: config, captainStrategy: composed, captainTimeoutMs: config.captainTimeoutMs };
}
function composePatternCaptains(dir, logDir, { createProvider = require("./officer-sdk.cjs").copilotSDK,
  environment = require("./system-acp-player.cjs").playerEnvironment, defaultHost = false } = {}) {
  const { createHash } = require("node:crypto");
  const hash = value => createHash("sha256").update(value).digest("hex");
  const model = "gpt-6-luna", captainTimeoutMs = 120000, providers = new Map();
  const metrics = defaultHost && !require("./dev-flags.cjs").devFlags.metrics ? null : metricWriter(logDir);
  const sessions = defaultHost ? dir : path.join(dir, "captains");
  const scope = `skirmish:${hash(path.resolve(dir))}`;
  const conversation = { id: `pattern-captains:sdk:${model}`, version: "1", persistent: true,
    async run(input, context) {
      const { receiverId } = input;
      if (!providers.has(receiverId)) providers.set(receiverId, createProvider({ model, reasoningEffort: "low",
        agentFile: path.join(__dirname, ".github/agents/cbeams-captain.md"), namespace: "ship",
        sessionDirectory: path.join(sessions, hash(receiverId)), operationTimeoutMs: captainTimeoutMs,
        maxToolCalls: 14, environment }));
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
      const closed = await Promise.allSettled([...providers.values()].map(provider => provider.close()));
      providers.clear();
      await metrics?.close();
      const failure = closed.find(result => result.status === "rejected");
      if (failure) throw failure.reason;
    } };
  // Structured watches use the existing captain lane. No extra inference service evaluates text predicates.
  const decision = { id: "local-structured-watches", version: "1", prepare: () => ({}),
    async choose({ questions }) {
      if (Object.keys(questions).some(key => key !== "action"))
        throw Object.assign(new Error("This experiment has no text-watch evaluator. Use a structured wake condition."),
          { code: "CAPTAIN_CONFIGURATION" });
      return { action: { choice: Object.hasOwn(questions.action.options, "captain") ? "captain" : "continue" } };
    } };
  const strategy = require("./officer-policy.cjs").officers({ decision, conversation, conversationScope: scope,
    scopedHost: defaultHost });
  return { configuration: { mode: defaultHost ? "default-sdk" : "pattern-sdk", captainModel: model, persistent: true },
    captainStrategy: { ...strategy, maxConcurrentDecisions: defaultHost ? 4 : 2 }, captainTimeoutMs };
}
async function composeDefaultCaptains({ env = process.env, logDir }) {
  if (env.CBEAMS_CAPTAINS === "0") return { configuration: null };
  if (env.CBEAMS_OFFICERS === "decision1+luna" && env.CBEAMS_DECISION1_ENDPOINT?.trim() && env.CBEAMS_DECISION_AUTH_ROOT?.trim())
    return compose(env, {}, { logDir });
  const { installedRuntime } = require("./officer-sdk.cjs");
  try { await installedRuntime(); }
  catch { return { configuration: null, reason: "Copilot SDK runtime unavailable" }; }
  const { playerEnvironment } = require("./system-acp-player.cjs");
  const environment = options => playerEnvironment({ ...options, env });
  try { await environment(); }
  catch { return { configuration: null, reason: "Copilot credentials unavailable" }; }
  return composePatternCaptains(path.join(logDir, "captains"), logDir, { environment, defaultHost: true });
}
module.exports = { configuration, compose, composePatternCaptains, composeDefaultCaptains, metricWriter };
