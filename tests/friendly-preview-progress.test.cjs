"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process"), fs = require("node:fs"), Module = require("node:module");
const S = require("../system-model.js"), { hash } = require("../system-service.cjs");
function fixture(S) {
  const w = S.create(1573, 12, { rulesVersion: 19 });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival);
    p.ships = p.ships.slice(0, 2); p.speed = 0;
    for (const s of p.ships) s.modules = { drive: 5, capture: 1 };
    S.deploy(w, side, p);
  }
  w.time = 10136.96715325553;
  const [source, target] = w.ships.filter(s => s.side === "b");
  const body = w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(w.bodies, body.id, w.time);
  Object.assign(source, { layer: 0, x: pose.x + body.radius + 2, y: pose.y, vx: pose.vx - 100, vy: pose.vy });
  Object.assign(target, { layer: 0, x: pose.x + body.radius + 10000, y: pose.y, vx: pose.vx, vy: pose.vy });
  return { w, source, target, command: { groups: [{ shipIds: [source.id], flight: { mode: "rendezvous", shipId: target.id } }] } };
}
test("friendly rendezvous accepts emergency power and uses its increased force", () => {
  const { w, source, target, command } = fixture(S);
  Object.assign(source, { x: 1000000, y: 0, vx: 0, vy: 0 });
  Object.assign(target, { x: 1001000, y: 0, vx: 0, vy: 0 });
  const flight = command.groups[0].flight;
  flight.emergencyPower = true;
  assert.equal(S.validateCommands(w, "b", command, { assess: false }).valid, true);
  S.applyCommands(w, "b", command, { assess: false });
  S.dockTargets(w);
  const force = S.gatewayForce(source, w.bodies, w.time);
  assert.equal(force.emergencyPower, true);
  assert.ok(Math.hypot(force.x, force.y) > S.acceleration(source) * S.mass(source));
  assert.ok(Math.hypot(force.x, force.y) <= S.acceleration(source, true) * S.mass(source) + 1e-8);
  flight.bodyId = w.bodies[1].id;
  assert.throws(() => S.validateCommands(w, "b", command, { assess: false }),
    error => error.issues.some(issue => issue.code === "FRIENDLY_TARGET_SCHEMA" && /emergencyPower/.test(issue.message)));
});
test("large unaligned-epoch friendly collision forecast completes in a bounded child, reports impact and replays exactly", () => {
  const child = spawnSync(process.execPath, ["-e", `
    const assert = require("node:assert/strict"), S = require("./system-model.js");
    const fixture = ${fixture.toString()}, {w, source, command} = fixture(S);
    const before = JSON.stringify(w), start = performance.now();
    const result = S.preview(w,"b",command,{horizon:12000});
    assert.equal(JSON.stringify(w),before);
    assert.deepEqual(S.preview(S.clone(w),"b",command,{horizon:12000}),result);
    const path = result.paths.find(p=>p.id===source.id);
    assert.equal(path.failure.code,"PREDICTED_SURFACE_IMPACT");
    assert.equal(path.docking.status,"failed");
    assert.equal(path.docking.guidance,undefined);
    assert.ok(result.end >= path.failure.time && result.end <= w.time+12000);
    console.log(JSON.stringify({ms:performance.now()-start,failure:path.failure.code,end:result.end}));
  `], { cwd: require("node:path").resolve(__dirname, ".."), timeout: 10000, encoding: "utf8" });
  assert.equal(child.error, undefined, child.error?.message);
  assert.equal(child.status, 0, child.stderr);
  assert.ok(JSON.parse(child.stdout).ms < 10000);
});
test("inactive docking sources cannot pin step size at an expired cache or complete coupling", () => {
  const { w, source, target, command } = fixture(S);
  S.applyCommands(w, "b", command, { assess: false });
  source.layer = target.layer = 2;
  source.x = target.x = 0; source.y = target.y = 0; source.vx = target.vx = source.vy = target.vy = 0;
  source.alive = false;
  source.docking.guidance.until = w.time;
  source.docking.since = w.time - 10;
  assert.equal(S.stepSize(w, 30), 30);
  S.dockingStep(w, 10);
  assert.equal(source.localFleetId, undefined);
  assert.equal(source.docking.status, "failed"); assert.equal(source.docking.guidance, undefined);
  assert.equal(source.docking.dwell, 0);
  assert.equal(S.observe(w, "b").own.find(s => s.id === source.id).docking.reason, "Source no longer operational.");
});
test("rescue preview separates merge, local-fleet transfer and matched-only rendezvous before a boundary", () => {
  const { w, source, target } = fixture(S);
  Object.assign(source, { layer: 2, x: 1000000, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
  Object.assign(target, { layer: 2, x: 1000000.25, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
  delete source.localFleetId; delete target.localFleetId; w.localCouplings = {};
  const before = hash(w), readyAt = w.time + S.RULES.dockDwell;
  const run = flight => S.preview(w, "b", { duration: 60, groups: [{ shipIds: [source.id], flight }] }, { horizon: 20 });
  const joined = run({ mode: "rendezvous", shipId: target.id }).rescueReadiness[0];
  assert.equal(joined.current.status, "unassociated");
  assert.equal(joined.prerequisites.continuousSeconds, 10);
  assert.ok(Math.abs(joined.earliestTransferAt - readyAt) < .001);
  assert.ok(Math.abs(joined.nextRequestedBoundaryAt - (w.time + 60)) < .001);
  assert.equal(joined.closestApproach.distanceGate, "met");
  assert.equal(joined.closestApproach.speedGate, "met");
  assert.equal(joined.transfer.status, "predicted-associated");
  assert.equal(joined.survival.combatSurvival, "unknown");
  const matched = run({ mode: "sequence", legs: [
    { mode: "rendezvous", shipId: target.id, timeout: 30 }, { mode: "coast", duration: 30 },
  ] }).rescueReadiness[0];
  assert.equal(matched.earliestTransferAt, null);
  assert.match(matched.association, /matched-only/);
  const merge = S.preview(w, "b", { duration: 60,
    reconfigure: [{ kind: "dock", shipId: source.id, targetId: target.id }] }, { horizon: 20 }).rescueReadiness[0];
  assert.ok(Math.abs(merge.earliestMergeAt - readyAt) < .001);
  assert.equal(merge.earliestTransferAt, null);
  assert.match(merge.association, /whole-source-merged/);
  assert.equal(hash(w), before, "readiness and merge forecasts cannot change hardware, association or clocks");
});
test("rescue forecast includes a drafted separation pod and uses its initial post-topology own navigation", () => {
  const { w, source, target } = fixture(S);
  Object.assign(source, { layer: 2, x: 1000000, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
  Object.assign(target, { layer: 2, x: 1000000.25, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
  const capture = target.inventory.find(m => m.type === "capture"), before = hash(w);
  const result = S.preview(w, "b", { duration: 60,
    reconfigure: [{ kind: "separate", shipId: target.id, moduleIds: [capture.id], childId: "b-pod" }],
    groups: [{ shipIds: [source.id], flight: { mode: "rendezvous", shipId: "b-pod" } }],
    hold: ["b-pod"] }, { horizon: 20 });
  const row = result.rescueReadiness.find(r => r.targetId === "b-pod");
  assert.ok(row);
  assert.equal(row.current.rangeKm, .25);
  assert.equal(row.current.sameFleet, false);
  assert.equal(row.transfer.status, "predicted-associated");
  assert.equal(row.survival.missingHullForecasts.length, 0);
  assert.equal(hash(w), before);
});
test("G16 split-created hull previews station/capture and orbit/capture sequences without a prior flight", () => {
  const { w, source, target } = fixture(S);
  const body = w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(w.bodies, body.id, w.time);
  (w.intel.b.bodyEvidence ||= {})[body.id] = { bodyId: body.id, status: "surveyed", epoch: w.time };
  Object.assign(source, { layer: 2, x: 1000000, y: 0, vx: 0, vy: 0 });
  Object.assign(target, { layer: 0, x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy });
  const moduleIds = [target.inventory.find(m => m.type === "capture").id,
    ...target.inventory.filter(m => m.type === "drive").slice(0, 2).map(m => m.id)], before = hash(w);
  const goals = [
    { mode: "station", bodyId: body.id, offset: { x: body.radius + 80, y: 0 }, timeout: 240 },
    { mode: "orbit", bodyId: body.id, altitude: 40, arrivalAngle: -.73, hold: "station", timeout: 240 },
    { mode: "waypoint", point: { layer: 0, x: target.x, y: target.y, vx: target.vx, vy: target.vy }, timeout: 240 },
  ];
  for (const goal of goals) {
    const result = S.preview(w, "b", {
      reconfigure: [{ kind: "separate", shipId: target.id, moduleIds, childId: "b-5" }],
      groups: [{ shipIds: ["b-5"], flight: { mode: "sequence", legs: [goal,
        { mode: "capture", bodyId: body.id, timeout: 1100 }] } }],
    }, { horizon: 5 });
    const path = result.paths.find(p => p.id === "b-5");
    assert.equal(path.rendezvous.goal, goal.mode);
    assert.equal(path.rendezvous.safeRoute.through, result.end);
    if (goal.mode === "waypoint") {
      assert.equal(path.rendezvous.activation.replacing, true);
      assert.equal(path.rendezvous.activation.at, w.time);
      assert.equal(path.rendezvous.activation.priorAt, null);
    }
    assert.equal(hash(w), before, "forecast cannot install the split or advance own state");
  }
});
test("rescue review identifies retained rendezvous overriding dock and previews an explicit merge recovery", () => {
  const P = require("../play-state.js"), { w, source, target } = fixture(S);
  Object.assign(source, { layer: 2, x: 1000000, y: 0, vx: 0, vy: 0,
    flight: { mode: "rendezvous", shipId: target.id } });
  Object.assign(target, { layer: 2, x: 1000000.25, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
  delete source.localFleetId; delete target.localFleetId; w.localCouplings = {};
  const before = hash(w), command = { duration: 60,
    reconfigure: [{ kind: "dock", shipId: source.id, targetId: target.id }] };
  const forecast = S.preview(w, "b", command, { horizon: 20 }), row = forecast.rescueReadiness[0];
  assert.match(row.modeConflict, /rendezvous takes precedence/);
  assert.equal(row.earliestMergeAt, null);
  assert.equal(row.association, "local-fleet");
  assert.match(row.recovery, /replace.*rendezvous with coast/);
  assert.equal(P.compactAgentPreview(forecast).rescueReadiness.rows[0].modeConflict, row.modeConflict);
  const review = P.decisionReview(P.commander(S.observe(w, "b")), command);
  assert.ok(review.ships.find(s => s.shipId === source.id).warnings.some(r => /no whole-source merge/.test(r.message)));
  const recovered = S.preview(w, "b", { ...command, groups: [{ shipIds: [source.id], flight: { mode: "coast" } }] },
    { horizon: 20 }).rescueReadiness[0];
  assert.equal(recovered.modeConflict, null);
  assert.ok(Math.abs(recovered.earliestMergeAt - (w.time + 10)) < .001);
  assert.equal(hash(w), before);
});
test("nonpositive and sub-ULP forecast steps fail structurally without mutation instead of looping", () => {
  const { loadIsolatedSystem } = require("./helpers/load-system.cjs");
  const { w, command } = fixture(S), before = hash(w);
  for (const dt of ["0", "-1", "Number.EPSILON", "NaN"]) {
    const isolated = loadIsolatedSystem({
      patch: {
        "system-forecast.js": source => source.replace(
          "ctx.stepSize(copy, end - copy.time, ship => forecastContacts(ship).guidance)",
          dt,
        ),
      },
    });
    assert.throws(() => isolated.preview(w, "b", command, { horizon: 12000 }),
      // b66066d reports a structured per-ship/leg guidance-forecast failure instead of a bare horizon issue.
      e => e.code === "INVALID_COMMAND" && e.issues.length > 0 && e.issues.every(issue =>
        issue.code === "FORECAST_NO_CLOCK_PROGRESS" && issue.time === w.time && issue.category === "guidance-forecast" &&
        command.groups.some((g, i) => g.shipIds.includes(issue.shipId) && issue.path.startsWith(`groups[${i}].flight`))));
    assert.equal(hash(w), before);
  }
});
