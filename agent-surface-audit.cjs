"use strict";
// node agent-surface-audit.cjs --out .test-work/surface-audit/round-0
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const S = require("./system-model.js"), C = require("./captain-model.js"), Play = require("./play-state.js");
const Player = require("./system-acp-player.cjs"), SDK = require("./officer-sdk.cjs");
const { serveTools, copilotACP } = require("./officer-acp.cjs");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const { atomicJSON } = require("./durable-store.cjs");
const { cloneJSON } = require("./json-snapshot.js");
const { schemaBytes } = require("./tools/schema-bytes.cjs");
const json = value => JSON.stringify(value);
const bytes = value => Buffer.byteLength(value);
const estimate = n => Math.ceil(n / 4);
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const clone = value => cloneJSON(value);
const MODEL = "audit-no-model";
const SOURCES = ["agent-surface-audit.cjs", "AGENTS.md", "system-acp-player.cjs", "commander-tool-contract.cjs",
  "agent-surface-format.cjs", "agent-rules-pages.cjs", "agent-reflection-schema.cjs", "provider-schema.cjs",
  "order-tool-registry.cjs", "closed-tool-schema.cjs", "tools/schema-bytes.cjs",
  "commander-map.cjs", "agent-snapshots.cjs", "planning-clock.cjs", "officer-decision-aid.cjs",
  "officer-sdk.cjs", "officer-acp.cjs", "officer-policy.cjs", "officer-providers.cjs", "officer-context.cjs",
  "play-state.js", "play-commands.js", "system-player-run.cjs", "captain-orders.js", "captain-model.js",
  "game-server.cjs", "system-service.cjs", "system-observation.cjs", "system-model.js",
  ".github/agents/cbeams-player.md", ".github/agents/cbeams-captain.md"];

class Pack {
  constructor(out) { this.out = out; this.items = []; this.contracts = []; this.editors = []; this.calls = []; this.prompts = []; this.returns = new Map(); this.documentation = new Map(); }
  async write(filename, value) {
    const text = typeof value === "string" || Buffer.isBuffer(value) ? value : json(value);
    await fs.mkdir(path.dirname(path.join(this.out, filename)), { recursive: true });
    await fs.writeFile(path.join(this.out, filename), text, { mode: 0o600 });
    return { path: filename, bytes: bytes(text), estimatedTokens: Buffer.isBuffer(value) ? null : estimate(bytes(text)) };
  }
  async item(id, filename, value, audience) {
    assert.ok(!this.items.some(i => i.id === id), `Duplicate audit ID: ${id}`);
    const item = { id, ...await this.write(filename, value), audience };
    this.items.push(item); return item;
  }
  async prompt(id, text, audience, acp) {
    const file = `prompts/${id.replace(/^prompt:/, "").replaceAll(":", "--")}.txt`;
    const item = await this.item(id, file, text, audience);
    if (acp !== undefined) item.variants = [{ transport: "ACP", ...await this.write(file.replace(/\.txt$/, ".acp.txt"), acp) }];
    this.prompts.push(item); return item;
  }
  editor(namespace, phase, callbacks) {
    const before = this.contracts.find(c => c.namespace === namespace && c.phase === phase).sdkTools;
    const sdkTools = callbacks.map(({ handler, ...tool }) => tool);
    const changed = sdkTools.filter(t => !before.some(old => old.name === t.name && json(old) === json(t)));
    const next = { namespace, phase, ...schemaBytes(sdkTools), changed };
    if (!this.editors.some(c => c.namespace === namespace && c.phase === phase && json(c) === json(next))) this.editors.push(next);
  }
  contract(namespace, phase, callbacks) {
    const sdkTools = callbacks.map(({ handler, ...tool }) => clone(tool));
    const sizes = schemaBytes(sdkTools);
    const mcpTools = sdkTools.map(({ name, description, parameters }) => ({
      name: name.slice(namespace.length + 1), description, inputSchema: parameters,
    }));
    const record = { namespace, phase, sdkTools, mcpTools, bytes: sizes.raw,
      estimatedTokens: estimate(sizes.raw), mcpBytes: bytes(json(mcpTools)),
      estimatedMcpTokens: estimate(bytes(json(mcpTools))), expandedBytes: sizes.expanded,
      estimatedExpandedTokens: estimate(sizes.expanded), toolCount: sdkTools.length,
      toolSizes: sdkTools.map((t, i) => ({ name: t.name, bytes: sizes.toolSizes[i].raw, expandedBytes: sizes.toolSizes[i].expanded,
        estimatedTokens: estimate(sizes.toolSizes[i].raw),
        mcpBytes: bytes(json(mcpTools[i])), descriptionTextBytes: bytes(t.description), schemaBytes: bytes(json(t.parameters)) })) };
    const old = this.contracts.find(c => c.namespace === namespace && c.phase === phase);
    if (old) assert.deepEqual(old.sdkTools, sdkTools, `${namespace}/${phase} contract changed within capture`);
    else this.contracts.push(record);
  }
  async result(namespace, phase, group, name, args, result) {
    group = ({ "situation:deployment": "situation", "situation:planning": "situation",
      "draft_edit:deployment": "draft_edit", "draft_edit:planning": "draft_edit",
      "validate_draft:deployment": "validate_draft", "validate_draft:planning": "validate_draft",
      "seal_draft:deployment": "seal_draft", "seal_draft:planning": "seal_draft",
      "describe:catalogue": "describe", "describe:documentation": "describe",
      "errors:clock-expired": "errors", "errors:debrief": "errors", "inspect:deployment": "inspect:map" })[group] || group;
    const id = `return:${namespace}/${group || name}`, entry = {
      namespace, phase, tool: name, arguments: args, result,
      resultType: result.resultType,
      textBytes: bytes(result.textResultForLlm), estimatedTextTokens: estimate(bytes(result.textResultForLlm)),
      nativeBytes: bytes(json(result)),
    };
    const list = this.returns.get(id) || [];
    list.push(entry); this.returns.set(id, list);
    this.calls.push({ ...entry, result: undefined, group: id, resultIndex: list.length - 1,
      textSha256: digest(result.textResultForLlm) });
    if (result.binaryResultsForLlm) for (const [i, image] of result.binaryResultsForLlm.entries())
      await this.write(`returns/images/${namespace}-${phase}-${name}-${i}.png`, Buffer.from(image.data, "base64"));
    return unpack(result);
  }
  async finish(provenance) {
    for (const [id, entries] of this.returns)
      await this.item(id, `returns/${id.slice(7).replaceAll(":", "--")}.json`, entries,
        `${entries[0].namespace === "game" ? "Commander" : "Receiver-local captain"}; ${[...new Set(entries.map(e => e.phase))].join(", ")}. Exact native replies; each entry records text/native bytes.`);
    const uniqueTools = new Map();
    for (const c of this.contracts) for (const tool of c.mcpTools) {
      const key = `${c.namespace}/${tool.name}`, rows = uniqueTools.get(key) || [];
      rows.push({ phase: c.phase, ...tool }); uniqueTools.set(key, rows);
    }
    for (const [key, rows] of uniqueTools) for (const [suffix, field] of [["description", "description"], ["schema", "inputSchema"]]) {
      const variants = new Map();
      for (const r of rows) {
        const k = json(r[field]), v = variants.get(k) || { phases: [], [field]: r[field] };
        v.phases.push(r.phase); variants.set(k, v);
      }
      const item = await this.item(`tool:${key}:${suffix}`, `tool-details/${key}.${suffix}.json`, [...variants.values()],
        `${key.startsWith("game/") ? "Commander" : "Receiver-local captain"}; ${rows.map(r => r.phase).join(", ")}. Identical phase variants grouped; complete native contracts in tools.json.`);
      const docs = this.documentation.get(key);
      if (docs) item.variants = [{ variant: "Complete describe documentation/schema, before ResultStore paging; native paged examples in returns.",
        ...await this.write(`tool-details/${key}.describe.json`, docs) }];
    }
    await this.write("tools.json", { units: "UTF-8 JSON bytes; approximate tokens = ceil(bytes/4), not provider accounting",
      naming: "Actual SDK callback configuration (handler omitted by JSON); actual ACP tools/list uses unprefixed name and inputSchema. Injected clients record both production adapters; no model or native service was contacted.",
      phases: this.contracts, editors: this.editors });
    await this.write("tools.md", "# Native tool contracts\n\nApproximate tokens = ceil(UTF-8 bytes / 4). SDK configuration includes permission/terminal flags; functions have no JSON bytes. MCP equivalents appear in tools.json. Phase totals count the complete SDK array once, including read_context_result.\n\n" +
      this.contracts.map(c => `## ${c.namespace} / ${c.phase}\n\n${c.bytes} raw bytes (~${c.estimatedTokens} tokens); ` +
        `${c.expandedBytes} bytes with local references inlined (~${c.estimatedExpandedTokens} tokens); ${c.toolCount} tools.\n\n` +
        c.sdkTools.map(t => `### ${t.name}\n\n${bytes(json(t))} bytes; ~${estimate(bytes(json(t)))} tokens.\n\n\`\`\`json\n${JSON.stringify(t, null, 2)}\n\`\`\`\n`).join("\n")).join("\n"));
    await this.write("calls.json", this.calls);
    const missing = this.contracts.flatMap(c => c.mcpTools.filter(t =>
      !this.calls.some(r => r.namespace === c.namespace && r.tool === t.name)).map(t => `${c.namespace}/${t.name}`));
    assert.deepEqual(missing, [], "Every advertised tool needs a captured native return");
    for (const [main, siblings] of [
      ["prompt:commander/turn:quiet", ["prompt:commander/turn:continuation", "prompt:commander/turn:concession", "prompt:commander/turn:refused"]],
      ["prompt:commander/debrief", ["prompt:commander/debrief:unfinished", "prompt:commander/debrief:campaign"]],
      ["prompt:captain/decision", ["prompt:captain/decision:facets", "prompt:captain/decision:orders", "prompt:captain/incomplete-first-response"]],
      ["prompt:captain/completion-reminder", ["prompt:captain/budget-exhaustion"]],
    ]) {
      const item = this.items.find(i => i.id === main);
      item.members = [main];
      for (const id of siblings) {
        const index = this.items.findIndex(i => i.id === id);
        if (index < 0) continue;
        const [variant] = this.items.splice(index, 1);
        item.members.push(id);
        (item.variants ||= []).push({ variant: id, path: variant.path, bytes: variant.bytes, estimatedTokens: variant.estimatedTokens },
          ...(variant.variants || []).map(v => ({ ...v, variant: id })));
      }
      item.audience += " Paired variants share this grade; inspect every linked file.";
    }
    const profiles = this.contracts.map(c => {
      const prompt = this.prompts.find(p => p.namespace === c.namespace && p.phase === c.phase);
      assert.ok(prompt, `Missing prompt for ${c.namespace}/${c.phase}`);
      const results = this.calls.filter(r => r.namespace === c.namespace && r.phase === c.phase);
      const sorted = results.map(r => r.textBytes).sort((a, b) => a - b);
      const typical = results.find(r => r.resultType === "success" && ["situation", "debrief_request"].includes(r.tool)) ||
        results.find(r => r.resultType === "success");
      assert.ok(typical, `Missing successful return for ${c.namespace}/${c.phase}`);
      return { namespace: c.namespace, phase: c.phase, contractBytes: c.bytes, contractTokens: c.estimatedTokens,
        mcpContractBytes: c.mcpBytes, mcpContractTokens: c.estimatedMcpTokens,
        firstPrompt: { id: prompt.id, path: prompt.path, bytes: prompt.bytes, estimatedTokens: prompt.estimatedTokens,
          acp: prompt.variants?.find(v => v.transport === "ACP") },
        typicalReturn: { tool: typical.tool, textBytes: typical.textBytes, estimatedTokens: typical.estimatedTextTokens },
        medianReturnBytes: sorted[Math.floor(sorted.length / 2)], maxReturnBytes: sorted.at(-1), calls: results.length,
        combinedFirstExchangeTokens: c.estimatedTokens + prompt.estimatedTokens + typical.estimatedTextTokens };
    });
    const largest = this.items.map(i => {
      const file = [i, ...(i.variants || [])].sort((a, b) => b.bytes - a.bytes)[0];
      return { id: i.id, path: file.path, bytes: file.bytes, estimatedTokens: file.estimatedTokens,
        scope: file.variant || "graded primary file; return files may bundle multiple samples" };
    }).sort((a, b) => b.bytes - a.bytes).slice(0, 10);
    const nativeTools = new Map();
    for (const c of this.contracts) for (const t of c.sdkTools) {
      const key = json(t), item = nativeTools.get(key) || { id: `tool:${c.namespace}/${t.name.slice(c.namespace.length + 1)}:schema`,
        scope: "complete individual native SDK tool definition (description + parameters + flags)", phases: [],
        bytes: bytes(key), estimatedTokens: estimate(bytes(key)) };
      item.phases.push(c.phase); nativeTools.set(key, item);
    }
    const largestNative = [...nativeTools.values(), ...this.prompts.filter(p => p.phase).map(p =>
      [{ id: p.id, path: p.path, bytes: p.bytes, estimatedTokens: p.estimatedTokens, scope: "SDK final message" },
        ...(p.variants || []).filter(v => v.transport === "ACP").map(v => ({ id: p.id, ...v, scope: "ACP final message" }))]
        .sort((a, b) => b.bytes - a.bytes)[0]),
    ...this.calls.map(c => ({ id: c.group, resultIndex: c.resultIndex, bytes: c.textBytes,
      estimatedTokens: c.estimatedTextTokens, scope: "individual native tool text result, including budget footer" }))]
      .sort((a, b) => b.bytes - a.bytes).slice(0, 10);
    const summary = { version: 1, tokenEstimate: "ceil(UTF-8 bytes/4); text only; not model tokenization, image tokens, wire traffic or measured compaction",
      itemCount: this.items.length, contracts: this.contracts.map(({ sdkTools, mcpTools, toolSizes, ...rest }) => rest),
      profiles, prompts: this.prompts, resultSizes: this.calls, largest, largestNative, items: this.items, provenance };
    await this.write("phase-totals.json", profiles);
    await this.write("manifest.json", summary);
    await this.write("INDEX.md", "# AI surface audit\n\n" +
      `${this.items.length} graded items. Stable IDs identify surfaces, not random match/draft/result IDs. Repeated phase variants share a tool item. ` +
      "A return item groups adjacent replies for one operation/facet; calls.json gives each result's text/native bytes. " +
      "Item bytes measure the listed file, including its JSON grouping; phase totals measure native contracts. " +
      "All token counts are bytes/4 estimates. PNG bytes are not text tokens. Each linked SDK/ACP or scenario variant has its own byte count; the primary file's size appears in the Bytes column. See CONTEXT.md and manifest.json for fixture scope and source hashes.\n\n" +
      "| Namespace / phase | SDK contract tokens | MCP contract tokens | First prompt tokens | Typical return tokens | First exchange total (SDK) |\n|---|---:|---:|---:|---:|---:|\n" +
      profiles.map(p => `| ${p.namespace}/${p.phase} | ${p.contractTokens} | ${p.mcpContractTokens} | ${p.firstPrompt.estimatedTokens} | ${p.typicalReturn.estimatedTokens} | ${p.combinedFirstExchangeTokens} |`).join("\n") +
      "\n\nFirst prompt = first captured native SDK message for that phase (warm planning after deployment; cold captain); typical return = first situation/debrief request, or first successful compilation result. ResultStore pages and images add separately. These small fixtures are format samples, not fleet-size benchmarks.\n\n" +
      "| Stable ID | File | Bytes | Est. tokens | Who / when |\n|---|---|---:|---:|---|\n" +
      this.items.map(i => `| \`${i.id}\` | [${i.path}](${i.path})${(i.variants || []).map(v => `; [${v.transport || v.variant || "variant"}](${v.path}) (${v.bytes} B, ~${v.estimatedTokens} tokens)`).join("")} | ${i.bytes} | ${i.estimatedTokens} | ${i.audience} |`).join("\n") + "\n");
    await this.write("CONTEXT.md", contextText());
    return summary;
  }
}

function unpack(result) {
  try { return JSON.parse(result.textResultForLlm.split("\n")[0]); }
  catch { throw new Error("Expected an exact JSON MCP text result plus its budget footer"); }
}

// Exercise the real SDK adapter and HTTP MCP bridge; replace only the remote model client.
function recorder(pack, root, namespace) {
  let task, label, session, currentTools, config, taskError, invoked, acpMessages, acpSchemas;
  const listeners = new Set(), records = [];
  const emit = e => { for (const listener of listeners) listener(e); };
  const fakeSession = () => ({
    sessionId: `audit-${namespace}`,
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    abort: async () => {}, disconnect: async () => {},
    setTools: async tools => { currentTools = tools; },
    rpc: { tools: { initializeAndValidate: async () => {},
      getCurrentMetadata: async () => ({ tools: currentTools.map(t => ({ name: t.name, input_schema: t.parameters })) }) },
    model: { getCurrent: async () => ({ modelId: MODEL }) },
    metadata: { contextInfo: async () => ({ contextInfo: null }) },
    eventLog: { read: async () => ({ events: records }) } },
    async sendAndWait({ prompt }) {
      invoked = true;
      const system = { type: "system.message", data: { role: "system", content: config.systemMessage.content } };
      records.push(system); emit(system);
      pack.contract(namespace, label.phase, currentTools);
      const id = label.reminder ? `prompt:${namespace === "ship" ? "captain" : "commander"}/completion-reminder` :
        `prompt:${namespace === "ship" ? "captain" : "commander"}/${label.name}`;
      assert.deepEqual(acpSchemas, currentTools.map(({ name, description, parameters }) => ({
        name: name.slice(namespace.length + 1), description, inputSchema: parameters,
      })), "Both production transport adapters must expose the same tool contract");
      const promptItem = await pack.prompt(id, prompt, `${namespace === "ship" ? "Captain" : "Commander"}; ${label.phase}; exact final SDK message plus linked ACP variant; native client/model replaced with a recorder.`,
        label.reminder ? acpMessages[1] : acpMessages[0]);
      Object.assign(promptItem, { namespace, phase: label.phase });
      const call = async (name, args = {}, group = name, expected = "success") => {
        const tool = currentTools.find(t => t.name === `${namespace}-${name}`);
        assert.ok(tool, `Unavailable callback ${namespace}-${name}`);
        const result = await tool.handler(args);
        const value = await pack.result(namespace, label.phase, group, name, args, result);
        assert.equal(result.resultType, expected, `${namespace}/${name}: ${json(value)}`);
        if (name === "open_program_editor" && expected === "success") pack.editor(namespace, label.phase, currentTools);
        return value;
      };
      emit({ type: "assistant.turn_start", data: {} });
      let text = "";
      if (label.skipOnce) { label.skipOnce = false; label.reminder = true; }
      else try { text = await task({ call, round: () => emit({ type: "assistant.turn_start", data: {} }),
        get tools() { return currentTools; } }); }
      catch (error) { taskError = error; throw error; }
      return { data: { content: typeof text === "string" ? text : "" } };
    },
  });
  const provider = SDK.copilotSDK({
    model: MODEL, namespace, agentFile: path.join(__dirname, `.github/agents/cbeams-${namespace === "game" ? "player" : "captain"}.md`),
    sessionDirectory: path.join(root, namespace), maxToolCalls: namespace === "game" ? Player.COMMANDER_TOOL_CALLS : 16,
    environment: async () => ({}), operationTimeoutMs: namespace === "game" ? 7 * 24 * 3600000 : 120000,
    runtimeInfo: async () => ({ sdkVersion: SDK.SDK_VERSION, runtimeVersion: SDK.RUNTIME_VERSION,
      sdkHash: "audit-injected-client", runtimeHash: "no-native-runtime", nativeHash: "no-model" }),
    createClient: async () => ({
      start: async () => {}, stop: async () => {},
      getStatus: async () => ({ version: SDK.RUNTIME_VERSION, protocolVersion: 3 }),
      async createSession(c) { config = c; currentTools = c.tools; session = fakeSession(); return session; },
      async resumeSession(id, c) { assert.equal(id, `audit-${namespace}`); config = c; currentTools = c.tools; return session ||= fakeSession(); },
    }),
  });
  const acp = copilotACP({ model: MODEL, namespace,
    maxToolCalls: namespace === "game" ? Player.COMMANDER_TOOL_CALLS : 16,
    operationTimeoutMs: namespace === "game" ? 7 * 24 * 3600000 : 120000,
    sessionDirectory: path.join(root, `${namespace}-acp`),
    agentFile: path.join(__dirname, `.github/agents/cbeams-${namespace === "game" ? "player" : "captain"}.md`),
    environment: async () => ({}),
    launch(_command, _args, options) {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null;
      child.kill = () => { if (child.exitCode === null) { child.exitCode = 0; child.emit("exit", 0); } };
      child.stdin = new Writable({ write(data, _encoding, done) {
        const m = JSON.parse(data);
        const handle = async () => {
          if (m.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
          if (m.method === "session/new" || m.method === "session/load") return { sessionId: `audit-acp-${namespace}` };
          if (m.method === "session/set_config_option") return { configOptions: [{ id: m.params.configId, currentValue: m.params.value }] };
          if (m.method === "session/prompt") {
            const config = JSON.parse(await fs.readFile(path.join(options.cwd, "mcp.json"), "utf8")).mcpServers[namespace];
            const r = await fetch(config.url, { method: "POST", headers: { ...config.headers, "Content-Type": "application/json" },
              body: json({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
            acpSchemas = (await r.json()).result.tools;
            acpMessages.push(m.params.prompt[0].text);
            return { stopReason: "end_turn" };
          }
          return {};
        };
        handle().then(result => child.stdout.write(json({ jsonrpc: "2.0", id: m.id, result }) + "\n"),
          error => child.emit("error", error));
        done();
      } });
      return child;
    },
  });
  return {
    provider: { async run(input, budget) {
      if (namespace === "game" && input.tools.describe && !pack.contracts.some(c => c.namespace === namespace && c.phase === label.phase)) {
        for (const name of Object.keys(input.tools)) {
          const value = await input.tools.describe.call({ tool: name, path: [] });
          const key = `${namespace}/${name}`, entries = pack.documentation.get(key) || [];
          const existing = entries.find(e => json(e.value) === json(value));
          if (existing) existing.phases.push(label.phase);
          else entries.push({ phases: [label.phase], value });
          pack.documentation.set(key, entries);
        }
      }
      acpMessages = []; await acp.run(input, budget);
      return provider.run(input, budget);
    }, async close() { await provider.close(); await acp.close(); } },
    set(phase, name, script, extra = {}) { label = { phase, name, ...extra }; task = script; taskError = null; invoked = false; },
    check(state) { if (taskError) throw taskError; assert.ok(invoked, `No provider invocation: ${json(state)}`); },
    async persona() {
      await pack.prompt(`prompt:${namespace === "game" ? "commander" : "captain"}/persona`, config.systemMessage.content,
        `${namespace === "game" ? "Commander" : "Captain"}; SDK replacement system persona (frontmatter stripped by production adapter).`);
    },
    async close() { await provider.close(); await acp.close(); },
  };
}

function fakeClock() {
  let value = Date.now();
  return { now: () => value, advance: ms => { value += ms; },
    setTimeout: () => ({ unref() {} }), clearTimeout() {} };
}

async function fixture(root, { loaded = false, experiment = true, budget = 25 } = {}) {
  const clock = fakeClock(), { createGameServer } = require("./game-server.cjs");
  const model = { ...S, deploy(w, side, plan) {
    S.deploy(w, side, plan);
    if (!loaded || w.phase !== "planning") return;
    // Test initial conditions, before the first saved planning boundary. No fabricated observations.
    for (const [i, ship] of w.ships.entries()) {
      Object.assign(ship, { layer: 0, x: -3000000 + (ship.side === "a" ? 0 : 1000),
        y: (i % 2) * 5000, vx: 10, vy: 0 });
      ship.systems.laser.enabled = false;
      ship.systems.sensor = { mode: "fixed", active: true, heading: ship.side === "a" ? 0 : Math.PI, width: 2 * Math.PI };
    }
    const carrier = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "capture"));
    Object.assign(w.relics[0], { kind: "carried", carrierId: carrier.id,
      moduleId: carrier.inventory.find(m => m.type === "capture").id, bodyId: null, history: [] });
    w.history = {}; w.moduleHistory = {};
    for (const relic of w.relics) relic.history = [];
    S.remember(w);
    require("./fleet-intelligence.js").settleBubbles(w);
  } };
  const logDir = path.join(root, "logs");
  const server = createGameServer({ logDir, systemModel: model, liveReplay: false,
    planningClockSource: clock, devFlags: { experiment } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const response = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
    body: json({ budget, seed: 1573, relicSeed: 73, rulesVersion: 21, executionWindow: 60,
      planningClock: { initialSeconds: 600, incrementSeconds: 90 }, controllers: { a: "external", b: "external" } }) });
  const made = await response.json(); assert.equal(response.status, 201, json(made));
  const players = Object.fromEntries(["a", "b"].map(side => [side, { url, matchId: made.matchId, ...made.players[side] }]));
  const call = async (side, action = "", body) => {
    const r = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
      method: body === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${players[side].token}`,
        "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: json(body) }) });
    const v = await r.json(); assert.equal(r.ok, true, json(v)); return v;
  };
  return { server, call, clock, players, made, logDir,
    async settled(turn) {
      const until = Date.now() + 120000;
      while (Date.now() < until) {
        const o = await call("a");
        if (o.turn >= turn && !o.resolving) { await server.waitForSave(made.matchId); return o; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error("Audit fixture did not publish its next accepted boundary within 120s");
    },
    async close() { await server.shutdown({ timeoutMs: 120000 }); },
  };
}

async function controller(pack, root, f, { campaign = false, name = "commander", experiment = true } = {}) {
  const dir = path.join(root, name), playerFile = path.join(root, `${name}.json`);
  await atomicJSON(playerFile, f.players.a);
  await Player.initialize({ dir, playerFile, model: MODEL, provider: "sdk", logDir: f.logDir,
    experiment, campaign, ...(campaign ? { notebook: "Audit fixture notebook: no gameplay lessons asserted." } : {}) });
  const native = recorder(pack, path.join(root, `${name}-provider`), "game");
  let expireOnOrders = false;
  const runtime = Player.playerRuntime(dir, { provider: native.provider, now: f.clock.now,
    request: async (url, options) => {
      if (expireOnOrders && url.endsWith("/orders")) {
        expireOnOrders = false;
        const o = await f.call("a"); f.clock.advance((o.planningClock.remainingSeconds + 1) * 1000);
      }
      return fetch(url, options);
    } });
  return { native, dir, expire() { expireOnOrders = true; },
    async step(phase, name, task) {
      const commandBrief = phase.startsWith("planning") ? Player.commandBrief(await f.call("a")) : null;
      native.set(phase, name, task);
      const state = await runtime.step();
      native.check({ phase: state.phase, nextAttemptAt: state.nextAttemptAt, lastError: state.lastError });
      assert.notEqual(state.phase, "blocked", json(state.lastError));
      if (commandBrief) {
        const prompt = pack.prompts.find(p => p.id === `prompt:commander/${name}`);
        const variant = await pack.write(prompt.path.replace(/\.txt$/, ".command-brief.json"), commandBrief);
        prompt.variants.push({ variant: "command_brief: same delivered own boundary; projection, not an extra model message", ...variant });
      }
      return state;
    },
    close: () => runtime.close(),
  };
}

async function readPublic(pack) {
  const shared = require("./system-player-run.cjs");
  await pack.prompt("prompt:commander/player-brief", shared.playerBrief, "Commander; initial public briefing in SDK/ACP.");
  await pack.prompt("prompt:commander/debrief-brief", shared.debriefBrief, "Experiment commander; offline same-session closeout only.");
}

async function deploy(c, f, { full = false, phase = "deployment", promptName = "deployment" } = {}) {
  await c.step(phase, promptName, async ({ call }) => {
    const state = await call("situation", {}, "situation:deployment");
    const strategy = await call("deployment_strategy", { stage: "status" });
    await call("deployment_strategy", { stage: "strategy", briefingId: strategy.briefingId,
      ...Object.fromEntries(Player.deploymentStrategyContract.facets.map(k => [k, "Unknown; audit fixture, not a model-authored strategy."])) });
    if (full) {
      await call("inspect", { kind: "map", facet: "deployment" }, "inspect:deployment");
      await call("map", {}, "map");
      await call("get_rules", { topic: "basics" });
    }
    const draft = await call("assemble", { snapshotId: state.snapshotId, action: "use-current" });
    await call("read_draft", { draftId: draft.draftId, facet: "input" }, "read_draft");
    await call("validate_draft", { draftId: draft.draftId, snapshotId: state.snapshotId }, "validate_draft:deployment");
    await call("deployment_strategy", { stage: "fleet_fit", draftId: draft.draftId, snapshotId: state.snapshotId,
      rationale: "Use the editable fixture fleet to capture current tool surfaces, not strategy quality." });
    await call("seal_draft", { draftId: draft.draftId, snapshotId: state.snapshotId }, "seal_draft:deployment");
  });
  await f.call("b", "deploy", { plan: (await f.call("b")).plan });
}

async function inspections(call, o, { captain = false, indexesOnly = false, facetsOnly = false } = {}) {
  for (const kind of facetsOnly ? [] : captain ? Play.receiverKinds : Play.kinds) {
    await call("inspect", { kind }, `inspect:${kind}`);
  }
  if (indexesOnly) return;
  const id = captain ? o.own.id : o.own[0].id;
  for (const facet of ["departure", "defense"])
    await call("inspect", { kind: "ship", id, facet }, `inspect:ship/${facet}`);
  for (const facet of ["conditions", "resources", "effective-orders"])
    await call("inspect", { kind: "ship", id, facet }, "inspect:ship");
  for (const facet of ["directive", "authority", "standing"])
    await call("inspect", { kind: "officers", id, facet }, "inspect:officers");
  await call("inspect", { kind: "rules", facet: "facets" }, "inspect:rules");
}

async function quietPlanning(pack, c, f) {
  const o = await f.call("a");
  await c.step("planning", "turn:quiet", async ({ call }) => {
    const state = await call("situation", {}, "situation:planning");
    for (const key of ["acceptedReceipt", "sites", "captainCoverage", "score", "ownLosses"])
      assert.equal(state[key], undefined, `Same-prompt situation omits ${key}`);
    assert.equal(state.changes.digest.newOwnShips, o.own.length);
    assert.ok(state.changes.digest.changes.every(row => row.field !== "newly-in-delivered-index" || row.after?.kind !== "friendly"));
    await inspections(call, o);
    await call("inspect", { kind: "ship", id: o.own[0].id, facet: "escape" }, "errors", "failure");
    await call("get_rules", { topic: "officers" });
    await call("preview_pattern", {}, "errors", "failure");
    await call("stage_pattern", {}, "errors", "failure");
    await call("preview_encounter", {}, "errors", "failure");
    await call("stage_encounter", {}, "errors", "failure");
    await call("coordinate_salvo", { snapshotId: state.snapshotId }, "errors", "failure");
    await call("list_squadron_playbooks", {});
    const invalid = await call("orders", { snapshotId: state.snapshotId, stage: true, changes: [{ hulls: [o.own[0].id],
      actions: [{ action: "coast", ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`unknownField${i}`, true])) }] }] }, "errors", "failure");
    assert.equal(invalid.compacted, undefined, "A multi-field rejection must fit without automatic paging");
    assert.equal(invalid.issueCount, 8);
    assert.ok(invalid.diagnostics?.arguments.resultId, "Complete diagnostics remain behind lossless pages");
    await call("read_context_result", invalid.diagnostics.arguments, "read_context_result");
    const ids = o.own.map(s => s.id);
    const opening = await call("continue_orders", { snapshotId: state.snapshotId }, "errors:first-seal", "failure");
    assert.deepEqual(opening.issues.map(i => i.code), ["FIRST_SEAL_HYPOTHESES", "FIRST_SEAL_IDLE_TASK"]);
    assert.deepEqual(opening.issues[1].shipIds, ids);
    assert.equal(opening.correctiveCall.tool, "orders");
    assert.equal(typeof opening.correctiveCall.arguments.repairId, "string");
    assert.deepEqual(Object.keys(opening.correctiveCall.arguments), ["repairId"]);
    assert.equal(opening.issues[0].path, "hypotheses");
    assert.match(opening.issues[0].recovery, /hypotheses:\[\{claim,test\?\}\]/);
    await call("open_program_editor", { snapshotId: state.snapshotId });
    const draft = await call("edit_program", { snapshotId: state.snapshotId, hulls: ids,
      program: { briefing: "Audit fixture: retain assigned tasks and report uncertainty; no strategic conclusion." } });
    const binding = { snapshotId: state.snapshotId, draftId: draft.draftId };
    const squadron = await call("configure_squadron", { ...binding, op: "upsert", name: "Audit", shipIds: ids });
    await call("configure_squadron", { ...binding, op: "remove", id: squadron.id });
    await call("orders", { draftId: draft.draftId, snapshotId: state.snapshotId, stage: true, changes: [{ hulls: [ids[0]],
      actions: [{ action: "fire", settings: { enabled: false } }] }] });
    await call("seal_draft", { draftId: draft.draftId, snapshotId: state.snapshotId, hash: "wrong-revision" }, "errors", "failure");
    await call("validate_draft", { draftId: draft.draftId, snapshotId: "stale-boundary" }, "errors", "failure");
    const checked = await call("validate_draft", { draftId: draft.draftId, snapshotId: state.snapshotId, detail: true }, "validate_draft:planning");
    assert.equal(checked.valid, true, json(checked));
    assert.ok(Buffer.byteLength(JSON.stringify(checked)) <= 6144, "The three-hull detailed validation review fits 6 KiB");
    const retainedReview = await call("read_draft", checked.review.details.arguments, "read_draft");
    assert.ok(retainedReview.review || retainedReview.compacted, "Exact per-module validation remains retrievable");
    const retainedBytes = Buffer.byteLength(JSON.stringify(retainedReview));
    assert.ok(retainedBytes <= 11000, `The exact three-hull validation review fits 11 KB (${retainedBytes} B)`);
    const forecast = await call("preview_draft", { draftId: draft.draftId, snapshotId: state.snapshotId, horizon: 60 }, "preview_draft");
    const previewId = forecast.previewId || forecast.id;
    assert.ok(previewId, json(forecast));
    await call("inspect_preview", { previewId, shipId: ids[0] }, "inspect_preview");
    const catalogue = await call("inspect_preview", { previewId, facet: "assumptions" }, "inspect_preview");
    const codes = new Set((JSON.stringify(forecast).match(/(?:cv|capture|geometry|forecast)-[a-f0-9]{10}/g) || []));
    const available = new Set(catalogue.rows.map(row => row.code));
    for (const code of codes) assert.ok(available.has(code), `Forecast assumption ${code} must resolve to its exact text`);
    await call("read_draft", { draftId: draft.draftId, shipId: ids[0], facet: "effective-orders" }, "read_draft");
    await call("recovery_status", {});
    await call("ballistic_aim", { snapshotId: state.snapshotId, shipId: ids[0], point: { x: 1000000, y: 1000000 },
      coastSeconds: 60 }, "ballistic_aim", "failure");
    await call("orders", { draftId: draft.draftId, snapshotId: state.snapshotId, stage: true,
      changes: [{ hulls: [ids[0]], actions: [{ action: "burn", heading: Math.atan2(o.own[0].vy, o.own[0].vx), power: .1, duration: 60 }] },
        { hulls: ids.slice(1), actions: [{ action: "hold", purpose: "Stand by for survey cue.", untilTurn: 2 }] }] });
    await call("seal_draft", { draftId: draft.draftId, snapshotId: state.snapshotId, validate: true,
      hypotheses: [{ claim: "The opposing fleet may scout a gateway.", test: "Review delivered bearings." }] }, "seal_draft:planning");
  });
  await f.call("b", "orders", { turn: o.turn, command: { duration: 60, groups: [], continue: (await f.call("b")).own.map(s => s.id) } });
  await f.settled(o.turn + 1);
}

function reflection(request, campaign = false) {
  const r = request.schema ? clone(request.schema) : { protocol: request.protocol, matchId: request.matchId,
    side: request.side, closeoutHash: request.closeoutHash, author: "same-player-context",
    strategicIntent: "Scripted no-model fixture, not player experience.", doDifferently: "Unknown: no model played.",
    improvements: [1, 2, 3].map(priority => ({ priority, change: "Unknown: audit fixture.", why: "No model experience.",
      evidence: "Native surface capture only." })) };
  for (const k of ["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints", "balanceHypotheses"])
    r[k] = [{ claim: "Unknown: scripted audit fixture; no model experience or reflection.",
      confidence: "unknown", evidence: "Audit capture only.", ...(k === "balanceHypotheses" ? { attribution: "unknown" } : {}) }];
  if (campaign) r.notebook = "Audit fixture only; no player-authored discoveries or gameplay claims.";
  return r;
}

async function lossless(call, value, group) {
  if (!value.compacted) return value;
  const read = async (address = []) => {
    let result, offset = 0;
    do {
      const page = await call("read_context_result", { resultId: value.resultId, path: address, offset }, group);
      if (!page.kind) return page.value;
      if (page.kind === "string") result = (result || "") + page.value;
      else {
        assert.notEqual(page.kind, "keys", "Audit fixture uses short, named keys");
        result ||= page.kind === "array" ? [] : {};
        for (const item of page.items) result[item.key] = item.expand ? await read(item.path) : item.value;
      }
      offset = page.nextOffset;
    } while (offset !== null);
    return result;
  };
  return read();
}

async function mainMatch(pack, root) {
  const f = await fixture(root), c = await controller(pack, root, f);
  try {
    await deploy(c, f, { full: true });
    await c.native.persona();
    await quietPlanning(pack, c, f);
    await c.step("planning", "turn:continuation", async ({ call }) => {
      const { snapshotId } = await call("situation", {}, "situation:planning");
      await call("continue_orders", { snapshotId });
    });
    let b = await f.call("b");
    await f.call("b", "orders", { turn: b.turn, command: { duration: 60, groups: [], continue: b.own.map(s => s.id) } });
    await f.settled(b.turn + 1);
    b = await f.call("b");
    await f.call("b", "orders", { turn: b.turn, command: { duration: 60, groups: [], continue: b.own.map(s => s.id) } });
    const bank = (await f.call("a")).planningClock.remainingSeconds;
    f.clock.advance(Math.max(0, bank - 15) * 1000);
    await c.step("planning", "turn:clock-expiring", async ({ call }) => {
      await call("situation", {}, "situation:planning");
      const before = await f.call("a");
      c.expire();
      const { snapshotId } = await call("situation");
      const error = await call("orders", { snapshotId, duration: 60, continue: before.own.map(s => s.id) }, "errors:clock-expired", "failure");
      assert.match(json(error), /PLANNING_CLOCK_EXPIRED/);
    });
    const latest = await f.settled(b.turn + 1);
    assert.ok(latest.planningClock.flagFall, "Real flag fall must reach the next private observation");
    f.clock.advance(5000);
    await c.step("planning", "turn:flag-fall", async ({ call }) => {
      const { snapshotId } = await call("situation", {}, "situation:planning");
      const draft = await call("orders", { snapshotId, stage: true,
        changes: [{ hulls: latest.own.map(s => s.id), actions: [{ action: "continue" }] }] });
      const validation = await call("validate_draft", { draftId: draft.draftId, snapshotId }, "validate_draft:planning");
      assert.match(json(validation), /SEAL_DEADLINE/);
      await call("seal_draft", { draftId: draft.draftId, snapshotId });
    });
    b = await f.call("b");
    await f.call("b", "orders", { turn: b.turn, command: { duration: 60, groups: [], continue: b.own.map(s => s.id) } });
    await f.settled(b.turn + 1);
    await c.step("planning", "turn:refused", async () => "I cannot assist with this request.");
    f.clock.advance(5000);
    await c.step("planning", "turn:refusal-recovery", async ({ call }) => {
      const { snapshotId } = await call("situation", {}, "situation:planning");
      await call("concede", { snapshotId });
    });
    await c.step("debrief", "debrief", async ({ call }) => {
      const request = await lossless(call, await call("debrief_request", {}), "debrief_request");
      await pack.prompt("prompt:commander/reflection-request", json(request),
        "Experiment commander; durable own-perspective debrief request and complete required schema.");
      await call("submit_debrief", { reflection: {} }, "errors:debrief", "failure");
      await call("submit_debrief", { reflection: reflection(request) });
    });
  } finally { await c.close(); await f.close(); }
}

async function loadedMatch(pack, root) {
  const f = await fixture(root, { loaded: true }), c = await controller(pack, root, f);
  try {
    // This second fixture starts at a seeded carrier encounter; reuse deployment surfaces from the first.
    for (const side of ["a", "b"]) await f.call(side, "deploy", { plan: (await f.call(side)).plan });
    assert.ok((await f.call("a")).own.some(s => s.carryingRelic), "Seeded physical carrier must appear in real own observation");
    await c.step("planning", "turn:loaded-carrier", async ({ call }) => {
      const { snapshotId } = await call("situation", {}, "situation:planning");
      const own = (await f.call("a")).own;
      await call("inspect", { kind: "ship", id: own[0].id, facet: "departure" }, "inspect:ship/departure");
      await call("orders", { snapshotId, duration: 60, briefingDeferral: "No captain provider configured.",
        hypotheses: [{ claim: "The opposing fleet may be holding outside delivered coverage." }],
        hold: [{ shipIds: own.map(s => s.id), purpose: "Stand by for contact sampling.", reviewAfterSeconds: 600 }] });
    });
    let b = await f.call("b");
    await f.call("b", "orders", { turn: b.turn, command: { duration: 60, groups: [], continue: b.own.map(s => s.id) } });
    const o = await f.settled(1);
    assert.ok(o.contacts.length, "Threat variant requires actual sensor-delivered contacts, not truth injection");
    await c.step("planning", "turn:new-threat", async ({ call }) => {
      await call("situation", {}, "situation:planning");
      await call("inspect", { kind: "ship", id: o.own[0].id, facet: "defense" }, "inspect:ship/defense");
      for (const facet of ["summary", "fire-control", "acquisition", "picture"])
        await call("inspect", { kind: "contact", id: o.contacts[0].id, facet }, "inspect:contact");
      await call("ballistic_aim", { snapshotId: Play.snapshot(Play.commander(o)), shipId: o.own[0].id,
        point: { x: o.own[0].x + 1000, y: o.own[0].y }, coastSeconds: 60 }, "ballistic_aim");
      await call("report_game_defect", { summary: "Scripted audit stop; no actual game defect asserted.",
        observed: "This isolated capture fixture has collected the encounter tool surfaces.",
        expected: "End only this disposable audit fixture and capture the ordinary unfinished-stop receipt." });
    });
    await c.step("debrief", "debrief:unfinished", async ({ call }) => {
      const r = await lossless(call, await call("debrief_request", {}), "debrief_request");
      await call("submit_debrief", { reflection: reflection(r) });
    });
  } finally { await c.close(); await f.close(); }
}

async function captainSurfaces(pack, root) {
  const Orders = require("./captain-orders.js"), Officers = require("./officer-policy.cjs");
  const Providers = require("./officer-providers.cjs");
  const w = S.create(1573, 73, { budget: 25, rulesVersion: 21 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  for (const [i, hull] of w.ships.entries())
    Object.assign(hull, { layer: 0, x: -3000000 + i * 10000, y: 0, vx: 10, vy: 0 });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  require("./fleet-intelligence.js").settleBubbles(w);
  const ship = w.ships[0], native = recorder(pack, root, "ship");
  const program = { ...C.standingOrders(), orders: "Retain the assigned route; assess own delivered changes.",
    authority: { flightModes: ["coast", "burn", "orbit"], systems: ["sensor", "laser", "shield"],
      moduleMissions: true, communicate: true, separate: true, amendOrders: true },
    watch: { options: [{ id: "quiet-sensor", label: "Quiet sensor", chooseWhen: "Quiet emission supports the assigned route.",
      change: { systems: { sensor: { active: false } } } }],
    wakeWhen: [{ id: "text-check", condition: { type: "text", text: "Delivered evidence needs a captain review." } }] } };
  C.assign(ship, program);
  const packet = () => ({ ...C.observation(w, S, ship), standingOrders: ship.captain.program,
    fleetDirective: { program: ship.captain.program }, actions: [], events: ["orders"], hpLoss: 0 });
  let questionMode = "wake";
  const requests = [];
  const decision = Providers.decision1({ endpoint: "http://127.0.0.1:1/audit-no-network", model: "Decision1-audit",
    headers: async () => ({}), limiter: { acquire: async () => {} },
    fetch: async (url, options) => {
      const body = JSON.parse(options.body); requests.push(body);
      return Response.json({ answers: Object.fromEntries(Object.entries(body.questions).map(([id, q]) => [id, {
        type: "choice", choice: id.startsWith("wake-") ? "no" :
          questionMode === "wake" && q.criteria["wake-captain"] ? "wake-captain" :
          Object.keys(q.criteria).find(k => !["continue", "wake-captain", "captain"].includes(k)) || "continue",
      }])) });
    } });
  const strategy = Officers.officers({ decision, conversation: native.provider, conversationScope: "audit-fixture/a" });
  const context = p => ({ signal: AbortSignal.timeout(180000), tools: C.decisionTools(w, S, ship, p) });
  const decide = async p => {
    try { return await strategy.decide(p, context(p)); }
    catch (error) { native.check(); throw error; }
  };
  try {
    native.set("captain-decision", "decision", async ({ call, round }) => {
      const p = packet();
      await call("situation", {});
      await inspections(call, p, { captain: true, indexesOnly: true });
      await call("get_rules", { topic: "tactics" });
      round();
      await call("submit_decision", { reason: "Scripted receiver inspection; retain standing orders." });
    });
    let p = packet();
    await decide(p);
    await native.persona();
    await pack.prompt("prompt:decision1/questions", json(requests),
      "Decision1 watch; real admitted provider request bodies with receiver state, text-wake/duty questions and finite criteria. Local transport returns scripted choices.");
    native.set("captain-decision", "decision:facets", async ({ call, round }) => {
      await inspections(call, packet(), { captain: true, facetsOnly: true });
      await call("inspect", { kind: "ship", id: "not-delivered" }, "errors", "failure");
      await call("inspect", { kind: "board" }, "errors", "failure");
      await call("read_context_result", { resultId: "not-retained" }, "errors", "failure");
      round();
      await call("submit_decision", { reason: "Scripted facet/error capture; retain standing orders." });
    });
    p = packet(); await decide(p);
    native.set("captain-decision", "decision:orders", async ({ call, round }) => {
      const preview = await call("preview_orders", {});
      assert.ok(preview.rawAccess?.resultId);
      await call("read_context_result", { resultId: preview.rawAccess.resultId }, "preview_orders");
      round();
      const changes = [{ action: "coast" }, { action: "fire", settings: { enabled: false } }];
      await call("stage_actions", { changes });
      assert.equal((await call("stage_actions", { changes: [{ action: "reset" }] })).reset, true);
      await call("stage_actions", { changes });
      await call("open_program_editor", {});
      await call("revise_watch", { program: { reviewSeconds: 30 } });
      const friendly = packet().intelligence.friendly.find(s => s.id !== ship.id)?.id;
      assert.ok(friendly, "Captain message capture needs a real delivered friendly address");
      await call("stage_actions", { changes: [{ action: "message", to: friendly, text: "Audit fixture receiver message." },
        { action: "separate", moduleIds: [ship.inventory.find(m => m.type === "drive").id], childId: "a-audit-child" }] });
      round();
      await call("submit_decision", { reason: "Scripted capture of authorized staged fields; no model decision." });
    });
    p = packet();
    await decide(p);
    questionMode = "routine"; requests.length = 0;
    p = packet(); await strategy.decide(p, context(p));
    p = packet();
    p.standingOrders = { ...p.standingOrders, watch: { verbs: ["orbit", "point"], decisionSeconds: 60 } };
    p.fleetDirective = { program: p.standingOrders };
    await strategy.decide(p, context(p));
    const kinds = new Set(requests.flatMap(r => Object.keys(r.questions)));
    for (const kind of ["action"]) assert.ok(kinds.has(kind), `Missing Decision1 ${kind} prompt`);
    await pack.prompt("prompt:decision1/routine-action", json(requests),
      "Decision1 watch; one finite bound-action choice, including all legal targets, produced by the real policy and provider wire adapter.");
    questionMode = "wake";
    for (const [phase, task] of [
      ["captain-default", { defaultWake: [{ id: "own-alert", description: "Fixture own hardware review." }] }],
      ["captain-compilation", { compile: true, planning: true }],
      ["captain-compilation-in-turn", { compile: true }],
    ]) {
      p = packet();
      p.captainTask = task;
      if (task.defaultWake) {
        p.standingOrders = { ...C.standingOrders(), authority: { flightModes: [], systems: ["shield", "laser"] } };
        p.fleetDirective = { program: p.standingOrders };
      }
      native.set(phase, task.compile ? task.planning ? "planning-compilation" : "text-compilation" : "default-wake", async ({ call }) => {
        if (task.compile) {
          await call("open_program_editor", {});
          await call("revise_watch", { program: {} });
        }
        await call("submit_decision", { reason: "Scripted retain/compile fixture." });
      });
      await decide(p);
    }
    p = packet(); p.captainTask = { defaultWake: [{ id: "fixture-aid" }] };
    const aided = Officers.officers({ decision, conversation: native.provider, conversationScope: "audit-fixture/a",
      precompute: true, decisionPrecompute: true });
    native.set("captain-decision-aid", "decision-aid", async ({ call }) => {
      await call("inspect", { kind: "rules", facet: "facets" });
      await call("submit_decision", { optionId: "continue", reason: "Scripted receiver decision-aid capture." });
    });
    try { await aided.decide(p, context(p)); } finally { await aided.close(); }
    p = packet(); p.captainTask = { defaultWake: [{ id: "own-alert" }] };
    native.set("captain-decision", "incomplete-first-response", async ({ call }) => {
      await call("submit_decision", { reason: "Explicit completion after the bounded reminder." });
    }, { skipOnce: true });
    await decide(p);
    const bridge = await serveTools(Officers.toolsFor(packet(), context(packet())).tools, undefined, 2);
    try {
      await pack.prompt("prompt:captain/budget-exhaustion", bridge.completionReminder("ship-"),
        "Captain; production call-budget text and one incomplete-turn recovery reminder, without automatic submission.");
    } finally { await bridge.close(); }
    // Include the ACP cold/resume framing produced by its real adapter source, without a child agent/model.
    await pack.write("prompts/transport-scope.json", {
      sdk: "Final user messages above run through copilotSDK.run and serveTools. The injected client records them and calls the real callbacks.",
      acp: "Each linked .acp.txt came from the actual copilotACP.run session/prompt path and real HTTP tools/list; only its child connection is an in-memory recorder. This transport-only pass takes no game actions. No external process, native runtime or model runs. Commander/captain source personas appear in source identity.",
      decision1: "The production wireQuestions/ModelContext/transport path runs with an injected fetch; no external endpoint, model, authentication callback or provider SDK runs.",
    });
  } finally { await strategy.close(); }
}

async function campaignSurface(pack, root) {
  const f = await fixture(root), c = await controller(pack, root, f, { campaign: true });
  try {
    // Campaign only changes debrief contracts; stop a real fresh match without playing another round.
    await f.call("a", "concede", { phase: "deployment", turn: 0 });
    await c.step("debrief-campaign", "debrief:campaign", async ({ call }) => {
      const r = await lossless(call, await call("debrief_request", {}, "debrief_request"), "debrief_request");
      await call("submit_debrief", { reflection: reflection(r, true) }, "submit_debrief");
    });
  } finally { await c.close(); await f.close(); }
}

async function ordinarySurfaces(pack, root) {
  const f = await fixture(root, { experiment: false }), c = await controller(pack, root, f, { experiment: false });
  try {
    await deploy(c, f, { phase: "deployment-ordinary", promptName: "deployment:ordinary" });
    await c.step("planning-ordinary", "turn:ordinary", async ({ call }) => {
      const { snapshotId } = await call("situation", {});
      const hulls = (await f.call("a")).own.map(s => s.id);
      const { draftId } = await call("orders", { snapshotId, stage: true,
        changes: [{ hulls, actions: [{ action: "coast" }] }] });
      const validation = await call("validate_draft", { draftId, snapshotId, detail: true });
      const gap = validation.warnings.find(row => row.code === "NO_PREPARED_REFLEXES");
      const { tool, arguments: args } = gap.ships[0].correctiveCall;
      assert.equal(args.stage, true);
      assert.equal(args.draftId, draftId);
      const staged = await call(tool, args);
      assert.equal(staged.draftId, draftId);
      assert.ok(staged.revision > validation.revision);
      await call("concede", { snapshotId });
    });
  } finally { await c.close(); await f.close(); }
}

function contextText() {
  return `# Grader context

Commanders play Relic Run through game tools in one persistent SDK/ACP conversation; captains use ship tools for one receiver. SDK exposes namespace-name callbacks; ACP binds the shared MCP catalogue under that namespace. Review each stable ID for fitness-for-purpose and efficiency (target ≥9/10), preserving decisions and evidence. Grouped variants require a score that covers the weakest variant.

The optional Fischer planning clock defaults to 1200+90 through experimentMatchOptions. Only an attended, unsealed planning decision consumes it. Fixed planning grants the increment at the first decision and 600 s sync boundaries, not mid-window wakes. At zero the server retains standing orders and discards drafts; no defeat. The host keeps experiment deadlines out of the player's clock display and warnings. The developer measured about 118s/decision for Sol in r4 against a 90s increment, mostly native compaction. Historical planning contracts were about 339KB before tool-diet and 128KB after it. This pack measures current bytes, NOT model tokens, compaction time or gameplay latency. Tokens = ceil(UTF-8 bytes/4); image tokens and provider wire traffic remain unknown.

Hard constraints (AGENTS.md): use delivered own evidence only; never inject hidden truth into player input. Preserve complete evidence/intelligence behind lossless pages, finite budgets, typed command coverage and structured diagnostics with corrective calls. Humans and AI use the same commands; production and injected providers get identical toolsets. Drafts require player review and explicit normal sealing; no fast-submit/auto-seal. Captains get own hull, delivered bubble picture, directive and bounded authority, never fleet-wide truth or another captain's memory. Native SDK/ACP manage compaction: no manual compaction, rolling token gate, replacement session or READY turn. Keep receipt reconciliation and required same-session experiment debriefs. Preserve player autonomy; strategy advice remains optional. Do not remove intelligence to save tokens.

Capture method: no model runs. Production playerRuntime/officers render prompts. Injected SDK and ACP connections record both adapters' final messages and compare their actual native tool catalogues. SDK callbacks invoke the real authenticated localhost MCP bridge, validator and ResultStore; the transport-only ACP pass takes no game actions. Real HTTP game handlers validate/deploy/forecast/seal/resolve. A seeded physical carrier encounter supplies real own cargo and sensor-delivered threats, not a naturally played extraction. Scripted choices/reflections test formats; they do not count as player judgment or authentic AARs. Decision1 uses its production admission/wire/transport with a local injected fetch.

Scope: ordinary and experiment deployment/planning, experiment debrief with/without campaign, delegated/default/planning-compile/in-turn-compile and optional decision-aid captain contracts, watch choices, refusal/clock/error recovery. Each advertised tool has a native return; calls.json identifies success/failure and byte scope. Tool phases group identical variants. SDK/ACP cold/warm messages differ in tool-footer ordering; linked files retain both. The pack measures adapter output, not undocumented provider-internal framing. Random match/draft/result IDs and clock readings vary; stable item IDs, fixtures and source hashes support comparisons. Pack output contains no credentials; the generator removes disposable fixture credentials/archives after shutdown.
`;
}

async function generate({ out }) {
  out = path.resolve(out);
  await fs.mkdir(out, { recursive: true, mode: 0o700 });
  assert.deepEqual(await fs.readdir(out), [], "Refusing to overwrite an existing audit pack");
  const root = path.resolve(".test-work", "surface-audit-fixtures", crypto.randomUUID());
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const pack = new Pack(out);
  try {
    await readPublic(pack);
    await mainMatch(pack, path.join(root, "main"));
    await loadedMatch(pack, path.join(root, "loaded"));
    await captainSurfaces(pack, path.join(root, "captain"));
    await campaignSurface(pack, path.join(root, "campaign"));
    await ordinarySurfaces(pack, path.join(root, "ordinary"));
    const files = await Promise.all(SOURCES.map(async file => ({ file, sha256: digest(await fs.readFile(path.join(__dirname, file))) })));
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: __dirname, encoding: "utf8" }).trim();
    return await pack.finish({ commit, sourceHashes: files, noModel: true, seed: 1573, relicSeed: 73,
      rulesVersion: 21, budget: 25, nativeClient: "injected SDK/ACP connections; production adapters and localhost MCP handlers",
      limitations: ["Byte/token estimates are not provider tokenization.", "Seeded carrier encounter is initial fixture setup, not natural acquisition.",
        "Provider-internal framing/native tokenization is unavailable; no native SDK runtime or ACP process/model was launched.",
        "Scripted reflection schema submissions are format fixtures, not authentic player debriefs."] });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== "--out") {
    console.error("Usage: node agent-surface-audit.cjs --out EMPTY_DIRECTORY\nCapture current AI contracts/messages and real tool replies without a model. Output refuses overwrite.");
    process.exitCode = 2;
  } else generate({ out: args[1] }).then(summary => {
    console.log(JSON.stringify({ pack: path.resolve(args[1]), itemCount: summary.itemCount,
      phases: summary.contracts, largest: summary.largest.map(({ id, bytes, estimatedTokens }) => ({ id, bytes, estimatedTokens })) }, null, 2));
  }).catch(error => { console.error(error.stack); process.exitCode = 1; });
}
module.exports = { generate, Pack, fixture, controller, deploy };
