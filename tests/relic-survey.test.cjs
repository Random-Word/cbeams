"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js");
const Fleet = require("../fleet-intelligence.js");
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
function world() {
  const w = S.create(1573, 12, { rulesVersion: 21, relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules.deceiver = 2;
    S.deploy(w, side, plan);
  }
  return w;
}
function place(w, ship, bodyId, offset = 80) {
  const body = w.bodies.find(b => b.id === bodyId), p = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(ship, { layer: 0, x: p.x + body.radius + offset, y: p.y, vx: p.vx, vy: p.vy });
}
function qualify(w, ship, bodyId, status = "surveyed") {
  Fleet.settleBubbles(w);
  const survey = Fleet.ensureSurvey(ship);
  (survey.bodyEvidence ||= {})[bodyId] = { bodyId, status, epoch: w.time };
}
function captureAt(w, ship, bodyId, surveyed = true) {
  place(w, ship, bodyId);
  if (surveyed) qualify(w, ship, bodyId);
  S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
}
function evidence(w, bodyId, { distance = 100000, spectrum = 0, count = 1, start = 0 } = {}) {
  for (let time = start; time <= start + 180; time += 15) for (let i = 0; i < count; i++) {
    const p = S.bodyPose(w.bodies, bodyId, time), x = p.x + distance, y = p.y + i * 10000;
    let emissionTime = time;
    for (let j = 0; j < 6; j++) {
      const q = S.bodyPose(w.bodies, bodyId, emissionTime);
      emissionTime = time - Math.hypot(q.x - x, q.y - y) / S.RULES.lightSpeed;
    }
    const q = S.bodyPose(w.bodies, bodyId, emissionTime), sigma = 0.004 / Math.sqrt(count);
    w.intel.a.bearings.push({ observerId: `a-${i}`, apertureId: "survey", x, y, receivedAt: time, anchored: true,
      bearing: Math.atan2(q.y - y, q.x - x), sigma, spectrum, spectrumSigma: Math.max(.02, distance * sigma / S.RULES.surveyResolution) });
  }
  w.time = start + 181;
}
test("removed relic commands reject with structured errors at deployment and planning in every supported rules version", () => {
  const Commands = require("../play-commands.js");
  for (let rulesVersion = 21; rulesVersion <= S.RULES.version; rulesVersion++) {
    const w = S.create(1573, 12, { rulesVersion });
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
      plan.ships = plan.ships.slice(0, 1);
      plan.ships[0].modules = { drive: 2, capture: 2, deceiver: 1, sensor: 1 };
      if (side === "a") for (const patch of [{ effect: "relic" }, { bodyId: "planet-1" }]) {
        const invalid = S.clone(plan);
        Object.assign(invalid.ships[0].systems.deceiver, patch);
        assert.throws(() => S.validateDeployment(w, side, invalid), error =>
          error.code === "INVALID_COMMAND" && error.issues.some(issue =>
            issue.path.endsWith(`.deceiver.${Object.keys(patch)[0]}`) && issue.recovery), `rules${rulesVersion}`);
      }
      S.deploy(w, side, plan);
    }
    const ship = w.ships[0], moduleId = ship.inventory.find(m => m.type === "capture").id;
    const before = S.clone(w);
    const rejected = [
      [{ flight: { mode: "fake-extract", bodyId: "planet-1" } }, "groups[0].flight.mode", "FLIGHT_MODE"],
      [{ flight: { mode: "sequence", legs: [{ mode: "fake-extract", bodyId: "planet-1", timeout: 3900 }] } },
        "groups[0].flight.legs[0].mode", "FLIGHT_MODE"],
      [{ moduleMissions: { [moduleId]: { mode: "fake-extract", bodyId: "planet-1" } } },
        `groups[0].moduleMissions.${moduleId}.mode`, "FLIGHT_MODE"],
      [{ systems: { deceiver: { effect: "relic" } } }, "groups[0].systems.deceiver.effect", "TYPED_FIELD"],
      [{ systems: { deceiver: { bodyId: "planet-1" } } }, "groups[0].systems.deceiver.bodyId", "TYPED_FIELD"],
      [{ systems: { deceiver: { groups: [{ id: "dec", name: "Dec", moduleIds: [
        ship.inventory.find(m => m.type === "deceiver").id], mode: "fixed", heading: 0, width: Math.PI * 2,
        effect: "relic", signalTargetId: "self" }] } } },
        "groups[0].systems.deceiver.groups[0].effect", "TYPED_FIELD"],
      [{ systems: { deceiver: { groups: [{ id: "dec", name: "Dec", moduleIds: [
        ship.inventory.find(m => m.type === "deceiver").id], mode: "fixed", heading: 0, width: Math.PI * 2,
        effect: "conceal", signalTargetId: "self", bodyId: "planet-1" }] } } },
        "groups[0].systems.deceiver.groups[0].bodyId", "TYPED_FIELD"],
    ];
    for (const [patch, path, code] of rejected) {
      const command = { groups: [{ shipIds: [ship.id], ...patch }] };
      assert.throws(() => S.applyCommands(w, "a", command, { assess: false }), error =>
        error.code === "INVALID_COMMAND" && error.issues.some(issue =>
          issue.code === code && issue.path === path && issue.recovery), `rules${rulesVersion}: ${path}`);
      assert.deepEqual(w, before, `rules${rulesVersion}: rejected command leaves the world unchanged`);
      assert.throws(() => Commands.validate(command, Commands.command), { code: "INVALID_COMMAND" });
    }
  }
});
test("explicit capture retargeting reports the new unsurveyed site, not a previous empty operation", () => {
  const w = world(), ship = w.ships[0], oldId = "planet-4-moon-1", nextId = "planet-2-moon-2";
  assert.notEqual(w.relic.bodyId, oldId);
  captureAt(w, ship, oldId); S.capture(w, 0);
  w.time = S.RULES.excavationDwell + S.RULES.captureDwell; place(w, ship, oldId); S.capture(w, w.time);
  assert.equal(ship.extraction.status, "no-relic-found");
  const localResult = S.clone(w.intel.a.localSites[oldId]), completedSite = S.clone(w.sites[oldId]);
  place(w, ship, oldId, 3000);
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId: nextId } }] };
  assert.equal(S.validateCommands(w, "a", command).valid, true);
  S.applyCommands(w, "a", command); S.capture(w, 0);
  const own = S.observe(w, "a").own[0];
  assert.equal(own.flight.bodyId, nextId);
  assert.equal(own.captureTarget.bodyId, nextId);
  assert.equal(own.captureTarget.status, "awaiting-evidence");
  assert.equal(own.extraction.bodyId, nextId);
  assert.equal(own.extraction.status, "awaiting-evidence");
  assert.equal(own.extraction.reason, "site-not-surveyed");
  assert.equal(own.extraction.excavation, 0);
  assert.equal(own.extraction.coupling, 0);
  assert.equal(own.extraction.complete, false);
  assert.deepEqual(w.intel.a.localSites[oldId], localResult);
  assert.deepEqual(w.sites[oldId], completedSite);
  assert.equal(w.events.at(-1).bodyId, nextId);
  assert.equal(w.events.at(-1).status, "awaiting-evidence");
  const count = w.events.length;
  w.time += 10; S.capture(w, 10);
  assert.equal(w.events.length, count, "unchanged waiting status does not repeatedly interrupt");
  place(w, ship, nextId); qualify(w, ship, nextId); S.capture(w, 0);
  w.time += 20; place(w, ship, nextId); S.capture(w, 20);
  assert.equal(ship.extraction.status, "working");
  assert.equal(ship.extraction.excavation, 20);
  const operation = S.clone(ship.extraction);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: { sensor: { active: false } } }] });
  assert.deepEqual(ship.extraction, operation);
  S.capture(w, 0);
  assert.equal(ship.extraction.excavation, 20, "same-body operation retains work");
  const before = S.clone(w);
  assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id],
    flight: { mode: "capture", targetBodyId: oldId } }] }), error =>
    error.code === "INVALID_COMMAND" && error.issues[0].path === "groups[0].flight.targetBodyId" && !!error.issues[0].recovery);
  assert.deepEqual(w, before);
});
test("auto tracking can miss a carried beacon; fixed passive survey detects authentic radiation despite concealment or displacement", () => {
  const w = world(), [receiver, carrier] = w.ships;
  Object.assign(receiver, { layer: 0, x: 4000000, y: 1000000, vx: 0, vy: 0 });
  Object.assign(carrier, { layer: 0, x: 4100000, y: 1000000, vx: 0, vy: 0 });
  w.relic = { kind: "carried", carrierId: carrier.id, moduleId: carrier.inventory.find(m => m.type === "capture").id };
  w.relicHistory = [];
  S.remember(w);
  w.time = 30; S.remember(w);
  replaceDeliveredContacts(w, "a", [{ id: "old-track", ownerId: receiver.id, kind: "track", layer: 0,
    x: receiver.x, y: receiver.y + 100000, vx: 0, vy: 0, epoch: 0, deliveredAt: 0 }]);
  Object.assign(receiver.systems.sensor, { mode: "auto", width: 2 * Math.PI, active: true });
  S.sense(w);
  assert.equal(w.pendingReports.filter(r => r.type === "beacon" && r.side === "a" && !r.data.anchored).length, 0);
  for (const effect of ["conceal", "displace"]) {
    const sample = S.clone(w);
    sample.pendingReports = []; sample.nextSurvey = {};
    Object.assign(sample.ships[0].systems.sensor, { mode: "fixed", heading: 0, width: 2 * Math.PI, active: false });
    Object.assign(sample.ships[1], { x: sample.ships[0].x + 20000, y: sample.ships[0].y });
    Object.assign(sample.ships[1].systems.deceiver, { mode: "fixed", heading: Math.PI, width: 2 * Math.PI,
      effect, signalTargetId: "self" });
    sample.history = {}; sample.relicHistory = [];
    sample.time = 0; S.remember(sample);
    sample.time = 30; S.remember(sample); S.sense(sample);
    const mobile = sample.pendingReports.filter(r => r.side === "a" && r.type === "beacon" && !r.data.anchored);
    assert.equal(mobile.length, 1, effect);
    assert.ok(Math.abs(mobile[0].data.bearing) < .01, "authentic bearing is not displaced");
    assert.ok(mobile[0].availableAt > sample.time, "processing is causal");
    assert.ok(!("bodyId" in mobile[0].data) && !("sourceKey" in mobile[0].data), "no carrier identity hint");
    assert.equal(S.observe(sample, "a").relic.mobile.bearings.length, 0, "pending evidence is not yet visible");
    sample.time += S.SENSOR.processingLatency; S.deliver(sample);
    assert.equal(S.observe(sample, "a").relic.mobile.bearings.length, 1);
  }
});
    test("a genuine local opposing tie reports contested once and releases when opposing attendance ends", () => {
      const w = world(), id = w.relic.bodyId;
      w.sites[id] = { excavation: S.RULES.excavationDwell, lastWorkedAt: 0 };
      for (const ship of w.ships) captureAt(w, ship, id);
      S.capture(w, 0);
      assert.equal(w.ships[0].extraction.status, "coupling");
      w.time = S.RULES.captureDwell - 1; for (const s of w.ships) place(w, s, id); S.capture(w, w.time);
      assert.equal(w.ships[0].extraction.status, "coupling");
      const before = S.decisionState(w);
      w.time++; for (const s of w.ships) place(w, s, id); S.capture(w, 1);
      assert.equal(w.relic.kind, "body");
      for (const side of ["a", "b"]) {
        const own = S.observe(w, side);
        assert.equal(own.own[0].extraction.status, "contested");
        assert.equal(own.own[0].extraction.complete, true);
        assert.equal(own.own[0].carryingRelic, false);
        assert.deepEqual(own.own[0].extraction.contest, { basis: "local-coupling-interference", opposingPickupTied: true });
        assert.match(own.own[0].extraction.action, /weapon support.*attendance/);
        assert.equal(JSON.stringify(own.events).includes(side === "a" ? "b-1" : "a-1"), false);
      }
      assert.equal(S.decisionPoints(w, before).filter(c => c.reason === "extraction-state-changed").length, 2);
      const stable = S.decisionState(w), eventCount = w.events.length;
      for (let i = 0; i < 10; i++) { w.time += 30; for (const s of w.ships) place(w, s, id); S.capture(w, 30); }
      assert.equal(w.events.length, eventCount);
      assert.deepEqual(S.decisionPoints(w, stable), []);
      place(w, w.ships[1], id, 1000); S.capture(w, 0);
      assert.equal(w.relic.carrierId, w.ships[0].id);
      assert.equal(w.ships[0].extraction.status, "cargo-acquired");
      assert.equal(w.ships[1].extraction.status, "paused");
      w.ships[0].flight = { mode: "escape", heading: 0 }; S.capture(w, 0);
      assert.equal(w.ships[0].extraction.status, "cargo-acquired");
    });
    test("only a completed genuine local search learns emptiness without remote truth or repeated events", () => {
      const w = world(), [ship, other] = w.ships, id = "planet-4-moon-1";
      assert.notEqual(w.relic.bodyId, id);
      w.intel.a.fix = { kind: "body", bodyId: id };
      w.intel.a.candidates = [{ bodyId: id, status: "surveyed", updatedAt: 0 }];
      w.intel.b.fix = { kind: "body", bodyId: id };
      captureAt(w, ship, id);
      S.capture(w, 0);
      const early = S.clone(S.observe(w, "a"));
      const alternative = S.clone(w); alternative.relic = { kind: "carried", carrierId: other.id,
        moduleId: other.inventory.find(m => m.type === "capture").id };
      assert.deepEqual(S.observe(alternative, "a"), early, "no distant cargo truth before local completion");
      w.time = S.RULES.excavationDwell + S.RULES.captureDwell; place(w, ship, id); S.capture(w, w.time);
      assert.equal(ship.extraction.status, "no-relic-found");
      assert.equal(ship.extraction.complete, true); assert.equal(ship.extraction.active, false);
      assert.equal(w.intel.a.fix, null);
      assert.equal(w.intel.a.candidates[0].status, "no-relic-found");
      assert.equal(S.observe(w, "a").relic.localSites[id].confirmedAt, w.time);
      assert.equal(w.intel.b.fix.bodyId, id);
      assert.deepEqual(S.observe(w, "b").relic.localSites, {});
      assert.ok(!JSON.stringify(S.observe(w, "b")).includes("no-relic-found"));
      const eventCount = w.events.length;
      w.time += 1000; place(w, ship, id); S.capture(w, 1000);
      assert.equal(ship.extraction.status, "no-relic-found"); assert.equal(ship.extraction.complete, true);
      assert.equal(w.events.length, eventCount);
      assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId: id } }] }),
        e => e.issues[0].code === "CAPTURE_SITE_REFUTED");
    });
    test("independently surveyed body commitments survive preferred-fix changes and aged qualification", () => {
      const w = world(), ship = w.ships[0], id = w.relic.bodyId;
      evidence(w, id); S.triangulate(w, "a");
      const qualification = S.observe(w, "a").relic.anchored.bodyEvidence[id];
      assert.equal(qualification.status, "surveyed");
      captureAt(w, ship, id); S.capture(w, 0);
      w.time += 100; place(w, ship, id); S.capture(w, 100);
      const commitment = S.clone(ship.captureTarget);
      w.intel.a.fix = { kind: "body", bodyId: "planet-4", epoch: w.time };
      w.intel.a.candidates = [{ bodyId: id, status: "ambiguous", updatedAt: w.time }];
      w.intel.a.anchored = { ...w.intel.a.anchored, fix: w.intel.a.fix, candidates: w.intel.a.candidates };
      w.time += 100; place(w, ship, id); S.capture(w, 100);
      assert.equal(ship.extraction.active, true); assert.equal(ship.extraction.excavation, 200);
      assert.deepEqual(ship.captureTarget, commitment);
      w.intel.a.fix = null; w.intel.a.anchored = { ...w.intel.a.anchored, fix: null }; w.intel.a.bearings = [];
      w.time += 3000; S.triangulate(w, "a"); place(w, ship, id); S.capture(w, 3000);
      assert.equal(ship.extraction.active, true); assert.equal(ship.extraction.excavation, 3200);
      const projection = S.preview(w, "a", { groups: [] }, { horizon: 10 });
      assert.equal(projection.paths[0].points[0].mode, "capture");
      const invalid = world(); invalid.intel.a.fix = { kind: "body", bodyId: "planet-4" };
      captureAt(invalid, invalid.ships[0], invalid.relic.bodyId, false); S.capture(invalid, 0);
      invalid.time = S.RULES.excavationDwell + S.RULES.captureDwell;
      place(invalid, invalid.ships[0], invalid.relic.bodyId); S.capture(invalid, invalid.time);
      assert.equal(invalid.ships[0].extraction.status, "awaiting-evidence");
      assert.equal(invalid.ships[0].extraction.excavation, 0);
      assert.equal(invalid.relic.kind, "body");
    });
    test("actual committed evidence invalidation stops visibly and cannot silently resume", () => {
      const w = world(), ship = w.ships[0], id = w.relic.bodyId;
      captureAt(w, ship, id); S.capture(w, 0);
      w.time = 1; qualify(w, ship, id, "inconsistent"); S.capture(w, 1);
      assert.equal(ship.extraction.status, "invalidated");
      assert.equal(ship.captureTarget.reason, "inconsistent");
      assert.equal(S.activeFlight(ship, ship.flight, w.bodies, w.time).mode, "coast");
      w.time = 2; qualify(w, ship, id); S.capture(w, 1);
      assert.equal(ship.extraction.status, "invalidated");
      S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId: id } }] });
      place(w, ship, id); S.capture(w, 0);
      assert.equal(ship.captureTarget.status, "committed"); assert.equal(ship.extraction.status, "working");
      ship.flight = { mode: "sequence", startedAt: w.time, legs: [
        { mode: "capture", bodyId: id, timeout: 9000 }, { mode: "burn", heading: 0, power: 1, duration: 10 }] };
      delete ship.flightProgress;
      w.time = 3; qualify(w, ship, id, "inconsistent"); S.capture(w, 1);
      assert.equal(ship.flightProgress.status, "failed");
      assert.equal(ship.flightProgress.failure.code, "CAPTURE_TARGET_INVALIDATED");
      assert.equal(ship.flightProgress.index, 0);
    });
    test("system patches validate changed receiver-local targets without resetting unchanged stale orders", () => {
      for (const side of ["a", "b"]) {
        const w = world(), ship = w.ships.find(s => s.side === side);
        const patch = systems => ({ groups: [{ shipIds: [ship.id], systems }] });
        ship.systems.shield.mode = "track"; ship.systems.shield.targetId = "expired-track";
        const standing = S.clone(ship.systems.shield);
        S.applyCommands(w, side, patch({ sensor: { mode: "off" } }));
        assert.deepEqual(ship.systems.shield, standing);
        assert.equal(S.validateCommands(w, side, patch({ shield: { width: 1 } })).valid, true);
        const validation = S.validateCommands(w, side, patch({ shield: S.clone(standing) }));
        assert.equal(validation.valid, true);
        assert.ok(validation.warnings.some(w => w.code === "TARGET_UNRESOLVED" && w.targetId === "expired-track"));
        assert.throws(() => S.validateCommands(w, side, patch({ shield: { targetId: "missing-new-track" } })),
          e => e.issues[0].path === "groups[0].systems.shield.targetId");
        w.mode = "tactical"; w.time = 100; w.engagement = { shipIds: [ship.id], originTime: 100 };
        replaceDeliveredContacts(w, side, [{ id: "local-track", kind: "track", ownerId: ship.id,
          layer: ship.layer, epoch: w.time, deliveredAt: w.time }]);
        assert.equal(S.validateCommands(w, side, patch({ shield: { targetId: "local-track" } })).valid, true);
        replaceDeliveredContacts(w, side, []);
        assert.throws(() => S.validateCommands(w, side, patch({ shield: { targetId: "local-track" } })),
          e => e.issues[0].code === "RECEIVER_TARGET_REQUIRED" && /delivered to this receiver/.test(e.message));
      }
    });
test("75-point fleet has budget-limited physical inventory and fixed predeployment public geometry", () => {
  const w = S.create(1573, 0, { relicCount: 1, victoryTarget: 1, budget: 75 }), p = S.initialPlan("a", w.entryBearings.a, w.arrival);
  assert.equal(S.validateDeployment(w, "a", p).spent, 75);
  assert.equal(p.ships.length, 6); assert.equal(S.RULES.maxShips, undefined); assert.equal(S.RULES.maxModulesPerHull, undefined);
  p.ships[0].modules.sensor++;
  assert.throws(() => S.validateDeployment(w, "a", p), /allowance is 75/);
  const hosts = new Set();
  for (let seed = 0; seed < 30; seed++) {
    const v = S.create(1573, seed, { relicCount: 1, victoryTarget: 1 }); hosts.add(v.relic.bodyId);
    assert.deepEqual(S.observe(v, "a").bodies, S.observe(w, "a").bodies);
    assert.equal(S.observe(v, "a").relic.fix, null);
    assert.ok(v.bodies.some(b => b.id === v.relic.bodyId && ["planet", "moon"].includes(b.kind)));
  }
  assert.ok(hosts.size >= 3);
});
test("survey confidence is evidence-limited and improves with resolved stacked sensing", () => {
  const far = world(); far.relic.bodyId = "planet-2-moon-2";
  evidence(far, far.relic.bodyId, { distance: 6000000 }); S.triangulate(far, "a");
  assert.equal(far.intel.a.fix, null);
  assert.ok(far.intel.a.candidates.find(c => c.bodyId === far.relic.bodyId).confidence < .1);
  const stacked = world(); stacked.relic.bodyId = "planet-2-moon-2";
  evidence(stacked, stacked.relic.bodyId, { distance: 600000, count: 4 }); S.triangulate(stacked, "a");
  assert.equal(stacked.intel.a.fix?.bodyId, stacked.relic.bodyId);
  const before = stacked.intel.a.fix;
  stacked.relic.bodyId = "planet-4-moon-1";
  S.triangulate(stacked, "a"); assert.deepEqual(stacked.intel.a.fix, before, "inference cannot read hidden relic truth");
});
test("survey qualification integrates coarse bearings instead of imposing an individual-ray cutoff", () => {
  const w = world(), bodyId = w.relic.bodyId;
  evidence(w, bodyId, { distance: 3000000, count: 4 });
  const candidate = () => w.intel.a.candidates.find(c => c.bodyId === bodyId);
  S.triangulate(w, "a");
  assert.ok(candidate().bestBearingResolution > S.RULES.surveyResolution);
  assert.ok(candidate().confidence < 1);
  evidence(w, bodyId, { distance: 3000000, count: 4, start: 195 });
  S.triangulate(w, "a");
  assert.equal(candidate().resolution, candidate().bestBearingResolution);
  assert.ok(candidate().resolution > S.RULES.surveyResolution);
  assert.ok(candidate().evidenceSeconds >= S.RULES.surveyDwell);
  assert.ok(candidate().evidenceSpan >= S.RULES.surveyDwell);
  assert.equal(candidate().confidence, 1);
  assert.equal(candidate().status, "surveyed");
});
test("separate candidates survive association and close spectral evidence rejects inconsistent measurements", () => {
  const w = world(), inconsistent = "planet-4-moon-1";
  evidence(w, w.relic.bodyId, { distance: 10000 });
  evidence(w, inconsistent, { distance: 6000000, spectrum: 1 });
  S.triangulate(w, "a");
  assert.ok(w.intel.a.candidates.some(c => c.bodyId === inconsistent && c.status === "ambiguous"));
  assert.equal(w.intel.a.fix?.bodyId, w.relic.bodyId);
  evidence(w, inconsistent, { distance: 10000, spectrum: 1, start: 200 });
  S.triangulate(w, "a");
  assert.equal(w.intel.a.candidates.find(c => c.bodyId === inconsistent).status, "inconsistent");
  assert.equal(w.intel.a.fix?.bodyId, w.relic.bodyId);
  assert.equal(JSON.stringify(S.observe(w, "a").relic).includes("sourceKey"), false);
});
test("excavation survives departure, coupling resets, and opponent progress is private", () => {
  const w = world(), ship = w.ships[0], id = w.relic.bodyId;
  captureAt(w, ship, id); S.capture(w, 0);
  w.time = S.RULES.excavationDwell + 100; place(w, ship, id); S.capture(w, w.time);
  assert.equal(ship.extraction.excavation, S.RULES.excavationDwell); assert.equal(ship.extraction.coupling, 100);
  place(w, ship, id, 1000); S.capture(w, 0);
  assert.equal(ship.extraction.coupling, 0);
  assert.equal(ship.captureProgress, 0);
  w.time += 2900; place(w, ship, id); S.capture(w, 2900);
  assert.equal(ship.extraction.coupling, 0); assert.equal(ship.extraction.excavation, S.RULES.excavationDwell);
  w.time += S.RULES.captureDwell - 1; place(w, ship, id); S.capture(w, S.RULES.captureDwell - 1); assert.equal(w.relic.kind, "body");
  const other = S.observe(w, "b");
  assert.ok(!JSON.stringify(other).includes(`"excavation":${S.RULES.excavationDwell}`));
  w.time++; place(w, ship, id); S.capture(w, 1); assert.equal(w.relic.carrierId, ship.id);
});
test("an opposing extractor freezes persistent work and departure resumes without backlog", () => {
  const w = world(), id = w.relic.bodyId, [newArrival, worker] = w.ships;
  captureAt(w, worker, id); S.capture(w, 0);
  w.time = 1500; place(w, worker, id); S.capture(w, 1500);
  w.time = 2000; captureAt(w, newArrival, id); place(w, worker, id); S.capture(w, 500);
  assert.equal(w.sites[id].excavation, 1500);
  assert.ok(w.ships.every(ship => ship.extraction.reason === "opposing-excavation-interference"));
  w.time = 2500; for (const s of w.ships) place(w, s, id); S.capture(w, 500);
  assert.equal(w.sites[id].excavation, 1500);
  S.applyCommands(w, newArrival.side, { duration: 60, groups: [{ shipIds: [newArrival.id], flight: { mode: "coast" } }] });
  S.capture(w, 0);
  w.time = 3000; place(w, worker, id); S.capture(w, 500);
  assert.equal(w.sites[id].excavation, 2000, "Contested elapsed time cannot catch up after departure.");
});
test("empty-site operations use identical dwell and causal bright evidence, never enemy success", () => {
  const w = world(), [extractor, observer] = w.ships, empty = "planet-4-moon-1";
  captureAt(w, extractor, empty); place(w, observer, empty, 2000000);
  S.capture(w, 0); S.remember(w); S.sense(w);
  assert.equal(w.pendingReports.filter(r => r.type === "operation").length, 0);
  w.time = 30; place(w, extractor, empty); S.capture(w, 30); S.remember(w); S.sense(w);
  assert.ok(w.pendingReports.some(r => r.side === "b" && r.type === "operation"));
  assert.deepEqual(S.observe(w, "b").relic.operations, []);
  w.time++; S.deliver(w);
  assert.ok(S.observe(w, "b").relic.operations.some(o => o.bodyId === empty && o.activity === "extraction-like"));
  assert.equal(JSON.stringify(S.observe(w, "b").relic.operations).includes("complete"), false);
  const remaining = S.RULES.excavationDwell + S.RULES.captureDwell - 1 - w.time;
  w.time += remaining; place(w, extractor, empty); S.capture(w, remaining); assert.equal(extractor.extraction.complete, false);
  w.time++; place(w, extractor, empty); S.capture(w, 1); assert.equal(extractor.extraction.complete, true);
  assert.equal(extractor.extraction.status, "no-relic-found");
  assert.equal(w.relic.kind, "body"); assert.equal(S.observe(w, "a").relic.carriedByOwn, null);
});
test("occupied and empty-site capture work have identical observable signatures and body occlusion", () => {
  const real = world(), id = real.relic.bodyId, [a, b] = real.ships;
  captureAt(real, a, id); place(real, b, id, 1000000);
  const empty = S.clone(real);
  empty.relic.bodyId = "planet-4-moon-1";
  for (const w of [real, empty]) {
    S.capture(w, 0); S.remember(w); w.time = 30;
    S.capture(w, 30); S.remember(w); S.sense(w);
  }
  assert.equal(real.history[a.id].at(-1).signature, empty.history[a.id].at(-1).signature);
  assert.deepEqual(real.pendingReports.filter(r => r.type === "operation"), empty.pendingReports.filter(r => r.type === "operation"));
  assert.equal(real.ships[0].extraction.excavation, empty.ships[0].extraction.excavation);
  const occluded = world(), body = occluded.bodies.find(b => b.id === id), p = S.bodyPose(occluded.bodies, id, 0);
  captureAt(occluded, occluded.ships[0], id);
  Object.assign(occluded.ships[1], { layer: 0, x: p.x - body.radius - 80, y: p.y, vx: p.vx, vy: p.vy });
  S.capture(occluded, 0); S.remember(occluded); occluded.time = .1; S.remember(occluded); S.sense(occluded);
  assert.equal(occluded.pendingReports.some(r => r.type === "operation" && r.side === "b"), false);
});
test("work on a believed site does not secretly consult the true relic host", () => {
  const w = world(), id = "planet-4-moon-1", ship = w.ships[0];
  captureAt(w, ship, id); S.capture(w, 0);
  w.time = 100; place(w, ship, id); S.capture(w, 100);
  assert.equal(ship.extraction.active, true); assert.equal(ship.extraction.excavation, 100);
  assert.equal(w.relic.kind, "body");
  assert.equal(require("../system-ai.cjs").brief(S.observe(w, "a")).own[0].extraction.excavation, 100);
});
test("survey threshold notifications do not repeat after confidence fluctuates", () => {
  const w = world(), before = S.decisionState(w);
  w.intel.a.candidates = [{ bodyId: "planet-1", confidence: .3, status: "ambiguous" }];
  assert.equal(S.decisionPoints(w, before).filter(c => c.reason === "survey-evidence").length, 1);
  w.intel.a.candidates[0].confidence = .1;
  const low = S.decisionState(w); w.intel.a.candidates[0].confidence = .3;
  assert.equal(S.decisionPoints(w, low).filter(c => c.reason === "survey-evidence").length, 0);
});
test("known own possession forbids a second body pickup and suppresses backup forecasts", () => {
  const w = world(), carrier = w.ships[0], backup = S.clone(carrier), bodyId = w.relic.bodyId;
  backup.id = "a-backup"; backup.carryingRelic = false;
  backup.inventory = backup.inventory.map(m => ({ ...m, id: m.id.replace(carrier.id, backup.id) }));
  w.ships.push(backup);
  place(w, backup, bodyId); backup.flight = { mode: "capture", bodyId };
  w.intel.a.fix = { kind: "body", bodyId };
  w.relic = { kind: "carried", carrierId: carrier.id, moduleId: carrier.inventory.find(m => m.type === "capture").id };
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [backup.id], flight: backup.flight }] }),
    e => e.issues[0].code === "RELIC_ALREADY_ABOARD");
  const preview = S.preview(w, "a", { groups: [] }, { horizon: 7000 });
  assert.equal(preview.paths.find(p => p.id === backup.id).extraction, undefined);
  assert.equal(backup.carryingRelic, false);
});
test("invalid ship and duplicate ship diagnostics disclose no opponent existence", () => {
  const w = world(), command = id => ({ groups: [{ shipIds: [id], flight: { mode: "coast" } }] });
  for (const id of ["b-1", "absent"]) assert.throws(() => S.validateCommands(w, "a", command(id)),
    e => e.issues[0].code === "INVALID_OWN_SHIP" && e.issues[0].shipId === id);
  assert.throws(() => S.validateCommands(w, "a", { groups: [...command("a-1").groups, ...command("a-1").groups] }),
    e => e.issues[0].code === "DUPLICATE_SHIP");
});
test("mobile fit uncertainty expands with weak geometry instead of reporting a last-ray error bar", () => {
  const w = world(); w.time = 300;
  for (let t = 0; t <= 300; t += 15) for (const offset of [-30000, 30000]) {
    const e = { x: 1000000 + t * 40, y: offset + Math.sin(t / 70) * 10000, receivedAt: t, anchored: false, sigma: .001 };
    e.bearing = Math.atan2(1000000 - e.y, 4000000 - e.x) + Math.sin(t * 1.73 + offset) * e.sigma;
    w.intel.a.bearings.push(e);
  }
  S.triangulate(w, "a");
  if (w.intel.a.fix) {
    const f = w.intel.a.fix, error = Math.hypot(f.x - 4000000, f.y - 1000000);
    assert.ok(f.positionSigma > 1000, `geometry sigma ${f.positionSigma}`);
    assert.ok(error < f.positionSigma * 3, `${error} vs ${f.positionSigma}`);
    assert.ok(f.velocitySigma > 0);
  } else assert.equal(w.intel.a.identification.status, "poor-mobile-geometry");
});
test("rectilinear single-observer mobile bearings cannot manufacture a precise range", () => {
  const w = world(); w.time = 1000;
  for (let t = 0; t <= 1000; t += 30) {
    const x = 1000000 + t * 50, y = 0, sigma = .004;
    w.intel.a.bearings.push({ x, y, receivedAt: t, anchored: false, sigma,
      bearing: Math.atan2(1000000, 4000000 + t * 25 - x) + Math.sin(t * .713) * sigma });
  }
  S.triangulate(w, "a");
  assert.equal(w.intel.a.fix, null); assert.equal(w.intel.a.identification.status, "poor-mobile-geometry");
});
function mobileEvidence(w, end = 300) {
  for (let t = 0; t <= 300; t += 15) for (const offset of [-30000, 30000]) {
    const e = { observerId: `a-${offset}`, x: 1000000 + t * 40, y: offset + Math.sin(t / 70) * 10000,
      receivedAt: end - 300 + t, anchored: false, sigma: .001 };
    e.bearing = Math.atan2(1000000 - e.y, 4000000 - e.x) + Math.sin(t * 1.73 + offset) * e.sigma;
    w.intel.a.bearings.push(e);
  }
  w.time = end; S.triangulate(w, "a");
  assert.equal(w.intel.a.fix?.kind, "mobile", "fixture must acquire a real geometry-derived mobile fit");
}
test("anchored/mobile interleaving preserves cargo intelligence and independent survey evidence", () => {
  const w = world(); mobileEvidence(w, 26900);
  const initial = S.clone(w.intel.a.fix), survey = S.create(w.seed, 99, { relicCount: 1, victoryTarget: 1 });
  evidence(survey, "planet-4-moon-1", { start: 27000 });
  w.pendingReports = survey.intel.a.bearings.map(data => ({ type: "beacon", side: "a", availableAt: 27206, data }));
  w.time = 27206;
  let before = S.decisionState(w); S.deliver(w);
  let o = S.observe(w, "a");
  assert.equal(o.relic.signalState, "mobile");
  assert.deepEqual(w.intel.a.fix, initial);
  assert.equal(o.relic.mobile.stale, true);
  assert.equal(o.relic.mobile.age, 306);
  assert.equal(o.relic.fix.age, 306);
  assert.ok(o.relic.fix.projectedPositionSigma > o.relic.fix.positionSigma);
  assert.equal(o.relic.anchored.fix.bodyId, "planet-4-moon-1");
  assert.deepEqual(o.relic.candidates, o.relic.anchored.candidates);
  assert.deepEqual(o.relic.fix, o.relic.mobile.fix);
  assert.equal(S.decisionPoints(w, before).some(c => ["beacon-state-changed", "relic-fix"].includes(c.reason)), false);
  for (const [time, anchored] of [[27231, false], [27414, true], [27725, false]]) {
    const data = S.clone(anchored ? survey.intel.a.bearings.at(-1) : w.intel.a.mobile.bearings.at(-1));
    data.receivedAt = time - 1;
    before = S.decisionState(w);
    w.pendingReports.push({ type: "beacon", side: "a", availableAt: time, data }); w.time = time; S.deliver(w);
    o = S.observe(w, "a");
    assert.equal(o.relic.signalState, "mobile"); assert.equal(o.relic.fix.kind, "mobile");
    assert.ok(o.relic.fix.epoch >= initial.epoch);
    assert.ok(o.relic.anchored.bearings.length && o.relic.mobile.bearings.length);
    assert.equal(S.decisionPoints(w, before).some(c => c.reason === "beacon-state-changed"), false);
  }
  const receiver = w.ships[0];
  receiver.layer = 0;
  Fleet.settleBubbles(w);
  Fleet.ensureSurvey(receiver).fix = S.clone(w.intel.a.fix);
  const saved = S.clone(w), command = { groups: [{ shipIds: ["a-1"], flight: { mode: "capture" } }] };
  const preview = S.preview(w, "a", command, { horizon: 120 });
  assert.deepEqual(w, saved, "preview cannot update private inference or clocks");
  w.relic = { kind: "carried", carrierId: "b-1", moduleId: w.ships[1].inventory.find(m => m.type === "capture").id };
  Object.assign(w.ships[1], { x: 6000000, y: 900000, vx: -90, vy: 120 });
  w.intel.b.fix = { kind: "body", bodyId: "planet-1" };
  w.pendingReports.push({ type: "beacon", side: "a", availableAt: w.time + 1,
    data: { anchored: false, sourceKey: "undelivered-secret" } });
  assert.deepEqual(S.preview(w, "a", command, { horizon: 120 }), preview);
  assert.deepEqual(S.observe(w, "a").relic, o.relic);
  assert.equal(JSON.stringify(o.relic).includes("carrierId"), false);
  assert.equal(S.observe(w, "b").relic.mobile.fix, null);
});
test("anchored report volume and expired mobile fit geometry never erase the last cargo fix", () => {
  const w = world(); mobileEvidence(w);
  const fix = S.clone(w.intel.a.fix), mobileCount = w.intel.a.mobile.bearings.length;
  w.time = 3000;
  for (let i = 0; i < 1100; i++) w.pendingReports.push({ type: "beacon", side: "a", availableAt: w.time,
    data: { observerId: "a-1", x: 0, y: 0, receivedAt: w.time, anchored: true, bearing: 1, sigma: .001 } });
  const before = S.decisionState(w); S.deliver(w);
  assert.equal(w.intel.a.anchored.bearings.length, 1024);
  assert.equal(w.intel.a.mobile.bearings.length, mobileCount);
  assert.deepEqual(w.intel.a.fix, fix);
  const o = S.observe(w, "a");
  assert.equal(o.relic.fix.stale, true); assert.equal(o.relic.fix.age, 2700);
  assert.equal(o.relic.mobile.identification.observations, 0);
  assert.equal(o.relic.signalState, "mobile");
  assert.equal(S.decisionPoints(w, before).some(c => c.reason === "beacon-state-changed"), false);
});
test("a first mobile report supersedes body targeting without discarding the survey", () => {
  const w = world(); evidence(w, w.relic.bodyId, { distance: 10000 }); S.triangulate(w, "a");
  const bodyFix = S.clone(w.intel.a.fix), before = S.decisionState(w);
  w.pendingReports.push({ type: "beacon", side: "a", availableAt: w.time,
    data: { observerId: "a-1", x: 0, y: 0, receivedAt: w.time, anchored: false, bearing: 1, sigma: .001 } });
  S.deliver(w);
  const o = S.observe(w, "a");
  assert.equal(o.relic.signalState, "mobile"); assert.equal(o.relic.fix, null);
  assert.equal(o.relic.anchored.fix.bodyId, bodyFix.bodyId);
  assert.equal(S.decisionPoints(w, before).filter(c => c.reason === "beacon-state-changed").length, 1);
  assert.equal(w.events.filter(e => e.type === "relic-signal-mobile").length, 1);
  assert.equal(S.observe(w, "b").relic.signalState, "unknown");
});
test("body settlement requires a precise inbound trajectory and new sustained survey, never hidden placement", () => {
  const inbound = world(), id = "planet-4-moon-1", body = inbound.bodies.find(b => b.id === id);
  const p = S.bodyPose(inbound.bodies, id, 0);
  inbound.intel.a.fix = { kind: "mobile", x: p.x + body.radius + 300, y: p.y, vx: p.vx - 10, vy: p.vy,
    epoch: 0, positionSigma: 1, velocitySigma: .001 };
  inbound.intel.a.bearings.push({ x: 0, y: 0, receivedAt: 0, anchored: false, bearing: 0, sigma: .001 });
  S.triangulate(inbound, "a");
  const outbound = S.clone(inbound); outbound.intel.a.mobile.fix.vx = p.vx + 10;
  const uncertain = S.clone(inbound); uncertain.intel.a.mobile.fix.positionSigma = body.radius * 10;
  for (const w of [inbound, outbound, uncertain]) {
    evidence(w, id, { start: 60 });
    const before = S.decisionState(w); S.triangulate(w, "a");
    const o = S.observe(w, "a");
    assert.equal(o.relic.mobile.fix.kind, "mobile", "even settlement keeps historical cargo evidence");
    if (w !== inbound) { assert.equal(o.relic.settlement, null); assert.equal(o.relic.signalState, "mobile"); continue; }
    assert.equal(o.relic.settlement.bodyId, id); assert.equal(o.relic.signalState, "anchored"); assert.equal(o.relic.fix.bodyId, id);
    assert.match(o.relic.settlement.basis, /inferred, not authenticated/);
    assert.equal(S.decisionPoints(w, before).filter(c => c.reason === "beacon-state-changed").length, 1);
    w.relic.bodyId = "planet-1"; S.triangulate(w, "a");
    assert.deepEqual(S.observe(w, "a").relic, o.relic);
    w.pendingReports.push({ type: "beacon", side: "a", availableAt: w.time,
      data: { x: 0, y: 0, receivedAt: w.time, anchored: false, bearing: 0, sigma: .001 } });
    S.deliver(w);
    assert.equal(S.observe(w, "a").relic.signalState, "mobile"); assert.equal(w.intel.a.settlement, null);
  }
});
test("an empty local search is superseded only by a later causally inferred settlement, not renewed decoy survey", () => {
  const base = world(), id = "planet-4-moon-1", body = base.bodies.find(b => b.id === id);
  const p = S.bodyPose(base.bodies, id, 0);
  for (const [mobile, inbound, searchedAt] of [[false, false, -1], [true, false, -1], [true, true, 10], [true, true, -1]]) {
    const w = S.clone(base);
    w.intel.a.localSites = { [id]: { bodyId: id, confirmedAt: searchedAt, result: "no-relic-found", basis: "local-completed-extraction" } };
    if (mobile) {
      w.intel.a.fix = { kind: "mobile", x: p.x + body.radius + 300, y: p.y, vx: p.vx + (inbound ? -10 : 10), vy: p.vy,
        epoch: 0, positionSigma: 1, velocitySigma: .001 };
      w.intel.a.bearings.push({ x: 0, y: 0, receivedAt: 0, anchored: false, bearing: 0, sigma: .001 });
      S.triangulate(w, "a");
    }
    evidence(w, id, { start: 60 }); S.triangulate(w, "a");
    const renewed = mobile && inbound && searchedAt < 0;
    assert.equal(!!w.intel.a.localSites[id].supersededAt, renewed);
    assert.equal(S.observe(w, "a").relic.candidates.find(c => c.bodyId === id).status, renewed ? "surveyed" : "no-relic-found");
    if (renewed) {
      assert.equal(w.intel.a.settlement.bodyId, id);
      const ship = w.ships[0];
      ship.extraction = { bodyId: id, status: "no-relic-found", active: false, coupling: 0, excavation: S.RULES.excavationDwell };
      captureAt(w, ship, id); S.capture(w, 0);
      assert.equal(ship.captureTarget.status, "committed");
      assert.equal(ship.extraction.status, "working");
    }
  }
});
// Rules18 delivered-original-mobile-association-v1: association follows delivered
// original identities, so delivery partition cannot change tracklets or cargo tracks.
const mobileTargets = {
  A: t => ({ x: 2000000 + t * 20, y: 1500000 + t * 12 }),
  B: t => ({ x: -800000 - t * 15, y: 2600000 }),
  inbound: t => ({ x: 1800000 - t * 80, y: 0 }),
  outbound: t => ({ x: 2700000 + t * 120, y: 0 }),
};
const mobileObservers = { o1: { id: "a-o1", x: 1000000, y: 1000000 }, o2: { id: "a-o2", x: 3000000, y: 1000000 } };
function mobileRay(observer, target, t, extra = {}) {
  const o = typeof observer === "string" ? mobileObservers[observer] : observer, path = mobileTargets[target];
  let epoch = t;
  for (let i = 0; i < 4; i++) { const p = path(epoch); epoch = t - Math.hypot(p.x - o.x, p.y - o.y) / S.RULES.lightSpeed; }
  const p = path(epoch);
  return { observerId: o.id, apertureId: `${o.id}:aperture`, receivedAt: t, x: o.x, y: o.y, anchored: false, layer: 0,
    spectrum: 0, spectrumSigma: .1, sigma: .0001, bearing: Math.atan2(p.y - o.y, p.x - o.x), ...extra };
}
function mobileReceiver(rulesVersion = 21) {
  const w = S.create(1573, 12, { rulesVersion });
  return { w, raw: [], survey: { nextId: 1 } };
}
// Mirrors fleet-intelligence receiver fusion: clone retained survey, fuse at one epoch.
function fuseMobile(receiver, at, rays) {
  receiver.raw.push(...S.clone(rays));
  const intel = { ...S.clone(receiver.survey), bearings: S.clone(receiver.raw), contacts: [] };
  S.triangulate({ ...receiver.w, ships: [], events: [], relics: [] }, "a", { at, intel, ships: [], announce: false });
  const { bearings, contacts, ...survey } = intel;
  receiver.survey = survey;
  return receiver;
}
const associationOf = survey => (survey.mobile?.tracklets || []).map(t => t.rays.map(r => `${r.observerId}@${r.receivedAt}:${r.bearing}`));
const tracksOf = survey => (survey.mobile?.tracks || []).map(t => ({ id: t.id, fix: t.fix }));
function batchedMobile(rays, at, rulesVersion) { return fuseMobile(mobileReceiver(rulesVersion), at, rays).survey; }
const consensusObservers = [
  mobileObservers.o1, mobileObservers.o2,
  { id: "a-o3", x: 1800000, y: 2600000 },
  { id: "a-o4", x: 400000, y: -200000 },
  { id: "a-o5", x: 2600000, y: 3000000 },
  { id: "a-o6", x: 2200000, y: 500000 },
  { id: "a-o7", x: -500000, y: 300000 },
];
function assertMobileFix(fix, target, epoch) {
  const expected = mobileTargets[target](epoch);
  assert.equal(fix.epoch, epoch);
  assert.ok(Math.hypot(fix.x - expected.x, fix.y - expected.y) < 10, `${target}: ${JSON.stringify(fix)}`);
}
for (const count of [4, 7]) test(`${count} observers resolve one carried relic and keep its identity on fresh evidence`, () => {
  const receiver = mobileReceiver();
  const cohort = t => consensusObservers.slice(0, count).map((observer, i) =>
    mobileRay(observer, "A", t, { observationId: t * 10 + i }));
  fuseMobile(receiver, 191, [100, 145, 190].flatMap(cohort));
  const initial = tracksOf(receiver.survey);
  assert.equal(initial.length, 1);
  assert.match(initial[0].id, /^cargo-a-/);
  assert.ok(Number.isSafeInteger(initial[0].fix.cargoOrigin));
  assertMobileFix(initial[0].fix, "A", 190);
  assert.equal(initial[0].fix.observations, 3 * count);
  fuseMobile(receiver, 206, cohort(205));
  const updated = tracksOf(receiver.survey);
  assert.deepEqual(updated.map(t => [t.id, t.fix.cargoOrigin]), initial.map(t => [t.id, t.fix.cargoOrigin]));
  assertMobileFix(updated[0].fix, "A", 205);
  assert.equal(updated[0].fix.observations, 4 * count);
});
test("four observers distinguish two simultaneous carried relics", () => {
  const rays = [100, 145, 190].flatMap(t => consensusObservers.slice(0, 4).flatMap(observer =>
    ["A", "B"].map(target => mobileRay(observer, target, t))));
  const tracks = tracksOf(batchedMobile(rays, 191)).sort((a, b) => b.fix.x - a.fix.x);
  assert.equal(tracks.length, 2);
  assert.notEqual(tracks[0].id, tracks[1].id);
  for (const [i, target] of ["A", "B"].entries()) {
    assert.match(tracks[i].id, /^cargo-a-/);
    assertMobileFix(tracks[i].fix, target, 190);
    assert.equal(tracks[i].fix.observations, 12);
  }
});
test("a shared bearing tracklet cannot join incompatible carried relic fits", () => {
  // Both relics move along the positive x-axis: the axial receiver cannot distinguish them.
  const axial = { id: "axial", x: 0, y: 0 };
  const times = [100, 145, 190];
  const shared = times.map(t => mobileRay(axial, "inbound", t));
  const inbound = times.flatMap(t => consensusObservers.slice(0, 2).map(o => mobileRay(o, "inbound", t)));
  const outbound = times.flatMap(t => consensusObservers.slice(2, 4).map(o => mobileRay(o, "outbound", t)));
  for (const [target, rays] of [["inbound", inbound], ["outbound", outbound]]) {
    const isolated = tracksOf(batchedMobile([...rays, ...shared], 191));
    assert.equal(isolated.length, 1, `${target} independently fits the same axial tracklet`);
    assertMobileFix(isolated[0].fix, target, 190);
  }
  assert.deepEqual(tracksOf(batchedMobile([...inbound, ...outbound, ...shared], 191)), []);
});
test("rules18 production Fleet EM watermark fixture associates interleaved delivery exactly like batched delivery", () => {
  const result = require("./fixtures/mobile-watermark.cjs").probe();
  assert.equal(result.parity, true, JSON.stringify(result));
  for (const run of [result.interleaved, result.batched]) {
    assert.deepEqual([run.rawBearings, run.associatedBearings, run.tracklets, run.cargoTracks], [6, 6, 2, 1]);
    assert.equal(run.associationPolicy, "delivered-original-mobile-association-v1");
    assert.equal(run.delayedObserverAssociated, true);
  }
  assert.deepEqual(result.interleaved.trackFixes, result.batched.trackFixes);
});
test("rules18 late originals at an earlier or equal epoch re-associate their bounded window like batched delivery", () => {
  const all = [];
  for (const t of [100, 115, 130]) for (const o of ["o1", "o2"]) for (const target of ["A", "B"]) all.push(mobileRay(o, target, t));
  const lateEarlier = all.find(r => r.observerId === "a-o1" && r.receivedAt === 115 && r.bearing === mobileRay("o1", "A", 115).bearing);
  const lateEqual = all.find(r => r.observerId === "a-o1" && r.receivedAt === 130 && r.bearing === mobileRay("o1", "B", 130).bearing);
  const receiver = mobileReceiver();
  for (const t of [100, 115, 130]) fuseMobile(receiver, t + 1, all.filter(r => r.receivedAt === t && r !== lateEarlier && r !== lateEqual));
  const beforeLate = associationOf(receiver.survey);
  assert.equal(beforeLate.flat().length, 10);
  fuseMobile(receiver, 140, [lateEqual]);
  fuseMobile(receiver, 150, [lateEarlier]);
  const batched = batchedMobile(all, 150);
  assert.equal(associationOf(batched).flat().length, 12);
  assert.deepEqual(associationOf(receiver.survey), associationOf(batched));
  assert.deepEqual(tracksOf(receiver.survey).map(t => t.id), tracksOf(batched).map(t => t.id));
  const notes = receiver.survey.mobile.reconciliations;
  assert.deepEqual(notes.map(n => [n.receivedAt, n.windowStart, n.outcome]), [[130, 130, "reassociated"], [115, 115, "reassociated"]]);
  assert.equal(receiver.raw.find(r => r.bearing === lateEarlier.bearing).receivedAt, 115, "a late relay is not a newer measurement");
});
test("rules18 duplicate relays of a processed original are not re-admitted and do not refresh evidence age", () => {
  const rays = [100, 115, 130].flatMap(t => [mobileRay("o1", "A", t), mobileRay("o2", "A", t)]);
  const receiver = mobileReceiver();
  for (const t of [100, 115, 130]) fuseMobile(receiver, t + 1, rays.filter(r => r.receivedAt === t));
  const before = S.clone(receiver.survey);
  assert.equal(before.mobile.tracks.length, 1);
  const duplicate = { ...rays[0], provenance: { evidenceId: "relay-copy", arrivedAt: 400 } };
  fuseMobile(receiver, 400, [duplicate]);
  assert.deepEqual(associationOf(receiver.survey), associationOf(before));
  assert.deepEqual(receiver.survey.mobile.originals, before.mobile.originals);
  assert.deepEqual(tracksOf(receiver.survey), tracksOf(before));
  assert.equal(receiver.survey.mobile.tracks[0].lastReceivedAt, before.mobile.tracks[0].lastReceivedAt);
  assert.equal(receiver.survey.mobile.tracklets.flatMap(t => t.rays).some(r => r.provenance?.evidenceId === "relay-copy"), false);
  assert.equal(receiver.survey.mobile.reconciliations, undefined);
  // The production receiver also refuses the same report identity on a second delivery.
  const w = S.create(1573, 12, { rulesVersion: 21 }), ship = { id: "a-r", side: "a" };
  const report = { id: "beacon-original", kind: "beacon", originId: "a-o1", observedAt: 100, sentAt: 100, data: rays[0] };
  assert.equal(Fleet.receive(w, ship, report, { at: 110 }), true);
  assert.equal(Fleet.receive(w, ship, report, { at: 120 }), false);
  assert.equal(ship.receivedIntel.bearings.length, 1);
  assert.equal(ship.receivedIntel.bearings[0].provenance.arrivedAt, 110);
});
test("rules18 late ambiguity is labelled and unassociated, existing cargo identity is kept", () => {
  const rays = [100, 115, 130].flatMap(t => [mobileRay("o1", "A", t), mobileRay("o2", "A", t)]);
  const receiver = mobileReceiver();
  for (const t of [100, 115, 130]) fuseMobile(receiver, t + 1, rays.filter(r => r.receivedAt === t));
  const track = S.clone(receiver.survey.mobile.tracks[0]);
  const ambiguous = mobileRay("o1", "A", 130, { bearing: mobileRay("o1", "A", 130).bearing + .005 });
  fuseMobile(receiver, 140, [ambiguous]);
  const batched = batchedMobile([...rays, ambiguous], 140);
  assert.deepEqual(associationOf(receiver.survey), associationOf(batched), "contested rays at one epoch both stay unassociated");
  assert.equal(associationOf(receiver.survey).flat().length, 5);
  assert.deepEqual(receiver.survey.mobile.reconciliations.map(n => [n.receivedAt, n.outcome]),
    [[130, "ambiguous-unassociated"], [130, "displaced-by-late-original"]]);
  assert.equal(receiver.raw.length, 7, "raw originals remain retained");
  // The causally notified cargo track keeps its local ID and evidence epoch; nothing merges into it.
  assert.deepEqual(tracksOf(receiver.survey), [{ id: track.id, fix: track.fix }]);
  assert.equal(tracksOf(batched).length, 0);
});
test("rules18 late originals far behind the latest epoch replay retained history; only incomplete history is refused", () => {
  // Reception order is not an admission cursor: 115 arrives after 330 yet joins like batched delivery.
  const long = mobileReceiver();
  const series = [100, 115, 130, 300, 315, 330].map(t => mobileRay("o1", "A", t));
  fuseMobile(long, 331, series.filter(r => r.receivedAt !== 115));
  fuseMobile(long, 340, [series[1]]);
  const batched = batchedMobile(series, 340);
  assert.deepEqual(associationOf(long.survey), associationOf(batched));
  assert.deepEqual(associationOf(long.survey).map(t => t.length), [6]);
  assert.deepEqual(long.survey.mobile.reconciliations.map(n => [n.receivedAt, n.windowStart, n.outcome]), [[115, 115, "reassociated"]]);
  fuseMobile(long, 350, []);
  assert.equal(long.survey.mobile.reconciliations.length, 1, "a late original is processed once");
  // A saturated (256-ray) tracklet no longer retains the replay history: refuse and label, keep the raw ray.
  const full = mobileReceiver();
  const dense = Array.from({ length: 257 }, (_, i) => mobileRay("o1", "A", 100 + i * 5));
  const missing = dense[200];
  fuseMobile(full, 1400, dense.filter(r => r !== missing));
  const kept = associationOf(full.survey);
  fuseMobile(full, 1410, [missing]);
  assert.deepEqual(associationOf(full.survey), kept);
  assert.deepEqual(full.survey.mobile.reconciliations.map(n => [n.receivedAt, n.outcome]), [[missing.receivedAt, "history-unavailable"]]);
  assert.ok(full.raw.some(r => r.receivedAt === missing.receivedAt));
  // Retained tracklet rays that already left the live raw window still order the group: no tail behind 145.
  const evicted = mobileReceiver();
  fuseMobile(evicted, 150, [100, 130, 145].map(t => mobileRay("o1", "A", t)));
  evicted.raw = [mobileRay("o2", "A", 150)];
  fuseMobile(evicted, 155, [mobileRay("o1", "A", 115)]);
  const groupA = evicted.survey.mobile.tracklets.filter(t => t.observerId === "a-o1");
  assert.deepEqual(groupA.map(t => t.rays.map(r => r.receivedAt)), [[100, 130, 145]]);
  assert.deepEqual(evicted.survey.mobile.reconciliations.map(n => [n.observerId, n.receivedAt, n.outcome]), [["a-o1", 115, "history-unavailable"]]);
});
test("rules18 same-epoch mobile originals order numerically, not by identity text (R-S3-83)", () => {
  const steep = mobileRay("o1", "A", 100, { bearing: -0.5 }), shallow = mobileRay("o1", "A", 100, { bearing: -0.25 });
  const follow = mobileRay("o1", "A", 115, { bearing: -0.5 });
  const late = mobileReceiver();
  fuseMobile(late, 116, [follow]);
  fuseMobile(late, 120, [shallow, steep]);
  const batched = batchedMobile([shallow, follow, steep], 120);
  for (const survey of [late.survey, batched]) assert.deepEqual(survey.mobile.tracklets
    .map(t => t.rays.map(r => [r.receivedAt, r.bearing])), [[[100, -0.5], [115, -0.5]], [[100, -0.25]]]);
});
test("rules18 late-original groups reconcile in observer/aperture tuple order, not composite-key text order", () => {
  // "A10|…" sorts before "A1|…" as joined text ('0' < '|'); tuple order puts observer A1 first.
  const short = { id: "A1", x: 1000000, y: 1000000 }, long = { id: "A10", x: 3000000, y: 1000000 };
  const receiver = mobileReceiver();
  fuseMobile(receiver, 131, [long, short].flatMap(o => [100, 130].map(t => mobileRay(o, "A", t))));
  fuseMobile(receiver, 140, [long, short].map(o => mobileRay(o, "A", 115)));
  assert.deepEqual(receiver.survey.mobile.reconciliations.map(n => [n.observerId, n.receivedAt, n.outcome]),
    [["A1", 115, "reassociated"], ["A10", 115, "reassociated"]]);
});
test("rules18 processed-original state is receiver- and side-local", () => {
  const rays = [100, 115, 130].flatMap(t => [mobileRay("o1", "A", t), mobileRay("o2", "A", t)]);
  const first = mobileReceiver(), second = mobileReceiver();
  second.w = first.w;
  for (const t of [100, 115, 130]) fuseMobile(first, t + 1, rays.filter(r => r.receivedAt === t));
  const firstSurvey = S.clone(first.survey);
  fuseMobile(second, 200, rays);
  assert.deepEqual(first.survey, firstSurvey);
  assert.deepEqual(associationOf(second.survey), associationOf(firstSurvey));
  assert.equal(second.survey.mobile.tracks.length, 1);
  assert.equal(first.w.intel.a.mobile, undefined);
  assert.equal(first.w.intel.b.mobile, undefined);
  // Production snapshots publish association results, not processed-original bookkeeping.
  const ship = { id: "a-r", side: "a", receivedIntel: { ...Fleet.ensure({ id: "a-r", side: "a" }), survey: second.survey } };
  const snap = Fleet.snapshot(ship);
  assert.equal(snap.survey.mobile.originals, undefined);
  assert.equal(snap.survey.mobile.associationPolicy, "delivered-original-mobile-association-v1");
});
test("rules18 Fleet EM mobile association continues identically after a mid-sequence world checkpoint", () => {
  function fleetWorld() {
    const w = S.create(1573, 12, { rulesVersion: 21 });
    for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
    w.ships = w.ships.filter(ship => ship.side === "a").slice(0, 3);
    for (const ship of w.ships) Object.assign(ship, { layer: 0, x: 1000000, y: 1000000, vx: 0, vy: 0, nextFleetReport: 1e12 });
    w.ships[1].x = 3000000;
    return w;
  }
  function send(w, receivedAt) {
    const [near, far, receiver] = w.ships;
    w.time = receivedAt;
    for (const ship of [near, far]) Fleet.transmit(w, S, ship, "beacon",
      mobileRay(ship, "A", receivedAt, { observerId: ship.id, apertureId: `${ship.id}:probe-aperture` }), [receiver.id]);
    w.time = receivedAt + .1; Fleet.advance(w, S);
    return w;
  }
  const finish = (w, receivedAt) => { w.time = receivedAt + 8; Fleet.advance(w, S); return w; };
  const straight = fleetWorld();
  for (const t of [100, 115, 130]) finish(send(straight, t), t);
  // Checkpoint between the near and far EM arrivals of the first send cohort.
  let restored = send(fleetWorld(), 100);
  assert.ok(restored.fleetRadio.pending.length > 0, "the far original is still in flight at the checkpoint");
  assert.ok(Object.keys(restored.ships[2].receivedIntel.survey.mobile.originals).length > 0);
  restored = finish(S.clone(restored), 100);
  for (const t of [115, 130]) finish(send(restored, t), t);
  const a = Fleet.snapshot(straight.ships[2]).survey, b = Fleet.snapshot(restored.ships[2]).survey;
  assert.deepEqual(associationOf(b), associationOf(a));
  assert.deepEqual(tracksOf(b), tracksOf(a));
  assert.deepEqual(restored.ships[2].receivedIntel.survey.mobile.originals, straight.ships[2].receivedIntel.survey.mobile.originals);
  assert.equal(associationOf(a).flat().length, 6);
  assert.equal(a.mobile.tracks.length, 1);
});

test("receiver survey reuse matches a cold estimator through expiry, addition, split and merge", () => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  w.ships = w.ships.filter(ship => ship.side === "a").slice(0, 2);
  const [a, b] = w.ships;
  for (const s of [a, b]) Object.assign(s, { layer: 0, x: 1000000, y: 1000000 });
  Fleet.settleBubbles(w);
  let sequence = 0;
  const receive = (world, index, rays) => rays.forEach(data => Fleet.receive(world, world.ships[index],
    { id: `beacon-${++sequence}`, kind: "beacon", originId: data.observerId,
      observedAt: data.receivedAt, sentAt: data.receivedAt, data }));
  const cohort = t => consensusObservers.slice(0, 4).map(o => mobileRay(o, "A", t));
  const anchored = t => ({ ...mobileRay("o1", "A", t), anchored: true });
  w.time = 150;
  receive(w, 0, [100, 115, 130, 145].flatMap(cohort));
  Fleet.surveyBubbles(w, S);
  const initial = a.receivedIntel.survey.mobile.tracks[0].fix;
  assert.equal(initial.observations, 16, "exercise the consensus refit, not only a triple");
  let cold = S.clone(w);
  const compare = (at, index, rays, bOffset) => {
    const first = sequence;
    cold = S.clone(cold); // A cold restore has no fit or membership memo.
    for (const turn of [w, cold]) {
      sequence = first; turn.time = at;
      if (bOffset !== undefined) turn.ships[1].x = turn.ships[0].x + bOffset;
      Fleet.settleBubbles(turn);
      receive(turn, index, rays);
      Fleet.surveyBubbles(turn, S);
    }
    for (const [i, hull] of w.ships.entries()) assert.deepEqual(Fleet.snapshot(hull).survey, Fleet.snapshot(cold.ships[i]).survey);
  };
  compare(151, 0, [anchored(151)]);
  assert.deepEqual(a.receivedIntel.survey.mobile.tracks[0].fix, initial);
  compare(1900, 0, [anchored(1900)]);
  assert.equal(a.receivedIntel.survey.mobile.tracks[0].fix.observations, 12);
  assert.ok(a.receivedIntel.bearings.every(r => r.receivedAt > 100), "expiry is exclusive at 1800 seconds");
  assert.equal(a.receivedIntel.seen["beacon-1"], true, "late relay dedup survives raw expiry");
  compare(1901, 1, cohort(160), 200000);
  assert.notEqual(a.receivedIntel.survey.mobile, b.receivedIntel.survey.mobile);
  assert.equal(a.receivedIntel.survey.mobile.tracks[0].fix.epoch, 145);
  assert.equal(b.receivedIntel.survey.mobile.tracks[0].fix.epoch, 160);
  compare(1902, 0, [], 0);
  assert.equal(a.receivedIntel.survey.mobile, b.receivedIntel.survey.mobile);
  assert.equal(a.receivedIntel.survey.mobile.tracks[0].fix.epoch, 160);
  w.time = 3702;
  Fleet.surveyBubbles(w, S);
  assert.equal(a.receivedIntel.bearings.length, 0, "prune without waiting for another delivery");
  assert.equal(Fleet.receive(w, a, { id: "beacon-1", kind: "beacon", data: cohort(100)[0] }), false);
});
