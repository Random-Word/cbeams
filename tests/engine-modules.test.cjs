"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Fleet = require("../fleet-intelligence.js");

const ROOT = path.resolve(__dirname, "..");

test("Fleet owner accessors maintain evidenceRevision, bubble projection, and planning isolation", () => {
  const hull = { id: "a-1", side: "A", layer: 2 };
  // Uninitialized hulls return undefined without allocating containers.
  assert.equal(Fleet.contactsOf(hull), undefined);
  assert.equal(Fleet.contactOf(hull, "c-1"), undefined);
  assert.equal(Fleet.contactAliasesOf(hull), undefined);
  assert.equal(Fleet.retiredContactsOf(hull), undefined);
  assert.equal(Fleet.friendlyOf(hull, "a-2"), undefined);
  assert.equal(Fleet.friendliesOf(hull), undefined);

  // Planning intel installation & friendly fixes route through Fleet owner helpers.
  Fleet.installPlanningIntel(hull, { contacts: { "c-1": { id: "c-1", x: 50, y: 60 } }, contactAliases: {} });
  assert.equal(Fleet.contactOf(hull, "c-1")?.x, 50);
  Fleet.setFriendlyFix(hull, "a-2", { id: "a-2", x: 10, y: 20, epoch: 5 });
  assert.equal(Fleet.friendlyOf(hull, "a-2")?.x, 10);

  // Projected contacts update through owner helpers and stripForPlanning removes opposing intel cleanly.
  Fleet.setProjectedContacts(hull, { "c-2": { id: "c-2", x: 99, y: 1 } });
  assert.equal(Fleet.contactOf(hull, "c-2")?.x, 99);
  assert.equal(Fleet.contactOf(hull, "c-1"), undefined);

  const strippedOpposing = Fleet.stripForPlanning(hull, true);
  assert.equal(Fleet.contactsOf(strippedOpposing), undefined);
  assert.equal(Fleet.friendlyOf(strippedOpposing, "a-2"), undefined);
  // Original hull remains untouched.
  assert.equal(Fleet.contactOf(hull, "c-2")?.x, 99);
});

test("Fleet.rebindChildContacts rebinds child contacts with origin and ownerId without mutating source records", () => {
  const original = Object.freeze({ id: "c-1", x: 12, y: 34, ownerId: "a-1" });
  const child = { id: "a-2", side: "A", layer: 2 };
  Fleet.installPlanningIntel(child, { contacts: { "c-1": original } });
  Fleet.rebindChildContacts(child, "a-1", "a-2");
  const rebound = Fleet.contactOf(child, "c-1");
  assert.equal(rebound.ownerId, "a-2");
  assert.deepEqual(rebound.origin, { observerId: "a-1", trackId: "c-1" });
  assert.equal(original.ownerId, "a-1");
});

test("extracted engine modules export clean factories/helpers and load with zero side-effect cycles", () => {
  const helpers = require(path.join(ROOT, "combat-helpers.js"));
  assert.equal(typeof helpers.liveReplay, "function", "combat-helpers.js must export liveReplay");
  assert.equal(typeof helpers.wrapAngle, "function", "combat-helpers.js must export wrapAngle");
  const factories = [
    "combat-passive.js",
    "combat-fire-control.js",
    "combat-validation.js",
    "system-sensing.js",
    "system-navigation.js",
    "system-forecast.js",
    "system-validation.js",
    "captain-observation.js",
    "captain-validation.js",
    "play-state-combat.js",
    "play-state-inspect.js",
    "play-state-routes.js",
    "play-state-situation.js",
  ];
  for (const name of factories) {
    const mod = require(path.join(ROOT, name));
    assert.equal(typeof mod.create, "function", `${name} must export a create(deps) factory`);
  }
});

test("HTML browser pages load all engine scripts in valid dependency order and execute core APIs", () => {
  const pages = [
    { file: "combat-training.html", expectedGlobals: ["SignalStrategy", "CombatHelpers", "CombatModel", "CombatPassive", "CombatFireControl", "CombatValidation"] },
    { file: "game.html", expectedGlobals: ["SignalStrategy", "CombatHelpers", "CombatModel", "TacticalGame", "CombatPassive", "CombatFireControl", "CombatValidation"] },
    { file: "system.html", expectedGlobals: ["CbeamsPlayState", "CbeamsPlayCommands", "CbeamsCaptainOrders", "CbeamsCaptainReflexes", "CbeamsPlayStateCombat", "CbeamsPlayStateSituation", "CbeamsPlayStateInspect", "CbeamsPlayStateRoutes"] },
  ];
  for (const { file, expectedGlobals } of pages) {
    const html = fs.readFileSync(path.join(ROOT, file), "utf8");
    const scripts = [...html.matchAll(/<script\s+[^>]*src=["']([^"']+)["']/g)]
      .map(m => m[1].replace(/^\//, "").split("?")[0])
      .filter(s => !/^https?:\/\//i.test(s) && s !== "game.js" && s !== "system.js" && s !== "combat-training.js" && s !== "tactical-ui.js");

    const sandbox = {
      console, Math, Date, Map, Set, WeakMap, WeakSet, Array, Object, Number, String, Boolean, RegExp, Error, TypeError, RangeError, JSON,
      Float64Array, Float32Array, Int32Array, Uint32Array, Uint8Array, Uint16Array, ArrayBuffer, DataView, TextEncoder,
      parseInt, parseFloat, isNaN, isFinite, Symbol, Promise, Proxy, Reflect, structuredClone,
      performance: { now: () => 0 },
      setTimeout, clearTimeout,
      addEventListener: () => {},
      removeEventListener: () => {},
      location: { search: "", href: "http://localhost/", pathname: "/" },
      document: { addEventListener: () => {}, querySelector: () => null, getElementById: () => null },
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    const ctx = vm.createContext(sandbox);

    for (const src of scripts) {
      const code = fs.readFileSync(path.join(ROOT, src), "utf8");
      assert.doesNotThrow(() => vm.runInContext(code, ctx, { filename: src }),
        `${file}: failed loading ${src} in browser script order`);
    }
    for (const g of expectedGlobals) {
      assert.ok(sandbox[g], `${file}: expected browser global ${g} after loading scripts`);
    }

    // Invoke real browser APIs end-to-end (not merely global existence).
    if (sandbox.CombatModel) {
      assert.ok(Array.isArray(sandbox.SignalStrategy.IDS) && sandbox.SignalStrategy.IDS.length > 0);
      assert.equal(typeof sandbox.SignalStrategy.resolve, "function");
      const cfg = sandbox.CombatModel.createScenario();
      assert.doesNotThrow(() => sandbox.CombatModel.validateConfig(cfg));
      assert.ok(cfg && Number.isFinite(cfg.dt) && cfg.dt > 0);
    }
    if (sandbox.CbeamsPlayState && sandbox.CbeamsPlayCommands) {
      const cmdSchema = sandbox.CbeamsPlayCommands.command;
      assert.doesNotThrow(() => sandbox.CbeamsPlayCommands.validate({ duration: 60, continue: ["a-1"] }, cmdSchema));
      const view = sandbox.CbeamsPlayState.commander({
        matchId: "vm-test", side: "a", phase: "planning", time: 0, turn: 1,
        own: [{ id: "a-1", alive: true, layer: 2, x: 0, y: 0, vx: 0, vy: 0, inventory: [{ id: "d-1", type: "drive", hp: 10 }] }],
        contacts: [], bodies: [],
      });
      const sit = sandbox.CbeamsPlayState.situation(view);
      assert.equal(sit.ships.length, 1);
      assert.equal(sit.ships[0].id, "a-1");
    }
  }
});

test("fleet-contact-bubbles unionContacts is order-independent across all 6 permutations and normalizes bidirectional aliases", () => {
  const Bubbles = require("../fleet-contact-bubbles.js");
  const base = (id, observationId, epoch, x, extra = {}) => ({
    id, observationId, kind: "track", layer: 0, ownerId: "a-1",
    epoch, measurementEpoch: epoch, deliveredAt: epoch,
    x, y: 0, vx: 0, vy: 0, positionSigma: 1, velocitySigma: 1, observations: 4, ...extra,
  });
  // Picture A has id=c1/obs=o1, Picture C has id=c2/obs=o2, Picture B bridges them with id=c2/obs=o1.
  // Construct fresh contact objects per permutation so prior merges never cross-contaminate later permutations.
  const makeLists = () => [
    [base("c1", "o1", 10, 1000)],
    [base("c2", "o1", 12, 1001)],
    [base("c2", "o2", 15, 1002)],
  ];
  const perms = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2],
    [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  for (const p of perms) {
    const lists = makeLists();
    const aliases = {};
    const merged = Bubbles.unionContacts(p.map(i => lists[i]), aliases);
    assert.equal(merged.length, 1, `expected 1 collapsed contact for perm ${p}, got ${merged.length}`);
    const survivor = merged[0];
    assert.equal(survivor.epoch, 15, `expected newest epoch 15 for perm ${p}`);
    assert.equal(survivor.x, 1002, `expected newest x=1002 for perm ${p}`);
    assert.equal(aliases[survivor.id], undefined, `survivor ${survivor.id} must never be aliased away (perm ${p})`);
    assert.ok(!(survivor.mergedFrom || []).includes(survivor.id), `survivor must not appear in its own mergedFrom (perm ${p})`);
    const ship = { receivedIntel: { contacts: { [survivor.id]: survivor }, contactAliases: aliases } };
    for (const origId of ["c1", "c2"]) {
      const resolved = Fleet.resolveContactId(ship, origId);
      assert.equal(resolved, survivor.id, `original id ${origId} must resolve to live survivor ${survivor.id} (perm ${p})`);
    }
  }

  // Bidirectional alias cycle regression: picture 1 has active c1, picture 2 has active c2 + alias c1->c2 + c0->c2.
  const biAliases = { c1: "c2", c0: "c2" };
  const biMerged = Bubbles.unionContacts([
    [base("c1", "o1", 10, 1000)],
    [base("c2", "o1", 12, 1001, { mergedFrom: ["c1"] })],
  ], biAliases);
  assert.equal(biMerged.length, 1);
  assert.equal(biMerged[0].id, "c1");
  assert.equal(biAliases.c1, undefined, "stale alias c1->c2 must be deleted when c1 survives");
  assert.equal(biAliases.c2, "c1");
  assert.equal(biAliases.c0, "c1", "transitive alias c0->c2 must redirect to final survivor c1");
  assert.ok(!(biMerged[0].mergedFrom || []).includes("c1"), "survivor must not appear in its own mergedFrom");
  const joinedShip = { receivedIntel: { contacts: { c1: biMerged[0] }, contactAliases: biAliases } };
  for (const id of ["c0", "c1", "c2"]) {
    assert.equal(Fleet.resolveContactId(joinedShip, id), "c1");
  }
});

test("Fleet.settleBubbles binds, rebinds, and releases optional bubbleFields cleanly without stale or hull-local state", () => {
  const mkShip = (id, x) => ({ id, side: "a", layer: 0, alive: true, x, y: 0, vx: 0, vy: 0,
    inventory: [{ id: `${id}-m`, type: "sensor", hp: 100 }] });
  const a = mkShip("a-1", 0);
  const b = mkShip("a-2", 500000);
  const w = { time: 0, rulesVersion: 20, ships: [a, b] };
  Fleet.settleBubbles(w);
  const picA = Fleet.receiverPicture(a);
  const picB = Fleet.receiverPicture(b);
  assert.notEqual(picA, picB);
  const r0 = picA.evidenceRevision || 0;
  // Re-running settleBubbles on unchanged state must NOT bump evidenceRevision (preserves live-replay parity).
  Fleet.settleBubbles(w);
  assert.equal(picA.evidenceRevision || 0, r0, "no-op settleBubbles must not mutate evidenceRevision");
  assert.ok(!Object.keys(a.receivedIntel).includes("survey"), "undefined optional bubbleFields must not enumerate");

  // First write via ship.receivedIntel must propagate evidenceRevision to the bubble picture (never hull-local).
  const c = { id: "c-1", kind: "track", layer: 0, x: 10, y: 20, epoch: 1, deliveredAt: 1 };
  Fleet.setContact(a.receivedIntel, c.id, c);
  assert.ok((picA.evidenceRevision || 0) > r0, "setContact on receivedIntel must bump picture.evidenceRevision");
  assert.equal(a.receivedIntel.evidenceRevision, picA.evidenceRevision);
  const r1 = picA.evidenceRevision;
  const wCopy = Fleet.writableContact(picA, Fleet.contactOf(a, "c-1"));
  wCopy.x = 42;
  Fleet.storeContact(picA, wCopy);
  assert.ok(picA.evidenceRevision > r1, "storeContact must bump evidenceRevision");
  assert.equal(Fleet.contactOf(a, "c-1")?.x, 42);
  assert.equal(a.receivedIntel.contacts["c-1"]?.x, 42);

  // Rebind regression: ship b has survey on picB; joining a's root (without survey) must NOT leave b pointing at picB.
  picB.survey = { stale: true };
  assert.equal(b.receivedIntel.survey?.stale, true);
  b.x = 1000;
  w.time = 1;
  Fleet.settleBubbles(w);
  const joinedPic = Fleet.receiverPicture(b);
  assert.equal(joinedPic, Fleet.receiverPicture(a));
  assert.equal(b.receivedIntel.survey, joinedPic.survey, "rebound hull must read joined picture survey, not discarded picture");
  b.receivedIntel.survey = { fresh: true };
  assert.equal(joinedPic.survey?.fresh, true, "writing survey on rebound hull must write to active picture");
  assert.equal(picB.survey?.stale, true, "writing survey on rebound hull must never mutate discarded picture");

  // Release regression: killing b releases it; undefined optional bubbleFields must have no stale getter to joinedPic.
  joinedPic.survey = undefined;
  b.alive = false;
  w.time = 2;
  Fleet.settleBubbles(w);
  assert.equal(Object.getOwnPropertyDescriptor(b.receivedIntel, "survey")?.get, undefined,
    "release must strip getters for undefined bubbleFields");
  b.receivedIntel.survey = { detached: true };
  assert.equal(joinedPic.survey, undefined, "mutating released hull must never write back to prior bubble picture");
});

test("standalone system-formation and captain-mutual-aid APIs work in fresh processes without global side effects", () => {
  const { execFileSync } = require("node:child_process");
  // 1. Fresh process: system-formation.stationTarget reads friendly nav without loading system-core.js.
  const formationOut = execFileSync(process.execPath, ["-e", `
    const F = require("./system-formation.js");
    const ship = {
      id: "a-2", layer: 0, x: 0, y: 0, vx: 0, vy: 0,
      flightProgress: { arrivedAt: 10 },
      receivedIntel: { friendly: { "a-1": { id: "a-1", layer: 0, x: 100, y: 50, vx: 2, vy: 0, epoch: 10, alive: true } } },
    };
    const flight = { maintainStation: true, _formation: { leadId: "a-1", arrivalAt: 10, leadOffset: { x: 10, y: -5 } } };
    const pt = F.stationTarget(ship, flight, 15);
    console.log(JSON.stringify(pt));
  `], { cwd: ROOT, encoding: "utf8" }).trim();
  const pt = JSON.parse(formationOut);
  assert.equal(pt.x, 120);
  assert.equal(pt.y, 45);

  // 2. Fresh process: captain-mutual-aid.forecast works standalone for both denials and positive rescues.
  const aidDenyOut = execFileSync(process.execPath, ["-e", `
    const Aid = require("./captain-mutual-aid.cjs");
    const res = Aid.forecast(
      { time: 0, own: { id: "a-1", layer: 0, x: 0, y: 0, inventory: [] }, standingOrders: { authority: { dock: false, communicate: true, flightModes: ["coast", "station"] } }, intelligence: { friendly: [] } },
      { from: "a-2", aid: { mass: 10 } },
      { maxDetourKm: 1000, maxAwaySeconds: 120, minClearanceKm: 2, abandonCapture: false }
    );
    console.log(JSON.stringify(res));
  `], { cwd: ROOT, encoding: "utf8" }).trim();
  assert.deepEqual(JSON.parse(aidDenyOut), { feasible: false, reason: "dock-authority" });

  // 2b. Fresh process: real 600 km rescue packet forecasts feasible rendezvous standalone (without prior system-model load).
  const S = require("../system-model.js");
  const C = require("../captain-model.js");
  const O = require("../captain-orders.js");
  const rw = S.create(1573, 12, { rulesVersion: 19 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, rw.entryBearings[side], rw.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 8, laser: 2, sensor: 2, shield: 1, capture: 1 };
    S.deploy(rw, side, plan);
  }
  const rescuer = rw.ships[0];
  const splitDrives = rescuer.inventory.filter(m => m.type === "drive").slice(5);
  const stranded = S.Topology.split(rw, rescuer, [...splitDrives, rescuer.inventory.find(m => m.type === "laser"),
    rescuer.inventory.find(m => m.type === "sensor")].map(m => m.id), "a-stranded");
  for (const d of splitDrives) d.hp = 0;
  S.Topology.derive(stranded);
  rw.bodies = [{ id: "moon", name: "Test moon", kind: "moon", x: 0, y: 0, vx: 0, vy: 0, radius: 1000, mu: 100000 }];
  for (const h of rw.ships) {
    Object.assign(h, { layer: 0, x: 2100, y: h === rescuer ? 600 : 0, vx: -8, vy: 0, flight: { mode: "coast", startedAt: 0 } });
    Fleet.ensure(h);
  }
  rw.ships[1].layer = 2; rw.ships[1].x = 1000000;
  rescuer.vx += 0.25;
  rescuer.flight = { mode: "burn", heading: 0, power: 1, duration: 180, startedAt: 0 };
  const rescueProgram = O.compile({ preset: "mutual-aid", params: { maxDetourKm: 5000 } }, rescuer);
  const rescuePacket = C.observation(rw, S, rescuer);
  rescuePacket.standingOrders = rescueProgram;
  const aidRescueOut = execFileSync(process.execPath, ["-e", `
    const fs = require("node:fs");
    const Aid = require("./captain-mutual-aid.cjs");
    const { packet, report, config } = JSON.parse(fs.readFileSync(0, "utf8"));
    console.log(JSON.stringify(Aid.forecast(packet, report, config)));
  `], {
    cwd: ROOT,
    encoding: "utf8",
    input: JSON.stringify({
      packet: rescuePacket,
      report: { from: stranded.id, aid: { mass: S.mass(stranded) } },
      config: rescueProgram.responses[0].mutualAid,
    }),
  }).trim();
  const rescuePlan = JSON.parse(aidRescueOut);
  assert.equal(rescuePlan.feasible, true, `expected standalone feasible rescue: ${aidRescueOut}`);
  assert.ok(rescuePlan.seconds > 0 && rescuePlan.seconds < 110, `expected <110s rescue: ${aidRescueOut}`);

  // 3. loadIsolatedSystem with stubs leaves production SystemFormation.stationTarget untouched.
  const Formation = require("../system-formation.js");
  const { loadIsolatedSystem } = require("./helpers/load-system.cjs");
  loadIsolatedSystem({ stubs: { "./fleet-intelligence.js": { ...Fleet, friendlyOf: () => ({ id: "a-1", layer: 0, x: -999, y: -999, vx: 0, vy: 0, epoch: 10, alive: true }) } } });
  const prodPt = Formation.stationTarget(
    { id: "a-2", layer: 0, x: 0, y: 0, vx: 0, vy: 0, flightProgress: { arrivedAt: 10 },
      receivedIntel: { friendly: { "a-1": { id: "a-1", layer: 0, x: 100, y: 50, vx: 2, vy: 0, epoch: 10, alive: true } } } },
    { maintainStation: true, _formation: { leadId: "a-1", arrivalAt: 10, leadOffset: { x: 10, y: -5 } } },
    15
  );
  assert.equal(prodPt.x, 120);
  assert.equal(prodPt.y, 45);
});

test("json-snapshot enforces single-lookup ECMA-262 toJSON(key), finite deepEqual, and array null parity", () => {
  const Snap = require("../json-snapshot.js");
  const crypto = require("node:crypto");
  const sha = text => crypto.createHash("sha256").update(text).digest("hex");

  let calls = [];
  let getterReads = 0;
  const makeObj = () => Object.defineProperty({}, "toJSON", {
    enumerable: true,
    get() {
      getterReads++;
      return function (key) {
        calls.push(key);
        return { k: key, v: 42 };
      };
    },
  });
  const rootSample = makeObj();
  const rootHash = Snap.hashValue(rootSample);
  assert.equal(getterReads, 1, "hashValue must evaluate toJSON getter exactly once");
  assert.deepEqual(calls, [""], "root toJSON must be called once with empty string key");
  assert.equal(rootHash, sha(JSON.stringify({ k: "", v: 42 })));

  getterReads = 0;
  calls = [];
  const cloned = Snap.cloneJSON(makeObj());
  assert.equal(getterReads, 1, "cloneJSON must evaluate toJSON getter exactly once");
  assert.deepEqual(cloned, { k: "", v: 42 });

  getterReads = 0;
  calls = [];
  const nestedSample = { prop: makeObj(), list: [makeObj(), undefined, () => {}, Symbol("s")] };
  const nestedHash = Snap.hashValue(nestedSample);
  assert.equal(getterReads, 2, "nested hashValue must evaluate each object toJSON getter exactly once");
  assert.deepEqual(calls, ["prop", "0"], "nested toJSON must be called once per object with ECMA-262 key");
  assert.equal(nestedHash, sha(JSON.stringify({ prop: { k: "prop", v: 42 }, list: [{ k: "0", v: 42 }, null, null, null] })));

  assert.equal(Snap.deepEqual(Infinity, -Infinity), false);
  assert.equal(Snap.deepEqual(Infinity, Infinity), true);
  assert.equal(Snap.deepEqual(-Infinity, -Infinity), true);
  assert.equal(Snap.deepEqual(NaN, NaN), true);
  assert.equal(Snap.deepEqual(NaN, Infinity), false);
  assert.equal(Snap.hashValue([Infinity, -Infinity, NaN, undefined]), sha(JSON.stringify([Infinity, -Infinity, NaN, undefined])));
});

test("Wave F invariants: symmetric same-ID mergedFrom, post-join acyclic alias delivery, and immediate survey enumerability", () => {
  const S = require("../system-model.js");
  const Bubbles = require("../fleet-contact-bubbles.js");
  const Targeting = require("../contact-targeting.js");
  const Captains = require("../captain-model.js");

  // 1. Live Fleet.settleBubbles same-ID joins with frozen stored contacts:
  //    (a) newer-first with mergedFrom vs older without mergedFrom must not write to frozen records;
  //    (b) two distinct nonempty mergedFrom histories must yield canonical order & identical hashes in both orders.
  const runLiveJoin = (recA, recB) => {
    const jw = S.create(1573, 21);
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, jw.entryBearings[side], jw.arrival);
      plan.ships = plan.ships.slice(0, 2);
      S.deploy(jw, side, plan);
    }
    const [sA, sB] = jw.ships.filter(s => s.side === "a");
    sA.layer = 0; sA.x = 0; sA.y = 0;
    sB.layer = 0; sB.x = 200000; sB.y = 0;
    Fleet.settleBubbles(jw);
    Fleet.setContact(Fleet.ensure(sA), recA.id, { ...recA, ...(recA.mergedFrom ? { mergedFrom: [...recA.mergedFrom] } : {}) });
    Fleet.setContact(Fleet.ensure(sB), recB.id, { ...recB, ...(recB.mergedFrom ? { mergedFrom: [...recB.mergedFrom] } : {}) });
    assert.ok(Object.isFrozen(Fleet.contactOf(sA, recA.id)), "stored contact must be frozen before join");
    assert.ok(Object.isFrozen(Fleet.contactOf(sB, recB.id)), "stored contact must be frozen before join");
    sB.x = 1000; jw.time = 25;
    Fleet.settleBubbles(jw);
    return Fleet.contactOf(sA, recA.id);
  };
  const baseOld = { id: "c1", kind: "track", layer: 0, x: 0, y: 0, epoch: 10, deliveredAt: 10 };
  const baseNew = { id: "c1", kind: "track", layer: 0, x: 1, y: 0, epoch: 20, deliveredAt: 20, mergedFrom: ["old"] };
  const liveOldFirst = runLiveJoin(baseOld, baseNew);
  const liveNewFirst = runLiveJoin(baseNew, baseOld);
  assert.equal(Targeting.matches(liveOldFirst, "old"), true, "live old-first join must retain mergedFrom");
  assert.equal(Targeting.matches(liveNewFirst, "old"), true, "live new-first join must retain mergedFrom without frozen write crash");
  assert.deepEqual(liveOldFirst.mergedFrom, ["old"]);
  assert.deepEqual(liveNewFirst.mergedFrom, ["old"]);
  assert.equal(Captains.hash(liveOldFirst), Captains.hash(liveNewFirst), "live join hash must be order-independent");

  const histA = { id: "c1", kind: "track", layer: 0, x: 1, y: 0, positionSigma: 5, epoch: 20, deliveredAt: 20, mergedFrom: ["rB"] };
  const histB = { id: "c1", kind: "track", layer: 0, x: 0, y: 0, epoch: 10, deliveredAt: 10, mergedFrom: ["rA"], aliases: ["prior-alias"] };
  const liveHistAB = runLiveJoin(histA, histB);
  const liveHistBA = runLiveJoin(histB, histA);
  assert.deepEqual(liveHistAB.mergedFrom, ["rA", "rB"]);
  assert.deepEqual(liveHistBA.mergedFrom, ["rA", "rB"]);
  assert.deepEqual(liveHistAB.aliases, ["prior-alias"]);
  assert.deepEqual(liveHistBA.aliases, ["prior-alias"]);
  assert.equal(Targeting.matches(liveHistAB, "prior-alias"), true, "newer-first join must retain older aliases");
  assert.equal(Targeting.matches(liveHistBA, "prior-alias"), true, "older-first join must retain older aliases");
  assert.equal(liveHistAB.positionSigma, 5);
  assert.equal(liveHistBA.positionSigma, 5);
  assert.equal(Object.isFrozen(liveHistAB), true, "merged survivor must remain frozen in bubble storage");
  assert.equal(Object.isFrozen(liveHistBA), true, "merged survivor must remain frozen in bubble storage");
  assert.equal(Captains.hash(liveHistAB), Captains.hash(liveHistBA), "asymmetric optional fields + histories must hash identically regardless of join order");

  // Also verify symmetric joins for reports admitted via Fleet.receive (with provenance & asymmetric optional fields).
  const runReceiveJoin = (repA, repB) => {
    const jw = S.create(1573, 21);
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, jw.entryBearings[side], jw.arrival);
      plan.ships = plan.ships.slice(0, 2);
      S.deploy(jw, side, plan);
    }
    const [sA, sB] = jw.ships.filter(s => s.side === "a");
    sA.layer = 0; sA.x = 0; sA.y = 0;
    sB.layer = 0; sB.x = 200000; sB.y = 0;
    Fleet.settleBubbles(jw);
    Fleet.receive(jw, sA, repA);
    Fleet.receive(jw, sB, repB);
    sB.x = 1000; jw.time = 25;
    Fleet.settleBubbles(jw);
    return Fleet.contactOf(sA, "c1");
  };
  const repNew = { id: 100, kind: "contact", originId: "sensor-x", observedAt: 20, sentAt: 20, data: { ...histA, mergedFrom: [...histA.mergedFrom] } };
  const repOld = { id: 200, kind: "contact", originId: "sensor-x", observedAt: 10, sentAt: 10, data: { ...histB, mergedFrom: [...histB.mergedFrom], aliases: [...histB.aliases] } };
  const rxAB = runReceiveJoin(repNew, repOld);
  const rxBA = runReceiveJoin(repOld, repNew);
  assert.equal(Captains.hash(rxAB), Captains.hash(rxBA), "Fleet.receive symmetric join must produce identical contact hash");
  assert.equal(Targeting.matches(rxAB, "prior-alias"), true);
  assert.equal(Targeting.matches(rxBA, "prior-alias"), true);

  // 1b. All 6 permutations of 3 Fleet.receive same-ID reports (authoritative has neither lineage field,
  //     one older supplies aliases, another supplies mergedFrom) must hash identically and remain frozen.
  const triReports = [
    { id: 301, kind: "contact", originId: "sensor-x", observedAt: 20, sentAt: 20,
      data: { id: "c1", kind: "track", layer: 0, x: 2, y: 0, positionSigma: 4, epoch: 20, deliveredAt: 20 } },
    { id: 302, kind: "contact", originId: "sensor-x", observedAt: 10, sentAt: 10,
      data: { id: "c1", kind: "track", layer: 0, x: 0, y: 0, epoch: 10, deliveredAt: 10, aliases: ["prior-alias"] } },
    { id: 303, kind: "contact", originId: "sensor-x", observedAt: 15, sentAt: 15,
      data: { id: "c1", kind: "track", layer: 0, x: 1, y: 0, epoch: 15, deliveredAt: 15, mergedFrom: ["rA"] } },
  ];
  const triPerms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const triHashes = new Set();
  for (const perm of triPerms) {
    const pw = S.create(1573, 22);
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, pw.entryBearings[side], pw.arrival);
      plan.ships = plan.ships.slice(0, 3);
      S.deploy(pw, side, plan);
    }
    const [h0, h1, h2] = pw.ships.filter(s => s.side === "a");
    h0.layer = 0; h0.x = 0; h0.y = 0;
    h1.layer = 0; h1.x = 200000; h1.y = 0;
    h2.layer = 0; h2.x = 400000; h2.y = 0;
    Fleet.settleBubbles(pw);
    [h0, h1, h2].forEach((h, i) => Fleet.receive(pw, h, triReports[perm[i]]));
    h1.x = 1000; h2.x = 2000; pw.time = 25;
    Fleet.settleBubbles(pw);
    const merged = Fleet.contactOf(h0, "c1");
    assert.equal(Object.isFrozen(merged), true, `3-way perm ${perm} must store frozen survivor`);
    assert.equal(Targeting.matches(merged, "prior-alias"), true);
    assert.equal(Targeting.matches(merged, "rA"), true);
    triHashes.add(Captains.hash(merged));
  }
  assert.equal(triHashes.size, 1, "all 6 permutations of 3-report join must produce identical contact hash");

  // 1c. 4-hull bridge join: already-thawed donor absorbed as newer must stay frozen AND retain
  // all historical donor observationIds across later survivor replacements in both report orders.
  const followUpHashes = new Set();
  for (const reverseFollowUps of [false, true]) {
    const bw = S.create(1573, 23);
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, bw.entryBearings[side], bw.arrival);
      plan.ships = plan.ships.slice(0, 4);
      S.deploy(bw, side, plan);
    }
    const [b0, b1, b2, b3] = bw.ships.filter(s => s.side === "a");
    [b0, b1, b2, b3].forEach((h, i) => { h.layer = 0; h.x = i * 200000; h.y = 0; });
    Fleet.settleBubbles(bw);
    Fleet.receive(bw, b0, { id: 401, kind: "contact", originId: "s0", observedAt: 10, sentAt: 10,
      data: { id: "c1", observationId: 101, kind: "track", layer: 0, x: 10, y: 0, epoch: 10, deliveredAt: 10 } });
    Fleet.receive(bw, b1, { id: 402, kind: "contact", originId: "s1", observedAt: 12, sentAt: 12,
      data: { id: "c2", observationId: 102, kind: "track", layer: 0, x: 12, y: 0, epoch: 12, deliveredAt: 12 } });
    Fleet.receive(bw, b2, { id: 403, kind: "contact", originId: "s2", observedAt: 15, sentAt: 15,
      data: { id: "c2", observationId: 103, kind: "track", layer: 0, x: 15, y: 0, epoch: 15, deliveredAt: 15 } });
    Fleet.receive(bw, b3, { id: 404, kind: "contact", originId: "s3", observedAt: 10, sentAt: 10,
      data: { id: "c2", observationId: 101, kind: "track", layer: 0, x: 10, y: 0, epoch: 10, deliveredAt: 10 } });
    const followUps = [
      { id: 405, kind: "contact", originId: "s3", observedAt: 18, sentAt: 18,
        data: { id: "c1", observationId: 104, kind: "track", layer: 0, x: 18, y: 0, epoch: 18, deliveredAt: 18 } },
      { id: 406, kind: "contact", originId: "s3", observedAt: 12, sentAt: 12,
        data: { id: "c3", observationId: 102, kind: "track", layer: 0, x: 12, y: 0, epoch: 12, deliveredAt: 12, aliases: ["flight-alias"] } },
    ];
    if (reverseFollowUps) followUps.reverse();
    for (const msg of followUps) Fleet.receive(bw, b3, msg);
    [b0, b1, b2, b3].forEach((h, i) => { h.x = i * 1000; });
    bw.time = 20;
    Fleet.settleBubbles(bw);
    const bridged = Fleet.contactOf(b0, "c1");
    assert.equal(bridged.epoch, 18);
    assert.equal(Object.isFrozen(bridged), true, "4-hull bridge absorb survivor must be frozen in bubble storage");
    assert.equal(Fleet.contactOf(b1, "c1"), bridged, "all joined hulls must share the same frozen survivor");
    assert.equal(Targeting.matches(bridged, "flight-alias"), true, "historical donor observationId must route follow-up aliases");
    assert.deepEqual(bridged.mergedFrom, ["c2", "c3"]);
    assert.deepEqual(bridged.aliases, ["flight-alias"]);
    followUpHashes.add(Captains.hash(bridged));
  }
  assert.equal(followUpHashes.size, 1, "both follow-up orders on the 4-hull bridge must produce identical hash");

  // 2. Post-join delivery of c2 with mergedFrom:["c1"] must clear stale c2->c1 and leave zero cycles.
  const w = S.create(1573, 19);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 2);
    S.deploy(w, side, plan);
  }
  const [a, b] = w.ships.filter(s => s.side === "a");
  a.layer = 0; a.x = 0; a.y = 0;
  b.layer = 0; b.x = 200000; b.y = 0;
  Fleet.settleBubbles(w);
  Fleet.receive(w, a, {
    id: 9000, kind: "contact", originId: a.id,
    data: { id: "c1", observationId: 101, kind: "track", layer: 0, x: 50, y: 50, epoch: 20, deliveredAt: 20, mergedFrom: ["c2"] },
    observedAt: 20, sentAt: 20,
  });
  Fleet.setContact(Fleet.ensure(b), "c2", { id: "c2", observationId: 101, kind: "track", layer: 0, x: 50, y: 50, epoch: 10, deliveredAt: 10 });
  b.x = 1000;
  w.time = 25;
  Fleet.settleBubbles(w);
  assert.equal(Fleet.resolveContactId(a, "c2"), "c1");
  Fleet.receive(w, a, {
    id: 9001, kind: "contact", originId: b.id,
    data: { id: "c2", observationId: 102, kind: "track", layer: 0, x: 60, y: 60, epoch: 30, deliveredAt: 30, mergedFrom: ["c1"] },
    observedAt: 30, sentAt: 30,
  });
  const aliases = Fleet.ensure(a).contactAliases;
  assert.equal(aliases.c2, undefined, "newly live c2 must not retain stale outgoing alias to c1");
  assert.equal(Fleet.resolveContactId(a, "c1"), "c2");
  assert.equal(Fleet.resolveContactId(a, "c2"), "c2");

  // 3. Direct picture.survey / Fleet.ensureSurvey becomes enumerable immediately on bound hull views
  //    so S.clone(w) captures it and a subsequent idle settleBubbles preserves Captains.hash(w).
  const siteId = w.bodies[0].id;
  Fleet.ensureSurvey(a)[siteId] = { siteId, status: "inspected", epoch: 30 };
  assert.ok(Object.keys(a.receivedIntel).includes("survey"), "survey must enumerate immediately on bound hull");
  assert.ok(Object.keys(b.receivedIntel).includes("survey"), "survey must enumerate immediately on bubble partner");
  const cloned = S.clone(w);
  const clonedA = cloned.ships.find(s => s.id === a.id);
  assert.equal(clonedA.receivedIntel.survey?.[siteId]?.status, "inspected", "S.clone(w) must preserve immediate survey write");
  const hashBefore = Captains.hash(w);
  Fleet.settleBubbles(w);
  assert.equal(Captains.hash(w), hashBefore, "idle settleBubbles after immediate survey write must not change world hash");
});

test("package.json scripts reference only existing test files and tools", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  for (const [name, script] of Object.entries(pkg.scripts || {})) {
    for (const m of script.matchAll(/\b(?:tests|tools)\/[^\s'"]+\.(?:cjs|js)\b/g)) {
      if (m[0].includes("*")) continue;
      const target = path.join(ROOT, m[0]);
      assert.ok(fs.existsSync(target), `package.json script "${name}" references missing path: ${m[0]}`);
    }
  }
});
