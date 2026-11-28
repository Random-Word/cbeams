"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { ModelContext, ResultStore, page, bytes } = require("../officer-context.cjs");
const { decision1, decisionLimits } = require("../officer-providers.cjs");
const { copilotModelLimits, serveTools } = require("../officer-acp.cjs");
const O = require("../officer-policy.cjs"), S = require("../system-model.js"), C = S.Captains;
const limits = { windowTokens: 100000, inputTokens: 90000, outputTokens: 10000, framingTokens: 1000, source: "test fixture" };
test("model windows reserve output and framing; exact upper-bound thresholds reject before delivery", () => {
  const context = new ModelContext("test", limits);
  assert.throws(() => new ModelContext("unknown", {}), { code: "CAPTAIN_CONFIGURATION" });
  assert.throws(() => new ModelContext("other", { ...limits, model: "test" }), { code: "CAPTAIN_CONFIGURATION" });
  const exact = "x".repeat(context.capacity - 2);
  context.assertRequests([exact]);
  assert.throws(() => context.assertRequests([exact + "x"]), { code: "CAPTAIN_INPUT_LIMIT" });
  context.assertRequests([exact]);
  const batch = new ModelContext("Decision-1", decisionLimits);
  batch.assertRequests(["x".repeat(20000), "x".repeat(20000)]);
  const unequal = batch.assertRequests(["x".repeat(24000), "x".repeat(23000)]);
  assert.ok(unequal.largestUpperBound <= unequal.limitBytes, "The largest request's reported limit accounts for its actual batch peers.");
  assert.throws(() => batch.assertRequests(["x".repeat(24000), "x".repeat(24000)]), { code: "CAPTAIN_INPUT_LIMIT" });
  const unicode = "\u{1f680}".repeat(7000);
  assert.ok(bytes(unicode) > unicode.length);
  assert.throws(() => batch.assertRequests([unicode]), { code: "CAPTAIN_INPUT_LIMIT" });
});
test("large tool results compact losslessly, preserve Unicode, and keep references receiver-local", () => {
  const context = new ResultStore(), other = new ResultStore();
  const original = { failure: { code: "PREDICTED_SURFACE_IMPACT" }, points: Array.from({ length: 80 }, (_, i) =>
    ({ i, text: "\u{1f680}\n\\\"".repeat(300) })) };
  const receipt = context.publish(original);
  assert.equal(receipt.compacted, true); assert.ok(bytes(receipt) <= 4096);
  assert.throws(() => other.readResult({ resultId: receipt.resultId }), { code: "CAPTAIN_STORED_RESULT_UNKNOWN" });
  function recover(path = []) {
    let result, offset = 0;
    do {
      const p = context.readResult({ resultId: receipt.resultId, path, offset });
      assert.ok(bytes(p) <= 4096);
      if (!p.kind) return p.value;
      result ??= p.kind === "array" ? [] : p.kind === "string" ? "" : {};
      if (p.kind === "string") result += p.value;
      else for (const item of p.items) result[item.key] = item.expand ? recover(item.path) : item.value;
      offset = p.nextOffset;
    } while (offset !== null);
    return result;
  }
  assert.deepEqual(recover(), original);
  assert.throws(() => page(original, { path: ["__proto__"] }), { code: "CAPTAIN_TOOL" });
  const wide = page({ ["x".repeat(5000)]: true });
  assert.equal(wide.kind, "keys");
  assert.deepEqual(wide.items[0].keyPath, [0]);
  assert.equal(page({ ["x".repeat(5000)]: true }, { keyPath: [0] }).value, true);
});
test("G39 oversized keys and oversized summaries page losslessly with forward progress", () => {
  const key = "🚀\\\"".repeat(2500), original = { [key]: { ["nested".repeat(900)]: "exact value" }, tail: 42 };
  const store = new ResultStore(), receipt = store.publish(original, 4096,
    { decisionBrief: { warnings: "warning ".repeat(1000) } });
  assert.ok(bytes(receipt) <= 4096);
  assert.equal(receipt.omittedSummaryFields, 1);
  assert.equal(receipt.page.kind, "keys");
  let text = "", offset = 0;
  do {
    const p = store.readResult({ resultId: receipt.resultId, keyPath: [0], key: true, offset });
    assert.ok(bytes(p) <= 4096); assert.ok(p.value.length > 0);
    text += p.value; offset = p.nextOffset;
  } while (offset !== null);
  assert.equal(text, key);
  const nested = store.readResult({ resultId: receipt.resultId, keyPath: [0] });
  assert.equal(nested.kind, "keys");
  assert.equal(store.readResult({ resultId: receipt.resultId, keyPath: [0, 0] }).value, "exact value");
  assert.equal(store.readResult({ resultId: receipt.resultId, keyPath: [1] }).value, 42);
  assert.ok(bytes(store.publish(original, 512)) <= 512, "the smallest permitted publication still advances");
});
test("G39 successful seal receipts survive projection, paging and result-checkpoint failures without a second mutation", async () => {
  for (const stage of ["projection", "paging", "checkpoint"]) {
    const context = new ResultStore(); let mutations = 0;
    const failure = () => { throw Object.assign(new Error("fixture result publication"), { code: "CAPTAIN_INPUT_LIMIT" }); };
    if (stage === "paging") context.publish = failure;
    if (stage === "checkpoint") context.checkpoint = failure;
    const acceptedReceipt = { accepted: true, action: "orders", turn: 4, hash: "e".repeat(64) };
    const tools = { seal_draft: { mutating: true, completion: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      ...(stage === "projection" ? { project: failure } : {}),
      call: async () => { mutations++; return { accepted: true, acceptedReceipt, ["x".repeat(5000)]: "details".repeat(1000) }; } } };
    const bridge = await serveTools(tools, AbortSignal.timeout(10000), 4, context);
    try {
      const response = await (await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "seal_draft", arguments: {} } }) })).json();
      assert.notEqual(response.result.isError, true);
      const result = JSON.parse(response.result.content[0].text);
      assert.equal(result.accepted, true);
      assert.deepEqual(result.acceptedReceipt, acceptedReceipt);
      assert.equal(result.resultPublication.stage, stage);
      assert.ok(bytes(result) <= 4096);
      assert.equal(mutations, 1);
    } finally { await bridge.close(); }
  }
});
test("fixed-limit stateless admission does not accumulate across separate requests", () => {
  const context = new ModelContext("test", limits);
  for (let i = 0; i < 100; i++) context.assertRequests(["x".repeat(20000)]);
  assert.equal(context.account, undefined);
  assert.equal(context.observeUsage, undefined);
});
test("result store restores old IDs but ignores all obsolete conversation counters", () => {
  const context = new ResultStore({ context: { usedUpperBound: "invalid", windowTokens: 1 },
    results: [["result-5", { exact: "🚀".repeat(10000) }]] });
  assert.equal(context.readResult({ resultId: "result-5", path: ["exact"] }).kind, "string");
  for (let i = 0; i < 100; i++) assert.deepEqual(context.publish({ value: "x".repeat(3000) }), { value: "x".repeat(3000) });
  assert.equal(context.stats().nativeManaged, true);
  assert.equal(context.account, undefined);
});
test("bounded pages inline complete orders rather than spending calls on small subtrees", () => {
  const program = { orders: "Preserve the retrieval mission. ".repeat(25),
    authority: { systems: ["sensor", "shield"] }, watch: { escalations: [{ when: "damage", description: "Defend." }] } };
  const directive = { program, flight: { mode: "sequence", legs: [{ mode: "coast", duration: 600 }] } };
  const result = page({ fleetDirective: directive, standingOrders: program });
  assert.ok(bytes(result) <= 4096);
  assert.equal(result.nextOffset, null);
  assert.deepEqual(result.items.map(item => item.value), [directive, program]);
  assert.ok(result.items.every(item => !item.expand));
  assert.throws(() => new ResultStore().readResult(null), { code: "CAPTAIN_TOOL" });
});
test("Copilot context discovery uses the exact model and refuses missing or unknown limits", async () => {
  const request = async (_, options) => {
    assert.equal(options.redirect, "error");
    return Response.json({ data: [{ id: "test", capabilities: { type: "chat", tokenizer: "o200k_base",
      limits: { max_context_window_tokens: 1000000, max_prompt_tokens: 872000, max_output_tokens: 128000 } } }] });
  };
  const found = await copilotModelLimits("test", { COPILOT_GITHUB_TOKEN: "fixture" }, undefined, request);
  assert.equal(new ModelContext("test", found).limits.windowTokens, 1000000);
  await assert.rejects(copilotModelLimits("other", { COPILOT_GITHUB_TOKEN: "fixture" }, undefined, request),
    { code: "CAPTAIN_CONFIGURATION" });
  await assert.rejects(copilotModelLimits("test", {}, undefined, request), { code: "CAPTAIN_CONFIGURATION" });
});
test("watch compaction fits large received histories without changing directive or source evidence", () => {
  const w = S.create(1573, 12, { rulesVersion: 19 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const ship = w.ships[0], p = { ...C.observation(w, S, ship), standingOrders: C.standingOrders(), events: ["contacts"], actions: [], hpLoss: 0 };
  p.contacts = Array.from({ length: 1000 }, (_, i) => ({ id: `contact-${i}`, layer: 0, x: i, y: 0,
    vx: 0, vy: 0, epoch: 0, provenance: { evidenceId: `e-${i}`, originId: "ally", arrivedAt: 0 } }));
  p.intelligence.messages = Array.from({ length: 100 }, (_, i) => ({ id: i, text: "x".repeat(2000), epoch: i }));
  p.intelligence.survey = { mobile: { tracklets: [{ observerId: ship.id,
    rays: Array.from({ length: 100 }, (_, i) => ({ epoch: i, evidenceId: "x".repeat(300) })) }],
    tracks: [{ id: "cargo-local", epoch: 99, positionSigma: 200 }] } };
  const before = C.hash(p);
  const provider = decision1({ endpoint: "http://localhost/test", model: "Decision-1", headers: async () => ({}) });
  const prepared = provider.prepare({ states: O.watchStates(p), questions: {
    duty: { instructions: "Choose", options: { continue: "Continue", captain: "Escalate" } },
    verb: { instructions: "Choose", options: { continue: "Continue", point: "Point" } },
  } });
  assert.ok(prepared.state.contextCompaction.omittedContacts > 0);
  assert.ok(prepared.state.contextCompaction.omittedMessages > 0);
  const directive = prepared.state.fleetDirective;
  assert.deepEqual(directive.program?.sameAs === "standingOrders" ? { ...directive, program: prepared.state.standingOrders } : directive,
    p.fleetDirective);
  assert.deepEqual(prepared.state.standingOrders, p.standingOrders);
  assert.deepEqual(prepared.state.intelligence.survey.mobile.tracks, p.intelligence.survey.mobile.tracks);
  assert.equal(prepared.state.intelligence.survey.mobile.tracklets[0].rays, undefined);
  assert.deepEqual(prepared.state.intelligence.omittedSurveyEvidence, [
    { path: ["intelligence", "survey", "mobile", "tracklets", "0", "rays"], count: 100 },
  ]);
  assert.equal(C.hash(p), before);
  assert.ok(prepared.usage.totalUpperBound <= 64000);
  p.fleetDirective.program.orders = "x".repeat(100000);
  assert.throws(() => provider.prepare({ states: O.watchStates(p), questions: {
    duty: { instructions: "Choose", options: { continue: "Continue", captain: "Escalate" } },
  } }), { code: "CAPTAIN_INPUT_LIMIT" });
});
const { g15CapturePacket, g15Program } = require("./fixtures/g15-capture-watch.cjs");
// Runs the real Decision1 request preparation through officers.decide.
async function consult(packet) {
  const real = decision1({ endpoint: "http://localhost/test", model: "Decision-1", headers: async () => ({}) });
  const routing = [], asked = [];
  const strategy = O.officers({
    decision: { id: "decision1-prepare", version: "1", prepare(request) { const prepared = real.prepare(request); asked.push(prepared); return prepared; },
      async choose({ questions }) { return Object.fromEntries(Object.keys(questions).map(id => [id, { choice: "continue" }])); } },
    conversation: { id: "unused", version: "1", async run() { throw new Error("unreachable"); } } });
  await strategy.decide({ ...packet, actions: [] }, { recordRouting: r => routing.push(structuredClone(r)) });
  return { routing, asked };
}
test("G15 regression: a capture hull's watch under fire is consulted with its exact commander program", async () => {
  for (const options of [{}, { damage: false }]) {
    const packet = g15CapturePacket(options), before = C.hash(packet);
    assert.ok(bytes(packet) > 300000, "The receiver packet itself is far larger than the model window.");
    const { routing, asked } = await consult(packet);
    assert.notEqual(routing.at(-1).reason, "choice-input-unavailable");
    assert.ok(routing.some(r => r.choiceInvoked), "Decision1 was consulted.");
    for (const prepared of asked) {
      assert.ok(prepared.usage.largestUpperBound <= prepared.usage.limitBytes);
      assert.deepEqual(prepared.state.standingOrders, packet.standingOrders, "Orders, options and authority are never shortened.");
      const directive = prepared.state.fleetDirective;
      assert.deepEqual(directive.program?.sameAs === "standingOrders" ? prepared.state.standingOrders : directive.program,
        packet.fleetDirective.program);
      assert.ok(prepared.state.contextCompaction.omittedContacts > 0, "Omissions are counted, not silent.");
      const contacts = prepared.state.contacts.rows || prepared.state.contacts;
      assert.ok(contacts.length > 0 && contacts.length <= 32, "The nearest delivered contacts remain.");
    }
    const ids = Object.keys(asked[0].questions?.action?.options || asked[0].state.actionCatalogue?.offered?.reduce((o, a) => ({ ...o, [a.choiceId]: 1 }), {}) || {});
    assert.ok(ids.includes("protect") || routing.at(-1).catalogue.omitted.some(o => o.id === "protect" &&
      ["surface-collision", "surface-forecast-unavailable"].includes(o.reason)));
    assert.ok(ids.includes("resume-fire"), "Weapons-free posture is available before a firing solution; physical firing gates remain authoritative.");
    assert.ok(!ids.includes("resume-work"), "an already active capture is not offered a restart");
    assert.equal(C.hash(packet), before, "Compaction never edits the receiver's evidence.");
  }
});
test("watch input fits for any admitted program, however large the receiver's delivered history", async () => {
  const stress = { tracks: 500, bearings: 120, fireTargets: 500, events: 50, alerts: 30, friendly: 30, candidates: 40,
    messages: 200, operations: 200, cargo: 40, bodies: 60 };
  // Grow the commander's own program to the largest that authoring admission accepts.
  const grown = n => { const p = g15Program(); p.orders = "o".repeat(n);
    p.watch.options = Array.from({ length: 4 }, (_, i) => { const o = p.watch.options[i % 3];
      return { ...o, id: `${o.id}-${i}`, chooseWhen: o.chooseWhen.padEnd(1000, ".") }; }); return p; };
  const directive = p => ({ ...g15CapturePacket({ program: p }).fleetDirective, program: p });
  let low = 1, high = 4000;
  assert.ok(O.programFit(grown(low), { directive: directive(grown(low)) }).fits);
  while (low < high) { const mid = Math.ceil((low + high) / 2); if (O.programFit(grown(mid), { directive: directive(grown(mid)) }).fits) low = mid; else high = mid - 1; }
  const largest = grown(low);
  assert.ok(low > 1 && low < 4000, "The admission bound, not the schema limit, sizes this program.");
  {
    const rejected = O.programFit(grown(low + 1), { directive: directive(grown(low + 1)) });
    assert.equal(rejected.fits, false);
    assert.deepEqual(rejected.issues[0].fields.slice(0, 2).map(f => f.path).sort(), ["orders", "watch.options"]);
    assert.equal(rejected.issues[0].overBy, 1);
  }
  const packet = g15CapturePacket({ ...stress, program: largest });
  const { routing, asked } = await consult(packet);
  assert.notEqual(routing.at(-1).reason, "choice-input-unavailable");
  assert.ok(asked.length && asked.every(p => p.usage.largestUpperBound <= p.usage.limitBytes));
  assert.equal(asked[0].state.standingOrders.orders, largest.orders);
  // The guaranteed tier's receiver-dependent remainder stays within the admission reserve.
  const aided = { ...packet, decisionAid: require("../officer-decision-aid.cjs").build(packet, O.catalogue(packet)) };
  const core = [...O.watchStates(aided)].at(-1);
  assert.equal(core.level, "minimal-core");
  assert.ok(bytes(core.state) - O.programFit(largest, { directive: packet.fleetDirective }).programStateBytes <= O.RECEIVER_RESERVE_BYTES);
});
test("authoring admission reports per-field Decision1 budgets for programs that cannot fit", () => {
  const p = g15Program(), wake = i => ({ id: `text-${i}`, condition: { type: "text", text: "A delivered enemy approaches the site." } });
  assert.equal(O.programFit(p, { directive: { program: p } }).fits, true);
  const texts = { ...p, watch: { ...p.watch, wakeWhen: [...p.watch.wakeWhen, ...[1, 2, 3, 4].map(wake)] } };
  const many = O.programFit(texts, { directive: { program: texts } });
  assert.equal(many.fits, true);
  assert.equal(many.reviews[0].requests, 1, "Independent text/action questions share one admitted envelope.");
  const issues = O.commandProgramIssues({ groups: [{ shipIds: ["a-1"], captain: { ...p, orders: "x".repeat(4000),
    watch: { ...p.watch, options: Array.from({ length: 16 }, (_, i) => ({ ...p.watch.options[i % 3], id: `o${i}`, chooseWhen: "w".repeat(1000) })) } } }] },
  () => ({ id: "a-1", flight: { mode: "coast" }, systems: {} }));
  assert.equal(issues[0].code, "CAPTAIN_INPUT_LIMIT");
  assert.equal(issues[0].shipId, "a-1");
  assert.equal(issues[0].path, "groups[0].captain");
  assert.equal(issues[0].fields[0].path, "groups[0].captain.watch.options");
  assert.ok(issues[0].actual > issues[0].budget && issues[0].overBy === issues[0].actual - issues[0].budget);
});
test("MCP bounds every result, including forecasts, and pages rather than discarding them", async () => {
  const context = new ResultStore(), controller = new AbortController();
  const bridge = await serveTools({ preview_orders: { description: "Forecast", inputSchema: { type: "object" },
    call: async () => ({ failure: "surface-impact", points: Array.from({ length: 1000 }, (_, x) => ({ x, time: x })) }) } },
  controller.signal, 4, context);
  try {
    const call = async (name, args = {}) => (await (await fetch(bridge.config.url, { method: "POST",
      headers: { ...bridge.config.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json()).result;
    const response = await call("preview_orders");
    const compact = JSON.parse(response.content[0].text);
    assert.deepEqual(JSON.parse(response.content[1].text), { remainingToolCalls: 3 });
    assert.equal(compact.compacted, true);
    const detail = JSON.parse((await call("read_context_result", { resultId: compact.resultId, path: ["failure"] })).content[0].text);
    assert.equal(detail.value, "surface-impact");
    assert.ok(context.stats().publishedBytes > 0);
    assert.deepEqual(bridge.calls.map(call => call.status), ["ok", "ok"]);
  } finally { await bridge.close(); }
});
test("compact captain forecasts retain exact raw samples behind lossless receiver-local pages", async () => {
  const store = new ResultStore(), points = Array.from({ length: 181 }, (_, i) =>
    ({ time: i, x: i * i, y: i, vx: 2 * i, vy: 1, layer: 0, segment: 0 }));
  const Play = require("../play-state.js"), forecast = { start: 0, horizon: 180, paths: [{ id: "own", points }] };
  const bridge = await serveTools({ preview: { description: "Receiver forecast", inputSchema: { type: "object" },
    project: Play.compactAgentPreview, call: async () => forecast } }, AbortSignal.timeout(5000), 4, store);
  try {
    const response = await (await fetch(bridge.config.url, { method: "POST", headers: {
      ...bridge.config.headers, "Content-Type": "application/json" }, body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "preview", arguments: {} } }) })).json();
    const compact = JSON.parse(response.result.content[0].text);
    assert.ok(bytes(compact) <= 4096);
    assert.deepEqual(store.results.get(compact.rawAccess.resultId), forecast);
    const exact = store.readResult({ resultId: compact.rawAccess.resultId, path: ["paths", "0", "points", "180"] });
    assert.equal(exact.items.find(item => item.key === "x").value, 32400);
  } finally { await bridge.close(); }
});
test("tool availability follows lifecycle rather than native token metadata", async () => {
  const context = new ResultStore(), controller = new AbortController();
  let observations = 0;
  const bridge = await serveTools({ observe: { description: "Private ship state", inputSchema: { type: "object" },
    call: async () => { observations++; return { privateState: true }; } } }, controller.signal, 4, context);
  try {
    const call = async () => (await (await fetch(bridge.config.url, { method: "POST",
      headers: { ...bridge.config.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "observe" } }) })).json()).result;
    assert.equal(JSON.parse((await call()).content[0].text).privateState, true);
    assert.equal(observations, 1);
    await bridge.deactivate();
    assert.equal((await call()).isError, true);
    assert.equal(observations, 1);
  } finally { await bridge.close(); }
});
test("modern MCP subscriptions acknowledge and refresh phase schemas on the same connection", async () => {
  const signal = new AbortController(), bridge = await serveTools({
    inspect: { description: "Current phase", inputSchema: { type: "object" }, call: async () => ({ own: true }) },
  }, signal.signal);
  let reader;
  const post = (method, params, id = 1) => fetch(bridge.config.url, { method: "POST",
    headers: { ...bridge.config.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  try {
    const discovered = await (await post("server/discover")).json();
    assert.equal(discovered.result.capabilities.tools.listChanged, true);
    const subscription = await post("subscriptions/listen", { notifications: { toolsListChanged: true } }, 17);
    reader = subscription.body.getReader();
    assert.match(Buffer.from((await reader.read()).value).toString(), /notifications\/subscriptions\/acknowledged/);
    await bridge.deactivate();
    const stopped = await (await post("tools/call", { name: "inspect" })).json();
    assert.equal(JSON.parse(stopped.result.content[0].text).code, "CAPTAIN_ABORTED");
    await bridge.update({ submit_debrief: { description: "Reflection only", inputSchema: { type: "object" },
      call: async () => ({ saved: true }) } }, signal.signal);
    const notification = Buffer.from((await reader.read()).value).toString();
    assert.match(notification, /notifications\/tools\/list_changed/);
    assert.match(notification, /subscriptionId":17/);
    const listed = await (await post("tools/list")).json();
    assert.deepEqual(listed.result.tools.map(t => t.name), ["submit_debrief", "read_context_result"]);
    assert.equal(bridge.refreshed, true);
    assert.equal((await (await post("tools/call", { name: "inspect" })).json()).result.isError, true);
  } finally { await reader?.cancel(); await bridge.close(); }
});
test("live catalogs refresh after rejected calls and fail closed if native replacement fails", async () => {
  let phase = "deployment", replacements = 0;
  const catalog = () => ({ inspect: { description: phase, inputSchema: { type: "object" }, call: async () => {
    phase = phase === "deployment" ? "planning" : "deployment";
    throw Object.assign(new Error("Phase changed before validation."), { code: "INVALID_COMMAND",
      warnings: [{ code: "IDLE_CONTINUE", blocking: false, shipIds: ["own-1"] }] });
  } } });
  const bridge = await serveTools(catalog(), AbortSignal.timeout(5000), 16, undefined, undefined, catalog, async () => {
    if (++replacements === 2) throw Object.assign(new Error("Replacement failed."), { code: "CAPTAIN_CONFIGURATION" });
  });
  const post = async (method, params) => (await (await fetch(bridge.config.url, { method: "POST",
    headers: { ...bridge.config.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
  try {
    const rejected = JSON.parse((await post("tools/call", { name: "inspect" })).content[0].text);
    assert.equal(rejected.code, "INVALID_COMMAND");
    assert.deepEqual(rejected.warnings, [{ code: "IDLE_CONTINUE", blocking: false, shipIds: ["own-1"] }]);
    assert.equal((await post("tools/list")).tools.find(t => t.name === "inspect").description, "planning");
    assert.equal(bridge.calls.length, 1);
    assert.equal(JSON.parse((await post("tools/call", { name: "inspect" })).content[0].text).code, "CAPTAIN_CONFIGURATION");
    assert.throws(() => bridge.check(), { code: "CAPTAIN_CONFIGURATION" });
    assert.equal(JSON.parse((await post("tools/call", { name: "inspect" })).content[0].text).code, "CAPTAIN_ABORTED");
  } finally { await bridge.close(); }
});
test("MCP request decoding preserves Unicode split across network chunks", async () => {
  const http = require("node:http"), text = "🚀".repeat(1000);
  const bridge = await serveTools({ inspect: { description: "Echo fixture", inputSchema: { type: "object" },
    call: async args => args } }, AbortSignal.timeout(5000));
  try {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "inspect", arguments: { text } } }));
    const split = body.indexOf(Buffer.from("🚀")) + 1;
    const result = await new Promise((resolve, reject) => {
      const req = http.request(bridge.config.url, { method: "POST", headers: {
        ...bridge.config.headers, "Content-Type": "application/json" } }, res => {
        const chunks = []; res.on("data", c => chunks.push(c));
        res.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString())));
      });
      req.on("error", reject); req.write(body.subarray(0, split)); setImmediate(() => req.end(body.subarray(split)));
    });
    assert.equal(JSON.parse(result.result.content[0].text).text, text);
  } finally { await bridge.close(); }
});
test("real MCP errors preserve diagnostics and concrete recovery across selectors, pages, forecasts, transport and quotas", async () => {
  const context = new ResultStore();
  const bridge = await serveTools({
    inspect: { description: "Named inspect", inputSchema: { type: "object", properties: { kind: { enum: ["ship", "flight"] } },
      required: ["kind"], additionalProperties: false },
    call: async () => { throw Object.assign(new Error("Unknown own ship."), { code: "INVALID_COMMAND",
      issues: [{ path: "id", code: "UNKNOWN_SHIP", alternatives: ["own-1"], message: "Choose an own ID.", recovery: "Inspect kind:ship without id, then use own-1." }] }); } },
    preview: { description: "Bounded forecast", inputSchema: { type: "object" },
      call: async () => { throw Object.assign(new Error("Forecast did not converge within this horizon."), {
        code: "CAPTAIN_GUIDANCE", path: "flight", issues: [{ path: "flight.timeout", residual: 123,
          message: "Horizon exhausted.", recovery: "Change the horizon or flight and preview again; this is not proof of physical impossibility." }] }); } },
    recovery_status: { description: "Own receipts", inputSchema: { type: "object" },
      call: async () => { throw Object.assign(new Error("Response lost; acceptance is unknown."), { code: "PLAYER_TRANSPORT", httpStatus: 503 }); } },
    large_error: { description: "Complete diagnostics", inputSchema: { type: "object" },
      call: async () => { throw Object.assign(new Error("Multiple invalid legs."), { code: "INVALID_COMMAND",
        issues: Array.from({ length: 100 }, (_, i) => ({ path: `flight.legs[${i}]`, message: "x".repeat(100),
          recovery: "Correct this leg before validation." })) }); } },
    submit_decision: { completion: true, description: "Complete", inputSchema: { type: "object" }, call: async () => ({ submitted: true }) },
  }, AbortSignal.timeout(10000), 12, context);
  try {
    const rpc = async (name, args = {}) => (await (await fetch(bridge.config.url, { method: "POST",
      headers: { ...bridge.config.headers, "Content-Type": "application/json" }, body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
      }) })).json()).result;
    for (const [name, args, code] of [
      ["unknown", {}, "CAPTAIN_TOOL"], ["inspect", { kind: "bad" }, "INVALID_COMMAND"],
      ["inspect", { kind: "ship" }, "INVALID_COMMAND"], ["preview", {}, "CAPTAIN_GUIDANCE"],
      ["recovery_status", {}, "PLAYER_TRANSPORT"], ["read_context_result", { resultId: "missing" }, "CAPTAIN_STORED_RESULT_UNKNOWN"],
    ]) {
      const response = await rpc(name, args);
      assert.equal(response.isError, true);
      const error = JSON.parse(response.content[0].text);
      assert.equal(error.code, code);
      assert.ok(error.message && error.recovery);
      assert.equal(typeof error.remainingToolCalls, "number");
      if (name === "preview") {
        assert.equal(error.path, "flight");
        assert.equal(error.issues[0].residual, 123);
        assert.match(error.recovery, /not proof/);
      }
      if (name === "recovery_status") {
        assert.equal(error.httpStatus, 503);
        assert.match(error.recovery, /Do not resend/);
      }
    }
    const large = JSON.parse((await rpc("large_error")).content[0].text);
    assert.equal(large.compacted, undefined);
    assert.equal(large.issueCount, 100);
    assert.equal(large.code, "INVALID_COMMAND");
    assert.equal(large.diagnostics.tool, "read_context_result");
    assert.ok(Buffer.byteLength(JSON.stringify(large)) <= 4096);
    const exact = JSON.parse((await rpc("read_context_result", { ...large.diagnostics.arguments, limit: 2 })).content[0].text);
    assert.equal(exact.total, 100);
    assert.equal(exact.items[0].value.path, "flight.legs[0]");
    while (bridge.calls.length < 10) await rpc("inspect", { kind: "ship" });
    const lateError = JSON.parse((await rpc("large_error")).content[0].text);
    assert.equal(lateError.compacted, undefined);
    assert.match(lateError.recovery, /Only the reserved submit_decision/);
    assert.doesNotMatch(lateError.recovery, /read_context_result/);
    const reserved = JSON.parse((await rpc("preview")).content[0].text);
    assert.equal(reserved.code, "CAPTAIN_TOOL_BUDGET");
    assert.equal(reserved.remainingToolCalls ?? lateError.remainingToolCalls, 1);
    assert.match(reserved.recovery, /submit_decision/);
    assert.equal((await rpc("submit_decision")).isError, undefined);
    const exhausted = JSON.parse((await rpc("inspect", { kind: "ship" })).content[0].text);
    assert.equal(exhausted.remainingToolCalls, 0);
    assert.match(exhausted.recovery, /no calls remain/);
  } finally { await bridge.close(); }
});
test("MCP protocol errors provide corrective actions without exposing broker credentials", async () => {
  const bridge = await serveTools({}, AbortSignal.timeout(5000));
  try {
    const post = async (body, headers = bridge.config.headers) => fetch(bridge.config.url, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body,
    });
    for (const body of ["{", "[]", '{"jsonrpc":"1.0","id":1}']) {
      const response = await post(body);
      assert.equal(response.status, 400);
      const error = (await response.json()).error;
      assert.ok(error.code && error.message && error.recovery);
    }
    for (const id of [{ nested: "not-an-id" }, "x".repeat(129), 1.5]) {
      const response = await post(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" }));
      assert.equal(response.status, 400);
      assert.match((await response.json()).error.recovery, /short unique request ID/);
    }
    await post(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "x".repeat(200) }));
    assert.ok(bridge.diagnostics().methods.every(method => method.length <= 96));
    const denied = await post('{"jsonrpc":"2.0","id":1,"method":"tools/list"}', {});
    assert.equal(denied.status, 403);
    const error = (await denied.json()).error;
    assert.match(error.recovery, /Operator/);
    assert.equal(JSON.stringify(error).includes(bridge.config.headers.Authorization), false);
    const unsupported = await (await post('{"jsonrpc":"2.0","id":1,"method":"not-supported"}')).json();
    assert.match(unsupported.error.data.recovery, /tools\/list/);
  } finally { await bridge.close(); }
});
test("stopped callback gates and errors stay bounded without conversation accounting", async () => {
  const context = new ResultStore(), cancel = new AbortController();
  let reads = 0;
  const bridge = await serveTools({ inspect: { description: "Own private state", inputSchema: { type: "object" },
    call: async () => { reads++; return { private: true }; } } }, cancel.signal, 4, context);
  try {
    const call = async () => (await (await fetch(bridge.config.url, { method: "POST",
      headers: { ...bridge.config.headers, "Content-Type": "application/json" }, body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "inspect", arguments: {} },
      }) })).json());
    cancel.abort();
    const error = (await call()).error;
    assert.equal(error.code, "CAPTAIN_ABORTED");
    assert.ok(error.recovery);
    assert.equal(reads, 0);
    assert.equal((await call()).error.code, "CAPTAIN_ABORTED");
    assert.equal(reads, 0);
    bridge.check();
  } finally { await bridge.close(); }
});
test("G14 regression: Decision1 combat reviews with hundreds of retained hypotheses fit under half the input limit", async () => {
  const w = S.create(1573, 12, { rulesVersion: 19 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const ship = w.ships.find(s => s.side === "b");
  const intel = require("../fleet-intelligence.js").ensure(ship);
  const digest = i => (i * 2654435761 >>> 0).toString(16).padStart(8, "0").repeat(8);
  const lineage = n => Array.from({ length: n }, (_, i) => ({ observerId: `b-${1 + i % 14}`, trackId: `contact-b-${1 + i % 14}-${i}` }));
  const covariance = [[1234.567891, 12.3456789, 0.123456, 0.0123], [12.3456789, 1234.567891, 0.0123, 0.123456],
    [0.123456, 0.0123, 3.21987654, 0.001234], [0.0123, 0.123456, 0.001234, 3.21987654]];
  const hypothesis = i => ({ id: `contact-${ship.id}-${i}`, kind: i % 3 ? "ranged" : "bearing", layer: 1,
    x: 104512.123456789 + i * 977.31, y: -3001.987654321 - i * 311.7, vx: 12.3456789, vy: -4.987654321, epoch: 500 + i % 60,
    receivedAt: 560, deliveredAt: 560, positionSigma: 41.23456789, velocitySigma: 0.7654321, covariance,
    confidence: .8765, bearing: 1.234567891, bearingSigma: .0123456789,
    sourceId: `b-${1 + i % 14}`, exposureId: `exposure-${digest(i)}`, scanId: `scan-${i}`,
    evidenceIds: Array.from({ length: 12 }, (_, j) => digest(i * 31 + j)), lineage: lineage(i % 7 ? 20 : 120),
    measurement: { bearing: 1.234567891, range: 98765.4321, snr: 12.3456789, receiverX: 1234.5678, receiverY: 8765.4321 },
    provenance: { evidenceId: digest(i), originId: `b-${1 + i % 14}`, observedAt: 500, arrivedAt: 560, digest: digest(i + 1) } });
  for (let i = 0; i < 300; i++) intel.contacts[`contact-${ship.id}-${i}`] = hypothesis(i);
  intel.retiredContacts = Object.fromEntries(Array.from({ length: 60 }, (_, i) =>
    [`retired-${i}`, { ...hypothesis(1000 + i), id: `retired-${i}`, lineage: lineage(200), supersededBy: `contact-${ship.id}-0`, retiredAt: 400 }]));
  intel.contactAliases = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`retired-${i}`, `contact-${ship.id}-0`]));
  for (let i = 0; i < 40; i++) intel.operations[`op-${i}`] = { id: `op-${i}`, kind: "sensor", shipId: `b-${1 + i % 14}`,
    epoch: 10 * i, provenance: { originId: `b-${1 + i % 14}`, digest: digest(i) }, note: "x".repeat(120) };
  for (let i = 1; i <= 14; i++) intel.friendly[`b-${i}`] = { id: `b-${i}`, name: `Hull ${i}`, layer: 1, x: i * 1000.123456, y: 2.5,
    vx: 1.23456789, vy: 2.3456789, epoch: 590, provenance: { originId: `b-${i}`, observedAt: 590, arrivedAt: 591, digest: digest(i) } };
  const candidates = Array.from({ length: 30 }, (_, i) => ({ bodyId: `moon-${i}`, score: 0.123456789 * i, evidenceIds: [digest(i)] }));
  intel.survey = { bodies: { identification: { candidates }, anchored: { candidates, identification: { candidates } }, candidates } };
  const orders = "Hold the flank and shield the extractor; break off only when the shield bank fails. ".repeat(8);
  const program = { ...C.standingOrders(), orders, reviewSeconds: 5, authority: { flightModes: [], systems: ["laser", "shield"] },
    watch: { options: Array.from({ length: 4 }, (_, i) => ({ id: `option-${i}`, label: `Option ${i}`,
      chooseWhen: "Enemy fire is incoming and the shield bank is below half of capacity. ".repeat(2),
      change: { systems: i % 2 ? { laser: { enabled: false } } : { shield: { enabled: true } } } })) } };
  C.assign(ship, program);
  const packet = { ...C.observation(w, S, ship), standingOrders: ship.captain.program, events: ["damage"], hpLoss: 3,
    actions: [], alerts: [], urgent: false };
  const real = decision1({ endpoint: "http://localhost/test", model: "Decision-1", headers: async () => ({}) });
  let prepared;
  const decision = { id: real.id, version: real.version, context: real.context,
    prepare: request => (prepared = real.prepare(request)), choose: async () => ({ action: { choice: "continue" } }) };
  const conversation = { id: "unused", version: "1", run: async () => { throw new Error("not invoked"); } };
  const routing = [];
  const result = await O.officers({ decision, conversation }).decide(packet, { recordRouting: r => routing.push(r.reason) });
  assert.equal(result.kind, "continue");
  assert.equal(routing.at(-1), "choice-retained-orders");
  assert.ok(prepared.usage.largestUpperBound <= real.context.capacity * .5,
    `${prepared.usage.largestUpperBound} bytes exceeds half of ${real.context.capacity}`);
  assert.deepEqual(prepared.state.standingOrders, packet.standingOrders);
  const directive = prepared.state.fleetDirective;
  assert.deepEqual(directive.program?.sameAs === "standingOrders" ? { ...directive, program: prepared.state.standingOrders } : directive,
    packet.fleetDirective);
  const compaction = prepared.state.contextCompaction;
  const totalContacts = compaction.contactCount ?? prepared.state.intelligence.contactCount;
  assert.equal(totalContacts, 300);
  assert.equal(totalContacts - prepared.state.contacts.rows.length, compaction.omittedContacts);
  assert.equal(prepared.state.intelligence.retiredContacts, undefined);
  assert.equal(prepared.state.intelligence.retiredContactCount, 60);
  assert.equal(compaction.access, undefined, "Interpretation instructions appear once per invocation.");
});
test("routine officer choices reference the own timeline without copying its history or losing active work clocks", () => {
  const w = S.create(1573, 12, { rulesVersion: 19 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const ship = w.ships.find(s => s.side === "a"), packet = C.observation(w, S, ship);
  packet.own.captainTrace = { entries: [{ at: 0, id: "return", status: "resume-blocked", reason: "NO_PROPULSION",
    inputs: { received: "x".repeat(4096) } }], omitted: 7 };
  packet.own.captainClocks.capture = Array.from({ length: 4 }, (_, i) =>
    ({ moduleId: `owned-capture-${i}`, coupling: 210, requiredCoupling: 300, earliestCompletionAt: 90 }));
  const before = JSON.parse(JSON.stringify(packet)), state = O.watchState(packet);
  assert.equal(state.own.captainTrace, undefined);
  assert.equal(state.own.captainTimeline.inspect, undefined, "Stateless Decision1 has no MCP lookup.");
  assert.equal(state.own.captainTimeline.omittedPriorTransitions, 7);
  assert.equal(state.own.captainTimeline.recentExceptions[0].reason, "NO_PROPULSION");
  assert.deepEqual(state.own.captainClocks.capture, packet.own.captainClocks.capture.slice(0, 2));
  assert.equal(state.own.captainClocks.omittedCaptureClocks, 2);
  assert.deepEqual(packet, before, "Named inspection retains the complete receiver-local packet.");
});
