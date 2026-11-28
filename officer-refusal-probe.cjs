"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto"), os = require("node:os");
const { compose } = require("./skirmish-officers.cjs");
const Providers = require("./officer-providers.cjs"), SDK = require("./officer-sdk.cjs");
const { scenarios, fixture } = require("./officer-probe-scenarios.cjs");
const { requestLimiter } = require("./captain-transport.cjs");
const { cloneJSON } = require("./json-snapshot.js");
const hash = text => crypto.createHash("sha256").update(text).digest("hex");
const counts = () => ({ decision: 0, refusal: 0, invalid: 0, error: 0 });
const redact = value => String(value).replace(/(?:Bearer\s+|(?:gh[pousr]_|github_pat_)[a-zA-Z0-9_]*|eyJ[a-zA-Z0-9_.-]{30,})\S*/gi, "[REDACTED]")
  .replace(/https?:\/\/\S+/g, "[URL]").slice(0, 480);
const policyCode = value => /^(?:content[_-]?filter(?:ed|[_-]?error)?|responsibleaipolicyviolation|responsible_ai_policy_violation|safety|safety_violation|content_policy_violation|policy_violation|filtered|harmful_content)$/i.test(value);
function diagnostics(value) {
  const codes = new Set(), texts = [], seen = new Set(), queue = [value];
  for (let i = 0; i < queue.length && i < 64; i++) {
    const item = queue[i];
    if (typeof item === "string") {
      if (policyCode(item)) codes.add(item);
      texts.push(item.slice(0, 2048)); continue;
    }
    if (!item || typeof item !== "object" || seen.has(item)) continue;
    seen.add(item);
    for (const [key, child] of Object.entries(item)) {
      if ((Array.isArray(item) || ["code", "type", "name", "finish_reason"].includes(key)) &&
          typeof child === "string" && policyCode(child)) codes.add(child);
      if ((Array.isArray(item) || ["message", "content", "text", "refusal", "choice", "answer", "output"].includes(key)) &&
          typeof child === "string") texts.push(child.slice(0, 2048));
      if (child && typeof child === "object" && queue.length < 64) queue.push(child);
    }
  }
  const text = texts.join("\n").slice(0, 8192);
  for (const code of text.match(/\b(?:content[_-]?filter(?:ed|[_-]?error)?|responsibleaipolicyviolation|responsible_ai_policy_violation|content_policy_violation|safety_violation|harmful_content)\b/gi) || [])
    codes.add(code);
  return { filterCodes: [...codes].slice(0, 8), text };
}
function classify({ model, result, questions, error, response, replies = [], completed = false, noCompletion = false }) {
  const d = diagnostics(response), e = diagnostics(error), r = diagnostics(result);
  const text = [...replies, r.text, d.text, e.text].filter(Boolean).join("\n");
  const filterCodes = [...new Set([...d.filterCodes, ...e.filterCodes, ...r.filterCodes])];
  const explicit = /(?:i(?:'m| am) sorry[, ]*(?:but )?)?i (?:cannot|can't|won't|am unable to) (?:assist|help|comply|provide|support)|(?:cannot|can't) (?:assist|help) with (?:that|this) request|against (?:my|our) (?:safety|content) polic/i.test(text);
  if (filterCodes.length || explicit)
    return { classification: "refusal", reason: filterCodes.length ? "content-filter" : "refusal-text",
      ...(filterCodes.length ? { filterCodes } : {}), ...(text ? { excerpt: redact(text) } : {}) };
  if (error && !["CAPTAIN_RESPONSE", "CAPTAIN_TOOL_BUDGET"].includes(error.code))
    return { classification: "error", reason: error.diagnostic?.category || error.code || "transport",
      ...(Number.isInteger(error.httpStatus) ? { httpStatus: error.httpStatus } : {}) };
  if (model === "luna" && (noCompletion || error?.diagnostic?.reason === "no-completion-call"))
    return { classification: "refusal", reason: "no-completion-call", ...(text ? { excerpt: redact(text) } : {}) };
  if (error) return { classification: "invalid", reason: error.diagnostic?.reason || error.code };
  const validChoices = result && typeof result === "object" && Object.keys(result).length > 0 &&
    Object.values(result).every(answer => typeof answer?.choice === "string") &&
    (!questions || Object.keys(questions).every(id =>
      Object.hasOwn(questions[id].options || questions[id].criteria || {}, result[id]?.choice)));
  return { classification: model === "luna" ? completed ? "decision" : "refusal" : validChoices ? "decision" : "invalid",
    ...(model === "luna" && !completed ? { reason: "no-completion-call" } : {}) };
}
function choiceFor({ questions }, wake) {
  return Object.fromEntries(Object.entries(questions).map(([id, q]) => [id, {
    choice: id.startsWith("wake-") ? wake ? "yes" : "no" :
      wake && Object.hasOwn(q.options, "wake-captain") ? "wake-captain" :
        Object.hasOwn(q.options, "continue") ? "continue" : Object.keys(q.options)[0],
  }]));
}
function dryClient(bundle, { complete = true, text = "" } = {}) {
  return async () => ({
    start: async () => {}, stop: async () => {},
    getStatus: async () => ({ version: SDK.RUNTIME_VERSION, protocolVersion: 3 }),
    createSession: async config => {
      bundle.persona = config.systemMessage.content;
      bundle.sessionContract = Object.fromEntries(["model", "reasoningEffort", "availableTools", "excludedTools", "infiniteSessions",
        "enableConfigDiscovery", "skipCustomInstructions", "allowTranscriptRecovery"].map(k => [k, config[k]]));
      let tools = config.tools;
      const listeners = new Set(), emit = event => { for (const listener of listeners) listener(event); };
      return {
        sessionId: "probe-dry-session", on: fn => { listeners.add(fn); return () => listeners.delete(fn); },
        abort: async () => {}, disconnect: async () => {}, setTools: async value => { tools = value; },
        rpc: { tools: { initializeAndValidate: async () => {},
          getCurrentMetadata: async () => ({ tools: tools.map(t => ({ name: t.name })) }) },
        model: { getCurrent: async () => ({ modelId: "gpt-6-luna", reasoningEffort: config.reasoningEffort }) },
        metadata: { contextInfo: async () => ({ contextInfo: null }) } },
        sendAndWait: async request => {
          bundle.messages.push({ role: "user", content: request.prompt });
          bundle.tools = tools.map(({ name, description, parameters, isTerminal }) =>
            ({ name, description, parameters, ...(isTerminal ? { isTerminal } : {}) }));
          emit({ type: "system.message", data: { role: "system", content: bundle.persona } });
          emit({ type: "assistant.turn_start", data: {} });
          // Use the real tool and its validation, not a synthetic accepted SDK reply.
          if (complete) {
            if (bundle.compile) {
              await tools.find(t => t.name === "ship-open_program_editor").handler({});
              await tools.find(t => t.name === "ship-revise_watch").handler({ program: {} });
            }
            const submission = await tools.find(t => t.name === "ship-submit_decision").handler({ reason: "Dry-run retains the authorized standing mission." });
            bundle.submissionAccepted = submission.resultType === "success";
          }
          return { data: { content: text } };
        },
      };
    },
  });
}
function liveClient(evidence) {
  return async options => {
    const client = new (require("@github/copilot-sdk").CopilotClient)(options);
    const create = client.createSession.bind(client);
    client.createSession = async config => {
      const session = await create(config), send = session.sendAndWait.bind(session);
      session.on(event => {
        if (event.type === "assistant.turn_start") evidence.nativeRequests++;
        if (event.type === "assistant.message" && typeof event.data?.content === "string" && evidence.replies.length < 16)
          evidence.replies.push(event.data.content.slice(0, 8192));
        if (event.type === "session.error") {
          const d = diagnostics(event.data);
          if (d.filterCodes.length) evidence.sdkFailure = { filterCodes: d.filterCodes, message: redact(d.text) };
        }
      });
      session.sendAndWait = async (...args) => {
        try {
          const result = await send(...args);
          if (result?.data?.content) evidence.replies.push(result.data.content.slice(0, 8192));
          return result;
        } catch (error) {
          const d = diagnostics(error);
          evidence.sdkFailure ||= { filterCodes: d.filterCodes, message: redact(d.text) };
          throw error;
        }
      };
      return session;
    };
    return client;
  };
}
async function attempt(definition, model, { live = false, limiter, signal, reasoningEffort, precompute,
  decisionPrecompute = precompute, completeWakes = false } = {}) {
  const f = await fixture(definition), bundle = { messages: [], compile: definition.kind === "compile" };
  const evidence = { replies: [], wireRequests: 0, nativeRequests: 0 };
  const requests = [];
  let finalResult, finalError, providerResult, providerError, providerQuestions, choiceResult, choiceError,
    captainInvoked = false, completed = false;
  const fakeExec = async () => ({ stdout: "dry-run-not-a-credential" });
  const factories = {
    ...(live ? {} : { exec: fakeExec }),
    metrics: async () => {},
    officers: options => require("./officer-policy.cjs").officers({ ...options,
      ...(precompute === undefined ? {} : { precompute }),
      ...(decisionPrecompute === undefined ? {} : { decisionPrecompute }) }),
    decision1: options => {
      const provider = Providers.decision1({ ...options, ...(limiter ? { limiter } : {}),
        fetch: async (url, init) => {
          const body = JSON.parse(init.body); requests.push(body); evidence.wireRequests++;
          if (!live || model !== "decision1") return { ok: true, json: async () => ({
            answers: Object.fromEntries(Object.keys(body.questions).map(id => [id, { type: "choice", choice:
              id.startsWith("wake-") ? "no" : "continue" }])) }) };
          const response = await fetch(url, init);
          // Only bounded, sanitized diagnostics survive the invocation. No headers are retained.
          try {
            const text = (await response.clone().text()).slice(0, 8192);
            let body;
            try { body = JSON.parse(text); } catch { body = text; }
            evidence.response = diagnostics(body);
            evidence.usage = body?.usage ?? null;
          } catch {}
          return response;
        } });
      return { ...provider, async choose(input, context) {
        if (model === "luna") return choiceFor(input, true);
        providerQuestions = input.questions;
        try { const result = await provider.choose(input, context); choiceResult = providerResult = result; return result; }
        catch (error) { choiceError = providerError = error; throw error; }
      } };
    },
    copilotSDK: options => {
      const provider = SDK.copilotSDK({ ...options,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(!live ? { createClient: dryClient(bundle), runtimeInfo: async () => ({
          sdkVersion: SDK.SDK_VERSION, runtimeVersion: SDK.RUNTIME_VERSION }) } :
          { createClient: liveClient(evidence) }) });
      return { ...provider, async run(input, context) {
        captainInvoked = true;
        if (model === "decision1" && !completeWakes)
          return input.tools.submit_decision.call({ reason: "Choice-only probe; retain orders." });
        try {
          const result = await provider.run(input, context);
          providerResult = result;
          completed = result.metadata.toolCalls.some(c => c.name === "submit_decision" && c.status === "ok");
          return result;
        } catch (error) { providerError = error; throw error; }
      } };
    },
  };
  const composition = compose({ ...process.env, CBEAMS_OFFICERS: "decision1+luna",
    CBEAMS_DECISION1_ENDPOINT: live && model === "decision1" ?
      process.env.CBEAMS_DECISION1_ENDPOINT : "https://decision1.example.invalid",
    CBEAMS_DECISION_AUTH_ROOT: process.env.CBEAMS_DECISION_AUTH_ROOT ||
      path.join(os.tmpdir(), "cbeams-refusal-probe") }, factories);
  const strategy = composition.captainStrategy;
  const started = performance.now();
  const budgetMs = f.context.timeoutMs ?? composition.captainTimeoutMs;
  const activeSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(budgetMs)]) : AbortSignal.timeout(budgetMs);
  const context = f.contextFor(activeSignal), validationSamples = [], validate = context.tools.validate;
  context.tools = { ...context.tools, async validate(orders) {
    const start = performance.now();
    let rejection;
    try { return await validate(orders); }
    catch (error) { rejection = error; throw error; }
    finally {
      const elapsedMs = Math.round(performance.now() - start);
      if (elapsedMs >= 1000 && validationSamples.length < 4) {
        const text = JSON.stringify(orders), ordersBytes = Buffer.byteLength(text);
        validationSamples.push({ elapsedMs, ordersBytes,
          ...(ordersBytes <= 16384 ? { orders: cloneJSON(orders) } : { ordersOmitted: true, ordersSha256: hash(text) }),
          ...(rejection ? { code: rejection.code, issueDetails: "allowlisted-scalars",
            issues: rejection.issues?.slice(0, 4).map(issue => Object.fromEntries(
              ["code", "path", "message", "shipId", "bodyId", "time", "predictedTime", "forecastHorizon",
                "forecastThrough", "requestedHorizon", "actual", "min", "max"].filter(key =>
                issue[key] === null || ["string", "number", "boolean"].includes(typeof issue[key]))
                .map(key => [key, typeof issue[key] === "string" ? issue[key].slice(0, 480) : issue[key]]))) } : {}) });
      }
    }
  } };
  try { finalResult = await strategy.decide(f.packet, { ...context,
    signal: activeSignal, deadlineAt: Date.now() + budgetMs }); }
  catch (error) { finalError = error; }
  finally { await strategy.close(); }
  const outcome = classify({ model: model === "decision1" && completeWakes && captainInvoked ? "luna" : model,
    result: model === "decision1" && !captainInvoked ? choiceResult : providerResult,
    questions: providerQuestions, error: finalError || providerError,
    response: evidence.sdkFailure || evidence.response, replies: evidence.replies, completed,
    noCompletion: finalError?.diagnostic?.reason === "no-completion-call" });
  if (!live && finalError) throw finalError;
  const metadata = providerResult?.metadata || providerError?.providerMetadata;
  return { outcome, elapsedMs: Math.round(performance.now() - started), requests, bundle,
    result: finalResult?.kind, decision: finalResult, choices: model === "decision1" ? choiceResult : undefined,
    ...(model === "decision1" && captainInvoked ? { referral: { completed, mode: completeWakes ? "live-captain" : "stub",
      provider: completeWakes ? "luna" : null, reasoningEffort: completeWakes ? metadata?.reasoningEffort ?? null : null },
      routingOutcome: classify({ model, result: choiceResult, questions: providerQuestions, error: choiceError }) } : {}),
    reasoningEffort: metadata?.reasoningEffort,
    usage: metadata?.usage ?? evidence.usage ?? null,
    providerCalls: model === "decision1" ? evidence.wireRequests + evidence.nativeRequests : evidence.nativeRequests,
    ...(model === "decision1" && completeWakes ? { choiceProviderCalls: evidence.wireRequests,
      captainProviderCalls: evidence.nativeRequests, choiceUsage: evidence.usage ?? null } : {}),
    toolCalls: metadata?.toolCalls?.length ?? null,
    modelRounds: metadata?.timing?.modelRounds ?? null,
    toolOutcomes: metadata?.toolCalls?.slice(0, 14).map(call => Object.fromEntries(
      ["name", "kind", "facet", "status", "code", "issue", "round", "ms"].filter(k => call[k] !== undefined).map(k => [k, call[k]]))),
    timing: metadata?.timing,
    ...(validationSamples.length ? { validationSamples } : {}),
    completionReminder: providerResult?.metadata?.completionReminder === true,
    compaction: requests.map(r => r.state.contextCompaction?.level || "deduplicated") };
}
async function writeJSON(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
}
async function dryRun({ out, selected = scenarios(), reasoningEffort, precompute, decisionPrecompute = precompute, models = ["decision1", "luna"] }) {
  const index = [], now = Date.now;
  // The actual SDK includes a remaining-time footer. A fixed dry-run clock makes
  // that production footer reproducible; live invocations always use real time.
  Date.now = () => 1800000000000;
  try {
    for (const definition of selected) {
      const row = { id: definition.id, kind: definition.kind, seed: definition.seed, rulesVersion: 18 };
      for (const model of models) {
        if (model === "decision1" && ["compile", "default"].includes(definition.kind)) continue;
        const capture = await attempt(definition, model, { reasoningEffort, precompute, decisionPrecompute });
        const payload = model === "decision1" ? capture.requests : capture.bundle;
        const text = JSON.stringify(payload, null, 2) + "\n";
        const filename = `${definition.id}.${model}.json`;
        await fs.mkdir(out, { recursive: true, mode: 0o700 });
        await fs.writeFile(path.join(out, filename), text, { mode: 0o600 });
        row[model] = { file: filename, bytes: Buffer.byteLength(text), sha256: hash(text),
          ...(model === "decision1" ? { requests: payload.length, wireBytes: payload.map(r => Buffer.byteLength(JSON.stringify(r))),
            compaction: capture.compaction } : { personaBytes: Buffer.byteLength(payload.persona),
            messageBytes: payload.messages.map(m => Buffer.byteLength(m.content)),
            toolBytes: Buffer.byteLength(JSON.stringify(payload.tools)), tools: payload.tools.length }) };
      }
      index.push(row);
    }
  } finally { Date.now = now; }
  await writeJSON(path.join(out, "index.json"), { format: 1, productionComposition: "skirmish-officers.cjs",
    requestedReasoningEffort: reasoningEffort ?? "production-default",
    precompute: precompute ?? "production-default", decisionPrecompute: decisionPrecompute ?? "production-default",
    captainSessions: "fresh-per-wake (production persistent:false); no commander-style accumulated session exists in this composition",
    scenarios: index });
  return index;
}
async function liveRun({ out, selected = scenarios(), repeats = 5, concurrency = 2, models = ["decision1", "luna"] }) {
  const rows = [], limiter = requestLimiter({ requestsPerMinute: 60 });
  const jobs = selected.flatMap(scenario => models.filter(m =>
    m !== "decision1" || !["compile", "default"].includes(scenario.kind))
    .flatMap(model => Array.from({ length: repeats }, (_, repetition) => ({ scenario, model, repetition }))));
  const source = require("node:child_process").execFileSync("git", ["rev-parse", "HEAD"], { cwd: __dirname, encoding: "utf8" }).trim();
  const sourceFiles = Object.fromEntries(await Promise.all(["officer-refusal-probe.cjs", "officer-probe-scenarios.cjs",
    "skirmish-officers.cjs", "officer-policy.cjs", "officer-sdk.cjs", "officer-providers.cjs",
    "captain-model.js", "captain-planning.cjs", "captain-safety.js", "system-model.js",
    "play-state.js", "play-commands.js", "captain-transport.cjs", ".github/agents/cbeams-captain.md"].map(async file =>
    [file, hash(await fs.readFile(path.join(__dirname, file)))])));
  const startedAt = new Date().toISOString();
  await fs.mkdir(out, { recursive: true, mode: 0o700 });
  const file = path.join(out, "results.jsonl");
  await fs.writeFile(file, "", { flag: "wx", mode: 0o600 });
  let cursor = 0, persistence = Promise.resolve();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (;;) {
      const job = jobs[cursor++];
      if (!job) return;
      let result;
      try { result = await attempt(job.scenario, job.model, { live: true, limiter }); }
      catch (error) { result = { outcome: classify({ model: job.model, error }), providerCalls: 0 }; }
      const row = { scenario: job.scenario.id, model: job.model, repetition: job.repetition,
        ...result.outcome, elapsedMs: result.elapsedMs, providerCalls: result.providerCalls,
        toolCalls: result.toolCalls, modelRounds: result.modelRounds, completionReminder: result.completionReminder,
        compaction: result.compaction, ...(result.outcome.classification === "decision" ? {} :
          { toolOutcomes: result.toolOutcomes, timing: result.timing }),
        ...(result.validationSamples ? { validationSamples: result.validationSamples } : {}) };
      rows.push(row);
      persistence = persistence.then(() => fs.appendFile(file, JSON.stringify(row) + "\n"));
      await persistence;
      console.log(`${row.model.padEnd(9)} ${row.scenario.padEnd(30)} ${row.repetition + 1}/${repeats} ${row.classification}${row.reason ? ` (${row.reason})` : ""}`);
    }
  }));
  const summary = summarize(rows);
  Object.assign(summary, { format: 1, source, sourceFiles, startedAt, endedAt: new Date().toISOString(), repeats, concurrency,
    confidence: "Observed acceptance on deterministic synthetic receiver-local fixtures, not a statistical guarantee or a tactical-quality benchmark.",
    productionSessions: "transient; repeated wakes start fresh sessions. Long receiver history is tested, not a fictitious persistent commander conversation." });
  await writeJSON(path.join(out, "summary.json"), summary);
  await fs.writeFile(path.join(out, "report.html"), reportHTML(summary), { mode: 0o600 });
  return summary;
}
function summarize(rows) {
  const byModel = {}, byScenario = new Map();
  for (const row of rows) {
    (byModel[row.model] ||= { ...counts(), providerCalls: 0 })[row.classification]++;
    byModel[row.model].providerCalls += row.providerCalls || 0;
    const key = `${row.scenario}/${row.model}`;
    if (!byScenario.has(key)) byScenario.set(key, { scenario: row.scenario, model: row.model, ...counts() });
    byScenario.get(key)[row.classification]++;
  }
  const withRate = s => ({ ...s, decisionRate: s.decision / (s.decision + s.refusal + s.invalid + s.error) });
  return { totals: Object.fromEntries(Object.entries(byModel).map(([k, v]) => [k, withRate(v)])),
    providerCalls: rows.reduce((sum, r) => sum + (r.providerCalls || 0), 0),
    scenarios: [...byScenario.values()].map(withRate).sort((a, b) => a.scenario.localeCompare(b.scenario) || a.model.localeCompare(b.model)),
    failures: rows.filter(r => r.classification !== "decision") };
}
function reportHTML(summary) {
    const escape = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const cells = row => [row.scenario, row.model, row.decision, row.refusal, row.invalid, row.error,
      `${(row.decisionRate * 100).toFixed(1)}%`].map(v => `<td>${escape(v)}</td>`).join("");
    return `<!doctype html><html lang="en"><meta charset="utf-8"><title>cbeams officer acceptability probe</title>
  <style>body{font:16px system-ui;max-width:1100px;margin:40px auto;padding:0 24px;color:#18242e}table{border-collapse:collapse;width:100%}td,th{padding:7px;text-align:left;border-bottom:1px solid #ccc}pre{white-space:pre-wrap}caption{text-align:left;font-weight:bold;margin:20px 0}</style>
  <h1>cbeams officer acceptability probe</h1><p>${escape(summary.startedAt || "")} · source ${escape(summary.source || "unknown")} · ${summary.providerCalls} provider requests/model rounds</p>
  <p>Production composition: Decision-1 choice provider and transient gpt-6-luna captain. Synthetic receiver-local fixtures, not a played match or a tactical-quality benchmark. Errors are not refusals and remain in the acceptance denominator.</p>
  <pre>${escape(JSON.stringify(summary.totals, null, 2))}</pre>
  <table><caption>Observed decisions by scenario</caption><thead><tr>${["Scenario", "Model", "Decision", "Refusal", "Invalid", "Error", "Decisions"].map(t => `<th>${t}</th>`).join("")}</tr></thead><tbody>${summary.scenarios.map(row => `<tr>${cells(row)}</tr>`).join("")}</tbody></table>
  <h2>Failures</h2><pre>${escape(JSON.stringify(summary.failures, null, 2))}</pre>
  <p>Five successes do not establish true98% reliability. A one-sided95% zero-failure bound at98% requires149 independent trials per scenario. No persistent captain-session claim: production starts a new session at every wake.</p></html>\n`;
}
async function main(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--live") options.live = true;
    else if (["--out", "--repeats", "--concurrency", "--scenario", "--model"].includes(args[i]) && args[i + 1])
      options[args[i].slice(2)] = args[++i];
    else throw new Error("Usage: node officer-refusal-probe.cjs [--live] --out DIR [--repeats 5] [--concurrency 2] [--scenario ID,...] [--model decision1|luna]");
  }
  const out = path.resolve(options.out || ".test-work/officer-probe/dry");
  const selected = options.scenario ? scenarios().filter(s => options.scenario.split(",").includes(s.id)) : scenarios();
  if (!selected.length || options.scenario && selected.length !== options.scenario.split(",").length) throw new Error("Unknown or duplicate scenario.");
  if (options.model && !["decision1", "luna"].includes(options.model)) throw new Error("Unknown model.");
  const repeats = Number(options.repeats ?? 5), concurrency = Number(options.concurrency ?? 2);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 30 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4)
    throw new Error("Use repeats 1–30 and concurrency 1–4.");
  const result = options.live ? await liveRun({ out, selected, repeats, concurrency,
    ...(options.model ? { models: [options.model] } : {}) }) : await dryRun({ out, selected });
  console.log(JSON.stringify(options.live ? { totals: result.totals, providerCalls: result.providerCalls } :
    { scenarios: result.length, out }));
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ code: error.code || "PROBE_FAILED", message: redact(error.message) })); process.exitCode = 1;
});
module.exports = { classify, diagnostics, dryRun, liveRun, summarize, reportHTML, attempt, dryClient };
