"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), C = require("../captain-model.js"), O = require("../officer-policy.cjs");
const Play = require("../play-state.js"), { officerPreflight } = require("../system-experiment-run.cjs");
function world() {
  const w = S.create(1573, 12, { decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, sensor: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  return w;
}
function program(escalations = []) {
  return { ...C.standingOrders(), reviewSeconds: 300,
    watch: { verbs: [], points: [], decisionSeconds: 300, escalations } };
}
function providers({ duty = "continue", inspect } = {}) {
  const calls = { choice: 0, conversation: 0 }, seen = [];
  const strategy = O.officers({
    decision: { id: "fake-choice", version: "1",
      prepare({ states }) { const state = states.next().value; seen.push(state); return state; },
      async choose({ questions }) {
        calls.choice++;
        return { [questions.action ? "action" : "duty"]: { choice: typeof duty === "function" ? duty(questions) : duty },
          ...(questions.verb ? { verb: { choice: "continue" } } : {}) };
      } },
    conversation: { id: "fake-conversation", version: "1", async run({ tools, prompt, receiverId }) {
      calls.conversation++;
      await inspect?.({ tools, prompt, receiverId });
      await tools.submit_decision.call({ reason: "Retain the explicitly assigned mission." });
      return { metadata: { provider: "synthetic", model: "fake-captain", receiverId } };
    } },
  });
  return { strategy, calls, seen, runtime: Object.assign(C.createRuntime({ strategy }), { turn: 0 }) };
}
function install(w, orders) { S.applyCommands(w, "a", { groups: [{ shipIds: [w.ships[0].id], captain: orders }] }); }
test("configured providers and deterministic captain programs do not imply any model was enabled or invoked", async () => {
  const w = world(), f = providers();
  let report = officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true });
  assert.deepEqual(report.available, { choice: true, conversation: true });
  assert.equal(report.ships[0].availabilityBasis, "operator-configuration");
  const unknown = officerPreflight(w, { side: "a", requireConversation: true });
  assert.equal(unknown.available, null);
  assert.ok(unknown.reasons.includes("provider-availability-unknown"));
  assert.equal(report.installedWatches, 0); assert.equal(report.ok, false);
  assert.equal(report.modelCaptainExercised, false);
  install(w, { ...C.standingOrders(), reviewSeconds: 600 });
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 0, conversation: 0 });
  report = officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true });
  assert.equal(report.ships[0].mode, "captain-default");
  assert.equal(report.ships[0].lastReason, "material-event-watch");
  assert.equal(report.defaultCaptains, 1);
  assert.equal(report.ok, false);
  const observed = S.observe(w, "a");
  observed.own[0].officerRouting = C.routingStatus(w.ships[0], f.strategy.capabilities);
  const p = Play.commander(observed);
  const detail = Play.inspect(p, { kind: "officers", id: w.ships[0].id, facet: "summary" }).data;
  assert.equal(detail.routing.modelEnabled, true);
  assert.equal(detail.routing.lastInvoked.conversation, false);
  assert.equal(detail.routing.availabilityBasis, "operator-configuration");
  const detached = C.routingStatus(w.ships[0], f.strategy.capabilities);
  detached.available.choice = false;
  assert.equal(f.strategy.capabilities.choice, true);
  assert.match(Play.rules(p, "officers").text, /MD1 skips a no-op-only watch/);
});
test("installed watch without authored alternatives consults Decision1; reflexes run first", async () => {
  const w = world(), quiet = providers();
  install(w, program()); await C.review(w, S, quiet.runtime);
  assert.deepEqual(quiet.calls, { choice: 1, conversation: 0 });
  assert.equal(w.ships[0].captain.lastDecision.routing.reason, "choice-retained-orders");
  const allowed = { ...program(), reviewSeconds: .5,
    authority: { flightModes: ["coast"], systems: [] },
    responses: [{ id: "hold", when: "orders", description: "Retain coast.", orders: { flight: { mode: "coast" } } }] };
  const invalid = providers({ duty: "captain" });
  install(w, allowed); w.time = 1; await C.review(w, S, invalid.runtime);
  assert.deepEqual(invalid.calls, { choice: 0, conversation: 0 });
  assert.equal(w.ships[0].captain.lastDecision.status, "decided");
  assert.equal(w.ships[0].flight.mode, "coast");
});
test("actual deployment and installed orders route eligible selected escalation to the receiver-local conversation, then replay makes zero calls", async () => {
  const w = world(), ship = w.ships[0];
  w.intel.a.contacts.push({ id: "NOT_DELIVERED_TO_THIS_RECEIVER", ownerId: "other-ally", kind: "bearing", bearing: 1, epoch: 0 });
  const f = providers({ duty: "captain", async inspect({ tools, prompt, receiverId }) {
    assert.doesNotMatch(prompt, /NOT_DELIVERED_TO_THIS_RECEIVER/);
    assert.equal(JSON.parse(receiverId)[1], ship.id);
    assert.equal(tools.stage_orders, undefined, "No physical authority means no physical editing tool.");
  } });
  install(w, program([{ when: "orders", description: "Review a newly assigned fleet directive." }]));
  const before = S.clone(w), authority = S.clone(ship.captain.program.authority);
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 1, conversation: 1 });
  const entry = ship.captain.lastDecision;
  assert.equal(entry.decision.officer, "captain");
  assert.equal(entry.providerMetadata.model, "fake-captain");
  assert.equal(entry.routing.reason, "captain-selected");
  assert.deepEqual(ship.captain.program.authority, authority);
  assert.equal(ship.flight.mode, "coast");
  const report = officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true });
  assert.equal(report.ok, true); assert.equal(report.modelCaptainExercised, true);
  assert.deepEqual(report.invoked, f.calls);
  const replay = Object.assign(C.createRuntime({ strategy: { ...f.strategy, async decide() {
    throw new Error("Replay must never dispatch a provider.");
  } }, replay: true, entries: S.clone(f.runtime.entries) }), { turn: 0 });
  await C.review(before, S, replay);
  assert.deepEqual(S.clone(before), S.clone(w));
  assert.equal(replay.consumed.size, f.runtime.entries.length);
  assert.deepEqual(f.calls, { choice: 1, conversation: 1 });
  ship.alive = false;
  const historical = officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true });
  assert.equal(historical.installedWatches, 0);
  assert.equal(historical.modelCaptainExercised, true, "destroyed hardware does not erase recorded model use");
  assert.equal(historical.ok, false, "historical invocation does not imply a currently enabled watch");
});
test("eligible escalation can retain orders; first damage bypasses cooldown but repeated alerts coalesce", async () => {
  const w = world(), f = providers({ duty: "continue" }), ship = w.ships[0];
  install(w, program([{ when: "orders", description: "Consider whether this directive needs conversation." },
    { when: "damage", minHpLoss: .05, description: "Consider delivered damage." }]));
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 1, conversation: 0 });
  assert.equal(ship.captain.lastDecision.routing.reason, "choice-retained-orders");
  w.time = 1; ship.inventory[0].hp -= .1; await C.review(w, S, f.runtime);
  assert.equal(ship.captain.lastDecision.urgent, true);
  assert.equal(f.calls.choice, 2);
  w.time = 2; ship.inventory[0].hp -= .1; await C.review(w, S, f.runtime);
  assert.equal(f.calls.choice, 2);
  assert.equal(f.calls.conversation, 0);
  assert.equal(officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true }).ok, false);
});
test("a failed conversation dispatch is an invocation attempt, not completed model-captain exercise", async () => {
  const w = world(), f = providers({ duty: "captain", async inspect() {
    throw Object.assign(new Error("synthetic provider unavailable"), { code: "CAPTAIN_PROVIDER" });
  } });
  install(w, program([{ when: "orders", description: "Review the directive." }]));
  await C.review(w, S, f.runtime);
  const report = officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true });
  assert.deepEqual(report.invoked, { choice: 1, conversation: 1 });
  assert.equal(report.completedConversations, 0);
  assert.equal(report.modelCaptainExercised, false);
  assert.equal(report.ok, false);
  assert.ok(report.reasons.includes("captain-conversation-not-completed"));
});
test("a sealed watch proposal that rolls back is not an installed or exercised model captain", async () => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "officer-install-"));
  const { createSystemService } = require("../system-service.cjs"), f = providers();
  const model = { ...require("../system-model.js"), async advance() {
    throw Object.assign(new Error("synthetic serialization rollback"), { code: "STATE_SERIALIZATION_LIMIT",
      diagnostics: { largestFields: [{ field: "engagement", characters: 600000000 }], complete: true },
      recovery: "Stop resubmitting the same resolution." }); } };
  let service;
  try {
    service = createSystemService({ logDir: dir, captainStrategy: f.strategy, model });
    const made = await service.create({ seed: 1573, controllers: { a: "external", b: "external" }, decisionCadence: "fixed-planning" });
    const call = require("./helpers/ship-orders.cjs").explicitOrders((side, action, body) =>
      service.request(made.matchId, made.players[side].token, action, body));
    for (const side of ["a", "b"]) {
      const state = await call(side), plan = state.plan;
      plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 2, capture: 1 }; plan.speed = 0;
      await call(side, "deploy", { plan: require("./helpers/full-budget-reserve.cjs").withBudgetReserve(plan, state) });
    }
    await call("a", "orders", { turn: 0, command: { groups: [{ shipIds: ["a-1"],
      captain: program([{ when: "orders", description: "Review this directive." }]) }] } });
    let state = await call("a");
    assert.equal(state.own[0].captain?.program?.watch, undefined);
    await call("b", "orders", { turn: 0, command: {} });
    do { await new Promise(setImmediate); state = await call("a"); } while (state.resolving);
    assert.equal(state.transitionFailure.code, "TRANSITION_FAILED");
    assert.equal(state.transitionFailure.cause, "STATE_SERIALIZATION_LIMIT");
    assert.equal(state.transitionFailure.diagnostics.largestFields[0].field, "engagement");
    assert.match(state.transitionFailure.recovery, /Stop resubmitting/);
    assert.equal(state.own[0].captain?.program?.watch, undefined);
    const report = officerPreflight({ ships: state.own }, { strategy: f.strategy, side: "a", requireConversation: true });
    assert.equal(report.installedWatches, 0); assert.equal(report.modelCaptainExercised, false);
    assert.deepEqual(f.calls, { choice: 0, conversation: 0 });
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
test("G14 regression: an installed watch whose choice input does not fit is not reported as watch-absent", async () => {
  const w = world(), a = w.ships[0];
  const strategy = O.officers({
    decision: { id: "too-large", version: "1", prepare() {
      throw Object.assign(new Error("too large"), { code: "CAPTAIN_INPUT_LIMIT", inputBytes: 98368, limitBytes: 24575 });
    }, async choose() { throw new Error("unreachable"); } },
    conversation: { id: "unused", version: "1", async run() { throw new Error("unreachable"); } },
  });
  install(w, program([{ when: "orders", description: "Assess new orders." }]));
  await C.review(w, S, Object.assign(C.createRuntime({ strategy }), { turn: 0 }));
  const last = a.captain.lastDecision;
  assert.equal(last.error.code, "CAPTAIN_INPUT_LIMIT");
  assert.equal(last.routing.reason, "choice-input-unavailable");
  assert.deepEqual(last.routing.failure, { code: "CAPTAIN_INPUT_LIMIT", inputBytes: 98368, limitBytes: 24575 });
  assert.equal(C.routingStatus(a).mode, "watch-enabled");
  assert.equal(C.routingStatus(a).lastReason, "choice-input-unavailable");
  const detail = Play.inspect(Play.commander(S.observe(w, "a")), { kind: "officers", id: a.id, facet: "summary" }).data;
  assert.match(detail.policy, /^watch .*!CAPTAIN_INPUT_LIMIT$/);
  assert.equal(detail.failure.code, "CAPTAIN_INPUT_LIMIT");
});
test("G15 regression: validate and orders reject a watch program that cannot fit Decision1 before sealing", async () => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "officer-fit-"));
  const { createSystemService } = require("../system-service.cjs"), buildId = "e".repeat(64);
  const build = path.join(dir, "builds", buildId);
  await fs.mkdir(build, { recursive: true });
  await fs.writeFile(path.join(build, "system-model.js"), `module.exports = require(${JSON.stringify(path.resolve("system-model.js"))});`);
  await fs.writeFile(path.join(build, "system-policy.js"), "module.exports = {};");
  let service;
  try {
    service = createSystemService({ logDir: dir, captureBuild: async () => ({ id: buildId }),
      atomicJSON: (file, data) => fs.writeFile(file, JSON.stringify(data)) });
    const made = await service.create({ seed: 1573, controllers: { a: "external", b: "external" }, decisionCadence: "fixed-planning" });
    const call = require("./helpers/ship-orders.cjs").explicitOrders((side, action, body) =>
      service.request(made.matchId, made.players[side].token, action, body));
    for (const side of ["a", "b"]) {
      const state = await call(side), plan = state.plan;
      plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 2, capture: 1 }; plan.speed = 0;
      await call(side, "deploy", { plan: require("./helpers/full-budget-reserve.cjs").withBudgetReserve(plan, state) });
    }
    const wakeWhen = Array.from({ length: 16 }, (_, i) => ({ id: `text-${i}`,
      condition: { type: "text", text: "A delivered enemy approaches. " + "Consider delivered evidence. ".repeat(30) } }));
    const command = { groups: [{ shipIds: ["a-1"], captain: { ...program(), watch: { ...program().watch, wakeWhen } } }] };
    const rejected = e => {
      assert.equal(e.code, "INVALID_COMMAND");
      assert.equal(e.issues[0].code, "CAPTAIN_INPUT_LIMIT");
      assert.ok(e.issues[0].path.startsWith("groups[0].captain"));
      assert.ok(e.issues[0].fields.length);
      return true;
    };
    await assert.rejects(call("a", "validate", { phase: "orders", turn: 0, command }), rejected);
    await assert.rejects(call("a", "orders", { turn: 0, command }), rejected);
    assert.equal((await call("a")).own[0].captain?.program?.watch, undefined, "Nothing was sealed.");
    command.groups[0].captain.watch.wakeWhen = [1, 2, 3, 4].map(i => ({ id: `text-${i}`,
      condition: { type: "text", text: "A delivered enemy approaches." } }));
    await call("a", "validate", { phase: "orders", turn: 0, command });
    const watch = command.groups[0].captain.watch;
    watch.wakeWhen = Array.from({ length: 12 }, (_, i) => ({ id: `sized-${i}`,
      condition: { type: "text", text: "w".repeat(350) } }));
    await call("a", "validate", { phase: "orders", turn: 0, command });
    const briefing = "界".repeat(1000);
    const tooLarge = { groups: [{ ...command.groups[0], briefing }] };
    const bracket = e => {
      const issue = e.issues?.[0];
      assert.equal(issue?.code, "CAPTAIN_INPUT_LIMIT");
      assert.equal(issue.path, "groups[0].briefing");
      assert.ok(issue.actual > issue.budget && issue.overBy === issue.actual - issue.budget);
      assert.ok(issue.fields.some(f => f.path === "groups[0].briefing" && f.bytes === Buffer.byteLength(JSON.stringify(briefing))));
      return true;
    };
    await assert.rejects(call("a", "validate", { phase: "orders", turn: 0, command: tooLarge }), bracket);
    await assert.rejects(call("a", "orders", { turn: 0, command: tooLarge }), bracket);
    const authored = command.groups[0].captain;
    const compiled = { id: "c".repeat(64), policyHash: C.policyHash(authored) };
    const embedded = "Report changes in coverage.";
    command.groups[0].captain = { ...authored, briefing: embedded, compiled };
    await assert.rejects(call("a", "orders", { turn: 0, command }), error =>
      error.code === "INVALID_COMMAND" && error.issues?.some(issue => issue.path === "groups[0].captain.compiled"));
    compiled.policyHash = C.policyHash({ ...authored, briefing: embedded });
    const payload = { turn: 0, command: require("./helpers/ship-orders.cjs").continueUnchanged(await call("a"), command) };
    const accepted = await call("a", "orders", payload);
    assert.equal(accepted.ownPending.groups[0].captain.briefing, undefined);
    assert.equal(accepted.ownPending.groups[0].briefing, embedded);
    assert.equal((await call("a", "orders", payload)).submitted, true);
    const hash = require("../json-hash.cjs").hashJSON(payload);
    const receipt = await call("a", "receipt", { action: "orders", turn: 0, hash });
    assert.equal(receipt.hash, hash, "The raw payload still owns its exact receipt.");
    await call("b", "orders", { turn: 0, command: { groups: [] } });
    let next = await call("a");
    for (const deadline = Date.now() + 10000; next.resolving && Date.now() < deadline; next = await call("a"))
      await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(next.turn, 1);
    assert.equal(next.own[0].captain.program.watch.wakeWhen.length, 12);
    const briefOnly = { groups: [{ shipIds: ["a-1"], briefing }] };
    await assert.rejects(call("a", "validate", { phase: "orders", turn: next.turn, command: briefOnly }), bracket);
    await assert.rejects(call("a", "orders", { turn: next.turn, command: briefOnly }), bracket);
    briefOnly.groups[0].briefing = "Report new bearings.";
    await call("a", "orders", { turn: next.turn, command: briefOnly });
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
test("briefing admission counts both the installed amendment and its original directive", () => {
  const directive = program();
  directive.watch.wakeWhen = [{ id: "one", condition: { type: "text", text: "Notice new bearings." } }];
  const amended = { ...directive, watch: { ...directive.watch,
    wakeWhen: Array.from({ length: 12 }, (_, i) => ({ id: `text-${i}`,
      condition: { type: "text", text: "w".repeat(275) } })) } };
  const ship = { id: "a-1", flight: { mode: "coast" }, systems: {},
    captain: { program: amended, fleetDirective: { program: directive } } };
  const briefing = "界".repeat(1000), group = { shipIds: [ship.id], briefing };
  const { directive: baseline } = require("../play-commands.js").effectiveCaptainDirective(ship, {}, 0);
  const fit = (standing, original) => O.programFit(standing, { directive: { ...baseline, revision: 1, program: original } });
  assert.ok(fit({ ...amended, briefing }, directive).fits, "Adding the brief to only one copy fits.");
  const both = fit({ ...amended, briefing }, { ...directive, briefing });
  const [issue] = O.commandProgramIssues({ groups: [group] }, () => ship);
  assert.equal(issue?.path, "groups[0].briefing");
  assert.deepEqual([issue.actual, issue.budget], [both.issues[0].actual, both.issues[0].budget]);
});
for (const reset of [false, true]) test(`watch admission matches the installed directive after ${reset ? "resetting" : "propagating"} overrides`, () => {
  const Commands = require("../play-commands.js"), w = S.create(1573, 125, { decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, laser: 8 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(s => s.side === "a"), shipIds = [ship.id];
  const moduleMissions = Object.fromEntries(ship.inventory.filter(m => m.type === "laser")
    .map(m => [m.id, { enabled: false, mode: "fixed", heading: 1 }]));
  S.applyCommands(w, "a", { groups: [{ shipIds, moduleMissions }] }, { assess: false });
  const captain = { ...C.standingOrders(), reviewSeconds: 300, watch: { options: [],
    wakeWhen: Array.from({ length: 12 }, (_, i) => ({ id: `sized-${i}`,
      condition: { type: "text", text: "w".repeat(reset ? 385 : 355) } })) } };
  const schedule = { period: 12, duty: .5, phase: .1 }, group = { shipIds, captain, briefing: "Report coverage.",
    systems: { laser: { schedule } }, ...(reset ? { resetModuleMissions: ["laser"] } : {}) };
  const command = { groups: [group] }, projected = Commands.effectiveCaptainDirective(ship, group, w.time);
  const expected = O.programFit(projected.program, { directive: projected.directive });
  if (reset) assert.equal(S.validateSubmission(w, "a", command).valid, true);
  else assert.throws(() => S.validateSubmission(w, "a", command), error =>
    error.issues?.[0]?.code === "CAPTAIN_INPUT_LIMIT" && error.issues[0].actual === expected.reviews[0].largestBytes);
  const sandbox = S.clone(w);
  S.applyCommands(sandbox, "a", command, { assess: false });
  const installed = sandbox.ships.find(s => s.id === ship.id).captain;
  assert.deepEqual(installed.fleetDirective.moduleMissions, reset ? {} :
    Object.fromEntries(Object.entries(moduleMissions).map(([id, mission]) => [id, { ...mission, schedule }])));
  assert.deepEqual(installed.fleetDirective, projected.directive);
  const measured = O.programFit(installed.program, { directive: installed.fleetDirective });
  assert.deepEqual(expected.reviews, measured.reviews);
  assert.equal(measured.fits, reset);
});
test("successive laser and shield patches retain the previous module fields, while capture retasks replace them", () => {
  const Commands = require("../play-commands.js"), w = S.create(1573, 125);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 2, laser: 1, shield: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(s => s.side === "a"), shipIds = [ship.id];
  const id = type => ship.inventory.find(m => m.type === type).id;
  const laser = id("laser"), shield = id("shield"), capture = id("capture");
  const apply = patch => S.applyCommands(w, "a", { groups: [{ shipIds, ...patch }] }, { assess: false });
  apply({ moduleMissions: { [laser]: { enabled: false }, [shield]: { enabled: false } } });
  apply({ moduleMissions: { [laser]: { width: 1 }, [shield]: { width: 1 } } });
  for (const m of ship.inventory.filter(m => [laser, shield].includes(m.id))) {
    assert.equal(m.mission.enabled, false);
    assert.equal(ship.captain.fleetDirective.moduleMissions[m.id].enabled, false);
    assert.equal(ship.captain.fleetDirective.moduleMissions[m.id].width, 1);
  }
  const staged = { phase: "orders", turn: 1, command: { groups: [{ shipIds,
    moduleMissions: { [capture]: { mode: "capture", bodyId: "previous-body" } } }] } };
  const group = Commands.compose(staged, { shipId: ship.id, patch: { moduleMissions: {
    [capture]: { mode: "capture", cargoId: "new-cargo" },
  } } }).command.groups[0];
  assert.deepEqual(group.moduleMissions[capture], { mode: "capture", cargoId: "new-cargo" });
  staged.command.groups[0].moduleMissions[laser] = { enabled: false };
  const reset = Commands.compose(staged, { shipId: ship.id, patch: { moduleMissions: {
    [laser]: { width: 1 },
  }, resetModuleMissions: ["laser"] } }, { own: [ship] }).command.groups[0];
  assert.deepEqual(reset.moduleMissions[laser], { width: 1 });
});
test("effective order rows show the projected authored and live values after resetting a module", () => {
  const Commands = require("../play-commands.js"), ship = { id: "a-1", flight: { mode: "coast" },
    systems: { laser: { enabled: false, width: 2, mode: "auto" } },
    inventory: [{ id: "laser", type: "laser", hp: 1, mission: { enabled: false, width: 2, mode: "fixed" } }],
    captain: { program: C.standingOrders(), fleetDirective: {
      systems: { laser: { enabled: true, width: 2, mode: "auto" } },
      moduleMissions: { laser: { enabled: false, mode: "fixed" } },
    } } };
  const patch = { resetModuleMissions: ["laser"], moduleMissions: { laser: { width: 1 } } };
  const [row] = Commands.effectiveOrderTable(ship, { patch }).rows;
  assert.deepEqual(row.authored, { enabled: true, width: 1, mode: "auto" });
  assert.deepEqual(row.effective, { enabled: false, width: 1, mode: "auto" });
});
test("G16 regression: status says what each captain will do; deliberate deterministic or inert programs are not routing anomalies", async () => {
  const w = world(), f = providers(), a = w.ships[0];
  const protect = { id: "protect", when: "shield-low", shieldBelow: .5, description: "Protect.", orders: { flight: { mode: "evasive", duration: 30 } } };
  install(w, { ...C.standingOrders(), reviewSeconds: 15, responses: [protect] });
  await C.review(w, S, f.runtime);
  assert.equal(C.routingStatus(a).lastReason, "watch-absent", "raw operator routing is unchanged");
  const summary = () => Play.inspect(Play.commander(S.observe(w, "a")), { kind: "officers", id: a.id, facet: "summary" }).data;
  let detail = summary();
  assert.equal(detail.policy, "deterministic: shield<50% → protect; no model consult");
  assert.equal(detail.installed, "deterministic");
  assert.deepEqual(detail.responses, ["protect armed (shield<50%)"]);
  assert.ok(!JSON.stringify(detail).includes("watch-absent"), "a deterministic program by design is not reported as watch-absent");
  assert.match(detail.routing.lastReason, /deterministic reflexes armed.*model watch not configured/);
  install(w, { ...C.standingOrders(), reviewSeconds: 15, watch: { verbs: [], points: [], options: [], wakeWhen: [] } });
  w.time += 30; await C.review(w, S, f.runtime);
  detail = summary();
  assert.match(detail.policy, /^watch 0 options, 0 wakes; Decision1 reviews/);
  assert.equal(detail.installed, "watch");
  assert.ok(!JSON.stringify(detail).includes("no-authorized-alternatives"));
  assert.equal(f.calls.choice + f.calls.conversation, 1);
  install(w, { ...C.standingOrders(), reviewSeconds: 15 });
  assert.match(summary().policy, /captain-default: no reflexes or standing orders; material event first, no commander intent/);
  install(w, { ...C.standingOrders(), orders: "Fire at confident enemy tracks.", reviewSeconds: 15 });
  detail = summary();
  assert.match(detail.policy, /prose compilation pending; installed flight, systems and reflexes act now; watch/);
  assert.equal(detail.installed, "watch");
  const orderRow = Play.decisionSituation(Play.commander(S.observe(w, "a"))).ownHulls.rows.find(r => r[0] === a.id);
  assert.match(orderRow.at(-1), /prose compilation pending/);
  const coverage = Play.decisionSituation(Play.commander(S.observe(w, "a"))).captainCoverage;
  assert.equal(coverage.counts.none, 0);
  assert.equal(coverage.counts.md1, 1);
});
test("the first-party watch-absent route is local, but injected callbacks keep durable receipts", async () => {
  const { strategy, calls } = providers();
  for (const trusted of [true, false]) {
    const w = world(), a = w.ships[0], saved = [];
    install(w, { ...C.standingOrders(), reviewSeconds: 15,
      responses: [{ id: "protect", when: "shield-low", shieldBelow: .5, description: "Protect.",
        orders: { flight: { mode: "evasive", duration: 30 } } }] });
    const composed = { ...strategy, maxConcurrentDecisions: 2,
      ...(!trusted ? { decide: (packet, context) => strategy.decide(packet, context) } : {}) };
    const runtime = Object.assign(C.createRuntime({ strategy: composed,
      recordProvider(entries) { saved.push(...entries); } }), { turn: 0 });
    await C.review(w, S, runtime);
    const entry = w.captainLog.find(entry => entry.shipId === a.id);
    assert.equal(entry.routing.reason, "watch-absent");
    assert.equal(entry.decision.kind, "continue");
    if (trusted) {
      assert.equal(entry.requestHash, undefined);
      assert.ok(!saved.some(receipt => receipt.shipId === a.id));
    } else {
      const receipt = saved.find(receipt => receipt.shipId === a.id);
      assert.match(receipt.requestHash, /^[a-f0-9]{64}$/);
    }
  }
  assert.deepEqual(calls, { choice: 0, conversation: 0 });
});
