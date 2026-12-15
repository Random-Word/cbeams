"use strict";
const { findMapObject } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), Tools = require("../order-tool-registry.cjs");
const { createGameServer } = require("../game-server.cjs");
const MissionLedger = require("../mission-ledger.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
const { continueUnchanged } = require("./helpers/ship-orders.cjs");
const { launch } = require("./helpers/browser.cjs");

let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const scoutBattery = kind => ["multi", "standing-sync", "conditional-sync"].includes(kind);
const fixedSupport = kind => kind?.startsWith("fixed");
const sensorShieldLink = { strategy: "sync-open", syncSystem: "sensor", syncGroupId: "sensor-all" };
const terminalAuto = "active-at-arrival";

async function fixture(t, { positionSigma = 1, ranged = true, standingTasks = false, relay = false, picketSource = false,
  terrainOffsetKm, pairedExitBlock, rimeApproach, timeLimit, laserOpposition, cloak = [], acquisition, onAdvance,
  missileCount = 2, missileSensors = [], missileDrives = [], retainCapture = false, captainStrategy, separateFirst = false,
  ambiguousDesignation = false, measurementEpoch, missileDriveLosses = [], passiveSupport = false, previewMotion, installedCue,
  missileStandoffKm = 1180, producerEvidence, crossFixSuspect = false, suspect = false, extraReserve = false,
  carriedRelic = false } = {}) {
  const dir = await fs.mkdtemp(".test-strike-workflow-");
  const budget = missileCount > 2 ? Math.max(75, 5 * Math.ceil((3 * missileCount + 2 * missileSensors.length + 3) / 5)) : 35;
  const calls = { slots: [], validation: 0 };
  const model = { ...S, solveStrikeAsync(w, side, plan, slot, signal) {
    calls.slots.push(plan.arriveAt);
    return S.solveStrikeAsync(w, side, plan, slot, signal);
  }, validateCommandsAsync(...args) {
    calls.validation++;
    return S.validateCommandsAsync(...args);
  }, advance(w, ...args) {
    onAdvance?.(w);
    return S.advance(w, ...args);
  }, deploy(w, ...args) {
    S.deploy(w, ...args);
    if (w.phase !== "planning") return;
    if (timeLimit !== undefined) w.rules = { ...w.rules, timeLimit };
    const own = w.ships.filter(s => s.side === "a");
    const [one, two, ...wing] = own.slice(0, missileCount), others = own.slice(missileCount);
    if (carriedRelic) {
      const carrier = others.find(ship => ship.inventory.some(m => m.type === "capture"));
      const moduleId = carrier.inventory.find(m => m.type === "capture").id;
      Object.assign(w.relics?.[0] ?? w.relic, { kind: "carried", moduleId, carrierId: carrier.id });
    }
    for (const [i, ship] of own.slice(0, missileCount).entries())
      for (const drive of ship.inventory.filter(m => m.type === "drive").slice(0, missileDriveLosses[i] ?? 0)) drive.hp = 0;
    const body = w.bodies.find(b => b.id === "planet-4-moon-1"), q = S.bodyPose(w.bodies, body.id, 0);
    const x = q.x + (rimeApproach === "inbound" ? 1100 : rimeApproach ? 250 : terrainOffsetKm === undefined ? body.radius + 5000 : 15);
    const y = q.y + (terrainOffsetKm ?? 0);
    for (const [i, ship] of own.slice(0, Math.min(2, missileCount)).entries())
      Object.assign(ship, { x, y: y + (i ? -missileStandoffKm : missileStandoffKm), vx: q.vx, vy: q.vy + (i ? 10 : -10) });
    if (pairedExitBlock) Object.assign(two, { x: one.x + 20, y: one.y, vy: one.vy });
    if (rimeApproach) {
      Object.assign(one, rimeApproach === "inbound" ? { x: q.x + 175, y, vx: q.vx - 8, vy: q.vy } :
        { x: x - 900, y: y + 400, vx: q.vx + 8, vy: q.vy - 3 });
      Object.assign(two, { x: x + 250, y: y + 1180, vx: q.vx, vy: q.vy - 10 });
    }
    for (const [i, ship] of wing.entries())
      Object.assign(ship, { x: two.x + (i + 1) * 3, y: two.y, vx: two.vx, vy: two.vy });
    if (separateFirst) Object.assign(one, { x: x - 240000, layerSegment: (one.layerSegment ?? 0) + 1 });
    const sensor = others.find(ship => ship.inventory.some(m => m.type === "sensor" && m.hp > 0));
    if (relay || picketSource || acquisition) {
      assert.ok(sensor);
      Object.assign(sensor, { x: x + (acquisition === "foreign" ? 240000 : 12000), y: q.y + 3000, vx: q.vx, vy: q.vy });
    }
    if (acquisition === "foreign") for (const ship of others) {
      if (ship !== sensor) Object.assign(ship, { x, y, vx: q.vx, vy: q.vy });
      ship.layerSegment = (ship.layerSegment ?? 0) + 1;
    }
    if (acquisition === "group") {
      sensor.systems.sensor.groups = [{ ...sensor.systems.sensor, id: "wide-search", name: "Wide search",
        moduleIds: sensor.inventory.filter(m => m.type === "sensor").map(m => m.id) }];
    }
    if (acquisition === "schedule") sensor.systems.sensor.schedule = { period: 10, duty: .5, phase: 0 };
    if (acquisition === "captain") sensor.captain.program.authority.systems = ["sensor"];
    if (fixedSupport(acquisition)) {
      sensor.systems.sensor.heading = acquisition === "fixed-miss" ? 0 : Math.atan2(y - sensor.y, x - sensor.x);
      if (acquisition === "fixed") delete sensor.systems.sensor.targetId;
      if (acquisition === "fixed-captain") sensor.captain.program.authority.systems = ["sensor"];
    }
    if (acquisition === "conditional-sync") {
      const shield = sensor.inventory.find(m => m.type === "shield");
      const { compile } = require("../captain-orders.js");
      require("../captain-model.js").assign(sensor, compile({
        authority: { flightModes: [], systems: [], moduleMissions: true, moduleSystems: ["shield"] }, responses: [
        { id: "sync-on-damage", when: "damage", minHpLoss: 1, description: "Synchronize with the sensor group.",
          orders: { moduleMissions: { [shield.id]: sensorShieldLink } } },
      ] }, sensor));
    }
    if (laserOpposition === "unavailable") for (const ship of others)
      Object.assign(ship, { x: x + 240000, y, vx: q.vx, vy: q.vy, layerSegment: (ship.layerSegment ?? 0) + 1 });
    if (standingTasks) for (const ship of others)
      ship.flight = { mode: "burn", power: .1, heading: 0, duration: 120, startedAt: 0 };
    const observer = picketSource || acquisition && !(acquisition === "foreign" && ranged) ? sensor : one;
    if (producerEvidence === "different-picture") Object.assign(sensor,
      { x: x + 240000, layerSegment: (sensor.layerSegment ?? 0) + 1 });
    const trackId = producerEvidence ? `contact-${sensor.id}-1` : "fixture-track";
    const observationId = 2 * 2 ** 32 + 1;
    const assigned = fixedSupport(acquisition) ? sensor.inventory.filter(m => m.type === "sensor").map(m => m.id) : null;
    const previewVy = previewMotion ? one.vy + previewMotion.relativeVy : null;
    deliverContact(w, { id: trackId, ownerId: observer.id, kind: ranged ? "track" : "bearing",
      layer: 0, x, y, vx: q.vx, vy: q.vy, bearing: 0,
      epoch: 0, measurementEpoch: measurementEpoch ?? (acquisition === "stale" ? -31 : -2), stateEpoch: 0, deliveredAt: 0,
      ...(previewMotion ? { x: x + previewMotion.missKm - one.vx, y: y - previewVy,
        vx: one.vx, vy: previewVy, epoch: -1, stateEpoch: -1 } : {}),
      ...(acquisition ? { bearingSigma: .01 } : {}), positionSigma, velocitySigma: .1, observations: 4,
      ...(picketSource ? { receivedAt: -.5 } : {}),
      ...(suspect ? { suspect: true } : {}),
      ...(crossFixSuspect ? { crossFix: { suspect: true } } : {}),
      ...(ranged && acquisition === "multi" ? { sourceId: one.id, measurement: { originReceiverId: one.id, epoch: -2 } } :
        ranged && acquisition === "available" ? { sourceId: observer.id } : {}),
      ...(assigned ? { observationId: "support-scan", sensorModuleIds: assigned, measurement: {
        observationId: "support-scan", originReceiverId: sensor.id, epoch: -2,
        ...(acquisition === "fixed-no-assignment" ? {} : { sensorModuleIds: assigned }),
      } } : {}),
      ...(producerEvidence ? { sourceId: sensor.id, observationId,
        ...(producerEvidence === "hint-only" ? {} : { measurement: { observationId, originReceiverId: sensor.id, epoch: -2 } }),
      } : {}),
      origin: { observerId: producerEvidence ? sensor.id : observer.id, trackId } });
    if (producerEvidence === "stronger-independent") deliverContact(w, { id: "independent-track", ownerId: one.id,
      kind: "track", layer: 0, x: x + 150, y, vx: q.vx, vy: q.vy, epoch: 0,
      deliveredAt: 0, measurementEpoch: -2, positionSigma: positionSigma / 2, velocitySigma: .1 });
    if (installedCue) {
      const receiver = own[missileCount - 1];
      assert.ok(receiver.inventory.some(m => m.type === "sensor" && m.hp > 0));
      Object.assign(receiver.systems.sensor, { mode: "track", targetId: installedCue, width: Math.PI / 4, active: true });
      receiver.systemOwners = { ...receiver.systemOwners,
        sensor: { targetId: { kind: "commander", at: w.time } } };
      if (installedCue === "fixture-bearing")
        deliverContact(w, { id: installedCue, ownerId: receiver.id, kind: "bearing", layer: 0,
          bearing: 0, bearingSigma: .01, measurementEpoch: -5, epoch: 0, deliveredAt: -.5, sourceId: observer.id });
    }
    if (ambiguousDesignation) observer.receivedIntel.contactAliases["fixture-track"] = null;
    if (separateFirst)
      deliverContact(w, { id: "isolated-track", ownerId: one.id, kind: "track", layer: 0,
        x, y, vx: q.vx, vy: q.vy, epoch: 0, measurementEpoch: -7, deliveredAt: 0, positionSigma, velocitySigma: .1,
        origin: { observerId: observer.id, trackId: "fixture-track" } });
    if (acquisition === "foreign" && ranged)
      deliverContact(w, { id: "foreign-refresh-track", ownerId: sensor.id, kind: "track", layer: 0,
        x, y, vx: q.vx, vy: q.vy, epoch: 0, measurementEpoch: -1, deliveredAt: 0, positionSigma: .1, velocitySigma: .1 });
    const laser = (id, ownerId, dy, fields = {}) => deliverContact(w, {
      id, ownerId, kind: "track", layer: 0, x, y: y + dy, vx: q.vx, vy: q.vy, bearing: 0,
      epoch: 0, stateEpoch: 0, measurementEpoch: -3, deliveredAt: 0, positionSigma: 1, velocitySigma: .1,
      bands: { laser: { state: "present", epoch: -3 } }, ...fields,
    });
    if (laserOpposition === "between-gate-and-arm") laser("opposition", one.id, -1860);
    if (laserOpposition === "incomplete-at-start") {
      laser("opposition", one.id, 0);
      laser("unranged-opposition", one.id, 0, { kind: "bearing", x: undefined, y: undefined });
    }
    if (laserOpposition === "after-arm") laser("late-opposition", one.id, -14000, { vy: q.vy + 50 });
    if (laserOpposition === "unavailable") {
      laser("remote-only", sensor.id, 0);
      laser("future-delivery", one.id, 0, { deliveredAt: 1, positionSigma: 60 });
      laser("bearing-only", one.id, 0, { kind: "bearing" });
      laser("suspect-prior", one.id, 0, { suspect: true, positionSigma: 60 });
    }
  } };
  const server = createGameServer({ logDir: dir, systemModel: model, liveReplay: false, captainStrategy });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await server.shutdown(); await fs.rm(dir, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const send = async (endpoint, body, headers = {}) => {
    const response = await fetch(`${url}/api/system/${endpoint}`, body === undefined ? { headers } :
      { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    const value = await response.json();
    if (!response.ok) throw Object.assign(new Error(value.error), value);
    return value;
  };
  const html = await (await fetch(`${url}/system.html`)).text();
  const { token } = JSON.parse(html.match(/window\.CBEAMS_BUILD=(\{[^<]+\});<\/script>/)[1]);
  const match = await send("matches", { seed: 1573, scenario: "skirmish-v3", rulesVersion: 21, budget,
    controllers: { a: "external", b: "external" } }, { "x-cbeams-token": token });
  const forSide = side => (action = "", body) => send(`matches/${match.matchId}${action ? `/${action}` : ""}`,
    body, { authorization: `Bearer ${match.players[side].token}` });
  const api = forSide("a"), other = forSide("b");
  await other("deploy", { plan: (await other()).plan });
  const { plan } = await api(), [one, two, ballast] = plan.ships;
  const cost = ship => Object.entries(ship.modules).reduce((sum, [type, count]) => sum + S.COSTS[type] * count, 0);
  const ballastCost = cost(ballast);
  if (acquisition) {
    ballast.modules.sensor = fixedSupport(acquisition) ? 6 : scoutBattery(acquisition) ? 2 : 1;
    if (acquisition.endsWith("-sync")) ballast.modules.shield = 1;
    ballast.modules.drive += ballastCost - cost(ballast);
    ballast.systems.sensor = { ...ballast.systems.sensor, mode: "auto", heading: 0, active: true, width: 2 * Math.PI };
    if (fixedSupport(acquisition)) Object.assign(ballast.systems.sensor, { mode: "fixed", width: .7, focusWidth: .7 });
    if (acquisition === "multi" && !ranged) Object.assign(ballast.systems.sensor, { heading: .41, policy: "coverage", focusWidth: .73 });
    if (acquisition === "standing-sync") Object.assign(ballast.systems.shield, sensorShieldLink);
    for (const ship of plan.ships.slice(3)) {
      ship.modules.drive += (ship.modules.sensor || 0) * S.COSTS.sensor;
      delete ship.modules.sensor;
    }
  }
  const dart = (ship, i) => {
    const fitted = cloak.includes(i);
    const onboard = missileSensors.includes(i);
    const missileSensor = onboard || fitted || scoutBattery(acquisition) && i === 0;
    return { ...ship, name: `Dart ${i + 1}`,
      modules: { drive: missileDrives[i] ?? 2, warhead: 1, ...(missileSensor ? { sensor: 1 } : {}), ...(fitted ? { deceiver: 1 } : {}) },
      systems: { launch: ship.systems.launch, ...(missileSensor ? {
        sensor: fitted ? ship.systems.sensor :
          { ...ship.systems.sensor, mode: onboard ? "fixed" : "auto", active: !onboard, width: 2 * Math.PI },
      } : {}), ...(fitted ? { deceiver: { ...ship.systems.deceiver, width: .7 } } : {}) } };
  };
  if (missileCount > 2) {
    plan.ships = Array.from({ length: missileCount }, (_, i) =>
      dart({ ...one, id: `a-dart-${String(i + 1).padStart(35, "0")}`, offset: i * 10 }, i));
    const drive = budget - plan.ships.reduce((sum, ship) => sum + cost(ship), 0) - S.COSTS.sensor;
    plan.ships.push({ ...ballast, arrivalGroup: one.arrivalGroup, offset: missileCount * 10, modules: { drive, sensor: 1 } });
    if (plan.arrivalGroups) plan.arrivalGroups = plan.arrivalGroups.filter(group => group.id === one.arrivalGroup);
  } else {
    for (const [i, ship] of [one, two].slice(0, missileCount).entries()) {
      ballast.modules.drive += cost(ship);
      Object.assign(ship, dart(ship, i));
      ballast.modules.drive -= cost(ship);
    }
    if (retainCapture && !ballast.modules.capture) {
      ballast.modules.capture = 1;
      ballast.modules.drive -= S.COSTS.capture;
    }
  }
  if (passiveSupport) for (const ship of plan.ships.slice(missileCount))
    if (ship.systems.sensor) ship.systems.sensor.active = false;
  if (extraReserve) {
    ballast.modules.drive--;
    plan.ships.push({ ...ballast, id: "a-extra-reserve", name: "Spare", offset: ballast.offset + 10,
      modules: { drive: 1 }, systems: { launch: ballast.systems.launch } });
  }
  const before = await api("deploy", { plan });
  const track = before.contacts.find(c => producerEvidence ? c.id === `contact-${ballast.id}-1` : c.id === "fixture-track");
  const target = { kind: "delivered-track", sourceHullId: track.ownerId, contactId: track.id };
  const request = { kind: "missile-strike", shipIds: plan.ships.slice(0, missileCount).map(ship => ship.id), target,
    arriveAt: 100, toleranceSeconds: 10 };
  return { api, other, before, request, ballast, dir, url, calls, player: { ...match.players.a, matchId: match.matchId, url } };
}

test("default v21 commander prompt offers a single whole-strike cue without calling get_rules", { timeout: 60000 }, async t => {
  for (const ranged of [true, false]) await t.test(ranged ? "wide ranged track" : "bearing only", async t => {
    const { api, before, request, dir, player, calls } = await fixture(t, { positionSigma: 43.6, ranged,
      ...(ranged ? { laserOpposition: "unavailable", timeLimit: 121, standingTasks: true } : { missileSensors: [0] }) });
    const Player = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
    let finished = false;
    const patternCalls = [];
    const runtime = Player.playerRuntime(controller, { async request(url, options) {
      if (!url.endsWith("/pattern")) return fetch(url, options);
      const body = JSON.parse(options.body);
      patternCalls.push(body);
      const response = await fetch(url, options);
      if (!ranged || !response.ok || body.request.kind !== "missile-strike") return response;
      const result = await response.json();
      // The real clipped route samples entry even at its last epoch. Exercise a gate-only projection
      // without changing the stageable route or its server-side binding.
      delete result.slots[1].terminalForecast;
      delete result.slots[1].defensiveExposure;
      return Response.json(result);
    }, provider: { async run({ prompt, tools, readTools }) {
      const { decisionBrief, snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const cue = decisionBrief.missileStrike;
      assert.ok(cue, JSON.stringify(decisionBrief));
      const invoke = (call, patch) => tools[call.tool].call({ ...call.arguments, ...patch });
      if (!ranged) {
        assert.equal(cue.status, "needs-fresh-receiver-local-range");
        assert.equal(cue.preview, undefined);
        const id = request.shipIds[0];
        assert.deepEqual(cue.next, { tool: "inspect", arguments: { snapshotId, kind: "ship", facet: "missile-designation", id } });
        const { data } = await invoke(cue.next);
        assert.equal(data.rangeKind, "bearing-only");
        assert.equal(data.evidenceAgeSeconds, 2);
        assert.equal(data.preview, undefined);
        assert.deepEqual(data.sensorCues, []);
        await assert.rejects(tools.preview_pattern.call({ snapshotId, ...request, continueUnassigned: true }),
          error => error.issues?.[0]?.code === "STRIKE_TRACK");
        await tools.orders.call({ snapshotId, stage: true, changes: [{ hulls: [id], actions: [
          { action: "sensor", settings: { mode: "track", targetId: data.contactId, active: true, width: Math.PI / 4 } },
        ] }] });
        assert.deepEqual((await invoke(cue.next)).data.sensorCues, [], "a draft cue is not installed");
      } else {
        assert.equal(cue.status, "approach-only-wide-or-unknown-track");
        assert.equal(cue.rangeKind, "ranged-track");
        assert.equal(cue.evidenceAgeSeconds, 2);
        assert.equal(cue.positionSigmaKm, 43.6);
        assert.match(cue.review, /Keep surface avoidance/);
        assert.deepEqual(cue.preview.arguments.shipIds, request.shipIds);
        assert.deepEqual(cue.preview.arguments.target, request.target);
        assert.equal(cue.preview.arguments.snapshotId, snapshotId);
        assert.equal(cue.preview.arguments.continueUnassigned, true);
        assert.ok(!Object.hasOwn(cue.preview.arguments, "draftId"));
        let repair;
        await assert.rejects(invoke(cue.preview, { draftId: "absent-draft" }), error => {
          assert.equal(error.issues[0].code, "NO_CURRENT_DRAFT");
          repair = error.correctiveCall;
          return true;
        });
        assert.deepEqual(repair, cue.openDraft);
        const arrivalOffsetSeconds = 1;
        const review = await invoke(cue.preview, { overrides: [{ shipId: request.shipIds[1], arrivalOffsetSeconds }] });
        assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
        assert.ok(!(await require("../durable-store.cjs").readJSON(path.join(controller, "state.json"))).draft);
        assert.deepEqual(review.slots.map(row => row.shipId), request.shipIds);
        assert.ok(review.slots.every(row => row.localEvidence.status === "qualified"));
        assert.ok(before.contacts.some(c => c.id === "remote-only" && !request.shipIds.includes(c.ownerId)));
        const [sampled, gateOnly] = review.slots;
        assert.ok(gateOnly.gate && !gateOnly.terminalForecast);
        const { terminalForecast, defensiveExposure } = sampled;
        assert.equal(terminalForecast.armedAt, undefined);
        const { armingGate, latch, cvPass, fallback } = terminalForecast.qualification;
        assert.ok(armingGate.firstSample.rangeKm > armingGate.rangeLimitKm);
        assert.equal(latch.status, "not-observed-through-preview");
        assert.equal(latch.at, null);
        assert.equal(cvPass.status, "sigma-exceeds-effect-radius", "a CV pass can be forecast before the latch");
        assert.deepEqual(fallback, { status: "no-observed-cause" }, "the clipped preview did not reach a fallback");
        assert.equal(defensiveExposure.horizon, "terminal");
        assert.equal(defensiveExposure.through, terminalForecast.startedAt);
        assert.equal(defensiveExposure.status, "unknown-no-ranged-laser");
        assert.equal(defensiveExposure.firstExposureAt, null);
        assert.equal(defensiveExposure.firstPossibleExposureAt, null);
        assert.equal(defensiveExposure.unassessedSeconds, defensiveExposure.through - before.time);
        const checkpoint = review.decisionReview;
        for (const [index, row] of checkpoint.hulls.entries()) {
          assert.equal(row.latch, index === 0 ? "not-observed-through-preview" : "not-assessed");
          assert.equal(row.latchAt, undefined);
          assert.equal(row.laser, index === 0 ? "unknown-no-ranged-laser" : "not-assessed");
          assert.equal(row.laserVsTerminal, "unknown");
          assert.equal(row.fallbackAt, undefined);
          assert.equal(row.fallbackSurface.status, "not-assessed");
          assert.equal(row.offsetSeconds, index * arrivalOffsetSeconds);
        }
        const others = before.own.filter(s => s.editable && !request.shipIds.includes(s.id)).map(s => s.id);
        assert.deepEqual(review.continuedShipIds, others);
        assert.deepEqual(review.awaitingOrders, []);
        assert.ok(review.stageable, JSON.stringify(review));
        assert.deepEqual(checkpoint.preTerminalLaser, { affectedSlots: 0,
          review: "Laser proxy: 2 not fully assessed. Not clearance." });
        assert.deepEqual(review.timeChoice.triedAt, [cue.preview.arguments.arriveAt]);
        assert.equal(review.timeChoice.requestedSlots, undefined);
        assert.deepEqual(checkpoint.schedule, { gateAt: review.arriveAt, toleranceSeconds: review.toleranceSeconds });
        assert.deepEqual(checkpoint.hulls.map(row => row.terminalAt), [terminalForecast.startedAt, undefined]);
        assert.equal(review.target.age, 2);
        assert.equal(review.friendlyClearance, "not-forecast");
        assert.deepEqual(review.next, { tool: "stage_pattern", arguments: { snapshotId, kind: "strike", proposalId: review.proposalId } });
        assert.deepEqual(tools.preview_pattern.summary(review).next, review.next);
        const { summary, resultBytes } = tools.preview_pattern;
        const store = new (require("../officer-context.cjs").ResultStore)();
        const padded = { ...review, padding: "x".repeat(resultBytes) };
        const compactPreview = store.publish(padded, resultBytes, summary(padded, resultBytes));
        assert.ok(compactPreview.compacted);
        assert.deepEqual(compactPreview.decisionReview, checkpoint);
        assert.deepEqual(compactPreview.next, review.next);
        const staged = await invoke(compactPreview.next);
        assert.deepEqual(staged.strikeReview.decisionCheckpoint, checkpoint);
        const { draftId, hash } = staged, base = { draftId, snapshotId };
        assert.equal(staged.revision, 1);
        assert.equal(staged.validationRequired, true);
        assert.deepEqual(staged.forecast.continuedShipIds, others);
        assert.deepEqual(staged.next, { tool: "validate_draft", arguments: base });
        assert.deepEqual(staged.strikeReview.seal, { tool: "seal_draft", arguments: { ...base, hash, validate: true } });
        assert.equal(checkpoint.support.status, "unavailable", "inspection is not a sensor task");
        const compact = tools.stage_pattern.summary(staged);
        assert.deepEqual(compact.next, staged.next);
        assert.deepEqual(compact.strikeReview, staged.strikeReview);
        assert.ok(Buffer.byteLength(JSON.stringify(compact)) <= 4096);
        assert.match(readTools().seal_draft.description, /briefAll.*unrelated holds preserve/);
        const [{ request: previewed, ...previewBase }, { request: stagedRequest, ...stageBase }] = patternCalls;
        assert.equal(previewed.kind, "missile-strike");
        assert.deepEqual(stagedRequest, { kind: "stage-strike", proposalId: review.proposalId });
        assert.deepEqual(stageBase, previewBase, "stage checks the exact synthetic base, not another forecast");
        assert.notEqual(draftId, previewBase.draftId);
        assert.deepEqual(previewBase.command, { duration: repair.arguments.changes[0].actions[0].duration, groups: [] });
        assert.equal((await api()).submitted, false);
        await assert.rejects(tools.seal_draft.call(base), error => error.issues?.[0]?.code === "DRAFT_NOT_VALIDATED");
        const readInput = () => tools.read_draft.call({ draftId, facet: "input" });
        const stagedInput = await readInput();
        const { patternStrike, ...command } = stagedInput.input.command;
        assert.ok(patternStrike);
        assert.deepEqual(command, { ...previewBase.command, continue: others });
        const validated = await invoke(staged.next);
        assert.equal(validated.valid, true);
        assert.deepEqual(validated.strikeReview.decisionCheckpoint, checkpoint);
        assert.deepEqual((await tools.read_draft.call({ draftId })).strikeReview.decisionCheckpoint, checkpoint);
        assert.equal((await api()).submitted, false);
        const notes = { hypotheses: [{ claim: "The contact may be holding near the objective." }] };
        await assert.rejects(invoke(staged.strikeReview.seal), error => error.issues?.[0]?.code === "FIRST_SEAL_HYPOTHESES");
        const held = await invoke(staged.strikeReview.seal, { ...notes, briefingDeferral: "No conversation provider configured.",
          hold: [{ shipIds: [others[0]], purpose: "test reserve" }] });
        assert.equal(held.accepted, true);
        assert.ok((await api()).ownPending.hold.includes(others[0]));
        assert.deepEqual(calls.slots, [cue.preview.arguments.arriveAt, cue.preview.arguments.arriveAt],
          "each slot solves once through stage, validation and seal");
        assert.equal(patternCalls.length, 2);
      }
      finished = true;
      return { metadata: { sessionId: "scripted-planning-cue" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
    assert.equal((await api()).submitted, ranged);
  });
});

test("v21 opening cue stages one close ordinary strike only on explicit request", { timeout: 60000 }, async t => {
  const { api, before, request, dir, player, calls } = await fixture(t,
    { missileCount: 1, missileStandoffKm: 230, positionSigma: .256, measurementEpoch: -.4 });
  const { initialize, playerRuntime } = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  const [id] = request.shipIds, contactId = "fixture-track", horizon = 60, posts = [];
  let base, staged, finished = false, clockOffset = 0;
  const runtime = playerRuntime(controller, { now: () => Date.now() + clockOffset,
    async request(url, options) {
      if (options?.method === "POST") posts.push(new URL(url).pathname.split("/").at(-1));
      return fetch(url, options);
    }, provider: { async run({ prompt, tools }) {
      const { decisionBrief, snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const { directDraft, preview, openDraft, evidenceAgeSeconds } = decisionBrief.missileStrike || {};
      const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
      assert.deepEqual(posts, staged ? ["preview"] : []);
      if (staged) {
        assert.equal(directDraft, undefined, "a staged strike is an existing hull edit");
        finished = true;
      } else {
        assert.equal(evidenceAgeSeconds, .4);
        assert.equal(preview.tool, "preview_pattern");
        assert.deepEqual(preview.arguments.shipIds, [id]);
        const changes = [{ hulls: [id], actions: [
          { action: "strike", contactId: `receiver:${JSON.stringify([id, contactId])}`, horizon },
        ] }];
        assert.deepEqual(directDraft.stage, { tool: "orders", arguments: { snapshotId, stage: true,
          ...(base ? { draftId: base.draftId } : {}), draftHash: base?.hash ?? null, changes } });
        require("../closed-tool-schema.cjs").validate(directDraft.stage.arguments, tools.orders.inputSchema);
        assert.ok(Buffer.byteLength(JSON.stringify(directDraft)) < 1024);
        assert.match(directDraft.review, /stages only.*preview_draft.*validate.*seal/i);
        if (!base) {
          assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
          base = await invoke(openDraft);
          await assert.rejects(invoke(directDraft.stage), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
        } else {
          staged = await invoke(directDraft.stage);
          const { draftId } = staged;
          assert.equal(draftId, base.draftId);
          assert.equal(staged.valid, false);
          assert.deepEqual((await tools.read_draft.call({ draftId, facet: "input" })).input.command.groups,
            [{ shipIds: [id], flight: { mode: "strike", contactId, horizon } }]);
          assert.deepEqual(posts, [], "stage:true is local draft editing, not a game POST");
          const reviewed = await tools.preview_draft.call({ snapshotId, draftId, shipId: id, horizon });
          assert.ok(reviewed.routes.find(row => row.shipId === id)?.terminal, JSON.stringify(reviewed));
        }
      }
      return { metadata: { sessionId: "scripted-direct-strike" } };
    } } });
  try {
    for (const progressed of [() => base, () => staged, () => finished]) {
      const state = await runtime.step();
      assert.ok(progressed(), JSON.stringify(state.lastError));
      clockOffset = Math.max(clockOffset, state.nextAttemptAt - Date.now()) + 1;
    }
  } finally { await runtime.close(); }
  assert.deepEqual(posts, ["preview"]);
  assert.deepEqual(calls, { slots: [], validation: 0 });
  const after = await api();
  assert.equal(after.submitted, false);
  assert.deepEqual(after.own.find(s => s.id === id).flight, before.own.find(s => s.id === id).flight);
});

test("v21 direct strike shortcut omits unsupported missile openings", { timeout: 60000 }, async t => {
  for (const [scenario, changes, timed] of [
    ["wide", { positionSigma: 43.6 }, true],
    ["exactly ten blast radii", { positionSigma: 120 }, true],
    ["over ten blast radii", { positionSigma: 120.01 }, false],
    ["bearing-only", { ranged: false }, false],
    ["suspect track", { suspect: true }, false],
    ["suspect cross-fix", { crossFixSuspect: true }, false],
    ["aging", { measurementEpoch: -30 }, true],
    ["different picture", { acquisition: "foreign", ambiguousDesignation: true }, false],
    ["out of range", { missileStandoffKm: 2500 }, true],
    ["wing", { missileCount: 2 }, true],
  ]) await t.test(scenario, async t => {
    const { api, dir, player, request } = await fixture(t,
      { missileCount: 1, missileStandoffKm: 230, positionSigma: .256, measurementEpoch: -.4, ...changes });
    const { initialize, playerRuntime } = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
    let finished = false;
    const runtime = playerRuntime(controller, { provider: { async run({ prompt, tools }) {
      const { decisionBrief, snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const cue = decisionBrief.missileStrike;
      assert.ok(cue);
      assert.equal(cue.directDraft, undefined);
      assert.equal(!!cue.preview, timed);
      const suspect = changes.suspect || changes.crossFixSuspect;
      if (suspect || changes.positionSigma > 120) {
        assert.equal(cue.status, suspect ? "suspect-contact-reacquire-first" : "wide-uncertainty-acquire-first");
        assert.match(cue.review, /relies on an escort or another sensor in the bubble refining the fix before terminal arming/);
        assert.match(cue.review, /point approach first/);
        if (!suspect) assert.ok(cue.positionSigmaKm > 120, "keep the displayed uncertainty on the correct side of the cutoff");
        assert.equal(cue.next.tool, "inspect");
        assert.equal(cue.next.arguments.facet, "acquisition");
        await tools.inspect.call(cue.next.arguments);
        const { data } = await tools.inspect.call({ snapshotId, kind: "ship", facet: "missile-designation", id: request.shipIds[0] });
        assert.equal(data.status, cue.status);
        assert.equal(data.preview, undefined);
        assert.equal(data.review, cue.review);
        assert.equal(data.acquisition.inspect.tool, "inspect");
      }
      if (suspect) {
        await assert.rejects(tools.preview_pattern.call({ snapshotId, ...request, continueUnassigned: true }),
          error => error.issues?.[0]?.code === "STRIKE_TRACK");
      }
      assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
      finished = true;
      return { metadata: { sessionId: "scripted-no-direct-strike" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
    assert.equal((await api()).submitted, false);
  });
});

test("quick strike previews one dart while an unassigned hull carries a relic", async t => {
  const { api, before, request, ballast } = await fixture(t, { retainCapture: true, carriedRelic: true });
  const [shipId] = request.shipIds;
  assert.equal(before.own.find(ship => ship.id === ballast.id).cargoCount, 1);
  const review = await api("pattern", { snapshotId: "cargo", draftId: "strike", draftRevision: 1, turn: before.turn,
    boundaryRevision: before.boundaryRevision, command: { duration: 60, groups: [] },
    request: { ...request, shipIds: [shipId], continueUnassigned: true } });
  assert.deepEqual(review.slots.map(slot => slot.shipId), [shipId]);
  assert.ok(Math.abs(review.slots[0].gate.at - request.arriveAt) < .01);
  assert.ok(review.continuedShipIds.includes(ballast.id));
  assert.equal((await api()).own.find(ship => ship.id === ballast.id).cargoCount, 1);
});

test("draftless quick strike rejects uncovered or superseded proposals and preserves a competing draft", { timeout: 60000 }, async t => {
  const { api, before, request, dir, player, calls } = await fixture(t);
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const patternCalls = [];
  const runtime = Player.playerRuntime(controller, { async request(url, options) {
    if (url.endsWith("/pattern")) patternCalls.push(JSON.parse(options.body).request.kind);
    return fetch(url, options);
  }, provider: { async run({ prompt, tools }) {
    const { decisionBrief, snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
    const preview = { ...request, snapshotId };
    const uncovered = await tools.preview_pattern.call(preview);
    const oldStage = { kind: "strike", snapshotId, proposalId: uncovered.proposalId };
    assert.equal(uncovered.stageable, true);
    assert.ok(uncovered.awaitingOrders.length);
    assert.deepEqual(uncovered.next, { tool: "stage_pattern", arguments: oldStage });
    assert.deepEqual(await tools.read_draft.call({}), { draft: null });

    const ready = await tools.preview_pattern.call({ ...preview, continueUnassigned: true });
    assert.ok(ready.stageable, JSON.stringify(ready));
    assert.notEqual(ready.proposalId, uncovered.proposalId);
    await assert.rejects(tools.stage_pattern.call(oldStage),
      error => error.issues?.[0]?.code === "STRIKE_STALE" && /Run preview_pattern/.test(error.recovery));
    await assert.rejects(tools.stage_pattern.call({ ...ready.next.arguments, snapshotId: "earlier-snapshot" }),
      error => error.issues?.[0]?.code === "DECISION_BOUNDARY_CHANGED");
    assert.deepEqual(await tools.read_draft.call({}), { draft: null });

    const opening = invoke(decisionBrief.missileStrike.openDraft);
    const competing = invoke(ready.next);
    const { draftId, hash, revision } = await opening;
    const correctiveCall = { tool: "read_draft", arguments: { draftId, facet: "input" } };
    const checkConflict = error => {
      assert.equal(error.issues?.[0]?.code, "DRAFT_HAS_EDITS");
      assert.deepEqual(error.issues[0].current, { draftId, snapshotId, hash, revision });
      assert.deepEqual(error.correctiveCall, correctiveCall);
      return true;
    };
    await assert.rejects(competing, checkConflict);
    await assert.rejects(tools.preview_pattern.call(preview), checkConflict);
    assert.deepEqual(await invoke(correctiveCall), { draftId, snapshotId, input: { phase: "orders", turn: before.turn,
      command: { duration: decisionBrief.missileStrike.openDraft.arguments.changes[0].actions[0].duration, groups: [] } } });
    assert.deepEqual(patternCalls, ["missile-strike", "missile-strike", "stage-strike"]);
    assert.deepEqual(calls.slots, [request.arriveAt, request.arriveAt], "coverage retry and stage do not rerun the solver");
    finished = true;
    return { metadata: { sessionId: "scripted-first-strike-refusals" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
  assert.equal((await api()).submitted, false);
});

test("draftless quick strike rejects a reply arriving after planning is sealed", { timeout: 60000 }, async t => {
  for (const closingRequest of ["missile-strike", "stage-strike"]) await t.test(closingRequest, async t => {
    const { api, before, request, dir, player } = await fixture(t);
    const Player = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
    let finished = false, sealError;
    const runtime = Player.playerRuntime(controller, { async request(url, options) {
      const response = await fetch(url, options);
      if (url.endsWith("/pattern") && JSON.parse(options.body).request.kind === closingRequest) {
        try {
          assert.ok(response.ok, "the server processed the request before sealing");
          await api("orders", { turn: before.turn, command: continueUnchanged(before, { duration: 60, groups: [] }) });
        } catch (error) { sealError = error; throw error; }
      }
      return response;
    }, provider: { async run({ prompt, tools }) {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const preview = tools.preview_pattern.call({ ...request, snapshotId, continueUnassigned: true });
      const pending = closingRequest === "missile-strike" ? preview : preview.then(({ next }) =>
        tools[next.tool].call(next.arguments));
      await assert.rejects(pending, error => {
        assert.ifError(sealError);
        return error.issues?.[0]?.code === "DECISION_BOUNDARY_CHANGED";
      });
      assert.deepEqual(await tools.read_draft.call({}), { draft: null });
      finished = true;
      return { metadata: { sessionId: "scripted-first-strike-sealed" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
      assert.ok(!state.draft);
    } finally { await runtime.close(); }
    assert.equal((await api()).submitted, true);
  });
});

function assertScoutCue(scout, moduleId, settings) {
  const [standing] = scout.effectiveSensors;
  const apertures = scout.inventory.filter(m => m.type === "sensor" && m.hp > 0).map(m => m.id);
  assert.equal(moduleId, apertures.sort()[0]);
  const { groups } = settings;
  assert.deepEqual(Object.keys(settings), ["groups"], "no whole-system settings are changed");
  assert.equal(groups.length, 2);
  const cue = groups.find(g => g.mode === "track");
  assert.deepEqual(cue.moduleIds, [moduleId]);
  assert.equal(cue.active, true);
  assert.equal(cue.targetId, "fixture-track");
  assert.equal(cue.width, Math.PI / 4);
  const other = groups.find(g => g !== cue);
  assert.deepEqual(Object.fromEntries(Object.keys(standing).map(key => [key, other[key]])), { ...standing,
    moduleIds: standing.moduleIds.filter(id => id !== moduleId) }, "retain the ordinary auto aperture on the remaining modules");
}

test("v21 commander can inspect or stage a local sensor cue without selecting a strike target", { timeout: 60000 }, async t => {
  for (const acquisition of ["available", "multi", "group", "stale", "foreign"]) await t.test(acquisition, async t => {
    const { api, before, request, ballast, dir, player } = await fixture(t, { ranged: false, acquisition });
    const scout = before.own.find(s => s.id === ballast.id);
    const canStage = ["available", "multi"].includes(acquisition);
    if (acquisition === "multi") {
      const Play = require("../play-state.js"), view = Play.commander(before);
      const missile = view.own.find(s => s.id === request.shipIds[0]);
      const fallback = Play.bearingAcquisition(view, view.own, s => s.id !== scout.id);
      assert.equal(fallback.shipId, missile.id);
      assert.equal(fallback.settings.mode, "track", "the missile has its own eligible single-sensor edit");
      const nominated = Play.bearingAcquisition(view, view.own, () => true);
      const reordered = [...view.own].reverse().map(s => ({ ...s, inventory: [...s.inventory].reverse() }));
      assert.equal(nominated.shipId, scout.id);
      assert.deepEqual(Play.bearingAcquisition(view, reordered, () => true), nominated);
    }
    const { initialize, playerRuntime } = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
    let finished = false, baseDraft, sensorDraft, clockOffset = 0;
    const runtime = playerRuntime(controller, { now: () => Date.now() + clockOffset, provider: { async run({ prompt, tools }) {
      const { decisionBrief, snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const cue = decisionBrief.missileStrike;
      assert.equal(cue.status, "needs-fresh-receiver-local-range");
      assert.equal(cue.preview, undefined);
      assert.equal(cue.next.arguments.id, request.shipIds[0]);
      assert.deepEqual(cue.next, cue.designation);
      const invoke = call => tools[call.tool].call(call.arguments);
      if (["available", "foreign"].includes(acquisition)) {
        const designation = await invoke(cue.next);
        assert.equal(designation.id, request.shipIds[0]);
        assert.equal(designation.data.receiverId, designation.id);
        assert.equal(designation.data.preview, undefined);
        assert.deepEqual(designation.data.sensorCues, [], "helper sensors are not onboard cues");
        assert.equal(designation.data.status, acquisition === "foreign" ? "no-evidence" : "bearing-only");
        assert.equal(designation.data.evidenceAgeSeconds, acquisition === "foreign" ? null : 2);
        assert.equal(designation.data.contactId, acquisition === "foreign" ? null : "fixture-track");
        if (acquisition === "available") assert.deepEqual(designation.data.acquisition, cue.acquisition);
        else assert.equal(designation.data.acquisition.inspect.arguments.shipId, designation.id);
      }
      if (acquisition === "stale" || acquisition === "foreign") {
        assert.equal(cue.acquisition, undefined);
        assert.ok(before.contacts.some(c => c.id === "fixture-track"), "the commander still received the report");
      } else {
        const { inspect, stage, review, moduleId } = cue.acquisition;
        assert.equal(inspect.arguments.shipId, ballast.id);
        assert.equal(inspect.arguments.id, "fixture-track");
        assert.equal(inspect.arguments.snapshotId, snapshotId);
        const aperture = (await invoke(inspect)).data[0];
        assert.equal(aperture.contactId, "fixture-track");
        assert.match(review, /emits.*recheck/i);
        if (sensorDraft) {
          assert.equal(stage, undefined, "an existing helper edit is left alone");
        } else if (canStage) {
          assert.equal(stage.arguments.snapshotId, snapshotId);
          assert.equal(stage.arguments.stage, true);
          if (!baseDraft) {
            assert.equal(stage.arguments.draftId, undefined);
            const { recipe: { openDraft } } = await tools.get_rules.call({ topic: "missile-strike" });
            baseDraft = await invoke(openDraft);
            await assert.rejects(invoke(stage), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
            return { metadata: { sessionId: "scripted-acquisition-cue" } };
          }
          assert.equal(stage.arguments.draftId, baseDraft.draftId);
          assert.equal(stage.arguments.draftHash, baseDraft.hash);
          sensorDraft = await invoke(stage);
          assert.equal(sensorDraft.valid, false);
          const read = () => tools.read_draft.call({ draftId: sensorDraft.draftId, facet: "input" });
          const draft = await read();
          const settings = stage.arguments.changes[0].actions[0].settings;
          assert.deepEqual(draft.input.command.groups, [{ shipIds: [ballast.id], systems: { sensor: settings } }]);
          if (acquisition === "multi") assertScoutCue(scout, moduleId, settings);
          else assert.deepEqual(settings, { mode: "track", targetId: "fixture-track", active: true, width: Math.PI / 4 });
          await assert.rejects(invoke(stage), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
          assert.deepEqual(await read(), draft);
          if (acquisition === "multi") {
            const binding = { snapshotId, draftId: sensorDraft.draftId };
            await tools.orders.call({ ...binding, stage: true, changes: [{ actions: [{ action: "continue" }],
              hulls: before.own.filter(s => s.editable && s.id !== scout.id).map(s => s.id) }] });
            const validated = await tools.validate_draft.call(binding);
            assert.equal(validated.valid, true, JSON.stringify(validated));
            assert.deepEqual((await read()).input.command.groups, draft.input.command.groups);
          }
          return { metadata: { sessionId: "scripted-acquisition-cue" } };
        } else {
          assert.equal(stage, undefined, "an explicit group is left alone");
          assert.equal(before.own.find(s => s.id === ballast.id).systems.sensor.groups[0].id, "wide-search");
        }
      }
      finished = true;
      return { metadata: { sessionId: "scripted-acquisition-cue" } };
    } } });
    try {
      if (canStage) {
        for (const staged of [() => baseDraft, () => sensorDraft]) {
          const step = await runtime.step();
          assert.ok(staged(), JSON.stringify(step.lastError));
          clockOffset = Math.max(clockOffset, step.nextAttemptAt - Date.now()) + 1;
        }
      }
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
    const after = await api();
    assert.equal(after.submitted, false);
    assert.deepEqual(after.own.find(s => s.id === ballast.id).effectiveSensors, scout.effectiveSensors);
  });
});

test("v21 opening timed preview prefers only the admitted producer of the same delivered estimate", { timeout: 60000 }, async t => {
  for (const producerEvidence of ["admitted", "hint-only", "different-picture", "stronger-independent"]) await t.test(producerEvidence, async t => {
    const { api, request, ballast, dir, player, calls } = await fixture(t, { producerEvidence,
      picketSource: producerEvidence !== "different-picture" });
    const { initialize, playerRuntime } = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await initialize({ dir: controller, playerFile, model: "scripted", experiment: false });
    let finished = false;
    const runtime = playerRuntime(controller, { provider: { async run({ prompt }) {
      const { decisionBrief } = JSON.parse(prompt.split("\n")[0]);
      const { preview, previewBinding } = decisionBrief.missileStrike;
      assert.match(previewBinding, /exact.*no receiver lookup required/);
      assert.deepEqual(preview.arguments.shipIds, request.shipIds);
      const target = producerEvidence === "admitted" ? { ...request.target, sourceHullId: ballast.id } :
        producerEvidence === "stronger-independent" ? { ...request.target, contactId: "independent-track" } : request.target;
      assert.deepEqual(preview.arguments.target, target);
      assert.deepEqual(calls, { slots: [], validation: 0 });
      finished = true;
      return { metadata: { sessionId: "scripted-strike-producer" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
    assert.equal((await api()).submitted, false);
  });
});

test("v21 missile timing preserves single-hull cues and suggests one later rated wing example", { timeout: 60000 }, async t => {
  for (const [name, relativeVy, missKm, wing, early, standoff, measurementEpoch = -2, wingLead] of [
    ["near closing", 25.5, 150, false, true],
    ["receding", -25.5, 150, false, false],
    ["distant pass", 25.5, 3000, false, false],
    ["coordinated wing already within rated boost", 25.5, 150, true, true],
    ["farther wing needs more lead", 10, 0, true, false, 3700, -2, 170],
    ["less distant wing needs less lead", 10, 0, true, false, 3350, -2, 160],
    ["later example would outlive the held range", 10, 0, true, false, 3700, -20],
  ]) await t.test(name, async t => {
    const { api, before, request, dir, player, calls } = await fixture(t, { previewMotion: { relativeVy, missKm },
      positionSigma: .256, missileDriveLosses: wing ? [] : [0, 2], missileStandoffKm: standoff, measurementEpoch });
    const { initialize, playerRuntime } = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
    let finished = false;
    const runtime = playerRuntime(controller, { provider: { async run({ prompt, tools }) {
      const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
      const cue = decisionBrief.missileStrike, [id] = request.shipIds;
      const { data } = await tools.inspect.call({ snapshotId, kind: "ship", facet: "missile-designation", id });
      for (const [hint, local, shipIds, late] of [[cue, !wing && early, wing ? request.shipIds : [id], wingLead], [data, early, [id]]]) {
        assert.equal(hint.rangeKind, "ranged-track");
        assert.equal(hint.evidenceAgeSeconds, -measurementEpoch);
        assert.deepEqual(hint.preview.arguments, { snapshotId, kind: request.kind, shipIds, target: request.target,
          arriveAt: before.time + (local ? 23 : late ?? 120), toleranceSeconds: 10, continueUnassigned: true });
        assert.equal(hint.timing.fromAt, before.time);
        if (local) {
          assert.equal(hint.timing.basis, "delivered-track-own-motion-cv");
          assert.equal(hint.timing.nominalClosestAt, before.time + 46.3);
          assert.equal(hint.timing.nominalMissKm, missKm);
          assert.ok(hint.preview.arguments.arriveAt + hint.preview.arguments.toleranceSeconds < hint.timing.nominalClosestAt);
        } else if (late) {
          assert.equal(hint.timing.basis, "held-track-rated-boost-coast");
          assert.match(hint.timing.note, /not a route, feasibility or clearance check/);
        } else {
          assert.equal(hint.timing.basis, "generic-plus-120s");
          assert.equal(hint.timing.nominalClosestAt, undefined);
        }
      }
      assert.deepEqual(calls, { slots: [], validation: 0 });
      assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
      finished = true;
      return { metadata: { sessionId: "scripted-missile-timing" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
    assert.equal((await api()).submitted, false);
  });
});

test("v21 missile designation reads one exact receiver before a bound, read-only preview", { timeout: 60000 }, async t => {
  for (const [status, options] of [
    ["fresh-ranged", { acquisition: "available", missileCount: 12 }],
    ["wide-or-unknown-uncertainty", { acquisition: "available", positionSigma: 14, installedCue: "fixture-bearing" }],
    ["bearing-only", { acquisition: "available", ranged: false }],
    ["stale-or-unusable-range", { acquisition: "available", measurementEpoch: -181 }],
    ["ambiguous-range", { acquisition: "foreign", ambiguousDesignation: true }],
  ]) await t.test(options.ambiguousDesignation ? "ambiguous local ID and precise foreign track" : options.measurementEpoch ? "stale" : status, async t => {
    const installedCue = options.installedCue ?? "fixture-track";
    const { api, before, request, dir, player, calls } = await fixture(t, { ...options, installedCue,
      missileSensors: [(options.missileCount ?? 2) - 1] });
    const { initialize, playerRuntime } = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
    let finished = false;
    const runtime = playerRuntime(controller, { provider: { async run({ prompt, tools }) {
      const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
      const rules = await tools.get_rules.call({ topic: "missile-strike" });
      const { designation } = rules.recipe;
      const id = request.shipIds.at(-1), args = { ...designation.arguments, id };
      const inspect = (patch = {}) => tools[designation.tool].call({ ...args, ...patch });
      const invoke = ({ tool, arguments: input }) => tools[tool].call(input);
      const readDraft = () => tools.read_draft.call({ facet: "input" });
      assert.equal(args.snapshotId, snapshotId);
      const row = await inspect();
      assert.deepEqual(await inspect(), row);
      assert.equal(row.id, id);
      assert.equal(row.next, null);
      assert.ok(Buffer.byteLength(JSON.stringify(row)) < 4096);
      const { data } = row;
      assert.equal(data.status, status);
      assert.equal(data.receiverId, id);
      assert.equal(data.contactId, "fixture-track");
      assert.equal(data.evidenceAgeSeconds, -(options.measurementEpoch ?? -2));
      assert.equal(data.originalMeasurementAt, options.measurementEpoch ?? -2);
      assert.equal(data.deliveredAt, 0);
      assert.equal(data.positionSigmaKm, options.ranged === false ? undefined : options.positionSigma ?? 1);
      const moduleId = before.own.find(s => s.id === id).inventory.find(m => m.type === "sensor").id;
      const bearing = options.installedCue || options.ranged === false;
      const localEvidence = options.ambiguousDesignation ? { status: "ambiguous-address" } : {
        status: bearing ? "bearing-only" : status,
        contactId: installedCue, address: `receiver:${JSON.stringify([id, installedCue])}`,
        rangeKind: bearing ? "bearing-only" : "ranged-track",
        originalMeasurementAt: options.installedCue ? -5 : data.originalMeasurementAt,
        evidenceAgeSeconds: options.installedCue ? 5 : data.evidenceAgeSeconds,
        deliveredAt: options.installedCue ? -.5 : data.deliveredAt,
        ...(!bearing ? { positionSigmaKm: data.positionSigmaKm } : {}),
      };
      assert.deepEqual(data.sensorCues, [{ moduleId, targetId: installedCue, appliedAt: 0, status: "active", localEvidence }]);
      assert.match(data.sensorCueNote, /cannot confirm/);
      assert.equal(calls.slots.length, 0);
      assert.deepEqual(await readDraft(), { draft: null });
      if (status === "fresh-ranged") {
        assert.equal(decisionBrief.missileStrike.preview.arguments.shipIds.length, request.shipIds.length);
        assert.notEqual(request.target.sourceHullId, id, "the measurement was shared from another hull");
        assert.deepEqual(data.preview.arguments.target, { ...request.target, sourceHullId: id });
        assert.deepEqual(data.preview.arguments.shipIds, [id]);
        const forecast = await invoke(data.preview);
        assert.equal(forecast.slots[0].shipId, id);
        assert.equal(forecast.slots[0].localEvidence.contactId, data.contactId);
        assert.deepEqual(await readDraft(), { draft: null });
        const draft = await invoke(rules.recipe.openDraft);
        const bound = (await inspect()).data.preview;
        assert.equal(bound.arguments.draftHash, draft.hash);
        await tools.orders.call({ draftId: draft.draftId, snapshotId, stage: true,
          changes: [{ hulls: [id], actions: [{ action: "burn", heading: 0, power: .1, duration: 30 }] }] });
        await assert.rejects(invoke(bound), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
        const occupied = (await inspect()).data;
        assert.equal(occupied.previewBlocker, "occupied");
        assert.equal(occupied.preview, undefined);
        assert.deepEqual(occupied.sensorCues, data.sensorCues);
        await assert.rejects(inspect({ snapshotId: "old" }), error => error.issues?.[0]?.code === "DECISION_BOUNDARY_CHANGED");
        await assert.rejects(inspect({ id: "foreign-hull" }), error => error.issues?.[0]?.code === "STRIKE_HULL");
        await assert.rejects(inspect({ id: undefined }), error => error.issues?.[0]?.code === "TYPED_FIELD");
      } else if (status === "wide-or-unknown-uncertainty") {
        assert.equal(data.rangeKind, "ranged-track");
        assert.equal(data.positionSigmaKm, 14);
        assert.equal(data.preview.tool, "preview_pattern");
      } else {
        assert.equal(data.preview, undefined);
        if (options.ambiguousDesignation) {
          assert.ok(before.contacts.some(c => c.id === "foreign-refresh-track"));
          assert.ok(!JSON.stringify(row).includes("foreign-refresh-track"));
          assert.equal(data.acquisition.inspect.arguments.shipId, id);
          assert.equal(data.acquisition.inspect.arguments.id, undefined, "do not follow the ambiguous address");
        }
        await invoke(data.acquisition.inspect);
      }
      finished = true;
      return { metadata: { sessionId: "scripted-missile-designation" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
    assert.equal((await api()).submitted, false);
  });
});

test("quick terminal refresh offers one bound sensor edit or a local inspection", { timeout: 120000 }, async t => {
  for (const acquisition of ["available", "multi", "group", "schedule", "captain", "standing-sync", "conditional-sync", "stale", "foreign"]) await t.test(acquisition, async t => {
    const { api, before, request, ballast, dir, player } = await fixture(t, { acquisition });
    const { initialize, playerRuntime } = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
    let finished = false;
    const runtime = playerRuntime(controller, { provider: { async run({ prompt, tools }) {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
      const args = { snapshotId, ...request, continueUnassigned: true };
      const read = () => tools.read_draft.call({ facet: "input" });
      const first = await tools.preview_pattern.call(args);
      assert.equal(first.stageable, true);
      assert.equal(first.decisionReview.hulls.length, request.shipIds.length);
      assert.deepEqual(await read(), { draft: null });
      assert.deepEqual(first.next, { tool: "stage_pattern", arguments: { snapshotId, kind: "strike", proposalId: first.proposalId } });
      const { status, inspect, stage, review, moduleId, evidenceNow, delivery } = first.terminalRefresh;
      if (["standing-sync", "conditional-sync"].includes(acquisition)) {
        assert.equal(first.onboardRefresh.shipId, request.shipIds[0]);
        assert.match(first.recovery, /onboardRefresh\.preview/);
      } else {
        assert.equal(first.onboardRefresh, undefined, "a compatible cue takes priority; a bare missile has no onboard option");
        if (!stage) assert.equal(first.recovery, undefined);
      }
      assert.equal(delivery, "not-forecasted");
      assert.ok(first.decisionReview.hulls.every(row => row.evidence === "wide/now-within"), "evidence is distinct from cue availability");
      assert.equal(first.decisionReview.support.status, stage ? "available" : status === "unavailable" ? "unavailable" : "unknown");
      if (acquisition === "foreign") {
        assert.ok(before.contacts.some(c => c.id === "foreign-refresh-track"), "another own picture received its own track");
        assert.equal(status, "unavailable");
        assert.equal(stage, undefined);
        assert.deepEqual(inspect.arguments, { snapshotId, kind: "contact", shipId: request.shipIds[0], facet: "apertures" });
        assert.deepEqual((await invoke(inspect)).data, []);
        assert.deepEqual(evidenceNow, { measurementAgeSeconds: null, measurement: { producerId: null, observedAt: null } });
        assert.ok(!JSON.stringify(first.terminalRefresh).includes("foreign-refresh-track"));
      } else {
        assert.deepEqual(inspect.arguments, { snapshotId, kind: "contact", shipId: ballast.id, id: "fixture-track", facet: "acquisition" });
        const [local] = (await invoke(inspect)).data;
        assert.equal(local.contactId, "fixture-track");
        assert.equal(evidenceNow.measurementAgeSeconds, acquisition === "stale" ? 31 : 2);
        assert.equal(evidenceNow.measurementAgeSeconds, local.ageSeconds);
        assert.deepEqual(evidenceNow.measurement, {
          producerId: acquisition === "multi" ? request.shipIds[0] : null,
          observedAt: acquisition === "stale" ? -31 : -2,
        }, "retained measurement provenance is separate from the helper, its aperture, and the propagated epoch");
        assert.deepEqual(evidenceNow.configuredAperture, { mode: "auto", status: local.beam.active,
          ...(local.beam.cue ? { cue: local.beam.cue } : {}) });
        assert.match(review, /Aperture settings do not establish coverage or survival/);
        if (!["available", "multi"].includes(acquisition)) {
          assert.equal(status, "inspect-only");
          assert.equal(stage, undefined);
          if (acquisition === "conditional-sync") {
            const scout = before.own.find(s => s.id === ballast.id);
            assert.deepEqual(scout.captain.program.authority.moduleSystems, ["shield"]);
            assert.equal(scout.systems.shield.syncSystem, "laser", "only the conditional shield order links the sensor group");
          }
        } else {
          assert.equal(status, "optional-sensor-cue");
          assert.match(review, /emits and may miss/);
          assert.match(first.recovery, /terminalRefresh\.stage.*re-preview the same geometry.*returned draftId.*next to stage as-is/);
          assert.match(first.recovery, /route establishes neither a terminal fix nor survival/);
          assert.ok(Object.keys(first).indexOf("recovery") === Object.keys(first).indexOf("next") + 1);
          assert.equal(stage.tool, "orders");
          assert.equal(stage.arguments.draftHash, null);
          assert.equal(stage.arguments.snapshotId, snapshotId);
          assert.equal(Object.hasOwn(stage.arguments, "draftId"), false);
          const { summary, resultBytes } = tools.preview_pattern;
          const large = { ...first, slots: first.slots.map(slot => ({ ...slot, trace: "x".repeat(resultBytes) })) };
          const compact = new (require("../officer-context.cjs").ResultStore)().publish(large, resultBytes, summary(large, resultBytes));
          assert.ok(compact.compacted);
          assert.equal(compact.recovery, first.recovery);
          assert.deepEqual(compact.next, first.next);
          assert.deepEqual(compact.terminalRefresh, first.terminalRefresh);
          const { recipe: { openDraft } } = await tools.get_rules.call({ topic: "missile-strike" });
          const brief = { hulls: [request.shipIds[0]], actions: [{ action: "captain", program: { briefing: "Review delivered range before commitment." } }] };
          const base = await tools.orders.call({ ...openDraft.arguments, changes: [...openDraft.arguments.changes, brief] });
          const original = (await read()).input.command;
          await assert.rejects(invoke(compact.terminalRefresh.stage), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
          const binding = { snapshotId, draftId: base.draftId };
          const existing = await tools.preview_pattern.call({ ...args, ...binding });
          assert.ok(existing.terminalRefresh, JSON.stringify({ decision: existing.decisionReview, issues: existing.issues,
            slots: existing.slots.map(s => [s.status, s.validationIssue?.code]) }));
          const bound = existing.terminalRefresh.stage;
          const settings = bound.arguments.changes[0].actions[0].settings;
          assert.deepEqual(bound.arguments, { ...binding, stage: true, draftHash: base.hash,
            changes: [{ hulls: [ballast.id], actions: [{ action: "sensor", settings }] }] });
          if (acquisition === "multi") {
            assert.equal(existing.terminalRefresh.moduleId, moduleId);
            assertScoutCue(before.own.find(s => s.id === ballast.id), moduleId, settings);
          } else assert.deepEqual(settings, { mode: "track", targetId: "fixture-track", active: true, width: Math.PI / 4 });
          const edited = await invoke(bound);
          assert.equal(edited.valid, false);
          assert.equal(edited.draftId, base.draftId);
          const draft = await read(), command = draft.input.command;
          assert.equal(command.duration, original.duration);
          assert.deepEqual(command.groups, [...original.groups,
            { shipIds: [ballast.id], systems: { sensor: bound.arguments.changes[0].actions[0].settings } }]);
          await assert.rejects(invoke(bound), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
          const retained = await invoke(existing.next);
          assert.deepEqual(retained.strikeReview.decisionCheckpoint, existing.decisionReview);
          assert.deepEqual((await read()).input.command.groups, command.groups);
          await invoke(retained.strikeReview.unstage);
          const refreshed = await tools.preview_pattern.call({ ...args, ...binding });
          assert.equal(refreshed.terminalRefresh.status, "inspect-only", "do not replace an existing sensor draft");
          assert.equal(refreshed.terminalRefresh.stage, undefined);
          if (acquisition === "multi") assert.equal(refreshed.onboardRefresh.shipId, request.shipIds[0]);
          else assert.equal(refreshed.recovery, undefined);
          assert.deepEqual(refreshed.terminalRefresh.evidenceNow, evidenceNow, "draft edits do not change boundary measurements or settings");
          assert.deepEqual(refreshed.decisionReview.hulls, existing.decisionReview.hulls, "staging a cue supplies no new evidence");
          const staged = await invoke(refreshed.next);
          assert.deepEqual(staged.strikeReview.decisionCheckpoint.support, { status: "unknown" }, "the earlier offer was superseded");
          assert.equal((await tools.validate_draft.call(binding)).valid, true);
        }
      }
      finished = true;
      return { metadata: { sessionId: "scripted-terminal-refresh" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
    const after = await api();
    assert.equal(after.submitted, false);
    assert.deepEqual(after.own.find(s => s.id === ballast.id).systems.sensor, before.own.find(s => s.id === ballast.id).systems.sensor);
  });
});

test("quick strike reviews an optional fixed support retask without editing the draft", { timeout: 60000 }, async t => {
  for (const [acquisition, reason] of Object.entries({
    fixed: null, "fixed-no-assignment": /not attributed/, "fixed-miss": /cannot be shown to contain/,
    "fixed-captain": /competing order writer/,
  })) await t.test(acquisition, async t => {
    const { api, before, request, ballast, dir, player, calls } = await fixture(t, {
      acquisition, laserOpposition: "incomplete-at-start", standingTasks: true,
    });
    const support = before.own.find(hull => hull.id === ballast.id);
    if (!reason) {
      assert.equal(Object.hasOwn(support.systems.sensor, "targetId"), false);
      assert.equal(support.effectiveSensors[0].targetId, null);
    }
    const Player = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
    let finished = false;
    const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }, { signal }) {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const bridge = await require("../officer-acp.cjs").serveTools(tools, signal, 16);
      let id = 0;
      const invoke = async ({ tool: name, arguments: args }) => {
        const { result } = await (await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }) })).json();
        assert.equal(result.isError, undefined, result.content[0].text);
        const text = result.content[0].text;
        if (name === "preview_pattern") assert.ok(Buffer.byteLength(text) <= tools.preview_pattern.resultBytes);
        return { data: JSON.parse(text), bytes: Buffer.byteLength(text) };
      };
      try {
        const args = { ...request, snapshotId, arriveAt: 150, continueUnassigned: true };
        const preview = { tool: "preview_pattern", arguments: args };
        const { data: first, bytes } = await invoke(preview);
        assert.equal(first.stageable, true);
        assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
        const refresh = first.terminalRefresh;
        assert.equal(refresh.evidenceNow.measurement.producerId, ballast.id);
        assert.equal(refresh.delivery, "not-forecasted");
        if (reason) {
          assert.equal(refresh.status, "inspect-only");
          assert.match(refresh.review, reason);
          assert.equal(refresh.stage, undefined);
          assert.equal(refresh.preview, undefined);
          await assert.rejects(tools.preview_pattern.call({ snapshotId, kind: "strike-support", proposalId: first.proposalId }),
            error => error.issues?.[0]?.code === "STRIKE_SUPPORT_UNAVAILABLE");
          assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
        } else {
          assert.equal(refresh.status, "optional-sensor-cue");
          assert.match(refresh.review, /replaces fixed scanning at the same set width and duty.*lost cue/);
          assert.match(first.recovery, /terminalRefresh.preview.*same strike.*stage as-is/);
          assert.ok(first.earlierGate?.preview);
          assert.deepEqual(calls.slots, [150, 150], "the optional action runs no solves until selected");
          const { data: earlier } = await invoke(first.earlierGate.preview);
          const settings = { mode: "track", targetId: "fixture-track" };
          const patch = { shipIds: [ballast.id], systems: { sensor: settings } };
          assert.equal(refresh.stage, undefined);
          assert.deepEqual(refresh.preview, { tool: "preview_pattern", arguments: {
            snapshotId, kind: "strike-support", proposalId: first.proposalId,
          } });
          const solves = [...calls.slots];
          const { data: alternative } = await invoke(refresh.preview);
          assert.equal(alternative.draftRevision, 0);
          assert.equal(alternative.supportFor, first.proposalId);
          assert.deepEqual(alternative.decisionReview.support, { status: "selected", retask: { shipId: ballast.id, settings } });
          assert.deepEqual(alternative.stageAsIs, first.next);
          assert.match(alternative.recovery, /stage strike \+ track retask.*original.*not forecast/);
          for (const field of ["timeChoice", "target", "arriveAt", "toleranceSeconds"])
            assert.deepEqual(alternative[field], first[field], field);
          assert.deepEqual(alternative.decisionReview.hulls, first.decisionReview.hulls);
          assert.deepEqual(alternative.continuedShipIds, first.continuedShipIds.filter(id => id !== ballast.id));
          assert.deepEqual(alternative.terminalRefresh.evidenceNow, refresh.evidenceNow);
          assert.deepEqual(calls.slots, solves, "support preview reuses every route solve");
          assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
          assert.deepEqual((await api()).own, before.own);
          assert.equal((await invoke(first.earlierGate.preview)).data.proposalId, earlier.proposalId);

          const store = new (require("../officer-context.cjs").ResultStore)();
          for (const choice of [first, alternative]) {
            const raw = { ...choice, exactDetail: "x".repeat(4096) };
            const compact = store.publish(raw, 4096, tools.preview_pattern.summary(raw, 4096));
            assert.ok(compact.compacted && Buffer.byteLength(JSON.stringify(compact)) <= 4096);
            assert.deepEqual(compact.next, choice.next);
            if (choice.supportFor) assert.deepEqual(compact.stageAsIs, first.next);
            else {
              assert.deepEqual(compact.terminalRefresh.preview, refresh.preview);
              const { preview, readPath } = compact.earlierGate;
              if (preview) assert.deepEqual(preview, first.earlierGate.preview);
              else {
                const page = store.readResult({ resultId: compact.resultId, path: readPath });
                assert.deepEqual(Object.fromEntries(page.items.map(({ key, value }) => [key, value])), first.earlierGate.preview);
              }
            }
          }

          const { data: original } = await invoke(alternative.stageAsIs);
          let { draftId } = original;
          const binding = { draftId, snapshotId };
          const read = () => tools.read_draft.call({ draftId, facet: "input" });
          assert.deepEqual((await read()).input.command.groups, []);
          assert.equal(original.strikeReview.decisionCheckpoint.support.status, "available");
          assert.equal((await tools.validate_draft.call(binding)).valid, true);
          await invoke(original.strikeReview.unstage);
          await assert.rejects(tools.stage_pattern.call(alternative.next.arguments), e => e.issues?.[0]?.code === "DRAFT_HAS_EDITS");
          await assert.rejects(tools.preview_pattern.call(first.earlierGate.preview.arguments), e => e.issues?.[0]?.code === "DRAFT_HAS_EDITS");
          assert.deepEqual((await read()).input.command.continue, first.continuedShipIds);
          ({ draftId } = await tools.orders.call({ ...binding, stage: true, changes: [{ actions: [{ action: "reset" }] }] }));
          binding.draftId = draftId;
          const brief = text => tools.orders.call({ ...binding, stage: true,
            changes: [{ hulls: [request.shipIds[0]], actions: [{ action: "captain", program: { briefing: text } }] }] });
          const initiallyBriefed = await brief("Keep the reviewed gate time.");
          const timed = () => tools.preview_pattern.call({ ...args, draftId });
          const withDraft = await timed();
          const alternate = () => tools.preview_pattern.call(withDraft.terminalRefresh.preview.arguments);
          const draft = await read();
          const supported = await alternate();
          assert.equal(supported.draftRevision, initiallyBriefed.revision);
          assert.deepEqual(await read(), draft, "prospective preview does not rewrite an assigned draft");
          await assert.rejects(api("pattern", { ...binding, turn: before.turn, boundaryRevision: before.boundaryRevision + 1,
            draftRevision: initiallyBriefed.revision, command: draft.input.command,
            request: { kind: "stage-strike", proposalId: supported.proposalId } }), e => e.issues?.[0]?.code === "STRIKE_STALE");
          const updated = await brief("Use the existing withdrawal order after terminal.");
          await assert.rejects(alternate, e => e.issues?.[0]?.code === "DRAFT_CHANGED");
          await assert.rejects(tools.stage_pattern.call(supported.next.arguments), e => e.issues?.[0]?.code === "STRIKE_STALE");
          const revised = await read();
          const refreshed = await timed();
          const { data: chosen } = await invoke(refreshed.terminalRefresh.preview);
          const { data: staged } = await invoke(chosen.next);
          assert.equal(staged.revision, updated.revision + 1);
          assert.deepEqual(staged.strikeReview.decisionCheckpoint, chosen.decisionReview);
          assert.match(staged.strikeReview.edit, /track retask stays in the draft/);
          const stagedInput = (await read()).input.command;
          assert.deepEqual(stagedInput.groups, [...revised.input.command.groups, patch]);
          const { patternStrike, ...withoutPatch } = stagedInput;
          await assert.rejects(api("validate", { phase: "orders", turn: before.turn,
            command: { ...withoutPatch, groups: revised.input.command.groups, patternStrike } }),
          e => e.issues?.[0]?.code === "STRIKE_STALE");
          await assert.rejects(api("validate", { phase: "orders", turn: before.turn, command: {
            ...stagedInput, reconfigure: [{ kind: "dock", shipId: request.shipIds[0], targetId: support.id }],
          } }), e => e.issues?.[0]?.code === "STRIKE_STALE");
          const rows = require("../play-commands.js").effectiveOrderTable(support, { patch })
            .rows.filter(r => r.type === "sensor");
          assert.deepEqual(rows.map(row => row.moduleId).sort(), [...support.effectiveSensors[0].moduleIds].sort());
          assert.equal(rows.length, 6);
          for (const { effective } of rows) {
            for (const field of ["width", "active", "heading", "focusWidth", "policy", "schedule"])
              assert.equal(effective[field], support.systems.sensor[field], field);
            assert.equal(effective.mode, "track");
            assert.equal(effective.targetId, "fixture-track");
          }
          const validatedWithSupport = await tools.validate_draft.call(binding);
          assert.equal(validatedWithSupport.valid, true);
          assert.deepEqual(JSON.parse(JSON.stringify(validatedWithSupport.strikeReview.decisionCheckpoint)),
            chosen.decisionReview);
          assert.deepEqual(JSON.parse(JSON.stringify((await tools.read_draft.call({ draftId })).strikeReview.decisionCheckpoint)),
            chosen.decisionReview);
          await invoke(staged.strikeReview.unstage);
          assert.deepEqual((await read()).input.command.groups, stagedInput.groups);
          const occupied = await timed();
          assert.match(occupied.terminalRefresh.review, /draft\/topology conflicts/);
          assert.equal(occupied.terminalRefresh.preview, undefined);
          await assert.rejects(tools.preview_pattern.call({ ...binding, kind: "strike-support", proposalId: occupied.proposalId }),
            e => e.issues?.[0]?.code === "STRIKE_SUPPORT_UNAVAILABLE");
          t.diagnostic(`Fixed support provider preview: ${bytes}/${tools.preview_pattern.resultBytes} bytes`);
        }
      } finally { await bridge.close(); }
      finished = true;
      return { metadata: { sessionId: "scripted-fixed-support" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
    const after = await api();
    assert.equal(after.submitted, false);
    assert.deepEqual(after.own, before.own);
  });
});

test("quick terminal refresh retains a compatible cue over inspection of a solved sibling", { timeout: 60000 }, async t => {
  const { before, request, ballast } = await fixture(t, { acquisition: "multi", separateFirst: true });
  const Play = require("../play-state.js"), view = Play.commander(before);
  const [solvedId, blockedId] = request.shipIds;
  const slots = request.shipIds.map((shipId, i) => ({ shipId, flight: { mode: "coast" },
    ...(i ? { validationIssue: { code: "PREDICTED_SURFACE_IMPACT", legIndex: 3 } } : {}),
    localEvidence: { status: "qualified", contactId: i ? "fixture-track" : "isolated-track" } }));
  const compatible = Play.strikeRefreshAcquisition(view, slots, ship => ship.id === ballast.id);
  assert.equal(compatible.missileShipId, blockedId);
  assert.equal(compatible.shipId, ballast.id);
  assert.equal(compatible.settings.groups.find(g => g.mode === "track").targetId, "fixture-track");
  assert.equal(compatible.evidenceNow.measurementAgeSeconds, 2);

  const inspect = Play.strikeRefreshAcquisition(view, slots, () => false);
  assert.equal(inspect.missileShipId, solvedId, "with equivalent inspect-only advice prefer the solved missile");
  assert.equal(inspect.shipId, solvedId);
  assert.equal(inspect.settings, undefined);
  assert.equal(inspect.contactId, "isolated-track");
  assert.equal(inspect.evidenceNow.measurementAgeSeconds, 7);
});

test("quick terminal refresh diagnoses expiry on a solved late retry, not missing samples alone", { timeout: 60000 }, async t => {
  for (const scenario of ["same-picture sensor", "sensor in another picture", "exact age limit"]) await t.test(scenario, async t => {
    const control = scenario === "exact age limit", foreign = scenario === "sensor in another picture";
    const { api, dir, player, request, ballast, calls } = await fixture(t, {
      acquisition: foreign ? "foreign" : "available", ...(control ? {} : { missileStandoffKm: 9000 }),
    });
    const { initialize, playerRuntime } = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
    let finished = false, omit;
    const runtime = playerRuntime(controller, { async request(url, options) {
      const response = await fetch(url, options);
      if (!control || !response.ok || !url.endsWith("/pattern") || JSON.parse(options.body).request.kind !== "missile-strike") return response;
      const result = await response.json();
      // Keep the assessed entry but exercise absent pass/measurement metadata independently.
      const [atLimit, later] = result.slots;
      const forecast = atLimit.terminalForecast;
      atLimit.localEvidence.positionSigmaKm = 2400;
      delete forecast.estimatedPass;
      delete forecast.qualification.cvPass.nominal;
      forecast.qualification.cvPass.status = "not-assessed";
      if (omit === "measurement") delete later.localEvidence.measuredAt;
      if (omit === "entry") delete later.terminalForecast.startedAt;
      if (omit === "gate") delete later.gate;
      return Response.json(result);
    }, provider: { async run({ prompt, tools }) {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
      const { call: preview, summary, resultBytes } = tools.preview_pattern;
      const [lead, wing] = request.shipIds, offset = control ? .05 : 5;
      const args = { snapshotId, ...request, arriveAt: control ? 178 : 25, continueUnassigned: true,
        overrides: [{ shipId: wing, arrivalOffsetSeconds: offset }] };
      let review;
      if (control) review = await preview(args);
      else {
        const first = await preview(args);
        assert.equal(first.stageable, false);
        assert.equal(first.terminalRefresh, undefined);
        assert.ok(first.decisionReview.hulls.every(row => row.code === "NO_SOLUTION_IN_SEARCH" && row.evidence === "not-sampled"));
        assert.equal(first.next.tool, "preview_pattern");
        const arriveBy = first.next.arguments.arriveBy + 10;
        review = await invoke({ ...first.next, arguments: { ...first.next.arguments, arriveBy } });
        assert.ok(review.arriveAt < arriveBy, "the reviewed entry must not be the requested deadline");
        assert.deepEqual(review.timeChoice.triedAt, [25, review.arriveAt]);
        assert.deepEqual(calls.slots, [25, 25, review.arriveAt, review.arriveAt], "no additional solver calls");
      }
      assert.equal(review.stageable, true, JSON.stringify(review.firstBlockers));
      assert.equal(review.decisionReview.route, "stageable-route-only");
      assert.deepEqual(review.next, { tool: "stage_pattern", arguments: { snapshotId, kind: "strike", proposalId: review.proposalId } });
      assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
      for (const [i, slot] of review.slots.entries()) {
        const ready = review.decisionReview.hulls[i], { startedAt, qualification } = slot.terminalForecast;
        assert.equal(startedAt, review.arriveAt + i * offset);
        assert.equal(ready.terminalAt, startedAt);
        assert.equal(ready.pass, "not-sampled");
        assert.equal(ready.localAgeSeconds, 2);
        assert.equal(slot.localEvidence.status, "qualified");
        assert.equal(slot.localEvidence.measuredAt, -2);
        assert.equal(slot.localEvidence.positionSigmaKm, control && !i ? 2400 : 1);
        const over = startedAt + 2 - qualification.armingGate.maxAgeSeconds;
        if (control && !i) {
          assert.equal(over, 0, "equality is still age-eligible");
          assert.equal(ready.heldAtEntry.status, "within-age-limit");
        } else {
          assert.ok(over > 0);
          assert.equal(ready.heldAtEntry.status, "over-age-limit");
        }
      }
      const { status, basis, missileShipId, delivery, inspect, stage } = review.terminalRefresh;
      assert.equal(basis, "held-track-expiry");
      assert.equal(missileShipId, control ? wing : lead);
      assert.equal(delivery, "not-forecasted");
      assert.equal(review.onboardRefresh, undefined);
      if (foreign) {
        assert.equal(status, "unavailable");
        assert.equal(stage, undefined);
        assert.deepEqual(inspect.arguments, { snapshotId, kind: "contact", shipId: lead, facet: "apertures" });
        assert.deepEqual((await invoke(inspect)).data, []);
        const staged = await invoke(review.next);
        assert.deepEqual(staged.strikeReview.decisionCheckpoint, review.decisionReview);
      } else {
        assert.equal(status, "optional-sensor-cue");
        assert.deepEqual(inspect.arguments, { snapshotId, kind: "contact", shipId: ballast.id, id: "fixture-track", facet: "acquisition" });
        assert.equal((await invoke(inspect)).data[0].contactId, "fixture-track");
        assert.deepEqual(stage.arguments, { snapshotId, draftHash: null, stage: true,
          changes: [{ hulls: [ballast.id], actions: [{ action: "sensor",
            settings: { mode: "track", targetId: "fixture-track", active: true, width: Math.PI / 4 } }] }] });
        assert.match(review.recovery, /^Held fix expires before terminal:.*use next to stage as-is/);
      }
      if (control) for (omit of ["measurement", "entry", "gate"]) {
        const partial = await preview(args);
        assert.equal(partial.decisionReview.hulls[1].evidence, "not-sampled", omit);
        assert.equal(partial.decisionReview.hulls[1].heldAtEntry.status, omit === "entry" ? "not-assessed" : "unknown", omit);
        assert.equal(partial.terminalRefresh, undefined, omit);
      }
      const large = { ...review, padding: "x".repeat(resultBytes) };
      const compact = new (require("../officer-context.cjs").ResultStore)().publish(large, resultBytes, summary(large, resultBytes));
      assert.ok(compact.compacted);
      assert.deepEqual(compact.terminalRefresh, review.terminalRefresh);
      assert.deepEqual(compact.decisionReview, review.decisionReview);
      assert.deepEqual(compact.next, review.next);
      assert.equal((await api()).submitted, false);
      finished = true;
      return { metadata: { sessionId: "scripted-held-track-expiry" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
  });
});

test("v21 commander discovers and seals an unchanged whole strike from the combat rules recipe", { timeout: 60000 }, async t => {
  const { api, before, dir, player, request, calls } = await fixture(t, { standingTasks: true, picketSource: true,
    laserOpposition: "between-gate-and-arm" });
  const picket = before.own.find(s => !request.shipIds.includes(s.id) && s.inventory.some(m => m.type === "sensor" && m.hp > 0));
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ tools }) {
    assert.ok(tools.get_rules.inputSchema.properties.topic.enum.includes("missile-strike"));
    const combat = await tools.get_rules.call({ topic: "combat" });
    assert.match(combat.text, /get_rules\(\{"topic":"missile-strike"\}\)/);
    const rules = await tools.get_rules.call({ topic: "missile-strike" });
    assert.ok(Buffer.byteLength(JSON.stringify(rules)) <= 3000, "the complete recipe is inline");
    assert.match(rules.recipe.noRange, /Read designation first for installed cues.*contact\/acquisition/);
    assert.match(rules.recipe.noRange, /active cue emits.*Recheck delivered range before committing/);
    assert.match(rules.recipe.amend, /terminalSensor\?:'active-at-arrival'/);
    assert.match(rules.recipe.terminalSensor, /not terminal entry or arming.*may cue another local contact/);
    const { openDraft, brief, coverOthers, findTrack, preview, stage } = rules.recipe;
    assert.ok(!Object.hasOwn(preview.arguments, "draftId"));
    assert.ok(!Object.hasOwn(stage.arguments, "draftId"));
    assert.deepEqual(brief.arguments.changes[0].actions, [{ action: "captain", program: { briefing: "YOUR_CAPTAIN_BRIEF" } }]);
    const invoke = (call, args) => tools[call.tool].call({ ...call.arguments, ...args });
    const picture = await invoke(findTrack);
    let address;
    for (const track of picture.data.filter(row => row.kind === "track" && row.layer === 0)) {
      const members = await tools.inspect.call(track.members);
      const addresses = await tools.inspect.call(members.data[0].addresses);
      address = addresses.data.find(row => row.contactId === request.target.contactId && row.receiverId === picket.id);
      if (address) break;
    }
    assert.ok(address, JSON.stringify(picture));
    const { receiverId, contactId } = address;
    assert.notEqual(receiverId, request.target.sourceHullId, "fixture source is not the bubble picture owner");
    for (const shipId of [request.shipIds[0], receiverId]) {
      const inspection = await tools.inspect.call({ kind: "contact", id: contactId, shipId, facet: "payload-risk" });
      assert.deepEqual(inspection.assessment, { status: "no-qualifying-risk", receiverId: shipId, contactId, evidenceAgeSeconds: 2 });
      assert.deepEqual(inspection.data, []);
      assert.equal(inspection.followup.arguments.facet, shipId === receiverId ? "acquisition" : "addresses");
      assert.ok((await invoke(inspection.followup)).data.some(row => row.contactId === contactId));
    }
    let correctiveCall;
    await assert.rejects(tools.inspect.call({ kind: "contact", id: "unknown-contact", shipId: receiverId, facet: "payload-risk" }),
      error => {
        assert.equal(error.issues[0].code, "CONTACT_ADDRESS_UNAVAILABLE");
        correctiveCall = error.correctiveCall;
        return true;
      });

    const recovery = await invoke(correctiveCall);
    assert.ok(recovery.data.some(row => row.contactId === contactId && row.receiverId === receiverId));
    const others = before.own.filter(s => s.editable && !request.shipIds.includes(s.id)).map(s => s.id);
    assert.ok(others.length > 0);
    const { draftId, snapshotId } = await invoke(openDraft);
    const draftedRecipe = (await tools.get_rules.call({ topic: "missile-strike" })).recipe;
    assert.equal(draftedRecipe.preview.arguments.draftId, draftId);
    assert.equal(draftedRecipe.stage.arguments.draftId, draftId);
    assert.equal(draftedRecipe.openDraft, undefined);
    await invoke(coverOthers, { draftId, changes: [{ hulls: [others[0]],
      actions: [{ action: "hold", purpose: "Protect the objective and review next turn.", untilTurn: before.turn + 1 }] }] });
    const arrivalOffsetSeconds = 5;
    const review = await invoke(preview, { draftId, shipIds: request.shipIds, arriveAt: request.arriveAt,
      overrides: [{ shipId: request.shipIds[1], arrivalOffsetSeconds }],
      target: { ...preview.arguments.target, sourceHullId: receiverId, contactId } });
    assert.ok(review.stageable, JSON.stringify(review));
    const decision = review.decisionReview;
    assert.equal(decision.preTerminalLaser.affectedSlots, 2);
    assert.match(decision.preTerminalLaser.review, /lead before forecast terminal.*1 nominally inside at planning start t0 \(\d+(?:\.\d+)? s\); 1 expanded-only \(3σ\) t[\d.]+ \([\d.]+ s\).*Review protection\/timing\. Not a fire forecast/);
    assert.deepEqual(review.next, { tool: stage.tool, arguments: { snapshotId, draftId, kind: "strike", proposalId: review.proposalId } });
    assert.match(decision.scope, /Held receiver-local evidence; no future returns, fusing, hit, friendly clearance, defense or survival forecast/);
    assert.equal(review.gateRadiusKm, 180);
    assert.deepEqual(review.awaitingOrders, []);
    assert.deepEqual(review.continuedShipIds, others.slice(1), "existing hold is not turned into continue");
    const reviewBytes = Buffer.byteLength(JSON.stringify(review));
    assert.ok(reviewBytes < tools.preview_pattern.resultBytes);
    assert.deepEqual(review.slots.map(row => row.shipId), request.shipIds);
    assert.match(review.defensiveExposureBasis, /Cover, unseen threats, firing, damage and survival are not forecast/);
    const [north, south] = review.slots;
    assert.ok(north.defensiveExposure.firstExposureAt > north.gate.at, JSON.stringify(north.defensiveExposure));
    assert.ok(north.defensiveExposure.firstExposureAt > north.terminalForecast.startedAt);
    assert.ok(north.defensiveExposure.firstExposureAt < north.terminalForecast.armedAt);
    assert.equal(south.defensiveExposure.firstExposureAt, before.time);
    assert.equal(decision.route, "stageable-route-only");
    assert.deepEqual(decision.schedule, { gateAt: request.arriveAt, toleranceSeconds: review.toleranceSeconds });
    assert.deepEqual(decision.designation, { sourceHullId: receiverId, contactId });
    for (const [i, row] of review.slots.entries()) {
      const scheduled = request.arriveAt + i * arrivalOffsetSeconds;
      assert.deepEqual(row.localEvidence, { status: "qualified", contactId: request.target.contactId, measuredAt: -2,
        ageSeconds: 2, originHullId: receiverId, receivedAt: -.5, deliveredAt: 0, positionSigmaKm: 1 });
      assert.ok(Math.abs(row.gate.at - scheduled) < 1);
      assert.equal(row.terminalForecast.startedAt, scheduled);
      assert.ok(row.terminalForecast.armedAt > row.terminalForecast.startedAt, JSON.stringify(row.terminalForecast));
      const risk = row.defensiveExposure;
      assert.equal(risk.status, "conditional-crossing");
      assert.equal(risk.horizon, "arming");
      assert.equal(risk.through, row.terminalForecast.armedAt);
      assert.ok(Number.isFinite(risk.firstPossibleExposureAt) && risk.firstPossibleExposureAt <= risk.firstExposureAt);
      assert.equal(risk.unassessedSeconds, 0);
      assert.ok(row.terminalForecast.estimatedPass.at >= row.terminalForecast.armedAt, JSON.stringify(row.terminalForecast));
      assert.equal(row.terminalForecast.status, "coast-fallback");
      assert.equal(row.terminalForecast.fallbackAt, scheduled + 180);
      assert.equal(row.terminalForecast.through, row.exitForecast.startedAt);
      const { armingGate, latch, cvPass, fallback } = row.terminalForecast.qualification;
      assert.equal(armingGate.rangeLimitKm, 100);
      assert.equal(armingGate.maxAgeSeconds, 180);
      assert.ok(armingGate.firstSample.rangeKm > armingGate.rangeLimitKm);
      assert.equal(armingGate.firstSample.ageSeconds, armingGate.firstSample.at + 2);
      assert.equal(latch.status, "forecast-latched");
      assert.equal(latch.at, row.terminalForecast.armedAt);
      assert.ok(latch.at < row.terminalForecast.fallbackAt);
      assert.deepEqual(cvPass, { effectRadiusKm: 12, status: "sigma-exceeds-effect-radius", nominal: "within-effect-radius" });
      assert.ok(row.terminalForecast.estimatedPass.positionSigmaKm > 50 * cvPass.effectRadiusKm);
      assert.ok(row.terminalForecast.estimatedPass.missKm < 3);
      assert.equal(fallback.status, "recorded");
      assert.equal(fallback.code, row.terminalForecast.fallbackCause);
      assert.equal(fallback.code, "GOAL_TIMEOUT");
      assert.match(fallback.condition, /estimated closest approach/);
      const ready = decision.hulls[i], pass = row.terminalForecast.estimatedPass;
      assert.equal(ready.shipId, row.shipId);
      assert.equal(ready.route, "locally-solved");
      assert.equal(ready.localContactId, row.localEvidence.contactId);
      assert.equal(ready.localAgeSeconds, 2);
      assert.equal(ready.offsetSeconds, i * arrivalOffsetSeconds);
      assert.deepEqual(ready.heldAtEntry, { status: "within-age-limit", ageSeconds: scheduled + 2, maxAgeSeconds: 180 });
      assert.equal(ready.gateAt, row.gate.at);
      assert.equal(ready.terminalAt, scheduled);
      assert.equal(ready.latch, "forecast-latched");
      assert.equal(ready.latchAt, latch.at);
      assert.equal(ready.pass, "within-radius");
      assert.equal(ready.passAt, pass.at);
      assert.equal(ready.passEvalAgeSeconds, pass.ageSeconds);
      assert.equal(ready.missKm, pass.missKm);
      assert.equal(ready.passSigmaKm, pass.positionSigmaKm);
      assert.equal(ready.evidence, "wide/now-within");
      assert.equal(ready.laser, "conditional-crossing");
      assert.equal(ready.laserVsTerminal, "before", "earliest possible crossing may precede terminal even when nominal is after");
      assert.equal(ready.fallback, "conditional-runout");
      assert.equal(ready.fallbackAt, row.terminalForecast.fallbackAt);
      assert.equal(ready.fallbackCause, "GOAL_TIMEOUT");
      for (const [phase, from, through] of [
        [ready.approach, before.time, scheduled],
        [ready.terminalSurface, scheduled, ready.fallbackAt],
        [ready.fallbackSurface, ready.fallbackAt, row.exitForecast.through],
      ]) {
        assert.equal(phase.status, "clear-through", JSON.stringify(ready));
        assert.equal(phase.through, through);
        assert.ok(phase.minKm > 0 && phase.at >= from && phase.at <= through);
        assert.ok(before.bodies.some(body => body.id === phase.bodyId));
      }
      assert.ok(row.surfaceClearance.km > 0);
      assert.equal(row.surfaceClearance.basis, "route-forecast");
      assert.equal(row.surfaceClearance.through, row.exitForecast.through);
      assert.ok(before.bodies.some(body => body.id === row.surfaceClearance.bodyId), "clearance identifies only a public body");
    }
    const { summary, resultBytes } = tools.preview_pattern;
    const oversized = { ...review, slots: review.slots.map(slot => ({ ...slot,
      warning: { code: "PREDICTED_SURFACE_IMPACT", message: "x".repeat(resultBytes) } })) };
    const results = new (require("../officer-context.cjs").ResultStore)();
    const compact = results.publish(oversized, resultBytes, summary(oversized, resultBytes));
    assert.ok(compact.compacted);
    const compactBytes = Buffer.byteLength(JSON.stringify(compact));
    assert.ok(compactBytes <= resultBytes);
    t.diagnostic(`Real two-slot preview: ${reviewBytes} bytes normal, ${compactBytes}/${resultBytes} bytes forced compact`);
    assert.deepEqual(compact.decisionReview, decision);
    for (const reply of [review, compact]) {
      const keys = Object.keys(reply);
      assert.equal(keys[0], "decisionReview");
      for (const action of ["next", "terminalRefresh"])
        assert.ok(keys.indexOf("decisionReview") < keys.indexOf(action), `review precedes ${action}`);
    }
    assert.equal(compact.target.sourceHullId, receiverId);
    assert.equal(compact.target.age, review.target.age);
    assert.equal(compact.friendlyClearance, "not-forecast");
    assert.equal(compact.gateRadiusKm, review.gateRadiusKm);
    assert.deepEqual(compact.next, review.next);
    assert.deepEqual(compact.terminalRefresh, review.terminalRefresh);
    const phaseSummary = row => [row.shipId, row.localEvidence, row.gate.at, row.terminalForecast.status, row.terminalForecast.armedAt,
      row.terminalForecast.fallbackCause, row.terminalForecast.estimatedPass?.ageSeconds, row.terminalForecast.qualification, row.defensiveExposure,
      row.exitForecast.through, row.surfaceClearance.through];
    assert.equal(compact.defensiveExposureBasis, review.defensiveExposureBasis);
    assert.deepEqual(compact.slots.map(phaseSummary), review.slots.map(phaseSummary));
    const retained = results.readResult({ resultId: compact.resultId, path: ["slots", "0", "terminalForecast", "qualification"] });
    assert.deepEqual(Object.fromEntries(retained.items.map(row => [row.key, row.value])), north.terminalForecast.qualification);
    const staged = await invoke(compact.next);
    assert.equal(staged.snapshotId, snapshotId);
    assert.equal(staged.validationRequired, true);
    const checkpoint = staged.strikeReview.decisionCheckpoint;
    assert.deepEqual(checkpoint, decision);
    const forceCompact = (tool, reply) => {
      const descriptor = tools[tool];
      // Keep the exact publication identity so the tool can summarize its unformatted result.
      reply.padding = "x".repeat(descriptor.resultBytes);
      const result = results.publish(reply, descriptor.resultBytes, descriptor.summary(reply, descriptor.resultBytes));
      delete reply.padding;
      assert.ok(result.compacted && Buffer.byteLength(JSON.stringify(result)) <= descriptor.resultBytes);
      assert.deepEqual(result.strikeReview.decisionCheckpoint, checkpoint);
      return result;
    };
    const compactStage = forceCompact("stage_pattern", staged);
    assert.equal((await api()).submitted, false, "preview and stage issue no orders");
    const base = { draftId, snapshotId, hash: staged.hash };
    const validated = await invoke(compactStage.next);
    assert.equal(validated.valid, true);
    assert.equal(validated.commitOccurred, false);
    assert.deepEqual(validated.strikeReview.decisionCheckpoint, checkpoint);
    const compactValidation = forceCompact("validate_draft", validated);
    assert.deepEqual(compactValidation.next, { tool: "seal_draft", arguments: base });
    assert.deepEqual(compactValidation.strikeReview.seal, compactValidation.next);
    const reread = await tools.read_draft.call({ draftId });
    assert.deepEqual(reread.strikeReview.decisionCheckpoint, checkpoint);
    assert.deepEqual(reread.next, compactValidation.next);
    forceCompact("read_draft", reread);
    const saved = await require("../durable-store.cjs").readJSON(path.join(controller, "state.json"));
    assert.deepEqual(saved.draft.strikeCheckpoint, JSON.parse(JSON.stringify(checkpoint)));
    assert.equal(saved.draft.hash, base.hash);
    assert.equal((await api()).submitted, false, "validation issues no orders");
    await invoke(compactValidation.next, { hypotheses: [{ claim: "The delivered track may be screening the objective." }] });
    assert.deepEqual(calls.slots, [request.arriveAt, request.arriveAt], "one solve per slot, including stage and seal");
    finished = true;
    return { metadata: { sessionId: "scripted-missile-review" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
  const after = await api();
  assert.equal(after.submitted, true);
  assert.deepEqual(after.ownPending.hold, [before.own.find(s => s.editable && !request.shipIds.includes(s.id)).id]);
  assert.deepEqual(after.own, before.own);
});

test("v21 commander edits unrelated hulls, unstages a changed participant, and seals a reviewed strike with fleet amendments", { timeout: 60000 }, async t => {
  const captainStrategy = { ...S.Captains.algorithms, capabilities: { choice: false, conversation: true } };
  const { api, before, dir, player, request } = await fixture(t, { standingTasks: true, relay: true, captainStrategy, extraReserve: true });
  const relay = before.own.find(s => !request.shipIds.includes(s.id) && s.inventory.some(m => m.type === "sensor" && m.hp > 0));
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "r04-player.json"), controller = path.join(dir, "r04-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const commands = {};
  const runtime = Player.playerRuntime(controller, { request(url, options) {
    if (url.endsWith("/pattern") || url.endsWith("/validate") || url.endsWith("/orders")) {
      const body = JSON.parse(options.body);
      commands[body.request?.kind || url.split("/").at(-1)] = body.command;
    }
    return fetch(url, options);
  }, provider: { async run({ prompt, tools }) {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const ownIds = before.own.filter(s => s.editable).map(s => s.id);
    assert.equal(decisionBrief.missileStrike.requiredCaptainBriefs.count, ownIds.length);
    const { draftId } = await tools.orders.call({ snapshotId, stage: true,
      changes: [{ actions: [{ action: "rollout", duration: 60 }] }] });
    const base = { snapshotId, draftId };
    const readInput = () => tools.read_draft.call({ draftId, facet: "input" });
    const invoke = call => tools[call.tool].call(call.arguments);
    const orders = (shipId, action) => tools.orders.call({ ...base, stage: true, changes: [{ hulls: [shipId], actions: [action] }] });
    const relayEdit = width => orders(relay.id,
      { action: "sensor", settings: { active: true, mode: "track", targetId: request.target.contactId, width } });
    const preview = { ...base, ...request };
    const reviewed = await tools.preview_pattern.call(preview);
    await relayEdit(1.2);
    const staged = await invoke(reviewed.next);
    const { patternStrike } = (await readInput()).input.command;
    assert.ok(patternStrike);
    assert.deepEqual(staged.strikeReview.decisionCheckpoint, reviewed.decisionReview);
    assert.equal(staged.strikeReview.requiredCaptainBriefs.count, ownIds.length);
    assert.equal((await relayEdit(1.1)).unstagedPattern, undefined);
    assert.equal((await readInput()).input.command.patternStrike, patternStrike);
    await assert.rejects(tools.validate_draft.call(base), error => {
      assert.deepEqual(error.strikeReview.decisionCheckpoint, staged.strikeReview.decisionCheckpoint);
      return error.issues?.some(row => row.code === "SHIP_UNADDRESSED");
    });

    const specialBrief = "Lead the approach and break off after loss of drive.";
    const [dart] = request.shipIds;
    const edited = await orders(dart, { action: "captain", program: { briefing: specialBrief } });
    assert.equal(edited.unstagedPattern.kind, "strike");
    const editedInput = (await readInput()).input.command;
    assert.equal(editedInput.patternStrike, undefined);
    assert.equal(editedInput.groups.find(g => g.shipIds.includes(dart)).briefing, specialBrief);
    assert.equal((await tools.read_draft.call({ draftId })).strikeReview, undefined);
    await assert.rejects(invoke(reviewed.next), error => error.issues?.[0]?.code === "STRIKE_STALE");

    const renewed = await tools.preview_pattern.call(preview);
    await invoke(renewed.next);
    const spare = "a-extra-reserve";
    const reserve = ownIds.find(id => ![...request.shipIds, relay.id, spare].includes(id));
    const briefAll = "Watch the delivered approach. Keep reserve and withdraw on critical drive damage.";
    const hypotheses = [{ claim: "The delivered track may be screening the objective." }];
    const seal = await tools.seal_draft.call({ ...base, continueRest: true, briefAll, hypotheses,
      hold: [{ shipIds: [reserve], purpose: "Reserve to cover the approach." }] });
    assert.equal(seal.accepted, true);
    assert.equal(commands.orders.patternStrike, commands.validate.patternStrike);
    assert.deepEqual(commands.orders.hypotheses, hypotheses);
    assert.deepEqual(commands.orders.hold, [reserve]);
    assert.equal(commands.orders.groups.find(g => g.shipIds.includes(dart)).briefing, specialBrief);
    assert.equal(commands.orders.groups.find(g => g.shipIds.includes(relay.id)).systems.sensor.width, 1.1);
    assert.equal(commands.orders.groups.find(g => g.shipIds.includes(reserve)).briefing, briefAll);
    assert.equal(commands.orders.groups.find(g => g.shipIds.includes(spare)).briefing, briefAll);
    const persisted = await require("../durable-store.cjs").readJSON(path.join(controller, "state.json"));
    assert.ok(persisted.draft.lastEdit.fields.includes("continue"), "continueRest acknowledged the spare hull before fleet briefing");
    assert.ok((await api()).ownPending.groups.some(g => g.shipIds.includes(dart) && g.flight?.mode === "sequence"));
    finished = true;
    return { metadata: { sessionId: "scripted-r04-stage" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
  assert.equal((await api()).submitted, true);
});

test("whole-strike review distinguishes blocked terminal, gate only and a validated coast fallback", async t => {
  const { api, before, request, ballast } = await fixture(t);
  const tools = Tools.planningPatterns({ sorties: false, strikes: true });
  const draft = { snapshotId: "observed", draftId: "draft" };
  assert.deepEqual(tools.preview_pattern.decode({ ...draft, ...request }), { ...draft, ...request });
  assert.throws(() => tools.preview_pattern.decode({ ...draft, ...request, role: "cold-striker" }));
  const command = { duration: 60, groups: [{ shipIds: [ballast.id], flight: { mode: "coast" } }],
    continue: before.own.filter(s => s.editable && ![...request.shipIds, ballast.id].includes(s.id)).map(s => s.id) };
  const envelope = { ...draft, turn: before.turn, boundaryRevision: before.boundaryRevision, command };
  const preview = (request, draftRevision, change = {}) => api("pattern", { ...envelope, ...change, draftRevision, request });
  const stage = (review, revision, change) => {
    const { proposalId } = tools.stage_pattern.decode({ ...draft, kind: "strike", proposalId: review.proposalId });
    return preview({ kind: "stage-strike", proposalId }, revision, change);
  };
  const open = await preview(request, 1, { command: { ...command, continue: [] } });
  assert.ok(open.awaitingOrders.length > 0);
  assert.equal(open.stageable, true);
  const uncovered = { ...command, continue: [] };
  const partial = await stage(open, 1, { command: uncovered });
  await assert.rejects(api("validate", { turn: before.turn, phase: "orders",
    command: { ...uncovered, patternStrike: partial.token } }), e => e.issues?.some(row => row.code === "SHIP_UNADDRESSED"));
  const opted = await preview({ ...request, continueUnassigned: true }, 1, { command: uncovered });
  assert.ok(opted.stageable);
  assert.deepEqual(opted.continuedShipIds, open.awaitingOrders);
  assert.ok(!opted.continuedShipIds.includes(ballast.id), "existing flight is not an implicit continue");
  await assert.rejects(stage(opted, 1, { command: uncovered, boundaryRevision: before.boundaryRevision + 1 }),
    e => e.issues?.[0]?.code === "STRIKE_STALE");
  await assert.rejects(stage(opted, 2, { command: { ...uncovered, continue: [request.shipIds[0]] } }),
    e => e.issues?.[0]?.code === "STRIKE_STALE");
  const quick = await preview(request, 2);
  assert.ok(quick.stageable, JSON.stringify(quick));
  assert.deepEqual(quick.slots.map(s => Math.sign(s.axisRad)), [1, -1]);
  for (const slot of quick.slots) {
    assert.ok(Math.abs(slot.gate.at - 100) < 1);
    assert.equal(slot.flight.legs[2].terminalThrust, "if-needed");
    assert.equal(slot.terminalForecast.status, "coast-fallback");
    assert.equal(slot.terminalForecast.fallbackAt, 280);
    assert.match(quick.scope, /not a hit/);
  }
  assert.deepEqual((await api()).own, before.own, "preview does not change live ships");
  const advanced = { kind: "strike", target: request.target, arriveAt: 100, toleranceSeconds: 10, gateRadiusKm: quick.gateRadiusKm,
    solveAll: true, slots: quick.slots.map(({ shipId, slotKey, axisRad }) =>
      ({ shipId, slotKey, axisRad, role: "cold-striker", axisToleranceRad: .5, timedMark: { kind: "sector-gate" }, arrivalOffsetSeconds: 0,
        terminalFlight: { mode: "strike", contactId: request.target.contactId, timeout: 60, arm: "terminal" } })) };
  const blocked = await preview(advanced, 3);
  assert.equal(blocked.stageable, false, JSON.stringify(blocked));
  assert.ok(blocked.slots.every(s => s.gate && s.status === "terminal-blocked" &&
    s.validationIssue.code === "PREDICTED_GOAL_TIMEOUT"), JSON.stringify(blocked));
  await assert.rejects(stage(blocked, 3), e => e.issues?.[0]?.code === "PREDICTED_GOAL_TIMEOUT");
  const gateOnly = await preview({ ...advanced, slots: advanced.slots.map(({ terminalFlight, ...s }) => s) }, 4);
  assert.ok(gateOnly.stageable);
  assert.ok(gateOnly.slots.every(s => s.status === "gate-only" && !s.terminalForecast));
  const ready = await preview({ ...request, continueUnassigned: true }, 5, { command: uncovered });
  const reviewed = await stage(ready, 6, { command: { ...uncovered, duration: 120 } });
  assert.deepEqual(reviewed.continuedShipIds, ready.continuedShipIds);
  assert.equal((await api()).submitted, false);
  const input = { turn: before.turn, command: { ...reviewed.command, duration: 60, patternStrike: reviewed.token } };
  await assert.rejects(api("validate", { ...input, phase: "orders", command: { ...input.command,
    reconfigure: [{ kind: "dock", shipId: ballast.id, targetId: request.shipIds[0] }] } }),
    e => e.issues?.[0]?.code === "STRIKE_STALE");
  assert.equal((await api("validate", { ...input, phase: "orders" })).valid, true);
  const accepted = await api("orders", input);
  assert.equal(accepted.submitted, true);
  assert.deepEqual(accepted.ownPending.continue, ready.continuedShipIds);
  assert.deepEqual(accepted.ownPending.groups.find(g => g.shipIds.includes(ballast.id)), uncovered.groups[0]);
});

test("quick missile readiness reports onboard fit even on a blocked route", { timeout: 60000 }, async t => {
  const { player, dir, request } = await fixture(t, { cloak: [0], rimeApproach: "repairable" });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let reviewed = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const review = await tools.preview_pattern.call({ ...request, snapshotId, continueUnassigned: true });
    const [fitted, bare] = review.decisionReview.hulls;
    assert.equal(review.onboardRefresh, undefined, "no sensor comparison on a blocked route");
    assert.equal(fitted.shipId, request.shipIds[0]);
    assert.equal(fitted.route, "blocked");
    assert.equal(fitted.liveDeceivers, 1);
    assert.equal(bare.shipId, request.shipIds[1]);
    assert.equal(bare.liveDeceivers, 0);
    assert.match(review.defensiveExposureBasis, /Cover, unseen threats, firing, damage and survival are not forecast/);
    reviewed = true;
    return { metadata: { sessionId: "scripted-missile-fit" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(reviewed, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick strike offers one read-only onboard comparison without changing the requested window", { timeout: 60000 }, async t => {
  const { api, before, calls, player, dir, request } = await fixture(t, { missileSensors: [1], acquisition: "schedule" });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let reviewed = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
    const read = () => tools.read_draft.call({ facet: "input" });
    const [bare, shipId] = request.shipIds;
    const single = { ...request, snapshotId, shipIds: [shipId], continueUnassigned: true };
    const { call: preview, summary, resultBytes } = tools.preview_pattern;
    const first = await preview(single);
    assert.ok(first.stageable, JSON.stringify(first.firstBlockers));
    assert.equal(first.earlierGate, undefined, "a stageable route without a material nominal crossing does not offer a comparison");
    assert.equal(first.terminalRefresh.status, "inspect-only");
    assert.equal(first.terminalRefresh.stage, undefined);
    assert.match(first.decisionReview.hulls[0].evidence, /^wide\//);
    assert.match(first.recovery, /Optional: compare onboardRefresh\.preview.*emits and may not deliver range.*does not resolve the held pass/);
    assert.deepEqual(first.next, { tool: "stage_pattern", arguments: { snapshotId, kind: "strike", proposalId: first.proposalId } });
    assert.deepEqual(first.onboardRefresh, { shipId, preview: { tool: "preview_pattern",
      arguments: { ...single, overrides: [{ shipId, terminalSensor: terminalAuto }] } } });
    assert.deepEqual(await read(), { draft: null });
    assert.deepEqual(calls.slots, [single.arriveAt], "offering the comparison runs no extra solve");

    const { draftId, hash } = await invoke(decisionBrief.missileStrike.openDraft);
    const original = await read();
    await assert.rejects(invoke(first.onboardRefresh.preview), error => error.issues?.[0]?.code === "DRAFT_HAS_EDITS");
    const args = { ...request, snapshotId, arriveAt: 45, arriveBy: request.arriveAt, continueUnassigned: true,
      overrides: [{ shipId: bare, fallbackLegs: [{ mode: "coast", duration: 60 }] }, { shipId, arrivalOffsetSeconds: 5 }] };
    const base = await preview({ ...args, draftId });
    const bound = await preview({ ...args, draftId, proposalId: base.proposalId });
    assert.ok(bound.arriveAt > args.arriveAt, "the solved retry epoch differs from the requested earliest epoch");
    const large = { ...bound, slots: bound.slots.map(slot => ({ ...slot, trace: "x".repeat(resultBytes) })) };
    const compact = new (require("../officer-context.cjs").ResultStore)().publish(large, resultBytes, summary(large, resultBytes));
    assert.ok(compact.compacted);
    assert.deepEqual(compact.next, bound.next);
    assert.equal(compact.recovery, bound.recovery);
    const overrides = [args.overrides[0], { ...args.overrides[1], terminalSensor: terminalAuto }];
    assert.deepEqual(compact.onboardRefresh, { shipId, preview: { tool: "preview_pattern",
      arguments: { ...args, draftId, draftHash: hash, overrides } } });
    const alternative = await invoke(compact.onboardRefresh.preview);
    assert.ok(alternative.stageable, JSON.stringify(alternative.firstBlockers));
    assert.deepEqual(alternative.timeChoice.triedAt, bound.timeChoice.triedAt);
    assert.deepEqual(alternative.continuedShipIds, bound.continuedShipIds);
    assert.deepEqual(alternative.slots[0], bound.slots[0]);
    const { terminalSensor, sensorDueAt, ...unchanged } = alternative.slots[1];
    assert.deepEqual({ terminalSensor, sensorDueAt }, { terminalSensor: terminalAuto, sensorDueAt: bound.arriveAt + 5 });
    assert.deepEqual(unchanged, bound.slots[1], "only the proposed posture differs, not the held forecast");
    assert.equal(alternative.onboardRefresh, undefined, "the only fitted missile is already scheduled");
    assert.equal(alternative.recovery, undefined);
    assert.deepEqual(await read(), original);
    assert.deepEqual((await api()).own, before.own);
    await assert.rejects(invoke(bound.next), error => error.issues?.[0]?.code === "STRIKE_STALE");
    await invoke(alternative.next);
    await assert.rejects(invoke(compact.onboardRefresh.preview), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
    reviewed = true;
    return { metadata: { sessionId: "scripted-onboard-comparison" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(reviewed, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
  assert.equal((await api()).submitted, false);
});

test("provider can compare and stage one exact earlier quick gate from incomplete nominal samples", { timeout: 60000 }, async t => {
  const { api, before, calls, player, dir, request } = await fixture(t, {
    laserOpposition: "incomplete-at-start", missileSensors: [1], acquisition: "available",
  });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let reviewed = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }, { signal }) {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const { tool, arguments: open } = decisionBrief.missileStrike.openDraft;
    const { draftId, hash: draftHash } = await tools[tool].call(open);
    const read = () => tools.read_draft.call({ draftId, facet: "input" });
    const originalDraft = await read();
    const [north, south] = request.shipIds;
    const overrides = [{ shipId: north, axisRad: Math.PI / 2, fallbackLegs: [{ mode: "coast", duration: 65 }] },
      { shipId: south, arrivalOffsetSeconds: 5, terminalSensor: terminalAuto }];
    const args = { ...request, snapshotId, draftId, draftHash, arriveAt: 150, arriveBy: 175, overrides };
    const bridge = await require("../officer-acp.cjs").serveTools(tools, signal, 12);
    let id = 0;
    const invoke = async ({ tool: name, arguments: args }) => {
      const { result } = await (await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }) })).json();
      assert.equal(result.isError, undefined, result.content[0].text);
      return result.content[0].text;
    };
    try {
      const wide = JSON.parse(await invoke({ tool: "preview_pattern", arguments: {
        ...args, toleranceSeconds: 90, continueUnassigned: true,
      } }));
      assert.ok(wide.stageable && wide.decisionReview.preTerminalLaser.affectedSlots > 0);
      assert.equal(wide.earlierGate, undefined, "no distinct earlier window fits before this one");
      const blocked = JSON.parse(await invoke({ tool: "preview_pattern", arguments: args }));
      assert.equal(blocked.stageable, true);
      assert.ok(blocked.awaitingOrders.length);
      assert.equal(blocked.next.tool, "stage_pattern");
      const initialText = await invoke({ tool: "preview_pattern", arguments: { ...args, continueUnassigned: true } });
      const initial = JSON.parse(initialText);
      assert.ok(initial.stageable);
      assert.equal(initial.decisionReview.preTerminalLaser.affectedSlots, 2);
      assert.match(initial.decisionReview.preTerminalLaser.review, /2 nominally inside at planning start t0 \(150–155 s\); 2 not fully assessed/);
      assert.deepEqual(calls.slots, [150, 150, 150, 150], "publishing the optional action does not solve the earlier gate");
      assert.match(initial.earlierGate.review, /may not solve.*laser leads and held passes.*No cover or survival forecast/);
      assert.match(initial.earlierGate.review, /Incomplete.*lead is not exposure duration/);
      const { arriveBy, ...exact } = args;
      assert.deepEqual(initial.earlierGate.preview, { tool: "preview_pattern", arguments: {
        ...exact, arriveAt: 120, continueUnassigned: true, proposalId: initial.proposalId,
      } });
      assert.ok(initial.terminalRefresh, "optional timing does not displace refresh");
      const comparisonText = await invoke(initial.earlierGate.preview), comparison = JSON.parse(comparisonText);
      assert.ok(comparison.stageable, JSON.stringify(comparison.firstBlockers));
      assert.equal(comparison.comparisonOf, initial.proposalId);
      assert.equal(comparison.earlierGate, undefined, "a comparison does not offer a chain of earlier forecasts");
      assert.deepEqual(comparison.timeChoice.triedAt, [120]);
      assert.deepEqual(comparison.slots.map(({ arriveAt }) => arriveAt), [120, 125]);
      assert.deepEqual(comparison.decisionReview.hulls.map(row => row.shipId), request.shipIds);
      assert.match(comparison.decisionReview.preTerminalLaser.review, /lead before forecast terminal/);
      assert.deepEqual(calls.slots, [150, 150, 150, 150, 120, 120]);
      const repeated = JSON.parse(await invoke(initial.earlierGate.preview));
      assert.equal(repeated.proposalId, comparison.proposalId);
      assert.deepEqual(calls.slots, [150, 150, 150, 150, 120, 120], "repeating the bound comparison does not run another solve");
      assert.deepEqual(await read(), originalDraft);
      const untouched = await api();
      assert.equal(untouched.submitted, false);
      assert.deepEqual(untouched.own, before.own);
      const staged = JSON.parse(await invoke(comparison.next));
      assert.deepEqual(staged.strikeReview.decisionCheckpoint, comparison.decisionReview);
      assert.equal((await tools.validate_draft.call({ draftId, snapshotId })).valid, true);
      await assert.rejects(tools.preview_pattern.call(initial.earlierGate.preview.arguments), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
      t.diagnostic(`Provider previews: ${Buffer.byteLength(initialText)} bytes original; ${Buffer.byteLength(comparisonText)} bytes comparison`);
      reviewed = true;
    } finally { await bridge.close(); }
    return { metadata: { sessionId: "scripted-earlier-quick-gate" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(reviewed, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
  assert.equal((await api()).submitted, false);
});

test("repeating a blocked earlier gate retains its assessment and the original stage action", { timeout: 60000 }, async t => {
  const { api, calls, player, dir, request } = await fixture(t, {
    laserOpposition: "incomplete-at-start", missileSensors: [1], missileStandoffKm: 1900,
  });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let reviewed = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
    const initial = await tools.preview_pattern.call({ ...request, snapshotId, arriveAt: 120, continueUnassigned: true });
    assert.ok(initial.stageable, JSON.stringify(initial.firstBlockers));
    assert.equal(initial.decisionReview.preTerminalLaser.affectedSlots, 2);
    assert.match(initial.decisionReview.preTerminalLaser.review, /2 nominally inside at planning start t0 \(120 s\); 2 not fully assessed/);
    assert.equal(initial.earlierGate.arriveAt, 90);
    const first = await invoke(initial.earlierGate.preview);
    assert.equal(first.stageable, false);
    assert.ok(first.slots.some(row => !row.flight && row.issue), "exercises the unresolved trial, not only a later validation failure");
    assert.deepEqual(first.awaitingOrders, []);
    assert.deepEqual(first.continuedShipIds, initial.continuedShipIds);
    assert.equal(first.comparisonOf, initial.proposalId);
    assert.deepEqual(calls.slots, [120, 120, 90, 90]);
    assert.deepEqual(await invoke(initial.earlierGate.preview), first);
    assert.deepEqual(calls.slots, [120, 120, 90, 90]);
    assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
    const staged = await invoke(initial.next);
    assert.deepEqual(staged.strikeReview.decisionCheckpoint, initial.decisionReview);
    reviewed = true;
    return { metadata: { sessionId: "scripted-blocked-earlier-quick-gate" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(reviewed, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
  assert.equal((await api()).submitted, false);
});

test("an accepted quick strike switches only the opted-in dart at its planned SYSTEM exchange", { timeout: 60000 }, async t => {
  let retaskShipId, systemEntry;
  const { api, other, before, request, dir, player, calls } = await fixture(t, { missileSensors: [0, 1], passiveSupport: true, retainCapture: true,
    timeLimit: 181, onAdvance(w) {
      if (w.time !== 120 || !retaskShipId) return;
      const ship = w.ships.find(row => row.id === retaskShipId);
      const slot = w.strikes.instances.flatMap(instance => instance.slots).find(row => row.shipId === retaskShipId);
      systemEntry = { sensor: structuredClone(ship.systems.sensor), flight: structuredClone(ship.flight),
        slot: slot && { status: slot.status, reason: slot.reason },
        owners: [...(MissionLedger.issued(w, ship)?.values() || [])]
          .map(owner => ({ ownerKind: owner.ownerKind, expiry: owner.expiry })) };
    } });
  const [dart, sibling] = request.shipIds;
  const sensor = (view, shipId) => view.own.find(ship => ship.id === shipId).systems.sensor;
  const envelope = { snapshotId: "terminal-sensor", draftId: "strike", draftRevision: 1, turn: before.turn,
    boundaryRevision: before.boundaryRevision, command: { duration: 60, groups: [] } };
  const preview = overrides => api("pattern", { ...envelope, request: { ...request, continueUnassigned: true, overrides } });
  const override = { shipId: dart, arrivalOffsetSeconds: 5.2 };
  const cold = await preview([override]);
  const validation = async command => api("validate", { turn: before.turn, phase: "orders", command });
  const refreshWarning = (result, shipId) => result.warnings.find(w =>
    w.code === "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED" && w.shipId === shipId);
  const ordinary = await validation(continueUnchanged(before, { ...envelope.command,
    groups: cold.slots.map(({ shipId, flight }) => ({ shipIds: [shipId], flight, systems: { surfaceAvoidance: true } })) }));
  assert.equal(ordinary.valid, true);
  const ordinaryWarning = refreshWarning(ordinary, dart);
  assert.equal(ordinaryWarning.scheduledSensor, undefined);
  assert.equal(ordinaryWarning.correctiveEdit.field, "systems.sensor");
  assert.equal(ordinaryWarning.receivers.find(row => row.shipId === dart).sensors[0].correctivePatch.active, true);
  const review = await preview([{ ...override, terminalSensor: terminalAuto }]);
  assert.ok(review.stageable, JSON.stringify(review));
  const plannedAt = request.arriveAt + override.arrivalOffsetSeconds;
  assert.equal(review.slots[0].terminalSensor, terminalAuto);
  assert.equal(review.slots[0].sensorDueAt, plannedAt);
  assert.equal(review.slots[0].posture.sensor.active, false);
  assert.deepEqual(review.slots[1], cold.slots[1]);
  const { terminalSensor, sensorDueAt, ...remaining } = review.slots[0];
  assert.deepEqual(remaining, cold.slots[0], "opt-in does not change flight, delivered evidence or terminal forecast");
  assert.deepEqual((await api()).own, before.own);
  const staged = await api("pattern", { ...envelope, request: { kind: "stage-strike", proposalId: review.proposalId } });
  assert.deepEqual({ terminalSensor: staged.assignments[0].terminalSensor, sensorDueAt: staged.assignments[0].sensorDueAt },
    { terminalSensor, sensorDueAt });
  assert.equal(staged.assignments[1].terminalSensor, undefined);
  const input = { turn: before.turn, command: { ...(staged.command ?? envelope.command), patternStrike: staged.token } };
  const assessed = await validation(input.command);
  assert.equal(assessed.valid, true);
  const warning = refreshWarning(assessed, dart);
  assert.deepEqual(warning.scheduledSensor, { slotKey: review.slots[0].slotKey, terminalSensor, sensorDueAt });
  assert.equal(warning.contactId, ordinaryWarning.contactId);
  assert.equal(warning.legIndex, ordinaryWarning.legIndex);
  assert.equal(warning.blocking, false);
  assert.match(warning.message, /excludes the scheduled retask, its aperture and future returns.*does not say current evidence is absent/);
  assert.match(warning.recovery, /unstage and re-preview/);
  assert.equal(warning.correctiveEdit, undefined);
  const receiver = warning.receivers.find(row => row.shipId === dart);
  assert.equal(receiver.contactId, warning.contactId);
  assert.equal(receiver.sensors[0].status, "passive-only");
  assert.equal(receiver.sensors[0].correctivePatch, undefined);
  const independent = row => !request.shipIds.includes(row.shipId);
  assert.deepEqual(warning.receivers.filter(independent), ordinaryWarning.receivers.filter(independent));
  assert.deepEqual(refreshWarning(assessed, sibling), refreshWarning(ordinary, sibling));
  const accepted = await api("orders", input);
  assert.equal(accepted.submitted, true);
  assert.ok(accepted.ownPending.groups.every(group => !group.systems?.sensor), "posture lives in the existing one-shot, not flight orders");
  const advance = async (prior, alreadySealed = false) => {
    if (!alreadySealed) await api("orders", { turn: prior.turn, command: continueUnchanged(prior, envelope.command) });
    await other("orders", { turn: prior.turn, command: continueUnchanged(await other(), envelope.command) });
    let view;
    for (const deadline = Date.now() + 15000; Date.now() < deadline;) {
      view = await api();
      if (view.transitionFailure) assert.fail(JSON.stringify(view.transitionFailure));
      if (view.turn > prior.turn && view.saved) return view;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(`No new durable planning boundary: turn ${view.turn}, time ${view.time}`);
  };
  const early = await advance(before, true);
  const ownSlots = view => view.strikePlans[0].slots;
  assert.equal(early.time, 60, JSON.stringify({ phase: early.phase, outcome: early.outcome, rollout: early.rollout }));
  assert.ok(request.shipIds.every(id => !sensor(early, id).active));
  assert.ok(ownSlots(early).every(row => row.transitionAt === undefined));
  const Play = require("../play-state.js");
  const earlyReview = Play.decisionTurnBrief(Play.commander(early)).decisionBrief.activeStrikeReview;
  assert.equal(earlyReview.rows.length, 2);
  assert.ok(earlyReview.rows.every(row => row.phase === "preterminal-coast" && row.terminalStartedAt === undefined));
  const later = await advance(early);
  const [activated, passive] = ownSlots(later);
  assert.equal(activated.transitionAt, 105.5, "105.2 is off the ordinary SYSTEM exchange lattice");
  assert.equal(activated.sensorDueAt, plannedAt);
  assert.equal(activated.slotExecution.terminal.status, "active");
  assert.notEqual(activated.slotExecution.terminal.startedAt, activated.transitionAt);
  assert.equal(passive.transitionAt, undefined);
  assert.equal(sensor(later, sibling).active, false);
  const { active, mode, policy, targetId } = sensor(later, dart);
  assert.deepEqual({ active, mode, policy, targetId }, { active: true, mode: "auto", policy: "precision", targetId: null });
  const opposing = await other();
  assert.ok(opposing.strikePlans.every(plan => !plan.slots.some(row => row.shipId === dart)));
  assert.equal(Play.decisionTurnBrief(Play.commander(opposing)).decisionBrief.activeStrikeReview, undefined);

  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let reviewed = false;
  const solves = [...calls.slots];
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const review = decisionBrief.activeStrikeReview;
    const dartReview = review.rows.find(row => row.shipId === dart);
    assert.equal(dartReview.phase, "terminal-entered");
    assert.ok(Math.abs(dartReview.terminalStartedAt - activated.slotExecution.terminal.startedAt) < .001);
    assert.equal(review.rows.find(row => row.shipId === sibling).designation.launchComparison, "unknown");
    assert.equal(review.omitted, 0);
    const { decisionBrief: board, ...situation } = Play.decisionSituation(Play.commander(later));
    const raw = { ...situation, activeStrikeReview: board.activeStrikeReview, pad: "x".repeat(4096) };
    const { ResultStore } = require("../officer-context.cjs");
    const compact = new ResultStore().publish(raw, 4096, tools.situation.summary(raw, 4096));
    assert.ok(compact.compacted);
    const { tool, arguments: args } = compact.activeStrikeReview.rows.find(row => row.shipId === dart).inspect;
    assert.deepEqual({ tool, arguments: args }, dartReview.inspect);
    assert.equal(args.snapshotId, snapshotId);
    const exact = await tools[tool].call(args);
    assert.equal(exact.data.rows[0].shipId, dart);
    assert.equal(exact.data.rows[0].gate.planned.at, plannedAt);
    assert.equal(exact.data.rows[0].liveReview.phase, "terminal-entered");
    assert.equal(exact.data.rows[0].terminal.startedAt, activated.slotExecution.terminal.startedAt);
    await assert.rejects(tools[tool].call({ ...args, snapshotId: earlyReview.rows[0].inspect.arguments.snapshotId }),
      error => error.issues?.[0]?.code === "DECISION_BOUNDARY_CHANGED");
    assert.deepEqual(await tools.read_draft.call({}), { draft: null });
    reviewed = true;
    return { metadata: { sessionId: "scripted-active-strike-review" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(reviewed, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
  assert.deepEqual(calls.slots, solves, "review and inspection did not run another route forecast");
  assert.equal((await api()).submitted, false);

  retaskShipId = dart;
  const localTarget = later.contacts.find(contact => contact.id === warning.contactId);
  assert.ok(localTarget, `expected delivered local target ${warning.contactId}`);
  const retask = continueUnchanged(later, { duration: 60, groups: [{ shipIds: [dart], systems: { sensor: {
    mode: "track", targetId: localTarget.id, active: true, width: .3,
  } } }] });
  const retaskValidation = await api("validate", { turn: later.turn, phase: "orders", command: retask });
  assert.equal(retaskValidation.valid, true, JSON.stringify(retaskValidation));
  assert.equal((await api("orders", { turn: later.turn, command: retask })).submitted, true);
  const resolved = await advance(later, true);
  assert.equal(resolved.time, 180);
  assert.ok(systemEntry, "native SYSTEM reaches the accepted t120 boundary");
  assert.equal(systemEntry.sensor.mode, "track");
  assert.equal(systemEntry.sensor.targetId, localTarget.id);
  assert.equal(systemEntry.sensor.active, true);
  assert.equal(systemEntry.sensor.width, .3);
  assert.ok(systemEntry.owners.some(owner => owner.ownerKind === "strike" && owner.expiry === undefined),
    "the accepted active strike remains a non-response mission owner during the retask");
  assert.deepEqual(systemEntry.flight, later.own.find(ship => ship.id === dart).flight,
    "a systems-only retask must not replace the active strike flight");
  assert.deepEqual(systemEntry.slot, { status: "deviated", reason: "posture-amended" });
  assert.equal(resolved.strikePlans[0].instanceId, later.strikePlans[0].instanceId);
  assert.ok(resolved.strikePlans[0].slots.some(row => row.slotKey === activated.slotKey),
    "the explicit sensor posture amendment retains the same strike plan and slot");
  const retasked = resolved.own.find(ship => ship.id === dart);
  assert.deepEqual({ mode: retasked.systems.sensor.mode, targetId: retasked.systems.sensor.targetId,
    active: retasked.systems.sensor.active, width: retasked.systems.sensor.width },
  { mode: "track", targetId: localTarget.id, active: true, width: .3 });
});

test("compact commander validation retains exact scheduled sensor review and the bound optional unstage call", { timeout: 60000 }, async t => {
  const { player, dir, request } = await fixture(t, { missileSensors: [0], passiveSupport: true });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let reviewed = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const [shipId] = request.shipIds, arrivalOffsetSeconds = 5.2;
    const preview = await tools.preview_pattern.call({ ...request, snapshotId, continueUnassigned: true,
      overrides: [{ shipId, arrivalOffsetSeconds, terminalSensor: terminalAuto }] });
    assert.ok(preview.stageable, JSON.stringify(preview));
    const staged = await tools[preview.next.tool].call(preview.next.arguments);
    const binding = { draftId: staged.draftId, snapshotId };
    const validated = await tools.validate_draft.call(binding);
    assert.equal(validated.valid, true);
    assert.equal(validated.commitOccurred, false);
    const { sensorRefresh, unstage } = validated.strikeReview;
    assert.deepEqual(staged.strikeReview.sensorRefresh, sensorRefresh);
    assert.equal(sensorRefresh.code, "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED");
    assert.deepEqual(sensorRefresh.slots, [{ shipId, contactId: preview.decisionReview.hulls[0].localContactId, legIndex: 2,
      slotKey: preview.slots[0].slotKey, terminalSensor: terminalAuto, sensorDueAt: request.arriveAt + arrivalOffsetSeconds }]);
    assert.match(sensorRefresh.message, /excludes the scheduled retask, its aperture and future returns/);
    assert.deepEqual(unstage, { tool: "stage_pattern", arguments: { ...binding, hash: staged.hash, action: "unstage" } });
    const { summary, resultBytes } = tools.validate_draft;
    const results = new (require("../officer-context.cjs").ResultStore)();
    validated.padding = "x".repeat(resultBytes);
    const compact = results.publish(validated, resultBytes, summary(validated, resultBytes));
    assert.ok(compact.compacted && Buffer.byteLength(JSON.stringify(compact)) <= resultBytes);
    assert.deepEqual(compact.strikeReview.sensorRefresh, sensorRefresh);
    assert.deepEqual(compact.strikeReview.unstage, unstage);
    assert.deepEqual((await tools.read_draft.call({ draftId: binding.draftId })).strikeReview.sensorRefresh, sensorRefresh);
    const retained = await tools.read_draft.call({ draftId: binding.draftId, facet: "validation" });
    const recorded = retained.review.warnings.find(w => w.code === sensorRefresh.code).ships.find(w => w.shipId === shipId);
    const { slotKey, terminalSensor, sensorDueAt } = sensorRefresh.slots[0];
    assert.deepEqual(recorded.scheduledSensor, { slotKey, terminalSensor, sensorDueAt });
    await tools[unstage.tool].call(unstage.arguments);
    const unstaged = await tools.read_draft.call({ draftId: binding.draftId, facet: "validation" });
    assert.equal(unstaged.review, null);
    reviewed = true;
    return { metadata: { sessionId: "scripted-staged-sensor-review" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(reviewed, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick and explicit strike baselines cloak inward from opposite approach sectors", async t => {
  for (const quick of [true, false]) await t.test(quick ? "quick missile" : "explicit missile and probe", async t => {
    let applied, overrideWorld;
    const { api, other, before, request } = await fixture(t, { cloak: [0, 1], onAdvance(w) {
      applied = request.shipIds.map(id => {
        const ship = w.ships.find(s => s.id === id);
        return { settings: { ...ship.systems.deceiver },
          signals: ship.inventory.map(m => w.moduleHistory[m.id].at(-1)) };
      });
      if (!quick) overrideWorld = S.clone(w);
    } });
    const [north, south] = request.shipIds;
    const axes = [Math.PI / 2, -Math.PI / 2 + .05];
    const headings = [-Math.PI / 2, Math.PI / 2 + .05];
    const choice = quick ? { ...request, overrides: [{ shipId: south, axisRad: axes[1], arrivalOffsetSeconds: 5 }] } :
      { kind: "strike", target: request.target, arriveAt: request.arriveAt, toleranceSeconds: 10,
        gateRadiusKm: 180, solveAll: true, slots: [north, south].map((shipId, i) => ({
          shipId, slotKey: `wing-${i}`, axisRad: axes[i], axisToleranceRad: .5, arrivalOffsetSeconds: i * 5,
          timedMark: { kind: "sector-gate" }, role: i ? "feint" : "cold-striker", baselinePresetKey: i ? "probe" : "missile",
        })) };
    const command = { duration: 60, groups: [], continue: before.own.filter(s => !request.shipIds.includes(s.id)).map(s => s.id) };
    const envelope = { snapshotId: "cloak", draftId: "strike", draftRevision: 1, turn: before.turn,
      boundaryRevision: before.boundaryRevision, command };
    if (!quick) {
      const jamOnly = { ...choice, slots: [{ ...choice.slots[1], baselinePresetKey: "jam-on" }] };
      const { slots: [jam] } = await api("pattern", { ...envelope, request: jamOnly });
      const { effect, allocation, heading } = jam.posture.deceiver;
      assert.deepEqual({ effect, allocation, heading }, { effect: "jam", allocation: "manual", heading: headings[1] });
    }
    const preview = await api("pattern", { ...envelope, request: choice });
    assert.ok(preview.stageable, JSON.stringify(preview));
    assert.deepEqual(preview.slots.map(s => s.arriveAt), [100, 105]);
    function assertPosture(posture, i) {
      const { mode, effect, allocation, signalTargetId, heading } = posture;
      assert.deepEqual({ mode, effect, allocation, signalTargetId },
        { mode: "fixed", effect: "conceal", allocation: "cloak-vessel", signalTargetId: "self" });
      assert.ok(Math.abs(heading - headings[i]) < 1e-10, `bearing ${heading} vs ${headings[i]}`);
    }
    preview.slots.forEach((slot, i) => assertPosture(slot.posture.deceiver, i));
    const { token, command: stagedCommand, assignments } = await api("pattern", { ...envelope,
      request: { kind: "stage-strike", proposalId: preview.proposalId } });
    assignments.forEach((slot, i) => assertPosture(slot.posture.deceiver, i));
    const input = { turn: before.turn, command: { ...(stagedCommand ?? command), patternStrike: token } };
    assert.equal((await api("validate", { ...input, phase: "orders" })).valid, true);
    assert.equal((await api("orders", input)).submitted, true);
    const opposing = await other();
    await other("orders", { turn: before.turn, command: continueUnchanged(opposing, { duration: 60, groups: [] }) });
    let boundary = await api();
    for (const deadline = Date.now() + 15000; !(boundary.turn > before.turn && boundary.saved) && Date.now() < deadline;) {
      if (boundary.transitionFailure) assert.fail(JSON.stringify(boundary.transitionFailure));
      await new Promise(resolve => setTimeout(resolve, 20));
      boundary = await api();
    }
    assert.ok(boundary.turn > before.turn && boundary.saved, "expected durable boundary");
    const target = before.contacts.find(c => c.id === request.target.contactId);
    const aperture = { heading: 0, width: 2 * Math.PI }, law = S.matchLaw({ rulesVersion: 21 }).spectralLaw;
    applied.forEach(({ settings, signals }, i) => {
      assertPosture(settings, i);
      assert.equal(settings.width, .7);
      const { groupId, x, y } = signals[0];
      const inward = S.spectralField({ x: target.x, y: target.y, side: "b" }, aperture, signals, law);
      const rear = S.spectralField({ x: 2 * x - target.x, y: 2 * y - target.y, side: "b" }, aperture, signals, law);
      assert.ok(inward.targets.get(groupId)?.T[S.Spectral.BAND.warhead] < 1);
      assert.equal(rear.targets.has(groupId), false);
    });
    if (quick) return;
    const custom = { mode: "fixed", heading: .3, width: .9 };
    const edit = continueUnchanged(before, { duration: 60, groups: [{ shipIds: [north], systems: { deceiver: custom } }] });
    S.restoreStrikePlans(overrideWorld);
    S.applyCommands(overrideWorld, "a", edit, { captain: true, assess: false, combatWarnings: false, diagnostics: false });
    const { mode, heading, width } = overrideWorld.ships.find(s => s.id === north).systems.deceiver;
    assert.deepEqual({ mode, heading, width }, custom);
  });
});

test("quick Rime terminal block offers a separate bound solved-wing comparison, not a new axis", { timeout: 60000 }, async t => {
  const { api, before, player, dir, request, calls } = await fixture(t, { terrainOffsetKm: 1500 });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, model: "scripted", experiment: false });
  let finished = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
    const [lead, wing] = request.shipIds, bodyId = "planet-4-moon-1";
    const { call: preview, summary, resultBytes } = tools.preview_pattern;
    const initial = { ...request, snapshotId, continueUnassigned: true };
    const baseline = await preview(initial);
    assert.equal(baseline.stageable, false);
    assert.ok(baseline.slots.every(slot => Math.abs(slot.gate?.at - 100) < .01));
    assert.deepEqual(baseline.decisionReview.hulls.map(({ shipId, route, phase, code }) => [shipId, route, phase, code]),
      [[lead, "blocked", "terminal", "PREDICTED_SURFACE_IMPACT"], [wing, "locally-solved", undefined, undefined]]);
    assert.equal(baseline.terrainRetry, undefined);
    assert.equal(baseline.exitRetry, undefined);
    assert.deepEqual(baseline.next, { tool: "inspect", arguments: { snapshotId, kind: "map", facet: "bodies", id: bodyId } });
    assert.deepEqual(baseline.terminalSubset.preview, { tool: "preview_pattern", arguments: { ...initial, shipIds: [wing] } });
    assert.deepEqual(calls.slots, [100, 100], "the optional call does not run a solve");

    const blocked = baseline.slots[0];
    const pass = blocked.terminalForecast.estimatedPass;
    assert.equal(blocked.validationIssue.bodyId, bodyId);
    assert.ok(blocked.validationIssue.predictedTime > blocked.gate.at && pass.missKm < 1);
    const small = await preview({ ...initial, overrides: [{ shipId: lead, axisRad: blocked.axisRad + .05 }] });
    assert.equal(small.slots[0].validationIssue.legIndex, 2);
    assert.equal(small.slots[0].validationIssue.bodyId, bodyId);
    const wider = await preview({ ...initial, overrides: [{ shipId: lead, axisRad: blocked.axisRad - .25 }] });
    assert.equal(wider.stageable, true);
    assert.equal(wider.slots[0].terminalForecast.qualification.cvPass.nominal, "outside-effect-radius");
    assert.ok(wider.slots[0].terminalForecast.estimatedPass.missKm > 600);
    assert.deepEqual(wider.slots[1].flight, baseline.slots[1].flight);
    assert.deepEqual(wider.slots[1].terminalForecast, baseline.slots[1].terminalForecast);
    assert.equal(wider.terminalSubset, undefined);
    const mixed = await preview({ ...initial, overrides: [{ shipId: wing, fallbackLegs: [
      { mode: "burn", heading: -Math.PI / 2, power: 1, duration: 90 }, { mode: "coast", duration: 120 },
    ] }] });
    assert.deepEqual(mixed.firstBlockers.map(row => [row.shipId, row.phase]), [[lead, "terminal"], [wing, "fallback"]]);
    assert.equal(mixed.terminalSubset, undefined);
    const onlyBlocked = await preview({ ...initial, shipIds: [lead] });
    assert.equal(onlyBlocked.slots[0].validationIssue.legIndex, 2);
    assert.equal(onlyBlocked.terminalSubset, undefined);

    const { draftId, hash: draftHash } = await invoke(decisionBrief.missileStrike.openDraft);
    const readDraft = () => tools.read_draft.call({ draftId, facet: "input" });
    const unchanged = await readDraft();
    const wingOverride = { shipId: wing, arrivalOffsetSeconds: -45 };
    const timed = await preview({ ...initial, draftId, arriveAt: 70, arriveBy: 110,
      overrides: [{ shipId: lead, fallbackLegs: [{ mode: "coast", duration: 90 }] }, wingOverride] });
    assert.ok(timed.arriveAt > 70 && timed.arriveAt < 110, JSON.stringify(timed.timeChoice));
    assert.ok(timed.terminalSubset, JSON.stringify({ arriveAt: timed.arriveAt, blockers: timed.firstBlockers }));
    assert.deepEqual(timed.next, baseline.next);
    assert.deepEqual(timed.terminalSubset.preview, { tool: "preview_pattern", arguments: { ...initial,
      draftId, draftHash, shipIds: [wing], arriveAt: timed.arriveAt, arriveBy: 110, overrides: [wingOverride] } });
    const large = { ...timed, slots: timed.slots.map(slot => ({ ...slot, diagnostics: "x".repeat(resultBytes) })) };
    const compact = new (require("../officer-context.cjs").ResultStore)().publish(large, resultBytes, summary(large, resultBytes));
    assert.ok(compact.compacted);
    assert.deepEqual(compact.terminalSubset, timed.terminalSubset);
    assert.deepEqual(compact.next, timed.next);
    const smaller = await invoke(compact.terminalSubset.preview);
    assert.notEqual(smaller.proposalId, timed.proposalId);
    assert.ok(smaller.stageable, JSON.stringify(smaller.firstBlockers));
    assert.equal(smaller.slots[0].arriveAt, timed.arriveAt + wingOverride.arrivalOffsetSeconds);
    assert.ok(smaller.continuedShipIds.includes(lead), "preserve the original explicit continuation choice");
    assert.equal(smaller.terminalSubset, undefined);
    assert.deepEqual(await readDraft(), unchanged);
    const accepted = await api();
    assert.equal(accepted.submitted, false);
    assert.deepEqual(accepted.own, before.own);
    await tools.orders.call({ draftId, snapshotId, stage: true,
      changes: [{ actions: [{ action: "rollout", duration: 600 }] }] });
    await assert.rejects(invoke(compact.terminalSubset.preview), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
    finished = true;
    return { metadata: { sessionId: "scripted-rime-terminal-subset" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick Rime terminal subset does not cover other surface phases", { timeout: 60000 }, async t => {
  for (const [terrainOffsetKm, phase] of [[1100, "approach"], [2100, "fallback"]]) await t.test(phase, async t => {
    const { player, dir, request } = await fixture(t, { terrainOffsetKm });
    const Player = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await Player.initialize({ dir: controller, playerFile, model: "scripted", experiment: false });
    let finished = false;
    const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const result = await tools.preview_pattern.call({ ...request, snapshotId, continueUnassigned: true });
      assert.equal(result.stageable, false);
      assert.equal(result.firstBlockers[0].phase, phase);
      assert.equal(result.firstBlockers[0].bodyId, "planet-4-moon-1");
      if (phase === "approach") assert.equal(result.slots[0].terminalForecast.issue.legIndex, 2);
      assert.equal(result.terminalSubset, undefined);
      finished = true;
      return { metadata: { sessionId: `scripted-rime-no-terminal-subset-${phase}` } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
  });
});

test("Rime 1 blocks only the default fallback; an ordinary reviewed powered exit clears it", async t => {
  const { api, other, before, request } = await fixture(t, { terrainOffsetKm: 2100, laserOpposition: "after-arm" });
  const command = { duration: 60, groups: [] };
  const envelope = { snapshotId: "rime", draftId: "timed", draftRevision: 1, turn: before.turn,
    boundaryRevision: before.boundaryRevision, command };
  const review = await api("pattern", { ...envelope, request: { ...request, continueUnassigned: true } });
  assert.equal(review.stageable, false);
  const [blocked, clear] = review.slots;
  assert.ok(Math.abs(blocked.gate.at - 100) < .01);
  assert.ok(blocked.terminalForecast.estimatedPass.missKm < 1);
  assert.equal(blocked.terminalForecast.status, "coast-fallback");
  assert.equal(blocked.terminalForecast.fallbackAt, 280);
  assert.equal(blocked.exitForecast.status, "blocked");
  assert.equal(blocked.status, "fallback-blocked");
  assert.equal(blocked.validationIssue.code, "PREDICTED_SURFACE_IMPACT");
  assert.equal(blocked.validationIssue.legIndex, 3);
  assert.equal(blocked.validationIssue.bodyId, "planet-4-moon-1");
  assert.match(blocked.validationIssue.recovery, /overrides\[\]\.fallbackLegs/);
  assert.ok(blocked.validationIssue.predictedTime > 310 && blocked.validationIssue.predictedTime < 320);
  assert.equal(clear.terminalForecast.status, "coast-fallback");
  await assert.rejects(api("pattern", { ...envelope, request: { kind: "stage-strike", proposalId: review.proposalId } }),
    e => e.issues?.[0]?.bodyId === "planet-4-moon-1");

  const exit = [{ mode: "burn", heading: Math.PI / 2, power: 1, duration: 60 }, { mode: "coast", duration: 60 }];
  const ordinary = { ...command, continue: review.continuedShipIds, groups: review.slots.map(row => ({
    shipIds: [row.shipId], systems: { surfaceAvoidance: true },
    flight: row === blocked ? { ...row.flight, legs: [...row.flight.legs.slice(0, 3), ...exit] } : row.flight,
  })) };
  assert.equal((await api("validate", { turn: before.turn, phase: "orders", command: ordinary })).valid, true);
  const { paths } = await api("preview", { turn: before.turn, command: ordinary, horizon: 400 });
  const path = paths.find(row => row.id === blocked.shipId);
  assert.equal(blocked.defensiveExposure.status, "outside-sampled-envelope");
  assert.equal(blocked.defensiveExposure.firstPossibleExposureAt, null);
  assert.ok(path.exposure.deliveredThreats.laser.firstPossibleExposureAt > blocked.defensiveExposure.through,
    JSON.stringify({ late: path.exposure.deliveredThreats.laser, cutoff: blocked.defensiveExposure.through }));
  assert.equal(path.surfaceAssessment.status, "clear-through-preview");
  assert.equal(path.surfaceAssessment.through, 400);
  assert.deepEqual(path.fallbacks.map(({ fromLeg, toLeg, at }) => [fromLeg, toLeg, at]), [[2, 3, 280]]);
  assert.deepEqual(path.transitions.slice(-2).map(({ index, time }) => [index, time]), [[3, 340], [4, 400]]);

  const { preview_pattern: tool } = Tools.planningPatterns({ sorties: false, strikes: true });
  const overrides = [{ shipId: blocked.shipId, fallbackLegs: exit },
    { shipId: clear.shipId, axisRad: -Math.PI / 2 + .05, arrivalOffsetSeconds: 5 }];
  const edited = { ...request, continueUnassigned: true, overrides };
  const { snapshotId, draftId } = envelope;
  assert.deepEqual(tool.decode({ snapshotId, draftId, ...edited }), { snapshotId, draftId, ...edited });
  for (const leg of [
    { ...exit[0], emergencyPower: true }, { ...exit[0], impactBodyId: "planet-4-moon-1" },
    { ...exit[1], onFailure: 4 }, { mode: "strike", contactId: request.target.contactId, timeout: 60 },
    { mode: "coast" },
  ]) assert.throws(() => tool.decode({ snapshotId, draftId, ...edited, overrides: [{ shipId: blocked.shipId, fallbackLegs: [leg] }] }));
  const call = (patch, draftRevision = 2) => api("pattern", { ...envelope, draftRevision, request: { ...edited, ...patch } });
  await assert.rejects(call({ overrides: [overrides[0], overrides[0]] }), e => e.issues?.[0]?.code === "STRIKE_OVERRIDE_HULL");
  await assert.rejects(call({ overrides: [{ shipId: before.own.find(s => !request.shipIds.includes(s.id)).id, axisRad: 0 }] }),
    e => e.issues?.[0]?.code === "STRIKE_OVERRIDE_HULL");
  await assert.rejects(call({ overrides: [{ ...overrides[0], fallbackLegs: exit.map(leg => ({ ...leg, duration: 200 })) }] }),
    e => e.issues?.[0]?.code === "STRIKE_FALLBACK_DURATION");

  const ready = await call({});
  assert.ok(ready.stageable, JSON.stringify(ready));
  const [powered, retimed] = ready.slots;
  assert.deepEqual(powered.gate, blocked.gate);
  assert.deepEqual(powered.flight.legs, ordinary.groups[0].flight.legs);
  assert.equal(powered.terminalForecast.status, "authored-fallback");
  assert.equal(powered.terminalForecast.through, 280);
  assert.deepEqual(powered.exitForecast, { status: "clear-through-preview", startedAt: 280, through: 400, requiredThrough: 400 });
  assert.equal(retimed.axisRad, overrides[1].axisRad);
  assert.equal(retimed.arriveAt, 105);
  assert.ok(Math.abs(retimed.gate.at - 105) < .01);
  assert.equal(retimed.terminalForecast.fallbackAt, 285);
  assert.deepEqual(retimed.exitForecast, { status: "clear-through-preview", startedAt: 285, through: 345, requiredThrough: 345 });
  assert.deepEqual(retimed.flight.legs.slice(2), clear.flight.legs.slice(2));
  const staged = await api("pattern", { ...envelope, draftRevision: 2, request: { kind: "stage-strike", proposalId: ready.proposalId } });
  assert.deepEqual(staged.assignments[0].exitForecast, powered.exitForecast);
  assert.equal((await api()).submitted, false);
  const input = { turn: before.turn, command: { ...(staged.command ?? command), patternStrike: staged.token } };
  assert.equal((await api("validate", { ...input, phase: "orders" })).valid, true);
  const accepted = await api("orders", input);
  assert.equal(accepted.submitted, true);
  assert.deepEqual(accepted.ownPending.groups.map(g => g.flight), ready.slots.map(row => row.flight));
  assert.deepEqual(accepted.ownPending.continue, ready.continuedShipIds);
  await other("orders", { turn: before.turn, command: continueUnchanged(await other(), command) });
  let advanced = await api();
  for (const deadline = Date.now() + 15000; advanced.resolving && Date.now() < deadline;) {
    await new Promise(resolve => setTimeout(resolve, 20));
    advanced = await api();
  }
  assert.equal(advanced.turn, before.turn + 1);
  const active = advanced.own.find(ship => ship.id === powered.shipId);
  assert.deepEqual(active.flight.legs, powered.flight.legs);
});

test("authored exit must clear terrain past the default coast and cannot claim a clipped forecast", async t => {
  for (const timeLimit of [undefined, 345]) await t.test(timeLimit ? "match limit" : "second leg impact", async t => {
    const { api, before, request } = await fixture(t, { terrainOffsetKm: 2500, timeLimit });
    const envelope = { snapshotId: "rime-long", draftId: "timed", draftRevision: 1, turn: before.turn,
      boundaryRevision: before.boundaryRevision, command: { duration: 60, groups: [] } };
    const quick = { ...request, shipIds: [request.shipIds[0]], continueUnassigned: true };
    const defaultRoute = await api("pattern", { ...envelope, request: quick });
    assert.ok(defaultRoute.stageable, JSON.stringify(defaultRoute));
    assert.deepEqual(defaultRoute.slots[0].flight.legs[3], { mode: "coast", duration: 60 });
    const edited = { ...quick, overrides: [{ shipId: quick.shipIds[0],
      fallbackLegs: [{ mode: "coast", duration: 30 }, { mode: "coast", duration: 90 }] }] };
    const review = await api("pattern", { ...envelope, request: edited, draftRevision: 2 });
    const [slot] = review.slots;
    const code = timeLimit ? "STRIKE_EXIT_UNVERIFIED" : "PREDICTED_SURFACE_IMPACT";
    assert.equal(review.stageable, false);
    assert.equal(slot.terminalForecast.status, "authored-fallback");
    assert.equal(slot.terminalForecast.through, 280);
    assert.equal(slot.exitForecast.requiredThrough, 400);
    assert.equal(slot.exitForecast.status, timeLimit ? "unverified" : "blocked");
    assert.equal(slot.validationIssue.code, code);
    assert.ok(slot.exitForecast.through > 340);
    if (!timeLimit) {
      assert.equal(slot.validationIssue.legIndex, 4);
      assert.equal(slot.validationIssue.bodyId, "planet-4-moon-1");
    } else assert.equal(slot.exitForecast.through, timeLimit);
    await assert.rejects(api("pattern", { ...envelope, draftRevision: 2,
      request: { kind: "stage-strike", proposalId: review.proposalId } }), e => e.issues?.[0]?.code === code);
  });
});

test("one bounded preview repairs a rated-boost gate miss, then stages the same ordinary routes", async t => {
  const { api, before, request, calls } = await fixture(t, { missileSensors: [1] });
  const { preview_pattern: tool } = Tools.planningPatterns({ sorties: false, strikes: true });
  const envelope = { snapshotId: "gate-window", draftId: "time-choice", draftRevision: 1, turn: before.turn,
    boundaryRevision: before.boundaryRevision, command: { duration: 60, groups: [] } };
  const preview = (patch, draftId = envelope.draftId) =>
    api("pattern", { ...envelope, draftId, request: { ...request, arriveAt: 45, continueUnassigned: true, ...patch } });

  const exact = await preview({}, "exact-only");
  assert.equal(exact.stageable, false);
  assert.deepEqual(exact.timeChoice.triedAt, [45]);
  assert.ok(exact.slots.every(s => s.issue?.actual.ratedBoostMiss));
  assert.ok(exact.slots.every(s => s.defensiveExposure.status === "no-horizon" &&
    s.defensiveExposure.through === null && s.defensiveExposure.unassessedSeconds === null));
  assert.ok(exact.timeChoice.suggestedAt > 45 && exact.timeChoice.suggestedAt <= request.arriveAt);
  const deadline = request.arriveAt;
  assert.equal(tool.decode({ ...request, arriveBy: deadline, snapshotId: envelope.snapshotId, draftId: envelope.draftId }).arriveBy, deadline);
  await assert.rejects(preview({ arriveBy: 45 }), error => error.issues?.[0]?.path === "arriveBy");

  const validationBefore = calls.validation;
  calls.slots.length = 0;
  const found = await preview({ arriveBy: deadline });
  assert.ok(found.stageable, JSON.stringify(found));
  assert.deepEqual(found.timeChoice.triedAt, [45, exact.timeChoice.suggestedAt]);
  assert.equal(found.arriveAt, exact.timeChoice.suggestedAt);
  assert.ok(found.arriveAt < deadline);
  assert.deepEqual(calls.slots, [45, 45, found.arriveAt, found.arriveAt]);
  assert.equal(calls.validation - validationBefore, 1, "only the selected whole route reaches ordinary validation");
  assert.equal((await api()).submitted, false);
  assert.deepEqual((await api()).own, before.own);
  const staged = await api("pattern", { ...envelope, request: { kind: "stage-strike", proposalId: found.proposalId } });
  assert.ok(staged.token);
  assert.equal(calls.validation - validationBefore, 1, "staging reuses the reviewed route");
  assert.equal((await api()).submitted, false);

  const ordinary = await preview({ arriveAt: found.arriveAt }, "exact-retry");
  assert.deepEqual(ordinary.slots, found.slots, "the selected epoch binds the same gravity/terrain/fallback routes");
  const capped = await preview({ arriveBy: 50 }, "short-deadline");
  assert.deepEqual(capped.timeChoice.triedAt, [45, 50]);
  assert.equal(capped.stageable, false);
  assert.equal(capped.arriveAt, 50);
  const alreadyValid = await preview({ arriveAt: 100, arriveBy: 120 }, "valid-first");
  assert.equal(alreadyValid.stageable, true);
  assert.deepEqual(alreadyValid.timeChoice.triedAt, [100]);
  const offset = await preview({ arriveBy: deadline,
    overrides: [{ shipId: request.shipIds[1], arrivalOffsetSeconds: 5, terminalSensor: terminalAuto }] }, "retry-offset");
  assert.ok(offset.stageable, JSON.stringify(offset));
  assert.equal(offset.timeChoice.triedAt.length, 2);
  assert.deepEqual(offset.slots.map(slot => slot.arriveAt), [offset.arriveAt, offset.arriveAt + 5]);
  assert.equal(offset.slots[0].sensorDueAt, undefined);
  assert.equal(offset.slots[1].sensorDueAt, offset.arriveAt + 5, "the posture clock uses the selected retry, not the requested one");
  assert.ok(offset.slots.every(slot => Math.abs(slot.gate.at - slot.arriveAt) < .01));
});

test("quick commander review compares rejected and viable retries and gives an executable next call", { timeout: 60000 }, async t => {
  const { api, player, dir, request, calls } = await fixture(t);
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
    const { draftId, hash } = await invoke(decisionBrief.missileStrike.openDraft);
    const binding = { draftId, snapshotId };
    const readDraft = () => tools.read_draft.call({ draftId, facet: "input" });
    const original = await readDraft();
    const args = { ...binding, ...request, arriveAt: 45, continueUnassigned: true,
      overrides: [{ shipId: request.shipIds[1], arrivalOffsetSeconds: 5 }] };
    const { call: preview, summary, resultBytes } = tools.preview_pattern;
    const exact = await preview(args);
    assert.equal(exact.stageable, false);
    assert.equal(exact.decisionReview.route, "blocked");
    assert.equal(exact.terminalRefresh, undefined);
    assert.equal(exact.timeChoice.requestedSlots, undefined);
    assert.deepEqual(exact.next, { tool: "preview_pattern", arguments: { ...args, draftHash: hash, arriveBy: exact.timeChoice.suggestedAt } });
    for (const row of exact.decisionReview.hulls) {
      assert.deepEqual([row.route, row.phase, row.code, row.recovery], ["blocked", "approach", "NO_SOLUTION_IN_SEARCH", "next"]);
      assert.equal(row.terminalAt, undefined);
      assert.equal(row.evidence, "not-sampled");
      assert.equal(row.laserVsTerminal, "unknown");
      assert.equal(row.approach.status, "not-assessed");
      assert.equal(row.heldAtEntry.status, "not-assessed");
      assert.equal(row.fallbackAt, undefined);
    }
    assert.deepEqual(calls.slots, [45, 45]);

    const capped = await preview({ ...args, arriveBy: 50 });
    assert.equal(capped.stageable, false);
    assert.equal(capped.arriveAt, 50);
    assert.deepEqual(capped.timeChoice.triedAt, [45, 50]);
    assert.deepEqual(capped.timeChoice.requestedSlots.map(s => s.arriveAt), [45, 50]);
    assert.deepEqual(capped.slots.map(s => s.arriveAt), [50, 55]);
    assert.ok(capped.timeChoice.requestedSlots.every(s => s.issue.actual.arrivalMissKm > .01 && s.issue.limit));
    assert.ok(capped.slots.every(s => s.issue.actual.arrivalMissKm > .01 && s.issue.limit));
    assert.deepEqual(capped.next, exact.next);
    assert.match(capped.recovery, /If you can extend the deadline/);
    assert.deepEqual(calls.slots, [45, 45, 50, 50]);
    assert.deepEqual(await readDraft(), original);

    const large = { ...capped, slots: capped.slots.map(row =>
      ({ ...row, issue: { ...row.issue, recovery: "x".repeat(resultBytes) } })) };
    const compact = new (require("../officer-context.cjs").ResultStore)().publish(large, resultBytes, summary(large, resultBytes));
    assert.ok(compact.compacted);
    assert.deepEqual(compact.next, capped.next);
    assert.deepEqual(compact.slots.map(s => [s.issue.actual.arrivalMissKm, s.issue.limit]),
      capped.slots.map(s => [s.issue.actual.arrivalMissKm, s.issue.limit]));
    assert.deepEqual(compact.timeChoice.requestedSlots.map(s => s.issue.actual.arrivalMissKm),
      capped.timeChoice.requestedSlots.map(s => s.issue.actual.arrivalMissKm));

    const viable = await invoke(compact.next);
    assert.ok(viable.stageable, JSON.stringify(viable));
    assert.equal(viable.arriveAt, exact.timeChoice.suggestedAt);
    assert.deepEqual(viable.decisionReview.schedule, { gateAt: viable.arriveAt, toleranceSeconds: viable.toleranceSeconds });
    assert.deepEqual(viable.decisionReview.hulls.map(row => row.offsetSeconds), [0, 5]);
    assert.deepEqual(viable.timeChoice.requestedSlots, capped.timeChoice.requestedSlots);
    assert.deepEqual(calls.slots, [45, 45, 50, 50, viable.arriveAt, viable.arriveAt], "no extra comparison solves");
    assert.deepEqual(await readDraft(), original);
    assert.deepEqual(viable.next, { tool: "stage_pattern", arguments: { ...binding, kind: "strike", proposalId: viable.proposalId } });
    await invoke(viable.next);
    assert.equal((await tools.validate_draft.call(binding)).valid, true);
    assert.equal((await api()).submitted, false);
    finished = true;
    return { metadata: { sessionId: "scripted-strike-retry-review" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick Rime gate repair preserves the request and offers refresh only for the sampled wing", { timeout: 60000 }, async t => {
  const { api, before, player, dir, request, ballast, calls } = await fixture(t, { rimeApproach: "repairable", acquisition: "available", positionSigma: 20 });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
    const { draftId, hash } = await invoke(decisionBrief.missileStrike.openDraft);
    const readDraft = () => tools.read_draft.call({ draftId, facet: "input" });
    const original = await readDraft();
    const [blockedId, wingId] = request.shipIds;
    const args = { ...request, draftId, snapshotId, arriveAt: 95, arriveBy: 115, continueUnassigned: true,
      overrides: [
        { shipId: blockedId, arrivalOffsetSeconds: 5, fallbackLegs: [{ mode: "coast", duration: 60 }] },
        { shipId: wingId, arrivalOffsetSeconds: 10, axisRad: Math.atan2(1180, 250) },
      ] };
    const { call: preview, summary, resultBytes } = tools.preview_pattern;
    const first = await preview(args);
    const [blocked, wing] = first.slots;
    const bodyId = "planet-4-moon-1";
    assert.equal(first.stageable, false);
    assert.equal(first.decisionReview.route, "blocked");
    assert.equal(blocked.issue.code, "SURFACE_BEFORE_GATE");
    assert.equal(blocked.issue.actual.bodyId, bodyId);
    assert.equal(blocked.issue.actual.legIndex, 1);
    assert.ok(blocked.issue.actual.at < blocked.arriveAt);
    assert.equal(blocked.gate, undefined);
    assert.deepEqual(first.firstBlockers, [{ shipId: blockedId, phase: "approach", code: "SURFACE_BEFORE_GATE",
      legIndex: 1, bodyId, epoch: blocked.issue.actual.at, next: first.next, recovery: first.recovery, retry: "terrainRetry.preview" }]);
    const [blockedReady, wingReady] = first.decisionReview.hulls;
    assert.deepEqual([blockedReady.route, blockedReady.phase, blockedReady.code, blockedReady.bodyId, blockedReady.blockAt, blockedReady.recovery],
      ["blocked", "approach", "SURFACE_BEFORE_GATE", bodyId, blocked.issue.actual.at, "terrainRetry.preview"]);
    assert.equal(blockedReady.pass, "not-sampled");
    assert.equal(blockedReady.terminalAt, undefined);
    assert.equal(blockedReady.approach.status, "blocked");
    assert.equal(blockedReady.approach.impactAt, blocked.issue.actual.at);
    assert.equal(blockedReady.terminalSurface.status, "not-assessed");
    assert.equal(blockedReady.fallbackSurface.status, "not-assessed");
    assert.equal(wingReady.route, "locally-solved", "a solved sibling is not whole-proposal admission");
    assert.equal(first.decisionReview.support.status, "available");
    assert.equal(wing.terminalForecast.qualification.cvPass.status, "sigma-exceeds-effect-radius");
    assert.equal(wing.terminalForecast.qualification.latch.status, "forecast-latched");
    assert.equal(wing.terminalForecast.qualification.fallback.code, "GOAL_TIMEOUT");
    assert.ok(wingReady.latchAt < wingReady.fallbackAt);
    assert.deepEqual(first.terminalRefresh.inspect.arguments,
      { snapshotId, kind: "contact", shipId: ballast.id, id: request.target.contactId, facet: "acquisition" });
    assert.equal(first.terminalRefresh.missileShipId, wingId);
    assert.match(first.terminalRefresh.scope, /proposal remains blocked for staging/);
    assert.match(first.terminalRefresh.review, /cannot clear the route/);
    assert.doesNotMatch(first.recovery, /terminalRefresh\.stage/);
    assert.equal(first.terminalRefresh.stage.arguments.draftHash, hash);
    assert.deepEqual(first.next, { tool: "inspect", arguments: { snapshotId, kind: "map", facet: "bodies", id: bodyId } });
    assert.deepEqual(calls.slots, [95, 95], "offering a new preview starts no extra solve");
    assert.equal(calls.validation, 0);

    const large = { ...first, slots: [{ ...blocked, issue: { ...blocked.issue, recovery: "x".repeat(resultBytes) } }, wing] };
    const compact = new (require("../officer-context.cjs").ResultStore)().publish(large, resultBytes, summary(large, resultBytes));
    assert.ok(compact.compacted);
    assert.deepEqual(JSON.parse(JSON.stringify(compact.slots[0].issue.actual)), blocked.issue.actual);
    assert.deepEqual(compact.firstBlockers, first.firstBlockers);
    assert.deepEqual(compact.terrainRetry, first.terrainRetry);
    assert.deepEqual(compact.terminalRefresh, first.terminalRefresh);
    const { shipId, bodyId: retryBodyId, arriveAt, preview: retry } = compact.terrainRetry;
    assert.deepEqual({ shipId, retryBodyId, arriveAt }, { shipId: blockedId, retryBodyId: bodyId, arriveAt: blocked.arriveAt });
    const axisRad = retry.arguments.overrides[0].axisRad;
    assert.notEqual(axisRad, blocked.axisRad);
    const { arriveBy, ...exactArgs } = args;
    assert.deepEqual(retry, { tool: "preview_pattern", arguments: { ...exactArgs, arriveAt: first.arriveAt, draftHash: hash, proposalId: first.proposalId,
      overrides: [{ ...args.overrides[0], axisRad }, args.overrides[1]] } });
    const pose = S.bodyPose(before.bodies, bodyId, arriveAt);
    const { x, y, vx, vy, stateAt } = first.target, dt = arriveAt - stateAt, radius = first.gateRadiusKm;
    assert.ok(Math.hypot(x + vx * dt + radius * Math.cos(axisRad) - pose.x,
      y + vy * dt + radius * Math.sin(axisRad) - pose.y) > before.bodies.find(b => b.id === bodyId).radius);
    const repaired = await invoke(retry);
    assert.ok(repaired.stageable, JSON.stringify({ issues: repaired.issues, slots: repaired.slots.map(s => [s.status, s.issue, s.validationIssue]) }));
    assert.ok(repaired.slots[0].gate);
    assert.equal(repaired.terrainRetry, undefined);
    assert.deepEqual(repaired.slots[1].flight, wing.flight);
    assert.deepEqual(repaired.slots[1].terminalForecast, wing.terminalForecast, "the unchanged wing retains its slot forecast");
    assert.deepEqual(repaired.continuedShipIds, first.continuedShipIds);
    assert.deepEqual(calls.slots, [95, 95, 95], "executing the new preview solves only the changed slot");
    assert.deepEqual(await readDraft(), original);

    const edit = await invoke(first.terminalRefresh.stage);
    const edited = await readDraft();
    assert.equal(edit.draftId, draftId);
    await assert.rejects(invoke(retry), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
    assert.deepEqual(calls.slots, [95, 95, 95]);
    const afterEdit = await preview(args);
    assert.equal(afterEdit.stageable, false);
    assert.equal(afterEdit.terminalRefresh.status, "inspect-only", "do not replace the scout's sensor draft");
    assert.equal(afterEdit.terminalRefresh.stage, undefined);
    assert.deepEqual(await readDraft(), edited);
    assert.equal((await api()).submitted, false);
    finished = true;
    return { metadata: { sessionId: "scripted-rime-gate-repair" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick Rime gate repair falls back to inspection when no axis improves the static chord", { timeout: 60000 }, async t => {
  const { player, dir, request, calls } = await fixture(t, { rimeApproach: "inbound" });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]), [shipId] = request.shipIds;
    const first = await tools.preview_pattern.call({ ...request, snapshotId, shipIds: [shipId],
      overrides: [{ shipId, axisRad: 0 }] });
    const { issue } = first.slots[0];
    assert.equal(issue.code, "SURFACE_BEFORE_GATE");
    assert.equal(issue.actual.legIndex, 0);
    assert.equal(first.terrainRetry, undefined, "do not reoffer the outward axis or a chord no better than the failed one");
    assert.equal(first.terminalRefresh, undefined);
    assert.deepEqual(first.next, { tool: "inspect",
      arguments: { snapshotId, kind: "map", facet: "bodies", id: "planet-4-moon-1" } });
    assert.deepEqual(calls.slots, [100]);
    assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
    finished = true;
    return { metadata: { sessionId: "scripted-rime-gate-inspection" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick approach search miss offers a bound smaller-wing preview without dropping the blocked hull", { timeout: 60000 }, async t => {
  const { api, before, player, dir, request, calls } = await fixture(t, { acquisition: "available", separateFirst: true,
    timeLimit: 600, missileSensors: [1] });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
    const { draftId, hash: draftHash } = await invoke(decisionBrief.missileStrike.openDraft);
    const readDraft = () => tools.read_draft.call({ draftId, facet: "input" });
    const original = await readDraft();
    const [blockedId, wingId] = request.shipIds;
    const wingOverride = { shipId: wingId, arrivalOffsetSeconds: 5, terminalSensor: terminalAuto };
    const args = { ...request, draftId, snapshotId, arriveBy: 115, continueUnassigned: false,
      overrides: [{ shipId: blockedId, arrivalOffsetSeconds: -5 }, wingOverride] };
    const review = await tools.preview_pattern.call(args);
    assert.equal(review.stageable, false);
    assert.deepEqual(review.decisionReview.hulls.map(row => [row.shipId, row.route, row.phase, row.code]), [
      [blockedId, "blocked", "approach", "NO_SOLUTION_IN_SEARCH"], [wingId, "locally-solved", undefined, undefined],
    ]);
    assert.equal(review.decisionReview.hulls[0].recovery, "firstBlockers.next");
    assert.deepEqual(review.firstBlockers[0].next, { tool: "inspect",
      arguments: { snapshotId, kind: "flight", facet: "feasibility", id: blockedId } });
    assert.match(review.recovery, /No hull has been removed.*bounded search does not rule out another approach/);
    const { arriveBy, overrides, ...base } = args;
    assert.deepEqual(review.next, { tool: "preview_pattern", arguments: { ...base, draftHash, shipIds: [wingId],
      arriveAt: review.arriveAt, ...(arriveBy > review.arriveAt ? { arriveBy } : {}), overrides: [wingOverride] } });
    assert.deepEqual(calls.slots, review.timeChoice.triedAt.flatMap(at => [at, at]), "offering a subset adds no solve");
    const subset = await invoke(review.next);
    assert.notEqual(subset.proposalId, review.proposalId);
    assert.deepEqual(subset.decisionReview.hulls.map(row => [row.shipId, row.route, row.sensorDueAt]),
      [[wingId, "locally-solved", review.arriveAt + 5]]);
    assert.equal(subset.stageable, true);
    assert.ok(subset.awaitingOrders.includes(blockedId), "the smaller review adds no continuation consent");
    assert.deepEqual(await readDraft(), original);
    const unchanged = await api();
    assert.equal(unchanged.submitted, false);
    assert.deepEqual(unchanged.own, before.own);
    finished = true;
    return { metadata: { sessionId: "scripted-strike-approach-subset" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick strike ordinary sensor conflict offers a revision-bound effective-orders read", { timeout: 60000 }, async t => {
  const { api, other, before, player, dir, request, calls } = await fixture(t, { missileSensors: [1] });
  const { initialize, playerRuntime } = require("../system-acp-player.cjs");
  const { ResultStore, toolError } = require("../officer-context.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const runtime = playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const [wing, shipId] = request.shipIds;
    const { draftId, revision, hash } = await tools.orders.call({ snapshotId, stage: true,
      changes: [{ hulls: [shipId], actions: [{ action: "sensor", settings: { active: true } }] }] });
    const readInput = () => tools.read_draft.call({ draftId, facet: "input" });
    const original = await readInput();
    const args = { ...request, snapshotId, draftId, draftHash: hash, continueUnassigned: true };
    let read;
    await assert.rejects(tools.preview_pattern.call(args), error => {
      assert.equal(error.code, "INVALID_COMMAND");
      assert.equal(error.httpStatus, 409);
      assert.deepEqual(error.issues.map(({ code, path, shipId }) => [code, path, shipId]),
        [["STRIKE_FIELD_CONFLICT", "systems.sensor", shipId]]);
      const published = new ResultStore().publishError(toolError(error, { tools }));
      assert.ok(!published.compacted && Buffer.byteLength(JSON.stringify(published)) <= 4096);
      assert.ok(published.recovery.includes(`${shipId} systems.sensor`));
      assert.match(published.recovery, /baseline sensor, laser and deceiver/);
      assert.match(published.recovery, /Keep the ordinary edit and exclude .* from the strike, or explicitly revise the edit, then re-preview/);
      read = published.correctiveCall;
      assert.deepEqual(read, { tool: "read_draft", arguments: { draftId, revision, shipId, facet: "effective-orders" } });
      return true;
    });
    const result = await tools[read.tool].call(read.arguments);
    assert.equal(result.snapshotId, snapshotId);
    assert.equal(result.staleDraft, false);
    const { data } = require("../agent-surface-format.cjs").expand(result);
    const sensor = data.find(row => row.record === "module-table" && row.type === "sensor");
    assert.equal(sensor.effective.active, true);
    assert.equal(sensor.writer.active, "hull/commander(draft)");
    assert.deepEqual(await readInput(), original);
    assert.equal((await tools.read_draft.call({ draftId })).revision, revision);

    const foreign = (await other()).own[0].id;
    await assert.rejects(tools.preview_pattern.call({ ...args, shipIds: [foreign] }),
      error => error.issues?.[0]?.code === "STRIKE_HULL" && !error.correctiveCall && /^Read situation/.test(error.recovery));
    await tools.orders.call({ draftId, snapshotId, stage: true,
      changes: [{ hulls: [wing], actions: [{ action: "continue" }] }] });
    await assert.rejects(tools[read.tool].call(read.arguments), /draft changed/);
    assert.deepEqual(calls, { slots: [], validation: 0 });
    const unchanged = await api();
    assert.equal(unchanged.submitted, false);
    assert.deepEqual(unchanged.own, before.own);
    finished = true;
    return { metadata: { sessionId: "scripted-strike-field-conflict" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick strike propulsion rejection offers only an independent powered subset or own resources", { timeout: 60000 }, async t => {
  const { api, before, player, dir, request, calls } = await fixture(t, { missileDriveLosses: [1, 2] });
  const { initialize, playerRuntime } = require("../system-acp-player.cjs");
  const { ResultStore, toolError } = require("../officer-context.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const runtime = playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const [powered, disabled] = request.shipIds;
    const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
    const preview = tools.preview_pattern.call;
    const readDraft = draftId => tools.read_draft.call({ ...(draftId ? { draftId } : {}), facet: "input" });
    const verifyRejection = async (args, expected, limit) => {
      let rejection;
      await assert.rejects(preview(args), error => {
        rejection = error;
        assert.equal(error.code, "INVALID_COMMAND");
        assert.equal(error.httpStatus, 409);
        assert.deepEqual(error.issues.map(({ code, path, shipId }) => [code, path, shipId]),
          [["STRIKE_PROPULSION", "shipId", disabled]]);
        return true;
      });
      const detail = toolError(rejection, { tools });
      assert.deepEqual(detail.correctiveCall, expected);
      assert.equal(detail.stageable, undefined);
      assert.equal(detail.proposalId, undefined);
      const compact = new ResultStore().publishError({ ...detail, warnings: [{ message: "x".repeat(limit) }] });
      assert.ok(compact.compacted && Buffer.byteLength(JSON.stringify(compact)) <= limit);
      assert.deepEqual(compact.correctiveCall, expected);
      assert.deepEqual(compact.issues, detail.issues);
      assert.equal(compact.recovery, detail.recovery);
      return compact.correctiveCall;
    };
    const base = { ...request, snapshotId, arriveAt: 155, arriveBy: 185, continueUnassigned: false };
    const retained = { shipId: powered, arrivalOffsetSeconds: 5, fallbackLegs: [{ mode: "coast", duration: 60 }] };
    const args = { ...base, overrides: [{ shipId: disabled, arrivalOffsetSeconds: -5 }, retained] };
    const smaller = { ...base, shipIds: [powered], overrides: [retained] };
    const retry = await verifyRejection(args, { tool: "preview_pattern", arguments: smaller }, 16384);
    const resources = await verifyRejection({ ...base, shipIds: [disabled] }, { tool: "inspect",
      arguments: { snapshotId, kind: "ship", id: disabled, facet: "resources" } }, 4096);
    await assert.rejects(preview({ ...base, shipIds: [disabled, "a-not-a-live-hull"] }),
      error => error.issues?.[0]?.code === "STRIKE_HULL" && !error.correctiveCall);
    const inspected = await invoke(resources);
    assert.equal(inspected.facet, "resources");
    assert.equal(inspected.id, disabled);
    assert.deepEqual(calls.slots, []);
    assert.equal(calls.validation, 0);
    assert.deepEqual(await readDraft(), { draft: null });
    const solo = await invoke(retry);
    assert.deepEqual(calls.slots, [155]);
    assert.deepEqual(solo.decisionReview.hulls.map(row => [row.shipId, row.route]), [[powered, "locally-solved"]]);
    assert.ok(solo.awaitingOrders.includes(disabled));
    assert.equal(solo.stageable, true);
    assert.deepEqual(await readDraft(), { draft: null });
    await verifyRejection({ ...args, proposalId: solo.proposalId }, retry, 16384);

    const { draftId, hash: draftHash } = await invoke(decisionBrief.missileStrike.openDraft);
    await assert.rejects(invoke(retry), error => error.issues?.[0]?.code === "DRAFT_HAS_EDITS");
    const original = await readDraft(draftId);
    const boundRetry = await verifyRejection({ ...args, draftId, continueUnassigned: true }, { tool: "preview_pattern",
      arguments: { ...smaller, draftId, draftHash, continueUnassigned: true } }, 16384);
    assert.deepEqual(await readDraft(draftId), original);
    await tools.orders.call({ snapshotId, draftId, stage: true, changes: [{ hulls: [disabled], actions: [{ action: "continue" }] }] });
    await assert.rejects(invoke(boundRetry), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
    assert.deepEqual(calls.slots, [155]);
    const unchanged = await api();
    assert.equal(unchanged.submitted, false);
    assert.deepEqual(unchanged.own, before.own);
    finished = true;
    return { metadata: { sessionId: "scripted-strike-propulsion" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick strike warns on close solved gate marks, not on intent or terminal clearance", { timeout: 60000 }, async t => {
  const { api, before, player, dir, request, calls } = await fixture(t, { missileCount: 4, pairedExitBlock: true });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false, omitMarks = false;
  const runtime = Player.playerRuntime(controller, { async request(url, options) {
    const response = await fetch(url, options);
    if (!omitMarks || !response.ok || !url.endsWith("/pattern")) return response;
    const result = await response.json();
    for (const slot of result.slots.slice(1)) delete slot.gate;
    return Response.json(result);
  }, provider: { async run({ prompt, tools }) {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
    const args = { ...request, snapshotId, continueUnassigned: true };
    const preview = tools.preview_pattern.call;
    omitMarks = true;
    const missing = await preview(args);
    assert.equal(missing.stageable, true);
    assert.equal(missing.slots.filter(slot => slot.gate).length, 1);
    assert.equal(missing.decisionReview.coGateWarning, undefined);
    assert.equal(missing.friendlyClearance, "not-forecast");
    omitMarks = false;

    const clustered = await preview(args);
    assert.equal(clustered.stageable, true);
    const { decisionReview: { coGateWarning: warning }, gateRadiusKm } = clustered;
    assert.equal(warning.timeReferenceSeconds, .5);
    assert.equal(warning.blastRadiusReferenceKm, before.rules.blastRadius);
    assert.match(warning.review, /no time-matched separation, friendly clearance, collision or detonation forecast/);
    assert.match(warning.review, /overrides\[\]\.axisRad, overrides\[\]\.arrivalOffsetSeconds or a smaller wing/);
    assert.equal(clustered.friendlyClearance, "not-forecast");
    const interval = (a, b) => Math.abs(a.gate.at - b.gate.at);
    const chord = (a, b) => gateRadiusKm * Math.hypot(Math.cos(a.gate.axisRad) - Math.cos(b.gate.axisRad),
      Math.sin(a.gate.axisRad) - Math.sin(b.gate.axisRad));
    const [first, ...others] = clustered.slots;
    for (const [i, a] of clustered.slots.entries()) for (const b of clustered.slots.slice(i + 1)) {
      assert.ok(interval(a, b) <= .5);
      assert.ok(chord(a, b) <= before.rules.blastRadius);
    }
    assert.equal(warning.omittedPairs, 3);
    assert.deepEqual(warning.pairs.map(pair => pair.shipIds), others.map(slot => [first.shipId, slot.shipId]));
    for (const [i, pair] of warning.pairs.entries()) {
      assert.equal(pair.crossingIntervalSeconds, interval(first, others[i]));
      assert.ok(Math.abs(pair.chordKm - chord(first, others[i])) < 1e-10);
    }
    assert.ok(warning.pairs.some(pair => pair.crossingIntervalSeconds > 0), "solved crossings differ despite equal requested times");
    const store = new (require("../officer-context.cjs").ResultStore)();
    const compactReply = (tool, reply) => {
      const { summary, resultBytes } = tools[tool];
      reply.padding = "x".repeat(resultBytes);
      const compact = store.publish(reply, resultBytes, summary(reply, resultBytes));
      delete reply.padding;
      assert.ok(compact.compacted && Buffer.byteLength(JSON.stringify(compact)) <= resultBytes);
      return compact;
    };
    const compact = compactReply("preview_pattern", clustered);
    assert.deepEqual(compact.decisionReview.coGateWarning, warning);
    assert.deepEqual(compact.next, { tool: "stage_pattern", arguments: { snapshotId, kind: "strike", proposalId: clustered.proposalId } });
    assert.deepEqual(await tools.read_draft.call({}), { draft: null });
    const staged = await invoke(compact.next);
    assert.deepEqual(staged.strikeReview.decisionCheckpoint.coGateWarning, warning);
    assert.deepEqual(compactReply("stage_pattern", staged).strikeReview.decisionCheckpoint.coGateWarning, warning);
    assert.deepEqual(staged.forecast.assignments.map(slot => slot.shipId), request.shipIds);
    const validated = await tools.validate_draft.call({ snapshotId, draftId: staged.draftId });
    assert.equal(validated.valid, true);
    assert.deepEqual(validated.strikeReview.decisionCheckpoint.coGateWarning, warning);
    assert.deepEqual(compactReply("validate_draft", validated).strikeReview.decisionCheckpoint.coGateWarning, warning);
    assert.deepEqual((await tools.read_draft.call({ draftId: staged.draftId })).strikeReview.decisionCheckpoint.coGateWarning, warning);
    assert.deepEqual(calls.slots, request.shipIds.map(() => request.arriveAt), "advisory added no solves during preview, staging or validation");

    const unstaged = await invoke(validated.strikeReview.unstage);
    assert.equal(unstaged.strikeReview, undefined);
    const [a, b, c, d] = request.shipIds;
    const spaced = await preview({ ...args, draftId: staged.draftId, overrides: [
      { shipId: b, axisRad: 1.4 }, { shipId: c, arrivalOffsetSeconds: 2 }, { shipId: d, arrivalOffsetSeconds: 4 },
    ] });
    assert.equal(spaced.stageable, true, JSON.stringify(spaced.firstBlockers));
    assert.deepEqual(spaced.slots.map(slot => slot.shipId), [a, b, c, d]);
    assert.equal(spaced.gateRadiusKm, gateRadiusKm);
    const [atSameTime, atOtherAxis, atOtherTime] = spaced.slots;
    assert.ok(interval(atSameTime, atOtherAxis) <= .5 && chord(atSameTime, atOtherAxis) > before.rules.blastRadius);
    assert.ok(interval(atSameTime, atOtherTime) > .5 && chord(atSameTime, atOtherTime) <= before.rules.blastRadius);
    assert.equal(spaced.decisionReview.coGateWarning, undefined);
    assert.equal(spaced.friendlyClearance, "not-forecast");
    const restaged = await invoke(spaced.next);
    assert.equal(restaged.strikeReview.decisionCheckpoint.coGateWarning, undefined);
    assert.match(restaged.strikeReview.decisionCheckpoint.scope, /no future returns, fusing, hit, friendly clearance/);
    assert.deepEqual(restaged.forecast.assignments.map(slot => slot.shipId), request.shipIds);
    assert.equal((await api()).submitted, false);
    finished = true;
    return { metadata: { sessionId: "scripted-strike-co-gate" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("largest quick strike retains the decision review and exact calls when compacted", { timeout: 60000 }, async t => {
  const missileCount = require("../play-commands.js").missileStrikeRequest.properties.shipIds.maxItems;
  const unpack = ({ sharedHull, columns, hulls, ...lead }) => {
    if (!columns) return JSON.parse(JSON.stringify({ ...lead, hulls }));
    const row = (cells, keys) => Object.fromEntries(cells.flatMap((v, i) => v === null ? [] : [[keys[i], v]]));
    return { ...lead, hulls: hulls.map(cells => {
      const hull = { ...sharedHull, ...row(cells, columns.hull) };
      for (const phase of ["approach", "terminalSurface", "fallbackSurface"]) hull[phase] = row(hull[phase], columns.surface);
      hull.heldAtEntry = row(hull.heldAtEntry, columns.heldAtEntry);
      return hull;
    }) };
  };
  const { api, player, dir, request } = await fixture(t, { missileCount, rimeApproach: "repairable",
    missileSensors: Array.from({ length: missileCount }, (_, i) => i),
    acquisition: "available", positionSigma: 20, laserOpposition: "between-gate-and-arm" });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const runtime = Player.playerRuntime(controller, { async request(url, options) {
    const response = await fetch(url, options);
    if (!response.ok || !url.endsWith("/pattern") || JSON.parse(options.body).request.kind !== "missile-strike") return response;
    const result = await response.json();
    // Exercise missing boundary metadata without changing the terminal forecast or designation.
    delete result.slots.at(-1).localEvidence.positionSigmaKm;
    // Exercise exact terminal-time boundaries in the controller projection, not the trajectory solver.
    for (const [i, slot] of result.slots.entries()) {
      const at = slot.terminalForecast?.startedAt;
      if (at === undefined) continue;
      const offset = i === 12 ? -.5 : [-.25, 0, .125, null][i % 4];
      const from = slot.defensiveExposure.from;
      Object.assign(slot.defensiveExposure, {
        status: offset === null ? "outside-sampled-envelope" : "conditional-crossing",
        firstExposureAt: i === 0 ? from : i === 4 ? at - .125 : offset === null ? null : at + .25,
        firstPossibleExposureAt: i === 0 ? from : offset === null ? null : at + offset,
        unassessedSeconds: i === 8 ? 3 : 0,
      });
      if (i === 3) delete slot.defensiveExposure;
      if (!result.stageable) continue;
      if (i > 3) {
        // R46-scale held CV sigma; independent of the narrower (but still wide) current boundary evidence.
        slot.terminalForecast.estimatedPass.positionSigmaKm = i === 4 ? 2400 : i === 5 ? null : 1200;
        continue;
      }
      // Keep the real route and stage handle; exercise the other delivered forecast classifications.
      const { qualification: { cvPass }, estimatedPass } = slot.terminalForecast;
      const { effectRadiusKm } = cvPass;
      if (i === 3) {
        delete slot.strikeSurface[2].km;
        delete slot.terminalForecast.estimatedPass;
        delete cvPass.nominal;
        cvPass.status = "not-assessed";
      } else {
        cvPass.nominal = i === 2 ? "outside-effect-radius" : "within-effect-radius";
        cvPass.status = i === 1 ? "uncertainty-unavailable" : "sigma-within-effect-radius";
        estimatedPass.positionSigmaKm = i === 1 ? null : effectRadiusKm;
        estimatedPass.missKm = i === 2 ? effectRadiusKm + 1 : effectRadiusKm - 1;
      }
    }
    return Response.json(result);
  }, provider: { async run({ prompt, tools }, { signal }) {
    const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
    const args = { ...request, snapshotId, arriveBy: 115, continueUnassigned: true,
      overrides: request.shipIds.map((shipId, i) => ({ shipId, terminalSensor: terminalAuto,
        ...(i ? { arrivalOffsetSeconds: 5, axisRad: Math.atan2(1180, 250) } :
          { fallbackLegs: [{ mode: "coast", duration: 60 }] }) })) };
    const { call: preview, summary, resultBytes } = tools.preview_pattern;
    const review = await preview(args);
    assert.equal(review.stageable, false);
    assert.ok(review.terrainRetry?.preview);
    assert.ok(review.terminalRefresh?.stage);
    const { hulls } = review.decisionReview;
    assert.equal(hulls[0].code, "SURFACE_BEFORE_GATE");
    assert.ok(hulls.slice(1).every(row => row.route === "locally-solved"));
    assert.equal(hulls[4].laserVsTerminal, "before", "a solved sibling has an early crossing");
    assert.ok(hulls.slice(1, -1).every(row => row.evidence === "wide/now-wide"));
    assert.equal(hulls.at(-1).evidence, "wide/now-unknown");
    const store = new (require("../officer-context.cjs").ResultStore)();
    const compact = store.publish(review, resultBytes, summary(review, resultBytes));
    assert.ok(compact.compacted && compact.omittedSlots > 0);
    for (const reply of [review, compact]) {
      assert.equal(reply.decisionReview.route, "blocked");
      assert.ok(!Object.hasOwn(reply.decisionReview, "coGateWarning"), "no advisory for the blocked wing");
      assert.ok(!Object.hasOwn(reply.decisionReview, "preTerminalLaser"), "the blocked route keeps its primary recovery");
      const keys = Object.keys(reply);
      for (const action of ["next", "terrainRetry", ...(reply.firstBlockers ? ["firstBlockers"] : [])])
        assert.ok(keys.indexOf(action) >= 0 && keys.indexOf(action) < keys.indexOf("terminalRefresh"), `${action} leads optional support`);
    }
    const bytes = Buffer.byteLength(JSON.stringify(compact));
    assert.equal(resultBytes, 16384);
    assert.ok(bytes <= resultBytes);
    const rowBytes = value => Buffer.byteLength(JSON.stringify(value));
    t.diagnostic(`Blocked: ${compact.decisionReview.hulls.length}/${missileCount} hulls in ${bytes}/${resultBytes} bytes; ` +
      `${rowBytes(review.decisionReview)} byte full review, ${rowBytes(compact.terrainRetry)} byte retry`);
    assert.equal(compact.decisionReview.hulls.length, missileCount);
    const compactBlocked = unpack(compact.decisionReview);
    assert.ok(compactBlocked.hulls.every(row => row.liveDeceivers === 0));
    assert.deepEqual(compactBlocked.hulls.map(row => [row.terminalSensor, row.sensorDueAt]),
      review.slots.map(({ arriveAt }) => [terminalAuto, arriveAt]));
    assert.deepEqual(compactBlocked, unpack(review.decisionReview));
    assert.deepEqual(compact.next, review.next);
    assert.deepEqual(compact.terrainRetry.preview, review.terrainRetry.preview);
    assert.deepEqual(compact.terrainRetry.preview.arguments.overrides.map(({ terminalSensor }) => terminalSensor),
      request.shipIds.map(() => terminalAuto));
    assert.deepEqual(compact.terminalRefresh, review.terminalRefresh);
    const path = ["slots", String(missileCount - 1), "terminalForecast", "estimatedPass"];
    const retained = store.readResult({ resultId: compact.resultId, path });
    assert.deepEqual(Object.fromEntries(retained.items.map(row => [row.key, row.value])),
      review.slots.at(-1).terminalForecast.estimatedPass);
    const bridge = await require("../officer-acp.cjs").serveTools(tools, signal, 16, store);
    let compactRepaired;
    try {
      const { result } = await (await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "preview_pattern", arguments: compact.terrainRetry.preview.arguments } }) })).json();
      assert.ok(!result.isError, result.content[0].text);
      compactRepaired = JSON.parse(result.content[0].text);
    } finally { await bridge.close(); }
    const repaired = store.results.get(compactRepaired.resultId);
    assert.ok(repaired.stageable, JSON.stringify(repaired.firstBlockers));
    const { hulls: repairedHulls, preTerminalLaser, coGateWarning } = repaired.decisionReview;
    assert.deepEqual(repairedHulls.slice(0, 4).map(row => [row.pass, row.evidence]),
      [["within-radius", "sigma-within-radius"], ["within-radius", "sigma-unavailable"],
        ["outside-radius", "sigma-within-radius"], ["not-sampled", "not-sampled"]]);
    assert.equal(repairedHulls[4].evidence, "wide/now-wide");
    assert.equal(repairedHulls[4].passSigmaKm, 2400);
    assert.equal(repairedHulls[3].fallbackSurface.status, "unknown", "a reached exit without a usable phase minimum is not clearance");
    assert.ok(Number.isFinite(repairedHulls[3].fallbackAt));
    assert.deepEqual(repairedHulls.slice(0, 4).map(row => row.laserVsTerminal), ["before", "at", "after", "unknown"]);
    assert.equal(preTerminalLaser.affectedSlots, 4);
    assert.ok(preTerminalLaser.review.includes(`1 nominally inside at planning start t0 (${repairedHulls[0].terminalAt} s)`));
    assert.ok(preTerminalLaser.review.includes(`1 nominal later t${repairedHulls[4].terminalAt - .125} (0.125 s)`),
      "Nominal lead uses terminal entry minus the nominal epoch, not the earlier expanded epoch or the gate.");
    assert.match(preTerminalLaser.review, /2 expanded-only \(3σ\) t[\d.]+–t[\d.]+ \(0\.25–0\.5 s\); 2 not fully assessed/);
    const repairedBytes = Buffer.byteLength(JSON.stringify(compactRepaired));
    assert.ok(compactRepaired.compacted && repairedBytes <= resultBytes);
    t.diagnostic(`Stageable mix: ${compactRepaired.decisionReview.hulls.length}/${missileCount} hulls in ${repairedBytes}/${resultBytes} bytes`);
    assert.deepEqual(unpack(compactRepaired.decisionReview), repaired.decisionReview);
    assert.equal(Object.keys(compactRepaired)[0], "decisionReview");
    assert.equal(repairedHulls.filter(row => row.passAt !== undefined).length, 15);
    const clearance = store.readResult({ resultId: compactRepaired.resultId, path: ["slots", "0", "surfaceClearance"] });
    assert.deepEqual(Object.fromEntries(clearance.items.map(row => [row.key, row.value])), repaired.slots[0].surfaceClearance);
    assert.ok(coGateWarning.omittedPairs > 0);
    assert.deepEqual(compactRepaired.next, { tool: "stage_pattern", arguments: { snapshotId, kind: "strike", proposalId: repaired.proposalId } });
    assert.deepEqual(compactRepaired.terminalRefresh, repaired.terminalRefresh);
    assert.ok(compactRepaired.terminalRefresh.stage);
    assert.match(compactRepaired.recovery, /use next to stage as-is/);
    assert.equal(compactRepaired.earlierGate.arriveAt, repaired.earlierGate.arriveAt);
    if (compactRepaired.earlierGate.preview) assert.deepEqual(compactRepaired.earlierGate.preview, repaired.earlierGate.preview);
    else {
      const pagedComparison = store.readResult({ resultId: compactRepaired.resultId, path: compactRepaired.earlierGate.readPath });
      assert.deepEqual(Object.fromEntries(pagedComparison.items.map(({ key, value }) => [key, value])), repaired.earlierGate.preview);
    }
    const tightBudget = 6800;
    const tight = store.publish(repaired, tightBudget, summary(repaired, tightBudget));
    assert.ok(Buffer.byteLength(JSON.stringify(tight)) <= tightBudget);
    assert.equal(tight.decisionReview.omittedHulls, missileCount - tight.decisionReview.hulls.length);
    assert.deepEqual(tight.decisionReview.preTerminalLaser, preTerminalLaser);
    assert.deepEqual(tight.next, repaired.next);
    assert.deepEqual(tight.terminalRefresh, repaired.terminalRefresh);
    assert.equal(store.readResult({ resultId: tight.resultId, path: ["decisionReview", "hulls", "4", "passEvalAgeSeconds"] }).value,
      repairedHulls[4].passEvalAgeSeconds);
    assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
    const staged = await tools.stage_pattern.call(compactRepaired.next.arguments);
    assert.deepEqual(JSON.parse(JSON.stringify(staged.strikeReview.decisionCheckpoint)), repaired.decisionReview);
    for (const [tool, result] of [["stage_pattern", staged], ["read_draft", await tools.read_draft.call({ draftId: staged.draftId })]]) {
      const { resultBytes, summary } = tools[tool];
      const large = { ...result, padding: "x".repeat(resultBytes) };
      const compact = store.publish(large, resultBytes, summary(large, resultBytes));
      assert.ok(compact.compacted && Buffer.byteLength(JSON.stringify(compact)) <= resultBytes);
      assert.deepEqual(unpack(compact.strikeReview.decisionCheckpoint), repaired.decisionReview);
      assert.deepEqual(compact.next, staged.next);
    }
    assert.equal((await api()).submitted, false);
    finished = true;
    return { metadata: { sessionId: "scripted-strike-max-readiness" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick commander review offers local recovery for a blocked fallback or missing coverage", { timeout: 60000 }, async t => {
  const { api, player, dir, request, calls } = await fixture(t, { terrainOffsetKm: 2100, positionSigma: .144, acquisition: "schedule" });
  const Player = require("../system-acp-player.cjs");
  const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
  await require("../durable-store.cjs").atomicJSON(playerFile, player);
  await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
  let finished = false;
  const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
    const { snapshotId, decisionBrief } = JSON.parse(prompt.split("\n")[0]);
    const invoke = ({ tool, arguments: args }) => tools[tool].call(args);
    const { draftId, hash } = await invoke(decisionBrief.missileStrike.openDraft);
    const readDraft = () => tools.read_draft.call({ draftId, facet: "input" });
    const original = await readDraft();
    const args = { draftId, snapshotId, ...request };
    const [blockedId, clearId] = request.shipIds;
    const paired = { ...args, arriveBy: 120, continueUnassigned: true, overrides: [
      { shipId: blockedId, arrivalOffsetSeconds: 0 },
      { shipId: clearId, arrivalOffsetSeconds: 5, axisRad: -.5 * Math.PI + .05 },
    ] };
    const { call: preview, summary, resultBytes } = tools.preview_pattern;
    const review = await preview(paired);
    assert.equal(review.stageable, false);
    const decision = review.decisionReview;
    assert.equal(decision.route, "blocked");
    assert.equal(review.terrainRetry, undefined, "a blocked fallback is not a pre-gate surface impact");
    const blocked = review.slots.find(row => row.status === "fallback-blocked");
    assert.equal(blocked.validationIssue.code, "PREDICTED_SURFACE_IMPACT");
    assert.equal(blocked.terminalForecast.status, "coast-fallback");
    assert.ok(blocked.exitForecast.through < blocked.exitForecast.requiredThrough);
    assert.ok(decision.hulls.every(row => row.latch === "forecast-latched"));
    assert.deepEqual(review.awaitingOrders, []);
    assert.equal(review.terminalRefresh.status, "inspect-only");
    assert.equal(review.terminalRefresh.missileShipId, clearId);
    assert.equal(review.terminalRefresh.delivery, "not-forecasted");
    assert.equal(review.terminalRefresh.evidenceNow.measurementAgeSeconds, 2);
    assert.match(decision.scope, /Held receiver-local evidence; no future returns/);
    for (const [i, row] of decision.hulls.entries()) {
      const { qualification, estimatedPass } = review.slots[i].terminalForecast;
      assert.equal(row.localAgeSeconds, 2);
      assert.equal(review.slots[i].localEvidence.positionSigmaKm, .144);
      assert.equal(row.passEvalAgeSeconds, estimatedPass.ageSeconds);
      assert.ok(row.passEvalAgeSeconds > row.localAgeSeconds);
      assert.equal(row.passSigmaKm, estimatedPass.positionSigmaKm);
      assert.ok(row.passSigmaKm > qualification.cvPass.effectRadiusKm);
      assert.equal(row.evidence, "wide/now-within");
    }
    assert.equal(decision.support.status, "unknown");
    assert.deepEqual(review.firstBlockers, [{ shipId: blockedId, phase: "fallback", code: "PREDICTED_SURFACE_IMPACT",
      legIndex: 3, bodyId: "planet-4-moon-1", epoch: blocked.validationIssue.predictedTime,
      next: review.next, recovery: review.recovery, retry: "exitRetry.preview" }]);
    const exitReadiness = decision.hulls.find(row => row.shipId === blockedId);
    assert.deepEqual([exitReadiness.route, exitReadiness.phase, exitReadiness.recovery], ["blocked", "fallback", "exitRetry.preview"]);
    assert.equal(exitReadiness.fallbackAt, blocked.exitForecast.startedAt, "a real exit blocker does not hide the earlier forecast transition");
    assert.equal(exitReadiness.approach.status, "clear-through");
    assert.equal(exitReadiness.fallbackSurface.status, "blocked");
    assert.equal(exitReadiness.fallbackSurface.impactBodyId, blocked.validationIssue.bodyId);
    assert.equal(exitReadiness.fallbackSurface.impactAt, blocked.validationIssue.predictedTime);
    assert.match(review.recovery, /overrides\[\]\.fallbackLegs/);
    const { columns, rows } = (await invoke(review.next)).data;
    assert.deepEqual(rows.map(row => row[columns.indexOf("id")]), [blocked.validationIssue.bodyId]);
    await assert.rejects(tools.stage_pattern.call({ draftId, snapshotId, kind: "strike", proposalId: review.proposalId }),
      error => error.issues?.[0]?.code === "PREDICTED_SURFACE_IMPACT");

    const large = { ...review, slots: [{ ...blocked, validationIssue: { ...blocked.validationIssue, recovery: "x".repeat(resultBytes) } },
      review.slots[1]] };
    const store = new (require("../officer-context.cjs").ResultStore)();
    const compact = store.publish(large, resultBytes, summary(large, resultBytes));
    assert.ok(compact.compacted);
    assert.deepEqual(compact.decisionReview, decision);
    assert.deepEqual(compact.firstBlockers, review.firstBlockers);
    assert.deepEqual(compact.exitRetry, review.exitRetry);
    assert.deepEqual(compact.terminalRefresh, review.terminalRefresh);
    assert.deepEqual(store.readResult({ resultId: compact.resultId, path: ["exitRetry", "preview"] })
      .items.find(item => item.key === "arguments").value, review.exitRetry.preview.arguments);
    const { preview: retry, status, startedAt, shipId } = compact.exitRetry;
    const [burn, coast] = retry.arguments.overrides[0].fallbackLegs;
    assert.equal(status, "unverified-proposed-fallback");
    assert.equal(startedAt, blocked.exitForecast.startedAt);
    assert.equal(shipId, blockedId);
    assert.deepEqual(burn, { mode: "burn", power: 1, heading: blocked.exitForecast.retryState.outwardHeadingRad, duration: 60 });
    assert.deepEqual(coast, { mode: "coast", duration: 60 });
    const { arriveBy, ...exactPaired } = paired;
    assert.deepEqual(retry, { tool: "preview_pattern", arguments: { ...exactPaired, arriveAt: review.arriveAt, draftHash: hash, proposalId: review.proposalId,
      overrides: [{ ...paired.overrides[0], fallbackLegs: [burn, coast] }, paired.overrides[1]] } });
    assert.deepEqual(calls.slots, [100, 100], "offering the action runs no solve");
    const repaired = await invoke(retry);
    assert.ok(repaired.stageable, JSON.stringify(repaired.firstBlockers));
    assert.deepEqual(repaired.firstBlockers, []);
    assert.equal(repaired.exitRetry, undefined);
    assert.equal(repaired.slots[0].exitForecast.status, "clear-through-preview");
    assert.equal(repaired.slots[0].exitForecast.through, startedAt + 120);
    assert.deepEqual(repaired.slots[0].flight.legs.slice(0, 3), blocked.flight.legs.slice(0, 3));
    for (const key of ["flight", "gate", "terminalForecast", "exitForecast"])
      assert.deepEqual(repaired.slots[1][key], review.slots[1][key]);
    assert.deepEqual(repaired.continuedShipIds, review.continuedShipIds);
    assert.deepEqual(calls.slots, [100, 100, 100], "only the amended hull is solved again");
    await assert.rejects(invoke(retry), error => error.issues?.[0]?.code === "STRIKE_STALE");
    assert.deepEqual(calls.slots, [100, 100, 100]);

    const authored = await preview({ ...paired, proposalId: repaired.proposalId, overrides: [
      { ...paired.overrides[0], fallbackLegs: [{ mode: "coast", duration: 60 }] }, paired.overrides[1],
    ] });
    assert.equal(authored.stageable, false);
    assert.equal(authored.exitRetry, undefined, "never replace an explicit fallback, even a coast");
    assert.equal(authored.firstBlockers[0].code, "PREDICTED_SURFACE_IMPACT");
    assert.equal(authored.firstBlockers[0].next.tool, "inspect");
    assert.equal(authored.decisionReview.hulls[0].recovery, "exitEdit.preview");
    const authoredLarge = { ...authored, slots: [{ ...authored.slots[0], validationIssue: {
      ...authored.slots[0].validationIssue, recovery: "x".repeat(resultBytes),
    } }, authored.slots[1]] };
    const compactAuthored = store.publish(authoredLarge, resultBytes, summary(authoredLarge, resultBytes));
    assert.ok(compactAuthored.compacted);
    const { editPath, preview: editPreview } = compactAuthored.exitEdit;
    assert.deepEqual(editPath, ["overrides", 0, "fallbackLegs"]);
    assert.deepEqual(editPreview.arguments, { ...exactPaired, draftHash: hash, proposalId: authored.proposalId,
      overrides: [{ ...paired.overrides[0], fallbackLegs: [{ mode: "coast", duration: 60 }] }, paired.overrides[1]] });
    const editedArgs = structuredClone(editPreview.arguments);
    const [root, index, field] = editPath;
    editedArgs[root][index][field] = [burn, coast];
    const edited = await preview(editedArgs);
    assert.equal(edited.stageable, true);
    for (const key of ["flight", "gate", "terminalForecast", "exitForecast"])
      assert.deepEqual(edited.slots[1][key], authored.slots[1][key]);
    assert.deepEqual(await readDraft(), original, "the manual edit is part of the preview, not an ordinary draft edit");
    await assert.rejects(invoke(editPreview), error => error.issues?.[0]?.code === "STRIKE_STALE");
    assert.deepEqual(authored.next, { tool: "preview_pattern", arguments: { ...paired, draftHash: hash,
      shipIds: [clearId], overrides: [paired.overrides[1]] } });
    const smaller = await invoke(authored.next);
    assert.ok(smaller.stageable);
    assert.deepEqual(smaller.slots.map(row => [row.shipId, row.arriveAt]), [[clearId, 105]]);
    assert.ok(smaller.continuedShipIds.includes(blockedId), "the original explicit consent still applies");

    const clear = review.slots.find(row => row.shipId !== blocked.shipId);
    const uncoveredArgs = { ...args, shipIds: [clear.shipId] };
    const uncovered = await tools.preview_pattern.call(uncoveredArgs);
    assert.equal(uncovered.stageable, true);
    assert.ok(uncovered.awaitingOrders.includes(blocked.shipId));
    assert.deepEqual(uncovered.firstBlockers, [], "explicit coverage is not a hull route blocker");
    assert.equal(uncovered.decisionReview.hulls[0].route, "locally-solved");
    assert.equal(uncovered.next.tool, "stage_pattern");
    const covered = await tools.preview_pattern.call({ ...uncoveredArgs, continueUnassigned: true });
    assert.ok(covered.stageable, JSON.stringify(covered));
    assert.ok(covered.continuedShipIds.includes(blocked.shipId));
    assert.equal(covered.next.tool, "stage_pattern");
    assert.deepEqual(await readDraft(), original);
    assert.equal((await api()).submitted, false);
    const fresh = await preview(paired);
    await tools.orders.call({ draftId, snapshotId, stage: true,
      changes: [{ actions: [{ action: "rollout", duration: 600 }] }] });
    await assert.rejects(invoke(fresh.exitRetry.preview), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
    await assert.rejects(invoke(authored.next), error => error.issues?.[0]?.code === "DRAFT_CHANGED");
    finished = true;
    return { metadata: { sessionId: "scripted-strike-local-recovery" } };
  } } });
  try {
    const state = await runtime.step();
    assert.ok(finished, JSON.stringify(state.lastError));
  } finally { await runtime.close(); }
});

test("quick exit recovery keeps blocked siblings and the selected shared clock", { timeout: 60000 }, async t => {
  for (const clipped of [false, true]) await t.test(clipped ? "manual edit at the selected clock when the suggested exit cannot fit" : "two blocked exits", async t => {
    const { api, before, player, dir, request, calls } = await fixture(t, { terrainOffsetKm: clipped ? 3200 : 2100, pairedExitBlock: !clipped,
      ...(clipped ? { missileSensors: [1], missileDrives: [2, 4], timeLimit: 325 } : {}) });
    const Player = require("../system-acp-player.cjs");
    const playerFile = path.join(dir, "test-player.json"), controller = path.join(dir, "test-controller");
    await require("../durable-store.cjs").atomicJSON(playerFile, player);
    await Player.initialize({ dir: controller, playerFile, provider: "sdk", model: "scripted", experiment: false });
    let finished = false;
    const runtime = Player.playerRuntime(controller, { provider: { async run({ prompt, tools }) {
      const { snapshotId } = JSON.parse(prompt.split("\n")[0]);
      const args = { ...request, snapshotId, ...(clipped ? { arriveAt: 45, arriveBy: 60, overrides: [
        { shipId: request.shipIds[0], arrivalOffsetSeconds: 0 },
        { shipId: request.shipIds[1], terminalSensor: terminalAuto },
      ] } : { continueUnassigned: true }) };
      const { call: preview, summary, resultBytes } = tools.preview_pattern;
      const review = await preview(args);
      const [lead, wing] = request.shipIds;
      assert.equal(review.stageable, false);
      assert.deepEqual(review.firstBlockers.map(blocker => [blocker.shipId, blocker.code, blocker.phase]),
        (clipped ? [lead] : [lead, wing]).map(id => [id, "PREDICTED_SURFACE_IMPACT", "fallback"]));
      if (clipped) {
        assert.equal(review.exitRetry, undefined);
        assert.equal(review.terrainRetry, undefined);
        const [blocked, solved] = review.slots;
        assert.ok(review.timeChoice.requestedSlots.every(slot => slot.issue?.actual.ratedBoostMiss));
        assert.ok(blocked.exitForecast.requiredThrough <= 325 && blocked.exitForecast.startedAt + 120 > 325,
          "the default exit fits the horizon but the repair does not");
        assert.equal(review.decisionReview.hulls[0].recovery, "exitEdit.preview");
        assert.equal(review.decisionReview.hulls[1].route, "locally-solved");
        assert.deepEqual(review.firstBlockers[0], { shipId: lead, phase: "fallback", code: "PREDICTED_SURFACE_IMPACT",
          legIndex: 3, bodyId: "planet-4-moon-1", epoch: blocked.validationIssue.predictedTime,
          next: { tool: "inspect", arguments: { snapshotId, kind: "map", facet: "bodies", id: "planet-4-moon-1" } },
          recovery: "Inspect the blocker, then revise this hull's overrides[].fallbackLegs or axisRad and preview the same hulls and target.",
          retry: "exitEdit.preview" });
        const { arriveBy, overrides, ...atSelected } = args;
        assert.equal(review.arriveAt, arriveBy);
        assert.deepEqual(review.next, { tool: "preview_pattern", arguments: { ...atSelected, shipIds: [wing],
          arriveAt: review.arriveAt, overrides: [overrides[1]] } });
        assert.deepEqual(calls.slots, [args.arriveAt, args.arriveAt, arriveBy, arriveBy], "offering either preview runs no additional solve");
        const large = { ...review, slots: [{ ...blocked, validationIssue: { ...blocked.validationIssue, recovery: "x".repeat(resultBytes) } }, solved] };
        const compact = new (require("../officer-context.cjs").ResultStore)().publish(large, resultBytes, summary(large, resultBytes));
        assert.ok(compact.compacted);
        assert.deepEqual(compact.exitEdit, review.exitEdit);
        assert.deepEqual(compact.firstBlockers, review.firstBlockers);

        const { preview: retry, editPath } = compact.exitEdit;
        assert.deepEqual(editPath, ["overrides", 0, "fallbackLegs"]);
        assert.deepEqual(retry.arguments, { ...atSelected, arriveAt: review.arriveAt, proposalId: review.proposalId,
          overrides });
        const candidate = structuredClone(retry.arguments);
        const [root, index, field] = editPath;
        candidate[root][index][field] = [{ mode: "coast", duration: Math.ceil(blocked.exitForecast.requiredThrough - blocked.exitForecast.startedAt) }];
        const compared = await preview(candidate);
        assert.deepEqual(compared.timeChoice.triedAt, [arriveBy]);
        assert.equal(compared.firstBlockers[0].bodyId, blocked.validationIssue.bodyId, "an unsafe manual fallback stays blocked");
        assert.deepEqual(compared.slots[1], solved, "the unchanged wingman keeps its forecast and sensor clock");
        assert.deepEqual(calls.slots, [args.arriveAt, args.arriveAt, arriveBy, arriveBy, arriveBy], "only the edited hull is solved");
        assert.equal(compared.stageable, false);
        assert.deepEqual(compared.awaitingOrders, review.awaitingOrders);
        assert.equal(compared.continuedShipIds, undefined);
        const subset = await preview(compact.next.arguments);
        assert.deepEqual(subset.slots.map(row => row.shipId), [wing]);
        assert.equal(subset.decisionReview.hulls[0].sensorDueAt, arriveBy);
        assert.deepEqual(subset.timeChoice.triedAt, [arriveBy]);
        assert.equal(subset.stageable, true, "the independent route can stage; coverage is required at seal");
        assert.ok(subset.awaitingOrders.includes(lead));
        assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });
        const unchanged = await api();
        assert.equal(unchanged.submitted, false);
        assert.deepEqual(unchanged.own, before.own);
      } else {
        assert.equal(review.exitRetry.shipId, lead);
        assert.equal(review.next.tool, "inspect", "do not offer a smaller wing when all hulls are blocked");
        const retry = review.exitRetry.preview.arguments;
        assert.equal(retry.draftId, undefined);
        assert.equal(retry.draftHash, undefined);
        assert.deepEqual(retry.overrides.map(row => row.shipId), [lead]);
        const amended = await tools.preview_pattern.call(retry);
        assert.deepEqual(calls.slots, [100, 100, 100]);
        assert.equal(amended.slots[0].exitForecast.status, "clear-through-preview");
        for (const key of ["flight", "gate", "terminalForecast", "exitForecast"])
          assert.deepEqual(amended.slots[1][key], review.slots[1][key]);
        assert.deepEqual(amended.firstBlockers.map(row => row.shipId), [wing]);
        assert.equal(amended.stageable, false);
        assert.equal(amended.exitRetry.shipId, wing);
        assert.equal(amended.exitRetry.preview.arguments.proposalId, amended.proposalId);
        await assert.rejects(tools.stage_pattern.call({ snapshotId, kind: "strike", proposalId: amended.proposalId }),
          error => error.issues?.[0]?.shipId === wing);
        assert.deepEqual(await tools.read_draft.call({ facet: "input" }), { draft: null });

        const mixed = await tools.preview_pattern.call({ ...args, overrides: [{ shipId: wing, arrivalOffsetSeconds: -95 }] });
        assert.deepEqual(mixed.firstBlockers.map(row => [row.shipId, row.phase]), [[lead, "fallback"], [wing, "approach"]]);
        assert.deepEqual(mixed.decisionReview.hulls.map(row => [row.approach.status, row.fallbackSurface.status]),
          [["clear-through", "blocked"], ["not-assessed", "not-assessed"]]);
        assert.equal(mixed.next.tool, "inspect");
        assert.equal(mixed.exitRetry.shipId, lead, "the sampled exit is actionable even when another approach has no solve");
        assert.deepEqual(mixed.laterGate.preview.arguments, { ...args, arriveBy: mixed.timeChoice.suggestedAt,
          overrides: [{ shipId: wing, arrivalOffsetSeconds: -95 }] });
        assert.match(mixed.laterGate.review, /not a verified route or a terrain fix/);
        const mixedLarge = { ...mixed, slots: [{ ...mixed.slots[0], validationIssue: {
          ...mixed.slots[0].validationIssue, recovery: "x".repeat(resultBytes),
        } }, mixed.slots[1]] };
        const compact = new (require("../officer-context.cjs").ResultStore)().publish(mixedLarge, resultBytes, summary(mixedLarge, resultBytes));
        assert.ok(compact.compacted);
        assert.deepEqual(compact.laterGate, mixed.laterGate);
        assert.deepEqual(compact.exitRetry, mixed.exitRetry);
      }
      finished = true;
      return { metadata: { sessionId: "scripted-strike-paired-exits" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(finished, JSON.stringify(state.lastError));
    } finally { await runtime.close(); }
  });
});

test("desktop whole strike takes one preview and retains explicit coverage through seal", { skip: !chromium, timeout: 60000 }, async t => {
  const { api, request, url, player } = await fixture(t);
  const browser = await launch({ chromium });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(8000);
  const errors = [], calls = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", r => {
    if (r.method() === "POST" && /\/(?:pattern|validate|orders)$/.test(r.url()))
      calls.push({ action: r.url().split("/").pop(), body: r.postDataJSON() });
  });
  await page.addInitScript(p => localStorage.setItem("cbeams-system-player", JSON.stringify(p)), player);
  await page.goto(`${url}/system.html`);
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning");
  await findMapObject(page, request.target.contactId);
  await page.locator("#map").press("-");
  await page.locator("#map").press("-");
  const points = await page.evaluate(ids => {
    const { state } = window.__systemUI;
    const map = document.querySelector("#map").getBoundingClientRect();
    return ids.map(id => {
      const marker = state.markers.find(m => m.kind === "ship" && m.id === id);
      return { x: map.left + marker.x, y: map.top + marker.y };
    });
  }, request.shipIds);
  assert.ok(points.every(p => p.x > 50 && p.x < 1870 && p.y > 75 && p.y < 1000), JSON.stringify(points));
  await page.mouse.click(points[0].x, points[0].y);
  await page.keyboard.down("Shift");
  await page.mouse.click(points[1].x, points[1].y);
  await page.keyboard.up("Shift");
  await page.locator("#shipOrders").press("Enter");
  await page.getByRole("menuitem", { name: "Coordinated strike…" }).press("Enter");
  const choose = key => page.locator(`[data-strike="${key}"]`);
  assert.match(await choose("count").textContent(), /2 hulls/);
  assert.equal(await choose("advanced").isVisible(), false);
  assert.deepEqual(calls, []);
  await choose("arrival").fill("100");
  await choose("continueOther").click();
  assert.equal(await choose("continueOther").isVisible(), false);
  await choose("close").click();
  await findMapObject(page, request.target.contactId);
  const marker = await page.evaluate(id => {
    const r = document.querySelector("#map").getBoundingClientRect();
    const m = window.__systemUI.state.markers.find(m => m.kind === "contact" && m.id === id);
    return { x: r.left + m.x, y: r.top + m.y };
  }, request.target.contactId);
  await page.mouse.click(marker.x, marker.y, { button: "right" });
  await page.getByRole("menuitem", { name: "Plan coordinated strike" }).click();
  await page.waitForFunction(() => document.querySelector('[data-strike="status"]').textContent.includes("Ready to stage"));
  assert.equal(await choose("review").locator("li").count(), 2);
  assert.match(await choose("review").textContent(), /Timeout → coast/);
  assert.equal(calls.filter(c => c.action === "pattern").length, 1);
  const geometry = await choose("overlay").evaluate((el, shipIds) => {
    const label = el.closest("label"), pane = el.closest("section"), a = label.getBoundingClientRect(), b = pane.getBoundingClientRect();
    const map = document.querySelector("#map").getBoundingClientRect();
    const coversHull = window.__systemUI.state.markers.filter(m => m.kind === "ship" && shipIds.includes(m.id)).some(m => {
      const x = m.x + map.left, y = m.y + map.top;
      return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
    });
    return { contained: a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom,
      width: b.width, height: b.height, overflow: pane.scrollWidth > pane.clientWidth, coversHull };
  }, request.shipIds);
  const output = process.env.STRIKE_WORKFLOW_SHOTS;
  if (output) {
    await fs.mkdir(output, { recursive: true });
    await page.screenshot({ path: path.join(output, "planning-reviewed-1920x1080.png") });
  }
  assert.equal(geometry.contained, true);
  assert.equal(geometry.overflow, false);
  assert.equal(geometry.coversHull, false);
  assert.ok(geometry.width <= 380 && geometry.height <= 410, JSON.stringify(geometry));
  await choose("overlay").press("Space");
  assert.equal(await choose("overlay").isChecked(), false);
  await choose("stage").click();
  await page.waitForFunction(() => !!window.__systemUI.state.strikeStaged);
  assert.equal((await api()).submitted, false);
  assert.equal(await page.locator("#continueRemaining").getAttribute("aria-disabled"), "true");
  await page.keyboard.press("Escape");
  await page.click("#roll");
  await page.waitForFunction(() => window.__systemUI.state.view.submitted);
  assert.deepEqual(calls.filter(c => c.action === "pattern").map(c => c.body.request.kind), ["missile-strike", "stage-strike"]);
  const submitted = calls.find(c => c.action === "orders").body;
  const validated = calls.find(c => c.action === "validate" && c.body.phase === "orders").body;
  assert.deepEqual(submitted.command, validated.command);
  assert.equal(submitted.command.continue.length, (await api()).own.length - 2);
  assert.deepEqual(errors, []);
});
