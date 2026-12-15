"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), Scenario = require("../skirmish-scenario.js");
const Commands = require("../play-commands.js"), Play = require("../play-state.js");
const Tools = require("../order-tool-registry.cjs"), Replay = require("../replay-frames.cjs");
const Runner = require("../skirmish-run.cjs");
const v3 = (options = {}) => S.create(1573, 73, { scenario: Scenario.V3_ID, rulesVersion: 21, ...options });
const pose = ({ x, y, vx, vy }) => ({ x, y, vx, vy });
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
const place = (plan, i, fields) => { plan.ships[i].placement = { bearing: 1.23456789, radiusKm: 14000, mode: "stationary", ...fields }; };
const issue = (w, side, plan, code, path) => assert.throws(() => S.validateDeployment(w, side, plan),
  error => error.issues?.some(row => row.code === code && row.path === path));
function backupForecast(options = {}, count = 4, side = "b") {
  const w = v3({ defenderSide: "b", ...options });
  for (const owner of ["a", "b"]) S.deploy(w, owner, S.observe(w, owner).plan);
  const own = w.ships.filter(s => s.side === side);
  const ids = own.filter(s => s.inventory.some(m => m.type === "capture")).slice(0, count).map(s => s.id);
  const command = { duration: 60, groups: ids.map(id => ({ shipIds: [id], flight: { mode: "sequence", legs: [
    { mode: "orbit", bodyId: w.skirmish.bodyId, altitude: 80, timeout: 300 },
    { mode: "capture", bodyId: w.skirmish.bodyId, timeout: options.excavationDone === 3600 ? 500 : 4100 },
  ] } })), continue: own.filter(s => !ids.includes(s.id)).map(s => s.id) };
  return { w, ids, command };
}
const couplingOnly = { excavationDone: 3600, attackerDistance: 3000, engagementMargin: 0 };

test("v3 heuristic policies recover from the bounded guidance rejection and advance over HTTP", { timeout: 90000 }, async t => {
  const fs = require("node:fs/promises"), path = require("node:path"), { randomUUID } = require("node:crypto");
  const { setTimeout: sleep } = require("node:timers/promises");
  const { createGameServer } = require("../game-server.cjs");
  const dir = path.join(__dirname, "..", ".test-work", `skirmish-heuristics-${randomUUID()}`);
  const server = createGameServer({ logDir: dir, liveReplay: false });
  t.after(async () => { await server.shutdown(); await fs.rm(dir, { recursive: true, force: true }); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url)).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  async function request(route, headers, body) {
    const response = await fetch(url + route, { headers, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
    const value = await response.json();
    assert.ok(response.ok, `HTTP ${response.status}: ${JSON.stringify(value)}`);
    return value;
  }
  const content = { "Content-Type": "application/json" };
  const made = await request("/api/system/matches", { ...content, "X-Cbeams-Token": token }, {
    scenario: Scenario.V3_ID, seed: 1573, relicSeed: 1573, budget: 125, controllers: { a: "heuristic", b: "heuristic" },
  });
  const route = `/api/system/matches/${made.matchId}`;
  const headers = { ...content, Authorization: `Bearer ${made.players.b.token}` };
  let state = await request(route, headers);
  assert.equal(state.timeLimit, 4500);
  for (let turn = 0; turn < 3; turn++) {
    assert.equal(state.phase, "planning");
    const before = state.time;
    state = await request(route + "/step", headers, { turn });
    const deadline = Date.now() + 20000;
    while (state.resolving && Date.now() < deadline) { await sleep(20); state = await request(route, headers); }
    assert.equal(state.transitionFailure, null);
    assert.equal(state.turn, turn + 1);
    assert.ok(state.time > before);
    assert.equal((await server.waitForSave(made.matchId)).state, "durable");
  }
});

test("v3 opt-in selects full-duration secure-on-site defaults, using the real approach calculator", () => {
  for (const budget of [25, 125, 300]) {
    const params = Scenario.parameters({ scenario: Scenario.V3_ID, seed: 1573, budget });
    assert.equal(params.approachFleetBudget, budget);
    assert.deepEqual([params.attackerDistance, params.attackerSpeed, params.excavationDone, params.engagementMargin,
      params.remainingSecureTime, params.timeLimit, params.strategicPlanningWindow], [24000, 40, 0, 750, 3900, 4500, 60]);
    if (budget === 125) assert.deepEqual([params.nominalWeaponRangeEntryTime, params.nominalApproachTime], [545, 627]);
  }
  const w = v3(), defender = S.observe(w, "a"), attacker = S.observe(w, "b");
  assert.equal(w.sites[w.skirmish.bodyId].excavation, 0);
  assert.equal(w.rules.timeLimit, 4500);
  assert.equal(defender.commandLimits.defaultDuration, 60);
  assert.equal(defender.commandLimits.maxDuration, 60);
  assert.match(defender.missionBriefing, /3900 s.*24000 km.*627 s.*545 s.*15,000 km/s);
  assert.match(attacker.missionBriefing, /prevent|stop/i);
  assert.doesNotMatch(attacker.missionBriefing, /15,000|entryBearing/);
  assert.equal(Runner.scenarioConfiguration({ scenarioKind: Scenario.V3_ID }).timeLimit, 4500);
  assert.equal(Runner.scenarioConfiguration().timeLimit, 1350);
});

test("v2 legacy stock poses stay exact; v3 preserves the unedited defender ring and rotates group tangent", () => {
  const old = S.create(1573, 73, { scenario: Scenario.ID }), fresh = v3();
  const plans = ["a", "b"].map(side => S.observe(old, side));
  for (const o of plans) S.deploy(old, o.side, o.plan);
  const [a, b] = plans;
  for (const o of plans) {
    const { radius, origin } = o.arrival, defender = o.side === "a";
    const moon = o.bodies.find(body => body.id === old.skirmish.bodyId);
    const fleet = old.ships.filter(s => s.side === o.side), n = fleet.length;
    for (const [i, s] of fleet.entries()) {
      const angle = o.plan.bearing + (i - (n - 1) / 2) * (defender ? 10 : 200) / radius;
      const speed = defender ? Math.sqrt(moon.mu / radius) : 40, heading = angle + (defender ? Math.PI / 2 : Math.PI);
      assert.deepEqual(pose(s), { x: origin.x + radius * Math.cos(angle), y: origin.y + radius * Math.sin(angle),
        vx: origin.vx + speed * Math.cos(heading), vy: origin.vy + speed * Math.sin(heading) });
    }
  }
  const current = S.observe(fresh, "a"), unedited = Commands.deploymentPositions(current.plan, current.arrival);
  assert.deepEqual(unedited.map(pose), old.ships.filter(s => s.side === "a").map(pose));
  assert.equal(S.observe(fresh, "b").plan.speed, b.plan.speed);
  const plan = current.plan, delta = 2.4;
  plan.arrivalGroups = [{ id: "G1", entryBearing: a.plan.bearing + delta, heading: a.plan.heading, speed: a.plan.speed }];
  for (const ship of plan.ships) ship.arrivalGroup = "G1";
  const edited = Commands.deploymentPositions(plan, current.arrival).map(pose);
  assert.notDeepEqual(edited, unedited.map(pose));
  S.deploy(fresh, "a", plan);
  S.deploy(fresh, "b", S.observe(fresh, "b").plan);
  assert.deepEqual(fresh.ships.filter(s => s.side === "a").map(pose), edited);
  const { x, y, vx, vy } = current.arrival.origin;
  const [start, changed] = [unedited[0], edited[0]];
  near(changed.x - x, (start.x - x) * Math.cos(delta) - (start.y - y) * Math.sin(delta));
  near(changed.vx - vx, (start.vx - vx) * Math.cos(delta) - (start.vy - vy) * Math.sin(delta));
});

test("defender placement is closed, validated at seal, and projected identically to actual spawn", () => {
  const w = v3({ budget: 25 }), a = S.observe(w, "a"), b = S.observe(w, "b");
  place(a.plan, 0, { radiusKm: 15001 });
  issue(w, "a", a.plan, "ARRIVAL_PLACEMENT_RADIUS", "plan.ships[0].placement.radiusKm");
  place(a.plan, 0, { radiusKm: 1 });
  issue(w, "a", a.plan, "ARRIVAL_PLACEMENT_BODY", "plan.ships[0].placement.radiusKm");
  place(a.plan, 0, { mode: "stationary", extra: 1 });
  issue(w, "a", a.plan, "ARRIVAL_PLACEMENT_SCHEMA", "plan.ships[0].placement.extra");
  place(a.plan, 0, { bearing: Infinity });
  issue(w, "a", a.plan, "ARRIVAL_PLACEMENT_SCHEMA", "plan.ships[0].placement.bearing");
  place(a.plan, 0);
  place(a.plan, 1);
  issue(w, "a", a.plan, "ARRIVAL_OVERLAP", "plan.ships[1].placement");
  place(b.plan, 0);
  issue(w, "b", b.plan, "ARRIVAL_PLACEMENT_UNAVAILABLE", "plan.ships[0].placement");
  delete b.plan.ships[0].placement;
  place(a.plan, 0, { radiusKm: 15000 });
  place(a.plan, 1, { radiusKm: 11000, bearing: .51, mode: "retrograde" });
  place(a.plan, 2, { radiusKm: 9000, bearing: -.71, mode: "prograde" });
  const predicted = Commands.deploymentPositions(a.plan, a.arrival), { x, y, vx, vy } = a.arrival.origin;
  assert.equal(S.validateDeployment(w, "a", a.plan).valid, true);
  S.deploy(w, "a", a.plan); S.deploy(w, "b", b.plan);
  for (const [i, s] of w.ships.filter(ship => ship.side === "a").entries()) {
    assert.deepEqual(pose(s), pose(predicted[i]));
    assert.equal(s.flight.mode, "coast");
    const { radiusKm, mode } = a.plan.ships[i].placement;
    assert.equal(s.layer, 0); near(Math.hypot(s.x - x, s.y - y), radiusKm);
    if (mode === "stationary") assert.deepEqual([s.vx, s.vy], [vx, vy]);
    else {
      near(Math.hypot(s.vx - vx, s.vy - vy), Math.sqrt(a.arrival.placement.mu / radiusKm));
      near(((s.x - x) * (s.vx - vx) + (s.y - y) * (s.vy - vy)) / radiusKm, 0);
      assert.equal(Math.sign((s.x - x) * (s.vy - vy) - (s.y - y) * (s.vx - vx)), mode === "prograde" ? 1 : -1);
    }
  }
});

test("only the v3 defender's commander schema, own observation and private replay expose its placement", () => {
  const w = v3({ budget: 25, defenderSide: "b" }), attacker = S.observe(w, "a"), defender = S.observe(w, "b");
  assert.equal(attacker.arrival.placement.phase, undefined);
  const { bearing, heading, speed, ships } = defender.plan;
  const plan = { bearing: bearing + 1.5, heading, speed, ships: ships.map(({ systems, ...s }) => s) };
  place(plan, 0);
  const args = { action: "fit", snapshotId: "test", plan };
  assert.throws(() => Tools.deployment().assemble.decode(args));
  assert.deepEqual(Tools.deployment({ orbitalPlacement: true }).assemble.decode(args).plan, plan);
  assert.throws(() => Commands.validate({ snapshotId: "test", plan }, Commands.forObservation(attacker).edit));
  assert.doesNotThrow(() => Commands.validate({ snapshotId: "test", plan }, Commands.forObservation(defender).edit));
  S.deploy(w, "b", { ...plan, ships: plan.ships.map((s, i) => ({ ...s, systems: defender.plan.ships[i].systems })) });
  const pending = S.observe(w, "a");
  for (const field of ["plan", "arrival", "scenario", "deploymentZones", "missionBriefing"])
    assert.deepEqual(pending[field], attacker[field], `${field} is independent of the defender seal`);
  assert.deepEqual(S.observe(w, "b").plan.ships[0].placement, plan.ships[0].placement);
  S.deploy(w, "a", pending.plan);
  const view = S.observe(w, "a"), commander = Play.commander(view);
  assert.deepEqual(view.plan, attacker.plan);
  assert.deepEqual(view.contacts, []);
  assert.match(Play.decisionBriefing(commander).decisionBrief.objectiveClock.line, /3900/);
  const frame = Replay.snapshot(S, w, null, { metrics: {}, measure: (_, fn) => fn() });
  const id = plan.ships[0].id;
  assert.equal(JSON.stringify(frame.a).includes(id), false);
  assert.deepEqual(frame.a.contacts, []);
  assert.deepEqual(pose(frame.b.ships.find(s => s.id === id)), pose(frame.truth.ships.find(s => s.id === id)));
});

test("v3 defender can seal redundant public-site approaches with one predicted terminal secure", async () => {
  const { w, ids, command } = backupForecast(), before = S.observe(w, "b");
  const validated = await S.validateSubmissionAsync(w, "b", command);
  assert.equal(validated.valid, true);
  const forecast = await S.previewAsync(w, "b", command, { horizon: 4300, mandatorySafety: false });
  const paths = forecast.paths.filter(p => ids.includes(p.id));
  const pickups = paths.flatMap(p => p.milestones.pickups || []);
  assert.equal(pickups.length, 1, "backup completion cannot invent extra cargo or pickup receipts");
  const carrier = paths.find(p => p.milestones.pickupAt !== null), at = carrier.milestones.pickupAt;
  assert.ok(at > 3900 && at < 4000);
  assert.equal(forecast.stopReason, "skirmish-relic-secured");
  assert.equal(forecast.end, at);
  for (const path of paths) {
    const secure = path.captureApproach.secured;
    assert.equal(secure, forecast.objectiveResult, "one forecast-owned result shared by the published paths");
    assert.equal(path.failure, null);
    assert.equal(path.horizonLimited, false);
    assert.equal(secure.at, at);
    assert.equal(secure.etaSeconds, at - forecast.start);
    assert.equal(secure.shipId, carrier.id);
    assert.equal(secure.moduleId, pickups[0].moduleId);
    assert.equal(secure.winner, "b");
    assert.equal(secure.conditional, true);
    assert.equal(secure.assumes, "relic-present");
    assert.equal(path.milestones.securedAt, at);
    assert.equal(path.phases.operation.status, "forecast-secured-on-site");
    assert.equal(path.phases.operation.securedAt, at);
    assert.equal(path.phases.operation.securedBy, carrier.id);
    assert.match(path.operationReadiness.message, /Relic secured on site/);
    assert.equal(path.points.at(-1).time, at, "stop at the conditional objective win");
    near(path.surfaceAssessment.through, at);
    assert.equal(path.surfaceAssessment.terminalCondition.conditional, true);
    assert.equal(path.previewCoverage.status, "objective-complete");
    if (path !== carrier) {
      assert.equal(path.status, "running", "do not change the backup's standing guidance state");
      assert.equal(path.points.at(-1).mode, "capture");
      assert.equal(path.milestones.pickupAt, null);
      assert.notEqual(path.operationReadiness.stage, "cargo-acquired");
      assert.ok(!path.transitions.some(t => t.mode === "capture"));
    }
  }
  for (const path of validated.forecast) assert.equal(path.captureApproach.secured.at, at);
  assert.equal(validated.forecastCoverage.reason, "skirmish-relic-secured");
  assert.equal(validated.forecastCoverage.through, at);
  assert.deepEqual(S.observe(w, "b"), before, "forecast completion must stay in its owned forecast world");
});

test("v3 securing ends a late backup approach without claiming its orbital arrival", async () => {
  for (const sequence of [true, false]) {
    const { w, command, ids } = backupForecast(couplingOnly, 2);
    const moon = S.bodyPose(w.bodies, w.skirmish.bodyId, 0);
    const parent = S.bodyPose(w.bodies, w.bodies.find(b => b.id === w.skirmish.bodyId).parentId, 0);
    const flight = { mode: "orbit", bodyId: w.skirmish.bodyId, altitude: 100000,
      arrivalAngle: Math.atan2(moon.y - parent.y, moon.x - parent.x) };
    if (sequence) Object.assign(command.groups[1].flight.legs[0], flight, { timeout: 4400 });
    else command.groups[1].flight = flight;
    assert.equal((await S.validateSubmissionAsync(w, "b", command)).valid, true);
    const forecast = await S.previewAsync(w, "b", command, { horizon: 700, mandatorySafety: false });
    const path = forecast.paths.find(p => p.id === ids[1]);
    assert.equal(path.failure, null);
    assert.equal(path.points.at(-1).mode, "orbit", "do not manufacture a ballistic coast");
    assert.equal(path.captureApproach.orbitArrival, null);
    assert.equal(path.milestones.pickupAt, null);
    assert.deepEqual(path.transitions, []);
    assert.equal(path.previewCoverage.status, "objective-complete");
    assert.equal(forecast.end, forecast.objectiveResult.at);
    assert.ok(forecast.end < 400);
  }
});

test("v3 backup goals that fail before securing still reject the submission", async () => {
  const { w, command, ids } = backupForecast(couplingOnly, 2);
  Object.assign(command.groups[1].flight.legs[0], { arrivalAngle: w.entryBearings.b + Math.PI, timeout: 1 });
  await assert.rejects(S.validateSubmissionAsync(w, "b", command), error =>
    error.issues?.some(row => row.code === "PREDICTED_GOAL_TIMEOUT" && row.shipId === ids[1] && row.time < 300));
});

test("v3 objective win clips conditional clearance and never executes post-secure burns", async () => {
  const { w, ids, command } = backupForecast(couplingOnly, 2);
  const options = { horizon: 700, mandatorySafety: false };
  const baseline = await S.previewAsync(w, "b", command, options);
  const carrier = baseline.paths.find(p => p.milestones.pickupAt !== null), at = carrier.milestones.pickupAt;
  const point = carrier.points.find(p => p.time === at), body = S.bodyPose(w.bodies, w.skirmish.bodyId, at);
  command.groups.find(g => g.shipIds.includes(carrier.id)).flight.legs.push(
    { mode: "burn", heading: Math.atan2(body.y - point.y, body.x - point.x), power: 1, duration: 10 },
    { mode: "coast", duration: 300 });
  const forecast = await S.previewAsync(w, "b", command, options);
  const path = forecast.paths.find(p => p.id === carrier.id);
  assert.equal(path.milestones.securedAt, at);
  assert.equal(forecast.end, at);
  assert.ok(!path.transitions.some(t => t.mode === "burn"));
  assert.ok(!path.points.some(p => p.mode === "burn" || p.time > at));
  near(path.propulsion.deltaV, carrier.propulsion.deltaV);
  assert.equal(path.failure, null);
  near(path.surfaceAssessment.through, at);
  assert.ok(path.surfaceAssessment.windowEnd > at);
  assert.equal(path.surfaceAssessment.terminalCondition.at, at);
  assert.equal(path.surfaceAssessment.terminalCondition.conditional, true);
  assert.equal(forecast.paths.find(p => p.id === ids[1]).failure, null);
  assert.equal((await S.validateSubmissionAsync(w, "b", command)).valid, true);

  const backup = w.ships.find(s => s.id === ids[1]), initialBody = S.bodyPose(w.bodies, w.skirmish.bodyId, 0);
  command.groups[1].flight.legs.unshift(
    { mode: "burn", heading: Math.atan2(initialBody.y - backup.y, initialBody.x - backup.x), power: 1, duration: 10 },
    { mode: "coast", duration: 300 });
  await assert.rejects(S.validateSubmissionAsync(w, "b", command), error =>
    error.issues?.some(row => row.code === "PREDICTED_SURFACE_IMPACT" && row.shipId === ids[1] && row.time < at));
});

test("v3 attacker pickup cannot fulfill its backups through defender securing", async () => {
  const { w, ids, command } = backupForecast(couplingOnly, 2, "a");
  const forecast = await S.previewAsync(w, "a", command, { horizon: 1100, mandatorySafety: false });
  const paths = forecast.paths.filter(p => ids.includes(p.id));
  assert.equal(paths.flatMap(p => p.milestones.pickups || []).length, 1);
  assert.ok(paths.every(p => !p.captureApproach.secured));
  assert.ok(paths.some(p => p.failure?.code === "CAPTURE_TARGET_INVALIDATED" &&
    p.failure.targetReason === "no-relic-found"));
});

test("actual simulation requires a full uninterrupted 3900 seconds after first eligible work", async () => {
  const w = v3({ budget: 25 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const bodyId = w.skirmish.bodyId, p = S.bodyPose(w.bodies, bodyId, 0);
  // Keep the attacker in the match without allowing the uncommanded inward approach to interfere.
  for (const s of w.ships.filter(s => s.side === "b")) Object.assign(s, { vx: p.vx, vy: p.vy });
  const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "capture"));
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  await S.advance(w, 60);
  const started = w.time - w.sites[bodyId].excavation;
  const forecast = await S.previewAsync(w, "a", { groups: [] }, { horizon: 4000, mandatorySafety: false });
  const predicted = forecast.paths.find(p => p.id === ship.id).captureApproach.secured;
  while (w.time < 3900 && w.phase !== "complete") await S.advance(w, 60);
  assert.equal(w.winner, null);
  assert.equal(w.sites[bodyId].excavation, 3600);
  assert.ok(ship.extraction.coupling < 300);
  await S.advance(w, 60);
  assert.equal(w.winner, "a");
  assert.equal(S.observe(w, "a").outcome.reason, "skirmish-relic-secured");
  near(w.skirmish.securedAt - started, 3900);
  near(predicted.at, w.skirmish.securedAt);
  near(predicted.etaSeconds, w.skirmish.securedAt - forecast.start);
});

test("v3 keeps secure-at-limit precedence and attacker denial without a materiel tiebreak", () => {
  for (const secured of [true, false]) {
    const w = v3({ budget: 25 });
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    w.time = 4500;
    if (secured) {
      const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "capture"));
      assert.ok(Scenario.secure(w, ship, ship.inventory.find(m => m.type === "capture"), w.skirmish.bodyId, w.time));
    }
    assert.ok(Scenario.adjudicate(w));
    assert.equal(w.winner, secured ? "a" : "b");
    assert.equal(S.observe(w, "a").outcome.reason, secured ? "skirmish-relic-secured" : "skirmish-time-limit");
  }
});

test("v3 settles the exact deadline rather than publishing a planning boundary just below it", async () => {
  for (const remaining of [60, 0]) {
    const w = v3({ budget: 25 });
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    w.time = 4500 - remaining - 2.5e-11;
    await S.advance(w, 60);
    assert.equal(w.phase, "complete");
    assert.equal(w.time, 4500);
    assert.equal(S.observe(w, "a").outcome.reason, "skirmish-time-limit");
  }
});
