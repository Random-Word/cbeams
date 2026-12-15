"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process"), fs = require("node:fs"), Module = require("node:module");
const S = require("../system-model.js"), { hash } = require("../system-service.cjs");
function fixture(S, hulls = 2) {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival);
    p.ships = hulls === 2 ? p.ships.slice(0, 2) : Array.from({ length: hulls }, (_, i) =>
      ({ ...p.ships[0], id: `${side}-${i + 1}`, offset: i * 1000 }));
    p.speed = 0;
    for (const s of p.ships) s.modules = { drive: hulls === 2 ? 5 : 2, capture: 1 };
    S.deploy(w, side, p);
  }
  w.time = 10136.96715325553;
  const [source, target] = w.ships.filter(s => s.side === "b");
  const body = w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(w.bodies, body.id, w.time);
  Object.assign(source, { layer: 0, x: pose.x + body.radius + 2, y: pose.y, vx: pose.vx - 100, vy: pose.vy });
  Object.assign(target, { layer: 0, x: pose.x + body.radius + 10000, y: pose.y, vx: pose.vx, vy: pose.vy });
  return { w, source, target, command: { groups: [{ shipIds: [source.id], flight: { mode: "rendezvous", shipId: target.id } }] } };
}
test("a distant dock does not impose quarter-second fleet steps on a long layer-0 clearance", () => {
  const { loadIsolatedSystem } = require("./helpers/load-system.cjs");
  const spans = [];
  const model = loadIsolatedSystem({
    hooks: { spans },
    patch: { "system-forecast.js": source => source
      .replace("    let forecastSteps = 0;",
        "    const span = { start: copy.time, through: copy.time, steps: 0 }; __hooks.spans.push(span);\n$&")
      .replace("      if (++forecastSteps % 64 === 0) yield;", "$&\n      span.steps++; span.through = copy.time;") },
  });
  const { w, source, target } = fixture(model, 12);
  Object.assign(w, { time: 5520, turn: 19, mode: "tactical" });
  for (const [i, ship] of w.ships.entries()) Object.assign(ship, { layer: 0,
    x: 900000 + i * 15000, y: 200000 + i * 1800, vx: 0, vy: 0, flight: { mode: "coast" } });
  Object.assign(source, { x: 900000, y: 200000, vx: 590 });
  Object.assign(target, { x: 1000000, y: 200000, vx: 600 });
  const unrelated = w.ships.find(s => s.side === "b" && s !== source && s !== target);
  const duration = 20000, longer = 24000;
  model.applyCommands(w, "b", { groups: [
    { shipIds: [target.id], flight: { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: 1, duration }] } },
    { shipIds: [unrelated.id], flight: { mode: "sequence", legs: [{ mode: "coast", duration: longer }] } },
  ] }, { assess: false, combatWarnings: false });
  const draft = { duration: 600, reconfigure: [{ kind: "dock", shipId: source.id, targetId: target.id }] };
  const before = hash(w), through = w.time + duration;
  function boundedRollout(until) {
    const lastStep = Math.max(...spans.map(span => span.through));
    assert.ok(lastStep >= until - 30 && lastStep <= until,
      `clearance integrated to ${lastStep}, expected checks through ${until}`);
    const steps = spans.reduce((sum, span) => sum + span.steps, 0);
    assert.ok(steps < 6000, `forecast consumed ${steps} steps over ${duration} seconds`);
    spans.length = 0;
  }
  for (const horizon of [60, 600]) {
    const result = model.preview(w, "b", draft, { horizon });
    const targetPath = result.paths.find(p => p.id === target.id), [rescue] = result.rescueReadiness;
    assert.equal(result.end, w.time + horizon);
    assert.equal(targetPath.surfaceAssessment.through, through);
    assert.equal(result.paths.find(p => p.id === unrelated.id).surfaceAssessment.through, w.time + longer);
    assert.equal(rescue.earliestMergeAt, null);
    assert.equal(rescue.closestApproach.distanceGate, "not-met");
    boundedRollout(w.time + longer);
  }
  assert.equal(model.validateCommands(w, "b", draft).valid, true);
  boundedRollout(through);
  assert.equal(hash(w), before, "forecast and validation cannot change the accepted boundary");
});
test("a closing dock brakes, matches and dwells with the adaptive cadence", () => {
  const { w, source, target } = fixture(S);
  w.mode = "tactical";
  Object.assign(source, { layer: 2, x: 960, y: 0, vx: 6, vy: 0, flight: { mode: "coast" } });
  Object.assign(target, { layer: 2, x: 1000, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
  const draft = { duration: 600, reconfigure: [{ kind: "dock", shipId: source.id, targetId: target.id }] };
  const run = horizon => S.preview(w, "b", draft, { horizon }).rescueReadiness[0];
  const fine = run(60), adaptive = run(600);
  assert.equal(adaptive.transfer.status, "whole-source-merged");
  assert.equal(adaptive.closestApproach.distanceGate, "met");
  assert.equal(adaptive.closestApproach.speedGate, "met");
  assert.ok(Math.abs(adaptive.earliestMergeAt - fine.earliestMergeAt) < 1.5);
  assert.ok(adaptive.chain.gates.matchedByAt >= adaptive.closestApproach.firstSampledMatchAt - .25 - 1e-8);
  assert.equal(adaptive.earliestMergeAt - adaptive.chain.gates.matchedByAt, S.RULES.dockDwell);
});
test("cross-limb friendly rendezvous and docking clear moving public surfaces in preview and live motion", () => {
  for (const [bodyId, merge, distance] of [["planet-2", false, 7000], ["planet-1-moon-1", true, 11000]]) {
    const { w, source, target, command } = fixture(S);
    w.time = 0;
    const body = w.bodies.find(b => b.id === bodyId), p = S.bodyPose(w.bodies, bodyId, w.time);
    Object.assign(source, { x: p.x - distance, y: p.y, vx: p.vx, vy: p.vy });
    Object.assign(target, { x: p.x + distance, y: p.y, vx: p.vx, vy: p.vy });
    const draft = merge ? { reconfigure: [{ kind: "dock", shipId: source.id, targetId: target.id }] } : command;
    const before = hash(w), receiverFlight = S.clone(target.flight);
    const path = S.preview(w, "b", draft, { horizon: 750 }).paths.find(path => path.id === source.id);
    assert.equal(hash(w), before, "preview must leave the accepted boundary unchanged");
    assert.equal(path.failure, null);
    assert.equal(path.docking.status, merge ? "merged" : "local-fleet");
    assert.ok(path.points.some(q => Math.abs(q.y - S.bodyPose(w.bodies, bodyId, q.time).y) > body.radius),
      `${bodyId}: forecast must take the limb rather than the direct line`);

    S.applyCommands(w, "b", draft);
    const completed = () => merge ? !source.inventory.length : source.friendlyArrival?.completedAt !== undefined;
    let limb = false, previousX = -distance, previousY = 0;
    while (w.time < 750 - 1e-8 && source.alive && !completed()) {
      const dt = S.stepSize(w, Math.min(7.13, 750 - w.time));
      assert.ok(dt > 0);
      S.moveShips(w, dt); S.afterStep(w, dt);
      const pose = S.bodyPose(w.bodies, bodyId, w.time);
      const x = source.x - pose.x, y = source.y - pose.y;
      if (previousX <= 0 && x >= 0 && Math.min(Math.abs(previousY), Math.abs(y)) > body.radius &&
          previousY * y > 0) limb = true;
      previousX = x; previousY = y;
    }
    assert.equal(w.events.some(e => e.type === "surface-impact" && [source.id, target.id].includes(e.shipId)), false);
    assert.ok(limb, `${bodyId}: live trajectory clears the limb`);
    assert.ok(completed(), `${bodyId}: direct guidance resumes after clearing the limb`);
    assert.equal(target.alive, true);
    assert.deepEqual(target.flight, receiverFlight);
  }
});
test("an unreachable dock still reports and blocks a public surface impact before coupling", () => {
  const { w, source, target } = fixture(S);
  const draft = { duration: 600, reconfigure: [{ kind: "dock", shipId: source.id, targetId: target.id }] };
  const forecast = S.preview(w, "b", draft, { horizon: 60 });
  const path = forecast.paths.find(p => p.id === source.id), [rescue] = forecast.rescueReadiness;
  assert.equal(path.failure.code, "PREDICTED_SURFACE_IMPACT");
  assert.equal(rescue.earliestMergeAt, null);
  assert.ok(Math.abs(rescue.survival.hulls.find(row => row.shipId === source.id).surfaceImpactAt - path.failure.time) < .001);
  assert.throws(() => S.validateCommands(w, "b", draft),
    e => e.issues?.some(issue => issue.shipId === source.id && issue.code === "PREDICTED_SURFACE_IMPACT"));
});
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
    assert.ok(path.collision && path.impact.time === path.failure.time);
    assert.notEqual(path.docking?.status,"local-fleet");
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
  w.publicStartingSites = [{ bodyId: body.id, initialEpoch: 0, knowledge: "public-starting-site" }];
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
test("an explicit dock takes precedence over standing rendezvous during rescue", () => {
  const P = require("../play-state.js"), { w, source, target } = fixture(S);
  Object.assign(source, { layer: 2, x: 1000000, y: 0, vx: 0, vy: 0,
    flight: { mode: "rendezvous", shipId: target.id } });
  Object.assign(target, { layer: 2, x: 1000000.25, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
  delete source.localFleetId; delete target.localFleetId; w.localCouplings = {};
  S.observe(w, "b");
  const before = hash(w), command = { duration: 60,
    reconfigure: [{ kind: "dock", shipId: source.id, targetId: target.id }] };
  const forecast = S.preview(w, "b", command, { horizon: 20 }), row = forecast.rescueReadiness[0];
  assert.ok(Math.abs(row.earliestMergeAt - (w.time + 10)) < .001);
  assert.equal(P.compactAgentPreview(forecast).rescueReadiness.rows[0].earliestMergeAt, row.earliestMergeAt);
  assert.equal(hash(w), before);
});
test("nonpositive and sub-ULP forecast steps fail structurally without mutation instead of looping", () => {
  const { loadIsolatedSystem } = require("./helpers/load-system.cjs");
  const { w, command } = fixture(S), before = hash(w);
  for (const dt of ["0", "-1", "Number.EPSILON", "NaN"]) {
    const isolated = loadIsolatedSystem({
      patch: {
        "system-forecast.js": source => source.replace(
          "ctx.stepSize(copy, stepEnd - copy.time, guidanceFor, projection)",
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
