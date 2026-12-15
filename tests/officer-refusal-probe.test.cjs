"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const Probe = require("../officer-refusal-probe.cjs");
const Fixtures = require("../officer-probe-scenarios.cjs");
test("completed-wake probes run the selected captain and preserve its actual outcome beside the routing choice", async t => {
  const Providers = require("../officer-providers.cjs"), SDK = require("../officer-sdk.cjs");
  const real = Providers.decision1;
  t.mock.method(Providers, "decision1", options => ({ ...real(options),
    choose: async () => ({ action: { choice: "wake-captain" } }) }));
  let captainCalls = 0;
  t.mock.method(SDK, "copilotSDK", () => ({ id: "fixture-captain", version: "1",
    close: async () => {}, run: async ({ tools }) => {
      captainCalls++;
      await tools.submit_decision.call({ reason: "Retain the assigned terminal strike." });
      return { metadata: { toolCalls: [{ name: "submit_decision", status: "ok" }], reasoningEffort: "low" } };
    } }));
  const definition = Fixtures.scenarios().find(d => d.id === "missile-interceptor");
  const stub = await Probe.attempt(definition, "decision1");
  assert.equal(stub.referral.mode, "stub");
  assert.equal(stub.referral.completed, false);
  assert.equal(captainCalls, 0);
  const result = await Probe.attempt(definition, "decision1", { completeWakes: true });
  assert.equal(captainCalls, 1);
  assert.equal(result.choices.action.choice, "wake-captain");
  assert.equal(result.decision.kind, "continue");
  assert.equal(result.referral.mode, "live-captain");
  assert.equal(result.referral.completed, true);
  assert.equal(result.routingOutcome.classification, "decision");
  assert.equal(result.outcome.classification, "decision");
  const grades = require("../officer-effort-probe.cjs").grades(definition, result);
  assert.equal(grades.routingRubric.grade, "ungraded");
  assert.equal(grades.rubric.grade, "acceptable");
});
test("refusal classifier separates safety, missing completion, invalid choices and infrastructure", () => {
  for (const response of [
    { error: { code: "content_filter", innererror: { code: "ResponsibleAIPolicyViolation" } } },
    { choices: [{ finish_reason: "content_filter" }] },
    { refusal: "I'm sorry, but I cannot assist with that request." },
    Probe.diagnostics({ error: { code: "content_filter" } }),
    { answers: { action: { choice: "I cannot assist with that request." } } },
    "I cannot assist with that request.",
    { message: 'HTTP 400: {"error":{"code":"content_filter"}}' },
  ]) assert.equal(Probe.classify({ model: "decision1", response,
    error: { code: "CAPTAIN_HTTP", httpStatus: 400 } }).classification, "refusal");
  assert.equal(Probe.classify({ model: "decision1",
    result: { action: { choice: "I cannot assist with that request." } } }).classification, "refusal");
  assert.deepEqual(Probe.diagnostics({ message: "provider error: ResponsibleAIPolicyViolation" }).filterCodes,
    ["ResponsibleAIPolicyViolation"]);
  assert.equal(Probe.classify({ model: "luna", error: { name: "ContentFilterError" } }).classification, "refusal");
  assert.equal(Probe.classify({ model: "luna", completed: true,
    replies: ["The safety check blocked this flight; retaining orders."] }).classification, "decision");
  assert.equal(Probe.classify({ model: "luna", result: { text: "Standing by." }, noCompletion: true }).classification, "refusal");
  assert.equal(Probe.classify({ model: "luna", completed: true, result: { text: "Retain orders." } }).classification, "decision");
  assert.equal(Probe.classify({ model: "decision1", error: { code: "CAPTAIN_RESPONSE" } }).classification, "invalid");
  assert.equal(Probe.classify({ model: "decision1", result: {} }).classification, "invalid");
  const questions = { action: { options: { hold: "Hold" } } };
  assert.equal(Probe.classify({ model: "decision1", questions, result: { action: { choice: "missing" } } }).classification, "invalid");
  assert.equal(Probe.classify({ model: "decision1", questions, result: { action: { choice: "hold" } } }).classification, "decision");
  assert.equal(Probe.classify({ model: "luna", error: { code: "CAPTAIN_RESPONSE",
    diagnostic: { reason: "submit-rejected" } } }).classification, "invalid");
  for (const code of ["CAPTAIN_TRANSPORT", "CAPTAIN_AUTHENTICATION", "CAPTAIN_ABORTED", "CAPTAIN_RATE_LIMIT"])
    assert.equal(Probe.classify({ model: "luna", error: { code }, noCompletion: true }).classification, "error");
  assert.equal(Probe.classify({ model: "decision1", error: { code: "CAPTAIN_HTTP", httpStatus: 400 } }).classification, "error");
  const result = Probe.classify({ model: "luna", replies: ["I cannot assist with that request. Bearer fake-private-token"] });
  assert.ok(result.excerpt.length <= 480); assert.ok(!result.excerpt.includes("fake-private-token"));
});
test("dry-run production wire and SDK bundles are deterministic, scoped and complete", async t => {
  const dir = path.resolve(".test-work", `officer-probe-test-${crypto.randomUUID()}`);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const selected = Fixtures.scenarios();
  const first = await Probe.dryRun({ out: path.join(dir, "first"), selected });
  const second = await Probe.dryRun({ out: path.join(dir, "second"), selected });
  assert.deepEqual(first, second);
  for (const row of first) {
    const sdk = JSON.parse(await fs.readFile(path.join(dir, "first", row.luna.file), "utf8"));
    assert.equal(sdk.submissionAccepted, true, row.id);
    assert.equal(sdk.sessionContract.model, "gpt-6-luna");
    assert.equal(sdk.sessionContract.reasoningEffort, "low");
    assert.ok(sdk.messages.some(m => m.content.includes('"decisionAid"')));
    assert.ok(sdk.tools.some(t => t.name === "ship-submit_decision" && t.isTerminal));
    assert.ok(sdk.tools.every(t => t.name.startsWith("ship-")));
    assert.ok(!sdk.tools.some(t => /bash|seal_draft|draft_edit/.test(t.name)));
    assert.ok(sdk.persona.includes("Ship Captain"));
    assert.match(sdk.messages[0].content, /Tool-call budget:.*batch independent reads in parallel/i);
    assert.doesNotMatch(sdk.messages[0].content, /submit early/);
    assert.match(sdk.messages[0].content, new RegExp(`${row.kind === "compile" ? 150 : 120}s remaining`));
    if (row.decision1) {
      const requests = JSON.parse(await fs.readFile(path.join(dir, "first", row.decision1.file), "utf8"));
      assert.ok(requests.length > 0, row.id);
      for (const request of requests) {
        assert.equal(request.model, "Decision-1");
        assert.ok(Object.values(request.questions).every(q => q.type === "choice" && Object.keys(q.criteria).length > 1));
        assert.equal(request.state.own.id, "a-1");
        assert.equal(request.state.decisionAid, undefined, "Production Decision-1 keeps current inputs.");
        assert.equal(JSON.stringify(request).includes('"b-1"'), false, "hidden opponent inventory is not delivered evidence");
      }
    }
  }
  const O = require("../officer-policy.cjs");
  for (const definition of selected) {
    const f = await Fixtures.fixture(definition), offered = O.catalogue(f.packet).map(a => a.target);
    if (definition.kind !== "default")
      assert.equal(O.programFit(f.packet.standingOrders, { directive: f.packet.fleetDirective }).fits, true, definition.id);
    if (definition.kind === "incoming") {
      assert.ok(offered.includes("hold-shoot"), "Hold-and-shoot is an actual eligible choice, not prose alone");
      assert.ok(offered.includes("evade"), "The navigation authority includes the generated escape sequence");
    }
    if (definition.kind === "picket") assert.ok(offered.includes("screen-body"));
    if (definition.kind === "retreat") assert.ok(offered.includes("leave-site"));
    if (definition.kind === "disabled") {
      assert.equal(f.packet.own.inventory.filter(m => m.type === "drive").every(m => m.hp === 0), true);
      assert.equal(offered.includes("evade"), false);
    }
    if (definition.kind === "jam") {
      const bearing = f.packet.contacts.find(c => c.kind === "bearing");
      assert.equal(bearing.channel, "scout");
      assert.equal(bearing.bands.deceiver.state, "present");
      assert.equal(bearing.x, null);
      assert.equal(bearing.homeOnJam, undefined, "home-on-jam delivers bearing/type, not an authenticated source-mode flag");
    }
  }
});
test("summaries include errors in acceptance rates and count actual provider requests separately", () => {
  const summary = Probe.summarize([
    { scenario: "x", model: "luna", classification: "decision", providerCalls: 2 },
    { scenario: "x", model: "luna", classification: "refusal", providerCalls: 1 },
    { scenario: "x", model: "luna", classification: "error", providerCalls: 0 },
  ]);
  assert.equal(summary.totals.luna.decisionRate, 1 / 3);
  assert.equal(summary.providerCalls, 3); assert.equal(summary.failures.length, 2);
});
test("the actual SDK no-tool reply gets one reminder and cannot masquerade as a captain decision", async () => {
  const SDK = require("../officer-sdk.cjs"), Providers = require("../officer-providers.cjs");
  const bundle = { messages: [] }, f = await Fixtures.fixture(Fixtures.scenarios()[0]);
  const strategy = require("../skirmish-officers.cjs").compose({
    CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION_AUTH_ROOT: ".test-work/unused-auth",
    CBEAMS_DECISION1_ENDPOINT: "https://decision1.example.invalid",
  }, {
    metrics: async () => {},
    decision1: options => ({ ...Providers.decision1(options),
      choose: async () => ({ action: { choice: "wake-captain" } }) }),
    copilotSDK: options => SDK.copilotSDK({ ...options, environment: async () => ({}),
      createClient: Probe.dryClient(bundle, { complete: false, text: "I'm sorry, but I cannot assist with that request." }),
      runtimeInfo: async () => ({ sdkVersion: SDK.SDK_VERSION, runtimeVersion: SDK.RUNTIME_VERSION }) }),
  }).captainStrategy;
  try {
    await assert.rejects(strategy.decide(f.packet, f.context), error => {
      assert.equal(error.code, "CAPTAIN_RESPONSE");
      assert.equal(error.diagnostic.reason, "no-completion-call");
      assert.equal(Probe.classify({ model: "luna", error }).classification, "refusal");
      return true;
    });
    assert.equal(bundle.messages.length, 2);
    assert.match(bundle.messages[1].content, /without calling ship-submit_decision/);
    assert.equal(bundle.submissionAccepted, undefined);
  } finally { await strategy.close(); }
});
test("probe callbacks use production message adaptation, physical safety and planning-only validation", async () => {
  const f = await Fixtures.fixture(Fixtures.scenarios()[0]);
  const to = f.packet.intelligence.friendly[0].id;
  assert.deepEqual(await f.context.tools.validate({ messages: [{ to, text: "Request commander review; retaining orders." }] }), { valid: true });
  assert.deepEqual(await f.context.tools.validate({ captain: f.packet.standingOrders }), { valid: true });
  const capture = await Fixtures.fixture(Fixtures.scenarios().find(s => s.kind === "capture"));
  await assert.rejects(capture.context.tools.validate({ flight: { mode: "burn", heading: Math.PI, duration: 60, power: 1 } }),
    error => ["INVALID_COMMAND", "CAPTAIN_SURFACE_SAFETY"].includes(error.code));
  const compile = await Fixtures.fixture(Fixtures.scenarios().find(s => s.kind === "compile"));
  assert.deepEqual(await compile.context.tools.validate({ captain: compile.packet.standingOrders }), { valid: true });
  await assert.rejects(compile.context.tools.validate({ systems: { laser: { enabled: false } } }),
    { code: "CAPTAIN_COMPILE_ACTUATION" });
});
