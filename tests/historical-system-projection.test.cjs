"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto"), Module = require("node:module");
const { PINS, loadProjection } = require("./historical-system-projection.cjs");
const root = path.resolve(process.env.HISTORICAL_SOURCE_ROOT || process.cwd());
const cache = path.join(root, ".test-work/turn-cost-profile/late-world-2");
const closure = path.join(root, ".test-work/turn-cost-profile/history-single-copy-1");
const options = { buildDir: path.join(cache, "builds", PINS.build),
  hostFile: path.join(closure, "candidate-system-service.cjs"),
  sourceLoaderFile: path.join(closure, "sources/tests/late-world-runtime.cjs") };
const available = Object.values(options).every(filename => fs.existsSync(filename));
const sha = text => crypto.createHash("sha256").update(text).digest("hex");
const copy = value => structuredClone(value);
function freeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const d of Object.values(Object.getOwnPropertyDescriptors(value))) if (Object.hasOwn(d, "value")) freeze(d.value, seen);
  return Object.freeze(value);
}
let reference, hostState, seam;
test.before(() => {
  if (!available) return;
  assert.equal(sha(fs.readFileSync(options.sourceLoaderFile)), PINS.loader);
  assert.equal(sha(fs.readFileSync(path.join(closure, "sources/json-hash.cjs"))), PINS.jsonHash);
  reference = require(options.sourceLoaderFile).isolatedSources(cache, PINS.build);
  const host = fs.readFileSync(options.hostFile, "utf8");
  assert.equal(sha(host), PINS.host);
  const template = host.split("\n").slice(344, 361).join("\n") + "\n";
  const mod = new Module(options.hostFile + ".independent-reference");
  mod._compile(`"use strict";\n${template}\nmodule.exports=state;`, mod.id);
  hostState = mod.exports;
  seam = loadProjection(options);
  assert.equal(seam.source.hostStateSHA256, sha(template));
  assert.equal(seam.source.observeSHA256, sha(reference.game.observe.toString()));
});
function fixture({ single = false, cadence = "fixed-planning" } = {}) {
  const S = reference.game, w = S.create(1573, 27319, { relicCount: single ? 1 : 3,
    victoryTarget: single ? 1 : 2, decisionCadence: cadence });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 1, sensor: 1, capture: 1, laser: 1, shield: 1 };
    S.deploy(w, side, plan);
  }
  w.time = 123.625; w.turn = 50; w.mode = "tactical";
  const shared = { retained: ["same-object", { extra: 7 }] };
  w.futureUnknown = { sharedA: shared, sharedB: shared };
  const cp34 = { version: 1, time: 100.625, journalLength: 1, frameHash: "tiny-cp34",
    runner: { version: 1, state: { version: 1, root: ["ref", 0],
      nodes: [["object", [["clock", ["number", "-0"]], ["noise", ["ref", 1]]]], ["rng", { kind: "normal", state: 42 }]] } } };
  w.engagement = { originTime: .625, shipIds: w.ships.map(s => s.id), runnerCheckpoint: cp34,
    config: { dt: .05, untouched: shared }, journal: [{ before: "unchanged", delta: shared }] };
  w.tacticalFrame = { time: 123, bodies: [], contacts: [] };
  for (const ship of w.ships) {
    Object.assign(ship, { layer: 0, x: ship.side === "a" ? 0 : 1500, y: 0, vx: 1, vy: 0,
      nextFleetReport: 122, flight: { mode: "coast", startedAt: 17.125 },
      captainReview: { time: 121.5, signatures: { retained: ship.side }, pendingEvents: ["damage"] },
      receivedIntel: { contacts: {}, bearings: [{ epoch: 90.5, receivedAt: 91.25 }],
        seen: { [`${ship.side}-evidence`]: true }, messages: [{ text: `${ship.side}-only-message`, sentAt: 120.5 }],
        friendly: {}, operations: {}, extraUnknown: shared } });
    ship.inventory[0].hp -= 1;
    ship.inventory[1].hp = 0;
    ship.inventory[2].nextSample = 122.75;
    const capture = ship.inventory.find(m => m.type === "capture");
    ship.flight = { mode: "sequence", startedAt: 17.125,
      legs: [{ mode: "capture", bodyId: "planet-1", moduleId: capture.id, timeout: 900 },
        { mode: "coast", duration: 10 }] };
    ship.flightProgress = { index: 0, startedAt: 119.875, status: "running", transitions: [] };
    ship.extraction = { active: true, bodyId: "planet-1", status: "coupling",
      excavation: 7200, coupling: 2.5, lastAt: 123.125, changedAt: 121.125 };
    capture.captureState = { flight: copy(ship.flight.legs[0]), extraction: copy(ship.extraction),
      captureSince: 121.125, captureProgress: 2.5 };
    ship.gatewayGuidance = { at: 120, until: 150, force: { x: .25, y: -.125 }, signature: "retained-no-retune" };
    ship.captain.program.watch = { verbs: [], points: [], escalations: [], decisionSeconds: 300 };
    ship.inventory.find(m => m.type === "laser").nextFire = 124.125;
    ship.interceptPlan = { startedAt: 80.5, target: { id: `${ship.side}-track` },
      engagement: { retained: true, source: ship.side } };
    w.history[ship.id] = Array.from({ length: 7 }, (_, i) => ({
      time: 119 + Math.floor(i / 2), x: ship.x + i, y: 0, layer: i < 4 ? 0 : 1, segment: i < 4 ? 0 : 1 }));
    const contact = { id: `${ship.side}-track`, ownerId: ship.id, sourceId: ship.id, kind: "track", layer: 0,
      x: ship.x + 100, y: 1, vx: 1, vy: 0, epoch: 120, receivedAt: 121, deliveredAt: 122, sentAt: 120.5,
      observations: 3, positionSigma: 2, velocitySigma: .1,
      sourceKey: `${ship.side}-not-public`, extraUnknown: { identity: ship.side } };
    w.tacticalFrame.contacts.push(contact);
    const intel = w.intel[ship.side];
    Object.assign(intel, { contacts: [{ ...copy(contact), epoch: 100, deliveredAt: 101, receiverOnly: true }],
      anchored: { fix: { kind: "body", bodyId: ship.side === "a" ? "planet-1" : "planet-2", epoch: 90.25 },
        bearings: [{ epoch: 89.75, receivedAt: 91.5 }], fixes: [], candidates: [{ evidenceId: ship.side }] },
      mobile: { bearings: [], tracks: [] }, bearings: [{ anchored: true, receivedAt: 91.5, observerId: ship.id }],
      bodyEvidence: { "planet-1": { observedAt: 91, receivedAt: 92 } },
      operations: [{ evidenceId: ship.side, bodyId: "planet-1", receivedAt: 110 }],
      localSites: {}, securedSites: {}, fix: single ? null : { kind: "body", bodyId: "planet-1", epoch: 90.25 } });
  }
  const dead = copy(w.ships[0]); dead.id = "a-dead"; dead.alive = false;
  dead.inventory.forEach((m, i) => { m.id = `dead-${i}`; m.hp = 0; });
  dead.tombstone = { at: 115, unknown: shared };
  w.ships.push(dead); w.history[dead.id] = [{ time: 115, x: 0, y: 0 }];
  Object.assign((w.relics || [w.relic])[0], { kind: "carried",
    moduleId: w.ships[0].inventory.find(m => m.type === "capture").id, carrierId: "stale-cache-not-authority" });
  w.nextSense = 120; w.nextSurvey = 121;
  w.pendingReports = [{ type: "retained", sentAt: 121, arrivedAt: 130, data: shared }];
  w.fleetRadio = { pending: [{ originId: "a", sentAt: 120.25, data: shared }], published: { x: "evidence" } };
  w.lastAdvance = { defaultDuration: 600, agreedDuration: 60, actualDuration: 30,
    causes: [{ reason: "public" }, { side: "a", reason: "a-only-cause" }, { side: "b", reason: "b-only-cause" }],
    notices: [{ side: "a", notice: "a-only-notice" }, { side: "b", notice: "b-only-notice" }] };
  w.turnReport = { startTime: 90, endTime: w.time, sides: {
    a: { notices: ["a-only-report"], counts: { damage: 1 } },
    b: { notices: ["b-only-report"], counts: { fire: 2 } } } };
  w.events.push({ type: "retained", time: 120, side: "a", text: "a-only-event" },
    { type: "retained", time: 120, side: "b", text: "b-only-event" });
  return { world: w, pending: { a: { duration: 600, private: "a-only-pending" }, b: { duration: 60, private: "b-only-pending" } },
    saved: { id: "tiny-same-world", buildId: PINS.build, continuation: { parent: "original", unknown: shared },
      history: [{ phase: "orders", side: "a", turn: 49, command: { duration: 600, continueWindows: 2 } },
        { phase: "orders", side: "b", turn: 49, command: { duration: 60, continueWindows: 1 } }] },
    transitionFailure: { code: "retained-failure", at: 119.25 }, resolving: false,
    runtime50: { version: 1, time: w.time, journalLength: 44, mustNotInstall: shared } };
}
const expected = (entry, side) => hostState({ ...copy(entry), game: reference.game }, side);
const check = (name, fn) => test(name, { skip: available ? false : "Exact private historical source fixtures are not installed." }, fn);

check("historical projection pins actual old SYSTEM/combat, exact HOST template and every public asset", () => {
  assert.equal(seam.source.publicBuild, PINS.build);
  assert.equal(seam.source.publicFiles["system-model.js"].sha256, PINS.system);
  assert.equal(seam.source.publicFiles["combat-model.js"].sha256, PINS.combat);
  assert.equal(seam.source.hostSHA256, PINS.host);
  assert.equal(seam.source.adapterSHA256, sha(fs.readFileSync(require.resolve("./historical-system-projection.cjs"))));
  assert.equal(Object.keys(seam.source.publicFiles).length, 30);
  for (const name of ["SYSTEM.create", "SYSTEM.advance", "SYSTEM.preview", "SYSTEM.sense",
    "SYSTEM.deliver", "Battle.checkpoint", "Battle.__benchmarkBuildRunner", "Captains.ensure", "Captains.review",
    "Combat.createInteractiveRun", "Combat.createPhasedRun", "Combat.runScenario", "Combat.runScenarioAsync"])
    assert.ok(seam.source.guardedExports.includes(name), name);
  assert.deepEqual(Object.keys(require("./historical-system-projection.cjs")).sort(), ["PINS", "loadProjection"]);
  assert.match(seam.source.resourceStatus, /^unknown:/);
  assert.match(seam.source.nativeAttachment, /not implemented/);
});

check("historical projection complete A/B outputs match source-exact functions on the SAME tiny full world", () => {
  const entry = fixture(), before = copy(entry), cp34 = entry.world.engagement.runnerCheckpoint;
  const shared = entry.world.futureUnknown.sharedA;
  freeze(entry);
  for (const side of ["a", "b"]) {
    const result = seam.project(entry, side);
    assert.deepEqual(result, expected(before, side));
    assert.strictEqual(result.ownPending, entry.pending[side]);
    const other = side === "a" ? "b" : "a", serialized = JSON.stringify(result);
    for (const kind of ["message", "cause", "notice", "report", "event", "pending"])
      assert.ok(!serialized.includes(`${other}-only-${kind}`), `${side} leaked ${kind}`);
    assert.equal(result.contacts.find(c => c.id === `${side}-track`).epoch, 120.625);
    assert.equal(result.contacts.find(c => c.id === `${side}-track`).deliveredAt, 122.625);
    assert.equal(result.relic.fix.epoch, 90.25);
    assert.equal(result.rollout.requestedDuration, side === "a" ? 1200 : 60);
    assert.equal(result.own.find(s => s.id === entry.world.ships[side === "a" ? 0 : 1].id).cargoCount, side === "a" ? 1 : 0);
  }
  assert.deepEqual(entry, before);
  assert.strictEqual(entry.world.engagement.runnerCheckpoint, cp34);
  assert.notStrictEqual(cp34, entry.runtime50);
  assert.strictEqual(entry.world.futureUnknown.sharedA, shared);
  assert.strictEqual(entry.world.futureUnknown.sharedA, entry.world.futureUnknown.sharedB);
  assert.equal(entry.world.nextSense, 120);
  assert.equal(entry.world.ships[0].nextFleetReport, 122);
  assert.equal(entry.world.ships[0].flightProgress.startedAt, 119.875);
  assert.equal(entry.world.ships[0].extraction.lastAt, 123.125);
  assert.equal(entry.world.ships[0].gatewayGuidance.at, 120);
});

check("historical projection isolates frozen legacy fix fallback for BOTH sides without installing a runtime", () => {
  const entry = fixture({ single: true }), before = copy(entry);
  freeze(entry);
  for (const side of ["a", "b"]) {
    assert.equal(entry.world.intel[side].fix, null);
    const result = seam.project(entry, side);
    assert.deepEqual(result, expected(before, side));
    assert.equal(result.relic.fix.bodyId, side === "a" ? "planet-1" : "planet-2");
    assert.equal(entry.world.intel[side].fix, null);
  }
  assert.deepEqual(entry, before);
});

check("historical projection retains already-selected legacy fix, terminal output and standard-cadence wrapper shape", () => {
  const entry = fixture({ single: true, cadence: "standard" });
  for (const intel of Object.values(entry.world.intel)) intel.fix = { kind: "body", bodyId: "planet-3", epoch: 85.5 };
  entry.world.phase = "complete"; entry.world.winner = "a";
  entry.world.events.push({ type: "relic-extracted", time: entry.world.time, truthOnly: true });
  const before = copy(entry); freeze(entry);
  for (const side of ["a", "b"]) {
    const result = seam.project(entry, side);
    assert.deepEqual(result, expected(before, side));
    assert.equal(result.relic.fix.bodyId, "planet-3");
    assert.equal(Object.hasOwn(result, "resolving"), false);
    assert.equal(result.outcome.reason, "relic-extracted");
  }
  assert.deepEqual(entry, before);
});

check("historical projection never reads heavy retained fields, runtime50 or opposing private intel, even in legacy facade", () => {
  for (const single of [false, true]) for (const side of ["a", "b"]) {
    const entry = fixture({ single }), target = expected(entry, side), descriptors = [];
    let reads = 0, writes = 0;
    function poison(object, key) {
      const descriptor = { enumerable: true, configurable: true,
        get() { reads++; throw new Error(`Unread retained field accessed: ${key}`); },
        set() { writes++; throw new Error(`Retained field written: ${key}`); } };
      Object.defineProperty(object, key, descriptor); descriptors.push([object, key, descriptor.get, descriptor.set]);
    }
    for (const key of ["runnerCheckpoint", "config", "journal", "initialFlights", "initialShips"])
      poison(entry.world.engagement, key);
    poison(entry.world.intel, side === "a" ? "b" : "a");
    poison(entry.world.tacticalFrame, "bodies");
    poison(entry.world, "unreadHistoryArchive");
    poison(entry.world, "emissionEvents");
    poison(entry.saved, "initialState");
    poison(entry, "runtime50");
    poison(entry, "game");
    freeze(entry);
    assert.deepEqual(seam.project(entry, side), target);
    assert.equal(reads, 0); assert.equal(writes, 0);
    for (const [object, key, get, set] of descriptors) {
      assert.strictEqual(Object.getOwnPropertyDescriptor(object, key).get, get);
      assert.strictEqual(Object.getOwnPropertyDescriptor(object, key).set, set);
    }
  }
});

check("historical projection source gate rejects overrides, wrong closure selection and altered HOST bytes before execution", () => {
  assert.throws(() => loadProjection({ ...options, overrides: { "combat-model.js": "not allowed" } }),
    { code: "HISTORICAL_PROJECTION_INPUT" });
  assert.throws(() => loadProjection({ ...options, buildDir: path.join(closure, "sources") }),
    { code: "HISTORICAL_PROJECTION_INPUT" });
  const scratch = path.resolve(".test-work/historical-system-projection-tests", String(process.pid));
  fs.mkdirSync(scratch, { recursive: true });
  try {
    const wrong = path.join(scratch, "candidate-system-service.cjs");
    fs.writeFileSync(wrong, '"use strict"; throw new Error("Must not execute");\n', { flag: "wx", mode: 0o600 });
    assert.throws(() => loadProjection({ ...options, hostFile: wrong }),
      error => error.code === "HISTORICAL_PROJECTION_INPUT" && /identity mismatch/.test(error.message));
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    try { fs.rmdirSync(path.dirname(scratch)); } catch (error) { if (error.code !== "ENOTEMPTY") throw error; }
  }
});

check("historical projection rejects active resolutions without touching accepted state", () => {
  const entry = fixture(), before = copy(entry);
  entry.resolving = true;
  assert.throws(() => seam.project(entry, "a"), { code: "HISTORICAL_PROJECTION_INPUT" });
  entry.resolving = false;
  assert.throws(() => seam.project(entry, "opponent"), { code: "HISTORICAL_PROJECTION_INPUT" });
  assert.deepEqual(entry, before);
});

check("historical projection finishes with zero forbidden calls and zero native advances; large-state resources stay unknown", () => {
  assert.equal(seam.diagnostics().forbidden, 0);
  assert.equal(seam.diagnostics().historicalAdvanceCalls, 0);
  assert.equal(reference.metrics.advanceCalls, 0);
  assert.ok(seam.diagnostics().projections >= 10);
  assert.match(seam.source.resourceStatus, /do not bound.*large-fixture\/native parity/);
});
