"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const CombatModel = require("../combat-model.js");

const PICKET_LAYOUTS = ["fleet-only", "warning-picket", "rear-picket"];
const RESOURCE_LAYOUTS = [...PICKET_LAYOUTS, "sensor-relay"];
const REPORT_LINKS = ["local", "em", "quantum"];
const SEEDS = [31415, 92653];

function scenario(id, overrides = {}) {
  return CombatModel.createScenario(id, {
    duration: 36,
    dt: 0.05,
    sampleInterval: 0.5,
    ...overrides,
  });
}

function inventory(config) {
  const friendly = config.bodies.filter(body => body.team === "friendly");
  const modules = Object.create(null);
  for (const body of friendly) {
    for (const part of body.modules) {
      modules[part.type] ??= { count: 0, mass: 0 };
      modules[part.type].count++;
      modules[part.type].mass += part.mass;
    }
  }
  return {
    hulls: friendly.length,
    hullMass: friendly.reduce((sum, body) => sum + body.hullMass, 0),
    moduleMass: friendly.reduce((sum, body) =>
      sum + body.modules.reduce((subtotal, part) => subtotal + part.mass, 0), 0),
    modules,
    installedPulsePower: (modules.laser?.count || 0) * config.laserPower,
    installedSensorPower: (modules.sensor?.count || 0) * config.sensorPower,
    totalAssignedPower: (modules.sensor?.count || 0) * config.sensorPower +
      (modules.laser?.count || 0) * config.laserPower,
    communicatorCount: modules.communicator?.count || 0,
    communicatorMass: modules.communicator?.mass || 0,
    communicatorModel: "not modeled; report transport is represented by reportLink",
  };
}

function rounded(value) {
  return Number.isFinite(value) ? Number(value.toFixed(4)) : value ?? null;
}

function positionAt(result, id, time) {
  const frames = result.frames;
  let after = frames.findIndex(frame => frame.time >= time - 1e-9);
  if (after < 0) after = frames.length - 1;
  const left = frames[Math.max(0, after - 1)];
  const right = frames[after];
  const a = left.bodies.find(body => body.id === id);
  const b = right.bodies.find(body => body.id === id);
  if (!a || !b) return null;
  const fraction = right.time === left.time ? 0 : (time - left.time) / (right.time - left.time);
  return {
    x: a.x + (b.x - a.x) * fraction,
    y: a.y + (b.y - a.y) * fraction,
  };
}

function firstUsableByController(observations) {
  const firstByController = {};
  for (const report of observations) {
    if (report.kind !== "track" || !report.receiverId) continue;
    firstByController[report.receiverId] = Math.min(
      firstByController[report.receiverId] ?? Infinity,
      report.deliveredAt,
    );
  }
  return Object.fromEntries(Object.entries(firstByController)
    .map(([id, time]) => [id, rounded(time)]));
}

function assertEqualBudgetTotals(summary) {
  const totals = summary.budgetTotals;
  assert.ok(totals, "run summary contains an explicit budget ledger");
  assert.deepEqual(
    Object.fromEntries(["hulls", "sensors", "lasers", "drives"].map(key => [key, totals[key]])),
    { hulls: 2, sensors: 2, lasers: 2, drives: 2 },
  );
  assert.equal(totals.hullMass, 50);
  assert.equal(totals.moduleMass, 62);
  assert.equal(totals.totalMass, 112);
  assert.equal(totals.assignedLaserPower, 100);
  assert.equal(totals.totalAssignedPower, 120);
}

test("picket experiments keep the same explicit module and power budget", () => {
  const scenarios = RESOURCE_LAYOUTS.map(layout =>
    scenario("picket-baseline", { layout, noDefense: true }));
  const ledgers = scenarios.map(config => ({
    layout: config.layout,
    ...inventory(config),
  }));
  const reference = ledgers[0];

  for (const ledger of ledgers.slice(1)) {
    assert.equal(ledger.hulls, reference.hulls, `${ledger.layout} hull count`);
    assert.equal(ledger.hullMass, reference.hullMass, `${ledger.layout} hull mass`);
    assert.equal(ledger.moduleMass, reference.moduleMass, `${ledger.layout} module mass`);
    assert.deepEqual(ledger.modules, reference.modules, `${ledger.layout} module inventory`);
    assert.equal(ledger.installedPulsePower, reference.installedPulsePower);
  }

  const expected = { drive: 2, sensor: 2, laser: 2 };
  for (const ledger of ledgers) {
    const nodeLedger = scenarios[ledgers.indexOf(ledger)].budgetLedger;
    assert.equal(nodeLedger.reduce((sum, node) => sum + node.assignedLaserPower, 0),
      ledger.installedPulsePower, `${ledger.layout} ledger power`);
    assert.equal(nodeLedger.reduce((sum, node) => sum + node.assignedSensorPower, 0),
      ledger.installedSensorPower, `${ledger.layout} sensor power`);
    assert.equal(nodeLedger.reduce((sum, node) => sum + node.hullMass, 0), ledger.hullMass);
    assert.equal(nodeLedger.reduce((sum, node) => sum + node.moduleMass, 0), ledger.moduleMass);
    assert.equal(ledger.hulls, 2);
    assert.equal(ledger.hullMass, 50);
    assert.equal(ledger.moduleMass, 62);
    assert.equal(ledger.totalAssignedPower, 120);
    assert.equal(ledger.communicatorCount, 0);
    assert.equal(ledger.communicatorModel,
      "not modeled; report transport is represented by reportLink");
    for (const [type, count] of Object.entries(expected)) {
      assert.equal(ledger.modules[type]?.count, count, `${ledger.layout} ${type} count`);
    }
  }

  const detachedLayouts = scenarios.filter(config => config.layout !== "fleet-only");
  for (const config of detachedLayouts) {
    const pickets = config.bodies.filter(body =>
      body.team === "friendly" && body.role.includes("detached"));
    assert.ok(pickets.length > 0, `${config.layout} has a detached picket`);
    assert.ok(config.bodies.every(body => !Object.hasOwn(body, "formationId")),
      "generated hulls have no formation tags");
  }
  console.log(JSON.stringify({ experiment: "picket-resource-ledger", ledgers }));
});

test("a detached picket blast leaves the out-of-range fleet alive", () => {
  const module = (type, hp = 10, mass = 1) =>
    ({ id: type, type, hp, maxHp: hp, mass, alive: true });
  const ship = (id, x, y, formationId) => ({
    id, kind: "ship", role: id === "picket" ? "detached orbital picket" : "fleet ship",
    team: "friendly", x, y, vx: 0, vy: 0, radius: 1, hullMass: 10, signature: 0,
    formationId, alive: true, modules: [module("drive")], burns: [],
  });
  const attacker = {
    id: "warhead", kind: "missile", role: "preplanned interceptor", team: "enemy",
    x: 126, y: 100, vx: 8, vy: 0, radius: 1, hullMass: 2, signature: 0,
    formationId: null, alive: true, modules: [module("drive"), module("warhead")], burns: [],
  };
  attacker.strikeArming = { shipId: attacker.id, mode: "immediate", startedAt: -.5, armedAt: 0 };
  const result = CombatModel.runScenario(CombatModel.createScenario("missile-defense", {
    duration: 0.5,
    dt: 0.25,
    sampleInterval: 0.25,
    mu: 0,
    centralRadius: 0,
    blastRadius: 3,
    bodies: [ship("fleet", 100, 100, "compact-alpha"), ship("picket", 130, 100, null), attacker],
  }));
  const final = result.frames.at(-1).bodies;

  assert.ok(result.events.some(event => event.type === "blast" && event.affectedBodyIds.includes("picket")));
  assert.equal(final.find(body => body.id === "picket").alive, false);
  assert.equal(final.find(body => body.id === "fleet").alive, true);
  assert.equal(result.summary.shipsLost, 1);
});

test("small repeated-seed defense matrix records outcomes without assuming a winning layout", () => {
  const rows = [];
  const launchCourses = new Map();
  const layouts = PICKET_LAYOUTS.map(layout => ({ layout, reportLink: "local" }));

  for (const seed of SEEDS) {
    for (const { layout, reportLink } of layouts) {
      for (const attackerMode of ["coast", "jink"]) {
        const config = scenario("picket-baseline", {
          seed, layout, reportLink, attackerMode,
        });
        const start = performance.now();
        const result = CombatModel.runScenario(config);
        const runtimeMs = performance.now() - start;
        assertEqualBudgetTotals(result.summary);
        const incoming = config.bodies.find(body =>
          body.team === "enemy" && body.modules.some(part => part.type === "warhead"));
        assert.ok(incoming, "matrix fixture includes an armed incoming body");
        const launchKey = `${seed}|${attackerMode}`;
        const declaredCourse = {
          x: incoming.x,
          y: incoming.y,
          vx: incoming.vx,
          vy: incoming.vy,
          burns: incoming.burns,
        };
        if (launchCourses.has(launchKey)) {
          assert.deepEqual(declaredCourse, launchCourses.get(launchKey),
            "paired layouts preserve the same preplanned attacker state and burn program");
        } else {
          launchCourses.set(launchKey, declaredCourse);
        }
        const controllerReports = result.observations.filter(observation =>
          observation.receiverId && observation.deliveredAt <= config.duration);
        const firstUsableReport = controllerReports
          .filter(observation => observation.kind === "track" || observation.kind === "report")
          .reduce((first, observation) => Math.min(first, observation.deliveredAt), Infinity);
        const noDefense = CombatModel.runScenario(scenario("picket-baseline", {
          seed, layout, reportLink, attackerMode, noDefense: true,
        }));

        assert.equal(noDefense.summary.shots, 0, "no-defense control must not fire");
        assert.equal(noDefense.summary.neutralizedMissiles, 0,
          "a self-miss or central-body crash is not credited as a defensive kill");
        assert.equal(noDefense.events.some(event => event.type === "fire"), false);
        assert.equal(config.mission.feasible, true,
          "the declared coast/jink program is solved against the target ephemeris");
        assert.equal(config.mission.noDefenseImpact, true,
          "no-defense controls retain a viable nominal approach");
        const impulseBound = incoming.burns.reduce((sum, burn) =>
          sum + Math.hypot(burn.fx, burn.fy) * (burn.end - burn.start), 0);
        const attachedMass = incoming.hullMass +
          incoming.modules.reduce((sum, part) => sum + part.mass, 0);
        assert.ok(result.summary.maneuverImpulse <= impulseBound + 1e-8);
        assert.ok(result.summary.maneuverDeltaV <= impulseBound / attachedMass + 1e-6,
          "burn effect is bounded by force × duration / attached mass");
        const aliveIds = new Set(result.frames.at(-1).bodies
          .filter(body => body.alive).map(body => body.id));
        const fleetIds = config.bodies.filter(body =>
          body.team === "friendly" && !body.role.includes("detached")).map(body => body.id);
        const picketIds = config.bodies.filter(body =>
          body.team === "friendly" && body.role.includes("detached")).map(body => body.id);
        for (const shot of result.events.filter(event =>
          event.type === "fire" && picketIds.includes(event.actorId))) {
          assert.equal(typeof shot.contactId, "string");
          assert.equal(Object.hasOwn(shot, "bodyId"), false,
            "picket fire control may not receive hidden target identity");
          assert.ok(result.events.some(event =>
            event.type === "detect" && event.actorId === shot.actorId &&
            event.contactId === shot.contactId && event.time <= shot.time),
          "picket shots require a locally delivered associated track");
        }
        const nodeFireTimes = result.summary.nodeEpochs
          .map(node => node.firstFireT).filter(Number.isFinite);
        if (nodeFireTimes.length) {
          assert.equal(result.summary.firstFireT, Math.min(...nodeFireTimes),
            "aggregate first fire is distinct from per-node first-fire epochs");
        }
        const protectedFleetLosses = fleetIds.filter(id => !aliveIds.has(id)).length;
        const detachedPicketLosses = picketIds.filter(id => !aliveIds.has(id)).length;

        rows.push({
          seed,
          layout,
          reportLink,
          attackerMode,
          shipsLost: result.summary.shipsLost,
          protectedFleetLosses,
          detachedPicketLosses,
          protectedFleetLost: protectedFleetLosses > 0,
          detachedPicketLost: detachedPicketLosses > 0,
          shots: result.summary.shots,
          neutralizedWarheads: result.summary.neutralizedMissiles,
          energy: rounded(result.summary.energyJ),
          reportsSent: result.summary.reportsSent,
          reportsDelivered: result.summary.reportsDelivered,
          firstUsableReport: rounded(firstUsableReport),
          firstUsableByController: firstUsableByController(result.observations),
          aggregateFirstFireT: rounded(result.summary.firstFireT),
          nodeEpochs: result.summary.nodeEpochs,
          remainingApproachTime: rounded(result.summary.remainingApproachTime ??
            (Number.isFinite(firstUsableReport) ? config.mission.impactAt - firstUsableReport : null)),
          trackRMS: rounded(result.summary.trackRMS),
          shotPredictionRMS: rounded(result.summary.shotPredictionRMS),
          missionFeasible: result.summary.mission?.feasible ?? config.mission.feasible,
          plannedMissDistance: rounded(config.mission.missDistance),
          maneuverImpulse: rounded(result.summary.maneuverImpulse),
          maneuverDeltaV: rounded(result.summary.maneuverDeltaV),
          burnSchedule: config.mission.burnSchedule,
          reportLatency: result.summary.reportLatency,
          budgetTotals: result.summary.budgetTotals,
          approachMisses: result.summary.courseMiss,
          centralCrashes: result.summary.centralCrashes,
          actualMissionImpact: result.summary.actualMissionImpact,
          noDefenseApproachMisses: noDefense.summary.courseMiss,
          noDefenseNeutralizedWarheads: noDefense.summary.neutralizedMissiles,
          noDefenseCentralCrashes: noDefense.summary.centralCrashes,
          noDefenseImpact: noDefense.summary.noDefenseImpact,
          runtimeMs: rounded(runtimeMs),
        });
      }
    }
  }

  assert.equal(rows.length, SEEDS.length * layouts.length * 2);
  assert.ok(rows.every(row => Number.isFinite(row.runtimeMs) && row.runtimeMs >= 0));
  console.log(JSON.stringify({ experiment: "controlled-picket-evasion-matrix", rows }));
});

test("preplanned coast and jink courses remain impact-capable without defense as dt is refined", () => {
  const rows = [];
  for (const attackerMode of ["coast", "jink"]) {
    for (const dt of [0.2, 0.1, 0.05]) {
      const config = scenario("orbital-jink", {
        seed: 117,
        duration: 46,
        dt,
        sampleInterval: 0.5,
        attackerMode,
        noDefense: true,
      });
      for (const body of config.bodies.filter(b => b.team === "enemy" && b.modules.some(m => m.type === "warhead")))
        body.strikeArming = { shipId: body.id, mode: "immediate", startedAt: 0, armedAt: .5 };
      const result = CombatModel.runScenario(config);

      assert.equal(config.mission.feasible, true);
      assert.equal(config.mission.noDefenseImpact, true);
      assert.equal(result.summary.shots, 0);
      assert.equal(result.summary.neutralizedMissiles, 0,
        "an attacker that misses or crashes without defense is not scored as intercepted");
      assert.equal(result.summary.centralWarheadCrashes, 0);
      assert.equal(result.summary.actualMissionImpact, true,
        `${attackerMode} should reach its declared target at dt=${dt}`);
      rows.push({
        attackerMode,
        dt,
        impactTime: rounded(result.summary.actualMissionImpactTime),
        courseMiss: result.summary.courseMiss,
        centralCrashes: result.summary.centralCrashes,
        maneuverImpulse: rounded(result.summary.maneuverImpulse),
        maneuverDeltaV: rounded(result.summary.maneuverDeltaV),
      });
    }
  }
  console.log(JSON.stringify({ experiment: "no-defense-dt-course-control", rows }));
});

test("ordinary relay reports do not beat direct light travel; quantum changes transport only", () => {
  const rows = [];
  for (const seed of SEEDS) {
    const common = { seed, layout: "sensor-relay", attackerMode: "coast", noDefense: true };
    const emControl = CombatModel.runScenario(scenario("picket-relay", { ...common, reportLink: "em" }));
    const quantumControl = CombatModel.runScenario(scenario("picket-relay", { ...common, reportLink: "quantum" }));
    const emConfig = scenario("picket-relay", { ...common, noDefense: false, reportLink: "em" });
    const emStart = performance.now();
    const em = CombatModel.runScenario(emConfig);
    const emRuntimeMs = performance.now() - emStart;
    const quantumConfig = scenario("picket-relay", { ...common, noDefense: false, reportLink: "quantum" });
    const quantumStart = performance.now();
    const quantum = CombatModel.runScenario(quantumConfig);
    const quantumRuntimeMs = performance.now() - quantumStart;
    assertEqualBudgetTotals(em.summary);
    assertEqualBudgetTotals(quantum.summary);
    const observationId = observation => observation.id || observation.observationId;
    const reportKey = observation => `${observationId(observation)}|${observation.receiverId}`;
    const emById = new Map(emControl.observations.map(observation => [reportKey(observation), observation]));
    const quantumById = new Map(quantumControl.observations.map(observation => [reportKey(observation), observation]));
    const emLocalIds = emControl.observations.filter(report => report.sourceId === report.receiverId)
      .map(observationId).sort();
    const quantumLocalIds = quantumControl.observations.filter(report => report.sourceId === report.receiverId)
      .map(observationId).sort();

    assert.ok(emControl.observations.length > 0, "EM relay fixture produces reports");
    assert.deepEqual(emLocalIds, quantumLocalIds,
      "both transports must preserve the same source measurements");
    assert.equal(new Set(emControl.observations.map(reportKey)).size, emControl.observations.length,
      "a controller must count each immutable observation ID at most once");
    const enemyIds = emControl.scenario.bodies
      .filter(body => body.team === "enemy").map(body => body.id);
    for (const report of emControl.observations) {
      // Stable numeric origin IDs: observer origin index and that observer's own counter, never target identity.
      assert.ok(Number.isSafeInteger(report.observationId) && report.observationId >= 0,
        "generated report IDs are opaque and independent of target identities");
      assert.ok(enemyIds.every(id => !String(report.observationId).includes(id)));
    }
    for (const report of emControl.observations.filter(item => item.transport === "em")) {
      const original = emControl.observations.find(item =>
        item.observationId === report.observationId && item.sourceId === item.receiverId);
      assert.ok(original, "a relay copy retains its source observation's opaque ID");
      const sent = emControl.events.filter(event =>
        event.type === "report-sent" && event.observationId === report.observationId &&
        event.receiverId === report.receiverId);
      const delivered = emControl.events.filter(event =>
        event.type === "report-delivered" && event.observationId === report.observationId &&
        event.receiverId === report.receiverId);
      assert.equal(sent.length, 1);
      assert.equal(delivered.length, 1);
    }
    for (const [key, report] of emById) {
      const counterpart = quantumById.get(key);
      assert.ok(counterpart, "quantum transport delivers every EM observation in the paired horizon");
      assert.equal(report.sourceId, counterpart.sourceId);
      assert.equal(report.receiverId, counterpart.receiverId);
      assert.equal(report.epoch, counterpart.epoch);
      for (const field of [
        "kind", "bearing", "bearingSigma", "x", "y", "codedDelay", "transmitAt",
        "incomingRange", "positionSigma", "positionCovariance",
      ]) {
        assert.deepEqual(report[field], counterpart[field],
          `transport must not alter measured field ${field}`);
      }
      if (report.transport === "em") {
        assert.ok(report.deliveredAt >= report.sentAt);
        const receiver = positionAt(emControl, report.receiverId, report.deliveredAt);
        assert.ok(receiver, `receiver ${report.receiverId} is available in truth frames`);
        const lightPath = Math.hypot(receiver.x - report.sendX, receiver.y - report.sendY);
        assert.ok(CombatModel.DEFAULTS.c * (report.deliveredAt - report.sentAt) + 1 >= lightPath,
          "EM delivery cannot precede one-way light travel between sender and receiver");
      }
      assert.ok(counterpart.deliveredAt <= report.deliveredAt,
        "quantum transport may remove relay transit delay but not alter measurement epoch");
      if (counterpart.transport === "quantum") {
        assert.ok(Math.abs(counterpart.deliveredAt - counterpart.sentAt) < 1e-8,
          "quantum transport removes relay transit, not observation processing");
      }
    }
    for (const [transport, config, result, runtimeMs] of [
      ["em", emConfig, em, emRuntimeMs],
      ["quantum", quantumConfig, quantum, quantumRuntimeMs],
    ]) {
      const aliveIds = new Set(result.frames.at(-1).bodies
        .filter(body => body.alive).map(body => body.id));
      const protectedFleetLosses = config.bodies.filter(body =>
        body.team === "friendly" && !body.role.includes("detached") && !aliveIds.has(body.id)).length;
      const detachedPicketLosses = config.bodies.filter(body =>
        body.team === "friendly" && body.role.includes("detached") && !aliveIds.has(body.id)).length;
      rows.push({
        seed,
        transport,
        shots: result.summary.shots,
        neutralizedWarheads: result.summary.neutralizedMissiles,
        approachMisses: result.summary.courseMiss,
        reportsSent: result.summary.reportsSent,
        reportsDelivered: result.summary.reportsDelivered,
        protectedFleetLosses,
        detachedPicketLosses,
        protectedFleetLost: protectedFleetLosses > 0,
        detachedPicketLost: detachedPicketLosses > 0,
        firstUsableReport: rounded(result.summary.firstTrackT),
        firstUsableByController: firstUsableByController(result.observations),
        aggregateFirstFireT: rounded(result.summary.firstFireT),
        nodeEpochs: result.summary.nodeEpochs,
        remainingApproachTime: rounded(Number.isFinite(result.summary.firstTrackT)
          ? config.mission.impactAt - result.summary.firstTrackT : null),
        trackRMS: rounded(result.summary.trackRMS),
        shotPredictionRMS: rounded(result.summary.shotPredictionRMS),
        reportLatency: result.summary.reportLatency,
        budgetTotals: result.summary.budgetTotals,
        noDefenseShots: transport === "em" ? emControl.summary.shots : quantumControl.summary.shots,
        noDefenseMissilesNeutralized: transport === "em"
          ? emControl.summary.neutralizedMissiles : quantumControl.summary.neutralizedMissiles,
        noDefenseCentralCrashes: transport === "em"
          ? emControl.summary.centralCrashes : quantumControl.summary.centralCrashes,
        runtimeMs: rounded(runtimeMs),
      });
    }
  }
  console.log(JSON.stringify({ experiment: "relay-transport-comparison", rows }));
});

test("reports cannot affect a controller before delivery and delivered IDs are deduplicated", () => {
  const config = scenario("picket-relay", {
    duration: 30,
    seed: 4411,
    trackerMode: "gravity",
    reportLink: "em",
    layout: "sensor-relay",
    noDefense: true,
    processingLatency: 0.5,
  });
  const result = CombatModel.runScenario(config);
  const observationId = report => report.id || report.observationId;
  const delivered = new Map(result.observations.map(report =>
    [`${observationId(report)}|${report.receiverId}`, report]));

  assert.equal(delivered.size, result.observations.length,
    "each controller should assimilate a source observation at most once");
  assert.ok(result.observations.length > 0);
  for (const report of result.observations) {
    assert.ok(Number.isSafeInteger(report.observationId), "opaque numeric observation ID");
    assert.equal(report.sourceId, report.observerId);
    for (const key of ["targetId", "trueId", "bodyId", "truthId", "truthPosition"]) {
      assert.equal(Object.hasOwn(report, key), false, `report must not expose ${key}`);
    }
    assert.ok(report.controllerAt >= report.deliveredAt,
      "controller evidence cannot arrive before its transport delivery");
    assert.ok(report.deliveredAt >= report.receivedAt,
      "measurement processing/delivery cannot precede reception");
    if (report.kind === "track") {
      assert.ok(report.incomingRange > 0);
      assert.equal(report.positionCovariance.length, 2);
      assert.ok(report.positionCovariance.every(row =>
        row.length === 2 && row.every(Number.isFinite)));
      assert.ok(report.positionSigma > 0,
        "ranging uncertainty is derived from measured bearing/timing, not hidden true range");
    }
  }
  for (const event of result.events.filter(item => item.type === "detect" && item.observationId)) {
    const report = delivered.get(`${event.observationId}|${event.actorId}`);
    assert.ok(report, "each detected fix has one immutable delivered observation");
    assert.ok(event.time >= report.deliveredAt,
      "the tracker cannot use a report before it arrives");
  }
  for (const frame of result.frames) {
    for (const contact of frame.contacts) {
      assert.ok(contact.deliveredAt <= frame.time + 1e-9,
        "a frame cannot contain a contact whose report has not yet arrived");
    }
  }

  const track = {
    x: 1, y: 2, vx: 0, vy: 1, epoch: 0,
    covariance: [
      [0.04, 0, 0, 0],
      [0, 0.04, 0, 0],
      [0, 0, 0.0025, 0],
      [0, 0, 0, 0.0025],
    ],
  };
  assert.throws(() => CombatModel.propagateTrack(track, -1, 900, 0.01, "gravity"), /chronological|replay/i,
    "retrograde fixes require bounded replay rather than time travel");
});

test("same-tick local and EM out-of-sequence active fixes replay into one track", () => {
  const config = scenario("picket-relay", {
    duration: 30,
    sampleInterval: 0.25,
    seed: 31415,
    trackerMode: "gravity",
    reportLink: "em",
    layout: "sensor-relay",
    noDefense: true,
    processingLatency: 0.2,
    sensorCadence: 0.5,
    replayLag: 12,
  });
  const result = CombatModel.runScenario(config);
  const byControllerTick = new Map();
  for (const report of result.observations.filter(item => item.kind === "track")) {
    const key = `${report.receiverId}|${report.controllerAt}`;
    if (!byControllerTick.has(key)) byControllerTick.set(key, []);
    byControllerTick.get(key).push(report);
  }
  let paired = null;
  for (const reports of byControllerTick.values()) {
    const local = reports.find(report => report.sourceId === report.receiverId);
    const remote = reports.find(report =>
      report.sourceId !== report.receiverId && report.transport === "em");
    if (local && remote && local.epoch > remote.epoch) {
      paired = { local, remote };
      break;
    }
  }

  assert.ok(paired, "fixture contains same-tick local/remote fixes in reverse scatter-epoch order");
  const { local, remote } = paired;
  assert.equal(local.controllerAt, remote.controllerAt);
  assert.ok(local.epoch > remote.epoch);
  const detected = result.events.filter(event =>
    event.type === "detect" && event.actorId === local.receiverId &&
    [local.observationId, remote.observationId].includes(event.observationId));
  assert.equal(detected.length, 2, "each of the two source IDs is fused once");
  assert.equal(detected[0].contactId, detected[1].contactId,
    "out-of-sequence replay associates both fixes to one controller track");

  const truthBodyIds = new Set(result.diagnostics.filter(item =>
    item.kind === "delivered-track" && item.observerId === local.receiverId &&
    item.contactId === detected[0].contactId).map(item => item.truthBodyId));
  assert.equal(truthBodyIds.size, 1);
  const [truthBodyId] = truthBodyIds;
  const liveTrackIds = new Set(result.diagnostics.filter(item =>
    item.kind === "delivered-track" && item.observerId === local.receiverId &&
    item.truthBodyId === truthBodyId).map(item => item.contactId));
  assert.deepEqual([...liveTrackIds], [detected[0].contactId],
    "close local/relay fixes must not create duplicate live tracks for one target");
});

test("evidence older than the replay lag is archived and reported, not fused as a new contact", () => {
  const result = CombatModel.runScenario(scenario("picket-relay", {
    duration: 30,
    sampleInterval: 0.25,
    seed: 31415,
    trackerMode: "gravity",
    reportLink: "em",
    layout: "sensor-relay",
    noDefense: true,
    processingLatency: 0.2,
    sensorCadence: 0.5,
    replayLag: 2,
  }));
  const lateEvents = result.events.filter(event => event.type === "late-report");

  assert.ok(lateEvents.length > 0, "fixture delivers evidence outside the configured fixed-lag window");
  assert.equal(result.summary.lateReports, lateEvents.length);
  for (const event of lateEvents) {
    const archived = result.observations.find(report =>
      report.observationId === event.observationId && report.receiverId === event.actorId);
    assert.ok(archived, "late evidence remains in the immutable observation archive");
    assert.ok(event.time >= archived.deliveredAt);
    assert.match(event.reason, /bounded replay lag|older than receiver replay window/i);
    assert.equal(result.events.some(candidate =>
      candidate.type === "detect" && candidate.actorId === event.actorId &&
      candidate.observationId === event.observationId), false,
    "stale evidence must not be silently fused into a new contact");
  }
});

test("rear-looking picket acquires a fix only after the declared approach passes its plane", () => {
  const config = scenario("picket-rear", {
    duration: 30,
    sampleInterval: 0.25,
    seed: 7751,
    noDefense: true,
    reportLink: "local",
  });
  const result = CombatModel.runScenario(config);
  const picket = config.bodies.find(body => body.role.includes("detached"));
  const attacker = config.bodies.find(body => body.team === "enemy" && body.kind === "missile");
  const fleet = config.bodies.find(body => body.team === "friendly" && !body.role.includes("detached"));
  const outward = Math.atan2(attacker.y - fleet.y, attacker.x - fleet.x);
  const projection = frame => {
    const detector = frame.bodies.find(body => body.id === picket.id);
    const target = frame.bodies.find(body => body.id === attacker.id);
    return (target.x - detector.x) * Math.cos(outward) + (target.y - detector.y) * Math.sin(outward);
  };
  let passageTime = null;
  for (let index = 1; index < result.frames.length; index++) {
    const before = result.frames[index - 1];
    const after = result.frames[index];
    if (projection(before) > 0 && projection(after) <= 0) {
      const a = projection(before);
      const b = projection(after);
      passageTime = before.time + (after.time - before.time) * a / (a - b);
      break;
    }
  }
  const firstFix = result.observations
    .filter(report => report.kind === "track" && report.sourceId === picket.id)
    .sort((a, b) => a.epoch - b.epoch)[0];

  assert.ok(passageTime !== null, "the approach crosses the picket's forward plane in the fixture");
  assert.ok(firstFix, "the rear-facing sensor eventually obtains an active range fix");
  assert.ok(firstFix.epoch >= passageTime - 0.5,
    `rear sensor's first target epoch ${firstFix.epoch} should not precede geometric passage ${passageTime}`);
});

test("rear-aspect fire can bypass a finite forward shield without implying layout superiority", () => {
  const result = CombatModel.runScenario(scenario("picket-rear", {
    duration: 60,
    sampleInterval: 0.3,
    seed: 41,
    experimentShield: true,
    reportLink: "local",
    attackerMode: "coast",
  }));
  const shieldedWarhead = result.scenario.bodies.find(body =>
    body.team === "enemy" && body.modules.some(part => part.type === "shield"));
  const picketHits = result.events.filter(event =>
    event.type === "hit" && event.actorId === "picket-1" &&
    event.bodyId === shieldedWarhead.id);
  const forwardShieldEvents = result.events.filter(event =>
    event.type === "shield" && event.bodyId === shieldedWarhead.id);

  assert.ok(shieldedWarhead, "fixture gives the attacker a finite directional shield");
  assert.ok(forwardShieldEvents.length > 0, "forward shots exercise shield capacity");
  assert.ok(picketHits.length > 0, "detached rear picket autonomously fires from its local tracks");
  assert.ok(picketHits.some(hit => !forwardShieldEvents.some(shield =>
    Math.abs(shield.time - hit.time) < 1e-8)),
  "at least one rear-aspect hit lands outside the shield's covered forward arc");
});
