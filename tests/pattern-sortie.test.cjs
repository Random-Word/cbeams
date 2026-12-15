"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { promisify } = require("node:util"), execFile = promisify(require("node:child_process").execFile);
const S = require("../system-model.js"), Bind = require("../pattern-bind.js"), F = require("./fixtures/pattern-sortie.cjs");
const { createSystemService } = require("../system-service.cjs");
const { createLibrary } = require("../pattern-library.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const shapeOnly = { assess: false, diagnostics: false, combatWarnings: false };
const pose = ship => [ship.x, ship.y, ship.vx, ship.vy, ship.layer, ship.layerSegment];
const continued = view => ({ duration: 60, continue: view.own.filter(s => s.editable).map(s => s.id), groups: [] });
const advance = async (w, seconds, runtime) => {
  for (const side of ["a", "b"]) S.applyCommands(w, side, F.standing(w, side, seconds), shapeOnly);
  return S.advance(w, seconds, runtime);
};

test("required slots take precedence and an optional vacancy leaves its whole kit aboard", () => {
  const w = F.world(), carrier = w.ships[0], bundle = F.bundle();
  const root = bundle.nodes[0];
  root.members.find(member => member.key === "ne").required = false;
  root.formations[0].frame = { kind: "leadVelocity" };
  carrier.vx = 0;
  carrier.vy = 120;
  carrier.inventory.find(m => m.type === "sensor").hp = 0;
  const draft = F.standing(w, "a"), lower = require("../pattern-compile.cjs").lower(bundle);
  const args = { shipId: carrier.id, draft };
  const plan = Bind.planDetach(S, w, "a", lower, args);
  assert.deepEqual(plan.slots.map(slot => slot.member), ["nw", "se", "sw"]);
  assert.deepEqual(plan.omissions, ["ne"]);
  assert.equal(plan.confirmed, false);
  assert.equal(plan.remainder.length, carrier.inventory.length - 12);
  assert.ok(Math.abs(plan.slots[0].flight.offset.x - 80) < 1e-10);
  assert.ok(Math.abs(plan.slots[0].flight.offset.y - 80) < 1e-10);
  assert.equal(Bind.planDetach(S, w, "a", lower, { ...args, acceptedOmissions: ["ne"] }).confirmed, true);
});

test("four pickets split at the carrier pose, inherit physical records, and return by ordinary docking", async () => {
  const w = F.world(), parent = w.ships[0], inventory = new Map(parent.inventory.map(m => [m.id, m]));
  const capture = parent.inventory.find(m => m.type === "capture"), shield = parent.inventory.find(m => m.type === "shield");
  Object.assign(w.relics[0], { kind: "carried", moduleId: capture.id, carrierId: parent.id });
  parent.shieldBank = 7; shield.shieldCharge = 7; shield.lastHit = -2; parent.shieldLastHit = -2;
  for (const m of parent.inventory.filter(m => m.type === "laser")) { m.nextFire = 27.5; m.actuationGroup = "original-array"; }
  const draft = F.standing(w, "a"), plan = F.sortie(w, 28, draft);
  assert.equal(w.ships.length, 24);
  const expanded = Bind.expand(draft, plan, w), { patternInstall, ...orders } = expanded;
  assert.throws(() => S.validateSubmission(w, "a", { ...orders, continue: orders.continue.slice(1) }), { code: "INVALID_COMMAND" });
  S.applyCommands(w, "a", expanded, shapeOnly);
  assert.equal(w.ships.length, 28);
  assert.deepEqual(parent.inventory.map(m => m.id), plan.remainder);
  assert.deepEqual(plan.excludedCapture, [capture.id]);
  assert.equal(S.cargoOwner(w, w.relics[0]), parent);
  assert.equal(parent.shieldBank, 7);
  assert.equal(shield.lastHit, -2);
  for (const slot of plan.slots) {
    const child = w.ships.find(s => s.id === slot.childId);
    assert.deepEqual(pose(child), pose(parent));
    assert.deepEqual(child.inventory.map(m => m.id).sort(), slot.moduleIds.slice().sort());
    for (const m of child.inventory) assert.equal(m, inventory.get(m.id));
    const laser = child.inventory.find(m => m.type === "laser");
    assert.equal(laser.nextFire, 27.5);
    assert.equal(laser.actuationGroup, "original-array");
  }
  assert.equal(S.observe(w, "b").patternInstances, undefined);
  await advance(w, 60);
  S.applyCommands(w, "a", { duration: 600, continue: F.standing(w, "a").continue,
    reconfigure: plan.slots.map(slot => ({ kind: "dock", shipId: slot.childId, targetId: parent.id })) }, shapeOnly);
  S.applyCommands(w, "b", F.standing(w, "b"), shapeOnly);
  for (let i = 0; i < 4 && w.patterns.instances.length; i++) await S.advance(w, 600);
  assert.equal(w.patterns.instances.length, 0);
  for (const m of parent.inventory) assert.equal(m, inventory.get(m.id));
  assert.equal(parent.inventory.length, inventory.size);
  assert.equal(S.cargoOwner(w, w.relics[0]), parent);
});

test("station guidance matches equivalent manual orders; a configured provider never receives a damaged picket", async t => {
  const pattern = F.world(), manual = F.world(), draft = F.standing(pattern, "a"), plan = F.sortie(pattern);
  const nativeStationHulls = new Set(), force = S.friendlyStationForce;
  let ticks = 0, targetScratch, forceScratch;
  t.mock.method(S, "friendlyStationForce", (...args) => {
    nativeStationHulls.add(args[0].id);
    if (ticks++) {
      assert.equal(args[8], targetScratch);
      assert.equal(args[9], forceScratch);
    } else {
      targetScratch = args[8];
      forceScratch = args[9];
    }
    return force(...args);
  });
  const expanded = Bind.expand(draft, plan, pattern);
  const { patternInstall, ...plain } = structuredClone(expanded);
  for (const [i, slot] of plan.slots.entries()) {
    const group = plain.groups[i];
    delete group.captain;
    group.systems = { ...group.systems, deceiver: { mode: "fixed", heading: Math.round(slot.outwardHeading * 1e6) / 1e6,
      effect: "conceal", concealBands: ["drive"], projectBands: [] } };
  }
  S.applyCommands(pattern, "a", expanded, shapeOnly);
  S.applyCommands(manual, "a", plain, shapeOnly);
  for (const w of [pattern, manual]) {
    ticks = 0;
    const b = w.ships.find(s => s.id === "b-0");
    b.x = w.ships[0].x + 3000; b.y = w.ships[0].y;
    await require("../system-battle.js").enter(w, S, [["a-0", b.id]]);
    await advance(w, 60);
    assert.equal(w.lastAdvance.actualDuration, 60);
    assert.equal(w.mode, "tactical");
    assert.equal(ticks, 4 * 60 / .05, "every picket uses the native station path at 20 Hz");
  }
  for (const slot of plan.slots) {
    const a = pattern.ships.find(s => s.id === slot.childId), b = manual.ships.find(s => s.id === slot.childId);
    assert.ok(nativeStationHulls.has(slot.childId), "native guidance must use direct allied geometry");
    assert.deepEqual(pose(a), pose(b));
    assert.ok(Math.hypot(a.x - pattern.ships[0].x, a.y - pattern.ships[0].y) > 10, "picket must fly away from the split pose");
    assert.equal(a.inventory.find(m => m.type === "laser").nextFire, b.inventory.find(m => m.type === "laser").nextFire);
    assert.equal(a.systems.deceiver.heading, b.systems.deceiver.heading);
  }
  const child = pattern.ships.find(s => s.id === plan.slots[0].childId), lead = pattern.ships[0], calls = [];
  child.inventory.find(m => m.type === "sensor").hp = 0;
  lead.inventory.find(m => m.type === "shield").hp = 0;
  // Review the same damaged cohort from accepted own hardware telemetry.
  await S.Captains.review(pattern, S, S.Captains.createRuntime({ strategy: {
    id: "counting", version: "1", capabilities: { choice: true, conversation: true },
    async decide(packet) { calls.push(packet.own.id); return { kind: "continue" }; },
  } }), null, { at: pattern.time + .5, fleetSettled: true });
  assert.ok(calls.includes(lead.id), `provider must be consulted for the ordinary lead, saw ${calls}`);
  assert.ok(calls.every(id => !plan.slots.some(slot => slot.childId === id)), `provider saw ${calls}`);
  assert.equal(S.Captains.routingStatus(child).mode, "deterministic-only");
  assert.deepEqual(child.captain.lastDecision.decision, { kind: "select", actionId: "damage" });
  assert.equal(child.captain.lastDecision.routing.reason, "pattern-local");
});

test("sortie seal merges unrelated orders, rejects participant conflicts, and restores without a library", { timeout: 60000 }, async t => {
  const dir = path.join(".test-work", "pattern-sortie", crypto.randomUUID());
  const logs = path.join(dir, "logs"), profile = path.join(dir, "private");
  await fs.mkdir(dir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const library = createLibrary(profile);
  const source = await library.save({ expectedRevision: 0, bundle: F.bundle() });
  const host = createSystemService({ logDir: logs, atomicJSON, liveReplay: false });
  t.after(() => host.close());
  const match = await host.create({ controllers: { a: "external", b: "external" }, patternSorties: true, executionWindow: 600 });
  const send = (side, action = "", body = {}) => host.request(match.matchId, match.players[side].token, action, body, { patternLibrary: () => library });
  for (const side of ["a", "b"]) {
    const view = await send(side);
    await send(side, "deploy", { plan: F.deployment(side, view.arrival.bearing) });
  }
  const view = await send("a"), draft = continued(view);
  assert.equal(view.own.length + (await send("b")).own.length, 24);
  const request = { shipId: "a-0", patternId: source.id, revision: source.revision, turn: view.turn,
    boundaryRevision: view.boundaryRevision, draftRevision: 1, command: draft };
  await assert.rejects(send("a", "pattern", { ...request, command: { ...draft,
    reconfigure: [{ kind: "dock", shipId: "a-0", targetId: "a-1" }] } }), { code: "PATTERN_CONFLICT" });
  const preview = await send("a", "pattern", request);
  const [unrelated, reserve, remaining] = draft.continue.filter(id => id !== request.shipId);
  const briefing = "Retain the approach and report any delivered contacts.";
  const command = { ...draft, groups: [{ shipIds: [unrelated], briefing }],
    continue: draft.continue.filter(id => id !== unrelated && id !== reserve),
    hold: [{ shipIds: [reserve], purpose: "Stand by to cover the sortie." }] };
  const seal = { turn: view.turn, command: { ...command, patternDetach: preview.token } };
  const slotRequest = { turn: view.turn, boundaryRevision: view.boundaryRevision, draftRevision: 2,
    forecastSlot: "ne", command };
  await assert.rejects(send("a", "pattern", slotRequest), { code: "PATTERN_STALE" });
  const forecast = await send("a", "pattern", { ...slotRequest, token: preview.token });
  assert.equal(forecast.path.id, preview.slots[0].childId);
  await assert.rejects(send("a", "orders", { ...seal, command: { ...seal.command,
    continue: command.continue.filter(id => id !== request.shipId) } }), { code: "PATTERN_STALE" });
  await assert.rejects(send("a", "validate", { ...seal, phase: "orders", command: { ...seal.command,
    continue: command.continue.filter(id => id !== remaining) } }),
  error => error.issues?.some(row => row.code === "SHIP_UNADDRESSED" && row.shipId === remaining));
  assert.equal((await send("a")).submitted, false);
  const pending = await send("a", "orders", seal);
  assert.equal(pending.own.length, 10);
  assert.deepEqual(require("../play-commands.js").holdIds(pending.ownPending), [reserve]);
  assert.ok(pending.ownPending.groups.some(group => group.shipIds.includes(unrelated) && group.briefing === briefing));
  assert.equal((await send("a", "orders", seal)).own.length, 10);
  assert.equal((await send("b")).ownPending, null);
  await host.close();
  await fs.rm(profile, { recursive: true, force: true });
  const run = async action => JSON.parse((await execFile(process.execPath, ["-e", `
    const assert = require("node:assert/strict");
    const {createSystemService} = require("./system-service.cjs");
    const host = createSystemService({logDir:process.argv[1], atomicJSON:require("./durable-store.cjs").atomicJSON, liveReplay:false});
    const {matchId, players} = JSON.parse(process.argv[2]);
    const send = (side, action = "", body = {}) => host.request(matchId, players[side].token, action, body);
    (async () => {
      try {
        if (process.argv[3] === "resolve") {
          const a = await send("a"), b = await send("b");
          assert.equal(a.submitted, true);
          await send("b", "orders", {turn:b.turn,command:{duration:60,continue:b.own.filter(s=>s.editable).map(s=>s.id)}});
        }
        let a = await send("a");
        while (a.resolving) { await new Promise(resolve=>setTimeout(resolve,10)); a = await send("a"); }
        await host.waitForSave(matchId);
        console.log(JSON.stringify({ships:a.own.length,turn:a.turn,pattern:a.patternInstances}));
      } finally { await host.close(); }
    })().catch(error=>{console.error(error);process.exitCode=1;});
  `, logs, JSON.stringify(match), action])).stdout);
  const accepted = await run("resolve");
  assert.equal(accepted.ships, 14);
  assert.equal(accepted.pattern[0].slots.length, 4);
  assert.deepEqual(await run("restore"), accepted);
});
