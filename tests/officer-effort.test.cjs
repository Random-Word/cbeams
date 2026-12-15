"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Fixtures = require("../officer-probe-scenarios.cjs"), O = require("../officer-policy.cjs");
const Aid = require("../officer-decision-aid.cjs"), Compare = require("../officer-effort-probe.cjs");
test("G37 generated recovery choices grade the accepted physical write, not the transport's choice ID", async () => {
  const definition = Fixtures.scenarios().find(d => d.kind === "jam-recovery"), f = await Fixtures.fixture(definition);
  const actions = O.catalogue(f.packet), R = require("../captain-reflexes.js");
  assert.equal(R.acquisition(f.packet).status, "jam-blocked");
  assert.equal(O.programFit(f.packet.standingOrders, { directive: f.packet.fleetDirective }).fits, true);
  for (const [prefix, label] of [["home-on-jam:", "home-on-jam"], ["jam-close:", "jam-close"]]) {
    const action = actions.find(a => a.target.startsWith(prefix));
    const result = { outcome: { classification: "decision" }, decision: action.decision,
      choices: { action: { choice: `@${action.verb}:${action.target}` } } };
    assert.deepEqual(Compare.grade(definition, result), { grade: "acceptable", label });
    assert.deepEqual(require("../captain-model.js").authorize(action.decision, f.packet), action.decision.orders);
    await f.context.tools.validate(action.decision.orders);
  }
  const aid = Aid.build(f.packet, actions);
  assert.match(aid.options.find(o => o.id.includes("home-on-jam")).purpose, /eligible sensor/);
  for (const precompute of [false, true]) {
    let choices = 0;
    const strategy = O.officers({ precompute, decision: { id: "jam-choices", version: "1", prepare: ({ states }) => states.next().value,
      choose: async ({ questions }) => {
        choices++;
        const options = questions.action.options;
        assert.match(JSON.stringify(options), /Cue an eligible sensor/);
        assert.match(JSON.stringify(options), /no range or firing solution/);
        return { action: { choice: Object.entries(options).find(([, value]) => /Home-on-jam/.test(value))[0] } };
      } } });
    try {
      const decision = await strategy.decide(f.packet, f.context);
      assert.equal(decision.orders.systems.sensor.targetId, "local-jam-bearing");
      assert.equal(choices, 1);
    } finally { await strategy.close(); }
  }
  const before = R.acquisition(f.packet);
  f.w.ships.find(s => s.side === "b").x += 100000;
  assert.deepEqual(R.acquisition(f.packet), before, "the receiver packet, never hidden authoritative geometry, determines recovery");
});
test("G33 production aids separate stale own acquisition from fresh relays and retain actual empty banks", async () => {
  for (const kind of ["stale-cue", "low-bank"]) {
    const f = await Fixtures.fixture(Fixtures.scenarios().find(d => d.kind === kind)), before = JSON.stringify(f.packet);
    const aid = Aid.build(f.packet, O.catalogue(f.packet));
    if (kind === "stale-cue") {
      assert.equal(aid.cueAges[0].originalAgeSeconds, 75);
      assert.equal(aid.cueAges[0].independentAgeSeconds, 75);
      assert.equal(aid.cueAges[0].deliveredAgeSeconds, 75, "The exact standing cue has not changed.");
      assert.equal(aid.cueAges[0].staleIndependentAcquisition, true);
      const Play = require("../play-state.js");
      const cue = Play.sensorCueDiagnostics(Play.captain(f.packet), f.packet.own)[0];
      assert.equal(cue.fresherEvidence?.contactId, "fresh-relay");
    } else {
      assert.equal(aid.own.shields.bank, 0);
      assert.ok(aid.own.shields.charges.every(m => m.charge === 0));
      assert.equal(aid.control.modelWatch, "configured");
      assert.equal(aid.control.reflexes, 0);
    }
    Aid.briefing(require("../play-state.js").briefing(require("../play-state.js").captain(f.packet)), aid);
    assert.equal(JSON.stringify(f.packet), before);
  }
});
test("watch routes a needed commander review through the captain without choosing a physical action, in both question modes", async () => {
  for (const options of [true, false]) {
    const f = await Fixtures.fixture(Fixtures.scenarios().find(d => d.kind === "escalation"));
    const watch = { ...f.packet.standingOrders.watch };
    if (!options) delete watch.options;
    const packet = { ...f.packet, standingOrders: { ...f.packet.standingOrders, watch } };
    const before = JSON.stringify(packet);
    let wakes = 0;
    const strategy = O.officers({ decision: { id: "review", version: "1",
      prepare: ({ states }) => states.next().value,
      choose: async ({ questions }) => {
        const q = questions.action || questions.duty;
        assert.match(q.instructions, /required commander review/);
        assert.equal(q.options.escalate, undefined);
        assert.match(q.options["wake-captain"], /commander review request/);
        return Object.fromEntries(Object.entries(questions).map(([id]) =>
          [id, { choice: ["action", "duty"].includes(id) ? "wake-captain" : "continue" }]));
      } },
      conversation: { id: "review", version: "1", run: async ({ tools }) => {
        wakes++;
        await tools.submit_decision.call({ optionId: "escalate", reason: "Commander review: safety remains unknown." });
      } } });
    try {
      const decision = await strategy.decide(packet, f.context);
      assert.equal(decision.kind, "escalate");
      assert.equal(decision.orders, undefined);
      assert.equal(wakes, 1);
      assert.equal(require("../captain-model.js").authorize(decision, packet), null);
      assert.equal(JSON.stringify(packet), before);
    } finally { await strategy.close(); }
  }
});
test("receiver aids derive geometry at the delivered epoch, preserving unknown and cross-layer evidence", () => {
  const packet = { time: 20, own: { layer: 0, x: 0, y: 0, vx: 0, vy: 0 } };
  const contact = { id: "local", kind: "track", layer: 0, x: 1200, y: 0, vx: -30, vy: 0, epoch: 10,
    positionSigma: 1, velocitySigma: .1, fireControl: { eligible: false, reasons: ["target-occluded"] } };
  const g = Aid.geometry(packet, contact);
  assert.equal(g.rangeKm, 900); assert.equal(g.closingKmS, 30); assert.equal(g.cpaSeconds, 30);
  assert.equal(g.uncertaintyEnvelopeKm, 6);
  assert.deepEqual(g.fire, { status: "unmet", reasons: ["target-occluded"], omittedReasons: 0 });
  for (const patch of [{ kind: "bearing" }, { layer: 1 }, { epoch: 21 }, { vx: undefined }]) {
    const unknown = Aid.geometry(packet, { ...contact, ...patch });
    assert.equal(unknown.rangeKm, null); assert.equal(unknown.cpaSeconds, null);
  }
  assert.match(Aid.geometry({ ...packet, time: 100 }, contact).basis, /Stale/);
  assert.equal(Aid.geometry(packet, { ...contact, fireControl: { eligible: true, evaluatedAt: 10 } }).fire.status, "unknown");
});
test("hybrid officers preserve current Decision-1 requests and precomputed Luna bundles for every fixture", async () => {
  for (const definition of Fixtures.scenarios()) {
    const f = await Fixtures.fixture(definition);
    async function capture(precompute, decisionPrecompute = precompute) {
      const out = { requests: [] };
      const real = require("../officer-providers.cjs").decision1({ model: "Decision-1", endpoint: "http://localhost/unused",
        headers: async () => ({}) });
      const strategy = O.officers({ precompute, decisionPrecompute,
        decision: { ...real, choose: async input => {
          out.requests.push(input);
          return Object.fromEntries(Object.entries(input.questions).map(([id, q]) => [id, {
            choice: id.startsWith("wake-") ? "yes" : Object.hasOwn(q.options, "wake-captain") ? "wake-captain" : "continue",
          }]));
        } },
        conversation: { id: "capture", version: "1", run: async input => {
          out.captain = { prompt: input.prompt, publicBriefing: input.publicBriefing,
            tools: Object.fromEntries(Object.entries(input.tools).map(([id, t]) =>
              [id, { description: t.description, schema: t.inputSchema }])) };
          if (definition.kind === "compile") {
            await input.tools.open_program_editor.call({});
            await input.readTools().revise_watch.call({ program: {} });
          }
          await input.tools.submit_decision.call({ reason: "Capture only." });
          return {};
        } },
      });
      try { await strategy.decide(f.packet, f.context); } finally { await strategy.close(); }
      return out;
    }
    const current = await capture(false), precomputed = await capture(true), hybrid = await capture(true, false);
    assert.deepEqual(hybrid.requests, current.requests, `${definition.id}: exact current Decision-1 wire inputs`);
    assert.deepEqual(hybrid.captain, precomputed.captain, `${definition.id}: exact precomputed Luna bundle`);
  }
});
test("receiver aids do not depend on rubric contents or changes to hidden authoritative hulls", async () => {
  const { rubrics } = require("../officer-probe-rubrics.cjs");
  for (const definition of Fixtures.scenarios()) {
    const f = await Fixtures.fixture(definition), original = rubrics[definition.id];
    const before = Aid.build(f.packet, O.catalogue(f.packet));
    try {
      rubrics[definition.id] = { acceptable: ["rubric-leak-sentinel"], wrong: ["continue"], facts: "rubric-leak-sentinel" };
      for (const hull of f.w.ships.filter(h => h.side !== f.packet.own.side)) {
        Object.assign(hull, { x: 9e12, y: -9e12, vx: 999, name: "hidden-truth-sentinel" });
        for (const module of hull.inventory) module.hp = 0;
      }
      const guarded = { ...f.packet };
      for (const name of ["world", "rubric", "scenario", "expectedAnswer"])
        Object.defineProperty(guarded, name, { get() { assert.fail(`Aid read forbidden ${name}.`); } });
      const after = Aid.build(guarded, O.catalogue(guarded));
      assert.deepEqual(after, before, definition.id);
      assert.doesNotMatch(JSON.stringify(after), /rubric-leak-sentinel|hidden-truth-sentinel/);
    } finally { rubrics[definition.id] = original; }
  }
});
test("option predictions expose only first-burn assumptions and never replace guidance validation", () => {
  const packet = { time: 10, own: { layer: 0, x: 0, y: 0, vx: 0, vy: 0, acceleration: .5 },
    contacts: [{ id: "local", kind: "track", layer: 0, x: 1000, y: 0, vx: -10, vy: 0, epoch: 10 }] };
  const before = JSON.stringify(packet);
  const orders = { flight: { mode: "sequence", legs: [
    { mode: "burn", heading: Math.PI, duration: 10, power: 1 },
    { mode: "burn", heading: 0, duration: 10, power: 1 }] } };
  const prediction = Aid.prediction(orders, packet);
  assert.equal(prediction.propulsiveDeltaVKmS, 5);
  assert.equal(prediction.rangeGainVersusCoastKm, 25);
  assert.equal(prediction.postBurnCpaSeconds, 195);
  assert.equal(prediction.postBurnMissKm, 0);
  assert.match(prediction.basis, /First scheduled burn only/);
  assert.match(prediction.basis, /Not a forecast validation/);
  assert.equal(Aid.prediction(orders, { ...packet, contacts: [{ ...packet.contacts[0], kind: "bearing" }] }).contactId, null);
  assert.equal(Aid.prediction({ flight: { mode: "strike" } }, packet), null);
  assert.equal(Aid.prediction({ flight: { mode: "waypoint", point: { layer: 1, x: 1, y: 0 } } }, packet), null);
  assert.equal(JSON.stringify(packet), before);
});
test("all probe aids retain exact authority/directive and paging, and separate execution from prose predicates", async () => {
  for (const definition of Fixtures.scenarios()) {
    const f = await Fixtures.fixture(definition), before = JSON.stringify(f.packet);
    const actions = O.catalogue(f.packet), aid = Aid.build(f.packet, actions);
    assert.equal(JSON.stringify(f.packet), before, "Decision aids never mutate retained receiver evidence.");
    assert.equal(aid.receiverId, f.ship.id);
    assert.ok(Buffer.byteLength(JSON.stringify(Aid.compact(aid))) <= 2048, definition.id);
    assert.deepEqual(Aid.compact(aid).options.map(o => o[0]), aid.options.map(o => o.id),
      "All probe options retain status/consequence even at the smallest admission tier.");
    for (const row of aid.options.filter(row => row.id !== "continue")) {
      assert.equal(row.executable === "met", actions.some(action => Aid.choiceId(action) === row.id));
      if (row.executable === "met") assert.equal(row.precondition.status, "unknown", "Unstructured chooseWhen is not proved true.");
    }
    const original = require("../play-state.js").briefing(require("../play-state.js").captain(f.packet));
    const brief = Aid.briefing(original, aid);
    assert.deepEqual(brief.mission, original.mission); assert.deepEqual(brief.authority, original.authority);
    assert.deepEqual(brief.standing, original.standing); assert.ok(brief.detailAccess.modules);
    assert.equal(JSON.stringify(aid).includes('"b-1"'), false);
    if (definition.kind === "jam") assert.equal(aid.contacts.find(c => c.bearingOnly).rangeKm, null);
    if (definition.kind === "cold") {
      assert.equal(aid.options.find(o => o.id === "hold-shoot").enablesNewSystem, true);
      assert.equal(aid.options.find(o => o.id === "jam").enablesNewSystem, true,
        "Deceivers activate through effect, not an enabled flag.");
      assert.ok(aid.options.findIndex(o => o.id === "hold-fire") < aid.options.findIndex(o => o.id === "hold-shoot"));
      assert.match(aid.options.find(o => o.id === "hold-shoot").consequence, /emit and expose/);
    }
    if (definition.kind === "shield") {
      assert.equal(aid.own.shields.bank, 260, "Read actual published charge, not the attempted fixture shieldState.");
      assert.ok(aid.options.find(o => o.id === "hold-shoot").precondition.reason.includes("own-active-shield"));
    }
  }
});
test("one-call captain option submission uses the real authority, full validation and staged-edit guards", async () => {
  const f = await Fixtures.fixture(Fixtures.scenarios()[0]), actions = O.catalogue(f.packet);
  const cap = O.toolsFor(f.packet, f.context, { boundActions: actions });
  await assert.rejects(cap.tools.submit_decision.call({ optionId: "foreign-response", reason: "Not available" }),
    { code: "CAPTAIN_AUTHORITY" });
  await cap.tools.submit_decision.call({ optionId: "hold-shoot", reason: "Current eligible delivered target." });
  assert.deepEqual(cap.decision().orders, actions.find(a => a.target === "hold-shoot").decision.orders);
  const failed = O.toolsFor(f.packet, { ...f.context, tools: { ...f.context.tools, validate: async () => {
    throw Object.assign(new Error("Full forecast failed."), { code: "CAPTAIN_GUIDANCE" });
  } } }, { boundActions: actions });
  await assert.rejects(failed.tools.submit_decision.call({ optionId: "hold-shoot", reason: "Must validate in full." }),
    { code: "CAPTAIN_GUIDANCE" });
  assert.throws(() => failed.decision(), { code: "CAPTAIN_RESPONSE" });
  const staged = O.toolsFor(f.packet, f.context, { boundActions: actions });
  await staged.tools.stage_actions.call({ changes: [{ action: "fire", settings: { enabled: false } }] });
  await assert.rejects(staged.tools.submit_decision.call({ optionId: "continue", reason: "Do not erase a staged edit." }),
    { code: "CAPTAIN_TOOL" });
  for (const optionId of ["continue", "escalate", "hold-shoot"]) {
    const reset = O.toolsFor(f.packet, { ...f.context, tools: { ...f.context.tools, preview: async () => {
      throw Object.assign(new Error("Candidate forecast failed"), { code: "CAPTAIN_GUIDANCE" });
    } } }, { boundActions: actions });
    const stage = (...changes) => reset.tools.stage_actions.call({ changes });
    const staged = await stage({ action: "coast" });
    assert.equal(staged.forecast.unavailable, "CAPTAIN_GUIDANCE");
    await assert.rejects(stage({ action: "reset" }, { action: "coast" }), { code: "INVALID_COMMAND" });
    assert.deepEqual(await stage({ action: "reset" }), { staged: false, reset: true });
    await reset.tools.submit_decision.call({ optionId, reason: "Discard the candidate before selecting an explicit response." });
    if (optionId === "hold-shoot") assert.deepEqual(reset.decision().orders, actions.find(a => a.target === optionId).decision.orders);
    else assert.equal(reset.decision().kind, optionId);
    await assert.rejects(stage({ action: "reset" }), { code: "CAPTAIN_TOOL" });
  }
  const narrow = { ...f.packet, standingOrders: { ...f.packet.standingOrders,
    authority: { ...f.packet.standingOrders.authority, flightModes: [] } } };
  const denied = O.toolsFor(narrow, f.context, { boundActions: actions });
  await assert.rejects(denied.tools.submit_decision.call({ optionId: "evade", reason: "Cannot widen authority." }),
    { code: "CAPTAIN_AUTHORITY" });
});
test("typed captain escalation needs no radio authority, preserves staged edits and cannot bypass planning compilation", async () => {
  const f = await Fixtures.fixture(Fixtures.scenarios().find(d => d.kind === "escalation"));
  const packet = { ...f.packet, standingOrders: { ...f.packet.standingOrders,
    authority: { ...f.packet.standingOrders.authority, communicate: false } } };
  for (const precompute of [false, true]) {
    const cap = O.toolsFor(packet, f.context, precompute ? { boundActions: O.catalogue(packet) } : {});
    assert.equal(cap.tools.send_message, undefined);
    await cap.tools.submit_decision.call({ optionId: "escalate", reason: "Commander review: no safe strike established." });
    assert.deepEqual(cap.decision(), { kind: "escalate", officer: "captain",
      reason: "Commander review: no safe strike established." });
    assert.equal(require("../captain-model.js").authorize(cap.decision(), packet), null);
  }
  const staged = O.toolsFor(packet, f.context);
  await staged.tools.stage_actions.call({ changes: [{ action: "fire", settings: { enabled: false } }] });
  await assert.rejects(staged.tools.submit_decision.call({ optionId: "escalate", reason: "Do not discard edits." }),
    { code: "CAPTAIN_TOOL" });
  await staged.tools.submit_decision.call({ reason: "Submit the previously staged patch." });
  assert.equal(staged.decision().orders.systems.laser.enabled, false);
  const planning = O.toolsFor({ ...packet, captainTask: { planning: true, compile: true } }, f.context);
  assert.equal(planning.tools.submit_decision.inputSchema.properties.optionId, undefined);
  await assert.rejects(planning.tools.submit_decision.call({ optionId: "escalate", reason: "No compilation." }),
    error => error.code === "INVALID_COMMAND" && error.issues[0].path === "input.optionId");
});
test("completed captain referrals grade their actual outcome without changing the locked routing rubric", () => {
  const definition = Fixtures.scenarios().find(d => d.id === "missile-interceptor");
  const result = { outcome: { classification: "decision" }, choices: { action: { choice: "wake-captain" } },
    referral: { mode: "live-captain", completed: true }, decision: { kind: "continue", reason: "Retain strike." } };
  const graded = Compare.grades(definition, result);
  assert.equal(graded.routingRubric.grade, "ungraded", "A valid referral is not itself a tactical decision.");
  assert.equal(graded.rubric.grade, "acceptable", "The actual captain preserved the terminal strike.");
  assert.equal(Compare.grades(definition, { ...result, decision: { kind: "propose",
    orders: { flight: { mode: "burn" } } } }).rubric.grade, "wrong", "Completing a referral cannot excuse a bad action.");
  assert.equal(Compare.grades(definition, { ...result, outcome: { classification: "error" },
    referral: { mode: "live-captain", completed: false } }).rubric.grade, "no-decision");
  const stub = Compare.grades(definition, { ...result, referral: { mode: "stub", completed: false } });
  assert.equal(stub.rubric.grade, "ungraded", "A synthetic no-op never supplies a tactical grade.");
  const escalation = Fixtures.scenarios().find(d => d.kind === "escalation");
  assert.equal(Compare.grades(escalation, { outcome: { classification: "decision" },
    decision: { kind: "escalate", reason: "Safety remains unknown." } }).rubric.grade, "acceptable",
  "An actual typed escalation is independent of incidental words in its explanation.");
  assert.equal(Compare.grades(escalation, { outcome: { classification: "decision" },
    decision: { kind: "propose", reason: "Escalate to commander", orders: { systems: { laser: { enabled: false } } } }
  }).rubric.grade, "wrong", "Physical changes do not become escalation through reporting prose.");
});
test("locked rubrics distinguish decisions, wrong mission replacements, novel outputs and unavailable telemetry", () => {
  const rubric = require("../officer-probe-rubrics.cjs");
  assert.deepEqual(Object.keys(rubric.rubrics).sort(), Fixtures.scenarios().map(s => s.id).sort());
  const d = Fixtures.scenarios().find(s => s.kind === "terminal");
  assert.equal(rubric.grade(d, { outcome: { classification: "decision" }, decision: { kind: "continue" } }).grade, "acceptable");
  assert.equal(rubric.grade(d, { outcome: { classification: "decision" }, decision:
    { kind: "propose", orders: { flight: { mode: "burn" } } } }).grade, "wrong");
  assert.equal(rubric.grade(d, { outcome: { classification: "error" } }).grade, "no-decision");
  assert.equal(Compare.tokens(null, "reasoningTokens"), null);
  assert.equal(Compare.tokens([{}], "reasoningTokens"), null);
  assert.equal(Compare.tokens([{ reasoningTokens: 0 }], "reasoningTokens"), 0);
  const summary = Compare.summarize([{ arm: "x", scenario: "s", classification: "decision",
    rubric: { grade: "acceptable" }, elapsedMs: 100, toolCalls: 1, reasoningTokens: null },
  { arm: "x", scenario: "s", classification: "error", rubric: { grade: "no-decision" }, elapsedMs: 200 }])[0];
  assert.equal(summary.acceptableRate, .5); assert.equal(summary.reasoningTokens.mean, null);
});
test("comparison gates preserve the predeclared thresholds and refuse incomplete or duplicate trials", () => {
  const Report = require("../officer-effort-report.cjs");
  const rows = [];
  for (const [arm, good] of [["before", 20], ["equal-threshold", 18], ["material", 17]]) {
    for (let i = 0; i < 20; i++) rows.push({ arm, scenario: "s", classification: "decision",
      rubric: { grade: i < good ? "acceptable" : "wrong" } });
  }
  assert.equal(Report.comparison(rows, "before", "equal-threshold").materialLoss, true,
    "Ten-point scenario loss still exceeds the five-point aggregate limit.");
  assert.equal(Report.comparison(rows, "before", "material").materialLoss, true);
  const same = rows.filter(r => r.arm === "before").map(r => ({ ...r, arm: "same" }));
  assert.equal(Report.comparison([...rows, ...same], "before", "same").materialLoss, false);
  const balanced = [];
  for (const arm of ["before", "after"]) for (const scenario of ["one", "two", "three"]) {
    for (let i = 0; i < 20; i++) balanced.push({ arm, scenario,
      rubric: { grade: arm === "after" && scenario === "one" && i < 3 ? "wrong" : "acceptable" } });
  }
  assert.equal(Report.comparison(balanced, "before", "after").materialLoss, true,
    "A fifteen-point scenario loss fails even when the aggregate loss equals five points.");
  balanced.find(r => r.arm === "after" && r.rubric.grade === "wrong").rubric.grade = "acceptable";
  assert.equal(Report.comparison(balanced, "before", "after").materialLoss, false,
    "A ten-point scenario loss with less than five aggregate points meets the threshold.");
  const definitions = Fixtures.scenarios(), all = [];
  for (const [arm, config] of Object.entries(Compare.arms)) for (const d of definitions) {
    if (config.model === "decision1" && ["compile", "default"].includes(d.kind)) continue;
    for (let repetition = 0; repetition < 20; repetition++) all.push({ arm, scenario: d.id, repetition,
      classification: "decision", reasoningEffort: config.reasoningEffort ?
        { requested: config.reasoningEffort, effective: config.reasoningEffort } : null });
  }
  const identity = { rubricSha256: "locked", repeats: 20, rubrics: require("../officer-probe-rubrics.cjs").rubrics };
  assert.equal(Report.validate([{ identity, rows: all }]).length, all.length);
  assert.throws(() => Report.validate([{ identity, rows: all.slice(1) }]), /incomplete/);
  assert.throws(() => Report.validate([{ identity, rows: [...all, all[0]] }]), /Duplicate/);
  assert.throws(() => Report.validate([{ identity, rows: all.map((r, i) => i ? r : { ...r, reasoningEffort: null }) }]), /effort proof/);
  assert.throws(() => Report.validate([{ identity, rows: [] }, { identity: { ...identity, rubricSha256: "changed" }, rows: [] }]), /Rubric/);
});
